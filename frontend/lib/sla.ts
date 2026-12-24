/** Spec 040 — tipos e rótulos do SLA. A regra é do backend; aqui só apresentação. */

export type SlaMilestoneView = {
  milestone: 'FIRST_RESPONSE' | 'DIAGNOSIS' | 'RESOLUTION';
  label: string;
  targetMinutes: number;
  elapsedMinutes: number;
  remainingMinutes: number;
  percent: number;
  state: string;
  completedAt: string | null;
  deadlineAt: string | null;
};

export type SlaTicketView = {
  id: string;
  protocol: string;
  title: string;
  channel: string;
  customerKind: 'AVULSO' | 'CONTRATO';
  priority: 'CRITICAL' | 'HIGH' | 'NORMAL' | 'LOW';
  status: string;
  state: string;
  worstPercent: number;
  companyName?: string | null;
  assignedToName?: string | null;
  openedAt: string;
  milestones: SlaMilestoneView[];
};

export type SlaPanel = {
  generatedAt: string;
  counts: {
    total: number;
    vencidos: number;
    emRisco: number;
    atencao: number;
    pausados: number;
    emDia: number;
  };
  tickets: SlaTicketView[];
};

export const SLA_STATE_LABEL: Record<string, string> = {
  OK: 'Em dia',
  ATENCAO: 'Atenção (≥50%)',
  EM_RISCO: 'Em risco (≥80%)',
  VENCIDO: 'Vencido',
  PAUSADO: 'Pausado',
  CUMPRIDO: 'Cumprido',
  CUMPRIDO_COM_ATRASO: 'Cumprido com atraso',
};

export const SLA_PRIORITY_LABEL: Record<string, string> = {
  CRITICAL: 'Crítica',
  HIGH: 'Alta',
  NORMAL: 'Normal',
  LOW: 'Baixa',
};

export function formatBusinessMinutes(minutes: number): string {
  const abs = Math.abs(minutes);
  if (abs < 60) return `${minutes} min úteis`;
  const hours = Math.floor(abs / 60);
  const rest = abs % 60;
  const sign = minutes < 0 ? '-' : '';
  return rest === 0
    ? `${sign}${hours}h úteis`
    : `${sign}${hours}h${String(rest).padStart(2, '0')} úteis`;
}

export function formatDeadline(iso: string | null): string {
  if (!iso) return 'pausado';
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(iso));
}
