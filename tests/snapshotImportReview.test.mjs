import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

import { reviewSnapshots, chooseSnapshotDate } from '../apps/mintea/lib/snapshotReview.ts';

const directory = new URL('../packages/core/src/domain/', import.meta.url);
const hooks = registerHooks({ resolve(specifier, context, next) {
  if (context.parentURL?.startsWith(directory.href) && specifier.startsWith('.') && !specifier.endsWith('.ts')) {
    return next(specifier + '.ts', context);
  }
  return next(specifier, context);
} });
const { readBalanceHistoryCsv, previewBalanceHistoryCsv, prepareBalanceHistoryChanges } = await import(new URL('balanceHistory.ts', directory));
hooks.deregister();

const csv = 'Date,Balance,Currency\n2026-10-11,22.48,CAD\n2026-10-12,0,CAD\n2026-10-13,-1.25,CAD\n2026-10-14,11.09,CAD';
const account = { is_asset: false, currency: 'CAD' };
const today = '2026-10-15';
const snapshots = [
  { date: '2026-10-11', balanceCents: -2248, currency: 'CAD' },
  { date: '2026-10-12', balanceCents: -109, currency: 'CAD' },
  { date: '2026-10-14', balanceCents: -2000, currency: 'CAD' },
];
const preview = { file: 'card.csv', changes: prepareBalanceHistoryChanges(readBalanceHistoryCsv(csv, account, today), snapshots) };

test('international balance CSVs keep exact debt signs and ask before interpreting ambiguous amounts', () => {
  const file = 'Date;Balance;Currency\n2026-10-09;12,350;CAD';
  const pending = previewBalanceHistoryCsv(file, account, today);
  assert.deepEqual(pending.choice, { line: 2, field: 'balance', raw: '12,350', point: '12350', comma: '12.35' });
  assert.equal(pending.snapshots, null);
  assert.throws(() => readBalanceHistoryCsv(file, account, today), /Choose a number format/);
  assert.equal(readBalanceHistoryCsv(file, account, today, 'decimal-point')[0].balanceCents, -1235000);
  assert.equal(readBalanceHistoryCsv(file, account, today, 'decimal-comma')[0].balanceCents, -1235);
  const leadingZero = 'Date,Balance,Currency\n2026-10-09,"0,250",CAD';
  assert.equal(readBalanceHistoryCsv(leadingZero, account, today)[0].balanceCents, -25);
  assert.throws(() => readBalanceHistoryCsv(leadingZero, account, today, 'decimal-point'), /CSV record 2/);
  const comma = 'Date\tBalance\tCurrency\n2026-10-09\t−1.240,80\tCAD';
  assert.equal(readBalanceHistoryCsv(comma, account, today)[0].balanceCents, 124080);
  assert.throws(() => readBalanceHistoryCsv(file.replace('12,350', '12,355'), account, today, 'decimal-comma'), /two decimal/);
});

test('history parsing and selection preserve signed debt, credit and zero, and leave other dates alone', () => {
  const initial = new Set();
  const base = reviewSnapshots(preview.changes, snapshots, initial);
  assert.equal(base.added, 1);
  assert.equal(base.recorded, 1);
  assert.equal(base.different.length, 2);
  assert.equal(base.replaced, 0);
  assert.deepEqual(base.changes, [{ date: '2026-10-13', currency: 'CAD', balanceCents: 125, expectedBalanceCents: null, expectedCurrency: null }]);
  const zero = chooseSnapshotDate(initial, '2026-10-12', true);
  assert.equal(initial.size, 0);
  const reviewed = reviewSnapshots(preview.changes, snapshots, zero);
  assert.deepEqual(reviewed.changes, [...base.changes, {
    date: '2026-10-12', currency: 'CAD', balanceCents: 0, expectedBalanceCents: -109, expectedCurrency: 'CAD',
  }]);
  assert.deepEqual(chooseSnapshotDate(zero, '2026-10-12', false), initial);
  assert.equal(reviewed.replaced, 1);
});

