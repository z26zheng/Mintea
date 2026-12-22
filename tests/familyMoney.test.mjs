import assert from 'node:assert/strict';
import test from 'node:test';

import { familyAccountScope, familyMoneyForCurrency, familyMovement, formatFamilyAmount, scopedFamilyTransactions, sharedAccountKey } from '../apps/mintea/lib/familyMoney.ts';
import { isReportIncome, reportableTransactions, summarizePeriod } from '../packages/core/src/domain/reports.ts';

function account(id, owner_user_id = 'alice', overrides = {}) {
  return { id, owner_user_id, household_id: 'family', visibility: 'family', currency: 'USD', current_balance_cents: 100_00,
    deleted_at: null, merged_into_account_id: null, ...overrides };
}

function transaction(id, account_id, amount_cents, overrides = {}) {
  return { id, account_id, amount_cents, household_id: 'family', date: '2026-12-12', currency: 'USD',
    deleted_at: null, is_hidden: false, is_pending: false, has_splits: false, parent_id: null,
    transfer_pair_id: null, description: id, category: null, ...overrides };
}

const dates = { start: '2026-12-01', end: '2026-12-20' };

const accounts = [
  account('shared-alice'),
  account('shared-bob', 'bob', { current_balance_cents: -20_00 }),
  account('shared-cad', 'bob', { currency: 'CAD', current_balance_cents: 50_00 }),
  account('private-alice', 'alice', { visibility: 'private', current_balance_cents: 2000_00 }),
  account('private-bob', 'bob', { visibility: 'private' }),
  account('other-family', 'alice', { household_id: 'another-family' }),
  account('deleted', 'alice', { deleted_at: '2026-12-10' }),
  account('merged', 'alice', { merged_into_account_id: 'shared-alice' }),
];

test('everyone shares the same family scope while each owner alone manages their accounts', () => {
  const alice = familyAccountScope(accounts, 'family', 'alice');
  const bob = familyAccountScope(accounts, 'family', 'bob');
  assert.deepEqual(alice.shared.map(({ id }) => id), ['shared-alice', 'shared-bob', 'shared-cad']);
  assert.deepEqual(bob.shared, alice.shared);
  assert.deepEqual(alice.owned.map(({ id }) => id), ['shared-alice', 'private-alice']);
  assert.deepEqual(bob.owned.map(({ id }) => id), ['shared-bob', 'shared-cad', 'private-bob']);
});

test('gross shared activity and signed balances are exact and currencies never mix', () => {
  const entries = [
    transaction('in', 'shared-alice', 20_02),
    transaction('out', 'shared-bob', -30_01),
    transaction('cad', 'shared-cad', -7_01, { currency: 'CAD' }),
    transaction('private', 'private-alice', 800_00),
    transaction('other', 'other-family', 900_00),
  ];
  const usd = familyMoneyForCurrency(accounts, entries, 'family', 'USD');
  assert.deepEqual([usd.balanceCents, usd.inCents, usd.outCents, usd.netCents], [80_00, 20_02, 30_01, -999]);
  assert.deepEqual(usd.incoming.map(({ id }) => id), ['in']);
  assert.deepEqual(usd.outgoing.map(({ id }) => id), ['out']);
  const cad = familyMoneyForCurrency(accounts, entries, 'family', 'CAD');
  assert.deepEqual([cad.balanceCents, cad.inCents, cad.outCents, cad.netCents], [50_00, 0, 701, -701]);
});

test('a scoped spending credit raises gross money in and reduces Reports spending without changing net flow', () => {
  const income = { id: 'income', name: 'Salary' };
  const groceries = { id: 'groceries', name: 'Groceries' };
  const types = new Map([['income', 'income'], ['groceries', 'expense'], ['transfer', 'transfer']]);
  const entries = [
    transaction('paycheck', 'shared-alice', 8501_36, { category: income }),
    transaction('grocery-bill', 'shared-bob', -2843_72, { category: groceries }),
    transaction('grocery-return', 'shared-bob', 22_00, { category: groceries }),
    transaction('private-credit', 'private-alice', 25_00, { category: groceries }),
    transaction('pending-credit', 'shared-bob', 10_00, { category: groceries, is_pending: true }),
    transaction('different-currency', 'shared-cad', 8_00, { currency: 'CAD', category: groceries }),
    transaction('different-date', 'shared-bob', 5_00, { date: '2026-12-21', category: groceries }),
    transaction('transfer', 'shared-bob', 1_00, { category: { id: 'transfer' } }),
  ];
  const scoped = scopedFamilyTransactions(entries, accounts, 'family', dates);
  const eligible = reportableTransactions(scoped, types);
  const usFamily = familyMoneyForCurrency(accounts, eligible.map((row) => familyMovement(row, isReportIncome(row, types))), 'family', 'USD');
  const usReport = summarizePeriod(scoped.filter(({ currency }) => currency === 'USD'), types);
  assert.deepEqual([usFamily.inCents, usFamily.outCents, usFamily.netCents], [8523_36, 2843_72, 5679_64]);
  assert.deepEqual([usReport.incomeCents, usReport.spendingCents, usReport.netCents], [8501_36, 2821_72, 5679_64]);
  assert.equal(usFamily.spendingCreditsCents, 22_00);
  assert.deepEqual(usFamily.incoming.map(({ id, categoryName, adjustment }) => [id, categoryName, adjustment]), [
    ['paycheck', 'Salary', null], ['grocery-return', 'Groceries', 'spendingCredit'],
  ]);
  assert.deepEqual(usFamily.movements.map(({ id }) => id), ['paycheck', 'grocery-bill', 'grocery-return']);
});

