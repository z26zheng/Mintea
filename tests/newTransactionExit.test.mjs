import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import { QueryClient } from '@tanstack/react-query';

import * as activityRefresh from '../apps/mintea/lib/refreshRecordedActivity.ts';
import * as recordingOutcome from '../apps/mintea/lib/recordedActivityOutcome.ts';
import * as categoryImpact from '../apps/mintea/lib/categoryImpact.ts';
import * as exitHistory from '../apps/mintea/lib/transactionEditorExit.ts';
import * as webRecovery from '../apps/mintea/lib/webSignInRecovery.ts';
import * as accountDisambiguation from '../apps/mintea/lib/accountDisambiguation.ts';
import { accountAccessFingerprint, createTransferAccountSetup } from '../apps/mintea/lib/accountAccess.ts';
import * as formKeyboard from '../apps/mintea/lib/formKeyboard.ts';
import * as nativeTabIntent from '../apps/mintea/lib/nativeTabIntent.ts';
import { formatExactMoney } from '../packages/core/src/domain/money.ts';
import { formatFullDate, isValidIsoDate } from '../packages/core/src/domain/dates.ts';
import * as manualAccounts from '../packages/core/src/domain/manualAccounts.ts';
import { eligibleManualRuleAccount } from '../packages/core/src/domain/manualAccountRule.ts';
import * as tags from '../packages/core/src/domain/tags.ts';

function load(name, modules, browser, extra = '', timers = { setTimeout, clearTimeout }) {
  const source = readFileSync(new URL(`../apps/mintea/${name}`, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source + extra, {
    fileName: name, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  const exports = {};
  const resolve = (specifier) => {
    assert.ok(Object.hasOwn(modules, specifier), specifier);
    return modules[specifier];
  };
  new Function('require', 'exports', 'window', 'requestAnimationFrame', 'cancelAnimationFrame',
    'setTimeout', 'clearTimeout', outputText)(
    resolve, exports, browser, (callback) => { callback(); return 0; }, () => {}, timers.setTimeout, timers.clearTimeout,
  );
  return exports;
}

function draftScreen(os, { link = null, width = 390, fontScale = 1, locale, categoryGroups = [], bottomInset = 42,
  activityReturn, accountSetupReturn, accountUnavailable, entryKind, receiptUploadsEnabled = true } = {}) {
  const slots = [];
  const commands = [];
  const hardware = new Set();
  const timed = new Set();
  const layoutSlots = new Set();
  const timers = {
    setTimeout: (run) => { timed.add(run); return run; },
    clearTimeout: (run) => timed.delete(run),
  };
  const browser = new EventTarget();
  const removeListener = browser.removeEventListener.bind(browser);
  // Node's EventTarget does not remove captured listeners with the boolean overload.
  browser.removeEventListener = (type, listener, options) =>
    removeListener(type, listener, typeof options === 'boolean' ? { capture: options } : options);
  browser.location = new URL('http://example.test/transaction/new');
  browser.navigation = new EventTarget();
  browser.navigation.currentEntry = { index: 2 };
  browser.history = { go: (distance) => { assert.equal(removeGuard, null); commands.push(['history', distance]); } };
  let at = 0;
  let queue;
  let focused = true;
  let removeGuard = null;
  let backAvailable = true;
  let mutationOptions;
  let refresh = Promise.resolve();
  const refreshed = [];
  let reportingDay = '2026-12-21';
  let online = true;
  let blocksEarlierRecording = false;
  let sessionScope = {};
  const cache = new QueryClient();
  cache.invalidateQueries = ({ queryKey }) => { refreshed.push(queryKey); return refresh; };
  const requests = [];
  const persisted = [];
  const cleared = [];
  const captured = [];
  let stage = Promise.resolve();
  let capture = async () => {};
  const modalOpeners = [];
  const account = (id) => ({ id, household_id: 'household', owner_user_id: 'reader', name: id, currency: 'USD',
    visibility: 'private', type: 'depository', is_manual: true, current_balance_cents: 2500 });
  const accounts = [account('checking'), account('savings')];
  const catalog = { isSuccess: true, data: accounts };
  const categories = { isSuccess: true, data: categoryGroups };
  const profile = { isSuccess: true, data: { id: 'reader', household_id: 'household', timezone: 'UTC' } };
  const handoff = createTransferAccountSetup();
  const scene = {};
  let accessRevision = 0;
  const monitor = { getSnapshot: () => ({ revision: accessRevision, status: 'ready' }),
    verifiedScope: () => accountAccessFingerprint('reader', [
      { user_id: 'reader', household_id: 'household', role: 'owner' },
    ], catalog.data),
    verifyAfterReturn: async () => {},
  };
  const result = { status: 'idle', data: undefined, variables: undefined };
  const useState = (initial) => {
    const slot = at++;
    if (!(slot in slots)) slots[slot] = typeof initial === 'function' ? initial() : initial;
    return [slots[slot], (value) => { slots[slot] = typeof value === 'function' ? value(slots[slot]) : value; }];
  };
  const same = (previous, deps) => deps && previous.deps && deps.length === previous.deps.length &&
    deps.every((value, index) => Object.is(value, previous.deps[index]));
  const useEffect = (effect, deps) => {
    const slot = at++;
    const previous = slots[slot];
    if (previous && same(previous, deps)) return;
    queue.push(() => {
      previous?.cleanup?.();
      slots[slot] = { deps, cleanup: effect() };
    });
  };
  const useCallback = (callback, deps) => {
    const slot = at++;
    const previous = slots[slot];
    if (!previous || !same(previous, deps)) slots[slot] = { deps, callback };
    return slots[slot].callback;
  };
  const useLayoutEffect = (effect, deps) => {
    layoutSlots.add(at);
    useEffect(effect, deps);
  };
  const react = { useState, useEffect, useLayoutEffect, useCallback, useRef: (current) => useState(() => ({ current }))[0] };
  const node = (type, props, key) => ({ type, props, key });
  const navigation = { canGoBack: () => backAvailable,
    dispatch: (action) => { assert.equal(removeGuard, null); commands.push(['dispatch', action]); } };
  const expo = {
    useIsFocused: () => focused,
    useLocalSearchParams: () => ({ accountId: link, activityReturn, accountSetupReturn, accountUnavailable, entryKind }),
    usePathname: () => '/transaction/new',
    useNavigation: () => navigation,
    useRoute: () => ({ key: 'new-transaction' }),
    useRouter: () => ({ canGoBack: () => backAvailable,
      replace: (target) => { assert.equal(removeGuard, null); commands.push(['replace', target]); },
      dismissTo: (target) => { assert.equal(removeGuard, null); commands.push(['dismissTo', target]); },
      push: (target) => commands.push(['push', target]) }),
    useFocusEffect: (effect) => useEffect(() => focused ? effect() : undefined, [effect, focused]),
  };
  const rn = {
    Platform: { OS: os },
    View: 'View', Text: 'Text', ScrollView: 'ScrollView', Pressable: 'Pressable',
    AccessibilityInfo: { sendAccessibilityEvent: (target, event) => commands.push([event, target]) },
    Keyboard: { dismiss: () => commands.push(['keyboard']) },
    BackHandler: { addEventListener: (name, listener) => {
      assert.equal(name, 'hardwareBackPress');
      hardware.add(listener);
      return { remove: () => hardware.delete(listener) };
    } },
    useWindowDimensions: () => ({ width, fontScale }),
  };
  const common = { react, 'react/jsx-runtime': { jsx: node, jsxs: node, Fragment: 'Fragment' }, 'react-native': rn, 'expo-router': expo };
  const { useDraftExit } = load('components/useDraftExit.tsx', {
    ...common,
    'expo-router/react-navigation': {
      usePreventRemove: (blocked, callback) => useEffect(() => { removeGuard = blocked ? callback : null; }, [blocked, callback]),
    },
    '../lib/transactionEditorExit': { ...exitHistory,
      editorBrowserEntry: () => ({ href: browser.location.href, index: browser.navigation.currentEntry.index }) },
    '../lib/webSignInRecovery': webRecovery,
    '../lib/nativeTabIntent': nativeTabIntent,
    './LedgerActionDialog': { LedgerActionDialog: 'LedgerActionDialog' },
    './ui': { Button: 'Button' },
  }, browser, '', timers);
  const { default: NewTransactionRoute, NewTransaction } = load('app/transaction/new.tsx', {
    ...common,
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ left: 20, right: 10, bottom: bottomInset }) },
    '@expo/vector-icons/Ionicons': { __esModule: true, default: 'Icon' },
    '@tanstack/react-query': {
      onlineManager: { isOnline: () => online },
      useQuery: (query) => query.key === 'profile' ? profile : query.key === 'accounts' ? catalog
        : query.key === 'category-tree' ? categories : { data: [] },
      useQueryClient: () => cache,
      useMutation: (next) => {
        mutationOptions = next;
        return {
          isPending: result.status === 'pending', isSuccess: result.status === 'success', data: result.data, variables: result.variables,
          error: result.error,
          reset: () => { result.status = 'idle'; result.error = null; },
          mutate: (request) => { result.status = 'pending'; result.variables = request; requests.push(request); },
        };
      },
    },
    '@mintea/core': { ...manualAccounts, eligibleManualRuleAccount, formatExactMoney, formatFullDate, BUDGET_CURRENCY: 'USD', profileQuery: () => ({ key: 'profile' }),
      accountsQuery: () => ({ key: 'accounts' }), categoryTreeQuery: () => ({ key: 'category-tree' }), tagsQuery: () => [], isValidIsoDate,
      captureManualTransaction: async (_client, input, signal) => {
        captured.push(input);
        return capture(input, signal);
      } },
    '../../lib/useReportingDate': { useReportingDate: () => reportingDay },
    '../../lib/auth': { useAuth: () => ({ client: {}, queryViewer: 'reader', sessionScope }) },
    '../../lib/accountAccessBoundary': { useTransferAccountSetup: () => ({ handoff, scene, monitor, revision: accessRevision }) },
    '../../lib/refreshRecordedActivity': activityRefresh,
    '../../lib/recordedActivityOutcome': recordingOutcome,
    '../../lib/categoryImpact': categoryImpact,
    '../../lib/manualRecording': { manualRecordingScope: () => 'reader:household:session', manualRecordingStore: {
      remember(scope, requestId) { persisted.push([scope, requestId]); return stage; },
      async forget(scope, requestId) { cleared.push([scope, requestId]); },
    } },
    '../../lib/requestDeadline': load('lib/requestDeadline.ts', {}, browser, '', timers),
    '../../lib/accountDisambiguation': accountDisambiguation,
    '../../lib/useAccountDisambiguation': { useAccountDisambiguation: (accounts, viewerId, householdId) =>
      accountDisambiguation.distinguishAccounts(accounts ?? [], new Map(), { viewerId, householdId }) },
    '../../lib/receiptFile': { canUseReceiptFiles: true },
    '../../lib/receiptAvailability': { receiptUploadsEnabled },
    '../../lib/breakpoints': { BREAKPOINTS: { lg: 1024 } },
    '../../lib/formKeyboard': { ...formKeyboard, decimalFormAmount: (amount) => formKeyboard.decimalFormAmount(amount, locale) },
    '../../lib/routeModal': { useReplaceRouteModal: () => expo.useRouter().replace, useRouteModal: () => (href, opener, fallback) => {
      modalOpeners.push({ opener, fallback });
      expo.useRouter().push(href);
    } },
    '../../lib/useDismiss': { useDismiss: () => () => { assert.equal(removeGuard, null); commands.push(['dismiss']); } },
    '../../lib/useMotionAllowed': { useMotionAllowed: () => false },
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../../components/AccountPicker': { AccountPicker: 'AccountPicker' },
    '../../components/BillDateInput': { BillDateInput: 'BillDateInput' },
    '../../components/CategoryPicker': { CategoryPicker: 'CategoryPicker' },
    '../../components/ManualRecordingCheck': { ManualRecordingReview: 'ManualRecordingReview',
      useManualRecordingCheck: (householdId) => ({ householdId, blocksEntry: blocksEarlierRecording }) },
    '../../components/RequireAuth': { RequireAuth: 'RequireAuth' },
    '../../components/SaveSummary': { SaveSummary: 'SaveSummary' },
    '../../components/TagChip': { TagList: 'TagList' },
    '../../components/TagPicker': { TagPicker: 'TagPicker' },
    '../../components/ui': Object.fromEntries(['Button','Card','ErrorNotice','Field','ModalHeader','Screen','SegmentedControl'].map((name) => [name, name])),
    '../../components/TransactionAmount': { TransactionAmount: 'TransactionAmount' },
    '../../components/TransactionFormHeader': { TransactionFormHeader: 'Header' },
    '../../components/useDraftExit': { useDraftExit },
    '../../components/overview/MonthlyCards': { LeafContours: 'LeafContours' },
  }, browser, '\nexport { NewTransaction };', timers);

  function render(attachRefs) {
    at = 0;
    queue = [];
    const tree = NewTransaction();
    const nodes = [];
    function walk(element) {
      if (Array.isArray(element)) return element.forEach(walk);
      if (!element?.props) return;
      nodes.push(element);
      walk(element.props.children);
    }
    walk(tree);
    const get = (type, label) => nodes.find((node) => (node.type === type || node.type.name === type)
      && (label === undefined || (typeof label === 'function' ? label(node.props) : node.props.label === label)
        || (node.type === 'Pressable' && [].concat(node.props.children).some((child) => child?.props?.children === label))))?.props;
    get.position = (props) => nodes.findIndex((node) => node.props === props);
    attachRefs?.(get);
    queue.forEach((effect) => effect());
    return get;
  }

  let pickerComponent;
  let tagRequest;
  function renderTagPicker(writeTag) {
    const tagPicker = render()('TagPicker');
    pickerComponent ??= load('components/TagPicker.tsx', {
      ...common,
      react: { ...react, useMemo: (callback) => callback() },
      'react-native': { ...rn, ActivityIndicator: 'ActivityIndicator', TextInput: 'TextInput' },
      '@expo/vector-icons/Ionicons': { __esModule: true, default: 'Icon' },
      '@mintea/core': { ...tags, profileQuery: () => ({ key: 'profile' }), tagsQuery: () => ({ key: 'tags' }), createTag: writeTag },
      '@tanstack/react-query': {
        useQuery: ({ key }) => key === 'profile' ? profile : { isSuccess: true, data: [] },
        useQueryClient: () => cache,
        useMutation: (options) => ({
          isPending: tagRequest !== undefined,
          mutate(input) {
            tagRequest = options.mutationFn(input).then((tag) => {
              options.onSuccess(tag, input);
              options.onSettled(tag, null, input);
            }, (error) => {
              options.onError(error, input);
              options.onSettled(undefined, error, input);
            }).finally(() => { tagRequest = undefined; });
          },
        }),
      },
      '../lib/auth': { useAuth: () => {
        const reader = sessionScope;
        return { client: {}, queryViewer: 'reader', sessionScope, isCurrentSession: () => reader === sessionScope };
      } },
      '../lib/requestDeadline': load('lib/requestDeadline.ts', {}, browser, '', timers),
      '../lib/theme': { useTheme: () => ({ colors: {} }) },
      './PickerModal': { PickerModal: 'PickerModal', usePickerReturnFocus: () => () => {} },
    }, browser).TagPicker;
    queue = [];
    const tree = pickerComponent(tagPicker);
    queue.forEach((effect) => effect());
    const items = [];
    function walk(element) {
      if (Array.isArray(element)) return element.forEach(walk);
      if (!element?.props) return;
      items.push(element);
      walk(element.props.children);
    }
    walk(tree);
    return (type, predicate = () => true) => items.find((item) => item.type === type && predicate(item.props))?.props;
  }
  return {
    render, renderTagPicker, waitForTag: () => tagRequest, commands, requests, catalog, profile, categories, modalOpeners, handoff, persisted, cleared, captured,
    expectAccountSetupOutcome() {
      const setup = { token: accountSetupReturn, accountId: link,
        scope: { viewerId: 'reader', householdId: profile.data.household_id, revision: accessRevision, sessionScope } };
      recordingOutcome.activityAccountSetups.set(monitor, setup);
      return setup;
    },
    expectRecordingOutcome() {
      cache.setQueryData(recordingOutcome.recordedActivityKey(activityReturn), {
        viewerId: 'reader', householdId: profile.data.household_id, revision: accessRevision, sessionScope,
      });
    },
    recordingOutcome: () => cache.getQueryData(recordingOutcome.recordedActivityKey(activityReturn))?.entry,
    recordingCompletedAt: () => cache.getQueryData(recordingOutcome.recordedActivityKey(activityReturn))?.completedAt,
    waitForStage(promise) { stage = promise; },
    captureWith(run) { capture = run; },
    dispatchCapture() { return mutationOptions.mutationFn(result.variables); },
    retireSetup() { handoff.clear(scene); },
    resetMutation() { Object.assign(result, { status: 'idle', error: undefined, variables: undefined, data: undefined }); },
    rotateAccess() {
      for (const prior of slots) prior?.cleanup?.();
      slots.length = 0;
      accessRevision++;
    },
    setReportingDay(value) { reportingDay = value; },
    setOnline(value) { online = value; },
    setEntryKind(value) { entryKind = value; },
    blockEarlierRecording(value) { blocksEarlierRecording = value; },
    changeSession() { sessionScope = {}; },
    renderRoute() { at = 0; return NewTransactionRoute(); },
    suspendLayout() {
      for (const slot of layoutSlots) {
        slots[slot]?.cleanup?.();
        delete slots[slot];
      }
    },
    expireTimers() {
      for (const run of [...timed]) {
        timed.delete(run);
        run();
      }
    },
    get guarded() { return Boolean(removeGuard); },
    focus(value) { focused = value; },
    remove(action) {
      if (!removeGuard) { commands.push(['dispatch', action]); return; }
      removeGuard({ data: { action } });
    },
    back() {
      backAvailable = false;
      return [...hardware].some((handle) => handle());
    },
    escape() {
      browser.dispatchEvent(Object.assign(new Event('keyup', { cancelable: true }), { key: 'Escape' }));
    },
    saveShortcut() {
      browser.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: 'Enter', ctrlKey: true }));
    },
    browserBack() {
      return browser.navigation.dispatchEvent(Object.assign(new Event('navigate', { cancelable: true }), {
        destination: { index: 1, sameDocument: true }, navigationType: 'traverse',
      }));
    },
    refreshed,
    pauseRefresh(promise) { refresh = promise; },
    failed(error) {
      mutationOptions.onError(error, result.variables);
      mutationOptions.onSettled();
      result.error = error;
      result.status = 'error';
    },
    async saved() {
      const transaction = { transaction_id: 'saved-transaction' };
      await mutationOptions.onSuccess(transaction, result.variables);
      mutationOptions.onSettled();
      result.data = transaction;
      result.status = 'success';
    },
  };
}

