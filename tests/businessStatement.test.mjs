import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

import { EMPTY_REPORT_FILTERS, inPersonalReportScope } from '../packages/core/src/domain/reports.ts';

const location = new URL('../packages/core/src/domain/businessStatement.ts', import.meta.url).href;
const hook = registerHooks({ resolve(specifier, context, nextResolve) {
  return nextResolve(context.parentURL === location && specifier.startsWith('.') ? `${specifier}.ts` : specifier, context);
} });
const { buildBusinessStatement, businessStatementCsv } = await import(location);
hook.deregister();

const householdId = 'home';
const account = { id: 'checking', household_id: householdId, name: 'Checking', is_hidden: false };
const family = { ...account, id: 'family', name: 'Shared Credit', visibility: 'family' };
const hidden = { ...account, id: 'hidden', is_hidden: true };
const tags = ['Studio', 'Rental', 'Personal'].map((name) => ({ id: name.toLowerCase(), household_id: householdId, name }));
const [studioTag, rentTag, personalTag] = tags;
const categories = [
  { id: 'rent', name: 'Rent collected', group_id: 'income', household_id: householdId },
  { id: 'repairs', name: 'Repairs', group_id: 'expense', household_id: householdId },
  { id: 'utilities', name: 'Utilities', group_id: 'expense', household_id: householdId },
  { id: 'transfer', name: 'Card payment', group_id: 'transfer', household_id: householdId },
];
const [rent, repairs, utilities, transfer] = categories;
const groups = ['income', 'expense', 'transfer'].map((type) => ({ id: type, type, household_id: householdId }));
const range = { start: '2026-01-15', end: '2026-04-30' };
const filters = { ...EMPTY_REPORT_FILTERS, tagIds: [studioTag.id, rentTag.id, studioTag.id] };
const visible = new Set([account.id, family.id, hidden.id]);

function activity(id, amount_cents, { category = repairs, date = '2026-01-22', ...fields } = {}) {
  return {
    id, household_id: householdId, description: id, category, category_id: category?.id ?? null, account,
    account_id: fields.account?.id ?? account.id, amount_cents, date, currency: 'USD', tags: [studioTag],
    is_hidden: false, is_pending: false, deleted_at: null, parent_id: null, transfer_pair_id: null, has_splits: false,
    ...fields,
  };
}

function statement(transactions, options = {}) {
  return buildBusinessStatement({ data: { transactions, categories, groups, tags, truncated: false },
    filters, currency: 'USD', accountIds: visible, householdId, range, ...options });
}

test('expense credits and income reversals net by category across the selected currency and inclusive dates', () => {
  const rows = [
    activity('rent', 200_000, { date: range.start, category: rent, tags: [studioTag, rentTag, studioTag] }),
    activity('income-reversal', -25_000, { category: rent, tags: [rentTag], account: family }),
    activity('repair', -100_000),
    activity('refund', 15_000, { date: '2026-02-07' }),
    activity('unassigned inflow', 100_000, { category: null }),
    activity('april utilities', -9_999, { date: range.end, category: utilities }),
    activity('before range', 100_000, { date: '2026-01-14', category: rent }),
    activity('foreign currency', 123_456, { currency: 'EUR', category: rent }),
    activity('not tagged', 123_456, { category: rent, tags: [] }),
    activity('unselected tag', 123_456, { category: rent, tags: [personalTag] }),
    activity('paired transfer', -90_000, { transfer_pair_id: 'other' }),
    activity('transfer category', -90_000, { category: transfer }),
    activity('merged account', 9_999, { account: { ...hidden, merged_into_account_id: 'other' }, category: rent }),
    activity('deleted account', 9_999, { account: { ...account, deleted_at: '2026-02-02' }, category: rent }),
    activity('hidden transaction', 9_999, { is_hidden: true, category: rent }),
    activity('pending transaction', 9_999, { is_pending: true, category: rent }),
    activity('removed transaction', 9_999, { deleted_at: '2026-02-02', category: rent }),
    activity('other household', 9_999, { household_id: 'other', category: rent }),
  ];
  const result = statement([...rows, rows[0]]);
  assert.deepEqual([result.incomeCents, result.expenseCents, result.netCents], [175_000, 94_999, 80_001]);
  assert.deepEqual(result.activity.map(({ transaction }) => transaction.id), ['rent', 'income-reversal', 'repair', 'refund', 'unassigned inflow', 'april utilities']);
  assert.deepEqual(result.activity[0].tags, ['Rental', 'Studio']);
  assert.deepEqual(result.incomeCategories.map(({ name, cents }) => [name, cents]), [['Rent collected', 175_000]]);
  assert.deepEqual(result.expenseCategories.map(({ name, cents }) => [name, cents]), [['Repairs', 85_000], ['Utilities', 9_999]]);
  assert.deepEqual(result.uncategorized.map(({ id }) => id), ['unassigned inflow']);
  assert.deepEqual(result.months.map(({ date, incomeCents, expenseCents, netCents }) => [date, incomeCents, expenseCents, netCents]), [
    ['2026-01-01', 175_000, 100_000, 75_000], ['2026-02-01', 0, -15_000, 15_000],
    ['2026-03-01', 0, 0, 0], ['2026-04-01', 0, 9_999, -9_999],
  ]);
});

