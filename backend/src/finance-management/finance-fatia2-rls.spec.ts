import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createPrismaClient } from '../prisma/prisma-client.factory';

/**
 * Spec 071 fatia 2 — garantias de RLS/isolamento multi-tenant.
 *
 * A parte estática (sem banco) prova que a migration nasce com RLS em cada
 * tabela nova, na MESMA migration, e que é aditiva. A parte de integração
 * (gated por RUN_RLS_INTEGRATION=1, como as demais do projeto) exige um
 * PostgreSQL real com o papel restrito; neste ambiente de desenvolvimento
 * sem banco ela fica em skip — roda no ambiente do Carlos / CI.
 */

const FINANCE_TABLES = [
  'finance_accounts',
  'finance_chart_accounts',
  'finance_cost_centers',
  'finance_entries',
  'finance_installments',
  'finance_user_permissions',
];

describe('RLS migration SQL (Spec 071 fatia 2 — financeiro de gestão)', () => {
  const sql = readFileSync(
    join(__dirname, '../../prisma/migrations/20261228140000_finance_fatia2/migration.sql'),
    'utf8',
  );

  it('toda tabela nova nasce com RLS e isolamento por tenant na mesma migration', () => {
    for (const table of FINANCE_TABLES) {
      expect(sql).toContain(`CREATE TABLE IF NOT EXISTS "${table}"`);
      expect(sql).toContain(`'${table}'`);
    }
    expect(sql).toContain('ENABLE ROW LEVEL SECURITY');
    expect(sql).toContain('FORCE ROW LEVEL SECURITY');
    expect(sql).toContain('tenant_isolation');
    expect(sql).toContain('app.tenant_id');
  });

  it('concede apenas DML ao papel restrito crm_app (sem DDL)', () => {
    expect(sql).toContain('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE');
    expect(sql).toContain('TO crm_app');
    expect(sql).not.toMatch(/GRANT ALL|GRANT .*CREATE/i);
  });

  it('dinheiro em DECIMAL(15,2), nunca float/double', () => {
    expect(sql).toContain('DECIMAL(15,2)');
    expect(sql).not.toMatch(/DOUBLE PRECISION|\bFLOAT\b|\bREAL\b/i);
  });

  it('migration é aditiva: sem DROP de tabela/coluna nem DELETE', () => {
    expect(sql).not.toMatch(/DROP TABLE|DROP COLUMN|DELETE FROM/i);
  });

  it('não altera tabelas existentes (invoices/payments/proposals)', () => {
    expect(sql).not.toMatch(
      /ALTER TABLE "invoices"|ALTER TABLE "payments"|ALTER TABLE "proposals"/i,
    );
  });
});

const isolationDescribe = process.env.RUN_RLS_INTEGRATION === '1' ? describe : describe.skip;

isolationDescribe('RLS isolation financeiro fatia 2 (integration)', () => {
  let prisma: ReturnType<typeof createPrismaClient>;

  beforeAll(() => {
    prisma = createPrismaClient();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('tenant A não lê nem escreve lançamentos/contas do tenant B', async () => {
    const tenantA = await prisma.tenant.create({
      data: { slug: `fin-a-${Date.now()}`, name: 'Fin A' },
    });
    const tenantB = await prisma.tenant.create({
      data: { slug: `fin-b-${Date.now()}`, name: 'Fin B' },
    });

    const created = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantB.id}, true)`;
      const chart = await tx.financeChartAccount.create({
        data: { tenantId: tenantB.id, code: '3.1.01', name: 'Receita B', type: 'REVENUE' },
      });
      const account = await tx.financeAccount.create({
        data: { tenantId: tenantB.id, name: 'Caixa B', kind: 'CASH_DRAWER' },
      });
      const entry = await tx.financeEntry.create({
        data: {
          tenantId: tenantB.id,
          direction: 'RECEIVABLE',
          description: 'Lançamento B',
          chartAccountId: chart.id,
          amount: 100,
          competenceDate: new Date(),
          dueDate: new Date(),
        },
      });
      return { chartId: chart.id, accountId: account.id, entryId: entry.id };
    });

    // Leitura cruzada: tenant A não vê nada do tenant B.
    const seenAsA = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantA.id}, true)`;
      return {
        entries: await tx.$queryRaw<{ id: string }[]>`SELECT id FROM finance_entries`,
        accounts: await tx.$queryRaw<{ id: string }[]>`SELECT id FROM finance_accounts`,
        charts: await tx.$queryRaw<{ id: string }[]>`SELECT id FROM finance_chart_accounts`,
      };
    });
    expect(seenAsA.entries).toEqual([]);
    expect(seenAsA.accounts).toEqual([]);
    expect(seenAsA.charts).toEqual([]);

    // Sem contexto de tenant, nada é visível.
    const noContext = await prisma.$queryRaw<{ id: string }[]>`SELECT id FROM finance_entries`;
    expect(noContext).toEqual([]);

    // Escrita cruzada recusada pela política (WITH CHECK).
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantA.id}, true)`;
        await tx.financeAccount.create({
          data: { tenantId: tenantB.id, name: 'Invasora', kind: 'CASH_DRAWER' },
        });
      }),
    ).rejects.toThrow();

    // Update cruzado não atinge nenhuma linha.
    const crossUpdate = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantA.id}, true)`;
      return tx.financeEntry.updateMany({
        where: { id: created.entryId },
        data: { description: 'Hijacked' },
      });
    });
    expect(crossUpdate.count).toBe(0);

    // Cleanup no contexto do dono.
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantB.id}, true)`;
      await tx.financeEntry.deleteMany({ where: { tenantId: tenantB.id } });
      await tx.financeAccount.deleteMany({ where: { tenantId: tenantB.id } });
      await tx.financeChartAccount.deleteMany({ where: { tenantId: tenantB.id } });
    });
    await prisma.tenant.deleteMany({ where: { id: { in: [tenantA.id, tenantB.id] } } });
  });
});