test('an explicit entry mode and a single eligible account start clean', () => {
  for (const [os, entryKind] of [['web', 'income'], ['ios', 'refund'], ['android', 'transfer']]) {
    const screen = draftScreen(os, { entryKind });
    screen.catalog.data = [screen.catalog.data[0]];
    let form = screen.render();
    const accountLabel = entryKind === 'transfer' ? 'From account' : 'Account';
    assert.equal(form('SegmentedControl').value, entryKind);
    assert.equal(form('PickerField', accountLabel).value, 'checking');
    assert.equal(Boolean(form('PickerField', 'Original expense category (required)')), entryKind === 'refund');
    assert.equal(Boolean(form('PickerField', 'To account')), entryKind === 'transfer');
    assert.equal(screen.guarded, false);
    assert.deepEqual(screen.requests, []);

    form('SegmentedControl').onChange('expense');
    form = screen.render();
    assert.equal(screen.guarded, true);
    form('SegmentedControl').onChange(entryKind);
    form = screen.render();
    assert.equal(screen.guarded, false);

    form('Field', 'Amount (USD)').onChangeText('12.34');
    form = screen.render();
    assert.equal(screen.guarded, true);
    form('Field', 'Amount (USD)').onChangeText('');
    form = screen.render();
    assert.equal(screen.guarded, false);
    form('Header').onClose();
    assert.deepEqual(screen.commands.at(-1), ['dismiss']);
    assert.deepEqual(screen.requests, []);
  }
});

test('entry kind accepts only a single supported value and route changes never replace an open draft', () => {
  for (const entryKind of [undefined, '', 'Income', 'transfer income', '42', ['income'], ['refund', 'transfer']]) {
    const screen = draftScreen('web', { entryKind });
    assert.equal(screen.render()('SegmentedControl').value, 'expense');
    assert.equal(screen.guarded, false);
    assert.deepEqual(screen.requests, []);
  }
  const screen = draftScreen('web', { entryKind: 'income' });
  screen.render()('Field', 'Description').onChangeText('Paycheck');
  screen.setEntryKind('refund');
  const form = screen.render();
  assert.equal(form('SegmentedControl').value, 'income');
  assert.equal(form('Field', 'Description').value, 'Paycheck');
  assert.equal(screen.guarded, true);
  assert.deepEqual(screen.requests, []);
});

test('a direct transfer leaves a suggested source clean and preserves its scope once edited', () => {
  const screen = draftScreen('web', { entryKind: 'transfer' });
  const [checking, savings] = screen.catalog.data;
  screen.catalog.data = [checking];
  screen.render()('PickerField', 'From account').onPress();
  const picker = screen.render()('AccountPicker');
  assert.equal(picker.selectedId, checking.id);
  picker.onSelect(checking);
  picker.onClose();
  let form = screen.render();
  assert.equal(screen.guarded, false);
  form('Field', 'Amount (USD)').onChangeText('12.34');
  form = screen.render();
  assert.equal(screen.guarded, true);

  for (const available of [savings, { ...checking, currency: 'CAD' }]) {
    screen.catalog.data = [available];
    form = screen.render();
    assert.equal(form('PickerField', 'From account').value, 'Choose an account');
    assert.match(form('PickerField', 'From account').error, /changed or is unavailable/);
    assert.equal(form('Header').disabled, true);
    form('Header').onSave();
  }
  assert.deepEqual(screen.requests, []);
});

const validationSummary = (get) => get('Text', (props) => props.accessible && props.accessibilityRole === 'header' && props.ref);

test('each rejected Record focuses the first specific error on web and native without writing a draft', () => {
  for (const os of ['web', 'ios', 'android']) {
    const screen = draftScreen(os, { width: 320, fontScale: 2 });
    const events = [];
    let get = screen.render();
    get('ScrollView').ref.current = { scrollTo: (options) => events.push(options) };
    const render = () => screen.render((form) => {
      const summary = validationSummary(form);
      if (summary) summary.ref.current = { message: summary.children, focus: () => events.push(summary.children) };
    });
    const focused = () => os === 'web' ? events.filter((event) => typeof event === 'string')
      : screen.commands.filter(([event]) => event === 'focus').map(([, target]) => target.message);
    const submit = (message) => {
      get('Header').onSave();
      get = render();
      assert.equal(validationSummary(get).children, message);
      assert.equal(validationSummary(get).tabIndex, os === 'web' ? -1 : undefined);
      assert.equal(focused().at(-1), message);
      assert.deepEqual(screen.requests, []);
    };

    submit('Choose an account.');
    get('PickerField', 'Account').onPress();
    const picker = screen.render()('AccountPicker');
    picker.onSelect(screen.catalog.data[0]);
    picker.onClose();
    get = render();
    assert.deepEqual(focused(), ['Choose an account.']);

    const amountError = 'Enter a positive amount with up to two decimal places.';
    submit(amountError);
    assert.equal(get('Field', 'Amount (USD)').error, amountError);
    submit(amountError);
    assert.deepEqual(focused().slice(-2), [amountError, amountError]);

    get('Field', 'Amount (USD)').onChangeText('12.34');
    get('BillDateInput').onChange('2026-02-30');
    get = render();
    assert.equal(focused().at(-1), amountError);
    submit('Enter a calendar date in 1900 or later.');
    get('BillDateInput').onChange('2026-12-20');
    get = render();
    submit('Enter a description.');

    get('Field', 'Description').onChangeText('Lunch');
    get = render();
    assert.equal(validationSummary(get), undefined);
    get('Header').onSave();
    assert.equal(screen.requests.length, 1);
    assert.equal(screen.requests[0].input.amountCents, 1234);
    assert.deepEqual(events.filter((event) => typeof event !== 'string'), Array.from({ length: 5 }, () => ({ y: 0, animated: false })));
  }
});

test('direct activity entry offers a usable next step only after confirming the ledger and profile', () => {
  const screen = draftScreen('android');
  const [checking] = screen.catalog.data;
  for (const rows of [[], [{ ...checking, type: 'real_estate' }], [{ ...checking, currency: 'JPY' }], [{ ...checking, is_hidden: true }]]) {
    screen.catalog.data = rows;
    const get = screen.render();
    assert.equal(get('Field'), undefined);
    assert.equal(get('Header'), undefined);
    assert.equal(get('ModalHeader').title, 'Add activity');
    assert.equal(!!get('Button', 'Review accounts'), !!rows[0]?.is_hidden);
    get('Button', 'Add manual account').onPress();
    assert.deepEqual(screen.commands.at(-1), ['push', '/account/new']);
  }
  for (const query of [screen.catalog, screen.profile]) {
    for (const key of ['isError', 'isPaused', 'isFetching']) {
      query[key] = true;
      const get = screen.render();
      assert.equal(get('Button', 'Add manual account'), undefined);
      assert.equal(!!get('ErrorNotice'), key !== 'isFetching');
      delete query[key];
    }
  }
  screen.profile.data.id = 'previous';
  assert.ok(screen.render()('ErrorNotice'));
  assert.equal(screen.guarded, false);
});

test('Transfer can open manual account setup and retain its draft when the account form is canceled', async () => {
  for (const os of ['android', 'web']) {
    const screen = draftScreen(os);
    const [checking, savings] = screen.catalog.data;
    let get = screen.render();
    assert.equal(get('Button', 'Add manual account'), undefined);
    get('SegmentedControl').onChange('transfer');
    get = screen.render();
    assert.equal(get('Button', 'Add manual account').variant, 'ghost');

    get('PickerField', 'From account').onPress();
    get = screen.render();
    assert.equal(get('AccountPicker').subtitle, 'Choose the account money came from');
    assert.equal(get('Button', 'Add manual account').disabled, true);
    get('Button', 'Add manual account').onPress();
    assert.equal(screen.modalOpeners.length, 0);
    get('AccountPicker').onSelect(checking);
    get('AccountPicker').onClose();

    screen.render()('PickerField', 'To account').onPress();
    get = screen.render();
    assert.equal(get('AccountPicker').subtitle, 'Choose the account money went to');
    get('AccountPicker').onSelect(savings);
    get('AccountPicker').onClose();
    screen.render()('Field', 'Amount (USD)').onChangeText('45.60');

    get = screen.render();
    const trigger = {};
    const fallback = {};
    get('Button', 'Add manual account').ref.current = trigger;
    get('PickerField', 'From account').buttonRef.current = fallback;
    get('Button', 'Add manual account').onPress();
    const [operation, route] = screen.commands.at(-1);
    assert.equal(operation, 'push');
    assert.equal(route.pathname, '/account/new');
    assert.ok(route.params.transferSetup);
    if (os === 'android') assert.deepEqual(screen.commands.at(-2), ['keyboard']);
    assert.equal(screen.modalOpeners[0].opener, trigger);
    assert.equal(screen.modalOpeners[0].fallback(), fallback);
    assert.equal(screen.guarded, true);
    assert.equal(screen.requests.length, 0);

    screen.focus(false);
    screen.render();
    screen.focus(true);
    screen.render();
    await new Promise((resolve) => setImmediate(resolve));
    get = screen.render();
    assert.equal(get('PickerField', 'From account').value, 'checking');
    assert.equal(get('PickerField', 'To account').value, 'savings');
    assert.equal(get('Field', 'Amount (USD)').value, '45.60');
    assert.equal(screen.requests.length, 0);

    get('PickerField', 'To account').onPress();
    get = screen.render();
    assert.deepEqual(get('AccountPicker').accounts, [savings]);
    get('AccountPicker').onSelect(savings);
    get('AccountPicker').onClose();
    screen.render()('Header').onSave();
    assert.equal(screen.requests[0].input.accountId, 'checking');
    assert.equal(screen.requests[0].input.destinationAccountId, 'savings');
    assert.equal(screen.requests[0].input.amountCents, 4560);
  }
});

test('returning after a transfer setup disappears always releases editing and Close', async () => {
  for (const os of ['ios', 'android', 'web']) {
    const screen = draftScreen(os, { link: 'checking' });
    screen.catalog.data = [screen.catalog.data[0]];
    screen.render()('SegmentedControl').onChange('transfer');
    screen.render()('Field', 'Amount (USD)').onChangeText('45.60');
    screen.render()('Button', 'Add manual account').onPress();
    screen.focus(false);
    assert.equal(screen.render()('Header').locked, true);
    screen.retireSetup();
    screen.focus(true);
    screen.render();
    await new Promise((resolve) => setImmediate(resolve));
    const get = screen.render();
    assert.equal(get('Header').locked, false);
    assert.equal(get('Header').disabled, true);
    assert.equal(get('Field', 'Amount (USD)').editable, true);
    assert.equal(get('Field', 'Amount (USD)').value, '45.60');
    get('Header').onClose();
    assert.equal(screen.render()('LedgerActionDialog').visible, true);
    assert.deepEqual(screen.requests, []);
  }
});

test('an exact new Family destination survives a direct transfer access remount and updates the audience before recording', async () => {
  const screen = draftScreen('web', { link: 'checking', entryKind: 'transfer' });
  const [checking, savings] = screen.catalog.data;
  screen.catalog.data = [{ ...checking, currency: 'CAD' },
    { ...checking, id: 'euro-checking', name: 'Euro checking', currency: 'EUR' },
    { ...savings, id: 'euro-savings', name: 'Euro savings', currency: 'EUR' }];
  assert.equal(screen.render()('PickerField', 'From account').value, checking.name);
  assert.equal(screen.render()('Header').disabled, true);
  screen.render()('Field', 'Amount (CAD)').onChangeText('12.37');
  screen.render()('Field', 'Description (optional)').onChangeText('Pocket money');
  screen.render()('BillDateInput').onChange('2026-12-15');
  screen.render()('Pressable', 'Add tags or memo').onPress();
  screen.render()('Field', 'Memo (optional)').onChangeText('Add to the holiday envelope');

  screen.render()('Button', 'Add manual account').onPress();
  const { transferSetup } = screen.commands.at(-1)[1].params;
  screen.focus(false);
  screen.render();
  screen.handoff.confirm(transferSetup, 'reader', 'household', savings.id);
  screen.catalog.data = [...screen.catalog.data, { ...savings, currency: 'CAD', visibility: 'family' }];
  screen.rotateAccess();
  screen.render();
  screen.focus(true);
  screen.render();
  await new Promise((resolve) => setImmediate(resolve));

  let get = screen.render();
  assert.equal(get('SegmentedControl').value, 'transfer');
  assert.equal(get('Field', 'Amount (CAD)').value, '12.37');
  assert.equal(get('PickerField', 'From account').value, checking.name);
  assert.equal(get('Field', 'Description (optional)').value, 'Pocket money');
  assert.equal(get('Field', 'Description (optional)').description, undefined);
  assert.equal(get('BillDateInput').value, '2026-12-15');
  assert.equal(get('Field', 'Memo (optional)').value, 'Add to the holiday envelope');
  assert.equal(screen.requests.length, 0);

  assert.equal(get('PickerField', 'To account').value, 'Choose a destination');
  get('PickerField', 'To account').onPress();
  get = screen.render();
  assert.deepEqual(get('AccountPicker').accounts, [screen.catalog.data.at(-1)]);
  assert.equal(screen.requests.length, 0);
  get('AccountPicker').onSelect(screen.catalog.data.at(-1));
  get('AccountPicker').onClose();
  screen.catalog.isFetching = true;
  assert.equal(screen.render()('Field', 'Description (optional)').description, undefined);
  screen.catalog.isFetching = false;
  const audience = screen.render()('Field', 'Description (optional)').description;
  assert.match(audience, /^The incoming entry in savings is shared\./);
  assert.match(audience, /private account’s name and balance stay private unless/);
  screen.render()('Header').onSave();
  const { input } = screen.requests[0];
  assert.equal(input.accountId, checking.id);
  assert.equal(input.destinationAccountId, savings.id);
  assert.equal(input.currency, 'CAD');
  assert.equal(input.amountCents, 1237);
});

