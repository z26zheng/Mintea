import { useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { Switch } from '../Switch';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  applyReviewedBudgetCarry,
  applyReviewedBudgetCopy,
  budgetCarryPreview,
  budgetMonthRange,
  budgetPlansQuery,
  fetchBudgetPlans,
  fetchReviewedBudgetCarry,
  formatBudgetAmount,
  formatMoney,
  formatMonthLabel,
  parseBudgetAmount,
  queryKeys,
  shiftBudgetMonth,
  type BudgetCategoryPlanRow,
  type CategoryRow,
  type MinteaClient,
} from '@mintea/core';

import { decimalFormAmount } from '../../lib/formKeyboard';
import { Button, ErrorNotice, Field, Skeleton } from '../ui';
import { useHouseholdCalendarReady, useRequireHouseholdCalendar } from '../../lib/householdCalendar';
import { BudgetDialog } from './BudgetDialog';
import { budgetCopyBasis, sameBudgetCopyBasis, sharedBudgetCopySpending, type BudgetCopyBasis } from './budgetCopyReview';

const reviewQueryOptions = { refetchOnMount: 'always', networkMode: 'always', retry: false } as const;

type CarryAdjustment = {
  key: string;
  category: CategoryRow;
  plan: BudgetCategoryPlanRow;
  current: BudgetCategoryPlanRow;
  preview: ReturnType<typeof budgetCarryPreview>;
};
type CarryReview = { reviewed: CarryAdjustment[]; revision: string };

const carryText = 'text-sm leading-5 text-ink-600 dark:text-ink-300';

function limitCount(count: number) {
  return `${count} ${count === 1 ? 'limit' : 'limits'}`;
}

