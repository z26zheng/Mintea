import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { formatFullDate, formatMoney, formatShortDate, type collectForecastBills, type ForecastBillOccurrence } from '@mintea/core';

import { inlineEscape, useInlineFocus } from '../../lib/useInlineFocus';
import { Money } from '../ui';

const LABEL = 'text-sm font-semibold text-ink-900 dark:text-ink-50';
const DETAIL = 'text-xs leading-5 text-ink-600 dark:text-ink-300';
const ROW = 'min-h-11 flex-row items-center justify-between gap-2 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500';

export function ForecastExcludedBills({ bills, currency, onReview }: {
  bills: ReturnType<typeof collectForecastBills>['unmappedBills'];
  currency: string;
  onReview: (bill: ForecastBillOccurrence) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const focus = useInlineFocus<'summary'>();
  // The model lists only the next occurrence of each plan. Summing these
  // amounts would undercount repeated payments within the selected dates.
  const [next] = bills;
  if (!next) return null;
  const label = `${bills.length} ${bills.length === 1 ? 'bill' : 'bills'} outside this forecast`;
  const detail = `Next · ${next.name} · ${formatMoney(next.amountCents, { currency })} on ${formatShortDate(next.date)}`;
  return (
    <View className="gap-1 rounded-xl border border-ink-200 px-3 py-1 dark:border-ink-700"
      {...(expanded ? inlineEscape(() => { focus.request('summary'); setExpanded(false); }) : {})}>
      <Pressable ref={focus.target('summary')} accessibilityRole="button" accessibilityState={{ expanded }} aria-expanded={expanded}
        accessibilityLabel={expanded ? label : `${label}. ${detail}`} onPress={() => setExpanded(!expanded)}
        className={`${ROW} py-1.5`}>
        <View className="min-w-0 flex-1">
          <Text className={LABEL}>{label}</Text>
          {!expanded ? <Text className={`${DETAIL} web:[overflow-wrap:anywhere]`}>{detail}</Text> : null}
        </View>
        <Text aria-hidden className="text-lg text-mint-700 dark:text-mint-300">{expanded ? '−' : '+'}</Text>
      </Pressable>
      {expanded ? bills.map((bill) => {
        const reason = bill.reason === 'unassigned' ? 'No payment account'
          : bill.accountName ? `Scheduled on ${bill.accountName}` : 'Payment account outside this cash forecast';
        return (
          <Pressable key={bill.id} accessibilityRole="button" onPress={() => onReview(bill.billOccurrence)}
            accessibilityLabel={`Review ${bill.name} in Bills, ${formatFullDate(bill.date)}, ${formatMoney(bill.amountCents, { currency })}. ${reason}.`}
            className={`${ROW} flex-wrap border-t border-ink-100 py-2 dark:border-ink-800`}>
            <View className="min-w-[118px] flex-1">
              <Text className={`${LABEL} web:[overflow-wrap:anywhere]`}>{bill.name}</Text>
              <Text className={`${DETAIL} web:[overflow-wrap:anywhere]`}>{reason}</Text>
              <Text className="text-sm font-medium text-mint-700 dark:text-mint-300">Review {formatShortDate(bill.date)} in Bills</Text>
            </View>
            <Money cents={bill.amountCents} currency={currency} size="sm" />
          </Pressable>
        );
      }) : null}
    </View>
  );
}
