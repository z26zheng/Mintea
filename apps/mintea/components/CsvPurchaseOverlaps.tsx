import { useLayoutEffect, useRef, useState } from 'react';
import { Platform, Pressable, Text, View } from 'react-native';
import { useIsFocused, useNavigation } from 'expo-router';
import { onlineManager, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  accountsQuery, addBillDays, fetchCsvPurchaseOverlaps, formatFullDate, hideCsvPurchaseOverlap, isValidIsoDate, ledgerBulkMessage,
  undoLedgerBulkChange, type AccountRow, type AccountVisibility, type CsvOverlapEntry, type CsvPurchaseOverlap, type DateRange,
  type MinteaClient,
} from '@mintea/core';

import { AccountPicker } from './AccountPicker';
import { accountChoiceLabel, type AccountQualifiers } from '../lib/accountDisambiguation';
import { moveInlineRadio } from '../lib/choiceKeyboard';
import { useAuth } from '../lib/auth';
import { BillDateInput } from './BillDateInput';
import { TransactionAmount } from './TransactionAmount';
import { Button, Card, ErrorNotice } from './ui';

const detail = 'text-sm leading-5 text-ink-600 dark:text-ink-300 web:[overflow-wrap:anywhere]';
const sourceLabel = { bank: 'Bank posting', manual: 'Recorded in Mintea', other: 'Other ledger entry' };
const evidenceLabel = {
  'same-date': 'Same date, original description and amount.',
  'authorization-date': 'Same original description and amount. The earlier date matches the bank authorization.',
  'nearby-bank-posting': 'Same original description and amount. The bank posted within seven days of the other entry.',
  'card-payment': 'Matching credit amounts and related dates. Review both descriptions to check whether this was one card payment.',
};
const hideAudience = {
  private: 'Private account. Hiding this entry affects only your Activity and reports.',
  family: 'Family account. Hiding this entry affects Activity and reports for everyone who can see the account.',
};
const undoAudience = {
  private: 'Undo restores this entry for you.',
  family: 'Undo restores this entry for everyone who can see this Family account.',
};
const pageSize = 5;

type Search = { accountId: string; range: DateRange; scope: string };
type Review = { search: Search; pair: CsvPurchaseOverlap; checkedAt: number; extraId: string | null };
type Receipt = { id: string; scope: string; visibility: AccountVisibility };
type OverlapResults = Awaited<ReturnType<typeof fetchCsvPurchaseOverlaps>>;
type Action = { kind: 'hide'; review: Review; keep: CsvOverlapEntry; extra: CsvOverlapEntry }
  | { kind: 'undo'; receipt: Receipt };

function pairKey(pair: CsvPurchaseOverlap) {
  return pair.entries.map(({ id, updated_at }) => `${id}:${updated_at}`).join('/');
}

function accountScope(account: AccountRow | undefined) {
  return account ? JSON.stringify([account.id, account.owner_user_id, account.household_id, account.currency, account.visibility,
    account.type, account.subtype, account.is_asset, account.is_manual, account.plaid_item_id, account.plaid_account_id, account.is_hidden,
    account.deleted_at, account.merged_into_account_id]) : null;
}

