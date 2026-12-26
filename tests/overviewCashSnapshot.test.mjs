import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createElement } from 'react';
import * as jsx from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { cashFlowBars } from '../apps/mintea/lib/overview.ts';
import * as savings from '../apps/mintea/components/reports/savingsRatePresentation.ts';
import { formatShortDate } from '../packages/core/src/domain/dates.ts';
import { formatMoney } from '../packages/core/src/domain/money.ts';

const compile = (path) => ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
}).outputText;
const outputText = compile('../apps/mintea/components/overview/MonthlyCards.tsx');
const spending = {};
new Function('require', 'exports', compile('../apps/mintea/components/reports/spendingDisplay.ts'))(() => ({ formatMoney }), spending);

function render(report, props = {}) {
  const buttons = [];
  const exports = {};
  const modules = {
    'react/jsx-runtime': jsx,
    'react-native': {
      Pressable: (button) => {
        buttons.push(button);
        return createElement('button', null, button.children);
      },
      View: ({ children, className, style, 'aria-hidden': hidden }) => (
        createElement('div', { className, style, 'aria-hidden': hidden }, children)
      ),
      Text: ({ children, accessibilityRole }) => createElement(accessibilityRole === 'header' ? 'h2' : 'span', null, children),
    },
    '@expo/vector-icons/Ionicons': { __esModule: true, default: () => null },
    'react-native-svg': {},
    '@mintea/core': { formatMoney, formatShortDate },
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../../lib/overview': { cashFlowBars },
    '../reports/spendingDisplay': spending,
    '../reports/savingsRatePresentation': savings,
    '../reports/SavingsRateDetails': { SavingsRateDetails: () => 'Show savings rate calculation' },
    '../ui': {
      Card: ({ children }) => createElement('section', null, children),
      Money: ({ cents, currency }) => Number.isSafeInteger(cents) ? formatMoney(cents, { currency }) : 'Out of range',
    },
  };
  new Function('require', 'exports', outputText)((id) => modules[id], exports);
  const markup = renderToStaticMarkup(createElement(exports.CashSnapshot, {
    month: 'December', currency: 'CAD', variant: 'overview',
    range: { start: '2026-12-01', end: '2026-12-22' },
    report: { countedTransactions: 2, incomeCents: 80_000, spendingCents: 20_000, netCents: 60_000, savingsRate: 0.75, ...report },
    ...props,
  }));
  return { markup, buttons };
}

test('the header action opens the same report without grouping cash figures into the button', () => {
  const events = [];
  const { markup, buttons } = render({}, { onPress: (event) => events.push(event) });
  assert.match(markup, /<h2>December cash flow<\/h2><button><span>View report<\/span><\/button>/);
  assert.match(markup, /\+CA\$600\.00.*Posted net cash flow through Dec 22.*Net income.*CA\$800\.00.*Net spending.*CA\$200\.00.*Savings rate.*75%/);
  assert.equal(buttons.length, 1);
  const [button] = buttons;
  assert.equal(button.accessibilityRole, 'button');
  assert.equal(button.accessibilityHint, 'Opens this month in Reports');
  for (const size of ['min-h-[44px]', 'min-w-[44px]', 'android:min-h-[48px]', 'android:min-w-[48px]']) {
    assert.ok(button.className.split(' ').includes(size));
  }
  const event = { currentTarget: { focus() {} } };
  button.onPress(event);
  assert.deepEqual(events, [event]);
  assert.equal(render({}).buttons.length, 0);
});