test('a posted income reversal is gross money out and the evidence retains the split allocation identity', () => {
  const tips = { id: 'tips', name: 'Tips' };
  const types = new Map([['tips', 'income']]);
  const entries = [
    transaction('income', 'shared-bob', 100_00, { category: tips }),
    transaction('original', 'shared-bob', -15_00, { has_splits: true }),
    transaction('reversed', 'shared-bob', -15_00, { parent_id: 'original', category: tips }),
    transaction('orphaned', 'shared-bob', -30_00, { parent_id: 'missing', category: tips }),
  ];
  const scoped = scopedFamilyTransactions(entries, accounts, 'family', dates);
  const eligible = reportableTransactions(scoped, types);
  const family = familyMoneyForCurrency(accounts, eligible.map((row) => familyMovement(row, isReportIncome(row, types))), 'family', 'USD');
  const report = summarizePeriod(scoped, types);
  assert.equal(family.outCents, 15_00);
  assert.equal(family.incomeReversalsCents, 15_00);
  assert.deepEqual(family.outgoing.map(({ id, parent_id, adjustment }) => [id, parent_id, adjustment]), [
    ['reversed', 'original', 'incomeReversal'],
  ]);
  assert.deepEqual([report.incomeCents, report.spendingCents, report.netCents], [85_00, 0, family.netCents]);
});

test('a refreshed account scope removes cached balances and drilldowns after visibility changes', () => {
  const revoked = accounts.map((row) => row.id === 'shared-bob' ? { ...row, visibility: 'private' } : row);
  const alicePreviously = familyAccountScope(accounts, 'family', 'alice');
  const aliceNow = familyAccountScope(revoked, 'family', 'alice');
  assert.notEqual(sharedAccountKey(alicePreviously.shared), sharedAccountKey(aliceNow.shared));
  assert.equal(sharedAccountKey(aliceNow.shared), sharedAccountKey([...aliceNow.shared].reverse()));

  const entries = [transaction('cached', 'shared-bob', -23_21), transaction('allowed', 'shared-alice', -1_25)];
  const usd = familyMoneyForCurrency(revoked, entries, 'family', 'USD');
  assert.equal(usd.balanceCents, 100_00);
  assert.equal(usd.outCents, 125);
  assert.deepEqual(usd.outgoing.map(({ id }) => id), ['allowed']);
});

test('shared scope requires matching family, dates and split parent before applying posted rules', () => {
  const rows = [
    transaction('first-day', 'shared-alice', 8_00, { date: dates.start }),
    transaction('last-day', 'shared-bob', -9_53, { date: dates.end }),
    transaction('too-late', 'shared-bob', -10_00, { date: '2026-12-21' }),
    transaction('incorrect-family', 'shared-alice', -1_00, { household_id: 'another-family' }),
    transaction('pending', 'shared-bob', -11_00, { is_pending: true }),
    transaction('hidden', 'shared-bob', -12_00, { is_hidden: true }),
    transaction('deleted', 'shared-bob', -13_00, { deleted_at: '2026-12-10' }),
    transaction('categorized-transfer', 'shared-bob', -14_00, { category: { id: 'transfer' } }),
    transaction('paired-transfer', 'shared-bob', 15_00, { transfer_pair_id: 'pair' }),
    transaction('parent', 'shared-bob', -20_00, { has_splits: true }),
    transaction('child', 'shared-bob', -3_00, { parent_id: 'parent' }),
    transaction('different-account-child', 'shared-alice', -16_00, { parent_id: 'parent' }),
    transaction('different-currency-child', 'shared-bob', -17_00, { parent_id: 'parent', currency: 'CAD' }),
    transaction('private-parent', 'private-bob', -18_00, { has_splits: true }),
    transaction('private-parent-child', 'shared-bob', -19_00, { parent_id: 'private-parent' }),
  ];
  const eligible = reportableTransactions(scopedFamilyTransactions(rows, accounts, 'family', dates), new Map([['transfer', 'transfer']]));
  assert.deepEqual(eligible.map(({ id }) => id), ['first-day', 'last-day', 'child']);
  const usd = familyMoneyForCurrency(accounts, eligible, 'family', 'USD');
  assert.deepEqual([usd.inCents, usd.outCents, usd.netCents], [800, 1253, -453]);
});

test('invalid or out-of-range totals remain unavailable instead of rounded', () => {
  const large = transaction('large', 'shared-bob', Number.MAX_SAFE_INTEGER);
  const cent = transaction('cent', 'shared-bob', 1);
  const inRange = familyMoneyForCurrency(accounts, [large], 'family', 'USD');
  const outOfRange = familyMoneyForCurrency(accounts, [large, cent], 'family', 'USD');
  const invalid = familyMoneyForCurrency(accounts, [transaction('invalid', 'shared-bob', NaN)], 'family', 'USD');
  assert.equal(inRange.inCents, Number.MAX_SAFE_INTEGER);
  assert.equal(outOfRange.inCents, null);
  assert.equal(outOfRange.netCents, null);
  assert.deepEqual([invalid.inCents, invalid.outCents, invalid.netCents], [null, null, null]);
});


test('currency labels preserve exact minor units even at the safe integer limit', () => {
  assert.equal(formatFamilyAmount(Number.MAX_SAFE_INTEGER, 'USD'), '$90,071,992,547,409.91');
  assert.equal(formatFamilyAmount(Number.MAX_SAFE_INTEGER - 1, 'USD'), '$90,071,992,547,409.90');
  assert.equal(formatFamilyAmount(-1, 'USD'), '-$0.01');
  assert.equal(formatFamilyAmount(1, 'CAD'), 'CA$0.01');
});