test('transfer audience describes the entries that Family can see without exposing private labels', () => {
  const cases = [
    ['private', 'private', undefined],
    ['family', 'private', 'The outgoing entry in Travel is shared.'],
    ['private', 'family', 'The incoming entry in Wallet is shared.'],
    ['family', 'family', 'The outgoing entry in Travel and the incoming entry in Wallet are shared.'],
  ];
  for (const [from, to, expected] of cases) {
    const screen = draftScreen('web', { link: 'checking' });
    const [checking, savings] = screen.catalog.data;
    screen.catalog.data = [{ ...checking, name: 'Travel', visibility: from }, { ...savings, name: 'Wallet', visibility: to }];
    screen.render()('SegmentedControl').onChange('transfer');
    const get = screen.render();
    assert.equal(Boolean(get('Field', 'Description (optional)').description), from === 'family');
    get('PickerField', 'To account').onPress();
    const picker = screen.render()('AccountPicker');
    picker.onSelect(screen.catalog.data[1]);
    picker.onClose();

    const audience = screen.render()('Field', 'Description (optional)').description;
    if (!expected) {
      assert.equal(audience, undefined);
      continue;
    }
    assert.ok(audience.startsWith(expected));
    assert.match(audience, /Family members with access can see the account, amount, date, and any description, memo, or tags you add/);
    if (from !== to) {
      assert.match(audience, /private account’s name and balance stay private unless you include them/);
      assert.ok(!audience.includes(from === 'private' ? 'Travel' : 'Wallet'));
    } else {
      assert.doesNotMatch(audience, /private account/);
    }
  }
});

test('a changed transfer audience refreshes the notice and keeps the draft ready for review', async () => {
  for (const retry of [false, true]) {
    const screen = draftScreen('web', { link: 'checking' });
    screen.render()('SegmentedControl').onChange('transfer');
    screen.render()('PickerField', 'To account').onPress();
    const picker = screen.render()('AccountPicker');
    picker.onSelect(screen.catalog.data[1]);
    picker.onClose();
    screen.render()('Field', 'Amount (USD)').onChangeText('10.00');
    screen.render()('Field', 'Description (optional)').onChangeText('Personal note');
    const scrolls = [];
    const draft = screen.render();
    draft('ScrollView').ref.current = { scrollTo: (position) => scrolls.push(position) };
    draft('Header').onSave();
    const original = screen.requests[0].input;
    assert.equal(original.accountVisibility, 'private');
    assert.equal(original.destinationVisibility, 'private');
    await screen.dispatchCapture();
    if (retry) {
      screen.failed(new Error('Connection lost'));
      screen.render()('Button', 'Retry recording').onPress();
      assert.deepEqual(screen.requests[1].input, original);
    }
    screen.failed(Object.assign(new Error('Account sharing changed.'), { code: 'MT409' }));
    assert.ok(screen.refreshed.some(([key]) => key === 'accounts'));
    assert.deepEqual(screen.cleared, screen.persisted);
    screen.catalog.isFetching = true;
    let get = screen.render();
    assert.equal(get('Header').disabled, true);
    assert.equal(get('Button', 'Retry recording'), undefined);
    assert.equal(get('Field', 'Description (optional)').description, undefined);
    assert.equal(scrolls.at(-1)?.y, 0);
    screen.catalog.data[1] = { ...screen.catalog.data[1], visibility: 'family' };
    screen.catalog.isFetching = false;
    get = screen.render();
    assert.equal(get('Field', 'Description (optional)').value, 'Personal note');
    assert.match(get('Field', 'Description (optional)').description, /incoming entry in savings is shared/);
    assert.match(get('ErrorNotice').message, /Nothing was recorded.*incoming entry in savings is shared/);
    assert.equal(screen.requests.length, retry ? 2 : 1);
    get('Header').onSave();
    const updated = screen.requests.at(-1).input;
    assert.notEqual(updated.requestId, original.requestId);
    assert.equal(updated.destinationVisibility, 'family');
    assert.equal(updated.accountVisibility, 'private');
  }
});

test('rejected activity survives its own sharing refresh, with no automatic retry after the form remounts', async () => {
  for (const kind of ['transfer', 'expense', 'income', 'refund']) {
    const category = { id: 'refund-cat', name: 'Supplies', group_id: 'expense', system_key: null };
    const screen = draftScreen('web', { link: 'checking', categoryGroups: [{ id: 'expense', type: 'expense', categories: [category] }] });
    const transfer = kind === 'transfer';
    const label = transfer ? 'Description (optional)' : 'Description';
    screen.render()('SegmentedControl').onChange(kind);
    if (transfer) {
      screen.render()('PickerField', 'To account').onPress();
      const picker = screen.render()('AccountPicker');
      picker.onSelect(screen.catalog.data[1]);
      picker.onClose();
    }
    if (kind === 'refund') {
      screen.render()('PickerField', 'Original expense category (required)').onPress();
      const picker = screen.render()('CategoryPicker');
      picker.onSelect(category);
      picker.onClose();
    }
    screen.render()('Field', 'Amount (USD)').onChangeText('31.71');
    screen.render()('Field', label).onChangeText('Personal description');
    screen.render()('Pressable', 'Add tags or memo').onPress();
    screen.render()('Field', 'Memo (optional)').onChangeText('Keep the note');
    screen.render()('Header').onSave();
    assert.equal(screen.requests.length, 1, kind);
    screen.failed(Object.assign(new Error('Account sharing changed.'), { code: 'MT409' }));
    const index = transfer ? 1 : 0;
    screen.catalog.data[index] = { ...screen.catalog.data[index], visibility: 'family' };
    screen.rotateAccess();
    // An access change replaces the query client and all mutation state too.
    screen.resetMutation();
    screen.render();
    await new Promise((resolve) => setImmediate(resolve));
    const get = screen.render();
    assert.equal(get('SegmentedControl').value, kind);
    assert.equal(get('Field', label).value, 'Personal description');
    assert.equal(get('Field', 'Memo (optional)').value, 'Keep the note');
    assert.equal(get('Field', 'Amount (USD)').value, '31.71');
    assert.match(get('ErrorNotice').message, /Nothing was recorded.*Family members with access/);
    assert.equal(screen.requests.length, 1);
    get('Header').onSave();
    assert.equal(screen.requests.length, 2);
    assert.notEqual(screen.requests[1].input.requestId, screen.requests[0].input.requestId);
    assert.equal(screen.requests[1].input[transfer ? 'destinationVisibility' : 'accountVisibility'], 'family');
    if (kind === 'refund') assert.equal(screen.requests[1].input.categoryId, category.id);
  }
});

test('a rejected draft cannot follow a replacement login, different account access or later cache change', () => {
  for (const change of ['session', 'unrelated', 'removed', 'owner', 'link', 'currency', 'later']) {
    const screen = draftScreen('android', { link: 'checking' });
    screen.render()('Field', 'Amount (USD)').onChangeText('12.50');
    screen.render()('Field', 'Description').onChangeText('Do not restore');
    screen.render()('Header').onSave();
    screen.failed(Object.assign(new Error('Account sharing changed.'), { code: 'MT409' }));
    const [source, other] = screen.catalog.data;
    screen.catalog.data[0] = { ...source, visibility: 'family' };
    if (change === 'session') screen.changeSession();
    if (change === 'unrelated') screen.catalog.data[1] = { ...other, visibility: 'family' };
    if (change === 'removed') screen.catalog.data.pop();
    if (change === 'owner') screen.catalog.data[0].owner_user_id = 'partner';
    if (change === 'link') screen.catalog.data[0].plaid_item_id = 'new-link';
    if (change === 'currency') screen.catalog.data[0].currency = 'CAD';
    if (change === 'later') screen.rotateAccess();
    screen.rotateAccess();
    screen.resetMutation();
    screen.render();
    const get = screen.render();
    assert.notEqual(get('Field', 'Description')?.value, 'Do not restore', change);
    assert.equal(screen.requests.length, 1);
  }
});

test('ordinary recordings name the Family audience only when recording into a Family account', () => {
  const screen = draftScreen('ios', { link: 'checking' });
  assert.equal(screen.render()('Field', 'Description').description, undefined);
  screen.catalog.data[0] = { ...screen.catalog.data[0], visibility: 'family' };
  const audience = screen.render()('Field', 'Description').description;
  assert.match(audience, /^The entry in checking is shared\./);
  assert.match(audience, /account, amount, date, category, and any description, memo, or tags you add/);
});

test('a sharing change during account setup invalidates the old transfer draft and audience', async () => {
  const screen = draftScreen('web', { link: 'checking' });
  const [checking, savings] = screen.catalog.data;
  screen.catalog.data = [{ ...checking, visibility: 'family' }];
  screen.render()('SegmentedControl').onChange('transfer');
  screen.render()('Field', 'Description (optional)').onChangeText('Old transfer draft');
  assert.match(screen.render()('Field', 'Description (optional)').description, /checking is shared/);
  screen.render()('Button', 'Add manual account').onPress();
  const { transferSetup } = screen.commands.at(-1)[1].params;
  screen.focus(false);
  screen.render();
  screen.handoff.confirm(transferSetup, 'reader', 'household', savings.id);
  screen.catalog.data = [checking, savings];
  screen.rotateAccess();
  screen.focus(true);
  screen.render();
  await new Promise((resolve) => setImmediate(resolve));

  const get = screen.render();
  assert.equal(get('SegmentedControl').value, 'expense');
  assert.equal(get('Field', 'Description').value, '');
  assert.equal(get('Field', 'Description').description, undefined);
  assert.deepEqual(screen.requests, []);
});

test('a wrong-currency addition keeps the original source and blocks recording', async () => {
  const screen = draftScreen('ios', { link: 'checking' });
  const [checking, savings] = screen.catalog.data;
  screen.catalog.data = [checking];
  screen.render()('SegmentedControl').onChange('transfer');
  screen.render()('Field', 'Amount (USD)').onChangeText('12');
  screen.render()('Button', 'Add manual account').onPress();
  const { transferSetup } = screen.commands.at(-1)[1].params;
  screen.focus(false);
  screen.render();
  screen.handoff.confirm(transferSetup, 'reader', 'household', savings.id);
  screen.catalog.data = [checking, { ...savings, currency: 'EUR' }];
  screen.rotateAccess();
  screen.focus(true);
  screen.render();
  await new Promise((resolve) => setImmediate(resolve));

  const get = screen.render();
  assert.equal(get('PickerField', 'From account').value, checking.name);
  assert.equal(get('PickerField', 'To account').disabled, true);
  assert.equal(get('Field', 'Amount (USD)').value, '12');
  assert.ok(get('Button', 'Add manual account'));
  get('Header').onSave();
  assert.deepEqual(screen.requests, []);
});

test('a hidden transfer source cannot turn a USD amount into a CAD expense', () => {
  const screen = draftScreen('web', { link: 'checking' });
  const [checking, savings] = screen.catalog.data;
  const canadian = { ...savings, id: 'canadian', name: 'Canadian', currency: 'CAD' };
  screen.catalog.data.push(canadian);
  screen.render()('SegmentedControl').onChange('transfer');
  screen.render()('Field', 'Amount (USD)').onChangeText('37.21');
  screen.render()('Field', 'Description (optional)').onChangeText('Train fare');
  screen.catalog.data = [{ ...checking, is_hidden: true }, savings, canadian];
  screen.render()('SegmentedControl').onChange('expense');
  screen.render()('PickerField', 'Account').onPress();
  const picker = screen.render()('AccountPicker');
  picker.onSelect(canadian);
  picker.onClose();
  const form = screen.render();
  assert.equal(form('Field', 'Description').value, 'Train fare');
  assert.equal(form('Field', 'Amount (CAD)').value, '');
  form('Header').onSave();
  assert.deepEqual(screen.requests, []);
  form('Field', 'Amount (CAD)').onChangeText('51.19');
  screen.render()('Header').onSave();
  assert.equal(screen.requests.length, 1);
  assert.equal(screen.requests[0].input.amountCents, 5119);
  assert.equal(screen.requests[0].input.currency, 'CAD');
});

test('a transfer never reuses its amount in a changed source currency', () => {
  const screen = draftScreen('web', { link: 'checking' });
  screen.render()('SegmentedControl').onChange('transfer');
  screen.render()('Field', 'Amount (USD)').onChangeText('12');
  screen.catalog.data = screen.catalog.data.map((account) => ({ ...account, currency: 'EUR' }));
  let get = screen.render();
  assert.match(get('PickerField', 'From account').error, /changed or is unavailable/);
  assert.equal(get('Header').disabled, true);
  get('Header').onSave();
  assert.deepEqual(screen.requests, []);
  get('PickerField', 'From account').onPress();
  get = screen.render();
  get('AccountPicker').onSelect(screen.catalog.data[0]);
  get('AccountPicker').onClose();
  assert.equal(screen.render()('Field', 'Amount (EUR)').value, '');
});

test('a purchase keeps its amount for a same-currency account and clears it for a different currency', () => {
  const screen = draftScreen('web', { link: 'checking' });
  const [, savings] = screen.catalog.data;
  const canadian = { ...savings, id: 'canadian', name: 'Canadian', currency: 'CAD' };
  screen.catalog.data.push(canadian);
  fillRecording(screen);
  const select = (account) => {
    screen.render()('PickerField', 'Account').onPress();
    const picker = screen.render()('AccountPicker');
    picker.onSelect(account);
    picker.onClose();
    return screen.render();
  };
  assert.equal(select(savings)('Field', 'Amount (USD)').value, '12.50');
  let form = select(canadian);
  assert.equal(form('Field', 'Amount (CAD)').value, '');
  assert.equal(form('Field', 'Description').value, 'Coffee');
  assert.ok(form('Text', (props) => props.accessibilityLiveRegion === 'polite' && [].concat(props.children).includes('CAD')));
  form('Header').onSave();
  assert.deepEqual(screen.requests, []);
  form('Field', 'Amount (CAD)').onChangeText('17');
  form = screen.render();
  form('Header').onSave();
  assert.equal(screen.requests[0].input.currency, 'CAD');
  assert.equal(screen.requests[0].input.amountCents, 1700);
});

test('an ordinary amount keeps its original currency when the suggested account disappears', () => {
  const screen = draftScreen('web');
  const [checking, savings] = screen.catalog.data;
  screen.catalog.data = [checking];
  fillRecording(screen);
  const replacement = { ...savings, currency: 'EUR' };
  screen.catalog.data = [replacement];
  let form = screen.render();
  assert.equal(form('PickerField', 'Account').value, 'Choose an account');
  assert.equal(form('Field', 'Amount').value, '12.50');
  form('PickerField', 'Account').onPress();
  const picker = screen.render()('AccountPicker');
  picker.onSelect(replacement);
  picker.onClose();
  form = screen.render();
  assert.equal(form('Field', 'Amount (EUR)').value, '');
  form('Header').onSave();
  assert.deepEqual(screen.requests, []);
});

test('returning from Transfer preserves the connected account of a purchase draft', () => {
  const screen = draftScreen('web', { link: 'checking' });
  const [checking, savings] = screen.catalog.data;
  screen.catalog.data = [{ ...checking, is_manual: false, plaid_item_id: 'bank' }, savings];
  let form = fillRecording(screen);
  form('SegmentedControl').onChange('transfer');
  form = screen.render();
  assert.equal(form('PickerField', 'From account').value, 'Choose an account');
  form('SegmentedControl').onChange('expense');
  form = screen.render();
  assert.equal(form('PickerField', 'Account').value, 'checking');
  assert.equal(form('Field', 'Amount (USD)').value, '12.50');
  assert.equal(form('Field', 'Description').value, 'Coffee');
  form('Header').onSave();
  assert.equal(screen.requests[0].input.accountId, checking.id);
  assert.equal(screen.requests[0].input.amountCents, 1250);
});

