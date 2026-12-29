import assert from 'node:assert/strict';
import test from 'node:test';

import { buildRecurringWorkspace, canReviewBillPaymentMatch, subscriptionPriceChange, subscriptionReviewAgenda, subscriptionSpendingHistory } from '../packages/core/src/domain/recurring.ts';
import { buildBillDueAlerts } from '../packages/core/src/domain/notifications.ts';

const today = '2026-12-21';
const scope = { householdId: 'home', userId: 'reader' };
const privateAccount = { id: 'private', name: 'Checking', household_id: 'home', owner_user_id: 'reader', visibility: 'private', currency: 'USD' };
const sharedAccount = { ...privateAccount, id: 'family', name: 'Family card', visibility: 'family', owner_user_id: 'another-reader', currency: 'CAD' };
const plan = (overrides = {}) => ({
  id: 'music', name: 'Music', user_id: 'reader', household_id: 'home', account_id: 'private',
  classification: 'subscription', state: 'tracked', anchor_date: '2024-01-05', month_anchor_day: null,
  cadence: 'monthly', currency: 'USD', amount_cents: 2500, updated_at: 'current', cancellation_effective_date: null,
  subscription_price_history: [], card_account_id: null, source_payment_id: null, evidence_ids: [], ...overrides,
});
const proof = (overrides = {}) => ({
  bill_id: 'music', payment_id: 'paid', nominal_date: '2026-07-05', payment_date: '2026-06-30',
  amount_cents: 2500, plan_revision: 'current', occurrence_revision: null,
  payment_revision: 'payment-revision', ...overrides,
});
const charge = (id, date, amountCents, overrides = {}) => ({
  id, date, amountCents, currency: 'USD', accountId: 'private', payee: 'music', normalizedName: 'music', ...overrides,
});
const run = (overrides) => subscriptionSpendingHistory({
  plans: [], overrides: [], reviewedPaymentMatches: [], rateReviews: [], ledger: [], accounts: [privateAccount, sharedAccount], scope, today, truncated: false, ...overrides,
});

test('posted months and currencies use actual reviewed charges, including an ended plan and historical prices', () => {
  const ended = plan({
    cancellation_effective_date: '2026-08-01',
    subscription_price_history: [{ before: '2026-06-05', amount_cents: 1200 }],
  });
  const family = plan({ id: 'news', name: 'News', account_id: 'family', currency: 'CAD',
    source_payment_id: 'saved-cad', evidence_ids: ['saved-cad'] });
  const result = run({
    plans: [ended, family],
    reviewedPaymentMatches: [
      proof(),
      proof({ nominal_date: '2025-01-05', payment_date: '2025-01-05', payment_id: 'old-price', amount_cents: 1200 }),
    ],
    ledger: [charge('saved-cad', '2026-06-14', 1800, { accountId: 'family', currency: 'CAD' })],
  });
  assert.deepEqual(result, { incomplete: false, ambiguous: false, months: [
    { month: '2026-06', currencies: [
      { currency: 'CAD', amountCents: 1800n, subscriptions: [{ id: 'news', name: 'News', ended: false, amountCents: 1800n,
        payments: [{ id: 'saved-cad', amountCents: 1800, date: '2026-06-14' }] }] },
      { currency: 'USD', amountCents: 2500n, subscriptions: [{ id: 'music', name: 'Music', ended: true, amountCents: 2500n,
        payments: [{ id: 'paid', amountCents: 2500, date: '2026-06-30' }] }] },
    ] },
    { month: '2025-01', currencies: [
      { currency: 'USD', amountCents: 1200n, subscriptions: [{ id: 'music', name: 'Music', ended: true, amountCents: 1200n,
        payments: [{ id: 'old-price', amountCents: 1200, date: '2025-01-05' }] }] },
    ] },
  ] });
});

test('confirmed transaction links take precedence, repeated IDs count once and conflicting saved links stay out', () => {
  const evidence = plan({ id: 'music-other', source_payment_id: 'count-once', evidence_ids: ['duplicate', 'duplicate', 'paid', 'count-once'] });
  const other = plan({ id: 'music-duplicate', source_payment_id: 'other-anchor', evidence_ids: ['other-anchor', 'duplicate'] });
  const result = run({
    plans: [plan(), evidence, other],
    ledger: [charge('duplicate', '2026-06-05', 3000), charge('paid', '2026-06-30', 2500),
      charge('count-once', '2026-06-19', 3200), charge('other-anchor', '2026-05-19', 3300)],
    reviewedPaymentMatches: [proof(), proof()],
  });
  assert.equal(result.ambiguous, true);
  const [currency] = result.months[0].currencies;
  assert.equal(currency.amountCents, 5700n);
  assert.deepEqual(currency.subscriptions.flatMap(({ payments }) => payments.map(({ id }) => id)), ['paid', 'count-once']);
  assert.equal(result.months[1].currencies[0].amountCents, 3300n);
});

