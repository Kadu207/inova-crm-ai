import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { WebhookSubscriptionsService } from '../webhook-subscriptions/webhook-subscriptions.service';
import { deriveDeterministicEventId, EventsService } from './events.service';

/**
 * Spec 061 fatia 0 — outbox: event_id determinístico derivado do fato,
 * publish repetido do mesmo fato não duplica linha nem webhook, e dois
 * flushers simultâneos não duplicam a publicação no RabbitMQ.
 */

interface OutboxRow {
  id: string;
  tenantId: string;
  eventType: string;
  correlationId: string;
  idempotencyKey: string;
  payload: Record<string, unknown>;
  publishedAt: Date | null;
  claimToken: string | null;
  claimExpiresAt: Date | null;
  attempts: number;
  createdAt: Date;
}

function matchesWhere(row: OutboxRow, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([key, cond]) => {
    if (key === 'OR') return (cond as Record<string, unknown>[]).some((w) => matchesWhere(row, w));
    const value = (row as unknown as Record<string, unknown>)[key];
    if (cond !== null && typeof cond === 'object' && !(cond instanceof Date)) {
      const c = cond as Record<string, unknown>;
      if ('lt' in c) return value instanceof Date && value.getTime() < (c.lt as Date).getTime();
      if ('in' in c) return (c.in as unknown[]).includes(value);
      return false;
    }
    if (cond instanceof Date) return value instanceof Date && value.getTime() === cond.getTime();
    return value === cond;
  });
}

function makeFakePrisma() {
  const rows: OutboxRow[] = [];
  let seq = 0;
  const prisma = {
    tenant: { findMany: jest.fn(async () => [{ id: 'tenant-a' }]) },
    outboxEvent: {
      create: jest.fn(
        async ({ data }: { data: Omit<OutboxRow, 'id' | 'publishedAt' | 'createdAt'> }) => {
          if (
            rows.some(
              (r) => r.tenantId === data.tenantId && r.idempotencyKey === data.idempotencyKey,
            )
          ) {
            const err = new Error('Unique constraint failed') as Error & { code: string };
            err.code = 'P2002';
            throw err;
          }
          const row: OutboxRow = {
            ...data,
            id: `row-${++seq}`,
            publishedAt: null,
            claimToken: null,
            claimExpiresAt: null,
            attempts: 0,
            createdAt: new Date(),
          };
          rows.push(row);
          return row;
        },
      ),
      findFirst: jest.fn(
        async ({ where }: { where: { tenantId: string; idempotencyKey: string } }) =>
          rows.find(
            (r) => r.tenantId === where.tenantId && r.idempotencyKey === where.idempotencyKey,
          ) ?? null,
      ),
      findMany: jest.fn(async ({ where }: { where: Record<string, unknown> }) =>
        rows.filter((r) => matchesWhere(r, where)),
      ),
      updateMany: jest.fn(
        async ({
          where,
          data,
        }: {
          where: Record<string, unknown>;
          data: Record<string, unknown>;
        }) => {
          // Semântica atômica do UPDATE condicional: só o vencedor muda a linha.
          let count = 0;
          for (const row of rows) {
            if (!matchesWhere(row, where)) continue;
            for (const [k, v] of Object.entries(data)) {
              if (v !== null && typeof v === 'object' && !(v instanceof Date) && 'increment' in v) {
                (row as unknown as Record<string, number>)[k] += (v as { increment: number }).increment;
              } else {
                (row as unknown as Record<string, unknown>)[k] = v;
              }
            }
            count += 1;
          }
          return { count };
        },
      ),
      update: jest.fn(async () => ({})),
    },
  };
  return { prisma, rows };
}

function makeService() {
  const { prisma, rows } = makeFakePrisma();
  const webhooks = {
    dispatch: jest.fn(async (..._args: unknown[]) => ({ delivered: 1 })),
  };
  const config = { get: (_k: string, def?: string) => def };
  const service = new EventsService(
    prisma as unknown as PrismaService,
    config as unknown as ConfigService,
    webhooks as unknown as WebhookSubscriptionsService,
  );
  const published: Array<{ routingKey: string; envelope: Record<string, unknown> }> = [];
  const channel = {
    publish: jest.fn((_exchange: string, routingKey: string, content: Buffer) => {
      published.push({ routingKey, envelope: JSON.parse(content.toString()) });
      return true;
    }),
  };
  (service as unknown as { channel: unknown }).channel = channel;
  return { service, rows, webhooks, published, channel };
}

