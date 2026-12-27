import { Text, View } from 'react-native';
import { formatExactMoney, type BalanceSnapshot } from '@mintea/core';

export function BalanceSnapshotValue({ row, isAsset, large = false }: {
  row: BalanceSnapshot;
  isAsset: boolean;
  large?: boolean;
}) {
  const direction = isAsset ? 1 : -1;
  const cents = row.exactBalanceCents ? BigInt(row.exactBalanceCents) * BigInt(direction) : row.balanceCents * direction;
  const text = formatExactMoney(cents, row.currency ?? '');
  return (
    <View className="min-w-0 gap-0.5">
      <Text className={`${large ? 'text-lg' : 'text-sm'} font-semibold tabular-nums text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]`}>{text}</Text>
      <Text className="text-xs leading-5 text-ink-600 dark:text-ink-300">{row.currency ?? 'Currency unverified'}</Text>
    </View>
  );
}
