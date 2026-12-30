import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { FinancePermission, UserRole } from '../../generated/prisma/client';
import { FinancePermissionGuard } from './finance-permission.guard';
import { FinancePermissionsService } from './finance-permissions.service';

function makeContext(req: unknown, required: FinancePermission | undefined) {
  const reflector = {
    getAllAndOverride: jest.fn().mockReturnValue(required),
  } as unknown as Reflector;
  const context = {
    getHandler: () => ({}),
    getClass: () => ({}),
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext;
  return { reflector, context };
}

describe('FinancePermissionGuard', () => {
  const baseReq = {
    tenantId: 'tenant-1',
    user: { sub: 'user-1', role: UserRole.MANAGER },
  };

  it('fail-closed: rota financeira sem decorator nasce fechada (403)', async () => {
    const { reflector, context } = makeContext(baseReq, undefined);
    const permissions = { can: jest.fn() } as unknown as FinancePermissionsService;
    const guard = new FinancePermissionGuard(reflector, permissions);
    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(ForbiddenException);
    expect(permissions.can).not.toHaveBeenCalled();
  });

  it('fail-closed: sem usuário/tenant → ForbiddenException', async () => {
    const { reflector, context } = makeContext({}, FinancePermission.FIN_VIEW);
    const permissions = { can: jest.fn() } as unknown as FinancePermissionsService;
    const guard = new FinancePermissionGuard(reflector, permissions);
    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(ForbiddenException);
    expect(permissions.can).not.toHaveBeenCalled();
  });

  it('libera quando o service concede a permissão', async () => {
    const { reflector, context } = makeContext(baseReq, FinancePermission.FIN_POST);
    const permissions = {
      can: jest.fn().mockResolvedValue(true),
    } as unknown as FinancePermissionsService;
    const guard = new FinancePermissionGuard(reflector, permissions);
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(permissions.can).toHaveBeenCalledWith(
      'tenant-1',
      'user-1',
      UserRole.MANAGER,
      FinancePermission.FIN_POST,
    );
  });

  it('nega (403) quando o service recusa a permissão', async () => {
    const { reflector, context } = makeContext(baseReq, FinancePermission.FIN_REVERSE);
    const permissions = {
      can: jest.fn().mockResolvedValue(false),
    } as unknown as FinancePermissionsService;
    const guard = new FinancePermissionGuard(reflector, permissions);
    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(ForbiddenException);
  });
});
