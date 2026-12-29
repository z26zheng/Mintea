import assert from 'node:assert/strict';
import test from 'node:test';
import { addBillDays, annualSubscriptionReviewKey, billScheduleDates, buildRecurringWorkspace, canReviewBillPaymentMatch, collectBillPayments, previewBillSchedule, reviewOverdueBills, subscriptionAmountEvidence, subscriptionPriceChange, subscriptionReviewAgenda } from '../packages/core/src/domain/recurring.ts';
import { billCalendarFile, calendarReminders } from '../packages/core/src/domain/billCalendar.ts';
import { buildBillDueAlerts } from '../packages/core/src/domain/notifications.ts';
import { toIsoDateInTimeZone } from '../packages/core/src/domain/dates.ts';

const TODAY = '2026-12-21';

function plan(overrides = {}) {
  return {
    id: 'private-plan', household_id: 'family', user_id: 'member', account_id: 'checking',
    name: 'Hearth', currency: 'USD', amount_cents: 1500, cadence: 'monthly', anchor_date: '2026-12-23',
    state: 'tracked', source_payment_id: null, evidence_ids: [], ...overrides,
  };
}
function payment(overrides = {}) {
  return {
    id: 'posted-payment', date: '2026-12-21', amountCents: 1500, accountId: 'checking',
    currency: 'USD', payee: 'preferred-merchant', normalizedName: 'hearth', ...overrides,
  };
}
function suggested(overrides = {}) {
  return {
    id: 'suggested-pattern', name: 'Hearth', accountId: 'checking', accountName: 'Checking',
    categoryName: 'Streaming', categoryIcon: null, currency: 'USD', cadence: 'monthly',
    payments: [payment({ id: 'known-history', date: '2026-11-23' })],
    estimatedAmountCents: 1500, nextDate: '2026-12-23', amountChange: null, ...overrides,
  };
}
function workspace(overrides = {}) {
  return buildRecurringWorkspace({
    detected: [], plans: [plan()], overrides: [], ledger: [],
    accounts: [{ id: 'checking', name: 'Checking' }], today: TODAY, ...overrides,
  });
}

const billRevision = '2026-12-21T12:00:00Z';
const privateChecking = {
  id: 'checking', name: 'Checking', visibility: 'private', owner_user_id: 'member', household_id: 'family', currency: 'USD',
};
const reviewedPayment = {
  bill_id: 'private-plan', nominal_date: '2026-12-23', payment_id: 'posted-payment', payment_date: TODAY,
  amount_cents: 1500, plan_revision: billRevision, occurrence_revision: null, payment_revision: billRevision,
  payment_description: 'Payment', review_token: 'review-proof',
};

test('a single exact inferred debit can be confirmed from the real due date only on a private account', () => {
  const current = workspace({ plans: [plan({ updated_at: billRevision, cadence: 'once' })],
    reviewedPaymentMatches: [], ledger: [payment()], accounts: [privateChecking] });
  const event = current.events.find((item) => item.nominalDate === '2026-12-23');
  assert.equal(event.status, 'posted');
  assert.equal(event.date, TODAY);
  assert.equal(event.reviewedPaymentMatch, undefined);
  assert.equal(canReviewBillPaymentMatch(event, privateChecking), true);
  assert.equal(canReviewBillPaymentMatch({ ...event, amountCents: 1400 }, privateChecking), false);
  assert.equal(canReviewBillPaymentMatch({ ...event, status: 'paid' }, privateChecking), false);
  assert.equal(canReviewBillPaymentMatch({ ...event, override: { status: 'expected', moved_date: '2026-12-29' } }, privateChecking), false);
  assert.equal(canReviewBillPaymentMatch(event, { ...privateChecking, visibility: 'family' }), false);
});

test('one explicit payment settles its reviewed occurrence before inference, even without heuristic history', () => {
  const first = plan({ name: 'Reviewed bill', updated_at: billRevision, cadence: 'once' });
  const other = plan({ id: 'automatic-bill', updated_at: billRevision, cadence: 'once' });
  const inferred = suggested({ name: 'A separate estimate', payments: [payment()] });
  for (const ledger of [[], [payment()]]) {
    const current = workspace({ plans: [first, other], accounts: [privateChecking], ledger, detected: [inferred],
      reviewedPaymentMatches: [reviewedPayment] });
    const settled = current.events.find(({ paymentId }) => paymentId === reviewedPayment.payment_id);
    assert.equal(settled.bill.id, first.id);
    assert.equal(settled.status, 'posted');
    assert.equal(settled.nominalDate, reviewedPayment.nominal_date);
    assert.equal(settled.date, TODAY);
    assert.equal(settled.reviewedPaymentMatch, reviewedPayment);
    assert.equal(canReviewBillPaymentMatch(settled, privateChecking), true);
    assert.equal(current.events.filter(({ paymentId }) => paymentId === reviewedPayment.payment_id).length, 1);
    assert.ok(current.upcoming.some(({ bill }) => bill.id === other.id));
    assert.ok(!current.upcoming.some(({ bill }) => bill.id === first.id));
    assert.ok(!calendarReminders(current.events, TODAY, '2026-12-25').some(({ bill }) => bill.id === first.id));
  }
});

test('a reviewed source debit still identifies later payments for its renamed bill only', () => {
  const anchor = '2026-11-20';
  const following = '2026-12-20';
  const source = payment({ id: 'original-debit', date: anchor });
  const next = payment({ id: 'next-debit', date: following });
  const renamed = plan({ name: 'Apartment Internet', anchor_date: anchor, classification: 'bill', updated_at: billRevision,
    source_payment_id: source.id, evidence_ids: [source.id] });
  const inputs = { plans: [renamed], ledger: [source, next], accounts: [privateChecking] };
  const settled = (result) => result.events.find(({ bill, nominalDate }) => bill.id === renamed.id && nominalDate === following);
  assert.equal(settled(workspace(inputs)).paymentId, next.id);

  const unrelatedSource = payment({ id: 'other-source', date: '2026-10-20', payee: 'other-merchant', normalizedName: 'other organization' });
  const unrelated = plan({ id: 'unrelated-plan', name: 'Club Dues', anchor_date: following, classification: 'bill',
    source_payment_id: unrelatedSource.id, evidence_ids: [unrelatedSource.id, source.id] });
  const reviewed = { ...reviewedPayment, nominal_date: anchor, payment_date: anchor, payment_id: source.id };
  const estimate = suggested({ payeeKey: source.payee, payments: [next, source], nextDate: '2027-01-20' });
  for (const detected of [[], [estimate]]) {
    const current = workspace({ ...inputs, detected, plans: [renamed, unrelated], ledger: [...inputs.ledger, unrelatedSource],
      reviewedPaymentMatches: [reviewed] });
    assert.equal(settled(current).status, 'posted');
    assert.equal(settled(current).paymentId, next.id);
    assert.equal(current.events.filter(({ paymentId }) => paymentId === source.id).length, 1);
    const otherDue = current.events.find(({ bill, nominalDate }) => bill.id === unrelated.id && nominalDate === following);
    assert.equal(otherDue.status, 'expected');
    assert.equal(otherDue.hasPossibleMatch, undefined);
  }
});

test('a new match always leaves room to ignore the debit if the reader removes it', () => {
  const event = workspace({ plans: [plan({ cadence: 'once', updated_at: billRevision })], accounts: [privateChecking] }).events[0];
  const ignored = Array.from({ length: 20 }, (_, index) => String(index));
  const override = { status: 'expected', moved_date: null, ignored_payment_ids: ignored };
  for (const candidate of [event, { ...event, status: 'posted', paymentId: 'inferred' }]) {
    assert.equal(canReviewBillPaymentMatch({ ...candidate, override }, privateChecking), false);
    assert.equal(canReviewBillPaymentMatch({ ...candidate, override: {
      ...override, ignored_payment_ids: ignored.slice(0, -1),
    } }, privateChecking), true);
  }
});

test('moving a canceled renewal earlier cannot restore its bill, review or reminders', () => {
  const ending = plan({ classification: 'subscription', updated_at: billRevision, cancellation_effective_date: '2026-12-23' });
  const inputs = { accounts: [privateChecking], plans: [ending], overrides: [{
    bill_id: ending.id, nominal_date: ending.anchor_date, moved_date: '2026-12-22',
    status: 'expected', ignored_payment_ids: [], updated_at: billRevision,
  }] };
  const active = workspace({ ...inputs, plans: [{ ...ending, cancellation_effective_date: null }] });
  const event = active.upcoming[0];
  assert.equal(event.date, '2026-12-22');
  const stale = { ...event, bill: { ...event.bill, plan: ending } };
  assert.equal(canReviewBillPaymentMatch(stale, privateChecking), false);
  assert.deepEqual(buildBillDueAlerts([stale], TODAY, '2026-12-24'), []);
  assert.deepEqual(calendarReminders([stale], TODAY, '2026-12-24'), []);
  assert.equal(subscriptionReviewAgenda([stale.bill], [stale], TODAY, true).rows[0].next, undefined);
  for (const reviewedPaymentMatches of [[], [{ ...reviewedPayment, occurrence_revision: billRevision }]]) {
    const current = workspace({ ...inputs, reviewedPaymentMatches });
    assert.deepEqual(current.upcoming, []);
    assert.deepEqual(current.events, []);
    assert.deepEqual(current.totals, []);
  }
});

test('changed evidence cannot settle a reviewed due date and a removed match stays ignored', () => {
  const plans = [plan({ updated_at: billRevision, cadence: 'once' })];
  const baseline = { plans, accounts: [privateChecking], reviewedPaymentMatches: [reviewedPayment] };
  for (const changes of [
    { accounts: [{ ...privateChecking, visibility: 'family' }] },
    { accounts: [{ ...privateChecking, owner_user_id: 'another-member' }] },
    { plans: [{ ...plans[0], updated_at: '2026-12-21T13:00:00Z' }] },
    { reviewedPaymentMatches: [{ ...reviewedPayment, payment_date: '2026-12-14' }] },
    { ledger: [payment({ normalizedName: 'different vendor', amountCents: 1200 })] },
  ]) {
    const current = workspace({ ...baseline, ...changes });
    assert.ok(current.upcoming.some(({ nominalDate }) => nominalDate === reviewedPayment.nominal_date));
    assert.ok(!current.events.some(({ reviewedPaymentMatch }) => reviewedPaymentMatch));
  }
  const removed = workspace({ ...baseline, reviewedPaymentMatches: [], ledger: [payment()], overrides: [{
    bill_id: plans[0].id, nominal_date: reviewedPayment.nominal_date, status: 'expected', moved_date: null,
    ignored_payment_ids: [reviewedPayment.payment_id], updated_at: billRevision,
  }] });
  assert.equal(removed.events[0].status, 'expected');
  assert.equal(canReviewBillPaymentMatch(removed.events[0], privateChecking), true);
  assert.equal(removed.events[0].paymentId, undefined);
  assert.equal(canReviewBillPaymentMatch({ ...removed.events[0], bill: { ...removed.events[0].bill,
    plan: { ...plans[0], classification: 'subscription', source_payment_id: 'detected-origin' } } }, privateChecking), false);
});

