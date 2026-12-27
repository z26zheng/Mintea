import assert from 'node:assert/strict';
import test from 'node:test';

import { registerHooks } from 'node:module';
import { billCalendarFile, calendarReminders } from '../packages/core/src/domain/billCalendar.ts';
import { addBillMonths, buildRecurringWorkspace } from '../packages/core/src/domain/recurring.ts';

const moduleUrl = new URL('../apps/mintea/lib/billCalendarExport.ts', import.meta.url).href;
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  if (context.parentURL === moduleUrl && specifier === './exportCancellation') {
    return nextResolve('./exportCancellation.ts', context);
  }
  return nextResolve(specifier, context);
} });
const { verifyBillCalendar } = await import(moduleUrl);
hooks.deregister();

const today = '2026-12-21';
const scope = { userId: 'owner', householdId: 'family' };
const cash = { id: 'cash', household_id: scope.householdId, owner_user_id: scope.userId,
  name: 'Checking', visibility: 'family', deleted_at: null, merged_into_account_id: null, is_hidden: false };
const access = { ...scope, today, timezone: 'America/Toronto', accounts: [cash] };
const noHistory = { bills: [], payments: [] };

function plan(id, anchor, patch = {}) {
  return {
    id, name: id, household_id: scope.householdId, user_id: scope.userId, account_id: null,
    amount_cents: 1200, currency: 'USD', cadence: 'once', anchor_date: anchor,
    state: 'tracked', evidence_ids: [], updated_at: '2026-12-19T00:00:00Z', ...patch,
  };
}

function occurrence(id, nominalDate, patch) {
  return {
    bill_id: id, nominal_date: nominalDate, status: 'expected', moved_date: null, ignored_payment_ids: [],
    updated_at: '2026-12-20T00:00:00Z', ...patch,
  };
}

function reminders(start, accounts, tracking, history) {
  const workspace = buildRecurringWorkspace({
    ...tracking, accounts, today: start, detected: history.bills, ledger: history.payments,
  });
  return calendarReminders(workspace.events, start, addBillMonths(start, 12));
}

function verify(patch = {}) {
  return verifyBillCalendar({
    scope, signal: new AbortController().signal,
    readAccess: async () => access,
    readTracking: async () => ({ plans: [plan('Manual bill', today)], overrides: [] }),
    readHistory: async () => noHistory,
    reminders, ...patch,
  });
}

test('calendar verifies an explicit payment against a fresh match projection without heuristic history', async () => {
  const plans = [plan('Generic bill', today, { account_id: cash.id })];
  const match = { bill_id: plans[0].id, nominal_date: today, payment_id: 'payment', payment_date: today, amount_cents: 1200,
    plan_revision: plans[0].updated_at, occurrence_revision: null, payment_revision: '2026-12-21T11:00:00Z',
    payment_description: 'Payment', review_token: 'review-proof' };
  const privateCash = { ...cash, visibility: 'private', currency: 'USD' };
  const readAccess = async () => ({ ...access, accounts: [privateCash] });
  const tracking = { plans, overrides: [], reviewedPaymentMatches: [match] };
  assert.deepEqual((await verify({ readAccess, readTracking: async () => tracking })).events, []);

  let reads = 0;
  await assert.rejects(verify({ readAccess, readTracking: async () => ++reads < 3 ? tracking
    : { ...tracking, reviewedPaymentMatches: [] } }), /payment matches.*changed/);
});

test('calendar export uses a half-open reporting year and rescheduled due dates', async () => {
  const anniversary = addBillMonths(today, 12);
  const plans = [
    plan('Starts today', today),
    plan('Last day', '2027-12-20'),
    plan('Anniversary', anniversary),
    plan('Moved in', anniversary),
    plan('Moved out', '2027-12-18'),
    plan('Moved away from anniversary', '2027-12-19'),
    plan('Cancelled on due date', '2027-01-15', { cancellation_effective_date: '2027-01-15' }),
    plan('Moved to cancellation', '2027-01-14', { cancellation_effective_date: '2027-01-15' }),
    plan('Skipped', '2027-01-01'),
    plan('Paid', '2027-01-02'),
    plan('Hidden plan', '2027-01-03', { state: 'hidden' }),
  ];
  const overrides = [
    occurrence('Moved in', anniversary, { moved_date: '2027-12-20' }),
    occurrence('Moved out', '2027-12-18', { moved_date: anniversary }),
    occurrence('Moved away from anniversary', '2027-12-19', { moved_date: '2027-12-20' }),
    occurrence('Moved to cancellation', '2027-01-14', { moved_date: '2027-01-15' }),
    occurrence('Skipped', '2027-01-01', { status: 'skipped' }),
    occurrence('Paid', '2027-01-02', { status: 'paid' }),
  ];
  const result = await verify({ readTracking: async () => ({ plans, overrides }) });
  assert.deepEqual(result.events.map(({ bill, date, nominalDate }) => [bill.name, date, nominalDate]), [
    ['Starts today', today, today],
    ['Last day', '2027-12-20', '2027-12-20'],
    ['Moved away from anniversary', '2027-12-20', '2027-12-19'],
    ['Moved in', '2027-12-20', anniversary],
  ]);
  const file = billCalendarFile(result.events, new Date('2026-12-21T18:00:00Z'));
  assert.equal(file.match(/BEGIN:VEVENT/g)?.length, 4);
  assert.match(file, /UID:Movedin-20271221@mintea.app\r\nDTSTAMP:[^\r]+\r\nDTSTART;VALUE=DATE:20271220/);
  assert.doesNotMatch(file, /DTSTART;VALUE=DATE:20271221|Cancelled on due date|Moved out|Hidden plan/);

  const leap = reminders('2028-02-29', [], { plans: [
    plan('Leap day', '2028-02-29'), plan('Clamped anniversary', '2029-02-28'),
  ], overrides: [] }, noHistory);
  assert.deepEqual(leap.map(({ bill }) => bill.id), ['Leap day']);
});

