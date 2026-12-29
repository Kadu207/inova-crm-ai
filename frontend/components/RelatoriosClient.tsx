'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { ErrorState } from '@/components/ErrorState';
import { LoadingState } from '@/components/LoadingState';
import { PageHeader } from '@/components/PageHeader';
import { apiDownloadText, apiFetch } from '@/lib/api';
import { BarChart, PieChart, TrendChart, type TrendBar } from '@/components/Charts';
import type { ChartItem } from '@/lib/dashboard-charts';

type PeriodQuery = { from: string; to: string };

type OverviewReport = {
  data: {
    totals: {
      leads: number;
      conversations: number;
      proposals: number;
      proposalsValue: number;
      serviceOrders: number;
      serviceOrdersValue: number;
      appointments: number;
    };
    leadsByStatus: { total: number; slices: ChartItem[] };
    leadsBySource: { total: number; slices: ChartItem[] };
    conversationsByChannel: { total: number; slices: ChartItem[] };
    conversationsByStatus: { total: number; slices: ChartItem[] };
    proposalsByStatus: { total: number; bars: ChartItem[] };
    serviceOrdersByStatus: { total: number; bars: ChartItem[] };
    serviceOrdersByType: { total: number; slices: ChartItem[] };
    appointmentsByStatus: { total: number; bars: ChartItem[] };
    appointmentsByTechnician: { total: number; bars: ChartItem[] };
    trend: { granularity: 'day' | 'month'; bars: TrendBar[] };
  };
  meta: { from: string; to: string };
};

type PipelineReport = {
  data: Array<{
    stageId: string;
    stageName: string;
    stageOrder: number;
    count: number;
    amountSum: number;
  }>;
  meta: { from: string; to: string; pipelineId?: string };
};

type LeadConversionReport = {
  data: { createdCount: number; convertedCount: number; conversionRate: number };
  meta: { from: string; to: string; definition: string };
};

type RevenueReport = {
  data: { forecast: number; realized: number };
  meta: { from: string; to: string };
};

type SlaReport = {
  data: {
    conversationsOpen: number;
    conversationsTotal: number;
    opportunitiesSlaBreached: number;
  };
  meta: { from: string; to: string; partial: boolean; partialReason?: string };
};

function defaultPeriod(): PeriodQuery {
  const to = new Date();
  const from = new Date(to.getTime() - 30 * 24 * 60 * 60 * 1000);
  return { from: from.toISOString(), to: to.toISOString() };
}

function toDateInputValue(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toISOString().slice(0, 10);
}

function fromDateInputValue(date: string, endOfDay: boolean): string {
  if (!date) return new Date().toISOString();
  const suffix = endOfDay ? 'T23:59:59.999Z' : 'T00:00:00.000Z';
  return `${date}${suffix}`;
}

