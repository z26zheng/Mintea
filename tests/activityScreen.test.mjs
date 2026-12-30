import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import test from 'node:test';
import ts from 'typescript';
import { hashKey, QueryClient } from '@tanstack/react-query';
import { dismissalHarness } from './support/iosDismissal.mjs';
import * as accountDisambiguation from '../apps/mintea/lib/accountDisambiguation.ts';
import * as categoryImpact from '../apps/mintea/lib/categoryImpact.ts';
import * as presentation from '../apps/mintea/components/transactionPresentation.ts';
import * as bulkPicker from '../apps/mintea/lib/bulkPicker.ts';
import * as segmentStyles from '../apps/mintea/lib/segmentStyles.ts';
import * as searchStyles from '../apps/mintea/lib/searchFieldStyles.ts';
import * as modalRouteFocus from '../apps/mintea/lib/modalRouteFocus.ts';
import * as recordingOutcome from '../apps/mintea/lib/recordedActivityOutcome.ts';
import * as deadlines from '../apps/mintea/lib/requestDeadline.ts';
import * as formKeyboard from '../apps/mintea/lib/formKeyboard.ts';

const coreRoot = new URL('../packages/core/src/', import.meta.url);
const editOutcomeUrl = new URL('../apps/mintea/lib/editedActivityOutcome.ts', import.meta.url);
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  if (context.parentURL === editOutcomeUrl.href && specifier === './recordedActivityOutcome') {
    return nextResolve(`${specifier}.ts`, context);
  }
  if (context.parentURL?.startsWith(coreRoot.href) && specifier.startsWith('.') && !specifier.endsWith('.ts')) {
    const source = existsSync(new URL(specifier + '.ts', context.parentURL)) ? specifier + '.ts' : specifier + '/index.ts';
    return nextResolve(source, context);
  }
  return nextResolve(specifier, context);
} });
const core = await import(new URL('index.ts', coreRoot));
const editOutcome = await import(editOutcomeUrl);
hooks.deregister();

const fileName = 'transactions.tsx';
const source = readFileSync(new URL(`../apps/mintea/app/(tabs)/${fileName}`, import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(`${source}\nexport { Transactions };`, {
  fileName, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
});
const require = createRequire(import.meta.url);
const day = '2026-12-21';
const accountId = 'b0c0f550-3472-4d84-a652-70060c0d8392';
const transaction = { id: 'row', date: day, currency: 'USD', amount_cents: -123, updated_at: day, is_hidden: true,
  is_pending: false, has_splits: false, transfer_pair_id: null, parent_id: null, tags: [] };

function* elements(node) {
  if (Array.isArray(node)) {
    for (const child of node) yield* elements(child);
  } else if (node && node.props) {
    yield node;
    yield* elements(node.props.children);
  }
}

function renderedText(node) {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(renderedText).join('');
  return node?.props ? renderedText(node.props.children) : '';
}

function emptyLedgerImport(screen) {
  return [...elements(screen.list()?.props.ListEmptyComponent)]
    .find(({ props }) => props.accessibilityLabel === 'Import transactions');
}

function activityScreen({ locale, params = {}, fontScale = 1, online = true, wide = true, width = 390, height = 768,
  effects = false, platform = 'web', motionAllowed = true, document, consumeActivitySearch,
  keyboardVisible = false, webViewport,
  accountActivity,
  routeKey = 'activity', initialScope = {}, access = { status: 'ready', revision: 0 },
  monitor = { getSnapshot: () => access }, } = {}) {
  const dismissal = dismissalHarness(platform);
  const slots = [];
  let index = 0;
  let hookCount;
  let tree;
  let queryKey;
  let queryEnabled;
  let queuedEffects = [];
  const layoutEffects = new Map();
  let timerId = 0;
  const timers = new Map();
  let frameId = 0;
  const frames = new Map();
  const nativeFocus = [];
  let viewer = { id: 'reader', household_id: 'household', timezone: 'UTC' };
  let sessionScope = initialScope;
  let sessionCurrent = true;
  let focused = true;
  const cache = new QueryClient();
  const profile = { isSuccess: true, data: viewer, refetch: async () => { reads.push('profile'); } };
  let reportingDay = day;
  const request = { variables: null, callbacks: null };
  const rpcCalls = [];
  let rpcResult;
  let rpcError;
  let editorRead;
  const client = { rpc(name, args) {
    rpcCalls.push({ name, args });
    const response = Promise.resolve({ data: rpcResult, error: rpcError ?? null });
    return Object.assign(response, {
      single: () => response,
      abortSignal: (signal) => {
        if (name === 'save_reviewed_transaction_edit') {
          assert.equal(signal.aborted, false);
          return response;
        }
        return { single: () => editorRead(signal) };
      },
    });
  } };
  const opened = [];
  const openDetails = [];
  const reads = [];
  const accountCatalog = { isSuccess: true, data: [{ id: accountId, name: 'Checking', visibility: 'family', household_id: 'household', currency: 'USD' }],
    refetch: async () => { reads.push('accounts'); } };
  const merchantCatalog = { isSuccess: true, data: [] };
  const categoryCatalog = { isSuccess: true, refetch: async () => { reads.push('categories'); },
    data: [{ id: 'expense', type: 'expense', name: 'Expenses',
      categories: [{ id: 'groceries', name: 'Groceries', system_key: null, group_id: 'expense', exclude_from_budget: false }] }] };
  const details = new Map();
  const receiptReads = new Map();
  let fetchReceipt = async () => { throw new Error('Unexpected receipt read'); };
  const page = { isSuccess: true, isFetching: false, isRefetching: false, hasNextPage: false,
    refetch: async () => { reads.push('page'); },
    fetchNextPage: async () => { reads.push('next page'); },
    data: { pages: [{ transactions: [transaction], merchants: [], tagIdsByTransaction: {} }] } };
  const sameDependencies = (first, second) => first && second && first.length === second.length &&
    first.every((value, at) => Object.is(value, second[at]));
  const navigation = { setParams(next) { Object.assign(params, next); } };
  function useState(initial) {
    const slot = index++;
    if (!(slot in slots)) slots[slot] = typeof initial === 'function' ? initial() : initial;
    return [slots[slot], (next) => { slots[slot] = typeof next === 'function' ? next(slots[slot]) : next; }];
  }
  const modules = {
    react: {
      useState,
      useRef: (value) => useState({ current: value })[0],
      useReducer(reducer, initial) {
        const [state, setState] = useState(initial);
        return [state, (action) => setState((current) => reducer(current, action))];
      },
      useLayoutEffect(effect, deps) {
        const slot = index++;
        const old = layoutEffects.get(slot);
        if (sameDependencies(old?.deps, deps)) return;
        queuedEffects.push(() => {
          old?.cleanup?.();
          layoutEffects.set(slot, { deps, cleanup: effect() });
        });
      },
      useEffect(effect, deps) {
        if (!effects) return;
        const slot = index++;
        const existing = slots[slot];
        if (sameDependencies(existing?.deps, deps)) return;
        queuedEffects.push(() => {
          existing?.cleanup?.();
          slots[slot] = { deps, cleanup: effect() };
        });
      },
      useMemo(calculate, deps) {
        if (!effects) return calculate();
        const slot = index++;
        if (sameDependencies(slots[slot]?.deps, deps)) return slots[slot].value;
        const value = calculate();
        slots[slot] = { deps, value };
        return value;
      },
      useSyncExternalStore: (_, read) => read(),
    },
    'react-native': {
      Pressable: 'Pressable', Text: 'Text', View: 'View', TextInput: 'TextInput', SectionList: 'SectionList',
      ScrollView: 'ScrollView', ActivityIndicator: 'ActivityIndicator', RefreshControl: 'RefreshControl', Platform: { OS: platform },
      Keyboard: { isVisible: () => keyboardVisible }, KeyboardAvoidingView: 'KeyboardAvoidingView',
      AccessibilityInfo: { sendAccessibilityEvent: (control, event) => nativeFocus.push({ control, event }) },
      useWindowDimensions: () => ({ width, fontScale, height }),
    },
    'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView' },
    '@expo/vector-icons/Ionicons': { __esModule: true, default: 'Ionicons' },
    '@tanstack/react-query': {
      hashKey,
      onlineManager: { isOnline: () => online },
      useQuery: (options) => {
        const { queryKey } = options;
        if (['recorded-activity-outcome', 'edited-activity-outcome'].includes(queryKey[0])) return { data: cache.getQueryData(queryKey) };
        if (queryKey[1] === 'activity-confirmation') {
          receiptReads.set(queryKey[2], options);
          return details.get(queryKey[2]) ?? {};
        }
        return ({ accounts: accountCatalog, profile, merchants: merchantCatalog, categories: { ...categoryCatalog } })[queryKey[0]] ?? { isSuccess: true, data: [] };
      },
      useInfiniteQuery: (options) => { queryKey = options.queryKey; queryEnabled = options.enabled !== false; return page; },
      useQueryClient: () => cache,
      useMutation: (callbacks) => ({
        mutate: (variables) => {
          callbacks.onMutate?.(variables);
          Object.assign(request, { variables, callbacks });
        },
        reset: () => {},
      }),
    },
    'expo-crypto': { randomUUID: () => 'category-check-id' },
    '@mintea/core': { ...core, hydrateTransactions: (rows) => rows, fetchTransaction: (_client, id, signal) => fetchReceipt(id, signal) },
    '../../lib/useReportingDate': { useReportingDate: () => reportingDay },
    '../../components/navigation/WorkspaceSearch': { useWorkspaceActivitySearch: () => consumeActivitySearch },
    '../../lib/auth': { useAuth: () => ({ client, session: { user: { id: viewer.id } }, sessionScope, isCurrentSession: () => sessionCurrent }) },
    '../../lib/accountAccessBoundary': { useAccountAccess: () => ({ managed: true, ...access, monitor: accessMonitor }) },
    '../../lib/accountDisambiguation': accountDisambiguation,
    '../../lib/routeModal': { useRouteModal: () => (route, opener, fallback) => {
      opened.push(route);
      openDetails.push({ opener, fallback });
    } },
    '../../lib/recordedActivityOutcome': recordingOutcome,
    '../../lib/requestDeadline': deadlines,
    '../../lib/editedActivityOutcome': editOutcome,
    '../../lib/breakpoints': { useBreakpoint: () => ({ isWide: wide, isCompact: !wide }) },
    '../../lib/useInlineFocus': { inlineEscape: (close) => ({ onKeyUp: ({ key }) => { if (key === 'Escape') close(); } }) },
    '../../lib/modalRouteFocus': modalRouteFocus,
    '../../lib/formKeyboard': { ...formKeyboard, decimalFormAmount: (amount) => formKeyboard.decimalFormAmount(amount, locale) },
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../../lib/useMotionAllowed': { useMotionAllowed: () => motionAllowed },
    '../../lib/useWebVisualViewport': { useWebVisualViewport: (enabled) => enabled ? webViewport : undefined },
    '../../lib/bulkPicker': bulkPicker,
    '../../lib/categoryImpact': categoryImpact,
    '../../lib/useIosDismissalRecovery': dismissal.hook,
    '../../lib/segmentStyles': segmentStyles,
    '../../lib/searchFieldStyles': searchStyles,
    'expo-router': { useIsFocused: () => focused, useLocalSearchParams: () => params, useNavigation: () => navigation,
      useRouter: () => ({ navigate: (route) => opened.push(route) }),
      useRoute: () => ({ key: routeKey }) },
    '../../components/transactionPresentation': presentation,
    '../../components/LedgerFilters': {
      LedgerDateFilter: 'LedgerDateFilter',
      LedgerAmountFilter: 'LedgerAmountFilter',
      LEDGER_PERIODS: [{ value: 'all', label: 'Any time' }, { value: 'YTD', label: 'This year' }],
    },
  };
  const exports = {};
  const accessMonitor = monitor.verifyAfterReturn ? monitor : Object.assign(monitor, { verifyAfterReturn: async () => {} });
  new Function('require', 'exports', 'setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame', 'document', outputText)((path) => modules[path] ??
    (path.startsWith('../../components/') ? new Proxy({}, { get: (_, name) => name }) : require(path)), exports,
  (callback) => { timers.set(++timerId, callback); return timerId; }, (id) => timers.delete(id),
  (callback) => { frames.set(++frameId, callback); return frameId; }, (id) => frames.delete(id), document);
  return {
    render({ flushEffects = true } = {}) {
      index = 0;
      queuedEffects = [];
      tree = exports.Transactions({ accountActivity });
      hookCount ??= index;
      assert.equal(index, hookCount, 'Activity must render the same hooks across access and navigation changes');
      if (flushEffects) this.flushEffects();
    },
    flushEffects() { queuedEffects.splice(0).forEach((effect) => effect()); },
    renderRoute() { index = 0; return exports.default({ accountActivity }); },
    dismissal,
    suspend() {
      dismissal.suspend();
      for (const { cleanup } of layoutEffects.values()) cleanup?.();
      layoutEffects.clear();
    },
    flushTimers() {
      const pending = [...timers.values()];
      timers.clear();
      pending.forEach((callback) => callback());
    },
    paint() {
      for (const [id, callback] of [...frames]) { frames.delete(id); callback(); }
    },
    nativeFocus,
    find(predicate) { return [...elements(tree)].find(predicate); },
    action(label) { return this.find(({ props }) => props.accessibilityLabel === label || props.label === label); },
    revealActivityActions() {
      const actions = this.action('Activity actions');
      if (actions && !actions.props['aria-expanded']) {
        actions.props.onPress();
        this.render();
      }
    },
    list() { return this.find(({ type }) => type === 'SectionList'); },
    summary() { return this.find(({ props }) => props.testID === 'activity-result-summary'); },
    measure(width, height = 0) {
      this.find(({ props }) => props.testID === 'activity-workspace').props.onLayout({ nativeEvent: { layout: { width, height } } });
    },
    setWebViewport(bounds) { webViewport = bounds; },
    resizeHeight(nextHeight) { height = nextHeight; },
    setViewer(id, household_id) { profile.data = viewer = { ...viewer, id, household_id }; },
    changeSession() { sessionScope = {}; },
    revokeSession() { sessionCurrent = false; },
    setFocused(value) { focused = value; },
    setDetail(entry, dataUpdatedAt = Date.now(), id = entry?.id) {
      const detail = { data: entry, isSuccess: true, isFetchedAfterMount: true, dataUpdatedAt };
      details.set(id, detail);
      return detail;
    },
    setFetchReceipt(fetch) { fetchReceipt = fetch; },
    receiptReads,
    deliverRecording(token, id, destinationAccountId) {
      return recordingOutcome.deliverRecordedActivity(cache, token,
        { viewerId: viewer.id, householdId: viewer.household_id, revision: access.revision, sessionScope },
        { id, accountId, ...(destinationAccountId ? { destinationAccountId } : {}) });
    },
    deliverEdit(token, entry, result = 'updated', sourceAccountId, undo) {
      editOutcome.deliverEditedActivity(cache, token,
        { viewerId: viewer.id, householdId: viewer.household_id, revision: access.revision, sessionScope }, entry, result, sourceAccountId, undo);
    },
    changeEditRemoval(id, kind, requestId) {
      editOutcome.updateEditedActivityRemoval(cache,
        { viewerId: viewer.id, householdId: viewer.household_id, revision: access.revision, sessionScope }, id, { kind, requestId });
    },
    setReportingDay(value) { reportingDay = value; },
    setOnline(value) { online = value; },
    setAccess(next) { Object.assign(access, next); },
    entryStatus() { return this.find(({ props }) => props.testID === 'transaction-entry-status')?.props.children; },
    filters() { return queryKey[1]; },
    queryEnabled() { return queryEnabled; },
    page,
    request,
    rpcCalls,
    setRpcResult(result) { rpcResult = result; },
    setRpcError(error) { rpcError = error; },
    setEditorRead(read) { editorRead = read; },
    opened,
    openDetails,
    reads,
    accountCatalog,
    merchantCatalog,
    categoryCatalog,
    profile,
  };
}

function assertAddRoute(route, selectedAccountId) {
  assert.equal(route.pathname, '/transaction/new');
  assert.equal(route.params.accountId, selectedAccountId);
  assert.equal(typeof route.params.activityReturn, 'string');
  assert.ok(route.params.activityReturn);
}

function assertAccountSetupRoute(route) {
  assert.equal(route.pathname, '/account/new');
  assert.equal(route.params.recordActivity, '1');
  assert.ok(route.params.activityReturn);
  return route.params.activityReturn;
}

function transactionComponents() {
  const modules = {
    'react-native': { Pressable: 'Pressable', View: 'View', Text: 'Text' },
    '../lib/theme': { useTheme: () => ({ colors: {} }) },
    '@mintea/core': core,
    '@expo/vector-icons/Ionicons': { __esModule: true, default: 'Icon' },
    './TransactionAmount': { TransactionAmount: 'Money' },
    './ActivityGlyph': { ActivityGlyph: 'ActivityGlyph' },
    './TagChip': { TagList: 'TagList' },
    './transactionPresentation': presentation,
  };
  function load(name) {
    const file = new URL(`../apps/mintea/components/${name}.tsx`, import.meta.url);
    const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
      fileName: file.pathname, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
    });
    const exports = {};
    new Function('require', 'exports', outputText)((specifier) => modules[specifier] ?? require(specifier), exports);
    return exports[name];
  }
  return { TransactionRow: load('TransactionRow'), TransactionAmount: load('TransactionAmount') };
}

test('Activity distinguishes both transfer accounts on phone and desktop and omits stale account labels', () => {
  const { TransactionRow } = transactionComponents();

  const twinId = 'ca0c0f55-0347-44d8-a652-70060c0d8392';
  for (const [platform, width] of [['web', 1040], ['ios', 320]]) {
    const screen = activityScreen({ platform, width, wide: width >= 800 });
    const checking = { ...screen.accountCatalog.data[0], name: 'Willow Checking', type: 'depository',
      visibility: 'private', owner_user_id: 'reader', is_manual: true };
    screen.accountCatalog.data = [checking, { ...checking, id: twinId }];
    const rows = [accountId, twinId].map((id, index) => ({ ...transaction, id: `transfer-${index}`, account_id: id,
      household_id: 'household', transfer_pair_id: 'pair', description: 'Transfer', is_hidden: false,
      amount_cents: index ? 1000 : -1000, account: { name: 'Stale account name' } }));
    screen.page.data.pages = [rows, [rows[0]]].map((transactions) => ({ transactions, merchants: [], tagIdsByTransaction: {} }));
    screen.render();
    screen.measure(width);
    screen.render();
    const list = screen.list().props;
    assert.equal(list.sections.flatMap((section) => section.data).length, 2);
    for (const [index, row] of rows.entries()) {
      const item = list.renderItem({ item: row }).props.children;
      assert.equal(item.props.ledgerColumns, platform === 'web');
      const display = TransactionRow(item.props);
      const accountLabel = `Willow Checking · Account ${index + 1}`;
      assert.ok(renderedText(display).includes(accountLabel));
      const accessible = [...elements(display)].find(({ type }) => type === 'Pressable').props.accessibilityLabel;
      assert.ok(accessible.includes(accountLabel));
      assert.doesNotMatch(accessible, /Stale account name/);
    }

    screen.accountCatalog.isFetching = true;
    screen.render();
    const pending = screen.list().props.renderItem({ item: rows[0] }).props.children;
    assert.equal(pending.props.accountLabel, undefined);
    assert.doesNotMatch(renderedText(TransactionRow(pending.props)), /Willow Checking|Stale account name/);
    screen.accountCatalog.isFetching = false;
    screen.accountCatalog.data = [{ ...checking, deleted_at: day }, { ...checking, id: twinId }];
    screen.render();
    assert.equal(screen.list().props.renderItem({ item: rows[0] }).props.children.props.accountLabel, undefined);
    assert.equal(screen.list().props.renderItem({ item: rows[1] }).props.children.props.accountLabel, 'Willow Checking');
  }
});

test('Activity gives an exact amount room to wrap without shrinking or displacing the merchant', () => {
  const { TransactionRow, TransactionAmount } = transactionComponents();
  const purchase = { ...transaction, household_id: 'household', is_hidden: false,
    description: 'Willow ceramics and pottery supplies', amount_cents: -Number.MAX_SAFE_INTEGER, currency: 'CAD' };
  const exact = '-CA$90,071,992,547,409.91';
  for (const [platform, width, fontScale] of [['web', 320, 1], ['ios', 390, 2], ['web', 1040, 1]]) {
    const wide = width >= 800;
    const screen = activityScreen({ platform, width, fontScale, wide });
    screen.render();
    screen.measure(width);
    screen.render();
    const item = screen.list().props.renderItem({ item: purchase }).props.children;
    assert.equal(item.props.ledgerColumns, wide);
    const row = TransactionRow(item.props).props.children[0];
    const merchant = row.props.children[0];
    const amount = row.props.children.at(-1);

    assert.ok(renderedText(merchant).includes(purchase.description));
    assert.ok(row.props.accessibilityLabel.includes(exact));
    if (wide) {
      assert.doesNotMatch(row.props.className, /\bflex-wrap\b/);
      assert.equal(amount.props.style.width, presentation.ledgerColumnWidths.amount);
    } else {
      assert.match(row.props.className, /\bflex-wrap\b/);
      assert.match(merchant.props.className, /min-w-\[50%\]/);
      assert.match(amount.props.className, /\bmax-w-full\b/);
    }
    const money = TransactionAmount(amount.props.children[0].props);
    assert.equal(renderedText(money), exact);
    assert.equal(money.props.accessibilityLabel, exact);
    assert.equal(money.props.numberOfLines, undefined);
    assert.equal(money.props.adjustsFontSizeToFit, undefined);
    assert.match(money.props.className, /\btext-right\b/);
  }
});

test('Activity names identical charges by their own date when focusing the rows', () => {
  const { TransactionRow } = transactionComponents();
  const screen = activityScreen({ width: 320, wide: false });
  const charge = { ...transaction, household_id: 'household', account_id: accountId, is_hidden: false,
    description: 'Willow monthly dues', amount_cents: -2995 };
  const charges = [charge, { ...charge, id: 'earlier-charge', date: '2026-11-21' }];
  screen.page.data.pages[0].transactions = charges;
  screen.render();
  const list = screen.list().props;
  const labels = list.sections.flatMap((section) => section.data).map((item) => {
    const row = TransactionRow(list.renderItem({ item }).props.children.props);
    return [...elements(row)].find(({ type }) => type === 'Pressable').props.accessibilityLabel;
  });
  assert.deepEqual(labels, [
    'Willow monthly dues, -$29.95, December 21, 2026, Uncategorized, Checking',
    'Willow monthly dues, -$29.95, November 21, 2026, Uncategorized, Checking',
  ]);
});

test('phone Activity keeps the canvas below the ledger and groups rows under sticky dates', () => {
  const { TransactionRow } = transactionComponents();
  const screen = activityScreen({ platform: 'android', width: 390, wide: false });
  const purchase = { ...transaction, household_id: 'household', account_id: accountId,
    description: 'Willow ceramics', is_hidden: false };
  screen.page.data.pages[0].transactions = [purchase, { ...purchase, id: 'second' },
    { ...purchase, id: 'yesterday', date: '2026-12-20' }];
  screen.render();
  const ledger = () => screen.find(({ props }) => props.testID === 'transaction-ledger');
  const list = screen.list().props;

  assert.doesNotMatch(ledger().props.className, /bg-white|dark:bg-ink-900/);
  assert.equal(list.stickySectionHeadersEnabled, true);
  assert.deepEqual(list.contentContainerStyle, { paddingHorizontal: 16, paddingBottom: 32 });
  assert.equal(list.sections.length, 2);
  for (const section of list.sections) {
    const dateHeader = list.renderSectionHeader({ section });
    assert.match(dateHeader.props.className, /border-x .*bg-ink-50 px-3 .*dark:bg-ink-950 sm:px-4/);
    assert.equal(dateHeader.props.children[0].props.accessibilityRole, 'header');
    assert.ok([...elements(dateHeader)].some(({ type, props }) => type === 'TransactionAmount' && props.alignRight));
    section.data.forEach((item, index) => {
      const row = list.renderItem({ item, index, section });
      assert.match(row.props.className, /border-x .*bg-white .*dark:bg-ink-900/);
      assert.equal(row.props.className.includes('rounded-t-2xl'), index === 0);
      assert.equal(row.props.className.includes('rounded-b-2xl'), index === section.data.length - 1);
      const button = TransactionRow(row.props.children.props).props.children[0];
      assert.match(button.props.className, /px-3 .*sm:px-4 .*min-h-\[68px\] flex-wrap items-start/);
    });
  }

  screen.page.data.pages[0].transactions = [];
  screen.render();
  assert.doesNotMatch(ledger().props.className, /bg-white|dark:bg-ink-900/);
  assert.match(renderedText(screen.list().props.ListEmptyComponent), /No transactions yet/);

  for (const [width, wide, gutter] of [[320, false, 16], [390, false, 16], [768, true, 0], [1260, true, 0]]) {
    const web = activityScreen({ platform: 'web', width, wide });
    web.page.data.pages[0].transactions = [purchase];
    web.render();
    const list = web.list().props;
    assert.deepEqual(list.style, { flex: 1, minHeight: 0 });
    assert.deepEqual(list.contentContainerStyle, { paddingHorizontal: gutter, paddingBottom: 32 });
    assert.equal(list.stickySectionHeadersEnabled, true);
  }
});

test('Activity account filters and merchant search use the same qualified labels and keep filters keyed by ID', () => {
  const twinId = 'ca0c0f55-0347-44d8-a652-70060c0d8392';
  const screen = activityScreen({ platform: 'ios', wide: false, params: { accountId } });
  const checking = { ...screen.accountCatalog.data[0], name: 'Willow Checking', type: 'depository',
    visibility: 'private', owner_user_id: 'reader', is_manual: true };
  screen.accountCatalog.data = [checking, { ...checking, id: twinId }];
  screen.merchantCatalog.data = [accountId, twinId].map((id, index) => ({ id: `merchant-${index}`, name: 'Market', account_id: id }));
  screen.render();
  screen.find(({ props }) => props.accessibilityLabel?.startsWith('Transaction filters')).props.onPress();
  screen.render();
  const filter = (name) => screen.find(({ props }) => props.testID === `filter-chip-${name}`).props;
  const sheet = () => screen.find(({ type }) => type === 'MultiSelectSheet').props;
  filter('accounts').onPress();
  screen.render();
  assert.deepEqual(sheet().options.map(({ id, label }) => [id, label]),
    [[accountId, 'Willow Checking · Account 1'], [twinId, 'Willow Checking · Account 2']]);
  assert.deepEqual(sheet().selected, [accountId]);
  sheet().onChange([twinId]);
  sheet().onClose();
  screen.render();
  assert.equal(filter('accounts').label, 'Willow Checking · Account 2');
  assert.deepEqual(screen.filters().accountIds, [twinId]);
  filter('merchants').onPress();
  screen.render();
  assert.deepEqual(sheet().options.map(({ label, sublabel }) => [label, sublabel]),
    [['Market', 'Willow Checking · Account 1'], ['Market', 'Willow Checking · Account 2']]);
});