function rateFixture() {
  const recorded = plan({ anchor_date: '2026-07-01', amount_cents: 1200 });
  const first = charge('first-lower-charge', '2026-06-30', 901, { updatedAt: 'exact-debit', description: 'Music' });
  const rate = { id: 'rate', bill_id: recorded.id, plan_revision: recorded.updated_at, current: true, evidence_needs_review: false,
    baseline_cents: 1200, confirmed_cents: 901, cadence: 'monthly', currency: 'USD', first_charge_on: '2026-07-01', comparable: true,
    payment_id: first.id, payment_date: first.date, payment_cents: first.amountCents, payment_revision: first.updatedAt };
  return { recorded, first, rate, inputs: { plans: [recorded], ledger: [first], rateReviews: [rate] } };
}

test('the first charge at a lower rate counts in its posted month without settling or repricing the schedule', () => {
  const { recorded, first, rate, inputs } = rateFixture();
  const result = run({ ...inputs, rateReviews: [rate, rate], ledger: [first, { ...first, id: 'incoming-transfer', providerTransfer: true }] });
  assert.deepEqual(result, { incomplete: false, ambiguous: false, months: [
    { month: '2026-06', currencies: [{ currency: 'USD', amountCents: 901n, subscriptions: [{ id: recorded.id, name: recorded.name,
      ended: false, amountCents: 901n, payments: [{ id: first.id, date: first.date, amountCents: 901, firstChargeAtConfirmedRate: true }] }] }] },
  ] });
  const calendar = buildRecurringWorkspace({ ...inputs, overrides: [], accounts: [privateAccount], detected: [], today });
  const ordinaryOccurrence = calendar.events.find(({ nominalDate }) => nominalDate === '2026-12-01');
  assert.equal(ordinaryOccurrence.amountCents, 1200);
  assert.equal(ordinaryOccurrence.status, 'expected');
  assert.equal(ordinaryOccurrence.reviewedPaymentMatch, undefined);
});

test('unavailable rate evidence marks eligible private totals incomplete without removing other payments', () => {
  const input = { plans: [plan()], reviewedPaymentMatches: [proof()] };
  const verified = run(input);
  assert.equal(verified.incomplete, false);
  const missing = run({ ...input, rateReviews: undefined });
  assert.equal(missing.incomplete, true);
  assert.deepEqual(missing.months, verified.months);
  assert.equal(missing.months[0].currencies[0].amountCents, 2500n);
  for (const patch of [{ account_id: 'family', currency: 'CAD' }, { classification: 'bill' },
    { cadence: 'once' }, { cancellation_effective_date: '2026-06-01' }]) {
    assert.equal(run({ plans: [plan(patch)], rateReviews: undefined }).incomplete, false);
  }
});

test('a shared bank label alone cannot make a different merchant a duplicate rate charge', () => {
  const { recorded, first, inputs } = rateFixture();
  const other = { ...first, id: 'second', payee: 'other-merchant', normalizedName: 'other merchant' };
  const fromLedger = (extra) => run({ ...inputs, ledger: [first, other], ...extra });
  assert.deepEqual(fromLedger({}), run(inputs));
  const detected = { ...recorded, source_payment_id: 'original', evidence_ids: ['original'] };
  const earlier = charge('original', '2026-05-01', 1200);
  const current = fromLedger({ plans: [detected], ledger: [earlier, first, { ...other, normalizedName: first.normalizedName }] });
  assert.equal(current.months[0].currencies[0].amountCents, 901n);
  assert.equal(current.rateReviewsToCheck, undefined);
  const colliding = fromLedger({ plans: [detected], ledger: [earlier, first, { ...other, payee: first.payee }] });
  assert.deepEqual(colliding.rateReviewsToCheck, [{ billId: detected.id, name: detected.name }]);
  const alternate = { ...detected, cancellation_payee_key: other.payee };
  assert.ok(fromLedger({ plans: [alternate], ledger: [earlier, first, other] }).rateReviewsToCheck);
});

