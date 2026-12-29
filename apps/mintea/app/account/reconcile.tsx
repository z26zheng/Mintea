import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, Keyboard, Platform, Pressable, ScrollView, Text, View, type TextInput } from 'react-native';
import { useIsFocused, useLocalSearchParams } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import {
  accountsQuery, addBillDays, canExcludeStatementDuplicate, canReconcileManualAccount, filterStatementRows, formatFullDate, formatShortDate,
  formatStatementCents, isStatementDate, isStatementDuplicateExcluded, parseManualAccountAmount, readStatementLedger,
  profileQuery, statementComparison, statementMovementCents, type AccountRow, type DateRange, type StatementBalances,
  type StatementLedgerRow, type StatementRowFilter,
} from '@mintea/core';

import { DateInput } from '../../components/DateInput';
import { RequireAuth } from '../../components/RequireAuth';
import { Button, Card, EmptyState, ErrorNotice, Field, Loading, ModalHeader, Screen } from '../../components/ui';
import { accountChoiceLabel } from '../../lib/accountDisambiguation';
import { useAuth } from '../../lib/auth';
import { normalizeOpeningBalance } from '../../lib/manualAccountEntry';
import { useConfirmedAccountQualifiers, type AccountLabelQuery } from '../../lib/useAccountDisambiguation';
import { useReportingDate } from '../../lib/useReportingDate';
import { useRouteModal } from '../../lib/routeModal';
import { useDraftExit } from '../../components/useDraftExit';
import { useDismiss } from '../../lib/useDismiss';
import { useInlineFocus } from '../../lib/useInlineFocus';

const detail = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const heading = 'text-lg font-semibold text-ink-900 dark:text-ink-50';
const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-500';
const PAGE_SIZE = 25;
const FILTERS: { value: StatementRowFilter; label: string }[] = [
  { value: 'all', label: 'All' }, { value: 'posted', label: 'Posted' }, { value: 'pending', label: 'Pending' },
  { value: 'hidden', label: 'Hidden' }, { value: 'transfers', label: 'Linked transfers' },
  { value: 'otherCurrency', label: 'Other currency' },
];

type Draft = { start: string; end: string; opening: string; ending: string };
type ReviewRequest = { range: DateRange; balances: StatementBalances };
type ReviewResult = { request: ReviewRequest; rows: StatementLedgerRow[] } | { request: ReviewRequest; error: string };
const NO_DUPLICATE_EXCLUSIONS = { revisions: new Map<string, string>(), invalidated: false };