export function CsvPurchaseOverlaps({
  client, readerId, householdId, accounts, suggestedAccountId, today, disabled, openTransaction, qualifiers,
}: {
  client: MinteaClient;
  readerId: string;
  householdId: string;
  accounts: AccountRow[];
  qualifiers?: AccountQualifiers;
  suggestedAccountId?: string;
  today: string;
  disabled: boolean;
  openTransaction: (id: string) => void;
}) {
  const cache = useQueryClient();
  const { isCurrentSession } = useAuth();
  const focused = useIsFocused();
  const navigation = useNavigation();
  const [open, setOpen] = useState(false);
  const [picking, setPicking] = useState(false);
  const [accountId, setAccountId] = useState<string | undefined>();
  const [dates, setDates] = useState<DateRange | null>(null);
  const [requested, setRequested] = useState<Search | null>(null);
  const [review, setReview] = useState<Review | null>(null);
  const [limit, setLimit] = useState(pageSize);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const active = useRef<{ scope: string; review: Review | null; receipt: Receipt | null } | null>(null);
  const eligibleAccounts = accounts.filter((account) => account.owner_user_id === readerId && account.household_id === householdId &&
    !account.is_hidden && !account.deleted_at && !account.merged_into_account_id && account.type !== 'real_estate');
  const account = eligibleAccounts.find(({ id }) => id === (accountId ?? suggestedAccountId))
    ?? (eligibleAccounts.length === 1 ? eligibleAccounts[0] : undefined);
  const range = dates ?? { start: addBillDays(today, -89), end: today };
  const validDates = isValidIsoDate(range.start) && isValidIsoDate(range.end)
    && range.start >= '1900-01-01' && range.end >= range.start
    && Date.parse(range.end) - Date.parse(range.start) <= 92 * 86_400_000;
  const selectedScope = account?.visibility === 'private' || account?.visibility === 'family' ? accountScope(account) : null;
  const scope = JSON.stringify([readerId, householdId, selectedScope, range.start, range.end]);
  // The import screen owns the account fetch. Watch the same cache entry so a
  // refresh suspends confirmation before updated account props arrive.
  const accountQuery = accountsQuery(client);
  const accountState = useQuery({ ...accountQuery, enabled: false });
  const accountMatches = (rows?: AccountRow[]) => selectedScope !== null &&
    accountScope(rows?.find(({ id }) => id === account?.id)) === selectedScope;
  const accountReady = accountState.isSuccess && accountState.fetchStatus === 'idle' && !accountState.isPlaceholderData &&
    accountMatches(accountState.data);
  const search = requested?.scope === scope ? requested : null;
  const queryKey = ['csv-purchase-overlaps', readerId, householdId, search] as const;
  const results = useQuery({
    queryKey,
    enabled: open && focused && !!search && accountReady && !disabled,
    retry: false,
    staleTime: 0,
    gcTime: 0,
    queryFn: ({ signal }) => fetchCsvPurchaseOverlaps(client, search!.accountId, search!.range, signal),
  });
  const verified = open && focused && !disabled && accountReady && !!search && results.isSuccess &&
    results.fetchStatus === 'idle' && !results.isPlaceholderData;
  const visibilityChanged = verified && (results.data?.pairs ?? []).some(({ accountVisibility }) => accountVisibility !== account?.visibility);
  const linked = !account?.is_manual && !!account?.plaid_item_id && !!account.plaid_account_id;
  const linkedCard = linked && account?.type === 'credit' && !account.is_asset;
  const linkedDepository = linked && account?.type === 'depository' && account.is_asset &&
    (account.subtype === 'checking' || account.subtype === 'savings');
  const pairs = verified && !visibilityChanged ? (results.data?.pairs ?? []).filter(({ entries: [entry], evidence }) =>
    entry.currency === account?.currency && (entry.amount_cents < 0 || linkedCard ||
      (linkedDepository && (evidence === 'same-date' || evidence === 'authorization-date')))) : [];
  const liveReview = verified && review?.search === search && review.checkedAt === results.dataUpdatedAt && pairs.includes(review.pair)
    ? review : null;
  const liveReceipt = focused && !disabled && accountReady && !visibilityChanged && receipt?.scope === scope &&
    receipt.visibility === account?.visibility ? receipt : null;
  useLayoutEffect(() => {
    active.current = { scope, review: liveReview, receipt: liveReceipt };
    if (review && !liveReview) setReview(null);
    if (receipt && visibilityChanged) setReceipt(null);
    return () => { active.current = null; };
  });
  useLayoutEffect(() => {
    setRequested(null);
    setReceipt(null);
    setMessage(null);
    setError(null);
  }, [scope]);

  async function invalidate(refreshAccounts = false) {
    const keys = ['csv-purchase-overlaps', 'transactions', 'reports', 'budget', 'financial-chart', 'notifications'];
    if (refreshAccounts) keys.push('accounts');
    await Promise.all(keys.map((key) => cache.invalidateQueries({ queryKey: [key] })));
  }

  const mutation = useMutation({
    networkMode: 'always',
    gcTime: 0,
    mutationFn: async (action: Action) => {
      if (!isCurrentSession()) throw new Error('Your sign-in changed.');
      return action.kind === 'hide'
        ? hideCsvPurchaseOverlap(client, action.review.search.accountId, action.review.search.range, action.keep, action.extra,
          action.review.pair.accountVisibility)
        : undoLedgerBulkChange(client, action.receipt.id);
    },
    onSuccess: async (result, action) => {
      if (!isCurrentSession()) return;
      const actionScope = action.kind === 'hide' ? action.review.search.scope : action.receipt.scope;
      if (active.current?.scope !== actionScope) { await invalidate(); return; }
      if (action.kind === 'hide' && typeof result === 'string') {
        setReceipt({ id: result, scope: actionScope, visibility: action.review.pair.accountVisibility });
        setMessage('Extra entry hidden from reports. You can also restore it from Hidden in Activity.');
      } else if (typeof result !== 'string') {
        setReceipt(null);
        setMessage(ledgerBulkMessage('hide', result, true));
      }
      await invalidate();
    },
    onError: async (caught, action) => {
      if (!isCurrentSession()) return;
      const code = (caught as { code?: string }).code;
      const stale = code === '40001' || code === '42501';
      const actionScope = action.kind === 'hide' ? action.review.search.scope : action.receipt.scope;
      if (active.current?.scope !== actionScope) { await invalidate(stale); return; }
      setMessage(null);
      if (stale) setReceipt(null);
      if (action.kind === 'undo') {
        setError(stale ? 'Undo is no longer available. Review the entry in Hidden.'
          : 'Could not confirm Undo. Try again to check its result.');
      } else if (stale) {
        setError('The pair or account sharing may have changed. Check for overlaps again.');
      } else setError('Could not confirm the update. Check the refreshed results and Hidden in Activity before trying again.');
      await invalidate(stale);
    },
    onSettled: () => { inFlight.current = false; },
  });
  const busy = disabled || mutation.isPending;

  function resetDecision() {
    if (active.current) active.current.review = null;
    setReview(null);
  }

  function changeRange(next: DateRange) {
    active.current = null;
    resetDecision();
    setDates(next);
  }

  function submit(action: Action) {
    if (busy || inFlight.current || !navigation.isFocused() || !isCurrentSession() || active.current?.scope !== scope) return;
    const latestAccount = cache.getQueryState<AccountRow[]>(accountQuery.queryKey);
    if (latestAccount?.status !== 'success' || latestAccount.fetchStatus !== 'idle' || !accountMatches(latestAccount.data)) return;
    if (action.kind === 'hide') {
      const latest = cache.getQueryState<OverlapResults>(queryKey);
      if (active.current.review !== action.review || action.extra.id !== action.review.extraId || action.extra.source === 'bank' ||
          latest?.status !== 'success' || latest.fetchStatus !== 'idle' || latest.dataUpdatedAt !== action.review.checkedAt ||
          action.review.pair.accountVisibility !== account?.visibility || !latest.data?.pairs.includes(action.review.pair)) return;
    } else if (active.current.receipt !== action.receipt) return;
    if (!onlineManager.isOnline()) {
      setError('Reconnect before updating these entries.');
      return;
    }
    inFlight.current = true;
    setError(null);
    resetDecision();
    mutation.mutate(action);
  }

  return (
    <Card className="gap-3 p-5">
      <Text accessibilityRole="header" aria-level={2} className="text-base font-semibold text-ink-900 dark:text-ink-50">Review transaction overlaps</Text>
      <Text className={detail}>Compare entries already in your ledger, including purchases, card credits, and deposits or refunds in linked checking and savings.</Text>
      {!open ? <Button label="Review overlaps" variant="secondary" className="self-start" disabled={disabled} onPress={() => setOpen(true)} /> : (
        <>
          <View className="flex-row flex-wrap gap-2">
            <Button label={account ? `Account: ${accountChoiceLabel(account, qualifiers)}` : 'Choose account to review'} variant="secondary"
              disabled={busy || !eligibleAccounts.length} onPress={() => setPicking(true)} />
            <Button label="Close overlap review" variant="ghost" disabled={busy} onPress={() => { resetDecision(); setOpen(false); }} />
          </View>
          {accountState.isPaused ? <ErrorNotice message="Reconnect to verify account sharing." /> : null}
          {!eligibleAccounts.length ? <Text className={detail}>Choose an account you own to review its entries.</Text> : (
            <>
              <View className="gap-2 sm:flex-row">
                <View className="min-w-0 flex-1"><BillDateInput label="From date" value={range.start} today={today}
                  max={range.end} editable={!busy} onChange={(start) => changeRange({ ...range, start })} /></View>
                <View className="min-w-0 flex-1"><BillDateInput label="Through date" value={range.end} today={today}
                  min={range.start} editable={!busy} onChange={(end) => changeRange({ ...range, end })} /></View>
              </View>
              {!validDates ? <Text className={detail}>Choose a date range of up to 93 days.</Text> : null}
              {account && accountState.isFetching ? <Text accessibilityLiveRegion="polite" className={detail}>Checking account sharing…</Text> : null}
              <Button label="Check for overlaps" className="self-start" disabled={!accountReady || !validDates || busy}
                loading={!!search && results.isFetching} onPress={() => {
                  if (!account || !accountReady || !validDates || busy) return;
                  resetDecision();
                  setLimit(pageSize);
                  setError(null);
                  if (visibilityChanged) {
                    void cache.invalidateQueries({ queryKey: accountQuery.queryKey }).then(() =>
                      cache.invalidateQueries({ queryKey, exact: true }));
                  } else if (search) void results.refetch();
                  else setRequested({ accountId: account.id, range, scope });
                }} />
            </>
          )}
          {search && accountReady && results.isPaused ? <ErrorNotice message="Reconnect to check for overlaps." /> : null}
          {search && accountReady && results.isError && !results.isPaused ? <ErrorNotice message="Could not verify overlaps for this account."
            onRetry={busy ? undefined : () => { resetDecision(); void results.refetch(); }} /> : null}
          {visibilityChanged ? <ErrorNotice message="Account sharing changed while checking overlaps. Check again to refresh it." /> : null}
          {verified && !visibilityChanged && search && results.data ? (
            <>
              {!pairs.length ? <Text accessibilityLiveRegion="polite" className={detail}>No reviewable overlaps in these dates.</Text> : null}
              {pairs.slice(0, limit).map((pair) => {
                const selected = liveReview?.pair === pair ? liveReview : null;
                return <OverlapPair key={pairKey(pair)} pair={pair} depository={linkedDepository}
                  opened={!!selected} extraId={selected?.extraId ?? null}
                  busy={busy} openTransaction={(id) => {
                    if (selected && active.current?.review === selected && navigation.isFocused() && isCurrentSession()) openTransaction(id);
                  }}
                  review={() => setReview({ search, pair, checkedAt: results.dataUpdatedAt, extraId: null })}
                  cancel={resetDecision}
                  choose={(id) => { if (selected) setReview(current => current === selected ? { ...current, extraId: id } : current); }}
                  apply={(keep, extra) => { if (selected) submit({ kind: 'hide', review: selected, keep, extra }); }} />;
              })}
              {limit < pairs.length ? <Button label="Show more overlaps" variant="ghost"
                onPress={() => setLimit((count) => count + pageSize)} /> : null}
              {results.data.limited ? <Text className={detail}>Showing up to 50 pairs. Narrow the dates to check more.</Text> : null}
            </>
          ) : null}
        </>
      )}
      {message ? <Text accessibilityLiveRegion="polite" className={detail}>{message}</Text> : null}
      {error ? <ErrorNotice message={error} /> : null}
      {liveReceipt ? (
        <View className="gap-2">
          <Text className={detail}>{undoAudience[liveReceipt.visibility]}</Text>
          <Button label="Undo hide" variant="secondary" className="self-start" disabled={busy}
            onPress={() => submit({ kind: 'undo', receipt: liveReceipt })} />
        </View>
      ) : null}
      <AccountPicker visible={picking} accounts={eligibleAccounts} selectedId={account?.id} qualifiers={qualifiers}
        subtitle="Choose an account you own" onClose={() => setPicking(false)} onSelect={(next) => {
          if (inFlight.current || !navigation.isFocused() || !isCurrentSession()) return;
          active.current = null;
          setAccountId(next.id);
          setRequested(null);
          resetDecision();
        }} />
    </Card>
  );
}