test('a prior transfer cannot make an unrelated debit a duplicate rate charge or count as posted subscription spending', () => {
  const { recorded, first, inputs } = rateFixture();
  const transfer = charge('original', '2026-05-01', 1200, { payee: 'other-merchant', providerTransfer: true });
  const detected = { ...recorded, source_payment_id: transfer.id, evidence_ids: [transfer.id], cancellation_payee_key: first.payee };
  const duplicate = { ...first, id: 'second', payee: transfer.payee };
  const result = run({ ...inputs, plans: [detected], ledger: [first, duplicate, transfer] });
  assert.deepEqual(result.months.flatMap(({ currencies }) => currencies.map(({ amountCents }) => amountCents)), [901n]);
  assert.equal(result.rateReviewsToCheck, undefined);
  const reviewedTransfer = proof({ payment_id: transfer.id, payment_date: transfer.date, nominal_date: '2026-05-05', amount_cents: 1200 });
  const reviewedPlan = { ...detected, anchor_date: reviewedTransfer.nominal_date };
  assert.ok(run({ plans: [reviewedPlan], ledger: [{ ...transfer, providerTransfer: undefined }], reviewedPaymentMatches: [reviewedTransfer] }).months.length);
  assert.deepEqual(run({ plans: [reviewedPlan], ledger: [transfer], reviewedPaymentMatches: [reviewedTransfer] }).months, []);
});

test('a matching debit with another current review is not a second unclaimed rate charge', () => {
  const { first, recorded, rate, inputs } = rateFixture();
  const other = { ...first, id: 'other-copy', updatedAt: 'other-payment' };
  const second = { ...recorded, id: 'second' };
  const claim = { ...rate, id: 'other-review', bill_id: second.id, payment_id: other.id, payment_revision: other.updatedAt };
  const both = { ...inputs, plans: [recorded, second], ledger: [first, other], rateReviews: [rate, claim] };
  assert.equal(run(both).months[0].currencies[0].amountCents, 1802n);
  for (const stale of [{ current: false }, { payment_revision: 'stale' }, { plan_revision: 'old' }, { evidence_needs_review: true }]) {
    const result = run({ ...both, rateReviews: [rate, { ...claim, ...stale }] });
    assert.deepEqual(result.months, []);
    assert.equal(result.rateReviewsToCheck[0].billId, recorded.id);
  }
  const saved = { ...second, evidence_ids: [other.id], source_payment_id: other.id };
  assert.equal(run({ ...both, plans: [recorded, saved], rateReviews: [rate] }).months[0].currencies[0].amountCents, 1802n);
  const matched = proof({ bill_id: second.id, payment_id: other.id, payment_revision: other.updatedAt,
    payment_date: other.date, nominal_date: rate.first_charge_on, amount_cents: other.amountCents });
  const scheduled = { ...second, amount_cents: other.amountCents };
  assert.equal(run({ ...both, plans: [recorded, scheduled], rateReviews: [rate], reviewedPaymentMatches: [matched] })
    .months[0].currencies[0].amountCents, 1802n);
});

test('a rate review requires complete history and independently agrees with the posted debit, schedule and private scope', () => {
  const { recorded, first, rate, inputs } = rateFixture();
  for (const patch of [
    { truncated: true }, { reviewedPaymentMatches: undefined }, { ledger: [] },
    { ledger: [{ ...first, updatedAt: 'edited' }] }, { paymentRevisions: new Map([[first.id, 'edited']]) },
    { ledger: [{ ...first, currency: 'CAD' }] }, { ledger: [{ ...first, date: '2026-07-01' }] },
    { ledger: [{ ...first, amountCents: 902 }] }, { ledger: [{ ...first, accountId: 'foreign' }] },
    { ledger: [{ ...first, splitParent: true }] }, { ledger: [{ ...first, providerTransfer: true }] },
    { ledger: [first, { ...first, id: 'late-duplicate' }] },
    { rateReviews: [{ ...rate, payment_revision: undefined }] }, { rateReviews: [{ ...rate, current: false }] },
    { rateReviews: [{ ...rate, first_charge_on: '2026-07-07' }] }, { rateReviews: [{ ...rate, cadence: 'weekly' }] },
    { rateReviews: [{ ...rate, payment_id: null, evidence_needs_review: true }] },
    { plans: [{ ...recorded, updated_at: 'rescheduled' }] },
  ]) {
    const result = run({ ...inputs, ...patch });
    assert.deepEqual(result.months, []);
    assert.deepEqual(result.rateReviewsToCheck, [{ billId: recorded.id, name: recorded.name }]);
  }
  for (const patch of [
    { rateReviews: undefined }, { rateReviews: [{ ...rate, comparable: false }] },
    { rateReviews: [{ ...rate, payment_id: null }] }, { accounts: [sharedAccount] },
    { accounts: [{ ...privateAccount, visibility: 'family' }] },
    { accounts: [{ ...privateAccount, owner_user_id: 'someone-else' }] },
    { scope: { householdId: 'other-home', userId: scope.userId } },
    { scope: { householdId: scope.householdId, userId: 'someone-else' } },
  ]) {
    const result = run({ ...inputs, ...patch });
    assert.deepEqual(result.months, []);
    assert.equal(result.rateReviewsToCheck, undefined);
  }
});