test('a newer balance, disappearance or competing insert blocks a review, a matching retry needs no write', () => {
  const all = new Set(preview.changes.map(({ date }) => date));
  for (const latest of [
    snapshots.slice(1),
    [...snapshots, { date: '2026-10-13', balanceCents: 400 }],
    [...snapshots.slice(0, 2), { date: '2026-10-14', balanceCents: 12 }],
  ]) {
    const review = reviewSnapshots(preview.changes, latest, all);
    assert.equal(review.stale, true);
    assert.deepEqual(review.changes, []);
    const refreshed = reviewSnapshots(prepareBalanceHistoryChanges(preview.changes, latest), latest, new Set());
    assert.equal(refreshed.stale, false);
    assert.equal(refreshed.replaced, 0);
  }
  const replay = reviewSnapshots(preview.changes, preview.changes, all);
  assert.equal(replay.recorded, 4);
  assert.equal(replay.stale, false);
  assert.deepEqual(replay.changes, []);
});

test('a CSV with duplicate dates, mixed currency, extra precision or today cannot reach the review', () => {
  for (const row of ['2026-10-11,1,CAD', '2026-10-10,1,USD', '2026-10-10,1.012,CAD', '2026-10-15,1,CAD']) {
    assert.throws(() => readBalanceHistoryCsv(csv + '\n' + row, account, today), /CSV record 6/);
  }
});

function reviewView() {
  const fileName = 'BalanceImportReview.tsx';
  const source = readFileSync(new URL('../apps/mintea/components/accounts/' + fileName, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    fileName, compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  });
  const require = createRequire(import.meta.url);
  const exports = {};
  const state = [];
  const actions = new Map();
  const writes = [];
  const focused = [];
  const pass = ({ children }) => children;
  let index;
  const modules = {
    react: {
      useMemo: (derive) => derive(),
      useState(initial) {
        const slot = index++;
        if (!(slot in state)) state[slot] = typeof initial === 'function' ? initial() : initial;
        return [state[slot], (value) => { state[slot] = typeof value === 'function' ? value(state[slot]) : value; }];
      },
    },
    'react-native': {
      Text: pass, View: pass, Pressable: ({ children, onPress }) => {
        actions.set(children.props.children, onPress); return children;
      },
    },
    '@mintea/core': { formatFullDate: (date) => date },
    '../../lib/useInlineFocus': { inlineEscape: () => ({}), useInlineFocus: () => ({
      request: (key) => focused.push(key), target: () => () => {},
    }) },
    '../../lib/snapshotReview': { reviewSnapshots, chooseSnapshotDate },
    './BalanceSnapshotValue': { BalanceSnapshotValue: ({ row, isAsset }) =>
      (row.currency ?? 'Currency unverified') + ' ' + row.balanceCents * (isAsset ? 1 : -1) },
    '../Switch': { Switch: (props) => { actions.set(props.accessibilityLabel, props.onValueChange); return null; } },
    '../ui': {
      Button: ({ label, onPress, disabled }) => { if (!disabled) actions.set(label, onPress); return label; },
      Card: pass, Money: ({ cents }) => 'CAD ' + cents, ErrorNotice: ({ message }) => message,
    },
  };
  new Function('require', 'exports', outputText)((name) => modules[name] ?? require(name), exports);
  return {
    actions, writes, focused,
    render(extra = {}) {
      index = 0;
      actions.clear();
      return renderToStaticMarkup(createElement(exports.BalanceImportReview, {
        account, snapshots, preview, canEdit: true, busy: false, saving: false, save: (changes) => writes.push(changes),
        cancel: () => {}, reload: () => {}, ...extra,
      }));
    },
  };
}

