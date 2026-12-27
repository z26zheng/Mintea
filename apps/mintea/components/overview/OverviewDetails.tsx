import { useRef, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { accountDisplayBalance, reportCurrencyCode, formatMoney, type AccountRow, type BreakdownRow } from '@mintea/core';

import { useRouteModal } from '../../lib/routeModal';
import { useTheme } from '../../lib/theme';
import { Card, Money } from '../ui';
import { SpendingTransactions } from '../SpendingTransactions';
import { SectionTop } from './Activity';

const inks = ['#138565', '#7584D2', '#D9894E', '#438EAB', '#A574B0'];

export function TopSpending({ rows, currency, month, onReport }: {
  rows: BreakdownRow[]; currency: string; month: string; onReport: () => void;
}) {
  const { colors } = useTheme();
  const [open, setOpen] = useState<string | null>(null);
  const supported = rows.every(({ amountCents }) => Number.isSafeInteger(amountCents));
  const positive = supported ? rows.filter((entry) => entry.amountCents > 0) : [];
  const top = positive.slice(0, 5);
  const otherShare = positive.slice(5).reduce((sum, entry) => sum + entry.share, 0);
  const credits = supported ? rows.filter((entry) => entry.amountCents < 0).reverse() : [];
  return (
    <Card className="overflow-hidden pb-3">
      <SectionTop title="Top spending" action="Reports" onPress={onReport} />
      <View className="gap-3 px-5 pb-3 sm:px-6">
        <Text className="text-xs leading-5 text-ink-500 dark:text-ink-400">
          {!supported ? `Some ${month} category totals are out of range. Open Reports to review the transactions.`
            : positive.length ? `${month} · Share of categories with net spending` : `No net spending in ${month} yet.`}
        </Text>
        {positive.length ? (
          <View className="h-4 flex-row overflow-hidden rounded-full bg-ink-100 dark:bg-ink-800" aria-hidden>
            {top.map((row, index) => (
              <View key={row.id} style={{ width: `${row.share * 100}%`, backgroundColor: inks[index] }} />
            ))}
            {otherShare > 0 ? <View className="bg-ink-300 dark:bg-ink-500" style={{ width: `${otherShare * 100}%` }} /> : null}
          </View>
        ) : null}
      </View>
      {[...top, ...credits.slice(0, 2)].map((row, index) => {
        const expanded = open === row.id;
        const isCredit = row.amountCents < 0;
        const label = isCredit ? 'Net credit' : row.share < 0.01 ? '<1%' : `${Math.round(row.share * 100)}%`;
        return (
          <View key={row.id}>
            <Pressable onPress={() => setOpen(expanded ? null : row.id)}
              accessibilityRole="button" accessibilityState={{ expanded }} aria-expanded={expanded}
              accessibilityLabel={`${row.label}, ${formatMoney(Math.abs(row.amountCents), { currency })}, ${label}`}
              className="min-h-12 flex-row items-center gap-2.5 px-5 py-2 hover:bg-ink-50 active:bg-ink-100 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-600 dark:hover:bg-ink-800 sm:px-6">
              {isCredit ? <Ionicons name="return-down-back" color={colors.accent} size={15} />
                : <View className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: inks[index] }} />}
              <Text numberOfLines={2} className="min-w-0 flex-1 text-sm font-medium text-ink-900 dark:text-ink-100">{row.label}</Text>
              <Text className="text-xs tabular-nums text-ink-500 dark:text-ink-400">{label}</Text>
              <View className="max-w-[45%] items-end"><Money size="sm" cents={Math.abs(row.amountCents)} currency={currency} /></View>
              <Ionicons name={expanded ? 'chevron-up' : 'chevron-down'} color={colors.textMuted} size={14} />
            </Pressable>
            {expanded ? <SpendingTransactions key={row.id} transactions={row.transactions} currency={currency} showContext /> : null}
          </View>
        );
      })}
      {otherShare > 0 || credits.length > 2 ? (
        <Pressable onPress={onReport} accessibilityRole="button" className="min-h-11 flex-row flex-wrap items-center gap-2 px-5 sm:px-6">
          {otherShare > 0 ? <View className="h-2.5 w-2.5 rounded-full bg-ink-300 dark:bg-ink-500" /> : null}
          <Text className="text-sm font-medium text-mint-700 dark:text-mint-300">
            Other categories{otherShare > 0 ? ` · ${otherShare < 0.01 ? '<1' : Math.round(otherShare * 100)}%` : ''}
          </Text>
          <Ionicons name="arrow-forward" color={colors.accent} size={15} accessible={false} aria-hidden />
        </Pressable>
      ) : null}
    </Card>
  );
}

export function AccountBalances({ accounts, labels, currency, openAccounts, stale = false }: {
  labels?: ReadonlyMap<string, string>;
  accounts: AccountRow[]; currency: string; openAccounts: () => void; stale?: boolean;
}) {
  const { colors } = useTheme();
  const openModal = useRouteModal();
  const heading = useRef<Text>(null);
  const visible = accounts.filter((account) => reportCurrencyCode(account.currency) === currency && !account.is_hidden && !account.deleted_at && !account.merged_into_account_id);
  return (
    <Card className="overflow-hidden pb-3">
      <SectionTop title="Account balances" action="See all" onPress={openAccounts} heading={heading} />
      {stale ? <Text className="px-5 pb-2 text-sm text-ink-600 dark:text-ink-300 sm:px-6">Refresh to verify individual balances.</Text>
        : visible.slice(0, 5).map((account) => (
        <Pressable key={account.id} accessibilityRole="button"
          onPress={(event) => openModal({ pathname: '/account/[id]', params: { id: account.id } }, event.currentTarget, () => heading.current)}
          className="min-h-16 flex-row items-center gap-3 px-5 py-2 hover:bg-ink-50 active:bg-ink-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-600 dark:hover:bg-ink-800 dark:focus-visible:ring-mint-300 sm:px-6">
          <View className="h-9 w-9 items-center justify-center rounded-xl bg-ink-100 dark:bg-ink-800">
            <Ionicons name={account.is_asset ? 'wallet-outline' : 'card-outline'} color={colors.textMuted} size={18} accessible={false} aria-hidden />
          </View>
          <View className="min-w-0 flex-1 gap-0.5">
            <Text className="text-sm font-medium text-ink-900 dark:text-ink-100 web:[overflow-wrap:anywhere]">{labels?.get(account.id) ?? account.name}</Text>
            <Text className="text-xs text-ink-500 dark:text-ink-400">
              {account.is_asset ? 'Asset' : account.current_balance_cents > 0 ? 'Credit' : account.current_balance_cents === 0 ? 'Paid off' : 'Owed'}
              {!account.include_in_net_worth ? ' · Excluded from net worth' : ''}
            </Text>
          </View>
          <View className="max-w-[45%] items-end">
            <Money cents={accountDisplayBalance(account).cents} currency={currency} size="sm" />
          </View>
        </Pressable>
      ))}
      {!stale && !visible.length ? <Text className="px-5 pb-2 text-sm text-ink-500 dark:text-ink-400 sm:px-6">No visible accounts in {currency}.</Text> : null}
    </Card>
  );
}
