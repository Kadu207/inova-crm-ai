import { randomUUID } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { runWithTenant } from '../tenancy/tenant-context';
import { EventsService } from './events.service';

/**
 * Spec 061 fatia 2a — provas em Postgres real (RLS forçada, papel
 * restrito crm_app): lease do outbox com flushers concorrentes, dedup
 * inbound/outbound entre tenants e acesso negado sem contexto.
 * Gated como a fatia 1: RUN_IDEMPOTENCY_INTEGRATION=1.
 */
const integrationDescribe =
  process.env.RUN_IDEMPOTENCY_INTEGRATION === '1' ? describe : describe.skip;

integrationDescribe('Spec 061 fatia 2a — lease/dedup (Postgres real)', () => {
  jest.setTimeout(120_000);
  const prisma = new PrismaService();
  const config = { get: () => undefined } as never;
  const stamp = Date.now();
  let tenantA = '';
  let tenantB = '';

  beforeAll(async () => {
    tenantA = (await prisma.tenant.create({ data: { slug: `f2a-a-${stamp}`, name: 'A' } })).id;
    tenantB = (await prisma.tenant.create({ data: { slug: `f2a-b-${stamp}`, name: 'B' } })).id;
  });

  it('dois flushers concorrentes publicam cada linha uma vez; lease expirado recupera', async () => {
    const events = new EventsService(prisma, config);
    const published: string[] = [];
    const channel = {
      publish: (_e: string, _r: string, content: Buffer) => {
        published.push(JSON.parse(content.toString()).eventId);
        return true;
      },
    };
    await runWithTenant(tenantA, async () => {
      for (let i = 0; i < 5; i++) {
        await prisma.outboxEvent.create({
          data: {
            tenantId: tenantA,
            eventType: 'lead.created',
            correlationId: randomUUID(),
            idempotencyKey: `f2a-${stamp}-${i}`,
            payload: { leadId: `l${i}` },
          },
        });
      }
      // Linha de flusher morto: claim com lease expirado.
      await prisma.outboxEvent.create({
        data: {
          tenantId: tenantA,
          eventType: 'lead.created',
          correlationId: randomUUID(),
          idempotencyKey: `f2a-${stamp}-morto`,
          payload: { leadId: 'morto' },
          claimToken: 'token-morto',
          claimExpiresAt: new Date(Date.now() - 1000),
          attempts: 1,
        },
      });
    });
    (events as unknown as { channel: unknown }).channel = channel;
    await Promise.all([events.flushOutbox(), events.flushOutbox(), events.flushOutbox()]);
    const mine = published.filter((id) => id.startsWith(`f2a-${stamp}`));
    expect(mine).toHaveLength(6);
    expect(new Set(mine).size).toBe(6);
    const rows = await runWithTenant(tenantA, async () =>
      prisma.outboxEvent.findMany({ where: { tenantId: tenantA } }),
    );
    expect(rows.every((r) => r.publishedAt !== null && r.claimToken === null)).toBe(true);
  });

  it('RLS: tenant B não lê nem escreve dedup/ledger do tenant A; sem contexto nega', async () => {
    await runWithTenant(tenantA, async () => {
      await prisma.webhookInboundEvent.create({
        data: {
          tenantId: tenantA,
          provider: 'chatwoot',
          eventId: `message_created:${stamp}`,
          ownerToken: randomUUID(),
          state: 'completed',
        },
      });
    });
    const seenByB = await runWithTenant(tenantB, async () =>
      prisma.webhookInboundEvent.findMany({ where: {} }),
    );
    expect(seenByB.filter((r) => r.tenantId === tenantA)).toHaveLength(0);

    // Mesmo event_id em outro tenant é independente (sem oráculo).
    await runWithTenant(tenantB, async () => {
      const row = await prisma.webhookInboundEvent.create({
        data: {
          tenantId: tenantB,
          provider: 'chatwoot',
          eventId: `message_created:${stamp}`,
          ownerToken: randomUUID(),
          state: 'completed',
        },
      });
      expect(row.tenantId).toBe(tenantB);
    });

    // Escrita cruzada: contexto B tentando gravar como A é negada pela RLS.
    await expect(
      runWithTenant(tenantB, async () =>
        prisma.webhookInboundEvent.create({
          data: {
            tenantId: tenantA,
            provider: 'n8n',
            eventId: `cross-${stamp}`,
            ownerToken: randomUUID(),
          },
        }),
      ),
    ).rejects.toThrow();

    // Sem contexto de tenant, o delegate recusa (fail-closed).
    await expect(prisma.webhookDelivery.findMany({ where: {} })).rejects.toThrow(
      /requires tenant context/,
    );
  });
});