test('an observed ledger revision retires stale confirmations in current events and older review choices', () => {
  const original = '2026-12-21T12:00:00.000001Z';
  const edited = '2026-12-21T12:00:00.000002Z';
  const current = { ...reviewedPayment, payment_revision: original };
  const older = { ...current, nominal_date: '2025-11-23', payment_date: '2025-11-23', payment_id: 'older-payment' };
  const baseline = { plans: [plan({ updated_at: billRevision, anchor_date: older.nominal_date })], accounts: [privateChecking],
    reviewedPaymentMatches: [current, older] };
  const activeEvent = (result) => result.events.find(({ nominalDate }) => nominalDate === current.nominal_date);

  const incomplete = workspace(baseline);
  assert.equal(activeEvent(incomplete).status, 'posted');
  assert.ok(!incomplete.events.some(({ nominalDate }) => nominalDate === older.nominal_date));

  const observed = workspace({ ...baseline, ledger: [payment({ updatedAt: original })] });
  assert.equal(activeEvent(observed).reviewedPaymentMatch, current);
  const changed = workspace({ ...baseline,
    ledger: [payment({ updatedAt: edited, payee: 'other-merchant', normalizedName: 'other vendor' })],
    paymentRevisions: new Map([[older.payment_id, edited]]) });
  assert.equal(activeEvent(changed).status, 'expected');
  assert.equal(activeEvent(changed).reviewedPaymentMatch, undefined);
  assert.equal(changed.upcoming.find(({ nominalDate }) => nominalDate === current.nominal_date)?.amountCents, 1500);
  assert.deepEqual(incomplete.reviewedPaymentMatches, [current, older]);
  assert.deepEqual(changed.reviewedPaymentMatches, []);

  const inferred = workspace({ ...baseline, ledger: [payment({ updatedAt: edited })] });
  assert.equal(activeEvent(inferred).status, 'posted');
  assert.equal(activeEvent(inferred).reviewedPaymentMatch, undefined);
  assert.deepEqual(inferred.reviewedPaymentMatches, [older]);
});

test('a manual schedule supports one-time and annual dates, including leap-day anchors', () => {
  assert.deepEqual(billScheduleDates(plan({ cadence: 'once' }), { start: '2026-12-21', end: '2028-01-01' }), ['2026-12-23']);
  const annual = plan({ cadence: 'annual', anchor_date: '2028-02-29' });
  assert.deepEqual(billScheduleDates(annual, { start: '2029-01-01', end: '2032-12-31' }), [
    '2029-02-28', '2030-02-28', '2031-02-28', '2032-02-29',
  ]);
});

test('explicit month anchors retain the first date, clip shorter months, and recover in leap years', () => {
  const feb = plan({ anchor_date: '2027-02-28', month_anchor_day: 31 });
  const range = { start: '2027-02-01', end: '2027-05-31' };
  assert.deepEqual(billScheduleDates(feb, range), ['2027-02-28', '2027-03-31', '2027-04-30', '2027-05-31']);
  assert.deepEqual(billScheduleDates({ ...feb, month_anchor_day: null }, range), [
    '2027-02-28', '2027-03-28', '2027-04-28', '2027-05-28',
  ]);
  assert.deepEqual(billScheduleDates({ ...feb, cadence: 'annual' }, { start: '2028-01-01', end: '2029-03-01' }), [
    '2028-02-29', '2029-02-28',
  ]);
  assert.deepEqual(billScheduleDates({ ...feb, cadence: 'quarterly', anchor_date: '2026-11-29', month_anchor_day: 30 }, {
    start: '2026-11-01', end: '2027-06-01',
  }), ['2026-11-29', '2027-02-28', '2027-05-30']);
});

test('a draft shows the actual first twelve months after a trial, including 53 weekly or 27 biweekly charges', () => {
  const draft = plan({ anchor_date: '2027-01-01', cadence: 'weekly', amount_cents: 999 });
  const preview = previewBillSchedule(draft, TODAY);
  assert.equal(preview.start, '2027-01-01');
  assert.equal(preview.end, '2027-12-31');
  assert.equal(preview.dates.length, 53);
  assert.equal(preview.dates.at(-1), '2027-12-31');
  assert.equal(preview.amountCents, 52947);
  assert.equal(previewBillSchedule({ ...draft, cadence: 'biweekly' }, TODAY).amountCents, 26973);
  assert.equal(previewBillSchedule({ ...draft, cadence: 'monthly' }, TODAY).amountCents, 11988);
  assert.equal(previewBillSchedule({ ...draft, cadence: 'quarterly' }, TODAY).amountCents, 3996);
});

test('a past anchor keeps the saved date rule and matches the unpaid subscription calendar', () => {
  const bill = plan({ classification: 'subscription', anchor_date: '2026-02-28', month_anchor_day: 31 });
  const preview = previewBillSchedule(bill, TODAY);
  const current = workspace({ plans: [bill] });
  const agenda = subscriptionReviewAgenda(current.bills, current.events, TODAY, true);
  assert.equal(preview.start, TODAY);
  assert.equal(preview.end, '2027-12-20');
  assert.deepEqual(preview.dates.slice(0, 4), ['2026-12-31', '2027-01-31', '2027-02-28', '2027-03-31']);
  assert.deepEqual(preview.dates, agenda.upcoming.map(({ date }) => date));
  assert.equal(preview.amountCents, agenda.totals[0].amountCents);
  const leap = previewBillSchedule(plan({ cadence: 'annual', anchor_date: '2028-02-29' }), TODAY);
  assert.deepEqual(leap.dates, ['2028-02-29']);
  assert.equal(leap.end, '2029-02-27');
});

test('incomplete, one-time and out-of-range drafts never display an annual cost', () => {
  for (const edit of [
    { cadence: 'once' }, { anchor_date: '2026-02-29' }, { anchor_date: '2026-11-' },
    { anchor_date: '9999-01-01' }, { amount_cents: 0 }, { amount_cents: 1.5 }, { amount_cents: 1_000_000_000_001 },
  ]) assert.equal(previewBillSchedule(plan(edit), TODAY), null);
  assert.equal(previewBillSchedule(plan(), 'not a date'), null);
});

test('moving and skipping one due date leaves later dates on the original schedule', () => {
  const current = workspace({
    overrides: [
      { bill_id: 'private-plan', nominal_date: '2026-12-23', moved_date: '2026-12-30', status: 'expected' },
      { bill_id: 'private-plan', nominal_date: '2027-01-23', moved_date: null, status: 'skipped' },
    ],
  });
  assert.deepEqual(current.upcoming.map(({ date, nominalDate }) => [date, nominalDate]), [['2026-12-30', '2026-12-23']]);
  assert.equal(current.events.find(({ nominalDate }) => nominalDate === '2027-01-23').status, 'skipped');
  assert.equal(current.events.find(({ nominalDate }) => nominalDate === '2027-02-23').status, 'expected');
});

test('a legacy USD payment at year end settles the January bill without matching a refund or transfer', () => {
  const today = '2027-01-01';
  const due = '2027-01-02';
  const bill = plan({ anchor_date: due, classification: 'subscription' });
  const accounts = [{ id: 'checking', name: 'Checking' }];
  const row = { id: 'legacy', account_id: 'checking', date: '2026-12-31', description: 'Hearth', currency: 'uSd', amount_cents: -1500 };
  const reference = { accounts, categories: [], groups: [], merchants: [] };
  const inputs = { today, accounts, plans: [bill] };
  const ledger = (amount) => collectBillPayments([
    { ...row, amount_cents: amount },
    { ...row, id: 'refund', amount_cents: 1500 },
    { ...row, id: 'transfer', transfer_pair_id: 'pair' },
    { ...row, id: 'foreign', currency: 'CAD' },
  ], reference, today);

  const paid = workspace({ ...inputs, ledger: ledger(-1500) });
  assert.deepEqual(paid.upcoming, []);
  const settled = paid.events.find(({ nominalDate }) => nominalDate === due);
  assert.deepEqual([settled.status, settled.date, settled.paymentId], ['posted', row.date, row.id]);

  const possible = workspace({ ...inputs, ledger: ledger(-1650) });
  assert.deepEqual(possible.totals, [{ currency: 'USD', amountCents: 1500 }]);
  assert.deepEqual(possible.upcoming[0].possiblePayments.map(({ id }) => id), [row.id]);
  assert.equal(subscriptionPriceChange(possible.tracked[0]), undefined, 'the write RPC still requires a canonical ledger code');
});

test('a unique unlinked occurrence replaces the estimate without taking its account or posted evidence', () => {
  const tracked = plan({ account_id: null, cadence: 'once' });
  const estimate = suggested();
  const model = workspace({ plans: [tracked], detected: [estimate] });
  assert.deepEqual(model.upcoming.map(({ bill, date, paymentId }) => [bill.id, date, paymentId]), [
    [tracked.id, tracked.anchor_date, undefined],
  ]);
  assert.deepEqual(model.totals, [{ currency: 'USD', amountCents: 1500 }]);
  assert.equal(model.tracked[0].accountId, '');
  assert.deepEqual(model.tracked[0].payments, []);
  assert.equal(model.suggestions[0].id, estimate.id, 'the estimate can still be managed explicitly');
  assert.equal(model.events.find(({ paymentId }) => paymentId === 'known-history').bill.id, estimate.id);
  assert.equal(model.events.find(({ date }) => date === '2027-01-23').bill.id, estimate.id);
});

test('a uniquely matched unlinked recurring plan removes its duplicate tracking suggestion', () => {
  const tracked = plan({ account_id: null });
  const estimate = suggested({ nextDate: '2026-12-24' });
  const model = workspace({ plans: [tracked], detected: [estimate] });
  assert.deepEqual(model.suggestions, []);
  assert.deepEqual(model.visible.map(({ id }) => id), [tracked.id]);
  assert.deepEqual(model.bills.map(({ id }) => id), [tracked.id]);
  assert.equal(model.events.find(({ paymentId }) => paymentId === 'known-history').bill.id, estimate.id);

  for (const separate of [
    { nextDate: '2026-12-30' }, { estimatedAmountCents: 1200 }, { cadence: 'weekly' }, { currency: 'CAD' },
  ]) {
    assert.deepEqual(workspace({ plans: [tracked], detected: [{ ...estimate, ...separate }] }).suggestions
      .map(({ id }) => id), [estimate.id]);
  }
});

test('marks, moves and cancellations govern the same occurrence instead of revealing its estimate', () => {
  const tracked = plan({ account_id: null, classification: 'subscription' });
  const inputs = { plans: [tracked], detected: [suggested()] };
  const mark = { bill_id: tracked.id, nominal_date: tracked.anchor_date };
  for (const status of ['paid', 'skipped']) {
    const marked = workspace({ ...inputs, overrides: [{ ...mark, status }] });
    assert.deepEqual(marked.upcoming, []);
    assert.equal(marked.events.find(({ bill, date }) => bill.id === tracked.id && date === tracked.anchor_date).status, status);
  }

  const canceled = workspace({ ...inputs, plans: [{ ...tracked, cancellation_effective_date: tracked.anchor_date }] });
  assert.deepEqual(canceled.upcoming, []);
  assert.ok(!canceled.events.some(({ date, status }) => date >= tracked.anchor_date && status === 'expected'));
  assert.equal(workspace(inputs).upcoming[0].bill.id, tracked.id);

  const movedDate = '2026-12-31';
  const moved = workspace({
    ...inputs,
    detected: [suggested({ nextDate: movedDate })],
    overrides: [{ ...mark, status: 'expected', moved_date: movedDate }],
  });
  assert.deepEqual(moved.upcoming.map(({ bill, nominalDate, date }) => [bill.id, nominalDate, date]), [
    [tracked.id, tracked.anchor_date, movedDate],
  ]);
  assert.deepEqual(moved.suggestions.map(({ id }) => id), ['suggested-pattern']);
});

