import type { DateRange, IsoDate, RangePreset } from './dates';
import type { BalanceChartCoverage } from '../types/database';

export type FinancialMetric =
  | 'netWorth'
  | 'cash'
  | 'assets'
  | 'liabilities'
  | 'cashFlow';

export type ChartGranularity = 'daily' | 'monthly';

export type FinancialSeriesPoint = {
  date: IsoDate;
  /**
   * Balance values are null before the household's first real snapshot. This
   * keeps the chart from inventing a $0 starting balance.
   */
  assetsCents: number | null;
  liabilitiesCents: number | null;
  cashCents: number | null;
  netCents: number | null;
  cashFlowCents: number;
  balanceCoverage?: Record<Exclude<FinancialMetric, 'cashFlow'>, BalanceChartCoverage> | null;
};

export type FinancialChartPoint = {
  date: IsoDate;
  valueCents: number;
  coverage?: BalanceChartCoverage;
  breakBefore?: boolean;
};

export type FinancialMetricDefinition = {
  label: string;
  shortLabel: string;
  periodLabel: string;
  emptyMessage: string;
};

export const FINANCIAL_METRICS: FinancialMetric[] = [
  'netWorth',
  'cash',
  'assets',
  'liabilities',
  'cashFlow',
];

export const FINANCIAL_METRIC_DEFINITIONS: Record<
  FinancialMetric,
  FinancialMetricDefinition
> = {
  netWorth: {
    label: 'Net worth',
    shortLabel: 'Net worth',
    periodLabel: 'Latest net worth',
    emptyMessage: 'Net worth history appears after the first balance snapshot.',
  },
  cash: {
    label: 'Cash',
    shortLabel: 'Cash',
    periodLabel: 'Latest cash balance',
    emptyMessage: 'Cash history appears after a cash account has a balance snapshot.',
  },
  assets: {
    label: 'Assets',
    shortLabel: 'Assets',
    periodLabel: 'Latest asset balance',
    emptyMessage: 'Asset history appears after the first balance snapshot.',
  },
  liabilities: {
    label: 'Liabilities',
    shortLabel: 'Debt',
    periodLabel: 'Latest liabilities',
    emptyMessage: 'Liability history appears after the first balance snapshot.',
  },
  cashFlow: {
    label: 'Cash flow',
    shortLabel: 'Cash flow',
    periodLabel: 'Net cash flow this period',
    emptyMessage: 'Cash flow appears after posted transactions are imported.',
  },
};

export function chartGranularityForPreset(
  preset: RangePreset,
): ChartGranularity {
  return preset === '1M' ? 'daily' : 'monthly';
}

/**
 * Converts a database point into the value users expect to see. Liabilities
 * are stored as negative net-worth contributions but charted as a positive
 * amount owed. A net credit crosses below zero instead of becoming debt.
 */
export function financialMetricValue(
  point: FinancialSeriesPoint,
  metric: FinancialMetric,
): number | null {
  switch (metric) {
    case 'netWorth':
      return point.netCents;
    case 'cash':
      return point.cashCents;
    case 'assets':
      return point.assetsCents;
    case 'liabilities':
      return point.liabilitiesCents === null
        ? null
        : -point.liabilitiesCents || 0;
    case 'cashFlow':
      return point.cashFlowCents;
  }
}

function exactChartCents(value: number): number {
  if (!Number.isSafeInteger(value)) throw new RangeError('This chart exceeds the supported amount range.');
  return value;
}

function flowTotal(points: FinancialChartPoint[]): number {
  const sum = points.reduce((total, point) => total + BigInt(exactChartCents(point.valueCents)), 0n);
  return exactChartCents(Number(sum));
}

/**
 * Produces chart-ready points with metric-aware aggregation.
 *
 * Balances are stocks: monthly charts use the range's first value and then
 * each month end. Cash flow is a flow: monthly charts sum every day in the
 * month. The one-month preset stays daily so recent movement remains visible.
 */
export function buildFinancialChartSeries(
  series: FinancialSeriesPoint[],
  metric: FinancialMetric,
  granularity: ChartGranularity,
): FinancialChartPoint[] {
  let breakBefore = false;
  const daily = series.flatMap((point) => {
    const valueCents = financialMetricValue(point, metric);
    const coverage = metric === 'cashFlow' ? undefined : point.balanceCoverage?.[metric];
    const unverified = Boolean(coverage?.unverifiedAccounts);
    if (valueCents === null || coverage?.coveredAccounts === 0) {
      breakBefore ||= unverified;
      return [];
    }
    const pointStartsNewSegment = breakBefore || unverified;
    breakBefore = unverified;
    return [{ date: point.date, valueCents: exactChartCents(valueCents), ...(coverage ? { coverage } : {}),
      ...(pointStartsNewSegment ? { breakBefore: true } : {}) }];
  });

  if (granularity === 'daily' || daily.length === 0) return daily;

  const months: FinancialChartPoint[][] = [];

  for (const point of daily) {
    const monthKey = point.date.slice(0, 7);
    const currentMonth = months[months.length - 1];

    if (currentMonth?.[0]?.date.slice(0, 7) === monthKey) {
      currentMonth.push(point);
    } else {
      months.push([point]);
    }
  }

  if (metric === 'cashFlow') {
    return months.flatMap((month) => {
      const latest = month[month.length - 1];
      if (!latest) return [];

      return [
        {
          date: latest.date,
          valueCents: flowTotal(month),
        },
      ];
    });
  }

  if (months.length === 1) {
    const latest = months[0]?.[months[0].length - 1];
    return latest ? [latest] : [];
  }

  return months.flatMap((month, index) => {
    const point = index === 0 ? month[0] : month[month.length - 1];
    return point ? [point] : [];
  });
}

