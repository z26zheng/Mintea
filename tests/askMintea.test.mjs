import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

import {
  breakdownByCategory, breakdownByMerchant, EMPTY_REPORT_FILTERS, filterReportTransactions,
  reportableTransactions, reportSpendingByDay,
} from '../packages/core/src/domain/reports.ts';

const askUrl = new URL('../apps/mintea/components/reports/askMinteaEngine.ts', import.meta.url).href;
const hook = registerHooks({ resolve(specifier, context, nextResolve) {
  return nextResolve(context.parentURL === askUrl && specifier === './askMinteaDates' ? './askMinteaDates.ts' : specifier, context);
} });
const { answerMinteaQuestion, askEvidenceMatches, askSourceState, isCurrentAskSource, makeAskPeriod, parseMinteaQuestion, suggestAskQuestions } = await import(askUrl);
hook.deregister();

const currentRange = { start: '2026-12-01', end: '2026-12-20' };
const priorRange = { start: '2026-11-01', end: '2026-11-20' };
const groceries = { id: 'groceries', name: 'Groceries' };
const dining = { id: 'dining', name: 'Dining' };
const pay = { id: 'income', name: 'Income' };
const transfer = { id: 'transfer', name: 'Transfers' };
const groceryStore = { id: 'market', name: 'Café Market' };
const diner = { id: 'diner', name: 'Main Street Diner' };
const typeById = new Map([[groceries.id, 'expense'], [dining.id, 'expense'], [pay.id, 'income'], [transfer.id, 'transfer']]);

const transaction = (id, amount_cents, rest = {}) => ({
  id, amount_cents, date: currentRange.end, currency: 'USD', account_id: 'visible',
  category_id: groceries.id, category: groceries, merchant_id: groceryStore.id, merchant: groceryStore,
  transfer_pair_id: null, is_hidden: false, is_pending: false, deleted_at: null,
  parent_id: null, has_splits: false, tags: [], ...rest,
});

const rows = [
  transaction('purchase', -2100),
  transaction('refund', 600),
  transaction('dinner', -1500, { category: dining, category_id: dining.id, merchant: diner, merchant_id: diner.id }),
  transaction('salary', 10000, { category: pay, category_id: pay.id, merchant: null, merchant_id: null }),
  transaction('reversal', -1000, { category: pay, category_id: pay.id, merchant: null, merchant_id: null }),
  transaction('paired-transfer', -6000, { transfer_pair_id: 'pair-1' }),
  transaction('categorized-transfer', -7000, { category: transfer, category_id: transfer.id }),
  transaction('pending', -8000, { is_pending: true }),
  transaction('hidden', -9000, { is_hidden: true }),
  transaction('deleted', -10000, { deleted_at: '2026-12-19' }),
  transaction('private', -11000, { account_id: 'not-visible' }),
  transaction('foreign-currency', -12000, { currency: 'CAD' }),
  transaction('split-parent', -4500, { has_splits: true, tags: [{ id: 'work' }] }),
  transaction('split-child', -1300, { parent_id: 'split-parent' }),
  transaction('hidden-parent', -19000, { has_splits: true, is_hidden: true }),
  transaction('hidden-child', -19000, { parent_id: 'hidden-parent' }),
];
const previousRows = [
  transaction('previous-purchase', -2500, { date: priorRange.end }),
  transaction('previous-salary', 6500, { date: priorRange.end, category: pay, category_id: pay.id }),
];

function buildPeriod(entries, range, filters = EMPTY_REPORT_FILTERS, currency = 'USD', accounts = new Set(['visible'])) {
  const filtered = filterReportTransactions(entries, typeById, filters, currency, accounts);
  return makeAskPeriod({
    range, posted: reportableTransactions(filtered, typeById),
    category: breakdownByCategory(filtered, typeById).rows, merchant: breakdownByMerchant(filtered, typeById).rows,
  });
}

function view(filters = EMPTY_REPORT_FILTERS) {
  return {
    preset: 'thisMonth', currency: 'USD', availableCurrencies: ['USD', 'CAD'],
    current: buildPeriod(rows, currentRange, filters), previous: buildPeriod(previousRows, priorRange, filters),
  };
}

const ids = ({ transactions }) => transactions.map(({ id }) => id);

test('spending and refund answers reconcile with posted report rows and visible accounts', () => {
  const result = answerMinteaQuestion('How much did I spend this month?', view());
  assert.equal(result.status, 'answer');
  assert.deepEqual(result.figures.map(({ value }) => value), [4300, 600]);
  assert.deepEqual(ids(result.evidence[0]), ['purchase', 'refund', 'dinner', 'split-child']);
  assert.deepEqual(result.evidence[0].range, currentRange);
  const refunds = answerMinteaQuestion('How much did I get in refunds?', view());
  assert.equal(refunds.figures[0].value, 600);
  assert.deepEqual(ids(refunds.evidence[0]), ['refund']);
});

test('matching merchant or category names includes refunds without unrelated expenses', () => {
  const merchant = answerMinteaQuestion('What did I spend at Cafe Market?', view());
  assert.equal(merchant.title, 'Net spending · Café Market');
  assert.deepEqual(merchant.figures.map(({ value }) => value), [2800, 600]);
  assert.deepEqual(ids(merchant.evidence[0]), ['purchase', 'refund', 'split-child']);
  const category = answerMinteaQuestion('How much did I spend on Dining?', view());
  assert.equal(category.figures[0].value, 1500);
  assert.deepEqual(ids(category.evidence[0]), ['dinner']);
  assert.equal(answerMinteaQuestion('How much did I spend at Cafe Mar?', view()).status, 'unsupported');
});

test('ranked merchants use positive spending after credits and keep exact evidence', () => {
  const context = view();
  const creditOnly = transaction('credit-only', 900, { merchant: { id: 'credit', name: 'Credit shop' }, merchant_id: 'credit' });
  context.current = buildPeriod([...rows, creditOnly], currentRange);
  const result = answerMinteaQuestion('What were my top merchants?', context);
  assert.deepEqual(result.figures.map(({ label, value }) => [label, value]), [['Café Market', 2800], ['Main Street Diner', 1500]]);
  assert.deepEqual(ids(result.evidence[0]), ['purchase', 'refund', 'split-child']);
});

test('income reversals and savings rate use the same posted ledger as Reports', () => {
  const income = answerMinteaQuestion('How much did I earn?', view());
  assert.equal(income.figures[0].value, 9000);
  assert.deepEqual(ids(income.evidence[0]), ['salary', 'reversal']);
  const savings = answerMinteaQuestion('What was my savings rate?', view());
  assert.equal(savings.figures[0].value, 4700 / 9000);
  assert.deepEqual(ids(savings.evidence[0]), ['purchase', 'refund', 'dinner', 'salary', 'reversal', 'split-child']);
  const withoutIncome = view({ ...EMPTY_REPORT_FILTERS, categoryIds: [groceries.id] });
  assert.equal(answerMinteaQuestion('What was my savings rate?', withoutIncome).figures[0].value, null);
  assert.equal(answerMinteaQuestion('How much did I save?', view()).figures[0].value, 4700);
});

test('comparisons use exact earlier report bounds and distinct evidence', () => {
  const result = answerMinteaQuestion('Did I spend more than the previous period?', view());
  assert.deepEqual(result.figures.map(({ value }) => value), [4300, 2500, 1800]);
  assert.deepEqual(result.evidence.map(({ range }) => range), [currentRange, priorRange]);
  assert.deepEqual(ids(result.evidence[1]), ['previous-purchase']);
  const income = answerMinteaQuestion('How does my income compare?', view());
  assert.deepEqual(income.figures.map(({ value }) => value), [9000, 6500, 2500]);
  const prior = answerMinteaQuestion('How much did I spend in the previous period?', view());
  assert.equal(prior.figures[0].value, 2500);
  assert.deepEqual(prior.evidence[0].range, priorRange);
  const merchant = answerMinteaQuestion('Compare spending at Café Market with the previous period', view());
  assert.deepEqual(merchant.figures.map(({ value }) => value), [2800, 2500, 300]);
  assert.deepEqual(ids(merchant.evidence[0]), ['purchase', 'refund', 'split-child']);
  const unknownPrior = answerMinteaQuestion('Compare periods', { ...view(), previous: null });
  assert.equal(unknownPrior.title, 'Comparison unavailable');
});

test('cached query results are ineligible when fetching, paused, invalidated, or failed', () => {
  const fresh = { status: 'success', fetchStatus: 'idle', isInvalidated: false };
  assert.equal(isCurrentAskSource(fresh), true);
  assert.equal(isCurrentAskSource({ ...fresh, isInvalidated: true }), false);
  assert.equal(isCurrentAskSource({ ...fresh, fetchStatus: 'fetching' }), false);
  assert.equal(isCurrentAskSource({ ...fresh, fetchStatus: 'paused' }), false);
  assert.equal(isCurrentAskSource({ ...fresh, status: 'error' }), false);
  assert.equal(isCurrentAskSource(undefined), false);
});

test('current category and inherited tag filters shape both answers and evidence', () => {
  const filtered = view({ ...EMPTY_REPORT_FILTERS, tagIds: ['work'] });
  const result = answerMinteaQuestion('How much did I spend in USD?', filtered);
  assert.equal(result.figures[0].value, 1300);
  assert.deepEqual(ids(result.evidence[0]), ['split-child']);
  assert.equal(result.evidence[0].transactions[0].parent_id, 'split-parent');
  assert.equal(answerMinteaQuestion('How much did I spend at Main Street Diner?', filtered).status, 'unsupported');
});

test('currency, calendar, unknown requests, and advice respect report scope', () => {
  assert.equal(answerMinteaQuestion('What currency is this report?', view()).title, 'This report is in USD');
  assert.equal(answerMinteaQuestion('How much did I spend in CAD?', view()).title, 'Choose a currency in Reports');
  assert.equal(answerMinteaQuestion('How much did I spend yesterday?', view()).title, 'The report date is unavailable');
  assert.equal(answerMinteaQuestion('How much did I spend last month?', view()).status, 'unsupported');
  assert.equal(answerMinteaQuestion('How much did I spend in November?', view()).status, 'unsupported');
  assert.equal(answerMinteaQuestion('Should I invest more this month?', view()).title, 'Reporting questions only');
  assert.equal(answerMinteaQuestion('Find the weather forecast', view()).status, 'unsupported');
  assert.equal(parseMinteaQuestion('x'.repeat(181), view()).error.title, 'Ask a shorter question');
});

test('an explicit currency code outside the device registry still checks report scope', () => {
  const answer = answerMinteaQuestion('How much did I spend in currency XCG?', view());
  assert.equal(answer.title, 'Choose a currency in Reports');
  assert.match(answer.note, /XCG isn’t available for the loaded accounts and dates/);
  const curacao = { ...view(), currency: 'XCG', availableCurrencies: [] };
  const same = answerMinteaQuestion('How much did I spend in currency XCG?', curacao);
  assert.equal(same.status, 'answer');
});

