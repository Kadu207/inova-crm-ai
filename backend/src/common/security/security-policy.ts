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

/**
 * Parse CORS_ORIGINS. Em produção, origem curinga/inválida é erro de boot
 * (fail-closed): abrir a API por engano de configuração não é opção.
 */
export function parseCorsOrigins(raw: string | undefined, nodeEnv: string): string[] {
  const origins = (raw ?? '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  if (nodeEnv !== 'production') return origins;
  for (const origin of origins) {
    if (origin === '*') {
      throw new Error('CORS_ORIGINS must not contain * in production');
    }
    let url: URL;
    try {
      url = new URL(origin);
    } catch {
      throw new Error(`CORS_ORIGINS has invalid origin: ${origin}`);
    }
    if (url.protocol !== 'https:' && url.hostname !== 'localhost' && url.hostname !== '127.0.0.1') {
      throw new Error(`CORS_ORIGINS origin must use https in production: ${origin}`);
    }
  }
  return origins;
}
