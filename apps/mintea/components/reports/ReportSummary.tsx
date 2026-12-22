import { useMemo, useState } from 'react';
import { Pressable, Text, useWindowDimensions, View } from 'react-native';
import { comparePeriods, formatMoney, type DateRange, type PeriodSummary, type ReportActivity } from '@mintea/core';

import { Button, Card, DecorativeIcon } from '../ui';
import { LeafContours } from '../overview/MonthlyCards';
import { SpendingTransactions } from '../SpendingTransactions';
import { reportRangeLabel } from './ReportControls';
import { REPORT_METRICS, reportMetricEntries, type ReportMetric } from './reportMetrics';
import { spendingDisplay } from './spendingDisplay';

export type ReportComparisonStatus = 'loading' | 'ready' | 'partial' | 'offline' | 'failed' | 'none';

const percentage = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 2 });
const focusRing = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-500';
const metricLabel = 'text-xs font-medium text-ink-600 dark:text-ink-300';
const metricValue = 'text-xl font-semibold tabular-nums tracking-tight text-ink-900 dark:text-ink-50';

function amount(cents: number, currency: string) {
  return Number.isSafeInteger(cents) ? formatMoney(cents, { currency }) : 'Unavailable';
}

function spendingAmount(cents: number, currency: string) {
  const spending = spendingDisplay(cents, currency);
  return spending.credit ? `${spending.amount} credit` : amount(cents, currency);
}

function comparisonChange(current: number, previous: number, currency: string) {
  const { deltaCents, deltaRatio } = comparePeriods(current, previous);
  if (!Number.isSafeInteger(deltaCents)) return 'Change unavailable';
  if (deltaCents === 0) return 'No change';
  const direction = deltaCents > 0 ? 'higher' : 'lower';
  const ratio = deltaRatio === null ? 0 : Math.abs(deltaRatio);
  const relative = current >= 0 && previous > 0 && ratio >= 0.01 && ratio < 100
    ? ` · ${percentage.format(ratio)}` : '';
  return `${amount(Math.abs(deltaCents), currency)} ${direction}${relative}`;
}

const comparisonStatusText: Partial<Record<ReportComparisonStatus, string>> = {
  loading: 'Loading the previous period…',
  partial: 'The previous period exceeded the report limit.',
  offline: 'Connect to load the previous period.',
  failed: 'Could not load the previous period.',
};

