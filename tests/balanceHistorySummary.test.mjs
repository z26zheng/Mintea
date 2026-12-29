import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { recordedBalanceChartSeries } from '../packages/core/src/domain/balanceChanges.ts';
import { formatFullDate } from '../packages/core/src/domain/dates.ts';

const fileName = 'BalanceHistorySummary.tsx';
const source = readFileSync(new URL('../apps/mintea/components/accounts/' + fileName, import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  fileName, compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
});
const require = createRequire(import.meta.url);
const pass = ({ children }) => children;
const modules = {
  'react-native': { Text: pass, View: pass },
  '@mintea/core': { formatFullDate, recordedBalanceChartSeries },
  '../ui': { IconBadge: () => null, Money: ({ cents, currency }) => ' ' + currency + ' ' + cents },
  '../FinancialChart': {
    FinancialChart: ({ series, headlineLabel, headlineCents, currency }) =>
      'Chart ' + series.length + ' ' + headlineLabel + ' ' + currency + ' ' + headlineCents,
  },
};
const exports = {};
new Function('require', 'exports', outputText)((name) => modules[name] ?? require(name), exports);
const latest = { date: '2026-12-21', balanceCents: 247659, currency: 'USD' };
const earlier = { date: '2026-12-12', balanceCents: 255832, currency: 'USD' };
const render = (snapshots, overrides) => renderToStaticMarkup(createElement(exports.BalanceHistorySummary, {
  account: { is_asset: true, is_manual: true, current_balance_cents: 247659, currency: 'USD', ...overrides },
  snapshots,
}));

test('one verified date shows a single current amount and explains when the trend will appear', () => {
  const text = render([latest]);
  assert.match(text, /Current · December 21, 2026/);
  assert.equal(text.match(/USD 247659/g)?.length, 1);
  assert.match(text, /second balance date/);
  assert.doesNotMatch(text, /Chart/);
});

test('the interactive chart supplies the current amount when its latest point agrees', () => {
  const text = render([latest, earlier]);
  assert.match(text, /Chart 2 Current · December 21, 2026 USD 247659/);
  assert.equal(text.match(/USD 247659/g)?.length, 1);
  assert.doesNotMatch(text, /second balance date/);
  assert.match(render([earlier]), /Current balance USD 247659Recorded December 12, 2026 USD 255832/);
});

test('an older matching value never verifies a newer bank reading in another currency', () => {
  for (const currency of ['CAD', null]) {
    const text = render([{ ...latest, currency }, earlier], { is_manual: false, current_balance_cents: 255832 });
    assert.match(text, /latest saved balance could not be verified/);
    assert.match(text, /Recorded December 12, 2026 USD 255832/);
    assert.doesNotMatch(text, /Current ·|247659/);
    assert.equal(text.match(/USD 255832/g)?.length, 1);
  }
});

test('a matching bank observation is dated when Mintea recorded it', () => {
  const text = render([latest], { is_manual: false });
  assert.match(text, /Recorded December 21, 2026.*USD 247659/);
  assert.match(text, /Dates show when Mintea recorded the amounts/);
  assert.doesNotMatch(text, /Current ·/);
});

test('debt, zero, missing and out-of-range cases preserve the correct amount and evidence', () => {
  const debt = render([{ ...latest, balanceCents: -700 }, earlier], { is_asset: false, current_balance_cents: -700 });
  assert.match(debt, /Amount owed.*Chart 2 Current .*USD 700/);
  assert.match(render([], { current_balance_cents: 0 }), /Current balance USD 0No balances have been recorded/);
  assert.match(render([latest, { ...earlier, balanceCents: 2 ** 53 }]), /USD 247659.*too large to chart/);
  assert.doesNotMatch(render([latest, { ...earlier, balanceCents: 2 ** 53 }]), /Chart 2/);
});
