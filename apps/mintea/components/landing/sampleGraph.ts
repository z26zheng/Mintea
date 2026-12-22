import { curveMonotoneX, line } from 'd3-shape';

type Balance = { date: string; netCents: number | null };

/** Same compact plot for the welcome screens. Keep both endpoints of the period. */
export function sampleGraph(history: readonly Balance[], start: string) {
  const points = history.filter((entry): entry is Balance & { netCents: number } =>
    entry.date >= start && entry.netCents !== null);
  if (points.length < 2) throw new Error('The welcome chart needs two sample balances.');
  const first = points[0]!;
  const last = points[points.length - 1]!;
  const count = Math.min(42, points.length);
  const amounts = Array.from({ length: count }, (_, index) =>
    points[Math.round(index * (points.length - 1) / (count - 1))]!.netCents);
  const min = Math.min(...amounts);
  const span = Math.max(...amounts) - min || 1;
  const scale = (d: number) => 116 - ((d - min) / span) * 102;
  const path = line<number>().x((_, index) => index * 360 / (count - 1)).y(scale).curve(curveMonotoneX)(amounts)!;
  return {
    path, y: scale(last.netCents), last: last.netCents,
    delta: last.netCents - first.netCents, firstDate: first.date, lastDate: last.date,
  };
}
