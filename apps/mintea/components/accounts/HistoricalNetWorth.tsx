import { useEffect, useRef, useState, type Ref } from 'react';
import { Keyboard, Platform, Pressable, Text, type TextInput, View } from 'react-native';
import { useIsFocused, useRouter } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import {
  compareHistoricalWorth, formatFullDate, formatMoney, historicalCurrencyBalancesKey, historicalWorthFirstDate, isHistoricalWorthRange,
  readHistoricalWorth, type AccountRow, type HistoricalWorth,
} from '@mintea/core';

import { useTheme } from '../../lib/theme';
import { useClient } from '../../lib/auth';
import { useEvidenceFocus } from '../../lib/useEvidenceFocus';
import { inlineEscape, useInlineFocus } from '../../lib/useInlineFocus';
import { DateInput } from '../DateInput';
import { shiftChooserDate, validChooserDate } from '../dateChooser';
import { Button, DecorativeIcon, Money } from '../ui';

const text = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const heading = 'text-sm font-semibold text-ink-900 dark:text-ink-50';
const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-600 dark:focus-visible:ring-mint-300';

type Comparison = Extract<HistoricalWorth, { kind: 'ready' }>;

function Delta({ label, cents, display }: { label: string; cents: number; display: string }) {
  return (
    <View className="flex-row flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
      <Text className={`min-w-[130px] flex-1 ${text}`}>{label}</Text>
      <Text className={`${heading} max-w-full shrink tabular-nums web:[overflow-wrap:anywhere]`}>
        {formatMoney(cents, { currency: display, signDisplay: 'exceptZero' })}
      </Text>
    </View>
  );
}

function Endpoint({ label, date, endpoint }: { label: string; date: string; endpoint: Comparison['opening'] }) {
  return (
    <View className="min-w-[175px] flex-1 gap-1">
      <Text className={heading}>{label} · {formatFullDate(date)}</Text>
      <Money cents={endpoint.cents} currency={endpoint.currency} size="lg" />
      <Text className={text}>ECB rates published {formatFullDate(endpoint.publishedOn)}</Text>
      {endpoint.contributions.map(({ currency, cents, convertedCents }) => (
        <View key={currency} className="flex-row flex-wrap items-baseline gap-x-2">
          <Text className={text}>{currency}</Text>
          <Money cents={cents} currency={currency} size="sm" />
          <Text className={text}>→ {formatMoney(convertedCents, { currency: endpoint.currency })} {endpoint.currency}</Text>
        </View>
      ))}
      {endpoint.roundingCents !== 0 ? <Delta label="Rounding" cents={endpoint.roundingCents} display={endpoint.currency} /> : null}
    </View>
  );
}

type HistoryActions = { open: (id: string) => void; idFor: (key: string) => string };

function HistoryLink({ account, history, children }: {
  account: AccountRow; history: HistoryActions; children?: React.ReactNode;
}) {
  const { colors } = useTheme();
  return (
    <Pressable nativeID={history.idFor(account.id)} accessibilityRole="button" accessibilityHint="Open balance history for these dates"
      onPress={() => history.open(account.id)}
      className={`min-h-11 flex-row items-center gap-2 rounded-xl border-t border-ink-200 px-2 py-2 hover:bg-white dark:border-ink-800 dark:hover:bg-ink-800 ${focus}`}>
      <View className="min-w-0 flex-1 gap-0.5">
        <Text className={`${heading} web:[overflow-wrap:anywhere]`}>{account.name} · {account.currency.trim().toUpperCase()}</Text>
        {children}
        <Text className="text-xs font-semibold leading-5 text-mint-800 dark:text-mint-200">Balance history</Text>
      </View>
      <DecorativeIcon name="chevron-forward" size={16} color={colors.textMuted} />
    </Pressable>
  );
}

