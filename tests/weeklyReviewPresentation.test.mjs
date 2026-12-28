import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

function load(name, modules, globals = {}) {
  const file = new URL(`../apps/mintea/components/review/${name}`, import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file.pathname, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  const exports = {};
  new Function('require', 'exports', ...Object.keys(globals), outputText)((specifier) => {
    assert.ok(Object.hasOwn(modules, specifier), specifier);
    return modules[specifier];
  }, exports, ...Object.values(globals));
  return exports;
}

const dates = {
  current: { start: '2026-12-15', end: '2026-12-21' },
  previous: { start: '2026-12-08', end: '2026-12-14' },
  upcoming: { start: '2026-12-21', end: '2026-12-27' },
};

function reviewHook(accounts = [{ id: 'checking' }]) {
  const data = { profile: { id: 'reader', household_id: 'household', currency: 'USD', timezone: 'America/Denver' }, accounts };
  const refreshes = [];
  const acknowledgments = [];
  const queryOptions = new Map();
  let checked = { isSuccess: true, data };
  let priorRead;
  const prior = { refetch: async () => { refreshes.push('prior'); } };
  const current = { isSuccess: true, isPending: false, isFetching: false, isError: false, isPaused: false,
    data: { transactions: ['posted-entry'], inflowCents: 0, outflowCents: 0, netCents: 0 },
    refetch: async () => { refreshes.push('current'); } };
  const tracking = { isSuccess: true, data: { plans: [], overrides: [] }, refetch: async () => { refreshes.push('plans'); } };
  const history = { isSuccess: true, data: { bills: [], payments: [] }, refetch: async () => { refreshes.push('detected'); } };
  const { useWeeklyReview } = load('useWeeklyReview.ts', {
    '../../lib/useReportingDate': { useReportingDate: () => dates.current.end },
    react: { useState: () => [true], useCallback: (value) => value, useMemo: (make) => make(), useEffect() {} },
    'expo-router': { useFocusEffect() {}, useIsFocused: () => true },
    'react-native': {},
    '@tanstack/react-query': { useQuery: (options) => {
      const { queryKey } = options;
      if (queryKey[0] === 'accounts') return { isSuccess: true, data, refetch: async () => {
        refreshes.push('access');
        return checked;
      } };
      if (queryKey.at(-1) === 'prior' || queryKey.at(-1) === dates.previous.end) {
        priorRead = options.queryFn;
        return prior;
      }
      queryOptions.set(queryKey[0], options);
      if (queryKey[0] === 'reports') return current;
      return queryKey[0] === 'plans' ? tracking : history;
    } },
    '@mintea/core': {
      queryKeys: { accounts: ['accounts'] }, billPlansQuery: () => ({ queryKey: ['plans'] }),
      recurringBillsQuery: () => ({ queryKey: ['detected'] }),
      fetchReportPeriod: async () => { throw new Error('Prior read failed'); },
    },
    './reviewData': {
      reviewDates: () => dates,
      reviewCurrency: (accounts, _requested, _preferred, billScope) => ({ chosen: accounts.length ? 'USD' : billScope?.plans[0]?.currency ?? null }),
      weeklyBills: ({ plans }) => ({ plans }),
      weeklyActivity: ({ report, previousReport }) => ({
        kind: report.truncated ? 'partial' : 'ready', current: report, previous: previousReport,
      }),
    },
    './purchaseReview': { purchasesAboveEarlierHigh: () => [] },
    './useAcknowledgeWeeklyReview': { useAcknowledgeWeeklyReview: (_client, ...args) => acknowledgments.push(args) },
  });
  return {
    review: () => useWeeklyReview({}, 'reader', 'USD'),
    prior, current, queryOptions, tracking, history, acknowledgments,
    read: (signal = new AbortController().signal) => priorRead({ signal }),
    setScope: (accounts) => { checked = { isSuccess: true, data: { ...data, accounts } }; },
    refreshes,
  };
}

test('Weekly review loads and refreshes schedules even before it has accounts or a selected currency', async () => {
  const view = reviewHook([]);
  Object.assign(view.tracking, { isSuccess: false, isPending: true, data: undefined });
  let result = view.review();
  assert.equal(result.currency.chosen, null);
  assert.equal(result.bills.loading, true);
  assert.equal(view.queryOptions.get('plans').enabled, true);
  assert.equal(view.queryOptions.get('reports').enabled, false);
  assert.equal(view.queryOptions.get('detected').enabled, false);
  await result.refresh();
  assert.deepEqual(view.refreshes, ['access', 'plans']);
  assert.equal(view.acknowledgments.at(-1).at(-1), false);

  Object.assign(view.tracking, { isSuccess: true, isPending: false, data: { plans: [], overrides: [] } });
  view.review();
  assert.deepEqual(view.acknowledgments.at(-1), ['reader', 'household', dates.current.end, 'America/Denver', true]);

  const tracked = { id: 'cad-bill', currency: 'CAD' };
  Object.assign(view.tracking, { isSuccess: true, isPending: false, data: { plans: [tracked], overrides: [] } });
  result = view.review();
  assert.equal(result.currency.chosen, 'CAD');
  assert.equal(view.queryOptions.get('reports').enabled, true);
  assert.equal(view.queryOptions.get('detected').enabled, false);
  assert.deepEqual(result.bills.model.plans, [tracked]);
});

test('a failed prior week keeps the verified current week available and retries only the comparison', async () => {
  const view = reviewHook();
  view.prior.isPending = true;
  let result = view.review();
  assert.equal(result.activity.loading, false);
  assert.equal(result.activity.comparison, 'loading');
  assert.deepEqual(result.activity.model.current.transactions, ['posted-entry']);
  const data = await view.read();
  Object.assign(view.prior, { isPending: false, isSuccess: true, data });
  result = view.review();
  assert.equal(result.activity.error, false);
  assert.equal(result.activity.comparison, 'unavailable');
  assert.equal(result.activity.model.previous, null);
  await result.activity.retryComparison();
  assert.deepEqual(view.refreshes, ['access', 'prior']);
});

test('a failed prior read with changed account access leaves the comparison unavailable for the old scope', async () => {
  const view = reviewHook();
  view.review();
  view.setScope([{ id: 'replacement' }]);
  await assert.rejects(view.read(), /Prior read failed/);
  view.prior.isError = true;
  assert.equal(view.review().activity.error, true);
});

test('only a complete current review with checked bills is eligible to acknowledge', () => {
  const view = reviewHook();
  const eligible = () => { view.review(); return view.acknowledgments.at(-1).at(-1); };
  Object.assign(view.prior, { isSuccess: true, data: { report: null } });
  assert.equal(eligible(), true, 'a verified current review can stand without the prior comparison');
  Object.assign(view.prior, { isFetching: true });
  assert.equal(eligible(), false);
  Object.assign(view.prior, { isFetching: false, isError: true });
  assert.equal(eligible(), false);
  view.prior.isError = false;
  view.current.data.truncated = true;
  assert.equal(eligible(), false);
  view.current.data.truncated = false;
  view.current.data.netCents = null;
  assert.equal(eligible(), false);
  view.current.data.netCents = 0;
  view.current.isPaused = true;
  assert.equal(eligible(), false);
  view.current.isPaused = false;
  view.history.data.truncated = true;
  assert.equal(eligible(), false);
  view.history.data.truncated = false;
  view.tracking.isError = true;
  assert.equal(eligible(), false);
  view.tracking.isError = false;
  assert.equal(eligible(), true);
});

function acknowledgmentHook({ platform = 'ios' } = {}) {
  const attempts = [], refreshes = [];
  const frames = new Map();
  let frameId = 0;
  const document = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  const appState = { currentState: 'active', addEventListener(_event, listener) {
    appState.listener = listener;
    return { remove() { appState.listener = undefined; } };
  } };
  let focused = true, eligibleSession = true, started, unmount, attemptRef;
  let householdId = 'household', localDate = dates.current.end;
  const cache = { invalidateQueries: async (filters) => { refreshes.push(filters); } };
  const state = { status: 'ready', revision: 2, cache };
  const monitor = { getSnapshot: () => state, lastVerifiedHousehold: () => householdId };
  const sessionScope = {};
  const { useAcknowledgeWeeklyReview } = load('useAcknowledgeWeeklyReview.ts', {
    react: { useCallback: (value) => value, useRef: (current) => attemptRef ??= { current } },
    'expo-router': { useFocusEffect: (effect) => { started = effect; }, useNavigation: () => ({ isFocused: () => focused }) },
    'react-native': { AppState: appState, Platform: { OS: platform } },
    '@tanstack/react-query': { onlineManager: { isOnline: () => true } },
    '@mintea/core': {
      queryKeys: { notifications: ['notifications'] },
      tryToIsoDateInTimeZone: () => localDate,
      addBillDays(date, days) {
        const result = new Date(date + 'T00:00:00Z');
        result.setUTCDate(result.getUTCDate() + days);
        return result.toISOString().slice(0, 10);
      },
    },
    '../../lib/accountAccessBoundary': { useAccountAccess: () => ({ ...state, managed: true, monitor }) },
    '../../lib/auth': { useAuth: () => ({ queryViewer: 'reader', sessionScope, isCurrentSession: () => eligibleSession }) },
  }, {
    document,
    requestAnimationFrame(callback) { frames.set(++frameId, callback); return frameId; },
    cancelAnimationFrame(id) { frames.delete(id); },
  });
  const client = { rpc(name, args) {
    assert.equal(name, 'acknowledge_weekly_review');
    return { abortSignal(signal) {
      const { promise, resolve: finish, reject } = Promise.withResolvers();
      attempts.push({ args, signal, finish, reject });
      return promise;
    } };
  } };
  return {
    attempts, refreshes, state,
    render({ presented = true, day = dates.current.end } = {}) {
      useAcknowledgeWeeklyReview(client, 'reader', 'household', day, 'America/Denver', presented);
      unmount?.();
      unmount = started();
    },
    frame() {
      const next = [...frames.values()];
      frames.clear();
      next.forEach((callback) => callback());
    },
    blur() { focused = false; unmount?.(); },
    replaceSession() { eligibleSession = false; },
    changeHousehold() { householdId = 'other-household'; },
    changeDate(next) { localDate = next; },
    background() {
      if (platform === 'web') {
        document.visibilityState = 'hidden';
        document.dispatchEvent(new Event('visibilitychange'));
      } else {
        appState.currentState = 'background';
        appState.listener?.('background');
      }
    },
  };
}

const settle = () => new Promise(setImmediate);

test('a presented review acknowledges once per household week and refreshes only Alerts on a first read', async () => {
  const hook = acknowledgmentHook();
  hook.render({ presented: false });
  hook.frame();
  hook.frame();
  assert.deepEqual(hook.attempts, []);
  hook.render();
  hook.frame();
  assert.deepEqual(hook.attempts, []);
  hook.frame();
  assert.deepEqual(hook.attempts[0].args, {
    p_user_id: 'reader', p_household_id: 'household', p_report_day: '2026-12-21', p_timezone: 'America/Denver',
  });
  hook.attempts[0].finish({ data: true, error: null });
  await settle();
  assert.deepEqual(hook.refreshes, [{ queryKey: ['notifications'], exact: true }]);
  hook.render();
  hook.changeDate('2026-12-22');
  hook.render({ day: '2026-12-22' });
  hook.frame();
  hook.frame();
  assert.equal(hook.attempts.length, 1);
  hook.changeDate('2026-12-28');
  hook.render({ day: '2026-12-28' });
  hook.frame();
  hook.frame();
  assert.equal(hook.attempts.length, 2);
  hook.attempts[1].finish({ data: false, error: null });
  await settle();
  assert.equal(hook.refreshes.length, 1);
  hook.changeDate('2027-01-04');
  hook.render({ day: '2027-01-04' });
  hook.frame();
  hook.frame();
  hook.attempts[2].reject(new Error('Connection lost'));
  await settle();
  assert.equal(hook.refreshes.length, 1);
  for (const outcome of [{ error: { code: 'interrupted' } }, { data: false, error: null }]) {
    const pending = hook.attempts.length;
    hook.render({ day: '2027-01-04' });
    hook.frame();
    hook.frame();
    assert.equal(hook.attempts.length, pending + 1);
    hook.attempts[pending].finish(outcome);
    await settle();
  }
  hook.render({ day: '2027-01-04' });
  hook.frame();
  hook.frame();
  assert.equal(hook.attempts.length, 5, 'a definitive no-op settles the week');
  assert.equal(hook.refreshes.length, 1);
});

test('leaving before paint, stale scope and background views cannot acknowledge or refresh a different inbox', async () => {
  const staleDate = acknowledgmentHook();
  staleDate.render({ day: '2026-12-20' });
  staleDate.frame();
  staleDate.frame();
  assert.deepEqual(staleDate.attempts, []);

  for (const stop of ['blur', 'replaceSession', 'changeHousehold', 'background']) {
    const hook = acknowledgmentHook();
    hook.render();
    hook.frame();
    hook[stop]();
    hook.frame();
    assert.deepEqual(hook.attempts, [], stop);
  }
  for (const [platform, stop] of [['ios', 'background'], ['web', 'background'], ['ios', 'replaceSession'], ['ios', 'changeHousehold']]) {
    const hook = acknowledgmentHook({ platform });
    hook.render();
    hook.frame();
    hook.frame();
    hook[stop]();
    if (stop === 'background') assert.equal(hook.attempts[0].signal.aborted, true);
    hook.attempts[0].finish({ data: true, error: null });
    await settle();
    assert.deepEqual(hook.refreshes, [], platform + ' ' + stop);
  }
  const changedAccess = acknowledgmentHook();
  changedAccess.render();
  changedAccess.frame();
  changedAccess.frame();
  changedAccess.state.revision++;
  changedAccess.attempts[0].finish({ data: true, error: null });
  await settle();
  assert.deepEqual(changedAccess.refreshes, []);
});

function elements(node) {
  if (Array.isArray(node)) return node.flatMap(elements);
  return node?.props ? [node, ...elements(node.props.children)] : [];
}

function reviewScreen(review, platform = 'web') {
  const node = (type, props) => ({ type, props });
  const routeActions = [];
  const remembered = [];
  const window = new EventTarget();
  let findEvidence;
  let onFocus;
  let cleanup;
  let focused = false;
  const { default: Review } = load('../../app/review.tsx', {
    react: { useCallback: (value) => value, useRef: (current) => ({ current }), useState: (value) => [value] },
    'react/jsx-runtime': { jsx: node, jsxs: node, Fragment: 'Fragment' },
    'react-native': { Platform: { OS: platform }, Pressable: 'Pressable', ScrollView: 'ScrollView', Text: 'Text', View: 'View' },
    'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView' },
    'expo-router': {
      useLocalSearchParams: () => ({}),
      useFocusEffect: (effect) => { onFocus = effect; },
      useNavigation: () => ({ isFocused: () => focused }),
      useRouter: () => ({ push: (route) => routeActions.push(route), navigate: (route) => routeActions.push(route) }),
    },
    '../components/RequireAuth': { RequireAuth: 'RequireAuth' },
    '../components/review/DuplicateCharges': { DuplicateCharges: 'DuplicateCharges' },
    '../components/review/PurchaseComparisons': { PurchaseComparisons: 'PurchaseComparisons' },
    '../components/review/WeeklyReviewCards': { CategoryChanges: 'CategoryChanges', MajorMovements: 'MajorMovements',
      UpcomingBills: 'UpcomingBills', WeeklyFlow: 'WeeklyFlow' },
    '../components/review/useWeeklyReview': { useWeeklyReview: () => review },
    '../components/ui': { IconButton: 'IconButton', Skeleton: 'Skeleton' },
    '../lib/auth': { useAuth: () => ({ session: { user: { id: 'reader' } } }) },
    '../lib/useDismiss': { useDismiss: () => () => routeActions.push('dismiss') },
    '../lib/useEvidenceFocus': { useEvidenceFocus: (_scope, _ready, _fallback, lookup) => {
      findEvidence = lookup;
      return { idFor: (key) => key, remember: (...args) => remembered.push(args) };
    } },
  }, { window });

  return {
    routeActions, remembered, findEvidence: (key) => findEvidence(key),
    render() {
      const route = Review().props.children.type();
      const nodes = elements(route.type(route.props));
      assert.deepEqual(nodes.filter(({ props }) => props.accessibilityRole === 'header')
        .map(({ props }) => [props['aria-level'], props.children]), [[1, 'Weekly review']]);
      return (type) => nodes.find((item) => item.type === type)?.props;
    },
    focus() { focused = true; cleanup = onFocus(); },
    blur() { focused = false; cleanup?.(); },
    key(type, { handled = false, ...props } = {}) {
      const event = Object.assign(new Event(type, { cancelable: true }), { key: 'Escape', ...props });
      if (handled) event.preventDefault();
      window.dispatchEvent(event);
      return event;
    },
  };
}