test('an ambiguous estimate stays visible and cannot take priority over a second saved schedule', () => {
  const tracked = plan({ account_id: null });
  const estimate = suggested();
  const second = suggested({ id: 'another-estimate', accountId: 'second', nextDate: '2026-12-24' });
  const accounts = [{ id: 'checking', name: 'Checking' }, { id: 'second', name: 'Second' }];
  const bothEstimates = workspace({ plans: [tracked], detected: [estimate, second], accounts });
  assert.deepEqual(bothEstimates.upcoming.filter(({ hasPossibleScheduleOverlap }) => hasPossibleScheduleOverlap)
    .map(({ bill }) => bill.id), [estimate.id, second.id]);
  assert.deepEqual(bothEstimates.suggestions.map(({ id }) => id), [estimate.id, second.id]);
  assert.equal(bothEstimates.replacedEstimates.size, 0);
  assert.deepEqual(bothEstimates.totals, [{ currency: 'USD', amountCents: 4500, possibleOverlapCents: 3000 }]);

  const another = { ...tracked, id: 'another-plan', anchor_date: '2026-12-24' };
  const bothPlans = workspace({ plans: [tracked, another], detected: [estimate] });
  assert.equal(bothPlans.upcoming.length, 3);
  assert.deepEqual(bothPlans.totals, [{ currency: 'USD', amountCents: 4500, possibleOverlapCents: 1500 }]);
  assert.equal(bothPlans.upcoming.find(({ bill }) => bill.id === estimate.id).hasPossibleScheduleOverlap, true);
  assert.deepEqual(bothPlans.suggestions.map(({ id }) => id), [estimate.id]);

  const deliberatelyTracked = plan({
    id: 'linked-choice', source_payment_id: 'known-history', evidence_ids: ['known-history'],
  });
  const explicit = workspace({ plans: [tracked, deliberatelyTracked], detected: [estimate] });
  assert.deepEqual(explicit.upcoming.map(({ bill }) => bill.id).sort(), [deliberatelyTracked.id, tracked.id].sort());
});

test('one unambiguous posted outflow settles a matching manual due date without doubling the estimate', () => {
  const current = workspace({ detected: [suggested()], ledger: [payment()] });
  assert.equal(current.suggestions.length, 0);
  assert.deepEqual(current.upcoming, []);
  const due = current.events.find(({ nominalDate }) => nominalDate === '2026-12-23');
  assert.deepEqual([due.status, due.date, due.paymentId], ['posted', '2026-12-21', 'posted-payment']);

  const unrelated = workspace({ ledger: [
    payment({ accountId: 'another-account' }),
    payment({ currency: 'CAD' }),
    payment({ amountCents: 1600 }),
  ] });
  assert.equal(unrelated.upcoming.length, 1);
});

test('two plausible payments or two matching schedules leave the due dates unresolved', () => {
  const duplicatePayments = workspace({ ledger: [payment(), payment({ id: 'other-charge' })] });
  assert.equal(duplicatePayments.upcoming.length, 1);
  assert.deepEqual(duplicatePayments.upcoming[0].possiblePayments.map(({ id }) => id), ['posted-payment', 'other-charge']);
  const duplicatePlans = workspace({
    plans: [plan(), plan({ id: 'second-bill', anchor_date: '2026-12-22' })],
    ledger: [payment()],
  });
  assert.equal(duplicatePlans.upcoming.length, 2);
  assert.ok(duplicatePlans.upcoming.every((event) => !event.paymentId && event.possiblePayments[0].id === 'posted-payment'));
});

test('unavailable accounts remove linked schedules and cached evidence while keeping unlinked plans', () => {
  const hidden = { id: 'hidden', name: 'Hidden', is_hidden: true };
  const merged = { id: 'merged', name: 'Merged', merged_into_account_id: 'checking' };
  const deleted = { id: 'deleted', name: 'Deleted', deleted_at: '2026-12-20T00:00:00Z' };
  const unavailable = ['revoked', hidden.id, merged.id, deleted.id];
  const stale = unavailable.map((accountId) => suggested({ id: `guess-${accountId}`, accountId }));
  const current = workspace({
    accounts: [{ id: 'checking', name: 'Checking' }, hidden, merged, deleted],
    plans: [plan(), plan({ id: 'unlinked', account_id: null }), ...unavailable.map((accountId) =>
      plan({ id: `plan-${accountId}`, account_id: accountId }))],
    detected: stale,
    ledger: unavailable.map((accountId) => payment({ id: `charge-${accountId}`, accountId })),
  });
  assert.deepEqual(current.bills.map(({ id }) => id), ['private-plan', 'unlinked']);
  assert.deepEqual(current.upcoming.map(({ bill, status }) => [bill.id, status]), [
    ['private-plan', 'expected'], ['unlinked', 'expected'],
  ]);
  assert.deepEqual(current.totals, [{ currency: 'USD', amountCents: 3000 }]);
});

test('past-due review waits for the match window and verifies eligible account history', () => {
  const endOfMonth = plan({ anchor_date: '2027-01-31', currency: 'CAD' });
  const today = '2027-03-05';
  const current = workspace({
    plans: [endOfMonth],
    today,
    overrides: [{ bill_id: endOfMonth.id, nominal_date: '2027-01-31', status: 'paid', moved_date: null }],
  });
  const scope = new Set(['checking']);
  const start = '2026-11-05';
  assert.deepEqual(reviewOverdueBills(current.events, '2027-03-03', scope, start), []);
  assert.deepEqual(reviewOverdueBills(current.events, today, new Set(), start), []);
  assert.deepEqual(reviewOverdueBills(current.events, today, scope, null), []);
  assert.deepEqual(reviewOverdueBills(current.events, today, scope, '2027-02-27'), []);
  const nearDue = payment({ date: '2027-03-03', amountCents: 1550 });
  assert.deepEqual(reviewOverdueBills(current.events, today, scope, start, [nearDue])
    .map(({ date, bill }) => [date, bill.currency]), [['2027-02-28', 'CAD']]);
  assert.deepEqual(reviewOverdueBills(current.events, today, scope, start, [{ ...nearDue, currency: 'CAD' }]), []);
  assert.equal(reviewOverdueBills(current.events, today, scope, start, [{ ...nearDue, currency: 'CAD', amountCents: 200 }]).length, 1);
  assert.deepEqual(current.events.filter(({ date }) => date === '2027-03-31').map(({ date }) => date), ['2027-03-31']);
});

test('past-due recurring bills stay reviewable for 90 days unless settled, moved or canceled', () => {
  const today = '2026-12-21';
  const start = addBillDays(today, -120);
  const first = addBillDays(today, -90);
  const due = '2026-11-01';
  const scheduled = plan({ cadence: 'quarterly', anchor_date: due });
  const scope = new Set(['checking']);
  const read = (changes = {}) => workspace({ today, plans: [scheduled], ...changes });
  const dates = (events) => events.map(({ date }) => date);
  assert.deepEqual(dates(read().overdue), [due]);
  assert.deepEqual(dates(reviewOverdueBills(read().events, today, scope, start)), [due]);
  assert.deepEqual(reviewOverdueBills(read().events, today, scope, start, [payment({ date: due })]), []);
  assert.deepEqual(dates(read({ plans: [{ ...scheduled, anchor_date: first }] }).overdue), [first]);
  assert.deepEqual(read({ plans: [{ ...scheduled, anchor_date: addBillDays(first, -1) }] }).overdue, []);
  assert.deepEqual(read({ plans: [{ ...scheduled, account_id: 'unavailable' }] }).overdue, []);
  assert.deepEqual(read({ ledger: [payment({ date: due })] }).overdue, []);
  for (const status of ['paid', 'skipped']) {
    assert.deepEqual(read({ overrides: [{ bill_id: scheduled.id, nominal_date: due, status, moved_date: null }] }).overdue, []);
  }
  const moved = { bill_id: scheduled.id, nominal_date: due, status: 'expected', moved_date: '2026-10-01' };
  assert.deepEqual(dates(read({ overrides: [moved] }).overdue), [moved.moved_date]);
  const canceled = read({ overrides: [moved], plans: [{ ...scheduled, cancellation_effective_date: '2026-10-15' }] });
  assert.deepEqual(canceled.overdue, []);
  assert.deepEqual(reviewOverdueBills(canceled.events, today, scope, start), []);
});

test('review leaves canceled, moved, handled and ambiguously matched schedules out', () => {
  const today = '2026-12-21';
  const date = '2026-12-15';
  const plans = [
    plan({ id: 'ambiguous', anchor_date: date }),
    plan({ id: 'moved', anchor_date: date }),
    plan({ id: 'skipped', anchor_date: date }),
    plan({ id: 'paid', anchor_date: date }),
    plan({ id: 'canceled', anchor_date: date, cancellation_effective_date: date }),
    plan({ id: 'unlinked', anchor_date: date, account_id: null, currency: 'EUR' }),
  ];
  const overrides = [
    { bill_id: 'moved', nominal_date: date, status: 'expected', moved_date: '2026-12-22' },
    { bill_id: 'skipped', nominal_date: date, status: 'skipped', moved_date: null },
    { bill_id: 'paid', nominal_date: date, status: 'paid', moved_date: null },
  ];
  const ledger = [payment({ date }), payment({ id: 'another', date })];
  const current = workspace({ plans, today, overrides, ledger });
  assert.deepEqual(reviewOverdueBills(current.events, today, new Set(['checking']), '2026-09-01')
    .map(({ bill }) => [bill.id, bill.currency]), [['unlinked', 'EUR']]);
});

test('past-due review selects the latest eligible occurrence of the same schedule', () => {
  const first = '2026-12-07';
  const second = '2026-12-14';
  const scheduled = plan({ cadence: 'weekly', anchor_date: first });
  const scopes = new Set(['checking']);
  const review = (today, overrides = [], ledger = []) => reviewOverdueBills(
    workspace({ today, plans: [scheduled], overrides, ledger }).events, today, scopes, '2026-09-01',
  ).map(({ date }) => date);

  assert.deepEqual(review('2026-12-16'), [first]);
  assert.deepEqual(review('2026-12-20'), [second]);
  for (const status of ['paid', 'skipped']) {
    assert.deepEqual(review('2026-12-20', [
      { bill_id: scheduled.id, nominal_date: second, status, moved_date: null },
    ]), [first]);
  }
  assert.deepEqual(review('2026-12-20', [], [
    payment({ date: second }), payment({ id: 'another', date: second }),
  ]), [first]);
});

test('review grace ends at midnight on the household calendar', () => {
  const instant = new Date('2027-01-04T05:00:00Z');
  const current = workspace({ plans: [plan({ cadence: 'once', anchor_date: '2026-12-31' })], today: '2027-01-04' });
  const review = (timezone) => reviewOverdueBills(
    current.events, toIsoDateInTimeZone(instant, timezone), new Set(['checking']), '2026-09-01',
  );
  assert.equal(review('America/Los_Angeles').length, 0);
  assert.equal(review('America/New_York').length, 1);
});

test('a skipped bill date does not claim another tracked bill’s payment', () => {
  const current = workspace({
    plans: [plan(), plan({ id: 'active-plan', anchor_date: '2026-12-22' })],
    ledger: [payment()],
    overrides: [{ bill_id: 'private-plan', nominal_date: '2026-12-23', moved_date: null, status: 'skipped' }],
  });
  const posted = current.events.find((event) => event.paymentId === 'posted-payment');
  assert.equal(posted.bill.id, 'active-plan');
  assert.equal(posted.status, 'posted');
  assert.deepEqual(current.upcoming, []);
});

test('unresolved one-time bills remain overdue beyond the calendar history window', () => {
  const oldBill = plan({ cadence: 'once', anchor_date: '2024-12-31' });
  const current = workspace({ plans: [oldBill] });
  assert.deepEqual(current.overdue.map(({ date }) => date), ['2024-12-31']);
  assert.deepEqual(current.upcoming, []);
  const paid = workspace({ plans: [oldBill], overrides: [
    { bill_id: oldBill.id, nominal_date: oldBill.anchor_date, moved_date: null, status: 'paid' },
  ] });
  assert.deepEqual(paid.overdue, []);
  const moved = workspace({ plans: [{ ...oldBill, anchor_date: '2028-03-01' }], overrides: [
    { bill_id: oldBill.id, nominal_date: '2028-03-01', moved_date: '2024-12-31', status: 'expected' },
  ] });
  assert.deepEqual(moved.overdue.map(({ date }) => date), ['2024-12-31']);
});