test('a healthy background recheck keeps the editor and withholds answers until all sources are current', () => {
  const ready = { status: 'success', fetchStatus: 'idle', isInvalidated: false };
  const refreshing = { ...ready, fetchStatus: 'fetching' };
  assert.equal(askSourceState([ready, ready]), 'current');
  assert.equal(askSourceState([ready, refreshing]), 'checking');
  for (const invalid of [undefined, { ...refreshing, status: 'error' }, { ...refreshing, isInvalidated: true },
    { ...ready, fetchStatus: 'paused' }, { ...refreshing, status: 'pending' }]) {
    assert.equal(askSourceState([refreshing, invalid]), 'unavailable');
  }
  assert.equal(askSourceState([]), 'unavailable');
});

test('a retained Ask draft can use only the current report and comparison evidence', () => {
  const evidence = { current: buildPeriod(rows, currentRange), previous: buildPeriod(previousRows, priorRange) };
  assert.equal(askEvidenceMatches('current', evidence, { ...evidence }), true);
  assert.equal(askEvidenceMatches('checking', evidence, evidence), false);
  assert.equal(askEvidenceMatches('unavailable', evidence, evidence), false);
  assert.equal(askEvidenceMatches('current', evidence, { ...evidence, current: { ...evidence.current } }), false);
  assert.equal(askEvidenceMatches('current', evidence, { ...evidence, previous: null }), false);
  assert.equal(askEvidenceMatches('current', { ...evidence, today: '2026-12-20' }, { ...evidence, today: '2026-12-21' }), false);
});

test('ambiguous labels require a more specific scope', () => {
  const fixture = transaction('collision', -1200, { merchant: { id: 'dining-shop', name: 'Dining' }, merchant_id: 'dining-shop' });
  const context = { ...view(), current: buildPeriod([...rows, fixture], currentRange) };
  assert.equal(answerMinteaQuestion('Spending for Dining', context).title, 'Which one did you mean?');
  assert.equal(answerMinteaQuestion('How much did I spend at Dining?', context).figures[0].value, 1200);
  assert.equal(answerMinteaQuestion('How much did I spend on Dining?', context).figures[0].value, 1500);
});

test('answers with expense credits and unsafe aggregate amounts remain truthful', () => {
  const creditsOnly = { ...view(), current: buildPeriod([transaction('only-credit', 700)], currentRange) };
  const creditResult = answerMinteaQuestion('How much did I spend?', creditsOnly);
  assert.deepEqual(creditResult.figures.map(({ value }) => value), [-700, 700]);
  assert.deepEqual(ids(creditResult.evidence[0]), ['only-credit']);
  const huge = { ...view(), current: buildPeriod([transaction('huge', -Number.MAX_SAFE_INTEGER), transaction('extra', -5)], currentRange) };
  assert.equal(answerMinteaQuestion('How much did I spend?', huge).title, 'The amount exceeds the supported range');
});

test('asks about household dates using only transactions inside a fully loaded range', () => {
  const start = '2026-12-01';
  const today = '2026-12-20';
  const monthlyRange = { start, end: today };
  const source = [
    transaction('dinner', -1_500, { date: '2026-12-20' }),
    transaction('early', -4_000, { date: '2026-12-12' }),
    transaction('late', -3_000, { date: '2026-12-15' }),
    transaction('parent', -10_000, { date: '2026-12-15', has_splits: true }),
    transaction('split', -2_000, { date: '2026-12-15', parent_id: 'parent' }),
  ];
  const context = { ...view(), today, current: buildPeriod(source, monthlyRange) };
  const rolling = answerMinteaQuestion('How much did I spend over the last seven days?', context);
  assert.equal(rolling.figures[0].value, 6_500);
  assert.deepEqual(rolling.evidence[0].range, { start: '2026-12-14', end: today });
  assert.deepEqual(ids(rolling.evidence[0]), ['dinner', 'late', 'split']);
  assert.equal(answerMinteaQuestion('How much did I spend yesterday?', context).figures[0].value, 0);
  const dated = answerMinteaQuestion('Show spending between 2026-12-12 and 2026-12-15', context);
  assert.equal(dated.figures[0].value, 9_000);
  assert.equal(answerMinteaQuestion('How much did I spend in November 2026?', context).title, 'Those dates aren’t fully loaded');
  assert.equal(answerMinteaQuestion('How much did I spend over the last 30 days?', context).title, 'Those dates aren’t fully loaded');
  assert.equal(answerMinteaQuestion('Compare spending today', context).status, 'unsupported');
  assert.equal(answerMinteaQuestion('How much did I spend from 2026-12-01 to 2026-12-31?', context).status, 'unsupported');
});

const december21 = { start: '2026-12-01', end: '2026-12-21' };
const decemberEntries = [
  transaction('prior-day', -1000, { date: '2026-12-09' }),
  transaction('dec-10', -2137, { date: '2026-12-10' }),
  transaction('dec-10-refund', 300, { date: '2026-12-10' }),
  transaction('dec-10-pending', -1000, { date: '2026-12-10', is_pending: true }),
  transaction('dec-10-other-account', -1000, { date: '2026-12-10', account_id: 'private' }),
  transaction('dec-11', -234, { date: '2026-12-11' }),
  transaction('last-monday', -1900, { date: '2026-12-14' }),
  transaction('last-sunday', -81, { date: '2026-12-20' }),
  transaction('today', -159, { date: '2026-12-21' }),
];

function decemberView() {
  return { ...view(), today: december21.end, current: buildPeriod(decemberEntries, december21) };
}

test('the reported named and ISO grocery questions return exact dated spending and receipts', () => {
  const context = decemberView();
  for (const date of ['December 10', 'Dec. 10th, 2026', '10 December 2026', '2026-12-10']) {
    const answer = answerMinteaQuestion(`How much did I spend on groceries on ${date}?`, context);
    assert.equal(answer.status, 'answer', date);
    assert.deepEqual(answer.requestedRange, { start: '2026-12-10', end: '2026-12-10' });
    assert.deepEqual(answer.figures.map(({ value }) => value), [1837, 300]);
    assert.deepEqual(ids(answer.evidence[0]), ['dec-10', 'dec-10-refund']);
  }
  for (const range of ['from December 10 to December 11', 'from Dec 10 through 11', 'between 10 Dec and 11 Dec',
    'between 2026-12-10 and 2026-12-11']) {
    const answer = answerMinteaQuestion(`How much did I spend on groceries ${range}?`, context);
    assert.equal(answer.status, 'answer', range);
    assert.deepEqual(answer.requestedRange, { start: '2026-12-10', end: '2026-12-11' });
    assert.deepEqual(answer.figures.map(({ value }) => value), [2071, 300]);
    assert.deepEqual(ids(answer.evidence[0]), ['dec-10', 'dec-10-refund', 'dec-11']);
  }
  const empty = answerMinteaQuestion('How much did I spend on groceries on December 12?', context);
  assert.equal(empty.figures[0].value, 0);
  assert.deepEqual(ids(empty.evidence[0]), []);
});

test('last week means Monday through Sunday while last seven days includes today', () => {
  const context = decemberView();
  const lastWeek = answerMinteaQuestion('How much did I spend last week?', context);
  assert.deepEqual(lastWeek.requestedRange, { start: '2026-12-14', end: '2026-12-20' });
  assert.equal(lastWeek.figures[0].value, 1981);
  assert.deepEqual(ids(lastWeek.evidence[0]), ['last-monday', 'last-sunday']);
  const rolling = answerMinteaQuestion('How much did I spend over the last 7 days?', context);
  assert.deepEqual(rolling.requestedRange, { start: '2026-12-15', end: '2026-12-21' });
  assert.equal(rolling.figures[0].value, 240);
  assert.deepEqual(ids(rolling.evidence[0]), ['last-sunday', 'today']);
  const thisWeek = answerMinteaQuestion('How much did I spend this week?', context);
  assert.deepEqual(thisWeek.requestedRange, { start: december21.end, end: december21.end });
  assert.equal(thisWeek.figures[0].value, 159);
  const yearBoundary = { start: '2026-12-20', end: '2027-01-04' };
  const afterNewYear = answerMinteaQuestion('How much did I spend last week?', {
    ...context, today: yearBoundary.end, current: buildPeriod([], yearBoundary),
  });
  assert.deepEqual(afterNewYear.requestedRange, { start: '2026-12-28', end: '2027-01-03' });
});

test('date errors distinguish ambiguous years, malformed days, future dates, and incomplete windows', () => {
  const context = decemberView();
  const previous = buildPeriod([], { start: '2025-12-01', end: '2025-12-31' });
  assert.equal(answerMinteaQuestion('Spending on December 10', { ...context, previous }).title, 'Include the year');
  assert.equal(answerMinteaQuestion('Spending on December 10, 2026', { ...context, previous }).figures[0].value, 1837);
  assert.equal(answerMinteaQuestion('Spending on January 10', context).title, 'The year couldn’t be verified');
  assert.equal(answerMinteaQuestion('Spending on 2026-02-30', context).title, 'Check the dates');
  assert.equal(answerMinteaQuestion('Spending from 2026-12-11 to 2026-12-10', context).title, 'Check the dates');
  assert.equal(answerMinteaQuestion('Spending on 2026-12-22', context).title, 'Choose dates through today');
  assert.equal(answerMinteaQuestion('Spending on groceries on 12/10', context).title, 'Use a clearer date or range');
  assert.equal(answerMinteaQuestion('Spending over the last week', context).title, 'Use a clearer date or range');
  const adjacent = {
    ...context,
    current: buildPeriod([], { start: '2026-12-11', end: '2026-12-21' }),
    previous: buildPeriod([], { start: '2026-12-01', end: '2026-12-10' }),
  };
  const spanning = answerMinteaQuestion('Spending from 2026-12-10 to 2026-12-11', adjacent);
  assert.equal(spanning.title, 'Those dates aren’t fully loaded');
  assert.match(spanning.note, /2026-12-10 through 2026-12-11/);
});

test('month-bearing names stay searchable in date questions and rankings', () => {
  const names = ['May Market', 'Flowers in May', 'December 10', 'Books in May 2026'];
  const source = names.map((name, index) => transaction(`merchant-${index}`, -(100 + index), {
    date: '2026-12-10', merchant: { id: `name-${index}`, name }, merchant_id: `name-${index}`,
  }));
  const context = { ...decemberView(), current: buildPeriod(source, december21) };
  for (const [index, spelling] of ['May Market', 'Flowers in May', 'December 10', '“Books in May 2026”'].entries()) {
    for (const suffix of ['', ' on December 10']) {
      const answer = answerMinteaQuestion(`How much did I spend at ${spelling}${suffix}?`, context);
      assert.equal(answer.title, `Net spending · ${names[index]}`);
      assert.equal(answer.figures[0].value, 100 + index);
    }
  }
  const ambiguous = answerMinteaQuestion('How much did I spend at Books in May 2026?', context);
  assert.equal(ambiguous.title, 'Is that part of the name?');
  const ranking = answerMinteaQuestion('Top four merchants on December 10', context);
  assert.deepEqual(ranking.figures.map(({ label }) => label), [...names].reverse());
});

test('calendar-month names use full-month data and explicit rankings respect their date selection', () => {
  const context = { ...view(), today: '2026-12-20', previous: buildPeriod(previousRows, { start: '2026-11-01', end: '2026-11-30' }) };
  const ranking = answerMinteaQuestion('Show my top one merchant in November 2026', context);
  assert.equal(ranking.figures.length, 1);
  assert.equal(ranking.figures[0].value, 2_500);
  assert.deepEqual(ranking.evidence[0].range, { start: '2026-11-01', end: '2026-11-30' });
  assert.equal(answerMinteaQuestion('Show my top 25 merchants', context).title, 'Choose a shorter ranking');
});

