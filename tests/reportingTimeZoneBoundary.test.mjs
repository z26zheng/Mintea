import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Component } from 'react';
import test from 'node:test';
import ts from 'typescript';

import { formatFullDate, formatShortDate, ReportingTimeZoneError, reportingTimestampFormatter, tryToIsoDateInTimeZone } from '../packages/core/src/domain/dates.ts';
import { addBillDays } from '../packages/core/src/domain/recurring.ts';
import { parseManualAccountAmount } from '../packages/core/src/domain/manualAccounts.ts';
import * as statementReconciliation from '../packages/core/src/domain/statementReconciliation.ts';
import * as accountDisambiguation from '../apps/mintea/lib/accountDisambiguation.ts';

function load(file, modules, globals = {}) {
  const source = readFileSync(new URL(`../apps/mintea/${file}`, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    fileName: file, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  const exports = {};
  new Function('require', 'exports', ...Object.keys(globals), outputText)((id) => modules[id], exports, ...Object.values(globals));
  return exports;
}

test('a foreground clock callback can report an unavailable zone without throwing outside render', () => {
  let state;
  let runEffect;
  let foreground;
  let available = true;
  const { useReportingDate } = load('lib/useReportingDate.ts', {
    react: {
      useState(initial) { state ??= initial(); return [state, (update) => { state = update(state); }]; },
      useEffect(effect) { runEffect = effect; },
    },
    'react-native': { Platform: { OS: 'ios' }, AppState: { addEventListener: (_name, action) => {
      foreground = action; return { remove() {} };
    } } },
    '@mintea/core': { ReportingTimeZoneError, tryToIsoDateInTimeZone: () => available ? '2026-12-21' : null },
  });
  assert.equal(useReportingDate('Pacific/Kiritimati'), '2026-12-21');
  const cleanup = runEffect();
  try {
    available = false;
    assert.doesNotThrow(() => foreground('active'));
    assert.throws(() => useReportingDate('Pacific/Kiritimati'), ReportingTimeZoneError);
  } finally {
    cleanup();
  }
});

test('the open reporting clock follows midnight, catches up after days away and switches zones immediately', () => {
  let instant = '2027-01-01T04:59:59Z';
  let state;
  let effect;
  let timer;
  let timerDelay;
  const windowListeners = new Map();
  const document = { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} };
  const { useReportingDate, reportingProfileRefresh } = load('lib/useReportingDate.ts', {
    react: {
      useState(initial) { state ??= initial(); return [state, (update) => { state = update(state); }]; },
      useEffect(run) { effect = run; },
    },
    'react-native': { Platform: { OS: 'web' } },
    '@mintea/core': { ReportingTimeZoneError, tryToIsoDateInTimeZone },
  }, {
    Date: class extends Date { constructor() { super(instant); } },
    document,
    window: {
      addEventListener: (name, cb) => windowListeners.set(name, cb),
      removeEventListener: (name) => windowListeners.delete(name),
    },
    setTimeout: (run, delay) => { timer = run; timerDelay = delay; return 1; },
    clearTimeout: () => { timer = undefined; },
  });
  const eastern = 'America/New_York';
  assert.equal(useReportingDate(eastern), '2026-12-31');
  const cleanup = effect();
  assert.equal(timerDelay, 1000);
  instant = '2027-01-01T05:00:00Z';
  timer();
  assert.equal(useReportingDate(eastern), '2027-01-01');
  instant = '2027-01-04T02:15:00Z';
  windowListeners.get('focus')();
  assert.equal(useReportingDate(eastern), '2027-01-03');
  assert.equal(useReportingDate('Asia/Tokyo'), '2027-01-04');
  cleanup();
  assert.equal(timer, undefined);
  assert.equal(windowListeners.size, 0);
  assert.deepEqual(reportingProfileRefresh(true), {
    refetchOnWindowFocus: 'always', refetchOnReconnect: 'always', refetchInterval: 300_000,
  });
  assert.deepEqual(reportingProfileRefresh(false), {});
});

test('calendar recovery preserves a modal deep link and refreshes inactive profiles on return', async () => {
  const actions = [];
  const routes = [];
  const virtual = (type, props) => ({ type, props });
  const viewer = { queryViewer: 'reader', mfaStatus: 'ready' };
  const refresh = Promise.withResolvers();
  const { ReportingTimeZoneBoundary } = load('components/ReportingTimeZoneBoundary.tsx', {
    react: { Component }, 'react/jsx-runtime': { jsx: virtual, jsxs: virtual },
    'react-native': { Text: 'Text', View: 'View' },
    'expo-router': { useIsFocused: () => true, useRouter: () => ({
      push: (href) => routes.push(['push', href]), navigate: (href) => routes.push(['navigate', href]), canGoBack: () => false,
    }) },
    '@tanstack/react-query': { useQueryClient: () => ({ invalidateQueries: (query) => { actions.push(query); return refresh.promise; } }) },
    '@mintea/core': { ReportingTimeZoneError, queryKeys: { profile: ['profile'] } },
    '../lib/auth': { useAuth: () => viewer },
    './ui': { Button: 'Button', ErrorNotice: 'ErrorNotice', Screen: 'Screen' },
  });
  const children = 'protected route';
  const wrapped = ReportingTimeZoneBoundary({ children, modal: true });
  const guard = new wrapped.type(wrapped.props);
  guard.setState = (update) => { guard.state = { ...guard.state, ...update }; };
  assert.equal(guard.render(), children);
  assert.throws(() => wrapped.type.getDerivedStateFromError(new TypeError('unexpected')), /unexpected/);
  guard.state = wrapped.type.getDerivedStateFromError(new ReportingTimeZoneError('unsupported'));

  const recovery = guard.render();
  const content = recovery.type(recovery.props);
  const buttons = content.props.children[2].props.children;
  buttons.find((button) => button?.props.label === 'Open time zone settings').props.onPress();
  assert.deepEqual(routes, [['push', { pathname: '/(tabs)/settings', params: { section: 'profile', task: 'timezone' } }]]);
  guard.componentDidUpdate({ ...wrapped.props, focused: false });
  assert.equal(guard.state.retrying, true);
  assert.deepEqual(actions, [{ queryKey: ['profile'], refetchType: 'all' }]);
  refresh.resolve();
  await new Promise((done) => setImmediate(done));
  assert.equal(guard.render(), children);
  viewer.queryViewer = null;
  assert.equal(ReportingTimeZoneBoundary({ children }), children);
});

test('optional timestamps preserve the household date or show that it is unavailable', () => {
  const instant = new Date('2026-01-01T03:00:00Z');
  assert.equal(tryToIsoDateInTimeZone(instant, 'Not/A_Time_Zone'), null);
  assert.equal(tryToIsoDateInTimeZone(instant, 'America/Los_Angeles'), '2025-12-31');
  assert.equal(reportingTimestampFormatter('Not/A_Time_Zone')(instant), null);
  assert.match(reportingTimestampFormatter('America/Los_Angeles')(instant), /Dec 31, 2025/);
});

function calendarScreen(file, { withHoldings = false, withDuplicate = false, readLedger, platform = 'web' } = {}) {
  const virtual = (type, props) => ({ type, props });
  const host = new Proxy({}, { get: (_, name) => name });
  const instant = new Date('2027-01-01T03:00:00Z');
  const account = { id: 'test', household_id: 'home', owner_user_id: 'viewer', type: 'depository', is_manual: true, is_asset: true, currency: 'USD', name: 'Cash' };
  const accountList = { data: withDuplicate ? [account, { ...account, id: 'twin' }] : [account], isSuccess: true, isFetchedAfterMount: true };
  const position = { id: 'position', account_id: account.id, currency: 'USD', name: 'Fictional fund' };
  const session = { user: { id: 'viewer' } };
  const client = {};
  let sessionScope = session;
  const profile = { data: { id: 'viewer', household_id: 'home', timezone: 'America/Los_Angeles' }, isSuccess: true, isFetchedAfterMount: false };
  const reads = [];
  const calls = [];
  const layouts = [];
  const effects = [];
  const focusChanges = [];
  const body = {};
  const document = { body, activeElement: body, visibilityState: 'visible' };
  const controls = new Map();
  const focusedProps = new WeakMap();
  let focus;
  const slots = [];
  let slot = 0;
  let motionAllowed = false;
  const empty = () => {};
  function queueEffect(effect, deps, queue) {
    const key = slot++;
    const prior = slots[key];
    if (prior && deps?.every((dependency, index) => dependency === prior.deps[index])) return;
    queue.push(() => {
      prior?.cleanup?.();
      slots[key] = { deps, cleanup: effect() };
    });
  }
  const modules = {
    react: { useState(initial) {
      const key = slot++;
      if (!(key in slots)) slots[key] = typeof initial === 'function' ? initial() : initial;
      return [slots[key], (next) => { slots[key] = typeof next === 'function' ? next(slots[key]) : next; }];
    }, useMemo: (read) => read(), useRef: (current) => slots[slot++] ??= { current },
    useCallback(fn, deps) {
      if (!readLedger) return fn;
      const key = slot++;
      const prior = slots[key];
      if (prior && deps.every((dependency, index) => dependency === prior.deps[index])) return prior.fn;
      slots[key] = { deps, fn };
      return fn;
    },
    useEffect(effect, deps) { if (readLedger) queueEffect(effect, deps, effects); },
    useLayoutEffect(effect, deps) {
      if (readLedger) queueEffect(effect, deps, layouts);
      else layouts.push(effect);
    } },
    'react/jsx-runtime': { jsx: virtual, jsxs: virtual, Fragment: 'Fragment' },
    'react-native': { ...Object.fromEntries(['Pressable', 'Text', 'ScrollView', 'View'].map((name) => [name, name])), Platform: { OS: platform },
      AccessibilityInfo: { sendAccessibilityEvent: (control) => focusChanges.push(control.label) }, Keyboard: { dismiss: empty } },
    'react-native-safe-area-context': host,
    'expo-router': { useIsFocused: () => true, useFocusEffect: (callback) => { focus = callback; }, useRouter: () => ({}),
      useLocalSearchParams: () => ({ id: 'test', add: '1', from: '2026-12-01', to: '2026-12-30' }) },
    '@mintea/core': {
      profileQuery: () => ({ queryKey: ['profile'] }), accountsQuery: () => ({ queryKey: ['accounts'] }),
      accountBalanceHistoryQuery: () => ({ queryKey: ['history'] }), recordedBalanceChartSeries: () => [],
      addBillDays, canReconcileManualAccount: () => true, isManualAccountCurrency: () => true, isInvestmentReturnAccount: () => true,
      isStatementDate: (date) => !!readLedger && /^\d{4}-\d{2}-\d{2}$/.test(date), parseManualAccountAmount, firstInvalidAddressField: () => null,
      ...statementReconciliation, readStatementLedger: readLedger, formatFullDate, formatShortDate,
      parsePropertyMeasurement: () => 0, PROPERTY_TYPES: [], queryKeys: { profile: ['profile'], accounts: ['accounts'] },
      summarizeInvestmentHoldings: (_accounts, _holdings, _currency, date) => {
        calls.push(['valuation', date]);
        return withHoldings
          ? { positions: [position], coverage: [{ account, positions: [position] }], currentValueCents: 1200 }
          : { positions: [], coverage: [] };
      },
    },
    '@mintea/core/domain/holdings': { summarizeHoldingExposure: () => null },
    '@tanstack/react-query': {
      useQuery: ({ queryKey, enabled }) => {
        reads.push({ queryKey, enabled });
        if (queryKey[0] === 'profile') return profile;
        if (queryKey[0] === 'accounts') return { ...accountList, refetch: () => Promise.resolve() };
        if (queryKey[0] === 'pending-property-creation') return { data: null, isSuccess: true };
        return {
          data: queryKey[0] === 'holdings' && withHoldings ? [position] : [],
          isSuccess: true, refetch: () => Promise.resolve(),
        };
      },
      useQueryClient: () => ({}), useMutation: () => ({ mutate: (...args) => calls.push(['write', ...args]), reset: empty }),
    },
    '../../lib/auth': { useAuth: () => ({ session, client, mfaStatus: 'ready', queryViewer: session.user.id, sessionScope,
      isCurrentSession: () => true }) },
    '../../lib/useReportingDate': { useReportingDate: (zone) => tryToIsoDateInTimeZone(instant, zone) },
    '../../lib/useDismiss': { useDismiss: () => empty }, '../../components/useDraftExit': { useDraftExit: () => ({ confirmReset: (fn) => fn() }) },
    '../../lib/useMotionAllowed': { useMotionAllowed: () => motionAllowed },
    '../../lib/formKeyboard': { formKeyboardDismissMode: empty }, '../../lib/routeModal': { useRouteModal: empty, useRememberRouteModal: empty },
    '../../lib/accountAccessBoundary': { useAccountFormReceipt: () => ({}) }, '../../lib/retainedReview': { retainedReview: () => null },
    '../../components/WorkspacePage': { WorkspacePage: 'WorkspacePage', useWorkspaceSidebar: () => false },
    '../../components/family/NewAccountAudience': { useNewAccountAudience: () => ({}) },
    '../../lib/useInlineFocus': { useInlineFocus: () => ({ target: empty }) }, '../../lib/breakpoints': { useBreakpoint: () => ({ isLarge: false }) },
    '../../lib/manualAccountEntry': { normalizeOpeningBalance: (value) => value },
    '../../lib/sessionStorage': { sessionStorage: {} },
    '../../lib/accountCreationRecovery': { createAccountRecoveryStore: () => ({}) },
    '../../lib/useAccountSaveFocus': { useAccountSaveFocus: () => ({ request() {} }) },
    '../../lib/accountDisambiguation': accountDisambiguation,
    '../../lib/useAccountDisambiguation': load('lib/useAccountDisambiguation.ts', {
      react: { useMemo: (read) => read() }, '@tanstack/react-query': { useQuery: () => ({}) },
      '@mintea/core': { plaidItemsQuery: empty }, './accountDisambiguation': accountDisambiguation,
      './auth': { useAuth: () => ({ queryViewer: 'viewer' }) },
    }),
  };
  if (readLedger) modules['../../lib/useInlineFocus'] = load('lib/useInlineFocus.ts', modules, { document });
  const { default: Screen } = load(file, new Proxy(modules, { get: (object, key) => object[key] ?? host }),
    { requestAnimationFrame: () => 1, cancelAnimationFrame: empty });
  function render() {
    slot = 0;
    reads.length = 0;
    const nodes = [];
    function visit(node) {
      if (Array.isArray(node)) return node.forEach(visit);
      if (!node?.props) return;
      if (typeof node.type === 'function') return visit(node.type(node.props));
      nodes.push(node);
      visit(node.props.children);
    }
    visit(Screen());
    if (readLedger) {
      const mounted = new Set();
      for (const { type, props } of nodes) {
        if (type !== 'Button' && typeof props.ref !== 'function') continue;
        const label = props.label ?? props.children;
        const key = JSON.stringify([label, props.accessibilityHint]);
        if (!controls.has(key)) controls.set(key, { label, focus() {
          document.activeElement = this;
          focusChanges.push(this.label);
        } });
        const control = controls.get(key);
        mounted.add(control);
        focusedProps.set(props, control);
        if (typeof props.ref === 'function') props.ref(control);
      }
      if (!mounted.has(document.activeElement)) document.activeElement = body;
    }
    layouts.splice(0).forEach((effect) => effect());
    effects.splice(0).forEach((effect) => effect());
    return (label) => nodes.find(({ type, props }) =>
      typeof label === 'function' ? label(type, props) :
        (props.label ?? props.children?.props?.children ?? props.children ?? type) === label)?.props;
  }
  return { accountList, profile, reads, calls, render, focus: () => focus(), setMotionAllowed(value) { motionAllowed = value; },
    focusChanges, pressFocused(props) { document.activeElement = focusedProps.get(props); props.onPress(); },
    moveFocus(props) { document.activeElement = focusedProps.get(props); },
    changeSessionScope() { sessionScope = { ...session }; } };
}

test('statement comparison requires confirmation for one hidden duplicate and Undo restores it', async () => {
  const kept = { id: 'kept', updated_at: 'version', description: 'Book shop', date: '2026-12-15', currency: 'USD',
    amount_cents: '-5100', is_pending: false, is_hidden: false, transfer_pair_id: null };
  const extra = { ...kept, id: 'extra', is_hidden: true };
  const fee = { ...extra, id: 'fee', description: 'Hidden fee', amount_cents: '-500' };
  let rows = [kept, extra, fee];
  const screen = calendarScreen('app/account/reconcile.tsx', { readLedger: async () => rows });
  screen.profile.isFetchedAfterMount = true;
  screen.render()('Month to date').onPress();
  screen.render()('Opening balance (USD)').onChangeText('100');
  screen.render()('Closing balance (USD)').onChangeText('44');
  const settle = async () => { screen.render(); await new Promise(setImmediate); return screen.render(); };
  screen.render()('Compare statement').onPress();
  let view = await settle();
  assert.ok(view('USD +51.00'));
  view('Review as duplicate').onPress();
  view = screen.render();
  assert.ok(view('USD +51.00'));
  view('Exclude this duplicate').onPress();
  view = screen.render();
  assert.ok(view('The closing balances match.'));
  view('Undo duplicate exclusion').onPress();
  view = screen.render();
  assert.ok(view('USD +51.00'));

  view('Review as duplicate').onPress();
  screen.render()('Exclude this duplicate').onPress();
  rows = [kept, { ...extra, updated_at: 'edited' }, fee];
  screen.render()((type, props) => type === 'Pressable' && props.accessibilityLabel === 'Refresh comparison').onPress();
  view = await settle();
  assert.ok(view('USD +51.00'));
  assert.equal(view('Undo duplicate exclusion'), undefined);
  assert.ok(view('A previously excluded entry changed or was removed. Review the current activity before excluding it again.'));
});

test('statement duplicate review moves focus to the safe action, back to review, then to Undo', async () => {
  for (const platform of ['web', 'ios', 'android']) {
    const row = { id: 'extra', updated_at: 'version', description: 'Book shop', date: '2026-12-15', currency: 'USD',
      amount_cents: '-5100', is_pending: false, is_hidden: true, transfer_pair_id: null };
    const screen = calendarScreen('app/account/reconcile.tsx', { readLedger: async () => [row], platform });
    screen.profile.isFetchedAfterMount = true;
    screen.render()('Month to date').onPress();
    screen.render()('Opening balance (USD)').onChangeText('100');
    screen.render()('Closing balance (USD)').onChangeText('100');
    screen.render()('Compare statement').onPress();
    screen.render();
    await new Promise(setImmediate);

    screen.pressFocused(screen.render()('Review as duplicate'));
    const review = screen.render();
    assert.deepEqual(screen.focusChanges, ['Keep counting it'], platform);
    screen.pressFocused(review('Keep counting it'));
    const canceled = screen.render();
    assert.equal(screen.focusChanges.at(-1), 'Review as duplicate', platform);
    assert.equal(canceled('Undo duplicate exclusion'), undefined);

    screen.pressFocused(canceled('Review as duplicate'));
    screen.pressFocused(screen.render()('Exclude this duplicate'));
    const excluded = screen.render();
    assert.equal(screen.focusChanges.at(-1), 'Undo duplicate exclusion', platform);
    assert.ok(excluded('The closing balances match.'));
    screen.pressFocused(excluded('Undo duplicate exclusion'));
    const restored = screen.render();
    assert.equal(screen.focusChanges.at(-1), 'Review as duplicate', platform);

    const transitions = [...screen.focusChanges];
    screen.pressFocused(restored('Review as duplicate'));
    restored((type, props) => type === 'Pressable' && props.accessibilityLabel === 'Refresh comparison').onPress();
    assert.equal(screen.render()('Exclude this duplicate'), undefined);
    await new Promise(setImmediate);
    const refreshed = screen.render();
    assert.deepEqual(screen.focusChanges, transitions, platform);

    screen.pressFocused(refreshed('Review as duplicate'));
    screen.accountList.data = [{ ...screen.accountList.data[0], name: 'Renamed cash' }];
    screen.render();
    await new Promise(setImmediate);
    assert.deepEqual(screen.focusChanges, transitions, platform);

    if (platform === 'web') {
      const current = screen.render();
      current('Keep counting it').onPress();
      const idle = screen.render();
      const before = [...screen.focusChanges];
      screen.pressFocused(idle('Review as duplicate'));
      screen.moveFocus(idle('Edit statement'));
      screen.render();
      assert.deepEqual(screen.focusChanges, before, 'Leave newer keyboard focus in place.');
    }
  }
});

test('balance history and reconciliation identify the selected duplicate after checking the household roster', () => {
  for (const [file, title] of [['history', 'Balance history'], ['reconcile', 'Statement reconciliation']]) {
    const screen = calendarScreen(`app/account/${file}.tsx`, { withDuplicate: true });
    const subtitle = () => screen.render()((type, props) => type === 'ModalHeader' && props.title === title).subtitle;
    assert.equal(subtitle(), 'Cash');
    screen.profile.isFetchedAfterMount = true;
    assert.equal(subtitle(), 'Cash · Account 1');
    screen.accountList.isPlaceholderData = true;
    assert.equal(subtitle(), 'Cash');
  }
});

test('account date fields wait for this household rather than exposing the UTC day at New Year', () => {
  const history = calendarScreen('app/account/history.tsx');
  assert.equal(history.render()('Snapshot date'), undefined);
  history.profile.isFetchedAfterMount = true;
  assert.equal(history.render()('Snapshot date').max, '2026-12-30');
  history.profile.isPaused = true;
  assert.equal(history.render()('Snapshot date'), undefined);

  const reconcile = calendarScreen('app/account/reconcile.tsx');
  assert.equal(reconcile.render()('First statement date'), undefined);
  reconcile.profile.isFetchedAfterMount = true;
  reconcile.render()('Month to date').onPress();
  const review = reconcile.render();
  assert.equal(review('First statement date').value, '2026-12-01');
  assert.equal(review('Last statement date').value, '2026-12-31');
  reconcile.profile.isSuccess = false;
  reconcile.profile.isError = true;
  assert.equal(reconcile.render()('Compare statement'), undefined);

  const property = calendarScreen('app/account/new-property.tsx');
  property.render()('Add purchase and property details').onPress();
  assert.equal(property.render()('Purchase date'), undefined);
  assert.equal(property.render()('Add property').disabled, true);
  property.profile.isFetchedAfterMount = true;
  assert.equal(property.render()('Purchase date').max, '2026-12-31');
  property.profile.isPaused = true;
  property.render()('Add property').onPress();
  assert.deepEqual(property.calls, []);
});

test('investment reads and valuations wait for the verified calendar and stop when the profile pauses', async () => {
  const screen = calendarScreen('app/holdings/index.tsx');
  const enabled = (key) => screen.reads.find(({ queryKey }) => queryKey[0] === key).enabled;
  screen.render();
  assert.equal(enabled('accounts'), false);
  assert.equal(enabled('holdings'), false);
  screen.profile.isFetchedAfterMount = true;
  screen.render();
  assert.equal(enabled('accounts'), true);
  screen.focus();
  await Promise.resolve();
  const holdings = screen.render();
  assert.equal(enabled('holdings'), true);
  assert.deepEqual(screen.calls, [['valuation', '2026-12-31']]);
  holdings('PortfolioStart').add.run();
  assert.equal(screen.render()('HoldingEditor').visible, true);
  screen.profile.isPaused = true;
  const paused = screen.render();
  assert.equal(enabled('accounts'), false);
  assert.equal(enabled('holdings'), false);
  assert.equal(paused('HoldingEditor').visible, false);
  assert.equal(paused('HoldingEditor').today, '2026-12-31');
  paused('HoldingEditor').onSave('test', 'USD', {});
  assert.equal(screen.calls.some(([action, date]) => action === 'write' || date === '2027-01-01'), false);
});

test('Investments opens comparison for the current reader and currency and drops it on a new session', async () => {
  const screen = calendarScreen('app/holdings/index.tsx', { withDuplicate: true });
  screen.profile.isFetchedAfterMount = true;
  screen.render();
  screen.focus();
  await Promise.resolve();
  screen.render()('Compare account returns').onPress();
  const comparison = screen.render()('InvestmentComparison');
  assert.equal(comparison.currency, 'USD');
  assert.equal(comparison.today, '2026-12-31');
  assert.deepEqual(comparison.accounts.map(({ id }) => id), ['test', 'twin']);
  assert.deepEqual([...comparison.qualifiers.entries()], [['test', 'Account 1'], ['twin', 'Account 2']]);
  assert.equal(screen.render()('AccountPicker').qualifiers.get('twin'), 'Account 2');

  screen.changeSessionScope();
  assert.equal(screen.render()('InvestmentComparison'), undefined);
});

test('holdings drill-down waits for the Positions layout and keeps the account scroll destination', async () => {
  const screen = calendarScreen('app/holdings/index.tsx', { withHoldings: true });
  screen.profile.isFetchedAfterMount = true;
  screen.render();
  screen.focus();
  await Promise.resolve();
  let get = screen.render();
  const scrolls = [];
  const focuses = [];
  get((type) => type === 'ScrollView').ref.current = { scrollTo: (options) => scrolls.push(options) };
  get('PortfolioInsights').onFilter({ kind: 'position', id: 'position', label: 'Fictional fund' });
  assert.deepEqual(scrolls, []);

  get = screen.render();
  get('Positions by account').ref.current = { focus: (options) => focuses.push(options) };
  const positions = get((_type, props) => Boolean(props.onLayout));
  const layout = { nativeEvent: { layout: { y: 326 } } };
  positions.onLayout(layout);
  positions.onLayout(layout);
  assert.deepEqual(scrolls, [{ y: 310, animated: false }]);
  assert.deepEqual(focuses, [{ preventScroll: true }]);
  assert.equal(get('PortfolioAccount').positions[0].id, 'position');

  screen.setMotionAllowed(true);
  get = screen.render();
  get('PortfolioAccount').onScope();
  assert.deepEqual(scrolls, [{ y: 310, animated: false }, { y: 0, animated: true }]);
});
