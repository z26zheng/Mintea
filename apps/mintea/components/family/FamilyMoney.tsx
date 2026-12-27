import { useReportingDate } from '../../lib/useReportingDate';
import { useId, useRef, useState } from 'react';
import { Pressable, Text, View, useWindowDimensions } from 'react-native';
import { Link } from 'expo-router';
import {
  accountDisplayBalance,
  formatFullDate,
  formatShortDate,
  reportPeriodBounds,
  type AccountRow,
  type FamilyWorkspace,
  type MinteaClient,
} from '@mintea/core';

import { Badge, Button, Card, ErrorNotice, IconBadge, SegmentedControl, Skeleton } from '../ui';
import { LeafContours } from '../overview/MonthlyCards';
import { useFamilyReveal } from './useFamilyReveal';
import { familyCurrency, familyMoneyForCurrency, formatFamilyAmount, sharedAccountKey, type FamilyMovement } from '../../lib/familyMoney';
import { useRememberRouteModal } from '../../lib/routeModal';
import { useFamilyActivity } from '../../lib/useFamilyMoney';

const PERIODS = [
  { value: 'thisMonth', label: 'This month' },
  { value: 'lastMonth', label: 'Last month' },
] as const;
const ROW_BATCH = 12;
const amountText = 'text-sm font-semibold text-ink-900 dark:text-ink-50';
const secondary = 'text-sm leading-5 text-ink-600 dark:text-ink-300';

type Period = typeof PERIODS[number]['value'];
const ACTIVITY_LABELS = { in: 'Gross money in', out: 'Gross money out', net: 'Net flow' } as const;
type ActivityTotal = keyof typeof ACTIVITY_LABELS;

function FamilyAmount({ cents, currency, size = 'sm', onGreen = false, signed = false }: {
  cents: number | null;
  currency: string;
  size?: 'sm' | 'lg' | 'xl';
  onGreen?: boolean;
  signed?: boolean;
}) {
  const text = cents === null ? 'Unavailable' : `${signed && cents > 0 ? '+' : ''}${formatFamilyAmount(cents, currency)}`;
  const font = { sm: 'text-sm', lg: 'text-xl', xl: 'text-3xl' }[size];
  return <Text className={`${font} min-w-0 font-semibold tabular-nums web:[overflow-wrap:anywhere] ${onGreen ? 'text-white' : 'text-ink-900 dark:text-ink-50'}`}>{text}</Text>;
}

function FlowDetail({ id, label, rows, currency, accounts, limit, setLimit, targets }: {
  id: string;
  label: string;
  rows: FamilyMovement[];
  currency: string;
  accounts: AccountRow[];
  limit: number;
  setLimit: (limit: number) => void;
  targets: Map<string, View>;
}) {
  const [notice, setNotice] = useState('');
  const trigger = useRef<View>(null);
  const rememberRoute = useRememberRouteModal();
  const { reveal, rowRef } = useFamilyReveal();
  const names = new Map(accounts.map(({ id, name }) => [id, name]));
  return (
    <View nativeID={id} className="rounded-xl border border-ink-200 px-3 dark:border-ink-800">
      <Text accessibilityRole="header" aria-level={4} className={`${amountText} pt-3`}>{label} activity</Text>
      {rows.slice(0, limit).map((row, index) => {
        const account = names.get(row.account_id) ?? 'Shared account';
        const adjustment = row.adjustment === 'spendingCredit' ? 'Spending credit'
          : row.adjustment === 'incomeReversal' ? 'Income reversal' : null;
        const details = [account, row.categoryName ?? 'Uncategorized', adjustment, row.parent_id ? 'Split allocation' : null].filter(Boolean);
        const accessibleLabel = [row.description, formatFullDate(row.date), ...details, formatFamilyAmount(row.amount_cents, currency)].join(', ');
        const href = { pathname: '/transaction/[id]' as const, params: { id: row.id } };
        return (
          <Link key={row.id} href={href} asChild>
            <Pressable ref={(node) => {
              if (node) targets.set(row.id, node);
              else targets.delete(row.id);
            }} accessibilityRole="link" accessibilityLabel={accessibleLabel}
              onPress={(event) => rememberRoute(href, event.currentTarget, () => targets.get(row.id) ?? targets.get('summary'))}
              className={`flex-row items-center gap-3 rounded py-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-700 dark:focus-visible:ring-mint-300 ${index ? 'border-t border-ink-100 dark:border-ink-800' : ''}`}>
              <View className="min-w-0 flex-1">
                <Text ref={(node) => rowRef(row.id, node)} tabIndex={-1} accessibilityLabel={accessibleLabel}
                  className={`${amountText} rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-700 dark:focus-visible:ring-mint-300 web:[overflow-wrap:anywhere]`}>{row.description}</Text>
                <Text className="mt-0.5 text-xs leading-5 text-ink-600 dark:text-ink-300">
                  {[formatShortDate(row.date), ...details].join(' · ')}
                </Text>
              </View>
              <View className="max-w-[46%]"><FamilyAmount cents={row.amount_cents} currency={currency} signed /></View>
            </Pressable>
          </Link>
        );
      })}
      {rows.length > limit ? (
        <Button ref={trigger} label="Show more activity" onPress={() => {
          const nextLimit = limit + ROW_BATCH;
          const count = reveal(rows.slice(0, limit).map(({ id }) => id), rows.slice(0, nextLimit).map(({ id }) => id), trigger.current);
          setLimit(nextLimit);
          setNotice(`${count} more ${count === 1 ? 'entry' : 'entries'} shown.${nextLimit >= rows.length ? ' End of activity.' : ''}`);
        }} variant="ghost" className="self-start" />
      ) : null}
      <Text accessibilityLiveRegion="polite" aria-live="polite" className="sr-only">{notice}</Text>
    </View>
  );
}

