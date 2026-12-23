import { useId, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { formatFullDate, formatMoney, type DateRange, type PeriodSummary, type UncategorizedInflowEvidence } from '@mintea/core';

import { SpendingTransactions } from './SpendingTransactions';

const percentage = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 2 });

// A return or transfer can be the only reason net income is positive. Keep
// the exact rate with the credits that make it calculable in that case.
export function savingsRateNeedsReview(period: PeriodSummary, evidence: UncategorizedInflowEvidence) {
  return evidence.entries.length > 0 && Number.isSafeInteger(evidence.amountCents) &&
    Number.isSafeInteger(period.netCents) && Number.isSafeInteger(period.incomeCents) &&
    period.incomeCents > 0 && evidence.amountCents >= period.incomeCents && Number.isFinite(period.savingsRate);
}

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
  const reviewRate = period && savingsRateNeedsReview(period, evidence) ? period.savingsRate : null;
  const formula = period && reviewRate === null && Number.isFinite(period.savingsRate) && Number.isSafeInteger(period.incomeCents) && period.incomeCents > 0
    ? ` The savings rate divides net cash flow by ${formatMoney(period.incomeCents, { currency })} in net income.` : '';
  const dates = range.start === range.end ? formatFullDate(range.end)
    : `${formatFullDate(range.start)} through ${formatFullDate(range.end)}`;
  const detail = 'text-sm leading-5 text-ink-700 dark:text-ink-200';
  const subject = reviewRate === null ? 'uncategorized inflows' : 'inflows and savings rate';
  const action = `${expanded ? 'Hide' : 'Review'} ${subject}`;

  return (
    <View className={`gap-1 ${className}`}>
      <Text className={detail}>{reviewRate === null ? `${total} counted toward ${countedToward}.${formula}`
        : `Your savings rate depends on ${total}. Check for refunds or transfers.`}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel={action} accessibilityState={{ expanded }} aria-expanded={expanded}
        aria-controls={expanded ? panelId : undefined} onPress={() => setExpanded((open) => !open)}
        className="min-h-11 justify-center self-start rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500">
        <Text className="text-sm font-semibold text-mint-800 dark:text-mint-200">{action}</Text>
      </Pressable>
      {expanded ? (
        <View nativeID={panelId} className="overflow-hidden rounded-lg border border-ink-100 dark:border-ink-800">
          {reviewRate !== null && period ? (
            <View className="gap-1 px-3 pt-3">
              <Text className="text-base font-semibold tabular-nums text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">
                {`Savings rate ${percentage.format(reviewRate)}`}
              </Text>
              <Text className={detail}>{`${formatMoney(period.netCents, { currency })} net cash flow divided by ${formatMoney(period.incomeCents, { currency })} net income.`}</Text>
              <Text className={detail}>For a refund, choose the original expense category. Mark transfers to exclude them from cash flow.</Text>
            </View>
          ) : null}
          <Text className={`px-3 py-2 ${detail}`}>
            {entries.length.toLocaleString()} posted {entries.length === 1 ? 'entry' : 'entries'} · {dates} · {currency}
          </Text>
          <SpendingTransactions transactions={entries} currency={currency} showContext />
        </View>
      ) : null}
    </View>
  );
}
