import type { ReportActivity } from '@mintea/core';

export const REPORT_METRICS = [
  { value: 'netCents', label: 'Net cash flow' },
  { value: 'incomeCents', label: 'Net income' },
  { value: 'spendingCents', label: 'Net spending' },
] as const;

export type ReportMetric = (typeof REPORT_METRICS)[number]['value'];

export function reportMetricEntries(activity: ReportActivity | undefined, metric: ReportMetric) {
  if (!activity) return [];
  const entries = metric === 'incomeCents' ? activity.income
    : metric === 'spendingCents' ? activity.spending : [...activity.income, ...activity.spending];
  return entries.slice().sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id));
}