test('last month is distinguished from its partial elapsed-day comparison', () => {
  const context = { ...view(), today: '2026-12-20' };
  assert.equal(answerMinteaQuestion('Did I spend more than last month?', context).title, 'Last month isn’t fully loaded');
  const loaded = { ...context, previous: buildPeriod(previousRows, { start: '2026-11-01', end: '2026-11-30' }) };
  assert.deepEqual(answerMinteaQuestion('Did I spend more than last month?', loaded).evidence[1].range,
    { start: '2026-11-01', end: '2026-11-30' });
});

test('Ask compares renamed entries by ID and does not guess between matching names', () => {
  const renamed = { ...groceryStore, name: 'Corner Grocer' };
  const context = { ...view(), current: buildPeriod(rows.map((row) => row.merchant?.id === renamed.id ? { ...row, merchant: renamed } : row), currentRange) };
  for (const name of ['Corner Grocer', 'Café Market']) {
    const result = answerMinteaQuestion(`Compare spending at ${name} with the previous period`, context);
    assert.equal(result.title, 'Net spending · Corner Grocer');
    assert.deepEqual(result.figures.map(({ value }) => value), [2_800, 2_500, 300]);
  }
  const sameName = transaction('different-store', -20, { merchant: { id: 'other', name: 'Café Market' } });
  const ambiguous = { ...context, previous: buildPeriod([...previousRows, { ...sameName, date: priorRange.end }], priorRange) };
  assert.equal(answerMinteaQuestion('Compare spending at Café Market with the previous period', ambiguous).title, 'Which one did you mean?');
});

test('net-change questions can explain an unavailable delta while preserving each exact period', () => {
  const max = Number.MAX_SAFE_INTEGER;
  const current = buildPeriod([transaction('deposit', max, { category: pay })], currentRange);
  const previous = buildPeriod([transaction('expense', -max, { date: priorRange.end })], priorRange);
  const result = answerMinteaQuestion('What changed in net cash flow?', { ...view(), current, previous });
  assert.equal(result.status, 'answer');
  assert.deepEqual(result.figures.map(({ value }) => value), [max, -max, null]);
  assert.match(result.note, /exceed the supported range/);
});

test('natural category comparisons distinguish a full last month from an elapsed-days alternative', () => {
  const context = { ...view(), today: currentRange.end };
  const question = 'How much more did I spend on groceries this month than last month?';
  const partialMonth = answerMinteaQuestion(question, context);
  assert.equal(partialMonth.status, 'unsupported');
  assert.equal(partialMonth.title, 'Last month isn’t fully loaded');
  assert.match(partialMonth.note, /2026-11-01 through 2026-11-30/);
  const [choice] = partialMonth.choices;
  assert.equal(choice.label, 'Compare matching dates');
  const elapsed = answerMinteaQuestion(choice.question, context);
  assert.deepEqual(elapsed.comparison, { current: currentRange, prior: priorRange });
  assert.deepEqual(elapsed.figures.map(({ value }) => value), [2800, 2500, 300]);
  assert.deepEqual(elapsed.evidence.map(ids), [['purchase', 'refund', 'split-child'], ['previous-purchase']]);
  const directlyElapsed = answerMinteaQuestion('How much more did I spend on groceries this month than the same days last month?', context);
  assert.deepEqual(directlyElapsed.comparison, elapsed.comparison);
  const missingFirstDay = answerMinteaQuestion(question, {
    ...context, previous: buildPeriod(previousRows, { start: '2026-11-02', end: '2026-11-20' }),
  });
  assert.equal(missingFirstDay.status, 'unsupported');
  assert.equal(missingFirstDay.choices, undefined);

  const fullLastMonth = { start: '2026-11-01', end: '2026-11-30' };
  const newEntry = transaction('end-of-november', -1_000, { date: '2026-11-28' });
  const full = answerMinteaQuestion(question, { ...context, previous: buildPeriod([...previousRows, newEntry], fullLastMonth) });
  assert.deepEqual(full.comparison, { current: currentRange, prior: fullLastMonth });
  assert.deepEqual(full.figures.map(({ value }) => value), [2800, 3500, -700]);
  assert.deepEqual(ids(full.evidence[1]), ['previous-purchase', 'end-of-november']);
  assert.match(full.note, /different numbers of days/);
  assert.doesNotMatch(elapsed.note, /different numbers of days/);
});

test('two requested date ranges can be covered by one complete snapshot, with separate receipts', () => {
  const broadRange = { start: '2026-11-01', end: '2026-12-20' };
  const context = { ...view(), preset: 'custom', today: currentRange.end,
    current: buildPeriod([...previousRows, ...rows], broadRange), previous: null };
  const result = answerMinteaQuestion('How much more did I spend on groceries this month than last month?', context);
  assert.equal(result.status, 'answer');
  assert.deepEqual(result.comparison, { current: currentRange, prior: { start: '2026-11-01', end: '2026-11-30' } });
  assert.deepEqual(result.figures.map(({ value }) => value), [2800, 2500, 300]);
  const exact = answerMinteaQuestion('Compare spending on groceries from 2026-12-19 through 2026-12-20 vs on 2026-11-20', context);
  assert.equal(exact.status, 'answer');
  assert.deepEqual(exact.evidence.map(({ range }) => range),
    [{ start: '2026-12-19', end: '2026-12-20' }, { start: '2026-11-20', end: '2026-11-20' }]);
  assert.deepEqual(exact.evidence.map(ids), [['purchase', 'refund', 'split-child'], ['previous-purchase']]);
  assert.equal(answerMinteaQuestion('Compare spending from 2026-12-10 to 2026-12-18 vs from 2026-12-12 to 2026-12-19', context).title,
    'The periods overlap');
  assert.equal(answerMinteaQuestion('Compare spending from 2026-12-10 to 2026-12-18 vs from 2026-10-01 to 2026-10-31', context).title,
    'The comparison dates aren’t fully loaded');
  assert.equal(answerMinteaQuestion('Compare spending from 2026-12-10 to 2026-12-18 vs from 2026-12-21 to 2026-12-22', context).title,
    'Choose dates through today');
  assert.equal(answerMinteaQuestion('How much did spending change from 2026-12-10 to 2026-12-18?', context).title, 'Name both comparison periods');
});

test('changes in net cash flow show the income and spending contributions to the exact change', () => {
  const result = answerMinteaQuestion('How did my net cash flow change?', view());
  assert.deepEqual(result.comparison, { current: currentRange, prior: priorRange });
  assert.deepEqual(result.figures.map(({ value }) => value), [4700, 4000, 700]);
  assert.deepEqual(result.breakdown.map(({ label, value }) => [label, value]), [['Net income change', 2500], ['Net spending change', 1800]]);
  assert.deepEqual(ids(result.evidence[0]), ['purchase', 'refund', 'dinner', 'salary', 'reversal', 'split-child']);
  assert.equal(answerMinteaQuestion('How did my net cash flow change?', { ...view(), previous: null }).title, 'Comparison unavailable');
  assert.equal(answerMinteaQuestion('Why did my net cash flow change?', view()).title, 'Ask about the recorded change');
});

test('spending-change questions reconcile increases, decreases, refunds and uncategorized activity to both periods', () => {
  const current = buildPeriod([...rows, transaction('uncategorized', -1000, { category: null, category_id: null })], currentRange);
  const previous = buildPeriod([...previousRows,
    transaction('earlier-dining', -2400, { date: priorRange.end, category: dining, category_id: dining.id }),
  ], priorRange);
  const context = { ...view(), today: currentRange.end, current, previous };
  for (const prompt of ['Why did my spending go up?', 'What changed my spending?', 'Which categories explain the difference?']) {
    const result = answerMinteaQuestion(prompt, context);
    assert.equal(result.title, 'Net spending change by category', prompt);
    assert.deepEqual(result.comparison, { current: currentRange, prior: priorRange });
    assert.deepEqual(result.figures.map(({ value }) => value), [5300, 4900, 400]);
    const { increases, decreases } = result.spendingDrivers;
    assert.equal(increases.totalCents + decreases.totalCents, result.figures[2].value);
    assert.deepEqual(increases.leading.map(({ label, differenceCents }) => [label, differenceCents]),
      [['Uncategorized', 1000], ['Groceries', 300]]);
    assert.deepEqual(decreases.leading.map(({ label, differenceCents }) => [label, differenceCents]), [['Dining', -900]]);
    assert.deepEqual(increases.leading[1].evidence.map(ids), [['purchase', 'refund', 'split-child'], ['previous-purchase']]);
    assert.deepEqual(increases.leading[0].evidence.map(ids), [['uncategorized'], []]);
    assert.deepEqual(decreases.leading[0].evidence.map(ids), [['dinner'], ['earlier-dining']]);
    assert.deepEqual(result.evidence.map(ids), [
      ['purchase', 'refund', 'dinner', 'split-child', 'uncategorized'], ['previous-purchase', 'earlier-dining'],
    ]);
  }
});

test('the leading categories and signed remainder account for all increases and decreases', () => {
  const categoryRow = (id, cents, date) => transaction(id, -cents, {
    category: { id, name: id }, category_id: id, date,
  });
  const current = buildPeriod([500, 400, 300, 200, 100].map((cents, index) =>
    categoryRow(`Current ${index + 1}`, cents, currentRange.end)), currentRange);
  const previous = buildPeriod([250, 200, 150, 100, 50].map((cents, index) =>
    categoryRow(`Previous ${index + 1}`, cents, priorRange.end)), priorRange);
  const result = answerMinteaQuestion('What drove the change in spending?', { ...view(), current, previous });
  assert.deepEqual(result.figures.map(({ value }) => value), [1500, 750, 750]);
  const { increases, decreases } = result.spendingDrivers;
  assert.deepEqual(increases.leading.map(({ differenceCents }) => differenceCents), [500, 400, 300]);
  assert.deepEqual(decreases.leading.map(({ differenceCents }) => differenceCents), [-250, -200, -150]);
  assert.deepEqual(increases.remaining.map(({ differenceCents }) => differenceCents), [200, 100]);
  assert.deepEqual(decreases.remaining.map(({ differenceCents }) => differenceCents), [-100, -50]);
  assert.equal(increases.remainingCents, 300);
  assert.equal(decreases.remainingCents, -150);
  assert.deepEqual(decreases.remaining[0].evidence.map(ids), [[], ['Previous 4']]);
});

test('equal period totals can still contain offsetting category changes', () => {
  const current = buildPeriod([transaction('charge', -1000)], currentRange);
  const previous = buildPeriod([
    transaction('dinner', -1000, { date: priorRange.end, category: dining, category_id: dining.id }),
  ], priorRange);
  const result = answerMinteaQuestion('Explain my spending change', { ...view(), current, previous });
  assert.deepEqual(result.figures.map(({ value }) => value), [1000, 1000, 0]);
  assert.equal(result.spendingDrivers.increases.totalCents, 1000);
  assert.equal(result.spendingDrivers.decreases.totalCents, -1000);

  const quiet = answerMinteaQuestion('Explain my spending change', {
    ...view(), current: buildPeriod([], currentRange), previous: buildPeriod([], priorRange),
  });
  assert.match(quiet.note, /same in both periods/);
  assert.deepEqual(quiet.evidence.map(ids), [[], []]);
});

