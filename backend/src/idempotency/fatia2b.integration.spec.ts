import { randomUUID } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { runWithTenant } from '../tenancy/tenant-context';
import { EventsService } from '../events/events.service';
import { CustomFieldsService } from '../custom-fields/custom-fields.service';
import { ContactsService } from '../contacts/contacts.service';
import { LeadsService } from '../leads/leads.service';
import { ProposalsService } from '../proposals/proposals.service';
import { BulkService } from '../bulk/bulk.service';
import { NotificationsService } from '../notifications/notifications.service';
import { WebhookSubscriptionsService } from '../webhook-subscriptions/webhook-subscriptions.service';
import { ProposalItemKind, UserRole } from '../generated/prisma/client';

/**
 * Spec 061 fatia 2b/3 — provas em Postgres real (RLS forçada, papel
 * restrito crm_app): ledger de notificações isolado por tenant e sem
 * reenvio em sent/unknown, criação classe C repetida/paralela = um
 * efeito, inbound Chatwoot duplicado não duplica lead/nota, aprovação
 * de proposta em corrida = uma auditoria, bulk import repetido não
 * duplica linhas, retry de webhook de saída reenvia o mesmo event_id.
 * Gated: RUN_IDEMPOTENCY_INTEGRATION=1 com migrations aplicadas.
 */
const integrationDescribe =
  process.env.RUN_IDEMPOTENCY_INTEGRATION === '1' ? describe : describe.skip;

