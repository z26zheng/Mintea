import { curveMonotoneX, line } from 'd3-shape';

type Balance = { date: string; netCents: number | null };
export const samplePlotWidth = 360;

/** Keep the dated observations used by the detailed demo. */
export function sampleGraph(history: readonly Balance[], start: string) {
  const balances = history.filter((entry): entry is Balance & { netCents: number } =>
    entry.date >= start && entry.netCents !== null);
  if (balances.length < 2) throw new Error('The welcome chart needs two sample balances.');
  const first = balances[0]!;
  const firstTime = Date.parse(first.date);
  const timeSpan = Date.parse(balances[balances.length - 1]!.date) - firstTime;
  const amounts = balances.map(({ netCents }) => netCents);
  const min = Math.min(...amounts);
  const span = Math.max(...amounts) - min || 1;
  const scale = (d: number) => 116 - ((d - min) / span) * 102;
  const points = balances.map(({ date, netCents }) => ({
    date, cents: netCents, delta: netCents - first.netCents,
    x: (Date.parse(date) - firstTime) / timeSpan * samplePlotWidth, y: scale(netCents),
  }));
  const path = line<(typeof points)[number]>().x(({ x }) => x).y(({ y }) => y).curve(curveMonotoneX)(points)!;
  const last = points[points.length - 1]!;
  return {
    path, points, y: last.y, last: last.cents,
    delta: last.delta, firstDate: first.date, lastDate: last.date,
  };
}