test('only current visible accounts contribute, and posted matches remove a reminder', async () => {
  const hidden = { ...cash, id: 'hidden', is_hidden: true };
  const retired = { ...cash, id: 'retired', merged_into_account_id: cash.id };
  const payment = { id: 'payment', date: today, amountCents: 1200, accountId: cash.id,
    currency: 'USD', payee: 'utility', normalizedName: 'utility' };
  const plans = [
    plan('Utility', '2026-12-23', { account_id: cash.id }),
    plan('Hidden name', today, { account_id: hidden.id }),
    plan('Retired name', today, { account_id: retired.id }),
    plan('Inaccessible name', today, { account_id: 'inaccessible' }),
    plan('Manual bill', today),
  ];
  let reads = 0;
  const result = await verify({
    readAccess: async () => ({ ...access, accounts: [cash, hidden, retired] }),
    readTracking: async () => ({ plans, overrides: [] }),
    readHistory: async (date, accounts) => {
      reads += 1;
      assert.equal(date, today);
      assert.deepEqual(accounts.map(({ id }) => id), [cash.id]);
      return { bills: [], payments: [payment] };
    },
  });
  assert.equal(reads, 2);
  assert.equal(result.excluded, 3);
  assert.deepEqual(result.events.map(({ bill }) => bill.id), ['Manual bill']);
});

test('calendar export follows a clipped month anchor, preserves a moved date, and stops at cancellation', async () => {
  const name = 'Subscription at month end';
  const plans = [plan(name, '2027-02-28', {
    cadence: 'monthly', classification: 'subscription', month_anchor_day: 31, cancellation_effective_date: '2027-04-30',
  })];
  const overrides = [occurrence(name, '2027-03-31', { moved_date: '2027-03-29' })];
  const { events } = await verify({ readTracking: async () => ({ plans, overrides }) });
  assert.deepEqual(events.map(({ date, nominalDate }) => [date, nominalDate]), [
    ['2027-02-28', '2027-02-28'], ['2027-03-29', '2027-03-31'],
  ]);
  const file = billCalendarFile(events, new Date('2026-12-21T18:00:00Z'));
  assert.match(file, /UID:Subscriptionatmonthend-20270331@mintea.app\r\nDTSTAMP:[^\r]+\r\nDTSTART;VALUE=DATE:20270329/);
  assert.doesNotMatch(file, /DTSTART;VALUE=DATE:20270430/);
});

test('calendar verification stops on changed profile, date, visibility, overrides, or posted matches', async () => {
  for (const change of [
    { userId: 'another-user' }, { householdId: 'another-household' }, { today: '2026-12-22' },
    { timezone: 'UTC' }, { accounts: [{ ...cash, visibility: 'private' }] }, { accounts: [] },
  ]) {
    let reads = 0;
    await assert.rejects(verify({ readAccess: async () => reads++ ? { ...access, ...change } : access }), /changed/);
  }

  for (const change of ['override', 'paid', 'cancelled', 'deleted']) {
    let reads = 0;
    const bill = plan('Verified bill', today);
    await assert.rejects(verify({
      readTracking: async () => {
        const first = reads++ === 0;
        return {
          plans: first ? [bill] : change === 'deleted' ? [] : change === 'cancelled'
            ? [{ ...bill, cancellation_effective_date: today, updated_at: 'later' }] : [bill],
          overrides: first || change === 'deleted' || change === 'cancelled' ? [] : [
            occurrence(bill.id, today, change === 'paid' ? { status: 'paid' } : { moved_date: '2026-12-22' }),
          ],
        };
      },
    }), /changed/, change);
  }

  let trackingReads = 0;
  await assert.rejects(verify({
    readTracking: async () => ({
      plans: [plan('Utility', today)],
      overrides: ++trackingReads < 3 ? [] : [occurrence('Utility', today, { status: 'paid' })],
    }),
  }), /changed/);

  let histories = 0;
  await assert.rejects(verify({
    readTracking: async () => ({ plans: [plan('Utility', '2026-12-23', { account_id: cash.id })], overrides: [] }),
    readHistory: async () => ({
      bills: [],
      payments: histories++ ? [{ id: 'payment', date: today, amountCents: 1200, accountId: cash.id,
        currency: 'USD', payee: 'utility', normalizedName: 'utility' }] : [],
    }),
  }), /changed/);
});

test('an incomplete or interrupted history fails without returning any file data', async () => {
  const bill = plan('Utility', today, { account_id: cash.id });
  const readTracking = async () => ({ plans: [bill], overrides: [] });
  await assert.rejects(verify({
    readTracking,
    readHistory: async () => { throw new Error('Payment history is too large to verify every calendar reminder.'); },
  }), /too large/);

  const controller = new AbortController();
  await assert.rejects(verify({
    signal: controller.signal,
    readTracking,
    readHistory: async () => { controller.abort(); return noHistory; },
  }), { name: 'AbortError' });
});

test('native signals need no throwIfAborted method to prepare or cancel a calendar', async () => {
  const signal = { aborted: false };
  assert.equal((await verify({ signal })).events.length, 1);
  await assert.rejects(verify({
    signal,
    readTracking: async () => {
      signal.aborted = true;
      return { plans: [], overrides: [] };
    },
  }), { name: 'AbortError' });
});
