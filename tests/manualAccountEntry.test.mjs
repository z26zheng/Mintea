import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { setImmediate as flushReceiptReads } from 'node:timers/promises';
import * as React from 'react';
import * as jsxRuntime from 'react/jsx-runtime';
import ts from 'typescript';
import { mountDomFixture } from './support/mountDomFixture.mjs';
import * as paymentCardText from '../packages/core/src/domain/paymentCardText.ts';
import { canConfirmManualAccountBalance, isManualAccountCurrency, manualAccountContribution, manualActivityAccounts, parseManualAccountAmount, manualAccountAmountInput, reviewAccountEdits, reviewManualCardLimit } from '../packages/core/src/domain/manualAccounts.ts';

import { hasCardLimit } from '../packages/core/src/domain/cardUsage.ts';
import { needsReconnect } from '../packages/core/src/domain/accounts.ts';
import {
  BALANCE_REFRESH_UNAVAILABLE_DETAIL, BALANCE_REFRESH_UNAVAILABLE_LABEL, isBalanceRefreshUnsupported,
  isPlaidSetupPending, isUnsupportedBankConnection, PLAID_SETUP_PENDING_DETAIL, PLAID_SETUP_PENDING_LABEL,
} from '../packages/core/src/domain/connectionHealth.ts';
import { formatExactMoney, formatMoney } from '../packages/core/src/domain/money.ts';
import * as accountDisambiguation from '../apps/mintea/lib/accountDisambiguation.ts';
import * as familyLaunchScope from '../apps/mintea/lib/familyLaunchScope.ts';
import { bankConnectionsHref, createBankConnectionIntent } from '../apps/mintea/lib/bankConnectionNavigation.ts';
import * as modalRouteFocus from '../apps/mintea/lib/modalRouteFocus.ts';
import * as recordingOutcome from '../apps/mintea/lib/recordedActivityOutcome.ts';
import * as formKeyboard from '../apps/mintea/lib/formKeyboard.ts';
import * as accountCreationRecovery from '../apps/mintea/lib/accountCreationRecovery.ts';
import { csvImportDestinationIdentity } from '../apps/mintea/lib/csvImportChecklist.ts';
import { withRequestDeadline } from '../apps/mintea/lib/requestDeadline.ts';
import { createAccountFormReceipt, createStatementDestinationSetup, verifiedOutcomeAccount } from '../apps/mintea/lib/accountAccess.ts';

const entryModule = new URL('../apps/mintea/lib/manualAccountEntry.ts', import.meta.url).href;
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  return nextResolve(context.parentURL === entryModule && specifier === './formKeyboard' ? './formKeyboard.ts' : specifier, context);
} });
const { accountTypeColumns, normalizeOpeningBalance } = await import(entryModule);
hooks.deregister();

test('account type rows stay balanced on desktop, phone and larger type', () => {
  for (const [width, scale, expected] of [[628, 1, 3], [480, 1, 3], [308, 1, 2], [246, 1, 2],
    [225, 1, 1], [308, 1.5, 1], [540, 1.6, 2], [0, 1, 1]]) {
    assert.equal(accountTypeColumns(width, scale), expected);
  }
});

test('accepts phone decimal commas and preserves whole-amount grouping', () => {
  for (const [input, cents] of [[' 12,5 ', 1250], ['12,34', 1234], [',25', 25], ['1,234', 123400],
    ['1,234.50', 123450], ['0', 0], ['0,00', 0], ['−0,01', -1], ['-2,50', -250], ['−1,234.56', -123456]]) {
    assert.equal(parseManualAccountAmount(normalizeOpeningBalance(input, 'en-US')), cents);
  }
});

test('does not guess at unsupported separators or turn empty balances into zero', () => {
  for (const input of ['', ' ', '1,,0', '1.234,50', '1,23.45', '−-12,34', '1-2,00']) {
    assert.equal(parseManualAccountAmount(normalizeOpeningBalance(input)), null);
  }
});

const review = (name, balance) => reviewAccountEdits({ name: 'Bayside', balance: '-20.25' }, name, normalizeOpeningBalance(balance));

test('formatting-only edits leave the account unmodified and omit balances from rename requests', () => {
  for (const amount of ['-20.25', ' -020,25 ', '−20,25']) {
    assert.deepEqual(review(' Bayside ', amount), {
      dirty: false, invalidName: false, invalidBalance: false, changes: {},
    });
    assert.deepEqual(review(' Savings ', amount).changes, { name: 'Savings' });
  }
  assert.deepEqual(reviewAccountEdits({ name: 'Linked account', balance: '' }, 'Other name', ''), {
    dirty: true, invalidName: false, invalidBalance: false, changes: { name: 'Other name' },
  });
  assert.deepEqual(review('Bayside', '0').changes, { balanceCents: 0 });
  assert.deepEqual(review('Bay', '−20,26').changes, { name: 'Bay', balanceCents: -2026 });
});

test('a blank, unsafe or unfinished amount still protects an unsaved account draft', () => {
  for (const amount of ['', '  ', '-', '12.345', '90071992547409.92']) {
    assert.deepEqual(review('Bayside', amount), {
      dirty: true, invalidName: false, invalidBalance: true, changes: {},
    });
  }
  assert.deepEqual(review('   ', '-20,25'), { dirty: true, invalidName: true, invalidBalance: false, changes: {} });
});

test('manual balances reject ambiguous grouping and preserve decimal-keyboard cents', () => {
  const parse = (value, locale) => parseManualAccountAmount(normalizeOpeningBalance(value, locale));
  assert.equal(parse('1,234', 'fr-FR'), null);
  assert.equal(parse('−1,23', 'fr-FR'), -123);
  assert.equal(parse('12,', 'fr-FR'), 1200);
  assert.equal(parse('90071992547409,91', 'fr-FR'), Number.MAX_SAFE_INTEGER);
  assert.equal(parse('90071992547409,92', 'fr-FR'), null);
  assert.equal(parse('1,234', 'en-US'), 123400);
  assert.equal(parse('۱۲٫۳۴', 'fa-IR'), 1234);
  assert.equal(parse('\u200e−۱۲٫۳۴', 'fa-IR'), -1234);
  assert.equal(parse('١٬٢٣٤٫٥٦', 'ar-EG'), null);
  assert.deepEqual(reviewAccountEdits({ name: 'Bayside', balance: '10.00' }, 'Bay',
    normalizeOpeningBalance('1,234', 'fr-FR')), {
    dirty: true, invalidName: false, invalidBalance: true, changes: { name: 'Bay' },
  });
  assert.deepEqual(reviewAccountEdits({ name: 'Bayside', balance: '-12.34' }, 'Bay',
    normalizeOpeningBalance('\u061c-١٢٫٣٤', 'ar-EG')).changes, { name: 'Bay' });
});

