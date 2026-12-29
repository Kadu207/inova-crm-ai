import { describe, expect, it } from 'vitest';
import { barHeightPercent, pieSlicePaths } from './dashboard-charts';

describe('dashboard-charts geometria (spec 074)', () => {
  it('pizza: fatias somam o círculo e fatia única vira círculo cheio', () => {
    const slices = pieSlicePaths([60, 30, 10]);
    expect(slices).toHaveLength(3);
    expect(slices[0].startAngle).toBe(-90);
    expect(slices[2].endAngle).toBeCloseTo(270);
    expect(slices.every((s) => s.path.startsWith('M '))).toBe(true);
    const single = pieSlicePaths([5]);
    expect(single).toHaveLength(1);
    expect(single[0].fullCircle).toBe(true);
    expect(pieSlicePaths([0, 0])).toEqual([]);
  });

  it('barras: maior = 100%, zero = 0, sem NaN', () => {
    expect(barHeightPercent(10, 10)).toBe(100);
    expect(barHeightPercent(5, 10)).toBe(50);
    expect(barHeightPercent(0, 10)).toBe(0);
    expect(barHeightPercent(3, 0)).toBe(0);
  });
});