export function ReportSummary({ current, activity, previous, currentRange, previousRange, currency, comparisonStatus, retryComparison }: {
  current: PeriodSummary;
  activity: ReportActivity;
  previous: PeriodSummary | null;
  currentRange: DateRange;
  previousRange: DateRange | null;
  currency: string;
  comparisonStatus: ReportComparisonStatus;
  retryComparison: () => void;
}) {
  const [width, setWidth] = useState(0);
  const { fontScale } = useWindowDimensions();
  const [selected, select] = useState<ReportMetric | null>(null);
  const [showComparison, setComparison] = useState(false);
  const readableWidth = width / Math.max(1, fontScale);
  const wide = readableWidth >= 760;
  const singleColumn = readableWidth < 318;
  const evidence = useMemo(() => selected ? reportMetricEntries(activity, selected) : [], [activity, selected]);
  const canCompare = comparisonStatus === 'ready' && previous && previousRange;
  const status = comparisonStatusText[comparisonStatus];
  const savings = current.savingsRate === null ? null : percentage.format(current.savingsRate);
  const rateCaption = savings ? `Savings rate ${savings}`
    : Number.isSafeInteger(current.incomeCents) && Number.isSafeInteger(current.netCents)
      ? 'Savings rate requires positive net income' : 'Exact savings rate unavailable';
  const netMeaning = !Number.isSafeInteger(current.netCents) ? 'Exact amount unavailable'
    : current.netCents < 0 ? 'Net outflow' : current.netCents > 0 ? 'Net inflow' : 'Inflow and outflow balance';
  const selectedLabel = REPORT_METRICS.find(({ value }) => value === selected)?.label;
  const display = (metric: ReportMetric, summary: PeriodSummary) => metric === 'spendingCents'
    ? spendingAmount(summary[metric], currency) : amount(summary[metric], currency);
  const toggle = (metric: ReportMetric) => select((currentMetric) => currentMetric === metric ? null : metric);

  return (
    <Card className="overflow-hidden">
      <View className={wide ? 'flex-row' : ''} onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}>
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: selected === 'netCents' }}
          aria-expanded={selected === 'netCents'} accessibilityLabel={`Net cash flow ${display('netCents', current)}${wide ? '' : `, ${rateCaption}`}, view ${current.countedTransactions} posted ${current.countedTransactions === 1 ? 'entry' : 'entries'}`}
          onPress={() => toggle('netCents')}
          className={`min-w-0 justify-center gap-1.5 overflow-hidden bg-[#0A4937] px-5 py-5 active:bg-mint-900 sm:px-6 ${focusRing} ${wide ? 'w-[36%]' : ''}`}>
          <LeafContours />
          <View className="flex-row items-center justify-between gap-2">
            <Text className="min-w-0 flex-1 text-sm font-medium text-mint-100">Net cash flow</Text>
            <DecorativeIcon name={selected === 'netCents' ? 'chevron-up' : 'chevron-down'} size={16} color="#D0EBDD" />
          </View>
          <Text className="font-semibold tabular-nums tracking-[-1px] text-white text-[34px] sm:text-[38px]">
            {display('netCents', current)}
          </Text>
          <View className="flex-row flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <Text className="text-sm text-mint-100">{netMeaning}</Text>
            {!wide ? <Text className="text-sm font-medium tabular-nums text-mint-100">{rateCaption}</Text> : null}
          </View>
        </Pressable>
        {/* In a vertical scroll view a flexing column can collapse to the
            first wrapped row on iOS. Only distribute space horizontally. */}
        <View className={`min-w-0 p-2 sm:p-3 ${wide ? 'flex-1' : ''} ${singleColumn ? '' : 'flex-row items-stretch'}`}>
          {REPORT_METRICS.slice(1).map(({ value, label }) => {
            const active = selected === value;
            return (
              <Pressable key={value} accessibilityRole="button" accessibilityState={{ expanded: active }} aria-expanded={active}
                accessibilityLabel={`${label} ${display(value, current)}, view posted entries`} onPress={() => toggle(value)}
                className={`min-w-0 ${singleColumn ? '' : 'flex-1'} justify-center gap-1 rounded-xl px-3 py-3 sm:px-4 ${focusRing} ${active
                  ? 'bg-mint-50 dark:bg-mint-950' : 'hover:bg-ink-50 dark:hover:bg-ink-800/60'}`}>
                <View className="flex-row items-center justify-between gap-1">
                  <Text className={`flex-1 ${metricLabel}`}>{label}</Text>
                  <DecorativeIcon name={active ? 'chevron-up' : 'chevron-down'} size={13} color="#598174" />
                </View>
                <Text className={metricValue}>{display(value, current)}</Text>
                {canCompare ? <Text className={metricLabel}>{comparisonChange(current[value], previous[value], currency)}</Text> : null}
              </Pressable>
            );
          })}
          {wide ? (
            <View className="min-w-0 flex-1 justify-center gap-1 px-3 py-3 sm:px-4">
              <Text className={metricLabel}>Savings rate</Text>
              <Text className={metricValue}>{savings ?? '—'}</Text>
              <Text className={metricLabel}>{savings ? 'of net income' : rateCaption}</Text>
            </View>
          ) : null}
        </View>
      </View>
      {selected ? (
        <View className="border-t border-ink-100 dark:border-ink-800">
          <View className="flex-row flex-wrap items-baseline justify-between gap-2 px-4 py-3 sm:px-5">
            <Text accessibilityRole="header" aria-level={2} className="text-sm font-semibold text-ink-900 dark:text-ink-50">{selectedLabel} entries</Text>
            <Text className={metricLabel}>{evidence.length.toLocaleString()} posted · {reportRangeLabel(currentRange)}</Text>
          </View>
          {evidence.length ? <SpendingTransactions key={selected} transactions={evidence} showContext currency={currency} />
            : <Text className="px-4 pb-4 text-sm text-ink-600 dark:text-ink-300">No posted entries contribute to this amount.</Text>}
        </View>
      ) : null}
      {canCompare ? (
        <View className="border-t border-ink-100 px-4 py-2 dark:border-ink-800 sm:px-5">
          <Pressable accessibilityRole="button" accessibilityState={{ expanded: showComparison }} aria-expanded={showComparison}
            accessibilityLabel={`Compare periods, ${reportRangeLabel(previousRange)}`} onPress={() => setComparison((open) => !open)}
            className={`min-h-11 flex-row flex-wrap items-center justify-between gap-x-4 rounded-lg px-1 ${focusRing}`}>
            <Text className="text-sm font-semibold text-mint-800 dark:text-mint-300">{showComparison ? 'Hide period comparison' : 'Compare periods'}</Text>
            <Text className={metricLabel}>{comparisonChange(current.netCents, previous.netCents, currency)} vs {reportRangeLabel(previousRange)}</Text>
          </Pressable>
          {showComparison ? (
            <View className={`gap-3 py-2 ${singleColumn ? '' : 'flex-row'}`}>
              {([{ label: 'Current period', range: currentRange, summary: current },
                { label: 'Previous period', range: previousRange, summary: previous }]).map(({ label, range, summary }) => (
                <View key={label} className={`min-w-0 ${singleColumn ? '' : 'flex-1'} gap-2 rounded-xl bg-ink-50 p-3 dark:bg-ink-950`}>
                  <Text accessibilityRole="header" aria-level={2} className="text-sm font-semibold text-ink-900 dark:text-ink-50">{label}</Text>
                  <Text className={metricLabel}>{reportRangeLabel(range)} · {summary.countedTransactions.toLocaleString()} posted</Text>
                  {REPORT_METRICS.map(({ value, label: name }) => (
                    <View key={value} className="flex-row flex-wrap justify-between gap-x-3 gap-y-0.5">
                      <Text className={metricLabel}>{name}</Text>
                      <Text className="text-sm font-semibold tabular-nums text-ink-900 dark:text-ink-50">{display(value, summary)}</Text>
                    </View>
                  ))}
                </View>
              ))}
            </View>
          ) : null}
        </View>
      ) : status ? (
        <View className="flex-row flex-wrap items-center justify-between gap-x-4 border-t border-ink-100 px-4 py-2 dark:border-ink-800 sm:px-5">
          <Text accessibilityLiveRegion="polite" className="text-sm text-ink-600 dark:text-ink-300">{status}</Text>
          {comparisonStatus === 'failed' ? <Button label="Retry comparison" variant="ghost" onPress={retryComparison} /> : null}
        </View>
      ) : null}
    </Card>
  );
}