test('returning from Transfer does not record a purchase in the previously suggested account', () => {
  const screen = draftScreen('ios');
  const [checking, savings] = screen.catalog.data;
  screen.catalog.data = [savings];
  let form = fillRecording(screen);
  assert.equal(form('PickerField', 'Account').value, 'savings');

  const connected = { ...checking, is_manual: false, plaid_item_id: 'bank' };
  screen.catalog.data = [savings, connected];
  screen.render()('PickerField', 'Account').onPress();
  const picker = screen.render()('AccountPicker');
  picker.onSelect(connected);
  picker.onClose();
  screen.render()('SegmentedControl').onChange('transfer');
  screen.render()('SegmentedControl').onChange('expense');
  screen.render()('Header').onSave();
  assert.equal(screen.requests[0].input.accountId, checking.id);
});

function pickDraftAccount(screen, field, account) {
  screen.render()('PickerField', field).onPress();
  const picker = screen.render()('AccountPicker');
  assert.ok(picker.accounts.some(({ id }) => id === account.id));
  picker.onSelect(account);
  picker.onClose();
  return screen.render();
}

test('toggling to Expense and back keeps the chosen same-currency transfer source and destination', () => {
  for (const changePurchaseAccount of [false, true]) {
    const screen = draftScreen('web', { link: 'checking' });
    const [checking, savings] = screen.catalog.data;
    const wallet = { ...savings, id: 'wallet', name: 'Wallet' };
    const extra = { ...checking, id: 'extra', name: 'Other checking' };
    screen.catalog.data.push(wallet, extra);
    screen.render()('SegmentedControl').onChange('transfer');
    pickDraftAccount(screen, 'From account', savings);
    pickDraftAccount(screen, 'To account', wallet)('Field', 'Amount (USD)').onChangeText('24.75');
    screen.render()('SegmentedControl').onChange('expense');
    const purchase = changePurchaseAccount ? pickDraftAccount(screen, 'Account', extra) : screen.render();
    assert.equal(purchase('PickerField', 'Account').value, changePurchaseAccount ? extra.name : checking.name);

    purchase('SegmentedControl').onChange('transfer');
    const transfer = screen.render();
    assert.equal(transfer('PickerField', 'From account').value, savings.name);
    assert.equal(transfer('PickerField', 'To account').value, wallet.name);
    assert.equal(transfer('Field', 'Amount (USD)').value, '24.75');
    transfer('Header').onSave();
    assert.equal(screen.requests.length, 1);
    const { accountId, destinationAccountId, currency, amountCents } = screen.requests[0].input;
    assert.deepEqual([accountId, destinationAccountId, currency, amountCents], [savings.id, wallet.id, 'USD', 2475]);
  }
});

test('returning to Transfer requires a new source choice if the retained source is unavailable or changes currency', () => {
  for (const change of [{ is_hidden: true }, { id: 'replacement' }, { currency: 'CAD' }]) {
    const screen = draftScreen('web', { link: 'checking' });
    const [checking, savings] = screen.catalog.data;
    const wallet = { ...savings, id: 'wallet', name: 'Wallet' };
    screen.catalog.data.push(wallet);
    screen.render()('SegmentedControl').onChange('transfer');
    pickDraftAccount(screen, 'From account', savings);
    pickDraftAccount(screen, 'To account', wallet)('Field', 'Amount (USD)').onChangeText('12');
    screen.render()('SegmentedControl').onChange('expense');
    screen.catalog.data = [checking, { ...savings, ...change }, wallet];
    screen.render()('SegmentedControl').onChange('transfer');
    const unavailable = screen.render();
    assert.match(unavailable('PickerField', 'From account').error, /changed or is unavailable/);
    assert.equal(unavailable('PickerField', 'To account').disabled, true);
    assert.equal(unavailable('Header').disabled, true);
    unavailable('Header').onSave();
    assert.deepEqual(screen.requests, []);
  }
});

test('an unavailable transfer source cannot clear a purchase amount in a different currency', () => {
  for (const change of [{ is_hidden: true }, { id: 'new' }, { currency: 'EUR' },
    { is_manual: false, plaid_item_id: 'connected' }]) {
    const screen = draftScreen('web', { link: 'checking' });
    const [checking, savings] = screen.catalog.data;
    const purchase = { ...checking, currency: 'CAD' };
    screen.catalog.data = [purchase, savings];
    screen.render()('SegmentedControl').onChange('transfer');
    pickDraftAccount(screen, 'From account', savings)('SegmentedControl').onChange('expense');
    screen.render()('Field', 'Amount (CAD)').onChangeText('38.25');
    screen.render()('Field', 'Description').onChangeText('Pet supplies');
    screen.catalog.data = [purchase, { ...savings, ...change }];
    screen.render()('SegmentedControl').onChange('transfer');
    const unavailable = screen.render();
    assert.equal(unavailable('Header').disabled, true);
    unavailable('Header').onSave();
    assert.deepEqual(screen.requests, []);
    unavailable('SegmentedControl').onChange('expense');
    assert.equal(screen.render()('Field', 'Amount (CAD)').value, '38.25');
    screen.render()('Header').onSave();
    assert.equal(screen.requests.length, 1);
    const { amountCents, currency, accountId } = screen.requests[0].input;
    assert.deepEqual([amountCents, currency, accountId], [3825, 'CAD', purchase.id]);
  }
});

test('adding another account with a stale transfer source keeps the amount tied to the purchase currency', async () => {
  const screen = draftScreen('web', { link: 'checking' });
  const [checking, savings] = screen.catalog.data;
  const purchase = { ...checking, currency: 'CAD' };
  screen.catalog.data = [purchase, savings];
  screen.render()('SegmentedControl').onChange('transfer');
  pickDraftAccount(screen, 'From account', savings)('SegmentedControl').onChange('expense');
  screen.render()('Field', 'Amount (CAD)').onChangeText('38.25');
  screen.catalog.data = [purchase, { ...savings, is_hidden: true }];
  screen.render()('SegmentedControl').onChange('transfer');
  screen.render()('Button', 'Add manual account').onPress();
  const { transferSetup } = screen.commands.at(-1)[1].params;
  screen.focus(false);
  screen.render();
  screen.handoff.confirm(transferSetup, 'reader', 'household', 'added');
  screen.catalog.data.push({ ...savings, id: 'added', name: 'Wallet' });
  screen.rotateAccess();
  screen.render();
  screen.focus(true);
  screen.render();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(screen.render()('Header').disabled, true);
  screen.render()('SegmentedControl').onChange('expense');
  assert.equal(screen.render()('Field', 'Amount (CAD)').value, '38.25');
  screen.render()('SegmentedControl').onChange('transfer');
  pickDraftAccount(screen, 'From account', screen.catalog.data.at(-1));
  assert.equal(screen.render()('Field', 'Amount (USD)').value, '');
  assert.deepEqual(screen.requests, []);
});

test('returning to a transfer in another currency clears the amount entered as an expense', () => {
  const screen = draftScreen('web', { link: 'checking' });
  const [checking, savings] = screen.catalog.data;
  const canadian = { ...savings, currency: 'CAD' };
  const wallet = { ...canadian, id: 'wallet', name: 'Wallet' };
  screen.catalog.data = [checking, canadian, wallet];
  screen.render()('SegmentedControl').onChange('transfer');
  pickDraftAccount(screen, 'From account', canadian);
  pickDraftAccount(screen, 'To account', wallet)('Field', 'Amount (CAD)').onChangeText('10');
  screen.render()('SegmentedControl').onChange('expense');
  const purchase = screen.render();
  assert.equal(purchase('Field', 'Amount (USD)').value, '');
  purchase('Field', 'Amount (USD)').onChangeText('54.11');
  screen.render()('SegmentedControl').onChange('transfer');
  const transfer = screen.render();
  assert.equal(transfer('PickerField', 'From account').value, canadian.name);
  assert.equal(transfer('PickerField', 'To account').value, wallet.name);
  assert.equal(transfer('Field', 'Amount (CAD)').value, '');
  transfer('Header').onSave();
  assert.deepEqual(screen.requests, []);
  transfer('SegmentedControl').onChange('expense');
  assert.equal(screen.render()('Field', 'Amount (USD)').value, '', 'the old expense amount was cleared, not merely hidden');
});

test('explicit transfer choices still guard closing the form after switching to Expense', () => {
  for (const [field, index] of [['From account', 0], ['To account', 1]]) {
    const screen = draftScreen('web', { link: 'checking' });
    screen.render()('SegmentedControl').onChange('transfer');
    pickDraftAccount(screen, field, screen.catalog.data[index])('SegmentedControl').onChange('expense');
    screen.render();
    assert.equal(screen.guarded, true, field);
    assert.deepEqual(screen.requests, []);
  }
});

test('a transfer amount in another currency is cleared on returning to the purchase account', () => {
  const screen = draftScreen('web', { link: 'checking' });
  const [checking, savings] = screen.catalog.data;
  screen.catalog.data = [checking, { ...savings, currency: 'CAD' }];
  fillRecording(screen)('SegmentedControl').onChange('transfer');
  screen.render()('PickerField', 'From account').onPress();
  const picker = screen.render()('AccountPicker');
  picker.onSelect(screen.catalog.data[1]);
  picker.onClose();
  assert.equal(screen.render()('Field', 'Amount (CAD)').value, '');
  screen.render()('Field', 'Amount (CAD)').onChangeText('24.75');
  screen.render()('SegmentedControl').onChange('expense');
  const form = screen.render();
  assert.equal(form('PickerField', 'Account').value, 'checking');
  assert.equal(form('Field', 'Amount (USD)').value, '');
  form('Header').onSave();
  assert.deepEqual(screen.requests, []);
});

test('creating a transfer destination keeps the chosen purchase account through the editor remount', async () => {
  const screen = draftScreen('web', { link: 'checking' });
  const [checking, savings] = screen.catalog.data;
  fillRecording(screen)('PickerField', 'Account').onPress();
  let picker = screen.render()('AccountPicker');
  picker.onSelect(savings);
  picker.onClose();

  screen.render()('SegmentedControl').onChange('transfer');
  screen.render()('PickerField', 'From account').onPress();
  picker = screen.render()('AccountPicker');
  picker.onSelect(checking);
  picker.onClose();
  screen.render()('Button', 'Add manual account').onPress();
  const { transferSetup } = screen.commands.at(-1)[1].params;
  screen.focus(false);
  screen.render();
  const added = { ...savings, id: 'envelope', name: 'Envelope' };
  screen.handoff.confirm(transferSetup, 'reader', 'household', added.id);
  screen.catalog.data = [checking, savings, added];
  screen.rotateAccess();
  screen.focus(true);
  screen.render();
  await new Promise((resolve) => setImmediate(resolve));

  const transfer = screen.render();
  assert.equal(transfer('PickerField', 'From account').value, 'checking');
  transfer('SegmentedControl').onChange('expense');
  const purchase = screen.render();
  assert.equal(purchase('PickerField', 'Account').value, 'savings');
  purchase('Header').onSave();
  assert.equal(screen.requests[0].input.accountId, savings.id);
});

test('visiting Transfer from a clean purchase form keeps its suggested account clean', () => {
  const screen = draftScreen('web');
  screen.catalog.data = screen.catalog.data.slice(0, 1);
  let form = screen.render();
  assert.equal(form('PickerField', 'Account').value, 'checking');
  assert.equal(screen.guarded, false);
  form('SegmentedControl').onChange('transfer');
  form = screen.render();
  assert.equal(form('PickerField', 'From account').value, 'checking');
  form('SegmentedControl').onChange('expense');
  form = screen.render();
  assert.equal(form('PickerField', 'Account').value, 'checking');
  assert.equal(screen.guarded, false);
});

test('a selected transfer destination must still belong to this reader and be available when saving', () => {
  for (const change of [
    { currency: 'EUR' }, { is_hidden: true }, { deleted_at: '2026-12-20' }, { id: 'replacement' },
    { owner_user_id: 'partner', visibility: 'family' }, { household_id: 'another-household' },
  ]) {
    const screen = draftScreen('web', { link: 'checking' });
    const [source, destination] = screen.catalog.data;
    screen.render()('SegmentedControl').onChange('transfer');
    screen.render()('Field', 'Amount (USD)').onChangeText('15');
    screen.render()('PickerField', 'To account').onPress();
    const picker = screen.render()('AccountPicker');
    picker.onSelect(destination);
    picker.onClose();
    assert.equal(screen.render()('Header').disabled, false);

    screen.render()('SegmentedControl').onChange('expense');
    screen.catalog.data = [source, { ...destination, ...change }];
    screen.render()('SegmentedControl').onChange('transfer');
    const get = screen.render();
    assert.equal(get('Header').disabled, true);
    get('Header').onSave();
    assert.deepEqual(screen.requests, []);
  }
});

test('the destination retains its account label when a transfer excludes the source', () => {
  const screen = draftScreen('web');
  const [source, destination] = screen.catalog.data;
  screen.catalog.data = [source, { ...destination, name: source.name }];
  screen.render()('SegmentedControl').onChange('transfer');
  screen.render()('PickerField', 'From account').onPress();
  let picker = screen.render()('AccountPicker');
  picker.onSelect(screen.catalog.data[0]);
  picker.onClose();

  screen.render()('PickerField', 'To account').onPress();
  picker = screen.render()('AccountPicker');
  assert.deepEqual(picker.accounts.map(({ id }) => id), [destination.id]);
  const qualifier = picker.qualifiers.get(destination.id);
  assert.match(qualifier, /^Account [12]$/);
  picker.onSelect(picker.accounts[0]);
  picker.onClose();
  const get = screen.render();
  assert.equal(get('PickerField', 'To account').value, `${source.name} · ${qualifier}`);
  assert.notEqual(get('PickerField', 'From account').value, get('PickerField', 'To account').value);
});

test('an edited activity draft keeps its reporting date through a year rollover and profile retry', () => {
  const screen = draftScreen('ios', { link: 'checking' });
  screen.setReportingDay('2026-12-31');
  const form = screen.render();
  form('Field', 'Amount (USD)').onChangeText('12.34');
  form('Field', 'Description').onChangeText('Last purchase of the year');
  assert.equal(screen.render()('BillDateInput').value, '2026-12-31');

  screen.setReportingDay('2027-01-01');
  Object.assign(screen.profile, { isSuccess: false, isError: true });
  const unavailable = screen.render();
  assert.equal(unavailable('BillDateInput').value, '2026-12-31');
  unavailable('Header').onSave();
  assert.equal(screen.requests.length, 0);

  Object.assign(screen.profile, { isSuccess: true, isError: false });
  screen.render()('Header').onSave();
  assert.equal(screen.requests[0].input.date, '2026-12-31');
});

test('an unavailable account requires a choice even when the catalog has only one eligible account', () => {
  for (const params of [{ accountUnavailable: '1' }, { link: 'checking' }]) {
    const screen = draftScreen('web', params);
    const savings = screen.catalog.data[1];
    screen.catalog.data = [savings];

    let form = screen.render();
    assert.equal(form('PickerField', 'Account').value, 'Choose an account');
    assert.match(form('PickerField', 'Account').error, /no longer available/);
    form('Field', 'Amount').onChangeText('12.34');
    form('Field', 'Description').onChangeText('Coffee');
    form = screen.render();
    form('Header').onSave();
    assert.deepEqual(screen.requests, []);

    form('PickerField', 'Account').onPress();
    form = screen.render();
    const picker = form('AccountPicker');
    assert.deepEqual(picker.accounts, [savings]);
    assert.equal(picker.selectedId, null);
    picker.onSelect(savings);
    picker.onClose();
    screen.render()('Header').onSave();
    assert.equal(screen.requests.length, 1);
    assert.equal(screen.requests[0].input.accountId, savings.id);
    assert.equal(screen.requests[0].input.amountCents, 1234);
  }
});

