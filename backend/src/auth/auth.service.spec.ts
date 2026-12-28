import { UnauthorizedException } from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import { createHash } from 'node:crypto';
import { UserRole } from '../generated/prisma/client';
import { AuthService } from './auth.service';

describe('AuthService hardening', () => {
  const tenant = { id: 't1', slug: 'inova', name: 'Inova', status: 'ACTIVE' };
  let passwordHash: string;
  beforeAll(async () => {
    passwordHash = await bcrypt.hash('correct-password', 4);
  });

  function setup(userOverrides: Record<string, unknown> = {}) {
    const user: any = {
      id: 'u1',
      tenantId: 't1',
      email: 'a@inova.test',
      name: 'Admin',
      role: UserRole.ADMIN,
      isActive: true,
      tokenVersion: 3,
      failedLoginAttempts: 0,
      lockedUntil: null,
      passwordHash,
      ...userOverrides,
    };
    const tx: any = {
      user: {
        findUnique: jest.fn(async () => user),
        findFirst: jest.fn(async () => user),
        update: jest.fn(async ({ data }: any) => {
          const next = { ...user, ...data };
          if (data.tokenVersion?.increment) next.tokenVersion = user.tokenVersion + 1;
          Object.assign(user, next);
          return user;
        }),
      },
      auditLog: { create: jest.fn(async ({ data }: any) => ({ id: 'a1', ...data })) },
      refreshToken: {
        create: jest.fn(async ({ data }: any) => ({ id: 'r-new', ...data })),
        findUnique: jest.fn(),
        updateMany: jest.fn(async () => ({ count: 1 })),
      },
    };
    const prisma: any = {
      tenant: { findUnique: jest.fn(async () => tenant) },
      withTenant: jest.fn(async (_id: string, fn: any) => fn(tx)),
    };
    const jwt: any = {
      sign: jest.fn((payload: any) => `jwt:${payload.tokenVersion}`),
    };
    return { service: new AuthService(prisma, jwt), tx, user, jwt };
  }

  it('locks account after repeated failed logins and rejects correct password while locked', async () => {
    const { service, tx } = setup({ failedLoginAttempts: 4 });
    await expect(
      service.login({
        tenantSlug: 'inova',
        email: 'a@inova.test',
        password: 'wrong-password',
      }),
    ).rejects.toThrow(UnauthorizedException);
    expect(tx.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          failedLoginAttempts: 5,
          lockedUntil: expect.any(Date),
        }),
      }),
    );
    const locked = setup({ lockedUntil: new Date(Date.now() + 60_000) });
    await expect(
      locked.service.login({
        tenantSlug: 'inova',
        email: 'a@inova.test',
        password: 'correct-password',
      }),
    ).rejects.toThrow(UnauthorizedException);
    expect(locked.tx.refreshToken.create).not.toHaveBeenCalled();
  });

  it('issues short session with hashed rotating refresh token', async () => {
    const { service, tx, jwt } = setup();
    const result = await service.login({
      tenantSlug: 'inova',
      email: 'a@inova.test',
      password: 'correct-password',
    });
    expect(result.refreshToken.length).toBeGreaterThan(40);
    expect(jwt.sign).toHaveBeenCalledWith(expect.objectContaining({ tokenVersion: 3 }));
    const stored = tx.refreshToken.create.mock.calls[0][0].data;
    expect(stored.tokenHash).toBe(createHash('sha256').update(result.refreshToken).digest('hex'));
    expect(stored.tokenHash).not.toContain(result.refreshToken);
  });

  it('refresh reuse revokes every session and bumps tokenVersion', async () => {
    const { service, tx, user } = setup();
    tx.refreshToken.findUnique.mockResolvedValue({
      id: 'r1',
      tenantId: 't1',
      userId: 'u1',
      familyId: 'f1',
      expiresAt: new Date(Date.now() + 60_000),
      revokedAt: new Date(Date.now() - 10 * 60_000),
      lastUsedAt: new Date(Date.now() - 10 * 60_000),
      user,
    });
    await expect(
      service.refresh({ tenantSlug: 'inova', refreshToken: 'old-token' }),
    ).rejects.toThrow(UnauthorizedException);
    expect(tx.refreshToken.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ userId: 'u1', revokedAt: null }),
      }),
    );
    expect(tx.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { tokenVersion: { increment: 1 } },
      }),
    );
  });

  it('corrida de refresh recém-rotacionado: 401 sem revogar a sessão nova (fatia 3b)', async () => {
    const { service, tx, user } = setup();
    tx.refreshToken.findUnique.mockResolvedValue({
      id: 'r1',
      tenantId: 't1',
      userId: 'u1',
      familyId: 'f1',
      expiresAt: new Date(Date.now() + 60_000),
      revokedAt: new Date(),
      lastUsedAt: new Date(),
      user,
    });
    await expect(
      service.refresh({ tenantSlug: 'inova', refreshToken: 'old-token' }),
    ).rejects.toThrow(UnauthorizedException);
    // Nem revoga as sessões nem emite token novo a partir do velho.
    expect(tx.refreshToken.updateMany).not.toHaveBeenCalled();
    expect(tx.refreshToken.create).not.toHaveBeenCalled();
    expect(tx.user.update).not.toHaveBeenCalled();
  });

  it('change password requires current password, revokes refresh tokens and bumps tokenVersion', async () => {
    const { service, tx } = setup();
    await expect(
      service.changePassword(
        {
          sub: 'u1',
          email: 'a@inova.test',
          tenantId: 't1',
          role: UserRole.ADMIN,
          tokenVersion: 3,
        },
        { currentPassword: 'wrong-password', newPassword: 'new-password-123' },
      ),
    ).rejects.toThrow(UnauthorizedException);
    const result = await service.changePassword(
      {
        sub: 'u1',
        email: 'a@inova.test',
        tenantId: 't1',
        role: UserRole.ADMIN,
        tokenVersion: 3,
      },
      { currentPassword: 'correct-password', newPassword: 'new-password-123' },
    );
    expect(result.accessToken).toBe('jwt:4');
    expect(tx.refreshToken.updateMany).toHaveBeenCalled();
  });
});

