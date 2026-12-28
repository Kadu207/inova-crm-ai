import { BadRequestException } from '@nestjs/common';
import {
  toSafeWebhookSubscription,
  WebhookSubscriptionsService,
} from './webhook-subscriptions.service';
import { WebhookSubscription } from '../generated/prisma/client';

describe('toSafeWebhookSubscription', () => {
  it('masks secret and never returns clear text (F-01)', () => {
    const row = {
      id: 'wh_1',
      tenantId: 't1',
      url: 'https://example.com/hook',
      secret: 'super-secret-hmac-key',
      eventTypes: ['lead.created'],
      active: true,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    } as WebhookSubscription;

    const safe = toSafeWebhookSubscription(row);
    expect(safe).not.toHaveProperty('secret');
    expect(safe.secretMasked).toBe('********');
    expect(JSON.stringify(safe)).not.toContain('super-secret-hmac-key');
    expect(safe.url).toBe(row.url);
  });

  it('returns null masked when secret empty', () => {
    const row = {
      id: 'wh_2',
      tenantId: 't1',
      url: 'https://example.com/hook',
      secret: '',
      eventTypes: [],
      active: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    } as WebhookSubscription;
    expect(toSafeWebhookSubscription(row).secretMasked).toBeNull();
  });
});

/** Spec 049 — SSRF: create/update validam, dispatch revalida + timeout. */
describe('WebhookSubscriptionsService — SSRF (spec 049)', () => {
  function setup(subs: Record<string, unknown>[] = []) {
    const prisma = {
      webhookSubscription: {
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({
          id: 'wh-new',
          createdAt: new Date(),
          updatedAt: new Date(),
          ...data,
        })),
        findMany: jest.fn(async () => subs),
        findFirst: jest.fn(async () => subs[0] ?? null),
        updateMany: jest.fn(async () => ({ count: 1 })),
      },
    };
    const p = prisma as Record<string, unknown>;
    p.withTenant = jest.fn((_t: string, fn: (tx: unknown) => Promise<unknown>) => fn(prisma));
    p.$queryRaw = jest.fn().mockResolvedValue([{ id: 'claim-1' }]);
    p.$executeRaw = jest.fn().mockResolvedValue(1);
    return {
      service: new WebhookSubscriptionsService(prisma as never),
      prisma,
    };
  }

  it.each([
    'http://hooks.example.com/x',
    'https://127.0.0.1/x',
    'https://192.168.0.10/x',
    'https://169.254.169.254/latest/meta-data/',
    'https://localhost:9401/x',
  ])('create recusa %s sem gravar', async (url) => {
    const { service, prisma } = setup();
    await expect(
      service.create('t1', { url, secret: 's', eventTypes: ['lead.created'] }),
    ).rejects.toThrow(BadRequestException);
    expect(prisma.webhookSubscription.create).not.toHaveBeenCalled();
  });

  it('dispatch pula assinatura legada insegura e entrega a segura com timeout e sem redirect', async () => {
    const subs = [
      {
        id: 'wh-legacy',
        tenantId: 't1',
        url: 'http://127.0.0.1:9401/interno',
        secret: 'a',
        eventTypes: ['lead.created'],
        active: true,
      },
      {
        id: 'wh-ok',
        tenantId: 't1',
        url: 'https://93.184.216.34/hook',
        secret: 'b',
        eventTypes: ['lead.created'],
        active: true,
      },
    ];
    const { service } = setup(subs);
    const fetchMock = jest.fn(async () => ({ ok: true, status: 200 }));
    const original = global.fetch;
    global.fetch = fetchMock as never;
    try {
      const result = await service.dispatch('t1', 'lead.created', {
        id: 'evt-1',
      });
      expect(result.delivered).toBe(1);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0] as unknown as [string, Record<string, unknown>];
      expect(url).toBe('https://93.184.216.34/hook');
      expect(init.redirect).toBe('error');
      expect(init.signal).toBeInstanceOf(AbortSignal);
    } finally {
      global.fetch = original;
    }
  });
});

