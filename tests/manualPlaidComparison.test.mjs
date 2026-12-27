import assert from 'node:assert/strict';
import test from 'node:test';

import { canCompareManualPlaidAccounts, compareManualPlaidActivity } from '../packages/core/src/domain/manualPlaidComparison.ts';

const scope = { readerId: 'reader', householdId: 'home' };
const manual = { id: 'manual', owner_user_id: 'reader', household_id: 'home', visibility: 'private', type: 'depository',
  currency: 'USD', deleted_at: null, merged_into_account_id: null, is_hidden: false, include_in_net_worth: true,
  is_manual: true, is_asset: true, plaid_item_id: null, plaid_account_id: null, name: 'Spending', current_balance_cents: 8_500 };
const linked = { ...manual, id: 'linked', is_manual: false, plaid_item_id: 'item', plaid_account_id: 'bank-account',
  name: 'Checking', current_balance_cents: 9_125 };
const entry = (account, date, cents, description) => ({
  account_id: account.id, household_id: account.household_id, plaid_transaction_id: account.is_manual ? null : `bank-row-${date}`,
  currency: account.currency, date, amount_cents: cents, original_description: description, category_id: null, category: null,
  is_pending: false, is_hidden: false, deleted_at: null, parent_id: null, has_splits: false, plaid_split_adjustment: false,
  transfer_pair_id: null, date_overridden: false, amount_overridden: false, plaid_category: null,
});
const purchases = (account) => [
  entry(account, '2026-12-03', -2_404, 'Willow Coffee'),
  entry(account, '2026-12-07', -5_091, 'Juniper  Grocer'),
  entry(account, '2026-12-17', -8_080, 'Maple Bookshop'),
];
const compare = (manualRows, linkedRows) => compareManualPlaidActivity(manual, linked, scope, manualRows, linkedRows);

test('owned compatible accounts match distinct exact posted purchases across multiple dates', () => {
  const rows = purchases(linked).reverse().map((row) => ({ ...row, original_description: row.original_description.toUpperCase() }));
  assert.deepEqual(compare(purchases(manual), rows), {
    matches: 3, firstDate: '2026-12-03', lastDate: '2026-12-17', examples: [
      { date: '2026-12-17', cents: -8_080 }, { date: '2026-12-07', cents: -5_091 }, { date: '2026-12-03', cents: -2_404 },
    ],
  });
  assert.equal(canCompareManualPlaidAccounts({ ...manual, visibility: 'family' }, { ...linked, visibility: 'family' }, scope), true);
});

test('only the current owner can compare eligible manual and Plaid accounts within one scope', () => {
  for (const patch of [
    { owner_user_id: 'another-reader' }, { household_id: 'other-home' }, { visibility: 'family' }, { currency: 'CAD' },
    { type: 'credit' }, { is_asset: false }, { deleted_at: '2026-12-12' }, { merged_into_account_id: 'survivor' },
    { is_hidden: true }, { include_in_net_worth: false }, { is_manual: true }, { plaid_item_id: null }, { plaid_account_id: null },
  ]) {
    assert.equal(canCompareManualPlaidAccounts(manual, { ...linked, ...patch }, scope), false, JSON.stringify(patch));
  }
  assert.equal(canCompareManualPlaidAccounts({ ...manual, plaid_item_id: 'old-item' }, linked, scope), false);
  assert.equal(canCompareManualPlaidAccounts(manual, linked, { ...scope, householdId: 'other-home' }), false);
  assert.equal(canCompareManualPlaidAccounts({ ...manual, owner_user_id: 'other-reader' }, { ...linked, owner_user_id: 'other-reader' }, scope), false);
});

test('pending, removed, hidden, split, adjusted, transfer and mismatched rows cannot establish overlap', () => {
  for (const patch of [
    { is_pending: true }, { deleted_at: '2026-12-21' }, { is_hidden: true }, { parent_id: 'parent' }, { has_splits: true },
    { date_overridden: true }, { amount_overridden: true }, { plaid_split_adjustment: true }, { transfer_pair_id: 'peer' },
    { category_id: 'transfer', category: { group: { type: 'transfer' } } }, { category_id: 'unavailable' },
    { plaid_category: { primary: 'TRANSFER_OUT' } }, { plaid_transaction_id: null }, { account_id: 'other' },
    { household_id: 'other' }, { currency: 'CAD' }, { date: '2026-12-18' }, { amount_cents: -8_081 },
  ]) {
    const rows = purchases(linked);
    rows[2] = { ...rows[2], ...patch };
    assert.equal(compare(purchases(manual), rows), null, JSON.stringify(patch));
  }
  const asTransfers = (acct) => purchases(acct).map((row) => ({ ...row, original_description: `ACH debit ${row.original_description}` }));
  assert.equal(compare(asTransfers(manual), asTransfers(linked)), null);
});

test('sparse matches, repeated signatures and concentrated purchases remain inconclusive', () => {
  const manualRows = purchases(manual);
  const linkedRows = purchases(linked);
  assert.equal(compare(manualRows.slice(0, 2), linkedRows), null);
  assert.equal(compare(manualRows, [...linkedRows, linkedRows[1]]), null);
  assert.equal(compare(manualRows, [...linkedRows,
    entry(linked, '2026-12-08', -800, 'Redwood Cafe'), entry(linked, '2026-12-09', -721, 'Cedar Dairy'),
    entry(linked, '2026-12-10', -502, 'Birch Cinema'),
  ]), null);
  const sameDay = (account) => purchases(account).map((row) => ({ ...row, date: '2026-12-03' }));
  assert.equal(compare(sameDay(manual), sameDay(linked)), null);
  const recurring = (account) => purchases(account).map((row) => ({ ...row, original_description: 'Willow Coffee' }));
  assert.equal(compare(recurring(manual), recurring(linked)), null);
});
