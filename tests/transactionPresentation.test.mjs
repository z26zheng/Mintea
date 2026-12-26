import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatLedgerBound,
  formatTransactionAmount,
  ledgerDaySections,
  ledgerFilterAfterLayoutChange,
  ledgerOfflineMessage,
  ledgerResultSummary,
  displayedAmountParts, parseLedgerAmountRange,
  transactionCategoryLabel,
} from '../apps/mintea/components/transactionPresentation.ts';
import { parseManualAccountAmount } from '../packages/core/src/domain/manualAccounts.ts';

test('transaction amounts show currency, exact cents, and direction', () => {
  assert.equal(formatTransactionAmount(1, 'USD'), '+$0.01');
  assert.equal(formatTransactionAmount(-1, 'EUR'), '-€0.01');
  assert.equal(formatTransactionAmount(-0, 'USD'), '$0.00');
  assert.equal(formatTransactionAmount(100, 'USD'), '+$1.00');
  assert.equal(formatTransactionAmount(1, 'CAD', false), 'CA$0.01');
  assert.equal(formatTransactionAmount(Number.MAX_SAFE_INTEGER, 'USD'), '+$90,071,992,547,409.91');
  assert.equal(formatTransactionAmount(-Number.MAX_SAFE_INTEGER, 'USD'), '-$90,071,992,547,409.91');
  assert.equal(formatTransactionAmount(2n * BigInt(Number.MAX_SAFE_INTEGER), 'USD'), '+$180,143,985,094,819.82');
  assert.equal(formatTransactionAmount(Number.MAX_SAFE_INTEGER + 1, 'USD'), 'Amount unavailable');
});

test('the ledger can read back its displayed prices without guessing ambiguous symbols', () => {
  const marks = ['AUD', 'BRL', 'CAD', 'CNY', 'EUR', 'HKD', 'ILS', 'INR', 'MXN', 'NZD', 'PHP',
    'TWD', 'VND', 'XAF', 'XCD', 'XCG', 'XOF', 'XPF', 'CHF'];
  for (const currency of marks) {
    const amount = formatTransactionAmount(-123456, currency);
    assert.deepEqual(displayedAmountParts(amount), { amount: '1,234.56', sign: '-', marked: true, currency }, amount);
  }
  for (const symbol of ['$', '¥', '£', '₩']) {
    assert.deepEqual(displayedAmountParts(symbol + '24.83'), { amount: '24.83', sign: '', marked: true, currency: undefined });
  }
  assert.equal(displayedAmountParts('F\u202fCFA\u00a012.34').currency, 'XOF');
  assert.equal(displayedAmountParts('FCFA\u00a012.34').currency, 'XAF');
});

test('day headers keep pending and posted amounts separate per currency, including credits and filtered split rows', () => {
  const row = (amount_cents, is_pending = false, currency = 'USD', date = '2026-12-20') => ({ date, amount_cents, is_pending, currency });
  const entries = [row(-675, true), row(-9500), row(-86, false, 'usd '), row(-100, false, 'CAD'), row(35, false, 'CAD'),
    row(80, true, 'CAD'), row(120, true, 'USD', '2026-12-19')];
  const days = ledgerDaySections(entries, true);
  assert.deepEqual(days[0].totals, [
    { currency: 'CAD', pending: false, cents: -65n }, { currency: 'CAD', pending: true, cents: 80n },
    { currency: 'USD', pending: false, cents: -9586n }, { currency: 'USD', pending: true, cents: -675n },
  ]);
  assert.deepEqual(days[1].totals, []);
  assert.deepEqual(days.flatMap(day => day.data), entries);
  assert.deepEqual(ledgerDaySections(entries, false)[1].totals, [{ currency: 'USD', pending: true, cents: 120n }]);
  assert.deepEqual(ledgerDaySections([], true), []);
  assert.deepEqual(ledgerDaySections([{ ...row(-100), parent_id: 'parent' }], false)[0].totals,
    [{ currency: 'USD', pending: false, cents: -100n }]);
});

test('unsafe amounts withhold only the affected day, currency and posting status', () => {
  const max = Number.MAX_SAFE_INTEGER;
  const entries = [max, max].map(amount_cents => ({ date: '2026-12-20', amount_cents, currency: 'USD', is_pending: false }));
  const pending = { ...entries[0], is_pending: true };
  const [day] = ledgerDaySections([...entries, pending, { ...pending, amount_cents: max + 1 }, pending], false);
  assert.equal(day.totals[0].cents, 2n * BigInt(max));
  assert.equal(day.totals[1].cents, null);
});