test('Activity mounts the removal review for the current verified workspace only', () => {
  const screen = activityScreen();
  const review = () => screen.find(({ type }) => type === 'RecentManualRemoval')?.props;
  screen.render();
  assert.equal(review().viewerId, 'reader');
  assert.equal(review().householdId, 'household');
  assert.equal(review().accounts, screen.accountCatalog.data);
  for (const state of ['isFetching', 'isPaused', 'isPlaceholderData']) {
    screen.accountCatalog[state] = true;
    screen.render();
    assert.equal(review().accounts, undefined);
    screen.accountCatalog[state] = false;
  }
  screen.profile.data = { ...screen.profile.data, id: 'former-reader' };
  screen.render();
  assert.equal(review(), undefined);
  screen.setViewer('next-reader', 'next-household');
  screen.render();
  assert.equal(review().viewerId, 'next-reader');
  assert.equal(review().householdId, 'next-household');
});

test('family Activity gives four scopes two rows at large text and retains the selected scope through resize', () => {
  const screen = activityScreen({ platform: 'android', width: 432, fontScale: 2, wide: false });
  screen.render();
  for (const label of ['Activity', 'Needs review', 'Assigned to me', 'Hidden']) {
    assert.match(screen.action(label).props.className, /basis-\[48%\]/);
  }
  const assigned = () => screen.action('Assigned to me');
  assert.equal(renderedText(assigned()), 'Assigned');
  assigned().props.onPress();
  screen.render();
  assert.equal(assigned().props.accessibilityState.selected, true);
  screen.measure(700);
  screen.render();
  assert.equal(assigned().props.accessibilityState.selected, true);
  assert.doesNotMatch(assigned().props.className, /basis-/);
  screen.action('Activity').props.onPress();
  screen.accountCatalog.data[0].visibility = 'private';
  screen.measure(432);
  screen.render();
  assert.equal(assigned(), undefined);
  assert.doesNotMatch(screen.action('Hidden').props.className, /basis-/);
});

test('Activity waits for the household year before loading a relative range', async () => {
  const screen = activityScreen();
  const verifiedProfile = screen.profile.data;
  Object.assign(screen.profile, { data: undefined, isSuccess: false });
  screen.render();
  assert.equal(screen.list().props.sections[0].title, 'December 21, 2026');

  screen.find(({ props }) => props.testID === 'transaction-filters').props.onPress();
  screen.render();
  screen.find(({ props }) => props.testID === 'filter-chip-period').props.onPress();
  screen.render();
  screen.find(({ type }) => type === 'LedgerDateFilter').props.apply('YTD', null);
  screen.render();
  assert.equal(screen.queryEnabled(), false);
  assert.equal(screen.list(), undefined);

  screen.profile.isError = true;
  screen.render();
  assert.equal(screen.queryEnabled(), false);
  const retry = screen.find(({ props }) => props.message === 'Could not load the reporting time zone.').props.onRetry;
  await retry();
  assert.deepEqual(screen.reads, ['profile']);

  Object.assign(screen.profile, { data: verifiedProfile, isSuccess: true, isError: false });
  screen.setReportingDay('2026-12-31');
  screen.render();
  assert.equal(screen.queryEnabled(), true);
  assert.equal(screen.filters().startDate, '2026-01-01');
  assert.equal(screen.filters().endDate, '2026-12-31');
});

test('reapplying canonical amount bounds preserves the opened saved search and exact query scope', () => {
  const screen = activityScreen();
  screen.render();
  const savedSearches = () => screen.find(({ type }) => type === 'ActivitySavedSearches').props;
  const settings = { ...savedSearches().draft, accountIds: [accountId], minCents: 123400, maxCents: 900125 };
  savedSearches().onOpen({ id: 'saved-amount-search', revision: day }, settings);
  screen.render();
  const openedFilters = screen.filters();
  assert.deepEqual(openedFilters.accountIds, [accountId]);
  assert.equal(openedFilters.minCents, 123400);
  assert.equal(openedFilters.maxCents, 900125);
  assert.equal(openedFilters.savedActivitySearch.id, 'saved-amount-search');

  screen.find(({ props }) => props.testID === 'edit-filter-amount').props.onPress();
  screen.render();
  const edit = screen.find(({ type }) => type === 'LedgerAmountFilter').props;
  assert.deepEqual(edit.range, { min: '1,234', max: '9,001.25' });
  edit.apply({ min: '1234', max: '9001.25' });
  screen.render();
  assert.deepEqual(screen.filters(), openedFilters);
  assert.deepEqual(savedSearches().draft, settings);
  assert.equal(savedSearches().activeId, 'saved-amount-search');
});

test('an exact amount keeps the identified account, review scope, and dates while honoring an explicit sign', () => {
  const params = { accountId, review: '1', startDate: '2026-12-01', endDate: '2026-12-21' };
  const screen = activityScreen({ params, platform: 'android', width: 320, wide: false });
  const [account] = screen.accountCatalog.data;
  screen.accountCatalog.data = [{ ...account, mask: '1010' }, { ...account, id: 'same-name', mask: '2020' }];
  screen.render();
  screen.action('Search transactions').props.onSubmitEditing({ nativeEvent: { text: '−$24.83' } });
  screen.render();
  assert.equal(screen.filters().search, '−$24.83');
  screen.action('Find exact amount · Across currencies · Money out').props.onPress();
  screen.render();
  assert.deepEqual(screen.filters(), {
    includeRowReferences: true, needsReview: true, accountIds: [accountId], direction: 'expense',
    startDate: '2026-12-01', endDate: '2026-12-21', minCents: 2483, maxCents: 2483,
  });
  assert.equal(screen.action('Search transactions').props.value, '');
  assert.ok(screen.action('Edit amount filter: Exactly 24.83'));
  assert.deepEqual(params, { accountId, review: '1', startDate: '2026-12-01', endDate: '2026-12-21' });
});

test('exact amount accepts displayed grouped prices on a comma keyboard without reinterpreting ambiguous input', () => {
  for (const [text, expected] of [['-$1,234.50', 123450], ['−$1,234,567.89', 123456789], ['-12,34', 1234],
    ['-1,234', null], ['-0,005', null], ['-1,23.45', null], ['-01,234.50', null], ['-1,234.005', null]]) {
    const screen = activityScreen({ locale: 'de-DE' });
    screen.render();
    screen.action('Search transactions').props.onSubmitEditing({ nativeEvent: { text } });
    screen.render();
    const shortcut = screen.action(text.includes('$') ? 'Find exact amount · Across currencies · Money out' : 'Find exact amount · Money out');
    if (expected === null) {
      assert.equal(shortcut, undefined, text);
      assert.equal(screen.filters().search, text);
      continue;
    }
    assert.ok(shortcut, text);
    shortcut.props.onPress();
    screen.render();
    assert.equal(screen.filters().direction, 'expense');
    assert.equal(screen.filters().minCents, expected);
    assert.equal(screen.filters().maxCents, expected);
  }
});

test('pasted ambiguous symbols clearly offer the same amount across currencies with strict sign and grouping', () => {
  const screen = activityScreen();
  screen.render();
  for (const text of ['-$24.83', '−¥24.83', '£-24.83', '₩ -24.83']) {
    screen.action('Search transactions').props.onSubmitEditing({ nativeEvent: { text } });
    screen.render();
    assert.equal(screen.filters().search, text);
    screen.action('Find exact amount · Across currencies · Money out').props.onPress();
    screen.render();
    assert.deepEqual(screen.filters(), { includeRowReferences: true, direction: 'expense', minCents: 2483, maxCents: 2483 });
  }
  for (const text of ['--CA$24.83', '-CHF -12.34', '-€+24.83', 'CA$24.83 USD', '€1,23.45', 'CA$1,234.567', 'abc24.83']) {
    screen.action('Search transactions').props.onSubmitEditing({ nativeEvent: { text } });
    screen.render();
    assert.equal(screen.find(({ props }) => props.label?.startsWith('Find exact amount')), undefined, text);
    assert.equal(screen.filters().search, text);
  }
});

test('exact amount fills standard saved-search filters and unsigned values retain direction', () => {
  const screen = activityScreen();
  screen.render();
  function searchAsAmount(text, label) {
    screen.action('Search transactions').props.onSubmitEditing({ nativeEvent: { text } });
    screen.render();
    screen.action(label).props.onPress();
    screen.render();
  }
  searchAsAmount('+12,34', 'Find exact amount · Money in');
  assert.equal(screen.filters().direction, 'income');
  assert.equal(screen.filters().minCents, 1234);
  assert.equal(screen.filters().maxCents, 1234);
  searchAsAmount('28.50', 'Find exact amount');
  const panel = screen.find(({ type }) => type === 'ActivitySavedSearches').props;
  assert.equal(panel.draft.query, '');
  assert.equal(panel.draft.direction, 'income');
  assert.equal(panel.draft.minCents, 2850);
  assert.equal(panel.draft.maxCents, 2850);
  const saved = { id: 'exact', name: 'Incoming 28.50', revision: day };
  panel.onOpen(saved, panel.draft);
  screen.render();
  assert.equal(screen.filters().savedActivitySearch.id, saved.id);
  assert.equal(screen.filters().minCents, 2850);
  screen.action('Search transactions').props.onSubmitEditing({ nativeEvent: { text: '7-Eleven' } });
  screen.render();
  assert.equal(screen.action('Find exact amount'), undefined);
  assert.equal(screen.filters().search, '7-Eleven');
});

test('pasted visible currency amounts narrow the exact search without changing its other filters', () => {
  const params = { accountId, review: '1', startDate: '2026-12-01', endDate: '2026-12-21' };
  const screen = activityScreen({ params, platform: 'android', width: 320, wide: false, locale: 'de-DE' });
  screen.render();
  for (const [text, label, currency, cents, direction] of [
    ['−CA$1,234.56', 'Find exact amount · CAD · Money out', 'CAD', 123456, 'expense'],
    ['-€12.34', 'Find exact amount · EUR · Money out', 'EUR', 1234, 'expense'],
    [presentation.formatTransactionAmount(-600, 'PHP'), 'Find exact amount · PHP · Money out', 'PHP', 600, 'expense'],
    ['CHF -12.34', 'Find exact amount · CHF · Money out', 'CHF', 1234, 'expense'],
    ['+12,34 CHF', 'Find exact amount · CHF · Money in', 'CHF', 1234, 'income'],
    ['JPY\u00a055.00', 'Find exact amount · JPY', 'JPY', 5500, 'income'],
    ['28.50', 'Find exact amount · JPY', 'JPY', 2850, 'income'],
  ]) {
    screen.action('Search transactions').props.onSubmitEditing({ nativeEvent: { text } });
    screen.render();
    screen.action(label).props.onPress();
    screen.render();
    assert.deepEqual(screen.filters(), {
      includeRowReferences: true, needsReview: true, accountIds: [accountId], startDate: params.startDate,
      endDate: params.endDate, minCents: cents, maxCents: cents, currency, direction,
    });
  }
  const panel = screen.find(({ type }) => type === 'ActivitySavedSearches').props;
  assert.equal(panel.draft.currency, 'JPY');
  assert.match(panel.summarize(panel.draft), /Exactly JPY 28\.50/);
  assert.ok(screen.action('Edit amount and currency filter: Exactly JPY 28.50'));
  panel.onOpen({ id: 'saved', revision: day, name: 'Yen amount' }, panel.draft);
  screen.render();
  assert.equal(screen.filters().savedActivitySearch.id, 'saved');
  assert.equal(screen.filters().currency, 'JPY');
  screen.action('Edit amount and currency filter: Exactly JPY 28.50').props.onPress();
  screen.render();
  const editor = screen.find(({ type }) => type === 'LedgerAmountFilter').props;
  assert.equal(editor.range.currency, 'JPY');
  editor.apply({ ...editor.range, currency: 'CAD' });
  screen.render();
  assert.equal(screen.filters().savedActivitySearch, undefined);
  assert.equal(screen.filters().currency, 'CAD');
  screen.action('Remove amount and currency filter: Exactly CAD 28.50').props.onPress();
  screen.render();
  assert.equal(screen.filters().currency, undefined);
  assert.equal(screen.filters().minCents, undefined);
  assert.equal(screen.filters().needsReview, true);
});

test('conflicting or invalid denominations do not become an exact currency filter', () => {
  const screen = activityScreen();
  screen.render();
  for (const text of ['-CHF -12.34', '-€+12.34', 'CA$12.34 USD', 'CA$1,234.567', 'abc12.34']) {
    screen.action('Search transactions').props.onSubmitEditing({ nativeEvent: { text } });
    screen.render();
    assert.equal(screen.find(({ props }) => props.label?.startsWith('Find exact amount')), undefined, text);
    assert.deepEqual(screen.filters(), { includeRowReferences: true, search: text });
  }
});

test('an ambiguous symbol explicitly offers to clear a different currency from an earlier search', () => {
  const screen = activityScreen();
  screen.render();
  for (const [text, label, currency] of [
    ['CHF 12.34', 'CHF', 'CHF'], ['¥12.34', 'Across currencies', undefined],
    ['CA$12.34', 'CAD', 'CAD'], ['£12.34', 'Across currencies', undefined],
  ]) {
    const previousCurrency = screen.filters().currency;
    screen.action('Search transactions').props.onSubmitEditing({ nativeEvent: { text } });
    screen.render();
    assert.equal(screen.filters().currency, previousCurrency);
    screen.action(`Find exact amount · ${label}`).props.onPress();
    screen.render();
    assert.equal(screen.filters().currency, currency);
    assert.equal(screen.filters().minCents, 1234);
    assert.equal(screen.filters().maxCents, 1234);
  }
});

test('a stale exact-amount shortcut cannot replace a new query or cross a session replacement', () => {
  const screen = activityScreen();
  screen.render();
  screen.action('Search transactions').props.onSubmitEditing({ nativeEvent: { text: '9.50' } });
  screen.render();
  const apply = screen.action('Find exact amount').props.onPress;
  screen.action('Search transactions').props.onSubmitEditing({ nativeEvent: { text: 'Coffee' } });
  apply();
  screen.render();
  assert.deepEqual(screen.filters(), { includeRowReferences: true, search: 'Coffee' });

  const route = activityScreen();
  assert.equal(route.renderRoute().key, '0');
  route.changeSession();
  assert.equal(route.renderRoute(), null);
  assert.equal(route.renderRoute().key, '1');
});

test('Activity offers account setup only for a verified household without a transaction destination', () => {
  const screen = activityScreen();
  const [bank] = screen.accountCatalog.data;
  screen.page.data.pages[0].transactions = [];
  for (const [data, help] of [[[], /cash, checking/], [[{ ...bank, type: 'real_estate' }], /Properties track/],
    [[{ ...bank, currency: 'JPY' }], /two decimal places/]]) {
    screen.accountCatalog.data = data;
    screen.render();
    screen.action('Import transactions').props.onPress({ currentTarget: {} });
    assert.equal(screen.opened.at(-1), '/import');
    screen.action('Add manual account').props.onPress({ currentTarget: {} });
    assertAccountSetupRoute(screen.opened.at(-1));
    assert.match(renderedText(screen.list().props.ListEmptyComponent), help);
  }
  for (const status of [{ data: [bank] }, { data: [], isFetching: true }, { data: [], isPaused: true },
    { data: [], isSuccess: false, isError: true }, { data: [{ ...bank, household_id: 'previous' }] }]) {
    Object.assign(screen.accountCatalog, { isSuccess: true, isError: false, isFetching: false, isPaused: false }, status);
    screen.render();
    assert.equal(screen.action('Add manual account'), undefined);
    const add = screen.action('Add transaction');
    const previousCount = screen.opened.length;
    add.props.onPress({ currentTarget: {} });
    if (status.data[0] === bank) assertAddRoute(screen.opened.at(-1));
    else {
      assert.equal(add.props.disabled, true);
      assert.equal(screen.opened.length, previousCount);
    }
  }
});

test('Activity directs readers with only hidden eligible accounts to Accounts', () => {
  const screen = activityScreen({ width: 320, wide: false, effects: true });
  const [bank] = screen.accountCatalog.data;
  const hidden = { ...bank, id: 'hidden-ledger', name: 'Private account', is_hidden: true };
  screen.page.data.pages[0].transactions = [];
  screen.accountCatalog.data = [hidden];
  screen.render();
  assert.match(renderedText(screen.list().props.ListEmptyComponent), /Hidden/);
  assert.equal(screen.action('Add manual account'), undefined);
  screen.action('Review accounts').props.onPress({ currentTarget: {} });
  assert.deepEqual(screen.opened, [{ pathname: '/(tabs)/accounts', params: { currency: 'combined', reviewHidden: '1' } }]);

  screen.accountCatalog.data = [hidden, bank];
  screen.render();
  assert.equal(screen.action('Review accounts'), undefined);
  screen.action('Add transaction').props.onPress({ currentTarget: {} });
  assertAddRoute(screen.opened.at(-1));
});

test('adding from a single account view calls for an explicit choice when that account is unavailable', () => {
  const screen = activityScreen({ params: { accountId } });
  const [checking] = screen.accountCatalog.data;
  const savings = { ...checking, id: 'other', name: 'Savings' };
  screen.accountCatalog.data = [checking, savings];
  const openAdd = () => {
    screen.render();
    screen.action('Add transaction').props.onPress({ currentTarget: {} });
    return screen.opened.at(-1);
  };
  const eligible = openAdd();
  assertAddRoute(eligible, accountId);
  assert.equal(eligible.params.accountUnavailable, undefined);
  checking.is_hidden = true;
  const hidden = openAdd();
  assertAddRoute(hidden);
  assert.equal(hidden.params.accountUnavailable, '1');
  screen.accountCatalog.isPaused = true;
  const beforePause = screen.opened.length;
  openAdd();
  assert.equal(screen.action('Add transaction').props.disabled, true);
  assert.equal(screen.opened.length, beforePause);
});

test('Transactions offers a named import path and keeps Add one click away on desktop and small phones', () => {
  for (const [platform, width, fontScale, label] of [
    ['web', 1040, 1, 'Import transactions'], ['web', 320, 1, 'Import transactions'], ['web', 390, 1, 'Import'],
    ['ios', 320, 2, 'Import transactions'], ['android', 360, 2, 'Import transactions'],
  ]) {
    const screen = activityScreen({ platform, width, fontScale, wide: width >= 768 });
    screen.render();
    screen.measure(width);
    screen.render();
    const compactActions = screen.action('Activity actions');
    if (compactActions) {
      assert.equal(screen.action('Import transactions'), undefined);
      assert.equal(renderedText(compactActions), 'Actions');
      assert.equal(compactActions.props['aria-expanded'], false);
      screen.revealActivityActions();
    }
    const importAction = screen.action('Import transactions');
    const addAction = screen.action('Add transaction');
    const refreshAction = screen.action('Refresh transactions');
    assert.equal(importAction.props.accessibilityRole, 'button');
    assert.equal(renderedText(importAction), label);
    assert.match(importAction.props.className, /min-h-11 min-w-11/);
    assert.match(addAction.props.className, /min-h-11 min-w-11/);
    const header = screen.find(({ props }) => Array.isArray(props.children) &&
      props.children.some((node) => node?.props?.children === 'Transactions'));
    // The UI proxy returns the export name for the shared phone styles.
    assert.match(header.props.className, width < 768 ? /compactPageRow px-4/ : /flex-wrap/);
    if (width < 768) assert.match(header.props.children[0].props.className, fontScale === 2 ? /text-2xl/ : /compactPageTitle/);
    const [, profile, actions] = header.props.children;
    assert.equal(profile.type, 'ProfileShortcut');
    assert.deepEqual(profile.props, { placement: 'header', current: 'transactions' });
    assert.equal(renderedText(addAction), width / fontScale < 320 ? 'Add' : 'Add transaction');
    assert.equal(addAction.props.accessibilityLabel, 'Add transaction');
    assert.match(actions.props.className, /flex-wrap/);
    assert.deepEqual(actions.props.children.filter(Boolean), compactActions ? [addAction, screen.action('Activity actions')] : width < 480
      ? [addAction, refreshAction, importAction, screen.action('Select transactions')]
      : [refreshAction, importAction, addAction]);
    const heading = header.props.children[0];
    const fallback = {};
    heading.props.ref.current = fallback;
    if (compactActions) screen.action('Activity actions').props.ref.current = { role: 'activity-actions' };
    const opener = {};
    const filters = screen.filters();
    importAction.props.onPress({ currentTarget: opener });
    addAction.props.onPress({ currentTarget: {} });
    assert.equal(screen.opened.length, 2);
    assert.equal(screen.opened[0], '/import');
    assertAddRoute(screen.opened[1]);
    assert.equal(screen.openDetails[0].opener, compactActions ? compactActions.props.ref.current : opener);
    assert.equal(screen.openDetails[0].fallback(), compactActions ? compactActions.props.ref.current : fallback);
    if (compactActions) {
      screen.render();
      assert.equal(screen.action('Activity actions').props['aria-expanded'], false);
      assert.equal(screen.action('Import transactions'), undefined);
    }
    assert.deepEqual(screen.filters(), filters);
  }
});

test('a narrow empty Activity gives statement import one visible entry across text sizes', () => {
  for (const [platform, width, fontScale] of [['web', 375, 1], ['ios', 390, 2], ['android', 320, 2]]) {
    const screen = activityScreen({ platform, width, fontScale, wide: false });
    screen.page.data.pages[0].transactions = [];
    screen.render();
    const empty = screen.list().props.ListEmptyComponent;
    assert.match(renderedText(empty), /No transactions yet.*Import a statement or add a transaction by hand\..*CSV, OFX, QFX, QBO and CAMT\.053/);
    const button = emptyLedgerImport(screen);
    assert.equal(button.props.accessibilityRole, 'button');
    assert.equal(button.props.disabled, false);
    assert.equal(renderedText(button), 'Import transactions');
    assert.match(button.props.className, /min-h-11 min-w-11 max-w-full.*dark:bg-mint-950.*ios:min-h-\[44px\].*android:min-h-\[48px\].*web:!min-h-\[44px\].*focus-visible:ring-2/);
    assert.equal(screen.action('Import transactions'), undefined);
    const opener = {};
    const filters = screen.filters();
    screen.revealActivityActions();
    assert.ok(screen.action('Refresh transactions'));
    assert.equal(screen.action('Import transactions'), undefined);
    emptyLedgerImport(screen).props.onPress({ currentTarget: opener });
    screen.render();
    assert.deepEqual(screen.opened, ['/import']);
    assert.equal(screen.openDetails[0].opener, opener);
    assert.deepEqual(screen.filters(), filters);
    assert.equal(screen.action('Activity actions').props['aria-expanded'], false);
  }

  const web = activityScreen({ width: 376, wide: false });
  web.page.data.pages[0].transactions = [];
  web.render();
  assert.ok(web.action('Import transactions'));
  assert.equal(emptyLedgerImport(web), undefined);
  web.measure(375);
  web.render();
  assert.ok(emptyLedgerImport(web));
  assert.equal(web.action('Import transactions'), undefined);
  web.measure(480);
  web.find(({ props }) => props.testID === 'activity-text-scale').props.onLayout({ nativeEvent: { layout: { width: 32 } } });
  web.render();
  assert.ok(emptyLedgerImport(web));
  assert.equal(web.action('Import transactions'), undefined);
});

test('Activity only promotes import for a verified empty household ledger', () => {
  const cases = [
    ['account filter', { params: { accountId } }],
    ['invalid link', { params: { accountId: 'invalid' } }],
    ['review', { params: { review: '1' } }],
    ['hidden', { params: { visibility: 'hidden' } }],
    ['one account', { accountActivity: { id: accountId } }, (screen) => {
      screen.profile.isFetchedAfterMount = true;
      screen.accountCatalog.isFetchedAfterMount = true;
    }],
    ['offline', { online: false }],
    ['verifying access', { access: { status: 'checking', revision: 1 } }],
    ['unverified page', {}, (screen) => Object.assign(screen.page, { isStale: true, isFetchedAfterMount: false })],
    ['page placeholder', {}, (screen) => { screen.page.isPlaceholderData = true; }],
    ['page refresh', {}, (screen) => { screen.page.isFetching = true; }],
    ['failed page', {}, (screen) => Object.assign(screen.page, { isSuccess: false, isError: true })],
    ['more pages', {}, (screen) => { screen.page.hasNextPage = true; }],
    ['accounts refresh', {}, (screen) => { screen.accountCatalog.isFetching = true; }],
    ['previous household', {}, (screen) => { screen.accountCatalog.data[0].household_id = 'previous'; }],
    ['removed accounts', {}, (screen) => { screen.accountCatalog.data[0].deleted_at = day; }],
  ];
  for (const [label, options, configure] of cases) {
    const screen = activityScreen({ width: 320, wide: false, ...options });
    screen.page.data.pages[0].transactions = [];
    configure?.(screen);
    screen.render();
    if (label === 'one account') assert.ok(screen.list());
    assert.equal(emptyLedgerImport(screen), undefined, label);
  }

  const search = activityScreen({ width: 320, wide: false });
  search.page.data.pages[0].transactions = [];
  search.render();
  assert.ok(emptyLedgerImport(search));
  const field = search.action('Search transactions');
  field.props.onChangeText('Cove Coffee');
  search.render();
  assert.equal(emptyLedgerImport(search), undefined);
  field.props.onSubmitEditing({ nativeEvent: { text: 'Cove Coffee' } });
  search.render();
  assert.match(renderedText(search.list().props.ListEmptyComponent), /No matching transactions/);
  assert.equal(emptyLedgerImport(search), undefined);
  search.revealActivityActions();
  assert.equal(search.action('Import transactions').props.disabled, false);
});

test('the empty ledger import rejects an obsolete press', () => {
  for (const change of [
    (screen) => screen.revokeSession(),
    (screen) => screen.setAccess({ revision: 1 }),
    (screen) => screen.setAccess({ status: 'checking' }),
    (screen) => screen.setOnline(false),
    (screen) => screen.suspend(),
    (screen) => screen.action('Search transactions').props.onChangeText('New search'),
    (screen) => { screen.changeSession(); screen.render(); },
    (screen) => { screen.page.data.pages[0].transactions = [transaction]; screen.render(); },
    (screen) => { screen.accountCatalog.isPaused = true; screen.render(); },
  ]) {
    const screen = activityScreen({ width: 320, wide: false });
    screen.page.data.pages[0].transactions = [];
    screen.render();
    const button = emptyLedgerImport(screen);
    change(screen);
    button.props.onPress({ currentTarget: {} });
    assert.deepEqual(screen.opened, []);
  }
});