test('spending explanations use verified dates and currencies without widening a requested scope', () => {
  const context = { ...view(), today: currentRange.end };
  assert.equal(answerMinteaQuestion('Why did my spending go up in CAD?', context).title, 'Choose a currency in Reports');
  assert.equal(answerMinteaQuestion('Why did my spending go up on 2026-12-20?', context).title, 'Name both comparison periods');
  assert.equal(answerMinteaQuestion('Why did my spending go up?', { ...context, previous: null }).title, 'Comparison unavailable');
  assert.equal(answerMinteaQuestion('Why did my spending go up on Groceries?', context).status, 'unsupported');
  assert.equal(answerMinteaQuestion('What caused my spending to go up because of inflation?', context).status, 'unsupported');
  assert.equal(answerMinteaQuestion('Why did my spending go up in account Checking?', context).title, 'No matching account in this report');

  const prompt = 'Why did my spending go up this month compared to last month?';
  const requested = answerMinteaQuestion(prompt, context);
  assert.equal(requested.title, 'Last month isn’t fully loaded');
  const matched = answerMinteaQuestion(requested.choices[0].question, context);
  assert.deepEqual(matched.comparison, { current: currentRange, prior: priorRange });
  assert.equal(matched.spendingDrivers.increases.totalCents, 1800);

  const unequal = answerMinteaQuestion('Explain my spending change from 2026-12-01 to 2026-12-20 vs on 2026-11-20', context);
  assert.deepEqual(unequal.comparison.prior, { start: '2026-11-20', end: '2026-11-20' });
  assert.match(unequal.note, /different numbers of days/);
});

test('a named category change explains what moved by merchant and keeps both periods of matching entries', () => {
  const restaurants = { ...dining, name: 'Restaurants' };
  const restaurant = (id, cents, date, merchant = diner, extra = {}) => transaction(id, cents, {
    date, category: restaurants, category_id: restaurants.id, merchant, merchant_id: merchant?.id ?? null, ...extra,
  });
  const current = buildPeriod([...rows.filter(({ id }) => id !== 'dinner'),
    restaurant('dinner', -4_400, currentRange.end), restaurant('dinner-credit', 400, currentRange.end),
    restaurant('unlabeled-dinner', -200, currentRange.end, null),
    restaurant('outside-account', -2000, currentRange.end, diner, { account_id: 'not-visible' }),
    restaurant('outside-currency', -2000, currentRange.end, diner, { currency: 'CAD' }),
    restaurant('still-pending', -2000, currentRange.end, diner, { is_pending: true }),
  ], currentRange);
  const previous = buildPeriod([...previousRows, restaurant('prior-dinner', -2500, priorRange.end)], priorRange);
  const context = { ...view(), today: currentRange.end, current, previous };

  for (const question of ['Why did my restaurant spending go up this month?', 'How much did my spending on Restaurants change?']) {
    const result = answerMinteaQuestion(question, context);
    assert.equal(result.title, 'Net spending change · Restaurants (category)', question);
    assert.match(result.note, /Net spending was higher/);
    assert.deepEqual(result.comparison, { current: currentRange, prior: priorRange });
    assert.deepEqual(result.figures.map(({ value }) => value), [4200, 2500, 1700]);
    assert.equal(result.spendingDrivers.dimension, 'merchant');
    assert.deepEqual(result.spendingDrivers.increases.leading.map(({ differenceCents, evidence }) => [differenceCents, evidence.map(ids)]), [
      [1500, [['dinner', 'dinner-credit'], ['prior-dinner']]], [200, [['unlabeled-dinner'], []]],
    ]);
    assert.deepEqual(result.evidence.map(ids), [['dinner', 'dinner-credit', 'unlabeled-dinner'], ['prior-dinner']]);
  }

  const fullMonth = answerMinteaQuestion('Why did my restaurant spending go up this month compared to last month?', context);
  assert.equal(fullMonth.title, 'Last month isn’t fully loaded');
  assert.equal(answerMinteaQuestion(fullMonth.choices[0].question, context).title, 'Net spending change · Restaurants (category)');
  assert.equal(answerMinteaQuestion('Why did my "restaurant" spending go up?', context).title, 'No matching name in this report');

  const suggesting = suggestAskQuestions(context);
  const suggestion = suggesting.find(({ label }) => label.endsWith('spending change'));
  assert.ok(suggestion);
  assert.equal(answerMinteaQuestion(suggestion.question, context).spendingDrivers.dimension, 'merchant');
});

test('a named merchant change explains category contributions and checks the direction against the entries', () => {
  const current = buildPeriod([...rows, transaction('market-dinner', -1400, { category: dining, category_id: dining.id })], currentRange);
  const previous = buildPeriod([...previousRows, transaction('earlier-market-dinner', -2400, {
    category: dining, category_id: dining.id, date: priorRange.end,
  })], priorRange);
  const context = { ...view(), today: currentRange.end, current, previous };
  const result = answerMinteaQuestion('Why did I spend more at Café Market this month?', context);
  assert.equal(result.title, 'Net spending change · Café Market (merchant)');
  assert.match(result.note, /Net spending was lower/);
  assert.deepEqual(result.figures.map(({ value }) => value), [4200, 4900, -700]);
  assert.equal(result.spendingDrivers.dimension, 'category');
  assert.deepEqual(result.spendingDrivers.decreases.leading[0].evidence.map(ids), [['market-dinner'], ['earlier-market-dinner']]);
  assert.deepEqual(result.evidence.map(ids), [['purchase', 'refund', 'split-child', 'market-dinner'], ['previous-purchase', 'earlier-market-dinner']]);

  const collision = transaction('merchant-dining', -1200, { merchant: { id: 'dining-shop', name: 'Dining' }, merchant_id: 'dining-shop' });
  const ambiguous = { ...context, current: buildPeriod([...rows, collision], currentRange) };
  const ask = answerMinteaQuestion('Why did my spending for Dining go up?', ambiguous);
  assert.equal(ask.title, 'Which one did you mean?');
  assert.deepEqual(ask.choices.map(({ question }) => answerMinteaQuestion(question, ambiguous).title),
    ['Net spending change · Dining (category)', 'Net spending change · Dining (merchant)']);
  assert.equal(answerMinteaQuestion('Why did my spending at Café Market go up in CAD?', context).title, 'Choose a currency in Reports');
  assert.equal(answerMinteaQuestion('Why did I spend more at Café Market in account Unavailable?', context).title, 'No matching account in this report');
});

test('merchant changes use scoped net amounts and separate evidence for both periods', () => {
  const extra = transaction('new-merchant', -3200, { merchant: { id: 'new', name: 'New Shop' } });
  const missingMerchant = transaction('unknown-merchant', -20_000, { merchant: null, merchant_id: null });
  const hidden = transaction('out-of-scope', -50_000, { merchant: { id: 'hidden-shop', name: 'Hidden Shop' }, account_id: 'not-visible' });
  const foreign = transaction('not-usd', -45_000, { merchant: { id: 'cad-shop', name: 'CAD Shop' }, currency: 'CAD' });
  const earlier = [
    ...previousRows,
    transaction('earlier-dinner', -1600, { date: priorRange.end, merchant: diner, category: dining }),
    transaction('earlier-only', -300, { date: priorRange.end, merchant: { id: 'earlier', name: 'Earlier Shop' }, category: dining }),
  ];
  const context = { ...view(), today: currentRange.end,
    current: buildPeriod([...rows, hidden, foreign, missingMerchant, extra], currentRange),
    previous: buildPeriod(earlier, priorRange) };
  const answer = answerMinteaQuestion('Which merchants increased the most?', context);
  assert.equal(answer.status, 'answer');
  assert.deepEqual(answer.changes, [
    { id: 'new', label: 'New Shop', currentCents: 3200, priorCents: 0, differenceCents: 3200 },
    { id: 'market', label: 'Café Market', currentCents: 2800, priorCents: 2500, differenceCents: 300 },
  ]);
  assert.deepEqual(answer.evidence.map(ids), [['new-merchant'], [], ['purchase', 'refund', 'split-child'], ['previous-purchase']]);
  const decrease = answerMinteaQuestion('Top 1 merchant spending decreases', context);
  assert.deepEqual(decrease.figures.map(({ label, value }) => [label, value]), [['Earlier Shop', -300]]);
  const categories = answerMinteaQuestion('Which categories had the biggest decreases in spending?', context);
  assert.deepEqual(categories.figures.map(({ label, value }) => [label, value]), [['Dining', -400]]);
  assert.equal(answerMinteaQuestion('Which merchants increased the most in CAD?', context).title, 'Choose a currency in Reports');
  assert.equal(answerMinteaQuestion('Which merchants increased the most?', { ...context, previous: null }).title, 'Comparison unavailable');
  assert.equal(answerMinteaQuestion('Which merchants increased the most?', {
    ...context,
    current: buildPeriod([transaction('max-spending', -Number.MAX_SAFE_INTEGER)], currentRange),
    previous: buildPeriod([transaction('max-credit', Number.MAX_SAFE_INTEGER, { date: priorRange.end })], priorRange),
  }).title, 'The amount exceeds the supported range');
  const empty = answerMinteaQuestion('Which merchants increased the most?', {
    ...context, current: buildPeriod([], currentRange), previous: buildPeriod([], priorRange),
  });
  assert.equal(empty.status, 'answer');
  assert.deepEqual(empty.changes, []);
  assert.deepEqual(empty.evidence.map(ids), [[], []]);
});

test('ambiguous names offer safe exact choices whenever the candidate can be named unambiguously', () => {
  const collision = transaction('collision', -1200, { merchant: { id: 'dining-shop', name: 'Dining' }, merchant_id: 'dining-shop' });
  const context = { ...view(), today: currentRange.end, current: buildPeriod([...rows, collision], currentRange) };
  const answer = answerMinteaQuestion('Compare spending for Dining with the previous period', context);
  assert.equal(answer.title, 'Which one did you mean?');
  assert.deepEqual(answer.choices.map(({ label }) => label), ['Dining (category)', 'Dining (merchant)']);
  assert.deepEqual(answer.choices.map(({ question }) => answerMinteaQuestion(question, context).figures[0].value), [1500, 1200]);
});

test('gross money in and out reconcile to net cash flow and keep signs and receipt groups distinct', () => {
  const result = answerMinteaQuestion('How much money came in and went out?', view());
  assert.equal(result.title, 'Money in and out');
  assert.deepEqual(result.figures.map(({ label, value }) => [label, value]), [
    ['Money in', 10600], ['Money out', 5900], ['Net cash flow', 4700],
  ]);
  assert.deepEqual(result.evidence.map(ids), [
    ['refund', 'salary'], ['purchase', 'dinner', 'reversal', 'split-child'],
  ]);
  assert.match(result.note, /income reversals/);
  assert.equal(answerMinteaQuestion('How much money went out?', view()).figures[0].value, 5900);
  const comparison = answerMinteaQuestion('Compare money in to the previous period', view());
  assert.deepEqual(comparison.figures.map(({ value }) => value), [10600, 6500, 4100]);

  const max = Number.MAX_SAFE_INTEGER;
  const large = [
    transaction('pay-max', max, { category: pay, category_id: pay.id }), transaction('pay-small', 11, { category: pay, category_id: pay.id }),
    transaction('expense-max', -max), transaction('expense-small', -10),
  ];
  const exactNet = answerMinteaQuestion('Money in and out', { ...view(), current: buildPeriod(large, currentRange) });
  assert.deepEqual(exactNet.figures.map(({ value }) => value), [null, null, 1]);
  assert.match(exactNet.note, /exceed the supported range/);
});