test('rejecting a posted match reopens only that due date', () => {
  const current = workspace({
    ledger: [payment()],
    overrides: [{
      bill_id: 'private-plan', nominal_date: '2026-12-23', moved_date: null,
      status: 'expected', ignored_payment_ids: ['posted-payment'],
    }],
  });
  assert.deepEqual(current.upcoming.map(({ date, paymentId }) => [date, paymentId]), [
    ['2026-12-23', undefined],
  ]);
  assert.equal(current.events.find(({ nominalDate }) => nominalDate === '2027-01-23').status, 'expected');
});

test('tracking a detected bill keeps evidence, applies corrections, and finds a new observed price', () => {
  const history = payment({ id: 'known-history', date: '2026-11-23' });
  const newest = payment({ amountCents: 1900 });
  const current = workspace({
    plans: [plan({ name: 'Streaming plan', source_payment_id: history.id, evidence_ids: [history.id], cadence: 'biweekly' })],
    detected: [suggested({ payments: [newest, history] })],
    ledger: [newest, history],
  });
  assert.equal(current.suggestions.length, 0);
  const tracked = current.tracked[0];
  assert.deepEqual(tracked.amountChange, { previousCents: 1500, latestCents: 1900 });
  assert.equal(current.events.find(({ paymentId }) => paymentId === 'posted-payment').status, 'posted');
  assert.deepEqual(current.upcoming.map(({ date, amountCents }) => [date, amountCents]), [
    ['2027-01-06', 1500],
  ]);

  const accepted = workspace({
    plans: [plan({ amount_cents: 1900, source_payment_id: history.id, evidence_ids: [history.id], cadence: 'biweekly' })],
    detected: [suggested({ payments: [newest, history], amountChange: { previousCents: 1500, latestCents: 1900 } })],
    ledger: [newest, history],
  });
  assert.equal(accepted.tracked[0].amountChange, null);
  assert.equal(accepted.upcoming[0].amountCents, 1900);
});

test('dismissed evidence suppresses the estimate and paid or skipped dates do not add to the forecast', () => {
  const source = [suggested()];
  assert.equal(workspace({
    detected: source,
    plans: [plan({ state: 'dismissed', source_payment_id: 'known-history', evidence_ids: ['known-history'] })],
  }).upcoming.length, 0);
  assert.equal(workspace({ detected: source, plans: [] }).upcoming.length, 1);
  const paid = workspace({ overrides: [
    { bill_id: 'private-plan', nominal_date: '2026-12-23', moved_date: null, status: 'paid' },
  ] });
  assert.deepEqual(paid.totals, []);
  assert.equal(paid.events[0].status, 'paid');
});

test('the reminder file includes only unpaid tracked dates and safely escapes and folds names', () => {
  const current = workspace({
    detected: [suggested({ id: 'another-merchant', name: 'Untracked', accountId: 'card' })],
    plans: [plan({ name: 'Café, Club; \\' + 'é'.repeat(40) + '\nBEGIN:VEVENT' })],
    overrides: [
      { bill_id: 'private-plan', nominal_date: '2026-12-23', moved_date: '2026-12-24', status: 'expected' },
      { bill_id: 'private-plan', nominal_date: '2027-01-23', moved_date: null, status: 'paid' },
    ],
  });
  const calendar = billCalendarFile(current.events.filter(({ date }) => date <= '2027-01-31'), new Date('2026-12-21T12:00:00Z'));
  assert.match(calendar, /UID:private-plan-20261223@mintea.app/);
  assert.match(calendar, /DTSTART;VALUE=DATE:20261224/);
  assert.match(calendar, /DTSTAMP:20261221T120000Z/);
  assert.match(calendar, /TRIGGER:-P1D/);
  assert.doesNotMatch(calendar, /Untracked|20270123/);
  assert.equal(calendar.split('\r\n').filter((line) => line === 'BEGIN:VEVENT').length, 1);
  assert.ok(calendar.split('\r\n').every((line) => Buffer.byteLength(line, 'utf8') <= 75));
  assert.ok(calendar.replace(/\r\n /g, '').includes('Café\\, Club\\; \\\\'));
});

test('confirmed cancellation retains earlier dates and drops later predictions and reminders', () => {
  const subscribed = plan({
    classification: 'subscription', source_payment_id: 'known-history', evidence_ids: ['known-history'],
    cancellation_effective_date: '2027-01-23',
  });
  const current = workspace({
    plans: [subscribed],
    detected: [suggested()],
    overrides: [
      { bill_id: subscribed.id, nominal_date: '2026-11-23', moved_date: null, status: 'paid' },
      { bill_id: subscribed.id, nominal_date: '2027-01-23', moved_date: '2027-02-01', status: 'expected' },
    ],
  });
  assert.equal(current.suggestions.length, 0);
  assert.equal(current.events.find(({ nominalDate }) => nominalDate === '2026-11-23').status, 'paid');
  assert.deepEqual(current.events.filter(({ date, status }) => date >= TODAY && status === 'expected')
    .map(({ date }) => date), ['2026-12-23']);
  assert.doesNotMatch(billCalendarFile(current.events, new Date('2026-12-21T12:00:00Z')), /DTSTART;VALUE=DATE:20270/);

  const restored = workspace({ plans: [{ ...subscribed, cancellation_effective_date: null }], detected: [suggested()] });
  assert.equal(restored.events.find(({ nominalDate }) => nominalDate === '2027-01-23').status, 'expected');
});

test('a cancelled subscription does not resurface as an estimate after its original evidence ages out', () => {
  const current = workspace({
    plans: [plan({
      name: 'Family streaming', classification: 'subscription', anchor_date: '2026-11-23',
      source_payment_id: 'old-payment', evidence_ids: ['old-payment'],
      cancellation_effective_date: '2026-11-23', cancellation_payee_key: 'preferred-merchant',
    })],
    detected: [suggested({ payeeKey: 'preferred-merchant', estimatedAmountCents: 1699 })],
    ledger: [payment({ date: '2026-11-23', amountCents: 1699 })],
  });
  assert.deepEqual(current.suggestions, []);
  assert.deepEqual(current.upcoming, []);
  assert.equal(current.tracked[0].possibleChargesAfterCancellation?.payments[0].amountCents, 1699);
});

test('a charge matched to an active bill does not also flag a canceled subscription', () => {
  const current = workspace({
    plans: [plan({
      id: 'ended', classification: 'subscription', amount_cents: 1800,
      cancellation_effective_date: TODAY, cancellation_payee_key: 'preferred-merchant',
    }), plan()],
    ledger: [payment()],
  });
  assert.equal(current.tracked.find(({ id }) => id === 'ended').possibleChargesAfterCancellation, undefined);
  assert.equal(current.events.find(({ paymentId }) => paymentId === 'posted-payment').bill.id, 'private-plan');
});

test('a subscription cannot reuse evidence from a different payment account or currency', () => {
  const history = payment({ id: 'former-source', date: '2026-11-23' });
  const candidate = payment({ id: 'merchant-charge', currency: 'CAD', normalizedName: 'different merchant label' });
  const subscription = plan({
    name: 'Renamed subscription', classification: 'subscription', currency: 'CAD',
    source_payment_id: history.id, evidence_ids: [history.id],
  });
  const current = workspace({ plans: [subscription], ledger: [history, candidate] });
  assert.deepEqual(current.tracked[0].payments, []);
  assert.equal(current.tracked[0].payeeKey, undefined);
  assert.equal(current.upcoming[0].paymentId, undefined);

  const changedAccount = workspace({
    plans: [{ ...subscription, currency: history.currency, account_id: 'credit' }], ledger: [history],
    accounts: [{ id: 'checking', name: 'Checking' }, { id: 'credit', name: 'Credit card' }],
  });
  assert.deepEqual(changedAccount.tracked[0].payments, []);

  const canceled = workspace({
    plans: [{ ...subscription, cancellation_effective_date: TODAY }], ledger: [history, candidate],
  });
  assert.equal(canceled.tracked[0].possibleChargesAfterCancellation, undefined);
});

test('a later charge does not flag either canceled subscription when both could explain it', () => {
  const first = plan({
    id: 'first', classification: 'subscription', cancellation_effective_date: TODAY,
    cancellation_payee_key: 'preferred-merchant',
  });
  const second = { ...first, id: 'second', amount_cents: 1800, anchor_date: '2026-12-25' };
  const charge = payment();
  const ambiguous = workspace({ plans: [first, second], ledger: [charge] });
  assert.deepEqual(ambiguous.tracked.map(({ possibleChargesAfterCancellation }) => possibleChargesAfterCancellation), [undefined, undefined]);
  const distinct = workspace({ plans: [first, { ...second, anchor_date: '2026-12-30' }], ledger: [charge] });
  assert.equal(distinct.tracked[0].possibleChargesAfterCancellation?.payments[0].id, charge.id);
  assert.equal(distinct.tracked[1].possibleChargesAfterCancellation, undefined);
});

test('separate post-cancellation charges stay reviewable with a bounded newest-first list', () => {
  const canceled = plan({ classification: 'subscription', cadence: 'weekly', anchor_date: '2026-08-21',
    cancellation_effective_date: '2026-09-04', cancellation_payee_key: 'preferred-merchant' });
  const posted = Array.from({ length: 13 }, (_, index) => payment({
    id: `charge-${index}`, date: addBillDays('2026-09-04', index * 7),
  }));
  const recurring = workspace({ plans: [canceled], ledger: posted });
  const result = subscriptionReviewAgenda(recurring.bills, recurring.events, TODAY, true);
  assert.deepEqual(result.review[0].reasons, ['later-charge']);
  const later = result.review[0].bill.possibleChargesAfterCancellation;
  assert.equal(later.count, posted.length);
  assert.deepEqual(later.payments.map(({ id }) => id), posted.slice(1).reverse().map(({ id }) => id));
  assert.deepEqual(result.upcoming, []);
});

test('several distinct payments on one canceled due date remain possible charges once each', () => {
  const canceled = plan({ classification: 'subscription', cancellation_effective_date: TODAY });
  const first = payment({ id: 'first' });
  const second = payment({ id: 'second' });
  const current = workspace({ plans: [canceled], ledger: [first, second, first,
    payment({ id: 'before-cancellation', date: '2026-12-20' }),
    payment({ id: 'future', date: '2026-12-22' }),
    payment({ id: 'other-account', accountId: 'other' }),
    payment({ id: 'other-currency', currency: 'CAD' }),
  ], accounts: [privateChecking, { id: 'other', name: 'Another account' }] });
  const result = subscriptionReviewAgenda(current.bills, current.events, TODAY, true);
  assert.deepEqual(result.review.map(({ reasons }) => reasons), [['later-charge']]);
  const { count, payments } = result.review[0].bill.possibleChargesAfterCancellation;
  assert.equal(count, 2);
  assert.deepEqual(payments.map(({ id }) => id), ['first', 'second']);
  assert.deepEqual(result.upcoming, []);
});

