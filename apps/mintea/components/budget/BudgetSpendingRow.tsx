import { Pressable, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { formatMoney, type BreakdownRow, type BudgetProgress } from '@mintea/core';

import { useTheme } from '../../lib/theme';
import { SpendingTransactions } from '../SpendingTransactions';

const muted = 'text-xs leading-4 text-ink-600 dark:text-ink-400';
const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-500';

export function BudgetSpendingRow({
  label, entry, progress, planningHint, carryForwardCents = 0, partial, cachedActivity = false, expanded, onExpand, onEdit, editLabel,
}: {
  label: string;
  entry?: BreakdownRow;
  progress?: BudgetProgress;
  planningHint?: string;
  carryForwardCents?: number;
  partial: boolean;
  cachedActivity?: boolean;
  expanded: boolean;
  onExpand: () => void;
  onEdit?: () => void;
  editLabel?: string;
}) {
  const { colors } = useTheme();
  const hasLimit = !!progress && progress.status !== 'unplanned';
  const over = progress?.status === 'over';
  const posted = entry?.amountCents ?? 0;
  const amount = Number.isSafeInteger(posted) ? formatMoney(Math.abs(posted)) : 'Unavailable';
  const activity = entry ? `${partial ? 'Partial ' : cachedActivity ? 'Last loaded ' : ''}${posted < 0 ? 'net credit' : 'net posted'}`
    : partial || cachedActivity ? 'No loaded entries' : 'No posted activity';
  const limit = hasLimit ? `Limit ${formatMoney(progress.plannedCents)}` : progress ? 'No category limit' : null;
  const remaining = hasLimit && !partial && !cachedActivity ? progress.remainingCents === 0 ? 'At limit'
    : `${formatMoney(Math.abs(progress.remainingCents))} ${over ? 'over limit' : 'left'}` : null;
  const carry = carryForwardCents !== 0 ? `Carry ${formatMoney(carryForwardCents, { signDisplay: 'exceptZero' })}` : null;
  const accessibleName = entry ? [
    `${entry.transactions.length} ${entry.transactions.length === 1 ? 'transaction' : 'transactions'} for ${label}`,
    `${activity} ${amount}`, planningHint, limit, remaining, carry,
  ].filter(Boolean).join(', ') : undefined;
  const ActivityRow = entry ? Pressable : View;
  return (
    <View className="border-t border-ink-100 dark:border-ink-800">
      <View className="flex-row items-center gap-0.5 px-3 sm:px-4">
        <ActivityRow {...(entry ? { accessibilityRole: 'button' as const, accessibilityLabel: accessibleName,
          accessibilityState: { expanded }, 'aria-expanded': expanded, onPress: onExpand } : {})}
          className={`min-h-14 min-w-0 flex-1 flex-row items-center gap-2 rounded-xl px-1 py-2 sm:px-2 ${entry ? `hover:bg-ink-50 dark:hover:bg-ink-800/60 ${focus}` : ''}`}>
          <View className="min-w-0 flex-1">
            <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">{label}</Text>
            {planningHint ? <Text className={muted}>{planningHint}</Text> : null}
            {limit ? <Text className={muted}>{limit}{carry ? ` · ${carry}` : ''}</Text> : null}
            {hasLimit && !partial && !cachedActivity && progress.spentShare !== null && posted > 0 ? (
              <View aria-hidden className="mt-1.5 h-1 overflow-hidden rounded-full bg-ink-100 dark:bg-ink-800">
                <View className={`h-full rounded-full ${over ? 'bg-red-500' : 'bg-mint-600 dark:bg-mint-400'}`}
                  style={{ width: `${Math.min(100, progress.spentShare * 100)}%` }} />
              </View>
            ) : null}
          </View>
          <View className="max-w-[51%] items-end">
            {entry ? <Text className="text-right text-sm font-semibold leading-5 tabular-nums text-ink-900 dark:text-ink-50">{amount}</Text> : null}
            <Text className={`text-right capitalize ${muted}`}>{activity}</Text>
            {remaining ? (
              <Text className={`text-right ${muted} ${over ? 'text-negative dark:text-red-300' : ''}`}>
                {remaining}
              </Text>
            ) : null}
          </View>
          {entry ? <Ionicons name={expanded ? 'chevron-up' : 'chevron-down'} size={14} color={colors.textMuted} accessible={false} aria-hidden /> : null}
        </ActivityRow>
        {onEdit ? (
          <Pressable accessibilityRole="button" accessibilityLabel={editLabel ?? (hasLimit ? `Edit ${label} limit` : `Add a ${label} limit`)}
            onPress={onEdit}
            className={`h-11 w-11 shrink-0 items-center justify-center rounded-xl hover:bg-ink-100 dark:hover:bg-ink-800 ios:min-h-[44px] ios:min-w-[44px] android:min-h-[48px] android:min-w-[48px] ${focus}`}>
            <Ionicons name={hasLimit || editLabel ? 'pencil-outline' : 'add'} size={17} color={colors.accent} accessible={false} aria-hidden />
          </Pressable>
        ) : null}
      </View>
      {expanded && entry ? <SpendingTransactions transactions={entry.transactions} currency="USD" /> : null}
    </View>
  );
}