test('largest expense entries exclude refunds, reversals, transfers and unreadable rows', () => {
  const context = { ...view(), today: currentRange.end };
  const result = answerMinteaQuestion('What were my three largest purchases this month?', context);
  assert.equal(result.title, 'Largest expense entries');
  assert.deepEqual(result.figures.map(({ value }) => value), [2100, 1500, 1300]);
  assert.match(result.figures[2].label, /Split/);
  assert.deepEqual(ids(result.evidence[0]), ['purchase', 'dinner', 'split-child']);
  assert.equal(answerMinteaQuestion('What was my biggest purchase?', context).figures[0].value, 2100);
  assert.equal(answerMinteaQuestion('Top 11 purchases', context).title, 'Choose a shorter ranking');

  const past = answerMinteaQuestion('What was my largest expense in the previous period?', context);
  assert.deepEqual(ids(past.evidence[0]), ['previous-purchase']);
  assert.deepEqual(past.requestedRange, priorRange);
  const unsafe = transaction('unsafe', -(Number.MAX_SAFE_INTEGER + 1));
  assert.equal(answerMinteaQuestion('Largest purchases', { ...context, current: buildPeriod([unsafe], currentRange) }).status, 'unsupported');
});

const askHousehold = 'home';
const checking = { id: 'visible', name: 'Everyday Checking', household_id: askHousehold };
const card = { id: 'card', name: 'Rewards Card', household_id: askHousehold };
const scopedIds = new Set([checking.id, card.id]);
const inAccount = (row, account) => ({ ...row, account, account_id: account.id, household_id: askHousehold });

test('an exact account name narrows supported metrics and supporting entries without changing the report scope', () => {
  const cardEntries = new Set(['purchase', 'refund', 'dinner', 'split-parent', 'split-child']);
  const safeRows = rows.filter(({ id }) => !['private', 'foreign-currency'].includes(id))
    .map((row) => inAccount(row, cardEntries.has(row.id) ? card : checking));
  const privateExpense = inAccount(transaction('other-account', -9999), { ...card, id: 'private' });
  const current = buildPeriod([...safeRows, privateExpense], currentRange, EMPTY_REPORT_FILTERS, 'USD', scopedIds);
  const previous = buildPeriod(previousRows.map((row) => inAccount(row, checking)), priorRange, EMPTY_REPORT_FILTERS, 'USD', scopedIds);
  const context = { ...view(), today: currentRange.end, current, previous };
  const result = answerMinteaQuestion('How much did I spend in account "Rewards Card" this month?', context);
  assert.equal(result.title, 'Net spending · Rewards Card');
  assert.deepEqual(result.figures.map(({ value }) => value), [4300, 600]);
  assert.deepEqual(ids(result.evidence[0]), ['purchase', 'refund', 'dinner', 'split-child']);

  const grocery = answerMinteaQuestion('Spending on "Groceries" in account Rewards Card', context);
  assert.equal(grocery.title, 'Net spending · Groceries · Rewards Card');
  assert.deepEqual(ids(grocery.evidence[0]), ['purchase', 'refund', 'split-child']);
  const income = answerMinteaQuestion('How much did I earn in account Everyday Checking?', context);
  assert.equal(income.figures[0].value, 9000);
  assert.deepEqual(ids(income.evidence[0]), ['salary', 'reversal']);
  assert.equal(answerMinteaQuestion('How much money came in in account Rewards Card?', context).figures[0].value, 600);
  const lastMonth = answerMinteaQuestion('Compare spending in account Rewards Card to last month', context);
  assert.equal(lastMonth.title, 'Last month isn’t fully loaded');
  const alternative = answerMinteaQuestion(lastMonth.choices[0].question, context);
  assert.deepEqual(alternative.figures.map(({ value }) => value), [4300, 0, 4300]);
  assert.deepEqual(alternative.evidence.map(ids), [['purchase', 'refund', 'dinner', 'split-child'], []]);
  const drivers = answerMinteaQuestion('Why did I spend more in account "Rewards Card" than the previous period?', context);
  assert.equal(drivers.title, 'Net spending change by category · Rewards Card');
  assert.deepEqual(drivers.figures.map(({ value }) => value), [4300, 0, 4300]);
  assert.deepEqual(drivers.spendingDrivers.increases.leading[0].evidence.map(ids), [['purchase', 'refund', 'split-child'], []]);
  assert.equal(answerMinteaQuestion('Show spending in account Card', context).title, 'No matching account in this report');
  assert.equal(answerMinteaQuestion('Show spending in account Rewards Card in CAD', context).title, 'Choose a currency in Reports');
  assert.equal(answerMinteaQuestion('Show spending in account Rewards Card in account Everyday Checking', context).title, 'Choose one account');

  const wrong = inAccount(transaction('wrong-account-lookup', -9999), { ...card, household_id: 'other' });
  const unchecked = { ...context, current: buildPeriod([...safeRows, wrong], currentRange, EMPTY_REPORT_FILTERS, 'USD', scopedIds) };
  assert.equal(answerMinteaQuestion('Spending in account Rewards Card', unchecked).title, 'Account scope unavailable');
  const duplicate = { ...card, id: 'card-other' };
  const ambiguous = {
    ...context, current: buildPeriod([...safeRows, inAccount(transaction('second-card', -20), duplicate)], currentRange,
      EMPTY_REPORT_FILTERS, 'USD', new Set([...scopedIds, duplicate.id])),
  };
  assert.equal(answerMinteaQuestion('Spending in account "Rewards Card"', ambiguous).title, 'Several accounts share that name');
  ambiguous.current.accountLabels = new Map([[card.id, 'Rewards Card · Ending in 1234'], [duplicate.id, 'Rewards Card · Ending in 5678']]);
  const qualified = answerMinteaQuestion('Spending in account "Rewards Card · Ending in 5678"', ambiguous);
  assert.equal(qualified.title, 'Net spending · Rewards Card · Ending in 5678');
  assert.deepEqual(ids(qualified.evidence[0]), ['second-card']);
  assert.equal(answerMinteaQuestion('Spending in account "Rewards Card"', ambiguous).title, 'Several accounts share that name');
});

test('unquoted account and merchant names do not silently swallow a currency or date', () => {
  const market = (name, amount) => transaction(name, -amount, { merchant: { id: name, name }, merchant_id: name });
  const trailingCurrency = { ...card, id: 'currency', name: 'Rewards in USD' };
  const trailingDate = { ...card, id: 'dated', name: 'Rewards Last Month' };
  const categoryDate = { id: 'day-category', name: 'Friday' };
  const categoryAccount = { id: 'account-category', name: 'Rewards Card' };
  const entries = [
    inAccount(market('Tea', 6400), checking),
    inAccount(market('Tea in USD', 11500), card),
    inAccount(market('Tea from account Rewards Card', 9700), checking),
    inAccount(market('Booked café', 2300), trailingCurrency),
    inAccount(market('Yesterday café', 4500), trailingDate),
    inAccount(market('Rewards Card', 300), checking),
    inAccount(transaction('same label category', -400, { category: categoryAccount, category_id: categoryAccount.id }), checking),
    inAccount(transaction('Friday category', -200, { category: categoryDate, category_id: categoryDate.id }), checking),
  ];
  const current = buildPeriod(entries, currentRange, EMPTY_REPORT_FILTERS, 'USD', new Set([...scopedIds, trailingCurrency.id, trailingDate.id]));
  const context = { ...view(), current, today: currentRange.end };
  for (const question of [
    'How much did I spend at Tea in USD?',
    'How much did I spend at Tea in USD today?',
    'How much did I spend at Tea from account Rewards Card?',
    'How much did I spend in account Rewards in USD?',
    'How much did I spend in account Rewards Last Month?',
  ]) assert.equal(answerMinteaQuestion(question, context).title, 'Is that part of the name?', question);

  assert.equal(answerMinteaQuestion('How much did I spend at "Tea in USD" today?', context).figures[0].value, 11500);
  assert.equal(answerMinteaQuestion('How much did I spend at "Tea from account Rewards Card"?', context).figures[0].value, 9700);
  assert.equal(answerMinteaQuestion('How much did I spend in account "Rewards in USD"?', context).figures[0].value, 2300);
  assert.equal(answerMinteaQuestion('How much did I spend in account "Rewards Last Month"?', context).figures[0].value, 4500);
  assert.equal(answerMinteaQuestion('How much did I spend on Friday?', context).title, 'Use a clearer date or range');
  assert.equal(answerMinteaQuestion('How much did I spend on "Friday"?', context).figures[0].value, 200);
  assert.equal(answerMinteaQuestion('How much did I spend in account Rewards Card since Friday?', context).title, 'Use a clearer date or range');
  assert.equal(answerMinteaQuestion('How much did I spend on my Rewards Card?', context).title, 'Do you mean an account?');
  assert.equal(answerMinteaQuestion('How much did I spend at Rewards Card?', context).title, 'Do you mean an account?');
  assert.equal(answerMinteaQuestion('How much did I spend on "Rewards Card"?', context).figures[0].value, 400);
  assert.equal(answerMinteaQuestion('How much did I spend at "Rewards Card"?', context).figures[0].value, 300);
  assert.equal(answerMinteaQuestion('How much did I spend at "Booked"?', context).title, 'No matching name in this report');
});

test('generated suggestions run against the verified report and omit comparison when earlier dates are unavailable', () => {
  const ledger = [inAccount(rows[0], checking), inAccount(rows[2], card)];
  const current = buildPeriod(ledger, currentRange, EMPTY_REPORT_FILTERS, 'USD', scopedIds);
  const context = { ...view(), today: currentRange.end, current, previous: null };
  const suggestions = suggestAskQuestions(context, 'How much did I spend?');
  assert.equal(suggestions[0].label, 'Spending in Everyday Checking');
  assert.ok(suggestions.some(({ label }) => label === 'Spending in the last 7 days'));
  assert.ok(suggestions.every(({ question }) => question !== 'How much did I spend?'));
  assert.ok(suggestions.every(({ question }) => answerMinteaQuestion(question, context).status === 'answer'));
  const withComparison = { ...context, previous: view().previous };
  assert.ok(suggestAskQuestions(withComparison).some(({ label }) => label === 'Cash flow change'));
  assert.ok(!suggestions.some(({ label }) => label === 'What changed my spending?'));
  const explain = suggestAskQuestions(withComparison).find(({ label }) => label === 'What changed my spending?');
  assert.equal(answerMinteaQuestion(explain.question, withComparison).title, 'Net spending change by category');
});

