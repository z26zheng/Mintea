import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

const budgetUrl = new URL('../packages/core/src/db/budget.ts', import.meta.url);
const adapters = {
  './client': 'export function unwrap(result) { return result.data; }',
  './accounts': 'export function fetchAccounts(client) { return client.readAccounts(); }',
  './reports': 'export function fetchReportPeriod(client, range, _, scope) { return client.readPeriod(range, scope); }',
};
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  if (context.parentURL !== budgetUrl.href) return nextResolve(specifier, context);
  const adapter = adapters[specifier];
  if (adapter) return { url: `data:text/javascript,${encodeURIComponent(adapter)}`, shortCircuit: true };
  return nextResolve(specifier + '.ts', context);
} });
const { applyReviewedBudgetCarry, fetchBudgetSpending, fetchBudgetSuggestions, fetchBudgetSuggestionHistory, fetchReviewedBudgetCarry,
  fetchReviewedBudgetSuggestionHistory } = await import(budgetUrl.href);
hooks.deregister();

const category = { id: 'groceries', group_id: 'expense', name: 'Groceries' };

test('reviewed carry sends exact source, destination and spending revisions without an editable base', async () => {
  const calls = [];
  const result = await applyReviewedBudgetCarry({ rpc(name, input) { calls.push([name, input]); return { data: 1 }; } }, {
    householdId: 'home', month: '2024-02', sourceRevision: 'spend-1', rows: [{
      categoryId: 'groceries', categoryUpdatedAt: 'cat-1', sourceId: 'january', sourceUpdatedAt: 'jan-1',
      destinationId: 'february', destinationUpdatedAt: 'feb-1', plannedCents: 14000,
    }],
  });
  assert.equal(result, 1);
  assert.deepEqual(calls, [['apply_reviewed_budget_carry', {
    p_household_id: 'home', p_month: '2024-02-01', p_source_revision: 'spend-1', p_rows: [{
      category_id: 'groceries', category_updated_at: 'cat-1', source_id: 'january', source_updated_at: 'jan-1',
      destination_id: 'february', destination_updated_at: 'feb-1', planned_cents: 14000,
    }],
  }]]);
});

function fixture(transactions, expectedRange, truncated = false, expectedCurrency) {
  return {
    async readAccounts() {
      return [
        { id: 'family', household_id: 'home', visibility: 'family' },
        { id: 'private', household_id: 'home', visibility: 'private' },
        { id: 'merged', household_id: 'home', visibility: 'family', merged_into_account_id: 'family' },
        { id: 'other', household_id: 'elsewhere', visibility: 'family' },
      ];
    },
    async readPeriod(range, scope) {
      assert.deepEqual(range, expectedRange);
      if (scope) {
        const family = scope.familyOnly ? { accountIds: new Set(['family']), familyOnly: true } : { accountIds: new Set(['family', 'private']) };
        assert.deepEqual(scope, { householdId: 'home', ...family, ...(expectedCurrency ? { currency: expectedCurrency } : {}) });
      }
      return {
        transactions: transactions.filter((row) => range.start <= row.date && row.date <= range.end &&
          (!scope || (row.household_id === scope.householdId && scope.accountIds.has(row.account_id))) &&
          (!scope?.currency || row.currency.toUpperCase() === scope.currency)),
        categories: [category],
        groups: [{ id: 'expense', type: 'expense' }],
        truncated,
      };
    },
  };
}

function purchase(id, fields) {
  const account = fields?.account ?? { visibility: 'family', is_hidden: true };
  return {
    id, household_id: 'home', category, date: '2026-12-11', currency: 'usd', amount_cents: -3_000,
    account_id: account.visibility, account, ...fields,
  };
}

test('Budget counts normalized USD through today and keeps other currencies and private carry separate', async () => {
  const client = fixture([
    purchase('shared'),
    purchase('private', { amount_cents: -500, account: { visibility: 'private' } }),
    purchase('refund', { amount_cents: 250 }),
    purchase('foreign', { currency: 'cad' }),
    purchase('foreign2', { currency: 'CAD' }),
    purchase('pending', { currency: 'GBP', is_pending: true }),
    purchase('pending-usd', { amount_cents: -1000, is_pending: true }),
    purchase('future', { date: '2026-12-14' }),
    purchase('other household', { household_id: 'elsewhere' }),
  ], { start: '2026-12-01', end: '2026-12-13' });

  const personal = await fetchBudgetSpending(client, '2026-12', '2026-12-13', 'personal', 'home');
  const shared = await fetchBudgetSpending(client, '2026-12', '2026-12-13', 'shared', 'home');
  assert.equal(personal.rows[0].amountCents, 3_250);
  assert.equal(shared.rows[0].amountCents, 2_750);
  assert.deepEqual(personal.otherCurrencies, ['CAD']);
});

