import assert from 'node:assert/strict';
import test from 'node:test';

// Reproduce iOS Hermes without changing the device or relying on a locale
// polyfill. Its NumberFormat reports sign support but renders auto for all
// modes, lacks formatToParts, and cannot format BigInt inputs.
const NativeFormat = Intl.NumberFormat;
function limitedFormatter(locale, options) {
  const formatter = new NativeFormat(locale, { ...options, signDisplay: 'auto' });
  return {
    format(value) {
      if (typeof value === 'bigint') throw new TypeError('Cannot convert BigInt to number');
      return formatter.format(value);
    },
    resolvedOptions: () => ({ ...formatter.resolvedOptions(), signDisplay: options?.signDisplay }),
  };
}

test('native ledger, receipt, family and investment amounts work without number parts or native signs', async () => {
  try {
    Intl.NumberFormat = limitedFormatter;
    const { decimalKeyboardAmount, decimalKeyboardUnits } = await import('../apps/mintea/lib/formKeyboard.ts');
    assert.equal(decimalKeyboardAmount('1,234', 'ios', 'fr-FR'), null);
    assert.equal(decimalKeyboardUnits('1,234', 'ios', 'fr-FR'), '1.234');
    const { formatMoney, formatMoneyCompact, formatSignedChange } = await import('@mintea/core/domain/money');
    const { formatFamilyAmount } = await import('../apps/mintea/lib/familyMoney.ts');
    const { formatTransactionAmount, formatLedgerBound } = await import('../apps/mintea/components/transactionPresentation.ts');
    const { formatHoldingMoney } = await import('../packages/core/src/domain/holdings.ts');
    const { readReceiptPaste } = await import('../packages/core/src/domain/splits.ts');
    for (const [amount, expected] of [[-1, '-$0.01'], [0, '$0.00'], [-0, '$0.00'], [1, '+$0.01'],
      [994804, '+$9,948.04'], [-994804, '-$9,948.04'], [Number.MAX_SAFE_INTEGER, '+$90,071,992,547,409.91']]) {
      assert.equal(formatMoney(amount, { signDisplay: 'exceptZero' }), expected);
      assert.equal(formatHoldingMoney(amount, 'USD', true), expected);
      assert.equal(formatTransactionAmount(amount, 'USD'), expected);
      assert.equal(formatFamilyAmount(amount, 'USD'), expected.replace(/^\+/, ''));
    }
    assert.equal(formatTransactionAmount(1n, 'CAD'), '+CA$0.01');
    assert.equal(formatTransactionAmount(-1n, 'EUR', false), '-€0.01');
    assert.equal(formatLedgerBound(Number.MAX_SAFE_INTEGER), '90,071,992,547,409.91');
    assert.equal(formatHoldingMoney(90071992547409930001n, 'USD', true), '+$900,719,925,474,099,300.01');
    assert.equal(formatMoney(-53, { signDisplay: 'never' }), '$0.53');
    assert.equal(formatMoney(-1, { signDisplay: 'exceptZero', hideCents: true }), '$0');
    assert.equal(formatMoney(0, { signDisplay: 'always' }), '+$0.00');
    assert.match(formatMoney(Number.MAX_SAFE_INTEGER, { currency: 'EUR', locale: 'de-DE', signDisplay: 'exceptZero' }), /^\+90\.071\.992\.547\.409,91/);
    assert.equal(formatMoneyCompact(105000, { signDisplay: 'exceptZero' }), '+$1.1K');
    for (const style of ['percent', 'decimal']) {
      assert.ok(formatSignedChange(1, style).includes('+'));
      assert.ok(formatSignedChange(-1, style).includes('-'));
      assert.doesNotMatch(formatSignedChange(-0.00001, style), /[+-]/);
    }
    const parsed = readReceiptPaste('Tea $2.75\nSoda USD 3.00\nEuro €4.00\nTotal $5.75', 'USD');
    assert.deepEqual(parsed.items.map(({ name, price, confirmSymbol }) => [name, price, confirmSymbol]),
      [['Tea', '2.75', true], ['Soda', '3.00', false]]);
    assert.deepEqual(parsed.excluded.map(({ reason }) => reason), ['currency', 'total']);
    assert.equal(parsed.printedTotal.cents, 575);
  } finally {
    Intl.NumberFormat = NativeFormat;
  }
});
