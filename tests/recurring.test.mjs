import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createClient } from '@supabase/supabase-js';
import ts from 'typescript';
import * as estimateReview from '../apps/mintea/lib/billEstimateReview.ts';
import * as calendarView from '../apps/mintea/components/billCalendarView.ts';
import * as recurring from '../packages/core/src/domain/recurring.ts';
import { withRequestDeadline } from '../apps/mintea/lib/requestDeadline.ts';
import { reportCurrencyCode } from '../packages/core/src/domain/reports.ts';
import {
  addBillDays,
  addBillMonths,
  billScheduleDates,
  buildRecurringWorkspace,
  collectBillPayments,
  detectOverdueEstimates,
  detectRecurringBills,
  isCalendarBillCadence,
  matchesMovedBillDate,
  movedBillDatesOutsideCalendar,
  recurringOccurrences,
  recurringTotals,
  upcomingBillWindow,
} from '../packages/core/src/domain/recurring.ts';

const REFERENCE = {
  accounts: [
    { id: 'checking', name: 'Joint checking', is_hidden: false, deleted_at: null },
    { id: 'credit', name: 'Credit card', is_hidden: false, deleted_at: null },
    { id: 'hidden', name: 'Hidden account', is_hidden: true, deleted_at: null },
  ],
  merchants: [{ id: 'merchant', name: 'Hearth' }],
  categories: [
    { id: 'tv', name: 'Streaming', icon: '📺', group_id: 'expense' },
    { id: 'card-payment', name: 'Card payment', icon: '🔄', group_id: 'transfer' },
    { id: 'salary', name: 'Salary', icon: '💰', group_id: 'income' },
  ],
  groups: [
    { id: 'expense', type: 'expense' },
    { id: 'transfer', type: 'transfer' },
    { id: 'income', type: 'income' },
  ],
};

function transaction(date, fields = {}) {
  return {
    id: date,
    date,
    account_id: 'checking',
    merchant_id: 'merchant',
    category_id: 'tv',
    description: 'Hearth charge',
    original_description: 'HEARTH',
    amount_cents: -1299,
    currency: 'USD',
    is_hidden: false,
    is_pending: false,
    deleted_at: null,
    parent_id: null,
    has_splits: false,
    transfer_pair_id: null,
    ...fields,
  };
}

function series(dates, fields = {}) {
  return dates.map((date) =>
    transaction(date, { ...fields, id: `${date}-${fields.account_id ?? ''}-${fields.currency ?? ''}-${fields.merchant_id ?? ''}` }),
  );
}

function detect(rows, today) {
  return detectRecurringBills(rows, REFERENCE, today);
}

test('a month-end schedule reaches February and keeps its March anchor', () => {
  const bills = detect(series(['2026-11-30', '2026-12-31', '2027-01-31']), '2027-02-01');
  assert.equal(bills.length, 1);
  const [bill] = bills;
  assert.equal(bill.name, 'Hearth');
  assert.equal(bill.accountName, 'Joint checking');
  assert.equal(bill.categoryName, 'Streaming');
  assert.equal(bill.nextDate, '2027-02-28');
  assert.equal(bill.cadence, 'monthly');
  assert.equal(bill.amountChange, null);
  assert.equal(bill.estimatedAmountCents, 1299);
  assert.deepEqual(
    recurringOccurrences(bills, { start: '2027-01-01', end: '2027-03-31' }, true)
      .map(({ date, paymentId }) => [date, Boolean(paymentId)]),
    [['2027-01-31', true], ['2027-02-28', false], ['2027-03-31', false]],
  );
});

test('a fixed quarterly billing day survives clipped months and the seven-day review boundary', () => {
  const today = '2027-08-24';
  const detected = detect(series(['2026-11-30', '2027-02-28', '2027-05-30']), today);
  assert.equal(detected.length, 1);
  assert.deepEqual(detected.map(({ cadence, monthAnchorDay, nextDate }) => [cadence, monthAnchorDay, nextDate]),
    [['quarterly', 30, '2027-08-30']]);
  const workspace = buildRecurringWorkspace({
    today, accounts: REFERENCE.accounts, detected, plans: [], overrides: [], ledger: [],
  });
  assert.deepEqual(upcomingBillWindow(workspace.events, today, 7).totals, [{ currency: 'USD', amountCents: 1299 }]);
  assert.deepEqual(recurringOccurrences(detected, { start: today, end: '2028-05-31' }).map(({ date }) => date),
    ['2027-08-30', '2027-11-30', '2028-02-29', '2028-05-30']);
});

test('tracking a clipped month-end estimate keeps its detected day when the first due date is corrected', () => {
  const module = new URL('../apps/mintea/lib/recurringBills.ts', import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(module, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } });
  const bridge = {};
  new Function('require', 'exports', outputText)((specifier) =>
    specifier === '@mintea/core' ? { isCalendarBillCadence } : {}, bridge);
  const [estimate] = detect(series(['2026-11-30', '2026-12-31', '2027-01-31']), '2027-02-01');
  const plan = bridge.billInputFromEstimate(estimate);
  assert.equal(plan.anchor_date, '2027-02-28');
  assert.equal(plan.month_anchor_day, 31);
  assert.deepEqual(billScheduleDates({ ...plan, anchor_date: '2027-02-27' }, { start: '2027-02-01', end: '2027-04-30' }), [
    '2027-02-27', '2027-03-31', '2027-04-30',
  ]);
});

test('supports weekly, biweekly and quarterly spacing without duplicates', () => {
  const weekly = detect(
    series(['2026-05-02', '2026-05-09', '2026-05-16', '2026-05-23', '2026-05-30']),
    '2026-06-01',
  );
  const biweekly = detect(
    series(['2026-04-10', '2026-04-24', '2026-05-08', '2026-05-22']),
    '2026-06-01',
  );
  const quarterly = detect(series(['2025-12-18', '2026-03-18', '2026-06-18']), '2026-06-19');
  assert.deepEqual(weekly.map(({ cadence }) => cadence), ['weekly']);
  assert.deepEqual(biweekly.map(({ cadence }) => cadence), ['biweekly']);
  assert.deepEqual(quarterly.map(({ cadence, nextDate }) => [cadence, nextDate]), [['quarterly', '2026-09-18']]);
  assert.deepEqual(
    recurringOccurrences(weekly, { start: '2026-06-01', end: '2026-06-30' }).map(({ date }) => date),
    ['2026-06-06', '2026-06-13', '2026-06-20', '2026-06-27'],
  );
});

test('a one-time bill stays available for correction after its due date leaves the calendar window', () => {
  const date = '2025-09-16';
  const plan = { id: 'bill', name: 'Hearth', account_id: null, currency: 'USD', cadence: 'once',
    amount_cents: 1299, anchor_date: date, state: 'tracked', evidence_ids: [] };
  for (const status of ['paid', 'skipped']) {
    const override = { bill_id: plan.id, nominal_date: date, moved_date: null, ignored_payment_ids: [], status };
    const workspace = buildRecurringWorkspace({ plans: [plan], overrides: [override], ledger: [], accounts: [],
      detected: [], today: '2026-12-21' });
    assert.deepEqual(workspace.events.map(({ date, status }) => [date, status]), [[date, status]]);
    assert.deepEqual(workspace.overdue, []);
    assert.deepEqual(workspace.upcoming, []);
  }
});

test('Manage can review dates omitted by Calendar without offering canceled or rescheduled obligations', () => {
  const today = '2027-01-01';
  const plan = { id: 'phone', name: 'Phone', account_id: null, currency: 'USD', cadence: 'monthly', amount_cents: 3200,
    anchor_date: '2027-01-23', state: 'tracked', evidence_ids: [], user_id: 'reader', household_id: 'home' };
  const cancellation = { ...plan, id: 'ending', classification: 'subscription', cancellation_effective_date: '2027-07-01' };
  const statement = { ...plan, id: 'statement', cadence: 'once', card_account_id: 'credit', account_id: 'checking' };
  const moved = { bill_id: plan.id, nominal_date: plan.anchor_date, moved_date: '2028-07-20',
    ignored_payment_ids: ['ignored'], status: 'expected', updated_at: 'move-revision' };
  const overrides = [moved, { ...moved, nominal_date: '2027-02-23', moved_date: '2027-04-07' },
    { ...moved, nominal_date: '2027-06-15' }, { ...moved, bill_id: cancellation.id },
    { ...moved, bill_id: statement.id }, { ...moved, bill_id: 'unknown' }];
  const workspace = buildRecurringWorkspace({ plans: [plan, cancellation, statement], overrides,
    ledger: [], accounts: REFERENCE.accounts, detected: [], today });
  assert.equal(workspace.events.some(({ bill, nominalDate }) => bill.id === plan.id && nominalDate === moved.nominal_date), false);
  assert.deepEqual(movedBillDatesOutsideCalendar(workspace.tracked, overrides, today), [{ plan, occurrence: moved }]);
  const earlier = { ...moved, status: 'skipped', moved_date: '2025-08-20' };
  assert.deepEqual(movedBillDatesOutsideCalendar(workspace.tracked, [earlier], today), [{ plan, occurrence: earlier }]);
  assert.deepEqual(movedBillDatesOutsideCalendar([{ plan: cancellation }], [{ ...moved, bill_id: cancellation.id,
    nominal_date: '2027-07-23', moved_date: earlier.moved_date }], today), []);
});

