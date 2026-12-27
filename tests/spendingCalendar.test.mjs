import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

import {
  EMPTY_REPORT_FILTERS, filterReportTransactions, reportSpendingByDay, summarizePeriod, summarizeReportSpending,
} from '../packages/core/src/domain/reports.ts';

const dates = new URL('../packages/core/src/domain/dates.ts', import.meta.url).href;
const money = new URL('../packages/core/src/domain/money.ts', import.meta.url).href;
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@mintea/core' && context.parentURL.endsWith('/spendingDisplay.ts')) return nextResolve(money, context);
    if (specifier === '../dateChooser') return nextResolve('../dateChooser.ts', context);
    return nextResolve(specifier === '@mintea/core' ? dates : specifier, context);
  },
});
const { defaultSpendingDay, spendingCalendarGrid, spendingCalendarWeek, spendingWindowRows, stepSpendingWindow } =
  await import('../apps/mintea/components/reports/spendingCalendarDates.ts');
const { spendingDisplay, reportChangeDisplay } = await import('../apps/mintea/components/reports/spendingDisplay.ts');
hooks.deregister();

test('spending uses a positive magnitude and labels net credits consistently across the calendar and report', () => {
  assert.deepEqual(spendingDisplay(-499, 'USD'), { valid: true, credit: true, label: 'Net credit', amount: '+$4.99' });
  assert.deepEqual(spendingDisplay(2523, 'USD'), { valid: true, credit: false, label: 'Net spending', amount: '$25.23' });
  assert.equal(spendingDisplay(-0, 'USD').amount, '$0.00');
  assert.equal(spendingDisplay(-1, 'CAD').amount, '+CA$0.01');
  assert.equal(spendingDisplay(-Number.MAX_SAFE_INTEGER, 'USD').amount, '+$90,071,992,547,409.91');
  assert.deepEqual(spendingDisplay(Number.NaN, 'USD'), { valid: false, credit: false, label: 'Net spending', amount: 'Out of range' });
});

test('sub-percent and sign-crossing comparisons show a signed direction without rounding to zero', () => {
  assert.equal(reportChangeDisplay(17, 17 / 628750, 'USD'), '$0.17 more');
  assert.equal(reportChangeDisplay(-1, -1 / 8000, 'CAD'), 'CA$0.01 less');
  assert.equal(reportChangeDisplay(200, null, 'USD'), '$2.00 more');
  assert.equal(reportChangeDisplay(-500, -0.125, 'USD'), '12.5% less');
  assert.equal(reportChangeDisplay(200, 0.01, 'USD'), '1% more');
  assert.equal(reportChangeDisplay(0, null, 'USD'), 'No change');
  assert.equal(reportChangeDisplay(Number.NaN, null, 'USD'), null);
});

const december = { start: '2026-12-01', end: '2026-12-21' };

