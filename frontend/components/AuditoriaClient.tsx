'use client';

/**
 * Spec 051 — Auditoria completa das operações do CRM e do slatec.
 * Só apresentação: quem pode ver (ADMIN/MANAGER) e o recorte por tenant são
 * decididos pelo backend em GET /audit; aqui só filtros e exibição.
 */
import { useCallback, useEffect, useState } from 'react';
import { EmptyState } from '@/components/EmptyState';
import { ErrorState } from '@/components/ErrorState';
import { LoadingState } from '@/components/LoadingState';
import { PageHeader } from '@/components/PageHeader';
import { StatusBadge } from '@/components/StatusBadge';
import { apiFetch } from '@/lib/api';
import {
  AUDIT_ACTION_LABELS,
  auditActionLabel,
  auditSourceLabel,
  auditSourceOf,
  buildAuditQuery,
  type AuditFilters,
  type AuditPeriod,
  type AuditSourceFilter,
} from '@/lib/auditoria';
import { ROLE_LABELS } from '@/lib/roles';
import type { UserRole } from '@/lib/navigation';

type AuditEntry = {
  id: string;
  action: string;
  entityType: string;
  entityId?: string | null;
  metadata?: Record<string, unknown> | null;
  ipAddress?: string | null;
  createdAt: string;
  user?: { id: string; name: string; email: string; role: UserRole } | null;
};

type AuditList = { data: AuditEntry[]; meta: { page: number; pageSize: number; total: number } };
type AuditSummary = {
  total: number;
  last24h: number;
  bySource: { crm: number; slatec: number };
  byAction: { action: string; count: number }[];
};

const PAGE_SIZE = 20;

function formatDateTime(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('pt-BR');
}

function outcomeOf(entry: AuditEntry): { label: string; tone: 'ok' | 'bad' | 'neutral' } {
  const metadata = entry.metadata ?? {};
  if (metadata.outcome === 'error')
    return { label: `Erro ${metadata.status ?? ''}`.trim(), tone: 'bad' };
  if (metadata.outcome === 'success') return { label: 'Sucesso', tone: 'ok' };
  if (metadata.result === 'success') return { label: 'Sucesso', tone: 'ok' };
  if (typeof metadata.result === 'string') return { label: metadata.result, tone: 'bad' };
  return { label: 'Registrado', tone: 'neutral' };
}

