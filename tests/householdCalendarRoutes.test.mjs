import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import * as React from 'react';
import * as runtime from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

import * as budget from '../packages/core/src/domain/budget.ts';
import { tryToIsoDateInTimeZone } from '../packages/core/src/domain/dates.ts';
import { formatMoney } from '../packages/core/src/domain/money.ts';
import { budgetMonthFromLink } from '../apps/mintea/lib/authFlow.ts';
import { showBudgetStarter } from '../apps/mintea/components/budget/budgetStarter.ts';
import { withRequestDeadline } from '../apps/mintea/lib/requestDeadline.ts';

const require = createRequire(import.meta.url);
const { QueryClient, QueryObserver } = require('@tanstack/react-query');
const instant = new Date('2027-01-01T01:00:00Z');
const reader = { id: 'reader', household_id: 'home', timezone: 'America/Los_Angeles' };
const pass = ({ children }) => children;
const empty = () => null;
const noop = () => {};
const query = (name) => (...args) => ({ queryKey: [name, ...args] });
const sameDeps = (left, right) => left.length === right.length && left.every((dep, i) => Object.is(dep, right[i]));

function screen(name, limitStore, platform = 'web') {
  let online = true;
  let focused = true;
  let width = 800;
  let observedInstant = instant;
  let params = { section: 'cashflow' };
  const paramChanges = [];
  const navigation = { setParams(change) { paramChanges.push(change); params = { ...params, ...change }; } };
  let budgetResults = {};
  let planningWorkspace = { localGoals: [], todayTimezone: 'UTC', sync: { goals: [], available: false, loading: true } };
  const purchasePreviews = [];
  const purchaseReveals = [];
  const siblingKeys = [];
  let profile = { isPending: true };
  let viewer = reader.id;
  let retainedScope = null;
  const activities = [];
  const planMounts = [];
  const planReturns = [];
  const focusEffects = [];
  const focusedControls = [];
  const cashFlowTab = {};
  const frames = new Map();
  let frameId = 0;
  const dates = [];
  const spending = [];
  const queries = [];
  const queryOptions = new Map();
  const plans = [];
  const reminders = [];
  const state = [];
  const effects = [];
  const layouts = new Map();
  const nextLayouts = new Map();
  const limitControls = new Map();
  const focusEvents = [];
  const document = Object.assign(new EventTarget(), { body: {}, activeElement: null, visibilityState: 'visible' });
  const appStateListeners = new Set();
  const appState = { currentState: 'active', addEventListener(_event, listener) {
    appStateListeners.add(listener);
    return { remove: () => appStateListeners.delete(listener) };
  } };
  let mountedControls = new Map();
  let nextControls = new Map();
  document.activeElement = document.body;
  let slot;
  const currentProfile = () => ({ error: null, refetch: noop, dataUpdatedAt: 1, ...profile });
  function recordControl(label, props) {
    limitControls.set(label, props);
    if (!limitStore) return;
    const node = mountedControls.get(label)?.node ?? {
      label,
      focus() {
        document.activeElement = node;
        focusEvents.push(label);
      },
    };
    nextControls.set(label, { node, ref: props.ref });
  }
  const ui = {
    Screen: ({ header, children }) => React.createElement(React.Fragment, null, header, children),
    PageHeader: ({ title, action }) => React.createElement('header', null, title, action),
    Loading: ({ label }) => label, ErrorNotice: ({ message }) => message,
    Card: pass, Button: (props) => { recordControl(props.label, props); return null; },
    Field: (props) => { recordControl(props.label, props); return null; },
    IconButton: empty, IconBadge: empty, DecorativeIcon: empty, EmptyState: empty, Money: empty, SegmentedControl: empty, Skeleton: empty,
  };
  const module = {
    '../../lib/authFlow': { budgetMonthFromLink },
    ...(limitStore ? { react: {
      ...React,
      useCallback(callback, deps) {
        const index = slot++;
        const previous = state[index];
        if (previous && sameDeps(previous.deps, deps)) return previous.callback;
        state[index] = { callback, deps };
        return callback;
      },
      useEffect(effect) { effects.push(effect); },
      useLayoutEffect(effect, deps) { nextLayouts.set(slot++, { effect, deps }); },
      useRef(initial) {
        const index = slot++;
        return state[index] ??= { current: initial };
      },
      useState(initial) {
        const index = slot++;
        if (!(index in state)) state[index] = typeof initial === 'function' ? initial() : initial;
        return [state[index], (next) => { state[index] = typeof next === 'function' ? next(state[index]) : next; }];
      },
    } } : {}),
    'react/jsx-runtime': {
      ...runtime,
      jsxs(type, props, key) {
        function recordKeys(children) {
          const keys = [];
          for (const child of children) {
            if (Array.isArray(child)) recordKeys(child);
            else if (React.isValidElement(child) && child.key != null) keys.push(child.key);
          }
          if (keys.length) siblingKeys.push(keys);
        }
        recordKeys(props.children);
        return runtime.jsxs(type, props, key);
      },
    },
    'react-native': {
      Text: (props) => {
        if (props.accessibilityRole === 'header' && props.tabIndex === -1 && typeof props.ref === 'function') {
          recordControl('carry-forward review', props);
        }
        return props.children;
      },
      View: pass, ScrollView: pass, Platform: { OS: platform }, AppState: appState,
      AccessibilityInfo: { sendAccessibilityEvent: (node, event) => { focusEvents.push([node.label, event]); } },
      Pressable: (props) => {
        if (props.accessibilityLabel === 'Cash flow' && props.ref) props.ref.current = cashFlowTab;
        return props.children;
      },
    },
    'react-native-safe-area-context': { SafeAreaView: pass },
    '@expo/vector-icons/Ionicons': { __esModule: true, default: empty },
    'expo-router': { useIsFocused: () => focused, usePathname: () => `/${name}`, useFocusEffect: (effect) => { focusEffects.push(effect); },
      useRouter: () => navigation, useLocalSearchParams: () => params, useNavigation: () => navigation },
    '@tanstack/react-query': {
      onlineManager: { subscribe: () => noop, isOnline: () => online },
      useQueryClient: () => limitStore ?? {},
      useMutation(options) {
        if (!limitStore) return {};
        return { async mutate(input) {
          try {
            const result = await options.mutationFn(input);
            await options.onSuccess?.(result, input);
          } catch (error) { await options.onError?.(error, input); }
        } };
      },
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
      budgetPlansQuery: (_, month, household) => query('plans')(month, household),
      budgetMonthCapQuery: query('cap'), budgetIrregularTargetsQuery: query('targets'),
      categoryTreeQuery: () => ({ queryKey: ['categories', 'tree'] }), queryKeys: { categories: ['categories'], budgetSpending: (month) => ['spending', month], budgetPlans: (month) => ['plans', month] },
      formatMoney, formatShortDate: (date) => date,
      saveBudgetPlan: (_, input) => limitStore.save(input),
      deleteBudgetPlan: (_, id, revision) => limitStore.remove(id, revision),
      updateCategory: (_, id, patch, revision, signal) => limitStore.saveCarry(id, patch, revision, signal),
      fetchBudgetSpending: (_, month, date, __, household) => spending.push({ month, date, household }),
    },
    '../../components/RequireAuth': { RequireAuth: pass },
    '../../components/AppNavigation': { ProfileShortcut: ({ placement, current }) => width < 768 && viewer
      ? React.createElement('a', { 'data-profile': current, 'data-placement': placement }, 'Profile') : null },
    '../../components/ui': ui,
    '../../lib/auth': { useAuth: () => {
      const expected = viewer;
      return { client: {}, session: viewer ? { user: { id: viewer } } : null, mfaStatus: 'ready',
        isCurrentSession: () => expected === viewer };
    } },
    '../../lib/requestDeadline': { withRequestDeadline },
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../../lib/modalRouteFocus': { focusReturnedControl: ({ opener }) => { focusedControls.push(opener); } },
    '../../lib/breakpoints': { useBreakpoint: () => ({ width, isCompact: width < 768 }) },
    '../../lib/formKeyboard': { formKeyboardDismissMode: () => 'none', decimalFormAmount: (value) => value },
    '../../lib/useReportingDate': {
      reportingProfileRefresh: (active) => active ? { refetchOnReconnect: 'always', refetchOnWindowFocus: 'always' } : {},
      useReportingDate(timezone) {
        const date = tryToIsoDateInTimeZone(observedInstant, timezone);
        dates.push({ timezone, date });
        return date;
      },
    },
    '../../components/budget/BudgetMonthNavigation': {
      BudgetMonthNavigation: (props) => { limitControls.set('month navigation', props); return `Budget month ${props.month}`; },
      budgetMonthLabel: (month) => month,
    },
    '../../components/budget/BudgetSummary': {
      BudgetSummary: (props) => { limitControls.set('budget summary', props); return null; },
    },
    '../../components/budget/BudgetCategoryPicker': {
      BudgetCategoryPicker: (props) => { limitControls.set('category picker', props); return null; },
    },
    '../../components/budget/BudgetPlanToolbar': { BudgetPlanToolbar: empty },
    '../../components/budget/BudgetTools': {
      BudgetTools: (props) => { purchasePreviews.push(props); return null; },
    },
    '../../components/budget/BudgetWeeklyPace': { BudgetWeeklyPace: empty },
    '../../components/budget/BudgetIrregularTargets': { BudgetIrregularTargets: (props) => { limitControls.set('targets', props); return null; } },
    '../../components/budget/BudgetSpendingRow': {
      BudgetSpendingRow: (props) => { limitControls.set(props.label, props); return null; },
    },
    '../../components/budget/BudgetDialog': { BudgetDialog: (props) => {
      limitControls.set('dialog', props);
      return props.visible === false ? null : props.children;
    } },
    '../../components/budget/BudgetCapEditor': { BudgetCapEditor: (props) => { limitControls.set('cap editor', props); return 'Set an overall spending cap'; } },
    '../../components/Switch': { Switch: empty },
    '../../components/DialogFocusReturn': { DialogFocusReturn: (props) => { limitControls.set('dialog focus return', props); return null; } },
    '../../components/budget/budgetStarter': { showBudgetStarter },
    '../../components/budget/useBudgetReminderHandoff': { useBudgetReminderHandoff: (props) => reminders.push(props) },
    '../../components/budget/useBudgetDialogHandoff': { useBudgetDialogHandoff: () => ({ handoff: (_, open) => open() }) },
    '../../components/planning/usePlanAccounts': {
      usePlanProfile: () => ({ userId: viewer, profile: currentProfile() }),
    },
    '../../components/planning/planNavigation': { initialGoalLocation: ({ selected }) => selected ?? 'local' },
    '../../components/planning/SavingsGoals': { SavingsGoals: (props) => { limitControls.set(props.synced ? 'synced goals' : 'local goals', props); return null; } },
    '../../components/planning/FamilySavingsGoals': { FamilySavingsGoals: ({ householdId }) => `Family goals for ${householdId}` },
    '../../lib/retainedReview': { retainedReview: () => null },
    '../../lib/usePlanningWorkspace': { usePlanningWorkspace: () => planningWorkspace, MAX_LOCAL_GOALS: 5 },
    '../../components/planning/CashFlowWorkspace': {
      CashFlowWorkspace: ({ active, today, onRevealBudgetPurchase, returnFromOverdueBill }) => {
        planMounts.push({ active, today });
        if (active && returnFromOverdueBill) planReturns.push(today);
        if (active) {
          plans.push(today);
          purchaseReveals.push(onRevealBudgetPurchase);
        }
        return `Plan starts ${today}`;
      },
    },
  };
  function load(file, resolve, extension = 'tsx') {
    const source = readFileSync(new URL(`../apps/mintea/${file}.${extension}`, import.meta.url), 'utf8');
    const { outputText } = ts.transpileModule(source, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS } });
    const exports = {};
    new Function('require', 'exports', 'requestAnimationFrame', 'cancelAnimationFrame', 'document', outputText)(
      resolve, exports, (callback) => { frames.set(++frameId, callback); return frameId; }, (id) => frames.delete(id), document,
    );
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
    ...(limitStore ? { useLayoutEffect(effect) { effect(); } } : {}),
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
  if (name === 'budget') {
    module['../../lib/useInlineFocus'] = load('lib/useInlineFocus', (key) => module[key] ?? require(key), 'ts');
  }
  if (name === 'budget' && limitStore) {
    module['../../components/budget/BudgetLimitDialog'] = load('components/budget/BudgetLimitDialog', (key) =>
      key === './BudgetDialog' ? module['../../components/budget/BudgetDialog']
        : key === '../ui' ? ui
          : key === '../../lib/useWebDraftReloadGuard' ? { useWebDraftReloadGuard: noop }
            : key === '../../lib/transactionEditorExit' ? {} : module[key] ?? require(key));
  }
  const exports = load(`app/(tabs)/${name}`, (key) => module[key] ?? (key.startsWith('.') ? {} : require(key)));
  return {
    activities, dates, queries, queryOptions, spending, plans, planMounts, purchasePreviews, purchaseReveals, siblingKeys, limitControls,
    paramChanges, reminders, planReturns, focusedControls, cashFlowTab, focusEvents,
    focus() { return focusEffects.map((effect) => effect()).filter(Boolean); },
    focusControl(label) { mountedControls.get(label).node.focus(); },
    activeControl() { return document.activeElement.label; },
    flushFrames() { for (const callback of frames.values()) callback(); frames.clear(); },
    setParams(value) { params = value; },
    setInstant(value) { observedInstant = new Date(value); },
    setBudgetResults(results) { budgetResults = results; },
    setPlanningWorkspace(workspace) { planningWorkspace = workspace; },
    setOnline(value) { online = value; },
    setFocused(value) { focused = value; },
    setVisible(value) {
      document.visibilityState = value ? 'visible' : 'hidden';
      document.dispatchEvent(new Event('visibilitychange'));
      appState.currentState = value ? 'active' : 'background';
      for (const listener of appStateListeners) listener(appState.currentState);
    },
    disconnectLayouts() {
      const disconnected = [...layouts];
      layouts.clear();
      for (const [, { cleanup }] of disconnected) cleanup?.();
      return () => {
        for (const [index, { effect, deps }] of disconnected) layouts.set(index, { effect, deps, cleanup: effect() });
      };
    },
    setWidth(value) { width = value; },
    invalidateSession() { viewer = null; },
    render(nextProfile = { isPending: true }, nextViewer = reader.id) {
      slot = 0;
      limitControls.clear();
      focusEffects.length = 0;
      profile = nextProfile;
      viewer = nextViewer;
      const html = renderToStaticMarkup(React.createElement(exports.default));
      for (const [label, { node, ref }] of mountedControls) {
        if (!nextControls.has(label) && document.activeElement === node) document.activeElement = document.body;
        if (typeof ref === 'function') ref(null);
      }
      mountedControls = nextControls;
      nextControls = new Map();
      for (const { node, ref } of mountedControls.values()) {
        if (typeof ref === 'function') ref(node);
      }
      for (const [index, previous] of layouts) {
        const next = nextLayouts.get(index);
        if (next && sameDeps(previous.deps, next.deps)) {
          nextLayouts.delete(index);
        } else {
          previous.cleanup?.();
          layouts.delete(index);
        }
      }
      for (const [index, { effect, deps }] of nextLayouts) layouts.set(index, { effect, deps, cleanup: effect() });
      nextLayouts.clear();
      for (const effect of effects.splice(0)) effect();
      return html;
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

test('Plan keeps bank transfers and contribution review distinct from the test-only savings route', () => {
  const plan = screen('plan');
  const profile = { isSuccess: true, data: reader };
  plan.setParams({ section: 'goals', goalLocation: 'synced', task: 'automated-savings' });
  const sandbox = plan.render(profile);
  assert.match(sandbox, /Test savings transfers.*Review existing test schedules.*New Dwolla Sandbox transfers are paused.*simulator uses fictional funds/);
  plan.limitControls.get('Plan recurring savings').onPress();
  assert.deepEqual(plan.paramChanges.at(-1), { task: 'recurring-contributions' });
  const ordinary = plan.render(profile);
  assert.match(ordinary, /Plan recurring savings.*bank’s app or website.*Set up recurring contributions.*Manage plan.*Review due contribution.*Transfer receipts/);
  assert.doesNotMatch(ordinary, /Dwolla Sandbox|Test savings transfers/);
  plan.setParams({ section: 'goals', goalLocation: 'local' });
  assert.doesNotMatch(plan.render(profile), /Plan recurring savings|Test savings transfers/);
});

test('Plan keeps the offline Local workspace separate from unverified Synced and Family goals', () => {
  const view = screen('plan');
  const verified = { isSuccess: true, data: reader };
  const localGoal = { id: 'local', name: 'What I saved on this device' };
  const syncedGoal = { id: 'synced', name: 'Previously synced goal' };
  view.setPlanningWorkspace({ data: { remember: true, goals: [localGoal] }, localGoals: [localGoal],
    sync: { goals: [syncedGoal], available: true, scope: `${reader.id}:${reader.household_id}` } });
  view.setParams({ section: 'goals', goalLocation: 'synced' });
  view.setOnline(false);
  assert.match(view.render(verified), /Connect to verify synced goals and linked balances/);
  assert.equal(view.limitControls.get('synced goals').visible, false);
  assert.equal(view.limitControls.get('local goals').active, false);
  view.limitControls.get('Open local goals').onPress();
  view.render(verified);
  assert.deepEqual(view.paramChanges.at(-1), { goalLocation: 'local' });
  assert.equal(view.limitControls.get('local goals').active, true);
  assert.deepEqual(view.limitControls.get('local goals').goals, [localGoal]);
  assert.equal(view.limitControls.get('local goals').storageLabel, 'Saved on this device');
  assert.equal(view.limitControls.get('synced goals').active, false);

  view.setParams({ section: 'goals', goalLocation: 'family' });
  assert.match(view.render(verified), /Family goals for home/);
  assert.equal(view.limitControls.get('local goals').active, false);
  assert.equal(view.limitControls.get('synced goals').active, false);
  view.setParams({ section: 'cashflow', goalLocation: 'local' });
  assert.match(view.render(verified), /Plan starts 2026-12-31/);
  assert.notEqual(view.limitControls.get('local goals')?.active, true);
});

test('Plan opened from deletion review requires confirmation before turning off device saving', () => {
  const view = screen('plan', {}, 'ios');
  view.setWidth(320);
  view.setParams({ section: 'goals', goalLocation: 'local', fromDeletionReview: '1' });
  const verified = { isSuccess: true, data: reader };
  const localGoal = { id: 'local', name: 'Emergency fund' };
  const saved = { remember: true, goals: [localGoal], scenarios: [{ id: 'scenario' }] };
  const writes = [];
  const workspace = {
    data: saved, canRemember: true, localGoals: saved.goals, sync: { goals: [] },
    async update(change) {
      workspace.data = change(workspace.data);
      writes.push(workspace.data);
    },
  };
  view.setPlanningWorkspace(workspace);
  view.render(verified);
  view.limitControls.get('Turn off device saving').onPress();
  const review = view.render(verified);
  assert.equal(view.limitControls.get('dialog').title, 'Turn off device saving?');
  assert.match(review, /removes the saved copies of your local goals and kept cash flow scenarios.*until this session ends/);
  assert.match(view.limitControls.get('Remove device copies').accessibilityHint,
    /Local goals and kept cash flow scenarios will stop being saved on this device/);
  assert.deepEqual(writes, []);

  const canceled = view.limitControls.get('Remove device copies').onPress;
  view.limitControls.get('Keep saving').onPress();
  canceled();
  view.render(verified);
  assert.equal(view.limitControls.has('Remove device copies'), false);
  assert.deepEqual(writes, []);

  view.limitControls.get('Turn off device saving').onPress();
  view.render(verified);
  const blurred = view.limitControls.get('Remove device copies').onPress;
  view.setFocused(false);
  view.render(verified);
  view.setFocused(true);
  view.render(verified);
  assert.equal(view.limitControls.has('Remove device copies'), false);
  assert.deepEqual(writes, []);

  view.setParams({ section: 'cashflow' });
  view.render(verified);
  view.limitControls.get('Turn off device saving').onPress();
  view.render(verified);
  blurred();
  canceled();
  assert.deepEqual(writes, []);
  const confirm = view.limitControls.get('Remove device copies').onPress;
  confirm();
  confirm();
  assert.deepEqual(writes, [{ ...saved, remember: false }]);
  assert.match(view.render(verified), /Local plans stay in this session/);
  assert.equal(view.limitControls.has('Save on this device'), true);
});

test('device saving requires the originating sign-in both on press and when the queued operation starts', async () => {
  for (const remember of [true, false]) {
    for (const queued of [true, false]) {
      const view = screen('plan', {}, 'ios');
      const saved = { remember, goals: [{ id: 'local' }], scenarios: [{ id: 'scenario' }] };
      const release = Promise.withResolvers();
      const updates = [];
      const workspace = {
        data: saved, localGoals: saved.goals, canRemember: true, sync: { goals: [] },
        update(change) {
          const task = release.promise.then(() => { workspace.data = change(workspace.data); });
          updates.push(task);
          return task;
        },
      };
      const verified = { isSuccess: true, data: reader };
      view.setPlanningWorkspace(workspace);
      view.render(verified);
      if (remember) {
        view.limitControls.get('Turn off device saving').onPress();
        view.render(verified);
      }
      const press = view.limitControls.get(remember ? 'Remove device copies' : 'Save on this device').onPress;
      if (!queued) view.invalidateSession();
      press();
      assert.equal(updates.length, queued ? 1 : 0);
      if (queued) view.invalidateSession();
      release.resolve();
      if (queued) await assert.rejects(updates[0], /sign-in changed/);
      assert.equal(workspace.data, saved);
    }
  }
});

test('a deferred device-copy removal preserves saving if local goals or kept scenarios changed after confirmation', async () => {
  for (const collection of ['goals', 'scenarios']) {
    const view = screen('plan', {}, 'ios');
    const verified = { isSuccess: true, data: reader };
    const saved = { remember: true, goals: [{ id: 'local' }], scenarios: [{ id: 'scenario' }] };
    const release = Promise.withResolvers();
    const updates = [];
    const workspace = {
      data: saved, localGoals: saved.goals, canRemember: true, sync: { goals: [] },
      update(change) {
        const operation = release.promise.then(() => { workspace.data = change(workspace.data); });
        updates.push(operation);
        return operation;
      },
    };
    view.setPlanningWorkspace(workspace);
    view.render(verified);
    view.limitControls.get('Turn off device saving').onPress();
    view.render(verified);
    view.limitControls.get('Remove device copies').onPress();
    assert.equal(updates.length, 1);

    const changed = { ...saved, [collection]: [...saved[collection], { id: `new-${collection}` }] };
    workspace.data = changed;
    workspace.localGoals = changed.goals;
    release.resolve();
    await assert.rejects(updates[0], /Your plans changed\. Review device saving again\./);

    assert.equal(workspace.data, changed);
    assert.match(view.render(verified), /Local goals and kept scenarios are stored securely on this device/);
    assert.equal(view.limitControls.has('Turn off device saving'), true);
    assert.equal(view.limitControls.has('Remove device copies'), false);
  }
});

test('retained device-copy reviews cannot confirm or cancel after effects reconnect or the app hides', () => {
  for (const [platform, interruption] of [['ios', 'disconnect'], ['ios', 'hide'], ['web', 'disconnect'], ['web', 'hide']]) {
    const view = screen('plan', {}, platform);
    const verified = { isSuccess: true, data: reader };
    const saved = { remember: true, goals: [{ id: 'local' }], scenarios: [{ id: 'scenario' }] };
    const writes = [];
    const workspace = {
      data: saved, localGoals: saved.goals, canRemember: true, sync: { goals: [] },
      async update(change) {
        workspace.data = change(workspace.data);
        writes.push(workspace.data);
      },
    };
    view.setPlanningWorkspace(workspace);
    view.render(verified);
    view.limitControls.get('Turn off device saving').onPress();
    view.render(verified);
    const staleConfirm = view.limitControls.get('Remove device copies').onPress;
    const staleCancel = view.limitControls.get('Keep saving').onPress;
    const staleDismiss = view.limitControls.get('dialog').close;

    if (interruption === 'disconnect') {
      const reconnect = view.disconnectLayouts();
      staleConfirm();
      reconnect();
    } else {
      view.setVisible(false);
      staleConfirm();
      view.setVisible(true);
    }
    staleConfirm();
    assert.deepEqual(writes, [], `${platform}: ${interruption}`);
    view.render(verified);
    assert.equal(view.limitControls.has('Remove device copies'), false);

    view.limitControls.get('Turn off device saving').onPress();
    view.render(verified);
    staleConfirm();
    staleCancel();
    staleDismiss();
    assert.deepEqual(writes, []);
    view.render(verified);
    view.limitControls.get('Remove device copies').onPress();
    assert.deepEqual(writes, [{ ...saved, remember: false }]);
  }
});

test('an overdue-bill return focuses Cash flow once the reporting calendar is verified', () => {
  const plan = screen('plan');
  const current = { isSuccess: true, data: reader };
  plan.setParams({ section: 'cashflow', task: 'overdue-bill-return' });
  plan.render({ isSuccess: true, data: { ...reader, id: 'previous-reader' } });
  plan.focus();
  plan.flushFrames();
  assert.deepEqual(plan.planReturns, []);
  assert.deepEqual(plan.focusedControls, []);

  plan.render(current);
  assert.deepEqual(plan.planReturns, ['2026-12-31']);
  const cleanups = plan.focus();
  cleanups.forEach((cancel) => cancel());
  plan.flushFrames();
  assert.deepEqual(plan.focusedControls, []);

  plan.focus();
  plan.flushFrames();
  assert.deepEqual(plan.focusedControls, [plan.cashFlowTab]);
  assert.deepEqual(plan.paramChanges, [{ task: undefined }]);
  plan.render(current);
  plan.focus();
  plan.flushFrames();
  assert.equal(plan.focusedControls.length, 1);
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
  test(`${route} keeps Profile visible while a phone checks or recovers its calendar`, () => {
    const view = screen(route);
    const title = route === 'budget' ? 'Budget' : 'Plan';
    const profileLink = `<a data-profile="${route}" data-placement="header">Profile</a>`;
    const pending = { isPending: true };
    const opened = { isSuccess: true, data: reader };
    const failedRefresh = { isError: true, isRefetchError: true, data: reader };
    const fallbackHeader = `<header>${title}${profileLink}</header>`;

    view.setWidth(390);
    for (const result of [pending, { ...pending, isPaused: true }, { isError: true }]) {
      const markup = view.render(result);
      assert.ok(markup.includes(fallbackHeader));
      assert.equal(markup.split(profileLink).length - 1, 1);
    }
    assert.doesNotMatch(view.render(pending, null), /data-profile/);

    const ready = view.render(opened);
    assert.equal(ready.includes(fallbackHeader), false);
    assert.equal(ready.split(profileLink).length - 1, 1);
    const covered = view.render(failedRefresh);
    assert.ok(covered.includes('<div hidden="">'));
    assert.ok(covered.includes(`</div>${fallbackHeader}`));

    view.setWidth(1024);
    assert.doesNotMatch(view.render(failedRefresh), /data-profile|<header>/);
    assert.doesNotMatch(view.render(opened), /data-profile|<header>/);
  });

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


test('the current purchase draft keeps its identity when the plan moves ahead of it on a phone', () => {
  const view = screen('budget');
  for (const width of [1024, 390, 768]) {
    view.setWidth(width);
    view.siblingKeys.length = 0;
    view.render({ isSuccess: true, data: reader });
    const purchase = 'purchase:2026-12-01';
    assert.ok(view.siblingKeys.flat().includes('summary:2026-12-01'));
    assert.deepEqual(view.siblingKeys.find((keys) => keys.includes(purchase)),
      width < 768 ? ['budget-plan', purchase] : [purchase, 'budget-plan']);
    for (const keys of view.siblingKeys) assert.equal(new Set(keys).size, keys.length, keys.join(', '));
  }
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

function sharedLimitFixture({ newLimit = false, platform = 'web' } = {}) {
  const month = '2026-11-01';
  const category = { id: 'groceries', name: 'Groceries', system_key: null, exclude_from_budget: false,
    household_id: reader.household_id, rollover_enabled: false, updated_at: 'original-category' };
  const plan = { id: 'plan', month, household_id: reader.household_id, category_id: category.id,
    planned_cents: 1200, bucket_type: 'flexible', updated_at: 'original' };
  const changed = () => new Error('This limit changed. Close the editor and open the latest plan.');
  const writes = [];
  const carryWrites = [];
  const reads = [];
  const invalidations = [];
  let current = newLimit ? null : plan;
  let currentCategory = category;
  const categoryTree = (item) => [{ id: 'food', name: 'Food', household_id: reader.household_id, type: 'expense', categories: [item] }];
  let readError = false;
  let loseCarryReply = false;
  let heldCarryReply;
  const results = {
    plans: { data: newLimit ? [] : [plan] },
    budget: { data: new Map() },
    categories: { data: categoryTree(category) },
  };
  const view = screen('budget', {
    async invalidateQueries({ queryKey }) { invalidations.push(queryKey); },
    async fetchQuery({ queryKey }) {
      reads.push(queryKey);
      if (readError) throw new Error('Network unavailable');
      if (queryKey[0] === 'categories') {
        const tree = categoryTree(currentCategory);
        results.categories = { data: tree };
        return tree;
      }
      return current ? [current] : [];
    },
    async save(input) {
      writes.push(input);
      if (input.expectedPlan?.updated_at !== current?.updated_at) throw changed();
    },
    setQueryData(key, update) {
      assert.deepEqual(key, ['categories', 'tree']);
      results.categories = { data: update(results.categories.data) };
    },
    async saveCarry(id, patch, revision, signal) {
      assert.equal(signal.aborted, false);
      carryWrites.push({ id, patch, revision });
      if (revision !== currentCategory.updated_at) throw changed();
      currentCategory = { ...currentCategory, ...patch, updated_at: 'saved-category' };
      if (heldCarryReply) await heldCarryReply;
      if (loseCarryReply) throw new Error('Lost response');
      return currentCategory;
    },
    async remove(id, revision) {
      writes.push({ id, revision });
      if (revision !== current?.updated_at) throw changed();
    },
  }, platform);
  const control = (label) => view.limitControls.get(label);
  const render = () => view.render({ isSuccess: true, data: reader });
  view.setBudgetResults(results);
  render();
  control('month navigation').onPick(month);
  render();
  if (newLimit) {
    control('budget summary').onAdd();
    render();
    control('category picker').select(category);
  } else control(category.name).onEdit();
  render();
  return { month, plan, writes, carryWrites, reads, invalidations, control, render, view,
    changePlan(value) { current = value; },
    changeCategory(patch) { currentCategory = { ...currentCategory, ...patch }; },
    failReads(value) { readError = value; },
    holdCarryReply(promise) { heldCarryReply = promise; },
    loseCarryReply() { loseCarryReply = true; },
  };
}

test('Budget keeps a historical limit draft and requires a fresh revision after a shared edit', async () => {
  const view = sharedLimitFixture();
  const { plan, control, render, writes, month } = view;
  control('Monthly limit (USD)').onChangeText('18.52');
  render();
  const latest = { ...plan, planned_cents: 1430, bucket_type: 'fixed', updated_at: 'partner-edit' };
  view.changePlan(latest);
  control('Save limit').onPress();
  await setImmediate();

  assert.match(render(), /This shared limit changed/);
  assert.deepEqual(view.invalidations, [['plans', month]]);
  assert.equal(control('Save limit').disabled, true);
  assert.equal(control('Remove limit').disabled, true);
  control('Monthly limit (USD)').onSubmitEditing();
  assert.equal(writes.length, 1);

  view.failReads(true);
  control('Load latest limit').onPress();
  await setImmediate();
  assert.match(render(), /Could not load the latest limit/);
  assert.equal(control('Save limit').disabled, true);
  assert.equal(control('Monthly limit (USD)').value, '18.52');

  view.failReads(false);
  control('Load latest limit').onPress();
  await setImmediate();
  assert.match(render(), /Current shared limit: \$14\.30 \(fixed\)/);
  assert.deepEqual(view.reads, [['plans', month, reader.household_id], ['plans', month, reader.household_id]]);
  assert.equal(control('Monthly limit (USD)').value, '18.52');
  assert.equal(writes.length, 1);
  control('Save limit').onPress();
  await setImmediate();
  assert.match(render(), /Limit saved/);
  assert.deepEqual(writes.map(({ expectedPlan, plannedCents, bucketType }) => [expectedPlan.updated_at, plannedCents, bucketType]), [
    ['original', 1852, 'flexible'], ['partner-edit', 1852, 'fixed'],
  ]);
});

test('opening and closing a carry-forward review moves keyboard focus and keeps the new limit draft', () => {
  const { control, render, writes, carryWrites, view } = sharedLimitFixture({ newLimit: true });
  control('Monthly limit (USD)').onChangeText('25.50');
  render();
  view.focusControl('Review carry-forward');
  control('Review carry-forward').onPress();
  assert.match(render(), /Turn on carry-forward for Groceries/);
  assert.equal(view.activeControl(), 'carry-forward review');
  assert.equal(control('carry-forward review').tabIndex, -1);
  assert.equal(control('carry-forward review').accessibilityRole, 'header');
  assert.equal(control('Save limit').disabled, true);
  control('Monthly limit (USD)').onSubmitEditing();
  assert.deepEqual(writes, []);
  assert.deepEqual(carryWrites, []);
  const staleConfirmation = control('Save carry-forward preference').onPress;
  view.focusControl('Close preference review');
  control('Close preference review').onPress();
  staleConfirmation();
  render();
  assert.equal(view.activeControl(), 'Review carry-forward');
  assert.equal(control('Monthly limit (USD)').value, '25.50');
  assert.match(render(), /Carry-forward is off/);

  control('Review carry-forward').onPress();
  render();
  control('dialog').close();
  assert.match(render(), /Your unsaved budget changes will be cleared/);
  control('Discard changes').onPress();
  render();
  assert.equal(control('Monthly limit (USD)'), undefined);
  assert.deepEqual(writes, []);
  assert.deepEqual(carryWrites, []);
});

test('confirming carry-forward saves only the reviewed category preference and keeps the limit draft', async () => {
  const { control, render, writes, carryWrites, invalidations, view } = sharedLimitFixture();
  control('Monthly limit (USD)').onChangeText('19.17');
  render();
  control('Review carry-forward').onPress();
  render();
  view.focusControl('Save carry-forward preference');
  const confirm = control('Save carry-forward preference').onPress;
  confirm();
  confirm();
  await setImmediate();
  assert.match(render(), /Carry-forward is on/);
  assert.equal(view.activeControl(), 'Review carry-forward');
  assert.equal(control('Monthly limit (USD)').value, '19.17');
  assert.deepEqual(carryWrites, [{ id: 'groceries', patch: { rollover_enabled: true }, revision: 'original-category' }]);
  assert.deepEqual(invalidations, [['categories']]);
  assert.deepEqual(writes, []);
  control('Save limit').onPress();
  await setImmediate();
  assert.match(render(), /Limit saved/);
  assert.equal(writes[0].plannedCents, 1917);
});

test('a lost carry-forward reply can be checked without repeating the category write', async () => {
  const fixture = sharedLimitFixture();
  const { control, render, writes, carryWrites, reads, view } = fixture;
  fixture.loseCarryReply();
  control('Review carry-forward').onPress();
  render();
  view.focusControl('Save carry-forward preference');
  control('Save carry-forward preference').onPress();
  await setImmediate();
  assert.match(render(), /Could not confirm the preference/);
  assert.equal(view.activeControl(), 'carry-forward review');
  assert.equal(control('Save carry-forward preference'), undefined);
  view.focusControl('Check carry-forward preference');
  control('Check carry-forward preference').onPress();
  await setImmediate();
  assert.match(render(), /Carry-forward is on/);
  assert.equal(view.activeControl(), 'Review carry-forward');
  assert.deepEqual(reads, [['categories', 'tree']]);
  assert.equal(carryWrites.length, 1);
  assert.deepEqual(writes, []);
});

test('native carry-forward review announces the prompt and returns accessibility focus to its opener', async () => {
  const { control, render, view } = sharedLimitFixture({ platform: 'ios' });
  control('Review carry-forward').onPress();
  render();
  assert.equal(control('carry-forward review').accessible, true);
  control('Close preference review').onPress();
  render();
  control('Review carry-forward').onPress();
  render();
  control('Save carry-forward preference').onPress();
  await setImmediate();
  render();
  assert.deepEqual(view.focusEvents, [
    ['carry-forward review', 'focus'], ['Review carry-forward', 'focus'],
    ['carry-forward review', 'focus'], ['Review carry-forward', 'focus'],
  ]);
});

test('a late carry-forward response leaves focus in the limit field if the user moved there', async () => {
  for (const loseReply of [false, true]) {
    const { control, render, view, holdCarryReply, loseCarryReply } = sharedLimitFixture();
    const reply = Promise.withResolvers();
    holdCarryReply(reply.promise);
    if (loseReply) loseCarryReply();
    control('Review carry-forward').onPress();
    render();
    view.focusControl('Save carry-forward preference');
    control('Save carry-forward preference').onPress();
    render();
    view.focusControl('Monthly limit (USD)');
    reply.resolve();
    await setImmediate();
    assert.match(render(), loseReply ? /Could not confirm the preference/ : /Carry-forward is on/);
    assert.equal(view.activeControl(), 'Monthly limit (USD)');
  }
});

test('a carry-forward response cannot restore focus after the Budget tab was left', async () => {
  const { control, render, view, holdCarryReply } = sharedLimitFixture({ platform: 'ios' });
  const reply = Promise.withResolvers();
  holdCarryReply(reply.promise);
  control('Review carry-forward').onPress();
  render();
  control('Save carry-forward preference').onPress();
  render();
  view.setFocused(false);
  render();
  view.setFocused(true);
  render();
  reply.resolve();
  await setImmediate();
  assert.match(render(), /Carry-forward is on/);
  assert.deepEqual(view.focusEvents, [['carry-forward review', 'focus']]);
});

test('an unmounted carry-forward review ignores its old confirmation callback', async () => {
  const { control, render, view, carryWrites } = sharedLimitFixture({ platform: 'ios' });
  control('Review carry-forward').onPress();
  render();
  const confirm = control('Save carry-forward preference').onPress;
  assert.match(view.render(), /Checking your household calendar/);
  confirm();
  await setImmediate();
  assert.deepEqual(carryWrites, []);
  assert.deepEqual(view.focusEvents, [['carry-forward review', 'focus']]);
});

test('a shared category update stops a stale preference save and keeps the limit draft', async () => {
  const fixture = sharedLimitFixture();
  const { control, render, writes, carryWrites } = fixture;
  control('Monthly limit (USD)').onChangeText('31.42');
  render();
  control('Review carry-forward').onPress();
  render();
  fixture.changeCategory({ name: 'Food and groceries', rollover_enabled: true, updated_at: 'other-reader' });
  control('Save carry-forward preference').onPress();
  await setImmediate();
  assert.match(render(), /Could not confirm the preference/);
  assert.equal(control('Monthly limit (USD)').value, '31.42');
  control('Check carry-forward preference').onPress();
  await setImmediate();
  assert.match(render(), /Carry-forward is on/);
  assert.equal(control('dialog').title, 'Food and groceries limit');
  assert.equal(control('dialog').refocusOnTitleChange, false);
  assert.equal(control('Monthly limit (USD)').value, '31.42');
  assert.deepEqual(writes, []);

  control('Review carry-forward').onPress();
  assert.match(render(), /Turn off carry-forward for Food and groceries/);
  control('Save carry-forward preference').onPress();
  await setImmediate();
  assert.match(render(), /Carry-forward is off/);
  assert.deepEqual(carryWrites.map(({ revision, patch }) => [revision, patch.rollover_enabled]),
    [['original-category', true], ['other-reader', false]]);
  assert.equal(control('Monthly limit (USD)').value, '31.42');
});

test('Budget stops offering removal when the latest shared limit has already been removed', async () => {
  const view = sharedLimitFixture();
  const { control, render, plan, writes } = view;
  view.changePlan(null);
  control('Remove limit').onPress();
  assert.match(render(), /The saved \$12\.00 amount will be removed/);
  assert.deepEqual(writes, []);
  control('Remove limit').onPress();
  await setImmediate();
  assert.match(render(), /This shared limit changed/);
  control('Load latest limit').onPress();
  await setImmediate();
  assert.match(render(), /This category no longer has a shared limit/);
  assert.equal(control('Remove limit'), undefined);
  assert.deepEqual(writes, [{ id: plan.id, revision: plan.updated_at }]);
});

test('Budget uses only valid linked months after verifying the signed-in household calendar', () => {
  const view = screen('budget');
  const verified = { isSuccess: true, data: reader };
  view.setParams({ month: '2026-02' });
  assert.match(view.render(), /Checking your household calendar/);
  assert.deepEqual(view.spending, []);
  assert.match(view.render(verified), /Budget month 2026-02-01/);
  assert.deepEqual(view.spending.at(-1), { month: '2026-02-01', date: '2026-12-31', household: 'home' });
  view.setParams({ month: '2027-01-01' });
  const other = { id: 'other', household_id: 'other-home', timezone: 'Pacific/Auckland' };
  assert.match(view.render({ isSuccess: true, data: other }, other.id), /Budget month 2027-01-01/);
  assert.deepEqual(view.spending.at(-1), { month: '2027-01-01', date: '2027-01-01', household: 'other-home' });

  for (const month of [undefined, '', '2026-1', '2026-00', '2026-13', '2026-02-28', '1899-01', '10000-01', ['2026-01', '2026-02']]) {
    view.setParams({ month });
    assert.match(view.render(verified), /Budget month 2026-12-01/, String(month));
  }
});

test('Budget month controls store just the month, and an unpinned month follows household rollover', () => {
  const view = screen('budget', {});
  const render = () => view.render({ isSuccess: true, data: reader });
  const pick = (month) => view.limitControls.get('month navigation').onPick(month);
  assert.match(render(), /Budget month 2026-12-01/);
  pick('2026-11-01');
  assert.deepEqual(view.paramChanges.at(-1), { month: '2026-11' });
  assert.match(render(), /Budget month 2026-11-01/);
  pick('2026-12-01');
  assert.deepEqual(view.paramChanges.at(-1), { month: undefined });
  assert.match(render(), /Budget month 2026-12-01/);
  view.setInstant('2027-01-01T08:00:00Z');
  assert.match(render(), /Budget month 2027-01-01/);

  view.setParams({ month: '2026-12' });
  assert.match(render(), /Budget month 2026-12-01/);
  view.setInstant('2027-02-01T08:00:00Z');
  assert.match(render(), /Budget month 2026-12-01/);

  view.setParams({ month: '2026-12', fromOverview: '1' });
  assert.match(render(), /Budget month 2027-02-01/);
});

test('the Home cap shortcut waits for the current month and opens the starter editor once', () => {
  const view = screen('budget', {});
  const verified = { isSuccess: true, data: reader };
  const render = () => view.render(verified);
  view.setParams({ month: '2026-10', fromOverview: 'starter' });
  view.render();
  assert.deepEqual(view.paramChanges, []);
  view.setBudgetResults({ cap: { isFetching: true } });
  assert.match(render(), /Budget month 2026-12-01/);
  assert.doesNotMatch(render(), /Set an overall spending cap/);
  assert.deepEqual(view.paramChanges, []);
  view.setBudgetResults({});
  render();
  assert.match(render(), /Set an overall spending cap/);
  const editor = view.limitControls.get('cap editor');
  assert.equal(editor.month, '2026-12-01');
  assert.equal(editor.cap, null);
  assert.deepEqual(view.paramChanges, [{ fromOverview: undefined, month: undefined }]);
  editor.close();
  assert.doesNotMatch(render(), /Set an overall spending cap/);
  assert.equal(view.paramChanges.length, 1);
});

test('the Home cap shortcut respects a verified limit, partial activity, and a Budget reminder', () => {
  for (const results of [{ cap: { data: { cap_cents: 15000 } } }, { spending: { data: { rows: [], truncated: true } } }, {}]) {
    const view = screen('budget', {});
    const reminder = Object.keys(results).length === 0;
    view.setParams({ fromOverview: 'starter', ...(reminder ? { fromBudgetAlert: '1' } : {}) });
    view.setBudgetResults(results);
    const render = () => view.render({ isSuccess: true, data: reader });
    render();
    assert.doesNotMatch(render(), /Set an overall spending cap/);
    assert.equal(view.paramChanges.length, reminder ? 0 : 1);
  }
});

test('the Home cap shortcut waits for the active limit draft to dismiss', () => {
  const { view, control, render } = sharedLimitFixture();
  control('Monthly limit (USD)').onChangeText('51.42');
  view.setParams({ fromOverview: 'starter' });
  assert.match(render(), /Budget month 2026-11-01/);
  assert.equal(control('Monthly limit (USD)').value, '51.42');
  assert.equal(control('cap editor'), undefined);
  assert.deepEqual(view.paramChanges, [{ month: '2026-11' }]);
  control('dialog').close();
  render();
  control('Discard changes').onPress();
  view.setBudgetResults({});
  render();
  assert.match(render(), /Set an overall spending cap/);
  assert.equal(control('cap editor').month, '2026-12-01');
});

test('the first category limit keeps a focus destination from picker through save', async () => {
  const category = { id: 'groceries', name: 'Groceries', household_id: reader.household_id };
  const reads = {
    categories: { data: [{ id: 'food', name: 'Food', household_id: reader.household_id, type: 'expense', categories: [category] }] },
    budget: { data: new Map() },
  };
  const view = screen('budget', {
    async save({ month, categoryId, householdId, plannedCents, bucketType }) {
      reads.plans = { data: [{ id: 'limit', month, category_id: categoryId, household_id: householdId,
        planned_cents: plannedCents, bucket_type: bucketType }] };
    },
    async invalidateQueries() {},
  });
  const control = (label) => view.limitControls.get(label);
  const render = () => view.render({ isSuccess: true, data: reader });
  view.setWidth(390);
  view.setBudgetResults(reads);
  render();
  const starter = control('budget summary');
  assert.equal(starter.starter, true);
  assert.equal(starter.canAdd, true);
  starter.onAdd();
  render();
  const pickerFocus = control('dialog focus return');
  assert.equal(pickerFocus.fallback, starter.categoryLimitTrigger);
  assert.ok(pickerFocus.section);

  control('category picker').select(category);
  render();
  assert.deepEqual(control('dialog focus return'), pickerFocus);
  control('Monthly limit (USD)').onChangeText('75.00');
  render();
  control('Save limit').onPress();
  await setImmediate();
  assert.match(render(), /Limit saved/);
  assert.equal(control('dialog focus return'), undefined);
  const summary = control('budget summary');
  assert.equal(summary.starter, false);
  assert.equal(summary.categoryLimitTrigger, pickerFocus.fallback);
});

test('Budget defers history navigation until the old month’s limit editor closes', () => {
  const { view, control, render } = sharedLimitFixture();
  control('Monthly limit (USD)').onChangeText('51.42');
  view.setParams({ month: '2026-10' });
  assert.match(render(), /Budget month 2026-11-01/);
  assert.equal(control('month navigation').disabled, true);
  assert.equal(control('Monthly limit (USD)').value, '51.42');
  assert.equal(control('dialog').subtitle, '2026-11-01');
  assert.equal(view.reminders.at(-1).blocked, true);
  control('dialog').close();
  assert.match(render(), /Your unsaved budget changes will be cleared/);
  control('Keep editing').onPress();
  assert.match(render(), /Budget month 2026-11-01/);
  assert.equal(control('Monthly limit (USD)').value, '51.42');
  control('dialog').close();
  render();
  control('Discard changes').onPress();
  assert.match(render(), /Budget month 2026-10-01/);
});

test('a verified Budget reminder updates the linked month without retaining its transient URL params', () => {
  const view = screen('budget', {});
  const render = () => view.render({ isSuccess: true, data: reader });
  view.setParams({ month: '2026-10', fromBudgetAlert: '1' });
  render();
  const reminder = view.reminders.at(-1);
  reminder.open({ id: 'target', due_month: '2027-04-01' });
  reminder.clear();
  assert.match(render(), /Budget month 2027-04-01/);
  assert.equal(view.limitControls.get('targets').selectedTargetId, 'target');
  assert.deepEqual(view.paramChanges, [
    { month: '2027-04' },
    { fromBudgetAlert: undefined, targetId: undefined, categoryId: undefined, dueOn: undefined, fromOverview: undefined },
  ]);
});