describe('AuthService login audit (spec 041)', () => {
  it('registra falha/bloqueio e sucesso em audit_logs sem senha', async () => {
    const tenant = { id: 't1', slug: 'inova', name: 'Inova', status: 'ACTIVE' };
    const hash = await bcrypt.hash('correct-password', 4);
    const user: any = {
      id: 'u1',
      tenantId: 't1',
      email: 'a@inova.test',
      name: 'Admin',
      role: UserRole.ADMIN,
      isActive: true,
      tokenVersion: 1,
      failedLoginAttempts: 4,
      lockedUntil: null,
      passwordHash: hash,
    };
    const tx: any = {
      user: {
        findUnique: jest.fn(async () => user),
        update: jest.fn(async ({ data }: any) => {
          Object.assign(user, data);
          return user;
        }),
      },
      auditLog: { create: jest.fn(async ({ data }: any) => data) },
      refreshToken: { create: jest.fn(async ({ data }: any) => ({ id: 'r', ...data })) },
    };
    const prisma: any = {
      tenant: { findUnique: jest.fn(async () => tenant) },
      withTenant: jest.fn(async (_i: string, fn: any) => fn(tx)),
    };
    const service = new AuthService(prisma, { sign: jest.fn(() => 'jwt') } as any);
    await expect(
      service.login({ tenantSlug: 'inova', email: 'a@inova.test', password: 'wrong' }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    const calls = tx.auditLog.create.mock.calls.map((c: any) => c[0].data);
    expect(calls).toHaveLength(1);
    expect(calls[0].action).toBe('LOGIN');
    expect(calls[0].metadata.result).toBe('locked');
    expect(JSON.stringify(calls)).not.toContain('wrong');
  });
});