test('Weekly review keeps a quiet week compact and remembers the exact evidence control before opening it', () => {
  const current = { entries: [] };
  const model = { kind: 'ready', current, duplicates: [], categories: [], compare: false };
  const review = { currency: { chosen: 'USD', options: ['USD'] }, dates, accessReady: true, purchases: [],
    activity: { model, comparison: 'ready' }, bills: { model: {} } };
  const { render, routeActions, remembered, findEvidence } = reviewScreen(review);
  let screen = render();
  assert.ok(screen('WeeklyFlow'));
  assert.ok(screen('UpcomingBills'));
  review.currency.chosen = 'CAD';
  screen = render();
  screen('WeeklyFlow').openReport();
  assert.deepEqual(routeActions.pop(), { pathname: '/(tabs)/reports', params: {
    currency: 'CAD', reportStart: dates.current.start, reportEnd: dates.current.end,
  } });
  screen('UpcomingBills').openBills({ date: '2026-12-23', nominalDate: '2026-12-22', bill: { plan: { id: 'streaming' } } });
  assert.deepEqual(routeActions.pop(), { pathname: '/(tabs)/bills', params: {
    fromOverview: 'calendar', billDay: '2026-12-23', billPlanId: 'streaming', billNominalDate: '2026-12-22',
  } });
  assert.equal(screen('CategoryChanges'), undefined);
  assert.equal(screen('DuplicateCharges'), undefined);
  assert.equal(screen('PurchaseComparisons'), undefined);

  model.duplicates = [{}];
  screen = render();
  const evidence = screen('DuplicateCharges');
  const control = { id: 'original-button' };
  evidence.registerEvidence('earlier-entry', control);
  evidence.openTransaction('earlier-id', 'earlier-entry', 'duplicates');
  assert.deepEqual(remembered, [['earlier-entry', 'duplicates']]);
  assert.deepEqual(routeActions, [{ pathname: '/transaction/[id]', params: { id: 'earlier-id' } }]);
  assert.equal(findEvidence('earlier-entry'), control);
});

