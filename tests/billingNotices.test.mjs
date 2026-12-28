import assert from 'node:assert/strict';
import test from 'node:test';
import { billingPolicy } from '../scripts/financial-notices/billing.mjs';

const paid = charge => ({ status: 'active', cadence: 'monthly', charge, fact: 'paid', closed: false, adjustment: null });
const pending = { ...paid(null), status: 'pending', fact: 'none' };
const failed = { ...paid(1), status: 'past_due', fact: 'payment_failed' };
const stopped = { ...paid(1), status: 'cancelling', fact: 'renewal_stopped' };
const ended = { ...paid(1), status: 'lapsed', fact: 'ended', closed: true };
const refund = { ...paid(1), status: 'refunded', fact: 'refund', adjustment: 11 };
const dispute = { ...paid(1), status: 'revoked', fact: 'dispute', adjustment: 12 };
const won = { ...paid(1), fact: 'dispute_won', adjustment: 12 };
const reversed = { ...paid(1), fact: 'refund_reversed', adjustment: 11 };
const kinds = (source, states) => billingPolicy(source).derive(states).map(item => item.kind);
const rejected = { message: 'Unverified billing history.' };

test('pending and restore reads never bill, a delayed approval or a new term has one receipt', () => {
  for (const source of ['stripe', 'apple', 'google']) {
    assert.deepEqual(kinds(source, [pending, pending, { ...ended, charge: null }]), []);
    assert.deepEqual(kinds(source, [pending, pending, paid(1), paid(1), paid(2), paid(2)]), ['purchase', 'renewal']);
    assert.deepEqual(kinds(source, [paid(1), paid(2), refund, paid(2)]), ['purchase', 'renewal', 'refund']);
    assert.throws(() => kinds(source, [paid(1), paid(2), paid(1)]), rejected);
    assert.throws(() => kinds(source, [paid(1), { ...paid(1), cadence: 'annual' }]), rejected);
    assert.throws(() => kinds(source, [pending, { ...paid(1), cadence: 'annual' }]), rejected);
  }
  const switched = [paid(1), { ...paid(2), cadence: 'annual' }];
  assert.deepEqual(kinds('google', switched), ['purchase', 'renewal']);
  assert.throws(() => kinds('stripe', switched), rejected);
});

test('a retry through grace has one failure notice, a recovery receipt and a fresh episode after a new failure', () => {
  const rows = [paid(1), failed, failed, { ...failed, status: 'lapsed' }, paid(2), paid(2),
    { ...failed, charge: 2 }, { ...ended, charge: 2 }];
  for (const source of ['stripe', 'apple', 'google']) {
    assert.deepEqual(billingPolicy(source).derive(rows), [
      { kind: 'purchase', index: 0, entry: 'sale' },
      { kind: 'payment_failed', index: 1, untilIndex: 4 },
      { kind: 'payment_recovered', index: 4, entry: 'sale', untilIndex: 6 },
      { kind: 'payment_failed', index: 6, untilIndex: 7 },
      { kind: 'ended', index: 7 },
    ]);
    assert.deepEqual(kinds(source, [pending, { ...failed, charge: null }, paid(1)]),
      ['payment_failed', 'payment_recovered']);
    assert.throws(() => kinds(source, [paid(1), failed, paid(1)]), rejected);
    assert.throws(() => kinds(source, [paid(1), { ...failed, charge: 2 }]), rejected);
  }
});

