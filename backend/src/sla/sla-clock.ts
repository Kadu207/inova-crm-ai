/**
 * Spec 040 — relógio do SLA (funções puras, regra só no backend).
 *
 * Horário comercial America/Sao_Paulo: seg–sex 8h–18h30, sáb 8h30–12h30
 * (decisão de Carlos, mesma janela da agenda pública). Fora disso o relógio
 * não corre, exceto política com plantão (`afterHours`), que corre 24h.
 * Bloqueios de empresa da agenda e pausas auditadas pausam o relógio.
 */

export interface TimeInterval {
  startsAt: Date;
  endsAt: Date;
}

export interface SlaClockOptions {
  /** Bloqueios de empresa (agenda) que pausam o relógio. */
  blocks?: TimeInterval[];
  /** Pausas auditadas (aguardando cliente/peça/aprovação). */
  pauses?: TimeInterval[];
  /** Plantão: relógio corre 24h (pausas continuam pausando). */
  afterHours?: boolean;
}

/** weekday 0=domingo … 6=sábado; minutos desde a meia-noite em São Paulo. */
const WINDOWS: Record<number, { start: number; end: number } | undefined> = {
  1: { start: 8 * 60, end: 18 * 60 + 30 },
  2: { start: 8 * 60, end: 18 * 60 + 30 },
  3: { start: 8 * 60, end: 18 * 60 + 30 },
  4: { start: 8 * 60, end: 18 * 60 + 30 },
  5: { start: 8 * 60, end: 18 * 60 + 30 },
  6: { start: 8 * 60 + 30, end: 12 * 60 + 30 },
};

const TZ = 'America/Sao_Paulo';
const MINUTE_MS = 60_000;

interface WallParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

