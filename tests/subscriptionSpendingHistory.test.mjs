import assert from 'node:assert/strict';
import test from 'node:test';

import { buildRecurringWorkspace, subscriptionSpendingHistory } from '../packages/core/src/domain/recurring.ts';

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
  plans: [], overrides: [], reviewedPaymentMatches: [], ledger: [], accounts: [privateAccount, sharedAccount], scope, today, truncated: false, ...overrides,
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
