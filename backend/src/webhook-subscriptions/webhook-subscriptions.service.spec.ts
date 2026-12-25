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
    return { service: new WebhookSubscriptionsService(prisma as never), prisma };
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
      const result = await service.dispatch('t1', 'lead.created', { id: 'evt-1' });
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
