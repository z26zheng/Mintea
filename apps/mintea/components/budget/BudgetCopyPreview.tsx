import { useState } from 'react';
import { Platform, Text, View } from 'react-native';
import { Switch } from '../Switch';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  applyReviewedBudgetCopy,
  budgetCarryPreview,
  budgetMonthRange,
  budgetPlansQuery,
  fetchReviewedBudgetCarry,
  formatBudgetAmount,
  formatMoney,
  formatMonthLabel,
  parseBudgetAmount,
  queryKeys,
  shiftBudgetMonth,
  type CategoryRow,
  type MinteaClient,
} from '@mintea/core';

import { decimalKeyboardAmount } from '../../lib/formKeyboard';
import { Button, ErrorNotice, Field, Skeleton } from '../ui';
import { useHouseholdCalendarReady, useRequireHouseholdCalendar } from '../../lib/householdCalendar';
import { BudgetDialog } from './BudgetDialog';
import { budgetCopyBasis, sameBudgetCopyBasis, sharedBudgetCopySpending, type BudgetCopyBasis } from './budgetCopyReview';

const reviewQueryOptions = { refetchOnMount: 'always', networkMode: 'always', retry: false } as const;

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

  const previous = useQuery({ ...budgetPlansQuery(client, source, householdId), ...reviewQueryOptions, enabled: calendarReady });
  const destination = useQuery({ ...budgetPlansQuery(client, month, householdId), ...reviewQueryOptions, enabled: calendarReady });
  const existingIds = new Set((destination.data ?? []).map((plan) => plan.category_id));
  const candidates = (previous.data ?? []).flatMap((plan) => {
    const category = categories.get(plan.category_id);
    return category && !existingIds.has(category.id) && !excludedCategoryIds.has(category.id) ? [{ category, plan }] : [];
  });
  const hasCarry = candidates.some(({ category }) => category.rollover_enabled);
  const previousActivity = useQuery({
    ...reviewQueryOptions,
    queryKey: [...queryKeys.budgetSpending(source), 'reviewed-carry', householdId],
    queryFn: () => fetchReviewedBudgetCarry(client, source, householdId),
    enabled: calendarReady && completed && hasCarry,
  });
  const spendByCategory = sharedBudgetCopySpending(completed && !previousActivity.isError ? previousActivity.data : null);

  const reviewQueries = completed && hasCarry ? [previous, destination, previousActivity] : [previous, destination];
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
        enteredCents: parseBudgetAmount(decimalKeyboardAmount(amount, Platform.OS) ?? '') }];
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      unsupported += 1;
      return [];
    }
  });
  const selectedRows = rows.filter(({ category }) => !skipped.has(category.id));
  const invalid = selectedRows.some((row) => row.enteredCents === null);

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
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: budgetPlansQuery(client, source, householdId).queryKey }),
          queryClient.invalidateQueries({ queryKey: budgetPlansQuery(client, month, householdId).queryKey }),
          completed && hasCarry ? queryClient.invalidateQueries({
            queryKey: [...queryKeys.budgetSpending(source), 'reviewed-carry', householdId],
          }) : null,
          queryClient.invalidateQueries({ queryKey: queryKeys.categoryTree }),
          queryClient.invalidateQueries({ queryKey: queryKeys.budgetIrregularTargets(householdId) }),
        ]);
      }
    },
  });

  return (
    <BudgetDialog headingLevel={2}
      title="Review last month’s limits"
      subtitle={`${formatMonthLabel(source)} → ${formatMonthLabel(month)}`}
      busy={save.isPending}
      close={close}
    >
      <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
        Everyone in your household can see these limits. Existing limits and active irregular schedules stay in place.
      </Text>
      {hasCarry ? (
        <Text className="rounded-xl bg-mint-50 px-3 py-2.5 text-sm leading-5 text-mint-900 dark:bg-mint-950/40 dark:text-mint-200">
          {!completed
            ? 'Carry-forward becomes available after the previous month closes. You can copy base limits today.'
            : previousActivity.error || previousActivity.data?.truncated || previousActivity.data?.familyAccountIds?.length === 0
              ? 'Complete posted activity is unavailable. You can copy base limits.'
              : 'Carry uses posted activity in family accounts only. Credits add room and overspending lowers the limit to a minimum of $0. Edits here keep the base limit.'}
        </Text>
      ) : null}
      {waiting ? <Skeleton className="h-28" rounded="2xl" /> : null}
      {loadError ? <ErrorNotice message={loadError.message} onRetry={() => { void Promise.all([previous.refetch(), destination.refetch()]); }} /> : null}
      {unsupported ? (
        <Text className="text-sm text-ink-600 dark:text-ink-300">
          {unsupported} {unsupported === 1 ? 'category exceeds' : 'categories exceed'} the supported carry-forward range. Set those limits directly.
        </Text>
      ) : null}
      {!waiting && !loadError && !rows.length ? (
        <Text className="text-sm text-ink-500 dark:text-ink-400">No new category limits are available to copy.</Text>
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