test('a reviewed estimate keeps the account and all dated charges even if the oldest payment ID stays the same', () => {
  const [recording] = detect(series(['2026-10-31', '2026-11-30', '2026-12-31']), '2027-01-01');
  const reviewed = { ...recording, plan: null };
  assert.ok(estimateReview.sameBillEstimate(reviewed, structuredClone(reviewed)));
  assert.equal(estimateReview.sameBillEstimate(reviewed, undefined), false);
  for (const patch of [
    { plan: { id: 'claimed' } }, { id: 'other' }, { payeeKey: 'other' }, { name: 'Other store' },
    { currency: 'CAD' }, { accountId: 'other' }, { accountName: 'Renamed' }, { cadence: 'quarterly' },
    { monthAnchorDay: 30 }, { nextDate: '2027-01-30' }, { estimatedAmountCents: 1200 },
    { payments: reviewed.payments.slice(1) },
    ...[{ id: 'correction' }, { date: '2026-11-29' }, { amountCents: 1298 }].map((change) =>
      ({ payments: reviewed.payments.map((payment, index) => index === 1 ? { ...payment, ...change } : payment) })),
  ]) assert.equal(estimateReview.sameBillEstimate(reviewed, { ...reviewed, ...patch }), false, JSON.stringify(patch));
});

