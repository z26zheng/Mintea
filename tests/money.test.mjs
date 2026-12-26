import test from 'node:test';
import assert from 'node:assert/strict';
import { formatMoney, formatMoneyCompact, formatExactMoney, parseMoney } from '../packages/core/src/domain/money.ts';

test('money entry accepts exact cents, valid grouping and accounting negatives', () => {
  for (const [value, cents] of [
    ['.05', 5], [' 100.5 ', 10050], ['9.', 900], ['$1,234.56', 123456],
    ['($7.05)', -705], ['-$2', -200], ['$-2', -200], ['+4', 400], ['-0', 0],
    ['90,071,992,547,409.91', Number.MAX_SAFE_INTEGER],
  ]) assert.equal(parseMoney(value), cents, value);
});

test('bad money input never changes into a plausible amount', () => {
  for (const value of [
    '', ' ', '-', '+', '.', '1.999', '1e3', '1 234', '12 EUR', '1,00', '12-12',
    '1,00,000', '$1$2', '1..1', '1.23 4', '(1', '1)', '(-1)', '-+2', '(-$7)',
    '90071992547409.92', '-90071992547409.92', '1'.repeat(400),
  ]) assert.equal(parseMoney(value), null, value);
});


test('formatting preserves the final cent of large safe balances and localizes the fraction', () => {
  assert.equal(formatMoney(Number.MAX_SAFE_INTEGER), '$90,071,992,547,409.91');
  assert.equal(formatMoney(Number.MAX_SAFE_INTEGER - 1), '$90,071,992,547,409.90');
  assert.equal(formatMoney(-Number.MAX_SAFE_INTEGER), '-$90,071,992,547,409.91');
  assert.match(formatMoney(Number.MAX_SAFE_INTEGER, { locale: 'de-DE', currency: 'EUR' }), /^90\.071\.992\.547\.409,91/);
});

test('supported currency formatters keep locale conventions without a duplicate sign', () => {
  for (const locale of ['en-US', 'fr-FR', 'ar-EG', 'de-DE']) {
    for (const signDisplay of ['always', 'auto', 'exceptZero', 'never']) {
      const reference = new Intl.NumberFormat(locale, { style: 'currency', currency: 'USD', signDisplay });
      for (const cents of [-100, -1, 0, 1, 100, Number.MAX_SAFE_INTEGER, -Number.MAX_SAFE_INTEGER]) {
        const exact = String(Math.trunc(cents / 100)) + '.' + String(Math.abs(cents % 100)).padStart(2, '0');
        const expected = reference.format(Math.abs(cents) >= 100 ? exact : cents / 100);
        assert.equal(formatMoney(cents, { locale, signDisplay }), expected, `${locale} ${signDisplay} ${cents}`);
      }
    }
  }
  assert.equal(formatExactMoney(9999999999999999901n, 'USD'), '$99,999,999,999,999,999.01');
  assert.equal(formatExactMoney(-123456n, ' '), '-1,234.56');
});

test('compact currency rounds positive and negative ties symmetrically and promotes at a unit boundary', () => {
  for (const [amount, display] of [[105000, '$1.1K'], [99949999, '$999K'], [99950000, '$1.0M'],
    [99999999, '$1.0M'], [99950000000, '$1.0B']]) {
    assert.equal(formatMoneyCompact(amount), display);
    assert.equal(formatMoneyCompact(-amount), '-' + display);
  }
});