test('changing the last eligible account does not silently retarget or erase a draft', () => {
  const screen = draftScreen('web');
  const [checking, savings] = screen.catalog.data;
  screen.catalog.data = [checking];
  const form = screen.render();
  assert.equal(form('PickerField', 'Account').value, 'checking');
  form('Field', 'Amount (USD)').onChangeText('12.34');
  form('Field', 'Description').onChangeText('Coffee');
  screen.catalog.data = [];
  let get = screen.render();
  assert.equal(get('Header').disabled, true);
  assert.equal(get('Field', 'Description').value, 'Coffee');
  assert.ok(get('Button', 'Add manual account'));
  assert.ok(screen.guarded);
  screen.catalog.data = [savings];
  get = screen.render();
  get('Header').onSave();
  assert.equal(screen.requests.length, 0);
  assert.match(get('PickerField', 'Account').error, /no longer available/);
  get('AccountPicker').onSelect(savings);
  screen.render()('Header').onSave();
  assert.equal(screen.requests[0].input.accountId, 'savings');
  assert.equal(screen.requests[0].input.amountCents, 1234);
});

test('iOS modal exit confirms a changed date and replays the original gesture only after dismissal', () => {
  const screen = draftScreen('ios', { link: 'checking' });
  let get = screen.render();
  assert.equal(screen.guarded, false, 'a prefilled account is clean');
  get('BillDateInput').onChange('');
  screen.render();
  assert.equal(screen.guarded, true, 'clearing the default date creates a draft');
  const gesture = { type: 'POP', target: 'root-stack' };
  screen.remove(gesture);
  get = screen.render();
  assert.equal(get('Header').locked, true);
  get('Button', 'Keep editing').onPress();
  get = screen.render();
  assert.equal(get('BillDateInput').value, '');
  assert.equal(screen.guarded, true);
  screen.remove(gesture);
  screen.render()('Button', 'Discard changes').onPress();
  const dialog = screen.render()('LedgerActionDialog');
  assert.equal(dialog.visible, false);
  assert.ok(!screen.commands.some(([type]) => type === 'dispatch'));
  dialog.onDismiss();
  screen.render();
  assert.deepEqual(screen.commands.at(-1), ['dispatch', gesture]);
});

test('an interrupted iOS discard dismissal returns to the guarded draft and offers the decision again', () => {
  const screen = draftScreen('ios', { link: 'checking' });
  screen.render()('Field', 'Description').onChangeText('Still here');
  screen.render();
  const action = { type: 'POP', target: 'root-stack' };
  screen.remove(action);
  screen.render()('Button', 'Discard changes').onPress();
  const interrupted = screen.render()('LedgerActionDialog');
  assert.equal(interrupted.visible, false);

  screen.expireTimers();
  const recovered = screen.render();
  assert.equal(recovered('LedgerActionDialog').visible, true);
  assert.equal(recovered('Field', 'Description').value, 'Still here');
  interrupted.onDismiss();
  assert.equal(screen.render()('LedgerActionDialog').visible, true);
  assert.equal(screen.guarded, true);
  assert.ok(!screen.commands.some(([type]) => type === 'dispatch'));

  screen.render()('Button', 'Discard changes').onPress();
  const second = screen.render()('LedgerActionDialog');
  assert.equal(second.visible, false);
  interrupted.onDismiss();
  screen.render();
  assert.equal(screen.guarded, true, 'a late callback cannot complete the new dismissal');
  assert.ok(!screen.commands.some(([type]) => type === 'dispatch'));
  second.onDismiss();
  screen.render();
  assert.deepEqual(screen.commands.filter(([type]) => type === 'dispatch'), [['dispatch', action]]);
});

test('a discarded iOS draft cannot leave on a callback from a suspended window', () => {
  const screen = draftScreen('ios', { link: 'checking' });
  screen.render()('Field', 'Description').onChangeText('Still here');
  screen.render();
  screen.remove({ type: 'POP', target: 'root-stack' });
  screen.render()('Button', 'Discard changes').onPress();
  const closing = screen.render()('LedgerActionDialog');
  assert.equal(closing.visible, false);

  screen.suspendLayout();
  closing.onDismiss();
  const restored = screen.render();
  assert.equal(restored('LedgerActionDialog')?.visible, true);
  assert.equal(restored('Field', 'Description').value, 'Still here');
  assert.equal(screen.guarded, true);
  assert.ok(!screen.commands.some(([type]) => type === 'dispatch'));
});

test('native widget tab dismissals keep an unsaved amount until the user confirms the intended route', () => {
  for (const os of ['android', 'ios']) {
    const screen = draftScreen(os);
    screen.render()('Field', 'Amount').onChangeText('18.42');
    screen.render();
    assert.equal(screen.guarded, true);
    const openTab = (name) => ({ type: 'POP_TO', target: 'root', payload: { name: '(tabs)', params: { screen: name } } });
    screen.remove(openTab('transactions'));
    screen.render()('Button', 'Keep editing').onPress();
    assert.equal(screen.render()('Field', 'Amount').value, '18.42');
    assert.equal(screen.guarded, true);
    assert.ok(!screen.commands.some(([type]) => type === 'dispatch'));
    const bills = openTab('bills');
    screen.remove(bills);
    screen.render()('Button', 'Discard changes').onPress();
    if (os === 'ios') screen.render()('LedgerActionDialog').onDismiss();
    screen.render();
    assert.deepEqual(screen.commands.filter(([type]) => type === 'dispatch'), [['dispatch', bills]]);
    assert.equal(screen.requests.length, 0);
  }
});

test('Android keeps a nested picker above the draft and confirms Back when it is the root route', () => {
  const screen = draftScreen('android');
  let get = screen.render();
  get('PickerField', 'Account').onPress();
  get = screen.render();
  assert.equal(get('AccountPicker').visible, true);
  assert.equal(screen.guarded, true);
  screen.remove({ type: 'POP' });
  get = screen.render();
  assert.equal(get('LedgerActionDialog'), undefined);
  get('AccountPicker').onSelect({ id: 'checking' });
  get('AccountPicker').onClose();
  screen.render();
  assert.equal(screen.guarded, true, 'a chosen account is part of the draft');
  assert.equal(screen.back(), true);
  screen.render()('Button', 'Discard changes').onPress();
  screen.render();
  assert.deepEqual(screen.commands.at(-1), ['dismiss']);
});

test('web Escape leaves nested pickers alone and confirmed Back replays the intercepted history step', () => {
  const screen = draftScreen('web', { link: 'checking' });
  let get = screen.render();
  get('Field', 'Description').onChangeText('Coffee');
  get = screen.render();
  get('PickerField', 'Category (optional)').onPress();
  get = screen.render();
  screen.escape();
  get = screen.render();
  assert.equal(get('LedgerActionDialog'), undefined);
  get('CategoryPicker').onClose();
  screen.render();
  assert.equal(screen.browserBack(), false);
  screen.render()('Button', 'Keep editing').onPress();
  assert.equal(screen.render()('Field', 'Description').value, 'Coffee');
  screen.escape();
  assert.equal(screen.render()('LedgerActionDialog').visible, true);
  screen.render()('Button', 'Keep editing').onPress();
  screen.render();
  assert.equal(screen.browserBack(), false);
  screen.render()('Button', 'Discard changes').onPress();
  screen.render();
  assert.deepEqual(screen.commands.at(-1), ['history', -1]);
});

test('a held build saves the manual transaction and leaves out the attachment shortcut', async () => {
  const screen = draftScreen('ios', { link: 'checking', receiptUploadsEnabled: false });
  const form = fillRecording(screen);
  assert.equal(form('Button', 'Record and add receipt'), undefined);
  form('Header').onSave();
  assert.equal(screen.requests.length, 1);
  assert.equal(screen.requests[0].openReceipt, false);
  await screen.saved();
  screen.render();
  assert.ok(!screen.commands.some(([type]) => type === 'replace'));
});

test('record and add receipt is exclusive and hands off while the ledger refresh is still pending', async () => {
  const screen = draftScreen('ios', { link: 'checking', activityReturn: 'origin' });
  screen.expectRecordingOutcome();
  let get = screen.render();
  get('Field', 'Amount (USD)').onChangeText('12.50');
  get('Field', 'Description').onChangeText('Coffee');
  get = screen.render();
  get('Button', 'Record and add receipt').onPress();
  get('Header').onSave();
  get('Header').onClose();
  get = screen.render();
  assert.equal(screen.requests.length, 1);
  assert.equal(screen.requests[0].openReceipt, true);
  assert.equal(screen.requests[0].input.amountCents, 1250);
  assert.equal(get('Header').busy, true);
  screen.remove({ type: 'POP' });
  assert.equal(screen.render()('LedgerActionDialog'), undefined);
  const refresh = Promise.withResolvers();
  screen.pauseRefresh(refresh.promise);
  screen.focus(false);
  const finished = screen.saved();
  assert.equal(await Promise.race([finished.then(() => 'committed'), new Promise((resolve) => setImmediate(resolve, 'waiting'))]), 'committed');
  screen.render();
  assert.equal(screen.guarded, false);
  assert.ok(!screen.commands.some(([type]) => type === 'replace'));
  screen.focus(true);
  screen.render();
  screen.render();
  assert.deepEqual(screen.commands.filter(([type]) => type === 'replace'), [
    ['replace', { pathname: '/transaction/[id]', params: { id: 'saved-transaction', focus: 'add-receipt' } }],
  ]);
  assert.deepEqual(screen.recordingOutcome(), { id: 'saved-transaction', accountId: 'checking' });
  refresh.resolve();
});

test('Record returns once to the originating list with the exact entry and its save time', async (t) => {
  const screen = draftScreen('web', { link: 'checking', activityReturn: 'origin' });
  screen.expectRecordingOutcome();
  fillRecording(screen)('Header').onSave();
  const refresh = Promise.withResolvers();
  screen.pauseRefresh(refresh.promise);
  screen.focus(false);
  const now = Date.now();
  const clock = t.mock.method(Date, 'now', () => now);
  await screen.saved();
  screen.render();
  assert.equal(screen.recordingOutcome(), undefined);
  assert.equal(screen.guarded, false);

  clock.mock.mockImplementation(() => now + 100);
  screen.focus(true);
  screen.render();
  screen.render();
  assert.deepEqual(screen.recordingOutcome(), { id: 'saved-transaction', accountId: 'checking' });
  assert.equal(screen.recordingCompletedAt(), now);
  assert.deepEqual(screen.commands.filter(([type]) => type !== 'keyboard'), [['dismiss']]);
  refresh.resolve();
});

test('the first saved transaction keeps its confirmation and carries its receipt back to Activity', async () => {
  const screen = draftScreen('web', { link: 'checking', accountSetupReturn: 'first-purchase' });
  const setup = screen.expectAccountSetupOutcome();
  fillRecording(screen)('Header').onSave();
  await screen.saved();
  const saved = screen.render();
  assert.equal(saved('ModalHeader').title, 'Transaction recorded');
  assert.deepEqual(setup.recorded?.entry, { id: 'saved-transaction', accountId: 'checking' });
  assert.ok(!screen.commands.some(([type]) => type === 'dismiss'));
  saved('Button', 'Done').onPress();
  assert.deepEqual(screen.commands.at(-1), ['dismiss']);
});

test('adding a receipt to the first recorded income leaves the exact entry for Activity', async () => {
  const screen = draftScreen('android', { link: 'checking', accountSetupReturn: 'first-deposit', entryKind: 'income' });
  const setup = screen.expectAccountSetupOutcome();
  const draft = fillRecording(screen);
  draft('Field', 'Description').onChangeText('Paycheck');
  screen.render()('Button', 'Record and add receipt').onPress();
  const [request] = screen.requests;
  assert.equal(request.input.kind, 'income');
  assert.equal(request.input.categoryId, undefined);

  await screen.saved();
  screen.render();
  screen.render();
  assert.deepEqual(setup.recorded?.entry, { id: 'saved-transaction', accountId: 'checking' });
  assert.deepEqual(screen.commands.filter(([type]) => type !== 'keyboard'), [
    ['replace', { pathname: '/transaction/[id]', params: { id: 'saved-transaction', focus: 'add-receipt' } }],
  ]);
});

test('a recorded transfer returns its source entry and is identified as a transfer', async () => {
  const screen = draftScreen('ios', { link: 'checking', activityReturn: 'origin' });
  screen.expectRecordingOutcome();
  screen.render()('SegmentedControl').onChange('transfer');
  screen.render()('PickerField', 'To account').onPress();
  const picker = screen.render()('AccountPicker');
  picker.onSelect(screen.catalog.data[1]);
  picker.onClose();
  screen.render()('Field', 'Amount (USD)').onChangeText('25');
  const get = screen.render();
  assert.equal(get('Button', 'Record and add receipt'), undefined);
  get('Header').onSave();
  assert.equal(screen.requests[0].input.destinationAccountId, 'savings');
  await screen.saved();
  screen.render();
  assert.deepEqual(screen.recordingOutcome(), { id: 'saved-transaction', accountId: 'checking', destinationAccountId: 'savings' });
  assert.deepEqual(screen.commands.filter(([type]) => type !== 'keyboard'), [['dismiss']]);
});

test('recording without a live originating list offers Done or the exact saved entry', async () => {
  const screen = draftScreen('web', { link: 'checking', activityReturn: 'expired' });
  fillRecording(screen)('Header').onSave();
  await screen.saved();
  const get = screen.render();
  assert.equal(get('ModalHeader').title, 'Transaction recorded');
  const summary = get('SaveSummary');
  assert.equal(summary.title, 'Coffee');
  assert.equal(summary.label, 'Expense');
  assert.equal(summary.amount, '-$12.50');
  assert.deepEqual(summary.details, [['Account', 'checking'], ['Date', 'December 21, 2026']]);
  assert.match(summary.note, /leaves your balance unchanged. Balances are updated separately/);
  assert.equal(get('Field', 'Description'), undefined);
  assert.equal(get('LedgerActionDialog'), undefined);
  assert.equal(screen.guarded, false);
  const open = get('Button', 'View transaction').onPress;
  screen.saveShortcut();
  assert.equal(screen.requests.length, 1);
  open();
  open();
  get('Button', 'Done').onPress();
  assert.deepEqual(screen.commands.filter(([type]) => type !== 'keyboard'), [
    ['replace', { pathname: '/transaction/[id]', params: { id: 'saved-transaction' } }],
  ]);
});

test('recording in the only eligible account opens its focused balance editor after verification', async () => {
  const screen = draftScreen('web');
  screen.catalog.data = [{ ...screen.catalog.data[0], is_asset: true }];
  assert.equal(screen.render()('PickerField', 'Account').value, 'checking');
  fillRecording(screen)('Header').onSave();
  await screen.saved();
  let get = screen.render();
  const pressed = {};
  const heading = { focus() {} };
  get('ModalHeader').titleRef.current = heading;
  const review = get('Button', 'Review balance');
  assert.equal(review.accessibilityLabel, 'Review balance for checking');
  screen.catalog.isFetching = true;
  get = screen.render();
  assert.equal(get('Button', 'Review balance').disabled, true);
  review.onPress({ currentTarget: pressed });
  assert.ok(!screen.commands.some(([action]) => action === 'push'));

  screen.catalog.isFetching = false;
  get = screen.render();
  get('Button', 'Review balance').onPress({ currentTarget: pressed });
  get('Button', 'Review balance').onPress({ currentTarget: pressed });
  assert.deepEqual(screen.commands.filter(([action]) => action === 'push'), [
    ['push', { pathname: '/account/[id]', params: { id: 'checking', focus: 'balance' } }],
  ]);
  assert.equal(screen.modalOpeners.at(-1).opener, pressed);
  assert.equal(screen.modalOpeners.at(-1).fallback(), heading);
  assert.equal(screen.requests.length, 1);
});

test('recording in a manual investment keeps its editable account details reachable', async () => {
  const screen = draftScreen('web', { link: 'checking' });
  Object.assign(screen.catalog.data[0], { type: 'investment', is_asset: true });
  fillRecording(screen)('Header').onSave();
  await screen.saved();
  screen.render()('Button', 'Review balance').onPress({ currentTarget: {} });
  assert.deepEqual(screen.commands.at(-1), ['push', { pathname: '/account/[id]', params: { id: 'checking' } }]);
  assert.equal(screen.requests.length, 1);
});