test('tracking a subscription checks current scope and payments before every save and never writes a changed source', async (context) => {
  const today = '2027-01-01';
  const profile = { id: 'reader', household_id: 'family', timezone: 'America/Los_Angeles' };
  const detected = detect(series(['2026-10-31', '2026-11-30', '2026-12-31']), today);
  const initial = { accounts: REFERENCE.accounts, bills: detected, payments: [], truncated: false };
  let displayedHistory = initial;
  let profileRead = { isSuccess: true, data: profile };
  let historyFailed = false;
  let currentProfile = profile;
  let currentHistory = initial;
  let currentDay = today;
  let plans = [];
  let overrides = [];
  let reviewedPaymentMatches;
  let currentRateSession = true;
  let rateQuery = { isSuccess: false };
  let rateInvalidated = false;
  const activeRateScope = { current: null };
  const rateRefreshes = [];
  let afterTrackingRead;
  let afterPlanRead;
  let manualDeadline;
  let waitForProfile;
  let waitForPlan;
  let waitForSave;
  let planSignal;
  let saveSignal;
  const creationReads = [];
  const creationWrites = [];
  const saved = [];
  const restored = [];
  const refreshed = [];
  const calendarReads = [];
  const source = new URL('../apps/mintea/lib/recurringBills.ts', import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(source, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } });
  const hooks = {};
  const dependencies = {
    react: { useCallback: (fn) => fn, useEffect() {}, useLayoutEffect: (fn) => fn(),
      useRef: (current) => current === null ? activeRateScope : { current },
      useMemo: (fn) => fn(), useState: () => [null, () => {}] },
    '@tanstack/react-query': {
      useQueryClient: () => ({ getQueryState: (key) => ({ isInvalidated: key[1] === 'subscription-rate-reviews' && rateInvalidated }),
        invalidateQueries: ({ queryKey }) => refreshed.push(queryKey[0]) }),
      useQuery: (query) => {
        const refetch = async () => ({ data: query.initial });
        if (query.queryKey[0] === 'profile') return { ...profileRead, error: null, refetch };
        if (query.enabled !== false) calendarReads.push(query.queryKey);
        if (historyFailed && query.queryKey[0] === 'history') return { isError: true, data: query.initial };
        return { isSuccess: true, error: null, fetchStatus: 'idle', data: query.initial, refetch };
      },
      useMutation: ({ mutationFn, onError }) => ({ mutateAsync: async (input) => {
        try { return await mutationFn(input); } catch (error) { await onError(error, input); throw error; }
      } }),
    },
    '@mintea/core': {
      profileQuery: () => ({ queryKey: ['profile'] }), queryKeys: { notifications: ['notifications'] },
      recurringBillsQuery: (_, scope) => ({ initial: displayedHistory, queryKey: ['history', scope.today] }),
      billPlansQuery: () => ({ initial: { plans, overrides, reviewedPaymentMatches }, queryKey: ['tracking'] }),
      isCalendarBillCadence, buildRecurringWorkspace, matchesMovedBillDate, movedBillDatesOutsideCalendar,
      subscriptionSpendingHistory: recurring.subscriptionSpendingHistory,
      isActiveBillAccount: recurring.isActiveBillAccount,
      fetchProfile: async () => { await waitForProfile; return currentProfile; }, toIsoDateInTimeZone: () => currentDay,
      fetchRecurringHistory: async () => currentHistory,
      fetchAccounts: async () => currentHistory.accounts.map((account) => ({ ...account, household_id: profile.household_id })),
      fetchBillTracking: async () => { afterTrackingRead?.(); return { plans, overrides }; },
      fetchBillPlan: async (_client, scope, id, signal) => {
        planSignal = signal;
        creationReads.push({ scope, id });
        await waitForPlan;
        afterPlanRead?.();
        return plans.find((plan) => plan.id === id) ?? null;
      },
      saveBillPlan: async (_client, scope, input, id, editedAt, creationId, signal) => {
        if (!creationId) return saved.push([scope, input]);
        saveSignal = signal;
        creationWrites.push({ scope, input, id, editedAt, creationId });
        await waitForSave;
      },
      saveBillOccurrence: (_client, ...input) => restored.push(input),
    },
    './useReportingDate': { useReportingDate: (timezone) => timezone === 'UTC' ? '2027-01-02' : today,
      reportingProfileRefresh: () => ({}) },
    './auth': { useAuth: () => ({ session: { user: { id: 'reader' } }, client: {}, isCurrentSession: () => currentRateSession }) },
    './requestDeadline': { withRequestDeadline: (run, message, ms) => withRequestDeadline(run, message, manualDeadline ?? ms) },
    '../components/billCalendarView': calendarView, './billCalendarExport': {}, './billEstimateReview': estimateReview,
    './subscriptionRates': { useSubscriptionRateReviews: (scope, enabled) => ({ ...rateQuery, refetch: async () => {
      rateRefreshes.push({ scope, enabled });
      return rateQuery;
    } }),
      subscriptionRateReviewsKey: ({ userId, householdId }) => ['transactions', 'subscription-rate-reviews', userId, householdId] },
  };
  new Function('require', 'exports', outputText)((key) => {
    assert.ok(Object.hasOwn(dependencies, key), key);
    return dependencies[key];
  }, hooks);
  for (const pending of [
    { isPending: true }, { isPending: true, isPaused: true }, { isSuccess: true, data: { ...profile, id: 'other' } },
  ]) {
    profileRead = pending;
    const unverified = hooks.useRecurringBills(true);
    assert.equal(unverified.data, undefined);
    await assert.rejects(unverified.change({ change: 'save', input: {} }), /household could not load/);
  }
  assert.deepEqual(calendarReads, []);
  refreshed.length = 0;
  profileRead = { isSuccess: true, data: profile };
  const { change, data } = hooks.useRecurringBills();
  assert.equal(data.today, today);
  assert.deepEqual(calendarReads[0], ['history', today]);
  const estimate = data.suggestions[0];
  historyFailed = true;
  const interrupted = hooks.useRecurringBills();
  assert.equal(interrupted.historyStatus, 'unavailable');
  assert.equal(interrupted.data.truncated, true);
  assert.deepEqual(interrupted.data.suggestions, []);
  assert.deepEqual(interrupted.data.totals, []);
  historyFailed = false;
  await context.test('a partial ledger refresh keeps missing older matches and hides an observed stale payment from Manage', () => {
    const account = { ...REFERENCE.accounts[0], household_id: 'family', owner_user_id: 'reader', visibility: 'private' };
    const old = { bill_id: 'older', nominal_date: '2025-11-30', payment_id: 'old-debit', payment_date: '2025-11-30',
      amount_cents: 1299, plan_revision: 'schedule', occurrence_revision: null, payment_revision: '2025-11-30T12:00:00.000001Z' };
    plans = [{ id: old.bill_id, name: 'Hearth', account_id: account.id, user_id: 'reader', household_id: 'family',
      updated_at: old.plan_revision, state: 'tracked', currency: 'USD', classification: 'bill', cadence: 'monthly',
      anchor_date: old.nominal_date, amount_cents: old.amount_cents, source_payment_id: null, evidence_ids: [] }];
    reviewedPaymentMatches = [old];
    displayedHistory = { accounts: [account], bills: [], payments: [], truncated: true, paymentRevisions: new Map() };
    const incomplete = hooks.useRecurringBills().data;
    assert.deepEqual(incomplete.reviewedPaymentMatches, [old]);
    assert.ok(!incomplete.events.some(({ nominalDate }) => nominalDate === old.nominal_date));
    displayedHistory = { ...displayedHistory, paymentRevisions: new Map([[old.payment_id, '2025-11-30T12:00:00.000002Z']]) };
    const refreshed = hooks.useRecurringBills().data;
    assert.deepEqual(refreshed.reviewedPaymentMatches, []);
    displayedHistory = initial;
    reviewedPaymentMatches = undefined;
    plans = [];
  });
  await context.test('subscription totals use the same observed and projected payment revisions as the calendar', () => {
    const account = { ...REFERENCE.accounts[0], household_id: 'family', owner_user_id: 'reader', currency: 'USD', visibility: 'private' };
    const match = { bill_id: 'music', nominal_date: '2026-12-14', payment_id: 'debit', payment_date: '2026-12-14',
      amount_cents: 1299, plan_revision: 'schedule', occurrence_revision: null, payment_revision: '2026-12-14T12:00:00.000001Z' };
    const edited = '2026-12-14T12:00:00.000002Z';
    plans = [{ id: match.bill_id, name: 'Music', account_id: account.id, user_id: 'reader', household_id: 'family',
      updated_at: match.plan_revision, state: 'tracked', currency: 'USD', classification: 'subscription', cadence: 'monthly',
      anchor_date: match.nominal_date, amount_cents: match.amount_cents, source_payment_id: null, evidence_ids: [] }];
    reviewedPaymentMatches = [match];
    const read = () => hooks.useRecurringBills(false, undefined, false, true, 'history').subscriptionHistory;
    displayedHistory = { accounts: [account], bills: [], payments: [], truncated: true, paymentRevisions: new Map() };
    assert.equal(read().months[0].currencies[0].amountCents, 1299n);
    // Recategorizing the payment can remove it from the debit projection.
    displayedHistory = { ...displayedHistory, paymentRevisions: new Map([[match.payment_id, edited]]) };
    assert.deepEqual(read().months, []);
    // The ledger itself can independently arrive at a newer revision.
    displayedHistory = { ...displayedHistory, paymentRevisions: new Map(), payments: [{
      id: match.payment_id, accountId: account.id, currency: 'USD', date: match.payment_date,
      amountCents: match.amount_cents, updatedAt: edited, payee: 'Other vendor', normalizedName: 'other vendor',
    }] };
    assert.deepEqual(read().months, []);
    reviewedPaymentMatches = [{ ...match, payment_revision: edited }];
    assert.equal(read().months[0].currencies[0].amountCents, 1299n);
    displayedHistory = initial;
    reviewedPaymentMatches = undefined;
    plans = [];
  });
  await context.test('Refresh bills waits for the rate query only when its current scope is enabled', async () => {
    const render = (focused, mode) => hooks.useRecurringBills(false, undefined, false, focused, mode);
    const focused = render(true, 'history');
    assert.deepEqual((await focused.refetch()).at(-1), rateQuery);
    assert.deepEqual(rateRefreshes, [{ scope: { userId: 'reader', householdId: 'family' }, enabled: true }]);

    rateQuery = { isSuccess: false, fetchStatus: 'fetching' };
    const upcoming = render(true, 'rates');
    assert.equal(upcoming.isRefreshing, true);
    await upcoming.refetch();
    assert.equal(rateRefreshes.length, 2);

    const blurred = render(false, 'history');
    assert.equal(blurred.isRefreshing, false);
    await blurred.refetch();
    await upcoming.refetch();
    assert.equal(rateRefreshes.length, 2);

    const disabled = render(true, 'off');
    assert.equal(disabled.isRefreshing, false);
    await disabled.refetch();
    assert.equal(rateRefreshes.length, 2);

    const oldHousehold = render(true, 'history');
    profileRead = { isSuccess: true, data: { ...profile, household_id: 'another-family' } };
    render(true, 'history');
    await oldHousehold.refetch();
    assert.equal(rateRefreshes.length, 2);

    profileRead = { isSuccess: true, data: profile };
    const active = render(true, 'history');
    currentRateSession = false;
    await active.refetch();
    assert.equal(render(true, 'history').isRefreshing, false);
    currentRateSession = true;

    profileRead = { isSuccess: true, data: profile, isPlaceholderData: true };
    const missingScope = render(true, 'history');
    assert.equal(missingScope.isRefreshing, false);
    await missingScope.refetch();
    assert.equal(rateRefreshes.length, 2);
    profileRead = { isSuccess: true, data: profile };
    rateQuery = { isSuccess: false };
  });
  await context.test('monthly totals require a settled current-session rate read and preserve earlier payment links', () => {
    const account = { ...REFERENCE.accounts[0], household_id: 'family', owner_user_id: 'reader', currency: 'USD', visibility: 'private' };
    const plan = { id: 'video', name: 'Video', account_id: account.id, user_id: 'reader', household_id: 'family',
      updated_at: 'schedule', state: 'tracked', currency: 'USD', classification: 'subscription', cadence: 'monthly',
      anchor_date: '2026-11-14', amount_cents: 1299, source_payment_id: null, evidence_ids: [] };
    const date = '2026-12-14';
    const payment = { id: 'new-rate-debit', accountId: account.id, currency: 'USD', date, amountCents: 949,
      updatedAt: 'exact-revision', payee: 'Video', normalizedName: 'video', description: 'Video' };
    const rate = { bill_id: plan.id, plan_revision: plan.updated_at, baseline_cents: 1299, confirmed_cents: 949,
      cadence: plan.cadence, currency: plan.currency, first_charge_on: date, comparable: true, current: true,
      evidence_needs_review: false, payment_id: payment.id, payment_date: date, payment_cents: 949, payment_revision: payment.updatedAt };
    const read = () => hooks.useRecurringBills(false, undefined, false, true, 'history').subscriptionHistory;
    plans = [plan];
    reviewedPaymentMatches = [{ bill_id: plan.id, nominal_date: plan.anchor_date, payment_id: 'earlier', payment_date: plan.anchor_date,
      amount_cents: 1299, plan_revision: plan.updated_at, occurrence_revision: null, payment_revision: 'earlier-revision' }];
    displayedHistory = { accounts: [account], bills: [], payments: [payment], truncated: false };
    const settled = { isSuccess: true, isFetchedAfterMount: true, fetchStatus: 'idle', data: [rate] };
    for (const state of [
      { isSuccess: false, isError: true, error: { code: 'PGRST202' } },
      { isFetchedAfterMount: false }, { fetchStatus: 'fetching' }, { fetchStatus: 'paused' }, { isPlaceholderData: true },
      { isSuccess: false, isFetchedAfterMount: false, data: undefined }, { isInvalidated: true },
    ]) {
      const { isInvalidated = false, ...result } = state;
      rateInvalidated = isInvalidated;
      rateQuery = { ...settled, ...result };
      const subscription = hooks.useRecurringBills(false, undefined, false, true, 'history');
      assert.equal(subscription.currentSubscriptionRates, undefined);
      assert.equal(subscription.subscriptionRateEvidence, undefined);
      const { incomplete, months } = subscription.subscriptionHistory;
      assert.equal(incomplete, true);
      assert.deepEqual(months.map(({ month }) => month), ['2026-11']);
      assert.equal(months[0].currencies[0].amountCents, 1299n);
      assert.equal(months[0].currencies[0].subscriptions[0].payments[0].id, 'earlier');
    }
    rateInvalidated = false;
    rateQuery = { ...settled, data: [{ ...rate, payment_revision: undefined }] };
    assert.deepEqual(read().months.map(({ month }) => month), ['2026-11']);
    rateQuery = { ...settled, data: [] };
    assert.equal(read().incomplete, false);
    assert.equal(read().months[0].currencies[0].subscriptions[0].payments[0].id, 'earlier');
    rateQuery = settled;
    assert.equal(read().incomplete, false);
    assert.equal(read().months[0].currencies[0].amountCents, 949n);
    const upcoming = hooks.useRecurringBills(true, undefined, false, true, 'rates');
    assert.deepEqual(upcoming.subscriptionRateEvidence.rates, [rate]);
    assert.deepEqual(upcoming.subscriptionRateEvidence.ledger, [payment]);
    assert.deepEqual(upcoming.subscriptionRateEvidence.plans, [plan]);
    assert.deepEqual(upcoming.subscriptionRateEvidence.reviewedPaymentMatches, reviewedPaymentMatches);
    assert.equal(upcoming.subscriptionHistory, undefined);
    assert.equal(hooks.useRecurringBills(false, undefined, false, false, 'history').subscriptionRateEvidence, undefined);
    assert.equal(hooks.useRecurringBills(false, undefined, false, true).subscriptionRateEvidence, undefined);
    currentRateSession = false;
    assert.equal(read(), undefined);
    assert.equal(hooks.useRecurringBills(true, undefined, false, true, 'rates').subscriptionRateEvidence, undefined);
    currentRateSession = true;
    displayedHistory = initial;
    reviewedPaymentMatches = undefined;
    plans = [];
    rateQuery = { isSuccess: false };
  });
  const input = { ...hooks.billInputFromEstimate(estimate), classification: 'subscription', name: 'TV', amount_cents: 1300,
    anchor_date: '2027-01-30' };
  const save = (patch = {}) => change({ change: 'save', input, estimate, ...patch });
  for (const patch of [{ id: 'other' }, { household_id: 'other' }, { timezone: 'UTC' }]) {
    currentProfile = { ...profile, ...patch };
    await assert.rejects(save, /changed/);
  }
  currentProfile = profile;
  currentDay = '2027-01-02';
  await assert.rejects(save, /changed/);
  currentDay = today;
  for (const patch of [{ truncated: true }, { accounts: [] }, { bills: [] },
    { bills: [{ ...detected[0], payments: detected[0].payments.slice(1) }] }]) {
    currentHistory = { ...initial, ...patch };
    await assert.rejects(save, /changed|Complete payment history/);
  }
  currentHistory = initial;
  plans = [{ ...input, id: 'tracked-elsewhere', state: 'hidden' }];
  await assert.rejects(save, /changed/);
  plans = [];
  for (const patch of [{ source_payment_id: 'other' }, { currency: 'CAD' }, { account_id: 'other' },
    { evidence_ids: input.evidence_ids.slice(1) }]) await assert.rejects(save({ input: { ...input, ...patch } }), /changed/);
  assert.equal(saved.length, 0);
  assert.equal(refreshed.filter((key) => key === 'history').length, 13);
  assert.equal(refreshed.filter((key) => key === 'tracking').length, 13);
  await save();
  assert.deepEqual(saved, [[{ userId: 'reader', householdId: 'family' }, input]]);

  await context.test('manual create and exact status checks verify the active workspace', async () => {
    const scope = { userId: 'reader', householdId: 'family' };
    const creationId = 'b1111111-0000-4000-8000-000000000001';
    const { checkManualBill } = hooks.useRecurringBills();
    const draft = { ...input, source_payment_id: null, evidence_ids: [] };
    const submit = () => change({ change: 'save', creationId, input: draft });
    for (const patch of [{ id: 'other' }, { household_id: 'other' }]) {
      currentProfile = { ...profile, ...patch };
      await assert.rejects(checkManualBill(creationId), /Could not verify your Bills workspace/);
      await assert.rejects(submit(), /Your Bills workspace changed/);
    }
    assert.deepEqual(creationReads, []);
    assert.deepEqual(creationWrites, []);

    currentProfile = profile;
    afterPlanRead = () => { currentProfile = { ...profile, household_id: 'other' }; };
    await assert.rejects(checkManualBill(creationId), /Could not verify your Bills workspace/);
    currentProfile = profile;
    afterPlanRead = undefined;
    assert.equal(await checkManualBill(creationId), null);
    await submit();
    assert.deepEqual(creationReads, [{ scope, id: creationId }, { scope, id: creationId }]);
    assert.deepEqual(creationWrites, [{ scope, input: draft, id: undefined, editedAt: undefined, creationId }]);
  });

  await context.test('manual save and check abandon stalled transports and a late scope check cannot start an insert', async () => {
    manualDeadline = 5;
    const { checkManualBill } = hooks.useRecurringBills();
    const creationId = 'b1111111-0000-4000-8000-000000000003';
    const draft = { ...input, source_payment_id: null, evidence_ids: [] };
    const submit = () => change({ change: 'save', input: draft, creationId });
    const before = creationWrites.length;
    let finishProfile;
    waitForProfile = new Promise((resolve) => { finishProfile = resolve; });
    await assert.rejects(submit(), /Could not confirm the bill save/);
    finishProfile();
    waitForProfile = undefined;
    await new Promise(setImmediate);
    assert.equal(creationWrites.length, before);

    waitForPlan = new Promise(() => {});
    await assert.rejects(checkManualBill(creationId), /Could not check the latest bill schedule/);
    assert.equal(planSignal.aborted, true);
    waitForPlan = undefined;
    waitForSave = new Promise(() => {});
    await assert.rejects(submit(), /Could not confirm the bill save/);
    assert.equal(saveSignal.aborted, true);
    assert.equal(creationWrites.length, before + 1);
    waitForSave = undefined;
    manualDeadline = undefined;
  });

  const lateRows = series(['2026-09-24', '2026-10-24', '2026-11-24']);
  const overdueEstimates = detectOverdueEstimates(lateRows, REFERENCE, today, []);
  const lateHistory = { ...initial, bills: [], overdueEstimates,
    payments: collectBillPayments(lateRows, REFERENCE, today) };
  currentHistory = lateHistory;
  const overdue = buildRecurringWorkspace({ ...lateHistory, detected: [], ledger: lateHistory.payments,
    plans: [], overrides: [], today }).overdueEstimates[0];
  const track = hooks.billInputFromEstimate(overdue);
  const hide = hooks.billInputFromEstimate(overdue, 'dismissed');
  await change({ change: 'save', input: track, estimate: overdue });
  await change({ change: 'save', input: hide, estimate: overdue });
  assert.deepEqual(saved.slice(1).map(([, input]) => [input.state, input.anchor_date]),
    [['tracked', '2026-12-24'], ['dismissed', '2026-12-24']]);

  currentHistory = { ...lateHistory, overdueEstimates: [], bills: [] };
  await assert.rejects(change({ change: 'save', input: hide, estimate: overdue }), /changed/);
  assert.equal(saved.length, 3);

  await context.test('restoring a moved date verifies scope and revisions while preserving payment marks', async () => {
    const plan = { id: 'phone', name: 'Phone', account_id: 'checking', currency: 'USD', cadence: 'monthly',
      amount_cents: 3200, anchor_date: '2027-01-23', state: 'tracked', evidence_ids: [],
      user_id: profile.id, household_id: profile.household_id, updated_at: 'plan-revision' };
    const occurrence = { bill_id: plan.id, nominal_date: plan.anchor_date, moved_date: '2028-07-20', status: 'paid',
      ignored_payment_ids: ['ignored'], updated_at: 'occurrence-revision' };
    overrides = [occurrence];
    plans = [plan];
    currentHistory = initial;
    const { data: { movedDates }, change: restore } = hooks.useRecurringBills();
    assert.deepEqual(movedDates, [{ plan, occurrence }]);
    const action = { change: 'restore-moved-date', reviewed: movedDates[0] };

    for (const replacement of [{ ...plan, updated_at: 'changed' }, { ...plan, state: 'hidden' },
      { ...plan, cancellation_effective_date: '2027-02-01' }]) {
      plans = [replacement];
      await assert.rejects(restore(action), /changed/);
    }
    plans = [plan];
    overrides = [{ ...occurrence, updated_at: 'changed' }];
    await assert.rejects(restore(action), /changed/);
    overrides = [occurrence];
    currentHistory = { ...initial, accounts: [] };
    await assert.rejects(restore(action), /changed/);
    currentHistory = initial;
    afterTrackingRead = () => { currentProfile = { ...profile, household_id: 'other' }; };
    await assert.rejects(restore(action), /changed/);
    assert.deepEqual(restored, []);
    afterTrackingRead = undefined;
    currentProfile = profile;
    currentHistory = { ...initial, truncated: true };
    await restore(action);
    assert.deepEqual(restored, [[{ bill_id: plan.id, nominal_date: plan.anchor_date, moved_date: null, status: 'paid',
      ignored_payment_ids: ['ignored'] }, occurrence.updated_at, plan.updated_at]]);
  });
});

