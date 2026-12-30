import { useEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, Keyboard, KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, View, type TextInput } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  defaultInvestmentReturnPeriod, deleteInvestmentCashFlow, estimateInvestmentReturn, fetchInvestmentReturnInputs,
  formatBudgetAmount, formatFullDate, formatMoney, investmentBenchmarkDifference, investmentReturnPeriodInputs, isValidIsoDate, parseBudgetAmount,
  parseInvestmentBenchmarkReturn,
  saveInvestmentCashFlow, selectableInvestmentReturnBalances, timeWeightedInvestmentReturn,
  type AccountRow, type InvestmentBalanceSnapshot, type InvestmentCashFlowRow, type InvestmentReturn as Estimate, type MinteaClient,
  type TimeWeightedInvestmentReturn,
} from '@mintea/core';

import { SceneModal } from '../SceneModal';
import { decimalFormAmount } from '../../lib/formKeyboard';
import { useTheme } from '../../lib/theme';
import { DateInput } from '../DateInput';
import { Button, ErrorNotice, Field, IconButton, Money, SegmentedControl, Skeleton } from '../ui';

const muted = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const label = 'text-xs font-semibold text-ink-600 dark:text-ink-300';
const heading = 'text-base font-semibold text-ink-900 dark:text-ink-50';
const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-600 dark:focus-visible:ring-mint-300';
const PAGE = 8;
const directions = [{ value: 'deposit', label: 'Deposit total' }, { value: 'withdrawal', label: 'Withdrawal total' }] as const;
const estimateUnavailable: Record<Exclude<Estimate['kind'], 'ready'>, string> = {
  'invalid-period': 'Choose two different recorded dates before today.',
  'invalid-balance': 'Use two nonnegative recorded balances within the supported range.',
  'invalid-flow': 'A cash flow needs correction before you can estimate the return.',
  'mixed-currency': 'Choose dates whose recorded balances and cash flows use this account currency.',
  'nonpositive-capital': 'The opening balance and weighted cash flows leave no positive invested capital for this period.',
  'out-of-range': 'This return exceeds the supported display range.',
};

type Draft = { date: string; amount: string; direction: InvestmentCashFlowRow['direction']; requestId: string; existing?: InvestmentCashFlowRow };
type Period = { start: string; end: string };
type Confirmation = { key: string; scope: string; timing: boolean };
type BenchmarkDraft = { scope: string; amount: string; aligned: boolean; compared: boolean };
const formatter = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });

function rateMagnitude(basisPoints: number | bigint) {
  const value = BigInt(basisPoints);
  const absolute = value < 0n ? -value : value;
  return `${formatter.format(Number(absolute / 100n))}.${String(absolute % 100n).padStart(2, '0')}`;
}

export function formatReturn(basisPoints: number) {
  const sign = basisPoints > 0 ? '+' : basisPoints < 0 ? '−' : '';
  return `${sign}${rateMagnitude(basisPoints)}%`;
}

export function timeWeightedUnavailable(result: Exclude<TimeWeightedInvestmentReturn, { kind: 'ready' }>) {
  switch (result.kind) {
    case 'missing-flow-valuation':
      return `Time-weighted return needs a recorded balance for ${formatFullDate(result.date)}, when money moved into or out of the account.`;
    case 'invalid-valuation':
      return isValidIsoDate(result.date)
        ? `Review the recorded balance for ${formatFullDate(result.date)}. Time-weighted return needs one nonnegative value in the supported range for that date.`
        : 'Time-weighted return needs valid dates for all recorded balances in the period.';
    case 'negative-adjusted-value':
      return `After adjusting for cash flows on ${formatFullDate(result.date)}, the value is below zero. Review the recorded balance and flows.`;
    case 'nonpositive-capital':
      return 'Time-weighted return requires positive invested capital to start every part of the period.';
    default:
      return estimateUnavailable[result.kind];
  }
}

function ReturnConfirmation({ caption, checked, disabled, onPress }: {
  caption: string; checked: boolean; disabled: boolean; onPress: () => void;
}) {
  const { colors } = useTheme();
  return (
    <Pressable accessibilityRole="checkbox" accessibilityState={{ checked, disabled }} aria-checked={checked}
      disabled={disabled} className={`min-h-11 flex-row items-center gap-2 rounded-lg ${focus}`} onPress={onPress}>
      <Ionicons aria-hidden name={checked ? 'checkbox' : 'square-outline'} size={21} color={colors.accent} accessible={false} />
      <Text className="flex-1 text-sm font-medium leading-5 text-ink-900 dark:text-ink-100">{caption}</Text>
    </Pressable>
  );
}

