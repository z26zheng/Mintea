import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

import {
  breakdownByCategory, breakdownByMerchant, buildGroupTypeByCategoryId, EMPTY_REPORT_FILTERS,
  filterReportTransactions, inPersonalReportScope, reportCurrencyCode, reportPeriodBounds,
  reportableTransactions, summarizePeriod,
} from '../packages/core/src/domain/reports.ts';
import { isBudgetCategory, monthlyBudget } from '../packages/core/src/domain/budget.ts';
import { toIsoDateInTimeZone } from '../packages/core/src/domain/dates.ts';

const askUrl = new URL('../apps/mintea/components/reports/askMinteaEngine.ts', import.meta.url).href;
const reviewUrl = new URL('../apps/mintea/components/review/reviewData.ts', import.meta.url).href;
const budgetUrl = new URL('../packages/core/src/db/budget.ts', import.meta.url).href;
const reviewCore = ['dates', 'reports', 'recurring'].map((name) =>
  `export * from ${JSON.stringify(new URL(`../packages/core/src/domain/${name}.ts`, import.meta.url).href)};`,
).join('\n');
const budgetAdapters = {
  './client': 'export function unwrap(result) { return result.data; }',
  './accounts': 'export function fetchAccounts(client) { return client.readAccounts(); }',
  './reports': 'export function fetchReportPeriod(client, range, _, scope) { return client.readPeriod(range, scope); }',
};
const source = (module) => ({ url: `data:text/javascript,${encodeURIComponent(module)}`, shortCircuit: true });
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  if (context.parentURL === askUrl && specifier === './askMinteaDates') return nextResolve('./askMinteaDates.ts', context);
  if (context.parentURL === reviewUrl && specifier === '@mintea/core') return source(reviewCore);
  if (context.parentURL === budgetUrl) {
    const adapter = budgetAdapters[specifier];
    return adapter ? source(adapter) : nextResolve(specifier + '.ts', context);
  }
  return nextResolve(specifier, context);
} });
const { answerMinteaQuestion, makeAskPeriod } = await import(askUrl);
const { reviewAccounts, reviewDates, weeklyActivity } = await import(reviewUrl);
const { fetchBudgetSpending } = await import(budgetUrl);
hooks.deregister();

const householdId = 'home';
const userId = 'reader';
const currency = 'USD';
const today = toIsoDateInTimeZone(new Date('2026-12-08T01:00:00Z'), 'America/Los_Angeles');
const month = today.slice(0, 7) + '-01';
const monthToDate = { start: month, end: today };
const checking = {
  id: 'checking', household_id: householdId, owner_user_id: userId, visibility: 'private',
  deleted_at: null, merged_into_account_id: null, currency,
};
const savings = { ...checking, id: 'savings', owner_user_id: 'partner', visibility: 'family', is_hidden: true, currency: 'CAD' };
const accounts = [checking, savings];
const groups = [{ id: 'income', type: 'income' }, { id: 'expense', type: 'expense' }, { id: 'transfer', type: 'transfer' }];
const salary = { id: 'salary', name: 'Salary', group_id: 'income' };
const groceries = { id: 'groceries', name: 'Groceries', group_id: 'expense' };
const dining = { id: 'dining', name: 'Dining', group_id: 'expense' };
const excluded = { id: 'excluded', name: 'Excluded', group_id: 'expense', exclude_from_budget: true };
const transfer = { id: 'transfer', name: 'Transfers', group_id: 'transfer' };
const categories = [salary, groceries, dining, excluded, transfer];
const types = buildGroupTypeByCategoryId(categories, groups);

function entry(id, amount_cents, category = groceries, details = {}) {
  return {
    id, description: id, amount_cents, category, category_id: category?.id ?? null, date: today, currency,
    household_id: householdId, account_id: checking.id, account: checking, tags: [],
    parent_id: null, has_splits: false, is_hidden: false, is_pending: false, deleted_at: null, transfer_pair_id: null,
    ...details,
  };
}

