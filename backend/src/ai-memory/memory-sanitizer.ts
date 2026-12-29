/**
 * Spec 072 RNF-05 — nunca gravar segredo na memória permanente.
 * Redação best-effort de padrões de alta confiança (token/senha/chave/bearer).
 * Conservador para evitar falso-positivo: mascara o VALOR, preserva o rótulo.
 * Não substitui revisão; declara alcance limitado (heurístico).
 */
const PATTERNS: { re: RegExp; replace: string }[] = [
  { re: /\bBearer\s+[A-Za-z0-9._-]{8,}/gi, replace: 'Bearer [REDACTED]' },
  { re: /\bsk-[A-Za-z0-9]{10,}\b/gi, replace: '[REDACTED]' },
  { re: /\bghp_[A-Za-z0-9]{10,}\b/gi, replace: '[REDACTED]' },
  {
    // rótulo: valor  → senha: 1234 / password=abc / api_key: xyz
    re: /\b(senha|password|token|secret|segredo|api[_-]?key|chave|authorization)\b(\s*[:=]\s*)(\S+)/gi,
    replace: '$1$2[REDACTED]',
  },
];

export function redactSecrets(text: string | null | undefined): string {
  if (!text) return '';
  let out = text;
  for (const { re, replace } of PATTERNS) out = out.replace(re, replace);
  return out;
}
