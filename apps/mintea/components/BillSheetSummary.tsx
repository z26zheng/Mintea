import { Text, View } from 'react-native';
import { formatCompactDate, type BillCadence } from '@mintea/core';

import { BILL_CADENCE_LABELS } from './RecurringBills';
import { Money } from './ui';

export function BillSheetSummary({ name, amountCents, currency, cadence, nextDue }: {
  name: string; amountCents: number; currency: string; cadence: BillCadence; nextDue?: string | undefined;
}) {
  return (
    <View className="gap-1.5 rounded-2xl border border-mint-100 bg-mint-50 p-4 dark:border-mint-800 dark:bg-mint-950">
      <Text accessibilityRole="header" aria-level={3}
        className="text-lg font-semibold tracking-tight text-ink-950 dark:text-ink-50 web:[overflow-wrap:anywhere]">{name}</Text>
      <View className="flex-row flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <Money cents={amountCents} currency={currency} size="lg" className="text-[28px] leading-[34px]" />
        <Text className="text-sm leading-5 text-ink-700 dark:text-ink-200">{BILL_CADENCE_LABELS[cadence]}</Text>
      </View>
      {nextDue ? (
        <Text className="text-sm leading-5 text-ink-700 dark:text-ink-200">
          Next scheduled charge <Text className="font-semibold">{formatCompactDate(nextDue)}</Text>
        </Text>
      ) : null}
    </View>
  );
}