test('Bills rechecks a revealed tab and ignores work from previous focuses, households and days', async () => {
  const profile = { id: 'reader', household_id: 'home', timezone: 'America/New_York' };
  let today = '2027-01-01';
  const pending = [];
  const trackingRefreshes = [];
  // React Query keeps the bound refetch method stable while the observer lives.
  const tracking = {
    data: { plans: [], overrides: [], reviewedPaymentMatches: [] },
    isSuccess: true, isFetching: false, error: null, fetchStatus: 'idle',
    refetch: async (options) => {
      trackingRefreshes.push(options);
      return { data: tracking.data };
    },
  };
  const history = {
    isSuccess: true, isFetching: false, isError: false,
    data: { accounts: [REFERENCE.accounts[0]], payments: [], bills: [], truncated: false },
    refetch(options) {
      const request = Promise.withResolvers();
      pending.push({ ...request, options });
      return request.promise;
    },
  };
  let checked = null;
  const counter = { current: 0 };
  const activeRateScope = { current: null };
  let callback;
  let effect;
  let commit;
  const same = (a, b) => a?.length === b.length && b.every((value, index) => Object.is(a[index], value));
  const react = {
    useMemo: (fn) => fn(), useRef: (initial) => initial === 0 ? counter : activeRateScope,
    useLayoutEffect: (fn) => fn(), useState: () => [checked, (value) => { checked = value; }],
    useCallback(fn, deps) {
      if (!same(callback?.deps, deps)) callback = { fn, deps };
      return callback.fn;
    },
    useEffect(fn, deps) {
      if (!same(effect?.deps, deps)) commit = () => {
        effect?.cleanup?.();
        effect = { deps, cleanup: fn() };
      };
    },
  };
  const modules = {
    react,
    '@tanstack/react-query': {
      useQueryClient: () => ({ getQueryState: () => ({ isInvalidated: false }) }),
      useMutation: () => ({}),
      useQuery({ queryKey: [key] }) {
        if (key === 'history') return history;
        if (key === 'tracking') return tracking;
        const data = key === 'profile' ? profile : undefined;
        return { data, isSuccess: true, error: null, fetchStatus: 'idle', refetch: async () => ({ data }) };
      },
    },
    '@mintea/core': {
      profileQuery: () => ({ queryKey: ['profile'] }), recurringBillsQuery: () => ({ queryKey: ['history'] }),
      billPlansQuery: () => ({ queryKey: ['tracking'] }), buildRecurringWorkspace, movedBillDatesOutsideCalendar,
    },
    './auth': { useAuth: () => ({ session: { user: { id: 'reader' } }, client: {} }) },
    './useReportingDate': { useReportingDate: () => today, reportingProfileRefresh: () => ({}) },
    './requestDeadline': { withRequestDeadline },
    './subscriptionRates': { useSubscriptionRateReviews: () => ({ isSuccess: false }) },
    '../components/billCalendarView': calendarView, './billCalendarExport': {}, './billEstimateReview': estimateReview,
  };
  const source = new URL('../apps/mintea/lib/recurringBills.ts', import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(source, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } });
  const hooks = {};
  new Function('require', 'exports', outputText)((name) => modules[name], hooks);
  function render(focused = true) {
    commit = undefined;
    const result = hooks.useRecurringBills(false, undefined, true, focused);
    commit?.();
    return result;
  }
  async function finish(index) {
    pending[index].resolve(history);
    await pending[index].promise;
  }

  // The route can regain focus without receiving a navigation focus event.
  assert.deepEqual(render(false).data.accounts, []);
  assert.equal(pending.length, 0);
  assert.equal(trackingRefreshes.length, 0);
  assert.equal(render().historyStatus, 'checking');
  assert.deepEqual(pending[0].options, { cancelRefetch: false });
  render(false);
  render();
  await finish(0);
  assert.equal(render().historyStatus, 'checking');
  assert.deepEqual(render().data.accounts, []);
  await finish(1);
  tracking.isFetching = true;
  assert.equal(render().historyStatus, 'checking');
  assert.equal(render().data.reviewedPaymentMatches, undefined);
  tracking.isFetching = false;
  assert.equal(render().historyStatus, 'ready');
  assert.deepEqual(render().data.reviewedPaymentMatches, []);
  assert.deepEqual(trackingRefreshes, [{ cancelRefetch: false }, { cancelRefetch: false }]);
  assert.deepEqual(render().data.accounts, history.data.accounts);
  assert.equal(pending.length, 2);

  // React Activity disconnects and reconnects effects while preserving state.
  effect.cleanup();
  effect = undefined;
  assert.equal(render().historyStatus, 'checking');
  const manual = render().refetch();
  assert.deepEqual(pending[3].options, { cancelRefetch: true });
  await finish(2);
  assert.equal(render().historyStatus, 'checking');
  await finish(3);
  await manual;
  assert.equal(render().historyStatus, 'ready');
  history.isFetching = true;
  assert.deepEqual(render().data.accounts, []);
  history.isFetching = false;
  profile.household_id = 'other';
  assert.equal(render().historyStatus, 'checking');
  today = '2027-01-02';
  assert.equal(render().historyStatus, 'checking');
  history.isError = true;
  await finish(5);
  assert.equal(render().historyStatus, 'unavailable');
  assert.deepEqual(render().data.accounts, []);
  const retry = render().refetch();
  history.isError = false;
  await finish(6);
  await retry;
  await finish(4);
  assert.equal(render().historyStatus, 'ready');
  assert.equal(pending.length, 7);
  assert.deepEqual(render(false).data.accounts, []);
  profile.id = 'different-reader';
  assert.equal(render().data, undefined);
  assert.equal(pending.length, 7);
});

