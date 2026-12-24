import { describe, expect, it } from 'vitest';
import { formatBusinessMinutes, formatDeadline } from './sla';

describe('sla presentation helpers', () => {
  it('formats business minutes', () => {
    expect(formatBusinessMinutes(30)).toBe('30 min úteis');
    expect(formatBusinessMinutes(240)).toBe('4h úteis');
    expect(formatBusinessMinutes(90)).toBe('1h30 úteis');
    expect(formatBusinessMinutes(-45)).toBe('-45 min úteis');
  });

  it('formats deadline in São Paulo time and paused state', () => {
    expect(formatDeadline(null)).toBe('pausado');
    // 2026-12-24T15:30Z = 12:30 em São Paulo
    expect(formatDeadline('2026-12-24T15:30:00.000Z')).toContain('12:30');
  });
});
