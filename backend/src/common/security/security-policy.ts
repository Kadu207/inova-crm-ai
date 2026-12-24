/**
 * Spec 041 — política de borda da API (backend é a fonte da regra).
 * Headers explícitos e CORS fail-closed em produção.
 */
export function securityHeaders(nodeEnv: string): Record<string, string> {
  const headers: Record<string, string> = {
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Cross-Origin-Resource-Policy': 'same-site',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  };
  if (nodeEnv === 'production') {
    headers['Strict-Transport-Security'] = 'max-age=31536000; includeSubDomains';
  }
  return headers;
}

function splitOrigins(raw: string | undefined): string[] {
  return (raw ?? '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
}

function validateOrigins(origins: string[], variable: string): void {
  for (const origin of origins) {
    if (origin === '*') {
      throw new Error(`${variable} must not contain * in production`);
    }
    let url: URL;
    try {
      url = new URL(origin);
    } catch {
      throw new Error(`${variable} has invalid origin: ${origin}`);
    }
    if (url.protocol !== 'https:' && url.hostname !== 'localhost' && url.hostname !== '127.0.0.1') {
      throw new Error(`${variable} origin must use https in production: ${origin}`);
    }
  }
}

/**
 * Parse CORS_ORIGINS (+ CORS_ORIGINS_EXTRA aditivo, spec 045). Em
 * produção, origem curinga/inválida é erro de boot (fail-closed): abrir
 * a API por engano de configuração não é opção. A lista extra soma às
 * origens base com deduplicação — foi assim que o slatec ficou fora do
 * CORS em 2026-12-24 (variável gravada, mas ninguém lia).
 */
export function parseCorsOrigins(
  raw: string | undefined,
  nodeEnv: string,
  extraRaw?: string,
): string[] {
  const base = splitOrigins(raw);
  const extra = splitOrigins(extraRaw);
  if (nodeEnv === 'production') {
    validateOrigins(base, 'CORS_ORIGINS');
    validateOrigins(extra, 'CORS_ORIGINS_EXTRA');
  }
  return [...new Set([...base, ...extra])];
}
