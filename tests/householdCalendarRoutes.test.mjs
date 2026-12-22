import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import * as React from 'react';
import * as runtime from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

import * as budget from '../packages/core/src/domain/budget.ts';
import { tryToIsoDateInTimeZone } from '../packages/core/src/domain/dates.ts';

const require = createRequire(import.meta.url);
const { QueryClient, QueryObserver } = require('@tanstack/react-query');
const instant = new Date('2027-01-01T01:00:00Z');
const reader = { id: 'reader', household_id: 'home', timezone: 'America/Los_Angeles' };
const pass = ({ children }) => children;
const empty = () => null;
const noop = () => {};
const query = (name) => (...args) => ({ queryKey: [name, ...args] });

function screen(name) {
  let online = true;
  let budgetResults = {};
  const purchasePreviews = [];
  const purchaseReveals = [];
  const siblingKeys = [];
  let profile = { isPending: true };
  let viewer = reader.id;
  let retainedScope = null;
  const activities = [];
  const planMounts = [];
  const dates = [];
  const spending = [];
  const queries = [];
  const queryOptions = new Map();
  const plans = [];
  const currentProfile = () => ({ error: null, refetch: noop, dataUpdatedAt: 1, ...profile });
  const ui = {
    Screen: pass, Loading: ({ label }) => label, ErrorNotice: ({ message }) => message,
    Card: pass, Button: empty, IconButton: empty, IconBadge: empty, DecorativeIcon: empty, EmptyState: empty, Skeleton: empty,
  };
  const module = {
    'react/jsx-runtime': {
      ...runtime,
      jsxs(type, props, key) {
        const keys = props.children.flatMap((child) =>
          React.isValidElement(child) && child.key != null ? [child.key] : []);
        if (keys.length > 1) siblingKeys.push(keys);
        return runtime.jsxs(type, props, key);
      },
    },
    'react-native': { Text: pass, View: pass, Pressable: pass, ScrollView: pass, Platform: { OS: 'web' } },
    'react-native-safe-area-context': { SafeAreaView: pass },
    '@expo/vector-icons/Ionicons': { __esModule: true, default: empty },
    'expo-router': { useIsFocused: () => true, useFocusEffect: noop,
      useRouter: () => ({}), useLocalSearchParams: () => ({ section: 'cashflow' }) },
    '@tanstack/react-query': {
      onlineManager: { subscribe: () => noop, isOnline: () => online },
      useQueryClient: () => ({}), useMutation: () => ({}),
      useQuery(options) {
        const [key] = options.queryKey;
        queryOptions.set(key, options);
        if (key === 'profile') return currentProfile();
        if (options.enabled !== false) {
          queries.push(key);
          if (key === 'spending') options.queryFn();
        }
        return {
          isSuccess: true, dataUpdatedAt: 1, isFetchedAfterMount: true,
          data: key === 'spending' ? { rows: [], truncated: false } : key === 'cap' ? null : [],
          ...budgetResults[key],
        };
      },
    },
    '@mintea/core': {
      ...budget, profileQuery: () => query('profile')(),
      budgetMonthCapQuery: query('cap'), budgetPlansQuery: query('plans'), budgetIrregularTargetsQuery: query('targets'),
      categoryTreeQuery: query('categories'), queryKeys: { budgetSpending: (month) => ['spending', month] },
      formatShortDate: (date) => date,
      fetchBudgetSpending: (_, month, date, __, household) => spending.push({ month, date, household }),
    },
    '../../components/RequireAuth': { RequireAuth: pass },
    '../../components/ui': ui,
    '../../lib/auth': { useAuth: () => ({ client: {}, session: viewer ? { user: { id: viewer } } : null, mfaStatus: 'ready' }) },
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../../lib/breakpoints': { useBreakpoint: () => ({ width: 800 }) },
    '../../lib/formKeyboard': { formKeyboardDismissMode: () => 'none' },
    '../../lib/useReportingDate': {
      reportingProfileRefresh: (active) => active ? { refetchOnReconnect: 'always', refetchOnWindowFocus: 'always' } : {},
      useReportingDate(timezone) {
        const date = tryToIsoDateInTimeZone(instant, timezone);
        dates.push({ timezone, date });
        return date;
      },
    },
    '../../components/budget/BudgetMonthNavigation': { BudgetMonthNavigation: ({ month }) => `Budget month ${month}` },
    '../../components/budget/BudgetSummary': { BudgetSummary: empty },
    '../../components/budget/BudgetPlanToolbar': { BudgetPlanToolbar: empty },
    '../../components/budget/BudgetTools': {
      BudgetTools: (props) => { purchasePreviews.push(props); return null; },
    },
    '../../components/budget/BudgetWeeklyPace': { BudgetWeeklyPace: empty },
    '../../components/budget/budgetStarter': { showBudgetStarter: () => false },
    '../../components/budget/useBudgetReminderHandoff': { useBudgetReminderHandoff: noop },
    '../../components/budget/useBudgetDialogHandoff': { useBudgetDialogHandoff: () => ({}) },
    '../../components/planning/usePlanAccounts': {
      usePlanProfile: () => ({ userId: viewer, profile: currentProfile() }),
    },
    '../../components/planning/planNavigation': { initialGoalLocation: () => 'local' },
    '../../lib/retainedReview': { retainedReview: () => null },
    '../../lib/usePlanningWorkspace': { usePlanningWorkspace: () => ({
      localGoals: [], todayTimezone: 'UTC',
      sync: { goals: [], available: false, loading: true },
    }) },
    '../../components/planning/CashFlowWorkspace': {
      CashFlowWorkspace: ({ active, today, onRevealBudgetPurchase }) => {
        planMounts.push({ active, today });
        if (active) {
          plans.push(today);
          purchaseReveals.push(onRevealBudgetPurchase);
        }
        return `Plan starts ${today}`;
      },
    },
  };
  function load(file, resolve) {
    const source = readFileSync(new URL(`../apps/mintea/${file}.tsx`, import.meta.url), 'utf8');
    const { outputText } = ts.transpileModule(source, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS } });
    const exports = {};
    new Function('require', 'exports', outputText)(resolve, exports);
    return exports;
  }

  // Static rendering has no persistent React state. Model the gate's state and
  // record its actual Activity keys while allowing hidden children to render.
  function Activity({ mode, children }) {
    return React.createElement('div', { hidden: mode === 'hidden' }, children);
  }
  const instrumentedReact = {
    ...React, Activity,
    useState: () => [retainedScope, (next) => { retainedScope = next; }],
  };
  const instrumentedRuntime = {
    ...runtime,
    jsx(type, props, key) {
      if (type === Activity) activities.push({ key, mode: props.mode });
      return runtime.jsx(type, props, key);
    },
  };
  module['../../lib/householdCalendar'] = load('lib/householdCalendar', (key) =>
    key === 'react' ? instrumentedReact : key === 'react/jsx-runtime' ? instrumentedRuntime
      : key === '../components/ui' ? ui : require(key));
  const exports = load(`app/(tabs)/${name}`, (key) => module[key] ?? (key.startsWith('.') ? {} : require(key)));
  return {
    activities, dates, queries, queryOptions, spending, plans, planMounts, purchasePreviews, purchaseReveals, siblingKeys,
    setBudgetResults(results) { budgetResults = results; },
    setOnline(value) { online = value; },
    render(nextProfile = { isPending: true }, nextViewer = reader.id) {
      profile = nextProfile;
      viewer = nextViewer;
      return renderToStaticMarkup(React.createElement(exports.default));
    },
  };
}

