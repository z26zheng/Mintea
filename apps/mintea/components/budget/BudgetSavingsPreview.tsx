import { useEffect, useId, useRef, useState } from 'react';
import { AccessibilityInfo, AppState, Platform, Pressable, Text, View, type TextInput } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useHouseholdCalendarReady } from '../../lib/householdCalendar';
import { useQueries, useQuery } from '@tanstack/react-query';
import {
  fetchReviewedSavingsContributions, fetchSyncedSavingsGoals, fetchVerifiedSavingsTransferTotal, formatMoney, isSavingsSyncUnavailable, isValidIsoDate,
  recordedSavingsForBudget, savingsBudgetAllocation, savingsBudgetMonthOffset, savingsBudgetTotals, savingsGoalForProjection,
  savingsTransferEvidenceKey, syncedSavingsGoalsKey, type MinteaClient, type SavingsGoal, type SyncedSavingsGoal,
} from '@mintea/core';

import { useBudgetDeviceGoals } from '../../lib/usePlanningWorkspace';
import { useTheme } from '../../lib/theme';
import { readPlanMoney } from '../planning/fields';
import { Button, ErrorNotice, Field, Money, Skeleton } from '../ui';
import { BudgetDialog } from './BudgetDialog';
import { budgetMonthLabel } from './BudgetMonthNavigation';

const DETAIL = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const HEADING = 'text-sm font-semibold text-ink-900 dark:text-ink-50';
const FOCUS = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500';

export type BudgetSavingsRoom = { status: 'checking' | 'unavailable' | 'no-limit' } | { status: 'ready'; cents: number };
type GoalOption = { key: string; goal: SavingsGoal; synced?: SyncedSavingsGoal };
type Adjustment = { basis: string; value: string };