function BenchmarkComparison({ currency, period, accountBasisPoints, draft, change }: {
  currency: string;
  period: Period;
  accountBasisPoints: number;
  draft: BenchmarkDraft;
  change: (draft: BenchmarkDraft) => void;
}) {
  const input = useRef<TextInput>(null);
  const benchmarkBasisPoints = parseInvestmentBenchmarkReturn(draft.amount);
  const empty = !draft.amount.trim();
  const negative = /^[-−]/.test(draft.amount.trim());
  const difference = benchmarkBasisPoints === null ? null : investmentBenchmarkDifference(accountBasisPoints, benchmarkBasisPoints);
  const direction = difference === null || difference === 0n ? '' : difference > 0n ? ' above the benchmark' : ' below the benchmark';
  const differenceLabel = difference === null ? null : `${rateMagnitude(difference)} percentage points${direction}`;
  const ready = differenceLabel !== null && draft.aligned;

  function enter(amount: string) {
    change({ ...draft, amount, aligned: false, compared: false });
  }

  function compare() {
    if (!ready || !differenceLabel) return;
    if (Platform.OS !== 'web') Keyboard.dismiss();
    change({ ...draft, compared: true });
    if (Platform.OS === 'ios') AccessibilityInfo.announceForAccessibilityWithOptions(differenceLabel, { queue: true });
  }

  return (
    <View className="gap-3 rounded-xl border border-ink-200 bg-white p-3 dark:border-ink-700 dark:bg-ink-900">
      <View className="gap-1">
        <Text accessibilityRole="header" aria-level={3} className={heading}>Benchmark total return</Text>
        <Text className={muted}>{formatFullDate(period.start)} to {formatFullDate(period.end)} · {currency}</Text>
        <Text className={muted}>Use a cumulative return from your own source, measured between these closes in {currency}, with distributions reinvested. Your entry stays in this dialog.</Text>
      </View>
      <Field ref={input} label="Benchmark return (%)" value={draft.amount} onChangeText={enter} keyboardType="decimal-pad" maxLength={24}
        placeholder="0.00" returnKeyType="done" onSubmitEditing={compare}
        error={!empty && benchmarkBasisPoints === null && draft.amount.trim() !== '-' && draft.amount.trim() !== '−' && draft.amount.trim() !== '+'
          ? 'Enter a return of at least −100%, with up to two decimal places.' : undefined}
        accessory={<IconButton name={negative ? 'add' : 'remove'} label={negative ? 'Make benchmark return positive' : 'Make benchmark return negative'}
          className="min-h-11 min-w-11" onPress={() => {
            const value = draft.amount.trim();
            enter(negative ? value.slice(1) : `-${value.replace(/^\+/, '')}`);
          }} />}
      />
      <ReturnConfirmation caption="I checked that the benchmark matches these dates, currency, and total-return basis."
        checked={draft.aligned} disabled={benchmarkBasisPoints === null} onPress={() => change({ ...draft, aligned: !draft.aligned, compared: false })} />
      <Button label={draft.compared ? 'Edit benchmark return' : 'Compare returns'} disabled={!ready} onPress={() => {
        if (draft.compared) {
          change({ ...draft, compared: false });
          input.current?.focus();
        } else compare();
      }} />
      {draft.compared && ready && benchmarkBasisPoints !== null ? (
        <View className="gap-1 rounded-xl bg-mint-50 p-3 dark:bg-mint-950/60">
          <Text accessibilityLiveRegion="polite" aria-live="polite" className="text-base font-semibold tabular-nums text-mint-950 dark:text-mint-100 web:[overflow-wrap:anywhere]">
            {difference === 0n ? `${differenceLabel} · Matched the benchmark` : differenceLabel}
          </Text>
          <View className="flex-row flex-wrap gap-x-3 gap-y-1">
            <Text className={muted}>Account {formatReturn(accountBasisPoints)}</Text>
            <Text className={muted}>Entered benchmark {formatReturn(benchmarkBasisPoints)}</Text>
          </View>
          <Text className={muted}>The difference uses the displayed returns. Fees, taxes, and holdings can differ.</Text>
        </View>
      ) : null}
    </View>
  );
}