const formatter = new Intl.DateTimeFormat('en-US', {
  timeZone: TZ,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

function wallParts(date: Date): WallParts {
  const parts: Record<string, number> = {};
  for (const part of formatter.formatToParts(date)) {
    if (part.type !== 'literal') parts[part.type] = Number(part.value);
  }
  return {
    year: parts.year,
    month: parts.month,
    day: parts.day,
    hour: parts.hour % 24,
    minute: parts.minute,
    second: parts.second,
  };
}

/** Deslocamento do fuso (parede − UTC) em ms no instante dado. */
function offsetMs(date: Date): number {
  const p = wallParts(date);
  const wallAsUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return wallAsUtc - Math.floor(date.getTime() / 1000) * 1000;
}

/** Instante UTC do horário de parede de São Paulo (ano/mês/dia + minutos do dia). */
function wallToUtc(year: number, month: number, day: number, minutesOfDay: number): Date {
  const wallAsUtc = Date.UTC(year, month - 1, day) + minutesOfDay * MINUTE_MS;
  // Duas passadas para acertar o deslocamento perto de viradas de fuso.
  let utc = wallAsUtc - offsetMs(new Date(wallAsUtc));
  utc = wallAsUtc - offsetMs(new Date(utc));
  return new Date(utc);
}

/** Data de parede (São Paulo) deslocada de `addDays`, com weekday. */
function wallDay(
  base: WallParts,
  addDays: number,
): { year: number; month: number; day: number; weekday: number } {
  const d = new Date(Date.UTC(base.year, base.month - 1, base.day + addDays));
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    weekday: d.getUTCDay(),
  };
}

function mergeIntervals(intervals: TimeInterval[]): { start: number; end: number }[] {
  const sorted = intervals
    .map((i) => ({ start: i.startsAt.getTime(), end: i.endsAt.getTime() }))
    .filter((i) => i.end > i.start)
    .sort((a, b) => a.start - b.start);
  const merged: { start: number; end: number }[] = [];
  for (const interval of sorted) {
    const last = merged[merged.length - 1];
    if (last && interval.start <= last.end) {
      last.end = Math.max(last.end, interval.end);
    } else {
      merged.push({ ...interval });
    }
  }
  return merged;
}

/** Trechos livres de [start,end] removendo os intervalos excluídos (mesclados). */
function freeSegments(
  start: number,
  end: number,
  excluded: { start: number; end: number }[],
): { start: number; end: number }[] {
  const segments: { start: number; end: number }[] = [];
  let cursor = start;
  for (const ex of excluded) {
    if (ex.end <= cursor) continue;
    if (ex.start >= end) break;
    if (ex.start > cursor) segments.push({ start: cursor, end: Math.min(ex.start, end) });
    cursor = Math.max(cursor, ex.end);
    if (cursor >= end) break;
  }
  if (cursor < end) segments.push({ start: cursor, end });
  return segments;
}

/**
 * Minutos úteis decorridos entre `start` e `end`: só horário comercial,
 * sem bloqueios de empresa e sem pausas. Plantão conta minutos corridos
 * (pausas ainda descontam; bloqueio de empresa não pausa plantão).
 */
export function elapsedBusinessMinutes(
  start: Date,
  end: Date,
  options: SlaClockOptions = {},
): number {
  const from = start.getTime();
  const to = end.getTime();
  if (to <= from) return 0;

  if (options.afterHours) {
    const pauses = mergeIntervals(options.pauses ?? []);
    const free = freeSegments(from, to, pauses);
    return Math.round(free.reduce((sum, s) => sum + (s.end - s.start), 0) / MINUTE_MS);
  }

  const excluded = mergeIntervals([...(options.blocks ?? []), ...(options.pauses ?? [])]);
  const base = wallParts(start);
  let totalMs = 0;
  // Um dia a mais de margem nas pontas por causa do fuso.
  for (let add = -1; ; add += 1) {
    const day = wallDay(base, add);
    const window = WINDOWS[day.weekday];
    const dayStartUtc = wallToUtc(day.year, day.month, day.day, 0).getTime();
    if (dayStartUtc > to) break;
    if (!window) continue;
    const windowStart = Math.max(
      wallToUtc(day.year, day.month, day.day, window.start).getTime(),
      from,
    );
    const windowEnd = Math.min(wallToUtc(day.year, day.month, day.day, window.end).getTime(), to);
    if (windowEnd <= windowStart) continue;
    for (const segment of freeSegments(windowStart, windowEnd, excluded)) {
      totalMs += segment.end - segment.start;
    }
  }
  return Math.round(totalMs / MINUTE_MS);
}

/**
 * Instante em que `minutes` minutos úteis terão decorrido a partir de
 * `start`, pulando fora de horário, bloqueios e pausas conhecidos.
 * É o prazo projetado exibido no painel.
 */
export function addBusinessMinutes(
  start: Date,
  minutes: number,
  options: SlaClockOptions = {},
): Date {
  if (minutes <= 0) return new Date(start.getTime());
  let remainingMs = minutes * MINUTE_MS;

  if (options.afterHours) {
    const pauses = mergeIntervals(options.pauses ?? []);
    let cursor = start.getTime();
    for (const pause of pauses) {
      if (pause.end <= cursor) continue;
      const freeMs = Math.max(0, pause.start - cursor);
      if (remainingMs <= freeMs) return new Date(cursor + remainingMs);
      remainingMs -= freeMs;
      cursor = Math.max(cursor, pause.end);
    }
    return new Date(cursor + remainingMs);
  }

  const excluded = mergeIntervals([...(options.blocks ?? []), ...(options.pauses ?? [])]);
  const base = wallParts(start);
  const from = start.getTime();
  for (let add = -1; add < 3660; add += 1) {
    const day = wallDay(base, add);
    const window = WINDOWS[day.weekday];
    if (!window) continue;
    const windowStart = Math.max(
      wallToUtc(day.year, day.month, day.day, window.start).getTime(),
      from,
    );
    const windowEnd = wallToUtc(day.year, day.month, day.day, window.end).getTime();
    if (windowEnd <= windowStart) continue;
    for (const segment of freeSegments(windowStart, windowEnd, excluded)) {
      const segmentMs = segment.end - segment.start;
      if (remainingMs <= segmentMs) return new Date(segment.start + remainingMs);
      remainingMs -= segmentMs;
    }
  }
  // Inatingível na prática (10 anos de janela); devolve o início.
  return new Date(from);
}

/** AAAAMMDD do instante no fuso de São Paulo (base do protocolo). */
export function protocolDayKey(date: Date): string {
  const p = wallParts(date);
  const mm = String(p.month).padStart(2, '0');
  const dd = String(p.day).padStart(2, '0');
  return `${p.year}${mm}${dd}`;
}
