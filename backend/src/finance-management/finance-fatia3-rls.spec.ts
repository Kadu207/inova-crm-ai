import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createPrismaClient } from '../prisma/prisma-client.factory';

/**
 * Spec 071 fatia 3a — garantias de RLS/isolamento das baixas e da maquininha.
 *
 * A parte estática (sem banco) prova que a migration nasce com RLS em cada
 * tabela nova, na MESMA migration, que é aditiva e que NÃO toca
 * invoices/payments/finance_entries (a ligação comercial é a fatia 3b). A parte
 * de integração (gated por RUN_RLS_INTEGRATION=1, como as demais) exige um
 * PostgreSQL real com o papel restrito; sem banco fica em skip.
 */

const FATIA3_TABLES = ['finance_card_fee_rules', 'finance_settlements'];

describe('RLS migration SQL (Spec 071 fatia 3a — baixas + maquininha)', () => {
  const sql = readFileSync(
    join(
      __dirname,
      '../../prisma/migrations/20270102120000_finance_fatia3_settlements/migration.sql',
    ),
    'utf8',
  );

  it('toda tabela nova nasce com RLS e isolamento por tenant na mesma migration', () => {
    for (const table of FATIA3_TABLES) {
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

  it('não altera invoices/payments/finance_entries (ligação comercial é a fatia 3b)', () => {
    expect(sql).not.toMatch(
      /ALTER TABLE "invoices"|ALTER TABLE "payments"|ALTER TABLE "finance_entries"/i,
    );
  });

  it('FKs compostas (tenant_id, ref) → (tenant_id, id); SET NULL só na coluna; conta RESTRICT', () => {
    for (const ref of [
      'FOREIGN KEY ("tenant_id", "entry_id") REFERENCES "finance_entries"("tenant_id", "id")',
      'FOREIGN KEY ("tenant_id", "installment_id") REFERENCES "finance_installments"("tenant_id", "id")',
      'FOREIGN KEY ("tenant_id", "account_id") REFERENCES "finance_accounts"("tenant_id", "id")',
      'FOREIGN KEY ("tenant_id", "card_fee_rule_id") REFERENCES "finance_card_fee_rules"("tenant_id", "id")',
      'FOREIGN KEY ("tenant_id", "created_by_id") REFERENCES "users"("tenant_id", "id")',
      'FOREIGN KEY ("tenant_id", "reversed_by_id") REFERENCES "users"("tenant_id", "id")',
    ]) {
      expect(sql).toContain(ref);
    }
    expect(sql).toContain('ON DELETE SET NULL ("card_fee_rule_id")');
    expect(sql).toContain('ON DELETE SET NULL ("reversed_by_id")');
    // baixa nunca apaga conta/caixa com histórico.
    expect(sql).toContain('ON DELETE RESTRICT');
    // uniques-alvo (tenant_id, id) das próprias tabelas novas.
    expect(sql).toContain('"finance_card_fee_rules_tenant_id_id_key"');
    expect(sql).toContain('"finance_settlements_tenant_id_id_key"');
  });

  it('CHECKs de dinheiro/estado: líquido = valor − taxa, % 0..100, método de cartão', () => {
    expect(sql).toContain('finance_settlements_amounts_sane');
    expect(sql).toContain('"net_amount" = "amount" - "fee_amount"');
    expect(sql).toContain('finance_card_fee_rules_sane');
    expect(sql).toContain("\"method\" IN ('CREDIT_CARD', 'DEBIT_CARD')");
  });
});

const isolationDescribe = process.env.RUN_RLS_INTEGRATION === '1' ? describe : describe.skip;

isolationDescribe('RLS isolation financeiro fatia 3a (integration)', () => {
  let prisma: ReturnType<typeof createPrismaClient>;

  beforeAll(() => {
    prisma = createPrismaClient();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('tenant A não lê nem escreve baixas/taxas do tenant B', async () => {
    const tenantA = await prisma.tenant.create({
      data: { slug: `fin3-a-${Date.now()}`, name: 'Fin3 A' },
    });
    const tenantB = await prisma.tenant.create({
      data: { slug: `fin3-b-${Date.now()}`, name: 'Fin3 B' },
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
      const settlement = await tx.financeSettlement.create({
        data: {
          tenantId: tenantB.id,
          entryId: entry.id,
          accountId: account.id,
          amount: 100,
          method: 'CASH',
          netAmount: 100,
        },
      });
      await tx.financeCardFeeRule.create({
        data: {
          tenantId: tenantB.id,
          brand: 'VISA',
          method: 'CREDIT_CARD',
          installments: 1,
          feePercent: 2.5,
          settlementDays: 30,
        },
      });
      return { entryId: entry.id, accountId: account.id, settlementId: settlement.id };
    });

    // Leitura cruzada: tenant A não vê nada do tenant B.
    const seenAsA = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantA.id}, true)`;
      return {
        settlements: await tx.$queryRaw<{ id: string }[]>`SELECT id FROM finance_settlements`,
        rules: await tx.$queryRaw<{ id: string }[]>`SELECT id FROM finance_card_fee_rules`,
      };
    });
    expect(seenAsA.settlements).toEqual([]);
    expect(seenAsA.rules).toEqual([]);

    // Sem contexto de tenant, nada é visível.
    const noContext = await prisma.$queryRaw<{ id: string }[]>`SELECT id FROM finance_settlements`;
    expect(noContext).toEqual([]);

    // Escrita cruzada recusada pela política (WITH CHECK).
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantA.id}, true)`;
        await tx.financeSettlement.create({
          data: {
            tenantId: tenantB.id,
            entryId: created.entryId,
            accountId: created.accountId,
            amount: 10,
            method: 'CASH',
            netAmount: 10,
          },
        });
      }),
    ).rejects.toThrow();

    // Update cruzado não atinge nenhuma linha.
    const crossUpdate = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantA.id}, true)`;
      return tx.financeSettlement.updateMany({
        where: { id: created.settlementId },
        data: { reference: 'Hijacked' },
      });
    });
    expect(crossUpdate.count).toBe(0);

    // FK composta: baixa do tenant B apontando parcela/lançamento inexistente é
    // recusada pelo banco mesmo com contexto B.
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantB.id}, true)`;
        await tx.$executeRaw`
          INSERT INTO finance_settlements
            (id, tenant_id, entry_id, account_id, amount, method, net_amount,
             reversed, settled_at, created_at, updated_at)
          VALUES ('set-cross-tenant', ${tenantB.id}, 'entry-inexistente',
                  ${created.accountId}, 10, 'CASH', 10, false, now(), now(), now())`;
      }),
    ).rejects.toThrow();

    // Cleanup no contexto do dono.
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantB.id}, true)`;
      await tx.financeSettlement.deleteMany({ where: { tenantId: tenantB.id } });
      await tx.financeCardFeeRule.deleteMany({ where: { tenantId: tenantB.id } });
      await tx.financeEntry.deleteMany({ where: { tenantId: tenantB.id } });
      await tx.financeAccount.deleteMany({ where: { tenantId: tenantB.id } });
      await tx.financeChartAccount.deleteMany({ where: { tenantId: tenantB.id } });
    });
    await prisma.tenant.deleteMany({ where: { id: { in: [tenantA.id, tenantB.id] } } });
  });
});
