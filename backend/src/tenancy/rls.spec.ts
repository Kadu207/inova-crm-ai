import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CallHandler, ExecutionContext } from '@nestjs/common';
import { Observable, of, throwError } from 'rxjs';
import { createPrismaClient } from '../prisma/prisma-client.factory';
import { getRequestTenantId, runWithTenant } from './tenant-context';
import { TenantRlsInterceptor } from './tenant-rls.interceptor';

describe('tenant-context ALS', () => {
  it('exposes tenantId only inside runWithTenant', () => {
    expect(getRequestTenantId()).toBeUndefined();
    const value = runWithTenant('tenant-a', () => getRequestTenantId());
    expect(value).toBe('tenant-a');
    expect(getRequestTenantId()).toBeUndefined();
  });
});

describe('TenantRlsInterceptor', () => {
  const interceptor = new TenantRlsInterceptor();

  function mockContext(tenantId?: string): ExecutionContext {
    return {
      switchToHttp: () => ({
        getRequest: () => ({ tenantId }),
      }),
    } as ExecutionContext;
  }

  it('propagates ALS through Observable handlers', (done) => {
    const alsHandler: CallHandler = {
      handle: () =>
        new Observable<string | undefined>((subscriber) => {
          subscriber.next(getRequestTenantId());
          subscriber.complete();
        }),
    };

    interceptor.intercept(mockContext('t-99'), alsHandler).subscribe({
      next: (id) => {
        expect(id).toBe('t-99');
      },
      complete: () => done(),
      error: done,
    });
  });

  it('passes through when tenantId missing', (done) => {
    const handler: CallHandler = {
      handle: () => of('ok'),
    };
    interceptor.intercept(mockContext(undefined), handler).subscribe({
      next: (v) => expect(v).toBe('ok'),
      complete: () => done(),
      error: done,
    });
  });

  it('forwards errors', (done) => {
    const handler: CallHandler = {
      handle: () => throwError(() => new Error('boom')),
    };
    interceptor.intercept(mockContext('t1'), handler).subscribe({
      next: () => done(new Error('should not next')),
      error: (err: Error) => {
        expect(err.message).toBe('boom');
        done();
      },
    });
  });
});

describe('RLS migration SQL', () => {
  const sql = readFileSync(
    join(__dirname, '../../prisma/migrations/20260720050000_tenant_rls/migration.sql'),
    'utf8',
  );

  const tables = [
    'users',
    'tenant_configs',
    'companies',
    'contacts',
    'leads',
    'pipelines',
    'pipeline_stages',
    'opportunities',
    'tasks',
    'products',
    'services',
    'conversations',
    'audit_logs',
    'proposals',
    'contracts',
    'invoices',
    'payments',
    'outbox_events',
  ];

  it('enables and forces RLS on all domain tables', () => {
    for (const table of tables) {
      expect(sql).toContain(`'${table}'`);
    }
    expect(sql).toContain('ENABLE ROW LEVEL SECURITY');
    expect(sql).toContain('FORCE ROW LEVEL SECURITY');
    expect(sql).toContain('app.tenant_id');
    expect(sql).not.toMatch(/ARRAY\[[^\]]*'tenants'/);
  });
});

describe('RLS migration SQL (Spec 029 webhook/bulk/custom)', () => {
  const sql = readFileSync(
    join(__dirname, '../../prisma/migrations/20260818013000_rls_webhook_bulk_custom/migration.sql'),
    'utf8',
  );

  const tables = ['webhook_subscriptions', 'bulk_jobs', 'custom_field_definitions'];

  it('enables and forces RLS on Spec 022/024/025 tables', () => {
    for (const table of tables) {
      expect(sql).toContain(`'${table}'`);
    }
    expect(sql).toContain('ENABLE ROW LEVEL SECURITY');
    expect(sql).toContain('FORCE ROW LEVEL SECURITY');
    expect(sql).toContain('app.tenant_id');
    expect(sql).toContain('tenant_isolation');
  });
});