test('a newer payment can change the amount of an established pattern', () => {
  const bills = detect([
    ...series(['2026-01-05', '2026-02-05', '2026-03-05']),
    transaction('2026-04-06', { amount_cents: -1899 }),
  ], '2026-04-19');

  assert.equal(bills.length, 1);
  assert.deepEqual(bills[0].amountChange, { previousCents: 1299, latestCents: 1899 });
  assert.equal(bills[0].nextDate, '2026-05-05');
  assert.deepEqual(bills[0].payments.map(({ amountCents }) => amountCents), [1899, 1299, 1299, 1299]);
});

test('estimates follow distinct streams at the same merchant, across accounts and currencies', () => {
  const dates = ['2026-01-05', '2026-02-05', '2026-03-05'];
  const bills = detect([
    ...series(dates),
    ...series(dates, { account_id: 'credit' }),
    ...series(dates, { currency: 'CAD', amount_cents: -1500 }),
    ...series(['2026-01-18', '2026-02-18', '2026-03-18'], { amount_cents: -599 }),
  ], '2026-03-26');
  assert.equal(bills.length, 4);
  assert.deepEqual(recurringTotals(recurringOccurrences(bills, { start: '2026-04-01', end: '2026-04-30' })), [
    { currency: 'CAD', amountCents: 1500 },
    { currency: 'USD', amountCents: 3197 },
  ]);
});

