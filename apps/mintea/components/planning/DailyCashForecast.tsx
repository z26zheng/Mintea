import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, Text, View, type TextInput } from 'react-native';
import { Switch } from '../Switch';
import { useFocusEffect, useRouter } from 'expo-router';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useQuery } from '@tanstack/react-query';
import {
  CASH_BALANCE_MAX_AGE_DAYS,
  CASH_HISTORY_DAYS,
  EVERYDAY_SPENDING_DAYS,
  PLAN_CURRENCY,
  billPlansQuery,
  buildRecurringWorkspace,
  cashForecastAccountsQuery,
  collectBillPayments,
  collectForecastBills,
  dailyScenarioSpendingIssue,
  estimateEverydayOutflow,
  fetchForecastTransferCredits,
  forecastDebtExtras,
  forecastPortfolioDebtExtras,
  forecastDaysBetween,
  forecastPaychecks,
  formatFullDate,
  formatMoney,
  formatShortDate,
  isPortfolioDebtForecast,
  observedCashActivity,
  partialStatementCandidates,
  projectDailyCash,
  projectCashFlow,
  reportCurrencyCode,
  recurringBillsQuery,
  reviewForecastPaychecks,
  reviewPartialStatementPayments,
  fetchReportPeriod,
  shiftForecastDate,
  summarizeBeforePayday,
  toIsoDateInTimeZone,
  type CashDebtForecastPlan,
  type ForecastCushion,
  type ForecastDay,
  type ForecastPaycheckChange,
  type RecurringBill,
  type SavedCashFlowScenario,
} from '@mintea/core';

import { useAuth } from '../../lib/auth';
import { useAccountAccess } from '../../lib/accountAccessBoundary';
import { useTheme } from '../../lib/theme';
import { FinancialChart } from '../FinancialChart';
import { ChoiceSheet } from '../FilterSheet';
import { Button, Card, ErrorNotice, IconBadge, IconButton, Money, SegmentedControl, Skeleton } from '../ui';
import { ScenarioChoices } from './CashFlowComparison';
import { MoneyField, PlanFigure, PlanHeading, readPlanMoney } from './fields';
import { ForecastExcludedBills } from './ForecastExcludedBills';
import { ForecastBeforePayday } from './ForecastBeforePayday';
import { ForecastPaycheckEntry } from './ForecastPaycheckEntry';
import { cashBalanceReviewMessage, forecastCashAccountKey, forecastCashDrafts, forecastLimitations, forecastOverdueBills,
  forecastScope, readAccountCashDraft, readPooledCashDraft, retainForecastCashDrafts, reviewCashBalance } from './forecastScope';
import { ForecastDayReview, ForecastShortfallReview, type ForecastEvidenceActions } from './ForecastDayReview';
import { ForecastPurchaseCheck, type RevealBudgetPurchase } from './ForecastPurchaseCheck';
import type { BudgetPurchaseTransfer } from './useBudgetPurchase';
import { usePlanProfile } from './usePlanAccounts';
import { scopedBillPayments, scopedPlanEntries, visiblePlanAccounts } from './planDataScope';

const HORIZONS = [
  { value: '30', label: '30 days' },
  { value: '60', label: '60 days' },
  { value: '90', label: '90 days' },
] as const;
type Range = (typeof HORIZONS)[number]['value'];
const PAGE_SIZE = 7;
const DAY_VIEWS = [{ value: 'key', label: 'Key dates' }, { value: 'all', label: 'All days' }] as const;
const DETAIL = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const MUTED = 'text-xs leading-5 text-ink-600 dark:text-ink-300';
const NO_PAYCHECK_CHANGES: readonly ForecastPaycheckChange[] = [];

type ProfileScope = { userId: string; householdId: string; today: string; timezone: string; currency: string };
type CashChoice = { id: string; name: string; currency: string; cents: number | null; mask?: string | null };

function ForecastScopeChooser({ accountId, selected, accounts, checking, active, onChange }: {
  accountId: string | null;
  selected: CashChoice | undefined;
  accounts: CashChoice[];
  checking: boolean;
  active: boolean;
  onChange: (accountId: string | null) => void;
}) {
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  const choices = [
    { value: 'all', label: 'All cash accounts', description: 'Combined balances in one currency' },
    ...accounts.map((account) => ({
      value: account.id,
      label: account.mask ? `${account.name} · ${account.mask}` : account.name,
      description: account.cents === null ? `${account.currency} · Recent balance needed` : account.currency,
    })),
  ];
  const label = selected ? `${selected.name}${selected.mask ? ` · ${selected.mask}` : ''} · ${selected.currency}`
    : accountId ? (checking ? 'Checking selected account…' : 'Account unavailable') : 'All cash accounts';
  const canChoose = active && (accounts.length > 0 || accountId !== null);
  useEffect(() => {
    if (!canChoose) setOpen(false);
  }, [canChoose]);
  return (
    <View className="min-w-[165px] flex-1">
      <Pressable accessibilityRole="button" accessibilityLabel={`Forecast scope, ${label}`}
        accessibilityState={{ disabled: !canChoose, expanded: open && canChoose }} aria-expanded={open && canChoose}
        disabled={!canChoose} onPress={() => setOpen(true)}
        className="min-h-11 flex-row items-center justify-between gap-2 rounded-xl border border-ink-200 px-3 py-2.5 hover:bg-ink-50 dark:border-ink-700 dark:hover:bg-ink-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500">
        <Ionicons name="wallet-outline" size={17} color={colors.textMuted} aria-hidden accessible={false} />
        <Text className="min-w-0 flex-1 text-sm font-semibold text-ink-900 dark:text-ink-50">{label}</Text>
        {canChoose ? <Ionicons name="chevron-down" color={colors.textMuted} size={16} accessible={false} aria-hidden /> : null}
      </Pressable>
      <ChoiceSheet visible={open && canChoose} title="Forecast scope" options={choices}
        value={accountId ?? 'all'} onClose={() => setOpen(false)}
        onChange={(next) => onChange(next === 'all' ? null : next)} />
    </View>
  );
}

function FeatureSwitch({ label, value, onChange }: { label: string; value: boolean; onChange: (value: boolean) => void }) {
  const { colors } = useTheme();
  return (
    <View className="min-h-11 flex-row items-center justify-between gap-3">
      <Text className="min-w-0 flex-1 text-sm font-medium text-ink-900 dark:text-ink-50">{label}</Text>
      <Switch accessibilityLabel={label} value={value} onValueChange={onChange} trackColor={{ true: colors.accent }} />
    </View>
  );
}

function DaySchedule({ days, lowest, firstShortfall, currency, baselineDays, comparison, actions }: {
  days: ForecastDay[];
  lowest: ForecastDay;
  firstShortfall: ForecastDay | null;
  currency: string;
  baselineDays?: ForecastDay[];
  comparison?: string;
  actions: ForecastEvidenceActions;
}) {
  const [view, setView] = useState<'key' | 'all'>('key');
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [open, setOpen] = useState<string | null>(null);
  const baselineByDate = new Map(baselineDays?.map((day) => [day.date, day]));
  const rows = view === 'all' ? days : days.filter((day, index) =>
    index === 0 || index === days.length - 1 || day.date === lowest.date || day.date === firstShortfall?.date || day.events.length || day.scenarioCents);
  return (
    <Card className="gap-3 rounded-[22px] p-4 sm:p-5">
      <PlanHeading title="Day-by-day forecast" detail="Balances reflect the end of each day." />
      <SegmentedControl options={[...DAY_VIEWS]} value={view} onChange={(next) => { setView(next); setLimit(PAGE_SIZE); setOpen(null); }}
        className="w-full sm:max-w-xs" />
      {rows.slice(0, limit).map((day) => {
        const expanded = day.date === open;
        return (
          <View key={day.date} className="gap-1 border-t border-ink-100 dark:border-ink-800">
            <Pressable accessibilityRole="button" aria-expanded={expanded} accessibilityState={{ expanded }}
              accessibilityLabel={`${formatFullDate(day.date)}, ${formatMoney(day.balanceCents, { currency })}, ${day.events.length} scheduled ${day.events.length === 1 ? 'item' : 'items'}`}
              onPress={() => setOpen(expanded ? null : day.date)} className="min-h-12 flex-row flex-wrap items-center justify-between gap-x-3 rounded-xl px-1.5 py-2 active:bg-ink-100 dark:active:bg-ink-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500">
              <View className="min-w-[105px] flex-1">
                <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">{formatShortDate(day.date)}</Text>
                <Text className={MUTED}>{day.events.length ? `${day.events.length} scheduled ${day.events.length === 1 ? 'item' : 'items'}`
                  : day.scenarioCents ? 'Scenario adjustment' : day.everydayCents ? 'Everyday spending' : 'No modeled activity'}</Text>
              </View>
              <Money cents={day.balanceCents} currency={currency} size="sm" colorize="both" />
              <Text aria-hidden className="text-base font-semibold text-mint-700 dark:text-mint-300">{expanded ? '−' : '+'}</Text>
            </Pressable>
            {expanded ? <ForecastDayReview day={day} currency={currency} baseline={baselineByDate.get(day.date)} comparison={comparison} actions={actions} /> : null}
          </View>
        );
      })}
      {limit < rows.length ? <Button variant="ghost" className="self-start" label="Show more dates" onPress={() => setLimit(limit + PAGE_SIZE)} /> : null}
    </Card>
  );
}