test('closing import from an empty Activity restores focus through the current layout', () => {
  class Control {
    ownerDocument = document;
    isConnected = true;
    closest() { return null; }
    getClientRects() { return [{}]; }
    focus() { document.activeElement = this; }
    scrollIntoView() {}
  }
  const document = { visibilityState: 'visible', body: {}, querySelectorAll: () => [],
    defaultView: { HTMLElement: Control, getComputedStyle: () => ({ visibility: 'visible' }) } };
  const screen = activityScreen({ width: 320, wide: false, document });
  screen.page.data.pages[0].transactions = [];
  screen.render();
  const button = emptyLedgerImport(screen);
  const opener = new Control();
  button.props.ref.current = opener;
  const menu = new Control();
  const menuRef = screen.action('Activity actions').props.ref;
  menuRef.current = menu;
  button.props.onPress({ currentTarget: opener });
  const [returnFocus] = screen.openDetails;
  assert.equal(modalRouteFocus.focusReturnedControl(returnFocus, document), 'focused');
  assert.equal(document.activeElement, opener);

  // A saved statement makes the ledger nonempty and its old opener disappears.
  screen.page.data.pages[0].transactions = [transaction];
  screen.render();
  opener.isConnected = false;
  document.activeElement = document.body;
  assert.equal(modalRouteFocus.focusReturnedControl(returnFocus, document), 'focused');
  assert.equal(document.activeElement, menu);

  screen.measure(390);
  screen.render();
  menu.isConnected = false;
  menuRef.current = null;
  const headerImport = new Control();
  screen.action('Import transactions').props.ref.current = headerImport;
  document.activeElement = document.body;
  assert.equal(modalRouteFocus.focusReturnedControl(returnFocus, document), 'focused');
  assert.equal(document.activeElement, headerImport);
});

test('Transactions refreshes the current saved search from its header or a native pull', () => {
  for (const platform of ['web', 'ios', 'android']) {
    const screen = activityScreen({ platform });
    screen.render();
    const saved = screen.find(({ type }) => type === 'ActivitySavedSearches').props;
    saved.onOpen({ id: 'saved', revision: day, name: 'Groceries to review' }, {
      ...saved.draft, query: 'groceries', scope: 'review', accountIds: [accountId],
    });
    screen.render();
    const reviewed = screen.filters();
    const refresh = screen.action('Refresh transactions');
    assert.equal(refresh.props.disabled, false);
    assert.deepEqual(reviewed.savedActivitySearch, { id: 'saved', revision: day, householdId: 'household' });
    if (platform === 'web') {
      assert.equal(screen.list().props.refreshControl, undefined);
      refresh.props.onPress();
    } else {
      const pull = screen.list().props.refreshControl;
      assert.equal(pull.type, 'RefreshControl');
      pull.props.onRefresh();
    }
    assert.deepEqual(screen.reads, ['page']);
    screen.render();
    assert.deepEqual(screen.filters(), reviewed);
    assert.ok(screen.list());

    Object.assign(screen.page, { isFetching: true, isRefetching: true });
    screen.render();
    const refreshing = screen.action('Refresh transactions');
    assert.deepEqual(refreshing.props.accessibilityState, { disabled: true, busy: true });
    assert.ok([...elements(refreshing)].some(({ type }) => type === 'ActivityIndicator'));
    refreshing.props.onPress();
    if (platform !== 'web') {
      assert.equal(screen.list().props.refreshControl.props.refreshing, true);
      screen.list().props.refreshControl.props.onRefresh();
    }
    assert.deepEqual(screen.reads, ['page']);
  }
});

test('refresh offers static busy feedback and a header action when reduced motion is active', () => {
  for (const platform of ['web', 'ios', 'android']) {
    const screen = activityScreen({ platform, wide: false, motionAllowed: false });
    screen.render();
    screen.revealActivityActions();
    const refresh = screen.action('Refresh transactions');
    assert.equal(screen.list().props.refreshControl, undefined);
    refresh.props.onPress();
    assert.deepEqual(screen.reads, ['page']);

    Object.assign(screen.page, { isFetching: true, isRefetching: true });
    screen.render();
    const busy = screen.action('Refresh transactions');
    const icon = [...elements(busy)].find(({ type }) => type === 'Ionicons');
    assert.equal(icon.props.name, 'hourglass-outline');
    assert.deepEqual(busy.props.accessibilityState, { disabled: true, busy: true });
    assert.equal(busy.props['aria-busy'], true);
    assert.ok(![...elements(busy)].some(({ type }) => type === 'ActivityIndicator'));
    assert.equal(screen.list().props.refreshControl, undefined);

    screen.measure(720);
    screen.render();
    assert.equal(renderedText(screen.action('Refresh transactions')), 'Refreshing…');
  }
});

test('Transactions refresh does not reuse a stale search, an offline result or an unverified Activity link', () => {
  const screen = activityScreen({ platform: 'android', params: { accountId }, effects: true });
  screen.render();
  const refresh = screen.action('Refresh transactions').props.onPress;
  const pull = screen.list().props.refreshControl.props.onRefresh;
  screen.action('Search transactions').props.onChangeText('coffee');
  refresh();
  screen.render();
  assert.equal(screen.action('Refresh transactions').props.disabled, true);
  assert.equal(screen.list().props.refreshControl, undefined);
  screen.flushTimers();
  screen.render();
  const currentRefresh = screen.action('Refresh transactions').props.onPress;

  screen.setOnline(false);
  currentRefresh();
  screen.render();
  assert.equal(screen.action('Refresh transactions').props.disabled, true);
  screen.setOnline(true);
  screen.setAccess({ status: 'checking' });
  currentRefresh();
  pull();
  screen.render();
  assert.equal(screen.action('Refresh transactions').props.disabled, true);
  assert.deepEqual(screen.reads, []);

  const invalid = activityScreen({ params: { accountId: 'unverified' } });
  invalid.render();
  const blocked = invalid.action('Refresh transactions');
  assert.equal(blocked.props.disabled, true);
  blocked.props.onPress();
  assert.deepEqual(invalid.reads, []);
});

test('a first statement can open on every platform before an eligible ledger exists', () => {
  for (const platform of ['web', 'ios', 'android']) {
    const screen = activityScreen({ platform, width: 320, wide: false, fontScale: 2 });
    screen.page.data.pages[0].transactions = [];
    const [bank] = screen.accountCatalog.data;
    for (const rows of [[], [{ ...bank, type: 'real_estate' }], [{ ...bank, currency: 'JPY' }], [{ ...bank, is_hidden: true }]]) {
      screen.accountCatalog.data = rows;
      screen.profile.isFetching = false;
      screen.render();
      const button = emptyLedgerImport(screen);
      assert.match(renderedText(screen.list().props.ListEmptyComponent), /CSV, OFX, QFX, QBO and CAMT\.053/);
      if (!rows.length) assert.match(renderedText(screen.list().props.ListEmptyComponent), /create one during import/);
      button.props.onPress({ currentTarget: {} });
      assert.equal(screen.opened.at(-1), '/import');
      assert.ok(screen.action(rows[0]?.is_hidden ? 'Review accounts' : 'Add manual account'));
      screen.profile.isFetching = true;
      screen.render();
      assert.equal(emptyLedgerImport(screen), undefined);
      screen.revealActivityActions();
      assert.equal(screen.action('Import transactions').props.disabled, true);
      assert.match(screen.entryStatus(), /Checking accounts/);
    }
  }
});

test('Transactions import distinguishes an unavailable catalog from one with no eligible destinations', () => {
  const screen = activityScreen();
  const [bank] = screen.accountCatalog.data;
  for (const status of [
    { data: [{ ...bank, household_id: 'previous' }] }, { data: [{ ...bank, visibility: 'private', owner_user_id: 'someone else' }] },
    { data: [], isSuccess: false }, { data: [bank], isSuccess: false, isError: true }, { data: [bank], isPaused: true },
    { data: [], isFetching: true }, { data: [], isPaused: true }, { data: [], isSuccess: false, isError: true },
    { data: [bank], isPlaceholderData: true },
  ]) {
    Object.assign(screen.accountCatalog, { isSuccess: true, isError: false, isPaused: false, isFetching: false, isPlaceholderData: false }, status);
    screen.render();
    const add = screen.action('Add transaction');
    const importAction = screen.action('Import transactions');
    assert.equal(add.props.disabled, true);
    assert.equal(importAction.props.disabled, true);
    add.props.onPress({ currentTarget: {} });
    importAction.props.onPress({ currentTarget: {} });
    assert.deepEqual(screen.opened, []);
  }
  Object.assign(screen.accountCatalog, { isPlaceholderData: false });
  for (const extra of [{ deleted_at: day }, { merged_into_account_id: 'survivor' }]) {
    screen.accountCatalog.data = [{ ...bank, ...extra }];
    screen.render();
    assert.equal(screen.action('Import transactions'), undefined);
    assert.equal(screen.action('Add manual account').props.disabled, false);
  }
  Object.assign(screen.accountCatalog, { data: [bank], isFetching: true });
  screen.profile.isFetching = true;
  screen.render();
  assert.equal(screen.action('Import transactions').props.disabled, true);
  assert.match(screen.entryStatus(), /Checking accounts/);
  screen.profile.isFetching = false;
  screen.profile.isSuccess = false;
  screen.accountCatalog.isFetching = false;
  screen.render();
  assert.equal(screen.action('Import transactions').props.disabled, true);
  assert.match(screen.entryStatus(), /Couldn’t check accounts/);
  screen.action('Check accounts again').props.onPress();
  assert.deepEqual(screen.reads, ['accounts', 'profile']);
  assert.deepEqual(screen.opened, []);
});

test('a warm offline Activity keeps both actions discoverable and reuses a verified filter only after a new online tap', () => {
  const screen = activityScreen({ params: { accountId }, platform: 'ios', width: 320, fontScale: 2, wide: false });
  screen.render();
  screen.revealActivityActions();
  const addBeforeDisconnect = screen.action('Add transaction');
  const importBeforeDisconnect = screen.action('Import transactions');
  screen.setOnline(false);
  addBeforeDisconnect.props.onPress({ currentTarget: {} });
  importBeforeDisconnect.props.onPress({ currentTarget: {} });

  screen.render();
  assert.match(screen.entryStatus(), /previously loaded transactions\. Reconnect/);
  assert.ok(screen.list());
  for (const label of ['Add transaction', 'Import transactions']) {
    const action = screen.action(label);
    assert.equal(action.props.disabled, true);
    assert.equal(action.props.accessibilityState.disabled, true);
    action.props.onPress({ currentTarget: {} });
  }
  assert.deepEqual(screen.filters().accountIds, [accountId]);
  assert.deepEqual(screen.opened, []);
  assert.deepEqual(screen.reads, []);

  screen.setOnline(true);
  screen.accountCatalog.isFetching = true;
  screen.render();
  assert.match(screen.entryStatus(), /Checking accounts/);
  assert.equal(screen.action('Add transaction').props.disabled, true);
  assert.equal(screen.action('Import transactions').props.disabled, true);

  screen.accountCatalog.isFetching = false;
  screen.render();
  assert.equal(screen.entryStatus(), undefined);
  assert.deepEqual(screen.opened, []);
  screen.action('Add transaction').props.onPress({ currentTarget: {} });
  screen.action('Import transactions').props.onPress({ currentTarget: {} });
  assert.equal(screen.opened.length, 2);
  assertAddRoute(screen.opened[0], accountId);
  assert.equal(screen.opened[1], '/import');
});

test('an access check started after render prevents entry actions from forwarding the old account scope', () => {
  const screen = activityScreen({ params: { accountId } });
  screen.render();
  const actions = ['Add transaction', 'Import transactions'].map((label) => screen.action(label));
  for (const update of [{ status: 'checking' }, { status: 'ready', revision: 1 }]) {
    screen.setAccess(update);
    for (const action of actions) action.props.onPress({ currentTarget: {} });
    assert.deepEqual(screen.opened, []);
  }

  // A replacement sign-in can still have the old account in the URL.
  screen.changeSession();
  screen.setViewer('new-reader', 'new-household');
  screen.accountCatalog.data = [{ ...screen.accountCatalog.data[0], id: 'another-account', household_id: 'new-household' }];
  screen.render();
  for (const action of actions) action.props.onPress({ currentTarget: {} });
  assert.deepEqual(screen.opened, []);
  screen.action('Add transaction').props.onPress({ currentTarget: {} });
  assert.equal(screen.opened.length, 1);
  assertAddRoute(screen.opened[0]);
  assert.equal(screen.opened[0].params.accountUnavailable, '1');
});

test('Activity displays a saved entry outside the review search without resetting the filters', () => {
  const params = { accountId, review: '1', startDate: '2026-10-01', endDate: '2026-10-31' };
  const screen = activityScreen({ params });
  screen.render();
  screen.action('Search transactions').props.onSubmitEditing({ nativeEvent: { text: 'coffee' } });
  screen.render();
  const filters = screen.filters();
  screen.action('Add transaction').props.onPress({ currentTarget: {} });
  const { activityReturn } = screen.opened[0].params;
  assert.equal(screen.deliverRecording('other-origin', 'other-transaction'), false);
  assert.equal(screen.deliverRecording(activityReturn, 'saved-transaction'), true);
  assert.equal(screen.deliverRecording(activityReturn, 'other-transaction'), false);
  screen.page.dataUpdatedAt = Date.now();
  screen.setDetail({ ...transaction, id: 'saved-transaction', account_id: accountId, household_id: 'household', is_hidden: false });
  screen.render();
  const banner = screen.find(({ props }) => props.role === 'status' &&
    props.children === 'Transaction recorded. Outside your filters.');
  assert.equal(banner.props.accessibilityLiveRegion, 'polite');
  const opener = {};
  screen.action('View transaction').props.onPress({ currentTarget: opener });
  assert.equal(screen.opened[1].pathname, '/transaction/[id]');
  assert.equal(screen.opened[1].params.id, 'saved-transaction');
  assert.ok(screen.opened[1].params.activityEdit);
  assert.equal(screen.openDetails[1].opener, opener);
  screen.render();
  assert.deepEqual(screen.filters(), filters);
  assert.deepEqual(params, { accountId, review: '1', startDate: '2026-10-01', endDate: '2026-10-31' });
  screen.action('Dismiss confirmation').props.onPress();
  screen.render();
  assert.equal(screen.action('View transaction'), undefined);
});

test('compact Activity gives the save message a full row and keeps both actions across resize', () => {
  for (const fontScale of [1, 1.6]) {
    const screen = activityScreen({ params: { accountId, review: '1' }, wide: false, width: 320, fontScale });
    Object.assign(screen.accountCatalog.data[0], {
      owner_user_id: 'reader', visibility: 'private', is_manual: true, type: 'depository', current_balance_cents: 5000,
    });
    screen.render();
    screen.action('Add transaction').props.onPress({ currentTarget: {} });
    screen.deliverRecording(screen.opened[0].params.activityReturn, 'saved-transaction');
    const filters = screen.filters();
    for (const width of [320, 768, 1190, 390]) {
      screen.measure(width);
      screen.render();
      const target = screen.action('Dismiss confirmation');
      const surface = screen.find(({ type, props }) => type === 'View' && props.children?.includes?.(target));
      const [message, actions] = surface.props.children;
      assert.equal(Boolean(message.props.children[0]), width / fontScale >= 480);
      assert.equal(actions.props.children[0], screen.action('View transaction'));
      assert.equal(actions.props.children[0].props.primary, true);
      if (width / fontScale < 368) {
        assert.ok(screen.find(({ props }) => props.children === 'Balance unchanged.'));
      }
      assert.ok([...elements(actions)].includes(screen.action('Review balance for Checking')));
      assert.equal(surface.props.className.includes('flex-row'), width / fontScale >= 660);
      assert.equal(target.props.className.includes('absolute'), width / fontScale < 660);
      assert.deepEqual(screen.filters(), filters);
    }
    screen.action('Dismiss confirmation').props.onPress();
    screen.render();
    assert.equal(screen.action('View transaction'), undefined);
  }
});

test('a new save reveals its confirmation without moving the transaction list or pinning filters to the top', () => {
  const screen = activityScreen({ wide: false, width: 320, fontScale: 1.6, effects: true });
  screen.render();
  const panel = screen.find(({ props }) => props.testID === 'activity-controls');
  assert.equal(panel.type, 'ScrollView');
  assert.equal(panel.props.style.maxHeight, '78%');
  assert.equal(panel.props.keyboardShouldPersistTaps, 'handled');
  assert.equal([...elements(panel)].includes(screen.list()), false);
  const scrolls = [];
  panel.props.ref.current = { scrollTo: (position) => scrolls.push(position) };
  screen.action('Add transaction').props.onPress({ currentTarget: {} });
  screen.setFocused(false);
  screen.deliverRecording(screen.opened[0].params.activityReturn, 'saved-transaction');
  screen.render();
  assert.deepEqual(scrolls, []);
  screen.setFocused(true);
  screen.render();
  assert.deepEqual(scrolls, [{ y: 0, animated: false }]);
  screen.action('Transaction filters').props.onPress();
  screen.render();
  const filters = screen.find(({ type, props }) => type === 'ScrollView' && props.nestedScrollEnabled && props.onLayout);
  filters.props.onLayout({ nativeEvent: { layout: { y: 491 } } });
  filters.props.onLayout({ nativeEvent: { layout: { y: 531 } } });
  assert.deepEqual(scrolls, [{ y: 0, animated: false }, { y: 435, animated: true }]);
  screen.setFocused(false);
  screen.render();
  screen.setFocused(true);
  screen.render();
  assert.equal(scrolls.length, 2);
});

test('the first purchase returns with Activity filters and its exact receipt after the new account rotates access', () => {
  const access = { status: 'ready', revision: 0 };
  const initialScope = {};
  const monitor = { getSnapshot: () => access, verifiedAccountAdded: (receipt) => receipt.accountId === accountId };
  const options = { access, initialScope, monitor, effects: true };
  const origin = activityScreen(options);
  origin.accountCatalog.data = [];
  origin.page.data.pages[0].transactions = [];
  origin.render();
  origin.action('Search transactions').props.onSubmitEditing({ nativeEvent: { text: '+12.75' } });
  origin.render();
  origin.action('Find exact amount · Money in').props.onPress();
  origin.render();
  origin.action('Search transactions').props.onSubmitEditing({ nativeEvent: { text: 'Coffee' } });
  origin.render();
  const expectedFilters = origin.filters();
  assert.equal(expectedFilters.direction, 'income');
  origin.action('Add manual account').props.onPress({ currentTarget: {} });
  const token = assertAccountSetupRoute(origin.opened[0]);
  const originalScope = { viewerId: 'reader', householdId: 'household', revision: 0, sessionScope: initialScope };
  recordingOutcome.confirmActivityAccountSetup(monitor, token, originalScope, accountId);
  access.revision = 1;
  const newScope = { ...originalScope, revision: 1 };
  const purchase = { ...transaction, id: 'first-purchase', amount_cents: -1275, household_id: 'household', account_id: accountId, is_hidden: false };

  const returned = activityScreen(options);
  returned.setFocused(false);
  returned.page.data.pages[0].transactions = [];
  returned.render();
  recordingOutcome.recordDuringAccountSetup(monitor, token, { ...newScope, sessionScope: {} }, { id: 'wrong-login', accountId });
  recordingOutcome.recordDuringAccountSetup(monitor, token, newScope, { id: purchase.id, accountId });
  recordingOutcome.recordDuringAccountSetup(monitor, token, newScope, { id: 'second-result', accountId });
  const other = activityScreen({ ...options, routeKey: 'other-activity' });
  other.render();
  assert.equal(other.action('View transaction'), undefined);
  assert.equal(other.filters().search, undefined);

  returned.setFocused(true);
  returned.page.dataUpdatedAt = Date.now();
  returned.setDetail(purchase);
  returned.render();
  returned.render();
  assert.deepEqual(returned.filters(), expectedFilters);
  assert.ok(returned.find(({ props }) => props.children === 'Transaction recorded. Outside your filters.'));
  returned.action('View transaction').props.onPress({ currentTarget: {} });
  assert.equal(returned.opened.at(-1).params.id, purchase.id);
  returned.action('Dismiss confirmation').props.onPress();
  returned.render();
  assert.equal(returned.action('View transaction'), undefined);
  assert.equal(recordingOutcome.currentActivityAccountSetup(monitor, newScope), undefined);
});

test('manual recordings explain the unchanged balance and open the verified account without resetting filters', () => {
  for (const platform of ['web', 'ios', 'android']) {
    const screen = activityScreen({ params: { accountId, review: '1' }, platform });
    Object.assign(screen.accountCatalog.data[0], {
      owner_user_id: 'reader', visibility: 'private', is_manual: true, is_asset: true, type: 'depository', current_balance_cents: 2500,
    });
    screen.render();
    const filters = screen.filters();
    screen.action('Add transaction').props.onPress({ currentTarget: {} });
    const { activityReturn } = screen.opened[0].params;
    assert.equal(screen.deliverRecording(activityReturn, 'saved-expense'), true);
    screen.render();
    assert.ok(screen.find(({ props }) => props.children === 'Balance unchanged.'));
    screen.measure(820);
    screen.render();
    assert.ok(screen.find(({ props }) => props.children === 'Recording activity leaves your balance unchanged. Balances are updated separately.'));
    const review = screen.action('Review balance for Checking');
    const opener = {};
    review.props.onPress({ currentTarget: opener });
    assert.deepEqual(screen.opened.at(-1), { pathname: '/account/[id]', params: { id: accountId, focus: 'balance' } });
    assert.equal(screen.openDetails.at(-1).opener, opener);
    assert.deepEqual(screen.filters(), filters);

    screen.accountCatalog.data[0].is_hidden = true;
    screen.render();
    assert.equal(screen.action('Review balance for Checking'), undefined);
    review.props.onPress({ currentTarget: {} });
    assert.equal(screen.opened.length, 2);
  }
});

test('manual transfer balance shortcuts show same-name qualifiers and open the exact balance editors', () => {
  const screen = activityScreen({ platform: 'android' });
  const source = Object.assign(screen.accountCatalog.data[0], {
    owner_user_id: 'reader', visibility: 'private', is_manual: true, is_asset: true, type: 'depository', current_balance_cents: 2500,
  });
  screen.accountCatalog.data.push({ ...source, id: 'savings' });
  screen.render();
  screen.action('Add transaction').props.onPress({ currentTarget: {} });
  screen.deliverRecording(screen.opened[0].params.activityReturn, 'transfer', 'savings');
  screen.render();
  assert.ok(screen.action('View transfer'));
  assert.ok(screen.find(({ props }) => props.children === 'No money moved in Mintea. Each account balance is updated separately.'));
  for (const [id, leg, number] of [['savings', 'Destination', 2], [accountId, 'Source', 1]]) {
    const action = screen.action(`Review balance for Checking · Account ${number}`);
    assert.equal(action.props.label, `${leg} balance · Checking · Account ${number}`);
    action.props.onPress({ currentTarget: {} });
    assert.deepEqual(screen.opened.at(-1), { pathname: '/account/[id]', params: { id, focus: 'balance' } });
  }
});

test('a purchase moved to another account remains reachable from its original Activity filter', () => {
  const screen = activityScreen({ params: { accountId }, platform: 'ios' });
  const destination = { ...screen.accountCatalog.data[0], id: 'wallet', name: 'Wallet' };
  screen.accountCatalog.data.push(destination);
  const purchase = { ...transaction, id: 'purchase', account_id: accountId, household_id: 'household', is_hidden: false };
  screen.page.data.pages[0].transactions = [purchase];
  screen.render();
  const filters = screen.filters();
  screen.list().props.renderItem({ item: purchase }).props.children.props.onPress({ currentTarget: {} });
  const { activityEdit } = screen.opened[0].params;
  assert.ok(activityEdit);
  const moved = { ...purchase, account_id: destination.id };
  screen.deliverEdit(activityEdit, moved, 'moved', 'other');
  screen.render();
  assert.equal(screen.action('View moved transaction'), undefined);

  screen.deliverEdit(activityEdit, moved, 'moved', accountId);
  screen.page.data = { pages: [{ transactions: [], merchants: [], tagIdsByTransaction: {} }] };
  screen.page.dataUpdatedAt = Date.now();
  screen.setDetail(moved);
  screen.render();
  assert.ok(screen.find(({ props }) => props.role === 'status' &&
    props.children === 'Transaction moved. Outside your filters.'));
  screen.action('View moved transaction').props.onPress({ currentTarget: {} });
  assert.equal(screen.opened.at(-1).pathname, '/transaction/[id]');
  assert.equal(screen.opened.at(-1).params.id, purchase.id);
  assert.deepEqual(screen.filters(), filters);

  const { activityEdit: followUp } = screen.opened.at(-1).params;
  screen.deliverEdit(followUp, { ...moved, amount_cents: -1400 });
  screen.render();
  assert.ok(screen.action('View updated transaction'));
});

test('Activity offers balance information without an edit shortcut for bank or partner accounts', () => {
  for (const manual of [true, false]) {
    const screen = activityScreen();
    Object.assign(screen.accountCatalog.data[0], {
      owner_user_id: 'partner', visibility: 'family', is_manual: manual, type: 'depository', current_balance_cents: 2500,
      plaid_item_id: manual ? null : 'connected',
    });
    screen.render();
    screen.action('Add transaction').props.onPress({ currentTarget: {} });
    screen.deliverRecording(screen.opened[0].params.activityReturn, 'recorded-income');
    screen.render();
    if (manual) assert.ok(screen.find(({ props }) => props.children === 'Shared balance unchanged.'));
    screen.measure(820);
    screen.render();
    assert.ok(screen.find(({ props }) => props.children === (manual ? 'Recording activity leaves the shared balance unchanged. Balances are updated separately.'
      : 'Your bank updates the balance. Check for a duplicate when this account syncs.')));
    assert.equal(screen.action('Review balance for Checking'), undefined);
  }
});

