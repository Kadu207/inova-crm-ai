import { DEFAULT_AVAILABILITY_CONFIG } from './availability-config';
import { computePublicAvailability, OccupyingEvent } from './public-availability';

const config = { ...DEFAULT_AVAILABILITY_CONFIG, technicianIds: ['tech-1', 'tech-2'] };
const techs = ['tech-1', 'tech-2'];
// Monday 2026-12-21 00:00 Sao Paulo = 03:00Z; "now" Sunday 2026-12-20 12:00 SP.
const now = new Date('2026-12-20T15:00:00.000Z');

const event = (partial: Partial<OccupyingEvent>): OccupyingEvent => ({
  startsAt: new Date('2026-12-21T13:00:00.000Z'), // 10:00 SP
  endsAt: new Date('2026-12-21T14:00:00.000Z'), // 11:00 SP
  travelMinutes: 20,
  assignedToId: 'tech-1',
  provider: 'crm',
  serviceType: null,
  ...partial,
});

describe('computePublicAvailability (phase 2, PR 2)', () => {
  it('generates weekday grid in 30min steps, end inside window, Sunday closed', () => {
    const result = computePublicAvailability(config, techs, [], now);
    const monday = result.days.find((d) => d.date === '2026-12-21');
    expect(monday?.slots[0]).toBe('2026-12-21T11:00:00.000Z'); // 08:00 SP
    expect(monday?.slots).toContain('2026-12-21T11:30:00.000Z');
    // Last start 17:30 SP (ends 18:30); 18:00 would end after window.
    expect(monday?.slots[monday.slots.length - 1]).toBe('2026-12-21T20:30:00.000Z');
    const sunday = result.days.find((d) => d.date === '2026-12-20');
    expect(sunday?.slots).toEqual([]);
    const saturday = result.days.find((d) => d.date === '2026-12-26');
    expect(saturday?.slots[0]).toBe('2026-12-26T11:30:00.000Z'); // 08:30 SP
    expect(saturday?.slots[saturday.slots.length - 1]).toBe('2026-12-26T14:30:00.000Z'); // 11:30 SP
    expect(result.days).toHaveLength(config.horizonDays);
  });

  it('respects minimum notice of 4h', () => {
    // Monday 05:00 SP: earliest slot start is 09:00 SP = 12:00Z.
    const mondayEarly = new Date('2026-12-21T08:00:00.000Z');
    const result = computePublicAvailability(config, techs, [], mondayEarly);
    const monday = result.days.find((d) => d.date === '2026-12-21');
    expect(monday?.slots[0]).toBe('2026-12-21T12:00:00.000Z');
  });

  it('one busy technician keeps slot open; both busy close it, counting travel', () => {
    const one = computePublicAvailability(config, techs, [event({})], now);
    expect(one.days[1].slots).toContain('2026-12-21T13:00:00.000Z');
    const both = computePublicAvailability(
      config,
      techs,
      [event({}), event({ assignedToId: 'tech-2' })],
      now,
    );
    // 09:30 SP candidate occupies from 09:10 (travel) and overlaps 09:40-11:00.
    expect(both.days[1].slots).not.toContain('2026-12-21T12:30:00.000Z');
    expect(both.days[1].slots).not.toContain('2026-12-21T13:00:00.000Z');
    expect(both.days[1].slots).not.toContain('2026-12-21T13:30:00.000Z');
    // 11:30 SP candidate occupies from 11:10, after both end 11:00.
    expect(both.days[1].slots).toContain('2026-12-21T14:30:00.000Z');
  });

  it('unassigned occupying events consume capacity; unassigned Google/Outlook do not block', () => {
    const pending = event({ assignedToId: null });
    const otherTechBusy = event({ assignedToId: 'tech-1' });
    const result = computePublicAvailability(config, techs, [pending, otherTechBusy], now);
    expect(result.days[1].slots).not.toContain('2026-12-21T13:00:00.000Z');
    const external = computePublicAvailability(
      config,
      techs,
      [
        event({ assignedToId: null, provider: 'google' }),
        event({ assignedToId: null, provider: 'outlook' }),
      ],
      now,
    );
    expect(external.days[1].slots).toContain('2026-12-21T13:00:00.000Z');
    const externalAssigned = computePublicAvailability(
      config,
      techs,
      [event({ provider: 'google' }), event({ assignedToId: 'tech-2', provider: 'outlook' })],
      now,
    );
    expect(externalAssigned.days[1].slots).not.toContain('2026-12-21T13:00:00.000Z');
  });

  it('unassigned company BLOCK closes every technician for the whole day', () => {
    const blockedDates = ['2026-12-24', '2026-12-25', '2026-12-26', '2027-01-01', '2027-01-02'];
    const blocks = blockedDates.map((date) => {
      const startsAt = new Date(`${date}T03:00:00.000Z`); // 00:00 Sao Paulo
      return event({
        startsAt,
        endsAt: new Date(startsAt.getTime() + 24 * 60 * 60_000),
        travelMinutes: 0,
        assignedToId: null,
        serviceType: 'BLOCK',
      });
    });

    const result = computePublicAvailability(config, techs, blocks, now);

    for (const date of blockedDates) {
      expect(result.days.find((d) => d.date === date)?.slots).toEqual([]);
    }
    // Neighbouring open days are untouched.
    expect(result.days.find((d) => d.date === '2026-12-23')?.slots.length).toBeGreaterThan(0);
    expect(result.days.find((d) => d.date === '2026-12-28')?.slots.length).toBeGreaterThan(0);
  });

  it('assigned BLOCK and unassigned non-BLOCK each consume only one capacity unit', () => {
    const assignedBlock = computePublicAvailability(
      config,
      techs,
      [event({ serviceType: 'BLOCK' })],
      now,
    );
    expect(assignedBlock.days[1].slots).toContain('2026-12-21T13:00:00.000Z');

    const pending = computePublicAvailability(
      config,
      techs,
      [event({ assignedToId: null, serviceType: 'TECHNICAL_VISIT' })],
      now,
    );
    expect(pending.days[1].slots).toContain('2026-12-21T13:00:00.000Z');
  });

  it('never leaks event fields: output is only timezone, duration, dates and slots', () => {
    const result = computePublicAvailability(config, techs, [event({})], now);
    expect(Object.keys(result).sort()).toEqual(['days', 'durationMinutes', 'timezone']);
    for (const day of result.days) {
      expect(Object.keys(day).sort()).toEqual(['date', 'slots']);
    }
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('tech-1');
    expect(serialized).not.toContain('title');
  });

  it('clamps requested range to the horizon', () => {
    const result = computePublicAvailability(config, techs, [], now, {
      from: new Date('2026-12-22T03:00:00.000Z'),
      to: new Date('2026-12-23T03:00:00.000Z'),
    });
    expect(result.days.map((d) => d.date)).toEqual(['2026-12-22']);
  });
});