test('purchase frequency compares exact merchant counts with both periods of split-aware evidence', () => {
  const recent = [
    ...rows, transaction('second-split', -300, { parent_id: 'split-parent' }),
    transaction('no-merchant', -200, { merchant: null, merchant_id: null }),
  ];
  const current = buildPeriod(recent, currentRange);
  const previous = buildPeriod([
    ...previousRows,
    ...[1, 2].map((index) => transaction(`previous-dinner-${index}`, -1200, {
      date: priorRange.end, merchant: diner, merchant_id: diner.id,
    })),
    transaction('previous-credit', 1200, { date: priorRange.end, merchant: diner, merchant_id: diner.id }),
  ], priorRange);
  const context = { ...view(), today: currentRange.end, current, previous };
  const more = answerMinteaQuestion('Which merchants did I buy from more often?', context);
  assert.equal(more.title, 'Merchants with more purchases');
  assert.equal(more.purchasePatterns.unit, 'count');
  assert.deepEqual(more.comparison, { current: currentRange, prior: priorRange });
  assert.deepEqual(more.purchasePatterns.rows.map(({ label, current, previous }) => [label, current, previous]), [['Café Market', 2, 1]]);
  assert.deepEqual(more.purchasePatterns.rows[0].evidence.map(ids), [['purchase', 'split-child', 'second-split'], ['previous-purchase']]);
  const less = answerMinteaQuestion('Where did I shop less frequently than the previous period?', context);
  assert.deepEqual(less.purchasePatterns.rows.map(({ label, current, previous }) => [label, current, previous]), [['Main Street Diner', 1, 2]]);
  assert.deepEqual(less.purchasePatterns.rows[0].evidence.map(ids), [['dinner'], ['previous-dinner-1', 'previous-dinner-2']]);

  const filtered = buildPeriod(recent, currentRange, { ...EMPTY_REPORT_FILTERS, tagIds: ['work'] });
  const tagResult = answerMinteaQuestion('Which merchants had more purchases?', {
    ...context, current: filtered, previous: buildPeriod([], priorRange),
  });
  assert.equal(tagResult.purchasePatterns.rows[0].current, 1);
  assert.deepEqual(tagResult.purchasePatterns.rows[0].evidence.map(ids), [['split-child', 'second-split'], []]);
});

test('named merchant frequency shows both counts and posted debits even when the premise is reversed', () => {
  const market = (id, cents, extra = {}) => inAccount(transaction(id, cents, extra), card);
  const recent = [
    market('single', -2500), market('split', -1000, { has_splits: true }),
    market('split-a', -800, { parent_id: 'split' }), market('split-b', -200, { parent_id: 'split' }),
    market('refund', 200), inAccount(transaction('other-account', -9000), checking),
    market('other-merchant', -1100, { merchant: diner, merchant_id: diner.id }),
  ];
  const earlier = ['one', 'two', 'three'].map((id) => market(id, -500, { date: priorRange.end }));
  const context = { ...view(), today: currentRange.end,
    current: buildPeriod(recent, currentRange, EMPTY_REPORT_FILTERS, 'USD', scopedIds),
    previous: buildPeriod(earlier, priorRange, EMPTY_REPORT_FILTERS, 'USD', scopedIds),
  };
  const question = 'Did I shop at Café Market more often in account "Rewards Card" this month?';
  const result = answerMinteaQuestion(question, context);
  assert.equal(result.title, 'Purchase count · Café Market · Rewards Card');
  assert.match(result.note, /fewer recorded purchases/);
  assert.deepEqual(result.comparison, { current: currentRange, prior: priorRange });
  assert.deepEqual(result.figures.map(({ unit, value }) => [unit, value]), [['count', 2], ['count', 3], ['count', -1]]);
  assert.deepEqual(result.evidence.map(ids), [['single', 'split-a', 'split-b'], ['one', 'two', 'three']]);

  const equal = answerMinteaQuestion('Did I buy less often from Café Market in account "Rewards Card"?', {
    ...context, previous: buildPeriod(earlier.slice(0, 2), priorRange, EMPTY_REPORT_FILTERS, 'USD', scopedIds),
  });
  assert.match(equal.note, /purchase count was the same/);
  assert.deepEqual(equal.figures.map(({ value }) => value), [2, 2, 0]);

  const previous = buildPeriod(earlier, { ...priorRange, end: '2026-11-30' }, EMPTY_REPORT_FILTERS, 'USD', scopedIds);
  const unequal = answerMinteaQuestion(question, { ...context, previous });
  assert.equal(unequal.title, 'Compare the same number of days');
  assert.equal(answerMinteaQuestion(unequal.choices[0].question, { ...context, previous }).title, 'Purchase count · Café Market · Rewards Card');
  assert.equal(answerMinteaQuestion(question, { ...context, previous: null }).title, 'Comparison unavailable');
});

test('named frequency refuses ambiguous merchants and keeps exact-name alternatives scoped', () => {
  const extra = transaction('city-market', -1600, { merchant: { id: 'city', name: 'City Market' }, merchant_id: 'city' });
  const context = { ...view(), today: currentRange.end, current: buildPeriod([...rows, extra], currentRange) };
  const result = answerMinteaQuestion('Did I shop at Market more often?', context);
  assert.equal(result.title, 'Which one did you mean?');
  assert.deepEqual(result.choices.map(({ question }) => answerMinteaQuestion(question, context).title),
    ['Purchase count · Café Market', 'Purchase count · City Market']);
  assert.equal(answerMinteaQuestion('Did I shop at Café Market more often in CAD?', context).title, 'Choose a currency in Reports');
});

test('higher purchases use the same merchant’s observed high and require three earlier purchases', () => {
  const smallSampleMerchant = { id: 'small-sample', name: 'Café Market' };
  const earlier = [
    transaction('earlier-small', -2_000), transaction('earlier-mid', -3_400),
    transaction('earlier-split-parent', -3_500, { has_splits: true }),
    transaction('earlier-split-a', -3_200, { parent_id: 'earlier-split-parent' }),
    transaction('earlier-split-b', -300, { parent_id: 'earlier-split-parent' }),
    transaction('earlier-refund', 1100),
    transaction('other-earlier-1', -1_000, { merchant: smallSampleMerchant }),
    transaction('other-earlier-2', -1_000, { merchant: smallSampleMerchant }),
  ].map((row) => ({ ...row, date: priorRange.end }));
  const recent = [
    ...rows, transaction('large-split', -3_200, { parent_id: 'split-parent', category: dining, category_id: dining.id }),
    transaction('same-as-earlier-high', -3_500, { category: dining, category_id: dining.id }),
    transaction('insufficient-history', -15_000, { merchant: smallSampleMerchant }),
  ];
  const context = { ...view(), today: currentRange.end, current: buildPeriod(recent, currentRange), previous: buildPeriod(earlier, priorRange) };
  const answer = answerMinteaQuestion('Which purchases were larger than usual?', context);
  assert.equal(answer.title, 'Purchases above the earlier high');
  assert.equal(answer.purchasePatterns.unit, 'currency');
  assert.deepEqual(answer.purchasePatterns.rows.map(({ label, date, current, previous }) => [label, date, current, previous]),
    [['Café Market', currentRange.end, 4_500, 3_500]]);
  assert.deepEqual(answer.purchasePatterns.rows[0].evidence.map(ids),
    [['split-child', 'large-split'], ['earlier-small', 'earlier-mid', 'earlier-split-a', 'earlier-split-b']]);
  assert.match(answer.note, /at least 3 purchases/);
  const noMatch = answerMinteaQuestion('Any unusually large purchases?', { ...context, current: buildPeriod(recent.slice(0, 3), currentRange) });
  assert.match(noMatch.note, /^No purchase exceeded the earlier high/);
  const tooFew = answerMinteaQuestion('Were there any unusually large purchases?', { ...context, previous: buildPeriod(earlier.slice(-2), priorRange) });
  assert.deepEqual(tooFew.purchasePatterns.rows, []);
  assert.match(tooFew.note, /had enough earlier purchases/);
  const onlyGroceries = { ...EMPTY_REPORT_FILTERS, categoryIds: [groceries.id] };
  const groceriesOnly = answerMinteaQuestion('Which purchases were larger than usual?', {
    ...context, current: buildPeriod(recent, currentRange, onlyGroceries), previous: buildPeriod(earlier, priorRange, onlyGroceries),
  });
  assert.deepEqual(groceriesOnly.purchasePatterns.rows, []);
  assert.match(groceriesOnly.note, /^No purchase exceeded the earlier high/);
  assert.ok(suggestAskQuestions(context).some(({ question }) => question === 'Which purchases were larger than usual?'));
  assert.ok(!suggestAskQuestions({ ...context, previous: buildPeriod(earlier.slice(-2), priorRange) })
    .some(({ question }) => question === 'Which purchases were larger than usual?'));
});

test('purchase patterns require fully loaded equal-length earlier dates and preserve named account scope', () => {
  const before = { start: '2026-11-01', end: '2026-11-30' };
  const posted = [
    inAccount(transaction('selected-card', -2200), card),
    inAccount(transaction('another-account', -9999), checking),
    inAccount(transaction('another-currency', -9999, { currency: 'CAD' }), card),
  ];
  const earlier = [
    inAccount(transaction('earlier-other-account', -100, { date: priorRange.end }), checking),
    inAccount(transaction('outside-comparison', -9999, { date: before.end }), card),
  ];
  const context = { ...view(), today: currentRange.end,
    current: buildPeriod(posted, currentRange, EMPTY_REPORT_FILTERS, 'USD', scopedIds),
    previous: buildPeriod(earlier, before, EMPTY_REPORT_FILTERS, 'USD', scopedIds) };
  const question = 'Where did I shop more often in account "Rewards Card" in USD?';
  const unequal = answerMinteaQuestion(question, context);
  assert.equal(unequal.title, 'Compare the same number of days');
  const result = answerMinteaQuestion(unequal.choices[0].question, context);
  assert.equal(result.title, 'Merchants with more purchases · Rewards Card');
  assert.deepEqual(result.comparison, { current: currentRange, prior: priorRange });
  assert.deepEqual(result.purchasePatterns.rows[0].evidence.map(ids), [['selected-card'], []]);
  assert.equal(answerMinteaQuestion(question.replace('USD', 'CAD'), context).title, 'Choose a currency in Reports');
  assert.equal(answerMinteaQuestion(question, { ...context, previous: null }).title, 'Comparison unavailable');
  assert.equal(answerMinteaQuestion('Any unusually large purchases from 2026-11-01 to 2026-11-20 vs from 2026-12-01 to 2026-12-20', context).title,
    'Choose an earlier comparison period');
  assert.equal(answerMinteaQuestion('Any unusually large purchases from 2026-12-01 to 2026-12-20 vs from 2026-10-01 to 2026-10-20', context).title,
    'The comparison dates aren’t fully loaded');
  assert.equal(answerMinteaQuestion('Where did I shop more often in the previous period?', context).title, 'Name both comparison periods');
});

const spendingDaysView = (entries, range, today, filters = EMPTY_REPORT_FILTERS) => ({
  preset: 'custom', today, currency: 'USD', availableCurrencies: ['USD', 'CAD'],
  current: buildPeriod(entries, range, filters), previous: null,
});