test('Family purchase receipts offer balance review only to the account owner', async () => {
  for (const owner of ['reader', 'another-member']) {
    const screen = draftScreen('web', { link: 'checking' });
    Object.assign(screen.catalog.data[0], { visibility: 'family', owner_user_id: owner });
    fillRecording(screen)('Header').onSave();
    await screen.saved();
    const get = screen.render();
    assert.equal(get('SaveSummary').note, 'Recording activity leaves the shared balance unchanged. Balances are updated separately.');
    assert.equal(Boolean(get('Button', 'Review balance')), owner === 'reader');
  }
});

test('a transfer reviews either verified account and restores native reader focus to the opener', async () => {
  const screen = draftScreen('ios', { link: 'checking' });
  for (const account of screen.catalog.data) Object.assign(account, { name: 'Everyday', is_asset: true });
  screen.render()('SegmentedControl').onChange('transfer');
  screen.render()('PickerField', 'To account').onPress();
  const picker = screen.render()('AccountPicker');
  picker.onSelect(screen.catalog.data[1]);
  picker.onClose();
  screen.render()('Field', 'Amount (USD)').onChangeText('25');
  screen.render()('Header').onSave();
  await screen.saved();
  let get = screen.render();
  assert.deepEqual(get('SaveSummary').details.slice(0, 2), [['From', 'Everyday · Account 1'], ['To', 'Everyday · Account 2']]);
  for (const [label, id, number] of [['Review destination balance', 'savings', 2], ['Review source balance', 'checking', 1]]) {
    const review = get('Button', label);
    assert.equal(review.accessibilityLabel, `Review balance for Everyday · Account ${number}`);
    const target = { id };
    review.ref.current = target;
    review.onPress({ currentTarget: target });
    assert.deepEqual(screen.commands.at(-1), ['push', { pathname: '/account/[id]', params: { id, focus: 'balance' } }]);
    screen.focus(false);
    screen.render();
    screen.focus(true);
    get = screen.render();
    assert.deepEqual(screen.commands.at(-1), ['focus', target]);
    assert.equal(get('ModalHeader').title, 'Transfer recorded');
  }
});

test('a new session or a removed account suppresses a late recording confirmation', async () => {
  for (const revoke of [(screen) => screen.changeSession(), (screen) => screen.catalog.data.shift()]) {
    const screen = draftScreen('web', { link: 'checking', activityReturn: 'origin' });
    screen.expectRecordingOutcome();
    fillRecording(screen)('Header').onSave();
    revoke(screen);
    await screen.saved();
    const get = screen.render();
    assert.equal(screen.recordingOutcome(), undefined);
    assert.equal(get('ModalHeader').title, 'Activity');
    assert.equal(get('SaveSummary'), undefined);
    assert.equal(get('Button', 'View transaction'), undefined);
    assert.equal(get('Field', 'Description'), undefined);
    get('Button', 'Done').onPress();
    assert.deepEqual(screen.commands.filter(([type]) => type !== 'keyboard'), [['dismiss']]);
  }
});

test('a transfer summary identifies both accounts, hides a stale leg and never suggests money moved', async () => {
  const screen = draftScreen('ios', { link: 'checking' });
  screen.catalog.data.forEach((row) => { row.name = 'Cash'; });
  screen.render()('SegmentedControl').onChange('transfer');
  screen.render()('PickerField', 'To account').onPress();
  const picker = screen.render()('AccountPicker');
  picker.onSelect(screen.catalog.data[1]);
  picker.onClose();
  screen.render()('Field', 'Amount (USD)').onChangeText('25');
  screen.render()('Header').onSave();
  await screen.saved();
  screen.catalog.data.reverse();
  const summary = screen.render()('SaveSummary');
  assert.equal(summary.amount, '$25.00');
  assert.equal(summary.title, 'Between accounts');
  assert.deepEqual(summary.details, [['From', 'Cash · Account 1'], ['To', 'Cash · Account 2'], ['Date', 'December 21, 2026']]);
  assert.match(summary.note, /No money moved/);
  screen.catalog.data.shift();
  assert.equal(screen.render()('SaveSummary'), undefined);
  assert.equal(screen.render()('Button', 'View transfer'), undefined);
});

test('a recorded refund keeps its own label and incoming sign even though the ledger uses income', async () => {
  const dining = { id: 'dining', name: 'Dining', system_key: null };
  const screen = draftScreen('android', { link: 'checking', categoryGroups: [{ type: 'expense', categories: [dining] }] });
  screen.render()('SegmentedControl').onChange('refund');
  fillRecording(screen)('PickerField', 'Original expense category (required)').onPress();
  const picker = screen.render()('CategoryPicker');
  picker.onSelect(dining);
  picker.onClose();
  screen.render()('Header').onSave();
  await screen.saved();
  const summary = screen.render()('SaveSummary');
  assert.equal(summary.amount, '+$12.50');
  assert.equal(summary.label, 'Refund');
});

test('only a linked account warns that a manual entry can double-count a bank import', () => {
  const screen = draftScreen('web', { link: 'checking' });
  const [checking, savings] = screen.catalog.data;
  const warning = ({ children }) => typeof children === 'string' && /counted twice/.test(children);
  assert.equal(screen.render()('Text', warning), undefined);
  screen.catalog.data = [{ ...checking, is_manual: false, plaid_item_id: 'plaid' }, savings];
  const linked = screen.render();
  assert.match(linked('Text', warning).children, /bank updates the balance.*bank also imports this transaction/);
  linked('SegmentedControl').onChange('transfer');
  assert.equal(screen.render()('Text', warning), undefined);
});

test('the selected account explains balance effects before recording on a phone', () => {
  const balanceNote = ({ children }) => typeof children === 'string' && /balances? unchanged/.test(children);
  for (const kind of ['expense', 'income', 'refund', 'transfer']) {
    const screen = draftScreen('android', { width: 320 });
    const [checking, savings] = screen.catalog.data;
    screen.catalog.data = [checking, { ...savings, visibility: 'family', owner_user_id: kind === 'transfer' ? 'reader' : 'another-member' }];
    screen.render()('SegmentedControl').onChange(kind);
    const select = (account) => {
      screen.render()('PickerField', kind === 'transfer' ? 'From account' : 'Account').onPress();
      const picker = screen.render()('AccountPicker');
      picker.onSelect(account);
      picker.onClose();
      return screen.render();
    };
    assert.equal(screen.render()('Text', balanceNote), undefined);
    const privateAccount = select(checking);
    const note = privateAccount('Text', balanceNote);
    assert.equal(note?.accessibilityLiveRegion, 'polite');
    assert.equal(note.children, kind === 'transfer'
      ? 'Recording leaves both account balances unchanged. Update them in Accounts.'
      : 'Recording leaves this account’s balance unchanged. Update it in Accounts.');
    assert.equal(privateAccount('Text', ({ children }) => typeof children === 'string' && children.includes('Update account balances from Accounts.')), undefined);
    if (kind === 'transfer') {
      privateAccount('PickerField', 'To account').onPress();
      const picker = screen.render()('AccountPicker');
      picker.onSelect(screen.catalog.data[1]);
      picker.onClose();
      assert.equal(screen.render()('Text', balanceNote)?.children, note.children);
    } else {
      assert.equal(select(screen.catalog.data[1])('Text', balanceNote)?.children,
        'Recording leaves the shared balance unchanged. Update it in Accounts.');
      screen.catalog.data[1] = { ...screen.catalog.data[1], is_manual: false, plaid_item_id: 'plaid' };
      const connected = screen.render();
      assert.equal(connected('Text', balanceNote), undefined);
      assert.ok(connected('Text', ({ children }) => typeof children === 'string' && children.includes('Your bank updates the balance.')));
    }
  }
});

test('an amount entered with a native decimal-comma keypad records the intended cents', () => {
  const screen = draftScreen('ios', { link: 'checking' });
  const form = screen.render();
  form('Field', 'Amount (USD)').onChangeText('12,34');
  form('Field', 'Description').onChangeText('Tea');
  screen.render()('Header').onSave();
  assert.equal(screen.requests[0].input.amountCents, 1234);
});

test('new transactions record exact localized cents and reject signs, groups and excess precision before writing', () => {
  for (const [os, locale, amount] of [['ios', 'ar-EG', '١٢٫٣٤'], ['android', 'fa-IR', '۱۲٫۳۴'], ['web', 'en-US', '١٢٫٣٤']]) {
    const screen = draftScreen(os, { link: 'checking', locale });
    let get = screen.render();
    get('Field', 'Description').onChangeText('Tea');
    for (const invalid of ['-١٢٫٣٤', '٠', '١٬٢٣٤٫٥٦', '١٢٫٣٤٥']) {
      get('Field', 'Amount (USD)').onChangeText(invalid);
      get = screen.render();
      assert.equal(get('TransactionAmount'), undefined);
      get('Header').onSave();
      assert.deepEqual(screen.requests, []);
    }
    get('Field', 'Amount (USD)').onChangeText(amount);
    get = screen.render();
    assert.equal(get('TransactionAmount').cents, -1234);
    get('Header').onSave();
    assert.equal(screen.requests[0].input.amountCents, 1234);
  }
});

test('web activity rejects ambiguous three-place comma decimals and records the signed preview’s magnitude', () => {
  const screen = draftScreen('web', { link: 'checking', locale: 'fr-FR' });
  let get = screen.render();
  assert.equal(get('Field', 'Amount (USD)').inputMode, 'decimal');
  get('Field', 'Description').onChangeText('Tea');
  get('Field', 'Amount (USD)').onChangeText('1,234');
  get = screen.render();
  assert.equal(get('TransactionAmount'), undefined);
  screen.saveShortcut();
  assert.equal(screen.requests.length, 0);
  get = screen.render();
  assert.match(get('Field', 'Amount (USD)').error, /up to two decimal places/);

  get('Field', 'Amount (USD)').onChangeText('12,34');
  get = screen.render();
  assert.equal(get('TransactionAmount').cents, -1234);
  screen.saveShortcut();
  assert.equal(screen.requests.length, 1);
  assert.equal(screen.requests[0].input.kind, 'expense');
  assert.equal(screen.requests[0].input.amountCents, 1234);
});

test('web activity still accepts US grouping with a positive income preview', () => {
  const screen = draftScreen('web', { link: 'checking', locale: 'en-US' });
  let get = screen.render();
  get('SegmentedControl').onChange('income');
  get('Field', 'Description').onChangeText('Paycheck');
  get('Field', 'Amount (USD)').onChangeText('1,234.56');
  get = screen.render();
  assert.equal(get('TransactionAmount').cents, 123456);
  get('Header').onSave();
  assert.equal(screen.requests[0].input.kind, 'income');
  assert.equal(screen.requests[0].input.amountCents, 123456);
});

test('a manual rule exception remains opt-in and retries the exact recording', () => {
  const screen = draftScreen('web', { link: 'checking' });
  const label = 'Skip saved rules for this entry';
  let form = screen.render();
  const checkbox = get => get('Pressable', label);
  assert.equal(checkbox(form).accessibilityState.checked, false);
  assert.equal(checkbox(form)['aria-checked'], false);
  checkbox(form).onPress();
  form = screen.render();
  assert.equal(checkbox(form).accessibilityState.checked, true);
  assert.equal(checkbox(form)['aria-checked'], true);
  form('Field', 'Description').onChangeText('Tea');
  form('Field', 'Amount (USD)').onChangeText('12.34');
  screen.render()('Header').onSave();
  const [first] = screen.requests;
  assert.equal(first.input.skipSavedRules, true);
  assert.equal(first.input.categoryId, undefined);
  assert.equal(first.input.tagIds.length, 0);
  screen.failed(new Error('Lost reply'));
  form = screen.render();
  assert.equal(checkbox(form).disabled, true);
  assert.equal(checkbox(form)['aria-checked'], true);
  form('Button', 'Retry recording').onPress();
  assert.equal(screen.requests[1].input, first.input);
  screen.failed(Object.assign(new Error('No matching RPC'), { code: 'PGRST202' }));
  assert.ok(screen.render()('Button', 'Retry recording'));
  assert.match(screen.render()('ErrorNotice').message, /can’t confirm the earlier recording.*Check Transactions/);
});

test('the rule exception is scoped to the selected eligible manual account and entry kind', () => {
  const screen = draftScreen('android', { link: 'checking' });
  const label = 'Skip saved rules for this entry';
  let form = screen.render();
  form('Pressable', label).onPress();
  form = screen.render();
  form('PickerField', 'Account').onPress();
  const picker = screen.render()('AccountPicker');
  picker.onSelect(screen.catalog.data[1]);
  picker.onClose();
  form = screen.render();
  assert.equal(form('Pressable', label).accessibilityState.checked, false);
  form('Pressable', label).onPress();
  form = screen.render();
  assert.equal(form('Pressable', label).accessibilityState.checked, true);
  form('SegmentedControl').onChange('income');
  form = screen.render();
  assert.equal(form('Pressable', label).accessibilityState.checked, true);
  form('SegmentedControl').onChange('transfer');
  assert.equal(screen.render()('Pressable', label), undefined);

  for (const account of [{ visibility: 'family' }, { visibility: 'family', owner_user_id: 'partner' },
    { is_manual: false }, { plaid_item_id: 'linked-item' }, { plaid_account_id: 'linked-account' }, { merged_at: '2026-01-01' }]) {
    const scoped = draftScreen('ios', { link: 'checking' });
    scoped.catalog.data[0] = { ...scoped.catalog.data[0], ...account };
    assert.equal(scoped.render()('Pressable', label), undefined);
  }
});

test('choosing a transfer category on a purchase or deposit omits even a previously checked rule exception', () => {
  const transfer = { id: 'payment', name: 'Card payment', system_key: null };
  const label = 'Skip saved rules for this entry';
  for (const os of ['web', 'ios', 'android']) {
    for (const entryKind of ['expense', 'income']) {
      const screen = draftScreen(os, { link: 'checking', entryKind,
        categoryGroups: [{ type: 'transfer', categories: [transfer] }] });
      fillRecording(screen)('Pressable', label).onPress();
      assert.equal(screen.render()('Pressable', label).accessibilityState.checked, true);
      screen.render()('PickerField', 'Category (optional)').onPress();
      const picker = screen.render()('CategoryPicker');
      picker.onSelect(transfer);
      picker.onClose();
      const form = screen.render();
      assert.equal(form('Pressable', label), undefined);
      form('Header').onSave();
      assert.equal(screen.requests.length, 1);
      const { input } = screen.requests[0];
      assert.equal(input.kind, entryKind);
      assert.equal(input.categoryId, transfer.id);
      assert.equal(Object.hasOwn(input, 'skipSavedRules'), false);
    }
  }
});

test('an older server rejects the exception without discarding the draft or silently applying rules', () => {
  const screen = draftScreen('web', { link: 'checking' });
  const label = 'Skip saved rules for this entry';
  let form = screen.render();
  form('Field', 'Description').onChangeText('Tea');
  form('Field', 'Amount (USD)').onChangeText('12.34');
  form('Pressable', label).onPress();
  screen.render()('Header').onSave();
  assert.equal(screen.requests.length, 1);
  screen.failed(Object.assign(new Error('No matching RPC'), { code: 'PGRST202' }));
  form = screen.render();
  assert.match(form('ErrorNotice').message, /Nothing was recorded.*cannot skip saved rules/);
  assert.equal(form('Field', 'Description').value, 'Tea');
  assert.equal(form('Pressable', label).accessibilityState.checked, true);
  assert.equal(screen.requests.length, 1);
  form('Pressable', label).onPress();
  screen.render()('Header').onSave();
  assert.equal(screen.requests.length, 2);
  assert.notEqual(screen.requests[1].input.requestId, screen.requests[0].input.requestId);
  assert.equal(Object.hasOwn(screen.requests[1].input, 'skipSavedRules'), false);
});

