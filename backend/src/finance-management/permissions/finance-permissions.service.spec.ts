import { FinancePermission, UserRole } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { FinancePermissionsService } from './finance-permissions.service';

/**
 * Mock de PrismaService.withTenant que entrega um `tx` controlado.
 * O `tx` só precisa dos delegates que o service usa.
 */
function makePrisma(overrides: {
  findUnique?: jest.Mock;
  findMany?: jest.Mock;
  deleteMany?: jest.Mock;
  createMany?: jest.Mock;
  userFindFirst?: jest.Mock;
}): PrismaService {
  const tx = {
    financeUserPermission: {
      findUnique: overrides.findUnique ?? jest.fn(),
      findMany: overrides.findMany ?? jest.fn().mockResolvedValue([]),
      deleteMany: overrides.deleteMany ?? jest.fn().mockResolvedValue({ count: 0 }),
      createMany: overrides.createMany ?? jest.fn().mockResolvedValue({ count: 0 }),
    },
    user: {
      findFirst: overrides.userFindFirst ?? jest.fn().mockResolvedValue({ role: UserRole.MANAGER }),
    },
    auditLog: { create: jest.fn().mockResolvedValue({ id: 'audit-1' }) },
  };
  return {
    withTenant: jest.fn((_tenantId: string, fn: (tx: unknown) => unknown) => fn(tx)),
  } as unknown as PrismaService;
}