export function BudgetSavingsPreview({
  client, scope, month, today, timezone, online, room, refreshBudget, onOpenPlan, onClose,
}: {
  client: MinteaClient;
  scope: { userId: string; householdId: string };
  month: string;
  today: string;
  timezone: string;
  online: boolean;
  room: BudgetSavingsRoom;
  refreshBudget: () => void;
  onOpenPlan: () => void;
  onClose: () => void;
}) {
  const headingId = useId();
  const heading = useRef<Text>(null);
  const requestedFocus = useRef<{ key: string; input: boolean } | null>(null);
  const cashField = useRef<TextInput>(null);
  const refreshRoom = useRef(refreshBudget);
  refreshRoom.current = refreshBudget;
  const { colors } = useTheme();
  const calendarReady = useHouseholdCalendarReady();
  const { userId, householdId } = scope;
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [adjustments, setAdjustments] = useState<ReadonlyMap<string, Adjustment>>(() => new Map());
  const [cash, setCash] = useState('');
  const [goalCheck, setGoalCheck] = useState(() => ({ date: today, after: Date.now() }));
  const monthsAhead = savingsBudgetMonthOffset(month, today);
  const currentMonth = monthsAhead === 0;
  const device = useBudgetDeviceGoals(userId, householdId);
  const synced = useQuery({
    queryKey: syncedSavingsGoalsKey(userId, householdId),
    enabled: calendarReady,
    queryFn: () => fetchSyncedSavingsGoals(client, householdId),
    retry: (attempt, error) => attempt < 1 && !isSavingsSyncUnavailable(error),
    refetchOnMount: 'always', refetchOnWindowFocus: 'always', refetchOnReconnect: 'always',
  });
  const reloadGoals = synced.refetch;
  useEffect(() => {
    if (!calendarReady) return;
    if (!online || goalCheck.date !== today) {
      setGoalCheck({ date: today, after: Date.now() });
      if (online) void reloadGoals({ cancelRefetch: false });
    }
  }, [calendarReady, goalCheck.date, online, reloadGoals, today]);
  useEffect(() => {
    if (!calendarReady) return;
    function recheck() {
      setGoalCheck({ date: today, after: Date.now() });
      void reloadGoals({ cancelRefetch: false });
      refreshRoom.current();
    }
    if (Platform.OS === 'web') {
      window.addEventListener('focus', recheck);
      return () => window.removeEventListener('focus', recheck);
    }
    const subscription = AppState.addEventListener('change', (state) => { if (state === 'active') recheck(); });
    return () => subscription.remove();
  }, [calendarReady, reloadGoals, today]);
  const syncChecking = online && !synced.isPaused && (synced.isFetching || synced.isPending);
  const syncVerified = online && synced.isSuccess && !syncChecking && !synced.isPaused &&
    goalCheck.date === today && synced.dataUpdatedAt >= goalCheck.after;
  const localOptions: GoalOption[] = (device.goals ?? []).filter(({ monthlyCents }) => monthlyCents > 0)
    .map((goal) => ({ key: `device:${goal.id}`, goal }));
  const syncedOptions: GoalOption[] = syncVerified
    ? synced.data.filter(({ monthlyCents }) => monthlyCents > 0).map((goal) => ({ key: `sync:${goal.id}`, goal, synced: goal }))
    : [];
  const options = [...syncedOptions, ...localOptions];
  const optionsByKey = new Map(options.map((option) => [option.key, option]));
  const selectedManual = currentMonth ? syncedOptions.filter((option) => selected.has(option.key) && !option.synced?.funding) : [];
  const progressQueries = useQueries({
    queries: selectedManual.map(({ synced: goal }) => ({
      queryKey: ['goal-contributions', userId, householdId, goal!.id, goal!.revision, 'budget', month, today, timezone],
      queryFn: async ({ signal }) => {
        const entries = await fetchReviewedSavingsContributions(client, scope, goal!, signal);
        const cents = recordedSavingsForBudget(entries, goal!.id, month, today, timezone);
        if (cents === null) throw new Error('Could not verify this month’s contributions.');
        return cents;
      },
      enabled: calendarReady, gcTime: 0, refetchOnWindowFocus: 'always', refetchOnReconnect: 'always',
    })),
  });
  const progressByKey = new Map(selectedManual.map(({ key }, index) => [key, progressQueries[index]!]));
  const selectedLinked = currentMonth ? syncedOptions.filter((option) => selected.has(option.key) && option.synced?.funding?.accountId) : [];
  const transferQueries = useQueries({
    queries: selectedLinked.map(({ synced: goal }) => ({
      queryKey: [...savingsTransferEvidenceKey(userId, householdId, goal!.id), 'budget', goal!.revision, month, today],
      queryFn: ({ signal }) => fetchVerifiedSavingsTransferTotal(client, { householdId, id: goal!.id, revision: goal!.revision }, month, today, signal),
      enabled: calendarReady, gcTime: 0, refetchOnWindowFocus: 'always', refetchOnReconnect: 'always',
    })),
  });
  const transfersByKey = new Map(selectedLinked.map(({ key }, index) => [key, transferQueries[index]!]));

  const rows = options.map((option) => {
    const { key, goal, synced: syncedGoal } = option;
    const funding = syncedGoal?.funding;
    const validObservation = !funding || Boolean(funding.observedOn && isValidIsoDate(funding.observedOn) && funding.observedOn <= today);
    const projected = validObservation ? savingsGoalForProjection(goal, funding) : null;
    const query = progressByKey.get(key);
    const transfer = transfersByKey.get(key);
    const verifiedTransfers = transfer?.isSuccess && !transfer.isFetching && !transfer.isPaused ? transfer.data : null;
    const recorded = query?.isSuccess && !query.isFetching && !query.isPaused ? query.data : null;
    const basis = JSON.stringify([today.slice(0, 7), goal.savedCents, goal.targetCents, goal.monthlyCents,
      syncedGoal?.revision, projected?.savedCents, funding?.accountId, recorded]);
    const savedAdjustment = adjustments.get(key);
    const adjustment = savedAdjustment?.basis === basis ? savedAdjustment : undefined;
    const needsConfirmation = !syncedGoal || Boolean(funding) || (recorded !== null && recorded > goal.savedCents);
    const confirmed = adjustment ? readPlanMoney(adjustment.value) : null;
    const ready = !currentMonth || !syncedGoal || Boolean(funding) || recorded !== null;
    const net = needsConfirmation || adjustment ? confirmed : recorded;
    const allocation = monthsAhead !== null && projected && ready
      ? savingsBudgetAllocation(projected, monthsAhead, currentMonth ? net : null, recorded)
      : null;
    return { ...option, funding, projected, query, recorded, verifiedTransfers, basis, adjustment, needsConfirmation, confirmed, allocation };
  });
  const invalidSelection = [...selected].filter((key) => !optionsByKey.has(key));
  const allocations = rows.flatMap(({ key, allocation }) => selected.has(key) && allocation ? [allocation] : []);
  const budgetRoomCents = room.status === 'ready' ? room.cents : null;
  const availableCash = cash.trim() ? readPlanMoney(cash, true) : null;
  const totals = selected.size > 0 && allocations.length === selected.size
    ? savingsBudgetTotals(allocations, budgetRoomCents, availableCash) : null;

  function toggle(key: string) {
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  // These two controls replace one another. Move focus only on an explicit
  // mode switch, never on a background refresh or individual keystroke.
  function focusAdjustment(key: string, input: boolean, node: View | TextInput | null) {
    const pending = requestedFocus.current;
    if (!node || pending?.key !== key || pending.input !== input) return;
    requestedFocus.current = null;
    if (input || Platform.OS === 'web') node.focus();
    else AccessibilityInfo.sendAccessibilityEvent(node, 'focus');
  }

  function changeAdjustment(key: string, basis: string, value: string | null) {
    setAdjustments((previous) => {
      const next = new Map(previous);
      if (value === null) next.delete(key);
      else next.set(key, { basis, value });
      return next;
    });
  }

  return (
    <BudgetDialog title="Personal savings preview" headingLevel={2} subtitle={budgetMonthLabel(month)} close={onClose}
      focusTarget={heading} focusTargetId={headingId}>
      <Text ref={heading} nativeID={headingId} tabIndex={-1} className={DETAIL}>
        Choose the private goals to include this month. Remaining contributions are capped at each goal’s target.
      </Text>
      {!currentMonth ? (
        <Text className={DETAIL}>Future months assume the full planned contribution in each earlier month, starting next month and stopping at the goal amount.</Text>
      ) : null}
      {syncChecking || device.loading ? <Skeleton className="h-12 rounded-xl" /> : null}
      {!syncChecking && !syncVerified ? (
        <ErrorNotice message="Private synced goals are unavailable." onRetry={() => { void synced.refetch(); }} />
      ) : null}
      {device.error ? <ErrorNotice message="Couldn’t read device goals." onRetry={() => { void device.retry(); }} /> : null}
      {!options.length && !syncChecking && !device.loading ? (
        <View className="items-start gap-2">
          <Text className={DETAIL}>Add a monthly contribution to a private goal to preview it here.</Text>
          <Button label="Open Savings" variant="secondary" onPress={onOpenPlan} />
        </View>
      ) : null}
      {options.length ? <View className="gap-2">
        {rows.map(({ key, goal, synced: syncedGoal, funding, projected, query, recorded, verifiedTransfers, basis, adjustment, needsConfirmation, confirmed, allocation }) => {
          const checked = selected.has(key);
          const label = funding ? 'Account-linked' : syncedGoal ? 'Synced' : 'Device';
          const disabled = !checked && !projected;
          const maximum = Math.min(projected?.savedCents ?? 0, recorded ?? Number.MAX_SAFE_INTEGER);
          const amountError = adjustment?.value.trim() && (confirmed === null || confirmed > maximum)
            ? `Enter an amount from $0 to ${formatMoney(maximum)}.` : undefined;
          return (
            <View key={key} className="gap-2 rounded-xl border border-ink-200 bg-white dark:border-ink-800 dark:bg-ink-900">
              <Pressable accessibilityRole="checkbox" accessibilityState={{ checked, disabled }} aria-checked={checked}
                accessibilityLabel={`${goal.name}, ${label}, ${formatMoney(goal.monthlyCents)} planned per month`} disabled={disabled}
                onPress={() => toggle(key)} className={`min-h-12 flex-row items-center gap-2 rounded-xl px-3 py-2 ${FOCUS}`}>
                <Ionicons name={checked ? 'checkbox' : 'square-outline'} size={19} color={disabled ? colors.textMuted : colors.accent}
                  accessible={false} aria-hidden />
                <View className="min-w-0 flex-1">
                  <Text className={HEADING}>{goal.name}</Text>
                  <Text className={DETAIL}>{label} · {projected ? `${formatMoney(goal.monthlyCents)} per month` : 'Verify the linked balance'}</Text>
                </View>
              </Pressable>
              {checked && projected ? <View className="gap-2 px-3 pb-3">
                {currentMonth && query?.isFetching && !query.isPaused ? <Skeleton className="h-9 rounded-xl" /> : null}
                {currentMonth && query && (query.isError || query.isPaused) ? (
                  <ErrorNotice message="Couldn’t verify this goal’s contributions." onRetry={() => {
                    void Promise.all([synced.refetch(), query.refetch()]);
                  }} />
                ) : null}
                {verifiedTransfers !== null && verifiedTransfers > 0 ? (
                  <Text className={DETAIL}>{formatMoney(verifiedTransfers)} in verified transfers this month. Enter what’s still saved below.</Text>
                ) : null}
                {currentMonth && (needsConfirmation || adjustment) && (!query || recorded !== null) ? (
                  <>
                    <Field ref={(node) => focusAdjustment(key, true, node)}
                      label="Already set aside this month (USD)" accessibilityLabel={`Already set aside for ${goal.name} this month in USD`}
                      value={adjustment?.value ?? ''} onChangeText={(value) => changeAdjustment(key, basis, value)} inputMode="decimal"
                      keyboardType="decimal-pad" maxLength={18} placeholder="0.00" error={amountError}
                      returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => cashField.current?.focus()}
                      description={recorded !== null && recorded > goal.savedCents
                        ? 'Recorded additions exceed the saved amount. Enter what remains after withdrawals or corrections.'
                        : recorded !== null ? `Of the ${formatMoney(recorded)} recorded, how much is still saved? Enter zero if none.`
                          : 'Enter the amount still saved after withdrawals. Enter zero if none.'} />
                    {!needsConfirmation ? <Button label="Use recorded contributions" variant="ghost" className="self-start"
                      onPress={() => { requestedFocus.current = { key, input: false }; changeAdjustment(key, basis, null); }} /> : null}
                  </>
                ) : null}
                {currentMonth && recorded !== null && !needsConfirmation && !adjustment ? (
                  <View className="flex-row flex-wrap items-center justify-between gap-x-2">
                    <Text className={DETAIL}>{formatMoney(recorded)} recorded this month</Text>
                    {recorded > 0 ? (
                      <Button ref={(node) => focusAdjustment(key, false, node)} label="Adjust for withdrawals" variant="ghost"
                        onPress={() => { requestedFocus.current = { key, input: true }; changeAdjustment(key, basis, ''); }} />
                    ) : null}
                  </View>
                ) : null}
                {allocation ? <Text className={DETAIL}>{formatMoney(allocation.plannedCents)} planned
                  {currentMonth ? ` · ${formatMoney(allocation.creditedCents)} counted toward it` : ''} · {formatMoney(allocation.remainingCents)} left to set aside
                </Text> : null}
              </View> : null}
            </View>
          );
        })}
      </View> : null}
      {invalidSelection.length > 0 && !syncChecking && !device.loading ? (
        <View className="items-start gap-2">
          <Text className={DETAIL}>A selected goal changed or is unavailable. Review your selection to continue.</Text>
          <Button label="Remove unavailable selections" variant="secondary" onPress={() =>
            setSelected((previous) => new Set([...previous].filter((key) => optionsByKey.has(key))))} />
        </View>
      ) : null}
      {selected.size > 0 ? (
        <View className="gap-3 rounded-2xl bg-mint-50 p-3 dark:bg-mint-950 sm:p-4">
          {totals ? <>
            <View accessibilityLiveRegion="polite" className="flex-row flex-wrap items-center justify-between gap-2">
              <Text accessibilityRole="header" aria-level={3} className={HEADING}>Remaining to set aside</Text>
              <Money cents={totals.remainingCents} size="lg" />
            </View>
            {currentMonth ? <Text className={DETAIL}>{formatMoney(totals.creditedCents)} toward {formatMoney(totals.plannedCents)} planned</Text> : null}
            {totals.roomAfterCents !== null ? <View className="gap-1">
              <Text className={HEADING}>Your budget room after savings</Text>
              <Money cents={totals.roomAfterCents} size="sm" />
              <Text className={DETAIL}>{formatMoney(budgetRoomCents!)} in spending room before savings</Text>
            </View> : room.status === 'checking' ? <Text className={DETAIL}>Checking budget room…</Text> : room.status === 'unavailable' ? (
              <ErrorNotice message="Budget room needs complete, current budget data." onRetry={refreshBudget} />
            ) : room.status === 'no-limit' ? <Text className={DETAIL}>Set a monthly cap or a flexible category limit to compare savings with spending room.</Text> : null}
            <Field ref={cashField} label="Cash available before remaining savings (optional)" value={cash} onChangeText={setCash}
              keyboardType="numbers-and-punctuation" maxLength={18} placeholder="0.00"
              description="Enter your USD cash after expected bills, spending, and any savings already set aside."
              error={cash.trim() && availableCash === null ? 'Enter a dollar amount with up to two decimals.' : undefined} />
            {totals.cashAfterCents !== null ? <View accessibilityLiveRegion="polite" className="flex-row flex-wrap items-center justify-between gap-2">
              <Text className={HEADING}>Cash after remaining savings</Text>
              <Money cents={totals.cashAfterCents} size="sm" />
            </View> : null}
          </> : <Text accessibilityLiveRegion="polite" className={DETAIL}>{allocations.length === selected.size
            ? 'The combined amounts exceed the supported preview range.'
            : 'Check each selected goal’s balance and contributions to see combined totals.'}</Text>}
        </View>
      ) : null}
      {currentMonth && options.length ? (
        <Text className={DETAIL}>Synced manual goals use dated additions through today. Transfers and linked balances alone don’t show how much you added this month.</Text>
      ) : null}
      {options.length ? <Button label="Manage goals in Savings" variant="ghost" className="self-start" onPress={onOpenPlan} /> : null}
    </BudgetDialog>
  );
}