function formatMoney(value: number): string {
  return value.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function formatPct(rate: number): string {
  return `${(rate * 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`;
}

function downloadBlob(filename: string, content: string) {
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function queryString(period: PeriodQuery): string {
  const params = new URLSearchParams({ from: period.from, to: period.to });
  return params.toString();
}

export function RelatoriosClient() {
  const [period, setPeriod] = useState<PeriodQuery>(() => defaultPeriod());
  const [pipeline, setPipeline] = useState<PipelineReport | null>(null);
  const [conversion, setConversion] = useState<LeadConversionReport | null>(null);
  const [revenue, setRevenue] = useState<RevenueReport | null>(null);
  const [sla, setSla] = useState<SlaReport | null>(null);
  const [overview, setOverview] = useState<OverviewReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState<string | null>(null);

  const qs = useMemo(() => queryString(period), [period]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    const [p, c, r, s, o] = await Promise.all([
      apiFetch<PipelineReport>(`/reports/pipeline?${qs}`),
      apiFetch<LeadConversionReport>(`/reports/lead-conversion?${qs}`),
      apiFetch<RevenueReport>(`/reports/revenue?${qs}`),
      apiFetch<SlaReport>(`/reports/sla?${qs}`),
      apiFetch<OverviewReport>(`/reports/overview?${qs}`),
    ]);
    if (!p.ok || !c.ok || !r.ok || !s.ok || !o.ok) {
      const msg =
        (!p.ok && p.error.message) ||
        (!c.ok && c.error.message) ||
        (!r.ok && r.error.message) ||
        (!s.ok && s.error.message) ||
        (!o.ok && o.error.message) ||
        'Falha ao carregar relatórios';
      setError(msg);
      setPipeline(null);
      setConversion(null);
      setRevenue(null);
      setSla(null);
      setOverview(null);
      setLoading(false);
      return;
    }
    setPipeline(p.data);
    setConversion(c.data);
    setRevenue(r.data);
    setSla(s.data);
    setOverview(o.data);
    setLoading(false);
  }, [qs]);

  useEffect(() => {
    void load();
  }, [load]);

  async function exportKind(kind: string) {
    setExporting(kind);
    const result = await apiDownloadText(`/reports/${kind}/export.csv?${qs}`);
    setExporting(null);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    downloadBlob(`report-${kind}.csv`, result.data);
  }

  return (
    <>
      <PageHeader
        eyebrow="Insights"
        title="Relatórios"
        description="Relatórios completos do período — gráficos pizza e barras, pipeline, conversão, receita, SLA, propostas, OS e atendimentos."
      />

      <div className="mb-6 flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-sm text-mist">
          De
          <input
            type="date"
            className="rounded border border-line bg-ink px-3 py-2 text-bone"
            value={toDateInputValue(period.from)}
            onChange={(e) =>
              setPeriod((prev) => ({
                ...prev,
                from: fromDateInputValue(e.target.value, false),
              }))
            }
          />
        </label>
        <label className="flex flex-col gap-1 text-sm text-mist">
          Até
          <input
            type="date"
            className="rounded border border-line bg-ink px-3 py-2 text-bone"
            value={toDateInputValue(period.to)}
            onChange={(e) =>
              setPeriod((prev) => ({
                ...prev,
                to: fromDateInputValue(e.target.value, true),
              }))
            }
          />
        </label>
        <button
          type="button"
          className="btn-primary"
          onClick={() => void load()}
          disabled={loading}
        >
          Atualizar
        </button>
        <button
          type="button"
          className="btn-ghost"
          onClick={() => void exportKind('overview')}
          disabled={loading || exporting === 'overview'}
        >
          CSV completo
        </button>
      </div>

      {loading ? <LoadingState label="Carregando relatórios…" /> : null}
      {error ? (
        <ErrorState title="Erro nos relatórios" message={error} onRetry={() => void load()} />
      ) : null}

      {!loading && !error && overview ? (
        <>
          <div className="mb-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            {[
              ['Leads no período', String(overview.data.totals.leads)],
              ['Conversas no período', String(overview.data.totals.conversations)],
              [
                'Propostas no período',
                `${overview.data.totals.proposals} · ${formatMoney(overview.data.totals.proposalsValue)}`,
              ],
              [
                'OS no período',
                `${overview.data.totals.serviceOrders} · ${formatMoney(overview.data.totals.serviceOrdersValue)}`,
              ],
              ['Atendimentos no período', String(overview.data.totals.appointments)],
            ].map(([label, value]) => (
              <div key={label} className="card-panel">
                <p className="text-sm text-mist">{label}</p>
                <p className="mt-1 text-xl text-bone">{value}</p>
              </div>
            ))}
          </div>
          <div className="mb-4 grid gap-4 md:grid-cols-2">
            <TrendChart
              title={
                overview.data.trend.granularity === 'day'
                  ? 'Tendência diária — leads × conversas'
                  : 'Tendência mensal — leads × conversas'
              }
              bars={overview.data.trend.bars}
            />
            <PieChart
              title="Leads por status"
              items={overview.data.leadsByStatus.slices}
              total={overview.data.leadsByStatus.total}
            />
            <PieChart
              title="Leads por origem"
              items={overview.data.leadsBySource.slices}
              total={overview.data.leadsBySource.total}
            />
            <PieChart
              title="Conversas por canal"
              items={overview.data.conversationsByChannel.slices}
              total={overview.data.conversationsByChannel.total}
            />
            <PieChart
              title="Conversas por status"
              items={overview.data.conversationsByStatus.slices}
              total={overview.data.conversationsByStatus.total}
            />
            <BarChart
              title="Propostas por status"
              items={overview.data.proposalsByStatus.bars}
              total={overview.data.proposalsByStatus.total}
              formatAmount={formatMoney}
            />
            <BarChart
              title="Ordens de serviço por status"
              items={overview.data.serviceOrdersByStatus.bars}
              total={overview.data.serviceOrdersByStatus.total}
              formatAmount={formatMoney}
            />
            <PieChart
              title="Ordens de serviço por tipo"
              items={overview.data.serviceOrdersByType.slices}
              total={overview.data.serviceOrdersByType.total}
            />
            <BarChart
              title="Atendimentos por status"
              items={overview.data.appointmentsByStatus.bars}
              total={overview.data.appointmentsByStatus.total}
            />
            <BarChart
              title="Atendimentos por técnico"
              items={overview.data.appointmentsByTechnician.bars}
              total={overview.data.appointmentsByTechnician.total}
            />
          </div>
        </>
      ) : null}

      {!loading && !error ? (
        <div className="grid gap-4 md:grid-cols-2">
          <div className="card-panel">
            <div className="mb-3 flex items-center justify-between gap-2">
              <h3 className="font-display text-bone">Pipeline por estágio</h3>
              <button
                type="button"
                className="btn-ghost text-sm"
                disabled={exporting === 'pipeline'}
                onClick={() => void exportKind('pipeline')}
              >
                CSV
              </button>
            </div>
            {!pipeline?.data.length ? (
              <p className="text-sm text-smoke">Nenhuma oportunidade aberta no período.</p>
            ) : (
              <ul className="space-y-2 text-sm text-mist">
                {pipeline.data.map((row) => (
                  <li
                    key={row.stageId}
                    className="flex justify-between gap-2 border-b border-line/40 pb-2"
                  >
                    <span className="text-bone">{row.stageName}</span>
                    <span>
                      {row.count} · {formatMoney(row.amountSum)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {pipeline?.data.length ? (
              <div className="mt-4">
                <BarChart
                  plain
                  title="Oportunidades por estágio"
                  total={pipeline.data.reduce((acc, r) => acc + r.count, 0)}
                  items={pipeline.data.map((r) => ({
                    key: r.stageId,
                    label: r.stageName,
                    value: r.count,
                    percent: 0,
                    amount: r.amountSum,
                  }))}
                  formatAmount={formatMoney}
                />
              </div>
            ) : null}
          </div>

          <div className="card-panel">
            <div className="mb-3 flex items-center justify-between gap-2">
              <h3 className="font-display text-bone">Conversão de leads</h3>
              <button
                type="button"
                className="btn-ghost text-sm"
                disabled={exporting === 'lead-conversion'}
                onClick={() => void exportKind('lead-conversion')}
              >
                CSV
              </button>
            </div>
            {!conversion || conversion.data.createdCount === 0 ? (
              <p className="text-sm text-smoke">Nenhum lead criado no período.</p>
            ) : (
              <dl className="grid grid-cols-2 gap-3 text-sm">
                <div>
                  <dt className="text-mist">Criados</dt>
                  <dd className="text-lg text-bone">{conversion.data.createdCount}</dd>
                </div>
                <div>
                  <dt className="text-mist">Convertidos</dt>
                  <dd className="text-lg text-bone">{conversion.data.convertedCount}</dd>
                </div>
                <div className="col-span-2">
                  <dt className="text-mist">Taxa</dt>
                  <dd className="text-lg text-bone">{formatPct(conversion.data.conversionRate)}</dd>
                </div>
              </dl>
            )}
            {conversion && conversion.data.createdCount > 0 ? (
              <div className="mt-4">
                <PieChart
                  plain
                  title="Convertidos × não convertidos"
                  total={conversion.data.createdCount}
                  items={[
                    {
                      key: 'converted',
                      label: 'Convertidos',
                      value: conversion.data.convertedCount,
                      percent: conversion.data.conversionRate * 100,
                    },
                    {
                      key: 'not-converted',
                      label: 'Não convertidos',
                      value: conversion.data.createdCount - conversion.data.convertedCount,
                      percent: (1 - conversion.data.conversionRate) * 100,
                    },
                  ]}
                />
              </div>
            ) : null}
          </div>

          <div className="card-panel">
            <div className="mb-3 flex items-center justify-between gap-2">
              <h3 className="font-display text-bone">Receita prevista vs. realizada</h3>
              <button
                type="button"
                className="btn-ghost text-sm"
                disabled={exporting === 'revenue'}
                onClick={() => void exportKind('revenue')}
              >
                CSV
              </button>
            </div>
            {!revenue || (revenue.data.forecast === 0 && revenue.data.realized === 0) ? (
              <p className="text-sm text-smoke">Sem valores de oportunidade no período.</p>
            ) : (
              <dl className="grid grid-cols-2 gap-3 text-sm">
                <div>
                  <dt className="text-mist">Prevista (OPEN)</dt>
                  <dd className="text-lg text-bone">{formatMoney(revenue.data.forecast)}</dd>
                </div>
                <div>
                  <dt className="text-mist">Realizada (WON)</dt>
                  <dd className="text-lg text-bone">{formatMoney(revenue.data.realized)}</dd>
                </div>
              </dl>
            )}
            {revenue && (revenue.data.forecast > 0 || revenue.data.realized > 0) ? (
              <div className="mt-4">
                <BarChart
                  plain
                  title="Prevista × realizada (R$)"
                  total={Math.round(revenue.data.forecast + revenue.data.realized)}
                  items={[
                    {
                      key: 'forecast',
                      label: 'Prevista',
                      value: Math.round(revenue.data.forecast),
                      percent: 0,
                    },
                    {
                      key: 'realized',
                      label: 'Realizada',
                      value: Math.round(revenue.data.realized),
                      percent: 0,
                    },
                  ]}
                />
              </div>
            ) : null}
          </div>

          <div className="card-panel">
            <div className="mb-3 flex items-center justify-between gap-2">
              <h3 className="font-display text-bone">SLA de atendimento</h3>
              <button
                type="button"
                className="btn-ghost text-sm"
                disabled={exporting === 'sla'}
                onClick={() => void exportKind('sla')}
              >
                CSV
              </button>
            </div>
            {!sla ? (
              <p className="text-sm text-smoke">Indicadores SLA indisponíveis.</p>
            ) : (
              <>
                <dl className="grid grid-cols-2 gap-3 text-sm">
                  <div>
                    <dt className="text-mist">Conversas abertas</dt>
                    <dd className="text-lg text-bone">{sla.data.conversationsOpen}</dd>
                  </div>
                  <div>
                    <dt className="text-mist">Conversas no período</dt>
                    <dd className="text-lg text-bone">{sla.data.conversationsTotal}</dd>
                  </div>
                  <div className="col-span-2">
                    <dt className="text-mist">Oportunidades com SLA violado</dt>
                    <dd className="text-lg text-bone">{sla.data.opportunitiesSlaBreached}</dd>
                  </div>
                </dl>
                <div className="mt-4">
                  <BarChart
                    plain
                    title="Conversas e SLA violado"
                    total={sla.data.conversationsTotal + sla.data.opportunitiesSlaBreached}
                    items={[
                      {
                        key: 'open',
                        label: 'Abertas',
                        value: sla.data.conversationsOpen,
                        percent: 0,
                      },
                      {
                        key: 'total',
                        label: 'No período',
                        value: sla.data.conversationsTotal,
                        percent: 0,
                      },
                      {
                        key: 'breached',
                        label: 'SLA violado',
                        value: sla.data.opportunitiesSlaBreached,
                        percent: 0,
                      },
                    ]}
                  />
                </div>
                {sla.meta.partial ? (
                  <p className="mt-3 text-xs text-mist">
                    Dados parciais: first-response ainda não modelado no CRM.
                  </p>
                ) : null}
              </>
            )}
          </div>
        </div>
      ) : null}
    </>
  );
}