test('Weekly review dismisses on an unhandled web Escape started in the active visit, even while reading', () => {
  const review = { currency: { chosen: null, options: [] }, dates, accessReady: false, checking: true,
    activity: { loading: true }, bills: { loading: true } };
  const screen = reviewScreen(review);
  assert.ok(screen.render()('Skeleton'));
  screen.focus();

  for (const [press, release] of [
    [{ key: 'Enter' }, { key: 'Enter' }],
    [{ handled: true }, {}],
    [{}, { handled: true }],
    [{ isComposing: true }, {}],
    [{}, { isComposing: true }],
    [{ keyCode: 229 }, {}],
    [{}, { keyCode: 229 }],
    [{ repeat: true }, {}],
  ]) {
    screen.key('keydown', press);
    screen.key('keyup', release);
    assert.deepEqual(screen.routeActions, []);
  }

  screen.key('keydown');
  screen.blur();
  assert.equal(screen.key('keyup').defaultPrevented, false);
  screen.focus();
  assert.equal(screen.key('keyup').defaultPrevented, false);
  assert.deepEqual(screen.routeActions, []);

  assert.equal(screen.key('keydown').defaultPrevented, false);
  assert.equal(screen.key('keyup').defaultPrevented, true);
  assert.equal(screen.key('keyup').defaultPrevented, false);
  assert.deepEqual(screen.routeActions, ['dismiss']);
  screen.blur();

  for (const platform of ['ios', 'android']) {
    const native = reviewScreen(review, platform);
    native.render();
    native.focus();
    native.key('keydown');
    assert.equal(native.key('keyup').defaultPrevented, false);
    assert.deepEqual(native.routeActions, []);
  }
});

