import { ProfileShortcut } from '../../components/AppNavigation';
import { reportingProfileRefresh, useReportingDate } from '../../lib/useReportingDate';
import { Activity, useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Platform, Pressable, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect, useIsFocused, useLocalSearchParams, useNavigation, useRouter } from 'expo-router';
import Ionicons from '@expo/vector-icons/Ionicons';
import { onlineManager, useQuery } from '@tanstack/react-query';
import {
  EMPTY_REPORT_FILTERS,
  FAMILY_REPORT_REFRESH_MS,
  FAMILY_REPORT_VERIFICATION_MS,
  breakdownByAccount,
  breakdownByCategory,
  breakdownByGroup,
  breakdownByMerchant,
  buildBusinessStatement,
  buildGroupTypeByCategoryId,
  buildReportCashFlow,
  familyReportVerificationIsCurrent,
  fetchAccounts,
  fetchFamilyReportPeriod,
  fetchFamilyReports,
  fetchProfile,
  fetchReportCurrencies,
  fetchReportPeriod,
  filterReportTransactions,
  manualActivityAccounts,
  queryKeys,
  reportActivityTrend,
  reportCurrencyCode,
  reportCurrencySelection,
  inPersonalReportScope,
  reportPeriodBounds,
  reportSpendingByDay,
  reportableTransactions,
  summarizePeriod,
  summarizeReportActivity,
  summarizeUncategorizedInflows,
  validateReportDateSelection,
  type DateRange,
  type MerchantRow,
  type ProfileRow,
  type ReportDateSelection,
  type ReportFilters,
  type ReportGrouping,
  type SavedReport,
} from '@mintea/core';

import { useAuth } from '../../lib/auth';
import { useBreakpoint } from '../../lib/breakpoints';
import { useTheme } from '../../lib/theme';
import { inlineEscape } from '../../lib/useInlineFocus';
import { Button, Card, EmptyState, ErrorNotice, IconButton, SegmentedControl, Skeleton } from '../../components/ui';
import { AskMintea } from '../../components/reports/AskMintea';
import { BusinessStatement } from '../../components/reports/BusinessStatement';
import { ReportCashFlow } from '../../components/reports/ReportCashFlow';
import { SpendingCalendar } from '../../components/reports/SpendingCalendar';
import { CustomReportDates, REPORT_PERIODS, ReportChoice, ReportFilterBar, reportRangeLabel, type ReportOptions } from '../../components/reports/ReportControls';
import { focusReportControl } from '../../components/reports/reportFocus';
import {
  familyPublishingAccountOptions, labelReportBreakdown, labelReportFlow, reportAccountCatalog, reportAccountOptions, reportMerchantOptions,
} from '../../components/reports/reportAccounts';
import { SavedReports } from '../../components/reports/SavedReports';
import { ReportSummary, type ReportComparisonStatus } from '../../components/reports/ReportSummary';
import { ReportTrends } from '../../components/reports/ReportTrends';
import { ReportBreakdown } from '../../components/reports/ReportBreakdown';
import { ReportImageAction } from '../../components/reports/ReportImageAction';
import { savingsRateNeedsReview, UncategorizedIncomeReview } from '../../components/UncategorizedIncomeReview';
import { SpendingEvidenceAccounts } from '../../components/SpendingTransactions';

type ReportAnalysis = 'flow' | 'trend' | 'calendar' | 'business';

const subscribeOnline = (listener: () => void) => onlineManager.subscribe(listener);
const readOnline = () => onlineManager.isOnline();

const ANALYSES: { value: ReportAnalysis; label: string }[] = [
  { value: 'flow', label: 'Cash flow' },
  { value: 'trend', label: 'Trends' },
  { value: 'calendar', label: 'Calendar' },
  { value: 'business', label: 'Business' },
];
const FAMILY_ANALYSES = ANALYSES.filter(({ value }) => value !== 'business');

const GROUPINGS: { value: ReportGrouping; label: string }[] = [
  { value: 'category', label: 'Category' },
  { value: 'group', label: 'Group' },
  { value: 'merchant', label: 'Merchant' },
  { value: 'account', label: 'Account' },
];

export default function Reports() {
  const { client, session } = useAuth();
  const userId = session?.user.id;
  const focused = useIsFocused();
  const reader = useQuery({
    queryKey: [...queryKeys.profile, userId],
    queryFn: () => fetchProfile(client),
    enabled: !!userId,
    staleTime: 5 * 60 * 1000,
    ...reportingProfileRefresh(focused),
  });
  // A custom date picker captures its initial range. Mounting it on a
  // provisional UTC day can leave the wrong month in an otherwise valid draft.
  const profile = userId && reader.data?.id === userId && reader.data.household_id &&
    reader.data.timezone && !reader.isPlaceholderData ? reader.data : null;
  const ready = Boolean(profile && reader.isSuccess && !reader.isPaused);
  const unavailable = reader.isError || reader.isPaused || (reader.isSuccess && !profile);

  return (
    <>
      {profile ? (
        <Activity key={JSON.stringify([profile.id, profile.household_id])} mode={ready ? 'visible' : 'hidden'}>
          <ReportWorkspace profile={profile} />
        </Activity>
      ) : null}
      {!ready ? <ReportOpening error={unavailable
        ? reader.isPaused ? 'Reconnect to check the household calendar.' : 'Couldn’t verify the household calendar. Try again.'
        : undefined} retry={() => { void reader.refetch(); }} /> : null}
    </>
  );
}

function ReportOpening({ error, retry }: { error?: string; retry?: () => void }) {
  return (
    <SafeAreaView edges={['top', 'left', 'right']} className="flex-1 bg-ink-50 dark:bg-ink-950">
      <View className="w-full max-w-[1272px] gap-4 self-center px-4 pt-4 sm:px-7 sm:pt-9 lg:px-9">
        <View className="flex-row flex-wrap items-center justify-between gap-3">
          <Text accessibilityRole="header" aria-level={1} className="text-3xl font-display web:font-bold tracking-[-1.25px] text-ink-900 dark:text-ink-50 sm:text-[36px] sm:leading-[44px]">
            Reports
          </Text>
          <ProfileShortcut placement="header" current="reports" />
        </View>
        {error ? <ErrorNotice message={error} onRetry={retry} /> : (
          <View className="gap-4">
            <Text role="status" accessibilityLiveRegion="polite" className="text-sm text-ink-600 dark:text-ink-300">Checking report dates…</Text>
            <Skeleton className="h-12 w-full max-w-[456px]" />
            <Skeleton className="h-52" rounded="2xl" />
          </View>
        )}
      </View>
    </SafeAreaView>
  );
}

