import { useMemo, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { formatMoney, reportTrendPointRange, type DateRange, type reportActivityTrend } from '@mintea/core';

import { FinancialChart, type FinancialChartType } from '../FinancialChart';
import { SpendingTransactions } from '../SpendingTransactions';
import { Card, IconButton, SegmentedControl } from '../ui';
import { ReportChoice, reportRangeLabel } from './ReportControls';
import { REPORT_METRICS, reportMetricEntries, type ReportMetric } from './reportMetrics';
import { spendingDisplay } from './spendingDisplay';

type ReportTrend = ReturnType<typeof reportActivityTrend>;

export function ReportTrends({ trend, currency, range, stacked = false, webTextScale = 1 }: {
  trend: ReportTrend;
  currency: string;
  range: DateRange;
  stacked?: boolean;
  webTextScale?: number;
}) {
  const [metric, setMetric] = useState<ReportMetric>('netCents');
  const [chartType, setChartType] = useState<FinancialChartType>('bar');
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const metricLabel = REPORT_METRICS.find(({ value }) => value === metric)?.label ?? 'Net cash flow';
  const step = trend.granularity === 'daily' ? 'day' : 'month';
  const label = (date: string) => reportRangeLabel(reportTrendPointRange(date, trend.granularity, range));
  const series = useMemo(() => trend.points.map((point) => ({ date: point.date, valueCents: point[metric] })), [trend.points, metric]);
  const match = series.findIndex(({ date }) => date === selectedDate);
  const index = match >= 0 ? match : series.length - 1;
  const point = series[index];
  const bucket = point ? trend.activity.get(point.date) : undefined;
  const evidence = useMemo(() => reportMetricEntries(bucket, metric), [bucket, metric]);
  const supported = series.every(({ valueCents }) => Number.isSafeInteger(valueCents));
  const selectedValue = point && (metric === 'spendingCents' && point.valueCents < 0
    ? `${spendingDisplay(point.valueCents, currency).amount} net credit`
    : Number.isSafeInteger(point.valueCents) ? formatMoney(point.valueCents, { currency }) : 'Unavailable');
  const evidenceKey = point ? `${point.date}:${metric}` : null;
  const [openEvidence, setOpenEvidence] = useState<string | null>(null);
  const showingEntries = evidenceKey !== null && evidenceKey === openEvidence;
  function selectDate(date: string) {
    setSelectedDate(date);
    setOpenEvidence(null);
  }
  const period = point ? (
    <ReportChoice title="Trend detail period" options={series.map(({ date }) => ({ value: date, label: label(date) }))}
      value={point.date} onChange={selectDate} icon="calendar-outline" wrapLabel />
  ) : null;
  const stepButton = 'web:!h-[44px] web:!w-[44px]';

  return (
    <Card className="min-w-0 overflow-hidden">
      <View className={`gap-3 px-4 py-4 sm:px-5 ${stacked ? 'web:!px-[16px]' : ''}`}>
        <View className="flex-row flex-wrap items-center justify-between gap-2">
          <Text accessibilityRole="header" aria-level={2} className="text-lg font-semibold tracking-tight text-ink-900 dark:text-ink-50">Activity by {step}</Text>
          {series.length > 1 ? <SegmentedControl
            options={[{ value: 'bar', label: 'Bars' }, { value: 'line', label: 'Line' }]}
            value={chartType} onChange={setChartType} className="min-w-28" /> : null}
        </View>
        <SegmentedControl value={metric} columns={stacked ? 1 : undefined}
          onChange={(next) => { setMetric(next); setOpenEvidence(null); }} options={[...REPORT_METRICS]} className="w-full" />
        {series.length > 1 && supported ? (
          <Text className="text-xs text-ink-600 dark:text-ink-300">Select a point to inspect its posted entries.</Text>
        ) : null}
        {metric === 'spendingCents' && series.some(({ valueCents }) => valueCents < 0) ? (
          <Text className="text-xs leading-5 text-ink-600 dark:text-ink-300">Amounts below zero are net credits.</Text>
        ) : null}
      </View>
      {!supported ? (
        <Text className="px-4 pb-4 text-sm text-ink-600 dark:text-ink-300">
          Some {metricLabel.toLowerCase()} figures exceed the supported range. Choose a shorter period or narrower filters to see this trend.
        </Text>
      ) : point ? (
        <FinancialChart key={`${range.start}:${range.end}:${metric}`} series={series} currency={currency}
          chartType={series.length === 1 ? 'bar' : chartType} granularity={trend.granularity} webTextScale={webTextScale}
          label={`${metricLabel} by ${step}`} headlineLabel={label(point.date)} headlineCents={point.valueCents}
          pointControl={{ date: point.date, onSelect: selectDate, label: (value) => label(value.date) }}
          includeZero height={192} valuesHeadingLevel={3}
        />
      ) : null}
      {point ? (
        <View className="border-t border-ink-100 dark:border-ink-800">
          <View className={`gap-2 px-4 py-3 sm:px-5 ${stacked ? 'web:!px-[16px]' : ''}`}>
            {stacked ? period : null}
            <View className="flex-row flex-wrap items-center justify-between gap-2">
              <View className={`min-w-0 max-w-full flex-row items-center ${stacked ? 'gap-3' : 'gap-1'}`}>
                <IconButton name="chevron-back" label={`Previous ${step}`} disabled={index === 0}
                  onPress={() => { const earlier = series[index - 1]; if (earlier) selectDate(earlier.date); }} className={stepButton} />
                {stacked ? null : period}
                <IconButton name="chevron-forward" label={`Next ${step}`} disabled={index >= series.length - 1}
                  onPress={() => { const later = series[index + 1]; if (later) selectDate(later.date); }} className={stepButton} />
              </View>
              {!supported || metric === 'spendingCents' && point.valueCents < 0 ? (
                <Text className="text-sm font-semibold tabular-nums text-ink-800 dark:text-ink-100">{selectedValue}</Text>
              ) : null}
            </View>
            {evidence.length ? (
              <Pressable accessibilityRole="button" accessibilityState={{ expanded: showingEntries }} aria-expanded={showingEntries}
                onPress={() => setOpenEvidence(showingEntries ? null : evidenceKey)}
                className="min-h-11 ios:min-h-[44px] android:min-h-[48px] self-start justify-center rounded-lg px-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-600">
                <Text className="text-sm font-semibold text-mint-800 dark:text-mint-300">
                  {showingEntries ? 'Hide trend entries' : `View ${evidence.length.toLocaleString()} posted ${evidence.length === 1 ? 'entry' : 'entries'}`}
                </Text>
              </Pressable>
            ) : <Text className="text-sm text-ink-600 dark:text-ink-300">No posted entries contribute to this bucket.</Text>}
          </View>
          {showingEntries && evidence.length ? <SpendingTransactions key={evidenceKey} transactions={evidence} showContext currency={currency} /> : null}
        </View>
      ) : <Text className="px-4 pb-4 text-sm text-ink-600 dark:text-ink-300">No trend periods are available.</Text>}
    </Card>
  );
}
