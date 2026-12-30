import { useId, useMemo, useState, type ReactNode } from 'react';
import { Pressable, Text, useWindowDimensions, View } from 'react-native';
import { comparePeriods, formatMoney, type DateRange, type PeriodSummary, type ReportActivity } from '@mintea/core';

import { useTheme } from '../../lib/theme';
import { Button, Card, DecorativeIcon } from '../ui';
import { LeafContours } from '../overview/MonthlyCards';
import { SpendingTransactions } from '../SpendingTransactions';
import { reportRangeLabel } from './ReportControls';
import { REPORT_METRICS, reportMetricEntries, type ReportMetric } from './reportMetrics';
import { SavingsRateDetails } from './SavingsRateDetails';
import { displayableSavingsRate, formatSavingsRate, savingsRateNeedsContext } from './savingsRatePresentation';
import { spendingDisplay } from './spendingDisplay';

export type ReportComparisonStatus = 'loading' | 'ready' | 'partial' | 'offline' | 'failed' | 'none';

const percentage = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 2 });
const focusRing = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-500 web:motion-safe:transition-colors';
const metricLabel = 'text-xs font-medium text-ink-600 dark:text-ink-300';
const valueType = 'min-w-0 font-semibold tabular-nums tracking-tight web:[overflow-wrap:anywhere]';
const metricValue = `${valueType} text-xl text-ink-900 dark:text-ink-50`;

function amount(cents: number, currency: string) {
  return Number.isSafeInteger(cents) ? formatMoney(cents, { currency }) : 'Unavailable';
}

function spendingAmount(cents: number, currency: string) {
  const spending = spendingDisplay(cents, currency);
  return spending.credit ? `${spending.amount} credit` : amount(cents, currency);
}