function activity(transactions, range, scope) {
  return {
    transactions: transactions.filter((row) => range.start <= row.date && row.date <= range.end &&
      (!scope || (row.household_id === scope.householdId && scope.accountIds.has(row.account_id))) &&
      (!scope?.currency || reportCurrencyCode(row.currency) === scope.currency)),
    categories, groups, truncated: false,
  };
}

function buildAskContext(matches) {
  return {
    currency, today, preset: 'thisMonth', availableCurrencies: ['USD', 'CAD'],
    current: makeAskPeriod({
      range: monthToDate, posted: reportableTransactions(matches, types),
      category: breakdownByCategory(matches, types).rows, merchant: breakdownByMerchant(matches, types).rows,
    }),
    previous: null,
  };
}

test('posted USD activity reconciles across Reports, Overview, Weekly Review, Budget, and Ask Mintea', async () => {
  const ledger = [
    entry('pay', 10000, salary),
    entry('reversal', -1000, salary),
    entry('purchase', -2500, groceries, { currency: 'usd' }),
    entry('refund', 500),
    entry('split', -450, null, { has_splits: true }),
    entry('split-groceries', -300, groceries, { parent_id: 'split' }),
    entry('split-dining', -200, dining, { parent_id: 'split' }),
    entry('bank-adjustment', 50, null, { parent_id: 'split', plaid_split_adjustment: true }),
    entry('excluded-from-budget', -80, excluded),
    entry('uncategorized', -25, null, { account: savings, account_id: savings.id }),
    entry('categorized-transfer', -900, transfer),
    entry('paired-transfer', 900, salary, { transfer_pair_id: 'paired' }),
    entry('pending', -800, groceries, { is_pending: true }),
    entry('hidden', -700, groceries, { is_hidden: true }),
    entry('deleted', -600, groceries, { deleted_at: today }),
    entry('hidden-parent', -400, null, { has_splits: true, is_hidden: true }),
    entry('hidden-parent-child', -400, groceries, { parent_id: 'hidden-parent' }),
    entry('missing-parent-child', -300, groceries, { parent_id: 'gone' }),
    entry('other-currency', -50, groceries, { account: savings, account_id: savings.id, currency: 'CAD' }),
    entry('prior-seven-days', -900, groceries, { date: '2026-11-30' }),
    entry('after-household-today', -1000, groceries, { date: '2026-12-08' }),
  ];
  const visible = new Set(accounts.filter((account) => inPersonalReportScope(account, householdId, userId)).map(({ id }) => id));
  const reportScope = { householdId, accountIds: visible };
  const reportRange = reportPeriodBounds({ preset: 'thisMonth' }, today).current;
  const weeklyDates = reviewDates(today);
  assert.deepEqual(reportRange, { start: '2026-12-01', end: '2026-12-07' });
  assert.deepEqual(weeklyDates.current, reportRange);

  const report = activity(ledger, reportRange, reportScope);
  const matches = filterReportTransactions(report.transactions, types, EMPTY_REPORT_FILTERS, currency, visible, householdId);
  const reportSummary = summarizePeriod(matches, types);
  const overview = activity(ledger, monthToDate, { ...reportScope, currency });
  assert.deepEqual(summarizePeriod(overview.transactions, types), reportSummary);
  assert.deepEqual(
    [reportSummary.incomeCents, reportSummary.spendingCents, reportSummary.netCents, reportSummary.countedTransactions],
    [9000, 2555, 6445, 9],
  );

  const weekly = weeklyActivity({
    report: activity(ledger, weeklyDates.current, { ...reportScope, currency }),
    previousReport: activity(ledger, weeklyDates.previous, { ...reportScope, currency }),
    dates: weeklyDates, householdId, accounts: reviewAccounts(accounts, userId, householdId), currency,
  });
  assert.equal(weekly.kind, 'ready');
  assert.deepEqual([weekly.current.inflowCents, weekly.current.outflowCents, weekly.current.netCents], [10550, 4105, 6445]);
  assert.equal(weekly.previous.netCents, -900);
  const breakdown = breakdownByCategory(matches, types);
  assert.deepEqual(weekly.current.spending, breakdown.rows);

  const ask = buildAskContext(matches);
  const spendingAnswer = answerMinteaQuestion('How much did I spend in the last seven days?', ask);
  assert.equal(spendingAnswer.status, 'answer');
  assert.deepEqual(spendingAnswer.figures.map(({ value }) => value), [reportSummary.spendingCents, 550]);
  assert.ok(spendingAnswer.evidence[0].transactions.some(({ id }) => id === 'bank-adjustment'));
  assert.deepEqual(spendingAnswer.evidence[0].range, monthToDate);
  const movementAnswer = answerMinteaQuestion('How much money came in and went out?', ask);
  assert.equal(movementAnswer.status, 'answer');
  assert.deepEqual(movementAnswer.figures.map(({ value }) => value), [10550, 4105, 6445]);
  const cashAnswer = answerMinteaQuestion('What was my net cash flow?', ask);
  assert.equal(cashAnswer.status, 'answer');
  assert.equal(cashAnswer.figures[0].value, reportSummary.netCents);

  const client = { readAccounts: () => accounts, readPeriod: (range, scope) => activity(ledger, range, scope) };
  const budgetActivity = await fetchBudgetSpending(client, month, today, 'personal', householdId);
  assert.deepEqual(budgetActivity.rows, breakdown.rows);
  assert.deepEqual(budgetActivity.otherCurrencies, ['CAD']);
  const eligible = new Set(categories.filter((category) => isBudgetCategory(category, types.get(category.id))).map(({ id }) => id));
  const inputs = { month, capCents: 3000, eligible, plans: [], targets: [] };
  const budget = monthlyBudget({ ...inputs, activity: budgetActivity.rows });
  const overviewBudget = monthlyBudget({ ...inputs, activity: breakdownByCategory(overview.transactions, types).rows });
  assert.deepEqual(overviewBudget, budget);
  assert.equal(budget.cap.spentCents, 2475);
  assert.equal(budget.cap.remainingCents, 525);
});