test('ordinary proof keeps its precedence and competing rate reviews add nothing', () => {
  const { recorded, first, rate, inputs } = rateFixture();
  const existing = proof({ nominal_date: rate.first_charge_on, payment_date: first.date, payment_id: first.id,
    payment_revision: first.updatedAt, amount_cents: first.amountCents });
  const alsoLinked = run({ ...inputs, plans: [{ ...recorded, subscription_price_history: [{ before: '2026-07-02', amount_cents: 901 }] }],
    reviewedPaymentMatches: [existing] });
  assert.equal(alsoLinked.months[0].currencies[0].amountCents, 901n);
  assert.equal(alsoLinked.months[0].currencies[0].subscriptions[0].payments[0].firstChargeAtConfirmedRate, undefined);
  assert.equal(alsoLinked.rateReviewsToCheck, undefined);

  const other = plan({ id: 'other', name: 'Other service', source_payment_id: first.id, evidence_ids: [first.id] });
  const alreadyClaimed = run({ ...inputs, plans: [recorded, other] });
  assert.deepEqual(alreadyClaimed.months[0].currencies[0].subscriptions.map(({ id }) => id), [other.id]);
  assert.deepEqual(alreadyClaimed.rateReviewsToCheck, [{ billId: recorded.id, name: recorded.name }]);

  const second = { ...recorded, id: 'second', name: 'Second service' };
  const competing = run({ ...inputs, plans: [recorded, second], rateReviews: [rate, { ...rate, id: 'second-rate', bill_id: second.id }] });
  assert.equal(competing.ambiguous, true);
  assert.deepEqual(competing.months, []);
  assert.deepEqual(competing.rateReviewsToCheck.map(({ billId }) => billId), [recorded.id, second.id]);
});

test('a detected subscription renewal enters its posting month after explicit confirmation only', () => {
  const recorded = plan({ anchor_date: '2026-12-03', source_payment_id: 'original', evidence_ids: ['original'] });
  const original = charge('original', '2026-11-03', 2500);
  const renewal = charge('renewal', '2026-11-30', 2500);
  const ledger = [original, renewal];
  const inputs = { plans: [recorded], ledger, accounts: [privateAccount], today, overrides: [], detected: [] };
  const due = (workspace) => workspace.events.find(({ nominalDate }) => nominalDate === recorded.anchor_date);
  const inferred = due(buildRecurringWorkspace(inputs));
  assert.equal(inferred.paymentId, renewal.id);
  assert.equal(canReviewBillPaymentMatch(inferred, privateAccount), true);
  assert.equal(canReviewBillPaymentMatch(inferred, { ...privateAccount, visibility: 'family' }), false);
  assert.equal(run(inputs).months[0].currencies[0].amountCents, 2500n);

  const confirmed = proof({ payment_id: renewal.id, nominal_date: recorded.anchor_date, payment_date: renewal.date });
  const afterPriceEdit = { ...inputs, plans: [{ ...recorded, amount_cents: 2900 }], reviewedPaymentMatches: [confirmed] };
  const [november] = run(afterPriceEdit).months;
  assert.equal(november.month, '2026-11');
  assert.equal(november.currencies[0].amountCents, 5000n);
  assert.deepEqual(november.currencies[0].subscriptions[0].payments.map(({ id }) => id), [renewal.id, original.id]);
  assert.equal(due(buildRecurringWorkspace(afterPriceEdit)).reviewedPaymentMatch, confirmed);

  const claimed = plan({ id: 'other', classification: 'bill', state: 'dismissed', source_payment_id: renewal.id, evidence_ids: [renewal.id] });
  assert.equal(canReviewBillPaymentMatch(due(buildRecurringWorkspace({ ...inputs, plans: [recorded, claimed] })), privateAccount), false);
  const claimedAfterConfirmation = { ...afterPriceEdit, plans: [...afterPriceEdit.plans, claimed] };
  assert.equal(due(buildRecurringWorkspace(claimedAfterConfirmation)).reviewedPaymentMatch, confirmed);
  assert.equal(run(claimedAfterConfirmation).months[0].currencies[0].amountCents, 5000n);
  const split = { ...renewal, splitParent: true };
  assert.equal(canReviewBillPaymentMatch(due(buildRecurringWorkspace({ ...inputs, ledger: [original, split] })), privateAccount), false);

  const removed = { ...inputs, overrides: [{
    bill_id: recorded.id, nominal_date: recorded.anchor_date, ignored_payment_ids: [renewal.id],
    moved_date: null, status: 'expected', updated_at: 'removed',
  }] };
  assert.equal(due(buildRecurringWorkspace(removed)).status, 'expected');
  assert.equal(canReviewBillPaymentMatch(due(buildRecurringWorkspace(removed)), privateAccount), false);
  assert.equal(run(removed).months[0].currencies[0].amountCents, 2500n);
});