test('post-cancellation review leaves charges belonging to separate detected schedules out of its list', () => {
  const canceled = plan({ classification: 'subscription', cancellation_effective_date: TODAY });
  const assigned = payment({ id: 'weekly-charge' });
  const unassigned = payment({ id: 'unassigned-charge' });
  const source = payment({ id: 'previous-weekly-charge', date: '2026-12-14' });
  const weekly = suggested({ id: 'weekly', cadence: 'weekly', nextDate: '2026-12-28', payments: [assigned, source] });
  const weeklyPlan = plan({ id: 'weekly-plan', classification: 'subscription', cadence: 'weekly', anchor_date: weekly.nextDate,
    source_payment_id: source.id, evidence_ids: [source.id] });
  const input = { ledger: [assigned, unassigned, source], detected: [weekly] };
  for (const plans of [[canceled], [canceled, weeklyPlan], [canceled, { ...weeklyPlan, state: 'dismissed' }]]) {
    const current = workspace({ ...input, plans });
    assert.equal(current.suggestions.length, plans.length === 1 ? 1 : 0);
    const later = current.tracked.find(({ id }) => id === canceled.id).possibleChargesAfterCancellation;
    assert.equal(later.count, 1);
    assert.deepEqual(later.payments.map(({ id }) => id), [unassigned.id]);
  }
  const withoutStream = workspace({ ...input, plans: [canceled], detected: [] });
  assert.equal(withoutStream.tracked[0].possibleChargesAfterCancellation.count, 2);

  const ownStream = suggested({ payments: [assigned] });
  const ownCharge = workspace({ ...input, plans: [canceled], detected: [ownStream] });
  assert.equal(ownCharge.suggestions.length, 0);
  assert.deepEqual(ownCharge.tracked[0].possibleChargesAfterCancellation.payments.map(({ id }) => id), [unassigned.id, assigned.id]);
});

test('another plausible or recorded bill can withhold a same-day canceled charge', () => {
  const canceled = plan({ id: 'ended', classification: 'subscription', cancellation_effective_date: TODAY });
  const active = plan({ classification: 'subscription', amount_cents: 1400 });
  const [charge, expected] = [payment(), payment({ id: 'exact-active-charge', amountCents: 1400 })];
  const alternatives = [
    { plans: [canceled, active], ledger: [charge, expected] },
    { plans: [canceled, { ...active, anchor_date: '2027-01-20', evidence_ids: [charge.id] }], ledger: [charge] },
    { plans: [canceled, { ...active, amount_cents: charge.amountCents, anchor_date: '2026-12-15', cadence: 'once', updated_at: billRevision }],
      ledger: [charge], reviewedPaymentMatches: [{ ...reviewedPayment, nominal_date: '2026-12-15' }] },
  ];
  for (const input of alternatives) {
    const current = workspace({ ...input, accounts: [privateChecking] });
    assert.equal(current.tracked.find(({ id }) => id === canceled.id).possibleChargesAfterCancellation, undefined);
  }
});

test('canceled charge checks require an eligible account and visible posted expenses', () => {
  const canceled = plan({ classification: 'subscription', cancellation_effective_date: TODAY });
  const charge = payment();
  for (const account of [
    { ...privateChecking, is_hidden: true },
    { ...privateChecking, household_id: 'other-household' },
    { ...privateChecking, owner_user_id: 'other-member' },
  ]) {
    assert.equal(workspace({ plans: [canceled], ledger: [charge], accounts: [account] })
      .tracked[0]?.possibleChargesAfterCancellation, undefined);
  }
  const row = { id: charge.id, date: charge.date, account_id: charge.accountId, amount_cents: -charge.amountCents,
    currency: charge.currency, description: 'Hearth', original_description: 'Hearth' };
  for (const excluded of [{ is_pending: true }, { is_hidden: true }, { deleted_at: TODAY }, { transfer_pair_id: 'transfer' }]) {
    const ledger = collectBillPayments([{ ...row, ...excluded }], { accounts: [privateChecking], merchants: [], categories: [], groups: [] }, TODAY);
    assert.equal(workspace({ plans: [canceled], ledger, accounts: [privateChecking] }).tracked[0].possibleChargesAfterCancellation, undefined);
  }
});

test('a uniquely attributable charge above twice the scheduled price is a read-only review', () => {
  const subscription = plan({ classification: 'subscription' });
  const extreme = payment({ amountCents: 3001 });
  const current = workspace({ plans: [subscription], ledger: [extreme] });
  const bill = current.tracked[0];
  const result = subscriptionReviewAgenda(current.bills, current.events, TODAY, true);
  assert.deepEqual(result.review.map(({ reasons }) => reasons), [['unusual-charge']]);
  assert.deepEqual(bill.possibleUnusualCharge, { id: extreme.id, date: extreme.date, amountCents: 3001, scheduledAmountCents: 1500 });
  assert.equal(subscriptionAmountEvidence(bill, extreme.amountCents), undefined);
  assert.equal(subscriptionAmountEvidence({ ...bill, possiblePriceChange: extreme }, extreme.amountCents), undefined);
  assert.equal(current.upcoming[0].amountCents, 1500);
  assert.equal(current.upcoming[0].possiblePayments, undefined);
  assert.deepEqual(subscriptionReviewAgenda(current.bills, current.events, TODAY, false).review, []);

  const boundary = workspace({ plans: [subscription], ledger: [{ ...extreme, amountCents: 3000 }] });
  assert.equal(boundary.tracked[0].possibleUnusualCharge, undefined);
  assert.equal(subscriptionAmountEvidence(boundary.tracked[0], 3000)?.id, extreme.id);
});

test('a posted high charge linked by detection still gives read-only review for its scheduled amount', () => {
  const source = payment({ id: 'previous-charge', date: '2026-11-23' });
  const extreme = payment({ id: 'linked-high-charge', amountCents: 4000 });
  const subscription = plan({ classification: 'subscription', source_payment_id: source.id, evidence_ids: [source.id] });
  const detected = [suggested({ payments: [extreme, source], nextDate: '2027-01-23', estimatedAmountCents: 4000 })];
  const input = { plans: [subscription], detected, ledger: [extreme, source], accounts: [privateChecking] };
  const current = workspace(input);
  const bill = current.tracked[0];
  const posted = current.events.find(({ paymentId }) => paymentId === extreme.id);
  assert.equal(posted?.status, 'posted');
  assert.deepEqual(bill.possibleUnusualCharge, {
    id: extreme.id, date: extreme.date, amountCents: 4000, scheduledAmountCents: 1500,
  });
  assert.equal(subscriptionAmountEvidence(bill, extreme.amountCents), undefined);
  const agenda = subscriptionReviewAgenda(current.bills, current.events, TODAY, true);
  assert.deepEqual(agenda.review.map(({ reasons }) => reasons), [['unusual-charge']]);
  assert.equal(agenda.upcoming[0].amountCents, 1500);
  assert.deepEqual(subscriptionReviewAgenda(current.bills, current.events, TODAY, false).review, []);

  const withSavedCharge = { ...subscription, evidence_ids: [source.id, extreme.id] };
  assert.equal(workspace({ ...input, plans: [withSavedCharge] }).tracked[0].possibleUnusualCharge?.id, extreme.id);
  for (const variation of [
    { plans: [subscription, plan({ id: 'competing', classification: 'subscription', amount_cents: 3500 })] },
    { plans: [subscription, plan({ id: 'another-owner', anchor_date: '2027-02-23', evidence_ids: [extreme.id] })] },
    { ledger: [extreme, extreme, source] },
    { ledger: [extreme, payment({ id: 'extra-charge', amountCents: 3900 }), source] },
    { ledger: [{ ...extreme, currency: 'CAD' }, source] },
    { ledger: [{ ...extreme, splitParent: true }, source] },
    { ledger: [{ ...extreme, date: '2026-12-22' }, source] },
    { ledger: [source] },
    { accounts: [{ ...privateChecking, is_hidden: true }] },
    { accounts: [{ ...privateChecking, owner_user_id: 'other-member' }] },
  ]) {
    const review = workspace({ ...input, ...variation }).tracked.find(({ id }) => id === subscription.id);
    assert.equal(review?.possibleUnusualCharge, undefined);
  }
});

test('a separate detected charge stream does not warn on a cheaper manual subscription', () => {
  const subscription = plan({ classification: 'subscription' });
  const separateCharge = payment({ id: 'separate-charge', amountCents: 4500 });
  const earlierCharge = payment({ id: 'earlier-charge', amountCents: 4500, date: '2026-11-21' });
  const separate = suggested({ payments: [separateCharge, earlierCharge], nextDate: '2027-01-21', estimatedAmountCents: 4500 });
  const input = { plans: [subscription], ledger: [separateCharge, earlierCharge] };
  const current = workspace({ ...input, detected: [separate] });
  assert.equal(current.suggestions[0].id, separate.id);
  assert.equal(current.tracked[0].possibleUnusualCharge, undefined);
  assert.equal(current.upcoming[0].amountCents, 1500);
  assert.ok(current.events.some(({ bill, paymentId }) => bill.id === separate.id && paymentId === separateCharge.id));
  assert.equal(workspace(input).tracked[0].possibleUnusualCharge?.id, separateCharge.id);
  const other = payment({ id: 'unassigned-charge', amountCents: 4000 });
  const withUnassigned = workspace({ ...input, detected: [separate], ledger: [...input.ledger, other] });
  assert.equal(withUnassigned.tracked[0].possibleUnusualCharge?.id, other.id);
});

test('a detected debit stays with its tracked stream before that plan’s first due date', () => {
  const manual = plan({ classification: 'subscription' });
  const assigned = payment({ id: 'higher-stream-debit', amountCents: 4500 });
  const source = payment({ id: 'higher-stream-source', amountCents: 4500, date: '2026-11-21' });
  const estimate = suggested({ payments: [assigned, source], nextDate: '2027-01-21', estimatedAmountCents: 4500 });
  const matched = plan({ id: 'higher-priced-plan', classification: 'subscription', amount_cents: 4500, anchor_date: estimate.nextDate,
    source_payment_id: source.id, evidence_ids: [source.id] });
  const input = { plans: [manual, matched], detected: [estimate], ledger: [assigned, source] };
  const current = workspace(input);
  assert.equal(current.suggestions.length, 0);
  assert.ok(current.tracked.find(({ id }) => id === matched.id).payments.some(({ id }) => id === assigned.id));
  assert.ok(!current.events.some(({ paymentId }) => paymentId === assigned.id));
  assert.equal(current.tracked.find(({ id }) => id === manual.id).possibleUnusualCharge, undefined);

  const unassigned = payment({ id: 'unassigned-debit', amountCents: 4000 });
  const withUnassigned = workspace({ ...input, ledger: [...input.ledger, unassigned] });
  assert.equal(withUnassigned.tracked.find(({ id }) => id === manual.id).possibleUnusualCharge?.id, unassigned.id);
  const withoutAttribution = workspace({ ...input, detected: [] });
  assert.equal(withoutAttribution.tracked.find(({ id }) => id === manual.id).possibleUnusualCharge?.id, assigned.id);
});

test('two detected owners withhold a linked unusual-charge warning', () => {
  const extreme = payment({ id: 'ambiguous-debit', amountCents: 4500 });
  const firstSource = payment({ id: 'first-source', date: '2026-11-23' });
  const secondSource = payment({ id: 'second-source', date: '2026-11-21', amountCents: 4500 });
  const target = plan({ classification: 'subscription', source_payment_id: firstSource.id, evidence_ids: [firstSource.id] });
  const other = plan({ id: 'other', classification: 'subscription', amount_cents: 4500, anchor_date: '2027-01-21',
    source_payment_id: secondSource.id, evidence_ids: [secondSource.id] });
  const first = suggested({ payments: [extreme, firstSource], nextDate: '2027-01-23', estimatedAmountCents: 4500 });
  const second = suggested({ id: 'other-stream', payments: [extreme, secondSource], nextDate: other.anchor_date, estimatedAmountCents: 4500 });
  const input = { plans: [target, other], ledger: [extreme, firstSource, secondSource] };
  const ambiguous = workspace({ ...input, detected: [first, second] });
  assert.equal(ambiguous.tracked.find(({ id }) => id === target.id).possibleUnusualCharge, undefined);
  const assigned = workspace({ ...input, detected: [first] });
  assert.equal(assigned.tracked.find(({ id }) => id === target.id).possibleUnusualCharge?.id, extreme.id);
});

