import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { LgpdService } from './lgpd.service';
import { PrismaService } from '../prisma/prisma.service';

describe('LgpdService', () => {
  let service: LgpdService;
  const deleteMany = jest.fn().mockResolvedValue({ count: 0 });
  const tx = {
    company: { deleteMany },
    contact: { deleteMany },
    lead: { deleteMany },
    opportunity: { deleteMany },
    task: { deleteMany },
    product: { deleteMany },
    service: { deleteMany },
    refreshToken: { deleteMany },
    auditLog: { deleteMany },
    fieldClientLink: { deleteMany },
    proposal: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
    serviceOrder: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
    notificationDelivery: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
    idempotencyRecord: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
    fieldSyncOperation: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
  };
  const prisma = {
    tenant: { findMany: jest.fn() },
    withTenant: jest.fn((_tenantId: string, fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
  };
  const config = { get: jest.fn((key: string, def?: string) => def) };

  beforeEach(async () => {
    jest.clearAllMocks();
    deleteMany.mockResolvedValue({ count: 0 });
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        LgpdService,
        { provide: PrismaService, useValue: prisma },
        { provide: ConfigService, useValue: config },
      ],
    }).compile();
    service = module.get(LgpdService);
  });

  it('purgeExpired hard-deletes soft-deleted rows per tenant via withTenant', async () => {
    config.get.mockImplementation((key: string, def?: string) =>
      key === 'LGPD_PURGE_RETENTION_DAYS' ? '30' : def,
    );
    prisma.tenant.findMany.mockResolvedValue([{ id: 't1' }, { id: 't2' }]);
    deleteMany
      .mockResolvedValueOnce({ count: 1 }) // t1 company
      .mockResolvedValueOnce({ count: 0 })
      .mockResolvedValueOnce({ count: 2 }) // t1 lead
      .mockResolvedValueOnce({ count: 0 })
      .mockResolvedValueOnce({ count: 0 })
      .mockResolvedValueOnce({ count: 0 })
      .mockResolvedValueOnce({ count: 0 })
      .mockResolvedValue({ count: 0 }); // t2 all zeros

    const result = await service.purgeExpired();

    expect(result.retentionDays).toBe(30);
    expect(result.purged.companies).toBe(1);
    expect(result.purged.leads).toBe(2);
    expect(prisma.tenant.findMany).toHaveBeenCalled();
    expect(prisma.withTenant).toHaveBeenCalledTimes(2);
    expect(prisma.withTenant).toHaveBeenCalledWith('t1', expect.any(Function));
    expect(prisma.withTenant).toHaveBeenCalledWith('t2', expect.any(Function));
    expect(deleteMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          tenantId: 't1',
          deletedAt: expect.objectContaining({ lte: expect.any(Date) }),
        }),
      }),
    );
  });
});

describe('LgpdService retention spec 041', () => {
  it('purge inclui refresh tokens mortos e audit logs antigos por tenant', async () => {
    const deleteMany = jest.fn().mockResolvedValue({ count: 1 });
    const tx: any = {
      company: { deleteMany },
      contact: { deleteMany },
      lead: { deleteMany },
      opportunity: { deleteMany },
      task: { deleteMany },
      product: { deleteMany },
      service: { deleteMany },
      refreshToken: { deleteMany },
      auditLog: { deleteMany },
      fieldClientLink: { deleteMany },
      proposal: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
      serviceOrder: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
      notificationDelivery: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
      idempotencyRecord: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
      fieldSyncOperation: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
    };
    const prisma: any = {
      tenant: { findMany: jest.fn().mockResolvedValue([{ id: 't1' }]) },
      withTenant: jest.fn((_i: string, fn: any) => fn(tx)),
    };
    const config: any = { get: jest.fn((_k: string, d?: string) => d) };
    const svc = new LgpdService(prisma, config);
    const result = await svc.purgeExpired();
    expect(result.purged.refreshTokens).toBe(1);
    expect(result.purged.auditLogs).toBe(1);
    const wheres = deleteMany.mock.calls.map((c: any) => JSON.stringify(c[0].where));
    expect(wheres.some((w: string) => w.includes('expiresAt'))).toBe(true);
    expect(wheres.some((w: string) => w.includes('createdAt'))).toBe(true);
    expect(wheres.every((w: string) => w.includes('t1'))).toBe(true);
  });
});