test('a current confirmed payee enables exact renewal review beyond the automatic matching window', () => {
  const recorded = plan({ name: 'Renamed subscription', anchor_date: '2025-07-05',
    source_payment_id: 'past-history-window', evidence_ids: ['past-history-window'] });
  const prior = charge('prior', '2025-11-05', 2500, { updatedAt: 'verified' });
  const confirmation = proof({ payment_id: prior.id, payment_date: prior.date, nominal_date: prior.date, payment_revision: 'verified' });
  const early = charge('early', '2026-11-30', 2500);
  const late = charge('late', '2026-12-12', 2500);
  const inputs = { plans: [recorded], overrides: [], accounts: [privateAccount], today, detected: [],
    reviewedPaymentMatches: [confirmation] };
  const due = (ledger, overrides = {}) => buildRecurringWorkspace({ ...inputs, ledger, ...overrides })
    .events.find(({ bill, nominalDate }) => bill.id === recorded.id && nominalDate === '2026-12-05');
  for (const candidate of [early, late]) {
    const event = due([prior, candidate]);
    assert.equal(event.status, 'expected');
    assert.equal(event.date, '2026-12-05');
    assert.equal(event.paymentId, undefined);
    assert.deepEqual(event.reviewableDetectedPayment, { id: candidate.id, date: candidate.date, amountCents: candidate.amountCents });
    assert.equal(canReviewBillPaymentMatch(event, privateAccount), true);
  }

  const claimed = plan({ id: 'other', classification: 'bill', state: 'dismissed', source_payment_id: late.id, evidence_ids: [late.id] });
  const otherEstimate = { id: 'other-detected', name: 'Other pattern', cadence: 'quarterly', currency: 'USD',
    accountId: privateAccount.id, nextDate: '2027-01-04', estimatedAmountCents: 2500, payments: [late] };
  for (const event of [
    due([prior, early, late]),
    due([prior, { ...late, date: '2026-12-13' }]),
    due([prior, { ...late, amountCents: 2600 }]),
    due([prior, { ...late, currency: 'CAD' }]),
    due([prior, { ...late, payee: 'another-merchant' }]),
    due([{ ...prior, updatedAt: 'changed' }, late]),
    due([{ ...prior, providerTransfer: true }, late]),
    due([late]),
    due([prior, late], { reviewedPaymentMatches: [] }),
    due([prior, late], { reviewedPaymentMatches: [{ ...confirmation, bill_id: 'other' }] }),
    due([prior, late], { accounts: [{ ...privateAccount, visibility: 'family' }] }),
    due([prior, late], { plans: [recorded, claimed] }),
    due([prior, late], { detected: [otherEstimate] }),
  ]) {
    assert.equal(event.reviewableDetectedPayment, undefined);
    assert.equal(canReviewBillPaymentMatch(event, privateAccount), false);
  }
});

test('a nearby charge at a different price leaves the one exact renewal available to review', () => {
  const nominalDate = '2026-12-05';
  const recorded = plan({ anchor_date: nominalDate, source_payment_id: 'original', evidence_ids: ['original'] });
  const original = charge('original', '2026-11-05', 2500);
  const different = charge('different', nominalDate, 2600);
  const detected = [{ id: original.id, name: recorded.name, cadence: recorded.cadence, currency: recorded.currency,
    accountId: privateAccount.id, nextDate: '2027-01-05', estimatedAmountCents: 2600, payments: [different, original] }];
  const inputs = { plans: [recorded], accounts: [privateAccount], today, overrides: [], detected };
  for (const posting of ['2026-12-06', '2026-12-11']) {
    const exact = charge('exact', posting, 2500);
    const workspace = buildRecurringWorkspace({ ...inputs, ledger: [original, different, exact] });
    const event = workspace.events.find((item) => item.nominalDate === nominalDate);
    assert.equal(event.paymentId, posting === '2026-12-06' ? exact.id : undefined);
    assert.deepEqual(event.reviewableDetectedPayment, { id: exact.id, date: posting, amountCents: 2500 });
    assert.equal(canReviewBillPaymentMatch(event, privateAccount), true);
    assert.equal(subscriptionPriceChange(workspace.tracked[0]), undefined);
  }
  const changed = buildRecurringWorkspace({ ...inputs, ledger: [original, different] });
  assert.equal(subscriptionPriceChange(changed.tracked[0]).payment.id, different.id);
});

