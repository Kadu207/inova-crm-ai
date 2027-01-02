import 'reflect-metadata';
import {
  BadRequestException,
  ConflictException,
  ExecutionContext,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import {
  FinanceAccountKind,
  FinanceDirection,
  FinanceEntryStatus,
  FinancePermission,
  Prisma,
  UserRole,
} from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { IdempotencyService } from '../idempotency/idempotency.service';
import { RolesGuard } from '../auth/roles.guard';
import { FinanceController } from '../finance/finance.controller';
import { FinanceAccountsController } from './finance-accounts.controller';
import { FinanceChartAccountsController } from './finance-chart-accounts.controller';
import { FinanceCostCentersController } from './finance-cost-centers.controller';
import { FinanceEntriesController } from './finance-entries.controller';
import { FinancePermissionsController } from './finance-permissions.controller';
import { FinanceCardFeeRulesController } from './finance-card-fee-rules.controller';
import { FinanceSettlementsController } from './finance-settlements.controller';
import { FinancePermissionGuard } from './permissions/finance-permission.guard';
import { FinancePermissionsService } from './permissions/finance-permissions.service';
import { FinanceEntriesService } from './finance-entries.service';
import { FinanceAccountsService } from './finance-accounts.service';
import { FinanceChartAccountsService } from './finance-chart-accounts.service';
import { FinanceCostCentersService } from './finance-cost-centers.service';
import { CreateFinanceEntryDto } from './dto/finance-entry.dto';
import { CreateFinanceAccountDto } from './dto/finance-account.dto';
import { maskAccountField, parseMoney } from './finance-money';

/**
 * Correções da separação do PR #98 (decisões de Carlos, 2026-12-30):
 * financeiro só ADMIN/MANAGER, override sem furar teto só-ADMIN, guard
 * fail-closed inclusive nas rotas de invoices/recebimentos, tenant
 * validado em create/update, dinheiro string, PARTIAL 409, OVERDUE
 * derivado, reconciliação de parcelas, auditoria antes/depois e
 * idempotência com replay para MANAGER autorizado.
 */

const tenantId = 'tenant-1';

function contextFor(cls: unknown, handler: unknown, role: UserRole): ExecutionContext {
  return {
    getHandler: () => handler,
    getClass: () => cls,
    switchToHttp: () => ({
      getRequest: () => ({ tenantId, user: { sub: 'user-1', tenantId, role } }),
    }),
  } as unknown as ExecutionContext;
}

function handlersOf(cls: { prototype: object }): [string, unknown][] {
  return Object.getOwnPropertyNames(cls.prototype)
    .filter((name) => name !== 'constructor')
    .map((name) => [name, (cls.prototype as Record<string, unknown>)[name]] as [string, unknown])
    .filter(([, fn]) => typeof fn === 'function');
}

const FINANCE_CONTROLLERS = [
  FinanceController,
  FinanceAccountsController,
  FinanceChartAccountsController,
  FinanceCostCentersController,
  FinanceEntriesController,
  FinancePermissionsController,
  FinanceCardFeeRulesController,
  FinanceSettlementsController,
];

/** Prisma falso: override gravado liberando tudo (pior caso legado). */
function prismaWithOverride(allowed: boolean): PrismaService {
  const tx = {
    financeUserPermission: {
      findUnique: jest.fn().mockResolvedValue({ allowed }),
      findMany: jest.fn().mockResolvedValue([]),
    },
  };
  return {
    withTenant: jest.fn((_t: string, fn: (tx: unknown) => unknown) => fn(tx)),
  } as unknown as PrismaService;
}

describe('acesso negado direto na API (RolesGuard + FinancePermissionGuard)', () => {
  const rolesGuard = new RolesGuard(new Reflector());

  it.each([UserRole.SUPPORT, UserRole.SALES, UserRole.VIEWER])(
    '%s é negado em TODAS as rotas financeiras, mesmo com override liberado',
    async (role) => {
      const permissions = new FinancePermissionsService(prismaWithOverride(true));
      const financeGuard = new FinancePermissionGuard(new Reflector(), permissions);
      for (const cls of FINANCE_CONTROLLERS) {
        for (const [name, handler] of handlersOf(cls)) {
          const ctx = contextFor(cls, handler, role);
          let denied = false;
          try {
            rolesGuard.canActivate(ctx);
            await financeGuard.canActivate(ctx);
          } catch (error) {
            denied = error instanceof ForbiddenException;
          }
          expect({ route: `${cls.name}.${name}`, denied }).toEqual({
            route: `${cls.name}.${name}`,
            denied: true,
          });
        }
      }
    },
  );

  it('MANAGER com FIN_VIEW revogado é negado em leitura/cobrança de invoices; ADMIN mantém', async () => {
    const permissions = new FinancePermissionsService(prismaWithOverride(false));
    const financeGuard = new FinancePermissionGuard(new Reflector(), permissions);
    for (const handler of [
      FinanceController.prototype.findAll,
      FinanceController.prototype.findOne,
      FinanceController.prototype.receivablesSummary,
      FinanceController.prototype.generateCharge,
      FinanceEntriesController.prototype.findAll,
    ]) {
      await expect(
        financeGuard.canActivate(contextFor(FinanceController, handler, UserRole.MANAGER)),
      ).rejects.toBeInstanceOf(ForbiddenException);
      await expect(
        financeGuard.canActivate(contextFor(FinanceController, handler, UserRole.ADMIN)),
      ).resolves.toBe(true);
    }
  });

  it('MANAGER sem permissão da função (só-ADMIN) é negado mesmo com override liberado', async () => {
    const permissions = new FinancePermissionsService(prismaWithOverride(true));
    const financeGuard = new FinancePermissionGuard(new Reflector(), permissions);
    await expect(
      financeGuard.canActivate(
        contextFor(
          FinanceAccountsController,
          FinanceAccountsController.prototype.create,
          UserRole.MANAGER,
        ),
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      financeGuard.canActivate(
        contextFor(FinanceController, FinanceController.prototype.reopen, UserRole.MANAGER),
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('baixa permite MANAGER, mas estorno e cadastro de taxa são só-ADMIN (mesmo com override)', async () => {
    const permissions = new FinancePermissionsService(prismaWithOverride(true));
    const financeGuard = new FinancePermissionGuard(new Reflector(), permissions);
    // Baixa (FIN_SETTLE): MANAGER pode.
    await expect(
      financeGuard.canActivate(
        contextFor(
          FinanceSettlementsController,
          FinanceSettlementsController.prototype.settle,
          UserRole.MANAGER,
        ),
      ),
    ).resolves.toBe(true);
    // Estorno (FIN_REVERSE): teto só-ADMIN — MANAGER negado, ADMIN liberado.
    await expect(
      financeGuard.canActivate(
        contextFor(
          FinanceSettlementsController,
          FinanceSettlementsController.prototype.reverse,
          UserRole.MANAGER,
        ),
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      financeGuard.canActivate(
        contextFor(
          FinanceSettlementsController,
          FinanceSettlementsController.prototype.reverse,
          UserRole.ADMIN,
        ),
      ),
    ).resolves.toBe(true);
    // Cadastro de taxa de maquininha (FIN_MANAGE_ACCOUNTS): só-ADMIN.
    await expect(
      financeGuard.canActivate(
        contextFor(
          FinanceCardFeeRulesController,
          FinanceCardFeeRulesController.prototype.create,
          UserRole.MANAGER,
        ),
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('override: teto, tenant do alvo e auditoria', () => {
  function makeService(targetRole: UserRole | null) {
    const tx = {
      financeUserPermission: {
        findMany: jest
          .fn()
          .mockResolvedValue([{ permission: FinancePermission.FIN_VIEW, allowed: true }]),
        deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
        createMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      user: {
        findFirst: jest.fn().mockResolvedValue(targetRole ? { role: targetRole } : null),
      },
      auditLog: { create: jest.fn().mockResolvedValue({ id: 'audit-1' }) },
    };
    const prisma = {
      withTenant: jest.fn((_t: string, fn: (tx: unknown) => unknown) => fn(tx)),
    } as unknown as PrismaService;
    return { service: new FinancePermissionsService(prisma), tx };
  }

  it('recusa override acima do teto só-ADMIN para MANAGER (400, sem gravar)', async () => {
    const { service, tx } = makeService(UserRole.MANAGER);
    await expect(
      service.replaceOverrides(
        tenantId,
        'manager-1',
        [{ permission: FinancePermission.FIN_MANAGE_ACCOUNTS, allowed: true }],
        'admin-1',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(tx.financeUserPermission.createMany).not.toHaveBeenCalled();
  });

  it('recusa liberar VIEWER/SALES/SUPPORT por override', async () => {
    for (const role of [UserRole.VIEWER, UserRole.SALES, UserRole.SUPPORT]) {
      const { service } = makeService(role);
      await expect(
        service.replaceOverrides(
          tenantId,
          'user-x',
          [{ permission: FinancePermission.FIN_VIEW, allowed: true }],
          'admin-1',
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    }
  });

  it('alvo de outro tenant/inexistente é 404', async () => {
    const { service } = makeService(null);
    await expect(
      service.replaceOverrides(
        tenantId,
        'user-de-outro-tenant',
        [{ permission: FinancePermission.FIN_VIEW, allowed: false }],
        'admin-1',
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('grava auditoria antes/depois da mudança de permissão', async () => {
    const { service, tx } = makeService(UserRole.MANAGER);
    await service.replaceOverrides(
      tenantId,
      'manager-1',
      [{ permission: FinancePermission.FIN_VIEW, allowed: false }],
      'admin-1',
    );
    const audit = tx.auditLog.create.mock.calls[0][0].data;
    expect(audit.entityType).toBe('finance_user_permission');
    expect(audit.metadata.before).toEqual([
      { permission: FinancePermission.FIN_VIEW, allowed: true },
    ]);
    expect(audit.metadata.after).toEqual([
      { permission: FinancePermission.FIN_VIEW, allowed: false },
    ]);
  });
});

function entryRow(over: Record<string, unknown> = {}) {
  return {
    id: 'entry-1',
    tenantId,
    direction: FinanceDirection.PAYABLE,
    description: 'Fornecedor X',
    chartAccountId: 'chart-1',
    costCenterId: null,
    accountId: null,
    companyId: null,
    contactId: null,
    amount: new Prisma.Decimal('300.00'),
    discount: new Prisma.Decimal('0'),
    interestFine: new Prisma.Decimal('0'),
    competenceDate: new Date('2026-12-01T00:00:00.000Z'),
    dueDate: new Date('2027-01-10T00:00:00.000Z'),
    status: FinanceEntryStatus.OPEN,
    recurrence: 'INSTALLMENTS',
    installments: [
      {
        id: 'i1',
        number: 1,
        amount: new Prisma.Decimal('100.00'),
        status: FinanceEntryStatus.OPEN,
      },
      {
        id: 'i2',
        number: 2,
        amount: new Prisma.Decimal('100.00'),
        status: FinanceEntryStatus.OPEN,
      },
      {
        id: 'i3',
        number: 3,
        amount: new Prisma.Decimal('100.00'),
        status: FinanceEntryStatus.OPEN,
      },
    ],
    ...over,
  };
}

function entriesServiceWithTx(tx: Record<string, unknown>) {
  const prisma = {
    withTenant: jest.fn((_t: string, fn: (tx: unknown) => unknown) => fn(tx)),
    financeEntry: {
      findFirst: jest.fn().mockResolvedValue(entryRow()),
      findMany: jest.fn().mockResolvedValue([]),
    },
  } as unknown as PrismaService;
  return new FinanceEntriesService(prisma, {
    executeCreate: jest.fn(),
  } as unknown as IdempotencyService);
}

describe('lançamentos: cross-tenant, PARTIAL, reconciliação, OVERDUE', () => {
  it('update com companyId de outro tenant é recusado (400) e não grava', async () => {
    const tx = {
      financeEntry: {
        findFirst: jest.fn().mockResolvedValue(entryRow()),
        updateMany: jest.fn(),
      },
      company: { findFirst: jest.fn().mockResolvedValue(null) },
      auditLog: { create: jest.fn() },
    };
    const service = entriesServiceWithTx(tx);
    await expect(
      service.update(tenantId, 'entry-1', { companyId: 'company-de-outro-tenant' }, 'admin-1'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(tx.financeEntry.updateMany).not.toHaveBeenCalled();
  });

  it('update com contactId de outro tenant é recusado (400)', async () => {
    const tx = {
      financeEntry: {
        findFirst: jest.fn().mockResolvedValue(entryRow()),
        updateMany: jest.fn(),
      },
      contact: { findFirst: jest.fn().mockResolvedValue(null) },
      auditLog: { create: jest.fn() },
    };
    const service = entriesServiceWithTx(tx);
    await expect(
      service.update(tenantId, 'entry-1', { contactId: 'contact-de-outro-tenant' }, 'admin-1'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(tx.financeEntry.updateMany).not.toHaveBeenCalled();
  });

  it('PARTIAL não edita nem cancela (409)', async () => {
    const tx = {
      financeEntry: {
        findFirst: jest.fn().mockResolvedValue(entryRow({ status: FinanceEntryStatus.PARTIAL })),
        updateMany: jest.fn(),
      },
      auditLog: { create: jest.fn() },
    };
    const service = entriesServiceWithTx(tx);
    await expect(
      service.update(tenantId, 'entry-1', { description: 'nova' }, 'admin-1'),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(service.cancel(tenantId, 'entry-1', 'admin-1')).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(tx.financeEntry.updateMany).not.toHaveBeenCalled();
  });

  it('editar valor de parcelado reconcilia parcelas (soma = novo total, resto na última)', async () => {
    const installmentUpdates: { id: string; amount: string }[] = [];
    const tx = {
      financeEntry: {
        findFirst: jest
          .fn()
          .mockResolvedValueOnce(entryRow())
          .mockResolvedValue(entryRow({ amount: new Prisma.Decimal('100.00') })),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      financeInstallment: {
        updateMany: jest.fn(async ({ where, data }: never) => {
          const w = where as { id: string };
          const d = data as { amount: Prisma.Decimal };
          installmentUpdates.push({ id: w.id, amount: d.amount.toFixed(2) });
          return { count: 1 };
        }),
      },
      auditLog: { create: jest.fn().mockResolvedValue({ id: 'audit-1' }) },
    };
    const service = entriesServiceWithTx(tx);
    await service.update(tenantId, 'entry-1', { amount: '100.00' }, 'admin-1');
    expect(installmentUpdates.map((i) => i.amount)).toEqual(['33.33', '33.33', '33.34']);
    const audit = tx.auditLog.create.mock.calls[0][0].data;
    expect(audit.metadata.before.amount).toBe('300.00');
    expect(audit.metadata.after.amount).toBe('100.00');
    expect(audit.metadata.after.installments).toEqual([
      { number: 1, amount: '33.33' },
      { number: 2, amount: '33.33' },
      { number: 3, amount: '33.34' },
    ]);
  });

  it('filtro OVERDUE deriva por vencimento (OPEN/PARTIAL vencidos)', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const prisma = { financeEntry: { findMany } } as unknown as PrismaService;
    const service = new FinanceEntriesService(prisma, {
      executeCreate: jest.fn(),
    } as unknown as IdempotencyService);
    await service.findAll(tenantId, { status: FinanceEntryStatus.OVERDUE });
    const where = findMany.mock.calls[0][0].where;
    expect(where.status).toEqual({
      in: [FinanceEntryStatus.OPEN, FinanceEntryStatus.PARTIAL],
    });
    expect(where.dueDate.lt).toBeInstanceOf(Date);

    await service.findAll(tenantId, { status: FinanceEntryStatus.OPEN });
    const openWhere = findMany.mock.calls[1][0].where;
    expect(openWhere.status).toBe(FinanceEntryStatus.OPEN);
    expect(openWhere.dueDate.gte).toBeInstanceOf(Date);
  });

  it('enrich: PARTIAL vencido aparece OVERDUE; SETTLED vencido não', () => {
    const service = entriesServiceWithTx({});
    const past = new Date(Date.now() - 86400000);
    expect(
      service.enrich(entryRow({ status: FinanceEntryStatus.PARTIAL, dueDate: past }) as never)
        .paymentState,
    ).toBe('OVERDUE');
    expect(
      service.enrich(entryRow({ status: FinanceEntryStatus.SETTLED, dueDate: past }) as never)
        .paymentState,
    ).toBe('SETTLED');
  });
});

describe('dinheiro string decimal (sem float)', () => {
  it('DTO rejeita number e string sem 2 casas; aceita "1234.56"', async () => {
    const base = {
      direction: FinanceDirection.PAYABLE,
      description: 'Fornecedor X',
      chartAccountId: 'chart-1',
      competenceDate: '2026-12-01T00:00:00.000Z',
      dueDate: '2027-01-10T00:00:00.000Z',
    };
    for (const amount of [1234.56, '1234.5', '1234', '1.234,56', '-10.00']) {
      const errors = await validate(plainToInstance(CreateFinanceEntryDto, { ...base, amount }));
      expect(errors.some((e) => e.property === 'amount')).toBe(true);
    }
    const ok = await validate(
      plainToInstance(CreateFinanceEntryDto, { ...base, amount: '1234.56' }),
    );
    expect(ok).toEqual([]);
  });

  it('service rejeita number direto (defesa além do DTO)', () => {
    expect(() => parseMoney(10.5 as never, 'amount')).toThrow(BadRequestException);
    expect(parseMoney('10.50', 'amount').toFixed(2)).toBe('10.50');
  });

  it('DTO de conta rejeita openingBalance number; aceita string com sinal', async () => {
    const bad = await validate(
      plainToInstance(CreateFinanceAccountDto, {
        name: 'Caixa',
        kind: FinanceAccountKind.CASH_DRAWER,
        openingBalance: 100,
      }),
    );
    expect(bad.some((e) => e.property === 'openingBalance')).toBe(true);
    const ok = await validate(
      plainToInstance(CreateFinanceAccountDto, {
        name: 'Caixa',
        kind: FinanceAccountKind.CASH_DRAWER,
        openingBalance: '-100.00',
      }),
    );
    expect(ok).toEqual([]);
  });

  it('agência/conta completas são mascaradas no backend', () => {
    expect(maskAccountField('12345678')).toBe('****5678');
    expect(maskAccountField('****5678')).toBe('****5678');
    expect(maskAccountField('1234')).toBe('1234');
    expect(maskAccountField(undefined)).toBeUndefined();
  });
});

describe('contas: responsável cross-tenant e máscara na gravação', () => {
  it('create com responsibleUserId de outro tenant é recusado', async () => {
    const tx = {
      user: { findFirst: jest.fn().mockResolvedValue(null) },
      financeAccount: { create: jest.fn() },
      auditLog: { create: jest.fn() },
    };
    const executeCreate = jest.fn(async (opts: { create: (t: unknown) => Promise<unknown> }) => ({
      result: await opts.create(tx),
      replayed: false,
      status: 201,
    }));
    const service = new FinanceAccountsService(
      {} as PrismaService,
      {
        executeCreate,
      } as unknown as IdempotencyService,
    );
    await expect(
      service.createIdempotent(
        tenantId,
        {
          name: 'Caixa',
          kind: FinanceAccountKind.CASH_DRAWER,
          responsibleUserId: 'user-de-outro-tenant',
        },
        { actorId: 'admin-1', idempotencyKey: 'k1' },
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(tx.financeAccount.create).not.toHaveBeenCalled();
  });

  it('número completo de conta nunca é gravado (só mascarado)', async () => {
    const tx = {
      user: { findFirst: jest.fn().mockResolvedValue({ id: 'u1' }) },
      financeAccount: {
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({
          id: 'acc-1',
          bank: null,
          agencyMasked: data.agencyMasked,
          accountMasked: data.accountMasked,
          openingBalance: data.openingBalance,
          responsibleUserId: null,
          active: true,
          ...data,
        })),
      },
      auditLog: { create: jest.fn().mockResolvedValue({ id: 'audit-1' }) },
    };
    const executeCreate = jest.fn(async (opts: { create: (t: unknown) => Promise<unknown> }) => ({
      result: await opts.create(tx),
      replayed: false,
      status: 201,
    }));
    const service = new FinanceAccountsService(
      {} as PrismaService,
      {
        executeCreate,
      } as unknown as IdempotencyService,
    );
    await service.createIdempotent(
      tenantId,
      {
        name: 'Banco',
        kind: FinanceAccountKind.CHECKING,
        agencyMasked: '12345',
        accountMasked: '987654321',
        openingBalance: '1000.00',
      },
      { actorId: 'admin-1', idempotencyKey: 'k2' },
    );
    const data = tx.financeAccount.create.mock.calls[0][0].data;
    expect(data.agencyMasked).toBe('****2345');
    expect(data.accountMasked).toBe('****4321');
    expect(data.openingBalance).toBeInstanceOf(Prisma.Decimal);
  });
});

describe('idempotência: replayRoles e repetição com a mesma chave', () => {
  it('todas as criações financeiras aceitam replay de MANAGER autorizado', async () => {
    const seen: { operationId: string; replayRoles: UserRole[] }[] = [];
    const executeCreate = jest.fn(async (opts: never) => {
      const o = opts as { operationId: string; replayRoles: UserRole[] };
      seen.push({ operationId: o.operationId, replayRoles: o.replayRoles });
      return { result: { id: 'x' }, replayed: false, status: 201 };
    });
    const idempotency = { executeCreate } as unknown as IdempotencyService;
    const prisma = {
      financeChartAccount: { findFirst: jest.fn().mockResolvedValue(null) },
    } as unknown as PrismaService;

    await new FinanceAccountsService(prisma, idempotency).createIdempotent(tenantId, {
      name: 'Caixa',
      kind: FinanceAccountKind.CASH_DRAWER,
    });
    await new FinanceChartAccountsService(prisma, idempotency).createIdempotent(tenantId, {
      code: '3.1.01',
      name: 'Receita',
      type: 'REVENUE' as never,
    });
    await new FinanceCostCentersService(prisma, idempotency).createIdempotent(tenantId, {
      code: 'CC1',
      name: 'Operação',
    });
    await new FinanceEntriesService(prisma, idempotency).createIdempotent(tenantId, {
      direction: FinanceDirection.PAYABLE,
      description: 'Fornecedor X',
      chartAccountId: 'chart-1',
      amount: '10.00',
      competenceDate: '2026-12-01T00:00:00.000Z',
      dueDate: '2027-01-10T00:00:00.000Z',
    });

    expect(seen.map((s) => s.operationId).sort()).toEqual([
      'finance.account.create',
      'finance.chart-account.create',
      'finance.cost-center.create',
      'finance.entry.create',
    ]);
    for (const s of seen) {
      expect(s.replayRoles).toContain(UserRole.ADMIN);
      expect(s.replayRoles).toContain(UserRole.MANAGER);
    }
  });

  it('repetição com a mesma chave não cria de novo (create roda 1 vez)', async () => {
    // Fake fiel ao contrato do IdempotencyService: mesma chave+payload
    // devolve o recurso gravado sem reexecutar o create.
    const store = new Map<string, unknown>();
    let createRuns = 0;
    const executeCreate = jest.fn(async (opts: never) => {
      const o = opts as {
        attempt?: { idempotencyKey?: string };
        create: (tx: unknown) => Promise<unknown>;
      };
      const key = o.attempt?.idempotencyKey ?? '';
      if (store.has(key)) return { result: store.get(key), replayed: true, status: 201 };
      createRuns += 1;
      const result = await o.create({});
      store.set(key, result);
      return { result, replayed: false, status: 201 };
    });
    const tx = {
      financeChartAccount: { findFirst: jest.fn().mockResolvedValue({ active: true }) },
      financeEntry: {
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({
          id: 'entry-1',
          ...data,
        })),
        findFirst: jest.fn().mockResolvedValue({ id: 'entry-1', installments: [] }),
      },
      auditLog: { create: jest.fn().mockResolvedValue({ id: 'audit-1' }) },
    };
    // O fake acima chama create({}); redireciona para o tx controlado.
    executeCreate.mockImplementation(async (opts: never) => {
      const o = opts as {
        attempt?: { idempotencyKey?: string };
        create: (tx: unknown) => Promise<unknown>;
      };
      const key = o.attempt?.idempotencyKey ?? '';
      if (store.has(key)) return { result: store.get(key), replayed: true, status: 201 };
      createRuns += 1;
      const result = await o.create(tx);
      store.set(key, result);
      return { result, replayed: false, status: 201 };
    });
    const service = new FinanceEntriesService(
      {} as PrismaService,
      {
        executeCreate,
      } as unknown as IdempotencyService,
    );
    const dto = {
      direction: FinanceDirection.PAYABLE,
      description: 'Fornecedor X',
      chartAccountId: 'chart-1',
      amount: '10.00',
      competenceDate: '2026-12-01T00:00:00.000Z',
      dueDate: '2027-01-10T00:00:00.000Z',
    };
    const first = await service.createIdempotent(
      tenantId,
      dto,
      { actorId: 'manager-1', idempotencyKey: 'mesma-chave' },
      'manager-1',
    );
    const second = await service.createIdempotent(
      tenantId,
      dto,
      { actorId: 'manager-1', idempotencyKey: 'mesma-chave' },
      'manager-1',
    );
    expect(first.replayed).toBe(false);
    expect(second.replayed).toBe(true);
    expect(createRuns).toBe(1);
    expect(tx.financeEntry.create).toHaveBeenCalledTimes(1);
    expect(tx.auditLog.create).toHaveBeenCalledTimes(1);
  });
});
