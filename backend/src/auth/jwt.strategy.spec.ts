import { UnauthorizedException } from '@nestjs/common';
import { UserRole } from '../generated/prisma/client';
import { JwtStrategy } from './jwt.strategy';

describe('JwtStrategy revalidation', () => {
  function setup(user: any, tenant: any = { id: 't1', status: 'ACTIVE' }) {
    const prisma: any = {
      tenant: { findUnique: jest.fn(async () => tenant) },
      withTenant: jest.fn(async (_id: string, fn: any) =>
        fn({ user: { findFirst: jest.fn(async () => user) } }),
      ),
    };
    const config: any = {
      get: jest.fn(() => 'test-secret-at-least-32-characters-long'),
    };
    return new JwtStrategy(config, prisma);
  }
  const payload = {
    sub: 'u1',
    email: 'old@inova.test',
    tenantId: 't1',
    role: UserRole.ADMIN,
    tokenVersion: 2,
  };

  it('rejects deactivated user and stale tokenVersion', async () => {
    await expect(
      setup({
        id: 'u1',
        email: 'a@inova.test',
        role: UserRole.SUPPORT,
        isActive: false,
        tokenVersion: 2,
      }).validate(payload),
    ).rejects.toThrow(UnauthorizedException);
    await expect(
      setup({
        id: 'u1',
        email: 'a@inova.test',
        role: UserRole.SUPPORT,
        isActive: true,
        tokenVersion: 3,
      }).validate(payload),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('rejects legacy token without tokenVersion and suspended tenant', async () => {
    const active = {
      id: 'u1',
      email: 'a@inova.test',
      role: UserRole.SUPPORT,
      isActive: true,
      tokenVersion: 2,
    };
    await expect(setup(active).validate({ ...payload, tokenVersion: undefined })).rejects.toThrow(
      UnauthorizedException,
    );
    await expect(
      setup(active, { id: 't1', status: 'SUSPENDED' }).validate(payload),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('uses current role from database, not stale ADMIN claim', async () => {
    const result = await setup({
      id: 'u1',
      email: 'a@inova.test',
      role: UserRole.SUPPORT,
      isActive: true,
      tokenVersion: 2,
    }).validate(payload);
    expect(result.role).toBe(UserRole.SUPPORT);
  });
});