const isolationDescribe = process.env.RUN_RLS_INTEGRATION === '1' ? describe : describe.skip;

isolationDescribe('RLS isolation (integration)', () => {
  let prisma: ReturnType<typeof createPrismaClient>;

  beforeAll(() => {
    prisma = createPrismaClient();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('tenant A cannot read tenant B leads without matching app.tenant_id', async () => {
    const tenantA = await prisma.tenant.create({
      data: { slug: `rls-a-${Date.now()}`, name: 'RLS A' },
    });
    const tenantB = await prisma.tenant.create({
      data: { slug: `rls-b-${Date.now()}`, name: 'RLS B' },
    });

    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantA.id}, true)`;
      await tx.lead.create({
        data: { tenantId: tenantA.id, title: 'Lead A', status: 'NEW', source: 'MANUAL' },
      });
    });

    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantB.id}, true)`;
      await tx.lead.create({
        data: { tenantId: tenantB.id, title: 'Lead B', status: 'NEW', source: 'MANUAL' },
      });
    });

    const seenAsA = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantA.id}, true)`;
      return tx.$queryRaw<{ title: string }[]>`SELECT title FROM leads ORDER BY title`;
    });

    const seenAsB = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantB.id}, true)`;
      return tx.$queryRaw<{ title: string }[]>`SELECT title FROM leads ORDER BY title`;
    });

    expect(seenAsA.map((r) => r.title)).toEqual(['Lead A']);
    expect(seenAsB.map((r) => r.title)).toEqual(['Lead B']);

    const seenWithoutContext = await prisma.$queryRaw<{ title: string }[]>`SELECT title FROM leads`;
    expect(seenWithoutContext).toEqual([]);

    await expect(
      prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantA.id}, true)`;
        await tx.lead.create({
          data: { tenantId: tenantB.id, title: 'Cross write', status: 'NEW', source: 'MANUAL' },
        });
      }),
    ).rejects.toThrow();

    const crossUpdate = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantA.id}, true)`;
      return tx.lead.updateMany({
        where: { tenantId: tenantB.id },
        data: { title: 'Hijacked' },
      });
    });
    expect(crossUpdate.count).toBe(0);

    // Cleanup under each tenant context
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantA.id}, true)`;
      await tx.lead.deleteMany({ where: { tenantId: tenantA.id } });
    });
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantB.id}, true)`;
      await tx.lead.deleteMany({ where: { tenantId: tenantB.id } });
    });
    await prisma.tenant.deleteMany({ where: { id: { in: [tenantA.id, tenantB.id] } } });
  });
});

describe('RLS migration SQL (propostas/OS)', () => {
  const sql = readFileSync(
    join(__dirname, '../../prisma/migrations/20261224010000_propostas_os/migration.sql'),
    'utf8',
  );

  const tables = [
    'proposal_items',
    'service_orders',
    'service_order_items',
    'service_order_entries',
    'document_sequences',
  ];

  it('toda tabela nova nasce com RLS e isolamento por tenant na mesma migration', () => {
    for (const table of tables) {
      expect(sql).toContain(`CREATE TABLE "${table}"`);
      expect(sql).toContain(`'${table}'`);
    }
    expect(sql).toContain('ENABLE ROW LEVEL SECURITY');
    expect(sql).toContain('FORCE ROW LEVEL SECURITY');
    expect(sql).toContain('tenant_isolation');
    expect(sql).toContain('app.tenant_id');
  });

  it('migration é aditiva: sem DROP de tabela/coluna nem DELETE', () => {
    expect(sql).not.toMatch(/DROP TABLE|DROP COLUMN|DELETE FROM/i);
  });
});