test('Plan reveals only a connected Budget heading in its active scene', () => {
  const plan = screen('plan');
  plan.render({ isSuccess: true, data: reader });
  const reveal = plan.purchaseReveals.at(-1);
  const actions = [];
  const title = {
    isConnected: true, closest: () => null,
    focus: (options) => actions.push(['focus', options.preventScroll]),
    scrollIntoView: (options) => actions.push(['scroll', options.block]),
  };
  reveal(title, () => false);
  reveal({ ...title, isConnected: false }, () => true);
  reveal({ ...title, closest: () => ({ inert: true }) }, () => true);
  assert.deepEqual(actions, []);
  reveal(title, () => true);
  assert.deepEqual(actions, [['focus', true], ['scroll', 'center']]);
});

test('Budget waits for a verified calendar before rendering a month or starting its reads', () => {
  const budget = screen('budget');
  assert.match(budget.render(), /Checking your household calendar/);
  assert.match(budget.render({ isPaused: true, isPending: true }), /Reconnect to check your household calendar/);
  assert.match(budget.render({ isSuccess: true, isPlaceholderData: true, data: reader }), /Could not verify your household calendar/);
  assert.match(budget.render({ isSuccess: true, data: { ...reader, id: 'other' } }), /Could not verify your household calendar/);
  assert.match(budget.render({ isError: true, data: reader }), /Could not verify your household calendar/);
  assert.deepEqual(budget.dates, []);
  assert.deepEqual(budget.queries, []);

  assert.match(budget.render({ isSuccess: true, data: reader }), /Budget month 2026-12-01/);
  assert.deepEqual(budget.spending, [{ month: '2026-12-01', date: '2026-12-31', household: 'home' }]);
});