test('provider-marked transfers cannot seed recurring estimates or change a known price', () => {
  const dates = ['2026-01-05', '2026-02-05', '2026-03-05'];
  for (const plaid_category of [
    { primary: 'TRANSFER_IN' }, { primary: 'TRANSFER_OUT' }, { detailed: 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT' },
  ]) {
    assert.deepEqual(detect(series(dates, { plaid_category }), '2026-04-06'), []);
    const charge = transaction('2026-04-05', { amount_cents: -1899, plaid_category });
    const [bill] = detect([...series(dates), charge], '2026-04-06');
    assert.equal(bill.amountChange, null);
    assert.equal(bill.payments.length, 3);
  }
});

test('legacy CAD casing preserves the next expected charge and its currency subtotal', () => {
  const today = '2026-03-31';
  const dates = ['2026-01-05', '2026-02-05', '2026-03-05'];
  const ledger = dates.map((date, index) => transaction(date, {
    id: `cad-${index}`, currency: ['CAD', 'cad', 'cAd'][index], amount_cents: -1500,
  }));
  const usd = series(dates);
  const malformed = series(dates, { currency: 'C_D' });
  const detected = detect([...ledger, ...usd, ...malformed], today);
  const cad = detected.find(({ currency }) => currency === 'CAD');
  assert.deepEqual(cad?.payments.map(({ id }) => id), ['cad-2', 'cad-1', 'cad-0']);
  assert.equal(cad?.nextDate, '2026-04-05');
  assert.equal(ledger.at(-1).currency, 'cAd');
  const workspace = buildRecurringWorkspace({ today, detected, accounts: REFERENCE.accounts, plans: [], overrides: [], ledger: [] });
  assert.deepEqual(workspace.totals, [{ currency: 'CAD', amountCents: 1500 }, { currency: 'USD', amountCents: 1299 }]);
});

test('a separate established pattern is not mistaken for a price change', () => {
  const bills = detect([
    ...series(['2025-12-05', '2026-01-05', '2026-02-05', '2026-03-05']),
    ...series(['2026-02-08', '2026-03-08', '2026-04-08'], { amount_cents: -1799 }),
  ], '2026-04-08');
  assert.deepEqual(bills.map(({ nextDate, amountChange, payments }) =>
    [nextDate, amountChange, payments.length],
  ), [
    ['2026-04-05', null, 4],
    ['2026-05-08', null, 3],
  ]);
});

test('equally likely charges cannot supply the deciding evidence for a detected bill', () => {
  const payments = series(['2026-01-05', '2026-02-05', '2026-03-05']);
  for (const disputed of [payments[1], payments[2]]) {
    assert.deepEqual(detect([...payments, { ...disputed, id: `other-${disputed.id}` }], '2026-03-08'), []);
  }
});

test('ignores credits, pending or deleted activity, transfer signals, and split families', () => {
  for (const fields of [
    { amount_cents: 1000 },
    { is_hidden: true },
    { is_pending: true },
    { deleted_at: '2026-03-22T15:00:00Z' },
    { parent_id: 'parent' },
    { has_splits: true },
    { transfer_pair_id: 'pair' },
    { category_id: 'card-payment' },
    { category_id: 'salary' },
    { account_id: 'hidden' },
    { account_id: 'private-and-not-visible' },
  ]) {
    assert.deepEqual(detect(series(['2026-01-05', '2026-02-05', '2026-03-05'], fields), '2026-03-22'), [], JSON.stringify(fields));
  }
});

test('fallback matching only normalizes the original description and refuses generic labels', () => {
  const rows = [
    transaction('2026-01-04', { merchant_id: null, original_description: '  Local  Gym  ' }),
    transaction('2026-02-04', { merchant_id: null, original_description: 'local gym' }),
    transaction('2026-03-04', { merchant_id: null, original_description: 'LOCAL Gym' }),
  ];
  assert.equal(detect(rows, '2026-03-15').length, 1);
  assert.equal(detect(rows.map((row) => ({ ...row, original_description: 'ACH PAYMENT 4321' })), '2026-03-15').length, 0);
  assert.equal(detect([
    rows[0],
    rows[1],
    { ...rows[2], original_description: 'Local Gym 592' },
  ], '2026-03-15').length, 0);
});

test('sporadic, stale and high-frequency purchases do not make a reliable schedule', () => {
  assert.deepEqual(detect(series(['2026-01-01', '2026-01-24', '2026-03-17']), '2026-03-22'), []);
  assert.deepEqual(detect(series(['2026-01-01', '2026-02-01', '2026-03-01']), '2026-05-15'), []);
  const frequent = Array.from({ length: 42 }, (_, day) => addBillDays('2026-05-01', day));
  assert.deepEqual(detect(series(frequent), '2026-06-12'), []);
});

test('an unmatched estimate remains in a bounded review outside the calendar, even after detection expires', () => {
  const history = series(['2027-01-15', '2027-02-15', '2027-03-15']);
  const workspace = (today, rows = history, plans = []) => {
    const bills = detect(rows, today);
    return buildRecurringWorkspace({
      accounts: REFERENCE.accounts, today, detected: bills,
      overdueEstimates: detectOverdueEstimates(rows, REFERENCE, today, bills),
      ledger: collectBillPayments(rows, REFERENCE, today), plans, overrides: [],
    });
  };
  for (const today of ['2027-04-16', '2027-04-20', '2027-04-29']) {
    const result = workspace(today);
    assert.deepEqual(result.overdueEstimates.map(({ nextDate, estimatedAmountCents }) => [nextDate, estimatedAmountCents]),
      [['2027-04-15', 1299]]);
    assert.deepEqual(result.suggestions, []);
    assert.deepEqual(result.overdue, []);
    assert.deepEqual(result.totals, []);
    assert.equal(result.events.length, 3);
    assert.ok(result.events.every(({ status }) => status === 'posted'));
  }
  assert.deepEqual(workspace('2027-04-30').overdueEstimates, []);

  const latePayment = transaction('2027-04-20');
  assert.deepEqual(workspace('2027-04-20', [...history, latePayment]).overdueEstimates, []);
  for (const change of [{ is_pending: true }, { amount_cents: 1299 }, { currency: 'CAD' }]) {
    assert.equal(workspace('2027-04-20', [...history, { ...latePayment, ...change }]).overdueEstimates.length, 1);
  }

  const schedule = { id: 'tracked', name: 'Hearth', account_id: 'checking', currency: 'USD', cadence: 'monthly',
    amount_cents: 1299, anchor_date: '2027-04-15', state: 'tracked', evidence_ids: [history[0].id] };
  assert.deepEqual(workspace('2027-04-20', history, [schedule]).overdue.map(({ bill }) => bill.id), ['tracked']);
  assert.deepEqual(workspace('2027-04-20', history, [schedule]).overdueEstimates, []);
  assert.deepEqual(workspace('2027-04-20', history, [{ ...schedule, account_id: null, evidence_ids: [] }]).overdueEstimates, []);
  assert.deepEqual(workspace('2027-04-20', history, [{ ...schedule, state: 'dismissed' }]).overdueEstimates, []);
});

test('an overdue weekly estimate stays open when a charge could belong to its next cycle', () => {
  const today = '2026-12-26';
  const history = series(['2026-11-14', '2026-11-21', '2026-11-28', '2026-12-05']);
  function overdueDates(chargeDate) {
    const rows = [...history, transaction(chargeDate)];
    const detected = detect(rows, today);
    const overdueEstimates = detectOverdueEstimates(rows, REFERENCE, today, detected);
    return buildRecurringWorkspace({
      accounts: REFERENCE.accounts, today, detected, overdueEstimates,
      ledger: collectBillPayments(rows, REFERENCE, today), plans: [], overrides: [],
    }).overdueEstimates.map(({ nextDate }) => nextDate);
  }

  assert.deepEqual(overdueDates('2026-12-17'), []);
  for (const chargeDate of ['2026-12-18', '2026-12-19', '2026-12-20']) {
    assert.deepEqual(overdueDates(chargeDate), ['2026-12-12'], chargeDate);
  }
});

test('calendar arithmetic is stable across a leap day and DST boundary', () => {
  assert.equal(addBillMonths('2028-01-31', 1), '2028-02-29');
  assert.equal(addBillDays('2026-03-07', 2), '2026-03-09');
});

test('three consecutive annual payments produce a separate annual estimate', () => {
  const bills = detect(series(['2024-12-05', '2025-12-06', '2026-12-05']), '2026-12-21');
  assert.deepEqual(bills.map(({ cadence, nextDate }) => [cadence, nextDate]), [['annual', '2027-12-05']]);
});

test('a repriced weekly stream keeps its 60 newest charges and fits the saved evidence limit', () => {
  const latest = '2026-12-19';
  const earlier = Array.from({ length: 60 }, (_, index) => addBillDays(latest, -7 * (index + 1)));
  const estimates = detect([...series(earlier), transaction(latest, { amount_cents: -1799 })], '2026-12-21');
  assert.equal(estimates.length, 1);
  const [estimate] = estimates;
  assert.equal(estimate.payments.length, 60);
  assert.equal(estimate.payments[0].amountCents, 1799);
  assert.equal(estimate.payments.at(-1).date, earlier[58]);
  assert.equal(estimate.id, estimate.payments.at(-1).id);
  assert.equal(estimate.nextDate, '2026-12-26');
});

function recurringDatabase(accounts = REFERENCE.accounts.map((account) => ({ ...account, household_id: 'home' }))) {
  const source = new URL('../packages/core/src/db/recurring.ts', import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(source, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } });
  const db = {};
  const dependencies = {
    './client': { unwrap: (response) => response.data },
    './accounts': { fetchAccounts: async () => accounts },
    './categories': { fetchCategories: async () => REFERENCE.categories, fetchCategoryGroups: async () => REFERENCE.groups,
      fetchMerchants: async () => REFERENCE.merchants },
    '../domain/cashForecast': { CASH_HISTORY_DAYS: 120, isPaycheckCategory: (name) => name === 'Salary' },
    '../domain/recurring': recurring,
    '../domain/reports': { reportCurrencyCode },
  };
  new Function('require', 'exports', outputText)((key) => dependencies[key] ?? {}, db);
  return db;
}