test('a narrow Refund form previews the incoming credit and requires a verified expense category throughout account changes', () => {
  const dining = { id: 'dining', name: 'Dining', system_key: null };
  const salary = { id: 'salary', name: 'Paycheck', system_key: null };
  const uncategorized = { id: 'uncategorized', name: 'Uncategorized', system_key: 'uncategorized' };
  const expenses = { type: 'expense', categories: [dining, uncategorized] };
  const screen = draftScreen('web', { link: 'checking', width: 320,
    categoryGroups: [expenses, { type: 'income', categories: [salary] }] });
  const modes = screen.render()('SegmentedControl');
  assert.equal(modes.columns, 2);
  assert.ok(modes.options.some(({ value, label }) => value === 'refund' && label === 'Refund'));
  modes.onChange('refund');
  let form = screen.render();
  assert.equal(form('SegmentedControl').value, 'refund');
  assert.ok(form('Text', ({ children, accessibilityRole }) => children === 'Refund preview' && accessibilityRole === 'header'));
  assert.ok(form('Text', ({ children }) => children === 'Matching rules can fill in missing details when you save.'));
  assert.ok(form('Text', ({ children }) => /original expense category/.test(children)));
  form('Field', 'Amount (USD)').onChangeText('5.78');
  form('Field', 'Description').onChangeText('Returned lunch');
  form('BillDateInput').onChange('2026-12-15');
  form = screen.render();
  assert.equal(form('TransactionAmount').cents, 578);
  form('Button', 'Record and add receipt').onPress();
  screen.saveShortcut();
  assert.deepEqual(screen.requests, []);
  form = screen.render();
  const categoryError = form('PickerField', 'Original expense category (required)').error;
  assert.match(categoryError, /available expense category/);
  assert.equal(validationSummary(form).children, categoryError);

  screen.render()('PickerField', 'Original expense category (required)').onPress();
  const picker = screen.render()('CategoryPicker');
  assert.equal(picker.expenseOnly, true);
  assert.equal(picker.title, 'Choose the original expense category');
  for (const category of [salary, uncategorized]) {
    picker.onSelect(category);
    assert.equal(screen.render()('PickerField', 'Original expense category (required)').value, 'Choose a category');
  }
  picker.onSelect(dining);
  screen.saveShortcut();
  assert.deepEqual(screen.requests, []);
  picker.onClose();
  form = screen.render();
  assert.ok(form('Text', ({ children, accessibilityLiveRegion }) => /reduces Dining spending/.test(children) && accessibilityLiveRegion === 'polite'));
  form('Pressable', 'Add tags or memo').onPress();
  form = screen.render();
  form('Field', 'Memo (optional)').onChangeText('Refund received this week');
  form('PickerField', 'Tags (optional)').onPress();
  form = screen.render();
  form('TagPicker').onChange(['food']);
  form('TagPicker').onClose();

  const [checking, savings] = screen.catalog.data;
  screen.catalog.data = [{ ...checking, is_hidden: true }, { ...savings, currency: 'CAD' }];
  form = screen.render();
  assert.match(form('PickerField', 'Account').error, /no longer available/);
  screen.saveShortcut();
  assert.deepEqual(screen.requests, []);
  form('PickerField', 'Account').onPress();
  form = screen.render();
  form('AccountPicker').onSelect(form('AccountPicker').accounts[0]);
  form('AccountPicker').onClose();
  form = screen.render();
  assert.equal(form('Field', 'Amount (CAD)').value, '');
  assert.equal(form('TransactionAmount'), undefined);
  assert.equal(form('PickerField', 'Original expense category (required)').value, 'Dining');
  form('Field', 'Amount (CAD)').onChangeText('5.78');
  assert.equal(screen.render()('TransactionAmount').currency, 'CAD');
  expenses.type = 'income';
  screen.render();
  screen.saveShortcut();
  assert.deepEqual(screen.requests, []);
  expenses.type = 'expense';
  screen.render();
  screen.saveShortcut();
  assert.equal(screen.requests.length, 1);
  const { householdId, requestId, ...input } = screen.requests[0].input;
  assert.deepEqual(input, {
    kind: 'income', accountId: 'savings', accountVisibility: 'private', destinationAccountId: undefined,
    destinationVisibility: undefined, currency: 'CAD', amountCents: 578,
    date: '2026-12-15', description: 'Returned lunch', categoryId: 'dining', tagIds: ['food'], notes: 'Refund received this week',
  });
});

test('the first refund choice after a category refresh uses the same result that the picker renders', () => {
  const dining = { id: 'dining', name: 'Dining', system_key: null };
  const screen = draftScreen('web', { link: 'checking', categoryGroups: [{ type: 'expense', categories: [dining] }] });
  screen.render()('SegmentedControl').onChange('refund');
  fillRecording(screen)('Header').onSave();
  screen.render()('PickerField', 'Original expense category (required)').onPress();
  for (const state of ['isFetching', 'isPaused', 'isPlaceholderData']) {
    screen.categories[state] = true;
    const waiting = screen.render()('CategoryPicker');
    assert.equal(waiting.categoryTree, screen.categories);
    assert.equal(waiting.onSelect(dining), false);
    assert.equal(screen.render()('PickerField', 'Original expense category (required)').value, 'Choose a category');
    screen.categories[state] = false;
  }
  const available = screen.render()('CategoryPicker');
  assert.notEqual(available.onSelect(dining), false);
  available.onClose();
  assert.equal(screen.render()('PickerField', 'Original expense category (required)').value, 'Dining');
  let refresh = 0;
  screen.categories.refetch = () => { refresh++; };
  screen.render()('PickerField', 'Original expense category (required)').onPress();
  assert.equal(refresh, 1);
  screen.render()('CategoryPicker').onClose();
  screen.categories.isFetching = true;
  screen.render()('Header').onSave();
  assert.equal(screen.requests.length, 0);
  screen.categories.isFetching = false;
  screen.render()('Header').onSave();
  assert.equal(screen.requests[0].input.categoryId, 'dining');
});

test('enlarged browser text gives each entry type its own row and leaves room for the date field', () => {
  const screen = draftScreen('web', { link: 'checking', width: 320 });
  const ordinary = screen.render();
  assert.equal(ordinary('SegmentedControl').columns, 2);
  assert.equal(ordinary('SegmentedControl').compact, false);
  ordinary('View', ({ className }) => className === 'absolute h-px w-4 opacity-0').onLayout({ nativeEvent: { layout: { width: 32 } } });

  const enlarged = screen.render();
  const modes = enlarged('SegmentedControl');
  assert.equal(modes.columns, 1);
  assert.equal(modes.compact, true);
  assert.deepEqual(modes.options.map(({ label }) => label), ['Expense', 'Income', 'Refund', 'Transfer']);
  assert.equal(enlarged('BillDateInput', 'Transaction date').compact, true);
  assert.equal(enlarged('Field', 'Amount (USD)').compact, true);
  modes.onChange('transfer');
  assert.equal(screen.render()('SegmentedControl').value, 'transfer');
});

test('entry type switches keep compatible categories, clear mismatches, and preserve refund receipt handoff', async () => {
  const dining = { id: 'dining', name: 'Dining', system_key: null };
  const salary = { id: 'salary', name: 'Paycheck', system_key: null };
  const screen = draftScreen('ios', { link: 'checking', width: 320, fontScale: 1.8,
    categoryGroups: [{ type: 'expense', categories: [dining] }, { type: 'income', categories: [salary] }] });
  let form = screen.render();
  assert.equal(form('SegmentedControl').columns, 1);
  form('SegmentedControl').onChange('income');
  form = screen.render();
  form('PickerField', 'Category (optional)').onPress();
  let picker = screen.render()('CategoryPicker');
  picker.onSelect(salary);
  picker.onClose();
  form = screen.render();
  form('Field', 'Description').onChangeText('Posted return');
  form('Field', 'Amount (USD)').onChangeText('8,25');
  form('SegmentedControl').onChange('expense');
  form = screen.render();
  assert.equal(form('PickerField', 'Category (optional)').value, 'Uncategorized');
  assert.ok(form('Text', ({ role, children }) => role === 'status' && /Paycheck was cleared/.test(children)));
  form('PickerField', 'Category (optional)').onPress();
  picker = screen.render()('CategoryPicker');
  picker.onSelect(dining);
  picker.onClose();
  screen.render()('SegmentedControl').onChange('refund');
  form = screen.render();
  assert.equal(form('PickerField', 'Original expense category (required)').value, 'Dining');
  assert.equal(form('TransactionAmount').cents, 825);
  assert.equal(form('Field', 'Description').value, 'Posted return');
  assert.equal(screen.guarded, true);
  form('Button', 'Record and add receipt').onPress();
  assert.equal(screen.requests[0].input.kind, 'income');
  assert.equal(screen.requests[0].input.categoryId, 'dining');
  assert.equal(screen.requests[0].openReceipt, true);
  await screen.saved();
  screen.render();
  assert.deepEqual(screen.commands.at(-1), ['replace', { pathname: '/transaction/[id]',
    params: { id: 'saved-transaction', focus: 'add-receipt' } }]);
});

test('large text uses one column and native form insets keep content reachable', () => {
  const screen = draftScreen('ios', { width: 1194, fontScale: 1.5 });
  const get = screen.render();
  assert.doesNotMatch(get('Card').className, /flex-\[1.25\]/);
  assert.deepEqual(get('View').style, { paddingLeft: 20 });
  assert.equal(get('ScrollView').contentContainerStyle.paddingBottom, 66);
  assert.equal(get('ScrollView').automaticallyAdjustKeyboardInsets, true);
  assert.equal(get('ScrollView').keyboardDismissMode, 'interactive');
  const android = draftScreen('android').render();
  assert.equal(android('ScrollView').automaticallyAdjustKeyboardInsets, false);
  assert.equal(android('ScrollView').keyboardDismissMode, 'on-drag');
});

function fillRecording(screen) {
  const get = screen.render();
  get('Field', 'Amount (USD)').onChangeText('12.50');
  get('Field', 'Description').onChangeText('Coffee');
  return screen.render();
}

test('a slow new tag locks the picker and is attached before recording on web and Android', async () => {
  for (const os of ['web', 'android']) {
    const screen = draftScreen(os, { link: 'checking' });
    let finishTag;
    const writes = [];
    const writeTag = (_client, input) => {
      writes.push(input);
      return new Promise((resolve) => { finishTag = resolve; });
    };
    fillRecording(screen)('Pressable', 'Add tags or memo').onPress();
    screen.render()('PickerField', 'Tags (optional)').onPress();
    screen.renderTagPicker(writeTag)('TextInput').onChangeText('Trip');
    let picker = screen.renderTagPicker(writeTag);
    const create = picker('Pressable', ({ accessibilityLabel }) => accessibilityLabel === 'Create tag Trip');
    create.onPress();
    create.onPress();
    assert.deepEqual(writes, [{ householdId: 'household', name: 'Trip' }]);

    picker = screen.renderTagPicker(writeTag);
    const done = picker('Pressable', ({ children }) => children?.props?.children === 'Done');
    assert.equal(done.disabled, true);
    assert.ok(picker('Text', ({ children, role }) => children === 'Saving tag…' && role === 'status'));
    done.onPress();
    picker('PickerModal').onRequestClose();
    screen.render()('Header').onSave();
    assert.deepEqual(screen.requests, []);

    finishTag({ id: 'trip', household_id: 'household', name: 'Trip' });
    await screen.waitForTag();
    assert.deepEqual(screen.render()('TagPicker').selected, ['trip']);
    picker = screen.renderTagPicker(writeTag);
    picker('Pressable', ({ children }) => children?.props?.children === 'Done').onPress();
    screen.render()('Header').onSave();
    assert.equal(screen.requests.length, 1);
    assert.deepEqual(screen.requests[0].input.tagIds, ['trip']);
  }
});

test('a late tag response cannot update the draft after its picker visit ends', async () => {
  const screen = draftScreen('web', { link: 'checking' });
  let finishTag;
  const writeTag = () => new Promise((resolve) => { finishTag = resolve; });
  fillRecording(screen)('Pressable', 'Add tags or memo').onPress();
  screen.render()('PickerField', 'Tags (optional)').onPress();
  screen.renderTagPicker(writeTag)('TextInput').onChangeText('Before leaving');
  screen.renderTagPicker(writeTag)('Pressable', ({ accessibilityLabel }) => accessibilityLabel === 'Create tag Before leaving').onPress();

  screen.focus(false);
  assert.equal(screen.renderTagPicker(writeTag)('PickerModal').visible, false);
  screen.focus(true);
  screen.renderTagPicker(writeTag);
  finishTag({ id: 'old-tag', household_id: 'household', name: 'Before leaving' });
  await screen.waitForTag();
  assert.deepEqual(screen.render()('TagPicker').selected, []);
});

test('an unconfirmed tag releases the activity form and asks the user to check before retrying', async () => {
  const screen = draftScreen('web', { link: 'checking' });
  const writeTag = () => new Promise(() => {});
  fillRecording(screen)('Pressable', 'Add tags or memo').onPress();
  screen.render()('PickerField', 'Tags (optional)').onPress();
  screen.renderTagPicker(writeTag)('TextInput').onChangeText('Trip');
  screen.renderTagPicker(writeTag)('Pressable', ({ accessibilityLabel }) => accessibilityLabel === 'Create tag Trip').onPress();
  screen.expireTimers();
  await screen.waitForTag();
  const released = screen.renderTagPicker(writeTag);
  assert.match(released('Text', ({ role }) => role === 'alert').children, /Search for it before trying again/);
  assert.equal(released('Pressable', ({ children }) => children?.props?.children === 'Done').disabled, false);
  assert.deepEqual(screen.render()('TagPicker').selected, []);
  assert.deepEqual(screen.requests, []);
});

test('Android focus scrolling uses a viewport above system navigation for the inputs and receipt action', () => {
  for (const bottomInset of [48, 24, 0]) {
    const screen = draftScreen('android', { link: 'checking', width: 320, fontScale: 1.5, bottomInset });
    const get = fillRecording(screen);
    assert.deepEqual(get('View').style, { paddingLeft: 20, paddingBottom: bottomInset });
    const scroll = get('ScrollView');
    assert.equal(scroll.contentContainerStyle, undefined);
    assert.equal(scroll.keyboardShouldPersistTaps, 'handled');
    assert.notEqual(scroll.scrollsChildToFocus, false);
    assert.equal(get('Field', 'Amount (USD)').editable, true);
    assert.equal(get('Field', 'Description').editable, true);
    assert.equal(get('Header').disabled, false);
    const receipt = get('Button', 'Record and add receipt');
    assert.equal(receipt.disabled, false);
    assert.match(receipt.className, /focus-visible:ring-inset/);
  }
});

test('ordinary entry explains exceptional reporting effects and records the selected category unchanged', () => {
  for (const [kind, type, message] of [
    ['expense', 'income', /Money out reduces income in Reports/],
    ['income', 'expense', /Money in reduces spending in Reports.*USD credits.*Budget/],
    ['expense', 'transfer', /Excluded from Reports and Budget.*does not link two transactions/],
  ]) {
    const choice = { id: type, name: type, system_key: null };
    const screen = draftScreen('web', { link: 'checking', categoryGroups: [{ type, categories: [choice] }] });
    screen.render()('SegmentedControl').onChange(kind);
    fillRecording(screen)('PickerField', 'Category (optional)').onPress();
    const picker = screen.render()('CategoryPicker');
    assert.match(categoryImpact.categoryImpact(choice, type, picker.impact), message);
    picker.onSelect(choice);
    picker.onClose();
    const form = screen.render();
    assert.ok(form('Text', ({ children }) => typeof children === 'string' && message.test(children)));
    assert.equal(form('TransactionAmount').cents, kind === 'income' ? 1250 : -1250);
    form('Header').onSave();
    assert.equal(screen.requests[0].input.kind, kind);
    assert.equal(screen.requests[0].input.categoryId, choice.id);
    assert.equal(screen.requests[0].input.destinationAccountId, undefined);
  }
});

