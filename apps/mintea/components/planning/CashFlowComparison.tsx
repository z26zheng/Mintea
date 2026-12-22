import { useState, type ReactNode } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import {
  cashFlowCostMonth, compareCashFlowScenarios, formatMoney, formatMonthLabel, type CashFlowBaseline,
  type CashFlowLine, type SavedCashFlowScenario,
} from '@mintea/core';

import { Button, Card, Money } from '../ui';
import { PlanHeading } from './fields';

const DETAIL = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const SERIES = [
  { bar: 'bg-ink-400 dark:bg-ink-500', tint: 'bg-ink-50 dark:bg-ink-800', dot: 'Baseline' },
  { bar: 'bg-mint-700 dark:bg-mint-400', tint: 'bg-mint-50 dark:bg-mint-950', dot: 'Scenario A' },
  { bar: 'bg-[#6458A6] dark:bg-[#ACA2F0]', tint: 'bg-[#F4F1FF] dark:bg-[#271F44]', dot: 'Scenario B' },
];

export function ScenarioChoices({ label, scenarios, selection, onChange, emptyLabel }: {
  label: string;
  scenarios: readonly SavedCashFlowScenario[];
  selection: string | null;
  onChange: (id: string | null) => void;
  emptyLabel?: string;
}) {
  const choices = scenarios.map(({ id, name }) => ({ id: id as string | null, name }));
  if (emptyLabel) choices.unshift({ id: null, name: emptyLabel });
  return (
    <View className="gap-1.5">
      <Text className="text-sm font-medium text-ink-700 dark:text-ink-200">{label}</Text>
      <View accessibilityRole="radiogroup" accessibilityLabel={label} className="flex-row flex-wrap gap-2">
        {choices.map(({ id, name }) => {
          const selected = selection === id;
          return (
            <Pressable key={id ?? 'none'} accessibilityRole="radio" aria-checked={selected} accessibilityState={{ checked: selected }}
              onPress={() => onChange(id)} className={`min-h-12 max-w-full justify-center rounded-xl border px-3 py-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500 ${selected
                ? 'border-mint-300 bg-mint-100 dark:border-mint-700 dark:bg-mint-950'
                : 'border-ink-200 bg-white active:bg-ink-100 dark:border-ink-700 dark:bg-ink-900 dark:active:bg-ink-800'}`}>
              <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">{name}</Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

function ResultTile({ name, amount, difference, deficits, detail, index }: {
  name: string; amount: number; difference?: number; deficits?: number; detail?: string; index: number;
}) {
  const deficitLabel = deficits === 0 ? 'No deficit months' : `${deficits} deficit ${deficits === 1 ? 'month' : 'months'}`;
  return (
    <View className={`min-w-[146px] flex-1 gap-1.5 rounded-2xl p-3.5 ${SERIES[index]!.tint}`}>
      <View className="flex-row items-center gap-2">
        <View aria-hidden className={`h-2.5 w-2.5 rounded-full ${SERIES[index]!.bar}`} />
        <Text className="min-w-0 flex-1 text-sm font-semibold text-ink-900 dark:text-ink-50">{name}</Text>
      </View>
      <Money cents={amount} size="lg" colorize="both" />
      {difference === undefined ? <Text className={DETAIL}>No changes applied</Text> : (
        <Text className={DETAIL}>{formatMoney(difference, { signDisplay: 'exceptZero' })} vs baseline · {deficitLabel}</Text>
      )}
      {detail ? <Text className={DETAIL}>{detail}</Text> : null}
    </View>
  );
}

function FlowBreakdown({ name, line }: { name: string; line: CashFlowLine }) {
  return (
    <View className="min-w-[168px] flex-1 gap-1.5 rounded-xl border border-ink-200 p-3 dark:border-ink-700">
      <Text accessibilityRole="header" aria-level={3} className="text-sm font-semibold text-ink-900 dark:text-ink-50">{name}</Text>
      {([
        ['Income', line.incomeCents], ['Spending', -line.spendingCents],
        ...(line.oneTimeCostCents ? [['One-time cost', -line.oneTimeCostCents] as const] : []),
        ['Net cash flow', line.netCents],
      ] as const).map(([label, cents]) => (
        <View key={label} className="flex-row flex-wrap items-baseline justify-between gap-x-2">
          <Text className={DETAIL}>{label}</Text>
          <Money cents={cents === 0 ? 0 : cents} size="sm" colorize={label === 'Net cash flow' ? 'both' : undefined} />
        </View>
      ))}
    </View>
  );
}

export function CashFlowComparison({ today, primary, alternative, baseline, recentDates, useRecent, setUseRecent, recentIncomeReview }: {
  today: string;
  primary: SavedCashFlowScenario;
  alternative: SavedCashFlowScenario | null;
  baseline: CashFlowBaseline;
  recentDates: string | null;
  useRecent: boolean;
  setUseRecent: (value: boolean) => void;
  recentIncomeReview?: ReactNode;
}) {
  const [chosenMonth, setChosenMonth] = useState<string | null>(null);
  const comparison = compareCashFlowScenarios(today, baseline, primary.assumptions, alternative?.assumptions ?? null);
  if (!comparison) return <Card className="p-4"><Text className={DETAIL}>These assumptions could not produce a comparison.</Text></Card>;
  const { points, baselineTotalCents, primaryTotalCents, primaryDifferenceCents, primaryDeficitMonths,
    alternativeTotalCents, alternativeDifferenceCents, alternativeDeficitMonths, differenceBetweenCents } = comparison;
  const month = points.find(({ date }) => date === chosenMonth) ?? points[0]!;
  const magnitude = Math.max(1, ...points.flatMap(({ baseline, primary, alternative }) =>
    [baseline.netCents, primary.netCents, alternative?.netCents ?? 0].map(Math.abs)));
  const range = points.length === 1 ? formatMonthLabel(points[0]!.date)
    : `${formatMonthLabel(points[0]!.date)} – ${formatMonthLabel(points.at(-1)!.date)}`;
  const baselineLabel = useRecent ? 'Recent average' : `${primary.name} baseline`;
  function costNote(scenario: SavedCashFlowScenario) {
    const date = cashFlowCostMonth(today, scenario.assumptions);
    if (!date) return undefined;
    const label = formatMonthLabel(date);
    return points.some((point) => point.date === date) ? `One-time cost in ${label}` : `${label} cost is outside these dates`;
  }

  return (
    <Card className="min-w-0 gap-4 rounded-[22px] p-4 sm:p-5">
      <View className="flex-row flex-wrap items-start justify-between gap-2">
        <View className="min-w-[160px] flex-1">
          <PlanHeading title="Compare net cash flow" detail={`${range} · ${points.length} ${points.length === 1 ? 'month' : 'months'} · USD`} />
          {alternative && primary.assumptions.months !== alternative.assumptions.months ? (
            <Text className={DETAIL}>Comparison ends with the shorter saved projection.</Text>
          ) : null}
        </View>
        {recentDates ? (
          <Button label={useRecent ? 'Use Scenario A baseline' : 'Use recent average'} variant="secondary" onPress={() => setUseRecent(!useRecent)} />
        ) : null}
      </View>
      {useRecent ? recentIncomeReview : null}
      <View className="flex-row flex-wrap gap-2">
        <ResultTile name={baselineLabel} amount={baselineTotalCents} detail={useRecent ? recentDates ?? undefined : undefined} index={0} />
        <ResultTile name={primary.name} amount={primaryTotalCents} difference={primaryDifferenceCents} deficits={primaryDeficitMonths} detail={costNote(primary)} index={1} />
        {alternative && alternativeTotalCents !== null ? (
          <ResultTile name={alternative.name} amount={alternativeTotalCents} difference={alternativeDifferenceCents ?? 0}
            deficits={alternativeDeficitMonths ?? 0} detail={costNote(alternative)} index={2} />
        ) : null}
      </View>
      {alternative && differenceBetweenCents !== null ? (
        <Text className="text-sm font-semibold text-ink-800 dark:text-ink-100">
          {differenceBetweenCents === 0 ? 'Both scenarios have the same total net cash flow.' :
            `${alternative.name} has ${formatMoney(Math.abs(differenceBetweenCents))} ${differenceBetweenCents > 0 ? 'more' : 'less'} net cash flow than ${primary.name}.`}
        </Text>
      ) : null}
      <View className="gap-2">
        <Text accessibilityRole="header" aria-level={3} className="text-sm font-semibold text-ink-900 dark:text-ink-50">Explore a month</Text>
        <View className="flex-row flex-wrap gap-x-3 gap-y-1">
          {(alternative ? SERIES : SERIES.slice(0, 2)).map(({ dot, bar }) => (
            <View key={dot} className="flex-row items-center gap-1.5">
              <View aria-hidden className={`h-2 w-2 rounded-full ${bar}`} /><Text className={DETAIL}>{dot}</Text>
            </View>
          ))}
        </View>
        <ScrollView horizontal showsHorizontalScrollIndicator keyboardShouldPersistTaps="handled" contentContainerClassName="min-w-full gap-1.5 pb-2">
          {points.map((point) => {
            const selected = month.date === point.date;
            const values = [point.baseline.netCents, point.primary.netCents, ...(point.alternative ? [point.alternative.netCents] : [])];
            const label = `${formatMonthLabel(point.date)}, baseline ${formatMoney(values[0]!)}, ${primary.name} ${formatMoney(values[1]!)}${alternative && values[2] !== undefined
              ? `, ${alternative.name} ${formatMoney(values[2])}` : ''}`;
            return (
              <Pressable key={point.date} accessibilityRole="button" accessibilityLabel={label} aria-pressed={selected} accessibilityState={{ selected }}
                onPress={() => setChosenMonth(point.date)} className={`min-w-[60px] flex-1 gap-1 rounded-xl border px-2 py-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500 ${selected
                  ? 'border-mint-300 bg-mint-50 dark:border-mint-700 dark:bg-mint-950' : 'border-transparent active:bg-ink-100 dark:active:bg-ink-800'}`}>
                <View aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants" className="relative h-20 flex-row justify-center gap-1">
                  <View className="absolute inset-x-0 top-1/2 h-px bg-ink-300 dark:bg-ink-600" />
                  {values.map((value, index) => (
                    <View key={index} className="h-full w-2.5">
                      {value ? <View className={`absolute inset-x-0 rounded-sm ${SERIES[index]!.bar}`}
                        style={{ [value > 0 ? 'bottom' : 'top']: '50%', height: 40 * Math.abs(value) / magnitude }} /> : null}
                    </View>
                  ))}
                </View>
                <Text className="text-center text-xs font-medium text-ink-700 dark:text-ink-200">{formatMonthLabel(point.date).split(' ')[0]}</Text>
              </Pressable>
            );
          })}
        </ScrollView>
      </View>
      <View className="gap-2" accessibilityLiveRegion="polite">
        <Text accessibilityRole="header" aria-level={3} className="text-base font-semibold text-ink-900 dark:text-ink-50">{formatMonthLabel(month.date)} breakdown</Text>
        <View className="flex-row flex-wrap gap-2">
          <FlowBreakdown name={baselineLabel} line={month.baseline} />
          <FlowBreakdown name={primary.name} line={month.primary} />
          {month.alternative && alternative ? <FlowBreakdown name={alternative.name} line={month.alternative} /> : null}
        </View>
      </View>
    </Card>
  );
}