test('a scheduled store change does not close the plan at the predecessor boundary', () => {
  const change = { ...paid(1), fact: 'change_scheduled' };
  const waiting = { ...ended, fact: 'change_pending' };
  const successor = { ...paid(2), cadence: 'annual' };
  for (const store of ['apple', 'google']) {
    assert.deepEqual(billingPolicy(store).derive([paid(1), change, change, waiting, waiting, successor]), [
      { index: 0, kind: 'purchase', entry: 'sale' },
      { index: 1, kind: 'plan_change', untilIndex: 3 },
      { index: 5, kind: 'renewal', entry: 'sale' },
    ]);
    assert.throws(() => kinds(store, [paid(1), waiting, successor]), rejected);
    assert.throws(() => kinds(store, [paid(1), change, waiting, paid(2)]), rejected);
    assert.throws(() => kinds(store, [paid(1), change, waiting, ended]), rejected);
  }
  assert.throws(() => kinds('stripe', [paid(1), change]), rejected);
});

test('a verified withdrawal resolves the exact native change with one notice and no extra receipt', () => {
  const scheduled = { ...paid(1), fact: 'change_scheduled', change: 10 };
  const withdrawn = { ...paid(1), fact: 'change_withdrawn', change: 10 };
  const cancelled = { ...withdrawn, status: 'cancelling' };
  const waiting = { ...scheduled, status: 'lapsed', fact: 'change_pending', closed: true };
  const closed = { ...withdrawn, status: 'lapsed', closed: true };
  for (const store of ['apple', 'google']) {
    assert.deepEqual(billingPolicy(store).derive([paid(1), scheduled, withdrawn, paid(1), paid(2)]), [
      { index: 0, kind: 'purchase', entry: 'sale' },
      { index: 1, kind: 'plan_change', untilIndex: 2 },
      { index: 2, kind: 'plan_change_withdrawn', untilIndex: 4 },
      { index: 4, kind: 'renewal', entry: 'sale' },
    ]);
    assert.deepEqual(kinds(store, [paid(1), scheduled, cancelled, stopped, ended]),
      ['purchase', 'plan_change', 'cancellation']);
    assert.deepEqual(billingPolicy(store).derive([paid(1), scheduled, waiting, closed, ended]), [
      { index: 0, kind: 'purchase', entry: 'sale' },
      { index: 1, kind: 'plan_change', untilIndex: 2 },
      { index: 3, kind: 'ended' },
    ]);

    const rescheduled = { ...scheduled, change: 11 };
    assert.deepEqual(billingPolicy(store).derive([paid(1), scheduled, withdrawn, rescheduled, { ...withdrawn, change: 11 }]), [
      { index: 0, kind: 'purchase', entry: 'sale' },
      { index: 1, kind: 'plan_change', untilIndex: 2 },
      { index: 2, kind: 'plan_change_withdrawn', untilIndex: 3 },
      { index: 3, kind: 'plan_change', untilIndex: 4 },
      { index: 4, kind: 'plan_change_withdrawn' },
    ]);
    const { change: _, ...oldSchedule } = scheduled;
    for (const history of [
      [paid(1), withdrawn],
      [paid(1), oldSchedule, withdrawn],
      [paid(1), scheduled, paid(1)],
      [paid(1), scheduled, stopped],
      [paid(1), scheduled, ended],
      [paid(1), scheduled, { ...withdrawn, charge: 2 }],
      [paid(1), scheduled, { ...withdrawn, change: 0 }],
      [paid(1), scheduled, { ...waiting, change: 11 }],
      [paid(1), scheduled, waiting, withdrawn],
      [paid(1), scheduled, waiting, { ...closed, closed: false }],
      [paid(1), scheduled, withdrawn, scheduled],
      [paid(1), scheduled, withdrawn, rescheduled, withdrawn],
    ]) assert.throws(() => kinds(store, history), rejected);
  }
  assert.throws(() => kinds('stripe', [paid(1), withdrawn]), rejected);
});

