import assert from 'node:assert/strict';
import test from 'node:test';
import { bankReviewStatus } from '../apps/mintea/components/settings/bankReviewState.ts';

test('a bank approval stops prompting and explains that it can still be withdrawn', () => {
  for (const kind of ['split_currency', 'transfer_change']) {
    const input = { kind, can_restore: false };
    const before = bankReviewStatus({ ...input, state: 'pending' });
    assert.equal(before.label, 'Needs review');
    assert.match(before.message, kind === 'split_currency' ? /split/ : /unlink/);
    const approved = bankReviewStatus({ ...input, state: 'approved' });
    assert.equal(approved.label, 'Approved');
    assert.match(approved.message, /withdraw approval/);
    assert.doesNotMatch(approved.message, /approving|approve to/i);
  }
});

test('only a matching applied correction offers the old allocations again', () => {
  const input = { kind: 'split_currency', state: 'applied' };
  assert.doesNotMatch(bankReviewStatus({ ...input, can_restore: false }).message, /match again/);
  assert.match(bankReviewStatus({ ...input, can_restore: true }).message, /match again/);
  assert.equal(bankReviewStatus({ ...input, state: 'restored', can_restore: false }).label, 'Split restored');
});