test('a confirmed edit to a posted bank entry stays reachable outside its original Activity filters', () => {
  const screen = activityScreen({ params: { accountId, startDate: '2026-12-01', endDate: '2026-12-31' } });
  const purchase = { ...transaction, id: 'bank-purchase', account_id: accountId, household_id: 'household',
    description: 'Groceries', plaid_transaction_id: 'bank-entry', is_hidden: false, is_pending: false };
  const pending = { ...purchase, id: 'pending', is_pending: true };
  screen.page.data.pages[0].transactions = [purchase, pending];
  screen.render();
  screen.action('Search transactions').props.onSubmitEditing({ nativeEvent: { text: 'Groceries' } });
  screen.render();
  const filters = screen.filters();
  const open = (item) => screen.list().props.renderItem({ item }).props.children.props.onPress({ currentTarget: {} });
  open(pending);
  assert.equal(screen.opened.at(-1).params.activityEdit, undefined);
  open(purchase);
  const { activityEdit } = screen.opened.at(-1).params;
  assert.equal(typeof activityEdit, 'string');
  screen.render();
  assert.equal(screen.action('View updated transaction'), undefined);

  const updated = { ...purchase, date: '2026-11-30' };
  screen.deliverEdit(activityEdit, { ...updated, account_id: 'other' });
  screen.render();
  assert.equal(screen.action('View updated transaction'), undefined);
  screen.deliverEdit(activityEdit, updated);
  screen.page.data = { pages: [{ transactions: [pending], merchants: [], tagIdsByTransaction: {} }] };
  screen.page.dataUpdatedAt = Date.now();
  screen.setDetail(updated);
  screen.render();
  assert.ok(screen.find(({ props }) => props.role === 'status' &&
    props.children === 'Transaction updated. Outside your filters.'));
  screen.action('View updated transaction').props.onPress({ currentTarget: {} });
  assert.equal(screen.opened.at(-1).params.id, purchase.id);
  assert.deepEqual(screen.filters(), filters);
  screen.setAccess({ revision: 5 });
  screen.render();
  assert.equal(screen.action('View updated transaction'), undefined);
});

test('a corrected CAD purchase can be reopened after leaving the exact-amount search results', () => {
  const params = { accountId, startDate: '2026-12-01', endDate: '2026-12-31' };
  const screen = activityScreen({ params, width: 390 });
  screen.accountCatalog.data[0].currency = 'CAD';
  const purchase = { ...transaction, id: 'purchase', account_id: accountId, household_id: 'household',
    description: 'Groceries', currency: 'CAD', amount_cents: -1234, is_hidden: false };
  screen.page.data.pages[0].transactions = [purchase];
  screen.render();
  screen.action('Search transactions').props.onChangeText('-12.34');
  screen.render();
  screen.action('Find exact amount · Money out').props.onPress();
  screen.render();
  screen.action('Search transactions').props.onSubmitEditing({ nativeEvent: { text: 'Groceries' } });
  screen.render();
  const filters = screen.filters();
  const listKey = screen.list().key;
  assert.equal(filters.minCents, 1234);
  assert.equal(filters.maxCents, 1234);
  assert.equal(filters.search, 'Groceries');

  const select = () => screen.list().props.renderItem({ item: purchase }).props.children.props.onPress({ currentTarget: {} });
  select();
  const abandoned = screen.opened.at(-1).params.activityEdit;
  screen.render();
  assert.equal(screen.action('View updated transaction'), undefined);
  select();
  const { id, activityEdit } = screen.opened.at(-1).params;
  assert.equal(id, purchase.id);
  assert.equal(typeof activityEdit, 'string');
  assert.notEqual(activityEdit, abandoned);
  const correction = { ...purchase, amount_cents: -1324 };
  screen.deliverEdit(abandoned, correction);
  screen.deliverEdit(activityEdit, { ...correction, id: 'other' });
  screen.deliverEdit(activityEdit, { ...correction, account_id: 'other' });
  screen.deliverEdit(activityEdit, { ...correction, household_id: 'other' });
  screen.render();
  assert.equal(screen.action('View updated transaction'), undefined);

  screen.setFocused(false);
  screen.deliverEdit(activityEdit, correction);
  screen.render();
  assert.equal(screen.action('View updated transaction'), undefined);
  screen.page.data = { pages: [{ transactions: [], merchants: [], tagIdsByTransaction: {} }] };
  screen.setFocused(true);
  const plain = () => screen.find(({ props }) => props.role === 'status' && props.children === 'Transaction updated');
  const excluded = () => screen.find(({ props }) => props.role === 'status' &&
    props.children === 'Transaction updated. Outside your filters.');
  screen.render();
  assert.ok(plain(), 'an empty page alone does not prove the row was filtered out');
  screen.page.dataUpdatedAt = Date.now();
  const detail = screen.setDetail(correction);
  screen.render();
  const banner = excluded();
  assert.equal(banner.props.accessibilityLiveRegion, 'polite');
  const dismiss = screen.action('Dismiss update confirmation');
  assert.equal(dismiss.props.accessibilityRole, 'button');
  assert.match(dismiss.props.className, /h-11 w-11/);
  assert.equal(dismiss.props.children.props.name, 'close');
  assert.equal(dismiss.props.children.props.accessible, false);
  assert.equal(screen.find(({ type }) => type === 'SavedMark'), undefined);
  screen.measure(820);
  screen.render();
  assert.ok(screen.find(({ type, props }) => type === 'SavedMark' && props.small));
  assert.equal(excluded().props.accessibilityLiveRegion, 'polite');
  screen.measure(390);
  screen.render();
  assert.match(renderedText(screen.list().props.ListEmptyComponent), /No matching transactions/);
  assert.equal(screen.list().key, listKey);
  assert.deepEqual(screen.filters(), filters);

  for (const [target, unavailable, ready] of [
    [screen.page, { hasNextPage: true }, { hasNextPage: false }],
    [screen.page, { isFetching: true }, { isFetching: false }],
    [screen.page, { dataUpdatedAt: 1 }, { dataUpdatedAt: screen.page.dataUpdatedAt }],
    [detail, { isFetchedAfterMount: false }, { isFetchedAfterMount: true }],
    [detail, { isSuccess: false, isError: true }, { isSuccess: true, isError: false }],
  ]) {
    Object.assign(target, unavailable);
    screen.render();
    assert.ok(plain());
    assert.equal(excluded(), undefined);
    Object.assign(target, ready);
  }

  screen.page.dataUpdatedAt = detail.dataUpdatedAt + 1;
  screen.render();
  assert.ok(plain(), 'a newer list refresh needs a fresh access check');
  screen.setDetail(correction, screen.page.dataUpdatedAt);
  screen.render();
  assert.ok(excluded());

  screen.page.data.pages[0].transactions = [correction];
  screen.render();
  assert.ok(plain(), 'presence in the current result rules out filter exclusion');
  screen.page.data.pages[0].transactions = [];
  screen.setOnline(false);
  screen.render();
  const offlineView = screen.action('View updated transaction');
  assert.equal(offlineView.props.disabled, true);
  offlineView.props.onPress({ currentTarget: {} });
  assert.equal(screen.opened.length, 2);
  screen.setOnline(true);
  screen.render();
  const view = screen.action('View updated transaction');
  view.props.onPress({ currentTarget: {} });
  assert.equal(screen.opened.at(-1).pathname, '/transaction/[id]');
  assert.equal(screen.opened.at(-1).params.id, purchase.id);
  screen.render();
  assert.deepEqual(screen.filters(), filters);
  assert.ok(screen.action('View updated transaction'));
  screen.action('Dismiss update confirmation').props.onPress();
  screen.render();
  assert.equal(screen.action('View updated transaction'), undefined);
  assert.deepEqual(screen.filters(), filters);
});

test('an Activity edit receipt disappears when its reader or account access changes', () => {
  for (const revoke of [(screen) => screen.setAccess({ revision: 1 }), (screen) => screen.changeSession()]) {
    const screen = activityScreen({ params: { accountId } });
    const purchase = { ...transaction, account_id: accountId, household_id: 'household', is_hidden: false };
    screen.page.data.pages[0].transactions = [purchase];
    screen.render();
    screen.list().props.renderItem({ item: purchase }).props.children.props.onPress({ currentTarget: {} });
    screen.deliverEdit(screen.opened[0].params.activityEdit, purchase);
    screen.render();
    const view = screen.action('View updated transaction');
    assert.ok(view);
    revoke(screen);
    screen.render();
    assert.equal(screen.action('View updated transaction'), undefined);
    view.props.onPress({ currentTarget: {} });
    assert.equal(screen.opened.length, 1);
  }
});

function activityEditForUndo() {
  const screen = activityScreen();
  const purchase = { ...transaction, account_id: accountId, household_id: 'household', is_hidden: false };
  const saved = { ...purchase, updated_at: 'edited', notes: 'Updated note' };
  const context = { audience_stamp: 'a'.repeat(64), tag_ids: ['new-tag'], rule_id: null, rule_updated_at: null, rule_enabled: false,
    counterpart_updated_at: null, manually_recorded_pair: false };
  const patch = { notes: null };
  screen.page.data.pages[0].transactions = [purchase];
  screen.render();
  screen.list().props.renderItem({ item: purchase }).props.children.props.onPress({ currentTarget: {} });
  const { activityEdit } = screen.opened.at(-1).params;
  assert.ok(activityEdit, 'the unfiltered ledger opens a scoped edit');
  screen.setFocused(false);
  screen.deliverEdit(activityEdit, saved, 'updated', undefined, { updatedAt: saved.updated_at, context, patch });
  screen.render();
  assert.equal(screen.action('Undo edit'), undefined);
  screen.setFocused(true);
  screen.setDetail(saved);
  screen.render();
  assert.ok(screen.action('Undo edit'));
  return { screen, saved, context, patch };
}

async function finishActivityEditUndo(screen) {
  const { callbacks, variables } = screen.request;
  try {
    const value = await callbacks.mutationFn(variables);
    await callbacks.onSuccess(value, variables);
  } catch (error) {
    await callbacks.onError(error, variables);
  } finally {
    callbacks.onSettled();
  }
}

test('Activity can undo the latest single edit after closing the transaction', async () => {
  const { screen, saved, context, patch } = activityEditForUndo();
  const originalFilters = screen.filters();
  screen.setEditorRead(async () => ({ data: { transaction: saved, context }, error: null }));
  screen.setRpcResult({ transaction: { ...saved, notes: null, updated_at: 'reverted' }, context });
  assert.equal(screen.action('Undo edit').props.outlined, true);
  const undo = screen.action('Undo edit').props.onPress;
  undo();
  await finishActivityEditUndo(screen);
  assert.deepEqual(screen.rpcCalls, [
    { name: 'read_reviewed_transaction_edit_snapshot', args: { p_transaction_id: saved.id } },
    { name: 'save_reviewed_transaction_edit', args: { p_transaction_id: saved.id, p_expected_updated_at: saved.updated_at,
      p_expected_audience_stamp: context.audience_stamp, p_is_undo: true,
      p_expected_tag_ids: context.tag_ids, p_patch: patch, p_expected_counterpart_updated_at: undefined, p_allow_unlink: false } },
  ]);
  screen.render();
  assert.equal(screen.action('Undo edit'), undefined);
  assert.ok(screen.find(({ props }) => props.role === 'status' && props.children === 'Last transaction edit undone'));
  assert.ok(screen.action('View transaction'));
  assert.equal(screen.action('View updated transaction'), undefined);
  assert.deepEqual(screen.filters(), originalFilters);
  undo();
  assert.equal(screen.rpcCalls.length, 2);
});

test('Activity Undo leaves newer values and sessions alone', async () => {
  for (const change of ['revision', 'tags', 'audience', 'authorization', 'access', 'dismissal']) {
    const { screen, saved, context } = activityEditForUndo();
    const undo = screen.action('Undo edit').props.onPress;
    if (change === 'dismissal') {
      screen.action('Dismiss update confirmation').props.onPress();
      undo();
      assert.equal(screen.request.variables, null);
      continue;
    }
    const entry = change === 'revision' ? { ...saved, updated_at: 'newer' } : saved;
    const currentContext = change === 'tags' ? { ...context, tag_ids: ['different-tag'] }
      : change === 'audience' ? { ...context, audience_stamp: 'b'.repeat(64) } : context;
    screen.setEditorRead(async () => {
      if (change === 'authorization') screen.revokeSession();
      if (change === 'access') screen.setAccess({ revision: 1 });
      return { data: { transaction: entry, context: currentContext }, error: null };
    });
    undo();
    await finishActivityEditUndo(screen);
    assert.deepEqual(screen.rpcCalls.map(({ name }) => name), ['read_reviewed_transaction_edit_snapshot'], change);
    screen.render();
    if (change === 'revision' || change === 'tags' || change === 'audience') {
      assert.equal(screen.action('Undo edit'), undefined);
      assert.ok(screen.find(({ props }) => props.role === 'status' && /^Undo is unavailable/.test(props.children)));
    }
  }
});

test('a later confirmation or intervening removal retires the earlier edit Undo', () => {
  for (const action of ['save', 'remove']) {
    const { screen, saved } = activityEditForUndo();
    const oldUndo = screen.action('Undo edit').props.onPress;
    if (action === 'save') {
      const another = { ...saved, id: 'another-purchase' };
      screen.list().props.renderItem({ item: another }).props.children.props.onPress({ currentTarget: {} });
      screen.render();
      assert.ok(screen.action('Undo edit'), 'opening another editor alone preserves Undo');
      screen.deliverEdit(screen.opened.at(-1).params.activityEdit, another);
      // Removing the newest confirmation can reveal the earlier receipt again.
      screen.changeEditRemoval(another.id, 'removed', 'newer-removal');
    } else {
      screen.changeEditRemoval(saved.id, 'removed', 'removed');
      screen.changeEditRemoval(saved.id, 'restored', 'removed');
    }
    screen.render();
    assert.ok(screen.action('View updated transaction'));
    assert.equal(screen.action('Undo edit'), undefined, action);
    oldUndo();
    assert.equal(screen.request.variables, null);
  }
});

test('Activity Undo retries a failed read and retires an unconfirmed write', async () => {
  const { screen, saved, context } = activityEditForUndo();
  screen.setEditorRead(async () => { throw new Error('Offline'); });
  screen.action('Undo edit').props.onPress();
  await finishActivityEditUndo(screen);
  assert.equal(screen.rpcCalls.length, 1);
  screen.render();
  assert.ok(screen.find(({ props }) => props.role === 'status' && /^Couldn’t check/.test(props.children)));
  screen.setEditorRead(async () => ({ data: { transaction: saved, context }, error: null }));
  screen.setRpcError({ message: 'The reply was lost' });
  screen.action('Undo edit').props.onPress();
  await finishActivityEditUndo(screen);
  assert.equal(screen.rpcCalls.length, 3);
  screen.render();
  assert.equal(screen.action('Undo edit'), undefined);
  assert.ok(screen.find(({ props }) => props.role === 'status' && /^Couldn’t confirm Undo/.test(props.children)));
});

test('removing a corrected purchase retires its Activity receipt until that removal is undone', () => {
  for (const reopen of [false, true]) {
    const screen = activityScreen({ params: { accountId } });
    const purchase = { ...transaction, account_id: accountId, household_id: 'household', is_hidden: false };
    screen.page.data.pages[0].transactions = [purchase];
    screen.render();
    screen.list().props.renderItem({ item: purchase }).props.children.props.onPress({ currentTarget: {} });
    const { activityEdit } = screen.opened.at(-1).params;
    screen.deliverEdit(activityEdit, purchase);
    screen.render();
    const open = screen.action('View updated transaction');
    assert.ok(open);
    if (reopen) open.props.onPress({ currentTarget: {} });

    screen.changeEditRemoval('another-purchase', 'removed', 'unrelated-request');
    screen.render();
    assert.ok(screen.action('View updated transaction'));
    screen.changeEditRemoval(purchase.id, 'removed', 'removal-request');
    const opened = screen.opened.length;
    screen.page.data.pages[0].transactions = [];
    screen.render();
    assert.equal(screen.action('View updated transaction'), undefined);
    assert.equal(screen.find(({ props }) => props.children === 'Transaction updated'), undefined);
    open.props.onPress({ currentTarget: {} });
    assert.equal(screen.opened.length, opened);

    screen.deliverEdit(activityEdit, purchase);
    screen.changeEditRemoval(purchase.id, 'restored', 'different-request');
    screen.render();
    assert.equal(screen.action('View updated transaction'), undefined);
    screen.changeEditRemoval(purchase.id, 'restored', 'removal-request');
    screen.render();
    assert.ok(screen.action('View updated transaction'));

    screen.changeEditRemoval(purchase.id, 'removed', null);
    screen.changeEditRemoval(purchase.id, 'restored', 'removal-request');
    screen.render();
    assert.equal(screen.action('View updated transaction'), undefined);
  }
});

test('a recording confirmation cannot cross account access revisions or sign-ins', () => {
  for (const revoke of [(screen) => screen.setAccess({ revision: 1 }), (screen) => screen.changeSession()]) {
    const screen = activityScreen();
    screen.render();
    screen.action('Add transaction').props.onPress({ currentTarget: {} });
    const { activityReturn } = screen.opened[0].params;
    assert.equal(screen.deliverRecording(activityReturn, 'saved-transaction'), true);
    screen.render();
    const view = screen.action('View transaction');
    assert.ok(view);
    revoke(screen);
    screen.render();
    assert.equal(screen.action('View transaction'), undefined);
    view.props.onPress({ currentTarget: {} });
    assert.equal(screen.opened.length, 1);
  }
});

test('canceling a new draft keeps the last recording confirmation and a later save replaces it', () => {
  const params = { accountId, review: '1' };
  const screen = activityScreen({ params });
  screen.render();
  const open = () => {
    screen.action('Add transaction').props.onPress({ currentTarget: {} });
    return screen.opened.at(-1).params.activityReturn;
  };
  const assertView = (id) => {
    screen.action('View transaction').props.onPress({ currentTarget: {} });
    assert.equal(screen.opened.at(-1).pathname, '/transaction/[id]');
    assert.equal(screen.opened.at(-1).params.id, id);
    assert.ok(screen.opened.at(-1).params.activityEdit);
  };

  const first = open();
  assert.equal(screen.deliverRecording(first, 'first-entry'), true);
  screen.render();
  const discarded = open();
  screen.render();
  assertView('first-entry');
  const next = open();
  assert.equal(screen.deliverRecording(discarded, 'abandoned-entry'), false);
  assert.equal(screen.deliverRecording(next, 'second-entry'), true);
  screen.render();
  assertView('second-entry');
  assert.deepEqual(params, { accountId, review: '1' });

  screen.action('Dismiss confirmation').props.onPress();
  screen.render();
  assert.equal(screen.action('View transaction'), undefined);
});

test('Activity checks receipt rows independently of pagination and restores the links after Undo', async () => {
  const screen = activityScreen({ width: 320 });
  const purchase = { ...transaction, id: 'latest', account_id: accountId, household_id: 'household', is_hidden: false };
  screen.page.hasNextPage = true;
  screen.render();
  screen.action('Add transaction').props.onPress({ currentTarget: {} });
  screen.deliverRecording(screen.opened[0].params.activityReturn, purchase.id);
  screen.render();
  const open = screen.action('View transaction');
  assert.ok(open);
  const read = screen.receiptReads.get(purchase.id);
  assert.equal(read.enabled, true);
  assert.equal(read.queryKey[0], 'transactions');
  open.props.onPress({ currentTarget: {} });
  screen.deliverEdit(screen.opened.at(-1).params.activityEdit, purchase, 'undone');
  screen.render();
  assert.equal(screen.action('Dismiss confirmation'), undefined, 'one notice per transaction');
  assert.ok(screen.action('Dismiss update confirmation'));
  assert.equal(screen.action('View updated transaction'), undefined);
  const openEdited = screen.action('View transaction');
  assert.notEqual(openEdited.props.onPress, open.props.onPress);
  assert.ok(openEdited);

  const signal = new AbortController().signal;
  screen.setFetchReceipt(async (requested, requestSignal) => {
    assert.equal(requested, purchase.id);
    assert.equal(requestSignal, signal);
    throw new Error('Disconnected');
  });
  await assert.rejects(read.queryFn({ signal }), /Disconnected/);
  const detail = screen.setDetail(undefined, Date.now(), purchase.id);
  Object.assign(detail, { isSuccess: false, isError: true });
  screen.render();
  assert.ok(screen.action('View transaction'));
  assert.equal(screen.action('View updated transaction'), undefined);

  screen.setFetchReceipt(async () => { throw Object.assign(new Error('Zero rows'), { code: 'PGRST116' }); });
  screen.setDetail(await read.queryFn({ signal }), Date.now(), purchase.id);
  screen.render();
  assert.equal(screen.action('View transaction'), undefined);
  assert.equal(screen.action('View updated transaction'), undefined);
  open.props.onPress({ currentTarget: {} });
  openEdited.props.onPress({ currentTarget: {} });
  assert.equal(screen.opened.length, 2);

  screen.setFetchReceipt(async () => purchase);
  screen.setDetail(await read.queryFn({ signal }));
  screen.render();
  assert.ok(screen.action('View transaction'));
  assert.equal(screen.action('View updated transaction'), undefined);
});

test('moving a newly recorded purchase offers the corrected balance and a direct link from its old filter', () => {
  const screen = activityScreen({ params: { accountId }, width: 320, effects: true });
  const source = Object.assign(screen.accountCatalog.data[0], {
    owner_user_id: 'reader', visibility: 'private', is_manual: true, is_asset: true, type: 'depository', current_balance_cents: 2500,
  });
  const wallet = { ...source, id: 'wallet', name: 'Wallet' };
  screen.accountCatalog.data.push(wallet);
  screen.render();
  const filters = screen.filters();
  screen.action('Add transaction').props.onPress({ currentTarget: {} });
  screen.deliverRecording(screen.opened[0].params.activityReturn, 'latest');
  screen.render();
  const oldBalance = screen.action('Review balance for Checking');
  const oldView = screen.action('View transaction');
  oldView.props.onPress({ currentTarget: {} });
  const { activityEdit } = screen.opened.at(-1).params;
  const moved = { ...transaction, id: 'latest', account_id: wallet.id, household_id: 'household', is_hidden: false };
  screen.deliverEdit(activityEdit, moved, 'moved', accountId);
  screen.render();
  assert.equal(screen.action('Dismiss confirmation'), undefined, 'the moved purchase has one confirmation');
  assert.equal(screen.action('View transaction'), undefined);
  assert.equal(screen.action('Review balance for Checking'), undefined);
  oldBalance.props.onPress({ currentTarget: {} });
  oldView.props.onPress({ currentTarget: {} });
  assert.equal(screen.opened.length, 2);
  screen.action('Review balance for Wallet').props.onPress({ currentTarget: {} });
  assert.deepEqual(screen.opened.at(-1), { pathname: '/account/[id]', params: { id: wallet.id, focus: 'balance' } });
  screen.action('View moved transaction').props.onPress({ currentTarget: {} });
  assert.equal(screen.opened.at(-1).params.id, moved.id);
  assert.deepEqual(screen.filters(), filters);
  screen.render();
  screen.action('Dismiss update confirmation').props.onPress();
  screen.render();
  assert.equal(screen.action('Review balance for Checking'), undefined);
  assert.ok(screen.action('Review balance for Wallet'));
});

test('Activity measures the scene, keys results by committed search and keeps text and scope when removing filters', () => {
  const screen = activityScreen({ params: { accountId, review: '1' } });
  screen.render();
  screen.measure(344);
  screen.render();
  assert.equal(screen.list().props.renderItem({ item: transaction }).props.children.props.compactLedger, true);
  screen.measure(385);
  screen.render();
  assert.equal(screen.list().props.renderItem({ item: transaction }).props.children.props.compactLedger, false);
  screen.measure(704);
  screen.render();
  const compact = screen.list().props.renderItem({ item: transaction });
  assert.equal(compact.props.children.props.ledgerColumns, false);
  screen.measure(1032);
  screen.render();
  assert.equal(screen.list().props.renderItem({ item: transaction }).props.children.props.ledgerColumns, true);
  const largeText = activityScreen({ fontScale: 1.4 });
  largeText.render();
  largeText.measure(385);
  largeText.render();
  assert.equal(largeText.list().props.renderItem({ item: transaction }).props.children.props.compactLedger, true);
  largeText.measure(1032);
  largeText.render();
  assert.equal(largeText.list().props.renderItem({ item: transaction }).props.children.props.ledgerColumns, false);
  const initialKey = screen.list().key;
  let search = screen.action('Search transactions');
  search.props.onChangeText('coffee');
  screen.render();
  assert.equal(screen.list().key, initialKey);
  search = screen.action('Search transactions');
  search.props.onSubmitEditing({ nativeEvent: { text: 'coffee' } });
  screen.render();
  assert.notEqual(screen.list().key, initialKey);
  assert.equal(screen.list().props.sections[0].key, day);
  const committedKey = screen.list().key;
  screen.page.data.pages.push({ transactions: [], merchants: [], tagIdsByTransaction: {} });
  screen.render();
  assert.equal(screen.list().key, committedKey);
  screen.action('Remove accounts filter: Checking').props.onPress();
  screen.render();
  assert.deepEqual(screen.filters(), { includeRowReferences: true, search: 'coffee', needsReview: true });
});

test('an invalid Activity link cannot load a broader ledger until the reader clears its filters', () => {
  for (const params of [
    { accountId: 'invalid', review: '1' }, { accountId: [accountId, accountId] },
    { startDate: day }, { startDate: day, endDate: '2026-02-30' }, { startDate: day, endDate: '2026-12-01' },
    { startDate: '0000-01-01', endDate: day },
  ]) {
    const screen = activityScreen({ params });
    screen.render();
    assert.equal(screen.queryEnabled(), false);
    assert.equal(screen.list(), undefined);
    screen.action('Clear link filters').props.onPress();
    screen.render();
    assert.equal(screen.queryEnabled(), true);
    assert.deepEqual(screen.filters(), { includeRowReferences: true });
    assert.ok(screen.list());
  }
  const valid = activityScreen({ params: { accountId: accountId.toUpperCase(), startDate: day, endDate: day, review: '1' } });
  valid.render();
  assert.equal(valid.queryEnabled(), true);
  assert.deepEqual(valid.filters(), { includeRowReferences: true, accountIds: [accountId], needsReview: true, startDate: day, endDate: day });
  const saved = valid.find(({ type }) => type === 'ActivitySavedSearches').props.draft;
  assert.equal(core.readActivitySearchSettings({ ...saved, startDate: '0000-01-01' }), null);
  assert.equal(core.readActivitySearchSettings({ ...saved, startDate: '0001-01-01' }).startDate, '0001-01-01');
});

test('the Weekly review button leaves the selected Activity account and review filter intact at either width', () => {
  for (const width of [344, 1200]) {
    const screen = activityScreen({ params: { accountId, review: '1' } });
    screen.render();
    screen.measure(width);
    screen.render();
    const sectionListKey = screen.list().key;
    const { props } = screen.action('Open Weekly review');
    assert.equal(props.accessibilityRole, 'button');
    props.onPress({ currentTarget: {} });
    assert.deepEqual(screen.opened, ['/review']);
    screen.render();
    assert.equal(screen.list().key, sectionListKey);
    assert.deepEqual(screen.filters(), { includeRowReferences: true, accountIds: [accountId], needsReview: true });
  }
});