function metricAmount(metric: ReportMetric, summary: PeriodSummary, currency: string) {
  return metric === 'spendingCents' ? spendingAmount(summary[metric], currency) : amount(summary[metric], currency);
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

export function ReportSummary({ current, activity, previous, currentRange, previousRange, currency, comparisonStatus, retryComparison, savingsInReview = false, incomeReview, spendingExplanation, webTextScale = 1 }: {
  current: PeriodSummary;
  activity: ReportActivity;
  previous: PeriodSummary | null;
  currentRange: DateRange;
  previousRange: DateRange | null;
  currency: string;
  comparisonStatus: ReportComparisonStatus;
  retryComparison: () => void;
  savingsInReview?: boolean;
  incomeReview?: ReactNode;
  spendingExplanation?: ReactNode;
  webTextScale?: number;
}) {
  const [width, setWidth] = useState(0);
  const { fontScale } = useWindowDimensions();
  const { colors } = useTheme();
  const [selected, select] = useState<ReportMetric | null>(null);
  const [showComparison, setComparison] = useState(false);
  const evidenceId = useId();
  const comparisonId = useId();
  const readableWidth = width / Math.max(1, fontScale, webTextScale);
  const wide = readableWidth >= 760;
  // Web text zoom also scales the padding on each of the two metric tiles.
  const singleColumn = readableWidth < (webTextScale > 1 ? 300 : 272);
  const evidence = useMemo(() => selected ? reportMetricEntries(activity, selected) : [], [activity, selected]);
  const canCompare = comparisonStatus === 'ready' && previous && previousRange;
  const comparedPeriods = canCompare ? [
    { label: 'Current period', range: currentRange, summary: current },
    { label: 'Previous period', range: previousRange, summary: previous },
  ] : [];
  const status = comparisonStatusText[comparisonStatus];
  const rate = displayableSavingsRate(current);
  const savings = rate === null ? null : formatSavingsRate(rate);
  const expenseCredit = rate !== null && rate > 1 && current.spendingCents < 0;
  const rateCaption = savings ? `Savings rate ${savings}${expenseCredit ? ' including net expense credits' : ''}`
    : Number.isSafeInteger(current.incomeCents) && current.incomeCents <= 0 && Number.isSafeInteger(current.netCents)
      ? 'Savings rate requires positive net income' : 'Exact savings rate unavailable';
  const explainRate = !savingsInReview && savingsRateNeedsContext(current);
  const showRate = !savingsInReview && !explainRate;
  const netAvailable = Number.isSafeInteger(current.netCents);
  const netMeaning = !netAvailable ? 'Exact amount unavailable'
    : current.netCents < 0 ? 'Net outflow' : current.netCents > 0 ? 'Net inflow' : 'Inflow and outflow balance';
  const netTone = !netAvailable || current.netCents === 0 ? 'bg-ink-800 active:bg-ink-700'
    : current.netCents < 0 ? 'bg-[#592F27] active:bg-[#683C32]' : 'bg-mint-800 active:bg-mint-700';
  const netValue = metricAmount('netCents', current, currency);
  const entryCount = `${current.countedTransactions.toLocaleString()} posted ${current.countedTransactions === 1 ? 'entry' : 'entries'}`;
  const selectedLabel = REPORT_METRICS.find(({ value }) => value === selected)?.label;
  const toggle = (metric: ReportMetric) => select((currentMetric) => currentMetric === metric ? null : metric);

  return (
    <Card className="overflow-hidden">
      <View className={wide ? 'flex-row' : ''} onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}>
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: selected === 'netCents' }}
          aria-expanded={selected === 'netCents'} aria-controls={selected === 'netCents' ? evidenceId : undefined}
          accessibilityLabel={`Net cash flow ${netValue}, ${netMeaning}${wide || !showRate ? '' : `, ${rateCaption}`}, view ${entryCount}`}
          onPress={() => toggle('netCents')}
          className={`min-w-0 justify-center gap-2 overflow-hidden px-4 py-4 sm:px-6 sm:py-5 ${netTone} ${focusRing} ${wide ? 'w-[36%]' : ''}`}>
          {netAvailable && current.netCents > 0 ? <LeafContours /> : null}
          <View className="flex-row flex-wrap items-center justify-between gap-x-2 gap-y-1">
            <Text className="min-w-0 shrink text-sm font-semibold text-white">Net cash flow</Text>
            <View className="max-w-full flex-row items-center gap-1.5">
              <Text className="min-w-0 shrink text-xs font-medium text-white/80">{entryCount}</Text>
              <DecorativeIcon name={selected === 'netCents' ? 'chevron-up' : 'chevron-down'} size={16} color="#FFFFFF" />
            </View>
          </View>
          <Text className="min-w-0 text-[34px] font-semibold tabular-nums tracking-[-1.25px] text-white web:[overflow-wrap:anywhere] sm:text-[40px]">
            {netValue}
          </Text>
          <View className="flex-row flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <Text className="text-xs font-medium text-white/90">{netMeaning}</Text>
            {!wide && showRate ? <Text className="text-xs font-medium tabular-nums text-white/90">{rateCaption}</Text> : null}
          </View>
        </Pressable>
        {/* In a vertical scroll view a flexing column can collapse to the
            first wrapped row on iOS. Only distribute space horizontally. */}
        <View className={`min-w-0 gap-1 p-2 sm:p-3 ${wide ? 'flex-1' : ''} ${singleColumn ? '' : 'flex-row items-stretch'}`}>
          {REPORT_METRICS.slice(1).map(({ value, label }) => {
            const active = selected === value;
            const displayedAmount = metricAmount(value, current, currency);
            const change = canCompare ? comparisonChange(current[value], previous[value], currency) : null;
            return (
              <Pressable key={value} accessibilityRole="button" accessibilityState={{ expanded: active }} aria-expanded={active}
                aria-controls={active ? evidenceId : undefined}
                accessibilityLabel={`${label} ${displayedAmount}${change ? `, ${change} compared with the previous period` : ''}, view posted entries`}
                onPress={() => toggle(value)}
                className={`min-h-12 min-w-0 ${singleColumn ? '' : 'flex-1'} justify-center gap-1 rounded-xl px-2.5 py-2.5 sm:px-4 sm:py-3 ${focusRing} ${active
                  ? 'bg-mint-50 dark:bg-mint-950' : 'bg-ink-50 hover:bg-ink-100 active:bg-ink-100 dark:bg-ink-800/50 dark:hover:bg-ink-800 dark:active:bg-ink-800'}`}>
                <View className="flex-row items-center justify-between gap-1">
                  <Text className={`flex-1 ${metricLabel}`}>{label}</Text>
                  <DecorativeIcon name={active ? 'chevron-up' : 'chevron-down'} size={13} color={colors.textMuted} />
                </View>
                <Text className={metricValue}>{displayedAmount}</Text>
                {change ? <Text className={metricLabel}>{change}</Text> : null}
              </Pressable>
            );
          })}
          {wide && showRate ? (
            <View className="min-w-0 flex-1 justify-center gap-1 px-3 py-3 sm:px-4">
              <Text className={metricLabel}>Savings rate</Text>
              <Text className={metricValue}>{savings ?? '—'}</Text>
              <Text className={metricLabel}>{expenseCredit ? 'Includes net expense credits' : savings ? 'of net income' : rateCaption}</Text>
            </View>
          ) : null}
        </View>
      </View>
      {explainRate ? <SavingsRateDetails period={current} range={currentRange} currency={currency} /> : null}
      {incomeReview}
      {selected ? (
        <View nativeID={evidenceId} className="border-t border-ink-100 dark:border-ink-800">
          <View className="flex-row flex-wrap items-baseline justify-between gap-2 px-4 py-3 sm:px-5">
            <Text accessibilityRole="header" aria-level={2} className="text-sm font-semibold text-ink-900 dark:text-ink-50">{selectedLabel} entries</Text>
            <Text className={metricLabel}>{evidence.length.toLocaleString()} posted · {reportRangeLabel(currentRange)}</Text>
          </View>
          {evidence.length ? <SpendingTransactions key={selected} transactions={evidence} showContext currency={currency} />
            : <Text className="px-4 pb-4 text-sm text-ink-600 dark:text-ink-300">No posted entries contribute to this amount.</Text>}
        </View>
      ) : null}
      {canCompare ? (
        <View className="border-t border-ink-100 px-4 py-1 dark:border-ink-800 sm:px-5">
          <Pressable accessibilityRole="button" accessibilityState={{ expanded: showComparison }} aria-expanded={showComparison}
            aria-controls={showComparison ? comparisonId : undefined}
            accessibilityLabel={`Compare periods, net cash flow ${comparisonChange(current.netCents, previous.netCents, currency)} compared with ${reportRangeLabel(previousRange)}`}
            onPress={() => setComparison((open) => !open)}
            className={`min-h-11 ios:min-h-[44px] android:min-h-[48px] flex-row items-center justify-between gap-2 rounded-lg px-1 py-2 ${focusRing}`}>
            <View className="min-w-0 flex-1 flex-row flex-wrap items-baseline gap-x-3 gap-y-0.5">
              <Text className="text-sm font-semibold text-mint-800 dark:text-mint-300">{showComparison ? 'Hide period comparison' : 'Compare periods'}</Text>
              <Text className={metricLabel}>{comparisonChange(current.netCents, previous.netCents, currency)} vs {reportRangeLabel(previousRange)}</Text>
            </View>
            <DecorativeIcon name={showComparison ? 'chevron-up' : 'chevron-down'} size={14} color={colors.textMuted} />
          </Pressable>
          {showComparison ? (
            <View nativeID={comparisonId} className="mb-3 mt-1 overflow-hidden rounded-xl border border-ink-100 dark:border-ink-800">
              <View className={`gap-3 bg-ink-50 px-3 py-2.5 dark:bg-ink-950 ${singleColumn ? '' : 'flex-row'}`}>
                {comparedPeriods.map(({ label, range, summary }) => (
                  <View key={label} className={`min-w-0 gap-0.5 ${singleColumn ? '' : 'flex-1'}`}>
                    <Text accessibilityRole="header" aria-level={2} className="text-sm font-semibold text-ink-900 dark:text-ink-50">{label}</Text>
                    <Text className={metricLabel}>{reportRangeLabel(range)} · {summary.countedTransactions.toLocaleString()} posted</Text>
                  </View>
                ))}
              </View>
              {REPORT_METRICS.map(({ value, label }) => (
                <View key={value} className="gap-1 border-t border-ink-100 px-3 py-2 dark:border-ink-800">
                  <Text className={metricLabel}>{label}</Text>
                  <View className={`gap-x-3 gap-y-0.5 ${singleColumn ? '' : 'flex-row'}`}>
                    {comparedPeriods.map(({ label: period, summary }, index) => {
                      const displayedAmount = metricAmount(value, summary, currency);
                      return (
                        <View key={period} className={singleColumn ? 'flex-row flex-wrap items-baseline justify-between gap-x-2' : 'min-w-0 flex-1'}>
                          {singleColumn ? <Text className={metricLabel}>{index === 0 ? 'Current' : 'Previous'}</Text> : null}
                          <Text accessibilityLabel={`${period}, ${label}, ${displayedAmount}`}
                            className={`${valueType} text-base ${index === 0 ? 'text-ink-900 dark:text-ink-50' : 'text-ink-600 dark:text-ink-300'}`}>
                            {displayedAmount}
                          </Text>
                        </View>
                      );
                    })}
                  </View>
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
      {canCompare ? spendingExplanation : null}
    </Card>
  );
}