test('December 2026 shows Monday–Sunday weeks and clips them to the selected report dates', () => {
  const grid = spendingCalendarGrid('2026-12-01');
  assert.deepEqual(grid[0], [null, '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06']);
  assert.deepEqual(grid[1], ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13']);
  assert.deepEqual(spendingCalendarWeek('2026-12-03', december), { start: '2026-12-01', end: '2026-12-06' });
  assert.deepEqual(spendingCalendarWeek('2026-12-13', december), { start: '2026-12-07', end: '2026-12-13' });
  assert.deepEqual(spendingCalendarWeek('2026-12-21', december), { start: '2026-12-21', end: '2026-12-21' });

  const leap = { start: '2028-02-28', end: '2028-03-02' };
  assert.deepEqual(spendingCalendarGrid('2028-02-01').at(-1), ['2028-02-28', '2028-02-29', null, null, null, null, null]);
  assert.deepEqual(spendingCalendarWeek('2028-02-29', leap), leap);
});

test('calendar day and week controls step across months within the selected range', () => {
  const range = { start: '2026-11-27', end: '2026-12-08' };
  assert.equal(stepSpendingWindow('2026-11-30', 'day', range, 1), '2026-12-01');
  assert.equal(stepSpendingWindow('2026-12-08', 'day', range, 1), '2026-12-08');
  assert.equal(stepSpendingWindow('2026-12-02', 'week', range, -1), '2026-11-29');
  assert.equal(stepSpendingWindow('2026-12-02', 'week', range, 1), '2026-12-07');
  assert.equal(stepSpendingWindow('2026-11-29', 'week', range, -1), '2026-11-27');
});

function entry(id, props = {}) {
  return {
    id, household_id: 'household', account_id: 'selected',
    currency: 'USD', date: '2026-12-07', amount_cents: -1000,
    category_id: 'expense', category: { id: 'expense', name: 'Groceries' },
    parent_id: null, transfer_pair_id: null, has_splits: false, is_hidden: false, is_pending: false, deleted_at: null,
    tags: [{ id: 'chosen-tag' }], merchant_id: 'chosen-merchant',
    ...props,
  };
}

test('calendar drilldowns reconcile to report spending after filters, credits and split eligibility', () => {
  const types = new Map([['expense', 'expense'], ['income', 'income'], ['transfer', 'transfer']]);
  const early = entry('early', { date: '2026-12-01', amount_cents: -900 });
  const rows = [
    entry('split-parent', { amount_cents: -2400, has_splits: true }),
    entry('split-part', { parent_id: 'split-parent', amount_cents: -1400, tags: [] }),
    entry('another-split-part', { parent_id: 'split-parent', amount_cents: -1000, merchant_id: 'another-merchant' }),
    entry('refund', { date: '2026-12-13', amount_cents: 400 }),
    entry('next-week', { date: '2026-12-14', amount_cents: -800 }),
    early,
    entry('outside-range', { date: '2026-11-30', amount_cents: -6000 }),
    entry('income', { category: { id: 'income' }, category_id: 'income', amount_cents: 7000 }),
    entry('uncategorized-deposit', { category: null, category_id: null, amount_cents: 6000 }),
    entry('transfer', { transfer_pair_id: 'pair' }),
    entry('pending', { is_pending: true }),
    entry('hidden-parent', { has_splits: true, is_hidden: true }),
    entry('hidden-parent-part', { parent_id: 'hidden-parent' }),
    entry('wrong-currency', { currency: 'CAD' }),
    entry('wrong-household', { household_id: 'other' }),
    entry('wrong-account', { account_id: 'inaccessible' }),
    entry('wrong-tag', { tags: [{ id: 'another-tag' }] }),
  ];
  const filters = { ...EMPTY_REPORT_FILTERS, accountIds: ['selected', 'inaccessible'],
    merchantIds: ['chosen-merchant'], tagIds: ['chosen-tag'] };
  const matches = filterReportTransactions(rows, types, filters, 'USD', new Set(['selected']), 'household');
  const days = reportSpendingByDay(matches, types, december);

  assert.deepEqual(days.get('2026-12-07').transactions.map(({ id }) => id), ['split-part']);
  assert.equal(days.get('2026-12-13').netCents, -400);
  assert.equal(days.has('2026-11-30'), false);
  assert.equal(days.has('2026-12-08'), false);

  const weekRows = spendingWindowRows(days, spendingCalendarWeek('2026-12-07', december));
  assert.deepEqual(weekRows.map(({ id }) => id), ['refund', 'split-part']);
  assert.deepEqual(summarizeReportSpending(weekRows), { chargesCents: 1400, creditsCents: 400, netCents: 1000 });
  const monthNet = summarizeReportSpending(spendingWindowRows(days, december)).netCents;
  assert.equal(monthNet, summarizePeriod(matches.filter(({ date }) => date >= december.start), types).spendingCents);
  assert.equal(defaultSpendingDay(days, december), '2026-12-14');
  assert.equal(defaultSpendingDay(new Map(), december), december.end);
});

test('large credits and charges offset exactly even when a gross total is outside the supported range', () => {
  const max = Number.MAX_SAFE_INTEGER;
  const result = summarizeReportSpending([
    entry('charge', { amount_cents: -max }),
    entry('more-charges', { amount_cents: -500 }),
    entry('refund', { amount_cents: 500 }),
  ]);
  assert.equal(Number.isNaN(result.chargesCents), true);
  assert.equal(result.creditsCents, 500);
  assert.equal(result.netCents, max);
});
