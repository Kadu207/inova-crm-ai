/** Spec 051 — helpers puros da tela de Auditoria (só apresentação). */

export type AuditSourceFilter = 'all' | 'crm' | 'slatec';
export type AuditPeriod = '24h' | '7d' | '30d' | 'all';

export type AuditFilters = {
  source: AuditSourceFilter;
  action: string;
  period: AuditPeriod;
  search: string;
  page: number;
  pageSize: number;
};

export const AUDIT_ACTION_LABELS: Record<string, string> = {
  CREATE: 'Criação',
  UPDATE: 'Alteração',
  DELETE: 'Exclusão',
  LOGIN: 'Login',
  EXPORT: 'Exportação',
  WEBHOOK: 'Webhook',
};

export function auditActionLabel(action: string): string {
  return AUDIT_ACTION_LABELS[action] ?? action;
}

export function auditSourceOf(metadata: unknown): 'crm' | 'slatec' | null {
  if (!metadata || typeof metadata !== 'object') return null;
  const source = (metadata as { source?: unknown }).source;
  return source === 'crm' || source === 'slatec' ? source : null;
}

export function auditSourceLabel(metadata: unknown): string {
  const source = auditSourceOf(metadata);
  if (source === 'slatec') return 'Slatec (técnico)';
  if (source === 'crm') return 'CRM';
  return 'Sistema';
}

export function buildAuditQuery(filters: AuditFilters, now = new Date()): string {
  const params = new URLSearchParams();
  params.set('page', String(filters.page));
  params.set('pageSize', String(filters.pageSize));
  if (filters.source !== 'all') params.set('source', filters.source);
  if (filters.action) params.set('action', filters.action);
  if (filters.search.trim()) params.set('search', filters.search.trim());
  if (filters.period !== 'all') {
    const ms =
      filters.period === '24h'
        ? 24 * 60 * 60 * 1000
        : filters.period === '7d'
          ? 7 * 24 * 60 * 60 * 1000
          : 30 * 24 * 60 * 60 * 1000;
    params.set('from', new Date(now.getTime() - ms).toISOString());
  }
  return `/audit?${params.toString()}`;
}
