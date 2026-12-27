import { useId, useLayoutEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Platform, Pressable, Text, View } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import {
  fetchBalanceChanges, formatFullDate, formatMoney, formatShortDate,
  type AccountBalanceChange, type AccountRow, type BalanceChangeScope,
} from '@mintea/core';

import { useClient } from '../../lib/auth';
import { useTheme } from '../../lib/theme';
import { useRouteModal } from '../../lib/routeModal';
import { DecorativeIcon, ErrorNotice } from '../ui';

const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-600 dark:focus-visible:ring-mint-300';
const detail = 'text-xs leading-5 text-ink-600 dark:text-ink-300';
const title = 'text-sm font-semibold text-ink-900 dark:text-ink-50';
const button = 'text-sm font-semibold text-mint-800 dark:text-mint-200';
const PAGE_SIZE = 6;

type Props = {
  scope: BalanceChangeScope;
  accounts: readonly AccountRow[];
  labels?: ReadonlyMap<string, string>;
  chartVersion: number;
  refresh: () => void;
};

function ChangeGroup({ heading, entries, labels, scope, fallback, total }: {
  labels?: ReadonlyMap<string, string>;
  heading: string;
  entries: AccountBalanceChange[];
  scope: BalanceChangeScope;
  fallback: () => unknown;
  total?: string;
}) {
  const open = useRouteModal();
  const { colors } = useTheme();
  const [offset, setOffset] = useState(0);
  const target = useRef<Text>(null);
  const turning = useRef(false);
  const start = Math.min(offset, Math.max(0, Math.ceil(entries.length / PAGE_SIZE) - 1) * PAGE_SIZE);
  const end = Math.min(start + PAGE_SIZE, entries.length);
  const { first, last, currency, metric } = scope;
  const formatDay = (date: string) => date.slice(0, 4) === last.date.slice(0, 4) ? formatShortDate(date) : formatFullDate(date);
  const money = (amount: number) => formatMoney(amount, { currency });
  function turnTo(next: number) {
    turning.current = true;
    setOffset(next);
  }
  useLayoutEffect(() => {
    if (!turning.current || !target.current) return;
    turning.current = false;
    if (Platform.OS === 'web') target.current.focus();
    else AccessibilityInfo.sendAccessibilityEvent(target.current, 'focus');
  }, [offset]);

  if (!entries.length) return null;
  return (
    <View className="gap-1">
      <View className="flex-row flex-wrap items-baseline justify-between gap-x-2 px-2">
        <Text ref={target} tabIndex={-1} accessibilityRole="header" aria-level={2} className={title}>
          {heading}{entries.length > PAGE_SIZE ? ` · ${start + 1}–${end} of ${entries.length}` : ''}
        </Text>
        {total ? <Text className={`max-w-full tabular-nums web:[overflow-wrap:anywhere] ${title}`}>{total}</Text> : null}
      </View>
      {entries.slice(start, end).map((entry) => {
        const { start: opening, end: closing, unverifiedStart, unverifiedEnd, changeCents } = entry;
        const change = changeCents === null ? null : formatMoney(changeCents, { currency, signDisplay: 'exceptZero' });
        const favorable = changeCents !== null && (metric === 'liabilities' ? changeCents < 0 : changeCents > 0);
        const tone = !changeCents ? 'text-ink-700 dark:text-ink-200' :
          favorable ? 'text-positive dark:text-mint-300' : 'text-negative dark:text-red-300';
        const carried = [
          opening && opening.date !== first.date ? `Start from ${formatDay(opening.date)}` : null,
          closing && closing.date !== last.date ? `End from ${formatDay(closing.date)}` : null,
        ].filter(Boolean);
        const unverified = [
          unverifiedStart && `Start from ${formatDay(unverifiedStart.date)} · ${unverifiedStart.currency ?? 'currency unverified'}`,
          unverifiedEnd && `End from ${formatDay(unverifiedEnd.date)} · ${unverifiedEnd.currency ?? 'currency unverified'}`,
        ].filter(Boolean);
        const name = labels?.get(entry.id) ?? entry.name;
        const label = [
          name, entry.hidden ? 'Hidden from account list' : null,
          opening ? `Start ${money(opening.cents)} on ${formatFullDate(opening.date)}` : !unverifiedStart ? 'No opening balance' : null,
          closing ? `End ${money(closing.cents)} on ${formatFullDate(closing.date)}` : !unverifiedEnd ? 'No closing balance' : null,
          ...unverified,
          change ? `Change ${change}` : null, 'Open balance history',
        ].filter(Boolean).join('. ');
        return (
          <Pressable key={entry.id} accessibilityRole="button" accessibilityLabel={label}
            onPress={(event) => open({ pathname: '/account/history', params: {
              id: entry.id, from: first.date, to: last.date,
            } }, event.currentTarget, fallback)}
            className={`min-h-14 flex-row items-center gap-1 rounded-xl px-2 py-2 hover:bg-white active:bg-white dark:hover:bg-ink-800 dark:active:bg-ink-800 ${focus}`}>
            <View className="min-w-0 flex-1 gap-0.5">
              <View className="flex-row flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
                <Text className="max-w-full text-sm font-medium leading-5 text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">
                  {name}{entry.hidden ? ' · Hidden' : ''}
                </Text>
                {change ? <Text className={`max-w-full text-sm font-semibold tabular-nums web:[overflow-wrap:anywhere] ${tone}`}>{change}</Text> : null}
              </View>
              {closing ? (
                <Text className={`tabular-nums web:[overflow-wrap:anywhere] ${detail}`}>
                  {opening ? `${money(opening.cents)} → ${money(closing.cents)}` : `Ending balance ${money(closing.cents)}`}
                </Text>
              ) : opening ? <Text className={`tabular-nums web:[overflow-wrap:anywhere] ${detail}`}>Opening balance {money(opening.cents)}</Text> : null}
              {carried.length ? <Text className={detail}>{carried.join(' · ')}</Text> : null}
              {unverified.map((source) => <Text key={String(source)} className={detail}>{source}</Text>)}
            </View>
            <DecorativeIcon name="chevron-forward" size={14} color={colors.textMuted} />
          </Pressable>
        );
      })}
      {entries.length > PAGE_SIZE ? (
        <View className="flex-row justify-between">
          {([['Previous', start - PAGE_SIZE], ['Next', end]] as const).map(([label, next]) => (
            <Pressable key={label} disabled={next < 0 || next >= entries.length} accessibilityRole="button"
              accessibilityLabel={`${label} accounts, ${heading}`} onPress={() => turnTo(next)}
              className={`min-h-11 justify-center rounded-xl px-2 disabled:opacity-40 ${focus}`}>
              <Text className={button}>{label}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
    </View>
  );
}

function Evidence({ scope, accounts, labels, chartVersion, refresh, fallback }: Props & { fallback: () => unknown }) {
  const client = useClient();
  const { first, last, currency, metric, viewerId, householdId } = scope;
  const result = useQuery({
    queryKey: ['financial-chart', 'changes', viewerId, householdId, currency, metric, first.date, last.date,
      chartVersion, accounts.map(({ id, updated_at }) => [id, updated_at])],
    queryFn: ({ signal }) => fetchBalanceChanges(client, accounts, scope, signal),
    retry: false, gcTime: 0, refetchOnWindowFocus: 'always', refetchOnReconnect: 'always',
  });
  if (result.isError || result.isPaused) return (
    <ErrorNotice message={result.isPaused ? 'Reconnect to check the balances behind this chart.'
      : result.error instanceof RangeError ? 'These amounts are too large to compare accurately.'
        : 'Couldn’t confirm the balances behind this chart. Refresh to compare them again.'}
      onRetry={() => { refresh(); void result.refetch(); }} />
  );
  if (result.isFetching || !result.data) return (
    <Text accessibilityLiveRegion="polite" className={`px-2 py-3 ${detail}`}>Checking balances…</Text>
  );
  const { comparable, newBalances, missing, unverified = [], changeCents, newBalanceCents } = result.data;
  const dates = `${formatFullDate(first.date)} to ${formatFullDate(last.date)}`;
  const debts = metric === 'netWorth' && [...comparable, ...newBalances].some((row) => !row.asset);
  return (
    <View className="gap-4 pb-2 pt-1">
      <View className="gap-1 px-2">
        <Text className={detail}>{dates} · {currency}</Text>
        {debts ? <Text className={detail}>Debt reduces net worth. Paying it down adds to the change.</Text> : null}
        {metric === 'liabilities' ? <Text className={detail}>A decrease means less owed. A negative balance is a credit.</Text> : null}
      </View>
      <ChangeGroup labels={labels} entries={comparable} heading={newBalances.length || missing.length || unverified.length ? 'Same accounts' : 'Total change'}
        total={formatMoney(changeCents, { currency, signDisplay: 'exceptZero' })} scope={scope} fallback={fallback} />
      {newBalances.length ? (
        <View className="gap-1">
          <Text className={`px-2 ${detail}`}>These accounts have no opening balance on file. Their ending balances are separate from the change above.</Text>
          <ChangeGroup labels={labels} entries={newBalances} heading="New to this chart" total={formatMoney(newBalanceCents, { currency })} scope={scope} fallback={fallback} />
        </View>
      ) : null}
      <ChangeGroup labels={labels} entries={missing} heading="No balance on file by this date" scope={scope} fallback={fallback} />
      {unverified.length ? (
        <View className="gap-1">
          <Text className={`px-2 ${detail}`}>These accounts have a reading in a different or unverified currency on one or both dates.</Text>
          <ChangeGroup labels={labels} entries={unverified} heading="Currency needs verification" scope={scope} fallback={fallback} />
        </View>
      ) : null}
    </View>
  );
}

/** Mount the evidence query only when the reader requests it. */
export function BalanceChanges(props: Props) {
  const { colors } = useTheme();
  const [expanded, setExpanded] = useState(false);
  const trigger = useRef<View>(null);
  const id = useId();
  const coverage = props.scope.last.coverage;
  const count = coverage && coverage.coveredAccounts === coverage.eligibleAccounts ? coverage.eligibleAccounts : 0;
  return (
    <View className={`mx-3 mb-1 rounded-2xl sm:mx-4 ${expanded ? 'bg-ink-50 px-1 dark:bg-ink-950' : ''}`}>
      <Pressable ref={trigger} accessibilityRole="button" accessibilityState={{ expanded }}
        aria-expanded={expanded} aria-controls={id} onPress={() => setExpanded((open) => !open)}
        className={`min-h-11 flex-row flex-wrap items-center gap-x-2 rounded-xl px-1.5 hover:bg-ink-50 dark:hover:bg-ink-800 ${focus}`}>
        <DecorativeIcon name="analytics-outline" size={17} color={colors.accent} />
        <Text className={`min-w-[106px] flex-1 ${button}`}>What changed?</Text>
        {count > 0 ? <Text className={detail}>{count} {count === 1 ? 'account' : 'accounts'}</Text> : null}
        <DecorativeIcon name={expanded ? 'chevron-up' : 'chevron-down'} size={16} color={colors.accent} />
      </Pressable>
      <View nativeID={id}>
        {expanded ? <Evidence {...props} fallback={() => trigger.current} /> : null}
      </View>
    </View>
  );
}