function ReturnValuations({ balances, currency }: { balances: readonly InvestmentBalanceSnapshot[]; currency: string }) {
  const [limit, setLimit] = useState(PAGE);
  if (!balances.length) return <Text className={muted}>The opening and closing balances cover this period. The journal shows no external flows between them.</Text>;
  return (
    <View className="gap-1">
      <Text className={label}>Recorded balances on cash-flow days</Text>
      {balances.slice(0, limit).map(({ date, balanceCents }) => (
        <View key={date} className="flex-row flex-wrap items-center justify-between gap-1">
          <Text className={muted}>{formatFullDate(date)}</Text>
          <Money cents={balanceCents} currency={currency} size="sm" />
        </View>
      ))}
      {balances.length > limit ? (
        <Button variant="ghost" label="Show more recorded balances" className="self-start" onPress={() => setLimit((count) => count + PAGE)} />
      ) : null}
    </View>
  );
}

function ReturnMethods({ currency }: { currency: string }) {
  const [open, setOpen] = useState(false);
  const amount = (dollars: number) => formatMoney(dollars * 100, { currency, hideCents: true });
  return (
    <View className="gap-1 border-t border-ink-100 pt-1 dark:border-ink-800">
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} aria-expanded={open}
        className={`min-h-11 justify-center rounded-lg ${focus}`} onPress={() => setOpen(!open)}>
        <Text className="text-sm font-semibold text-mint-800 dark:text-mint-200">How the returns are calculated</Text>
      </Pressable>
      {open ? (
        <View className="gap-2">
          <Text className={muted}>Both methods cover the selected period. They use recorded whole-account values and treat deposits and withdrawals as end-of-day cash flows.</Text>
          <Text className={muted}>Modified Dietz weights each cash flow by the days remaining. Time-weighted return links the gains and losses between cash-flow dates and needs a verified closing value on each of those days.</Text>
          <Text className={muted}>Example. Start with {amount(1000)}. A midpoint close of {amount(1300)} includes a {amount(200)} deposit, so the value before the deposit is {amount(1100)}, a 10% gain. Closing at {amount(1430)} adds another 10%, for a 21% time-weighted return. Modified Dietz estimates 20.91% and can use the opening and closing values when the midpoint balance is missing.</Text>
          <Text className={muted}>A {amount(200)} closing-day withdrawal that leaves {amount(800)} implies a value of {amount(1000)} before the withdrawal. With {amount(1000)} at the start and no other flows, the return is 0%.</Text>
        </View>
      ) : null}
    </View>
  );
}