isolationDescribe('RLS isolation propostas/OS (integration)', () => {
  let prisma: ReturnType<typeof createPrismaClient>;

  beforeAll(() => {
    prisma = createPrismaClient();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('tenant A não lê nem escreve proposta/OS do tenant B', async () => {
    const tenantA = await prisma.tenant.create({
      data: { slug: `rls-prop-a-${Date.now()}`, name: 'RLS Prop A' },
    });
    const tenantB = await prisma.tenant.create({
      data: { slug: `rls-prop-b-${Date.now()}`, name: 'RLS Prop B' },
    });

    const proposalB = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantB.id}, true)`;
      const proposal = await tx.proposal.create({
        data: { tenantId: tenantB.id, title: 'Proposta B', number: 'PROP-2026-0001' },
      });
      await tx.proposalItem.create({
        data: {
          tenantId: tenantB.id,
          proposalId: proposal.id,
          kind: 'SERVICE',
          description: 'Serviço B',
          unitValue: 100,
          totalValue: 100,
        },
      });
      const order = await tx.serviceOrder.create({
        data: { tenantId: tenantB.id, title: 'OS B', number: 'OS-2026-0001' },
      });
      await tx.serviceOrderItem.create({
        data: {
          tenantId: tenantB.id,
          serviceOrderId: order.id,
          kind: 'SERVICE',
          description: 'Serviço OS B',
          unitValue: 100,
          totalValue: 100,
        },
      });
      await tx.serviceOrderEntry.create({
        data: { tenantId: tenantB.id, serviceOrderId: order.id, entryDate: new Date() },
      });
      await tx.documentSequence.create({
        data: { tenantId: tenantB.id, kind: 'PROPOSAL', year: 2026, lastValue: 1 },
      });
      return proposal;
    });

    // Leitura cruzada: nada do tenant B aparece para o tenant A.
    const seenAsA = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantA.id}, true)`;
      return {
        proposals: await tx.proposal.findMany({ where: { tenantId: tenantB.id } }),
        proposalItems: await tx.$queryRaw<{ id: string }[]>`SELECT id FROM proposal_items`,
        orders: await tx.$queryRaw<{ id: string }[]>`SELECT id FROM service_orders`,
        orderItems: await tx.$queryRaw<{ id: string }[]>`SELECT id FROM service_order_items`,
        entries: await tx.$queryRaw<{ id: string }[]>`SELECT id FROM service_order_entries`,
        sequences: await tx.$queryRaw<{ id: string }[]>`SELECT id FROM document_sequences`,
      };
    });
    expect(seenAsA.proposals).toEqual([]);
    expect(seenAsA.proposalItems).toEqual([]);
    expect(seenAsA.orders).toEqual([]);
    expect(seenAsA.orderItems).toEqual([]);
    expect(seenAsA.entries).toEqual([]);
    expect(seenAsA.sequences).toEqual([]);

    // Escrita cruzada é recusada pela política (WITH CHECK).
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantA.id}, true)`;
        await tx.serviceOrder.create({
          data: { tenantId: tenantB.id, title: 'OS invasora' },
        });
      }),
    ).rejects.toThrow();

    const crossUpdate = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantA.id}, true)`;
      return tx.proposal.updateMany({
        where: { id: proposalB.id },
        data: { title: 'Hijacked' },
      });
    });
    expect(crossUpdate.count).toBe(0);

    // Cleanup dentro do contexto do dono.
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantB.id}, true)`;
      await tx.serviceOrderEntry.deleteMany({ where: { tenantId: tenantB.id } });
      await tx.serviceOrderItem.deleteMany({ where: { tenantId: tenantB.id } });
      await tx.serviceOrder.deleteMany({ where: { tenantId: tenantB.id } });
      await tx.proposalItem.deleteMany({ where: { tenantId: tenantB.id } });
      await tx.proposal.deleteMany({ where: { tenantId: tenantB.id } });
      await tx.documentSequence.deleteMany({ where: { tenantId: tenantB.id } });
    });
    await prisma.tenant.deleteMany({ where: { id: { in: [tenantA.id, tenantB.id] } } });
  });
});
