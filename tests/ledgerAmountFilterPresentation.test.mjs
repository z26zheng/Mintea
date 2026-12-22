import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

import { formatLedgerBound, parseLedgerAmountRange } from '../apps/mintea/components/transactionPresentation.ts';
import { decimalKeyboardAmount } from '../apps/mintea/lib/formKeyboard.ts';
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
const { isValidActivityDate } = await import(activityDates);
hooks.deregister();

function renderFilter(platform, range, { date = false } = {}) {
  const exports = {};
  const applied = [];
  const buttons = new Map();
  const passthrough = ({ children }) => children;
  const errorField = ({ error }) => error ? createElement('p', {}, error) : null;
  const modules = {
    'react-native': { Platform: { OS: platform }, Pressable: passthrough, Text: passthrough, View: passthrough },
    '@mintea/core': { isValidActivityDate, parseManualAccountAmount },
    '../lib/choiceKeyboard': {},
    '../lib/formKeyboard': { decimalKeyboardAmount: (input, target) => decimalKeyboardAmount(input, target, 'fr-FR') },
    './BillDateInput': { BillDateInput: errorField },
    './LedgerActionDialog': { LedgerActionDialog: passthrough },
    './transactionPresentation': { formatLedgerBound, parseLedgerAmountRange },
    './ui': {
      Button: (props) => { buttons.set(props.label, props); return null; },
      Field: errorField,
    },
  };
  new Function('require', 'exports', outputText)((name) => Object.hasOwn(modules, name) ? modules[name] : require(name), exports);
  const html = renderToStaticMarkup(createElement(date ? exports.LedgerDateFilter : exports.LedgerAmountFilter, {
    range, period: 'all', close: () => {}, apply: (...values) => applied.push(date ? values : values[0]),
  }));
  return { button: buttons.get(date ? 'Apply dates' : 'Apply amount'), applied, html };
}

test('the native filter refuses ambiguous text and submits exact canonical bounds', () => {
  const ambiguous = renderFilter('ios', { min: '1,234', max: '' });
  assert.equal(ambiguous.button.disabled, true);
  ambiguous.button.onPress();
  assert.deepEqual(ambiguous.applied, []);
  assert.match(ambiguous.html, /Enter a nonnegative amount/);

  const precise = renderFilter('ios', { min: '12,50', max: '90071992547409,91' });
  assert.equal(precise.button.disabled, false);
  precise.button.onPress();
  assert.deepEqual(precise.applied, [{ min: '12.50', max: '90071992547409.91' }]);
});

test('web filters keep the existing grouped input and decimal rules', () => {
  const grouped = renderFilter('web', { min: ' 1,234 ', max: '' });
  assert.equal(grouped.button.disabled, false);
  grouped.button.onPress();
  assert.deepEqual(grouped.applied, [{ min: '1,234', max: '' }]);
  assert.equal(renderFilter('web', { min: '12,50', max: '' }).button.disabled, true);
});

test('custom Activity dates reject year zero and reversed ranges while accepting a leap day', () => {
  for (const range of [
    { start: '0000-01-01', end: '2024-02-29' }, { start: '2024-03-01', end: '2024-02-29' },
  ]) {
    const invalid = renderFilter('web', range, { date: true });
    assert.equal(invalid.button.disabled, true);
    invalid.button.onPress();
    assert.deepEqual(invalid.applied, []);
    assert.match(invalid.html, /Choose a valid/);
  }
  const range = { start: '2024-02-29', end: '2024-02-29' };
  const leapDay = renderFilter('ios', range, { date: true });
  assert.equal(leapDay.button.disabled, false);
  leapDay.button.onPress();
  assert.deepEqual(leapDay.applied, [['all', range]]);
});