export function InvestmentReturn({ client, viewer, account, accountLabel, today, visible, close }: {
  accountLabel: string;
  client: MinteaClient; viewer: string; account: AccountRow; today: string; visible: boolean; close: () => void;
}) {
  const { colors } = useTheme();
  const [selection, setSelection] = useState<Period | null>(null);
  const [choosing, setChoosing] = useState<keyof Period | null>(null);
  const [dateLimit, setDateLimit] = useState(PAGE);
  const [flowLimit, setFlowLimit] = useState(PAGE);
  const [wholeJournal, setWholeJournal] = useState(false);
  const [confirmed, setConfirmed] = useState<Confirmation | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [benchmark, setBenchmark] = useState<BenchmarkDraft | null>(null);
  const [benchmarkCleared, setBenchmarkCleared] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const active = useRef(false);
  const title = useRef<Text>(null);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const closeRef = useRef(close);
  closeRef.current = () => { if (!active.current) close(); };
  useEffect(() => {
    if (!visible) { setConfirmed(null); return; }
    const frame = requestAnimationFrame(() => {
      if (!title.current) return;
      if (Platform.OS === 'web') title.current.focus();
      else AccessibilityInfo.sendAccessibilityEvent(title.current, 'focus');
    });
    function dismiss(event: KeyboardEvent) { if (event.key === 'Escape') closeRef.current(); }
    if (Platform.OS === 'web') globalThis.addEventListener('keydown', dismiss);
    return () => {
      cancelAnimationFrame(frame);
      if (Platform.OS === 'web') globalThis.removeEventListener('keydown', dismiss);
    };
  }, [visible]);

  const query = useQuery({
    queryKey: ['holdings', viewer, account.household_id, 'return', account.id, account.visibility, account.owner_user_id, account.currency, today],
    queryFn: ({ signal }) => fetchInvestmentReturnInputs(client, account, today, signal),
    enabled: visible, gcTime: 0, retry: false, staleTime: 0,
    refetchOnMount: 'always', refetchOnWindowFocus: 'always', refetchOnReconnect: 'always', refetchInterval: visible ? 60_000 : false,
  });
  const data = query.data;
  const scope = JSON.stringify([viewer, account.household_id, account.id, account.visibility, account.owner_user_id, account.currency]);
  const defaultPeriod = useMemo(() => defaultInvestmentReturnPeriod(data?.snapshots ?? [], today, account.currency),
    [data?.snapshots, today, account.currency]);
  const selectable = useMemo(() => selectableInvestmentReturnBalances(data?.snapshots ?? [], today, account.currency),
    [data?.snapshots, today, account.currency]);
  const selectionAvailable = !selection || selectable.some(({ date }) => date === selection.start)
    && selectable.some(({ date }) => date === selection.end);
  const period = selectionAvailable ? selection ?? defaultPeriod : null;
  const { opening, closing, observations, flows, key } = useMemo(() => investmentReturnPeriodInputs(data, period), [data, period]);
  const { estimate, timeWeighted } = useMemo(() => {
    if (!opening || !closing) return { estimate: null, timeWeighted: null };
    const inputs = { opening, closing, today, currency: account.currency, observations, flows };
    return { estimate: estimateInvestmentReturn(inputs), timeWeighted: timeWeightedInvestmentReturn(inputs) };
  }, [opening, closing, today, account.currency, observations, flows]);
  const canEdit = viewer === account.owner_user_id;
  const shownFlows = wholeJournal || !period ? data?.flows ?? [] : flows;
  const dates = selectable.filter(({ date }) => choosing === 'start' ? !period || date < period.end : !period || date > period.start);
  const ready = query.isSuccess && query.fetchStatus === 'idle' && query.isFetchedAfterMount;
  useEffect(() => {
    if (ready && confirmed && (key !== confirmed.key || scope !== confirmed.scope)) setConfirmed(null);
  }, [ready, confirmed, key, scope]);

  const save = useMutation({
    networkMode: 'always', retry: false,
    mutationFn: ({ entry, cents }: { entry: Draft; cents: number }) => saveInvestmentCashFlow(client, {
      accountId: account.id, currency: entry.existing?.currency ?? account.currency, requestId: entry.requestId, existing: entry.existing,
      fields: { flow_date: entry.date.trim(), amount_cents: cents, direction: entry.direction },
    }),
    onSuccess: async () => { await query.refetch(); setDraft(null); setNotice('Cash-flow total saved.'); },
    onError: async () => { await query.refetch(); },
    onSettled: () => { active.current = false; },
  });
  const remove = useMutation({
    networkMode: 'always', retry: false,
    mutationFn: (row: InvestmentCashFlowRow) => deleteInvestmentCashFlow(client, row),
    onSuccess: async () => { await query.refetch(); setDraft(null); setNotice('Cash-flow total removed.'); },
    onError: async () => { await query.refetch(); },
    onSettled: () => { active.current = false; },
  });
  const review = useMutation({
    networkMode: 'always', retry: false,
    mutationFn: async (expected: { period: Period } & Confirmation) => {
      const latest = await query.refetch({ throwOnError: true });
      if (investmentReturnPeriodInputs(latest.data, expected.period).key !== expected.key) {
        throw new Error('A balance or cash flow changed. Review the updated period and confirm again.');
      }
      return { key: expected.key, scope: expected.scope, timing: expected.timing };
    },
    onSuccess: (value) => { if (visibleRef.current) setConfirmed(value); },
    onSettled: () => { active.current = false; },
  });
  const busy = save.isPending || remove.isPending || review.isPending;
  const approved = !!key && key === confirmed?.key && scope === confirmed.scope;
  const timingApproved = approved && confirmed?.timing === true;
  const benchmarkScope = visible && timingApproved && timeWeighted?.kind === 'ready' && !query.isError && !query.isPaused
    ? JSON.stringify([scope, key]) : null;
  const draftScope = benchmark?.scope;
  const activeBenchmark = draftScope === benchmarkScope ? benchmark : null;
  const canCompare = !!benchmarkScope && ready && !busy && !draft;
  useEffect(() => {
    if (draftScope && draftScope !== benchmarkScope) {
      setBenchmark(null);
      setBenchmarkCleared(visible);
    } else if (!visible) setBenchmarkCleared(false);
  }, [benchmarkScope, draftScope, visible]);
  const canReview = estimate?.kind === 'ready' || timeWeighted?.kind === 'ready';
  const latest = selectable[0];
  const date = draft?.date.trim() ?? '';
  const validDate = isValidIsoDate(date) && date >= '0001-01-01' && date <= today;
  const cents = draft ? parseBudgetAmount(decimalFormAmount(draft.amount) ?? '') : null;
  const duplicate = draft && data?.flows.some((row) => row.id !== draft.existing?.id && row.flow_date === date && row.direction === draft.direction);

  function confirm(timing: boolean) {
    if (active.current || !ready || !period || !key) return;
    setSelection(period);
    active.current = true;
    review.mutate({ period, key, scope, timing });
  }

  function choosePeriod(next: Period | null) {
    setSelection(next);
    setConfirmed(null);
    setChoosing(null);
    setFlowLimit(PAGE);
    review.reset();
  }

  function edit(row?: InvestmentCashFlowRow) {
    setNotice(null);
    setAttempted(false);
    setConfirmRemove(false);
    save.reset();
    remove.reset();
    setDraft({ existing: row, direction: row?.direction ?? 'deposit', date: row?.flow_date ?? period?.end ?? today,
      amount: row ? formatBudgetAmount(row.amount_cents) : '', requestId: `flow-${Date.now()}-${Math.random().toString(36).slice(2)}` });
  }

  if (!visible) return null;
  return (
    <SceneModal visible transparent animationType="none" onRequestClose={() => closeRef.current()}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} className="flex-1 justify-end bg-black/40 p-2 sm:justify-center sm:p-4">
        <ScrollView accessibilityViewIsModal keyboardShouldPersistTaps="handled"
          className="max-h-[92%] w-full max-w-xl self-center rounded-[22px] bg-white dark:bg-ink-900" contentContainerClassName="gap-4 p-4 sm:p-6">
          <View className="flex-row items-start justify-between gap-3">
            <View className="min-w-0 flex-1">
              <Text ref={title} tabIndex={-1} accessibilityRole="header" aria-level={2} className="text-xl font-semibold tracking-tight text-ink-900 dark:text-ink-50">Account return</Text>
              <Text className={muted}>{accountLabel} · {account.currency}</Text>
            </View>
            <IconButton name="close" label="Close account return" disabled={busy} onPress={() => closeRef.current()} />
          </View>
          {query.isError || query.isPaused ? <ErrorNotice message={query.isPaused ? 'Reconnect to verify balances and cash flows.' : 'Couldn’t verify this account’s balances and cash flows.'}
            onRetry={() => { void query.refetch(); }} /> : !ready && !review.isPending ? <Skeleton className="h-48" rounded="2xl" /> : (
            <>
              {benchmarkCleared ? <Text accessibilityLiveRegion="polite" aria-live="polite" className={muted}>
                The previous benchmark draft was cleared. Review the current return before entering a new benchmark.
              </Text> : null}
              {!selectionAvailable && selection ? (
                <View className="gap-2">
                  <Text accessibilityRole="header" aria-level={3} className={heading}>Selected period unavailable</Text>
                  <Text accessibilityLiveRegion="polite" aria-live="polite" className={muted}>
                    {formatFullDate(selection.start)} to {formatFullDate(selection.end)}. One or both balances are no longer usable in {account.currency}.
                  </Text>
                  {defaultPeriod ? <Button label="Use suggested dates" variant="secondary" disabled={busy}
                    onPress={() => choosePeriod(defaultPeriod)} /> : null}
                </View>
              ) : period && opening && closing ? (
                <View className="gap-2">
                  <Text accessibilityRole="header" aria-level={3} className={heading}>Recorded balances</Text>
                  <View className="flex-row flex-wrap gap-2">
                    {([{ slot: 'start', title: 'Opening', entry: opening }, { slot: 'end', title: 'Closing', entry: closing }] as const).map(({ slot, title, entry }) => (
                      <Pressable key={slot} accessibilityRole="button"
                        accessibilityLabel={`${title} balance, ${formatFullDate(entry.date)}, ${formatMoney(entry.balanceCents, { currency: account.currency })}`}
                        accessibilityState={{ expanded: choosing === slot, disabled: busy }} aria-expanded={choosing === slot}
                        disabled={busy} onPress={() => { setDateLimit(PAGE); setChoosing((previous) => previous === slot ? null : slot); }}
                        className={`min-w-[135px] flex-1 gap-1 rounded-xl border border-ink-200 p-3 hover:bg-ink-50 dark:border-ink-700 dark:hover:bg-ink-800 ${focus}`}>
                        <View className="flex-row items-center justify-between gap-2">
                          <Text className={label}>{title}</Text>
                          <Ionicons name={choosing === slot ? 'chevron-up' : 'chevron-down'} size={14} color={colors.textMuted} accessible={false} aria-hidden />
                        </View>
                        <Money cents={entry.balanceCents} currency={account.currency} />
                        <Text className={muted}>{formatFullDate(entry.date)}</Text>
                      </Pressable>
                    ))}
                  </View>
                  {choosing ? (
                    <View className="gap-1 rounded-xl bg-ink-50 p-2 dark:bg-ink-800">
                      <Text className={`px-2 ${label}`}>{choosing === 'start' ? 'Choose an earlier recorded balance' : 'Choose a later recorded balance'}</Text>
                      {dates.slice(0, dateLimit).map((entry) => (
                        <Pressable key={entry.date} accessibilityRole="button" accessibilityState={{ selected: entry.date === period[choosing] }}
                          aria-pressed={entry.date === period[choosing]}
                          className={`min-h-11 flex-row flex-wrap items-center justify-between gap-2 rounded-lg px-2 py-1 hover:bg-ink-100 dark:hover:bg-ink-700 ${focus}`}
                          onPress={() => choosePeriod({ ...period, [choosing]: entry.date })}>
                          <Text className={muted}>{formatFullDate(entry.date)}</Text>
                          <Money cents={entry.balanceCents} currency={account.currency} size="sm" />
                        </Pressable>
                      ))}
                      {dates.length > dateLimit ? <Button variant="ghost" label="Show earlier dates" onPress={() => setDateLimit((limit) => limit + PAGE)} /> : null}
                    </View>
                  ) : null}
                </View>
              ) : (
                <Text className={muted}>{latest ? `The latest usable balance is dated ${formatFullDate(latest.date)}. ` : ''}
                  A return needs two usable recorded balances on different days before today, with verified {account.currency} throughout the period.</Text>
              )}
              <View className="gap-2 border-t border-ink-100 pt-3 dark:border-ink-800">
                <View className="flex-row flex-wrap items-center justify-between gap-2">
                  <Text accessibilityRole="header" aria-level={3} className={heading}>External cash flows</Text>
                  {canEdit && !draft ? <Button label="Record cash flow" variant="secondary" disabled={busy} onPress={() => edit()} /> : null}
                </View>
                <Text className={muted}>Record cash added to or withdrawn from this account. Investment fees charged to the account are part of its return. So are trades and dividends that stay in the account. Enter one total per direction and date.</Text>
                {notice ? <Text accessibilityLiveRegion="polite" className="text-sm text-mint-800 dark:text-mint-200">{notice}</Text> : null}
                {draft && canEdit ? (
                  <View className="gap-2 rounded-xl border border-ink-200 p-3 dark:border-ink-700">
                    <Text accessibilityRole="header" aria-level={4} className={heading}>{draft.existing ? 'Edit cash-flow total' : 'Record a daily cash-flow total'}</Text>
                    <SegmentedControl options={[...directions]} value={draft.direction} disabled={busy}
                      onChange={(direction) => setDraft({ ...draft, direction })} />
                    <DateInput label="Cash-flow date" value={draft.date} onChange={(date) => setDraft({ ...draft, date })} today={today} max={today}
                      editable={!busy} error={attempted && !validDate ? 'Choose today or an earlier date.' : undefined} />
                    <Field label={`Amount (${draft.existing?.currency ?? account.currency})`} value={draft.amount} onChangeText={(amount) => setDraft({ ...draft, amount })}
                      keyboardType="decimal-pad" maxLength={24} editable={!busy} error={attempted && !cents ? 'Enter a positive amount with up to two decimals.' : undefined} />
                    {duplicate ? <Text className={muted}>A total for this date and direction exists. Open that entry to correct it.</Text> : null}
                    {save.error || remove.error ? <ErrorNotice message={(save.error ?? remove.error)!.message} /> : null}
                    {confirmRemove ? <Text className={muted}>Remove this recorded total?</Text> : null}
                    <View className="flex-row flex-wrap gap-2">
                      {confirmRemove && draft.existing ? (
                        <Button label="Remove total" variant="danger" loading={remove.isPending} onPress={() => {
                          if (active.current || !ready || !draft.existing) return;
                          active.current = true; setConfirmed(null); remove.mutate(draft.existing);
                        }} />
                      ) : (
                        <Button label="Save total" loading={save.isPending} disabled={!!duplicate} onPress={() => {
                          setAttempted(true);
                          if (active.current || !ready || !validDate || !cents || duplicate) return;
                          active.current = true; setConfirmed(null); save.mutate({ entry: draft, cents });
                        }} />
                      )}
                      {draft.existing && !confirmRemove ? <Button label="Remove" variant="ghost" disabled={busy} onPress={() => setConfirmRemove(true)} /> : null}
                      <Button label="Cancel" variant="ghost" disabled={busy} onPress={() => { setDraft(null); save.reset(); remove.reset(); }} />
                    </View>
                  </View>
                ) : null}
                {!shownFlows.length ? <Text className={muted}>{period && !wholeJournal ? 'No flows recorded for these dates.' : 'No cash flows recorded.'}</Text> : null}
                {shownFlows.slice(0, flowLimit).map((row) => (
                  <View key={row.id} className="min-h-12 flex-row flex-wrap items-center gap-2 border-b border-ink-100 py-2 dark:border-ink-800">
                    <View className="min-w-[118px] flex-1">
                      <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">{row.direction === 'deposit' ? 'Deposit' : 'Withdrawal'}</Text>
                      <Text className={muted}>{formatFullDate(row.flow_date)}</Text>
                    </View>
                    <View className="items-end">
                      <Money cents={row.direction === 'deposit' ? row.amount_cents : -row.amount_cents} currency={row.currency} size="sm" />
                      {row.currency !== account.currency ? <Text className={label}>{row.currency}</Text> : null}
                    </View>
                    {canEdit ? <IconButton name="pencil-outline" label={`Edit ${row.direction} for ${formatFullDate(row.flow_date)}`} disabled={busy}
                      onPress={() => edit(row)} /> : null}
                  </View>
                ))}
                {shownFlows.length > flowLimit ? <Button label="Show more cash flows" variant="ghost" onPress={() => setFlowLimit((count) => count + PAGE)} /> : null}
                {period && (data?.flows.length ?? 0) > flows.length ? <Button label={wholeJournal ? 'Show flows in this period' : 'Show full cash-flow journal'}
                  variant="ghost" className="self-start" onPress={() => { setWholeJournal((value) => !value); setFlowLimit(PAGE); }} /> : null}
              </View>
              {canReview && period && key ? (
                <View className="gap-2 rounded-xl bg-mint-50 p-3.5 dark:bg-mint-950/60">
                  <Text className={muted}>The opening balance includes activity on that date. Both methods use cash flows after the opening date through the closing date.</Text>
                  <ReturnConfirmation caption="I confirm every external transfer in this period was a cash deposit or withdrawal and is recorded."
                    checked={approved} disabled={busy || !!draft || !ready} onPress={() => {
                      if (approved) setConfirmed(null);
                      else confirm(false);
                    }} />
                  {review.isPending ? <Text accessibilityLiveRegion="polite" className={muted}>Rechecking the recorded inputs…</Text> : null}
                  {review.error ? <ErrorNotice message={review.error.message} /> : null}
                  {timeWeighted?.kind === 'ready' && approved ? (
                    <View className="gap-2 border-t border-mint-200 pt-3 dark:border-mint-800">
                      <ReturnValuations key={`${period.start}:${period.end}`} currency={account.currency} balances={timeWeighted.flowValuations} />
                      <Text className={muted}>Time weighting treats each day’s transfers as occurring after that day’s investment movement.</Text>
                      <ReturnConfirmation caption="I verified that the opening, closing, and cash-flow-day balances reflect the end of each day and include its transfers. I confirmed that transfers occurred at day end."
                        checked={timingApproved} disabled={busy || !!draft || !ready} onPress={() => {
                          if (timingApproved) setConfirmed({ key, scope, timing: false });
                          else confirm(true);
                        }} />
                      <Text className={muted}>A linked balance may have been captured earlier in the day.
                        {estimate?.kind === 'ready' ? ' Use the Dietz estimate if you cannot verify the timing.' : ' Confirm only if you can verify the timing.'}
                      </Text>
                    </View>
                  ) : null}
                  {timeWeighted && timeWeighted.kind !== 'ready' ? <Text className={muted}>{timeWeightedUnavailable(timeWeighted)}</Text> : null}
                  {estimate && estimate.kind !== 'ready' ? <Text className={muted}>{estimateUnavailable[estimate.kind]}</Text> : null}
                  {approved && ready && (estimate?.kind === 'ready' || timingApproved) ? (
                    <View accessibilityLiveRegion="polite" className="gap-2 border-t border-mint-200 pt-3 dark:border-mint-800">
                      <View className="flex-row flex-wrap gap-3">
                        {estimate?.kind === 'ready' ? (
                          <View className="min-w-[135px] flex-1 gap-1">
                            <Text className={label}>Modified Dietz estimate</Text>
                            <Text className="text-3xl font-semibold tabular-nums text-mint-950 dark:text-mint-100">{formatReturn(estimate.basisPoints)}</Text>
                          </View>
                        ) : null}
                        {timingApproved && timeWeighted?.kind === 'ready' ? (
                          <View className="min-w-[135px] flex-1 gap-1">
                            <Text className={label}>Time-weighted return</Text>
                            <Text className="text-3xl font-semibold tabular-nums text-mint-950 dark:text-mint-100">{formatReturn(timeWeighted.basisPoints)}</Text>
                          </View>
                        ) : null}
                      </View>
                      {estimate?.kind === 'ready' && estimate.depositsCents !== null && estimate.withdrawalsCents !== null ? <Text className={muted}>
                        Deposits {formatMoney(estimate.depositsCents, { currency: account.currency })} · Withdrawals {formatMoney(estimate.withdrawalsCents, { currency: account.currency })}
                      </Text> : null}
                      {estimate?.kind === 'ready' && estimate.investmentChangeCents !== null ? <Text className={muted}>Change after cash flows · {formatMoney(estimate.investmentChangeCents, { currency: account.currency })}</Text> : null}
                    </View>
                  ) : null}
                  {canCompare && benchmarkScope && timeWeighted?.kind === 'ready' ? (
                    <View className="gap-2 border-t border-mint-200 pt-2 dark:border-mint-800">
                      <Pressable accessibilityRole="button" accessibilityState={{ expanded: !!activeBenchmark }} aria-expanded={!!activeBenchmark}
                        className={`min-h-11 flex-row items-center justify-between gap-2 rounded-lg ${focus}`} onPress={() => {
                          setBenchmarkCleared(false);
                          setBenchmark(activeBenchmark ? null : { scope: benchmarkScope, amount: '', aligned: false, compared: false });
                        }}>
                        <Text className="min-w-0 flex-1 text-sm font-semibold text-mint-800 dark:text-mint-200">
                          {activeBenchmark ? 'Close benchmark comparison' : 'Compare a benchmark'}
                        </Text>
                        <Ionicons aria-hidden name={activeBenchmark ? 'chevron-up' : 'chevron-down'} size={16} color={colors.accent} accessible={false} />
                      </Pressable>
                      {activeBenchmark ? <BenchmarkComparison draft={activeBenchmark} currency={account.currency} period={period}
                        accountBasisPoints={timeWeighted.basisPoints}
                        change={(next) => setBenchmark((current) => current?.scope === next.scope ? next : current)} /> : null}
                    </View>
                  ) : !timingApproved && timeWeighted?.kind === 'ready' ? (
                    <Text className={muted}>Benchmark comparison becomes available after you review the time-weighted return.</Text>
                  ) : null}
                </View>
              ) : estimate && estimate.kind !== 'ready' ? (
                <View className="gap-2">
                  <Text className={muted}>{estimateUnavailable[estimate.kind]}</Text>
                  {timeWeighted && timeWeighted.kind !== 'ready' && (timeWeighted.kind !== estimate.kind || timeWeighted.kind === 'nonpositive-capital')
                    ? <Text className={muted}>{timeWeightedUnavailable(timeWeighted)}</Text> : null}
                </View>
              ) : null}
              <ReturnMethods currency={account.currency} />
            </>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </SceneModal>
  );
}