test('a current reviewed owner reserves a debit from both alerts until its evidence changes', () => {
  const charge = payment({ amountCents: 4500 });
  const confirmed = plan({ id: 'confirmed-bill', cadence: 'once', amount_cents: charge.amountCents,
    anchor_date: '2026-12-15', updated_at: billRevision });
  const match = { ...reviewedPayment, bill_id: confirmed.id, nominal_date: confirmed.anchor_date, amount_cents: charge.amountCents };
  const active = plan({ classification: 'subscription' });
  const canceled = { ...active, amount_cents: charge.amountCents, cancellation_effective_date: TODAY };
  for (const subscription of [active, canceled]) {
    const input = { plans: [subscription, confirmed], accounts: [privateChecking], ledger: [charge], reviewedPaymentMatches: [match] };
    const current = workspace(input);
    assert.equal(current.events.find(({ paymentId }) => paymentId === charge.id).reviewedPaymentMatch, match);
    assert.equal(current.tracked[0].possibleUnusualCharge, undefined);
    assert.equal(current.tracked[0].possibleChargesAfterCancellation, undefined);
    const revised = workspace({ ...input, paymentRevisions: new Map([[charge.id, '2026-12-21T13:00:00Z']]) });
    const review = revised.tracked[0];
    assert.equal((review.possibleUnusualCharge ?? review.possibleChargesAfterCancellation?.payments[0])?.id, charge.id);
  }
});

test('unusually high charges need current, unambiguous and unassigned posted evidence', () => {
  const subscription = plan({ classification: 'subscription' });
  const extreme = payment({ amountCents: 3001 });
  for (const [plans, ledger] of [
    [[subscription, { ...subscription, id: 'other-active', amount_cents: 3001 }], [extreme]],
    [[subscription, { ...subscription, id: 'other-unusual' }], [extreme]],
    [[subscription, { ...subscription, id: 'other-canceled', amount_cents: 3001, cancellation_effective_date: TODAY }], [extreme]],
    [[{ ...subscription, evidence_ids: [extreme.id] }], [extreme]],
    [[subscription], [extreme, payment({ id: 'other-extreme', amountCents: 4500 })]],
    [[subscription], [extreme, payment({ id: 'exact' })]],
    [[subscription], [{ ...extreme, currency: 'CAD' }]],
    [[subscription], [{ ...extreme, date: '2026-12-15' }]],
    [[subscription], [{ ...extreme, date: '2026-12-22' }]],
    [[subscription], [{ ...extreme, splitParent: true }]],
    [[subscription], [{ ...extreme, normalizedName: 'other payee' }]],
  ]) {
    assert.equal(workspace({ plans, ledger }).tracked.find(({ id }) => id === subscription.id).possibleUnusualCharge, undefined);
  }
});

test('subscription review flags a nearby renewal, highlights a changed charge, and totals active schedules by currency', async () => {
  const { annualSubscriptionTotals, renewalReviewDue } = await import('../packages/core/src/domain/recurring.ts');
  const first = plan({ classification: 'subscription', review_renewal: true, anchor_date: '2026-11-23' });
  const current = workspace({
    plans: [first, plan({ id: 'cad', currency: 'CAD', cadence: 'annual', classification: 'subscription' }),
      plan({ id: 'ended', classification: 'subscription', cancellation_effective_date: '2026-12-21' })],
    ledger: [payment({ date: '2026-11-23', amountCents: 1525 })],
  });
  const bill = current.tracked.find(({ id }) => id === first.id);
  assert.equal(renewalReviewDue(bill, TODAY), true);
  assert.equal(bill.amountChange, null);
  assert.equal(bill.possiblePriceChange?.amountCents, 1525);
  assert.deepEqual(annualSubscriptionTotals(current.bills), [
    { currency: 'CAD', amountCents: 1500 }, { currency: 'USD', amountCents: 18000 },
  ]);
  assert.equal(renewalReviewDue({
    ...bill, plan: { ...first, reviewed_renewal_date: '2026-12-23' },
  }, TODAY), false);
});

test('a manual subscription with a changed charge stays due until its scheduled amount is updated', () => {
  const subscription = plan({ classification: 'subscription', review_renewal: true });
  const charge = payment({ amountCents: 2999 });
  const input = { detected: [suggested({ estimatedAmountCents: 2999, payments: [charge] })], ledger: [charge] };
  const review = workspace({ ...input, plans: [subscription] });
  const [event] = review.upcoming;
  assert.equal(event.nominalDate, '2026-12-23');
  assert.equal(event.amountCents, 1500);
  assert.equal(event.paymentId, undefined);
  assert.equal(event.possiblePayments[0].id, charge.id);
  assert.equal(event.bill.possiblePriceChange?.amountCents, 2999);
  assert.equal(event.bill.amountChange, null);
  assert.deepEqual(review.tracked[0].payments, []);
  assert.deepEqual(review.suggestions, []);
  const accepted = workspace({ ...input, plans: [{ ...subscription, amount_cents: charge.amountCents }] });
  assert.deepEqual(accepted.upcoming, []);
  assert.equal(accepted.events[0].paymentId, charge.id);
});