describe('dispatch ledger (spec 061 fatia 2a)', () => {
  interface DeliveryRow {
    id: string;
    tenantId: string;
    subscriptionId: string;
    eventId: string;
    eventType: string;
    state: string;
    attempts: number;
    claimToken: string | null;
    claimExpiresAt: Date | null;
    lastStatus: number | null;
    lastError: string | null;
    sentAt: Date | null;
  }
  function setup() {
    const rows: DeliveryRow[] = [];
    let seq = 0;
    const match = (r: DeliveryRow, where: Record<string, unknown>): boolean =>
      Object.entries(where).every(([k, v]) => {
        if (k === 'OR') return (v as Record<string, unknown>[]).some((w) => match(r, w));
        const value = (r as unknown as Record<string, unknown>)[k];
        if (v !== null && typeof v === 'object' && !(v instanceof Date)) {
          const c = v as Record<string, unknown>;
          if ('lt' in c) return value instanceof Date && value.getTime() < (c.lt as Date).getTime();
          if ('in' in c) return (c.in as unknown[]).includes(value);
          return false;
        }
        return value === v;
      });
    const prisma = {
      webhookSubscription: {
        findMany: jest.fn(async () => [
          {
            id: 'sub-1',
            tenantId: 't1',
            url: 'https://8.8.8.8/hook',
            secret: 's3cret',
            eventTypes: ['lead.created'],
            active: true,
          },
        ]),
      },
      webhookDelivery: {
        create: jest.fn(async ({ data }: { data: Partial<DeliveryRow> }) => {
          if (
            rows.some(
              (r) =>
                r.tenantId === data.tenantId &&
                r.subscriptionId === data.subscriptionId &&
                r.eventId === data.eventId,
            )
          ) {
            const err = new Error('unique') as Error & { code: string };
            err.code = 'P2002';
            throw err;
          }
          const row = {
            attempts: 1,
            lastStatus: null,
            lastError: null,
            sentAt: null,
            ...data,
            id: `del-${++seq}`,
          } as DeliveryRow;
          rows.push(row);
          return row;
        }),
        findFirst: jest.fn(
          async ({ where }: { where: Record<string, unknown> }) =>
            rows.find((r) => match(r, where)) ?? null,
        ),
        updateMany: jest.fn(
          async ({
            where,
            data,
          }: {
            where: Record<string, unknown>;
            data: Record<string, unknown>;
          }) => {
            let count = 0;
            for (const r of rows) {
              if (!match(r, where)) continue;
              for (const [k, v] of Object.entries(data)) {
                if (
                  v !== null &&
                  typeof v === 'object' &&
                  !(v instanceof Date) &&
                  'increment' in v
                ) {
                  (r as unknown as Record<string, number>)[k] += (
                    v as { increment: number }
                  ).increment;
                } else (r as unknown as Record<string, unknown>)[k] = v;
              }
              count++;
            }
            return { count };
          },
        ),
      },
    };
    const service = new WebhookSubscriptionsService(prisma as never);
    return { service, rows };
  }

  const envelope = {
    eventId: 'lead.created:abc',
    eventType: 'lead.created',
    payload: { leadId: 'l1' },
  };
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('entrega sent não reenvia no replay (mesmo event_id)', async () => {
    const { service, rows } = setup();
    global.fetch = jest.fn(async () => ({ ok: true, status: 200 })) as never;
    const first = await service.dispatch('t1', 'lead.created', envelope);
    const second = await service.dispatch('t1', 'lead.created', envelope);
    expect(first.delivered).toBe(1);
    expect(second).toEqual({ delivered: 0, skipped: 1 });
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(rows[0].state).toBe('sent');
  });

  it('falha HTTP vira failed e retry reenvia o mesmo X-Inova-Event-Id', async () => {
    const { service, rows } = setup();
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 500 })
      .mockResolvedValueOnce({ ok: true, status: 200 });
    global.fetch = fetchMock as never;
    await service.dispatch('t1', 'lead.created', envelope);
    expect(rows[0].state).toBe('failed');
    const retry = await service.dispatch('t1', 'lead.created', envelope);
    expect(retry.delivered).toBe(1);
    expect(rows[0].state).toBe('sent');
    expect(rows[0].attempts).toBe(2);
    const ids = fetchMock.mock.calls.map(
      (c) => (c[1].headers as Record<string, string>)['X-Inova-Event-Id'],
    );
    expect(ids).toEqual(['lead.created:abc', 'lead.created:abc']);
  });

  it('timeout/erro de rede vira unknown (ambíguo), não sent', async () => {
    const { service, rows } = setup();
    global.fetch = jest.fn(async () => {
      throw new Error('timeout');
    }) as never;
    const res = await service.dispatch('t1', 'lead.created', envelope);
    expect(res.delivered).toBe(0);
    expect(rows[0].state).toBe('unknown');
  });

  it('claim pending vigente de outro dispatcher não duplica envio', async () => {
    const { service, rows } = setup();
    rows.push({
      id: 'del-x',
      tenantId: 't1',
      subscriptionId: 'sub-1',
      eventId: 'lead.created:abc',
      eventType: 'lead.created',
      state: 'pending',
      attempts: 1,
      claimToken: 'outro',
      claimExpiresAt: new Date(Date.now() + 60_000),
      lastStatus: null,
      lastError: null,
      sentAt: null,
    });
    global.fetch = jest.fn(async () => ({ ok: true, status: 200 })) as never;
    const res = await service.dispatch('t1', 'lead.created', envelope);
    expect(res).toEqual({ delivered: 0, skipped: 1 });
    expect(global.fetch).not.toHaveBeenCalled();
  });
});
