import { BadRequestException } from '@nestjs/common';

/**
 * Public-availability configuration (phase 2, PR 1), stored per tenant in
 * TenantConfig under AVAILABILITY_CONFIG_KEY as JSON. No new table.
 * Defaults are Carlos's decisions of 2026-12-20.
 */
export const AVAILABILITY_CONFIG_KEY = 'agendaAvailability';

export type BookingMode = 'REQUEST' | 'DIRECT';

export interface AvailabilityWindow {
  /** 0 = Sunday ... 6 = Saturday */
  weekday: number;
  /** HH:mm in America/Sao_Paulo */
  start: string;
  end: string;
}

export interface AvailabilityConfig {
  timezone: 'America/Sao_Paulo';
  windows: AvailabilityWindow[];
  durationMinutes: number;
  travelMinutes: number;
  minNoticeHours: number;
  horizonDays: number;
  retentionHours: number;
  bookingMode: BookingMode;
  technicianIds: string[];
}

export const DEFAULT_AVAILABILITY_CONFIG: AvailabilityConfig = {
  timezone: 'America/Sao_Paulo',
  windows: [
    { weekday: 1, start: '08:00', end: '18:30' },
    { weekday: 2, start: '08:00', end: '18:30' },
    { weekday: 3, start: '08:00', end: '18:30' },
    { weekday: 4, start: '08:00', end: '18:30' },
    { weekday: 5, start: '08:00', end: '18:30' },
    { weekday: 6, start: '08:30', end: '12:30' },
  ],
  durationMinutes: 60,
  travelMinutes: 20,
  minNoticeHours: 4,
  horizonDays: 14,
  retentionHours: 24,
  bookingMode: 'REQUEST',
  technicianIds: [],
};

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function fail(message: string): never {
  throw new BadRequestException(message);
}

function intInRange(value: unknown, field: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    fail(`${field} deve ser um inteiro entre ${min} e ${max}.`);
  }
  return value as number;
}

/** Validates a complete config, throwing BadRequestException with a pt-BR message. */
export function validateAvailabilityConfig(input: unknown): AvailabilityConfig {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    fail('Configuração de disponibilidade inválida.');
  }
  const raw = input as Record<string, unknown>;

  if (!Array.isArray(raw.windows) || raw.windows.length === 0 || raw.windows.length > 7) {
    fail('Informe ao menos um dia de atendimento na janela semanal.');
  }
  const seen = new Set<number>();
  const windows: AvailabilityWindow[] = (raw.windows as unknown[]).map((entry) => {
    if (!entry || typeof entry !== 'object') fail('Janela semanal inválida.');
    const w = entry as Record<string, unknown>;
    const weekday = intInRange(w.weekday, 'Dia da semana', 0, 6);
    if (seen.has(weekday)) fail('Dia da semana repetido na janela.');
    seen.add(weekday);
    if (typeof w.start !== 'string' || !TIME_RE.test(w.start))
      fail('Horário inicial inválido (HH:mm).');
    if (typeof w.end !== 'string' || !TIME_RE.test(w.end)) fail('Horário final inválido (HH:mm).');
    if ((w.start as string) >= (w.end as string)) fail('Horário final deve ser depois do inicial.');
    return { weekday, start: w.start as string, end: w.end as string };
  });
  windows.sort((a, b) => a.weekday - b.weekday);

  const bookingMode = raw.bookingMode ?? 'REQUEST';
  if (bookingMode !== 'REQUEST' && bookingMode !== 'DIRECT') {
    fail('Modo de reserva inválido (REQUEST ou DIRECT).');
  }

  const technicianIds = raw.technicianIds ?? [];
  if (
    !Array.isArray(technicianIds) ||
    technicianIds.length > 20 ||
    technicianIds.some((id) => typeof id !== 'string' || !id)
  ) {
    fail('Lista de técnicos inválida.');
  }

  return {
    timezone: 'America/Sao_Paulo',
    windows,
    durationMinutes: intInRange(raw.durationMinutes, 'Duração padrão (min)', 15, 480),
    travelMinutes: intInRange(raw.travelMinutes, 'Folga/deslocamento (min)', 0, 240),
    minNoticeHours: intInRange(raw.minNoticeHours, 'Antecedência mínima (h)', 0, 168),
    horizonDays: intInRange(raw.horizonDays, 'Horizonte de exibição (dias)', 1, 60),
    retentionHours: intInRange(raw.retentionHours, 'Retenção da solicitação (h)', 1, 168),
    bookingMode,
    technicianIds: [...new Set(technicianIds as string[])],
  };
}

/**
 * Merges a stored/partial value over the defaults and validates the result.
 * A stored value that no longer validates falls back to the defaults rather
 * than breaking the agenda; writes are always validated before saving.
 */
export function resolveAvailabilityConfig(stored: unknown): AvailabilityConfig {
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) {
    return structuredClone(DEFAULT_AVAILABILITY_CONFIG);
  }
  try {
    return validateAvailabilityConfig({ ...DEFAULT_AVAILABILITY_CONFIG, ...(stored as object) });
  } catch {
    return structuredClone(DEFAULT_AVAILABILITY_CONFIG);
  }
}