export function BudgetCopyPreview({
  client, householdId, month, today, categories, excludedCategoryIds, close, applied,
}: {
  client: MinteaClient;
  householdId: string;
  month: string;
  today: string;
  categories: Map<string, CategoryRow>;
  excludedCategoryIds: ReadonlySet<string>;
  close: () => void;
  applied: (message: string) => void;
}) {
  const source = shiftBudgetMonth(month, -1);
  const completed = budgetMonthRange(source).end < today;
  const requireCalendar = useRequireHouseholdCalendar();
  const calendarReady = useHouseholdCalendarReady();
  const queryClient = useQueryClient();
  const [inputs, setInputs] = useState<Record<string, { amount: string; basis: BudgetCopyBasis }>>({});
  const [skipped, setSkipped] = useState<Set<string>>(new Set());
  const [reviewExisting, setReviewExisting] = useState(false);
  const [selectedCarry, setSelectedCarry] = useState<Set<string>>(new Set());
  const [confirmation, setConfirmation] = useState<CarryReview | null>(null);
  const [unconfirmedCarry, setUnconfirmedCarry] = useState<CarryReview | null>(null);
  const [carryNotice, setCarryNotice] = useState<string | null>(null);
  const [restoreReviewFocus, setRestoreReviewFocus] = useState(false);
  const reviewTrigger = useRef<View>(null);
  const carryRequest = useRef(false);

  const previous = useQuery({ ...budgetPlansQuery(client, source, householdId), ...reviewQueryOptions, enabled: calendarReady });
  const destination = useQuery({ ...budgetPlansQuery(client, month, householdId), ...reviewQueryOptions, enabled: calendarReady });
  const destinationPlans = new Map(destination.data?.map((plan) => [plan.category_id, plan]));
  const eligiblePlans = (previous.data ?? []).flatMap((plan) => {
    const category = categories.get(plan.category_id);
    return category && !excludedCategoryIds.has(category.id) ? [{ category, plan }] : [];
  });
  const candidates = eligiblePlans.filter(({ category }) => !destinationPlans.has(category.id));
  const existingCarry = eligiblePlans.flatMap(({ category, plan }) => {
    const current = destinationPlans.get(category.id);
    return current && category.rollover_enabled ? [{ category, plan, current }] : [];
  });
  const hasCarry = candidates.some(({ category }) => category.rollover_enabled);
  const checksSourceActivity = completed && (reviewExisting ? existingCarry.length > 0 : hasCarry);
  const activityKey = [...queryKeys.budgetSpending(source), 'reviewed-carry', householdId];
  const previousActivity = useQuery({
    ...reviewQueryOptions,
    queryKey: activityKey,
    queryFn: () => fetchReviewedBudgetCarry(client, source, householdId),
    enabled: calendarReady && checksSourceActivity,
  });
  const spendByCategory = sharedBudgetCopySpending(completed && !previousActivity.isError ? previousActivity.data : null);
  const sourceRevision = previousActivity.data?.sourceRevision;

  const reviewQueries = checksSourceActivity ? [previous, destination, previousActivity] : [previous, destination];
  const waiting = reviewQueries.some((query) => query.isPending || query.fetchStatus !== 'idle');
  const loadError = previous.error ?? destination.error;
  let unsupported = 0;
  const rows = candidates.flatMap(({ category, plan }) => {
    const wantsCarry = completed && category.rollover_enabled;
    const basis = budgetCopyBasis(plan, wantsCarry ? spendByCategory : null);
    const includeCarry = basis.sharedSpentCents !== null;
    try {
      const preview = budgetCarryPreview(
        { plannedCents: plan.planned_cents, carryForwardCents: plan.carry_forward_cents ?? 0 },
        basis.sharedSpentCents ?? 0,
        includeCarry,
      );
      const draft = inputs[category.id];
      const amount = draft?.amount ?? formatBudgetAmount(preview.suggestedCents);
      const draftBasisChanged = Boolean(draft && !sameBudgetCopyBasis(draft.basis, basis));
      return [{ category, basis, wantsCarry, includeCarry, preview, amount, draftBasisChanged,
        enteredCents: parseBudgetAmount(decimalFormAmount(amount) ?? '') }];
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      unsupported += 1;
      return [];
    }
  });
  const selectedRows = rows.filter(({ category }) => !skipped.has(category.id));
  const invalid = selectedRows.some((row) => row.enteredCents === null);
  let unsupportedCarry = 0;
  const adjustments: CarryAdjustment[] = reviewExisting && sourceRevision && spendByCategory ? existingCarry.flatMap(({ category, plan, current }) => {
    try {
      const preview = budgetCarryPreview(
        { plannedCents: plan.planned_cents, carryForwardCents: plan.carry_forward_cents },
        spendByCategory.get(category.id) ?? 0, true,
        { plannedCents: current.planned_cents, carryForwardCents: current.carry_forward_cents },
      );
      if (preview.suggestedCents === current.planned_cents) return [];
      const key = JSON.stringify([category.id, category.updated_at, plan.id, plan.updated_at,
        current.id, current.updated_at, preview.suggestedCents, sourceRevision]);
      return [{ category, plan, current, preview, key }];
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      unsupportedCarry += 1;
      return [];
    }
  }) : [];
  const selectedAdjustments = adjustments.filter(({ key }) => selectedCarry.has(key));
  const carryReady = calendarReady && completed && !waiting && !loadError && Boolean(spendByCategory && sourceRevision);
  const confirmationCurrent = Boolean(carryReady && confirmation && confirmation.revision === sourceRevision &&
    confirmation.reviewed.length === selectedAdjustments.length &&
    confirmation.reviewed.every(({ key }, index) => key === selectedAdjustments[index]?.key));
  const liveConfirmation = useRef<CarryReview | null>(null);
  liveConfirmation.current = confirmationCurrent ? confirmation : null;
  const liveUnconfirmed = useRef<CarryReview | null>(null);
  liveUnconfirmed.current = unconfirmedCarry;

  async function refreshChangedInputs() {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: budgetPlansQuery(client, source, householdId).queryKey }),
      queryClient.invalidateQueries({ queryKey: budgetPlansQuery(client, month, householdId).queryKey }),
      checksSourceActivity ? queryClient.invalidateQueries({ queryKey: activityKey }) : null,
      queryClient.invalidateQueries({ queryKey: queryKeys.categoryTree }),
      queryClient.invalidateQueries({ queryKey: queryKeys.budgetIrregularTargets(householdId) }),
    ]);
  }

  const save = useMutation({
    networkMode: 'always', retry: false,
    mutationFn: async ({ reviewed, sourceRevision }: { reviewed: typeof selectedRows; sourceRevision: string | null }) => {
      requireCalendar();
      const [latestPlans, latestActivity] = await Promise.all([
        previous.refetch({ throwOnError: true }),
        reviewed.some((row) => row.wantsCarry) ? previousActivity.refetch() : null,
      ]);
      const latestSpending = sharedBudgetCopySpending(latestActivity?.isSuccess ? latestActivity.data : null);
      const plansByCategory = new Map(latestPlans.data?.map((plan) => [plan.category_id, plan]));
      const historyChanged = reviewed.some(({ includeCarry }) => includeCarry) && sourceRevision !== latestActivity?.data?.sourceRevision;
      const planChanged = reviewed.some(({ category, wantsCarry, basis }) => {
        const plan = plansByCategory.get(category.id);
        return !plan || !sameBudgetCopyBasis(basis, budgetCopyBasis(plan, wantsCarry ? latestSpending : null));
      });
      if (historyChanged || planChanged) {
        throw new Error('The source limits or posted activity changed. Review the updated amounts before adding limits.');
      }
      requireCalendar();
      return applyReviewedBudgetCopy(client, {
        householdId,
        month,
        sourceRevision,
        rows: reviewed.map(({ category, basis, enteredCents, includeCarry, preview }) => ({
          categoryId: category.id,
          categoryUpdatedAt: category.updated_at,
          sourceId: basis.planId,
          sourceUpdatedAt: basis.planUpdatedAt,
          plannedCents: enteredCents!,
          carryForwardCents: includeCarry ? enteredCents! - preview.baseCents : 0,
          includeCarry,
        })),
      });
    },
    onSuccess: async (inserted, { reviewed }) => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.budgetPlans(month) });
      if (inserted < reviewed.length) {
        applied(inserted > 0
          ? `Added ${inserted} ${inserted === 1 ? 'limit' : 'limits'}. Existing limits were kept.`
          : 'These categories already have limits for this month.');
      } else {
        applied(`Added ${inserted} ${inserted === 1 ? 'limit' : 'limits'} for ${formatMonthLabel(month)}.`);
      }
      close();
    },
    onError: async (error) => {
      if ('code' in error && (error.code === '40001' || error.code === '40P01')) {
        await refreshChangedInputs();
      }
    },
  });

  async function carryMatches({ reviewed }: CarryReview) {
    requireCalendar();
    const plans = new Map((await fetchBudgetPlans(client, month, householdId)).map((plan) => [plan.id, plan]));
    requireCalendar();
    const destinationMonth = budgetMonthRange(month).start;
    return reviewed.every(({ category, current, preview }) => {
      const plan = plans.get(current.id);
      return plan?.household_id === householdId && plan.month === destinationMonth && plan.category_id === category.id &&
        plan.planned_cents === preview.suggestedCents && plan.carry_forward_cents === preview.carryForwardCents;
    });
  }

  async function confirmCurrentCarry({ reviewed }: CarryReview) {
    await queryClient.invalidateQueries({ queryKey: queryKeys.budgetPlans(month) });
    applied(reviewed.length === 1 ? 'The current limit matches the reviewed carry.'
      : `${reviewed.length} current limits match the reviewed carry.`);
    close();
  }

  const adjustCarry = useMutation({
    networkMode: 'always', retry: false, gcTime: 0,
    meta: { refreshOnError: true },
    mutationFn: ({ reviewed, revision }: CarryReview) => {
      requireCalendar();
      return applyReviewedBudgetCarry(client, {
        householdId, month, sourceRevision: revision,
        rows: reviewed.map(({ category, plan, current, preview }) => ({
          categoryId: category.id, categoryUpdatedAt: category.updated_at,
          sourceId: plan.id, sourceUpdatedAt: plan.updated_at,
          destinationId: current.id, destinationUpdatedAt: current.updated_at, plannedCents: preview.suggestedCents,
        })),
      });
    },
    onSuccess: async (changed) => {
      liveConfirmation.current = null;
      await queryClient.invalidateQueries({ queryKey: queryKeys.budgetPlans(month) });
      applied(changed ? `Applied carry to ${changed} ${changed === 1 ? 'limit' : 'limits'} for ${formatMonthLabel(month)}.`
        : 'These limits already match the reviewed carry.');
      close();
    },
    onError: async (error, submitted) => {
      liveConfirmation.current = null;
      if (error && typeof error === 'object' && 'code' in error && (error.code === '40001' || error.code === '40P01')) {
        // A transport can replay the same request after losing a committed
        // response. The stale revision then tells us nothing about the first
        // write. Report only the current state and never resubmit here.
        const matches = await carryMatches(submitted).catch(() => null);
        if (matches) return confirmCurrentCarry(submitted);
        if (matches === false) {
          setConfirmation(null);
          setSelectedCarry(new Set());
          setCarryNotice('A budget input changed. Review the current limits before applying carry.');
          await refreshChangedInputs();
          return;
        }
      }
      setConfirmation(null);
      setUnconfirmedCarry(submitted);
      // A reader can leave without using Check limits. Refresh other views too.
      void queryClient.invalidateQueries({ queryKey: queryKeys.budgetPlans(month) });
    },
    onSettled: () => { carryRequest.current = false; },
  });

  const checkCarry = useMutation({
    networkMode: 'always', retry: false, gcTime: 0,
    meta: { shareChanges: false },
    mutationFn: carryMatches,
    onSuccess: async (matches, submitted) => {
      liveUnconfirmed.current = null;
      if (matches) return confirmCurrentCarry(submitted);
      setUnconfirmedCarry(null);
      setSelectedCarry(new Set());
      setCarryNotice('The current limits differ from the reviewed carry. Review their latest amounts before applying.');
      await refreshChangedInputs();
    },
    onSettled: () => { carryRequest.current = false; },
  });

  const monthLabel = `${formatMonthLabel(source)} → ${formatMonthLabel(month)}`;
  const reloadPlans = () => { void Promise.all([previous.refetch(), destination.refetch()]); };
  const carryBusy = adjustCarry.isPending || checkCarry.isPending;
  const carryEmptyMessage = !completed ? 'Carry is available after the previous month closes.'
    : !existingCarry.length ? 'No existing limits are eligible for carry. Each category needs carry-forward enabled and a limit in both months.'
      : previousActivity.isSuccess && previousActivity.data?.familyAccountIds?.length === 0
        ? 'No Family accounts are available for carry. Edit limits directly or copy base limits into categories without one.'
        : spendByCategory && sourceRevision && !adjustments.length && !unsupportedCarry
          ? 'No existing limits need a carry adjustment.' : null;

  if (reviewExisting && unconfirmedCarry) return (
    <BudgetDialog headingLevel={2} title="Check carry status" subtitle={monthLabel} busy={carryBusy} close={close}
      footer={<Button label="Check limits" loading={checkCarry.isPending} disabled={carryBusy} onPress={() => {
        if (carryRequest.current || liveUnconfirmed.current !== unconfirmedCarry) return;
        carryRequest.current = true;
        checkCarry.mutate(unconfirmedCarry);
      }} />}>
      <Text className={carryText}>The save wasn’t confirmed. Check {limitCount(unconfirmedCarry.reviewed.length)} against the reviewed amounts.</Text>
      {checkCarry.error ? <ErrorNotice message="Couldn’t load the current limits. Try checking again." /> : null}
    </BudgetDialog>
  );

  if (reviewExisting && confirmation) {
    const count = limitCount(confirmation.reviewed.length);
    const editSelection = () => {
      if (carryRequest.current) return;
      setRestoreReviewFocus(confirmationCurrent);
      setConfirmation(null);
    };
    return (
      <BudgetDialog headingLevel={2} title="Confirm carry" subtitle={monthLabel} busy={carryBusy} close={close}
        footer={!confirmationCurrent ? <Button label="Review limits" variant="secondary" disabled={carryBusy} onPress={editSelection} /> : (
          <Button label={`Apply ${count}`} accessibilityLabel={`Apply carry to ${count}`} loading={adjustCarry.isPending}
            disabled={carryBusy} onPress={() => {
              if (carryRequest.current || liveConfirmation.current !== confirmation) return;
              carryRequest.current = true;
              adjustCarry.mutate(confirmation);
            }} />
        )}>
        {confirmationCurrent ? (
          <>
            <Text className={carryText}>Review {count} in the shared USD budget. The base amounts stay the same.</Text>
            <Button label="Edit selection" variant="ghost" className="self-start" disabled={carryBusy} onPress={editSelection} />
            {confirmation.reviewed.map(({ category, current, preview }) => (
              <View key={category.id} className="gap-1 border-t border-ink-100 pt-3 dark:border-ink-800">
                <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">{category.name}</Text>
                <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">
                  Limit {formatMoney(current.planned_cents)} → {formatMoney(preview.suggestedCents)}
                </Text>
                <Text className={carryText}>
                  Base {formatMoney(preview.baseCents)} · Carry {formatMoney(current.carry_forward_cents, { signDisplay: 'exceptZero' })} → {formatMoney(preview.carryForwardCents, { signDisplay: 'exceptZero' })}
                </Text>
                <Text className={carryText}>
                  {preview.previousRemainingCents < 0 ? `Last month over by ${formatMoney(-preview.previousRemainingCents)}`
                    : `Last month left ${formatMoney(preview.previousRemainingCents)}`}
                </Text>
              </View>
            ))}
          </>
        ) : (
          <Text accessibilityLiveRegion="polite" aria-live="polite" className={carryText}>
            {waiting ? 'Checking the selected limits…' : 'The selection is out of date. Review the current limits before applying carry.'}
          </Text>
        )}
      </BudgetDialog>
    );
  }

  if (reviewExisting) return (
    <BudgetDialog headingLevel={2} title="Select carry" subtitle={monthLabel} busy={carryBusy} close={close}
      focusTarget={restoreReviewFocus ? reviewTrigger : undefined}
      footer={<>
        <Text accessibilityLiveRegion="polite" aria-live="polite" className="absolute h-px w-px overflow-hidden opacity-0">
          {`${selectedAdjustments.length} selected`}
        </Text>
        <Button ref={reviewTrigger} label={`Review ${limitCount(selectedAdjustments.length)}`}
          accessibilityLabel={`Review ${limitCount(selectedAdjustments.length)} selected for carry`}
          disabled={!carryReady || !selectedAdjustments.length || carryBusy} onPress={() => {
            if (carryRequest.current || !carryReady || !sourceRevision || !selectedAdjustments.length) return;
            setCarryNotice(null);
            setConfirmation({ reviewed: selectedAdjustments, revision: sourceRevision });
          }} />
      </>}>
      <Text className={carryText}>
        Carry uses posted Family activity in USD. Shared base limits stay the same.
      </Text>
      {carryNotice ? <ErrorNotice message={carryNotice} /> : null}
      {waiting ? <Skeleton className="h-28" rounded="2xl" /> : null}
      {loadError ? <ErrorNotice message={loadError.message} onRetry={reloadPlans} /> : null}
      {!completed || (!waiting && !loadError) ? (carryEmptyMessage
        ? <Text accessibilityLiveRegion="polite" className={carryText}>{carryEmptyMessage}</Text>
        : !spendByCategory || !sourceRevision
          ? <ErrorNotice message="Complete posted Family activity is unavailable." onRetry={() => { void previousActivity.refetch(); }} />
          : null) : null}
      {!waiting && !loadError && unsupportedCarry ? (
        <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
          {unsupportedCarry} {unsupportedCarry === 1 ? 'category exceeds' : 'categories exceed'} the supported carry range.
        </Text>
      ) : null}
      {!waiting && !loadError ? adjustments.map(({ category, current, preview, key }) => (
        <View key={category.id} className="gap-2 border-t border-ink-100 pt-3 dark:border-ink-800">
          <View className="flex-row items-start gap-3">
            <View className="min-w-0 flex-1 gap-1">
              <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">{category.name}</Text>
              <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">
                Limit {formatMoney(current.planned_cents)} → {formatMoney(preview.suggestedCents)}
              </Text>
              <Text className={carryText}>
                Carry {formatMoney(current.carry_forward_cents, { signDisplay: 'exceptZero' })} → {formatMoney(preview.carryForwardCents, { signDisplay: 'exceptZero' })}
              </Text>
            </View>
            <Switch accessibilityLabel={`Select carry for ${category.name}`} value={selectedCarry.has(key)} disabled={carryBusy}
              onValueChange={(include) => setSelectedCarry((previousSelection) => {
                const next = new Set(previousSelection);
                if (include) next.add(key);
                else next.delete(key);
                return next;
              })} />
          </View>
        </View>
      )) : null}
      <Button label="Back to copying limits" variant="ghost" className="self-start" disabled={carryBusy} onPress={() => {
        setReviewExisting(false);
        setSelectedCarry(new Set());
        setCarryNotice(null);
        setRestoreReviewFocus(false);
      }} />
    </BudgetDialog>
  );

  return (
    <BudgetDialog headingLevel={2}
      title="Review last month’s limits"
      subtitle={monthLabel}
      busy={save.isPending}
      close={close}
    >
      <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
        Everyone in your household can see these limits. Existing limits and active irregular schedules stay in place.
      </Text>
      {hasCarry || (!completed && existingCarry.length > 0) ? (
        <Text className="rounded-xl bg-mint-50 px-3 py-2.5 text-sm leading-5 text-mint-900 dark:bg-mint-950/40 dark:text-mint-200">
          {!completed
            ? 'Carry-forward becomes available after the previous month closes. You can copy base limits today.'
            : previousActivity.error || previousActivity.data?.truncated || previousActivity.data?.familyAccountIds?.length === 0
              ? 'Complete posted activity is unavailable. You can copy base limits.'
              : 'Carry uses posted activity in family accounts only. Credits add room and overspending lowers the limit to a minimum of $0. Edits here keep the base limit.'}
        </Text>
      ) : null}
      {waiting ? <Skeleton className="h-28" rounded="2xl" /> : null}
      {loadError ? <ErrorNotice message={loadError.message} onRetry={reloadPlans} /> : null}
      {completed && existingCarry.length > 0 && !waiting && !loadError ? (
        <Button label="Review carry on existing limits" variant="secondary" className="self-start" disabled={save.isPending}
          onPress={() => setReviewExisting(true)} />
      ) : null}
      {unsupported ? (
        <Text className="text-sm text-ink-600 dark:text-ink-300">
          {unsupported} {unsupported === 1 ? 'category exceeds' : 'categories exceed'} the supported carry-forward range. Set those limits directly.
        </Text>
      ) : null}
      {!waiting && !loadError && !rows.length ? (
        <View className="gap-2">
          <Text className="text-sm text-ink-500 dark:text-ink-400">No new category limits are available to copy.</Text>
          <Text className={carryText}>
            If {formatMonthLabel(month)} has no monthly cap, close this review and choose Set cap. You can use the cap from {formatMonthLabel(source)} if one was saved.
          </Text>
        </View>
      ) : null}
      {!waiting && !loadError ? rows.map(({ category, basis, includeCarry, preview, amount, draftBasisChanged, enteredCents }) => {
        const include = !skipped.has(category.id);
        return (
          <View key={category.id} className="gap-2 border-t border-ink-100 pt-3 dark:border-ink-800">
            <View className="flex-row items-center justify-between gap-3">
              <View className="min-w-0 flex-1">
                <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">{category.name}</Text>
                <Text className="text-xs leading-5 text-ink-500 dark:text-ink-400">
                  Base {formatMoney(preview.baseCents)}
                  {includeCarry
                    ? preview.previousRemainingCents < 0
                      ? ` · Previously over by ${formatMoney(-preview.previousRemainingCents)}`
                      : ` · Previously left ${formatMoney(preview.previousRemainingCents)}`
                    : ''}
                </Text>
              </View>
              <Switch
                accessibilityLabel={`Copy ${category.name} limit`}
                value={include}
                disabled={save.isPending}
                onValueChange={(next) => setSkipped((previousSkipped) => {
                  const updated = new Set(previousSkipped);
                  if (next) updated.delete(category.id);
                  else updated.add(category.id);
                  return updated;
                })}
              />
            </View>
            {include ? (
              <Field
                label="New limit (USD)"
                accessibilityLabel={`New limit for ${category.name}`}
                value={amount}
                keyboardType="decimal-pad"
                editable={!save.isPending}
                onChangeText={(value) => setInputs((previousInputs) => ({ ...previousInputs, [category.id]: { amount: value, basis } }))}
                error={enteredCents === null ? 'Enter an amount with up to two decimal places.' : undefined}
              />
            ) : null}
            {include && draftBasisChanged ? (
              <Text className="text-xs leading-5 text-ink-500 dark:text-ink-400">
                The source changed. Review your entered amount against the updated figures.
              </Text>
            ) : null}
          </View>
        );
      }) : null}
      {save.error ? <ErrorNotice message={'code' in save.error && save.error.code === '40P01'
        ? 'A budget input changed while saving. Review the updated limits before copying.' : save.error.message} /> : null}
      {rows.length && !waiting && !loadError ? (
        <Button
          label={selectedRows.length ? `Add ${selectedRows.length} ${selectedRows.length === 1 ? 'limit' : 'limits'}` : 'Add limits'}
          disabled={!selectedRows.length || invalid}
          loading={save.isPending}
          onPress={() => save.mutate({ reviewed: selectedRows, sourceRevision: previousActivity.data?.sourceRevision ?? null })}
          className="self-start"
        />
      ) : null}
    </BudgetDialog>
  );
}
