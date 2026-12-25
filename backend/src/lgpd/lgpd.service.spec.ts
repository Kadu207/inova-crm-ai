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
    const linkWhere = JSON.stringify(deleteMany.mock.calls.at(-1)?.[0].where);
    expect(linkWhere).toContain('t1');
    expect(linkWhere).toContain('expiresAt');
    expect(linkWhere).toContain('revokedAt');
    for (const call of updateMany.mock.calls) {
      expect(call[0].data).toEqual({ acceptanceTokenHash: null });
      expect(JSON.stringify(call[0].where)).toContain('acceptanceTokenExpiresAt');
      expect(JSON.stringify(call[0].where)).toContain('t1');
    }
  });
});
