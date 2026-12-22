import { useLayoutEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Platform, Pressable, Text, View } from 'react-native';
import { useRouteModal } from '../lib/routeModal';
import Ionicons from '@expo/vector-icons/Ionicons';
import { formatFullDate, formatMoney, formatShortDate, type TransactionView } from '@mintea/core';

import { useTheme } from '../lib/theme';
import { Money } from './ui';

const PAGE_SIZE = 12;

/** Show the exact entries that contribute to a spending subtotal. */
export function SpendingTransactions({ transactions, openTransaction, showContext = false, currency }: {
  transactions: TransactionView[];
  openTransaction?: (id: string) => void;
  showContext?: boolean;
  currency?: string;
}) {
  const openModal = useRouteModal();
  const { colors } = useTheme();
  const [limit, setLimit] = useState(PAGE_SIZE);
  const firstRow = useRef<View>(null);
  const firstNewRow = useRef<View>(null);
  const more = useRef<View>(null);
  const requested = useRef<string | null>(null);

  useLayoutEffect(() => {
    const id = requested.current;
    requested.current = null;
    if (!id || id !== transactions[limit - PAGE_SIZE]?.id || !firstNewRow.current) return;
    if (Platform.OS === 'web') {
      const button = more.current as unknown as HTMLElement | null;
      if (document.activeElement === document.body || document.activeElement === button) {
        firstNewRow.current.focus();
      }
    } else {
      AccessibilityInfo.sendAccessibilityEvent(firstNewRow.current, 'focus');
    }
  }, [limit, transactions]);

  return (
    <View className="border-t border-ink-100 bg-ink-50/70 px-3 py-1 dark:border-ink-800 dark:bg-ink-950/40">
      {transactions.slice(0, limit).map((transaction, index) => {
        const unit = currency ?? transaction.currency;
        const amount = Number.isSafeInteger(transaction.amount_cents)
          ? `${formatMoney(transaction.amount_cents, { currency: unit })} ${unit}`
          : 'Amount outside the supported range';
        const context = showContext ? [transaction.category?.name ?? 'Uncategorized', transaction.account?.name].filter(Boolean) : [];
        return (
          <Pressable
            key={transaction.id}
            ref={index === 0 ? firstRow : index === limit - PAGE_SIZE ? firstNewRow : undefined}
            accessibilityRole="button"
            accessibilityLabel={[`View ${transaction.merchant?.name ?? transaction.description}`, formatFullDate(transaction.date),
              amount, transaction.parent_id ? 'split' : null,
              ...context].filter(Boolean).join(', ')}
            onPress={(event) => {
              const id = transaction.parent_id ?? transaction.id;
              if (openTransaction) openTransaction(id);
              else openModal({ pathname: '/transaction/[id]', params: { id } }, event.currentTarget, () => firstRow.current);
            }}
            className="min-h-12 flex-row items-center gap-3 rounded-lg px-2.5 py-2 hover:bg-ink-100 dark:hover:bg-ink-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-500"
          >
            <View className="min-w-0 flex-1">
              <Text numberOfLines={1} className="text-sm font-medium text-ink-800 dark:text-ink-100">
                {transaction.merchant?.name ?? transaction.description}
              </Text>
              <Text className="mt-0.5 text-xs text-ink-500 dark:text-ink-400">
                {formatShortDate(transaction.date)}
                {transaction.parent_id ? ' · Split' : ''}
                {context.length ? ` · ${context.join(' · ')}` : null}
              </Text>
            </View>
            <Money cents={transaction.amount_cents} currency={unit} size="sm" colorize="income-only" />
            <Ionicons name="chevron-forward" size={14} color={colors.textMuted} aria-hidden accessible={false} />
          </Pressable>
        );
      })}
      {transactions.length > limit ? (
        <Pressable
          accessibilityRole="button"
          ref={more}
          accessibilityLabel={`Show ${Math.min(PAGE_SIZE, transactions.length - limit)} more ${transactions.length - limit === 1 ? 'transaction' : 'transactions'}. ${limit} of ${transactions.length} shown.`}
          onPress={() => {
            requested.current = transactions[limit]?.id ?? null;
            setLimit(limit + PAGE_SIZE);
          }}
          className="min-h-11 justify-center self-start rounded-lg px-2.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-500"
        >
          <Text className="text-sm font-semibold text-mint-700 dark:text-mint-300">Show more transactions · {limit} of {transactions.length}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}