function Results({ result, start, end, expanded, toggle, history, headingRef }: {
  result: Comparison; start: string; end: string; expanded: boolean; toggle: () => void;
  history: HistoryActions; headingRef: Ref<Text>;
}) {
  const display = result.closing.currency;
  return (
    <View className="gap-3 rounded-2xl bg-ink-50 p-3.5 dark:bg-ink-950">
      <View accessibilityLiveRegion="polite" aria-live="polite" className="gap-1">
        <Text ref={headingRef} tabIndex={-1} accessibilityRole="header" aria-level={2} className={heading}>Estimated change · {display}</Text>
        <Text className="max-w-full shrink text-2xl font-semibold tabular-nums text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">
          {formatMoney(result.changeCents, { currency: display, signDisplay: 'exceptZero' })}
        </Text>
        <Text className={`${text} tabular-nums web:[overflow-wrap:anywhere]`}>
          {formatMoney(result.opening.cents, { currency: display })} → {formatMoney(result.closing.cents, { currency: display })}
        </Text>
        <Text className={text}>{formatFullDate(start)} to {formatFullDate(end)}</Text>
      </View>
      <View className="gap-1.5 border-y border-ink-200 py-2.5 dark:border-ink-800">
        <Delta label="Original balance changes" cents={result.balanceChangeCents} display={display} />
        <Delta label="Exchange rate changes" cents={result.rateChangeCents} display={display} />
        <Delta label="Newly represented balances" cents={result.newBalanceCents} display={display} />
        {result.roundingCents !== 0 ? <Delta label="Rounding" cents={result.roundingCents} display={display} /> : null}
      </View>
      {result.newAccounts > 0 ? (
        <Text className={text}>{result.newAccounts} {result.newAccounts === 1 ? 'account first appears' : 'accounts first appear'} in the recorded balances after the start date.</Text>
      ) : null}
      <Pressable accessibilityRole="button" accessibilityState={{ expanded }} aria-expanded={expanded}
        onPress={toggle} className={`min-h-11 justify-center self-start rounded-lg ${focus}`}>
        <Text className="text-sm font-semibold text-mint-700 dark:text-mint-300">{expanded ? 'Hide amounts and dates' : 'View amounts and dates'}</Text>
      </Pressable>
      {expanded ? (
        <View className="gap-3">
          <View className="flex-row flex-wrap gap-x-5 gap-y-3">
            <Endpoint label="Start" date={start} endpoint={result.opening} />
            <Endpoint label="End" date={end} endpoint={result.closing} />
          </View>
          <Text className={text}>Balance changes use start rates. Rate changes revalue the closing balances of accounts present on both dates. First recorded balances use end rates.</Text>
          <Text className={text}>Each comparison uses the accounts visible to you today. Amounts recorded earlier carry forward to the selected date. Debts reduce net worth. Open an account to check its readings.</Text>
          {result.entries.map(({ account, opening, closing }) => {
            const currency = account.currency.trim().toUpperCase();
            return (
              <HistoryLink key={account.id} account={account} history={history}>
                <Text className={text}>Start {opening ? `${formatMoney(opening.cents, { currency })} · recorded ${formatFullDate(opening.date)}` : 'no recorded balance'}</Text>
                {closing ? <Text className={text}>End {formatMoney(closing.cents, { currency })} · recorded {formatFullDate(closing.date)}</Text> : null}
              </HistoryLink>
            );
          })}
        </View>
      ) : null}
    </View>
  );
}

function unavailable(result: Exclude<HistoricalWorth, Comparison>) {
  if (result.kind === 'unverified-currency') return `Mintea can’t confirm the currency of past balances for ${result.count} ${result.count === 1 ? 'account' : 'accounts'}. Check the dates below and choose a period with verified balances.`;
  if (result.kind === 'missing-opening') return 'No included accounts have a recorded balance on or before the start date. Choose a later start date.';
  if (result.kind === 'missing-closing') return `The comparison needs a closing balance for every included account. ${result.count} ${result.count === 1 ? 'account has' : 'accounts have'} no recorded balance on or before the end date.`;
  if (result.kind === 'limit') return 'One or more changes exceed the amount Mintea can calculate accurately.';
  const date = formatFullDate(result.date);
  if (result.estimate.kind === 'stale') return `The latest available rates for ${date} were published on ${formatFullDate(result.estimate.publishedOn)}. The comparison needs rates no more than four days old.`;
  if (result.estimate.kind === 'missing') return `Reference rates for ${date} are incomplete or unavailable. Choose a different date.`;
  if (result.estimate.kind === 'unsupported') return `The comparison can’t convert ${result.estimate.currencies.join(', ')}.`;
  if (result.estimate.kind === 'limit') return 'One or more historical balances exceed the amount Mintea can calculate accurately.';
  return `Mintea couldn’t verify the historical estimate for ${date}.`;
}

