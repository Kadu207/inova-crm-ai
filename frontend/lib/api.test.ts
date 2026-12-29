import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiFetch, getApiBaseUrl } from './api';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type FetchCall = { url: string; headers: Record<string, string> };

function mockFetch(responses: Array<{ status: number; body?: unknown }>) {
  const calls: FetchCall[] = [];
  let index = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: { headers: Record<string, string> }) => {
      calls.push({ url, headers: init.headers });
      const next = responses[Math.min(index, responses.length - 1)];
      index += 1;
      return {
        ok: next.status >= 200 && next.status < 300,
        status: next.status,
        statusText: '',
        json: async () => next.body ?? {},
        text: async () => JSON.stringify(next.body ?? {}),
      };
    }),
  );
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('api client', () => {
  it('defaults API base URL', () => {
    expect(getApiBaseUrl()).toMatch(/9401/);
  });

  it('envia Idempotency-Key UUID nas rotas da fatia 1', async () => {
    const calls = mockFetch([{ status: 201, body: { id: 'os-1' } }]);
    const result = await apiFetch('/service-orders', {
      method: 'POST',
      body: { title: 'OS chave 1' },
    });
    expect(result.ok).toBe(true);
    expect(calls[0].headers['Idempotency-Key']).toMatch(UUID_RE);
  });

  it('booking público e POST /payments também levam a chave', async () => {
    const calls = mockFetch([
      { status: 201, body: { ok: true } },
      { status: 201, body: { id: 'pay-1' } },
    ]);
    await apiFetch('/calendar/public/booking-requests?tenant=inova', {
      method: 'POST',
      auth: false,
      body: { name: 'A', whatsapp: '31988887777', startsAt: '2027-01-04T12:00:00.000Z' },
    });
    await apiFetch('/payments', { method: 'POST', body: { invoiceId: 'inv-9', amount: 50 } });
    expect(calls[0].headers['Idempotency-Key']).toMatch(UUID_RE);
    expect(calls[1].headers['Idempotency-Key']).toMatch(UUID_RE);
    expect(calls[0].headers['Idempotency-Key']).not.toBe(calls[1].headers['Idempotency-Key']);
  });

  it('retry após falha reutiliza a mesma chave; após sucesso, chave nova', async () => {
    const calls = mockFetch([
      { status: 500, body: { message: 'boom' } },
      { status: 201, body: { id: 'p1' } },
      { status: 201, body: { id: 'p2' } },
    ]);
    const body = { amount: 25, method: 'PIX' };
    const failed = await apiFetch('/invoices/inv-retry/payments', { method: 'POST', body });
    expect(failed.ok).toBe(false);
    const retried = await apiFetch('/invoices/inv-retry/payments', { method: 'POST', body });
    expect(retried.ok).toBe(true);
    expect(calls[1].headers['Idempotency-Key']).toBe(calls[0].headers['Idempotency-Key']);
    // ação intencional nova, mesmo payload: chave nova
    await apiFetch('/invoices/inv-retry/payments', { method: 'POST', body });
    expect(calls[2].headers['Idempotency-Key']).not.toBe(calls[0].headers['Idempotency-Key']);
  });

  it('payload editado após falha é tentativa nova (chave nova)', async () => {
    const calls = mockFetch([
      { status: 500, body: { message: 'boom' } },
      { status: 201, body: { id: 'ev-1' } },
    ]);
    await apiFetch('/calendar/events', { method: 'POST', body: { title: 'Visita A' } });
    await apiFetch('/calendar/events', { method: 'POST', body: { title: 'Visita B' } });
    expect(calls[1].headers['Idempotency-Key']).not.toBe(calls[0].headers['Idempotency-Key']);
  });

  it('clique duplo simultâneo vira uma única requisição', async () => {
    const calls = mockFetch([{ status: 200, body: { ok: true } }]);
    const [a, b] = await Promise.all([
      apiFetch('/calendar/events/ev-double/confirm', {
        method: 'POST',
        body: { assignedToId: 'tech-1', travelMinutes: 20 },
      }),
      apiFetch('/calendar/events/ev-double/confirm', {
        method: 'POST',
        body: { assignedToId: 'tech-1', travelMinutes: 20 },
      }),
    ]);
    expect(a.ok && b.ok).toBe(true);
    expect(calls).toHaveLength(1);
  });

  it('rota fora da fatia 1 não recebe a chave', async () => {
    const calls = mockFetch([{ status: 201, body: { id: 'lead-1' } }]);
    await apiFetch('/leads', { method: 'POST', body: { name: 'Lead' } });
    expect(calls[0].headers['Idempotency-Key']).toBeUndefined();
  });
});
