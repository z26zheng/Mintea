import assert from 'node:assert/strict';
import test from 'node:test';
import {
  allocateSplitCents, calculateReceiptItemSplit, canCalculateReceiptItems, parseReceiptItemAmount, parseSplitHundredths, sameSplitRevision,
} from '../packages/core/src/domain/splits.ts';
import { removeSplits, saveTransactionSplitEdit, splitTransaction } from '../packages/core/src/db/transactionSplits.ts';

test('percentage allocations reconcile exactly with deterministic row-order ties', () => {
  assert.deepEqual(allocateSplitCents(-100, [3334, 3333, 3333]), [-34, -33, -33]);
  assert.deepEqual(allocateSplitCents(2, [1, 1, 1]), [1, 1, 0]);
  assert.deepEqual(allocateSplitCents(10001, [5000, 5000]), [5001, 5000]);
  const safe = Number.MAX_SAFE_INTEGER;
  assert.equal(allocateSplitCents(safe, [3333, 3333, 3334]).reduce((sum, cents) => sum + cents, 0), safe);
});

test('split data entry reads whole cents and hundredths of a percent', () => {
  assert.equal(parseSplitHundredths('33.33'), 3333);
  assert.equal(parseSplitHundredths('-.07'), -7);
  assert.equal(parseSplitHundredths('12.'), 1200);
  for (const input of ['', '1.001', 'ten', '1-2', '1e3', '90071992547409.92']) {
    assert.equal(parseSplitHundredths(input), null);
  }
});

test('split review requires matching original and child revisions regardless of list order', () => {
  const parent = { id: 'original', updated_at: 'parent' };
  const first = { id: 'a', updated_at: 'first' };
  const second = { id: 'b', updated_at: 'second' };
  const reviewed = { parent, children: [first, second] };
  assert.equal(sameSplitRevision(reviewed, parent, [second, first]), true);
  assert.equal(sameSplitRevision(reviewed, parent, [first]), false);
  assert.equal(sameSplitRevision(reviewed, parent, [first, { ...second, updated_at: 'edited' }]), false);
  assert.equal(sameSplitRevision(reviewed, { ...parent, updated_at: 'moved' }, [first, second]), false);
});

test('receipt item prices accept the decimal separator from a phone keyboard', () => {
  assert.equal(parseReceiptItemAmount('19.99'), 1999);
  assert.equal(parseReceiptItemAmount('19,99'), 1999);
  assert.equal(parseReceiptItemAmount(' ,07 '), 7);
  for (const input of ['', '0', '-2', '2.005', '1,234.56', '12..5', '90071992547409.92']) {
    assert.equal(parseReceiptItemAmount(input), null);
  }
});

test('shared tax uses exact proportional cents and saves totals by category', async () => {
  const groceries = 'grocery-category';
  const health = 'health-category';
  const plan = calculateReceiptItemSplit(-3789, [
    { amountCents: 1999, categoryId: groceries, name: 'Temporary receipt item' },
    { amountCents: 1000, categoryId: health },
    { amountCents: 500, categoryId: groceries },
  ]);
  assert.equal(plan.subtotalCents, 3499);
  assert.equal(plan.adjustmentCents, 290);
  assert.deepEqual(plan.allocated.map(({ adjustmentCents }) => adjustmentCents), [166, 83, 41]);
  assert.deepEqual(plan.allocated.map(({ totalCents }) => totalCents), [2165, 1083, 541]);
  assert.deepEqual(plan.parts, [{ categoryId: groceries, amountCents: -2706 }, { categoryId: health, amountCents: -1083 }]);

  const calls = [];
  const client = { rpc: async (method, input) => { calls.push([method, JSON.parse(JSON.stringify(input))]); return { error: null }; } };
  await saveTransactionSplitEdit(client, { id: 'purchase', updated_at: 'reviewed-version' }, [], plan.parts);
  assert.deepEqual(calls, [['save_transaction_split_edit', {
    p_transaction_id: 'purchase', p_expected_updated_at: 'reviewed-version', p_expected_children: [],
    p_parts: [{ category_id: groceries, amount_cents: -2706 }, { category_id: health, amount_cents: -1083 }],
  }]]);
});