test('reviewing differences, undoing one replacement and confirming imports only the selected snapshot dates', () => {
  const view = reviewView();
  assert.match(view.render(), /1 new · 2 different · 1 already recorded/);
  view.actions.get('Show differences (2)')();
  assert.doesNotMatch(view.render(), /2026-10-13|2026-10-11/);
  view.actions.get('Replace all different balances')(true);
  assert.match(view.render(), /2 to replace/);
  view.actions.get('Use CSV balance for 2026-10-12')(false);
  assert.match(view.render(), /1 to replace/);
  view.actions.get('Review changes')();
  const final = view.render();
  assert.match(final, /Confirm balance changes.*CAD 2000.*CAD 1109.*CAD -125/);
  assert.doesNotMatch(final, /2026-10-12|2026-10-11/);
  view.actions.get('Back to preview')();
  assert.match(view.render(), /2026-10-12.*Keep saved balance/);
  view.actions.get('Review changes')();
  view.render();
  assert.deepEqual(view.writes, []);
  view.actions.get('Import 2 snapshots')();
  assert.deepEqual(view.writes[0], preview.changes.slice(0, 2));
  assert.match(view.render({ error: { code: '40001' } }), /Refresh and review again/);
  assert.equal(view.actions.has('Import 2 snapshots'), false);
});

test('equal cents with an unverified or foreign denomination need explicit per-date currency confirmation', () => {
  const view = reviewView();
  const incoming = readBalanceHistoryCsv(csv, account, today).slice(0, 2);
  const previous = [{ ...incoming[0], currency: null }, { ...incoming[1], currency: 'USD' }];
  const changes = prepareBalanceHistoryChanges(incoming, previous);
  const props = { snapshots: previous, preview: { file: 'legacy.csv', changes } };
  const initial = view.render(props);
  assert.match(initial, /0 new · 2 different · 0 already recorded/);
  assert.match(initial, /Currency unverified 1109/);
  assert.match(initial, /USD -125/);
  assert.equal(view.actions.has('Replace all different balances'), false);
  assert.equal(view.actions.has('Review changes'), false);
  view.actions.get('Use CSV balance and confirm CAD for 2026-10-14')(true);
  view.render(props);
  view.actions.get('Review changes')();
  const confirmation = view.render(props);
  assert.match(confirmation, /Replace balance and confirm CAD/);
  assert.doesNotMatch(confirmation, /2026-10-13/);
  view.actions.get('Import 1 snapshot')();
  assert.deepEqual(view.writes, [[{ ...incoming[0], expectedBalanceCents: -1109, expectedCurrency: null }]]);

  const selected = new Set(incoming.map((row) => row.date));
  const stale = reviewSnapshots(changes, [{ ...previous[0], currency: 'EUR' }, previous[1]], selected);
  assert.equal(stale.stale, true);
  assert.deepEqual(stale.changes, []);
  const retry = reviewSnapshots(changes, incoming, selected);
  assert.equal(retry.recorded, 2);
  assert.deepEqual(retry.changes, []);
});

test('out-of-range history stays visible without offering a rounded replacement', () => {
  const incoming = readBalanceHistoryCsv(csv, account, today);
  const latest = [{ ...incoming[0], balanceCents: Number.MAX_SAFE_INTEGER + 1, exactBalanceCents: '9007199254740993' }];
  const changes = prepareBalanceHistoryChanges(incoming, latest);
  const model = reviewSnapshots(changes, latest, new Set([incoming[0].date]));
  assert.equal(model.unsupported, 1);
  assert.equal(model.changes.length, 3);
  assert.equal(model.changes.some(({ date }) => date === latest[0].date), false);
});

test('paging the file review focuses the first newly revealed date', () => {
  const view = reviewView();
  const changes = Array.from({ length: 15 }, (_, index) => ({
    date: '2026-09-' + String(30 - index), balanceCents: index, currency: 'CAD', expectedBalanceCents: null, expectedCurrency: null,
  }));
  const props = { preview: { file: 'past.csv', changes } };
  assert.doesNotMatch(view.render(props), /2026-09-18/);
  view.actions.get('Show more CSV rows')();
  assert.match(view.render(props), /2026-09-18/);
  assert.deepEqual(view.focused, ['2026-09-18']);
});
