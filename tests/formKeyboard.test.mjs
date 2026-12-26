import assert from 'node:assert/strict';
import test from 'node:test';
import { decimalFormAmount, decimalFormUnits, formKeyboardDismissMode, formSubmitProps } from '../apps/mintea/lib/formKeyboard.ts';
import { parseManualAccountAmount } from '../packages/core/src/domain/manualAccounts.ts';
import { parseHoldingMicros } from '../packages/core/src/domain/holdings.ts';

test('scrolling a form into view keeps web focus while native users can swipe away the keyboard', () => {
  assert.equal(formKeyboardDismissMode('web'), 'none');
  assert.equal(formKeyboardDismissMode('ios'), 'interactive');
  assert.equal(formKeyboardDismissMode('android'), 'on-drag');
});

test('submitting a field for review keeps it focused for inline validation on each platform', () => {
  assert.deepEqual(formSubmitProps('web', 'submit'), { blurOnSubmit: false });
  assert.deepEqual(formSubmitProps('web', 'blurAndSubmit'), { blurOnSubmit: true });
  assert.deepEqual(formSubmitProps('web'), {});
  for (const platform of ['ios', 'android']) {
    assert.deepEqual(formSubmitProps(platform, 'submit'), { submitBehavior: 'submit' });
    assert.deepEqual(formSubmitProps(platform, 'blurAndSubmit'), { submitBehavior: 'blurAndSubmit' });
    assert.deepEqual(formSubmitProps(platform, 'newline'), { submitBehavior: 'newline' });
    assert.deepEqual(formSubmitProps(platform), {});
  }
});

test('money drafts accept a comma on web and native keyboards without turning extra decimals into thousands', () => {
  for (const locale of ['fr-FR', 'de-DE', 'en-US']) {
    assert.equal(decimalFormAmount('12,34', locale), '12.34');
    assert.equal(decimalFormAmount(',5', locale), '.5');
    assert.equal(decimalFormAmount('12,', locale), '12.');
    assert.equal(decimalFormAmount('-0,01', locale), '-0.01');
    assert.equal(decimalFormAmount('$0,01', locale), '$0.01');
    assert.equal(decimalFormAmount('12.34', locale), '12.34');
    for (const text of ['0,005', '-0,005', '$0,123', '000,123']) {
      assert.equal(decimalFormAmount(text, locale), null);
    }
  }
});

test('a thousands group requires a decimal-point locale', () => {
  assert.equal(decimalFormAmount('1,234', 'fr-FR'), null);
  assert.equal(decimalFormAmount('1,234', 'en-US'), '1,234');
  assert.equal(decimalFormAmount('1,234.56', 'fr-FR'), null);
  assert.equal(decimalFormAmount('1,234.56', 'en-US'), '1,234.56');
});

test('ungrouped Arabic and Persian drafts reach the exact cents parser with their signs intact', () => {
  for (const [text, cents] of [
    ['١٢٫٣٤', 1234], ['۱۲٫۳۴', 1234], ['١٢.٣٤', 1234], ['12٫34', 1234],
    ['٫٥', 50], ['١٢٫', 1200], ['۰٫۰۰', 0], ['−۱۲٫۳۴', -1234],
    ['\u061c-١٢٫٣٤', -1234], ['\u200e−۱۲٫۳۴', -1234],
  ]) {
    assert.equal(parseManualAccountAmount(decimalFormAmount(text, 'en-US') ?? ''), cents, text);
  }
  assert.equal(decimalFormAmount('\u061c+١٢٫٣٤', 'ar-EG'), '+12.34');
  for (const text of ['١٬٢٣٤٫٥٦', '١,٢٣٤', '١٢٫٣.٤', '١٢٫٣٫٤', '١٢٫٣٤٥', '١٢e٣', '١٢\u200f٣٤', '٫', '٩٠٠٧١٩٩٢٥٤٧٤٠٩٫٩٢']) {
    assert.equal(parseManualAccountAmount(decimalFormAmount(text, 'ar-EG') ?? ''), null, text);
  }
  assert.equal(parseManualAccountAmount(decimalFormAmount('٩٠٠٧١٩٩٢٥٤٧٤٠٩٫٩١', 'ar-EG') ?? ''), Number.MAX_SAFE_INTEGER);
});

test('fractional units accept six places and distinguish them from grouped entries', () => {
  assert.equal(decimalFormUnits('1,234', 'fr-FR'), '1.234');
  assert.equal(decimalFormUnits('1,234', 'en-US'), '1,234');
  assert.equal(decimalFormUnits('0,005', 'en-US'), '0.005');
  assert.equal(decimalFormUnits('1,234.5', 'en-US'), '1,234.5');
  assert.equal(decimalFormUnits('1,234.5', 'de-DE'), null);
  assert.equal(decimalFormUnits(' 1,234567 ', 'en-US'), '1.234567');
  assert.equal(decimalFormUnits(',000001', 'fr-FR'), '.000001');
  assert.equal(decimalFormUnits('1,2345678', 'fr-FR'), null);
  assert.equal(decimalFormUnits('0,000001', 'de-DE'), '0.000001');
  assert.equal(parseHoldingMicros(decimalFormUnits('۱٫۲۳۴۵۶۷', 'fa-IR') ?? ''), 1234567);
  assert.equal(parseHoldingMicros(decimalFormUnits('۱٫۲۳۴۵۶۷۸', 'fa-IR') ?? ''), null);
  assert.equal(parseHoldingMicros(decimalFormUnits('١٬٢٣٤', 'ar-EG') ?? ''), null);
});
