import { SlaCustomerKind, SlaPriority } from '../generated/prisma/client';

/**
 * Spec 040 — prazos padrão iniciais (seção 3 do plano aprovado por Carlos).
 * São apenas o ponto de partida gravado em `sla_policies` na primeira
 * leitura/abertura: depois disso quem manda é a tabela, editável pela API
 * (PUT /sla/policies) sem refazer o sistema. Atendimento aberto guarda
 * snapshot, então mudar a política não muda prazo já em andamento.
 * Valores em minutos úteis (relógio em horário comercial).
 */
export interface SlaPolicyValues {
  customerKind: SlaCustomerKind;
  priority: SlaPriority;
  firstResponseMinutes: number;
  diagnosisMinutes: number | null;
  resolutionMinutes: number;
  afterHours: boolean;
}

const H = 60;

export const DEFAULT_SLA_POLICIES: SlaPolicyValues[] = [
  // Cliente avulso (sem contrato)
  {
    customerKind: 'AVULSO',
    priority: 'CRITICAL',
    firstResponseMinutes: 1 * H,
    diagnosisMinutes: 4 * H,
    resolutionMinutes: 8 * H,
    afterHours: false,
  },
  {
    customerKind: 'AVULSO',
    priority: 'HIGH',
    firstResponseMinutes: 2 * H,
    diagnosisMinutes: 8 * H,
    resolutionMinutes: 16 * H,
    afterHours: false,
  },
  {
    customerKind: 'AVULSO',
    priority: 'NORMAL',
    firstResponseMinutes: 4 * H,
    diagnosisMinutes: 16 * H,
    resolutionMinutes: 40 * H,
    afterHours: false,
  },
  {
    customerKind: 'AVULSO',
    priority: 'LOW',
    firstResponseMinutes: 8 * H,
    diagnosisMinutes: null,
    resolutionMinutes: 80 * H,
    afterHours: false,
  },
  // Cliente com contrato (fila prioritária)
  {
    customerKind: 'CONTRATO',
    priority: 'CRITICAL',
    firstResponseMinutes: 30,
    diagnosisMinutes: 2 * H,
    resolutionMinutes: 4 * H,
    afterHours: false,
  },
  {
    customerKind: 'CONTRATO',
    priority: 'HIGH',
    firstResponseMinutes: 1 * H,
    diagnosisMinutes: 4 * H,
    resolutionMinutes: 8 * H,
    afterHours: false,
  },
  {
    customerKind: 'CONTRATO',
    priority: 'NORMAL',
    firstResponseMinutes: 2 * H,
    diagnosisMinutes: 8 * H,
    resolutionMinutes: 24 * H,
    afterHours: false,
  },
  {
    customerKind: 'CONTRATO',
    priority: 'LOW',
    firstResponseMinutes: 4 * H,
    diagnosisMinutes: null,
    resolutionMinutes: 48 * H,
    afterHours: false,
  },
];

export const SLA_PRIORITY_LABEL: Record<SlaPriority, string> = {
  CRITICAL: 'Crítica',
  HIGH: 'Alta',
  NORMAL: 'Normal',
  LOW: 'Baixa',
};

export const SLA_MILESTONE_LABEL: Record<string, string> = {
  FIRST_RESPONSE: 'Primeira resposta',
  DIAGNOSIS: 'Diagnóstico',
  RESOLUTION: 'Resolução',
};
