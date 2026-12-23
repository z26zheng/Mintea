import { Text, View } from 'react-native';
import { formatCompactDate, formatMoney, type PlaidRestorePreview } from '@mintea/core';

export function bankComparison(preview: PlaidRestorePreview) {
  if (preview.field === 'date') {
    return {
      saved: formatCompactDate(preview.savedDate),
      bank: formatCompactDate(preview.bankDate),
      impact: preview.savedDate === preview.bankDate ? 'The dates already match.'
        : preview.savedDate.slice(0, 7) === preview.bankDate.slice(0, 7)
          ? 'This moves the purchase to a different day in the same month.'
          : 'This moves the purchase to a different month. Monthly totals may change.',
    };
  }
  const money = (cents: number) => formatMoney(cents, { currency: preview.currency });
  const difference = preview.savedAmountCents - preview.bankAmountCents;
  return {
    saved: money(-preview.savedAmountCents),
    bank: money(-preview.bankAmountCents),
    impact: difference === 0 ? 'The amounts already match.'
      : `This records ${money(Math.abs(difference))} ${difference < 0 ? 'less' : 'more'} money out.`,
  };
}

/** Both amounts represent money out. Preserve the currency even when symbols coincide. */
export function BankRestoreSummary({ preview, accountName }: {
  preview: PlaidRestorePreview;
  accountName: string;
}) {
  const { saved, bank, impact } = bankComparison(preview);
  const label = preview.field === 'amount' ? `Amount out · ${preview.currency}` : 'Posted date';
  return (
    <View className="gap-3">
      <View className="gap-0.5">
        <Text className="text-base font-semibold text-ink-950 dark:text-ink-50 web:[overflow-wrap:anywhere]">{preview.baseline.transaction.description}</Text>
        <Text className="text-sm text-ink-600 dark:text-ink-300 web:[overflow-wrap:anywhere]">{accountName}</Text>
      </View>
      <View className="gap-2 rounded-2xl bg-ink-50 p-3 dark:bg-ink-800">
        <Text className="text-xs font-medium text-ink-600 dark:text-ink-300">{label}</Text>
        <View className="flex-row flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <Text className="text-sm text-ink-700 dark:text-ink-300">Saved</Text>
          <Text className="text-base font-medium tabular-nums text-ink-900 dark:text-ink-100 web:[overflow-wrap:anywhere]">{saved}</Text>
        </View>
        <View className="flex-row flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <Text className="text-sm font-semibold text-mint-800 dark:text-mint-300">From bank</Text>
          <Text className="text-base font-semibold tabular-nums text-mint-800 dark:text-mint-300 web:[overflow-wrap:anywhere]">{bank}</Text>
        </View>
      </View>
      <Text className="text-sm leading-5 text-ink-800 dark:text-ink-200">{impact} This resumes bank updates for the {preview.field}. Other edits stay. No money moves.</Text>
    </View>
  );
}
