import { useRef, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { onlineManager, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  addBillDays, fetchCsvPurchaseOverlaps, formatFullDate, hideCsvPurchaseOverlap, isValidIsoDate, ledgerBulkMessage,
  undoLedgerBulkChange, type AccountRow, type CsvOverlapEntry, type CsvPurchaseOverlap, type DateRange, type MinteaClient,
} from '@mintea/core';

import { AccountPicker } from './AccountPicker';
import { accountChoiceLabel, type AccountQualifiers } from '../lib/accountDisambiguation';
import { BillDateInput } from './BillDateInput';
import { TransactionAmount } from './TransactionAmount';
import { Button, Card, ErrorNotice } from './ui';

const detail = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const sourceLabel = { bank: 'Bank posting', manual: 'Recorded in Mintea', other: 'Other ledger entry' };
const evidenceLabel = {
  'same-date': 'Same date, original description and amount.',
  'authorization-date': 'Same original description and amount. The earlier date matches the bank authorization.',
  'nearby-bank-posting': 'Same original description and amount. The bank posted within seven days of the other entry.',
};
const pageSize = 5;

type Search = { accountId: string; range: DateRange };
type Decision = { search: Search; keep: CsvOverlapEntry; extra: CsvOverlapEntry };

function pairKey(pair: CsvPurchaseOverlap) {
  return pair.entries.map(({ id, updated_at }) => `${id}:${updated_at}`).join('/');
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
  const [open, setOpen] = useState(false);
  const [picking, setPicking] = useState(false);
  const [accountId, setAccountId] = useState<string | undefined>();
  const [dates, setDates] = useState<DateRange | null>(null);
  const [requested, setRequested] = useState<Search | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [extraId, setExtraId] = useState<string | null>(null);
  const [limit, setLimit] = useState(pageSize);
  const [receipt, setReceipt] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const eligibleAccounts = accounts.filter((account) => account.owner_user_id === readerId && !account.is_hidden);
  const account = eligibleAccounts.find(({ id }) => id === (accountId ?? suggestedAccountId))
    ?? (eligibleAccounts.length === 1 ? eligibleAccounts[0] : undefined);
  const range = dates ?? { start: addBillDays(today, -89), end: today };
  const validDates = isValidIsoDate(range.start) && isValidIsoDate(range.end)
    && range.start >= '1900-01-01' && range.end >= range.start
    && Date.parse(range.end) - Date.parse(range.start) <= 92 * 86_400_000;
  const search = requested && requested.accountId === account?.id && requested.range.start === range.start
    && requested.range.end === range.end ? requested : null;
  const results = useQuery({
    queryKey: ['csv-purchase-overlaps', readerId, householdId, search],
    enabled: open && !!search && !disabled,
    retry: false,
    staleTime: 0,
    gcTime: 0,
    queryFn: ({ signal }) => fetchCsvPurchaseOverlaps(client, search!.accountId, search!.range, signal),
  });

  async function invalidate() {
    await Promise.all(['csv-purchase-overlaps', 'transactions', 'reports', 'budget', 'financial-chart', 'notifications']
      .map((key) => cache.invalidateQueries({ queryKey: [key] })));
  }

  const mutation = useMutation({
    networkMode: 'always',
    gcTime: 0,
    mutationFn: async (action: { kind: 'hide'; decision: Decision } | { kind: 'undo'; undoId: string }) => action.kind === 'hide'
      ? hideCsvPurchaseOverlap(client, action.decision.search.accountId, action.decision.search.range,
        action.decision.keep, action.decision.extra)
      : undoLedgerBulkChange(client, action.undoId),
    onSuccess: async (result) => {
      if (typeof result === 'string') {
        setReceipt(result);
        setMessage('Extra entry hidden from reports. You can also restore it from Hidden in Activity.');
      } else {
        setReceipt(null);
        setMessage(ledgerBulkMessage('hide', result, true));
      }
      await invalidate();
    },
    onError: async (caught, action) => {
      const code = (caught as { code?: string }).code;
      if (action.kind === 'undo') {
        if (code === '40001' || code === '42501') {
          setReceipt(null);
          setError('Undo is no longer available. Review the entry in Hidden.');
        } else setError('Could not confirm Undo. Try again to check its result.');
      } else if (code === '40001' || code === '42501') {
        setError('The pair changed or is unavailable. Check the refreshed evidence before deciding.');
      } else setError('Could not confirm the update. Check the refreshed results and Hidden in Activity before trying again.');
      await invalidate();
    },
    onSettled: () => { inFlight.current = false; },
  });
  const busy = disabled || mutation.isPending;

  function resetDecision() {
    setExpanded(null);
    setExtraId(null);
  }

  function submit(action: Parameters<typeof mutation.mutate>[0]) {
    if (busy || inFlight.current) return;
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
      <Text accessibilityRole="header" aria-level={2} className="text-base font-semibold text-ink-900 dark:text-ink-50">Review purchase overlaps</Text>
      <Text className={detail}>Compare entries already in your ledger, including purchases the bank posted after an import.</Text>
      {!open ? <Button label="Review overlaps" variant="secondary" className="self-start" disabled={disabled} onPress={() => setOpen(true)} /> : (
        <>
          <View className="flex-row flex-wrap gap-2">
            <Button label={account ? `Account: ${accountChoiceLabel(account, qualifiers)}` : 'Choose account to review'} variant="secondary"
              disabled={busy || !eligibleAccounts.length} onPress={() => setPicking(true)} />
            <Button label="Close overlap review" variant="ghost" disabled={busy} onPress={() => { resetDecision(); setOpen(false); }} />
          </View>
          {!eligibleAccounts.length ? <Text className={detail}>Choose an account you own to review its entries.</Text> : (
            <>
              <View className="gap-2 sm:flex-row">
                <View className="min-w-0 flex-1"><BillDateInput label="From date" value={range.start} today={today}
                  max={range.end} editable={!busy} onChange={(start) => { setDates({ ...range, start }); resetDecision(); }} /></View>
                <View className="min-w-0 flex-1"><BillDateInput label="Through date" value={range.end} today={today}
                  min={range.start} editable={!busy} onChange={(end) => { setDates({ ...range, end }); resetDecision(); }} /></View>
              </View>
              {!validDates ? <Text className={detail}>Choose a date range of up to 93 days.</Text> : null}
              <Button label="Check for overlaps" className="self-start" disabled={!account || !validDates || busy}
                loading={!!search && results.isFetching} onPress={() => {
                  if (!account || !validDates || busy) return;
                  resetDecision();
                  setLimit(pageSize);
                  setError(null);
                  if (search) void results.refetch();
                  else setRequested({ accountId: account.id, range });
                }} />
            </>
          )}
          {search && results.isPaused ? <ErrorNotice message="Reconnect to check for overlaps." /> : null}
          {search && results.isError && !results.isPaused ? <ErrorNotice message="Could not verify overlaps for this account."
            onRetry={disabled ? undefined : () => { void results.refetch(); }} /> : null}
          {search && results.isSuccess && !results.isFetching && !results.isPaused ? (
            <>
              {!results.data.pairs.length ? <Text accessibilityLiveRegion="polite" className={detail}>No reviewable purchase overlaps in these dates.</Text> : null}
              {results.data.pairs.slice(0, limit).map((pair) => {
                const key = pairKey(pair);
                return <OverlapPair key={key} pair={pair} opened={expanded === key} extraId={extraId}
                  busy={busy} openTransaction={openTransaction}
                  review={() => { setExpanded(key); setExtraId(null); }} cancel={resetDecision} choose={setExtraId}
                  apply={(keep, extra) => submit({ kind: 'hide', decision: { search, keep, extra } })} />;
              })}
              {limit < results.data.pairs.length ? <Button label="Show more overlaps" variant="ghost"
                onPress={() => setLimit((count) => count + pageSize)} /> : null}
              {results.data.limited ? <Text className={detail}>Showing up to 50 pairs. Narrow the dates to check more.</Text> : null}
            </>
          ) : null}
        </>
      )}
      {message ? <Text accessibilityLiveRegion="polite" className={detail}>{message}</Text> : null}
      {error ? <ErrorNotice message={error} /> : null}
      {receipt ? <Button label="Undo hide" variant="secondary" className="self-start" disabled={busy}
        onPress={() => submit({ kind: 'undo', undoId: receipt })} /> : null}
      <AccountPicker visible={picking} accounts={eligibleAccounts} selectedId={account?.id} qualifiers={qualifiers}
        subtitle="Choose an account you own" onClose={() => setPicking(false)} onSelect={(next) => {
          if (inFlight.current) return;
          setAccountId(next.id);
          setRequested(null);
          resetDecision();
        }} />
    </Card>
  );
}

function OverlapPair({ pair, opened, extraId, busy, review, cancel, choose, apply, openTransaction }: {
  pair: CsvPurchaseOverlap;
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
  const bankPair = pair.entries.some(({ source }) => source === 'bank');
  return (
    <View className="gap-2 rounded-xl border border-ink-200 p-3 dark:border-ink-800">
      <View className="flex-row flex-wrap items-start justify-between gap-2">
        <Text className="min-w-0 flex-1 text-sm font-semibold text-ink-900 dark:text-ink-50">{first.description}</Text>
        <TransactionAmount cents={first.amount_cents} currency={first.currency} size="sm" accent={false} />
      </View>
      <Text className={detail}>{evidenceLabel[pair.evidence]}</Text>
      {!opened ? <Button label="Compare entries" variant="secondary" className="self-start" disabled={busy} onPress={review} /> : (
        <>
          <Text className={detail}>{bankPair ? 'The bank posting stays visible. Choose the other entry only if both represent the same purchase.'
            : 'If both entries represent the same purchase, select the one to hide.'} Hidden entries keep their edits and attachments.</Text>
          {pair.entries.map((entry, index) => (
            <View key={entry.id} className="gap-1 rounded-lg bg-ink-50 p-3 dark:bg-ink-950">
              <Text className="font-semibold text-ink-900 dark:text-ink-50">{sourceLabel[entry.source]} · {formatFullDate(entry.date)}</Text>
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
                  disabled={busy} onPress={() => choose(entry.id)}
                  className={`min-h-11 justify-center rounded-lg border px-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500 ${extraId === entry.id
                    ? 'border-mint-400 bg-mint-100 dark:border-mint-800 dark:bg-mint-950' : 'border-ink-200 dark:border-ink-700'}`}>
                  <Text className="text-sm font-medium text-ink-900 dark:text-ink-50">{extraId === entry.id ? 'Selected to hide' : 'Select to hide'}</Text>
                </Pressable> : null}
              </View>
            </View>
          ))}
          <View className="flex-row flex-wrap gap-2">
            <Button label="Hide selected extra entry" disabled={busy || !extra} onPress={() => { if (extra) apply(keep, extra); }} />
            <Button label="Cancel" variant="ghost" disabled={busy} onPress={cancel} />
          </View>
        </>
      )}
    </View>
  );
}
