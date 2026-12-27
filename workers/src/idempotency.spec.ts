import {
  claimIdempotencyMemory,
  releaseIdempotencyMemory,
  resetIdempotencyMemory,
} from './idempotency';

/** Spec 061 fatia 0 — fallback em memória com o mesmo fencing da API. */
describe('idempotency memory (fatia 0)', () => {
  beforeEach(() => resetIdempotencyMemory());

  it('claim devolve ownerToken; duplicado não; release só do dono', () => {
    const first = claimIdempotencyMemory('t1', 'k1');
    expect(first.status).toBe('claimed');
    expect(first.ownerToken).toBeTruthy();
    expect(claimIdempotencyMemory('t1', 'k1')).toEqual({ status: 'duplicate' });

    expect(releaseIdempotencyMemory('t1', 'k1', 'outro-dono')).toBe('not-owner');
    expect(claimIdempotencyMemory('t1', 'k1').status).toBe('duplicate');

    expect(releaseIdempotencyMemory('t1', 'k1', first.ownerToken as string)).toBe('released');
    expect(claimIdempotencyMemory('t1', 'k1').status).toBe('claimed');
  });
});