function ActivityAmount({ label, cents, currency, selected, onPress, count, detailId, stacked }: {
  label: string;
  cents: number | null;
  currency: string;
  selected: boolean;
  onPress: () => void;
  count: number;
  detailId: string;
  stacked: boolean;
}) {
  const className = `rounded-xl px-3 py-3 ${stacked
    ? 'min-h-14 flex-row flex-wrap items-center justify-between gap-x-3 gap-y-1'
    : 'min-h-[100px] min-w-[105px] flex-1 justify-between gap-2'}`;
  const title = <Text className="text-sm font-medium text-ink-600 dark:text-ink-300">{label}</Text>;
  const amount = <FamilyAmount cents={cents} currency={currency} size="lg" />;
  const disclosure = count > 0
    ? <Text className="text-xs font-medium text-mint-800 dark:text-mint-300">{selected ? 'Hide activity' : 'View activity'}</Text>
    : null;
  const children = stacked ? (
    <>
      <View className="min-w-[100px] flex-1 gap-1">{title}{disclosure}</View>
      <View className="max-w-full shrink-0">{amount}</View>
    </>
  ) : <>{title}{amount}{disclosure}</>;
  if (!count) return <View className={`${className} bg-ink-50 dark:bg-ink-950/60`}>{children}</View>;
  const amountLabel = cents === null ? 'amount unavailable' : formatFamilyAmount(cents, currency);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${label}, ${amountLabel}, ${count} ${count === 1 ? 'entry' : 'entries'}`}
      aria-expanded={selected}
      aria-controls={selected ? detailId : undefined}
      accessibilityState={{ expanded: selected }}
      onPress={onPress}
      className={`${className} focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500 ${selected
        ? 'bg-mint-100 dark:bg-mint-950' : 'bg-mint-50 hover:bg-mint-100 dark:bg-mint-950/45 dark:hover:bg-mint-950'}`}
    >
      {children}
    </Pressable>
  );
}

export function FamilyMoney({ client, readerId, workspace, accounts, accessPending, onManage, onMyActivity }: {
  client: MinteaClient;
  readerId: string;
  workspace: FamilyWorkspace;
  accounts: AccountRow[];
  accessPending: boolean;
  onManage: () => void;
  onMyActivity: () => void;
}) {
  const [period, setPeriod] = useState<Period>('thisMonth');
  const [selection, setSelection] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<ActivityTotal | null>(null);
  // The row list unmounts during access verification. Retain only the page
  // size and current controls so Back can focus the same reverified entry.
  const [page, setPage] = useState<{ scope: string; limit: number } | null>(null);
  const targets = useRef(new Map<string, View>()).current;
  const detailId = useId();
  const { width, fontScale } = useWindowDimensions();
  const [activityWidth, setActivityWidth] = useState(0);
  const today = useReportingDate(workspace.household.timezone);
  const range = reportPeriodBounds({ preset: period }, today).current;
  const activity = useFamilyActivity(client, readerId, workspace.household.id, accounts, range, !accessPending);
  const movements = activity.data?.kind === 'ready' && !activity.isError && !activity.isPaused ? activity.data.transactions : [];
  const currencies = [...new Set([...accounts, ...movements].map(({ currency }) => familyCurrency(currency))
    .filter((currency): currency is string => currency !== null))].sort();
  const preferred = familyCurrency(workspace.household.default_currency);
  const currency = selection && currencies.includes(selection) ? selection
    : preferred && currencies.includes(preferred) ? preferred : currencies[0] ?? preferred ?? 'USD';
  const money = familyMoneyForCurrency(accounts, movements, workspace.household.id, currency);
  const totals = {
    in: { cents: money.inCents, rows: money.incoming },
    out: { cents: money.outCents, rows: money.outgoing },
    net: { cents: money.netCents, rows: money.movements },
  };
  const longestAmount = Math.max(...Object.values(totals).map(({ cents }) =>
    cents === null ? 'Unavailable'.length : formatFamilyAmount(cents, currency).length));
  const stackTotals = (activityWidth || width - 72) < (Math.max(106, longestAmount * 12) * Math.max(1, fontScale) + 24) * 3 + 16;
  const detailScope = `${sharedAccountKey(accounts)}:${currency}:${expanded}:${range.start}:${range.end}`;
  const adjustments = [
    { cents: money.spendingCreditsCents, label: ACTIVITY_LABELS.in, kind: 'spending credits' },
    { cents: money.incomeReversalsCents, label: ACTIVITY_LABELS.out, kind: 'income reversals' },
  ].flatMap(({ cents, label, kind }) => cents && cents > 0 ? [`${label} includes ${formatFamilyAmount(cents, currency)} in ${kind}.`] : []);
  const owners = new Map(workspace.members.map((member) => [member.user_id, member.display_name || member.email]));

  if (accessPending || (activity.data?.kind === 'changed' && activity.isFetching)) {
    return <Card className="gap-4 p-4"><Text className={secondary}>Checking shared account access…</Text><Skeleton className="h-20 w-full rounded-lg" /></Card>;
  }
  if (activity.data?.kind === 'changed') {
    return <ErrorNotice message="Shared account access changed while loading." onRetry={() => { void activity.refetch(); }} />;
  }
  if (!accounts.length) {
    return (
      <Card className="items-start gap-3 p-5 sm:p-6">
        <IconBadge name="wallet-outline" size={42} />
        <Text accessibilityRole="header" aria-level={3} className="text-lg font-semibold text-ink-900 dark:text-ink-50">No shared accounts yet</Text>
        <Text className={secondary}>Choose which of your accounts the family can see.</Text>
        <Button label="Manage account visibility" variant="secondary" onPress={onManage} />
      </Card>
    );
  }

  return (
    <View className="gap-4">
      {currencies.length > 1 ? (
        <View className="flex-row flex-wrap items-center gap-2">
          <Text className={secondary}>Currency</Text>
          {currencies.map((code) => (
            <Pressable key={code} accessibilityRole="button" accessibilityState={{ selected: code === currency }}
              aria-pressed={code === currency} onPress={() => { setSelection(code); setExpanded(null); }}
              className={`min-h-11 justify-center rounded-lg px-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500 ${code === currency ? 'bg-mint-100 dark:bg-mint-950' : 'bg-ink-100 dark:bg-ink-800'}`}>
              <Text className={amountText}>{code}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      <View className="gap-2 overflow-hidden rounded-[22px] bg-[#0A4937] p-4 sm:p-6">
        <LeafContours />
        <Text accessibilityRole="header" aria-level={3} className="text-base font-semibold text-mint-100">Shared net balance</Text>
        {money.balances.length ? (
          <>
            <FamilyAmount cents={money.balanceCents} currency={currency} size="xl" onGreen />
            <Text className="text-sm leading-5 text-mint-100">
              {money.balances.length} shared {money.balances.length === 1 ? 'account' : 'accounts'} · {currency}
            </Text>
          </>
        ) : <Text className="text-sm leading-5 text-mint-100">No shared balances in {currency}.</Text>}
      </View>
      <View className="gap-4 lg:flex-row lg:items-start">
        <Card className="min-w-0 gap-4 p-4 sm:p-5 lg:flex-[1.35]">
          <View className="flex-row items-start gap-3">
            <IconBadge name="swap-horizontal-outline" size={42} />
            <View className="min-w-0 flex-1">
              <Text accessibilityRole="header" aria-level={3} className="text-lg font-semibold text-ink-900 dark:text-ink-50">Shared activity</Text>
              <Text className={secondary}>{formatFullDate(range.start)} – {formatFullDate(range.end)} · {currency}</Text>
            </View>
          </View>
          <SegmentedControl options={[...PERIODS]} value={period} onChange={(value) => { setPeriod(value); setExpanded(null); }} />
          {activity.isPaused || activity.isError ? (
            <ErrorNotice message="Could not verify shared activity. Try refreshing." onRetry={() => { void activity.refetch(); }} />
          ) : activity.isPending ? (
            <Skeleton className="h-24 w-full rounded-xl" />
          ) : activity.data?.kind === 'limited' ? (
            <Text className={secondary}>This period has too many entries to show a complete total. Choose another period.</Text>
          ) : (
            <>
              <View onLayout={(event) => setActivityWidth(event.nativeEvent.layout.width)}
                ref={(node) => {
                  if (node) targets.set('summary', node);
                  else targets.delete('summary');
                }}
                tabIndex={-1} role="group" accessibilityLabel="Shared cash flow"
                className={stackTotals ? 'gap-2' : 'flex-row flex-wrap gap-2'}>
                {(['in', 'out', 'net'] as const).map((total) => (
                  <ActivityAmount key={total} label={ACTIVITY_LABELS[total]} cents={totals[total].cents} currency={currency}
                    count={totals[total].rows.length} selected={expanded === total} detailId={detailId} stacked={stackTotals}
                    onPress={() => { setPage(null); setExpanded(expanded === total ? null : total); }} />
                ))}
              </View>
              {adjustments.length > 0 ? <Text className={secondary}>
                {adjustments.join(' ')} Reports subtracts spending credits from spending and income reversals from income.
              </Text> : null}
              {expanded && totals[expanded].rows.length > 0 ? (
                <FlowDetail key={detailScope} id={detailId} targets={targets}
                  limit={page?.scope === detailScope ? page.limit : ROW_BATCH} setLimit={(limit) => setPage({ scope: detailScope, limit })}
                  label={ACTIVITY_LABELS[expanded]} rows={totals[expanded].rows} currency={currency} accounts={accounts} />
              ) : null}
              <Text className={secondary}>Posted activity on shared accounts, excluding transfers and hidden entries. Compare with Cash flow in Reports using the same accounts, dates and currency.</Text>
            </>
          )}
          <Button label="My attributed activity" variant="secondary" className="self-start" onPress={onMyActivity} />
        </Card>
        <Card className="min-w-0 gap-3 p-4 sm:p-5 lg:flex-1">
          <View className="flex-row items-start gap-3">
            <IconBadge name="wallet-outline" size={42} />
            <View className="min-w-0 flex-1">
              <Text accessibilityRole="header" aria-level={3} className="text-lg font-semibold text-ink-900 dark:text-ink-50">Shared accounts</Text>
              <Text className={secondary}>Recorded balances · {currency}</Text>
            </View>
          </View>
          {money.balances.length ? (
            <>
              {money.balances.map((account) => {
                const balance = accountDisplayBalance(account);
                return (
                  <View key={account.id} className="min-h-12 flex-row items-center gap-3 border-t border-ink-100 py-2 dark:border-ink-800">
                    <View className="min-w-0 flex-1">
                      <Text className={amountText}>{account.name}</Text>
                      <Text className="mt-0.5 text-xs leading-5 text-ink-600 dark:text-ink-300">
                        {account.owner_user_id === readerId ? 'You' : owners.get(account.owner_user_id) ?? 'Family member'}{account.mask ? ` · •••• ${account.mask}` : ''}
                      </Text>
                    </View>
                    <View className="max-w-[48%] items-end gap-1">
                      <FamilyAmount cents={balance.cents} currency={currency} />
                      {balance.isOwed ? <Badge label="Owed" tone="neutral" /> : null}
                      {!account.is_asset && account.current_balance_cents > 0 ? <Badge label="Credit" tone="neutral" /> : null}
                    </View>
                  </View>
                );
              })}
            </>
          ) : <Text className={secondary}>No shared account balances are recorded in {currency}.</Text>}
        </Card>
      </View>
    </View>
  );
}
