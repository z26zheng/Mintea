import { useState } from 'react';
import { Text, View } from 'react-native';
import { Switch } from '../Switch';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  applyBudgetHistoryReset,
  budgetResetRows,
  fetchBudgetPlans,
  fetchReviewedBudgetSuggestionHistory,
  fetchIrregularBudgetTargets,
  fetchProfile,
  formatMoney,
  formatMonthLabel,
  queryKeys,
  shiftBudgetMonth,
  toIsoDateInTimeZone,
  type MinteaClient,
} from '@mintea/core';

import { Button, ErrorNotice, Skeleton } from '../ui';
import { useHouseholdCalendarReady, useRequireHouseholdCalendar } from '../../lib/householdCalendar';
import { BudgetDialog } from './BudgetDialog';

const detail = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const amount = (cents: number | null) => cents === null ? 'No limit' : Number.isSafeInteger(cents) ? formatMoney(cents) : 'Out of range';

export function BudgetHistoryReset({ client, viewerId, householdId, month, close, applied }: {
  client: MinteaClient;
  viewerId: string;
  householdId: string;
  month: string;
  close: () => void;
  applied: (message: string) => void;
}) {
  const requireCalendar = useRequireHouseholdCalendar();
  const calendarReady = useHouseholdCalendarReady();
  const queryClient = useQueryClient();
  const [omitted, setOmitted] = useState<Set<string>>(new Set());
  const [showSkipped, setShowSkipped] = useState(false);
  const reviewKey = ['budget', 'history-reset', viewerId, householdId, month] as const;

  async function readReview() {
    requireCalendar();
    const profile = await fetchProfile(client);
    if (profile.id !== viewerId || profile.household_id !== householdId) throw new Error('Your household changed. Open Budget again.');
    const currentMonth = `${toIsoDateInTimeZone(new Date(), profile.timezone).slice(0, 7)}-01`;
    const historyEnd = shiftBudgetMonth(month < currentMonth ? month : currentMonth, -1);
    requireCalendar();
    const [history, plans, targets] = await Promise.all([
      fetchReviewedBudgetSuggestionHistory(client, historyEnd, householdId),
      fetchBudgetPlans(client, month, householdId),
      fetchIrregularBudgetTargets(client, householdId),
    ]);
    const { accountIds, range, truncated, missingMonths, sourceRevision } = history;
    const rows = budgetResetRows({ ...history, month, plans, targets, complete: !truncated && !missingMonths.length });
    return { accountIds, range, truncated, missingMonths, sourceRevision, rows };
  }

  const review = useQuery({
    queryKey: reviewKey, queryFn: readReview, enabled: calendarReady, gcTime: 0, retry: false, networkMode: 'always',
    refetchOnMount: 'always', refetchOnWindowFocus: false, refetchOnReconnect: false,
  });
  const options = review.data?.rows.flatMap((row) => !row.skip && row.suggestedCents !== null
    ? [{ ...row, plannedCents: row.suggestedCents }] : []) ?? [];
  const skipped = review.data?.rows.filter(({ skip }) => skip) ?? [];
  const historyReady = review.data && !review.data.truncated && !review.data.missingMonths.length;
  const selected = options.filter(({ categoryId }) => !omitted.has(categoryId));
  const save = useMutation({
    networkMode: 'always', retry: false,
    mutationFn: async (reviewed: { snapshot: NonNullable<typeof review.data>; rows: typeof selected }) => {
      const latest = await readReview();
      if (JSON.stringify(latest) !== JSON.stringify(reviewed.snapshot)) {
        queryClient.setQueryData(reviewKey, latest);
        throw new Error('The history or plan changed. Review the updated limits before applying.');
      }
      requireCalendar();
      return applyBudgetHistoryReset(client, { householdId, month, accountIds: latest.accountIds, sourceRevision: latest.sourceRevision, rows: reviewed.rows });
    },
    onSuccess: async (count) => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.budgetPlans(month) });
      applied(`Reset ${count} ${count === 1 ? 'limit' : 'limits'} for ${formatMonthLabel(month)}.`);
      close();
    },
    onError: async (error) => {
      if ('code' in error && (error.code === '40001' || error.code === '40P01')) {
        await queryClient.invalidateQueries({ queryKey: reviewKey });
      }
    },
  });

  return (
    <BudgetDialog title="Reset limits from history" headingLevel={2} subtitle={`${formatMonthLabel(month)} · USD`} close={close} busy={save.isPending}>
      {review.isFetching ? <Skeleton className="h-28" rounded="2xl" />
        : review.isError ? <ErrorNotice message={review.error.message} onRetry={() => { void review.refetch(); }} />
          : review.data ? (
            <>
              <View className="gap-1.5 rounded-2xl bg-ink-50 p-4 dark:bg-ink-800">
                <Text className="text-base font-semibold text-ink-900 dark:text-ink-50">
                  {!review.data.accountIds.length ? 'No Family accounts yet'
                    : !historyReady ? 'More history needed'
                      : options.length ? 'Review your shared limits' : 'No changes suggested'}
                </Text>
                <Text className={detail}>
                  {!review.data.accountIds.length
                    ? 'Only Family accounts inform shared suggestions. You can still set each limit by hand.'
                    : review.data.truncated ? 'This period has too many entries to calculate a reliable average. You can set limits by hand.'
                      : review.data.missingMonths.length
                        ? `Suggestions need three complete months. No posted USD activity on Family accounts in ${review.data.missingMonths.map(formatMonthLabel).join(', ')}.`
                        : `Monthly average of posted USD expenses after credits on Family accounts, ${formatMonthLabel(review.data.range.start)} through ${formatMonthLabel(review.data.range.end)}.`}
                </Text>
              </View>
              {options.map((row) => {
                const include = !omitted.has(row.categoryId);
                return (
                  <View key={row.categoryId} className="flex-row items-center gap-3 border-t border-ink-100 pt-3 dark:border-ink-800">
                    <View className="min-w-0 flex-1 gap-1">
                      <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">{row.name}</Text>
                      <Text className="text-xs text-ink-600 dark:text-ink-300">{row.group} · {row.bucket === 'fixed' ? 'Fixed' : 'Flexible'}</Text>
                      <View className="flex-row flex-wrap items-baseline gap-x-2">
                        <Text className="text-sm tabular-nums text-ink-600 dark:text-ink-300">{amount(row.currentCents)}</Text>
                        <Text className="text-sm font-semibold tabular-nums text-ink-900 dark:text-ink-100">→ {amount(row.plannedCents)}</Text>
                      </View>
                      {row.carriedCents && include ? <Text className="text-xs text-ink-600 dark:text-ink-300">Clears prior carry-forward of {formatMoney(row.carriedCents)}.</Text> : null}
                    </View>
                    <Switch accessibilityLabel={`Apply ${row.name} suggestion of ${formatMoney(row.plannedCents)}, currently ${amount(row.currentCents)}`}
                      value={include} disabled={save.isPending} onValueChange={(next) => setOmitted((prior) => {
                        const updated = new Set(prior);
                        if (next) updated.delete(row.categoryId);
                        else updated.add(row.categoryId);
                        return updated;
                      })} />
                  </View>
                );
              })}
              {historyReady && skipped.length ? <Button label={`${showSkipped ? 'Hide' : 'Show'} ${skipped.length} skipped ${skipped.length === 1 ? 'category' : 'categories'}`}
                onPress={() => setShowSkipped((visible) => !visible)} variant="ghost" className="self-start" /> : null}
              {historyReady && showSkipped ? skipped.map((row) => (
                <View key={row.categoryId} className="gap-1 border-t border-ink-100 pt-2 dark:border-ink-800">
                  <Text className="text-sm font-medium text-ink-900 dark:text-ink-100">{row.name} · {amount(row.currentCents)}</Text>
                  <Text className={detail}>{row.skip}</Text>
                </View>
              )) : null}
              {save.error ? <ErrorNotice message={'code' in save.error && save.error.code === '40P01'
                ? 'A budget input changed while saving. Review the updated limits before applying.' : save.error.message} /> : null}
              {!options.length ? <Button label="Back to budget" variant="secondary" onPress={close} className="self-start" /> : null}
              {options.length ? <Button label={`Apply ${selected.length} ${selected.length === 1 ? 'limit' : 'limits'}`} className="self-start"
                loading={save.isPending} disabled={!selected.length || save.isPending}
                onPress={() => { if (review.data) save.mutate({ snapshot: review.data, rows: selected }); }} /> : null}
            </>
          ) : null}
    </BudgetDialog>
  );
}
