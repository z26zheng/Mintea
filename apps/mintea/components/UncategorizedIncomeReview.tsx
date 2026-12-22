import { useId, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { formatFullDate, formatMoney, type DateRange, type PeriodSummary, type UncategorizedInflowEvidence } from '@mintea/core';

import { SpendingTransactions } from './SpendingTransactions';

export function UncategorizedIncomeReview({ evidence, currency, range, period, className = '' }: {
  evidence: UncategorizedInflowEvidence;
  currency: string;
  range: DateRange;
  period?: PeriodSummary;
  className?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const panelId = useId();
  const { amountCents, entries } = evidence;
  if (!entries.length) return null;

  const total = Number.isSafeInteger(amountCents) ? `${formatMoney(amountCents, { currency })} in uncategorized inflows` : 'Uncategorized inflows';
  const countedToward = period ? 'net income' : 'the recent income average';
  const formula = period && Number.isFinite(period.savingsRate) && Number.isSafeInteger(period.incomeCents) && period.incomeCents > 0
    ? ` The savings rate divides net cash flow by ${formatMoney(period.incomeCents, { currency })} in net income.` : '';
  const dates = range.start === range.end ? formatFullDate(range.end)
    : `${formatFullDate(range.start)} through ${formatFullDate(range.end)}`;
  const detail = 'text-sm leading-5 text-ink-700 dark:text-ink-200';
  const action = expanded ? 'Hide uncategorized inflows' : 'Review uncategorized inflows';

  return (
    <View className={`gap-1 ${className}`}>
      <Text className={detail}>{`${total} counted toward ${countedToward}.${formula}`}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel={action} accessibilityState={{ expanded }} aria-expanded={expanded}
        aria-controls={expanded ? panelId : undefined} onPress={() => setExpanded((open) => !open)}
        className="min-h-11 justify-center self-start rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500">
        <Text className="text-sm font-semibold text-mint-800 dark:text-mint-200">{action}</Text>
      </Pressable>
      {expanded ? (
        <View nativeID={panelId} className="overflow-hidden rounded-lg border border-ink-100 dark:border-ink-800">
          <Text className={`px-3 py-2 ${detail}`}>
            {entries.length.toLocaleString()} posted {entries.length === 1 ? 'entry' : 'entries'} · {dates} · {currency}
          </Text>
          <SpendingTransactions transactions={entries} currency={currency} showContext />
        </View>
      ) : null}
    </View>
  );
}
