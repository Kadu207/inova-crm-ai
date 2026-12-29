import { ApiClient } from './api-client';

/**
 * Spec 061 fatia 0 — worker não manda tenantId no corpo (vai no header do
 * contexto da credencial) e release carrega o ownerToken do claim (fencing).
 */
describe('ApiClient idempotency (fatia 0)', () => {
  const originalFetch = global.fetch;
  let calls: Array<{ url: string; init: RequestInit }>;

  beforeEach(() => {
    calls = [];
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  function mockFetch(body: Record<string, unknown>, status = 200): void {
    global.fetch = jest.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return {
        ok: status >= 200 && status < 300,
        status,
        json: async () => body,
      } as Response;
    }) as unknown as typeof fetch;
  }

  it('claim manda tenant só no header e devolve ownerToken', async () => {
    mockFetch({ status: 'claimed', duplicate: false, ownerToken: 'owner-123' });
    const api = new ApiClient('http://api.test/api/v1', 'token-abc');
    const res = await api.claimIdempotency('tenant-a', 'lead.created:abc', 'lead.created');
    expect(res).toEqual({ status: 'claimed', ownerToken: 'owner-123' });
    const sent = JSON.parse(String(calls[0].init.body)) as Record<string, unknown>;
    expect(sent).not.toHaveProperty('tenantId');
    expect(sent.idempotencyKey).toBe('lead.created:abc');
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers['x-tenant-id']).toBe('tenant-a');
  });

  it('claim duplicado não traz ownerToken', async () => {
    mockFetch({ status: 'duplicate', duplicate: true });
    const api = new ApiClient('http://api.test/api/v1', 'token-abc');
    await expect(api.claimIdempotency('tenant-a', 'k')).resolves.toEqual({
      status: 'duplicate',
    });
  });

  it('release manda ownerToken e não manda tenantId no corpo', async () => {
    mockFetch({ status: 'released' });
    const api = new ApiClient('http://api.test/api/v1', 'token-abc');
    await api.releaseIdempotency('tenant-a', 'k', 'owner-123');
    const sent = JSON.parse(String(calls[0].init.body)) as Record<string, unknown>;
    expect(sent).toEqual({ idempotencyKey: 'k', ownerToken: 'owner-123' });
  });
});