test('the first non-USD purchase and refund previews explain why the USD cap stays unchanged', () => {
  const dining = { id: 'dining', name: 'Dining', system_key: null };
  for (const currency of ['CAD', 'USD']) {
    for (const kind of ['expense', 'refund']) {
      const screen = draftScreen('web', { link: 'checking', categoryGroups: [{ type: 'expense', categories: [dining] }] });
      screen.catalog.data[0].currency = currency;
      screen.render()('SegmentedControl').onChange(kind);
      const form = screen.render();
      form('Field', `Amount (${currency})`).onChangeText('4.75');
      form('Field', 'Description').onChangeText('Lunch');
      screen.render()('PickerField', kind === 'refund' ? 'Original expense category (required)' : 'Category (optional)').onPress();
      const picker = screen.render()('CategoryPicker');
      picker.onSelect(dining);
      picker.onClose();
      const read = screen.render();
      const note = read('Text', ({ children }) => typeof children === 'string' && children.includes('monthly budget counts only USD'));
      if (currency === 'CAD') assert.match(note.children, new RegExp(`this ${kind} won’t change it`));
      else assert.equal(note, undefined);
      assert.equal(read('TransactionAmount').currency, currency);
      read('Header').onSave();
      assert.equal(screen.requests[0].input.currency, currency);
      assert.equal(screen.requests[0].input.categoryId, dining.id);
    }
  }
});

test('the capture retains only its request key before dispatch and clears it on a definitive result', async () => {
  const screen = draftScreen('web', { link: 'checking' });
  const staged = Promise.withResolvers();
  screen.waitForStage(staged.promise);
  assert.equal(screen.render()('ManualRecordingReview').review.householdId, 'household');
  fillRecording(screen)('Header').onSave();
  const request = screen.requests[0];
  const sending = screen.dispatchCapture();
  assert.deepEqual(screen.persisted, [['reader:household:session', request.input.requestId]]);
  assert.deepEqual(screen.captured, []);
  assert.equal(screen.render()('ManualRecordingReview'), undefined);
  staged.resolve();
  await sending;
  assert.deepEqual(screen.captured, [request.input]);

  screen.failed(new Error('Connection lost'));
  assert.deepEqual(screen.cleared, []);
  const uncertainRefresh = screen.refreshed.splice(0);
  assert.ok(uncertainRefresh.some(([resource]) => resource === 'reports'));
  assert.ok(uncertainRefresh.some(([resource, type]) => resource === 'budget' && type === 'spending'));
  assert.ok(uncertainRefresh.some(([resource]) => resource === 'transactions'));
  assert.ok(screen.render()('Button', 'Retry recording'));
  screen.render()('Button', 'Retry recording').onPress();
  assert.equal(screen.requests[1].input.requestId, request.input.requestId);
  await screen.dispatchCapture();
  assert.equal(screen.persisted.length, 1, 'an in-editor retry keeps the original lookup window');
  await screen.saved();
  assert.deepEqual(screen.cleared, screen.persisted);
  assert.deepEqual(screen.refreshed, uncertainRefresh);

  const rejected = draftScreen('web', { link: 'checking' });
  fillRecording(rejected)('Header').onSave();
  await rejected.dispatchCapture();
  rejected.failed(Object.assign(new Error('Account unavailable'), { code: 'P0002' }));
  assert.deepEqual(rejected.cleared, rejected.persisted);
  assert.deepEqual(rejected.refreshed, []);
});

test('a failed recovery write sends nothing, keeps the draft, and can retry with storage restored', async () => {
  const screen = draftScreen('web', { link: 'checking' });
  const storage = Promise.withResolvers();
  screen.waitForStage(storage.promise);
  fillRecording(screen)('Button', 'Record and add receipt').onPress();
  const sending = screen.dispatchCapture();
  storage.reject(new Error('Site data is blocked'));
  await assert.rejects(sending, (error) => { screen.failed(error); return true; });
  assert.deepEqual(screen.captured, []);
  assert.deepEqual(screen.cleared, screen.persisted);
  assert.deepEqual(screen.refreshed, []);

  const draft = screen.render();
  assert.match(draft('ErrorNotice').message, /Nothing was sent/);
  assert.equal(draft('Field', 'Description').value, screen.requests[0].input.description);
  assert.equal(draft('Field', 'Description').editable, true);
  assert.equal(draft('Button', 'Retry recording'), undefined);

  screen.waitForStage(Promise.resolve());
  draft('Button', 'Try recording again').onPress();
  await screen.dispatchCapture();
  const [first, second] = screen.requests;
  assert.notEqual(second.input.requestId, first.input.requestId);
  assert.deepEqual(second.input, { ...first.input, requestId: second.input.requestId });
  assert.equal(second.openReceipt, true);
  assert.deepEqual(screen.captured, [second.input]);
  await screen.saved();
  screen.render();
  assert.deepEqual(screen.commands.at(-1), [
    'replace', { pathname: '/transaction/[id]', params: { id: 'saved-transaction', focus: 'add-receipt' } },
  ]);
});

test('continuing without recovery is explicit, uses the current draft, and retries the same capture ID', async () => {
  const screen = draftScreen('ios', { link: 'checking' });
  const storage = Promise.withResolvers();
  screen.waitForStage(storage.promise);
  const form = fillRecording(screen);
  assert.equal(form('Button', 'Record without recovery'), undefined);
  form('Header').onSave();
  const sending = screen.dispatchCapture();
  storage.reject(new Error('Device storage unavailable'));
  await assert.rejects(sending, (error) => { screen.failed(error); return true; });
  assert.deepEqual(screen.captured, []);

  screen.render()('Field', 'Description').onChangeText('Updated purchase');
  screen.setOnline(false);
  screen.render()('Button', 'Record without recovery').onPress();
  assert.equal(screen.requests.length, 1);
  assert.match(screen.render()('ErrorNotice').message, /Reconnect before recording/);

  screen.setOnline(true);
  screen.render()('Button', 'Record without recovery').onPress();
  await screen.dispatchCapture();
  assert.equal(screen.persisted.length, 1);
  assert.equal(screen.captured[0].description, 'Updated purchase');
  screen.failed(new Error('Lost confirmation'));
  assert.equal(screen.render()('Button', 'Record without recovery'), undefined);
  screen.render()('Button', 'Retry recording').onPress();
  await screen.dispatchCapture();
  assert.deepEqual(screen.captured, [screen.captured[0], screen.captured[0]]);
  assert.equal(screen.persisted.length, 1);
});

test('a stalled recovery write releases the draft without sending when storage eventually finishes', async () => {
  const screen = draftScreen('android', { link: 'checking' });
  const storage = Promise.withResolvers();
  screen.waitForStage(storage.promise);
  fillRecording(screen)('Header').onSave();
  const sending = screen.dispatchCapture();
  screen.expireTimers();
  await assert.rejects(sending, (error) => { screen.failed(error); return true; });
  assert.deepEqual(screen.captured, []);
  assert.equal(screen.render()('Field', 'Description').editable, true);
  assert.ok(screen.render()('Button', 'Record without recovery'));

  storage.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(screen.captured, []);
});

test('a stalled capture and replay keep the original request and ignore late responses', async () => {
  const screen = draftScreen('web', { link: 'checking' });
  const stored = new Map();
  const signals = [];
  const delayed = [Promise.withResolvers(), Promise.withResolvers()];
  screen.captureWith((input, signal) => {
    signals.push(signal);
    if (!stored.has(input.requestId)) stored.set(input.requestId, { transaction_id: 'saved-transaction' });
    return delayed[signals.length - 1]?.promise ?? stored.get(input.requestId);
  });
  fillRecording(screen)('Header').onSave();
  let sending = screen.dispatchCapture();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(screen.render()('Header').busy, true);
  assert.equal(stored.size, 1);

  for (const index of delayed.keys()) {
    assert.equal(signals[index].aborted, false);
    screen.expireTimers();
    await assert.rejects(sending, (error) => {
      assert.match(error.message, /Couldn’t confirm this recording/);
      screen.failed(error);
      return true;
    });
    assert.equal(signals[index].aborted, true);
    const recoverable = screen.render();
    assert.equal(recoverable('Header').busy, false);
    assert.equal(recoverable('Button', 'Close').disabled, false);
    assert.match(recoverable('ErrorNotice').message, /Retrying uses the original details/);
    assert.deepEqual(screen.cleared, []);
    recoverable('Button', 'Retry recording').onPress();
    sending = screen.dispatchCapture();
  }

  const receipt = stored.get(screen.requests[0].input.requestId);
  assert.deepEqual(await sending, receipt);
  await screen.saved();
  for (const pending of delayed) pending.resolve(receipt);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(stored.size, 1);
  assert.deepEqual(screen.captured, Array.from({ length: 3 }, () => screen.requests[0].input));
  assert.deepEqual(screen.cleared, screen.persisted);
  assert.equal(screen.render()('ModalHeader').title, 'Transaction recorded');
});

test('an earlier recording blocks both add actions until the user explicitly continues', () => {
  const screen = draftScreen('web', { link: 'checking' });
  screen.blockEarlierRecording(true);
  const blocked = fillRecording(screen);
  assert.equal(blocked('Header').disabled, true);
  assert.equal(blocked('Button', 'Record and add receipt').disabled, true);
  blocked('Header').onSave();
  blocked('Button', 'Record and add receipt').onPress();
  assert.deepEqual(screen.requests, []);
  screen.blockEarlierRecording(false);
  const enabled = screen.render();
  assert.equal(enabled('Header').disabled, false);
  enabled('Button', 'Record and add receipt').onPress();
  assert.equal(screen.requests.length, 1);
  assert.equal(screen.requests[0].openReceipt, true);
});

test('a replacement sign-in starts a fresh editor even for the same user', () => {
  const screen = draftScreen('web');
  assert.equal(screen.renderRoute().props.children.key, 0);
  assert.equal(screen.renderRoute().props.children.key, 0);
  screen.changeSession();
  assert.equal(screen.renderRoute(), null);
  assert.equal(screen.renderRoute().props.children.key, 1);
});

test('a fresh editor lets the reader check unfiltered Activity without saving or carrying a prior draft', () => {
  const earlier = draftScreen('web', { link: 'checking' });
  fillRecording(earlier)('Header').onSave();
  earlier.failed(new Error('Reply lost'));
  assert.ok(earlier.render()('Button', 'Retry recording'));
  const fresh = draftScreen('web', { link: 'checking' });
  const form = fresh.render();
  assert.equal(form('Field', 'Description').value, '');
  assert.equal(form('Button', 'Retry recording'), undefined);
  const earlierReview = form('ManualRecordingReview');
  const modes = form('SegmentedControl');
  const shortcut = form('Pressable', ({ accessibilityLabel }) => accessibilityLabel === 'Review recent Activity');
  assert.ok(form.position(earlierReview) < form.position(modes));
  assert.ok(form.position(form('Field', 'Description')) < form.position(shortcut));
  shortcut.onPress();
  assert.deepEqual(fresh.commands, [['dismissTo', { pathname: '/(tabs)/transactions', params: { resetFilters: '1' } }]]);
  assert.deepEqual(fresh.requests, []);
  assert.deepEqual(fresh.persisted, []);
});

test('the Activity shortcut keeps a new draft until the reader chooses to discard it', () => {
  for (const platform of ['web', 'android', 'ios']) {
    const screen = draftScreen(platform, { link: 'checking' });
    const openActivity = (form) => form('Pressable', ({ accessibilityLabel }) => accessibilityLabel === 'Review recent Activity').onPress();
    openActivity(fillRecording(screen));
    assert.equal(screen.render()('LedgerActionDialog').title, 'Discard changes?');
    screen.render()('Button', 'Keep editing').onPress();
    const draft = screen.render();
    assert.equal(draft('Field', 'Description').value, 'Coffee');
    assert.ok(!screen.commands.some(([kind]) => kind === 'dismissTo'));
    openActivity(draft);
    screen.render()('Button', 'Discard changes').onPress();
    const closing = screen.render();
    if (platform === 'ios') {
      assert.equal(closing('LedgerActionDialog').visible, false);
      assert.ok(!screen.commands.some(([kind]) => kind === 'dismissTo'));
      closing('LedgerActionDialog').onDismiss();
      screen.render();
    }
    assert.deepEqual(screen.commands.filter(([kind]) => kind !== 'keyboard'), [
      ['dismissTo', { pathname: '/(tabs)/transactions', params: { resetFilters: '1' } }],
    ]);
    assert.deepEqual(screen.requests, []);
  }
});

test('an unconfirmed recording locks the draft and retries the original request including its receipt handoff', async () => {
  const screen = draftScreen('ios', { link: 'checking' });
  const initial = fillRecording(screen);
  initial('Button', 'Record and add receipt').onPress();
  screen.failed(new Error('Connection lost'));
  const unresolved = screen.render();
  assert.equal(unresolved('Field', 'Description').editable, false);
  assert.equal(unresolved('Header').locked, true);
  unresolved('Header').onSave();
  assert.equal(screen.requests.length, 1);

  screen.setOnline(false);
  unresolved('Button', 'Retry recording').onPress();
  assert.match(screen.render()('ErrorNotice').message, /Reconnect to check/);
  assert.equal(screen.requests.length, 1);

  screen.setOnline(true);
  screen.profile.data.household_id = 'another-household';
  screen.render()('Button', 'Retry recording').onPress();
  assert.equal(screen.requests.length, 1);

  screen.profile.data.household_id = 'household';
  screen.setReportingDay('2026-12-22');
  screen.render()('Button', 'Retry recording').onPress();
  assert.deepEqual(screen.requests[1].input, screen.requests[0].input);
  assert.equal(screen.requests[1].openReceipt, true);
  await screen.saved();
  screen.render();
  assert.deepEqual(screen.commands.at(-1), [
    'replace', { pathname: '/transaction/[id]', params: { id: 'saved-transaction', focus: 'add-receipt' } },
  ]);
});

test('a definitive initial rejection leaves the draft editable and the corrected recording uses a new ID', () => {
  const screen = draftScreen('web', { link: 'checking' });
  fillRecording(screen)('Header').onSave();
  screen.failed(Object.assign(new Error('Choose an available account'), { code: 'P0002' }));
  const rejected = screen.render();
  assert.equal(rejected('Field', 'Description').editable, true);
  assert.equal(rejected('Button', 'Retry recording'), undefined);
  rejected('Field', 'Description').onChangeText('Tea');
  screen.render()('Header').onSave();
  assert.equal(screen.requests[1].input.description, 'Tea');
  assert.notEqual(screen.requests[1].input.requestId, screen.requests[0].input.requestId);
});

test('leaving an unanswered submission never offers to discard a transaction that may have posted', async () => {
  for (const platform of ['web', 'android', 'ios']) {
    const screen = draftScreen(platform, { link: 'checking' });
    fillRecording(screen)('Header').onSave();
    await screen.dispatchCapture();
    screen.failed(new Error('Confirmation was lost'));
    screen.render()('Button', 'Close').onPress();
    let get = screen.render();
    assert.equal(get('LedgerActionDialog').title, 'Close this entry?');
    assert.match(get('LedgerActionDialog').children[0].props.children, /may already be recorded.*Check Transactions/);
    assert.equal(get('Button', 'Discard changes'), undefined);
    assert.equal(get('Button', 'Close entry').variant, 'primary');
    get('Button', 'Stay here').onPress();
    get = screen.render();
    assert.ok(get('Button', 'Retry recording'));
    assert.equal(screen.requests.length, 1);
    assert.deepEqual(screen.cleared, []);
  }
});

test('a failed replay cannot free the original request or offer to record a second entry', () => {
  const screen = draftScreen('web', { link: 'checking' });
  fillRecording(screen)('Header').onSave();
  screen.failed(new Error('Connection lost'));
  screen.render()('Button', 'Retry recording').onPress();
  screen.failed(Object.assign(new Error('Account access changed'), { code: '42501' }));
  let get = screen.render();
  assert.equal(get('Field', 'Description').editable, false);
  get('Button', 'Retry recording').onPress();
  screen.failed(Object.assign(new Error('Already recorded'), { code: '23505' }));
  get = screen.render();
  assert.equal(get('Button', 'Retry recording'), undefined);
  assert.match(get('ErrorNotice').message, /Check Transactions/);
  get('Header').onSave();
  assert.deepEqual(screen.requests.map(({ input }) => input), Array.from({ length: 3 }, () => screen.requests[0].input));
  get('Button', 'Close').onPress();
  get = screen.render();
  assert.equal(get('LedgerActionDialog').visible, true);
  assert.equal(get('LedgerActionDialog').title, 'Close this entry?');
  get('Button', 'Close entry').onPress();
  screen.render();
  assert.deepEqual(screen.commands.at(-1), ['dismiss']);
});