test('clearing literal search keeps other filters and returns focus to its input', () => {
  const screen = activityScreen({ params: { accountId, review: '1' } });
  screen.render();
  const input = screen.action('Search transactions').props;
  let focused = false;
  input.ref.current = { focus() { focused = true; } };
  input.onChangeText('a.b %_');
  screen.render();
  screen.action('Search transactions').props.onSubmitEditing({ nativeEvent: { text: 'a.b %_' } });
  screen.render();
  assert.equal(screen.filters().search, 'a.b %_');
  screen.action('Clear transaction search').props.onPress();
  screen.render();
  assert.equal(focused, true);
  assert.deepEqual(screen.filters(), { includeRowReferences: true, accountIds: [accountId], needsReview: true });
});

test('clicking filters, clear and refresh preserves a focused phone search', () => {
  const document = { activeElement: null };
  const screen = activityScreen({ params: { accountId }, wide: false, width: 390, document });
  screen.render();
  const input = screen.action('Search transactions').props;
  const field = { focus() { document.activeElement = this; } };
  input.ref.current = field;
  field.focus();
  assert.equal(input.submitBehavior, 'submit');
  assert.equal(input.blurOnSubmit, false);
  input.onSubmitEditing({ nativeEvent: { text: 'Willow ceramics' } });
  screen.render();

  function click(label) {
    const { props } = screen.action(label);
    let defaultPrevented = false;
    props.onMouseDown({ button: 0, preventDefault() { defaultPrevented = true; } });
    assert.equal(defaultPrevented, true, label);
    props.onPress();
    screen.render();
    assert.equal(document.activeElement, field, label);
    assert.equal(screen.action('Search transactions').props.ref.current, field, label);
  }

  click('Refresh transactions');
  assert.deepEqual(screen.reads, ['page']);
  click('Transaction filters, 1 active');
  assert.equal(screen.action('Transaction filters, 1 active').props.accessibilityState.expanded, true);
  click('Clear filters');
  assert.deepEqual(screen.filters(), { includeRowReferences: true, search: 'Willow ceramics' });
  click('Clear transaction search');
  assert.deepEqual(screen.filters(), { includeRowReferences: true });
});

test('a purchase opens from the committed search and returns to the same filtered Activity', () => {
  for (const [platform, width] of [['ios', 320], ['android', 390], ['web', 1100]]) {
    const params = { accountId, review: '1', startDate: '2026-10-01', endDate: '2026-10-31' };
    const screen = activityScreen({ params, platform, width, wide: platform === 'web', effects: true });
    const oldRow = { ...transaction, id: 'coffee', date: '2026-10-11', description: 'Coffee' };
    const purchase = { ...transaction, id: 'groceries', date: '2026-10-02', description: 'Groceries' };
    screen.page.data.pages[0].transactions = [oldRow];
    screen.render();
    screen.action('Search transactions').props.onSubmitEditing({ nativeEvent: { text: 'coffee' } });
    screen.render();
    const currentRow = () => {
      const { sections, renderItem } = screen.list().props;
      return renderItem({ item: sections[0].data[0] }).props.children.props;
    };
    const staleRow = currentRow();
    const field = screen.action('Search transactions').props;
    field.onChangeText('groceries');
    staleRow.onPress({ currentTarget: {} });
    assert.deepEqual(screen.opened, []);
    screen.render();
    assert.deepEqual(screen.list().props.sections, []);

    screen.flushTimers();
    screen.page.data = { pages: [{ transactions: [purchase], merchants: [], tagIdsByTransaction: {} }] };
    screen.render();
    const key = screen.list().key;
    const opener = {};
    const searchInput = {};
    const heading = {};
    screen.action('Search transactions').props.ref.current = searchInput;
    screen.find(({ props }) => props['aria-level'] === 1).props.ref.current = heading;
    currentRow().onPress({ currentTarget: opener });
    assert.deepEqual(screen.opened, [{ pathname: '/transaction/[id]', params: { id: purchase.id } }]);
    assert.equal(screen.openDetails[0].opener, opener);
    assert.equal(screen.openDetails[0].fallback(), searchInput);
    screen.action('Search transactions').props.ref.current = null;
    assert.equal(screen.openDetails[0].fallback(), heading);

    // Dismissing the detail leaves the query and the mounted list in place.
    screen.render();
    assert.equal(screen.list().key, key);
    assert.equal(screen.action('Search transactions').props.value, 'groceries');
    assert.deepEqual(screen.filters(), { includeRowReferences: true, accountIds: [accountId], needsReview: true,
      startDate: '2026-10-01', endDate: '2026-10-31', search: 'groceries' });

    screen.action('Clear filters').props.onPress();
    screen.render();
    screen.render();
    assert.deepEqual(screen.filters(), { includeRowReferences: true, needsReview: true, search: 'groceries' });
    assert.equal(screen.action('Search transactions').props.value, 'groceries');
    assert.equal(params.accountId, undefined);
    assert.equal(params.startDate, undefined);
    assert.equal(params.endDate, undefined);
    assert.equal(params.review, '1');
  }
});

test('a newly opened account and review link withholds the old wider ledger until the new filters apply', () => {
  const params = {};
  const screen = activityScreen({ params, effects: true });
  screen.render();
  assert.ok(screen.list());
  assert.deepEqual(screen.filters(), { includeRowReferences: true });

  Object.assign(params, { accountId, review: '1', resetFilters: '1' });
  screen.render({ flushEffects: false });
  assert.equal(screen.queryEnabled(), false);
  assert.equal(screen.list(), undefined);
  screen.flushEffects();
  screen.render();
  assert.equal(screen.queryEnabled(), true);
  assert.deepEqual(screen.filters(), { includeRowReferences: true, accountIds: [accountId], needsReview: true });

  const field = screen.action('Search transactions');
  field.props.onSubmitEditing({ nativeEvent: { text: 'previous import' } });
  screen.render();
  assert.equal(screen.filters().search, 'previous import');

  // A second import into the same account has identical account/review params.
  params.resetFilters = '1';
  screen.render();
  screen.render();
  assert.equal(screen.action('Search transactions').props.value, '');
  assert.deepEqual(screen.filters(), { includeRowReferences: true, accountIds: [accountId], needsReview: true });
});

test('the composer Activity link clears the previous account, review, date and search filters', () => {
  const params = { accountId, review: '1', startDate: '2026-10-01', endDate: '2026-10-31' };
  const screen = activityScreen({ params, effects: true });
  screen.render();
  screen.action('Search transactions').props.onSubmitEditing({ nativeEvent: { text: 'unrelated search' } });
  screen.render();
  assert.deepEqual(screen.filters(), { includeRowReferences: true, accountIds: [accountId], needsReview: true,
    startDate: '2026-10-01', endDate: '2026-10-31', search: 'unrelated search' });

  // Dismissing to Activity replaces the linked params with the reset request.
  for (const key of Object.keys(params)) delete params[key];
  params.resetFilters = '1';
  screen.render({ flushEffects: false });
  assert.equal(screen.queryEnabled(), false);
  screen.flushEffects();
  screen.render();
  assert.deepEqual(screen.filters(), { includeRowReferences: true });
  assert.equal(screen.action('Search transactions').props.value, '');
});

test('account activity filters only its account and returns without replacing the Transactions search', () => {
  const originalAccount = '3fbcc2fb-fb01-4133-90ea-d8bd42ef35cd';
  const originalParams = { accountId: originalAccount, review: '1', startDate: day, endDate: day };
  const tab = activityScreen({ params: originalParams, effects: true });
  tab.render();
  tab.action('Search transactions').props.onSubmitEditing({ nativeEvent: { text: 'Cove Coffee' } });
  tab.render();
  tab.setFocused(false);
  const originalListKey = tab.list().key;

  const calls = [];
  const scoped = activityScreen({
    accountActivity: { id: accountId, back: () => calls.push('account'), close: () => calls.push('accounts') },
    params: { ...originalParams, resetFilters: '1' }, effects: true, platform: 'android', wide: false, width: 320,
  });
  Object.assign(scoped.accountCatalog, { isFetchedAfterMount: true });
  Object.assign(scoped.profile, { isFetchedAfterMount: true });
  scoped.render();
  const accountHeader = scoped.find(({ type }) => type === 'ModalHeader').props;
  assert.equal(accountHeader.subtitle, 'Checking');
  assert.equal(accountHeader.backLabel, 'Back to account');
  assert.equal(scoped.action('Saved searches'), undefined);
  assert.equal(scoped.queryEnabled(), true);
  assert.deepEqual(scoped.filters(), { includeRowReferences: true, accountIds: [accountId] });
  scoped.action('Search transactions').props.onSubmitEditing({ nativeEvent: { text: 'Maple Market' } });
  scoped.render();
  scoped.action('Add transaction').props.onPress({ currentTarget: {} });
  assertAddRoute(scoped.opened.at(-1), accountId);
  assert.deepEqual(scoped.filters(), { includeRowReferences: true, accountIds: [accountId], search: 'Maple Market' });
  accountHeader.onClose();
  assert.deepEqual(calls, ['account']);

  tab.setFocused(true);
  tab.render();
  assert.deepEqual(tab.filters(), { includeRowReferences: true, accountIds: [originalAccount], needsReview: true,
    startDate: day, endDate: day, search: 'Cove Coffee' });
  assert.equal(tab.list().key, originalListKey);
});

test('account activity withholds names, results and filters until the current reader can still see the account', () => {
  const calls = [];
  const screen = activityScreen({ effects: true, accountActivity: {
    id: accountId, back: () => calls.push('account'), close: () => calls.push('accounts'),
  } });
  const [account] = screen.accountCatalog.data;
  Object.assign(account, { visibility: 'private', owner_user_id: 'reader', name: 'Fictional Cash' });
  const header = () => screen.find(({ type }) => type === 'ModalHeader').props;
  function assertWithheld() {
    screen.render();
    assert.equal(header().subtitle, undefined);
    assert.equal(header().backLabel, undefined);
    assert.equal(screen.list(), undefined);
    assert.equal(screen.queryEnabled(), false);
    assert.equal(screen.filters().accountIds, undefined);
  }

  assertWithheld();
  screen.accountCatalog.isFetchedAfterMount = true;
  screen.profile.isFetchedAfterMount = true;
  screen.render();
  assert.equal(header().subtitle, 'Fictional Cash');
  screen.setAccess({ status: 'checking' });
  assertWithheld();
  screen.setAccess({ status: 'ready', revision: 1 });
  screen.setViewer('another-reader', 'household');
  assertWithheld();
  header().onClose();
  assert.deepEqual(calls, ['accounts']);

  screen.setViewer('reader', 'household');
  screen.accountCatalog.data = [];
  assertWithheld();
  const notice = screen.find(({ type }) => type === 'ErrorNotice');
  assert.equal(notice.props.message, 'This account is no longer available.');

  screen.accountCatalog.data = [account];
  screen.revokeSession();
  assertWithheld();
});

test('account activity returns to an open file review and skips an unavailable account detail', () => {
  const load = (file, modules) => {
    const read = readFileSync(new URL(`../apps/mintea/${file}`, import.meta.url), 'utf8');
    const { outputText } = ts.transpileModule(read, {
      fileName: file, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
    });
    const exports = {};
    new Function('require', 'exports', outputText)((module) => modules[module], exports);
    return exports;
  };
  const calls = [];
  let history = true;
  let previous = 'account/[id]';
  const router = {
    canGoBack: () => history,
    back: () => calls.push(['back']),
    replace: (destination) => calls.push(['replace', destination]),
    dismissTo: (destination) => calls.push(['dismissTo', destination]),
  };
  const modules = {
    react: { useCallback: (fn) => fn, useState: (initial) => [initial], useRef: current => ({ current }), useLayoutEffect() {} },
    './auth': { useOptionalAuth: () => null },
    'react/jsx-runtime': { jsx: (type, props) => ({ type, props }) },
    'expo-router': { useRouter: () => router, useRoute: () => ({ key: 'ledger' }),
      useLocalSearchParams: () => ({ id: accountId }), useNavigation: () => ({ isFocused: () => true }) },
    'expo-router/react-navigation': { useNavigationState: (select) => select({ routes: [
      { name: previous, key: 'parent' }, { name: 'account/activity/[id]', key: 'ledger' },
    ] }) },
    '../../../components/RequireAuth': { RequireAuth: 'RequireAuth' },
    '../../../components/AccountActivityContent': { __esModule: true, default: 'TransactionsRoute' },
  };
  modules['../../../lib/useDismiss'] = load('lib/useDismiss.ts', modules);
  const route = load('app/account/activity/[id].tsx', modules);
  const guarded = route.default();
  assert.equal(guarded.type, 'RequireAuth');
  const { accountActivity } = guarded.props.children.props;
  const screen = activityScreen({ accountActivity, effects: true });
  screen.accountCatalog.isFetchedAfterMount = true;
  screen.profile.isFetchedAfterMount = true;
  const header = () => screen.find(({ type }) => type === 'ModalHeader').props;
  screen.render();
  assert.equal(header().backLabel, 'Back to account');
  header().onClose();
  assert.deepEqual(calls.pop(), ['back']);
  history = false;
  header().onClose();
  assert.deepEqual(calls.pop(), ['replace', { pathname: '/account/[id]', params: { id: accountId } }]);

  history = true;
  screen.accountCatalog.data = [];
  screen.render();
  assert.equal(header().backLabel, undefined);
  assert.equal(screen.find(({ type }) => type === 'ErrorNotice').props.message, 'This account is no longer available.');
  header().onClose();
  assert.deepEqual(calls, [['dismissTo', '/(tabs)/accounts']]);

  previous = 'import/index';
  const fromImport = route.default().props.children.props.accountActivity;
  const review = activityScreen({ accountActivity: fromImport, effects: true });
  const returnButton = () => review.find(({ type }) => type === 'ModalHeader').props;
  for (const checked of [false, true]) {
    review.accountCatalog.isFetchedAfterMount = checked;
    review.profile.isFetchedAfterMount = checked;
    review.render();
    assert.equal(returnButton().backLabel, 'Back to import');
    returnButton().onClose();
    assert.deepEqual(calls.pop(), ['back']);
  }
  review.accountCatalog.data = [];
  review.render();
  assert.equal(returnButton().backLabel, 'Back to import');
  returnButton().onClose();
  assert.deepEqual(calls.pop(), ['back']);
});

test('a short empty ledger offers one visible filter reset when the toolbar is collapsed', () => {
  for (const platform of ['web', 'ios', 'android']) {
    const screen = activityScreen({ params: { accountId }, platform, wide: false, width: 320, effects: true });
    screen.page.data.pages[0].transactions = [];
    const resultReset = () => [...elements(screen.list().props.ListEmptyComponent)]
      .find(({ props }) => props.label === 'Clear filters');
    const toggle = () => {
      screen.find(({ props }) => props.testID === 'transaction-filters').props.onPress();
      screen.render();
    };
    screen.render();
    assert.ok(resultReset(), platform);
    assert.equal(screen.action('Clear filters'), undefined);
    toggle();
    assert.equal(resultReset(), undefined);
    assert.ok(screen.action('Clear filters'));
    toggle();
    resultReset().props.onPress();
    screen.render();
    assert.equal(resultReset(), undefined);
    assert.equal(screen.filters().accountIds, undefined);
  }
});

test('an empty filtered ledger leaves one reset next to the filters and preserves the selected view', () => {
  for (const wide of [false, true]) {
    const screen = activityScreen({ params: { accountId, review: '1' }, wide, effects: true });
    screen.page.data.pages[0].transactions = [];
    screen.render();
    const empty = () => screen.list().props.ListEmptyComponent;
    for (const expanded of [false, true]) {
      if (expanded) {
        screen.find(({ props }) => props.testID === 'transaction-filters').props.onPress();
        screen.render();
      }
      assert.match(renderedText(empty()), /No matching transactions.*Change a filter/);
      assert.equal([...elements(empty())].some(({ props }) => props.label === 'Clear filters'), false);
      assert.ok(screen.action('Clear filters'));
    }
    screen.action('Clear filters').props.onPress();
    screen.render();
    assert.equal(screen.action('Clear filters'), undefined);
    assert.match(renderedText(empty()), /Nothing to review/);
    assert.equal(screen.filters().needsReview, true);
  }
});

test('after first-account recording, the empty review queue offers Activity without clearing other filters', () => {
  const params = { review: '1' };
  const before = activityScreen({ params, effects: true, width: 320, wide: false });
  before.accountCatalog.data = [];
  before.page.data.pages[0].transactions = [];
  before.render();
  before.action('Add manual account').props.onPress({ currentTarget: {} });
  assertAccountSetupRoute(before.opened[0]);

  // Account creation rotates the access cache. The originating review link
  // still applies when the new account and its first purchase are verified.
  const after = activityScreen({ params: { ...params, accountId }, effects: true, width: 320, wide: false });
  after.setAccess({ revision: 1 });
  after.page.data.pages[0].transactions = [];
  after.render();
  assert.match(renderedText(after.list().props.ListEmptyComponent), /No matching transactions/);
  after.action('Search transactions').props.onSubmitEditing({ nativeEvent: { text: 'Coffee' } });
  after.render();
  assert.deepEqual(after.filters(), { includeRowReferences: true, needsReview: true, accountIds: [accountId], search: 'Coffee' });
  assert.equal(after.action('View transaction'), undefined);

  const viewActivity = () => [...elements(after.list().props.ListEmptyComponent)].find(({ props }) => props.label === 'View Activity');
  const view = viewActivity();
  assert.ok(view);
  after.setAccess({ status: 'checking' });
  view.props.onPress();
  after.render();
  assert.equal(after.filters().needsReview, true);
  after.setAccess({ status: 'ready' });
  after.render();
  viewActivity().props.onPress();
  after.render();
  after.render();
  assert.deepEqual(after.filters(), { includeRowReferences: true, accountIds: [accountId], search: 'Coffee' });
  assert.equal(viewActivity(), undefined);

  const purchase = { ...transaction, id: 'first-purchase', description: 'Coffee', household_id: 'household',
    account_id: accountId, is_hidden: false, needs_review: false };
  after.page.data.pages[0].transactions = [purchase];
  after.render();
  after.list().props.renderItem({ item: purchase }).props.children.props.onPress({ currentTarget: {} });
  assert.equal(after.opened.at(-1).params.id, purchase.id);
});

test('quick search commits the keyboard value and cancels any older pending query', () => {
  const screen = activityScreen({ params: { accountId }, wide: false, effects: true });
  screen.page.data.pages[0].transactions = [];
  screen.render();
  screen.measure(324);
  screen.render();
  screen.action('Search transactions').props.onChangeText('old draft');
  screen.render();
  assert.equal(screen.list().props.ListEmptyComponent.props.children, 'Searching transactions…');
  screen.action('Search transactions').props.onSubmitEditing({ nativeEvent: { text: 'checks %_' } });
  screen.flushTimers();
  screen.render();
  assert.deepEqual(screen.filters(), { includeRowReferences: true, accountIds: [accountId], search: 'checks %_' });
  const empty = [...elements(screen.list().props.ListEmptyComponent)];
  empty.find(({ props }) => props.label === 'Clear search').props.onPress();
  screen.render();
  assert.deepEqual(screen.filters(), { includeRowReferences: true, accountIds: [accountId] });
});

test('editing and returning to saved criteria does not reopen the older saved revision', () => {
  const screen = activityScreen({ effects: true });
  screen.render();
  const saved = screen.find(({ type }) => type === 'ActivitySavedSearches').props;
  saved.onOpen({ id: 'saved', revision: day, name: 'Coffee' }, {
    ...saved.draft, query: 'coffee', scope: 'review', accountIds: [accountId],
  });
  screen.render();
  assert.equal(screen.filters().savedActivitySearch.id, 'saved');

  screen.action('Search transactions').props.onChangeText('c');
  screen.render();
  assert.equal(screen.filters().savedActivitySearch.id, 'saved');
  screen.action('Search transactions').props.onSubmitEditing({ nativeEvent: { text: 'tea' } });
  screen.render();
  assert.equal(screen.filters().savedActivitySearch, undefined);
  screen.action('Search transactions').props.onSubmitEditing({ nativeEvent: { text: 'coffee' } });
  screen.render();
  assert.deepEqual(screen.filters(), { includeRowReferences: true, accountIds: [accountId], needsReview: true, search: 'coffee' });
});

test('empty results offer to remove only verified unavailable filter selections', () => {
  const unavailable = '178a0138-0d23-46ae-9362-8521ce32a37d';
  const screen = activityScreen({ params: { review: '1' }, wide: false });
  screen.page.data.pages[0].transactions = [];
  screen.render();
  screen.find(({ props }) => props.testID === 'transaction-filters').props.onPress();
  screen.render();
  screen.find(({ props }) => props.testID === 'filter-chip-accounts').props.onPress();
  screen.render();
  const picker = screen.find(({ type }) => type === 'MultiSelectSheet').props;
  picker.onChange([accountId, unavailable]);
  picker.onClose();
  screen.render();
  screen.action('Search transactions').props.onSubmitEditing({ nativeEvent: { text: 'market' } });
  screen.render();
  assert.deepEqual(screen.filters().accountIds, [accountId, unavailable]);
  function recover() {
    return [...elements(screen.list().props.ListEmptyComponent)]
      .find(({ props }) => props.label === 'Remove unavailable filters');
  }
  assert.ok(recover());
  screen.accountCatalog.isFetching = true;
  screen.render();
  assert.equal(recover(), undefined);
  assert.deepEqual(screen.filters().accountIds, [accountId, unavailable]);
  screen.accountCatalog.isFetching = false;
  screen.render();
  recover().props.onPress();
  screen.render();
  assert.deepEqual(screen.filters(), { includeRowReferences: true, accountIds: [accountId], needsReview: true, search: 'market' });
});

test('a failed filter catalog offers retry in the picker instead of an empty list', () => {
  for (const wide of [false, true]) {
    const screen = activityScreen({ wide });
    screen.render();
    screen.find(({ props }) => props.testID === 'transaction-filters').props.onPress();
    screen.render();
    const accounts = screen.find(({ props }) => props.testID === 'filter-chip-accounts').props;
    if (wide) accounts.ref({ measureInWindow: (receive) => receive(18, 100, 80, 44) });
    screen.accountCatalog.isError = true;
    accounts.onPress();
    screen.render();
    assert.equal(screen.find(({ type }) => type === 'MultiSelectSheet' || type === 'DesktopMultiSelectDropdown'), undefined);
    screen.find(({ props }) => props.message === 'Could not load accounts.').props.onRetry();
    assert.deepEqual(screen.reads, ['accounts']);
    screen.accountCatalog.isError = false;
    screen.render();
    assert.equal(screen.find(({ type }) => type === (wide ? 'DesktopMultiSelectDropdown' : 'MultiSelectSheet')).props.title, 'Accounts');
  }
});

test('a failed saved search retries its reviewed query, or explicitly leaves it with the exact filters', () => {
  const screen = activityScreen();
  screen.render();
  const saved = screen.find(({ type }) => type === 'ActivitySavedSearches').props;
  saved.onOpen({ id: 'saved', revision: day, name: 'Review coffee' }, {
    ...saved.draft, query: 'coffee %', scope: 'review', accountIds: [accountId],
  });
  screen.render();
  const reviewed = screen.filters();
  screen.page.isError = true;
  screen.render();
  assert.equal(screen.list(), undefined);
  screen.find(({ props }) => props.message === 'Could not load this saved search.').props.onRetry();
  assert.deepEqual(screen.reads, ['page']);
  assert.deepEqual(screen.filters(), reviewed);
  screen.page.error = Object.assign(new Error('Changed'), { code: '40001' });
  screen.render();
  assert.equal(screen.find(({ props }) => props.message?.startsWith('This saved search changed')).props.onRetry, undefined);
  screen.action('Leave saved search').props.onPress();
  screen.render();
  assert.deepEqual(screen.filters(), { includeRowReferences: true, search: 'coffee %', accountIds: [accountId], needsReview: true });
});

test('saved Activity retries a failed next page without hiding verified rows unless the revision or access fails', () => {
  const screen = activityScreen();
  screen.render();
  const saved = screen.find(({ type }) => type === 'ActivitySavedSearches').props;
  saved.onOpen({ id: 'saved', revision: day, name: 'Saved example' }, { ...saved.draft, query: 'example' });
  Object.assign(screen.page, { hasNextPage: true, isSuccess: false, isError: true, isFetchNextPageError: true,
    error: new TypeError('Network request failed') });
  screen.render();
  assert.ok(screen.list());
  assert.match(renderedText(screen.summary()), /^1 match loaded/);
  screen.action('Retry loading more transactions').props.onPress();
  assert.deepEqual(screen.reads, ['next page']);

  for (const code of ['40001', '42501', 'PGRST301']) {
    screen.page.error = Object.assign(new Error('Could not verify saved results'), { code });
    screen.render();
    assert.equal(screen.list(), undefined);
    assert.equal(screen.summary(), undefined);
    assert.equal(screen.action('Retry loading more transactions'), undefined);
    assert.equal(screen.filters().savedActivitySearch.id, 'saved');
  }
});

test('selecting only split allocations exposes individual editing and withholds unsupported bulk actions', () => {
  const screen = activityScreen({ params: { categoryId: accountId } });
  const child = { ...transaction, id: 'allocation', parent_id: 'original', is_hidden: false };
  const original = { ...transaction, id: 'original', is_hidden: false };
  screen.page.data.pages[0].transactions = [child, original];
  screen.render();
  screen.measure(1100);
  screen.render();
  screen.action('Select transactions').props.onPress();
  screen.render();
  screen.list().props.renderItem({ item: child }).props.children.props.onToggleSelect();
  screen.render();
  assert.equal(screen.action('Actions').props.disabled, true);
  assert.equal(screen.action('Mark reviewed').props.disabled, true);
  assert.ok(screen.find(({ props }) => props.children === 'Bulk actions apply to original transactions. Open an allocation to edit it individually.'));
  screen.list().props.renderItem({ item: original }).props.children.props.onToggleSelect();
  screen.render();
  assert.equal(screen.action('Actions').props.disabled, false);
  screen.action('Exit transaction selection').props.onPress();
  screen.render();
  screen.list().props.renderItem({ item: child }).props.children.props.onPress({ currentTarget: {} });
  assert.deepEqual(screen.opened, [{ pathname: '/transaction/[id]', params: { id: 'allocation' } }]);
});

test('filtered review opens the split original whose review flag controls inclusion', () => {
  const allocation = { ...transaction, id: 'allocation', parent_id: 'original', is_hidden: false, needs_review: false };
  const screen = activityScreen({ params: { categoryId: accountId, review: '1' } });
  screen.page.data.pages[0].transactions = [allocation];
  screen.render();
  assert.deepEqual(screen.filters(), { includeRowReferences: true, categoryIds: [accountId], needsReview: true });
  const row = screen.list().props.renderItem({ item: allocation }).props.children.props;
  row.onPress({ currentTarget: {} });
  assert.deepEqual(screen.opened, [{ pathname: '/transaction/[id]', params: { id: 'original' } }]);
  assert.equal(row.reviewOriginal, true);

  const activity = activityScreen({ params: { categoryId: accountId } });
  activity.render();
  const ordinaryRow = activity.list().props.renderItem({ item: allocation }).props.children.props;
  ordinaryRow.onPress({ currentTarget: {} });
  assert.deepEqual(activity.opened, [{ pathname: '/transaction/[id]', params: { id: 'allocation' } }]);
  assert.equal(ordinaryRow.reviewOriginal, false);
});

