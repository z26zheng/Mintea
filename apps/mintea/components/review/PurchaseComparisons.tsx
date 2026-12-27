import { Pressable, Text, View } from 'react-native';
import { formatFullDate, formatMoney } from '@mintea/core';

import { Card, Money } from '../ui';
import { PURCHASE_HISTORY_DAYS, type PurchaseComparison } from './purchaseReview';

const detail = 'text-xs leading-5 text-ink-600 dark:text-ink-300';
const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-600 dark:focus-visible:ring-mint-300';
const evidenceHeading = 'purchase-comparisons';

export function PurchaseComparisons({ purchases, currency, idFor, registerEvidence, openTransaction }: {
  purchases: PurchaseComparison[];
  currency: string;
  idFor: (key: string) => string;
  registerEvidence: (key: string, control: View | Text | null) => void;
  openTransaction: (id: string, key: string, fallbackKey: string) => void;
}) {
  if (!purchases.length) return null;
  return (
    <Card className="gap-2 rounded-[22px] p-4 sm:p-5">
      <Text ref={(control) => { registerEvidence(evidenceHeading, control); }}
        nativeID={idFor(evidenceHeading)} tabIndex={-1} accessibilityRole="header" aria-level={2}
        className="text-base font-semibold text-ink-900 dark:text-ink-50">Purchases above your earlier high</Text>
      <Text className={detail}>
        Each purchase was at least twice the highest amount at the same merchant on the same private account in the {PURCHASE_HISTORY_DAYS} days before this review week.
      </Text>
      {purchases.map(({ entry, high, earlierDates }) => {
        const name = entry.merchant?.name ?? entry.description;
        const date = formatFullDate(entry.date);
        const earlierDate = formatFullDate(high.date);
        const highAmount = formatMoney(high.amountCents, { currency });
        const key = `purchase:${entry.id}`;
        const earlierKey = `${key}:earlier`;
        return (
          <View key={entry.id} className="rounded-xl bg-ink-50 px-2 dark:bg-ink-950">
            <Pressable ref={(control) => { registerEvidence(key, control); }} nativeID={idFor(key)} accessibilityRole="button"
              accessibilityLabel={`Open ${name}, ${date}, ${formatMoney(-entry.amount_cents, { currency })} ${currency}`}
              onPress={() => openTransaction(entry.id, key, evidenceHeading)}
              className={`min-h-12 flex-row flex-wrap items-center gap-2 rounded-lg px-2 py-2 ${focus}`}>
              <View className="min-w-[108px] flex-1">
                <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">{name}</Text>
                <Text className={detail}>{entry.account?.name} · {date}</Text>
              </View>
              <Money cents={-entry.amount_cents} currency={currency} size="sm" />
            </Pressable>
            <Pressable ref={(control) => { registerEvidence(earlierKey, control); }} nativeID={idFor(earlierKey)} accessibilityRole="button"
              accessibilityLabel={`Open earlier high for ${name}, ${earlierDate}, ${highAmount} ${currency}`}
              onPress={() => openTransaction(high.id, earlierKey, evidenceHeading)}
              className={`min-h-11 justify-center rounded-lg border-t border-ink-200 px-2 py-2 dark:border-ink-800 ${focus}`}>
              <Text className="text-sm font-medium text-mint-800 dark:text-mint-200">{`Earlier high ${highAmount} · ${earlierDates} purchase dates`}</Text>
            </Pressable>
          </View>
        );
      })}
    </Card>
  );
}
