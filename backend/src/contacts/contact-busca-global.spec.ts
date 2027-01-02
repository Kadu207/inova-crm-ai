import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Prisma } from '../generated/prisma/client';
import { createPrismaClient } from '../prisma/prisma-client.factory';
import { buildContactSearchSql } from './contacts.service';
import { buildContactSearchPlan, ContactSearchField } from './contact-search-query';

/**
 * Spec 076 Fatia 1 — Busca Global.
 *
 * Parte estática (sem banco): a migration só cria extensões + função IMMUTABLE
 * + índices de expressão GIN trgm (aditiva, sem coluna, RLS herdada).
 * Parte de integração (gated por RUN_RLS_INTEGRATION=1): Postgres real prova o
 * casamento por trecho, ordenação, isolamento de tenant e o vínculo do SUPPORT.
 * A migration precisa estar aplicada (extensões + immutable_unaccent).
 */

const MIGRATION = join(
  __dirname,
  '../../prisma/migrations/20270102010000_busca_global_contatos/migration.sql',
);

describe('Spec 076 Fatia 1 — migration de índices da Busca Global', () => {
  const sql = readFileSync(MIGRATION, 'utf8');

  it('cria as extensões pg_trgm e unaccent de forma idempotente', () => {
    expect(sql).toContain('CREATE EXTENSION IF NOT EXISTS pg_trgm');
    expect(sql).toContain('CREATE EXTENSION IF NOT EXISTS unaccent');
  });

  it('define immutable_unaccent como IMMUTABLE (para indexar o nome)', () => {
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION immutable_unaccent\(text\)/);
    expect(sql).toMatch(/\bIMMUTABLE\b/);
    expect(sql).toContain("unaccent('unaccent', $1)");
  });

  it('cria 5 índices GIN trgm parciais (só contatos vivos), um por campo', () => {
    for (const idx of [
      'idx_contacts_search_name',
      'idx_contacts_search_document',
      'idx_contacts_search_email',
      'idx_contacts_search_phone',
      'idx_contacts_search_instagram',
    ]) {
      expect(sql).toContain(`"${idx}"`);
    }
    expect(sql.match(/USING gin/g)?.length).toBe(5);
    expect(sql.match(/gin_trgm_ops/g)?.length).toBe(5);
    expect(sql.match(/WHERE "deleted_at" IS NULL/g)?.length).toBe(5);
  });

  it('é aditiva: sem coluna/tabela nova, sem DROP, só toca contacts', () => {
    expect(sql).not.toMatch(/ADD COLUMN|CREATE TABLE|DROP /i);
    expect(sql).not.toMatch(/ALTER TABLE "(proposals|service_orders|companies)"/);
    expect(sql).not.toMatch(/CREATE POLICY|ENABLE ROW LEVEL SECURITY/i);
    expect(sql).toContain('ON "contacts"');
  });
});

const dbDescribe = process.env.RUN_RLS_INTEGRATION === '1' ? describe : describe.skip;

dbDescribe('Busca Global — casamento/ordenação/isolamento (integration)', () => {
  let prisma: ReturnType<typeof createPrismaClient>;
  const ids: string[] = [];

  async function asTenant<T>(
    tenantId: string,
    run: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    return prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
      return run(tx);
    });
  }

  async function runSearch(
    tenantId: string,
    q: string,
    opts: { supportSub?: string | null; limit?: number; fields?: ContactSearchField[] } = {},
  ) {
    const plan = buildContactSearchPlan(q, opts.fields);
    const sql = buildContactSearchSql(
      tenantId,
      plan,
      opts.supportSub ?? null,
      (opts.limit ?? 10) + 1,
    );
    return asTenant(tenantId, (tx) => tx.$queryRaw(sql)) as Promise<Record<string, unknown>[]>;
  }

  let tenantA: string;
  let tenantB: string;

  beforeAll(async () => {
    prisma = createPrismaClient();
    const a = await prisma.tenant.create({ data: { slug: `bg-a-${Date.now()}`, name: 'BG A' } });
    const b = await prisma.tenant.create({ data: { slug: `bg-b-${Date.now()}`, name: 'BG B' } });
    tenantA = a.id;
    tenantB = b.id;

    const seed = (data: Prisma.ContactUncheckedCreateInput) =>
      asTenant(data.tenantId, (tx) => tx.contact.create({ data })) as Promise<{ id: string }>;

    const joao = await seed({
      tenantId: tenantA,
      name: 'João da Silva',
      personType: 'PF',
      document: '529.982.247-25',
      phone: '(31) 3333-4444',
      whatsapp: '(31) 99784-0377',
      email: 'joao@example.com',
      instagram: 'tiinova',
    });
    await seed({
      tenantId: tenantA,
      name: 'Maria Souza',
      personType: 'PF',
      document: '111.444.777-35',
      email: 'maria@example.com',
    });
    const bContact = await seed({
      tenantId: tenantB,
      name: 'João da Silva',
      personType: 'PF',
      document: '529.982.247-25',
    });
    ids.push(joao.id, bContact.id);
  });

  afterAll(async () => {
    await asTenant(tenantA, (tx) => tx.contact.deleteMany({ where: { tenantId: tenantA } }));
    await asTenant(tenantB, (tx) => tx.contact.deleteMany({ where: { tenantId: tenantB } }));
    await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
    await prisma.$disconnect();
  });

  it('nome acento-insensível por palavra (critério 1)', async () => {
    for (const q of ['joao silva', 'joão silva', 'Silva, João']) {
      const rows = await runSearch(tenantA, q);
      expect(rows.some((r) => r.name === 'João da Silva')).toBe(true);
    }
  });

  it('CPF por trecho, com e sem máscara (critério 2)', async () => {
    for (const q of ['529982', '247-25', '982.247']) {
      const rows = await runSearch(tenantA, q);
      expect(rows.some((r) => r.id === ids[0])).toBe(true);
    }
  });

  it('telefone/WhatsApp por trecho, com DDI/máscara (critério 3)', async () => {
    for (const q of ['31997840377', '+55 31 99784-0377', '9784']) {
      const rows = await runSearch(tenantA, q);
      expect(rows.some((r) => r.id === ids[0])).toBe(true);
    }
  });

  it('instagram e e-mail (critério 4)', async () => {
    expect((await runSearch(tenantA, '@tiinova')).some((r) => r.id === ids[0])).toBe(true);
    expect((await runSearch(tenantA, 'tii')).some((r) => r.id === ids[0])).toBe(true);
    expect((await runSearch(tenantA, 'maria@')).some((r) => r.name === 'Maria Souza')).toBe(true);
  });

  it('fields=document não retorna quando só casa no nome (critério 6)', async () => {
    const rows = await runSearch(tenantA, 'joao silva', { fields: ['document'] });
    expect(rows).toEqual([]);
  });

  it('isolamento de tenant: A não acha o contato exato de B (critério 12)', async () => {
    const rows = await runSearch(tenantB, '529982'); // existe em A e B (mesmo doc)
    // No contexto de B só vem o contato de B.
    expect(rows.every((r) => r.id !== ids[0])).toBe(true);
    expect(rows.some((r) => r.id === ids[1])).toBe(true);
  });

  it('estável: 3 execuções idênticas (critério 15)', async () => {
    const a = await runSearch(tenantA, 'joao');
    const b = await runSearch(tenantA, 'joao');
    const c = await runSearch(tenantA, 'joao');
    expect(a.map((r) => r.id)).toEqual(b.map((r) => r.id));
    expect(b.map((r) => r.id)).toEqual(c.map((r) => r.id));
  });
});