export function HistoricalNetWorth({ accounts, viewerId, householdId, asOf, display, onClose }: {
  accounts: AccountRow[]; viewerId: string; householdId: string; asOf: string; display: string; onClose: () => void;
}) {
  const client = useClient();
  const focused = useIsFocused();
  const router = useRouter();
  const startInput = useRef<TextInput>(null);
  const endInput = useRef<TextInput>(null);
  const compareButton = useRef<View>(null);
  const step = useInlineFocus<'result'>();
  const [start, setStart] = useState(() => shiftChooserDate(asOf, { days: -30 }));
  const [end, setEnd] = useState(asOf);
  const [attempted, setAttempted] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [range, setRange] = useState<{ start: string; end: string } | null>(null);
  const first = historicalWorthFirstDate(asOf);
  const startOk = validChooserDate(start) && start >= first && start < asOf;
  const valid = isHistoricalWorthRange(asOf, start, end);
  const scope = { viewerId, householdId, asOf, start: range?.start ?? '', end: range?.end ?? '' };
  const revisions = accounts.filter((account) => account.include_in_net_worth)
    .map(({ id, updated_at }) => [id, updated_at]).sort(([a], [b]) => a!.localeCompare(b!));
  const query = useQuery({
    queryKey: [...historicalCurrencyBalancesKey, scope, revisions],
    queryFn: ({ signal }) => readHistoricalWorth(client, accounts, scope, signal),
    enabled: focused && range !== null && valid,
    refetchOnMount: 'always', refetchOnWindowFocus: 'always', refetchOnReconnect: 'always', gcTime: 0, retry: false,
  });
  const verified = range && focused && !query.isPaused && !query.isFetching && query.isSuccess && valid ? query.data : null;
  const result = verified ? compareHistoricalWorth(verified.entries, display, scope, verified.openingRates, verified.closingRates) : null;
  const loading = Boolean(range && query.isFetching && valid);
  const { idFor, remember } = useEvidenceFocus(`${viewerId}:${householdId}:${start}:${end}:${display}`,
    !!result || query.isPaused || query.isError || !valid, compareButton);
  const history = {
    idFor,
    open(id: string) {
      remember(id);
      router.push({ pathname: '/account/history', params: { id, from: start, to: end } });
    },
  };

  useEffect(() => {
    if (Platform.OS === 'web') startInput.current?.focus();
  }, []);

  function changeDates(nextStart: string, nextEnd: string) {
    if (nextStart === start && nextEnd === end) return;
    step.cancel();
    setStart(nextStart);
    setEnd(nextEnd);
    setRange(null);
    setExpanded(false);
  }
  function submit() {
    if (loading) return;
    setAttempted(true);
    if (!valid) { (startOk ? endInput : startInput).current?.focus(); return; }
    if (Platform.OS !== 'web') Keyboard.dismiss();
    step.request('result');
    if (range) void query.refetch();
    else setRange({ start, end });
  }

  return (
    <View className="gap-3" {...inlineEscape(onClose)}>
      <Text className={text}>Compare two dates from {formatFullDate(first)} through {formatFullDate(asOf)}.</Text>
      <View className="flex-row flex-wrap items-start gap-3">
        <View className="min-w-0 basis-[220px] grow shrink">
          <DateInput ref={startInput} label="Start date" value={start} min={first} max={shiftChooserDate(asOf, { days: -1 })} today={asOf}
            onChange={(date) => changeDates(date, end)}
            returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => {
              if (startOk) endInput.current?.focus();
              else { setAttempted(true); startInput.current?.focus(); }
            }}
            error={attempted && !startOk ? `Choose a date from ${formatFullDate(first)} up to yesterday.` : undefined} />
        </View>
        <View className="min-w-0 basis-[220px] grow shrink">
          <DateInput ref={endInput} label="End date" value={end} min={shiftChooserDate(startOk ? start : first, { days: 1 })} max={asOf} today={asOf}
            onChange={(date) => changeDates(start, date)}
            returnKeyType="done" submitBehavior="submit" onSubmitEditing={submit}
            error={attempted && startOk && !valid ? 'Choose a date after the start, up to today.' : undefined} />
        </View>
      </View>
      {!valid && !attempted ? <Text accessibilityLiveRegion="polite" className={text}>Choose a start date before the end date in this range.</Text> : null}
      <Button ref={compareButton} label="Compare dates" variant="secondary" className="self-start" loading={loading}
        disabled={!valid} onPress={submit} />
      {loading ? <Text accessibilityLiveRegion="polite" aria-live="polite" className={text}>Checking recorded balances and rates…</Text> : null}
      {range && valid && query.isPaused ? <Text ref={step.target('result')} tabIndex={-1} accessibilityLiveRegion="polite" className={text}>Reconnect to verify your balances and rates.</Text> : null}
      {range && valid && query.isError && !query.isPaused && !loading ? <Text ref={step.target('result')} tabIndex={-1} accessibilityRole="alert" className={text}>
        {query.error instanceof RangeError ? 'A recorded balance is outside the supported range.' : 'Couldn’t verify the comparison. Refresh Accounts and try again.'}
      </Text> : null}
      {result?.kind === 'ready' ? <Results result={result} start={scope.start} end={scope.end} history={history}
        headingRef={step.target('result')} expanded={expanded} toggle={() => setExpanded(!expanded)} /> : result ? (
        <View className="gap-2">
          <Text ref={step.target('result')} tabIndex={-1} accessibilityLiveRegion="polite" aria-live="polite" className={text}>{unavailable(result)}</Text>
          {result.kind === 'unverified-currency' ? verified?.entries.filter(({ unverifiedDates }) => unverifiedDates.length).map(({ account, unverifiedDates }) => (
            <HistoryLink key={account.id} account={account} history={history}>
              <Text className={text}>Unverified currency · {unverifiedDates.map((date) => formatFullDate(date)).join(' and ')}</Text>
            </HistoryLink>
          )) : null}
          {result.kind === 'missing-closing' ? verified?.entries.filter(({ closing }) => !closing).map(({ account }) => (
            <HistoryLink key={account.id} account={account} history={history} />
          )) : null}
        </View>
      ) : null}
    </View>
  );
}