test('canceling a bill edit prevents dispatch or retires the scoped update transport', async () => {
  const db = recurringDatabase();
  const sent = [];
  const started = Promise.withResolvers();
  const client = createClient('https://example.test', 'fixture', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: async (url, init) => {
      sent.push({ url: new URL(url), method: init.method, signal: init.signal });
      started.resolve();
      if (!init.signal) return Response.json([{ id: 'bill' }]);
      return await new Promise((_, reject) => {
        init.signal.addEventListener('abort', () => reject(new DOMException('Edit canceled', 'AbortError')), { once: true });
      });
    } },
  });
  const scope = { householdId: 'household', userId: 'owner' };
  const save = (signal, id = 'bill') => db.saveBillPlan(client, scope, { classification: 'bill' },
    id, 'previous', undefined, signal);
  const stopped = new AbortController();
  stopped.abort();
  await assert.rejects(save(stopped.signal), /before it started/);
  await assert.rejects(save(stopped.signal, null), /before it started/);
  assert.equal(sent.length, 0);
  const controller = new AbortController();
  const pending = save(controller.signal);
  await started.promise;
  assert.equal(sent[0].method, 'PATCH');
  assert.deepEqual(Object.fromEntries(sent[0].url.searchParams), {
    id: 'eq.bill', household_id: 'eq.household', user_id: 'eq.owner', updated_at: 'eq.previous', select: 'id',
  });
  controller.abort();
  assert.equal(sent[0].signal?.aborted, true);
  await assert.rejects(pending, /Could not save the bill/);
  assert.equal(sent.length, 1);
});

test('the actual history query retains three annual charges throughout the next renewal window', async () => {
  const db = recurringDatabase();
  const charges = series(['2025-01-04', '2024-01-04', '2022-12-30']);
  const client = { from(table) {
    assert.equal(table, 'transactions');
    let rows = charges;
    return {
      select() { return this; }, eq() { return this; }, is() { return this; }, lt() { return this; },
      order() { return this; }, or() { rows = []; return this; },
      gte(field, start) { assert.equal(field, 'date'); rows = rows.filter((row) => row.date >= start); return this; },
      lte(field, end) { assert.equal(field, 'date'); rows = rows.filter((row) => row.date <= end); return this; },
      limit(max) { return { data: rows.slice(0, max) }; },
    };
  } };
  for (const today of ['2025-01-05', '2025-07-04', '2025-12-28', '2026-01-04']) {
    const { bills, truncated } = await db.fetchRecurringHistory(client, { householdId: 'home', today });
    assert.equal(truncated, false);
    assert.deepEqual(bills.map(({ cadence, nextDate }) => [cadence, nextDate]), [['annual', '2026-01-04']], today);
  }
});

function recurringPages(pages) {
  const reads = [];
  const cursors = [];
  const batches = [];
  const projections = [];
  const client = { from(table) {
    assert.equal(table, 'transactions');
    return {
      select(fields) { projections.push(fields); return this; }, eq() { return this; }, is() { return this; }, lt() { return this; },
      gte() { return this; }, lte() { return this; }, order() { return this; }, abortSignal() { return this; },
      in(_field, ids) { batches.push(ids); return this; },
      or(cursor) { cursors.push(cursor); return this; },
      limit(size) { reads.push(size); return { data: pages.shift() }; },
    };
  } };
  return { client, reads, cursors, batches, projections };
}

test('bill history keeps revisions even for observed rows with no inferable payee', async () => {
  const updatedAt = '2026-12-22T10:00:00.000002Z';
  const posted = transaction('2026-12-21', { id: 'known', updated_at: updatedAt });
  const generic = transaction('2026-12-20', { id: 'generic', merchant_id: null,
    description: 'Debit card payment', original_description: null, updated_at: updatedAt });
  const fixture = recurringPages([[posted, generic], []]);
  const { payments, paymentRevisions } = await recurringDatabase().fetchRecurringHistory(fixture.client,
    { householdId: 'home', today: '2026-12-22' });
  assert.ok(fixture.projections.every((fields) => fields.split(',').includes('updated_at')));
  assert.deepEqual(payments.map(({ id, updatedAt }) => ({ id, updatedAt })), [{ id: posted.id, updatedAt }]);
  assert.deepEqual([...paymentRevisions], [[posted.id, updatedAt], [generic.id, updatedAt]]);
});

test('recurring and calendar reads retain a split debit once for exact settlement without inferring a schedule', async () => {
  const today = '2026-12-22';
  const rows = series(['2026-12-21', '2026-11-21', '2026-10-21'], {
    merchant_id: null, category_id: null, has_splits: true, household_id: 'home',
  });
  const plan = { id: 'manual', name: 'Hearth', account_id: 'checking', amount_cents: 1299, currency: 'USD',
    cadence: 'monthly', anchor_date: '2026-12-23', state: 'tracked', evidence_ids: [] };
  const db = recurringDatabase();
  const scope = { householdId: 'home', today };
  for (const read of [
    (client) => db.fetchRecurringHistory(client, scope),
    (client) => db.fetchCalendarBillHistory(client, scope, [REFERENCE.accounts[0]], new AbortController().signal),
  ]) {
    const pages = [rows, []];
    const fixture = recurringPages(pages);
    const client = { from(table) {
      const query = fixture.client.from(table);
      query.eq = function (key, value) {
        pages[0] = pages[0].filter((row) => row[key] === value);
        return this;
      };
      return query;
    } };
    const { bills, payments } = await read(client);
    assert.deepEqual(bills, []);
    assert.deepEqual(payments.map(({ id }) => id), rows.map(({ id }) => id));
    const { events } = buildRecurringWorkspace({ today, plans: [plan], accounts: REFERENCE.accounts,
      detected: bills, ledger: payments, overrides: [] });
    const payment = events.find(({ nominalDate }) => nominalDate === plan.anchor_date);
    assert.equal(payment.status, 'posted');
    assert.equal(payment.paymentId, rows[0].id);
    assert.equal(payment.date, rows[0].date);
  }
});

test('a split uses its current total only for an unambiguous, exact, tracked payment', () => {
  const today = '2026-12-22';
  const debit = transaction('2026-12-21', { id: 'original', has_splits: true });
  const plan = { id: 'manual', name: 'Hearth', account_id: 'checking', amount_cents: 1299, currency: 'USD',
    cadence: 'monthly', anchor_date: '2026-12-23', state: 'tracked', evidence_ids: [], classification: 'subscription' };
  const allocations = [
    transaction(debit.date, { id: 'a', parent_id: debit.id }),
    transaction(debit.date, { id: 'b', parent_id: debit.id, amount_cents: -100 }),
    transaction(debit.date, { id: 'correction', parent_id: debit.id, amount_cents: 100, plaid_split_adjustment: true }),
  ];
  function find(rows, changes = {}, more = []) {
    const ledger = collectBillPayments([...rows, ...allocations], REFERENCE, today);
    const { events } = buildRecurringWorkspace({ today, accounts: REFERENCE.accounts, ledger, detected: [],
      overrides: [], plans: [{ ...plan, ...changes }, ...more] });
    return events.find(({ bill, nominalDate }) => bill.id === plan.id && nominalDate === plan.anchor_date);
  }
  const settled = find([debit]);
  assert.equal(settled.status, 'posted');
  assert.equal(settled.paymentId, debit.id);
  assert.equal(settled.bill.payments.length, 1);
  for (const change of [
    { amount_cents: -1399 }, { amount_cents: 1299 }, { is_hidden: true }, { is_pending: true },
    { category_id: 'salary' }, { category_id: 'card-payment' }, { transfer_pair_id: 'paired' },
    { deleted_at: today }, { currency: 'CAD' }, { account_id: 'credit' }, { date: '2026-12-15' },
    { merchant_id: null, original_description: 'Another business' },
  ]) {
    const result = find([{ ...debit, ...change }]);
    assert.equal(result.status, 'expected', JSON.stringify(change));
    assert.equal(result.bill.possiblePriceChange, undefined);
    assert.equal(result.bill.payments.length, 0);
  }
  const competing = find([debit], {}, [{ ...plan, id: 'second' }]);
  assert.equal(competing.status, 'expected');
  assert.equal(competing.hasPossibleMatch, true);
  const duplicate = find([debit, transaction(debit.date)]);
  assert.equal(duplicate.status, 'expected');
  assert.equal(duplicate.possiblePayments.length, 2);
  const earlier = find([debit], { amount_cents: 1699, subscription_price_history: [{ before: '2027-01-01', amount_cents: 1299 }] });
  assert.equal(earlier.status, 'posted');
  assert.equal(find([debit], { card_account_id: 'credit' }).status, 'expected');
  assert.deepEqual(collectBillPayments([{ ...debit, is_pending: true }], REFERENCE, today, { includePending: true }), []);
});