test('two exact debits within seven days leave the renewal open and a confirmed receipt intact', () => {
  const nominalDate = '2026-12-25';
  const recorded = plan({ anchor_date: nominalDate, source_payment_id: 'original', evidence_ids: ['original'] });
  const original = charge('original', '2026-11-25', 2500);
  const early = charge('early', '2026-12-19', 2500);
  const near = charge('near', '2026-12-21', 2500);
  const inputs = { plans: [recorded], accounts: [privateAccount], today, overrides: [], detected: [],
    ledger: [original, early, near] };
  const due = (workspace) => workspace.events.find((item) => item.nominalDate === nominalDate);
  const open = buildRecurringWorkspace(inputs);
  const event = due(open);
  assert.equal(event.status, 'expected');
  assert.equal(event.paymentId, undefined);
  assert.equal(event.hasPossibleMatch, true);
  assert.deepEqual(event.possiblePayments.map(({ id }) => id), [early.id, near.id]);
  assert.equal(canReviewBillPaymentMatch(event, privateAccount), false);
  assert.equal(subscriptionReviewAgenda(open.tracked, open.events, today, true).possiblePayments, 1);
  assert.equal(run(inputs).months[0].month, '2026-11');

  const receipt = proof({ payment_id: near.id, payment_date: near.date, nominal_date: nominalDate });
  const confirmed = { ...inputs, reviewedPaymentMatches: [receipt] };
  assert.equal(due(buildRecurringWorkspace(confirmed)).reviewedPaymentMatch, receipt);
  assert.equal(run(confirmed).months[0].currencies[0].amountCents, 2500n);
});

test('another bill’s payment is excluded before counting eligible renewal choices', () => {
  const nominalDate = '2026-12-25';
  const recorded = plan({ anchor_date: nominalDate, source_payment_id: 'original', evidence_ids: ['original'] });
  const original = charge('original', '2026-11-25', 2500);
  const early = charge('early', '2026-12-19', 2500);
  const near = charge('near', '2026-12-21', 2500);
  for (const [billDate, reserved, available] of [['2026-12-16', early, near], ['2026-12-23', near, early]]) {
    const other = plan({ id: 'one-time', classification: 'bill', cadence: 'once', anchor_date: billDate });
    for (const plans of [[recorded, other], [other, recorded]]) {
      const workspace = buildRecurringWorkspace({ plans, accounts: [privateAccount], today, overrides: [], detected: [],
        ledger: [original, early, near] });
      const event = workspace.events.find((item) => item.nominalDate === nominalDate);
      assert.deepEqual(event.reviewableDetectedPayment, {
        id: available.id, date: available.date, amountCents: available.amountCents,
      });
      assert.equal(canReviewBillPaymentMatch(event, privateAccount), true);
      assert.ok(!event.hasAmbiguousDetectedPayments);
      assert.ok(!event.possiblePayments?.some(({ id }) => id === reserved.id));
      assert.notEqual(event.paymentId, reserved.id);
    }
  }
});

test('adjacent weekly renewals keep their own exact payments', () => {
  const recorded = plan({ anchor_date: '2026-12-07', cadence: 'weekly', source_payment_id: 'original', evidence_ids: ['original'] });
  const original = charge('original', '2026-11-30', 2500);
  const first = charge('first', '2026-12-07', 2500);
  const second = charge('second', '2026-12-14', 2500);
  const workspace = buildRecurringWorkspace({ plans: [recorded], accounts: [privateAccount], today,
    overrides: [], detected: [], ledger: [original, first, second] });
  for (const payment of [first, second]) {
    const event = workspace.events.find(({ nominalDate }) => nominalDate === payment.date);
    assert.equal(event.paymentId, payment.id);
    assert.equal(event.reviewableDetectedPayment.id, payment.id);
    assert.equal(canReviewBillPaymentMatch(event, privateAccount), true);
  }
});

