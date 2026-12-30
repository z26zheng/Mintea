import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import * as nativeTabIntent from '../apps/mintea/lib/nativeTabIntent.ts';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createClient } from '@supabase/supabase-js';
import * as React from 'react';
import ts from 'typescript';

import * as csv from '../packages/core/src/domain/csvImport.ts';
import { ImportConnectionError, prepareCsvImport } from '../packages/core/src/db/import.ts';
import { parseAppleCardStatement } from '../packages/core/src/domain/appleCardStatement.ts';
import { parseOfxStatement } from '../packages/core/src/domain/ofxStatement.ts';
import { hasPaymentCardNumber, statementRowHasPaymentCardNumber } from '../packages/core/src/domain/paymentCardText.ts';
import { centsToCsvAmount } from '../packages/core/src/domain/csv.ts';
import { isValidIsoDate } from '../packages/core/src/domain/dates.ts';
import * as manualAccounts from '../packages/core/src/domain/manualAccounts.ts';
import { reportCurrencyCode, validateReportDateSelection } from '../packages/core/src/domain/reports.ts';
import * as checklist from '../apps/mintea/lib/csvImportChecklist.ts';
import * as categoryReview from '../apps/mintea/lib/csvCategoryReview.ts';
import { formKeyboardDismissMode } from '../apps/mintea/lib/formKeyboard.ts';
import { withQueryDeadline, withRequestDeadline } from '../apps/mintea/lib/requestDeadline.ts';
import * as exitHistory from '../apps/mintea/lib/transactionEditorExit.ts';
import { focusReturnedControl } from '../apps/mintea/lib/modalRouteFocus.ts';
import * as webRecovery from '../apps/mintea/lib/webSignInRecovery.ts';
import { movePickerRadioFocus } from '../apps/mintea/lib/choiceKeyboard.ts';
import * as accountDisambiguation from '../apps/mintea/lib/accountDisambiguation.ts';
import { accountAccessFingerprint, createAccountFormReceipt, createStatementDestinationSetup } from '../apps/mintea/lib/accountAccess.ts';
import { webConnectBank, webConnectBankRow } from './support/webConnect.mjs';
import { mountDomFixture } from './support/mountDomFixture.mjs';

const account = {
  id: 'manual-checking', name: 'Travel checking', currency: 'USD', type: 'depository', is_manual: true,
  household_id: 'home', owner_user_id: 'reader', visibility: 'private', deleted_at: null, merged_into_account_id: null,
};
const statement = [
  'Date;Description;Account;Amount;Currency',
  '03/04/2026;Purchase at home;Travel card;-54.05;USD',
  '04/05/2026;Possible second purchase;Travel card;-19.80;USD',
  '21/04/2026;Foreign debit;Travel card;-8,25;EUR',
].join('\r\n');

function loadModule(path, modules, browser, extra = '') {
  const file = new URL(`../${path}`, import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(file, 'utf8') + extra, {
    fileName: file.pathname, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  const exports = {};
  new Function('require', 'exports', 'window', 'document', 'requestAnimationFrame', 'cancelAnimationFrame', outputText)((name) => {
    assert.ok(Object.hasOwn(modules, name), name);
    return modules[name];
  }, exports, browser, browser?.document, (callback) => { callback(); return 0; }, () => {});
  return exports;
}

const { parseCamtStatement } = loadModule('packages/core/src/domain/camtStatement.ts', { './manualAccounts': manualAccounts });

const { simplefinAccountLabel } = loadModule('apps/mintea/components/SimplefinConnection.tsx', {
  'react/jsx-runtime': {}, react: {}, 'react-native': {}, '@tanstack/react-query': {}, 'expo-router': {}, '@mintea/core': {},
  'expo-constants': { __esModule: true, default: {} },
  '../lib/auth': {}, '../lib/simplefin': {}, '../lib/requestDeadline': {}, '../lib/useInlineFocus': {}, '../lib/theme': {},
  './PublicResources': {}, './ui': {},
});

function workflow(accounts = [account], csvText = statement, dimensions = { width: 390, fontScale: 1 }, os = 'web', importSource, mountedHost) {
  const slots = [];
  const receipt = createAccountFormReceipt();
  const scope = (householdId = 'home') => accountAccessFingerprint('reader', [{ user_id: 'reader', household_id: householdId, role: 'owner' }],
    accounts.filter((row) => row.household_id === householdId).map((row) => ({ plaid_item_id: null, ...row })));
  let accessStatus = 'ready';
  const accessListeners = new Set();
  let verifiedAddedAccount;
  let verifyAfterReturn = async () => {};
  const setup = { receipt, statementDestination: createStatementDestinationSetup(), revision: 0, scope: scope(), monitor: {
    getSnapshot: () => ({ revision: setup.revision, status: accessStatus }),
    verifiedScope: () => accessStatus === 'ready' ? setup.scope : undefined,
    possibleOwnAccountAddition: ({ revision }) => accessStatus === 'ready' &&
      revision + 1 === setup.revision && Boolean(verifiedAddedAccount),
    verifiedAccountAdded: ({ accountId, revision }) => accessStatus === 'ready' &&
      revision + 1 === setup.revision && accountId === verifiedAddedAccount,
    subscribe(listener) { accessListeners.add(listener); return () => accessListeners.delete(listener); },
    verifyAfterReturn: () => verifyAfterReturn(),
  } };
  let cursor;
  let effects;
  let removeGuard;
  let readerId = 'reader';
  let routeFocused = true;
  let sessionScope = {};
  let routeKey = 'import';
  let previousRoute = 'activity';
  let workflowKey;
  let matchDetailsKey;
  let pending = false;
  let failed = false;
  let recoverSourcePicker;
  const backend = {
    profile: async () => profile.data,
    accounts: async () => accounts,
    accountList: async () => accounts,
    import: () => { throw new Error('Unexpected import RPC'); },
    simplefinMatches: async (_client, input) => {
      assert.equal(input.bankStatement.format, 'simplefin');
      return [];
    },
  };
  const matchReads = new Map();
  let trackSimplefinMatches = false;
  let matchOptions;
  function matchResult(queryKey) {
    return matchReads.get(JSON.stringify(queryKey)) ??
      (trackSimplefinMatches ? { isPending: true } : { isSuccess: true, data: [] });
  }
  let queryRefresh = Promise.resolve();
  const requests = [];
  const destinations = [];
  const focus = [];
  const restoredFocus = [];
  const departures = [];
  const modalOpeners = [];
  const hardware = new Set();
  const appState = new Set();
  const appBlur = new Set();
  const screenReaders = new Set();
  const announcements = [];
  let readerStatus = Promise.resolve(false);
  const browser = new EventTarget();
  const body = {};
  browser.document = Object.assign(new EventTarget(), { visibilityState: 'visible', body, activeElement: body });
  class FocusControl {
    ownerDocument = browser.document;
    isConnected = true;
    closest() { return null; }
    getClientRects() { return [{}]; }
    focus() { browser.document.activeElement = this; }
    scrollIntoView() {}
  }
  browser.document.defaultView = { HTMLElement: FocusControl, getComputedStyle: () => ({ visibility: 'visible' }) };
  browser.document.querySelectorAll = () => [];
  const routeEvents = new EventTarget();
  browser.navigation = new EventTarget();
  browser.location = new URL('https://example.test/import');
  browser.history = { go: (distance) => depart(['history', distance]) };
  function depart(action) {
    assert.equal(removeGuard, null);
    departures.push(action);
  }
  let nextFile = { name: 'travel.csv', text: csvText };
  const opener = {};
  const profile = { isSuccess: true, data: { id: 'reader', household_id: 'home', timezone: 'America/Los_Angeles' }, refetch() {} };
  const tree = { isSuccess: true, data: [], refetch() {} };
  const accountRead = { isSuccess: true, isFetchedAfterMount: true, data: accounts, refetch() {} };
  const render = (type, props, key) => {
    // React coerces keys to strings. A collision between the preview and
    // category editor can leave previous totals and rows mounted on screen.
    if (Array.isArray(props.children)) {
      const keys = props.children.flatMap((child) => child?.key == null ? [] : [String(child.key)]);
      assert.equal(new Set(keys).size, keys.length, 'review panels must have distinct sibling keys');
    }
    return { type, props, key };
  };
  let handlers;
  const same = (previous, deps) => deps && previous.deps && deps.length === previous.deps.length &&
    deps.every((value, index) => Object.is(value, previous.deps[index]));
  const react = {
    useInsertionEffect(effect) {
      // Activity preserves insertion effects. A real remount calls cleanup.
      const index = cursor++;
      if (!(index in slots)) effects.push(() => { slots[index] = { cleanup: effect() }; });
    },
    useEffect(effect, deps) {
      const index = cursor++;
      const previous = slots[index];
      if (previous && same(previous, deps)) return;
      effects.push(() => {
        previous?.cleanup?.();
        slots[index] = { deps, cleanup: effect(), effect: true };
      });
    },
    useCallback(callback, deps) {
      const index = cursor++;
      const previous = slots[index];
      if (!previous || !same(previous, deps)) slots[index] = { deps, callback };
      return slots[index].callback;
    },
    useMemo: (get) => get(),
    useSyncExternalStore: (_subscribe, snapshot) => snapshot(),
    useId: () => `import-notice-${cursor++}`,
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial;
      return [slots[index], (next) => { slots[index] = typeof next === 'function' ? next(slots[index]) : next; }];
    },
    useRef: (current) => react.useState({ current })[0],
  };
  const dismiss = () => depart(['dismiss']);
  const navigation = {
    canGoBack: () => false, dispatch: (action) => depart(['dispatch', action]), isFocused: () => routeFocused,
    addListener(type, handler) {
      routeEvents.addEventListener(type, handler);
      return () => routeEvents.removeEventListener(type, handler);
    },
    getState: () => previousRoute == null ? undefined : ({ index: 1, routes: [{ key: previousRoute }, { key: routeKey }] }),
  };
  const hooks = mountedHost ? React : { ...react, useLayoutEffect: react.useEffect };
  const common = {
    react: hooks,
    'react/jsx-runtime': { jsx: mountedHost ?? render, jsxs: mountedHost ?? render, Fragment: 'Fragment' },
    'react-native': {
      Pressable: 'Pressable', Text: 'Text', View: 'View', useWindowDimensions: () => dimensions,
      Platform: { OS: os }, Keyboard: { dismiss() {} },
      AccessibilityInfo: {
        sendAccessibilityEvent: (target, event) => restoredFocus.push({ target, event }),
        announceForAccessibility: message => announcements.push(message),
        isScreenReaderEnabled: () => readerStatus,
        addEventListener(name, listener) {
          assert.equal(name, 'screenReaderChanged');
          screenReaders.add(listener);
          return { remove: () => screenReaders.delete(listener) };
        },
      },
      AppState: { currentState: 'active', addEventListener: (event, listener) => {
        const listeners = event === 'blur' ? appBlur : appState;
        listeners.add(listener);
        return { remove: () => listeners.delete(listener) };
      } },
      BackHandler: { addEventListener: (name, listener) => {
        assert.equal(name, 'hardwareBackPress');
        hardware.add(listener);
        return { remove: () => hardware.delete(listener) };
      } },
    },
    'expo-router': {
      useLocalSearchParams: () => ({ source: importSource }),
      useRouter: () => ({ dismissTo: (target) => { depart(['dismissTo', target]); destinations.push(target); } }),
      useNavigation: () => navigation,
      usePathname: () => '/import',
      useRoute: () => ({ key: routeKey }),
      useIsFocused: () => routeFocused,
      useFocusEffect: (effect) => hooks.useEffect(effect, [effect]),
    },
  };
  const draftExit = loadModule('apps/mintea/components/useDraftExit.tsx', {
    ...common,
    'expo-router/react-navigation': {
      usePreventRemove: (blocked, callback) => hooks.useEffect(() => {
        removeGuard = blocked ? callback : null;
        return () => { removeGuard = null; };
      }, [blocked, callback]),
    },
    '../lib/transactionEditorExit': { ...exitHistory, editorBrowserEntry: () => ({ href: '/import', index: 2 }) },
    '../lib/webSignInRecovery': webRecovery,
    '../lib/nativeTabIntent': nativeTabIntent,
    './LedgerActionDialog': { LedgerActionDialog: 'LedgerActionDialog' },
    './ui': { Button: 'Button' },
  }, browser);
  const { Import } = loadModule('apps/mintea/app/import/index.tsx', {
    ...common,
    'expo-crypto': { randomUUID },
    '@tanstack/react-query': {
      useQuery: (options) => {
        const { queryKey } = options;
        if (queryKey[0] === 'simplefin-destination-matches') {
          matchOptions = options.enabled ? options : undefined;
          return matchResult(queryKey);
        }
        return queryKey[0] === 'profile' ? profile : queryKey[0] === 'categoryTree' ? tree : accountRead;
      },
      useQueryClient: () => ({
        invalidateQueries: () => queryRefresh,
        cancelQueries: () => { for (const { controller } of matchReads.values()) controller?.abort(); },
        getQueryState: (queryKey) => {
          const read = queryKey[0] === 'simplefin-destination-matches' ? matchResult(queryKey) : accountRead;
          return { data: read.data, status: read.isError ? 'error' : read.isSuccess ? 'success' : 'pending',
            fetchStatus: read.isPaused ? 'paused' : read.isFetching ? 'fetching' : 'idle' };
        },
      }),
      useMutation: (options) => {
        handlers = options;
        return {
          isPending: pending, isError: failed, variables: requests.at(-1),
          reset() { pending = failed = false; },
          mutate(request) { pending = true; failed = false; requests.push(request); },
        };
      },
    },
    '@mintea/core': { ...csv, ImportConnectionError, parseAppleCardStatement, parseCamtStatement, parseOfxStatement, ...manualAccounts, centsToCsvAmount, isValidIsoDate,
      hasPaymentCardNumber, statementRowHasPaymentCardNumber,
      reportCurrencyCode, validateReportDateSelection, accountsQuery: () => ({ queryKey: ['accounts'] }),
      fetchProfile: (...args) => backend.profile(...args),
      fetchActiveAccountsForExport: (...args) => backend.accounts(...args),
      fetchAccounts: (...args) => backend.accountList(...args),
      fetchSimplefinDestinationMatches: (...args) => backend.simplefinMatches(...args),
      checkSimplefinImportReceipt: (...args) => backend.checkReceipt(...args),
      prepareCsvImport: (...args) => backend.import(...args),
      profileQuery: () => ({ queryKey: ['profile'] }), categoryTreeQuery: () => ({ queryKey: ['categoryTree'] }) },
    '../../components/AccountPicker': { AccountPicker: 'AccountPicker' },
    '../../components/accounts/ManualAccountForm': { ManualAccountForm: 'ManualAccountForm' },
    '../../components/CsvColumnMapping': { CsvColumnMapping: 'CsvColumnMapping' },
    '../../components/CsvImportCategories': { CsvImportCategories: 'CsvImportCategories' },
    '../../components/CsvImportChecklist': { CsvImportChecklist: 'CsvImportChecklist' },
    '../../components/CsvPurchaseOverlaps': { CsvPurchaseOverlaps: 'CsvPurchaseOverlaps' },
    '../../components/PersonalCheckInCalendar': { PersonalCheckInCalendar: 'PersonalCheckInCalendar' },
    '../../components/SimplefinConnection': { SimplefinConnection: 'Bridge', SimplefinStatementActions: 'BridgeActions', simplefinAccountLabel },
    '../../components/CsvSourceAccountPicker': { CsvSourceAccountPicker: 'CsvSourceAccountPicker' },
    '../../components/RequireAuth': { RequireAuth: 'RequireAuth' },
    '../../components/family/FamilyInvitationFirst': { FamilyInvitationFirst: 'FamilyInvitationFirst' },
    '../../components/WalletActivityReview': { WalletActivityReview: 'WalletActivityReview' },
    '../../components/useDraftExit': draftExit,
    '../../components/ui': Object.fromEntries(['Button', 'Card', 'ErrorNotice', 'IconBadge', 'ModalHeader', 'Screen', 'SegmentedControl']
      .map((name) => [name, name])),
    '../../lib/auth': { useAuth: () => {
      const currentSession = sessionScope;
      return { client: {}, session: readerId ? { user: { id: readerId } } : null, sessionScope,
        isCurrentSession: () => Boolean(readerId && currentSession === sessionScope) };
    } },
    '../../lib/accountDisambiguation': accountDisambiguation,
    '../../lib/useAccountDisambiguation': { useAccountDisambiguation: (accounts, viewerId, householdId) =>
      accountDisambiguation.distinguishAccounts(accounts ?? [], new Map(), { viewerId, householdId }) },
    '../../lib/accountAccessBoundary': { useStatementSetup: () => setup },
    '../../lib/csvImportChecklist': checklist,
    '../../lib/csvCategoryReview': categoryReview,
    '../../lib/requestDeadline': { withQueryDeadline, withRequestDeadline },
    '../../lib/routeModal': { useRouteModal: () => (href, opener, fallback) => modalOpeners.push({ href, opener, fallback }) },
    '../../lib/modalRouteFocus': { focusReturnedControl: ({ opener, fallback }) => {
      if (opener instanceof FocusControl) return focusReturnedControl({ opener, fallback }, browser.document);
      restoredFocus.push({ target: opener ?? fallback(), event: 'focus' });
    } },
    '../../lib/useDismiss': { useDismiss: () => dismiss },
    '../../lib/useInlineFocus': { useInlineFocus: () => ({
      captureOrigin: () => opener,
      request: (key, origin) => { if (origin !== undefined) assert.equal(origin, opener); focus.push(key); },
      target: (key, ref, kind) => ref ? Object.assign((node) => { ref.current = node; }, { key, kind }) : key, cancel() {},
    }) },
    '../../lib/useIosDismissalRecovery': { useIosDismissalRecovery: (attempt, recover) => {
      recoverSourcePicker = attempt === null ? null : () => recover(attempt);
    } },
    '../../lib/useReportingDate': { useReportingDate: (zone) => zone === 'UTC' ? '2027-01-01' : '2026-12-31' },
    '../../lib/pickCsvFile': { canPickCsvFiles: true, pickStatementFile: async () => nextFile },
  }, browser, '\nexport { Import };');
  function elements(node) {
    if (Array.isArray(node)) return node.flatMap(elements);
    return node?.props ? [node, ...elements(node.props.header), ...elements(node.props.children)] : [];
  }
  return {
    Import,
    requests,
    backend,
    receipt,
    get sessionScope() { return sessionScope; },
    setRouteKey(key) { routeKey = key; },
    trackSimplefinMatches() { trackSimplefinMatches = true; },
    async runSimplefinMatchCheck() {
      assert.ok(matchOptions);
      const { queryKey, queryFn } = matchOptions;
      const key = JSON.stringify(queryKey);
      const controller = new AbortController();
      matchReads.set(key, { controller, isFetching: true });
      try {
        matchReads.set(key, { isSuccess: true, data: await queryFn({ signal: controller.signal }) });
      } catch {
        matchReads.set(key, { isError: true });
      }
    },
    async runRequest() {
      const current = handlers;
      const variables = requests.at(-1);
      assert.equal(current.networkMode, 'always');
      assert.equal(current.retry, false);
      assert.ok(pending);
      try {
        await current.onSuccess(await current.mutationFn(variables), variables);
      } catch (error) {
        failed = true;
        await current.onError(error, variables);
      } finally {
        current.onSettled(undefined, undefined, variables);
        pending = false;
      }
    },
    cover() {
      for (const slot of slots) {
        if (!slot?.effect) continue;
        slot.cleanup?.();
        slot.cleanup = undefined;
        slot.deps = undefined;
      }
    },
    rotateAccess(addedAccountId, householdId) {
      for (const slot of slots) slot?.cleanup?.();
      slots.length = 0;
      setup.revision++;
      setup.scope = scope(householdId);
      verifiedAddedAccount = addedAccountId;
      for (const listener of accessListeners) listener();
    },
    verifyAfterAccountSave(verify) { verifyAfterReturn = verify; },
    destinations,
    focus,
    document: browser.document,
    FocusControl,
    restoredFocus,
    departures,
    modalOpeners,
    get guarded() { return !!removeGuard; },
    remove(action) {
      if (removeGuard) removeGuard({ data: { action } });
      else depart(['dispatch', action]);
    },
    escape() {
      return browser.dispatchEvent(Object.assign(new Event('keyup', { cancelable: true }), { key: 'Escape' }));
    },
    expireSourcePicker() { recoverSourcePicker(); },
    back() { return [...hardware].reverse().some((listener) => listener()); },
    background() { for (const listener of appState) listener('background'); },
    announcements,
    setReaderStatus(status) { readerStatus = status; },
    changeReader(enabled) { for (const listener of screenReaders) listener(enabled); },
    openNotificationShade() { for (const listener of appBlur) listener(); },
    nativeListeners() { return { blur: appBlur.size, readers: screenReaders.size }; },
    changeAppState(status) {
      common['react-native'].AppState.currentState = status;
      for (const listener of appState) listener(status);
    },
    blurWindow() { browser.dispatchEvent(new Event('blur')); },
    blurRoute() { routeEvents.dispatchEvent(new Event('blur')); },
    setFocused(focused) { routeFocused = focused; },
    setAccessStatus(status) { accessStatus = status; for (const listener of accessListeners) listener(); },
    browserBack() {
      return browser.navigation.dispatchEvent(Object.assign(new Event('navigate', { cancelable: true }), {
        destination: { index: 1, sameDocument: true }, navigationType: 'traverse',
      }));
    },
    reload() { return browser.dispatchEvent(new Event('beforeunload', { cancelable: true })); },
    pauseRefresh(promise) { queryRefresh = promise; },
    choose: (result) => { nextFile = result; },
    takeAccountSuggestion() {
      return setup.statementDestination.accountCreation.take('import', readerId, 'home', setup.revision, sessionScope);
    },
    suggestDestination(account, origin = 'account-detail', preceding = origin) {
      previousRoute = preceding;
      setup.statementDestination.remember({
        accountId: account.id, householdId: account.household_id, viewer: readerId, revision: setup.revision,
        sessionScope, originatingRoute: origin, destinationIdentity: checklist.csvImportDestinationIdentity(account),
      });
    },
    replaceReader(next, scope = {}) {
      readerId = next;
      sessionScope = scope;
      if (next) profile.data = { ...profile.data, id: next };
    },
    profile,
    accountRead,
    tree,
    async complete(result) {
      await handlers.onSuccess(result, requests.at(-1));
      handlers.onSettled(undefined, undefined, requests.at(-1));
      pending = false;
    },
    show(attachRefs) {
      cursor = 0;
      effects = [];
      const route = Import();
      if (workflowKey !== route?.key) {
        for (const slot of slots.slice(cursor)) slot?.cleanup?.();
        slots.length = cursor;
        workflowKey = route?.key;
      }
      const nodes = elements(typeof route?.type === 'function' ? route.type(route.props) : route);
      const button = (label) => nodes.find(({ type, props }) => type === 'Button' && props.label === label)?.props;
      attachRefs?.(button, nodes);
      effects.forEach((effect) => effect());
      const details = nodes.find(({ type }) => type.name === 'SimplefinMatchDetails');
      if (details?.key !== matchDetailsKey) {
        slots.length = cursor;
        matchDetailsKey = details?.key;
      }
      const matchNodes = details ? elements(details.type(details.props)) : [];
      for (const pages of matchNodes.filter(({ type }) => type.name === 'SimplefinMatchPages')) {
        matchNodes.push(...elements(pages.type(pages.props)));
      }
      nodes.push(...matchNodes);
      const preview = nodes.find(({ type }) => type.name === 'ImportPreview');
      const rocketReview = nodes.find(({ type }) => type.name === 'RocketUnassignedReview');
      const appleCard = nodes.find(({ type }) => type.name === 'AppleCardTotals');
      const appleRows = nodes.find(({ type }) => type.name === 'AppleCardRows');
      const routeSlots = slots.length;
      cursor = routeSlots;
      const appleRowNodes = appleRows ? elements(appleRows.type(appleRows.props)) : [];
      slots.length = routeSlots;
      cursor = routeSlots;
      const rocketNodes = rocketReview ? elements(rocketReview.type(rocketReview.props)) : [];
      slots.length = routeSlots;
      const checkboxes = nodes.filter(({ type, props }) => type === 'Pressable' && props.accessibilityRole === 'checkbox' &&
        props['aria-checked'] !== undefined);
      const sameDestination = checkboxes.find(({ props }) => elements(props.children).some(({ props }) =>
        props.children === 'I confirm this source and another listed source belong in the same destination account.'));
      const simplefinMatches = checkboxes.find(({ props }) =>
        props.accessibilityLabel === 'Continue with this destination despite possible matches');
      return {
        button,
        buttonLabels: nodes.filter(({ type }) => type === 'Button').map(({ props }) => props.label),
        describedText: (id) => nodes.find(({ type, props }) => type === 'Text' && props.nativeID === id)?.props.children,
        control: (value) => nodes.find(({ type, props }) => type === 'SegmentedControl' &&
          props.options.some((option) => option.value === value))?.props,
        headingRow: nodes.find(({ type, props }) => type === 'View' && props.onLayout &&
          elements(props.children).some(({ type, props }) => type.name === 'SectionHeading' && props.title === 'Statement file'))?.props,
        icons: nodes.filter(({ type }) => type === 'IconBadge').map(({ props }) => props.name),
        importCards: nodes.filter(({ type }) => type === 'Card').map(({ props }) => props.className),
        section: (title) => nodes.find(({ type, props }) => type.name === 'SectionHeading' && props.title === title)?.props,
        close: nodes.find(({ type }) => type === 'ModalHeader')?.props,
        confirmation: nodes.find(({ type }) => type === 'LedgerActionDialog')?.props,
        accountPicker: nodes.find(({ type }) => type === 'AccountPicker')?.props,
        bridge: nodes.find(({ type }) => type === 'Bridge')?.props,
        wallet: nodes.find(({ type }) => type === 'WalletActivityReview')?.props,
        inlineAccount: nodes.find(({ type }) => type === 'ManualAccountForm')?.props.simplefin,
        bridgeActions: nodes.find(({ type }) => type === 'BridgeActions')?.props,
        checkIn: nodes.find(({ type }) => type === 'PersonalCheckInCalendar')?.props,
        familyInvitation: nodes.find(({ type }) => type === 'FamilyInvitationFirst')?.props,
        sourcePicker: nodes.find(({ type }) => type === 'CsvSourceAccountPicker')?.props,
        columnMapping: nodes.find(({ type }) => type === 'CsvColumnMapping')?.props,
        sameDestination: sameDestination?.props,
        simplefinMatches: simplefinMatches?.props,
        matchDisclosure: (label) => matchNodes.find(({ type, props }) => type === 'Pressable' &&
          props.accessibilityLabel.includes(label))?.props,
        matchPageButton: (label) => matchNodes.find(({ type, props }) => type === 'Button' && props.accessibilityLabel === label)?.props,
        matchText: matchNodes.flatMap(({ type, props }) => type === 'Text' && typeof props.children === 'string' ? [props.children] : []).join(' '),
        formatLayout: nodes.find(({ type, props }) => type === 'View' && props.onLayout &&
          elements(props.children).some(({ type, props }) => type.name === 'SectionHeading' && props.title === 'Date order'))?.props,
        textScaleProbe: nodes.find(({ type, props }) => type === 'View' && props.onLayout && props.pointerEvents === 'none')?.props,
        singleAccount: checkboxes.find((node) => node !== sameDestination && node !== simplefinMatches)?.props,
        checklist: nodes.find(({ type }) => type === 'CsvImportChecklist')?.props,
        categories: nodes.find(({ type }) => type === 'CsvImportCategories')?.props,
        preview: preview?.props,
        rocketRow: (line) => rocketNodes.find(({ type, props }) => type === 'Pressable' &&
          props.accessibilityLabel.startsWith(`Confirm line ${line}.`))?.props,
        cardReview: appleCard?.props.statement,
        cardReviewText: appleCard ? elements(appleCard.type(appleCard.props)).flatMap(({ type, props }) =>
          type === 'Text' ? props.children : []).join('') : '',
        appleRow: (line) => appleRowNodes.find(({ type, props }) => type === 'Pressable' &&
          props.accessibilityLabel.startsWith(`Keep Apple Card line ${line} for preview.`))?.props,
        appleRowsHelp: appleRowNodes.find(({ type, props }) => type.name === 'SectionHeading' &&
          props.title === 'Choose rows to preview')?.props.detail,
        appleRowsText: appleRowNodes.flatMap(({ type, props }) => type === 'Text' ? props.children : []).join(' '),
        previewText() {
          const routeSlots = slots.length;
          cursor = routeSlots;
          const visible = elements(preview.type(preview.props)).flatMap(({ type, props }) =>
            type === 'Text' ? props.children : []);
          slots.length = routeSlots;
          return visible.join(' ');
        },
        text: nodes.flatMap(({ type, props }) => type === 'Text' && typeof props.children === 'string' ? [props.children] : []).join(' '),
        overlaps: nodes.find(({ type }) => type === 'CsvPurchaseOverlaps')?.props,
        error: nodes.find(({ type }) => type === 'ErrorNotice')?.props,
      };
    },
  };
}

test('only a verified iOS import start offers a separate Wallet review without posting a statement', async () => {
  for (const os of ['web', 'android']) assert.equal(workflow(undefined, undefined, undefined, os).show().wallet, undefined);
  const view = workflow(undefined, undefined, undefined, 'ios');
  const first = view.show().wallet;
  assert.equal(first.timeZone, 'America/Los_Angeles');
  assert.equal(first.disabled, false);
  assert.equal(first.isAccessCurrent(), true);
  view.setAccessStatus('checking');
  assert.equal(first.isAccessCurrent(), false);
  assert.equal(view.show().wallet, undefined);
  view.setAccessStatus('ready');
  view.profile.isPlaceholderData = true;
  assert.equal(view.show().wallet, undefined);
  view.profile.isPlaceholderData = false;
  view.profile.isPaused = true;
  assert.equal(view.show().wallet, undefined);
  view.profile.isPaused = false;
  assert.equal(view.show().wallet.scope, first.scope);
  await view.show().button('Choose statement file').onPress();
  assert.equal(view.show().wallet, undefined);
  assert.deepEqual(view.requests, []);
});

const filePreviewNotice = /Descriptions can reveal medical care or donations\. Leave out private rows before Preview\. Preview sends the destination account and currency, plus each included row’s dates, amount, descriptions \(including original statement text\), and any hidden, transfer or card payment flags to Mintea’s server for matching\. Only transactions you approve are added to Activity\./;
const fileCheckNotice = /This check sends every row from your preview to Mintea’s server again for matching\. It adds no transactions\. Mintea receives the destination account and currency, plus each included row’s dates, amount, descriptions \(including original statement text\), and any hidden, transfer or card payment flags\./;

function assertFilePreviewDescription(view, label, os) {
  const button = view.button(label);
  const notice = label === 'Check for imported rows' ? fileCheckNotice : filePreviewNotice;
  assert.match(view.text, notice, label);
  if (os === 'web') {
    assert.ok(button.describedBy, label);
    assert.match(view.describedText(button.describedBy), notice, label);
  } else {
    assert.match(button.accessibilityHint, notice, `${label} on ${os}`);
  }
}

test('file preview explains the match request before sending any rows and waits for separate approval', async () => {
  for (const os of ['web', 'ios', 'android']) {
    const view = workflow([account], statement, undefined, os);
    await view.show().button('Choose statement file').onPress();
    view.show().accountPicker.onSelect(account);
    view.show().control('positive-inflow').onChange('positive-inflow');
    view.show().control('mdy').onChange('mdy');
    const ready = view.show();
    const preview = ready.button('Preview import');
    assert.equal(preview.disabled, false, os);
    assert.match(ready.text, filePreviewNotice, os);
    assert.match(ready.text, /To leave out individual rows, use a narrower export or remove those rows from a copy of your CSV/);
    assertFilePreviewDescription(ready, 'Preview import', os);
    assert.deepEqual(view.requests, [], os);
    ready.button('Preview import').onPress();
    assert.equal(view.requests.length, 1, os);
    const [{ input, approval }] = view.requests;
    assert.equal(input.accountId, account.id);
    assert.equal(input.currency, 'USD');
    assert.deepEqual(input.rows.map(({ date, amountCents, description }) => [date, amountCents, description]), [
      ['2026-03-04', -5405, 'Purchase at home'], ['2026-04-05', -1980, 'Possible second purchase'],
    ]);
    assert.equal(approval, undefined);
    const [first, second] = input.rows;
    await view.complete({ plan: { rows: input.rows, toImport: [first], duplicates: [second],
      possibleMatches: [], pendingMatches: [] }, imported: 0, changed: false });
    const reviewed = view.show();
    assert.doesNotMatch(reviewed.text, filePreviewNotice);
    assert.equal(view.requests.length, 1);
    reviewed.button('Import 1 transaction').onPress();
    assert.deepEqual(view.requests[1].approval.approved, [first.line]);
  }
});

test('the bank setup shortcut can open SimpleFIN and an ordinary file choice retires the shortcut', async () => {
  assert.equal(workflow().show().bridge.openOnArrival.current, false);
  assert.equal(workflow(undefined, undefined, undefined, 'web', ['simplefin']).show().bridge.openOnArrival.current, false);

  const view = workflow(undefined, undefined, undefined, 'web', 'simplefin');
  const first = view.show();
  assert.equal(first.bridge.openOnArrival.current, true);
  await first.button('Choose statement file').onPress();
  assert.equal(first.bridge.openOnArrival.current, false);
  assert.ok(view.show().columnMapping);
  assert.deepEqual(view.requests, []);

  const switched = workflow(undefined, undefined, undefined, 'web', 'simplefin');
  const opened = switched.show().bridge;
  switched.replaceReader('another-reader');
  switched.show();
  assert.equal(opened.openOnArrival.current, false);
  assert.equal(switched.show().bridge.openOnArrival.current, false);
});

test('Import hands SimpleFIN only verified eligible destinations and fences a late account choice', () => {
  const view = workflow([account]);
  const source = { reviewId: randomUUID(), name: 'Fictional bank', currency: 'USD', transactions: [{ date: '2026-12-20', amountCents: -120, description: 'Coffee' }] };
  const snapshot = { accounts: [source] };
  assert.deepEqual(view.show().bridge.destinations, { state: 'ready', currencies: ['USD'] });
  const choose = view.show().bridge.onChoose;
  view.setAccessStatus('checking');
  assert.equal(choose(source, snapshot), false, 'the live access check can change before the next render');
  view.setAccessStatus('ready');
  view.accountRead.isFetching = true;
  assert.deepEqual(view.show().bridge.destinations, { state: 'refreshing' });
  assert.equal(choose(source, snapshot), false);
  view.accountRead.isPlaceholderData = true;
  assert.deepEqual(view.show().bridge.destinations, { state: 'loading' });
  assert.equal(choose(source, snapshot), false);

  view.accountRead.isPlaceholderData = false;
  view.accountRead.isFetching = false;
  view.accountRead.isError = true;
  let reads = 0;
  view.accountRead.refetch = () => { reads++; };
  const failed = view.show().bridge.destinations;
  assert.equal(failed.state, 'unavailable');
  failed.retry();
  assert.equal(reads, 1);
  assert.equal(choose(source, snapshot), false);

  view.accountRead.isError = false;
  view.accountRead.data = [{ ...account, is_manual: false, plaid_item_id: 'fixture-bank', plaid_account_id: 'fixture-account' }];
  assert.deepEqual(view.show().bridge.destinations, { state: 'ready', currencies: [] });
  assert.equal(choose(source, snapshot), false);
  view.accountRead.isFetching = true;
  assert.deepEqual(view.show().bridge.destinations, { state: 'refreshing' });
  assert.equal(choose(source, snapshot), false);
  assert.deepEqual(view.requests, []);
});

test('SimpleFIN uses the existing manual account editor without requesting a preview', () => {
  const view = workflow([account]);
  const setup = view.show().bridge.onAddDestination;
  const opener = {};
  view.setAccessStatus('checking');
  setup(opener);
  assert.deepEqual(view.modalOpeners, []);
  view.setAccessStatus('ready');
  setup(opener);
  assert.equal(view.modalOpeners[0].href, '/account/new');
  assert.equal(view.modalOpeners[0].opener, opener);
  assert.deepEqual(view.requests, []);
});

test('SimpleFIN adds a mismatched destination with only a scoped currency hint', () => {
  const view = workflow([account]);
  const accountPreview = { reviewId: randomUUID(), name: 'Private preview name', currency: 'CAD', balanceCents: 12345,
    transactions: [{ date: '2026-12-20', amountCents: -120, description: 'Private preview purchase' }] };
  const snapshot = { accounts: [accountPreview] };
  const setup = view.show().bridge.onAddDestination;
  const opener = {};
  assert.equal(setup(opener, { account: accountPreview, snapshot: { accounts: [] } }), false);
  view.setAccessStatus('checking');
  assert.equal(setup(opener, { account: accountPreview, snapshot }), false);
  view.setAccessStatus('ready');
  view.accountRead.isFetching = true;
  view.show();
  assert.equal(setup(opener, { account: accountPreview, snapshot }), false);
  view.accountRead.isFetching = false;
  view.accountRead.data = [];
  view.accountRead.isPlaceholderData = true;
  view.show();
  assert.equal(setup(opener, { account: accountPreview, snapshot }), false);
  view.accountRead.isPlaceholderData = false;
  view.accountRead.data = [account];
  view.show();
  assert.deepEqual(view.modalOpeners, []);
  assert.equal(setup(opener, { account: accountPreview, snapshot }), true);
  assert.deepEqual(view.modalOpeners, []);
  assert.equal(view.takeAccountSuggestion(), undefined);
  const hint = view.show().inlineAccount.suggestion;
  assert.equal(hint.currency, 'CAD');
  assert.deepEqual(Object.keys(hint).sort(), ['currency', 'householdId', 'originatingRoute', 'revision', 'sessionScope', 'viewer']);
  assert.deepEqual(view.requests, []);
});

test('canceling inline destination setup restores the live Add button or the SimpleFIN heading', () => {
  const provider = { reviewId: randomUUID(), name: 'Fictional card', currency: 'CAD', transactions: [
    { date: '2026-12-20', amountCents: -120, description: 'Fictional purchase' },
  ] };
  const snapshot = { accounts: [provider] };
  for (const os of ['web', 'ios', 'android']) {
    const view = workflow([account], statement, undefined, os);
    for (const openerAppears of [true, false]) {
      const button = {};
      const heading = {};
      const before = view.restoredFocus.length;
      const preview = view.show().bridge;
      preview.headingRef.current = heading;
      assert.equal(preview.onAddDestination(button, { account: provider, snapshot,
        getOpener: () => openerAppears ? button : undefined }), true);
      const editor = view.show();
      assert.ok(editor.bridge.onAddDestination, 'The original Add button remains mounted in the hidden preview.');
      assert.equal(editor.bridge.disabled, true);
      assert.equal(view.restoredFocus.length, before);
      editor.inlineAccount.onClose();
      const reopened = view.show();
      assert.equal(reopened.inlineAccount, undefined);
      assert.equal(reopened.bridge.disabled, false);
      assert.deepEqual(view.restoredFocus.slice(before), [{ target: openerAppears ? button : heading, event: 'focus' }]);
    }
  }
});

test('SimpleFIN previews select only matching member-owned manual accounts and require review before posting', async () => {
  const family = { ...account, id: 'family', visibility: 'family' };
  const other = { ...family, id: 'other', owner_user_id: 'partner' };
  const linked = { ...account, id: 'plaid', is_manual: false };
  const euro = { ...account, id: 'euro', type: 'credit', currency: 'EUR' };
  const checking = { reviewId: randomUUID(), name: 'First bank', currency: 'USD', balanceCents: 2500, transactions: [
    { date: '2026-12-12', amountCents: -149, description: 'Coffee' },
    { date: '2026-12-21', amountCents: 2199, description: 'Return' },
  ] };
  const card = { ...checking, reviewId: randomUUID(), name: 'Second bank', currency: 'EUR' };
  const snapshot = { accounts: [checking, card], skippedPendingCount: 1, warnings: [] };
  for (const os of ['web', 'ios', 'android']) {
    const view = workflow([account, family, other, linked, euro], statement, undefined, os);
    const initial = view.show();
    initial.bridge.onBusyChange(true);
    assert.equal(view.show().button('Choose statement file').disabled, true);
    initial.bridge.onBusyChange(false);
    view.show().bridge.onChoose(checking, snapshot);
    const first = view.show();
    assert.deepEqual(first.accountPicker.accounts.map(({ id }) => id).sort(), ['family','manual-checking']);
    assert.equal(first.singleAccount.disabled, true);
    assert.equal(first.button('Add manual account'), undefined);
    assert.equal(view.requests.length, 0);
    first.bridgeActions.onChange(card);
    assert.deepEqual(view.show().accountPicker.accounts.map(({ id }) => id), ['euro']);
    view.show().bridgeActions.onChange(checking);
    view.show().accountPicker.onSelect(family);
    assert.match(view.show().text, /Family members with account access/);
    view.show().singleAccount.onPress();
    assert.doesNotMatch(view.show().text, filePreviewNotice);
    view.show().button('Preview import').onPress();
    const request = view.requests.at(-1);
    assert.equal(request.approval, undefined);
    assert.equal(request.input.accountId, 'family');
    assert.match(request.input.bankStatement.requestId, /^[a-f0-9-]{36}$/);
    assert.equal(request.input.bankStatement.format, 'simplefin');
    assert.equal(request.input.bankStatement.simplefinReviewId, checking.reviewId);
    assert.doesNotMatch(view.show().text, new RegExp(checking.reviewId));
    assert.equal(request.input.bankStatement.readerId, 'reader');
    assert.deepEqual(request.input.bankStatement.destination, {
      household_id: 'home', owner_user_id: 'reader', visibility: 'family',
      type: 'depository', name: 'Travel checking', is_manual: true,
      plaid_account_id: undefined, plaid_item_id: undefined,
    });
    assert.deepEqual(request.input.rows.map(({ amountCents }) => amountCents), [-149,2199]);
    assert.doesNotMatch(JSON.stringify(request.input), /First bank|Second bank|2500|SimpleFIN/);
    await view.complete({ plan: { toImport: request.input.rows, duplicates: [], possibleMatches: [],
      pendingMatches: [], rows: request.input.rows }, imported: 0, changed: false });
    assert.equal(view.show().button('Import 2 transactions').disabled, false);
    if (os === 'web') {
      view.show().button('Import 2 transactions').onPress();
      assert.deepEqual(view.requests.at(-1).approval.approved, [2,3]);
      assert.equal(view.requests.at(-1).input, request.input);
    } else {
      const stale = view.show().button('Import 2 transactions');
      view.background();
      const restored = view.show();
      assert.ok(restored.bridge);
      assert.equal(restored.preview, undefined);
      assert.match(restored.error.message, /cleared for privacy/);
      stale.onPress();
      assert.equal(view.requests.length, 1);
    }
  }
});

test('switching indistinguishable SimpleFIN accounts preserves the selected position and exact import rows', async () => {
  const first = { reviewId: randomUUID(), name: 'Checking', currency: 'USD', balanceCents: 2500, transactions: [
    { date: '2026-12-12', amountCents: -149, description: 'Coffee' },
  ] };
  const second = { ...first, reviewId: randomUUID(), transactions: [
    { date: '2026-12-12', amountCents: -305, description: 'Books' },
  ] };
  const snapshot = { accounts: [first, second], skippedPendingCount: 0, warnings: [] };
  const view = workflow();
  view.show().bridge.onChoose(first, snapshot);
  const preview = view.show();
  assert.match(preview.section('SimpleFIN preview').detail, /Checking · USD · 1 posted transaction · Account 1$/);
  preview.bridgeActions.onChange(second);
  const switched = view.show();
  assert.equal(switched.bridgeActions.account, second);
  assert.match(switched.section('SimpleFIN preview').detail, /Checking · USD · 1 posted transaction · Account 2$/);
  switched.accountPicker.onSelect(account);
  view.show().singleAccount.onPress();
  view.show().button('Preview import').onPress();
  const { input } = view.requests[0];
  assert.equal(input.bankStatement.simplefinReviewId, second.reviewId);
  assert.notEqual(input.bankStatement.simplefinReviewId, first.reviewId);
  assert.deepEqual(input.rows.map(({ amountCents, description }) => [amountCents, description]), [[-305, 'Books']]);
  await view.complete({ plan: { toImport: input.rows, duplicates: [], possibleMatches: [],
    pendingMatches: [], rows: input.rows }, imported: 0, changed: false });
  assert.match(view.show().section('Review the import').detail, /Account 2 → Travel checking/);
  view.show().button('Import 1 transaction').onPress();
  assert.equal(view.requests[1].input, input);
  assert.deepEqual(view.requests[1].approval.approved, [2]);
});

function simplefinApprovalResult(input, approval) {
  return { plan: { toImport: input.rows, duplicates: [], possibleMatches: [], pendingMatches: [], rows: input.rows },
    imported: approval?.approved.length ?? 0, changed: false };
}

const bridgeAccount = (description) => ({ reviewId: randomUUID(), name: 'Checking', currency: 'USD', balanceCents: 2500,
  transactions: [{ date: '2026-12-12', amountCents: -149, description }] });

test('a SimpleFIN source needs its own active review before setup or preview', () => {
  for (const reviewId of [null, undefined, '']) {
    const source = { ...bridgeAccount('Coffee'), reviewId };
    const snapshot = { accounts: [source] };
    const view = workflow();
    assert.equal(view.show().bridge.onChoose(source, snapshot), false);
    assert.equal(view.show().preview, undefined);
    assert.deepEqual(view.requests, []);
    const setup = workflow([]);
    assert.equal(setup.show().bridge.onAddDestination({}, { account: source, snapshot }), false);
    assert.equal(setup.show().inlineAccount, undefined);
  }
});

test('previously imported and changed SimpleFIN postings stay out of approval across destinations', async () => {
  for (const kind of ['imported', 'changed', 'mixed']) {
    const source = bridgeAccount('Card purchase');
    if (kind === 'mixed') source.transactions.push(
      { ...source.transactions[0], description: 'Prior payment' },
      { ...source.transactions[0], description: 'Corrected charge' },
    );
    const view = workflow();
    view.show().bridge.onChoose(source, { accounts: [source] });
    view.show().accountPicker.onSelect(account);
    view.show().singleAccount.onPress();
    view.show().button('Preview import').onPress();
    const { input } = view.requests[0];
    const rows = input.rows;
    const plan = { rows, possibleMatches: [], pendingMatches: [],
      toImport: kind === 'mixed' ? [rows[0]] : [],
      duplicates: kind === 'changed' ? [] : [rows[kind === 'mixed' ? 1 : 0]],
      changedPostings: kind === 'imported' ? [] : [rows[kind === 'mixed' ? 2 : 0]],
    };
    await view.complete({ plan, imported: 0, changed: false });
    const screen = view.show();
    assert.doesNotMatch(screen.text + screen.previewText(), /exact match in this account|Include as a separate transaction/);
    if (plan.duplicates.length) assert.match(screen.previewText(), /Already imported/);
    if (plan.changedPostings.length) {
      assert.match(screen.previewText(), /Changed by bank/);
      assert.match(screen.previewText(), /Check Activity/);
    }
    if (kind !== 'mixed') {
      assert.equal(screen.button('Import 1 transaction'), undefined);
      assert.match(screen.text, kind === 'changed' ? /No new transactions to import/ : /already imported/);
      assert.match(screen.previewText(), /Card purchase/);
      assert.deepEqual(screen.preview.approvedRows, []);
      continue;
    }
    screen.preview.onOverride(4);
    assert.deepEqual(view.show().preview.overrides, []);
    view.show().button('Import 1 transaction').onPress();
    assert.deepEqual(view.requests[1].approval.approved, [2]);
    assert.deepEqual(view.requests[1].approval.overrides, []);
    await view.complete({ plan, imported: 1, changed: false, statementSaved: true });
    const done = view.show();
    assert.match(done.text, /1 previously imported transaction/);
    assert.match(done.text, /1 changed transaction/);
    assert.doesNotMatch(done.text, new RegExp(source.reviewId));
  }
});

test('adding a same-currency SimpleFIN destination stays in Import and requires separate transaction and possible-match reviews', async () => {
  const accounts = [account];
  const view = workflow(accounts);
  const source = bridgeAccount('Coffee');
  const snapshot = { accounts: [source], warnings: [], skippedPendingCount: 0 };
  const destination = { ...account, id: 'new-usd-card', name: 'New USD card', type: 'credit' };

  assert.equal(view.show().bridge.onAddDestination(null, { account: source, snapshot }), true);
  let editor = view.show().inlineAccount;
  assert.equal(view.modalOpeners.length, 0);
  editor.onClose();
  assert.equal(view.show().inlineAccount, undefined);
  assert.equal(editor.isCurrent(), false);

  assert.equal(view.show().bridge.onAddDestination(null, { account: source, snapshot }), true);
  editor = view.show().inlineAccount;
  view.verifyAfterAccountSave(async () => {
    accounts.push(destination);
    view.rotateAccess(destination.id);
  });
  await editor.onSaved(destination.id);

  const continued = view.show();
  assert.equal(continued.inlineAccount, undefined);
  assert.equal(continued.bridgeActions.snapshot, snapshot);
  assert.equal(continued.accountPicker.selectedId, destination.id);
  assert.deepEqual(continued.accountPicker.accounts.map(({ id }) => id).sort(), [account.id, destination.id].sort());
  assert.equal(continued.button('Preview import'), undefined);
  assert.deepEqual(view.requests, []);
  continued.singleAccount.onPress();
  view.show().button('Preview import').onPress();
  assert.equal(view.requests[0].input.accountId, destination.id);
  assert.equal(view.requests[0].approval, undefined);
  view.trackSimplefinMatches();
  view.backend.simplefinMatches = async (_client, input) => {
    assert.equal(input.accountId, destination.id);
    return [{ accountId: account.id, lines: input.rows.map(({ line }) => line) }];
  };
  await view.complete(simplefinApprovalResult(view.requests[0].input));
  assert.equal(view.show().button('Import 1 transaction').disabled, true);
  await view.runSimplefinMatchCheck();
  const matches = view.show();
  assert.equal(matches.button('Import 1 transaction').disabled, true);
  matches.simplefinMatches.onPress();
  const ready = view.show();
  assert.equal(ready.button('Import 1 transaction').disabled, false);
  view.accountRead.isFetching = true;
  const checking = view.show();
  assert.equal(checking.accountPicker.selectedId, destination.id);
  assert.equal(checking.button('Import 1 transaction').disabled, true);
  view.accountRead.isFetching = false;
  const refreshed = view.show();
  assert.equal(refreshed.button('Import 1 transaction').disabled, true);
  refreshed.simplefinMatches.onPress();
  assert.equal(view.show().button('Import 1 transaction').disabled, false);
  view.accountRead.data = [account, { ...destination, name: 'Renamed account' }];
  assert.equal(view.show().accountPicker.selectedId, null);
  view.accountRead.data = accounts;
  const reset = view.show();
  assert.equal(reset.accountPicker.selectedId, null);
  assert.equal(reset.button('Import 1 transaction'), undefined);
  assert.equal(view.requests.length, 1);
});

test('first SimpleFIN destination still requires source and transaction review', async () => {
  const accounts = [];
  const view = workflow(accounts);
  const source = { ...bridgeAccount('Coffee'), currency: 'CAD' };
  const snapshot = { accounts: [source], warnings: [], skippedPendingCount: 0 };
  const firstAccount = { ...account, currency: 'CAD', type: 'credit' };

  const initial = view.show();
  assert.deepEqual(initial.bridge.destinations, { state: 'ready', currencies: [] });
  assert.equal(initial.bridge.onChoose(source, snapshot), false);
  assert.equal(initial.bridge.onAddDestination(null, { account: source, snapshot }), true);
  const editor = view.show().inlineAccount;
  view.accountRead.isFetching = true;
  assert.ok(view.show().inlineAccount);
  assert.equal(editor.isCurrent(), true);
  view.accountRead.isFetching = false;
  view.verifyAfterAccountSave(async () => {
    accounts.push(firstAccount);
    view.rotateAccess(firstAccount.id);
  });
  await editor.onSaved(firstAccount.id);

  const continued = view.show();
  assert.equal(continued.bridgeActions.snapshot, snapshot);
  assert.equal(continued.accountPicker.selectedId, firstAccount.id);
  assert.equal(continued.button('Preview import'), undefined);
  assert.deepEqual(view.requests, []);
  continued.singleAccount.onPress();
  view.show().button('Preview import').onPress();
  assert.equal(view.requests[0].input.accountId, firstAccount.id);
  assert.equal(view.requests[0].approval, undefined);
});

test('a second SimpleFIN source can add a missing destination after reviewing the first source', async () => {
  const accounts = [account];
  const view = workflow(accounts);
  const first = bridgeAccount('Coffee');
  const second = { ...bridgeAccount('Books'), currency: 'CAD' };
  const snapshot = { accounts: [first, second], warnings: [], skippedPendingCount: 0 };
  const destination = { ...account, id: 'cad-card', name: 'Canadian card', currency: 'CAD', type: 'credit' };
  const opener = {};
  const setup = { account: second, snapshot, getOpener: () => opener };
  assert.equal(view.show().bridge.onChoose(first, snapshot), true);
  const firstReview = selectBridgeDestination(view, account);
  assert.equal(firstReview.bridgeActions.onAddDestination({ ...setup, snapshot: { accounts: [second] } }), false);
  assert.equal(firstReview.bridgeActions.onAddDestination(setup), true);
  assert.equal(view.show().confirmation.title, 'Discard changes?');
  view.show().button('Keep editing').onPress();
  assert.equal(view.show().accountPicker.selectedId, account.id);

  assert.equal(view.show().bridgeActions.onAddDestination(setup), true);
  view.show().button('Discard changes').onPress();
  view.show();
  const editor = view.show().inlineAccount;
  assert.equal(editor.suggestion.currency, 'CAD');
  editor.onClose();
  assert.equal(view.show().bridgeActions.account, first);
  assert.deepEqual(view.restoredFocus.at(-1), { target: opener, event: 'focus' });

  assert.equal(view.show().bridgeActions.onAddDestination(setup), true);
  view.show().button('Discard changes').onPress();
  view.show();
  view.verifyAfterAccountSave(async () => {
    accounts.push(destination);
    view.rotateAccess(destination.id);
  });
  await view.show().inlineAccount.onSaved(destination.id);
  const resumed = view.show();
  assert.equal(resumed.bridgeActions.snapshot, snapshot);
  assert.equal(resumed.bridgeActions.account, second);
  assert.equal(resumed.accountPicker.selectedId, destination.id);
  assert.deepEqual(view.requests, []);
  resumed.singleAccount.onPress();
  view.show().button('Preview import').onPress();
  assert.equal(view.requests[0].input.bankStatement.simplefinReviewId, second.reviewId);
  assert.equal(view.requests[0].input.accountId, destination.id);
  assert.deepEqual(view.requests[0].input.rows.map(({ description }) => description), ['Books']);
});

test('a rotated Import waits for the original first-account receipt before restoring the preview', async () => {
  for (const outcome of ['matching', 'different', 'missing', 'hidden', 'membership', 'replacement', 'second change']) {
    const accounts = [];
    const view = workflow(accounts);
    const source = { ...bridgeAccount('Coffee'), currency: 'CAD' };
    const snapshot = { accounts: [source], warnings: [], skippedPendingCount: 0 };
    const destination = { ...account, id: 'new-cad-card', name: 'Canadian card', currency: 'CAD', type: 'credit' };
    assert.equal(view.show().bridge.onAddDestination(null, { account: source, snapshot }), true);
    const editor = view.show().inlineAccount;
    const reply = Promise.withResolvers();
    const reads = [];
    const finish = editor.onSaving((signal) => { reads.push(signal); return reply.promise; });
    assert.equal(reads.length, 0);
    accounts.push(destination);
    view.rotateAccess(outcome === 'membership' ? undefined : destination.id);
    const waiting = view.show();
    assert.equal(waiting.bridgeActions, undefined);
    assert.equal(reads.length, outcome === 'membership' ? 0 : 1);
    if (reads.length) assert.match(waiting.text, /Checking the new account/);
    if (outcome === 'hidden') view.blurWindow();
    if (outcome === 'replacement') view.replaceReader('reader');
    if (outcome === 'second change') view.rotateAccess('another-id');
    finish();
    reply.resolve(outcome === 'different' ? 'different-account' : outcome === 'missing' ? undefined : destination.id);
    await Promise.resolve();
    const continued = view.show();
    if (outcome === 'matching') {
      assert.equal(continued.bridgeActions.snapshot, snapshot);
      assert.equal(continued.accountPicker.selectedId, destination.id);
    } else {
      assert.equal(continued.bridgeActions, undefined, outcome);
    }
    if (outcome === 'replacement') view.blurWindow();
    assert.deepEqual(view.requests, []);
  }
});

test('SimpleFIN account setup retires the preview on background or unrelated access changes', async () => {
  const source = { ...bridgeAccount('Coffee'), currency: 'CAD' };
  const preview = { account: source, snapshot: { accounts: [source], warnings: [], skippedPendingCount: 0 } };
  for (const interruption of ['background', 'membership', 'different-account']) {
    const view = workflow([account], statement, undefined, interruption === 'background' ? 'ios' : 'web');
    assert.equal(view.show().bridge.onAddDestination(null, preview), true);
    const editor = view.show().inlineAccount;
    view.verifyAfterAccountSave(async () => {
      if (interruption === 'background') view.background();
      else view.rotateAccess(interruption === 'different-account' ? 'some-other-account' : undefined);
    });
    await editor.onSaved('saved-account');
    const state = view.show();
    assert.equal(state.inlineAccount, undefined);
    assert.equal(state.bridgeActions, undefined);
    assert.deepEqual(view.requests, []);
  }
});

function selectBridgeDestination(view, destination) {
  view.show().accountPicker.onSelect(destination);
  view.show().singleAccount.onPress();
  return view.show();
}

const linkedSimplefinMatch = { ...account, id: 'linked-checking', name: 'Linked checking', is_manual: false, plaid_item_id: 'linked' };

test('SimpleFIN checks only selected lines and asks again when the selection changes', async () => {
  const alternate = { ...account, id: 'alternate', name: 'Another manual account' };
  const view = workflow([account, linkedSimplefinMatch, alternate], statement, { width: 320, fontScale: 1.4 });
  view.trackSimplefinMatches();
  const source = { ...bridgeAccount('Coffee'), transactions: ['Coffee', 'Books', 'Travel', 'Games'].map((description) =>
    bridgeAccount(description).transactions[0]) };
  const reads = [];
  view.backend.simplefinMatches = async (_client, input) => {
    const lines = input.rows.map(({ line }) => line);
    reads.push(lines);
    return [{ accountId: linkedSimplefinMatch.id, lines }];
  };
  view.show().bridge.onChoose(source, { accounts: [source] });
  selectBridgeDestination(view, account).button('Preview import').onPress();
  const { input } = view.requests.at(-1);
  const [ready, possible, exact, pending] = input.rows;
  await view.complete({ plan: { toImport: [ready], possibleMatches: [possible], duplicates: [exact],
    pendingMatches: [pending], rows: input.rows }, imported: 0, changed: false });

  const checking = view.show();
  assert.match(checking.text, /Checking for matches in your other accounts/);
  assert.equal(checking.preview?.activityAction ?? null, null, 'leaving a live SimpleFIN preview would clear it');
  assert.equal(checking.button('Import 1 transaction').disabled, true);
  await view.runSimplefinMatchCheck();
  const first = view.show();
  assert.match(first.text, /Linked checking · 1 match/);
  assert.equal(first.matchDisclosure('Linked checking')['aria-expanded'], false);
  first.matchDisclosure('Linked checking').onPress();
  const expanded = view.show();
  assert.equal(expanded.matchDisclosure('Linked checking')['aria-expanded'], true);
  assert.match(expanded.matchText, /Coffee Line 2 · 2026-12-12 USD -1\.49/);
  assert.doesNotMatch(expanded.matchText, /Books|Travel|Games/);
  assert.equal(first.simplefinMatches['aria-checked'], false);
  first.button('Import 1 transaction').onPress();
  assert.equal(view.requests.length, 1);
  first.simplefinMatches.onPress();
  const beforeRefresh = view.show();
  view.accountRead.isFetching = true;
  assert.equal(view.show().simplefinMatches, undefined);
  assert.equal(view.show().matchText, '');
  beforeRefresh.button('Import 1 transaction').onPress();
  assert.equal(view.requests.length, 1);
  view.accountRead.isFetching = false;
  const refreshed = view.show();
  assert.equal(refreshed.matchDisclosure('Linked checking')['aria-expanded'], false);
  assert.equal(refreshed.simplefinMatches['aria-checked'], false);
  refreshed.simplefinMatches.onPress();
  const approved = view.show();
  assert.equal(approved.button('Import 1 transaction').disabled, false);

  approved.preview.onOverride(possible.line);
  approved.button('Import 1 transaction').onPress();
  assert.equal(view.requests.length, 1);
  view.show();
  await view.runSimplefinMatchCheck();
  const second = view.show();
  assert.match(second.text, /Linked checking · 2 matches/);
  assert.equal(second.matchDisclosure('Linked checking')['aria-expanded'], false);
  second.matchDisclosure('Linked checking').onPress();
  assert.match(view.show().matchText, /Coffee .*Books Line 3 · 2026-12-12 USD -1\.49/);
  assert.doesNotMatch(view.show().matchText, /Travel|Games/);
  assert.equal(second.simplefinMatches['aria-checked'], false);
  assert.equal(second.button('Import 2 transactions').disabled, true);
  assert.deepEqual(reads, [[ready.line], [ready.line, possible.line]]);

  second.accountPicker.onSelect(alternate);
  assert.equal(view.show().simplefinMatches, undefined);
  assert.equal(view.show().preview, undefined);
});

test('SimpleFIN pages matching accounts and masked selected rows without changing the import approval', async () => {
  const matching = Array.from({ length: 9 }, (_, index) => ({
    ...linkedSimplefinMatch, id: `matched-${index}`, name: `Fixture match account ${index + 1}`,
  }));
  matching[1].name = 'Fixture bank 1111 2222 3333 3456';
  matching[2].name = 'Fixture bank 9999 8888 7777 3456';
  matching[2].type = 'credit';
  const view = workflow([account, ...matching], statement, { width: 320, fontScale: 1.4 });
  view.trackSimplefinMatches();
  const source = { ...bridgeAccount('Coffee'), transactions: Array.from({ length: 10 }, (_, index) => ({
    date: '2026-12-12', amountCents: index === 9 ? 215 : -149,
    description: index === 0 ? 'Fixture charge 1234 5678 9012 3456' : `Fixture receipt ${index + 1}`,
  })) };
  view.backend.simplefinMatches = async (_client, input) => matching.map(({ id }, index) => ({
    accountId: id, lines: index === 0 ? input.rows.map(({ line }) => line) : [input.rows.at(-1).line],
    description: 'Raw ledger text from outside the preview',
  }));
  view.backend.import = (_client, input, approval) => simplefinApprovalResult(input, approval);
  view.show().bridge.onChoose(source, { accounts: [source] });
  selectBridgeDestination(view, account);
  view.show().control('full-text').onChange('full-text');
  view.show().button('Preview import').onPress();
  await view.runRequest();
  view.show();
  await view.runSimplefinMatchCheck();

  const collapsed = view.show();
  assert.doesNotMatch(collapsed.text, /Saved rules can fill/);
  assert.match(collapsed.matchText, /1–8 of 9 matching accounts/);
  assert.doesNotMatch(collapsed.matchText, /Fixture charge|Fixture receipt|Fixture match account 9/);
  assert.doesNotMatch(collapsed.matchText, /1111 2222 3333|9999 8888 7777/);
  for (const type of ['Cash account', 'Credit card']) {
    const summary = `Fixture bank •••• 3456 · ${type} · 1 match`;
    assert.ok(collapsed.matchText.includes(summary));
    assert.equal(collapsed.matchDisclosure(summary).accessibilityLabel, `Review matching rows for ${summary}`);
  }
  collapsed.matchDisclosure('Fixture match account 1 ·').onPress();
  const first = view.show();
  assert.match(first.matchText, /Fixture charge •••• 3456 Line 2 · 2026-12-12 USD -1\.49/);
  assert.match(first.matchText, /1–8 of 10 matching rows/);
  assert.doesNotMatch(first.matchText, /Fixture receipt 9|1234 5678 9012|Raw ledger text/);
  assert.equal(first.matchPageButton('Previous matching rows').disabled, true);
  first.matchPageButton('Next matching rows').onPress();

  const second = view.show();
  assert.match(second.matchText, /Fixture receipt 9 Line 10 · 2026-12-12 USD -1\.49/);
  assert.match(second.matchText, /Fixture receipt 10 Line 11 · 2026-12-12 USD \+2\.15/);
  assert.match(second.matchText, /9–10 of 10 matching rows/);
  assert.doesNotMatch(second.matchText, /Fixture charge|Fixture receipt 8/);
  assert.equal(second.matchPageButton('Next matching rows').disabled, true);
  second.matchPageButton('Next matching accounts').onPress();

  const lastAccount = view.show();
  assert.match(lastAccount.matchText, /9 of 9 matching accounts/);
  assert.doesNotMatch(lastAccount.matchText, /Fixture receipt|Fixture match account 1/);
  lastAccount.matchDisclosure('Fixture match account 9').onPress();
  const lastExpanded = view.show();
  assert.match(lastExpanded.matchText, /Fixture receipt 10 Line 11 · 2026-12-12 USD \+2\.15/);
  assert.doesNotMatch(lastExpanded.matchText, /Fixture receipt 9|Fixture charge/);
  assert.equal(lastExpanded.simplefinMatches['aria-checked'], false);
  assert.equal(lastExpanded.button('Import 10 transactions').disabled, true);
  assert.equal(view.requests.length, 1);

  view.accountRead.data = view.accountRead.data.map((row) => row.id === matching[8].id
    ? { ...row, name: 'Replacement checking 5555 6666 7777 8888' } : row);
  const renamed = view.show();
  assert.match(renamed.matchText, /1–8 of 9 matching accounts/);
  assert.doesNotMatch(renamed.matchText, /Fixture receipt 10|Fixture match account 9/);
  renamed.matchPageButton('Next matching accounts').onPress();
  const updated = view.show();
  assert.match(updated.matchText, /Replacement checking •••• 8888 · 1 match/);
  assert.doesNotMatch(updated.matchText, /5555 6666 7777|Fixture match account 9/);
  assert.equal(updated.matchDisclosure('Replacement checking')['aria-expanded'], false);

  view.accountRead.data = view.accountRead.data.map((row) => row.id === matching[8].id ? { ...row, is_hidden: true } : row);
  const stale = view.show();
  assert.equal(stale.matchText, '');
  assert.equal(stale.simplefinMatches, undefined);
  assert.match(stale.error.message, /Could not check for matches/);
});

test('SimpleFIN rejects a cross-account result containing a line outside the selected review', async () => {
  const view = workflow([account, linkedSimplefinMatch]);
  view.trackSimplefinMatches();
  const source = { ...bridgeAccount('Coffee'), transactions: [bridgeAccount('Coffee').transactions[0], bridgeAccount('Unselected text').transactions[0]] };
  view.show().bridge.onChoose(source, { accounts: [source] });
  selectBridgeDestination(view, account).button('Preview import').onPress();
  const { rows } = view.requests.at(-1).input;
  await view.complete({ plan: { toImport: [rows[0]], possibleMatches: [rows[1]], duplicates: [], pendingMatches: [], rows },
    imported: 0, changed: false });
  view.backend.simplefinMatches = async () => [{ accountId: linkedSimplefinMatch.id, lines: rows.map(({ line }) => line) }];
  view.show();
  await view.runSimplefinMatchCheck();
  const rejected = view.show();
  assert.equal(rejected.matchText, '');
  assert.equal(rejected.simplefinMatches, undefined);
  assert.match(rejected.error.message, /Could not check for matches/);
  assert.equal(rejected.button('Import 1 transaction').disabled, true);
});

test('SimpleFIN never displays an unverified matching account', async () => {
  const relative = { ...linkedSimplefinMatch, id: 'relative', name: 'Partner checking', owner_user_id: 'partner', visibility: 'family' };
  const view = workflow([account, relative]);
  view.trackSimplefinMatches();
  const source = bridgeAccount('Coffee');
  view.backend.simplefinMatches = async (_client, input) => [{ accountId: relative.id, lines: [input.rows[0].line] }];
  view.backend.import = (_client, input, approval) => simplefinApprovalResult(input, approval);
  view.show().bridge.onChoose(source, { accounts: [source] });
  selectBridgeDestination(view, account).button('Preview import').onPress();
  await view.runRequest();
  view.show();
  await view.runSimplefinMatchCheck();
  const unverified = view.show();
  assert.doesNotMatch(unverified.text, /Partner checking|Possible matches/);
  assert.match(unverified.error.message, /Could not check for matches/);
  assert.equal(unverified.simplefinMatches, undefined);
  unverified.button('Import 1 transaction').onPress();
  assert.equal(view.requests.length, 1);
});

test('SimpleFIN stops before writing if the confirmed matches change or become unavailable', async () => {
  for (const changed of [true, false]) {
    const view = workflow([account, linkedSimplefinMatch]);
    view.trackSimplefinMatches();
    const source = bridgeAccount('Coffee');
    let writes = 0;
    view.backend.import = (_client, input, approval) => {
      if (approval) writes++;
      return simplefinApprovalResult(input, approval);
    };
    view.backend.simplefinMatches = async (_client, input) => [{ accountId: linkedSimplefinMatch.id, lines: [input.rows[0].line] }];
    view.show().bridge.onChoose(source, { accounts: [source] });
    selectBridgeDestination(view, account).button('Preview import').onPress();
    await view.runRequest();
    view.show();
    await view.runSimplefinMatchCheck();
    view.show().simplefinMatches.onPress();
    const confirm = view.show().button('Import 1 transaction');
    view.backend.simplefinMatches = async () => {
      if (changed) return [];
      throw new Error('Could not read bank data');
    };
    confirm.onPress();
    await view.runRequest();
    assert.equal(writes, 0);
    const recovery = view.show();
    assert.match(recovery.error.message, changed ? /matches.*changed.*No import started/ : /Could not check for matches.*No import started/);
    assert.equal(recovery.button('Check for imported rows'), undefined);
    assert.ok(recovery.button('Retry preview'));
    confirm.onPress();
    assert.equal(view.requests.length, 2);
  }
});

test('SimpleFIN requires another review when a remote rename changes the confirmed account labels', async () => {
  for (const renameMatch of [true, false]) {
    const card = { ...linkedSimplefinMatch, id: 'linked-card', name: 'Travel card', type: 'credit' };
    const accounts = [account, linkedSimplefinMatch, card];
    const view = workflow(accounts);
    view.trackSimplefinMatches();
    const source = bridgeAccount('Coffee');
    const writes = [];
    let liveAccounts = accounts;
    let accountReads = 0;
    view.backend.accountList = async (_client, signal) => {
      assert.equal(signal.aborted, false);
      accountReads++;
      return liveAccounts;
    };
    view.accountRead.refetch = async () => { view.accountRead.data = liveAccounts; };
    view.backend.simplefinMatches = async (_client, input) => [{ accountId: linkedSimplefinMatch.id, lines: [input.rows[0].line] }];
    view.backend.import = (_client, input, approval) => {
      if (approval) writes.push(approval.approved);
      return simplefinApprovalResult(input, approval);
    };
    view.show().bridge.onChoose(source, { accounts: [source] });
    selectBridgeDestination(view, account).button('Preview import').onPress();
    await view.runRequest();
    view.show();
    await view.runSimplefinMatchCheck();
    assert.ok(view.show().matchDisclosure('Linked checking · 1 match'));
    view.show().simplefinMatches.onPress();
    const confirm = view.show().button('Import 1 transaction');

    liveAccounts = renameMatch ? [account, { ...linkedSimplefinMatch, name: 'Renamed checking' }, card]
      : [account, linkedSimplefinMatch, { ...card, name: linkedSimplefinMatch.name }];
    confirm.onPress();
    await view.runRequest();
    assert.deepEqual(writes, []);
    assert.equal(accountReads, 1);
    const recovery = view.show();
    assert.match(recovery.error.message, /matches.*changed.*No import started/);
    assert.equal(recovery.button('Check for imported rows'), undefined);
    confirm.onPress();
    assert.equal(view.requests.length, 2);

    recovery.button('Retry preview').onPress();
    await view.runRequest();
    view.show();
    await view.runSimplefinMatchCheck();
    const reopened = view.show();
    assert.ok(reopened.matchDisclosure(renameMatch ? 'Renamed checking · 1 match' : 'Linked checking · Cash account · 1 match'));
    assert.equal(reopened.simplefinMatches['aria-checked'], false);
    assert.equal(reopened.button('Import 1 transaction').disabled, true);
    reopened.simplefinMatches.onPress();
    view.show().button('Import 1 transaction').onPress();
    await view.runRequest();
    assert.deepEqual(writes, [[view.requests[0].input.rows[0].line]]);
    assert.equal(accountReads, 2);
  }
});

test('SimpleFIN shows both nearby dates and requires a new confirmation when only the other-account date changes', async () => {
  const view = workflow([account, linkedSimplefinMatch]);
  view.trackSimplefinMatches();
  const source = bridgeAccount('Coffee');
  const writes = [];
  let ledgerDate = '2026-12-11';
  view.backend.simplefinMatches = async (_client, { rows: [{ line }] }) => [
    { accountId: linkedSimplefinMatch.id, lines: [line], nearby: [{ line, ledgerDate }] },
  ];
  view.backend.import = (_client, input, approval) => {
    if (approval) writes.push(approval.approved);
    return simplefinApprovalResult(input, approval);
  };

  view.show().bridge.onChoose(source, { accounts: [source] });
  selectBridgeDestination(view, account).button('Preview import').onPress();
  await view.runRequest();
  view.show();
  await view.runSimplefinMatchCheck();
  view.show().matchDisclosure('Linked checking · 1 match').onPress();
  const first = view.show();
  assert.match(first.matchText, /SimpleFIN date 2026-12-12 Other account date 2026-12-11/);
  assert.equal(first.button('Import 1 transaction').disabled, true);
  first.simplefinMatches.onPress();
  const confirm = view.show().button('Import 1 transaction');
  assert.equal(confirm.disabled, false);

  ledgerDate = '2026-12-13';
  confirm.onPress();
  await view.runRequest();
  assert.deepEqual(writes, []);
  const recovery = view.show();
  assert.match(recovery.error.message, /matches.*changed.*No import started/);
  recovery.button('Retry preview').onPress();
  await view.runRequest();
  view.show();
  await view.runSimplefinMatchCheck();
  view.show().matchDisclosure('Linked checking · 1 match').onPress();
  const reopened = view.show();
  assert.match(reopened.matchText, /SimpleFIN date 2026-12-12 Other account date 2026-12-13/);
  assert.equal(reopened.simplefinMatches['aria-checked'], false);
  assert.equal(reopened.button('Import 1 transaction').disabled, true);
  reopened.simplefinMatches.onPress();
  view.show().button('Import 1 transaction').onPress();
  await view.runRequest();
  assert.deepEqual(writes, [[view.requests[0].input.rows[0].line]]);
});

test('SimpleFIN imports the selected lines into the chosen destination when the warning stays the same', async () => {
  const destination = { ...account, is_asset: true, current_balance_cents: 74000 };
  const view = workflow([destination, linkedSimplefinMatch]);
  view.trackSimplefinMatches();
  const source = bridgeAccount('Coffee');
  const writes = [];
  view.backend.import = (_client, input, approval) => {
    if (approval) writes.push({ input, approval });
    return simplefinApprovalResult(input, approval);
  };
  view.backend.simplefinMatches = async (_client, input) => [{ accountId: linkedSimplefinMatch.id, lines: [input.rows[0].line] }];
  view.show().bridge.onChoose(source, { accounts: [source] });
  selectBridgeDestination(view, destination).button('Preview import').onPress();
  await view.runRequest();
  const { input } = view.requests[0];
  view.show();
  await view.runSimplefinMatchCheck();
  view.show().simplefinMatches.onPress();
  view.show().button('Import 1 transaction').onPress();
  await view.runRequest();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].input, input);
  assert.equal(writes[0].input.accountId, account.id);
  assert.deepEqual(writes[0].approval.approved, [input.rows[0].line]);
  const receipt = view.show();
  assert.ok(receipt.button('Review account in Activity'));
  assert.equal(receipt.button('Update balance'), undefined);
});

test('SimpleFIN can recover a saved receipt when the cross-account check is unavailable', async () => {
  const view = workflow([account, linkedSimplefinMatch]);
  const source = bridgeAccount('Coffee');
  view.backend.accountList = async () => assert.fail('An import without cross-account matches should skip the extra account read');
  view.backend.import = (_client, input, approval) => simplefinApprovalResult(input, approval);
  view.show().bridge.onChoose(source, { accounts: [source] });
  selectBridgeDestination(view, account).button('Preview import').onPress();
  await view.runRequest();
  const saved = view.requests.at(-1).input;
  view.backend.import = (_client, input, approval) => {
    if (approval) throw new ImportConnectionError();
    assert.equal(input, saved);
    return { plan: { toImport: [], duplicates: input.rows, possibleMatches: [], pendingMatches: [], rows: input.rows },
      imported: 0, changed: false, statementSaved: true };
  };
  view.show().button('Import 1 transaction').onPress();
  await view.runRequest();
  assert.equal(view.show().error.message, 'Mintea couldn’t confirm the import. The rows may already be in Activity.');
  assert.doesNotMatch(view.show().text, fileCheckNotice);
  view.backend.simplefinMatches = async () => { throw new Error('Cross-account lookup unavailable'); };
  view.show().button('Check for imported rows').onPress();
  await view.runRequest();
  const checked = view.show();
  assert.match(checked.text, /Your selected row was already imported.*This check added no transactions/);
  assert.equal(checked.simplefinMatches, undefined);
  assert.equal(checked.error, undefined);
  assert.equal(view.requests.at(-1).approval, undefined);
});

test('route blur aborts a SimpleFIN cross-account check before an import can start', async () => {
  const view = workflow([account]);
  const source = bridgeAccount('Coffee');
  view.backend.import = (_client, input, approval) => {
    assert.equal(approval, undefined);
    return simplefinApprovalResult(input, approval);
  };
  view.show().bridge.onChoose(source, { accounts: [source] });
  selectBridgeDestination(view, account).button('Preview import').onPress();
  await view.runRequest();
  const started = Promise.withResolvers();
  const held = Promise.withResolvers();
  view.backend.simplefinMatches = (_client, _input, signal) => {
    started.resolve(signal);
    return held.promise;
  };
  view.show().button('Import 1 transaction').onPress();
  const importing = view.runRequest();
  const signal = await started.promise;
  view.blurRoute();
  await importing;
  assert.equal(signal.aborted, true);
  held.resolve([]);
  assert.equal(view.show().bridgeActions, undefined);
  assert.match(view.show().error.message, /cleared for privacy/);
});

test('a second SimpleFIN source needs separate confirmation for a destination used in the same snapshot', async () => {
  const first = bridgeAccount('Coffee');
  const second = bridgeAccount('Books');
  const unused = { ...bridgeAccount('Foreign purchase'), currency: 'EUR' };
  const snapshot = { accounts: [first, unused, second], skippedPendingCount: 0, warnings: [] };
  const alternate = { ...account, id: 'different-checking' };
  const accounts = [account, alternate];
  const view = workflow(accounts);
  view.backend.accounts = async (_client, id) => [id === alternate.id ? alternate : account];
  view.backend.import = async (_client, input, approval) => simplefinApprovalResult(input, approval);
  view.show().bridge.onChoose(first, snapshot);
  selectBridgeDestination(view, account).button('Preview import').onPress();
  await view.runRequest();
  view.show().button('Import 1 transaction').onPress();
  await view.runRequest();

  view.show().bridgeActions.onChange(second);
  view.show().bridgeActions.onChange(first);
  const earlierSource = selectBridgeDestination(view, account);
  assert.equal(earlierSource.sameDestination, undefined);
  assert.equal(earlierSource.button('Preview import').disabled, false);
  earlierSource.accountPicker.onSelect(alternate);
  view.show().singleAccount.onPress();
  view.show().button('Preview import').onPress();
  await view.runRequest();
  view.show().button('Import 1 transaction').onPress();
  await view.runRequest();

  assert.equal(view.show().bridgeActions.onAddDestination({ account: unused, snapshot }), true);
  const foreign = { ...account, id: 'euro-account', currency: 'EUR' };
  view.verifyAfterAccountSave(async () => {
    accounts.push(foreign);
    view.rotateAccess(foreign.id);
  });
  await view.show().inlineAccount.onSaved(foreign.id);
  assert.equal(view.show().bridgeActions.account, unused);

  view.show().bridgeActions.onChange(second);
  view.show().button('Discard changes').onPress();
  view.show();
  const blocked = selectBridgeDestination(view, account);
  assert.match(blocked.section('SimpleFIN preview').detail, /Account 3$/);
  assert.equal(blocked.sameDestination['aria-checked'], false);
  assert.match(blocked.text, /Confirm that the sources belong in the same destination account/);
  assert.equal(blocked.button('Preview import').disabled, true);
  blocked.button('Preview import').onPress();
  assert.equal(view.requests.length, 4);
  blocked.sameDestination.onPress();
  const confirmed = view.show();
  assert.equal(confirmed.sameDestination['aria-checked'], true);
  assert.equal(confirmed.button('Preview import').disabled, false);

  confirmed.accountPicker.onSelect(alternate);
  view.show().singleAccount.onPress();
  const changedDestination = view.show();
  confirmed.sameDestination.onPress();
  assert.equal(view.show().sameDestination['aria-checked'], false);
  assert.equal(changedDestination.button('Preview import').disabled, true);
  changedDestination.sameDestination.onPress();
  view.show().button('Preview import').onPress();
  const { input } = view.requests.at(-1);
  assert.equal(input.accountId, alternate.id);
  assert.deepEqual(input.rows.map(({ description }) => description), ['Books']);
});

test('an unconfirmed SimpleFIN save carries its pairing until privacy clears the snapshot', async () => {
  const first = bridgeAccount('Coffee');
  const second = bridgeAccount('Books');
  const snapshot = { accounts: [first, second], skippedPendingCount: 0, warnings: [] };
  const view = workflow([account], statement, undefined, 'android');
  view.backend.import = async (_client, input, approval) => {
    if (approval) throw new Error('Save response lost');
    return simplefinApprovalResult(input, approval);
  };
  view.show().bridge.onChoose(first, snapshot);
  selectBridgeDestination(view, account).button('Preview import').onPress();
  await view.runRequest();
  view.show().button('Import 1 transaction').onPress();
  await view.runRequest();
  assert.match(view.show().error.message, /Save response lost/);

  view.show().bridgeActions.onChange(second);
  const discard = view.show();
  assert.equal(discard.confirmation.title, 'Discard changes?');
  discard.button('Discard changes').onPress();
  view.show();
  const blocked = selectBridgeDestination(view, account);
  assert.equal(blocked.button('Preview import').disabled, true);
  assert.ok(blocked.sameDestination);

  view.background();
  const restored = view.show();
  assert.match(restored.error.message, /cleared for privacy/);
  const fresh = { ...snapshot, accounts: [bridgeAccount('Coffee'), bridgeAccount('Books')] };
  restored.bridge.onChoose(fresh.accounts[1], fresh);
  const newDestination = selectBridgeDestination(view, account);
  blocked.sameDestination.onPress();
  assert.equal(newDestination.sameDestination, undefined);
  assert.equal(view.show().button('Preview import').disabled, false);
});

test('window blur, route blur and an access cover retire a selected SimpleFIN review', () => {
  for (const interrupt of ['blurWindow', 'blurRoute', 'cover']) {
    const view = workflow([account]);
    const source = bridgeAccount('Private posted transaction');
    const snapshot = { accounts: [source] };
    const choose = view.show().bridge.onChoose;
    choose(source, snapshot);
    const selected = selectBridgeDestination(view, account);
    const preview = selected.button('Preview import');
    assert.equal(preview.disabled, false);
    view[interrupt]();
    preview.onPress();
    view.show();
    const restored = view.show();
    assert.match(restored.error.message, /cleared for privacy/, interrupt);
    assert.equal(restored.bridgeActions, undefined, interrupt);
    assert.ok(restored.bridge, interrupt);
    assert.equal(choose(source, snapshot), false, interrupt);
    assert.deepEqual(view.requests, [], interrupt);
  }
});

test('a SimpleFIN import reply arriving before the access cover cannot restore review or receipt details', async () => {
  const view = workflow([account]);
  const source = bridgeAccount('Private posted transaction');
  view.backend.import = (_client, input, approval) => simplefinApprovalResult(input, approval);
  view.show().bridge.onChoose(source, { accounts: [source] });
  selectBridgeDestination(view, account).button('Preview import').onPress();
  await view.runRequest();
  view.show().button('Import 1 transaction').onPress();
  const pending = Promise.withResolvers();
  const sent = Promise.withResolvers();
  view.backend.import = (_client, input, approval) => {
    sent.resolve(simplefinApprovalResult(input, approval));
    return pending.promise;
  };
  const request = view.runRequest();
  const result = await sent.promise;
  view.setAccessStatus('checking');
  pending.resolve(result);
  await request;
  view.setAccessStatus('ready');
  const restored = view.show();
  assert.match(restored.error.message, /cleared for privacy/);
  assert.equal(restored.bridgeActions, undefined);
  assert.equal(restored.button('Review account in Activity'), undefined);
  assert.ok(restored.bridge);
  const original = view.requests.at(-1).input.bankStatement;
  const reads = [];
  view.backend.checkReceipt = async (_client, ...input) => { reads.push(input); return 1; };
  await restored.button('Check import receipt').onPress();
  assert.equal(reads.length, 1);
  assert.deepEqual(reads[0].slice(0, 2), ['home', original.requestId]);
  assert.equal(reads[0].length, 3);
  assert.equal(reads[0][2] instanceof AbortSignal, true);
  const checked = view.show();
  assert.match(checked.section('SimpleFIN saved 1 transaction').detail, /added no transactions/);
  assert.equal(checked.bridgeActions, undefined);
  assert.equal(checked.preview, undefined);
  assert.doesNotMatch(checked.text, /Private posted transaction/);
  assert.equal(view.requests.length, 2);
});

async function interruptedSimplefinImport(interruption) {
  const view = workflow([account], statement, undefined, interruption === 'background' ? 'android' : 'web');
  const source = bridgeAccount('Private posted transaction');
  view.backend.import = (_client, input, approval) => {
    if (approval) throw new Error('No reply');
    return simplefinApprovalResult(input, approval);
  };
  view.show().bridge.onChoose(source, { accounts: [source] });
  selectBridgeDestination(view, account).button('Preview import').onPress();
  await view.runRequest();
  view.show().button('Import 1 transaction').onPress();
  await view.runRequest();
  assert.equal(view.show().button('Check import receipt'), undefined);
  view[interruption]();
  view.show();
  return view;
}

test('an interrupted SimpleFIN posting can be checked without its preview or another import', async () => {
  for (const interruption of ['blurRoute', 'blurWindow', 'background', 'cover', 'rotateAccess']) {
    const view = await interruptedSimplefinImport(interruption);
    const reads = [];
    view.backend.checkReceipt = async (_client, householdId, requestId) => {
      reads.push([householdId, requestId]);
      if (reads.length === 1) return null;
      if (reads.length === 2) throw new Error('Private diagnostic');
      return 2;
    };
    const check = () => view.show().button('Check import receipt').onPress();
    await check();
    assert.match(view.show().section('Check your last SimpleFIN import').detail, /may still finish.*Activity/i);
    await check();
    assert.match(view.show().section('Check your last SimpleFIN import').detail, /couldn’t check.*Activity/i);
    await check();
    const result = view.show();
    assert.ok(result.section('SimpleFIN saved 2 transactions'), interruption);
    assert.equal(result.bridgeActions, undefined);
    assert.equal(result.preview, undefined);
    assert.equal(view.requests.length, 2);
    assert.deepEqual(reads, Array(3).fill(['home', view.requests.at(-1).input.bankStatement.requestId]));
    view[interruption]();
    view.show();
    assert.equal(view.show().section('SimpleFIN saved 2 transactions'), undefined);
  }
});

test('committed SimpleFIN posting scope changes permanently retire the old receipt handle', async () => {
  for (const boundary of ['household', 'household with revised access', 'verified household before profile load', 'reader', 'session', 'route']) {
    const view = await interruptedSimplefinImport('blurWindow');
    const originalScope = view.sessionScope;
    const check = view.show().button('Check import receipt').onPress;
    const requestId = view.requests.at(-1).input.bankStatement.requestId;
    assert.equal(view.receipt.pendingSimplefinPosting('reader', 'home', originalScope, 'import'), requestId);

    if (boundary === 'verified household before profile load') {
      view.profile.data = undefined;
      view.rotateAccess(undefined, 'other-home');
    } else if (boundary.startsWith('household')) {
      view.profile.data = { ...view.profile.data, household_id: 'other-home' };
      if (boundary === 'household with revised access') view.rotateAccess(undefined, 'other-home');
    } else if (boundary === 'reader') view.replaceReader('other-reader', originalScope);
    else if (boundary === 'session') view.replaceReader('reader');
    else view.setRouteKey('other-import');
    view.show();
    assert.equal(view.show().button('Check import receipt'), undefined, boundary);
    assert.equal(view.receipt.pendingSimplefinPosting('reader', 'home', originalScope, 'import'), null, boundary);

    // Return to exactly the original identity, even when the access revision increased.
    view.profile.data = { ...view.profile.data, id: 'reader', household_id: 'home', timezone: 'America/Los_Angeles' };
    view.replaceReader('reader', originalScope);
    view.setRouteKey('import');
    if (boundary === 'household with revised access' || boundary === 'verified household before profile load') view.rotateAccess();
    view.show();
    assert.equal(view.show().button('Check import receipt'), undefined, boundary);
    let reads = 0;
    view.backend.checkReceipt = async () => { reads++; return 1; };
    await check();
    assert.equal(reads, 0, boundary);

    view.receipt.rememberSimplefinPosting('reader', 'home', originalScope, 'import', 'new-request');
    view.receipt.clearSimplefinPosting(requestId);
    assert.equal(view.receipt.pendingSimplefinPosting('reader', 'home', originalScope, 'import'), 'new-request', boundary);
  }
});

test('speculative receipt reads and a temporary unknown household keep the same SimpleFIN handle', async () => {
  const view = await interruptedSimplefinImport('blurWindow');
  const requestId = view.requests.at(-1).input.bankStatement.requestId;
  const scope = view.sessionScope;
  assert.equal(view.receipt.pendingSimplefinPosting('reader', 'speculative-home', scope, 'import'), null);
  assert.equal(view.receipt.pendingSimplefinPosting('reader', 'home', scope, 'import'), requestId);
  const profile = view.profile.data;
  view.profile.data = undefined;
  assert.equal(view.show().button('Check import receipt'), undefined);
  view.profile.data = profile;
  assert.ok(view.show().button('Check import receipt'));
  assert.equal(view.receipt.pendingSimplefinPosting('reader', 'home', scope, 'import'), requestId);
});

test('late receipt results stay hidden across interruptions, a household change and a new login', async () => {
  for (const interruption of ['blurWindow', 'cover', 'reader', 'household', 'session', 'access']) {
    const view = await interruptedSimplefinImport('blurWindow');
    const delayed = Promise.withResolvers();
    const reads = [];
    view.backend.checkReceipt = (_client, _home, _id, signal) => { reads.push(signal); return delayed.promise; };
    const check = view.show().button('Check import receipt').onPress;
    const waiting = check();
    await check();
    assert.equal(reads.length, 1);
    assert.equal(view.show().button('Check import receipt').disabled, true);
    if (interruption === 'reader' || interruption === 'session') view.replaceReader(interruption === 'reader' ? 'other' : 'reader');
    else if (interruption === 'household') view.profile.data.household_id = 'another';
    else if (interruption === 'access') view.setAccessStatus('checking');
    else view[interruption]();
    view.show();
    view.show();
    assert.equal(reads[0].aborted, true, interruption);
    delayed.resolve(1);
    await waiting;
    const result = view.show();
    assert.equal(result.section('SimpleFIN saved 1 transaction'), undefined);
    if (['reader', 'household', 'session'].includes(interruption)) {
      assert.equal(result.button('Check import receipt'), undefined);
      await check();
      assert.equal(reads.length, 1);
    }
  }
});

test('no posting check appears before an approval can reach the server or after a confirmed save', async () => {
  for (const outcome of ['preflight', 'saved', 'preview']) {
    const view = workflow([account]);
    const source = bridgeAccount('Fictional transaction');
    view.backend.import = (_client, input, approval) => simplefinApprovalResult(input, approval);
    view.show().bridge.onChoose(source, { accounts: [source] });
    selectBridgeDestination(view, account).button('Preview import').onPress();
    await view.runRequest();
    if (outcome !== 'preview') {
      if (outcome === 'preflight') view.backend.accounts = () => [];
      view.show().button('Import 1 transaction').onPress();
      await view.runRequest();
      if (outcome === 'saved') assert.equal(view.show().checkIn, undefined);
    }
    view.blurWindow();
    const result = view.show();
    assert.equal(result.button('Check import receipt'), undefined, outcome);
  }
});

const reviewerFile = {
  name: 'review.csv',
  text: readFileSync(new URL('../docs/store/apple-review-statement.csv', import.meta.url), 'utf8'),
};

test('React Activity reconnects a mounted Android import after the system picker returns while hidden', async (t) => {
  const { root, visibleNodes } = mountDomFixture(t);
  let open;
  // Exercise real React state, insertion and layout effects inside the
  // existing fixture, with in-memory controls instead of native views.
  const view = workflow([account], undefined, undefined, 'android', undefined, (type, props, key) => {
    if (type.name === 'ImportWorkflow') return React.createElement(type, { ...props, key });
    if (type === 'Button' && props.label === 'Choose statement file') open = props.onPress;
    if (type.name === 'SectionHeading' && props.title === 'Statement file') return React.createElement('h2', { key }, props.detail);
    return React.createElement(React.Fragment, { key }, ...[props.children].flat());
  });
  const display = (mode) => React.act(() => root.render(React.createElement(React.Activity, { mode },
    React.createElement(view.Import))));
  const title = () => visibleNodes().find((node) => node.tagName === 'H2')?.textContent;
  const file = Promise.withResolvers();
  view.choose(file.promise);
  await display('visible');
  assert.match(title(), /Download or Export/);
  let result;
  await React.act(() => { result = open(); });
  await React.act(() => { view.changeAppState('background'); view.setAccessStatus('checking'); });
  await display('hidden');
  await React.act(async () => { file.resolve(reviewerFile); await result; });
  assert.equal(title(), undefined);
  assert.deepEqual(view.focus, []);
  await React.act(() => { view.changeAppState('active'); view.setAccessStatus('ready'); });
  await display('visible');
  assert.equal(title(), reviewerFile.name);
  assert.deepEqual(view.focus, ['file']);
  assert.deepEqual(view.requests, []);
});

test('a native statement returned under the access cover reaches review once, with or without a destination', async () => {
  for (const os of ['android', 'ios']) for (const preselect of [false, true]) {
    const view = workflow([account], undefined, undefined, os);
    if (preselect) view.show().accountPicker.onSelect(account);
    const file = Promise.withResolvers();
    view.choose(file.promise);
    const selection = view.show().button('Choose statement file').onPress();
    assert.equal(view.show().button('Choose statement file').loading, true);
    view.changeAppState('background');
    view.setAccessStatus('checking');
    view.cover();
    file.resolve(reviewerFile);
    await selection;
    assert.deepEqual(view.focus, []);
    view.changeAppState('active');
    view.setAccessStatus('ready');
    view.show();
    const result = view.show();
    assert.equal(result.section('Statement file').detail, reviewerFile.name, os);
    assert.equal(result.accountPicker.selectedId, preselect ? account.id : null);
    assert.equal(result.button('Preview import'), undefined);
    assert.deepEqual(view.focus, ['file']);
    view.cover();
    view.show();
    assert.deepEqual(view.focus, ['file']);
    assert.deepEqual(view.requests, []);
    if (!preselect) view.show().accountPicker.onSelect(account);
    view.show().singleAccount.onPress();
    view.show().control('positive-inflow').onChange('positive-inflow');
    view.show().button('Preview import').onPress();
    assert.deepEqual(view.requests[0].input.rows.map((row) => row.amountCents), [-1875, -425]);
    assert.equal(view.requests[0].approval, undefined);
  }
});

test('a native statement waits for foreground and verified access in either order', async () => {
  for (const first of ['foreground', 'access', 'rechecking']) {
    const view = workflow([account], undefined, undefined, 'android');
    const file = Promise.withResolvers();
    view.choose(file.promise);
    const selection = view.show().button('Choose statement file').onPress();
    view.changeAppState('background');
    view.setAccessStatus('checking');
    if (first === 'foreground') view.changeAppState('active');
    else view.setAccessStatus('ready');
    file.resolve(reviewerFile);
    await selection;
    view.show();
    assert.deepEqual(view.focus, []);
    if (first === 'rechecking') {
      // The external store can change before React commits its new status.
      view.setAccessStatus('checking');
      view.changeAppState('active');
      view.show();
      assert.deepEqual(view.focus, []);
    }
    view.setAccessStatus('ready');
    view.changeAppState('active');
    view.show();
    assert.equal(view.show().section('Statement file').detail, reviewerFile.name, first);
    assert.deepEqual(view.focus, ['file']);
    assert.deepEqual(view.requests, []);
  }
});

test('a native statement returned to an unverifiable household is discarded before review', async () => {
  for (const change of ['profile', 'foreign account']) {
    const view = workflow([account], undefined, undefined, 'android');
    view.choose(reviewerFile);
    const selection = view.show().button('Choose statement file').onPress();
    view.cover();
    await selection;
    if (change === 'profile') view.profile.isPaused = true;
    else view.accountRead.data = [{ ...account, household_id: 'other' }];
    assert.equal(view.show().button('Choose statement file').disabled, true);
    view.profile.isPaused = false;
    view.accountRead.data = [account];
    view.show();
    assert.equal(view.show().button('Choose statement file')?.loading, false, change);
    assert.deepEqual(view.focus, [], change);
    assert.deepEqual(view.requests, [], change);
  }
});

test('a native statement return cannot cross login, household, access, route or destination changes', async () => {
  for (const change of ['session', 'reader', 'household', 'revision', 'route', 'focus', 'destination']) {
    const view = workflow([account], undefined, undefined, 'android');
    view.show().accountPicker.onSelect(account);
    const file = Promise.withResolvers();
    view.choose(file.promise);
    const selection = view.show().button('Choose statement file').onPress();
    view.cover();
    file.resolve(reviewerFile);
    await selection;
    if (change === 'session') view.replaceReader('reader');
    if (change === 'reader') view.replaceReader('someone-else');
    if (change === 'household') view.profile.data.household_id = 'someone-else';
    if (change === 'revision') view.rotateAccess();
    if (change === 'route') view.setRouteKey('new-import');
    if (change === 'focus') view.setFocused(false);
    if (change === 'destination') view.accountRead.data = [{ ...account, name: 'Changed' }];
    view.show();
    view.setFocused(true);
    view.accountRead.data = [account];
    view.show();
    const next = view.show();
    assert.ok(next.button('Choose statement file'), change);
    assert.deepEqual(view.focus, [], change);
    assert.deepEqual(view.requests, [], change);
  }
});

test('a late native statement result cannot interrupt a later pick after a route or access change', async () => {
  for (const change of ['focus', 'access', 'session']) {
    const view = workflow([account], undefined, undefined, 'android');
    const first = Promise.withResolvers();
    const second = Promise.withResolvers();
    view.choose(first.promise);
    const original = view.show().button('Choose statement file').onPress();
    view.show();
    view.cover();
    if (change === 'focus') view.setFocused(false);
    if (change === 'access') view.rotateAccess();
    if (change === 'session') view.replaceReader('reader');
    view.show();
    view.setFocused(true);
    view.choose(second.promise);
    const replacement = view.show().button('Choose statement file').onPress();
    first.resolve({ name: 'earlier.csv', text: statement });
    await original;
    assert.equal(view.show().button('Choose statement file').loading, true, change);
    assert.deepEqual(view.focus, []);
    second.resolve(reviewerFile);
    await replacement;
    assert.equal(view.show().section('Statement file').detail, reviewerFile.name);
    assert.deepEqual(view.focus, ['file']);
    assert.deepEqual(view.requests, []);
  }
});

test('a native statement keeps header confirmation and malformed file feedback after a device lock cover', async () => {
  const view = workflow([account], undefined, undefined, 'android');
  for (const text of ['Date,Description,Amount', bankLetterhead]) {
    view.choose({ name: 'new.csv', text });
    const selection = view.show().button('Choose statement file').onPress();
    view.cover();
    await selection;
    view.show();
    const resumed = view.show();
    if (text === bankLetterhead) {
      assert.equal(resumed.error, undefined);
      assert.doesNotMatch(resumed.text, /Private account|123456789/);
      resumed.button('Use line 4 as the header').onPress();
      assert.equal(view.show().section('Statement file').detail, 'new.csv');
    } else {
      assert.match(resumed.error.message, /header and at least one transaction/);
      assert.equal(resumed.button('Choose statement file').loading, false);
    }
  }
  assert.deepEqual(view.focus, ['response', 'header', 'file']);
  assert.deepEqual(view.requests, []);
});

test('a native statement cancel or read failure under cover releases the picker without replacing a draft', async () => {
  for (const canceled of [true, false]) {
    const view = workflow([account], undefined, undefined, 'android');
    await view.show().button('Choose statement file').onPress();
    view.show().accountPicker.onSelect(account);
    view.show().control('mdy').onChange('mdy');
    view.show().control('positive-inflow').onChange('positive-inflow');
    view.show().button('Preview import').onPress();
    const rows = view.requests[0].input.rows;
    await view.complete({ plan: { toImport: rows, duplicates: [], possibleMatches: [], pendingMatches: [], rows },
      imported: 0, changed: false });
    const file = Promise.withResolvers();
    view.choose(file.promise);
    const selection = view.show().button('Choose another file').onPress();
    view.cover();
    if (canceled) file.resolve(null);
    else file.reject(new Error('Could not read the selected CSV file.'));
    await selection;
    view.show();
    const returned = view.show();
    assert.equal(returned.section('Statement file').detail, 'travel.csv');
    assert.equal(returned.button('Choose another file').loading, false);
    if (canceled) {
      assert.equal(returned.error, undefined);
      assert.equal(returned.button('Import 2 transactions').disabled, false);
      assert.equal(view.focus.at(-1), 'picker');
    } else {
      assert.match(returned.error.message, /Could not read.*previous file is still selected/);
      assert.equal(returned.button('Import 2 transactions'), undefined);
      assert.equal(view.focus.at(-1), 'response');
    }
    view.choose(reviewerFile);
    const replacement = returned.button('Choose another file').onPress();
    view.cover();
    await replacement;
    view.show();
    assert.equal(view.show().confirmation.title, 'Discard changes?');
    view.show().button('Keep editing').onPress();
    assert.equal(view.show().section('Statement file').detail, 'travel.csv');
    assert.equal(view.requests.length, 1);
  }
});

test('browser blur during the ordinary statement picker preserves the chosen file', async () => {
  const view = workflow([account]);
  const file = Promise.withResolvers();
  view.choose(file.promise);
  const selection = view.show().button('Choose statement file').onPress();
  view.blurWindow();
  file.resolve({ name: 'local.csv', text: statement });
  await selection;
  assert.equal(view.show().section('Statement file').detail, 'local.csv');
  assert.deepEqual(view.requests, []);
});

const walletCsv = [
  'Transaction Date,Clearing Date,Description,Merchant,Category,Type,Amount (USD),Purchased By',
  '12/15/2026,12/16/2026,SAMPLE TEA,"Unused\nmerchant",Shopping,Purchase,18.75,Hidden Purchaser',
  '12/17/2026,12/19/2026,SAMPLE RETURN,Tea,Shopping,Refund,-3.50,Hidden Purchaser',
  '12/18/2026,12/20/2026,CARD PAYMENT,Ignored,Unknown,Payment,-24.00,Hidden Purchaser',
].join('\r\n');

test('Apple Card reviews the signed totals, visibility and original line numbers before any match request', async () => {
  const card = { ...account, id: 'private-card', type: 'credit' };
  const other = { ...card, id: 'other', visibility: 'family', owner_user_id: 'sibling' };
  const shared = { ...card, id: 'shared', visibility: 'family', is_manual: false, plaid_item_id: 'item' };
  const cad = { ...card, id: 'wrong-currency', currency: 'CAD' };
  for (const platform of ['web', 'ios', 'android']) {
    const view = workflow([account, card, other, shared, cad], walletCsv, { width: 320, fontScale: 1.4 }, platform);
    view.choose({ name: 'Hidden Purchaser.csv', text: walletCsv });
    await view.show().button('Choose statement file').onPress();
    const review = view.show();
    assert.equal(review.section('Statement file').detail, 'Apple Card · USD credit card');
    assert.equal(review.columnMapping, undefined);
    assert.equal(review.control('positive-outflow'), undefined);
    assert.equal(review.singleAccount.disabled, true);
    assert.deepEqual(review.accountPicker.accounts, [card, shared]);
    for (const invalid of [other, cad, account]) review.accountPicker.onSelect(invalid);
    assert.equal(view.show().accountPicker.selectedId, null);
    assert.doesNotMatch(review.text, /Hidden Purchaser|Unused|Shopping/);
    assert.match(review.cardReviewText, /Purchases · 1USD -18.75.*Refunds and credits · 1USD \+3.50.*Payments · 1USD \+24.00/);
    assert.deepEqual([...review.cardReview.paymentLines], [5]);
    assert.deepEqual([...review.cardReview.refundLines], [4]);
    review.accountPicker.onSelect(card);
    assert.match(view.show().text, /Only you can see transactions in this private account/);
    assert.doesNotMatch(view.show().text, /If this card still gets bank updates/);
    assert.equal(view.show().appleRow(2)['aria-checked'], true);
    assert.match(view.show().appleRowsHelp, /Uncheck any transactions you want to skip/);
    view.show().singleAccount.onPress();
    view.show().accountPicker.onSelect(shared);
    assert.equal(view.show().singleAccount['aria-checked'], false);
    assert.match(view.show().text, /Family members.*will see the transactions you import/);
    assert.match(view.show().text, /A later sync can add a second copy of a purchase, refund or payment/);
    assert.match(view.show().text, /I checked the card, selected rows and who can see them/);
    assert.match(view.show().appleRowsHelp, /Uncheck any transactions the bank may still send/);
    assert.equal(view.show().appleRow(2)['aria-checked'], true);
    view.show().singleAccount.onPress();
    assert.equal(view.requests.length, 0);
    const confirmed = view.show();
    assert.match(confirmed.text, filePreviewNotice);
    assert.match(confirmed.previewText(), /Purchase.*Refund or credit.*Card payment/s);
    assert.match(confirmed.previewText(), /2026-12-16\s+· Line\s+2\s+· Transaction date 2026-12-15/);
    assert.match(confirmed.text, /payments count as transfers and stay out of income.*link each payment.*bank withdrawal/);
    assert.match(confirmed.text, /Refunds and credits reduce spending/);
    confirmed.button('Preview import').onPress();
    const { input, approval } = view.requests.at(-1);
    assert.equal(approval, undefined);
    assert.equal(input.bankStatement.format, 'apple-card');
    assert.equal(input.bankStatement.destination.visibility, 'family');
    assert.equal(input.bankStatement.readerId, 'reader');
    assert.equal(input.accountId, shared.id);
    assert.doesNotMatch(JSON.stringify(input), /Hidden Purchaser|Ignored|Unused|Shopping|paymentLines|refundLines|transactionDates/);
    assert.deepEqual(input.rows.map(({ line, date, transactionDate, amountCents, transferCandidate }) => [line, date, transactionDate, amountCents, transferCandidate]),
      [[2, '2026-12-16', '2026-12-15', -1875, undefined], [4, '2026-12-19', '2026-12-17', 350, undefined],
        [5, '2026-12-20', '2026-12-18', 2400, true]]);
    const [purchase, refund, payment] = input.rows;
    await view.complete({ plan: { toImport: [refund, payment], duplicates: [purchase], possibleMatches: [], pendingMatches: [], rows: input.rows },
      imported: 0, changed: false });
    view.show().button('Import 2 transactions').onPress();
    assert.deepEqual(view.requests.at(-1).approval.approved, [4, 5]);
    assert.equal(view.requests.at(-1).input.bankStatement.requestId, input.bankStatement.requestId);
    await view.complete({ plan: { toImport: [refund, payment], duplicates: [purchase], possibleMatches: [], pendingMatches: [], rows: input.rows },
      imported: 2, changed: false, statementSaved: true });
    assert.equal(view.show().checkIn?.purpose, 'statement', platform);
  }
});

test('Apple Card rejects unexpected signs without disclosing fields and clears confirmation when sharing changes', async () => {
  const card = { ...account, id: 'private-card', type: 'credit' };
  const view = workflow([card], walletCsv);
  view.choose({ name: 'Hidden Purchaser.csv', text: walletCsv.replace('Payment,-24.00', 'Payment,24.00') });
  await view.show().button('Choose statement file').onPress();
  assert.match(view.show().error.message, /Apple Card transaction 3.*sign/);
  assert.doesNotMatch(view.show().error.message, /Hidden Purchaser|24.00/);
  view.choose({ name: 'Hidden Purchaser.csv', text: walletCsv });
  await view.show().button('Choose statement file').onPress();
  view.show().accountPicker.onSelect(card);
  view.show().singleAccount.onPress();
  assert.equal(view.show().button('Preview import').disabled, false);
  view.accountRead.data = [{ ...card, visibility: 'family' }];
  assert.equal(view.show().singleAccount.disabled, true);
  view.accountRead.data = [card];
  assert.equal(view.show().singleAccount['aria-checked'], false);
  assert.equal(view.requests.length, 0);
});

const linkedWallet = { ...account, id: 'linked-apple-card', type: 'credit', is_manual: false,
  plaid_item_id: 'plaid-item', plaid_account_id: 'plaid-card' };

test('manual Apple Card owners can skip a payment and recover the same reviewed rows after a lost reply', async () => {
  const manual = { ...account, id: 'manual-apple-card', type: 'credit', plaid_item_id: null, plaid_account_id: null };
  const view = workflow([manual, linkedWallet], walletCsv, { width: 320, fontScale: 1.4 }, 'android');
  view.choose({ name: 'wallet.csv', text: walletCsv });
  await view.show().button('Choose statement file').onPress();
  view.show().accountPicker.onSelect(manual);
  const first = view.show();
  assert.doesNotMatch(first.text, /If this card still gets bank updates|A later sync can add a second copy/);
  assert.match(first.appleRowsHelp, /Uncheck any transactions you want to skip/);
  assert.match(first.appleRow(5).accessibilityLabel, /CARD PAYMENT.*Cleared 2026-12-20.*Transaction date 2026-12-18.*\+24\.00 USD/);
  first.appleRow(5).onPress();
  assert.match(view.show().appleRowsText, /Kept · 2 rows USD 3\.50 in · USD 18\.75 out.*Skipped · 1 row USD 24\.00 in · USD 0\.00 out/);
  const familyCard = { ...manual, visibility: 'family' };
  view.accountRead.data = [familyCard, linkedWallet];
  assert.equal(view.show().appleRow(5), undefined);
  view.show().accountPicker.onSelect(linkedWallet);
  assert.equal(view.show().appleRow(5)['aria-checked'], true);
  assert.match(view.show().appleRowsHelp, /Uncheck any transactions the bank may still send/);
  view.show().accountPicker.onSelect(familyCard);
  assert.equal(view.show().appleRow(5)['aria-checked'], true);
  assert.equal(view.show().singleAccount['aria-checked'], false);
  assert.match(view.show().text, /Family members with access to this card will see/);
  view.show().appleRow(5).onPress();
  assert.equal(view.show().button('Preview import'), undefined);
  view.show().singleAccount.onPress();
  view.show().button('Preview import').onPress();
  const { input } = view.requests.at(-1);
  assert.equal(input.accountId, manual.id);
  assert.equal(input.bankStatement.destination.visibility, 'family');
  assert.equal(input.bankStatement.destination.is_manual, true);
  assert.deepEqual(input.rows.map(({ line, date, transactionDate, amountCents }) => [line, date, transactionDate, amountCents]),
    [[2, '2026-12-16', '2026-12-15', -1875], [4, '2026-12-19', '2026-12-17', 350]]);
  const [purchase, refund] = input.rows;
  const plan = { rows: input.rows, toImport: [refund], duplicates: [purchase], possibleMatches: [], pendingMatches: [] };
  await view.complete({ plan, imported: 0, changed: false });
  const reviewed = view.show();
  reviewed.button('Import 1 transaction').onPress();
  assert.deepEqual(view.requests.at(-1).approval.approved, [4]);
  view.backend.accounts = async () => [familyCard, linkedWallet];
  view.backend.import = async () => { throw new Error('Reply lost'); };
  await view.runRequest();
  reviewed.appleRow(5).onPress();
  const lost = view.show();
  assert.equal(lost.appleRow(5).disabled, true);
  assert.equal(lost.appleRow(5)['aria-checked'], false);
  assert.match(lost.appleRowsHelp, /This statement’s receipt uses the selected rows/);
  lost.button('Check for imported rows').onPress();
  assert.deepEqual(view.requests.at(-1).input, input);
  assert.equal(view.requests.at(-1).approval, undefined);
});

async function selectLinkedWallet(view, text = walletCsv) {
  view.choose({ name: 'wallet.csv', text });
  await view.show().button('Choose statement file').onPress();
  view.show().accountPicker.onSelect(linkedWallet);
}

test('linked Apple Card rows can be skipped and restored before a fresh match review', async () => {
  const view = workflow([linkedWallet], walletCsv, { width: 320, fontScale: 1.4 });
  await selectLinkedWallet(view);
  const first = view.show();
  assert.match(first.appleRowsText, /Kept · 3 rows USD 27\.50 in · USD 18\.75 out/);
  assert.match(first.appleRowsText, /Skipped · 0 rows USD 0\.00 in · USD 0\.00 out/);
  assert.doesNotMatch(first.appleRowsText, /Hidden Purchaser|Unused|Shopping/);
  first.singleAccount.onPress();
  view.show().button('Preview import').onPress();
  const initial = view.requests.at(-1).input;
  const [purchase, refund, payment] = initial.rows;
  await view.complete({ plan: { rows: initial.rows, toImport: [payment], duplicates: [], possibleMatches: [purchase, refund], pendingMatches: [] },
    imported: 0, changed: false });
  view.show().preview.onOverride(purchase.line);
  view.show().preview.onOverride(refund.line);
  const reviewed = view.show();
  const staleSave = reviewed.button('Import 3 transactions');
  reviewed.appleRow(refund.line).onPress();
  staleSave.onPress();
  assert.equal(view.requests.length, 1);
  const skipped = view.show();
  assert.equal(skipped.singleAccount['aria-checked'], false);
  assert.equal(skipped.appleRow(refund.line)['aria-checked'], false);
  assert.match(skipped.appleRowsText, /Kept · 2 rows USD 24\.00 in · USD 18\.75 out/);
  assert.match(skipped.appleRowsText, /Skipped · 1 row USD 3\.50 in · USD 0\.00 out/);
  skipped.singleAccount.onPress();
  view.show().button('Preview import').onPress();
  const filtered = view.requests.at(-1).input;
  assert.deepEqual(filtered.rows, [purchase, payment]);
  assert.notEqual(filtered.bankStatement.requestId, initial.bankStatement.requestId);
  assert.equal(filtered.bankStatement.previousRequestId, undefined);
  assert.deepEqual(filtered.rows.map(({ line, date, transactionDate, transferCandidate }) => [line, date, transactionDate, transferCandidate]),
    [[2, '2026-12-16', '2026-12-15', undefined], [5, '2026-12-20', '2026-12-18', true]]);
  await view.complete({ plan: { rows: filtered.rows, toImport: [payment], duplicates: [], possibleMatches: [purchase], pendingMatches: [] },
    imported: 0, changed: false });
  reviewed.preview.onOverride(refund.line);
  assert.deepEqual(view.show().preview.overrides, []);
  assert.equal(view.show().preview.approvedRows.length, 1);
  view.show().appleRow(refund.line).onPress();
  assert.equal(view.show().appleRow(refund.line)['aria-checked'], true);
  assert.equal(view.show().singleAccount['aria-checked'], false);
  view.show().singleAccount.onPress();
  view.show().button('Preview import').onPress();
  assert.deepEqual(view.requests.at(-1).input.rows, initial.rows);
  assert.notEqual(view.requests.at(-1).input.bankStatement.requestId, initial.bankStatement.requestId);
});

test('linked Apple Card checks block an empty selection and retire old replies when the destination changes', async () => {
  const view = workflow([linkedWallet]);
  await selectLinkedWallet(view);
  for (const line of [2, 4, 5]) view.show().appleRow(line).onPress();
  assert.match(view.show().appleRowsText, /Keep at least one row/);
  view.show().singleAccount.onPress();
  const empty = view.show().button('Preview import');
  assert.equal(empty.disabled, true);
  empty.onPress();
  assert.deepEqual(view.requests, []);
  view.show().appleRow(5).onPress();
  view.show().singleAccount.onPress();
  view.show().button('Preview import').onPress();
  const old = view.requests.at(-1).input;
  assert.deepEqual(old.rows.map(({ line }) => line), [5]);
  const familyCard = { ...linkedWallet, visibility: 'family' };
  view.accountRead.data = [familyCard];
  assert.equal(view.show().appleRow(2), undefined);
  await view.complete({ plan: { rows: old.rows, toImport: old.rows, duplicates: [], possibleMatches: [], pendingMatches: [] },
    imported: 0, changed: false });
  view.show().accountPicker.onSelect(familyCard);
  assert.equal(view.show().singleAccount['aria-checked'], false);
  assert.equal(view.show().appleRow(2)['aria-checked'], true);
  assert.equal(view.show().button('Import 1 transaction'), undefined);
  view.show().singleAccount.onPress();
  view.show().button('Preview import').onPress();
  assert.equal(view.requests.at(-1).input.bankStatement.destination.visibility, 'family');
  assert.deepEqual(view.requests.at(-1).input.rows.map(({ line }) => line), [2, 4, 5]);
});

test('linked Apple Card keeps a filtered statement immutable through lost replies and receipt continuation', async () => {
  const alternate = { ...linkedWallet, id: 'alternate-card' };
  const view = workflow([linkedWallet, alternate]);
  await selectLinkedWallet(view);
  assert.match(view.show().text, /If this card still gets bank updates, refresh it before importing/);
  view.show().appleRow(4).onPress();
  view.show().singleAccount.onPress();
  view.show().button('Preview import').onPress();
  const { input } = view.requests.at(-1);
  const [purchase, payment] = input.rows;
  const plan = { rows: input.rows, toImport: [payment], duplicates: [], possibleMatches: [purchase], pendingMatches: [] };
  await view.complete({ plan, imported: 0, changed: false });
  const previous = view.show();
  previous.button('Import 1 transaction').onPress();
  assert.deepEqual(view.requests.at(-1).input, input);
  assert.deepEqual(view.requests.at(-1).approval, { approved: [5], reviewedPossible: [2], reviewedPending: [], overrides: [] });
  view.backend.import = async () => { throw new Error('Reply lost'); };
  await view.runRequest();
  previous.appleRow(4).onPress();
  view.show().accountPicker.onSelect(alternate);
  const lost = view.show();
  assert.equal(lost.appleRow(4).disabled, true);
  assert.equal(lost.appleRow(4)['aria-checked'], false);
  assert.equal(lost.button('Change account').disabled, true);
  assert.equal(lost.accountPicker.selectedId, linkedWallet.id);
  lost.button('Check for imported rows').onPress();
  assert.deepEqual(view.requests.at(-1).input, input);
  assert.equal(view.requests.at(-1).approval, undefined);
  await view.complete({ plan, imported: 0, changed: false, statementSaved: false });
  view.show().button('Import 1 transaction').onPress();
  assert.deepEqual(view.requests.at(-1).input, input);
  await view.complete({ plan, imported: 1, changed: false, statementSaved: true });
  assert.match(view.show().text, /1 row skipped before matching/);
  view.show().button('Preview again').onPress();
  const next = view.requests.at(-1).input;
  assert.deepEqual(next.rows, input.rows);
  assert.equal(next.bankStatement.previousRequestId, input.bankStatement.requestId);
  assert.notEqual(next.bankStatement.requestId, input.bankStatement.requestId);
  await view.complete({ plan: { ...plan, toImport: [], duplicates: [payment] }, imported: 0, changed: false, statementSaved: false });
  view.show().preview.onOverride(purchase.line);
  view.show().button('Import 1 transaction').onPress();
  assert.deepEqual(view.requests.at(-1).input, next);
  assert.deepEqual(view.requests.at(-1).approval, { approved: [2], reviewedPossible: [2], reviewedPending: [], overrides: [2] });
  await view.complete({ plan: { ...plan, toImport: [purchase], possibleMatches: [], duplicates: [payment] },
    imported: 1, changed: false, statementSaved: true });
  await view.show().button('Import another file').onPress();
  view.show().accountPicker.onSelect(linkedWallet);
  assert.equal(view.show().appleRow(4)['aria-checked'], true);
  view.show().singleAccount.onPress();
  view.show().button('Preview import').onPress();
  const independent = view.requests.at(-1).input;
  assert.notEqual(independent.bankStatement.requestId, next.bankStatement.requestId);
  assert.equal(independent.bankStatement.previousRequestId, undefined);
  assert.deepEqual(independent.rows.map(({ line }) => line), [2, 4, 5]);
});

test('skipping a flagged Apple Card description updates the same on-device row selection', async () => {
  const view = workflow([linkedWallet]);
  const reference = '111122223333';
  await selectLinkedWallet(view, walletCsv.replace('SAMPLE RETURN', `SAMPLE RETURN ${reference}`));
  assert.doesNotMatch(view.show().appleRowsText, new RegExp(reference));
  view.show().singleAccount.onPress();
  const flagged = view.show();
  assert.equal(flagged.button('Preview import').disabled, true);
  flagged.control('skip-rows').onChange('skip-rows');
  assert.equal(view.show().appleRow(4)['aria-checked'], false);
  assert.equal(view.show().singleAccount['aria-checked'], false);
  view.show().singleAccount.onPress();
  view.show().button('Preview import').onPress();
  assert.deepEqual(view.requests.at(-1).input.rows.map(({ line }) => line), [2, 5]);
  assert.doesNotMatch(JSON.stringify(view.requests), new RegExp(reference));
});

test('Apple Card uses its existing row selection to skip a probable full card number', async () => {
  const view = workflow([linkedWallet]);
  const fixture = fictionalCardNumber(' ');
  await selectLinkedWallet(view, walletCsv.replace('SAMPLE RETURN', `SAMPLE RETURN ${fixture}`));
  const apple = view.show();
  assert.equal(apple.appleRowsText.includes(fixture), false);
  assert.equal(apple.appleRow(4).accessibilityLabel.includes(fixture), false);
  assert.match(apple.appleRow(4).accessibilityLabel, /Skip this row to preview/);
  apple.singleAccount.onPress();
  const flagged = view.show();
  assert.equal(flagged.button('Preview import').disabled, true);
  assert.equal(flagged.control('full-text'), undefined);
  flagged.button('Skip rows with possible card numbers').onPress();
  assert.equal(view.show().appleRow(4)['aria-checked'], false);
  assert.equal(view.show().singleAccount['aria-checked'], false);
  view.show().singleAccount.onPress();
  const allowed = view.show();
  assert.equal(allowed.button('Preview import').disabled, false);
  allowed.button('Preview import').onPress();
  assert.deepEqual(view.requests.at(-1).input.rows.map(({ line }) => line), [2, 5]);
  assert.equal(view.requests.at(-1).scope.appleSkipped, 1);
  assert.equal(view.requests.at(-1).approval, undefined);
});

test('OFX, QFX and XML QBO card statements require confirmation and preserve reviewed duplicate choices', async () => {
  const card = { ...account, id: 'private-card', type: 'credit' };
  const wrong = { ...card, id: 'other-currency', currency: 'EUR' };
  const otherCard = { ...card, id: 'second-card', is_manual: false, plaid_item_id: 'connected-bank' };
  const text = `<OFX><CREDITCARDMSGSRSV1><CCSTMTTRNRS><CCSTMTRS><CURDEF>USD</CURDEF>
    <CCACCTFROM><ACCTID>1111222233334444</ACCTID></CCACCTFROM><BANKTRANLIST>
    <STMTTRN><DTPOSTED>20261223083000[-8:PST]</DTPOSTED><TRNAMT>-12.75</TRNAMT><FITID>fixture-charge</FITID><NAME>Tea shop</NAME></STMTTRN>
    <STMTTRN><DTPOSTED>20261224</DTPOSTED><TRNAMT>4.50</TRNAMT><FITID>fixture-return</FITID><NAME>Return</NAME></STMTTRN>
    </BANKTRANLIST></CCSTMTRS></CCSTMTTRNRS></CREDITCARDMSGSRSV1></OFX>`;
  for (const [platform, format] of [['web', 'ofx'], ['ios', 'qfx'], ['android', 'qfx'], ['web', 'qbo'], ['ios', 'qbo'], ['android', 'qbo']]) {
    const view = workflow([account, wrong, card, otherCard], statement, { width: 390, fontScale: 1 }, platform);
    const content = format === 'qbo' ? text.replace('<OFX>',
      '<?xml version="1.0" encoding="UTF-8"?>\n<?OFX OFXHEADER="200" VERSION="203" SECURITY="NONE"?>\n' +
      '<OFX><SIGNONMSGSRSV1><SONRS><STATUS><CODE>0</CODE></STATUS><INTU.BID>99999</INTU.BID></SONRS></SIGNONMSGSRSV1>') : text;
    view.choose({ format, name: `1111222233334444.${format}`, text: content });
    await view.show().button('Choose statement file').onPress();
    const first = view.show();
    assert.equal(first.section('Statement file').detail, `${format.toUpperCase()} · USD credit card`);
    assert.equal(first.columnMapping, undefined);
    assert.equal(first.control('positive-outflow'), undefined);
    assert.doesNotMatch(first.text, /1111222233334444/);
    assert.deepEqual(first.accountPicker.accounts, [card, otherCard]);
    assert.equal(first.section('Destination account').detail, 'Choose a USD credit card.');
    first.accountPicker.onSelect(wrong);
    first.accountPicker.onSelect(account);
    assert.equal(view.show().accountPicker.selectedId, null);
    assert.equal(view.show().singleAccount.disabled, true);
    first.accountPicker.onSelect(card);
    view.show().singleAccount.onPress();
    view.show().accountPicker.onSelect(otherCard);
    assert.equal(view.show().singleAccount['aria-checked'], false);
    view.show().accountPicker.onSelect(card);
    view.show().singleAccount.onPress();
    const confirmed = view.show();
    assert.equal(confirmed.button('Preview import').disabled, false);
    assert.match(confirmed.text, filePreviewNotice);
    assert.deepEqual(view.requests, []);
    confirmed.button('Preview import').onPress();
    const input = view.requests.at(-1).input;
    assert.equal(input.accountId, 'private-card');
    assert.equal(input.bankStatement.format, format === 'qbo' ? 'ofx' : format);
    assert.equal(input.bankStatement.destination.type, 'credit');
    assert.equal(input.bankStatement.destination.visibility, 'private');
    assert.doesNotMatch(JSON.stringify(input), /fixture-charge|fixture-return|1111222233334444/);
    assert.deepEqual(input.rows.map(({ date, amountCents }) => [date, amountCents]), [['2026-12-23', -1275], ['2026-12-24', 450]]);
    assert.equal(view.requests.at(-1).approval, undefined);
    const [duplicate, refund] = input.rows;
    await view.complete({ plan: { toImport: [refund], duplicates: [duplicate], possibleMatches: [], pendingMatches: [], rows: input.rows },
      imported: 0, changed: false });
    view.show().button('Import 1 transaction').onPress();
    assert.deepEqual(view.requests.at(-1).approval.approved, [refund.line]);
    assert.equal(view.requests.at(-1).input.bankStatement.requestId, input.bankStatement.requestId);
    assert.equal(view.show().checkIn, undefined);
    await view.complete({ plan: { toImport: [refund], duplicates: [duplicate], possibleMatches: [], pendingMatches: [], rows: input.rows },
      imported: 1, changed: false, statementSaved: true });
    assert.equal(view.show().checkIn?.purpose, 'statement', `${platform} ${format}`);
  }
});

test('the first typed statement suggests a matching manual account and still requires destination confirmation', async () => {
  const accounts = [];
  const view = workflow(accounts);
  view.choose({ format: 'qfx', name: 'private-card.qfx', text:
    `<OFX><CREDITCARDMSGSRSV1><CCSTMTTRNRS><CCSTMTRS><CURDEF>CAD</CURDEF>
    <CCACCTFROM><ACCTID>fictional-card</ACCTID></CCACCTFROM><BANKTRANLIST>
    <STMTTRN><DTPOSTED>20261223</DTPOSTED><TRNAMT>-12.75</TRNAMT><FITID>fixture-charge</FITID><NAME>Tea shop</NAME></STMTTRN>
    </BANKTRANLIST></CCSTMTRS></CCSTMTTRNRS></CREDITCARDMSGSRSV1></OFX>` });
  await view.show().button('Choose statement file').onPress();
  const first = view.show();
  assert.match(first.text, /Add a manual credit card in CAD/);
  first.button('Add manual account').onPress();
  assert.deepEqual(view.modalOpeners[0].href, { pathname: '/account/new', params: { fromStatement: '1' } });
  const suggestion = view.takeAccountSuggestion();
  assert.deepEqual(suggestion, { type: 'credit', currency: 'CAD', originatingRoute: 'import',
    viewer: 'reader', householdId: 'home', revision: 0, sessionScope: suggestion.sessionScope });
  assert.equal(view.takeAccountSuggestion(), undefined);

  const created = { ...account, id: 'first-card', currency: 'CAD', type: 'credit', is_asset: false };
  accounts.push(created);
  view.rotateAccess();
  const returned = view.show();
  assert.equal(returned.section('Statement file').detail, 'QFX · CAD credit card');
  assert.equal(returned.accountPicker.selectedId, null);
  assert.equal(returned.singleAccount.disabled, true);
  returned.button('Choose account').onPress();
  const picker = view.show().accountPicker;
  picker.onSelect(created);
  picker.onClose();
  const chosen = view.show();
  assert.equal(chosen.singleAccount['aria-checked'], false);
  assert.equal(chosen.button('Preview import'), undefined);
  chosen.singleAccount.onPress();
  assert.equal(view.show().button('Preview import').disabled, false);
  assert.deepEqual(view.requests, []);

  view.show().button('Preview import').onPress();
  const { input, approval } = view.requests[0];
  assert.equal(input.accountId, created.id);
  assert.equal(approval, undefined);
  const plan = { rows: input.rows, toImport: input.rows, duplicates: [], possibleMatches: [], pendingMatches: [] };
  await view.complete({ plan, imported: 0, changed: false });
  const save = view.show().button('Import 1 transaction');
  save.onPress();
  save.onPress();
  assert.equal(view.requests.length, 2);
  assert.equal(view.requests[1].input, input);
  assert.deepEqual(view.requests[1].approval.approved, [input.rows[0].line]);
  await view.complete({ plan, imported: 1, changed: false, statementSaved: true });
  assert.ok(view.show().button('Done'));
  assert.equal(view.show().button('Import 1 transaction'), undefined);
});

test('legacy Web Connect bank statements use the OFX receipt and keep account references local', async () => {
  const cad = { ...account, id: 'cad-checking', currency: 'CAD' };
  const view = workflow([account, cad]);
  view.backend.accounts = async (_client, id) => [account, cad].filter((destination) => destination.id === id);
  assert.match(view.show().section('Statement file').detail, /QuickBooks Web Connect \(\.qbo\)/);
  const privateFile = '004455667788.QBO';
  view.choose({ format: 'qbo', name: privateFile, text: webConnectBank() });
  await view.show().button('Choose statement file').onPress();
  assert.equal(view.show().section('Statement file').detail, 'QBO · CAD bank account');
  assert.deepEqual(view.show().accountPicker.accounts, [cad]);
  view.show().accountPicker.onSelect(account);
  assert.equal(view.show().section('Destination account').detail, 'Choose a CAD bank account.');
  assert.equal(view.show().singleAccount.disabled, true);
  view.show().accountPicker.onSelect(cad);
  view.show().singleAccount.onPress();
  view.show().button('Preview import').onPress();
  const { input } = view.requests.at(-1);
  assert.equal(input.bankStatement.format, 'ofx');
  assert.equal(input.accountId, 'cad-checking');
  assert.equal(input.currency, 'CAD');
  assert.equal(input.bankStatement.destination.visibility, 'private');
  assert.deepEqual(input.rows.map(({ date, amountCents, description, originalDescription }) =>
    [date, amountCents, description, originalDescription]),
    [['2026-12-23', -1234, 'Maple market', 'Maple market · Acct [removed] routing [removed]']]);
  assert.doesNotMatch(JSON.stringify(input) + view.show().text,
    /0044[ -]?5566[ -]?7788|001122334|synthetic-intuit-user|synthetic-request|web-connect-synthetic-charge|99999/);

  const plan = { rows: input.rows, toImport: input.rows, duplicates: [], possibleMatches: [], pendingMatches: [] };
  await view.complete({ plan, imported: 0, changed: false });
  view.show().button('Import 1 transaction').onPress();
  assert.equal(view.requests.at(-1).input, input);
  view.backend.import = async () => { throw new Error('Reply lost'); };
  await view.runRequest();
  assert.match(view.show().error.message, /Reply lost/);
  assert.match(view.show().text, fileCheckNotice);
  view.show().button('Check for imported rows').onPress();
  assert.equal(view.requests.at(-1).input, input);
  assert.equal(view.requests.at(-1).approval, undefined);
  await view.complete({ plan: { ...plan, toImport: [], duplicates: plan.rows }, imported: 0, changed: false, statementSaved: true });
  assert.match(view.show().text, /selected row now has an exact match.*This check added no transactions/);
  assert.equal(view.show().button('Import 1 transaction'), undefined);
});

test('typed bank statements guide account setup when no destination matches', async () => {
  const wrongType = { ...account, id: 'cad-card', currency: 'CAD', type: 'credit' };
  const hiddenMatch = { ...account, id: 'hidden-cad', currency: 'CAD', is_hidden: true };
  const cad = { ...account, id: 'cad-account', currency: 'CAD' };
  for (const format of ['ofx', 'qfx', 'qbo']) {
    const view = workflow([account, wrongType, hiddenMatch]);
    const beforeFile = view.show();
    beforeFile.accountPicker.onSelect(wrongType);
    view.choose({ format, name: `statement.${format}`, text: webConnectBank() });
    await view.show().button('Choose statement file').onPress();
    const absent = view.show();
    assert.deepEqual(absent.accountPicker.accounts, []);
    assert.equal(absent.accountPicker.selectedId, null);
    assert.equal(absent.button('Choose account'), undefined);
    assert.equal(absent.singleAccount.disabled, true);
    assert.equal(absent.button('Preview import'), undefined);
    assert.match(absent.text, /Add a manual bank account in CAD, or choose another file/);
    assert.ok(absent.button('Add manual account'));

    view.accountRead.data = [account, wrongType, hiddenMatch, cad];
    beforeFile.accountPicker.onSelect(wrongType);
    const available = view.show();
    assert.deepEqual(available.accountPicker.accounts, [cad]);
    assert.equal(available.accountPicker.selectedId, null);
    assert.deepEqual(view.requests, []);
  }
});

test('linked statement destinations suggest refresh only if bank updates are available', async () => {
  const linked = { ...account, id: 'bank', is_manual: false, plaid_item_id: 'fixture', plaid_account_id: 'bank' };
  const shared = { ...linked, id: 'shared', owner_user_id: 'partner', visibility: 'family' };
  const warning = /If this account still gets bank updates, refresh it before importing.*Review overlaps/;
  for (const file of [
    { name: 'bank.qbo', format: 'qbo', text: webConnectBank().replace('<CURDEF>CAD', '<CURDEF>USD') },
    { name: 'history.csv', text: statement },
  ]) {
    const view = workflow([account, linked, shared]);
    view.show().accountPicker.onSelect(linked);
    assert.doesNotMatch(view.show().text, warning);
    view.choose(file);
    await view.show().button('Choose statement file').onPress();
    view.show().accountPicker.onSelect(linked);
    assert.match(view.show().text, warning);
    view.show().accountPicker.onSelect(shared);
    const otherOwner = view.show();
    assert.doesNotMatch(otherOwner.text, warning);
    assert.match(otherOwner.text, /If this account still gets bank updates, ask the owner to refresh it/);
    otherOwner.accountPicker.onSelect(account);
    assert.doesNotMatch(view.show().text, /If this account still gets bank updates/);
    assert.deepEqual(view.requests, []);
  }
});

test('OFX, QFX and QBO exclude explicit transfers before matching and count them as skipped', async () => {
  const cad = { ...account, currency: 'CAD' };
  const transfer = webConnectBankRow.replace('>DEBIT<', '>XFER<')
    .replace('-12.34', '-500.00').replace('web-connect-synthetic-charge', 'transfer-reference')
    .replace('Maple market', 'Transfer instructions');
  const credit = webConnectBankRow.replace('>DEBIT<', '>CREDIT<')
    .replace('-12.34', '10.00').replace('web-connect-synthetic-charge', 'credit-reference')
    .replace('Maple market', 'Merchant refund');
  for (const [platform, format] of [['web', 'ofx'], ['ios', 'qfx'], ['android', 'qbo']]) {
    const view = workflow([cad], statement, { width: 320, fontScale: 1 }, platform);
    view.choose({ format, name: `statement.${format}`, text: webConnectBank([webConnectBankRow, transfer, credit].join('\n')) });
    await view.show().button('Choose statement file').onPress();
    assert.match(view.show().text, /1 bank-marked transfer is excluded/);
    view.show().accountPicker.onSelect(cad);
    view.show().singleAccount.onPress();
    const opening = view.show();
    const [skipped] = opening.preview.skipped;
    assert.match(skipped.reason, /bank marked this row as a transfer/i);
    assert.ok(!opening.preview.rows.some(({ line }) => skipped.line === line));
    opening.button('Preview import').onPress();
    const [{ input }] = view.requests;
    assert.deepEqual(input.rows.map(({ amountCents }) => amountCents), [-1234, 1000]);
    assert.doesNotMatch(JSON.stringify(input), /Transfer instructions|transfer-reference|50000/);
    const [duplicate, refund] = input.rows;
    const plan = { toImport: [refund], duplicates: [duplicate], possibleMatches: [], pendingMatches: [], rows: input.rows };
    await view.complete({ plan, imported: 0, changed: false });
    view.show().button('Import 1 transaction').onPress();
    assert.deepEqual(view.requests.at(-1).approval.approved, [refund.line]);
    assert.deepEqual(view.requests.at(-1).input.rows, input.rows);
    await view.complete({ plan, imported: 1, changed: false, statementSaved: true });
    assert.ok(view.show().section('Imported 1 transaction'));
    assert.equal(view.show().checkIn, undefined);
    assert.match(view.show().text, /1 bank-marked transfer is excluded/);
    assert.doesNotMatch(view.show().text, /unreadable or ineligible/);
  }
});

test('a transfer-only statement offers Activity without a destination or import request', async () => {
  const transfer = webConnectBankRow.replace('>DEBIT<', '>XFER<').replace('-12.34', '500.00');
  const view = workflow([{ ...account, currency: 'CAD' }]);
  view.choose({ format: 'qbo', name: 'transfer-only.qbo', text: webConnectBank(transfer) });
  await view.show().button('Choose statement file').onPress();
  const skipped = view.show();
  assert.match(skipped.text, /1 bank-marked transfer is excluded.*no other transactions to preview/);
  assert.match(skipped.text, /use Add activity and choose Transfer/);
  assert.equal(skipped.preview.skipped.length, 1);
  assert.equal(skipped.section('Destination account'), undefined);
  assert.equal(skipped.button('Preview import'), undefined);
  assert.ok(skipped.button('Choose another file'));
  view.setAccessStatus('checking');
  skipped.button('Review activity').onPress();
  assert.deepEqual(view.destinations, []);
  view.setAccessStatus('ready');
  view.show().button('Review activity').onPress();
  assert.deepEqual(view.destinations, [{ pathname: '/(tabs)/transactions', params: { resetFilters: '1' } }]);
  assert.deepEqual(view.requests, []);
});

test('a compatible preselected statement destination persists until its verified details change', async () => {
  const cad = { ...account, id: 'cad-account', currency: 'CAD' };
  const another = { ...cad, id: 'other-cad-account' };
  const view = workflow([account, cad, another]);
  view.show().accountPicker.onSelect(cad);
  view.choose({ format: 'qbo', name: 'statement.qbo', text: webConnectBank() });
  await view.show().button('Choose statement file').onPress();
  const selected = view.show();
  assert.equal(selected.accountPicker.selectedId, cad.id);
  assert.equal(selected.singleAccount['aria-checked'], false);
  selected.singleAccount.onPress();
  const confirmed = view.show();
  assert.equal(confirmed.button('Preview import').disabled, false);

  const reclassified = { ...cad, type: 'credit' };
  view.accountRead.data = [account, reclassified, another];
  const changed = view.show();
  assert.deepEqual(changed.accountPicker.accounts, [another]);
  assert.equal(changed.accountPicker.selectedId, null);
  confirmed.button('Preview import').onPress();
  confirmed.accountPicker.onSelect(cad);
  assert.deepEqual(view.requests, []);

  view.accountRead.data = [account, cad, another];
  const restored = view.show();
  assert.equal(restored.accountPicker.selectedId, null);
  restored.accountPicker.onSelect(another);
  view.show();
  selected.singleAccount.onPress();
  assert.equal(view.show().singleAccount['aria-checked'], false);
  view.show().singleAccount.onPress();
  view.show().button('Preview import').onPress();
  assert.equal(view.requests[0].input.accountId, another.id);
});

test('QBO rejects mislabeled, malformed, multi-account, investment and oversized transaction lists before review', async () => {
  const oversized = webConnectBank(Array.from({ length: csv.CSV_IMPORT_ROW_LIMIT + 1 }, (_, index) =>
    webConnectBankRow.replace('web-connect-synthetic-charge', `fixture-charge-${index}`)).join('\n'));
  for (const [text, expected] of [
    ['Date,Description,Amount\n2026-12-23,Not an OFX file,-12.34', /incomplete or malformed/],
    [webConnectBank().replace('</BANKTRANLIST>', ''), /incomplete or malformed/],
    [webConnectBank().replace('</STMTRS>', '</STMTRS><STMTRS/>'), /more than one statement/],
    [webConnectBank().replace('BANKMSGSRSV1', 'INVSTMTMSGSRSV1'), /Investment, pending and correction files are unsupported/],
    [webConnectBank().replace('<CURDEF>CAD', '<CURDEF>JPY'), /unsupported currency/],
    [oversized, /too many transactions/],
  ]) {
    const view = workflow();
    view.choose({ format: 'qbo', name: 'private-004455667788.qbo', text });
    await view.show().button('Choose statement file').onPress();
    const blocked = view.show();
    assert.match(blocked.error.message, expected);
    assert.doesNotMatch(blocked.error.message + blocked.text, /private-004455667788|synthetic-intuit-user/);
    assert.equal(blocked.button('Preview import'), undefined);
    assert.deepEqual(view.requests, []);
  }
});

test('CAMT.053 keeps statement signs and requires the original bank account in the statement currency', async () => {
  const wrongCurrency = { ...account, id: 'euro-checking', currency: 'EUR' };
  const card = { ...account, id: 'credit-card', type: 'credit' };
  const anotherBank = { ...account, id: 'second-checking', name: 'Everyday checking' };
  const entry = (date, amount, direction, reference, description) => `<Ntry><NtryRef>${reference}</NtryRef>
    <Amt Ccy="USD">${amount}</Amt><CdtDbtInd>${direction}</CdtDbtInd><Sts><Cd>BOOK</Cd></Sts>
    <BookgDt><Dt>${date}</Dt></BookgDt><NtryDtls><TxDtls><AddtlTxInf>${description}</AddtlTxInf></TxDtls></NtryDtls>
    <AddtlNtryInf>Memo for a private appointment</AddtlNtryInf></Ntry>`;
  const statementFor = (version) => `<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.${version}">
    <BkToCstmrStmt><Stmt><Acct><Id><Othr><Id>fictitious-account</Id></Othr></Id><Ccy>USD</Ccy></Acct>
    ${entry('2026-12-23', '12.75', 'DBIT', 'fixture-charge', 'Tea shop')}
    ${entry('2026-12-24', '4.50', 'CRDT', 'fixture-refund', 'Return')}
    </Stmt></BkToCstmrStmt></Document>`;
  for (const [platform, version] of [['web', '08'], ['ios', '10'], ['android', '08']]) {
    const view = workflow([wrongCurrency, card, account, anotherBank], statement, { width: 390, fontScale: 1 }, platform);
    view.choose({ format: 'camt', name: 'private-export.xml', text: statementFor(version) });
    await view.show().button('Choose statement file').onPress();
    const chosen = view.show();
    assert.equal(chosen.error, undefined);
    assert.equal(chosen.section('Statement file').detail, 'CAMT.053 · USD bank account');
    assert.match(chosen.section('Source account').detail, /where these transactions originally posted/);
    assert.deepEqual(chosen.accountPicker.accounts.map(({ id }) => id).sort(), [account.id, anotherBank.id].sort());
    assert.equal(chosen.singleAccount.disabled, true);
    assert.equal(chosen.columnMapping, undefined);
    assert.equal(chosen.control('positive-outflow'), undefined);
    chosen.accountPicker.onSelect(account);
    assert.equal(view.show().button('Preview import'), undefined);
    view.show().singleAccount.onPress();
    view.show().accountPicker.onSelect(anotherBank);
    assert.equal(view.show().singleAccount['aria-checked'], false);
    view.show().accountPicker.onSelect(account);
    view.show().singleAccount.onPress();
    const confirmed = view.show();
    assert.equal(confirmed.overlaps.suggestedAccountId, account.id);
    assert.equal(confirmed.button('Preview import').disabled, false);
    assert.match(confirmed.text, filePreviewNotice);
    assert.deepEqual(view.requests, []);
    confirmed.button('Preview import').onPress();
    const { input } = view.requests.at(-1);
    assert.equal(input.accountId, account.id);
    assert.equal(input.currency, 'USD');
    assert.equal(input.bankStatement.format, 'camt');
    assert.equal(input.bankStatement.destination.type, 'depository');
    assert.doesNotMatch(JSON.stringify(input), /fixture-charge|fixture-refund|fictitious-account|private-export|private appointment/);
    assert.deepEqual(input.rows.map(({ description }) => description), ['Tea shop', 'Return']);
    assert.ok(input.rows.every((row) => !Object.hasOwn(row, 'originalDescription')));
    assert.deepEqual(input.rows.map(({ date, amountCents }) => [date, amountCents]), [['2026-12-23', -1275], ['2026-12-24', 450]]);
    assert.equal(view.requests.at(-1).approval, undefined);
    const [duplicate, refund] = input.rows;
    await view.complete({ plan: { toImport: [refund], duplicates: [duplicate], possibleMatches: [], pendingMatches: [], rows: input.rows },
      imported: 0, changed: false });
    view.show().button('Import 1 transaction').onPress();
    assert.deepEqual(view.requests.at(-1).approval.approved, [refund.line]);
    assert.equal(view.requests.at(-1).input.bankStatement.requestId, input.bankStatement.requestId);
  }

  const unmatched = workflow([wrongCurrency, card]);
  unmatched.choose({ format: 'camt', name: 'statement.camt', text: statementFor('08') });
  await unmatched.show().button('Choose statement file').onPress();
  const unavailable = unmatched.show();
  assert.equal(unavailable.accountPicker.accounts.length, 0);
  assert.equal(unavailable.button('Choose account'), undefined);
  assert.match(unavailable.text, /Add a manual bank account in USD, or choose another file/);
  unavailable.button('Add manual account').onPress();
  const suggestion = unmatched.takeAccountSuggestion();
  assert.equal(suggestion.type, 'depository');
  assert.equal(suggestion.currency, 'USD');
  assert.equal(unavailable.button('Preview import'), undefined);
});

test('a lost statement reply keeps its receipt for Check and rotates it after a confirmed partial import', async () => {
  const destination = { ...account, plaid_item_id: null, plaid_account_id: null, current_balance_cents: 34100 };
  const view = workflow([destination]);
  const source = { reviewId: randomUUID(), name: 'Sample', currency: 'USD', balanceCents: -104, transactions: [
    { date: '2026-12-12', amountCents: -149, description: 'Coffee' },
    { date: '2026-12-20', amountCents: -149, description: 'Coffee' },
  ] };
  view.show().bridge.onChoose(source, { accounts: [source], skippedPendingCount: 0, warnings: [] });
  view.show().accountPicker.onSelect(destination);
  view.show().singleAccount.onPress();
  view.show().button('Preview import').onPress();
  const { input } = view.requests.at(-1);
  assert.equal('current_balance_cents' in input.bankStatement.destination, false);
  const [purchase, similar] = input.rows;
  const plan = { rows: input.rows, toImport: [purchase], duplicates: [], possibleMatches: [similar], pendingMatches: [] };
  await view.complete({ plan, imported: 0, changed: false });
  view.show().button('Import 1 transaction').onPress();
  assert.deepEqual(view.requests.at(-1).approval.approved, [purchase.line]);
  view.backend.import = async () => { throw new Error('Reply lost'); };
  await view.runRequest();
  view.show().button('Check for imported rows').onPress();
  const check = view.requests.at(-1);
  assert.equal(check.approval, undefined);
  assert.deepEqual(check.input, input);
  // Here the write never reached the server. Confirming again still uses the original receipt.
  await view.complete({ plan, imported: 0, changed: false, statementSaved: false });
  view.show().button('Import 1 transaction').onPress();
  assert.deepEqual(view.requests.at(-1).input, input);
  await view.complete({ plan, imported: 1, changed: false });
  view.show().button('Preview again').onPress();
  const next = view.requests.at(-1);
  assert.notEqual(next.input.bankStatement.requestId, input.bankStatement.requestId);
  assert.deepEqual(next.input, { ...input, bankStatement: {
    ...input.bankStatement, requestId: next.input.bankStatement.requestId, previousRequestId: input.bankStatement.requestId,
  } });
  assert.equal(next.approval, undefined);
  await view.complete({ plan: { ...plan, toImport: [], duplicates: [purchase] }, imported: 0, changed: false });
  view.show().preview.onOverride(similar.line);
  view.show().button('Import 1 transaction').onPress();
  assert.deepEqual(view.requests.at(-1).input, next.input);
  assert.deepEqual(view.requests.at(-1).approval.approved, [similar.line]);
});

test('a confirmed statement check supports a direct continuation and a second lost reply keeps both IDs', async () => {
  const destination = { ...account, plaid_item_id: null, plaid_account_id: null };
  const view = workflow([destination]);
  const source = { reviewId: randomUUID(), name: 'Sample', currency: 'USD', balanceCents: 5200, transactions: [
    { date: '2026-12-12', amountCents: -149, description: 'Tea' },
    { date: '2026-12-13', amountCents: -241, description: 'Coffee' },
    { date: '2026-12-14', amountCents: -334, description: 'Milk' },
    { date: '2026-12-15', amountCents: -428, description: 'Bread' },
  ] };
  view.show().bridge.onChoose(source, { accounts: [source], skippedPendingCount: 0, warnings: [] });
  view.show().accountPicker.onSelect(destination);
  view.show().singleAccount.onPress();
  view.show().button('Preview import').onPress();
  const { input } = view.requests.at(-1);
  const [ready, alternate, remaining, pending] = input.rows;
  const plan = { rows: input.rows, toImport: [ready], duplicates: [], possibleMatches: [alternate, remaining], pendingMatches: [pending] };
  await view.complete({ plan, imported: 0, changed: false });

  view.show().preview.onOverride(alternate.line);
  view.show().button('Import 2 transactions').onPress();
  const firstSave = view.requests.at(-1);
  assert.deepEqual(firstSave.input, input);
  assert.deepEqual(firstSave.approval, { approved: [ready.line, alternate.line], reviewedPossible: [alternate.line, remaining.line],
    reviewedPending: [pending.line], overrides: [alternate.line] });
  view.backend.import = async () => { throw new Error('Reply lost'); };
  await view.runRequest();
  view.show().button('Check for imported rows').onPress();
  assert.deepEqual(view.requests.at(-1).input, input);
  assert.equal(view.requests.at(-1).approval, undefined);
  const confirmed = { ...plan, toImport: [], duplicates: [ready, alternate], possibleMatches: [remaining] };
  await view.complete({ plan: confirmed, imported: 0, changed: false, statementSaved: true });
  assert.match(view.show().text, /2 of 2 selected rows were already imported/);
  assert.equal(view.show().button('Import 1 transaction'), undefined);

  view.show().preview.onOverride(remaining.line);
  view.show().button('Import 1 transaction').onPress();
  const secondSave = view.requests.at(-1);
  const secondId = secondSave.input.bankStatement.requestId;
  assert.notEqual(secondId, input.bankStatement.requestId);
  assert.deepEqual(secondSave.input, { ...input, bankStatement: {
    ...input.bankStatement, requestId: secondId, previousRequestId: input.bankStatement.requestId,
  } });
  assert.deepEqual(secondSave.approval, { approved: [remaining.line], reviewedPossible: [remaining.line],
    reviewedPending: [pending.line], overrides: [remaining.line] });
  await view.runRequest();
  view.show().button('Check for imported rows').onPress();
  assert.deepEqual(view.requests.at(-1).input, secondSave.input);
  assert.equal(view.requests.at(-1).approval, undefined);
  // The earlier rows have receipts, but the continuation itself did not save.
  await view.complete({ plan: confirmed, imported: 0, changed: false, statementSaved: false });
  assert.equal(view.show().button('Import 1 transaction'), undefined);
  view.show().preview.onOverride(remaining.line);
  view.show().button('Import 1 transaction').onPress();
  assert.deepEqual(view.requests.at(-1).input, secondSave.input);
  await view.complete({ plan: confirmed, imported: 1, changed: false });

  view.show().button('Preview again').onPress();
  const finalPreview = view.requests.at(-1).input;
  assert.notEqual(finalPreview.bankStatement.requestId, secondId);
  assert.deepEqual(finalPreview, { ...input, bankStatement: {
    ...input.bankStatement, requestId: finalPreview.bankStatement.requestId, previousRequestId: secondId,
  } });
  const posted = { ...confirmed, toImport: [pending], pendingMatches: [], duplicates: [ready, alternate, remaining], possibleMatches: [] };
  await view.complete({ plan: posted, imported: 0, changed: false, statementSaved: false });
  view.show().button('Import 1 transaction').onPress();
  assert.deepEqual(view.requests.at(-1).input, finalPreview);
  assert.deepEqual(view.requests.at(-1).approval.approved, [pending.line]);
});

test('an authentication cover interrupts a statement save and resumes with a read-only check of the same receipt', async () => {
  const view = workflow([account], undefined, undefined, 'ios');
  const text = `<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>USD</CURDEF>
    <BANKACCTFROM><ACCTID>fixture-checking</ACCTID><ACCTTYPE>CHECKING</ACCTTYPE></BANKACCTFROM><BANKTRANLIST>
    <STMTTRN><DTPOSTED>20261223</DTPOSTED><TRNAMT>-1.20</TRNAMT><FITID>fixture-one</FITID><NAME>Tea shop</NAME></STMTTRN>
    </BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;
  view.choose({ format: 'ofx', name: 'statement.ofx', text });
  await view.show().button('Choose statement file').onPress();
  view.show().accountPicker.onSelect(account);
  view.show().singleAccount.onPress();
  view.show().button('Preview import').onPress();
  const { input } = view.requests.at(-1);
  const plan = { rows: input.rows, toImport: input.rows, duplicates: [], possibleMatches: [], pendingMatches: [] };
  await view.complete({ plan, imported: 0, changed: false, statementSaved: false });
  const held = Promise.withResolvers();
  const started = Promise.withResolvers();
  view.backend.import = (_client, sent, approval, signal) => {
    assert.equal(sent, input);
    assert.ok(approval);
    started.resolve(signal);
    return held.promise;
  };
  const save = view.show().button('Import 1 transaction');
  save.onPress();
  const posting = view.runRequest();
  const signal = await started.promise;
  view.cover();
  assert.equal(signal.aborted, true);
  await posting;
  view.show();
  const resumed = view.show();
  assert.match(resumed.error.message, /couldn’t confirm the import/);
  assert.equal(resumed.button('Import 1 transaction'), undefined);
  save.onPress();
  assert.equal(view.requests.length, 2);
  view.choose({ name: 'no-rows.csv', text: 'Date,Description,Amount' });
  await resumed.button('Choose another file').onPress();
  const recovery = view.show();
  assert.equal(recovery.section('Statement file').detail, 'OFX · USD bank account');
  assert.match(recovery.error.message, /previous file is still selected.*Check for imported rows/);
  assert.equal(recovery.button('Import 1 transaction'), undefined);
  recovery.button('Check for imported rows').onPress();
  const check = view.requests.at(-1);
  assert.equal(check.approval, undefined);
  assert.equal(check.input, input);
  await view.complete({ plan: { ...plan, toImport: [], duplicates: plan.rows }, imported: 0, changed: false, statementSaved: true });
  held.resolve({ plan, imported: 1, changed: false, statementSaved: true });
  await new Promise(setImmediate);
  assert.match(view.show().text, /selected row now has an exact match.*This check added no transactions/);
  assert.equal(view.show().button('Import 1 transaction'), undefined);
});

test('a statement continuation stays with the reviewed file and destination', async () => {
  const other = { ...account, id: 'other-checking', name: 'Other checking' };
  const view = workflow([account, other]);
  const text = `<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>USD</CURDEF>
    <BANKACCTFROM><ACCTID>fixture-checking</ACCTID><ACCTTYPE>CHECKING</ACCTTYPE></BANKACCTFROM><BANKTRANLIST>
    <STMTTRN><DTPOSTED>20261223</DTPOSTED><TRNAMT>-1.20</TRNAMT><FITID>fixture-one</FITID><NAME>Tea shop</NAME></STMTTRN>
    <STMTTRN><DTPOSTED>20261224</DTPOSTED><TRNAMT>-2.45</TRNAMT><FITID>fixture-two</FITID><NAME>Coffee shop</NAME></STMTTRN>
    </BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;
  const file = { format: 'ofx', name: 'statement.ofx', text };
  view.choose(file);
  await view.show().button('Choose statement file').onPress();
  const previewFor = (destination) => {
    view.show().accountPicker.onSelect(destination);
    view.show().accountPicker.onClose();
    view.show().singleAccount.onPress();
    view.show().button('Preview import').onPress();
    return view.requests.at(-1).input;
  };
  const first = previewFor(account);
  const [ready, similar] = first.rows;
  const plan = { rows: first.rows, toImport: [ready], duplicates: [], possibleMatches: [similar], pendingMatches: [] };
  await view.complete({ plan, imported: 0, changed: false });
  view.show().button('Import 1 transaction').onPress();
  view.backend.import = async () => { throw new Error('Reply lost'); };
  await view.runRequest();
  view.show().button('Check for imported rows').onPress();
  await view.complete({ plan: { ...plan, toImport: [], duplicates: [ready] }, imported: 0, changed: false, statementSaved: true });

  view.show().button('Change account').onPress();
  view.show().accountPicker.onSelect(account);
  view.show().accountPicker.onClose();
  assert.equal(view.show().singleAccount['aria-checked'], true);
  assert.ok(view.show().preview);
  view.show().preview.onOverride(similar.line);
  view.show().button('Import 1 transaction').onPress();
  const continuation = view.requests.at(-1).input;
  assert.equal(continuation.bankStatement.previousRequestId, first.bankStatement.requestId);
  // A stale review lives on the safe continuation and can still change destination.
  await view.complete({ plan: { ...plan, toImport: [], duplicates: [ready] }, imported: 0, changed: true });
  view.show().button('Change account').onPress();
  const switched = previewFor(other);
  assert.equal(switched.accountId, other.id);
  assert.equal(switched.bankStatement.destination.name, other.name);
  assert.equal(switched.bankStatement.previousRequestId, undefined);
  assert.notEqual(switched.bankStatement.requestId, continuation.bankStatement.requestId);

  await view.complete({ plan, imported: 0, changed: false });
  view.show().button('Import 1 transaction').onPress();
  await view.complete({ plan, imported: 1, changed: false });
  const oldApproval = view.requests.at(-1);
  view.choose(file);
  await view.show().button('Import another file').onPress();
  view.accountRead.isFetching = true;
  const offeredLabel = 'Use Other checking again';
  assert.equal(view.show().button(offeredLabel), undefined);
  view.accountRead.isFetching = false;
  const replacement = view.show();
  assert.equal(replacement.accountPicker.selectedId, null);
  assert.equal(replacement.button('Preview import'), undefined);
  const usePrevious = replacement.button(offeredLabel);
  assert.ok(usePrevious);
  view.setAccessStatus('checking');
  usePrevious.onPress();
  assert.equal(view.show().accountPicker.selectedId, null);
  view.setAccessStatus('ready');
  usePrevious.onPress();
  const selected = view.show();
  assert.equal(selected.accountPicker.selectedId, other.id);
  assert.equal(selected.button(offeredLabel), undefined);
  assert.equal(view.focus.at(-1), 'destination');
  assert.equal(selected.singleAccount['aria-checked'], false);
  assert.equal(selected.button('Import 1 transaction'), undefined);
  assert.equal(view.requests.at(-1), oldApproval);

  selected.singleAccount.onPress();
  view.show().button('Preview import').onPress();
  const freshPreview = view.requests.at(-1);
  const replaced = freshPreview.input;
  assert.equal(freshPreview.approval, undefined);
  assert.deepEqual(replaced.rows, switched.rows);
  assert.equal(replaced.accountId, switched.accountId);
  assert.equal(replaced.bankStatement.previousRequestId, undefined);
  assert.notEqual(replaced.bankStatement.requestId, switched.bankStatement.requestId);

  await view.complete({ plan, imported: 0, changed: false });
  view.show().button('Import 1 transaction').onPress();
  assert.equal(view.requests.at(-1).input, replaced);
  assert.deepEqual(view.requests.at(-1).approval.approved, [ready.line]);
});

test('a malformed QFX never opens a preview or exposes the selected filename', async () => {
  const view = workflow();
  view.choose({ format: 'qfx', name: '1111222233334444.qfx', text: '<OFX><BANKMSGSRSV1>' });
  await view.show().button('Choose statement file').onPress();
  const blocked = view.show();
  assert.match(blocked.error.message, /incomplete or malformed/);
  assert.doesNotMatch(blocked.error.message + blocked.text, /1111222233334444/);
  assert.equal(blocked.button('Preview import'), undefined);
  assert.deepEqual(view.requests, []);
});

test('a statement currency outside the whole-cent ledger allowlist cannot reach destination review', async () => {
  const view = workflow();
  view.choose({ format: 'ofx', name: 'statement.ofx', text: `<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>JPY</CURDEF>
    <BANKACCTFROM><ACCTID>fixture-checking</ACCTID><ACCTTYPE>CHECKING</ACCTTYPE></BANKACCTFROM><BANKTRANLIST>
    <STMTTRN><DTPOSTED>20261223</DTPOSTED><TRNAMT>-120</TRNAMT><FITID>fixture-purchase</FITID><NAME>Tea shop</NAME></STMTTRN>
    </BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>` });
  await view.show().button('Choose statement file').onPress();
  const blocked = view.show();
  assert.match(blocked.error.message, /unsupported currency/);
  assert.equal(blocked.singleAccount, undefined);
  assert.equal(blocked.button('Preview import'), undefined);
  assert.deepEqual(view.requests, []);
});

test('a failed profile refresh preserves CSV mapping and blocks actions until retry succeeds', async () => {
  const view = workflow();
  const initial = view.show();
  assert.equal(initial.overlaps.today, '2026-12-31');
  await initial.button('Choose statement file').onPress();
  view.show().accountPicker.onSelect(account);
  view.show().control('positive-inflow').onChange('positive-inflow');
  view.show().control('mdy').onChange('mdy');

  Object.assign(view.profile, { isSuccess: false, isError: true });
  const unavailable = view.show();
  assert.equal(unavailable.control('mdy').value, 'mdy');
  assert.equal(unavailable.overlaps.disabled, true);
  assert.equal(unavailable.button('Preview import').disabled, true);
  assert.match(unavailable.error.message, /verify your household/);
  unavailable.button('Preview import').onPress();
  assert.equal(view.requests.length, 0);

  Object.assign(view.profile, { isSuccess: true, isError: false });
  view.show().button('Preview import').onPress();
  assert.equal(view.requests[0].input.rows[0].date, '2026-03-04');
});

test('CSV destination review keeps a duplicate label while preview uses the selected account ID', async () => {
  const twin = { ...account, id: 'manual-other' };
  const view = workflow([account, twin]);
  await view.show().button('Choose statement file').onPress();
  const picker = view.show().accountPicker;
  assert.equal(picker.qualifiers.get(twin.id), 'Account 2');
  picker.onSelect(twin);
  view.show().control('positive-inflow').onChange('positive-inflow');
  view.show().control('mdy').onChange('mdy');
  view.show().button('Preview import').onPress();
  assert.equal(view.requests[0].input.accountId, twin.id);
  assert.match(view.show().section('Destination account').detail, /Travel checking · Account 2 · USD/);
});

test('the statement uses the household year and explains how to correct a rejected short date', async () => {
  const view = workflow([account], [
    'Date,Description,Account,Amount,Currency',
    '12/31/26,Current statement,Travel card,-54.05,USD',
    '01/15/27,Future short year,Travel card,-19.80,USD',
  ].join('\n'));
  await view.show().button('Choose statement file').onPress();
  view.show().accountPicker.onSelect(account);
  view.show().control('positive-inflow').onChange('positive-inflow');
  const screen = view.show();
  assert.deepEqual(screen.preview.rows.map(({ date }) => date), ['2026-12-31']);
  assert.match(screen.preview.skipped[0].reason, /four-digit year/);
  assert.equal(screen.button('Preview import').disabled, false);
  screen.button('Preview import').onPress();
  assert.deepEqual(view.requests[0].input.rows.map(({ date }) => date), ['2026-12-31']);
});

test('CSV offers only available two-decimal ledgers, including linked accounts', () => {
  const bank = { ...account, id: 'linked', is_manual: false, plaid_item_id: 'institution' };
  const unusable = [{ ...account, id: 'hidden', is_hidden: true }, { ...bank, id: 'yen', currency: 'JPY' },
    { ...account, id: 'home', type: 'real_estate' }, { ...account, id: 'merged', merged_into_account_id: 'linked' }];
  assert.deepEqual(workflow([...unusable, bank, account]).show().accountPicker.accounts, [account, bank]);
  assert.ok(workflow(unusable).show().button('Add manual account'));
  assert.equal(workflow([{ ...account, household_id: 'previous' }]).show().button('Add manual account'), undefined);
});

test('statement import explains where to get a transaction export and what to do if only PDFs are available', async () => {
  for (const os of ['web', 'ios', 'android']) {
    const view = workflow([], undefined, undefined, os);
    const before = view.show();
    assert.match(before.section('Statement file').detail, /Download or Export transactions.*app or website.*CSV.*CAMT\.053/);
    assert.match(before.text, /only offers PDFs.*record transactions by hand in Activity/);
    assert.ok(before.button('Add manual account'));
    await before.button('Choose statement file').onPress();
    assert.doesNotMatch(view.show().text, /only offers PDFs/);
    assert.deepEqual(view.requests, []);
  }
});

test('direct statement import offers the invitation route before creating the first account', async () => {
  for (const os of ['web', 'ios', 'android']) {
    const view = workflow([], statement, undefined, os);
    const initial = view.show();
    assert.equal(initial.familyInvitation.householdId, 'home');
    assert.equal(initial.familyInvitation.canOpen(), true);
    assert.ok(initial.button('Add manual account'));

    await initial.button('Choose statement file').onPress();
    const selected = view.show();
    assert.ok(selected.familyInvitation);
    assert.equal(selected.section('Statement file').detail, 'travel.csv');
    const captured = selected.familyInvitation.canOpen;
    view.setFocused(false);
    view.cover();
    assert.equal(captured(), false);
    view.setFocused(true);
    const returned = view.show();
    assert.equal(returned.familyInvitation.canOpen(), true);
    assert.equal(returned.section('Statement file').detail, 'travel.csv');
    assert.ok(returned.button('Add manual account'));
    assert.deepEqual(view.requests, []);
    assert.equal(workflow([account], statement, undefined, os).show().familyInvitation, undefined);
  }
});

test('Import shows the originating account only as an explicit choice after a fresh account read', async () => {
  const linked = { ...account, id: 'linked', name: 'Everyday checking', is_manual: false, plaid_item_id: 'bank' };
  for (const os of ['web', 'ios', 'android']) {
    const view = workflow([account, linked], statement, undefined, os);
    view.suggestDestination(linked);
    view.accountRead.isFetching = true;
    view.show();
    assert.equal(view.show().button('Use Everyday checking'), undefined);
    view.accountRead.isFetching = false;
    const before = view.show();
    assert.equal(before.accountPicker.selectedId, null);
    assert.ok(before.button('Choose statement file'));
    assert.ok(before.button('Choose account'));
    assert.deepEqual(view.requests, []);
    before.button('Use Everyday checking').onPress();
    const selected = view.show();
    assert.equal(selected.accountPicker.selectedId, linked.id);
    assert.equal(selected.button('Use Everyday checking'), undefined);
    assert.ok(selected.button('Choose statement file'));
    assert.deepEqual(view.requests, []);
  }
});

const cadOrigin = { ...account, id: 'cad-linked', name: 'Canadian linked checking', currency: 'CAD', is_manual: false, plaid_item_id: 'bank' };
const useCadOrigin = `Use ${cadOrigin.name}`;

async function suggestedCsv(csvText) {
  const view = workflow([account, cadOrigin], csvText);
  view.suggestDestination(cadOrigin);
  view.show();
  const beforeFile = view.show();
  await beforeFile.button('Choose statement file').onPress();
  return { view, beforeFile };
}

test('a USD-labelled CSV retires the CAD suggestion while either destination still can be chosen manually', async () => {
  const { view, beforeFile } = await suggestedCsv('Date,Description,Amount (USD)\n2026-12-19,Market,-15.00');
  assert.ok(beforeFile.button(useCadOrigin));
  const loaded = view.show();
  assert.equal(loaded.button(useCadOrigin), undefined);
  beforeFile.button(useCadOrigin).onPress();
  assert.equal(view.show().accountPicker.selectedId, null);
  assert.deepEqual(loaded.accountPicker.accounts.map(({ id }) => id).sort(), [account.id, cadOrigin.id].sort());
  loaded.accountPicker.onSelect(account);
  view.show().singleAccount.onPress();
  view.show().control('positive-inflow').onChange('positive-inflow');
  const review = view.show();
  assert.equal(review.button('Preview import').disabled, false);
  review.button('Preview import').onPress();
  assert.equal(view.requests[0].input.accountId, account.id);
  assert.equal(view.requests[0].input.currency, 'USD');
  assert.deepEqual(view.requests[0].input.rows.map(({ amountCents }) => amountCents), [-1500]);
});

test('CSV suggestions honor explicit row codes and active amount columns while leaving blanks neutral', async () => {
  for (const [csvText, suggest] of [
    ['Date,Description,Amount\n2026-12-19,Market,-15.00', true],
    ['Date,Description,Amount (CAD),Currency\n2026-12-19,Market,-15.00,\n2026-12-20,Cafe,-5.00,cad', true],
    ['Date,Description,Amount ($),Currency\n2026-12-19,Market,-15.00,', true],
    ['Date,Description,Amount,Currency\n2026-12-19,Market,-15.00,\n2026-12-20,Cafe,-5.00,USD', false],
    ['Date,Description,Amount,Currency\n2026-12-19,Market,-15.00,CAD\n2026-12-20,Cafe,-5.00,USD', false],
    ['Date,Description,Amount (USD),Currency\n2026-12-19,Market,-15.00,CAD', false],
    ['Date,Description,USD Amount (CAD)\n2026-12-19,Market,-15.00', false],
    ['Date,Description,Debit CAD,Credit USD\n2026-12-19,Market,15.00,0', true],
    ['Date,Description,Debit CAD,Credit USD\n2026-12-19,Market,0,15.00', false],
    ['Date,Description,Amount,Currency\n2026-12-19,Market,-€15.00,CAD', false],
    ['Date,Description,Amount,Currency\n2026-12-19,Market,-15.00,ZZZ', false],
  ]) {
    const { view } = await suggestedCsv(csvText);
    assert.equal(Boolean(view.show().button(useCadOrigin)), suggest, csvText);
    assert.deepEqual(view.requests, []);
  }
});

test('the CSV suggestion follows the selected source account and retires its previous button', async () => {
  const { view } = await suggestedCsv([
    'Date,Description,Account,Amount,Currency',
    '2026-12-19,Market,Canadian source,-15.00,CAD',
    '2026-12-20,Cafe,Other source,-5.00,USD',
  ].join('\n'));
  const file = view.show();
  assert.equal(file.button(useCadOrigin), undefined);
  const [canadian, other] = ['Canadian source', 'Other source'].map((label) => file.checklist.groups.find((group) => group.label === label));
  assert.ok(canadian && other);
  file.checklist.onSelect(canadian);
  const compatible = view.show();
  assert.ok(compatible.button(useCadOrigin));
  compatible.checklist.onSelect(other);
  compatible.button(useCadOrigin).onPress();
  assert.equal(view.show().button(useCadOrigin), undefined);
  assert.equal(view.show().accountPicker.selectedId, null);
  assert.deepEqual(view.requests, []);
});

test('remapping CSV amount and currency columns rechecks the originating-account suggestion', async () => {
  const { view } = await suggestedCsv('Date,Description,Amount (CAD),Settlement (USD),File units\n2026-12-19,Market,-15.00,-10.00,USD');
  const first = view.show();
  assert.ok(first.button(useCadOrigin));
  const { columns } = first.columnMapping;
  first.columnMapping.onChange({ ...columns, currency: 4 });
  assert.equal(view.show().button(useCadOrigin), undefined);
  view.show().columnMapping.onChange({ ...columns, amount: 3 });
  assert.equal(view.show().button(useCadOrigin), undefined);
  view.show().columnMapping.onChange(columns);
  assert.ok(view.show().button(useCadOrigin));
  assert.deepEqual(view.requests, []);

  const protectedColumn = await suggestedCsv('Date,Description,Amount,Currency,Other units\n2026-12-19,Market,-15.00,USD,CAD');
  const protectedReview = protectedColumn.view.show();
  protectedReview.columnMapping.onChange({ ...protectedReview.columnMapping.columns, currency: 4 });
  assert.equal(protectedColumn.view.show().button(useCadOrigin), undefined);
});

test('an unrelated route, invalidated access or a replacement sign-in retires the suggestion', () => {
  for (const retire of [
    (view) => view.suggestDestination(account, 'account-detail', 'activity'),
    (view) => view.suggestDestination(account, 'account-detail', null),
    (view) => view.rotateAccess(),
    (view) => { view.profile.data = { ...view.profile.data, household_id: 'new-home' }; },
    (view) => view.replaceReader('another-reader'),
    (view) => { view.replaceReader(null); view.show(); view.replaceReader('reader'); },
  ]) {
    const view = workflow();
    view.suggestDestination(account);
    retire(view);
    view.show();
    const result = view.show();
    assert.equal(result.button('Use Travel checking'), undefined);
    assert.deepEqual(view.requests, []);
  }
});

test('a hidden, changed or signed-out destination cannot be used by a stale suggestion press', () => {
  for (const change of [
    (view) => { view.accountRead.data = [{ ...account, is_hidden: true }]; view.show(); },
    (view) => { view.accountRead.data = [{ ...account, currency: 'CAD' }]; view.show(); },
    (view) => view.rotateAccess(),
    (view) => view.replaceReader(null),
  ]) {
    const view = workflow();
    view.suggestDestination(account);
    view.show();
    const button = view.show().button('Use Travel checking');
    assert.ok(button);
    change(view);
    button.onPress();
    view.show();
    const after = view.show();
    assert.equal(after.accountPicker?.selectedId ?? null, null);
    assert.deepEqual(view.requests, []);
  }
});

test('a first single-account statement shows the next step without skipping consent', async () => {
  const view = workflow([account], 'Date,Description,Amount\n2026-12-16,Market,-12.00');
  await view.show().button('Choose statement file').onPress();
  const chosen = view.show();
  assert.match(chosen.text, /Choose where these transactions belong under Destination account/);
  chosen.accountPicker.onSelect(account);
  const destination = view.show();
  assert.match(destination.text, /Confirm this file under Source account/);
  assert.equal(destination.button('Preview import'), undefined);
  assert.equal(destination.singleAccount['aria-checked'], false);
  assert.deepEqual(view.requests, []);
  destination.singleAccount.onPress();
  assert.match(view.show().text, /Finish checking the date and amount settings under Statement format/);
  view.show().control('positive-inflow').onChange('positive-inflow');
  const ready = view.show();
  assert.match(ready.text, /Select Preview import to check for existing matches/);
  assert.equal(ready.button('Preview import').disabled, false);
  assert.deepEqual(view.requests, []);
});

test('statement and destination headings give large text the card width without changing the import', () => {
  for (const os of ['web', 'android', 'ios']) {
    const dimensions = { width: 320, fontScale: os === 'web' ? 1 : 2 };
    const view = workflow([], statement, dimensions, os);
    const measure = (width) => view.show().headingRow.onLayout({ nativeEvent: { layout: { width } } });
    if (os === 'web') view.show().textScaleProbe.onLayout({ nativeEvent: { layout: { width: 32 } } });
    measure(270);
    const narrow = view.show();
    assert.deepEqual(narrow.icons, []);
    assert.equal(narrow.importCards.length, 2);
    for (const card of narrow.importCards) assert.match(card, /p-\[12px\]/);
    assert.ok(narrow.section('Statement file'));
    assert.ok(narrow.section('Destination account'));
    assert.ok(narrow.button('Choose statement file'));
    assert.ok(narrow.button('Add manual account'));
    dimensions.width = 760;
    measure(660);
    assert.deepEqual(view.show().icons, ['document-text-outline', 'wallet-outline']);
    measure(340);
    assert.deepEqual(view.show().icons, []);
    if (os === 'web') view.show().textScaleProbe.onLayout({ nativeEvent: { layout: { width: 16 } } });
    else dimensions.fontScale = 1;
    assert.deepEqual(view.show().icons, ['document-text-outline', 'wallet-outline']);
    assert.deepEqual(view.requests, []);
  }
});

test('statement format controls use the measured card width and browser text scale', async () => {
  const view = workflow([account], statement, { width: 1200, fontScale: 1 });
  await view.show().button('Choose statement file').onPress();
  view.show().accountPicker.onSelect(account);
  const layout = (width) => view.show().formatLayout.onLayout({ nativeEvent: { layout: { width } } });
  const scale = (width) => view.show().textScaleProbe.onLayout({ nativeEvent: { layout: { width } } });
  layout(900);
  scale(16);
  assert.equal(view.show().formatLayout.className, 'flex-row');
  assert.equal(view.show().control('mdy').columns, undefined);
  scale(32);
  assert.equal(view.show().formatLayout.className, 'gap-4');
  assert.equal(view.show().control('mdy').columns, undefined);
  layout(360);
  assert.equal(view.show().control('mdy').columns, 1);
  assert.equal(view.show().control('positive-inflow').columns, 1);
  assert.equal(view.show().control('decimal-point').columns, 1);
  assert.deepEqual(view.requests, []);
});

test('a first CSV stays open through account setup and requires an explicit destination before preview', async () => {
  for (const os of ['web', 'ios', 'android']) {
    const accounts = [];
    const view = workflow(accounts, statement, undefined, os);
    await view.show().button('Choose statement file').onPress();
    view.show().control('mdy').onChange('mdy');
    view.show().control('positive-inflow').onChange('positive-inflow');
    const empty = view.show();
    assert.equal(empty.overlaps, undefined);
    assert.match(empty.text, /Add an account under Destination account/);
    assert.equal(empty.button('Preview import').disabled, true);
    empty.button('Add manual account').onPress();
    assert.equal(view.modalOpeners[0].href, '/account/new');
    assert.equal(view.takeAccountSuggestion(), undefined);
    accounts.push(account);
    view.rotateAccess();
    const back = view.show();
    assert.equal(view.focus.at(-1), 'destination');
    assert.equal(back.section('Statement file').detail, 'travel.csv');
    assert.match(back.text, /Choose where these transactions belong under Destination account/);
    assert.equal(back.button('Preview import').disabled, true);
    assert.equal(back.control('mdy').value, 'mdy');
    assert.equal(back.control('positive-inflow').value, 'positive-inflow');
    assert.equal(view.requests.length, 0);
    back.button('Choose account').onPress();
    view.show().accountPicker.onSelect(account);
    view.show().accountPicker.onClose();
    view.show().button('Preview import').onPress();
    assert.equal(view.requests[0].input.accountId, account.id);
    assert.equal(view.requests[0].input.rows[0].date, '2026-03-04');
    assert.equal(view.requests[0].approval, undefined);
  }
});

test('resuming a statement discards old posting authority even when the original destination still exists', async () => {
  const accounts = [account];
  const view = workflow(accounts, statement + '\r\n03/09/2026;New source;Other account;-11.11;USD');
  await view.show().button('Choose statement file').onPress();
  const { checklist } = view.show();
  checklist.onSelect(checklist.groups[0]);
  view.show().accountPicker.onSelect(account);
  view.show().control('mdy').onChange('mdy');
  view.show().control('positive-inflow').onChange('positive-inflow');
  view.show().button('Preview import').onPress();
  const rows = view.requests[0].input.rows;
  await view.complete({ plan: { rows, toImport: rows, duplicates: [], possibleMatches: [], pendingMatches: [] },
    imported: 0, changed: false });
  assert.ok(view.show().button('Import 2 transactions'));
  view.show().button('Add manual account').onPress();
  accounts.push({ ...account, id: 'second', name: 'Second account' });
  view.rotateAccess();
  const back = view.show();
  assert.equal(back.section('Statement file').detail, 'travel.csv');
  assert.equal(back.button('Import 2 transactions'), undefined);
  assert.equal(back.checklist.mappings.get(checklist.groups[0].value).outcome, undefined);
  assert.equal(back.checklist.mappings.get(checklist.groups[0].value).destination.id, account.id);
  assert.ok(back.button('Choose account'));
  assert.equal(back.button('Preview import').disabled, true);
  assert.equal(view.requests.length, 1);
  accounts.push({ ...account, id: 'third' });
  view.rotateAccess();
  assert.ok(view.show().button('Choose statement file'));
});

test('CSV can open manual account setup without replacing its destination or posting', async () => {
  for (const os of ['android', 'web']) {
    const later = { ...account, id: 'new', name: 'New savings' };
    const accounts = [account];
    const view = workflow(accounts, statement, undefined, os);
    await view.show().button('Choose statement file').onPress();
    view.show().button('Choose account').onPress();
    let screen = view.show();
    assert.equal(screen.accountPicker.visible, true);
    assert.equal(screen.button('Add manual account').disabled, true);
    screen.button('Add manual account').onPress();
    assert.equal(view.modalOpeners.length, 0);
    screen.accountPicker.onSelect(account);
    screen.accountPicker.onClose();
    view.show().control('mdy').onChange('mdy');
    view.show().control('positive-inflow').onChange('positive-inflow');

    screen = view.show();
    const trigger = {};
    const fallback = {};
    screen.button('Add manual account').ref.current = trigger;
    screen.button('Change account').ref.current = fallback;
    assert.equal(screen.button('Add manual account').variant, 'ghost');
    screen.button('Add manual account').onPress();
    const [modal] = view.modalOpeners;
    assert.equal(modal.href, '/account/new');
    assert.equal(modal.opener, trigger);
    assert.equal(modal.fallback(), fallback);
    assert.equal(view.guarded, true);
    assert.equal(view.requests.length, 0);

    accounts.push(later);
    screen = view.show();
    assert.equal(screen.section('Statement file').detail, 'travel.csv');
    assert.equal(screen.section('Destination account').detail, 'Travel checking · USD');
    assert.equal(screen.control('mdy').value, 'mdy');
    assert.equal(screen.control('positive-inflow').value, 'positive-inflow');
    assert.equal(screen.accountPicker.selectedId, account.id);
    assert.equal(view.requests.length, 0);
    screen.button('Change account').onPress();
    screen = view.show();
    assert.deepEqual(screen.accountPicker.accounts, [later, account]);
    screen.accountPicker.onSelect(later);
    screen.accountPicker.onClose();
    view.show().button('Preview import').onPress();
    assert.equal(view.requests[0].input.accountId, later.id);
    assert.equal(view.requests[0].input.rows[0].date, '2026-03-04');
    assert.equal(view.requests[0].approval, undefined);
  }
});

test('review asks for an ambiguous date and can revisit possible matches after importing the confirmed rows', async () => {
  const view = workflow();
  await view.show().button('Choose statement file').onPress();
  view.show().accountPicker.onSelect(account);
  view.show().control('positive-inflow').onChange('positive-inflow');
  let screen = view.show();
  assert.equal(screen.control('mdy').value, '');
  assert.equal(screen.button('Preview import').disabled, true);
  screen.button('Preview import').onPress();
  assert.equal(view.requests.length, 0);

  screen.control('mdy').onChange('mdy');
  screen = view.show();
  screen.button('Preview import').onPress();
  const [preview] = view.requests;
  const [ready, possible] = preview.input.rows;
  assert.deepEqual(preview.input.rows.map(({ line, date, amountCents }) => [line, date, amountCents]),
    [[2, '2026-03-04', -5405], [3, '2026-04-05', -1980]]);
  const plan = { toImport: [ready], duplicates: [], possibleMatches: [possible], pendingMatches: [], rows: preview.input.rows };
  await view.complete({ plan, imported: 0, changed: false });
  const commit = view.show().button('Import 1 transaction');
  commit.onPress();
  commit.onPress();
  assert.equal(view.requests.length, 2);
  assert.deepEqual(view.requests[1].approval, { approved: [2], reviewedPossible: [3], reviewedPending: [], overrides: [] });
  await view.complete({ plan, imported: 1, changed: false });
  assert.equal(view.show().checkIn, undefined);
  view.show().button('Preview again').onPress();
  assert.equal(view.requests.length, 3);
  assert.equal(view.requests[2].approval, undefined);
  assert.deepEqual(view.requests[2].input.rows, preview.input.rows);
});

async function previewCheckInStatement(platform, { skipped = false, labelledSource = false } = {}) {
  const header = 'Date,Description,Amount,Currency';
  const transactions = [
    '2026-12-14,Private store,-12.65,USD',
    '2026-12-15,Private refund,4.00,USD',
    ...(skipped ? ['2026-12-16,Skipped charge,-3.00,EUR'] : []),
  ];
  const csv = (labelledSource ? [header + ',Account', ...transactions.map((row) => row + ',Checking')]
    : [header, ...transactions]).join('\n');
  const view = workflow([account], csv, { width: 320, fontScale: 2 }, platform);
  await view.show().button('Choose statement file').onPress();
  view.show().accountPicker.onSelect(account);
  if (!labelledSource) view.show().singleAccount.onPress();
  view.show().control('positive-inflow').onChange('positive-inflow');
  view.show().button('Preview import').onPress();
  assert.equal(view.show().checkIn, undefined);
  const { rows } = view.requests.at(-1).input;
  return { view, rows, plan: { rows, toImport: rows, duplicates: [], possibleMatches: [], pendingMatches: [] } };
}

test('only a confirmed complete single-account bank CSV exposes an optional check-in in the receipt', async () => {
  for (const platform of ['web', 'ios', 'android']) {
    const { view, plan } = await previewCheckInStatement(platform);
    await view.complete({ plan, imported: 0, changed: false });
    assert.equal(view.show().checkIn, undefined);
    view.show().button('Import 2 transactions').onPress();
    assert.equal(view.show().checkIn, undefined);
    await view.complete({ plan, imported: 2, changed: false });
    const receipt = view.show();
    assert.ok(receipt.section('Imported 2 transactions'));
    const { isCurrentSession, sessionScope, ...props } = receipt.checkIn;
    assert.equal(sessionScope, view.sessionScope);
    assert.deepEqual(props, { purpose: 'statement', viewer: 'reader', disabled: false });
    assert.equal(isCurrentSession(), true);
    const nextFile = Promise.withResolvers();
    view.choose(nextFile.promise);
    const selection = receipt.button('Import another file').onPress();
    assert.equal(isCurrentSession(), false);
    assert.equal(view.show().checkIn.disabled, true);
    nextFile.resolve(null);
    await selection;
    assert.equal(view.show().checkIn.disabled, false);
    view.replaceReader(null);
    assert.equal(isCurrentSession(), false);
    assert.equal(view.show().checkIn, undefined);
  }
});

test('a complete CSV with an account column can be imported without offering a check-in', async () => {
  const { view, plan } = await previewCheckInStatement('web', { labelledSource: true });
  await view.complete({ plan, imported: 0, changed: false });
  view.show().button('Import 2 transactions').onPress();
  await view.complete({ plan, imported: 2, changed: false });
  assert.ok(view.show().section('Imported 2 transactions'));
  assert.equal(view.show().checkIn, undefined);
});

test('skipped rows, pending review, and uncertain or incomplete saves never offer a check-in', async () => {
  for (const outcome of ['skipped', 'possible', 'pending', 'partial', 'changed', 'uncertain', 'duplicate only']) {
    const { view, rows, plan } = await previewCheckInStatement('web', { skipped: outcome === 'skipped' });
    const [first, second] = rows;
    if (outcome === 'possible' || outcome === 'pending') {
      plan.toImport = [first];
      if (outcome === 'possible') plan.possibleMatches = [second];
      else plan.pendingMatches = [second];
    }
    if (outcome === 'duplicate only') {
      plan.toImport = [];
      plan.duplicates = rows;
    }
    await view.complete({ plan, imported: 0, changed: false });
    if (plan.toImport.length > 0) {
      const button = plan.toImport.length === 1 ? 'Import 1 transaction' : 'Import 2 transactions';
      view.show().button(button).onPress();
      if (outcome === 'uncertain') {
        view.backend.import = () => { throw new Error('Mintea couldn’t confirm the import.'); };
        await view.runRequest();
      } else {
        await view.complete({ plan, imported: outcome === 'partial' ? 1 : plan.toImport.length, changed: outcome === 'changed' });
      }
    }
    assert.equal(view.show().checkIn, undefined, outcome);
  }
});

test('standard Monarch and Mint exports preview both signs and keep exact matches out of the write approval', async () => {
  for (const [header, purchase, refund, direction] of [
    ['Date,Merchant,Category,Account,Original Statement,Notes,Amount,Tags',
      '2026-12-16,Corner market,Groceries,Checking,POS MARKET,personal note,-28.50,Home',
      '2026-12-17,Market return,Groceries,Checking,POS REFUND,,4.70,', 'positive-inflow'],
    ['Date,Description,Original Description,Amount,Transaction Type,Category,Account Name,Labels,Notes',
      '12/16/2026,Corner market,POS MARKET,28.50,debit,Groceries,Checking,Home,personal note',
      '12/17/2026,Market return,POS REFUND,4.70,credit,Groceries,Checking,,', 'direction-column'],
  ]) {
    const view = workflow([account], [header, purchase, refund].join('\r\n'));
    assert.match(view.show().section('Statement file').detail, /CSV \(including Apple Card, Monarch Money or Rocket Money\)/);
    await view.show().button('Choose statement file').onPress();
    view.show().accountPicker.onSelect(account);
    const current = view.show();
    assert.equal(current.control(direction).value, direction);
    assert.equal(current.button('Preview import').disabled, false);
    assert.equal(current.button('Import 2 transactions'), undefined);
    assert.match(current.text, /Details in your CSV.*Categories · 2 rows.*Notes · 1 row.*Tags · 1 row/);
    assert.doesNotMatch(current.text, /personal note/);
    current.button('Preview import').onPress();
    const [preview] = view.requests;
    assert.deepEqual(preview.input.rows, [
      { line: 2, date: '2026-12-16', amountCents: -2850, description: 'Corner market', originalDescription: 'POS MARKET' },
      { line: 3, date: '2026-12-17', amountCents: 470, description: 'Market return', originalDescription: 'POS REFUND' },
    ]);
    const [duplicate, fresh] = preview.input.rows;
    await view.complete({ plan: { toImport: [fresh], duplicates: [duplicate], possibleMatches: [], pendingMatches: [], rows: preview.input.rows },
      imported: 0, changed: false });
    const reviewed = view.show();
    assert.match(reviewed.text, /Categories · 1 row/);
    assert.doesNotMatch(reviewed.text, /Notes ·|Tags ·/);
    assert.equal(view.requests.length, 1);
    reviewed.button('Import 1 transaction').onPress();
    assert.deepEqual(view.requests[1].approval.approved, [3]);
    await view.complete({ plan: { toImport: [fresh], duplicates: [duplicate], possibleMatches: [], pendingMatches: [], rows: preview.input.rows },
      imported: 1, changed: false });
    assert.equal(view.show().checkIn, undefined);
    view.show().button('Review account in Activity').onPress();
    assert.deepEqual(view.destinations, [{ pathname: '/(tabs)/transactions', params: { accountId: account.id, review: '1', resetFilters: '1' } }]);
  }
});

async function previewCategoryFile() {
  const view = workflow([account], [
    'Date,Merchant,Category,Account,Original Statement,Notes,Amount,Tags',
    '2026-12-13,Bakery,Restaurants,Checking,BAKE,source-only,-18.56,private',
    '2026-12-14,Bakery,Restaurants,Checking,BAKE RETURN,,5.78,',
    '2026-12-16,Store,Groceries,Checking,STORE,,-68.95,',
    '2026-12-16,Market,Groceries,Checking,MARKET,,-69.95,',
  ].join('\n'));
  view.tree.data = [{ id: 'food', household_id: 'home', name: 'Dining', type: 'expense', categories:
    ['Groceries', 'Restaurants'].map((name) => ({ id: name.toLowerCase(), name, group_id: 'food', household_id: 'home',
      system_key: null, updated_at: '2026-12-10T15:33:05.123456Z' })) }];
  await view.show().button('Choose statement file').onPress();
  view.show().accountPicker.onSelect(account);
  assert.equal(view.show().categories, undefined);
  view.show().button('Preview import').onPress();
  const rows = view.requests[0].input.rows;
  const plan = { rows, toImport: rows.slice(0, 2), duplicates: [rows[2]], possibleMatches: [rows[3]], pendingMatches: [] };
  await view.complete({ plan, changed: false, imported: 0 });
  return { view, plan };
}

test('category choices apply only to the reviewed rows and reveal what still stays in the statement', async () => {
  const { view, plan } = await previewCategoryFile();
  const initial = view.show();
  assert.equal(initial.categories.choices.size, 0);
  assert.deepEqual(initial.categories.suggestions.map(({ source, lines }) => [source, lines]), [['Restaurants', [2, 3]]]);
  assert.match(initial.text, /What stays in the CSV.*Categories · 2 rows/);
  initial.categories.onToggle(initial.categories.suggestions[0]);
  const selected = view.show();
  assert.equal(selected.categories.selectedCount, 2);
  assert.deepEqual([...selected.preview.categories], [[2, 'Restaurants'], [3, 'Restaurants']]);
  assert.doesNotMatch(selected.text, /Categories ·/);
  assert.match(selected.text, /Notes · 1 row.*Tags · 1 row/);
  selected.button('Import 2 transactions').onPress();
  const { approval } = view.requests.at(-1);
  assert.deepEqual(approval.categoryReview, {
    destination: { name: account.name, household_id: 'home', owner_user_id: 'reader', visibility: 'private', type: 'depository' },
    assignments: [2, 3].map((line) => ({ line, categoryId: 'restaurants', name: 'Restaurants',
      updatedAt: '2026-12-10T15:33:05.123456Z', groupId: 'food', groupName: 'Dining', groupType: 'expense' })),
  });
  assert.doesNotMatch(JSON.stringify(approval), /source-only|Groceries/);
  await view.complete({ plan, changed: false, imported: 2 });
  assert.equal(view.show().categories, undefined);
  assert.ok(view.show().button('Review account in Activity'));
});

test('CSV transfer guidance follows newly included visible rows through preview and a confirmed receipt', async () => {
  for (const imported of [3, 2]) {
    const view = workflow([account], [
      'Date,Description,Category,Amount,Hidden',
      '2026-12-11,Card payment,Credit Card Payment,-100,no',
      '2026-12-12,Previously imported,Transfer,100,no',
      '2026-12-13,Already excluded,Transfer,25,yes',
      '2026-12-14,Market,Groceries,-40,no',
    ].join('\n'));
    await view.show().button('Choose statement file').onPress();
    view.show().accountPicker.onSelect(account);
    view.show().singleAccount.onPress();
    view.show().control('positive-inflow').onChange('positive-inflow');
    const preview = view.show().button('Preview import');
    assert.equal(preview.disabled, false);
    preview.onPress();
    const { rows } = view.requests[0].input;
    assert.deepEqual(rows.map(({ transferCandidate, hidden }) => [Boolean(transferCandidate), Boolean(hidden)]),
      [[true, false], [true, false], [true, true], [false, false]]);
    const plan = { rows, toImport: rows.slice(2), duplicates: [rows[1]], possibleMatches: [rows[0]], pendingMatches: [] };
    await view.complete({ plan, changed: false, imported: 0 });
    assert.doesNotMatch(view.show().previewText(), /Reports will treat them as income or spending/);

    view.show().preview.onOverride(2);
    const reviewed = view.show();
    assert.match(reviewed.previewText(), /Reports will treat them as income or spending.*choose a transfer category.*Match transfer/);
    reviewed.button('Import 3 transactions').onPress();
    const { approval } = view.requests.at(-1);
    assert.deepEqual(approval.approved, [2, 4, 5]);
    assert.deepEqual(approval.overrides, [2]);
    assert.equal(approval.categoryReview, undefined);

    await view.complete({ plan, changed: false, imported });
    const receipt = view.show();
    if (imported === 3) {
      assert.match(receipt.text, /marked 1 imported entry as a transfer.*income or spending.*choose a transfer category.*Match transfer/);
      assert.ok(receipt.button('Review account in Activity'));
    } else {
      assert.doesNotMatch(receipt.text, /Your file marked/);
    }
  }
});

test('a category revision, failed refresh or changed ledger cannot replace a reviewed assignment', async () => {
  const { view, plan } = await previewCategoryFile();
  const { categories } = view.show();
  categories.onToggle(categories.suggestions[0]);
  view.tree.isFetching = true;
  assert.equal(view.show().button('Import 2 transactions').disabled, true);
  view.tree.isFetching = false;
  view.tree.isError = true;
  view.show().button('Import 2 transactions').onPress();
  assert.equal(view.requests.length, 1);
  view.tree.isError = false;
  view.tree.data[0].categories[1].updated_at = '2026-12-10T15:33:05.123457Z';
  const stale = view.show();
  assert.equal(stale.categories.stale, true);
  assert.equal(stale.button('Import 2 transactions').disabled, true);
  stale.button('Import 2 transactions').onPress();
  assert.equal(view.requests.length, 1);
  stale.categories.onClear();
  const fresh = view.show();
  fresh.categories.onToggle(fresh.categories.suggestions[0]);
  view.show().button('Import 2 transactions').onPress();
  assert.equal(view.requests.at(-1).approval.categoryReview.assignments[0].updatedAt, '2026-12-10T15:33:05.123457Z');
  await view.complete({ plan, imported: 0, changed: true });
  assert.equal(view.show().categories.choices.size, 0);
  assert.match(view.show().error.message, /ledger changed/);
});

test('an included possible match cannot silently acquire an earlier category selection', async () => {
  const { view } = await previewCategoryFile();
  const current = view.show();
  current.preview.onOverride(5);
  const expanded = view.show();
  const groceries = expanded.categories.suggestions.find(({ source }) => source === 'Groceries');
  assert.deepEqual(groceries.lines, [5]);
  expanded.categories.onToggle(groceries);
  view.show().preview.onOverride(5);
  const reduced = view.show();
  assert.equal(reduced.categories.stale, true);
  assert.equal(reduced.button('Import 2 transactions').disabled, true);
  reduced.categories.onClear();
  view.show().button('Import 2 transactions').onPress();
  assert.equal(view.requests.at(-1).approval.categoryReview, undefined);
  assert.deepEqual(view.requests.at(-1).approval.overrides, []);
});

const bankLetterhead = [
  'Statement for December',
  'Account;"Private account; 123456789"',
  '',
  'Date;Description;Amount',
  '2026-12-19T23:45:00-08:00;"Train; ticket";-12,80',
  '2026-12-20;"Book\nshop";-24,50',
  '2026-12-21;Lunch;-8,70',
].join('\n');

test('confirming a later CSV header keeps the original line numbers and privately skips only the statement details', async () => {
  for (const os of ['web', 'ios', 'android']) {
    const view = workflow([account], bankLetterhead, { width: 320, fontScale: 1.4 }, os);
    await view.show().button('Choose statement file').onPress();
    const header = view.show();
    assert.equal(view.focus.at(-1), 'header');
    assert.match(header.section('Check the header row').detail, /line 4/);
    assert.match(header.text, /3 rows to review .*First transaction on line 5/);
    assert.doesNotMatch(header.text, /123456789|Private account|Train|Lunch/);
    assert.equal(header.columnMapping, undefined);
    assert.equal(header.button('Preview import'), undefined);
    assert.deepEqual(view.requests, []);
    header.button('Use line 4 as the header').onPress();
    const selected = view.show();
    assert.equal(view.focus.at(-1), 'file');
    assert.deepEqual(selected.columnMapping.header, ['Date', 'Description', 'Amount']);
    assert.equal(selected.singleAccount['aria-checked'], false);
    selected.accountPicker.onSelect(account);
    view.show().singleAccount.onPress();
    view.show().control('positive-inflow').onChange('positive-inflow');
    const ready = view.show();
    assert.equal(ready.button('Preview import').disabled, false);
    assert.deepEqual(view.requests, []);
    ready.button('Preview import').onPress();
    const { input, approval } = view.requests[0];
    assert.equal(approval, undefined);
    assert.doesNotMatch(JSON.stringify(input), /123456789|Private account|Statement for December/);
    assert.deepEqual(input.rows.map(({ line, date, amountCents }) => [line, date, amountCents]), [
      [5, '2026-12-19', -1280], [6, '2026-12-20', -2450], [8, '2026-12-21', -870],
    ]);
  }
});

test('canceling a replacement header keeps the prior review and a retired confirmation cannot switch files', async () => {
  const view = workflow();
  await view.show().button('Choose statement file').onPress();
  view.show().accountPicker.onSelect(account);
  view.show().control('positive-inflow').onChange('positive-inflow');
  view.show().control('mdy').onChange('mdy');
  const prior = view.show();
  view.choose({ name: 'letterhead.csv', text: bankLetterhead });
  await prior.button('Choose another file').onPress();
  const candidate = view.show();
  const retired = candidate.button('Use line 4 as the header').onPress;
  prior.button('Preview import').onPress();
  assert.equal(view.requests.length, 0);
  candidate.button('Cancel file selection').onPress();
  retired();
  assert.equal(view.focus.at(-1), 'picker');
  assert.equal(view.show().section('Statement file').detail, 'travel.csv');
  assert.equal(view.show().control('mdy').value, 'mdy');
  await view.show().button('Choose another file').onPress();
  retired();
  const second = view.show();
  assert.ok(second.section('Check the header row'));
  second.button('Use line 4 as the header').onPress();
  assert.equal(view.show().confirmation.title, 'Discard changes?');
  view.show().button('Keep editing').onPress();
  assert.equal(view.show().section('Statement file').detail, 'travel.csv');
  assert.deepEqual(view.requests, []);
});

test('keeping edits after accepting a replacement header restores the remounted file picker', async () => {
  for (const outcome of ['keep', 'moved focus', 'discard']) {
    const view = workflow();
    const { document, FocusControl } = view;
    await view.show().button('Choose statement file').onPress();
    view.show().accountPicker.onSelect(account);
    view.show().control('mdy').onChange('mdy');
    view.choose({ name: 'letterhead.csv', text: bankLetterhead });
    await view.show().button('Choose another file').onPress();
    const header = new FocusControl();
    header.focus();
    view.show().button('Use line 4 as the header').onPress();
    header.isConnected = false;
    document.activeElement = document.body;

    const keep = new FocusControl();
    const dialog = view.show((button) => { button('Keep editing').ref.current = keep; });
    assert.equal(document.activeElement, keep);
    const elsewhere = new FocusControl();
    if (outcome === 'moved focus') elsewhere.focus();
    dialog.button(outcome === 'discard' ? 'Discard changes' : 'Keep editing').onPress();
    keep.isConnected = false;
    if (document.activeElement === keep) document.activeElement = document.body;

    const picker = new FocusControl();
    view.show((button) => button('Choose another file').ref(picker));
    assert.equal(document.activeElement, outcome === 'keep' ? picker : outcome === 'moved focus' ? elsewhere : document.body, outcome);
    assert.equal(view.show().section('Statement file').detail, outcome === 'discard' ? 'letterhead.csv' : 'travel.csv');
    if (outcome === 'discard') assert.equal(view.focus.at(-1), 'file');
    assert.deepEqual(view.requests, []);
  }
});

test('back from a replacement header can keep editing or discard the dirty previous file', async () => {
  for (const os of ['web', 'ios']) {
    const view = workflow([account], statement, undefined, os);
    await view.show().button('Choose statement file').onPress();
    view.show().accountPicker.onSelect(account);
    view.show().control('mdy').onChange('mdy');
    view.choose({ name: 'letterhead.csv', text: bankLetterhead });
    await view.show().button('Choose another file').onPress();
    const swipe = { type: 'POP', target: 'root-stack' };
    const back = () => os === 'web' ? view.browserBack() : view.remove(swipe);
    back();
    const review = view.show();
    assert.equal(review.confirmation.title, 'Discard changes?');
    assert.equal(review.button('Use line 4 as the header').disabled, true);
    assert.deepEqual(view.departures, []);
    review.button('Keep editing').onPress();
    assert.equal(view.show().confirmation, undefined);
    assert.ok(view.show().section('Check the header row'));
    view.show().button('Cancel file selection').onPress();
    assert.equal(view.show().section('Statement file').detail, 'travel.csv');
    assert.equal(view.show().control('mdy').value, 'mdy');

    await view.show().button('Choose another file').onPress();
    back();
    view.show().button('Discard changes').onPress();
    const closing = view.show();
    if (os === 'ios') {
      assert.equal(closing.confirmation.visible, false);
      closing.confirmation.onDismiss();
      view.show();
    }
    assert.deepEqual(view.departures, [os === 'web' ? ['history', -1] : ['dispatch', swipe]]);
    assert.deepEqual(view.requests, []);
  }
});

test('a rejected preamble never becomes a manually mappable CSV header', async () => {
  for (const title of ['Statement for pending transactions', 'Statement,Pending only,December',
    'Account currency,EUR,Checking', 'Account,"Unclosed description']) {
    const view = workflow([account], title + '\nDate,Description,Amount\n2026-12-19,Tea,-4.50');
    await view.show().button('Choose statement file').onPress();
    const file = view.show();
    assert.equal(file.section('Check the header row'), undefined);
    assert.match(file.error.message, /statement header on line 2.*Keep currency and pending status in the table/);
    assert.equal(file.columnMapping, undefined);
    assert.equal(file.button('Preview import'), undefined);
    assert.deepEqual(view.requests, []);
  }
});

test('a later table after a dated row blocks the preview before any mapping or write', async () => {
  for (const start of ['Datum,Text,Betrag\n2026-12-19,Tea,-4.50',
    'Date,Description,Amount\n2026-12-19,Tea,-4.50',
    'Opening balance,100.00,\nStatus,Pending,2026-12-21,1234']) {
    const view = workflow([account], start + '\nDate,Description,Amount (EUR)\n2026-12-22,Rail,-10.00');
    await view.show().button('Choose statement file').onPress();
    const file = view.show();
    assert.match(file.error?.message ?? '', /statement header on line 3.*Keep currency and pending status/);
    assert.equal(file.columnMapping, undefined);
    assert.equal(file.button('Preview import'), undefined);
    assert.deepEqual(view.requests, []);
  }
});

test('a dated section notice after a custom purchase stops before column mapping or preview', async () => {
  for (const notice of ['Status,Pending,2026-12-21,1234', 'Account currency,2026-12-21,EUR',
    '2026-12-21,Posting status,Pending', '2026-12-21,Statement currency,EUR', '2026-12-21,Pending transactions only,1234',
    '2026-12-21,Statement currency: Swiss francs,1234', '2026-12-21,Account currency code: 新台幣,1234']) {
    const view = workflow([account], [
      'Datum,Text,Betrag', '2026-12-19,Tea,-4.50', notice, '2026-12-22,Rail,-10.00',
    ].join('\n'));
    await view.show().button('Choose statement file').onPress();
    const file = view.show();
    assert.match(file.error?.message ?? '', /details on line 3.*Keep currency and pending status/);
    assert.equal(file.columnMapping, undefined);
    assert.equal(file.button('Preview import'), undefined);
    assert.deepEqual(view.requests, []);
  }
});

test('ambiguous currency and pending notices never reach preview or initiate an import', async () => {
  for (const text of [
    'Date,Description,Amount,Currency\n2026-12-21,Account currency,1234,EUR\n2026-12-22,Tea,-2.50,',
    'Date,Description,Amount,Reference,Notes\n2026-12-21,Posting status,1234,REF-123,Pending\n2026-12-22,Tea,-2.50,REF-124,',
    'Date,Description,Amount (USD)\nDate,Description,Amount (EUR),2026-12-21\n2026-12-22,Tea,-2.50',
    'Processing transactions,December,Checking\nDatum,Text,Betrag\n2026-12-19,Train ticket,-12.80',
    'Date,Description,Amount\n2026-12-21,Transaction status: Pending,1234\n2026-12-22,Tea,-2.50',
  ]) {
    const view = workflow([account], text);
    await view.show().button('Choose statement file').onPress();
    const file = view.show();
    assert.match(file.error?.message ?? '', /Keep currency and pending status/, text);
    assert.equal(file.columnMapping, undefined);
    assert.equal(file.button('Preview import'), undefined);
    assert.deepEqual(view.requests, []);
  }
});

test('missing amounts on leading status memos leave the next valid row available for preview', async () => {
  const view = workflow([account], 'Description,Date,Amount\nStatus: Pending,2026-12-20\nRail,2026-12-21,-8.00');
  await view.show().button('Choose statement file').onPress();
  assert.equal(view.show().error, undefined);
  view.show().accountPicker.onSelect(account);
  view.show().singleAccount.onPress();
  view.show().control('positive-inflow').onChange('positive-inflow');
  const review = view.show();
  assert.deepEqual(review.preview.skipped.map(row => row.line), [2]);
  assert.deepEqual(review.preview.rows.map(row => row.line), [3]);
  assert.deepEqual(view.requests, []);
  review.button('Preview import').onPress();
  assert.deepEqual(view.requests[0].input.rows.map(row => [row.line, row.amountCents]), [[3, -800]]);
});

test('status and currency notices with unfamiliar headings stop before column mapping', async () => {
  for (const notice of ['Statement,Pending only,December', 'Account: Pending only,December,Checking', 'Account currency code,EUR,Checking']) {
    const view = workflow([account], notice + '\nDatum,Text,Betrag\n2026-12-19,Train ticket,-12.80');
    await view.show().button('Choose statement file').onPress();
    const file = view.show();
    assert.match(file.error.message, /details on line 1.*Keep currency and pending status in the table/);
    assert.equal(file.columnMapping, undefined);
    assert.equal(file.button('Preview import'), undefined);
    assert.deepEqual(view.requests, []);
  }
});

test('a recovered multi-account statement still needs a source and a stale account cannot accept the header', async () => {
  const text = 'Statement\nDate,Description,Account,Amount\n2026-12-25,Parking,Card,-5.25\n2026-12-25,Parking,Checking,-5.25';
  const view = workflow([account], text);
  await view.show().button('Choose statement file').onPress();
  view.show().button('Use line 2 as the header').onPress();
  const reviewed = view.show();
  assert.equal(reviewed.checklist.groups.length, 2);
  assert.equal(reviewed.checklist.selected, undefined);
  assert.deepEqual(view.requests, []);
  const other = workflow([account], text);
  await other.show().button('Choose statement file').onPress();
  const stale = other.show().button('Use line 2 as the header').onPress;
  other.replaceReader('new-reader');
  stale();
  assert.equal(other.show().checklist, undefined);
  assert.deepEqual(other.requests, []);
});

test('statement details above an Apple Card table retain card protections and physical line numbers', async () => {
  const card = { ...account, id: 'private-card', type: 'credit' };
  const view = workflow([card], 'Statement\n' + walletCsv);
  await view.show().button('Choose statement file').onPress();
  const review = view.show();
  assert.doesNotMatch(review.text, /Hidden Purchaser/);
  review.button('Use line 2 as the header').onPress();
  const result = view.show();
  assert.equal(result.cardReview.format, 'apple-card');
  assert.equal(result.columnMapping, undefined);
  assert.equal(result.cardReview.transactionDates.get(3), '2026-12-15');
  assert.equal(result.cardReview.paymentLines.has(6), true);
  assert.deepEqual(view.requests, []);
});

test('a canceled picker keeps a reviewed file but a failed replacement revokes its approval', async () => {
  const view = workflow();
  await view.show().button('Choose statement file').onPress();
  assert.equal(view.focus.at(-1), 'file');
  assert.equal(view.show().section('Statement file').headingRef, 'file');
  assert.match(view.show().text, /Choose a destination account to preview/);
  view.show().accountPicker.onSelect(account);
  assert.match(view.show().text, /Choose the date order/);
  view.show().control('mdy').onChange('mdy');
  assert.match(view.show().text, /under Amount signs/);
  view.show().control('positive-inflow').onChange('positive-inflow');
  view.show().button('Preview import').onPress();
  const rows = view.requests[0].input.rows;
  await view.complete({ plan: { toImport: rows, duplicates: [], possibleMatches: [], pendingMatches: [], rows },
    imported: 0, changed: false });
  const action = 'Import 2 transactions';
  assert.equal(view.show().button(action).disabled, false);
  view.choose(null);
  await view.show().button('Choose another file').onPress();
  assert.equal(view.focus.at(-1), 'picker');
  assert.equal(view.show().button(action).disabled, false);
  view.choose({ name: 'no-rows.csv', text: 'Date,Description,Amount' });
  await view.show().button('Choose another file').onPress();
  const failed = view.show();
  assert.equal(view.focus.at(-1), 'response');
  assert.match(failed.error.message, /previous file is still selected/);
  assert.equal(failed.section('Statement file').detail, 'travel.csv');
  assert.equal(failed.button(action), undefined);
  assert.equal(failed.button('Preview import').disabled, false);
  failed.button('Preview import').onPress();
  assert.equal(view.requests.length, 2);
  assert.equal(view.requests.at(-1).approval, undefined);
  assert.deepEqual(view.requests.at(-1).input.rows, rows);
});

test('detailed Rocket Money preview separates reused account numbers and explains source exclusions', async () => {
  const view = workflow([account], [
    'Date,Original Date,Account Type,Account Name,Account Number,Institution Name,Name,Custom Name,Amount,Description,Category,Note,Ignored From',
    '12/16/2026,12/14/2026,checking,Checking,9981,Harbor Bank,Market,Groceries,19.27,POS MARKET,Groceries,private note,Budgets',
    '12/17/2026,12/15/2026,checking,Checking,9981,Maple Bank,Market,,-4.70,POS REFUND,Groceries,,',
    '12/18/2026,12/16/2026,checking,Checking,9981,,Market,,-7.45,REFUND WITHOUT INSTITUTION,Groceries,,',
    '12/19/2026,12/17/2026,checking,Checking,9981,Harbor Bank,Market,,-3.24,REFUND WITH EXTRA COLUMN,Groceries,,,extra',
  ].join('\r\n'));
  await view.show().button('Choose statement file').onPress();
  const { checklist } = view.show();
  assert.equal(view.focus.at(-1), 'file');
  assert.equal(checklist.headingRef, 'file');
  assert.equal(view.show().section('Statement file').headingRef, undefined);
  assert.deepEqual(checklist.groups.map(({ institution, count }) => [institution, count]), [['Harbor Bank', 1], ['Maple Bank', 1]]);
  assert.equal(checklist.unassigned, 2);
  assert.match(checklist.unassignedGuidance, /original bank statement/);
  checklist.onSelect(checklist.groups[0]);
  assert.equal(view.focus.at(-1), 'destination');
  assert.equal(view.show().section('Destination account').headingRef, 'destination');
  view.show().accountPicker.onSelect(account);
  const current = view.show();
  assert.equal(current.button('Preview import').disabled, true);
  current.control('positive-outflow').onChange('positive-outflow');
  const formatted = view.show();
  assert.match(formatted.text, /Report exclusions · 1 row/);
  assert.match(formatted.text, /hide it in Activity/);
  assert.doesNotMatch(formatted.text, /private note|Budgets/);
  assert.deepEqual(formatted.preview.skipped, []);
  assert.deepEqual(formatted.preview.unassigned, [
    { line: 4, reason: 'Missing account details needed to distinguish this source' },
    { line: 5, reason: 'This row has a different number of columns from the header' },
  ]);
  assert.equal(view.requests.length, 0);
  formatted.button('Preview import').onPress();
  assert.equal(view.focus.at(-1), 'response');
  assert.deepEqual(view.requests[0].input.rows, [
    { line: 2, date: '2026-12-16', amountCents: -1927, description: 'Groceries', originalDescription: 'POS MARKET' },
  ]);
});

test('detailed Rocket Money import requires explicit selection when rows lack account details', async () => {
  const header = 'Date,Original Date,Account Type,Account Name,Account Number,Institution Name,Name,Amount,Description';
  const complete = '12/16/2026,12/14/2026,checking,Checking,9981,Harbor Bank,Market,19.27,POS MARKET';
  const incomplete = '12/17/2026,12/15/2026,checking,Checking,9981,,Market,-4.70,POS REFUND';
  const view = workflow([account], [header, complete, incomplete].join('\n'));
  await view.show().button('Choose statement file').onPress();
  const picked = view.show();
  assert.match(picked.text, /1 line is excluded because the source account is unclear/);
  assert.match(picked.text, /Complete rows are still available/);
  assert.equal(picked.preview, undefined);
  picked.button('Choose source account').onPress();
  const { sourcePicker } = view.show();
  assert.deepEqual(sourcePicker.groups.map(({ institution, count }) => [institution, count]), [['Harbor Bank', 1]]);
  sourcePicker.onSelect(sourcePicker.groups[0]);
  view.show().accountPicker.onSelect(account);
  view.show().control('positive-outflow').onChange('positive-outflow');
  const review = view.show();
  assert.deepEqual(review.preview.unassigned, [{ line: 3, reason: 'Missing account details needed to distinguish this source' }]);
  assert.equal(review.button('Preview import').disabled, false);
  review.button('Preview import').onPress();
  assert.deepEqual(view.requests[0].input.rows.map(({ line }) => line), [2]);

  const blocked = workflow([account], [header, incomplete].join('\n'));
  await blocked.show().button('Choose statement file').onPress();
  blocked.show().accountPicker.onSelect(account);
  const noSources = blocked.show();
  assert.match(noSources.text, /1 line is excluded because the source account is unclear/);
  assert.match(noSources.text, /Choose an original bank statement for one account/);
  assert.doesNotMatch(noSources.text, /Choose the source account for these transactions/);
  assert.equal(noSources.error.message, 'No rows identify a verified source account.');
  assert.ok(noSources.button('Choose original bank statement'));
  assert.equal(noSources.button('Choose source account'), undefined);
  assert.equal(noSources.button('Preview import'), undefined);
  assert.equal(blocked.requests.length, 0);
});

test('a mixed Rocket account type leaves no review or import action for the ambiguous source', async () => {
  const view = workflow([account], [
    'Date,Original Date,Account Type,Account Name,Account Number,Institution Name,Name,Amount,Description',
    '12/16/2026,12/14/2026,checking,Daily,9981,Harbor Bank,Market,19.27,POS MARKET',
    '12/17/2026,12/15/2026,savings,Daily,9981,Harbor Bank,Tea,4.25,POS TEA',
    '12/18/2026,12/16/2026,checking,Daily,9981,,Refund,-4.70,POS REFUND',
  ].join('\n'));
  await view.show().button('Choose statement file').onPress();
  view.show().accountPicker.onSelect(account);
  const blocked = view.show();
  assert.ok(blocked.button('Choose original bank statement'));
  assert.equal(blocked.button('Review unassigned rows'), undefined);
  assert.equal(blocked.button('Choose source account'), undefined);
  assert.equal(blocked.button('Preview import'), undefined);
  assert.equal(view.requests.length, 0);
});

test('Rocket recovery requires per-row verification and previews the same original file values', async () => {
  const header = 'Date,Original Date,Account Type,Account Name,Account Number,Institution Name,Name,Amount,Description';
  const complete = '12/16/2026,12/14/2026,checking,Checking,912345679981,Harbor Bank,Market,19.27,POS MARKET';
  const incomplete = '12/17/2026,12/15/2026,checking,Checking,912345679981,,Market 912345679981,-4.70,POS REFUND 912345679981';
  const alternative = { ...account, id: 'alternate-checking', name: 'Other account' };
  const view = workflow([account, alternative], [header, complete, incomplete].join('\n'), undefined, 'ios');
  await view.show().button('Choose statement file').onPress();
  assert.equal(view.show().button('Review unassigned rows'), undefined);
  view.show().button('Choose source account').onPress();
  const picker = view.show().sourcePicker;
  picker.onSelect(picker.groups[0]);
  view.show().accountPicker.onSelect(account);
  view.show().control('positive-outflow').onChange('positive-outflow');
  view.show().button('Review unassigned rows').onPress();
  assert.equal(view.focus.at(-1), 'rocket-review');
  const candidate = view.show().rocketRow(3);
  assert.equal(candidate['aria-checked'], false);
  assert.doesNotMatch(candidate.accessibilityLabel, /912345679981/);
  candidate.onPress();
  assert.equal(view.show().rocketRow(3)['aria-checked'], true);
  assert.equal(view.show().button('Preview import').disabled, true, 'description-number review still applies');
  view.show().accountPicker.onSelect(alternative);
  assert.equal(view.show().rocketRow(3), undefined, 'changing the destination retires the confirmations');
  view.show().accountPicker.onSelect(account);
  view.show().button('Review unassigned rows').onPress();
  assert.equal(view.show().rocketRow(3)['aria-checked'], false);
  view.show().rocketRow(3).onPress();
  view.show().control('full-text').onChange('full-text');
  view.show().button('Preview import').onPress();
  assert.deepEqual(view.requests[0].input.rows, [
    { line: 2, date: '2026-12-16', amountCents: -1927, description: 'Market', originalDescription: 'POS MARKET' },
    { line: 3, date: '2026-12-17', amountCents: 470, description: 'Market 912345679981', originalDescription: 'POS REFUND 912345679981' },
  ]);
  const rows = view.requests[0].input.rows;
  await view.complete({ plan: { rows, toImport: [rows[0]], duplicates: [], possibleMatches: [rows[1]],
    pendingMatches: [] }, imported: 0, changed: false });
  view.show().button('Import 1 transaction').onPress();
  assert.deepEqual(view.requests.at(-1).approval.approved, [2], 'source confirmation cannot override a possible duplicate');
  assert.deepEqual(view.requests.at(-1).approval.reviewedPossible, [3]);
});

test('the transaction preview and receipt mask repeated card numbers and identify the selected source', async () => {
  const view = workflow([account], [
    'Date,Description,Account Name,Institution,Credit Card Number,Transaction Amount',
    '2026-12-16,Market from 1234 5678 9981,Daily Card 123456789981,Example Bank,1234-5678-9981,-19.27',
    '2026-12-17,Refund from 2345\u202f6789 9981,Daily Card 234567899981,Example Bank,2345-6789-9981,4.70',
  ].join('\n'));
  await view.show().button('Choose statement file').onPress();
  const { checklist } = view.show();
  checklist.onSelect(checklist.groups[1]);
  view.show().accountPicker.onSelect(account);
  view.show().control('positive-inflow').onChange('positive-inflow');
  const review = view.show();
  const text = review.previewText();
  assert.match(text, /Refund from •••• 9981/);
  assert.doesNotMatch(text, /2345|6789/);
  assert.equal(review.button('Preview import').disabled, true);
  review.button('Preview import').onPress();
  assert.equal(view.requests.length, 0);
  assert.equal(review.control('full-text').value, '');
  review.control('full-text').onChange('full-text');
  view.show().button('Preview import').onPress();
  const [row] = view.requests[0].input.rows;
  assert.equal(row.description, 'Refund from 2345\u202f6789 9981');
  const plan = { toImport: [row], duplicates: [], possibleMatches: [], pendingMatches: [], rows: [row] };
  await view.complete({ plan, imported: 0, changed: false });
  const approved = view.show();
  assert.equal(approved.section('Review the import').detail, 'Daily Card •••• 9981 · Example Bank · Source 2 → Travel checking · USD.');
  assert.match(approved.text, /Importing transactions won’t change your balance.*Accounts/);
  assert.match(approved.text, /Saved rules can fill in missing details.*Categories you choose here take priority/);
  approved.button('Import 1 transaction').onPress();
  await view.complete({ plan, imported: 1, changed: false });
  assert.equal(view.show().section('Imported 1 transaction').detail,
    'Daily Card •••• 9981 · Example Bank · Source 2 imported into Travel checking. New transactions are marked for review.');
  assert.match(view.show().text, /import left your account balance unchanged/);
});

test('a statement needs a separate choice before sending numbers in either description to the matcher', async () => {
  const family = { ...account, visibility: 'family' };
  const file = [
    'Date,Description,Original Description,Account,Amount',
    '2026-12-16,Market,Account 1234.5678.9000,Checking,-19.27',
    '2026-12-17,Bistro 4444-1234-9012,Bistro,Checking,-2.30',
    '2026-12-18,Gym membership,December,Checking,-15.85',
  ].join('\n');
  for (const platform of ['web', 'ios', 'android']) {
    const view = workflow([family], file, { width: 320, fontScale: 2 }, platform);
    await view.show().button('Choose statement file').onPress();
    view.show().accountPicker.onSelect(family);
    view.show().control('positive-inflow').onChange('positive-inflow');
    const unreviewed = view.show();
    assert.equal(unreviewed.button('Preview import').disabled, true);
    assert.equal(unreviewed.control('skip-rows').columns, 1);
    assert.match(unreviewed.text, /Lines 2, 3/);
    assert.doesNotMatch(unreviewed.text + unreviewed.previewText(), /1234|5678|4444/);
    unreviewed.button('Preview import').onPress();
    assert.equal(view.requests.length, 0);
    unreviewed.control('skip-rows').onChange('skip-rows');
    const safe = view.show();
    assert.deepEqual(safe.preview.rows.map(({ line }) => line), [4]);
    assert.deepEqual(safe.preview.skipped.map(({ line }) => line), [2, 3]);
    assert.equal(safe.button('Preview import').disabled, false);
    safe.button('Preview import').onPress();
    const [{ input, scope }] = view.requests;
    assert.equal(scope.skipped, 2);
    assert.doesNotMatch(JSON.stringify(input), /1234|5678|4444/);
    assert.equal(input.rows[0].description, 'Gym membership');
    const plan = { toImport: input.rows, duplicates: [], possibleMatches: [], pendingMatches: [], rows: input.rows };
    await view.complete({ plan, imported: 0, changed: false });
    const checked = view.show();
    const stalePost = checked.button('Import 1 transaction');
    checked.control('full-text').onChange('full-text');
    stalePost.onPress();
    assert.equal(view.requests.length, 1);
    const all = view.show();
    assert.equal(all.button('Import 1 transaction'), undefined);
    assert.match(all.text, /full descriptions/i);
    assert.equal(all.preview.rows.length, 3);
    assert.equal(all.button('Preview import').disabled, false);
    all.control('skip-rows').onChange('skip-rows');
    view.show();
    stalePost.onPress();
    assert.equal(view.requests.length, 1, 'returning to the same choice needs a new preview');
    view.show().control('full-text').onChange('full-text');
    view.show().control('positive-outflow').onChange('positive-outflow');
    all.button('Preview import').onPress();
    assert.equal(view.requests.length, 1);
    assert.equal(view.show().control('full-text').value, '');
    view.show().control('full-text').onChange('full-text');
    family.visibility = 'private';
    assert.equal(view.show().button('Preview import').disabled, true);
    family.visibility = 'family';
    assert.equal(view.show().control('full-text').value, '');
  }
});

test('skipping every flagged row cannot submit an empty request or report a duplicate', async () => {
  const view = workflow([account], 'Date,Description,Account,Amount\n2026-12-16,Card 123456789012,Savings,-2.50');
  await view.show().button('Choose statement file').onPress();
  view.show().accountPicker.onSelect(account);
  view.show().control('positive-inflow').onChange('positive-inflow');
  view.show().control('skip-rows').onChange('skip-rows');
  const skipped = view.show();
  assert.equal(skipped.button('Preview import').disabled, true);
  assert.deepEqual(skipped.preview.rows, []);
  assert.match(skipped.text, /No rows left to preview/);
  skipped.button('Preview import').onPress();
  assert.equal(view.requests.length, 0);
});

test('column mapping masks account values and browses enabled choices without remapping', () => {
  const slots = [];
  let cursor;
  const node = (type, props) => ({ type, props });
  const { CsvColumnMapping } = loadModule('apps/mintea/components/CsvColumnMapping.tsx', {
    '@mintea/core': csv,
    '@expo/vector-icons/Ionicons': { default: 'Icon' },
    './ui': { SegmentedControl: 'SegmentedControl' },
    '../lib/theme': { useTheme: () => ({ colors: {} }) },
    'react/jsx-runtime': { jsx: node, jsxs: node },
    'react-native': { Platform: { OS: 'web' }, Pressable: 'Pressable', Text: 'Text', View: 'View' },
    '../lib/choiceKeyboard': { movePickerRadioFocus },
    react: { useRef: (current) => slots[cursor++] ??= { current }, useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = initial;
      return [slots[index], (value) => { slots[index] = value; }];
    } },
  });
  const header = ['Date', 'Description', 'Credit Card Number', 'Transaction Amount'];
  const sample = ['2026-12-19', 'Shop from 1234\u00a05678 9981', '1234-5678-9981', '-38.19'];
  const nodes = (element) => Array.isArray(element) ? element.flatMap(nodes)
    : element?.props ? [element, ...nodes(element.props.children)] : [];
  const mappings = [];
  function render() {
    cursor = 0;
    return nodes(CsvColumnMapping({ header, sample, columns: csv.detectColumns(header), detectedSourceAccount: 2,
      lockedCurrency: false, directionAvailable: true, disabled: false, onChange: (mapping) => mappings.push(mapping) }));
  }
  render().find(({ props }) => props.accessibilityLabel === 'Description column, Description').props.onPress();
  const visible = render().flatMap(({ type, props }) => type === 'Text' && typeof props.children === 'string' ? props.children : []);
  assert.ok(visible.includes('Shop from •••• 9981'));
  assert.ok(visible.includes('•••• 9981'));
  assert.ok(visible.includes('2026-12-19'));
  assert.ok(visible.includes('-38.19'));
  assert.doesNotMatch(visible.join(' '), /1234|5678/);
  const screen = render();
  let openerFocused = false;
  const openerRef = screen.find(({ props }) => props.accessibilityLabel === 'Description column, Description').props.ref;
  openerRef.current = { focus: () => { openerFocused = true; } };
  const group = screen.find(({ props }) => props.accessibilityRole === 'radiogroup').props;
  const choices = screen.filter(({ props }) => props.accessibilityRole === 'radio').map(({ props }) => props);
  assert.equal(group.onKeyDown, movePickerRadioFocus);
  assert.equal(choices.filter(({ tabIndex }) => tabIndex === 0).length, 1);
  assert.equal(choices.find(({ tabIndex }) => tabIndex === 0)['aria-checked'], true);
  assert.equal(choices[0].disabled, true);
  choices.at(-1).onFocus();
  const browsed = render().filter(({ props }) => props.accessibilityRole === 'radio').map(({ props }) => props);
  assert.equal(browsed.at(-1).tabIndex, 0);
  assert.equal(browsed.at(-1)['aria-checked'], false);
  assert.deepEqual(mappings, []);
  browsed.at(-1).onPress();
  assert.equal(openerFocused, true);
  assert.equal(mappings.length, 1);
  assert.equal(mappings[0].description, undefined);
  assert.equal(render().some(({ props }) => props.accessibilityRole === 'radiogroup'), false);
});

test('a narrow Mint preview stacks signs and focuses review after the account check', async () => {
  const dimensions = { width: 320, fontScale: 1 };
  const view = workflow([account], [
    'Date,Description,Original Description,Amount,Transaction Type,Category,Account Name,Labels,Notes',
    '12/17/2026,Market,POS,7.18,debit,Groceries,Checking,,',
  ].join('\n'), dimensions);
  await view.show().button('Choose statement file').onPress();
  view.show().accountPicker.onSelect(account);
  const resize = (width) => view.show().formatLayout.onLayout({ nativeEvent: { layout: { width } } });
  resize(256);
  const phone = view.show();
  assert.equal(phone.control('direction-column').columns, 1);
  assert.equal(phone.section('Amount signs').level, 3);
  assert.equal(phone.section('Review the import').headingRef, undefined);
  dimensions.width = 720;
  // A wide viewport can still have a narrow card until layout reports its width.
  assert.equal(view.show().control('direction-column').columns, 1);
  resize(640);
  assert.equal(view.show().control('direction-column').columns, undefined);
  dimensions.fontScale = 2;
  assert.equal(view.show().control('direction-column').columns, 1);
  phone.button('Preview import').onPress();
  const [preview] = view.requests;
  await view.complete({ plan: { toImport: preview.input.rows, duplicates: [], possibleMatches: [], pendingMatches: [] },
    imported: 0, changed: false });
  const target = view.show().section('Review the import').headingRef;
  assert.equal(target.key, 'response');
  assert.equal(target.kind, 'heading');
  assert.equal(view.focus.at(-1), 'response');
  assert.equal(view.requests.length, 1);
});

test('split review identifies allocations without showing their metadata or writing on cancel', async () => {
  const view = workflow([account], [
    'Date,Description,Account,Amount,Split of,Note',
    '2026-12-16,Market,Checking,-12.00,,',
    '2026-12-16,Market part,Checking,-5.00,parent,private split note',
  ].join('\r\n'));
  await view.show().button('Choose statement file').onPress();
  view.show().accountPicker.onSelect(account);
  view.show().control('positive-inflow').onChange('positive-inflow');
  const formatted = view.show();
  assert.match(formatted.text, /1 split allocation stays in the CSV/);
  assert.match(formatted.text, /recreate splits/);
  assert.doesNotMatch(formatted.text, /Notes ·|private split note/);
  await formatted.button('Choose another file').onPress();
  assert.equal(view.requests.length, 0);
  assert.equal(view.show().confirmation.title, 'Discard changes?');
  view.show().button('Discard changes').onPress();
  view.show();
  assert.doesNotMatch(view.show().text, /1 split allocation stays in the CSV/);
});

test('file and source selection stay clean until the user edits the mapping', async () => {
  const view = workflow([account], 'Date;Description;Account;Amount;Memo\n2026-12-16;Market;Checking;-12.00;a\n2026-12-17;Fuel;Card;-18.00;b');
  const choosing = view.show().button('Choose statement file').onPress();
  view.show();
  assert.equal(view.guarded, true);
  assert.equal(view.browserBack(), false);
  assert.equal(view.show().confirmation, undefined);
  await choosing;
  const fresh = view.show();
  assert.equal(view.guarded, false);
  fresh.checklist.onSelect(fresh.checklist.groups[0]);
  const selected = view.show();
  assert.equal(view.guarded, false);
  assert.equal(view.reload(), true);
  selected.close.onClose();
  assert.deepEqual(view.departures, [['dismiss']]);

  let mapping = view.show().columnMapping;
  const initialColumns = mapping.columns;
  mapping.onChange({ ...initialColumns, description: 4 });
  mapping = view.show().columnMapping;
  assert.equal(mapping.columns.description, 4);
  assert.equal(view.guarded, true);
  mapping.onChange(initialColumns);
  view.show();
  assert.equal(view.guarded, false);
});

test('changing the date column preserves sign and decimal choices across every source and requires a new preview', async () => {
  const credit = { ...account, id: 'credit-card', name: 'Card', type: 'credit' };
  const view = workflow([account, credit], [
    'Date;Description;Account;Amount;Cleared',
    '03/04/2026;Market;Checking;1.234;2026-12-11',
    '05/06/2026;Fuel;Card;-2,345;2026-12-12',
  ].join('\n'));
  await view.show().button('Choose statement file').onPress();
  const source = (name) => view.show().checklist.groups.find(({ value }) => value === name);
  view.show().checklist.onSelect(source('Card'));
  view.show().accountPicker.onSelect(credit);
  for (const value of ['mdy', 'positive-inflow', 'decimal-point']) view.show().control(value).onChange(value);
  view.show().checklist.onSelect(source('Checking'));
  view.show().accountPicker.onSelect(account);
  for (const value of ['dmy', 'positive-outflow', 'decimal-comma']) view.show().control(value).onChange(value);
  view.show().button('Preview import').onPress();
  const [row] = view.requests[0].input.rows;
  await view.complete({ plan: { rows: [row], toImport: [row], duplicates: [], possibleMatches: [], pendingMatches: [] },
    imported: 0, changed: false });
  assert.ok(view.show().button('Import 1 transaction'));
  const mapping = view.show().columnMapping;
  mapping.onChange({ ...mapping.columns, date: 4 });
  const revised = view.show();
  assert.equal(revised.button('Import 1 transaction'), undefined);
  for (const value of ['positive-outflow', 'decimal-comma']) assert.equal(revised.control(value).value, value);
  assert.equal(revised.button('Preview import').disabled, false);
  revised.button('Preview import').onPress();
  const corrected = view.requests.at(-1).input.rows[0];
  assert.deepEqual([corrected.date, corrected.amountCents], ['2026-12-11', -123400]);
  await view.complete({ plan: { rows: [], toImport: [], duplicates: [], possibleMatches: [], pendingMatches: [] },
    imported: 0, changed: false });
  view.show().checklist.onSelect(source('Card'));
  for (const value of ['positive-inflow', 'decimal-point']) assert.equal(view.show().control(value).value, value);
  const updated = view.show().columnMapping;
  updated.onChange(mapping.columns);
  assert.ok(view.show().button('Preview import').disabled, 'ambiguous date requires review again');
});

test('correcting descriptions invalidates the preview and keeps each source’s statement format', async () => {
  const credit = { ...account, id: 'credit-card', name: 'Card', type: 'credit' };
  const view = workflow([account, credit], [
    'Date;Description;Account;Amount;Memo',
    '03/04/2026;Market;Checking;1.234;Weekly groceries',
    '05/06/2026;Fuel;Card;-2,345;Road fuel',
  ].join('\n'));
  await view.show().button('Choose statement file').onPress();
  const groups = view.show().checklist.groups;
  const checking = groups.find(({ value }) => value === 'Checking');
  const card = groups.find(({ value }) => value === 'Card');
  view.show().checklist.onSelect(card);
  view.show().accountPicker.onSelect(credit);
  for (const value of ['mdy', 'positive-inflow', 'decimal-point']) view.show().control(value).onChange(value);
  view.show().checklist.onSelect(checking);
  view.show().accountPicker.onSelect(account);
  for (const value of ['dmy', 'positive-outflow', 'decimal-comma']) view.show().control(value).onChange(value);
  view.show().button('Preview import').onPress();
  const [row] = view.requests[0].input.rows;
  assert.deepEqual([row.date, row.amountCents, row.description], ['2026-04-03', -123400, 'Market']);
  await view.complete({ plan: { rows: [row], toImport: [row], duplicates: [], possibleMatches: [], pendingMatches: [] },
    imported: 0, changed: false });
  assert.ok(view.show().button('Import 1 transaction'));

  const mapping = view.show().columnMapping;
  mapping.onChange({ ...mapping.columns, description: 4 });
  const revised = view.show();
  assert.equal(revised.button('Import 1 transaction'), undefined);
  for (const value of ['dmy', 'positive-outflow', 'decimal-comma']) assert.equal(revised.control(value).value, value);
  assert.equal(revised.button('Preview import').disabled, false);
  revised.button('Preview import').onPress();
  assert.deepEqual(view.requests.at(-1).input.rows, [{ ...row, description: 'Weekly groceries' }]);
  await view.complete({ plan: { rows: [], toImport: [], duplicates: [], possibleMatches: [], pendingMatches: [] },
    imported: 0, changed: false });

  view.show().checklist.onSelect(card);
  const other = view.show();
  for (const value of ['mdy', 'positive-inflow', 'decimal-point']) assert.equal(other.control(value).value, value);
  assert.equal(other.checklist.mappings.get(card.value).destination.id, credit.id);
});

test('an unfinished destination stays protected when the reader visits the next source', async () => {
  const multi = 'Date,Description,Account,Amount\n2026-12-16,Market,Checking,-12.00\n2026-12-17,Fuel,Card,-18.00';
  for (const os of ['web', 'ios', 'android']) {
    const view = workflow([account], multi, undefined, os);
    await view.show().button('Choose statement file').onPress();
    const { groups } = view.show().checklist;
    view.show().checklist.onSelect(groups[0]);
    view.show().accountPicker.onSelect(account);
    view.show().checklist.onSelect(groups[1]);
    view.show().close.onClose();
    assert.equal(view.show().confirmation?.title, 'Discard changes?');
    assert.deepEqual(view.departures, []);
    view.show().button('Keep editing').onPress();
    assert.equal(view.show().checklist.mappings.get(groups[0].value).destination.id, account.id);
    assert.equal(view.requests.length, 0);
  }
});

test('explicit destination, statement format and single-account confirmation are draft work', async () => {
  for (const edit of [
    (screen) => screen.accountPicker.onSelect(account),
    (screen) => screen.control('mdy').onChange('mdy'),
    (screen) => screen.control('positive-inflow').onChange('positive-inflow'),
    (screen) => screen.control('decimal-point').onChange('decimal-point'),
  ]) {
    const view = workflow();
    await view.show().button('Choose statement file').onPress();
    edit(view.show());
    view.show().close.onClose();
    assert.equal(view.show().confirmation.title, 'Discard changes?');
    assert.deepEqual(view.departures, []);
  }
  const view = workflow([account], 'Date,Description,Amount\n2026-12-16,Market,-12.00');
  await view.show().button('Choose statement file').onPress();
  view.show().singleAccount.onPress();
  assert.equal(view.show().singleAccount['aria-checked'], true);
  assert.equal(view.guarded, true);
});

async function previewExitFile(os, outcome, destination = account, accounts = [destination]) {
  const view = workflow(accounts, statement, undefined, os);
  await view.show().button('Choose statement file').onPress();
  view.show().accountPicker.onSelect(destination);
  view.show().control('positive-inflow').onChange('positive-inflow');
  view.show().control('mdy').onChange('mdy');
  view.show().button('Preview import').onPress();
  const rows = view.requests[0].input.rows;
  const plan = { rows, toImport: [], duplicates: [], possibleMatches: [], pendingMatches: [], ...outcome(rows) };
  await view.complete({ plan, imported: 0, changed: false });
  return { view, plan };
}

const balanceAccount = { ...account, current_balance_cents: 74000, is_asset: true };

test('a file receipt opens Reports for the saved dates and currency across accounts', async () => {
  const destination = { ...account, currency: 'CAD' };
  const file = ['Date,Description,Amount,Currency',
    '2026-10-22,Later expense,-13.00,CAD',
    '2026-08-19,Previously recorded,-9.00,CAD',
    '2026-10-03,Earlier expense,-15.00,CAD',
    '2026-11-01,Unposted charge,-6.00,CAD',
  ].join('\n');
  const label = 'View period in Reports';
  for (const os of ['web', 'ios', 'android']) {
    const view = workflow([destination], file, undefined, os);
    await view.show().button('Choose statement file').onPress();
    view.show().accountPicker.onSelect(destination);
    view.show().singleAccount.onPress();
    view.show().control('positive-inflow').onChange('positive-inflow');
    view.show().button('Preview import').onPress();
    const rows = view.requests.at(-1).input.rows;
    const [later, duplicate, earlier, pending] = rows;
    const plan = { rows, toImport: [later, earlier], duplicates: [duplicate], possibleMatches: [], pendingMatches: [pending] };
    await view.complete({ plan, imported: 0, changed: false });
    assert.equal(view.show().button(label), undefined);
    assertFilePreviewDescription(view.show(), 'Preview again', os);
    view.show().button('Import 2 transactions').onPress();
    assert.equal(view.show().button(label), undefined);
    await view.complete({ plan, imported: 2, changed: false });
    assertFilePreviewDescription(view.show(), 'Preview again', os);

    const button = view.show().button(label);
    view.setAccessStatus('checking');
    button.onPress();
    assert.deepEqual(view.departures, []);
    view.setAccessStatus('ready');
    view.show().button(label).onPress();
    assert.deepEqual(view.departures, [
      ['dismissTo', { pathname: '/(tabs)/reports', params: {
        currency: 'CAD', reportStart: '2026-10-03', reportEnd: '2026-10-22',
      } }],
    ]);
    assert.equal(view.requests.length, 2);
  }
});

test('Reports stays unavailable without confirmed saved dates', async () => {
  const label = 'View period in Reports';
  const duplicate = await previewExitFile('web', (rows) => ({ duplicates: rows }));
  assert.equal(duplicate.view.show().button(label), undefined);

  for (const imported of [0, 1]) {
    const { view, plan } = await previewExitFile('web', (rows) => ({ toImport: rows }));
    view.show().button('Import 2 transactions').onPress();
    await view.complete({ plan, imported, changed: false });
    assert.equal(view.show().button(label), undefined);
  }

  const view = workflow([account], 'Date,Description,Amount\n2027-01-02,Future entry,-12.00');
  await view.show().button('Choose statement file').onPress();
  view.show().accountPicker.onSelect(account);
  view.show().singleAccount.onPress();
  view.show().control('positive-inflow').onChange('positive-inflow');
  view.show().button('Preview import').onPress();
  const rows = view.requests.at(-1).input.rows;
  const plan = { rows, toImport: rows, duplicates: [], possibleMatches: [], pendingMatches: [] };
  await view.complete({ plan, imported: 0, changed: false });
  view.show().button('Import 1 transaction').onPress();
  await view.complete({ plan, imported: 1, changed: false });
  assert.equal(view.show().button(label), undefined);
});

test('a completed statement opens a separate balance review for the imported account on web, iOS and Android', async () => {
  for (const os of ['web', 'ios', 'android']) {
    const destination = { ...balanceAccount, id: 'credit', name: 'Card', type: 'credit', is_asset: false, current_balance_cents: -5200 };
    const { view, plan } = await previewExitFile(os, (rows) => ({ toImport: rows }), destination, [balanceAccount, destination]);
    const label = 'Update balance';
    assert.equal(view.show().button(label), undefined);
    assert.match(view.show().text, /After importing, choose Update balance/);
    view.show().button('Import 2 transactions').onPress();
    assert.equal(view.show().button(label), undefined);
    await view.complete({ plan, imported: 2, changed: false });

    const opener = new view.FocusControl();
    const heading = new view.FocusControl();
    const receipt = view.show((button) => { button(label).ref.current = opener; });
    assert.equal(receipt.section('Imported 2 transactions').headingRef.kind, 'heading');
    receipt.section('Imported 2 transactions').headingRef(heading);
    assert.match(receipt.text, /The import left your account balance unchanged.*Check the current amount/);
    assert.equal(receipt.button(label).accessibilityLabel, 'Update balance for Card');
    receipt.button(label).onPress({ currentTarget: opener });
    receipt.button(label).onPress({ currentTarget: opener });
    assert.equal(view.modalOpeners.length, 1);
    const [modal] = view.modalOpeners;
    assert.deepEqual(modal.href, { pathname: '/account/[id]', params: { id: destination.id, focus: 'balance' } });
    assert.equal(modal.opener, opener);
    assert.equal(modal.fallback(), heading);
    assert.deepEqual(view.departures, []);
    assert.equal(view.requests.length, 2);

    view.setFocused(false);
    view.show();
    view.setFocused(true);
    const returning = view.show();
    assert.ok(returning.section('Imported 2 transactions'));
    if (os !== 'web') assert.deepEqual(view.restoredFocus, [{ target: opener, event: 'focus' }]);
    returning.button(label).onPress({ currentTarget: opener });
    assert.equal(view.modalOpeners.length, 2);
    assert.equal(view.requests.length, 2);
  }
});

test('a completed statement can reopen balance review after a covered round trip without an unfocused render', async () => {
  for (const os of ['web', 'ios', 'android']) {
    for (const observed of ['event', 'cleanup']) {
      const { view, plan } = await previewExitFile(os, (rows) => ({ toImport: rows }), balanceAccount);
      view.show().button('Import 2 transactions').onPress();
      await view.complete({ plan, imported: 2, changed: false });
      const opener = new view.FocusControl();
      const button = () => view.show((find) => { find('Update balance').ref.current = opener; }).button('Update balance');
      button().onPress({ currentTarget: opener });
      assert.equal(view.modalOpeners.length, 1);
      view.setAccessStatus('checking');
      if (observed === 'event') view.blurRoute();
      else view.setFocused(false);
      view.cover();
      view.setFocused(true);
      view.setAccessStatus('ready');
      view.accountRead.isFetching = true;
      assert.equal(button().disabled, true);
      assert.deepEqual(view.restoredFocus, []);
      view.accountRead.isFetching = false;
      button().onPress({ currentTarget: opener });
      assert.equal(view.modalOpeners.length, 2, os + ' ' + observed);
      assert.equal(view.requests.length, 2);
      if (os !== 'web') assert.deepEqual(view.restoredFocus, [{ target: opener, event: 'focus' }]);
    }
  }
});

test('a new access check between the return render and its effects defers native balance focus exactly once', async () => {
  for (const os of ['ios', 'android']) {
    const { view, plan } = await previewExitFile(os, (rows) => ({ toImport: rows }), balanceAccount);
    view.show().button('Import 2 transactions').onPress();
    await view.complete({ plan, imported: 2, changed: false });
    const opener = new view.FocusControl();
    const receipt = view.show((find) => { find('Update balance').ref.current = opener; });
    receipt.button('Update balance').onPress({ currentTarget: opener });
    view.setFocused(false);
    view.show();
    view.setFocused(true);
    view.show(() => view.setAccessStatus('checking'));
    assert.equal(view.show().button('Update balance').disabled, true);
    assert.deepEqual(view.restoredFocus, []);
    view.setAccessStatus('ready');
    assert.equal(Boolean(view.show().button('Update balance').disabled), false);
    view.show();
    assert.deepEqual(view.restoredFocus, [{ target: opener, event: 'focus' }]);
  }
});

test('balance review stays unavailable for receipts without a confirmed total or without an eligible manual destination', async () => {
  const cases = [
    { destination: balanceAccount, imported: 1 },
    { destination: { ...balanceAccount, is_manual: false, plaid_item_id: 'bank' }, imported: 2 },
    { destination: { ...balanceAccount, visibility: 'family', owner_user_id: 'partner' }, imported: 2 },
    { destination: { ...balanceAccount, type: 'investment' }, imported: 2 },
  ];
  for (const { destination, imported } of cases) {
    const { view, plan } = await previewExitFile('web', (rows) => ({ toImport: rows }), destination);
    view.show().button('Import 2 transactions').onPress();
    await view.complete({ plan, imported, changed: false });
    assert.equal(view.show().button('Update balance'), undefined);
  }
});

test('a captured receipt action cannot open balance review after the destination or reader changes', async () => {
  const { view, plan } = await previewExitFile('web', (rows) => ({ toImport: rows }), balanceAccount);
  view.show().button('Import 2 transactions').onPress();
  await view.complete({ plan, imported: 2, changed: false });
  const action = view.show().button('Update balance');
  assert.ok(action);
  const open = () => action.onPress({ currentTarget: {} });

  view.accountRead.isFetching = true;
  assert.equal(view.show().button('Update balance').disabled, true);
  open();
  view.accountRead.isFetching = false;
  view.setAccessStatus('checking');
  open();
  view.setAccessStatus('ready');
  for (const changed of [
    { is_hidden: true }, { currency: 'CAD' }, { visibility: 'family' }, { is_manual: false, plaid_item_id: 'bank' },
  ]) {
    view.accountRead.data = [{ ...balanceAccount, ...changed }];
    open();
  }
  view.accountRead.data = [balanceAccount];
  view.replaceReader('other');
  open();
  assert.deepEqual(view.modalOpeners, []);
  assert.equal(view.requests.length, 2);
  assert.equal(view.show().button('Update balance'), undefined);
});

test('check a possible match in the destination without discarding the file or submitting it', async () => {
  for (const os of ['web', 'ios', 'android']) {
    const { view } = await previewExitFile(os, ([possible, exact]) => ({ possibleMatches: [possible], duplicates: [exact] }));
    const opener = new view.FocusControl();
    const heading = new view.FocusControl();
    const first = view.show();
    assert.match(first.previewText(), /one day earlier or later with a matching memo or payee/);
    first.preview.onOverride(2);
    const reviewing = view.show();
    reviewing.section('Review the import').headingRef(heading);
    const action = reviewing.preview.activityAction.props;
    assert.equal(action.label, 'Check account activity');
    assert.equal(action.accessibilityLabel, 'Check activity in Travel checking');
    action.ref.current = opener;
    action.onPress({ currentTarget: opener });
    action.onPress({ currentTarget: opener });
    assert.equal(view.modalOpeners.length, 1);
    const [modal] = view.modalOpeners;
    assert.deepEqual(modal.href, { pathname: '/account/activity/[id]', params: { id: account.id } });
    assert.equal(modal.opener, opener);
    assert.equal(modal.fallback(), heading);
    assert.deepEqual(view.departures, []);
    assert.equal(view.requests.length, 1);
    view.setFocused(false);
    view.show();
    view.setFocused(true);
    const returned = view.show();
    assert.equal(returned.confirmation, undefined);
    assert.deepEqual(returned.preview.overrides, [2]);
    assert.equal(view.guarded, true);
    if (os !== 'web') assert.deepEqual(view.restoredFocus, [{ target: opener, event: 'focus' }]);
    returned.button('Import 1 transaction').onPress();
    assert.equal(view.requests.length, 2);
    assert.deepEqual(view.requests[1].approval,
      { approved: [2], reviewedPossible: [2], reviewedPending: [], overrides: [2] });
  }
});

test('a changed CSV match clears the override and sends only newly reviewed evidence on retry', async () => {
  const original = 'a'.repeat(64);
  const replacement = 'b'.repeat(64);
  const unchecked = 'c'.repeat(64);
  const { view, plan } = await previewExitFile('web', (rows) => ({ possibleMatches: rows,
    possibleMatchEvidence: { 2: original, 3: unchecked } }));
  view.show().preview.onOverride(2);
  const save = view.show().button('Import 1 transaction');
  save.onPress();
  assert.deepEqual(view.requests.at(-1).approval, {
    approved: [2], reviewedPossible: [2, 3], reviewedPending: [], overrides: [2], reviewedOverrideEvidence: { 2: original },
  });
  await view.complete({ plan: { ...plan, possibleMatchEvidence: { 2: replacement, 3: unchecked } }, imported: 0, changed: true });
  const refreshed = view.show();
  assert.match(refreshed.error.message, /The ledger changed since your preview/);
  assert.deepEqual(refreshed.preview.overrides, []);
  save.onPress();
  assert.equal(view.requests.length, 2);
  refreshed.preview.onOverride(2);
  view.show().button('Import 1 transaction').onPress();
  assert.deepEqual(view.requests.at(-1).approval.reviewedOverrideEvidence, { 2: replacement });
});

test('file review can reopen Activity after Back during a covered account check', async () => {
  for (const os of ['web', 'ios', 'android']) {
    const { view } = await previewExitFile(os, (rows) => ({ possibleMatches: rows }));
    const opener = new view.FocusControl();
    const first = view.show().preview.activityAction.props;
    first.ref.current = opener;
    first.onPress({ currentTarget: opener });
    assert.equal(view.modalOpeners.length, 1);
    view.setAccessStatus('checking');
    view.setFocused(false);
    view.cover();
    view.setFocused(true);
    view.setAccessStatus('ready');
    const again = view.show().preview.activityAction.props;
    again.onPress({ currentTarget: opener });
    assert.equal(view.modalOpeners.length, 2);
    assert.equal(view.requests.length, 1);
    assert.deepEqual(view.departures, []);
    if (os !== 'web') assert.deepEqual(view.restoredFocus, [{ target: opener, event: 'focus' }]);
  }
});

test('a second check after the Activity return render keeps focus pending until access is restored', async () => {
  for (const os of ['web', 'ios', 'android']) {
    const { view } = await previewExitFile(os, (rows) => ({ possibleMatches: rows }));
    const opener = new view.FocusControl();
    const action = view.show().preview.activityAction.props;
    action.ref.current = opener;
    action.onPress({ currentTarget: opener });
    view.setFocused(false);
    view.show();
    view.setFocused(true);
    view.show(() => view.setAccessStatus('checking'));
    assert.equal(view.show().preview.activityAction.props.disabled, true);
    assert.deepEqual(view.restoredFocus, []);
    view.setAccessStatus('ready');
    const enabled = view.show().preview.activityAction.props;
    assert.equal(Boolean(enabled.disabled), false);
    view.show();
    assert.deepEqual(view.restoredFocus, os === 'web' ? [] : [{ target: opener, event: 'focus' }]);
    enabled.onPress({ currentTarget: opener });
    assert.equal(view.modalOpeners.length, 2);
    assert.equal(view.requests.length, 1);
  }
});

test('a captured Activity action rejects changed sessions, access, destinations, and outdated file reviews', async () => {
  const { view } = await previewExitFile('web', (rows) => ({ possibleMatches: rows }));
  const action = view.show().preview.activityAction.props;
  const open = () => action.onPress({ currentTarget: {} });
  view.setFocused(false);
  open();
  view.setFocused(true);
  view.setAccessStatus('checking');
  open();
  view.setAccessStatus('ready');
  view.accountRead.isFetching = true;
  assert.equal(view.show().preview.activityAction.props.disabled, true);
  open();
  view.accountRead.isFetching = false;
  for (const change of [{ is_hidden: true }, { is_manual: false }, { owner_user_id: 'other' }, { name: 'New' },
    { visibility: 'family' }, { household_id: 'elsewhere' }, { currency: 'CAD' }, { plaid_item_id: 'other' }]) {
    view.accountRead.data = [{ ...account, ...change }];
    open();
  }
  view.accountRead.data = [account];
  view.show().control('mdy').onChange('dmy');
  view.show();
  open();
  view.replaceReader('other');
  open();
  assert.deepEqual(view.modalOpeners, []);
  assert.equal(view.requests.length, 1);
});

test('a linked account offers checked Activity without promising adjacent manual matching', async () => {
  const linked = { ...account, is_manual: false, plaid_item_id: 'bank', plaid_account_id: 'account' };
  const { view } = await previewExitFile('web', (rows) => ({ possibleMatches: rows }), linked);
  const screen = view.show();
  assert.doesNotMatch(screen.previewText(), /one day earlier or later/);
  assert.equal(screen.preview.activityAction.props.label, 'Check account activity');
});

test('web Escape and Back preserve a possible-match review until discard is confirmed', async () => {
  const { view } = await previewExitFile('web', ([possible, exact]) => ({ possibleMatches: [possible], duplicates: [exact] }));
  const reviewing = view.show();
  assert.match(reviewing.previewText(), /posting date or the bank’s purchase date/);
  assert.equal(reviewing.button('Import 1 transaction'), undefined);
  assert.equal(view.reload(), false);
  assert.equal(view.escape(), false);
  const confirmation = view.show();
  assert.equal(confirmation.confirmation.title, 'Discard changes?');
  confirmation.button('Keep editing').onPress();
  const kept = view.show();
  assert.equal(kept.confirmation, undefined);
  kept.preview.onOverride(2);
  assert.ok(view.show().button('Import 1 transaction'));
  assert.equal(view.browserBack(), false);
  view.show().button('Discard changes').onPress();
  view.show();
  assert.equal(view.reload(), true);
  assert.deepEqual(view.departures, [['history', -1]]);
  assert.equal(view.requests.length, 1);
});

test('exact and pending-only previews can close without a discard prompt', async () => {
  for (const outcome of [
    (rows) => ({ duplicates: rows }),
    (rows) => ({ pendingMatches: rows }),
  ]) {
    const { view } = await previewExitFile('web', outcome);
    const reviewed = view.show();
    assert.equal(reviewed.preview.activityAction, null);
    assert.equal(reviewed.button('Check account activity'), undefined);
    assert.doesNotMatch(reviewed.text, /selected rows? now|This check added no transactions/);
    assert.equal(view.guarded, false);
    assert.equal(view.reload(), true);
    reviewed.close.onClose();
    assert.equal(view.show().confirmation, undefined);
    assert.deepEqual(view.departures, [['dismiss']]);
  }
});

test('an iOS swipe replays the original route removal after the discard dialog dismisses', async () => {
  const { view } = await previewExitFile('ios', (rows) => ({ toImport: rows }));
  view.show();
  const swipe = { type: 'POP', target: 'root-stack' };
  view.remove(swipe);
  view.show().button('Discard changes').onPress();
  const closing = view.show();
  assert.equal(closing.confirmation.visible, false);
  assert.equal(view.guarded, true);
  assert.deepEqual(view.departures, []);
  closing.confirmation.onDismiss();
  view.show();
  assert.deepEqual(view.departures, [['dispatch', swipe]]);
});

test('account pickers own dismissal while import work stays guarded', async () => {
  for (const os of ['web', 'android']) {
    const view = workflow([account], statement, undefined, os);
    await view.show().button('Choose statement file').onPress();
    view.show().control('mdy').onChange('mdy');
    view.show().button('Choose account').onPress();
    const picking = view.show();
    assert.equal(picking.accountPicker.visible, true);
    const chooseAccount = {};
    picking.button('Choose account').ref.current = chooseAccount;
    assert.equal(picking.accountPicker.returnFocusRef?.current, chooseAccount);
    assert.equal(picking.close.closeDisabled, true);
    if (os === 'web') assert.equal(view.escape(), true, 'the route leaves Escape to the picker');
    // The native modal receives onRequestClose instead of the route BackHandler.
    picking.accountPicker.onClose();
    const closed = view.show();
    assert.equal(closed.confirmation, undefined);
    assert.equal(closed.control('mdy').value, 'mdy');
    assert.equal(closed.accountPicker.visible, false);
    assert.equal(os === 'web' ? view.escape() : view.back(), os === 'android');
    assert.equal(view.show().confirmation.title, 'Discard changes?');
    assert.deepEqual(view.departures, []);
  }

  const multi = ['Date,Merchant,Category,Account,Original Statement,Notes,Amount,Tags',
    '2026-12-13,Bakery,Restaurants,Checking,BAKE,,-18.56,',
    '2026-12-14,Store,Groceries,Card,STORE,,-42.80,'].join('\n');
  const view = workflow([account], multi);
  await view.show().button('Choose statement file').onPress();
  const { checklist } = view.show();
  checklist.onSelect(checklist.groups[0]);
  view.show().accountPicker.onSelect(account);
  view.show().button('Preview import').onPress();
  const rows = view.requests[0].input.rows;
  await view.complete({ plan: { rows, toImport: [], duplicates: [], possibleMatches: rows, pendingMatches: [] },
    imported: 0, changed: false });
  view.show().button('Choose another source').onPress();
  const picking = view.show();
  assert.ok(picking.sourcePicker);
  assert.equal(view.escape(), true);
  picking.sourcePicker.onClose();
  assert.equal(view.show().confirmation, undefined);
  assert.equal(view.guarded, true);
  assert.deepEqual(view.departures, []);
});

test('choosing another source after posting moves focus from the removed receipt to the new destination', async () => {
  const multi = ['Date,Merchant,Category,Account,Original Statement,Notes,Amount,Tags',
    '2026-12-13,Bakery,Restaurants,Checking,BAKE,,-18.56,',
    '2026-12-14,Store,Groceries,Card,STORE,,-42.80,'].join('\n');
  for (const os of ['web', 'ios', 'android']) {
    const accounts = [account];
    const view = workflow(accounts, multi, undefined, os);
    await view.show().button('Choose statement file').onPress();
    const { checklist } = view.show();
    checklist.onSelect(checklist.groups[0]);
    view.show().accountPicker.onSelect(account);
    view.show().button('Preview import').onPress();
    const rows = view.requests[0].input.rows;
    const plan = { rows, toImport: rows, duplicates: [], possibleMatches: [], pendingMatches: [] };
    await view.complete({ plan, imported: 0, changed: false });
    view.show().button('Import 1 transaction').onPress();
    await view.complete({ plan, imported: 1, changed: false });
    const next = 'Choose another account from this file';
    const receipt = view.show();
    assert.match(receipt.text, /1 more account in this file to review/);
    assert.equal(receipt.button(next).variant, 'primary');
    assert.equal(receipt.button('Done').variant, 'secondary');
    assert.deepEqual(receipt.buttonLabels.filter((label) => label === next || label === 'Done'), [next, 'Done']);
    const requestsBefore = view.focus.length;
    view.show().button(next).onPress();
    view.show().sourcePicker.onClose();
    assert.equal(view.focus.length, requestsBefore);
    view.show().button(next).onPress();
    view.show().sourcePicker.onSelect(checklist.groups[1]);
    const changed = view.show();
    assert.equal(changed.button(next), undefined);
    assert.ok(changed.button('Choose account'));
    assert.deepEqual(view.focus.slice(requestsBefore), ['destination']);
    assert.equal(changed.section('Destination account').headingRef, 'destination');
    changed.button('Add manual account').onPress();
    accounts.push({ ...account, id: 'new-card', name: 'Green card', type: 'credit' });
    view.rotateAccess();
    const resumed = view.show();
    assert.equal(resumed.checklist.mappings.get(checklist.groups[0].value).outcome.imported, 1);
    assert.equal(resumed.checklist.selected, checklist.groups[1].value);
    assert.ok(resumed.button('Choose account'));
    assert.equal(view.requests.length, 2);
  }
});

const twoSources = ['Date,Merchant,Category,Account,Original Statement,Notes,Amount,Tags',
  '2026-12-13,Bakery,Restaurants,Checking,BAKE,,-18.56,',
  '2026-12-14,Store,Groceries,Card,STORE,,-42.80,'].join('\n');
const card = { ...account, id: 'second-ledger', name: 'Travel card', type: 'credit' };

test('switching sources asks before discarding possible-match or category choices', async () => {
  for (const choice of ['possible match', 'category']) {
    const view = workflow([account, card], twoSources);
    view.tree.data = [{ id: 'food', household_id: 'home', name: 'Dining', type: 'expense', categories: [
      { id: 'restaurants', name: 'Restaurants', group_id: 'food', household_id: 'home', system_key: null, updated_at: '2026-12-11' },
    ] }];
    await view.show().button('Choose statement file').onPress();
    const { groups } = view.show().checklist;
    const checking = groups.find(({ value }) => value === 'Checking');
    const other = groups.find(({ value }) => value === 'Card');
    view.show().checklist.onSelect(checking);
    view.show().accountPicker.onSelect(account);
    view.show().button('Preview import').onPress();
    const rows = view.requests[0].input.rows;
    const possible = choice === 'possible match';
    const plan = { rows, toImport: possible ? [] : rows, possibleMatches: possible ? rows : [], duplicates: [], pendingMatches: [] };
    await view.complete({ plan, imported: 0, changed: false });
    const current = view.show();
    if (possible) current.preview.onOverride(rows[0].line);
    else current.categories.onToggle(current.categories.suggestions[0]);

    const reviewed = view.show();
    reviewed.checklist.onSelect(checking);
    assert.equal(view.show().confirmation, undefined);
    reviewed.checklist.onSelect(other);
    view.show();
    const asking = view.show();
    assert.equal(asking.confirmation.title, 'Discard changes?');
    assert.match(asking.text, /Switching sources clears your row, category, and description choices/);
    assert.equal(asking.checklist.selected, checking.value);
    reviewed.button('Import 1 transaction').onPress();
    assert.equal(view.requests.length, 1);
    asking.button('Keep editing').onPress();
    view.show();
    const kept = view.show();
    assert.equal(kept.confirmation, undefined);
    if (possible) assert.deepEqual(kept.preview.overrides, [rows[0].line]);
    else assert.equal(kept.categories.selectedCount, 1);

    kept.checklist.onSelect(other);
    view.show();
    view.show().button('Discard changes').onPress();
    view.show();
    const switched = view.show();
    assert.equal(switched.checklist.selected, other.value);
    assert.equal(switched.checklist.mappings.get(checking.value).destination.id, account.id);
    assert.equal(switched.button('Import 1 transaction'), undefined);
    assert.equal(view.focus.at(-1), 'destination');
    assert.deepEqual(view.departures, []);
  }
});

const sourceWithNumbers = [
  'Date,Description,Account,Amount',
  '2026-12-16,Market card 123456789012,Checking,-19.27',
  '2026-12-17,Fuel,Card,-18.00',
].join('\n');

async function reviewSourceDescription(os) {
  const view = workflow([account, card], sourceWithNumbers, undefined, os);
  await view.show().button('Choose statement file').onPress();
  const { groups } = view.show().checklist;
  const checking = groups.find(({ value }) => value === 'Checking');
  const other = groups.find(({ value }) => value === 'Card');
  view.show().checklist.onSelect(checking);
  view.show().accountPicker.onSelect(account);
  view.show().control('positive-inflow').onChange('positive-inflow');
  view.show().control('full-text').onChange('full-text');
  return { view, checking, other };
}

test('Escape from a source-switch confirmation keeps the description decision before preview', async () => {
  const { view, checking, other } = await reviewSourceDescription('web');
  view.show().checklist.onSelect(other);
  view.show();
  const asking = view.show();
  assert.equal(asking.confirmation.title, 'Discard changes?');
  assert.equal(view.escape(), true, 'only the open modal handles Escape');
  asking.confirmation.onClose();
  view.show();
  const kept = view.show();
  assert.equal(kept.confirmation, undefined);
  assert.equal(kept.checklist.selected, checking.value);
  assert.equal(kept.control('full-text').value, 'full-text');
  assert.equal(kept.button('Preview import').disabled, false);
  assert.equal(view.requests.length, 0);
  assert.deepEqual(view.departures, []);
});

test('iOS waits for each source-switch modal to dismiss and preserves the review if the handoff expires', async () => {
  const { view, checking, other } = await reviewSourceDescription('ios');
  view.show().button('Preview import').onPress();
  const rows = view.requests[0].input.rows;
  await view.complete({ plan: { rows, toImport: [], duplicates: rows, possibleMatches: [], pendingMatches: [] }, imported: 0, changed: false });

  function chooseOtherSource() {
    view.show().button('Choose another source').onPress();
    const picking = view.show();
    assert.equal(picking.sourcePicker.visible, true);
    picking.sourcePicker.onSelect(other);
    const closing = view.show();
    assert.equal(closing.sourcePicker.visible, false);
    assert.equal(closing.checklist.selected, checking.value);
    assert.equal(closing.confirmation, undefined);
    return closing.sourcePicker.onDismiss;
  }

  const expired = chooseOtherSource();
  view.expireSourcePicker();
  expired();
  assert.equal(view.show().sourcePicker, undefined);
  assert.equal(view.show().confirmation, undefined);
  assert.equal(view.show().control('full-text').value, 'full-text');

  chooseOtherSource()();
  view.show();
  view.show().button('Discard changes').onPress();
  const closing = view.show();
  assert.equal(closing.confirmation.visible, false);
  assert.equal(closing.checklist.selected, checking.value);
  closing.confirmation.onDismiss();
  view.show();
  const switched = view.show();
  assert.equal(switched.checklist.selected, other.value);
  assert.equal(switched.control('full-text'), undefined);
  assert.deepEqual(view.departures, []);
});

async function postOtherSource(os, prepareDraft = (view) => view.show().accountPicker.onSelect(account), destination = card) {
  const view = workflow([account, destination], twoSources, undefined, os);
  await view.show().button('Choose statement file').onPress();
  const [draft, posted] = view.show().checklist.groups;
  view.show().checklist.onSelect(draft);
  await prepareDraft(view);
  view.show().checklist.onSelect(posted);
  view.show().accountPicker.onSelect(destination);
  view.show().button('Preview import').onPress();
  const rows = view.requests.at(-1).input.rows;
  const plan = { rows, toImport: rows, duplicates: [], possibleMatches: [], pendingMatches: [] };
  await view.complete({ plan, imported: 0, changed: false });
  view.show().button('Import 1 transaction').onPress();
  await view.complete({ plan, imported: 1, changed: false });
  return { view, draft, posted };
}

test('opening balance review keeps an unfinished mapping for another source', async () => {
  const destination = { ...card, is_asset: false, current_balance_cents: -5200 };
  const { view, draft } = await postOtherSource('web', undefined, destination);
  assert.equal(view.guarded, true);
  const receipt = view.show();
  receipt.button('Update balance').onPress({ currentTarget: {} });
  assert.equal(view.modalOpeners.length, 1);
  assert.deepEqual(view.departures, []);
  assert.equal(view.show().confirmation, undefined);
  assert.equal(view.show().checklist.mappings.get(draft.value).destination.id, account.id);
});

test('a posted source discloses unfinished destination mapping and guards receipt exits', async () => {
  const cases = [
    ['web', (view) => view.show().button('Done').onPress(), ['dismiss']],
    ['web', (view) => view.show().button('Review account in Activity').onPress(),
      ['dismissTo', { pathname: '/(tabs)/transactions', params: { accountId: card.id, review: '1', resetFilters: '1' } }]],
    ['web', (view) => view.show().button('View period in Reports').onPress(),
      ['dismissTo', { pathname: '/(tabs)/reports', params: { currency: 'USD', reportStart: '2026-12-14', reportEnd: '2026-12-14' } }]],
    ['ios', (view) => view.show().button('View period in Reports').onPress(),
      ['dismissTo', { pathname: '/(tabs)/reports', params: { currency: 'USD', reportStart: '2026-12-14', reportEnd: '2026-12-14' } }]],
    ['web', (view) => view.show().close.onClose(), ['dismiss']],
    ['web', (view) => assert.equal(view.browserBack(), false), ['history', -1]],
    ['android', (view) => assert.equal(view.back(), true), ['dismiss']],
    ['ios', (view) => view.remove({ type: 'POP' }), ['dispatch', { type: 'POP' }]],
  ];
  for (const [os, leave, departure] of cases) {
    const { view, draft, posted } = await postOtherSource(os);
    assert.match(view.show().text, /Another source in this file has unfinished mapping work/);
    leave(view);
    assert.match(view.show().text, /Imported transactions stay in Activity/);
    assert.deepEqual(view.departures, []);
    view.show().button('Keep editing').onPress();
    const kept = view.show();
    assert.equal(kept.checklist.mappings.get(draft.value).destination.id, account.id);
    assert.equal(kept.checklist.mappings.get(posted.value).outcome.imported, 1);
    leave(view);
    view.show().button('Discard changes').onPress();
    const leaving = view.show();
    if (os === 'ios') {
      assert.deepEqual(view.departures, []);
      leaving.confirmation.onDismiss();
      view.show();
    }
    assert.equal(view.guarded, false);
    assert.deepEqual(view.departures, [departure]);
    assert.equal(view.requests.length, 2);
  }
});

test('a replacement file clears other-source drafts only after discard and drops the old receipt', async () => {
  const { view, draft } = await postOtherSource('web');
  const receiptTitle = 'Imported 1 transaction';
  const receiptDetail = view.show().section(receiptTitle).detail;
  view.choose(null);
  await view.show().button('Import another file').onPress();
  assert.equal(view.show().confirmation, undefined);
  assert.equal(view.show().section(receiptTitle).detail, receiptDetail);

  view.choose({ name: 'replacement.csv', text: statement });
  await view.show().button('Import another file').onPress();
  assert.equal(view.show().confirmation.title, 'Discard changes?');
  view.show().button('Keep editing').onPress();
  assert.equal(view.show().section(receiptTitle).detail, receiptDetail);
  assert.equal(view.show().checklist.mappings.get(draft.value).destination.id, account.id);
  await view.show().button('Import another file').onPress();
  view.show().button('Discard changes').onPress();
  view.show();
  const replacement = view.show();
  assert.equal(replacement.section('Statement file').detail, 'replacement.csv');
  assert.equal(replacement.checklist, undefined);
  assert.equal(replacement.button('Done'), undefined);
  assert.equal(view.guarded, false);
});

test('receipt destination reuse checks replacement compatibility and account identity', async () => {
  const label = `Use ${card.name} again`;
  for (const [picked, offered] of [
    [{ name: 'matching.csv', text: 'Date,Description,Amount (USD)\n2026-12-19,Market,-15.00' }, true],
    [{ name: 'other-currency.csv', text: 'Date,Description,Amount (CAD)\n2026-12-19,Market,-15.00' }, false],
    [{ name: 'multi-source.csv', text: twoSources }, false],
    [{ name: 'bank.qbo', format: 'qbo', text: webConnectBank().replace('<CURDEF>CAD', '<CURDEF>USD') }, false],
  ]) {
    const { view } = await postOtherSource('web');
    view.choose(picked);
    await view.show().button('Import another file').onPress();
    view.show().button('Discard changes').onPress();
    view.show();
    const replacement = view.show();
    assert.equal(replacement.accountPicker.selectedId, null);
    assert.equal(Boolean(replacement.button(label)), offered);
    assert.equal(view.requests.length, 2);
    if (!offered) continue;

    view.accountRead.data = [account, { ...card, is_hidden: true }];
    assert.equal(view.show().button(label), undefined);
    replacement.button(label).onPress();
    assert.equal(view.show().accountPicker.selectedId, null);

    view.accountRead.data = [account, card];
    const formerlyAllowed = view.show().button(label);
    assert.ok(formerlyAllowed);
    view.replaceReader('another-reader');
    formerlyAllowed.onPress();
    view.show();
    assert.equal(view.show().button(label), undefined);
    assert.equal(view.requests.length, 2);
  }
});

test('an unfinished statement format survives another source posting and is ready to review again', async () => {
  const { view, draft } = await postOtherSource('web', (view) => {
    view.show().control('positive-outflow').onChange('positive-outflow');
  });
  const receipt = view.show();
  assert.match(receipt.text, /Another source in this file has unfinished mapping work/);
  receipt.checklist.onSelect(draft);
  assert.equal(view.show().control('positive-outflow').value, 'positive-outflow');
  assert.equal(view.show().button('Preview import').disabled, true);
  assert.equal(view.requests.length, 2);
});

test('reselecting detected format and completing or matching a source leaves the receipt exits clean', async () => {
  for (const prior of ['untouched', 'matched', 'posted', 'awaiting bank']) {
    const { view } = await postOtherSource('web', async (view) => {
      const untouched = view.show();
      for (const value of ['iso', 'positive-inflow', 'decimal-point']) {
        const control = untouched.control(value);
        assert.equal(control.value, value);
        control.onChange(value);
      }
      assert.equal(view.guarded, false);
      for (const [override, detected] of [
        ['mdy', 'iso'], ['positive-outflow', 'positive-inflow'], ['decimal-comma', 'decimal-point'],
      ]) {
        view.show().control(override).onChange(override);
        view.show();
        assert.equal(view.guarded, true);
        view.show().control(detected).onChange(detected);
        view.show();
        assert.equal(view.guarded, false);
      }
      if (prior === 'untouched') return;
      view.show().accountPicker.onSelect(account);
      view.show().button('Preview import').onPress();
      const rows = view.requests.at(-1).input.rows;
      const plan = { rows, toImport: prior === 'posted' ? rows : [], duplicates: prior === 'matched' ? rows : [],
        possibleMatches: [], pendingMatches: prior === 'awaiting bank' ? rows : [] };
      await view.complete({ plan, imported: 0, changed: false });
      if (prior === 'posted') {
        view.show().button('Import 1 transaction').onPress();
        await view.complete({ plan, imported: 1, changed: false });
      }
    });
    const receipt = view.show();
    assert.doesNotMatch(receipt.text, /unfinished mapping work/);
    assert.equal(receipt.button('Choose another account from this file').variant, prior === 'untouched' ? 'primary' : 'secondary');
    assert.equal(receipt.button('Done').variant, prior === 'untouched' ? 'secondary' : 'primary');
    if (prior !== 'untouched') assert.doesNotMatch(receipt.text, /more accounts? in this file to review/);
    assert.equal(view.guarded, false);
    view.show().button('Done').onPress();
    assert.deepEqual(view.departures, [['dismiss']]);
  }
});

test('sign-out and replacement sign-in remove the receipt, draft and any discard prompt', async () => {
  for (const readerId of [null, 'another-reader', 'reader']) {
    const { view } = await postOtherSource('web');
    view.show().button('Done').onPress();
    assert.ok(view.show().confirmation);
    view.replaceReader(readerId);
    view.show();
    const next = view.show();
    assert.equal(next.checklist, undefined);
    assert.equal(next.confirmation, undefined);
    assert.equal(next.button('Done'), undefined);
    assert.equal(view.reload(), true);
    assert.equal(view.guarded, false);
    assert.deepEqual(view.departures, []);
  }
});

test('a timed out verification cannot submit a CSV after another review has started', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { view, plan } = await previewExitFile('android', (rows) => ({ toImport: rows }));
  const profile = Promise.withResolvers();
  let rpcCount = 0;
  view.backend.profile = () => profile.promise;
  view.backend.import = async () => { rpcCount++; return { plan, imported: 2, changed: false }; };
  const prior = view.show().button('Import 2 transactions');
  prior.onPress();
  const verify = view.runRequest();
  assert.equal(view.show().close.closeDisabled, true);
  t.mock.timers.tick(15_000);
  await verify;
  const retry = view.show();
  assert.match(retry.error.message, /No import started/);
  assert.equal(retry.close.closeDisabled, false);
  assert.equal(retry.button('Import 2 transactions'), undefined);
  prior.onPress();
  assert.equal(view.requests.length, 2);
  retry.button('Retry preview').onPress();
  assert.equal(view.requests.at(-1).approval, undefined);
  profile.resolve(view.profile.data);
  await new Promise(setImmediate);
  assert.equal(rpcCount, 0);
  assert.equal(view.show().button('Import 2 transactions'), undefined);
});

test('a stalled CSV preview releases the editor and preserves the original file and format', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const view = workflow();
  await view.show().button('Choose statement file').onPress();
  view.show().accountPicker.onSelect(account);
  view.show().control('positive-inflow').onChange('positive-inflow');
  view.show().control('mdy').onChange('mdy');
  view.show().button('Preview import').onPress();
  const held = Promise.withResolvers();
  let transport;
  view.backend.import = (_client, _input, _approval, signal) => {
    transport = signal;
    return held.promise;
  };
  const preview = view.runRequest();
  await new Promise(setImmediate);
  assert.equal(transport.aborted, false);
  t.mock.timers.tick(15_000);
  await preview;
  assert.equal(transport.aborted, true);
  const retry = view.show();
  assert.match(retry.error.message, /preview took too long/);
  assertFilePreviewDescription(retry, 'Retry preview', 'web');
  assert.equal(retry.control('mdy').value, 'mdy');
  assert.equal(retry.close.closeDisabled, false);
  retry.button('Retry preview').onPress();
  assert.deepEqual(view.requests.at(-1).input, view.requests[0].input);
  held.reject(new Error('Late reply'));
  await new Promise(setImmediate);
  assert.equal(view.show().error, undefined);
  assert.equal(view.show().close.closeDisabled, true);
});

async function openReviewCsv(os, file = reviewerFile.text, dimensions) {
  const view = workflow([account], file, dimensions, os);
  await view.show().button('Choose statement file').onPress();
  view.show().accountPicker.onSelect(account);
  view.show().singleAccount.onPress();
  view.show().control('positive-inflow').onChange('positive-inflow');
  return view;
}

test('Android text resizing keeps the current mapping and never starts or repeats a statement request', async () => {
  const dimensions = { width: 390, fontScale: 1 };
  const view = await openReviewCsv('android', reviewerFile.text, dimensions);
  view.show().headingRow.onLayout({ nativeEvent: { layout: { width: 318 } } });
  for (const fontScale of [1, 1.5, 2, 1]) {
    dimensions.fontScale = fontScale;
    const mapping = view.show();
    assert.equal(mapping.icons.includes('document-text-outline'), fontScale === 1);
    assert.equal(mapping.accountPicker.selectedId, account.id);
    assert.equal(mapping.singleAccount['aria-checked'], true);
    assert.equal(mapping.control('positive-inflow').value, 'positive-inflow');
    assert.equal(mapping.button('Preview import').disabled, false);
    assert.equal(view.requests.length, 0);
  }

  view.show().button('Preview import').onPress();
  const { rows } = view.requests[0].input;
  assert.deepEqual(rows.map(row => row.amountCents), [-1875, -425]);
  assert.equal(view.requests[0].approval, undefined);
  await view.complete({ plan: { rows, toImport: rows, duplicates: [], possibleMatches: [], pendingMatches: [] },
    imported: 0, changed: false });
  for (const fontScale of [1.5, 1]) {
    view.changeAppState('background');
    view.setAccessStatus('checking');
    view.cover();
    dimensions.fontScale = fontScale;
    view.changeAppState('active');
    view.setAccessStatus('ready');
    assert.equal(view.show().button('Import 2 transactions').disabled, false);
    assert.equal(view.requests.length, 1);
  }
  view.replaceReader('next-reader');
  assert.equal(view.show().button('Import 2 transactions'), undefined);
  assert.equal(view.requests.length, 1);
});

function fictionalCardNumber(separator = '') {
  return Array.from({ length: 4 }, () => String(42).repeat(2)).join(separator);
}

test('CSV card number omission is separate from references and persists through Preview, Save and Check', async () => {
  const displayed = fictionalCardNumber(' ');
  const original = fictionalCardNumber('-');
  const file = [
    'Date,Description,Original Description,Amount',
    `2026-12-10,Local ${displayed},Plain merchant,-9.75`,
    `2026-12-11,Return,Original ${original},2.50`,
    '2026-12-12,Invoice 123456789012,Memo ending 9981,-10.25',
    '2026-12-13,Shop 9981,Regular memo,-6.75',
  ].join('\n');
  for (const os of ['web', 'ios', 'android']) {
    const view = await openReviewCsv(os, file);
    const blocked = view.show();
    assert.equal(blocked.button('Preview import').disabled, true);
    assert.match(blocked.text, /Lines 2, 3/);
    assert.match(blocked.text, /choose the corrected file/);
    for (const fixture of [displayed, original]) assert.equal((blocked.text + blocked.previewText()).includes(fixture), false);
    assert.equal(blocked.columnMapping.sample.some((value) => value.includes(displayed)), false);
    assert.equal(blocked.control('full-text'), undefined);
    blocked.button('Preview import').onPress();
    assert.equal(view.requests.length, 0);
    blocked.button('Skip rows with possible card numbers').onPress();
    const omitted = view.show();
    assert.match(omitted.text, /stay out of Preview, Import, and Check/);
    assert.equal(omitted.button('Preview import').disabled, true);
    omitted.control('full-text').onChange('full-text');
    assert.equal(view.show().button('Preview import').disabled, false);
    blocked.button('Preview import').onPress();
    assert.equal(view.requests.length, 0, 'a captured action can’t preview an old selection');
    view.show().button('Preview import').onPress();
    const rows = view.requests[0].input.rows;
    assert.equal(rows.some(statementRowHasPaymentCardNumber), false);
    assert.deepEqual(rows.map(({ line, description, amountCents }) => [line, description, amountCents]),
      [[4, 'Invoice 123456789012', -1025], [5, 'Shop 9981', -675]]);
    assert.equal(view.requests[0].scope.skipped, 2);
    const plan = { rows, toImport: rows, duplicates: [], possibleMatches: [], pendingMatches: [] };
    await view.complete({ plan, imported: 0, changed: false });
    view.show().button('Import 2 transactions').onPress();
    view.backend.import = async () => { throw new ImportConnectionError(); };
    await view.runRequest();
    view.show().button('Check for imported rows').onPress();
    assert.deepEqual(view.requests.map(({ approval }) => approval?.approved), [undefined, [4, 5], undefined]);
    assert.deepEqual(view.requests.map(({ input }) => input.rows.map(({ line }) => line)), [[4, 5], [4, 5], [4, 5]]);
    const sent = JSON.stringify(view.requests.map(({ input }) => input));
    assert.equal(sent.includes(displayed) || sent.includes(original), false);
  }
});

test('omitting all possible card number rows or changing destinations cannot send a statement', async () => {
  const fixture = fictionalCardNumber();
  const second = { ...account, id: 'alternate', name: 'Alternate' };
  const view = workflow([account, second], [
    'Date,Description,Amount',
    `2026-12-10,Merchant ${fixture},-7.25`,
  ].join('\n'), undefined, 'android');
  await view.show().button('Choose statement file').onPress();
  view.show().accountPicker.onSelect(account);
  view.show().singleAccount.onPress();
  view.show().control('positive-inflow').onChange('positive-inflow');
  const omit = view.show().button('Skip rows with possible card numbers');
  omit.onPress();
  const empty = view.show();
  assert.match(empty.text, /No rows left to preview/);
  assert.equal(empty.button('Preview import').disabled, true);
  empty.button('Preview import').onPress();
  view.show().accountPicker.onSelect(second);
  view.show().accountPicker.onSelect(account);
  omit.onPress();
  assert.ok(view.show().button('Skip rows with possible card numbers'));
  assert.equal(view.show().button('Preview import').disabled, true);
  assert.equal(view.requests.length, 0);
  view.choose({ name: 'corrected.csv', text: 'Date,Description,Amount\n2026-12-10,Merchant,-7.25' });
  await view.show().button('Choose corrected file').onPress();
  const replacement = view.show();
  replacement.button('Discard changes').onPress();
  view.show();
  assert.equal(view.show().section('Statement file').detail, 'corrected.csv');
  view.show().accountPicker.onSelect(account);
  view.show().singleAccount.onPress();
  view.show().control('positive-inflow').onChange('positive-inflow');
  assert.equal(view.show().button('Skip rows with possible card numbers'), undefined);
  assert.equal(view.requests.length, 0, 'correcting a file still requires explicit Preview');
  const corrected = view.show().button('Preview import');
  assert.equal(corrected.disabled, false);
  corrected.onPress();
  assert.deepEqual(view.requests[0].input.rows.map(({ description, amountCents }) => [description, amountCents]), [['Merchant', -725]]);
});

test('OFX and QFX offer explicit card number omission and CAMT accepts a corrected file', async () => {
  const fixture = fictionalCardNumber('-');
  const credit = { ...account, id: 'file-card', type: 'credit' };
  const ofx = `<OFX><CREDITCARDMSGSRSV1><CCSTMTTRNRS><CCSTMTRS><CURDEF>USD</CURDEF>
    <CCACCTFROM><ACCTID>fixture-account</ACCTID></CCACCTFROM><BANKTRANLIST>
    <STMTTRN><DTPOSTED>20261223083000[-8:PST]</DTPOSTED><TRNAMT>-12.75</TRNAMT><FITID>fixture-charge</FITID><NAME>Tea shop ${fixture}</NAME></STMTTRN>
    <STMTTRN><DTPOSTED>20261224</DTPOSTED><TRNAMT>4.50</TRNAMT><FITID>fixture-return</FITID><NAME>Return</NAME></STMTTRN>
    </BANKTRANLIST></CCSTMTRS></CCSTMTTRNRS></CREDITCARDMSGSRSV1></OFX>`;
  const entry = (date, amount, direction, reference, description) => `<Ntry><NtryRef>${reference}</NtryRef>
    <Amt Ccy="USD">${amount}</Amt><CdtDbtInd>${direction}</CdtDbtInd><Sts><Cd>BOOK</Cd></Sts>
    <BookgDt><Dt>${date}</Dt></BookgDt><NtryDtls><TxDtls><AddtlTxInf>${description}</AddtlTxInf></TxDtls></NtryDtls></Ntry>`;
  const camt = `<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.08">
    <BkToCstmrStmt><Stmt><Acct><Id><Othr><Id>fixture-account</Id></Othr></Id><Ccy>USD</Ccy></Acct>
    ${entry('2026-12-23', '12.75', 'DBIT', 'fixture-charge', `Tea shop ${fixture}`)}
    ${entry('2026-12-24', '4.50', 'CRDT', 'fixture-refund', 'Return')}
    </Stmt></BkToCstmrStmt></Document>`;
  for (const [format, os] of [['ofx', 'web'], ['qfx', 'ios']]) {
    const view = workflow([credit], statement, undefined, os);
    view.choose({ format, name: `statement.${format}`, text: ofx });
    await view.show().button('Choose statement file').onPress();
    view.show().accountPicker.onSelect(credit);
    view.show().singleAccount.onPress();
    const blocked = view.show();
    assert.equal(blocked.button('Preview import').disabled, true, format);
    assert.equal(blocked.control('full-text'), undefined, format);
    blocked.button('Skip rows with possible card numbers').onPress();
    assert.equal(view.show().button('Preview import').disabled, false, format);
    view.show().button('Preview import').onPress();
    const input = view.requests.at(-1).input;
    assert.equal(input.bankStatement.format, format);
    assert.equal(input.rows.length, 1);
    assert.equal(input.rows[0].amountCents, 450);
    assert.equal(JSON.stringify(input).includes(fixture), false);
  }
  // CAMT already keeps only safe narration. A file with no safe narration
  // for an entry stops before any selected rows reach the matcher.
  const view = workflow([account], statement, undefined, 'android');
  view.choose({ format: 'camt', name: 'statement.camt', text: camt });
  await view.show().button('Choose statement file').onPress();
  const refused = view.show();
  assert.match(refused.error.message, /no usable transaction description.*choose the corrected file/);
  assert.equal(refused.error.message.includes(fixture), false);
  assert.equal(refused.button('Preview import'), undefined);
  assert.equal(view.requests.length, 0);
  view.choose({ format: 'camt', name: 'corrected.camt', text: camt.replace(fixture, '') });
  await refused.button('Choose statement file').onPress();
  view.show().accountPicker.onSelect(account);
  view.show().singleAccount.onPress();
  view.show().button('Preview import').onPress();
  assert.deepEqual(view.requests[0].input.rows.map(({ amountCents }) => amountCents), [-1275, 450]);
});

test('SimpleFIN card number omission preserves separate approval and match reads', async () => {
  const fixture = fictionalCardNumber();
  const safe = bridgeAccount('Books');
  const source = { ...safe, transactions: [...safe.transactions, ...bridgeAccount(`Memo ${fixture}`).transactions] };
  const view = workflow();
  view.trackSimplefinMatches();
  const reads = [];
  view.backend.simplefinMatches = async (_, { rows }) => {
    reads.push(rows.map(({ line }) => line));
    return [];
  };
  view.show().bridge.onChoose(source, { accounts: [source] });
  const blocked = selectBridgeDestination(view, account);
  assert.equal(blocked.button('Preview import').disabled, true);
  assert.equal(view.requests.length, 0);
  blocked.button('Skip rows with possible card numbers').onPress();
  const preview = view.show();
  assert.equal(preview.button('Preview import').disabled, false);
  preview.button('Preview import').onPress();
  const input = view.requests.at(-1).input;
  assert.equal(input.bankStatement.simplefinReviewId, source.reviewId);
  assert.equal(JSON.stringify(input).includes(fixture), false);
  assert.equal(input.rows.length, 1);
  await view.complete(simplefinApprovalResult(input));
  view.show();
  await view.runSimplefinMatchCheck();
  view.backend.import = (_, selected, approval) => simplefinApprovalResult(selected, approval);
  view.show().button('Import 1 transaction').onPress();
  await view.runRequest();
  assert.deepEqual(reads, [[2], [2]]);
  assert.equal(view.show().button('Check for imported rows'), undefined);
  assert.deepEqual(view.requests.map(({ approval }) => approval?.approved), [undefined, [2]]);
  assert.equal(view.requests.at(-1).input.bankStatement.requestId, input.bankStatement.requestId);
});

test('a possible card number in a destination or legacy category group is never sent by this screen', async () => {
  const fixture = fictionalCardNumber();
  const destination = { ...account, name: `Legacy ${fixture}` };
  const blocked = workflow([destination], 'Date,Description,Amount\n2026-12-12,Tea,-7.25');
  await blocked.show().button('Choose statement file').onPress();
  blocked.show().accountPicker.onSelect(destination);
  blocked.show().singleAccount.onPress();
  blocked.show().control('positive-inflow').onChange('positive-inflow');
  assert.match(blocked.show().text + (blocked.show().error?.message ?? ''), /Rename it without the number/);
  assert.equal(blocked.show().section('Destination account').detail.includes(fixture), false);
  blocked.show().button('Preview import').onPress();
  assert.equal(blocked.requests.length, 0);

  const { view } = await previewCategoryFile();
  const stale = view.show().categories;
  stale.onToggle(stale.suggestions[0]);
  view.tree.data = [{ ...view.tree.data[0], name: `Legacy ${fixture}` }];
  const categoryReview = view.show();
  assert.equal(categoryReview.categories.suggestions.length, 0);
  assert.equal(categoryReview.button('Import 2 transactions').disabled, true);
  categoryReview.categories.onClear();
  view.show().button('Import 2 transactions').onPress();
  assert.deepEqual(view.requests.at(-1).approval.approved, [2, 3]);
  assert.equal(view.requests.at(-1).approval.categoryReview, undefined);
});

test('a repeated CSV approval can find every selected row without proving who saved it', async () => {
  for (const os of ['android', 'ios', 'web']) {
    const view = await openReviewCsv(os);
    const calls = [];
    // The transport delivers only the second response. No extra tap or application retry.
    view.backend.import = (_, input, approval) => prepareCsvImport({ rpc(name, args) {
      assert.equal(name, 'import_reviewed_csv_transactions_v5');
      calls.push(args);
      const lines = args.p_rows.map(row => row.line);
      return { single: async () => ({ data: {
        new_lines: approval ? [] : lines, exact_match_lines: approval ? lines : [],
        possible_match_lines: [], pending_match_lines: [], pending_match_deadlines: {}, possible_match_evidence: {},
        inserted_count: 0, preview_changed: Boolean(approval),
      } }) };
    } }, input, approval);
    view.show().button('Preview import').onPress();
    await view.runRequest();
    const preview = view.show();
    assert.equal(preview.button('Check account activity'), undefined);
    const approve = preview.button('Import 2 transactions');
    approve.onPress();
    await view.runRequest();
    const checked = view.show();
    assert.equal(checked.error, undefined, os);
    assert.match(checked.text, /2 of 2 selected rows now have an exact match in this account/);
    assert.doesNotMatch(checked.text, /saved|successfully|already imported|added no transactions|importing again/i);
    assert.equal(checked.section('Review the import').headingRef.key, 'response');
    for (const label of ['Import 2 transactions', 'Check for imported rows', 'Done', 'Update balance']) {
      assert.equal(checked.button(label), undefined);
    }
    assert.equal(checked.buttonLabels.filter(label => label === 'Check account activity').length, 1);
    const action = checked.button('Check account activity');
    action.onPress({ currentTarget: {} });
    assert.deepEqual(view.modalOpeners.map(modal => modal.href), [{ pathname: '/account/activity/[id]', params: { id: account.id } }]);
    approve.onPress();
    assert.deepEqual(calls.map(call => call.p_approved_lines), [undefined, [2, 3]]);
    assert.deepEqual(calls[1].p_rows.map(row => row.amount_cents), [-1875, -425]);
    assert.equal(view.requests.length, 2);
  }
});

test('a changed amount stays reviewable and only a new approval can import it', async () => {
  const { view, plan } = await previewExitFile('android', rows => ({ toImport: rows }));
  const [first, second] = plan.rows;
  const updated = csv.planImport(plan.rows, [first, { ...second, amountCents: second.amountCents + 1 }]);
  view.show().button('Import 2 transactions').onPress();
  await view.complete({ plan: updated, imported: 0, changed: true });
  const result = view.show();
  assert.match(result.text, /1 of 2 selected rows now has an exact match/);
  assert.deepEqual(result.preview.approvedRows.map(row => row.amountCents), [second.amountCents]);
  assert.equal(view.requests.length, 2);
  result.button('Import 1 transaction').onPress();
  assert.deepEqual(view.requests.at(-1).approval.approved, [second.line]);
  await view.complete({ plan: updated, imported: 1, changed: false });
  const receipt = view.show();
  assert.ok(receipt.button('Review account in Activity'));
  assert.doesNotMatch(receipt.text, /selected rows now/);
});

test('older exact matches cannot confirm a selected row that now has a bank hold', async () => {
  const { view, plan } = await previewExitFile('ios', ([prior, selected]) => ({ duplicates: [prior], toImport: [selected] }));
  view.show().button('Import 1 transaction').onPress();
  await view.complete({ plan: { ...plan, toImport: [], pendingMatches: plan.toImport }, imported: 0, changed: true });
  const result = view.show();
  assert.match(result.error.message, /ledger changed.*Check account activity/);
  assert.doesNotMatch(result.text, /selected row now|already imported/);
  assert.ok(result.button('Check account activity'));
  assert.equal(result.button('Import 1 transaction'), undefined);
  assert.equal(view.requests.length, 2);
});

test('a partial CSV match counts only approved lines and requires fresh category and override choices', async () => {
  const { view, plan } = await previewCategoryFile();
  const { categories } = view.show();
  categories.onToggle(categories.suggestions[0]);
  view.show().preview.onOverride(5);
  const approve = view.show().button('Import 3 transactions');
  approve.onPress();
  assert.equal(view.requests.at(-1).approval.categoryReview.assignments.length, 2);
  // Line 4 was an older duplicate. Line 5 is still only a possible match.
  await view.complete({ plan: { ...plan, toImport: [plan.rows[1]], duplicates: [plan.rows[0], plan.rows[2]] },
    imported: 0, changed: true });
  const refreshed = view.show();
  assert.match(refreshed.text, /1 of 3 selected rows now has an exact match.*categor/i);
  assert.equal(refreshed.buttonLabels.filter(label => label === 'Check account activity').length, 1);
  assert.equal(refreshed.preview.activityAction, undefined);
  assert.deepEqual(refreshed.preview.overrides, []);
  assert.equal(refreshed.categories.choices.size, 0);
  assert.equal(refreshed.button('Import 3 transactions'), undefined);
  approve.onPress();
  assert.equal(view.requests.length, 2);
  refreshed.button('Import 1 transaction').onPress();
  assert.deepEqual(view.requests.at(-1).approval, { approved: [3], reviewedPossible: [5], reviewedPending: [], overrides: [] });
});

test('an exact match can be hidden and the Activity action stays bound to the reviewed account and reader', async () => {
  const view = await openReviewCsv('android', 'Date,Description,Amount,Hidden\n2026-12-13,Tea,-4.25,yes');
  view.show().button('Preview import').onPress();
  const { rows } = view.requests[0].input;
  assert.equal(rows[0].hidden, true);
  const plan = { rows, toImport: rows, duplicates: [], possibleMatches: [], pendingMatches: [] };
  await view.complete({ plan, changed: false, imported: 0 });
  view.show().button('Import 1 transaction').onPress();
  await view.complete({ plan: { ...plan, toImport: [], duplicates: rows }, changed: true, imported: 0 });
  const result = view.show();
  assert.match(result.text, /Your selected row now has an exact match.*Hidden/);
  const check = () => result.button('Check account activity').onPress({ currentTarget: {} });
  view.setAccessStatus('checking');
  check();
  view.setAccessStatus('ready');
  view.accountRead.data = [{ ...account, is_hidden: true }];
  check();
  assert.doesNotMatch(view.show().text, /selected row now has an exact match/);
  view.accountRead.data = [account];
  view.replaceReader('other');
  check();
  assert.equal(view.show().button('Check account activity'), undefined);
  assert.deepEqual(view.modalOpeners, []);
  assert.equal(view.requests.length, 2);
});

// Attach the actual form ScrollView and response refs before the workflow's
// layout effects. Native measurement can finish after another user action.
function statementViewport(view, os) {
  const jsx = (type, props) => ({ type, props });
  const { Screen, ErrorNotice } = loadModule('apps/mintea/components/ui.tsx', {
    react: {}, 'react/jsx-runtime': { jsx, jsxs: jsx },
    'react-native': { Animated: { View: 'animated' }, Platform: { OS: os }, ScrollView: 'scroll', View: 'view', Text: 'text' },
    'react-native-safe-area-context': { SafeAreaView: 'safe' }, '@expo/vector-icons/Ionicons': {}, '@mintea/core': {},
    nativewind: { cssInterop: (component) => component }, '../lib/theme': {}, '../lib/segmentStyles': {},
    '../lib/useMotionAllowed': {}, '../lib/formKeyboard': { formKeyboardDismissMode },
  });
  const offsets = [];
  const panel = { scrollTo: (point) => offsets.push(point) };
  const content = {};
  const measurements = [];
  let handlers;
  const attached = [];
  function attach(ref, name) {
    if (!ref) return;
    const set = node => { if (typeof ref === 'function') ref(node); else ref.current = node; };
    set({ name, measureLayout(relativeTo, measured, failed) {
      assert.equal(relativeTo, content);
      measurements.push({ name, measured, failed });
    } });
    attached.push(() => set(null));
  }
  const show = () => view.show((_, nodes) => {
    const screen = Screen(nodes.find(node => node.type === 'Screen').props);
    handlers = screen.props.children.props.children[1].props;
    if (os === 'web') {
      assert.equal(handlers.ref, undefined);
      assert.equal(handlers.onScrollBeginDrag, undefined);
      assert.equal(handlers.onScroll, undefined);
      return;
    }
    assert.ok(handlers.ref && handlers.innerViewRef, 'statement form must expose its viewport and scroll content');
    handlers.ref.current = panel;
    handlers.innerViewRef.current = content;
    for (const detach of attached.splice(0)) detach();
    const { props } = nodes.find(({ props }) => (props.headingRef ?? props.ref)?.key === 'response') ?? {};
    if (props?.ref) {
      assert.notEqual(props.accessible, true, 'the warning must not group both recovery actions');
      assert.equal(props.collapsable, false, 'retain the native measurement anchor');
      const notice = nodes.find(({ type }) => type === 'ErrorNotice');
      const alert = ErrorNotice(notice.props).props.children[0];
      assert.equal(alert.type, 'text');
      assert.equal(alert.props.accessibilityRole, 'alert');
      attach(alert.props.ref, 'alert text');
      const receipt = nodes.find(node => node.type.name === 'SectionHeading' && node.props.title.startsWith('Imported '));
      if (receipt) attach(receipt.props.headingRef, receipt.props.title);
    }
    attach(props?.headingRef ?? props?.ref, props?.title ?? 'error region');
    const comparison = nodes.find(({ type, props }) => type === 'Text' &&
      typeof props.children === 'string' && props.children.includes('This check added no transactions.'));
    if (comparison) attach(comparison.props.ref, 'comparison text');
  });
  return { show, offsets, measurements, get handlers() { return handlers; } };
}

test('native statement responses reveal the warning and subsequent comparison in the same form once each', async () => {
  for (const os of ['ios', 'android', 'web']) {
    const view = await openReviewCsv(os);
    const form = statementViewport(view, os);
    form.show().button('Preview import').onPress();
    const rows = view.requests[0].input.rows;
    const plan = { rows, duplicates: [], possibleMatches: [], pendingMatches: [], toImport: rows };
    await view.complete({ plan, imported: 0, changed: false });
    const preview = form.show();
    if (os !== 'web') form.measurements.shift().measured(0, 1024);
    view.backend.import = async () => { throw new Error('Connection interrupted.'); };
    preview.button('Import 2 transactions').onPress();
    form.show();
    assert.equal(form.measurements.length, 0, 'do not reveal the earlier preview while saving');
    await view.runRequest();
    const recovery = form.show();
    assert.ok(recovery.button('Check account activity'));
    if (os !== 'web') {
      const warning = form.measurements.shift();
      assert.equal(warning.name, 'error region');
      warning.measured(0, 8);
    }
    recovery.button('Check for imported rows').onPress();
    await view.complete({ plan: { ...plan, duplicates: rows, toImport: [] }, imported: 0, changed: false });
    assert.match(form.show().text, /2 of 2 selected rows now have an exact match.*This check added no transactions/);
    if (os !== 'web') {
      const comparison = form.measurements.shift();
      assert.equal(comparison.name, 'comparison text', 'a long destination can fill the space below the heading');
      comparison.measured(0, 1680);
    }
    form.show();
    assert.equal(form.measurements.length, 0);
    assert.deepEqual(form.offsets, os === 'web' ? [] : [1012, 0, 1668].map(y => ({ y, animated: false })));
    assert.deepEqual(view.restoredFocus.map(({ target }) => target.name),
      os === 'web' ? [] : ['Review the import', 'alert text', 'comparison text']);
    assert.equal(view.focus.filter(key => key === 'response').length, os === 'web' ? 3 : 0);
    assert.deepEqual(view.requests.map(request => Boolean(request.approval)), [false, true, false]);
  }
});

test('native statement responses respect a new reading position, lost access and later requests', async () => {
  for (const os of ['ios', 'android']) {
    const view = await openReviewCsv(os);
    const form = statementViewport(view, os);
    view.backend.import = async () => { throw new ImportConnectionError(); };
    let response = form.show();
    for (const move of [
      () => form.handlers.onScrollBeginDrag(), () => form.handlers.onFocus(), () => form.handlers.onTouchStart(),
      () => view.blurRoute(), () => view.background(),
      () => { view.setAccessStatus('checking'); form.show(); view.setAccessStatus('ready'); },
      () => {
        view.accountRead.data = [{ ...account, name: 'Renamed during preview' }];
        form.show();
        view.accountRead.data = [account];
      },
    ]) {
      (response.button('Retry preview') ?? response.button('Preview import')).onPress();
      form.show();
      move();
      await view.runRequest();
      response = form.show();
      assert.ok(response.button('Retry preview'));
      assert.equal(form.measurements.length, 0, os);
    }
    response.button('Retry preview').onPress();
    await view.runRequest();
    response = form.show();
    form.handlers.onScrollBeginDrag();
    form.measurements.shift().measured(0, 20);
    response.button('Retry preview').onPress();
    await view.runRequest();
    response = form.show();
    response.button('Retry preview').onPress();
    form.measurements.shift().measured(0, 20);
    const rows = view.requests.at(-1).input.rows;
    const plan = { rows, duplicates: [], possibleMatches: [], pendingMatches: [], toImport: rows };
    await view.complete({ plan, imported: 0, changed: false });
    const preview = form.show();
    view.setAccessStatus('checking');
    form.measurements.shift().measured(0, 1400);
    view.setAccessStatus('ready');
    assert.deepEqual(view.restoredFocus, []);
    assert.deepEqual(form.offsets, []);
    preview.button('Import 2 transactions').onPress();
    await view.complete({ plan, imported: 2, changed: false });
    form.show();
    form.measurements.shift().measured(0, 85);
    assert.deepEqual(form.offsets, [{ y: 73, animated: false }]);
    assert.deepEqual(view.restoredFocus.map(({ target }) => target.name), ['Imported 2 transactions']);
    assert.equal(view.requests.filter(({ approval }) => approval).length, 1);
  }
});

test('native statement responses leave wheel, status-bar and notification-shade movement alone', async () => {
  for (const os of ['ios', 'android']) {
    const view = await openReviewCsv(os);
    const form = statementViewport(view, os);
    const moveTo = y => form.handlers.onScroll({ nativeEvent: { contentOffset: { x: 0, y } } });
    view.backend.import = async () => { throw new ImportConnectionError(); };
    const start = form.show();
    assert.deepEqual(view.nativeListeners(), { readers: 1, blur: Number(os === 'android') });
    moveTo(350);
    start.button('Preview import').onPress();
    moveTo(350);
    await view.runRequest();
    let response = form.show();
    const beforeMove = form.measurements.shift();
    assert.ok(beforeMove, 'repeated layout at the same offset is not an interaction');
    moveTo(os === 'ios' ? 320 : 379);
    beforeMove.measured(0, 900);
    for (const interrupt of [() => moveTo(280), ...(os === 'android' ? [() => view.openNotificationShade()] : [])]) {
      response.button('Retry preview').onPress();
      interrupt();
      await view.runRequest();
      response = form.show();
      assert.equal(form.measurements.length, 0);
    }
    assert.deepEqual(form.offsets, []);
    assert.deepEqual(view.restoredFocus, []);
    view.cover();
    assert.deepEqual(view.nativeListeners(), { blur: 0, readers: 0 });
  }
});

test('native statement responses announce no details and wait for an explicit screen reader jump', async () => {
  for (const os of ['ios', 'android']) {
    const view = await openReviewCsv(os);
    const form = statementViewport(view, os);
    view.changeReader(true);
    form.show().button('Preview import').onPress();
    const { rows } = view.requests[0].input;
    const plan = { rows, toImport: rows, duplicates: [], possibleMatches: [], pendingMatches: [] };
    await view.complete({ plan, changed: false, imported: 0 });
    const preview = form.show();
    assert.equal(preview.close.action.label, 'Show result');
    assert.deepEqual(view.announcements, ['Import result available. Use Show result in the header to go to it.']);
    assert.equal(form.measurements.length, 0);
    assert.deepEqual(view.restoredFocus, []);
    view.backend.import = async () => { throw new ImportConnectionError(); };
    preview.button('Import 2 transactions').onPress();
    assert.equal(form.show().close.action, undefined);
    await view.runRequest();
    const recovery = form.show();
    assert.equal(recovery.error.liveRegion, 'none');
    form.show();
    assert.equal(form.measurements.length, 0);
    preview.close.action.onPress();
    assert.equal(form.measurements.length, 0, 'a stale shortcut must not reveal a later response');
    recovery.close.action.onPress();
    const warning = form.measurements.shift();
    assert.equal(warning.name, 'error region');
    warning.measured(0, 5);
    assert.equal(view.restoredFocus[0].target.name, 'alert text');
    assert.ok(recovery.button('Check account activity'));
    recovery.button('Check for imported rows').onPress();
    await view.complete({ plan: { ...plan, duplicates: rows, toImport: [] }, imported: 0, changed: false });
    const check = form.show();
    assert.deepEqual(view.announcements, Array(3).fill(view.announcements[0]));
    assert.equal(form.measurements.length, 0);
    check.close.action.onPress();
    view.setAccessStatus('checking');
    form.measurements.shift().measured(0, 3000);
    view.setAccessStatus('ready');
    check.close.action.onPress();
    const result = form.measurements.shift();
    assert.equal(result.name, 'comparison text');
    result.measured(0, 2700);
    assert.deepEqual(form.offsets, [{ y: 0, animated: false }, { y: 2688, animated: false }]);
    assert.deepEqual(view.restoredFocus.map(({ target }) => target.name), ['alert text', 'comparison text']);
    assert.deepEqual(view.requests.map(request => Boolean(request.approval)), [false, true, false]);
  }
});

async function checkRecoveryFocus(t, delayedDetection) {
  const { root, document, visibleNodes } = mountDomFixture(t);
  const buttons = new Map();
  let selectAccount, confirm, setSign;
  // React owns reconciliation and refs. Replacing the focused button, even
  // with the same label, sends the in-memory host's focus back to its body.
  const dimensions = { width: 320, fontScale: 2 };
  let summary;
  const view = workflow([account], reviewerFile.text, dimensions, 'ios', undefined, (type, props, key) => {
    if (type.name === 'ImportWorkflow' || type.name === 'NativeRecoverySummary') {
      return React.createElement(type, { ...props, key });
    }
    if (type === 'View' && props.onLayout && props.style?.minHeight != null) summary = props;
    if (type === 'Button') {
      buttons.set(props.label, props);
      return React.createElement('button', { key, disabled: props.disabled || props.loading }, props.label);
    }
    if (type === 'AccountPicker') selectAccount = props.onSelect;
    if (type === 'Pressable' && props.accessibilityRole === 'checkbox' &&
        props.children?.[1]?.props.children === 'This file contains transactions for one account') confirm = props.onPress;
    if (type === 'SegmentedControl' && props.options.some(({ value }) => value === 'positive-inflow')) setSign = props.onChange;
    if (type === 'ErrorNotice') return React.createElement('span', { key, ref: props.messageRef }, props.message);
    const ref = props.headingRef ?? props.ref;
    const host = { key, ref: typeof ref === 'string' ? undefined : ref };
    if (type.name === 'SectionHeading') return React.createElement('h2', host, props.title);
    if (type === 'Text' || type === 'View') {
      return React.createElement(type === 'Text' ? 'span' : 'div', host, ...[props.children].flat());
    }
    return React.createElement(React.Fragment, { key }, ...[props.children].flat());
  });
  const press = label => React.act(() => buttons.get(label).onPress());
  const display = () => React.act(() => {
    summary = undefined;
    root.render(React.createElement(view.Import));
  });
  const detection = Promise.withResolvers();
  view.setReaderStatus(delayedDetection ? detection.promise : Promise.resolve(true));
  await display();
  await press('Choose statement file');
  await React.act(() => selectAccount(account));
  await React.act(() => confirm());
  await React.act(() => setSign('positive-inflow'));
  await press('Preview import');
  const { rows } = view.requests[0].input;
  const plan = { rows, toImport: rows, duplicates: [], possibleMatches: [], pendingMatches: [] };
  await React.act(() => view.complete({ plan, imported: 0, changed: false }));
  view.backend.import = async () => { throw new ImportConnectionError(); };
  await press('Import 2 transactions');
  await React.act(() => view.runRequest());
  const label = 'Check for imported rows';
  const button = visibleNodes().find(node => node.tagName === 'BUTTON' && node.textContent === label);
  button.focus();
  // Simulate measured large-type content taller than the entire viewport.
  // With no reserved space, losing the warning would strand Check above it.
  const measure = height => React.act(() => summary.onLayout({ nativeEvent: { layout: { height } } }));
  assert.ok(summary, 'measure the content immediately above Check');
  await measure(984);
  const reservedAboveCheck = () => {
    assert.equal(summary?.style.minHeight, 984);
    assert.deepEqual(view.restoredFocus, []);
  };
  for (const failed of [true, false]) {
    await press(label);
    await display();
    assert.equal(document.activeElement === button, true, 'the check must stay mounted while pending');
    reservedAboveCheck();
    await measure(300);
    reservedAboveCheck();
    assert.equal(button.getAttribute('disabled') !== null, true);
    if (failed) await React.act(() => view.runRequest());
    else await React.act(() => view.complete({ plan: { ...plan, duplicates: rows, toImport: [] }, imported: 0, changed: false }));
    await display();
    assert.equal(document.activeElement === button, true, 'the result must update the control in place');
    reservedAboveCheck();
    assert.equal(button.getAttribute('disabled'), null);
    assert.equal(button.textContent, failed ? label : 'Show comparison');
  }
  if (delayedDetection) {
    assert.deepEqual(view.announcements, []);
    await React.act(async () => { detection.resolve(true); await detection.promise; });
    await display();
    assert.equal(document.activeElement === button, true);
    assert.deepEqual(view.announcements, ['Import result available. Use Show result in the header to go to it.']);
  }
  assert.deepEqual(view.restoredFocus, []);
  reservedAboveCheck();
  dimensions.width = 760;
  await display();
  assert.equal(summary.style.minHeight, 0, 'a wider screen needs a fresh measurement');
  await measure(420);
  dimensions.fontScale = 1;
  await display();
  assert.equal(summary.style.minHeight, 0, 'a text-size change needs a fresh measurement');
  assert.equal(document.activeElement === button, true);
  await press('Show comparison');
  assert.match(view.restoredFocus[0].target.textContent, /2 of 2 selected rows now have an exact match/);
  assert.deepEqual(view.requests.map(request => Boolean(request.approval)), [false, true, false, false]);
}

test('native recovery keeps the focused Check button through an interruption and an exact comparison',
  t => checkRecoveryFocus(t, false));
test('native recovery keeps Check focused when comparison finishes before reader detection',
  t => checkRecoveryFocus(t, true));

test('native replacement picker warnings stay separate from a saved receipt or uncertain import', async () => {
  for (const saved of [true, false]) {
    const view = await openReviewCsv('ios');
    const form = statementViewport(view, 'ios');
    view.changeReader(true);
    form.show().button('Preview import').onPress();
    const { rows } = view.requests[0].input;
    const plan = { rows, toImport: rows, duplicates: [], possibleMatches: [], pendingMatches: [] };
    await view.complete({ plan, changed: false, imported: 0 });
    form.show().button('Import 2 transactions').onPress();
    if (saved) await view.complete({ plan, changed: false, imported: 2 });
    else {
      view.backend.import = async () => { throw new ImportConnectionError(); };
      await view.runRequest();
    }
    const before = form.show();
    view.choose({ name: 'empty.csv', text: 'Date,Description,Amount' });
    await before.button(saved ? 'Import another file' : 'Choose another file').onPress();
    const failed = form.show();
    assert.equal(failed.error.liveRegion, 'polite');
    assert.equal(view.announcements.length, 2);
    if (saved) {
      failed.close.action.onPress();
      assert.equal(form.measurements.shift().name, 'Imported 2 transactions');
    } else {
      assert.equal(failed.close.action, undefined);
      before.close.action.onPress();
      assert.ok(failed.button('Check for imported rows'));
    }
    assert.deepEqual(form.measurements, []);
    assert.equal(view.requests.length, 2);
  }
});

test('native import availability survives reader movement and enabling speech during a request', async () => {
  for (const os of ['ios', 'android']) {
    const view = await openReviewCsv(os);
    const form = statementViewport(view, os);
    view.backend.import = async () => { throw new ImportConnectionError(); };
    for (const move of [() => view.changeReader(true), () => form.handlers.onFocus(),
      () => form.handlers.onScrollBeginDrag(), () => form.handlers.onTouchStart()]) {
      const before = form.show();
      (before.button('Retry preview') ?? before.button('Preview import')).onPress();
      form.show();
      move();
      await view.runRequest();
      const result = form.show();
      form.show();
      assert.equal(result.close.action.label, 'Show result');
      assert.deepEqual(view.announcements,
        Array(view.requests.length).fill('Import result available. Use Show result in the header to go to it.'));
      assert.deepEqual(view.restoredFocus, []);
      assert.deepEqual(form.measurements, []);
    }
  }
});

test('native statement responses ignore stale reader lookups and never speak or jump across access changes', async () => {
  const reader = Promise.withResolvers();
  const view = await openReviewCsv('android');
  const form = statementViewport(view, 'android');
  view.cover();
  view.setReaderStatus(reader.promise);
  form.show();
  view.changeReader(true);
  reader.resolve(false);
  await reader.promise;
  view.backend.import = async () => { throw new ImportConnectionError(); };
  let result = form.show();
  for (const interrupt of [() => view.openNotificationShade(), () => view.blurRoute(),
    () => view.background(), () => view.setAccessStatus('checking')]) {
    (result.button('Preview import') ?? result.button('Retry preview')).onPress();
    interrupt();
    await view.runRequest();
    result = form.show();
    view.setAccessStatus('ready');
    result = form.show();
    assert.equal(form.measurements.length, 0);
    assert.deepEqual(view.announcements, []);
  }
  result.button('Retry preview').onPress();
  await view.runRequest();
  result = form.show();
  assert.equal(view.announcements.length, 1);
  result.close.action.onPress();
  view.replaceReader('other');
  form.measurements.shift().measured(0, 700);
  result.close.action.onPress();
  assert.equal(form.measurements.length, 0);
  assert.deepEqual(view.restoredFocus, []);
  assert.deepEqual(form.offsets, []);
});

test('native statement responses wait for reader detection and abandon delayed measurements when it changes', async () => {
  const initial = Promise.withResolvers();
  const view = await openReviewCsv('ios');
  const form = statementViewport(view, 'ios');
  view.cover();
  view.setReaderStatus(initial.promise);
  view.backend.import = async () => { throw new ImportConnectionError(); };
  form.show().button('Preview import').onPress();
  await view.runRequest();
  form.show();
  assert.deepEqual(form.measurements, []);
  initial.resolve(false);
  await new Promise(setImmediate);
  form.show();
  const automatic = form.measurements.shift();
  assert.ok(automatic);
  view.changeReader(true);
  automatic.measured(0, 550);
  form.show().close.action.onPress();
  assert.deepEqual(view.announcements, ['Import result available. Use Show result in the header to go to it.']);
  const explicit = form.measurements.shift();
  assert.ok(explicit);
  view.changeReader(false);
  explicit.measured(0, 550);
  assert.equal(form.show().close.action, undefined);
  view.changeReader(true);
  form.show();
  assert.equal(view.announcements.length, 1, 're-enabling the reader cannot repeat a delivered announcement');
  assert.deepEqual(form.offsets, []);
  assert.deepEqual(view.restoredFocus, []);

  view.cover();
  view.setReaderStatus(Promise.reject(new Error('Reader status unavailable')));
  form.show().button('Retry preview').onPress();
  await view.runRequest();
  const retry = form.show();
  assert.deepEqual(form.measurements, []);
  assert.equal(retry.close.action.label, 'Show result');
  retry.close.action.onPress();
  form.measurements.shift().failed();
  assert.deepEqual(view.restoredFocus.map(({ target }) => target.name), ['alert text']);
  assert.deepEqual(form.offsets, []);
});

test('native statement responses keep explicit navigation usable while detection is pending', async () => {
  const initial = Promise.withResolvers();
  const view = await openReviewCsv('ios');
  const form = statementViewport(view, 'ios');
  view.cover();
  view.setReaderStatus(initial.promise);
  view.backend.import = async () => { throw new ImportConnectionError(); };
  form.show().button('Preview import').onPress();
  await view.runRequest();
  const result = form.show();
  assert.deepEqual(form.measurements, []);
  result.close.action.onPress();
  form.measurements.shift().measured(0, 230);
  initial.resolve(true);
  await new Promise(setImmediate);
  form.show();
  assert.deepEqual(view.announcements, [], 'a completed manual jump already revealed this result');
  assert.deepEqual(view.restoredFocus.map(({ target }) => target.name), ['alert text']);
  assert.deepEqual(form.offsets, [{ y: 218, animated: false }]);
  assert.deepEqual(form.measurements, []);
});

test('native statement responses ignore a previous measurement without losing the new announcement', async () => {
  const view = await openReviewCsv('android');
  const form = statementViewport(view, 'android');
  view.backend.import = async () => { throw new ImportConnectionError(); };
  form.show().button('Preview import').onPress();
  await view.runRequest();
  form.show().button('Retry preview').onPress();
  const earlier = form.measurements.shift();
  await view.runRequest();
  form.show();
  const current = form.measurements.shift();
  earlier.measured(0, 360);
  view.changeReader(true);
  current.measured(0, 420);
  form.show();
  assert.deepEqual(view.announcements, ['Import result available. Use Show result in the header to go to it.']);
  assert.deepEqual(view.restoredFocus, []);
  assert.deepEqual(form.offsets, []);
  assert.deepEqual(form.measurements, []);
});

test('native statement responses retire an announcement after a completed jump or loss of access', async () => {
  for (const interrupt of ['none', 'notification', 'background', 'route', 'session']) {
    const view = await openReviewCsv('android');
    const form = statementViewport(view, 'android');
    view.backend.import = async () => { throw new ImportConnectionError(); };
    form.show().button('Preview import').onPress();
    await view.runRequest();
    form.show();
    const measurement = form.measurements.shift();
    if (interrupt === 'notification') view.openNotificationShade();
    if (interrupt === 'background') view.background();
    if (interrupt === 'route') view.blurRoute();
    if (interrupt === 'session') view.replaceReader('reader');
    measurement.measured(0, 440);
    view.changeReader(true);
    if (interrupt === 'session') {
      // A new session cannot remount the previous session's file form.
      assert.equal(view.show().button('Retry preview'), undefined);
    } else form.show();
    assert.deepEqual(view.announcements, [], interrupt);
    assert.equal(view.restoredFocus.length, interrupt === 'none' ? 1 : 0, interrupt);
    assert.deepEqual(form.measurements, []);
  }
});

test('the App Review file can recover a lost save and check both rows without repeating the import', async () => {
  for (const os of ['web', 'ios', 'android']) {
    const view = await openReviewCsv(os);
    const first = view.show().button('Preview import');
    assert.equal(first.disabled, false);
    first.onPress();
    const rows = view.requests[0].input.rows;
    assert.deepEqual(rows.map(row => row.amountCents), [-1875, -425]);
    const plan = { rows, duplicates: [], possibleMatches: [], pendingMatches: [], toImport: rows };
    await view.complete({ plan, imported: 0, changed: false });
    const dropped = { rpc: () => ({ single: async () => ({
      status: 0, data: null, error: { code: '', message: 'TypeError: Failed to fetch' },
    }) }) };
    view.backend.import = (_, input, approval) => prepareCsvImport(dropped, input, approval);
    view.show().button('Import 2 transactions').onPress();
    await view.runRequest();
    const lost = view.show();
    assert.match(lost.error.message, /couldn’t confirm the import.*may already be in Activity/);
    assertFilePreviewDescription(lost, 'Check for imported rows', os);
    assert.equal(lost.button('Preview import'), undefined);
    assert.doesNotMatch(lost.text, /Select Preview import/);
    assert.equal(lost.button('Import 2 transactions'), undefined);
    lost.button('Check for imported rows').onPress();
    await view.runRequest();
    const interrupted = view.show();
    assert.match(interrupted.error.message, /^Mintea couldn’t check for imported rows/);
    assertFilePreviewDescription(interrupted, 'Check for imported rows', os);
    assert.equal(interrupted.button('Import 2 transactions'), undefined);
    view.backend.import = async () => ({ plan: { ...plan, duplicates: rows, toImport: [] }, imported: 0, changed: false });
    interrupted.button('Check for imported rows').onPress();
    await view.runRequest();
    assert.match(view.show().text, /2 of 2 selected rows now have an exact match.*This check added no transactions/);
    assert.equal(view.show().button('Import 2 transactions'), undefined);
    assert.deepEqual(view.requests.map(({ approval }) => Boolean(approval)), [false, true, false, false]);
    for (const request of view.requests.slice(2)) assert.deepEqual(request.input, view.requests[0].input);
  }
});

test('gateway timeouts on preview, import and comparison keep approvals separate and never display the gateway body', async () => {
  for (const os of ['web', 'ios', 'android']) {
    const view = await openReviewCsv(os);
    const calls = [];
    const responses = [
      new Response('<html>private gateway diagnostic</html>', { status: 524 }),
      new Response('', { status: 408 }),
      Response.json({ code: 'gateway_timeout', message: 'private gateway diagnostic' }, { status: 504 }),
    ];
    const client = createClient('https://fictional.example.test', 'fixture-only', {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      global: { fetch: async (_url, options) => {
        const body = JSON.parse(options.body);
        calls.push([options.method, body.p_rows.length, body.p_approved_lines?.length ?? 0]);
        return responses.shift();
      } },
    });
    view.backend.import = (_, input, approval, signal) => prepareCsvImport(client, input, approval, signal);
    view.show().button('Preview import').onPress();
    await view.runRequest();
    const preview = view.show();
    assert.match(preview.error.message, /^Mintea couldn’t load the preview/);
    assert.equal(preview.button('Check for imported rows'), undefined);
    preview.button('Retry preview').onPress();
    const rows = view.requests[0].input.rows;
    await view.complete({ plan: { rows, duplicates: [], possibleMatches: [], pendingMatches: [], toImport: rows },
      imported: 0, changed: false });
    view.show().button('Import 2 transactions').onPress();
    await view.runRequest();
    const lost = view.show();
    assert.match(lost.error.message, /couldn’t confirm the import.*may already be in Activity/);
    assert.equal(lost.button('Import 2 transactions'), undefined);
    assert.ok(lost.button('Check account activity'));
    assert.deepEqual(calls, [['POST', 2, 0], ['POST', 2, 2]]);
    const readAccount = view.backend.accounts;
    view.backend.accounts = async () => { throw new Error('<html>private gateway diagnostic</html>'); };
    lost.button('Check for imported rows').onPress();
    await view.runRequest();
    const unverified = view.show();
    assert.match(unverified.error.message, /^Mintea couldn’t check for imported rows/);
    assert.doesNotMatch(unverified.error.message, /No import started|private gateway|html/);
    assert.equal(unverified.button('Import 2 transactions'), undefined);
    assert.equal(calls.length, 2);
    view.backend.accounts = readAccount;
    unverified.button('Check for imported rows').onPress();
    await view.runRequest();
    const retry = view.show();
    assert.match(retry.error.message, /^Mintea couldn’t check for imported rows/);
    assert.equal(retry.button('Import 2 transactions'), undefined);
    assertFilePreviewDescription(retry, 'Check for imported rows', os);
    assert.deepEqual(calls, [['POST', 2, 0], ['POST', 2, 2], ['POST', 2, 0]]);
    for (const state of [preview, lost, retry]) assert.doesNotMatch(state.error.message, /private gateway|html/);
  }
});

test('statement gateways never supply on-screen copy, even with a database code or an HTTP 4xx response', async () => {
  for (const [status, response] of [
    [413, '<html>private diagnostic</html>'], [429, ''], [429, JSON.stringify({ error: 'private diagnostic' })],
    [403, '<html>private diagnostic</html>'], [403, JSON.stringify({ code: '42501', message: 'Denied: <b>private diagnostic</b>' })],
    [400, JSON.stringify({ code: '22023', message: '  ' })],
    [400, JSON.stringify({ code: '22023', message: { detail: 'private diagnostic' } })],
    [500, JSON.stringify({ code: '40001', message: 'Upstream &lt;html&gt;private diagnostic' })],
    [400, JSON.stringify({ code: 'gateway', message: 'private diagnostic' })],
  ]) {
    const fixture = createClient('https://fictional.example.test', 'fixture-only', {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      global: { fetch: async () => new Response(response, { status }) },
    });
    const input = { accountId: account.id, currency: 'USD',
      rows: [{ line: 2, date: '2026-12-01', description: 'Coffee', amountCents: -425 }] };
    await assert.rejects(prepareCsvImport(fixture, input), ImportConnectionError);
  }
});

test('all reviewed import formats require complete finite matches and an exact posting count', async () => {
  const rows = [2, 6].map(line => ({ line, date: '2026-12-01', description: 'Fictional purchase', amountCents: -425 }));
  const approval = { approved: [2, 6], reviewedPossible: [], reviewedPending: [], overrides: [] };
  for (const format of [null, 'ofx', 'qfx', 'camt', 'apple-card', 'simplefin']) {
    const statement = format ? { format, readerId: 'reader', requestId: randomUUID(), destination: account,
      simplefinReviewId: randomUUID() } : undefined;
    const input = { accountId: account.id, currency: 'USD', rows, bankStatement: statement };
    const clean = { new_lines: [2, 6], exact_match_lines: [], possible_match_lines: [], pending_match_lines: [],
      pending_match_deadlines: {}, preview_changed: false, inserted_count: 0,
      ...(format ? { statement_saved: false } : { possible_match_evidence: {} }),
      ...(format === 'simplefin' ? { changed_posting_lines: [] } : {}) };
    const call = (data, approved) => prepareCsvImport({ rpc: () => ({ single: async () => ({ data, status: 200 }) }) },
      input, approved);
    const committed = { ...clean, inserted_count: 2, ...(format ? { statement_saved: true } : {}) };
    assert.equal((await call(clean)).plan.toImport.length, 2);
    assert.equal((await call(committed, approval)).imported, 2);
    const invalid = format === 'simplefin' ? /confirm.*SimpleFIN/ : ImportConnectionError;
    for (const patch of [{ inserted_count: 1 }, { inserted_count: undefined }, { inserted_count: 2.5 },
      { inserted_count: Infinity }, { inserted_count: NaN }, { inserted_count: '2' }, { preview_changed: undefined },
      { preview_changed: 'false' }, { preview_changed: true }, { exact_match_lines: [2] }, { new_lines: [2] },
      { new_lines: [2, 7] }, { new_lines: '26' }, { new_lines: ['2', 6] }, { possible_match_lines: {} },
      { new_lines: [2], pending_match_lines: [6] }, { pending_match_deadlines: [] },
      { pending_match_deadlines: { 2: 'invalid' } }]) {
      await assert.rejects(call({ ...committed, ...patch }, approval), invalid);
    }
    await assert.rejects(call({ ...clean, preview_changed: true }), invalid);
    await assert.rejects(call({ ...clean, inserted_count: 1 }), invalid);
    await assert.rejects(call({ ...committed, inserted_count: 0 }, approval), invalid);
    const changed = { ...clean, new_lines: [], exact_match_lines: [2, 6], preview_changed: true };
    assert.equal((await call(changed, approval)).changed, true);
    if (format) {
      const prior = { ...changed, statement_saved: true, preview_changed: false };
      assert.equal((await call(prior)).statementSaved, true);
      assert.equal((await call({ ...prior, inserted_count: 2 }, approval)).imported, 2);
      await assert.rejects(call({ ...changed, statement_saved: true }, approval), /confirm.*statement receipt/);
    } else {
      await assert.rejects(call({ possible_match_evidence: {} }, approval), invalid);
      await assert.rejects(call({ ...committed, new_lines: [], exact_match_lines: [2, 6] }, approval), invalid);
    }
  }
});

test('a rate limit or an incomplete receipt never looks like a successful save', async () => {
  for (const os of ['web', 'ios', 'android']) {
    const view = await openReviewCsv(os);
    const responses = [
      new Response('<html>private diagnostic</html>', { status: 413 }),
      new Response('', { status: 429 }),
      Response.json({ possible_match_evidence: {} }),
      new Response('', { status: 429 }),
    ];
    const calls = [];
    const fixture = createClient('https://fictional.example.test', 'fixture-only', {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      global: { fetch: async (_url, options) => {
        calls.push(JSON.parse(options.body).p_approved_lines?.length ?? 0);
        return responses.shift();
      } },
    });
    view.backend.import = (_, input, approval, signal) => prepareCsvImport(fixture, input, approval, signal);
    view.show().button('Preview import').onPress();
    await view.runRequest();
    assert.match(view.show().error.message, /too large.*smaller/i);
    view.show().button('Retry preview').onPress();
    await view.runRequest();
    assert.match(view.show().error.message, /wait a moment/i);
    view.show().button('Retry preview').onPress();
    const rows = view.requests[0].input.rows;
    await view.complete({ plan: { rows, duplicates: [], possibleMatches: [], pendingMatches: [], toImport: rows },
      imported: 0, changed: false });
    view.show().button('Import 2 transactions').onPress();
    await view.runRequest();
    assert.match(view.show().error.message, /couldn’t confirm the import/);
    assert.equal(view.show().button('Done'), undefined);
    assert.equal(view.show().button('Import 2 transactions'), undefined);
    view.show().button('Check for imported rows').onPress();
    await view.runRequest();
    assert.match(view.show().error.message, /couldn’t check for imported rows.*wait a moment/i);
    assert.ok(view.show().button('Check account activity'));
    assert.deepEqual(calls, [0, 0, 2, 0]);
  }
});

test('ordinary database refusals stay distinct from a missing statement acknowledgement', async () => {
  const input = { accountId: account.id, currency: 'USD',
    rows: [{ line: 2, date: '2026-12-01', description: 'Coffee', amountCents: -425 }] };
  const approval = { approved: [2], reviewedPossible: [], reviewedPending: [], overrides: [] };
  const client = response => ({ rpc: () => ({ single: async () => response }) });
  for (const [status, code, message] of [
    [403, '42501', 'Destination account not found.'],
    [409, '40001', 'The selected rows changed.'],
    [500, '40001', 'The selected rows changed.'],
    [500, '54000', 'Choose a smaller statement.'],
    [500, '55000', 'Review this account again.'],
  ]) {
    await assert.rejects(prepareCsvImport(client({ status, error: { code, message } }), input, approval), { message });
  }
  const unavailable = { status: 404, error: { code: 'PGRST202', message: 'private service details' } };
  await assert.rejects(prepareCsvImport(client(unavailable), input, approval), /CSV imports are currently unavailable/);
  for (const status of [204, 408, 502, 503, 504, 520, 524]) {
    await assert.rejects(prepareCsvImport(client({ status, error: null, data: null }), input, approval), ImportConnectionError);
  }
  for (const reply of [
    { status: 200, error: { message: '<html>private gateway diagnostic</html>' } },
    { status: 200, data: false }, { status: 200, data: [] },
    { status: 408, error: { code: 'ERROR', message: 'private gateway diagnostic' } },
    { status: 503, error: { code: 12345, message: 'private gateway diagnostic' } },
  ]) await assert.rejects(prepareCsvImport(client(reply), input, approval), ImportConnectionError);
});

test('the destination check never displays an empty or HTML response and does not send the file', async () => {
  for (const [read, message] of [['profile', ''], ['accounts', '<html>private gateway diagnostic</html>']]) {
    const { view } = await previewExitFile('android', rows => ({ toImport: rows }));
    let sent = 0;
    view.backend[read] = async () => { throw new Error(message); };
    view.backend.import = async () => { sent++; };
    view.show().button('Import 2 transactions').onPress();
    await view.runRequest();
    const stopped = view.show();
    assert.match(stopped.error.message, /destination account\. No import started/);
    assert.doesNotMatch(stopped.error.message, /private gateway|html/);
    assert.equal(stopped.button('Check for imported rows'), undefined);
    stopped.button('Retry preview').onPress();
    await view.runRequest();
    assert.match(view.show().error.message, /^Mintea couldn’t load the preview/);
    assert.equal(sent, 0);
  }
  for (const [read, message] of [['profile', 'Not signed in'], ['accounts', 'This account is no longer available. Choose another account.']]) {
    const { view } = await previewExitFile('android', rows => ({ toImport: rows }));
    view.backend[read] = async () => { throw new Error(message); };
    view.show().button('Import 2 transactions').onPress();
    await view.runRequest();
    assert.equal(view.show().error.message, message);
    assert.equal(view.show().button('Check for imported rows'), undefined);
  }
});

test('an offline preview or destination check offers a retry without implying that an import was sent', async () => {
  for (const [os, message] of [['web', 'TypeError: Failed to fetch'], ['ios', 'Load failed'], ['android', 'Network request failed']]) {
    const { view, plan } = await previewExitFile(os, rows => ({ toImport: rows }));
    view.backend.accounts = async () => { throw new Error(message); };
    view.show().button('Import 2 transactions').onPress();
    await view.runRequest();
    const failed = view.show();
    assert.match(failed.error.message, /destination account\. No import started/);
    assert.equal(failed.button('Check for imported rows'), undefined);
    failed.button('Retry preview').onPress();
    await view.runRequest();
    assert.match(view.show().error.message, /^Mintea couldn’t load the preview/);
    view.backend.accounts = async () => [account];
    view.backend.import = async () => ({ plan, imported: 0, changed: false });
    view.show().button('Retry preview').onPress();
    await view.runRequest();
    assert.ok(view.show().button('Import 2 transactions'));
    assert.deepEqual(view.requests.map(({ approval }) => Boolean(approval)), [false, true, false, false]);
  }
});

test('a missing CSV commit receipt requires a read-only preview before another save', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { view, plan } = await previewExitFile('web', (rows) => ({ toImport: rows }));
  const held = Promise.withResolvers();
  const attempts = [];
  view.backend.import = (_client, input, approval, signal) => {
    attempts.push({ approval, signal });
    assert.deepEqual(input, view.requests[0].input);
    return approval ? held.promise : Promise.resolve({
      plan: { ...plan, toImport: [], duplicates: plan.rows }, imported: 0, changed: false,
    });
  };
  const original = view.show().button('Import 2 transactions');
  original.onPress();
  const post = view.runRequest();
  await new Promise(setImmediate);
  t.mock.timers.tick(15_000);
  await post;
  const retry = view.show();
  assert.match(retry.error.message, /may already be in Activity/);
  assert.equal(retry.close.closeDisabled, false);
  assert.equal(retry.button('Import 2 transactions'), undefined);
  assert.equal(attempts[0].signal.aborted, true);
  original.onPress();
  assert.equal(view.requests.length, 2);
  assert.equal(view.escape(), false);
  const leaving = view.show();
  assert.equal(leaving.confirmation.title, 'Discard changes?');
  assert.match(leaving.text, /Check Activity before importing this file again/);
  leaving.button('Keep editing').onPress();
  view.show().button('Check for imported rows').onPress();
  await view.runRequest();
  held.resolve({ plan, imported: 2, changed: false });
  await new Promise(setImmediate);
  const checked = view.show();
  assert.deepEqual(attempts.map(({ approval }) => Boolean(approval)), [true, false]);
  assert.equal(checked.preview.plan.duplicates.length, 2);
  assert.match(checked.text, /2 of 2 selected rows now have an exact match.*This check added no transactions/);
  assert.equal(checked.button('Check account activity'), undefined);
  assert.equal(checked.button('Import 2 transactions'), undefined);
  assert.equal(checked.button('Done'), undefined);
  assert.equal(checked.error, undefined);
  assert.equal(checked.close.closeDisabled, false);
});

test('an unconfirmed file save opens destination activity and can check unmatched rows without writing again', async () => {
  for (const os of ['web', 'ios', 'android']) {
    const { view, plan } = await previewExitFile(os, (rows) => ({ toImport: rows }));
    view.backend.import = async () => { throw new Error('Connection interrupted.'); };
    view.show().button('Import 2 transactions').onPress();
    await view.runRequest();

    const recovery = view.show();
    assert.equal(recovery.button('Import 2 transactions'), undefined, os);
    assert.equal(recovery.buttonLabels.filter((label) => label === 'Check account activity').length, 1, os);
    const opener = new view.FocusControl();
    const action = recovery.button('Check account activity');
    assert.equal(action.accessibilityLabel, 'Check activity in Travel checking', os);
    action.ref.current = opener;
    action.onPress({ currentTarget: opener });
    assert.equal(view.modalOpeners.length, 1, os);
    assert.deepEqual(view.modalOpeners[0].href, { pathname: '/account/activity/[id]', params: { id: account.id } }, os);
    assert.deepEqual(view.departures, [], os);
    assert.equal(view.requests.length, 2, os);

    view.setFocused(false);
    view.show();
    view.setFocused(true);
    const returned = view.show();
    if (os !== 'web') assert.deepEqual(view.restoredFocus, [{ target: opener, event: 'focus' }], os);
    assertFilePreviewDescription(returned, 'Check for imported rows', os);
    returned.button('Check for imported rows').onPress();
    assert.deepEqual(view.requests[2].input, view.requests[1].input, os);
    view.backend.import = async () => ({ plan, imported: 0, changed: false });
    await view.runRequest();

    const checked = view.show();
    assert.match(checked.text, /0 of 2 selected rows.*This check added no transactions/, os);
    assert.equal(checked.buttonLabels.filter((label) => label === 'Check account activity').length, 1, os);
    assert.deepEqual(view.requests.map(({ approval }) => Boolean(approval)), [false, true, false], os);
    checked.button('Check account activity').onPress({ currentTarget: opener });
    assert.deepEqual(view.modalOpeners[1].href, view.modalOpeners[0].href, os);
    assert.equal(view.requests.length, 3, os);
  }
});

test('a post-check separates older duplicates from the selected rows and retains a preview after a failed check', async () => {
  const { view, plan } = await previewExitFile('ios', ([prior, selected]) => ({ duplicates: [prior], toImport: [selected] }));
  view.backend.import = async () => { throw new Error('Connection interrupted.'); };
  view.show().button('Import 1 transaction').onPress();
  await view.runRequest();
  assert.deepEqual(view.requests[1].approval.approved, [plan.toImport[0].line]);
  assertFilePreviewDescription(view.show(), 'Check for imported rows', 'ios');
  view.show().button('Check for imported rows').onPress();
  await view.runRequest();
  const retry = view.show();
  assert.equal(retry.button('Import 1 transaction'), undefined);
  retry.button('Check for imported rows').onPress();
  view.backend.import = async () => ({ plan, imported: 0, changed: false });
  await view.runRequest();
  const result = view.show();
  assert.match(result.text, /No exact match was found for your selected row.*Check Activity before importing again/);
  assert.ok(result.button('Import 1 transaction'));
  assert.deepEqual(view.requests.map(({ approval }) => Boolean(approval)), [false, true, false, false]);
  // Both checks compare the full preview, including the older unapproved row.
  for (const check of view.requests.slice(2)) assert.deepEqual(check.input, view.requests[0].input);
  result.control('dmy').onChange('dmy');
  assert.doesNotMatch(view.show().text, /exact match was found/);
});

test('switching sign-ins stops an import during destination verification', async () => {
  const { view } = await previewExitFile('ios', (rows) => ({ toImport: rows }));
  const held = Promise.withResolvers();
  let writes = 0;
  view.backend.accounts = () => held.promise;
  view.backend.import = () => { writes++; };
  view.show().button('Import 2 transactions').onPress();
  const posting = view.runRequest();
  view.replaceReader('another-reader');
  view.show();
  const other = view.show();
  assert.equal(view.requests.at(-1).controller.signal.aborted, true);
  held.resolve([account]);
  await posting;
  assert.equal(writes, 0);
  assert.equal(other.preview, undefined);
  assert.equal(view.show().error, undefined);
});

test('a posting import blocks removal until its receipt appears, even if cache refresh is pending', async () => {
  const { view, plan } = await previewExitFile('web', (rows) => ({ toImport: rows }));
  view.show().button('Import 2 transactions').onPress();
  const committing = view.show();
  assert.equal(committing.close.closeDisabled, true);
  committing.close.onClose();
  view.remove({ type: 'POP' });
  assert.equal(view.escape(), true);
  assert.equal(view.browserBack(), false);
  assert.equal(view.reload(), false);
  assert.equal(view.show().confirmation, undefined);
  assert.deepEqual(view.departures, []);

  const refresh = Promise.withResolvers();
  view.pauseRefresh(refresh.promise);
  const completing = view.complete({ plan, imported: 2, changed: false });
  const receipt = view.show();
  assert.equal(receipt.confirmation, undefined);
  assert.equal(view.guarded, false);
  assert.equal(view.reload(), true);
  receipt.button('Done').onPress();
  receipt.button('Review account in Activity').onPress();
  assert.deepEqual(view.departures, [
    ['dismiss'], ['dismissTo', { pathname: '/(tabs)/transactions', params: { accountId: account.id, review: '1', resetFilters: '1' } }],
  ]);
  refresh.resolve();
  await completing;
});