describe('deriveDeterministicEventId', () => {
  it('mesmo fato gera mesmo event_id; fato diferente gera outro', () => {
    const a = deriveDeterministicEventId('tenant-a', 'lead.created', { leadId: 'lead-1' });
    const b = deriveDeterministicEventId('tenant-a', 'lead.created', {
      leadId: 'lead-1',
      status: 'NEW',
    });
    const c = deriveDeterministicEventId('tenant-a', 'lead.created', { leadId: 'lead-2' });
    const otherTenant = deriveDeterministicEventId('tenant-b', 'lead.created', {
      leadId: 'lead-1',
    });
    expect(a).toBeTruthy();
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a).not.toBe(otherTenant);
  });

  it('evento repetível sem identidade do fato não deriva (null)', () => {
    expect(
      deriveDeterministicEventId('tenant-a', 'lead.updated', { leadId: 'lead-1', status: 'NEW' }),
    ).toBeNull();
    expect(
      deriveDeterministicEventId('tenant-a', 'opportunity.stage.changed', {
        opportunityId: 'opp-1',
        fromStageId: 's1',
        stageId: 's2',
      }),
    ).toBeNull();
  });
});

describe('EventsService.publish (fatia 0)', () => {
  it('publish repetido do mesmo fato: uma linha, um webhook, mesmo eventId', async () => {
    const { service, rows, webhooks } = makeService();
    const first = await service.publish('tenant-a', 'lead.created', { leadId: 'lead-1' });
    const second = await service.publish('tenant-a', 'lead.created', { leadId: 'lead-1' });

    expect(rows).toHaveLength(1);
    expect(first.eventId).toBe(second.eventId);
    expect(first.duplicate).toBe(false);
    expect(second.duplicate).toBe(true);
    expect(webhooks.dispatch).toHaveBeenCalledTimes(1);
    const envelope = webhooks.dispatch.mock.calls[0][2] as unknown as Record<string, unknown>;
    expect(envelope.eventId).toBe(first.eventId);
    expect(envelope.idempotencyKey).toBe(first.eventId);
  });

  it('dois publish simultâneos do mesmo fato não duplicam linha nem webhook', async () => {
    const { service, rows, webhooks } = makeService();
    const [a, b] = await Promise.all([
      service.publish('tenant-a', 'invoice.created', { invoiceId: 'inv-1' }),
      service.publish('tenant-a', 'invoice.created', { invoiceId: 'inv-1' }),
    ]);
    expect(rows).toHaveLength(1);
    expect(a.eventId).toBe(b.eventId);
    expect([a.duplicate, b.duplicate].filter(Boolean)).toHaveLength(1);
    expect(webhooks.dispatch).toHaveBeenCalledTimes(1);
  });

  it('chave explícita do chamador manda no event_id', async () => {
    const { service, rows } = makeService();
    const res = await service.publish(
      'tenant-a',
      'lead.updated',
      { leadId: 'lead-1', status: 'NEW' },
      { idempotencyKey: 'lead.updated:lead-1:v7' },
    );
    expect(res.eventId).toBe('lead.updated:lead-1:v7');
    expect(rows[0].idempotencyKey).toBe('lead.updated:lead-1:v7');
  });
});