function StatementReview({ account, accounts, viewerId }: {
  account: AccountRow; accounts: AccountLabelQuery<readonly AccountRow[]>; viewerId: string;
}) {
  const { client } = useAuth();
  const focused = useIsFocused();
  const dismiss = useDismiss('/(tabs)/accounts');
  const openModal = useRouteModal();
  const scroll = useRef<ScrollView>(null);
  const startInput = useRef<TextInput>(null);
  const endInput = useRef<TextInput>(null);
  const openingInput = useRef<TextInput>(null);
  const endingInput = useRef<TextInput>(null);
  const reviewHeading = useRef<Text>(null);
  const searchInput = useRef<TextInput>(null);
  const nextFocus = useRef<'edit' | 'result' | null>(null);
  const { request: requestDuplicateFocus, target: duplicateFocusTarget, cancel: cancelDuplicateFocus } = useInlineFocus();
  const [expanded, setExpanded] = useState(false);
  const [draft, setDraft] = useState<Draft>({ start: '', end: '', opening: '', ending: '' });
  const [attempted, setAttempted] = useState(false);
  const [request, setRequest] = useState<ReviewRequest | null>(null);
  const [result, setResult] = useState<ReviewResult | null>(null);
  const [duplicateReview, setDuplicateReview] = useState<StatementLedgerRow | null>(null);
  const [exclusions, setExclusions] = useState(NO_DUPLICATE_EXCLUSIONS);
  const [refreshing, setRefreshing] = useState(false);
  const [filter, setFilter] = useState<StatementRowFilter>('all');
  const [search, setSearch] = useState('');
  const [shown, setShown] = useState(PAGE_SIZE);
  const { currency, is_asset: isAsset } = account;
  const balanceLabel = isAsset ? 'balance' : 'amount owed';
  const profile = useQuery({ ...profileQuery(client), refetchOnMount: 'always', refetchOnWindowFocus: 'always' });
  const accountQualifiers = useConfirmedAccountQualifiers(accounts, profile, viewerId);
  const timezone = profile.isSuccess && profile.isFetchedAfterMount && !profile.isPaused &&
    profile.data.id === viewerId && profile.data.household_id === account.household_id ? profile.data.timezone : undefined;
  const observedDay = useReportingDate(timezone ?? 'UTC');
  const today = timezone ? observedDay : '';
  const thisMonth = today.slice(0, 7) + '-01';

  useEffect(() => {
    if (!focused || !timezone || !request) return;
    const controller = new AbortController();
    void readStatementLedger(client, account, viewerId, request.range, controller.signal)
      .then((rows) => {
        if (controller.signal.aborted) return;
        setExclusions((previous) => {
          if (!previous.revisions.size) return previous;
          const revisions = new Map(rows.filter((row) => isStatementDuplicateExcluded(row, previous.revisions))
            .map(({ id, updated_at }) => [id, updated_at]));
          return revisions.size === previous.revisions.size ? previous : { revisions, invalidated: true };
        });
        setResult({ request, rows });
        setRefreshing(false);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setResult({ request, error: error instanceof Error ? error.message : 'Could not check the statement.' });
        setRefreshing(false);
      });
    return () => controller.abort();
  }, [account, client, focused, request, timezone, viewerId]);

  const current = result && result.request === request ? result : null;
  const rows = current && 'rows' in current ? current.rows : null;
  const comparison = useMemo(() => rows && request ? statementComparison(rows, request.balances, currency, isAsset, exclusions.revisions) : null,
    [rows, request, currency, isAsset, exclusions.revisions]);
  const excludedCount = rows?.filter((row) => isStatementDuplicateExcluded(row, exclusions.revisions)).length ?? 0;
  const visible = useMemo(() => rows ? filterStatementRows(rows, filter, search, currency) : [],
    [rows, filter, search, currency]);
  const resultCount = rows && visible.length < rows.length
    ? `${visible.length.toLocaleString()} ${visible.length === 1 ? 'match' : 'matches'} · ${rows.length.toLocaleString()} total`
    : visible.length.toLocaleString();
  const checking = request !== null && (!current || refreshing);
  const startValid = isStatementDate(draft.start);
  const endValid = isStatementDate(draft.end);
  const reversed = startValid && endValid && draft.start > draft.end;
  const openingCents = parseManualAccountAmount(normalizeOpeningBalance(draft.opening));
  const endingCents = parseManualAccountAmount(normalizeOpeningBalance(draft.ending));

  // An inline focus request belongs to the currently displayed comparison and activity rows.
  useLayoutEffect(() => cancelDuplicateFocus, [account, cancelDuplicateFocus, checking, filter, focused, request, rows, search, today]);

  useEffect(() => {
    if (!focused || !today || !nextFocus.current || (request && !current)) return;
    const frame = requestAnimationFrame(() => {
      const mode = nextFocus.current;
      nextFocus.current = null;
      scroll.current?.scrollTo({ y: 0, animated: false });
      if (mode === 'edit') startInput.current?.focus();
      else if (reviewHeading.current) {
        if (Platform.OS === 'web') reviewHeading.current.focus();
        else AccessibilityInfo.sendAccessibilityEvent(reviewHeading.current, 'focus');
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [focused, current, request, today]);

  function resetFilters() {
    setFilter('all');
    setSearch('');
    setShown(PAGE_SIZE);
  }

  function edit(field: keyof Draft, value: string) {
    setDraft((prior) => ({ ...prior, [field]: value }));
    if (field === 'start' || field === 'end') resetFilters();
  }

  function setPeriod(previous: boolean) {
    if (!today) return;
    const end = previous ? addBillDays(thisMonth, -1) : today;
    setDraft((prior) => ({ ...prior, start: end.slice(0, 7) + '-01', end }));
    resetFilters();
    openingInput.current?.focus();
  }

  function editDetails() {
    nextFocus.current = 'edit';
    setRequest(null);
    setResult(null);
    setDuplicateReview(null);
    setExclusions(NO_DUPLICATE_EXCLUSIONS);
    setRefreshing(false);
    setAttempted(false);
  }

  function compare() {
    setAttempted(true);
    if (!today || checking) return;
    if (!startValid) { startInput.current?.focus(); return; }
    if (!endValid || reversed) { endInput.current?.focus(); return; }
    if (openingCents === null) { openingInput.current?.focus(); return; }
    if (endingCents === null) { endingInput.current?.focus(); return; }
    Keyboard.dismiss();
    nextFocus.current = 'result';
    setResult(null);
    setDuplicateReview(null);
    setRequest({ range: { start: draft.start, end: draft.end }, balances: { openingCents, endingCents } });
  }

  function confirmDuplicate(row: StatementLedgerRow) {
    if (!focused || !today || checking || duplicateReview !== row || !rows?.includes(row) || !canExcludeStatementDuplicate(row)) return;
    requestDuplicateFocus(`undo:${row.id}`);
    setExclusions((previous) => ({ ...previous, revisions: new Map(previous.revisions).set(row.id, row.updated_at) }));
    setDuplicateReview(null);
  }

  function reviewDuplicate(row: StatementLedgerRow) {
    if (!focused || !today || checking || !rows?.includes(row)) return;
    requestDuplicateFocus(`keep:${row.id}`);
    setDuplicateReview(row);
  }

  function keepDuplicate(row: StatementLedgerRow) {
    if (!focused || !today || duplicateReview !== row || !rows?.includes(row)) return;
    requestDuplicateFocus(checking ? 'activity-heading' : `review:${row.id}`);
    setDuplicateReview(null);
  }

  function undoDuplicate(row: StatementLedgerRow) {
    if (!focused || !today || checking || !rows?.includes(row) || !isStatementDuplicateExcluded(row, exclusions.revisions)) return;
    requestDuplicateFocus(`review:${row.id}`);
    setExclusions((previous) => {
      if (!isStatementDuplicateExcluded(row, previous.revisions)) return previous;
      const revisions = new Map(previous.revisions);
      revisions.delete(row.id);
      return { ...previous, revisions };
    });
  }

  const exit = useDraftExit({
    dirty: !rows && Boolean(draft.start || draft.end || draft.opening || draft.ending),
    dismiss,
    message: 'The statement dates and balances you entered will be cleared. Your account stays unchanged.',
    onSave: request || !today ? undefined : compare,
  });

  return (
    <>
      <ModalHeader title="Statement reconciliation" subtitle={accountChoiceLabel(account, accountQualifiers)} onClose={exit.close} />
      {exit.confirmation}
      <ScrollView ref={scroll} contentContainerClassName="gap-4 p-4 pb-16 sm:p-6" keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets={Platform.OS === 'ios'}>
        {!today ? (
          profile.isPaused ? <ErrorNotice message="Reconnect to check the household calendar." onRetry={() => void profile.refetch()} />
            : profile.isError || (profile.isFetchedAfterMount && !profile.isFetching)
              ? <ErrorNotice message="Could not verify the household calendar." onRetry={() => void profile.refetch()} />
              : <Loading label="Checking household calendar…" />
        ) : !request ? (
          <Card className="gap-3 p-4 sm:gap-4 sm:p-5">
            <Text className={detail}>Compare your statement with posted activity. These details stay here and won’t change your saved balance.</Text>
            {timezone ? (
              <View className="flex-row flex-wrap gap-2">
                {(['Last month', 'Month to date'] as const).map((label) => (
                  <Pressable key={label} accessibilityRole="button" onPress={() => setPeriod(label === 'Last month')}
                    className={`min-h-11 max-w-full justify-center rounded-xl bg-mint-50 px-2.5 hover:bg-mint-100 dark:bg-mint-950 dark:hover:bg-mint-900 ${focus}`}>
                    <Text className="text-sm font-semibold text-mint-800 dark:text-mint-200">{label}</Text>
                  </Pressable>
                ))}
              </View>
            ) : null}
            <View className="gap-3 sm:flex-row sm:items-start">
              <View className="min-w-0 flex-1">
                <DateInput ref={startInput} label="First statement date" value={draft.start} today={today} onChange={(value) => edit('start', value)}
                  returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => endInput.current?.focus()}
                  error={attempted && !startValid ? 'Enter a valid first date.' : undefined} />
              </View>
              <View className="min-w-0 flex-1">
                <DateInput ref={endInput} label="Last statement date" value={draft.end} today={today} onChange={(value) => edit('end', value)}
                  returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => openingInput.current?.focus()}
                  error={attempted && (!endValid || reversed) ? reversed ? 'Use the first date or a later date.' : 'Enter a valid last date.' : undefined} />
              </View>
            </View>
            <View className="gap-3 sm:flex-row sm:items-start">
              <Field ref={openingInput} label={`Opening ${balanceLabel} (${currency})`} description="Before the first day’s activity."
                returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => endingInput.current?.focus()}
                value={draft.opening} onChangeText={(value) => edit('opening', value)} keyboardType="numbers-and-punctuation"
                maxLength={24} className="min-w-0 flex-1" error={attempted && openingCents === null ? 'Enter a balance with up to two decimal places.' : undefined} />
              <Field ref={endingInput} label={`Closing ${balanceLabel} (${currency})`} description="After the last day’s activity."
                returnKeyType="done" submitBehavior="submit" onSubmitEditing={compare}
                value={draft.ending} onChangeText={(value) => edit('ending', value)} keyboardType="numbers-and-punctuation"
                maxLength={24} className="min-w-0 flex-1" error={attempted && endingCents === null ? 'Enter a balance with up to two decimal places.' : undefined} />
            </View>
            <Text className={detail}>{isAsset ? 'Use a minus sign for an overdraft.'
              : 'Enter a positive amount owed or a negative credit.'}</Text>
            <Button label="Compare statement" onPress={compare} />
          </Card>
        ) : !current ? (
          <Loading label="Checking ledger…" />
        ) : (
          <Card className="gap-3 p-4 sm:p-5">
            <View className="gap-0.5">
              <Text ref={reviewHeading} tabIndex={-1} accessibilityRole="header" aria-level={2} className={heading}>
                {refreshing ? 'Previous comparison' : 'Statement comparison'}
              </Text>
              <Text className={detail}>
                {formatShortDate(request.range.start)}{request.range.start.slice(0, 4) !== request.range.end.slice(0, 4)
                  ? `, ${request.range.start.slice(0, 4)}` : ''} – {formatShortDate(request.range.end)}, {request.range.end.slice(0, 4)}
              </Text>
            </View>
            {refreshing ? <Text role="status" accessibilityLiveRegion="polite" className={detail}>Checking for ledger changes…</Text> : null}
            {'error' in current ? <ErrorNotice message={current.error} /> : null}
            {comparison ? (
              <>
                {comparison.totals ? (
                  <>
                    <View className={`gap-1 rounded-2xl p-3 ${comparison.totals.differenceCents === 0n
                      ? 'bg-mint-50 dark:bg-mint-950' : 'bg-amber-50 dark:bg-amber-950/50'}`}>
                      <Text className="text-sm font-medium text-ink-800 dark:text-ink-100">Difference</Text>
                      <Text className="max-w-full text-2xl font-semibold tracking-tight tabular-nums text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">
                        {formatStatementCents(comparison.totals.differenceCents, currency, true)}
                      </Text>
                      <Text role="status" accessibilityLiveRegion="polite" className={detail}>
                        {comparison.totals.differenceCents === 0n ? 'The closing balances match.'
                          : isAsset ? `Your statement closes ${comparison.totals.differenceCents > 0n ? 'higher' : 'lower'} than expected.`
                            : `Your statement shows ${comparison.totals.differenceCents > 0n ? 'more' : 'less'} owed than expected.`}
                      </Text>
                    </View>
                    <View className="gap-2">
                      <BalanceLine label={`Opening ${balanceLabel}`} cents={BigInt(request.balances.openingCents)} currency={currency} />
                      <BalanceLine label={isAsset ? 'Posted activity' : 'Change in amount owed'} cents={comparison.totals.movementCents} currency={currency} signed />
                      <View className="gap-2 border-t border-ink-100 pt-2 dark:border-ink-800">
                        <BalanceLine label={isAsset ? 'Expected closing' : 'Expected amount owed'} cents={comparison.totals.expectedEndingCents} currency={currency} />
                        <BalanceLine label={isAsset ? 'Statement closing' : 'Statement amount owed'} cents={BigInt(request.balances.endingCents)} currency={currency} />
                      </View>
                    </View>
                  </>
                ) : (
                  <ErrorNotice message={`Posted entries in ${comparison.otherCurrencies.join(', ')} prevent a ${currency} comparison. Review Other currency below.`} />
                )}
                <View className="flex-row flex-wrap items-center justify-between gap-x-2">
                  <Text accessibilityLiveRegion="polite" className={detail}>
                    {comparison.postedCount.toLocaleString()} posted · {comparison.pendingCount.toLocaleString()} pending
                    {excludedCount ? ` · ${excludedCount.toLocaleString()} ${excludedCount === 1 ? 'duplicate' : 'duplicates'} excluded` : ''}
                  </Text>
                  <Pressable accessibilityRole="button" aria-expanded={expanded} accessibilityState={{ expanded }}
                    onPress={() => setExpanded(!expanded)} className={`min-h-11 justify-center rounded-lg px-1 ${focus}`}>
                    <Text className="text-sm font-semibold text-mint-800 dark:text-mint-200">{expanded ? 'Hide details' : 'What counts?'}</Text>
                  </Pressable>
                </View>
                {exclusions.invalidated ? <Text accessibilityLiveRegion="polite" className={detail}>
                  A previously excluded entry changed or was removed. Review the current activity before excluding it again.
                </Text> : null}
                {expanded ? <Text className={detail}>
                  Both dates count. Posted transfers and hidden entries count on this account. A split counts once at its full amount.
                  Use the Hidden filter to review possible duplicates. Each confirmed exclusion applies to this comparison.
                  Pending and removed entries are excluded. The difference is your statement closing amount minus the expected closing amount.
                </Text> : null}
              </>
            ) : null}
            <View className="flex-row flex-wrap gap-2">
              <Button label="Edit statement" variant="secondary" onPress={editDetails} />
              <Pressable accessibilityRole="button" accessibilityLabel="Refresh comparison" disabled={checking} onPress={compare}
                className={`min-h-11 justify-center rounded-xl px-2 hover:bg-mint-50 disabled:opacity-40 dark:hover:bg-mint-950 ${focus}`}>
                <Text className="text-sm font-semibold text-mint-800 dark:text-mint-200">Refresh</Text>
              </Pressable>
            </View>
          </Card>
        )}

        {rows ? (
          <Card className="gap-3 p-4 sm:p-5">
            <Text ref={duplicateFocusTarget('activity-heading')} tabIndex={-1} accessibilityRole="header" aria-level={2} className={heading}>
              Statement activity
            </Text>
            {!isAsset ? <Text className={detail}>Purchases increase the amount owed. Refunds and payments reduce it.</Text> : null}
            <Field ref={searchInput} label="Find a transaction" value={search} onChangeText={(value) => { setSearch(value); setShown(PAGE_SIZE); }}
              placeholder="Search descriptions" />
            <View role="group" accessibilityLabel="Filter statement activity" className="flex-row flex-wrap gap-2">
              {FILTERS.map(({ value, label }) => (
                <Pressable key={value} accessibilityRole="button" accessibilityState={{ selected: filter === value }}
                  aria-pressed={filter === value} onPress={() => { setFilter(value); setShown(PAGE_SIZE); }}
                  className={`min-h-11 justify-center rounded-xl border px-3 ${focus} ${filter === value
                    ? 'border-mint-600 bg-mint-50 dark:border-mint-400 dark:bg-mint-950'
                    : 'border-ink-200 dark:border-ink-700'}`}>
                  <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">{label}</Text>
                </Pressable>
              ))}
            </View>
            <Text role="status" accessibilityLiveRegion="polite" className={detail}>
              {visible.length ? `Showing ${Math.min(shown, visible.length).toLocaleString()} of ${resultCount}`
                : rows.length ? 'No transactions match this filter.' : 'No transactions were recorded in this period.'}
            </Text>
            {filter !== 'all' || search ? (
              <Button label="Clear filters" variant="ghost" className="self-start"
                onPress={() => { resetFilters(); searchInput.current?.focus(); }} />
            ) : null}
            {visible.slice(0, shown).map((row) => {
              const excluded = isStatementDuplicateExcluded(row, exclusions.revisions);
              return (
                <View key={row.id} className="gap-1 rounded-lg border border-ink-200 dark:border-ink-700">
                  <Pressable accessibilityRole="button" accessibilityHint="Opens transaction details"
                    onPress={(event) => {
                      setDuplicateReview(null);
                      setRefreshing(true);
                      openModal({ pathname: '/transaction/[id]', params: { id: row.id } }, event.currentTarget, () => searchInput.current);
                    }}
                    className={`min-h-12 flex-row flex-wrap items-start justify-between gap-x-3 gap-y-1 rounded-lg px-3 py-2.5 hover:bg-ink-50 dark:hover:bg-ink-800 ${focus}`}>
                    <View className="min-w-0 max-w-full grow basis-[150px] gap-0.5">
                      <Text className="font-semibold text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">{row.description}</Text>
                      <Text className={detail}>
                        {[formatFullDate(row.date), row.is_pending ? 'Pending' : 'Posted', row.is_hidden ? 'Hidden' : null,
                          excluded ? 'Duplicate excluded from comparison' : null, row.has_splits ? 'Split total' : null,
                          row.transfer_pair_id ? 'Linked transfer' : null,
                          row.currency !== currency ? 'Other currency' : null].filter(Boolean).join(' · ')}
                      </Text>
                    </View>
                    <Text className="min-w-0 max-w-full font-semibold tabular-nums text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">
                      {formatStatementCents(statementMovementCents(row.amount_cents, isAsset), row.currency, true)}
                    </Text>
                  </Pressable>
                  {canExcludeStatementDuplicate(row) ? <View className="items-start gap-1 px-3 pb-2">
                    {excluded ? <Button ref={duplicateFocusTarget(`undo:${row.id}`)} label="Undo duplicate exclusion" variant="ghost" disabled={checking || !today}
                      accessibilityHint={`Includes the ${row.description} entry in this comparison again.`} onPress={() => undoDuplicate(row)} />
                      : duplicateReview === row ? <>
                        <Text className={detail}>Exclude this entry only if you’ve checked your statement and confirmed it duplicates another entry. This choice applies to this comparison.</Text>
                        <View className="flex-row flex-wrap gap-2">
                          <Button ref={duplicateFocusTarget(`keep:${row.id}`)} label="Keep counting it" variant="ghost" onPress={() => keepDuplicate(row)} />
                          <Button label="Exclude this duplicate" variant="secondary" disabled={checking || !today} onPress={() => confirmDuplicate(row)} />
                        </View>
                      </> : <Button ref={duplicateFocusTarget(`review:${row.id}`)} label="Review as duplicate" variant="ghost" disabled={checking || !today}
                        accessibilityHint={`Review the ${row.description} entry for exclusion from this comparison.`} onPress={() => reviewDuplicate(row)} />}
                  </View> : null}
                </View>
              );
            })}
            {shown < visible.length ? (
              <Button label="Show more transactions" variant="secondary" className="self-start" onPress={() => setShown((prior) => prior + PAGE_SIZE)} />
            ) : null}
          </Card>
        ) : null}
      </ScrollView>
    </>
  );
}

function BalanceLine({ label, cents, currency, signed }: { label: string; cents: bigint; currency: string; signed?: boolean }) {
  return (
    <View className="flex-row flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
      <Text className={detail}>{label}</Text>
      <Text className="min-w-0 max-w-full font-semibold tabular-nums text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">{formatStatementCents(cents, currency, signed)}</Text>
    </View>
  );
}

function StatementReconciliation() {
  const { id } = useLocalSearchParams<{ id?: string }>();
  const { client, session } = useAuth();
  const dismiss = useDismiss('/(tabs)/accounts');
  const accounts = useQuery({ ...accountsQuery(client), refetchOnMount: 'always' });
  const account = accounts.data?.find((row) => row.id === id);
  const viewerId = session?.user.id;
  const eligible = account && viewerId && canReconcileManualAccount(account, viewerId);
  return (
    <Screen>
      {!eligible || accounts.isError ? <ModalHeader title="Statement reconciliation" onClose={dismiss} /> : null}
      {accounts.isPending ? <Loading label="Loading account" />
        : accounts.isError ? <ErrorNotice message="Could not load this account." onRetry={() => void accounts.refetch()} />
          : eligible ? <StatementReview key={`${viewerId}:${account.id}:${account.type}:${account.currency}`} account={account} accounts={accounts} viewerId={viewerId} />
            : <EmptyState icon="wallet-outline" title="Account unavailable"
              message="Open a manual cash or credit card account you own to reconcile its statement." />}
    </Screen>
  );
}

export default function StatementReconciliationRoute() {
  return <RequireAuth><StatementReconciliation /></RequireAuth>;
}