test('iOS resumes the original bulk menu after a lock and ignores its older dismissal during retry', () => {
  for (const interruptBeforeRender of [true, false]) {
    const screen = activityScreen({ platform: 'ios', wide: false, effects: true });
    screen.page.data.pages[0].transactions = [{ ...transaction, is_hidden: false, account_id: accountId }];
    const menu = () => screen.find(({ props }) => props.title === 'Update selected transactions')?.props;
    const showing = (name) => screen.find(({ type }) => type === name)?.props.visible;
    screen.render();
    screen.action('Select transactions').props.onPress();
    screen.render();
    screen.action('Select loaded').props.onPress();
    screen.render();
    screen.action('Actions').props.onPress();
    screen.render();
    assert.equal(menu().visible, true);
    screen.action('Categorize').props.onPress();
    if (!interruptBeforeRender) {
      screen.render();
      assert.equal(menu().visible, false);
    }
    const staleDismiss = menu().onDismiss;
    screen.suspend();
    screen.render();
    assert.equal(menu()?.visible, true, 'return to the menu with the selection intact');
    assert.equal(showing('CategoryPicker'), false);
    screen.action('Add tag').props.onPress();
    screen.render();
    const dismiss = menu().onDismiss;
    staleDismiss();
    screen.render();
    assert.equal(menu()?.visible, false, 'older callback must not advance the new transition');
    assert.equal(showing('TagPicker'), false);
    dismiss();
    dismiss();
    screen.render();
    assert.equal(menu(), undefined);
    assert.equal(showing('TagPicker'), true);
    assert.equal(screen.request.variables, null);
  }
});

test('an iOS bulk action with no dismissal event returns to the intact selection', () => {
  const screen = activityScreen({ platform: 'ios', wide: false, effects: true });
  screen.page.data.pages[0].transactions = [{ ...transaction, is_hidden: false, account_id: accountId }];
  const menu = () => screen.find(({ props }) => props.title === 'Update selected transactions')?.props;
  screen.render();
  for (const label of ['Select transactions', 'Select loaded', 'Actions', 'Categorize']) {
    screen.action(label).props.onPress();
    screen.render();
  }
  const old = menu();
  assert.equal(old.visible, false);
  screen.dismissal.expire();
  screen.render();
  assert.equal(menu().visible, true);
  screen.action('Add tag').props.onPress();
  screen.render();
  old.onDismiss();
  screen.render();
  assert.equal(menu().visible, false);
  menu().onDismiss();
  screen.render();
  assert.equal(screen.find(({ type }) => type === 'TagPicker').props.visible, true);
  assert.equal(screen.dismissal.timers.size, 0);
  assert.equal(screen.request.variables, null);
});

test('iOS restores account choice if interrupted on the way to merchant review', () => {
  const screen = activityScreen({ platform: 'ios', wide: false, effects: true });
  const secondId = '1d0e0a5d-c658-4d9c-9fc4-de02c454e716';
  screen.accountCatalog.data.push({ ...screen.accountCatalog.data[0], id: secondId, name: 'Savings' });
  screen.page.data.pages[0].transactions = [accountId, secondId].map((id, index) => ({
    ...transaction, id: `row-${index}`, is_hidden: false, account_id: id,
  }));
  const modal = (title) => screen.find(({ props }) => props.title === title)?.props;
  const review = () => screen.find(({ type }) => type === 'LedgerMerchantReview')?.props;
  screen.render();
  for (const label of ['Select transactions', 'Select loaded', 'Actions', 'Change merchant']) {
    screen.action(label).props.onPress();
    screen.render();
  }
  const firstDismiss = modal('Update selected transactions').onDismiss;
  firstDismiss();
  screen.render();
  assert.equal(modal('Choose an account').visible, true);
  screen.action('Checking').props.onPress();
  screen.render();
  const interrupted = modal('Choose an account');
  assert.equal(interrupted.visible, false);
  screen.suspend();
  interrupted.onDismiss();
  screen.render();
  assert.equal(modal('Choose an account')?.visible, true);
  assert.equal(review(), undefined);
  screen.action('Savings').props.onPress();
  screen.render();
  firstDismiss();
  interrupted.onDismiss();
  screen.render();
  assert.equal(modal('Choose an account')?.visible, false);
  assert.equal(review(), undefined);
  modal('Choose an account').onDismiss();
  screen.render();
  assert.equal(review()?.account.id, secondId);
  assert.deepEqual(review()?.rows.map((row) => row.id), ['row-1']);
  assert.equal(screen.request.variables, null);
});

test('bulk review in filtered Assigned to me marks only the explicitly selected, eligible originals', () => {
  for (const options of [
    { platform: 'web', wide: true, width: 1180, fontScale: 1 },
    { platform: 'android', wide: false, width: 320, fontScale: 2 },
  ]) {
    const screen = activityScreen({ ...options, params: { categoryId: accountId } });
    const original = { ...transaction, id: 'purchase', is_hidden: false, needs_review: true };
    const allocation = { ...original, id: 'allocation', parent_id: 'other-purchase', needs_review: false };
    screen.page.data.pages[0].transactions = [allocation, original];
    screen.render();
    screen.measure(options.width);
    screen.action('Assigned to me').props.onPress();
    screen.render();
    assert.deepEqual(screen.filters(), { includeRowReferences: true, assignedReview: true, categoryIds: [accountId] });

    screen.revealActivityActions();
    screen.action('Select transactions').props.onPress();
    screen.render();
    screen.list().props.renderItem({ item: allocation }).props.children.props.onToggleSelect();
    screen.render();
    assert.equal(screen.action(options.wide ? 'Mark reviewed' : 'Actions').props.disabled, true);

    screen.action('Select loaded').props.onPress();
    screen.render();
    assert.ok(screen.find(({ type, props }) => type === 'Text' && renderedText(props.children) === '2 selected'));
    assert.ok(screen.find(({ type, props }) => type === 'Text' &&
      renderedText(props.children).startsWith('1 can be marked reviewed. 1 split allocation will be skipped.')));
    if (!options.wide) {
      screen.action('Actions').props.onPress();
      screen.render();
    }
    const review = screen.action('Mark reviewed').props;
    assert.equal(review.disabled, false);
    review.onPress();
    assert.deepEqual(screen.request.variables.operation, {
      action: 'review', rows: [{ id: original.id, updated_at: original.updated_at }],
      expectedHidden: false, referenceId: undefined,
    });
  }
});

test('bulk categorization describes the impact and restores categories through the Activity Undo receipt', async () => {
  const screen = activityScreen({ platform: 'ios', wide: false, effects: true });
  const debit = { ...transaction, id: 'debit', is_hidden: false };
  const credit = { ...debit, id: 'credit', amount_cents: 175, currency: 'CAD' };
  const allocation = { ...debit, id: 'allocation', amount_cents: 175, parent_id: 'other-purchase' };
  screen.page.data.pages[0].transactions = [debit, credit, allocation];
  screen.render();
  screen.action('Select transactions').props.onPress();
  screen.render();
  screen.action('Select loaded').props.onPress();
  screen.render();
  screen.action('Actions').props.onPress();
  screen.render();
  screen.action('Categorize').props.onPress();
  screen.render();
  screen.find(({ props }) => props.title === 'Update selected transactions').props.onDismiss();
  screen.render();
  const picker = screen.find(({ type, props }) => type === 'CategoryPicker' && props.visible).props;
  assert.equal(picker.impact.moneyIn, true);
  assert.equal(picker.impact.moneyOut, true);
  assert.equal(picker.targetSummary, undefined);
  const category = screen.categoryCatalog.data[0].categories[0];
  assert.match(picker.description, /2 eligible. 1 skipped/);
  assert.match(categoryImpact.categoryImpact(category, 'expense', picker.impact), /Budget only counts USD activity/);
  assert.match(categoryImpact.categoryImpact(category, 'transfer', picker.impact), /Excluded from Reports and Budget/);
  assert.equal(screen.request.variables, null);
  picker.onSelect(category);
  assert.equal(screen.request.variables.operation.action, 'categorize');
  assert.equal(screen.request.variables.operation.referenceId, category.id);
  const result = { changed: [{ id: debit.id, updated_at: 'receipt-revision' }], stale: 0, unsupported: 0, unchanged: 1 };
  screen.setRpcResult({ ...result, undo_id: 'category-receipt' });
  const applied = await screen.request.callbacks.mutationFn(screen.request.variables);
  assert.deepEqual(screen.rpcCalls[0], { name: 'apply_reviewed_ledger_categories', args: {
    p_request_id: 'category-check-id', p_expected_hidden: false,
    p_choice: { ...category, group_name: 'Expenses', group_type: 'expense' },
    p_rows: [debit, credit].map(({ id, updated_at }) => ({ id, updated_at })),
  } });
  await screen.request.callbacks.onSuccess(applied, screen.request.variables);
  screen.request.callbacks.onSettled();
  screen.render();
  const receipt = {};
  screen.find(({ type, props }) => type === 'Text' && renderedText(props.children).startsWith('Categorized 1')).props.ref.current = receipt;
  screen.paint();
  assert.deepEqual(screen.nativeFocus, [{ control: receipt, event: 'focus' }]);
  assert.ok(screen.action('Undo'));
  screen.action('Undo').props.onPress();
  screen.setRpcResult({ ...result, unsupported: 0, unchanged: 0 });
  const undone = await screen.request.callbacks.mutationFn(screen.request.variables);
  assert.deepEqual(screen.rpcCalls[1], { name: 'undo_ledger_bulk_change', args: { p_undo_id: 'category-receipt' } });
  await screen.request.callbacks.onSuccess(undone, screen.request.variables);
  screen.request.callbacks.onSettled();
  screen.render();
  assert.equal(screen.action('Undo'), undefined);
  const notice = {};
  screen.find(({ props }) => props.children === 'Undid the change on 1 transaction.').props.ref.current = notice;
  screen.paint();
  assert.deepEqual(screen.nativeFocus.at(-1), { control: notice, event: 'focus' });
});

function bulkFocusScreen(wide, rows = [{ ...transaction, is_hidden: false }]) {
  class Control {
    ownerDocument = document;
    isConnected = true;
    getClientRects() { return [true]; }
    closest(selector) { return this.dialog && selector === '[aria-modal="true"]' ? dialog : null; }
    focus() { document.activeElement = this; }
    scrollIntoView() {}
  }
  const document = {
    body: {}, visibilityState: 'visible', dialogOpen: false,
    defaultView: { HTMLElement: Control, getComputedStyle: () => ({ visibility: 'visible' }) },
    querySelectorAll: () => document.dialogOpen ? [dialog] : [],
  };
  const dialog = new Control();
  dialog.contains = (node) => node.dialog;
  document.activeElement = document.body;
  const params = {};
  const screen = activityScreen({ wide, width: wide ? 1100 : 390, effects: true, document, params });
  screen.page.data.pages[0].transactions = rows;
  const chooser = () => screen.find(({ type, props }) => type === 'CategoryPicker' && props.visible)?.props;
  const openCategory = () => {
    for (const label of ['Actions', 'Categorize']) {
      screen.action(label).props.onPress();
      screen.render();
    }
    return chooser();
  };
  const bindText = (test) => {
    const node = new Control();
    screen.find(({ type, props }) => type === 'Text' && props.ref && test.test(renderedText(props.children))).props.ref.current = node;
    return node;
  };
  screen.render();
  for (const label of ['Select transactions', 'Select loaded']) {
    screen.action(label).props.onPress();
    screen.render();
  }
  return { screen, document, Control, bindText, openCategory, chooser, params };
}

test('a single eligible categorization identifies the Activity row and drops it when access or selection changes', () => {
  const debit = { ...transaction, is_hidden: false, currency: 'CAD', amount_cents: -4000,
    description: 'Statement memo', merchant: { name: 'Willow ceramics' } };
  const allocation = { ...debit, id: 'allocation', parent_id: 'original' };
  const { screen, openCategory, chooser } = bulkFocusScreen(false, [debit, allocation]);
  const picker = openCategory();
  assert.deepEqual(picker.targetSummary, { name: 'Willow ceramics', amount: '-CA$40.00' });
  assert.equal(picker.description, '1 eligible. 1 skipped. Review status stays the same.');
  screen.setAccess({ status: 'checking' });
  screen.render();
  assert.equal(chooser()?.targetSummary, undefined);
  const category = screen.categoryCatalog.data[0].categories[0];
  assert.equal(picker.onSelect(category), false);
  screen.setAccess({ status: 'ready' });
  screen.page.data.pages = [{ ...screen.page.data.pages[0], transactions: [{ ...debit, updated_at: 'new' }] }];
  screen.render();
  assert.equal(chooser()?.targetSummary, undefined);
  assert.equal(picker.onSelect(category), false);
  assert.equal(screen.request.variables, null);

  const credit = { ...debit, amount_cents: 4000, merchant: null };
  const single = bulkFocusScreen(false, [credit]).openCategory();
  assert.deepEqual(single.targetSummary, { name: 'Statement memo', amount: '+CA$40.00' });
  assert.equal(single.description, 'Review status stays the same.');
});

test('keyboard categorization makes the receipt reachable and a stale Undo focuses its error', async () => {
  for (const wide of [false, true]) {
    const { screen, document, Control, bindText, openCategory } = bulkFocusScreen(wide);
    const picker = openCategory();
    const choice = new Control();
    choice.dialog = true;
    choice.focus();
    document.dialogOpen = true;
    picker.onSelect(screen.categoryCatalog.data[0].categories[0]);
    picker.onClose();
    const result = { changed: [{ id: transaction.id, updated_at: 'new' }], stale: 0, unsupported: 0, unchanged: 0, undo_id: 'receipt' };
    await screen.request.callbacks.onSuccess(result, screen.request.variables);
    screen.request.callbacks.onSettled();
    screen.render();
    const receipt = bindText(/^Categorized 1 transaction/);
    screen.paint();
    assert.equal(document.activeElement, choice, 'wait until focus can leave the closing dialog');
    document.dialogOpen = false;
    choice.isConnected = false;
    document.activeElement = document.body;
    screen.paint();
    assert.equal(document.activeElement, receipt);

    const undo = new Control();
    undo.focus();
    screen.action('Undo').props.onPress();
    screen.request.callbacks.onError(Object.assign(new Error('Changed'), { code: '40001' }), screen.request.variables);
    screen.request.callbacks.onSettled();
    screen.render();
    const error = bindText(/^This change can no longer be undone/);
    screen.paint();
    assert.equal(document.activeElement, error);
    assert.equal(screen.action('Undo'), undefined);
  }
});

test('category dismissal returns focus only for the current picker and leaves later focus alone', () => {
  const { screen, document, Control, bindText, openCategory, chooser } = bulkFocusScreen(true);
  const picker = openCategory();
  const action = new Control();
  screen.action('Actions').props.ref.current = action;
  picker.onClose();
  screen.render();
  screen.paint();
  assert.equal(document.activeElement, action);

  const next = openCategory();
  picker.onClose();
  screen.render();
  assert.ok(chooser());
  const search = new Control();
  search.focus();
  screen.page.data.pages = [{ ...screen.page.data.pages[0] }];
  screen.render();
  screen.render();
  bindText(/^The ledger changed/);
  screen.paint();
  assert.equal(document.activeElement, search);
  next.onClose();
  assert.equal(screen.request.variables, null);
});

test('keyboard categorization failure focuses the update error when the selection closes', () => {
  const { screen, document, Control, bindText, openCategory } = bulkFocusScreen(true);
  const choice = new Control();
  const picker = openCategory();
  choice.focus();
  picker.onSelect(screen.categoryCatalog.data[0].categories[0]);
  screen.request.callbacks.onError(Object.assign(new Error('Changed'), { code: '40001' }), screen.request.variables);
  screen.request.callbacks.onSettled();
  screen.render();
  const error = bindText(/^The selection changed/);
  screen.paint();
  assert.equal(document.activeElement, error);
  assert.ok(screen.action('Refresh'));
});

test('checking an interrupted category update retrieves Undo without sending another write', async () => {
  const { screen, openCategory } = bulkFocusScreen(false);
  const picker = openCategory();
  const choice = screen.categoryCatalog.data[0].categories[0];
  assert.equal(picker.onSelect({ ...choice, name: 'Outdated label' }), false);
  assert.equal(screen.request.variables, null);
  picker.onSelect(choice);
  const mutation = screen.request.callbacks;
  const request = screen.request.variables;
  screen.setRpcResult(undefined);
  await assert.rejects(mutation.mutationFn(request));
  mutation.onError(new Error('Unexpected network error'), request);
  mutation.onSettled();
  screen.render();
  assert.equal(screen.action('Undo'), undefined);
  const check = screen.action('Check update').props;
  check.onPress();
  check.onPress();
  const recovery = screen.request.variables;
  assert.equal(recovery.kind, 'check');
  const result = { changed: [{ id: 'entry', updated_at: 'after' }], stale: 0, unsupported: 0, unchanged: 0, undo_id: 'recovered' };
  screen.setRpcResult(result);
  const recovered = await screen.request.callbacks.mutationFn(recovery);
  assert.deepEqual(screen.rpcCalls.map(({ name }) => name), ['apply_reviewed_ledger_categories', 'check_ledger_category_update']);
  assert.deepEqual(screen.rpcCalls[1].args, { p_request_id: 'category-check-id' });
  await screen.request.callbacks.onSuccess(recovered, recovery);
  screen.request.callbacks.onSettled();
  screen.render();
  assert.equal(screen.action('Check update'), undefined);
  check.onPress();
  assert.equal(screen.request.variables, recovery, 'a retired check cannot run after authoritative success');
  screen.action('Undo').props.onPress();
  assert.equal(screen.request.variables.undoId, 'recovered');
});

test('same-reader saved searches and linked filters keep the unconfirmed category update', async () => {
  const { screen, openCategory, params } = bulkFocusScreen(false);
  openCategory().onSelect(screen.categoryCatalog.data[0].categories[0]);
  const applied = screen.request.variables;
  screen.request.callbacks.onError(new Error('Response lost'), applied);
  screen.request.callbacks.onSettled();
  screen.render();
  assert.ok(screen.action('Check update'));

  const saved = screen.find(({ type }) => type === 'ActivitySavedSearches');
  saved.props.onOpen({ id: 'saved', revision: day, name: 'Review coffee' },
    core.readActivitySearchSettings({ ...saved.props.draft, scope: 'review', query: 'coffee' }));
  screen.render();
  assert.equal(screen.filters().search, 'coffee');
  assert.ok(screen.action('Check update'), 'applying a saved search still lets the reader check the earlier write');

  Object.assign(params, { accountId, resetFilters: '1' });
  screen.render();
  screen.render();
  assert.equal(screen.filters().search, undefined);
  assert.deepEqual(screen.filters().accountIds, [accountId]);
  screen.action('Check update').props.onPress();
  const { callbacks, variables } = screen.request;
  const result = { changed: [{ id: 'row', updated_at: 'after' }], stale: 0, unsupported: 0, unchanged: 0, undo_id: 'recovered' };
  screen.setRpcResult(result);
  await callbacks.onSuccess(await callbacks.mutationFn(variables), variables);
  callbacks.onSettled();
  screen.render();
  assert.deepEqual(screen.rpcCalls, [{ name: 'check_ledger_category_update', args: { p_request_id: 'category-check-id' } }]);
  assert.equal(screen.action('Check update'), undefined);
  assert.ok(screen.action('Undo'));
});

test('unconfirmed category edits can be checked again after transport errors and stop on a stale receipt', () => {
  const { screen, openCategory } = bulkFocusScreen(true);
  openCategory().onSelect(screen.categoryCatalog.data[0].categories[0]);
  let oldCheck;
  for (const code of ['', '', '40001']) {
    const pending = screen.request.variables;
    screen.request.callbacks.onError(Object.assign(new Error('Error'), { code }), pending);
    screen.request.callbacks.onSettled();
    oldCheck?.();
    assert.equal(screen.request.variables, pending, 'only the latest confirmation notice can run a check');
    screen.render();
    if (code) break;
    oldCheck = screen.action('Check update').props.onPress;
    oldCheck();
    assert.equal(screen.request.variables.kind, 'check');
  }
  assert.equal(screen.action('Check update'), undefined);
  assert.ok(screen.action('Refresh'));
  assert.equal(screen.action('Undo'), undefined);
});

test('dismissing a category check or changing access retires its old controls', () => {
  for (const retire of ['dismiss', 'new session', 'permission change']) {
    const { screen, openCategory } = bulkFocusScreen(false);
    openCategory().onSelect(screen.categoryCatalog.data[0].categories[0]);
    const pending = screen.request.variables;
    screen.request.callbacks.onError(new Error('Response lost'), pending);
    screen.request.callbacks.onSettled();
    screen.render();

    const check = screen.action('Check update').props.onPress;
    if (retire === 'dismiss') screen.action('Dismiss transaction update').props.onPress();
    else if (retire === 'new session') {
      screen.changeSession();
      screen.render();
    } else screen.setAccess({ revision: 1 });

    check();
    assert.equal(screen.request.variables, pending, retire);
    screen.render();
    assert.equal(screen.action('Check update'), undefined, retire);
    assert.equal(screen.action('Dismiss transaction update'), undefined, retire);
  }
});

test('a late category result cannot show an Undo or a check in a replacement sign-in', async () => {
  for (const sameReader of [true, false]) {
    for (const delivered of ['success', 'error']) {
      const { screen, openCategory } = bulkFocusScreen(false);
      const picker = openCategory();
      picker.onSelect(screen.categoryCatalog.data[0].categories[0]);
      const { callbacks, variables } = screen.request;
      const result = { changed: [{ id: 'entry', updated_at: 'after' }], stale: 0, unsupported: 0, unchanged: 0, undo_id: 'old-receipt' };
      screen.setRpcResult(result);
      await callbacks.mutationFn(variables);

      screen.changeSession();
      if (!sameReader) screen.setViewer('other-reader', 'other-household');
      screen.render();
      assert.throws(() => callbacks.mutationFn(variables), /active ledger changed/);
      if (delivered === 'success') await callbacks.onSuccess(result, variables);
      else callbacks.onError(new Error('Response lost'), variables);
      callbacks.onSettled();
      screen.render();

      assert.equal(screen.action('Undo'), undefined);
      assert.equal(screen.action('Check update'), undefined);
      assert.equal(picker.onSelect(screen.categoryCatalog.data[0].categories[0]), false);
      assert.equal(screen.rpcCalls.length, 1);
    }
  }
});

test('an old Undo callback cannot act after the same reader signs in again', async () => {
  const { screen, openCategory } = bulkFocusScreen(false);
  openCategory().onSelect(screen.categoryCatalog.data[0].categories[0]);
  const { callbacks, variables } = screen.request;
  await callbacks.onSuccess({ changed: [{ id: 'entry', updated_at: 'after' }],
    stale: 0, unsupported: 0, unchanged: 0, undo_id: 'old-receipt' }, variables);
  callbacks.onSettled();
  screen.render();
  const undo = screen.action('Undo').props.onPress;
  screen.changeSession();
  screen.render();
  assert.equal(screen.action('Undo'), undefined);
  undo();
  assert.equal(screen.request.variables, variables);
});

test('a permission revision hides a category receipt before a pending result can restore it', async () => {
  const { screen, openCategory } = bulkFocusScreen(false);
  openCategory().onSelect(screen.categoryCatalog.data[0].categories[0]);
  const { callbacks, variables } = screen.request;
  screen.setAccess({ revision: 1 });
  assert.throws(() => callbacks.mutationFn(variables), /active ledger changed/);
  await callbacks.onSuccess({ changed: [{ id: 'entry', updated_at: 'after' }],
    stale: 0, unsupported: 0, unchanged: 0, undo_id: 'old-receipt' }, variables);
  callbacks.onSettled();
  screen.render();
  assert.equal(screen.action('Undo'), undefined);
  assert.equal(screen.rpcCalls.length, 0);
});

test('bulk category selection rejects a stale category group at the point of use', () => {
  const { screen, openCategory } = bulkFocusScreen(false);
  const oldPicker = openCategory();
  const previous = screen.categoryCatalog.data[0];
  const category = previous.categories[0];
  screen.categoryCatalog.data = [{ ...previous, type: 'transfer' }];
  screen.render();
  assert.equal(oldPicker.onSelect(category), false);
  assert.equal(screen.request.variables, null);
  screen.find(({ type, props }) => type === 'CategoryPicker' && props.visible).props.onSelect(category);
  assert.equal(screen.request.variables.operation.categoryReview.choice.group_type, 'transfer');
});

test('matched transfers and split originals do not open an empty category picker', () => {
  const screen = activityScreen({ wide: false });
  screen.page.data.pages[0].transactions = [
    { ...transaction, id: 'transfer', is_hidden: false, transfer_pair_id: 'matched' },
    { ...transaction, id: 'split', is_hidden: false, has_splits: true },
  ];
  screen.render();
  for (const label of ['Select transactions', 'Select loaded', 'Actions']) {
    screen.action(label).props.onPress();
    screen.render();
  }
  const categorize = screen.action('Categorize').props;
  assert.equal(categorize.disabled, true);
  categorize.onPress();
  screen.render();
  assert.equal(screen.find(({ type }) => type === 'CategoryPicker').props.visible, false);
  assert.equal(screen.request.variables, null);
});

test('daily totals never combine currencies, posting states, or unfinished pages', () => {
  const screen = activityScreen();
  screen.page.data.pages[0].transactions = [
    { ...transaction, id: 'usd-part', parent_id: 'original' },
    { ...transaction, id: 'cad-posted', currency: 'CAD', amount_cents: 450 },
    { ...transaction, id: 'usd-pending', currency: 'usd', amount_cents: -305, is_pending: true },
  ];
  screen.render();
  assert.deepEqual(screen.list().props.sections[0].totals, [
    { currency: 'CAD', pending: false, cents: 450n },
    { currency: 'USD', pending: false, cents: -123n },
    { currency: 'USD', pending: true, cents: -305n },
  ]);
  screen.page.hasNextPage = true;
  screen.render();
  assert.deepEqual(screen.list().props.sections[0].totals, []);
});