test('result totals retain all matching allocations and keep exact currency and posting totals', () => {
  const row = (id, amount_cents, parent_id = null, currency = 'USD', is_pending = false) =>
    ({ id, amount_cents, parent_id, currency, is_pending });
  const max = Number.MAX_SAFE_INTEGER;
  assert.deepEqual(ledgerResultSummary([
    row('original', -600),
    row('allocation-a', -125, 'outside-results'), row('allocation-b', -275, 'outside-results', 'usd '),
    row('large-a', max, null, 'CAD'), row('large-b', max, null, 'CAD'),
    row('unknown-a', -500, null, 'XX?'), row('unknown-b', -500, null, '   '),
    row('pending', 125, null, 'CAD', true), row('unsafe-pending', max + 1, null, 'USD', true),
  ]), { count: 9, totals: [
    { currency: '', pending: false, cents: null },
    { currency: 'CAD', pending: false, cents: 2n * BigInt(max) },
    { currency: 'USD', pending: false, cents: -1000n },
    { currency: 'CAD', pending: true, cents: 125n },
    { currency: 'USD', pending: true, cents: null },
  ] });
});

test('amount bounds represent exact nonnegative magnitudes in the transaction currency', () => {
  const parse = (min, max) => parseLedgerAmountRange({ min, max }, parseManualAccountAmount);
  assert.deepEqual(parse(' ', ''), { minimum: null, maximum: null, minInvalid: false, maxInvalid: false, reversed: false });
  assert.deepEqual(parse('0', '90,071,992,547,409.91'), {
    minimum: 0, maximum: Number.MAX_SAFE_INTEGER, minInvalid: false, maxInvalid: false, reversed: false,
  });
  for (const value of ['-1.23', '-0', '1.001', '1e3', '$2', '1,2', '90,071,992,547,409.92']) {
    assert.equal(parse(value, '').minInvalid, true, value);
    assert.equal(parse('', value).maxInvalid, true, value);
  }
  assert.equal(parse('3.01', '3').reversed, true);
  assert.equal(parse('3', '3.00').reversed, false);
  assert.equal(formatLedgerBound(Number.MAX_SAFE_INTEGER), '90,071,992,547,409.91');
  assert.equal(formatLedgerBound(100), '1');
});

test('saved native filter bounds can reopen as ungrouped exact cents', () => {
  const maximum = formatLedgerBound(Number.MAX_SAFE_INTEGER, false);
  assert.equal(maximum, '90071992547409.91');
  assert.equal(formatLedgerBound(123400, false), '1234');
  assert.equal(formatLedgerBound(1, false), '0.01');
  assert.deepEqual(parseLedgerAmountRange({ min: '', max: maximum }, parseManualAccountAmount), {
    minimum: null, maximum: Number.MAX_SAFE_INTEGER, minInvalid: false, maxInvalid: false, reversed: false,
  });
});

test('an unchanged layout keeps open filters, and a resize only dismisses anchored filters', () => {
  for (const desktop of [false, true]) {
    assert.equal(ledgerFilterAfterLayoutChange('merchants', desktop, desktop), 'merchants');
    assert.equal(ledgerFilterAfterLayoutChange('merchants', desktop, !desktop), null);
    assert.equal(ledgerFilterAfterLayoutChange('period', desktop, !desktop), 'period');
    assert.equal(ledgerFilterAfterLayoutChange('amount', desktop, !desktop), 'amount');
  }
});

test('a paused ledger distinguishes cached rows from an unavailable search, then clears the status on reconnect', () => {
  assert.equal(ledgerOfflineMessage(false, false, true), 'Showing previously loaded transactions. Reconnect to refresh or make changes.');
  assert.equal(ledgerOfflineMessage(true, true, false), 'Reconnect to load transactions.');
  assert.equal(ledgerOfflineMessage(false, true, false), 'Reconnect to load transactions.');
  assert.equal(ledgerOfflineMessage(true, false, true), null);
});

test('a pending or missing label never describes an assigned transaction as uncategorized', () => {
  assert.equal(transactionCategoryLabel(null, undefined, true), 'Uncategorized');
  assert.equal(transactionCategoryLabel('food', undefined, true), 'Loading category…');
  assert.equal(transactionCategoryLabel('food', null), 'Category unavailable');
  assert.equal(transactionCategoryLabel('food', '   '), 'Category unavailable');
  assert.equal(transactionCategoryLabel('food', 'Groceries', true), 'Groceries');
  assert.equal(transactionCategoryLabel('system', 'Uncategorized'), 'Uncategorized');
});