type DebtComparisonProps = {
  debtPlan: CashDebtForecastPlan | null;
  onClearDebtPlan: () => void;
  onEditDebtPlan: () => void;
  onReviewScenario: (id: string | null) => void;
};

type BudgetPurchaseProps = {
  budgetPurchase?: BudgetPurchaseTransfer | null;
  onRevealBudgetPurchase?: RevealBudgetPurchase;
};

function Forecast({ scope, scenarios, active, refreshCalendar, debtPlan, onClearDebtPlan, onEditDebtPlan, onReviewScenario,
  budgetPurchase, onRevealBudgetPurchase }: DebtComparisonProps & BudgetPurchaseProps & {
  scope: ProfileScope; scenarios: readonly SavedCashFlowScenario[]; active: boolean; refreshCalendar: () => Promise<unknown>;
}) {
  const { client } = useAuth();
  const accessRevision = useAccountAccess()?.revision;
  const router = useRouter();
  const { colors } = useTheme();
  const [range, setRange] = useState<Range>('30');
  const [chosenCurrency, setChosenCurrency] = useState<string>();
  const [includeDetected, setIncludeDetected] = useState(true);
  const [includeEveryday, setIncludeEveryday] = useState(true);
  const [scenarioId, setScenarioId] = useState<string | null>(null);
  const [cushionPreview, setCushionPreview] = useState<{ scope: string; value: ForecastCushion } | null>(null);
  const [accountId, setAccountId] = useState<string | null>(debtPlan?.fundingAccountId ?? null);
  const [pausedDebtPlanId, setPausedDebtPlanId] = useState<string | null>(null);
  const openedDebtPlan = useRef<string | null>(null);
  const { today, householdId, userId } = scope;
  const calendarScope = JSON.stringify([today, scope.timezone]);
  const [storedCash, setStoredCash] = useState(() => forecastCashDrafts(calendarScope));
  const [paycheckChanges, setPaycheckChanges] = useState<Record<string, ForecastPaycheckChange[]>>({});
  const [editingCash, setEditingCash] = useState(false);
  const startingCashInput = useRef<TextInput>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [verified, setVerified] = useState(false);
  const { pooled: manualCash, accounts: accountCash, expired: expiredCash } = forecastCashDrafts(calendarScope, storedCash);
  useEffect(() => {
    setStoredCash((current) => forecastCashDrafts(calendarScope, current));
  }, [calendarScope]);
  const portfolio = debtPlan && isPortfolioDebtForecast(debtPlan) ? debtPlan : null;
  const debtAccountIds = useMemo(() => {
    if (!debtPlan) return [];
    return isPortfolioDebtForecast(debtPlan) ? debtPlan.debts.map(({ id }) => id).sort() : [debtPlan.debtAccountId];
  }, [debtPlan]);
  useEffect(() => {
    if (!debtPlan || openedDebtPlan.current === debtPlan.id) return;
    openedDebtPlan.current = debtPlan.id;
    setAccountId(debtPlan.fundingAccountId);
    setChosenCurrency(debtPlan.currency);
    setEditingCash(false);
    const days = forecastDaysBetween(today, debtPlan.firstDate);
    setRange(isPortfolioDebtForecast(debtPlan) || days >= 60 ? '90' : days >= 30 ? '60' : '30');
  }, [debtPlan, today]);
  const accountData = useQuery({ ...cashForecastAccountsQuery(client, scope, debtAccountIds), enabled: active, refetchOnWindowFocus: 'always', refetchOnReconnect: 'always' });
  const schedules = useQuery({ ...billPlansQuery(client, { householdId, userId }), enabled: active, refetchOnWindowFocus: 'always' });
  const bills = useQuery({ ...recurringBillsQuery(client, scope), enabled: active, refetchOnWindowFocus: 'always' });
  const refetchAccounts = accountData.refetch;
  const refetchSchedules = schedules.refetch;
  const refetchBills = bills.refetch;
  const recheck = useCallback(() => Promise.all([
    refetchAccounts({ cancelRefetch: false }), refetchSchedules({ cancelRefetch: false }),
    refetchBills({ cancelRefetch: false }),
  ]), [refetchAccounts, refetchSchedules, refetchBills]);
  useFocusEffect(useCallback(() => {
    if (!active) return;
    let current = true;
    void recheck().then(() => { if (current) setVerified(true); });
    return () => { current = false; setVerified(false); };
  }, [active, recheck]));

  const usableAccountData = verified && !accountData.isError && !accountData.isPaused ? accountData.data : undefined;
  const accountsChecked = Boolean(usableAccountData && !accountData.isFetching && !refreshing);
  const accountRows = useMemo(() => visiblePlanAccounts(usableAccountData?.accounts ?? [], { userId, householdId }), [usableAccountData, userId, householdId]);
  const currentAccountIds = useMemo(() => new Set(accountRows.map(({ id }) => id)), [accountRows]);
  const eligibleAccounts = useMemo(() =>
    usableAccountData?.cashAccounts.filter((account) => currentAccountIds.has(account.id)) ?? [],
  [usableAccountData, currentAccountIds]);
  const choices = useMemo(() => {
    const masks = new Map(accountRows.map(({ id, mask }) => [id, mask]));
    return eligibleAccounts.map((account) => ({ ...account, mask: masks.get(account.id) }));
  }, [accountRows, eligibleAccounts]);
  useEffect(() => {
    if (accountsChecked) setStoredCash((previous) => {
      const current = forecastCashDrafts(calendarScope, previous);
      return retainForecastCashDrafts(current, eligibleAccounts);
    });
  }, [accountsChecked, calendarScope, eligibleAccounts]);

  const manualBillCurrencies = !schedules.isError && !schedules.isPaused ? schedules.data?.plans
    .filter((plan) => plan.household_id === householdId && plan.user_id === userId && plan.state === 'tracked' && !plan.account_id)
    .flatMap((plan) => {
      const code = reportCurrencyCode(plan.currency);
      return code ? [code] : [];
    }) ?? [] : [];
  const currencies = [...new Set([scope.currency || PLAN_CURRENCY, ...manualBillCurrencies,
    ...Object.keys(manualCash), ...eligibleAccounts.map((account) => account.currency)])].sort();
  const pooledCurrency = chosenCurrency && currencies.includes(chosenCurrency) ? chosenCurrency
    : currencies.includes(scope.currency) ? scope.currency : currencies[0] ?? (scope.currency || PLAN_CURRENCY);
  const { account, currency, currencyAccounts, scopedAccounts: cashAccounts } = useMemo(
    () => forecastScope(accountId && !accountsChecked ? [] : choices, accountId, pooledCurrency),
    [accountId, accountsChecked, choices, pooledCurrency],
  );
  const accountUnavailable = accountId !== null && !account;
  const cashAccountKey = forecastCashAccountKey(cashAccounts);
  const horizon = range === '30' ? 30 : range === '60' ? 60 : 90;
  const lastDay = shiftForecastDate(today, horizon - 1);
  const lastSupportedDay = shiftForecastDate(today, 89);
  const usable = useMemo(() => cashAccounts.filter((account) => account.cents !== null), [cashAccounts]);
  const verifiedIds = useMemo(() => new Set(usable.map(({ id }) => id)), [usable]);
  const currencyVerifiedIds = useMemo(() =>
    new Set(currencyAccounts.filter((account) => account.cents !== null).map(({ id }) => id)),
  [currencyAccounts]);
  const cashTotal = Number(usable.reduce((sum, account) => sum + BigInt(account.cents ?? 0), 0n));
  const currentCash = usable.length && Number.isSafeInteger(cashTotal) ? cashTotal : null;
  const oldest = usable.map(({ date }) => date).filter((date): date is string => date !== null).sort()[0];
  const cashDraft = accountId ? readAccountCashDraft(accountCash, account) : readPooledCashDraft(manualCash, currency, cashAccountKey);
  const override = cashDraft.trim() ? readPlanMoney(cashDraft, true) : null;
  const useEnteredCash = override !== null;
  const invalidOverride = Boolean(cashDraft.trim()) && override === null;
  const startingCents = invalidOverride ? null : override ?? currentCash;
  const debtSelected = debtPlan !== null && pausedDebtPlanId !== debtPlan.id;
  const fundingInScope = Boolean(debtPlan && debtPlan.currency === currency && cashAccounts.some(({ id }) => id === debtPlan.fundingAccountId));
  const historyAccountIds = useMemo(() => {
    const auditDebt = debtSelected && fundingInScope;
    const ids = (auditDebt ? currencyAccounts : cashAccounts).map(({ id }) => id);
    if (auditDebt) ids.push(...debtAccountIds.filter((id) => currentAccountIds.has(id)));
    return new Set(ids);
  }, [cashAccounts, currencyAccounts, debtAccountIds, debtSelected, fundingInScope, currentAccountIds]);
  const historyStart = shiftForecastDate(today, -CASH_HISTORY_DAYS);
  const historyEnabled = active && accountsChecked && historyAccountIds.size > 0;
  const history = useQuery({
    queryKey: ['reports', 'daily-forecast', userId, householdId, currency, [...historyAccountIds].sort(), historyStart, today],
    queryFn: ({ signal }) => fetchReportPeriod(client, { start: historyStart, end: today }, false, {
      householdId, accountIds: historyAccountIds, exactSubset: true, visibleOnly: true, currency, signal,
    }),
    enabled: historyEnabled,
    refetchOnWindowFocus: 'always',
    refetchOnReconnect: 'always',
  });
  const chosenScenario = !debtSelected && !accountId && currency === PLAN_CURRENCY ? scenarios.find(({ id }) => id === scenarioId) : undefined;
  const partialBills = bills.isError || bills.isPaused || Boolean(bills.data?.truncated);
  const partialHistory = history.isError || history.isPaused || Boolean(history.data?.truncated);
  const partialSchedules = schedules.isError || schedules.isPaused;
  const paused = accountData.isPaused || schedules.isPaused || bills.isPaused || history.isPaused;
  const pending = !paused && (!verified || refreshing || accountData.isFetching || schedules.isFetching || bills.isFetching ||
    (historyEnabled && (history.isPending || history.isFetching)));
  const balanceReview = useMemo(() => !useEnteredCash && !partialHistory && history.data
    ? reviewCashBalance(usable, scopedPlanEntries(history.data.transactions, {
      householdId, currency, accountIds: verifiedIds,
    }), today) : null, [useEnteredCash, partialHistory, history.data, usable, householdId, currency, verifiedIds, today]);
  const balanceMessage = cashBalanceReviewMessage(balanceReview);

  async function refreshInputs() {
    setRefreshing(true);
    try {
      await Promise.all([refreshCalendar(), recheck(), historyEnabled ? history.refetch({ cancelRefetch: false }) : null,
        partialCreditIds.length ? partialCredits.refetch({ cancelRefetch: false }) : null]);
    } finally {
      setRefreshing(false);
    }
  }

  function changeCash(value: string) {
    setStoredCash((previous) => {
      const current = forecastCashDrafts(calendarScope, previous);
      if (!accountId) return { ...current, expired: false, pooled: { ...current.pooled, [currency]: { accountKey: cashAccountKey, value } } };
      return account ? { ...current, expired: false, accounts: { ...current.accounts, [account.id]: { currency, value } } } : current;
    });
  }

  function enterCurrentCash() {
    setEditingCash(true);
    startingCashInput.current?.focus();
  }

  const forecastInputs = useMemo(() => {
    const availableBillIds = new Set(currencyAccounts.map(({ id }) => id));
    const scopedPlans = partialSchedules ? [] : (schedules.data?.plans ?? []).filter((plan) =>
      plan.household_id === householdId && plan.user_id === userId && reportCurrencyCode(plan.currency) === currency &&
      (!plan.account_id || currentAccountIds.has(plan.account_id)) &&
      (!plan.card_account_id || currentAccountIds.has(plan.card_account_id))).map((plan) => ({ ...plan, currency }));
    const scopedEstimates = (items: RecurringBill[] = []) => items.filter((bill) =>
      reportCurrencyCode(bill.currency) === currency && currentAccountIds.has(bill.accountId)).map((bill) => ({ ...bill, currency }));
    const detected = partialBills ? [] : scopedEstimates(bills.data?.bills);
    const overdueEstimates = partialBills ? [] : scopedEstimates(bills.data?.overdueEstimates);
    // A capped bill history is unsafe for pattern inference, but its posted
    // payments can still prevent already-paid bills from being projected.
    const knownPayments = bills.isError || bills.isPaused ? [] : bills.data?.payments ?? [];
    const paymentById = new Map(scopedBillPayments(knownPayments, currentAccountIds, currency).map((payment) => [payment.id, payment]));
    if (partialBills && !partialHistory && history.data) {
      const report = history.data;
      const rows = scopedPlanEntries(report.transactions, { householdId, currency, accountIds: currentAccountIds });
      const merchants = [...new Map(rows.flatMap(({ merchant }) => merchant ? [[merchant.id, merchant] as const] : [])).values()];
      for (const payment of collectBillPayments(rows, {
        accounts: accountRows, categories: report.categories, groups: report.groups, merchants,
      }, today)) {
        paymentById.set(payment.id, { ...payment, currency });
      }
    }
    const tracking = buildRecurringWorkspace({
      plans: scopedPlans, overrides: schedules.data?.overrides ?? [],
      statementPayments: schedules.data?.statementPayments,
      reviewedPaymentMatches: schedules.data?.reviewedPaymentMatches,
      paymentRevisions: bills.isError || bills.isPaused ? undefined : bills.data?.paymentRevisions,
      accounts: accountRows, detected, overdueEstimates, ledger: [...paymentById.values()],
      today,
    });
    const scheduled = collectForecastBills({
      events: tracking.events, tracked: [...tracking.tracked, ...tracking.hidden], detected, currency,
      overdueEstimates: tracking.overdueEstimates,
      cashIds: useEnteredCash ? availableBillIds : currencyVerifiedIds,
      detectedCashIds: currencyVerifiedIds,
      today, end: lastDay, includeDetected: includeDetected && !partialSchedules, replacedEstimates: tracking.replacedEstimates,
      account: accountId ? { id: accountId, availableCashIds: availableBillIds } : undefined,
    });

    const scopedCashIds = new Set(cashAccounts.map(({ id }) => id));
    const scopedActivity = !partialHistory && history.data ? observedCashActivity(history.data, {
      householdId, currency, accountIds: scopedCashIds,
    }) : [];
    const activity = scopedActivity.filter(({ accountId }) => verifiedIds.has(accountId));
    // Use the longest forecast to decide if estimates already cover this scope,
    // so choosing a shorter view cannot enable a second paycheck assumption.
    const inferredPaychecks = forecastPaychecks(activity, today, lastSupportedDay);
    const accountHistoryStart = new Map(accountRows.filter(({ id }) => verifiedIds.has(id)).map((row) => {
      const created = new Date(row.created_at);
      // Mintea owns the recorded ledger of a manual account from its creation.
      const started = row.is_manual && !row.plaid_item_id && Number.isFinite(created.getTime())
        ? toIsoDateInTimeZone(created, scope.timezone) : null;
      return [row.id, started] as const;
    }));
    const everydayCents = !partialHistory && history.data
      ? estimateEverydayOutflow(activity, scheduled.coveredPayments, today, accountHistoryStart) : null;
    const modeled = new Set(scheduled.events.map(({ id }) => id));
    const statementCandidates = !partialHistory && history.data ? partialStatementCandidates(
      tracking.events.filter(({ status, bill, nominalDate }) => status !== 'expected' || modeled.has(`bill:${bill.id}:${nominalDate}`)),
      scopedPlanEntries(history.data.transactions, { householdId, currency, accountIds: scopedCashIds }), today, lastDay,
    ) : [];
    return {
      ...scheduled, inferredPaychecks, scopedActivity, scopedCashIds, everydayCents, statementCandidates, trackedBillEvents: tracking.events,
      overdue: forecastOverdueBills(tracking.overdue, { accountId, availableCashIds: availableBillIds, currency }),
    };
  }, [
    accountId, accountRows, cashAccounts, currentAccountIds, bills.data, bills.isError, bills.isPaused, currency, currencyAccounts, currencyVerifiedIds,
    lastDay, lastSupportedDay, history.data, householdId, userId, includeDetected, useEnteredCash, partialBills, partialHistory, partialSchedules,
    schedules.data, scope.timezone, today, verifiedIds,
  ]);

  const { everydayCents, inferredPaychecks, scopedActivity, scopedCashIds, statementCandidates } = forecastInputs;
  const partialCreditIds = useMemo(() => [...new Set(statementCandidates.flatMap(({ debit }) =>
    debit.transfer_pair_id ? [debit.transfer_pair_id] : []))].sort(), [statementCandidates]);
  const partialCredits = useQuery({
    queryKey: ['transactions', 'forecast-statement-credits', userId, householdId, partialCreditIds],
    queryFn: ({ signal }) => fetchForecastTransferCredits(client, householdId, partialCreditIds, signal),
    enabled: active && accountsChecked && !pending && partialCreditIds.length > 0,
    refetchOnWindowFocus: 'always',
  });
  const partialStatements = active && !pending && !partialCredits.isFetching && !partialCredits.isPaused && partialCredits.isSuccess
    ? reviewPartialStatementPayments(statementCandidates, partialCredits.data, today) : [];
  const spendingWindow = `${formatFullDate(shiftForecastDate(today, -EVERYDAY_SPENDING_DAYS))} through ${formatFullDate(shiftForecastDate(today, -1))}`;
  const missingEveryday = includeEveryday && everydayCents === null;
  // A balance recheck can temporarily remove the selected account from the
  // usable inputs. Keep editor identity tied to its last known currency.
  const draftCurrency = accountId
    ? accountData.data?.cashAccounts.find(({ id }) => id === accountId)?.currency ?? currency
    : currency;
  const paycheckScope = JSON.stringify([scope.timezone, accessRevision, accountId, currency, cashAccountKey]);
  const storedPaychecks = paycheckChanges[paycheckScope];
  const scopedPaychecks = useMemo(() => storedPaychecks?.filter(({ deposit, estimate }) =>
    (deposit && deposit.date > today) || (estimate && estimate.date >= today)) ?? NO_PAYCHECK_CHANGES, [storedPaychecks, today]);
  const enteredScope = useMemo(() => ({ today, end: lastSupportedDay, currency, accountIds: scopedCashIds, activity: scopedActivity }),
    [today, lastSupportedDay, currency, scopedCashIds, scopedActivity]);
  const canEnterPaycheck = active && accountsChecked && !pending && !accountUnavailable && !partialHistory &&
    (cashAccounts.length > 0 ? historyEnabled && history.isSuccess : useEnteredCash);
  const paycheckReview = useMemo(() => reviewForecastPaychecks(inferredPaychecks,
    canEnterPaycheck ? scopedPaychecks : NO_PAYCHECK_CHANGES, enteredScope, lastDay),
  [canEnterPaycheck, enteredScope, inferredPaychecks, lastDay, scopedPaychecks]);
  const paychecks = paycheckReview.events;
  const enteredPaycheckCount = paychecks.filter(({ paycheckSource }) => paycheckSource === 'entered').length;
  const estimatedPaycheckCount = paychecks.length - enteredPaycheckCount;
  const adjustedPaycheckCount = inferredPaychecks.filter(({ id, date }) => date <= lastDay && paycheckReview.omitted.has(id)).length;
  const paycheckAssumption = [
    enteredPaycheckCount ? `Includes ${enteredPaycheckCount} entered ${enteredPaycheckCount === 1 ? 'paycheck' : 'paychecks'}.` : '',
    adjustedPaycheckCount ? `${adjustedPaycheckCount} original paycheck ${adjustedPaycheckCount === 1 ? 'estimate is' : 'estimates are'} left out after review.` : '',
  ].filter(Boolean).join(' ');
  const modeledEverydayCents = includeEveryday ? everydayCents ?? 0 : 0;
  const scenarioIssue = useMemo(() => {
    if (!chosenScenario) return null;
    const projection = projectCashFlow(today, chosenScenario.assumptions);
    return projection ? dailyScenarioSpendingIssue(projection, chosenScenario.assumptions.spendingChangeCents, modeledEverydayCents, lastDay) : null;
  }, [chosenScenario, today, modeledEverydayCents, lastDay]);
  const scenario = scenarioIssue ? undefined : chosenScenario;
  const debtInputsReady = !pending && !paused && !partialBills && !partialHistory && !partialSchedules && accountsChecked;
  const debtComparison = useMemo(() => {
    if (!debtPlan || !debtSelected || !debtInputsReady || !fundingInScope || !history.data) return null;
    const inputs = {
      accounts: accountRows, verifiedFundingIds: verifiedIds, verifiedDebtIds: new Set(usableAccountData?.verifiedDebtIds),
      transactions: history.data.transactions,
      bills: forecastInputs.trackedBillEvents, includedBillEvents: forecastInputs.events, today, end: lastDay,
    };
    return isPortfolioDebtForecast(debtPlan)
      ? forecastPortfolioDebtExtras({ ...inputs, plan: debtPlan })
      : forecastDebtExtras({ ...inputs, plan: debtPlan });
  }, [debtPlan, debtSelected, debtInputsReady, fundingInScope, history.data, accountRows, verifiedIds, usableAccountData, forecastInputs, today, lastDay]);
  const appliedDebt = debtComparison && !('issue' in debtComparison) ? debtComparison : null;
  const missingRegularDebtPayment = appliedDebt && 'missingRegularPayments' in appliedDebt
    ? appliedDebt.missingRegularPayments[0] : undefined;
  const hasDebtEvents = Boolean(appliedDebt?.events.length);
  const comparison = hasDebtEvents ? 'extra payments' : scenario ? 'scenario' : undefined;
  const cushionReviewKey = JSON.stringify([calendarScope, accountId, draftCurrency, range, chosenScenario?.id, debtSelected ? debtPlan?.id : null]);
  const cushionScope = JSON.stringify([calendarScope, accountId, currency, cashAccountKey, range, scenario?.id, debtSelected ? debtPlan?.id : null]);
  const cushion = cushionPreview?.scope === cushionScope ? cushionPreview.value : null;
  const events = useMemo(() => [...forecastInputs.events, ...paychecks], [forecastInputs.events, paychecks]);
  const models = useMemo(() => {
    if (pending || accountUnavailable || (paused && !useEnteredCash) || startingCents === null) return null;
    const inputs = {
      today, horizon, startingCents, everydayCents: modeledEverydayCents, events,
    } satisfies Parameters<typeof projectDailyCash>[0];
    const baseline = projectDailyCash(inputs);
    const adjusted = { ...inputs, events: appliedDebt?.events.length ? [...events, ...appliedDebt.events] : events, scenario: scenario?.assumptions };
    const reviewed = comparison ? projectDailyCash(adjusted) : baseline;
    return { baseline, reviewed, adjusted };
  }, [pending, accountUnavailable, paused, useEnteredCash, today, horizon, startingCents, modeledEverydayCents, events, scenario, appliedDebt, comparison]);
  const cushioned = useMemo(() => cushion && models?.reviewed ? projectDailyCash({ ...models.adjusted, cushion }) : null, [models, cushion]);
  const activeCushion = cushioned ? cushion : null;
  const result = cushioned ?? models?.reviewed;
  const showSpendingHistory = active && Boolean(result) && missingEveryday && !partialHistory;
  const comparisonLabel = activeCushion ? 'cash cushion' : comparison;
  const comparisonResult = activeCushion ? models?.reviewed : comparison ? models?.baseline : null;
  const series = useMemo(() => result?.days.map((day) => ({ date: day.date, valueCents: day.balanceCents })) ?? [], [result]);
  const trackedCount = forecastInputs.events.filter(({ kind }) => kind === 'tracked-bill').length;
  const estimatedCount = forecastInputs.events.filter(({ kind }) => kind === 'estimated-bill').length;
  const hasAmbiguousPayments = forecastInputs.ambiguousPaymentDates.length > 0;
  const hasAmbiguousBills = forecastInputs.ambiguousBillDates.length > 0;
  const hasLateEstimates = forecastInputs.lateEstimatedDates.length > 0;
  const limitations = forecastLimitations({
    unavailable: accountData.isError || paused || partialBills || partialHistory || partialSchedules,
    balanceReview,
    unverifiedAccounts: cashAccounts.length - usable.length,
    unassignedBills: forecastInputs.unmappedBills.filter(({ reason }) => reason === 'unassigned').length,
    excludedBills: forecastInputs.excludedTrackedCount,
    overdue: forecastInputs.overdue.length,
    possiblePayments: hasAmbiguousPayments,
    partialStatementPayments: partialStatements.length > 0,
    possibleOverlaps: hasAmbiguousBills,
    lateEstimates: hasLateEstimates,
    missingSpending: missingEveryday && !showSpendingHistory,
    missingRegularDebtPayment: Boolean(missingRegularDebtPayment),
    incompleteDebt: debtSelected && (!debtInputsReady || !fundingInScope ||
      Boolean(debtComparison && 'issue' in debtComparison) || Boolean(appliedDebt?.withheld.length)),
  });
  if (scopedPaychecks.some(({ id, deposit, estimate }) => {
    const issue = paycheckReview.issues.get(id);
    return issue && issue !== 'posted' && ((deposit && deposit.date <= lastDay) || (estimate && estimate.date <= lastDay));
  })) {
    limitations.push('A paycheck assumption changed. Review Expected paychecks to include it in this forecast.');
  }
  const incomplete = missingEveryday || limitations.length > 0;
  const purchaseScope = active && accountsChecked && !accountUnavailable
    ? JSON.stringify([userId, householdId, scope.timezone, today, accountId, currency, cashAccounts.map(({ id }) => id).sort()])
    : undefined;
  const verifiedForecastDays = purchaseScope && !pending && !incomplete && !scenarioIssue &&
    (!cushion || activeCushion) && schedules.isSuccess && bills.isSuccess && (!historyEnabled || history.isSuccess)
    ? result?.days : undefined;
  const excludedBill = purchaseScope && !pending && !partialSchedules && !partialBills && !partialHistory &&
    result && !scenarioIssue && (!cushion || activeCushion) && cashAccounts.length === usable.length && !balanceReview
    ? forecastInputs.unmappedBills.find(({ reason }) => reason === 'unassigned') ??
      (forecastInputs.excludedTrackedCount ? forecastInputs.unmappedBills[0] : undefined)
    : undefined;
  const beforePayday = verifiedForecastDays ? summarizeBeforePayday(verifiedForecastDays) : null;
  const overdueBill = !pending && !accountUnavailable && !partialSchedules && !partialBills ? forecastInputs.overdue[0] : undefined;
  const cushionAssumption = activeCushion
    ? `Includes the hypothetical ${formatMoney(activeCushion.amountCents, { currency })} cash cushion on ${formatFullDate(activeCushion.date)}.` : '';
  const paydayAssumptions = [
    !accountId && usable.length > 1 ? 'Combined cash across accounts.' : '',
    !includeEveryday ? 'Scheduled cash only. Everyday spending is off.' : '',
    !includeDetected ? 'Estimated bills are off.' : '',
    scenario || hasDebtEvents ? 'Uses the current forecast preview.' : '',
    paycheckAssumption,
    activeCushion && beforePayday && activeCushion.date <= beforePayday.payday.date ? cushionAssumption : '',
  ].filter(Boolean).join(' ');
  const purchaseUnavailable = !active || pending ? 'Checking the current forecast.'
    : accountUnavailable ? 'Choose an available cash account before testing a purchase.'
    : balanceMessage ? balanceMessage
    : scenarioIssue ? 'Review or turn off the forecast scenario to test a purchase.'
    : cushion && !activeCushion ? 'Edit or remove the cash cushion to test a purchase.'
    : !result ? 'Load a current cash forecast to test a purchase.'
    : limitations[0] ?? (showSpendingHistory ? undefined : 'Review the forecast inputs before testing a purchase.');
  const purchaseAssumptions = [
    'Balances are estimated at the end of each day.',
    paycheckAssumption,
    cushionAssumption,
    scenario ? 'Monthly scenario changes are applied on the first day of each future month.' : '',
    !includeEveryday ? 'Scheduled cash only. Everyday spending is turned off.' : '',
    !includeDetected ? 'Estimated bills are turned off.' : '',
  ].filter(Boolean).join(' ');
  const evidenceActions: ForecastEvidenceActions = {
    openBill: ({ billId, date, nominalDate }) => router.navigate({ pathname: '/(tabs)/bills', params: {
      fromOverview: 'forecast-bill', forecastDay: date, forecastBillId: billId, billNominalDate: nominalDate,
    } }),
    openPaycheck: (id) => router.push({ pathname: '/transaction/[id]', params: { id } }),
    openScenario: () => onReviewScenario(chosenScenario?.id ?? null),
    openDebt: onEditDebtPlan,
  };

  return (
    <View className="gap-4">
      <View className="gap-4 lg:flex-row lg:items-start">
      <View className="min-w-0 gap-4 lg:flex-[1.55]">
      <Card className="min-w-0 gap-3 p-4 sm:p-5">
        <View className="flex-row items-center justify-between gap-2">
          <View className="min-w-0 flex-1">
            <Text accessibilityRole="header" aria-level={2} className="text-xl font-semibold tracking-tight text-ink-900 dark:text-ink-50">Cash forecast</Text>
            <Text className={MUTED}>{today.slice(0, 4) === lastDay.slice(0, 4) ? formatShortDate(today) : `${formatShortDate(today)}, ${today.slice(0, 4)}`} – {formatShortDate(lastDay)}, {lastDay.slice(0, 4)}{accountUnavailable ? '' : ` · ${currency}`}</Text>
          </View>
          <IconButton name="refresh-outline" label={refreshing ? 'Refreshing forecast' : 'Refresh forecast'}
            disabled={refreshing} onPress={() => { void refreshInputs(); }} />
        </View>
        <View className="flex-row flex-wrap items-center justify-between gap-2">
          <ForecastScopeChooser accountId={accountId} selected={account} accounts={accountsChecked ? choices : []}
            checking={pending && !accountsChecked} active={active}
            onChange={(next) => {
              setAccountId(next);
              setEditingCash(false);
            }} />
          <SegmentedControl options={[...HORIZONS]} value={range} onChange={setRange} className="min-w-[246px] flex-1 sm:max-w-[305px]" />
        </View>
        {!accountId && currencies.length > 1 ? (
          <View className="flex-row flex-wrap items-center gap-2">
            <Text className={DETAIL}>Currency</Text>
            {currencies.map((code) => (
              <Pressable
                key={code}
                accessibilityRole="button"
                accessibilityState={{ selected: currency === code }}
                aria-pressed={currency === code}
                onPress={() => setChosenCurrency(code)}
                className={`min-h-11 justify-center rounded-xl border px-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500 ${currency === code ? 'border-mint-300 bg-mint-50 dark:border-mint-700 dark:bg-mint-950' : 'border-ink-200 dark:border-ink-700'}`}
              >
                <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">{code}</Text>
              </Pressable>
            ))}
          </View>
        ) : null}
        <ForecastPurchaseCheck scope={purchaseScope} days={verifiedForecastDays} today={today} through={lastDay} currency={currency}
          excludedBill={excludedBill}
          unavailable={purchaseUnavailable} onEnterCash={!pending && !accountUnavailable && balanceReview ? enterCurrentCash : undefined}
          assumptions={purchaseAssumptions} scheduledOnly={!includeEveryday} actions={evidenceActions} budgetPurchase={active ? budgetPurchase : null}
          spendingHistory={showSpendingHistory ? { window: spendingWindow, onUseScheduledCash: () => setIncludeEveryday(false) } : undefined}
          onRevealBudgetPurchase={onRevealBudgetPurchase} />

        {overdueBill ? (
          <Button label={`Review ${overdueBill.bill.name}`} variant="secondary" className="self-start max-w-full"
            accessibilityLabel={`Review past-due bill ${overdueBill.bill.name}, due ${formatFullDate(overdueBill.date)}`}
            onPress={() => router.navigate({ pathname: '/(tabs)/bills', params: {
              fromOverview: 'past-due', forecastDay: overdueBill.date, billPlanId: overdueBill.bill.id, billNominalDate: overdueBill.nominalDate,
            } })} />
        ) : null}
        {!pending && !accountUnavailable && hasLateEstimates ? (
          <Button label="Review overdue estimates" variant="secondary" className="self-start"
            onPress={() => router.navigate({ pathname: '/(tabs)/bills', params: { fromOverview: 'estimate-review' } })} />
        ) : null}
        {partialStatements.map(({ bill, date, nominalDate }) => (
          <Button key={bill.id} label={`Review ${bill.name} for a possible partial payment`} variant="secondary"
            className="self-start max-w-full" onPress={() => evidenceActions.openBill({ billId: bill.id, date, nominalDate })} />
        ))}
        <ForecastShortfallReview key={cushionReviewKey} result={result} beforeCushion={models?.reviewed} cushion={cushion}
            currency={currency} limitations={limitations} scheduledOnly={showSpendingHistory || !includeEveryday}
            actions={evidenceActions} cushionApplied={!!activeCushion}
            onCushion={(value) => {
              if (!models?.reviewed || (value && !projectDailyCash({ ...models.adjusted, cushion: value }))) return false;
              setCushionPreview(value ? { scope: cushionScope, value } : null);
              return true;
            }} />
        {!pending && !accountUnavailable ? <ForecastExcludedBills key={`${accountId ?? 'all'}:${currency}`} bills={forecastInputs.unmappedBills}
          currency={currency} onReview={evidenceActions.openBill} /> : null}
        {beforePayday ? <ForecastBeforePayday key={`${cushionScope}:${beforePayday.payday.date}`} summary={beforePayday}
          currency={currency} assumptions={paydayAssumptions} actions={evidenceActions} /> : null}
        <ForecastPaycheckEntry key={JSON.stringify([scope.timezone, accessRevision, accountId, draftCurrency])}
          changes={scopedPaychecks} inferred={inferredPaychecks} review={paycheckReview}
          scope={enteredScope} scopeId={paycheckScope} through={lastDay} canEdit={canEnterPaycheck} accountName={account?.name}
          scenarioIncome={Boolean(scenario && scenario.assumptions.incomeChangeCents > 0)}
          onChange={(change) => {
            const removing = 'remove' in change;
            if (!removing && !canEnterPaycheck) return false;
            const rest = scopedPaychecks.filter(({ id }) => id !== change.id);
            const next = removing ? rest : [...rest, change];
            if (!removing) {
              const preview = reviewForecastPaychecks(inferredPaychecks, next, enteredScope, lastDay);
              if (preview.issues.has(change.id)) return false;
              if (models && !projectDailyCash({ ...models.adjusted, cushion: activeCushion ?? undefined,
                events: [...forecastInputs.events, ...(appliedDebt?.events ?? []), ...preview.events] })) return false;
            }
            setPaycheckChanges((current) => ({ ...current, [paycheckScope]: next }));
            return true;
          }} />
        {!accountUnavailable ? (
          <View className="gap-2 rounded-xl bg-ink-50 px-3 py-2 dark:bg-ink-800">
            <Pressable accessibilityRole="button" onPress={() => setEditingCash(!editingCash)}
              accessibilityLabel={`${editingCash ? 'Hide cash input' : 'Enter starting cash'}, ${currency}${!pending && startingCents !== null ? `, ${formatMoney(startingCents, { currency })}` : ''}${useEnteredCash ? ', entered for this session' : oldest ? `, recorded ${formatFullDate(oldest)}` : ''}`}
              accessibilityState={{ expanded: editingCash }} aria-expanded={editingCash}
              className="min-h-11 flex-row flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500">
              <View className="min-w-[126px] flex-1">
                <Text className="text-sm font-medium text-ink-900 dark:text-ink-100">Starting cash</Text>
                <Text className={MUTED}>{useEnteredCash ? 'Manual · this session' : pending ? 'Checking balances…' : usable.length
                  ? `${!accountId && usable.length > 1 ? `${usable.length} accounts · oldest ` : 'Recorded '}${oldest ? formatShortDate(oldest) : 'date unknown'}`
                  : 'Enter a recent balance'}</Text>
              </View>
              <View className="max-w-full flex-row items-center gap-2">
                {!pending && startingCents !== null ? <Money cents={startingCents} currency={currency} size="base" className="min-w-0 shrink" /> : null}
                <Ionicons name={editingCash ? 'chevron-up' : 'create-outline'} size={17} color={colors.accent} aria-hidden accessible={false} />
              </View>
            </Pressable>
            {expiredCash ? <Text accessibilityLiveRegion="polite" className={MUTED}>
              The reporting date, time zone, or forecast accounts changed. Enter your current balance to use a manual amount again.
            </Text> : null}
            {editingCash ? (
              <View className="gap-2 pb-1">
                {balanceMessage ? <Text className={DETAIL}>{balanceMessage}</Text> : null}
                <MoneyField ref={startingCashInput} label={account ? `Starting cash for ${account.name} (${currency})` : `Starting cash across your ${currency} accounts`}
                  value={cashDraft} onChange={changeCash} signed autoFocus
                  error={invalidOverride ? 'Enter a valid amount, or clear the field to use the available balance.' : undefined} />
                {cashDraft ? <Button label={account ? 'Use account balance' : 'Use account balances'} variant="secondary" className="self-start"
                  onPress={() => changeCash('')} /> : null}
              </View>
            ) : null}
          </View>
        ) : null}
        {debtPlan ? (
          <View className="gap-2 rounded-xl border border-ink-200 p-3 dark:border-ink-800">
            <FeatureSwitch label={portfolio ? `Include ${portfolio.strategy} extra payments` : 'Include extra debt payments'} value={debtSelected}
              onChange={(enabled) => setPausedDebtPlanId(enabled ? null : debtPlan.id)} />
            {portfolio && debtSelected ? <Text className={MUTED}>
              {portfolio.debts.length} debts · {choices.find(({ id }) => id === debtPlan.fundingAccountId)?.name ?? 'Reviewed funding account'} · {formatMoney(portfolio.monthlyPaymentCents, { currency: portfolio.currency })} monthly payment budget
            </Text> : null}
            {debtSelected && !pending && !fundingInScope ? <Text className={MUTED}>Choose the plan’s funding account or All cash accounts in {debtPlan.currency}.</Text> : null}
            {debtSelected && !pending && fundingInScope && !debtInputsReady ? (
              <Text className={MUTED}>Verify cash balances, posted payments and Bills before adding extra payments.</Text>
            ) : null}
            {debtComparison && 'issue' in debtComparison ? <Text className={DETAIL}>{{
              accounts: 'The debt or funding account is unavailable. Review the plan in Debt payoff.',
              balance: 'The debt balance changed. Review the current balance in Debt payoff.',
              'debt-freshness': 'Each debt needs a recent balance. Update the balances in Accounts and refresh this forecast.',
              'first-date': 'The first reviewed payment date has arrived. Review the remaining debt and next payment date.',
              terms: 'Review the dates and amounts in Debt payoff.',
              funding: 'The funding account needs a recent balance for this comparison.',
            }[debtComparison.issue]}</Text> : null}
            {appliedDebt ? (
              <>
                {missingRegularDebtPayment ? (
                  <View className="gap-1">
                    <Text className={DETAIL}>
                      Cash flow hasn’t verified {formatMoney(missingRegularDebtPayment.missingCents, { currency })} of the regular payment
                      {' by '}{formatFullDate(missingRegularDebtPayment.date)}. Check the linked statement or a tracked bill named for this debt.
                    </Text>
                    <Button label="Review debt payments in Bills" variant="secondary" className="self-start"
                      onPress={() => router.navigate({ pathname: '/(tabs)/bills', params: { fromOverview: 'upcoming' } })} />
                  </View>
                ) : null}
                <Text className={DETAIL}>{appliedDebt.events.length
                  ? `${appliedDebt.events.length} extra ${appliedDebt.events.length === 1 ? 'payment' : 'payments'} · ${formatMoney(-appliedDebt.events.reduce((sum, event) => sum + event.amountCents, 0), { currency })} from cash`
                  : `No extra payments added for these dates. The plan starts ${formatFullDate(debtPlan.firstDate)}.`}</Text>
                {appliedDebt.statementOffsetCents ? <Text className={MUTED}>{portfolio ? 'Bills' : 'Card statements'} already account for {formatMoney(appliedDebt.statementOffsetCents, { currency })} of the modeled extras.</Text> : null}
                {appliedDebt.paymentOffsetCents ? <Text className={MUTED}>Existing payments cover {formatMoney(appliedDebt.paymentOffsetCents, { currency })} above the regular payment.</Text> : null}
                {appliedDebt.withheld.map((item) => (
                  <Text key={item.date} className={MUTED}>{'debtName' in item || item.reason === 'due-over-model' ? 'Preview pauses from ' : ''}{formatShortDate(item.date)} · {'debtName' in item ? `${item.debtName}. ` : ''}{{
                    statement: 'Card statement covers or may already account for this payment',
                    'statement-needs-review': 'Review the card statement’s payment status, due date, and funding account in Bills',
                    'posted-payment': 'A posted or pending paired payment may cover this extra',
                    'overlapping-bill': 'An existing bill may cover this payment',
                    'regular-due': 'Verify that the regular payment appears in Bills from the funding account by the reviewed date.',
                    'payment-evidence': 'Check pending, unpaired, or overlapping payments before reviewing this comparison again.',
                    'due-over-model': 'A recorded or scheduled payment exceeds the payoff schedule for this month. Review the payment and payoff plan.',
                  }[item.reason]}</Text>
                ))}
                <Text className={MUTED}>Track regular payments in Bills. These adjustments affect the cash comparison for this session.</Text>
              </>
            ) : null}
            <View className="flex-row flex-wrap gap-2">
              <Button label="Review debt plan" variant="secondary" onPress={onEditDebtPlan} />
              <Button label="Clear comparison" variant="ghost" onPress={onClearDebtPlan} />
            </View>
          </View>
        ) : null}
        {debtSelected && scenarios.length ? <Text className={MUTED}>Turn off extra payments to compare a monthly scenario.</Text> : null}
        {!debtSelected && !accountId && currency === PLAN_CURRENCY && scenarios.length ? (
          <View className="gap-1.5 rounded-xl border border-ink-200 p-3 dark:border-ink-800">
            <ScenarioChoices label="Forecast scenario" scenarios={scenarios} selection={chosenScenario?.id ?? null} onChange={setScenarioId} emptyLabel="No changes" />
            {scenario ? <Text className={MUTED}>Monthly changes are modeled on the first day of future months. Actual cash may arrive or leave on different days.</Text> : null}
            {scenarioIssue ? <Text className={DETAIL}>{scenarioIssue === 'spending-unavailable'
              ? 'This scenario reduces spending. The comparison needs an everyday spending estimate to reduce.'
              : 'This scenario reduces spending by more than the everyday estimate. Review the scenario or adjust the scheduled bills it changes.'}</Text> : null}
            {scenarioIssue === 'spending-unavailable' && everydayCents !== null && !includeEveryday ? (
              <Button label="Include everyday spending" variant="secondary" className="self-start" onPress={() => setIncludeEveryday(true)} />
            ) : scenarioIssue ? (
              <Button label="Review monthly scenario" variant="ghost" className="self-start" onPress={evidenceActions.openScenario} />
            ) : null}
          </View>
        ) : null}
        {!debtSelected && account && currency === PLAN_CURRENCY && scenarios.length ? (
          <Text className={MUTED}>Saved scenarios are available in All cash accounts.</Text>
        ) : null}
        {pending ? <Skeleton className="h-36" /> : null}
        {!pending && accountUnavailable ? (
          <View className="items-start gap-2 rounded-2xl bg-ink-50 p-4 dark:bg-ink-950">
            <IconBadge name="wallet-outline" size={40} tone="neutral" />
            <PlanHeading title="Selected account unavailable"
              detail="Choose another cash account or switch to All cash accounts." />
          </View>
        ) : null}
        {!pending && !accountUnavailable && !result && (startingCents === null || paused) ? (
          <View className="items-start gap-2 rounded-2xl bg-ink-50 p-4 dark:bg-ink-950">
            <IconBadge name="wallet-outline" size={40} tone="neutral" />
            <PlanHeading title={invalidOverride ? 'Check your starting cash' : paused ? 'Connect to check account balances' : 'Starting cash is needed'}
              detail={paused ? 'You can still enter starting cash to see an estimate with the available inputs.'
                : 'Enter starting cash or update a cash balance in Accounts to see this forecast.'} />
          </View>
        ) : null}
        {!pending && (!paused || useEnteredCash) && !result && startingCents !== null ? (
          <Text className={DETAIL}>Couldn’t project cash from these amounts and scheduled entries. Review starting cash and Bills.</Text>
        ) : null}
        {result ? (
          <>
            <View className="-mx-2">
              <FinancialChart
                key={`${cushionScope}:${activeCushion ? 'cushion' : 'standard'}`}
                series={series}
                valuesHeadingLevel={3}
                chartType="line"
                granularity="daily"
                label="Projected end-of-day balance"
                headlineLabel={`${activeCushion ? 'With cash cushion' : hasDebtEvents ? 'With extra payments' : scenario ? 'Scenario balance' : 'Projected balance'} on ${formatShortDate(lastDay)} · ${currency}${missingEveryday || !includeEveryday ? ' · scheduled only' : ''}`}
                headlineCents={result.endingCents}
                currency={currency}
                forecast includeZero={result.openingOverdraftCents > 0 || result.lowest.balanceCents <= 0}
                height={152}
              />
            </View>
            {comparisonLabel && comparisonResult ? (
              <View className="flex-row flex-wrap gap-3 rounded-xl bg-ink-50 p-3 dark:bg-ink-800">
                <PlanFigure label={`Ending cash without ${comparisonLabel}`} cents={comparisonResult.endingCents} currency={currency} />
                <PlanFigure label={`Difference with ${comparisonLabel}`} cents={result.endingCents - comparisonResult.endingCents} currency={currency} />
                {!activeCushion && scenario && !result.days.some(({ scenarioCents }) => scenarioCents !== 0) ? (
                  <Text className={DETAIL}>No scenario adjustments fall within these dates.</Text>
                ) : null}
                {!activeCushion ? <Text className={DETAIL}>{comparisonResult.firstShortfall
                  ? `Without ${comparisonLabel}, the first possible shortfall is ${formatShortDate(comparisonResult.firstShortfall.date)}.`
                  : incomplete ? 'The comparison also uses the partial forecast.'
                  : `Without ${comparisonLabel}, projected end-of-day cash stays at zero or above.`}</Text> : null}
              </View>
            ) : null}
            {result.openingOverdraftCents === 0 && !account && !useEnteredCash && usable.some(({ cents }) => cents !== null && cents < 0) ? (
              <Text className="rounded-xl bg-red-50 px-3 py-2.5 text-sm text-negative dark:bg-red-950/40 dark:text-red-300">
                An included account has a negative balance. Select it to review its own forecast.
              </Text>
            ) : null}
          </>
        ) : null}
      </Card>
      {result ? <DaySchedule key={cushionScope} days={result.days} currency={currency} actions={evidenceActions}
        firstShortfall={result.firstShortfall} lowest={result.lowest} baselineDays={comparisonResult?.days} comparison={comparisonLabel} /> : null}
      </View>

      <Card className="min-w-0 gap-3 rounded-[22px] p-4 sm:p-5 lg:flex-1">
        <PlanHeading title="Forecast inputs" />
        {!pending && usable.length > 0 && !useEnteredCash ? (
          <View className="gap-1 rounded-xl bg-ink-50 p-3 dark:bg-ink-800">
            <Text className={DETAIL}>{usable.some(({ source }) => source === 'available') ? 'We start with the lower of the recorded and available balances.' : 'Starting cash uses the latest recorded balances.'}</Text>
            {usable.some((account) => account.source === 'available') ? <Text className={MUTED}>Bank available balances may already reflect pending holds.</Text> : null}
            {balanceMessage ? <Text className={DETAIL}>{balanceMessage}</Text>
              : oldest && oldest < today ? <Text className={MUTED}>Enter current cash if your balance has changed since the last observation.</Text> : null}
          </View>
        ) : null}
        {cashAccounts.length > usable.length ? (
          <Text className={DETAIL}>
            {account ? `This account needs a balance from the last ${CASH_BALANCE_MAX_AGE_DAYS} days or a connection update to estimate deposits and spending.`
              : `Some cash accounts need a balance from the last ${CASH_BALANCE_MAX_AGE_DAYS} days or a connection update. Their balances and inferred activity are excluded.`}
          </Text>
        ) : null}
        {accountData.isError || paused || partialBills || partialHistory || partialSchedules ? (
          <ErrorNotice message="Some forecast inputs are unavailable or incomplete. The estimate uses the sources it could verify." onRetry={() => { void refreshInputs(); }} />
        ) : null}
        {!pending && !accountUnavailable ? (
          <View className="gap-1">
            <Text className={DETAIL}>{[
              `${trackedCount} tracked ${trackedCount === 1 ? 'bill' : 'bills'}`,
              `${estimatedPaycheckCount} estimated ${estimatedPaycheckCount === 1 ? 'paycheck' : 'paychecks'}`,
              enteredPaycheckCount ? `${enteredPaycheckCount} entered ${enteredPaycheckCount === 1 ? 'paycheck' : 'paychecks'}` : '',
            ].filter(Boolean).join(' · ')}</Text>
            {paychecks.length === 0 ? <Text className={MUTED}>{adjustedPaycheckCount
              ? 'Reviewed paycheck estimates are omitted from these dates.'
              : inferredPaychecks.length ? 'The next estimated paycheck is outside these dates.'
              : 'A paycheck estimate needs a consistent pattern of posted deposits categorized as pay.'}</Text> : null}
            {forecastInputs.excludedTrackedCount || forecastInputs.overdue.length ? (
              <Text className={MUTED}>{account ? 'Review overdue or excluded payments in Bills.' : 'Bills outside the modeled cash accounts and overdue bills can be reviewed in Bills.'}</Text>
            ) : null}
            {hasAmbiguousBills ? (
              <Text className={MUTED}>Some estimated bills match more than one possible entry. Review the dates in Bills for possible overlaps.</Text>
            ) : null}
            {hasAmbiguousPayments ? (
              <Text className={MUTED}>Some tracked bills have possible posted payments. Confirm their status in Bills to avoid counting a charge twice.</Text>
            ) : null}
            {!partialBills && !partialSchedules && (estimatedCount > 0 || hasLateEstimates || !includeDetected) ? (
              <FeatureSwitch label={includeDetected ? `Include estimated bills (${estimatedCount})` : 'Include estimated bills'} value={includeDetected} onChange={setIncludeDetected} />
            ) : null}
            <FeatureSwitch label={everydayCents === null ? 'Include everyday spending' :
              `Include everyday spending (${formatMoney(everydayCents, { currency })} per day)`} value={includeEveryday} onChange={setIncludeEveryday} />
            {everydayCents !== null ? <Text className={MUTED}>Everyday spending uses recorded activity from {spendingWindow}.</Text> : null}
          </View>
        ) : null}
        <View className="flex-row flex-wrap gap-2">
          {account ? <Button label="Open account" variant="secondary" onPress={() => router.push({ pathname: '/account/[id]', params: { id: account.id } })} />
            : <Button label="Review cash accounts" variant="secondary" onPress={() => router.push('/(tabs)/accounts')} />}
          <Button label="Review bills" variant="ghost" onPress={() => router.push('/(tabs)/bills')} />
        </View>
        {!accountUnavailable ? <Text className={MUTED}>
          {account ? `This forecast uses deposits and bills attributed to this account in ${currency}. Everyday spending averages its posted debits outside scheduled bills and starts tomorrow. Pending activity and transfers are excluded.`
            : 'Cash accounts are pooled by currency. Everyday spending averages posted debits outside scheduled bills and starts tomorrow. Track card or loan payments as cash bills to include them. Pending activity and transfers are excluded.'}
        </Text> : null}
      </Card>
      </View>
    </View>
  );
}