function load(file, modules, environment = {}) {
  const source = readFileSync(new URL(`../apps/mintea/${file}`, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    fileName: file, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  const exports = {};
  new Function('require', 'exports', ...Object.keys(environment), outputText)((id) => modules[id], exports, ...Object.values(environment));
  return exports;
}

test('manual removal keeps the retention warning visible with and without a restore period', async (t) => {
  const { document, root } = mountDomFixture(t);
  const client = {};
  const account = { id: 'private', updated_at: 'revision', visibility: 'private' };
  const { ManualRemovalDialog } = load('components/ManualRemovalDialog.tsx', {
    react: React, 'react/jsx-runtime': jsxRuntime,
    'react-native': { Platform: { OS: 'android' }, Text: 'span', View: 'div' },
    '../lib/auth': { useClient: () => client },
    './LedgerActionDialog': { LedgerActionDialog: ({ children }) => children },
    './ui': { Button: ({ label }) => label, ErrorNotice: () => 'Error', Loading: () => 'Loading' },
    '@mintea/core': { previewManualAccountRemoval: async (_, id) => ({
      account_updated_at: 'revision', recovery_window_days: id === 'private' ? 30 : null,
      posted_count: 1, pending_count: 0, balance_point_count: 1,
    }) },
  });
  for (const id of ['private', 'unrecoverable']) {
    await React.act(async () => root.render(React.createElement(ManualRemovalDialog, {
      key: id, account: { ...account, id }, accountLabel: 'Travel', busy: false, failure: null,
    })));
    const text = document.body.textContent;
    assert.match(text, /history and import records can remain in Mintea/);
    if (id === 'private') assert.match(text, /restore this account privately from Accounts for up to 30 days.*after that deadline/);
    else {
      assert.match(text, /can’t restore this account/);
      assert.doesNotMatch(text, /30 days|Recently removed/);
    }
  }
});

function recoveryStorage() {
  const records = new Map();
  return {
    records,
    async getItem(key) { return records.get(key) ?? null; },
    async updateIfCurrent(key, matches, updates) {
      if (!matches(records.get(key) ?? null)) return false;
      for (const [name, value] of updates) records.set(name, value);
      return true;
    },
    async removeIfCurrent(key, matches) {
      if (!matches(records.get(key) ?? null)) return false;
      records.delete(key);
      return true;
    },
  };
}

function accountEntry(platform, { transferSetup, recordActivity, activityReturn, invalidateQueries, verifyAfterReturn, destinationCurrency,
  width = 1280, fontScale = 1, storage = recoveryStorage(), capture, previousRoute, fromStatement, verifiedAccountAdded, inlineSetup,
  familyScope = { familySharingOpen: true } } = {}) {
  const virtual = (type, props) => ({ type, props });
  const profile = { data: { id: 'viewer', household_id: 'home' }, isSuccess: true, isPaused: false };
  const defaultCurrency = { data: 'USD', isPaused: false };
  const recovery = { data: null, isPending: false, isError: false };
  const accounts = { data: [], isSuccess: true, isFetching: false };
  const routes = [];
  const creations = [];
  const access = { revision: 0, status: 'ready' };
  const sceneReceipt = createAccountFormReceipt();
  const statementDestination = createStatementDestinationSetup();
  const navigation = { getState: () => ({ index: 1, routes: [{ key: previousRoute }, { key: 'new-account' }] }) };
  const monitor = { getSnapshot: () => access, verifiedScope: () => access.status === 'ready' ? 'verified' : undefined,
    verifiedAccountAdded: verifiedAccountAdded ?? (({ accountId, revision }) => accountId === 'created' && revision + 1 === access.revision),
    verifyAfterReturn };
  let sessionScope = {};
  let currentSession = true;
  const writes = [];
  const attempts = [];
  const rpcWrites = [];
  const writeSignals = [];
  const receiptReads = [];
  const retries = [];
  const options = [];
  const slots = [];
  const effects = [];
  const effectSlots = new Map();
  const focus = [];
  const frames = new Map();
  const controls = new Map();
  let frameId = 0;
  class Control {
    constructor(name) { this.name = name; }
    ownerDocument = doc;
    isConnected = true;
    closest() { return null; }
    getClientRects() { return [{}]; }
    focus() { doc.activeElement = this; focus.push(this.name); }
    scrollIntoView() {}
  }
  const doc = { body: {}, visibilityState: 'visible', querySelectorAll: () => [],
    defaultView: { HTMLElement: Control, getComputedStyle: () => ({ visibility: 'visible' }) } };
  doc.activeElement = doc.body;
  const followUp = {};
  let draftExit;
  let mutation;
  let pending = false;
  let error = null;
  let online = true;
  let focused = true;
  let receipt = { data: null };
  let dismissed = 0;
  let slot = 0;
  const transferConfirmations = [];
  const noop = () => {};
  const hosts = new Proxy({}, { get: (_, name) => name });
  function useEffect(effect, deps) {
    const index = slot++;
    const previous = effectSlots.get(index);
    if (deps && previous?.deps?.length === deps.length && deps.every((value, i) => Object.is(value, previous.deps[i]))) return;
    effects.push(() => {
      previous?.cleanup?.();
      effectSlots.set(index, { deps, cleanup: effect() });
    });
  }
  const client = { from(table) {
    const read = { table, filters: [] };
    receiptReads.push(read);
    const query = {
      select(columns) { read.columns = columns; return query; },
      eq(key, value) { read.filters.push([key, value]); return query; },
      neq(key, value) { read.filters.push([key, 'neq', value]); return query; },
      is(key, value) { read.filters.push([key, 'is', value]); return query; },
      filter(key, operator, value) { read.filters.push([key, operator, value]); return query; },
      abortSignal(signal) { read.signal = signal; return query; },
      async maybeSingle() { return receipt; },
    };
    return query;
  } };
  const modules = {
    react: {
      useState(initial) {
        const index = slot++;
        if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial;
        return [slots[index], (next) => { slots[index] = typeof next === 'function' ? next(slots[index]) : next; }];
      },
      useRef(initial) { return slots[slot++] ??= { current: initial }; },
      useCallback: (callback) => callback,
      useId: () => 'statement-details',
      useEffect, useLayoutEffect: useEffect, useSyncExternalStore: (_, read) => read(),
    },
    'react/jsx-runtime': { jsx: virtual, jsxs: virtual, Fragment: 'Fragment' },
    'react-native': {
      AccessibilityInfo: { sendAccessibilityEvent: (target) => focus.push(target.name) }, Keyboard: { dismiss: noop }, Platform: { OS: platform },
      Pressable: 'Pressable', ScrollView: 'ScrollView', Text: 'Text', TextInput: 'TextInput', View: 'View',
      useWindowDimensions: () => ({ width, fontScale }),
    },
    'expo-router': {
      Link: 'Link', useIsFocused: () => focused, useLocalSearchParams: () => ({ transferSetup, recordActivity, activityReturn, fromStatement }),
      useNavigation: () => navigation, useRoute: () => ({ key: 'new-account' }),
    },
    '../../lib/routeModal': {
      useReplaceRouteModal: () => (route) => routes.push(route),
      useRememberCreatedAccountFocus: () => (receipt) => creations.push(receipt),
    },
    '@expo/vector-icons/Ionicons': { __esModule: true, default: 'Ionicons' },
    '@tanstack/react-query': {
      onlineManager: { isOnline: () => online },
      useQueryClient: () => ({ invalidateQueries: invalidateQueries ?? noop, setQueryData: (_key, data) => { recovery.data = data; } }),
      useQuery: (query) => {
        const key = query.queryKey[0];
        options.push(query);
        const result = key === 'profile' ? profile : key === 'accounts' ? accounts
          : key === 'pending-manual-account-creation' ? recovery : defaultCurrency;
        return { ...result, async refetch() {
          retries.push(key);
          await followUp[key]?.();
          if (result === recovery) {
            try { Object.assign(recovery, { data: await query.queryFn(), isError: false, isPending: false }); }
            catch { Object.assign(recovery, { isError: true, isPending: false }); }
          }
          return { ...result };
        } };
      },
      useMutation: (callbacks) => {
        mutation = callbacks;
        return { isPending: pending, error, variables: attempts.at(-1), reset: () => { error = null; },
          mutate: (attempt) => { attempts.push(attempt); writes.push(attempt.input); pending = true; error = null; } };
      },
    },
    '@mintea/core': { formatExactMoney, formatMoney, isManualAccountCurrency, manualAccountContribution, manualActivityAccounts, parseManualAccountAmount,
      accountsQuery: () => ({ queryKey: ['accounts'] }),
      profileQuery: () => ({ queryKey: ['profile'] }),
      createManualAccount: async (_client, input, signal) => {
        rpcWrites.push(input);
        writeSignals.push(signal);
        return capture ? capture(input, signal) : { id: 'created' };
      } },
    '../../components/ManualCurrencyPicker': hosts,
    '../../components/SaveSummary': hosts,
    '../../lib/accountDisambiguation': accountDisambiguation,
    '../../lib/useAccountDisambiguation': { useAccountDisambiguation: (accounts, viewerId, householdId) =>
      accountDisambiguation.distinguishAccounts(accounts ?? [], new Map(), { viewerId, householdId }) },
    '../../components/RequireAuth': hosts,
    '../../components/family/NewAccountAudience': { useNewAccountAudience: (_client, _profile, visibility) =>
      visibility === 'family' ? { expectedReaders: ['member'] } : {} },
    '../../components/ui': hosts,
    '../../components/useDraftExit': { useDraftExit: (input) => { draftExit = input; return {}; } },
    '../../lib/accountAccessBoundary': { useAccountFormReceipt: (form) => ({
      completed: sceneReceipt.getSnapshot() === form, recording: sceneReceipt.getRecording(),
      finish: (saved) => sceneReceipt.complete(form, saved), take: () => sceneReceipt.take(form), takeCreation: () => sceneReceipt.takeCreation(form),
    }), useStatementSetup: () => ({ receipt: sceneReceipt, statementDestination, scope: monitor.verifiedScope() }),
    useTransferAccountSetup: () => ({ monitor, revision: access.revision, handoff: {
      confirm: (...args) => transferConfirmations.push(args), destinationCurrency: () => destinationCurrency,
    } }),
    },
    '../../lib/accountAccess': { verifiedOutcomeAccount },
    '../../lib/accountCreationRecovery': accountCreationRecovery,
    '../../lib/familyLaunchScope': familyScope,
    '../../lib/useAccountSaveFocus': { useAccountSaveFocus: () => ({ request: noop }) },
    '../../lib/requestDeadline': { withRequestDeadline },
    '../../lib/sessionStorage': { sessionStorage: storage },
    '../../lib/modalRouteFocus': modalRouteFocus,
    '../../lib/auth': { useAuth: () => ({ client, session: { user: { id: 'viewer' } }, queryViewer: 'viewer', sessionScope,
      isCurrentSession: () => currentSession }) },
    '../../lib/breakpoints': { BREAKPOINTS: { md: 768 }, useBreakpoint: () => ({ isLarge: width >= 1024 }) },
    '../../lib/choiceKeyboard': {},
    '../../lib/formKeyboard': formKeyboard,
    '../../lib/manualAccountEntry': { accountTypeColumns, normalizeOpeningBalance },
    '../../lib/recordedActivityOutcome': recordingOutcome,
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../../lib/useDismiss': { useDismiss: () => () => { dismissed++; } },
  };
  const environment = { document: doc, requestAnimationFrame: (callback) => { frames.set(++frameId, callback); return frameId; },
    cancelAnimationFrame: (id) => frames.delete(id) };
  modules['../../lib/useInlineFocus'] = load('lib/useInlineFocus.ts', modules, environment);
  const formModules = { ...modules };
  for (const [name, module] of Object.entries(modules)) {
    if (name.startsWith('../../components/')) formModules[name.replace('../../components/', '../')] = module;
  }
  const form = load('components/accounts/ManualAccountForm.tsx', formModules, environment);
  modules['../../components/accounts/ManualAccountForm'] = form;
  const { default: Route } = load('app/account/new.tsx', modules, environment);
  function render() {
    slot = 0;
    options.length = 0;
    const nodes = [];
    function visit(node) {
      if (Array.isArray(node)) return node.forEach(visit);
      if (!node?.props) return;
      if (typeof node.type === 'function') return visit(node.type(node.props));
      if (node.props.selectedRef) node.props.selectedRef.current = { name: 'visibility', focus: () => focus.push('visibility') };
      const target = node.props.titleRef ? node.props.title : node.props.ref &&
        (node.props.accessibilityLabel?.startsWith('Review type and currency') ? 'Review type and currency'
          : node.props.accessibilityRole === 'radio' ? node.props.accessibilityLabel
            : node.type === 'Field' || ['Record activity', 'Retry account verification', 'Add account', 'Add without recovery'].includes(node.props.label)
              ? node.props.label : undefined);
      if (target) {
        if (!controls.has(target)) controls.set(target, new Control(target));
        const ref = node.props.titleRef ?? node.props.ref;
        if (typeof ref === 'function') ref(controls.get(target));
        else ref.current = controls.get(target);
      }
      nodes.push(node);
      visit(node.props.children);
    }
    visit(inlineSetup ? virtual(form.ManualAccountForm, {
      currentSessionScope: { current: sessionScope },
      simplefin: {
        suggestion: { originatingRoute: 'import', viewer: 'viewer', householdId: 'home', revision: 0, sessionScope, currency: 'CAD' },
        ...inlineSetup,
      },
    }) : Route());
    effects.splice(0).forEach((effect) => effect());
    return (label) => nodes.find(({ type, props }) => typeof label === 'function' ? label(props) :
      [props.label, props.accessibilityLabel, props.nativeID, props.children, type].includes(label) ||
      props.options?.some((option) => option.label === label))?.props;
  }
  return {
    access, accounts, routes, creations, defaultCurrency, options, profile, render, retries, writes, focus, rpcWrites, receiptReads, transferConfirmations,
    followUp, controls, doc, monitor, writeSignals, statementDestination,
    get sessionScope() { return sessionScope; },
    paint() { for (const [id, callback] of [...frames]) { frames.delete(id); callback(); } },
    changeSession() { sessionScope = {}; },
    endCurrentSession() { currentSession = false; },
    clearStatementFlag() { fromStatement = undefined; },
    blur() { focused = false; render(); },
    refocus() { focused = true; return render(); },
    hide() {
      for (const effect of effectSlots.values()) effect.cleanup?.();
      effectSlots.clear();
    },
    rotateAccess() {
      for (const effect of effectSlots.values()) effect.cleanup?.();
      effectSlots.clear();
      slots.length = 0;
      access.revision++;
    },
    unmount() { for (const effect of effectSlots.values()) effect.cleanup?.(); },
    disconnect() { online = false; },
    receipt(result) { receipt = result; },
    async loadRecovery() {
      render();
      recovery.data = await options.find((option) => option.queryKey[0] === 'pending-manual-account-creation').queryFn();
    },
    run() { return mutation.mutationFn(attempts.at(-1)); },
    async settle() {
      const attempt = attempts.at(-1);
      const current = mutation;
      try { await current.onSuccess(await current.mutationFn(attempt), attempt); }
      catch (reason) { error = reason; current.onError(reason, attempt); }
      finally { pending = false; current.onSettled(); }
    },
    get dirty() { return draftExit.dirty; }, get dismissed() { return dismissed; },
    reject(reason) { error = reason; mutation.onError(reason, attempts.at(-1)); pending = false; mutation.onSettled(); },
    complete() {
      const refresh = mutation.onSuccess({ id: 'created' }, attempts.at(-1));
      const finish = () => { pending = false; mutation.onSettled(); };
      if (refresh) return refresh.then(finish);
      finish();
    },
  };
}

function completeAccountSetup(entry) {
  const screen = entry.render();
  screen('Account name').onChangeText('Checking');
  screen('Balance held (USD)').onChangeText('0');
  entry.render()('Add account').onPress();
  return entry.complete();
}

const createdAccount = {
  id: 'created', name: 'Checking', owner_user_id: 'viewer', household_id: 'home', type: 'depository',
  currency: 'USD', is_manual: true, is_asset: true, visibility: 'private', current_balance_cents: 0,
};

test('new manual accounts stay Private during the Family release hold', async () => {
  const entry = accountEntry('web', { familyScope: familyLaunchScope });
  const form = entry.render();
  assert.equal(form('Only me'), undefined);
  assert.equal(form('Family'), undefined);
  form('Account name').onChangeText('Fictional checking');
  form('Balance held (USD)').onChangeText('0');
  entry.render()('Add account').onPress();
  await entry.settle();
  assert.equal(entry.rpcWrites.length, 1);
  assert.equal(entry.rpcWrites[0].visibility, 'private');
  assert.equal(entry.rpcWrites[0].expectedReaders, undefined);
});

test('compact first-account setup keeps its defaults visible and follows the expanded keyboard order', () => {
  for (const [platform, width, fontScale] of [['web', 320, 1], ['android', 390, 1.25], ['ios', 1024, 1.6]]) {
    const entry = accountEntry(platform, { recordActivity: '1', width, fontScale });
    const summary = 'Review type and currency, Cash or bank · USD';
    const initial = entry.render();
    assert.equal(initial(summary)['aria-expanded'], false);
    assert.equal(initial('Credit card'), undefined);
    assert.equal(initial('ManualCurrencyPicker'), undefined);
    assert.equal(initial('Balance held (USD)').compact, true);
    assert.equal(initial('Only me').value, 'private');
    initial('Account name').onSubmitEditing();
    assert.equal(entry.focus.length, 0);
    assert.equal(entry.render()('Account name').error, 'Enter an account name.');

    initial('Account name').onChangeText('Main account');
    entry.render()('Account name').onSubmitEditing();
    assert.equal(entry.focus.at(-1), 'Balance held (USD)');
    entry.render()(summary).onPress();
    const expanded = entry.render();
    assert.equal(expanded(summary)['aria-expanded'], true);
    assert.ok(expanded(summary)['aria-controls']);
    assert.equal(expanded('Cash or bank').accessibilityState.checked, true);
    assert.equal(expanded('ManualCurrencyPicker').value, 'USD');
    expanded('Account name').onSubmitEditing();
    assert.equal(entry.focus.at(-1), 'Cash or bank');
    expanded(summary).onPress();
    const collapsed = entry.render();
    assert.equal(collapsed(summary)['aria-expanded'], false);
    assert.equal(collapsed('Credit card'), undefined);
    assert.equal(collapsed('Account name').value, 'Main account');
  }
  const wide = accountEntry('web', { recordActivity: '1', width: 1280 });
  wide.render()('Account name').onChangeText('Main account');
  const wideFirst = wide.render();
  assert.equal(wideFirst('Review type and currency, Cash or bank · USD'), undefined);
  assert.ok(wideFirst('ManualCurrencyPicker'));
  wideFirst('Account name').onSubmitEditing();
  assert.equal(wide.focus.at(-1), 'Cash or bank');

  const regular = accountEntry('web', { width: 320 }).render();
  assert.equal(regular('Review type and currency, Cash or bank · USD'), undefined);
  assert.ok(regular('ManualCurrencyPicker'));
});

test('an unsuggested import destination keeps all type choices readable at large text sizes', () => {
  const layout = width => ({ nativeEvent: { layout: { width } } });
  for (const platform of ['web', 'ios', 'android']) {
    const entry = accountEntry(platform, { width: 320, fontScale: platform === 'web' ? 1 : 2 });
    const form = entry.render();
    form('Account name').onChangeText('Travel');
    if (platform === 'web') form(props => props['aria-hidden'] && props.onLayout).onLayout(layout(32));
    entry.render()(props => props.accessibilityRole === 'radiogroup').onLayout(layout(262));
    const narrow = entry.render();
    assert.equal(narrow('Account name').compact, true);
    assert.equal(narrow('Balance held (USD)').compact, true);
    assert.equal(narrow('Account name').value, 'Travel');
    assert.equal(narrow('Only me').value, 'private');
    for (const label of ['Investment', 'Credit card', 'Cash or bank', 'Loan', 'Other debt', 'Other asset']) {
      const radio = narrow(props => props.accessibilityRole === 'radio' && props.accessibilityLabel === label);
      assert.equal(radio.style.flexBasis, '100%');
      assert.match(radio.className, /p-\[10px\]/);
    }
    narrow('Credit card').onPress();
    const card = entry.render();
    assert.equal(card('Credit card')['aria-checked'], true);
    assert.equal(card('Amount owed (USD)').compact, true);
    assert.equal(card('Account name').value, 'Travel');
    assert.deepEqual(entry.writes, []);
  }
});

test('opening balance choices reflow with the actual form and text size without resetting the draft', () => {
  const layout = (width) => ({ nativeEvent: { layout: { width } } });
  for (const platform of ['web', 'ios', 'android']) {
    const entry = accountEntry(platform, { recordActivity: '1', width: 320, fontScale: platform === 'web' ? 1 : 2 });
    const start = entry.render();
    start('Balance held (USD)').onChangeText('82.50');
    start('Overdrawn balance').onChange('reverse');
    if (platform === 'web') {
      assert.notEqual(start('Overdrawn balance').columns, 1);
      start((props) => props['aria-hidden'] && props.onLayout).onLayout(layout(32));
    }
    const narrow = entry.render();
    assert.equal(narrow('Overdrawn balance').columns, 1);
    const field = narrow((props) => Array.isArray(props.children) &&
      props.children.some((child) => child?.props?.children === 'Opening balance'));
    field.onLayout(layout(220));
    assert.equal(entry.render()('Family').columns, 1);
    field.onLayout(layout(360));
    const medium = entry.render();
    assert.equal(medium('Overdrawn balance').columns, 1);
    assert.notEqual(medium('Family').columns, 1);
    field.onLayout(layout(508));
    const wide = entry.render();
    assert.notEqual(wide('Overdrawn balance').columns, 1);
    assert.equal(wide('Overdrawn balance').value, 'reverse');
    assert.equal(wide('Overdrawn balance (USD)').value, '82.50');
    assert.equal(wide('Only me').value, 'private');
    assert.ok(wide(formatMoney(-8250, { currency: 'USD' })));
    assert.deepEqual(entry.writes, []);
  }
});

test('compact first-account setup retains chosen credit card currency and audience through the exact activity handoff', async () => {
  const entry = accountEntry('web', { recordActivity: '1', width: 390 });
  entry.render()('Account name').onChangeText('Travel card');
  entry.render()('Review type and currency, Cash or bank · USD').onPress();
  entry.render()('Credit card').onPress();
  entry.render()('ManualCurrencyPicker').onSelect('CAD');
  const expanded = entry.render();
  const summary = 'Review type and currency, Credit card · CAD';
  assert.equal(expanded('Credit card').accessibilityState.checked, true);
  expanded('Account name').onSubmitEditing();
  assert.equal(entry.focus.at(-1), 'Credit card');
  assert.match(expanded('Amount owed (CAD)').description, /amount you owe as a positive number/);
  expanded(summary).onPress();
  const compact = entry.render();
  assert.equal(compact('ManualCurrencyPicker'), undefined);
  compact('Account name').onSubmitEditing();
  assert.equal(entry.focus.at(-1), 'Amount owed (CAD)');
  compact('Amount owed (CAD)').onChangeText('23.45');
  const filled = entry.render();
  filled('Amount owed (CAD)').onSubmitEditing();
  assert.equal(entry.focus.at(-1), 'visibility');
  filled('Family').onChange('family');
  const reviewed = entry.render();
  assert.ok(reviewed(formatMoney(-2345, { currency: 'CAD' })));
  reviewed('Add account').onPress();
  assert.deepEqual(entry.writes.map(({ type, isAsset, currency, balanceCents, visibility, expectedReaders }) =>
    ({ type, isAsset, currency, balanceCents, visibility, expectedReaders })), [
    { type: 'credit', isAsset: false, currency: 'CAD', balanceCents: 2345, visibility: 'family', expectedReaders: ['member'] },
  ]);
  await entry.complete();
  entry.accounts.data = [{ ...createdAccount, id: 'other' }, {
    ...createdAccount, name: 'Travel card', type: 'credit', is_asset: false, currency: 'CAD', visibility: 'family', current_balance_cents: -2345,
  }];
  const saved = entry.render();
  assert.equal(saved('SaveSummary').title, 'Travel card');
  assert.equal(saved('SaveSummary').amount, formatExactMoney(-2345, 'CAD'));
  assert.deepEqual(saved('SaveSummary').details, [['Account type', 'Credit card'], ['Visibility', 'Shared with family']]);
  saved('Record activity').onPress();
  assert.deepEqual(entry.routes, [{ pathname: '/transaction/new', params: { accountId: 'created' } }]);
});

test('first-account setup offers Record activity for the exact confirmed account after cache rotation', async () => {
  const accessRead = Promise.withResolvers();
  const entry = accountEntry('web', {
    recordActivity: '1',
    activityReturn: 'first-from-activity',
    verifyAfterReturn: () => accessRead.promise,
    invalidateQueries: () => {
      assert.equal(entry.creations.length, 1);
      const { accountId, viewer, householdId, revision } = entry.creations[0];
      assert.deepEqual({ accountId, viewer, householdId, revision }, {
        accountId: 'created', viewer: 'viewer', householdId: 'home', revision: 0,
      });
    },
  });
  const setup = { token: 'first-from-activity', scope: { viewerId: 'viewer', householdId: 'home', revision: 0, sessionScope: entry.sessionScope } };
  recordingOutcome.activityAccountSetups.set(entry.monitor, setup);
  const completing = completeAccountSetup(entry);
  assert.equal(setup.accountId, 'created');
  assert.equal(entry.render()('ModalHeader').title, 'Account added');
  entry.accounts.data = [{ ...createdAccount, id: 'older' }];
  assert.equal(entry.render()('Record activity'), undefined);
  assert.equal(entry.dismissed, 0);

  entry.accounts.data.push(createdAccount);
  assert.equal(entry.render()('Record activity').disabled, true);
  entry.render()('Record activity').onPress();
  assert.deepEqual(entry.routes, []);
  entry.access.revision = 1;
  accessRead.resolve();
  await completing;
  entry.accounts.isFetching = true;
  const checking = entry.render();
  assert.equal(checking('SaveSummary').title, 'Checking account…');
  assert.equal(checking('SaveSummary').amount, undefined);
  assert.deepEqual(checking('SaveSummary').details, [['Account type', undefined], ['Visibility', undefined]]);
  assert.equal(checking('Record activity').disabled, true);
  assert.equal(checking('Done').disabled, false);
  checking('Record activity').onPress();
  assert.deepEqual(entry.routes, []);
  entry.accounts.isFetching = false;
  const saved = entry.render();
  assert.equal(saved('SaveSummary').title, 'Checking · Account 1');
  assert.equal(saved('SaveSummary').amount, '$0.00');
  assert.deepEqual(saved('SaveSummary').details, [['Account type', 'Cash or bank'], ['Visibility', 'Private']]);
  saved('Record activity').onPress();
  saved('Record activity').onPress();
  saved('Done').onPress();
  assert.deepEqual(entry.routes, [{ pathname: '/transaction/new', params: { accountId: 'created', accountSetupReturn: setup.token } }]);
  assert.equal(entry.dismissed, 0);
});

test('a profile refresh keeps the receipt and actions in place while withholding account details', () => {
  const entry = accountEntry('web', { recordActivity: '1' });
  completeAccountSetup(entry);
  entry.accounts.data = [createdAccount];
  const verified = entry.render();
  assert.equal(verified('SaveSummary').title, 'Checking');
  assert.equal(verified('Record activity').disabled, false);

  entry.profile.isFetching = true;
  const rechecking = entry.render();
  assert.equal(rechecking('SaveSummary').title, 'Checking account…');
  assert.equal(rechecking('SaveSummary').amount, undefined);
  assert.deepEqual(rechecking('SaveSummary').details, [['Account type', undefined], ['Visibility', undefined]]);
  assert.equal(rechecking('Record activity').disabled, true);
  assert.equal(rechecking('Done').disabled, false);
  verified('Record activity').onPress();
  assert.deepEqual(entry.routes, []);

  entry.profile.isFetching = false;
  const restored = entry.render();
  assert.equal(restored('SaveSummary').title, 'Checking');
  assert.equal(restored('SaveSummary').amount, '$0.00');
  assert.equal(restored('Record activity').disabled, false);
});

test('a delayed post-save read failure offers a read-only retry and focuses Record activity after verification', async () => {
  for (const [platform, width, failedRead] of [['web', 390, 'accounts'], ['android', 360, 'profile'], ['ios', 1280, 'accounts']]) {
    const entry = accountEntry(platform, { recordActivity: '1', width });
    completeAccountSetup(entry);
    entry.accounts.data = [createdAccount];
    entry.accounts.isFetching = true;
    assert.equal(entry.render()('Record activity').disabled, true);
    assert.equal(entry.render()('SaveSummary').amount, undefined);

    entry.accounts.isFetching = false;
    Object.assign(entry[failedRead], { isSuccess: false, isError: true });
    const failure = entry.render();
    assert.equal(failure('ModalHeader').title, 'Account added');
    assert.equal(failure('SaveSummary'), undefined);
    assert.equal(failure('Record activity'), undefined);
    assert.ok(failure('We couldn’t verify the saved account for recording activity.'));
    assert.equal(failure('Link').href, '/(tabs)/transactions');
    const open = failure(width < 1060 ? 'Open Activity' : 'Open Transactions');
    assert.equal(open.accessibilityRole, 'link');
    assert.equal(typeof open.onPress, 'function');
    assert.equal(Object.hasOwn(failure('Link'), 'onPress'), false);
    assert.match(open.className, /min-h-11.*focus-visible:ring/);
    assert.equal(failure('Done').disabled, false);

    const freshProfile = Promise.withResolvers();
    const freshAccounts = Promise.withResolvers();
    entry.followUp.profile = () => freshProfile.promise;
    entry.followUp.accounts = () => freshAccounts.promise;
    entry.doc.activeElement = entry.controls.get('Retry account verification');
    failure('Retry account verification').onPress();
    failure('Retry account verification').onPress();
    assert.deepEqual(entry.retries, ['profile']);
    assert.equal(entry.render()('Retry account verification').loading, true);

    Object.assign(entry.profile, { isError: false, isSuccess: true });
    freshProfile.resolve();
    await flushReceiptReads();
    assert.deepEqual(entry.retries, ['profile', 'accounts']);
    assert.equal(entry.render()('SaveSummary').title, 'Checking account…');
    assert.equal(entry.render()('SaveSummary').amount, undefined);
    Object.assign(entry.accounts, { isError: false, isSuccess: true });
    freshAccounts.resolve();
    await flushReceiptReads();
    const confirmed = entry.render();
    entry.paint();
    assert.equal(confirmed('SaveSummary').title, 'Checking');
    assert.equal(confirmed('Record activity').disabled, false);
    assert.equal(confirmed('Retry account verification'), undefined);
    assert.equal(entry.focus.at(-1), 'Record activity');
    assert.equal(entry.writes.length, 1);
    assert.deepEqual(entry.receiptReads, []);
    confirmed('Record activity').onPress();
    assert.deepEqual(entry.routes, [{ pathname: '/transaction/new', params: { accountId: 'created' } }]);
  }
});

test('the fallback Activity link consumes this receipt and carries no account identity', () => {
  const entry = accountEntry('web', { recordActivity: '1', width: 900 });
  completeAccountSetup(entry);
  Object.assign(entry.profile, { data: undefined, isSuccess: false, isError: true });
  const screen = entry.render();
  const link = screen('Link');
  const open = screen('Open Activity');
  // Expo supplies the navigation handler through Link. Setting an onPress
  // there replaces it before RN Web's Pressable processes the click.
  assert.equal(Object.hasOwn(link, 'onPress'), false);
  assert.equal(link.asChild, true);
  assert.equal(typeof open.onPress, 'function');
  assert.equal(link.href, '/(tabs)/transactions');
  assert.equal(link.dismissTo, true);
  let prevented = 0;
  const event = { button: 0, currentTarget: {}, preventDefault: () => { prevented++; } };
  for (const modified of [{ defaultPrevented: true }, { button: 1 }, { metaKey: true }, { ctrlKey: true },
    { altKey: true }, { shiftKey: true }, { currentTarget: { target: '_blank' } }]) {
    open.onPress({ ...event, ...modified });
  }
  open.onPress(event);
  assert.equal(prevented, 0);
  open.onPress(event);
  assert.equal(prevented, 1);
  screen('Done').onPress();
  assert.equal(entry.dismissed, 0);
});

test('a delayed verification cannot continue after losing online access, household identity or account scope', async () => {
  for (const change of [
    (entry) => entry.disconnect(),
    (entry) => entry.changeSession(),
    (entry) => { entry.profile.data = { id: 'viewer', household_id: 'other-home' }; },
    (entry) => { entry.access.status = 'unavailable'; },
  ]) {
    const entry = accountEntry('web', { recordActivity: '1' });
    completeAccountSetup(entry);
    Object.assign(entry.accounts, { data: [createdAccount], isSuccess: false, isError: true });
    const failed = entry.render();
    const profile = Promise.withResolvers();
    entry.followUp.profile = () => profile.promise;
    failed('Retry account verification').onPress();
    change(entry);
    entry.render();
    profile.resolve();
    await flushReceiptReads();
    assert.deepEqual(entry.retries, ['profile']);
    const current = entry.render();
    assert.equal(current('SaveSummary'), undefined);
    assert.equal(current('Record activity'), undefined);
    assert.equal(current('Link'), undefined);
    let prevented = false;
    failed('Link').children.props.onPress({ preventDefault: () => { prevented = true; } });
    assert.equal(prevented, true);
    assert.equal(entry.writes.length, 1);
  }
});

test('a verified account receipt hides its balance and blocks a stale recording action as soon as the device is offline', () => {
  const entry = accountEntry('web', { recordActivity: '1', width: 390 });
  completeAccountSetup(entry);
  entry.accounts.data = [createdAccount];
  const record = entry.render()('Record activity');
  entry.disconnect();
  record.onPress();
  const offline = entry.render();
  assert.deepEqual(entry.routes, []);
  assert.equal(offline('SaveSummary'), undefined);
  assert.equal(offline('Retry account verification'), undefined);
  assert.ok(offline('Reconnect to verify this account and record activity.'));
});

test('an opening balance confirmation uses the verified signed debt and audience', () => {
  const entry = accountEntry('android', { recordActivity: '1' });
  completeAccountSetup(entry);
  entry.accounts.data = [{ ...createdAccount, name: 'Loan', type: 'other', is_asset: false, visibility: 'family',
    current_balance_cents: -10017 }];
  const saved = entry.render()('SaveSummary');
  assert.equal(saved.title, 'Loan');
  assert.equal(saved.amount, '-$100.17');
  assert.deepEqual(saved.details, [['Account type', 'Other debt'], ['Visibility', 'Shared with family']]);
});

test('account setup can finish without opening the recorder', () => {
  const entry = accountEntry('ios', { recordActivity: '1' });
  completeAccountSetup(entry);
  entry.accounts.isFetching = true;
  const saved = entry.render();
  saved('Done').onPress();
  saved('Done').onPress();
  assert.equal(entry.dismissed, 1);
  assert.deepEqual(entry.routes, []);
});

test('first-account recording can continue while unrelated queries refresh', async () => {
  const refresh = Promise.withResolvers();
  const invalidateQueries = () => refresh.promise;
  const recording = accountEntry('web', { recordActivity: '1', invalidateQueries });
  const recordingCompletion = completeAccountSetup(recording);
  recording.accounts.isFetching = true;
  recording.accounts.data = [createdAccount];
  assert.equal(recording.render()('Done').disabled, false);
  assert.equal(recording.render()('Record activity').disabled, true);
  recording.accounts.isFetching = false;
  recording.access.revision = 1;
  const next = recording.render()('Record activity');
  assert.equal(next.disabled, false);
  next.onPress();
  assert.deepEqual(recording.routes, [{ pathname: '/transaction/new', params: { accountId: 'created' } }]);

  const regular = accountEntry('web', { invalidateQueries });
  const regularCompletion = completeAccountSetup(regular);
  assert.equal(regular.render()('ModalHeader').closeDisabled, true);
  assert.equal(regular.dismissed, 0);
  refresh.resolve();
  await Promise.all([recordingCompletion, regularCompletion]);
  regular.render();
  assert.equal(regular.dismissed, 1);
});

test('a stale Record activity action cannot cross a replacement session or an account becoming hidden', () => {
  for (const revoke of [(entry) => entry.changeSession(), (entry) => { entry.accounts.data = [{ ...createdAccount, is_hidden: true }]; }]) {
    const entry = accountEntry('web', { recordActivity: '1' });
    completeAccountSetup(entry);
    entry.accounts.data = [createdAccount];
    const record = entry.render()('Record activity').onPress;
    revoke(entry);
    assert.equal(entry.render()('Record activity'), undefined);
    assert.equal(entry.render()('SaveSummary'), undefined);
    record();
    assert.deepEqual(entry.routes, []);
  }
});

test('a transfer setup keeps the existing handoff even if activity is requested', async () => {
  const entry = accountEntry('ios', { transferSetup: 'from-transfer', recordActivity: '1' });
  await completeAccountSetup(entry);
  assert.equal(entry.render()('Record activity'), undefined);
  assert.deepEqual(entry.transferConfirmations, [['from-transfer', 'viewer', 'home', 'created']]);
  assert.equal(entry.dismissed, 1);
});

test('transfer account setup starts in the source currency and explains incompatible choices', () => {
  const entry = accountEntry('ios', { transferSetup: 'from-transfer', destinationCurrency: 'CAD' });
  const screen = entry.render();
  assert.equal(screen('ManualCurrencyPicker').value, 'CAD');
  assert.equal(screen('ManualCurrencyPicker').household, 'USD');
  assert.equal(entry.dirty, false);
  screen('ManualCurrencyPicker').onSelect('EUR');
  assert.ok(entry.render()('An account in EUR can’t receive this transfer. Choose CAD to match the source.'));
  entry.render()('ManualCurrencyPicker').onSelect('CAD');
  entry.render();
  assert.equal(entry.dirty, false);
  assert.deepEqual(entry.writes, []);
});

test('a card statement starts compact and can review or restore the matching type and currency', () => {
  const entry = accountEntry('web', { previousRoute: 'import', fromStatement: '1', width: 320 });
  entry.statementDestination.accountCreation.remember({
    originatingRoute: 'import', viewer: 'viewer', householdId: 'home', revision: 0, sessionScope: entry.sessionScope,
    type: 'credit', currency: 'CAD',
  });
  entry.render();
  let screen = entry.render();
  assert.equal(entry.dirty, false);
  assert.deepEqual(entry.writes, []);
  assert.equal(screen('ModalHeader').title, 'Add account from statement');
  assert.ok(screen('CAD credit card'));
  assert.equal(screen('Account name').placeholder, 'Travel card');
  assert.equal(screen('Amount owed (CAD)').compact, true);
  assert.ok(screen('Current balance'));
  assert.match(screen('Amount owed (CAD)').description, /today’s balance.*Importing transactions won’t change it/);
  assert.equal(screen('ManualCurrencyPicker'), undefined);
  assert.equal(screen('Credit card'), undefined);
  const review = 'Review type and currency, CAD credit card';
  assert.equal(screen(review).accessibilityRole, 'button');
  assert.equal(screen(review)['aria-expanded'], false);
  screen(review).onPress();
  screen = entry.render();
  assert.equal(screen(review)['aria-expanded'], true);
  assert.equal(screen('ManualCurrencyPicker').value, 'CAD');
  assert.equal(screen('Credit card')['aria-checked'], true);
  assert.equal(screen('Credit card').tabIndex, 0);
  const escape = () => ({ key: 'Escape', preventDefault() { this.defaultPrevented = true; }, stopPropagation() {} });
  const details = screen(screen(review)['aria-controls']);
  const keyDown = escape();
  details.onKeyDown(keyDown);
  assert.equal(keyDown.defaultPrevented, true);
  details.onKeyUp(escape());
  screen = entry.render();
  assert.equal(entry.focus.at(-1), 'Review type and currency');
  assert.equal(screen(review)['aria-expanded'], false);
  assert.equal(screen('ManualCurrencyPicker'), undefined);

  screen('Account name').onChangeText('Travel card');
  screen('Amount owed (CAD)').onChangeText('25.23');
  const formerSave = entry.render()('Add account');
  entry.render()(review).onPress();
  screen = entry.render();
  screen('ManualCurrencyPicker').onSelect('USD');
  screen = entry.render();
  assert.equal(screen('Amount owed (USD)').value, '');
  screen('Amount owed (USD)').onChangeText('6.20');
  screen = entry.render();
  assert.equal(screen('Add account').disabled, true);
  assert.ok(screen('This statement requires a credit card in CAD.'));
  screen('Add account').onPress();
  formerSave.onPress();
  assert.deepEqual(entry.writes, []);

  screen('ManualCurrencyPicker').onSelect('CAD');
  entry.render()('Cash or bank').onPress();
  screen = entry.render();
  assert.equal(screen('Cash or bank')['aria-checked'], true);
  assert.equal(screen('Add account').disabled, true);
  screen('Add account').onPress();
  assert.deepEqual(entry.writes, []);

  screen('Use statement details').onPress();
  screen = entry.render();
  assert.equal(screen('ManualCurrencyPicker'), undefined);
  assert.equal(screen(review)['aria-expanded'], false);
  assert.equal(entry.focus.at(-1), 'Add account');
  assert.equal(screen('Account name').value, 'Travel card');
  assert.equal(screen('Amount owed (CAD)').value, '25.23');
  assert.equal(screen('Add account').disabled, false);
  screen('Add account').onPress();
  assert.deepEqual(entry.writes.map(({ type, currency, balanceCents }) => ({ type, currency, balanceCents })),
    [{ type: 'credit', currency: 'CAD', balanceCents: 2523 }]);
});

test('the in-place SimpleFIN account form saves reviewed details and forwards the exact account ID', async () => {
  const completed = [];
  let current = true;
  const entry = accountEntry('web', { inlineSetup: {
    isCurrent: () => current,
    onClose: () => assert.fail('the form should forward a verified save'),
    onSaving: () => () => completed.push('settled'),
    onSaved: (id) => { completed.push(id); },
  } });
  const form = entry.render();
  assert.equal(form('ManualCurrencyPicker'), undefined);
  assert.equal(form('Only me').value, 'private');
  form('Account name').onChangeText('Canadian card');
  form('Credit card').onPress();
  entry.render()('Amount owed (CAD)').onChangeText('15.75');
  const save = entry.render()('Add account');
  current = false;
  save.onPress();
  assert.deepEqual(entry.writes, []);
  current = true;
  save.onPress();
  await entry.settle();
  assert.deepEqual(completed, ['created', 'settled']);
  assert.deepEqual(entry.rpcWrites.map(({ name, type, currency, balanceCents, visibility }) =>
    [name, type, currency, balanceCents, visibility]), [['Canadian card', 'credit', 'CAD', 1575, 'private']]);
});

test('a SimpleFIN destination inherits only currency and requires a bank or card choice', () => {
  const entry = accountEntry('web', { previousRoute: 'import', fromStatement: '1', width: 320 });
  entry.statementDestination.accountCreation.remember({
    originatingRoute: 'import', viewer: 'viewer', householdId: 'home', revision: 0, sessionScope: entry.sessionScope,
    currency: 'CAD',
  });
  entry.render();
  const form = entry.render();
  assert.equal(form('ModalHeader').title, 'Add SimpleFIN destination');
  assert.equal(form('Cash or bank')['aria-checked'], false);
  assert.equal(form('Credit card')['aria-checked'], false);
  assert.equal(form('Investment'), undefined);
  assert.equal(form('Account name').value, '');
  assert.equal(form('Balance held (CAD)').value, '');
  assert.equal(form('Balance held (CAD)').editable, false);
  form('Account name').onChangeText('Travel card');
  assert.equal(entry.render()('Add account').disabled, true);

  form('Credit card').onPress();
  let selected = entry.render();
  assert.equal(selected('Amount owed (CAD)').value, '');
  assert.equal(selected('Amount owed (CAD)').placeholder, 'Enter amount');
  selected('Add account').onPress();
  assert.deepEqual(entry.writes, []);
  selected = entry.render();
  assert.match(selected('Amount owed (CAD)').error, /Enter 0/);
  selected('Amount owed (CAD)').onChangeText('0');
  selected = entry.render();
  assert.equal(selected('Amount owed (CAD)').error, undefined);
  assert.equal(selected('Add account').disabled, false);
  selected('Amount owed (CAD)').onChangeText('15.75');
  selected('ManualCurrencyPicker').onSelect('USD');
  selected = entry.render();
  assert.equal(selected('Amount owed (USD)').value, '');
  assert.equal(selected('Add account').disabled, true);
  selected('Add account').onPress();
  assert.deepEqual(entry.writes, []);
  selected('Use preview currency').onPress();
  selected = entry.render();
  assert.equal(selected('Credit card')['aria-checked'], true);
  assert.equal(selected('Amount owed (CAD)').value, '15.75');
  selected('Add account').onPress();
  assert.deepEqual(entry.writes.map(({ type, currency, balanceCents }) => ({ type, currency, balanceCents })),
    [{ type: 'credit', currency: 'CAD', balanceCents: 1575 }]);
});

test('a same-revision return unlocks a verified statement form on its first render', () => {
  const entry = accountEntry('web', { previousRoute: 'import', fromStatement: '1', width: 320 });
  entry.statementDestination.accountCreation.remember({
    originatingRoute: 'import', viewer: 'viewer', householdId: 'home', revision: 0, sessionScope: entry.sessionScope,
    type: 'depository', currency: 'CAD',
  });
  entry.render();
  const first = entry.render();
  first('Account name').onChangeText('Cedar checking');
  first('Balance held (CAD)').onChangeText('19.50');
  const ready = entry.render();
  assert.equal(ready('Add account').disabled, false);

  entry.blur();
  ready('Add account').onPress();
  assert.deepEqual(entry.writes, []);
  const resumed = entry.refocus();
  assert.equal(resumed('Account name').editable, true);
  assert.equal(resumed('Account name').value, 'Cedar checking');
  assert.equal(resumed('Add account').disabled, false);

  entry.access.status = 'checking';
  const verifying = entry.render();
  assert.equal(verifying('Account name').editable, false);
  assert.equal(verifying('Add account').disabled, true);
  resumed('Add account').onPress();
  assert.deepEqual(entry.writes, []);

  // A hidden React tree disconnects layout effects, preserving its state.
  entry.hide();
  entry.access.status = 'ready';
  const visible = entry.render();
  assert.equal(visible('Account name').editable, true);
  assert.equal(visible('Balance held (CAD)').value, '19.50');
  assert.equal(visible('Add account').disabled, false);
  visible('Add account').onPress();
  assert.deepEqual(entry.writes.map(({ currency, balanceCents }) => ({ currency, balanceCents })),
    [{ currency: 'CAD', balanceCents: 1950 }]);
});

test('statement setup offers a profile retry and restores a draft only in the same household', () => {
  for (const paused of [true, false]) {
    for (const changed of [true, false]) {
      const entry = accountEntry('web', { previousRoute: 'import', fromStatement: '1' });
      entry.statementDestination.accountCreation.remember({
        originatingRoute: 'import', viewer: 'viewer', householdId: 'home', revision: 0, sessionScope: entry.sessionScope,
        type: 'credit', currency: 'CAD',
      });
      entry.render();
      const first = entry.render();
      first('Account name').onChangeText('Travel card');
      first('Amount owed (CAD)').onChangeText('23.12');
      const save = entry.render()('Add account');
      Object.assign(entry.profile, { isPaused: paused, isSuccess: paused, isError: !paused });
      const blocked = entry.render();
      assert.equal(blocked('Account name'), undefined);
      assert.equal(blocked('Add account'), undefined);
      save.onPress();
      assert.deepEqual(entry.writes, []);
      const notice = blocked('ErrorNotice');
      assert.match(notice.message, paused ? /Reconnect/ : /Could not load/);
      notice.onRetry();
      assert.deepEqual(entry.retries, ['profile']);
      Object.assign(entry.profile, { isPaused: false, isSuccess: true, isError: false });
      if (changed) entry.profile.data.household_id = 'other';
      const retried = entry.render();
      if (changed) {
        assert.match(retried('ErrorNotice').message, /Account access changed/);
        assert.equal(retried('Account name'), undefined);
        assert.equal(retried('Add account'), undefined);
      } else {
        assert.equal(retried('Account name').value, 'Travel card');
        assert.equal(retried('Amount owed (CAD)').value, '23.12');
        assert.equal(retried('Add account').disabled, false);
      }
      assert.deepEqual(entry.writes, []);
    }
  }
});

test('statement setup rejects stale review and save presses after sign-out or a household access change', async () => {
  const start = (platform) => {
    const entry = accountEntry(platform, { previousRoute: 'import', fromStatement: '1', width: 320 });
    entry.statementDestination.accountCreation.remember({
      originatingRoute: 'import', viewer: 'viewer', householdId: 'home', revision: 0, sessionScope: entry.sessionScope,
      type: 'depository', currency: 'EUR',
    });
    entry.render();
    const screen = entry.render();
    screen('Account name').onChangeText('Main bank');
    screen('Balance held (EUR)').onChangeText('50.00');
    return entry;
  };
  const signedOut = start('web');
  const old = signedOut.render();
  signedOut.endCurrentSession();
  old('Review type and currency, EUR bank account').onPress();
  old('Add account').onPress();
  assert.equal(signedOut.render()('ManualCurrencyPicker'), undefined);
  assert.deepEqual(signedOut.writes, []);

  const revoked = start('android');
  const pending = revoked.render();
  assert.equal(pending('Account name').placeholder, 'Checking account');
  pending('Add account').onPress();
  revoked.access.revision += 1;
  await assert.rejects(revoked.run(), /Account access changed/);
  assert.deepEqual(revoked.rpcWrites, []);
  const lost = revoked.render();
  assert.equal(lost('Add account'), undefined);
  assert.equal(lost('ErrorNotice').message, 'Account access changed. Return to the statement to try again.');
});

test('an expired statement editor stays restricted across a remount before or after consuming the suggestion', () => {
  const accessError = 'Account access changed. Return to the statement to try again.';
  for (const consumed of [false, true]) {
    const entry = accountEntry('web', { previousRoute: 'import', fromStatement: '1', width: 320 });
    entry.statementDestination.accountCreation.remember({
      originatingRoute: 'import', viewer: 'viewer', householdId: 'home', revision: 0, sessionScope: entry.sessionScope,
      type: 'credit', currency: 'CAD',
    });
    let old;
    if (consumed) {
      entry.render();
      const screen = entry.render();
      screen('Account name').onChangeText('Travel card');
      screen('Amount owed (CAD)').onChangeText('20.00');
      old = entry.render()('Add account');
      assert.equal(old.disabled, false);
      // A surviving scene retains only the origin even if the route flag is removed.
      entry.clearStatementFlag();
    }
    entry.rotateAccess();
    assert.equal(entry.render()('Add account'), undefined);
    old?.onPress();
    const expired = entry.render();
    assert.equal(expired('ErrorNotice').message, accessError);
    assert.equal(expired('Account name'), undefined);
    assert.equal(expired('CAD credit card'), undefined);
    assert.equal(expired('Balance held (USD)'), undefined);
    assert.deepEqual(entry.writes, []);
    assert.deepEqual(entry.rpcWrites, []);
  }

  const reopened = accountEntry('web', { fromStatement: '1' });
  assert.equal(reopened.render()('Add account'), undefined);
  assert.equal(reopened.render()('ErrorNotice').message, accessError);
  const outsideImport = accountEntry('web', { previousRoute: 'activity', fromStatement: '1' });
  outsideImport.statementDestination.accountCreation.remember({
    originatingRoute: 'import', viewer: 'viewer', householdId: 'home', revision: 0, sessionScope: outsideImport.sessionScope,
    type: 'credit', currency: 'CAD',
  });
  assert.equal(outsideImport.render()('Add account'), undefined);
  assert.equal(outsideImport.render()('ErrorNotice').message, accessError);
  const ordinary = accountEntry('web', { previousRoute: 'import' });
  assert.ok(ordinary.render()('Balance held (USD)'));
  assert.ok(ordinary.render()('Add account'));
});

test('statement creation returns to Import after a remount only if the original save is confirmed', async () => {
  for (const change of ['after-confirmation', 'exact-addition', 'unrelated', 'signed-out']) {
    const entered = Promise.withResolvers();
    const response = Promise.withResolvers();
    const entry = accountEntry('web', { previousRoute: 'import', fromStatement: '1',
      capture: () => { entered.resolve(); return response.promise; },
      verifiedAccountAdded: (added) => (change === 'exact-addition' || change === 'signed-out') && added.accountId === 'created' &&
        added.viewer === 'viewer' && added.householdId === 'home' && added.revision === 0 && added.sessionScope === entry.sessionScope,
    });
    entry.statementDestination.accountCreation.remember({
      originatingRoute: 'import', viewer: 'viewer', householdId: 'home', revision: 0, sessionScope: entry.sessionScope,
      type: 'depository', currency: 'CAD',
    });
    entry.render();
    const screen = entry.render();
    screen('Account name').onChangeText('Travel checking');
    screen('Balance held (CAD)').onChangeText('20.00');
    entry.render()('Add account').onPress();
    const settling = entry.settle();
    await entered.promise;
    if (change !== 'after-confirmation') {
      if (change === 'signed-out') entry.endCurrentSession();
      entry.rotateAccess();
      assert.equal(entry.render()('Add account'), undefined);
    }
    response.resolve({ id: 'created' });
    await settling;
    if (change === 'after-confirmation') entry.rotateAccess();
    assert.equal(entry.render()('Add account'), undefined);
    assert.equal(entry.rpcWrites.length, 1);
    const shouldReturn = change === 'after-confirmation' || change === 'exact-addition';
    if (shouldReturn) assert.ok(entry.render()('Returning to Import…'));
    assert.equal(entry.dismissed, shouldReturn ? 1 : 0, change);
  }
});

for (const platform of ['web', 'ios', 'android']) {
  test(`${platform} keeps each opening balance with its original currency`, () => {
    const entry = accountEntry(platform);
    let screen = entry.render();
    screen('Account name').onChangeText('My cash');
    screen('Balance held (USD)').onChangeText('1032.17');
    entry.render()('SegmentedControl').onChange('reverse');
    entry.defaultCurrency.data = 'EUR';
    screen = entry.render();
    assert.equal(screen('Overdrawn balance (USD)').value, '1032.17');
    assert.equal(screen('ManualCurrencyPicker').household, 'EUR');

    screen('ManualCurrencyPicker').onSelect('CAD');
    screen = entry.render();
    assert.equal(screen('Balance held (CAD)').value, '');
    assert.match(screen('Balance held (CAD)').description, /other currencies are kept/);
    screen('Balance held (CAD)').onChangeText('35,12');
    entry.render()('SegmentedControl').onChange('usual');
    entry.render()('ManualCurrencyPicker').onSelect('USD');
    screen = entry.render();
    assert.equal(screen('Overdrawn balance (USD)').value, '1032.17');
    assert.ok(screen(formatMoney(-103217, { currency: 'USD' })));
    screen('Overdrawn balance (USD)').onSubmitEditing();
    assert.deepEqual(entry.focus, ['visibility']);
    assert.deepEqual(entry.writes, []);
    entry.render()('ManualCurrencyPicker').onSelect('CAD');
    screen = entry.render();
    assert.equal(screen('Balance held (CAD)').value, '35,12');
    screen('ManualCurrencyPicker').onSelect('USD');
    screen = entry.render();
    screen('Add account').onPress();
    assert.equal(entry.writes.length, 1);
    assert.deepEqual(entry.writes.map(({ currency, expectedDefaultCurrency, balanceCents }) =>
      ({ currency, expectedDefaultCurrency, balanceCents })), [{ currency: 'USD', expectedDefaultCurrency: 'EUR', balanceCents: -103217 }]);
  });
}

test('a paused setup offers the correct retry and preserves the opening balance and direction', () => {
  const entry = accountEntry('ios');
  const form = entry.render();
  form('Account name').onChangeText('My cash');
  form('Balance held (USD)').onChangeText('50');
  form('SegmentedControl').onChange('reverse');
  entry.render()('Cash or bank').onPress();
  entry.defaultCurrency.isPaused = true;
  const waitingForCurrency = entry.render();
  assert.equal(waitingForCurrency('Overdrawn balance (USD)').value, '50');
  assert.equal(waitingForCurrency('Add account').disabled, true);
  waitingForCurrency('Add account').onPress();
  assert.deepEqual(entry.writes, []);
  assert.match(waitingForCurrency('ErrorNotice').message, /Reconnect/);
  waitingForCurrency('ErrorNotice').onRetry();
  assert.deepEqual(entry.retries, ['manual-account-currency']);

  entry.defaultCurrency.isPaused = false;
  entry.profile.isPaused = true;
  const waitingForProfile = entry.render();
  assert.equal(entry.options.find(({ queryKey }) => queryKey[0] === 'manual-account-currency').enabled, false);
  waitingForProfile('ErrorNotice').onRetry();
  assert.deepEqual(entry.retries, ['manual-account-currency', 'profile']);
  entry.profile.isPaused = false;
  const ready = entry.render();
  assert.equal(ready('Add account').disabled, false);
  ready('Add account').onPress();
  assert.equal(entry.writes[0].balanceCents, -5000);
});

test('changing between an asset and a debt resets directions while keeping amounts in their currencies', () => {
  const entry = accountEntry('web');
  entry.render()('Balance held (USD)').onChangeText('1032.17');
  entry.render()('Overdrawn balance').onChange('reverse');
  entry.render()('ManualCurrencyPicker').onSelect('CAD');
  entry.render()('Balance held (CAD)').onChangeText('35.12');
  entry.render()('Overdrawn balance').onChange('reverse');
  entry.render()('Credit card').onPress();
  assert.equal(entry.render()('Amount owed (CAD)').value, '35.12');
  entry.render()('ManualCurrencyPicker').onSelect('USD');
  const card = entry.render();
  assert.equal(card('Amount owed (USD)').value, '1032.17');
  assert.ok(card(formatMoney(-103217, { currency: 'USD' })));
  card('Cash or bank').onPress();
  assert.equal(entry.render()('Balance held (USD)').value, '1032.17');
});

test('changing asset types preserves an overdraft in every drafted currency', () => {
  const entry = accountEntry('web');
  entry.render()('Account name').onChangeText('Overdrawn account');
  entry.render()('Balance held (USD)').onChangeText('100');
  entry.render()('Overdrawn balance').onChange('reverse');
  entry.render()('ManualCurrencyPicker').onSelect('CAD');
  entry.render()('Balance held (CAD)').onChangeText('50');
  entry.render()('Overdrawn balance').onChange('reverse');
  entry.render()('Other asset').onPress();
  assert.equal(entry.render()('Overdrawn balance (CAD)').value, '50');
  entry.render()('ManualCurrencyPicker').onSelect('USD');
  const form = entry.render();
  assert.equal(form('Overdrawn balance (USD)').value, '100');
  assert.ok(form(formatMoney(-10000, { currency: 'USD' })));
  form('Add account').onPress();
  assert.equal(entry.writes[0].type, 'other');
  assert.equal(entry.writes[0].isAsset, true);
  assert.equal(entry.writes[0].balanceCents, -10000);
});

test('changing liability types preserves an account credit', () => {
  const entry = accountEntry('web');
  entry.render()('Account name').onChangeText('Overpaid account');
  entry.render()('Credit card').onPress();
  entry.render()('Amount owed (USD)').onChangeText('100');
  entry.render()('Credit balance').onChange('reverse');
  entry.render()('Other debt').onPress();
  const form = entry.render();
  assert.equal(form('Credit balance (USD)').value, '100');
  assert.ok(form(formatMoney(10000, { currency: 'USD' })));
  form('Add account').onPress();
  assert.equal(entry.writes[0].type, 'other');
  assert.equal(entry.writes[0].isAsset, false);
  assert.equal(entry.writes[0].balanceCents, -10000);
});

test('a direction-only draft stays dirty across currencies without becoming a blank balance of zero', () => {
  const entry = accountEntry('web');
  entry.render()('Overdrawn balance').onChange('reverse');
  entry.render()('ManualCurrencyPicker').onSelect('CAD');
  const cad = entry.render();
  assert.equal(cad('Balance held (CAD)').value, '');
  assert.equal(entry.dirty, true);
  cad('ManualCurrencyPicker').onSelect('USD');
  const usd = entry.render();
  assert.equal(usd('Overdrawn balance (USD)').value, '');
  usd('Overdrawn balance (USD)').onSubmitEditing();
  assert.deepEqual(entry.focus, ['Overdrawn balance (USD)']);
  assert.match(entry.render()('Overdrawn balance (USD)').error, /Enter 0 or a positive amount/);
  entry.render()('Balance held').onChange('usual');
  entry.render();
  assert.equal(entry.dirty, false);
  assert.deepEqual(entry.writes, []);
});

test('checking an unconfirmed save reads the exact account and an explicit Add reuses its request', async () => {
  const entry = accountEntry('web');
  const form = entry.render();
  form('Account name').onChangeText('My cash');
  form('Balance held (USD)').onChangeText('1032.17');
  entry.render()('Overdrawn balance').onChange('reverse');
  entry.render()('Overdrawn balance (USD)').onSubmitEditing();
  entry.render()('Family').onChange('family');
  entry.render()('Add account').onPress();
  const first = entry.writes[0];
  assert.deepEqual(first.expectedReaders, ['member']);
  assert.equal(first.visibility, 'family');
  assert.equal(first.balanceCents, -103217);

  await entry.run();
  entry.reject(new Error('Connection lost'));
  const retry = entry.render();
  assert.equal(retry('Account name').editable, false);
  assert.equal(retry('ManualCurrencyPicker').disabled, true);
  assert.equal(retry('Add account'), undefined);
  retry('Check account save').onPress();
  await flushReceiptReads();
  const [{ signal, ...read }] = entry.receiptReads;
  assert.equal(signal.aborted, false);
  assert.deepEqual(read, { table: 'accounts', columns: 'id,name,type,subtype,is_asset,currency,current_balance_cents,visibility', filters: [
    ['household_id', 'home'], ['owner_user_id', 'viewer'], ['is_manual', true], ['deleted_at', 'is', null],
    ['merged_into_account_id', 'is', null], ['type', 'neq', 'real_estate'], ['manual_create_request_id', 'eq', first.requestId],
  ] });
  assert.deepEqual(entry.rpcWrites, [first]);
  assert.deepEqual(entry.writes, [first]);
  entry.defaultCurrency.data = 'EUR';
  const editable = entry.render();
  assert.equal(editable('Overdrawn balance (USD)').value, '1032.17');
  assert.equal(editable('Account name').editable, true);
  editable('Add account').onPress();
  await entry.run();
  assert.deepEqual(entry.rpcWrites, [first, { ...first, expectedDefaultCurrency: 'EUR' }]);
});

test('a committed account is confirmed by its receipt even if setup currency can’t load', async () => {
  const entry = accountEntry('android', { transferSetup: 'from-transfer' });
  const form = entry.render();
  form('Account name').onChangeText('First savings');
  form('Balance held (USD)').onChangeText('0');
  entry.render()('Add account').onPress();
  await entry.run();
  entry.reject(new Error('Connection lost'));
  entry.defaultCurrency.isError = true;
  entry.receipt({ data: { ...createdAccount, id: 'already-added', name: 'First savings', currency: 'USD', subtype: null } });
  entry.render()('Check account save').onPress();
  await flushReceiptReads();
  assert.equal(entry.rpcWrites.length, 1);
  assert.deepEqual(entry.transferConfirmations, [['from-transfer', 'viewer', 'home', 'already-added']]);
  entry.render();
  assert.equal(entry.dismissed, 1);
});

async function interruptAccountSave(storage) {
  const entry = accountEntry('web', { storage });
  const form = entry.render();
  form('Account name').onChangeText('Original savings');
  form('Balance held (USD)').onChangeText('12.34');
  entry.render()('Add account').onPress();
  await entry.run();
  entry.reject(new Error('Connection lost'));
  entry.unmount();
  return entry.rpcWrites[0];
}

test('reopening an interrupted manual save requires a read and an explicit Add with the current form', async () => {
  const storage = recoveryStorage();
  const past = await interruptAccountSave(storage);
  assert.deepEqual([...storage.records.keys()], ['mintea.manual-account-create.viewer.home']);
  const marker = JSON.parse([...storage.records.values()][0]);
  assert.deepEqual(Object.keys(marker).sort(), ['expiresAt', 'requestId']);
  assert.equal(marker.requestId, past.requestId);

  const entry = accountEntry('web', { storage });
  await entry.loadRecovery();
  const form = entry.render();
  assert.equal(form('Account name').value, '');
  assert.equal(form('Balance held (USD)').value, '');
  assert.equal(form('Add account').disabled, true);
  assert.deepEqual(entry.receiptReads, []);
  form('Check account save').onPress();
  await flushReceiptReads();
  assert.deepEqual(entry.rpcWrites, []);
  const editable = entry.render();
  editable('Account name').onChangeText('New savings');
  editable('Balance held (USD)').onChangeText('50');
  entry.render()('Add account').onPress();
  await entry.run();
  assert.deepEqual(entry.rpcWrites, [{ ...past, name: 'New savings', balanceCents: 5000 }]);
});

test('a reopened transfer form confirms a stored receipt without starting a new save or handoff', async () => {
  const storage = recoveryStorage();
  await interruptAccountSave(storage);
  const entry = accountEntry('web', { storage, transferSetup: 'new-transfer' });
  await entry.loadRecovery();
  entry.receipt({ data: { id: 'already-added' } });
  entry.render()('Check account save').onPress();
  await flushReceiptReads();
  const saved = entry.render();
  assert.ok(saved('An account from the earlier request was already added.'));
  assert.deepEqual(entry.rpcWrites, []);
  assert.deepEqual(entry.transferConfirmations, []);
  saved('Done').onPress();
  entry.render();
  assert.equal(entry.dismissed, 1);
  assert.equal(storage.records.size, 0);
});

test('an account check leaves the form after ten seconds even when the server ignores abort', async (t) => {
  const storage = recoveryStorage();
  await interruptAccountSave(storage);
  const entry = accountEntry('web', { storage });
  await entry.loadRecovery();
  let reply;
  entry.receipt(new Promise((resolve) => { reply = resolve; }));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  entry.render()('Check account save').onPress();
  assert.equal(entry.render()('Check account save').loading, true);
  t.mock.timers.tick(10_000);
  await flushReceiptReads();
  assert.equal(entry.receiptReads[0].signal.aborted, true);
  assert.ok(entry.render()('Could not check the earlier account save. Try checking again.'));
  assert.equal(entry.render()('ModalHeader').closeDisabled, false);
  reply({ data: { id: 'too-late' } });
  await flushReceiptReads();
  assert.equal(entry.render()('Done'), undefined);
  assert.deepEqual(entry.rpcWrites, []);
});

test('an account check ignores a receipt after the form loses focus', async () => {
  const storage = recoveryStorage();
  await interruptAccountSave(storage);
  const entry = accountEntry('web', { storage, recordActivity: '1' });
  await entry.loadRecovery();
  let reply;
  entry.receipt(new Promise((resolve) => { reply = resolve; }));
  entry.render()('Check account save').onPress();
  entry.blur();
  reply({ data: { id: 'too-late' } });
  await flushReceiptReads();
  assert.equal(entry.receiptReads[0].signal.aborted, true);
  assert.equal(entry.render()('Done'), undefined);
  assert.deepEqual(entry.creations, []);
  assert.deepEqual(entry.rpcWrites, []);
  assert.equal(storage.records.size, 1);
});

test('a stalled account write releases Close and its late result cannot start a transfer', async (t) => {
  const reply = Promise.withResolvers();
  const storage = recoveryStorage();
  const entry = accountEntry('web', { storage, transferSetup: 'transfer', capture: () => reply.promise });
  const form = entry.render();
  form('Account name').onChangeText('Checking');
  form('Balance held (USD)').onChangeText('0');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  entry.render()('Add account').onPress();
  const settling = entry.settle();
  await flushReceiptReads();
  assert.equal(entry.render()('ModalHeader').closeDisabled, true);
  t.mock.timers.tick(15_000);
  await settling;
  assert.equal(entry.writeSignals[0].aborted, true);
  assert.equal(entry.render()('ModalHeader').closeDisabled, false);
  assert.ok(entry.render()('Check account save'));
  assert.equal(storage.records.size, 1);

  reply.resolve({ id: 'late-write' });
  await flushReceiptReads();
  assert.deepEqual(entry.transferConfirmations, []);
  assert.equal(entry.dismissed, 0);
  entry.receipt({ data: { ...createdAccount, id: 'late-write', subtype: null } });
  entry.render()('Check account save').onPress();
  await flushReceiptReads();
  assert.deepEqual(entry.transferConfirmations, [['transfer', 'viewer', 'home', 'late-write']]);
  assert.equal(entry.rpcWrites.length, 1);
});

test('a hung invalidation cannot keep a confirmed account save open', async (t) => {
  const refresh = Promise.withResolvers();
  const entry = accountEntry('web', { invalidateQueries: () => refresh.promise });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const finishing = completeAccountSetup(entry);
  assert.equal(entry.render()('ModalHeader').closeDisabled, true);
  t.mock.timers.tick(5_000);
  await finishing;
  entry.render();
  assert.equal(entry.dismissed, 1);
  refresh.resolve();
  await flushReceiptReads();
  entry.render();
  assert.equal(entry.dismissed, 1);
});

test('retrying an expired marker keeps its request ID after an explicit check and Add', async (t) => {
  const storage = recoveryStorage();
  const past = await interruptAccountSave(storage);
  const saved = JSON.parse([...storage.records.values()][0]);
  t.mock.timers.enable({ apis: ['Date'], now: saved.expiresAt - 1 });
  const entry = accountEntry('web', { storage });
  await entry.loadRecovery();
  t.mock.timers.tick(2);
  entry.render()('Check account save').onPress();
  await flushReceiptReads();
  const form = entry.render();
  form('Account name').onChangeText('Checking');
  form('Balance held (USD)').onChangeText('12');
  entry.render()('Add account').onPress();
  await entry.run();
  assert.equal(entry.rpcWrites[0].requestId, past.requestId);
  assert.ok(JSON.parse([...storage.records.values()][0]).expiresAt > saved.expiresAt);
});

test('an inactive account after a request conflict can be replaced by a fresh explicit Add', async () => {
  const storage = recoveryStorage();
  let rejectDuplicate = true;
  const entry = accountEntry('web', { storage, capture() {
    if (rejectDuplicate) throw Object.assign(new Error('This request already created an account.'), { code: '23505' });
    return { id: 'new-account' };
  } });
  const form = entry.render();
  form('Account name').onChangeText('Replacement checking');
  form('Balance held (USD)').onChangeText('0');
  entry.render()('Add account').onPress();
  await entry.settle();
  assert.equal(entry.render()('Start a different account'), undefined);
  entry.render()('Check account save').onPress();
  await flushReceiptReads();
  const inactive = entry.render();
  assert.equal(inactive('Add account').disabled, true);
  inactive('Add account').onPress();
  assert.equal(entry.rpcWrites.length, 1);
  inactive('Start a different account').onPress();
  await flushReceiptReads();
  assert.equal(storage.records.size, 0);
  assert.equal(entry.render()('Account name').value, 'Replacement checking');
  rejectDuplicate = false;
  entry.render()('Add account').onPress();
  await entry.settle();
  assert.notEqual(entry.rpcWrites[1].requestId, entry.rpcWrites[0].requestId);
});

test('an active receipt under the same key with different values cannot continue transfer setup', async () => {
  const storage = recoveryStorage();
  const previous = await interruptAccountSave(storage);
  const entry = accountEntry('web', { storage, transferSetup: 'transfer', capture() { throw new Error('Response lost'); } });
  await entry.loadRecovery();
  entry.render()('Check account save').onPress();
  await flushReceiptReads();
  const form = entry.render();
  form('Account name').onChangeText('A different account');
  form('Balance held (USD)').onChangeText('12');
  entry.render()('Add account').onPress();
  await entry.settle();
  assert.equal(entry.rpcWrites[0].requestId, previous.requestId);
  entry.receipt({ data: { ...createdAccount, id: 'previous', name: previous.name, current_balance_cents: previous.balanceCents, subtype: null } });
  entry.render()('Check account save').onPress();
  await flushReceiptReads();
  assert.ok(entry.render()('An account from the earlier request was already added.'));
  assert.deepEqual(entry.transferConfirmations, []);
  assert.equal(entry.rpcWrites.length, 1);
});

test('both account create APIs pass an optional abort signal to the RPC request', async () => {
  const response = { id: 'created' };
  const clientModule = { unwrap: ({ data }) => data };
  const { createManualAccount } = load('../../packages/core/src/db/accounts.ts', {
    '@mintea/core/domain/paymentCardText': paymentCardText,
    './client': clientModule,
    '../domain/manualAccounts': { manualAccountContribution },
  });
  const { createProperty } = load('../../packages/core/src/db/property.ts', {
    './client': clientModule, '@mintea/core/domain/paymentCardText': paymentCardText,
  });
  const calls = [];
  const client = { rpc(name) {
    const called = { name };
    calls.push(called);
    return {
      abortSignal(signal) { called.signal = signal; return this; },
      async single() { return { data: response }; },
    };
  } };
  const { signal } = new AbortController();
  const base = { householdId: 'home', requestId: 'account-creation-test', name: 'Checking' };
  await createManualAccount(client, { ...base, isAsset: true, type: 'depository', currency: 'USD', balanceCents: 0 });
  await createManualAccount(client, { ...base, isAsset: true, type: 'depository', currency: 'USD', balanceCents: 0,
    expectedDefaultCurrency: 'USD' }, signal);
  await createProperty(client, { ...base, addressLine: '123 Example St', city: 'Austin', state: 'TX', postalCode: '78701',
    estimatedValueCents: 1_000, visibility: 'private' }, signal);
  assert.deepEqual(calls, [
    { name: 'create_manual_account' }, { name: 'create_manual_account_in_currency', signal }, { name: 'create_property_account', signal },
  ]);
});

test('a definite first rejection leaves the manual account editable and an offline save does not start', () => {
  const entry = accountEntry('ios');
  const form = entry.render();
  form('Account name').onChangeText('My cash');
  form('Balance held (USD)').onChangeText('10.17');
  entry.render()('Add account').onPress();
  const first = entry.writes[0];
  entry.reject(Object.assign(new Error('Household currency changed'), { code: '22023' }));
  entry.defaultCurrency.data = 'EUR';
  const edit = entry.render();
  assert.equal(edit('Account name').editable, true);
  assert.equal(edit('Balance held (USD)').value, '10.17');
  edit('Account name').onChangeText('My reserve');
  entry.render()('Add account').onPress();
  assert.notEqual(entry.writes[1].requestId, first.requestId);
  assert.equal(entry.writes[1].name, 'My reserve');
  entry.reject(Object.assign(new Error('Account unavailable'), { code: '42501' }));
  entry.disconnect();
  entry.render()('Add account').onPress();
  assert.equal(entry.writes.length, 2);
  assert.match(entry.render()('ErrorNotice').message, /Reconnect before adding/);
});


test('credit limit drafts distinguish clearing from zero, a malformed decimal, or unchanged formatting', () => {
  const review = (original, value) =>
    reviewManualCardLimit(original, value, normalizeOpeningBalance(value, 'fr-FR'));
  assert.deepEqual(review(null, '  '), { dirty: false, invalid: false, limitCents: undefined });
  assert.deepEqual(review(1500, ''), { dirty: true, invalid: false, limitCents: null });
  assert.deepEqual(review(1500, '15.0'), { dirty: false, invalid: false, limitCents: undefined });
  assert.deepEqual(review(null, '15,01'), { dirty: true, invalid: false, limitCents: 1501 });
  for (const value of ['0', '-0.01', '1,234', '.', '90071992547409.92']) {
    assert.deepEqual(review(1500, value), { dirty: true, invalid: true, limitCents: undefined });
  }
  assert.equal(review(null, '90071992547409.91').limitCents, Number.MAX_SAFE_INTEGER);
});

test('the reviewed card RPC transmits a separate nullable limit and a signed balance', async () => {
  const { saveManualCardAccount } = load('../../packages/core/src/db/accounts.ts', {
    '@mintea/core/domain/paymentCardText': paymentCardText,
    './client': { unwrap: (result) => result.data },
    '../domain/manualAccounts': { manualAccountContribution },
  });
  const requests = [];
  const client = { rpc(name, args) {
    requests.push({ name, args });
    return { single: async () => ({ data: { id: 'card' } }) };
  } };
  const account = { id: 'card', updated_at: 'revision', currency: 'CAD' };
  await saveManualCardAccount(client, account, { limitCents: null });
  await saveManualCardAccount(client, account, { limitCents: 200_075, balanceCents: 15_025, name: 'Travel' });
  assert.deepEqual(requests, [
    { name: 'save_manual_card_account', args: {
      p_account_id: 'card', p_expected_updated_at: 'revision', p_expected_currency: 'CAD', p_limit_cents: null,
    } },
    { name: 'save_manual_card_account', args: {
      p_account_id: 'card', p_expected_updated_at: 'revision', p_expected_currency: 'CAD',
      p_limit_cents: 200_075, p_balance_cents: -15_025, p_name: 'Travel',
    } },
  ]);
});

function manualCardEditor(owner = 'viewer', initial = {}, platform = 'ios', siblings = [], familyVisibility,
  { focus, accountRead = {}, initialSnapshot = null, removeManual, balanceTransport = (commit) => commit(),
    balanceDeadline = withRequestDeadline, refreshBarrier, canGoBack = false, readBalance, reportingDate, importAccess,
    familyScope = { familySharingOpen: true } } = {}) {
  let account = {
    id: 'card', household_id: 'home', owner_user_id: owner, visibility: 'family', name: 'Card', type: 'credit', currency: 'CAD',
    updated_at: 'revision', is_manual: true, is_asset: false, current_balance_cents: -1_100, limit_cents: 2_000,
    is_hidden: false, include_in_net_worth: true, ...initial,
  };
  const slots = [];
  const setters = [];
  const effects = [];
  const writes = [];
  const confirmations = [];
  const balanceFocus = [];
  const switchWrites = [];
  const opened = [];
  const exits = [];
  const bankConnectionIntent = createBankConnectionIntent();
  const removalEvents = [];
  const nativeFocusEvents = [];
  const entryFrames = new Map();
  let frameId = 0;
  const heading = {};
  let dismissed = 0;
  const blurListeners = new Set();
  let focused = true;
  let settleSwitch;
  let switchDone;
  let visibilityDone;
  let removalDone;
  let position = 0;
  let exit;
  let balanceFailure;
  const virtual = (type, props) => ({ type, props });
  const noop = () => {};
  const hosts = new Proxy({}, { get: (_, name) => name });
  let currentSession = true;
  const viewer = { session: { user: { id: 'viewer' } }, queryViewer: 'viewer', sessionScope: {},
    isCurrentSession: () => currentSession };
  const client = {};
  const profile = { data: { id: 'viewer', household_id: 'home', timezone: 'UTC' }, isSuccess: true, isFetchedAfterMount: true };
  profile.refetch = async () => profile;
  const roster = { isSuccess: true, isFetchedAfterMount: true, ...accountRead };
  const readAccounts = () => 'data' in roster ? roster.data : [account, ...siblings];
  const today = '2026-12-23';
  const balanceRead = { data: initialSnapshot, isSuccess: true, refetch: async () => balanceRead };
  const accountLabels = load('lib/useAccountDisambiguation.ts', {
    react: { useMemo: (read) => read() },
    '@tanstack/react-query': { useQuery: () => ({}) },
    '@mintea/core': { plaidItemsQuery: noop },
    './accountDisambiguation': accountDisambiguation,
    './auth': { useAuth: () => viewer },
  });
  const modules = {
    react: {
      useState(initialValue) {
        const index = position++;
        if (!(index in slots)) slots[index] = initialValue;
        setters[index] ??= (value) => { slots[index] = typeof value === 'function' ? value(slots[index]) : value; };
        return [slots[index], setters[index]];
      },
      useRef(initialValue) { return slots[position++] ??= { current: initialValue }; },
      useMemo(factory, dependencies) {
        const index = position++;
        const previous = slots[index];
        if (previous && dependencies.every((value, offset) => Object.is(value, previous.dependencies[offset]))) return previous.value;
        const value = factory();
        slots[index] = { dependencies, value };
        return value;
      },
      useEffect: (effect) => effects.push(effect),
      useCallback: (callback) => callback,
      useId: () => 'account-detail',
      useLayoutEffect(effect, dependencies) {
        const index = position++;
        const previous = slots[index];
        if (previous && dependencies?.every((dependency, offset) => Object.is(dependency, previous.dependencies?.[offset]))) return;
        effects.push(() => {
          previous?.cleanup?.();
          slots[index] = { dependencies, cleanup: effect() };
        });
      },
    },
    'react/jsx-runtime': { jsx: virtual, jsxs: virtual, Fragment: 'Fragment' },
    'react-native': { Keyboard: { dismiss: noop }, Platform: { OS: platform },
      AccessibilityInfo: { sendAccessibilityEvent: (...args) => nativeFocusEvents.push(args) },
      Pressable: 'Pressable', ScrollView: 'ScrollView', Text: 'Text', View: 'View' },
    'expo-router': {
      useLocalSearchParams: () => ({ id: 'card', focus }),
      useRoute: () => ({ key: 'account-detail' }),
      useIsFocused: () => focused,
      useRouter: () => ({
        canGoBack: () => canGoBack,
        back() { dismissed++; exits.push('back'); },
        replace(href) { dismissed++; exits.push(href); },
        navigate(href) { opened.push(href); },
      }),
      useNavigation: () => ({ isFocused: () => focused, addListener(event, listener) {
        assert.equal(event, 'blur');
        blurListeners.add(listener);
        return () => blurListeners.delete(listener);
      } }),
    },
    '@expo/vector-icons/Ionicons': { __esModule: true, default: 'Ionicons' },
    '@tanstack/react-query': {
      useQueryClient: () => ({ getQueryData: readAccounts,
        invalidateQueries: async () => { removalEvents.push('invalidate'); await refreshBarrier; } }),
      useQuery: ({ queryKey }) => queryKey[0] === 'profile' ? profile
        : queryKey[0] === 'today-balance' ? balanceRead
        : { ...roster, data: readAccounts(), refetch: async () => ({ data: readAccounts() }) },
      useMutation(options) {
        const index = position++;
        return {
          ...slots[index],
          reset: () => { slots[index] = undefined; },
          async mutateAsync(variables) {
            slots[index] = { variables, isPending: true };
            try {
              const data = await options.mutationFn(variables);
              await options.onSuccess?.(data, variables);
              slots[index] = { variables, data, isSuccess: true };
              return data;
            } catch (error) {
              slots[index] = { variables, error, isError: true };
              throw error;
            }
          },
          mutate(variables) {
            const visibilityWrite = familyVisibility && (Array.isArray(variables) || variables?.accounts);
            const removal = removeManual && variables && typeof variables === 'object' && 'review' in variables;
            if (!variables?.field && !visibilityWrite && !removal) return options.mutationFn(variables);
            slots[index] = { variables, isPending: true };
            options.onMutate?.();
            const done = options.mutationFn(variables).then(async (data) => {
              await options.onSuccess?.(data, variables);
              await options.onSettled?.();
              slots[index] = { variables, data, isSuccess: true };
            }, async (error) => {
              await options.onError?.(error);
              await options.onSettled?.();
              slots[index] = { variables, error, isError: true };
            });
            if (visibilityWrite) visibilityDone = done;
            else if (removal) removalDone = done;
            else switchDone = done;
          },
        };
      },
    },
    '@mintea/core': {
      accountsWithInstitutionsQuery: () => ({ queryKey: ['accounts'] }), profileQuery: () => ({ queryKey: ['profile'] }),
      canReconcileManualAccount: (row, viewerId) => row.type === 'depository' && row.is_asset && row.owner_user_id === viewerId,
      canConfirmManualAccountBalance,
      formatMoney, hasCardLimit, isManualAccountCurrency, manualAccountAmountInput, manualActivityAccounts, needsReconnect, reviewAccountEdits, reviewManualCardLimit,
      BALANCE_REFRESH_UNAVAILABLE_DETAIL, BALANCE_REFRESH_UNAVAILABLE_LABEL,
      PLAID_SETUP_PENDING_DETAIL, PLAID_SETUP_PENDING_LABEL,
      removeReviewedManualAccount: removeManual,
      saveManualCardAccount: (_, basis, patch) => writes.push({ basis, patch }),
      saveManualAccount: (_, basis, patch) => {
        writes.push({ legacy: true, basis, patch });
        if (focus !== 'balance') return;
        if (balanceFailure) throw balanceFailure;
        return balanceTransport(() => {
          account = { ...account, updated_at: 'saved-revision', current_balance_cents: manualAccountContribution(patch.balanceCents, basis.is_asset) };
          balanceRead.data = { balanceCents: account.current_balance_cents, currency: account.currency };
          return account;
        });
      },
      updateAccount: (_, id, patch, expectedUpdatedAt) => {
        switchWrites.push({ id, patch, expectedUpdatedAt });
        return new Promise((resolve, reject) => { settleSwitch = { resolve, reject }; });
      },
    },
    '../../components/Switch': hosts,
    '../../components/AccountSummary': hosts,
    '../../components/accounts/ConfirmManualBalance': hosts,
    '../../components/ManualRemovalDialog': hosts,
    '../../components/RequireAuth': hosts,
    '../../components/ui': hosts,
    '../../components/PlaidLink': hosts,
    '../../components/PropertyCard': hosts,
    '../../components/settings/DisconnectBank': hosts,
    '../../components/family/FamilyVisibility': hosts,
    '../../components/useDraftExit': { useDraftExit: (options) => {
      exit = options;
      return { close: options.dismiss, confirmReset: (reset) => reset() };
    } },
    '../../lib/accountAccessBoundary': {
      useAccountAccess: () => importAccess ?? (removeManual ? { managed: true, revision: 4, status: 'ready',
        monitor: { verifyAfterReturn: () => removalEvents.push('verify') } } : undefined),
      useAccountFormReceipt: () => ({ completed: false, finish: () => removalEvents.push('finish') }),
    },
    '../../lib/accountDisambiguation': accountDisambiguation,
    '../../lib/bankConnectionNavigation': { bankConnectionIntent, bankConnectionsHref },
    '../../lib/csvImportChecklist': { csvImportDestinationIdentity },
    '../../lib/useAccountDisambiguation': accountLabels,
    '../../lib/auth': { useAuth: () => viewer, useClient: () => client },
    '../../lib/routeModal': { useRememberRemovedAccountFocus: () => (receipt) => removalEvents.push(receipt),
      useRouteModal: () => (href) => opened.push(href) },
    '../../lib/manualAccountEntry': { normalizeOpeningBalance },
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
  };
  modules['../../lib/useDismiss'] = load('lib/useDismiss.ts', { ...modules, './auth': { useOptionalAuth: () => viewer } });
  modules['../../lib/useEvidenceFocus'] = load('lib/useEvidenceFocus.ts', modules);
  if (focus === 'balance') {
    modules['../../components/accounts/ConfirmManualBalance'] = load('components/accounts/ConfirmManualBalance.tsx', {
      ...modules,
      '../ui': hosts,
      '../../lib/useReportingDate': { useReportingDate: () => today },
      '../../lib/requestDeadline': { withRequestDeadline: balanceDeadline },
      '../../lib/useInlineFocus': { useInlineFocus: () => ({
        captureOrigin: () => null, request: (name) => balanceFocus.push(name), target: noop,
      }) },
      '@mintea/core': {
        ...modules['@mintea/core'], formatExactMoney, formatFullDate: (date) => date, manualAccountContribution,
        accountBalanceHistoryKey: ['account-balance-history'], historicalCurrencyBalancesKey: ['historical-balances'],
        cardUsageBalancesKey: ['accounts', 'card-usage'], syncedSavingsGoalsKey: () => ['accounts', 'synced-savings-goals'],
        currentManualBalanceQuery: () => ({ queryKey: ['today-balance'] }),
        readCurrentManualBalance: async (_, reviewed, date, signal) =>
          readBalance ? readBalance({ reviewed, date, signal, data: balanceRead.data }) : balanceRead.data,
        tryToIsoDateInTimeZone: () => reportingDate?.() ?? today,
        async confirmManualAccountBalance(_, reviewed, date, snapshot) {
          confirmations.push({ reviewed, date, snapshot });
          if (balanceFailure) throw balanceFailure;
          return balanceTransport(() => {
            balanceRead.data = { balanceCents: reviewed.current_balance_cents, currency: reviewed.currency };
            return { confirmed_on: today };
          });
        },
      },
    });
  }
  if (familyVisibility) {
    const { AccountVisibilityReview } = load('components/family/FamilyVisibility.tsx', {
      ...modules,
      '../../lib/familyLaunchScope': familyScope,
      '@mintea/core': { reportCurrencyCode: (currency) => currency, ...familyVisibility },
      '../SceneModal': hosts,
      '../DialogFocusReturn': hosts,
      '../ui': hosts,
    });
    modules['../../components/family/FamilyVisibility'] = { AccountVisibilityReview };
  }
  const { default: Route } = load('app/account/[id].tsx', modules, focus ? {
    requestAnimationFrame(callback) { entryFrames.set(++frameId, callback); return frameId; },
    cancelAnimationFrame(id) { entryFrames.delete(id); },
  } : {});
  function render() {
    position = 0;
    const nodes = [];
    function visit(node) {
      if (Array.isArray(node)) return node.forEach(visit);
      if (!node?.props) return;
      if (typeof node.type === 'function') return visit(node.type(node.props));
      if (focus && node.type === 'ModalHeader' && node.props.titleRef) node.props.titleRef.current = heading;
      nodes.push(node);
      visit(node.props.children);
      visit(node.props.right);
    }
    visit(Route());
    effects.splice(0).forEach((effect) => effect());
    const matching = (label) => ({ type, props }) => [type, props.label, props.accessibilityLabel, props.children, props.message].includes(label);
    const find = (label) => nodes.find(matching(label))?.props;
    find.count = (label) => nodes.filter(matching(label)).length;
    return find;
  }
  render();
  return {
    render, writes, confirmations, balanceFocus, switchWrites, opened, exits, roster, profile, viewer, nativeFocusEvents, heading, removalEvents,
    bankConnectionIntent,
    get removalDone() { return removalDone; },
    get dismissed() { return dismissed; }, get exit() { return exit; },
    paintEntry() {
      for (const [id, callback] of entryFrames) { entryFrames.delete(id); callback(); }
    },
    get visibilityDone() { return visibilityDone; },
    setFocused(next) {
      focused = next;
      if (!next) for (const listener of blurListeners) listener();
      return render();
    },
    refreshAccount(patch) { account = { ...account, ...patch }; },
    retireSession() { currentSession = false; },
    failBalance(error) { balanceFailure = error; },
    finishSwitch(revision, latest) {
      const updated = { ...account, ...switchWrites.at(-1).patch, updated_at: revision };
      account = { ...updated, ...latest };
      settleSwitch.resolve(updated);
      return switchDone;
    },
    failSwitch(message) {
      settleSwitch.reject(new Error(message));
      return switchDone;
    },
  };
}

test('owned manual bank and card details open Import with a verified in-memory destination', () => {
  for (const type of ['depository', 'credit']) {
    const statementDestination = createStatementDestinationSetup();
    let accessRevision = 4;
    const editor = manualCardEditor('viewer', { type, is_asset: type === 'depository' }, 'web', [], undefined, { importAccess: {
      managed: true, revision: 4, statementDestination, monitor: { getSnapshot: () => ({ status: 'ready', revision: accessRevision }) },
    } });
    const shortcut = editor.render()('Import statements');
    assert.equal(shortcut.disabled, false);
    shortcut.onPress();
    assert.deepEqual(editor.opened, ['/import']);
    const suggestion = statementDestination.take('account-detail', 'viewer', 'home', 4, editor.viewer.sessionScope);
    assert.equal(suggestion?.accountId, 'card');
    assert.equal(JSON.parse(suggestion.destinationIdentity)[5], type);

    accessRevision++;
    shortcut.onPress();
    assert.deepEqual(editor.opened, ['/import', '/import']);
    assert.equal(statementDestination.take('account-detail', 'viewer', 'home', 4, editor.viewer.sessionScope), undefined);
    editor.retireSession();
    shortcut.onPress();
    assert.equal(editor.opened.length, 2);
  }

  for (const [owner, initial] of [
    ['someone-else', {}], ['viewer', { is_hidden: true }], ['viewer', { type: 'investment' }],
    ['viewer', { deleted_at: '2026-12-23' }], ['viewer', { merged_into_account_id: 'merged' }],
    ['viewer', { currency: 'JPY' }], ['viewer', { is_manual: false }],
  ]) {
    assert.equal(manualCardEditor(owner, initial, 'web').render()('Import statements'), undefined);
  }
});

test('account details send an unsupported connection to import and keep sign-in recovery for other errors', () => {
  const { attachInstitutions } = load('../../packages/core/src/db/accounts.ts', {
    '../domain/connectionHealth': { isBalanceRefreshUnsupported, isPlaidSetupPending, isUnsupportedBankConnection },
  });
  const account = { is_manual: false, plaid_item_id: 'private-bank' };
  const connection = { id: account.plaid_item_id, plaid_environment: 'sandbox', status: 'error', error_code: 'ITEM_NOT_SUPPORTED' };
  const [unsupported] = attachInstitutions([account], [connection]);
  assert.equal(unsupported.institution.unsupported, true);
  assert.equal(Object.hasOwn(unsupported.institution, 'errorCode'), false);

  const statementDestination = createStatementDestinationSetup();
  const editor = manualCardEditor('viewer', unsupported, 'web', [], undefined, { importAccess: {
    managed: true, revision: 4, statementDestination, monitor: { getSnapshot: () => ({ status: 'ready', revision: 4 }) },
  } });
  const view = editor.render();
  assert.ok(view('Choose the matching existing account and review the transactions before importing.'));
  assert.equal(view('Reconnect'), undefined);
  view('Import statements').onPress({ currentTarget: {} });
  assert.deepEqual(editor.opened, ['/import']);
  const suggestion = statementDestination.take('account-detail', 'viewer', 'home', 4, editor.viewer.sessionScope);
  assert.equal(suggestion?.accountId, 'card');
  assert.equal(suggestion?.originatingRoute, 'account-detail');
  assert.equal(statementDestination.take('account-detail', 'viewer', 'home', 4, editor.viewer.sessionScope), undefined);
  editor.retireSession();
  view('Import statements').onPress({ currentTarget: {} });
  assert.deepEqual(editor.opened, ['/import']);
  assert.equal(manualCardEditor('viewer', { ...unsupported, is_hidden: true }).render()('Import statements'), undefined);

  const [authError] = attachInstitutions([account], [{ ...connection, error_code: 'ITEM_LOGIN_REQUIRED', status: 'login_required' }]);
  const ownerView = manualCardEditor('viewer', authError).render();
  assert.equal(ownerView('Import statements'), undefined);
  assert.equal(ownerView('Reconnect').itemId, account.plaid_item_id);

  const [paused] = attachInstitutions([account], [{ ...connection, plaid_environment: 'production',
    error_code: 'ITEM_LOGIN_REQUIRED', status: 'login_required' }]);
  const pausedEditor = manualCardEditor('viewer', paused, 'web', [], undefined, { importAccess: {
    managed: true, status: 'ready', revision: 4, statementDestination, monitor: { getSnapshot: () => ({ status: 'ready', revision: 4 }) },
  } });
  const pausedView = pausedEditor.render();
  assert.equal(pausedView('Reconnect'), undefined);
  assert.ok(pausedView('Reconnecting live banks is paused. You can still import a statement.'));
  pausedView('Import statements').onPress({ currentTarget: {} });
  pausedView('Review bank connection').onPress();
  assert.deepEqual(pausedEditor.opened, ['/import', bankConnectionsHref]);

  const [limited] = attachInstitutions([account], [{ ...connection, error_code: 'BALANCE_REFRESH_UNSUPPORTED' }]);
  assert.equal(limited.institution.unsupported, false);
  assert.equal(limited.institution.balanceRefreshUnsupported, true);
  assert.equal(Object.hasOwn(limited.institution, 'errorCode'), false);
  const limitedEditor = manualCardEditor('viewer', limited);
  const limitedView = limitedEditor.render();
  assert.ok(limitedView(BALANCE_REFRESH_UNAVAILABLE_LABEL));
  assert.ok(limitedView(BALANCE_REFRESH_UNAVAILABLE_DETAIL));
  assert.equal(limitedView('Import statements'), undefined);
  assert.equal(limitedView('Reconnect'), undefined);
  limitedView('Review bank connection').onPress();
  assert.deepEqual(limitedEditor.opened, [bankConnectionsHref]);
  const bank = limitedEditor.bankConnectionIntent.read('viewer');
  assert.deepEqual([bank.userId, bank.householdId, bank.itemId], ['viewer', 'home', account.plaid_item_id]);
  assert.equal(limitedEditor.bankConnectionIntent.read('other-owner'), undefined);
  limitedEditor.bankConnectionIntent.clear();
  limitedEditor.retireSession();
  limitedView('Review bank connection').onPress();
  assert.deepEqual(limitedEditor.opened, [bankConnectionsHref]);
  assert.equal(limitedEditor.bankConnectionIntent.read('viewer'), undefined);

  const [pending] = attachInstitutions([account], [{ ...connection, error_code: 'INITIAL_SETUP_PENDING' }]);
  assert.equal(pending.institution.setupPending, true);
  const pendingView = manualCardEditor('viewer', pending).render();
  assert.ok(pendingView(PLAID_SETUP_PENDING_LABEL));
  assert.ok(pendingView(PLAID_SETUP_PENDING_DETAIL));
  assert.ok(pendingView('Review bank connection'));
  assert.equal(pendingView('Reconnect'), undefined);

  const [redacted] = attachInstitutions([account], [{ ...connection, error_code: null }]);
  const familyView = manualCardEditor('other-owner', redacted).render();
  assert.ok(familyView('Only the connection owner can manage it.'));
  assert.equal(familyView(BALANCE_REFRESH_UNAVAILABLE_DETAIL), undefined);
  assert.equal(familyView(PLAID_SETUP_PENDING_DETAIL), undefined);
  assert.equal(familyView('Import statements'), undefined);
  assert.equal(familyView('Reconnect'), undefined);
  assert.equal(familyView('Review bank connection'), undefined);
});

test('reconnect offers statement import only for the verified account and rechecks it on press', () => {
  for (const [platform, type] of [['web', 'depository'], ['ios', 'credit'], ['android', 'depository']]) {
    const statementDestination = createStatementDestinationSetup();
    let revision = 4;
    const importAccess = { managed: true, status: 'ready', revision: 4, statementDestination,
      monitor: { getSnapshot: () => ({ status: 'ready', revision }) } };
    const account = { type, is_asset: type === 'depository', is_manual: false, plaid_item_id: 'saved-bank',
      institution: { environment: 'sandbox', status: 'login_required' } };
    const editor = manualCardEditor('viewer', account, platform, [], undefined, { importAccess });
    const reconnect = editor.render()('Reconnect');
    assert.equal(reconnect.itemId, 'saved-bank');
    reconnect.onImportStatement({});
    assert.deepEqual(editor.opened, ['/import']);
    const suggestion = statementDestination.take('account-detail', 'viewer', 'home', 4, editor.viewer.sessionScope);
    assert.equal(suggestion?.accountId, 'card');
    assert.equal(JSON.parse(suggestion.destinationIdentity)[5], type);

    editor.setFocused(false);
    reconnect.onImportStatement({});
    editor.setFocused(true);
    revision++;
    reconnect.onImportStatement({});
    revision--;
    editor.refreshAccount({ plaid_item_id: 'replacement-bank' });
    reconnect.onImportStatement({});
    editor.refreshAccount({ plaid_item_id: 'saved-bank', is_hidden: true });
    reconnect.onImportStatement({});
    editor.refreshAccount({ is_hidden: false, is_manual: true });
    reconnect.onImportStatement({});
    assert.deepEqual(editor.opened, ['/import']);
    assert.equal(statementDestination.take('account-detail', 'viewer', 'home', 4, editor.viewer.sessionScope), undefined);

    for (const unsupported of [{ type: 'investment' }, { currency: 'JPY' }, { is_manual: true }, { is_hidden: true }]) {
      assert.equal(manualCardEditor('viewer', { ...account, ...unsupported }, platform, [], undefined, { importAccess })
        .render()('Reconnect')?.onImportStatement, undefined);
    }
    assert.equal(manualCardEditor('another-member', account, platform, [], undefined, { importAccess }).render()('Reconnect'), undefined);
    assert.equal(manualCardEditor('viewer', account, platform).render()('Reconnect')?.onImportStatement, undefined);
    assert.equal(manualCardEditor('viewer', account, platform, [], undefined, { importAccess, accountRead: { isFetching: true } })
      .render()('Reconnect')?.onImportStatement, undefined);
  }
});

test('account details can close while loading or offline, with or without navigation history', () => {
  for (const platform of ['ios', 'android', 'web']) {
    for (const isPaused of [false, true]) {
      for (const canGoBack of [false, true]) {
        const editor = manualCardEditor('viewer', {}, platform, [], undefined, {
          accountRead: {
            data: undefined, isSuccess: false, isFetchedAfterMount: false,
            isPending: true, isFetching: !isPaused, isPaused,
          },
          canGoBack,
        });
        const view = editor.render();
        assert.equal(view('Loading')?.label, isPaused ? undefined : 'Loading account details…');
        assert.equal(view('ErrorNotice')?.message, isPaused ? 'Reconnect to load this account.' : undefined);
        assert.equal(view('AccountSummary'), undefined);
        const header = view('ModalHeader');
        assert.equal(header.title, 'Account details');
        assert.equal(header.closeDisabled, false);
        header.onClose();
        assert.deepEqual(editor.exits, [canGoBack ? 'back' : '/(tabs)/accounts']);
        assert.deepEqual(editor.writes, []);
      }
    }
  }
});

test('native account detail restores its opening shortcut or heading when a child closes', (t) => {
  const frames = new Map();
  let frameId = 0;
  Object.assign(globalThis, {
    requestAnimationFrame(callback) { frames.set(++frameId, callback); return frameId; },
    cancelAnimationFrame(id) { frames.delete(id); },
  });
  t.after(() => {
    delete globalThis.requestAnimationFrame;
    delete globalThis.cancelAnimationFrame;
  });
  const paint = () => {
    for (const [id, callback] of frames) {
      frames.delete(id);
      callback();
    }
  };

  for (const platform of ['ios', 'android', 'web']) {
    for (const [label, route, initial] of [
      ['Activity', 'activity/[id]', {}],
      ['History', 'history', {}],
      ['Reconcile', 'reconcile', { type: 'depository', is_asset: true }],
      ['Statements', 'statement', {}],
    ]) {
      const editor = manualCardEditor('viewer', initial, platform);
      const shortcut = editor.render()(label);
      shortcut.ref.current = {};
      shortcut.onPress();
      const destination = route === 'import' ? '/import' : { pathname: `/account/${route}`, params: { id: 'card' } };
      assert.deepEqual(editor.opened, [destination]);
      paint();
      assert.deepEqual(editor.nativeFocusEvents, []);
      editor.setFocused(false);
      paint();
      assert.deepEqual(editor.nativeFocusEvents, []);

      const remounted = {};
      editor.setFocused(true)(label).ref.current = remounted;
      paint();
      const expected = platform === 'web' ? [] : [[remounted, 'focus']];
      assert.deepEqual(editor.nativeFocusEvents, expected, `${platform} ${label}`);
      if (platform !== 'web') assert.equal(editor.nativeFocusEvents[0][0], remounted);
      editor.setFocused(false);
      editor.setFocused(true);
      paint();
      assert.deepEqual(editor.nativeFocusEvents, expected);
    }
  }

  const editor = manualCardEditor();
  const history = editor.render()('History');
  history.ref.current = {};
  history.onPress();
  editor.setFocused(false);
  editor.refreshAccount({ id: 'no-longer-available' });
  history.ref.current = null;
  const find = editor.setFocused(true);
  assert.equal(find('History'), undefined);
  const heading = {};
  find('ModalHeader').titleRef.current = heading;
  paint();
  assert.equal(editor.nativeFocusEvents.length, 1);
  assert.equal(editor.nativeFocusEvents[0][0], heading);
});

test('account detail and removal identify a duplicate without qualifying the editable name', () => {
  const duplicate = { id: 'twin', household_id: 'home', owner_user_id: 'viewer', name: 'Card',
    type: 'credit', currency: 'CAD', is_manual: true };
  const editor = manualCardEditor('viewer', {}, 'ios', [duplicate]);
  let find = editor.render();
  assert.equal(find('AccountSummary').accountLabel, 'Card · Account 1');
  assert.equal(find('Name').value, 'Card');
  assert.equal(find('ModalHeader').action.disabled, true);
  find('Remove account').onPress();
  assert.equal(editor.render()('ManualRemovalDialog').accountLabel, 'Card · Account 1');

  editor.roster.isFetching = true;
  assert.equal(editor.render()('ManualRemovalDialog').accountLabel, 'Card');
  editor.roster.isFetching = false;
  editor.profile.data = { id: 'viewer', household_id: 'different-home' };
  assert.equal(editor.render()('AccountSummary').accountLabel, 'Card');
  editor.profile.data = { id: 'viewer', household_id: 'home' };
  editor.viewer.queryViewer = 'different-viewer';
  assert.equal(editor.render()('AccountSummary').accountLabel, 'Card');

  const linked = { is_manual: false, plaid_item_id: 'bank' };
  const connected = manualCardEditor('viewer', linked, 'ios', [{ ...duplicate, ...linked, plaid_item_id: 'other-bank' }]);
  connected.render()('Disconnect bank').onPress();
  assert.equal(connected.render()('DisconnectBank').lastAccountLabel, 'Card · Account 1');
});

test('removing the last manual account hands off fresh web focus only after a successful write', async () => {
  for (const outcome of ['saved', 'failed', 'multiple accounts', 'native']) {
    const siblings = outcome === 'multiple accounts' ? [{ id: 'other', name: 'Other', household_id: 'home',
      owner_user_id: 'viewer', type: 'depository', currency: 'CAD', is_manual: true }] : [];
    const platform = outcome === 'native' ? 'ios' : 'web';
    const editor = manualCardEditor('viewer', {}, platform, siblings, undefined, {
      async removeManual(_, accountId, review) {
        assert.equal(accountId, 'card');
        assert.equal(review.account_updated_at, 'revision');
        if (outcome === 'failed') throw new Error('Removal failed');
      },
    });
    editor.render()('Remove account').onPress();
    editor.render()('ManualRemovalDialog').onRemove({ account_updated_at: 'revision' });
    assert.deepEqual(editor.removalEvents, []);
    await editor.removalDone;
    const receipt = { accountId: 'card', viewer: 'viewer', householdId: 'home', revision: 4, sessionScope: editor.viewer.sessionScope };
    assert.deepEqual(editor.removalEvents, outcome === 'saved' ? [receipt, 'finish', 'invalidate', 'verify']
      : outcome === 'failed' ? [] : ['finish', 'invalidate'], outcome);
  }
});

test('account details open activity recording for the exact eligible account and protect account edits', () => {
  const editor = manualCardEditor('other-owner', { is_manual: false, plaid_item_id: 'bank' });
  const action = 'Record activity';
  const find = editor.render();
  assert.equal(find(action).disabled, false);
  find(action).onPress();
  assert.deepEqual(editor.opened, [{ pathname: '/transaction/new', params: { accountId: 'card' } }]);

  find('Name').onChangeText('Unsaved name');
  const dirtyAction = editor.render()(action);
  assert.equal(dirtyAction.disabled, true);
  dirtyAction.onPress();
  assert.equal(editor.opened.length, 1);

  for (const unavailable of [
    { is_hidden: true }, { type: 'real_estate' }, { currency: 'JPY' },
    { deleted_at: 'removed' }, { merged_into_account_id: 'surviving-account' }, { visibility: 'private' },
  ]) {
    assert.equal(manualCardEditor('other-owner', unavailable).render()(action), undefined);
  }
});

test('the owner’s credit-limit field saves together with a balance and other viewers retain the legacy editor', () => {
  const own = manualCardEditor();
  let find = own.render();
  const limit = 'Credit limit (CAD)';
  const balance = 'Amount owed or credit (CAD)';
  assert.equal(find(limit).value, '20.00');
  find(limit).onChangeText('1.234');
  find = own.render();
  assert.match(find(limit).error, /positive amount/);
  assert.equal(find('ModalHeader').action.disabled, true);
  assert.equal(own.exit.dirty, true);
  find(limit).onChangeText('45,25');
  find(balance).onChangeText('18,19');
  find('Name').onChangeText('Travel');
  find = own.render();
  assert.equal(find('ModalHeader').action.disabled, false);
  find('ModalHeader').action.onPress();
  assert.deepEqual(own.writes, [{
    basis: { id: 'card', updated_at: 'revision', currency: 'CAD', is_asset: false },
    patch: { name: 'Travel', limitCents: 4525, balanceCents: 1819 },
  }]);

  const member = manualCardEditor('another-owner');
  find = member.render();
  assert.equal(find(limit), undefined);
  find(balance).onChangeText('5,00');
  member.render()('ModalHeader').action.onPress();
  assert.deepEqual(member.writes.map(({ legacy, patch }) => ({ legacy, patch })), [{ legacy: true, patch: { balanceCents: 500 } }]);
  assert.equal(manualCardEditor('viewer', { is_manual: false, plaid_item_id: 'bank' }).render()(limit), undefined);
});

test('a clean manual cash or card account offers confirmation independently of account edits', () => {
  const cash = { type: 'depository', is_asset: true, current_balance_cents: 271300 };
  const editor = manualCardEditor('viewer', cash);
  const clean = editor.render();
  assert.equal(clean('ModalHeader').action.disabled, true);
  assert.equal(clean('ConfirmManualBalance').disabled, false);
  clean('Current balance (CAD)').onChangeText('2714');
  assert.equal(editor.render()('ConfirmManualBalance').disabled, true);
  assert.equal(manualCardEditor('other-owner', cash).render()('ConfirmManualBalance'), undefined);
  for (const blocked of [{ plaid_item_id: 'bank' }, { plaid_account_id: 'bank-account' }, { is_hidden: true }]) {
    assert.equal(manualCardEditor('viewer', { ...cash, ...blocked }).render()('ConfirmManualBalance'), undefined);
  }
  const card = { type: 'credit', is_asset: false, current_balance_cents: -1500 };
  const cardEditor = manualCardEditor('viewer', card);
  const cardControls = cardEditor.render();
  assert.equal(cardControls('ConfirmManualBalance').disabled, false);
  cardControls('Credit limit (CAD)').onChangeText('1000');
  assert.equal(cardEditor.render()('ConfirmManualBalance').disabled, true);
  assert.equal(manualCardEditor('other-owner', card).render()('ConfirmManualBalance'), undefined);
  assert.equal(manualCardEditor('viewer', { ...card, currency: 'JPY' }).render()('ConfirmManualBalance'), undefined);
});

test('the balance shortcut waits for a fresh read and records an unchanged balance once', async () => {
  const cash = { type: 'depository', is_asset: true, current_balance_cents: 271300 };
  const editor = manualCardEditor('viewer', cash, 'ios', [], undefined, {
    focus: 'balance', accountRead: { isFetchedAfterMount: false, isFetching: true },
  });
  const loading = editor.render();
  assert.equal(loading('Loading').label, 'Loading account details…');
  assert.equal(loading('Record today’s balance'), undefined);
  assert.deepEqual(editor.writes, []);

  Object.assign(editor.roster, { isPaused: true, isFetching: false });
  const paused = editor.render();
  assert.match(paused('ErrorNotice').message, /Reconnect to review this balance/);
  assert.equal(paused('Record today’s balance').disabled, true);
  assert.equal(paused('Current balance (CAD)').editable, false);

  Object.assign(editor.roster, { isFetchedAfterMount: true, isFetching: false, isPaused: false });
  const ready = editor.render();
  assert.equal(ready('ModalHeader').title, 'Update balance');
  assert.equal(ready('ModalHeader').action, undefined);
  assert.equal(ready('AccountSummary'), undefined);
  assert.equal(ready('Name'), undefined);
  assert.equal(ready.count('Record today’s balance'), 1);
  assert.equal(ready('Save balance change'), undefined);
  editor.paintEntry();
  assert.deepEqual(editor.nativeFocusEvents.at(-1), [editor.heading, 'focus']);
  ready('Current balance (CAD)').onChangeText('2713.0');
  const record = editor.render()('Record today’s balance');
  assert.equal(record.disabled, false);
  record.onPress();
  record.onPress();
  await flushReceiptReads();
  record.onPress();
  assert.equal(editor.confirmations.length, 1);
  assert.equal(editor.confirmations[0].reviewed.updated_at, 'revision');
  assert.equal(editor.confirmations[0].snapshot, null);
  const saved = editor.render();
  assert.ok(saved('Balance recorded for 2026-12-23.'));
  assert.equal(saved('Record today’s balance'), undefined);
  assert.equal(saved('Current balance (CAD)'), undefined);
  assert.equal(saved('Done').disabled, false);
  assert.equal(editor.exit.dirty, false);
  assert.deepEqual(editor.balanceFocus, ['done']);
  saved('Done').onPress();
  assert.equal(editor.dismissed, 1);
  assert.deepEqual(editor.writes, []);
});

test('the balance shortcut names the exact account, saves a changed amount once and waits for Done', async () => {
  const duplicate = { id: 'twin', household_id: 'home', owner_user_id: 'viewer', name: 'Card', type: 'credit', currency: 'CAD', is_manual: true };
  const editor = manualCardEditor('viewer', {}, 'ios', [duplicate], undefined, {
    focus: 'balance', initialSnapshot: { balanceCents: -1100, currency: 'CAD' },
  });
  const clean = editor.render();
  assert.equal(clean('Card · Account 1').accessibilityRole, 'header');
  assert.ok(clean('Balance confirmed for 2026-12-23.'));
  assert.equal(clean('Done').disabled, false);
  assert.deepEqual(editor.writes, []);
  const field = 'Amount owed or credit (CAD)';
  clean(field).onChangeText('12.345');
  const invalid = editor.render();
  assert.equal(invalid('Save balance change').disabled, true);
  assert.equal(invalid('Record today’s balance'), undefined);
  invalid(field).onSubmitEditing();
  assert.deepEqual(editor.writes, []);
  assert.deepEqual(editor.confirmations, []);

  invalid(field).onChangeText('0');
  const edited = editor.render();
  assert.equal(edited('Record today’s balance'), undefined);
  assert.equal(edited('Credit limit (CAD)'), undefined);
  assert.equal(edited.count('Save balance change'), 1);
  assert.equal(edited('Save balance change').disabled, false);
  assert.equal(editor.exit.dirty, true);
  edited(field).onSubmitEditing();
  edited('Save balance change').onPress();
  await flushReceiptReads();
  edited('Save balance change').onPress();
  const saved = editor.render();
  assert.ok(saved('Balance updated to CA$0.00.'));
  assert.equal(saved('Save balance change'), undefined);
  assert.equal(saved('Done').disabled, false);
  assert.equal(editor.dismissed, 0);
  assert.equal(editor.exit.dirty, false);
  saved('Done').onPress();
  assert.equal(editor.dismissed, 1);
  assert.equal(editor.writes.length, 1);
  assert.equal(editor.writes[0].basis.id, 'card');
  assert.equal(editor.writes[0].basis.updated_at, 'revision');
  assert.deepEqual(editor.writes[0].patch, { balanceCents: 0 });
  assert.deepEqual(editor.confirmations, []);
});

test('the balance shortcut rejects invalid account access and stale revisions', async () => {
  const cash = { type: 'depository', is_asset: true, current_balance_cents: 271300 };
  const editor = manualCardEditor('viewer', cash, 'ios', [], undefined, { focus: 'balance' });
  editor.render()('Current balance (CAD)').onChangeText('17.50');
  editor.refreshAccount({ updated_at: 'new-revision', current_balance_cents: 300000 });
  const stale = editor.render();
  assert.equal(stale('Save balance change').disabled, true);
  assert.equal(stale('ModalHeader').action, undefined);
  assert.match(stale('ErrorNotice').message, /changed while you were editing/);
  stale('Save balance change').onPress();
  assert.deepEqual(editor.writes, []);

  const raced = manualCardEditor('viewer', cash, 'ios', [], undefined, { focus: 'balance' });
  raced.render()('Current balance (CAD)').onChangeText('17.50');
  raced.failBalance(Object.assign(new Error('The account changed. Review its latest balance.'), { code: '40001' }));
  raced.render()('Save balance change').onPress();
  await flushReceiptReads();
  const rejected = raced.render();
  assert.equal(rejected('Done'), undefined);
  assert.equal(rejected('Save balance change'), undefined);
  assert.match(rejected('ErrorNotice').message, /account changed/i);
  assert.equal(raced.writes.length, 1);
  assert.deepEqual(raced.confirmations, []);
  assert.equal(raced.exit.dirty, true);
  for (const [owner, row] of [['other-owner', cash], ['viewer', { ...cash, is_hidden: true }],
    ['viewer', { ...cash, plaid_item_id: 'bank' }]]) {
    const denied = manualCardEditor(owner, row, 'ios', [], undefined, { focus: 'balance' }).render();
    assert.equal(denied('Record today’s balance'), undefined);
    assert.equal(denied('Current balance (CAD)'), undefined);
    assert.match(denied('ErrorNotice').message, /confirmation is unavailable/);
  }
});

test('a stalled balance save unlocks Close and checks the committed balance without another write', async () => {
  for (const changed of [false, true]) {
    const deadlines = [];
    let deliver;
    const editor = manualCardEditor('viewer', {}, 'ios', [], undefined, {
      focus: 'balance',
      balanceTransport(commit) {
        const result = commit();
        return new Promise((resolve) => { deliver = () => resolve(result); });
      },
      balanceDeadline(run, message, milliseconds, controller) {
        deadlines.push(controller);
        return withRequestDeadline(run, message, milliseconds, controller);
      },
      refreshBarrier: new Promise(() => {}),
    });
    if (changed) editor.render()('Amount owed or credit (CAD)').onChangeText('15.25');
    const action = changed ? 'Save balance change' : 'Record today’s balance';
    const form = editor.render();
    form(action).onPress();
    assert.equal(editor.render()('ModalHeader').closeDisabled, true);
    deadlines[0].abort();
    await flushReceiptReads();
    form(action).onPress();
    assert.equal(editor.writes.length + editor.confirmations.length, 1);

    const waiting = editor.render();
    assert.equal(waiting('ModalHeader').closeDisabled, false);
    assert.equal(waiting(action), undefined);
    assert.equal(waiting('Done'), undefined);
    const check = waiting('Check saved balance');
    assert.ok(check);
    check.onPress();
    check.onPress();
    await flushReceiptReads();
    assert.equal(deadlines.length, 2);

    const checked = editor.render();
    assert.ok(checked(changed ? 'Balance updated to CA$15.25 owed.' : 'Balance recorded for 2026-12-23.'));
    assert.equal(checked('ModalHeader').closeDisabled, false);
    assert.equal(checked('Check saved balance'), undefined);
    assert.equal(checked('Done').disabled, false);
    deliver();
    await flushReceiptReads();
    assert.equal(editor.writes.length, Number(changed));
    assert.equal(editor.confirmations.length, Number(!changed));
    assert.deepEqual(editor.balanceFocus, ['check', 'done']);
  }
});

test('a changed account revision cannot cancel an in-flight observation check, even across reporting midnight', async () => {
  for (const midnight of [false, true]) {
    let date = '2026-12-23';
    const deadlines = [];
    const pendingRead = Promise.withResolvers();
    const observed = [];
    const editor = manualCardEditor('viewer', {}, 'ios', [], undefined, {
      focus: 'balance', reportingDate: () => date,
      balanceTransport(commit) { commit(); return new Promise(() => {}); },
      balanceDeadline(run, message, milliseconds, controller) {
        deadlines.push(controller);
        return withRequestDeadline(run, message, milliseconds, controller);
      },
      readBalance(input) {
        observed.push(input);
        return pendingRead.promise;
      },
    });
    editor.render()('Amount owed or credit (CAD)').onChangeText('15.25');
    editor.render()('Save balance change').onPress();
    deadlines[0].abort();
    await flushReceiptReads();
    editor.render()('Check saved balance').onPress();
    await flushReceiptReads();
    assert.equal(observed.length, 1);
    assert.equal(observed[0].reviewed.updated_at, 'revision');
    assert.equal(observed[0].date, date);
    const checking = editor.render();
    assert.equal(checking('This account changed while you were editing. Reload to see the latest details.'), undefined);
    assert.equal(observed[0].signal.aborted, false);
    if (midnight) date = '2026-12-24';
    pendingRead.resolve(observed[0].data);
    await flushReceiptReads();
    const result = editor.render();
    assert.equal(editor.writes.length, 1);
    if (midnight) {
      assert.equal(result('Done'), undefined);
      assert.ok(result('The account or reporting date changed. Close this form and check Balance history before trying again.'));
    } else {
      assert.ok(result('Balance updated to CA$15.25 owed.'));
      assert.equal(result('Done').disabled, false);
    }
  }
});

test('checking a stalled write leaves an unchanged balance available for an explicit retry', async () => {
  const deadlines = [];
  let attempts = 0;
  const editor = manualCardEditor('viewer', {}, 'ios', [], undefined, {
    focus: 'balance',
    balanceTransport(commit) {
      if (attempts++ === 0) return new Promise(() => {});
      return commit();
    },
    balanceDeadline(run, message, milliseconds, controller) {
      deadlines.push(controller);
      return withRequestDeadline(run, message, milliseconds, controller);
    },
    refreshBarrier: new Promise(() => {}),
  });
  editor.render()('Record today’s balance').onPress();
  deadlines[0].abort();
  await flushReceiptReads();
  editor.render()('Check saved balance').onPress();
  await flushReceiptReads();
  const checked = editor.render();
  assert.ok(checked('The saved balance and today’s history are unchanged. You can try again.'));
  assert.equal(checked('Done'), undefined);
  assert.equal(editor.confirmations.length, 1);
  checked('Record today’s balance').onPress();
  await flushReceiptReads();
  const saved = editor.render();
  assert.equal(saved('Done').disabled, false);
  assert.equal(saved('ModalHeader').closeDisabled, false);
  assert.equal(editor.confirmations.length, 2);
  assert.deepEqual(editor.confirmations[0], editor.confirmations[1]);
});

test('a delayed balance write cannot publish or retry after replacing the sign-in', async () => {
  let deliver;
  const editor = manualCardEditor('viewer', {}, 'ios', [], undefined, {
    focus: 'balance',
    balanceTransport() {
      return new Promise((resolve) => { deliver = () => resolve({ confirmed_on: '2026-12-23' }); });
    },
  });
  const old = editor.render()('Record today’s balance');
  old.onPress();
  assert.equal(editor.render()('ModalHeader').closeDisabled, true);
  editor.viewer.sessionScope = {};
  editor.render();
  await flushReceiptReads();
  old.onPress();
  deliver();
  await flushReceiptReads();
  assert.equal(editor.render()('Check saved balance'), undefined);
  assert.equal(editor.render()('Done'), undefined);
  assert.equal(editor.render()('ModalHeader').closeDisabled, false);
  assert.deepEqual(editor.balanceFocus, []);
  assert.equal(editor.confirmations.length, 1);
});

test('balance confirmation handles older backends, duplicate taps and a changed observation', async () => {
  const snapshot = { balanceCents: 270000, currency: 'USD' };
  let account = { id: 'cash', household_id: 'home', updated_at: 'revision', type: 'depository',
    is_asset: true, current_balance_cents: 271300, currency: 'USD' };
  const day = '2026-12-19';
  let result = {};
  let current = snapshot;
  let failure = Object.assign(new Error('Could not find the function public.confirm_manual_account_balance in the schema cache'), { code: 'PGRST202' });
  const requested = [];
  const invalidated = [];
  const busy = [];
  const done = [];
  const focus = [];
  const reader = {};
  const scope = {};
  const client = {};
  const jsx = (type, props) => ({ type, props });
  const { ConfirmManualBalance } = load('components/accounts/ConfirmManualBalance.tsx', {
    react: { useRef: (value) => ({ current: value }), useState: (value) => [value, () => {}],
      useMemo: () => scope, useLayoutEffect: (effect) => effect() },
    'react/jsx-runtime': { jsx, jsxs: jsx },
    'react-native': { Text: 'Text', View: 'View' },
    '../ui': { Button: 'Button', ErrorNotice: 'ErrorNotice' },
    '../../lib/useReportingDate': { useReportingDate: () => day },
    '../../lib/requestDeadline': { withRequestDeadline },
    '../../lib/useInlineFocus': { useInlineFocus: () => ({
      captureOrigin: () => 'confirmation opener', request: (...args) => focus.push(args), target: () => undefined,
    }) },
    '@tanstack/react-query': {
      useQueryClient: () => ({ invalidateQueries: async ({ queryKey }) => { invalidated.push(queryKey); } }),
      useQuery: ({ queryKey: [key] }) => key === 'profile'
        ? { data: { id: 'viewer', household_id: 'home', timezone: 'UTC' }, isSuccess: true, isFetchedAfterMount: true }
        : { data: current, isSuccess: true },
      useMutation: (options) => ({ ...result,
        async mutateAsync(variables) {
          try {
            const data = await options.mutationFn(variables);
            await options.onSuccess(data, variables);
            result = { data, variables };
          } catch (error) {
            result = { error, variables };
            throw error;
          }
        },
      }),
    },
    '@mintea/core': {
      formatExactMoney, manualAccountAmountInput, formatFullDate: (date) => date,
      profileQuery: () => ({ queryKey: ['profile'] }),
      currentManualBalanceQuery: () => ({ queryKey: ['day'] }),
      accountBalanceHistoryKey: ['account-balance-history'], historicalCurrencyBalancesKey: ['historical-balances'],
      cardUsageBalancesKey: ['accounts', 'card-usage'],
      syncedSavingsGoalsKey: (...scope) => ['accounts', 'synced-savings-goals', ...scope],
      async confirmManualAccountBalance(_client, reviewed, date, expected) {
        requested.push({ reviewed, date, expected });
        if (failure) throw failure;
        current = { balanceCents: reviewed.current_balance_cents, currency: reviewed.currency };
        return { confirmed_on: day };
      },
    },
  });
  function render() {
    const nodes = [];
    function visit(node) {
      if (Array.isArray(node)) return node.forEach(visit);
      if (!node?.props) return;
      nodes.push(node.props);
      visit(node.props.children);
    }
    visit(ConfirmManualBalance({ account, client, viewerId: 'viewer', reader, disabled: false,
      onBusy: (value) => busy.push(value), refreshAccount: async () => {}, onDone: () => done.push(true) }));
    return nodes;
  }
  const before = render();
  assert.match(before.flatMap(({ children }) => children)
    .filter((child) => typeof child === 'string').join(''), /2,700\.00.*replaces it.*2,713\.00/);
  const button = before.find(({ label }) => label === 'Confirm today’s balance');
  assert.equal(button.disabled, false);
  button.onPress();
  button.onPress();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(requested, [{ reviewed: account, date: day, expected: snapshot }]);
  assert.deepEqual(busy, [true, false]);
  assert.deepEqual(invalidated, []);
  const outdated = render();
  assert.ok(outdated.some(({ message }) => message === 'Balance confirmation isn’t available yet. Try again after Mintea updates.'));
  assert.ok(!outdated.some(({ message }) => message?.includes('public.confirm_manual_account_balance')));
  assert.ok(!outdated.some(({ label }) => label === 'Done'));

  failure = null;
  outdated.find(({ label }) => label === 'Confirm today’s balance').onPress();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(requested, Array(2).fill({ reviewed: account, date: day, expected: snapshot }));
  assert.deepEqual(busy, [true, false, true, false]);
  assert.deepEqual(focus, [['done', 'confirmation opener']]);
  assert.ok(invalidated.some((key) => key[0] === 'account-balance-history'));
  assert.ok(invalidated.some((key) => key[1] === 'synced-savings-goals'));
  const after = render();
  assert.equal(after.some(({ label }) => label === 'Confirm today’s balance'), false);
  after.find(({ label }) => label === 'Done').onPress();
  assert.deepEqual(done, [true]);

  current = { balanceCents: 270000, currency: 'CAD' };
  const changed = render();
  assert.ok(!changed.some(({ label }) => label === 'Done'));
  assert.ok(changed.some(({ label }) => label === 'Confirm today’s balance'));

  account = { ...account, id: 'card', type: 'credit', is_asset: false, current_balance_cents: 1234 };
  result = {};
  current = { balanceCents: -2713, currency: 'USD' };
  failure = Object.assign(new Error('Only the owner of a manual cash account can confirm its balance.'), { code: '42501' });
  const card = render();
  assert.match(card.flatMap(({ children }) => children)
    .filter((child) => typeof child === 'string').join(''), /27\.13 owed.*replaces it.*12\.34 in credit/);
  card.find(({ label }) => label === 'Confirm today’s balance').onPress();
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(render().some(({ message }) => message === 'Balance confirmation isn’t available yet. Try again after Mintea updates.'));
  assert.ok(!invalidated.some((key) => key[1] === 'card-usage'));
  failure = null;
  render().find(({ label }) => label === 'Confirm today’s balance').onPress();
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(invalidated.some((key) => key.join('/') === 'accounts/card-usage/viewer/home'));
});

test('account privacy can be confirmed while other account controls remain locked', async () => {
  const review = {
    householdId: 'home', audienceKey: 'audience', otherMembers: 1,
    accounts: [{ account_id: 'card', name: 'Card', visibility: 'family', nextVisibility: 'private',
      currency: 'CAD', balance_cents: -1_100, updated_at: 'revision' }],
  };
  const writes = [];
  const response = Promise.withResolvers();
  const editor = manualCardEditor('viewer', {}, 'web', [], {
    async previewFamilyVisibility(_client, householdId, choices) {
      assert.equal(householdId, review.householdId);
      assert.deepEqual(choices, [{ accountId: 'card', visibility: 'private', expectedUpdatedAt: 'revision' }]);
      return review;
    },
    applyFamilyVisibility(_client, reviewed) {
      writes.push(reviewed);
      return response.promise;
    },
  }, { familyScope: familyLaunchScope });
  editor.render()('Review privacy').onPress();
  await editor.visibilityDone;
  editor.render();
  let find = editor.render();
  assert.equal(find('Name').editable, false);
  assert.equal(find('Hide account from Accounts').disabled, true);
  assert.equal(find('Remove account').disabled, true);
  editor.roster.isError = true;
  assert.equal(editor.render()('Confirm private access').disabled, true);
  editor.roster.isError = false;
  find = editor.render();
  assert.equal(find('Confirm private access').disabled, false);

  find('Confirm private access').onPress();
  assert.deepEqual(writes, [review]);
  assert.equal(editor.render()('Confirm private access').loading, true);
  assert.equal(editor.render()('Name').editable, false);
  editor.refreshAccount({ visibility: 'private', updated_at: 'private-revision' });
  response.resolve([{ account_id: 'card', visibility: 'private', updated_at: 'private-revision' }]);
  await editor.visibilityDone;
  editor.render();
  find = editor.render();
  assert.equal(find('Confirm private access'), undefined);
  assert.equal(find('Review sharing'), undefined);
  assert.equal(find('Name').editable, true);
});

test('web visibility switches stay focusable and announce their own writes while every write is locked', async () => {
  const editor = manualCardEditor('viewer', {}, 'web');
  let find = editor.render();
  const element = (type, props) => ({ type, props });
  const { Switch } = load('components/Switch.web.tsx', { 'react/jsx-runtime': { jsx: element, jsxs: element } });
  const hide = 'Hide account from Accounts';
  const netWorth = 'Include account in net worth';
  const group = 'Automatically saved account settings';
  const input = (label) => Switch(find(label)).props.children[0];
  const change = (label, checked) => input(label).props.onChange({ currentTarget: { checked } });
  assert.equal(find('These two switches save automatically.')['aria-live'], 'polite');
  assert.equal(find('ModalHeader').action.disabled, true);
  change(hide, true);
  change(netWorth, false);
  find = editor.render();
  assert.equal(find('Saving “Hide from Accounts”…').accessibilityLiveRegion, 'polite');
  assert.equal(find(group)['aria-disabled'], true);
  assert.equal(find(group)['aria-busy'], true);
  assert.equal(find('AccountVisibilityReview').disabled, true);
  assert.equal(find('Name').editable, false);
  assert.equal(find('Amount owed or credit (CAD)').editable, false);
  assert.equal(find('ModalHeader').action.disabled, true);
  for (const label of [hide, netWorth]) {
    const { type, props } = input(label);
    assert.equal(type, 'input');
    assert.equal(props.role, 'switch');
    assert.equal(props.disabled, false);
  }
  change(hide, true);
  change(netWorth, false);
  assert.deepEqual(editor.switchWrites, [{ id: 'card', patch: { is_hidden: true }, expectedUpdatedAt: 'revision' }]);

  await editor.finishSwitch('hidden-revision');
  find = editor.render();
  assert.ok(find('Account hidden from Accounts.'));
  assert.equal(input(hide).props.disabled, false);
  assert.equal(input(hide).props.checked, true);
  assert.equal(find(group)['aria-disabled'], undefined);
  assert.equal(find(group)['aria-busy'], undefined);
  assert.equal(find('ModalHeader').action.disabled, true);
  assert.equal(find('AccountVisibilityReview').expectedVersion, 'hidden-revision');
  change(netWorth, false);
  assert.equal(editor.render()('Account hidden from Accounts.'), undefined);
  await editor.finishSwitch('net-worth-revision');
  find = editor.render();
  assert.ok(find('Excluded from net worth.'));
  assert.deepEqual(editor.switchWrites[1], { id: 'card', patch: { include_in_net_worth: false }, expectedUpdatedAt: 'hidden-revision' });

  find('Name').onChangeText('Travel');
  find = editor.render();
  assert.equal(find('Excluded from net worth.'), undefined);
  assert.equal(find('ModalHeader').action.disabled, false);
  find('Reset').onPress();
  find = editor.render();
  assert.equal(find('Excluded from net worth.'), undefined);
  assert.equal(find('ModalHeader').action.disabled, true);
});

test('iOS and Android visibility switches stay disabled during pending writes', async () => {
  for (const platform of ['ios', 'android']) {
    const editor = manualCardEditor('viewer', {}, platform);
    editor.render()('Hide account from Accounts').onValueChange(true);
    const find = editor.render();
    assert.equal(find('Hide account from Accounts').disabled, true);
    assert.equal(find('Include account in net worth').disabled, true);
    assert.equal(find('AccountVisibilityReview').disabled, true);
    find('Include account in net worth').onValueChange(false);
    assert.equal(editor.switchWrites.length, 1);
    await editor.finishSwitch('hidden-revision');
    assert.equal(editor.render()('Hide account from Accounts').disabled, false);
  }
});

test('the switch status rejects superseded results and offers recovery when the account revision changes', async () => {
  const editor = manualCardEditor('viewer', {}, 'web');
  editor.render()('Hide account from Accounts').onValueChange(true);
  await editor.finishSwitch('hidden-revision', { is_hidden: false, updated_at: 'other-revision' });
  let find = editor.render();
  assert.equal(find('Account hidden from Accounts.'), undefined);
  assert.equal(find('Hide account from Accounts').value, false);

  find = editor.render();
  find('Include account in net worth').onValueChange(false);
  const failure = 'The account changed while you were editing. Reload to see the latest details.';
  await editor.failSwitch(failure);
  find = editor.render();
  assert.equal(find(`Couldn’t save “Include in net worth”. ${failure}`)['aria-live'], 'polite');
  assert.equal(find('Include account in net worth').value, true);
  assert.equal(find('Include account in net worth').disabled, false);
  assert.equal(find('Automatically saved account settings')['aria-disabled'], true);
  find('Include account in net worth').onValueChange(false);
  assert.equal(editor.switchWrites.length, 2);
  editor.refreshAccount({ updated_at: 'reloaded-revision' });
  find('Reload account').onPress();
  await Promise.resolve();
  find = editor.render();
  assert.ok(find('These two switches save automatically.'));
  assert.equal(find('Include account in net worth').disabled, false);
  assert.equal(find('Automatically saved account settings')['aria-disabled'], undefined);
  find('Include account in net worth').onValueChange(false);
  assert.equal(editor.switchWrites.at(-1).expectedUpdatedAt, 'reloaded-revision');
  await editor.failSwitch('No connection.');
  find = editor.render();
  assert.ok(find('Couldn’t save “Include in net worth”. No connection.'));
  assert.equal(find('Include account in net worth').disabled, false);
  find('Include account in net worth').onValueChange(false);
  await editor.finishSwitch('retried-revision');
  assert.ok(editor.render()('Excluded from net worth.'));
});