function OverlapPair({ pair, depository, opened, extraId, busy, review, cancel, choose, apply, openTransaction }: {
  pair: CsvPurchaseOverlap;
  depository: boolean;
  opened: boolean;
  extraId: string | null;
  busy: boolean;
  review: () => void;
  cancel: () => void;
  choose: (id: string) => void;
  apply: (keep: CsvOverlapEntry, extra: CsvOverlapEntry) => void;
  openTransaction: (id: string) => void;
}) {
  const [first, second] = pair.entries;
  const extra = pair.entries.find(({ id, source }) => id === extraId && source !== 'bank');
  const keep = extra?.id === first.id ? second : first;
  const tabStop = extra ?? pair.entries.find(({ source }) => source !== 'bank');
  const bankPair = pair.entries.some(({ source }) => source === 'bank');
  const credit = first.amount_cents > 0;
  const kind = depository ? 'deposit or refund' : pair.evidence === 'card-payment' ? 'card payment' : 'refund or credit';
  return (
    <View className="gap-2 rounded-xl border border-ink-200 p-3 dark:border-ink-800">
      <View className="flex-row flex-wrap items-start justify-between gap-2">
        <Text className="min-w-0 flex-1 text-sm font-semibold text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">
          {credit ? `Possible duplicate ${kind}` : first.description}
        </Text>
        <TransactionAmount cents={first.amount_cents} currency={first.currency} size="sm" accent={false} />
      </View>
      <Text className={detail}>{credit && pair.evidence === 'authorization-date'
        ? 'Matching original descriptions and amounts. The other entry’s date matches the bank authorization.'
        : evidenceLabel[pair.evidence]}</Text>
      {!opened ? <Button label="Compare entries" variant="secondary" className="self-start" disabled={busy} onPress={review} /> : (
        <>
          <Text className={detail}>{credit ? `The bank posting stays visible. ${depository
            ? 'Check your statement and hide the other entry only if it is the same deposit or refund.'
            : `Hide the other entry only if both describe the same ${kind}.`}`
            : bankPair ? 'The bank posting stays visible. Choose the other entry only if both represent the same purchase.'
            : 'If both entries represent the same purchase, select the one to hide.'} Hidden entries keep their edits and attachments.</Text>
          {credit ? <Text className={detail}>
            Reports will use the bank entry’s category. Check it before hiding the other entry. Categories and notes won’t move.
          </Text> : null}
          <Text className={detail}>{hideAudience[pair.accountVisibility]}</Text>
          <View accessibilityRole="radiogroup" accessibilityLabel="Entry to hide" className="gap-2"
            {...(Platform.OS === 'web' ? { onKeyDown: moveInlineRadio } : {})}>
            {pair.entries.map((entry, index) => (
              <View key={entry.id} className="gap-1 rounded-lg bg-ink-50 p-3 dark:bg-ink-950">
                <View className="flex-row flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
                  <Text className="min-w-0 max-w-full shrink font-semibold text-ink-900 dark:text-ink-50">
                    {sourceLabel[entry.source]} · {formatFullDate(entry.date)}
                  </Text>
                  {credit ? <TransactionAmount cents={entry.amount_cents} currency={entry.currency} size="sm" accent={false} /> : null}
                </View>
                <Text className={detail}>{entry.description}</Text>
                {entry.original_description && entry.original_description !== entry.description ? (
                  <Text className={detail}>Original description · {entry.original_description}</Text>
                ) : null}
                {entry.authorized_date ? <Text className={detail}>Authorized {formatFullDate(entry.authorized_date)}</Text> : null}
                <Text className={detail}>{[entry.category ?? 'Uncategorized', entry.has_note ? 'Has note' : null,
                  entry.tag_count ? `${entry.tag_count} ${entry.tag_count === 1 ? 'tag' : 'tags'}` : null].filter(Boolean).join(' · ')}</Text>
                <Text className={detail}>Added {formatFullDate(entry.created_at.slice(0, 10))}</Text>
                <View className="flex-row flex-wrap items-center gap-2">
                  <Button label={`Open entry ${index + 1}`} variant="ghost" disabled={busy} onPress={() => openTransaction(entry.id)} />
                  {entry.source !== 'bank' ? <Pressable accessibilityRole="radio"
                    aria-checked={extraId === entry.id}
                    accessibilityLabel={`Select entry ${index + 1} to hide`} accessibilityState={{ checked: extraId === entry.id, disabled: busy }}
                    tabIndex={Platform.OS === 'web' ? (!busy && entry === tabStop ? 0 : -1) : undefined}
                    disabled={busy} onPress={() => choose(entry.id)}
                    className={`min-h-11 min-w-11 android:min-h-12 android:min-w-12 max-w-full justify-center rounded-lg border px-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500 ${extraId === entry.id
                      ? 'border-mint-400 bg-mint-100 dark:border-mint-800 dark:bg-mint-950' : 'border-ink-200 dark:border-ink-700'}`}>
                    <Text className="text-sm font-medium text-ink-900 dark:text-ink-50">{extraId === entry.id ? 'Selected to hide' : 'Select to hide'}</Text>
                  </Pressable> : null}
                </View>
              </View>
            ))}
          </View>
          <View className="flex-row flex-wrap gap-2">
            <Button label="Hide selected extra entry" disabled={busy || !extra} onPress={() => { if (extra) apply(keep, extra); }} />
            <Button label="Cancel" variant="ghost" disabled={busy} onPress={cancel} />
          </View>
        </>
      )}
    </View>
  );
}
