import { useReportingDate } from '../../lib/useReportingDate';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useFocusEffect, useIsFocused } from 'expo-router';
import { AppState } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import {
  billPlansQuery,
  fetchActiveAccountsForExport,
  fetchProfile,
  fetchReportPeriod,
  queryKeys,
  recurringBillsQuery,
  type DateRange,
  type MinteaClient,
} from '@mintea/core';

import { reviewAccounts, reviewCurrency, reviewDates, weeklyActivity, weeklyBills } from './reviewData';
import { purchasesAboveEarlierHigh } from './purchaseReview';
import { useAcknowledgeWeeklyReview } from './useAcknowledgeWeeklyReview';

export type WeeklyComparisonStatus = 'unverified' | 'loading' | 'unavailable' | 'partial' | 'ready';

export function useWeeklyReview(client: MinteaClient, userId: string, requestedCurrency: string | null) {
  const focused = useIsFocused();
  const [verified, setVerified] = useState(false);
  const access = useQuery({
    queryKey: [...queryKeys.accounts, 'weekly-review', userId],
    queryFn: async () => {
      const [profile, accounts] = await Promise.all([fetchProfile(client), fetchActiveAccountsForExport(client)]);
      if (profile.id !== userId) throw new Error('Your sign-in changed. Open Weekly review again.');
      return { profile, accounts: reviewAccounts(accounts, userId, profile.household_id) };
    },
    enabled: focused,
    refetchInterval: focused ? 60_000 : false,
    refetchOnWindowFocus: 'always',
    refetchOnReconnect: 'always',
    gcTime: 0,
  });
  const recheck = access.refetch;
  useEffect(() => { if (!focused) setVerified(false); }, [focused]);
  useFocusEffect(useCallback(() => {
    let current = true;
    let generation = 0;
    const verify = () => {
      const requested = ++generation;
      setVerified(false);
      void recheck({ cancelRefetch: false }).then(() => {
        if (current && requested === generation) setVerified(true);
      });
    };
    verify();
    const appState = AppState.addEventListener('change', (state) => {
      if (state === 'active') verify();
      else {
        generation += 1;
        setVerified(false);
      }
    });
    return () => { current = false; appState.remove(); };
  }, [recheck]));

  const profile = access.data?.profile;
  const accounts = access.data?.accounts;
  const householdId = profile?.household_id ?? '';
  const today = useReportingDate(profile?.timezone ?? 'UTC');
  const dates = useMemo(() => reviewDates(today), [today]);
  const accountIds = useMemo(() => new Set(accounts?.map(({ id }) => id)), [accounts]);
  const ids = useMemo(() => [...accountIds].sort().join(','), [accountIds]);
  const accessReady = focused && verified && access.isSuccess && !access.isPaused;
  const tracked = useQuery({ ...billPlansQuery(client, { userId, householdId }), enabled: accessReady, refetchOnMount: 'always' });
  const readablePlans = tracked.isSuccess && !tracked.isPaused ? tracked.data : undefined;
  const currency = reviewCurrency(accounts ?? [], requestedCurrency, profile?.currency ?? 'USD',
    readablePlans ? { plans: readablePlans.plans, userId, householdId } : undefined);
  const enabled = accessReady && Boolean(currency.chosen);
  const hasAccounts = accountIds.size > 0;
  const usesPaymentHistory = enabled && hasAccounts;
  function weekQuery(range: DateRange) {
    return {
      queryKey: ['reports', 'weekly-review', userId, householdId, ids, currency.chosen, range.start, range.end],
      queryFn: ({ signal }: { signal: AbortSignal }) => fetchReportPeriod(client, range, true, {
        householdId, accountIds, currency: currency.chosen ?? undefined, signal,
      }),
      enabled,
      refetchOnWindowFocus: 'always' as const,
      refetchOnMount: 'always' as const,
      gcTime: 0,
    };
  }
  const activity = useQuery(weekQuery(dates.current));
  const prior = weekQuery(dates.previous);
  const previousActivity = useQuery({
    ...prior,
    queryKey: [...prior.queryKey, 'prior'],
    queryFn: async (context: { signal: AbortSignal }) => {
      try {
        return { report: await prior.queryFn(context) };
      } catch (error) {
        // A failed comparison read may signal changed account access. Keep
        // the current week only after the same account scope is confirmed.
        if (context.signal.aborted) throw error;
        const result = await recheck({ cancelRefetch: false });
        if (context.signal.aborted || !result.isSuccess || result.isPaused ||
          result.data.profile.household_id !== householdId ||
          result.data.accounts.map(({ id }) => id).sort().join(',') !== ids) throw error;
        return { report: null };
      }
    },
  });
  const comparison: WeeklyComparisonStatus = previousActivity.isPaused || previousActivity.isError ? 'unverified'
    : previousActivity.isFetching || previousActivity.isPending ? 'loading'
      : !previousActivity.data?.report ? 'unavailable'
        : previousActivity.data.report.truncated ? 'partial' : 'ready';
  const previousReport = comparison === 'ready' ? previousActivity.data?.report ?? null : null;
  const detected = useQuery({ ...recurringBillsQuery(client, { userId, householdId, today }), enabled: usesPaymentHistory });
  const model = useMemo(() => accessReady && accounts && currency.chosen && activity.isSuccess ? weeklyActivity({
    report: activity.data, previousReport, dates, householdId, accounts, currency: currency.chosen,
  }) : null, [accessReady, accounts, currency.chosen, activity.data, activity.isSuccess, dates, householdId, previousReport]);
  const paymentHistory = usesPaymentHistory && detected.isSuccess && !detected.isPaused && !detected.data.truncated ? detected.data : null;
  const purchases = useMemo(() => accessReady && !access.isFetching && accounts && currency.chosen &&
    activity.isSuccess && !activity.isPaused && !activity.isFetching && previousReport && !previousActivity.isFetching &&
    paymentHistory && !detected.isFetching ? purchasesAboveEarlierHigh({
      current: activity.data, previous: previousReport, range: dates.current, accounts,
      historyAccounts: paymentHistory.accounts, history: paymentHistory.payments, userId, householdId, currency: currency.chosen,
    }) : [], [accessReady, access.isFetching, accounts, currency.chosen, activity.data, activity.isSuccess, activity.isPaused,
    activity.isFetching, previousReport, previousActivity.isFetching, paymentHistory, detected.isFetching, dates.current, userId, householdId]);
  // Unlinked schedules need no ledger matching when the household has no readable accounts.
  const bills = useMemo(() => accessReady && accounts && currency.chosen && readablePlans && (paymentHistory || !hasAccounts) ? weeklyBills({
    dates, userId, householdId, accounts, currency: currency.chosen, plans: readablePlans.plans,
    overrides: readablePlans.overrides, statementPayments: readablePlans.statementPayments,
    reviewedPaymentMatches: readablePlans.reviewedPaymentMatches,
    paymentRevisions: paymentHistory?.paymentRevisions,
    detected: paymentHistory?.bills ?? [], ledger: paymentHistory?.payments ?? [],
  }) : null, [accessReady, accounts, currency.chosen, readablePlans, paymentHistory, hasAccounts, dates, userId, householdId]);
  const billsReady = !!readablePlans && !tracked.isFetching && !tracked.isPending && !tracked.isError;
  const currentReady = model?.kind === 'ready' &&
    [model.current.netCents, model.current.inflowCents, model.current.outflowCents].every(Number.isSafeInteger) &&
    !activity.isFetching && !activity.isPending && !activity.isPaused && !activity.isError &&
    comparison !== 'loading' && comparison !== 'unverified';
  const reviewPresented = accessReady && profile?.id === userId && !!householdId && !access.isFetching && !access.isError &&
    billsReady && (currency.chosen
      ? currentReady && !!bills && (!usesPaymentHistory || (!!paymentHistory && !detected.isFetching && !detected.isError))
      : !hasAccounts);
  useAcknowledgeWeeklyReview(client, userId, householdId, dates.current.end, profile?.timezone, reviewPresented);

  function retryBills() {
    return Promise.all([tracked.refetch(), ...(usesPaymentHistory ? [detected.refetch()] : [])]);
  }

  async function refresh() {
    const result = await recheck({ cancelRefetch: false });
    if (!result.isSuccess || result.isPaused) return;
    const next = result.data.accounts.map(({ id }) => id).sort().join(',');
    if (!accessReady || result.data.profile.household_id !== householdId || next !== ids) return;
    await Promise.all([retryBills(), ...(enabled ? [activity.refetch(), previousActivity.refetch()] : [])]);
  }

  return {
    dates, currency, accessReady, purchases,
    purchaseHistoryReady: !usesPaymentHistory || detected.isError || detected.isPaused || (detected.isSuccess && !detected.isFetching),
    accessError: access.isError || access.isPaused,
    checking: access.isFetching,
    refreshing: access.isFetching || activity.isFetching || previousActivity.isFetching || tracked.isFetching || detected.isFetching,
    refresh,
    activity: {
      model, loading: activity.isPending || activity.isFetching,
      error: activity.isError || activity.isPaused || comparison === 'unverified',
      comparison,
      retry: refresh,
      retryComparison: () => previousActivity.refetch(),
    },
    bills: {
      model: bills,
      loading: tracked.isPending || tracked.isFetching || (usesPaymentHistory && (detected.isPending || detected.isFetching)),
      error: tracked.isError || tracked.isPaused || (usesPaymentHistory && (detected.isError || detected.isPaused)),
      partial: usesPaymentHistory && detected.data?.truncated === true,
      retry: retryBills,
    },
  };
}
