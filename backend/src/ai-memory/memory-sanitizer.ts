/**
 * Spec 075 RNF-05 — nunca gravar segredo na memória permanente.
 * Redação best-effort de padrões de alta confiança. Conservador para evitar
 * falso-positivo: mascara o VALOR, preserva o rótulo. Não substitui revisão;
 * declara alcance limitado (heurístico) — por isso a ingestão também minimiza
 * trechos literais (ver ConversationMemoryService).
 *
 * Cobre: PEM/chave privada, JWT, Bearer/Basic, credencial em URL, JSON com
 * aspas ("password": "..."), "senha é ..." / "senha: ..." / `password=...`
 * e prefixos conhecidos (sk-, ghp_/gho_/github_pat_, AKIA, xox[baprs]-,
 * AIza, glpat-, hf_, npm_).
 */
const PATTERNS: { re: RegExp; replace: string }[] = [
  {
    re: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
    replace: '[REDACTED:PRIVATE_KEY]',
  },
  {
    re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
    replace: '[REDACTED:JWT]',
  },
  { re: /([a-z][a-z0-9+.-]*:\/\/)[^/\s:@]+:[^/\s@]+@/gi, replace: '$1[REDACTED]@' },
  { re: /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, replace: 'Bearer [REDACTED]' },
  { re: /\bBasic\s+[A-Za-z0-9+/=]{8,}/gi, replace: 'Basic [REDACTED]' },
  {
    re: /\b(?:sk-[A-Za-z0-9_-]{10,}|gh[pousr]_[A-Za-z0-9]{10,}|github_pat_[A-Za-z0-9_]{10,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[A-Za-z0-9_-]{10,}|glpat-[A-Za-z0-9_-]{10,}|hf_[A-Za-z0-9]{10,}|npm_[A-Za-z0-9]{10,})\b/g,
    replace: '[REDACTED]',
  },
  {
    re: /(["'](?:senha|password|passwd|pwd|token|secret|segredo|api[_-]?key|access[_-]?token|refresh[_-]?token|authorization|chave(?:[_-]?(?:pix|ssh|privada|secreta))?)["']\s*:\s*["'])[^"']*(["'])/gi,
    replace: '$1[REDACTED]$2',
  },
  {
    re: /\b(senha|password|passwd|pwd|token|secret|segredo|api[_-]?key|access[_-]?token|refresh[_-]?token|authorization|chave(?:\s+(?:pix|ssh|privada|secreta))?)\b(\s*(?:[:=]|\sé\s|\sis\s)\s*)("[^"]*"|'[^']*'|(?!\[REDACTED)\S+)/gi,
    replace: '$1$2[REDACTED]',
  },
];

export function redactSecrets(text: string | null | undefined): string {
  if (!text) return '';
  let out = text;
  for (const { re, replace } of PATTERNS) out = out.replace(re, replace);
  return out;
}
