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
  if (context.parentURL?.startsWith(directory.href) && specifier.startsWith('.') && !specifier.endsWith('.mjs') && !specifier.endsWith('.ts')) {
    return next(specifier + '.ts', context);
  }
  return next(specifier, context);
} });
const { balanceHistoryCsv, readBalanceHistoryCsv, previewBalanceHistoryCsv, prepareBalanceHistoryChanges } = await import(new URL('balanceHistory.ts', directory));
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

test('balance history CSV round-trips asset and debt signs, zeros and recorded dates', () => {
  const recorded = [
    { date: '2024-02-29', balanceCents: -123456, currency: 'CAD' },
    { date: '2024-02-26', balanceCents: 0, currency: 'CAD' },
    { date: '2024-02-24', balanceCents: 201, currency: 'CAD' },
  ];
  for (const isAsset of [true, false]) {
    const output = balanceHistoryCsv(recorded, isAsset);
    assert.equal(output, '\uFEFFDate,Balance,Currency\r\n' +
      (isAsset ? '2024-02-29,-1234.56,CAD' : '2024-02-29,1234.56,CAD') +
      '\r\n2024-02-26,0.00,CAD\r\n' + (isAsset ? '2024-02-24,2.01,CAD' : '2024-02-24,-2.01,CAD') + '\r\n');
    assert.deepEqual(readBalanceHistoryCsv(output, { currency: 'CAD', is_asset: isAsset }, today), recorded);
  }
});