test('hiding the account list row leaves reports and CSV intact while transaction privacy stays enforced', () => {
  const mine = { ...hidden, owner_user_id: 'alex', visibility: 'private' };
  assert.equal(inPersonalReportScope(mine, householdId, 'alex'), true);
  assert.equal(inPersonalReportScope(mine, householdId, 'jules'), false);
  assert.equal(inPersonalReportScope(family, householdId, 'jules'), true);
  assert.equal(inPersonalReportScope(family, householdId, undefined), false);
  assert.equal(inPersonalReportScope(family, 'other', 'alex'), false);
  assert.equal(inPersonalReportScope({ ...mine, deleted_at: range.end }, householdId, 'alex'), false);
  assert.equal(inPersonalReportScope({ ...family, merged_into_account_id: 'other' }, householdId, 'alex'), false);
  const rows = [activity('purchase', -487, { account: mine }), activity('excluded', -999, { account: mine, is_hidden: true })];
  const result = statement(rows, { filters: { ...filters, accountIds: [mine.id] } });
  assert.equal(result.expenseCents, 487);
  assert.match(businessStatementCsv(result), /purchase/);
  assert.doesNotMatch(businessStatementCsv(result), /excluded/);
  assert.equal(statement(rows, { accountIds: new Set([account.id, family.id]) }).activity.length, 0);
});

test('splits count only selected allocations, with existing inheritance and without counting original rows', () => {
  const rows = [
    activity('parent', -9_000, { has_splits: true, tags: [rentTag] }),
    activity('repair allocation', -6_000, { parent_id: 'parent', tags: [studioTag] }),
    activity('utilities allocation', -3_000, { parent_id: 'parent', tags: [], category: utilities }),
    activity('other parent', -9_000, { has_splits: true, tags: [] }),
    activity('explicit allocation', -5_000, { parent_id: 'other parent' }),
    activity('personal allocation', -4_000, { parent_id: 'other parent', tags: [] }),
    activity('orphan allocation', -4_000, { parent_id: 'orphan' }),
    activity('hidden parent', -4_000, { is_hidden: true, has_splits: true }),
    activity('hidden allocation', -4_000, { parent_id: 'hidden parent' }),
    activity('transfer parent', -4_000, { transfer_pair_id: 'paired', has_splits: true }),
    activity('transfer allocation', -4_000, { parent_id: 'transfer parent' }),
  ];
  const result = statement(rows);
  assert.deepEqual(result.activity.map(({ transaction, tags }) => [transaction.id, tags]), [
    ['repair allocation', ['Rental', 'Studio']], ['utilities allocation', ['Rental']], ['explicit allocation', ['Studio']],
  ]);
  assert.equal(result.expenseCents, 14_000);
  const narrowed = statement(rows, { filters: { ...filters, categoryIds: [utilities.id] } });
  assert.deepEqual(narrowed.activity.map(({ transaction }) => transaction.id), ['utilities allocation']);
  assert.equal(narrowed.expenseCents, 3_000);
});

test('incomplete data, lost selected accounts or tags, and absent tag selection withhold the statement', () => {
  const rows = [activity('tagged', -5_000)];
  assert.equal(statement(rows, { filters: EMPTY_REPORT_FILTERS }), null);
  assert.equal(statement(rows, { filters: { ...filters, tagIds: ['studio', 'removed'] } }), null);
  assert.equal(statement(rows, { filters: { ...filters, accountIds: ['former'] } }), null);
  assert.equal(statement(rows, { data: { transactions: rows, categories, groups, tags, truncated: true } }), null);
  assert.equal(statement(rows, { filters: { ...filters, tagIds: ['personal'] } }).activity.length, 0);
  const narrowed = statement([rows[0], activity('shared charge', -7_000, { account: family })], {
    filters: { ...filters, accountIds: [family.id] },
  });
  assert.equal(narrowed.expenseCents, 7_000);
});

test('exact category and period totals retain refunds through a large intermediate amount', () => {
  const max = Number.MAX_SAFE_INTEGER;
  const rows = [activity('first', -max), activity('second', -100), activity('refund', 250)];
  const result = statement(rows);
  assert.equal(result.expenseCents, max - 150);
  assert.equal(result.expenseCategories[0].cents, max - 150);
  assert.equal(result.months[0].expenseCents, max - 150);
  assert.ok(Number.isNaN(statement(rows.slice(0, 2)).expenseCents));
});

test('CSV contains each reviewed allocation once and preserves exact signs and spreadsheet-safe text', () => {
  const result = statement([
    activity('refund', 1_234, { description: '=1+2', tags: [studioTag, rentTag], notes: 'omit private notes' }),
    activity('income reversal', -12, { category: rent }),
    activity('unknown', 999, { category: null }),
    activity('split source', -500, { has_splits: true, tags: [studioTag] }),
    activity('split detail', -500, { parent_id: 'split source', tags: [] }),
    activity('skip transfer', 10_000, { category: transfer }),
  ]);
  const csv = businessStatementCsv(result);
  assert.match(csv, /2026-01-22,'=1\+2,Checking,Repairs,Rental \| Studio,USD,No,,-12\.34,/);
  assert.match(csv, /income reversal,Checking,Rent collected,Studio,USD,No,-0\.12,,/);
  assert.match(csv, /unknown,Checking,Uncategorized,Studio,USD,No,,,9\.99/);
  assert.match(csv, /split detail,Checking,Repairs,Studio,USD,Yes,,5\.00,/);
  assert.doesNotMatch(csv, /skip transfer|split source|omit private notes/);
});