test('provider-marked transfers cannot suggest or obscure a subscription price change', () => {
  const subscription = plan({ classification: 'subscription' });
  const history = payment({ id: 'known-history', date: '2026-11-23' });
  const estimate = suggested({ payments: [payment({ id: 'transfer', amountCents: 1900 }), history] });
  const detectedPlan = { ...subscription, source_payment_id: history.id, evidence_ids: [history.id] };
  const row = { id: 'transfer', date: TODAY, account_id: 'checking', amount_cents: -1900,
    currency: 'USD', description: 'Hearth' };
  const reference = { accounts: [privateChecking], merchants: [], categories: [], groups: [] };
  for (const plaidCategory of [
    { primary: 'TRANSFER_IN' },
    { primary: 'TRANSFER_OUT' },
    { primary: 'LOAN_PAYMENTS', detailed: 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT' },
  ]) {
    const [transfer] = collectBillPayments([{ ...row, plaid_category: plaidCategory }], reference, TODAY);
    for (const inputs of [{ plans: [subscription] }, { plans: [detectedPlan], detected: [estimate] }]) {
      const result = workspace({ ...inputs, ledger: [history, transfer] });
      assert.equal(subscriptionPriceChange(result.tracked[0]), undefined);
      assert.ok(result.tracked[0].payments.every(({ id }) => id !== transfer.id));
      const renewal = result.events.find(({ nominalDate }) => nominalDate === subscription.anchor_date);
      assert.equal(renewal.status, 'expected');
      assert.equal(renewal.hasPossibleMatch, undefined);
    }
    const genuine = payment({ id: 'purchase', amountCents: 1700 });
    const aroundRenewal = workspace({ plans: [subscription], ledger: [transfer, genuine] });
    assert.equal(subscriptionPriceChange(aroundRenewal.tracked[0])?.payment.id, genuine.id);
    const exactTransfer = { ...transfer, amountCents: subscription.amount_cents };
    const unpaid = workspace({ plans: [subscription], ledger: [exactTransfer] });
    assert.equal(unpaid.events[0].status, 'expected');
  }

  const [loan] = collectBillPayments([
    { ...row, plaid_category: { primary: 'LOAN_PAYMENTS', detailed: 'LOAN_PAYMENTS_CAR_PAYMENT' } },
  ], reference, TODAY);
  const ordinaryBill = plan({ classification: 'bill', amount_cents: 1900 });
  const paid = workspace({ plans: [ordinaryBill], ledger: [loan] });
  assert.equal(paid.events[0].paymentId, loan.id);
});

test('a provider transfer nearby does not suppress an overdue subscription', () => {
  const subscription = plan({ classification: 'subscription', anchor_date: '2026-12-10' });
  const { events } = workspace({ plans: [subscription] });
  const nearby = payment({ date: '2026-12-11' });
  const review = (debit) => reviewOverdueBills(events, TODAY, new Set(['checking']), '2026-11-01', [debit]);
  assert.deepEqual(review(nearby), []);
  assert.deepEqual(review({ ...nearby, providerTransfer: true }).map(({ date }) => date), [subscription.anchor_date]);
});

test('an exact charge settles its own subscription before another can claim it as a price change', () => {
  const first = plan({ classification: 'subscription' });
  const second = { ...first, id: 'second', amount_cents: 2999 };
  const charge = payment({ amountCents: second.amount_cents });
  const current = workspace({ plans: [first, second], ledger: [charge] });
  assert.equal(current.events.find(({ paymentId }) => paymentId === charge.id)?.bill.id, second.id);
  assert.equal(current.upcoming[0]?.bill.id, first.id);
  assert.equal(current.upcoming[0]?.hasPossibleMatch, undefined);
  const ambiguous = workspace({ plans: [first, { ...first, id: 'competing', amount_cents: 1799 }], ledger: [charge] });
  assert.ok(ambiguous.upcoming.every(({ hasPossibleMatch, bill }) => hasPossibleMatch && !bill.possiblePriceChange));
});

test('adopting a manual subscription price preserves previous posted matches and current forecasts', () => {
  const subscription = plan({ classification: 'subscription', anchor_date: '2026-03-19' });
  const march = payment({ id: 'march', date: '2026-03-19' });
  const april = payment({ id: 'april', date: '2026-04-19' });
  const may = payment({ id: 'may', date: '2026-05-17', amountCents: 2000 });
  const input = { today: '2026-05-18', ledger: [march, april, may] };
  const before = workspace({ ...input, plans: [subscription] });
  assert.deepEqual(subscriptionAmountEvidence(before.tracked[0], 2000), {
    id: may.id, date: may.date, amountCents: may.amountCents, nominalDate: '2026-05-19', dueDate: '2026-05-19',
  });
  assert.deepEqual(before.events.slice(0, 3).map(({ status }) => status), ['posted', 'posted', 'expected']);
  assert.equal(before.upcoming[0].nominalDate, '2026-05-19');

  const adopted = { ...subscription, amount_cents: 2000,
    subscription_price_history: [{ before: '2026-05-19', amount_cents: 1500 }] };
  const after = workspace({ ...input, plans: [adopted] });
  assert.deepEqual(after.events.slice(0, 4).map(({ nominalDate, status, amountCents, paymentId }) =>
    [nominalDate, status, amountCents, paymentId]), [
    ['2026-03-19', 'posted', 1500, 'march'],
    ['2026-04-19', 'posted', 1500, 'april'],
    ['2026-05-19', 'posted', 2000, 'may'],
    ['2026-06-19', 'expected', 2000, undefined],
  ]);
  assert.deepEqual(after.upcoming, []);
  assert.deepEqual(buildBillDueAlerts(after.events, input.today, '2026-05-21'), []);
  assert.deepEqual(calendarReminders(after.events, input.today, '2026-06-20').map(({ date, amountCents }) =>
    [date, amountCents]), [['2026-06-19', 2000]]);

  const lost = workspace({ ...input, plans: [adopted], ledger: [march, april] });
  assert.equal(subscriptionPriceChange(lost.tracked[0]), undefined);
  assert.equal(lost.upcoming[0].amountCents, 2000);
  assert.equal(lost.upcoming[0].nominalDate, '2026-05-19');
  assert.equal(buildBillDueAlerts(lost.events, input.today, '2026-05-21')[0].details.amountCents, 2000);

  const largerEdit = workspace({
    ...input, plans: [{ ...adopted, amount_cents: 5000 }], ledger: [march, april],
    detected: [suggested({ nextDate: '2026-05-19', estimatedAmountCents: 1500, payments: [april, march] })],
  });
  assert.deepEqual(largerEdit.suggestions, []);
  assert.deepEqual(largerEdit.upcoming.map(({ amountCents }) => amountCents), [5000]);
});

test('historical prices still require eligible, unique current evidence at the effective date', () => {
  const subscription = plan({
    classification: 'subscription', anchor_date: '2026-03-19', amount_cents: 5000,
    subscription_price_history: [
      { before: '2026-04-19', amount_cents: 1500 },
      { before: '2026-05-19', amount_cents: 2000 },
    ],
  });
  const old = payment({ id: 'march-before-move', date: '2026-03-19' });
  const corrected = payment({ id: 'march-correction', date: '2026-04-20' });
  const april = payment({ id: 'april', date: '2026-04-19', amountCents: 2000 });
  const mark = { bill_id: subscription.id, nominal_date: '2026-03-19', moved_date: '2026-04-19', status: 'expected' };
  const input = { plans: [subscription], today: '2026-05-20', ledger: [old, corrected, april], overrides: [mark] };
  const event = (options) => workspace({ ...input, ...options }).events.find(({ bill, nominalDate }) =>
    bill.id === subscription.id && nominalDate === mark.nominal_date);

  assert.equal(event().paymentId, corrected.id);
  assert.equal(workspace(input).events.find(({ nominalDate }) => nominalDate === april.date).paymentId, april.id);
  assert.equal(event({ overrides: [{ ...mark, ignored_payment_ids: [corrected.id] }] }).paymentId, undefined);
  assert.equal(event({ ledger: [old, april] }).paymentId, undefined);
  for (const wrong of [{ normalizedName: 'another payee' }, { currency: 'CAD' }, { accountId: 'other' }, { amountCents: 5000 }]) {
    assert.equal(event({ ledger: [{ ...corrected, ...wrong }] }).paymentId, undefined);
  }

  const duplicate = event({ ledger: [corrected, { ...corrected, id: 'second-charge' }] });
  assert.equal(duplicate.paymentId, undefined);
  assert.equal(duplicate.hasPossibleMatch, true);
  const competitor = plan({ id: 'competing-plan', classification: 'subscription', anchor_date: '2026-04-19' });
  assert.equal(event({ plans: [subscription, competitor] }).paymentId, undefined);
  assert.equal(event({ overrides: [{ ...mark, status: 'skipped' }] }).status, 'skipped');
  assert.equal(event({ plans: [{ ...subscription, cancellation_effective_date: '2026-04-20' }] }).paymentId, corrected.id);
  assert.equal(event({ plans: [{ ...subscription, cancellation_effective_date: '2026-04-19' }] }), undefined);
});

test('a bill reminder keeps the price of a subscription charge moved across a price change', () => {
  const today = '2026-12-28';
  const subscription = plan({
    classification: 'subscription', anchor_date: '2026-11-30', amount_cents: 1001,
    subscription_price_history: [{ before: '2026-12-01', amount_cents: 1501 }],
  });
  const overrides = [
    { bill_id: subscription.id, nominal_date: '2026-11-30', moved_date: '2026-12-31', status: 'expected' },
  ];
  const alerts = buildBillDueAlerts(workspace({ today, plans: [subscription], overrides }).events, today, '2026-12-31');
  const moved = alerts.find(({ key }) => key === `condition:bill-due:${subscription.id}:2026-11-30:2026-12-31`);
  assert.equal(moved.details.amountCents, 1501);
  assert.deepEqual(moved.billTarget, { planId: subscription.id, nominalDate: '2026-11-30', date: '2026-12-31' });
});

test('renewal reminders include unpaid dates strictly before a future cancellation', async () => {
  const { annualSubscriptionTotals, renewalReviewDue } = await import('../packages/core/src/domain/recurring.ts');
  const today = '2027-01-01';
  const subscription = plan({
    classification: 'subscription', review_renewal: true, anchor_date: '2027-01-07',
    cancellation_effective_date: '2027-02-08',
  });
  const current = workspace({ today, plans: [subscription] });
  const [bill] = current.tracked;
  assert.equal(bill.nextTrackedDue, '2027-01-07');
  assert.equal(renewalReviewDue(bill, today), true);
  assert.deepEqual(annualSubscriptionTotals([bill]), []);
  assert.equal(renewalReviewDue({ ...bill, plan: { ...subscription, reviewed_renewal_date: '2027-01-07' } }, today), false);
  assert.deepEqual(current.events.filter(event => event.date >= today).map(event => event.date), ['2027-01-07', '2027-02-07']);
  for (const cutoff of ['2027-01-07', '2027-01-05']) {
    const ended = { ...subscription, cancellation_effective_date: cutoff };
    assert.equal(renewalReviewDue({ ...bill, plan: ended }, today), false);
    assert.equal(workspace({ today, plans: [ended] }).tracked[0].nextTrackedDue, undefined);
  }
});

test('an annual renewal and changed charge stay reviewable while a subscription still has a due date before cancellation', () => {
  const changed = payment({ amountCents: 2000 });
  const ending = plan({ classification: 'subscription', cancellation_effective_date: '2027-02-23' });
  const monthly = workspace({ plans: [ending], ledger: [changed] });
  const review = subscriptionReviewAgenda(monthly.bills, monthly.events, TODAY, true);
  assert.deepEqual(review.review[0].reasons, ['price-change']);
  assert.equal(subscriptionAmountEvidence(monthly.tracked[0], 2000)?.id, changed.id);
  assert.deepEqual(review.upcoming.map(({ date }) => date), ['2026-12-23', '2027-01-23']);
  const annual = plan({ classification: 'subscription', cadence: 'annual', anchor_date: '2027-02-10',
    cancellation_effective_date: '2027-04-01' });
  const fees = workspace({ plans: [annual] });
  assert.deepEqual(subscriptionReviewAgenda(fees.bills, fees.events, TODAY, true).review[0].reasons, ['annual-renewal']);
  const noRenewal = workspace({ plans: [{ ...annual, cancellation_effective_date: annual.anchor_date }] });
  assert.deepEqual(subscriptionReviewAgenda(noRenewal.bills, noRenewal.events, TODAY, true).review, []);
});

test('card statements await a current paired-transfer match, retain the due date, and depend on both accounts', () => {
  const statement = plan({
    card_account_id: 'card', statement_date: '2026-12-18', cadence: 'once', updated_at: 'latest',
  });
  const override = {
    bill_id: statement.id, nominal_date: statement.anchor_date, moved_date: '2026-12-25',
    status: 'expected', ignored_payment_ids: [], updated_at: 'moved',
  };
  const match = {
    bill_id: statement.id, plan_revision: statement.updated_at, occurrence_revision: override.updated_at,
    payment_date: TODAY, payment_id: 'posted-transfer',
  };
  const accounts = [{ id: 'checking', name: 'Checking' }, { id: 'card', name: 'Card' }];
  const build = (input = {}) => workspace({ plans: [statement], overrides: [override], accounts, ledger: [payment()], ...input });
  assert.deepEqual(build().upcoming.map(({ date, amountCents }) => [date, amountCents]), [['2026-12-25', 1500]]);
  const posted = build({ statementPayments: [match] });
  assert.deepEqual(posted.upcoming, []);
  assert.deepEqual(posted.events.map(({ date, status, paymentId }) => [date, status, paymentId]),
    [['2026-12-25', 'posted', 'posted-transfer']]);
  for (const stale of [{ plan_revision: 'old' }, { occurrence_revision: null }]) {
    assert.equal(build({ statementPayments: [{ ...match, ...stale }] }).events[0].status, 'expected');
  }
  for (const unavailable of [accounts.slice(0, 1), accounts.slice(1), [{ ...accounts[0], is_hidden: true }, accounts[1]]]) {
    const hidden = build({ accounts: unavailable, statementPayments: [match] });
    assert.deepEqual(hidden.events, []);
    assert.deepEqual(hidden.tracked, []);
  }
});

test('subscription outlook uses actual future due dates, marks and cancellations rather than annual rates', () => {
  const subscription = (properties) => plan({ classification: 'subscription', ...properties });
  const current = workspace({
    plans: [
      subscription({ id: 'weekly', name: 'Weekly delivery', cadence: 'weekly', anchor_date: TODAY, amount_cents: 200 }),
      subscription({ id: 'ending', name: 'Ending service', cancellation_effective_date: '2027-01-24' }),
      subscription({ id: 'annual', name: 'Annual service', currency: 'CAD', cadence: 'annual', amount_cents: 10000 }),
      subscription({ id: 'anniversary', name: 'Starts on the far boundary', cadence: 'annual', anchor_date: '2027-12-21', currency: 'CAD' }),
      subscription({ id: 'hidden', state: 'hidden' }),
      subscription({ id: 'foreign-private', account_id: 'unavailable' }),
      plan({ id: 'ordinary-bill', amount_cents: 999999, cadence: 'annual' }),
    ],
    overrides: [
      { bill_id: 'weekly', nominal_date: TODAY, moved_date: null, status: 'paid' },
      { bill_id: 'weekly', nominal_date: '2026-12-28', moved_date: '2027-01-04', status: 'expected' },
      { bill_id: 'ending', nominal_date: '2027-01-23', moved_date: null, status: 'skipped' },
      { bill_id: 'annual', nominal_date: '2026-12-23', moved_date: '2027-02-20', status: 'expected' },
    ],
    detected: [suggested({ id: 'estimate', name: 'Estimate', estimatedAmountCents: 5000 })],
  });
  const annual = current.events.find(({ bill }) => bill.id === 'annual');
  const evidence = subscriptionReviewAgenda(current.bills, [...current.events, annual], TODAY, true);
  assert.deepEqual(evidence.totals, [
    { currency: 'CAD', amountCents: 10000, hasOverlap: false },
    { currency: 'USD', amountCents: 11900, hasOverlap: false },
  ]);
  assert.equal(evidence.upcoming.filter(({ bill, date }) => bill.id === 'weekly' && date === '2027-01-04').length, 2);
  assert.equal(evidence.rows.find(({ bill }) => bill.id === 'weekly').unambiguousUpcoming, 52);
  assert.equal(evidence.rows.find(({ bill }) => bill.id === 'ending').unambiguousUpcoming, 1);
  assert.equal(evidence.rows.find(({ bill }) => bill.id === 'anniversary').unambiguousUpcoming, 0);
  assert.deepEqual(evidence.review.map(({ bill, reasons }) => [bill.id, reasons]), [['annual', ['annual-renewal']]]);
  assert.equal(evidence.review[0].next.date, '2027-02-20');
  const reviewed = new Set([annualSubscriptionReviewKey(evidence.review[0].bill, evidence.review[0].next)]);
  const afterReview = subscriptionReviewAgenda(current.bills, current.events, TODAY, true, reviewed);
  assert.deepEqual(afterReview.review, []);
  assert.deepEqual(afterReview.totals, evidence.totals);
  assert.equal(evidence.rows.find(({ bill }) => bill.id === 'anniversary').next.date, '2027-12-21');
  assert.deepEqual(subscriptionReviewAgenda(current.bills, current.events, TODAY, false).totals, []);
  assert.deepEqual(subscriptionReviewAgenda(current.bills, current.events, TODAY, false).review, []);
});

test('shared evidence and identical linked schedules withhold only the affected currency total', () => {
  const current = workspace({
    plans: [
      plan({ id: 'copy-a', name: 'Media Plus', cadence: 'annual', classification: 'subscription', evidence_ids: ['old'] }),
      plan({ id: 'copy-b', name: '  media plus  ', cadence: 'annual', classification: 'subscription' }),
      plan({ id: 'extra', name: 'Another label', cadence: 'annual', classification: 'subscription', evidence_ids: ['old'] }),
      plan({ id: 'other-currency', name: 'Media Plus', currency: 'CAD', cadence: 'annual', classification: 'subscription' }),
    ],
    ledger: [payment({ id: 'old', date: '2025-12-23', normalizedName: 'media plus' })],
  });
  const { review, totals } = subscriptionReviewAgenda(current.bills, current.events, TODAY, true);
  for (const id of ['copy-a', 'copy-b', 'extra']) {
    assert.equal(review.find(({ bill }) => bill.id === id).reasons[0], 'possible-overlap');
  }
  assert.deepEqual(totals, [
    { currency: 'CAD', amountCents: 1500, hasOverlap: false },
    { currency: 'USD', amountCents: NaN, hasOverlap: true },
  ]);
  assert.equal(review.find(({ bill }) => bill.id === 'extra').sharedPayment.id, 'old');
  assert.equal(review.find(({ bill }) => bill.id === 'copy-b').sharedPayment, undefined);
});

test('a scheduled cancellation still participates in overlap review for its remaining charges', () => {
  const active = plan({ id: 'active', classification: 'subscription' });
  const ending = { ...active, id: 'ending', cancellation_effective_date: '2027-01-02' };
  const current = workspace({ plans: [active, ending] });
  const { review, totals } = subscriptionReviewAgenda(current.bills, current.events, TODAY, true);
  assert.deepEqual(review.map(({ bill, reasons }) => [bill.id, reasons]), [
    ['active', ['possible-overlap']], ['ending', ['possible-overlap']],
  ]);
  assert.deepEqual(totals, [{ currency: 'USD', amountCents: NaN, hasOverlap: true }]);
});

function duplicateFixture() {
  const accounts = [
    { id: 'checking', name: 'Checking' }, { id: 'card', name: 'Card' }, { id: 'other', name: 'Other' },
  ];
  const plans = [
    plan({ id: 'a', account_id: 'checking', classification: 'subscription', anchor_date: '2026-10-10' }),
    plan({ id: 'b', account_id: 'card', classification: 'subscription', anchor_date: '2026-10-12', name: '  HEARTH  ' }),
  ];
  const ledger = plans.flatMap(({ id, account_id }, index) => ['11', '12'].map((month) =>
    payment({ id: `${id}-${month}`, accountId: account_id, date: `2026-${month}-${10 + index * 2}` })));
  return { accounts, plans, ledger };
}

function duplicateAgenda(input, complete = true) {
  const { bills, events } = workspace(input);
  return subscriptionReviewAgenda(bills, events, input.today ?? TODAY, complete);
}

test('confirming a posted charge keeps duplicate subscription evidence tied to the actual payee', () => {
  const input = duplicateFixture();
  input.accounts[0] = privateChecking;
  input.plans[0].updated_at = billRevision;
  const duplicates = (fixture) => duplicateAgenda(fixture).possibleDuplicates.map(({ schedules }) =>
    schedules.map(({ bill, latest }) => [bill.id, latest.id, latest.date, latest.amountCents, latest.payee]));
  const before = duplicates(input);
  assert.deepEqual(before, [[
    ['a', 'a-12', '2026-12-10', 1500, 'preferred-merchant'],
    ['b', 'b-12', '2026-12-12', 1500, 'preferred-merchant'],
  ]]);
  input.reviewedPaymentMatches = [{
    ...reviewedPayment, bill_id: 'a', payment_id: 'a-12', nominal_date: '2026-12-10', payment_date: '2026-12-10',
  }];
  assert.deepEqual(duplicates(input), before);
  assert.deepEqual(duplicates({ ...input, ledger: input.ledger.map((row) =>
    row.id === 'a-12' ? { ...row, payee: 'different-merchant' } : row) }), []);
  const missing = { ...input, ledger: input.ledger.filter(({ id }) => id !== 'a-12') };
  assert.deepEqual(duplicates(missing), []);
  assert.ok(workspace(missing).events.some((event) =>
    event.reviewedPaymentMatch?.payment_id === 'a-12' && event.status === 'posted'));
});

test('independently paid schedules group once per service and currency and retain the scheduled outflows', () => {
  const input = duplicateFixture();
  input.plans.push(
    { ...input.plans[0], id: 'c', account_id: 'other' },
    ...input.plans.slice(0, 2).map((item) => ({ ...item, id: `cad-${item.id}`, currency: 'CAD' })),
  );
  input.ledger.push(
    ...input.ledger.filter(({ accountId }) => accountId === 'checking')
      .map((item) => ({ ...item, id: `other-${item.id}`, accountId: 'other' })),
    ...input.ledger.map((item) => ({ ...item, id: `cad-${item.id}`, currency: 'CAD' })),
  );
  const { possibleDuplicates, totals, rows } = duplicateAgenda(input);
  assert.deepEqual(possibleDuplicates.map(({ currency, schedules }) => [
    currency, schedules.map(({ bill, latest }) => [bill.id, latest.date]),
  ]), [
    ['USD', [['a', '2026-12-10'], ['c', '2026-12-10'], ['b', '2026-12-12']]],
    ['CAD', [['cad-a', '2026-12-10'], ['cad-b', '2026-12-12']]],
  ]);
  assert.ok(rows.every(({ overlap }) => !overlap));
  assert.deepEqual(totals, [
    { currency: 'CAD', amountCents: 36000, hasOverlap: false },
    { currency: 'USD', amountCents: 54000, hasOverlap: false },
  ]);
});

test('separate monthly charges can corroborate an active discounted annual plan', () => {
  const input = duplicateFixture();
  input.plans[0] = { ...input.plans[0], cadence: 'annual', anchor_date: '2026-10-08', amount_cents: 15999 };
  input.ledger = [
    ...input.ledger.filter(({ accountId }) => accountId === 'card'),
    payment({ id: 'annual', date: '2026-10-08', amountCents: 15999 }),
  ];
  const { possibleDuplicates } = duplicateAgenda(input);
  assert.deepEqual(possibleDuplicates[0].schedules.map(({ bill, latest }) => [bill.cadence, latest.amountCents]),
    [['monthly', 1500], ['annual', 15999]]);
  assert.deepEqual(duplicateAgenda({
    ...input,
    plans: [{ ...input.plans[0], anchor_date: '2026-12-16' }, input.plans[1]],
    ledger: [...input.ledger.slice(0, 2), { ...input.ledger[2], date: '2026-12-16' }],
  }).possibleDuplicates, [], 'monthly charges preceding an annual plan do not demonstrate simultaneous use');
});

test('newly tracked estimates can use their saved posted evidence before the first scheduled renewal', () => {
  const input = duplicateFixture();
  input.plans = input.plans.map((item) => ({
    ...item, anchor_date: `2027-01-${item.anchor_date.slice(-2)}`,
    source_payment_id: `${item.id}-12`, evidence_ids: [`${item.id}-11`, `${item.id}-12`],
  }));
  assert.deepEqual(duplicateAgenda(input).possibleDuplicates[0].schedules.map(({ latest }) => latest.id), ['a-12', 'b-12']);
  input.plans[1] = { ...input.plans[1], evidence_ids: ['b-12', 'a-11'] };
  assert.deepEqual(duplicateAgenda(input).possibleDuplicates, [], 'another account’s posted evidence cannot substitute');
});

test('uncertain, ended, inactive and different-scope schedules never suggest a duplicate', () => {
  const input = duplicateFixture();
  const [a, b] = input.plans;
  assert.deepEqual(duplicateAgenda(input, false).possibleDuplicates, []);
  for (const change of [
    { cancellation_effective_date: '2026-12-15' }, { cancellation_effective_date: '2027-03-12' },
    { state: 'hidden' }, { classification: 'bill' }, { currency: 'CAD' }, { name: 'Hearth Plus' },
    { user_id: 'another-user' }, { household_id: 'another-household' }, { cadence: 'once' },
  ]) {
    assert.deepEqual(duplicateAgenda({ ...input, plans: [a, { ...b, ...change }] }).possibleDuplicates, [], JSON.stringify(change));
  }
  for (const changes of [
    { accounts: [input.accounts[0], { ...input.accounts[1], is_hidden: true }] },
    { ledger: input.ledger.filter(({ id }) => id !== 'a-12') },
    { ledger: input.ledger.map((item) => item.accountId === 'card' ? { ...item, payee: 'different-merchant' } : item) },
    { ledger: [...input.ledger, { ...input.ledger[3], id: 'ambiguous' }] },
    { today: '2027-02-21' },
  ]) {
    assert.deepEqual(duplicateAgenda({ ...input, ...changes }).possibleDuplicates, [], JSON.stringify(changes));
  }
});

test('a changed charge stays a candidate only for its observed amount and current evidence', () => {
  const subscription = plan({ classification: 'subscription' });
  const changed = payment({ id: 'different-amount', amountCents: 1750 });
  const current = workspace({ plans: [subscription], ledger: [changed] });
  const [bill] = current.tracked;
  assert.equal(subscriptionAmountEvidence(bill, 1750).id, 'different-amount');
  assert.equal(subscriptionAmountEvidence(bill, 1500), undefined);
  assert.equal(subscriptionReviewAgenda(current.bills, current.events, TODAY, true).possiblePayments, 1);
  assert.equal(subscriptionReviewAgenda(current.bills, current.events, TODAY, true).rows[0].unambiguousUpcoming, 11);
  const [fresh] = workspace({ plans: [subscription], ledger: [] }).tracked;
  assert.equal(subscriptionAmountEvidence(fresh, 1750), undefined);
  const [canceled] = workspace({ plans: [{ ...subscription, cancellation_effective_date: TODAY }], ledger: [changed] }).tracked;
  assert.equal(subscriptionAmountEvidence(canceled, 1750), undefined);
});

test('keeping the scheduled price is scoped to one posted charge, match and schedule revision', () => {
  const schedule = plan({ classification: 'subscription', updated_at: 'first' });
  const charge = payment({ id: 'increase', amountCents: 1750 });
  const current = workspace({ plans: [schedule], ledger: [charge] });
  const before = subscriptionReviewAgenda(current.bills, current.events, TODAY, true);
  assert.deepEqual(before.review[0].reasons, ['price-change']);
  const evidence = subscriptionPriceChange(current.tracked[0]);
  const kept = new Set([evidence.key]);
  const after = subscriptionReviewAgenda(current.bills, current.events, TODAY, true, undefined, kept);
  assert.deepEqual(after.review, []);
  assert.equal(after.rows[0].priceReviewed, true);
  assert.deepEqual(after.totals, before.totals);
  assert.equal(after.possiblePayments, 1);
  assert.equal(after.upcoming[0].status, 'expected');
  assert.equal(after.upcoming[0].amountCents, 1500);

  for (const [updatedSchedule, updatedCharge] of [
    [{ ...schedule, updated_at: 'second' }, charge],
    [schedule, { ...charge, id: 'new-posted-charge' }],
    [schedule, { ...charge, date: '2026-12-20' }],
    [schedule, { ...charge, amountCents: 1800 }],
  ]) {
    const updated = workspace({ plans: [updatedSchedule], ledger: [updatedCharge] });
    assert.deepEqual(subscriptionReviewAgenda(updated.bills, updated.events, TODAY, true, undefined, kept).review[0].reasons, ['price-change']);
  }
  const [next, ...remaining] = current.upcoming;
  const unrelated = { ...next, possiblePayments: [payment({ id: 'other-charge' }), charge] };
  assert.deepEqual(subscriptionReviewAgenda(current.bills, [unrelated, ...remaining], TODAY, true, undefined, kept)
    .review[0].reasons, ['possible-payment']);
});