test('a payment moved behind the history cursor rejects the read and a fresh retry matches it once', async () => {
  const today = '2026-12-22';
  const db = recurringDatabase();
  const row = transaction(today, { id: 'payment' });
  const fillers = Array.from({ length: 999 }, (_, index) => transaction('2026-12-21', {
    id: String(999 - index).padStart(3, '0'), category_id: 'salary',
  }));
  const moved = { ...row, date: '2026-12-20' };
  const interrupted = recurringPages([[row, ...fillers], [moved], []]);
  await assert.rejects(db.fetchRecurringHistory(interrupted.client, { householdId: 'home', today }),
    /Payment history changed while loading\. Refresh and try again/);
  assert.deepEqual(interrupted.reads, [1000, 1000]);
  assert.deepEqual(interrupted.cursors, ['date.lt.2026-12-21,and(date.eq.2026-12-21,id.lt.001)']);

  const retry = recurringPages([[...fillers, moved], []]);
  const { payments, bills, accounts, truncated } = await db.fetchRecurringHistory(retry.client, { householdId: 'home', today });
  assert.deepEqual(payments.map(({ id, date }) => [id, date]), [[row.id, moved.date]]);
  assert.equal(truncated, false);
  const plan = { id: 'bill', name: 'Hearth', account_id: 'checking', currency: 'USD', cadence: 'once',
    amount_cents: 1299, anchor_date: today, state: 'tracked', evidence_ids: [] };
  const { events } = buildRecurringWorkspace({ plans: [plan], overrides: [], ledger: payments, accounts, detected: bills, today });
  assert.deepEqual(events.map(({ status, paymentId }) => [status, paymentId]), [['posted', row.id]]);
});

test('bill review and calendar reads reject a payment moved across account batches', async () => {
  const accounts = Array.from({ length: 51 }, (_, index) => ({ id: `cash-${index}`, name: `Cash ${index}`, household_id: 'home' }));
  const db = recurringDatabase(accounts);
  const today = '2026-12-22';
  const scope = { householdId: 'home', today, timezone: 'UTC' };
  const first = transaction(today, { id: 'moved', account_id: accounts[0].id, merchant_id: null, category_id: null });
  for (const read of [
    (client) => db.fetchBillReviewEvidence(client, scope),
    (client) => db.fetchCalendarBillHistory(client, scope, accounts, new AbortController().signal),
  ]) {
    const fixture = recurringPages([[first], [], [{ ...first, account_id: accounts.at(-1).id }], []]);
    await assert.rejects(read(fixture.client), /Payment history changed while loading\. Refresh and try again/);
    assert.deepEqual(fixture.batches.map((ids) => ids.length), [50, 50, 1]);
    assert.deepEqual(fixture.reads, [1000, 1000, 1000]);
  }
});

test('Bills excludes transfer credits and distinguishes same-currency refunds from uncategorized deposits', async () => {
  const account = { id: 'checking', name: 'Checking', household_id: 'home', currency: 'CAD', type: 'depository', is_asset: true };
  const scope = { householdId: 'home', today: '2026-12-22', timezone: 'UTC' };
  const row = transaction(scope.today, { merchant_id: null, amount_cents: 100_000, currency: 'cAd' });
  const fixture = recurringPages([[
    { ...row, id: 'unsupported-currency', currency: 'J1' },
    { ...row, id: 'uncategorized', category_id: 'unknown', is_pending: true },
    { ...row, id: 'transfer-posted', category_id: 'card-payment' },
    { ...row, id: 'transfer-pending', category_id: 'card-payment', is_pending: true },
    { ...row, id: 'split-credit', has_splits: true },
    { ...row, id: 'refund', category_id: 'tv' },
    { ...row, id: 'other-currency', currency: 'EUR' },
  ], []]);
  const refs = {
    categories: [...REFERENCE.categories, { id: 'unknown', group_id: 'expense', system_key: 'uncategorized' }],
    category_groups: REFERENCE.groups,
  };
  const client = { from(table) {
    if (table === 'transactions') return fixture.client.from(table);
    return {
      select() { return this; }, eq() { return this; },
      in(_field, ids) { return { data: refs[table].filter(({ id }) => ids.includes(id)) }; },
    };
  } };
  const { credits, nearbyPayments } = await recurringDatabase([account]).fetchBillReviewEvidence(client, scope);
  assert.deepEqual(credits.map(({ id, currency, expenseCredit, pending }) => [id, currency, expenseCredit, pending]), [
    ['uncategorized', 'CAD', false, true], ['refund', 'CAD', true, false],
  ]);
  assert.deepEqual(nearbyPayments, []);
});

test('bill windows keep effective dates, cards, and estimates together without counting settled rows', () => {
  const scheduled = (date, amountCents, overrides = {}) => ({
    date, nominalDate: date, status: 'expected', amountCents,
    bill: { currency: 'USD', plan: { id: 'tracked' } }, ...overrides,
  });
  const rows = [
    scheduled('2026-12-20', 5),
    scheduled('2026-12-21', 150, { nominalDate: '2026-12-08' }),
    scheduled('2026-12-21', 15, { bill: { currency: 'USD', plan: null } }),
    scheduled('2026-12-21', 1200, { status: 'paid' }),
    scheduled('2026-12-22', 1400, { status: 'posted' }),
    scheduled('2026-12-26', 1600, { status: 'skipped' }),
    scheduled('2026-12-27', 349, { bill: { currency: 'CAD', plan: { card_account_id: 'card' } } }),
    scheduled('2026-12-28', 220, { nominalDate: '2026-12-26' }),
    scheduled('2027-01-03', 5),
    scheduled('2027-01-04', 10),
    scheduled('2027-01-19', 20),
    scheduled('2027-01-20', 40),
  ];
  const flagged = rows.map((event, index) => [3, 7, 8].includes(index)
    ? { ...event, hasPossibleScheduleOverlap: true, bill: { currency: 'USD', plan: null } }
    : event);
  assert.deepEqual(upcomingBillWindow(flagged, '2026-12-21', 7).totals, [
    { currency: 'CAD', amountCents: 349 }, { currency: 'USD', amountCents: 165 },
  ]);
  assert.deepEqual(upcomingBillWindow(flagged, '2026-12-21', 14).totals, [
    { currency: 'CAD', amountCents: 349 }, { currency: 'USD', amountCents: 390, possibleOverlapCents: 225 },
  ]);
  const week = upcomingBillWindow(rows, '2026-12-21', 7);
  assert.equal(week.end, '2026-12-27');
  assert.equal(week.trackedCount, 2);
  assert.deepEqual(week.upcoming, [rows[1], rows[2], rows[6]]);
  assert.deepEqual(week.totals, [{ currency: 'CAD', amountCents: 349 }, { currency: 'USD', amountCents: 165 }]);
  const fortnight = upcomingBillWindow(rows, '2026-12-21', 14);
  assert.equal(fortnight.end, '2027-01-03');
  assert.equal(fortnight.totals[1].amountCents, 390);
  const month = upcomingBillWindow(rows, '2026-12-21');
  assert.equal(month.end, '2027-01-19');
  assert.equal(month.totals[1].amountCents, 420);
  assert.equal(month.upcoming.length, 7);
  assert.deepEqual(upcomingBillWindow(rows, '2028-02-23', 7), {
    end: '2028-02-29', totals: [], trackedCount: 0, upcoming: [],
  });
});
