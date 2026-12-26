import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import {
  PLAN_CURRENCY,
  formatMoney,
  formatMonthLabel,
  planningMonth,
  type compareDebtPayoffs,
  type DebtPayoffStrategy,
  type DebtStrategyEstimate,
  type MinimumDebtPayoff,
  type PortfolioPayment,
} from '@mintea/core';

import { Button, Card, Money } from '../ui';
import { LeafContours } from '../overview/MonthlyCards';
import { compareCompletedPayoffs } from './debtComparison';
import { PlanFigure } from './fields';

type Estimate = NonNullable<ReturnType<typeof compareDebtPayoffs>>;

const PAGE_SIZE = 6;
const STRATEGIES = {
  avalanche: { name: 'Avalanche', detail: 'Highest APR first' },
  snowball: { name: 'Snowball', detail: 'Smallest remaining balance first' },
};

function ScheduleMonth({
  row, date, names,
}: {
  row: PortfolioPayment;
  date: string;
  names: ReadonlyMap<string, string>;
}) {
  const [expanded, setExpanded] = useState(false);
  return (
    <View className="border-t border-ink-200 dark:border-ink-800">
      <Pressable
        accessibilityRole="button"
        aria-expanded={expanded}
        accessibilityState={{ expanded }}
        accessibilityLabel={`${date}, estimated payment ${formatMoney(row.paymentCents)}`}
        accessibilityHint="Shows the payment and balance for each debt."
        onPress={() => setExpanded(!expanded)}
        className="min-h-12 gap-1 rounded-lg px-1 py-2.5 hover:bg-ink-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500 dark:hover:bg-ink-800"
      >
        <View className="flex-row flex-wrap items-center justify-between gap-x-3 gap-y-0.5">
          <View className="flex-row items-center gap-2">
            <Text aria-hidden className="text-xs font-semibold text-mint-700 dark:text-mint-400">{expanded ? '−' : '+'}</Text>
            <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">{date}</Text>
          </View>
          <Money cents={row.paymentCents} currency={PLAN_CURRENCY} size="sm" />
        </View>
        <Text className="text-xs leading-5 text-ink-600 dark:text-ink-300">Interest {formatMoney(row.interestCents)} · Balance {formatMoney(row.balanceCents)}</Text>
      </Pressable>
      {expanded ? (
        <View className="mb-2.5 gap-2.5 rounded-xl bg-ink-50 px-3 py-2.5 dark:bg-ink-950">
          {row.debts.map((debt) => (
            <View key={debt.id}>
              <View className="flex-row flex-wrap justify-between gap-x-3">
                <Text className="text-sm font-medium text-ink-900 dark:text-ink-50">{names.get(debt.id)}</Text>
                <Money cents={debt.paymentCents} currency={PLAN_CURRENCY} size="sm" />
              </View>
              <Text className="text-xs leading-5 text-ink-600 dark:text-ink-300">Interest {formatMoney(debt.interestCents)} · Balance {formatMoney(debt.balanceCents)}</Text>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

function resultStatus(estimate: DebtStrategyEstimate): { title: string; detail: string } {
  switch (estimate.status) {
    case 'under-minimum':
      return { title: 'Below the combined minimums', detail: `The first month needs at least ${formatMoney(estimate.minimumDueCents)}.` };
    case 'no-payment':
      return { title: 'No payoff at zero payment', detail: 'Enter a positive monthly payment to reduce your balances.' };
    case 'interest-only':
      return { title: 'Interest-only payment', detail: 'The payment covers the interest and the balances stay the same.' };
    case 'beyond-horizon':
      return { title: 'No payoff within 50 years', detail: 'Balances remain at the end of the estimate.' };
    case 'out-of-range':
      return { title: 'Estimate exceeds the calculation limit', detail: 'The schedule ends once the projected amounts exceed the supported range.' };
    case 'paid':
      return { title: 'Paid off', detail: '' };
  }
}

function StrategySummary({ strategy, estimate, today, minimumOnly }: {
  strategy: DebtPayoffStrategy;
  estimate: DebtStrategyEstimate;
  today: string;
  minimumOnly: MinimumDebtPayoff | null;
}) {
  const definition = STRATEGIES[strategy];
  const status = resultStatus(estimate);
  const months = estimate.payments.length;
  const paid = estimate.status === 'paid';
  const monthsSaved = paid && minimumOnly?.status === 'paid' ? minimumOnly.months - months : null;
  const interestSaved = paid && minimumOnly?.status === 'paid' ? minimumOnly.interestCents - estimate.interestCents : null;
  return (
    <View className="min-w-0 flex-1 gap-2 rounded-xl border border-ink-200 p-3 dark:border-ink-800">
      <View className="gap-1">
        <Text accessibilityRole="header" aria-level={3} className="text-sm font-semibold text-ink-900 dark:text-ink-50">{definition.name}</Text>
        <Text className="text-xs leading-5 text-ink-600 dark:text-ink-300">{definition.detail}</Text>
      </View>
      {paid ? (
        <>
          <View>
            <Text className="text-base font-semibold leading-5 text-ink-900 dark:text-ink-50">{formatMonthLabel(planningMonth(today, months))}</Text>
            <Text className="text-xs leading-5 text-ink-600 dark:text-ink-300">{months} {months === 1 ? 'month' : 'months'} to payoff</Text>
          </View>
          <View className="gap-1">
            <Text className="text-xs leading-5 text-ink-600 dark:text-ink-300 web:[overflow-wrap:anywhere]"><Text className="font-semibold text-ink-900 dark:text-ink-50">{formatMoney(estimate.interestCents)}</Text> interest</Text>
            <Text className="text-xs leading-5 text-ink-600 dark:text-ink-300 web:[overflow-wrap:anywhere]"><Text className="font-semibold text-ink-900 dark:text-ink-50">{formatMoney(estimate.paidCents)}</Text> total paid</Text>
          </View>
          {monthsSaved !== null && interestSaved !== null ? (
            <View className="gap-0.5 border-t border-ink-200 pt-2 dark:border-ink-800">
              <Text className="text-xs leading-5 text-ink-600 dark:text-ink-300">Compared with minimums</Text>
              <Text className="text-xs font-semibold leading-5 text-mint-800 dark:text-mint-200 web:[overflow-wrap:anywhere]">
                {monthsSaved ? `${monthsSaved} ${monthsSaved === 1 ? 'month' : 'months'} sooner` : 'Same payoff month'}
                {' · '}{interestSaved ? `${formatMoney(interestSaved)} less interest` : 'Same interest'}
              </Text>
            </View>
          ) : null}
        </>
      ) : (
        <View className="gap-1">
          <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">{status.title}</Text>
          <Text className="text-xs leading-5 text-ink-600 dark:text-ink-300">{status.detail}</Text>
        </View>
      )}
    </View>
  );
}

function StrategySchedule({
  strategy, estimate, today, names, onForecast,
}: {
  strategy: DebtPayoffStrategy;
  estimate: DebtStrategyEstimate;
  today: string;
  names: ReadonlyMap<string, string>;
  onForecast?: (() => void) | undefined;
}) {
  const [limit, setLimit] = useState(0);
  const months = estimate.payments.length;
  const stalledNames = estimate.firstMonthWithoutPrincipal.map((id) => names.get(id)).join(', ');
  const stalled = Boolean(stalledNames) && estimate.status !== 'interest-only';
  if (!onForecast && !months && !stalled) return null;

  return (
    <View className="gap-2 border-t border-ink-100 pt-2 dark:border-ink-800">
      {stalled ? (
        <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">With {strategy}, the balance stays flat or grows in month one for {stalledNames}.</Text>
      ) : null}
      {onForecast || months > 0 ? (
        <View className="flex-row flex-wrap items-center gap-2">
          {onForecast ? <Button label={`Preview ${strategy} in Cash flow`} onPress={onForecast} /> : null}
          {months ? (
            <Pressable accessibilityRole="button" aria-expanded={limit > 0} accessibilityState={{ expanded: limit > 0 }}
              onPress={() => setLimit(limit ? 0 : PAGE_SIZE)}
              className="min-h-11 justify-center rounded-lg px-2 hover:bg-ink-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-600 dark:hover:bg-ink-800 dark:focus-visible:ring-mint-300">
              <Text className="text-sm font-semibold text-mint-800 dark:text-mint-200">{limit ? `Hide ${strategy} schedule` : `View ${strategy} schedule`}</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
      {limit ? (
        <View>
          {estimate.payments.slice(0, limit).map((row) => (
            <ScheduleMonth key={row.month} row={row} date={formatMonthLabel(planningMonth(today, row.month))} names={names} />
          ))}
          {limit < months ? (
            <Button label="Show more months" variant="ghost" className="self-start" onPress={() => setLimit(limit + PAGE_SIZE)} />
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

export function DebtPortfolioResults({
  estimate, minimumOnly, today, names, onAvalanche, onSnowball, previewHelp,
}: {
  estimate: Estimate;
  minimumOnly: MinimumDebtPayoff | null;
  today: string;
  names: ReadonlyMap<string, string>;
  onAvalanche?: (() => void) | undefined;
  onSnowball?: (() => void) | undefined;
  previewHelp?: string | undefined;
}) {
  const { avalanche, snowball } = estimate;
  const comparison = compareCompletedPayoffs(avalanche, snowball);
  const minimumDetail = minimumOnly?.status === 'paid'
    ? `${minimumOnly.months} ${minimumOnly.months === 1 ? 'month' : 'months'} to payoff · ${formatMoney(minimumOnly.interestCents)} estimated interest`
    : minimumOnly?.status === 'under-interest' ? 'At least one balance stays flat or grows.'
      : minimumOnly?.status === 'beyond-horizon' ? 'Balances remain after 50 years.'
        : 'The minimum-only estimate exceeds the calculation limit.';

  return (
    <Card className="overflow-hidden">
      <View className="gap-1 overflow-hidden bg-[#0A4937] p-4 sm:px-5">
        <LeafContours />
        <Text accessibilityRole="header" aria-level={2} className="text-xl font-semibold tracking-tight text-white">Estimated payoff comparison</Text>
        {comparison ? (
          <>
            <Text className="text-sm font-semibold leading-5 text-mint-100">{comparison.interest
              ? `${comparison.interest.strategy} costs ${formatMoney(comparison.interest.difference)} less in estimated interest.`
              : 'Both strategies have the same estimated interest.'}</Text>
            <Text className="text-sm leading-5 text-mint-100">{comparison.time
              ? `${comparison.time.strategy} pays off ${comparison.time.difference} ${comparison.time.difference === 1 ? 'month' : 'months'} sooner.`
              : 'Both strategies finish in the same month.'}</Text>
          </>
        ) : null}
      </View>
      <View className="gap-3 p-4 sm:p-5">
        <View className="flex-row flex-wrap gap-2">
          <PlanFigure label="Starting balance" cents={estimate.initialBalanceCents} />
          <PlanFigure label="Monthly payment budget" cents={estimate.monthlyPaymentCents} />
        </View>
        <View className="flex-row gap-2">
          <StrategySummary strategy="avalanche" estimate={avalanche} today={today} minimumOnly={minimumOnly} />
          <StrategySummary strategy="snowball" estimate={snowball} today={today} minimumOnly={minimumOnly} />
        </View>
        {minimumOnly ? (
          <View className="gap-0.5 rounded-xl bg-ink-50 px-3 py-2 dark:bg-ink-950">
            <Text accessibilityRole="header" aria-level={3} className="text-sm font-semibold text-ink-900 dark:text-ink-50">Minimum payments only</Text>
            <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">{minimumDetail} Each minimum ends when its debt is paid.</Text>
          </View>
        ) : null}
        {previewHelp ? <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">{previewHelp}</Text> : null}
        <StrategySchedule strategy="avalanche" estimate={avalanche} today={today} names={names} onForecast={onAvalanche} />
        <StrategySchedule strategy="snowball" estimate={snowball} today={today} names={names} onForecast={onSnowball} />
      </View>
    </Card>
  );
}