integrationDescribe('Spec 061 fatia 2b/3 — idempotência (Postgres real)', () => {
  jest.setTimeout(120_000);
  const prisma = new PrismaService();
  const config = { get: () => undefined } as never;
  const events = new EventsService(prisma, config);
  const customFields = new CustomFieldsService(prisma);
  const contacts = new ContactsService(prisma, customFields);
  const leads = new LeadsService(prisma, events, customFields);
  const proposals = new ProposalsService(prisma);
  const storage = { putObject: async () => undefined } as never;
  const bulk = new BulkService(prisma, storage);
  const notifications = new NotificationsService(prisma);
  const webhookSubs = new WebhookSubscriptionsService(prisma);

  const stamp = Date.now();
  // Requisição autenticada roda com ALS do tenant (guard); aqui idem.
  const asA = <T>(fn: () => Promise<T>): Promise<T> =>
    runWithTenant(tenantA, async () => await fn());
  let tenantA = '';
  let tenantB = '';
  let adminA = '';

  async function makeUser(tenantId: string, email: string, role: UserRole) {
    return prisma.withTenant(tenantId, async (tx) => {
      const user = await tx.user.create({
        data: { tenantId, email, passwordHash: 'x', name: email, role },
      });
      return user.id;
    });
  }

  beforeAll(async () => {
    tenantA = (await prisma.tenant.create({ data: { slug: `f2b-a-${stamp}`, name: 'A' } })).id;
    tenantB = (await prisma.tenant.create({ data: { slug: `f2b-b-${stamp}`, name: 'B' } })).id;
    adminA = await makeUser(tenantA, `admin-${stamp}@t.local`, UserRole.ADMIN);
    await makeUser(tenantB, `admin-b-${stamp}@t.local`, UserRole.ADMIN);
  });

  afterAll(async () => {
    await prisma.onModuleDestroy();
  });

  it('ledger: sent nunca reenvia, unknown nunca reenvia, failed reenvia no sweep', async () => {
    let sends = 0;
    const sent = await notifications.deliverOnce({
      tenantId: tenantA,
      kind: 'test',
      dedupKey: `sent-${stamp}`,
      text: 'oi',
      send: async () => {
        sends += 1;
        return { outcome: 'sent' as const };
      },
    });
    const again = await notifications.deliverOnce({
      tenantId: tenantA,
      kind: 'test',
      dedupKey: `sent-${stamp}`,
      text: 'oi',
      send: async () => {
        sends += 1;
        return { outcome: 'sent' as const };
      },
    });
    expect(sent.delivered).toBe(true);
    expect(again.duplicate).toBe(true);
    expect(sends).toBe(1);

    const unknown = await notifications.deliverOnce({
      tenantId: tenantA,
      kind: 'test',
      dedupKey: `unknown-${stamp}`,
      text: 'oi',
      send: async () => {
        sends += 1;
        return { outcome: 'unknown' as const, error: 'timeout' };
      },
    });
    expect(unknown.state).toBe('unknown');
    const sweep = await notifications.retryPending(tenantA, async () => {
      sends += 1;
      return { outcome: 'sent' as const };
    });
    expect(sweep.retried).toBe(0);
    expect(sends).toBe(2);

    const failed = await notifications.deliverOnce({
      tenantId: tenantA,
      kind: 'test',
      dedupKey: `failed-${stamp}`,
      text: 'oi',
      send: async () => ({ outcome: 'failed' as const, error: 'http 500' }),
    });
    expect(failed.state).toBe('failed');
    const retry = await notifications.retryPending(tenantA, async () => {
      sends += 1;
      return { outcome: 'sent' as const };
    });
    expect(retry).toEqual({ retried: 1, delivered: 1 });
    expect(sends).toBe(3);
  });

  it('ledger: RLS isola tenant e contexto ausente não lê nada', async () => {
    const asB = await runWithTenant(
      tenantB,
      async () => await prisma.notificationDelivery.findMany({ where: { tenantId: tenantA } }),
    );
    expect(asB).toHaveLength(0);
    // Sem contexto o delegate recusa (fail-closed) antes do RLS.
    await expect(
      prisma.notificationDelivery.findMany({ where: { tenantId: tenantA } }),
    ).rejects.toThrow(/requires tenant context/);
    const asA = await runWithTenant(
      tenantA,
      async () => await prisma.notificationDelivery.findMany({ where: { tenantId: tenantA } }),
    );
    expect(asA.length).toBeGreaterThan(0);
  });

  it('classe C: contato repetido sequencial e 10× paralelo = um contato', async () => {
    const key = randomUUID();
    const dto = { name: `Maria ${stamp}`, email: `maria-${stamp}@t.local` };
    const first = await asA(() =>
      contacts.createIdempotent(tenantA, dto, adminA, {
        actorId: adminA,
        idempotencyKey: key,
      }),
    );
    const second = await asA(() =>
      contacts.createIdempotent(tenantA, dto, adminA, {
        actorId: adminA,
        idempotencyKey: key,
      }),
    );
    expect(second.replayed).toBe(true);
    expect(second.result.id).toBe(first.result.id);

    const parallelKey = randomUUID();
    const parallelDto = { name: `João ${stamp}`, email: `joao-${stamp}@t.local` };
    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        asA(() =>
          contacts.createIdempotent(tenantA, parallelDto, adminA, {
            actorId: adminA,
            idempotencyKey: parallelKey,
          }),
        ),
      ),
    );
    expect(new Set(results.map((r) => r.result.id)).size).toBe(1);
    expect(results.filter((r) => !r.replayed)).toHaveLength(1);
    const rows = await runWithTenant(
      tenantA,
      async () =>
        await prisma.contact.findMany({ where: { tenantId: tenantA, email: parallelDto.email } }),
    );
    expect(rows).toHaveLength(1);
  });

  it('inbound Chatwoot duplicado (mesmo messageId) não duplica lead nem nota', async () => {
    const messageId = 900_000_000 + (stamp % 1_000_000);
    const dto = {
      name: 'Cliente Inbound',
      phone: `+55319${String(stamp).slice(-8)}`,
      message: 'quero orçamento',
      messageId,
      conversationId: 700_000 + (stamp % 100_000),
      event: 'message_created',
      channel: 'Channel::Whatsapp',
    };
    const first = await asA(() => leads.inboundFromChatwoot(tenantA, dto as never));
    const second = await asA(() => leads.inboundFromChatwoot(tenantA, dto as never));
    expect(first?.id).toBeTruthy();
    expect(second?.id).toBe(first?.id);
    const notes = (second?.notes ?? '').split(String(messageId)).length - 1;
    expect(notes).toBeLessThanOrEqual(1);
  });

  it('classe B: aprovação de proposta em corrida = uma auditoria', async () => {
    const actor = { sub: adminA, role: UserRole.ADMIN };
    const created = await asA(() =>
      proposals.createIdempotent(
        tenantA,
        actor as never,
        {
          title: `Proposta ${stamp}`,
          clientType: 'PJ',
          clientName: 'Empresa Exemplo LTDA',
          clientDocument: '11.222.333/0001-81',
          clientContactName: 'Maria Responsável',
          clientPhone: '(31) 3333-4444',
          clientWhatsapp: '(31) 99999-8888',
          clientEmail: 'contato@empresaexemplo.com.br',
          clientPostalCode: '36400-000',
          clientAddressLine: 'Rua Exemplo',
          clientAddressNumber: '123',
          clientNeighborhood: 'Centro',
          clientCity: 'Conselheiro Lafaiete',
          clientState: 'MG',
          paymentMethod: 'PIX',
          items: [
            {
              kind: ProposalItemKind.SERVICE,
              description: 'Instalação',
              quantity: 1,
              unitValue: 1000,
              unitCost: 500,
            },
          ],
        } as never,
        { actorId: adminA, idempotencyKey: randomUUID() },
      ),
    );
    const proposalId = created.result.id as string;
    await asA(() => proposals.submitForApproval(tenantA, actor as never, proposalId));
    const outcomes = await Promise.allSettled([
      asA(() => proposals.approve(tenantA, actor as never, proposalId, {})),
      asA(() => proposals.approve(tenantA, actor as never, proposalId, {})),
    ]);
    expect(outcomes.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
    expect(outcomes.filter((o) => o.status === 'rejected')).toHaveLength(1);
    const audits = await runWithTenant(
      tenantA,
      async () =>
        await prisma.auditLog.findMany({
          where: {
            tenantId: tenantA,
            entityId: proposalId,
            metadata: { path: ['event'], equals: 'approved' },
          },
        }),
    );
    expect(audits).toHaveLength(1);
  });

  it('bulk import repetido com a mesma chave não duplica linhas', async () => {
    const csv = `name,email\nBulk Um,bulk1-${stamp}@t.local\nBulk Dois,bulk2-${stamp}@t.local\n`;
    const key = randomUUID();
    const first = await asA(() =>
      bulk.startImportIdempotent(tenantA, { module: 'contacts', csv }, adminA, {
        actorId: adminA,
        idempotencyKey: key,
      }),
    );
    const second = await asA(() =>
      bulk.startImportIdempotent(tenantA, { module: 'contacts', csv }, adminA, {
        actorId: adminA,
        idempotencyKey: key,
      }),
    );
    expect(second.replayed).toBe(true);
    expect(second.result.id).toBe(first.result.id);
    const rows = await runWithTenant(
      tenantA,
      async () =>
        await prisma.contact.findMany({
          where: {
            tenantId: tenantA,
            email: { in: [`bulk1-${stamp}@t.local`, `bulk2-${stamp}@t.local`] },
          },
        }),
    );
    expect(rows).toHaveLength(2);
  });

  it('webhook de saída: failed reenvia mesmo event_id no sweep; sent não reenvia', async () => {
    const sub = await runWithTenant(
      tenantA,
      async () =>
        await prisma.webhookSubscription.create({
          data: {
            tenantId: tenantA,
            url: 'https://8.8.8.8/hook',
            secret: 'test-secret',
            eventTypes: ['lead.created'],
            active: true,
          },
        }),
    );
    const eventId = `lead.created:f2b-${stamp}`;
    await runWithTenant(tenantA, async () => {
      await prisma.outboxEvent.create({
        data: {
          tenantId: tenantA,
          eventType: 'lead.created',
          correlationId: randomUUID(),
          idempotencyKey: eventId,
          payload: { leadId: 'lead-x' },
        },
      });
      await prisma.webhookDelivery.create({
        data: {
          tenantId: tenantA,
          subscriptionId: sub.id,
          eventId,
          eventType: 'lead.created',
          state: 'failed',
          attempts: 1,
          lastError: 'http 500',
        },
      });
    });
    const originalFetch = global.fetch;
    let calls = 0;
    const seenEventIds: string[] = [];
    global.fetch = (async (_url: string, init: { headers: Record<string, string> }) => {
      calls += 1;
      seenEventIds.push(init.headers['X-Inova-Event-Id'] ?? init.headers['x-inova-event-id'] ?? '');
      return { ok: true, status: 200 };
    }) as never;
    try {
      const result = await runWithTenant(tenantA, () => webhookSubs.retryFailedDeliveries(tenantA));
      expect(result.retried).toBe(1);
      expect(result.delivered).toBe(1);
      expect(calls).toBe(1);
      expect(seenEventIds[0]).toContain(String(stamp));
      const again = await runWithTenant(tenantA, () => webhookSubs.retryFailedDeliveries(tenantA));
      expect(again.retried).toBe(0);
      expect(calls).toBe(1);
    } finally {
      global.fetch = originalFetch;
    }
  });
});