export function sameBalanceChartScope(first: FinancialChartPoint, last: FinancialChartPoint) {
  return first.coverage?.coveredAccounts === last.coverage?.coveredAccounts &&
    first.coverage?.eligibleAccounts === last.coverage?.eligibleAccounts;
}

export function balanceTrendComparison(points: FinancialChartPoint[]) {
  const first = points[0];
  const latest = points.at(-1);
  const hasCoverage = Boolean(first?.coverage && latest?.coverage);
  const observations = hasCoverage
    ? new Set(points.flatMap(({ coverage }) => coverage?.lastRecordedDate ? [coverage.lastRecordedDate] : [])).size
    : points.length;
  const scopeChanged = Boolean(first && hasCoverage && points.some((point) => !sameBalanceChartScope(first, point)));
  return {
    observations,
    scopeChanged,
    change: observations >= 2 && !scopeChanged && !points.some((point) => point.breakBefore || point.coverage?.unverifiedAccounts)
      ? financialChartChange(points) : null,
  };
}

/**
 * The default headline is the latest balance, or the net cash flow across the
 * whole selected period.
 */
export function financialMetricHeadline(
  points: FinancialChartPoint[],
  metric: FinancialMetric,
): number | null {
  if (points.length === 0) return null;

  if (metric === 'cashFlow') {
    return flowTotal(points);
  }

  return points[points.length - 1]?.valueCents ?? null;
}

export function financialChartChange(points: FinancialChartPoint[]): {
  changeCents: number;
  changeRatio: number | null;
} {
  const first = points[0];
  const last = points[points.length - 1];

  if (!first || !last) return { changeCents: 0, changeRatio: null };

  const changeCents = exactChartCents(last.valueCents - first.valueCents);
  const crossesZero =
    (first.valueCents < 0 && last.valueCents > 0) ||
    (first.valueCents > 0 && last.valueCents < 0);

  return {
    changeCents,
    changeRatio:
      first.valueCents === 0 || crossesZero
        ? null
        : changeCents / Math.abs(first.valueCents),
  };
}

const UTC_DAY_MS = 86_400_000;
// PostgREST caps each RPC response at 1,000 rows. These RPCs return one row per
// UTC calendar day, so page by date and never rely on row-offset ordering.
const HISTORY_PAGE_DAYS = 1_000;

function historyDay(value: string): Date {
  const date = new Date(value + 'T00:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000-') ||
      !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new RangeError('Enter a valid history date in YYYY-MM-DD format.');
  }
  return date;
}

function historyIso(timestamp: number): IsoDate {
  return new Date(timestamp).toISOString().slice(0, 10);
}

export function normalizeHistoryCurrency(currency: string): string {
  const normalized = currency.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(normalized)) {
    throw new RangeError('History requires a three-letter currency code.');
  }
  return normalized;
}

export function financialHistoryPages(range: DateRange): DateRange[] {
  const start = historyDay(range.start).getTime();
  const endDate = historyDay(range.end);
  const end = endDate.getTime();
  const earliest = new Date(end);
  earliest.setUTCDate(1);
  earliest.setUTCFullYear(earliest.getUTCFullYear() - 5);
  const lastDay = new Date(earliest);
  lastDay.setUTCMonth(lastDay.getUTCMonth() + 1, 0);
  earliest.setUTCDate(Math.min(endDate.getUTCDate(), lastDay.getUTCDate()));
  if (start < earliest.getTime()) throw new RangeError('History ranges can span up to five years.');

  const pages: DateRange[] = [];
  for (let first = start; first <= end; first += HISTORY_PAGE_DAYS * UTC_DAY_MS) {
    const last = Math.min(end, first + (HISTORY_PAGE_DAYS - 1) * UTC_DAY_MS);
    pages.push({ start: historyIso(first), end: historyIso(last) });
  }
  return pages;
}

/** Combine complete date batches, allowing a leading gap before the first balance snapshot. */
export async function readFinancialHistory<T extends { day: IsoDate }>(
  range: DateRange,
  fetchPage: (page: DateRange) => Promise<T[]>,
  startsAtFirstSnapshot = false,
): Promise<T[]> {
  const pages = financialHistoryPages(range);
  if (!pages.length) return [];
  const results = await Promise.all(pages.map(fetchPage));
  const rows = results.flat().sort((a, b) => a.day.localeCompare(b.day));
  if (startsAtFirstSnapshot && !rows.length) return [];

  const first = historyDay(startsAtFirstSnapshot ? rows[0]!.day : range.start).getTime();
  const end = historyDay(range.end).getTime();
  const expectedDays = (end - first) / UTC_DAY_MS + 1;
  if (first < historyDay(range.start).getTime() || rows.length !== expectedDays ||
      rows.some((row, index) => row.day !== historyIso(first + index * UTC_DAY_MS))) {
    throw new Error('Financial history is incomplete. Try loading this range again.');
  }
  return rows;
}
