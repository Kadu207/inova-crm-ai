'use client';

import {
  barHeightPercent,
  CHART_COLORS,
  pieSlicePaths,
  type ChartItem,
} from '@/lib/dashboard-charts';

function formatPercent(value: number): string {
  return `${value.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`;
}

export function PieChart({
  title,
  items,
  total,
  formatAmount,
  plain,
}: {
  title: string;
  items: ChartItem[];
  total: number;
  formatAmount?: (value: number) => string;
  plain?: boolean;
}) {
  const visible = items.filter((i) => i.value > 0);
  const paths = pieSlicePaths(visible.map((i) => i.value));
  return (
    <section className={plain ? undefined : 'card-panel'} aria-label={title}>
      <h3 className="font-display text-bone">{title}</h3>
      {total <= 0 ? (
        <p className="mt-3 text-sm text-smoke">Sem dados no período.</p>
      ) : (
        <div className="mt-4 flex flex-wrap items-center gap-5">
          <svg
            viewBox="0 0 100 100"
            className="h-36 w-36 shrink-0"
            role="img"
            aria-label={`${title}: ${visible.map((i) => `${i.label} ${i.value}`).join(', ')}`}
          >
            {paths.map((slice, idx) =>
              slice.fullCircle ? (
                <circle
                  key={visible[idx].key}
                  cx="50"
                  cy="50"
                  r="48"
                  fill={CHART_COLORS[idx % CHART_COLORS.length]}
                />
              ) : (
                <path
                  key={visible[idx].key}
                  d={slice.path}
                  fill={CHART_COLORS[idx % CHART_COLORS.length]}
                  stroke="rgba(0,0,0,0.35)"
                  strokeWidth="0.5"
                />
              ),
            )}
          </svg>
          <ul className="min-w-44 flex-1 space-y-1.5 text-sm text-mist">
            {items.map((item) => {
              const colorIdx = visible.findIndex((v) => v.key === item.key);
              return (
                <li key={item.key} className="flex items-center justify-between gap-3">
                  <span className="flex items-center gap-2">
                    <span
                      aria-hidden
                      className="inline-block h-2.5 w-2.5 rounded-sm"
                      style={{
                        background:
                          colorIdx >= 0
                            ? CHART_COLORS[colorIdx % CHART_COLORS.length]
                            : 'rgba(148,163,184,0.35)',
                      }}
                    />
                    <span className="text-bone">{item.label}</span>
                  </span>
                  <span>
                    {item.value} · {formatPercent(item.percent)}
                    {formatAmount && item.amount != null ? ` · ${formatAmount(item.amount)}` : ''}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </section>
  );
}

export function BarChart({
  title,
  items,
  total,
  formatAmount,
  plain,
}: {
  title: string;
  items: ChartItem[];
  total: number;
  formatAmount?: (value: number) => string;
  plain?: boolean;
}) {
  const max = items.reduce((acc, i) => Math.max(acc, i.value), 0);
  return (
    <section className={plain ? undefined : 'card-panel'} aria-label={title}>
      <h3 className="font-display text-bone">{title}</h3>
      {total <= 0 ? (
        <p className="mt-3 text-sm text-smoke">Sem dados no período.</p>
      ) : (
        <>
          <div
            className="mt-4 flex h-36 items-end gap-2"
            role="img"
            aria-label={`${title}: ${items.map((i) => `${i.label} ${i.value}`).join(', ')}`}
          >
            {items.map((item, idx) => (
              <div key={item.key} className="flex min-w-0 flex-1 flex-col items-center gap-1">
                <span className="text-xs text-mist">{item.value}</span>
                <div
                  className="w-full max-w-10 rounded-t"
                  style={{
                    height: `${Math.max(barHeightPercent(item.value, max), item.value > 0 ? 4 : 1)}%`,
                    background: CHART_COLORS[idx % CHART_COLORS.length],
                    opacity: item.value > 0 ? 1 : 0.25,
                  }}
                />
                <span
                  className="w-full truncate text-center text-[11px] text-faint"
                  title={item.label}
                >
                  {item.label}
                </span>
              </div>
            ))}
          </div>
          {formatAmount ? (
            <ul className="mt-3 space-y-1 text-sm text-mist">
              {items
                .filter((i) => i.amount != null && i.value > 0)
                .map((item) => (
                  <li key={item.key} className="flex justify-between gap-3">
                    <span className="text-bone">{item.label}</span>
                    <span>{formatAmount(item.amount ?? 0)}</span>
                  </li>
                ))}
            </ul>
          ) : null}
        </>
      )}
    </section>
  );
}

export type TrendBar = { key: string; label: string; leads: number; conversations: number };

export function TrendChart({ title, bars }: { title: string; bars: TrendBar[] }) {
  const max = bars.reduce((acc, b) => Math.max(acc, b.leads, b.conversations), 0);
  const total = bars.reduce((acc, b) => acc + b.leads + b.conversations, 0);
  const labelEvery = Math.max(1, Math.ceil(bars.length / 10));
  return (
    <section className="card-panel" aria-label={title}>
      <h3 className="font-display text-bone">{title}</h3>
      <p className="mt-1 flex gap-4 text-xs text-mist">
        <span>
          <span
            aria-hidden
            className="mr-1 inline-block h-2.5 w-2.5 rounded-sm"
            style={{ background: CHART_COLORS[0] }}
          />
          Leads
        </span>
        <span>
          <span
            aria-hidden
            className="mr-1 inline-block h-2.5 w-2.5 rounded-sm"
            style={{ background: CHART_COLORS[1] }}
          />
          Conversas
        </span>
      </p>
      {total <= 0 ? (
        <p className="mt-3 text-sm text-smoke">Sem dados no período.</p>
      ) : (
        <div
          className="mt-4 flex h-36 items-end gap-1"
          role="img"
          aria-label={`${title}: ${bars.map((b) => `${b.label} leads ${b.leads}, conversas ${b.conversations}`).join('; ')}`}
        >
          {bars.map((bar, idx) => (
            <div key={bar.key} className="flex min-w-0 flex-1 flex-col items-center gap-1">
              <div className="flex h-28 w-full items-end justify-center gap-0.5">
                <div
                  className="w-1/2 max-w-4 rounded-t"
                  style={{
                    height: `${Math.max(barHeightPercent(bar.leads, max), bar.leads > 0 ? 4 : 1)}%`,
                    background: CHART_COLORS[0],
                    opacity: bar.leads > 0 ? 1 : 0.25,
                  }}
                />
                <div
                  className="w-1/2 max-w-4 rounded-t"
                  style={{
                    height: `${Math.max(barHeightPercent(bar.conversations, max), bar.conversations > 0 ? 4 : 1)}%`,
                    background: CHART_COLORS[1],
                    opacity: bar.conversations > 0 ? 1 : 0.25,
                  }}
                />
              </div>
              <span className="w-full truncate text-center text-[11px] text-faint">
                {idx % labelEvery === 0 ? bar.label : ''}
              </span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
