import { randomUUID } from 'node:crypto';

/**
 * Spec 031/061 fatia 0 — in-process fallback when API claim unavailable
 * (tests / local), com o mesmo fencing da API: claim devolve ownerToken
 * e só o dono libera.
 */
export interface IdempotencyClaim {
  status: 'claimed' | 'duplicate';
  ownerToken?: string;
}

export type IdempotencyRelease = 'released' | 'already-released' | 'not-owner';

const processedKeys = new Map<string, string>();

export function claimIdempotencyMemory(tenantId: string, idempotencyKey: string): IdempotencyClaim {
  const key = `${tenantId}:${idempotencyKey}`;
  if (processedKeys.has(key)) {
    return { status: 'duplicate' };
  }
  const ownerToken = randomUUID();
  processedKeys.set(key, ownerToken);
  return { status: 'claimed', ownerToken };
}

export function releaseIdempotencyMemory(
  tenantId: string,
  idempotencyKey: string,
  ownerToken: string,
): IdempotencyRelease {
  const key = `${tenantId}:${idempotencyKey}`;
  const current = processedKeys.get(key);
  if (current === undefined) return 'already-released';
  if (current !== ownerToken) return 'not-owner';
  processedKeys.delete(key);
  return 'released';
}

/** Test helper — clear memory store between cases. */
export function resetIdempotencyMemory(): void {
  processedKeys.clear();
}
