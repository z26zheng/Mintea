import { reportingProfileRefresh, useReportingDate } from './useReportingDate';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  addBillMonths,
  adoptManualSubscriptionPrice,
  billPlansQuery,
  calendarReminders,
  buildRecurringWorkspace,
  canCompareBill,
  checkReviewedFinalBillChargeRequest,
  fetchAccounts,
  fetchActiveAccountsForExport,
  fetchBillPlan,
  fetchBillReviewEvidence,
  fetchBillTracking,
  fetchCalendarBillHistory,
  fetchProfile,
  fetchRecurringHistory,
  isActiveBillAccount,
  isCalendarBillCadence,
  isValidIsoDate,
  matchesMovedBillDate,
  movedBillDatesOutsideCalendar,
  profileQuery,
  queryKeys,
  readReviewedFinalBillCharge,
  recurringBillsQuery,
  removeBillPlan,
  reviewMissedPaychecks,
  reviewOverdueBills,
  saveBillOccurrence,
  saveBillPlan,
  saveReviewedFinalBillCharge,
  subscriptionAmountEvidence,
  subscriptionReviewAgenda,
  subscriptionSpendingHistory,
  updateBillPlan,
  updateSubscriptionReview,
  toIsoDateInTimeZone,
  unwrap,
  type AccountRow,
  type BillEvent,
  type BillPlanInput,
  type BillPlanRow,
  type FinalBillReview,
  type MovedBillDate,
  type SubscriptionAmountEvidence,
  type VisibleBill,
  type SubscriptionReviewPatch,
} from '@mintea/core';
import { billHistoryStatus, billWorkspaceNeedsProfile } from '../components/billCalendarView';
import { useAuth } from './auth';
import { verifyBillCalendar } from './billCalendarExport';
import type { BillCreationKind } from './billCreationStore';
import { reviewedBillSource, sameBillEstimate } from './billEstimateReview';
import { withQueryDeadline, withRequestDeadline } from './requestDeadline';
import { subscriptionRateReviewsKey, useSubscriptionRateReviews } from './subscriptionRates';

type BillChange =
  | { change: 'save'; id?: string; editedAt?: string; creationId?: string; input: BillPlanInput; estimate?: VisibleBill;
      finalCharge?: FinalBillReview }
  | { change: 'delete'; plan: Pick<BillPlanRow, 'id' | 'updated_at'> }
  | { change: 'state'; plan: Pick<BillPlanRow, 'id' | 'updated_at'>; state: 'hidden' | 'tracked' }
  | { change: 'amount'; plan: Pick<BillPlanRow, 'id' | 'updated_at'>; amountCents: number }
  | { change: 'subscription'; id: string; revision: string; patch: SubscriptionReviewPatch; evidence?: SubscriptionAmountEvidence }
  | { change: 'restore-moved-date'; reviewed: MovedBillDate }
  | { change: 'occurrence'; event: BillEvent; status: 'expected' | 'paid' | 'skipped'; movedDate: string | null; ignoredPaymentIds?: string[]; fromReview?: boolean };

function billsToReview(
  events: BillEvent[],
  today: string,
  evidence: Awaited<ReturnType<typeof fetchBillReviewEvidence>>,
  accounts: readonly Pick<AccountRow, 'id'>[],
) {
  const readyIds = new Set(evidence.accounts.map(({ id }) => id));
  const visibleIds = new Set(accounts.flatMap(({ id }) => readyIds.has(id) ? [id] : []));
  return {
    bills: reviewOverdueBills(events, today, visibleIds, evidence.historyStart, evidence.nearbyPayments),
    income: reviewMissedPaychecks(evidence.credits, today, visibleIds),
  };
}

