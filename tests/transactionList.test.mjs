import assert from 'node:assert/strict';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import {
  normalizeBulkMerchantName,
  reviewBulkMerchantSelection,
  transactionChangeExpression,
  transactionSearchExpression,
  transactionSelectionIsCurrent,
} from '../packages/core/src/domain/transactionList.ts';

test('a merchant review admits pending rows and requires one account for the eligible subset', () => {
  const row = { account_id: 'first', parent_id: null, transfer_pair_id: null, has_splits: false, is_hidden: false, deleted_at: null };
  const pending = { ...row, is_pending: true };
  const excluded = [{ ...row, parent_id: 'split' }, { ...row, has_splits: true }, { ...row, transfer_pair_id: 'pair' },
    { ...row, is_hidden: true }, { ...row, deleted_at: '2026-10-01' }];
  assert.deepEqual(reviewBulkMerchantSelection([row, pending, ...excluded]), {
    eligible: [row, pending], accountId: 'first', countsByAccount: new Map([['first', 2]]), skipped: 5,
  });
  const mixed = reviewBulkMerchantSelection([row, { ...pending, account_id: 'second' }]);
  assert.deepEqual(mixed.countsByAccount, new Map([['first', 1], ['second', 1]]));
  assert.equal(mixed.accountId, null);
});

test('merchant names normalize spacing and reject blank, control, or overlong input', () => {
  assert.equal(normalizeBulkMerchantName('  Café\t  Central  '), 'Café Central');
  assert.equal(normalizeBulkMerchantName('a'.repeat(80)), 'a'.repeat(80));
  assert.equal(normalizeBulkMerchantName('a'.repeat(81)), null);
  assert.equal(normalizeBulkMerchantName(' \n '), null);
  assert.equal(normalizeBulkMerchantName('Unsafe\u0000name'), null);
});

test('PostgREST search has separate merchant matching and quoted ledger operands', () => {
  const formatted = transactionSearchExpression('  Café, Inc ("A") \\ %_*  ');
  const operand = formatted.or.match(/^description\.imatch\.("(?:[^"\\]|\\.)*")/u)?.[1];
  assert.ok(operand);
  assert.equal(JSON.parse(operand), formatted.pattern);
  assert.equal(formatted.or, [
    `description.imatch.${operand}`,
    `original_description.imatch.${operand}`,
    `notes.imatch.${operand}`,
    'merchant_search.not.is.null',
  ].join(','));
  assert.equal(transactionSearchExpression('   '), null);
});

test('PostgreSQL matches search text literally and case-insensitively', async () => {
  const db = new PGlite();
  try {
    for (const [term, match, miss] of [
      ['café, inc ("A")', 'Café, Inc ("a") receipt', 'CAFÉ INC A receipt'],
      ['%_*', 'Discount %_* approved', 'Discount XYZ approved'],
      ['A\\B', 'Transfer A\\B', 'Transfer AB'],
      ['a|b.', 'Shop a|b.', 'Shop ab.'],
      ['^Plus+$', 'Plan ^Plus+$', 'Plan Plus'],
    ]) {
      const { pattern } = transactionSearchExpression(term);
      const { rows } = await db.query(
        'select $1::text ~* $3::text as matching, $2::text ~* $3::text as missing',
        [match, miss, pattern],
      );
      assert.deepEqual(rows, [{ matching: true, missing: false }], term);
    }
  } finally {
    await db.close();
  }
});

test('bulk change conditions skip rows that already match the action', () => {
  const category = '12345678-1234-1234-1234-0123456789ab';
  assert.equal(
    transactionChangeExpression({ category_id: category, needs_review: false }),
    `category_id.is.null,category_id.neq.${category},needs_review.eq.true`,
  );
  assert.equal(transactionChangeExpression({ is_hidden: false }), 'is_hidden.eq.true');
  assert.equal(transactionChangeExpression({ needs_review: false }), 'needs_review.eq.true');
  assert.equal(transactionChangeExpression({ category_id: null }), 'category_id.not.is.null');
  assert.equal(transactionChangeExpression({}), null);
});

test('selection survives loading more pages but expires on filter or data changes', () => {
  const first = { id: 'page-1' };
  const second = { id: 'page-2' };
  const selection = { key: 'activity', pages: [first] };
  assert.equal(transactionSelectionIsCurrent(selection, 'activity', [first, second]), true);
  assert.equal(transactionSelectionIsCurrent(selection, 'hidden', [first]), false);
  assert.equal(transactionSelectionIsCurrent(selection, 'activity', [{ id: 'new-data' }]), false);
  assert.equal(transactionSelectionIsCurrent(selection, 'activity', undefined), false);
  assert.equal(transactionSelectionIsCurrent({ ...selection, pages: [first, second] }, 'activity', [first]), false);
});

test('ledger visibility changes exclude pending, split, and matched transfer transactions', async () => {
  const { canBulkChangeVisibility } = await import('../packages/core/src/domain/transactionList.ts');
  const plain = { parent_id: null, has_splits: false, transfer_pair_id: null, is_pending: false };
  assert.equal(canBulkChangeVisibility(plain), true);
  for (const patch of [
    { parent_id: 'parent' }, { has_splits: true }, { transfer_pair_id: 'pair' }, { is_pending: true },
  ]) {
    assert.equal(canBulkChangeVisibility({ ...plain, ...patch }), false);
  }
});

test('bulk undo uses only changed rows and their post-operation revisions', async () => {
  const { ledgerBulkUndo, ledgerBulkMessage } = await import('../packages/core/src/domain/transactionList.ts');
  const rows = [{ id: 'first', updated_at: 'before' }, { id: 'second', updated_at: 'before' }];
  const result = { changed: [{ id: 'first', updated_at: 'after' }], stale: 0, unsupported: 1, unchanged: 0 };
  assert.deepEqual(ledgerBulkUndo({ action: 'hide', rows, expectedHidden: false }, result), {
    action: 'restore', rows: result.changed, expectedHidden: true,
  });
  assert.deepEqual(ledgerBulkUndo({ action: 'unreview', rows, expectedHidden: false }, result), {
    action: 'review', rows: result.changed, expectedHidden: false,
  });
  assert.equal(ledgerBulkUndo({ action: 'untag', rows, expectedHidden: false }, result), null);
  assert.deepEqual(ledgerBulkUndo({ action: 'untag', rows, expectedHidden: true, referenceId: 'tag' }, result), {
    action: 'tag', rows: result.changed, expectedHidden: true, referenceId: 'tag',
  });
  assert.deepEqual(ledgerBulkUndo({ action: 'tag', rows, expectedHidden: false, referenceId: 'tag' }, result), {
    action: 'untag', rows: result.changed, expectedHidden: false, referenceId: 'tag',
  });
  assert.match(ledgerBulkMessage('hide', result), /Hidden 1 transaction.*1 aren’t eligible/);
});
