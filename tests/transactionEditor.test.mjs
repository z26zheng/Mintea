import assert from 'node:assert/strict';
import test from 'node:test';
import { canUndoTransactionDateEdit, editedTransferDisposition, inverseTransactionEdit, sameTransactionEditorSnapshot, sameTransactionTags } from '../packages/core/src/domain/transactionEditor.ts';

const current = {
  description: 'Bank text',
  notes: null,
  category_id: 'category',
  merchant_id: 'merchant',
  amount_cents: -1205,
  date: '2025-12-19',
  date_overridden: false,
  amount_overridden: false,
  merchant_overridden: false,
  category_overridden: false,
  review_overridden: true,
  is_hidden: false,
  needs_review: true,
  transfer_pair_id: 'other-leg',
};

const paired = { manually_recorded_pair: true, counterpart_updated_at: 'current' };

test('tags are compared as sets, regardless of edit order', () => {
  assert.equal(sameTransactionTags(['a', 'b'], ['b', 'a']), true);
  assert.equal(sameTransactionTags(['a', 'b'], ['b', 'b']), false);
  assert.equal(sameTransactionTags(['a'], ['a', 'a']), true);
});

test('an unchanged transaction revision cannot substitute different edit preconditions', () => {
  const snapshot = {
    transaction: { ...current, id: 'entry', updated_at: 'entry-revision' },
    context: { ...paired, tag_ids: ['a', 'b'], rule_id: 'rule', rule_updated_at: 'rule-revision', rule_enabled: true },
  };
  assert.equal(sameTransactionEditorSnapshot(snapshot, { ...snapshot, context: { ...snapshot.context, tag_ids: ['b', 'a'] } }), true);
  for (const context of [{ tag_ids: ['a'] }, { rule_updated_at: 'other' }, { rule_enabled: false },
    { counterpart_updated_at: null }, { manually_recorded_pair: false }]) {
    assert.equal(sameTransactionEditorSnapshot(snapshot, { ...snapshot, context: { ...snapshot.context, ...context } }), false);
  }
  assert.equal(sameTransactionEditorSnapshot(snapshot, { ...snapshot, transaction: { ...snapshot.transaction, id: 'other' } }), false);
  assert.equal(sameTransactionEditorSnapshot(snapshot, undefined), false);
});

test('undo restores only edited values and the corresponding import override flags', () => {
  assert.deepEqual(inverseTransactionEdit(current, ['keep'], {
    amount_cents: 56, merchant_name: 'new', tag_ids: ['other'], is_hidden: true,
    category_id: null, needs_review: false,
  }), {
    amount_cents: -1205, amount_overridden: false, merchant_id: 'merchant',
    merchant_overridden: false, tag_ids: ['keep'], is_hidden: false,
    category_id: 'category', category_overridden: false, needs_review: true, review_overridden: true,
  });
});

test('undoing an accepted suggestion restores the previous category without reapplying the suggestion', () => {
  assert.deepEqual(inverseTransactionEdit(current, [], { category_id: 'suggested', category_suggestion_count: 3 }), {
    category_id: 'category', category_overridden: false,
  });
});

test('manual pair corrections mirror both legs; ordinary pairs require unlink consent', () => {
  assert.equal(editedTransferDisposition(current, paired, { notes: 'note' }), 'unchanged');
  assert.equal(editedTransferDisposition(current, paired, { amount_cents: -1500 }), 'update-pair');
  assert.equal(editedTransferDisposition(current, paired, { is_hidden: true }), 'confirm-unlink');
  assert.equal(editedTransferDisposition(current, { ...paired, manually_recorded_pair: false }, { date: '2025-12-20' }), 'confirm-unlink');
  assert.equal(editedTransferDisposition(current, { ...paired, counterpart_updated_at: null }, { date: '2025-12-20' }), 'unavailable');
});

test('manual transfer date undo is offered only when it restores both original dates', () => {
  const change = { date: '2025-12-21' };
  const peer = { id: current.transfer_pair_id, date: current.date, updated_at: paired.counterpart_updated_at };
  assert.equal(canUndoTransactionDateEdit(current, paired, change, peer), true);
  assert.equal(canUndoTransactionDateEdit(current, paired, change, { ...peer, date: '2025-12-20' }), false);
  assert.equal(canUndoTransactionDateEdit(current, paired, change, { ...peer, updated_at: 'outdated' }), false);
  assert.equal(canUndoTransactionDateEdit(current, paired, change, undefined), false);
  assert.equal(canUndoTransactionDateEdit({ ...current, transfer_pair_id: null }, paired, change, undefined), true);
  assert.equal(canUndoTransactionDateEdit(current, paired, { amount_cents: -1400 }, undefined), true);
});