export function billInputFromEstimate(bill: VisibleBill, state: 'tracked' | 'dismissed' = 'tracked'): BillPlanInput {
  return {
    name: (bill.name.trim() || 'Recurring payment').slice(0, 120),
    amount_cents: bill.estimatedAmountCents,
    currency: bill.currency,
    cadence: bill.cadence,
    anchor_date: bill.nextDate,
    month_anchor_day: isCalendarBillCadence(bill.cadence) ? bill.monthAnchorDay ?? null : null,
    state,
    account_id: bill.accountId,
    source_payment_id: bill.id,
    evidence_ids: bill.payments.map(({ id }) => id),
  };
}

export type BillSavingsTarget = { scope: string; billId: string; revision: string };

export function useRecurringBills(
  review = false, savings?: BillSavingsTarget, verifyHistoryOnFocus = false, focused = false,
  subscriptions: 'off' | 'rates' | 'history' = 'off',
) {
  const { client, session, isCurrentSession } = useAuth();
  const queryClient = useQueryClient();
  const profile = useQuery({ ...profileQuery(client), ...(focused ? reportingProfileRefresh(true) : {}) });
  const userId = session?.user.id ?? '';
  const householdId = !profile.isPlaceholderData && profile.data?.id === userId ? profile.data.household_id : '';
  const scope = useMemo(() => ({ userId, householdId }), [userId, householdId]);
  const timezone = profile.data?.timezone ?? 'UTC';
  const today = useReportingDate(timezone);
  const enabled = Boolean(userId && householdId);
  const hasScope = !billWorkspaceNeedsProfile(enabled, profile.isError, profile.isPaused);
  const reviewScope = `${userId}.${householdId}`;
  const includeSubscriptionHistory = subscriptions === 'history';
  const readRates = focused && subscriptions !== 'off' && hasScope && isCurrentSession();
  const activeRateScope = useRef<string | null>(null);
  useLayoutEffect(() => {
    activeRateScope.current = readRates ? reviewScope : null;
    return () => { activeRateScope.current = null; };
  }, [readRates, reviewScope]);
  const subscriptionRates = useSubscriptionRateReviews(hasScope ? scope : undefined, readRates, true);
  const historyQuery = recurringBillsQuery(client, { ...scope, today });
  const history = useQuery({ ...historyQuery, enabled: hasScope });
  const reviewKey = ['transactions', 'bill-review', userId, householdId, timezone, today] as const;
  const reviewQuery = useQuery({
    queryKey: reviewKey,
    queryFn: ({ signal }) => fetchBillReviewEvidence(client, { householdId, today, timezone }, signal),
    enabled: hasScope && review,
    staleTime: 60_000,
  });
  const query = billPlansQuery(client, scope);
  const tracking = useQuery({
    ...query, enabled: hasScope,
    queryFn: ({ signal }) => withQueryDeadline(signal, (requestSignal) => fetchBillTracking(client, scope, requestSignal),
      'Could not load your bill schedules.'),
  });
  const historyScope = verifyHistoryOnFocus && focused && hasScope ? `${reviewScope}.${timezone}.${today}` : null;
  const [checkedHistoryScope, setCheckedHistoryScope] = useState<string | null>(null);
  const historyRequest = useRef(0);
  const refetchHistory = history.refetch;
  const refetchTracking = tracking.refetch;
  const refreshHistory = useCallback(async (cancelRefetch: boolean) => {
    const request = ++historyRequest.current;
    const result = await refetchHistory({ cancelRefetch });
    if (historyScope && historyRequest.current === request) setCheckedHistoryScope(historyScope);
    return result;
  }, [historyScope, refetchHistory]);
  // A shortcut can reveal this tab while the previous editor is dismissing.
  // The tab's focus context survives a missed navigation event, and this effect
  // reconnects when the privacy screen reveals the same tab again.
  useEffect(() => {
    if (!historyScope) return;
    void refreshHistory(false);
    void refetchTracking({ cancelRefetch: false });
    return () => { historyRequest.current++; setCheckedHistoryScope(null); };
  }, [historyScope, refreshHistory, refetchTracking]);
  const historyStatus = billHistoryStatus({
    checking: verifyHistoryOnFocus && (!historyScope || checkedHistoryScope !== historyScope || history.isFetching || tracking.isFetching),
    unavailable: history.isError || history.isPaused,
    hasResult: Boolean(history.data), truncated: Boolean(history.data?.truncated),
  });
  const currentHistory = historyStatus === 'ready' || historyStatus === 'partial' ? history.data : undefined;
  const savingsCheck = useQuery({
    queryKey: [...query.queryKey, 'compare-prices', savings?.billId, savings?.revision],
    enabled: hasScope && savings?.scope === reviewScope,
    gcTime: 0,
    refetchOnWindowFocus: 'always',
    refetchOnReconnect: 'always',
    queryFn: async ({ signal }) => {
      if (!savings || savings.scope !== reviewScope) return false;
      const { data: plan, error } = await client.from('recurring_bill_plans').select('*').eq('id', savings.billId)
        .eq('household_id', householdId).eq('user_id', userId).abortSignal(signal).maybeSingle();
      if (error) throw new Error(error.message);
      if (!canCompareBill(plan) || plan.updated_at !== savings.revision) return false;
      if (!plan.account_id) return true;
      const accounts = unwrap(await client.from('accounts').select('id').eq('id', plan.account_id)
        .eq('household_id', householdId).eq('is_hidden', false).is('deleted_at', null).is('merged_into_account_id', null).abortSignal(signal));
      return accounts.length === 1;
    },
  });

  async function verifyReviewEvent(event: BillEvent, signal: AbortSignal) {
    const changed = 'This due date or its payment history changed. Refresh and review the latest schedule.';
    const current = await fetchProfile(client);
    const currentDay = toIsoDateInTimeZone(new Date(), current.timezone);
    if (signal.aborted || current.id !== userId || current.household_id !== householdId || current.timezone !== timezone || currentDay !== today) {
      throw new Error(changed);
    }
    const [latestHistory, latestTracking, latestEvidence] = await Promise.all([
      fetchRecurringHistory(client, { householdId, today }, undefined, signal),
      fetchBillTracking(client, scope, signal),
      fetchBillReviewEvidence(client, { householdId, today, timezone }, signal),
    ]);
    const { events } = buildRecurringWorkspace({
      ...latestTracking, today, accounts: latestHistory.accounts, ledger: latestHistory.payments, detected: latestHistory.bills,
      overdueEstimates: latestHistory.overdueEstimates, paymentRevisions: latestHistory.paymentRevisions,
    });
    const latest = billsToReview(events, today, latestEvidence, latestHistory.accounts).bills.find((item) =>
      item.bill.id === event.bill.id && item.nominalDate === event.nominalDate);
    if (latestHistory.truncated || !latest || latest.date !== event.date ||
        latest.bill.plan?.updated_at !== event.bill.plan?.updated_at || latest.override?.updated_at !== event.override?.updated_at) {
      throw new Error(changed);
    }
  }

  async function verifyWorkspaceScope(changed: string, signal?: AbortSignal) {
    const current = await fetchProfile(client, signal);
    if (signal?.aborted || current.id !== userId || current.household_id !== householdId || current.timezone !== timezone ||
        toIsoDateInTimeZone(new Date(), current.timezone) !== today) throw new Error(changed);
  }

  async function checkCancellationStatus(target: { billId: string; accountId: string | null }, signal: AbortSignal) {
    const unavailable = 'Could not verify the latest cancellation date.';
    if (!hasScope) throw new Error(unavailable);
    return withQueryDeadline(signal, async (requestSignal) => {
      await verifyWorkspaceScope(unavailable, requestSignal);
      const plan = await fetchBillPlan(client, scope, target.billId, requestSignal);
      if (requestSignal.aborted) throw new Error(unavailable);
      if (!plan || plan.id !== target.billId || plan.user_id !== userId || plan.household_id !== householdId ||
          plan.state !== 'tracked' || plan.classification !== 'subscription' || plan.card_account_id ||
          plan.account_id !== target.accountId) return null;
      if (plan.account_id) {
        const accounts = await fetchAccounts(client, requestSignal);
        if (!accounts.some((account) => account.id === plan.account_id && account.household_id === householdId &&
            isActiveBillAccount(account))) return null;
      }
      await verifyWorkspaceScope(unavailable, requestSignal);
      const date = plan.cancellation_effective_date;
      if (date !== null && (!isValidIsoDate(date) || date < '1900-01-01')) throw new Error(unavailable);
      return plan;
    }, unavailable);
  }

  async function visibleFinalCharge(id: string, signal: AbortSignal, unavailable: string) {
    if (signal.aborted) throw new Error(unavailable);
    const plan = await fetchBillPlan(client, scope, id, signal);
    if (signal.aborted || !plan || plan.id !== id || plan.user_id !== userId || plan.household_id !== householdId ||
        plan.state !== 'tracked' || plan.card_account_id) throw new Error(unavailable);
    const cutoff = plan.final_charge_on_or_after;
    if (!cutoff || !isValidIsoDate(cutoff) || cutoff < '1900-01-01') throw new Error(unavailable);
    if (plan.account_id) {
      const accounts = await fetchAccounts(client, signal);
      if (!accounts.some((account) => account.id === plan.account_id && account.household_id === householdId &&
          isActiveBillAccount(account))) throw new Error(unavailable);
    }
    return plan;
  }

  async function checkManualBill(creationId: string, kind: BillCreationKind = 'manual') {
    const changed = 'Could not verify your Bills workspace. Try again.';
    if (!hasScope) throw new Error(changed);
    return withRequestDeadline<BillPlanRow | 'deleted' | null>(async (signal) => {
      await verifyWorkspaceScope(changed, signal);
      if (kind === 'final-charge') {
        // A private account can hide a committed plan from the ordinary row lookup.
        const status = await checkReviewedFinalBillChargeRequest(client, scope, creationId, signal);
        const plan = status === 'saved' ? await visibleFinalCharge(creationId, signal, changed) : null;
        await verifyWorkspaceScope(changed, signal);
        return status === 'deleted' ? 'deleted' : plan;
      }
      const plan = await fetchBillPlan(client, scope, creationId, signal);
      if (signal.aborted) throw new Error(changed);
      await verifyWorkspaceScope(changed, signal);
      return plan;
    }, 'Could not check the latest bill schedule. Try again.');
  }

  async function checkFinalCharge(reviewed: FinalBillReview, signal: AbortSignal) {
    const unavailable = 'Could not check the final charge. Refresh Bills and try again.';
    if (!hasScope) throw new Error(unavailable);
    return withQueryDeadline(signal, async (requestSignal) => {
      await verifyWorkspaceScope(unavailable, requestSignal);
      const id = await readReviewedFinalBillCharge(client, scope, reviewed, requestSignal);
      const plan = id === null ? null : await visibleFinalCharge(id, requestSignal, unavailable);
      if (plan && plan.final_charge_on_or_after !== reviewed.cancellationDate) throw new Error(unavailable);
      await verifyWorkspaceScope(unavailable, requestSignal);
      return plan;
    }, unavailable);
  }

  async function checkPaymentStatus(target: { billId: string; nominalDate: string }) {
    const changed = 'Could not verify the status of this payment.';
    if (!hasScope) throw new Error(changed);
    return withRequestDeadline(async (signal) => {
      await verifyWorkspaceScope(changed);
      if (signal.aborted) throw new Error(changed);
      const { data: latest } = await tracking.refetch({ throwOnError: true });
      if (signal.aborted || !latest) throw new Error(changed);
      const plan = latest.plans.find(({ id, state }) => id === target.billId && state === 'tracked');
      const accounts = plan?.account_id || plan?.card_account_id ? await fetchAccounts(client, signal) : [];
      await verifyWorkspaceScope(changed);
      if (!plan) return null;
      // The calendar keeps some marked dates after a schedule edit. Reuse its
      // occurrence rules while checking only manual marks, without ledger matches.
      const { events } = buildRecurringWorkspace({
        plans: [plan], overrides: latest.overrides.filter(({ bill_id }) => bill_id === plan.id), today,
        accounts: accounts.filter(({ household_id }) => household_id === householdId), detected: [], ledger: [],
      });
      const event = events.find(({ nominalDate }) => nominalDate === target.nominalDate);
      return event ? event.override?.status ?? 'expected' : null;
    }, changed);
  }

  async function currentWorkspace(changed: string) {
    await verifyWorkspaceScope(changed);
    const [latestHistory, latestTracking] = await Promise.all([
      fetchRecurringHistory(client, { householdId, today }),
      fetchBillTracking(client, scope),
    ]);
    if (latestHistory.truncated) throw new Error('Complete payment history is needed to confirm this charge.');
    return buildRecurringWorkspace({
      ...latestTracking, today, accounts: latestHistory.accounts, ledger: latestHistory.payments, detected: latestHistory.bills,
      overdueEstimates: latestHistory.overdueEstimates, paymentRevisions: latestHistory.paymentRevisions,
    });
  }

  async function restoreMovedDate(reviewed: MovedBillDate) {
    const changed = 'This moved due date changed or is no longer available. Refresh Bills and review it again.';
    if (reviewed.plan.user_id !== userId || reviewed.plan.household_id !== householdId) throw new Error(changed);
    await verifyWorkspaceScope(changed);
    const [{ plans, overrides }, accounts] = await Promise.all([fetchBillTracking(client, scope), fetchAccounts(client)]);
    const plan = plans.find(({ id }) => id === reviewed.plan.id);
    if (!plan || (plan.account_id && !accounts.some((account) => account.id === plan.account_id &&
        account.household_id === householdId && isActiveBillAccount(account)))) throw new Error(changed);
    const latest = movedBillDatesOutsideCalendar([{ plan }], overrides, today).find((move) => matchesMovedBillDate(reviewed, move));
    if (!latest) throw new Error(changed);
    await verifyWorkspaceScope(changed);
    const { bill_id, nominal_date, status, ignored_payment_ids, updated_at } = latest.occurrence;
    return saveBillOccurrence(client, { bill_id, nominal_date, status, ignored_payment_ids, moved_date: null },
      updated_at, latest.plan.updated_at);
  }

  async function verifySubscriptionAmount(id: string, revision: string, amountCents: number, reviewed?: SubscriptionAmountEvidence) {
    const changed = 'The charge or subscription changed. Refresh and review the current amount before applying it.';
    if (!reviewed) throw new Error(changed);
    const { tracked, events } = await currentWorkspace(changed);
    const row = subscriptionReviewAgenda(tracked, events, today, true).rows.find(({ bill }) => bill.id === id);
    const candidate = row && !row.overlap && row.bill.plan?.updated_at === revision
      ? subscriptionAmountEvidence(row.bill, amountCents) : undefined;
    if (candidate?.id !== reviewed.id || candidate.date !== reviewed.date || candidate.amountCents !== reviewed.amountCents ||
        candidate.nominalDate !== reviewed.nominalDate || candidate.dueDate !== reviewed.dueDate) throw new Error(changed);
    if (row?.bill.plan?.source_payment_id === null) {
      const occurrence = row.bill.possiblePriceChange;
      if (!occurrence || occurrence.id !== candidate.id) throw new Error(changed);
      return occurrence;
    }
  }

  const update = useMutation({
    mutationKey: query.queryKey,
    scope: { id: `bill-plans.${userId}.${householdId}` },
    mutationFn: async (input: BillChange) => {
      if (!hasScope) throw new Error('Your household could not load. Refresh and try again.');
      switch (input.change) {
        case 'save':
          if (!input.id && (input.input.source_payment_id || input.estimate)) {
            const changed = 'The repeating payments changed. Review the latest estimate before saving.';
            const { estimate } = input;
            if (!estimate || !reviewedBillSource(input.input, estimate)) throw new Error(changed);
            const { suggestions, overdueEstimates } = await currentWorkspace(changed);
            if (!sameBillEstimate(estimate, [...suggestions, ...overdueEstimates].find(({ id }) => id === estimate.id))) throw new Error(changed);
          }
          return saveBillPlan(client, scope, input.input, input.id, input.editedAt);
        case 'delete':
          return removeBillPlan(client, input.plan);
        case 'state':
          return updateBillPlan(client, input.plan, { state: input.state });
        case 'amount':
          return updateBillPlan(client, input.plan, { amount_cents: input.amountCents });
        case 'subscription':
          if (input.patch.cancellation_effective_date) {
            return withRequestDeadline((signal) => updateSubscriptionReview(client, scope, input.id, input.revision, input.patch, signal),
              'Could not confirm the cancellation update.');
          }
          if (input.patch.amount_cents !== undefined) {
            const occurrence = await verifySubscriptionAmount(input.id, input.revision, input.patch.amount_cents, input.evidence);
            if (occurrence) return adoptManualSubscriptionPrice(client, scope, input.id, input.revision, occurrence, today);
          }
          return updateSubscriptionReview(client, scope, input.id, input.revision, input.patch);
        case 'restore-moved-date':
          return restoreMovedDate(input.reviewed);
        case 'occurrence': {
          const plan = input.event.bill.plan;
          if (!plan) return;
          return withRequestDeadline(async (signal) => {
            if (input.fromReview) await verifyReviewEvent(input.event, signal);
            if (signal.aborted) throw new Error('Could not confirm this payment update.');
            await saveBillOccurrence(client, {
              bill_id: plan.id,
              nominal_date: input.event.nominalDate,
              status: input.status,
              moved_date: input.movedDate,
              ignored_payment_ids: input.ignoredPaymentIds ?? input.event.override?.ignored_payment_ids ?? [],
            }, input.event.override?.updated_at ?? null, plan.updated_at, signal);
          }, 'Could not confirm this payment update.');
        }
      }
    },
    onSuccess: async (_data, input) => {
      void queryClient.invalidateQueries({ queryKey: subscriptionRateReviewsKey(scope) });
      if (input.change === 'occurrence') {
        void queryClient.invalidateQueries({ queryKey: queryKeys.notifications });
        await withRequestDeadline(() => queryClient.invalidateQueries({ queryKey: query.queryKey }, { throwOnError: true }),
          'Could not refresh the payment status.');
        return;
      }
      const refresh = Promise.all([
        queryClient.invalidateQueries({ queryKey: query.queryKey }),
        queryClient.invalidateQueries({ queryKey: queryKeys.notifications }),
      ]);
      if (input.change === 'subscription' && input.patch.cancellation_effective_date) void refresh;
      else await refresh;
    },
    onError: (_error, input) => {
      void queryClient.invalidateQueries({ queryKey: subscriptionRateReviewsKey(scope) });
      const refresh = Promise.all([
        queryClient.invalidateQueries({ queryKey: query.queryKey }),
        ...(input.change === 'subscription' && input.evidence || input.change === 'save' && input.estimate ? [
          queryClient.invalidateQueries({ queryKey: historyQuery.queryKey }),
        ] : []),
        ...(input.change === 'occurrence' && input.fromReview ? [
          queryClient.invalidateQueries({ queryKey: historyQuery.queryKey }),
          queryClient.invalidateQueries({ queryKey: reviewKey }),
        ] : []),
      ]);
      // A slow refresh must not hold an uncertain payment or cancellation open.
      if (input.change !== 'occurrence' && !(input.change === 'subscription' && input.patch.cancellation_effective_date)) return refresh;
      void refresh;
    },
  });

  async function change(input: BillChange) {
    if (input.change === 'save' && input.finalCharge && (!input.creationId || input.id || input.estimate)) {
      throw new Error('Review the final charge before starting a new bill save.');
    }
    if (input.change !== 'save' || !input.creationId) return update.mutateAsync(input);
    if (!hasScope) throw new Error('Your household could not load. Refresh and try again.');
    const creationId = input.creationId;
    let saved = false;
    try {
      await withRequestDeadline(async (signal) => {
        const changed = 'Your Bills workspace changed. Refresh and try again.';
        await verifyWorkspaceScope(changed);
        if (signal.aborted) throw new Error(changed);
        if (input.finalCharge) await saveReviewedFinalBillCharge(client, scope, input.finalCharge, input.input, creationId, signal);
        else await saveBillPlan(client, scope, input.input, undefined, undefined, creationId, signal);
      }, 'Could not confirm the bill save. Check the latest schedule before trying again.');
      saved = true;
    } finally {
      // Keep this editor recoverable even if a list refresh stalls.
      void queryClient.invalidateQueries({ queryKey: query.queryKey });
      void queryClient.invalidateQueries({ queryKey: subscriptionRateReviewsKey(scope) });
      if (saved) void queryClient.invalidateQueries({ queryKey: queryKeys.notifications });
    }
  }

  const data = useMemo(() => {
    if (!hasScope || !tracking.data || (!verifyHistoryOnFocus && historyStatus === 'checking')) return undefined;
    const workspace = buildRecurringWorkspace({
      detected: currentHistory?.bills ?? [],
      overdueEstimates: currentHistory?.overdueEstimates,
      ledger: currentHistory?.payments ?? [],
      paymentRevisions: currentHistory?.paymentRevisions,
      accounts: currentHistory?.accounts ?? [],
      ...tracking.data,
      today,
    });
    return {
      ...workspace,
      // A capped history can still show and remove an exact server-confirmed match.
      reviewedPaymentMatches: currentHistory ? workspace.reviewedPaymentMatches : undefined,
      occurrenceMarks: tracking.data.overrides,
      movedDates: currentHistory ? movedBillDatesOutsideCalendar(workspace.tracked, tracking.data.overrides, today) : [],
      today,
      accounts: currentHistory?.accounts ?? [],
      defaultCurrency: profile.data?.currency ?? 'USD',
      truncated: historyStatus !== 'ready',
    };
  }, [currentHistory, hasScope, historyStatus, profile.data?.currency, today, tracking.data, verifyHistoryOnFocus]);

  const reviewData = useMemo(() => review && data && !data.truncated && reviewQuery.data && !reviewQuery.isError && !reviewQuery.isPaused
    ? billsToReview(data.events, today, reviewQuery.data, data.accounts) : undefined,
  [data, review, reviewQuery.data, reviewQuery.isError, reviewQuery.isPaused, today]);

  const trackingReady = tracking.isSuccess && tracking.fetchStatus === 'idle' &&
    queryClient.getQueryState(query.queryKey)?.isInvalidated === false && !profile.isFetching && !update.isPending;
  const ratesReady = readRates && subscriptionRates.isSuccess && subscriptionRates.isFetchedAfterMount && subscriptionRates.fetchStatus === 'idle' &&
    !subscriptionRates.isPlaceholderData && queryClient.getQueryState(subscriptionRateReviewsKey(scope))?.isInvalidated === false;
  const spendingRates = ratesReady && history.isSuccess && history.fetchStatus === 'idle' && !history.isPlaceholderData &&
    queryClient.getQueryState(historyQuery.queryKey)?.isInvalidated === false ? subscriptionRates.data : undefined;
  const subscriptionRateEvidence = useMemo(() => spendingRates && trackingReady && tracking.data && data?.reviewedPaymentMatches &&
    currentHistory && !currentHistory.truncated
    ? { rates: spendingRates, scope, accounts: currentHistory.accounts, ledger: currentHistory.payments,
      plans: tracking.data.plans, reviewedPaymentMatches: data.reviewedPaymentMatches,
      paymentRevisions: currentHistory.paymentRevisions } : undefined,
  [spendingRates, trackingReady, tracking.data, data?.reviewedPaymentMatches, currentHistory, scope]);
  const subscriptionHistory = useMemo(() => includeSubscriptionHistory && focused && hasScope && isCurrentSession() &&
    trackingReady && tracking.data && currentHistory
    ? subscriptionSpendingHistory({ ...tracking.data, reviewedPaymentMatches: data?.reviewedPaymentMatches, scope: { userId, householdId }, today,
      ledger: currentHistory.payments, paymentRevisions: currentHistory.paymentRevisions, accounts: currentHistory.accounts,
      truncated: currentHistory.truncated, rateReviews: spendingRates })
    : undefined, [includeSubscriptionHistory, focused, hasScope, isCurrentSession, trackingReady, tracking.data, data, currentHistory,
      userId, householdId, today, spendingRates]);

  function prepareCalendar(signal: AbortSignal) {
    if (!hasScope) throw new Error('Your household could not load. Refresh and try again.');
    return verifyBillCalendar({
      scope,
      signal,
      readAccess: async () => {
        const [current, accounts] = await Promise.all([fetchProfile(client), fetchActiveAccountsForExport(client)]);
        return {
          userId: current.id,
          householdId: current.household_id,
          timezone: current.timezone,
          today: toIsoDateInTimeZone(new Date(), current.timezone),
          accounts,
        };
      },
      readTracking: () => fetchBillTracking(client, scope, signal),
      readHistory: (calendarToday, accounts) =>
        fetchCalendarBillHistory(client, { householdId, today: calendarToday }, accounts, signal),
      reminders: (calendarToday, accounts, tracking, matched) => {
        const { events } = buildRecurringWorkspace({
          ...tracking, accounts, today: calendarToday, detected: matched.bills, ledger: matched.payments,
          paymentRevisions: matched.paymentRevisions,
        });
        return calendarReminders(events, calendarToday, addBillMonths(calendarToday, 12));
      },
    });
  }

  const error = profile.error ?? tracking.error;
  const offline = profile.isPaused || tracking.isPaused;
  const missingHousehold = Boolean(userId && profile.isSuccess && !householdId);
  return {
    data,
    reviewData,
    reviewError: reviewQuery.error,
    reviewScope,
    hasScope,
    verifiedScope: hasScope ? scope : undefined,
    savingsCheck,
    error,
    isPending: !data && !error && !offline && !missingHousehold,
    isError: error !== null || offline || missingHousehold,
    offline,
    historyStatus,
    historyError: historyStatus === 'unavailable',
    trackingUpdatedAt: tracking.dataUpdatedAt,
    hasSavedBillSchedules: trackingReady && tracking.data
      ? tracking.data.plans.some(({ state }) => state === 'tracked' || state === 'hidden') : undefined,
    subscriptionSavingsReady: historyStatus === 'ready' && trackingReady,
    subscriptionHistory,
    subscriptionRates,
    subscriptionRateEvidence,
    currentSubscriptionRates: ratesReady ? subscriptionRates.data : undefined,
    isRefreshing: profile.isRefetching || history.isRefetching || tracking.isRefetching || reviewQuery.isRefetching ||
      (readRates && subscriptionRates.fetchStatus === 'fetching'),
    refetch: hasScope ? () => Promise.all([
      refreshHistory(true), tracking.refetch(), ...(review ? [reviewQuery.refetch()] : []),
      ...(focused ? [profile.refetch()] : []),
      // TanStack can refetch a disabled observer. A queued press must still belong to the active rate scope.
      ...(readRates && activeRateScope.current === reviewScope && isCurrentSession() ? [subscriptionRates.refetch()] : []),
    ]) : profile.refetch,
    refetchTracking: hasScope ? tracking.refetch : undefined,
    isSaving: update.isPending,
    saveError: update.error,
    change,
    checkManualBill,
    checkPaymentStatus,
    checkCancellationStatus,
    checkFinalCharge,
    resetSave: update.reset,
    prepareCalendar,
  };
}
