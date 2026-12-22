import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

const file = new URL('../packages/core/src/domain/budgetTagPlans.ts', import.meta.url).href;
const imports = registerHooks({ resolve(specifier, context, nextResolve) {
  return nextResolve(context.parentURL === file && specifier.startsWith('.') ? `${specifier}.ts` : specifier, context);
} });
const { budgetTagWindows, collectBudgetTagSpending } = await import(file);
imports.deregister();

const householdId = 'household';
const account = { id: 'active', household_id: householdId };
const hidden = { id: 'hidden', household_id: householdId, is_hidden: true };
const other = { id: 'other', household_id: householdId };
const range = { start: '2027-01-01', end: '2027-01-31' };
const vacation = { id: 'vacation', household_id: householdId };
const project = { id: 'project', household_id: householdId };
const quiet = { id: 'quiet', household_id: householdId };
const groups = ['income', 'expense', 'transfer'].map((type) => ({ id: type, type }));
const [income, expense, transfer] = groups.map(({ id }) => ({ id: `cat-${id}`, group_id: id }));
const tags = [vacation, project, quiet];
const categories = [income, expense, transfer];
const scope = { householdId, accountIds: new Set([account.id, hidden.id]) };

function entry(id, amount_cents, fields = {}) {
  const rowAccount = fields.account ?? account;
  const category = fields.category ?? expense;
  return { id, amount_cents, household_id: householdId, date: '2027-01-17', currency: 'USD',
    account: rowAccount, account_id: rowAccount.id, category, category_id: category.id, tags: [vacation],
    is_pending: false, is_hidden: false, deleted_at: null, parent_id: null, transfer_pair_id: null, has_splits: false, ...fields };
}

test('live months compare the same elapsed dates, while past months compare full months', () => {
  assert.deepEqual(budgetTagWindows('2028-03-01', '2028-03-31'), {
    selected: { start: '2028-03-01', end: '2028-03-31' },
    current: { start: '2028-03-01', end: '2028-03-31' }, previous: { start: '2028-02-01', end: '2028-02-29' },
  });
  assert.deepEqual(budgetTagWindows('2027-03-01', '2027-03-14').previous, { start: '2027-02-01', end: '2027-02-14' });
  assert.deepEqual(budgetTagWindows('2027-02-01', '2027-03-14').previous, { start: '2027-01-01', end: '2027-01-31' });
  assert.deepEqual(budgetTagWindows('2027-01-01', '2027-01-05').previous, { start: '2026-12-01', end: '2026-12-05' });
  const future = budgetTagWindows('2027-04-01', '2027-03-14');
  assert.equal(future.current, null);
  assert.deepEqual(future.previous, { start: '2027-03-01', end: '2027-03-14' });
});

test('tag spending counts posted USD allocations once, nets expense credits and leaves report exclusions intact', () => {
  const transactions = [
    entry('hotel', -20_000, { tags: [vacation, project, vacation] }),
    entry('hotel', -20_000, { tags: [vacation, project, vacation] }),
    entry('credit', 3_000, { date: range.end }),
    entry('original', -10_000, { has_splits: true, tags: [vacation] }),
    entry('allocation', -4_000, { parent_id: 'original', tags: [project, vacation] }),
    entry('inherited', -6_000, { parent_id: 'original', tags: [] }),
    entry('untagged', -15_000, { tags: [] }),
    entry('pending', -15_000, { is_pending: true }),
    entry('transfer', -15_000, { transfer_pair_id: 'paired' }),
    entry('categorized transfer', -15_000, { category: transfer }),
    entry('income', 15_000, { category: income }),
    entry('hidden row', -15_000, { is_hidden: true }),
    entry('merged account', -15_000, { account: { ...hidden, merged_into_account_id: other.id } }),
    entry('deleted account', -15_000, { account: { ...account, deleted_at: range.end } }),
    entry('different account', -15_000, { account: other }),
    entry('different currency', -15_000, { currency: 'EUR' }),
    entry('after period', -15_000, { date: '2027-02-01' }),
    entry('different household', -15_000, { household_id: 'another' }),
    entry('unverified allocation', -2_000, { parent_id: 'missing' }),
  ];
  const data = { transactions, tags, categories, groups, truncated: false };
  const summaries = collectBudgetTagSpending(data, range, scope);
  const spending = summaries.get(vacation.id);
  assert.deepEqual([spending.chargesCents, spending.creditsCents, spending.netCents], [30_000, 3_000, 27_000]);
  assert.deepEqual(spending.transactions.map(({ id }) => id), ['hotel', 'allocation', 'inherited', 'credit']);
  assert.equal(summaries.get(project.id).netCents, 24_000);
  assert.equal(summaries.get(quiet.id).netCents, 0);
  assert.equal(summaries.get('removed'), undefined);
  assert.equal(collectBudgetTagSpending({ ...data, truncated: true }, range, scope), null);
});

test('tag limits still count posted spending after an account is hidden from its list', () => {
  const transactions = [entry('charge', -1_234, { account: hidden }), entry('hidden', -23, { account: hidden, is_hidden: true })];
  const data = { transactions, tags, categories, groups, truncated: false };
  assert.equal(collectBudgetTagSpending(data, range, scope).get(vacation.id).netCents, 1_234);
  assert.equal(collectBudgetTagSpending(data, range, { ...scope, accountIds: new Set([account.id]) }).get(vacation.id).netCents, 0);
});

test('refund-only activity is a net credit and exact net can survive an unsupported gross amount', () => {
  const data = { transactions: [entry('refund', 2_400)], tags, categories, groups, truncated: false };
  const credit = collectBudgetTagSpending(data, range, scope).get(vacation.id);
  assert.deepEqual([credit.chargesCents, credit.creditsCents, credit.netCents], [0, 2_400, -2_400]);
  const max = Number.MAX_SAFE_INTEGER;
  const large = collectBudgetTagSpending({ ...data, transactions: [entry('maximum', -max), entry('later', -500), entry('credit', 1_000)] }, range, scope).get(vacation.id);
  assert.ok(Number.isNaN(large.chargesCents));
  assert.equal(large.netCents, max - 500);
});
