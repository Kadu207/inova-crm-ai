import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { UserRole } from '../generated/prisma/client';
import { IdentityService } from './identity.service';

describe('IdentityService', () => {
  it('normalizes identity, defaults new users to SUPPORT and never returns password hash', async () => {
    const create = jest.fn(async ({ data }: any) => ({ id: 'u1', ...data }));
    const prisma: any = {
      user: {
        findUnique: jest.fn(async () => null),
        findFirst: jest.fn(async () => null),
        create,
      },
    };
    prisma.withTenant = async (_id: string, fn: (tx: unknown) => Promise<unknown>) => fn(prisma);
    const service = new IdentityService(prisma);
    const user = await service.create('t1', {
      name: '  Técnico  ',
      email: '  TECNICO@Example.com ',
      password: 'temporary-password',
    });
    expect(create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tenantId: 't1',
        name: 'Técnico',
        email: 'tecnico@example.com',
        role: UserRole.SUPPORT,
      }),
    });
    expect(user).not.toHaveProperty('passwordHash');
  });

  it('rejects blank name on update in the backend service', async () => {
    const service = new IdentityService({ user: {} } as any);
    await expect(service.update('t1', 'u1', { name: '   ' })).rejects.toThrow(BadRequestException);
  });

  it('rejects assigning SUPER_ADMIN in the backend service', async () => {
    const service = new IdentityService({ user: {} } as any);
    await expect(
      service.create('t1', {
        name: 'X',
        email: 'x@example.com',
        password: 'temporary-password',
        role: UserRole.SUPER_ADMIN as never,
      }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('permission matrix comes from backend and excludes SUPER_ADMIN', () => {
    const service = new IdentityService({ user: {} } as any);
    const roles = service.permissions().map((item) => item.role);
    expect(roles).toContain(UserRole.SUPPORT);
    expect(roles).not.toContain(UserRole.SUPER_ADMIN);
  });
});

describe('IdentityService access revocation', () => {
  it('deactivating a user bumps tokenVersion and revokes refresh tokens', async () => {
    const current: any = {
      id: 'u2',
      tenantId: 't1',
      email: 't@inova.test',
      name: 'Técnico',
      role: UserRole.SUPPORT,
      isActive: true,
      passwordHash: 'x',
      tokenVersion: 1,
      failedLoginAttempts: 0,
      lockedUntil: null,
    };
    const tx: any = {
      user: {
        findFirst: jest.fn(async () => current),
        update: jest.fn(async ({ data }: any) => ({
          ...current,
          ...data,
          tokenVersion: 2,
        })),
      },
      refreshToken: { updateMany: jest.fn(async () => ({ count: 2 })) },
    };
    const service = new IdentityService({
      withTenant: async (_id: string, fn: any) => fn(tx),
    } as any);
    const result = await service.update('t1', 'u2', { isActive: false }, 'admin-1');
    expect(result.isActive).toBe(false);
    expect(result).not.toHaveProperty('tokenVersion');
    expect(tx.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ tokenVersion: { increment: 1 } }),
      }),
    );
    expect(tx.refreshToken.updateMany).toHaveBeenCalled();
  });

  it('admin cannot deactivate self', async () => {
    const current: any = {
      id: 'u1',
      tenantId: 't1',
      role: UserRole.ADMIN,
      isActive: true,
    };
    const tx: any = {
      user: { findFirst: jest.fn(async () => current), update: jest.fn() },
      refreshToken: { updateMany: jest.fn() },
    };
    const service = new IdentityService({
      withTenant: async (_id: string, fn: any) => fn(tx),
    } as any);
    await expect(service.update('t1', 'u1', { isActive: false }, 'u1')).rejects.toThrow(
      ForbiddenException,
    );
    expect(tx.user.update).not.toHaveBeenCalled();
  });
});