test('balance history CSV uses exact stored cents and keeps distinct or unverified currencies', () => {
  assert.equal(balanceHistoryCsv([
    { date: today, balanceCents: Number('-9007199254740993'), exactBalanceCents: '-9007199254740993', currency: 'USD' },
    { date: '2026-10-14', balanceCents: 10, currency: 'CAD' },
    { date: '2026-10-13', balanceCents: 11, currency: null },
  ], true), '\uFEFFDate,Balance,Currency\r\n2026-10-15,-90071992547409.93,USD\r\n2026-10-14,0.10,CAD\r\n2026-10-13,0.11,\r\n');
  for (const bad of [
    { currency: '=SUM(1,2)' }, { date: '+1+2' }, { date: '2026-02-30' }, { exactBalanceCents: '2e2' },
    { balanceCents: Number.MAX_SAFE_INTEGER + 1 },
  ]) assert.throws(() => balanceHistoryCsv([{ ...snapshots[0], ...bad }], true), /Could not verify a recorded balance/);
});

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
  const actions = new Map();
  const writes = [];
  const focused = [];
  const pass = ({ children }) => children;
  const modules = {
    react: { useMemo: (derive) => derive() },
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
  let controls = exports.initialBalanceReviewControls();
  return {
    actions, writes, focused, initialBalanceReviewControls: exports.initialBalanceReviewControls,
    render(extra = {}) {
      actions.clear();
      return renderToStaticMarkup(createElement(exports.BalanceImportReview, {
        account, snapshots, preview, canEdit: true, busy: false, saving: false, save: (changes) => writes.push(changes),
        controls, updateControls: (update) => { controls = update(controls); },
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

function historyView(saved, { startAdd = false, platform = 'android', pickFile = async () => ({ text: csv, name: 'history.csv' }) } = {}) {
  const view = reviewView();
  const file = new URL('../apps/mintea/app/account/history.tsx', import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file.pathname, compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  });
  const owner = { ...account, id: 'card', name: 'Card', household_id: 'home', owner_user_id: 'reader', is_manual: true };
  const accounts = { isSuccess: true, isFetchedAfterMount: true, data: [owner] };
  const history = { isSuccess: true, isFetchedAfterMount: true, data: saved, refetch: async () => history };
  const profile = { isSuccess: true, isFetchedAfterMount: true, data: { id: 'reader', household_id: 'home', timezone: 'UTC' } };
  const writes = [];
  const hooks = [];
  const layoutCleanups = [];
  let slot;
  let key;
  let motionAllowed = true;
  const require = createRequire(import.meta.url);
  const exports = {};
  const modules = {
    react: {
      useState(initial) {
        const index = slot++;
        if (!(index in hooks)) hooks[index] = typeof initial === 'function' ? initial() : initial;
        return [hooks[index], (next) => { hooks[index] = typeof next === 'function' ? next(hooks[index]) : next; }];
      },
      useRef: (value) => hooks[slot++] ??= { current: value },
      useEffect: () => {},
      useLayoutEffect(effect) {
        const cleanup = effect();
        if (cleanup) layoutCleanups.push(cleanup);
      },
    },
    'react-native': { Platform: { OS: platform }, ScrollView: 'ScrollView', Text: 'Text', View: 'View' },
    'expo-router': { useIsFocused: () => true, useLocalSearchParams: () => ({ id: owner.id, add: startAdd ? '1' : undefined }) },
    '@tanstack/react-query': {
      useQuery: ({ result }) => result, useQueryClient: () => ({}),
      useMutation: () => ({ mutate: (changes) => writes.push(changes), reset: () => {} }),
    },
    '@mintea/core': {
      accountsQuery: () => ({ result: accounts }), accountBalanceHistoryQuery: () => ({ result: history }),
      profileQuery: () => ({ result: profile }), isManualAccountCurrency: () => true,
      isHistoricalBalanceDate: () => true, formatFullDate: (date) => date, parseManualAccountAmount: () => null, addBillDays: () => '2026-10-14',
      previewBalanceHistoryCsv, prepareBalanceHistoryChanges,
    },
    '../../components/accounts/BalanceImportReview': {
      BalanceImportReview: 'BalanceImportReview', initialBalanceReviewControls: view.initialBalanceReviewControls,
    },
    '../../components/accounts/BalanceHistoryExport': { BalanceHistoryExport: 'BalanceHistoryExport' },
    '../../lib/useReportingDate': { useReportingDate: () => today },
    '../../lib/auth': { useAuth: () => ({ client: {}, session: { user: { id: 'reader' } } }) },
    '../../lib/accountDisambiguation': { accountChoiceLabel: ({ name }) => name },
    '../../lib/useAccountDisambiguation': { useConfirmedAccountQualifiers: () => new Map() },
    '../../lib/breakpoints': { useBreakpoint: () => ({ isLarge: false }) },
    '../../lib/pickCsvFile': { canPickCsvFiles: true, pickCsvFile: pickFile },
    '../../components/useDraftExit': { useDraftExit: ({ dismiss }) => ({ close: dismiss }) },
    '../../lib/useInlineFocus': { useInlineFocus: () => ({ captureOrigin() {}, cancel() {}, request() {}, target() {} }) },
    '../../lib/manualAccountEntry': { normalizeOpeningBalance: (value) => value },
    '../../lib/useDismiss': { useDismiss: () => () => {} },
    '../../lib/useMotionAllowed': { useMotionAllowed: () => motionAllowed },
  };
  const hosts = new Proxy({}, { get: (_, name) => name });
  new Function('require', 'exports', outputText)((name) =>
    modules[name] ?? (name === 'react/jsx-runtime' ? require(name) : hosts), exports);
  function find(node, type, label) {
    if (Array.isArray(node)) {
      for (const child of node) {
        const found = find(child, type, label);
        if (found) return found;
      }
    } else if (node?.type === type &&
      (typeof label === 'function' ? label(node.props) : label === undefined || node.props.label === label)) {
      return node.props;
    } else if (node?.props) {
      return find(node.props.children, type, label);
    }
  }
  function render() {
    slot = 0;
    const screen = exports.default().props.children.type().props.children;
    if (screen.key !== key || typeof screen.type !== 'function') hooks.length = 0;
    key = screen.key;
    const tree = typeof screen.type === 'function' ? screen.type(screen.props) : screen;
    const review = find(tree, 'BalanceImportReview');
    return {
      button: (label) => find(tree, 'Button', label),
      error: find(tree, 'ErrorNotice')?.message,
      review: review ? view.render(review) : null,
      exportProps: find(tree, 'BalanceHistoryExport'),
      scroll: find(tree, 'ScrollView'),
      editorPanel: find(tree, 'View', (props) => Boolean(props.onLayout)),
    };
  }
  return { accounts, history, writes, render, actions: view.actions, setMotionAllowed(value) { motionAllowed = value; },
    suspend() { for (const cleanup of layoutCleanups.splice(0)) cleanup(); } };
}

test('a balance-history file arriving under an Android access cover still requires snapshot review', async () => {
  const picked = Promise.withResolvers();
  const flow = historyView(snapshots, { pickFile: () => picked.promise });
  flow.render().button('Choose balance-history CSV').onPress();
  flow.suspend();
  picked.resolve({ text: csv, name: 'history.csv' });
  await new Promise(setImmediate);
  const resumed = flow.render();
  assert.equal(resumed.error, undefined);
  assert.match(resumed.review, /Review snapshots.*1 to add · 0 to replace/);
  assert.deepEqual(flow.writes, []);
});

test('the balance history screen passes the complete verified account timeline to export', () => {
  const dated = Array.from({ length: 24 }, (_, i) => ({
    date: '2026-09-' + String(24 - i).padStart(2, '0'), balanceCents: -i, currency: 'CAD',
  }));
  const flow = historyView(dated);
  const initial = flow.render();
  assert.ok(initial.button('Show older snapshots'));
  assert.equal(initial.exportProps.verified, true);
  assert.equal(initial.exportProps.account.id, 'card');
  assert.equal(initial.exportProps.viewerId, 'reader');
  assert.deepEqual(initial.exportProps.snapshots, dated);
  flow.history.isFetching = true;
  assert.equal(flow.render().exportProps.verified, false);
  flow.history.isFetching = false;
  flow.history.isError = true;
  assert.equal(flow.render().exportProps, undefined);
});

test('opening a history editor on a phone reveals its offset within the whole scroll view', () => {
  const flow = historyView(snapshots, { startAdd: true, platform: 'web' });
  const { scroll, editorPanel } = flow.render();
  const content = {};
  const scrolls = [];
  let measured;
  scroll.ref.current = { scrollTo: (options) => scrolls.push(options), getInnerViewNode: () => content };
  editorPanel.ref.current = { measureLayout: (relativeTo, callback) => {
    assert.equal(relativeTo, content);
    measured = callback;
  } };
  editorPanel.onLayout({ nativeEvent: { layout: { y: 125 } } });
  flow.setMotionAllowed(false);
  flow.render();
  measured(0, 354);
  assert.deepEqual(scrolls, [{ y: 354, animated: false }]);
});

test('a temporary account or history refresh failure hides the review and restores the confirmed dates on recovery', async () => {
  const saved = snapshots.map((row) => ({ ...row, currency: 'USD' }));
  const flow = historyView(saved);
  await flow.render().button('Choose balance-history CSV').onPress();
  flow.render();
  const chooseOriginalDate = flow.actions.get('Use CSV balance and confirm CAD for 2026-10-14');
  chooseOriginalDate(true);
  flow.render();
  flow.actions.get('Review changes')();
  assert.match(flow.render().review, /Confirm balance changes.*Replace balance and confirm CAD/);

  for (const [query, unavailable] of [
    [flow.history, { isPaused: true }],
    [flow.history, { isError: true, isSuccess: false }],
    [flow.accounts, { isError: true, isSuccess: false }],
  ]) {
    Object.assign(query, unavailable);
    const hidden = flow.render();
    assert.ok(hidden.error);
    assert.equal(hidden.review, null);
    assert.deepEqual(flow.writes, []);
    Object.assign(query, { isPaused: false, isError: false, isSuccess: true });
    flow.history.isFetching = true;
    assert.match(flow.render().review, /Confirm balance changes/);
    assert.equal(flow.actions.has('Import 2 snapshots'), false);
    flow.history.isFetching = false;
    assert.match(flow.render().review, /Confirm balance changes.*Replace balance and confirm CAD/);
  }

  flow.actions.get('Import 2 snapshots')();
  assert.deepEqual(flow.writes[0], prepareBalanceHistoryChanges(readBalanceHistoryCsv(csv, account, today), saved).slice(0, 2));

  flow.history.data = [{ ...saved[0] }, saved[1], { ...saved[2], currency: 'EUR' }];
  assert.match(flow.render().review, /Refresh and review again/);
  assert.equal(flow.actions.has('Import 2 snapshots'), false);
  await flow.actions.get('Refresh and review again')();
  chooseOriginalDate(true);
  assert.match(flow.render().review, /Review snapshots.*1 to add · 0 to replace/);
  assert.doesNotMatch(flow.render().review, /Replace balance and confirm CAD/);

  flow.accounts.data = [];
  assert.equal(flow.render().review, null);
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
