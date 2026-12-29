'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { EmptyState } from '@/components/EmptyState';
import { ErrorState } from '@/components/ErrorState';
import { KpiStat } from '@/components/KpiStat';
import { LoadingState } from '@/components/LoadingState';
import { PageHeader } from '@/components/PageHeader';
import { StatusBadge } from '@/components/StatusBadge';
import { apiFetch } from '@/lib/api';
import { BarChart, PieChart } from '@/components/Charts';
import type { ChartItem } from '@/lib/dashboard-charts';

type DashboardSummary = {
  leadsActive: number;
  opportunitiesOpen: number;
  conversationsOpen: number;
  pipelineValue: number;
};

type DashboardCharts = {
  leadsByStatus: { total: number; slices: ChartItem[] };
  conversationsByChannel: { total: number; slices: ChartItem[] };
  leadsByMonth: { total: number; bars: ChartItem[] };
  serviceOrdersByStatus: { total: number; bars: ChartItem[] };
};

type ActivityItem = {
  id: string;
  kind: 'lead' | 'opportunity' | 'conversation' | 'company' | 'contact';
  label: string;
  href: string;
  occurredAt: string;
};

function formatMoney(value: number): string {
  return value.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function formatDate(value: string): string {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
}

function kindLabel(kind: ActivityItem['kind']): string {
  switch (kind) {
    case 'lead':
      return 'Lead';
    case 'opportunity':
      return 'Oportunidade';
    case 'conversation':
      return 'Conversa';
    case 'company':
      return 'Empresa';
    case 'contact':
      return 'Contato';
    default: {
      const _exhaustive: never = kind;
      return _exhaustive;
    }
  }
}

function kindTone(kind: ActivityItem['kind']): 'ok' | 'warn' | 'bad' | 'neutral' | 'flame' {
  switch (kind) {
    case 'lead':
      return 'flame';
    case 'opportunity':
      return 'ok';
    case 'conversation':
      return 'warn';
    case 'company':
    case 'contact':
      return 'neutral';
    default: {
      const _exhaustive: never = kind;
      return _exhaustive;
    }
  }
}

export function DashboardClient() {
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [activity, setActivity] = useState<ActivityItem[] | null>(null);
  const [charts, setCharts] = useState<DashboardCharts | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const [summaryResult, activityResult, chartsResult] = await Promise.all([
        apiFetch<DashboardSummary>('/dashboard/summary'),
        apiFetch<ActivityItem[]>('/dashboard/activity?limit=20'),
        apiFetch<DashboardCharts>('/dashboard/charts'),
      ]);
      if (cancelled) return;
      if (!summaryResult.ok) {
        setError(summaryResult.error.message);
        setSummary(null);
        setActivity([]);
        return;
      }
      setError(null);
      setSummary(summaryResult.data);
      if (activityResult.ok) {
        setActivity(activityResult.data);
      } else {
        setActivity([]);
      }
      setCharts(chartsResult.ok ? chartsResult.data : null);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <>
      <PageHeader
        eyebrow="Principal"
        title="Dashboard"
        description="Visão geral comercial da Inova TI."
      />
      {summary === null && !error ? <LoadingState /> : null}
      {error ? <ErrorState message={error} /> : null}
      {summary ? (
        <>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <KpiStat
              label="Leads ativos"
              value={String(summary.leadsActive)}
              hint="exceto convertidos / perdidos"
              accent
            />
            <KpiStat
              label="Oportunidades abertas"
              value={String(summary.opportunitiesOpen)}
              hint="status OPEN"
            />
            <KpiStat
              label="Conversas abertas"
              value={String(summary.conversationsOpen)}
              hint="OPEN + PENDING"
            />
            <KpiStat
              label="Receita prevista"
              value={formatMoney(summary.pipelineValue)}
              hint="soma do funil aberto"
            />
          </div>
          {charts ? (
            <div className="mt-6 grid gap-4 xl:grid-cols-2">
              <PieChart
                title="Leads por status"
                items={charts.leadsByStatus.slices}
                total={charts.leadsByStatus.total}
              />
              <PieChart
                title="Conversas por canal"
                items={charts.conversationsByChannel.slices}
                total={charts.conversationsByChannel.total}
              />
              <BarChart
                title="Leads criados — últimos 6 meses"
                items={charts.leadsByMonth.bars}
                total={charts.leadsByMonth.total}
              />
              <BarChart
                title="Ordens de serviço por status"
                items={charts.serviceOrdersByStatus.bars}
                total={charts.serviceOrdersByStatus.total}
              />
            </div>
          ) : null}
          <section className="mt-6 card-panel">
            <h2 className="font-display text-lg text-bone">Atividade recente</h2>
            {activity === null ? (
              <p className="mt-2 text-sm text-smoke">Carregando…</p>
            ) : activity.length === 0 ? (
              <div className="mt-4">
                <EmptyState
                  title="Sem atividade"
                  description="Crie leads, empresas ou contatos para ver o hist\u00f3rico aqui."
                />
              </div>
            ) : (
              <ul className="mt-4 divide-y divide-line">
                {activity.map((item) => (
                  <li
                    key={item.id}
                    className="flex flex-wrap items-center justify-between gap-2 py-3 first:pt-0 last:pb-0"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <StatusBadge label={kindLabel(item.kind)} tone={kindTone(item.kind)} />
                        <Link
                          href={item.href}
                          className="truncate font-medium text-bone hover:text-flame"
                        >
                          {item.label}
                        </Link>
                      </div>
                      <p className="mt-1 text-xs text-faint">{formatDate(item.occurredAt)}</p>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      ) : null}
    </>
  );
}
