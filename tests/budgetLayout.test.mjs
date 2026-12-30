import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { createElement, Fragment } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

import * as budget from '../packages/core/src/domain/budget.ts';
import { formatCompactDate, formatFullDate, formatMonthLabel, formatShortDate, isValidIsoDate, reportingTimestampFormatter, toIsoDateInTimeZone } from '../packages/core/src/domain/dates.ts';
import * as notificationInbox from '../packages/core/src/domain/notificationInbox.ts';
import { countUnreadNotifications, isBudgetReminderKind } from '../packages/core/src/domain/notifications.ts';
import { formatMoney, parseMoney } from '../packages/core/src/domain/money.ts';
import { addBillMonths, canRecordBillCancellation, isCalendarBillCadence, previewBillSchedule, SUBSCRIPTION_REVIEW_DAYS, subscriptionPriceChange } from '../packages/core/src/domain/recurring.ts';
import { cardStatementFundingAccounts, isCardStatementPlan } from '../packages/core/src/domain/cardStatements.ts';
import { canConfirmManualAccountBalance, isManualAccountCurrency, manualAccountAmountInput } from '../packages/core/src/domain/manualAccounts.ts';
import * as planning from '../packages/core/src/domain/planning.ts';
import { savingsGoalForProjection } from '../packages/core/src/domain/savingsFunding.ts';
import { decimalFormAmount, formKeyboardDismissMode } from '../apps/mintea/lib/formKeyboard.ts';
import * as accountDisambiguation from '../apps/mintea/lib/accountDisambiguation.ts';
import * as billAlertHandoff from '../apps/mintea/lib/billAlertHandoff.ts';
import { withQueryDeadline, withRequestDeadline } from '../apps/mintea/lib/requestDeadline.ts';
import { activateChoiceWithSpace, enterPickerResults, moveInlineRadio, movePickerFocus, movePickerRadioFocus } from '../apps/mintea/lib/choiceKeyboard.ts';
import * as webRecovery from '../apps/mintea/lib/webSignInRecovery.ts';
import * as segmentStyles from '../apps/mintea/lib/segmentStyles.ts';
import * as exitHistory from '../apps/mintea/lib/transactionEditorExit.ts';
import * as modalRouteFocus from '../apps/mintea/lib/modalRouteFocus.ts';
import { keyboardFocus } from './support/keyboardFocus.mjs';
import { budgetFundingLabel } from '../apps/mintea/components/budget/budgetFundingLabel.ts';
import { showBudgetStarter } from '../apps/mintea/components/budget/budgetStarter.ts';
import * as budgetCopyReview from '../apps/mintea/components/budget/budgetCopyReview.ts';
import { compareCompletedPayoffs } from '../apps/mintea/components/planning/debtComparison.ts';

const { budgetProgress, parseBudgetAmount, weeklyBudgetPace } = budget;
const { isPlanningAmount, MAX_PLAN_CENTS } = planning;
const require = createRequire(import.meta.url);
const pass = ({ children }) => children;
const empty = () => null;

const budgetComponents = '../apps/mintea/components/budget/';
const planningComponents = '../apps/mintea/components/planning/';
const frenchKeyboard = { decimalFormAmount: (value) => decimalFormAmount(value, 'fr-FR') };

function loadView(fileName, directory, resolve, requestFrame, cancelFrame, browser) {
  const source = readFileSync(new URL(directory + fileName, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    fileName, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  const exports = {};
  new Function('require', 'exports', 'requestAnimationFrame', 'cancelAnimationFrame', 'window', 'document', outputText)(
    resolve, exports, requestFrame, cancelFrame, browser, browser?.document ?? globalThis.document,
  );
  return exports;
}

// Exercise the view branches and button callbacks without mounting a device.
function budgetView(name, overrides = {}, exportName = name, directory = budgetComponents, browser) {
  const fileName = name.endsWith('.ts') ? name : name + '.tsx';
  const dimensions = { width: 1280, fontScale: 1 };
  const state = [];
  const layouts = new Map();
  const memos = new Map();
  const scheduled = [];
  const frames = new Map();
  let frameId = 0;
  const requestFrame = (callback) => { frames.set(++frameId, callback); return frameId; };
  const cancelFrame = (id) => frames.delete(id);
  const buttons = new Map();
  const fields = new Map();
  let dialog;
  let index;
  const button = ({ label, accessibilityLabel, children, onPress, disabled, accessibilityState, accessibilityHint, describedBy, variant, className, ref }) => {
    buttons.set(accessibilityLabel ?? label ?? children?.props?.children, { disabled, onPress, accessibilityState, accessibilityHint, describedBy, variant, className, ...(ref ? { ref } : {}) });
    return children ?? label;
  };
  const modules = {
    react: {
      Fragment,
      useId: () => `id-${index++}`,
      useCallback: (callback) => callback,
      useMemo(calculate, deps) {
        const slot = index++;
        const previous = memos.get(slot);
        if (deps && previous?.deps?.length === deps.length &&
            deps.every((value, index) => Object.is(value, previous.deps[index]))) return previous.value;
        const value = calculate();
        memos.set(slot, { deps, value });
        return value;
      },
      useEffect() {},
      useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
      useLayoutEffect(effect, deps) {
        const slot = index++;
        const previous = layouts.get(slot)?.deps;
        if (!previous || !deps || deps.length !== previous.length || deps.some((value, index) => !Object.is(value, previous[index]))) {
          scheduled.push({ slot, effect, deps });
        }
      },
      useRef(initial) {
        const slot = index++;
        if (!(slot in state)) state[slot] = { current: initial };
        return state[slot];
      },
      useState(initial) {
        const slot = index++;
        if (!(slot in state)) state[slot] = typeof initial === 'function' ? initial() : initial;
        return [state[slot], (next) => { state[slot] = typeof next === 'function' ? next(state[slot]) : next; }];
      },
    },
    'react-native': {
      Text: ({ children, nativeID, 'aria-live': live, 'aria-atomic': atomic }) =>
        atomic || nativeID ? createElement('span', { id: nativeID, 'aria-live': live, 'aria-atomic': atomic }, children) : children,
      View: pass, Pressable: button, Platform: { OS: 'web' }, Keyboard: { dismiss() {} },
      useWindowDimensions: () => dimensions },
    'expo-router': { useIsFocused: () => true, usePathname: () => '/budget' },
    '../lib/choiceKeyboard': { moveInlineRadio },
    '../../lib/choiceKeyboard': { enterPickerResults, moveInlineRadio, movePickerFocus, movePickerRadioFocus },
    '../../lib/billAlertHandoff': billAlertHandoff,
    '../../lib/transactionEditorExit': { guardEditorHistory: () => () => {} },
    './auth': { useAuth: () => ({ queryViewer: null }) },
    './accountAccessBoundary': { useAccountAccess: () => null },
    './webSignInRecovery': webRecovery,
    '@expo/vector-icons/Ionicons': { __esModule: true, default: empty },
    '@mintea/core': { formatMoney, parseBudgetAmount },
    '../../lib/formKeyboard': { decimalFormAmount },
    '../../lib/requestDeadline': {},
    '../../lib/modalRouteFocus': modalRouteFocus,
    '../../lib/useIosDismissalRecovery': {},
    '../../lib/householdCalendar': {
      useHouseholdCalendar: () => null,
      useHouseholdCalendarReady: () => true,
      useRequireHouseholdCalendar: () => () => {},
    },
    '../../lib/useInlineFocus': {
      useInlineFocus: () => ({ target: (_, input) => input, request() {} }), inlineEscape: () => ({}),
    },
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../overview/MonthlyCards': { LeafContours: empty },
    '../SpendingTransactions': { SpendingTransactions: empty },
    '../DialogFocusReturn': { DialogFocusReturn: empty },
    '../ui': {
      ErrorNotice: ({ message, onRetry, retryRef }) => {
        if (retryRef) buttons.set('Try again', { onPress: onRetry, ref: retryRef });
        return message;
      },
      Button: button, Card: pass, DecorativeIcon: empty, IconButton: button, Money: ({ cents }) => formatMoney(cents), Skeleton: empty,
      Field: (props) => { fields.set(props.label, props); return null; },
    },
    // This fixture has no verified transfer enrollment. Schedule-specific
    // rendering and focus have a separate harness in automatedSavingsPresentation.
    './AutomatedSavings': { AutomatedSavings: empty },
    './BudgetDialog': { BudgetDialog: (props) => { dialog = props; return createElement(Fragment, null, props.children, props.footer); } },
    '../budget/BudgetDialog': { BudgetDialog: (props) => { dialog = props; return createElement(Fragment, null, props.children, props.footer); } },
    './Switch': { Switch: (props) => { fields.set(props.accessibilityLabel, props); return null; } },
    './BudgetMonthNavigation': { budgetMonthLabel: (month) => month },
    './weeklyBudgetReview': { budgetWeekLabel: (start, end) => `${start} – ${end}` },
    ...overrides,
  };
  // Receipt updates arrive outside the edit event, as a query refresh.
  if (name === 'SavingsGoals') modules.react.useEffect = modules.react.useLayoutEffect;
  if (name === 'budget') modules.react.useEffect = modules.react.useLayoutEffect;
  const local = new Map();
  function resolve(module) {
    if (Object.hasOwn(modules, module) && modules[module] !== undefined) return modules[module];
    if (module === '../lib/useWebDraftReloadGuard' || module === '../../lib/useWebDraftReloadGuard') {
      if (!local.has(module)) {
        local.set(module, loadView('useWebDraftReloadGuard.ts', '../apps/mintea/lib/', resolve, requestFrame, cancelFrame, browser));
      }
      return local.get(module);
    }
    const budgetFile = module === './BudgetDialog' ? 'BudgetDialog.tsx'
      : module === './useBudgetDialogHandoff' ? 'useBudgetDialogHandoff.ts'
      : module === './BudgetRefillCalculator' ? 'BudgetRefillCalculator.tsx'
        : ['./BudgetLimitDialog', '../budget/BudgetLimitDialog', '../../components/budget/BudgetLimitDialog'].includes(module) ? 'BudgetLimitDialog.tsx' : null;
    if (budgetFile) {
      if (!local.has(module)) local.set(module, loadView(budgetFile, budgetComponents, resolve, requestFrame, cancelFrame, browser));
      return local.get(module);
    }
    if (module === './SavingsGoalAction') {
      if (!local.has(module)) local.set(module, loadView('SavingsGoalAction.tsx', planningComponents, resolve, requestFrame, cancelFrame));
      return local.get(module);
    }
    return require(module);
  }
  const exports = loadView(fileName, directory, resolve, requestFrame, cancelFrame, browser);
  return {
    dimensions,
    buttons,
    fields,
    getDialog: () => dialog,
    render(props) {
      index = 0;
      buttons.clear();
      fields.clear();
      const markup = renderToStaticMarkup(createElement(exports[exportName], props));
      browser?.commit?.();
      for (const { slot } of scheduled) layouts.get(slot)?.cleanup?.();
      for (const { slot, effect, deps } of scheduled.splice(0)) layouts.set(slot, { cleanup: effect(), deps });
      return markup;
    },
    paint() {
      for (const [id, callback] of [...frames]) { frames.delete(id); callback(); }
    },
    unmount() {
      for (const { cleanup } of layouts.values()) cleanup?.();
      layouts.clear();
    },
  };
}

function draftReloadBrowser() {
  const listeners = new Set();
  return {
    listeners,
    addEventListener(name, listener) { assert.equal(name, 'beforeunload'); listeners.add(listener); },
    removeEventListener(name, listener) { assert.equal(name, 'beforeunload'); listeners.delete(listener); },
    warnsOnReload() {
      let prevented = false;
      const event = { returnValue: undefined, preventDefault() { prevented = true; } };
      for (const listener of listeners) listener(event);
      assert.equal(event.returnValue, prevented ? '' : undefined);
      return prevented;
    },
  };
}

const semanticText = ({ children, accessibilityRole, 'aria-level': level, nativeID }) =>
  accessibilityRole === 'header' ? createElement(`h${level ?? 1}`, { id: nativeID }, children)
    : nativeID ? createElement('span', { id: nativeID }, children) : children;

function privateSavingsView(queryClient, { width = 390, fontScale = 1, platform = 'web', browser, modules = {} } = {}) {
  let view;
  const views = [];
  const charts = [];
  const routes = [];
  const modalFocus = [];
  const nativeReturns = [];
  const fundingAccess = { userId: 'owner', accounts: undefined, checking: false };
  view = budgetView('SavingsGoals', {
    'react-native': {
      Text: semanticText, Platform: { OS: platform }, useWindowDimensions: () => ({ width, fontScale }),
      View: ({ children, className, nativeID }) => {
        views.push(className ?? '');
        return nativeID ? createElement('div', { id: nativeID }, children) : children;
      },
      Pressable: ({ children, onPress, accessibilityLabel, disabled, accessibilityState, 'aria-controls': controls }) => {
        view.buttons.set(accessibilityLabel, { onPress, disabled, accessibilityState, controls });
        return children;
      },
    },
    '@mintea/core': { ...planning, canConfirmManualAccountBalance, formatMoney, formatFullDate, formatMonthLabel, formatBudgetAmount: budget.formatBudgetAmount, savingsGoalForProjection, reportingTimestampFormatter },
    '@tanstack/react-query': {
      skipToken: Symbol(),
      useQuery: ({ queryKey, enabled }) => {
        if (queryKey[0] !== 'recent-goal-contributions') return { data: queryClient.getQueryData(queryKey) };
        const recent = queryClient.getQueryData(queryKey) ?? [];
        return recent instanceof Error ? { error: recent } : { data: recent, isSuccess: enabled };
      },
      useQueryClient: () => queryClient,
    },
    '../../lib/routeModal': { useRouteModal: () => (route, opener, fallback) => {
      routes.push(route);
      modalFocus.push({ opener, fallback });
    } },
    '../../lib/useEvidenceFocus': { useEvidenceFocus: () => ({ remember: (target) => nativeReturns.push(target) }) },
    '../budget/BudgetDialog': { BudgetDialog: pass },
    '../DateInput': { DateInput: (props) => { view.fields.set(props.label, props); return null; } },
    '../FinancialChart': { FinancialChart: (props) => { charts.push(props); return props.label; } },
    '../ui': {
      Button: ({ label, onPress, disabled, describedBy, accessibilityHint }) => {
        view.buttons.set(label, { onPress, disabled, describedBy, accessibilityHint });
        return label;
      },
      Card: pass, DecorativeIcon: empty, ErrorNotice: ({ message }) => message, IconBadge: empty,
      Field: (props) => { view.fields.set(props.label, props); return null; },
    },
    './ContributionHistory': { ContributionHistory: ({ expanded }) => expanded ? 'Contribution history open' : 'Goal activity' },
    './GoalProgress': { GoalProgress: empty },
    './fields': {
      MoneyField: (props) => { view.fields.set(props.label, props); return null; },
      PlanHeading: empty,
      readPlanMoney: parseBudgetAmount,
    },
    './SavingsContributionPlan': { SavingsContributionPlan: ({ renderActions }) => renderActions(false) },
    './SavingsDeadlineDialog': { SavingsDeadlineDialog: empty, SAVINGS_DEADLINE_LABELS: {} },
    './SavingsTransferEvidence': { SavingsTransferEvidence: empty },
    './usePlanAccounts': { usePlanAccounts: (active) => active ? fundingAccess : {} },
    ...modules,
  }, 'SavingsGoals', planningComponents, browser);
  return { ...view, views, charts, routes, modalFocus, nativeReturns, fundingAccess,
    render(props) { views.length = 0; charts.length = 0; return view.render(props); } };
}

const privateGoal = {
  id: 'goal', name: 'Emergency savings', revision: 1, savedCents: MAX_PLAN_CENTS - 500,
  targetCents: MAX_PLAN_CENTS, monthlyCents: 0, targetDate: null,
};

const privateSavingsProps = {
  goals: [privateGoal], today: '2026-12-21', active: true, saving: false, synced: true, contributionScope: 'owner:household',
  contributionReview: { state: 'ready', receipts: [], timeZone: 'UTC', onRecent: async () => [], onFind: async () => null,
    onCheck: async () => ({ goal: privateGoal }), onAcknowledge: async () => {} },
};

test('Plan puts one New goal next to the active savings heading, ahead of first-use guidance', () => {
  const { QueryClient } = require('@tanstack/react-query');
  const client = new QueryClient();
  const view = privateSavingsView(client, { width: 320 });
  const props = { ...privateSavingsProps, goals: [] };
  assert.match(view.render(props), /Private savings goals<\/h2>New goal<h3>No synced goals yet/);
  view.buttons.get('New goal').onPress();
  view.render(props);
  assert.equal(view.getDialog().title, 'New synced goal');
  view.buttons.get('Cancel').onPress();
  const local = { ...props, synced: false, remembered: true };
  assert.match(view.render(local), /Local savings goals<\/h2>New goal<h3>No local goals yet/);
  view.buttons.get('New goal').onPress();
  view.render(local);
  assert.equal(view.getDialog().title, 'New local goal');
  view.buttons.get('Cancel').onPress();

  for (const ineligible of [{ active: false }, { visible: false }, { maxGoals: 0 }]) {
    assert.doesNotMatch(view.render({ ...local, ...ineligible }), /New goal/);
  }
  const populated = privateSavingsView(client, { width: 320 });
  const saved = populated.render({ ...privateSavingsProps, maxGoals: 1 });
  assert.match(saved, /Emergency savings.*Up to 1 goals fit in this workspace/);
  assert.doesNotMatch(saved, /New goal|No synced goals yet/);
  const withRoom = populated.render(privateSavingsProps);
  assert.match(withRoom, /Private savings goals<\/h2>New goal.*Emergency savings/);
  assert.equal(withRoom.match(/New goal/g).length, 1);
  view.render({ ...props, saving: true });
  assert.equal(view.buttons.get('New goal').disabled, true);
  view.unmount();
  populated.unmount();
  client.clear();
});

test('goal creation discloses the current session limit before saving on web and phones', async () => {
  const { QueryClient } = require('@tanstack/react-query');
  const cases = [
    { platform: 'web', storage: {}, subtitle: 'This session only', label: 'Save for this session' },
    { platform: 'ios', storage: {}, subtitle: 'This session only', label: 'Save for this session' },
    { platform: 'android', storage: {}, subtitle: 'This session only', label: 'Save for this session' },
    { platform: 'ios', storage: { remembered: true }, subtitle: 'Saved on this device', label: 'Save goal' },
    { platform: 'android', storage: { synced: true }, subtitle: 'Private sync', label: 'Save synced goal' },
  ];
  for (const { platform, storage, subtitle, label } of cases) {
    const client = new QueryClient();
    const view = privateSavingsView(client, { platform, width: 320, fontScale: 1.7 });
    const saves = [];
    const props = { ...privateSavingsProps, synced: false, ...storage, goals: [], onSave: async (goal) => saves.push(goal) };
    view.render(props);
    view.buttons.get('New goal').onPress();
    const editor = view.render(props);
    assert.equal(view.getDialog().subtitle, `${subtitle} · USD`);
    const save = view.buttons.get(label);
    assert.ok(save, platform);
    if (label === 'Save for this session') {
      assert.match(editor, /clears when you sign out, switch accounts|Signing out or switching accounts clears/);
      if (platform === 'web') assert.ok(editor.includes(`id="${save.describedBy}">This goal clears when you sign out`));
      else assert.equal(save.accessibilityHint, 'Signing out or switching accounts clears this goal.');
    } else {
      assert.doesNotMatch(editor, /Save for this session|clears this goal|This goal clears/);
      assert.equal(save.describedBy, undefined);
      assert.equal(save.accessibilityHint, undefined);
    }
    assert.deepEqual(saves, []);
    view.fields.get('Goal name').onChangeText('Travel fund');
    view.fields.get('Target amount').onChange('150.00');
    view.render(props);
    await view.buttons.get(label).onPress();
    assert.deepEqual(saves.map(({ name, targetCents }) => [name, targetCents]), [['Travel fund', 15000]]);
    view.unmount();
    client.clear();
  }
});

test('an unconfirmed synced goal keeps the draft and offers a status check before retrying', async () => {
  const { QueryClient } = require('@tanstack/react-query');
  const client = new QueryClient();
  const view = privateSavingsView(client);
  const checks = [];
  const props = { ...privateSavingsProps, goals: [], goalEditor: {
    check: async () => { checks.push('read'); return false; },
    retry: async () => { checks.push('retry'); return true; },
  } };
  view.render(props);
  view.buttons.get('New goal').onPress();
  view.render(props);
  view.fields.get('Goal name').onChangeText('Still editing');
  const change = { kind: 'save', goal: { ...privateGoal, revision: undefined } };
  props.goalEditor.pending = { change, phase: 'uncertain', message: 'Check goal status before trying again.' };
  view.render(props);
  assert.equal(view.fields.get('Goal name').value, 'Still editing');
  assert.equal(view.fields.get('Goal name').editable, false);
  assert.equal(view.buttons.get('Save synced goal').disabled, true);
  assert.equal(view.buttons.has('Retry same save'), false);
  assert.equal(view.buttons.has('Check later'), false);
  view.buttons.get('Check goal status').onPress();
  await setImmediate();
  assert.deepEqual(checks, ['read']);

  props.goalEditor.pending = { change, phase: 'retry' };
  view.render(props);
  assert.ok(view.buttons.has('Check later'));
  assert.equal(view.buttons.has('Stop retrying'), false);
  view.buttons.get('Retry same save').onPress();
  await setImmediate();
  assert.deepEqual(checks, ['read', 'retry']);
  delete props.goalEditor.pending;
  view.render(props);
  assert.equal(view.fields.has('Goal name'), false);
  view.unmount();
  client.clear();
});

test('checking a new synced goal later closes the editor and retains its original request', async () => {
  const { QueryClient } = require('@tanstack/react-query');
  const client = new QueryClient();
  const view = privateSavingsView(client);
  const change = { kind: 'save', goal: { ...privateGoal, revision: undefined } };
  const goalEditor = { stopRetrying: () => {
    goalEditor.pending = { change, phase: 'uncertain' };
    return true;
  } };
  const props = { ...privateSavingsProps, goals: [], goalEditor };
  view.render(props);
  view.buttons.get('New goal').onPress();
  goalEditor.pending = { change, phase: 'retry' };
  view.render(props);
  view.buttons.get('Check later').onPress();
  await setImmediate();
  view.render(props);
  assert.equal(view.fields.has('Goal name'), false);
  assert.equal(view.buttons.get('New goal').disabled, true);
  assert.ok(view.buttons.has('Check goal status'));
  assert.equal(view.buttons.has('Retry same save'), false);
  assert.equal(goalEditor.pending.change, change);
  view.unmount();
  client.clear();
});

test('stopping a checked removal keeps the open goal draft and dismisses removal confirmation', async () => {
  const { QueryClient } = require('@tanstack/react-query');
  const client = new QueryClient();
  const view = privateSavingsView(client, { modules: {
    '../budget/BudgetLimitDialog': { DraftReviewDialog: (props) => props.children(empty, props.close) },
  } });
  const goalEditor = { stopRetrying: () => { delete goalEditor.pending; return true; } };
  const props = { ...privateSavingsProps, goalEditor };
  view.render(props);
  view.buttons.get(`Goal options for ${privateGoal.name}`).onPress();
  view.render(props);
  view.buttons.get(`Edit goal for ${privateGoal.name}`).onPress();
  view.render(props);
  view.fields.get('Goal name').onChangeText('Keep this draft');
  view.buttons.get('Remove goal').onPress();
  const review = view.render(props);
  assert.match(review, /Remove Emergency savings\?.*removes this synced goal, its contribution history and its transfer receipts from your account.*schedule for this goal will end.*bank accounts, transactions, and balances stay the same/);
  assert.doesNotMatch(review, /from all your devices/);
  const removal = view.buttons.get('Permanently remove goal');
  assert.equal(removal.disabled, false);
  assert.ok(removal.describedBy);
  assert.ok(review.includes(`<span id="${removal.describedBy}">Mintea removes this synced goal, its contribution history and its transfer receipts`));
  assert.equal(removal.accessibilityHint, undefined);
  view.buttons.get('Keep goal').onPress();
  view.render(props);
  assert.equal(view.fields.get('Goal name').value, 'Keep this draft');
  assert.equal(view.buttons.has('Permanently remove goal'), false);
  view.buttons.get('Remove goal').onPress();
  const change = { kind: 'remove', id: privateGoal.id, revision: privateGoal.revision };
  goalEditor.pending = { change, phase: 'retry' };
  view.render(props);
  assert.equal(view.fields.get('Goal name').editable, false);
  assert.equal(view.buttons.get('Permanently remove goal').disabled, true);
  view.buttons.get('Stop retrying').onPress();
  await setImmediate();
  view.render(props);
  assert.equal(view.fields.get('Goal name').value, 'Keep this draft');
  assert.equal(view.fields.get('Goal name').editable, true);
  assert.equal(view.buttons.has('Permanently remove goal'), false);
  assert.equal(view.buttons.has('Retry same removal'), false);
  view.unmount();
  client.clear();
});

test('native permanent goal removal announces the loss of contribution history and transfer receipts', () => {
  const { QueryClient } = require('@tanstack/react-query');
  for (const platform of ['ios', 'android']) {
    const client = new QueryClient();
    const view = privateSavingsView(client, { platform, modules: {
      '../budget/BudgetLimitDialog': { DraftReviewDialog: (props) => props.children(empty, props.close) },
    } });
    view.render(privateSavingsProps);
    view.buttons.get(`Goal options for ${privateGoal.name}`).onPress();
    view.render(privateSavingsProps);
    view.buttons.get(`Edit goal for ${privateGoal.name}`).onPress();
    view.render(privateSavingsProps);
    view.buttons.get('Remove goal').onPress();
    view.render(privateSavingsProps);
    const confirmation = view.buttons.get('Permanently remove goal');
    assert.equal(confirmation.describedBy, undefined);
    assert.match(confirmation.accessibilityHint, /removes this synced goal, its contribution history and its transfer receipts from your account.*saved archives can remain/);
    assert.doesNotMatch(confirmation.accessibilityHint, /from all your devices/);
    view.unmount();
    client.clear();
  }
});

test('new goal Cancel and modal close keep edited fields until explicit discard', () => {
  const { QueryClient } = require('@tanstack/react-query');
  for (const platform of ['web', 'android']) {
    const view = privateSavingsView(new QueryClient(), { platform });
    const props = { ...privateSavingsProps, synced: platform === 'web', goals: [] };
    const render = () => view.render(props);
    const press = (label) => view.buttons.get(label).onPress();
    const begin = () => { press('New goal'); render(); };
    const name = () => view.fields.get('Goal name');
    render();
    begin();
    press('Cancel');
    assert.doesNotMatch(render(), /Discard changes/);
    assert.equal(name(), undefined);

    begin();
    name().onChangeText('Emergency fund');
    view.fields.get('Target amount').onChange('175.00');
    render();
    assert.equal(view.getDialog().dismissOnBackdrop, false);
    press('Cancel');
    assert.match(render(), /Your unsaved goal changes will be cleared/);
    assert.ok(view.getDialog().focusTarget);
    press('Keep editing');
    render();
    assert.equal(name().value, 'Emergency fund');
    assert.equal(view.fields.get('Target amount').value, '175.00');

    view.getDialog().close();
    assert.match(render(), /Keep editing/);
    view.getDialog().close();
    render();
    assert.equal(name().value, 'Emergency fund');

    name().onChangeText('');
    view.fields.get('Target amount').onChange('');
    view.fields.get('Monthly amount for estimate').onChange('0.00');
    render();
    view.getDialog().close();
    assert.doesNotMatch(render(), /Discard changes/);
    assert.equal(name(), undefined);

    begin();
    view.fields.get('Target date (optional)').onChange('2027-06-30');
    render();
    view.getDialog().close();
    assert.match(render(), /Discard changes/);
    press('Discard changes');
    render();
    begin();
    assert.equal(view.fields.get('Target date (optional)').value, '');
    view.unmount();
  }
});

test('goal exit follows browser Back only after discard and keeps the draft through a pending or failed save', async () => {
  const { QueryClient } = require('@tanstack/react-query');
  let back;
  const visits = [];
  const browser = { ...draftReloadBrowser(), location: { pathname: '/plan' }, history: {
    go(distance) { assert.equal(back, undefined); visits.push(distance); },
  } };
  const authTask = { isUser: (reader) => reader === 'owner', getEpoch: () => 0 };
  const sessionScope = {};
  const view = privateSavingsView(new QueryClient(), { browser, modules: {
    './auth': { useAuth: () => ({ authTask, queryViewer: 'owner', sessionScope, mfaStatus: 'ready' }) },
    'expo-router': { useIsFocused: () => true, usePathname: () => '/plan' },
    '../../lib/transactionEditorExit': { guardEditorHistory: (_target, _entry, attempt) => {
      back = attempt;
      return () => { back = undefined; };
    } },
  } });
  const write = Promise.withResolvers();
  const attempts = [];
  const props = { ...privateSavingsProps, goals: [], onSave(goal) { attempts.push(goal); return write.promise; } };
  view.render(props);
  view.buttons.get('New goal').onPress();
  view.render(props);
  view.fields.get('Goal name').onChangeText('New goal');
  view.fields.get('Target amount').onChange('175.00');
  view.render(props);
  view.buttons.get('Save synced goal').onPress();
  assert.deepEqual(attempts.map(({ name, targetCents }) => ({ name, targetCents })), [{ name: 'New goal', targetCents: 17500 }]);
  view.render({ ...props, saving: true });
  back(-1);
  view.getDialog().close();
  assert.doesNotMatch(view.render({ ...props, saving: true }), /Discard changes/);
  assert.equal(view.fields.get('Goal name').value, 'New goal');

  write.reject(new Error('Could not confirm goal save'));
  await setImmediate();
  assert.match(view.render(props), /Could not confirm goal save/);
  assert.equal(browser.warnsOnReload(), true);
  back(-1);
  assert.match(view.render(props), /Keep editing/);
  view.render({ ...props, visible: false });
  assert.equal(view.getDialog().visible, false);
  assert.equal(browser.warnsOnReload(), false);
  assert.doesNotMatch(view.render(props), /Discard changes/);
  assert.equal(view.fields.get('Goal name').value, 'New goal');

  back(-1);
  assert.match(view.render(props), /Keep editing/);
  view.buttons.get('Discard changes').onPress();
  assert.deepEqual(visits, [-1]);
  view.unmount();
});

test('editing a saved goal compares dates and amounts with the values that opened the form', () => {
  const { QueryClient } = require('@tanstack/react-query');
  let review;
  const view = privateSavingsView(new QueryClient(), { modules: {
    '../budget/BudgetLimitDialog': { DraftReviewDialog: (props) => {
      review = props;
      return props.children(empty, props.close);
    } },
  } });
  const goal = { ...privateGoal, targetCents: 12500, savedCents: 0, monthlyCents: 2500, targetDate: '2027-06-30' };
  const props = { ...privateSavingsProps, goals: [goal] };
  const render = () => view.render(props);
  render();
  view.buttons.get(`Goal options for ${goal.name}`).onPress();
  render();
  view.buttons.get(`Edit goal for ${goal.name}`).onPress();
  render();
  view.fields.get('Target amount').onChange('125');
  view.fields.get('Current savings').onChange('');
  view.fields.get('Target date (optional)').onChange('2027-07-01');
  render();
  assert.equal(review.dirty, true);
  view.fields.get('Target date (optional)').onChange(goal.targetDate);
  render();
  assert.equal(review.dirty, false);
  view.unmount();
});

test('a reopened private goal retries the original contribution once even when savings reached the limit', async () => {
  const { QueryClient } = require('@tanstack/react-query');
  const queryClient = new QueryClient();
  const journal = new Map();
  const attempts = [];
  let savedCents = privateGoal.savedCents;
  const props = {
    ...privateSavingsProps,
    contributionReview: { ...privateSavingsProps.contributionReview,
      async onFind() { throw new Error('Status unavailable'); } },
    async onContribution(goalId, cents, request, revision) {
      attempts.push({ goalId, cents, request, revision });
      if (journal.has(request)) {
        assert.deepEqual(journal.get(request), { goalId, cents });
      } else {
        journal.set(request, { goalId, cents });
        savedCents += cents;
        throw new Error('Response lost after recording');
      }
    },
  };
  const first = privateSavingsView(queryClient);
  first.render(props);
  first.buttons.get('Add contribution for Emergency savings').onPress();
  first.render(props);
  first.fields.get('Amount added to savings').onChange('5.00');
  first.render(props);
  first.buttons.get('Save contribution').onPress();
  await setImmediate();
  assert.match(first.render(props), /Couldn’t confirm whether this contribution was recorded/);
  first.buttons.get('Close').onPress();
  first.unmount();

  const updated = { ...props, goals: [{ ...privateGoal, savedCents, revision: 2 }] };
  const otherWorkspace = privateSavingsView(queryClient);
  otherWorkspace.render({ ...updated, contributionScope: 'other:household' });
  assert.equal(otherWorkspace.buttons.has('Review pending contribution for Emergency savings'), false);

  const reopened = privateSavingsView(queryClient);
  reopened.render(updated);
  reopened.buttons.get('Review pending contribution for Emergency savings').onPress();
  reopened.render(updated);
  assert.equal(reopened.fields.get('Amount added to savings').value, '5.00');
  assert.equal(reopened.fields.get('Amount added to savings').editable, false);
  assert.equal(reopened.buttons.has('Retry same contribution'), false);
  reopened.buttons.get('Check contribution status').onPress();
  await setImmediate();
  assert.match(reopened.render(updated), /Couldn’t check contribution status/);
  assert.equal(attempts.length, 1);
  reopened.buttons.get('Retry same contribution').onPress();
  await setImmediate();
  const received = { ...updated, contributionReview: { ...updated.contributionReview,
    receipts: [{ id: 'receipt', goal_id: privateGoal.id, amount_cents: 500 }] } };
  assert.match(reopened.render(received), /Recorded \$5\.00/);
  assert.deepEqual(attempts, [attempts[0], attempts[0]]);
  assert.equal(attempts[0].cents, 500);
  assert.equal(attempts[0].revision, 1);
  assert.equal(journal.size, 1);
  assert.equal(savedCents, MAX_PLAN_CENTS);
  assert.equal(reopened.buttons.has('Review pending contribution for Emergency savings'), false);
});

test('an equal amount in another tab cannot confirm or dismiss a pending contribution', async () => {
  const { QueryClient } = require('@tanstack/react-query');
  const client = new QueryClient();
  const view = privateSavingsView(client);
  const writes = [];
  const checks = [];
  const acknowledgments = [];
  const props = { ...privateSavingsProps,
    async onContribution(id, cents, request, revision) {
      writes.push({ id, cents, request, revision });
      throw new Error('Lost connection');
    },
    contributionReview: { ...privateSavingsProps.contributionReview,
      async onFind(id, cents, request) { checks.push({ id, cents, request }); return null; },
      async onAcknowledge(id, receipt) { acknowledgments.push([id, receipt]); },
    },
  };
  view.render(props);
  view.buttons.get('Add contribution for Emergency savings').onPress();
  view.render(props);
  view.fields.get('Amount added to savings').onChange('5.00');
  view.render(props);
  view.buttons.get('Save contribution').onPress();
  await setImmediate();
  const other = { ...props, contributionReview: { ...props.contributionReview,
    receipts: [{ id: 'other-entry', goal_id: privateGoal.id, amount_cents: 500 }] } };
  view.render(other);
  const result = view.render(other);
  assert.doesNotMatch(result, /Recorded \$5\.00/);
  assert.match(result, /pending \$5\.00 contribution/);
  assert.equal(view.buttons.has('Retry same contribution'), false);
  view.buttons.get('Done for Emergency savings').onPress();
  await setImmediate();
  assert.deepEqual(acknowledgments, [[privateGoal.id, 'other-entry']]);
  view.render(props);
  if (view.buttons.has('Review pending contribution for Emergency savings')) {
    view.buttons.get('Review pending contribution for Emergency savings').onPress();
    view.render(props);
  }
  assert.equal(view.fields.get('Amount added to savings').value, '5.00');
  assert.equal(view.fields.get('Amount added to savings').editable, false);
  view.buttons.get('Check contribution status').onPress();
  await setImmediate();
  view.render(props);
  assert.deepEqual(checks.at(-1), { id: privateGoal.id, cents: 500, request: writes[0].request });
  assert.equal(writes.length, 1);
  view.buttons.get('Retry same contribution').onPress();
  await setImmediate();
  assert.deepEqual(writes, [writes[0], writes[0]]);
});

test('a changed balance and a verified missing request keep the amount for review without a stale retry', async () => {
  const { QueryClient } = require('@tanstack/react-query');
  const view = privateSavingsView(new QueryClient());
  const initial = { ...privateGoal, savedCents: 1000 };
  const changed = { ...initial, savedCents: 1500, revision: 2 };
  const writes = [];
  const props = { ...privateSavingsProps, goals: [initial],
    async onContribution(id, cents, request, revision) {
      writes.push({ id, cents, request, revision });
      if (revision === 1) throw new Error('Interrupted');
    },
    contributionReview: { ...privateSavingsProps.contributionReview, onCheck: async () => ({ goal: changed }) },
  };
  view.render(props);
  view.buttons.get('Add contribution for Emergency savings').onPress();
  view.render(props);
  view.fields.get('Amount added to savings').onChange('5.00');
  view.render(props);
  view.buttons.get('Save contribution').onPress();
  await setImmediate();
  const latest = { ...props, goals: [changed] };
  view.render(latest);
  assert.equal(view.buttons.has('Retry same contribution'), false);
  view.buttons.get('Check contribution status').onPress();
  await setImmediate();
  assert.match(view.render(latest), /This goal changed.*\$5\.00.*\$15\.00/);
  assert.equal(writes.length, 1);
  assert.equal(view.buttons.has('Retry same contribution'), false);
  assert.equal(view.fields.get('Amount added to savings').value, '5.00');
  assert.equal(view.fields.get('Amount added to savings').editable, true);
  view.buttons.get('Save contribution').onPress();
  await setImmediate();
  assert.deepEqual(writes.map(({ revision, cents }) => [revision, cents]), [[1, 500], [2, 500]]);
  assert.notEqual(writes[0].request, writes[1].request);
});

test('an unrelated receipt does not discard an unsubmitted contribution draft', async () => {
  const { QueryClient } = require('@tanstack/react-query');
  const view = privateSavingsView(new QueryClient());
  view.render(privateSavingsProps);
  view.buttons.get('Add contribution for Emergency savings').onPress();
  view.render(privateSavingsProps);
  view.fields.get('Amount added to savings').onChange('3.35');
  const other = { ...privateSavingsProps, contributionReview: { ...privateSavingsProps.contributionReview,
    receipts: [{ id: 'another-tab', goal_id: privateGoal.id, amount_cents: 335 }] } };
  view.render(other);
  assert.equal(view.fields.has('Amount added to savings'), false);
  view.buttons.get('Done for Emergency savings').onPress();
  await setImmediate();
  view.render(privateSavingsProps);
  assert.equal(view.fields.get('Amount added to savings').value, '3.35');
  assert.equal(view.fields.get('Amount added to savings').editable, true);
});

test('checking a contribution already reviewed elsewhere resolves the exact request without another write', async () => {
  const { QueryClient } = require('@tanstack/react-query');
  const client = new QueryClient();
  const view = privateSavingsView(client);
  const writes = [];
  let found = false;
  const props = { ...privateSavingsProps,
    async onContribution(id, cents, request) {
      writes.push({ id, cents, request });
      throw new Error('Response lost');
    },
    contributionReview: { ...privateSavingsProps.contributionReview,
      async onFind(id, cents, request) {
        assert.deepEqual({ id, cents, request }, writes[0]);
        if (!found) throw new Error('Offline');
        return 'exact-entry';
      },
    },
  };
  view.render(props);
  view.buttons.get('Add contribution for Emergency savings').onPress();
  view.render(props);
  view.fields.get('Amount added to savings').onChange('2.35');
  view.render(props);
  view.buttons.get('Save contribution').onPress();
  await setImmediate();
  assert.match(view.render(props), /Couldn’t confirm/);
  found = true;
  view.buttons.get('Check contribution status').onPress();
  await setImmediate();
  assert.match(view.render(props), /\$2\.35 contribution recorded/);
  assert.ok(view.buttons.has('Add contribution for Emergency savings'));
  assert.equal(view.buttons.has('Retry same contribution'), false);
  assert.equal(writes.length, 1);
});

test('a fresh tab asks before repeating a recently acknowledged amount but accepts a separate deposit after review', async () => {
  const { QueryClient } = require('@tanstack/react-query');
  const client = new QueryClient();
  const view = privateSavingsView(client);
  const writes = [];
  const goal = { ...privateGoal, savedCents: 500, revision: 2 };
  const props = { ...privateSavingsProps, goals: [goal], onContribution: async (...args) => { writes.push(args); } };
  const key = ['recent-goal-contributions', props.contributionScope, goal.id, goal.revision];
  const time = new Date(Date.now() - 60 * 1000);
  client.setQueryData(key, [{ id: 'distinct', goal_id: goal.id, amount_cents: 500, created_at: time.toISOString() }]);
  const render = () => view.render(props).replaceAll('<!-- -->', '');
  const field = () => view.fields.get('Amount added to savings');
  const press = (label) => { view.buttons.get(label).onPress(); render(); };
  render();
  press('Add contribution for Emergency savings');
  field().onChange('5.00');
  render();
  field().onSubmitEditing();
  const warning = render();
  assert.match(warning, /already recorded.*\$5\.00/);
  assert.ok(warning.includes(reportingTimestampFormatter('UTC')(time)));
  field().onSubmitEditing();
  render();
  assert.equal(writes.length, 0);
  assert.ok(view.buttons.has('Record another $5.00'));
  field().onChange('6.00');
  assert.doesNotMatch(render(), /already recorded/);
  assert.ok(view.buttons.has('Save contribution'));
  field().onChange('5');
  render();
  press('Save contribution');
  press('Cancel');
  assert.equal(writes.length, 0);
  press('Add contribution for Emergency savings');
  field().onChange('5.00');
  render();
  press('Save contribution');
  press('Record another $5.00');
  await setImmediate();
  assert.equal(writes.length, 1);
  assert.deepEqual([writes[0][0], writes[0][1], writes[0][3]], [goal.id, 500, 2]);
});

test('a recent-history failure keeps the amount editable without sending it and older entries do not need confirmation', async () => {
  const { QueryClient } = require('@tanstack/react-query');
  const client = new QueryClient();
  const view = privateSavingsView(client);
  const goal = { ...privateGoal, savedCents: 500, revision: 2 };
  const writes = [];
  const props = { ...privateSavingsProps, goals: [goal], onContribution: async (...args) => { writes.push(args); } };
  const key = ['recent-goal-contributions', props.contributionScope, goal.id, goal.revision];
  client.setQueryData(key, new Error('Interrupted'));
  view.render(props);
  view.buttons.get('Add contribution for Emergency savings').onPress();
  view.render(props);
  view.fields.get('Amount added to savings').onChange('5.00');
  assert.match(view.render(props), /Couldn’t check recent contributions/);
  assert.equal(view.buttons.get('Save contribution').disabled, true);
  view.fields.get('Amount added to savings').onSubmitEditing();
  assert.equal(writes.length, 0);
  client.setQueryData(key, [{ id: 'older', goal_id: goal.id, amount_cents: 500, created_at: new Date(Date.now() - 86401000).toISOString() }]);
  view.render(props);
  assert.equal(view.fields.get('Amount added to savings').value, '5.00');
  view.buttons.get('Save contribution').onPress();
  await setImmediate();
  assert.equal(writes.length, 1);
});

test('a definitive private contribution rejection leaves the submitted amount editable', async () => {
  const { QueryClient } = require('@tanstack/react-query');
  const attempts = [];
  const view = privateSavingsView(new QueryClient());
  const props = {
    ...privateSavingsProps,
    async onContribution(_goal, cents, request) {
      attempts.push({ cents, request });
      if (cents === 500) throw Object.assign(new Error('The contribution exceeds the supported savings amount.'), { code: '22023' });
    },
  };
  view.render(props);
  view.buttons.get('Add contribution for Emergency savings').onPress();
  view.render(props);
  view.fields.get('Amount added to savings').onChange('5.00');
  view.render(props);
  view.buttons.get('Save contribution').onPress();
  await setImmediate();
  assert.match(view.render(props), /contribution exceeds the supported savings amount/);
  const rejected = view.fields.get('Amount added to savings');
  assert.equal(rejected.value, '5.00');
  assert.equal(rejected.editable, true);
  rejected.onChange('4.00');
  view.render(props);
  view.buttons.get('Save contribution').onPress();
  await setImmediate();
  const recorded = { ...props, contributionReview: { ...props.contributionReview,
    receipts: [{ id: 'receipt', goal_id: privateGoal.id, amount_cents: 400 }] } };
  assert.match(view.render(recorded), /Recorded \$4\.00/);
  assert.deepEqual(attempts.map(({ cents }) => cents), [500, 400]);
});

test('a server receipt survives a fresh Savings workspace and blocks another contribution until Done is verified', async () => {
  const { QueryClient } = require('@tanstack/react-query');
  const view = privateSavingsView(new QueryClient());
  const receipt = { id: 'server-entry', goal_id: privateGoal.id, amount_cents: 250 };
  const acknowledgments = [];
  const checks = [];
  const props = { ...privateSavingsProps, contributionReview: {
    state: 'ready', receipts: [receipt],
    async onCheck(id) { checks.push(id); },
    async onAcknowledge(id, entry) {
      acknowledgments.push([id, entry]);
      throw new Error('Reply lost');
    },
  } };
  assert.match(view.render(props), /Recorded \$2\.50/);
  assert.equal(view.buttons.has('Add contribution for Emergency savings'), false);
  view.buttons.get('View contribution history for Emergency savings').onPress();
  assert.match(view.render(props), /Contribution history open/);
  view.buttons.get('Done for Emergency savings').onPress();
  await setImmediate();
  assert.match(view.render(props), /Couldn’t confirm that this receipt was reviewed/);
  assert.deepEqual(acknowledgments, [[privateGoal.id, receipt.id]]);
  assert.deepEqual(checks, []);
  assert.equal(view.buttons.has('Add contribution for Emergency savings'), false);
  assert.doesNotMatch(view.render({ ...props, contributionReview: { ...props.contributionReview, receipts: [] } }),
    /Couldn’t confirm that this receipt was reviewed/);
  assert.ok(view.buttons.has('Add contribution for Emergency savings'));
});

test('an older server still shows private goals and activity while reviewed contribution writes are unavailable', () => {
  const { QueryClient } = require('@tanstack/react-query');
  const view = privateSavingsView(new QueryClient());
  const output = view.render({ ...privateSavingsProps,
    contributionReview: { ...privateSavingsProps.contributionReview, state: 'unavailable', receipts: undefined },
  });
  assert.match(output, /Emergency savings/);
  assert.match(output, /Goal activity/);
  assert.match(output, /Recording contributions is unavailable right now/);
  assert.equal(view.buttons.has('Add contribution for Emergency savings'), false);
});

test('an open Savings draft submits its reviewed revision and requires review after stale rejection', async () => {
  const { QueryClient } = require('@tanstack/react-query');
  const view = privateSavingsView(new QueryClient());
  const attempts = [];
  const props = { ...privateSavingsProps,
    async onContribution(_id, cents, request, revision) {
      attempts.push({ cents, request, revision });
      if (revision === 1) throw Object.assign(new Error('Goal changed'), { code: '40001' });
    },
  };
  const updated = { ...props, goals: [{ ...privateGoal, revision: 2 }] };
  view.render(props);
  view.buttons.get('Add contribution for Emergency savings').onPress();
  view.render(props);
  view.fields.get('Amount added to savings').onChange('3.00');
  view.render(updated);
  view.buttons.get('Save contribution').onPress();
  await setImmediate();
  assert.match(view.render(updated), /Review its latest balance before trying again/);
  assert.deepEqual(attempts.map(({ cents, revision }) => [cents, revision]), [[300, 1]]);
  assert.equal(view.fields.get('Amount added to savings').value, '3.00');
  assert.equal(view.buttons.has('Save contribution'), false);
  view.fields.get('Amount added to savings').onSubmitEditing();
  assert.equal(attempts.length, 1);
  updated.contributionReview = { ...props.contributionReview, onCheck: async () => ({ goal: updated.goals[0] }) };
  view.render(updated);
  view.buttons.get('Review latest balance').onPress();
  await setImmediate();
  assert.match(view.render(updated), /Review the new balance/);
  assert.equal(view.fields.get('Amount added to savings').value, '3.00');
  view.buttons.get('Save contribution').onPress();
  await setImmediate();
  assert.deepEqual(attempts.map(({ cents, revision }) => [cents, revision]), [[300, 1], [300, 2]]);
  assert.notEqual(attempts[0].request, attempts[1].request);
});

test('a stale retry after a failed status check keeps the original contribution draft for review', async () => {
  const { QueryClient } = require('@tanstack/react-query');
  const view = privateSavingsView(new QueryClient());
  const writes = [];
  const changed = { ...privateGoal, savedCents: 12345, revision: 2 };
  let checks = 0;
  const props = { ...privateSavingsProps,
    async onContribution(id, cents, request, revision) {
      writes.push({ id, cents, request, revision });
      if (writes.length === 1) throw new Error('Interrupted');
      if (revision === 1) throw Object.assign(new Error('Stale'), { code: '40001' });
    },
    contributionReview: { ...privateSavingsProps.contributionReview, onCheck: async () => {
      if (++checks === 1) throw new Error('Temporary failure');
      return { goal: changed };
    } },
  };
  view.render(props);
  view.buttons.get('Add contribution for Emergency savings').onPress();
  view.render(props);
  view.fields.get('Amount added to savings').onChange('2.35');
  view.render(props);
  view.buttons.get('Save contribution').onPress();
  await setImmediate();
  const latest = { ...props, goals: [changed] };
  view.render(latest);
  view.buttons.get('Check contribution status').onPress();
  await setImmediate();
  assert.match(view.render(latest), /Couldn’t check contribution status/);
  view.buttons.get('Retry same contribution').onPress();
  await setImmediate();
  assert.match(view.render(latest), /Review its latest balance/);
  assert.deepEqual(writes, [writes[0], writes[0]]);
  assert.equal(view.fields.get('Amount added to savings').value, '2.35');
  view.buttons.get('Review latest balance').onPress();
  await setImmediate();
  assert.match(view.render(latest), /Review the new balance of \$123\.45/);
  assert.equal(writes.length, 2);
  assert.equal(view.fields.get('Amount added to savings').value, '2.35');
  view.buttons.get('Save contribution').onPress();
  await setImmediate();
  assert.deepEqual(writes.map(({ cents, revision }) => [cents, revision]), [[235, 1], [235, 1], [235, 2]]);
  assert.notEqual(writes[2].request, writes[1].request);
});

test('a reversed private contribution clears the exact pending request from both Save and Check without adding it again', async () => {
  const { QueryClient } = require('@tanstack/react-query');
  for (const result of ['save', 'check', 'late-check']) {
    const query = new QueryClient();
    const pending = ['pending-private-contribution', 'owner:household', privateGoal.id];
    const allWrites = [];
    const reverse = () => Object.assign(new Error('Already undone'), { code: 'MT410' });
    const lookup = Promise.withResolvers();
    const view = privateSavingsView(query);
    const props = {
      ...privateSavingsProps,
      contributionReview: { ...privateSavingsProps.contributionReview, onFind: () => lookup.promise },
      async onContribution(_goal, cents, request) {
        allWrites.push([cents, request]);
        throw result === 'save' ? reverse() : new Error('Reply unavailable');
      },
    };
    view.render(props);
    view.buttons.get('Add contribution for Emergency savings').onPress();
    view.render(props);
    view.fields.get('Amount added to savings').onChange('2.35');
    view.render(props);
    view.buttons.get('Save contribution').onPress();
    await setImmediate();
    const newer = { request: 'a-newer-request', revision: 3, cents: 115 };
    if (result === 'late-check') query.setQueryData(pending, newer);
    if (result !== 'save') lookup.reject(reverse());
    await setImmediate();
    const markup = view.render(props);
    assert.equal(allWrites.length, 1);
    assert.equal(allWrites[0][0], 235);
    if (result === 'late-check') {
      assert.deepEqual(query.getQueryData(pending), newer);
      assert.doesNotMatch(markup, /already undone/);
    } else {
      assert.equal(query.getQueryData(pending), null);
      assert.match(markup, /\$2\.35 contribution was already undone/);
      assert.equal(view.buttons.has('Retry same contribution'), false);
      assert.equal(view.buttons.has('Add contribution for Emergency savings'), true);
    }
    view.unmount();
    query.clear();
  }
});

function contributionActivity(dueOn = null, browser) {
  const state = {
    entry: { id: dueOn ? 'planned' : 'manual', goal_id: 'goal', created_at: '2026-12-18T16:45:00Z', amount_cents: 200,
      dueOn, reversedAt: null, canReverse: true },
    profile: { id: 'owner', household_id: 'household', timezone: 'UTC' }, mfaStatus: 'ready', user: 'owner',
    sessionScope: {}, calendarReady: true,
  };
  const view = budgetView('ContributionHistory', {
    '@mintea/core': { formatFullDate, formatMoney, reportingTimestampFormatter, profileQuery: () => ({ queryKey: ['profile'] }) },
    '@tanstack/react-query': {
      useQuery: ({ queryKey, enabled }) => queryKey[0] === 'profile' ? { data: state.profile, isSuccess: true }
        : { data: enabled ? [state.entry] : undefined, isPending: !enabled, ...state.history,
          refetch: state.refetch ?? (async () => ({ isSuccess: true })) },
    },
    '../../lib/auth': { useAuth: () => {
      const { sessionScope, user, mfaStatus } = state;
      return { session: { user: { id: user } }, mfaStatus, sessionScope,
        isCurrentSession: () => state.sessionScope === sessionScope };
    } },
    '../../lib/householdCalendar': {
      useHouseholdCalendar: () => ({ profile: { data: state.profile, isSuccess: true }, ready: state.calendarReady }),
      useRequireHouseholdCalendar: () => () => { if (!state.calendarReady) throw new Error('Calendar unavailable'); },
    },
    './SavingsTransferEvidence': { SavingsTransferEvidence: empty },
  }, 'ContributionHistory', planningComponents, browser);
  const writes = [];
  const props = {
    id: 'goal', name: 'Vacation', revision: 4, linked: false, active: true, expanded: true,
    correction: { scope: 'owner:household', savedCents: 975, blocked: false,
      reverse: async (...args) => { writes.push(args); }, refresh: async () => props.revision },
  };
  const render = () => view.render(props).replaceAll('<!-- -->', '');
  const press = (name) => view.buttons.get(name).onPress();
  const undoLabel = dueOn ? `Undo $2.00 planned contribution to Vacation for ${formatFullDate(dueOn)}`
    : 'Undo $2.00 contribution to Vacation';
  const open = () => { render(); press(undoLabel); return render(); };
  return { view, state, writes, props, render, press, open, undoLabel };
}

test('read-only activity explains unavailable dates and rechecks them without writing', async () => {
  const { state, render, press, writes } = contributionActivity('2026-12-18');
  const entry = state.entry;
  state.entry = { ...entry, dueOn: null, canReverse: false, datesUnavailable: true };
  let reads = 0;
  state.refetch = async () => {
    reads++;
    state.entry = entry;
    return { isSuccess: true };
  };
  const unavailable = render();
  assert.match(unavailable, /Couldn’t verify planned dates.*Recorded Dec 18, 2026/);
  assert.doesNotMatch(unavailable, /Undo (planned )?contribution|Planned for/);
  press('Retry planned dates');
  await setImmediate();
  const restored = render();
  assert.match(restored, /Planned for December 18, 2026.*Undo planned contribution/);
  assert.doesNotMatch(restored, /Retry planned dates/);
  assert.equal(reads, 1);
  assert.deepEqual(writes, []);
});

test('contribution history restores keyboard focus after retry unless the reader moved', async () => {
  for (const [label, outcome] of [
    ['Retry planned dates', 'retry'],
    ['Retry planned dates', 'toggle'],
    ['Try again', 'retry'],
    ['Try again', 'moved'],
  ]) {
    const { document, Control } = keyboardFocus();
    const { state, render, view } = contributionActivity('2026-12-18', { document });
    const entry = state.entry;
    if (label === 'Try again') state.history = { error: new Error('History unavailable') };
    else state.entry = { ...entry, dueOn: null, canReverse: false, datesUnavailable: true };
    const read = Promise.withResolvers();
    state.refetch = async () => {
      state.history = { isFetching: true };
      await read.promise;
      state.history = label === 'Try again' ? { error: new Error('History still unavailable') } : {};
      if (outcome === 'toggle') state.entry = entry;
      return { isSuccess: outcome === 'toggle' };
    };

    render();
    const toggle = new Control();
    view.buttons.get('Goal activity for Vacation').ref.current = toggle;
    const retry = view.buttons.get(label);
    retry.ref.current = new Control();
    retry.ref.current.focus();
    retry.onPress();
    if (label === 'Try again') await setImmediate();
    render();
    assert.equal(view.buttons.has(label), false);
    const retryControl = new Control();
    const elsewhere = new Control();
    retry.ref.current = outcome === 'toggle' ? null : retryControl;
    document.activeElement = outcome === 'moved' ? elsewhere : document.body;
    read.resolve();
    await setImmediate();
    render();
    assert.equal(document.activeElement, outcome === 'toggle' ? toggle : outcome === 'moved' ? elsewhere : retryControl);
  }
});

test('reviewing a contribution previews the corrected balance and cancellation retires an old confirmation', async () => {
  const { open, view, render, press, writes, props, state } = contributionActivity();
  assert.match(open(), /Undo the \$2\.00 you recorded on Dec 18, 2026.*Saved now · \$9\.75.*After undo · \$7\.75.*No money moves/);
  const stale = view.buttons.get('Undo $2.00').onPress;
  press('Keep contribution');
  stale();
  assert.deepEqual(writes, []);
  open();
  stale();
  assert.deepEqual(writes, []);
  view.getDialog().close();
  assert.doesNotMatch(render(), /After undo/);
  open();
  const confirm = view.buttons.get('Undo $2.00').onPress;
  confirm();
  confirm();
  await setImmediate();
  assert.deepEqual(writes, [['manual', 200, null]]);
  assert.match(render(), /Contribution undone/);
  props.revision++;
  state.entry = { ...state.entry, canReverse: false, reversedAt: '2026-12-19T14:00:00Z' };
  assert.match(render(), /Undone Dec 19, 2026.*Recorded Dec 18, 2026.*\$2\.00 excluded/);
  assert.equal(view.buttons.has('Undo $2.00 contribution to Vacation'), false);
});

test('a reviewed planned contribution confirms the date and balance, then remains in activity as undone', async () => {
  const { open, view, render, press, writes, props, state, undoLabel } = contributionActivity('2026-12-18');
  const review = open();
  assert.equal(view.getDialog().title, 'Undo planned contribution?');
  assert.match(review, /Undo the \$2\.00 contribution planned for December 18, 2026.*Recorded Dec 18, 2026.*Saved now · \$9\.75.*After undo · \$7\.75/);
  const descriptionIds = view.buttons.get('Undo $2.00').describedBy.split(' ');
  const descriptions = [
    'Undo the $2.00 contribution planned for December 18, 2026?',
    `Recorded ${reportingTimestampFormatter('UTC')(new Date(state.entry.created_at))}`,
    'After undo · $7.75',
  ];
  assert.equal(descriptionIds.length, descriptions.length);
  for (const [index, id] of descriptionIds.entries()) assert.ok(review.includes(`<span id="${id}">${descriptions[index]}</span>`));
  assert.match(review, /No money moves.*This date stays resolved and the plan continues on its existing schedule.*record a separate contribution/);
  press('Keep contribution');
  assert.deepEqual(writes, []);
  open();
  const confirm = view.buttons.get('Undo $2.00').onPress;
  confirm();
  confirm();
  await setImmediate();
  assert.deepEqual(writes, [['planned', 200, '2026-12-18']]);
  props.revision++;
  props.correction.savedCents = 775;
  state.entry = { ...state.entry, canReverse: false, reversedAt: '2026-12-18T17:00:00Z' };
  assert.match(render(), /Undone Dec 18, 2026.*Recorded Dec 18, 2026.*Planned for December 18, 2026.*\$2\.00 excluded/);
  assert.equal(view.buttons.has(undoLabel), false);
});

test('a hidden, linked, unverified or ineligible planned entry never offers a correction', () => {
  for (const prepare of [
    ({ props }) => { props.visible = false; }, ({ props }) => { props.active = false; },
    ({ props }) => { props.linked = true; }, ({ props }) => { props.correction.blocked = true; },
    ({ props }) => { props.correction.savedCents = 199; }, ({ state }) => { state.mfaStatus = 'required'; },
    ({ state }) => { state.entry.canReverse = false; }, ({ state }) => { state.calendarReady = false; },
    ({ state }) => { state.profile.household_id = 'new-household'; },
    ({ state }) => { state.profile.id = state.user = 'new-owner'; },
  ]) {
    const fixture = contributionActivity('2026-12-18');
    prepare(fixture);
    assert.doesNotMatch(fixture.render(), /Undo planned contribution/);
  }
  const { open, view, writes } = contributionActivity('2026-12-18');
  open();
  const late = view.buttons.get('Undo $2.00').onPress;
  view.unmount();
  late();
  assert.deepEqual(writes, []);
});

test('a planned Undo confirmation is retired when the same owner signs in again', () => {
  for (const renderBeforeConfirm of [false, true]) {
    const { open, view, render, state, writes } = contributionActivity('2026-12-18');
    open();
    const late = view.buttons.get('Undo $2.00').onPress;
    state.sessionScope = {};
    if (renderBeforeConfirm) assert.doesNotMatch(render(), /After undo/);
    late();
    assert.deepEqual(writes, []);
    assert.doesNotMatch(render(), /After undo/);
  }
});

test('hiding goal activity retires the Undo confirmation even when the same session returns', async () => {
  const { open, view, render, state, writes } = contributionActivity('2026-12-18');
  const scope = state.sessionScope;
  open();
  const stale = view.buttons.get('Undo $2.00').onPress;

  // Disconnect the layout effects while preserving the render state, as Activity does.
  view.unmount();
  stale();
  assert.deepEqual(writes, []);
  render();
  stale();
  assert.equal(state.sessionScope, scope);
  assert.deepEqual(writes, []);
  assert.doesNotMatch(render(), /After undo/);

  open();
  stale();
  assert.deepEqual(writes, []);
  view.buttons.get('Undo $2.00').onPress();
  await setImmediate();
  assert.deepEqual(writes, [['planned', 200, '2026-12-18']]);
});

test('a lost or stale contribution Undo requires a fresh read before another review, never an automatic write', async () => {
  for (const code of ['40001', undefined]) {
    const { open, props, press, render } = contributionActivity('2026-12-18');
    let writes = 0;
    let reads = 0;
    props.correction.reverse = async () => { writes++; throw Object.assign(new Error('hidden detail'), { code }); };
    props.correction.refresh = async () => { if (++reads === 1) throw new Error('offline'); return props.revision; };
    open();
    press('Undo $2.00');
    await setImmediate();
    const failure = render();
    assert.match(failure, code ? /This goal changed/ : /Couldn’t confirm/);
    assert.doesNotMatch(failure, /Undo planned contribution|hidden detail/);
    press('Check goal activity');
    await setImmediate();
    assert.doesNotMatch(render(), /Undo planned contribution/);
    press('Check goal activity');
    await setImmediate();
    assert.match(render(), /Undo planned contribution/);
    assert.equal(writes, 1);
    assert.equal(reads, 2);
  }
});

test('checking a lost Undo reply shows the reversed entry on the newer goal revision without another write', async () => {
  const { open, props, press, render, state, view } = contributionActivity('2026-12-18');
  const latest = Promise.withResolvers();
  const writes = [];
  let reads = 0;
  props.correction.reverse = async (...args) => { writes.push(args); throw new Error('Lost synthetic reply'); };
  props.correction.refresh = () => { reads++; return latest.promise; };
  open();
  const confirm = view.buttons.get('Undo $2.00').onPress;
  confirm();
  await setImmediate();
  assert.match(render(), /Couldn’t confirm the change/);

  press('Check goal activity');
  assert.match(render(), /Checking goal activity…/);
  props.revision++;
  props.correction.savedCents = 775;
  state.entry = { ...state.entry, canReverse: false, reversedAt: '2026-12-18T17:00:00Z' };
  latest.resolve(props.revision);
  await setImmediate();
  confirm();
  assert.match(render(), /Undone Dec 18, 2026.*Planned for December 18, 2026.*\$2\.00 excluded/);
  assert.equal(view.buttons.has('Check goal activity'), false);
  assert.equal(view.buttons.has('Undo $2.00'), false);
  assert.equal(view.buttons.has('Keep contribution'), false);
  assert.equal(reads, 1);
  assert.deepEqual(writes, [['planned', 200, '2026-12-18']]);
});

test('when another device has changed the goal a rejected Undo explains the new balance after refresh', async () => {
  for (const code of ['40001', undefined]) {
    const { open, render, props, state, press } = contributionActivity();
    const write = Promise.withResolvers();
    props.correction.reverse = () => write.promise;
    open();
    press('Undo $2.00');
    props.revision++;
    props.correction.savedCents = 3801;
    state.entry.canReverse = false;
    render();
    write.reject(Object.assign(new Error('old review'), { code }));
    await setImmediate();
    assert.match(render(), /This goal changed.*\$2\.00 contribution is still recorded.*latest balance is \$38\.01/);
    press('Dismiss update');
    assert.doesNotMatch(render(), /This goal changed|Undo contribution/);
  }
});

test('private contribution activity shows both dates for a recurring addition while requiring MFA', () => {
  const profile = { id: 'owner', household_id: 'household', timezone: 'UTC' };
  const entries = [
    { id: 'recurring', created_at: '2026-12-20T14:45:00Z', amount_cents: 1250, dueOn: '2026-12-15' },
    { id: 'manual', created_at: '2026-12-18T16:45:00Z', amount_cents: 200, dueOn: null },
  ];
  let mfaStatus = 'required';
  const view = budgetView('ContributionHistory', {
    '@mintea/core': { formatFullDate, reportingTimestampFormatter, profileQuery: () => ({ queryKey: ['profile'] }) },
    '@tanstack/react-query': {
      useQuery: ({ queryKey, enabled }) => queryKey[0] === 'profile' ? { data: profile, isSuccess: true }
        : { data: enabled ? entries : undefined, isPending: !enabled },
    },
    '../../lib/auth': { useAuth: () => ({ session: { user: { id: 'owner' } }, mfaStatus }) },
    './SavingsTransferEvidence': { SavingsTransferEvidence: empty },
  }, 'ContributionHistory', planningComponents);
  const props = { id: 'goal', name: 'Emergency savings', revision: 4, linked: false, active: true };
  view.render(props);
  view.buttons.get('Goal activity for Emergency savings').onPress();
  assert.doesNotMatch(view.render(props), /Planned for|Recorded Dec/);
  mfaStatus = 'ready';
  const markup = view.render(props).replaceAll('<!-- -->', '');
  assert.match(markup, /Recorded Dec 20, 2026.*Planned for December 15, 2026.*\$12\.50.*Recorded Dec 18, 2026.*\$2\.00/);
  assert.equal(markup.match(/Planned for/g).length, 1);
});

function savingsDeadlineView() {
  let view;
  const focus = [];
  const field = (props) => { view.fields.set(props.label, props); return props.error ?? null; };
  view = budgetView('SavingsDeadlineDialog', {
    'react-native': { Text: semanticText, View: pass, Platform: { OS: 'web' } },
    '@mintea/core': {
      ...planning, formatFullDate, formatMoney, savingsGoalForProjection, formatBudgetAmount: budget.formatBudgetAmount,
    },
    '../budget/BudgetDialog': {
      BudgetDialog: ({ children, title, headingLevel }) => createElement('section', null, createElement(`h${headingLevel ?? 1}`, null, title), children),
    },
    '../../lib/useInlineFocus': { useInlineFocus: () => ({ target: () => undefined, request: (key) => focus.push(key) }) },
    '../DateInput': { DateInput: field },
    './fields': { MoneyField: field, readPlanMoney: parseBudgetAmount },
  }, 'SavingsDeadlineDialog', planningComponents);
  return { ...view, focus };
}

test('Plan by date previews a monthly estimate and saves the chosen cent-rounded amount with the date', async () => {
  const goal = {
    ...privateGoal, targetCents: 100_001, savedCents: 10_000, monthlyCents: 30_000, targetDate: null,
  };
  const writes = [];
  const view = savingsDeadlineView();
  const props = {
    goal, today: '2027-12-29', onSave: async (...args) => { writes.push(args); }, onClose() {},
  };
  const render = () => view.render(props).replaceAll('<!-- -->', '');
  render();
  view.fields.get('Monthly amount for estimate (USD)').onChange('450.01');
  assert.match(render(), /Estimated completion February 29, 2028/);
  view.fields.get('Monthly amount for estimate (USD)').onChange('300.00');
  render();
  view.fields.get('Target date').onChange('2028-02-28');
  assert.match(render(), /\$900\.01per month until funded/);
  view.fields.get('Target date').onChange('2028-02-29');
  assert.match(render(), /\$450\.01per month until funded/);
  view.fields.get('Monthly amount for estimate (USD)').onChange('400.00');
  assert.match(render(), /\$900\.00 estimated by February 29, 2028/);
  assert.deepEqual(writes, []);
  view.buttons.get('Use this monthly amount').onPress();
  const reviewed = render();
  assert.match(reviewed, /<h2>Plan by date.*<h3>On track at the current rate<\/h3>.*<h4>Monthly estimate<\/h4>/);
  assert.doesNotMatch(reviewed, /<h1>/);
  assert.deepEqual(view.focus, ['estimate']);
  assert.equal(view.fields.get('Monthly amount for estimate (USD)').value, '450.01');
  assert.deepEqual(writes, []);
  view.buttons.get('Save date and monthly estimate').onPress();
  await setImmediate();
  assert.deepEqual(writes, [[goal, { targetDate: '2028-02-29', monthlyCents: 45_001 }]]);
});

test('Plan by date withholds a suggested pace when the reporting month or linked funding changes', async () => {
  const goal = {
    ...privateGoal, revision: 3, targetCents: 100_001, targetDate: '2028-02-29', savedCents: 1111, monthlyCents: 30_000,
    funding: { status: 'available', accountId: 'cash', allocatedCents: 10_000 },
  };
  const writes = [];
  const view = savingsDeadlineView();
  const props = { goal, today: '2027-12-31', onSave: async (...args) => { writes.push(args); }, onClose() {} };
  view.render(props);
  view.buttons.get('Use this monthly amount').onPress();
  view.render(props);
  assert.equal(view.fields.get('Monthly amount for estimate (USD)').value, '450.01');
  const nextMonth = { ...props, today: '2028-01-01' };
  assert.match(view.render(nextMonth), /reporting month changed/);
  assert.equal(view.buttons.get('Save monthly estimate').disabled, true);
  assert.equal(view.buttons.has('Use this monthly amount'), false);
  view.buttons.get('Review updated goal').onPress();
  view.render(nextMonth);
  view.buttons.get('Use this monthly amount').onPress();
  view.render(nextMonth);
  assert.equal(view.fields.get('Monthly amount for estimate (USD)').value, '900.01');
  view.buttons.get('Save monthly estimate').onPress();
  await setImmediate();
  assert.deepEqual(writes, [[goal, { targetDate: '2028-02-29', monthlyCents: 90_001 }]], 'saving keeps the linked goal’s original manual balance');

  const lost = { ...nextMonth, goal: { ...goal, funding: { status: 'account-unavailable', accountId: null } } };
  assert.match(view.render(lost), /Verify the linked account balance/);
  assert.equal(view.buttons.get('Save monthly estimate').disabled, true);
  view.buttons.get('Review updated goal').onPress();
  view.render(lost);
  assert.equal(view.fields.get('Monthly amount for estimate (USD)').value, '300.00');
  assert.equal(view.buttons.has('Use this monthly amount'), false);
  view.fields.get('Target date').onChange('2028-03-31');
  view.render(lost);
  view.buttons.get('Save target date').onPress();
  await setImmediate();
  assert.deepEqual(writes.at(-1), [lost.goal, { targetDate: '2028-03-31', monthlyCents: 30_000 }]);
});

test('private goal cards show the remaining amount, deadline pace, and the source of linked progress', () => {
  const { QueryClient } = require('@tanstack/react-query');
  const goal = {
    ...privateGoal, name: 'A long name for next year’s savings', savedCents: 50_000,
    targetCents: 100_000, monthlyCents: 5_000, targetDate: '2027-02-28',
  };
  const view = privateSavingsView(new QueryClient());
  const dated = view.render({ ...privateSavingsProps, goals: [goal] }).replaceAll('<!-- -->', '');
  assert.match(dated, /<h2>Private savings goals<\/h2>.*<h3>A long name.*<\/h3>.*Saved\$500\.00Target savings\$1,000\.00.*\$500\.00 still needed.*Target February 28, 2027.*\$250\.00 per month needed/s);
  assert.doesNotMatch(dated, /<h1>/);
  assert.match(dated, /Estimated Oct 2027 at \$50\.00 per month/);
  assert.ok(view.buttons.has(`Review pace for ${goal.name}`));
  const local = view.render({ ...privateSavingsProps, synced: false, goals: [{ ...goal, targetDate: null, revision: undefined }] });
  assert.match(local, /\$500\.00 still needed.*Estimated Oct 2027/s);
  assert.ok(view.buttons.has(`Add contribution for ${goal.name}`));

  const linked = view.render({ ...privateSavingsProps, goals: [{
    ...goal,
    funding: {
      status: 'available', accountName: 'Household savings', basis: 'recorded', allocatedCents: 20_000, observedOn: '2026-12-20',
    },
  }] }).replaceAll('<!-- -->', '');
  assert.match(linked, /Household savings · Recorded account balance as of December 20, 2026.*Counted toward goal\$200\.00Target savings\$1,000\.00.*\$800\.00 still needed/s);
  assert.equal(view.buttons.has(`Add contribution for ${goal.name}`), false);
  const paused = view.render({ ...privateSavingsProps, goals: [{
    ...goal, funding: { status: 'account-unavailable', accountName: null, accountId: null },
  }] });
  assert.match(paused, /Tracking paused · Linked account unavailable/);
  assert.doesNotMatch(paused, /\$500\.00|Household savings|still needed/);
});

test('a paused goal separates balance recovery from changing the account link', () => {
  const { QueryClient } = require('@tanstack/react-query');
  const view = privateSavingsView(new QueryClient(), { platform: 'ios', width: 320, fontScale: 1.5 });
  const account = { id: 'cash', owner_user_id: 'owner', name: 'Private savings account', type: 'depository',
    is_asset: true, is_manual: true, plaid_item_id: null, currency: 'USD', current_balance_cents: 314_159 };
  const goal = { ...privateGoal, funding: { accountId: account.id, status: 'balance-unavailable',
    accountName: account.name, allocatedCents: account.current_balance_cents, basis: null } };
  const managed = [];
  const render = () => view.render({ ...privateSavingsProps, goals: [goal], onManageFunding: (entry) => managed.push(entry.id) });
  const balanceRoute = { pathname: '/account/[id]', params: { id: 'cash' } };

  view.fundingAccess.checking = true;
  assert.match(render(), /Checking the linked account/);
  assert.equal(view.buttons.has('Update balance for Emergency savings'), false);
  view.fundingAccess.checking = false;
  view.fundingAccess.paused = true;
  assert.match(render(), /Reconnect to check the linked account/);
  assert.equal(view.buttons.has('Update balance for Emergency savings'), false);
  view.fundingAccess.paused = false;
  view.fundingAccess.error = new Error('Account check failed');
  let retries = 0;
  view.fundingAccess.retry = () => { retries++; };
  assert.match(render(), /Couldn’t check the linked account.*Retry account check.*Target savings/);
  view.buttons.get('Retry account check for Emergency savings').onPress();
  assert.equal(retries, 1);

  view.fundingAccess.error = null;
  view.fundingAccess.accounts = [account];
  const manual = render();
  assert.match(manual, /Tracking paused · Balance needs an update.*Confirm or edit today’s balance.*Update balance.*Target savings.*Manage account link/);
  assert.equal(manual.match(/Update balance/g)?.length, 1);
  assert.doesNotMatch(manual, /Private savings account|\$3,141\.59/);
  view.buttons.get('Update balance for Emergency savings').onPress();
  assert.deepEqual(view.routes.splice(0), [{ ...balanceRoute, params: { id: 'cash', focus: 'balance' } }]);
  assert.deepEqual(view.nativeReturns, ['balance']);
  assert.equal(typeof view.modalFocus[0].fallback, 'function');
  assert.deepEqual(managed, []);
  view.buttons.get('Manage account link for Emergency savings').onPress();
  assert.deepEqual(managed, [goal.id]);
  assert.deepEqual(view.routes, []);

  view.fundingAccess.accounts = [{ ...account, is_manual: false, plaid_item_id: 'linked-bank' }];
  const bank = render();
  assert.match(bank, /Tracking paused.*Bank balances update through the bank connection.*View bank account.*Target savings.*Manage account link/);
  assert.doesNotMatch(bank, /Confirm today’s balance|Update balance/);
  view.buttons.get('View bank account for Emergency savings').onPress();
  assert.deepEqual(view.routes.splice(0), [balanceRoute]);

  view.fundingAccess.accounts = [{ ...account, owner_user_id: 'other', visibility: 'family', is_manual: false, plaid_item_id: 'linked-bank' }];
  assert.match(render(), /Ask the connection owner to refresh the bank balance.*View bank account/);
  view.buttons.get('View bank account for Emergency savings').onPress();
  assert.deepEqual(view.routes.splice(0), [balanceRoute]);

  view.fundingAccess.accounts = [{ ...account, owner_user_id: 'other', visibility: 'family' }];
  assert.match(render(), /Ask the account owner to confirm the balance.*Open account.*Manage account link/);
  assert.equal(view.buttons.has('Update balance for Emergency savings'), false);

  view.fundingAccess.accounts = [{ ...account, is_hidden: true }];
  const unavailable = render();
  assert.match(unavailable, /Tracking paused · Linked account unavailable.*Manage account link.*Target savings/);
  assert.equal(unavailable.match(/Manage account link/g)?.length, 1);
  assert.doesNotMatch(unavailable, /Private savings account|\$3,141\.59|Update balance|View bank account|Open account/);
  assert.deepEqual(view.routes, []);
});

test('a single desktop goal exposes its completion estimate and one directly controlled projection', () => {
  const { QueryClient } = require('@tanstack/react-query');
  const goal = { ...privateGoal, name: 'Emergency fund', savedCents: 50_000, targetCents: 100_000, monthlyCents: 5_000 };
  const props = { ...privateSavingsProps, goals: [goal] };
  const view = privateSavingsView(new QueryClient(), { width: 1440 });
  const initial = view.render(props).replaceAll('<!-- -->', '');
  assert.match(initial, /Saved\$500\.00Target savings\$1,000\.00.*\$500\.00 still needed.*Estimated completionOct 2027In 10 months at \$50\.00 per month/);
  assert.ok(view.views.some((value) => value.includes('flex-row items-stretch')));
  assert.ok(view.views.every((value) => !value.includes('max-w-[680px]')));
  assert.ok(view.buttons.has('Review pace for Emergency fund'));
  assert.ok(view.buttons.has('Add contribution for Emergency fund'));
  assert.equal(view.charts.length, 0);
  const collapsed = view.buttons.get('View projection for Emergency fund');
  assert.equal(collapsed.accessibilityState.expanded, false);
  collapsed.onPress();

  const expanded = view.render(props);
  const disclosure = view.buttons.get('Hide projection for Emergency fund');
  assert.equal(disclosure.accessibilityState.expanded, true);
  assert.match(expanded, new RegExp(`id="${disclosure.controls}">Projected savings trajectory`));
  assert.equal(view.charts.length, 1);
  assert.deepEqual(view.charts[0].series.at(-1), { date: '2027-10-31', valueCents: 100_000 });
  assert.equal(view.charts[0].valuesHeadingLevel, 4);
  view.buttons.get('Goal options for Emergency fund').onPress();
  view.render(props);
  assert.equal(view.charts.length, 1);
  assert.ok(view.buttons.has('Edit goal for Emergency fund'));
  view.buttons.get('Hide projection for Emergency fund').onPress();
  view.render(props);
  assert.equal(view.charts.length, 0);
  assert.ok(view.buttons.has('View projection for Emergency fund'));
});

test('desktop goals preserve large amounts and withhold projections for complete, unfunded or paused goals', () => {
  const { QueryClient } = require('@tanstack/react-query');
  const view = privateSavingsView(new QueryClient(), { width: 1440 });
  const render = (goal) => view.render({ ...privateSavingsProps, goals: [goal] });
  const unplanned = render(privateGoal);
  assert.ok(unplanned.includes(formatMoney(privateGoal.savedCents)));
  assert.ok(unplanned.includes(formatMoney(privateGoal.targetCents)));
  assert.match(unplanned, /Set a monthly estimate/);
  assert.ok(view.buttons.has('Plan by date for Emergency savings'));
  assert.equal(view.buttons.has('View projection for Emergency savings'), false);
  const completed = render({ ...privateGoal, savedCents: privateGoal.targetCents });
  assert.equal(completed.match(/Goal reached/g).length, 1);
  assert.doesNotMatch(completed, /still needed|Estimated completion/);
  const paused = render({ ...privateGoal, funding: { status: 'account-unavailable', accountName: null, accountId: null } });
  assert.match(paused, /Tracking paused · Linked account unavailable.*Estimate unavailable/);
  assert.ok(!paused.includes(formatMoney(privateGoal.savedCents)));
  assert.equal(view.charts.length, 0);
});

test('narrow web, large text, native and multiple goals retain the compact controls', () => {
  const { QueryClient } = require('@tanstack/react-query');
  const goal = { ...privateGoal, savedCents: 50_000, targetCents: 100_000, monthlyCents: 5_000 };
  for (const { goals = [goal], ...layout } of [
    { width: 390 }, { width: 1440, fontScale: 2 }, { width: 1440, platform: 'ios' },
    { width: 1440, goals: [goal, { ...goal, id: 'next', name: 'Next goal' }] },
  ]) {
    const view = privateSavingsView(new QueryClient(), layout);
    const props = { ...privateSavingsProps, goals };
    assert.doesNotMatch(view.render(props), /Estimated completion/);
    assert.equal(view.buttons.has('View projection for Emergency savings'), false);
    if (goals.length > 1) assert.ok(view.views.some((value) => value.includes('lg:w-[48.5%]')));
    view.buttons.get('Goal options for Emergency savings').onPress();
    view.render(props);
    view.buttons.get('View projection for Emergency savings').onPress();
    view.render(props);
    assert.equal(view.charts[0].height, 120);
  }
});

const contributionToday = privateSavingsProps.today;
const contributionSchedule = {
  id: 'plan', cadence: 'weekly', amountCents: 500, recordedCount: 1, firstDueOn: '2026-12-15',
};

class SavingsContributionReviewChanged extends Error {}

function recurringContributionPlanner(browser) {
  const initial = { plan: null, reportingDate: contributionToday, lastResolvedOn: null, linked: false };
  const data = { status: initial, serverStatus: initial, user: 'owner', household: 'household', sessionScope: {}, timeZone: 'UTC',
    today: contributionToday, wallDate: contributionToday, revision: privateGoal.revision, active: true, visible: true,
    recent: null, history: { isSuccess: true, data: null } };
  const writes = [];
  const inputs = new Map();
  let queryFn;
  let historyQuery;
  let planReads = 0;
  function input(props) { inputs.set(props.label, props); return null; }
  async function readHistory() {
    assert.equal(historyQuery.enabled, true);
    data.history = { isFetching: true };
    try {
      const match = await historyQuery.queryFn({ signal: new AbortController().signal });
      data.history = { isSuccess: true, data: match };
    } catch (error) {
      data.history = { isError: true, error };
    }
  }
  const queryClient = {
    async invalidateQueries() { await data.invalidate?.(); },
    getQueryData: () => [{ id: privateGoal.id, revision: data.revision }],
    async fetchQuery(options) {
      const fresh = await options.queryFn({ signal: new AbortController().signal });
      data.status = fresh;
      return fresh;
    },
  };
  const view = budgetView('SavingsContributionPlan', {
    '../DialogFocusReturn': { DialogFocusReturn: ({ section }) => { data.checkTarget = section; return null; } },
    '@mintea/core': {
      ...planning, formatBudgetAmount: budget.formatBudgetAmount, formatFullDate, formatMoney, reportingTimestampFormatter,
      isSavingsSyncUnavailable: () => false, profileQuery: () => ({ queryKey: ['profile'] }), syncedSavingsGoalsKey: () => ['goals'],
      tryToIsoDateInTimeZone: () => data.wallDate, SavingsContributionReviewChanged,
      async findRecentSavingsContribution(_client, scope, amount, signal) {
        return data.readRecent ? await data.readRecent(scope, amount, signal) : data.recent;
      },
      async readSavingsContributionPlan(_client, _scope, signal) {
        planReads++;
        return await data.read?.(signal) ?? data.serverStatus;
      },
      async checkSavingsContributionOccurrence(_client, scope, occurrence, signal) {
        return data.checkDecision(scope, occurrence, signal);
      },
      async saveSavingsContributionPlan(_client, scope, plan, signal) {
        writes.push({ scope, plan, signal });
        await data.write?.(plan, signal);
      },
      async resolveSavingsContributionOccurrence(_client, scope, occurrence, signal) {
        writes.push({ scope, occurrence, signal });
        await data.resolve?.(occurrence, signal);
      },
    },
    '@tanstack/react-query': {
      onlineManager: { isOnline: () => true },
      useQuery: (options) => {
        if (options.queryKey[0] === 'profile') return { isSuccess: true,
          data: { id: data.user, household_id: data.household, timezone: data.timeZone } };
        if (options.queryKey[0] === 'due-contribution-history') {
          historyQuery = options;
          return { ...data.history, refetch: readHistory };
        }
        queryFn = options.queryFn;
        return { isSuccess: true, data: data.status };
      },
      useMutation: (options) => ({ isPending: false, async mutateAsync(input) {
        await data.beforeMutation?.();
        return options.mutationFn(input);
      } }),
      useQueryClient: () => queryClient,
    },
    '../../lib/auth': { useAuth: () => {
      const scope = data.sessionScope;
      return { session: { user: { id: data.user } }, mfaStatus: 'ready', sessionScope: scope,
        isCurrentSession: () => data.sessionScope === scope };
    } },
    '../../lib/requestDeadline': { withQueryDeadline, withRequestDeadline },
    '../DateInput': { DateInput: input },
    './fields': { MoneyField: input, readPlanMoney: parseBudgetAmount },
  }, 'SavingsContributionPlan', planningComponents, browser);
  function setPlan(plan, linked = false) {
    data.status = { ...data.status, plan, linked };
    data.serverStatus = data.status;
  }
  return { ...view, data, inputs, writes, setPlan, readHistory, planReads: () => planReads, readPlan: (signal) => queryFn({ signal }),
    render() {
      inputs.clear();
      return view.render({
        goal: { ...privateGoal, savedCents: 5000 },
        revision: data.revision, today: data.today, active: data.active, visible: data.visible, disabled: false,
        renderActions: (separate, setup) => createElement('section', null, separate ? 'Separate manual entry' : 'Goal actions', setup),
      });
    },
    press(label) {
      const button = view.buttons.get(label);
      assert.ok(button && !button.disabled, label);
      button.onPress();
    },
  };
}

const upcomingContribution = { ...contributionSchedule, nextDueOn: '2026-12-29', dueCount: 0 };
const overdueContribution = { ...contributionSchedule, nextDueOn: '2026-12-15', dueCount: 2 };
const manageContribution = 'Manage plan for Emergency savings';
const reviewContribution = 'Review due contribution for Emergency savings';
const recentContribution = { id: 'recent-deposit', created_at: '2026-12-20T18:30:00Z' };
const nearContributionCutoff = new Date(contributionToday + 'T18:29:59Z');

function openDueContribution(view) {
  view.setPlan(overdueContribution);
  view.render();
  view.press(reviewContribution);
  view.render();
}

function editContributionAmount(view) {
  view.setPlan(upcomingContribution);
  view.render();
  view.press(manageContribution);
  view.render();
  view.inputs.get('Amount per contribution').onChange('10');
  view.render();
}

test('recurring savings offers one setup action and keeps due, upcoming, and linked plans actionable', () => {
  const view = recurringContributionPlanner();
  const unconfigured = view.render();
  assert.match(unconfigured, /Goal actions.*Set up recurring contributions/);
  assert.equal(unconfigured.match(/Set up recurring contributions/g).length, 1);
  assert.doesNotMatch(unconfigured, /Contribution plan|due date/);
  view.press('Set up recurring contributions for Emergency savings');
  view.render();
  assert.ok(view.buttons.has('Save contribution plan'));
  view.press('Close');

  view.setPlan(upcomingContribution);
  assert.match(view.render(), /Separate manual entry.*\$5\.00 · Weekly · 1 recorded.*Next due December 29, 2026/);
  assert.ok(view.buttons.has(manageContribution));
  assert.equal(view.buttons.has('Set up recurring contributions for Emergency savings'), false);

  view.setPlan(overdueContribution);
  assert.match(view.render(), /Contribution due.*Oldest due December 15, 2026.*2 due/);
  view.press('Review due contribution for Emergency savings');
  assert.match(view.render(), /Tracked savings after recording \$55\.00/);
  assert.ok(view.buttons.has('Skip this due date'));
  view.press('Close');

  view.setPlan(overdueContribution, true);
  assert.match(view.render(), /Contribution plan paused.*Due dates stay open while you track a linked balance/);
  assert.equal(view.buttons.has('Review due contribution for Emergency savings'), false);
  assert.ok(view.buttons.has(manageContribution));
  view.setPlan(null, true);
  assert.equal(view.render(), '<section>Goal actions</section>');
});

test('resolving existing due contributions unlocks recurring schedule edits at the reviewed amounts', async () => {
  const view = recurringContributionPlanner();
  view.setPlan(overdueContribution);
  view.render();
  view.press(manageContribution);
  assert.match(view.render(), /Record or skip the due contributions before changing the plan/);
  assert.equal(view.inputs.has('Amount per contribution'), false);
  assert.equal(view.inputs.has('First contribution date'), false);
  assert.equal(view.buttons.has('Weekly'), false);
  assert.equal(view.buttons.has('Save contribution plan'), false);
  view.press('Review oldest due date');
  assert.match(view.render(), /\$5\.00 due December 15, 2026/);
  view.data.resolve = () => {
    view.data.revision++;
    view.data.serverStatus = { ...view.data.status, plan: { ...overdueContribution, nextDueOn: '2026-12-22', dueCount: 1 } };
  };
  view.press('Skip this due date');
  await setImmediate();
  assert.deepEqual(view.writes.map(({ occurrence }) => occurrence), [{ planId: 'plan', dueOn: '2026-12-15', amountCents: 500, record: false }]);

  view.render();
  view.press('Review due contribution for Emergency savings');
  assert.match(view.render(), /\$5\.00 due December 22, 2026/);
  view.data.resolve = () => {
    view.data.revision++;
    view.data.serverStatus = { ...view.data.status, plan: upcomingContribution };
  };
  view.press('Record this contribution');
  await setImmediate();
  assert.deepEqual(view.writes[1].occurrence, { planId: 'plan', dueOn: '2026-12-22', amountCents: 500, record: true });
  view.render();
  view.press(manageContribution);
  view.render();
  assert.ok(view.inputs.has('Amount per contribution'));
  assert.ok(view.inputs.has('First contribution date'));
  assert.ok(view.buttons.has('Weekly'));
});

test('the plan shows the revised recorded count and drops its recording notice after a planned Undo', async () => {
  const view = recurringContributionPlanner();
  const dueToday = { ...contributionSchedule, firstDueOn: '2026-12-14', nextDueOn: contributionToday, dueCount: 1 };
  const nextWeek = { ...dueToday, nextDueOn: '2026-12-28', dueCount: 0, recordedCount: 2 };
  view.setPlan(dueToday);
  assert.match(view.render(), /1 recorded.*Oldest due December 21, 2026/);
  view.press(reviewContribution);
  view.render();
  view.data.resolve = () => {
    view.data.revision++;
    view.data.serverStatus = { ...view.data.status, lastResolvedOn: contributionToday, plan: nextWeek };
  };
  view.press('Record this contribution');
  await setImmediate();
  const recorded = view.render();
  assert.match(recorded, /2 recorded.*Next due December 28, 2026/);
  assert.match(recorded, /Contribution recorded\. Open Goal activity to review or undo it/);

  view.data.revision++;
  view.setPlan({ ...nextWeek, recordedCount: 1 });
  const undone = view.render();
  assert.match(undone, /Separate manual entry.*1 recorded.*Next due December 28, 2026/);
  assert.doesNotMatch(undone, /Contribution recorded|Review due contribution/);
});

test('a delayed attempt to record an undone date reads the current plan without a second write', async () => {
  const view = recurringContributionPlanner();
  const dueToday = { ...contributionSchedule, firstDueOn: '2026-12-14', nextDueOn: contributionToday, dueCount: 1 };
  view.setPlan(dueToday);
  view.render();
  view.press(reviewContribution);
  view.render();
  view.data.resolve = () => { throw Object.assign(new Error('Hidden server detail'), { code: 'MT410' }); };
  view.data.invalidate = () => {
    view.data.revision += 2;
    view.data.serverStatus = { ...view.data.status, lastResolvedOn: contributionToday,
      plan: { ...dueToday, nextDueOn: '2026-12-28', dueCount: 0 } };
  };
  view.press('Record this contribution');
  await setImmediate();
  const markup = view.render();
  assert.match(markup, /1 recorded.*Next due December 28, 2026/);
  assert.match(markup, /The \$5\.00 contribution for December 21, 2026 was already undone\. The planned date stays resolved/);
  assert.doesNotMatch(markup, /Hidden server detail|Couldn’t confirm|Record this contribution|Review due contribution/);
  assert.equal(view.planReads(), 1);
  assert.equal(view.writes.length, 1);
});

test('resolving the last due date returns focus to Manage plan when the reader has not moved', async () => {
  for (const action of ['Record this contribution', 'Skip this due date']) {
    for (const moveFocus of [false, true]) {
      const body = {};
      const elsewhere = {};
      const document = { body, activeElement: body, visibilityState: 'visible' };
      const view = recurringContributionPlanner({ document });
      openDueContribution(view);
      const manage = { focus() { document.activeElement = manage; } };
      view.buttons.get(manageContribution).ref.current = manage;
      const reply = Promise.withResolvers();
      view.data.read = () => reply.promise;

      view.press(action);
      await setImmediate();
      assert.match(view.render(), /Checking current contribution plan/);
      assert.equal(view.buttons.get(manageContribution).disabled, true);
      if (moveFocus) document.activeElement = elsewhere;

      reply.resolve({ ...view.data.status, plan: { ...overdueContribution, nextDueOn: null, dueCount: 0 } });
      await setImmediate();
      assert.match(view.render(), /This plan reached the last supported date/);
      assert.equal(view.buttons.has(reviewContribution), false);
      assert.equal(view.buttons.get(manageContribution).disabled, false);
      assert.equal(document.activeElement, moveFocus ? elsewhere : manage);
      assert.equal(view.planReads(), 1);
    }
  }
});

test('a recent matching contribution offers a separate deposit and a skip with distinct ledger outcomes', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: nearContributionCutoff });
  for (const record of [false, true]) {
    const view = recurringContributionPlanner();
    view.data.readRecent = ({ id, revision, userId, householdId }, amount, signal) => {
      assert.equal(id, privateGoal.id);
      assert.equal(revision, privateGoal.revision);
      assert.equal(userId, view.data.user);
      assert.equal(householdId, view.data.household);
      assert.equal(amount, contributionSchedule.amountCents);
      assert.equal(signal.aborted, false);
      return recentContribution;
    };
    openDueContribution(view);
    assert.match(view.render(), /<span aria-live="polite" aria-atomic="true"><\/span>/);
    await view.readHistory();
    assert.match(view.render(), /<span aria-live="polite" aria-atomic="true">You already recorded \$5\.00 on Dec 20, 2026.*6:30 PM UTC.*Skip this due date if it was the same deposit\.<\/span>/);
    assert.equal(view.buttons.has('Record this contribution'), false);
    assert.equal(view.buttons.get('Skip this due date').variant, 'primary');
    view.press(record ? 'Record a separate $5.00 deposit' : 'Skip this due date');
    await setImmediate();
    assert.deepEqual(view.writes.map(({ occurrence }) => occurrence), [
      { planId: 'plan', dueOn: '2026-12-15', amountCents: 500, record },
    ]);
  }
});

test('a due contribution waits for history and stale confirmation cannot record after a reversal changes the goal', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: nearContributionCutoff });
  const view = recurringContributionPlanner();
  view.data.history = { isFetching: true };
  openDueContribution(view);
  assert.match(view.render(), /Checking recent contributions/);
  assert.equal(view.buttons.get('Record this contribution').disabled, true);
  assert.equal(view.buttons.get('Skip this due date').disabled, false);
  view.data.readRecent = () => { throw new Error('Unavailable'); };
  await view.readHistory();
  assert.match(view.render(), /Couldn’t check recent contributions/);
  assert.equal(view.buttons.get('Record this contribution').disabled, true);

  view.data.readRecent = undefined;
  view.data.recent = recentContribution;
  await view.readHistory();
  view.render();
  const stale = view.buttons.get('Record a separate $5.00 deposit').onPress;
  view.data.revision++;
  // The reversed entry no longer qualifies as an active match.
  view.data.recent = null;
  assert.match(view.render(), /This goal or due date changed/);
  stale();
  assert.deepEqual(view.writes, []);

  assert.match(view.render(), /Check current plan/);
  view.press('Check current plan');
  await setImmediate();
  openDueContribution(view);
  await view.readHistory();
  assert.doesNotMatch(view.render(), /You already recorded|Record a separate/);
  view.press('Record this contribution');
  await setImmediate();
  assert.equal(view.writes.length, 1);
  assert.equal(view.writes[0].scope.revision, view.data.revision);
  assert.equal(view.writes[0].occurrence.record, true);
});

test('the scheduled contribution match expires in the visible review and after resuming the same day', async (t) => {
  const expiresAt = Number(nearContributionCutoff) + 1001;
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: nearContributionCutoff });
  const timers = t.mock.method(globalThis, 'setTimeout');
  const cancelTimers = t.mock.method(globalThis, 'clearTimeout');

  for (const suspend of [false, true]) {
    t.mock.timers.setTime(Number(nearContributionCutoff));
    const view = recurringContributionPlanner();
    view.data.recent = recentContribution;
    openDueContribution(view);
    await view.readHistory();
    const priorTimers = timers.mock.callCount();
    assert.match(view.render(), /You already recorded/);
    assert.equal(timers.mock.calls[priorTimers].arguments[1], 1001);
    const timer = timers.mock.calls[priorTimers].result;
    if (suspend) {
      view.data.visible = false;
      view.render();
      assert.equal(cancelTimers.mock.calls.at(-1).arguments[0], timer);
      t.mock.timers.setTime(expiresAt);
      view.data.visible = true;
    } else {
      t.mock.timers.tick(1000);
      assert.match(view.render(), /You already recorded/);
      t.mock.timers.tick(1);
    }
    assert.doesNotMatch(view.render(), /You already recorded|Record a separate/);
    assert.equal(view.buttons.get('Record this contribution').disabled, false);
    view.unmount();
  }
});

test('an expired separate-deposit action cannot write before the scheduled contribution UI updates', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: nearContributionCutoff });
  const view = recurringContributionPlanner();
  view.data.recent = recentContribution;
  openDueContribution(view);
  await view.readHistory();
  assert.match(view.render(), /You already recorded/);
  const staleRecord = view.buttons.get('Record a separate $5.00 deposit').onPress;
  t.mock.timers.setTime(Number(nearContributionCutoff) + 1001);
  staleRecord();
  await setImmediate();
  assert.deepEqual(view.writes, []);
  assert.match(view.render(), /Check current plan/);
  view.unmount();
});

test('a late scheduled contribution match cannot cross a sign-in change', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: nearContributionCutoff });
  const view = recurringContributionPlanner();
  const pending = Promise.withResolvers();
  view.data.readRecent = () => pending.promise;
  openDueContribution(view);
  const checking = view.readHistory();
  view.data.sessionScope = {};
  pending.resolve(recentContribution);
  await checking;
  assert.equal(view.data.history.isError, true);
  assert.doesNotMatch(view.render(), /You already recorded/);
  assert.deepEqual(view.writes, []);
  view.unmount();
});

test('a verified scheduled contribution history mismatch refreshes the goal and requires a new due review', async () => {
  const view = recurringContributionPlanner();
  view.data.history = { isFetching: true };
  const readRevisions = [];
  view.data.readRecent = ({ revision }) => {
    readRevisions.push(revision);
    if (revision === privateGoal.revision) throw new SavingsContributionReviewChanged('Goal changed');
    return null;
  };
  openDueContribution(view);
  await view.readHistory();
  let refreshed = 0;
  view.data.invalidate = () => {
    refreshed++;
    view.data.revision++;
  };
  assert.match(view.render(), /This goal or due date changed/);
  assert.equal(view.buttons.get('Record this contribution').disabled, true);
  assert.equal(view.buttons.get('Skip this due date').disabled, true);

  view.press('Check current plan');
  await setImmediate();
  assert.equal(refreshed, 1);
  assert.equal(view.planReads(), 1);
  assert.deepEqual(view.writes, []);
  assert.doesNotMatch(view.render(), /Record this contribution/);
  openDueContribution(view);
  await view.readHistory();
  view.render();
  view.press('Record this contribution');
  await setImmediate();
  assert.deepEqual(readRevisions, [privateGoal.revision, privateGoal.revision + 1]);
  assert.equal(view.writes.length, 1);
  assert.equal(view.writes[0].scope.revision, privateGoal.revision + 1);
});

test('a failed stale contribution review check focuses the mounted retry unless the reader moved', async () => {
  for (const moveFocus of [false, true]) {
    const { document, Control } = keyboardFocus();
    const view = recurringContributionPlanner({ document });
    openDueContribution(view);
    view.data.revision++;
    assert.match(view.render(), /This goal or due date changed/);
    const reply = Promise.withResolvers();
    view.data.invalidate = () => reply.promise;

    view.press('Check current plan');
    assert.match(view.render(), /Checking current contribution plan/);
    assert.equal(view.buttons.has('Check current plan'), false);
    const elsewhere = new Control();
    if (moveFocus) elsewhere.focus();
    reply.reject(new Error('Plan unavailable'));
    await setImmediate();
    assert.equal(document.activeElement, moveFocus ? elsewhere : document.body);

    const retry = new Control();
    view.data.checkTarget.current = retry;
    assert.match(view.render(), /Couldn’t check the current contribution plan/);
    assert.equal(view.buttons.get('Check current plan').ref, view.data.checkTarget);
    assert.equal(document.activeElement, moveFocus ? elsewhere : retry);
    assert.deepEqual(view.writes, []);
  }
});

test('stopping during arrears requires explicit confirmation and explains which dates it clears', async () => {
  const view = recurringContributionPlanner();
  view.setPlan(overdueContribution);
  view.render();
  view.press(manageContribution);
  view.render();
  view.press('Stop plan');
  assert.match(view.render(), /Stopping removes unreviewed and future due dates.*recorded contributions.*your bank/);
  assert.equal(view.getDialog().title, 'Stop contribution plan?');
  assert.deepEqual(view.writes, []);
  const staleStop = view.buttons.get('Stop contribution plan').onPress;
  view.press('Keep plan');
  view.render();
  staleStop();
  assert.deepEqual(view.writes, []);

  view.press('Stop plan');
  view.render();
  view.data.write = () => {
    view.data.revision++;
    view.data.serverStatus = { ...view.data.status, plan: null };
  };
  view.press('Stop contribution plan');
  await setImmediate();
  assert.deepEqual(view.writes.map(({ plan }) => plan), [null]);
  assert.match(view.render(), /Contribution plan stopped/);
});

test('stale recurring contribution confirmation sends no write after the calendar or login changes', async () => {
  for (const change of [
    (view) => { view.data.wallDate = '2026-12-29'; },
    (view) => { view.data.timeZone = 'America/New_York'; view.render(); },
    (view) => { view.data.sessionScope = {}; },
    (view) => { view.setPlan(overdueContribution); view.render(); },
  ]) {
    const view = recurringContributionPlanner();
    editContributionAmount(view);
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    view.data.beforeMutation = () => { entered.resolve(); return release.promise; };
    view.press('Save contribution plan');
    await entered.promise;
    change(view);
    release.resolve();
    await setImmediate();
    assert.deepEqual(view.writes, []);
  }
});

test('checking a lost decision reports the exact due date even after the plan advances, without writing again', async () => {
  for (const [action, outcome, message] of [
    ['Record this contribution', 'recorded', 'was recorded. Open Goal activity'],
    ['Skip this due date', 'skipped', 'was skipped. No deposit'],
    ['Record this contribution', 'reversed', 'was recorded and later undone'],
    ['Skip this due date', 'recorded', 'was recorded. Open Goal activity'],
    ['Record this contribution', 'skipped', 'was skipped. No deposit'],
    ['Skip this due date', 'open', 'is still open'],
    ['Record this contribution', 'changed', 'before adding another deposit'],
  ]) {
    const view = recurringContributionPlanner();
    openDueContribution(view);
    view.data.resolve = () => { throw new Error('private transport details'); };
    view.press(action);
    await setImmediate();
    assert.match(view.render(), /Couldn’t confirm this contribution.*Check current plan/);
    assert.equal(view.buttons.get(reviewContribution).disabled, true);
    if (outcome !== 'open') {
      view.data.revision += outcome === 'reversed' ? 2 : 1;
      view.data.serverStatus = { ...view.data.status, plan: upcomingContribution };
    }
    let checks = 0;
    view.data.checkDecision = (scope, occurrence, signal) => {
      checks++;
      assert.equal(scope.revision, view.data.revision);
      assert.equal(scope.userId, 'owner');
      assert.equal(scope.householdId, 'household');
      assert.deepEqual(occurrence, { planId: 'plan', dueOn: '2026-12-15', amountCents: 500, record: action.startsWith('Record') });
      assert.equal(signal.aborted, false);
      return outcome;
    };
    view.press('Check current plan');
    await setImmediate();
    const result = view.render();
    assert.ok(result.includes('$5.00 due December 15, 2026'), result);
    assert.ok(result.includes(message), result);
    assert.doesNotMatch(result, /private transport details|Check current plan|Couldn’t confirm/);
    assert.equal(checks, 1);
    assert.equal(view.writes.length, 1);
    view.data.revision++;
    assert.doesNotMatch(view.render(), /\$5\.00 due December 15, 2026/);
    view.unmount();
  }
});

test('a failed or stale occurrence read keeps the pending check and never shares its result with another session', async () => {
  const view = recurringContributionPlanner();
  openDueContribution(view);
  view.data.resolve = () => { throw new Error('unavailable'); };
  view.press('Record this contribution');
  await setImmediate();
  view.render();
  let attempts = 0;
  const wait = Promise.withResolvers();
  view.data.checkDecision = () => {
    attempts++;
    if (attempts === 1) throw new Error('private');
    if (attempts === 2) { view.data.revision++; return 'recorded'; }
    return wait.promise;
  };
  for (let i = 0; i < 2; i++) {
    view.press('Check current plan');
    await setImmediate();
    const markup = view.render();
    assert.match(markup, /Couldn’t check the current contribution plan/);
    assert.doesNotMatch(markup, /was recorded|private/);
    assert.equal(view.buttons.get(reviewContribution).disabled, true);
  }
  view.press('Check current plan');
  await setImmediate();
  assert.equal(attempts, 3);
  view.data.sessionScope = {};
  view.render();
  wait.resolve('recorded');
  await setImmediate();
  assert.doesNotMatch(view.render(), /was recorded|couldn’t check|couldn’t confirm/i);
  assert.equal(view.writes.length, 1);
  view.unmount();
});

test('a lost contribution schedule write or stalled refresh releases the dialog and requires a read before retry', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const view = recurringContributionPlanner();
  editContributionAmount(view);
  const write = Promise.withResolvers();
  view.data.write = () => write.promise;
  view.press('Save contribution plan');
  await setImmediate();
  t.mock.timers.tick(15_000);
  await setImmediate();
  assert.equal(view.writes[0].signal.aborted, true);
  assert.match(view.render(), /Couldn’t confirm this change.*Check current plan/);
  assert.equal(view.buttons.has('Save contribution plan'), false);
  assert.equal(view.buttons.get(manageContribution).disabled, true);
  assert.ok(view.data.checkTarget);
  assert.equal(view.buttons.get('Check current plan').ref, view.data.checkTarget);
  assert.equal(view.buttons.get('Check current plan').disabled, false);

  const staleRefresh = Promise.withResolvers();
  let refreshes = 0;
  view.data.invalidate = () => { refreshes++; return staleRefresh.promise; };
  view.press('Check current plan');
  assert.match(view.render(), /Checking current contribution plan/);
  assert.equal(view.buttons.get('Check current plan')?.ref, view.data.checkTarget);
  assert.equal(view.buttons.get('Check current plan').disabled, false);
  view.press('Check current plan');
  assert.equal(refreshes, 1);
  t.mock.timers.tick(20_000);
  await setImmediate();
  assert.match(view.render(), /Couldn’t check the current contribution plan/);
  assert.equal(view.buttons.get('Check current plan').ref, view.data.checkTarget);
  assert.equal(view.buttons.get('Check current plan').disabled, false);
  assert.equal(view.planReads(), 0);

  view.data.invalidate = undefined;
  view.data.serverStatus = { ...view.data.status, plan: { ...upcomingContribution, amountCents: 1000 } };
  view.data.revision++;
  view.press('Check current plan');
  await setImmediate();
  assert.match(view.render(), /\$10\.00 · Weekly/);
  assert.equal(view.buttons.get(manageContribution).disabled, false);
  assert.equal(view.writes.length, 1);
  assert.equal(view.planReads(), 1);
  staleRefresh.resolve();
  write.resolve();
  await setImmediate();
  assert.equal(view.planReads(), 1);
});

test('a stalled contribution plan read aborts and a server arrears rejection requires verification', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const view = recurringContributionPlanner();
  editContributionAmount(view);
  const stuckRead = Promise.withResolvers();
  let readSignal;
  view.data.read = (signal) => { readSignal = signal; return stuckRead.promise; };
  const query = view.readPlan(new AbortController().signal);
  const blocked = assert.rejects(query, /Couldn’t check the current contribution plan/);
  t.mock.timers.tick(15_000);
  await blocked;
  assert.equal(readSignal.aborted, true);
  stuckRead.resolve();

  view.data.write = () => { throw Object.assign(new Error('Record or skip the due contributions before changing the plan.'), { code: '55000' }); };
  view.press('Save contribution plan');
  await setImmediate();
  assert.match(view.render(), /Record or skip the due contributions before changing the plan.*Check current plan/);
  assert.equal(view.buttons.get(manageContribution).disabled, true);
  assert.ok(view.data.checkTarget);
  assert.equal(view.buttons.get('Check current plan').ref, view.data.checkTarget);
});

test('Family savings offers setup for a verified empty audience and goal creation when a recipient is available', () => {
  const visits = [];
  const editors = [];
  const history = { isSuccess: true, isFetchedAfterMount: true, data: [] };
  let audience = { ...history, isFetchedAfterMount: false };
  const view = budgetView('FamilySavingsGoals', {
    'expo-router': { useIsFocused: () => true },
    '../../lib/auth': { useAuth: () => ({ mfaStatus: 'ready' }) },
    '../../lib/routeModal': { useRouteModal: () => (...args) => visits.push(args) },
    '@mintea/core': { familySavingsGoalsQuery: () => ({ queryKey: ['goals'] }) },
    '@tanstack/react-query': {
      useQuery: ({ queryKey }) => queryKey[0] === 'goals' ? history : audience,
      useQueryClient: () => ({}),
    },
    './FamilySavingsEditor': {
      FamilySavingsEditor: (props) => { editors.push(props.mode); return null; },
      familyGoalRecipientsQuery: () => ({ queryKey: ['recipients'] }),
    },
    './GoalProgress': { GoalProgress: empty },
  }, 'FamilySavingsGoals', planningComponents);

  const props = { userId: 'viewer', householdId: 'home' };
  view.render(props);
  assert.equal(view.buttons.has('Open Family'), false);
  assert.equal(view.buttons.has('New Family goal'), false);

  audience = history;
  assert.match(view.render(props), /Shared goals need another Family member.*Invitations are paused.*plan a personal goal/);
  assert.equal(view.buttons.has('New Family goal'), false);
  const trigger = {};
  view.buttons.get('Open Family').onPress({ currentTarget: trigger });
  assert.deepEqual(visits[0].slice(0, 2), ['/family', trigger]);

  audience = { ...history, data: [{ user_id: 'partner' }] };
  view.render(props);
  assert.equal(view.buttons.has('Open Family'), false);
  view.buttons.get('New Family goal').onPress();
  view.render(props);
  assert.deepEqual(editors, [{ kind: 'create' }]);
});

test('a Family goal draft keeps its entries when the last eligible recipient leaves', () => {
  const partner = { user_id: 'partner', display_name: 'Casey', membership_token: 'current' };
  let members = [partner];
  let selectPartner;
  const view = budgetView('FamilySavingsEditor', {
    'react-native': { Text: pass, View: pass, Pressable: ({ children, onPress }) => { selectPartner = onPress; return children; } },
    '@mintea/core': { formatBudgetAmount: budget.formatBudgetAmount, formatMoney, isPlanningAmount },
    '@tanstack/react-query': { useQuery: () => ({ isSuccess: true, data: members }), useMutation: () => ({}) },
    'expo-crypto': { randomUUID: () => 'goal-request' },
    '../../lib/auth': { useAuth: () => ({}) },
    '../budget/BudgetDialog': { BudgetDialog: pass },
    './fields': { MoneyField: (props) => { view.fields.set(props.label, props); return null; }, readPlanMoney: parseBudgetAmount },
  }, 'FamilySavingsEditor', planningComponents);
  const props = { mode: { kind: 'create' }, householdId: 'home', visible: true };
  view.render(props);
  view.fields.get('Goal name').onChangeText('Trip');
  view.fields.get('Target amount (USD)').onChange('52.99');
  selectPartner();
  view.render(props);
  assert.equal(view.buttons.get('Review').disabled, false);

  members = [];
  assert.match(view.render(props), /No other Family members are available.*Invitations are paused/);
  assert.equal(view.buttons.get('Review').disabled, true);
  assert.equal(view.fields.get('Goal name').value, 'Trip');
  assert.equal(view.fields.get('Target amount (USD)').value, '52.99');
});

test('retrying a removed Family contribution shows the removal and keeps the goal review open', async () => {
  let mutationError;
  let closed = false;
  let view;
  const attempts = [];
  const goal = { id: 'family-goal', name: 'Family trip', saved_cents: 200, revision: 'original', participants: ['Avery', 'Casey'] };
  view = budgetView('FamilySavingsEditor', {
    '@mintea/core': { formatBudgetAmount: budget.formatBudgetAmount, formatMoney, isPlanningAmount },
    '@tanstack/react-query': {
      useQuery: () => ({}),
      useMutation: ({ mutationFn, onSuccess }) => ({
        error: mutationError,
        reset: () => { mutationError = undefined; },
        async mutate(change) {
          try {
            await mutationFn(change);
            onSuccess();
          } catch (error) {
            mutationError = error;
          }
        },
      }),
    },
    'expo-crypto': { randomUUID: () => 'contribution-request' },
    '../../lib/auth': { useAuth: () => ({}) },
    '../budget/BudgetDialog': { BudgetDialog: pass },
    './fields': {
      MoneyField: (props) => { view.fields.set(props.label, props); return null; },
      readPlanMoney: parseBudgetAmount,
    },
  }, 'FamilySavingsEditor', planningComponents);
  const props = {
    mode: { kind: 'contribute', goal }, householdId: 'household', latestGoal: goal, visible: true,
    close: () => { closed = true; },
    async commit(change) {
      attempts.push(change);
      if (attempts.length === 1) throw new Error('Response lost');
      throw Object.assign(new Error('This contribution was already removed from the Family goal.'), { code: '22023' });
    },
  };
  view.render(props);
  view.fields.get('Contribution (USD)').onChange('5.00');
  view.render(props);
  view.buttons.get('Review').onPress();
  view.render(props);
  await view.buttons.get('Record contribution').onPress();

  const refreshed = { ...props, latestGoal: { ...goal, revision: 'after-removal' } };
  view.render(refreshed);
  assert.equal(view.buttons.get('Record contribution').disabled, false);
  await view.buttons.get('Record contribution').onPress();
  assert.match(view.render(refreshed), /This contribution was already removed from the Family goal\./);
  assert.deepEqual(attempts, [
    { kind: 'contribute', goal, requestId: 'contribution-request', amountCents: 500 },
    { kind: 'contribute', goal, requestId: 'contribution-request', amountCents: 500 },
  ]);
  assert.equal(view.buttons.get('Record contribution').disabled, true);
  assert.equal(closed, false);
});

test('web and native bill amount entry preserves a comma draft and rejects extra precision before saving', () => {
  const saves = [];
  function viewFor(platform) {
    let view;
    view = budgetView('BillEditor', {
      'react-native': { Text: pass, View: pass, Pressable: pass, Platform: { OS: platform } },
      '@mintea/core': { isCalendarBillCadence, isValidIsoDate, parseMoney },
      '../lib/formKeyboard': frenchKeyboard,
      './AccountPicker': { AccountPicker: empty },
      './budget/BudgetDialog': { BudgetDialog: pass },
      './BillDateInput': { BillDateInput: empty },
      './RecurringBills': { BILL_CADENCE_LABELS: { monthly: 'Monthly' } },
      './ui': {
        Button: ({ label, onPress }) => { view.buttons.set(label, { onPress }); return label; },
        Field: (props) => { view.fields.set(props.label, props); return null; },
        ErrorNotice: empty,
      },
    }, 'BillEditor', '../apps/mintea/components/');
    return view;
  }
  const props = {
    initial: { name: 'Internet', currency: 'USD', amount_cents: 2000, cadence: 'monthly', anchor_date: '2026-12-24' },
    accounts: [], visible: true, today: '2026-12-21', onSave: (bill) => saves.push(bill.amount_cents),
  };
  const native = viewFor('ios');
  const change = (view, value) => {
    view.render(props);
    view.fields.get('Expected amount').onChangeText(value);
    view.render(props);
    view.buttons.get('Save bill').onPress();
    view.render(props);
  };
  change(native, '1,234');
  assert.deepEqual(saves, []);
  assert.equal(native.fields.get('Expected amount').value, '1,234');
  assert.match(native.fields.get('Expected amount').error, /up to two decimals/);
  change(native, '12,34');
  assert.deepEqual(saves, [1234]);

  const web = viewFor('web');
  change(web, '1,234');
  assert.deepEqual(saves, [1234]);
  assert.match(web.fields.get('Expected amount').error, /up to two decimals/);
  change(web, '12,34');
  assert.deepEqual(saves, [1234, 1234]);
});

test('bill editing exposes one enabled tab stop for frequency, repeat day and payment type', () => {
  const radioGroups = [];
  const view = budgetView('BillEditor', {
    'react-native': {
      Text: pass, Platform: { OS: 'web' },
      Pressable: pass,
      View: (props) => {
        if (props.accessibilityRole === 'radiogroup') radioGroups.push(props);
        return props.children;
      },
    },
    '@mintea/core': { isCalendarBillCadence, isValidIsoDate, parseMoney },
    '../lib/formKeyboard': frenchKeyboard,
    './AccountPicker': { AccountPicker: empty },
    './budget/BudgetDialog': { BudgetDialog: pass },
    './BillDateInput': { BillDateInput: empty },
    './RecurringBills': { BILL_CADENCE_LABELS: { monthly: 'Monthly', yearly: 'Yearly' } },
    './ui': { Button: empty, Field: empty, ErrorNotice: empty },
  }, 'BillEditor', '../apps/mintea/components/');
  const initial = { name: 'Internet', currency: 'USD', amount_cents: 2000, cadence: 'monthly', anchor_date: '2026-12-24' };
  for (const saving of [false, true]) {
    radioGroups.length = 0;
    view.render({ initial, accounts: [], visible: true, today: '2026-12-21', saving });
    assert.deepEqual(radioGroups.map((group) => group.accessibilityLabel), ['Frequency', 'Repeat on', 'Payment type']);
    for (const group of radioGroups) {
      const choices = group.children.map(({ props }) => props);
      assert.equal(group.onKeyDown, moveInlineRadio);
      assert.deepEqual(choices.map(({ tabIndex }) => tabIndex), saving ? [-1, -1] : [0, -1]);
      assert.deepEqual(choices.map((choice) => choice['aria-checked']), [true, false]);
    }
  }
});

test('a visible bill draft warns on reload only while its original reader can access it', () => {
  const browser = draftReloadBrowser();
  let reader = 'first-reader';
  let viewer = reader;
  let sessionScope = {};
  let access = { status: 'ready', revision: 1 };
  const monitor = { getSnapshot: () => access };
  const authTask = { isUser: (expected) => expected === reader, getEpoch: () => 0 };
  const view = budgetView('BillEditor', {
    './auth': { useAuth: () => ({ authTask, queryViewer: viewer, sessionScope, mfaStatus: 'ready' }) },
    './accountAccessBoundary': { useAccountAccess: () => ({ ...access, managed: true, monitor }) },
    '@mintea/core': { isCalendarBillCadence, isValidIsoDate, parseMoney },
    '../lib/formKeyboard': { decimalFormAmount },
    './AccountPicker': { AccountPicker: empty },
    './budget/BudgetDialog': { BudgetDialog: pass },
    './BillDateInput': { BillDateInput: empty },
    './RecurringBills': { BILL_CADENCE_LABELS: { monthly: 'Monthly' } },
    './ui': {
      Button: ({ label }) => label,
      Field: (props) => { view.fields.set(props.label, props); return null; },
      ErrorNotice: empty,
    },
  }, 'BillEditor', '../apps/mintea/components/', browser);
  const props = {
    initial: { name: 'Internet', currency: 'USD', amount_cents: 2000, cadence: 'monthly', anchor_date: '2026-12-24' },
    accounts: [], visible: true, today: '2026-12-21',
  };
  const edit = (amount) => { view.fields.get('Expected amount').onChangeText(amount); view.render(props); };

  view.render(props);
  assert.equal(browser.warnsOnReload(), false);
  edit('21.00');
  assert.equal(browser.warnsOnReload(), true);
  view.render({ ...props, saving: true });
  assert.equal(browser.warnsOnReload(), true);
  edit('20.00');
  assert.equal(browser.listeners.size, 0);

  edit('23.00');
  view.render({ ...props, visible: false });
  assert.equal(browser.listeners.size, 0);
  view.render(props);
  assert.equal(browser.warnsOnReload(), true);

  access = { ...access, status: 'unavailable' };
  assert.equal(browser.warnsOnReload(), false, 'access can change before React removes the listener');
  view.render(props);
  assert.equal(browser.listeners.size, 0);
  access = { ...access, status: 'ready' };
  view.render(props);
  assert.equal(browser.warnsOnReload(), true, 'the same verified access can resume a retained draft');

  reader = null;
  assert.equal(browser.warnsOnReload(), false, 'sign-out can precede React cleanup');
  reader = viewer = 'second-reader';
  sessionScope = {};
  view.render(props);
  assert.equal(browser.listeners.size, 0);
  view.unmount();
});

test('a Budget draft retires when account access rotates while the form is still mounted', () => {
  const browser = draftReloadBrowser();
  const sessionScope = {};
  const authTask = { isUser: (reader) => reader === 'owner', getEpoch: () => 0 };
  let access = { status: 'ready', revision: 1 };
  const monitor = { getSnapshot: () => access };
  const view = budgetView('BudgetLimitDialog', {
    './auth': { useAuth: () => ({ authTask, queryViewer: 'owner', sessionScope, mfaStatus: 'ready' }) },
    './accountAccessBoundary': { useAccountAccess: () => ({ ...access, managed: true, monitor }) },
  }, undefined, budgetComponents, browser);
  const props = { title: 'Groceries limit', dirty: true, children: () => 'Draft' };
  view.render(props);
  assert.equal(browser.warnsOnReload(), true);
  access = { ...access, revision: 2 };
  assert.equal(browser.warnsOnReload(), false);
  view.render(props);
  assert.equal(browser.listeners.size, 0);
  view.unmount();
});

test('native monthly cap rejects ambiguous precision and saves the corrected cents', () => {
  const writes = [];
  const view = budgetView('BudgetCapEditor', {
    'react-native': { Text: pass, View: pass, Platform: { OS: 'ios' } },
    '../../lib/formKeyboard': frenchKeyboard,
    '@mintea/core': { ...budget, formatMonthLabel: (value) => value, saveBudgetMonthCap: (_, input) => writes.push(input.capCents) },
    '@tanstack/react-query': { useQueryClient: () => ({}), useMutation: ({ mutationFn }) => ({ mutate: mutationFn, reset() {} }) },
  });
  const props = { month: '2026-12-01', householdId: 'home', cap: { cap_cents: 3000, updated_at: 'reviewed' } };
  view.render(props);
  view.fields.get('Overall cap (USD)').onChangeText('1,234');
  view.render(props);
  view.buttons.get('Save cap').onPress();
  view.render(props);
  assert.deepEqual(writes, []);
  assert.equal(view.fields.get('Overall cap (USD)').value, '1,234');
  assert.match(view.fields.get('Overall cap (USD)').error, /up to two decimal places/);
  view.fields.get('Overall cap (USD)').onChangeText('12,34');
  view.render(props);
  view.buttons.get('Save cap').onPress();
  assert.deepEqual(writes, [1234]);
});

test('a category limit draft survives canceling dismissal and only closes after explicit discard', () => {
  const view = budgetView('BudgetLimitDialog');
  const entry = { current: null };
  let closed = 0;
  const props = {
    title: 'Groceries limit', dirty: true, focusTarget: entry, focusTargetId: 'amount', close: () => { closed++; },
    children: () => 'Draft amount: 47.53',
  };
  assert.match(view.render(props), /Draft amount: 47.53/);
  assert.equal(view.getDialog().dismissOnBackdrop, true);
  view.getDialog().close();
  assert.match(view.render(props), /Your unsaved budget changes will be cleared/);
  assert.notEqual(view.getDialog().focusTarget, entry);
  assert.equal(closed, 0);

  view.buttons.get('Keep editing').onPress();
  assert.match(view.render(props), /Draft amount: 47.53/);
  assert.equal(view.getDialog().focusTarget, entry);
  assert.equal(view.getDialog().focusTargetId, 'amount');
  view.getDialog().close();
  view.render(props);
  view.buttons.get('Discard changes').onPress();
  assert.equal(closed, 1);

  view.render({ ...props, dirty: false });
  view.getDialog().close();
  assert.equal(closed, 2);
});

test('a saved category limit needs one confirmation and browser Back cancels the removal', () => {
  let goBack;
  let removed = 0;
  const browser = { ...draftReloadBrowser(), location: { pathname: '/budget' } };
  const view = budgetView('BudgetLimitDialog', {
    '../../lib/transactionEditorExit': {
      guardEditorHistory(_browser, _entry, attempt) {
        goBack = attempt;
        return () => { goBack = undefined; };
      },
    },
  }, undefined, budgetComponents, browser);
  const field = { current: null };
  let requestRemoval;
  const props = {
    title: 'Groceries limit', subtitle: 'November 2026', dirty: false, focusTarget: field,
    close: () => assert.fail('Back should leave the editor open'),
    removal: { title: 'Remove Groceries limit?', amountCents: 4753, label: 'Remove limit', confirm: () => { removed++; } },
    children: (request) => { requestRemoval = request; return 'Original editor'; },
  };
  view.render(props);
  requestRemoval();
  assert.match(view.render(props), /saved \$47\.53/);
  assert.equal(view.getDialog().title, 'Remove Groceries limit?');
  assert.equal(view.getDialog().subtitle, 'November 2026');
  assert.notEqual(view.getDialog().focusTarget, field);
  assert.equal(view.buttons.has('Cancel'), true);
  assert.equal(removed, 0);
  const canceledConfirm = view.buttons.get('Remove limit').onPress;
  goBack(-1);
  canceledConfirm();
  assert.equal(view.render(props), 'Original editor');
  assert.equal(view.getDialog().focusTarget, field);
  assert.equal(removed, 0);

  requestRemoval();
  view.render(props);
  const confirm = view.buttons.get('Remove limit').onPress;
  confirm();
  confirm();
  assert.equal(removed, 1);
  view.unmount();
});

test('BudgetDialog sends Close, modal Back or Escape, and the opt-in backdrop to the same handler', () => {
  let modal;
  let backdrop;
  let requested = 0;
  const view = budgetView('BudgetDialog', {
    'react-native': { Text: pass, View: pass, ScrollView: pass, Platform: { OS: 'web' },
      useWindowDimensions: () => ({ width: 1280, height: 800, fontScale: 1 }) },
    '../../lib/formKeyboard': { formKeyboardDismissMode },
    '../PickerModal': {
      PickerModal: (props) => { modal = props; return props.children; },
      PickerBackdrop: (props) => { backdrop = props; return null; },
    },
    './budgetDialogFocus': {},
  });
  const props = { title: 'Groceries limit', dismissOnBackdrop: true, close: () => { requested++; } };
  view.render(props);
  view.buttons.get('Close groceries limit').onPress();
  modal.onRequestClose();
  backdrop.onPress();
  assert.equal(requested, 3);

  backdrop = undefined;
  view.render({ ...props, busy: true });
  modal.onRequestClose();
  assert.equal(view.buttons.get('Close groceries limit').disabled, true);
  assert.equal(backdrop, undefined);
  assert.equal(requested, 3);
});

test('a changed cap prompts on close and before removing the saved amount', async () => {
  const removed = [];
  let closed = 0;
  const view = budgetView('BudgetCapEditor', {
    '@mintea/core': { ...budget, formatMoney, formatMonthLabel: (value) => value, queryKeys: { budgetMonthCap: () => ['cap'] },
      deleteBudgetMonthCap: (_, input) => { removed.push(input); } },
    '@tanstack/react-query': {
      useQueryClient: () => ({ async invalidateQueries() {} }),
      useMutation: ({ mutationFn, onSuccess }) => ({ async mutate(value) { await mutationFn(value); await onSuccess?.(); }, reset() {} }),
    },
  });
  const month = '2026-12-01';
  const props = { month, householdId: 'home', cap: { cap_cents: 3000, updated_at: 'reviewed' }, close: () => { closed++; }, applied() {} };
  const amount = () => view.fields.get('Overall cap (USD)');
  view.render(props);
  view.buttons.get('Remove cap').onPress();
  assert.match(view.render(props), /saved \$30\.00/);
  assert.equal(view.getDialog().title, 'Remove monthly cap?');
  assert.equal(view.getDialog().subtitle, month);
  assert.deepEqual(removed, []);
  view.buttons.get('Cancel').onPress();
  view.render(props);
  amount().onChangeText('30');
  view.render(props);
  view.getDialog().close();
  assert.equal(closed, 1, 'formatting the same cents does not prompt');

  view.render(props);
  amount().onChangeText('55.56');
  view.render(props);
  view.getDialog().close();
  assert.equal(view.render(props).includes('Keep editing'), true);
  assert.equal(closed, 1);
  view.buttons.get('Keep editing').onPress();
  view.render(props);
  assert.equal(amount().value, '55.56');

  view.buttons.get('Remove cap').onPress();
  assert.match(view.render(props), /saved \$30\.00.*Removing the saved amount also discards the changes you entered/);
  assert.deepEqual(removed, []);
  view.buttons.get('Keep editing').onPress();
  view.render(props);
  assert.equal(amount().value, '55.56');
  view.buttons.get('Remove cap').onPress();
  view.render(props);
  view.buttons.get('Discard changes and remove').onPress();
  await setImmediate();
  assert.deepEqual(removed, [{ householdId: 'home', month, lastUpdated: 'reviewed' }]);
  assert.equal(closed, 2);
});

test('Budget history replays the requested browser Back only after discard and retires reviews on navigation away', () => {
  let active = true;
  let attempt;
  let closed = 0;
  const visits = [];
  const browser = { ...draftReloadBrowser(), location: { pathname: '/budget' }, history: {
    go(distance) { assert.equal(attempt, undefined); visits.push(distance); },
  } };
  const sessionScope = {};
  const authTask = { isUser: (reader) => reader === 'owner', getEpoch: () => 0 };
  const view = budgetView('BudgetLimitDialog', {
    './auth': { useAuth: () => ({ authTask, queryViewer: 'owner', sessionScope, mfaStatus: 'ready' }) },
    'expo-router': { useIsFocused: () => active, usePathname: () => '/budget' },
    '../../lib/transactionEditorExit': {
      guardEditorHistory(target, _entry, onAttempt, current) {
        assert.equal(target, browser);
        assert.equal(current(), true);
        attempt = onAttempt;
        return () => { attempt = undefined; };
      },
    },
  }, undefined, budgetComponents, browser);
  const props = { title: 'Groceries limit', dirty: true, close: () => { closed++; view.unmount(); }, children: () => 'Draft' };
  view.render({ ...props, dirty: false });
  assert.equal(browser.warnsOnReload(), false);
  view.render(props);
  assert.equal(browser.warnsOnReload(), true);
  attempt(-1);
  assert.match(view.render(props), /Keep editing/);
  assert.equal(browser.warnsOnReload(), true);
  view.getDialog().close();
  assert.match(view.render(props), /Draft/);
  assert.deepEqual(visits, []);

  attempt(-2);
  view.render(props);
  active = false;
  view.render(props);
  assert.equal(view.getDialog().visible, false);
  assert.equal(attempt, undefined);
  assert.equal(browser.listeners.size, 0);
  active = true;
  assert.match(view.render(props), /Draft/);
  assert.equal(closed, 0);

  attempt(-1);
  view.render(props);
  view.buttons.get('Discard changes').onPress();
  assert.deepEqual(visits, [-1]);
  assert.equal(closed, 1);
  assert.equal(attempt, undefined);
  assert.equal(browser.listeners.size, 0);
});

test('Budget history blocks Back and Forward during saves and removals without opening discard', () => {
  for (const dirty of [true, false]) {
    const reload = draftReloadBrowser();
    const history = new EventTarget();
    const browser = {
      ...reload, location: { pathname: '/budget' }, history: { go: () => assert.fail('pending navigation replay') },
      navigation: Object.assign(new EventTarget(), { currentEntry: { index: 4 } }),
      addEventListener(name, callback) {
        if (name === 'popstate') history.addEventListener(name, callback);
        else reload.addEventListener(name, callback);
      },
      removeEventListener(name, callback) {
        if (name === 'popstate') history.removeEventListener(name, callback);
        else reload.removeEventListener(name, callback);
      },
    };
    const traverse = (index) => browser.navigation.dispatchEvent(Object.assign(new Event('navigate', { cancelable: true }), {
      navigationType: 'traverse', destination: { index, sameDocument: true },
    }));
    const sessionScope = {};
    const authTask = { isUser: (reader) => reader === 'owner', getEpoch: () => 0 };
    const view = budgetView('BudgetLimitDialog', {
      './auth': { useAuth: () => ({ authTask, queryViewer: 'owner', sessionScope, mfaStatus: 'ready' }) },
      '../../lib/transactionEditorExit': { ...exitHistory, editorBrowserEntry: () => exitHistory.editorBrowserEntry(browser) },
    }, undefined, budgetComponents, browser);
    const props = { title: 'Budget limit', dirty, close: () => assert.fail('dialog closed'), children: () => 'Budget editor' };
    view.render(props);
    const saving = { ...props, busy: true };
    view.render(saving);
    assert.equal(traverse(3), false);
    assert.equal(traverse(5), false);
    assert.equal(browser.warnsOnReload(), true);
    assert.equal(view.render(saving), 'Budget editor');
    assert.equal(view.getDialog().title, 'Budget limit');

    const failed = { ...props, children: () => 'Could not update the budget limit' };
    assert.match(view.render(failed), /Could not update the budget limit/);
    assert.equal(traverse(3), !dirty);
    if (dirty) assert.match(view.render(failed), /Keep editing/);
    view.unmount();
    assert.equal(traverse(5), true);
  }
});

test('monthly cap recovery preserves the draft when reloading fails and uses a newly read revision when it succeeds', async () => {
  const browser = draftReloadBrowser();
  const sessionScope = {};
  const authTask = { isUser: (reader) => reader === 'owner', getEpoch: () => 0 };
  const month = '2026-11-01';
  const cap = { cap_cents: 3000, updated_at: 'reviewed' };
  const latest = { cap_cents: 7500, updated_at: 'partner-edit' };
  const queryKey = ['budget', 'cap', 'home', month];
  const writes = [];
  const reads = [];
  const mutations = [{}, {}];
  let mutationIndex;
  let readError = true;
  let closed = false;
  const view = budgetView('BudgetCapEditor', {
    './auth': { useAuth: () => ({ authTask, queryViewer: 'owner', sessionScope, mfaStatus: 'ready' }) },
    '@mintea/core': {
      ...budget, formatMoney, formatMonthLabel: (value) => value,
      queryKeys: { budgetMonthCap: () => queryKey },
      budgetMonthCapQuery: (_, householdId, selectedMonth) => ({ queryKey: ['budget', 'cap', householdId, selectedMonth] }),
      async saveBudgetMonthCap(_, input) {
        writes.push(input);
        if (input.lastUpdated !== latest.updated_at) {
          throw new Error('This month’s cap changed. Review the latest amount and try again.');
        }
      },
    },
    '@tanstack/react-query': {
      useQueryClient: () => ({
        async invalidateQueries() {},
        getQueryData: () => cap,
        async fetchQuery({ queryKey }) {
          reads.push(queryKey);
          if (readError) throw new Error('Network unavailable');
          return latest;
        },
      }),
      useMutation({ mutationFn, onSuccess, onError }) {
        const mutation = mutations[mutationIndex++];
        return {
          error: mutation.error,
          reset() { mutation.error = undefined; },
          async mutate(input) {
            try {
              await mutationFn(input);
              await onSuccess();
            } catch (error) {
              mutation.error = error;
              await onError();
            }
          },
        };
      },
    },
  }, undefined, budgetComponents, browser);
  const props = { month, householdId: 'home', cap, close: () => { closed = true; view.unmount(); }, applied() {} };
  function render() {
    mutationIndex = 0;
    return view.render(props);
  }
  const field = () => view.fields.get('Overall cap (USD)');
  const press = (label) => view.buttons.get(label).onPress();

  render();
  field().onChangeText('54.32');
  render();
  press('Save cap');
  await setImmediate();
  assert.match(render(), /This month’s cap changed/);
  assert.equal(browser.warnsOnReload(), true);

  press('Load latest cap');
  await setImmediate();
  const failed = render();
  assert.match(failed, /Could not load the latest cap/);
  assert.match(failed, /This month’s cap changed/);
  assert.equal(field().value, '54.32');
  assert.equal(view.buttons.get('Save cap').disabled, true);
  assert.equal(view.buttons.get('Remove cap').disabled, true);
  field().onSubmitEditing();
  assert.equal(writes.length, 1);

  readError = false;
  press('Load latest cap');
  await setImmediate();
  assert.match(render(), /Current shared cap: \$75\.00/);
  assert.notEqual(view.getDialog().focusTargetId, field().nativeID);
  assert.equal(field().value, '54.32');
  assert.deepEqual(reads, [queryKey, queryKey]);
  assert.equal(writes.length, 1);
  press('Save cap');
  assert.equal(browser.warnsOnReload(), true);
  await setImmediate();
  assert.equal(closed, true);
  assert.equal(browser.listeners.size, 0);
  assert.deepEqual(writes.map(({ lastUpdated, capCents }) => [lastUpdated, capCents]), [
    ['reviewed', 5432], ['partner-edit', 5432],
  ]);
});

function previousCapFixture() {
  const month = '2026-01-01';
  const previousMonth = '2025-12-01';
  const householdId = 'family';
  const previousCap = { household_id: householdId, month: previousMonth, cap_cents: 123456, updated_at: 'saved' };
  const ready = (data) => ({ status: 'success', fetchStatus: 'idle', data });
  const reads = new Map([[month, ready(null)], [previousMonth, ready(previousCap)]]);
  const queryKeys = [];
  const writes = [];
  let canUseCalendar = true;
  let saving = false;
  const view = budgetView('BudgetCapEditor', {
    '@mintea/core': {
      ...budget, formatMonthLabel, formatMoney,
      budgetMonthCapQuery: (_, household, selected) => ({ queryKey: ['cap', household, selected] }),
      saveBudgetMonthCap: (_, input) => writes.push(input),
    },
    '../../lib/householdCalendar': {
      useHouseholdCalendarReady: () => canUseCalendar,
      useRequireHouseholdCalendar: () => () => {
        if (!canUseCalendar) throw new Error('Calendar changed');
      },
    },
    '@tanstack/react-query': {
      useQueryClient: () => ({ getQueryState: ([, , selected]) => reads.get(selected) }),
      useQuery: ({ queryKey }) => {
        queryKeys.push(queryKey);
        const query = reads.get(queryKey[2]);
        return { ...query, isSuccess: query.status === 'success', isError: query.status === 'error' };
      },
      useMutation: ({ mutationFn }) => ({ isPending: saving, mutate: mutationFn, reset() {} }),
    },
  });
  const props = { month, householdId, cap: null, close() {}, applied() {} };
  return {
    previousCap, month, previousMonth, householdId, reads, ready, writes, queryKeys, view,
    label: 'Use $1,234.56 from Dec 2025',
    render: () => view.render(props),
    field: () => view.fields.get('Overall cap (USD)'),
    setCalendar(ready) { canUseCalendar = ready; },
    setSaving(pending) { saving = pending; },
  };
}

test('the previous month’s cap prefills an empty draft and saves only when submitted for the destination', () => {
  const cap = previousCapFixture();
  cap.render();
  assert.deepEqual(cap.queryKeys, [['cap', cap.householdId, cap.month], ['cap', cap.householdId, cap.previousMonth]]);
  assert.equal(cap.field().value, '');
  cap.view.buttons.get(cap.label).onPress();
  cap.render();
  assert.equal(cap.field().value, '1234.56');
  assert.deepEqual(cap.writes, []);

  cap.view.getDialog().close();
  assert.match(cap.render(), /Your unsaved budget changes will be cleared/);
  cap.view.buttons.get('Keep editing').onPress();
  cap.render();
  cap.field().onChangeText('1244.56');
  cap.render();
  cap.view.buttons.get('Save cap').onPress();
  assert.deepEqual(cap.writes, [{ householdId: cap.householdId, month: cap.month, capCents: 124456, lastUpdated: undefined }]);
});

test('a prior cap suggestion preserves an entered amount and rejects changed or uncertain cap reads', () => {
  const cap = previousCapFixture();
  cap.render();
  const choose = cap.view.buttons.get(cap.label).onPress;
  cap.reads.set(cap.month, cap.ready({ household_id: cap.householdId, month: cap.month, cap_cents: 10000 }));
  choose();
  cap.render();
  assert.equal(cap.field().value, '');
  assert.equal(cap.view.buttons.has(cap.label), false);

  cap.reads.set(cap.month, cap.ready(null));
  cap.reads.set(cap.previousMonth, cap.ready({ ...cap.previousCap, cap_cents: 90000 }));
  choose();
  cap.render();
  assert.equal(cap.field().value, '');
  assert.equal(cap.view.buttons.has('Use $900.00 from Dec 2025'), true);

  for (const data of [null, { ...cap.previousCap, month: cap.month }, { ...cap.previousCap, household_id: 'different' }]) {
    cap.reads.set(cap.previousMonth, cap.ready(data));
    cap.render();
    assert.equal(cap.view.buttons.has(cap.label), false);
  }
  cap.reads.set(cap.previousMonth, { ...cap.ready(cap.previousCap), status: 'error' });
  assert.match(cap.render(), /Couldn’t load the cap for Dec 2025/);
  assert.equal(cap.view.buttons.has(cap.label), false);
  assert.equal(cap.field().editable, true);

  cap.reads.set(cap.month, { ...cap.ready(null), fetchStatus: 'paused' });
  assert.match(cap.render(), /Reconnect to check the cap for Dec 2025/);
  assert.equal(cap.view.buttons.has(cap.label), false);

  cap.reads.set(cap.month, { ...cap.ready(null), status: 'error' });
  assert.match(cap.render(), /Couldn’t check this month’s cap/);
  assert.equal(cap.view.buttons.has(cap.label), false);

  cap.reads.set(cap.month, cap.ready(null));
  cap.reads.set(cap.previousMonth, cap.ready(cap.previousCap));
  cap.setSaving(true);
  cap.render();
  assert.equal(cap.view.buttons.has(cap.label), false);
  cap.setSaving(false);
  cap.render();
  cap.setCalendar(false);
  cap.view.buttons.get(cap.label).onPress();
  cap.setCalendar(true);
  cap.render();
  assert.equal(cap.field().value, '');
  cap.field().onChangeText('23.50');
  cap.view.buttons.get(cap.label).onPress();
  cap.render();
  assert.equal(cap.view.buttons.has(cap.label), false);
  assert.equal(cap.field().value, '23.50');
  assert.deepEqual(cap.writes, []);
});

test('web and native planning entry accepts signed and unsigned comma decimals without misreading three places', () => {
  function parser(platform) {
    const stubs = {
      'react-native': { Platform: { OS: platform } },
      '@mintea/core': { isPlanningAmount, parseBudgetAmount },
      '../../lib/formKeyboard': frenchKeyboard,
      '../ui': {},
    };
    return loadView('fields.tsx', '../apps/mintea/components/planning/', (name) => stubs[name] ?? require(name)).readPlanMoney;
  }
  for (const platform of ['ios', 'android', 'web']) {
    const read = parser(platform);
    assert.equal(read('12,34'), 1234);
    assert.equal(read('− ,5', true), -50);
    assert.equal(read('− ,5'), null);
    assert.equal(read('1,234'), null);
    assert.equal(read('-1,234', true), null);
    assert.equal(read(''), null);
  }
});

test('native statement review never turns an invalid planned payment into a blank full-balance plan', async () => {
  const statementModule = new URL('../packages/core/src/domain/cardStatementDraft.ts', import.meta.url).href;
  const loader = registerHooks({ resolve(specifier, context, nextResolve) {
    return nextResolve(context.parentURL === statementModule && specifier.startsWith('.') ? specifier + '.ts' : specifier, context);
  } });
  const { reviewCardStatement } = await import(statementModule).finally(() => loader.deregister());
  const writes = [];
  const card = { id: 'card', household_id: 'home', owner_user_id: 'viewer', currency: 'USD', type: 'credit', is_asset: false, name: 'Credit card' };
  const cash = { ...card, id: 'cash', type: 'depository', is_asset: true, name: 'Checking' };
  const data = {
    profile: { id: 'viewer', household_id: 'home', timezone: 'America/Los_Angeles' },
    accounts: [card, { ...card, id: 'other-card' }, cash, { ...cash, id: 'other-cash' }],
    plans: { plans: [] },
  };
  const labelModules = {
    react: { useMemo: (read) => read() }, '@tanstack/react-query': { useQuery: () => ({}) },
    '@mintea/core': { plaidItemsQuery: empty }, './accountDisambiguation': accountDisambiguation,
    './auth': { useAuth: () => ({ queryViewer: 'viewer' }) },
  };
  let profile = { isSuccess: false, isFetchedAfterMount: false };
  let instant = '2027-01-01T03:00:00Z';
  const scopedReads = [];
  let view;
  view = budgetView('statement', {
    'react-native': { Text: pass, View: pass, ScrollView: pass, Platform: { OS: 'ios' }, Pressable: ({ children, onPress, accessibilityLabel }) => {
      view.buttons.set(accessibilityLabel, { onPress });
      return children;
    } },
    'expo-router': { useLocalSearchParams: () => ({ id: 'card' }), useRouter: () => ({}) },
    '@tanstack/react-query': {
      useQueryClient: () => ({}), useQuery: ({ queryKey: [key], enabled }) => {
        if (key === 'plans') scopedReads.push(enabled);
        return { data: data[key], isSuccess: true, isFetchedAfterMount: true, ...(key === 'profile' ? profile : {}) };
      },
      useMutation: ({ mutationFn }) => ({ mutate: mutationFn, reset() {} }),
    },
    '@mintea/core': {
      accountsQuery: () => ({ queryKey: ['accounts'] }), profileQuery: () => ({ queryKey: ['profile'] }),
      billPlansQuery: () => ({ queryKey: ['plans'] }), addBillMonths, cardStatementFundingAccounts, formatFullDate,
      isCardStatementPlan, isManualAccountCurrency, isValidIsoDate, manualAccountAmountInput, reviewCardStatement,
      saveCardStatement: (_, id, input) => writes.push([id, input]),
    },
    '../../lib/auth': { useClient: () => ({}), useAuth: () => ({ session: { user: { id: 'viewer' } } }) },
    '../../lib/accountDisambiguation': accountDisambiguation,
    '../../lib/useAccountDisambiguation': loadView('useAccountDisambiguation.ts', '../apps/mintea/lib/', (name) => labelModules[name]),
    '../../lib/formKeyboard': frenchKeyboard,
    '../../lib/useDismiss': { useDismiss: () => empty },
    '../../lib/useReportingDate': { useReportingDate: (zone) => toIsoDateInTimeZone(new Date(instant), zone) },
    '../../components/BillDateInput': { BillDateInput: (props) => { view.fields.set(props.label, props); return null; } },
    '../../components/RequireAuth': { RequireAuth: pass },
    '../../components/ui': {
      Screen: pass, Card: pass, ModalHeader: ({ subtitle }) => subtitle, DecorativeIcon: empty, ErrorNotice: empty, Loading: empty,
      Button: ({ label, onPress }) => { view.buttons.set(label, { onPress }); return label; },
      Field: (props) => { view.fields.set(props.label, props); return null; },
      Money: ({ cents }) => formatMoney(cents),
    },
  }, 'default', '../apps/mintea/app/account/');
  view.render({});
  assert.equal(view.buttons.has('Plan a statement'), false);
  assert.equal(scopedReads.at(-1), false);
  profile = { isSuccess: true, isFetchedAfterMount: true };
  assert.match(view.render({}), /Credit card · Account 1/);
  view.buttons.get('Plan a statement').onPress();
  view.render({});
  assert.equal(view.fields.get('Statement date').value, '2026-12-31');
  instant = '2027-01-01T09:00:00Z';
  view.render({});
  assert.equal(view.fields.get('Statement date').value, '2027-01-01');
  profile = { isSuccess: false, isFetchedAfterMount: true, isError: true };
  view.render({});
  assert.equal(view.fields.has('Statement date'), false);
  assert.equal(scopedReads.at(-1), false);
  profile = { isSuccess: true, isFetchedAfterMount: true };
  view.render({});
  view.fields.get('Payment due date').onChange('2027-01-07');
  view.fields.get('Statement balance (USD)').onChangeText('250,00');
  view.fields.get('Minimum due (USD)').onChangeText('20,00');
  view.fields.get('Planned payment (USD)').onChangeText('1,234');
  assert.equal(view.buttons.has('Checking · Account 2'), true);
  view.buttons.get('Checking · Account 1').onPress();
  view.render({});
  view.buttons.get('Review payment').onPress();
  assert.doesNotMatch(view.render({}), /Review planned payment/);
  assert.equal(view.fields.get('Planned payment (USD)').value, '1,234');
  assert.match(view.fields.get('Planned payment (USD)').error, /up to two decimal places/);
  assert.deepEqual(writes, []);

  view.fields.get('Planned payment (USD)').onChangeText('40,82');
  view.render({});
  view.buttons.get('Review payment').onPress();
  const review = view.render({});
  assert.match(review, /Review planned payment.*\$40\.82/);
  assert.match(review, /From Checking · Account 1 to Credit card · Account 1/);
  instant = '2027-01-02T09:00:00Z';
  view.render({});
  view.buttons.get('Save statement plan').onPress();
  assert.deepEqual(writes, [], 'a review prepared on the previous household day cannot save');
  view.buttons.get('Back').onPress();
  view.render({});
  view.buttons.get('Review payment').onPress();
  view.render({});
  view.buttons.get('Save statement plan').onPress();
  assert.deepEqual(writes, [['home', { cardId: 'card', currency: 'USD', paymentAccountId: 'cash', statementDate: '2027-01-02',
    dueDate: '2027-01-07', statementCents: 25000, minimumCents: 2000, plannedCents: 4082 }]]);
});

test('upcoming, posted and managed subscription amount changes open review without writing a new amount', () => {
  const plan = { state: 'tracked', classification: 'subscription', updated_at: 'current', source_payment_id: 'linked-origin' };
  const payment = { id: 'charge', date: '2026-12-20', amountCents: 1750 };
  const bill = { id: 'music', name: 'Music', currency: 'USD', cadence: 'monthly', accountName: 'Checking', accountId: 'cash', plan,
    payments: [payment], estimatedAmountCents: 1200, amountChange: { previousCents: 1200, latestCents: 1750 } };
  const actions = [];
  const props = {
    isSaving: false, priceReviewFor: subscriptionPriceChange, onShowSubscription: ({ id }) => actions.push(['review', id]),
    onUseAmount: () => actions.push(['write']),
  };
  const stubs = {
    '@mintea/core': { canRecordBillCancellation, canCompareBill: () => false, formatMoney, formatFullDate, formatShortDate: formatFullDate, isCardStatementPlan },
    '../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../lib/useInlineFocus': { inlineEscape: () => ({}) },
    './overview/MonthlyCards': { LeafContours: empty },
    './billCalendarView': { billScheduleStatus: () => 'Tracked' },
    './ui': { Money: ({ cents }) => formatMoney(cents) },
  };
  // A matched payment can establish a linked subscription price change.
  // A manual schedule needs explicit potential-match evidence instead.
  const manual = { ...bill, plan: { ...plan, source_payment_id: null } };
  const rows = budgetView('RecurringBills', stubs, 'BillScheduleRows', '../apps/mintea/components/');
  assert.doesNotMatch(rows.render({ bills: [manual], ...props }), /Higher charge posted|Possible price increase/);
  const possiblePriceChange = { ...payment, nominalDate: payment.date, dueDate: payment.date };
  assert.match(rows.render({ bills: [{ ...manual, possiblePriceChange }], ...props }), /Possible price increase/);
  const agendas = [
    ['BillEvents', { events: [{ bill, nominalDate: '2027-01-20', date: '2027-01-20', amountCents: 1200, status: 'expected' }], today: '2026-12-21' }],
    ['BillEvents', { events: [{ bill, nominalDate: '2026-12-20', date: '2026-12-20', amountCents: 1750, status: 'posted', paymentId: 'charge' }], today: '2026-12-21' }],
    ['BillScheduleRows', { bills: [bill] }],
  ];
  for (const [component, data] of agendas) {
    const view = budgetView('RecurringBills', stubs, component, '../apps/mintea/components/');
    assert.match(view.render({ ...data, ...props }), /Higher charge posted/);
    [...view.buttons.entries()].find(([label]) => label?.startsWith('Music,'))[1].onPress();
    const details = view.render({ ...data, ...props });
    assert.match(details, /A matched charge.*\$17\.50.*Scheduled amount \$12\.00/);
    assert.equal(view.buttons.has('Use latest amount'), false);
    view.buttons.get('Review subscription amount').onPress();
    assert.doesNotMatch(view.render({ ...data, ...props, priceReviewFor: () => undefined }), /Review subscription amount|Amount changed/);
  }
  assert.deepEqual(actions, [['review', 'music'], ['review', 'music'], ['review', 'music']]);
});

test('opening repeating payments allows transaction inspection, cancellation guidance and an explicit subscription draft', () => {
  const bill = { id: 'first', name: 'Books', accountName: 'Checking', currency: 'USD', cadence: 'monthly',
    estimatedAmountCents: 1499, nextDate: '2027-01-12', plan: null, payments: ['2026-12-12', '2026-11-12', '2026-10-12']
      .map((date, index) => ({ id: index ? String(index) : 'latest', date, amountCents: 1499 })) };
  const actions = [];
  const props = {
    bills: [bill], isSaving: false, priceReviewFor: () => undefined, onTrackSubscription: (value) => actions.push(['draft', value]),
    onCancelEstimate: (value, focus) => actions.push(['guide', value, Boolean(focus.action && focus.row)]),
    onOpenTransaction: (id) => actions.push(['evidence', id]), onHide: () => actions.push(['hide']), onEdit: () => actions.push(['edit']),
  };
  const view = budgetView('RecurringBills', {
    '@mintea/core': { canRecordBillCancellation, canCompareBill: () => false, formatMoney, formatFullDate, formatShortDate: formatFullDate, isCardStatementPlan },
    '../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../lib/useInlineFocus': { inlineEscape: () => ({}) },
    './overview/MonthlyCards': { LeafContours: empty },
    './billCalendarView': { billScheduleStatus: () => 'Estimate' },
    './ui': { Money: ({ cents }) => formatMoney(cents) },
  }, 'BillScheduleRows', '../apps/mintea/components/');
  assert.match(view.render(props), /Est\. .*Jan.*12/);
  [...view.buttons].find(([label]) => label?.startsWith('Books,'))[1].onPress();
  assert.match(view.render(props), /Monthly pattern from 3 posted payments/);
  assert.equal(view.buttons.has('Hide estimate'), false);
  assert.equal(view.buttons.has('Track bill'), false);
  assert.deepEqual(actions, []);
  [...view.buttons].find(([label]) => label?.startsWith('Open payment'))[1].onPress();
  view.buttons.get('Find cancellation steps').onPress();
  view.buttons.get('Track as subscription').onPress();
  assert.deepEqual(actions, [['evidence', 'latest'], ['guide', bill, true], ['draft', bill]]);
  const late = view.render({ ...props, today: '2027-01-13' });
  assert.match(late, /Renewal unconfirmed.*No payment was confirmed for the estimated date of January 12, 2027/);
  assert.doesNotMatch(late, /Past due|Amount due/);
  assert.ok(view.buttons.has('Find cancellation steps'));
  view.render({ ...props, isSaving: true });
  assert.equal(view.buttons.get('Track as subscription').disabled, true);
  view.render({ ...props, onTrackSubscription: undefined });
  assert.ok(view.buttons.has('Hide estimate'));
  assert.ok(view.buttons.has('Track bill'));
  view.render({ ...props, expansion: { id: bill.id, set: (id) => actions.push(['expand', id]) },
    onOpenEstimatePayment: (estimate, paymentId) => actions.push(['estimate-payment', estimate.id, paymentId]) });
  [...view.buttons].find(([label]) => label?.startsWith('Open payment'))[1].onPress();
  [...view.buttons].find(([label]) => label?.startsWith('Books,'))[1].onPress();
  assert.deepEqual(actions.slice(-2), [['estimate-payment', bill.id, 'latest'], ['expand', null]]);
});

test('the first paid date sets the estimate and renewal review is opt-in on new subscriptions only', () => {
  const saves = [];
  const toggle = 'Flag upcoming renewals in Bills';
  let compact = false;
  let modal;
  let view;
  view = budgetView('BillEditor', {
    '@mintea/core': { isCalendarBillCadence, isValidIsoDate, parseMoney, previewBillSchedule,
      SUBSCRIPTION_REVIEW_DAYS, formatMoney, formatCompactDate, formatFullDate, formatMonthLabel },
    '../lib/formKeyboard': frenchKeyboard,
    './AccountPicker': { AccountPicker: empty },
    './budget/BudgetDialog': { BudgetDialog: (props) => { modal = props; return props.children; } },
    './BillDateInput': { BillDateInput: (props) => { view.fields.set(props.label, props); return null; } },
    './RecurringBills': { useCompactBillRows: () => compact, BILL_CADENCE_LABELS: { monthly: 'Monthly', weekly: 'Weekly', once: 'One time' } },
    './ui': { Button: ({ label, onPress, disabled }) => { view.buttons.set(label, { onPress, disabled }); return label; },
      Field: (props) => { view.fields.set(props.label, props); return null; }, ErrorNotice: empty },
  }, 'BillEditor', '../apps/mintea/components/');
  const initial = { name: 'Stream', currency: 'USD', amount_cents: 999, classification: 'subscription',
    cadence: 'weekly', anchor_date: '2027-01-01', account_id: null, source_payment_id: null, evidence_ids: [], state: 'tracked' };
  const props = { initial, creating: true, accounts: [], today: '2026-12-21', visible: true, onSave: (draft) => saves.push(draft) };
  assert.match(view.render(props), /free trial.*12 months from the first scheduled charge.*\$529\.47.*53 scheduled charges.*January 1, 2027 – December 31, 2027/);
  assert.equal(modal.avoidAndroidKeyboard, true);
  assert.match(view.render(props), /Bills flags your next unpaid charge for review when it’s due within 14 days/);
  assert.equal(view.fields.get('Subscription name').placeholder, 'Music or streaming');
  compact = true;
  assert.match(view.render(props), /Jan 1, 2027 – Dec 31, 2027/);
  compact = false;
  assert.equal(view.fields.get(toggle).value, false);
  view.buttons.get('Show charge dates').onPress();
  assert.match(view.render(props), /Jan 2027.*1, 8, 15, 22, 29.*Dec 2027.*3, 10, 17, 24, 31/);
  view.fields.get('First due date').onChange('2026-12-01');
  assert.match(view.render(props), /Next 12 months.*December 21, 2026 – December 20, 2027/);
  view.fields.get('First due date').onChange('2027-02-29');
  assert.doesNotMatch(view.render(props), /12 months/);
  view.buttons.get('Save subscription').onPress();
  assert.deepEqual(saves, []);
  view.fields.get('First due date').onChange('2027-02-28');
  view.buttons.get('Monthly').onPress();
  assert.match(view.render(props), /\$119\.88.*12 scheduled charges/);
  view.fields.get(toggle).onValueChange(true);
  assert.doesNotMatch(view.render({ ...props, stale: true }), /12 months/);
  assert.equal(view.fields.get(toggle).disabled, true);
  assert.deepEqual(saves, []);
  view.render(props);
  view.buttons.get('Save subscription').onPress();
  assert.deepEqual(saves, [{ ...initial, cadence: 'monthly', anchor_date: '2027-02-28', month_anchor_day: null, review_renewal: true }]);
  view.buttons.get('Bill').onPress();
  view.render(props);
  assert.equal(view.fields.get('Bill name').placeholder, 'Rent or insurance');
  assert.equal(view.fields.has(toggle), false);
  view.buttons.get('Subscription').onPress();
  view.render(props);
  assert.equal(view.fields.get(toggle).value, false);
  view.buttons.get('Save subscription').onPress();
  assert.equal('review_renewal' in saves[1], false);
  assert.doesNotMatch(view.render({ ...props, creating: false }), /free trial|12 months/);
  assert.equal(view.fields.has(toggle), false);
  view.render(props);
  view.fields.get(toggle).onValueChange(true);
  view.buttons.get('One time').onPress();
  assert.doesNotMatch(view.render(props), /free trial|12 months/);
  assert.equal(view.fields.has(toggle), false);
  view.buttons.get('Save bill').onPress();
  assert.equal(saves[2].classification, 'bill');
  assert.equal(saves[2].cadence, 'once');
  assert.equal('review_renewal' in saves[2], false);
});

test('checking an uncertain manual bill save preserves edited amount and date for an explicit next action', () => {
  const actions = [];
  const focus = [];
  let view;
  view = budgetView('BillEditor', {
    '@mintea/core': { isCalendarBillCadence, isValidIsoDate, parseMoney, formatMoney, formatFullDate, previewBillSchedule },
    '../lib/formKeyboard': frenchKeyboard,
    './AccountPicker': { AccountPicker: empty },
    './budget/BudgetDialog': { BudgetDialog: ({ focusKey, children }) => { focus.push(focusKey); return children; } },
    './BillDateInput': { BillDateInput: (props) => { view.fields.set(props.label, props); return null; } },
    './RecurringBills': { useCompactBillRows: () => false, BILL_CADENCE_LABELS: { monthly: 'Monthly' } },
    './ui': { Button: ({ label, onPress }) => { view.buttons.set(label, { onPress }); return label; },
      Field: (props) => { view.fields.set(props.label, props); return null; }, ErrorNotice: ({ message }) => message },
  }, 'BillEditor', '../apps/mintea/components/');
  const plan = { name: 'Internet', currency: 'USD', classification: 'bill', amount_cents: 2000, cadence: 'monthly', anchor_date: '2026-12-24' };
  const props = { initial: plan, creating: true, accounts: [], visible: true, today: '2026-12-21', onSave: (input) => actions.push(input),
    onCheckCreation: () => actions.push('check'), onReviewCreated: () => actions.push('review') };
  view.render(props);
  view.fields.get('Expected amount').onChangeText('30.00');
  view.fields.get('First due date').onChange('2026-12-26');
  view.render({ ...props, creationCheck: { status: 'unconfirmed' } });
  assert.equal(focus.at(-1), 'unconfirmed');
  assert.equal(view.buttons.has('Save bill'), false);
  view.buttons.get('Check latest').onPress();
  assert.match(view.render({ ...props, creationCheck: { status: 'unconfirmed', error: true } }), /Could not check the latest schedule/);
  assert.equal(view.buttons.has('Save bill'), false);

  assert.match(view.render({ ...props, creationCheck: { status: 'unconfirmed', error: 'final-charge' } }),
    /Could not verify the final charge.*account access/);
  assert.equal(view.buttons.has('Save bill'), false);
  assert.match(view.render({ ...props, creationCheck: { status: 'deleted' } }), /saved and later deleted/);
  assert.equal(view.buttons.has('Save bill'), false);
  assert.equal(view.buttons.has('Check latest'), false);

  assert.match(view.render({ ...props, creationCheck: { status: 'found', plan } }),
    /Schedule already saved.*Internet.*\$20\.00.*Monthly.*December 24, 2026/);
  assert.equal(focus.at(-1), 'found');
  assert.equal(view.fields.get('Expected amount').value, '30.00');
  assert.equal(view.fields.get('First due date').value, '2026-12-26');
  assert.equal(view.buttons.has('Save bill'), false);
  view.buttons.get('Open saved schedule').onPress();
  assert.deepEqual(actions, ['check', 'review']);

  view.render({ ...props, creationCheck: { status: 'missing' } });
  view.buttons.get('Save bill again').onPress();
  assert.deepEqual(actions[2], { ...plan, amount_cents: 3000, anchor_date: '2026-12-26', month_anchor_day: null });
});

test('the subscription draft preserves corrections until explicit save or confirmed replacement', () => {
  const writes = [];
  let view;
  view = budgetView('BillEditor', {
    '@mintea/core': { isCalendarBillCadence, isValidIsoDate, parseMoney },
    '../lib/formKeyboard': frenchKeyboard,
    './AccountPicker': { AccountPicker: empty }, './budget/BudgetDialog': { BudgetDialog: pass },
    './BillDateInput': { BillDateInput: empty }, './RecurringBills': { BILL_CADENCE_LABELS: { monthly: 'Monthly' } },
    './ui': { Button: ({ label, onPress, disabled }) => { view.buttons.set(label, { onPress, disabled }); return label; },
      Field: (props) => { view.fields.set(props.label, props); return null; }, ErrorNotice: ({ message }) => message },
  }, 'BillEditor', '../apps/mintea/components/');
  const initial = { name: 'Books', currency: 'USD', amount_cents: 1499, cadence: 'monthly', anchor_date: '2027-01-12',
    account_id: 'cash', source_payment_id: 'oldest', classification: 'subscription', evidence_ids: ['newest', 'middle', 'oldest'] };
  const props = { initial, reviewingEstimate: true, accounts: [{ id: 'cash', name: 'Checking' }], visible: true, today: '2026-12-21',
    onSave: (draft) => writes.push(draft), onReload: () => writes.push('reload') };
  assert.match(view.render(props), /Checking.*USD.*3 posted payments/);
  assert.equal(view.fields.get('Currency code').editable, false);
  assert.equal(view.buttons.has('Choose an account'), false);
  view.fields.get('Subscription name').onChangeText('Book club');
  view.fields.get('Expected amount').onChangeText('15.01');
  const stale = { ...props, stale: true };
  assert.match(view.render(stale), /estimate changed.*draft is still here/);
  assert.equal(view.buttons.get('Save subscription').disabled, true);
  view.buttons.get('Save subscription').onPress();
  view.buttons.get('Load latest estimate').onPress();
  view.render(stale);
  view.buttons.get('Keep draft').onPress();
  view.render(stale);
  assert.equal(view.fields.get('Subscription name').value, 'Book club');
  assert.equal(view.fields.get('Expected amount').value, '15.01');
  assert.deepEqual(writes, []);
  view.render(props);
  view.buttons.get('Save subscription').onPress();
  assert.deepEqual(writes, [{ ...initial, amount_cents: 1501, name: 'Book club', month_anchor_day: null }]);
});

test('portfolio results update payoff savings when the budget changes and keep the minimum-only baseline', () => {
  const debts = [
    { id: 'small', balanceCents: 10_000, aprBasisPoints: 0, minimumCents: 10_000 },
    { id: 'larger', balanceCents: 50_000, aprBasisPoints: 1_200, minimumCents: 10_000 },
  ];
  const names = new Map([['small', 'Small loan'], ['larger', 'Credit card']]);
  const view = budgetView('DebtPortfolioResults', {
    '@mintea/core': { formatMoney, formatMonthLabel, planningMonth: planning.planningMonth },
    './debtComparison': { compareCompletedPayoffs },
    './fields': { PlanFigure: ({ label, cents }) => `${label}: ${formatMoney(cents)}` },
  }, 'DebtPortfolioResults', planningComponents);
  const props = { today: '2026-12-21', names, minimumOnly: planning.estimateMinimumDebtPayoff(debts) };
  const render = (more) => view.render({ ...props, estimate: planning.compareDebtPayoffs(debts, more) }).replaceAll('<!-- -->', '');
  const original = render(20_000);
  assert.match(original, /Apr 2027.*2 months sooner · \$4\.30 less interest/);
  assert.match(original, /Minimum payments only.*6 months to payoff · \$15\.55 estimated interest/);
  const updated = render(25_000);
  assert.match(updated, /Mar 2027.*3 months sooner · \$5\.91 less interest/);
  assert.match(updated, /Minimum payments only.*6 months to payoff · \$15\.55 estimated interest/);
  assert.doesNotMatch(render(19_999), /months sooner/);

  const unableToPayDown = [{ ...debts[0] }, { ...debts[1], minimumCents: 500 }];
  const stalled = view.render({
    ...props, estimate: planning.compareDebtPayoffs(unableToPayDown, 25_000), minimumOnly: planning.estimateMinimumDebtPayoff(unableToPayDown),
  });
  assert.match(stalled, /Minimum payments only.*At least one balance stays flat or grows/);
  assert.doesNotMatch(stalled, /Compared with minimums/);
});

test('forecast paycheck editor applies and removes multiple assumptions without publishing a draft', async () => {
  const forecastUrl = new URL('../packages/core/src/domain/cashForecast.ts', import.meta.url).href;
  const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
    return nextResolve(context.parentURL === forecastUrl && specifier === './planning' ? './planning.ts' : specifier, context);
  } });
  const { forecastPaycheckChangeIssue, reviewForecastPaychecks, shiftForecastDate } = await import(forecastUrl).finally(() => hooks.deregister());
  let view;
  const requested = [];
  const field = (props) => { view.fields.set(props.label, props); return props.error ?? null; };
  const { readPlanMoney } = loadView('fields.tsx', planningComponents, (name) => ({
    'react-native': { Platform: { OS: 'ios' } }, '@mintea/core': { isPlanningAmount, parseBudgetAmount },
    '../../lib/formKeyboard': frenchKeyboard, '../ui': {},
  }[name] ?? require(name)));
  view = budgetView('ForecastPaycheckEntry', {
    '@mintea/core': { forecastPaycheckChangeIssue, shiftForecastDate, formatBudgetAmount: budget.formatBudgetAmount, formatFullDate, formatMoney },
    '../../lib/useInlineFocus': { useInlineFocus: () => ({ target: () => undefined, request: (key) => requested.push(key) }), inlineEscape: () => ({}) },
    '../DateInput': { DateInput: field }, './fields': { MoneyField: field, readPlanMoney },
  }, 'ForecastPaycheckEntry', planningComponents);
  let changes = [];
  const scope = { today: '2026-12-21', end: '2027-03-20', currency: 'CAD', accountIds: new Set(['checking']), activity: [] };
  const estimate = { id: 'estimated', date: '2027-01-05', kind: 'paycheck', name: 'Payroll', amountCents: 140000 };
  const inferred = [estimate];
  const render = (props) => view.render({ scope, scopeId: 'checking', changes, inferred, through: '2027-01-19',
    review: reviewForecastPaychecks(inferred, changes, scope, '2027-01-19'),
    canEdit: true, accountName: 'Checking', onChange: (entry) => {
      const rest = changes.filter(({ id }) => id !== entry.id);
      changes = entry.remove ? rest : [...rest, entry];
      return true;
    }, ...props });
  const add = () => { render(); view.buttons.get('Add expected paycheck').onPress(); render(); };
  const amount = (value) => view.fields.get('Paycheck amount (CAD)').onChange(value);
  const date = (value) => view.fields.get('Expected deposit date').onChange(value);
  const apply = () => { render(); view.buttons.get('Use in forecast').onPress(); };
  render({ canEdit: false });
  assert.equal(view.buttons.has('Add expected paycheck'), false);

  add();
  assert.match(render(), /Checking.*this session/);
  amount('1234,56');
  date(scope.today);
  apply();
  assert.deepEqual(changes, []);
  assert.match(render(), /Choose a date from December 22, 2026/);
  date('2026-12-23');
  apply();
  assert.deepEqual(changes.map(({ deposit }) => deposit), [{ date: '2026-12-23', amountCents: 123456 }]);

  add();
  amount('1200,01');
  date('2026-12-29');
  render({ scopeId: 'changed' });
  view.buttons.get('Use in forecast').onPress();
  assert.equal(changes.length, 1);
  assert.match(render({ scopeId: 'changed' }), /cash accounts changed/);
  view.buttons.get('Cancel draft').onPress();
  assert.equal(changes.length, 1);
  add();
  amount('1200,01');
  date('2026-12-29');
  apply();
  assert.equal(changes.length, 2);

  render();
  view.buttons.get(`Edit ${formatMoney(123456, { currency: 'CAD' })} paycheck for December 23, 2026`).onPress();
  render();
  assert.equal(view.fields.get('Paycheck amount (CAD)').value, '1234.56');
  amount('1300,01');
  apply();
  assert.equal(changes.find(({ deposit }) => deposit.date === '2026-12-23').deposit.amountCents, 130001);
  render();
  view.buttons.get(`Remove ${formatMoney(120001, { currency: 'CAD' })} paycheck for December 29, 2026`).onPress();
  assert.equal(changes.length, 1);
  assert.equal(requested.at(-1), 'add');

  render();
  view.buttons.get('Review estimates').onPress();
  render();
  view.buttons.get('Adjust estimate for Payroll on January 5, 2027').onPress();
  assert.match(render(), /Adjust the .* estimate for Payroll on January 5, 2027/);
  date('2027-01-06');
  amount('1401,50');
  render();
  view.buttons.get('Replace estimate').onPress();
  assert.match(render(), /Replaces the estimate on January 5, 2027/);
  assert.equal(changes.length, 2);
  assert.equal(changes.at(-1).estimate.id, estimate.id);
  assert.deepEqual(changes.at(-1).deposit, { date: '2027-01-06', amountCents: 140150 });
  view.buttons.get(`Edit ${formatMoney(140150, { currency: 'CAD' })} paycheck for January 6, 2027`).onPress();
  render();
  view.buttons.get('Omit estimate').onPress();
  assert.match(render(), /Omitted estimate.*Estimate omitted for January 5, 2027/);
  view.buttons.get('Remove estimate adjustment for January 5, 2027').onPress();
  render();
  assert.equal(changes.length, 1);
  assert.equal(view.buttons.has('Adjust estimate for Payroll on January 5, 2027'), true);
});

test('forecast day links distinguish two bills scheduled for the same date', () => {
  const view = budgetView('ForecastDayReview', { '@mintea/core': { formatMoney, formatFullDate } }, 'ForecastDayReview', planningComponents);
  const opening = [];
  const first = { billId: 'internet', date: '2027-01-04', nominalDate: '2027-01-03' };
  const second = { billId: 'insurance', date: '2027-01-04', nominalDate: '2027-01-04' };
  view.render({
    currency: 'USD',
    day: { openingCents: 10000, balanceCents: 9300, everydayCents: 0, scenarioCents: 0, events: [
      { id: 'first', name: 'Internet', kind: 'tracked-bill', amountCents: -200, billOccurrence: first },
      { id: 'second', name: 'Insurance', kind: 'estimated-bill', amountCents: -500, billOccurrence: second },
    ] },
    actions: { openBill: (bill) => opening.push(bill) },
  });
  view.buttons.get('Review Insurance in Bills').onPress();
  view.buttons.get('Review Internet in Bills').onPress();
  assert.deepEqual(opening, [second, first]);
});

test('purchase check reviews one dated native amount, withholds stale results, and resets the draft', async () => {
  const forecastUrl = new URL('../packages/core/src/domain/cashForecast.ts', import.meta.url).href;
  const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
    return nextResolve(context.parentURL === forecastUrl && specifier === './planning' ? './planning.ts' : specifier, context);
  } });
  const { compareForecastPurchase, forecastDaysBetween, projectDailyCash } = await import(forecastUrl).finally(() => hooks.deregister());
  const today = '2026-12-21';
  const purchase = '2026-12-22';
  const projection = projectDailyCash({ today, horizon: 30, startingCents: 10_000, everydayCents: 0, events: [
    { id: 'rent', name: 'Rent', kind: 'tracked-bill', date: purchase, amountCents: -3000 },
    { id: 'pay', name: 'Paycheck', kind: 'paycheck', date: '2026-12-26', amountCents: 4000 },
  ] });
  let view;
  const focus = [];
  const scheduledFocusOrigins = [];
  const scheduledAction = {};
  const title = {};
  const field = (props) => {
    view.fields.set(props.label, props);
    if (props.ref) props.ref.current = { focus: () => focus.push(props.label) };
    return props.error ?? null;
  };
  const fieldStubs = {
    'react-native': { Platform: { OS: 'ios' }, Text: pass, View: pass },
    '@mintea/core': { isPlanningAmount, parseBudgetAmount },
    '../../lib/formKeyboard': frenchKeyboard,
    '../ui': { Field: field, Money: empty },
  };
  const { readPlanMoney } = loadView('fields.tsx', '../apps/mintea/components/planning/', (name) => fieldStubs[name] ?? require(name));
  view = budgetView('ForecastPurchaseCheck', {
    'react-native': { Platform: { OS: 'ios' }, Text: ({ children, ref }) => {
      if (children === 'Budget purchase' && ref) ref.current = title;
      return children;
    }, View: pass, Keyboard: { dismiss() {} },
      Pressable: ({ onPress, children }) => { view.buttons.set('expand', { onPress }); return children; } },
    '@mintea/core': { compareForecastPurchase, forecastDaysBetween, formatBudgetAmount: budget.formatBudgetAmount, formatFullDate, formatShortDate, formatMoney },
    '../../lib/useInlineFocus': { useInlineFocus: () => ({
      target: (_, ref) => ref,
      captureOrigin: () => scheduledAction,
      request(key, origin) {
        focus.push(key);
        if (origin) scheduledFocusOrigins.push(origin);
      },
    }), inlineEscape: () => ({}) },
    '../DateInput': { DateInput: field },
    '../ui': {
      DecorativeIcon: empty, ErrorNotice: ({ message }) => message, Money: ({ cents }) => formatMoney(cents),
      Button: ({ label, onPress, className }) => { view.buttons.set(label, { onPress, className }); return label; },
      IconButton: ({ label, onPress, disabled }) => { view.buttons.set(label, { onPress, disabled }); return label; },
    },
    './fields': { MoneyField: field, readPlanMoney },
    './ForecastDayReview': { ForecastDayReview: ({ day }) => day.events.map(({ name }) => name).join(', ') },
  }, 'ForecastPurchaseCheck', '../apps/mintea/components/planning/');
  const props = {
    scope: 'checking:USD', days: projection.days, today, through: projection.days.at(-1).date,
    currency: 'USD', unavailable: 'Checking forecast inputs.', assumptions: 'End-of-day estimate.',
  };
  view.render(props);
  assert.equal(view.fields.size, 0);
  view.buttons.get('expand').onPress();
  view.render(props);
  view.fields.get('Purchase amount (USD)').onSubmitEditing();
  view.fields.get('Minimum closing cash (USD)').onSubmitEditing();
  assert.deepEqual(focus, ['Minimum closing cash (USD)', 'Purchase date']);
  view.fields.get('Purchase amount (USD)').onChange('1,234');
  view.render(props);
  view.buttons.get('Check purchase').onPress();
  assert.match(view.render(props), /above zero with up to two decimal places/);
  assert.equal(view.fields.get('Purchase amount (USD)').value, '1,234');
  assert.doesNotMatch(view.render(props), /Without purchase/);
  assert.equal(focus.at(-1), 'amount');
  view.fields.get('Purchase amount (USD)').onChange('20,00');
  view.render(props);
  view.fields.get('Purchase date').onChange('2027-01-20');
  view.render(props);
  view.fields.get('Minimum closing cash (USD)').onChange('-1,234');
  view.render(props);
  view.buttons.get('Check purchase').onPress();
  assert.match(view.render(props), /Enter a minimum balance/);
  assert.equal(focus.at(-1), 'minimum');
  view.fields.get('Minimum closing cash (USD)').onChange('60');
  view.render(props);
  view.buttons.get('Check purchase').onPress();
  assert.match(view.render(props), /Choose a date/);
  assert.equal(focus.at(-1), 'date');
  view.fields.get('Purchase date').onChange(purchase);
  view.render(props);
  view.buttons.get('Check purchase').onPress();
  const options = view.render(props);
  assert.match(options, /Up to \$10\.00 on December 22.*full amount first fits on December 26/);
  assert.match(options, /A paycheck is expected on that date\. Check when the deposit will be available/);
  assert.doesNotMatch(options, /A paycheck is expected on the purchase date/);
  assert.equal(focus.at(-1), 'result');
  view.buttons.get('Try December 26, 2026').onPress();
  assert.match(view.render(props), /Cash stays at or above your minimum.*A paycheck is expected on the purchase date/);
  assert.match(view.render({ ...props, scheduledOnly: true }), /Scheduled cash stays at or above your minimum/);
  assert.equal(view.fields.get('Purchase date').value, '2026-12-26');
  assert.equal(view.fields.get('Purchase amount (USD)').value, '20,00');
  view.fields.get('Purchase date').onChange(purchase);
  assert.doesNotMatch(view.render(props), /Without purchase/);
  view.buttons.get('Check purchase').onPress();
  view.render(props);
  view.buttons.get('Try $10.00').onPress();
  assert.match(view.render(props), /Cash stays at or above your minimum.*With purchase.*At your minimum/);
  assert.equal(view.fields.get('Purchase amount (USD)').value, '10.00');
  view.fields.get('Purchase amount (USD)').onChange('20,00');
  view.render(props);
  view.buttons.get('Check purchase').onPress();
  const result = view.render(props);
  assert.match(result, /Without purchase.*\$70\.00.*\$10\.00 above.*No modeled day below minimum/);
  assert.match(result, /With purchase.*\$50\.00.*\$10\.00 below.*First below minimum.*December 22/);
  assert.match(result, /4 of 30 days below minimum.*0 without purchase/);
  view.buttons.get('Review days below minimum').onPress();
  assert.match(view.render(props), /December 22, 2026.*Day 1 of 4.*\$10\.00 below minimum.*Closing cash with purchase \$50\.00.*Original forecast.*Rent/);
  assert.equal(view.buttons.get('Previous day below minimum').disabled, true);
  assert.equal(focus.at(-1), 'date');
  view.buttons.get('Next day below minimum').onPress();
  assert.match(view.render(props), /December 23, 2026.*Day 2 of 4/);
  assert.equal(view.buttons.get('Previous day below minimum').disabled, false);
  view.buttons.get('Hide shortfall details').onPress();
  assert.doesNotMatch(view.render(props), /Day 2 of 4/);
  assert.equal(focus.at(-1), 'review');
  view.buttons.get('Review purchase day').onPress();
  assert.match(view.render(props), /Original forecast.*Rent.*minus \$20\.00.*Closing cash with purchase \$50\.00/);
  assert.match(view.render({ ...props, days: projection.days.slice(0, 1), through: today }), /Choose a date from/);
  assert.doesNotMatch(view.render({ ...props, days: undefined }), /Without purchase|No modeled day|full amount first fits/);
  let enteredCash = false;
  assert.match(view.render({
    ...props, days: undefined, unavailable: 'Some posted activity is newer than your starting cash.',
    onEnterCash: () => { enteredCash = true; },
  }), /Some posted activity is newer than your starting cash\..*Enter current starting cash/);
  view.buttons.get('Enter current starting cash').onPress();
  assert.equal(enteredCash, true);
  assert.match(view.render({ ...props, days: undefined, scope: undefined }), /Checking forecast inputs/);
  assert.doesNotMatch(view.render({ ...props, scope: 'other-account:USD' }), /Without purchase/);
  assert.equal(view.fields.get('Purchase amount (USD)').value, '');
  view.render(props);
  view.buttons.get('Reset purchase').onPress();
  assert.doesNotMatch(view.render(props), /Without purchase/);
  assert.equal(focus.at(-1), 'amount');
  assert.equal(view.fields.get('Purchase amount (USD)').value, '');
  assert.equal(view.fields.get('Minimum closing cash (USD)').value, '0.00');

  view.fields.get('Purchase amount (USD)').onChange('20.00');
  view.render(props);
  view.fields.get('Purchase date').onChange(purchase);
  view.render(props);
  view.fields.get('Minimum closing cash (USD)').onChange('60');
  const redemptions = [];
  const budgetPurchase = { request: {}, status: 'ready', currency: 'USD', amountCents: 725,
    take: (currency) => { redemptions.push(currency); return redemptions.length === 1 ? 725 : null; }, dismiss() {} };
  assert.doesNotMatch(view.render({ ...props, budgetPurchase, days: undefined }), /\$7\.25/);
  assert.match(view.render({ ...props, budgetPurchase: { ...budgetPurchase, currency: 'CAD' } }), /Choose a CAD cash account or forecast/);
  assert.deepEqual(redemptions, []);
  view.render({ ...props, budgetPurchase });
  assert.equal(view.fields.get('Purchase amount (USD)').value, '20.00');
  const replace = view.buttons.get('Replace amount with $7.25 from Budget');
  replace.onPress();
  assert.doesNotMatch(view.render(props), /Without purchase/);
  assert.equal(view.fields.get('Purchase amount (USD)').value, '7.25');
  assert.equal(view.fields.get('Purchase date').value, purchase);
  assert.equal(view.fields.get('Minimum closing cash (USD)').value, '60');
  view.buttons.get('Check purchase').onPress();
  assert.match(view.render(props), /With purchase.*\$62\.75/);
  assert.deepEqual(redemptions, ['USD']);

  view.buttons.get('expand').onPress();
  const reveal = [];
  const arrival = { ...props, days: undefined, unavailable: 'Three tracked bills are outside this forecast.',
    onRevealBudgetPurchase: (node, current) => reveal.push({ node, current }) };
  const checking = { ...budgetPurchase, request: {}, status: 'checking' };
  view.render({ ...arrival, budgetPurchase: checking });
  assert.match(view.render({ ...arrival, budgetPurchase: checking }), /Budget purchase.*Checking your Budget purchase/);
  view.paint();
  assert.equal(reveal[0].node, title);
  assert.equal(reveal[0].current(), true);
  const unavailable = view.render({ ...arrival, budgetPurchase: { ...budgetPurchase, request: checking.request } });
  assert.match(unavailable, /Budget purchase.*Three tracked bills are outside this forecast.*Dismiss Budget purchase/);
  assert.doesNotMatch(unavailable, /\$7\.25/);
  const opened = [];
  const billOccurrence = { billId: 'electric', date: '2027-01-04', nominalDate: '2027-01-03' };
  view.render({ ...arrival, excludedBill: { name: 'Electric', billOccurrence },
    actions: { openBill: (bill) => opened.push(bill) }, budgetPurchase: { ...budgetPurchase, request: checking.request } });
  view.buttons.get('Review Electric in Bills').onPress();
  assert.deepEqual(opened, [billOccurrence]);
  view.render({ ...arrival, budgetPurchase: { ...budgetPurchase, request: checking.request } });
  assert.equal(view.buttons.has('Review Electric in Bills'), false);
  view.paint();
  assert.equal(reveal.length, 1);

  view.dimensions.width = 320;
  let scheduledChoices = 0;
  const blocked = { ...props, days: undefined, unavailable: undefined, spendingHistory: {
    window: 'October 22 through December 20, 2026', onUseScheduledCash() { scheduledChoices++; },
  } };
  const markup = view.render(blocked);
  assert.equal(markup.match(/too little recorded activity/g).length, 1);
  assert.match(markup, /October 22 through December 20, 2026.*Use scheduled cash only/);
  assert.doesNotMatch(markup, /Check purchase|Cash stays at or above/);
  assert.match(view.buttons.get('Use scheduled cash only').className, /max-w-full/);
  view.buttons.get('Use scheduled cash only').onPress();
  assert.doesNotMatch(view.render({ ...props, scheduledOnly: true }), /too little recorded activity/);
  assert.equal(focus.at(-1), 'amount');
  assert.equal(view.fields.get('Purchase amount (USD)').stackOnPhone, true);

  view.buttons.get('expand').onPress();
  assert.equal(view.render(blocked).match(/too little recorded activity/g).length, 1);
  view.buttons.get('Use scheduled cash only').onPress();
  view.render({ ...props, scheduledOnly: true });
  assert.equal(focus.at(-1), 'toggle');

  view.buttons.get('expand').onPress();
  const otherIssue = 'Review an overdue bill before testing a purchase.';
  assert.match(view.render({ ...blocked, unavailable: otherIssue }), /too little recorded activity.*Review an overdue bill/);
  view.buttons.get('Use scheduled cash only').onPress();
  const stillBlocked = view.render({ ...props, days: undefined, unavailable: otherIssue, scheduledOnly: true });
  assert.match(stillBlocked, /Review an overdue bill/);
  assert.doesNotMatch(stillBlocked, /too little recorded activity|Cash stays at or above/);
  assert.equal(focus.at(-1), 'unavailable');
  assert.equal(scheduledChoices, 3);
  assert.deepEqual(scheduledFocusOrigins, [scheduledAction, scheduledAction, scheduledAction]);

  view.unmount();
  assert.equal(reveal[0].current(), false);
});

test('compact weekly pace starts closed and opens the original target for the selected week', () => {
  const view = budgetView('BudgetWeeklyPace');
  const today = '2026-12-21';
  const opened = [];
  const props = {
    today, compact: true, canPlan: true, openTarget: ({ start, end }) => opened.push([start, end]),
    monthlyRemainingCents: null,
    weeks: weeklyBudgetPace('2026-12-01', today, 4025, [{ date: today, amount_cents: -2024 }]),
  };
  const brief = view.render(props);
  assert.match(brief, /\$11\.15 over/);
  assert.doesNotMatch(brief, /Week allowance/);
  assert.equal(view.buttons.has('Previous week'), false);
  view.buttons.get('Plan from a weekly target').onPress();
  assert.deepEqual(opened, [['2026-12-21', '2026-12-27']]);

  const disclosure = [...view.buttons].find(([label]) => label.startsWith('Weekly pace, '))[1];
  assert.equal(disclosure.accessibilityState.expanded, false);
  disclosure.onPress();
  const full = view.render(props);
  assert.match(full, /Week allowance/);
  assert.match(full, /\$9\.09/);
  assert.match(full, /\$20\.24/);
  view.buttons.get('Previous week').onPress();
  view.render(props);
  view.buttons.get('Plan from a weekly target').onPress();
  assert.deepEqual(opened.at(-1), ['2026-12-14', '2026-12-20']);

  const desktop = budgetView('BudgetWeeklyPace');
  assert.match(desktop.render({ ...props, compact: false }), /Week allowance/);
  assert.equal(desktop.buttons.has('Previous week'), true);
});

test('the Budget starter puts setup before posted spending only for the current, settled month with no limits', () => {
  const view = budgetView('BudgetSummary');
  view.dimensions.width = 320;
  const complete = { isSuccess: true, isPaused: false, isFetching: false };
  const situation = { verified: true, currentMonth: true, partialActivity: false, hasLimits: false };
  const actions = [];
  const categoryLimitTrigger = { current: null };
  const props = { summary: null, room: { remainingCents: null }, cap: budgetProgress(null, -650),
    limits: budgetProgress(null, -650), unplannedCents: -650, overCount: 0, transactions: [], canAdd: true,
    onCap: () => actions.push('cap'), onAdd: () => actions.push('category'), categoryLimitTrigger };

  const starter = view.render({ ...props, starter: showBudgetStarter([complete, complete], situation) });
  assert.match(starter, /Start with one limit.*Set monthly cap.*Category limit.*Net credit.*USD.*\$6\.50/);
  assert.doesNotMatch(starter, /Flexible spending room|None set|Not set/);
  assert.equal(view.buttons.get('Set monthly cap').variant ?? 'primary', 'primary');
  assert.match(view.buttons.get('Add a category limit').className, /min-h-12.*border-mint-100\/30/);
  assert.equal(view.buttons.get('Add a category limit').ref, categoryLimitTrigger);
  assert.deepEqual(actions, []);
  view.buttons.get('Set monthly cap').onPress();
  view.buttons.get('Add a category limit').onPress();
  assert.deepEqual(actions, ['cap', 'category']);
  for (const read of [{ isSuccess: false }, { isPaused: true }, { isFetching: true }]) {
    assert.equal(showBudgetStarter([complete, { ...complete, ...read }], situation), false);
  }
  for (const changed of [{ verified: false }, { currentMonth: false }, { partialActivity: true }, { hasLimits: true }]) {
    const starter = showBudgetStarter([complete], { ...situation, ...changed });
    assert.match(view.render({ ...props, starter }), /Flexible spending room.*Net credit.*Set cap.*Add limit/);
    assert.equal(view.buttons.get('Add a category limit').ref, categoryLimitTrigger);
  }
});

test('the first-limit card pairs compact actions and keeps posted evidence available across wide and enlarged layouts', () => {
  let width = 320;
  let fontScale = 1;
  let measure;
  const controls = new Map();
  const view = budgetView('BudgetSummary', {
    'react-native': {
      Platform: { OS: 'web' },
      useWindowDimensions: () => ({ width, fontScale }),
      View: ({ children, className, onLayout, nativeID }) => {
        if (onLayout) measure = onLayout;
        return createElement('div', { className, id: nativeID }, children);
      },
      Text: ({ children, accessibilityRole, 'aria-level': level, numberOfLines }) => {
        assert.equal(numberOfLines, undefined);
        return accessibilityRole === 'header' ? createElement(`h${level}`, null, children) : children;
      },
      Pressable: ({ children, className, accessibilityLabel, onPress, 'aria-controls': controlsId, 'aria-expanded': expanded }) => {
        if (controlsId) controls.set(controlsId, { onPress, expanded });
        return createElement('button', { className, 'aria-label': accessibilityLabel, 'aria-controls': controlsId, 'aria-expanded': expanded }, children);
      },
    },
    '../SpendingTransactions': {
      SpendingTransactions: ({ transactions, currency, showContext }) =>
        `${transactions[0].id} ${currency} ${showContext ? 'with context' : ''}`,
    },
  });
  const props = {
    starter: true, summary: null, room: null, cap: budgetProgress(null, 1125), limits: budgetProgress(null, 1125),
    unplannedCents: 1125, overCount: 0, transactions: [{ id: 'posted-fixture' }], canAdd: true, postedThrough: 'Dec 25',
  };
  view.render(props);
  measure({ nativeEvent: { layout: { width: 286 } } });
  const phone = view.render(props);
  assert.match(phone, /justify-center gap-3 px-3 py-4.*<h2>Start with one limit<\/h2><div class="items-start gap-x-1\.5 gap-y-2 flex-row flex-wrap">Set monthly cap.*Category limit/);
  assert.match(view.buttons.get('Set monthly cap').className, /!px-2/);
  assert.match(phone, /<button class="min-h-12 min-w-11[^"]+!px-2[^"]+" aria-label="Add a category limit">Category limit<\/button>/);
  assert.match(phone, /Net posted.*USD.*\$11\.25Through Dec 25.*Calculation.*View transactions \(1\)/);
  assert.doesNotMatch(phone, /posted-fixture|\$0\.00|left/);
  const [calculationId, activityId] = controls.keys();
  assert.notEqual(activityId, calculationId);
  assert.deepEqual([...controls.values()].map(({ expanded }) => expanded), [false, false]);
  assert.ok(phone.includes(`id="${activityId}"`));
  assert.ok(phone.includes(`id="${calculationId}"`));
  controls.get(activityId).onPress();
  assert.match(view.render(props), /Posted USD entries.*posted-fixture USD with context/);
  assert.equal(controls.get(activityId).expanded, true);

  width = 1260;
  measure({ nativeEvent: { layout: { width: 952 } } });
  const desktop = view.render(props);
  assert.match(desktop, /overflow-hidden flex-row items-stretch.*Start with one limit.*Set monthly cap.*Add a category limit.*\$11\.25/);
  assert.match(view.buttons.get('Set monthly cap').className, /!px-3/);
  assert.equal(controls.get(activityId).expanded, true);
  controls.get(calculationId).onPress();
  const calculation = view.render(props);
  assert.match(calculation, /Set a monthly cap or a category limit to see how much is left.*Net posted outside category limits.*\$11\.25/);
  assert.doesNotMatch(calculation, /posted-fixture|\$0\.00/);
  assert.equal(controls.get(activityId).expanded, false);
  assert.equal(controls.get(calculationId).expanded, true);

  width = 320;
  measure({ nativeEvent: { layout: { width: 286 } } });
  for (const enlargedScale of [1.15, 2]) {
    fontScale = enlargedScale;
    const largeText = view.render(props);
    assert.match(largeText, /<h2>Start with one limit<\/h2><div class="items-start gap-2 ">Set monthly cap.*Category limit/);
    assert.match(view.buttons.get('Set monthly cap').className, /!px-3/);
    assert.doesNotMatch(largeText, /overflow-hidden flex-row items-stretch/);
    assert.equal(controls.get(calculationId).expanded, true);
  }
});

function carryReviewFixture({ applyCarry = () => 1, checkPlans } = {}) {
  const category = { id: 'groceries', name: 'Groceries', updated_at: 'category-1', rollover_enabled: true };
  const second = { id: 'supplies', name: 'Cat supplies', updated_at: 'category-2', rollover_enabled: true };
  const reviewedReads = new Map([
    ['2024-01-01', { data: [
      { category_id: category.id, id: 'january', updated_at: 'january-1', planned_cents: 10000, carry_forward_cents: 0 },
      { category_id: second.id, id: 'january-supplies', updated_at: 'january-2', planned_cents: 8000, carry_forward_cents: 0 },
    ] }],
    ['2024-02-01', { data: [
      { category_id: category.id, id: 'february', household_id: 'family', month: '2024-02-01', updated_at: 'february-1', planned_cents: 10000, carry_forward_cents: 0 },
      { category_id: second.id, id: 'february-supplies', household_id: 'family', month: '2024-02-01', updated_at: 'february-2', planned_cents: 8000, carry_forward_cents: 0 },
    ] }],
    ['carry', { data: { rows: [{ id: category.id, amountCents: 6000 }], familyAccountIds: ['family'], sourceRevision: 'spending-1' } }],
  ]);
  const switches = new Map();
  const requests = [];
  const reads = [];
  const outcomes = [];
  const mutationErrors = new Map();
  let mutationIndex = 0;
  let pending;
  let dismissed = 0;
  const view = budgetView('BudgetCopyPreview', {
    '@mintea/core': { ...budget, formatMoney, formatMonthLabel, budgetPlansQuery: (_client, month) => ({ queryKey: [month] }),
      queryKeys: { budgetSpending: () => ['carry'], budgetPlans: (month) => [month], budgetIrregularTargets: () => ['targets'] },
      applyReviewedBudgetCarry: (_client, input) => { requests.push(input); return applyCarry(input); },
      fetchBudgetPlans: (_client, month, householdId) => { reads.push({ month, householdId }); return checkPlans(); },
      applyReviewedBudgetCopy: () => assert.fail('existing-limit carry uses its own mutation') },
    '@tanstack/react-query': {
      useQuery: ({ queryKey: [name], enabled }) => enabled ? { fetchStatus: 'idle', ...reviewedReads.get(name) }
        : { fetchStatus: 'idle', isPending: true },
      useQueryClient: () => ({ invalidateQueries: async () => {} }),
      useMutation: ({ mutationFn, onSuccess, onError, onSettled }) => {
        const index = mutationIndex++;
        return {
          error: mutationErrors.get(index),
          mutate(input) {
            mutationErrors.delete(index);
            pending = (async () => {
              try { await onSuccess?.(await mutationFn(input), input); }
              catch (error) { mutationErrors.set(index, error); await onError?.(error, input); }
              finally { onSettled?.(); }
            })();
          },
        };
      },
    },
    '../Switch': { Switch: (props) => { switches.set(props.accessibilityLabel, props); return null; } },
    './budgetCopyReview': budgetCopyReview,
  });
  const props = { client: {}, householdId: 'family', month: '2024-02-01', today: '2024-02-01',
    categories: new Map([[category.id, category], [second.id, second]]), excludedCategoryIds: new Set(),
    close: () => { dismissed++; }, applied: (message) => outcomes.push(message) };
  const render = (overrides = {}) => { mutationIndex = 0; switches.clear(); return view.render({ ...props, ...overrides }); };
  const press = (label) => view.buttons.get(label).onPress();
  function enterSelection() {
    render();
    press('Review carry on existing limits');
    return render();
  }
  return { view, render, press, reviewedReads, switches, requests, reads, outcomes, enterSelection,
    finish: () => pending, get dismissed() { return dismissed; } };
}

test('carry review explains a budget with no Family accounts and offers a return to copying', () => {
  const { view, press, reviewedReads, enterSelection, switches, requests, render } = carryReviewFixture();
  reviewedReads.set('carry', { isSuccess: true, data: { rows: [], familyAccountIds: [], sourceRevision: 'private-only' } });

  const selection = enterSelection();
  assert.match(selection, /No Family accounts are available for carry.*copy base limits into categories without one/);
  assert.doesNotMatch(selection, /Complete posted Family activity is unavailable/);
  assert.equal(view.buttons.get('Review 0 limits selected for carry').disabled, true);
  assert.equal(switches.size, 0);
  assert.deepEqual(requests, []);

  reviewedReads.set('carry', { isError: true, error: new Error('Could not read activity') });
  assert.match(render(), /Complete posted Family activity is unavailable/);
  press('Back to copying limits');
  render();
  assert.equal(view.getDialog().title, 'Review last month’s limits');
});

test('the copy review with no category limits points to the separate monthly cap draft', () => {
  const { render, reviewedReads } = carryReviewFixture();
  reviewedReads.set('2024-01-01', { data: [] });
  reviewedReads.set('2024-02-01', { data: [] });
  assert.match(render(), /No new category limits are available to copy.*If Feb 2024 has no monthly cap, close this review and choose Set cap.*cap from Jan 2024/);
});

test('carry review explains when the last eligible limit was removed during the review', () => {
  const { view, reviewedReads, enterSelection, render } = carryReviewFixture();
  enterSelection();
  reviewedReads.set('2024-02-01', { isSuccess: true, data: [] });
  const selection = render();
  assert.match(selection, /No existing limits are eligible for carry/);
  assert.doesNotMatch(selection, /Complete posted Family activity is unavailable/);
  assert.equal(view.buttons.get('Review 0 limits selected for carry').disabled, true);
});

test('the persistent carry count opens a selected-only confirmation, and changed evidence requires a fresh review', async () => {
  const { view, render, press, reviewedReads, switches, requests, reads, enterSelection, finish } = carryReviewFixture();
  assert.match(render({ today: '2024-01-29' }), /Carry-forward becomes available after the previous month closes/);
  assert.equal(view.buttons.has('Review carry on existing limits'), false);
  assert.match(render(), /Review carry on existing limits.*No new category limits/);
  assert.match(enterSelection(), /Groceries.*Limit \$100\.00 → \$140\.00.*Cat supplies.*Review 0 limits/);
  assert.equal(view.getDialog().title, 'Select carry');
  assert.match(render(), /Carry uses posted Family activity in USD\. Shared base limits stay the same\..*Groceries/);
  assert.ok(view.getDialog().footer);
  assert.equal(view.buttons.get('Review 0 limits selected for carry').disabled, true);
  press('Review 0 limits selected for carry');
  assert.deepEqual(requests, []);

  const selection = () => switches.get('Select carry for Groceries');
  selection().onValueChange(true);
  switches.get('Select carry for Cat supplies').onValueChange(true);
  assert.match(render(), /Review 2 limits/);
  switches.get('Select carry for Cat supplies').onValueChange(false);
  render();
  press('Review 1 limit selected for carry');
  const confirmation = render();
  assert.equal(view.getDialog().title, 'Confirm carry');
  assert.match(confirmation, /Groceries.*Limit \$100\.00 → \$140\.00.*Base \$100\.00.*\+\$40\.00/);
  assert.doesNotMatch(confirmation, /Cat supplies/);
  assert.deepEqual(requests, []);
  assert.deepEqual(reads, []);
  press('Edit selection');
  render();
  assert.ok(view.getDialog().focusTarget);
  assert.equal(selection().value, true);
  press('Review 1 limit selected for carry');
  render();
  const staleApply = view.buttons.get('Apply carry to 1 limit').onPress;

  reviewedReads.get('2024-02-01').data[0] = { ...reviewedReads.get('2024-02-01').data[0],
    updated_at: 'february-3', planned_cents: 12000 };
  assert.match(render(), /selection is out of date.*Review limits/);
  staleApply();
  assert.deepEqual(requests, []);
  press('Review limits');
  assert.match(render(), /Limit \$120\.00 → \$160\.00/);
  assert.equal(selection().value, false);
  selection().onValueChange(true);
  reviewedReads.get('carry').data = { ...reviewedReads.get('carry').data, sourceRevision: 'spending-2' };
  render();
  assert.equal(selection().value, false);
  selection().onValueChange(true);
  render();
  press('Review 1 limit selected for carry');
  render();
  press('Apply carry to 1 limit');
  press('Apply carry to 1 limit');
  await finish();
  assert.deepEqual(requests, [{ householdId: 'family', month: '2024-02-01', sourceRevision: 'spending-2', rows: [{
    categoryId: 'groceries', categoryUpdatedAt: 'category-1', sourceId: 'january', sourceUpdatedAt: 'january-1',
    destinationId: 'february', destinationUpdatedAt: 'february-3', plannedCents: 16000,
  }] }]);
});

test('a conflict after a dropped carry reply checks the stored limit before reporting a stale review', async () => {
  for (const result of ['matches', 'changed', 'missing', 'offline']) {
    const fixture = carryReviewFixture({
      applyCarry() { throw Object.assign(new Error('Revision changed'), { code: '40001' }); },
      checkPlans() {
        if (result === 'offline') throw new TypeError('offline');
        if (result === 'missing') return [];
        return [{ id: 'february', household_id: 'family', month: '2024-02-01', category_id: 'groceries',
          planned_cents: 14000, carry_forward_cents: result === 'matches' ? 4000 : 0 }];
      },
    });
    const { view, render, press, switches, requests, reads, outcomes, enterSelection, finish } = fixture;
    enterSelection();
    switches.get('Select carry for Groceries').onValueChange(true);
    render();
    press('Review 1 limit selected for carry');
    render();
    const submit = view.buttons.get('Apply carry to 1 limit').onPress;
    submit();
    await finish();
    submit();
    assert.equal(requests.length, 1);
    assert.deepEqual(reads, [{ householdId: 'family', month: '2024-02-01' }]);
    if (result === 'matches') {
      assert.deepEqual(outcomes, ['The current limit matches the reviewed carry.']);
      assert.equal(fixture.dismissed, 1);
    } else {
      assert.equal(fixture.dismissed, 0);
      assert.deepEqual(outcomes, []);
      if (result === 'offline') assert.match(render(), /save wasn’t confirmed.*Check limits/);
      else {
        assert.match(render(), /A budget input changed.*Review 0 limits/);
        assert.equal(switches.get('Select carry for Groceries').value, false);
      }
    }
  }
});

test('an unconfirmed carry checks the reviewed destination without sending another write', async () => {
  for (const matches of [true, false]) {
    let lookup = 0;
    const fixture = carryReviewFixture({
      applyCarry() { throw new TypeError('Network response was lost'); },
      checkPlans() {
        if (++lookup === 1) throw new TypeError('Still offline');
        // The right total alone is insufficient. A subsequent edit may have changed the base.
        return [
          { id: 'february', household_id: 'family', month: '2024-02-01', category_id: 'groceries',
            planned_cents: 14000, carry_forward_cents: 4000 },
          { id: 'february-supplies', household_id: 'family', month: '2024-02-01', category_id: 'supplies',
            planned_cents: 16000, carry_forward_cents: matches ? 8000 : 0 },
        ];
      },
    });
    const { view, render, press, switches, requests, reads, outcomes, enterSelection, finish } = fixture;
    enterSelection();
    switches.get('Select carry for Groceries').onValueChange(true);
    switches.get('Select carry for Cat supplies').onValueChange(true);
    render();
    press('Review 2 limits selected for carry');
    render();
    const oldApply = view.buttons.get('Apply carry to 2 limits').onPress;
    oldApply();
    await finish();
    assert.match(render(), /save wasn’t confirmed.*Check 2 limits.*Check limits/);
    assert.equal(view.getDialog().title, 'Check carry status');
    assert.ok(view.getDialog().footer);
    oldApply();
    assert.equal(requests.length, 1);
    assert.deepEqual(reads, []);
    press('Check limits');
    await finish();
    assert.match(render(), /Couldn’t load the current limits/);
    press('Check limits');
    await finish();
    assert.deepEqual(reads, Array.from({ length: 2 }, () => ({ householdId: 'family', month: '2024-02-01' })));
    assert.equal(requests.length, 1);
    if (matches) {
      assert.deepEqual(outcomes, ['2 current limits match the reviewed carry.']);
      assert.equal(fixture.dismissed, 1);
    } else {
      assert.deepEqual(outcomes, []);
      assert.match(render(), /current limits differ from the reviewed carry.*Review 0 limits/);
      assert.equal(switches.get('Select carry for Groceries').value, false);
      assert.equal(fixture.dismissed, 0);
    }
  }
});

test('short carry reviews reclaim space above the choices and keep actions outside the scroll viewport', () => {
  const dimensions = { width: 320, height: 530, fontScale: 1 };
  let modal;
  let closed = 0;
  const view = budgetView('BudgetDialog', {
    'react-native': { Platform: { OS: 'web' }, useWindowDimensions: () => dimensions,
      View: ({ children, className }) => createElement('div', { className }, children),
      Text: ({ children, accessibilityRole }) => accessibilityRole === 'header' ? createElement('h2', null, children) : children,
      ScrollView: ({ children, contentContainerClassName }) => createElement('section', { className: contentContainerClassName }, children) },
    '../../lib/formKeyboard': { formKeyboardDismissMode },
    '../PickerModal': { PickerModal: (props) => { modal = props; return props.children; } },
    './budgetDialogFocus': {},
  });
  const props = { title: 'Select carry', subtitle: 'January to February', close: () => { closed++; },
    children: 'Category switches', footer: 'Review 2 limits' };
  const standard = view.render(props);
  assert.match(standard, /January to February<h2>Select carry<\/h2>.*Close select carry.*<section class="gap-4 p-4 sm:p-6">Category switches<\/section>.*Review 2 limits/);

  for (const viewport of [{ width: 640, height: 260, fontScale: 1 }, { width: 320, height: 530, fontScale: 2 }]) {
    Object.assign(dimensions, viewport);
    const short = view.render(props);
    assert.match(short, /<section class="gap-2 px-4 py-2"><div class="flex-row flex-wrap items-baseline gap-x-3 gap-y-1"><h2>Select carry<\/h2>January to February<\/div>Category switches<\/section>.*Review 2 limits.*Close select carry/);
    assert.doesNotMatch(short, /sm:p-4|sm:p-6/);
    assert.equal(view.buttons.get('Close select carry').disabled, false);
    modal.onRequestClose();
    view.buttons.get('Close select carry').onPress();
  }
  view.render({ ...props, busy: true });
  assert.equal(view.buttons.get('Close select carry').disabled, true);
  modal.onRequestClose();
  assert.equal(closed, 4);
});

test('Budget pairs amounts with direction, evidence and dates without grouping actions or web content', () => {
  for (const OS of ['ios', 'android', 'web']) {
    const labels = [];
    const view = budgetView('BudgetSummary', {
      'react-native': {
        Platform: { OS }, useWindowDimensions: () => ({ width: 320, fontScale: 2 }), Text: pass, Pressable: pass,
        View: ({ children, accessible, accessibilityLabel }) => {
          if (accessible) {
            labels.push(accessibilityLabel);
            return createElement('span', { 'aria-label': accessibilityLabel });
          }
          return children;
        },
      },
    });
    const props = {
      summary: { basis: 'flexible', remainingCents: 68190 }, room: { remainingCents: 68190 },
      cap: budgetProgress(null, 276310), limits: budgetProgress(354500, 276310),
      unplannedCents: 8642, overCount: 0, transactions: [{ id: 'entry' }], postedThrough: 'Dec 30', canAdd: true,
    };
    function check(overrides, expected) {
      labels.length = 0;
      const markup = view.render({ ...props, ...overrides });
      assert.deepEqual(labels, OS === 'web' ? [] : expected);
      assert.match(markup, /View transactions.*Set cap.*Add limit.*Calculation/);
    }
    check({}, ['$681.90 left', 'Net posted, $2,763.10, through Dec 30', 'Monthly cap, Not set', 'Category limits, $3,545.00']);
    check({ summary: { basis: 'flexible', remainingCents: -1 }, cachedActivity: true },
      ['$0.01 short', 'Last loaded net posted, $2,763.10, through Dec 30', 'Monthly cap, Not set', 'Category limits, $3,545.00']);
    check({ summary: null, partialActivity: true, cap: budgetProgress(null, -15) },
      ['Partial net credit, $0.15, through Dec 30', 'Monthly cap, Not set', 'Category limits, $3,545.00']);
    check({ summary: { basis: 'category', remainingCents: 0 }, future: true },
      ['$0.00 left · At the limit', 'Posted activity, Upcoming', 'Monthly cap, Not set', 'Category limits, $3,545.00']);
  }
});

test('Budget explains the binding flexible plan and the larger cap room on a phone', () => {
  const view = budgetView('BudgetSummary');
  view.dimensions.width = 390;
  const month = '2026-12-01';
  const result = budget.monthlyBudget({
    month, capCents: 195_000, eligible: new Set(['groceries']),
    plans: [{ category_id: 'groceries', month, bucket_type: 'flexible', planned_cents: 4000 }], targets: [],
    activity: [{ id: 'groceries', amountCents: 10_000 }, { id: 'uncategorized', amountCents: 21_655 }],
  });
  const props = { summary: result.headline, room: result.room, cap: result.cap, limits: result.total,
    activityBreakdown: { uncategorizedCents: 21_655, withoutLimitsCents: 0 },
    unplannedCents: result.unplannedCents, overCount: 1, transactions: [] };
  const brief = view.render(props).replaceAll('<!-- -->', '');
  assert.match(brief, /Flexible spending room\$276\.55short.*\$40\.00 flexible plan sets this limit/);
  assert.match(brief, /posted activity in all flexible categories, plus \$216\.55 in net uncategorized spending/);
  assert.match(brief, /\$1,633\.45 left under the monthly cap/);
  assert.equal(result.rows.get('groceries').progress.remainingCents, -6000);

  view.buttons.get('Budget calculation').onPress();
  const details = view.render(props);
  assert.match(details, /Flexible net posted.*\$316\.55.*1 category over its limit/);
  assert.equal(details.match(/\$216\.55/g)?.length, 1);
  assert.equal(details.match(/\$1,633\.45/g)?.length, 1);
  for (const unavailable of [{ partialActivity: true }, { cachedActivity: true }, { future: true },
    { incomplete: true }, { loadingRoom: true }, { capLoading: true }, { capError: true }, { activityBreakdown: undefined }]) {
    assert.doesNotMatch(view.render({ ...props, ...unavailable }), /sets this limit|net uncategorized spending|left under the monthly cap/);
  }
});

test('Budget separates credits from the unpaid amounts and withholds stale calculations', () => {
  const view = budgetView('BudgetSummary');
  const month = '2026-12-01';
  const result = budget.monthlyBudget({
    month, capCents: 50_000, eligible: new Set(['internet', 'insurance']),
    plans: [{ category_id: 'internet', month, bucket_type: 'fixed', planned_cents: 10_000 }],
    targets: [{ category_id: 'insurance', start_month: month, due_month: month, target_cents: 5_000, opening_cents: 0 }],
    activity: [{ id: 'internet', amountCents: -2_000 }, { id: 'insurance', amountCents: -500 }],
  });
  const props = { summary: result.headline, room: result.room, cap: result.cap, limits: result.total,
    unplannedCents: result.unplannedCents, overCount: 0, canAdd: true, transactions: [] };
  const brief = view.render(props);
  assert.match(brief, /\$350\.00/);
  assert.doesNotMatch(brief, /category credits/);
  view.buttons.get('Budget calculation').onPress();
  const details = view.render(props);
  assert.match(details, /Cap room before reserves.*\$525\.00 left/);
  assert.match(details, /Fixed reserves.*\$100\.00.*Fixed category credits.*\$20\.00/);
  assert.match(details, /Irregular reserves.*\$50\.00.*Irregular category credits.*\$5\.00/);
  assert.match(details, /Cap room after reserves.*\$350\.00 left.*stay available in their original categories/);
  for (const state of [{ partialActivity: true }, { cachedActivity: true }, { capLoading: true }, { capError: true }]) {
    assert.doesNotMatch(view.render({ ...props, ...state }), /category credits|Fixed reserves|Irregular reserves|Cap room after reserves/);
  }
});

test('Budget exposes posted transactions and edit controls separately from its cap calculation', () => {
  const view = budgetView('BudgetSummary', { '../SpendingTransactions': {
    SpendingTransactions: ({ transactions, currency, showContext }) => `${transactions[0].id} ${currency} ${showContext ? 'with context' : ''}`,
  } });
  const actions = [];
  const props = {
    summary: { basis: 'cap', remainingCents: 3176 }, room: {
      capRemainingCents: 3176, fixedReserveCents: 1000, irregularReserveCents: 0, planRemainingCents: null,
    },
    cap: budgetProgress(6200, 2024), limits: budgetProgress(4025, 2024),
    unplannedCents: 0, overCount: 0, canAdd: true, transactions: [{ id: 'receipt-transaction' }], postedThrough: 'Dec 21',
    onCap: () => actions.push('cap'), onAdd: () => actions.push('category'),
  };
  const brief = view.render(props);
  for (const label of [/\$31\.76/, /Net posted/, /Monthly cap/, /Category limits/, /Through Dec 21/]) assert.match(brief, label);
  assert.doesNotMatch(brief, /Cap room before reserves|receipt-transaction/);
  view.buttons.get('Edit monthly cap').onPress();
  view.buttons.get('Add a category limit').onPress();
  assert.deepEqual(actions, ['cap', 'category']);

  view.buttons.get('View transactions (1)').onPress();
  const evidence = view.render(props);
  assert.match(evidence, /receipt-transaction USD with context/);
  assert.equal(view.buttons.get('Hide transactions').accessibilityState.expanded, true);
  view.buttons.get('Budget calculation').onPress();
  const details = view.render(props);
  assert.match(details, /Cap room before reserves.*\$41\.76 left/);
  assert.match(details, /Cap room after reserves.*\$31\.76 left/);
  assert.doesNotMatch(details, /receipt-transaction/);
  assert.equal(view.buttons.get('Budget calculation').accessibilityState.expanded, true);

  const noCap = view.render({ ...props, cap: budgetProgress(null, 2024), summary: null, room: null });
  assert.match(noCap, /Not set/);
  assert.ok(view.buttons.has('Set monthly cap'));
});

test('Budget labels net credits and incomplete or future activity with no unsupported remaining amounts', () => {
  const view = budgetView('BudgetSummary');
  const props = { summary: null, room: null, cap: budgetProgress(0, -799), limits: budgetProgress(null, -799),
    unplannedCents: -799, overCount: 0, incomplete: true, partialActivity: true, transactions: [] };
  const partial = view.render(props);
  assert.match(partial, /Room unavailable.*Partial net credit.*\$7\.99.*Monthly cap.*\$0\.00/);
  view.buttons.get('Budget calculation').onPress();
  const partialDetails = view.render(props);
  assert.match(partialDetails, /Partial net credit outside category limits/);
  assert.doesNotMatch(partialDetails, /Cap room before reserves|short|\$7\.99 left/);
  const cached = view.render({ ...props, partialActivity: false, cachedActivity: true });
  assert.match(cached, /Reconnect.*Last loaded net credit/);
  assert.doesNotMatch(cached, /Cap room before reserves|\$7\.99 left/);
  const future = view.render({ ...props, future: true, partialActivity: false, incomplete: false,
    cap: budgetProgress(null, 0), unplannedCents: 0 });
  assert.match(future, /Posted activity.*Upcoming/);
  assert.doesNotMatch(future, /Net credit|Net posted/);
});

test('Budget plan controls keep their visible actions on compact screens and adapt to the measured column and text size', () => {
  let fontScale = 1;
  let measured;
  let group;
  const selected = [];
  const buttons = new Map();
  const view = budgetView('BudgetPlanToolbar', {
    '../../lib/choiceKeyboard': { movePickerFocus },
    '../../lib/segmentStyles': segmentStyles,
    'react-native': {
      Platform: { OS: 'web' }, useWindowDimensions: () => ({ width: 320, fontScale }),
      View: ({ onLayout, children, ...rest }) => {
        if (onLayout) measured = onLayout;
        if (rest.role === 'group') group = rest;
        return children;
      },
      Text: pass,
      Pressable: ({ children, ...props }) => {
        buttons.set(props.accessibilityLabel, { ...props, labelStyle: children?.props?.className });
        return children;
      },
    },
  });
  const props = {
    panel: 'categories', onPanel: (value) => selected.push(value), filter: 'All', changing: false,
    onOptions: () => selected.push('options'), onFilter: () => selected.push('filter'),
    tools: { sectionId: 'budget-tools', onPress: () => selected.push('tools') },
  };
  assert.match(view.render(props), /CategoriesTargetsTag plansAll categoriesBudget toolsOptions/);
  assert.equal(group.onKeyDown, movePickerFocus);
  assert.equal(buttons.get('Categories')['aria-pressed'], true);
  assert.equal(buttons.get('Tag plans')['aria-pressed'], false);
  const checkSelection = active => {
    for (const [name, button] of buttons) {
      assert.match(button.className, /android:min-h-\[48px\]/, name);
      if (!['Categories', 'Irregular targets', 'Tag plans'].includes(name)) continue;
      assert.ok(button.className.includes(segmentStyles.segmentSurface(name === active)), name);
      assert.ok(button.labelStyle.includes(segmentStyles.segmentLabel(name === active)), name);
    }
  };
  checkSelection('Categories');
  buttons.get('Filter categories, All categories').onPress();
  assert.equal(buttons.get('Budget tools')['aria-controls'], 'budget-tools');
  buttons.get('Budget tools').onPress();
  buttons.get('More plan options').onPress();
  buttons.get('Irregular targets').onPress();
  assert.deepEqual(selected, ['filter', 'tools', 'options', 'targets']);
  measured({ nativeEvent: { layout: { width: 680 } } });
  assert.match(view.render({ ...props, filter: 'Flexible', tools: undefined }), /CategoriesIrregular targetsTag plansFlexibleOptions/);
  assert.match(group.className, /flex-row/);
  fontScale = 2;
  measured({ nativeEvent: { layout: { width: 390 } } });
  assert.doesNotMatch(view.render({ ...props, panel: 'tags', changing: true }), /All categories/);
  assert.doesNotMatch(group.className, /flex-row/);
  assert.equal(buttons.get('More plan options').disabled, true);
  assert.equal(buttons.get('Tag plans')['aria-pressed'], true);
  checkSelection('Tag plans');
});

function categoryPlanView({ compact = false, params = {}, webFocus = false,
  deleteBudgetPlan = () => assert.fail('unexpected budget limit removal') } = {}) {
  const grocery = { id: 'groceries', name: 'Groceries' };
  const excluded = { id: 'excluded', name: 'Excluded', exclude_from_budget: true };
  const group = { id: 'group', household_id: 'home', type: 'expense', name: 'Everyday' };
  const queries = {
    profile: { data: { id: 'reader', household_id: 'home', timezone: 'UTC' } },
    categories: { data: [{ ...group, categories: [grocery, excluded] }] },
    cap: { data: null }, targets: { data: [] }, plans: { data: [] },
    spending: { data: { rows: [], truncated: false } },
  };
  let online = true;
  let calendarReady = true;
  let currentSession = true;
  let verifiedDate = '2026-12-21';
  const query = (name) => () => ({ queryKey: [name] });
  const navigation = { setParams(next) { Object.assign(params, next); } };
  const editors = ['BudgetCategoryPicker', 'BudgetIrregularEditor', 'BudgetIrregularTargets', 'BudgetTargetTimeline',
    'BudgetRepeatEditor', 'BudgetCapEditor', 'BudgetCopyPreview', 'BudgetHistoryReset',
    'BudgetWeeklyTarget', 'BudgetTagPlans', 'BudgetSavingsPreview'];
  let toolbar;
  let tools;
  let summary;
  let capEditor;
  let categoryPicker;
  const scrolls = [];
  const focus = [];
  const webControls = new Map();
  const renderedControls = new Set();
  const document = { body: {}, visibilityState: 'visible', querySelectorAll: () => [] };
  document.activeElement = document.body;
  class WebControl {
    ownerDocument = document;
    isConnected = true;
    closest() { return null; }
    getClientRects() { return [{}]; }
    focus() { document.activeElement = this; }
    scrollIntoView() {}
  }
  document.defaultView = { HTMLElement: WebControl, getComputedStyle: () => ({ visibility: 'visible' }) };
  function mountWebControl(label, ref) {
    const existing = webControls.get(label);
    const control = existing?.isConnected ? existing : new WebControl();
    webControls.set(label, control);
    renderedControls.add(control);
    if (ref) ref.current = control;
  }
  const browser = webFocus ? { document, commit() {
    for (const control of webControls.values()) {
      if (!renderedControls.has(control)) {
        control.isConnected = false;
        if (document.activeElement === control) document.activeElement = document.body;
      }
    }
    renderedControls.clear();
  } } : undefined;
  const view = budgetView('budget', {
    ...Object.fromEntries(editors.map((name) => [`../../components/budget/${name}`, {}])),
    '@mintea/core': {
      ...budget, BUDGET_CURRENCY: 'USD', formatMoney, formatShortDate,
      profileQuery: query('profile'), categoryTreeQuery: query('categories'), budgetMonthCapQuery: query('cap'),
      budgetIrregularTargetsQuery: query('targets'), budgetPlansQuery: query('plans'), queryKeys: { budgetSpending: () => ['spending'] },
      tryToIsoDateInTimeZone: () => verifiedDate, deleteBudgetPlan, saveBudgetPlan: () => assert.fail('unexpected category limit save'),
    },
    '@tanstack/react-query': {
      onlineManager: { isOnline: () => online },
      useQuery: ({ queryKey: [name] }) => ({ isSuccess: true, ...queries[name] }),
      useQueryClient: () => ({
        getQueryState([name]) {
          const read = queries[name];
          return read && { ...read, status: read.isError ? 'error' : 'success',
            fetchStatus: read.isPaused ? 'paused' : read.isFetching ? 'fetching' : 'idle' };
        },
      }), useMutation: ({ mutationFn }) => ({ mutate: mutationFn }),
    },
    'react-native': {
      AccessibilityInfo: { sendAccessibilityEvent: (node, action) => focus.push([node, action]) },
      Text: ({ ref, children }) => {
        if (webFocus && children === 'Budget') mountWebControl(children, ref);
        else if (ref) ref.current = children;
        return children;
      },
      View: ({ onLayout, children }) => {
        onLayout?.({ nativeEvent: { layout: { y: 360 } } });
        return children;
      },
      ScrollView: ({ ref, children }) => {
        if (ref) ref.current = { scrollTo: (offset) => scrolls.push(offset) };
        return children;
      },
      Platform: { OS: compact ? 'ios' : 'web' },
      Pressable: ({ accessibilityLabel, children, onPress, accessibilityState }) => {
        const text = Array.isArray(children) ? children[0] : children;
        view.buttons.set(accessibilityLabel ?? text?.props?.children, { onPress, accessibilityState });
        return children;
      },
    },
    'react-native-safe-area-context': { SafeAreaView: pass },
    'expo-router': {
      useIsFocused: () => true, usePathname: () => '/budget', useLocalSearchParams: () => params,
      useRouter: () => ({}), useNavigation: () => navigation,
    },
    '../../lib/auth': { useAuth: () => ({ session: { user: { id: 'reader' } }, mfaStatus: 'ready', isCurrentSession: () => currentSession }) },
    '../../lib/authFlow': { budgetMonthFromLink: () => undefined },
    '../../lib/breakpoints': { useBreakpoint: () => ({ isCompact: compact, isLarge: !compact }) },
    '../../lib/budgetPurchaseHandoff': {},
    '../../lib/choiceKeyboard': {},
    '../../lib/requestDeadline': { withRequestDeadline },
    '../../lib/householdCalendar': {
      HouseholdCalendar: ({ profile, children }) => children({ profile, ready: calendarReady }),
      useHouseholdCalendarReady: () => calendarReady,
      useRequireHouseholdCalendar: () => () => { if (!calendarReady) throw new Error('Calendar changed'); },
    },
    '../../lib/useInlineFocus': { useInlineFocus: () => ({ target: empty, request: empty, cancel: empty }) },
    '../../lib/useReportingDate': { reportingProfileRefresh: () => ({}), useReportingDate: () => '2026-12-21' },
    '../../components/RequireAuth': { RequireAuth: pass },
    '../../components/Switch': {},
    '../../components/DialogFocusReturn': { DialogFocusReturn: empty },
    '../../components/budget/BudgetDialog': { BudgetDialog: pass },
    '../../components/budget/BudgetMonthNavigation': { BudgetMonthNavigation: empty, budgetMonthLabel: (month) => month },
    '../../components/budget/BudgetPlanToolbar': { BudgetPlanToolbar: (props) => { toolbar = props; return 'Category plan controls'; } },
    '../../components/budget/BudgetCapEditor': { BudgetCapEditor: (props) => { capEditor = props; return 'Monthly cap editor'; } },
    '../../components/budget/BudgetCategoryPicker': { BudgetCategoryPicker: (props) => { categoryPicker = props; return props.title; } },
    '../../components/budget/BudgetSummary': { BudgetSummary: (props) => {
      summary = props;
      return `Net posted ${formatMoney(props.cap.spentCents)}`;
    } },
    '../../components/budget/BudgetSpendingRow': { BudgetSpendingRow: ({ label, entry, planningHint }) =>
      `${label} ${entry?.transactions.length ?? 0} transactions ${planningHint ?? ''}` },
    '../../components/budget/BudgetTools': { BudgetTools: (props) => {
      tools = props;
      if (props.section) {
        props.section.heading.current = 'Budget tools';
        props.section.onLayout({ nativeEvent: { layout: { y: 820 } } });
      }
      return 'Budget tools section';
    } },
    '../../components/budget/BudgetTargetTimeline': { BudgetTargetTimeline: empty },
    '../../components/budget/BudgetWeeklyPace': { BudgetWeeklyPace: empty },
    '../../components/budget/budgetStarter': { showBudgetStarter },
    '../../components/budget/useBudgetDialogHandoff': { useBudgetDialogHandoff: () => ({ handoff: (_from, open) => open() }) },
    '../../components/budget/useBudgetReminderHandoff': { useBudgetReminderHandoff() {} },
    '../../components/AppNavigation': { ProfileShortcut: empty },
    '../../components/ui': {
      Button: ({ label, accessibilityLabel, onPress, disabled, ref }) => {
        if (webFocus && label === 'Retry spending') mountWebControl(label, ref);
        view.buttons.set(accessibilityLabel ?? label, { onPress, disabled, ref }); return label;
      }, Card: pass,
      ErrorNotice: ({ message }) => message,
      EmptyState: ({ title, message, action }) => createElement(Fragment, null, title, message, action),
      Money: ({ cents }) => formatMoney(cents), PageHeader: empty, SegmentedControl: empty, Skeleton: empty,
      Field: (props) => { view.fields.set(props.label, props); return props.label; },
    },
  }, 'default', '../apps/mintea/app/(tabs)/', browser);
  return { ...view, group, excluded, queries, scrolls, focus, document, webControls, toolbar: () => toolbar, tools: () => tools,
    summary: () => summary, capEditor: () => capEditor, categoryPicker: () => categoryPicker,
    setOffline: () => { online = false; },
    setCalendarReady: (value) => { calendarReady = value; },
    setCurrentSession: (value) => { currentSession = value; },
    setVerifiedDate: (value) => { verifiedDate = value; } };
}

test('first Budget limits remain available when only posted spending fails', () => {
  for (const [compact, fromOverview] of [[false, undefined], [true, 'starter']]) {
    const params = { fromOverview };
    const view = categoryPlanView({ compact, params });
    const { spending } = view.queries;
    let spendingRetries = 0;
    for (const query of Object.values(view.queries)) Object.assign(query, { dataUpdatedAt: 1, isFetchedAfterMount: true });
    Object.assign(spending, { isSuccess: false, isError: true, error: new Error('Activity failed'),
      data: { rows: [categoryActivity('groceries', 'Groceries', [3200])], truncated: false },
      refetch: () => { spendingRetries++; } });
    const unavailable = view.render();
    assert.match(unavailable, /Posted spending couldn’t load\. You can still set a limit for this month\..*Set monthly cap.*Add a category limit.*Retry spending/);
    assert.doesNotMatch(unavailable, /Net posted|\$32\.00|Calculation/);

    if (!fromOverview) view.buttons.get('Set monthly cap').onPress();
    else assert.equal(params.fromOverview, undefined);
    assert.match(view.render(), /Monthly cap editor/);
    const { month, householdId, cap, close } = view.capEditor();
    assert.deepEqual({ month, householdId, cap }, { month: '2026-12-01', householdId: 'home', cap: null });
    close();
    assert.doesNotMatch(view.render(), /Monthly cap editor/);

    view.buttons.get('Add a category limit').onPress();
    assert.match(view.render(), /Choose a category for your limit/);
    const picker = view.categoryPicker();
    assert.deepEqual(picker.groups.flatMap(({ choices }) => choices.map(({ category }) => category.name)), ['Groceries']);
    picker.select(picker.groups[0].choices[0].category);
    view.render();
    assert.equal(view.getDialog().title, 'Groceries limit');
    view.fields.get('Monthly limit (USD)').onChangeText('75');
    view.render();
    view.getDialog().close();
    assert.match(view.render(), /unsaved budget changes/);
    view.buttons.get('Discard changes').onPress();
    assert.doesNotMatch(view.render(), /Monthly limit \(USD\)/);

    view.buttons.get('Retry spending').onPress();
    assert.equal(spendingRetries, 1);
    Object.assign(spending, { isError: false, isSuccess: true, error: null });
    assert.match(view.render(), /Net posted \$32\.00/);
    assert.equal(view.summary().starter, true);
    assert.equal(view.buttons.has('Retry spending'), false);
  }
});

test('retrying posted spending restores keyboard focus after failure and success', async () => {
  const view = categoryPlanView({ webFocus: true });
  const { spending } = view.queries;
  for (const query of Object.values(view.queries)) Object.assign(query, { dataUpdatedAt: 1, isFetchedAfterMount: true });
  function fail() {
    Object.assign(spending, { isPending: false, isFetching: false, isError: true, isSuccess: false, error: new Error('Activity failed') });
  }
  fail();
  let complete;
  spending.refetch = () => {
    Object.assign(spending, { isFetching: true, isPending: true, isError: false, error: null });
    return new Promise((resolve) => { complete = () => resolve(spending); });
  };

  view.render();
  view.webControls.get('Retry spending').focus();
  view.buttons.get('Retry spending').onPress();
  assert.doesNotMatch(view.render(), /Net posted|Calculation/);
  fail();
  complete();
  await Promise.resolve();
  assert.match(view.render(), /Retry spending/);
  assert.equal(view.document.activeElement, view.webControls.get('Retry spending'));

  view.buttons.get('Retry spending').onPress();
  view.render();
  Object.assign(spending, { isFetching: false, isPending: false, isSuccess: true,
    data: { rows: [categoryActivity('groceries', 'Groceries', [3200])], truncated: false } });
  complete();
  await Promise.resolve();
  assert.match(view.render(), /Net posted \$32\.00/);
  assert.equal(view.document.activeElement, view.webControls.get('Budget'));

  fail();
  view.render();
  view.webControls.get('Retry spending').focus();
  view.buttons.get('Retry spending').onPress();
  view.render();
  view.webControls.get('Budget').focus();
  fail();
  complete();
  await Promise.resolve();
  view.render();
  assert.equal(view.document.activeElement, view.webControls.get('Budget'));

  view.webControls.get('Retry spending').focus();
  view.buttons.get('Retry spending').onPress();
  view.render();
  view.setCalendarReady(false);
  view.render();
  view.setCalendarReady(true);
  fail();
  complete();
  await Promise.resolve();
  assert.match(view.render(), /Retry spending/);
  assert.equal(view.document.activeElement, view.document.body);

  view.webControls.get('Retry spending').focus();
  view.buttons.get('Retry spending').onPress();
  view.render();
  fail();
  spending.error = Object.assign(new Error('Permission denied'), { code: '42501' });
  complete();
  await Promise.resolve();
  assert.doesNotMatch(view.render(), /Retry spending|Net posted|Calculation/);
  assert.equal(view.document.activeElement, view.document.body);
});

test('saving the first cap keeps it editable and allows category limits while spending still fails', () => {
  const view = categoryPlanView({ compact: true });
  for (const query of Object.values(view.queries)) Object.assign(query, { dataUpdatedAt: 1, isFetchedAfterMount: true });
  let retries = 0;
  Object.assign(view.queries.spending, { isSuccess: false, isError: true, error: new Error('TypeError: Failed to fetch'),
    data: { rows: [categoryActivity('groceries', 'Groceries', [3200])], truncated: true },
    refetch: () => { retries++; } });
  assert.match(view.render(), /Start with one limit/);
  view.buttons.get('Set monthly cap').onPress();
  view.render();
  const savedCap = { household_id: 'home', month: '2026-12-01', cap_cents: 175_000, updated_at: 'new cap' };
  view.queries.cap.data = savedCap;
  view.queries.cap.dataUpdatedAt++;
  view.capEditor().applied('Overall cap saved.');
  view.capEditor().close();
  const saved = view.render();
  assert.match(saved, /Overall cap saved\./);
  assert.match(saved, /Spending totals and remaining amounts are unavailable.*Monthly cap.*\$1,750\.00.*Edit monthly cap.*Retry spending/);
  assert.doesNotMatch(saved, /Start with one limit|TypeError|Failed to fetch|Net posted|\$32\.00|Posted activity is partial/);
  assert.equal(view.buttons.has('Set monthly cap'), false);
  assert.ok(view.buttons.has('Add a category limit'));
  const addLimit = view.buttons.get('Add a category limit').onPress;
  view.queries.plans.isFetching = true;
  addLimit();
  assert.doesNotMatch(view.render(), /Choose a category for your limit/);
  view.queries.plans.isFetching = false;
  view.render();
  view.buttons.get('Add a category limit').onPress();
  assert.match(view.render(), /Choose a category for your limit/);
  const picker = view.categoryPicker();
  picker.select(picker.groups[0].choices[0].category);
  view.render();
  assert.equal(view.getDialog().title, 'Groceries limit');
  view.getDialog().close();
  view.render();
  view.buttons.get('Retry spending').onPress();
  assert.equal(retries, 1);
  view.buttons.get('Edit monthly cap').onPress();
  assert.match(view.render(), /Monthly cap editor/);
  assert.deepEqual(view.capEditor().cap, savedCap);
  view.capEditor().close();
  Object.assign(view.queries.spending, { isSuccess: true, isError: false, error: null,
    data: { ...view.queries.spending.data, truncated: false } });
  assert.match(view.render(), /Net posted \$32\.00/);
  assert.equal(view.summary().cap.plannedCents, savedCap.cap_cents);
  assert.equal(view.buttons.has('Retry spending'), false);
});

test('the spending-only recovery edits verified category limits without reopening the first-limit flow', () => {
  const params = { fromOverview: 'starter' };
  const view = categoryPlanView({ compact: true, params });
  const { plans, spending, targets } = view.queries;
  for (const query of Object.values(view.queries)) Object.assign(query, { dataUpdatedAt: 1, isFetchedAfterMount: true });
  const limit = { id: 'saved', household_id: 'home', category_id: 'groceries', month: '2026-12-01',
    planned_cents: 7500, bucket_type: 'fixed', updated_at: 'current limit' };
  plans.data = [limit, { ...limit, id: 'inactive', category_id: 'excluded', planned_cents: 4900 },
    { ...limit, id: 'other-month', month: '2026-11-01', planned_cents: 6200 },
    { ...limit, id: 'other-household', household_id: 'another-home', planned_cents: 8500 }];
  targets.data = [{ category_id: 'groceries', start_month: '2026-12-01', due_month: '2027-02-01', target_cents: 9900, opening_cents: 0 }];
  Object.assign(spending, { isSuccess: false, isError: true, error: new Error('TypeError: Failed to fetch') });
  const recovery = view.render();
  assert.equal(params.fromOverview, undefined);
  assert.match(recovery, /This month’s limits.*Groceries · \$75\.00.*Edit limit.*Retry spending/);
  assert.doesNotMatch(recovery, /Start with one limit|Monthly cap editor|Excluded|\$49\.00|\$62\.00|\$85\.00|\$99\.00|New target/);
  assert.equal(view.buttons.has('Add a category limit'), false);
  assert.ok(view.buttons.has('Set monthly cap'));
  view.buttons.get('Set monthly cap').onPress();
  assert.match(view.render(), /Monthly cap editor/);
  assert.equal(view.capEditor().cap, null);
  view.capEditor().close();
  view.render();
  const edit = view.buttons.get('Edit Groceries limit').onPress;
  plans.isFetching = true;
  edit();
  assert.doesNotMatch(view.render(), /Monthly limit \(USD\)|TypeError|Edit limit/);
  plans.isFetching = false;
  plans.isInvalidated = true;
  assert.doesNotMatch(view.render(), /Groceries · \$75\.00|Edit limit/);
  plans.isInvalidated = false;
  view.render();
  const staleEdit = view.buttons.get('Edit Groceries limit').onPress;
  plans.data = [{ ...limit, planned_cents: 9200, updated_at: 'new limit' }];
  staleEdit();
  assert.doesNotMatch(view.render(), /Monthly limit \(USD\)/);
  assert.match(view.render(), /Groceries · \$92\.00/);
  view.buttons.get('Edit Groceries limit').onPress();
  view.render();
  assert.equal(view.getDialog().title, 'Groceries limit');
  assert.equal(view.fields.get('Monthly limit (USD)').value, '92.00');
  view.getDialog().close();
  view.render();

  const latestEdit = view.buttons.get('Edit Groceries limit').onPress;
  view.setCurrentSession(false);
  latestEdit();
  assert.doesNotMatch(view.render(), /Monthly limit \(USD\)|Edit limit/);
  view.setCurrentSession(true);
  view.setOffline();
  latestEdit();
  assert.doesNotMatch(view.render(), /Monthly limit \(USD\)|Edit limit/);
});

test('the first-limit Budget fallback requires a verified empty plan and a current calendar and reader', () => {
  const view = categoryPlanView();
  for (const query of Object.values(view.queries)) Object.assign(query, { dataUpdatedAt: 1, isFetchedAfterMount: true });
  Object.assign(view.queries.spending, { isSuccess: false, isError: true, error: new Error('Activity failed') });
  const fallback = /Posted spending couldn’t load\. You can still set a limit/;
  assert.match(view.render(), fallback);
  for (const [name, patch] of [
    ['profile', { isPlaceholderData: true }],
    ['profile', { data: { id: 'another-reader', household_id: 'home', timezone: 'UTC' } }],
    ['categories', { isSuccess: false }],
    ['plans', { isFetching: true }],
    ['plans', { data: [{ category_id: 'groceries', month: '2026-12-01', planned_cents: 5000, bucket_type: 'flexible' }] }],
    ['cap', { data: { cap_cents: 50_000 } }],
    ['targets', { isPaused: true }],
    ['targets', { data: [{ category_id: 'groceries', start_month: '2026-12-01', due_month: '2027-02-01', target_cents: 5000, opening_cents: 0 }] }],
    ['spending', { isFetching: true }],
    ['spending', { error: Object.assign(new Error('Permission denied'), { code: '42501' }) }],
  ]) {
    const original = view.queries[name];
    view.queries[name] = { ...original, ...patch };
    assert.doesNotMatch(view.render(), fallback);
    view.queries[name] = original;
  }

  view.queries.categories.data = [{ ...view.group, categories: [view.excluded] }];
  assert.match(view.render(), fallback);
  assert.equal(view.buttons.has('Set monthly cap'), true);
  assert.equal(view.buttons.has('Add a category limit'), false);
  const open = view.buttons.get('Set monthly cap').onPress;
  view.setCurrentSession(false);
  open();
  assert.doesNotMatch(view.render(), /Monthly cap editor|Posted spending couldn’t load/);
  view.setCurrentSession(true);
  view.setVerifiedDate('2027-01-01');
  open();
  assert.doesNotMatch(view.render(), /Monthly cap editor/);
  view.setVerifiedDate('2026-12-21');
  view.setCalendarReady(false);
  open();
  assert.doesNotMatch(view.render(), /Monthly cap editor|Posted spending couldn’t load/);
});

test('the Budget tools follow categories on phones and both section shortcuts scroll and focus their headings', () => {
  const phone = categoryPlanView({ compact: true });
  assert.match(phone.render(), /Category plan controls.*Budget tools section/);
  assert.equal(phone.toolbar().tools.sectionId, phone.tools().section.id);
  phone.toolbar().tools.onPress();
  assert.deepEqual(phone.scrolls, [{ y: 808, animated: false }]);
  assert.deepEqual(phone.focus, [['Budget tools', 'focus']]);
  phone.tools().onTargets();
  assert.match(phone.render(), /Upcoming targets.*Budget tools section/);
  phone.paint();
  assert.deepEqual(phone.scrolls.at(-1), { y: 348, animated: false });
  assert.deepEqual(phone.focus.at(-1), ['Upcoming targets', 'focus']);

  const desktop = categoryPlanView();
  assert.match(desktop.render(), /Budget tools section.*Category plan controls/);
  assert.equal(desktop.toolbar().tools, undefined);
});

function categoryActivity(id, label, amounts) {
  return {
    id, label, amountCents: amounts.reduce((sum, amount) => sum + amount, 0),
    transactions: amounts.map((cents, index) => ({ id: `${id}-${index}`, date: '2026-12-20', amount_cents: -cents })),
  };
}

test('the Budget summary scopes uncapped flexible activity and compares cap room after reserves', () => {
  const screen = categoryPlanView({ compact: true });
  const summary = budgetView('BudgetSummary');
  summary.dimensions.width = 390;
  const month = '2026-12-01';
  const { categories, cap, plans, targets, spending } = screen.queries;
  for (const query of Object.values(screen.queries)) Object.assign(query, { dataUpdatedAt: 1, isFetchedAfterMount: true });
  categories.data[0].categories.push({ id: 'dining', name: 'Dining' }, { id: 'insurance', name: 'Insurance' });
  cap.data = { cap_cents: 50_000 };
  plans.data = [{ category_id: 'groceries', month, bucket_type: 'flexible', planned_cents: 4000 }];
  targets.data = [{ category_id: 'insurance', start_month: month, due_month: month, target_cents: 10_000, opening_cents: 0 }];
  spending.data = { truncated: false, rows: [
    categoryActivity('groceries', 'Groceries', [10_000]),
    categoryActivity('dining', 'Dining', [500, -2250]),
    categoryActivity('insurance', 'Insurance', [3000]),
    categoryActivity('uncategorized', 'Uncategorized', [100, -900]),
    categoryActivity('excluded', 'Excluded', [40_000]),
  ] };
  screen.render();
  assert.deepEqual(screen.summary().activityBreakdown, { uncategorizedCents: -800, withoutLimitsCents: -1750 });
  const brief = summary.render(screen.summary()).replaceAll('<!-- -->', '');
  assert.match(brief, /\$34\.50short.*\$8\.00 in net uncategorized credits.*\$325\.50 left under the monthly cap after reserves/);
  assert.doesNotMatch(brief, /\$395\.50 left/);

  summary.buttons.get('Budget calculation').onPress();
  const details = summary.render(screen.summary());
  assert.match(details, /Cap room before reserves.*\$395\.50 left.*Irregular reserves.*\$70\.00/);
  assert.match(details, /Net credit in flexible categories without limits.*\$17\.50.*Net posted outside category limits.*\$4\.50/);
  assert.equal(details.match(/\$325\.50/g)?.length, 1);

  cap.data = { cap_cents: 12_000 };
  screen.render();
  const capBinding = summary.render(screen.summary()).replaceAll('<!-- -->', '');
  assert.match(capBinding, /\$54\.50short.*\$120\.00 monthly cap sets this limit after posted Budget activity and reserves/);
  assert.doesNotMatch(capBinding, /net uncategorized credits/);

  for (const state of [{ isPaused: true }, { isPlaceholderData: true }, { isFetching: true }, { isFetchedAfterMount: false, isStale: true }]) {
    Object.assign(spending, { isPaused: false, isPlaceholderData: false, isFetching: false, isFetchedAfterMount: true }, state);
    screen.render();
    assert.equal(screen.summary().activityBreakdown, undefined);
    assert.doesNotMatch(summary.render(screen.summary()), /sets this limit|net uncategorized credits/);
  }
});

test('an inactive category limit shows its saved month and amount before deleting its exact revision', () => {
  const deleted = [];
  const view = categoryPlanView({ deleteBudgetPlan: (_client, ...target) => deleted.push(target) });
  const original = { id: 'inactive-limit', category_id: 'excluded', month: '2026-12-01', planned_cents: 4573, updated_at: 'reviewed' };
  view.queries.plans.data = [original];
  view.render();
  view.buttons.get('Outside category limits').onPress();
  assert.match(view.render(), /Inactive limit · \$45\.73/);
  view.buttons.get('Remove inactive limit for Excluded').onPress();
  assert.match(view.render(), /saved \$45\.73/);
  assert.equal(view.getDialog().title, 'Remove Excluded limit?');
  assert.equal(view.getDialog().subtitle, original.month);
  assert.deepEqual(deleted, []);
  view.buttons.get('Cancel').onPress();
  assert.doesNotMatch(view.render(), /saved \$45\.73/);
  assert.deepEqual(deleted, []);

  view.buttons.get('Remove inactive limit for Excluded').onPress();
  view.render();
  view.queries.plans.data = [{ ...original, planned_cents: 5000, updated_at: 'newer' }];
  assert.match(view.render(), /saved \$45\.73/);
  view.buttons.get('Remove limit').onPress();
  assert.deepEqual(deleted, [[original.id, original.updated_at]]);
});

test('Categories points six uncategorized transactions at the same $77.06 used in Net posted', () => {
  const view = categoryPlanView();
  const uncategorized = categoryActivity('uncategorized', 'Uncategorized', [1500, 1600, 1700, 1800, 900, 206]);
  const excluded = categoryActivity('excluded', 'Excluded', [730, -730]);
  const { spending } = view.queries;
  spending.data = { ...spending.data, rows: [uncategorized] };
  assert.match(view.render(), /Net posted \$77\.06.*No limits or posted activity in categories included in Budget this month.*Find uncategorized transactions under Outside category limits below/);
  assert.equal(view.buttons.get('Outside category limits').accessibilityState.expanded, false);
  view.buttons.get('Outside category limits').onPress();
  assert.match(view.render(), /Uncategorized 6 transactions Counts toward the cap/);
  assert.equal(view.buttons.get('Outside category limits').accessibilityState.expanded, true);

  spending.data = { ...spending.data, rows: [uncategorized, excluded] };
  assert.match(view.render(), /uncategorized transactions and activity in excluded categories/);

  spending.data = { ...spending.data, rows: [excluded] };
  view.queries.categories.data = [{ ...view.group, categories: [view.excluded] }];
  const excludedOnly = view.render();
  assert.match(excludedOnly, /Net posted \$0\.00.*No categories included in Budget.*activity in excluded categories.*Excluded 2 transactions Excluded from budget totals/);
  assert.doesNotMatch(excludedOnly, /uncategorized transactions/);
  view.setOffline();
  assert.match(view.render(), /No budget categories loaded.*activity in excluded categories/);
});

test('Categories distinguishes filters and incomplete reads from a verified empty list', () => {
  const view = categoryPlanView();
  const { spending, plans } = view.queries;
  spending.data = { ...spending.data, rows: [categoryActivity('groceries', 'Groceries', [800, -800])] };
  assert.match(view.render(), /Everyday.*\$0\.00net posted.*Groceries 2 transactions/);
  view.toolbar().onFilter();
  view.render();
  view.buttons.get('Fixed').onPress();
  assert.match(view.render(), /No categories match this type this month.*Show all types/);
  spending.data = { ...spending.data, rows: [] };
  view.render();
  assert.equal(typeof view.toolbar().onFilter, 'function', 'a retained filter can be cleared after activity changes');
  view.buttons.get('Show all types').onPress();
  assert.match(view.render(), /No limits or posted activity in categories included in Budget this month/);

  spending.data = { ...spending.data, truncated: true };
  assert.match(view.render(), /Posted activity is partial.*No limits or posted activity are loaded/);
  plans.data = [{ category_id: 'groceries', month: '2026-12-01', planned_cents: 1000, bucket_type: 'fixed' }];
  assert.match(view.render(), /Everyday.*No loaded activity/);
  plans.data = [];
  spending.data = { ...spending.data, truncated: false };
  view.setOffline();
  assert.match(view.render(), /No limits or posted activity are loaded/);

  Object.assign(spending, { isPending: true, isSuccess: false });
  const pending = view.render();
  assert.match(pending, /Checking this month’s category limits and spending/);
  assert.doesNotMatch(pending, /No limits or posted activity/);
  spending.isPaused = true;
  assert.match(view.render(), /Reconnect to check this month’s category limits and spending/);
  Object.assign(spending, { isPending: false, isPaused: false });
  plans.error = new Error('Could not load category limits.');
  const failed = view.render();
  assert.match(failed, /Could not load category limits.*Category amounts are unavailable/);
  assert.doesNotMatch(failed, /No limits or posted activity/);
});

test('Budget gives whole amounts a row on narrow or scaled screens and keeps the full headline', () => {
  let width = 320;
  let fontScale = 1;
  let measured;
  let amount;
  const view = budgetView('BudgetSummary', {
    'react-native': {
      Platform: { OS: 'web' },
      useWindowDimensions: () => ({ width, fontScale }), Pressable: pass,
      View: ({ children, className, onLayout }) => {
        if (onLayout && className.includes('overflow-hidden')) measured = onLayout;
        return createElement('div', { className }, children);
      },
      Text: ({ children, style, numberOfLines }) => {
        if (style?.fontSize) amount = { children, size: style.fontSize, numberOfLines };
        return children;
      },
    },
  });
  const props = {
    summary: { basis: 'flexible', remainingCents: 119828 }, room: { remainingCents: 119828 },
    cap: budgetProgress(null, 282172), limits: budgetProgress(402000, 282172),
    unplannedCents: 0, overCount: 0, transactions: [], postedThrough: 'Dec 21',
  };
  const narrow = view.render(props);
  assert.match(narrow, /Net posted.*Through Dec 21.*\$2,821\.72.*Category limits.*\$4,020\.00/);
  assert.equal(amount.numberOfLines, undefined);
  assert.equal(amount.children, '$1,198.28');
  width = 1280;
  measured({ nativeEvent: { layout: { width: 610 } } });
  assert.match(view.render(props), /Net posted.*\$2,821\.72.*Through Dec 21/);
  fontScale = 2;
  assert.match(view.render(props), /Net posted.*Through Dec 21.*\$2,821\.72/);
  measured({ nativeEvent: { layout: { width: 288 } } });
  view.render({ ...props, summary: { basis: 'cap', remainingCents: 1234567890123 } });
  assert.equal(amount.children, '$12,345,678,901.23');
  assert.equal(amount.size, 16);
  assert.equal(amount.numberOfLines, undefined);
});

test('Budget’s daily room shows the current pace and compares it with the full-month plan', () => {
  const view = budgetView('BudgetSummary');
  const props = {
    summary: { basis: 'cap', remainingCents: 2500 }, room: { remainingCents: 2500 },
    allowance: { daysLeft: 10, dailyCents: 250, plannedDailyCents: 300 },
    cap: budgetProgress(9300, 6800), limits: budgetProgress(null, 6800),
    unplannedCents: 0, overCount: 0, transactions: [], postedThrough: 'Dec 22',
  };
  const brief = view.render(props).replaceAll('<!-- -->', '');
  assert.match(brief, /\$25\.00left.*Daily room through month end.*\$2\.50 per day.*10 days including today.*\$0\.50 a day below full-month pace/);
  view.buttons.get('Budget calculation').onPress();
  const details = view.render(props);
  assert.match(details, /Full-month pace before posted activity.*\$3\.00 per day/);
  assert.match(details, /Pending activity counts once it posts and qualifies/);

  const finalDay = view.render({ ...props, allowance: { daysLeft: 1, dailyCents: 2500, plannedDailyCents: 300 } });
  assert.match(finalDay, /\$25\.00 per day.*Today.*\$22\.00 a day above full-month pace/);
  const atLimit = view.render({
    ...props, summary: { basis: 'cap', remainingCents: 0 }, room: { remainingCents: 0 },
    allowance: { daysLeft: 1, dailyCents: 0, plannedDailyCents: 300 },
  });
  assert.match(atLimit, /\$0\.00 per day/);

  for (const unavailable of [
    { cachedActivity: true }, { partialActivity: true }, { future: true }, { loadingRoom: true },
    { room: { remainingCents: null } }, { allowance: null },
  ]) {
    assert.doesNotMatch(view.render({ ...props, ...unavailable }), /Daily room through month end|Full-month pace before posted activity/);
  }
});

test('weekly allowance shows a binding monthly deficit beside remaining room in the week', () => {
  const today = '2026-12-21';
  const props = { today, compact: true, canPlan: true, monthlyRemainingCents: -700,
    weeks: weeklyBudgetPace('2026-12-01', today, 6200, [{ date: today, amount_cents: -100 }]) };
  const view = budgetView('BudgetWeeklyPace');
  const closed = view.render(props);
  assert.match(closed, /\$13\.00 left this week.*\$7\.00 short for the month/);
  const disclosure = [...view.buttons].find(([label]) => label.startsWith('Weekly pace, '))[1];
  assert.equal(disclosure.accessibilityState.expanded, false);
  disclosure.onPress();
  assert.match(view.render(props), /Week allowance.*\$7\.00 short for the month/);
  const desktop = budgetView('BudgetWeeklyPace');
  assert.match(desktop.render({ ...props, compact: false, monthlyRemainingCents: 200 }), /\$2\.00 left for the month/);
});

test('category activity explains a net credit and carry and hides the remaining figure for partial entries', () => {
  const view = budgetView('BudgetSpendingRow', { '../SpendingTransactions': {
    SpendingTransactions: ({ transactions }) => transactions[0].id,
  } });
  const props = { label: 'Groceries', entry: { amountCents: -755, transactions: [{ id: 'refund-evidence' }] },
    progress: budgetProgress(4000, -755), carryForwardCents: -125, planningHint: 'Flexible', partial: false, expanded: true };
  const full = view.render(props);
  assert.match(full, /Limit \$40\.00.*Carry -\$1\.25/);
  assert.match(full, /\$7\.55.*net credit.*\$47\.55 left.*refund-evidence/);
  const disclosure = [...view.buttons].find(([label]) => label?.startsWith('1 transaction for Groceries'))[1];
  assert.equal(disclosure.accessibilityState.expanded, true);
  const partial = view.render({ ...props, partial: true });
  assert.match(partial, /Partial net credit/);
  assert.doesNotMatch(partial, /\$47\.55 left/);
  const cached = view.render({ ...props, cachedActivity: true });
  assert.match(cached, /Last loaded net credit/);
  assert.doesNotMatch(cached, /\$47\.55 left/);
});

test('weekly review targets the review content and editing returns to the same amount field', async () => {
  const preview = {
    capCents: null, limiter: 'cap', weeklyCents: 10000, flexibleLimitCents: 44000,
    week: { start: '2026-12-07', end: '2026-12-13', allowanceCents: 10000, days: 7 },
    proposal: { capCents: 44000, monthDays: 31, flexibleCents: 44000, fixedCents: 0, irregularCents: 0 },
  };
  const view = budgetView('BudgetWeeklyTarget', {
    '@tanstack/react-query': {
      useQueryClient: () => ({}),
      useMutation: (options) => ({
        isPending: false, reset() {},
        async mutate(value) {
          try { options.onSuccess?.(await options.mutationFn(value)); }
          finally { options.onSettled?.(); }
        },
      }),
    },
    './weeklyBudgetReview': {
      budgetWeekLabel: (start, end) => `${start} – ${end}`,
      fetchReviewedWeeklyTarget: async () => ({ preview }),
    },
  });
  const props = { month: '2026-12-01', weekStart: '2026-12-07', weekEnd: '2026-12-13', canApply: true };
  view.render(props);
  const amount = view.fields.get('Weekly target (USD)');
  assert.equal(view.getDialog().focusTarget, amount.ref);
  assert.equal(view.getDialog().focusTargetId, amount.nativeID);
  amount.onChangeText('350.75');
  view.render(props);
  view.fields.get('Weekly target (USD)').onSubmitEditing();
  await Promise.resolve();
  assert.match(view.render(props), /New shared monthly cap/);
  assert.equal(view.getDialog().title, 'Review monthly cap');
  assert.equal(view.getDialog().headingLevel, 2);
  assert.notEqual(view.getDialog().focusTarget, amount.ref);
  assert.notEqual(view.getDialog().focusTargetId, amount.nativeID);
  view.buttons.get('Edit target').onPress();
  view.render(props);
  assert.equal(view.getDialog().focusTarget, amount.ref);
  assert.equal(view.getDialog().focusTargetId, amount.nativeID);
  assert.equal(view.fields.get('Weekly target (USD)').value, '350.75');
});

test('returning from a narrow irregular repeat review restores the expense field with its draft', () => {
  const view = budgetView('BudgetIrregularEditor', {
    'expo-crypto': { randomUUID: () => 'request-id' },
    '@tanstack/react-query': { useQueryClient: () => ({}), useMutation: () => ({ reset() {} }) },
    '@mintea/core': { ...budget, formatMoney, formatMonthLabel: (month) => month },
    './BudgetRepeatCycles': { BudgetRepeatCycles: ({ cycles }) => `${cycles.length} cycles` },
    './budgetFundingLabel': { budgetFundingLabel: () => 'Monthly funding' },
  });
  const props = { month: '2026-10-01', newScheduleMonth: '2026-12-01', currentMonth: '2026-12-01', eligible: true, category: { name: 'Property Tax' } };
  view.render(props);
  assert.equal(view.fields.get('Start month').value, '2026-12');
  const expense = view.fields.get('Expense total (USD)');
  expense.onChangeText('101.01');
  view.fields.get('Already set aside').onChangeText('20');
  view.buttons.get('Quarterly').onPress();
  view.render(props);
  view.buttons.get('Review repeat').onPress();
  assert.match(view.render(props), /3 scheduled cycles/);
  assert.notEqual(view.getDialog().focusTargetId, expense.nativeID);
  view.buttons.get('Back').onPress();
  const result = view.render(props);
  assert.doesNotMatch(result, /3 scheduled cycles/);
  assert.equal(view.getDialog().focusTarget, expense.ref);
  assert.equal(view.getDialog().focusTargetId, expense.nativeID);
  assert.equal(view.fields.get('Expense total (USD)').value, '101.01');
  assert.equal(view.fields.get('Already set aside').value, '20');
  assert.equal(view.fields.get('Due month').value, '2027-02');
});

function irregularTargetView(platform = 'android') {
  let modal;
  const view = budgetView('BudgetIrregularEditor', {
    'react-native': {
      Text: pass, View: pass, ScrollView: pass, Platform: { OS: platform }, Keyboard: { dismiss() {} },
      useWindowDimensions: () => ({ width: 390, height: 600, fontScale: 1 }),
      Pressable: ({ children, onPress }) => {
        view.buttons.set(children.props.children, { onPress });
        return children;
      },
    },
    'expo-crypto': { randomUUID: () => 'request-id' },
    '@tanstack/react-query': { useQueryClient: () => ({}), useMutation: () => ({ reset() {}, mutate: () => assert.fail('Unexpected write') }) },
    '@mintea/core': { ...budget, formatMoney, formatMonthLabel: (month) => month },
    '../../lib/formKeyboard': { decimalFormAmount, formKeyboardDismissMode },
    './BudgetDialog': undefined,
    '../PickerModal': { PickerModal: (props) => { modal = props; return props.children; } },
    './budgetDialogFocus': {},
    './BudgetRepeatCycles': { BudgetRepeatCycles: ({ cycles }) => `${cycles.length} cycles` },
    './budgetFundingLabel': { budgetFundingLabel },
  });
  const actions = [];
  const props = {
    month: '2026-12-01', currentMonth: '2026-12-01', eligible: true, category: { name: 'Property tax' },
    close: () => actions.push('close'),
    editMonthly: () => actions.push('monthly'),
    onDismiss: () => actions.push('dismissed'),
  };
  return {
    ...view, actions,
    render: (overrides) => view.render({ ...props, ...overrides }),
    back: () => modal.onRequestClose(),
    dismissed: () => modal.onDismiss(),
  };
}

test('irregular target Close and system Back protect the draft across repeat review', () => {
  for (const platform of ['android', 'ios', 'web']) {
    const view = irregularTargetView(platform);
    view.render();
    view.fields.get('Expense total (USD)').onChangeText('101.01');
    view.fields.get('Already set aside').onChangeText('20');
    view.buttons.get('Quarterly').onPress();
    view.render();

    view.buttons.get('Close add an irregular target').onPress();
    assert.match(view.render(), /Discard changes\?.*Your unsaved target changes will be cleared/);
    assert.deepEqual(view.actions, []);
    view.buttons.get('Keep editing').onPress();
    view.render();
    assert.equal(view.fields.get('Expense total (USD)').value, '101.01');
    assert.equal(view.fields.get('Already set aside').value, '20');

    view.buttons.get('Review repeat').onPress();
    assert.match(view.render(), /3 scheduled cycles/);
    view.back();
    assert.match(view.render(), /Discard changes\?/);
    view.back();
    assert.match(view.render(), /3 scheduled cycles/);
    view.buttons.get('Back').onPress();
    view.render();
    assert.equal(view.fields.get('Due month').value, '2027-02');

    view.back();
    view.render();
    view.buttons.get('Discard changes').onPress();
    assert.deepEqual(view.actions, ['close']);
  }
});

test('irregular target Monthly limit confirms before dropping a draft and preserves dismissal handoff', () => {
  const clean = irregularTargetView();
  clean.render();
  clean.back();
  assert.deepEqual(clean.actions, ['close']);

  const view = irregularTargetView('ios');
  view.render();
  view.fields.get('Due month').onChangeText('2027-03');
  view.render();
  view.buttons.get('Monthly limit').onPress();
  assert.match(view.render(), /Discard changes\?/);
  view.buttons.get('Keep editing').onPress();
  view.render();
  assert.equal(view.fields.get('Due month').value, '2027-03');
  assert.deepEqual(view.actions, []);

  view.buttons.get('Monthly limit').onPress();
  view.render();
  view.buttons.get('Discard changes').onPress();
  assert.deepEqual(view.actions, ['monthly']);
  view.render({ visible: false });
  view.dismissed();
  assert.deepEqual(view.actions, ['monthly', 'dismissed']);
});

test('irregular detail opens from its labeled disclosure or from a timeline selection', () => {
  const makeView = () => budgetView('BudgetIrregularTargets', {
    '@tanstack/react-query': { useQuery: () => ({ isSuccess: true, data: [] }) },
    '@mintea/core': { ...budget, formatMoney, queryKeys: { budgetIrregularFunding: (user, home) => [user, home] },
      formatMonthLabel: (month) => month, irregularBudgetTarget: (row) => ({
      startMonth: row.start_month, dueMonth: row.due_month, targetCents: row.target_cents, openingCents: row.opening_cents,
    }) },
    './BudgetIrregularFunding': { BudgetIrregularDueDate: empty, BudgetIrregularFunding: ({ today, history }) => history ? 'Check funding as of ' + today : null },
    './budgetFundingLabel': { budgetFundingLabel },
  });
  const view = makeView();
  const first = {
    id: 'first', category_id: 'tax', start_month: '2026-11-01', due_month: '2027-02-01', target_cents: 1001, opening_cents: 100,
  };
  const second = {
    id: 'second', category_id: 'insurance', start_month: '2027-01-01', due_month: '2027-02-01', target_cents: 5040, opening_cents: 0,
  };
  const edited = [];
  const props = {
    month: '2026-12-01', today: '2026-12-15', targets: [first, second], accessReady: true, householdId: 'home', userId: 'reader',
    categoryById: new Map([['tax', { name: 'Property tax' }], ['insurance', { name: 'Car insurance' }]]),
    eligibleIds: new Set(['tax', 'insurance']), onEdit: (target) => edited.push(target.id),
  };
  const closed = view.render(props);
  assert.match(closed, /\$2\.25 scheduled/);
  assert.doesNotMatch(closed, /Check funding|Car insurance/);
  const disclosure = [...view.buttons].find(([label]) => label?.startsWith('Property tax, '))[0];
  assert.equal(view.buttons.get(disclosure).accessibilityState.expanded, false);
  view.buttons.get(disclosure).onPress();
  const open = view.render(props);
  assert.equal(view.buttons.get(disclosure).accessibilityState.expanded, true);
  assert.match(open, /Check funding/);
  assert.match(open, /\$5\.51 planned/);
  view.buttons.get('Edit Property tax target').onPress();
  assert.deepEqual(edited, ['first']);
  const linked = makeView();
  assert.match(linked.render({ ...props, month: '2027-01-01', selectedTargetId: 'second' }), /Car insurance.*Check funding/);
  assert.equal([...linked.buttons].find(([label]) => label?.startsWith('Car insurance, '))[1].accessibilityState.expanded, true);
  const past = view.render({ ...props, month: '2026-11-01' });
  assert.match(past, /Scheduled set-asides/);
  assert.match(past, /Check funding as of 2026-12-15/);
  assert.doesNotMatch(view.render({ ...props, accessReady: false }), /Check funding/);
});

test('upcoming target rows distinguish expense deadlines and set-asides and open the row’s month', () => {
  const view = budgetView('BudgetTargetTimeline', {
    '@mintea/core': { ...budget, formatMoney, formatFullDate: (date) => date, formatMonthLabel: (month) => month,
      irregularBudgetTarget: (row) => ({ startMonth: row.start_month, dueMonth: row.due_month,
        dueDate: row.due_date, targetCents: row.target_cents, openingCents: row.opening_cents }) },
  });
  const tax = {
    id: 'tax', category_id: 'tax', start_month: '2026-12-01', due_month: '2027-01-01', due_date: '2027-01-14',
    target_cents: 10001, opening_cents: 0, cycle_number: 2, repeat_cadence: 'annual',
  };
  const insurance = { ...tax, id: 'insurance', category_id: 'insurance', start_month: '2027-02-01', due_month: '2027-05-01',
    due_date: null, repeat_cadence: null, cycle_number: null };
  const excluded = { ...tax, id: 'excluded', category_id: 'excluded' };
  const opened = [];
  const props = {
    today: '2026-12-15', targets: [tax, insurance, excluded],
    categoryById: new Map([['tax', { name: 'Property tax' }], ['insurance', { name: 'Insurance' }], ['excluded', { name: 'Excluded cost' }]]),
    eligibleIds: new Set(['tax', 'insurance']), onOpenMonth: (month, target) => opened.push([month, target.id]),
  };
  const brief = view.render(props);
  assert.match(brief, /Set-asides for later months.*\$50\.01/);
  assert.match(brief, /Expected expense · due 2027-01-14/);
  assert.match(brief, /Includes \$50\.00 in final planned funding/);
  assert.match(brief, /Annual · Cycle 2/);
  assert.doesNotMatch(brief, /Excluded cost|2027-05-01/);
  const [reserve, expense] = [...view.buttons].filter(([label]) => label?.startsWith('Property tax, '));
  assert.match(reserve[1].accessibilityHint, /2026-12-01 budget/);
  reserve[1].onPress();
  expense[1].onPress();
  assert.deepEqual(opened, [['2026-12-01', 'tax'], ['2027-01-01', 'tax']]);
  view.buttons.get('Show more months').onPress();
  assert.match(view.render(props), /2027-05-01.*Expected expense · due by month end, 2027-05-31/);
});

const fundingProps = {
  client: {}, userId: 'reader', today: '2026-12-15', canSave: true, history: [],
  target: {
    id: 'target', household_id: 'home', start_month: '2026-11-01', due_month: '2027-02-01', due_date: '2027-02-08',
    target_cents: 1001, opening_cents: 100, updated_at: 'revision',
  },
};

function fundingView(name = 'BudgetIrregularFunding') {
  const writes = [];
  const view = budgetView('BudgetIrregularFunding', {
    'expo-crypto': { randomUUID: () => 'request' },
    '@tanstack/react-query': {
      useQueryClient: () => ({ invalidateQueries: async () => {} }),
      useMutation: (options) => ({ error: null, isPending: false, reset() {}, mutate: options.mutationFn }),
    },
    '@mintea/core': {
      ...budget, formatMoney, isValidIsoDate, formatFullDate: (value) => value, formatMonthLabel: (value) => value,
      irregularBudgetTarget: (row) => ({
        startMonth: row.start_month, dueMonth: row.due_month, dueDate: row.due_date,
        targetCents: row.target_cents, openingCents: row.opening_cents,
      }),
      setIrregularBudgetDueDate: (_, row, date) => writes.push([row.updated_at, date]),
      recordIrregularBudgetFunding: (_, input) => writes.push(input),
    },
    '../DateInput': { DateInput: (props) => { view.fields.set(props.label, props); return null; } },
    './budgetFundingLabel': { budgetFundingLabel },
  }, name);
  return { ...view, writes };
}

test('an exact due date validates on keyboard submit and cannot overwrite a changed household schedule', () => {
  const view = fundingView('BudgetIrregularDueDate');
  view.render(fundingProps);
  view.buttons.get('Edit exact due date').onPress();
  view.render(fundingProps);
  const date = () => view.fields.get('Exact due date');
  assert.equal(date().min, '2027-02-01');
  assert.equal(date().max, '2027-02-28');
  assert.equal(view.buttons.get('Save due date').disabled, true);
  date().onSubmitEditing();
  assert.deepEqual(view.writes, []);
  date().onChange('2027-01-31');
  view.render(fundingProps);
  date().onSubmitEditing();
  view.render(fundingProps);
  assert.match(date().error, /Choose a date in 2027-02-01/);
  date().onChange('2027-02-07');
  view.render(fundingProps);
  date().onSubmitEditing();
  assert.deepEqual(view.writes, [['revision', '2027-02-07']]);
  const changed = view.render({ ...fundingProps, target: { ...fundingProps.target, updated_at: 'new' } });
  assert.match(changed, /target changed/);
  assert.equal(view.buttons.get('Save due date').disabled, true);
  date().onSubmitEditing();
  assert.equal(view.writes.length, 1);
});

test('funding estimates use the exact day and keyboard edits require a new review before saving', () => {
  const view = fundingView();
  const render = () => view.render(fundingProps);
  const amount = () => view.fields.get('Total set aside (USD)');
  assert.match(render(), /No private funding checks yet/);
  view.buttons.get('Record funding check').onPress();
  render();
  assert.equal(amount().value, '1.00');
  assert.equal(amount().selectTextOnFocus, true);
  amount().onChangeText('');
  render();
  amount().onSubmitEditing();
  render();
  assert.match(amount().error, /Use 0/);
  amount().onChangeText('5.00');
  render();
  amount().onSubmitEditing();
  const result = render();
  assert.match(result, /\$5\.01 still to set aside/);
  assert.match(result, /\$0\.51 short/);
  assert.match(result, /\$1\.67 each month\. Finish by 2027-02-08/);
  view.buttons.get('Back').onPress();
  assert.doesNotMatch(render(), /still to set aside/);
  amount().onChangeText('5.51');
  render();
  assert.equal(view.buttons.has('Save funding check'), false);
  view.buttons.get('Review balance').onPress();
  assert.match(render(), /scheduled amounts after this month can cover/);
  assert.deepEqual(view.writes, []);
  view.buttons.get('Save funding check').onPress();
  assert.deepEqual(view.writes, [{
    targetId: 'target', householdId: 'home', targetRevision: 'revision', previousEntryId: null,
    requestId: 'request', recordedOn: '2026-12-15', balanceCents: 551, kind: 'check',
  }]);
});

test('a correction follows the balance that was opened, including changes before Review and after midnight', () => {
  const view = fundingView();
  const props = { ...fundingProps, history: [{ id: 'old', balance_cents: 500, recorded_on: '2026-12-11' }] };
  view.render(props);
  view.buttons.get('Correct last check').onPress();
  view.render(props);
  view.buttons.get('Review balance').onPress();
  view.render(props);
  const amount = () => view.fields.get('Total set aside (USD)');
  assert.match(amount().error, /different balance/);
  amount().onChangeText('4.90');
  const next = { ...props, history: [{ ...props.history[0], id: 'new', balance_cents: 510 }] };
  assert.match(view.render(next), /Start again/);
  assert.equal(view.buttons.get('Review balance').disabled, true);
  amount().onSubmitEditing();
  assert.doesNotMatch(view.render(next), /Review balance correction/);
  view.buttons.get('Return to latest balance').onPress();
  view.render(next);
  view.buttons.get('Correct last check').onPress();
  view.render(next);
  assert.equal(amount().value, '5.10');
  amount().onChangeText('5.11');
  view.render(next);
  view.buttons.get('Review balance').onPress();
  assert.match(view.render(next), /Review balance correction/);
  assert.match(view.render({ ...next, today: '2026-12-16' }), /reporting date changed/);
  assert.equal(view.buttons.get('Save correction').disabled, true);
  assert.deepEqual(view.writes, []);
});

test('funding and deadline edits can be resumed or discarded without submitting a write', () => {
  const due = fundingView('BudgetIrregularDueDate');
  const balance = fundingView();
  for (const [view, opener, label, change, value, key] of [
    [due, 'Edit exact due date', 'Exact due date', 'onChange', '2027-02-10', 'due-date:target'],
    [balance, 'Record funding check', 'Total set aside (USD)', 'onChangeText', '9.80', 'funding:target'],
  ]) {
    const drafts = [];
    const props = { ...fundingProps, onDraftChange: (...change) => drafts.push(change) };
    const render = () => view.render(props);
    render();
    view.buttons.get(opener).onPress();
    render();
    view.fields.get(label)[change](value);
    render();
    view.buttons.get('Cancel').onPress();
    assert.match(render(), /Discard this change/);
    assert.equal(view.fields.get(label).editable, false);
    view.fields.get(label).onSubmitEditing();
    view.buttons.get('Keep editing').onPress();
    render();
    assert.equal(view.fields.get(label).value, value);
    assert.deepEqual(drafts, [[key, true]]);
    view.buttons.get('Cancel').onPress();
    render();
    view.buttons.get('Discard changes').onPress();
    render();
    assert.ok(view.buttons.has(opener));
    assert.deepEqual(drafts, [[key, true], [key, false]]);
    assert.deepEqual(view.writes, []);
  }
});

test('a tag plan opens on tag search, focuses the cap after selection and preserves the same tag draft on return', async () => {
  const sent = [];
  const tags = [{ id: 'vacation', name: 'Vacation', household_id: 'home' }, { id: 'rental', name: 'Rental', household_id: 'home' }];
  const client = {};
  const drafts = [];
  const view = budgetView('BudgetTagPlans', {
    'expo-router': { useFocusEffect() {}, useIsFocused: () => true, useRouter: () => ({}) },
    'react-native': { Text: pass, View: pass, Pressable: ({ accessibilityLabel, children, onPress }) => (
      createElement('button', { 'aria-label': accessibilityLabel, onClick: onPress }, children)
    ), Platform: { OS: 'ios' } },
    '../ui': {
      Button: (props) => {
        view.buttons.set(props.label, props);
        return props.label;
      },
      ErrorNotice: ({ message }) => message, Money: ({ cents }) => formatMoney(cents), Skeleton: empty,
      Field: (props) => { view.fields.set(props.label, props); return null; },
    },
    '@tanstack/react-query': {
      useQuery: ({ queryKey }) => ({ isSuccess: true, data: queryKey[0] === 'tags' ? tags : [], refetch() {} }),
      useQueryClient: () => ({ invalidateQueries: async () => {} }),
      useMutation: (options) => ({
        isPending: false, reset() {},
        async mutate(value) { await options.mutationFn(value); await options.onSuccess(undefined, value); options.onSettled(); },
      }),
    },
    '@mintea/core': {
      ...budget, formatMoney, formatShortDate: (date) => date,
      queryKeys: { tags: ['tags'], budgetSpending: () => ['budget', 'spending'] },
      saveBudgetTagPlan: async (_, input) => { sent.push(input); },
    },
    '../../lib/modalRouteFocus': { focusReturnedControl() {} },
  });
  const props = { client, householdId: 'home', userId: 'reader', month: '2026-12-01', today: '2026-12-21',
    onDraftChange: (...change) => drafts.push(change) };
  assert.match(view.render(props), /No plans this month/);
  view.buttons.get('Add tag plan').onPress();
  view.render(props);
  assert.equal(view.getDialog().focusTargetId, view.fields.get('Find a tag').nativeID);
  assert.equal(view.fields.has('Monthly cap (USD)'), false);

  // Invoke the selection controls through the same view harness as the other dialogs.
  const choices = view.getDialog().children.props.children;
  const tag = choices.flat(Infinity).find((child) => child?.props?.accessibilityLabel === 'Set a cap for Vacation');
  tag.props.onPress();
  view.render(props);
  const amount = view.fields.get('Monthly cap (USD)');
  assert.equal(view.getDialog().focusTargetId, amount.nativeID);
  amount.onChangeText('350.75');
  view.render(props);
  view.buttons.get('Change tag').onPress();
  view.render(props);
  const reselect = view.getDialog().children.props.children.flat(Infinity).find((child) => child?.props?.accessibilityLabel === 'Set a cap for Vacation');
  reselect.props.onPress();
  view.render(props);
  assert.equal(view.fields.get('Monthly cap (USD)').value, '350.75');
  view.buttons.get('Save cap').onPress();
  await setImmediate();
  assert.deepEqual(sent.map(({ tagId, capCents }) => [tagId, capCents]), [['vacation', 35_075]]);
  assert.match(view.render(props), /Vacation cap saved for 2026-12-01/);
  assert.deepEqual(drafts, [['tag-plan', true], ['tag-plan', false]]);
});

test('Budget category search keeps group context and skips decorative emoji', () => {
  const view = budgetView('BudgetCategoryPicker', { '../../lib/choiceKeyboard': { enterPickerResults, movePickerFocus } });
  const selected = [];
  const props = {
    title: 'Choose a limit category', showLimits: true, select: (category) => selected.push(category.id),
    groups: [{ id: 'food', name: 'Food', choices: [
      { category: { id: 'groceries', name: 'Groceries', icon: '🥑' }, limit: 2500 },
    ] }, { id: 'housing', name: 'Home', choices: [
      { category: { id: 'tax', name: 'Property tax', icon: '🏠' }, suggestion: 3000 },
    ] }],
  };
  assert.doesNotMatch(view.render(props), /🥑|🏠/);
  view.fields.get('Find a category').onChangeText('home');
  assert.doesNotMatch(view.render(props), /Groceries/);
  view.buttons.get('Property tax, Home, $30.00 family average').onPress();
  assert.deepEqual(selected, ['tax']);
});

for (const platform of ['web', 'ios', 'android']) {
  test(`Budget category search focuses current results without choosing a category on ${platform}`, () => {
    const focused = [];
    const accessibilityFocus = [];
    const chosen = [];
    const choices = new Map();
    let dismissed = 0;
    const group = { querySelectorAll: () => [...choices.values()] };
    const view = budgetView('BudgetCategoryPicker', {
      '../../lib/choiceKeyboard': { enterPickerResults, movePickerFocus },
      'react-native': {
        Platform: { OS: platform }, View: pass, Text: pass,
        Keyboard: { dismiss: () => { dismissed++; } },
        AccessibilityInfo: { sendAccessibilityEvent: (target, event) => accessibilityFocus.push([target.label, event]) },
        Pressable: ({ ref, accessibilityLabel: label, onPress, children }) => {
          const button = { label, onPress, focus: () => focused.push(label), closest: (selector) => selector === '[role="group"]' ? group : null };
          choices.set(label, button);
          if (ref) ref.current = button;
          return children;
        },
      },
    });
    const props = {
      title: 'Choose a category for your limit', showLimits: false, select: ({ id }) => chosen.push(id),
      groups: [{ id: 'food', name: 'Food', choices: [{ category: { id: 'groceries', name: 'Groceries' } }] },
        { id: 'home', name: 'Home', choices: [{ category: { id: 'tax', name: 'Property tax' } },
          { category: { id: 'repairs', name: 'Repairs' } }] }],
    };
    const render = (options) => {
      choices.clear();
      return view.render({ ...props, ...options });
    };
    const search = () => view.fields.get('Find a category');
    const submit = (text, keyboard = {}) => search().onSubmitEditing({ nativeEvent: { text, ...keyboard } });
    const input = { tagName: 'INPUT', closest: () => null };
    const keyDown = (handler, key, target, nativeEvent = {}) => {
      let prevented = false;
      handler({ key, target, currentTarget: group, nativeEvent, preventDefault: () => { prevented = true; } });
      return prevented;
    };

    render();
    search().onChangeText('home');
    render();
    assert.equal(search().submitBehavior, 'submit');
    submit('home', { isComposing: true });
    submit('home', { keyCode: 229 });
    submit('food');
    assert.deepEqual(focused, []);
    submit('home');
    assert.deepEqual(focused, ['Property tax, Home']);

    if (platform === 'web') {
      const wrapper = view.getDialog().children.props;
      const results = wrapper.children[1].props;
      assert.equal(results.role, 'group');
      assert.equal(keyDown(wrapper.onKeyDownCapture, 'ArrowDown', input, { isComposing: true }), false);
      assert.equal(keyDown(wrapper.onKeyDownCapture, 'ArrowDown', input, { keyCode: 229 }), false);
      assert.equal(keyDown(wrapper.onKeyDownCapture, 'ArrowDown', input), true);
      assert.equal(keyDown(wrapper.onKeyDownCapture, 'ArrowUp', input), true);
      assert.equal(keyDown(results.onKeyDown, 'ArrowUp', choices.get('Repairs, Home')), true);
      assert.deepEqual(focused, ['Property tax, Home', 'Property tax, Home', 'Repairs, Home', 'Property tax, Home']);
      assert.equal(dismissed, 0);
      assert.deepEqual(accessibilityFocus, []);
    } else {
      assert.equal(dismissed, 1);
      assert.deepEqual(accessibilityFocus, [['Property tax, Home', 'focus']]);
    }
    assert.deepEqual(chosen, []);
    choices.get('Property tax, Home').onPress();
    assert.deepEqual(chosen, ['tax']);

    const lastFocus = focused.length;
    render({ visible: false });
    submit('home');
    search().onChangeText('missing');
    assert.match(render(), /No categories match that search/);
    submit('missing');
    if (platform === 'web') {
      const { onKeyDownCapture } = view.getDialog().children.props;
      assert.equal(keyDown(onKeyDownCapture, 'ArrowDown', input), false);
    }
    assert.equal(focused.length, lastFocus);
    assert.deepEqual(chosen, ['tax']);
  });
}

test('Budget month arrows cross the year boundary and the picker can return to the household’s current month', () => {
  const view = budgetView('BudgetMonthNavigation', { '../../lib/breakpoints': { useBreakpoint: () => ({ width: 800 }) },
    '@mintea/core': budget });
  const picks = [];
  const currentMonth = '2026-11-01';
  const render = (month) => view.render({ month, currentMonth, disabled: false, onPick: (value) => picks.push(value) });
  render('2026-12-01');
  view.buttons.get('Previous month').onPress();
  view.buttons.get('Next month').onPress();
  const open = [...view.buttons].find(([label]) => label.startsWith('Choose a month'));
  assert.match(open[1].className, /ios:min-h-\[44px\] android:min-h-\[48px\]/);
  open[1].onPress();
  render('2026-12-01');
  view.buttons.get('Go to current month').onPress();
  assert.deepEqual(picks, ['2026-11-01', '2027-01-01', currentMonth]);
});

test('the compact Budget month picker focuses the selected month and browses until activation', () => {
  const view = budgetView('BudgetMonthNavigation', { '../../lib/breakpoints': { useBreakpoint: () => ({ width: 320 }) },
    '@mintea/core': budget });
  const picks = [];
  const props = { month: '2026-12-01', currentMonth: '2026-11-01', disabled: false, onPick: (month) => picks.push(month) };
  view.render(props);
  assert.equal(view.buttons.has('Previous month'), false);
  [...view.buttons].find(([label]) => label.startsWith('Choose a month'))[1].onPress();
  view.render(props);
  const dialog = view.getDialog();
  const current = [...view.buttons.values()].find(({ accessibilityState }) => accessibilityState?.checked);
  assert.equal(dialog.focusTarget, current.ref);
  const layout = dialog.children[0].props;
  const groupProps = layout.children[1].props;
  assert.equal(groupProps.children.length, 12);
  for (const month of groupProps.children) {
    assert.match(month.props.className, /ios:min-h-\[44px\] android:min-h-\[48px\]/);
  }
  assert.equal(layout.onKeyDownCapture, enterPickerResults);
  assert.equal(groupProps.onKeyDown, movePickerRadioFocus);

  const ownerDocument = {};
  const group = { querySelectorAll: () => months };
  const months = groupProps.children.map(({ props }) => ({
    tagName: 'DIV', ownerDocument, closest: (selector) => selector === '[role="radiogroup"]' ? group : null,
    getAttribute: (name) => name === 'role' ? 'radio' : null,
    focus() { ownerDocument.activeElement = this; }, click: props.onPress,
  }));
  const key = (value, target = ownerDocument.activeElement) => ({ key: value, nativeEvent: {}, currentTarget: group, target,
    preventDefault() { this.defaultPrevented = true; } });
  months[11].focus();
  groupProps.onKeyDown(key('ArrowRight'));
  assert.equal(ownerDocument.activeElement, months[0]);
  layout.onKeyDownCapture(key('ArrowUp', { tagName: 'INPUT', closest: () => null }));
  assert.equal(ownerDocument.activeElement, months[11]);
  groupProps.onKeyDown(key('Home'));
  assert.deepEqual(picks, []);
  activateChoiceWithSpace(key(' '));
  assert.deepEqual(picks, ['2026-01-01']);
});

test('a covered private draft remains registered, hides its balance, and resumes with the same input', () => {
  const view = fundingView();
  const changes = [];
  const props = { ...fundingProps, onDraftChange: (...change) => changes.push(change) };
  view.render(props);
  view.buttons.get('Record funding check').onPress();
  view.render(props);
  view.fields.get('Total set aside (USD)').onChangeText('8.91');
  view.render(props);
  assert.deepEqual(changes, [['funding:target', true]]);

  const covered = view.render({ ...props, history: undefined, canSave: false });
  assert.doesNotMatch(covered, /Private funding|8.91/);
  assert.equal(view.fields.has('Total set aside (USD)'), false);
  assert.deepEqual(changes, [['funding:target', true]]);
  assert.deepEqual(view.writes, []);

  view.render(props);
  assert.equal(view.fields.get('Total set aside (USD)').value, '8.91');
  view.buttons.get('Cancel').onPress();
  assert.match(view.render(props), /Discard this change/);
  assert.deepEqual(changes, [['funding:target', true]]);
  view.buttons.get('Discard changes').onPress();
  view.render(props);
  assert.deepEqual(changes, [['funding:target', true], ['funding:target', false]]);
  assert.deepEqual(view.writes, []);
});

const link = {
  targetId: '10000000-0000-4000-8000-000000000001',
  categoryId: '10000000-0000-4000-8000-000000000002',
  dueOn: '2027-01-14',
};
const linkedTarget = {
  id: link.targetId, category_id: link.categoryId, household_id: 'home', due_month: '2027-01-01', due_date: link.dueOn,
};
const linkedCategory = { id: link.categoryId, household_id: 'home', exclude_from_budget: false, system_key: null };
const linkedGroups = [{ household_id: 'home', type: 'expense', categories: [linkedCategory] }];
const fresh = (data) => ({ data, isSuccess: true, isPaused: false });
const settle = () => setImmediate();

function reminderView() {
  const view = budgetView('useBudgetReminderHandoff.ts', { '@mintea/core': budget }, 'useBudgetReminderHandoff');
  const actions = [];
  const reads = [];
  let draft = false;
  const props = {
    requested: true, link, focused: true, accessReady: true, profileError: false, blocked: false, viewerId: 'reader', householdId: 'home',
    hasChildDraft: () => draft,
    readProfile: async () => { reads.push('profile'); return fresh({ id: 'reader', household_id: 'home' }); },
    readCategories: async () => { reads.push('category'); return fresh(linkedGroups); },
    readTargets: async () => { reads.push('target'); return fresh([linkedTarget]); },
    open: (target) => actions.push(['open', target.id, target.due_month]),
    clear: () => actions.push(['clear']),
    report: (message) => { if (message) actions.push(['error', message]); },
  };
  return {
    actions, reads, setDraft: (value) => { draft = value; },
    render: (override) => view.render({ ...props, ...override }), unmount: view.unmount,
  };
}

test('a reminder waits for a draft, and a draft opened during a pending read keeps the link pending', async () => {
  const view = reminderView();
  view.setDraft(true);
  view.render({ blocked: true });
  assert.deepEqual(view.reads, []);

  view.setDraft(false);
  const pending = Promise.withResolvers();
  view.render({ readTargets: () => pending.promise });
  view.setDraft(true);
  pending.resolve(fresh([linkedTarget]));
  await settle();
  assert.deepEqual(view.actions, []);

  view.render({ blocked: true });
  view.setDraft(false);
  view.render({});
  await settle();
  assert.deepEqual(view.actions, [['open', link.targetId, '2027-01-01'], ['clear']]);
});

test('a newer reminder and loss of focus retire earlier reads before any selection or parameter clear', async () => {
  const view = reminderView();
  const first = Promise.withResolvers();
  const second = Promise.withResolvers();
  const next = { ...link, targetId: '10000000-0000-4000-8000-000000000003' };
  const nextTarget = { ...linkedTarget, id: next.targetId };
  view.render({ readTargets: () => first.promise });
  view.render({ link: next, readTargets: () => second.promise });
  first.resolve(fresh([linkedTarget]));
  await settle();
  assert.deepEqual(view.actions, []);
  view.render({ focused: false, link: next });
  second.resolve(fresh([nextTarget]));
  await settle();
  assert.deepEqual(view.actions, []);
  view.render({ link: next, readTargets: async () => fresh([nextTarget]) });
  await settle();
  assert.deepEqual(view.actions, [['open', next.targetId, '2027-01-01'], ['clear']]);

  const unmounted = reminderView();
  const pending = Promise.withResolvers();
  unmounted.render({ readTargets: () => pending.promise });
  unmounted.unmount();
  pending.resolve(fresh([linkedTarget]));
  await settle();
  assert.deepEqual(unmounted.actions, []);
});

test('reminder handoff rejects malformed parameters, updated targets and unverifiable workspaces', async () => {
  const scenarios = [
    { link: budget.parseBudgetReminderTarget({ ...link, categoryId: [link.categoryId] }) },
    { readTargets: async () => fresh([]) },
    { readTargets: async () => fresh([{ ...linkedTarget, due_date: '2027-01-15' }]) },
    { readCategories: async () => fresh([{ ...linkedGroups[0], categories: [{ ...linkedCategory, exclude_from_budget: true }] }]) },
    { readProfile: async () => fresh({ id: 'another-reader', household_id: 'home' }) },
    { readProfile: async () => fresh({ id: 'reader', household_id: 'other-home' }) },
    { readTargets: async () => ({ ...fresh([linkedTarget]), isPaused: true }) },
  ];
  for (const props of scenarios) {
    const view = reminderView();
    view.render(props);
    await settle();
    assert.deepEqual(view.actions.map(([action]) => action), ['error', 'clear']);
  }
  const pending = reminderView();
  pending.render({ accessReady: false });
  assert.deepEqual(pending.reads, []);
  assert.deepEqual(pending.actions, []);
});

const alertQueryKeys = { notifications: ['notifications'], profile: ['profile'] };
const alertReadAt = '2026-12-24T15:00:00Z';
const alertPlatform = {
  Text: pass, View: pass, AppState: { addEventListener: () => ({ remove() {} }) },
  Platform: { OS: 'ios' }, useWindowDimensions: () => ({ width: 390, fontScale: 1 }),
};

function alertQueryFixture(reader, alerts) {
  const { QueryClient } = require('@tanstack/react-query');
  const queryClient = new QueryClient();
  queryClient.setQueryData(alertQueryKeys.profile, reader);
  queryClient.setQueryData(alertQueryKeys.notifications, {
    scope: { userId: reader.id, householdId: reader.household_id }, notices: alerts, incomplete: false,
  });
  return {
    queryClient,
    modules: {
      useQuery: (queryKey) => {
        const query = queryClient.getQueryState(queryKey);
        return { data: query.data, isSuccess: query.status === 'success' };
      },
      useQueryClient: () => queryClient,
      useMutation: ({ mutationFn }) => ({ mutateAsync: mutationFn }),
    },
  };
}

test('Alerts opens only the newest verified action, remembers its return focus and uses structured Budget params', async () => {
  const first = { key: 'first', class: 'condition', severity: 'info', kind: 'budget-funding-due',
    href: '/account/wrong', isUnread: true, budgetTarget: link };
  const second = { ...first, key: 'second', kind: 'budget-expense-due',
    budgetTarget: { ...link, dueOn: '2027-01-15' } };
  const malformed = { ...first, key: 'broken', severity: 'warning', budgetTarget: { ...link, dueOn: ['2027-01-15'] } };
  const leaving = { ...first, key: 'leaving', severity: 'critical' };
  const alerts = [first, second, malformed, leaving];
  const requests = new Map(alerts.map(({ key }) => [key, Promise.withResolvers()]));
  const actions = new Map();
  const pushed = [];
  const remembered = [];
  const reads = [];
  let focused = true;
  const navigation = { isFocused: () => focused };
  const reader = { id: 'reader', household_id: 'home' };
  const sessionScope = {};
  const queries = alertQueryFixture(reader, alerts);
  let focusEffect;
  const view = budgetView('notifications', {
    'react-native': alertPlatform,
    'expo-router': {
      useLocalSearchParams: () => ({}),
      useFocusEffect: (effect) => { focusEffect = effect; },
      useNavigation: () => navigation, useRouter: () => ({ push: (destination) => pushed.push(destination) }),
    },
    '@tanstack/react-query': queries.modules,
    '@mintea/core': {
      ...notificationInbox, countUnreadNotifications, isBudgetReminderKind, parseBudgetReminderTarget: budget.parseBudgetReminderTarget,
      notificationsQuery: () => alertQueryKeys.notifications, profileQuery: () => alertQueryKeys.profile, queryKeys: alertQueryKeys,
      markNotificationRead: (_, key, _now, scope) => {
        assert.deepEqual(scope, { userId: 'reader', householdId: 'home' });
        reads.push(key);
        return requests.get(key).promise;
      },
    },
    '../../lib/auth': { useAuth: () => ({ client: {}, session: { user: reader }, sessionScope, isCurrentSession: () => true }) },
    '../../lib/useEvidenceFocus': { useEvidenceFocus: () => ({
      idFor: (key) => key, remember: (key) => remembered.push(key), restoreAfterUpdate() {},
    }) },
    '../../components/AlertPreferences': { AlertPreferences: empty },
    '../../components/AppNavigation': { ProfileShortcut: empty },
    '../../components/ui': { Screen: pass, Title: pass, EmptyState: empty, ErrorNotice: ({ message }) => message,
      IconButton: empty, Loading: empty, SegmentedControl: empty },
    '../../components/Notifications': { NotificationCard: ({ notification, onOpen }) => {
      actions.set(notification.key, () => onOpen(notification));
      return notification.key;
    } },
  }, 'default', '../apps/mintea/app/(tabs)/');
  view.render({});
  const blur = focusEffect();
  await settle();
  view.render({});
  actions.get('broken')();
  assert.match(view.render({}), /Budget reminder is unavailable/);
  assert.deepEqual(reads, []);

  actions.get('first')();
  actions.get('second')();
  requests.get('first').resolve({ read_at: alertReadAt });
  await settle();
  assert.deepEqual(pushed, []);
  requests.get('second').resolve({ read_at: alertReadAt });
  await settle();
  assert.deepEqual(reads, ['first', 'second']);
  assert.deepEqual(remembered, ['second']);
  assert.deepEqual(pushed, [{ pathname: '/(tabs)/budget', params: { fromBudgetAlert: '1', ...second.budgetTarget } }]);
  actions.get('leaving')();
  assert.deepEqual(reads, ['first', 'second', 'leaving']);
  focused = false;
  blur();
  requests.get('leaving').resolve({ read_at: alertReadAt });
  await settle();
  assert.equal(pushed.length, 1);
  assert.deepEqual(remembered, ['second']);
  const saved = queries.queryClient.getQueryData(alertQueryKeys.notifications);
  assert.equal(saved.notices.find(({ key }) => key === 'leaving').readAt, alertReadAt);
});

test('Alerts expands recurring reminders and keeps critical notices, per-bill actions, and updated counts visible', async () => {
  const notificationCore = { ...notificationInbox, countUnreadNotifications, isBudgetReminderKind,
    formatFullDate, formatMoney, toIsoDateInTimeZone,
    notificationsQuery: () => alertQueryKeys.notifications, profileQuery: () => alertQueryKeys.profile, queryKeys: alertQueryKeys,
  };
  const actions = new Map();
  const { NotificationGroupCard } = loadView('Notifications.tsx', '../apps/mintea/components/', (module) => {
    if (module === '@mintea/core') return notificationCore;
    if (module === 'react-native') return { Text: pass, View: pass, Pressable: ({ children, ...props }) => {
      actions.set(props.nativeID, props);
      return children;
    } };
    if (module === '../lib/theme') return { useTheme: () => ({ colors: {} }) };
    if (module === './ui') return { Card: pass, DecorativeIcon: empty, IconBadge: empty };
    return require(module);
  });
  const bill = (key, date, isUnread) => ({
    key, title: key, class: 'condition', severity: 'info', kind: 'bill-due', isUnread, href: '/(tabs)/bills',
    details: { label: key, date, amountCents: 123, currency: 'USD' },
  });
  const billTarget = { planId: 'private-schedule', nominalDate: '2026-12-18', date: '2026-12-24' };
  const alerts = [
    { ...bill('Later', billTarget.date, true), billTarget }, bill('Sooner', '2026-12-22', true), bill('Earlier', '2026-12-23', false),
    { key: 'Reconnect', title: 'Reconnect', class: 'condition', kind: 'connection-health', severity: 'critical', isUnread: false },
  ];
  const reader = { id: 'reader', household_id: 'home' };
  const sessionScope = {};
  const queries = alertQueryFixture(reader, alerts);
  const pushes = [];
  const focus = [];
  let focusEffect;
  const view = budgetView('notifications', {
    'react-native': alertPlatform,
    'expo-router': {
      useLocalSearchParams: () => ({}),
      useFocusEffect: (effect) => { focusEffect = effect; },
      useNavigation: () => ({ isFocused: () => true }), useRouter: () => ({ push: (destination) => pushes.push(destination) }),
    },
    '@tanstack/react-query': queries.modules,
    '@mintea/core': { ...notificationCore, markNotificationRead: async (_, key, _now, scope) => {
      assert.deepEqual(scope, { userId: 'reader', householdId: 'home' });
      assert.ok(alerts.some((alert) => alert.key === key));
      return { read_at: alertReadAt };
    } },
    '../../lib/auth': { useAuth: () => ({ client: {}, session: { user: reader }, sessionScope, isCurrentSession: () => true }) },
    '../../lib/useEvidenceFocus': { useEvidenceFocus: () => ({
      idFor: (key) => key, remember: (key, fallback) => focus.push([key, fallback]),
    }) },
    '../../components/AlertPreferences': { AlertPreferences: empty },
    '../../components/AppNavigation': { ProfileShortcut: empty },
    '../../components/ui': { Screen: pass, Title: pass, EmptyState: empty, ErrorNotice: empty,
      IconButton: empty, Loading: empty, SegmentedControl: empty },
    '../../components/Notifications': { NotificationGroupCard, NotificationCard: ({ notification, onOpen }) => {
      actions.set(notification.key, { onPress: () => onOpen(notification) });
      return `[${notification.title}]`;
    } },
  }, 'default', '../apps/mintea/app/(tabs)/');
  const render = () => { actions.clear(); return view.render({}); };
  render();
  focusEffect();
  await settle();

  const collapsed = render();
  assert.match(collapsed, /2 unread alerts/);
  assert.match(collapsed, /Critical alerts · 1\[Reconnect\]Unread · 2Bill reminders2 alertsDue /);
  assert.doesNotMatch(collapsed, /\[Sooner\]|\[Later\]/);
  const disclosure = 'group:unread:bill-due:info';
  assert.equal(actions.get(disclosure).accessibilityState.expanded, false);
  actions.get(disclosure).onPress();
  assert.match(render(), /\[Sooner\]\[Later\]/);
  assert.equal(actions.get(disclosure).accessibilityState.expanded, true);
  actions.get(disclosure).onPress();
  assert.doesNotMatch(render(), /\[Sooner\]|\[Later\]/);
  actions.get(disclosure).onPress();
  render();
  actions.get('Sooner').onPress();
  await settle();
  assert.deepEqual(pushes, [{ pathname: '/(tabs)/bills', params: { fromOverview: 'calendar', billDay: '2026-12-22' } }]);
  assert.deepEqual(focus, [['Sooner', 'group:read:bill-due:info']]);
  const updated = render();
  assert.match(updated, /1 unread alert/);
  assert.match(updated, /Unread · 1\[Later\]Read · 2Bill reminders2 alerts/);
  assert.doesNotMatch(updated, /\[Sooner\]|\[Earlier\]/);
  actions.get('Later').onPress();
  await settle();
  const { billAlert } = pushes[1].params;
  assert.equal(typeof billAlert, 'string');
  assert.deepEqual(pushes[1], { pathname: '/(tabs)/bills', params: { fromOverview: 'calendar', billAlert } });
  assert.doesNotMatch(JSON.stringify(pushes[1]), /private-schedule|2026-12-/);
  const scope = { userId: 'reader', householdId: 'home' };
  assert.deepEqual(billAlertHandoff.takeBillAlert(billAlert, scope), billTarget);
  assert.equal(billAlertHandoff.takeBillAlert(billAlert, scope), null);
});

test('a selected target focuses only after access is verified and does not steal focus on later visits', () => {
  const focused = [];
  const view = budgetView('BudgetIrregularTargets', {
    'react-native': {
      Text: pass, View: pass, Platform: { OS: 'web' },
      Pressable: ({ ref, children, accessibilityLabel }) => {
        if (ref) ref.current = { focus: () => focused.push(accessibilityLabel) };
        return children;
      },
    },
    '@tanstack/react-query': { useQuery: () => ({ isSuccess: true, data: [] }) },
    '@mintea/core': { ...budget, formatMoney, formatFullDate: (value) => value, formatMonthLabel: (value) => value,
      queryKeys: { budgetIrregularFunding: (reader, home) => [reader, home] },
      irregularBudgetTarget: (row) => ({
        startMonth: row.start_month, dueMonth: row.due_month, dueDate: row.due_date,
        targetCents: row.target_cents, openingCents: row.opening_cents,
      }),
    },
    './BudgetIrregularFunding': { BudgetIrregularDueDate: empty, BudgetIrregularFunding: empty },
    './budgetFundingLabel': { budgetFundingLabel },
  });
  const expense = { ...linkedTarget, start_month: '2026-12-01', target_cents: 1001, opening_cents: 100 };
  const other = { ...expense, id: 'other', category_id: 'other-category' };
  const props = {
    month: expense.due_month, today: '2026-12-21', targets: [other, expense], accessReady: true, householdId: 'home', userId: 'reader',
    categoryById: new Map([[expense.category_id, { name: 'Insurance' }], [other.category_id, { name: 'Other' }]]),
    eligibleIds: new Set([expense.category_id, other.category_id]), selectedTargetId: expense.id,
  };
  view.render(props);
  view.render({ ...props, accessReady: false });
  view.paint();
  assert.deepEqual(focused, []);
  view.render(props);
  view.paint();
  assert.equal(focused.length, 1);
  assert.match(focused[0], /^Insurance,/);
  view.render({ ...props, accessReady: false });
  view.render(props);
  view.paint();
  assert.equal(focused.length, 1);
});

const refillCheck = {
  id: 'check-one', target_cents: 1001, target_due_on: '2027-02-08', recorded_on: '2026-12-15', balance_cents: 400,
};

test('the private refill calculator applies entered cash, reviews dated set-asides, and closes without writes', () => {
  const view = fundingView();
  const drafts = [];
  const props = { ...fundingProps, history: [refillCheck], onDraftChange: (...change) => drafts.push(change) };
  const render = () => view.render(props);
  render();
  view.buttons.get('Plan a refill').onPress();
  render();
  const held = () => view.fields.get('Total currently set aside (USD)');
  assert.equal(held().value, '4.00');
  assert.equal(view.getDialog().focusTargetId, held().nativeID);
  held().onChangeText('3.50');
  view.fields.get('Additional cash available today (optional)').onChangeText('2.00');
  view.fields.get('Later monthly limit (optional)').onChangeText('2.00');
  render();

  view.buttons.get('Review refill').onPress();
  const review = render();
  assert.notEqual(view.getDialog().focusTargetId, undefined);
  assert.match(review, /Refill review.*\$6\.51 left/);
  assert.match(review, /Suggested today · 2026-12-15.*Set aside \$2\.00\./);
  assert.match(review, /Later set-asides.*2027-01-31.*\$2\.00.*2027-02-08.*\$2\.00/);
  assert.match(review, /\$0\.51 still needed by 2027-02-08/);
  assert.deepEqual(drafts, [['refill:target', true]]);
  assert.deepEqual(view.writes, []);

  view.buttons.get('Edit amounts').onPress();
  render();
  assert.equal(view.getDialog().focusTargetId, held().nativeID);
  assert.equal(held().value, '3.50');
  view.buttons.get('Review refill').onPress();
  render();
  view.buttons.get('Done').onPress();
  assert.doesNotMatch(render(), /Refill review/);
  assert.deepEqual(drafts, [['refill:target', true], ['refill:target', false]]);
  assert.deepEqual(view.writes, []);
});

test('refill reviews fail closed after a new check, edited target, day change or unavailable access', () => {
  const props = { ...fundingProps, history: [refillCheck] };
  const scenarios = [
    { history: [{ ...refillCheck, id: 'correction', balance_cents: 300 }] },
    { target: { ...props.target, due_date: '2027-02-10' } },
    { today: '2026-12-16' },
    { history: undefined, canSave: false },
    { canSave: false },
  ];
  for (const change of scenarios) {
    const view = fundingView();
    view.render(props);
    view.buttons.get('Plan a refill').onPress();
    view.render(props);
    view.buttons.get('Review refill').onPress();
    assert.match(view.render(props), /Refill review/);
    const result = view.render({ ...props, ...change });
    assert.doesNotMatch(result, /Refill review|Suggested today|Later set-asides/);
    if (change.history === undefined && 'history' in change) assert.equal(view.getDialog().visible, false);
    if (change.canSave === false) assert.equal(view.fields.has('Total currently set aside (USD)'), false);
    else {
      view.buttons.get('Start again').onPress();
      view.render({ ...props, ...change });
      const held = view.fields.get('Total currently set aside (USD)');
      assert.equal(held.value, change.history ? '3.00' : '');
    }
    assert.deepEqual(view.writes, []);
  }
});

test('a stale or missing check requires a current amount before reviewing a refill', () => {
  for (const history of [[], [{ ...refillCheck, recorded_on: '2026-12-14' }]]) {
    const view = fundingView();
    const props = { ...fundingProps, history };
    view.render(props);
    view.buttons.get('Plan a refill').onPress();
    view.render(props);
    const held = () => view.fields.get('Total currently set aside (USD)');
    assert.equal(held().value, '');
    view.buttons.get('Review refill').onPress();
    assert.doesNotMatch(view.render(props), /Refill review/);
    assert.match(held().error, /Enter a USD amount/);
    held().onChangeText('0');
    view.render(props);
    view.buttons.get('Review refill').onPress();
    assert.match(view.render(props), /Refill review/);
    assert.deepEqual(view.writes, []);
  }
});

test('a due-today calculator shows the immediate cash and shortfall without a later monthly option', () => {
  const view = fundingView();
  const today = fundingProps.target.due_date;
  const props = { ...fundingProps, today, history: [{ ...refillCheck, recorded_on: today, balance_cents: 900 }] };
  view.render(props);
  view.buttons.get('Plan a refill').onPress();
  view.render(props);
  assert.equal(view.fields.has('Later monthly limit (optional)'), false);
  view.fields.get('Additional cash available today (optional)').onChangeText('0.70');
  view.render(props);
  view.buttons.get('Review refill').onPress();
  const output = view.render(props);
  assert.match(output, /Suggested today · 2027-02-08.*Set aside \$0\.70\./);
  assert.match(output, /\$0\.31 still needed by 2027-02-08/);
  assert.doesNotMatch(output, /Later set-asides/);
  const expired = view.render({ ...props, today: '2027-02-09' });
  assert.match(expired, /deadline has passed/);
  assert.doesNotMatch(expired, /Suggested today|Later set-asides/);
  assert.deepEqual(view.writes, []);
});


test('the inline purchase preview compares draft amounts and hides them until the same month is verified', () => {
  const view = budgetView('BudgetTools', {
    '@mintea/core': { ...budget, formatMoney, isPlanningAmount },
  });
  const handoffs = [];
  const month = '2026-12-01';
  const props = {
    visible: true, expanded: true, onExpanded() {}, today: '2026-12-31',
    categories: [{ id: 'food', name: 'Groceries', group: 'Food' }],
    budget: {
      month, capCents: null, eligible: new Set(['food']), targets: [],
      plans: [{ category_id: 'food', month, bucket_type: 'flexible', planned_cents: 2_000 }],
      activity: [{ id: 'food', amountCents: 500 }],
    },
    unavailable: 'Reconnect to check this month’s budget.',
    onCheckCash: (amountCents) => handoffs.push(amountCents),
  };
  view.render(props);
  assert.equal(view.buttons.has('Check cash in Plan'), false);
  view.buttons.get('Compare budget').onPress();
  view.render(props);
  assert.match(view.fields.get('Purchase amount (USD)').error, /up to two decimal places/);
  view.fields.get('Purchase amount (USD)').onChangeText('7.25');
  view.buttons.get('Choose a category').onPress();
  view.render(props);
  view.fields.get('Find a category').onChangeText('none');
  assert.match(view.render(props), /No budget categories match/);
  view.fields.get('Find a category').onChangeText('Food');
  view.render(props);
  view.buttons.get('Groceries, Food').onPress();
  view.render(props);
  view.buttons.get('Compare budget').onPress();
  const comparison = view.render(props);
  assert.match(comparison, /Budget impact for Groceries/);
  assert.match(comparison, /\$15\.00 per day/);
  assert.match(comparison, /\$7\.75 per day/);
  view.dimensions.width = 320;
  const compact = view.render(props);
  assert.match(compact, /Flexible room\$7\.75 leftWas \$15\.00Daily room\$7\.75Was \$15\.00/);
  assert.doesNotMatch(compact, /per day/);
  const over = view.render({ ...props, budget: { ...props.budget, activity: [{ id: 'food', amountCents: 2100 }] } });
  assert.match(over, /Flexible room\$8\.25 overWas \$1\.00 over/);
  view.dimensions.width = 1280;
  view.render(props);
  view.buttons.get('Check cash in Plan').onPress();
  assert.deepEqual(handoffs, [725]);

  const paused = view.render({ ...props, budget: null });
  assert.match(paused, /Reconnect/);
  assert.doesNotMatch(paused, /Groceries|\$7\.75|Purchase amount/);
  assert.equal(view.buttons.has('Compare budget'), false);
  assert.equal(view.buttons.has('Check cash in Plan'), false);
  assert.equal(view.render({ ...props, visible: false }), '');
  assert.match(view.render(props), /\$7\.75 per day/);
  assert.equal(view.fields.get('Purchase amount (USD)').value, '7.25');

  assert.doesNotMatch(view.render({ ...props, categories: [] }), /Groceries|\$7\.75/);
});

test('the budget tools keep targets and savings available independently of the current-month preview', () => {
  const view = budgetView('BudgetTools', {
    '@mintea/core': { ...budget, formatMoney },
  });
  const actions = [];
  const props = {
    visible: false, expanded: false, categories: [], budget: null, today: '2026-12-31',
    onTargets: () => actions.push('targets'), onSavings: () => actions.push('savings'),
    onExpanded: (open) => actions.push(open),
  };
  view.render(props);
  assert.equal(view.buttons.has('Test a purchase'), false);
  view.buttons.get('Upcoming targets').onPress();
  view.buttons.get('Preview savings goals').onPress();
  view.render({ ...props, visible: true, categories: [{ id: 'food', name: 'Groceries', group: 'Food' }] });
  view.buttons.get('Test a purchase').onPress();
  assert.deepEqual(actions, ['targets', 'savings', true]);
});

test('the native purchase decimal keyboard closes when advancing to category selection', () => {
  const actions = [];
  const view = budgetView('BudgetTools', {
    '@mintea/core': { ...budget, formatMoney },
    'react-native': { Text: pass, View: pass, Pressable: pass, Platform: { OS: 'android' },
      Keyboard: { dismiss: () => actions.push('dismiss keyboard') }, useWindowDimensions: () => ({ width: 390, fontScale: 1 }) },
    '../../lib/formKeyboard': frenchKeyboard,
    '../../lib/useInlineFocus': {
      useInlineFocus: () => ({ target: (_, input) => input, request: (item) => actions.push(item) }),
      inlineEscape: () => ({}),
    },
  });
  const month = '2026-12-01';
  const props = {
    visible: true, expanded: true, onExpanded() {}, today: '2026-12-25',
    categories: [{ id: 'food', name: 'Groceries', group: 'Food' }],
    budget: { month, capCents: 2_000, eligible: new Set(['food']), targets: [], plans: [], activity: [] },
  };
  view.render(props);
  view.fields.get('Purchase amount (USD)').onChangeText('7,25');
  view.render(props);
  view.fields.get('Purchase amount (USD)').onSubmitEditing();
  assert.deepEqual(actions, ['dismiss keyboard', 'category']);
  assert.match(view.render(props), /Choose a budget category/);
});