test('categorizing an unclassified credit as a refund reduces spending without changing net cash', async () => {
  const purchase = entry('purchase', -9116);
  const credit = entry('credit', 578, null);
  const refund = { ...credit, category: groceries, category_id: groceries.id };
  const before = summarizePeriod([purchase, credit], types);
  const after = summarizePeriod([purchase, refund], types);
  assert.deepEqual([before.incomeCents, before.spendingCents, before.netCents], [578, 9116, -8538]);
  assert.deepEqual([after.incomeCents, after.spendingCents, after.netCents, after.savingsRate], [0, 8538, -8538, null]);

  const client = { readAccounts: () => accounts, readPeriod: (range, scope) => activity([purchase, refund], range, scope) };
  const budget = await fetchBudgetSpending(client, month, today, 'personal', householdId);
  assert.deepEqual(budget.rows, breakdownByCategory([purchase, refund], types).rows);
  assert.equal(budget.rows[0].amountCents, 8538);
});

test('equivalent dates retain the exact net when individual USD aggregates exceed the supported range', () => {
  const max = Number.MAX_SAFE_INTEGER;
  const ledger = [entry('salary', max, salary), entry('tip', 11, salary), entry('goods', -max), entry('fee', -10)];
  const summary = summarizePeriod(ledger, types);
  assert.deepEqual([summary.incomeCents, summary.spendingCents, summary.netCents], [Number.NaN, Number.NaN, 1]);
  const ask = answerMinteaQuestion('What was my net cash flow?', buildAskContext(ledger));
  assert.equal(ask.status, 'answer');
  assert.equal(ask.figures[0].value, summary.netCents);
  const weekly = weeklyActivity({
    report: { transactions: ledger, categories, groups, truncated: false }, previousReport: null,
    dates: reviewDates(today), householdId, accounts, currency,
  });
  assert.equal(weekly.kind, 'ready');
  assert.deepEqual([weekly.current.inflowCents, weekly.current.outflowCents, weekly.current.netCents], [null, null, 1]);
});