describe('LgpdService purge spec 049 — token morto', () => {
  it('apaga link de acompanhamento expirado/revogado e limpa hash de aceite expirado, por tenant', async () => {
    const deleteMany = jest.fn().mockResolvedValue({ count: 2 });
    const updateMany = jest.fn().mockResolvedValue({ count: 3 });
    const tx = {
      company: { deleteMany },
      contact: { deleteMany },
      lead: { deleteMany },
      opportunity: { deleteMany },
      task: { deleteMany },
      product: { deleteMany },
      service: { deleteMany },
      refreshToken: { deleteMany },
      auditLog: { deleteMany },
      fieldClientLink: { deleteMany },
      proposal: { updateMany },
      serviceOrder: { updateMany },
      notificationDelivery: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
      idempotencyRecord: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
      fieldSyncOperation: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
    };
    const prisma = {
      tenant: { findMany: jest.fn().mockResolvedValue([{ id: 't1' }]) },
      withTenant: jest.fn((_i: string, fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
    };
    const config = { get: jest.fn((_k: string, d?: string) => d) };
    const svc = new LgpdService(prisma as never, config as never);
    const result = await svc.purgeExpired();
    expect(result.purged.fieldClientLinks).toBe(2);
    expect(result.purged.acceptanceTokensCleared).toBe(6);
    const linkCall = deleteMany.mock.calls.find(
      (c: any) =>
        JSON.stringify(c[0].where).includes('fieldClientLink') ||
        (Array.isArray(c[0].where.OR) && JSON.stringify(c[0].where.OR).includes('revokedAt')),
    );
    const linkWhere = JSON.stringify(linkCall?.[0].where);
    expect(linkWhere).toContain('t1');
    expect(linkWhere).toContain('expiresAt');
    expect(linkWhere).toContain('revokedAt');
    // refresh token + link de acompanhamento: dois expurgos com OR.
    expect(deleteMany.mock.calls.filter((c: any) => Array.isArray(c[0].where.OR)).length).toBe(2);
    for (const call of updateMany.mock.calls) {
      expect(call[0].data).toEqual({ acceptanceTokenHash: null });
      expect(JSON.stringify(call[0].where)).toContain('acceptanceTokenExpiresAt');
      expect(JSON.stringify(call[0].where)).toContain('t1');
    }
  });
});

describe('LgpdService spec 061 fatia 3b — retenção ledger/idempotência', () => {
  it('limpa texto terminal antigo, expurga expirados e repetir é no-op', async () => {
    const zero = jest.fn().mockResolvedValue({ count: 0 });
    let texts = 2;
    let records = 3;
    let syncs = 1;
    const tx: any = {
      company: { deleteMany: zero },
      contact: { deleteMany: zero },
      lead: { deleteMany: zero },
      opportunity: { deleteMany: zero },
      task: { deleteMany: zero },
      product: { deleteMany: zero },
      service: { deleteMany: zero },
      refreshToken: { deleteMany: zero },
      auditLog: { deleteMany: zero },
      fieldClientLink: { deleteMany: zero },
      proposal: { updateMany: zero },
      serviceOrder: { updateMany: zero },
      notificationDelivery: {
        updateMany: jest.fn(async () => {
          const c = texts;
          texts = 0;
          return { count: c };
        }),
      },
      idempotencyRecord: {
        deleteMany: jest.fn(async () => {
          const c = records;
          records = 0;
          return { count: c };
        }),
      },
      fieldSyncOperation: {
        deleteMany: jest.fn(async () => {
          const c = syncs;
          syncs = 0;
          return { count: c };
        }),
      },
    };
    const prisma: any = {
      tenant: { findMany: jest.fn().mockResolvedValue([{ id: 't1' }]) },
      withTenant: jest.fn((_i: string, fn: any) => fn(tx)),
    };
    const config: any = { get: jest.fn((_k: string, d?: string) => d) };
    const svc = new LgpdService(prisma, config);
    const first = await svc.purgeExpired();
    expect(first.purged.notificationTextsCleared).toBe(2);
    expect(first.purged.idempotencyRecords).toBe(3);
    expect(first.purged.fieldSyncOperations).toBe(1);
    const textWhere = tx.notificationDelivery.updateMany.mock.calls[0][0];
    expect(textWhere.data).toEqual({ text: '' });
    expect(textWhere.where.tenantId).toBe('t1');
    expect(textWhere.where.state.in).toEqual(['sent', 'unknown', 'failed']);
    const second = await svc.purgeExpired();
    expect(second.purged.notificationTextsCleared).toBe(0);
    expect(second.purged.idempotencyRecords).toBe(0);
    expect(second.purged.fieldSyncOperations).toBe(0);
  });
});