test('Weekly review puts the Reports action beside the current dates and keeps prior retry separate', () => {
  const node = (type, props) => ({ type, props });
  const { WeeklyFlow, reviewDateLabel } = load('WeeklyReviewCards.tsx', {
    react: {}, 'react/jsx-runtime': { jsx: node, jsxs: node, Fragment: 'Fragment' },
    'react-native': { Pressable: 'Pressable', Text: 'Text', View: 'View' },
    '@mintea/core': { formatFullDate: (value) => value, formatShortDate: (value) => value.slice(5),
      formatMoney: (cents, { currency }) => `${currency} ${(cents / 100).toFixed(2)}` },
    '../../lib/theme': {}, '../../lib/useInlineFocus': {}, '../overview/MonthlyCards': { LeafContours: 'LeafContours' },
    '../SpendingTransactions': {}, '../ui': { DecorativeIcon: 'DecorativeIcon' },
  });
  const invoked = [];
  const current = { netCents: -1260, inflowCents: 0, outflowCents: 1260, entries: [{}] };
  const previous = { netCents: 7100, inflowCents: 7100, outflowCents: 0, entries: [{}] };
  const render = (comparison) => elements(WeeklyFlow({ model: { current, previous: comparison === 'ready' ? previous : null,
    compare: comparison === 'ready' }, currency: 'CAD', currentRange: dates.current, previousRange: dates.previous, comparison,
    retryComparison: () => invoked.push('prior'), openReport: () => invoked.push('report') }));
  const reportLabel = 'Open latest 7 days in Reports';
  for (const comparison of ['ready', 'unavailable']) {
    const nodes = render(comparison);
    const buttons = nodes.filter(({ type }) => type === 'Pressable');
    assert.equal(buttons.length, comparison === 'ready' ? 1 : 2);
    const action = buttons[0];
    assert.equal(action.props.children[0].props.children, reportLabel);
    assert.match(action.props.className, /min-h-\[44px\].*focus-visible:ring-2/);
    const actionRow = nodes.find(({ props }) => Array.isArray(props.children) && props.children.includes(action));
    assert.deepEqual(actionRow.props.children[0].props.children, [reviewDateLabel(dates.current), ' · ', 'CAD']);
    const prior = nodes.find(({ props }) => Array.isArray(props.children) && props.children[0] === 'Prior 7 days · ');
    assert.deepEqual(prior.props.children, ['Prior 7 days · ', reviewDateLabel(dates.previous)]);
    assert.ok(nodes.indexOf(action) < nodes.indexOf(prior));
    action.props.onPress();
    if (buttons[1]) {
      assert.equal(buttons[1].props.children.props.children, 'Retry prior activity');
      buttons[1].props.onPress();
    }
  }
  assert.deepEqual(invoked, ['report', 'report', 'prior']);
});

