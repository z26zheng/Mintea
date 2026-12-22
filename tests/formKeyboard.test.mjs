import assert from 'node:assert/strict';
import test from 'node:test';
import { decimalFormAmount, decimalKeyboardAmount, decimalKeyboardUnits, formKeyboardDismissMode, formSubmitProps } from '../apps/mintea/lib/formKeyboard.ts';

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

test('a native decimal keypad accepts a comma without treating extra decimal places as thousands', () => {
  assert.equal(decimalKeyboardAmount('12,34', 'ios', 'fr-FR'), '12.34');
  assert.equal(decimalKeyboardAmount(',5', 'android', 'de-DE'), '.5');
  assert.equal(decimalKeyboardAmount('12,', 'ios', 'fr-FR'), '12.');
  assert.equal(decimalKeyboardAmount('1,234', 'ios', 'fr-FR'), null);
  assert.equal(decimalKeyboardAmount('1,234', 'android', 'en-US'), '1,234');
  assert.equal(decimalKeyboardAmount('1,234', 'web', 'fr-FR'), '1,234');
  assert.equal(decimalKeyboardAmount('12.34', 'ios', 'fr-FR'), '12.34');
});

test('localized decimal forms accept unambiguous fractions and limit grouping to decimal-point locales', () => {
  assert.equal(decimalFormAmount('12,34', 'fr-FR'), '12.34');
  assert.equal(decimalFormAmount('1,234', 'fr-FR'), null);
  assert.equal(decimalFormAmount('1,234.56', 'en-US'), '1,234.56');
  assert.equal(decimalFormAmount('12.34', 'de-DE'), '12.34');
});

test('native keyboards separate fractional units from grouped entries and preserve web parsing', () => {
  for (const platform of ['ios', 'android']) {
    assert.equal(decimalKeyboardUnits('1,234', platform, 'fr-FR'), '1.234');
    assert.equal(decimalKeyboardUnits('1,234', platform, 'en-US'), '1,234');
    assert.equal(decimalKeyboardUnits('0,005', platform, 'en-US'), '0.005');
    assert.equal(decimalKeyboardUnits('1,234.5', platform, 'en-US'), '1,234.5');
    assert.equal(decimalKeyboardUnits('1,234.5', platform, 'de-DE'), null);
    assert.equal(decimalKeyboardUnits(' 1,234567 ', platform, 'en-US'), '1.234567');
    assert.equal(decimalKeyboardUnits(',000001', platform, 'fr-FR'), '.000001');
    assert.equal(decimalKeyboardUnits('1,2345678', platform, 'fr-FR'), null);
    assert.equal(decimalKeyboardAmount('-0,01', platform, 'fr-FR'), '-0.01');
    assert.equal(decimalKeyboardAmount('$0,01', platform, 'fr-FR'), '$0.01');
    assert.equal(decimalKeyboardAmount('1,234.56', platform, 'fr-FR'), null);
    assert.equal(decimalKeyboardAmount('1,234.56', platform, 'en-US'), '1,234.56');
  }
  assert.equal(decimalKeyboardUnits('0,000001', 'web', 'de-DE'), '0,000001');
});