export function DailyCashForecast({ active, today, scenarios, debtPlan, onClearDebtPlan, onEditDebtPlan, onReviewScenario,
  budgetPurchase, onRevealBudgetPurchase }: DebtComparisonProps & BudgetPurchaseProps & {
  active: boolean; today: string; scenarios: readonly SavedCashFlowScenario[];
}) {
  const { userId, profile, householdId } = usePlanProfile(active);
  if (!profile.data || !userId || !householdId) return <Skeleton className="h-44" />;
  const current = profile.data;
  return (
    <Forecast
      key={`${current.id}:${current.household_id}`}
      scope={{
        userId: current.id,
        householdId: current.household_id,
        today,
        currency: reportCurrencyCode(current.currency) ?? PLAN_CURRENCY,
        timezone: current.timezone,
      }}
      scenarios={scenarios}
      active={active}
      budgetPurchase={budgetPurchase}
      onRevealBudgetPurchase={onRevealBudgetPurchase}
      refreshCalendar={() => profile.refetch({ cancelRefetch: false })}
      debtPlan={debtPlan?.userId === current.id && debtPlan.householdId === current.household_id ? debtPlan : null}
      onClearDebtPlan={onClearDebtPlan}
      onEditDebtPlan={onEditDebtPlan}
      onReviewScenario={onReviewScenario}
    />
  );
}
