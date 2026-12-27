import { useId, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { formatFullDate, formatMoney, type DateRange, type PeriodSummary } from '@mintea/core';

import { displayableSavingsRate, formatSavingsRate } from './savingsRatePresentation';

export function SavingsRateDetails({ period, range, currency }: {
  period: PeriodSummary;
  range?: DateRange;
  currency: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const panelId = useId();
  const rate = displayableSavingsRate(period);
  if (rate === null) return null;

  const detail = 'text-sm leading-5 text-ink-700 dark:text-ink-200';
  const action = expanded ? 'Hide savings rate' : 'Show savings rate';
  const dates = range && (range.start === range.end ? formatFullDate(range.end)
    : `${formatFullDate(range.start)} through ${formatFullDate(range.end)}`);
  return (
    <View className="gap-1 border-t border-ink-100 px-4 pt-3 dark:border-ink-800 sm:px-6">
      <Text className={detail}>Net outflow exceeded the net income recorded in this period.</Text>
      <Pressable accessibilityRole="button" accessibilityLabel={action} accessibilityState={{ expanded }} aria-expanded={expanded}
        aria-controls={expanded ? panelId : undefined} onPress={() => setExpanded((open) => !open)}
        className="min-h-11 justify-center self-start rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500">
        <Text className="text-sm font-semibold text-mint-800 dark:text-mint-200">{action}</Text>
      </Pressable>
      {expanded ? (
        <View nativeID={panelId} className="mb-3 gap-1 rounded-lg border border-ink-100 px-3 py-2.5 dark:border-ink-800">
          <Text className="text-base font-semibold tabular-nums text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">
            {`Savings rate ${formatSavingsRate(rate)}`}
          </Text>
          <Text className={detail}>{`${formatMoney(period.netCents, { currency })} net cash flow divided by ${formatMoney(period.incomeCents, { currency })} net income.`}</Text>
          {dates ? <Text className="text-xs leading-5 text-ink-600 dark:text-ink-300">{dates} · {currency}</Text> : null}
        </View>
      ) : null}
    </View>
  );
}