describe('FinancePermissionsService', () => {
  const tenantId = 'tenant-1';
  const userId = 'user-1';

  describe('can()', () => {
    it('libera SUPER_ADMIN sem consultar overrides', async () => {
      const findUnique = jest.fn();
      const service = new FinancePermissionsService(makePrisma({ findUnique }));
      await expect(
        service.can(tenantId, userId, UserRole.SUPER_ADMIN, FinancePermission.FIN_REVERSE),
      ).resolves.toBe(true);
      expect(findUnique).not.toHaveBeenCalled();
    });

    it('usa o default do papel quando não há override (MANAGER lança)', async () => {
      const service = new FinancePermissionsService(
        makePrisma({ findUnique: jest.fn().mockResolvedValue(null) }),
      );
      await expect(
        service.can(tenantId, userId, UserRole.MANAGER, FinancePermission.FIN_POST),
      ).resolves.toBe(true);
    });

    it('nega por default do papel (MANAGER não estorna)', async () => {
      const service = new FinancePermissionsService(
        makePrisma({ findUnique: jest.fn().mockResolvedValue(null) }),
      );
      await expect(
        service.can(tenantId, userId, UserRole.MANAGER, FinancePermission.FIN_REVERSE),
      ).resolves.toBe(false);
    });

    it('override NÃO fura o teto só-ADMIN (MANAGER + FIN_REVERSE gravado = negado)', async () => {
      const service = new FinancePermissionsService(
        makePrisma({ findUnique: jest.fn().mockResolvedValue({ allowed: true }) }),
      );
      await expect(
        service.can(tenantId, userId, UserRole.MANAGER, FinancePermission.FIN_REVERSE),
      ).resolves.toBe(false);
    });

    it('override dentro do teto vence o default (MANAGER sem FIN_VIEW por default negado)', async () => {
      const service = new FinancePermissionsService(
        makePrisma({ findUnique: jest.fn().mockResolvedValue({ allowed: false }) }),
      );
      await expect(
        service.can(tenantId, userId, UserRole.MANAGER, FinancePermission.FIN_VIEW),
      ).resolves.toBe(false);
    });

    it('ADMIN mantém mesmo com override allowed=false gravado', async () => {
      const service = new FinancePermissionsService(
        makePrisma({ findUnique: jest.fn().mockResolvedValue({ allowed: false }) }),
      );
      await expect(
        service.can(tenantId, userId, UserRole.ADMIN, FinancePermission.FIN_VIEW),
      ).resolves.toBe(true);
    });

    it.each([UserRole.SUPPORT, UserRole.SALES, UserRole.VIEWER])(
      '%s negado mesmo com override allowed=true (financeiro só ADMIN/MANAGER)',
      async (role) => {
        const service = new FinancePermissionsService(
          makePrisma({ findUnique: jest.fn().mockResolvedValue({ allowed: true }) }),
        );
        await expect(service.can(tenantId, userId, role, FinancePermission.FIN_VIEW)).resolves.toBe(
          false,
        );
      },
    );

    it('override allowed=false vence o default positivo do papel', async () => {
      const service = new FinancePermissionsService(
        makePrisma({ findUnique: jest.fn().mockResolvedValue({ allowed: false }) }),
      );
      await expect(
        service.can(tenantId, userId, UserRole.MANAGER, FinancePermission.FIN_POST),
      ).resolves.toBe(false);
    });

    it('nega papel sem financeiro por default (SALES)', async () => {
      const service = new FinancePermissionsService(
        makePrisma({ findUnique: jest.fn().mockResolvedValue(null) }),
      );
      await expect(
        service.can(tenantId, userId, UserRole.SALES, FinancePermission.FIN_VIEW),
      ).resolves.toBe(false);
    });
  });

  describe('effectiveFor()', () => {
    it('marca source=override onde há ajuste e source=role no resto', async () => {
      const findMany = jest
        .fn()
        .mockResolvedValue([{ permission: FinancePermission.FIN_REVERSE, allowed: true }]);
      const service = new FinancePermissionsService(makePrisma({ findMany }));
      const eff = await service.effectiveFor(tenantId, userId, UserRole.MANAGER);
      const reverse = eff.find((e) => e.permission === FinancePermission.FIN_REVERSE)!;
      const post = eff.find((e) => e.permission === FinancePermission.FIN_POST)!;
      // Override acima do teto não aparece como liberado na matriz efetiva.
      expect(reverse).toEqual({
        permission: FinancePermission.FIN_REVERSE,
        allowed: false,
        source: 'role',
      });
      expect(post).toEqual({
        permission: FinancePermission.FIN_POST,
        allowed: true,
        source: 'role',
      });
      expect(eff).toHaveLength(12);
    });
  });

  describe('replaceOverrides()', () => {
    it('apaga overrides antigos e grava o novo conjunto (idempotente)', async () => {
      const deleteMany = jest.fn().mockResolvedValue({ count: 2 });
      const createMany = jest.fn().mockResolvedValue({ count: 1 });
      const findMany = jest.fn().mockResolvedValue([]);
      const userFindFirst = jest.fn().mockResolvedValue({ role: UserRole.MANAGER });
      const service = new FinancePermissionsService(
        makePrisma({ deleteMany, createMany, findMany, userFindFirst }),
      );
      await service.replaceOverrides(
        tenantId,
        userId,
        [{ permission: FinancePermission.FIN_VIEW, allowed: false }],
        'admin-1',
      );
      expect(deleteMany).toHaveBeenCalledWith({ where: { tenantId, userId } });
      expect(createMany).toHaveBeenCalledWith({
        data: [
          {
            tenantId,
            userId,
            permission: FinancePermission.FIN_VIEW,
            allowed: false,
            updatedById: 'admin-1',
          },
        ],
      });
    });

    it('conjunto vazio limpa os overrides sem inserir nada', async () => {
      const deleteMany = jest.fn().mockResolvedValue({ count: 3 });
      const createMany = jest.fn();
      const service = new FinancePermissionsService(
        makePrisma({ deleteMany, createMany, findMany: jest.fn().mockResolvedValue([]) }),
      );
      await service.replaceOverrides(tenantId, userId, [], 'admin-1');
      expect(deleteMany).toHaveBeenCalled();
      expect(createMany).not.toHaveBeenCalled();
    });
  });
});