test('weekly bills labels unsettled charges separately and opens the chosen occurrence', () => {
  const node = (type, props) => ({ type, props });
  const opened = [];
  const { UpcomingBills } = load('WeeklyReviewCards.tsx', {
    react: { useState: (initial) => [initial] },
    'react/jsx-runtime': { jsx: node, jsxs: node, Fragment: 'Fragment' },
    'react-native': { Pressable: 'Pressable', Text: 'Text', View: 'View' },
    '@mintea/core': { formatFullDate: (value) => value, formatShortDate: (value) => value,
      formatMoney: (cents, { currency }) => `${currency} ${(cents / 100).toFixed(2)}` },
    '../../lib/theme': { useTheme: () => ({ colors: {} }) }, '../../lib/useInlineFocus': { useInlineFocus: () => ({ target() {} }) },
    '../overview/MonthlyCards': {},
    '../SpendingTransactions': {},
    '../ui': { Button: 'Button', Card: 'Card', IconBadge: 'IconBadge', Money: 'Money' },
  });
  const event = { bill: { id: 'streaming', name: 'Streaming', plan: { id: 'streaming' } },
    date: '2026-12-23', nominalDate: '2026-12-22', amountCents: 1500, hasPossibleMatch: true };
  const nodes = elements(UpcomingBills({ model: { events: [event], trackedCents: 0, possibleCents: 1500, estimatedCents: 0 },
    range: dates.upcoming, currency: 'CAD', openBills: (selected) => opened.push(selected) }));
  assert.ok(nodes.some(({ props }) => props.children === 'Check scheduled payments'));
  const charge = nodes.find(({ type }) => type === 'Pressable').props;
  assert.equal(charge.accessibilityLabel, 'Review Streaming on 2026-12-23, Possible payment, scheduled CAD 15.00');
  charge.onPress();
  assert.deepEqual(opened, [event]);
});

