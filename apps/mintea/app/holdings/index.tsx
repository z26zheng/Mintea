import { useReportingDate } from '../../lib/useReportingDate';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, Platform, Pressable, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  accountBalanceHistoryKey, deleteInvestmentHolding, fetchInvestmentAccounts, fetchInvestmentHoldings, fetchProfile,
  isInvestmentReturnAccount, queryKeys, saveInvestmentHolding, summarizeInvestmentHoldings,
  type AccountRow, type HoldingFields, type InvestmentHoldingRow, type ValuedHolding,
} from '@mintea/core';
import { summarizeHoldingExposure } from '@mintea/core/domain/holdings';

import { useAuth } from '../../lib/auth';
import { accountChoiceLabel, distinguishAccounts } from '../../lib/accountDisambiguation';
import { retainedReview } from '../../lib/retainedReview';
import { useDismiss } from '../../lib/useDismiss';
import { useMotionAllowed } from '../../lib/useMotionAllowed';
import { useRememberRouteModal } from '../../lib/routeModal';
import { moveInlineRadio } from '../../lib/choiceKeyboard';
import { AccountPicker } from '../../components/AccountPicker';
import { RequireAuth } from '../../components/RequireAuth';
import { WorkspacePage, useWorkspaceSidebar } from '../../components/WorkspacePage';
import { HoldingEditor } from '../../components/holdings/HoldingEditor';
import { HoldingImport } from '../../components/holdings/HoldingImport';
import { HoldingOpenLots } from '../../components/holdings/HoldingOpenLots';
import { HoldingPriceHistory } from '../../components/holdings/HoldingPriceHistory';
import { HoldingMovers, type HoldingMoverPeriod } from '../../components/holdings/HoldingMovers';
import { InvestmentComparison } from '../../components/holdings/InvestmentComparison';
import { InvestmentReturn } from '../../components/holdings/InvestmentReturn';
import { RecordedInvestmentSales } from '../../components/holdings/RecordedInvestmentSales';
import { PortfolioInsights, type HoldingFilter, type Portfolio } from '../../components/holdings/PortfolioInsights';
import { PortfolioStart } from '../../components/holdings/PortfolioStart';
import { PortfolioBalanceTrend } from '../../components/holdings/PortfolioBalanceTrend';
import { PortfolioAccount } from '../../components/holdings/PortfolioPositions';
import { HoldingExposure, type Exposure } from '../../components/holdings/HoldingExposure';
import { DialogFocusReturn } from '../../components/DialogFocusReturn';
import { Button, Card, EmptyState, ErrorNotice, IconButton, SegmentedControl, Skeleton } from '../../components/ui';

const muted = 'text-sm leading-5 text-ink-600 dark:text-ink-400';

function matchesFilter(position: ValuedHolding, filter: HoldingFilter, contributors: ReadonlySet<string>): boolean {
  switch (filter.kind) {
    case 'exposure': return contributors.has(position.id);
    case 'position': return position.id === filter.id;
    case 'basis': return position.gainCents !== null;
  }
}

