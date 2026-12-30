import { normalizeChatwootChannel } from './chatwoot-channel';

/** Spec 074 — séries de gráfico calculadas no backend (frontend só desenha). */
export type ChartItem = {
  key: string;
  label: string;
  value: number;
  percent: number;
  amount?: number;
};

export type ChartSeries = { total: number; slices: ChartItem[] };
export type ChartBars = { total: number; bars: ChartItem[] };

export const LEAD_STATUS_LABELS: Record<string, string> = {
  NEW: 'Novo',
  CONTACTED: 'Contatado',
  QUALIFIED: 'Qualificado',
  UNQUALIFIED: 'Não qualificado',
  CONVERTED: 'Convertido',
  LOST: 'Perdido',
};
export const LEAD_SOURCE_LABELS: Record<string, string> = {
  MANUAL: 'Manual',
  CHATWOOT: 'Atendimento',
  WEB: 'Site',
  IMPORT: 'Importação',
  API: 'API',
};
export const CONVERSATION_STATUS_LABELS: Record<string, string> = {
  OPEN: 'Aberta',
  PENDING: 'Pendente',
  RESOLVED: 'Resolvida',
  SNOOZED: 'Adiada',
};
export const PROPOSAL_STATUS_LABELS: Record<string, string> = {
  DRAFT: 'Rascunho',
  PENDING_APPROVAL: 'Aguardando aprovação',
  APPROVED: 'Aprovada',
  SENT: 'Enviada',
  ACCEPTED: 'Aceita',
  REJECTED: 'Recusada',
  EXPIRED: 'Expirada',
  CANCELLED: 'Cancelada',
};
export const SERVICE_ORDER_STATUS_LABELS: Record<string, string> = {
  OPEN: 'Aberta',
  SCHEDULED: 'Agendada',
  IN_PROGRESS: 'Em execução',
  WAITING_PART: 'Aguardando peça',
  WAITING_APPROVAL: 'Aguardando aprovação',
  COMPLETED: 'Concluída',
  DELIVERED: 'Entregue',
  CANCELLED: 'Cancelada',
};
export const SERVICE_ORDER_TYPE_LABELS: Record<string, string> = {
  INSTALLATION: 'Instalação',
  CORRECTIVE_MAINTENANCE: 'Manutenção corretiva',
  PREVENTIVE_MAINTENANCE: 'Manutenção preventiva',
  TECHNICAL_VISIT: 'Visita técnica',
  MONTHLY_CONTRACT: 'Contrato mensal',
  WARRANTY: 'Garantia',
  OTHER: 'Outro',
};
export const CALENDAR_STATUS_LABELS: Record<string, string> = {
  REQUESTED: 'Solicitado',
  CONFIRMED: 'Confirmado',
  EN_ROUTE: 'A caminho',
  IN_PROGRESS: 'Em atendimento',
  COMPLETED: 'Concluído',
  CANCELLED: 'Cancelado',
  NOT_DONE: 'Não realizado',
};
const CHANNEL_LABELS: Record<string, string> = {
  whatsapp: 'WhatsApp',
  telegram: 'Telegram',
  web: 'Site',
  instagram: 'Instagram',
  facebook: 'Facebook',
  email: 'E-mail',
  sms: 'SMS',
  chatwoot: 'Chatwoot',
  unknown: 'Não informado',
};

function percent(value: number, total: number): number {
  if (total <= 0) return 0;
  return Math.round((value / total) * 1000) / 10;
}

function withPercent(items: Array<Omit<ChartItem, 'percent'>>): ChartItem[] {
  const total = items.reduce((acc, i) => acc + i.value, 0);
  return items.map((i) => ({ ...i, percent: percent(i.value, total) }));
}

/** Todos os valores do enum, na ordem dada, zeros incluídos. */
export function enumSeries(
  order: string[],
  labels: Record<string, string>,
  rows: Array<{ key: string; value: number; amount?: number }>,
): ChartItem[] {
  const byKey = new Map(rows.map((r) => [r.key, r]));
  return withPercent(
    order.map((key) => {
      const row = byKey.get(key);
      return {
        key,
        label: labels[key] ?? key,
        value: row?.value ?? 0,
        ...(row?.amount != null ? { amount: row.amount } : {}),
      };
    }),
  );
}

/** Ordena desc e agrega o excedente em "Outros" (teto de fatias). */
export function topWithOthers(items: Array<Omit<ChartItem, 'percent'>>, max = 7): ChartItem[] {
  const sorted = [...items].sort((a, b) => b.value - a.value || a.label.localeCompare(b.label));
  if (sorted.length <= max) return withPercent(sorted);
  const head = sorted.slice(0, max);
  const rest = sorted.slice(max);
  return withPercent([
    ...head,
    {
      key: 'others',
      label: 'Outros',
      value: rest.reduce((acc, i) => acc + i.value, 0),
    },
  ]);
}

/** Conversas por canal: variantes do Chatwoot fundidas no backend. */
export function channelSeries(rows: Array<{ channel: string | null; value: number }>): ChartItem[] {
  const merged = new Map<string, number>();
  for (const row of rows) {
    const key = row.channel?.trim() ? normalizeChatwootChannel(row.channel) : 'unknown';
    merged.set(key, (merged.get(key) ?? 0) + row.value);
  }
  return topWithOthers(
    [...merged.entries()].map(([key, value]) => ({
      key,
      label: CHANNEL_LABELS[key] ?? key,
      value,
    })),
  );
}

const SP_FORMAT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Sao_Paulo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** Data civil em America/Sao_Paulo: {year, month (1-12), day}. */
export function spDateParts(date: Date): { year: number; month: number; day: number } {
  const parts = SP_FORMAT.formatToParts(date);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return { year: get('year'), month: get('month'), day: get('day') };
}

export function spMonthKey(date: Date): string {
  const { year, month } = spDateParts(date);
  return `${year}-${String(month).padStart(2, '0')}`;
}

export function spDayKey(date: Date): string {
  const { year, month, day } = spDateParts(date);
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

const MONTH_SHORT = [
  'jan',
  'fev',
  'mar',
  'abr',
  'mai',
  'jun',
  'jul',
  'ago',
  'set',
  'out',
  'nov',
  'dez',
];

export function monthLabel(key: string): string {
  const [year, month] = key.split('-').map(Number);
  return `${MONTH_SHORT[month - 1]}/${String(year).slice(2)}`;
}

/** Chaves dos últimos `count` meses civis SP terminando no mês de `end`. */
export function lastMonthKeys(end: Date, count: number): string[] {
  const { year, month } = spDateParts(end);
  const keys: string[] = [];
  for (let i = count - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(year, month - 1 - i, 1));
    keys.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`);
  }
  return keys;
}