test('showing more weekly bills moves focus to the first added occurrence, including on the last page', () => {
  for (const os of ['web', 'ios']) {
    const events = Array.from({ length: 11 }, (_, index) => ({
      bill: { id: `bill-${index + 1}`, name: `Bill ${index + 1}` },
      date: '2026-12-23', nominalDate: '2026-12-23', amountCents: 1000,
    }));
    const slots = [];
    let index = 0;
    let effects = [];
    const focused = [];
    const opened = [];
    const document = { body: {}, visibilityState: 'visible', activeElement: null };
    const node = (type, props) => ({ type, props });
    const react = {
      useState(initial) {
        const slot = index++;
        slots[slot] ??= initial;
        return [slots[slot], (next) => { slots[slot] = typeof next === 'function' ? next(slots[slot]) : next; }];
      },
      useRef: (current) => slots[index++] ??= { current },
      useCallback: (callback) => callback,
      useEffect: (effect) => effects.push(effect),
    };
    const native = {
      Platform: { OS: os }, Pressable: 'Pressable', Text: 'Text', View: 'View',
      AccessibilityInfo: { sendAccessibilityEvent: (control, event) => focused.push([control.label, event]) },
    };
    const inlineFocus = load('../../lib/useInlineFocus.ts', { react, 'react-native': native }, { document });
    const { UpcomingBills } = load('WeeklyReviewCards.tsx', {
      react, 'react/jsx-runtime': { jsx: node, jsxs: node, Fragment: 'Fragment' }, 'react-native': native,
      '@mintea/core': { formatFullDate: (value) => value, formatShortDate: (value) => value, formatMoney: () => '$10.00' },
      '../../lib/useInlineFocus': inlineFocus, '../../lib/theme': {}, '../overview/MonthlyCards': {}, '../SpendingTransactions': {},
      '../ui': { Button: 'Button', Card: 'Card', IconBadge: 'IconBadge', Money: 'Money' },
    });
    function render() {
      index = 0;
      effects = [];
      const nodes = elements(UpcomingBills({ model: { events, trackedCents: 0, possibleCents: 0, estimatedCents: 11000 },
        range: dates.upcoming, currency: 'USD', openBills: (event) => opened.push(event) }));
      const rows = nodes.filter(({ type }) => type === 'Pressable').map(({ props }) => {
        const label = props.accessibilityLabel;
        props.ref?.({ label, focus: () => focused.push([label, 'focus']) });
        return props;
      });
      effects.forEach((effect) => effect());
      return { rows, more: nodes.find(({ props }) => props.label?.startsWith('Show '))?.props };
    }
    let page = render();
    assert.equal(page.rows.length, 5);
    assert.deepEqual(focused, []);
    document.activeElement = { label: page.more.label };
    page.more.onPress();
    page = render();
    assert.equal(page.rows.length, 10);
    assert.deepEqual(focused, [[page.rows[5].accessibilityLabel, 'focus']], os);
    document.activeElement = { label: page.more.label };
    page.more.onPress();
    document.activeElement = document.body;
    page = render();
    assert.equal(page.rows.length, 11);
    assert.equal(page.more, undefined);
    assert.deepEqual(focused.at(-1), [page.rows[10].accessibilityLabel, 'focus'], os);
    page.rows[10].onPress();
    assert.deepEqual(opened, [events[10]]);
  }
});

