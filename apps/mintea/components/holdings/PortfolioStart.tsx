import type { Ref } from 'react';
import { Text, View } from 'react-native';
import { formatHoldingMoney, type AccountRow } from '@mintea/core';

import { Button, Card } from '../ui';
import { LeafContours } from '../overview/MonthlyCards';

type Action = { run: () => void; ref?: Ref<View> };

export function PortfolioStart({
  accounts, currency, otherPositionCurrencies, readOnly, ready, add, importCsv, accountReturn, sales,
}: {
  accounts: readonly AccountRow[];
  currency: string;
  otherPositionCurrencies: readonly string[];
  readOnly: boolean;
  ready: boolean;
  add?: Action;
  importCsv?: Action;
  accountReturn?: Action;
  sales?: Action;
}) {
  const balanceCurrency = accounts.length === 1 ? accounts[0]!.currency : currency;
  const balanceAccounts = accounts.filter((account) => account.currency === balanceCurrency);
  const validCurrency = /^[A-Z]{3}$/.test(balanceCurrency);
  const total = validCurrency && balanceAccounts.length && balanceAccounts.every((account) => Number.isSafeInteger(account.current_balance_cents))
    ? balanceAccounts.reduce((sum, account) => sum + BigInt(account.current_balance_cents), 0n)
    : null;
  const balanceScope = balanceAccounts.length === 1 ? balanceAccounts[0]!.name
    : balanceAccounts.length ? `${balanceAccounts.length} investment accounts` : `No ${currency} accounts in this view`;
  const instruction = add ? 'Enter quantities and dated prices to track the value and allocation of your holdings.'
    : readOnly ? 'Only account owners can enter positions.' : 'Switch to an account’s currency to add positions.';

  return (
    <Card className="overflow-hidden lg:flex-row">
      <View className="min-w-0 justify-center gap-2 overflow-hidden bg-[#0A4937] px-5 py-5 sm:px-7 sm:py-6 lg:flex-1">
        <LeafContours />
        <Text className="text-sm font-medium text-mint-200">Recorded account {balanceAccounts.length > 1 ? 'balances' : 'balance'}{validCurrency ? ` · ${balanceCurrency}` : ''}</Text>
        <Text className="text-3xl font-semibold tracking-tight text-white web:[overflow-wrap:anywhere] sm:text-4xl">
          {total === null ? 'Balance unavailable' : formatHoldingMoney(total, balanceCurrency)}
        </Text>
        <Text className="text-sm leading-5 text-mint-100 web:[overflow-wrap:anywhere]">{balanceScope}</Text>
        {accountReturn ? (
          <View className="mt-1 items-start gap-2">
            <Button ref={accountReturn.ref} label="Account return" variant="secondary" disabled={!ready} onPress={accountReturn.run} />
            <Text className="text-sm leading-5 text-mint-100">Account return uses recorded balances and reviewed cash flows.</Text>
          </View>
        ) : null}
      </View>
      <View className="min-w-0 justify-center gap-3 p-5 sm:p-7 lg:flex-[1.25]">
        <View className="gap-1.5">
          <Text accessibilityRole="header" aria-level={2} className="text-xl font-semibold tracking-tight text-ink-900 dark:text-ink-50">No positions entered in {currency}</Text>
          <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">{instruction}</Text>
          {otherPositionCurrencies.length ? (
            <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">Switch currency to see positions entered in {otherPositionCurrencies.join(', ')}.</Text>
          ) : null}
        </View>
        {add || importCsv || sales ? (
          <View className="flex-row flex-wrap gap-2">
            {add ? <Button ref={add.ref} label="Add a holding" className="grow basis-28 px-2 sm:grow-0 sm:basis-auto sm:px-5" disabled={!ready} onPress={add.run} /> : null}
            {importCsv ? <Button ref={importCsv.ref} label="Import CSV" className="grow basis-24 px-2 sm:grow-0 sm:basis-auto sm:px-5" variant="secondary" disabled={!ready} onPress={importCsv.run} /> : null}
            {sales ? <Button ref={sales.ref} label="Recorded sales" variant="ghost" className="grow basis-full sm:grow-0 sm:basis-auto" disabled={!ready} onPress={sales.run} /> : null}
          </View>
        ) : null}
        {!ready && (add || importCsv || accountReturn || sales) ? (
          <Text accessibilityLiveRegion="polite" className="text-sm leading-5 text-ink-600 dark:text-ink-300">Account actions become available after access is verified.</Text>
        ) : null}
      </View>
    </Card>
  );
}
