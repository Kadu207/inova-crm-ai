import { AvailabilityConfig } from './availability-config';

/**
 * Public availability grid (phase 2, PR 2). Pure computation: given the
 * tenant config and the occupying events, returns ONLY free start times.
 * No event field (title, client, address, technician, notes) ever leaves
 * this module — the output is dates and ISO start times.
 *
 * Occupation rule (same as phase 1 conflict check): an event occupies
 * [startsAt - travel, endsAt], where travel is the event's own
 * travelMinutes, or the configured default when the event has none (0).
 * A candidate slot occupies [start - configuredTravel, start + duration]
 * and is free when at least one participating technician is free, i.e.
 * busy capacity < number of participating technicians. An unassigned
 * CRM BLOCK is a company block and closes every participating technician;
 * other unassigned occupying events (e.g. a pending public request)
 * consume one unit of capacity each. A BLOCK assigned to one technician
 * closes only that technician.
 *
 * Google/Outlook decision (recorded in this PR): synced external events
 * only block when assigned to a participating technician; unassigned
 * external events do not block, otherwise a personal calendar would
 * silently close the public grid. To block time, assign the technician
 * or create a BLOCK in the CRM.
 */

export interface OccupyingEvent {
  startsAt: Date;
  endsAt: Date;
  travelMinutes: number;
  assignedToId: string | null;
  provider: string;
  serviceType: string | null;
}

export interface PublicAvailabilityDay {
  /** YYYY-MM-DD in America/Sao_Paulo */
  date: string;
  /** Free start times, ISO 8601 UTC */
  slots: string[];
}

export interface PublicAvailability {
  timezone: 'America/Sao_Paulo';
  durationMinutes: number;
  days: PublicAvailabilityDay[];
}

const SLOT_STEP_MINUTES = 30;
const MINUTE = 60_000;

/** UTC offset (minutes) of America/Sao_Paulo at the given instant. */
function saoPauloOffsetMinutes(at: Date): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Sao_Paulo',
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(at);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const asUtc = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    get('hour'),
    get('minute'),
    get('second'),
  );
  return Math.round((asUtc - at.getTime()) / MINUTE);
}

/** Local (Sao Paulo) calendar date + weekday for an instant. */
function localDate(at: Date): { year: number; month: number; day: number; weekday: number } {
  const shifted = new Date(at.getTime() + saoPauloOffsetMinutes(at) * MINUTE);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth(),
    day: shifted.getUTCDate(),
    weekday: shifted.getUTCDay(),
  };
}

/** Instant for a Sao Paulo wall-clock time on a local date. */
function localInstant(year: number, month: number, day: number, hhmm: string): Date {
  const [h, m] = hhmm.split(':').map(Number);
  const guess = new Date(Date.UTC(year, month, day, h, m));
  return new Date(guess.getTime() - saoPauloOffsetMinutes(guess) * MINUTE);
}

function addDays(year: number, month: number, day: number, days: number) {
  const d = new Date(Date.UTC(year, month, day + days));
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth(),
    day: d.getUTCDate(),
    weekday: d.getUTCDay(),
  };
}

const pad = (n: number) => String(n).padStart(2, '0');

export function computePublicAvailability(
  config: AvailabilityConfig,
  technicianIds: string[],
  events: OccupyingEvent[],
  now: Date,
  range?: { from?: Date; to?: Date },
): PublicAvailability {
  const capacity = Math.max(technicianIds.length, 0);
  const earliest = new Date(now.getTime() + config.minNoticeHours * 60 * MINUTE);
  const today = localDate(now);
  const horizonEnd = addDays(today.year, today.month, today.day, config.horizonDays - 1);

  // Relevant occupying windows, precomputed once.
  const windows = events
    .filter((event) => {
      if (event.provider !== 'crm' && !event.assignedToId) return false; // Google/Outlook decision above
      if (event.assignedToId && !technicianIds.includes(event.assignedToId)) return false;
      return true;
    })
    .map((event) => ({
      from: event.startsAt.getTime() - (event.travelMinutes || config.travelMinutes) * MINUTE,
      to: event.endsAt.getTime(),
      assignedToId: event.assignedToId,
      closesAllTechnicians: event.serviceType === 'BLOCK' && !event.assignedToId,
    }));

  const days: PublicAvailabilityDay[] = [];
  for (let offset = 0; offset < config.horizonDays; offset += 1) {
    const date = addDays(today.year, today.month, today.day, offset);
    const window = config.windows.find((w) => w.weekday === date.weekday);
    const slots: string[] = [];
    if (window && capacity > 0) {
      const dayStart = localInstant(date.year, date.month, date.day, window.start);
      const dayEnd = localInstant(date.year, date.month, date.day, window.end);
      for (
        let start = dayStart.getTime();
        start + config.durationMinutes * MINUTE <= dayEnd.getTime();
        start += SLOT_STEP_MINUTES * MINUTE
      ) {
        const candidateFrom = start - config.travelMinutes * MINUTE;
        const candidateTo = start + config.durationMinutes * MINUTE;
        if (start < earliest.getTime()) continue;
        if (range?.from && candidateTo <= range.from.getTime()) continue;
        if (range?.to && start >= range.to.getTime()) continue;
        const busyTechnicians = new Set<string>();
        let unassignedBusy = 0;
        let companyBlocked = false;
        for (const occupied of windows) {
          if (occupied.from < candidateTo && candidateFrom < occupied.to) {
            if (occupied.closesAllTechnicians) companyBlocked = true;
            else if (occupied.assignedToId) busyTechnicians.add(occupied.assignedToId);
            else unassignedBusy += 1;
          }
        }
        if (!companyBlocked && busyTechnicians.size + unassignedBusy < capacity) {
          slots.push(new Date(start).toISOString());
        }
      }
    }
    // Days fully outside a requested range are omitted; horizon caps the rest.
    const dayInstant = localInstant(date.year, date.month, date.day, '00:00');
    const nextDay = addDays(date.year, date.month, date.day, 1);
    const nextInstant = localInstant(nextDay.year, nextDay.month, nextDay.day, '00:00');
    if (range?.to && dayInstant.getTime() >= range.to.getTime()) continue;
    if (range?.from && nextInstant.getTime() <= range.from.getTime()) continue;
    if (
      date.year === horizonEnd.year &&
      date.month === horizonEnd.month &&
      date.day > horizonEnd.day
    )
      continue;
    days.push({ date: `${date.year}-${pad(date.month + 1)}-${pad(date.day)}`, slots });
  }

  return { timezone: 'America/Sao_Paulo', durationMinutes: config.durationMinutes, days };
}