test('largest movements registers the exact split evidence row and a native fallback heading', () => {
  const node = (type, props) => ({ type, props });
  const modules = {
    react: { useState: (initial) => [initial], useRef: (current) => ({ current }), useLayoutEffect() {},
      createContext: (value) => ({ value }), useContext: ({ value }) => value },
    'react/jsx-runtime': { jsx: node, jsxs: node, Fragment: 'Fragment' },
    'react-native': { Pressable: 'Pressable', Text: 'Text', View: 'View', Platform: { OS: 'ios' } },
    '@mintea/core': { formatFullDate: (value) => value, formatShortDate: (value) => value, formatMoney: () => '$20.00' },
  };
  const { SpendingTransactions } = load('../SpendingTransactions.tsx', {
    ...modules,
    '../lib/routeModal': { useRouteModal: () => () => assert.fail('Weekly review owns transaction navigation') },
    '../lib/accountDisambiguation': {},
    '../lib/theme': { useTheme: () => ({ colors: {} }) },
    '@expo/vector-icons/Ionicons': 'Ionicons',
    './ui': { Money: 'Money' },
  });
  const { MajorMovements } = load('WeeklyReviewCards.tsx', {
    ...modules,
    '../../lib/theme': {}, '../../lib/useInlineFocus': {},
    '../overview/MonthlyCards': {},
    '../SpendingTransactions': { SpendingTransactions },
    '../ui': { Card: 'Card' },
  });
  const row = { id: 'split', parent_id: 'purchase', description: 'Market', amount_cents: -2000, currency: 'USD', date: dates.current.end };
  const registered = new Map();
  const opened = [];
  const nodes = elements(MajorMovements({
    model: { incoming: [], outgoing: [row] },
    idFor: (key) => `weekly-${key}`,
    registerEvidence: (key, control) => { if (control) registered.set(key, control); else registered.delete(key); },
    openTransaction: (...args) => opened.push(args),
  }));
  const { props: heading } = nodes.find(({ props }) => props.children === 'Largest movements');
  const list = nodes.find(({ type }) => type === SpendingTransactions);
  const { props: action } = elements(list.type(list.props)).find(({ type }) => type === 'Pressable');
  const headingControl = {};
  const rowControl = {};
  heading.ref(headingControl);
  action.ref(rowControl);
  assert.equal(action.nativeID, 'weekly-movements:split');
  action.onPress({});
  assert.deepEqual(opened, [['purchase', 'movements:split', 'movements']]);
  assert.equal(registered.get('movements:split'), rowControl);
  action.ref(null);
  assert.equal(registered.get('movements:split'), undefined);
  assert.equal(registered.get('movements'), headingControl);
});

