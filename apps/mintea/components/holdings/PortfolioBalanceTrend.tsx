import { useMemo, useState, type Ref } from 'react';
import { Link } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { Pressable, Text, View } from 'react-native';
import { accountBalanceHistoryQuery, formatFullDate, formatHoldingMoney, recordedBalanceChartSeries,
  type AccountRow, type FinancialChartPoint, type MinteaClient } from '@mintea/core';

import { FinancialChart } from '../FinancialChart';
import { Card, ErrorNotice, Skeleton } from '../ui';

const detail = 'text-sm leading-5 text-ink-600 dark:text-ink-300 web:[overflow-wrap:anywhere]';

export function PortfolioBalanceTrend({ account, viewer, client, ready, today, historyLink, rememberHistory }: {
  account: AccountRow;
  viewer: string;
  client: MinteaClient;
  ready: boolean;
  today: string;
  historyLink: Ref<View>;
  rememberHistory: (id: string) => void;
}) {
  const history = useQuery({ ...accountBalanceHistoryQuery(client, viewer, account, account.currency), enabled: ready });
  const [selectedDate, setSelectedDate] = useState<string>();
  const points = useMemo<FinancialChartPoint[]>(() => recordedBalanceChartSeries(
    (history.data ?? []).filter(({ date }) => date <= today), account.currency, true,
  ), [history.data, today, account.currency]);
  const first = points[0];
  const latest = points.at(-1);
  const selected = points.find(({ date }) => date === selectedDate) ?? latest;
  const mixedCurrency = Boolean(first && selected && (history.data ?? []).some(({ date, currency }) =>
    date > first.date && date < selected.date && currency !== account.currency));
  const change = first && selected && first !== selected && !mixedCurrency ? BigInt(selected.valueCents) - BigInt(first.valueCents) : null;

  return (
    <Card className="overflow-hidden">
      <View className="flex-row flex-wrap items-start justify-between gap-2 px-4 pt-4 sm:px-6 sm:pt-5">
        <View className="min-w-0 grow basis-56 gap-1">
          <Text accessibilityRole="header" aria-level={2} className="text-lg font-semibold tracking-tight text-ink-900 dark:text-ink-50">Account value history</Text>
          <Text className={detail}>{account.name} · {account.currency}</Text>
        </View>
        {ready ? (
          <Link href={{ pathname: '/account/history', params: { id: account.id } }} asChild>
            <Pressable ref={historyLink} accessibilityRole="link" onPress={() => rememberHistory(account.id)}
              className="min-h-11 max-w-full justify-center rounded-xl px-2.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500 hover:bg-ink-100 dark:hover:bg-ink-800">
              <Text className="text-sm font-semibold text-mint-800 dark:text-mint-200">View full account history</Text>
            </Pressable>
          </Link>
        ) : null}
      </View>
      <View className="gap-2 pb-4 pt-3 sm:pb-5">
        {!ready ? <Text accessibilityLiveRegion="polite" className={`${detail} px-4 sm:px-6`}>Account access must be verified to show recorded balances.</Text>
          : (history.isPending && !history.isPaused) || history.isFetching ? (
          <View className="gap-2 px-4 sm:px-6">
            <Text accessibilityLiveRegion="polite" className={detail}>Checking recorded balances…</Text>
            <Skeleton className="h-28" rounded="xl" />
          </View>
        ) : history.isError || history.isPaused ? (
          <View className="px-4 sm:px-6">
            <ErrorNotice message={history.isPaused ? 'Reconnect to check recorded balances.' : 'Couldn’t verify recorded balances.'}
              onRetry={() => { void history.refetch(); }} />
          </View>
        ) : latest ? (
          <>
            <FinancialChart series={points} currency={account.currency} chartType="line" granularity="daily"
              label="Recorded account value" headlineLabel={`Recorded ${formatFullDate(latest.date)}`} headlineCents={latest.valueCents}
              recordedOnly valuesHeadingLevel={3} height={points.length === 1 ? 76 : 172}
              {...(selected && points.length > 1 ? { pointControl: {
                date: selected.date, onSelect: setSelectedDate, hint: 'Adjust to compare with the first shown balance.'
              } } : {})} />
            <View accessibilityLiveRegion="polite" aria-live="polite" className="mx-4 gap-1 rounded-xl bg-ink-50 p-3 dark:bg-ink-950 sm:mx-6">
              {change !== null && first && selected ? (
                <>
                  <Text className="text-base font-semibold tabular-nums text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">
                    {formatHoldingMoney(change, account.currency, true)} change in account value
                  </Text>
                  <Text className={detail}>{formatFullDate(first.date)} · {formatHoldingMoney(first.valueCents, account.currency)}</Text>
                  <Text className={detail}>{formatFullDate(selected.date)} · {formatHoldingMoney(selected.valueCents, account.currency)}</Text>
                </>
              ) : <Text className={detail}>{mixedCurrency ? 'This period includes readings with a different or unverified currency.'
                : points.length > 1 ? 'Select a later recorded date to compare.' : 'A second recorded balance is needed to compare dates.'}</Text>}
              <Text className={detail}>Deposits and withdrawals can change account value. Use Account return for a cash-flow-adjusted estimate.</Text>
            </View>
          </>
        ) : <Text className={`${detail} px-4 sm:px-6`}>No balance snapshots with a confirmed {account.currency} currency yet.</Text>}
      </View>
    </Card>
  );
}
