import assert from 'node:assert/strict';
import test from 'node:test';
import { derive, examples, notices } from '../scripts/financial-notices/transfers.mjs';

const consent = { type: 'consent', rule: 1, termsVersion: 1 };
const schedule = { type: 'schedule', rule: 1, revision: 1, occurrence: 1, replaces: null };
const occurrence = {
  type: 'occurrence', rule: 1, occurrence: 1, status: 'submitting', reason: null, authorized: true,
  verifiedDebit: false, linkedCredit: false, reviewRequired: false, recovery: null,
};
const settled = { ...occurrence, status: 'settled', verifiedDebit: true, linkedCredit: true };
const paused = { type: 'rule', rule: 1, revision: 2, action: 'paused', reason: 'owner' };
const revoked = { ...paused, action: 'revoked' };
const withdrawn = { type: 'withdrawal', rule: 1 };
const kinds = (...states) => derive(states).map(({ kind }) => kind);
const invalid = { message: 'Invalid transfer notice evidence.' };

test('offline examples cover each notice and use fixed private copy and the right timing', () => {
  const exampleKinds = new Set(examples.flatMap(history => derive(history).map(({ kind }) => kind)));
  assert.deepEqual(exampleKinds, new Set(Object.keys(notices)));
  for (const [kind, notice] of Object.entries(notices)) {
    assert.match(kind, /^[a-z]+(?:_[a-z]+)+$/);
    assert.deepEqual(Object.keys(notice).sort(), ['action', 'body', 'preview', 'subject', 'timing']);
    for (const field of ['subject', 'preview', 'body', 'action']) {
      assert.equal(typeof notice[field], 'string');
      assert.ok(notice[field].length > 0);
      assert.doesNotMatch(notice[field], /https?:|\$|[^\s]+@[^\s]+|unsubscribe/i);
    }
    assert.equal(notice.timing, ['transfer_debit_scheduled', 'transfer_schedule_changed'].includes(kind)
      ? 'before_execution' : 'at_event');
  }
});

test('database authorization, a lost reply and a pending linked credit do not imply settlement', () => {
  const pending = { ...occurrence, status: 'pending', verifiedDebit: true, linkedCredit: true };
  const history = [consent, schedule, occurrence, { ...occurrence, status: 'unknown' }, pending, pending];
  assert.deepEqual(derive(history), [
    { index: 0, kind: 'transfer_consent_confirmed' },
    { index: 1, kind: 'transfer_debit_scheduled', untilIndex: 2 },
  ]);
  assert.deepEqual(derive([...history, settled, settled]).at(-1), { index: 6, kind: 'transfer_settled' });
  for (const unsupported of [{ verifiedDebit: false }, { linkedCredit: false }, { reviewRequired: true }, { authorized: false }]) {
    assert.throws(() => derive([...history, { ...settled, ...unsupported }]), invalid);
  }
});

test('paused, revoked and withdrawn schedules close the actionable notice and cannot start a debit', () => {
  for (const [action, kind] of [
    [paused, 'transfer_schedule_paused'],
    [revoked, 'transfer_schedule_cancelled'],
    [withdrawn, 'transfer_authorization_withdrawn'],
  ]) {
    assert.deepEqual(derive([consent, schedule, action]), [
      { index: 0, kind: 'transfer_consent_confirmed' },
      { index: 1, kind: 'transfer_debit_scheduled', untilIndex: 2 },
      { index: 2, kind },
    ]);
    assert.throws(() => derive([consent, schedule, action, occurrence]), invalid);
    assert.deepEqual(kinds(consent, schedule, occurrence, action, settled),
      ['transfer_consent_confirmed', 'transfer_debit_scheduled', kind, 'transfer_settled']);
  }
});