test('daily and weekly spending averages use completed calendar days, refunds and exact cent rounding', () => {
  const range = { start: '2026-12-04', end: '2026-12-09' };
  const completed = { start: '2026-12-04', end: '2026-12-07' };
  const entries = [
    transaction('shop', -1200, { date: '2026-12-04' }),
    transaction('dining', -3400, { date: '2026-12-06', category: dining, category_id: dining.id, merchant: diner, merchant_id: diner.id }),
    transaction('refund', 345, { date: '2026-12-07' }),
    transaction('today', -60_000, { date: '2026-12-08' }),
    transaction('future', -70_000, { date: '2026-12-09' }),
    transaction('pending', -8000, { date: '2026-12-05', is_pending: true }),
    transaction('hidden', -9000, { date: '2026-12-05', is_hidden: true }),
    transaction('private', -11000, { date: '2026-12-05', account_id: 'not-visible' }),
    transaction('foreign', -12000, { date: '2026-12-05', currency: 'CAD' }),
    transaction('transfer', -13000, { date: '2026-12-05', transfer_pair_id: 'paired' }),
  ];
  const context = spendingDaysView(entries, range, '2026-12-08');
  const daily = answerMinteaQuestion('How much do I spend on average per day?', context);
  assert.equal(daily.status, 'answer');
  assert.equal(daily.figures[0].value, 1064);
  assert.deepEqual(daily.requestedRange, completed);
  assert.deepEqual(ids(daily.evidence[0]), ['shop', 'dining', 'refund']);
  assert.match(daily.note, /4 completed days/);
  assert.match(daily.note, /partial day/);

  const weekly = answerMinteaQuestion('How much do I spend per week on average?', context);
  assert.equal(weekly.figures[0].value, 7446);
  assert.match(weekly.note, /seven days/);
  const category = answerMinteaQuestion('How much do I spend on Groceries per day?', context);
  assert.equal(category.figures[0].value, 214);
  assert.deepEqual(ids(category.evidence[0]), ['shop', 'refund']);
  const merchant = answerMinteaQuestion('What is my average weekly spending at “Café Market”?', context);
  assert.equal(merchant.figures[0].value, 1496);
  assert.deepEqual(ids(merchant.evidence[0]), ['shop', 'refund']);
  const including = answerMinteaQuestion('How much do I spend on average per day, including on Groceries?', context);
  assert.deepEqual(including.figures.map(({ value }) => value), [1064, 214]);
  assert.deepEqual(including.evidence.map(ids), [['shop', 'dining', 'refund'], ['shop', 'refund']]);
  const filtered = spendingDaysView(entries, range, '2026-12-08', { ...EMPTY_REPORT_FILTERS, categoryIds: [dining.id] });
  assert.equal(answerMinteaQuestion('What is my average daily spending?', filtered).figures[0].value, 850);
  assert.equal(answerMinteaQuestion('What is my average daily spending in CAD?', context).title, 'Choose a currency in Reports');
});

test('weekday and weekend spending compares equal day units and drills into each largest category', () => {
  const entries = [
    transaction('weekday-groceries', -5000, { date: '2026-12-04' }),
    transaction('weekday-refund', 1000, { date: '2026-12-07' }),
    transaction('weekday-dining', -6000, { date: '2026-12-08', category: dining, category_id: dining.id }),
    transaction('weekend-groceries', -12000, { date: '2026-12-05' }),
    transaction('weekend-refund', 2000, { date: '2026-12-05' }),
    transaction('weekend-other', -500, { date: '2026-12-05', category: null, category_id: null }),
    transaction('today', -61000, { date: '2026-12-11' }),
    transaction('future', -71000, { date: '2026-12-12' }),
  ];
  const context = spendingDaysView(entries, { start: '2026-12-04', end: '2026-12-12' }, '2026-12-11');
  const answer = answerMinteaQuestion('Where does most of my money go on weekends vs weekdays?', context);
  assert.equal(answer.status, 'answer');
  assert.deepEqual(answer.figures.map(({ label, value }) => [label, value]), [
    ['Weekends · net spending per day', 5250], ['Weekends · Groceries per day', 5000],
    ['Weekdays · net spending per day', 2000], ['Weekdays · Dining per day', 1200],
  ]);
  assert.deepEqual(answer.evidence.map(ids), [
    ['weekend-groceries', 'weekend-refund', 'weekend-other'], ['weekend-groceries', 'weekend-refund'],
    ['weekday-groceries', 'weekday-refund', 'weekday-dining'], ['weekday-dining'],
  ]);
  assert.deepEqual(answer.requestedRange, { start: '2026-12-04', end: '2026-12-10' });
  assert.match(answer.note, /2 weekend days and 5 weekdays/);
  assert.equal(answerMinteaQuestion('Compare spending on weekdays vs. weekends', context).status, 'answer');
  assert.ok(suggestAskQuestions(context).some(({ label }) => label === 'Weekend vs weekday spending'));
  assert.ok(suggestAskQuestions(context).some(({ label }) => label === 'Average daily spending'));
});

test('spending rates preserve selected date and account scope and decline incomplete comparisons', () => {
  const account = { id: 'visible', household_id: 'home', name: 'Everyday Checking' };
  const entries = [
    transaction('half-cent-credit', 1, { date: '2026-12-04', account, household_id: 'home' }),
    transaction('income', 90_000, { date: '2026-12-05', account, household_id: 'home', category: pay, category_id: pay.id }),
  ];
  const context = spendingDaysView(entries, { start: '2026-12-01', end: '2026-12-08' }, '2026-12-08');
  const rate = answerMinteaQuestion('How much did I spend per day in account "Everyday Checking" from 2026-12-04 to 2026-12-05?', context);
  assert.equal(rate.figures[0].value, -1);
  assert.deepEqual(ids(rate.evidence[0]), ['half-cent-credit']);
  assert.match(rate.title, /Everyday Checking/);
  const empty = answerMinteaQuestion('How much did I spend per day from 2026-12-06 to 2026-12-07?', context);
  assert.equal(empty.figures[0].value, 0);
  assert.deepEqual(empty.evidence[0].transactions, []);
  assert.equal(answerMinteaQuestion('Compare spending on weekends vs weekdays on 2026-12-07', context).title, 'Choose dates with weekdays and weekends');
  assert.equal(answerMinteaQuestion('How much did I spend per day today?', context).title, 'No completed days in these dates');
  assert.equal(answerMinteaQuestion('How much did I spend per day on 2026-12-09?', context).title, 'Choose dates through today');
  assert.equal(answerMinteaQuestion('How much did I spend per day from 2026-11-29 to 2026-12-04?', context).title, 'Those dates aren’t fully loaded');
  for (const prompt of [
    'How much should I spend per week?', 'What is the average ticket price per day?', 'How much did I earn per week?',
    'Where does my money go on weekends vs weekdays when I am traveling?', 'How much did I spend at Café Market per hour?',
  ]) assert.equal(answerMinteaQuestion(prompt, context).status, 'unsupported', prompt);
});


test('daily spending rates divide exact totals before enforcing the currency display limit', () => {
  const range = { start: '2026-12-04', end: '2026-12-05' };
  const maximum = Number.MAX_SAFE_INTEGER;
  const entries = [transaction('first', -maximum, { date: range.start }), transaction('second', -maximum, { date: range.end })];
  const context = spendingDaysView(entries, range, '2026-12-06');
  assert.equal(answerMinteaQuestion('What was my average daily spend?', context).figures[0].value, maximum);
  assert.equal(answerMinteaQuestion('What was my average weekly spend?', context).title, 'The amount exceeds the supported range');
});

test('purchase days count each completed household date once and preserve posted debit evidence', () => {
  const range = { start: '2026-12-01', end: '2026-12-10' };
  const noCategory = { category: null, category_id: null, merchant: null, merchant_id: null };
  const entries = [
    transaction('purchase', -1200, { date: '2026-12-01' }),
    transaction('refund', 1200, { date: '2026-12-01' }),
    transaction('pending', -1100, { date: '2026-12-02', is_pending: true }),
    transaction('hidden', -1100, { date: '2026-12-02', is_hidden: true }),
    transaction('private', -1100, { date: '2026-12-02', account_id: 'not-visible' }),
    transaction('transfer', -1100, { date: '2026-12-02', transfer_pair_id: 'paired' }),
    transaction('split', 0, { date: '2026-12-03', has_splits: true, ...noCategory }),
    transaction('split-first', -100, { date: '2026-12-03', parent_id: 'split' }),
    transaction('split-second', -600, { date: '2026-12-03', parent_id: 'split' }),
    transaction('bank-expense-adjustment', 700, { date: '2026-12-03', parent_id: 'split', plaid_split_adjustment: true, ...noCategory }),
    transaction('deposit', 500, { date: '2026-12-04', has_splits: true, category: pay, category_id: pay.id }),
    transaction('allocation', 700, { date: '2026-12-04', parent_id: 'deposit', category: pay, category_id: pay.id }),
    transaction('bank-income-adjustment', -200, { date: '2026-12-04', parent_id: 'deposit', plaid_split_adjustment: true, ...noCategory }),
    transaction('orphan', -700, { date: '2026-12-05', parent_id: 'missing' }),
    transaction('uncategorized', -1700, { date: '2026-12-06', ...noCategory }),
    transaction('second-purchase', -900, { date: '2026-12-06' }),
    transaction('foreign-currency', -1200, { date: '2026-12-07', currency: 'CAD' }),
    transaction('deleted', -1200, { date: '2026-12-08', deleted_at: '2026-12-09' }),
    transaction('today', -1300, { date: '2026-12-09' }),
    transaction('future', -1400, { date: '2026-12-10' }),
  ];
  const context = spendingDaysView(entries, range, '2026-12-09');
  const noSpend = answerMinteaQuestion('How many no-spend days did I have?', context);
  assert.equal(noSpend.title, 'Days with no recorded purchases');
  assert.deepEqual(noSpend.figures.map(({ value }) => value), [5]);
  assert.deepEqual(noSpend.breakdown.map(({ value }) => value), [3, 8]);
  assert.deepEqual(noSpend.requestedRange, { start: '2026-12-01', end: '2026-12-08' });
  const debitIds = ['purchase', 'split-first', 'split-second', 'uncategorized', 'second-purchase'];
  assert.deepEqual(ids(noSpend.evidence[0]), debitIds);
  assert.match(noSpend.note, /posted purchase counts once, even after a refund/);
  assert.match(noSpend.note, /Today and future dates are excluded/);
  assert.match(noSpend.note, /Cash spending may be missing/);

  const spend = answerMinteaQuestion('How many days did I spend money?', context);
  assert.equal(spend.title, 'Days with recorded purchases');
  assert.equal(spend.figures[0].value, 3);
  assert.deepEqual(spend.breakdown.map(({ value }) => value), [5, 8]);
  assert.deepEqual(ids(spend.evidence[0]), debitIds);

  const streak = answerMinteaQuestion('What was my longest no-spend streak?', context);
  assert.equal(streak.title, 'Longest stretch without recorded purchases');
  assert.equal(streak.figures[0].value, 2);
  assert.deepEqual(streak.longestGap, { range: { start: '2026-12-04', end: '2026-12-05' }, occurrences: 2 });
  assert.doesNotMatch(streak.note, /2026-12-/);
  assert.deepEqual(ids(streak.evidence[0]), debitIds);
  const suggestion = suggestAskQuestions(context).find(({ label }) => label === 'Days without recorded purchases');
  assert.equal(answerMinteaQuestion(suggestion.question, context).figures[0].value, 5);
  const next = suggestAskQuestions(context, suggestion.question);
  assert.ok(!next.some(({ question }) => question === suggestion.question));
  assert.equal(answerMinteaQuestion(next[0].question, context).longestGap.occurrences, 2);
  assert.ok(!suggestAskQuestions(context, next[0].question).some(({ question }) => question === next[0].question));
});