test('discount ties use entry order, and zeroed categories stay out of the saved split', () => {
  const tie = calculateReceiptItemSplit(-299, [
    { amountCents: 100, categoryId: 'a' }, { amountCents: 100, categoryId: 'b' }, { amountCents: 100, categoryId: 'a' },
  ]);
  assert.deepEqual(tie.allocated.map(({ adjustmentCents }) => adjustmentCents), [-1, 0, 0]);
  assert.deepEqual(tie.parts, [{ categoryId: 'a', amountCents: -199 }, { categoryId: 'b', amountCents: -100 }]);

  const discount = calculateReceiptItemSplit(-2, [
    { amountCents: 1, categoryId: 'a' }, { amountCents: 201, categoryId: 'b' },
    { amountCents: 1, categoryId: 'a' }, { amountCents: 201, categoryId: null },
  ]);
  assert.deepEqual(discount.allocated.map(({ totalCents }) => totalCents), [0, 1, 0, 1]);
  assert.deepEqual(discount.parts, [{ categoryId: 'b', amountCents: -1 }, { categoryId: null, amountCents: -1 }]);
});

test('the calculator limits receipt edits to ordinary posted and unsplit purchases', () => {
  const purchase = { amount_cents: -100, parent_id: null, has_splits: false, is_pending: false, is_hidden: false,
    deleted_at: null, transfer_pair_id: null, plaid_category: null };
  assert.equal(canCalculateReceiptItems(purchase, null), true);
  assert.equal(canCalculateReceiptItems(purchase, 'expense'), true);
  for (const category of ['transfer', 'income']) assert.equal(canCalculateReceiptItems(purchase, category), false);
  for (const patch of [{ amount_cents: 100 }, { amount_cents: -1 }, { amount_cents: NaN }, { parent_id: 'parent' },
    { has_splits: true }, { is_pending: true }, { is_hidden: true }, { deleted_at: 'now' }, { transfer_pair_id: 'other' },
    { plaid_category: { primary: 'TRANSFER_OUT' } }]) {
    assert.equal(canCalculateReceiptItems({ ...purchase, ...patch }, 'expense'), false);
  }
});

test('receipt math rejects unsafe or unsupported input and handles the largest exact posted amount', () => {
  const first = { amountCents: 100, categoryId: 'a' };
  const second = { amountCents: 200, categoryId: null };
  for (const items of [[first], [{ ...first, amountCents: 0 }, second], [{ ...first, amountCents: 0.5 }, second],
    [{ ...first, amountCents: Number.MAX_SAFE_INTEGER }, second], Array.from({ length: 101 }, () => first)]) {
    assert.equal(calculateReceiptItemSplit(-100, items), null);
  }
  for (const posted of [0, 300, -1, -0.5, -Infinity]) assert.equal(calculateReceiptItemSplit(posted, [first, second]), null);
  const large = calculateReceiptItemSplit(-Number.MAX_SAFE_INTEGER, [first, second]);
  assert.equal(large.parts.reduce((sum, { amountCents }) => sum + BigInt(amountCents), 0n), -BigInt(Number.MAX_SAFE_INTEGER));
  const equal = calculateReceiptItemSplit(-300, [first, second]);
  assert.equal(equal.adjustmentCents, 0);
  assert.deepEqual(equal.parts, [{ categoryId: 'a', amountCents: -100 }, { categoryId: null, amountCents: -200 }]);
});

test('replace and remove each use one atomic RPC and reject fractional, invalid, or uncovered amounts', async () => {
  const calls = [];
  const client = { rpc: async (...args) => { calls.push(args); return { data: [], error: null }; } };
  const parent = { id: 'parent', updated_at: 'parent-revision', amount_cents: -100 };
  const reviewedChildren = [{ id: 'child', updated_at: 'child-revision' }];
  const parts = [{ amountCents: -120, categoryId: 'food' }, { amountCents: 20, categoryId: null }];
  for (const invalid of [[], parts.slice(0, 1), [{ ...parts[0], amountCents: -120.01 }, parts[1]],
    [{ ...parts[0], amountCents: -100 }, { ...parts[1], amountCents: 0 }],
    [{ ...parts[0], amountCents: -121 }, parts[1]]]) {
    await assert.rejects(splitTransaction(client, parent, invalid), /whole-cent|add up/);
  }
  assert.equal(calls.length, 0);
  await splitTransaction(client, parent, parts, reviewedChildren);
  await removeSplits(client, parent, reviewedChildren);
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
    ['save_transaction_split_edit', { p_transaction_id: 'parent', p_expected_updated_at: 'parent-revision', p_expected_children: reviewedChildren, p_parts: [
      { amount_cents: -120, category_id: 'food' }, { amount_cents: 20, category_id: null },
    ] }],
    ['save_transaction_split_edit', { p_transaction_id: 'parent', p_expected_updated_at: 'parent-revision', p_expected_children: reviewedChildren, p_parts: [] }],
  ]);
});