test('shows two equally scaled bars from one decorative baseline without progress tracks', () => {
  const { markup } = render({});
  assert.equal((markup.match(/w-px/g) ?? []).length, 1);
  assert.deepEqual([...markup.matchAll(/style="width:([\d.]+)%"/g)].map((match) => match[1]), ['100', '25']);
  assert.equal((markup.match(/aria-hidden="true"/g) ?? []).length, 3);
  assert.doesNotMatch(markup, /bg-ink-100/);

  const noBars = render({ incomeCents: 0, spendingCents: 0, netCents: 0, savingsRate: null }).markup;
  assert.match(noBars, /Net income.*CA\$0\.00.*Net spending.*CA\$0\.00/);
  assert.doesNotMatch(noBars, /w-px|style="width:|progressbar/);

  const unsupported = render({ incomeCents: Number.MAX_SAFE_INTEGER + 1, netCents: Number.MAX_SAFE_INTEGER + 1 }).markup;
  assert.match(unsupported, /Out of range.*Net income.*Out of range/);
  assert.doesNotMatch(unsupported, /w-px|style="width:/);
});

test('the wide Overview cash-flow card keeps report navigation and exact evidence in a compact layout', () => {
  const options = { onPress: () => {}, incomeReview: 'Review income evidence', wideLayout: true };
  const { markup } = render({}, options);
  assert.match(markup, /gap-3 sm:px-6 sm:pb-5 sm:pt-3/);
  assert.match(markup, /December cash flow.*View report.*\+CA\$600\.00.*Dec 22.*CA\$800\.00.*CA\$200\.00.*Savings rate.*75%.*Review income evidence/);
  assert.deepEqual([...markup.matchAll(/style="width:([\d.]+)%"/g)].map((match) => match[1]), ['100', '25']);
  assert.doesNotMatch(render({}, { ...options, variant: 'preview' }).markup, /gap-3 sm:px-6 sm:pb-5 sm:pt-3/);
});

test('the Overview compacts one-sided cash flow without dropping signed amounts, posted counts or report context', () => {
  for (const [totals, expected] of [
    [{ incomeCents: 0, spendingCents: 1125, netCents: -1125 }, /-CA\$11\.25.*Dec 22.*Net income.*CA\$0\.00.*Net spending.*CA\$11\.25.*Posted entries/],
    [{ incomeCents: 1234, spendingCents: 0, netCents: 1234, savingsRate: 1 }, /\+CA\$12\.34.*Dec 22.*Net income.*CA\$12\.34.*Net spending.*CA\$0\.00.*Posted entries/],
    [{ incomeCents: 0, spendingCents: -1234, netCents: 1234 }, /\+CA\$12\.34.*Net expense credits.*\+CA\$12\.34.*Posted entries/],
  ]) {
    const report = { countedTransactions: 1, savingsRate: null, ...totals };
    const { markup } = render(report);
    assert.match(markup, expected);
    assert.match(markup, /basis-\[6.5rem\]/);
    assert.doesNotMatch(markup, /w-px|style="width:|Savings rate/);
    assert.match(markup, /Posted entries<\/span><span>1<\/span>/);
    assert.match(render(report, { variant: 'preview' }).markup, /style="width:100%"/);
  }
  const unverified = render({ incomeCents: Number.MAX_SAFE_INTEGER + 1, spendingCents: 0, netCents: null, savingsRate: null }).markup;
  assert.match(unverified, /Out of range.*Net income.*Out of range.*Net spending.*CA\$0\.00/);
  assert.doesNotMatch(unverified, /basis-\[6.5rem\]|style="width:/);
});

test('retains exact signs, currency and savings rules for credits and net outflows', () => {
  const credits = render({ incomeCents: -12_500, spendingCents: -22_500, netCents: 10_000, savingsRate: null }).markup;
  assert.match(credits, /\+CA\$100\.00.*Net income reversals.*-CA\$125\.00.*Net expense credits.*\+CA\$225\.00.*Posted entries/);
  assert.doesNotMatch(credits, /Savings rate/);

  const outflow = { incomeCents: 400, spendingCents: 1_500, netCents: -1_100, savingsRate: -2.75 };
  assert.match(render(outflow).markup, /-CA\$11\.00.*Posted entries.*Show savings rate calculation/);
  assert.doesNotMatch(render(outflow, { savingsInReview: true }).markup, /Show savings rate calculation/);
  assert.doesNotMatch(render({ countedTransactions: 0 }).markup, /Savings rate|style="width:/);
});