function ReportWorkspace({ profile }: { profile: ProfileRow }) {
  const { client, mfaStatus } = useAuth();
  const router = useRouter();
  const { colors } = useTheme();
  const { width, isCompact, fontScale: deviceScale = 1 } = useBreakpoint();
  const [webTextScale, setWebTextScale] = useState(1);
  const fontScale = Math.max(1, deviceScale, webTextScale);
  const params = useLocalSearchParams<{ currency?: string; fromOverview?: string; reportStart?: string; reportEnd?: string }>();
  const navigation = useNavigation<{ setParams(next: Partial<typeof params>): void }>();
  const { fromOverview, reportStart, reportEnd } = params;
  const overviewCurrency = reportCurrencyCode(params.currency);
  const datedLink = reportStart !== undefined || reportEnd !== undefined;
  const shortcut = datedLink || fromOverview === '1'
    ? JSON.stringify([datedLink, reportStart, reportEnd, overviewCurrency]) : null;
  const [appliedShortcut, setAppliedShortcut] = useState<string | null>(null);
  const openingReport = shortcut !== null && shortcut !== appliedShortcut;

  const [personalPeriod, setPeriod] = useState<ReportDateSelection>({ preset: 'thisMonth' });
  const [personalFilters, setFilters] = useState<ReportFilters>(EMPTY_REPORT_FILTERS);
  const [personalGrouping, setGrouping] = useState<ReportGrouping>('category');
  const [analysis, setAnalysis] = useState<ReportAnalysis>('flow');
  const [familyAnalysis, setFamilyAnalysis] = useState<ReportAnalysis>('flow');
  const [selectedCurrency, setSelectedCurrency] = useState<string | null>(overviewCurrency);
  const [reportWidth, setReportWidth] = useState(0);
  const scroll = useRef<ScrollView>(null);
  const scrollContent = useRef<View>(null);
  const revealCashFlowEvidence = useCallback((heading: View) => {
    const content = scrollContent.current;
    if (!content) return;
    let active = true;
    heading.measureLayout(content, (_x, y) => {
      if (active) scroll.current?.scrollTo({ y: Math.max(0, y - 12), animated: false });
    });
    return () => { active = false; };
  }, []);
  const [showFilters, setShowFilters] = useState(false);
  const periodAction = useRef<View>(null);
  const suggestedDatesAction = useRef<View>(null);
  const [dateOpener, setDateOpener] = useState<typeof periodAction | null>(null);
  const savedAction = useRef<View>(null);
  const toolsAction = useRef<View>(null);
  const reportToolsId = useId();
  const [showTools, setShowTools] = useState(false);
  const closeFamilyAction = useRef<View>(null);
  const [showSaved, setShowSaved] = useState(false);
  const [familyReportId, setFamilyReportId] = useState<string | null>(null);
  const [savedVersion, setSavedVersion] = useState<Pick<SavedReport, 'id' | 'updatedAt'> | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [verifiedScope, setVerifiedScope] = useState<string | null>(null);
  const [visitVerifiedAt, setVisitVerifiedAt] = useState(0);
  const [expiredFamilyCheck, setExpiredFamilyCheck] = useState(0);
  const focused = useIsFocused();
  const online = useSyncExternalStore(subscribeOnline, readOnline, readOnline);
  const viewingFamily = familyReportId !== null;
  const viewingBusiness = !viewingFamily && analysis === 'business';
  const reportAnalysis = viewingFamily ? familyAnalysis : analysis;
  const onlineForScope = !(viewingFamily || viewingBusiness) || online;

  useEffect(() => {
    if (overviewCurrency) {
      setSelectedCurrency(overviewCurrency);
    }
  }, [overviewCurrency]);

  const { id: userId, household_id: householdId } = profile;
  const profileKey = [...queryKeys.profile, userId] as const;
  const today = useReportingDate(profile.timezone);
  const scopeIdentity = `${userId}:${householdId}`;
  const scopeKey = [...queryKeys.accounts, 'reports', userId, householdId] as const;
  const scope = useQuery({
    queryKey: scopeKey,
    queryFn: () => fetchAccounts(client),
    staleTime: 0,
    refetchOnWindowFocus: 'always',
    refetchInterval: focused ? 60_000 : false,
  });
  const refetchScope = scope.refetch;
  // A temporarily hidden Activity also cleans up focus effects. Reset the
  // visit on actual navigation only. The outer access gate keeps a paused
  // scene covered and recreates it if membership or account visibility changes.
  useEffect(() => {
    if (!focused || !onlineForScope) setVerifiedScope(null);
  }, [focused, onlineForScope]);
  useFocusEffect(useCallback(() => {
    let active = true;
    if (onlineForScope) void refetchScope({ cancelRefetch: false }).then(({ isSuccess }) => {
      if (active && isSuccess) {
        setVisitVerifiedAt(Date.now());
        setVerifiedScope(scopeIdentity);
      }
    });
    return () => { active = false; };
  }, [scopeIdentity, refetchScope, onlineForScope]));

  useEffect(() => {
    if (!shortcut) {
      setAppliedShortcut(null);
      return;
    }
    if (!openingReport || !focused) return;
    const selection: ReportDateSelection = datedLink ? {
      preset: 'custom',
      start: typeof reportStart === 'string' ? reportStart : '',
      end: typeof reportEnd === 'string' ? reportEnd : '',
    } : { preset: 'thisMonth' };
    const dateError = validateReportDateSelection(selection, today);
    setPeriod(dateError ? { preset: 'thisMonth' } : selection);
    setGrouping('category');
    setFilters(EMPTY_REPORT_FILTERS);
    setAnalysis('flow');
    setSelectedCurrency(overviewCurrency);
    setNotice(dateError ? `Showing this month. ${dateError}` : null);
    setSavedVersion(null);
    setFamilyReportId(null);
    setDateOpener(null);
    setShowSaved(false);
    setShowFilters(false);
    setShowTools(false);
    // Returning from Weekly review can focus an existing tab before the
    // root navigator switches routes. Clear only this screen's params and
    // let the locally applied dates unlock the query, independent of URL sync.
    setAppliedShortcut(shortcut);
    navigation.setParams({ fromOverview: undefined, reportStart: undefined, reportEnd: undefined });
  }, [shortcut, openingReport, focused, datedLink, householdId, overviewCurrency, reportStart, reportEnd, navigation, today]);

  const personalAccounts = useMemo(() => (scope.data ?? []).filter((account) => inPersonalReportScope(account, householdId, userId)),
  [scope.data, householdId, userId]);
  const accessPaused = scope.isPaused || !onlineForScope;
  const baseEnabled = focused && !openingReport && verifiedScope === scopeIdentity && scope.isSuccess && !accessPaused;
  const family = useQuery({
    queryKey: ['reports', 'family-open', userId, householdId, familyReportId],
    queryFn: async ({ signal }) => {
      const [shared] = await fetchFamilyReports(client, householdId, familyReportId!, signal);
      if (!shared?.view) throw new Error('This Family report is no longer available.');
      return { ...shared, view: shared.view };
    },
    enabled: baseEnabled && viewingFamily && mfaStatus === 'ready',
    gcTime: 0, staleTime: 0, retry: false, refetchOnMount: 'always', refetchOnWindowFocus: 'always', refetchOnReconnect: 'always',
    refetchInterval: focused && viewingFamily ? FAMILY_REPORT_REFRESH_MS : false,
  });
  // An in-flight background check can reuse its last verification briefly.
  // A failed check, scope change, expired lease, or offline state hides it.
  const familyCheckedAt = family.dataUpdatedAt;
  useEffect(() => {
    if (!viewingFamily || !familyCheckedAt) return;
    const timeout = setTimeout(() => setExpiredFamilyCheck(familyCheckedAt),
      Math.max(0, familyCheckedAt + FAMILY_REPORT_VERIFICATION_MS - Date.now()));
    return () => clearTimeout(timeout);
  }, [viewingFamily, familyCheckedAt]);
  const familyCheckExpired = Boolean(familyCheckedAt && (expiredFamilyCheck === familyCheckedAt ||
    Date.now() >= familyCheckedAt + FAMILY_REPORT_VERIFICATION_MS));
  const familyView = baseEnabled && family.isSuccess && !family.isPaused && mfaStatus === 'ready' && !familyCheckExpired &&
    familyReportVerificationIsCurrent(familyCheckedAt, visitVerifiedAt, Date.now()) ? family.data.view : null;
  const familyDateError = familyView ? validateReportDateSelection(familyView.period, today) : null;
  const personalDateError = viewingFamily ? null : validateReportDateSelection(personalPeriod, today);
  const period = familyView && !familyDateError ? familyView.period : personalPeriod;
  const filters = viewingFamily ? familyView?.filters ?? EMPTY_REPORT_FILTERS : personalFilters;
  const grouping = familyView?.grouping ?? personalGrouping;
  const bounds = useMemo(() => reportPeriodBounds(period, today), [period, today]);
  const visibleAccounts = useMemo(() => viewingFamily ? personalAccounts.filter((account) =>
    account.visibility === 'family' && familyView?.filters.accountIds.includes(account.id))
    : personalAccounts,
  [viewingFamily, personalAccounts, familyView]);
  const visibleIds = useMemo(() => new Set(visibleAccounts.map((account) => account.id)), [visibleAccounts]);
  const visibilityKey = useMemo(() => [...visibleIds].sort().join(','), [visibleIds]);
  const familyAccountError = viewingFamily && familyView && visibleIds.size !== familyView.filters.accountIds.length;
  const enabled = baseEnabled && (!viewingFamily || (familyView !== null && !familyAccountError && !familyDateError && mfaStatus === 'ready'));
  const accountCatalog = useMemo(() => enabled ? reportAccountCatalog(visibleAccounts, { viewerId: userId, householdId }, viewingFamily) : null,
    [enabled, visibleAccounts, userId, householdId, viewingFamily]);
  const selectedAccountIds = useMemo(() => filters.accountIds.length > 0
    ? new Set(filters.accountIds.filter((id) => visibleIds.has(id))) : null, [filters.accountIds, visibleIds]);
  const unavailableAccountCount = filters.accountIds.filter((id) => !visibleIds.has(id)).length;
  const periodEnabled = enabled && !personalDateError && unavailableAccountCount === 0;
  const selectedAccountKey = selectedAccountIds ? [...selectedAccountIds].sort().join(',') : null;
  const preferredCurrency = reportCurrencyCode(profile.currency) ?? 'USD';
  const businessCurrency = viewingBusiness ? selectedCurrency ?? preferredCurrency : null;
  const scopedAccountIds = selectedAccountIds ?? visibleIds;
  const personal = !viewingFamily && !viewingBusiness;
  const discoveryEnabled = periodEnabled && personal;
  const discoveryKey = ['reports', 'currencies', userId, householdId, visibilityKey, selectedAccountKey] as const;
  const currentCurrencies = useQuery({
    queryKey: [...discoveryKey, bounds.current.start, bounds.current.end],
    queryFn: ({ signal }) => fetchReportCurrencies(client, bounds.current, { householdId, accountIds: scopedAccountIds, signal }),
    enabled: discoveryEnabled,
    refetchOnWindowFocus: 'always', refetchOnReconnect: 'always',
  });
  const previousCurrencies = useQuery({
    queryKey: [...discoveryKey, bounds.previous?.start, bounds.previous?.end],
    queryFn: ({ signal }) => bounds.previous
      ? fetchReportCurrencies(client, bounds.previous, { householdId, accountIds: scopedAccountIds, signal }) : [],
    enabled: discoveryEnabled && !!bounds.previous,
    refetchOnWindowFocus: 'always', refetchOnReconnect: 'always',
  });
  const accountCodes = useMemo(() => visibleAccounts.flatMap((account) => {
    const code = reportCurrencyCode(account.currency);
    return code && scopedAccountIds.has(account.id) ? [code] : [];
  }), [scopedAccountIds, visibleAccounts]);
  const { currency, choices } = useMemo(() => reportCurrencySelection({
    preferred: preferredCurrency, requested: familyView?.currency ?? businessCurrency ?? selectedCurrency,
    accounts: accountCodes,
    current: personal ? currentCurrencies.data ?? [] : [],
    comparison: personal ? previousCurrencies.data ?? [] : [],
  }), [accountCodes, businessCurrency, currentCurrencies.data, familyView?.currency, personal, preferredCurrency,
    previousCurrencies.data, selectedCurrency]);
  const needsCurrency = personal && selectedCurrency === null && !accountCodes.includes(preferredCurrency);
  const loadEnabled = periodEnabled && (!needsCurrency || currentCurrencies.isSuccess);
  const periodKey = ['reports', 'view', userId, householdId, familyReportId, visibilityKey,
    selectedAccountKey, currency, viewingBusiness] as const;
  const currentKey = [...periodKey, bounds.current.start, bounds.current.end] as const;
  const previousKey = [...periodKey, bounds.previous?.start, bounds.previous?.end] as const;

  function loadPeriod(range: DateRange, signal: AbortSignal) {
    if (viewingFamily) {
      if (!familyView || !enabled) throw new Error('This Family report is awaiting verification.');
      return fetchFamilyReportPeriod(client, householdId, familyReportId!, familyView, range, signal);
    }
    return fetchReportPeriod(client, range, true, {
      householdId, accountIds: scopedAccountIds,
      exactSubset: viewingBusiness || selectedAccountIds !== null,
      currency, discoverCurrencies: viewingBusiness, signal,
    });
  }
  const current = useQuery({
    queryKey: currentKey,
    queryFn: ({ signal }) => loadPeriod(bounds.current, signal),
    enabled: loadEnabled,
    staleTime: 0,
    gcTime: viewingFamily ? 0 : undefined,
    retry: viewingFamily ? false : undefined,
    refetchOnWindowFocus: 'always',
    refetchOnReconnect: 'always',
    refetchInterval: focused && viewingFamily ? FAMILY_REPORT_REFRESH_MS : false,
  });
  const previous = useQuery({
    queryKey: previousKey,
    queryFn: ({ signal }) => bounds.previous ? loadPeriod(bounds.previous, signal) : null,
    enabled: loadEnabled && !viewingBusiness && !!bounds.previous,
    staleTime: 0,
    gcTime: viewingFamily ? 0 : undefined,
    retry: viewingFamily ? false : undefined,
    refetchOnWindowFocus: 'always',
    refetchOnReconnect: 'always',
  });

  const currencyChoices = viewingBusiness ? [...new Set([...choices, ...(current.data?.currencies ?? [])])].sort() : choices;

  const options = useMemo<ReportOptions>(() => {
    const data = current.data;
    const groupNames = new Map((data?.groups ?? []).map((group) => [group.id, group.name]));
    const groupTypes = buildGroupTypeByCategoryId(data?.categories ?? [], data?.groups ?? []);
    const merchants = new Map<string, Pick<MerchantRow, 'id' | 'name' | 'account_id'>>();
    const tags = new Map<string, { label: string; swatch?: string }>();
    if (viewingBusiness) {
      for (const tag of data?.tags ?? []) tags.set(tag.id, { label: tag.name, swatch: tag.color ?? undefined });
    }
    // Related names from a complete comparison remain selectable in quiet current periods.
    for (const period of [!viewingBusiness && previous.isSuccess && !previous.data?.truncated ? previous.data : null, data]) {
      if (!period) continue;
      const types = buildGroupTypeByCategoryId(period.categories, period.groups);
      const scoped = period.transactions.filter((row) => row.household_id === householdId &&
        visibleIds.has(row.account_id) && reportCurrencyCode(row.currency) === currency);
      const byId = new Map(scoped.map((row) => [row.id, row]));
      for (const row of reportableTransactions(scoped, types)) {
        if (!viewingFamily && row.merchant) {
          const { id, name, account_id } = row.merchant;
          merchants.set(id, { id, name, account_id: account_id === row.account_id ? account_id : null });
        }
        const parent = row.parent_id ? byId.get(row.parent_id) : null;
        for (const tag of [...row.tags, ...(parent?.tags ?? [])]) {
          tags.set(tag.id, { label: tag.name, swatch: tag.color ?? undefined });
        }
      }
    }
    return {
      accountIds: reportAccountOptions(accountCatalog, viewingBusiness),
      categoryIds: [
        ...((data?.categories ?? []).filter((category) => category.system_key !== 'uncategorized' && groupTypes.get(category.id) !== 'transfer')
          .sort((a, b) => a.display_order - b.display_order || a.name.localeCompare(b.name))
          .map((category) => ({ id: category.id, label: category.name, group: groupNames.get(category.group_id) }))),
        { id: 'uncategorized', label: 'Uncategorized' },
      ],
      merchantIds: reportMerchantOptions(merchants.values(), accountCatalog?.labels),
      tagIds: [...tags].map(([id, value]) => ({ id, ...value })).sort((a, b) => a.label.localeCompare(b.label)),
    };
  }, [current.data, previous.data, previous.isSuccess, visibleIds, currency, householdId, viewingBusiness, viewingFamily, accountCatalog]);

  // Keep the same local report contents mounted while rechecking access on
  // return from a transaction. Only a verified visit may display them.
  const canRetainResults = !viewingFamily && scope.isSuccess && current.isSuccess && !current.isPlaceholderData &&
    (!needsCurrency || currentCurrencies.isSuccess);
  const report = useMemo(() => {
    if ((!loadEnabled && !canRetainResults) || viewingBusiness || !current.data || current.data.truncated) return null;
    const { transactions, categories, groups } = current.data;
    const types = buildGroupTypeByCategoryId(categories, groups);
    const matches = filterReportTransactions(transactions, types, filters, currency, visibleIds, householdId);
    const breakdown = reportAnalysis === 'calendar' ? null : grouping === 'category' ? breakdownByCategory(matches, types)
      : grouping === 'merchant' ? breakdownByMerchant(matches, types)
        : grouping === 'account' ? breakdownByAccount(matches, types)
          : breakdownByGroup(matches, categories, groups);
    const { summary, activity } = summarizeReportActivity(matches, types);
    const flow = reportAnalysis === 'flow' ? buildReportCashFlow(matches, categories, groups, grouping) : null;
    const groupingLabels = grouping === 'account' ? accountCatalog?.labels : grouping === 'merchant' && !viewingFamily
      ? new Map(options.merchantIds.flatMap(({ id, label, sublabel }) => sublabel ? [[id, `${label} · ${sublabel}`]] : []))
      : undefined;
    return {
      summary, activity, inflows: summarizeUncategorizedInflows(activity.income),
      trend: reportAnalysis === 'trend' ? reportActivityTrend(matches, types, bounds.current) : null,
      flow: flow && groupingLabels && (grouping === 'account' || grouping === 'merchant') ? labelReportFlow(flow, groupingLabels, grouping) : flow,
      calendar: reportAnalysis === 'calendar' ? reportSpendingByDay(matches, types, bounds.current) : null,
      breakdown: breakdown && groupingLabels ? labelReportBreakdown(breakdown, groupingLabels) : breakdown,
    };
  }, [current.data, filters, currency, visibleIds, householdId, grouping, reportAnalysis, bounds.current, loadEnabled,
    canRetainResults, viewingBusiness, viewingFamily, accountCatalog, options.merchantIds]);

  const businessStatement = useMemo(() => viewingBusiness && householdId && current.isSuccess && current.data
    ? buildBusinessStatement({ data: current.data, filters, currency, accountIds: visibleIds, householdId, range: bounds.current }) : null,
  [viewingBusiness, householdId, current.isSuccess, current.data, filters, currency, visibleIds, bounds.current]);

  const comparison = useMemo(() => {
    if (viewingBusiness || !previous.data || previous.data.truncated || !previous.isSuccess || current.data?.truncated ||
        (!viewingFamily && (previous.fetchStatus !== 'idle' || current.fetchStatus !== 'idle'))) return null;
    const { transactions, categories, groups } = previous.data;
    const types = buildGroupTypeByCategoryId(categories, groups);
    return summarizePeriod(filterReportTransactions(transactions, types, filters, currency, visibleIds, householdId), types);
  }, [previous.data, previous.isSuccess, previous.fetchStatus, current.fetchStatus, current.data?.truncated, filters, currency, visibleIds, householdId, viewingFamily, viewingBusiness]);

  function changePeriod(next: ReportDateSelection) {
    setPeriod(next);
    setNotice(null);
  }

  function openView(saved: SavedReport) {
    if (!saved.view) return;
    focusReportControl(savedAction);
    const dateError = validateReportDateSelection(saved.view.period, today);
    if (dateError) {
      setNotice(dateError);
      setShowSaved(false);
      return;
    }
    changePeriod(saved.view.period);
    if (saved.view.analysis === 'business') setAnalysis('business');
    else {
      setGrouping(saved.view.grouping);
      setAnalysis((previous) => previous === 'business' ? 'flow' : previous);
    }
    setSelectedCurrency(saved.view.currency);
    router.setParams({ currency: saved.view.currency });
    setFilters(saved.view.filters);
    setSavedVersion({ id: saved.id, updatedAt: saved.updatedAt });
    setShowSaved(false);
    setNotice(`Opened ${saved.name}`);
  }

  function closeFamilyReport() {
    setFamilyReportId(null);
    focusReportControl(savedAction);
  }

  function showFamilyReport(id: string) {
    setShowSaved(false);
    setFamilyAnalysis(analysis === 'business' ? 'flow' : analysis);
    setFamilyReportId(id);
    focusReportControl(closeFamilyAction);
  }

  const unavailableTagCount = viewingBusiness ? filters.tagIds.filter((id) => !options.tagIds.some((tag) => tag.id === id)).length : 0;
  const filterCount = Object.values(filters).reduce((sum, ids) => sum + ids.length, 0);
  const filtered = filterCount > 0;
  const lastActiveRange = comparison && comparison.countedTransactions > 0 && !unavailableAccountCount
    ? bounds.previous : null;
  const canStartManualActivity = personal && !filtered && !lastActiveRange && current.data?.transactions.length === 0 &&
    manualActivityAccounts(visibleAccounts, householdId, userId).eligible.some((account) =>
      account.is_manual && reportCurrencyCode(account.currency) === currency);
  const native = Platform.OS !== 'web';
  // Measure inside the page padding. The web rail, safe areas and rem
  // gutters can each change the space available without a window resize.
  const reportBody = reportWidth || Math.max(1, width - 32);
  const readableWidth = reportBody / fontScale;
  const sideBySide = readableWidth >= 900;
  const compact = readableWidth < 428;
  // Keep Cash flow, Calendar and Business intact at phone widths. Allow
  // pairs, then a single column, as text scales past the available room.
  const controlWidth = Math.min(456, reportBody) - 8 * webTextScale;
  const labelSpace = controlWidth / fontScale;
  const reportColumns = labelSpace < 152 ? 1 : labelSpace < 276 ? 2 : undefined;
  const groupingChoice = !viewingFamily && !viewingBusiness && reportAnalysis !== 'calendar' ? (
    <View className="max-w-full flex-row flex-wrap items-center gap-2">
      <Text className="text-sm text-ink-600 dark:text-ink-300">Group by</Text>
      <ReportChoice title="Group activity by" value={grouping} options={GROUPINGS} icon="layers-outline"
        onChange={setGrouping} />
    </View>
  ) : null;
  const familyError = viewingFamily ? family.error?.message ?? familyDateError ?? (familyAccountError ? 'A selected Family account is unavailable.'
    : familyCheckExpired && online ? 'Couldn’t recheck access to this Family report.' : null) : null;
  const currencyError = discoveryEnabled && needsCurrency ? currentCurrencies.error : null;
  const error = scope.error ?? currencyError ?? (loadEnabled ? current.error ?? (viewingFamily ? previous.error : null) : null);
  const offline = accessPaused || (discoveryEnabled && needsCurrency && currentCurrencies.isPaused) ||
    (loadEnabled && current.isPaused) || (viewingFamily && family.isPaused);
  const loading = !error && !familyError && !offline && (!enabled || (periodEnabled && (!loadEnabled || current.isPending)));
  const hasReportContent = report !== null && visibleAccounts.length > 0 &&
    (report.summary.countedTransactions > 0 || report.calendar !== null);
  const hasResults = !unavailableAccountCount && !current.data?.truncated &&
    (viewingBusiness ? filters.tagIds.length > 0 && businessStatement !== null : hasReportContent);
  const showResults = hasResults && loadEnabled && !error && !familyError && !offline && !loading;
  const keepResults = hasResults && (showResults || (loading && canRetainResults));
  const hasCompleteView = online && mfaStatus === 'ready' && loadEnabled && !error && !offline &&
    current.isSuccess && !current.isFetching && !current.data?.truncated && (!viewingBusiness || businessStatement !== null);
  const canSaveView = hasCompleteView && !scope.isFetching;
  const showFamilyHeading = viewingFamily && enabled && !error && !familyError && !offline && !loading;
  const comparisonStatus: ReportComparisonStatus = !bounds.previous ? 'none' : previous.isPaused ? 'offline' : previous.isError ? 'failed'
    : previous.isPending || (!viewingFamily && (previous.isFetching || current.isFetching)) ? 'loading' : previous.data?.truncated ? 'partial' : 'ready';
  const askPrevious = bounds.previous && previous.isSuccess && previous.fetchStatus === 'idle' && previous.data && !previous.data.truncated
    ? { range: bounds.previous, data: previous.data, queryKey: previousKey } : null;
  const askCurrent = !viewingFamily && !viewingBusiness && mfaStatus === 'ready' && focused && loadEnabled && !error && !loading
    && !dateOpener && !showSaved && unavailableAccountCount === 0 && current.isSuccess && current.data && !current.data.truncated
    ? { range: bounds.current, data: current.data, queryKey: currentKey } : null;
  const askKey = JSON.stringify([userId, householdId, visibilityKey, period, bounds.current, bounds.previous, currency, filters]);
  const askProps = askCurrent ? {
    accessSources: [{ queryKey: profileKey, data: profile }, { queryKey: scopeKey, data: scope.data }],
    period: period.preset, today, householdId, currency, availableCurrencies: currencyChoices,
    filters, visibleIds, accountLabels: accountCatalog?.labels, filterCount, current: askCurrent, previous: askPrevious,
  } : null;
  const spendingExplanation = askProps?.previous && comparison && (report?.activity.spending.length || comparison.countedTransactions)
    ? <AskMintea key={askKey} {...askProps} entry="spending-change" /> : null;
  // The periodic account check can keep the dialog mounted. The action
  // covers the image and blocks handoff until every source is current.
  const showImageAction = personal && (analysis === 'flow' || analysis === 'trend') && hasCompleteView &&
    !dateOpener && !showSaved && !current.isPlaceholderData;
  const compactTools = isCompact && compact && !viewingFamily;
  const toolsOpen = compactTools && showTools;

  function closeTools() {
    setShowTools(false);
    focusReportControl(toolsAction);
  }

  function refresh() {
    setVerifiedScope(null);
    void refetchScope().then(({ isSuccess }) => {
      if (!isSuccess) return;
      setVisitVerifiedAt(Date.now());
      setVerifiedScope(scopeIdentity);
      if (viewingFamily) void family.refetch({ cancelRefetch: true });
    });
    if (viewingFamily || !periodEnabled) return;
    if (discoveryEnabled) {
      void currentCurrencies.refetch();
      if (bounds.previous) void previousCurrencies.refetch();
    }
    if (!loadEnabled) return;
    void current.refetch();
    if (!viewingBusiness && bounds.previous) void previous.refetch();
  }

  function changeAnalysis(next: ReportAnalysis) {
    if (next === 'business') setSelectedCurrency(currency);
    if ((next === 'business') !== viewingBusiness) setSavedVersion(null);
    setAnalysis(next);
    setNotice(null);
  }

  async function verifyBusinessExport(signal: AbortSignal) {
    const [reader, accounts] = await Promise.all([fetchProfile(client), fetchAccounts(client)]);
    if (signal.aborted || reader.id !== userId || reader.household_id !== householdId || reader.timezone !== profile.timezone) return null;
    const currentIds = new Set(accounts.filter((account) => inPersonalReportScope(account, householdId, userId))
      .map(({ id }) => id));
    if (currentIds.size !== visibleIds.size || [...currentIds].some((id) => !visibleIds.has(id))) return null;
    const data = await loadPeriod(bounds.current, signal);
    return buildBusinessStatement({ data, filters, currency, accountIds: currentIds, householdId, range: bounds.current });
  }

  // A dated link can open a retained tab. The first render still has the
  // preceding report's period until its parameters have been applied.
  if (openingReport) return <ReportOpening />;

  const reportTools = (compactTools ? toolsOpen : enabled && !viewingFamily) ? (
    <View nativeID={compactTools ? reportToolsId : undefined}
      role={compactTools ? 'group' : undefined} accessibilityLabel={compactTools ? 'Report tools' : undefined}
      className={compactTools
        ? 'flex-row flex-wrap items-center gap-2 rounded-2xl border border-ink-200 bg-white p-2 dark:border-ink-800 dark:bg-ink-900'
        : 'max-w-full flex-row flex-wrap items-center gap-2'}>
      {compactTools
        ? <Button label="Refresh" accessibilityLabel="Refresh reports" variant="ghost" disabled={!enabled || loading}
          onPress={() => { closeTools(); refresh(); }} className="!px-3" />
        : <IconButton name="refresh-outline" label="Refresh reports" disabled={loading} onPress={refresh} className={native ? 'min-h-12 min-w-12' : undefined} />}
      {showImageAction && report ? (
        <ReportImageAction key={JSON.stringify([askKey, analysis, current.dataUpdatedAt])}
          range={bounds.current} currency={currency} filtered={filtered} summary={report.summary} compact={!compactTools && readableWidth < 740}
          hasIncome={report.activity.income.length > 0} hasSpending={report.activity.spending.length > 0}
          sources={[
            { queryKey: profileKey, data: profile },
            { queryKey: scopeKey, data: scope.data },
            { queryKey: currentKey, data: current.data },
          ]} />
      ) : null}
      {compactTools || readableWidth >= 640 ? (
        <Button ref={savedAction} label="Saved reports" variant={compactTools ? 'ghost' : 'secondary'}
          className={compactTools ? '!px-3' : undefined} disabled={!enabled} onPress={() => setShowSaved(true)} />
      ) : <IconButton ref={savedAction} name="bookmark-outline" label="Saved reports" onPress={() => setShowSaved(true)} className={native ? 'min-h-12 min-w-12' : undefined} />}
    </View>
  ) : null;

  return <SpendingEvidenceAccounts accounts={accountCatalog?.accounts} viewerId={userId} householdId={householdId}>
    <SafeAreaView edges={['top', 'left', 'right']} className="flex-1 bg-ink-50 dark:bg-ink-950">
      {/* Browser text zoom changes rem units without changing RN's fontScale. */}
      {!native ? <View testID="reports-text-scale" pointerEvents="none" aria-hidden className="absolute h-px w-4 opacity-0"
        onLayout={({ nativeEvent }) => setWebTextScale(nativeEvent.layout.width / 16)} /> : null}
      <ScrollView ref={scroll} contentContainerClassName="pb-16" showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets={Platform.OS === 'ios'}>
        <View ref={scrollContent} collapsable={false} className={`w-full max-w-[1272px] self-center gap-3 px-4 pt-4 sm:gap-5 sm:px-7 sm:pt-9 lg:px-9 ${width < 640 ? 'web:!px-[16px] web:!pt-[16px]' : ''}`}>
          <View className="gap-3 sm:gap-4" onLayout={({ nativeEvent }) => setReportWidth(nativeEvent.layout.width)}>
            <View {...(toolsOpen ? inlineEscape(closeTools) : {})} onAccessibilityEscape={toolsOpen ? closeTools : undefined}
              className="gap-2">
              <View className={`flex-row flex-wrap items-center justify-between ${compactTools ? 'gap-2' : 'gap-3'}`}>
                <View className={readableWidth < 278 || (viewingFamily && compact)
                  ? 'w-full' : `flex-1 ${compactTools ? 'min-w-[110px]' : isCompact || native ? 'min-w-[134px]' : 'min-w-0'}`}>
                  <Text accessibilityRole="header" aria-level={1} className="text-3xl font-display web:font-bold tracking-[-1.25px] text-ink-900 dark:text-ink-50 sm:text-[36px] sm:leading-[44px]">
                    {viewingFamily ? showFamilyHeading ? family.data?.name ?? 'Family report' : 'Family report' : 'Reports'}
                  </Text>
                  {!viewingFamily || showFamilyHeading ? <Text className="mt-1 text-sm text-ink-500 dark:text-ink-400">
                    {viewingFamily ? `Family view · ${visibleIds.size} ${visibleIds.size === 1 ? 'account' : 'accounts'} · ` : ''}{reportRangeLabel(bounds.current)} · {currency}
                  </Text> : null}
                </View>
                <ProfileShortcut placement="header" current="reports" />
                {viewingFamily ? <Button ref={closeFamilyAction} label="Close Family view" variant="secondary" onPress={closeFamilyReport} />
                  : compactTools ? (
                  <Pressable ref={toolsAction} accessibilityRole="button" accessibilityLabel="Report tools"
                    accessibilityState={{ expanded: toolsOpen }} aria-expanded={toolsOpen}
                    aria-controls={toolsOpen ? reportToolsId : undefined} onPress={() => setShowTools((current) => !current)}
                    className={`min-h-11 min-w-11 items-center justify-center rounded-xl px-1.5 ios:min-h-[44px] ios:min-w-[44px] android:min-h-[48px] android:min-w-[48px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-500 ${toolsOpen
                      ? 'bg-mint-100 dark:bg-mint-900' : 'bg-ink-100 hover:bg-ink-200 dark:bg-ink-900 dark:hover:bg-ink-800'}`}>
                    <Text className="text-center text-sm font-semibold text-ink-900 dark:text-ink-100">Tools</Text>
                  </Pressable>
                  ) : reportTools}
              </View>
              {compactTools ? reportTools : null}
            </View>
            {!viewingFamily ? <SegmentedControl options={ANALYSES} columns={reportColumns} value={analysis} onChange={changeAnalysis} className="w-full max-w-[456px]" /> : null}
            {!viewingFamily ? <View className="flex-row flex-wrap items-center gap-1.5 sm:gap-2">
              <ReportChoice title="Report period" triggerRef={periodAction} value={period.preset}
                options={[...REPORT_PERIODS, { value: 'custom' as const, label: 'Custom dates' }]}
                icon="calendar-outline"
                onChange={(preset) => preset === 'custom' ? setDateOpener(periodAction) : changePeriod({ preset })} />
              {enabled ? (
                <>
                  {!viewingBusiness ? <Pressable accessibilityRole="button" accessibilityLabel={`Report filters${filterCount ? ', ' + filterCount + ' selected' : ''}`}
                    accessibilityState={{ expanded: showFilters }} aria-expanded={showFilters}
                    onPress={() => setShowFilters((previous) => !previous)}
                    className={`${native ? 'ios:min-h-[44px] android:min-h-[48px] active:bg-ink-100 dark:active:bg-ink-800' : 'min-h-11'} flex-row items-center justify-center rounded-full border ${compact ? 'gap-1.5 px-2.5' : 'gap-2 px-4'} focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500 ${showFilters || filtered
                      ? 'border-mint-300 bg-mint-100 dark:border-mint-700 dark:bg-mint-950'
                      : 'border-ink-200 bg-white hover:bg-ink-100 dark:border-ink-800 dark:bg-ink-900 dark:hover:bg-ink-800'}`}>
                    {!compact || width >= 375 ? <Ionicons name="options-outline" accessible={false} aria-hidden size={16} color={filtered ? colors.accent : colors.textMuted} /> : null}
                    <Text className="text-sm font-medium text-ink-900 dark:text-ink-100">Filters{filtered ? ` · ${filterCount}` : ''}</Text>
                  </Pressable> : null}
                  {!viewingBusiness && filtered && !showFilters ? (
                    <Button label="Clear filters" variant="ghost" onPress={() => { setFilters(EMPTY_REPORT_FILTERS); setNotice(null); }} />
                  ) : null}
                  {currencyChoices.length > 1 ? (
                    <ReportChoice title="Report currency" value={currency} icon="wallet-outline"
                      options={currencyChoices.map((code) => ({ value: code, label: code }))}
                      onChange={(code) => { router.setParams({ currency: code }); setSelectedCurrency(code); setNotice(null); }} />
                  ) : null}
                  {askProps ? <AskMintea key={askKey} {...askProps} /> : null}
                </>
              ) : null}
            </View> : null}
            {!viewingFamily && enabled && (showFilters || viewingBusiness) ? (
              <ReportFilterBar filters={filters} options={options} tagsFirst={viewingBusiness}
                changeFilters={(next) => { setFilters(next); setNotice(null); }} />
            ) : null}
            {viewingBusiness && filters.tagIds.length ? <Text className="text-xs leading-5 text-ink-500 dark:text-ink-400">
              Each posted entry counts once across selected tags. Splits inherit tags on the original entry.
              {visibleAccounts.some((account) => account.is_hidden && (!selectedAccountIds || selectedAccountIds.has(account.id)))
                ? ' Includes accounts hidden from the Accounts list. Hidden transactions stay out.' : ''}
            </Text> : null}
          </View>

          {!viewingFamily && notice ? <Text accessibilityLiveRegion="polite" className="text-sm text-ink-600 dark:text-ink-300">{notice}</Text> : null}
          {!viewingFamily && (report || businessStatement) && current.isFetching && !loading && !offline && !error ? (
            <Text accessibilityLiveRegion="polite" className="text-sm text-ink-600 dark:text-ink-300">Refreshing the selected period…</Text>
          ) : null}
          {showFamilyHeading ? <SegmentedControl options={FAMILY_ANALYSES} value={familyAnalysis}
            columns={Math.min(labelSpace, 334 / fontScale) < 228 ? 1 : undefined}
            onChange={setFamilyAnalysis} className="w-full max-w-[342px]" /> : null}
          {familyError ? <ErrorNotice message={familyError} onRetry={refresh} /> : error ? (
            <ErrorNotice message="The report couldn’t load. Try refreshing." onRetry={refresh} />
          ) : offline ? (
            <ErrorNotice message="Connect to verify this report and load the selected dates." />
          ) : personalDateError ? (
            <Card><EmptyState icon="calendar-outline" title="Review the selected dates" message={personalDateError}
              action={<Button ref={suggestedDatesAction} label="Edit dates" variant="secondary" onPress={() => setDateOpener(suggestedDatesAction)} />} />
            </Card>
          ) : loading ? (
            <View className="gap-4">
              {personal && reportAnalysis === 'flow' ? (
                <Card className="gap-2 p-2">
                  <View className="min-h-32 justify-between gap-3 rounded-2xl bg-ink-50 p-3 dark:bg-ink-950">
                    <Text role="status" accessibilityLiveRegion="polite" className="text-sm text-ink-600 dark:text-ink-300">Loading cash flow…</Text>
                    <Skeleton className="h-8 w-32" />
                  </View>
                  <View className="flex-row gap-2">
                    <Skeleton className="h-16 flex-1" />
                    <Skeleton className="h-16 flex-1" />
                  </View>
                </Card>
              ) : <Skeleton className="h-52" rounded="2xl" />}
              <Skeleton className="h-64" rounded="2xl" />
            </View>
          ) : !viewingFamily && unavailableAccountCount > 0 ? (
            <Card><EmptyState icon="options-outline" title="Selected accounts are unavailable"
              message={`${unavailableAccountCount} selected ${unavailableAccountCount === 1 ? 'account is' : 'accounts are'} unavailable. Review the account scope to load complete totals.`}
              action={<Button label={selectedAccountIds?.size ? 'Use remaining selected accounts' : 'Use all available accounts'} variant="secondary"
                onPress={() => setFilters({ ...filters, accountIds: [...(selectedAccountIds ?? [])] })} />} />
            </Card>
          ) : viewingBusiness && !filters.tagIds.length ? (

            <Card><EmptyState icon="pricetag-outline" title="Business & rental statement"
              message="Choose the tags you use for business or rental activity to see income, expenses, and monthly results."
              action={!options.tagIds.length ? <Button label="Open Transactions" variant="secondary" onPress={() => router.navigate('/(tabs)/transactions')} /> : undefined} /></Card>

          ) : current.data?.truncated ? (
            <Card><EmptyState icon="bar-chart-outline" title="This period exceeded the report limit"
              message={viewingFamily ? 'Ask the publisher to share a shorter period.' : 'Choose a shorter date range to see complete totals, trends, and supporting transactions.'}
              action={viewingFamily ? undefined : <Button ref={suggestedDatesAction} label="Choose dates" variant="secondary" onPress={() => setDateOpener(suggestedDatesAction)} />} />
            </Card>
          ) : viewingBusiness ? (

            businessStatement ? null : <Card><EmptyState icon="options-outline" title="Review statement filters"
              message={unavailableTagCount ? 'A selected tag is unavailable. Open Tags and review the selection.'
                : 'Open Accounts above and review your selection to load the complete statement.'} /></Card>

          ) : !report ? (
            <ErrorNotice message="Could not verify activity for these dates." onRetry={refresh} />
          ) : !hasReportContent ? (
            <Card>
              <EmptyState
                icon={!visibleAccounts.length ? 'wallet-outline' : filtered ? 'options-outline' : 'bar-chart-outline'}
                title={!visibleAccounts.length ? 'Start with an account'
                  : filtered ? 'No posted activity matches these filters' : `No posted activity in ${currency}`}
                message={viewingFamily ? 'This Family view has no matching posted activity in its selected accounts for these dates.'
                  : !visibleAccounts.length ? 'Add a manual account, then record or import activity to see your income and spending.'
                  : lastActiveRange && comparison ? `${comparison.countedTransactions.toLocaleString()} posted ${comparison.countedTransactions === 1 ? 'entry' : 'entries'} in the previous period, ${reportRangeLabel(lastActiveRange)}.`
                    : filtered ? 'Clear the filters to see all posted income and spending in this period.'
                      : canStartManualActivity ? 'Record a purchase or deposit, or import a statement for these dates. Your account balance is tracked separately.'
                        : 'Try another date range. Pending transactions and transfers stay out of these totals.'}
                action={viewingFamily ? undefined : !visibleAccounts.length ? <Button label="Open Accounts" onPress={() => router.navigate('/(tabs)/accounts')} /> : (
                  <View className="flex-row flex-wrap items-center justify-center gap-2">
                    {canStartManualActivity ? <Button label="Open Activity" onPress={() => router.navigate('/(tabs)/transactions')} /> : null}
                    {lastActiveRange ? (
                      <Button label="View previous period" variant="secondary"
                        onPress={() => changePeriod({ preset: 'custom', ...lastActiveRange })} />
                    ) : null}
                    {filtered ? (
                      <Button label="Clear filters" variant={lastActiveRange ? 'ghost' : 'secondary'}
                        onPress={() => { setFilters(EMPTY_REPORT_FILTERS); setNotice(null); }} />
                    ) : (
                      <Button ref={suggestedDatesAction} label="Choose dates" variant={lastActiveRange || canStartManualActivity ? 'ghost' : 'secondary'} onPress={() => setDateOpener(suggestedDatesAction)} />
                    )}
                  </View>
                )}
              />
              {spendingExplanation}
            </Card>
          ) : null}

          {keepResults ? <Activity mode={showResults ? 'visible' : 'hidden'}>
            {viewingBusiness && businessStatement ? (
              <BusinessStatement
                key={JSON.stringify([userId, householdId, bounds.current, currency, visibilityKey, filters])}
                statement={businessStatement} currency={currency}
                filename={`mintea-business-statement-${currency}-${bounds.current.start}-to-${bounds.current.end}.csv`}
                canExport={showResults && online && mfaStatus === 'ready' && !scope.isFetching && !current.isFetching && !dateOpener && !showSaved}
                verifyExport={verifyBusinessExport}
              />
            ) : report ? (
              <>
                {reportAnalysis !== 'calendar' ? (
                  <ReportSummary
                    key={JSON.stringify([familyReportId, bounds.current, currency, visibilityKey, filters])}
                    webTextScale={webTextScale}
                    current={report.summary}
                    activity={report.activity}
                    previous={comparison}
                    currentRange={bounds.current}
                    previousRange={bounds.previous}
                    currency={currency}
                    comparisonStatus={comparisonStatus}
                    retryComparison={() => { void previous.refetch(); }}
                    spendingExplanation={spendingExplanation}
                    savingsInReview={savingsRateNeedsReview(report.summary, report.inflows)}
                    incomeReview={<UncategorizedIncomeReview evidence={report.inflows} currency={currency}
                      range={bounds.current} period={report.summary} className="border-t border-ink-100 px-4 pt-3 dark:border-ink-800 sm:px-5" />}
                  />
                ) : null}
                {reportAnalysis === 'flow' ? (
                  <ReportCashFlow
                    key={JSON.stringify([familyReportId, bounds.current, currency, grouping, visibilityKey, filters])}
                    webTextScale={webTextScale}
                    flow={report.flow} currency={currency} groupPicker={groupingChoice} onRevealEvidence={revealCashFlowEvidence}
                  />
                ) : null}
                {report.calendar ? (
                  <SpendingCalendar
                    key={JSON.stringify([familyReportId, bounds.current, currency, visibilityKey, filters])}
                    webTextScale={webTextScale} days={report.calendar} range={bounds.current} currency={currency} today={today}
                  />
                ) : null}
                {report.breakdown ? (
                  <View className={`gap-4 ${report.trend && sideBySide ? 'flex-row items-start' : ''}`}>
                    {report.trend ? (
                      <View className="min-w-0 flex-[1.12]">
                        <ReportTrends key={JSON.stringify([familyReportId, bounds.current, currency, visibilityKey, filters])}
                          stacked={readableWidth < 320} webTextScale={webTextScale}
                          trend={report.trend} range={bounds.current} currency={currency} />
                      </View>
                    ) : null}
                    <View className="min-w-0 flex-1">
                      <ReportBreakdown key={JSON.stringify([familyReportId, bounds.current, currency, grouping, visibilityKey, filters])}
                        stacked={readableWidth < 280}
                        breakdown={report.breakdown} currency={currency} groupPicker={report.trend ? groupingChoice : null} />
                    </View>
                  </View>
                ) : null}
              </>
            ) : null}
          </Activity> : null}
        </View>
      </ScrollView>
      {!viewingFamily && dateOpener ? <CustomReportDates range={bounds.current} today={today} apply={changePeriod}
        compare={!viewingBusiness} close={() => {
          setDateOpener(null);
          focusReportControl(dateOpener, periodAction);
        }} /> : null}
      {!viewingFamily && showSaved ? (
        <SavedReports
          client={client}
          scope={{ userId, householdId }}
          openedVersion={savedVersion}
          setOpenedVersion={setSavedVersion}
          view={viewingBusiness ? { period, filters, grouping: 'category', currency, analysis: 'business' } : { period, filters, grouping, currency }}
          canSave={canSaveView}
          familyAccounts={enabled ? familyPublishingAccountOptions(personalAccounts, { viewerId: userId, householdId }, selectedAccountIds) : []}
          categories={options.categoryIds}
          tags={(current.data?.tags ?? []).map(({ id, name }) => ({ id, label: name }))}
          open={openView}
          openFamily={showFamilyReport}
          close={() => { setShowSaved(false); focusReportControl(savedAction); }}
        />
      ) : null}
    </SafeAreaView>
  </SpendingEvidenceAccounts>;
}
