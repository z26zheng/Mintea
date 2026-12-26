import { curveMonotoneX, line } from 'd3-shape';

type Balance = { date: string; netCents: number | null };
export const samplePlotWidth = 360;

/** Same compact plot for the welcome screens. Keep both endpoints of the period. */
export function sampleGraph(history: readonly Balance[], start: string) {
  const balances = history.filter((entry): entry is Balance & { netCents: number } =>
    entry.date >= start && entry.netCents !== null);
  if (balances.length < 2) throw new Error('The welcome chart needs two sample balances.');
  const first = balances[0]!;
  const count = Math.min(42, balances.length);
  const plotted = Array.from({ length: count }, (_, index) =>
    balances[Math.round(index * (balances.length - 1) / (count - 1))]!);
  const amounts = plotted.map(({ netCents }) => netCents);
  const min = Math.min(...amounts);
  const span = Math.max(...amounts) - min || 1;
  const scale = (d: number) => 116 - ((d - min) / span) * 102;
  const points = plotted.map(({ date, netCents }, index) => ({
    date, cents: netCents, delta: netCents - first.netCents, x: index * samplePlotWidth / (count - 1), y: scale(netCents),
  }));
  const path = line<(typeof points)[number]>().x(({ x }) => x).y(({ y }) => y).curve(curveMonotoneX)(points)!;
  const last = points[points.length - 1]!;
  return {
    path, points, y: last.y, last: last.cents,
    delta: last.delta, firstDate: first.date, lastDate: last.date,
  };
}