test('Budget finds report currencies on scoped accounts before their first posted expense', async () => {
  const range = { start: '2026-12-01', end: '2026-12-13' };
  const client = {
    ...fixture([], range),
    async readAccounts() {
      return [
        { id: 'family', household_id: 'home', currency: 'cad' },
        { id: 'private', household_id: 'home', currency: 'EUR' },
        { id: 'other', household_id: 'elsewhere', currency: 'GBP' },
        { id: 'removed', household_id: 'home', currency: 'AUD', deleted_at: '2026-12-08' },
        { id: 'merged', household_id: 'home', currency: 'CHF', merged_into_account_id: 'family' },
      ];
    },
  };
  const activity = await fetchBudgetSpending(client, '2026-12', range.end, 'personal', 'home');
  assert.deepEqual(activity.rows, []);
  assert.deepEqual(activity.otherCurrencies, []);
  assert.deepEqual(activity.accountCurrencies, ['CAD', 'EUR']);
});

test('History uses exact cent rounding and distinguishes incomplete history from no suggestions', async () => {
  const range = { start: '2026-10-01', end: '2026-12-31' };
  const activity = [
    purchase('october', { date: '2026-10-03', amount_cents: -(Number.MAX_SAFE_INTEGER - 2) }),
    purchase('november', { date: '2026-11-08', amount_cents: -1 }),
    purchase('december', { date: '2026-12-14', amount_cents: -1 }),
    purchase('private-november', { date: '2026-11-13', account: { visibility: 'private' } }),
    purchase('pending-november', { date: '2026-11-13', is_pending: true }),
    purchase('paired-november', { date: '2026-11-13', transfer_pair_id: 'paired' }),
  ];
  const complete = await fetchBudgetSuggestionHistory(fixture(activity, range, false, 'USD'), '2026-12', 'home');
  assert.deepEqual(complete.suggestions, new Map([['groceries', 3002399751580330]]));
  assert.deepEqual(complete.accountIds, ['family']);
  assert.deepEqual(complete.missingMonths, []);
  const missing = await fetchBudgetSuggestionHistory(fixture(activity.filter((row) => row.id !== 'november'), range, false, 'USD'), '2026-12', 'home');
  assert.deepEqual(missing.missingMonths, ['2026-11-01']);
  assert.deepEqual(missing.suggestions, new Map());
  const partial = await fetchBudgetSuggestionHistory(fixture(activity, range, true, 'USD'), '2026-12', 'home');
  assert.equal(partial.truncated, true);
  assert.deepEqual(partial.suggestions, new Map());
});

test('Budget suggestions recognize normalized shared USD in each completed month', async () => {
  const client = fixture([
    purchase('october', { date: '2026-10-03' }),
    purchase('november', { date: '2026-11-13', currency: 'USD' }),
    purchase('december', { date: '2026-12-31', currency: 'Usd' }),
    purchase('other currency', { date: '2026-10-10', currency: 'CAD' }),
  ], { start: '2026-10-01', end: '2026-12-31' }, false, 'USD');

  assert.deepEqual(await fetchBudgetSuggestions(client, '2026-12', 'home'), new Map([['groceries', 3_000]]));
});

test('reviewed carry and reset history bind the same source range on both sides of the ledger read', async () => {
  const december = { start: '2026-12-01', end: '2026-12-31' };
  const calls = [];
  const carry = {
    ...fixture([purchase('shared')], december, false, 'USD'),
    async rpc(name, args) {
      calls.push(name);
      assert.deepEqual(args, { p_household_id: 'home', p_start: december.start, p_end: december.end });
      return { data: 'reviewed-source' };
    },
  };
  const activity = await fetchReviewedBudgetCarry(carry, '2026-12', 'home');
  assert.deepEqual(calls, ['read_budget_source_revision', 'read_budget_source_revision']);
  assert.equal(activity.sourceRevision, 'reviewed-source');
  assert.deepEqual(activity.familyAccountIds, ['family']);
  assert.equal(activity.rows[0].amountCents, 3000);

  let checks = 0;
  const history = {
    ...fixture([], { start: '2026-10-01', end: '2026-12-31' }, false, 'USD'),
    async rpc(name, args) {
      assert.equal(name, 'read_budget_source_revision');
      assert.deepEqual(args, { p_household_id: 'home', p_start: '2026-10-01', p_end: '2026-12-31' });
      return { data: `version-${++checks}` };
    },
  };
  await assert.rejects(fetchReviewedBudgetSuggestionHistory(history, '2026-12', 'home'), /changed while loading/);
  assert.equal(checks, 2);
});

test('a partial mixed-currency read does not mark a complete USD budget as partial', async () => {
  const range = { start: '2026-12-01', end: '2026-12-13' };
  const first = fixture([purchase('foreign', { currency: 'cad' })], range, true);
  const usd = fixture([purchase('older-usd')], range);
  let scoped = false;
  const client = {
    ...first,
    async readPeriod(bounds, scope) {
      if (!scope?.currency) return first.readPeriod(bounds, scope);
      assert.deepEqual(scope, { householdId: 'home', accountIds: new Set(['family', 'private']), currency: 'USD' });
      scoped = true;
      return usd.readPeriod(bounds);
    },
  };
  const activity = await fetchBudgetSpending(client, '2026-12', '2026-12-13', 'personal', 'home');
  assert.equal(scoped, true);
  assert.equal(activity.truncated, false);
  assert.equal(activity.rows[0].amountCents, 3_000);
  assert.deepEqual(activity.otherCurrencies, ['CAD']);
});