test('Plan mounts date-dependent workspaces only after verifying the household timezone', () => {
  const plan = screen('plan');
  assert.match(plan.render(), /Checking your household calendar/);
  assert.match(plan.render({ isPaused: true, isPending: true }), /Reconnect to check your household calendar/);
  assert.match(plan.render({ isSuccess: true, isPlaceholderData: true, data: reader }), /Could not verify your household calendar/);
  assert.match(plan.render({ isSuccess: true, data: { ...reader, id: 'other' } }), /Could not verify your household calendar/);
  assert.match(plan.render({ isError: true, data: reader }), /Could not verify your household calendar/);
  assert.deepEqual(plan.dates, []);
  assert.deepEqual(plan.plans, []);

  assert.match(plan.render({ isSuccess: true, isFetching: true, data: reader }), /Plan starts 2026-12-31/);
  assert.deepEqual(plan.dates, [{ timezone: 'America/Los_Angeles', date: '2026-12-31' }]);
});


for (const route of ['budget', 'plan']) {
  test(`${route} hides the same workspace on a failed refresh and restores its key after retry`, () => {
    const view = screen(route);
    const opened = { isSuccess: true, data: reader };
    view.render(opened);
    const [{ key }] = view.activities;
    const readCount = view.queries.length;
    const activePlanCount = view.plans.length;

    assert.match(view.render({ isError: true, isRefetchError: true, data: reader }), /Could not verify your household calendar/);
    assert.deepEqual(view.activities.at(-1), { key, mode: 'hidden' });
    assert.equal(view.queries.length, readCount);
    assert.equal(view.plans.length, activePlanCount);
    if (route === 'plan') assert.deepEqual(view.planMounts.at(-1), { active: false, today: '2026-12-31' });

    assert.match(view.render({ ...opened, isPaused: true }), /Reconnect to check your household calendar/);
    assert.deepEqual(view.activities.at(-1), { key, mode: 'hidden' });
    view.render(opened);
    assert.deepEqual(view.activities.at(-1), { key, mode: 'visible' });
  });

  test(`${route} discards its retained workspace when the reader or household changes`, () => {
    const view = screen(route);
    view.render({ isSuccess: true, data: reader });
    const [{ key }] = view.activities;

    view.render({ isError: true, isRefetchError: true, data: reader }, 'other');
    view.render({ isError: true, isRefetchError: true, data: reader });
    assert.equal(view.activities.length, 1);

    view.render({ isSuccess: true, data: { ...reader, household_id: 'other-home' } });
    assert.notEqual(view.activities.at(-1).key, key);
    assert.equal(view.activities.at(-1).mode, 'visible');
    const count = view.activities.length;

    view.render({ isSuccess: true, isPlaceholderData: true, data: reader });
    assert.equal(view.activities.length, count);
  });
}


test('the current month has distinct sibling identities for the summary and the purchase draft', () => {
  const view = screen('budget');
  view.render({ isSuccess: true, data: reader });
  assert.ok(view.siblingKeys.some((keys) => keys.filter((key) => key.includes('2026-12-01')).length >= 2));
  for (const keys of view.siblingKeys) assert.equal(new Set(keys).size, keys.length, keys.join(', '));
});

test('Budget withholds purchase inputs while account activity is incomplete, cached or being verified', () => {
  const view = screen('budget');
  const verified = { isSuccess: true, data: reader };
  view.render(verified);
  assert.deepEqual(view.purchasePreviews.at(-1).budget.activity, []);
  assert.equal(view.purchasePreviews.at(-1).budget.month, '2026-12-01');
  for (const results of [
    { spending: { isFetchedAfterMount: false, isStale: true } },
    { spending: { data: { rows: [], truncated: true } } },
    { spending: { isFetching: true } },
    { spending: { isPlaceholderData: true } },
    { targets: { isSuccess: false, isError: true, error: new Error('Unavailable') } },
  ]) {
    view.setBudgetResults(results);
    view.render(verified);
    assert.equal(view.purchasePreviews.at(-1).budget, null);
  }
  view.setBudgetResults({});
  view.setOnline(false);
  view.render(verified);
  assert.equal(view.purchasePreviews.at(-1).budget, null);
  view.setOnline(true);
  view.render({ isError: true, isRefetchError: true, data: reader });
  assert.equal(view.purchasePreviews.at(-1).budget, null);
});

test('current Budget reads reverify even a fresh cache after reconnect or scene resumption', () => {
  const view = screen('budget');
  view.render({ isSuccess: true, data: reader });
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, refetchOnWindowFocus: false } } });
  for (const name of ['profile', 'categories', 'plans', 'cap', 'targets', 'spending']) {
    const options = view.queryOptions.get(name);
    client.setQueryData(options.queryKey, []);
    const observer = new QueryObserver(client, { ...options, _optimisticResults: 'optimistic' });
    assert.equal(observer.getCurrentResult().isStale, false, name);
    assert.equal(observer.shouldFetchOnReconnect(), true, name);
    assert.equal(observer.shouldFetchOnWindowFocus(), true, name);
    assert.equal(observer.getOptimisticResult(observer.options).isFetching, true, name);
  }
  client.clear();
});
