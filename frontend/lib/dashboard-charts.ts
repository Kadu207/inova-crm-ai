/** Spec 074 — só geometria de apresentação; valores/percentuais vêm do backend. */

export type PieSlicePath = {
  path: string;
  startAngle: number;
  endAngle: number;
  fullCircle: boolean;
};

export function barHeightPercent(value: number, max: number): number {
  if (!Number.isFinite(value) || !Number.isFinite(max) || max <= 0 || value <= 0) return 0;
  return Math.min(100, (value / max) * 100);
}

function point(cx: number, cy: number, r: number, angleDeg: number): [number, number] {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  return [cx + r * Math.cos(rad), cy + r * Math.sin(rad)];
}

/** Fatias de pizza (viewBox 0 0 100 100), começando no topo, sentido horário. */
export function pieSlicePaths(values: number[]): PieSlicePath[] {
  const total = values.reduce((acc, v) => acc + (v > 0 ? v : 0), 0);
  if (total <= 0) return [];
  const positive = values.filter((v) => v > 0);
  if (positive.length === 1) {
    return [{ path: '', startAngle: -90, endAngle: 270, fullCircle: true }];
  }
  const slices: PieSlicePath[] = [];
  let angle = -90;
  for (const value of values) {
    if (value <= 0) continue;
    const sweep = (value / total) * 360;
    const start = angle;
    const end = angle + sweep;
    const [x1, y1] = point(50, 50, 48, start + 90);
    const [x2, y2] = point(50, 50, 48, end + 90);
    const largeArc = sweep > 180 ? 1 : 0;
    slices.push({
      path: `M 50 50 L ${x1.toFixed(2)} ${y1.toFixed(2)} A 48 48 0 ${largeArc} 1 ${x2.toFixed(2)} ${y2.toFixed(2)} Z`,
      startAngle: start,
      endAngle: end,
      fullCircle: false,
    });
    angle = end;
  }
  return slices;
}

export const CHART_COLORS = [
  '#f97316',
  '#38bdf8',
  '#34d399',
  '#facc15',
  '#a78bfa',
  '#f472b6',
  '#94a3b8',
  '#fb7185',
] as const;

export type ChartItem = {
  key: string;
  label: string;
  value: number;
  percent: number;
  amount?: number;
};
