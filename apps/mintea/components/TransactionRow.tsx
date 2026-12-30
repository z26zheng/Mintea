import { Pressable, Text, View, type GestureResponderEvent } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { formatFullDate, type TransactionView } from '@mintea/core';

import { useTheme } from '../lib/theme';
import { TransactionAmount } from './TransactionAmount';
import { ActivityGlyph } from './ActivityGlyph';
import { formatTransactionAmount, ledgerColumnWidths, transactionCategoryLabel, transactionDisplayName } from './transactionPresentation';
import { TagList } from './TagChip';

const FOCUS = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-500';

export function TransactionRow({
  transaction,
  accountLabel,
  onPress,
  selected = false,
  selectionMode = false,
  onToggleSelect,
  onRestore,
  restoring = false,
  ledgerColumns = false,
  compactLedger = false,
  categoryLoading = false,
  reviewOriginal = false,
}: {
  transaction: TransactionView;
  accountLabel?: string;
  onPress?: (event: GestureResponderEvent) => void;
  selected?: boolean;
  selectionMode?: boolean;
  onToggleSelect?: () => void;
  onRestore?: () => void;
  restoring?: boolean;
  ledgerColumns?: boolean;
  compactLedger?: boolean;
  categoryLoading?: boolean;
  reviewOriginal?: boolean;
}) {
  const { colors } = useTheme();
  const name = transactionDisplayName(transaction);
  const description = name.trim().toLowerCase() === transaction.description.trim().toLowerCase()
    ? null
    : transaction.description;
  const category = transaction.transfer_pair_id ? 'Transfer' : transaction.has_splits ? 'Split'
    : transactionCategoryLabel(transaction.category_id, transaction.category?.name, categoryLoading);
  const statuses = [
    reviewOriginal ? 'Review original' : transaction.needs_review ? 'Needs review' : null,
    transaction.is_pending ? 'Pending' : null,
    transaction.is_hidden ? 'Hidden' : null,
  ].filter(Boolean);

  return (
    <View className={`flex-row items-center ${selected ? 'bg-mint-50 dark:bg-mint-950/60' : ''}`}>
      <Pressable
        onPress={selectionMode ? onToggleSelect : onPress}
        onLongPress={onToggleSelect}
        accessibilityRole={selectionMode ? 'checkbox' : 'button'}
        accessibilityState={selectionMode ? { checked: selected } : undefined}
        aria-checked={selectionMode ? selected : undefined}
        accessibilityHint={reviewOriginal && !selectionMode ? 'Opens the original split transaction.' : undefined}
        accessibilityLabel={[
          name,
          description,
          formatTransactionAmount(transaction.amount_cents, transaction.currency),
          formatFullDate(transaction.date),
          transaction.transfer_pair_id ? 'Matched transfer' : category,
          accountLabel,
          transaction.tags.length ? `Tags · ${transaction.tags.map((tag) => tag.name).join(', ')}` : null,
          ...statuses,
        ].filter(Boolean).join(', ')}
        className={`min-w-0 flex-1 flex-row gap-x-2.5 gap-y-1 px-3 hover:bg-ink-50/80 active:bg-ink-100 dark:hover:bg-ink-800/70 dark:active:bg-ink-800 sm:px-4 ${FOCUS} ${ledgerColumns
          ? 'min-h-[62px] items-center py-2.5' : 'min-h-[68px] flex-wrap items-start py-3'}`}
      >
        {/* Reserve half the compact row for its label. A wider amount moves below it. */}
        <View className={`flex-1 flex-row gap-2.5 ${ledgerColumns ? 'min-w-0 items-center' : 'min-w-[50%] items-start'}`}>
          {selectionMode ? (
            <View className="h-9 w-9 shrink-0 items-center justify-center">
              <View className={`h-5 w-5 items-center justify-center rounded-md border ${selected
                ? 'border-mint-700 bg-mint-700'
                : 'border-ink-400 bg-white dark:border-ink-600 dark:bg-ink-900'}`}>
                {selected ? <Ionicons name="checkmark" color="#fff" size={14} accessible={false} aria-hidden /> : null}
              </View>
            </View>
          ) : !compactLedger ? (
            <ActivityGlyph name={name} category={category} compact />
          ) : null}

          <View className="min-w-0 flex-1">
            <Text numberOfLines={2} className={`font-semibold text-ink-900 dark:text-ink-50 ${ledgerColumns
              ? 'text-sm leading-5 sm:text-base' : compactLedger ? 'text-sm leading-5' : 'text-base leading-6'}`}>
              {name}
            </Text>
            {description ? (
              <Text numberOfLines={1} className="mt-0.5 text-xs leading-4 text-ink-600 dark:text-ink-400">
                {description}
              </Text>
            ) : null}
            {!ledgerColumns ? (
              <Text className="mt-0.5 text-xs leading-5 text-ink-600 dark:text-ink-400 web:[overflow-wrap:anywhere]">
                {accountLabel ? `${category} · ${accountLabel}` : category}
              </Text>
            ) : null}
            {transaction.tags.length > 0 ? (
              <View className="mt-1">
                <TagList tags={transaction.tags} max={ledgerColumns ? 3 : 2} />
              </View>
            ) : null}
          </View>
        </View>

        {ledgerColumns ? (
          <>
            <Text numberOfLines={1} style={{ width: ledgerColumnWidths.category }} className="text-xs font-medium text-ink-700 dark:text-ink-300">
              {category}
            </Text>
            <Text style={{ width: ledgerColumnWidths.account }} className="text-xs text-ink-600 dark:text-ink-400 web:[overflow-wrap:anywhere]">
              {accountLabel || '—'}
            </Text>
          </>
        ) : null}

        <View style={ledgerColumns ? { width: ledgerColumnWidths.amount } : undefined}
          className={`min-w-0 items-end ${ledgerColumns ? '' : 'ml-auto max-w-full shrink-0'}`}>
          <TransactionAmount
            cents={transaction.amount_cents}
            currency={transaction.currency}
            size={compactLedger ? 'sm' : 'base'}
            accent={!transaction.transfer_pair_id}
            alignRight
          />
          {statuses.length > 0 ? (
            <Text numberOfLines={2} className={`mt-0.5 text-right text-xs leading-4 ${reviewOriginal || transaction.needs_review
              ? 'font-medium text-mint-800 dark:text-mint-300'
              : 'text-ink-600 dark:text-ink-400'}`}>
              {statuses.join(' · ')}
            </Text>
          ) : null}
        </View>
      </Pressable>

      {onRestore && !selectionMode ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Restore ${name} to transactions`}
          accessibilityState={{ disabled: restoring }}
          disabled={restoring}
          onPress={onRestore}
          className={`mr-2 min-h-11 min-w-11 shrink-0 flex-row items-center justify-center gap-1.5 rounded-lg px-2 hover:bg-mint-100 disabled:opacity-50 dark:hover:bg-mint-950 android:min-h-[48px] android:min-w-[48px] ${FOCUS}`}
        >
          <Ionicons name="eye-outline" size={19} color={colors.accent} accessible={false} aria-hidden />
          <Text className="hidden text-xs font-semibold text-mint-800 dark:text-mint-200 sm:block">Restore</Text>
        </Pressable>
      ) : null}
    </View>
  );
}
