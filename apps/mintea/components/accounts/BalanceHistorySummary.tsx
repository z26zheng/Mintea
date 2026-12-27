import { useMemo } from 'react';
import { Text, View } from 'react-native';
import { formatFullDate, recordedBalanceChartSeries, type AccountRow, type BalanceSnapshot } from '@mintea/core';

import { FinancialChart } from '../FinancialChart';
import { IconBadge, Money } from '../ui';

type Props = {
  account: Pick<AccountRow, 'currency' | 'current_balance_cents' | 'is_asset' | 'is_manual'>;
  snapshots: readonly BalanceSnapshot[];
};

const muted = 'text-sm leading-5 text-ink-600 dark:text-ink-300';

export function BalanceHistorySummary({ account, snapshots }: Props) {
  const currency = account.currency.toUpperCase();
  const label = account.is_asset ? 'Balance' : 'Amount owed';
  const current = account.current_balance_cents * (account.is_asset ? 1 : -1);
  const chart = useMemo(() => recordedBalanceChartSeries(snapshots, currency, account.is_asset),
    [account.is_asset, currency, snapshots]);
  const latest = chart.at(-1);
  // An older matching amount must never stand in for an unverified newer reading.
  const newest = snapshots[0];
  const matchesCurrent = newest?.currency === currency && Number.isSafeInteger(newest.balanceCents)
    && newest.balanceCents === account.current_balance_cents;
  const safe = chart.every(({ valueCents }) => Number.isSafeInteger(valueCents));
  const combine = matchesCurrent && safe;
  const verified = account.is_manual || matchesCurrent;
  const excluded = snapshots.some((row) => row.currency !== currency);
  const headline = latest ? (combine && account.is_manual ? 'Current · ' : 'Recorded ') + formatFullDate(latest.date) : '';

  return (
    <>
      <View className="flex-row flex-wrap items-center gap-2">
        <IconBadge name="analytics-outline" size={34} />
        <Text accessibilityRole="header" aria-level={2}
          className="min-w-0 grow text-base font-semibold text-ink-900 dark:text-ink-50">{label}</Text>
        <Text className="text-sm font-medium text-ink-600 dark:text-ink-300">{currency}</Text>
      </View>
      {!combine && verified ? (
        <View className="gap-1">
          <Text className={muted}>Current {label.toLowerCase()}</Text>
          <Money cents={current} currency={currency} size="xl" />
        </View>
      ) : null}
      {!verified ? (
        <Text className={muted}>The latest saved {label.toLowerCase()} could not be verified in {currency}.</Text>
      ) : null}
      {!safe ? (
        <Text className={muted}>A recorded balance is too large to chart accurately. Check the dated snapshots.</Text>
      ) : latest && chart.length > 1 ? (
        <View className="-mx-4">
          <FinancialChart series={chart} chartType="line" granularity="daily" label={label + ' by snapshot'}
            headlineLabel={headline}
            headlineCents={latest.valueCents} currency={currency} height={162} valuesHeadingLevel={3} />
        </View>
      ) : latest ? (
        <View className="gap-1">
          <Text className={muted}>{headline}</Text>
          <Money cents={latest.valueCents} currency={currency} size={combine ? 'xl' : 'lg'} />
          <Text className={muted}>Your trend will appear when you have a second balance date in {currency}.</Text>
        </View>
      ) : <Text className={muted}>{excluded
        ? `No verified ${currency} balances are available for this chart.` : 'No balances have been recorded yet.'}</Text>}
      {latest && excluded ? <Text className={muted}>
        Only verified {currency} balances are included. Other readings are listed below with their original dates.
      </Text> : null}
      {!account.is_manual && latest ? <Text className={muted}>Dates show when Mintea recorded the amounts. Check your bank for its current balance.</Text> : null}
    </>
  );
}