test('a new date requires a current confirmed schedule and retains the first supersession boundary', () => {
  const resumed = { ...paused, revision: 3, action: 'resumed', reason: null };
  const changed = { ...schedule, revision: 3, occurrence: 2, replaces: 1 };
  assert.deepEqual(derive([consent, schedule, paused, resumed, changed, { ...revoked, revision: 4 }]), [
    { index: 0, kind: 'transfer_consent_confirmed' },
    { index: 1, kind: 'transfer_debit_scheduled', untilIndex: 2 },
    { index: 2, kind: 'transfer_schedule_paused', untilIndex: 3 },
    { index: 4, kind: 'transfer_schedule_changed', untilIndex: 5 },
    { index: 5, kind: 'transfer_schedule_cancelled' },
  ]);
  const freshConsent = { ...consent, rule: 2 };
  const replacement = { ...schedule, rule: 2, occurrence: 2, replaces: 1 };
  assert.deepEqual(derive([consent, schedule, revoked, freshConsent, replacement]).at(-1),
    { index: 4, kind: 'transfer_schedule_changed' });
  for (const history of [
    [consent, schedule, changed],
    [consent, schedule, { ...changed, revision: 1 }],
    [consent, schedule, paused, resumed, { ...changed, revision: 2 }],
    [consent, schedule, occurrence, revoked, freshConsent, replacement],
    [consent, schedule, freshConsent, replacement],
  ]) assert.throws(() => derive(history), invalid);
});

test('a recorded return can follow completion only with verified operator evidence', () => {
  const held = { ...settled, status: 'unknown', reviewRequired: true };
  const returned = { ...occurrence, status: 'returned', reason: 'provider', verifiedDebit: true };
  const reversed = { ...returned, linkedCredit: true, recovery: 'returned' };
  assert.equal(kinds(consent, schedule, occurrence, returned).at(-1), 'transfer_returned');
  assert.deepEqual(kinds(consent, schedule, occurrence, settled, held, reversed, reversed),
    ['transfer_consent_confirmed', 'transfer_debit_scheduled', 'transfer_settled', 'transfer_reversed']);
  assert.throws(() => derive([consent, schedule, occurrence, settled, held, { ...reversed, recovery: null }]), invalid);
  assert.throws(() => derive([consent, schedule, occurrence, settled, held, settled]), invalid);
  const rechecked = { ...held, reviewRequired: false, recovery: 'recheck' };
  assert.deepEqual(kinds(consent, schedule, occurrence, settled, held, rechecked, settled),
    ['transfer_consent_confirmed', 'transfer_debit_scheduled', 'transfer_settled']);
});

test('definitive failures and due-date skips differ from retrying status checks', () => {
  const skipped = { ...occurrence, status: 'skipped', authorized: false, reason: 'unverified-balance' };
  const unknown = { ...occurrence, status: 'unknown' };
  const failed = { ...occurrence, status: 'failed', reason: 'provider' };
  assert.equal(kinds(consent, schedule, skipped).at(-1), 'transfer_skipped');
  assert.equal(kinds(consent, schedule, occurrence, unknown, unknown, failed, failed).at(-1), 'transfer_failed');
  assert.equal(kinds(consent, schedule, occurrence, unknown).at(-1), 'transfer_debit_scheduled');
  for (const reason of ['missed-date', 'inactive']) {
    assert.deepEqual(kinds(consent, { ...skipped, reason }), ['transfer_consent_confirmed']);
  }
  assert.throws(() => derive([consent, schedule, skipped, occurrence]), invalid);
  assert.throws(() => derive([consent, schedule, occurrence, failed, settled]), invalid);
});

test('unproven or non-minimal evidence always fails with a generic error', () => {
  const getter = { ...consent };
  Object.defineProperty(getter, 'termsVersion', { get() { throw new Error('private evidence'); } });
  for (const history of [
    [],
    [schedule],
    [consent, occurrence],
    [{ ...consent, termsVersion: 2 }],
    [{ ...consent, ownerEmail: 'fictional@example.test' }],
    [{ ...consent, rule: 'provider_reference' }],
    [consent, { ...schedule, replaces: 42 }],
    [consent, { ...schedule, effectiveAt: 'outside-service-fields' }],
    [getter],
    [consent, schedule, { ...occurrence, type: ['occurrence'] }],
    [consent, schedule, { ...occurrence, status: undefined }],
    [consent, schedule, { ...occurrence, status: 'imported' }],
    [consent, schedule, { ...occurrence, occurrence: 2 }],
    [consent, consent],
  ]) assert.throws(() => derive(history), invalid);
});