test('a committed Activity search summarizes exact matches across days without a summary while typing', () => {
  for (const wide of [false, true]) {
    const screen = activityScreen({ wide, fontScale: wide ? 1 : 1.4 });
    screen.page.data.pages[0].transactions = Array.from({ length: 14 }, (_, index) => ({
      ...transaction, id: `row-${index}`, date: `2026-12-${String(21 - index).padStart(2, '0')}`,
      amount_cents: -1001, is_hidden: false,
    }));
    screen.render();
    screen.measure(wide ? 1100 : 320);
    screen.render();
    assert.equal(screen.summary(), undefined);

    screen.action('Search transactions').props.onChangeText('test vendor');
    screen.render();
    assert.equal(screen.summary(), undefined);

    screen.action('Search transactions').props.onSubmitEditing({ nativeEvent: { text: 'test vendor' } });
    screen.render();
    assert.match(renderedText(screen.summary()), /14 matchesPosted net · USD -\$140\.14/);
    assert.equal(screen.action('Load more matching transactions'), undefined);
    assert.doesNotMatch(renderedText(screen.summary()), /test vendor|row-/);

    screen.action('Search transactions').props.onChangeText('different vendor');
    screen.render();
    assert.equal(screen.summary(), undefined);
  }
});

test('a narrow filtered Activity shares one row between search and its controls without losing the query', () => {
  const screen = activityScreen({ params: { accountId }, wide: false });
  screen.render();
  screen.measure(320);
  screen.render();
  screen.action('Search transactions').props.onSubmitEditing({ nativeEvent: { text: 'Cove Coffee' } });
  screen.render();

  const toolbar = () => screen.find(({ props }) => props.testID === 'transaction-search-toolbar');
  assert.match(toolbar().props.className, /\bflex-row\b/);
  const [searchRow, actionsRow] = toolbar().props.children;
  assert.match(searchRow.props.className, /\bborder-field-outline\b/);
  for (const label of ['Search transactions', 'Clear transaction search']) {
    const classes = screen.action(label).props.className.split(' ');
    for (const token of ['web:focus-visible:ring-inset', 'web:focus-visible:ring-mint-600', 'dark:web:focus-visible:ring-mint-300',
      'ios:border-2', 'ios:focus:border-mint-600', 'android:border-2', 'dark:android:focus:border-mint-300']) {
      assert.ok(classes.includes(token), `${label} uses ${token}`);
    }
  }
  assert.ok([...elements(searchRow)].some(({ props }) => props.value === 'Cove Coffee'));
  assert.deepEqual(actionsRow.props.children.filter(Boolean).map(({ props }) => props.accessibilityLabel),
    ['Transaction filters, 1 active', 'Saved searches']);
  assert.deepEqual(actionsRow.props.children.filter(Boolean).map(renderedText), ['Filters', '']);
  for (const action of actionsRow.props.children.filter(Boolean)) assert.match(action.props.className, /min-h-11 min-w-11/);
  assert.match(screen.action('Clear transaction search').props.className, /h-11 w-11/);
  assert.ok(screen.summary());

  const searchRef = screen.action('Search transactions').props.ref;
  screen.measure(390);
  screen.render();
  assert.match(toolbar().props.className, /\bflex-row\b/);
  assert.deepEqual(toolbar().props.children[1].props.children.filter(Boolean).map(renderedText), ['Filters', '']);

  screen.measure(480);
  screen.render();
  assert.match(toolbar().props.className, /\bflex-row\b/);
  assert.equal(screen.action('Search transactions').props.value, 'Cove Coffee');
  assert.equal(screen.action('Search transactions').props.ref, searchRef);
  assert.deepEqual(screen.filters(), { includeRowReferences: true, search: 'Cove Coffee', accountIds: [accountId] });
});

test('phone Activity keeps touch targets, saved search return and selection available with enlarged text', () => {
  for (const platform of ['web', 'ios', 'android']) {
    const screen = activityScreen({ platform, width: 320, wide: false, fontScale: 2 });
    screen.page.data.pages[0].transactions = [{ ...transaction, is_hidden: false, account_id: accountId }];
    screen.render();
    const header = screen.find(({ props }) => props.testID === 'transaction-entry-actions');
    assert.deepEqual(header.props.children.filter(Boolean).map(({ props }) => props.accessibilityLabel),
      ['Add transaction', 'Activity actions']);
    assert.equal(screen.action('Refresh transactions'), undefined);
    assert.equal(screen.action('Import transactions'), undefined);
    assert.equal(screen.action('Select transactions'), undefined);
    screen.revealActivityActions();
    const actions = screen.find(({ props }) => props.nativeID === 'activity-entry-tools');
    assert.deepEqual(actions.props.children.filter(Boolean).map(({ props }) => props.accessibilityLabel),
      ['Refresh transactions', 'Import transactions', 'Select transactions']);
    const savedSearches = screen.action('Saved searches');
    const tools = [...header.props.children.filter(Boolean), ...actions.props.children, screen.action('Transaction filters'), savedSearches];
    const title = screen.find(({ props }) => props['aria-level'] === 1 && props.children === 'Transactions');
    assert.match(title.props.className, /text-2xl/);
    assert.equal(renderedText(screen.action('Transaction filters')), '');
    assert.equal(screen.action('Search transactions').props.placeholder, 'Search');
    assert.match(screen.action('Search transactions').props.className, /ios:min-h-\[48px\] android:min-h-\[48px\]/);
    for (const { props } of tools) {
      assert.match(props.className, /min-h-11 min-w-11.*ios:min-h-\[44px\] ios:min-w-\[44px\]/);
      assert.match(props.className, /android:min-h-\[48px\] android:min-w-\[48px\]/);
    }
    const bookmark = {};
    savedSearches.props.ref.current = bookmark;
    savedSearches.props.onPress();
    screen.render();
    const saved = screen.find(({ type }) => type === 'ActivitySavedSearches').props;
    assert.equal(saved.visible, true);
    assert.equal(saved.trigger.current, bookmark);
    saved.onClose();

    screen.action('Needs review').props.onPress();
    screen.render();
    screen.action('Select transactions').props.onPress();
    screen.render();
    assert.equal(screen.action('Exit transaction selection').props.accessibilityState.selected, true);
    assert.equal(screen.action('Activity actions').props['aria-expanded'], false);
    screen.revealActivityActions();
    assert.equal(screen.action('Refresh transactions').props.disabled, true);
    screen.action('Select loaded').props.onPress();
    screen.render();
    assert.ok(screen.find(({ props }) => renderedText(props.children) === '1 selected'));
    screen.action('Exit transaction selection').props.onPress();
    screen.render();
    assert.equal(screen.action('Needs review').props.accessibilityState.selected, true);
    assert.equal(screen.action('Hidden').props.accessibilityState.selected, false);
    assert.equal(screen.action('Exit transaction selection'), undefined);
    assert.equal(screen.action('Search transactions').props.role, 'searchbox');
  }
});

test('the compact Activity actions disclose with Escape and move keyboard focus through selection', () => {
  class Control {
    ownerDocument = document;
    isConnected = true;
    closest() { return null; }
    getClientRects() { return [{}]; }
    focus() { document.activeElement = this; }
    scrollIntoView() {}
  }
  const document = { visibilityState: 'visible', body: {}, querySelectorAll: () => [],
    defaultView: { HTMLElement: Control, getComputedStyle: () => ({ visibility: 'visible' }) } };
  const screen = activityScreen({ width: 390, wide: false, effects: true, document });
  screen.render();
  const search = screen.action('Search transactions').props.ref;
  // Browser text-only zoom changes rem units while leaving RN's fontScale alone.
  screen.find(({ props }) => props.testID === 'activity-text-scale').props.onLayout({ nativeEvent: { layout: { width: 32 } } });
  screen.render();
  const trigger = new Control();
  screen.action('Activity actions').props.ref.current = trigger;
  trigger.focus();
  screen.revealActivityActions();
  const panel = () => screen.find(({ props }) => props.nativeID === 'activity-entry-tools');
  assert.equal(screen.action('Activity actions').props['aria-controls'], panel().props.nativeID);
  const choice = new Control();
  choice.focus();
  panel().props.onKeyUp({ key: 'Escape' });
  screen.render();
  screen.paint();
  assert.equal(document.activeElement, trigger);
  assert.equal(panel(), undefined);
  assert.equal(screen.action('Search transactions').props.ref, search);
  screen.revealActivityActions();
  choice.focus();
  screen.action('Select transactions').props.onPress();
  screen.render();
  const exit = new Control();
  screen.action('Exit transaction selection').props.ref.current = exit;
  screen.paint();
  assert.equal(document.activeElement, exit);
  assert.equal(panel(), undefined);
  screen.action('Exit transaction selection').props.onPress();
  screen.render();
  screen.paint();
  assert.equal(document.activeElement, trigger);
  assert.equal(screen.action('Exit transaction selection'), undefined);
  assert.equal(screen.action('Search transactions').props.ref, search);
});

test('the desktop and tablet ledgers paint only loaded rows and keep virtual paging and date headers', () => {
  for (const width of [668, 1044]) {
    const screen = activityScreen({ wide: true, width: width + 100 });
    screen.page.hasNextPage = true;
    screen.page.data.pages[0].transactions = [transaction, { ...transaction, id: 'older', date: '2026-12-20' }];
    screen.render();
    screen.measure(width);
    screen.render();
    const ledger = screen.find(({ props }) => props.testID === 'transaction-ledger');
    assert.match(ledger.props.className, /\bflex-1\b/);
    assert.doesNotMatch(ledger.props.className, /bg-white|rounded-2xl|\bborder\b/);
    const list = screen.list().props;
    const [first, last] = list.sections;
    assert.equal(list.stickySectionHeadersEnabled, true);
    assert.equal(list.style.flex, 1);
    assert.equal(list.renderSectionHeader({ section: first }).props.className.includes('rounded-t-2xl'), width < 820);
    assert.doesNotMatch(list.renderItem({ item: first.data[0], section: first }).props.className, /rounded-b-2xl/);
    assert.match(list.renderItem({ item: last.data[0], section: last }).props.className, /bg-white.*rounded-b-2xl/);
    assert.ok([...elements(list.ListFooterComponent)].find(({ props }) => props.accessibilityLabel === 'Load more transactions'));
    list.onEndReached();
    assert.deepEqual(screen.reads, ['next page']);
  }
});

test('compact Activity reserves space for the measured date and first result as the viewport changes', () => {
  for (const platform of ['web', 'ios', 'android']) {
    const screen = activityScreen({ platform, wide: false, width: 320, fontScale: 2, effects: true });
    screen.render();
    screen.measure(320, 260);
    screen.render();
    const list = screen.list().props;
    const section = list.sections[0];
    const date = list.renderSectionHeader({ section });
    const row = list.renderItem({ section, item: section.data[0], index: 0 });
    date.props.onLayout({ nativeEvent: { layout: { height: 75 } } });
    row.props.onLayout({ nativeEvent: { layout: { height: 113 } } });
    screen.render();
    const controls = () => screen.find(({ props }) => props.testID === 'activity-controls').props;
    assert.equal(controls().style.maxHeight, 72);
    assert.equal(screen.list().props.stickySectionHeadersEnabled, true);

    const find = (id) => screen.find(({ props }) => props.testID === id).props;
    const scrolls = [];
    controls().ref.current = { scrollTo: (options) => scrolls.push(options) };
    find('transaction-refinements').onLayout({ nativeEvent: { layout: { y: 110 } } });
    find('transaction-search-toolbar').onLayout({ nativeEvent: { layout: { y: 54 } } });
    find('transaction-search-field').onLayout({ nativeEvent: { layout: { y: 0, height: 64 } } });
    const search = screen.action('Search transactions').props;
    search.onFocus();
    screen.render();
    assert.deepEqual(scrolls.at(-1), { y: 156, animated: false });

    screen.measure(320, 88);
    screen.render();
    assert.equal(controls().style.maxHeight, 44);
    assert.ok(screen.action('Show results'));
    assert.equal(screen.action('Search transactions').props.ref, search.ref);
    assert.equal(screen.list().props.stickySectionHeadersEnabled, false, 'the pinned date would cover the result');
    search.onBlur();
    screen.render();
    assert.equal(Boolean(screen.action('Show results')), platform === 'web');
    screen.measure(320, 260);
    screen.render();
    assert.equal(screen.list().props.stickySectionHeadersEnabled, true, 'pin dates again after the keyboard closes');
  }

  const desktop = activityScreen({ platform: 'web', width: 1280, wide: true });
  desktop.render();
  desktop.measure(1024, 260);
  desktop.render();
  assert.equal(desktop.find(({ props }) => props.testID === 'activity-controls').props.style.maxHeight, '78%');
  assert.equal(desktop.action('Show results'), undefined);
});

test('keyboard users can leave empty search and activate Show results in a short Activity viewport', () => {
  const document = { body: {} };
  const screen = activityScreen({ width: 320, height: 340, wide: false, effects: true, document });
  screen.render();
  screen.measure(320, 126);
  screen.render();

  const search = screen.action('Search transactions').props;
  search.onFocus();
  screen.render();
  assert.ok(screen.action('Show results'));
  search.onBlur();
  screen.render();
  assert.equal(search.value, '');

  const action = screen.action('Show results');
  const button = action.type(action.props);
  assert.equal(button.props.accessibilityRole, 'button');
  assert.equal(button.props.disabled, false);
  assert.notEqual(button.props.tabIndex, -1);

  const ledger = screen.find(({ props }) => props.testID === 'transaction-ledger').props;
  const results = { focus() { document.activeElement = this; } };
  ledger.ref.current = results;
  assert.equal(ledger.tabIndex, -1);
  assert.equal(ledger.role, 'region');
  document.activeElement = button;
  // React Native Web delivers keyboard activation through Pressable.onPress.
  button.props.onPress({ currentTarget: button, nativeEvent: { key: 'Enter' } });
  screen.render();
  screen.paint();
  assert.equal(document.activeElement, results);
  assert.equal(screen.list().props.stickySectionHeadersEnabled, false);
  assert.equal(screen.action('Search transactions').props.value, '');
  assert.equal(screen.filters().search, undefined);
});

test('mobile web lays out Activity above the panned keyboard and restores its height after dismissal', () => {
  const screen = activityScreen({ platform: 'web', width: 390, height: 844, wide: false, effects: true });
  screen.render();
  const find = (id) => screen.find(({ props }) => props.testID === id).props;
  let workspaceTop = 130;
  find('activity-workspace').ref.current = { getBoundingClientRect: () => ({ top: workspaceTop }) };
  screen.measure(390, 742);
  screen.render();
  assert.equal(find('activity-workspace').style, undefined);
  assert.equal(find('activity-controls').style.maxHeight, 742 * 0.78);

  screen.setWebViewport({ top: 80, width: 390, height: 300 });
  screen.render();
  screen.render();
  assert.equal(find('activity-workspace').style.maxHeight, 250);
  assert.equal(find('activity-controls').style.maxHeight, 138);

  workspaceTop = 0;
  screen.setWebViewport({ top: 140, width: 390, height: 126 });
  screen.render();
  screen.render();
  assert.equal(find('activity-workspace').style.maxHeight, 266);
  assert.equal(find('activity-controls').style.maxHeight, 186);

  const panelTop = 260;
  const scrolls = [];
  find('activity-controls').ref.current = { scrollTo: (position) => scrolls.push(position) };
  screen.action('Search transactions').props.onFocus();
  function revealFilterPanel() {
    screen.action('Transaction filters').props.onPress();
    screen.render();
    const showResults = screen.action('Show results');
    const filterPanel = screen.find(({ type, props }) => type === 'ScrollView' && props.children?.[0] === showResults);
    filterPanel.props.onLayout({ nativeEvent: { layout: { y: panelTop } } });
    return panelTop - scrolls.at(-1).y;
  }
  assert.equal(revealFilterPanel(), 140, 'align the panel to the visible edge when vertical space is limited');
  screen.action('Transaction filters').props.onPress();
  screen.render();

  screen.setWebViewport({ top: 140, width: 390, height: 190 });
  screen.render();
  screen.render();
  const revealedTop = revealFilterPanel();
  const visibleBottom = find('activity-controls').style.maxHeight;
  assert.ok(revealedTop >= 140);
  assert.ok(revealedTop + 9 + 44 <= visibleBottom, 'leave room for panel padding and the full Show results button');

  screen.setWebViewport({ top: 0, width: 390, height: 844 });
  screen.render();
  assert.equal(find('activity-workspace').style, undefined);
  assert.equal(find('activity-controls').style.maxHeight, 742 * 0.78);
});

test('phone Activity can commit search and reveal results without clearing filters or selection', () => {
  for (const platform of ['web', 'ios', 'android']) {
    const screen = activityScreen({ platform, width: 320, wide: false, effects: true, keyboardVisible: true });
    screen.page.data.pages[0].transactions = [{ ...transaction, is_hidden: false, account_id: accountId, needs_review: true }];
    screen.render();
    screen.measure(320, 126);
    screen.render();
    const search = screen.action('Search transactions').props;
    let blurs = 0;
    search.ref.current = { blur: () => { blurs++; } };
    search.onFocus();
    search.onChangeText('coffee');
    screen.setWebViewport({ top: 0, width: 320, height: 126 });
    screen.render();
    screen.render();
    screen.action('Search transactions').props.onSubmitEditing({ nativeEvent: { text: 'coffee' } });
    assert.equal(blurs, 1, platform);
    screen.render();
    assert.equal(screen.action('Search transactions').props.value, 'coffee');

    screen.action('Needs review').props.onPress();
    screen.render();
    screen.revealActivityActions();
    screen.action('Select transactions').props.onPress();
    screen.render();
    assert.ok(screen.action('Exit transaction selection'));
    const key = screen.list().key;
    const list = screen.list().props;
    const section = list.sections[0];
    const dateHeading = [...elements(list.renderSectionHeader({ section }))].find(({ props }) => props['aria-level'] === 2);
    const resultControl = {};
    if (platform !== 'web') dateHeading.props.ref(resultControl);
    const firstItem = { section, item: section.data[0], index: 0 };
    list.renderItem(firstItem).props.children.props.onToggleSelect();
    screen.render();
    const filters = screen.action('Transaction filters');
    filters.props.onPress();
    screen.render();
    const ledger = screen.find(({ props }) => props.testID === 'transaction-ledger');
    let webFocus = 0;
    ledger.props.ref.current = { focus: () => { webFocus++; } };
    screen.action('Show results').props.onPress();
    screen.render();
    screen.paint();
    assert.equal(blurs, 2, platform);
    if (platform === 'web') assert.equal(webFocus, 1);
    else assert.deepEqual(screen.nativeFocus.at(-1), { control: resultControl, event: 'focus' });
    assert.equal(screen.action('Transaction filters').props['aria-expanded'], false);
    assert.equal(screen.action('Needs review').props.accessibilityState.selected, true);
    assert.ok(screen.action('Exit transaction selection'));
    assert.equal(screen.action('Search transactions').props.value, 'coffee');
    assert.equal(screen.list().key, key);
    assert.equal(screen.list().props.renderItem(firstItem).props.children.props.selected, true);
  }
});

test('native Activity waits for the submitted results heading and focuses an empty result', () => {
  const screen = activityScreen({ platform: 'ios', width: 320, wide: false, effects: true });
  screen.page.data.pages[0].transactions = [{ ...transaction, is_hidden: false, account_id: accountId }];
  screen.render();
  screen.measure(320, 126);
  const savedSearches = screen.find(({ type }) => type === 'ActivitySavedSearches').props;
  savedSearches.onOpen({ id: 'saved', revision: day, name: 'Coffee' }, { ...savedSearches.draft, query: 'coffee' });
  screen.render();
  assert.equal(screen.filters().savedActivitySearch.id, 'saved');
  const previousList = screen.list().props;
  const oldSection = [...elements(previousList.renderSectionHeader({ section: previousList.sections[0] }))]
    .find(({ props }) => props['aria-level'] === 2);
  oldSection.props.ref({});
  const search = screen.action('Search transactions').props;
  search.onFocus();
  search.onChangeText('missing merchant');
  screen.render();
  screen.action('Show results').props.onPress();
  oldSection.props.ref(null);
  Object.assign(screen.page, { data: undefined, isPending: true, isFetching: true });
  screen.render();
  assert.equal(screen.filters().search, 'missing merchant');
  assert.equal(screen.filters().savedActivitySearch, undefined);
  screen.paint();
  assert.deepEqual(screen.nativeFocus, []);

  Object.assign(screen.page, { data: { pages: [{ transactions: [], merchants: [], tagIdsByTransaction: {} }] },
    isPending: false, isFetching: false });
  screen.render();
  screen.paint();
  assert.deepEqual(screen.nativeFocus, []);

  const resultHeading = [...elements(screen.list().props.ListEmptyComponent)]
    .find(({ props }) => props.children === 'No matching transactions');
  const resultControl = {};
  resultHeading.props.ref(resultControl);
  screen.render();
  screen.paint();
  screen.render();
  screen.paint();
  assert.deepEqual(screen.nativeFocus, [{ control: resultControl, event: 'focus' }]);
});

test('native Activity cancels pending results focus when the scope or filters change', () => {
  for (const change of ['scope', 'filter']) {
    const screen = activityScreen({ platform: 'ios', width: 320, wide: false, effects: true });
    screen.render();
    screen.measure(320, 126);
    screen.render();
    if (change === 'filter') {
      screen.action('Transaction filters').props.onPress();
      screen.render();
      screen.action('Attributed to me').props.onPress();
      screen.render();
      assert.equal(screen.filters().familyMemberId, 'reader');
    }
    screen.action('Search transactions').props.onChangeText('coffee');
    screen.render();
    screen.action('Show results').props.onPress();
    Object.assign(screen.page, { data: undefined, isPending: true, isFetching: true });
    screen.render();

    const replacement = change === 'scope' ? 'Needs review' : 'Remove attribution filter: Attributed to me';
    screen.action(replacement).props.onPress();
    screen.render();
    assert.deepEqual(screen.filters(), {
      includeRowReferences: true,
      search: 'coffee',
      ...(change === 'scope' ? { needsReview: true } : {}),
    });

    Object.assign(screen.page, { data: { pages: [{ transactions: [], merchants: [], tagIdsByTransaction: {} }] },
      isPending: false, isFetching: false });
    screen.render();
    const resultHeading = [...elements(screen.list().props.ListEmptyComponent)]
      .find(({ props }) => props.children === 'No matching transactions');
    resultHeading.props.ref({});
    screen.render();
    screen.paint();
    assert.deepEqual(screen.nativeFocus, [], change);
  }
});

test('native Activity cancels scheduled results focus when the session is revoked before paint', () => {
  const screen = activityScreen({ platform: 'ios', width: 320, wide: false, effects: true });
  screen.page.data.pages[0].transactions = [];
  screen.render();
  screen.measure(320, 126);
  screen.render();
  screen.action('Search transactions').props.onSubmitEditing({ nativeEvent: { text: 'coffee' } });
  screen.render();
  const resultHeading = [...elements(screen.list().props.ListEmptyComponent)]
    .find(({ props }) => props.children === 'No matching transactions');
  resultHeading.props.ref({});
  screen.render();
  screen.action('Show results').props.onPress();
  screen.render();

  screen.revokeSession();
  screen.paint();
  assert.deepEqual(screen.nativeFocus, []);
});

test('short landscape keeps the Activity search and scopes on a second row with room to reflow', () => {
  for (const platform of ['web', 'ios', 'android']) {
    const screen = activityScreen({ platform, width: 660, height: 340, wide: false });
    screen.page.data.pages[0].transactions = [{ ...transaction, is_hidden: false, account_id: accountId }];
    screen.render();
    const find = (id) => screen.find(({ props }) => props.testID === id);
    const entryActions = find('transaction-entry-actions');
    assert.ok(!entryActions.props.className.split(' ').includes('w-full'));
    assert.deepEqual(entryActions.props.children.filter(Boolean).map(({ props }) => props.accessibilityLabel),
      ['Add transaction', 'Refresh transactions', 'Import transactions']);
    assert.ok(screen.find(({ type }) => type === 'ProfileShortcut'));
    assert.equal(screen.action('Search transactions').props.placeholder, 'Search');
    const refinements = find('transaction-refinements');
    assert.match(refinements.props.className, /flex-row flex-wrap/);
    assert.ok([...elements(refinements)].includes(screen.action('Needs review')));
    assert.match(find('transaction-search-toolbar').props.className, /\bmax-w-full basis-\[260px\]/);
    for (const label of ['Add transaction', 'Refresh transactions', 'Import transactions', 'Transaction filters', 'Saved searches', 'Select transactions']) {
      assert.match(screen.action(label).props.className, /min-h-11 min-w-11/);
    }
    const search = screen.action('Search transactions');
    assert.equal(search.props.role, 'searchbox');
    assert.match(search.props.className, /bg-white .*dark:bg-ink-900/);
    search.props.onSubmitEditing({ nativeEvent: { text: 'Willow ceramics' } });
    screen.resizeHeight(190);
    screen.render();
    assert.equal(screen.action('Search transactions').props.value, 'Willow ceramics');
    assert.equal(screen.action('Search transactions').props.ref, search.props.ref);
    assert.match(find('transaction-refinements').props.className, /flex-row flex-wrap/);

    screen.action('Needs review').props.onPress();
    screen.render();
    assert.equal(screen.action('Needs review').props.accessibilityState.selected, true);
    screen.action('Transaction filters').props.onPress();
    screen.render();
    assert.equal(screen.action('Transaction filters').props.accessibilityState.expanded, true);
    screen.action('Import transactions').props.onPress({ currentTarget: {} });
    assert.equal(screen.opened.at(-1), '/import');
    const panel = find('activity-controls');
    assert.equal(panel.props.keyboardShouldPersistTaps, 'handled');
    assert.equal(panel.props.nestedScrollEnabled, true);
    assert.equal(screen.list().props.stickySectionHeadersEnabled, true);
  }

  const largeText = activityScreen({ width: 660, height: 340, wide: false, fontScale: 2 });
  largeText.render();
  const largeTextActions = largeText.find(({ props }) => props.testID === 'transaction-entry-actions');
  assert.ok(largeTextActions.props.className.split(' ').includes('w-full'));
  assert.ok(largeText.action('Activity actions'));
  largeText.revealActivityActions();
  for (const label of ['Needs review', 'Transaction filters', 'Import transactions', 'Search transactions']) assert.ok(largeText.action(label));
});

test('the filter control stays labeled across phone, tablet and desktop layouts', () => {
  for (const { viewport, scene, wide, stacked, columns } of [
    { viewport: 320, scene: 320, wide: false, stacked: false, columns: false },
    { viewport: 390, scene: 390, wide: false, stacked: false, columns: false },
    { viewport: 480, scene: 480, wide: false, stacked: false, columns: false },
    { viewport: 768, scene: 668, wide: true, stacked: false, columns: false },
    { viewport: 1280, scene: 1044, wide: true, stacked: false, columns: true },
  ]) {
    const screen = activityScreen({ wide, width: viewport });
    const stackedToolbar = () => !/\bflex-row\b/.test(
      screen.find(({ props }) => props.testID === 'transaction-search-toolbar').props.className);
    screen.render();
    if (!wide) assert.equal(stackedToolbar(), stacked);
    screen.measure(scene);
    screen.render();
    assert.equal(stackedToolbar(), stacked);
    assert.equal(renderedText(screen.action('Transaction filters')), 'Filters');
    assert.equal(screen.list().props.renderItem({ item: transaction }).props.children.props.ledgerColumns, columns);
  }
});