test('an annual payment posted the previous month stays a possible match until confirmed', () => {
  const renewalDate = '2027-01-01';
  const today = '2026-12-29';
  const recorded = plan({ anchor_date: renewalDate, cadence: 'annual', amount_cents: 12000,
    source_payment_id: 'original', evidence_ids: ['original'] });
  const original = charge('original', '2026-01-01', 12000);
  const payment = charge('renewal', '2026-12-25', 12000);
  const inputs = { today, plans: [recorded], overrides: [], accounts: [privateAccount], detected: [], ledger: [original, payment] };
  const pending = buildRecurringWorkspace(inputs);
  const event = pending.events.find(({ nominalDate }) => nominalDate === renewalDate);
  assert.equal(event.status, 'expected');
  assert.equal(event.paymentId, undefined);
  assert.equal(event.hasPossibleMatch, true);
  assert.deepEqual(event.possiblePayments, [{ id: payment.id, date: payment.date, amountCents: 12000 }]);
  const agenda = subscriptionReviewAgenda(pending.tracked, pending.events, today, true);
  assert.equal(agenda.possiblePayments, 1);
  assert.equal(agenda.totals[0].amountCents, 12000);
  assert.deepEqual(buildBillDueAlerts(pending.events, today, renewalDate).map(({ title }) => title), ['Check a possible bill payment']);

  const confirmed = proof({ payment_id: payment.id, payment_date: payment.date, nominal_date: renewalDate, amount_cents: 12000 });
  const completed = buildRecurringWorkspace({ ...inputs, reviewedPaymentMatches: [confirmed] });
  assert.equal(completed.events.find(({ nominalDate }) => nominalDate === renewalDate).status, 'posted');
  assert.deepEqual(buildBillDueAlerts(completed.events, today, renewalDate), []);
  assert.equal(run({ ...inputs, reviewedPaymentMatches: [confirmed] }).months[0].month, '2026-12');
});

test('a quarterly final payment can post after cancellation and count in its posting month', () => {
  const today = '2027-05-03';
  const finalDue = '2027-04-30';
  const recorded = plan({ anchor_date: finalDue, cadence: 'quarterly', cancellation_effective_date: '2027-05-01',
    source_payment_id: 'original', evidence_ids: ['original'] });
  const payment = charge('final', '2027-05-02', 2500);
  const inputs = { today, plans: [recorded], accounts: [privateAccount], detected: [], overrides: [],
    ledger: [charge('original', '2027-01-31', 2500), payment] };
  const pending = buildRecurringWorkspace(inputs);
  const finalEvent = pending.events.find(({ nominalDate }) => nominalDate === finalDue);
  assert.equal(finalEvent.paymentId, payment.id);
  assert.equal(canReviewBillPaymentMatch(finalEvent, privateAccount), true);
  assert.equal(pending.events.some(({ nominalDate }) => nominalDate > finalDue), false);

  const confirmed = proof({ payment_id: payment.id, payment_date: payment.date, nominal_date: finalDue });
  const completed = { ...inputs, reviewedPaymentMatches: [confirmed] };
  assert.equal(buildRecurringWorkspace(completed).events.find(({ nominalDate }) => nominalDate === finalDue).reviewedPaymentMatch, confirmed);
  const [may] = run(completed).months;
  assert.equal(may.month, '2027-05');
  assert.equal(may.currencies[0].subscriptions[0].ended, true);
  assert.equal(may.currencies[0].amountCents, 2500n);
});

test('a changed scheduled price preserves receipts and suggests only later observed detected prices', () => {
  const recorded = plan({ anchor_date: '2026-01-01', cadence: 'quarterly', amount_cents: 12000,
    subscription_price_history: [{ before: '2026-10-01', amount_cents: 10000 }],
    source_payment_id: 'original', evidence_ids: ['original'] });
  const original = charge('original', '2025-10-01', 10000);
  const old = charge('old', '2026-10-01', 10000);
  const inputs = { today: '2027-01-07', plans: [recorded], overrides: [], accounts: [privateAccount], detected: [] };
  const subscription = (ledger, reviewedPaymentMatches = []) =>
    buildRecurringWorkspace({ ...inputs, ledger, reviewedPaymentMatches }).tracked[0];
  assert.equal(subscriptionPriceChange(subscription([original, old])), undefined);
  const receipt = proof({ payment_id: old.id, nominal_date: old.date, payment_date: old.date, amount_cents: 10000 });
  assert.equal(subscriptionPriceChange(subscription([original, old], [receipt])), undefined);
  const confirmed = { ...inputs, ledger: [original, old], reviewedPaymentMatches: [receipt] };
  assert.equal(run(confirmed).months[0].currencies[0].amountCents, 10000n);

  const newPrice = charge('new-price', '2027-01-01', 14000);
  const proposed = subscriptionPriceChange(subscription([original, old, newPrice], [receipt]));
  assert.equal(proposed.payment.id, newPrice.id);
  assert.equal(proposed.payment.amountCents, 14000);
});

