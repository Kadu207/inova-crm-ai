import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createPrismaClient } from '../prisma/prisma-client.factory';

/**
 * Spec 076 Fatia 0 — RLS/isolamento dos campos novos de cadastro em contacts.
 *
 * Parte estática (sem banco): a migration é aditiva e as colunas novas herdam
 * a policy tenant_isolation que `contacts` já tem (20260720050000_tenant_rls).
 * Parte de integração (gated por RUN_RLS_INTEGRATION=1, como as demais do
 * projeto): PostgreSQL real prova que um tenant não lê nem escreve os campos
 * novos de outro. Sem banco neste ambiente de dev, fica em skip.
 */

const MIGRATION = join(
  __dirname,
  '../../prisma/migrations/20270101010000_cadastro_cliente_pf_pj/migration.sql',
);
const TENANT_RLS = join(
  __dirname,
  '../../prisma/migrations/20260720050000_tenant_rls/migration.sql',
);

describe('Spec 076 — migration aditiva de cadastro em contacts', () => {
  const sql = readFileSync(MIGRATION, 'utf8');

  it('adiciona as 5 colunas de identidade, idempotente', () => {
    for (const col of [
      'ADD COLUMN IF NOT EXISTS "person_type" "ClientType"',
      'ADD COLUMN IF NOT EXISTS "document" TEXT',
      'ADD COLUMN IF NOT EXISTS "instagram" TEXT',
      'ADD COLUMN IF NOT EXISTS "phone_secondary" TEXT',
      'ADD COLUMN IF NOT EXISTS "whatsapp" TEXT',
    ]) {
      expect(sql).toContain(col);
    }
  });

  it('reusa o enum ClientType (não recria) e só toca a tabela contacts', () => {
    expect(sql).not.toMatch(/CREATE TYPE "ClientType"/);
    expect(sql).toContain('ALTER TABLE "contacts"');
    expect(sql).not.toMatch(/ALTER TABLE "(proposals|service_orders|companies)"/);
  });

  it('é aditiva: sem DROP/DELETE e sem backfill', () => {
    expect(sql).not.toMatch(/DROP TABLE|DROP COLUMN|DELETE FROM/i);
    expect(sql).not.toMatch(/UPDATE "contacts"\s+SET/i);
  });

  it('grant defensivo de DML a crm_app (sem DDL)', () => {
    expect(sql).toContain('GRANT SELECT, INSERT, UPDATE ON "contacts" TO "crm_app"');
    expect(sql).not.toMatch(/GRANT ALL|GRANT .*CREATE/i);
  });

  it('contacts já tinha RLS tenant_isolation — colunas novas herdam a policy', () => {
    const base = readFileSync(TENANT_RLS, 'utf8');
    expect(base).toContain("'contacts'");
    expect(base).toContain('ENABLE ROW LEVEL SECURITY');
    expect(base).toContain('FORCE ROW LEVEL SECURITY');
    expect(base).toContain('tenant_isolation');
    expect(base).toContain('app.tenant_id');
  });
});

const isolationDescribe = process.env.RUN_RLS_INTEGRATION === '1' ? describe : describe.skip;

isolationDescribe('RLS isolation cadastro contacts (integration)', () => {
  let prisma: ReturnType<typeof createPrismaClient>;

  beforeAll(() => {
    prisma = createPrismaClient();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('tenant A não lê nem escreve os campos novos do contato de tenant B', async () => {
    const tenantA = await prisma.tenant.create({
      data: { slug: `ct-a-${Date.now()}`, name: 'Contatos A' },
    });
    const tenantB = await prisma.tenant.create({
      data: { slug: `ct-b-${Date.now()}`, name: 'Contatos B' },
    });

    const contact = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantB.id}, true)`;
      return tx.contact.create({
        data: {
          tenantId: tenantB.id,
          name: 'Cliente B',
          personType: 'PF',
          document: '529.982.247-25',
          whatsapp: '(31) 99999-8888',
          instagram: 'clienteb',
        },
      });
    });

    // Leitura cruzada: tenant A não vê o contato (nem os campos novos) de B.
    const seenAsA = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantA.id}, true)`;
      return tx.$queryRaw<{ id: string; document: string | null }[]>`
        SELECT id, document FROM contacts`;
    });
    expect(seenAsA).toEqual([]);

    // Sem contexto de tenant, nada é visível.
    const noContext = await prisma.$queryRaw<{ id: string }[]>`SELECT id FROM contacts`;
    expect(noContext).toEqual([]);

    // Update cruzado dos campos novos não atinge nenhuma linha (WITH CHECK/USING).
    const crossUpdate = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantA.id}, true)`;
      return tx.contact.updateMany({
        where: { id: contact.id },
        data: { document: '111.111.111-11', instagram: 'hijack' },
      });
    });
    expect(crossUpdate.count).toBe(0);

    // Controle positivo: no contexto de B os campos novos são legíveis.
    const seenAsB = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantB.id}, true)`;
      return tx.$queryRaw<{ document: string | null; instagram: string | null }[]>`
        SELECT document, instagram FROM contacts WHERE id = ${contact.id}`;
    });
    expect(seenAsB[0]?.document).toBe('529.982.247-25');
    expect(seenAsB[0]?.instagram).toBe('clienteb');

    // Controle POSITIVO de escrita: no contexto do próprio tenant B, o UPDATE dos
    // campos novos atinge a própria linha (count === 1) — complementa o count === 0
    // do update cruzado acima — e o valor é confirmado na leitura seguinte.
    const ownUpdate = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantB.id}, true)`;
      return tx.contact.updateMany({
        where: { id: contact.id },
        data: { document: '390.533.447-05', instagram: 'clienteb-atualizado' },
      });
    });
    expect(ownUpdate.count).toBe(1);

    const afterOwnUpdate = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantB.id}, true)`;
      return tx.$queryRaw<{ document: string | null; instagram: string | null }[]>`
        SELECT document, instagram FROM contacts WHERE id = ${contact.id}`;
    });
    expect(afterOwnUpdate[0]?.document).toBe('390.533.447-05');
    expect(afterOwnUpdate[0]?.instagram).toBe('clienteb-atualizado');

    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantB.id}, true)`;
      await tx.contact.deleteMany({ where: { tenantId: tenantB.id } });
    });
    await prisma.tenant.deleteMany({ where: { id: { in: [tenantA.id, tenantB.id] } } });
  });
});
