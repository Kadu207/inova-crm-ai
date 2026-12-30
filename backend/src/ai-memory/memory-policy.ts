import { MemoryScope, UserRole } from '../generated/prisma/client';

/**
 * Spec 075 — política de retenção (decisão b3, 2026-12-28) e kill-switch da
 * memória permanente. Backend é a única fonte da regra.
 *
 * Retenção (sem retenção ilimitada de dado pessoal):
 * - CONTACT / LEAD / CONVERSATION / COMPANY / USER: 12 meses a partir da
 *   criação/reforço (lead/conversa = b3; contato/empresa/usuário seguem o
 *   mesmo teto por serem dado de titular/colaborador).
 * - TENANT com `pii=true`: 12 meses. TENANT com `pii=false` (conhecimento
 *   operacional não pessoal, ex.: política comercial): sem expiração
 *   automática — é o único caso sem prazo, e exige `pii=false` explícito.
 * - Tombstone FORGOTTEN: sem conteúdo/título/embedding; `expiresAt=null`
 *   para bloquear ressurreição enquanto a fonte existir (não guarda PII).
 * - `ai_memory_access_log`: 12 meses (logs/auditoria b3), purge apaga.
 * `expiresAt` explícito acima do teto de 12 meses em escopo pessoal é
 * limitado (clamp) no backend — cliente não estende retenção por DTO.
 */
export const MEMORY_RETENTION_MONTHS = 12;
export const MEMORY_ACCESS_LOG_RETENTION_MONTHS = 12;

const PERSONAL_SCOPES: ReadonlySet<MemoryScope> = new Set([
  MemoryScope.CONTACT,
  MemoryScope.LEAD,
  MemoryScope.CONVERSATION,
  MemoryScope.COMPANY,
  MemoryScope.USER,
]);

export function addMonths(date: Date, months: number): Date {
  const d = new Date(date);
  d.setMonth(d.getMonth() + months);
  return d;
}

/** Teto de retenção do escopo; `null` só para TENANT não-pessoal. */
export function retentionCeiling(scope: MemoryScope, pii: boolean, now = new Date()): Date | null {
  if (PERSONAL_SCOPES.has(scope) || pii) return addMonths(now, MEMORY_RETENTION_MONTHS);
  return null;
}

/**
 * `expiresAt` efetivo na escrita: default = teto do escopo; explícito é
 * respeitado até o teto (clamp). Nunca retorna `null` para dado pessoal.
 */
export function effectiveExpiresAt(
  scope: MemoryScope,
  pii: boolean,
  explicit?: string | Date | null,
  now = new Date(),
): Date | null {
  const ceiling = retentionCeiling(scope, pii, now);
  if (!explicit) return ceiling;
  const wanted = explicit instanceof Date ? explicit : new Date(explicit);
  if (Number.isNaN(wanted.getTime())) return ceiling;
  if (ceiling && wanted > ceiling) return ceiling;
  return wanted;
}

/**
 * Kill-switch próprio da memória (Spec 075): `AI_MEMORY_ENABLED`.
 * Default (ausente/`true`/`1`/`yes`/`on`) = ligado, para não mudar o
 * comportamento de quem já roda a spec; `false`/`0`/`no`/`off` desliga
 * leitura/injeção/ingestão/escrita/crons de memória SEM afetar os demais
 * crons (nunca usar `CRON_ENABLED=false` como rollback da memória).
 * Forget/export/purge LGPD seguem funcionando desligado (direito do titular
 * não depende da feature estar ligada).
 */
export function isAiMemoryEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = (env.AI_MEMORY_ENABLED ?? '').trim().toLowerCase();
  return !['false', '0', 'no', 'off'].includes(raw);
}

/** Papéis que podem receber título/contexto de memória via agentes de IA. */
export const MEMORY_TITLE_ROLES: ReadonlySet<UserRole> = new Set([
  UserRole.SUPER_ADMIN,
  UserRole.ADMIN,
  UserRole.MANAGER,
]);

export function canReceiveMemoryTitle(role: UserRole): boolean {
  return MEMORY_TITLE_ROLES.has(role);
}
