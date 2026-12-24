import { createHash, randomBytes } from 'node:crypto';

/**
 * Client acceptance link token (proposta/OS — docs/spec-propostas-os.md).
 * The raw token is returned to the commercial user exactly once, when the
 * document is sent; only its SHA-256 hash is stored. The token travels in
 * the POST body of the public routes, never in the URL, so it does not land
 * in access logs.
 */
export function generateAcceptanceToken(): { token: string; tokenHash: string } {
  const token = randomBytes(48).toString('base64url');
  return { token, tokenHash: hashAcceptanceToken(token) };
}

export function hashAcceptanceToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export const ACCEPTANCE_LINK_DAYS = 15;

export function acceptanceExpiry(validUntil: Date | null | undefined, now = new Date()): Date {
  if (validUntil && validUntil.getTime() > now.getTime()) return validUntil;
  return new Date(now.getTime() + ACCEPTANCE_LINK_DAYS * 24 * 60 * 60 * 1000);
}
