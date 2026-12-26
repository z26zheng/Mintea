import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

import { formatLedgerBound, parseLedgerAmountRange } from '../apps/mintea/components/transactionPresentation.ts';
import { decimalFormAmount } from '../apps/mintea/lib/formKeyboard.ts';
import { parseManualAccountAmount } from '../packages/core/src/domain/manualAccounts.ts';

const component = '../apps/mintea/components/LedgerFilters.tsx';
const { outputText } = ts.transpileModule(readFileSync(new URL(component, import.meta.url), 'utf8'), {
  fileName: component, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
});
const require = createRequire(import.meta.url);
const activityDates = new URL('../packages/core/src/domain/activitySavedSearch.ts', import.meta.url);
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  if (context.parentURL === activityDates.href && specifier === './dates') return nextResolve('./dates.ts', context);
  return nextResolve(specifier, context);
} });
const { isActivityCurrency, isValidActivityDate } = await import(activityDates);
hooks.deregister();

function filterDialog(platform, range, { date = false } = {}) {
  const exports = {};
  const applied = [];
  const buttons = new Map();
  const fields = new Map();
  const state = [];
  let stateIndex = 0;
  const passthrough = ({ children }) => children;
  const errorField = (props) => {
    fields.set(props.label, props);
    return props.error ? createElement('p', {}, props.error) : null;
  };
  const modules = {
    react: { useState(initial) {
      const index = stateIndex++;
      if (!(index in state)) state[index] = typeof initial === 'function' ? initial() : initial;
      return [state[index], (value) => { state[index] = typeof value === 'function' ? value(state[index]) : value; }];
    } },
    'react-native': { Platform: { OS: platform }, Pressable: passthrough, Text: passthrough, View: passthrough },
    '@mintea/core': { isActivityCurrency, isValidActivityDate, parseManualAccountAmount },
    '../lib/choiceKeyboard': {},
    '../lib/formKeyboard': { decimalFormAmount: (input) => decimalFormAmount(input, 'fr-FR') },
    './BillDateInput': { BillDateInput: errorField },
    './LedgerActionDialog': { LedgerActionDialog: passthrough },
    './transactionPresentation': { formatLedgerBound, parseLedgerAmountRange },
    './ui': {
      Button: (props) => { buttons.set(props.label, props); return null; },
      Field: errorField,
    },
  };
  new Function('require', 'exports', outputText)((name) => Object.hasOwn(modules, name) ? modules[name] : require(name), exports);
  return { applied, render() {
    stateIndex = 0;
    fields.clear();
    buttons.clear();
    const html = renderToStaticMarkup(createElement(date ? exports.LedgerDateFilter : exports.LedgerAmountFilter, {
      range, period: 'all', close: () => {}, apply: (...values) => applied.push(date ? values : values[0]),
    }));
    return { button: buttons.get(date ? 'Apply dates' : 'Apply amount'), buttons, fields, applied, html };
  } };
}

test('typed comma amounts validate and round-trip as ungrouped bounds on web and native', () => {
  for (const platform of ['web', 'ios', 'android']) {
    const dialog = filterDialog(platform, { min: '', max: '' });
    dialog.render().fields.get('At least').onChangeText('1,234');
    const ambiguous = dialog.render();
    assert.equal(ambiguous.button.disabled, true);
    ambiguous.fields.get('At least').onSubmitEditing();
    assert.deepEqual(ambiguous.applied, []);
    assert.match(ambiguous.html, /Enter a nonnegative amount/);

    ambiguous.fields.get('At least').onChangeText('12,50');
    ambiguous.fields.get('At most').onChangeText('90071992547409,91');
    const precise = dialog.render();
    assert.equal(precise.button.disabled, false);
    precise.button.onPress();
    assert.deepEqual(precise.applied, [{ min: '12.50', max: '90071992547409.91' }]);
    assert.deepEqual(parseLedgerAmountRange(precise.applied[0], parseManualAccountAmount), {
      minimum: 1250, maximum: Number.MAX_SAFE_INTEGER, minInvalid: false, maxInvalid: false, reversed: false,
    });
    const reopened = filterDialog(platform, precise.applied[0]).render();
    assert.equal(reopened.fields.get('At least').value, '12.50');
    assert.equal(reopened.fields.get('At most').value, '90071992547409.91');
  }
});

test('reopening a saved grouped range in a decimal-comma locale preserves its original cents', () => {
  const grouped = filterDialog('web', { min: ' 1,234 ', max: '9,001.25' }).render();
  assert.equal(grouped.fields.get('At least').value, '1234');
  assert.equal(grouped.fields.get('At most').value, '9001.25');
  assert.equal(grouped.button.disabled, false);
  grouped.button.onPress();
  assert.deepEqual(grouped.applied, [{ min: '1234', max: '9001.25' }]);
  assert.deepEqual(parseLedgerAmountRange(grouped.applied[0], parseManualAccountAmount), {
    minimum: 123400, maximum: 900125, minInvalid: false, maxInvalid: false, reversed: false,
  });
});

test('invalid and reversed bounds cannot apply, while blanks, zero and explicit clearing stay distinct', () => {
  const dialog = filterDialog('web', { min: '20', max: '25' });
  let view = dialog.render();
  for (const [value, message] of [['-0', /Enter a nonnegative amount/], ['19,99', /at least as much as the minimum/]]) {
    view.fields.get('At most').onChangeText(value);
    view = dialog.render();
    assert.equal(view.button.disabled, true);
    view.button.onPress();
    assert.match(view.html, message);
  }
  assert.deepEqual(dialog.applied, []);
  view.fields.get('At least').onChangeText(' ');
  view.fields.get('At most').onChangeText('0,00');
  view = dialog.render();
  assert.equal(view.button.disabled, false);
  view.fields.get('At most').onSubmitEditing();
  view.buttons.get('Clear amount').onPress();
  assert.deepEqual(dialog.applied, [{ min: '', max: '0' }, { min: '', max: '' }]);
});

test('custom Activity dates reject year zero and reversed ranges while accepting a leap day', () => {
  for (const range of [
    { start: '0000-01-01', end: '2024-02-29' }, { start: '2024-03-01', end: '2024-02-29' },
  ]) {
    const invalid = filterDialog('web', range, { date: true }).render();
    assert.equal(invalid.button.disabled, true);
    invalid.button.onPress();
    assert.deepEqual(invalid.applied, []);
    assert.match(invalid.html, /Choose a valid/);
  }
  const range = { start: '2024-02-29', end: '2024-02-29' };
  const leapDay = filterDialog('ios', range, { date: true }).render();
  assert.equal(leapDay.button.disabled, false);
  leapDay.button.onPress();
  assert.deepEqual(leapDay.applied, [['all', range]]);
});

test('the amount dialog restores, edits, and clears a saved currency', () => {
  const dialog = filterDialog('web', { min: '12.34', max: '12.34', currency: 'CAD' });
  const field = 'Currency code (optional)';
  let view = dialog.render();
  assert.equal(view.fields.get(field).value, 'CAD');
  view.fields.get(field).onChangeText('CA£');
  view = dialog.render();
  assert.equal(view.button.disabled, true);
  assert.match(view.html, /Enter a three-letter code/);
  view.fields.get(field).onChangeText('eur');
  view = dialog.render();
  view.button.onPress();
  view.fields.get(field).onChangeText('');
  dialog.render().button.onPress();
  view.buttons.get('Clear amount and currency').onPress();
  assert.deepEqual(dialog.applied, [
    { min: '12.34', max: '12.34', currency: 'EUR' },
    { min: '12.34', max: '12.34' },
    { min: '', max: '' },
  ]);
});
