import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { IdentityService } from './identity.service';

describe('IdentityService', () => {
  it('normalizes identity, defaults new users to SUPPORT and never returns password hash', async () => {
    const create = jest.fn(async ({ data }: any) => ({ id: 'u1', ...data }));
    const prisma = { user: { findUnique: jest.fn(async () => null), create } } as any;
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
    await expect(service.update('t1', 'u1', { name: '   ' })).rejects.toThrow(
      BadRequestException,
    );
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
