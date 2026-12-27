import { useState } from 'react';
import { Keyboard, Platform, Pressable, Text, View } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import {
  fetchAccountMerchants, formatShortDate, normalizeBulkMerchantName,
  type BulkMerchantChange, type BulkMerchantChoice, type MinteaClient, type TransactionView,
} from '@mintea/core';

import { moveInlineRadio } from '../lib/choiceKeyboard';
import { Button, ErrorNotice, Field, Skeleton } from './ui';
import { LedgerActionChoice, LedgerActionDialog } from './LedgerActionDialog';
import { TransactionAmount } from './TransactionAmount';

const detail = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-500';
const PAGE_SIZE = 8;

const previousName = (row: TransactionView) => row.merchant?.name ?? (row.merchant_id ? 'Current merchant unavailable' : 'No merchant');
const alreadyMatches = (row: TransactionView, choice: BulkMerchantChoice) =>
  choice.kind === 'clear' ? row.merchant_id === null : choice.kind === 'existing' && row.merchant_id === choice.id;

export function LedgerMerchantReview({
  account, rows, skipped, otherAccounts, client, disabled, close, apply,
}: {
  account: { id: string; label: string };
  rows: TransactionView[];
  skipped: number;
  otherAccounts: number;
  client: MinteaClient;
  disabled: boolean;
  close: () => void;
  apply: (change: BulkMerchantChange) => void;
}) {
  const [mode, setMode] = useState<'set' | 'clear'>('set');
  const [focusSearchOnMount, setFocusSearchOnMount] = useState(true);
  const [search, setSearch] = useState('');
  const [attempted, setAttempted] = useState(false);
  const [review, setReview] = useState<{ change: BulkMerchantChange; transactions: TransactionView[] } | null>(null);
  const [shown, setShown] = useState(PAGE_SIZE);

  const catalog = useQuery({
    queryKey: ['merchants', 'ledger-account', account.id],
    queryFn: () => fetchAccountMerchants(client, account.id),
    enabled: mode === 'set',
    refetchOnMount: 'always',
  });
  const cleaned = normalizeBulkMerchantName(search);
  const term = search.trim().replace(/\s+/g, ' ').toLowerCase();
  const merchants = catalog.data ?? [];
  const matches = merchants.filter(({ name }) => name.toLowerCase().includes(term));
  const matchingName = cleaned ? merchants.find(({ name }) => name.toLowerCase() === cleaned.toLowerCase()) : null;

  function choose(choice: BulkMerchantChoice) {
    if (disabled) return;
    Keyboard.dismiss();
    setShown(PAGE_SIZE);
    setReview({
      change: { accountId: account.id, rows: rows.map(({ id, updated_at }) => ({ id, updated_at })), choice },
      transactions: rows,
    });
  }

  function useTypedName() {
    setAttempted(true);
    if (disabled || !cleaned || !catalog.isSuccess) return;
    choose(matchingName
      ? { kind: 'existing', id: matchingName.id, name: matchingName.name }
      : { kind: 'name', name: cleaned });
  }

  const chosen = review?.change.choice;
  const staleMerchant = chosen?.kind === 'existing' && (!catalog.isSuccess ||
    !merchants.some(({ id, name }) => id === chosen.id && name === chosen.name));
  const matched = review && chosen ? review.transactions.filter((row) => alreadyMatches(row, chosen)).length : 0;
  const title = review ? 'Review merchant change' : 'Change merchant';
  return (
    <LedgerActionDialog title={title} onClose={() => { if (!disabled) close(); }}>
      <View className="gap-0.5 rounded-xl bg-ink-50 px-3 py-2 dark:bg-ink-800">
        <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">{account.label}</Text>
        <Text className={detail}>
          {rows.length.toLocaleString()} {rows.length === 1 ? 'transaction' : 'transactions'} to review
          {skipped + otherAccounts ? ` · ${(skipped + otherAccounts).toLocaleString()} excluded` : ''}
        </Text>
        {skipped ? <Text className="text-xs text-ink-600 dark:text-ink-400">Excludes hidden transactions, split transactions, and matched transfers.</Text> : null}
        {otherAccounts ? <Text className="text-xs text-ink-600 dark:text-ink-400">
          {otherAccounts} {otherAccounts === 1 ? 'transaction on another account is' : 'transactions on other accounts are'} outside this change.
        </Text> : null}
      </View>
      {review && chosen ? (
        <View className="gap-3">
          <View className="gap-1 rounded-xl border border-mint-200 bg-mint-50 p-3 dark:border-mint-800 dark:bg-mint-950">
            <Text className="text-xs font-medium text-mint-800 dark:text-mint-200">Merchant after this change</Text>
            <Text className="text-base font-semibold text-mint-950 dark:text-mint-100">
              {chosen.kind === 'clear' ? 'No merchant' : chosen.name}
            </Text>
          </View>
          <View>
            {review.transactions.slice(0, shown).map((row) => (
              <View key={row.id} className="gap-0.5 border-b border-ink-100 py-2 dark:border-ink-800">
                <View className="flex-row items-start gap-2">
                  <Text numberOfLines={2} className="min-w-0 flex-1 text-sm font-semibold text-ink-900 dark:text-ink-50">{row.description}</Text>
                  <View className="max-w-[40%] shrink-0">
                    <TransactionAmount cents={row.amount_cents} currency={row.currency} size="sm" accent={false} />
                  </View>
                </View>
                <Text className="text-xs leading-5 text-ink-600 dark:text-ink-400">
                  {formatShortDate(row.date)} · {previousName(row)}{row.is_pending ? ' · Pending' : ''}
                  {alreadyMatches(row, chosen) ? ' · Already matches' : ''}
                </Text>
              </View>
            ))}
            {review.transactions.length > shown ? (
              <Button label="Show more selected transactions" variant="ghost" className="self-start" onPress={() => setShown((count) => count + PAGE_SIZE)} />
            ) : null}
          </View>
          {review.transactions.some(({ is_pending }) => is_pending) ? (
            <Text className={detail}>Merchant changes to pending transactions carry through when they post.</Text>
          ) : null}
          {matched ? <Text className={detail}>{matched} of the selected transactions already match this choice.</Text> : null}
          {staleMerchant ? <ErrorNotice message="This merchant changed or is unavailable. Go back to choose again." /> : null}
          <View className="flex-row flex-wrap gap-2">
            <Button label={chosen.kind === 'clear' ? 'Clear merchants' : 'Apply merchant change'}
              disabled={disabled || staleMerchant || matched === review.transactions.length}
              onPress={() => apply(review.change)} />
            <Button label="Back" variant="ghost" disabled={disabled} onPress={() => { setFocusSearchOnMount(true); setReview(null); setShown(PAGE_SIZE); }} />
          </View>
        </View>
      ) : (
        <View className="gap-3">
          <View accessibilityRole="radiogroup" accessibilityLabel="Merchant action" className="flex-row gap-2"
            {...(Platform.OS === 'web' ? { onKeyDown: moveInlineRadio } : {})}>
            {([['set', 'Set merchant'], ['clear', 'Clear merchant']] as const).map(([value, label]) => {
              const checked = mode === value;
              const webDisabled = Platform.OS === 'web' && disabled;
              return (
                <Pressable key={value} accessibilityRole="radio" accessibilityState={{ checked, disabled: webDisabled }}
                  aria-checked={checked} disabled={webDisabled}
                  tabIndex={Platform.OS === 'web' ? (!webDisabled && checked ? 0 : -1) : undefined}
                  onPress={() => { setFocusSearchOnMount(false); setMode(value); setAttempted(false); }}
                  className={`min-h-11 flex-1 items-center justify-center rounded-xl border px-2 ${focus} ${checked
                    ? 'border-mint-600 bg-mint-50 dark:border-mint-700 dark:bg-mint-950'
                    : 'border-ink-200 hover:bg-ink-50 dark:border-ink-700 dark:hover:bg-ink-800'}`}>
                  <Text className="text-center text-sm font-semibold text-ink-900 dark:text-ink-50">{label}</Text>
                </Pressable>
              );
            })}
          </View>
          {mode === 'clear' ? (
            <>
              <Text className={detail}>The selected transactions will display their descriptions in place of an assigned merchant.</Text>
              <Button label="Review clear" disabled={disabled} onPress={() => choose({ kind: 'clear' })} />
            </>
          ) : (
            <>
              <Field label="Merchant name" placeholder="Search or enter a name" value={search}
                onChangeText={(next) => { setSearch(next); setAttempted(false); setShown(PAGE_SIZE); }}
                autoFocus={Platform.OS === 'web' && focusSearchOnMount} editable={!disabled}
                autoComplete="off" maxLength={100} onSubmitEditing={useTypedName}
                error={attempted && !cleaned ? 'Enter a merchant name of up to 80 characters.' : undefined} />
              {catalog.isPending ? <Skeleton className="h-20" rounded="xl" /> : catalog.isError ? (
                <ErrorNotice message="Could not load this account’s merchants." onRetry={() => { void catalog.refetch(); }} />
              ) : matches.length ? (
                <View className="gap-1.5">
                  {matches.slice(0, shown).map(({ id, name }) => <LedgerActionChoice key={id} label={name}
                    disabled={disabled} onPress={() => choose({ kind: 'existing', id, name })} />)}
                  {matches.length > shown ? <Button label="Show more merchants" variant="ghost" className="self-start"
                    onPress={() => setShown((count) => count + PAGE_SIZE)} /> : null}
                </View>
              ) : <Text className={detail}>No matching merchants on this account.</Text>}
              {search.trim() ? <Button label={matchingName ? 'Review merchant' : 'Review typed name'}
                variant="secondary" disabled={disabled || !catalog.isSuccess} onPress={useTypedName} /> : null}
            </>
          )}
        </View>
      )}
    </LedgerActionDialog>
  );
}