function duplicateCard(os) {
  const charges = Array.from({ length: 4 }, (_, i) => ({
    match: 'merchant', entries: ['earlier', 'later'].map((date) => ({
      id: `${date}-${i}`, date, description: 'Coffee shop', amount_cents: -400, account: { name: 'Checking' },
    })),
  }));
  const slots = [];
  let at;
  let effects;
  let limit = 0;
  const opened = [];
  const focused = [];
  const registered = new Map();
  const document = { body: {} };
  document.activeElement = document.body;
  const node = (type, props) => ({ type, props });
  const { DuplicateCharges } = load('DuplicateCharges.tsx', {
    react: { useLayoutEffect: (effect) => effects.push(effect),
      useRef: (current) => slots[at++] ??= { current } },
    'react/jsx-runtime': { jsx: node, jsxs: node },
    'react-native': { Platform: { OS: os }, AccessibilityInfo: { sendAccessibilityEvent: ({ id }) => focused.push(id) },
      Text: 'Text', View: 'View', Pressable: 'Pressable' },
    '@mintea/core': { formatFullDate: (value) => value, formatMoney: (cents) => String(cents) },
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../ui': { Button: 'Button', Card: 'Card', DecorativeIcon: 'Icon', Money: 'Money' },
  }, { document });
  return {
    opened, focused, registered,
    render() {
      at = 0;
      effects = [];
      const nodes = elements(DuplicateCharges({ charges, currency: 'USD', limit, setLimit: (value) => { limit = value; },
        idFor: (key) => key, registerEvidence: (key, value) => registered.set(key, value),
        openTransaction: (...args) => opened.push(args) }));
      for (const { props } of nodes) {
        const id = props.nativeID ?? props.label;
        const control = { id, focus: () => focused.push(id) };
        if (typeof props.ref === 'function') props.ref(control);
        else if (props.ref) props.ref.current = control;
      }
      effects.forEach((effect) => effect());
      return (id) => nodes.find(({ props }) => props.nativeID === id || props.label === id)?.props;
    },
  };
}

test('duplicate pairs open exact entries and move focus to the new evidence when the final page opens', () => {
  for (const os of ['web', 'ios']) {
    const view = duplicateCard(os);
    let match = view.render();
    assert.equal(match('duplicates').accessibilityState.expanded, false);
    match('duplicates').onPress();
    match = view.render();
    assert.equal(match('duplicates').accessibilityState.expanded, true);
    assert.equal(match('duplicate:earlier-3:later-3:0'), undefined);
    match('duplicate:earlier-0:later-0:1').onPress();
    assert.deepEqual(view.opened, [['later-0', 'duplicate:earlier-0:later-0:1', 'duplicates']]);
    assert.equal(view.registered.get('duplicate:earlier-0:later-0:1').id, 'duplicate:earlier-0:later-0:1');
    match('Show more pairs').onPress();
    match = view.render();
    assert.equal(match('Show more pairs'), undefined);
    assert.deepEqual(view.focused, ['duplicate:earlier-3:later-3:0']);
  }
});