test('a detected renewal uses the recorded price for its original due date when explicitly reviewed', () => {
  const nominal = '2027-04-30';
  const moved = '2027-05-08';
  const recorded = plan({ anchor_date: nominal, cadence: 'quarterly', amount_cents: 12000,
    subscription_price_history: [{ before: '2027-05-03', amount_cents: 10000 }],
    source_payment_id: 'original', evidence_ids: ['original'] });
  const original = charge('original', '2027-01-30', 10000);
  const renewal = charge('renewal', '2027-05-01', 10000);
  const inputs = { today: '2027-05-10', plans: [recorded], accounts: [privateAccount], detected: [] };
  const due = (ledger, overrides) => buildRecurringWorkspace({ ...inputs, ledger, overrides })
    .events.find(({ nominalDate }) => nominalDate === nominal);
  const matched = due([original, renewal], []);
  assert.equal(matched.status, 'posted');
  assert.equal(canReviewBillPaymentMatch(matched, privateAccount), true);

  const overrides = [{ bill_id: recorded.id, nominal_date: nominal, moved_date: moved, status: 'expected',
    ignored_payment_ids: [], updated_at: 'moved' }];
  const late = { ...renewal, date: '2027-05-04' };
  for (const marks of [[], overrides]) {
    const event = due([original, late], marks);
    assert.equal(event.paymentId, late.id);
    assert.equal(canReviewBillPaymentMatch(event, privateAccount), true);
    assert.equal(subscriptionPriceChange(event.bill), undefined);
  }
  const pending = due([original, renewal], overrides);
  assert.equal(pending.status, 'expected');
  assert.equal(pending.amountCents, 12000);
  assert.equal(pending.date, moved);
  assert.deepEqual(pending.reviewableDetectedPayment, { id: renewal.id, date: renewal.date, amountCents: 10000 });
  assert.equal(canReviewBillPaymentMatch(pending, privateAccount), true);
  assert.equal(canReviewBillPaymentMatch(due([original, { ...renewal, amountCents: 12000 }], overrides), privateAccount), false);
});

test('candidates, manual paid marks, stale proof and inaccessible or invalid ledger rows remain uncounted', () => {
  const inferredPlan = plan({ anchor_date: '2026-11-05' });
  const inferred = charge('inferred', '2026-11-05', 2500);
  const marked = { bill_id: 'music', nominal_date: '2026-12-05', moved_date: null, status: 'paid', ignored_payment_ids: [], updated_at: 'mark' };
  const workspace = buildRecurringWorkspace({
    detected: [], plans: [inferredPlan], overrides: [marked], accounts: [privateAccount], ledger: [inferred], today,
  });
  assert.ok(workspace.events.some((event) => event.status === 'posted' && !event.reviewedPaymentMatch));

  const hidden = { ...privateAccount, id: 'hidden', is_hidden: true };
  const otherPrivate = { ...privateAccount, id: 'other-private', owner_user_id: 'another-reader' };
  const planned = [
    inferredPlan,
    plan({ id: 'other-reader', user_id: 'another-reader', source_payment_id: 'wrong-reader', evidence_ids: ['wrong-reader'] }),
    plan({ id: 'hidden-account', account_id: 'hidden', source_payment_id: 'hidden-payment', evidence_ids: ['hidden-payment'] }),
    plan({ id: 'other-private-account', account_id: 'other-private', source_payment_id: 'private-payment', evidence_ids: ['private-payment'] }),
    plan({ id: 'saved', source_payment_id: 'split', evidence_ids: ['split', 'wrong-currency', 'unavailable'] }),
  ];
  const result = run({
    plans: planned, overrides: [marked], accounts: [privateAccount, hidden, otherPrivate],
    ledger: [inferred, charge('wrong-reader', '2026-11-05', 2500),
      charge('hidden-payment', '2026-11-05', 2500, { accountId: 'hidden' }),
      charge('private-payment', '2026-11-05', 2500, { accountId: 'other-private' }),
      charge('split', '2026-11-05', 2500, { splitParent: true }),
      charge('wrong-currency', '2026-11-05', 2500, { currency: 'EUR' })],
    reviewedPaymentMatches: [proof({ nominal_date: '2026-11-05', payment_date: '2026-11-05', plan_revision: 'old' }),
      proof({ nominal_date: '2026-12-05', payment_date: '2026-12-05', occurrence_revision: 'mark' })],
    truncated: true,
  });
  assert.deepEqual(result, { months: [], incomplete: true, ambiguous: false });
});
