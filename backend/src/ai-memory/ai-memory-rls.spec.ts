import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createPrismaClient } from '../prisma/prisma-client.factory';

/**
 * Spec 075 fatia 1 — garantias de RLS/isolamento da memória permanente.
 * Parte estática (sem banco) + integração cross-tenant gated por
 * RUN_RLS_INTEGRATION=1 (roda no ambiente do Carlos/CI).
 */

const MEMORY_TABLES = ['ai_memory_items', 'ai_memory_access_log'];

describe('RLS migration SQL (Spec 075 — memória permanente)', () => {
  const sql = readFileSync(
    join(__dirname, '../../prisma/migrations/20261229120000_memoria_permanente/migration.sql'),
    'utf8',
  );

  it('toda tabela nova nasce com RLS e isolamento por tenant na mesma migration', () => {
    for (const table of MEMORY_TABLES) {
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

  it('cria o índice FTS português para busca', () => {
    expect(sql).toContain('ai_memory_items_fts_idx');
    expect(sql).toContain("to_tsvector('portuguese'");
  });

  it('migration é aditiva: sem DROP de tabela/coluna nem DELETE', () => {
    expect(sql).not.toMatch(/DROP TABLE|DROP COLUMN|DELETE FROM/i);
  });

  it('não altera tabelas existentes (conversations/conversation_messages/ai_suggestions)', () => {
    expect(sql).not.toMatch(
      /ALTER TABLE "conversations"|ALTER TABLE "conversation_messages"|ALTER TABLE "ai_suggestions"/i,
    );
  });
});

const isolationDescribe = process.env.RUN_RLS_INTEGRATION === '1' ? describe : describe.skip;

isolationDescribe('RLS isolation memória permanente (integration)', () => {
  let prisma: ReturnType<typeof createPrismaClient>;

  beforeAll(() => {
    prisma = createPrismaClient();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('tenant A não lê nem escreve memória do tenant B', async () => {
    const tenantA = await prisma.tenant.create({
      data: { slug: `mem-a-${Date.now()}`, name: 'Mem A' },
    });
    const tenantB = await prisma.tenant.create({
      data: { slug: `mem-b-${Date.now()}`, name: 'Mem B' },
    });

    const created = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantB.id}, true)`;
      const item = await tx.aiMemoryItem.create({
        data: {
          tenantId: tenantB.id,
          scope: 'CONTACT',
          subjectId: 'contact-b',
          kind: 'FACT',
          content: 'Cliente B prefere atendimento por WhatsApp',
        },
      });
      return item.id;
    });

    const seenAsA = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantA.id}, true)`;
      return tx.$queryRaw<{ id: string }[]>`SELECT id FROM ai_memory_items`;
    });
    expect(seenAsA).toEqual([]);

    const noContext = await prisma.$queryRaw<{ id: string }[]>`SELECT id FROM ai_memory_items`;
    expect(noContext).toEqual([]);

    await expect(
      prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantA.id}, true)`;
        await tx.aiMemoryItem.create({
          data: { tenantId: tenantB.id, scope: 'TENANT', kind: 'FACT', content: 'invasora' },
        });
      }),
    ).rejects.toThrow();

    const crossUpdate = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantA.id}, true)`;
      return tx.aiMemoryItem.updateMany({
        where: { id: created },
        data: { content: 'Hijacked' },
      });
    });
    expect(crossUpdate.count).toBe(0);

    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantB.id}, true)`;
      await tx.aiMemoryItem.deleteMany({ where: { tenantId: tenantB.id } });
    });
    await prisma.tenant.deleteMany({ where: { id: { in: [tenantA.id, tenantB.id] } } });
  });
});
