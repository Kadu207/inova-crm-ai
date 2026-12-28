import { describe, expect, it } from 'vitest';
import {
  attemptSignature,
  createAttemptRegistry,
  isIdempotentAttemptRoute,
  newIdempotencyKey,
  type AttemptStorage,
} from './idempotency';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function fakeStorage(): AttemptStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, value),
    removeItem: (key) => void data.delete(key),
  };
}

describe('rotas das fatias 1 e 2b/3 (spec 061)', () => {
  it.each([
    '/invoices/abc/payments',
    '/invoices/abc/pay',
    '/invoices/abc/reopen',
    '/invoices/abc/charge',
    '/payments',
    '/service-orders',
    '/calendar/events',
    '/calendar/events/abc/confirm',
    '/calendar/events/abc/reject',
    '/calendar/public/booking-requests?tenant=inova',
    '/api/v1/calendar/events',
    // Fatia 2b/3
    '/leads',
    '/contacts',
    '/companies',
    '/opportunities',
    '/proposals',
    '/contracts',
    '/tasks',
    '/products',
    '/services',
    '/custom-fields',
    '/pipelines',
    '/pipelines/abc/stages',
    '/pipelines/abc/blueprint/transitions',
    '/conversations',
    '/invoices',
    '/users',
    '/webhook-subscriptions',
    '/sla/tickets',
    '/ai/agents/comercial/run',
    '/bulk/import',
    '/bulk/export',
    '/service-orders/abc/entries',
    '/service-orders/abc/photos',
    '/ai/conversations/abc/assist-async',
    // Fatia 5: reenvio com token (replay sem token cru).
    '/proposals/abc/send',
    '/service-orders/abc/send-acceptance',
    '/calendar/events/abc/field/client-link',
  ])('POST %s leva Idempotency-Key', (path) => {
    expect(isIdempotentAttemptRoute('POST', path)).toBe(true);
  });

  it.each([
    ['GET', '/calendar/events'],
    ['PATCH', '/calendar/events/abc'],
    ['POST', '/invoices/abc/charge/extra'],
    ['POST', '/calendar/events/abc/field/transition'],
    ['POST', '/auth/login'],
    ['POST', '/leads/abc/convert'],
  ])('%s %s não leva chave (fora das fatias ligadas)', (method, path) => {
    expect(isIdempotentAttemptRoute(method, path)).toBe(false);
  });
});

describe('chave por tentativa', () => {
  it('gera UUID v4', () => {
    expect(newIdempotencyKey()).toMatch(UUID_RE);
    expect(newIdempotencyKey()).not.toBe(newIdempotencyKey());
  });

  it('retry da mesma tentativa (mesma rota+payload) reutiliza a chave', () => {
    let seq = 0;
    const registry = createAttemptRegistry({ newKey: () => `key-${++seq}` });
    const sig = attemptSignature('POST', '/invoices/1/payments', {
      amount: 10,
      method: 'PIX',
    });
    // ordem das chaves do payload não muda a tentativa
    const sigReordered = attemptSignature('POST', '/invoices/1/payments', {
      method: 'PIX',
      amount: 10,
    });
    expect(registry.keyFor(sig)).toBe('key-1');
    expect(registry.keyFor(sigReordered)).toBe('key-1');
  });

  it('edição intencional do payload gera chave nova', () => {
    let seq = 0;
    const registry = createAttemptRegistry({ newKey: () => `key-${++seq}` });
    const before = registry.keyFor(attemptSignature('POST', '/service-orders', { title: 'A' }));
    const after = registry.keyFor(attemptSignature('POST', '/service-orders', { title: 'B' }));
    expect(after).not.toBe(before);
  });

  it('após sucesso a próxima ação idêntica é tentativa nova (chave nova)', () => {
    let seq = 0;
    const registry = createAttemptRegistry({ newKey: () => `key-${++seq}` });
    const sig = attemptSignature('POST', '/invoices/1/charge', {});
    expect(registry.keyFor(sig)).toBe('key-1');
    registry.complete(sig);
    expect(registry.keyFor(sig)).toBe('key-2');
  });

  it('tentativa abandonada expira: retry tardio é intenção nova', () => {
    let seq = 0;
    let now = 1_000_000;
    const registry = createAttemptRegistry({
      newKey: () => `key-${++seq}`,
      now: () => now,
      ttlMs: 15 * 60 * 1000,
    });
    const sig = attemptSignature('POST', '/invoices/1/charge', {});
    expect(registry.keyFor(sig)).toBe('key-1');
    now += 16 * 60 * 1000;
    expect(registry.keyFor(sig)).toBe('key-2');
  });

  it('persiste na sessão (reload da aba) sem guardar payload/PII', () => {
    const storage = fakeStorage();
    let seq = 0;
    const sig = attemptSignature('POST', '/calendar/public/booking-requests?tenant=inova', {
      name: 'Cliente Exemplo',
      whatsapp: '31999990000',
    });
    const first = createAttemptRegistry({
      storage,
      newKey: () => `key-${++seq}`,
    });
    expect(first.keyFor(sig)).toBe('key-1');
    // nova instância = reload da página na mesma aba
    const reloaded = createAttemptRegistry({
      storage,
      newKey: () => `key-${++seq}`,
    });
    expect(reloaded.keyFor(sig)).toBe('key-1');
    const persisted = [...storage.data.values()].join(' ');
    expect(persisted).not.toContain('Cliente Exemplo');
    expect(persisted).not.toContain('31999990000');
    reloaded.complete(sig);
    expect(createAttemptRegistry({ storage, newKey: () => `key-${++seq}` }).keyFor(sig)).toBe(
      'key-2',
    );
  });
});