function Holdings() {
  const { client, session, mfaStatus, sessionScope, isCurrentSession } = useAuth();
  const router = useRouter();
  const rememberModal = useRememberRouteModal();
  const { currency: initialCurrency, accountId: routeAccount } = useLocalSearchParams<{ currency?: string; accountId?: string }>();
  const dismiss = useDismiss('/(tabs)/accounts');
  const sidebar = useWorkspaceSidebar();
  const queryClient = useQueryClient();
  const user = session?.user.id;
  const [verifiedHousehold, setVerifiedHousehold] = useState<string | null>(null);
  const [focused, setFocused] = useState(false);
  const [pickedCurrency, setPickedCurrency] = useState<string | null>(null);
  const [chosenAccount, setChosenAccount] = useState<string | null | undefined>(undefined);
  const [pickingAccount, setPickingAccount] = useState<'holdings' | 'return' | null>(null);
  const [positionsFilter, setPositionsFilter] = useState<HoldingFilter | null>(null);
  const [view, setView] = useState<'overview' | 'movers' | 'positions'>('overview');
  const [moverSelection, setMoverSelection] = useState<{ scope: string; period: HoldingMoverPeriod }>();
  const [showTools, setShowTools] = useState(false);
  const [expandedPosition, setExpandedPosition] = useState<string>();
  const [editor, setEditor] = useState<{ accountId: string; requestId: string; existing?: InvestmentHoldingRow } | null>(null);
  const [importOpened, setImportOpened] = useState<{ household: string; initialAccount: string } | null>(null);
  const [historyOpened, setHistoryOpened] = useState<InvestmentHoldingRow | null>(null);
  const [lotsOpened, setLotsOpened] = useState<{ holding: InvestmentHoldingRow; ownerId: string; household: string } | null>(null);
  const [returnOpened, setReturnOpened] = useState<AccountRow | null>(null);
  const [comparisonOpened, setComparisonOpened] = useState<{ scope: string; sessionScope: object } | null>(null);
  const [salesOpened, setSalesOpened] = useState<{ household: string; owner: string; accountId: string | null } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const motionAllowed = useMotionAllowed();
  const scroll = useRef<ScrollView>(null);
  const pageHeading = useRef<Text>(null);
  const positionsHeading = useRef<Text>(null);
  const revealPositions = useRef(false);
  const addButton = useRef<View>(null);
  const importButton = useRef<View>(null);
  const returnButton = useRef<View>(null);
  const comparisonButton = useRef<View>(null);
  const salesButton = useRef<View>(null);
  const historyLink = useRef<View>(null);
  const returnHistoryFocus = useRef(false);
  const activeMutation = useRef(false);

  const profile = useQuery({
    queryKey: [...queryKeys.profile, user],
    queryFn: () => fetchProfile(client),
    enabled: !!user,
    staleTime: 5 * 60 * 1000,
    refetchOnMount: 'always',
    refetchOnWindowFocus: 'always',
    refetchOnReconnect: 'always',
  });
  const household = profile.data?.id === user ? profile.data?.household_id : undefined;
  const timezone = profile.isSuccess && profile.isFetchedAfterMount && !profile.isPaused && household ? profile.data.timezone : undefined;
  const observedDay = useReportingDate(timezone ?? 'UTC');
  const today = timezone ? observedDay : '';
  // Retain an in-progress dialog through a failed refresh, but keep it hidden
  // until a current calendar is available for the original viewer and household.
  const lastCalendar = useRef<{ user: string; household: string; today: string } | null>(null);
  useLayoutEffect(() => {
    if (today && user && household) lastCalendar.current = { user, household, today };
  }, [household, today, user]);
  const previous = lastCalendar.current;
  const dialogDay = today || (previous && previous.user === user && previous.household === household ? previous.today : '');
  const calendarUnavailable = profile.isPaused || profile.isError || (!timezone && profile.isFetchedAfterMount && !profile.isFetching);
  const accountsQuery = useQuery({
    queryKey: [...queryKeys.accounts, 'holdings-scope', user, household],
    queryFn: () => fetchInvestmentAccounts(client, household!),
    enabled: Boolean(timezone && household),
    staleTime: 0,
    refetchOnWindowFocus: 'always',
    refetchInterval: focused ? 60_000 : false,
  });
  const refetchAccounts = accountsQuery.refetch;
  useFocusEffect(useCallback(() => {
    setVerifiedHousehold(null);
    setFocused(true);
    let active = true;
    if (household && timezone) {
      void refetchAccounts().then(() => {
        if (active) setVerifiedHousehold(household);
      });
    }
    return () => { active = false; setFocused(false); };
  }, [household, refetchAccounts, timezone]));

  const accounts = useMemo(() => accountsQuery.data ?? [], [accountsQuery.data]);
  // Choose qualifiers before filtering by currency or by individual account.
  // Only account fields are needed here. Private connection hints stay in bank settings.
  const qualifiers = useMemo(() => user && household
    ? distinguishAccounts(accounts, new Map(), { viewerId: user, householdId: household })
    : new Map<string, string>(), [accounts, household, user]);
  const selectedId = chosenAccount === undefined ? routeAccount : chosenAccount;
  const selectedAccount = accounts.find(({ id }) => id === selectedId);
  const selectedLabel = selectedAccount && accountChoiceLabel(selectedAccount, qualifiers);
  const scopedAccounts = useMemo(() => selectedId ? accounts.filter(({ id }) => id === selectedId) : accounts, [accounts, selectedId]);
  const scope = useMemo(() => accounts.map((account) => account.id).sort().join(','), [accounts]);
  const holdingsPrefix = ['holdings', user, household] as const;
  const verified = Boolean(timezone && household && verifiedHousehold === household);
  const holdingsQuery = useQuery({
    queryKey: [...holdingsPrefix, scope],
    queryFn: () => fetchInvestmentHoldings(client),
    enabled: verified && scopedAccounts.length > 0 && !accountsQuery.isError,
    refetchOnWindowFocus: 'always',
    refetchOnMount: 'always',
    refetchInterval: focused && view === 'movers' ? 60_000 : false,
  });
  const scopedHoldings = useMemo(() => {
    const scopedIds = new Set(scopedAccounts.map(({ id }) => id));
    return (holdingsQuery.data ?? []).filter((row) => scopedIds.has(row.account_id));
  }, [holdingsQuery.data, scopedAccounts]);
  const currencyCodes = [...new Set([...scopedAccounts.map((account) => account.currency), ...scopedHoldings.map((row) => row.currency)])]
    .filter((code) => /^[A-Z]{3}$/.test(code)).sort();
  const profileCurrency = profile.data?.currency ?? 'USD';
  const preferredCurrency = selectedAccount?.currency ?? (initialCurrency && currencyCodes.includes(initialCurrency) ? initialCurrency : profileCurrency);
  const currency = pickedCurrency && currencyCodes.includes(pickedCurrency) ? pickedCurrency
    : currencyCodes.includes(preferredCurrency) ? preferredCurrency : currencyCodes[0] ?? profileCurrency;
  const holdingsInCurrency = useMemo(() => scopedHoldings.filter((row) => row.currency === currency), [scopedHoldings, currency]);
  const holdingsScope = JSON.stringify([user, household, selectedId ?? null, currency]);

  const owners = scopedAccounts.filter((account) => account.owner_user_id === user);
  const importAccounts = owners.filter((account) => !account.merged_into_account_id);
  const addAccounts = owners.filter((account) => account.currency === currency);
  const firstAddAccount = addAccounts[0];
  const loading = profile.isPending || (!verified && !accountsQuery.isError) || (scopedAccounts.length > 0 && holdingsQuery.isPending);
  const loadError = profile.error ?? accountsQuery.error ?? (scopedAccounts.length > 0 ? holdingsQuery.error : null);
  useEffect(() => {
    if (Platform.OS === 'web' || !focused || loading || !returnHistoryFocus.current) return;
    const frame = requestAnimationFrame(() => {
      const target = historyLink.current ?? pageHeading.current;
      if (!target) return;
      returnHistoryFocus.current = false;
      AccessibilityInfo.sendAccessibilityEvent(target, 'focus');
    });
    return () => cancelAnimationFrame(frame);
  }, [focused, loading]);
  const compare = !accountsQuery.isPaused && !holdingsQuery.isPaused;
  const { portfolio, exposure, valuationError } = useMemo(() => {
    let portfolio: Portfolio | null = null;
    let exposure: Exposure | null = null;
    let valuationError: string | null = null;
    if (!today || loading || loadError || !scopedAccounts.length) return { portfolio, exposure, valuationError };
    try {
      portfolio = summarizeInvestmentHoldings(scopedAccounts, scopedHoldings, currency, today);
      if (compare && portfolio.positions.length > 0) exposure = summarizeHoldingExposure(scopedAccounts, portfolio.positions, scopedHoldings, currency, today);
    } catch (error) {
      valuationError = error instanceof Error ? error.message : 'Unable to total these holdings.';
    }
    return { portfolio, exposure, valuationError };
  }, [compare, currency, loadError, loading, scopedAccounts, scopedHoldings, today]);
  const refreshHoldings = () => queryClient.invalidateQueries({ queryKey: holdingsPrefix });
  const save = useMutation({
    mutationFn: (input: Parameters<typeof saveInvestmentHolding>[1]) => saveInvestmentHolding(client, input),
    onSuccess: async (row, input) => {
      await refreshHoldings();
      setPickedCurrency(row.currency);
      setPositionsFilter(null);
      setNotice(input.existing ? 'Holding updated.' : 'Holding added.');
      setEditor(null);
    },
    onError: refreshHoldings,
    onSettled: () => { activeMutation.current = false; },
  });
  const remove = useMutation({
    mutationFn: (row: InvestmentHoldingRow) => deleteInvestmentHolding(client, row),
    onSuccess: async () => {
      await refreshHoldings();
      setNotice('Holding removed.');
      setEditor(null);
    },
    onError: refreshHoldings,
    onSettled: () => { activeMutation.current = false; },
  });

  function begin(accountId: string, existing?: InvestmentHoldingRow) {
    save.reset();
    remove.reset();
    setNotice(null);
    setEditor({ accountId, existing, requestId: `holding-${Date.now()}-${Math.random().toString(36).slice(2, 9)}` });
  }

  function pickAccount(id: string | null) {
    revealPositions.current = false;
    setChosenAccount(id);
    setPickedCurrency(null);
    setPositionsFilter(null);
    setExpandedPosition(undefined);
    setNotice(null);
  }

  function showPositions(filter: HoldingFilter, openDetail = false) {
    revealPositions.current = true;
    setView('positions');
    setPositionsFilter(filter);
    setExpandedPosition(openDetail && filter.kind === 'position' ? filter.id : undefined);
  }

  const editorAccounts = editor?.existing ? owners : addAccounts;
  const dialogsVerified = Boolean(today) && focused && mfaStatus === 'ready' && !loadError && !loading && !accountsQuery.isPaused && !holdingsQuery.isPaused;
  const editedAccountVisible = editor && editorAccounts.some((account) => account.id === editor.accountId);
  const historyHolding = scopedHoldings.find((row) => row.id === historyOpened?.id && row.currency === currency);
  const history = retainedReview(historyOpened, dialogsVerified, historyHolding);
  const lotsHolding = scopedHoldings.find((row) => row.id === lotsOpened?.holding.id && row.currency === currency &&
    owners.some((account) => account.id === row.account_id && !account.merged_into_account_id));
  const openLots = lotsOpened?.ownerId === user && lotsOpened?.household === household
    ? retainedReview(lotsOpened?.holding ?? null, dialogsVerified, lotsHolding) : null;
  useEffect(() => {
    if (lotsOpened && (lotsOpened.ownerId !== user || lotsOpened.household !== household || (dialogsVerified && !lotsHolding))) {
      setLotsOpened(null);
    }
  }, [dialogsVerified, household, lotsHolding, lotsOpened, user]);
  useEffect(() => {
    if (salesOpened && (salesOpened.owner !== user || salesOpened.household !== household)) setSalesOpened(null);
  }, [household, salesOpened, user]);
  const returnAccounts = scopedAccounts.filter(isInvestmentReturnAccount);
  const accountReturn = retainedReview(returnOpened, dialogsVerified,
    returnAccounts.find((account) => account.id === returnOpened?.id));
  const comparisonAccounts = returnAccounts.filter(account => account.currency === currency && account.household_id === household);
  const comparisonScope = JSON.stringify([holdingsScope, today,
    comparisonAccounts.map(({ id, owner_user_id, visibility, name }) =>
      JSON.stringify([id, owner_user_id, visibility, name, qualifiers.get(id)])).sort()]);
  const comparisonVisible = dialogsVerified && comparisonAccounts.length >= 2 && comparisonOpened?.scope === comparisonScope &&
    comparisonOpened.sessionScope === sessionScope && isCurrentSession();
  useEffect(() => {
    if (comparisonOpened && !comparisonVisible) setComparisonOpened(null);
  }, [comparisonOpened, comparisonVisible]);
  const compareAccounts = comparisonAccounts.length >= 2 ? (
    <Button ref={comparisonButton} label="Compare account returns" variant="secondary" disabled={!dialogsVerified}
      onPress={() => setComparisonOpened({ scope: comparisonScope, sessionScope })} />
  ) : null;
  const filter = positionsFilter?.kind === 'exposure' && !exposure ? null : positionsFilter;
  const contributors = new Set(filter?.kind === 'exposure' ? exposure?.contributors.get(filter.key) : undefined);
  const visibleCoverage = portfolio?.coverage.flatMap((item) => {
    const positions = filter ? item.positions.filter((row) => matchesFilter(row, filter, contributors)) : item.positions;
    return filter && !positions.length ? [] : [{ item, positions }];
  }) ?? [];
  const accountUnavailable = Boolean(selectedId && !selectedAccount);
  const hasPositions = Boolean(portfolio?.positions.length);
  const canSwitchAccount = accounts.length > 1;
  const canSwitchCurrency = currencyCodes.length > 1;
  const emptyPositions = portfolio !== null && !hasPositions;
  const otherPositionCurrencies = emptyPositions
    ? [...new Set(scopedHoldings.map((row) => row.currency))].filter((code) => code !== currency && currencyCodes.includes(code)).sort()
    : [];
  const salesAccounts = accounts.filter((account) => account.owner_user_id === user && isInvestmentReturnAccount(account));
  const canReviewSales = Boolean(user && household && (!selectedAccount || selectedAccount.owner_user_id === user));
  const hasTools = !emptyPositions && (canReviewSales || importAccounts.length > 0);
  const trendAccounts = emptyPositions ? scopedAccounts.filter((account) => account.household_id === household &&
    account.currency === currency && isInvestmentReturnAccount(account)) : [];
  const trendAccount = trendAccounts.length === 1 ? trendAccounts[0] : undefined;

  function rememberHistory(id: string) {
    if (Platform.OS !== 'web') returnHistoryFocus.current = true;
    rememberModal({ pathname: '/account/history', params: { id } }, historyLink.current, () => historyLink.current ?? pageHeading.current);
  }

  function openSales() {
    if (!user || !household || !canReviewSales || !dialogsVerified) return;
    setSalesOpened({ household, owner: user, accountId: selectedAccount?.id ?? null });
  }

  function openImport() {
    if (!household || !dialogsVerified) return;
    const initialAccount = importAccounts.find((account) => account.currency === currency) ?? importAccounts[0];
    if (!initialAccount) return;
    if (emptyPositions) setView('overview');
    setImportOpened({ household, initialAccount: initialAccount.id });
  }

  function openReturn() {
    if (!dialogsVerified) return;
    if (returnAccounts.length === 1) setReturnOpened(returnAccounts[0]!);
    else if (returnAccounts.length > 1) setPickingAccount('return');
  }

  return (
    <SafeAreaView edges={['top', 'left', 'right']} className="flex-1 bg-ink-50 dark:bg-ink-950">
      <ScrollView ref={scroll} contentContainerClassName="pb-16" showsVerticalScrollIndicator={false}>
        <View className="w-full max-w-[1272px] self-center gap-5 px-4 pt-6 sm:px-7 sm:pt-9 lg:px-9">
          <View className="flex-row flex-wrap items-center justify-between gap-3">
            <View className="min-w-[155px] flex-1 flex-row items-center gap-3">
              {!sidebar ? <IconButton name="arrow-back" label="Back" onPress={dismiss} /> : null}
              <View className="min-w-0 flex-1">
                <Text ref={pageHeading} tabIndex={-1} accessibilityRole="header" aria-level={1}
                  className="text-3xl font-semibold tracking-[-1.25px] text-ink-900 dark:text-ink-50 sm:text-[36px] sm:leading-[44px]">Investments</Text>
                <Text className={muted}>{selectedLabel ?? 'Portfolio and holdings'}</Text>
              </View>
            </View>
            {today && !loadError && !loading && !accountUnavailable && accounts.length > 0 ? (
              <View className="flex-row flex-wrap items-center gap-2">
                <IconButton name="refresh-outline" label="Refresh holdings and account balances"
                  onPress={() => { void refetchAccounts().then(() => Promise.all([
                    refreshHoldings(), queryClient.invalidateQueries({ queryKey: [...accountBalanceHistoryKey, user, household] }),
                  ])); }}
                  disabled={accountsQuery.isFetching || holdingsQuery.isFetching} />
                {firstAddAccount && hasPositions ? <Button ref={addButton} label="Add holding" onPress={() => begin(firstAddAccount.id)} /> : null}
              </View>
            ) : null}
          </View>
          {notice ? <Text accessibilityLiveRegion="polite" className="text-sm text-mint-700 dark:text-mint-300">{notice}</Text> : null}
          {calendarUnavailable ? (
            <ErrorNotice message={profile.isPaused ? 'Reconnect to check the household calendar.' : 'Could not verify the household calendar.'}
              onRetry={() => void profile.refetch()} />
          ) : loadError ? (
            <ErrorNotice message="Holdings couldn’t load. Check your connection and try again." onRetry={() => {
              if (accountsQuery.isError) void refetchAccounts();
              else void holdingsQuery.refetch();
            }} />
          ) : loading || !today ? (
            <View className="gap-4"><Skeleton className="h-44" rounded="2xl" /><Skeleton className="h-56" rounded="2xl" /></View>
          ) : accountUnavailable ? (
            <Card>
              <EmptyState icon="trending-up-outline" title="Investment account unavailable"
                message="Choose another accessible investment account to view its manual positions."
                action={<Button label="View all holdings" variant="secondary" onPress={() => pickAccount(null)} />} />
            </Card>
          ) : !accounts.length ? (
            <Card>
              <EmptyState icon="trending-up-outline" title="Start with an investment account"
                message="Create an investment account to enter the investments you own, with their quantities and prices."
                action={<Button label="Add an account" variant="secondary" onPress={() => router.push('/account/new')} />} />
              {canReviewSales ? <Button ref={salesButton} label="Recorded sales" variant="ghost" className="mb-4 self-center" disabled={!dialogsVerified}
                onPress={openSales} /> : null}
            </Card>
          ) : (
            <>
              {canSwitchAccount || canSwitchCurrency ? <Card className="flex-row flex-wrap items-center justify-between gap-3 p-3.5 sm:px-5">
                {canSwitchAccount ? <View className="min-w-0 flex-row flex-wrap items-center gap-2">
                  <Button label={selectedLabel ?? 'All investment accounts'} variant="secondary" onPress={() => setPickingAccount('holdings')} />
                  {selectedAccount ? <Button label="View all accounts" variant="ghost" onPress={() => pickAccount(null)} /> : null}
                </View> : null}
                {canSwitchCurrency ? <View accessibilityRole="radiogroup" accessibilityLabel="Holdings currency" className="flex-row flex-wrap items-center gap-2"
                  {...(Platform.OS === 'web' ? { onKeyDown: moveInlineRadio } : {})}>
                  {currencyCodes.map((code) => (
                    <Pressable key={code} accessibilityRole="radio" accessibilityState={{ checked: code === currency }}
                      aria-checked={code === currency}
                      tabIndex={Platform.OS === 'web' ? (code === currency ? 0 : -1) : undefined}
                      onPress={() => { setPickedCurrency(code); setPositionsFilter(null); setExpandedPosition(undefined); }}
                      className={`min-h-11 justify-center rounded-xl border px-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500 ${code === currency
                        ? 'border-mint-600 bg-mint-50 dark:border-mint-700 dark:bg-mint-950' : 'border-ink-200 dark:border-ink-800'}`}>
                      <Text className="text-sm font-semibold text-ink-800 dark:text-ink-100">{code}</Text>
                    </Pressable>
                  ))}
                </View> : <Text className="px-2 text-sm font-semibold text-ink-700 dark:text-ink-200">{currency}</Text>}
              </Card> : null}
              {emptyPositions ? <PortfolioStart accounts={scopedAccounts} currency={currency} otherPositionCurrencies={otherPositionCurrencies}
                readOnly={owners.length === 0} ready={dialogsVerified}
                {...(firstAddAccount ? { add: { ref: addButton, run: () => {
                  setView('overview');
                  begin(firstAddAccount.id);
                } } } : {})}
                {...(importAccounts.length ? { importCsv: { ref: importButton, run: openImport } } : {})}
                {...(returnAccounts.length ? { accountReturn: { ref: returnButton, run: openReturn } } : {})}
                {...(canReviewSales ? { sales: { ref: salesButton, run: openSales } } : {})} /> : null}
              {emptyPositions ? compareAccounts : null}
              {trendAccount && user ? <PortfolioBalanceTrend key={`${trendAccount.id}:${currency}`} client={client} viewer={user}
                account={trendAccount} today={today} ready={dialogsVerified && !accountsQuery.isFetching}
                historyLink={historyLink} rememberHistory={rememberHistory} /> : null}
              {!emptyPositions ? <View className="flex-row flex-wrap items-center justify-between gap-2">
                <SegmentedControl className="min-w-0 max-w-full grow basis-56 sm:max-w-[370px]" value={view} onChange={(next) => {
                  if (next === view) return;
                  revealPositions.current = false;
                  setView(next);
                  if (next === 'positions') { setPositionsFilter(null); setExpandedPosition(undefined); }
                }} options={[{ value: 'overview', label: 'Overview' }, { value: 'movers', label: 'Movers' }, { value: 'positions', label: 'Positions' }]} />
                <View className="max-w-full flex-row flex-wrap items-center gap-2">
                  {returnAccounts.length ? <Button ref={returnButton} label="Account return" variant="secondary"
                    disabled={!dialogsVerified} onPress={openReturn} /> : null}
                  {compareAccounts}
                  {hasTools ? <Pressable accessibilityRole="button" accessibilityState={{ expanded: showTools }} aria-expanded={showTools}
                    onPress={() => setShowTools(!showTools)} className="min-h-11 max-w-full justify-center rounded-xl px-3 hover:bg-ink-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500 dark:hover:bg-ink-900">
                    <Text className="text-sm font-semibold text-mint-800 dark:text-mint-300">{showTools ? 'Hide investing tools' : 'Investing tools'}</Text>
                  </Pressable> : null}
                </View>
              </View> : null}
              {showTools && hasTools ? <Card className="flex-row flex-wrap gap-2 p-3 sm:p-4">
                {canReviewSales ? <Button ref={salesButton} label="Recorded sales" variant="secondary" disabled={!dialogsVerified} onPress={openSales} /> : null}
                {importAccounts.length ? <Button ref={importButton} label="Import CSV" variant="secondary" disabled={!dialogsVerified}
                  onPress={openImport} /> : null}
              </Card> : null}
              {!emptyPositions && view === 'movers' ? (
                <HoldingMovers key={holdingsScope} client={client} accounts={scopedAccounts}
                  currency={currency} holdings={holdingsInCurrency} today={today} ready={dialogsVerified}
                  cacheKey={['holdings', user ?? '', household ?? '']}
                  selected={moverSelection?.scope === holdingsScope ? moverSelection.period : undefined}
                  select={(period) => setMoverSelection({ scope: holdingsScope, period })}
                  onPosition={(row) => showPositions({ kind: 'position', id: row.id, label: row.name }, true)} onHistory={setHistoryOpened}
                  refresh={() => { void refetchAccounts().then(refreshHoldings); }} />
              ) : null}
              {valuationError && view !== 'movers' ? <ErrorNotice message={valuationError} /> : null}
              {portfolio && hasPositions && view === 'overview' ? (
                <>
                  <PortfolioInsights portfolio={portfolio} currency={currency} onFilter={showPositions} />
                  {exposure ?
                    <HoldingExposure key={holdingsScope} exposure={exposure} currency={currency}
                      scopeLabel={selectedLabel ?? 'All investment accounts'} ready={dialogsVerified}
                      onOpen={(key, label) => showPositions({ kind: 'exposure', key, label })} /> : null}
                </>
              ) : null}
              {portfolio && hasPositions && view === 'positions' ? (
                  <View onLayout={(event) => {
                    if (!revealPositions.current) return;
                    revealPositions.current = false;
                    scroll.current?.scrollTo({ y: Math.max(0, event.nativeEvent.layout.y - 16), animated: motionAllowed });
                    const heading = positionsHeading.current;
                    if (!heading) return;
                    if (Platform.OS === 'web') (heading as unknown as HTMLElement).focus({ preventScroll: true });
                    else AccessibilityInfo.sendAccessibilityEvent(heading, 'focus');
                  }} className="gap-3">
                    <View className="gap-2">
                      <Text ref={positionsHeading} tabIndex={-1} accessibilityRole="header" aria-level={2}
                        className="text-xl font-semibold tracking-tight text-ink-900 dark:text-ink-50">Positions by account</Text>
                      <Text className={muted}>Net worth uses included account balances. Cash, unentered positions, and different price dates can leave a gap.</Text>
                      {filter ? (
                        <View className="flex-row flex-wrap items-center gap-2 self-start rounded-xl bg-mint-50 px-3 dark:bg-mint-950">
                          <Text accessibilityLiveRegion="polite" className="text-sm font-medium text-mint-800 dark:text-mint-200">{filter.label}</Text>
                          <Button label="Clear filter" variant="ghost" onPress={() => { setPositionsFilter(null); setExpandedPosition(undefined); }} />
                        </View>
                      ) : null}
                    </View>
                    {visibleCoverage.map(({ item, positions }) => (
                      <PortfolioAccount key={item.account.id} item={item} positions={positions}
                        accountLabel={accountChoiceLabel(item.account, qualifiers)}
                        currency={currency} totalCents={portfolio.currentValueCents}
                        own={item.account.owner_user_id === user} filtered={Boolean(filter)} expandedPosition={expandedPosition}
                        onAdd={() => begin(item.account.id)}
                        onEdit={(row) => begin(row.account_id, row)}
                        onHistory={setHistoryOpened}
                        onLots={user && household && !item.account.merged_into_account_id
                          ? (holding) => setLotsOpened({ holding, ownerId: user, household }) : undefined}
                        {...(!selectedAccount ? { onScope: () => {
                          pickAccount(item.account.id);
                          setPickedCurrency(currency);
                          scroll.current?.scrollTo({ y: 0, animated: motionAllowed });
                        } } : {})} />
                    ))}
                    {!visibleCoverage.length && filter ? (
                      <Card className="p-4"><Text className={muted}>No positions match this filter.</Text></Card>
                    ) : null}
                  </View>
              ) : null}
            </>
          )}
        </View>
      </ScrollView>
      {pickingAccount === 'return' || accountReturn ? <DialogFocusReturn fallback={returnButton} /> : null}
      <AccountPicker visible={!!pickingAccount && !loadError && !loading && (pickingAccount !== 'return' || dialogsVerified)}
        qualifiers={qualifiers}
        accounts={pickingAccount === 'return' ? returnAccounts : accounts}
        returnFocusRef={pickingAccount === 'return' ? returnButton : undefined}
        selectedId={selectedAccount?.id ?? null} subtitle={pickingAccount === 'return' ? 'Choose an account for the return estimate' : 'Show holdings for this investment account'}
        onClose={() => setPickingAccount(null)} onSelect={(account) => {
          if (pickingAccount === 'return') setReturnOpened(account);
          else pickAccount(account.id);
        }} />
      {dialogDay && accountReturn && user ? (
        <InvestmentReturn key={accountReturn.record.id} client={client} viewer={user} account={accountReturn.record}
          accountLabel={accountChoiceLabel(accountReturn.record, qualifiers)}
          today={dialogDay} visible={accountReturn.visible} close={() => setReturnOpened(null)} />
      ) : null}
      {comparisonVisible ? (<>
        <DialogFocusReturn fallback={comparisonButton} section={pageHeading} />
        <InvestmentComparison accounts={comparisonAccounts} qualifiers={qualifiers} client={client} currency={currency} today={today}
          isCurrentSession={isCurrentSession} close={() => setComparisonOpened(null)} />
      </>) : null}
      {dialogDay && salesOpened && salesOpened.owner === user && salesOpened.household === household ? (
        <RecordedInvestmentSales key={`${salesOpened.owner}:${salesOpened.household}`} client={client}
          userId={salesOpened.owner} householdId={salesOpened.household}
          accounts={salesAccounts}
          positions={holdingsQuery.data ?? []} positionsReady={holdingsQuery.isSuccess && holdingsQuery.fetchStatus === 'idle'}
          selectedId={salesOpened.accountId} today={dialogDay} visible={dialogsVerified}
          close={() => setSalesOpened(null)} refreshAccounts={refetchAccounts} opener={salesButton} />
      ) : null}
      {dialogDay && history ? (<>
        <DialogFocusReturn fallback={positionsHeading} section={pageHeading} />
        <HoldingPriceHistory key={history.record.id} client={client} holding={history.record} visible={history.visible}
          cacheKey={[...holdingsPrefix, 'prices', scope, history.record.id]} today={dialogDay}
          canEdit={owners.some(({ id }) => id === history.record.account_id)}
          close={() => setHistoryOpened(null)} refresh={refreshHoldings} />
      </>) : null}
      {dialogDay && openLots && user && household ? (
        <HoldingOpenLots key={`${user}:${household}:${openLots.record.id}`} client={client} ownerId={user} householdId={household}
          holding={openLots.record} today={dialogDay} visible={openLots.visible} close={() => setLotsOpened(null)} refresh={refreshHoldings} />
      ) : null}
      {dialogDay && importOpened && importOpened.household === household ? (
        <HoldingImport client={client} accounts={importAccounts} initialAccount={importOpened.initialAccount}
          today={dialogDay} visible={dialogsVerified} opener={importButton} section={pageHeading} close={() => setImportOpened(null)}
          onImported={(count, unit) => {
            setPickedCurrency(unit);
            setPositionsFilter(null);
            setNotice(`${count} ${count === 1 ? 'holding' : 'holdings'} imported.`);
            void refreshHoldings();
          }} />
      ) : null}
      {dialogDay && editor && (!dialogsVerified || editedAccountVisible) ? (<>
        <DialogFocusReturn fallback={editor.existing ? positionsHeading : addButton} section={pageHeading} />
        <HoldingEditor key={editor.requestId} visible={dialogsVerified} accounts={editorAccounts}
          startingAccountId={editor.accountId} existing={editor.existing} today={dialogDay}
          busy={save.isPending || remove.isPending} saveError={save.error?.message ?? remove.error?.message ?? null}
          onSave={(accountId: string, currency: string, fields: HoldingFields) => {
            if (activeMutation.current || !dialogsVerified) return;
            activeMutation.current = true;
            remove.reset();
            save.mutate({ accountId, currency, fields, requestId: editor.requestId, existing: editor.existing });
          }}
          onRemove={() => {
            if (!editor.existing || activeMutation.current || !dialogsVerified) return;
            activeMutation.current = true;
            save.reset();
            remove.mutate(editor.existing);
          }}
          close={() => { if (!activeMutation.current) setEditor(null); }} />
      </>) : null}
    </SafeAreaView>
  );
}

export default function HoldingsRoute() {
  return <RequireAuth><WorkspacePage route="holdings"><Holdings /></WorkspacePage></RequireAuth>;
}
