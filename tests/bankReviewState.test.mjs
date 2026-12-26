import assert from 'node:assert/strict';
import test from 'node:test';
import { bankReviewStatus } from '../apps/mintea/components/settings/bankReviewState.ts';

test('a bank approval stops prompting and explains that it can still be withdrawn', () => {
  for (const kind of ['split_currency', 'transfer_change', 'transfer_removal']) {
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

test('the removal review explains report effects and automatic restoration', () => {
  const input = { kind: 'transfer_removal', can_restore: false };
  const pending = bankReviewStatus({ ...input, state: 'pending' });
  assert.match(pending.message, /count as income or spending/);
  assert.match(pending.message, /exact bank entry returns/);
  assert.equal(bankReviewStatus({ ...input, state: 'restored' }).label, 'Transfer restored');
});

test('a returned bank entry can be opened without implying the transfer was restored', () => {
  const review = { kind: 'transfer_removal', state: 'applied', can_restore: false };
  const removed = bankReviewStatus({ ...review, applied_transaction_id: null });
  assert.equal(removed.label, 'Applied');
  assert.match(removed.message, /was removed/);
  const returned = bankReviewStatus({ ...review, applied_transaction_id: 'active-entry' });
  assert.equal(returned.label, 'Entry returned');
  assert.match(returned.message, /check the transfer/i);
  assert.doesNotMatch(returned.message, /was removed|restored the match/);
  // The receipt still describes what happened even after a later removal.
  for (const applied_transaction_id of ['active-entry', null]) {
    const receipt = bankReviewStatus({ ...review, state: 'restored', applied_transaction_id });
    assert.equal(receipt.label, 'Transfer restored');
    assert.match(receipt.message, /restored the match/);
  }
});

test('only a matching applied correction offers the old allocations again', () => {
  const input = { kind: 'split_currency', state: 'applied' };
  assert.doesNotMatch(bankReviewStatus({ ...input, can_restore: false }).message, /match again/);
  assert.match(bankReviewStatus({ ...input, can_restore: true }).message, /match again/);
  assert.equal(bankReviewStatus({ ...input, state: 'restored', can_restore: false }).label, 'Split restored');
});