test('cancellation, provider-confirmed resumption and a final expiry are different verified decisions', () => {
  const resumed = { ...paid(1), fact: 'renewal_resumed' };
  assert.deepEqual(kinds('stripe', [paid(1), stopped, stopped, ended, ended]), ['purchase', 'cancellation']);
  assert.deepEqual(kinds('stripe', [paid(1), { ...ended, fact: 'cancelled' }]), ['purchase', 'cancellation']);
  assert.deepEqual(kinds('apple', [stopped, stopped]), ['purchase', 'cancellation']);
  assert.deepEqual(billingPolicy('google').derive([paid(1), stopped, resumed, stopped, ended]), [
    { index: 0, kind: 'purchase', entry: 'sale' },
    { index: 1, kind: 'cancellation', untilIndex: 2 },
    { index: 2, kind: 'renewal_resumed', untilIndex: 3 },
    { index: 3, kind: 'cancellation' },
  ]);
  for (const ambiguous of ['none', 'price_increase', 'will_pause', 'paid']) {
    assert.throws(() => kinds('apple', [paid(1), { ...stopped, fact: ambiguous }]), rejected);
  }
  assert.throws(() => kinds('apple', [paid(1), stopped, paid(1)]), rejected);
  assert.throws(() => kinds('apple', [paid(1), ended, paid(2)]), rejected);
});

test('refunds require a successful adjustment for the specific paid term and deduplicate independently', () => {
  assert.deepEqual(billingPolicy('stripe').derive([paid(1), refund, refund, { ...refund, adjustment: 12 }]), [
    { index: 0, kind: 'purchase', entry: 'sale' },
    { index: 1, kind: 'refund', entry: 'refund' },
    { index: 3, kind: 'refund', entry: 'refund' },
  ]);
  assert.deepEqual(kinds('stripe', [paid(1), refund, paid(2), refund, paid(2)]), ['purchase', 'refund', 'renewal']);
  assert.throws(() => kinds('stripe', [paid(1), refund, paid(1)]), rejected);
  assert.throws(() => kinds('stripe', [paid(1), refund, paid(2), { ...refund, charge: 2 }]), rejected);
  for (const fact of ['pending', 'refund_failed', 'cancelled', 'paid']) {
    assert.throws(() => kinds('stripe', [paid(1), { ...refund, fact }]), rejected);
  }
});

test('a disputed charge and a reversed Apple refund require their own exact restoration proof', () => {
  assert.deepEqual(billingPolicy('stripe').derive([paid(1), dispute, dispute, won, won, dispute, paid(1)]), [
    { index: 0, kind: 'purchase', entry: 'sale' },
    { index: 1, kind: 'dispute', untilIndex: 3 },
    { index: 3, kind: 'reversal' },
  ]);
  const closed = { ...refund, closed: true };
  assert.deepEqual(kinds('apple', [paid(1), closed, reversed, reversed, closed, paid(1)]),
    ['purchase', 'refund', 'reversal']);
  for (const [source, history] of [
    ['apple', [paid(1), dispute]], ['google', [paid(1), refund, reversed]], ['stripe', [paid(1), refund, reversed]],
    ['apple', [paid(1), reversed]], ['apple', [paid(1), closed, { ...reversed, adjustment: 99 }]],
    ['stripe', [paid(1), dispute, paid(1)]], ['stripe', [paid(1), dispute, { ...won, charge: 2 }]],
    ['stripe', [paid(1), dispute, { ...won, adjustment: 13 }]],
    ['stripe', [paid(1), dispute, ended, won]],
  ]) assert.throws(() => kinds(source, history), rejected);
});

test('malformed or unsupported histories do not guess a payment, refund or lapse reason', () => {
  assert.throws(() => billingPolicy('unknown'), rejected);
  for (const row of [
    null, {}, { ...paid(1), closed: true }, { ...paid(1), customer: 'private' }, { ...paid(1), cadence: 'week' },
    { ...paid(1), status: 'trialing' }, { ...paid(1), status: 'lapsed' }, { ...paid(1), fact: 'webhook' },
    { ...ended, closed: false }, { ...refund, adjustment: null }, { ...refund, charge: 2 }, paid(false), paid(0),
  ]) assert.throws(() => kinds('stripe', [paid(1), row]), rejected);
});