test('a bank correction to a split refund changes net spending without creating a purchase day', () => {
  const range = { start: '2026-12-01', end: '2026-12-03' };
  const onRefundDay = (id, cents, extra = {}) => transaction(id, cents, { date: '2026-12-02', ...extra });
  const adjustment = onRefundDay('bank-adjustment', -500, {
    parent_id: 'split-refund', plaid_split_adjustment: true,
    category_id: null, category: null, merchant_id: null, merchant: null,
  });
  const entries = [
    onRefundDay('split-refund', 1500, { has_splits: true }),
    onRefundDay('first-refund-allocation', 1200, { parent_id: 'split-refund' }),
    onRefundDay('second-refund-allocation', 800, { parent_id: 'split-refund' }),
    adjustment,
  ];
  const context = spendingDaysView(entries, range, '2026-12-04');
  const day = reportSpendingByDay(entries, typeById, range).get(adjustment.date);
  assert.deepEqual([day.chargesCents, day.creditsCents, day.netCents], [500, 2000, -1500]);
  const spending = answerMinteaQuestion('How much did I spend?', context);
  assert.deepEqual(spending.figures.map(({ value }) => value), [-1500, 2000]);
  assert.deepEqual(ids(spending.evidence[0]), ['first-refund-allocation', 'second-refund-allocation', 'bank-adjustment']);

  const count = answerMinteaQuestion('How many no-spend days did I have?', context);
  assert.equal(count.figures[0].value, 3);
  assert.deepEqual(count.breakdown.map(({ value }) => value), [0, 3]);
  assert.deepEqual(ids(count.evidence[0]), []);
  const streak = answerMinteaQuestion('What was my longest no-spend streak?', context);
  assert.deepEqual(streak.longestGap, { range, occurrences: 1 });

  const onlyAdjustment = spendingDaysView(entries, range, '2026-12-04', {
    ...EMPTY_REPORT_FILTERS, categoryIds: ['uncategorized'],
  });
  assert.equal(answerMinteaQuestion('How many no-spend days did I have?', onlyAdjustment).title, 'Only bank adjustments match');
  assert.ok(!suggestAskQuestions(onlyAdjustment).some(({ label }) => label === 'Days without recorded purchases'));
});

test('purchase rankings skip a large bank correction but an explicit ledger ranking can still inspect it', () => {
  const refund = [
    transaction('refund', 1500, { has_splits: true }),
    transaction('allocation', 2000, { parent_id: 'refund' }),
    transaction('adjustment', -500, { parent_id: 'refund', plaid_split_adjustment: true, category_id: null, category: null }),
  ];
  const noPurchase = { ...view(), current: buildPeriod(refund, currentRange) };
  assert.deepEqual(answerMinteaQuestion('What was my largest purchase?', noPurchase).figures, []);
  assert.ok(!suggestAskQuestions(noPurchase).some(({ label }) => label === 'Largest expenses'));
  const mixed = { ...view(), current: buildPeriod([...refund, transaction('coffee', -435)], currentRange) };
  for (const question of ['What were my largest purchases?', 'Top charges', 'Biggest purchase']) {
    const result = answerMinteaQuestion(question, mixed);
    assert.deepEqual(ids(result.evidence[0]), ['coffee']);
    assert.deepEqual(result.figures.map(({ value }) => value), [435]);
  }
  const ledger = answerMinteaQuestion('Largest expense entries', mixed);
  assert.deepEqual(ids(ledger.evidence[0]), ['adjustment', 'coffee']);
  assert.match(ledger.figures[0].label, /Bank adjustment/);
  assert.equal(answerMinteaQuestion('How much did I spend?', mixed).figures[0].value, -1065);
});

test('merchant purchase comparisons exclude a split bank adjustment even when it has a merchant', () => {
  const entries = [
    transaction('split-refund', 1500, { has_splits: true }),
    transaction('refund-allocation', 2000, { parent_id: 'split-refund' }),
    transaction('bank-adjustment', -500, { parent_id: 'split-refund', plaid_split_adjustment: true, category_id: null, category: null }),
  ];
  const context = { ...view(), today: currentRange.end, current: buildPeriod(entries, currentRange) };
  const count = answerMinteaQuestion('Did I shop at Café Market more often?', context);
  assert.deepEqual(count.figures.map(({ value }) => value), [0, 1, -1]);
  assert.deepEqual(count.evidence.map(ids), [[], ['previous-purchase']]);
});

test('purchase days preserve explicit dates, account, currency, and inherited split tag filters', () => {
  const entries = [
    inAccount(transaction('first-checking', -1200, { date: '2026-12-01' }), checking),
    inAccount(transaction('first-card', -3000, { date: '2026-12-02' }), card),
    inAccount(transaction('split-parent', -1500, { date: '2026-12-03', has_splits: true, tags: [{ id: 'work' }] }), checking),
    inAccount(transaction('allocation', -1500, { date: '2026-12-03', parent_id: 'split-parent' }), checking),
    inAccount(transaction('foreign-card', -400, { date: '2026-12-04', currency: 'CAD' }), card),
    inAccount(transaction('last-checking', -1200, { date: '2026-12-06' }), checking),
  ];
  const range = { start: '2026-12-01', end: '2026-12-10' };
  const context = {
    ...spendingDaysView(entries, range, '2026-12-10'),
    current: buildPeriod(entries, range, EMPTY_REPORT_FILTERS, 'USD', scopedIds),
    previous: buildPeriod(previousRows.map((row) => inAccount(row, checking)), priorRange),
  };
  const checkingDays = answerMinteaQuestion('How many days did I go without spending in account "Everyday Checking" from 2026-12-01 to 2026-12-04 in USD?', context);
  assert.equal(checkingDays.title, 'Days with no recorded purchases · Everyday Checking');
  assert.equal(checkingDays.figures[0].value, 2);
  assert.deepEqual(ids(checkingDays.evidence[0]), ['first-checking', 'allocation']);
  assert.equal(answerMinteaQuestion('How many days did I spend in the previous period?', context).figures[0].value, 1);
  assert.equal(answerMinteaQuestion('How many no-spend days did I have in CAD?', context).title, 'Choose a currency in Reports');
  const cad = { ...context, currency: 'CAD', current: buildPeriod(entries, range, EMPTY_REPORT_FILTERS, 'CAD', scopedIds), previous: null };
  const cardDays = answerMinteaQuestion('How many days did I spend in account "Rewards Card" in CAD?', cad);
  assert.equal(cardDays.figures[0].value, 1);
  assert.deepEqual(ids(cardDays.evidence[0]), ['foreign-card']);

  const tagged = { ...context, current: buildPeriod(entries, range, { ...EMPTY_REPORT_FILTERS, tagIds: ['work'] }, 'USD', scopedIds) };
  const taggedDays = answerMinteaQuestion('How many days with no recorded purchases did I have?', tagged);
  assert.equal(taggedDays.figures[0].value, 8);
  assert.deepEqual(ids(taggedDays.evidence[0]), ['allocation']);

  assert.equal(answerMinteaQuestion('How many no-spend days did I have from 2026-12-01 to 2026-12-05?', context).figures[0].value, 2);
  assert.equal(answerMinteaQuestion('How many no-spend days did I have over the last 7 days?', context).figures[0].value, 5);
  assert.equal(answerMinteaQuestion('How many no-spend days did I have vs last month?', context).title, 'Use one period');
  assert.equal(answerMinteaQuestion('How many no-spend days did I have on 2026-11-22?', context).title, 'Those dates aren’t fully loaded');
  assert.equal(answerMinteaQuestion('How many no-spend days did I have on 2026-12-11?', context).title, 'Choose dates through today');
  assert.equal(answerMinteaQuestion('How many no-spend days did I have in account "Unknown"?', context).title, 'No matching account in this report');
});

test('purchase gaps include the period boundaries and withhold results without completed posted activity', () => {
  const range = { start: '2024-02-28', end: '2024-03-03' };
  const entries = [
    transaction('pay', 1000, { date: '2024-02-28', category: pay, category_id: pay.id }),
    transaction('purchase', -300, { date: '2024-03-01' }),
  ];
  const context = spendingDaysView(entries, range, '2024-03-03');
  const longest = answerMinteaQuestion('How long was my longest no-spend streak?', context);
  assert.equal(longest.figures[0].value, 2);
  assert.deepEqual(longest.longestGap, { range: { start: '2024-02-28', end: '2024-02-29' }, occurrences: 1 });
  const purchaseDay = answerMinteaQuestion('What was my longest stretch without spending on 2024-03-01?', context);
  assert.equal(purchaseDay.figures[0].value, 0);
  assert.match(purchaseDay.note, /Every completed day had a recorded purchase/);
  const incomeDay = answerMinteaQuestion('What was the longest I went without spending money on 2024-02-28?', context);
  assert.equal(incomeDay.figures[0].value, 1);
  assert.deepEqual(incomeDay.longestGap.range, { start: '2024-02-28', end: '2024-02-28' });
  assert.deepEqual(ids(incomeDay.evidence[0]), []);
  const trailing = answerMinteaQuestion('Longest no-spend streak from 2024-03-01 to 2024-03-02', context);
  assert.equal(trailing.figures[0].value, 1);
  assert.deepEqual(trailing.longestGap.range, { start: '2024-03-02', end: '2024-03-02' });
  assert.equal(purchaseDay.longestGap, undefined);

  assert.equal(answerMinteaQuestion('How many no-spend days did I have on 2024-03-02?', context).title, 'No posted activity in these dates');
  assert.equal(answerMinteaQuestion('How many days did I spend money today?', context).title, 'No completed days in these dates');
  assert.equal(answerMinteaQuestion('How many days did I spend money?', { ...context, today: undefined }).title, 'The report date is unavailable');
  const onlyToday = spendingDaysView([transaction('today', -400, { date: range.end })], range, range.end);
  assert.equal(answerMinteaQuestion('How many no-spend days did I have?', onlyToday).title, 'No posted activity in these dates');
  assert.ok(!suggestAskQuestions(onlyToday).some(({ label }) => label === 'Days without recorded purchases'));
  const unreadable = spendingDaysView([transaction('unsafe', -(2 ** 53), { date: range.start })], range, range.end);
  assert.equal(answerMinteaQuestion('How many no-spend days did I have?', unreadable).title, 'The amount exceeds the supported range');
  assert.ok(!suggestAskQuestions(unreadable).some(({ label }) => label === 'Days without recorded purchases'));
  for (const prompt of ['Will I have a no-spend streak?', 'What is my current no-spend streak?', 'How many days did I spend money across currencies?']) {
    assert.equal(answerMinteaQuestion(prompt, context).status, 'unsupported', prompt);
  }
});
