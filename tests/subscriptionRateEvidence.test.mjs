import assert from 'node:assert/strict';
import test from 'node:test';

import { observedSubscriptionRateSavings } from '../apps/mintea/components/subscriptionRateEvidence.ts';

const review = { current: true, plan_revision: 'current', comparable: true, evidence_needs_review: false,
  payment_id: 'posted', payment_date: '2026-12-27', payment_cents: 6_500, baseline_cents: 8_000, confirmed_cents: 6_500 };

test('only a still-comparable posted charge realizes the difference from the previous scheduled rate', () => {
  assert.equal(observedSubscriptionRateSavings(review, 'current'), 1_500);
  assert.equal(observedSubscriptionRateSavings(review, 'newer'), null);
  for (const change of [{ comparable: false }, { current: false }, { evidence_needs_review: true }, { payment_id: null },
    { payment_date: null }, { payment_cents: 7_000 }, { baseline_cents: 6_500 }]) {
    assert.equal(observedSubscriptionRateSavings({ ...review, ...change }, 'current'), null);
  }
});