describe('EventsService.flushOutbox (fatia 0)', () => {
  it('dois flushers simultâneos publicam cada evento uma vez só', async () => {
    const { service, published } = makeService();
    await service.publish('tenant-a', 'lead.created', { leadId: 'lead-1' });
    await service.publish('tenant-a', 'lead.created', { leadId: 'lead-2' });
    // publish já fez flush; zera para provar o flush concorrente isolado
    published.length = 0;

    await Promise.all([service.flushOutbox(), service.flushOutbox()]);
    // Nada pendente depois do publish: flush repetido não republica
    expect(published).toHaveLength(0);
  });

  it('flush concorrente sobre linhas pendentes publica uma vez por linha', async () => {
    const { service, rows, published, channel } = makeService();
    // Sem canal no publish: linhas ficam pendentes
    (service as unknown as { channel: unknown }).channel = null;
    await service.publish('tenant-a', 'lead.created', { leadId: 'lead-1' });
    await service.publish('tenant-a', 'lead.created', { leadId: 'lead-2' });
    expect(rows.every((r) => r.publishedAt === null)).toBe(true);

    (service as unknown as { channel: unknown }).channel = channel;
    await Promise.all([service.flushOutbox(), service.flushOutbox()]);

    expect(published).toHaveLength(2);
    const ids = published.map((p) => p.envelope.eventId);
    expect(new Set(ids).size).toBe(2);
    expect(rows.every((r) => r.publishedAt !== null)).toBe(true);
  });

  it('falha ao publicar devolve a linha para pendente (retry possível)', async () => {
    const { service, rows, channel } = makeService();
    (service as unknown as { channel: unknown }).channel = null;
    await service.publish('tenant-a', 'lead.created', { leadId: 'lead-1' });

    channel.publish.mockImplementationOnce(() => {
      throw new Error('rabbit down');
    });
    (service as unknown as { channel: unknown }).channel = channel;
    await service.flushOutbox();
    expect(rows[0].publishedAt).toBeNull();

    await service.flushOutbox();
    expect(rows[0].publishedAt).not.toBeNull();
  });
});

describe('EventsService.flushOutbox lease (fatia 2a)', () => {
  it('crash após claim (lease expirado, sem publicar) é recuperado no próximo flush', async () => {
    const { service, rows, published, channel } = makeService();
    (service as unknown as { channel: unknown }).channel = null;
    await service.publish('tenant-a', 'lead.created', { leadId: 'lead-crash' });
    // Simula processo que morreu depois do claim e antes do publish:
    rows[0].claimToken = 'token-do-morto';
    rows[0].claimExpiresAt = new Date(Date.now() - 1000);
    rows[0].attempts = 1;

    (service as unknown as { channel: unknown }).channel = channel;
    await service.flushOutbox();

    expect(published).toHaveLength(1);
    expect(rows[0].publishedAt).not.toBeNull();
    expect(rows[0].claimToken).toBeNull();
    expect(rows[0].attempts).toBe(2);
  });

  it('lease vigente de outro flusher não é roubado', async () => {
    const { service, rows, published, channel } = makeService();
    (service as unknown as { channel: unknown }).channel = null;
    await service.publish('tenant-a', 'lead.created', { leadId: 'lead-lease' });
    rows[0].claimToken = 'token-vivo';
    rows[0].claimExpiresAt = new Date(Date.now() + 60_000);

    (service as unknown as { channel: unknown }).channel = channel;
    await service.flushOutbox();

    expect(published).toHaveLength(0);
    expect(rows[0].publishedAt).toBeNull();
    expect(rows[0].claimToken).toBe('token-vivo');
  });

  it('publish retornando false (backpressure) não marca publicado e libera o claim', async () => {
    const { service, rows, channel } = makeService();
    (service as unknown as { channel: unknown }).channel = null;
    await service.publish('tenant-a', 'lead.created', { leadId: 'lead-bp' });

    channel.publish.mockReturnValueOnce(false);
    (service as unknown as { channel: unknown }).channel = channel;
    await service.flushOutbox();
    expect(rows[0].publishedAt).toBeNull();
    expect(rows[0].claimToken).toBeNull();

    await service.flushOutbox();
    expect(rows[0].publishedAt).not.toBeNull();
  });

  it('zumbi com lease expirado não sobrescreve quem assumiu e publicou (fencing)', async () => {
    const { service, rows, channel } = makeService();
    (service as unknown as { channel: unknown }).channel = null;
    await service.publish('tenant-a', 'lead.created', { leadId: 'lead-zumbi' });

    // Durante o publish do zumbi, outro flusher assume (lease venceu) e conclui.
    const publishedAtDoVencedor = new Date(Date.now() + 5000);
    channel.publish.mockImplementationOnce(() => {
      rows[0].claimToken = 'token-vencedor';
      rows[0].claimExpiresAt = new Date(Date.now() + 60_000);
      rows[0].publishedAt = publishedAtDoVencedor;
      rows[0].claimToken = null;
      rows[0].claimExpiresAt = null;
      return true;
    });
    (service as unknown as { channel: unknown }).channel = channel;
    await service.flushOutbox();

    expect(rows[0].publishedAt).toBe(publishedAtDoVencedor);
  });
});