test('an applied filter can be edited or removed directly without clearing the search', () => {
  for (const wide of [false, true]) {
    const screen = activityScreen({ params: { accountId }, wide });
    screen.render();
    screen.action('Search transactions').props.onSubmitEditing({ nativeEvent: { text: 'coffee' } });
    screen.render();

    const chip = screen.action('Edit accounts filter: Checking').props;
    const anchor = { x: 16, y: 140, width: 84, height: 44 };
    chip.ref({ measureInWindow: (measure) => measure(anchor.x, anchor.y, anchor.width, anchor.height) });
    chip.onPress();
    screen.render();
    const picker = screen.find(({ type }) => type === (wide ? 'DesktopMultiSelectDropdown' : 'MultiSelectSheet'));
    assert.ok(picker);
    assert.deepEqual(picker.props.selected, [accountId]);
    if (wide) assert.deepEqual(picker.props.anchor, anchor);
    picker.props.onClose();
    screen.render();

    let filtersFocused = false;
    screen.action('Transaction filters, 1 active').props.ref.current = { focus() { filtersFocused = true; } };
    screen.action('Remove accounts filter: Checking').props.onPress();
    screen.render();
    assert.equal(filtersFocused, true);
    assert.deepEqual(screen.filters(), { includeRowReferences: true, search: 'coffee' });
    assert.equal(screen.action('Edit accounts filter: Checking'), undefined);
  }
});

test('editing a search keeps the ledger frame and withholds the previous total while the next result loads', () => {
  const screen = activityScreen({ params: { accountId }, effects: true });
  screen.page.hasNextPage = true;
  screen.render();
  const previousList = screen.list().props;
  screen.summary().props.onLayout({ nativeEvent: { layout: { height: 58 } } });
  screen.action('Search transactions').props.onChangeText('coffee');
  previousList.onEndReached();
  assert.deepEqual(screen.reads, []);
  screen.render();

  const pending = () => screen.find(({ props }) => props.testID === 'transaction-summary-pending');
  const ledger = () => screen.find(({ props }) => props.testID === 'transaction-ledger');
  assert.equal(screen.summary(), undefined);
  assert.equal(pending().props.style.minHeight, 58);
  assert.equal(renderedText(pending()), 'Searching transactions…');
  assert.equal(ledger().props['aria-busy'], true);
  assert.deepEqual(screen.list().props.sections, []);
  assert.equal(screen.list().props.ListEmptyComponent, null);
  assert.equal(screen.list().props.ListFooterComponent, null);
  screen.list().props.onEndReached();
  assert.deepEqual(screen.reads, []);

  screen.flushTimers();
  Object.assign(screen.page, { isPending: true, isFetching: true, isSuccess: false, data: undefined });
  screen.render();
  assert.equal(screen.filters().search, 'coffee');
  assert.equal(pending().props.style.minHeight, 58);
  assert.ok(screen.action('Loading transactions'));

  Object.assign(screen.page, { isPending: false, isFetching: false, isSuccess: true, hasNextPage: false,
    data: { pages: [{ transactions: [transaction], merchants: [], tagIdsByTransaction: {} }] } });
  screen.render();
  assert.equal(pending(), undefined);
  assert.equal(ledger().props['aria-busy'], false);
  assert.match(renderedText(screen.summary()), /^1 matchPosted net · USD -\$1\.23$/);

  screen.action('Search transactions').props.onKeyUp({ key: 'Escape' });
  screen.render();
  assert.deepEqual(screen.filters(), { includeRowReferences: true, accountIds: [accountId] });
});

test('partial Activity results label loaded matches and offer paging and retry through the ledger query', () => {
  const screen = activityScreen({ params: { categoryId: accountId, review: '1' } });
  const [first] = screen.page.data.pages;
  const allocation = { ...transaction, id: 'allocation', parent_id: 'original', amount_cents: -906, is_hidden: false };
  const pending = { ...transaction, id: 'pending', amount_cents: -305, is_pending: true, is_hidden: false };
  const credit = { ...transaction, id: 'credit', currency: 'CAD', amount_cents: 450, is_hidden: false };
  first.transactions = [allocation, pending];
  screen.page.data.pages.push({ ...first, transactions: [allocation, credit] });
  screen.page.hasNextPage = true;
  screen.render();
  const summary = renderedText(screen.summary());
  assert.match(summary, /^3 matches loaded/);
  assert.match(summary, /Posted net · CAD \+CA\$4\.50/);
  assert.match(summary, /Posted net · USD -\$9\.06/);
  assert.match(summary, /Pending net · USD -\$3\.05/);
  assert.equal(screen.filters().needsReview, true);
  screen.action('Load more matching transactions').props.onPress();
  assert.deepEqual(screen.reads, ['next page']);

  screen.page.isFetching = true;
  screen.page.isFetchingNextPage = true;
  screen.render();
  assert.match(renderedText(screen.summary()), /^3 matches loaded.*Loading more…$/);
  const loadingControl = screen.action('Load more matching transactions').props;
  assert.equal(loadingControl['aria-busy'], true);
  assert.equal(loadingControl.disabled, undefined);
  loadingControl.onPress();
  assert.deepEqual(screen.reads, ['next page']);

  Object.assign(screen.page, { isFetching: false, isFetchingNextPage: false, isSuccess: false, isError: true, isFetchNextPageError: true });
  screen.render();
  assert.match(renderedText(screen.summary()), /^3 matches loaded.*Retry load$/);
  screen.action('Retry loading more transactions').props.onPress();
  assert.deepEqual(screen.reads, ['next page', 'next page']);

  Object.assign(screen.page, { isSuccess: true, isError: false, isFetchNextPageError: false, hasNextPage: false });
  screen.page.data.pages.push({ ...first, transactions: [] });
  screen.render();
  assert.match(renderedText(screen.summary()), /^3 matchesPosted net/);
  assert.equal(screen.action('Load more matching transactions'), undefined);
  assert.equal(screen.action('All transactions loaded').props.accessibilityRole, 'text');
});

test('manual Activity paging keeps its control through a retry and focuses the new rows or final status', () => {
  for (const control of ['summary', 'footer']) {
    const { screen, document, Control, locate, append } = pagingFocusScreen(control);
    const initial = locate('Load more');
    const opener = new Control();
    initial.ref.current = opener;
    opener.focus();
    initial.onPress();

    Object.assign(screen.page, { isFetching: true, isFetchingNextPage: true });
    screen.render();
    assert.equal(locate('Load more').ref, initial.ref);
    assert.equal(document.activeElement, opener);
    Object.assign(screen.page, {
      isFetching: false, isFetchingNextPage: false, isSuccess: false, isError: true, isFetchNextPageError: true,
    });
    screen.render();
    const retry = locate('Retry');
    assert.equal(retry.ref.current, opener);
    assert.equal(document.activeElement, opener);
    retry.onPress();

    append(control === 'summary' ? [{ ...transaction, id: 'older', date: '2026-12-20' }] : []);
    const end = new Control();
    locate('All transactions loaded').ref.current = end;
    const row = new Control();
    if (control === 'summary') {
      const list = screen.list().props;
      const section = list.sections.at(-1);
      list.renderItem({ item: section.data[0], index: 0, section }).props.ref.current = { querySelector: () => row };
    }
    screen.flushEffects();
    assert.equal(document.activeElement, control === 'summary' ? row : end);
    assert.deepEqual(screen.reads, ['next page', 'next page']);
  }
});

test('Activity paging leaves a newer focus, filter, session or automatic request alone', () => {
  const changes = [
    ['moved focus', (_screen, _document, node) => node.focus(), true],
    ['changed filters', (screen) => screen.action('Needs review').props.onPress(), false],
    ['left the tab', (screen) => screen.setFocused(false), false],
    ['suspended the scene', (screen) => screen.suspend(), false],
    ['changed session', (screen) => screen.changeSession(), false],
    ['revoked access', (screen) => screen.revokeSession(), false],
    ['automatic request', null, false],
  ];
  for (const [label, change, showEnd] of changes) {
    const { screen, document, Control, locate, append } = pagingFocusScreen('footer');
    const opener = new Control();
    const other = new Control();
    const ledger = new Control();
    screen.find(({ props }) => props.testID === 'transaction-ledger').props.ref.current = ledger;
    locate('Load more').ref.current = opener;
    opener.focus();
    if (change) {
      locate('Load more').onPress();
      change(screen, document, other);
      screen.render();
    } else screen.list().props.onEndReached();
    append([]);
    const end = locate('All transactions loaded');
    if (end) end.ref.current = new Control();
    screen.flushEffects();
    assert.equal(Boolean(end), showEnd, label);
    assert.equal(document.activeElement, label === 'moved focus' ? other : opener, label);
    assert.deepEqual(screen.reads, ['next page']);
  }
});

test('Activity does not reclaim paging focus after the reader moves to a control that later disappears', () => {
  const { screen, document, Control, locate, append } = pagingFocusScreen('footer');
  const opener = new Control();
  const other = new Control();
  locate('Load more').ref.current = opener;
  opener.focus();
  locate('Load more').onPress();
  locate('Load more').onBlur({ relatedTarget: other });
  document.activeElement = document.body;
  append([]);
  locate('All transactions loaded').ref.current = new Control();
  screen.flushEffects();
  assert.equal(document.activeElement, document.body);
});

test('the summary jumps to the first newly loaded virtualized row on successive pages', () => {
  const entries = Array.from({ length: 125 }, (_, index) => ({
    ...transaction, id: `cedar-${index + 1}`,
    date: new Date(Date.UTC(2026, 11, 21 - index)).toISOString().slice(0, 10),
  }));
  const { screen, document, Control, locate, append } = pagingFocusScreen('summary', { transactions: entries.slice(0, 50) });
  const jumps = [];
  const offsets = [];
  screen.list().props.ref({
    scrollToLocation(location) {
      jumps.push(location);
      // A one-row section occupies a header, a row and a footer in the virtual list.
      screen.list().props.onScrollToIndexFailed({ index: location.sectionIndex * 3, averageItemLength: 34 });
    },
    getScrollResponder: () => ({ scrollTo: (offset) => offsets.push(offset) }),
  });
  const opener = new Control();
  locate('Load more').ref.current = opener;
  for (const end of [100, 125]) {
    const first = end === 100 ? 50 : 100;
    opener.focus();
    locate('Load more').onPress();
    append(entries.slice(first, end), end < 125);
    screen.flushEffects();
    assert.equal(document.activeElement, opener);
    assert.deepEqual(jumps.at(-1), { sectionIndex: first, itemIndex: 0, viewPosition: 0.35, animated: false });
    assert.deepEqual(offsets.at(-1), { y: first * 3 * 34, animated: false });
    screen.flushTimers();
    assert.equal(document.activeElement, opener);

    if (end < 125) {
      Object.assign(screen.page, { isFetching: true, isFetchingNextPage: true });
      screen.render();
    }
    const section = screen.list().props.sections[first];
    const item = section.data[0];
    assert.equal(item.id, `cedar-${first + 1}`);
    const row = new Control();
    const target = screen.list().props.renderItem({ item, index: 0, section }).props.ref;
    target.current = { querySelector: () => row };
    screen.flushTimers();
    assert.equal(document.activeElement, row);
    target.current = null;
    if (end < 125) {
      Object.assign(screen.page, { isFetching: false, isFetchingNextPage: false });
      screen.render();
    }
  }
  assert.equal(jumps.length, 4);
  assert.deepEqual(screen.reads, ['next page', 'next page']);
});

test('a virtualized paging jump is cancelled when focus, access or the loaded prefix changes', () => {
  const changes = [
    (screen, document, other, locate) => {
      locate('All transactions loaded').onBlur({ relatedTarget: other });
      document.activeElement = document.body;
    },
    (_screen, document) => { document.dispatchEvent(new Event('wheel')); },
    ...['PageDown', 'ArrowDown'].map((key) => (_screen, document) => {
      document.activeElement = document.body;
      document.dispatchEvent(Object.assign(new Event('keydown'), { key }));
    }),
    (_screen, document) => { document.dispatchEvent(new Event('visibilitychange')); },
    (screen) => { screen.revokeSession(); },
    (screen) => { screen.page.data = { pages: [{ ...screen.page.data.pages[0] }, screen.page.data.pages[1]] }; screen.render(); },
  ];
  for (const change of changes) {
    const { screen, document, Control, locate, append } = pagingFocusScreen('summary');
    const opener = new Control();
    const other = new Control();
    locate('Load more').ref.current = opener;
    opener.focus();
    locate('Load more').onPress();
    append([{ ...transaction, id: 'older', date: '2026-12-20' }]);
    let jumps = 0;
    screen.list().props.ref({ scrollToLocation() { jumps++; } });
    screen.flushEffects();
    assert.equal(jumps, 1);
    change(screen, document, other, locate);
    const focusAfterChange = document.activeElement;
    screen.flushTimers();
    assert.equal(jumps, 1);
    assert.equal(document.activeElement, focusAfterChange);
  }
});

test('a paging jump stops after bounded retries and falls back to the final status', () => {
  const { screen, document, Control, locate, append } = pagingFocusScreen('summary');
  const opener = new Control();
  locate('Load more').ref.current = opener;
  opener.focus();
  locate('Load more').onPress();
  append([{ ...transaction, id: 'older', date: '2026-12-20' }]);
  const end = new Control();
  locate('All transactions loaded').ref.current = end;
  let jumps = 0;
  screen.list().props.ref({ scrollToLocation() { jumps++; } });
  screen.flushEffects();
  for (let i = 0; i < 15; i++) screen.flushTimers();
  assert.equal(jumps, 10);
  assert.equal(document.activeElement, end);
});

function pagingFocusScreen(control, { transactions = [transaction] } = {}) {
  class Control {
    ownerDocument = document;
    isConnected = true;
    closest() { return null; }
    getClientRects() { return [{}]; }
    focus() { document.activeElement = this; }
    scrollIntoView() {}
  }
  const document = Object.assign(new EventTarget(), { activeElement: null, visibilityState: 'visible', body: {}, querySelectorAll: () => [],
    defaultView: { HTMLElement: Control, getComputedStyle: () => ({ visibility: 'visible' }) } });
  const screen = activityScreen({ effects: true, document, params: control === 'summary' ? { review: '1' } : {} });
  const [first] = screen.page.data.pages;
  first.transactions = transactions;
  screen.page.hasNextPage = true;
  screen.render();
  return {
    screen, document, Control,
    locate: (prefix) => (control === 'summary' ? [...elements(screen.summary())] : [...elements(screen.list()?.props.ListFooterComponent)])
      .find(({ props }) => props.accessibilityLabel?.startsWith(prefix))?.props,
    append(transactions, hasNextPage = false) {
      screen.page.data = { pages: [...screen.page.data.pages, { ...first, transactions }] };
      Object.assign(screen.page, {
        isFetching: false, isFetchingNextPage: false, isSuccess: true, isError: false, isFetchNextPageError: false, hasNextPage,
      });
      screen.render({ flushEffects: false });
    },
  };
}

test('Activity omits cached totals during verification, offline use, and a failed refresh', () => {
  const params = { visibility: 'hidden' };
  const screen = activityScreen({ params });
  screen.render();
  assert.equal(screen.filters().hiddenOnly, true);
  assert.match(renderedText(screen.summary()), /^1 matchPosted net · USD -\$1\.23$/);

  Object.assign(screen.page, { isStale: true, isFetchedAfterMount: false });
  screen.render();
  assert.ok(screen.list());
  assert.equal(screen.summary(), undefined);

  Object.assign(screen.page, { isFetchedAfterMount: true, isFetching: true });
  screen.render();
  assert.equal(screen.summary(), undefined);

  Object.assign(screen.page, { isFetching: false, isSuccess: false, isError: true });
  screen.render();
  assert.equal(screen.summary(), undefined);

  Object.assign(screen.page, { isSuccess: true, isError: false });
  screen.render();
  assert.ok(screen.summary());

  const offline = activityScreen({ params, online: false });
  offline.render();
  assert.ok(offline.list());
  assert.equal(offline.summary(), undefined);
});

test('overlapping split representations in hidden pages withhold both totals until the ledger refreshes', () => {
  const screen = activityScreen({ params: { categoryId: accountId, visibility: 'hidden' } });
  const original = { ...transaction, id: 'original', amount_cents: -1200 };
  const allocation = { ...transaction, id: 'allocation', parent_id: 'original', amount_cents: -625 };
  const credit = { ...transaction, id: 'credit', currency: 'CAD', amount_cents: 350 };
  const [firstPage] = screen.page.data.pages;
  firstPage.transactions = [original];
  screen.page.data.pages.push({ ...firstPage, transactions: [allocation, credit] });
  screen.page.hasNextPage = true;
  screen.render();

  assert.equal(screen.summary(), undefined);
  assert.deepEqual(screen.list().props.sections[0].totals, []);
  assert.equal(screen.list().props.ListFooterComponent, null);
  screen.list().props.onEndReached();
  assert.deepEqual(screen.reads, []);
  screen.find(({ props }) => props.message?.startsWith('A split changed')).props.onRetry();
  assert.deepEqual(screen.reads, ['page']);

  screen.page.data.pages = [{ ...firstPage, transactions: [allocation, credit] }];
  screen.page.hasNextPage = false;
  screen.render();
  assert.match(renderedText(screen.summary()), /^2 matchesPosted net · CAD \+CA\$3\.50Posted net · USD -\$6\.25$/);
  assert.equal(screen.find(({ props }) => props.message?.startsWith('A split changed')), undefined);
});

test('Activity keeps Undo when switching to a reviewed saved search and retries it after an unconfirmed response', async () => {
  const screen = activityScreen({ params: { visibility: 'hidden' } });
  screen.render();
  screen.list().props.renderItem({ item: transaction }).props.children.props.onRestore();
  const { variables, callbacks } = screen.request;
  assert.equal(variables.operation.action, 'restore');
  assert.deepEqual(variables.operation.rows, [{ id: 'row', updated_at: day }]);
  await callbacks.onSuccess({ changed: [{ id: 'row' }], undo_id: 'receipt' }, variables);
  callbacks.onSettled();
  screen.render();
  screen.list().props.renderItem({ item: transaction }).props.children.props.onRestore();
  callbacks.onError(new Error('Later update failed'), screen.request.variables);
  callbacks.onSettled();
  screen.render();
  assert.ok(screen.action('Undo'));

  const saved = screen.find(({ type }) => type === 'ActivitySavedSearches');
  saved.props.onOpen({ id: 'saved', revision: day, name: 'Review coffee' }, {
    ...core.readActivitySearchSettings({ ...saved.props.draft, scope: 'review', query: 'coffee', currency: 'CAD' }),
  });
  screen.render();
  assert.deepEqual(screen.filters().savedActivitySearch, { id: 'saved', revision: day, householdId: 'household' });
  assert.equal(screen.filters().search, 'coffee');
  assert.equal(screen.filters().currency, 'CAD');
  screen.page.isError = true;
  screen.render();
  assert.equal(screen.list(), undefined);
  assert.ok(screen.action('Undo'));

  screen.action('Undo').props.onPress();
  assert.equal(screen.request.variables.undoId, 'receipt');
  screen.request.callbacks.onError(new Error('Request timed out'), screen.request.variables);
  screen.request.callbacks.onSettled();
  screen.render();
  assert.ok(screen.action('Undo'));
  assert.equal(screen.filters().currency, 'CAD');
  screen.action('Undo').props.onPress();
  screen.setViewer('other-reader', 'other-household');
  screen.render();
  assert.equal(screen.action('Undo'), undefined);
  await screen.request.callbacks.onSuccess({ changed: [{ id: 'row' }] }, screen.request.variables);
  screen.request.callbacks.onSettled();
  screen.render();
  assert.equal(screen.action('Dismiss transaction update'), undefined);
});

test('Hidden opens the original for a split allocation that inherits its visibility', () => {
  const screen = activityScreen({ params: { visibility: 'hidden' } });
  screen.render();
  const independentlyHidden = { ...transaction, id: 'direct-child', parent_id: 'visible-root' };
  const inherited = { ...transaction, id: 'inherited-child', parent_id: 'hidden-root', is_hidden: false };
  for (const item of [inherited, independentlyHidden, transaction]) {
    screen.list().props.renderItem({ item }).props.children.props.onPress({ currentTarget: {} });
  }
  assert.deepEqual(screen.opened, ['hidden-root', 'direct-child', 'row']
    .map((id) => ({ pathname: '/transaction/[id]', params: { id } })));
});

test('a split original cannot queue a reviewer reassignment after going offline', async () => {
  const source = readFileSync(new URL('../apps/mintea/components/family/FamilyReviewAssignment.tsx', import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    fileName: 'FamilyReviewAssignment.tsx', compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  const reviewed = {
    transaction_id: 'split-original', can_edit: true, reviewer_user_id: 'reader', roster: 'roster', revision: 'selected',
    transaction_updated_at: day, account_updated_at: day,
    members: [{ user_id: 'reader', label: 'Reader' }, { user_id: 'partner', label: 'Partner' }],
  };
  const observed = { online: true, mutations: [], reads: 0, mutationMode: undefined };
  const slots = [];
  let index = 0;
  function useState(initial) {
    const slot = index++;
    if (!(slot in slots)) slots[slot] = initial;
    return [slots[slot], (value) => { slots[slot] = value; }];
  }
  const context = { isSuccess: true, data: reviewed };
  const modules = {
    react: { useState, useRef: (value) => useState({ current: value })[0] },
    'react-native': { Text: 'Text', View: 'View' },
    '@expo/vector-icons/Ionicons': { __esModule: true, default: 'Ionicons' },
    '@tanstack/react-query': {
      onlineManager: { isOnline: () => observed.online },
      useQuery: () => ({ ...context, async refetch() { observed.reads += 1; return context; } }),
      useQueryClient: () => ({ invalidateQueries: async () => {} }),
      useMutation: ({ networkMode }) => {
        observed.mutationMode = networkMode;
        return { mutate: (input) => { observed.mutations.push(input); } };
      },
    },
    '@mintea/core': {},
    '../../lib/useInlineFocus': { inlineEscape: (close) => ({ onKeyUp: ({ key }) => { if (key === 'Escape') close(); } }) },
    '../../lib/modalRouteFocus': modalRouteFocus,
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../LedgerActionDialog': { LedgerActionDialog: 'LedgerActionDialog', LedgerActionChoice: 'LedgerActionChoice' },
    '../ui': { Button: 'Button', Card: 'Card', ErrorNotice: 'ErrorNotice' },
  };
  const exports = {};
  new Function('require', 'exports', outputText)((path) => modules[path] ?? require(path), exports);
  function view() {
    index = 0;
    const tree = exports.FamilyReviewAssignment({ transactionId: reviewed.transaction_id, readerId: 'reader' });
    return (label) => [...elements(tree)].find(({ props }) => props.label === label)?.props;
  }

  await view()('Change reviewer').onPress();
  assert.equal(observed.reads, 1);
  observed.online = false;
  view()('Partner').onPress();
  assert.deepEqual(observed.mutations, []);
  assert.equal(view()('Partner'), undefined);
  observed.online = true;
  await view()('Change reviewer').onPress();
  view()('Partner').onPress();
  assert.equal(observed.reads, 2);
  assert.deepEqual(observed.mutations, [{ reviewed, reviewerId: 'partner' }]);
  assert.equal(observed.mutationMode, 'always');
});

test('Find a transaction resets retained filters and focuses its field only on the active screen', () => {
  for (const platform of ['web', 'android', 'ios']) {
    const params = {};
    const screen = activityScreen({ params, effects: true, wide: false, platform });
    screen.render();
    let focuses = 0;
    screen.action('Search transactions').props.ref.current = { focus() { focuses++; } };
    screen.action('Search transactions').props.onSubmitEditing({ nativeEvent: { text: 'old query' } });
    screen.render();
    assert.equal(screen.filters().search, 'old query');
    screen.setFocused(false);
    Object.assign(params, { resetFilters: '1', focusSearch: '1' });
    screen.render();
    screen.render();
    assert.equal(focuses, 0);
    screen.setFocused(true);
    screen.render();
    assert.deepEqual(screen.filters(), { includeRowReferences: true });
    assert.equal(screen.action('Search transactions').props.value, '');
    assert.equal(focuses, 1);
    assert.equal(params.focusSearch, undefined);
    screen.setFocused(false);
    screen.render();
    screen.setFocused(true);
    screen.render();
    assert.equal(focuses, 1);
  }
});

test('a workspace query fills a fresh search and asks before replacing existing filters or a draft', () => {
  for (const decision of ['fresh', 'keep', 'replace', 'access changed']) {
    const params = decision === 'fresh' ? {} : { accountId };
    const consumed = [];
    const text = '-$12.34';
    const screen = activityScreen({ params, effects: true, consumeActivitySearch: (id) => { consumed.push(id); return text; } });
    screen.render();
    if (decision !== 'fresh') {
      screen.action('Search transactions').props.onChangeText('Existing draft');
      screen.render();
      delete params.accountId;
    }
    params.focusSearch = 'workspace-1';
    screen.render();
    screen.render();
    screen.render();
    assert.deepEqual(consumed, ['workspace-1']);
    assert.equal(params.focusSearch, undefined);
    if (decision === 'fresh') {
      assert.equal(screen.action('Search transactions').props.value, text);
      assert.ok(screen.action('Find exact amount · Across currencies · Money out'));
      assert.equal(screen.action('Start new search'), undefined);
      continue;
    }
    assert.equal(screen.action('Search transactions').props.value, 'Existing draft');
    assert.deepEqual(screen.filters().accountIds, [accountId]);
    if (decision === 'access changed') {
      const accept = screen.action('Start new search');
      screen.setAccess({ revision: 1 });
      screen.render();
      assert.equal(screen.action('Start new search'), undefined);
      accept.props.onPress();
      screen.render();
      assert.equal(screen.action('Search transactions').props.value, 'Existing draft');
      continue;
    }
    screen.action(decision === 'keep' ? 'Keep current search' : 'Start new search').props.onPress();
    screen.render();
    assert.equal(screen.action('Start new search'), undefined);
    assert.equal(screen.action('Search transactions').props.value, decision === 'keep' ? 'Existing draft' : text);
    assert.deepEqual(screen.filters().accountIds, decision === 'keep' ? [accountId] : undefined);
  }
});