export function AuditoriaClient() {
  const [filters, setFilters] = useState<AuditFilters>({
    source: 'all',
    action: '',
    period: '30d',
    search: '',
    page: 1,
    pageSize: PAGE_SIZE,
  });
  const [searchInput, setSearchInput] = useState('');
  const [list, setList] = useState<AuditList | null>(null);
  const [summary, setSummary] = useState<AuditSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async (current: AuditFilters) => {
    setLoading(true);
    const [listResult, summaryResult] = await Promise.all([
      apiFetch<AuditList>(buildAuditQuery(current)),
      apiFetch<AuditSummary>('/audit/summary'),
    ]);
    setLoading(false);
    if (!listResult.ok) {
      setError(
        listResult.error.status === 403
          ? 'Auditoria é restrita a administradores e gestores (regra do backend).'
          : listResult.error.message,
      );
      setList(null);
      return;
    }
    setError(null);
    setList(listResult.data);
    if (summaryResult.ok) setSummary(summaryResult.data);
  }, []);

  useEffect(() => {
    void load(filters);
  }, [filters, load]);

  const totalPages = list ? Math.max(1, Math.ceil(list.meta.total / PAGE_SIZE)) : 1;

  const cards = summary
    ? [
        { label: 'Registros no total', value: summary.total },
        { label: 'Últimas 24h', value: summary.last24h },
        { label: 'Operações no CRM', value: summary.bySource.crm },
        { label: 'Operações no slatec', value: summary.bySource.slatec },
      ]
    : [];

  return (
    <>
      <PageHeader
        eyebrow="Sistema"
        title="Auditoria"
        description="Todas as operações de escrita do CRM e do slatec (app do técnico), com ator, origem e resultado. Somente administradores e gestores."
      />

      {cards.length > 0 && (
        <div className="mb-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
          {cards.map((card) => (
            <div key={card.label} className="rounded-lg border border-line bg-panel p-4">
              <p className="text-xs text-faint">{card.label}</p>
              <p className="mt-1 font-display text-2xl text-bone">{card.value}</p>
            </div>
          ))}
        </div>
      )}

      <div className="card-panel mb-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <label className="block text-xs text-faint">
          Origem
          <select
            className="input-field mt-1"
            value={filters.source}
            onChange={(event) =>
              setFilters((f) => ({
                ...f,
                source: event.target.value as AuditSourceFilter,
                page: 1,
              }))
            }
          >
            <option value="all">Todas (CRM + slatec + sistema)</option>
            <option value="crm">CRM</option>
            <option value="slatec">Slatec (técnico)</option>
          </select>
        </label>
        <label className="block text-xs text-faint">
          Ação
          <select
            className="input-field mt-1"
            value={filters.action}
            onChange={(event) => setFilters((f) => ({ ...f, action: event.target.value, page: 1 }))}
          >
            <option value="">Todas</option>
            {Object.entries(AUDIT_ACTION_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="block text-xs text-faint">
          Período
          <select
            className="input-field mt-1"
            value={filters.period}
            onChange={(event) =>
              setFilters((f) => ({ ...f, period: event.target.value as AuditPeriod, page: 1 }))
            }
          >
            <option value="24h">Últimas 24h</option>
            <option value="7d">Últimos 7 dias</option>
            <option value="30d">Últimos 30 dias</option>
            <option value="all">Todo o histórico</option>
          </select>
        </label>
        <label className="block text-xs text-faint lg:col-span-2">
          Busca (entidade, id, nome ou e-mail do ator)
          <span className="mt-1 flex gap-2">
            <input
              className="input-field"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  setFilters((f) => ({ ...f, search: searchInput, page: 1 }));
                }
              }}
              placeholder="Ex.: leads, Nicolas, ordens…"
            />
            <button
              type="button"
              className="btn-ghost shrink-0"
              onClick={() => setFilters((f) => ({ ...f, search: searchInput, page: 1 }))}
            >
              Buscar
            </button>
          </span>
        </label>
      </div>

      {loading && !list ? (
        <LoadingState />
      ) : error ? (
        <ErrorState message={error} onRetry={() => void load(filters)} />
      ) : !list || list.data.length === 0 ? (
        <EmptyState
          title="Nenhum registro de auditoria"
          description="Nenhuma operação corresponde aos filtros. Escritas no CRM e no slatec passam a ser registradas automaticamente."
        />
      ) : (
        <div className="card-panel table-scroll overflow-x-auto">
          <table className="w-full min-w-[56rem] text-left text-sm">
            <thead>
              <tr className="border-b border-line text-faint">
                <th className="pb-3 pr-4 font-medium">Quando</th>
                <th className="pb-3 pr-4 font-medium">Quem</th>
                <th className="pb-3 pr-4 font-medium">Ação</th>
                <th className="pb-3 pr-4 font-medium">Entidade</th>
                <th className="pb-3 pr-4 font-medium">Origem</th>
                <th className="pb-3 pr-4 font-medium">Resultado</th>
                <th className="pb-3 font-medium">Detalhe</th>
              </tr>
            </thead>
            <tbody>
              {list.data.map((entry) => {
                const outcome = outcomeOf(entry);
                const source = auditSourceOf(entry.metadata);
                return (
                  <tr key={entry.id} className="border-b border-line last:border-0">
                    <td className="py-3 pr-4 text-smoke">{formatDateTime(entry.createdAt)}</td>
                    <td className="py-3 pr-4">
                      <span className="block text-bone">{entry.user?.name ?? 'Sistema'}</span>
                      <span className="block text-xs text-faint">
                        {entry.user
                          ? `${entry.user.email} · ${ROLE_LABELS[entry.user.role] ?? entry.user.role}`
                          : (entry.ipAddress ?? '')}
                      </span>
                    </td>
                    <td className="py-3 pr-4 text-bone">{auditActionLabel(entry.action)}</td>
                    <td className="py-3 pr-4 text-smoke">
                      {entry.entityType}
                      {entry.entityId ? (
                        <span className="block max-w-[12rem] truncate text-xs text-faint">
                          {entry.entityId}
                        </span>
                      ) : null}
                    </td>
                    <td className="py-3 pr-4">
                      <StatusBadge
                        label={auditSourceLabel(entry.metadata)}
                        tone={source === 'slatec' ? 'flame' : source === 'crm' ? 'neutral' : 'warn'}
                      />
                    </td>
                    <td className="py-3 pr-4">
                      <StatusBadge label={outcome.label} tone={outcome.tone} />
                    </td>
                    <td className="py-3 text-xs text-faint">
                      <details>
                        <summary className="cursor-pointer">Ver</summary>
                        <pre className="mt-2 max-w-sm whitespace-pre-wrap break-all">
                          {JSON.stringify(
                            { ip: entry.ipAddress ?? undefined, ...(entry.metadata ?? {}) },
                            null,
                            2,
                          )}
                        </pre>
                      </details>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div className="mt-4 flex items-center justify-between text-sm text-smoke">
            <span>
              {list.meta.total} registro(s) · página {list.meta.page} de {totalPages}
            </span>
            <span className="flex gap-2">
              <button
                type="button"
                className="btn-ghost text-xs"
                disabled={filters.page <= 1}
                onClick={() => setFilters((f) => ({ ...f, page: f.page - 1 }))}
              >
                Anterior
              </button>
              <button
                type="button"
                className="btn-ghost text-xs"
                disabled={filters.page >= totalPages}
                onClick={() => setFilters((f) => ({ ...f, page: f.page + 1 }))}
              >
                Próxima
              </button>
            </span>
          </div>
        </div>
      )}
    </>
  );
}
