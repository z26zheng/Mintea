import assert from 'node:assert/strict';
import * as savingsRates from '../apps/mintea/components/reports/savingsRatePresentation.ts';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { Children, createElement, isValidElement, useId } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MutationObserver, onlineManager, QueryClient } from '@tanstack/react-query';
import ts from 'typescript';
import palette from '../apps/mintea/lib/palette.json' with { type: 'json' };

import {
  createAccountAccessMonitor, createAccountFormReceipt, createStatementDestinationSetup, createTransactionMoveRecovery, createTransferAccountSetup,
  isAccessRecovery, keepPersonalPlans, readAccountAccess, verifiedOutcomeAccount, verifiedTransactionMoveRecovery,
} from '../apps/mintea/lib/accountAccess.ts';
import * as appDestinations from '../apps/mintea/lib/appDestinations.ts';
import * as familyLaunchScope from '../apps/mintea/lib/familyLaunchScope.ts';
import * as transactionEditorExit from '../apps/mintea/lib/transactionEditorExit.ts';
import * as sample from '../apps/mintea/lib/sample.ts';
import * as featureGuide from '../apps/mintea/components/landing/featureGuide.ts';
import * as themePreference from '../apps/mintea/lib/themePreference.ts';
import * as graph from '../apps/mintea/components/landing/sampleGraph.ts';
import * as formKeyboard from '../apps/mintea/lib/formKeyboard.ts';
import * as modalRouteFocus from '../apps/mintea/lib/modalRouteFocus.ts';
import * as overviewLayout from '../apps/mintea/lib/overviewLayout.ts';
import * as plot from '../apps/mintea/lib/plot.ts';
import * as choiceKeyboard from '../apps/mintea/lib/choiceKeyboard.ts';
import * as billCalendarView from '../apps/mintea/components/billCalendarView.ts';
import * as authFlow from '../apps/mintea/lib/authFlow.ts';
import { withRequestDeadline } from '../apps/mintea/lib/requestDeadline.ts';
import * as webRecovery from '../apps/mintea/lib/webSignInRecovery.ts';
import * as publicResources from '../apps/mintea/lib/publicResources.ts';
import * as guideTopics from '../apps/mintea/lib/guideTopics.ts';
import { allowsSimplefinActivity } from '../apps/mintea/lib/simplefin.ts';
import { reviewRemovedAccountsCommand, workspaceCommands } from '../apps/mintea/lib/workspaceCommands.ts';
import { cashFlowBars } from '../apps/mintea/lib/overview.ts';
import * as budget from '../packages/core/src/domain/budget.ts';
import * as dates from '../packages/core/src/domain/dates.ts';
import * as financialCharts from '../packages/core/src/domain/financialCharts.ts';
import { creditBureaus, creditProtectionDirectory, creditReportSite, creditResources, creditScoreGuideSite } from '../packages/core/src/domain/creditJournal.ts';
import * as money from '../packages/core/src/domain/money.ts';
import * as planning from '../packages/core/src/domain/planning.ts';
import { addBillDays, addBillMonths, recurringTotals } from '../packages/core/src/domain/recurring.ts';

const require = createRequire(import.meta.url);
const pass = ({ children }) => children;
const empty = () => null;
const unexpected = () => { throw new Error('An unconfigured build accessed a private provider'); };
const Wrapper = ({ children }) => children;
const theme = { palette, useTheme: () => ({ colors: {}, isDark: false }) };
const recoveryResources = { PublicResourceLink: ({ href, label }) => createElement('a', { href }, label) };
const billGuideComponents = {
  '@mintea/core': { creditProtectionDirectory, creditReportSite, creditScoreGuideSite },
  'expo-constants': { __esModule: true, default: {} },
  '../lib/simplefin': { allowsSimplefinActivity },
  './BillProviderDirectory': {
    BillProviderDirectory: ({ kind }) => `Provider directory for ${kind}`,
    PublicBillGuideLink: ({ providerId }) => `Official instructions for ${providerId}`,
  },
  './BillPrivateRequest': { BillPrivateRequest: ({ kind }) => `Request template for ${kind}` },
  './credit/CreditParts': {},
};

// Render the real route components under Node, substituting the native and Expo interfaces.
function loadRoute(path, modules, globals = {}) {
  const source = readFileSync(new URL(`../apps/mintea/${path}`, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    fileName: path,
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  const exports = {};
  const resolve = (name) => Object.hasOwn(modules, name) ? modules[name] : require(name);
  new Function('require', 'exports', '__DEV__', ...Object.keys(globals), outputText)(resolve, exports, false, ...Object.values(globals));
  return exports;
}

test('only a changed web workspace moves keyboard input to the access notice', () => {
  let focused = true;
  const state = { status: 'checking', changedWhileChecking: false, revision: 0, managed: true, monitor: {} };
  const auth = { sessionScope: {}, isSigningOut: false, retainingSession: false };
  const platform = { OS: 'web' };
  const { AccountAccessScene } = loadRoute('lib/accountAccessBoundary.tsx', {
    './authFlow': authFlow,
    react: { ...require('react'), useContext: () => state, useMemo: (make) => make(), useCallback: (fn) => fn },
    'expo-router': { useIsFocused: () => focused, useFocusEffect: empty },
    'react-native': { Platform: platform, View: pass },
    '@tanstack/react-query': {}, '../components/ui': { Loading: pass }, './auth': { useAuth: () => auth },
    '../components/PublicResources': recoveryResources, './useInlineFocus': {}, './tabRefresh': {}, './routeModal': {},
    './accountAccess': { createAccountFormReceipt, isAccessRecovery },
  });
  const notice = () => AccountAccessScene({ children: null, keepTabs: true }).props.children[1]?.props;
  assert.equal(notice().ref, undefined);
  state.changedWhileChecking = true;
  const cover = notice();
  assert.equal(cover.tabIndex, -1);
  assert.equal(cover.ref, notice().ref);
  const calls = [];
  const doc = { body: {}, visibilityState: 'visible' };
  const node = { isConnected: true, ownerDocument: doc, getClientRects: () => [{}], focus: args => calls.push(args) };
  doc.activeElement = doc.body;
  cover.ref(node);
  doc.activeElement = { getClientRects: () => [] };
  cover.ref(node);
  assert.deepEqual(calls, [{ preventScroll: true }, { preventScroll: true }]);
  doc.activeElement = { getClientRects: () => [{}] };
  cover.ref(node);
  doc.activeElement = doc.body;
  doc.visibilityState = 'hidden';
  cover.ref(node);
  doc.visibilityState = 'visible';
  cover.ref({ ...node, isConnected: false });
  cover.ref({ ...node, getClientRects: () => [] });
  cover.ref(null);
  assert.equal(calls.length, 2);

  focused = false;
  assert.equal(notice(), undefined);
  focused = true;
  auth.retainingSession = true;
  assert.equal(notice().ref, undefined);
  auth.retainingSession = false;
  auth.isSigningOut = true;
  assert.equal(notice().ref, undefined);
  auth.isSigningOut = false;
  for (const os of ['android', 'ios']) {
    platform.OS = os;
    assert.equal(notice().ref, undefined);
  }
});

test('the account scene retains the originating transfer while Device app lock disconnects effects', () => {
  const setup = createTransferAccountSetup();
  const receipt = createAccountFormReceipt();
  const effects = [];
  const access = { managed: true, monitor: {}, transferSetup: setup, revision: 0, status: 'ready' };
  const gate = loadRoute('lib/accountAccessBoundary.tsx', {
    './authFlow': authFlow,
    react: {
      ...require('react'), useContext: () => access, useCallback: (cb) => cb,
      useMemo: (create) => create(), useEffect: (run) => { effects.push(run); },
    },
    'expo-router': { useIsFocused: () => false, useFocusEffect: empty },
    'react-native': { Platform: { OS: 'ios' } },
    '@tanstack/react-query': {}, '../components/ui': {}, './auth': { useAuth: () => ({ retainingSession: false }) },
    '../components/PublicResources': recoveryResources, './useInlineFocus': {},
    './tabRefresh': {}, './routeModal': {}, './accountAccess': { createAccountFormReceipt: () => receipt, isAccessRecovery },
  });
  gate.AccountAccessScene({ children: null });
  const cleanup = effects.map((run) => run());
  const before = JSON.stringify(['home', [['reader', 'owner']], []]);
  const after = JSON.stringify(['home', [['reader', 'owner']], [['added', 'reader', null, 'private']]]);
  const draft = { amount: '12.37', notes: 'Pocket money' };
  const sessionScope = {};
  const token = setup.begin(receipt, 'reader', 'home', 0, before, draft, sessionScope);
  // React Activity hides the whole scene, tears down effects, then reconnects
  // them with the original memoized receipt still mounted.
  for (const disconnect of cleanup) disconnect?.();
  for (const run of effects) run();
  assert.equal(setup.has(receipt), true);
  setup.confirm(token, 'reader', 'home', 'added');
  assert.equal(setup.take(createAccountFormReceipt(), 'reader', 1, after, sessionScope), undefined);
  assert.equal(createTransferAccountSetup().take(receipt, 'reader', 1, after, sessionScope), undefined);
  assert.equal(setup.take(receipt, 'reader', 1, after, sessionScope), draft);
  assert.equal(setup.has(receipt), false);
});

function findElement(node, type, match = () => true) {
  if (!isValidElement(node)) return undefined;
  if (node.type === type && match(node.props)) return node;
  return Children.toArray(node.props.children).map((child) => findElement(child, type, match)).find(Boolean);
}

const lisbonSkyline = loadRoute('components/sample/LisbonSkyline.web.tsx', {});
const previewNavigation = loadRoute('lib/samplePreviewNavigation.ts', { './sample': sample });
const sampleBudget = loadRoute('lib/sampleBudget.ts', { '@mintea/core': { ...budget, ...money } });

function loadRoot(platform, client, onShortcut = unexpected, isDark = false) {
  let layout;
  let titleWriters = 0;
  const navigationThemes = [];
  const colors = { background: isDark ? '#0D1411' : '#F5F7F6', surface: 'surface', text: 'text',
    border: 'border', accent: 'accent', negative: 'negative' };
  const Stack = Object.assign(({ screenLayout }) => {
    layout = screenLayout;
    return null;
  }, { Screen: empty });
  const Redirect = () => null;
  const AccountAccessScene = client ? Wrapper : unexpected;
  const ReportingTimeZoneBoundary = client ? ({ children }) => children : unexpected;
  const SavedSignInBoundary = client ? ({ children }) => children : unexpected;
  const WebDetailScene = ({ children }) => children;
  const nativeRecovery = { NativeRootRecovery: () => null, NativeScreenError: () => null };
  const { default: Root, ErrorBoundary, unstable_settings } = loadRoute('app/_layout.tsx', {
    'expo-router': {
      Stack, Redirect, DefaultTheme: { dark: false }, DarkTheme: { dark: true },
      ThemeProvider: ({ value, children }) => { navigationThemes.push(value); return children; },
    },
    'expo-status-bar': { StatusBar: empty },
    'react-native': { Platform: { OS: platform }, KeyboardAvoidingView: ({ behavior, children }) => {
      assert.equal(platform, 'android');
      assert.equal(behavior, 'padding');
      return children;
    } },
    'react-native-safe-area-context': { SafeAreaProvider: pass },
    '../global.css': {},
    '../lib/choiceKeyboard': choiceKeyboard,
    '../lib/auth': { AuthProvider: client ? pass : unexpected },
    '../lib/accountAccessBoundary': { AccountAccessQueries: client ? pass : unexpected, AccountAccessScene },
    '../components/ReportingTimeZoneBoundary': { ReportingTimeZoneBoundary },
    '../components/SavedSignInBoundary': { SavedSignInBoundary },
    '../components/WebDetailScene': { WebDetailScene },
    '../components/WebDestinationTitle': { WebDestinationTitle: () => { titleWriters++; return null; } },
    '../components/WebRouteRecovery': { WebScreenError: empty, WebRouteRecovery: empty, finishWebStartup: empty },
    '../components/NativeRouteRecovery': nativeRecovery,
    '../lib/deviceLock': { DeviceLockProvider: client ? pass : unexpected, DeviceLockScene: client ? pass : unexpected },
    '../lib/nativePush': { NativePushProvider: client ? pass : unexpected },
    '../lib/supabase': { supabase: client },
    '../lib/clientNetwork': { watchClientNetwork: empty },
    '../lib/tabRefresh': { createTabRefreshMutationCache: empty },
    '../lib/transactionEditorExit': transactionEditorExit,
    '../lib/useHomeShortcuts': { useHomeShortcuts: onShortcut },
    '../lib/theme': { ThemeProvider: pass, useTheme: () => ({ isDark, colors }) },
  });
  assert.equal(ErrorBoundary, platform === 'web' ? empty : nativeRecovery.NativeRootRecovery);
  assert.equal(unstable_settings.screenErrorBoundary, platform === 'web' ? empty : nativeRecovery.NativeScreenError);
  // Render the layout through React so setup hooks run in their normal context.
  renderToStaticMarkup(createElement(Root));
  assert.equal(titleWriters, platform === 'web' ? 1 : 0, platform);
  assert.equal(typeof layout, 'function');
  return { layout, Redirect, AccountAccessScene, ReportingTimeZoneBoundary, SavedSignInBoundary, WebDetailScene, navigationThemes };
}

function nativeRecoveryScreen(segments, { configured = true, history = false, root = false, errorName = 'Error' } = {}) {
  const events = [];
  let focused = true;
  let back = history;
  const actions = new Map();
  const router = {
    canGoBack: () => back,
    back: () => events.push('back'),
    navigate: (href) => events.push(['navigate', href]),
    replace: (href) => events.push(['replace', href]),
  };
  const ui = loadRoute('components/NativeRouteRecovery.tsx', {
    'expo-router': root ? { useNavigation: unexpected, useRouter: unexpected, useSegments: unexpected }
      : { useRouter: () => router, useSegments: () => segments, useNavigation: () => ({ isFocused: () => focused }) },
    'react-native-safe-area-context': { SafeAreaProvider: pass, SafeAreaView: pass },
    'react-native': {
      View: pass, ScrollView: pass,
      Text: ({ accessibilityRole, children }) => createElement('span', { role: accessibilityRole }, children),
      Pressable: ({ onPress, accessibilityRole, children }) => {
        assert.equal(accessibilityRole, 'button');
        actions.set(children.props.children, onPress);
        return createElement('button', null, children);
      },
    },
    '../lib/appDestinations': appDestinations,
    '../lib/supabase': { isSupabaseConfigured: configured },
  });
  const html = renderToStaticMarkup(createElement(root ? ui.NativeRootRecovery : ui.NativeScreenError, {
    error: Object.assign(new Error('private diagnosis'), { name: errorName, request: '/private?credential=secret' }),
    retry: async () => { events.push('retry'); },
  }));
  assert.match(html, /role="alert".*Unsaved edits.*before saving again/);
  assert.doesNotMatch(html, /private|credential|secret/);
  assert.deepEqual(events, []);
  return { html, actions, events, blur: () => { focused = false; }, loseHistory: () => { back = false; } };
}

test('a failed native workspace page can retry, go back or open Profile without reusing route data', () => {
  for (const segments of [['account', '[id]'], ['transaction', 'private'], ['(tabs)', 'budget'], ['family', 'index']]) {
    const screen = nativeRecoveryScreen(segments, { history: true });
    const { actions, events } = screen;
    assert.deepEqual([...actions.keys()], ['Try again', 'Go back', 'Open Profile']);
    actions.get('Try again')();
    actions.get('Go back')();
    screen.loseHistory();
    actions.get('Go back')();
    actions.get('Open Profile')();
    screen.blur();
    for (const press of actions.values()) press();
    assert.deepEqual(events, ['retry', 'back', ['navigate', appDestinations.profileIdentityHref]]);
    const direct = nativeRecoveryScreen(segments);
    assert.deepEqual([...direct.actions.keys()], ['Try again', 'Open Profile']);
  }
});

test('native recovery leaves sign-in links, Settings, public guides and demos through safe destinations', () => {
  for (const [segments, configured, destination] of [
    [[], true, '/help'], [['(auth)', 'reset-password'], true, '/help'], [['security', 'mfa'], true, '/help'],
    [['family', 'accept'], true, '/help'], [['(tabs)', 'settings'], true, '/'], [['help'], true, '/'],
    [['preview'], false, '/'], [['account', '[id]'], false, '/'],
  ]) {
    const { actions, events } = nativeRecoveryScreen(segments, { configured });
    const label = destination === '/' ? 'Go to Mintea home' : 'Open Mintea Help';
    assert.deepEqual([...actions.keys()], ['Try again', label]);
    actions.get(label)();
    assert.deepEqual(events, [['replace', destination]]);
  }
  assert.throws(() => nativeRecoveryScreen(['(tabs)', 'budget'], { errorName: 'ReportingTimeZoneError' }),
    (error) => error.name === 'ReportingTimeZoneError');
});

test('native layout failure can recover without a navigator or a working workspace provider', () => {
  const { html, actions, events } = nativeRecoveryScreen([], { root: true });
  assert.match(html, /close the app and reopen it/);
  assert.deepEqual([...actions.keys()], ['Try again']);
  actions.get('Try again')();
  assert.deepEqual(events, ['retry']);
});

function loadFamilyInviteRoute(modules, deadline = withRequestDeadline) {
  return loadRoute('app/family/accept.tsx', {
    '../../lib/requestDeadline': { withRequestDeadline: deadline },
    '../../lib/familyLaunchScope': { familyInvitationsOpen: true }, ...modules,
  });
}

test('released Family links stop before reading a token and preserve clean sign-in and password recovery', () => {
  const replaced = [];
  const buttons = new Map();
  const auth = { session: null, isRecoveringPassword: false, authTask: authFlow.createAuthTask() };
  const redirect = () => null;
  const { default: Route } = loadFamilyInviteRoute({
    '@mintea/core': {},
    '../../lib/familyLaunchScope': familyLaunchScope,
    '../../lib/auth': { useAuth: () => auth, useClient: unexpected },
    '../../lib/authFlow': { familyInviteFromLinkParams: unexpected },
    '../../lib/accountAccessBoundary': {},
    '../../lib/usePlanningWorkspace': {},
    '../../components/auth/VerificationExit': {},
    '../../components/settings/SessionSettings': {},
    '../../lib/useDismiss': { useDismiss: () => empty },
    '../../lib/supabase': { isSupabaseConfigured: true },
    'expo-router': { useLocalSearchParams: unexpected, Redirect: redirect, useRouter: () => ({ replace: (route) => replaced.push(route) }) },
    'react-native': { Text: pass, ScrollView: pass },
    '../../components/ui': {
      Screen: pass, Card: pass, ModalHeader: empty, Field: unexpected,
      Button: ({ label, onPress }) => { buttons.set(label, onPress); return null; },
    },
  });
  assert.match(renderToStaticMarkup(createElement(Route)), /Family invitations are paused/);
  buttons.get('Sign in')();
  assert.deepEqual(auth.authTask.peek(), { kind: 'email-family' });
  auth.session = { user: { id: 'reader' } };
  renderToStaticMarkup(createElement(Route));
  buttons.get('Open Family')();
  assert.deepEqual(replaced, [
    { pathname: '/family', params: { task: 'people' } },
    { pathname: '/family', params: { task: 'people' } },
  ]);
  auth.isRecoveringPassword = true;
  assert.equal(Route().type().props.href, '/(auth)/reset-password');
});

test('closing an invitation returns to Family, with Overview as the fallback for a direct link', () => {
  for (const hasBack of [true, false]) {
    const actions = [];
    const router = { canGoBack: () => hasBack, back: () => actions.push('back'), replace: (href) => actions.push(href) };
    const expo = { useRouter: () => router, useLocalSearchParams: () => ({}), useIsFocused: () => true,
      useNavigation: () => ({ isFocused: () => true }) };
    const auth = { session: { user: { id: 'viewer', email: 'viewer@example.test' } }, sessionScope: {}, mfaStatus: 'ready' };
    let close;
    const { default: Route } = loadFamilyInviteRoute({
      '../../components/auth/VerificationExit': { PendingVerification: unexpected },
      'expo-router': expo,
      'react-native': { Platform: { OS: 'web' }, Text: pass, View: pass, ScrollView: pass },
      '@tanstack/react-query': { useQueryClient: empty, useMutation: () => ({ mutate: unexpected }) },
      '@mintea/core': {},
      '../../lib/auth': { useAuth: () => auth, useClient: empty },
      '../../lib/authFlow': authFlow, '../../lib/accountAccessBoundary': { useAccountAccess: empty },
      '../../lib/usePlanningWorkspace': {},
      '../../lib/useDismiss': loadRoute('lib/useDismiss.ts', {
        'expo-router': { useNavigation: () => ({ isFocused: () => true }), ...expo }, './auth': { useOptionalAuth: () => null },
      }),
      '../../lib/supabase': { isSupabaseConfigured: true },
      '../../components/settings/SessionSettings': { SessionSettings: empty },
      '../../components/ui': { Screen: pass, Card: pass, Button: empty, Field: empty, IconBadge: empty,
        ModalHeader: ({ onClose }) => { close = onClose; return null; } },
    });
    renderToStaticMarkup(createElement(Route));
    assert.deepEqual(actions, []);
    close();
    assert.deepEqual(actions, [hasBack ? 'back' : '/(tabs)/dashboard']);
  }
});

test('a second Family link on an existing route starts a new review without exposing tokens in keys', () => {
  let token = 'a'.repeat(64);
  let fragment;
  let userId = 'reader';
  let sessionScope = {};
  let source;
  const { default: Route } = loadFamilyInviteRoute({
    '../../components/auth/VerificationExit': { PendingVerification: unexpected },
    react: { useState: (initial) => [source ??= initial, (next) => { source = next; }] },
    'expo-router': { useLocalSearchParams: () => ({ token, '#': fragment }) },
    'react-native': {}, '@tanstack/react-query': {}, '@mintea/core': {},
    '../../lib/auth': { useAuth: () => ({ session: { user: { id: userId } }, sessionScope, mfaStatus: 'ready' }) },
    '../../lib/authFlow': authFlow, '../../lib/accountAccessBoundary': {}, '../../lib/usePlanningWorkspace': {}, '../../lib/useDismiss': {},
    '../../components/settings/SessionSettings': {},
    '../../lib/supabase': { isSupabaseConfigured: true }, '../../components/ui': {},
  });
  const Gate = Route().type;
  const render = () => Gate() ?? Gate();
  const first = render();
  assert.equal(first.props.initialToken, token);
  assert.ok(!first.key.includes(token));
  token = [token];
  assert.equal(render().key, first.key);
  token = undefined;
  const secondToken = 'b'.repeat(64);
  fragment = `token=${secondToken}`;
  const next = render();
  assert.equal(next.props.initialToken, secondToken);
  assert.notEqual(next.key, first.key);
  assert.ok(!next.key.includes(secondToken));
  assert.equal(render().key, next.key);
  sessionScope = {};
  const sameAccount = render();
  assert.notEqual(sameAccount.key, next.key);
  assert.equal(sameAccount.props.initialToken, secondToken);
  userId = 'another';
  const changedUser = render();
  assert.notEqual(changedUser.key, sameAccount.key);
  fragment = undefined;
  const blank = render();
  assert.notEqual(blank.key, changedUser.key);
  assert.equal(blank.props.initialToken, '');
});

test('a confirmed pasted invitation uses a tokenless switch route and a new link supersedes it', () => {
  const saved = 'a'.repeat(64);
  const next = 'b'.repeat(64);
  let fragment;
  let source;
  const Redirect = () => null;
  const { default: Route } = loadFamilyInviteRoute({
    '../../components/auth/VerificationExit': { PendingVerification: unexpected },
    react: { useState: (initial) => [source ??= initial, (value) => { source = value; }] },
    'expo-router': { Redirect, useLocalSearchParams: () => ({ '#': fragment }) },
    'react-native': { Platform: { OS: 'web' } }, '@tanstack/react-query': {}, '@mintea/core': {},
    '../../lib/auth': { useAuth: () => ({ session: null, mfaStatus: 'ready', familySwitch: { token: saved, pasted: true, from: null } }) },
    '../../lib/authFlow': authFlow, '../../lib/accountAccessBoundary': {}, '../../lib/usePlanningWorkspace': {}, '../../lib/useDismiss': {},
    '../../components/settings/SessionSettings': {}, '../../lib/supabase': { isSupabaseConfigured: true }, '../../components/ui': {},
  });
  const Gate = Route().type;
  assert.deepEqual(Gate().props.href, { pathname: '/(auth)/sign-in', params: { resume: 'family-switch', status: 'switch-account' } });
  fragment = `token=${next}`;
  assert.equal(Gate(), null);
  assert.equal(Gate().props.href, `/(auth)/sign-in#token=${next}`);
});

test('an invalid or conflicting Family link offers a replacement before sign-in', () => {
  const token = 'a'.repeat(64);
  for (const params of [
    {},
    { token: 'oops' },
    { '#': 'token=oops' },
    { token: [token, 'b'.repeat(64)] },
    { token, '#': `token=${'b'.repeat(64)}`, resume: 'family-switch' },
  ]) {
    let source;
    let input = '';
    let routeParams = params;
    const destinations = [];
    const Redirect = () => null;
    const Button = () => null;
    const Field = () => null;
    const ErrorNotice = () => null;
    const auth = { session: null, mfaStatus: 'ready' };
    const { default: Route } = loadFamilyInviteRoute({
      react: { useState: (initial) => typeof initial === 'string'
        ? [input, (value) => { input = value; }]
        : [source ??= initial, (value) => { source = value; }] },
      'expo-router': { Redirect, useLocalSearchParams: () => routeParams,
        useRouter: () => ({ replace: (href) => destinations.push(href) }) },
      'react-native': { Platform: { OS: 'web' }, Text: pass, ScrollView: pass },
      '@tanstack/react-query': {}, '@mintea/core': {},
      '../../lib/auth': { useAuth: () => auth }, '../../lib/authFlow': authFlow,
      '../../lib/accountAccessBoundary': {}, '../../lib/usePlanningWorkspace': {}, '../../lib/useDismiss': { useDismiss: () => empty },
      '../../lib/supabase': { isSupabaseConfigured: true }, '../../components/settings/SessionSettings': {},
      '../../components/auth/VerificationExit': { PendingVerification: unexpected },
      '../../components/ui': { Screen: pass, Card: pass, ModalHeader: empty, Field, Button, ErrorNotice },
    });
    const Gate = Route().type;
    const badLink = Gate();
    assert.notEqual(badLink.type, Redirect);
    const screen = () => badLink.type(badLink.props);
    assert.equal(findElement(screen(), Button).props.disabled, true);
    if (Object.keys(params).length) assert.match(findElement(screen(), ErrorNotice).props.message, /incomplete or invalid/);
    findElement(screen(), Field).props.onChangeText(token);
    findElement(screen(), Button).props.onPress();
    assert.deepEqual(destinations, [`/family/accept#token=${token}`]);
    routeParams = { '#': `token=${token}` };
    const validLink = Gate() ?? Gate();
    assert.equal(validLink.type, Redirect);
    assert.equal(validLink.props.href, `/(auth)/sign-in#token=${token}`);
  }
});

test('retrying a switch from a Family invitation forwards only its owned in-memory handoff', async () => {
  const token = 'a'.repeat(64);
  let fragment = `token=${token}`;
  let source;
  const task = authFlow.createAuthTask();
  task.setUser('reader');
  const auth = { session: { user: { id: 'reader' } }, sessionScope: {}, mfaStatus: 'checking', authTask: task };
  const PendingVerification = () => null;
  const { default: Route } = loadFamilyInviteRoute({
    '../../components/auth/VerificationExit': { PendingVerification },
    react: { useState: (initial) => [source ??= initial, (value) => { source = value; }] },
    'expo-router': { Redirect: empty, useLocalSearchParams: () => ({ '#': fragment }) },
    'react-native': { Platform: { OS: 'web' } }, '@tanstack/react-query': {}, '@mintea/core': {},
    '../../lib/auth': { useAuth: () => auth }, '../../lib/authFlow': authFlow, '../../lib/accountAccessBoundary': {},
    '../../lib/usePlanningWorkspace': {}, '../../lib/useDismiss': {}, '../../components/settings/SessionSettings': {},
    '../../lib/supabase': { isSupabaseConfigured: true }, '../../components/ui': {},
  });
  const Gate = Route().type;
  assert.equal(Gate().type, PendingVerification);
  assert.equal(Gate().props.switchInvite, token);
  await task.endSession('switch-account', async () => { task.setUser(null); });
  Object.assign(auth, { session: null, sessionScope: {}, mfaStatus: 'ready', resumedInvite: token });
  assert.deepEqual((Gate() ?? Gate()).props.href, { pathname: '/(auth)/sign-in', params: { resume: 'family', status: 'switch-account' } });
  const newer = 'b'.repeat(64);
  fragment = `token=${newer}`;
  assert.equal((Gate() ?? Gate()).props.href, `/(auth)/sign-in#token=${newer}`);
});

function invitationScreen({ token = 'a'.repeat(64), fetchProfile = async () => ({ id: 'reader', household_id: 'current' }),
  preparePlanningForFamilyJoin = async () => empty, deadline = withRequestDeadline } = {}) {
  const gateSlots = [];
  const reviewSlots = [];
  let slots = gateSlots;
  let params = { token };
  const previews = [];
  const switches = [];
  const joins = [];
  const dismissals = [];
  const destinations = [];
  const checks = [];
  const verifyMembership = () => { checks.push('membership'); return Promise.resolve(); };
  const monitor = { verifyAfterReturn: verifyMembership, verifyAfterMembershipChange: verifyMembership };
  const queryClient = new QueryClient();
  let focused = true;
  let index = 0;
  const authTask = authFlow.createAuthTask();
  authTask.setUser('reader');
  let currentSession = true;
  const auth = {
    session: { user: { id: 'reader', email: 'reader@example.test' } }, sessionScope: {}, authTask, mfaStatus: 'ready',
    isCurrentSession: () => currentSession,
  };
  function useState(initial) {
    const state = slots;
    const slot = index++;
    if (!(slot in state)) state[slot] = typeof initial === 'function' ? initial() : initial;
    return [state[slot], (value) => { state[slot] = typeof value === 'function' ? value(state[slot]) : value; }];
  }
  const Button = () => null;
  const Field = () => null;
  const ErrorNotice = () => null;
  const SessionSettings = () => null;
  const ModalHeader = () => null;
  const { default: Route } = loadFamilyInviteRoute({
    '../../components/auth/VerificationExit': { PendingVerification: unexpected },
    react: {
      useState, useRef: (current) => useState(() => ({ current }))[0],
      useCallback: (callback, deps) => {
        const slot = index++;
        const previous = slots[slot];
        if (previous && deps.every((value, i) => Object.is(value, previous.deps[i]))) return previous.callback;
        slots[slot] = { callback, deps };
        return callback;
      },
      useLayoutEffect: (effect, deps) => {
        const slot = index++;
        const previous = slots[slot];
        if (previous && deps.every((value, i) => value === previous.deps[i])) return;
        previous?.cleanup?.();
        slots[slot] = { deps, cleanup: effect() };
      },
    },
    'expo-router': { Redirect: empty, useRouter: () => ({ replace: (href) => destinations.push(href) }), useLocalSearchParams: () => params,
      useIsFocused: () => focused, useNavigation: () => ({ isFocused: () => focused }) },
    'react-native': { Platform: { OS: 'web' }, Text: pass, View: pass, ScrollView: pass },
    '@tanstack/react-query': {
      onlineManager, useQueryClient: () => queryClient,
      useMutation: (options) => {
        const [observer] = useState(() => new MutationObserver(queryClient, options));
        observer.setOptions(options);
        return { ...observer.getCurrentResult(), reset: observer.reset,
          mutate: (variables) => { void observer.mutate(variables).catch(empty); } };
      },
    },
    '@mintea/core': {
      previewFamilyInvitation: (_client, requestedToken, signal) => {
        const request = Promise.withResolvers();
        previews.push({ ...request, token: requestedToken, signal });
        return request.promise;
      },
      fetchProfile,
      acceptReviewedFamilyInvitation: (_client, requestedToken, revision, signal) => {
        const request = Promise.withResolvers();
        joins.push({ ...request, token: requestedToken, revision, signal,
          resolve: (result = { household_id: 'joined-family', role: 'member' }) => request.resolve(result) });
        return request.promise;
      },
    },
    '../../lib/auth': { useAuth: () => ({ ...auth, switchFamilyAccount: (invitation, isActive) => {
      const request = Promise.withResolvers();
      switches.push({ ...request, invitation, isActive });
      return request.promise;
    } }), useClient: empty },
    '../../lib/authFlow': authFlow, '../../lib/accountAccessBoundary': { useAccountAccess: () => ({ monitor }) },
    '../../lib/usePlanningWorkspace': { preparePlanningForFamilyJoin },
    '../../lib/useDismiss': { useDismiss: () => () => dismissals.push('closed') }, '../../lib/supabase': { isSupabaseConfigured: true },
    '../../components/settings/SessionSettings': { SessionSettings },
    '../../components/ui': { Screen: pass, Card: pass, Button, Field, IconBadge: empty, ModalHeader, ErrorNotice },
  }, deadline);
  const Gate = Route().type;
  function renderGate(next = params) {
    params = next;
    slots = gateSlots;
    index = 0;
    const result = Gate();
    index = 0;
    return result ?? Gate();
  }
  const invitation = renderGate();
  return {
    token, previews, switches, joins, auth, dismissals, destinations, checks, renderGate,
    setFocused(value) { focused = value; },
    retireCredential() { currentSession = false; },
    render() {
      slots = reviewSlots;
      index = 0;
      const tree = invitation.type(invitation.props);
      return {
        button: (label) => findElement(tree, Button, ({ label: text }) => text === label)?.props,
        field: findElement(tree, Field)?.props,
        header: findElement(tree, ModalHeader)?.props,
        joinedText: findElement(tree, pass, (props) => props.accessibilityRole === 'header' && props['aria-level'] === 2)
          ?.props.children.flat?.().join(''),
        switchAction: findElement(tree, SessionSettings)?.props.invitationSwitch,
        error: findElement(tree, ErrorNotice)?.props.message,
      };
    },
  };
}

const settleInvitation = () => new Promise((resolve) => setImmediate(resolve));
const joinableInvitation = { status: 'ready', revision: 'reviewed', source_household_id: 'current', target_name: 'New family', invitation_role: 'member' };

test('a verified user can replace a malformed invitation without putting their pasted token in the route', async () => {
  const screen = invitationScreen({ token: 'oops' });
  const ready = screen.render();
  assert.match(ready.error, /incomplete or invalid/);
  assert.equal(ready.field.value, '');
  assert.equal(ready.button('Check invitation').disabled, true);
  const pasted = 'b'.repeat(64);
  ready.field.onChangeText(pasted);
  assert.equal(screen.render().error, undefined);
  const switching = screen.render().switchAction.confirm();
  assert.deepEqual(screen.switches[0].invitation, { token: pasted, pasted: true, from: null });
  assert.deepEqual(screen.destinations, []);
  screen.switches[0].resolve();
  await switching;
  Object.assign(screen.auth, { session: null, sessionScope: {}, familySwitch: screen.switches[0].invitation });
  const next = screen.renderGate();
  assert.deepEqual(next.props.href, authFlow.familySwitchDestination('/(auth)/sign-in'));
  assert.ok(!JSON.stringify(next.props.href).includes(pasted));
  assert.equal(screen.renderGate({ token: 'another-broken-link' }).props.invalidLink, true);
  assert.equal(screen.renderGate({ token: 'oops' }).props.invalidLink, true);
});

test('a failed or unrelated switch cannot continue from a broken family invitation', async () => {
  const screen = invitationScreen({ token: 'oops' });
  screen.render().field.onChangeText('b'.repeat(64));
  const switching = screen.render().switchAction.confirm();
  const request = screen.switches[0];
  request.reject(new Error('Sign-out failed'));
  await assert.rejects(switching, /Sign-out failed/);
  assert.equal(screen.renderGate().props.invalidLink, true);
  Object.assign(screen.auth, { session: null, sessionScope: {}, familySwitch: { ...request.invitation } });
  const invalid = screen.renderGate();
  assert.equal(invalid.props.invalidLink, true);
  assert.equal(invalid.props.href, undefined);
});

function invitationDeadlines(t) {
  const requests = [];
  t.after(() => { for (const controller of requests) controller.abort(); });
  return {
    deadline: (run, message, milliseconds, controller = new AbortController()) => {
      requests.push(controller);
      return withRequestDeadline(run, message, milliseconds, controller);
    },
    expire: () => requests.at(-1).abort(),
  };
}

test('Close immediately retires an invitation check and Back also discards its late result', async () => {
  for (const exit of ['close-before-dispatch', 'close', 'back']) {
    for (const outcome of ['resolve', 'reject']) {
      const screen = invitationScreen();
      screen.render().button('Check invitation').onPress();
      if (exit !== 'close-before-dispatch') {
        await settleInvitation();
        assert.equal(screen.previews.length, 1);
        assert.equal(screen.render().button('Checking invitation…').loading, true);
      }
      if (exit !== 'back') {
        const header = screen.render().header;
        assert.equal(header.closeDisabled, false);
        header.onClose();
        assert.deepEqual(screen.dismissals, ['closed']);
      }
      screen.setFocused(false);
      screen.render();
      await settleInvitation();
      if (exit === 'close-before-dispatch') assert.equal(screen.previews.length, 0);
      const retired = screen.previews[0];
      if (retired) assert.equal(retired.signal.aborted, true);
      screen.setFocused(true);
      const ready = screen.render();
      assert.equal(ready.button('Check invitation').disabled, false);
      ready.button('Check invitation').onPress();
      await settleInvitation();
      retired?.[outcome](outcome === 'resolve' ? joinableInvitation : new Error('Old invitation failed'));
      await settleInvitation();
      assert.equal(screen.render().error, undefined);
      assert.equal(screen.render().button('Join family'), undefined);
      assert.equal(screen.render().button('Checking invitation…').loading, true);
      screen.previews.at(-1).resolve(joinableInvitation);
      await settleInvitation();
      assert.ok(screen.render().button('Join family'));
    }
  }
});

test('invitation review and join preparation release a stalled transport without sending a join', async (t) => {
  for (const phase of ['preview', 'profile', 'plans']) {
    const deadlines = invitationDeadlines(t);
    const profile = Promise.withResolvers();
    const plans = Promise.withResolvers();
    const reader = { id: 'reader', household_id: 'current' };
    let fetchSignal;
    let reads = 0;
    const screen = invitationScreen({
      deadline: deadlines.deadline,
      fetchProfile: (_client, signal) => {
        fetchSignal = signal;
        return phase === 'profile' ? profile.promise : Promise.resolve(reader);
      },
      preparePlanningForFamilyJoin: () => { reads++; return plans.promise; },
    });
    screen.render().button('Check invitation').onPress();
    await settleInvitation();
    if (phase !== 'preview') {
      screen.previews[0].resolve(joinableInvitation);
      await settleInvitation();
      screen.render().button('Join family').onPress();
      await settleInvitation();
    }
    deadlines.expire();
    await settleInvitation();
    assert.equal((phase === 'preview' ? screen.previews[0].signal : fetchSignal).aborted, true);
    assert.equal(screen.render().header.closeDisabled, false);
    assert.equal(screen.render().button('Check invitation').disabled, false);
    assert.equal(screen.render().button('Check join status'), undefined);
    assert.equal(screen.render().button('Join family'), undefined);
    assert.ok(screen.render().error);
    profile.resolve(reader);
    plans.resolve(empty);
    screen.previews[0].resolve(joinableInvitation);
    await settleInvitation();
    assert.equal(reads, phase === 'plans' ? 1 : 0);
    assert.deepEqual(screen.joins, []);
    assert.equal(screen.render().button('Join family'), undefined);
  }
});

test('a timed-out join checks status and ignores a late commit reply', async (t) => {
  const deadlines = invitationDeadlines(t);
  const screen = invitationScreen({ deadline: deadlines.deadline });
  screen.render().button('Check invitation').onPress();
  await settleInvitation();
  screen.previews[0].resolve(joinableInvitation);
  await settleInvitation();
  const join = screen.render().button('Join family').onPress;
  join();
  await settleInvitation();
  deadlines.expire();
  await settleInvitation();
  assert.equal(screen.joins[0].signal.aborted, true);
  assert.equal(screen.render().header.closeDisabled, false);
  assert.match(screen.render().error, /confirm whether you joined/);
  assert.equal(screen.render().button('Join family'), undefined);
  join();
  screen.render().button('Check join status').onPress();
  await settleInvitation();
  assert.equal(screen.joins.length, 1);
  assert.equal(screen.previews[1].token, screen.token);
  screen.joins[0].resolve();
  screen.previews[1].resolve({ ...joinableInvitation, status: 'joined', revision: null });
  await settleInvitation();
  assert.deepEqual(screen.checks, ['membership', 'membership']);
  assert.deepEqual(screen.destinations, []);
  assert.equal(screen.render().button('Join family'), undefined);
  assert.ok(screen.render().button('Go to dashboard'));
});

test('a new invitation or account review retires a join waiting on its profile or device plans', async () => {
  for (const phase of ['profile', 'plans']) {
    const profile = Promise.withResolvers();
    const plans = Promise.withResolvers();
    const reader = { id: 'reader', household_id: 'current' };
    const reads = [];
    const screen = invitationScreen({
      fetchProfile: async () => { reads.push('profile'); return phase === 'profile' ? profile.promise : reader; },
      preparePlanningForFamilyJoin: async () => { reads.push('plans'); return plans.promise; },
    });
    screen.render().button('Check invitation').onPress();
    await settleInvitation();
    screen.previews[0].resolve(joinableInvitation);
    await settleInvitation();
    const oldReview = screen.render();
    oldReview.button('Join family').onPress();
    await settleInvitation();
    assert.deepEqual(reads, phase === 'profile' ? ['profile'] : ['profile', 'plans']);
    assert.equal(screen.render().header.closeDisabled, true);
    await assert.rejects(oldReview.switchAction.confirm(), /Check your invitation/);

    const next = invitationScreen({ token: 'b'.repeat(64) });
    if (phase === 'profile') screen.auth.sessionScope = {};
    else screen.setFocused(false);
    screen.render();
    next.render().button('Check invitation').onPress();
    await settleInvitation();
    const nextReview = { ...joinableInvitation, revision: 'next-reviewed' };
    next.previews[0].resolve(nextReview);
    await settleInvitation();
    if (phase === 'profile') profile.resolve(reader);
    plans.resolve(empty);
    await settleInvitation();
    assert.deepEqual(screen.joins, []);
    assert.deepEqual(reads, phase === 'profile' ? ['profile'] : ['profile', 'plans']);

    next.render().button('Join family').onPress();
    await settleInvitation();
    assert.equal(next.joins.length, 1);
    assert.equal(next.joins[0].token, next.token);
    assert.equal(next.joins[0].revision, nextReview.revision);
    next.joins[0].resolve();
    await settleInvitation();
  }
});

test('a dispatched Family join confirms only the current review and waits for the reader to continue', async () => {
  for (const outcome of ['current', 'blur', 'reopened', 'replacement', 'same-user replacement']) {
    const screen = invitationScreen();
    screen.render().button('Check invitation').onPress();
    await settleInvitation();
    screen.previews[0].resolve(joinableInvitation);
    await settleInvitation();
    screen.render().button('Join family').onPress();
    await settleInvitation();
    assert.equal(screen.joins.length, 1);

    if (outcome === 'blur' || outcome === 'reopened') screen.setFocused(false);
    if (outcome === 'reopened') {
      screen.render();
      screen.setFocused(true);
      screen.render();
    }
    // A replacement can be known to the auth provider before this route rerenders.
    if (outcome === 'replacement') screen.auth.authTask.setUser('replacement');
    if (outcome === 'same-user replacement') screen.auth.authTask.suppress();
    screen.joins[0].resolve();
    await settleInvitation();
    assert.deepEqual(screen.checks, outcome.includes('replacement') ? [] : ['membership'], outcome);
    assert.deepEqual(screen.destinations, [], outcome);
    const result = screen.render();
    if (outcome === 'current') {
      assert.equal(result.header.title, 'Family joined');
      assert.equal(result.joinedText, 'You joined New family');
      assert.equal(result.field, undefined);
      result.button('Go to dashboard').onPress();
      assert.deepEqual(screen.destinations, ['/(tabs)/dashboard']);
      screen.retireCredential();
      result.button('Go to dashboard').onPress();
      assert.deepEqual(screen.destinations, ['/(tabs)/dashboard']);
      assert.equal(screen.render().button('Go to dashboard'), undefined);
    } else {
      assert.equal(result.button('Go to dashboard'), undefined, outcome);
    }
    if (outcome === 'reopened') assert.equal(result.button('Join family'), undefined);
  }
});

test('an inconsistent join response stays unconfirmed and a status check can establish membership', async () => {
  const screen = invitationScreen();
  screen.render().button('Check invitation').onPress();
  await settleInvitation();
  screen.previews[0].resolve(joinableInvitation);
  await settleInvitation();
  screen.render().button('Join family').onPress();
  await settleInvitation();
  screen.joins[0].resolve({ household_id: 'current', role: 'member' });
  await settleInvitation();
  assert.match(screen.render().error, /confirm whether you joined/);
  assert.equal(screen.render().button('Go to dashboard'), undefined);
  screen.render().button('Check join status').onPress();
  await settleInvitation();
  assert.equal(screen.joins.length, 1);
  screen.previews[1].resolve({ ...joinableInvitation, status: 'joined', revision: null });
  await settleInvitation();
  assert.equal(screen.render().joinedText, 'You joined New family');
});

test('a committed Family join cannot redirect after credentials change before the auth event', async () => {
  const screen = invitationScreen();
  screen.render().button('Check invitation').onPress();
  await settleInvitation();
  screen.previews[0].resolve(joinableInvitation);
  await settleInvitation();
  screen.render().button('Join family').onPress();
  await settleInvitation();
  assert.equal(screen.joins.length, 1);

  // Shared storage can change before this screen receives an auth event or rerenders.
  screen.retireCredential();
  screen.joins[0].resolve();
  await settleInvitation();
  assert.deepEqual(screen.checks, []);
  assert.deepEqual(screen.destinations, []);
});

test('an offline Family join settles without queuing and reconnecting requires a fresh review', async () => {
  const wasOnline = onlineManager.isOnline();
  for (const offlineAt of ['confirmation', 'profile response']) {
    const profile = Promise.withResolvers();
    const reads = [];
    const screen = invitationScreen({ fetchProfile: () => { reads.push('profile'); return profile.promise; } });
    try {
      onlineManager.setOnline(true);
      screen.render().button('Check invitation').onPress();
      await settleInvitation();
      screen.previews[0].resolve(joinableInvitation);
      await settleInvitation();
      if (offlineAt === 'confirmation') onlineManager.setOnline(false);
      screen.render().button('Join family').onPress();
      await settleInvitation();
      onlineManager.setOnline(false);
      profile.resolve({ id: 'reader', household_id: 'current' });
      await settleInvitation();
      assert.deepEqual(reads, offlineAt === 'confirmation' ? [] : ['profile']);
      assert.deepEqual(screen.joins, []);
      assert.match(screen.render().error, /Reconnect, then check the invitation again/);
      onlineManager.setOnline(true);
      await settleInvitation();
      assert.deepEqual(screen.joins, []);
      assert.equal(screen.render().button('Join family'), undefined);
      assert.equal(screen.render().button('Check invitation').disabled, false);
    } finally {
      onlineManager.setOnline(wasOnline);
    }
  }
});

test('a lost Family join confirmation offers a read-only status check and recovers an already joined Family', async () => {
  const screen = invitationScreen();
  screen.render().button('Check invitation').onPress();
  await settleInvitation();
  screen.previews[0].resolve(joinableInvitation);
  await settleInvitation();
  const confirm = screen.render().button('Join family').onPress;
  confirm();
  await settleInvitation();
  screen.joins[0].reject(new Error('TypeError: Network request failed'));
  await settleInvitation();
  assert.match(screen.render().error, /confirm whether you joined/);
  assert.deepEqual(screen.checks, ['membership']);
  assert.deepEqual(screen.destinations, []);
  assert.equal(screen.render().button('Join family'), undefined);
  confirm();
  screen.render().button('Check join status').onPress();
  await settleInvitation();
  assert.equal(screen.joins.length, 1);
  assert.equal(screen.previews[1].token, screen.token);
  screen.previews[1].resolve({ ...joinableInvitation, status: 'joined', revision: null });
  await settleInvitation();
  assert.equal(screen.render().button('Join family'), undefined);
  assert.deepEqual(screen.destinations, []);
  screen.render().button('Go to dashboard').onPress();
  assert.deepEqual(screen.destinations, ['/(tabs)/dashboard']);
});

test('confirming a switch retires a stalled preview, and a failed switch allows a fresh review', async () => {
  for (const outcome of ['resolve', 'reject']) {
    const screen = invitationScreen();
    const check = screen.render().button('Check invitation').onPress;
    check();
    await settleInvitation();
    assert.equal(screen.render().button('Checking invitation…').loading, true);
    const switchAction = screen.render().switchAction;
    assert.equal(switchAction.enabled, true);
    const leaving = switchAction.confirm();
    assert.equal(screen.switches[0].invitation.token, screen.token);
    assert.equal(screen.switches[0].isActive(), true);
    assert.equal(screen.render().switchAction.enabled, false);
    check();
    await assert.rejects(switchAction.confirm(), /Check your invitation/);
    assert.equal(screen.previews.length, 1);

    screen.switches[0].reject(new Error('Sign-out failed'));
    await assert.rejects(leaving, /Sign-out failed/);
    const ready = screen.render();
    assert.equal(ready.switchAction.enabled, true);
    assert.equal(ready.button('Check invitation').disabled, false);
    ready.button('Check invitation').onPress();
    await settleInvitation();
    screen.previews[0][outcome](outcome === 'resolve' ? joinableInvitation : new Error('Old request failed'));
    await settleInvitation();
    assert.equal(screen.render().error, undefined);
    assert.equal(screen.render().button('Join family'), undefined);
    assert.equal(screen.render().button('Checking invitation…').loading, true);
    screen.previews[1].resolve(joinableInvitation);
    await settleInvitation();
    assert.ok(screen.render().button('Join family'));
  }
});

test('an offline preview reports reconnect without queuing or disabling the switch', async () => {
  const screen = invitationScreen();
  try {
    onlineManager.setOnline(false);
    screen.render().button('Check invitation').onPress();
    await settleInvitation();
    assert.equal(screen.render().error, 'Reconnect to check the invitation.');
    assert.equal(screen.render().switchAction.enabled, true);
    assert.deepEqual(screen.previews, []);
    const leaving = screen.render().switchAction.confirm();
    assert.equal(screen.switches.length, 1);
    screen.switches[0].resolve();
    await leaving;
  } finally {
    onlineManager.setOnline(true);
  }
  await settleInvitation();
  assert.deepEqual(screen.previews, []);
});

test('confirming a switch before preview dispatch suppresses that read', async () => {
  const screen = invitationScreen();
  const original = screen.render();
  original.button('Check invitation').onPress();
  const leaving = original.switchAction.confirm();
  await settleInvitation();
  assert.deepEqual(screen.previews, []);
  assert.equal(screen.render().error, undefined);
  screen.switches[0].resolve();
  await leaving;
});

test('stale switch confirmations cannot sign out after input or session changes', async () => {
  const screen = invitationScreen();
  const original = screen.render();
  original.field.onChangeText('b'.repeat(64));
  original.field.onChangeText(screen.token);
  assert.equal(screen.render().field.value, screen.token);
  await assert.rejects(original.switchAction.confirm(), /Check your invitation/);
  const beforeSessionChange = screen.render().switchAction;
  screen.auth.sessionScope = {};
  screen.render();
  await assert.rejects(beforeSessionChange.confirm(), /Check your invitation/);
  assert.deepEqual(screen.switches, []);
});

test('joining excludes confirm, and a retired preview cannot launch a join from a stale button', async () => {
  const screen = invitationScreen();
  screen.render().button('Check invitation').onPress();
  await settleInvitation();
  screen.previews[0].resolve(joinableInvitation);
  await settleInvitation();
  const reviewed = screen.render();
  reviewed.button('Join family').onPress();
  await assert.rejects(reviewed.switchAction.confirm(), /Check your invitation/);
  await settleInvitation();
  assert.equal(screen.render().switchAction.enabled, false);
  assert.equal(screen.joins[0].revision, joinableInvitation.revision);
  screen.joins[0].reject(new Error('Join failed'));
  await settleInvitation();

  screen.render().button('Check join status').onPress();
  await settleInvitation();
  screen.previews[1].resolve(joinableInvitation);
  await settleInvitation();
  const ready = screen.render();
  const leaving = ready.switchAction.confirm();
  ready.button('Join family').onPress();
  await settleInvitation();
  assert.equal(screen.joins.length, 1);
  screen.switches[0].reject(new Error('Sign-out failed'));
  await assert.rejects(leaving, /Sign-out failed/);
  ready.button('Join family').onPress();
  await settleInvitation();
  assert.equal(screen.joins.length, 1);
});

test('without a Supabase client, only welcome, guides and preview can mount on web or native', () => {
  for (const platform of ['web', 'ios', 'android']) {
    const { layout, Redirect, WebDetailScene } = loadRoot(platform, null);
    const screen = createElement(unexpected);
    for (const name of ['index', 'preview', 'help', 'privacy', 'terms', 'delete-account']) {
      const scene = layout({ children: screen, route: { name } });
      if (platform === 'web' && !['index', 'preview'].includes(name)) {
        assert.equal(scene.type, WebDetailScene);
        assert.equal(scene.props.children, screen);
      } else assert.equal(scene, screen);
    }
    for (const name of ['(tabs)', '(auth)', 'account/[id]', 'transaction/[id]', 'holdings/index',
      'security/mfa', 'security/delete-account', 'family/accept', 'export/archive', 'dev/data-trust', '+not-found']) {
      const redirect = layout({ children: screen, route: { name } });
      assert.equal(redirect.type, Redirect, `${platform} ${name}`);
      assert.equal(redirect.props.href, '/');
    }
    const recoveryEntry = layout({ children: screen, route: {
      name: '(tabs)', params: { screen: 'accounts', params: reviewRemovedAccountsCommand.href.params },
    } });
    assert.equal(recoveryEntry.type, Redirect);
    assert.equal(recoveryEntry.props.href, '/');
  }
});

test('a signed-out removed-account deep link returns to Accounts without carrying its query through sign-in', () => {
  const task = authFlow.webAuthTask('/accounts', '?reviewRemoved=1&accountId=old-reader-account');
  assert.equal(task, '/accounts');
  assert.equal(authFlow.signedInDestination(null, task, true), '/(tabs)/accounts');
  assert.equal(authFlow.nativeAccountReturnPath('mintea://accounts?reviewRemoved=1'), '/accounts');
});

test('deletion information offers account review and a private status check in configured builds', () => {
  const { layout, AccountAccessScene, ReportingTimeZoneBoundary } = loadRoot('web', {});
  const route = layout({ children: createElement('p', null, 'public resource'), route: { name: 'delete-account' } });
  assert.equal(findElement(route, AccountAccessScene), undefined);
  assert.equal(findElement(route, ReportingTimeZoneBoundary), undefined);

  for (const platform of ['web', 'ios', 'android']) for (const configured of [true, false]) {
    const links = [];
    const authTask = authFlow.createAuthTask();
    authTask.suppress();
    const { default: DeletionInformation } = loadRoute('app/delete-account.tsx', {
      'expo-router': { useFocusEffect: empty, useIsFocused: () => true },
      '../components/ui': { Button: ({ label }) => createElement('button', null, label) },
      '../lib/deletionReceipt': { deletionReceiptLogin: () => null },
      '@tanstack/react-query': { useQueryClient: () => ({}) }, '../lib/usePlanningWorkspace': {},
      '../lib/requestDeadline': { withRequestDeadline },
      'react-native': { Platform: { OS: platform }, ScrollView: pass, View: pass,
        useWindowDimensions: () => ({ width: 320, fontScale: 2 }), Text: ({ accessibilityRole, 'aria-level': level, children }) =>
          createElement(accessibilityRole === 'header' ? `h${level}` : 'p', null, children) },
      'react-native-safe-area-context': { SafeAreaView: pass },
      '../lib/auth': { useAuth: configured ? () => ({ authTask }) : unexpected },
      '../lib/publicResources': publicResources,
      '../lib/supabase': { isSupabaseConfigured: configured },
      '../lib/useDismiss': { useDismiss: () => empty },
      '../components/PublicResources': {
        PublicSupportContact: empty,
        PublicResourceHeader: ({ label }) => createElement('button', { 'aria-label': label }),
        PublicResourceLink: ({ href, label, onPress }) => {
          links.push({ href, onPress });
          return createElement('a', { href: typeof href === 'string' ? href : `${href.pathname}?${new URLSearchParams(href.params)}` }, label);
        },
      },
    });
    const html = renderToStaticMarkup(createElement(DeletionInformation));
    assert.match(html, /<h1>Delete your Mintea account<\/h1>.*<h2>What Mintea removes<\/h2>/);
    assert.match(html, /href="\/help\?topic=sign-in">Sign-in help/);
    assert.match(html, /href="\/privacy">Privacy policy/);
    assert.match(html, /Forgot your password\?.*Continue with Google or Sign in with Apple.*select the same account/);
    assert.match(html, /Previously used Google\? on the web or Used Google on the web\? in the iOS or Android app.*verified email address you used with Google.*Send reset link.*enrolled authenticator/);
    assert.doesNotMatch(html, /<form|<input|confirm=true|mailto:/);
    const review = links.find(({ href }) => href === '/security/delete-account');
    assert.equal(Boolean(review), configured);
    assert.equal(html.includes('<button>Check deletion status</button>'), configured);
    assert.equal(authTask.peek(), null);
    if (review) {
      review.onPress();
      authTask.rememberGuarded(review.href);
      assert.equal(authTask.peek(), '/security/delete-account');
    } else assert.match(html, /use the Mintea app or website where you created your account/);
  }
});

test('the signed-out public guides show the configured contact on web and native', () => {
  const contact = publicResources.getPublicSupportContact({
    publisherName: 'Fixture & Company', email: 'help+mintea@example.test',
  });
  for (const platform of ['web', 'ios', 'android']) for (const support of [null, contact]) {
    let topic;
    const native = {
      Platform: { OS: platform }, ScrollView: pass, View: pass, KeyboardAvoidingView: pass, TextInput: empty,
      Text: ({ accessibilityRole, 'aria-level': level, children }) =>
        createElement(accessibilityRole === 'header' ? `h${level}` : 'p', null, children),
      Pressable: ({ href, children }) => createElement(href ? 'a' : 'div', { href }, children),
      useWindowDimensions: () => ({ width: 320, fontScale: 2 }),
    };
    const router = {
      useFocusEffect: empty, useLocalSearchParams: () => ({ topic }),
      Link: ({ href, asChild, children }) => {
        const url = typeof href === 'string' ? href : href.pathname;
        return asChild ? createElement(children.type, { ...children.props, href: url }) : createElement('a', { href: url }, children);
      },
    };
    const shared = { ...publicResources, getPublicSupportContact: () => support };
    const resources = loadRoute('components/PublicResources.tsx', {
      'expo-router': router, 'react-native': native, '../lib/publicResources': shared,
      '../lib/theme': theme, './BrandMark': { MinteaLockup: empty }, './ui': { DecorativeIcon: empty },
    });
    const modules = {
      'expo-router': router, 'react-native': native, 'react-native-safe-area-context': { SafeAreaView: pass },
      '../lib/auth': { useAuth: unexpected }, '../lib/publicResources': shared, '../lib/guideTopics': guideTopics,
      '../lib/formKeyboard': formKeyboard, '../lib/routeModal': { useRememberRouteModal: () => empty },
      '../lib/supabase': { isSupabaseConfigured: false }, '../lib/theme': theme, '../lib/useDismiss': { useDismiss: () => empty },
      '../lib/workspaceCommands': { workspaceCommands: [] }, './PublicResources': resources,
      '../components/PublicResources': resources, './ui': { DecorativeIcon: empty }, ...billGuideComponents,
      '../components/ui': { Button: empty }, '../lib/deletionReceipt': {}, '../lib/requestDeadline': { withRequestDeadline },
      '../lib/usePlanningWorkspace': {},
    };
    const { Guide } = loadRoute('components/Guide.tsx', modules);
    const { default: DeleteAccount } = loadRoute('app/delete-account.tsx', modules);
    for (const [screen, heading, privacyPolicy] of [
      [createElement(Guide, { kind: 'help' }), 'Account support'],
      [createElement(Guide, { kind: 'privacy' }), 'Privacy contact', true],
      [createElement(DeleteAccount), 'Request account deletion by email'],
    ]) {
      const html = renderToStaticMarkup(screen);
      if (privacyPolicy) assert.match(html, /<h1>Privacy <p>policy<\/p><\/h1>.*Policy revision December 30, 2026/);
      if (!support) {
        assert.doesNotMatch(html, /Published by|mailto:|Open email app|at the address below for our written policies/);
        continue;
      }
      assert.ok(html.includes(`<h2>${heading}</h2>`));
      assert.match(html, /Published by Fixture &amp; Company/);
      assert.match(html, /help\+mintea@example\.test/);
      assert.match(html, /verify your identity.*Wait for instructions before sending any documents.*Never send sign-in or reset links/);
      if (heading === 'Request account deletion by email') {
        assert.match(html, /email this address to request deletion of your Mintea account.*<h2>Before you confirm<\/h2>/);
      }
      assert.match(html, /Service providers outside Canada.*Privacy and Security Lead.*written policies and practices.*help\+mintea@example\.test/);
      if (platform === 'web') assert.match(html, /href="mailto:help%2Bmintea@example\.test"/);
      else assert.match(html, /Open email app/);
    }
    topic = 'sign-in';
    const help = renderToStaticMarkup(createElement(Guide, { kind: 'help' }));
    assert.match(help, /Previously used Google\? on the web or Used Google on the web\? in the iOS or Android app/);
    assert.match(help, /Send reset link.*newest link in the browser or on the device that requested it.*existing account/);
  }
});

test('the web Stack background follows the active Mintea theme before a detail route paints', () => {
  assert.deepEqual(loadRoot('web', {}, unexpected, true).navigationThemes, [{ dark: true, colors: {
    background: '#0D1411', card: 'surface', text: 'text', border: 'border', primary: 'accent', notification: 'negative',
  } }]);
  assert.equal(loadRoot('web', {}).navigationThemes[0].colors.background, '#F5F7F6');
  assert.deepEqual(loadRoot('ios', {}, empty).navigationThemes, []);
});

test('the account deletion confirmation is treated as a sensitive native scene', () => {
  const { layout } = loadRoot('android', {}, empty);
  const screen = createElement(empty);
  const options = (name) => layout({ children: screen, route: { name } }).props;
  assert.equal(options('security/delete-account').sensitive, true);
  assert.equal(options('transaction/new').sensitive, false);
});

test('Android keeps the nested sign-in navigator under one stable host while checking the device lock', () => {
  for (const platform of ['android', 'ios', 'web']) {
    const auth = { isSupabaseConfigured: true };
    const Stack = () => null;
    const Redirect = () => null;
    const View = () => null;
    const { default: AuthLayout } = loadRoute('app/(auth)/_layout.tsx', {
      'react-native': { Platform: { OS: platform }, View },
      'expo-router': { Stack, Redirect },
      '../../lib/supabase': auth,
    });
    const root = AuthLayout();
    if (platform === 'android') {
      assert.equal(root.type, View);
      assert.equal(root.props.collapsable, false);
      assert.equal(root.props.style.flex, 1);
    }
    const navigator = platform === 'android' ? root.props.children : root;
    assert.equal(navigator.type, Stack);
    assert.equal(navigator.props.screenOptions.headerShown, false);
    auth.isSupabaseConfigured = false;
    assert.equal(AuthLayout().type, Redirect);
    assert.equal(AuthLayout().props.href, '/');
  }
});

test('native authenticator enrollment owns its device lock inside saved sign-in recovery', () => {
  for (const platform of ['ios', 'android']) {
    const { layout, SavedSignInBoundary } = loadRoot(platform, {}, empty);
    const enrollment = createElement(empty);
    const route = layout({ children: enrollment, route: { name: 'security/mfa' } });
    // Cover the sensitive editor inside the screen. Wrapping the whole route
    // in DeviceLockScene would disconnect its enrollment cleanup on lock.
    assert.equal(route.type, SavedSignInBoundary, platform);
    assert.equal(route.props.children, enrollment, platform);
  }
});

test('saved sign-in recovery covers private routes but keeps public Help available', () => {
  const { layout, SavedSignInBoundary: RouteBoundary } = loadRoot('web', {});
  const screen = createElement('p', null, 'Private balance');
  for (const name of ['index', '(auth)', '(tabs)', 'family/accept', 'security/mfa', 'security/delete-account']) {
    assert.ok(findElement(layout({ children: screen, route: { name } }), RouteBoundary), name);
  }
  for (const name of ['help', 'privacy', 'terms', 'preview', 'delete-account']) {
    assert.equal(findElement(layout({ children: screen, route: { name } }), RouteBoundary), undefined, name);
  }
});

function savedSignInScreen(platform, initial) {
  const buttons = new Map();
  const slots = [];
  const effects = new Map();
  let cursor, nextEffects, help;
  let restore = initial;
  let path = '/sign-in';
  let focused = true;
  let keydown, hardwareBack;
  function useState(initialState) {
    const slot = cursor++;
    if (!(slot in slots)) slots[slot] = initialState;
    return [slots[slot], (value) => { slots[slot] = value; }];
  }
  function useCallback(callback, deps) {
    const slot = cursor++;
    const prior = slots[slot];
    if (prior && deps.every((value, index) => Object.is(value, prior.deps[index]))) return prior.callback;
    slots[slot] = { callback, deps };
    return callback;
  }
  const native = {
    Platform: { OS: platform }, Keyboard: { dismiss: empty }, Text: pass,
    Pressable: ({ accessibilityRole, accessibilityLabel, children }) => createElement(accessibilityRole === 'link' ? 'a' : 'button',
      { 'aria-label': accessibilityLabel }, children),
    BackHandler: { addEventListener: (_event, callback) => {
      hardwareBack = callback;
      return { remove: () => { hardwareBack = undefined; } };
    } },
  };
  const router = {
    usePathname: () => path,
    Link: (props) => { help = props; return props.children; },
    useFocusEffect: (effect) => { if (focused) nextEffects.set(cursor, effect); cursor++; },
  };
  const { AuthResourceLink } = loadRoute('components/auth/AuthFrame.tsx', {
    'expo-router': router, 'react-native': native, 'react-native-safe-area-context': {}, 'react-native-svg': {},
    '@expo/vector-icons/Ionicons': {}, '../BrandMark': {}, '../ui': {}, '../../lib/theme': {},
    '../../lib/formKeyboard': formKeyboard, '../../lib/authFlow': authFlow, '../../lib/useUnobscuredWindowHeight': {},
    '../../lib/useMotionAllowed': { useMotionAllowed: () => false },
  });
  const { SavedSignInBoundary } = loadRoute('components/SavedSignInBoundary.tsx', {
    react: { useState, useRef: (current) => useState({ current })[0], useCallback },
    'expo-router': router, 'react-native': native, '../lib/auth': { useAuth: () => ({ signInRestore: restore }) },
    './auth/AuthFrame': {
      AuthFrame: ({ title, description, children }) => createElement('main', null,
        createElement('h1', null, title), createElement('p', null, description), children),
      AuthButton: (props) => { buttons.set(props.label, props); return props.label; },
      AuthNotice: pass,
      AuthResourceLink,
    },
  }, { window: {
    addEventListener: (_event, callback) => { keydown = callback; },
    removeEventListener: () => { keydown = undefined; },
  } });
  return {
    buttons,
    help: () => help,
    replaceRestore: (next) => { restore = next; },
    visit: (next) => { path = next; },
    setFocused: (next) => { focused = next; },
    cancelWithBack: () => {
      if (platform !== 'web') return hardwareBack?.() === true;
      let canceled = false;
      keydown?.({ key: 'Escape', preventDefault: () => { canceled = true; } });
      return canceled;
    },
    render() {
      cursor = 0;
      help = undefined;
      buttons.clear();
      nextEffects = new Map();
      const html = renderToStaticMarkup(createElement(SavedSignInBoundary, null, createElement('p', null, 'Private balance')));
      for (const [slot, { effect, cleanup }] of effects) {
        if (nextEffects.get(slot) === effect) continue;
        cleanup?.();
        effects.delete(slot);
      }
      for (const [slot, effect] of nextEffects) if (!effects.has(slot)) effects.set(slot, { effect, cleanup: effect() });
      return html;
    },
  };
}

test('forgetting requires current confirmation, works during Retry, and keeps late failures out of the review', async () => {
  for (const platform of ['web', 'android']) {
    const pendingRetry = Promise.withResolvers();
    const pendingForget = Promise.withResolvers();
    const calls = [];
    const screen = savedSignInScreen(platform, {
      canForget: true,
      retry: () => { calls.push('retry'); return pendingRetry.promise; },
      forget: () => { calls.push('forget'); return pendingForget.promise; },
    });
    assert.match(screen.render(), /Couldn’t restore your sign-in/);
    assert.doesNotMatch(screen.render(), /Private balance/);
    screen.buttons.get('Try again').onPress();
    screen.buttons.get('Forget this sign-in').onPress();
    const confirmation = screen.render();
    assert.match(confirmation, /Forget saved sign-in\?/);
    assert.match(confirmation, /need to sign in again.*Mintea account and data stay intact/);
    assert.deepEqual(calls, ['retry']);
    const canceled = screen.buttons.get('Forget saved sign-in');
    assert.equal(screen.cancelWithBack(), true);
    screen.render();
    screen.buttons.get('Forget this sign-in').onPress();
    screen.render();
    canceled.onPress();
    assert.deepEqual(calls, ['retry']);
    screen.buttons.get('Cancel').onPress();
    screen.render();
    screen.buttons.get('Forget this sign-in').onPress();
    screen.render();
    const confirmationButton = screen.buttons.get('Forget saved sign-in');
    confirmationButton.onPress();
    confirmationButton.onPress();
    assert.deepEqual(calls, ['retry', 'forget']);
    screen.render();
    assert.equal(screen.buttons.get('Cancel').disabled, true);
    pendingRetry.reject(new Error('late private retry detail'));
    pendingForget.reject(new Error('private storage detail'));
    await new Promise((resolve) => setImmediate(resolve));
    assert.match(screen.render(), /Couldn’t forget this sign-in/);
    assert.doesNotMatch(screen.render(), /private retry detail|private storage detail|Check your connection|Private balance/);
    screen.buttons.get('Cancel').onPress();
    assert.match(screen.render(), /Help with sign-in/);
    assert.equal(screen.buttons.get('Try again').loading, false);
  }
});

test('a failed auth link keeps its route visible before local sign-in recovery', () => {
  const screen = savedSignInScreen('web', { afterAuthLink: true, canForget: true, retry: empty, forget: empty });
  for (const path of ['/reset-password', '/auth/callback', '/forgot-password']) {
    screen.visit(path);
    assert.match(screen.render(), /Private balance/, path);
    assert.equal(screen.buttons.has('Forget this sign-in'), false, path);
  }
  screen.visit('/sign-in');
  assert.match(screen.render(), /Couldn’t restore your sign-in/);
  assert.doesNotMatch(screen.render(), /Private balance/);
  assert.equal(screen.buttons.has('Forget this sign-in'), true);
});

test('storage failure keeps Retry, local troubleshooting, and token-free Help available', () => {
  for (const platform of ['web', 'ios']) {
    const retryable = { canForget: false, retry: async () => {}, forget: unexpected };
    const screen = savedSignInScreen(platform, retryable);
    const unavailable = screen.render();
    assert.match(unavailable, /Sign-in storage is unavailable/);
    assert.match(unavailable, platform === 'web' ? /browser site data/ : /Unlock your device/);
    assert.match(unavailable, /Help with sign-in/);
    assert.doesNotMatch(unavailable, /Private balance|Forget this sign-in/);
    assert.equal(screen.buttons.get('Try again').disabled, false);
    assert.equal(screen.help().push, true);
    assert.deepEqual(screen.help().href, { pathname: '/help', params: { topic: 'restore-sign-in' } });

    screen.replaceRestore({ ...retryable, canForget: true });
    screen.render();
    screen.buttons.get('Forget this sign-in').onPress();
    screen.render();
    const staleConfirmation = screen.buttons.get('Forget saved sign-in');
    screen.setFocused(false);
    screen.render();
    staleConfirmation.onPress();
    screen.setFocused(true);
    assert.match(screen.render(), /Couldn’t restore your sign-in/);
    assert.ok(screen.buttons.get('Forget this sign-in'));
    screen.replaceRestore(null);
    assert.match(screen.render(), /Private balance/);
    staleConfirmation.onPress();
  }
});

test('native startup recovery covers the workspace and explains a bounded retry', async () => {
  const screen = savedSignInScreen('ios', {
    startingUp: true, canForget: false, forget: unexpected,
    retry: async () => { throw new Error('device read did not settle'); },
  });
  const waiting = screen.render();
  assert.match(waiting, /Mintea is taking longer to open.*Unlock your device.*Help with sign-in/);
  assert.doesNotMatch(waiting, /Private balance|Forget this sign-in/);
  screen.buttons.get('Try again').onPress();
  await new Promise((resolve) => setImmediate(resolve));
  const stalled = screen.render();
  assert.match(stalled, /Unlock it and reopen Mintea if this continues/);
  assert.doesNotMatch(stalled, /Private balance|device read did not settle/);
  assert.equal(screen.buttons.get('Try again').loading, false);
});

test('sign-in restoration Help renders at 320px while signed out and returns through the existing route', () => {
  const actions = [];
  let hasBack = true;
  let close;
  const router = {
    canGoBack: () => hasBack, back: () => actions.push('back'), replace: (href) => actions.push(href),
  };
  const expo = {
    useRouter: () => router, useFocusEffect: empty, useLocalSearchParams: () => ({ topic: 'restore-sign-in' }),
    Link: pass,
  };
  const { Guide } = loadRoute('components/Guide.tsx', {
    'expo-router': expo, 'react-native': {
      Platform: { OS: 'web' }, ScrollView: pass, View: pass, KeyboardAvoidingView: pass, TextInput: empty, Text: pass,
      Pressable: pass, useWindowDimensions: () => ({ width: 320, fontScale: 2 }),
    }, 'react-native-safe-area-context': { SafeAreaView: pass },
    '../lib/auth': { useAuth: () => ({ session: null, isLoading: true, mfaStatus: 'checking' }) },
    '../lib/guideTopics': guideTopics, '../lib/publicResources': publicResources, '../lib/formKeyboard': formKeyboard,
    '../lib/routeModal': { useRememberRouteModal: () => empty }, '../lib/supabase': { isSupabaseConfigured: true }, '../lib/theme': theme,
    '../lib/useDismiss': loadRoute('lib/useDismiss.ts', {
        'expo-router': { useNavigation: () => ({ isFocused: () => true }), ...expo }, './auth': { useOptionalAuth: () => null },
      }),
    '../lib/workspaceCommands': { workspaceCommands: [] }, './ui': { DecorativeIcon: empty }, ...billGuideComponents,
    './PublicResources': {
      ...recoveryResources, PublicResourceHeader: ({ onClose }) => { close = onClose; return null; }, PublicSupportContact: empty,
    },
  });
  const html = renderToStaticMarkup(createElement(Guide, { kind: 'help' }));
  assert.match(html, /browser allows Mintea to use site data/);
  assert.match(html, /even while offline/);
  assert.doesNotMatch(html, /Reset your password|Private balance/);
  close();
  hasBack = false;
  close();
  assert.deepEqual(actions, ['back', '/']);
});

test('Free Help explains paused signups and links to the demo and free workflows', () => {
  for (const status of ['signed out', 'verified', 'stale']) {
    const session = status === 'signed out' ? null : { user: { id: 'reader' } };
    const links = [];
    const { Guide } = loadRoute('components/Guide.tsx', {
      'expo-router': { useFocusEffect: empty, useLocalSearchParams: () => ({ topic: 'pricing' }),
        Link: ({ href, children }) => { links.push(href); return children; } },
      'react-native': {
        Platform: { OS: 'web' }, ScrollView: pass, View: pass, KeyboardAvoidingView: pass, TextInput: empty, Text: pass,
        Pressable: pass, useWindowDimensions: () => ({ width: 320, fontScale: 1.5 }),
      },
      'react-native-safe-area-context': { SafeAreaView: pass },
      '../lib/auth': { useAuth: () => ({ session, mfaStatus: 'ready', retainingSession: status === 'stale' }) },
      '../lib/guideTopics': guideTopics, '../lib/publicResources': publicResources, '../lib/formKeyboard': formKeyboard,
      '../lib/routeModal': { useRememberRouteModal: () => empty }, '../lib/supabase': { isSupabaseConfigured: true },
      '../lib/theme': theme, '../lib/useDismiss': { useDismiss: () => empty }, '../lib/workspaceCommands': { workspaceCommands },
      './ui': { DecorativeIcon: empty }, ...billGuideComponents,
      './PublicResources': { PublicResourceLink: ({ href, label }) => { links.push(href); return label; },
        PublicResourceHeader: empty, PublicSupportContact: empty },
    });
    const html = renderToStaticMarkup(createElement(Guide, { kind: 'help' }));
    assert.match(html, /New accounts are paused.*sample household without a payment card.*sign in to an existing account/);
    assert.match(html, /In Settings, open Household plan to see Connect availability/);
    assert.match(html, /Mintea Connect is a proposed U\.S\. paid plan.*Public enrollment is closed/);
    assert.ok(links.includes('/terms'));
    assert.equal(links.includes('/preview'), status === 'signed out');
    assert.equal(links.includes('/import'), status === 'verified');
    for (const topic of ['split-purchase', 'organize-purchase', 'manual-rules']) {
      assert.ok(links.some((href) => href?.pathname === '/help' && href.params?.topic === topic), topic);
    }
  }
});

test('Connect terms renders public plan information and recovery links on web, iOS and Android', () => {
  for (const platform of ['web', 'ios', 'android']) {
    const links = [];
    const support = [];
    let dismissFallback;
    const { default: Terms } = loadRoute('app/terms.tsx', {
      'expo-router': { useFocusEffect: empty },
      'react-native': {
        Platform: { OS: platform }, ScrollView: pass, View: pass, Text: pass,
        useWindowDimensions: () => ({ width: platform === 'web' ? 1100 : 390, fontScale: 1 }),
      },
      'react-native-safe-area-context': { SafeAreaView: pass },
      '../lib/useDismiss': { useDismiss: (fallback) => { dismissFallback = fallback; return empty; } },
      '../lib/publicResources': publicResources,
      '../components/PublicResources': {
        PublicResourceHeader: empty,
        PublicResourceLink: ({ href, label }) => { links.push(href); return label; },
        PublicSupportContact: ({ kind }) => { support.push(kind); return null; },
      },
    });
    const html = renderToStaticMarkup(createElement(Terms));
    assert.match(html, /Mintea Connect terms.*Public enrollment is closed/);
    assert.match(html, /Monthly\$4\.99per monthAnnual\$49\.99per year/);
    assert.match(html, /two eligible U\.S\. bank logins.*one completed current balance check.*up to two attempts/);
    assert.match(html, /automatically unless you cancel.*Uninstalling Mintea or deleting your Mintea account does not cancel/s);
    assert.deepEqual(links, ['/help', '/privacy', publicResources.connectAppleEula], platform);
    assert.deepEqual(support, ['terms'], platform);
    assert.equal(dismissFallback, '/', platform);
  }
});

test('a public bill guide exposes provider instructions and a template without an account or a service request', () => {
  for (const [topic, kind, trackedAction, intent] of [
    ['subscriptions', 'cancel', 'View active subscriptions', 'cancel'],
    ['negotiate-bills', 'negotiate', 'View tracked bills', 'compare-prices'],
  ]) {
    for (const status of ['signed out', 'verified', 'stale']) {
      const signedIn = status !== 'signed out';
      const links = [];
      const { Guide } = loadRoute('components/Guide.tsx', {
        'expo-router': { useFocusEffect: empty, useLocalSearchParams: () => ({ topic }),
          Link: ({ href, children }) => { links.push(href); return children; } },
        'react-native': {
          Platform: { OS: 'web' }, ScrollView: pass, View: pass, KeyboardAvoidingView: pass, TextInput: empty, Text: pass,
          Pressable: pass, useWindowDimensions: () => ({ width: 320, fontScale: 1.5 }),
        },
        'react-native-safe-area-context': { SafeAreaView: pass },
        '../lib/auth': { useAuth: signedIn ? () => ({ session: { user: { id: 'reader' } }, mfaStatus: 'ready', retainingSession: status === 'stale' }) : unexpected },
        '../lib/guideTopics': guideTopics, '../lib/publicResources': publicResources, '../lib/formKeyboard': formKeyboard,
        '../lib/routeModal': { useRememberRouteModal: () => empty }, '../lib/supabase': { isSupabaseConfigured: signedIn },
        '../lib/theme': theme, '../lib/useDismiss': { useDismiss: () => empty }, '../lib/workspaceCommands': { workspaceCommands },
        './ui': { DecorativeIcon: empty },
        './PublicResources': { ...recoveryResources, PublicResourceHeader: empty, PublicSupportContact: empty }, ...billGuideComponents,
      });
      const html = renderToStaticMarkup(createElement(Guide, { kind: 'help' }));
      assert.ok(html.includes(`Provider directory for ${kind}`));
      assert.ok(html.includes(`Request template for ${kind}`));
      assert.equal(html.includes(trackedAction), status === 'verified');
      const billLinks = links.filter((href) => href?.pathname === '/(tabs)/bills');
      assert.deepEqual(billLinks, status === 'verified' ? [{ pathname: '/(tabs)/bills', params: { fromOverview: intent } }] : []);
      assert.doesNotMatch(html, /Send private request|Authorize concierge help|Bill help and requests/);
      if (kind === 'cancel') assert.match(html, /Official instructions for apple.*Official instructions for google-play/s);
    }
  }
});

test('score guidance is public and only offers a private journal link to a verified reader', () => {
  for (const state of ['signed out', 'loading', 'stale', 'challenge', 'recovering', 'verified']) {
    const links = [];
    const { Guide } = loadRoute('components/Guide.tsx', {
      'expo-router': { useFocusEffect: empty, useLocalSearchParams: () => ({ topic: 'credit-score' }),
        Link: ({ href, children }) => { links.push(href); return children; } },
      'react-native': {
        Platform: { OS: 'web' }, ScrollView: pass, View: pass, KeyboardAvoidingView: pass, TextInput: empty, Text: pass,
        Pressable: pass, useWindowDimensions: () => ({ width: 320, fontScale: 1.5 }),
      },
      'react-native-safe-area-context': { SafeAreaView: pass },
      '../lib/auth': { useAuth: () => ({
        session: state === 'signed out' ? null : { user: { id: 'reader' } },
        mfaStatus: state === 'challenge' ? 'verify' : 'ready', retainingSession: state === 'stale',
        isLoading: state === 'loading', isRecoveringPassword: state === 'recovering',
      }) },
      '../lib/guideTopics': guideTopics, '../lib/publicResources': publicResources, '../lib/formKeyboard': formKeyboard,
      '../lib/routeModal': { useRememberRouteModal: () => empty }, '../lib/supabase': { isSupabaseConfigured: true },
      '../lib/theme': theme, '../lib/useDismiss': { useDismiss: () => empty }, '../lib/workspaceCommands': { workspaceCommands },
      './ui': { DecorativeIcon: empty }, './PublicResources': { ...recoveryResources, PublicResourceHeader: empty, PublicSupportContact: empty },
      ...billGuideComponents,
      './credit/CreditParts': { OfficialLink: ({ url, label }) => { links.push(url); return label; } },
    });
    const html = renderToStaticMarkup(createElement(Guide, { kind: 'help' }));
    assert.match(html, /Where to get credit scores · CFPB/);
    assert.ok(links.includes('https://www.consumerfinance.gov/ask-cfpb/where-can-i-get-my-credit-scores-en-316/'));
    assert.match(html, /Where can I find my credit score.*bank or credit card app.*does not pull your credit file/s);
    assert.equal(links.includes('/credit'), state === 'verified', state);
    assert.ok(!links.includes(creditReportSite));
  }
});

test('signed-out Help opens disputes, freezes and fraud alerts directly at each bureau', () => {
  for (const OS of ['web', 'ios', 'android']) {
    const links = [];
    const { Guide } = loadRoute('components/Guide.tsx', {
      'expo-router': { useFocusEffect: empty, useLocalSearchParams: () => ({ topic: 'credit-protection' }),
        Link: ({ href, children }) => { links.push(href); return children; } },
      'react-native': {
        Platform: { OS }, ScrollView: pass, View: pass, KeyboardAvoidingView: pass, TextInput: empty, Text: pass,
        Pressable: pass, useWindowDimensions: () => ({ width: 320, fontScale: 2 }),
      },
      'react-native-safe-area-context': { SafeAreaView: pass },
      '../lib/auth': { useAuth: () => ({ session: null, mfaStatus: 'ready' }) },
      '../lib/guideTopics': guideTopics, '../lib/publicResources': publicResources, '../lib/formKeyboard': formKeyboard,
      '../lib/routeModal': { useRememberRouteModal: () => empty }, '../lib/supabase': { isSupabaseConfigured: true },
      '../lib/theme': theme, '../lib/useDismiss': { useDismiss: () => empty }, '../lib/workspaceCommands': { workspaceCommands },
      './ui': { DecorativeIcon: empty }, './PublicResources': { ...recoveryResources, PublicResourceHeader: empty, PublicSupportContact: empty },
      ...billGuideComponents,
      './credit/CreditParts': { OfficialLink: ({ url, label, name }) => createElement('a', { href: url, 'aria-label': name }, label) },
    });
    const html = renderToStaticMarkup(createElement(Guide, { kind: 'help' }));
    assert.match(html, /You do not need a Mintea account/);
    assert.ok(!links.includes('/credit'), OS);
    for (const bureau of creditBureaus) {
      for (const [kind, label] of [['dispute', 'Dispute an error'], ['freeze', 'Freeze or unfreeze'], ['fraud', 'Fraud alert']]) {
        assert.ok(html.includes(`href="${creditResources[bureau][kind]}" aria-label="${label} · ${bureau}"`), `${OS} ${bureau} ${kind}`);
      }
    }
  }
});

test('a direct Help topic brings its answer into view once without overriding a later search', () => {
  for (const os of ['web', 'ios', 'android']) {
    const focused = [], scrolls = [], effects = [], frames = [];
    const doc = { body: {}, activeElement: null, search: {} };
    doc.activeElement = doc.body;
    const question = {
      focus: (opts) => { focused.push(opts); doc.activeElement = question; },
      scrollIntoView: (opts) => scrolls.push(opts),
      measureLayout: (container, measured) => { assert.equal(container, content); measured(0, 510); },
    };
    const content = { contains: (node) => node === doc.search };
    const native = {
      Platform: { OS: os }, ScrollView: 'ScrollView', View: 'View', KeyboardAvoidingView: pass, TextInput: 'TextInput',
      Text: 'Text', Pressable: 'Pressable', useWindowDimensions: () => ({ width: 320, fontScale: 1 }),
      AccessibilityInfo: { sendAccessibilityEvent: (node, event) => { assert.equal(node, question); focused.push(event); } },
    };
    const { Guide } = loadRoute('components/Guide.tsx', {
      react: { useCallback: (fn) => fn, useMemo: (fn) => fn(), useId: () => 'guide',
        useRef: (current) => ({ current }), useState: (value) => [value, empty], useLayoutEffect: empty },
      'expo-router': { useFocusEffect: (effect) => effects.push(effect), Link: pass, useLocalSearchParams: () => ({ topic: 'credit-score' }) },
      'react-native': native, 'react-native-safe-area-context': { SafeAreaView: pass },
      '../lib/auth': { useAuth: unexpected }, '../lib/guideTopics': guideTopics, '../lib/publicResources': publicResources,
      '../lib/formKeyboard': formKeyboard, '../lib/routeModal': { useRememberRouteModal: () => empty },
      '../lib/supabase': { isSupabaseConfigured: false }, '../lib/theme': theme, '../lib/useDismiss': { useDismiss: () => empty },
      '../lib/workspaceCommands': { workspaceCommands }, './ui': { DecorativeIcon: empty },
      './PublicResources': { ...recoveryResources, PublicResourceHeader: empty, PublicSupportContact: empty },
      ...billGuideComponents, './credit/CreditParts': { OfficialLink: empty },
    }, { document: doc, requestAnimationFrame: (fn) => frames.push(fn), cancelAnimationFrame: empty,
      window: {
        addEventListener(type, listener, capture) {
          assert.equal(type, 'keydown');
          assert.ok(!capture, 'The date picker and inline follow-up must handle Escape before Help');
          listener({ key: 'Escape', defaultPrevented: true, preventDefault: unexpected });
        },
        removeEventListener: empty,
      },
    });
    const mount = () => {
      const view = Guide({ kind: 'help' });
      const tree = view.type(view.props);
      findElement(tree, 'Text', (props) => props['aria-level'] === 1).props.ref.current = { focus: unexpected };
      findElement(tree, 'ScrollView').props.ref.current = { scrollTo: (opts) => scrolls.push(opts) };
      findElement(tree, 'View', (props) => !!props.ref).props.ref.current = content;
      findElement(tree, 'Pressable', (props) => props['aria-expanded']).props.ref(question);
      const enter = effects[0];
      const stopKeys = effects[1]();
      enter();
      frames.shift()();
      enter();
      assert.equal(frames.length, 0);
      stopKeys?.();
      effects.length = 0;
    };
    mount();
    assert.deepEqual(focused, os === 'web' ? [{ preventScroll: true }] : ['focus']);
    assert.deepEqual(scrolls, os === 'web' ? [{ block: 'start', behavior: 'instant' }] : [{ y: 510, animated: false }]);
    if (os === 'web') {
      doc.activeElement = doc.search;
      mount();
      assert.equal(scrolls.length, 1);
      assert.equal(doc.activeElement, doc.search);
    }
  }
});

test('compact Help and Privacy put matches before the contact and keep one way to get support', () => {
  for (const [kind, query, answer] of [
    ['help', 'unsubscribe from Mintea emails', 'How do I manage alert emails and Quiet hours?'],
    ['privacy', 'alert emails', 'How do alerts reach me?'],
  ]) {
    const state = [];
    let slot, input, clear, dimensions;
    const { Guide } = loadRoute('components/Guide.tsx', {
      react: { ...require('react'), useState(initial) {
        const index = slot++;
        if (!(index in state)) state[index] = initial;
        return [state[index], (value) => { state[index] = value; }];
      } },
      'expo-router': { useFocusEffect: empty, Link: pass, useLocalSearchParams: () => ({}) },
      'react-native': { Platform: { OS: 'web' }, ScrollView: pass, View: pass, KeyboardAvoidingView: pass, Text: pass,
        useWindowDimensions: () => dimensions, TextInput: (props) => { input = props; return null; },
        Pressable: ({ accessibilityLabel, onPress, children }) => {
          if (accessibilityLabel === 'Clear search') clear = onPress;
          return children;
        } },
      'react-native-safe-area-context': { SafeAreaView: pass },
      '../lib/auth': { useAuth: unexpected }, '../lib/guideTopics': guideTopics, '../lib/publicResources': publicResources,
      '../lib/formKeyboard': formKeyboard, '../lib/routeModal': { useRememberRouteModal: () => empty },
      '../lib/supabase': { isSupabaseConfigured: false }, '../lib/theme': theme, '../lib/useDismiss': { useDismiss: () => empty },
      '../lib/workspaceCommands': { workspaceCommands }, './ui': { DecorativeIcon: empty }, ...billGuideComponents,
      './PublicResources': { PublicResourceHeader: empty, PublicResourceLink: empty, PublicSupportContact: () => '[contact]' },
    });
    function checkOrder(label, answerFirst) {
      slot = 0;
      clear = null;
      const html = renderToStaticMarkup(createElement(Guide, { kind }));
      const [before, after, duplicate] = html.split('[contact]');
      assert.ok(after !== undefined && duplicate === undefined);
      assert.ok((answerFirst ? before : after).includes(label), label);
      if (kind === 'help') assert.ok(after.includes('Known issues'));
    }
    dimensions = { width: 320, fontScale: 1 };
    checkOrder(answer, false);
    input.onChangeText(query);
    checkOrder(answer, true);
    dimensions = { width: 1200, fontScale: 1 };
    checkOrder(answer, false);
    dimensions = { width: 1200, fontScale: 2 };
    checkOrder(answer, true);
    input.onChangeText('unknown-query-7813');
    checkOrder('No matching answers', false);
    clear();
    checkOrder(answer, false);
    assert.equal(input.value, '');
  }
});

test('Escape inside the web guide search closes an answer, clears the query, then dismisses', () => {
  for (const kind of ['help', 'privacy']) {
    const events = [];
    const state = [];
    let index;
    const { Guide } = loadRoute('components/Guide.tsx', {
      react: {
        useCallback: (fn) => fn, useMemo: (fn) => fn(), useId: () => 'guide', useLayoutEffect: empty,
        useRef: (current) => ({ current }), useState(initial) {
          const slot = index++;
          if (!(slot in state)) state[slot] = initial;
          return [state[slot], (value) => { state[slot] = value; }];
        },
      },
      'expo-router': { useFocusEffect: empty, Link: pass, useLocalSearchParams: () => ({}) },
      'react-native': { Platform: { OS: 'web' }, ScrollView: 'ScrollView', View: 'View', TextInput: 'TextInput',
        Text: 'Text', Pressable: 'Pressable', KeyboardAvoidingView: pass, useWindowDimensions: () => ({ width: 390, fontScale: 1 }) },
      'react-native-safe-area-context': { SafeAreaView: pass },
      '../lib/auth': { useAuth: unexpected }, '../lib/guideTopics': guideTopics, '../lib/publicResources': publicResources,
      '../lib/formKeyboard': formKeyboard, '../lib/routeModal': { useRememberRouteModal: () => empty },
      '../lib/supabase': { isSupabaseConfigured: false }, '../lib/theme': theme,
      '../lib/useDismiss': { useDismiss: () => () => events.push('dismiss') },
      '../lib/workspaceCommands': { workspaceCommands }, './ui': { DecorativeIcon: empty },
      './PublicResources': { ...recoveryResources, PublicResourceHeader: empty, PublicSupportContact: empty },
      ...billGuideComponents, './credit/CreditParts': { OfficialLink: empty },
    });
    const render = () => {
      index = 0;
      const view = Guide({ kind });
      const tree = view.type(view.props);
      const field = findElement(tree, 'TextInput').props;
      field.ref.current = { focus: () => events.push('search') };
      findElement(tree, 'Pressable', (props) => props['aria-expanded'])?.props.ref({ focus: () => events.push('question') });
      return field;
    };
    const key = (changes = {}) => render().onKeyPress({ nativeEvent: {
      key: 'Escape', preventDefault: () => events.push('prevent'), ...changes,
    } });
    const query = kind === 'help' ? 'password' : 'delete';
    render().onChangeText(query);
    for (const ignored of [{ key: 'Enter' }, { repeat: true }, { isComposing: true }, { keyCode: 229 }, { defaultPrevented: true }]) key(ignored);
    assert.deepEqual(events, []);
    render().onSubmitEditing();
    key();
    assert.deepEqual(events.splice(0), ['prevent', 'question']);
    assert.equal(render().value, query);
    key();
    assert.deepEqual(events.splice(0), ['prevent', 'search']);
    assert.equal(render().value, '');
    key();
    assert.deepEqual(events, ['prevent', 'dismiss']);
  }
});

test('signed-out credit report Help opens only the public report site on an explicit link', () => {
  for (const [platform, configured] of [['web', false], ['android', true]]) {
    const links = [];
    const expo = {
      useFocusEffect: empty, useLocalSearchParams: () => ({ topic: 'free-credit-reports' }),
      Link: ({ href, target, rel, children }) => {
        links.push({ href, target, rel });
        return createElement('a', { href, target, rel }, children);
      },
    };
    const native = {
      Platform: { OS: platform }, ScrollView: pass, View: pass, KeyboardAvoidingView: pass, TextInput: empty, Text: pass,
      Pressable: pass, useWindowDimensions: () => ({ width: 320, fontScale: 1.5 }), Linking: { openURL: unexpected },
    };
    const creditParts = loadRoute('components/credit/CreditParts.tsx', {
      '../../lib/theme': theme,
      'expo-router': expo, 'react-native': native, 'react-native-svg': {}, '@mintea/core': {},
      '../../lib/choiceKeyboard': choiceKeyboard, '../../lib/useMotionAllowed': {}, '../ui': { Button: unexpected },
    });
    const { Guide } = loadRoute('components/Guide.tsx', {
      'expo-router': expo, 'react-native': native, 'react-native-safe-area-context': { SafeAreaView: pass },
      '../lib/auth': { useAuth: configured ? () => ({ session: null, isLoading: true }) : unexpected },
      '../lib/guideTopics': guideTopics, '../lib/publicResources': publicResources, '../lib/formKeyboard': formKeyboard,
      '../lib/routeModal': { useRememberRouteModal: () => unexpected }, '../lib/supabase': { isSupabaseConfigured: configured },
      '../lib/theme': theme, '../lib/useDismiss': { useDismiss: () => empty }, '../lib/workspaceCommands': { workspaceCommands },
      './ui': { DecorativeIcon: empty }, './PublicResources': { ...recoveryResources, PublicResourceHeader: empty, PublicSupportContact: empty },
      ...billGuideComponents, './credit/CreditParts': creditParts,
    });
    const html = renderToStaticMarkup(createElement(Guide, { kind: 'help' }));
    assert.match(html, /free U\.S\. credit report.*You do not need a Mintea account.*Open AnnualCreditReport\.com/s);
    assert.deepEqual(links.filter(({ href }) => href !== publicResources.publicIssueTracker), [{
      href: 'https://www.annualcreditreport.com/', target: '_blank', rel: 'noopener noreferrer',
    }]);
    assert.doesNotMatch(html, /Credit report testing|Review test access|Send verification text/);
  }
});

test('public Help keeps its close and recovery links large enough without doubling the web close button at text zoom', () => {
  for (const [os, size] of [['ios', 44], ['android', 48], ['web', 44]]) {
    const targets = [];
    const { PublicResourceHeader, PublicResourceLink } = loadRoute('components/PublicResources.tsx', {
      'expo-router': { Link: pass }, '../lib/publicResources': publicResources, '../lib/theme': theme,
      './BrandMark': { MinteaLockup: empty }, './ui': { DecorativeIcon: empty },
      'react-native': { Platform: { OS: os }, Text: pass, View: pass,
        Pressable: (props) => { targets.push(props); return props.children; } },
    });
    renderToStaticMarkup(createElement(PublicResourceHeader, { label: 'Close help', onClose: empty }));
    renderToStaticMarkup(createElement(PublicResourceLink, { href: '/(auth)/forgot-password', label: 'Reset your password' }));
    assert.equal(targets.length, 2);
    if (os === 'web') {
      assert.match(targets[0].className, /(^| )min-h-\[44px\] min-w-\[44px\] /);
      assert.match(targets[1].children[0].props.className, /overflow-wrap:anywhere/);
    } else {
      for (const { className } of targets) assert.ok(className.split(' ').includes(`${os}:min-h-[${size}px]`));
    }
  }
});

test('public sign-in Help offers only the action available for the current auth state', () => {
  const session = { user: { id: 'fictional-reader' } };
  let auth;
  let topic = 'sign-in';
  let from;
  let task;
  let resetHref;
  let canGoBack = true;
  let resume;
  let verificationTarget;
  let close;
  const navigation = [];
  const router = {
    canGoBack: () => canGoBack, back: () => navigation.push('back'), replace: (href) => navigation.push(href),
  };
  const expo = { useRouter: () => router, useFocusEffect: empty, useLocalSearchParams: () => ({ topic, from, task }), Link: pass };
  const { Guide } = loadRoute('components/Guide.tsx', {
    'expo-router': expo,
    'react-native': {
      Platform: { OS: 'web' }, ScrollView: pass, View: pass, KeyboardAvoidingView: pass, TextInput: empty, Text: pass,
      Pressable: ({ accessibilityLabel, onPress, children, className }) => {
        if (accessibilityLabel === 'Continue sign-in verification') {
          resume = onPress;
          verificationTarget = className.split(' ');
        }
        return children;
      },
      useWindowDimensions: () => ({ width: 320, fontScale: 2 }),
    }, 'react-native-safe-area-context': { SafeAreaView: pass },
    '../lib/auth': { useAuth: () => auth },
    '../lib/guideTopics': guideTopics, '../lib/publicResources': publicResources, '../lib/formKeyboard': formKeyboard,
    '../lib/routeModal': { useRememberRouteModal: () => empty }, '../lib/supabase': { isSupabaseConfigured: true }, '../lib/theme': theme,
    '../lib/useDismiss': loadRoute('lib/useDismiss.ts', {
        'expo-router': { useNavigation: () => ({ isFocused: () => true }), ...expo }, './auth': { useOptionalAuth: () => auth },
      }),
    '../lib/workspaceCommands': { workspaceCommands: [] }, './ui': { DecorativeIcon: empty },
    ...billGuideComponents, './PublicResources': {
      ...recoveryResources, PublicSupportContact: empty,
      PublicResourceHeader: ({ onClose }) => { close = onClose; return null; },
      PublicResourceLink: ({ href, label }) => {
        if (label === 'Reset your password') resetHref = href;
        return createElement('a', { href: typeof href === 'string' ? href : href.pathname }, label);
      },
    },
  });
  const render = (kind = 'help') => renderToStaticMarkup(createElement(Guide, { kind }));
  auth = { session: null, isLoading: true, mfaStatus: 'checking' };
  assert.doesNotMatch(render(), /href="\/\(auth\)\/forgot-password"/);
  auth = { session: null, isLoading: false };
  assert.match(render(), /href="\/\(auth\)\/forgot-password">Reset your password/);
  assert.equal(resetHref, '/(auth)/forgot-password');
  auth.authTask = authFlow.createAuthTask(Date.now, '/security/delete-account', {
    location: { pathname: '/security/delete-account', search: '' },
    newId: () => '12345678-1234-4234-8234-123456789abc',
    storage: () => ({ getItem: () => null, setItem: empty, removeItem: empty }),
  });
  task = auth.authTask.prepareWebSignIn();
  render();
  assert.deepEqual(resetHref, { pathname: '/(auth)/forgot-password', params: { task } });
  task = 'unrelated';
  render();
  assert.equal(resetHref, '/(auth)/forgot-password');
  task = undefined;
  for (const mfaStatus of ['checking', 'required', 'unavailable']) {
    auth = { session, isLoading: false, mfaStatus };
    const markup = render();
    assert.match(markup, /href="\/\(auth\)\/verify-mfa">Continue sign-in verification/);
    assert.doesNotMatch(markup, /href="\/\(auth\)\/forgot-password"/);
  }
  auth = { session, isLoading: false, mfaStatus: 'checking', retainingSession: true };
  assert.doesNotMatch(render(), /Continue sign-in verification|Reset your password/);
  auth = { session, isLoading: false, mfaStatus: 'required' };
  topic = 'authenticator';
  assert.match(render(), /Continue sign-in verification/);
  from = 'verification';
  assert.match(render(), /Continue sign-in verification/);
  assert.ok(verificationTarget.includes('ios:min-h-[44px]') && verificationTarget.includes('android:min-h-[48px]'));
  resume();
  auth = { session, isLoading: false, mfaStatus: 'checking' };
  topic = 'sign-in';
  assert.match(render(), /Continue sign-in verification/);
  resume();
  auth = { session, isLoading: false, mfaStatus: 'ready' };
  assert.doesNotMatch(render(), /Continue sign-in verification/);
  close();
  canGoBack = false;
  auth = { session, isLoading: false, mfaStatus: 'required' };
  assert.match(render(), /Continue sign-in verification/);
  resume();
  close();
  assert.deepEqual(navigation, ['back', 'back', 'back', '/(auth)/verify-mfa', '/']);
  from = undefined;
  auth = { session, isLoading: false, mfaStatus: 'ready', isRecoveringPassword: true };
  assert.match(render(), /href="\/\(auth\)\/reset-password">Continue password reset/);

  navigation.length = 0;
  const verified = {
    session, queryViewer: session.user.id, mfaStatus: 'ready', isCurrentSession: () => true,
    authTask: authFlow.createAuthTask(),
  };
  auth = { ...verified, authReturn: { flow: 'oauth', outcome: 'success', invite: null } };
  render();
  close();
  canGoBack = true;
  close();
  assert.deepEqual(navigation, ['/(tabs)/dashboard', 'back']);

  navigation.length = 0;
  canGoBack = false;
  auth = { ...verified, isCurrentSession: () => false };
  render();
  close();
  assert.deepEqual(navigation, []);

  const guardedTask = authFlow.createAuthTask();
  guardedTask.rememberGuarded('/bills');
  for (const state of [
    { session: null, queryViewer: null },
    { isLoading: true, queryViewer: null },
    { isRecoveringPassword: true, queryViewer: null },
    { retainingSession: true, mfaStatus: 'checking' },
    { isSigningOut: true },
    { verificationExit: 'failed', queryViewer: null },
    { authReturn: { flow: 'oauth', outcome: 'success', invite: 'a'.repeat(64) } },
    { authTask: guardedTask },
  ]) {
    auth = { ...verified, ...state };
    render();
    close();
    assert.equal(navigation.pop(), '/', JSON.stringify(state));
  }

  auth = verified;
  from = 'verification';
  render();
  close();
  from = undefined;
  render('privacy');
  close();
  assert.deepEqual(navigation, ['/', '/']);
});

test('the fictional preview remains available without an account check and private destinations stay gated', () => {
  const screen = createElement(empty);
  for (const platform of ['web', 'ios', 'android']) {
    let shortcutListeners = 0;
    const { layout, AccountAccessScene, ReportingTimeZoneBoundary, WebDetailScene } = loadRoot(platform, {}, () => { shortcutListeners++; });
    assert.equal(shortcutListeners, platform === 'web' ? 0 : 1, platform);
    const scene = layout({ children: screen, route: { name: 'preview' } });
    assert.equal(findElement(scene, AccountAccessScene), undefined, platform);
    assert.equal(findElement(scene, ReportingTimeZoneBoundary), undefined);
    const privateScene = layout({ children: screen, route: { name: '(tabs)' } });
    assert.equal(findElement(privateScene, AccountAccessScene).props.keepTabs, platform === 'web');
    assert.equal(findElement(privateScene, WebDetailScene), undefined);
    const detail = layout({ children: screen, route: { name: 'transaction/[id]' } });
    assert.equal(findElement(detail, AccountAccessScene).props.keepTabs, false);
    const boundary = findElement(detail, ReportingTimeZoneBoundary);
    assert.equal(boundary.props.modal, true);
    const loading = findElement(boundary, WebDetailScene);
    if (platform === 'web') {
      assert.equal(loading.props.route, 'transaction/[id]');
      assert.equal(loading.props.children, screen);
    } else assert.equal(loading, undefined);
  }
});

function moveAccessBoundary(useEffect = empty, read) {
  let context;
  const auth = { client: {}, queryViewer: 'reader', mfaStatus: 'ready', sessionScope: {}, retainingSession: false };
  let household = 'family';
  let cursor;
  let renderAgain;
  let effects;
  const hooks = [];
  const makeQueryClient = () => new QueryClient();
  const gate = loadRoute('lib/accountAccessBoundary.tsx', {
    './authFlow': authFlow,
    react: {
      ...require('react'), useContext: () => context, useCallback: cb => cb,
      useMemo(create, deps) {
        const slot = cursor++;
        const prior = hooks[slot];
        if (prior && deps.every((value, index) => Object.is(value, prior.deps[index]))) return prior.value;
        const value = create();
        hooks[slot] = { value, deps };
        return value;
      },
      useState(create) {
        const slot = cursor++;
        hooks[slot] ??= create();
        return [hooks[slot], (value) => { hooks[slot] = value; renderAgain = true; }];
      },
      useRef(current) {
        const slot = cursor++;
        return hooks[slot] ??= { current };
      },
      useLayoutEffect(apply, deps) {
        const slot = cursor++;
        effects.push(() => {
          const prior = hooks[slot];
          if (prior && deps && deps.length === prior.deps?.length &&
              deps.every((value, index) => Object.is(value, prior.deps[index]))) return;
          prior?.dispose?.();
          hooks[slot] = { deps, dispose: apply() };
        });
      },
      useEffect,
      useSyncExternalStore: (_, read) => read(),
    },
    'react-native': { Platform: { OS: 'ios' } },
    'expo-router': { useIsFocused: () => false, useFocusEffect: empty }, '@tanstack/react-query': { QueryClientProvider: pass },
    '../components/ui': {}, '../components/PublicResources': {}, './useInlineFocus': {}, './routeModal': {}, './tabRefresh': {},
    './auth': { useAuth: () => auth },
    './accountAccess': {
      createAccountAccessMonitor, createStatementDestinationSetup, createTransactionMoveRecovery, createTransferAccountSetup,
      createAccountFormReceipt, isAccessRecovery, keepPersonalPlans, verifiedTransactionMoveRecovery,
      readAccountAccess: read ?? (async (_, viewer) => JSON.stringify([household, [[viewer, 'owner']], []])),
    },
  });
  function render() {
    do {
      cursor = 0;
      renderAgain = false;
      effects = [];
      context = gate.AccountAccessQueries({ makeQueryClient, children: null }).props.value;
    } while (renderAgain);
    if (read) {
      const setup = () => gate.AccountAccessScene({ children: null }).props.children[0].props.value;
      context = { ...context, receipt: setup(), transferScene: setup() };
    }
    effects.forEach((apply) => apply());
    return context;
  }
  const pending = { reader: auth.sessionScope, accessRevision: 0, householdId: household,
    request: { id: 'purchase' }, status: 'sending', retrying: false };
  return { auth, render, pending, switchHousehold: () => { household = household === 'family' ? 'other' : 'family'; } };
}

function mountedAccountSetup() {
  const member = { user_id: 'reader', household_id: 'family', role: 'owner' };
  const source = { id: 'checking', owner_user_id: 'reader', household_id: 'family', visibility: 'private', plaid_item_id: null };
  const added = { ...source, id: 'savings' };
  const replies = { household_members: [member], accounts: [source] };
  const client = {
    from(table) {
      return {
        select() { return this; }, order() { return this; }, range() { return this; }, is() { return this; },
        async abortSignal() {
          const result = replies[table];
          return Array.isArray(result) ? { data: result, error: null, status: 200 } : result;
        },
      };
    },
  };
  const boundary = moveAccessBoundary(empty, (_, ...args) => readAccountAccess(client, ...args));
  return { ...boundary, replies, source, added };
}

for (const [condition, restore] of [
  ['an ordinary addition', true], ['an offline retry', true], ['a retry without a change', true],
  ['a financial denial', false], ['a denial while unfocused', false], ['a denial followed by the same account list', false],
]) {
  test('account setup drafts after ' + condition, async t => {
    const { render, auth: { sessionScope }, replies, source, added } = mountedAccountSetup();
    const { monitor } = render();
    t.after(() => monitor.pause());
    await monitor.activate();
    const original = render();
    const { receipt, transferScene, revision, transferSetup } = original;
    assert.notEqual(receipt, transferScene);
    const scope = monitor.verifiedScope();
    const file = { source: { name: 'example.csv' }, sessionScope };
    const transfer = { accountId: source.id, amount: '12.37', notes: 'draft' };
    receipt.rememberStatement('reader', 'family', revision, scope, file);
    const token = transferSetup.begin(transferScene, 'reader', 'family', revision, scope, transfer, sessionScope, 'USD');
    receipt.rememberSimplefinPosting('reader', 'family', sessionScope, 'import', 'pending');
    if (condition === 'an offline retry' || !restore) {
      replies.accounts = restore ? { status: 0, error: new Error('Offline'), data: null }
        : { status: 403, error: { code: '42501', message: 'Sign in again or verify your authenticator to access Mintea.' }, data: null };
      await monitor.verify();
      assert.equal(monitor.getSnapshot().status, 'unavailable');
      // The route may next render only after access has already returned.
      if (condition !== 'a denial while unfocused') render();
      replies.accounts = [source];
    }
    if (condition === 'a retry without a change' || condition === 'a denial followed by the same account list') {
      await monitor.verify();
      assert.equal(monitor.getSnapshot().status, 'ready');
      if (restore) assert.equal(render().receipt, receipt);
    }
    // A delayed save may confirm the added account after the access refusal.
    transferSetup.confirm(token, 'reader', 'family', added.id);
    replies.accounts = [source, added];
    await monitor.verify();
    const current = render();
    assert.equal(current.status, 'ready');
    assert.equal(current.receipt.pendingSimplefinPosting('reader', 'family', sessionScope, 'import'), 'pending');
    const fingerprint = monitor.verifiedScope();
    const statement = current.receipt.statementAfterSetup('reader', 'family', current.revision, fingerprint);
    const payment = current.transferSetup.take(current.transferScene, 'reader', current.revision, fingerprint, sessionScope);
    assert.deepEqual({ statement, payment }, restore
      ? { statement: file, payment: transfer } : { statement: undefined, payment: undefined });
    assert.equal(current.receipt === receipt, restore);
    assert.equal(current.transferScene === transferScene, restore);
    assert.equal(current.transferSetup === transferSetup, restore);
    assert.equal(current.statementDestination === original.statementDestination, restore);
    assert.equal(current.transferSetup.take(current.transferScene, 'reader', current.revision, fingerprint, sessionScope), undefined);
  });
}

test('only the current scene can reconcile a SimpleFIN posting after an access refusal and MFA', async t => {
  const { render, auth, replies, source } = mountedAccountSetup();
  const { sessionScope } = auth;
  const { monitor } = render();
  t.after(() => monitor.pause());
  await monitor.activate();
  const original = render().receipt;
  const saved = receipt => receipt.pendingSimplefinPosting('reader', 'family', sessionScope, 'import');
  original.rememberSimplefinPosting('reader', 'family', sessionScope, 'import', 'first');
  assert.equal(saved(original), 'first');

  replies.accounts = { data: null, status: 403, error: { code: '42501', message: 'Verify your authenticator to access Mintea.' } };
  await monitor.verify();
  assert.equal(monitor.getSnapshot().status, 'unavailable');
  monitor.pause();
  Object.assign(auth, { queryViewer: null, mfaStatus: 'required' });
  const verifying = render();
  assert.equal(saved(verifying.receipt), null);
  assert.notEqual(verifying.monitor, monitor);

  replies.accounts = [source];
  Object.assign(auth, { queryViewer: 'reader', mfaStatus: 'ready' });
  const recheck = render();
  assert.equal(saved(recheck.receipt), null);
  t.after(() => recheck.monitor.pause());
  await recheck.monitor.activate();
  const current = render().receipt;
  assert.notEqual(current, original);
  assert.equal(saved(current), 'first');
  // An old completion cannot discard or overwrite the current request.
  original.clearSimplefinPosting('first');
  assert.equal(saved(current), 'first');
  current.rememberSimplefinPosting('reader', 'family', sessionScope, 'import', 'second');
  original.rememberSimplefinPosting('reader', 'family', sessionScope, 'import', 'late');
  assert.equal(saved(current), 'second');
  assert.equal(saved(original), null);
  assert.equal(current.pendingSimplefinPosting('reader', 'family', {}, 'import'), null);
  assert.equal(current.pendingSimplefinPosting('reader', 'other', sessionScope, 'import'), null);
  assert.equal(current.pendingSimplefinPosting('reader', 'family', sessionScope, 'elsewhere'), null);
  assert.equal(current.pendingSimplefinPosting('other', 'family', sessionScope, 'import'), null);
  current.retireSimplefinPostingOutsideScope('reader', undefined, sessionScope, 'import', JSON.stringify(['other', [], []]));
  assert.equal(saved(current), null);

  current.rememberSimplefinPosting('reader', 'family', sessionScope, 'import', 'third');
  recheck.monitor.pause();
  auth.sessionScope = {};
  const replacement = render();
  t.after(() => replacement.monitor.pause());
  await replacement.monitor.activate();
  assert.equal(saved(render().receipt), null);
  assert.equal(render().receipt.pendingSimplefinPosting('reader', 'family', auth.sessionScope, 'import'), null);
});

test('a confirmed save stays on its own route after denial without accepting a late completion', async t => {
  const { render, auth, replies, source } = mountedAccountSetup();
  const { monitor } = render();
  t.after(() => monitor.pause());
  await monitor.activate();
  const { receipt, transferScene } = render();
  const saved = { viewer: 'reader', householdId: 'family', revision: 0, accountId: source.id, sessionScope: auth.sessionScope };
  const merged = { kind: 'merge', viewer: 'reader', householdId: 'family', revision: 0, accountId: source.id,
    moved: 2, archived: 1, verifiedBalances: 1, bank: 'pending' };
  receipt.complete('new', saved);
  transferScene.report(merged);
  assert.equal(receipt.getSnapshot(), 'new');
  replies.accounts = { data: null, status: 403, error: { code: '42501', message: 'Verify your authenticator to access Mintea.' } };
  await monitor.verify();
  assert.equal(monitor.getSnapshot().status, 'unavailable');
  transferScene.complete('new-property');
  transferScene.report(null);
  replies.accounts = [source];
  await monitor.verify();
  const current = render();
  assert.equal(current.receipt.getSnapshot(), 'new');
  assert.equal(current.receipt.getRecording(), saved);
  assert.equal(current.transferScene.getSnapshot(), null);
  assert.equal(current.transferScene.getOutcome(), merged);
  assert.equal(current.receipt.take('new'), true);
  assert.equal(current.receipt.take('new'), false);
  assert.equal(current.transferScene.take('new-property'), false);
});

test('a hidden import cannot resume after a verified household change and return', async t => {
  const { render, auth, replies, source } = mountedAccountSetup();
  const { monitor } = render();
  t.after(() => monitor.pause());
  await monitor.activate();
  const { receipt } = render();
  const read = scene => scene.pendingSimplefinPosting('reader', 'family', auth.sessionScope, 'import');
  receipt.rememberSimplefinPosting('reader', 'family', auth.sessionScope, 'import', 'pending');
  assert.equal(read(receipt), 'pending');
  // Import stays hidden throughout. No mounted Import effect retires this handle.
  for (const household_id of ['other', 'family']) {
    replies.household_members = [{ user_id: 'reader', household_id, role: 'owner' }];
    replies.accounts = [{ ...source, household_id }];
    await monitor.verify();
    assert.equal(monitor.lastVerifiedHousehold(), household_id);
  }
  assert.equal(read(render().receipt), null);
});

for (const result of ['same household', 'offline retry', 'another household']) {
  test('an account save during a background pause waits for verification (' + result + ')', async t => {
    const { render, replies, source, auth } = mountedAccountSetup();
    const { monitor } = render();
    t.after(() => monitor.pause());
    await monitor.activate();
    const { receipt, transferScene, revision } = render();
    const saved = { viewer: 'reader', householdId: 'family', revision, accountId: source.id, sessionScope: auth.sessionScope };
    const outcome = { kind: 'merge', ...saved, moved: 1, archived: 1, verifiedBalances: 1, bank: 'pending' };
    const hidden = () => {
      assert.equal(receipt.getSnapshot(), null);
      assert.equal(receipt.getRecording(), null);
      assert.equal(receipt.take('new'), false);
      assert.equal(transferScene.getOutcome(), null);
    };

    // Visibility and pagehide may both pause the same request.
    monitor.pause();
    monitor.pause();
    receipt.complete('new', saved);
    transferScene.report(outcome);
    hidden();
    if (result === 'offline retry') {
      replies.accounts = { status: 0, data: null, error: new Error('Offline') };
      await monitor.activate();
      assert.equal(render().status, 'unavailable');
      hidden();
      monitor.pause();
    }
    const pending = Promise.withResolvers();
    replies.accounts = pending.promise;
    const household_id = result === 'another household' ? 'other' : 'family';
    replies.household_members = [{ user_id: 'reader', household_id, role: 'owner' }];
    const check = monitor.activate();
    assert.equal(render().status, result === 'offline retry' ? 'retrying' : 'checking');
    hidden();
    pending.resolve({ status: 200, data: [{ ...source, household_id }], error: null });
    await check;
    const current = render();
    assert.equal(current.status, 'ready');
    if (result === 'another household') {
      hidden();
      assert.equal(current.receipt.getSnapshot(), null);
      assert.equal(current.transferScene.getOutcome(), null);
      return;
    }
    assert.equal(current.receipt.getSnapshot(), 'new');
    assert.equal(current.receipt.getRecording(), saved);
    assert.equal(current.transferScene.getOutcome(), outcome);
    assert.equal(current.receipt.take('new'), true);
    assert.equal(current.receipt.take('new'), false);
  });
}

test('a retired account monitor cannot finish a save for its replacement in the same login', async t => {
  const { render, auth } = mountedAccountSetup();
  const { monitor } = render();
  await monitor.activate();
  const { receipt, transferScene } = render();
  monitor.pause();
  Object.assign(auth, { queryViewer: null, mfaStatus: 'required' });
  render();
  Object.assign(auth, { queryViewer: 'reader', mfaStatus: 'ready' });
  const next = render().monitor;
  t.after(() => next.pause());
  assert.notEqual(next, monitor);
  await next.activate();
  const current = render();
  assert.equal(current.receiptScope, monitor.getSnapshot().receiptScope);
  receipt.complete('new');
  transferScene.report({ kind: 'merge', accountId: 'checking' });
  assert.equal(current.receipt.getSnapshot(), null);
  assert.equal(current.transferScene.getOutcome(), null);
  current.receipt.complete('new-property');
  assert.equal(current.receipt.take('new-property'), true);
});

test('a save confirmed during a routine check still needs its current owner after MFA', async t => {
  const { render, auth, replies, source, added } = mountedAccountSetup();
  const { monitor } = render();
  t.after(() => monitor.pause());
  await monitor.activate();
  replies.accounts = [source, added];
  await monitor.verify();
  replies.accounts = [source];
  await monitor.verify();
  const { receipt, revision } = render();
  assert.equal(revision, 2);
  const saved = { viewer: 'reader', householdId: 'family', revision, accountId: source.id, sessionScope: auth.sessionScope };
  const pending = Promise.withResolvers();
  replies.accounts = pending.promise;
  const refreshing = monitor.verify({ block: true });
  receipt.complete('new', saved);
  assert.equal(receipt.getSnapshot(), null);
  pending.resolve({ status: 200, data: [source], error: null });
  await refreshing;
  assert.equal(receipt.getSnapshot(), 'new');
  monitor.pause();
  Object.assign(auth, { queryViewer: null, mfaStatus: 'required' });
  assert.equal(render().receipt.getSnapshot(), null);
  Object.assign(auth, { queryViewer: 'reader', mfaStatus: 'ready' });
  replies.accounts = [source];
  const next = render().monitor;
  t.after(() => next.pause());
  assert.notEqual(next, monitor);
  await next.activate();
  const verified = render();
  assert.equal(verified.receipt.getRecording(), saved);
  assert.equal(verified.revision, revision);
  const account = { ...source, deleted_at: null, merged_into_account_id: null };
  const resume = row => verifiedOutcomeAccount(verified.receipt.getRecording(), [row], 'reader', verified.revision);
  assert.equal(resume(account), account);
  assert.equal(resume({ ...account, owner_user_id: 'other' }), undefined);
  assert.equal(resume({ ...account, merged_into_account_id: 'another' }), undefined);
});

function watchAccessCache() {
  const effects = [];
  const { render, switchHousehold } = moveAccessBoundary((apply, deps) => {
    // Mount the real cache effects in declaration order, without app timers or navigation.
    if (deps?.some((value) => value instanceof QueryClient)) effects.push(apply);
  });
  const { monitor, cache } = render();
  const requests = [];
  const verify = monitor.verify;
  monitor.verify = (...args) => {
    const request = verify(...args);
    requests.push(request);
    return request;
  };
  const cleanup = effects.map((apply) => apply());
  cache.setQueryData(['profile', 'reader'], { household: 'family' });
  cache.setQueryData(['accounts', 'reader'], []);
  return { monitor, cache, requests, switchHousehold, unmount: () => cleanup.forEach((dispose) => dispose?.()) };
}

test('clearing the retired profile does not start another access check', async () => {
  const { monitor, cache, requests, switchHousehold, unmount } = watchAccessCache();
  await monitor.activate();
  switchHousehold();
  await monitor.verify();
  assert.notEqual(monitor.getSnapshot().cache, cache);
  unmount();
  assert.equal(cache.getQueryData(['profile', 'reader']), undefined);
  assert.equal(requests.length, 1);
});

test('late account invalidation from an obsolete cache cannot recheck its replacement', async () => {
  const { monitor, cache, requests, switchHousehold, unmount } = watchAccessCache();
  await monitor.activate();
  switchHousehold();
  await monitor.verify();
  assert.notEqual(monitor.getSnapshot().cache, cache);
  await cache.invalidateQueries({ queryKey: ['accounts'] });
  assert.equal(requests.length, 1);
  unmount();
});

test('the current cache still rechecks account invalidation and profile removal', async () => {
  const { monitor, cache, requests, unmount } = watchAccessCache();
  await monitor.activate();
  await cache.invalidateQueries({ queryKey: ['accounts'] });
  assert.equal(requests.length, 1);
  await requests[0];
  cache.removeQueries({ queryKey: ['profile'] });
  assert.equal(requests.length, 2);
  await requests[1];
  assert.equal(monitor.getSnapshot().status, 'ready');
  assert.equal(monitor.getSnapshot().cache, cache);
  unmount();
});

test('temporary MFA failure hides a pending move until the same session and household verify', async () => {
  const { auth, render, pending } = moveAccessBoundary();
  const monitor = render().monitor;
  await monitor.activate();
  const original = render();
  const store = original.transactionMoveRecovery;
  assert.equal(store.replace('purchase', null, pending), true);
  assert.equal(store.read('purchase'), pending);

  auth.retainingSession = true;
  auth.mfaStatus = 'checking';
  monitor.pause();
  assert.equal(render().transactionMoveRecovery.read('purchase'), null);
  assert.equal(store.read('purchase'), null);

  auth.retainingSession = false;
  auth.mfaStatus = 'unavailable';
  auth.queryViewer = null;
  const failed = render();
  assert.notEqual(failed.monitor, monitor);
  assert.equal(failed.transactionMoveRecovery.read('purchase'), null);
  assert.equal(failed.transactionMoveRecovery.replace('another', null, pending), false);
  assert.equal(failed.transactionMoveRecovery.replace('purchase', pending, { ...pending, status: 'checking' }), false);
  const settled = { ...pending, status: 'unconfirmed' };
  assert.equal(failed.transactionMoveRecovery.replace('purchase', pending, settled), true);
  assert.equal(failed.transactionMoveRecovery.read('purchase'), null);

  auth.queryViewer = 'reader';
  auth.mfaStatus = 'ready';
  const reverifying = render();
  assert.notEqual(reverifying.monitor, failed.monitor);
  assert.equal(reverifying.transactionMoveRecovery.read('purchase'), null);
  await reverifying.monitor.activate();
  const restored = render();
  assert.notEqual(restored.cache, original.cache);
  assert.notEqual(restored.transferSetup, original.transferSetup);
  assert.notEqual(restored.statementDestination, original.statementDestination);
  assert.equal(restored.transactionMoveRecovery.read('purchase'), settled);
  restored.monitor.pause();
});

test('a verified household change or replacement login retires the old pending move', async () => {
  for (const scope of ['household', 'household after MFA failure', 'session']) {
    const { auth, render, pending, switchHousehold } = moveAccessBoundary();
    const monitor = render().monitor;
    await monitor.activate();
    const original = render().transactionMoveRecovery;
    assert.equal(original.replace('purchase', null, pending), true);
    if (scope === 'session') {
      monitor.pause();
      auth.sessionScope = {};
      await render().monitor.activate();
    } else {
      if (scope === 'household after MFA failure') {
        monitor.pause();
        Object.assign(auth, { queryViewer: null, mfaStatus: 'unavailable' });
        assert.equal(render().transactionMoveRecovery.read('purchase'), null);
        Object.assign(auth, { queryViewer: 'reader', mfaStatus: 'ready' });
      }
      switchHousehold();
      const current = render().monitor;
      await current.activate();
      await current.verify({ block: true });
      assert.equal(render().transactionMoveRecovery.read('purchase'), null);
      switchHousehold();
      await current.verify({ block: true });
    }
    const replacement = render();
    assert.equal(replacement.transactionMoveRecovery.read('purchase'), null, scope);
    assert.equal(original.replace('purchase', pending, { ...pending, status: 'confirmed' }), false);
    assert.equal(original.read('purchase'), null, scope);
    replacement.monitor.pause();
  }
});

test('web tab checks hide the contents, badge and search while leaving the selected navigator registered', () => {
  const authTask = authFlow.createAuthTask();
  const viewer = { user: { id: 'viewer' } };
  const reader = { session: viewer, queryViewer: 'viewer', mfaStatus: 'ready', authTask };
  const auth = { useAuth: () => reader };
  const expo = { useIsFocused: () => true, useFocusEffect: empty, useRouter: () => ({}), Redirect: () => 'sign in' };
  const navigation = [];
  let focusedRoute;
  const focusedExpo = {
    ...expo,
    usePathname: () => '/budget',
    useFocusEffect: (effect) => { focusedRoute = effect; },
    useRouter: () => ({ replace: (href) => navigation.push(href) }),
  };
  const status = { cache: {}, revision: 0, status: 'ready' };
  const ui = { Button: ({ label }) => label, ErrorNotice: ({ message }) => message, Loading: ({ label }) => label };
  const gate = loadRoute('lib/accountAccessBoundary.tsx', {
    './authFlow': authFlow,
    'expo-router': expo, 'react-native': { Platform: { OS: 'web' }, View: pass, Text: pass, ScrollView: pass },
    '@tanstack/react-query': { QueryClientProvider: pass }, '../components/ui': ui,
    '../components/PublicResources': recoveryResources, './useInlineFocus': {},
    './auth': auth, './tabRefresh': {}, './routeModal': { RouteFocusProvider: pass }, './accountAccess': {
      createAccountFormReceipt, createStatementDestinationSetup, createTransactionMoveRecovery, createTransferAccountSetup, isAccessRecovery,
      verifiedTransactionMoveRecovery,
      createAccountAccessMonitor: () => ({
        getSnapshot: () => status, subscribe: empty, lastVerifiedHousehold: () => 'household',
      }),
    },
  });
  const { RequireAuth } = loadRoute('components/RequireAuth.tsx', {
    './auth/VerificationExit': { PendingVerification: ui.Loading },
    'expo-router': focusedExpo, '../lib/supabase': { isSupabaseConfigured: true }, '../lib/auth': auth,
    '../lib/accountAccessBoundary': gate, 'react-native': { Platform: { OS: 'web' } }, './ui': ui,
    '../lib/webSignInRecovery': webRecovery,
  });
  let route = { name: 'budget' };
  let unsupportedZone = false;
  const Tabs = Object.assign(({ screenLayout, tabBar }) => createElement('section', null,
    'selected navigator', screenLayout({ route, children: createElement('p', null, 'private spending') }),
    tabBar({ state: { routes: [route], index: 0 } })), { Screen: empty });
  const { default: TabLayout } = loadRoute('app/(tabs)/_layout.tsx', {
    'react-native': { Platform: { OS: 'web' } },
    'expo-router': { ...expo, Tabs }, '../../lib/theme': theme,
    '../../lib/accountAccessBoundary': gate, '../../lib/breakpoints': { useBreakpoint: () => ({}) },
    '../../lib/useAdoptDeviceTimezone': { useAdoptDeviceTimezone: empty },
    '../../components/TabScene': { TabScene: pass }, '../../components/RequireAuth': { RequireAuth },
    '../../components/ReportingTimeZoneBoundary': { ReportingTimeZoneBoundary: ({ children }) => unsupportedZone ? 'calendar recovery' : children },
    '../../lib/appDestinations': appDestinations,
    '../../components/AppNavigation': { AppNavigation: () => 'private unread badge' },
    '../../components/overview/OverviewPrivacyProvider': { OverviewPrivacyProvider: pass },
    '../../components/navigation/WorkspaceSearch': { WorkspaceSearchProvider: ({ children }) => [
      children, createElement(gate.TabContent, { key: 'panel' }, 'private search') ] },
  });
  const render = () => renderToStaticMarkup(createElement(gate.AccountAccessQueries, { makeQueryClient: () => ({}) },
    createElement(gate.AccountAccessScene, { keepTabs: true }, createElement(TabLayout))));
  assert.match(render(), /selected navigator.*private spending.*private unread badge.*private search/);
  reader.isSigningOut = true;
  for (const phase of ['ready', 'checking', 'unavailable']) {
    status.status = phase;
    const exiting = render();
    assert.match(exiting, /selected navigator.*Signing out/);
    assert.doesNotMatch(exiting, /private|Check account deletion status|Switch account/);
  }
  status.status = 'ready';
  reader.isSigningOut = false;
  assert.match(render(), /selected navigator.*private spending.*private unread badge.*private search/);
  unsupportedZone = true;
  assert.match(render(), /selected navigator.*calendar recovery/);
  assert.doesNotMatch(render(), /private spending/);
  route = { name: 'settings' };
  assert.match(render(), /selected navigator.*private spending/);
  unsupportedZone = false;
  route = { name: 'budget' };
  for (const phase of ['checking', 'unavailable', 'retrying']) {
    status.status = phase;
    const html = render();
    assert.match(html, /selected navigator/);
    assert.doesNotMatch(html, /private/);
    assert.match(html, phase === 'unavailable' ? /Could not verify account access/ : /Checking account access/);
    if (phase === 'checking') assert.doesNotMatch(html, /Sign out|Check account deletion status/);
    else assert.match(html, /Switch account.*Sign out here.*Check account deletion status.*href="\/help">Help.*href="\/privacy">Privacy policy/);
  }
  status.status = 'ready';
  reader.mfaStatus = 'checking';
  reader.retainingSession = true;
  const refreshing = render();
  assert.match(refreshing, /selected navigator.*Checking your sign-in/);
  assert.doesNotMatch(refreshing, /private/);
  for (const phase of ['checking-slow', 'unavailable', 'retrying']) {
    status.status = phase;
    const delayed = render();
    assert.match(delayed, /selected navigator.*Switch account.*Sign out here/);
    assert.doesNotMatch(delayed, /private|Check account deletion status|Try again/);
  }
  status.status = 'ready';
  reader.retainingSession = false;
  assert.doesNotMatch(render(), /selected navigator|private/);
  reader.mfaStatus = 'ready';
  reader.session = null;
  assert.equal(render(), 'Checking your sign-in…');
  focusedRoute();
  assert.deepEqual(navigation, ['/(auth)/sign-in']);
  assert.equal(authTask.peek(), '/budget');

  const { FinishSignIn } = loadRoute('components/auth/FinishSignIn.tsx', {
    'expo-router': focusedExpo, 'react-native': { Platform: { OS: 'web' } },
    '../../lib/auth': auth, '../../lib/authFlow': authFlow, '../ui': ui,
  });
  reader.session = viewer;
  authTask.setUser(viewer.user.id);
  reader.finishAuthTask = (id) => ({ path: authTask.take(id) });
  reader.mfaStatus = 'required';
  renderToStaticMarkup(createElement(FinishSignIn));
  focusedRoute();
  assert.deepEqual(navigation, ['/(auth)/sign-in']);
  assert.equal(authTask.peek(), '/budget');
  reader.mfaStatus = 'ready';
  renderToStaticMarkup(createElement(FinishSignIn));
  focusedRoute();
  assert.deepEqual(navigation, ['/(auth)/sign-in', '/(tabs)/budget']);
  assert.equal(authTask.peek(), null);

  // The session callback runs before the sign-out promise resolves.
  for (const status of ['switch-account', 'signed-out']) {
    let reloads = 0;
    const browser = {
      location: { pathname: '/budget', search: '', hash: '', reload() { reloads++; } },
      navigator: { onLine: true }, localStorage: { getItem: () => null }, addEventListener() {}, removeEventListener() {},
    };
    authTask.setUser(viewer.user.id);
    reader.session = null;
    void authTask.endSession(status, async () => {
      authTask.suppress();
      authTask.setUser(null);
      webRecovery.noteWebSignOut('session-key', status, () => reader.session === null, browser);
    });
    assert.equal(render(), 'Checking your sign-in…');
    focusedRoute();
    assert.deepEqual(navigation.at(-1), { pathname: '/(auth)/sign-in', params: { status } });
    assert.equal(authTask.peek(), null);
    browser.location.pathname = '/sign-in';
    browser.location.search = `?status=${status}`;
    webRecovery.recoverSignedOutWebLogin(browser);
    assert.equal(reloads, 1);
    // Back to a protected entry cannot revive its private content or rearm recovery.
    browser.location.pathname = '/budget';
    assert.equal(render(), 'Checking your sign-in…');
    focusedRoute();
    browser.location.pathname = '/sign-in';
    webRecovery.recoverSignedOutWebLogin(browser);
    assert.equal(reloads, 1);
  }
});

test('slow and failed account access offer public help and review safe exits before ending a session', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const platform of ['web', 'ios', 'android']) {
    const events = [];
    const controls = new Map();
    const state = [];
    const effects = [];
    let cursor = 0;
    let back;
    let escape;
    let request = Promise.withResolvers();
    let sessionScope = {};
    const authTask = authFlow.createAuthTask();
    authTask.setUser('reader');
    let accessRead = Promise.withResolvers();
    const cache = { clear: () => events.push('clear') };
    const inspector = createAccountAccessMonitor({ initialCache: cache, read: () => accessRead.promise, replaceCache: () => cache });
    const initialCheck = inspector.activate();
    const monitor = { ...inspector, verify(options) { events.push(['verify', options]); return inspector.verify(options); } };
    const readContext = () => ({ ...monitor.getSnapshot(), monitor, managed: true });
    const native = { Platform: { OS: platform } };
    const inlineFocus = loadRoute('lib/useInlineFocus.ts', { 'react-native': native });
    function target(label) { return { focus: () => events.push(['focus', label]), label }; }
    function useEffect(effect, deps) {
      const index = cursor++;
      const previous = state[index];
      if (previous && deps.every((value, i) => Object.is(value, previous.deps[i]))) return;
      effects.push(() => { previous?.cleanup?.(); state[index] = { deps, cleanup: effect() }; });
    }
    const { AccountAccessScene } = loadRoute('lib/accountAccessBoundary.tsx', {
      './authFlow': authFlow,
      react: {
        Activity: pass, createContext: () => ({ Provider: pass }), useCallback: (callback) => callback,
        useContext: readContext, useMemo: (make) => make(),
        useEffect, useLayoutEffect: useEffect,
        useRef: (initial) => state[cursor++] ??= { current: initial },
      },
      'expo-router': {
        useIsFocused: () => true, useFocusEffect: empty,
        useRouter: () => ({ replace: (href) => events.push(href), push: (href) => events.push(['open', href]) }),
      },
      'react-native': {
        ...native, ScrollView: pass,
        View: ({ children, ...props }) => { if (props.onAccessibilityEscape) escape = props; return children; },
        BackHandler: { addEventListener: (_name, handler) => { back = handler; return { remove: () => { back = undefined; } }; } },
        AccessibilityInfo: { sendAccessibilityEvent: (node, event) => events.push([event, node.label]) },
        Text: ({ ref, children }) => { if (ref) ref.current = target(children); return children; },
      },
      '@tanstack/react-query': {}, './tabRefresh': {}, './routeModal': {},
      './accountAccess': { createAccountFormReceipt, isAccessRecovery },
      '../components/PublicResources': recoveryResources, './useInlineFocus': inlineFocus,
      './auth': { useAuth: () => ({
        sessionScope,
        session: { user: { email: 'private@example.test' } },
        signOut: async () => { await request.promise; authTask.setUser(null); },
        authTask: { ...authTask, endSession: (status, signOut) => { events.push(['end', status]); return authTask.endSession(status, signOut); } },
      }) },
      '../components/ui': {
        Button: ({ ref, label, onPress, disabled, loading }) => {
          if (ref) ref.current = target(label);
          controls.set(label, { onPress, disabled, loading });
          return label;
        },
        ErrorNotice: ({ message }) => message,
        Loading: ({ label }) => label,
      },
    });
    let mounted;
    let mountedKey;
    let privateContent;
    effects.length = 0;
    function render() {
      cursor = 0;
      controls.clear();
      escape = undefined;
      const scene = AccountAccessScene({ children: 'private data', keepTabs: platform === 'web' });
      privateContent = scene.props.children[0].props.children.props;
      const recovery = scene.props.children[1]?.props.children;
      if (mounted !== recovery?.type || mountedKey !== recovery?.key) {
        for (const hook of state) hook?.cleanup?.();
        state.length = 0;
        mounted = recovery?.type;
        mountedKey = recovery?.key;
      }
      const text = renderToStaticMarkup(recovery ?? null);
      for (const effect of effects.splice(0)) effect();
      return text;
    }
    const covered = () => platform === 'web' ? Boolean(privateContent.value.blocked) : privateContent.mode === 'hidden';
    const status = platform === 'ios' ? 'signed-out' : 'switch-account';
    const opener = status === 'signed-out' ? 'Sign out on this device' : 'Switch account';
    const confirmation = status === 'signed-out' ? 'Sign out' : 'Switch account';
    const prompt = status === 'signed-out' ? 'Sign out of Mintea?' : 'Switch accounts?';
    assert.equal(render(), 'Checking account access…');
    assert.equal(covered(), true);
    t.mock.timers.tick(1_499);
    assert.equal(render(), 'Checking account access…');
    t.mock.timers.tick(1);
    const slow = render();
    assert.match(slow, /Checking account access.*Switch account.*Sign out.*href="\/help">Help/);
    assert.doesNotMatch(slow, /private data|private@example\.test|Try again|Check account deletion status/);
    assert.equal(covered(), true);
    controls.get(opener).onPress();
    assert.match(render(), /Other devices stay signed in.*Cancel/);
    accessRead.resolve('same scope');
    await initialCheck;
    assert.match(render(), /Other devices stay signed in.*Cancel/);
    assert.equal(covered(), true);
    const canceledSlowExit = controls.get(confirmation).onPress;
    controls.get('Cancel').onPress();
    assert.equal(render(), '');
    assert.equal(covered(), false);
    canceledSlowExit();
    assert.ok(events.every(([kind]) => kind !== 'end'));

    events.length = 0;
    accessRead = Promise.withResolvers();
    const failureAfterInitial = inspector.verify({ block: true });
    accessRead.reject(new Error('Offline'));
    await failureAfterInitial;
    accessRead = Promise.withResolvers();
    const initial = render();
    assert.doesNotMatch(initial, /private data|private@example\.test/);
    assert.match(initial, /href="\/help">Help.*href="\/privacy">Privacy policy/);
    assert.deepEqual(events, [['focus', 'Could not verify account access.']]);
    controls.get('Try again').onPress();
    controls.get('Check account deletion status').onPress();
    assert.deepEqual(events.slice(-2), [['verify', { block: true }], ['open', { pathname: '/security/delete-account', params: { resume: '1' } }]]);
    const checking = render();
    assert.match(checking, /Checking account access.*Switch account.*Sign out/);
    assert.equal(controls.get('Checking access…').loading, true);
    assert.doesNotMatch(checking, /private data|private@example\.test/);
    controls.get(opener).onPress();
    render();
    const interruptedConfirm = controls.get(confirmation).onPress;
    inspector.pause();
    accessRead = Promise.withResolvers();
    void inspector.activate();
    // Both lifecycle events can run before React renders the recovery again.
    interruptedConfirm();
    assert.ok(events.every(([kind]) => kind !== 'end'));
    const resumed = render();
    assert.match(resumed, /Checking account access.*Switch account.*Sign out/);
    assert.doesNotMatch(resumed, /Cancel|private data/);
    assert.equal(platform === 'web' ? privateContent.value.blocked : privateContent.mode === 'hidden', true);
    interruptedConfirm();
    assert.ok(events.every(([kind]) => kind !== 'end'));

    controls.get(opener).onPress();
    const reviewed = render();
    assert.match(reviewed, /unsaved drafts.*savings goals or scenarios kept only for this session.*You’ll keep synced goals/);
    assert.equal(reviewed.includes('plans saved on this device'), platform !== 'web');
    assert.match(reviewed, /Other devices stay signed in.*You can sign out offline.*Cancel/);
    assert.match(reviewed, platform === 'web' ? /You’ll sign out in all tabs at this Mintea web address/ : /You’ll sign out on this device/);
    if (status === 'switch-account') assert.match(reviewed, /Connect to the internet to sign in with another account/);
    accessRead.reject(new Error('Still offline'));
    await inspector.verify();
    assert.match(render(), /Other devices stay signed in.*Cancel/);
    accessRead = Promise.withResolvers();
    const retry = inspector.verify({ block: true });
    assert.match(render(), /Other devices stay signed in.*Cancel/);
    assert.deepEqual([...controls.keys()], ['Cancel', confirmation]);
    assert.deepEqual(events.at(-1), ['focus', platform === 'web' ? 'Cancel' : prompt]);
    const staleConfirm = controls.get(confirmation).onPress;
    const cancel = () => {
      if (platform === 'android') assert.equal(back(), true);
      else if (platform === 'ios') escape.onAccessibilityEscape();
      else escape.onKeyUp({ key: 'Escape', preventDefault() {}, stopPropagation() {} });
    };
    cancel();
    render();
    assert.deepEqual(events.at(-1), ['focus', opener]);
    staleConfirm();
    assert.ok(events.every(([kind]) => kind !== 'end'));

    controls.get(opener).onPress();
    render();
    const replacedConfirm = controls.get(confirmation).onPress;
    staleConfirm();
    sessionScope = {};
    assert.match(render(), /Checking access.*Switch account.*Sign out/);
    replacedConfirm();
    assert.ok(events.every(([kind]) => kind !== 'end'));

    controls.get(opener).onPress();
    render();
    const expiredConfirm = controls.get(confirmation).onPress;
    accessRead.resolve('changed scope');
    await retry;
    assert.match(render(), /Other devices stay signed in.*Cancel/);
    assert.equal(covered(), true);
    cancel();
    expiredConfirm();
    assert.equal(render(), '');
    assert.equal(covered(), false);
    accessRead = Promise.withResolvers();
    const failure = inspector.verify();
    accessRead.reject(new Error('Offline again'));
    await failure;
    assert.match(render(), /Try again.*Switch account.*Sign out/);
    expiredConfirm();
    assert.ok(events.every(([kind]) => kind !== 'end'));

    accessRead = Promise.withResolvers();
    const lastRetry = inspector.verify({ block: true });
    controls.get(opener).onPress();
    render();
    const confirm = controls.get(confirmation).onPress;
    confirm();
    confirm();
    render();
    assert.equal(controls.get('Cancel').disabled, true);
    assert.equal(controls.get(confirmation).loading, true);
    cancel();
    assert.doesNotMatch(render(), /Try again|Check account deletion status/);
    assert.equal(events.filter(([kind]) => kind === 'end').length, 1);
    // Access can be restored while the credential store is still committing
    // the exit. Neither the current scene nor a second financial scene may open.
    accessRead.resolve('same scope');
    await lastRetry;
    assert.match(render(), /Other devices stay signed in.*Cancel/);
    assert.equal(platform === 'web' ? privateContent.value.blocked : privateContent.mode === 'hidden', true);
    const other = AccountAccessScene({ children: 'another private scene', keepTabs: false });
    assert.equal(other.props.children[0].props.children.props.mode, 'hidden');
    request.reject(new Error('private sign-out failure'));
    await new Promise((resolve) => setImmediate(resolve));
    const failed = render();
    assert.match(failed, /Couldn’t sign out/);
    assert.doesNotMatch(failed, /private sign-out failure/);
    assert.equal(controls.get('Cancel').disabled, false);
    request = Promise.withResolvers();
    controls.get(confirmation).onPress();
    request.resolve();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(events.slice(-3), [['end', status], 'clear', { pathname: '/(auth)/sign-in', params: { status } }]);
    sessionScope = {};
    authTask.setUser('next reader');
    assert.equal(render(), '');
    confirm();
    assert.equal(events.filter((event) => Array.isArray(event) && event[0] === 'end').length, 2);
  }
});

test('a guarded web entry returns to a blank transaction form after sign-in without copying the old address', () => {
  const href = new URL('https://example.test/transaction/new?accountId=old&amount=500&returnTo=https%3A%2F%2Fother.test#secret');
  const id = '14e14691-77c0-4955-a858-f7c588015922';
  const stored = new Map();
  const authTask = authFlow.createAuthTask(Date.now, null, {
    location: href, newId: () => id, storage: () => ({
      getItem: (key) => stored.get(key) ?? null,
      setItem: (key, value) => { stored.set(key, value); },
      removeItem: (key) => { stored.delete(key); },
    }),
  });
  const reader = { session: null, mfaStatus: 'ready', authTask };
  const replaced = [];
  let focus;
  const expo = {
    usePathname: () => href.pathname,
    useFocusEffect: (callback) => { focus = callback; },
    useRouter: () => ({ replace(value) { replaced.push(value); } }),
  };
  const auth = { useAuth: () => reader };
  const native = { Platform: { OS: 'web' } };
  const ui = { Loading: ({ label }) => label };
  const { RequireAuth } = loadRoute('components/RequireAuth.tsx', {
    './auth/VerificationExit': { PendingVerification: ui.Loading },
    'expo-router': expo, 'react-native': native, '../lib/auth': auth, '../lib/supabase': { isSupabaseConfigured: true },
    '../lib/accountAccessBoundary': { useTabAccess: () => null }, './ui': ui,
    '../lib/webSignInRecovery': webRecovery,
  }, { window: { location: href } });
  assert.equal(renderToStaticMarkup(createElement(RequireAuth, null, 'Private form')), 'Checking your sign-in…');
  focus();
  const signIn = { pathname: '/(auth)/sign-in', params: { task: id } };
  assert.deepEqual(replaced, [signIn]);
  assert.deepEqual(authTask.peek(), { kind: 'add-transaction' });
  assert.doesNotMatch(JSON.stringify([...stored]), /accountId|amount|returnTo|secret/);

  const { FinishSignIn } = loadRoute('components/auth/FinishSignIn.tsx', {
    'expo-router': expo, 'react-native': native, '../../lib/auth': auth, '../../lib/authFlow': authFlow, '../ui': ui,
  });
  authTask.beginWebSignIn(new URL(`https://example.test/sign-in?task=${id}`));
  authTask.setUser('reader');
  reader.session = { user: { id: 'reader' } };
  reader.finishAuthTask = (id) => ({ path: authTask.take(id) });
  renderToStaticMarkup(createElement(FinishSignIn));
  focus();
  assert.deepEqual(replaced, [signIn, '/transaction/new']);
  assert.equal(authTask.peek(), null);
  assert.equal(stored.size, 0);
});

const landingLink = loadRoute('components/landing/LandingLink.web.tsx', {
  'expo-router': { Link: ({ asChild, push, href, children }) => {
    assert.equal(asChild, true);
    assert.equal(push, true);
    const path = typeof href === 'string' ? href : `${href.pathname.replace('/(tabs)', '')}?${new URLSearchParams(href.params)}`;
    return createElement(children.type, { href: path, ...children.props, onPress: unexpected });
  } },
});

const publicCompany = loadRoute('components/landing/PublicCompany.web.tsx', {
  '../../lib/publicResources': publicResources, './LandingLink.web': landingLink, './MoneyStories.web': { Arrow: empty },
});

const featureModules = {
  './featureGuide': featureGuide,
  './FeatureExamples.web': loadRoute('components/landing/FeatureExamples.web.tsx', {
    '@mintea/core': { ...money, ...dates }, '../../lib/sample': sample, './sampleGraph': graph,
  }),
  './FeatureIndex.web': loadRoute('components/landing/FeatureIndex.web.tsx', {
    './featureGuide': featureGuide, './LandingLink.web': landingLink,
    './FeatureJournal.web': loadRoute('components/landing/FeatureJournal.web.tsx', {
      '../../assets/mintea-mark.json': require('../apps/mintea/assets/mintea-mark.json'),
    }),
  }),
  './FeatureMotion.web': loadRoute('components/landing/FeatureMotion.web.tsx', {
    '../../assets/mintea-mark.json': require('../apps/mintea/assets/mintea-mark.json'),
  }),
};

function loadRitual(react = require('react'), globals = {}) {
  return loadRoute('components/landing/RitualScene.web.tsx', {
    react, '../BrandMark': { MinteaMark: empty },
    '../../lib/theme': { useTheme: () => ({ preference: 'system' }) }, '../../lib/themePreference': themePreference,
    './sampleGraph': graph, '../../lib/sample': sample,
    '@mintea/core': { ...budget, ...money, ...dates },
  }, globals);
}

const ritual = loadRitual();
const initialSampleState = (initial) => [typeof initial === 'function' ? initial() : initial, unexpected];

function loadLanding(overrides = {}, globals = {}) {
  return loadRoute('components/landing/LandingPage.web.tsx', {
    'expo-router': { useFocusEffect: empty },
    '../../lib/appDestinations': appDestinations,
    '../../lib/modalRouteFocus': modalRouteFocus,
    '../../lib/plot': plot,
    '../../lib/publicResources': { getPublicSupportContact: () => null },
    './LandingLink.web': landingLink,
    './PublicCompany.web': publicCompany,
    './PurchasePlanner.web': { PurchasePlanner: () => 'purchase calculator' },
    '../../landing.css': {}, './features.css': {}, '../BrandMark': { MinteaMark: empty }, './RitualScene.web': ritual,
    './sampleGraph': graph, '../../lib/sample': sample,
    '@mintea/core': { ...money, ...dates },
    './MoneyStories.web': { Arrow: empty, MoneyStories: () => 'interactive examples' },
    './HowItWorks.web': { HowItWorks: () => 'tour' },
    './FinalTeaScene.web': { FinalTeaScene: () => 'closing scene' },
    ...overrides,
  }, globals).LandingPage;
}

test('Ritual keeps fictional amounts hidden across views and ignores vertical or cancelled swipes', () => {
  const states = [];
  let cursor = 0;
  const { RitualPhone } = loadRitual({
    useId: () => 'spark', useMemo: (make) => make(),
    useRef(initial) { return states[cursor++] ??= { current: initial }; },
    useState(initial) {
      const index = cursor++;
      states[index] ??= initial;
      return [states[index], (next) => { states[index] = next; }];
    },
  });
  const { edits } = sample.landingSample('/preview?section=bills&basket=1&paid=music');
  function render(current = edits) {
    cursor = 0;
    const tree = RitualPhone({ edits: current });
    return {
      html: renderToStaticMarkup(tree),
      press: (name) => findElement(tree, 'button', props => props['aria-label'] === name ||
        Array.isArray(props.children) && props.children.includes(name)).props.onClick(),
      swipe: findElement(tree, 'div', props => props.className === 'mt-phone-pages').props,
    };
  }
  assert.match(render().html, /Net worth.*\$76,502\.68.*\+\$4,519\.45 in 30 days.*Income.*\$6,496\.00/);
  assert.equal(render().swipe['aria-live'], undefined, 'shared edits are announced by the interactive example');
  assert.equal(render().swipe['aria-label'], 'Today preview');
  render().press('Hide phone amounts');
  assert.doesNotMatch(render().html, /\$|mt-phone-chart|in 30 days/);
  assert.match(render().html, /role="status">Phone amounts hidden<\/span>/);
  assert.match(render().html, /class="mt-phone-leaf"[^>]+aria-hidden="true"/);
  assert.equal(render().html.match(/<span aria-hidden="true">•••••<\/span>/g).length, 4);
  render().press('Bills');
  assert.match(render().html, /Upcoming bills.*•••••.*3 due/);
  assert.doesNotMatch(render().html, /\$|Radio Wave/);
  render().press('Show phone amounts');
  assert.doesNotMatch(render().html, /Phone amounts hidden|•••••|mt-phone-leaf/);
  assert.match(render().html, /\$1,920\.99.*Beacon Internet/);
  const start = { isPrimary: true, pointerType: 'touch', pointerId: 4, clientX: 60, clientY: 55 };
  for (const [dx, dy, cancelled] of [[4, 3, false], [60, 80, false], [56, 4, true]]) {
    const { swipe } = render();
    swipe.onPointerDown(start);
    if (cancelled) swipe.onPointerCancel();
    swipe.onPointerUp({ ...start, clientX: start.clientX + dx, clientY: start.clientY + dy });
    assert.match(render().html, /Upcoming bills/);
  }
  const { swipe } = render();
  swipe.onPointerDown(start);
  swipe.onPointerUp({ ...start, clientX: 115 });
  assert.match(render().html, /June budget.*\$781\.90.*Across 7 categories.*\$2,763\.10 of \$3,545\.00 spent.*Groceries.*\$120\.42/);
  const initial = sample.createSampleEdits();
  assert.match(render(initial).html, /Left in category plans.*\$868\.32.*Excludes \$86\.42 to review.*\$2,676\.68 of \$3,545\.00 spent/);
  render().press('Hide phone amounts');
  assert.doesNotMatch(render(initial).html, /\$|mt-phone-budget/);
  assert.match(render(initial).html, /Excludes unassigned spending/);
  assert.match(render().html, /Across 7 categories/);
  assert.doesNotMatch(render().html, /\$|mt-phone-budget/);
  render().press('Show phone amounts');
  render().press('Today');
  assert.match(render().html, /Good morning, Alex/);
});

test('Ritual stops off screen and in hidden tabs without resetting a manual pause', () => {
  const doc = new EventTarget();
  const desk = { ownerDocument: doc };
  const states = [];
  let cursor = 0, intersect, cleanup, disconnected = false;
  const { RitualScene } = loadRitual({
    useRef: () => ({ current: desk }),
    useState(initial) {
      const index = cursor++;
      states[index] ??= initial;
      return [states[index], (value) => { states[index] = value; }];
    },
    useEffect(setup) { cleanup ??= setup(); },
  }, {
    IntersectionObserver: class {
      constructor(receive) { intersect = (isIntersecting) => receive([{ isIntersecting }]); }
      observe(node) { assert.equal(node, desk); }
      disconnect() { disconnected = true; }
    },
  });
  const render = () => {
    cursor = 0;
    return RitualScene({ edits: sample.createSampleEdits() });
  };
  assert.equal(render().props['data-paused'], false);
  intersect(false);
  assert.equal(render().props['data-paused'], true);
  doc.hidden = true;
  doc.dispatchEvent(new Event('visibilitychange'));
  intersect(true);
  assert.equal(render().props['data-paused'], true);
  doc.hidden = false;
  doc.dispatchEvent(new Event('visibilitychange'));
  assert.equal(render().props['data-paused'], false);
  findElement(render(), 'button', props => props['aria-label'] === 'Pause morning animation').props.onClick();
  intersect(false);
  intersect(true);
  assert.equal(render().props['data-paused'], true);
  cleanup();
  assert.equal(disconnected, true);
});

test('Ritual respects reduced motion, has a pause control, and stays out of sign-out recovery', () => {
  const css = readFileSync(new URL('../apps/mintea/landing.css', import.meta.url), 'utf8');
  assert.match(css, /@media \(prefers-reduced-motion: no-preference\) \{\s*\.mt-photo svg path \{ animation: mt-steam/);
  assert.match(css, /\.mt-ritual\[data-paused=true\].*\.mt-desk::after \{ animation-play-state: paused;/);
  const Landing = loadLanding();
  const home = renderToStaticMarkup(createElement(Landing));
  assert.match(home, /Mintea appearance.*Use system appearance.*Light appearance.*Dark appearance/);
  assert.match(home, /ritual-mint-tea-v1\.webp.*Pause morning animation/);
  assert.match(home, /href="#morning".*id="morning".*href="\/preview\?section=accounts"/);
  const exit = renderToStaticMarkup(createElement(Landing, { isAuthenticated: true, interruptedSignOut: true }));
  assert.doesNotMatch(exit, /ritual-mint-tea|mt-phone|#morning/);
});

test('narrow Welcome balances text scaling with reachable account and demo controls', () => {
  const css = readFileSync(new URL('../apps/mintea/landing.css', import.meta.url), 'utf8');
  const phone = css.split('@media (max-width: 700px)')[1].split('@media (max-width: 580px)')[0];
  const smallPhone = css.split('@media (max-width: 375px)')[1].split('@media (max-height: 498px)')[0];
  const landscape = css.split('@media (max-height: 498px) and (min-width: 620px)')[1];
  assert.match(landscape, /\.mt-hero \{[^}]*align-items: start;/);
  assert.match(css, /container: landing \/ inline-size;/);
  assert.match(css, /@container landing \(max-width: 61rem\) \{[\s\S]*?\.mt-topbar > nav \{ display: none; \}/);
  assert.match(landscape, /@container landing \(max-width: 30rem\) \{[\s\S]*?\.mt-hero \{ grid-template-columns: minmax\(0, 1fr\); \}/);
  assert.match(landscape, /\.mt-hero h1 \{ font-size: 1\.5rem; line-height: 1\.12; \}/);
  assert.match(landscape, /\.mt-intro p \{ line-height: 1\.36; \}/);
  assert.match(css, /@container landing \(max-width: 27rem\) \{[^}]*\.mt-account \.mt-plain \+ \.mt-pill \{ display: none; \}/);
  assert.match(css, /@container landing \(max-width: 13rem\) \{\s*\.mt-hero h1 \{ font-size: 1\.75rem; \}\s*\.mt-balance \{ width: calc\(100% - 8px\);/);
  // An aspect ratio on the clipping parent hid the period buttons on
  // short screens. The artwork supplies the minimum height in the same row.
  const art = css.match(/\.mt-art \{([^}]*)\}/)?.[1] ?? '';
  assert.doesNotMatch(art, /aspect-ratio:/);
  assert.match(css, /\.mt-art::before \{[^}]*grid-area: 1 \/ 1;[^}]*aspect-ratio:/);
  assert.match(css, /\.mt-balance \{[^}]*grid-area: 1 \/ 1;/);
  assert.match(phone, /\.mt-account \.mt-pill \{ min-height: 44px; font-size: \.875rem;/);
  assert.match(phone, /\.mintea-landing :is\(\.mt-green, \.mt-hero-secondary\) \{ min-height: 50px;/);
  assert.match(css, /\.mintea-landing :is\(\.mt-green, \.mt-hero-secondary\) \{ font-size: \.9375rem;/);
  assert.match(landscape, /\.mt-hero :is\(\.mt-green, \.mt-hero-secondary\) \{ min-height: 44px;/);
  assert.match(smallPhone, /@container landing \(max-width: 27rem\) \{[\s\S]*?\.mt-actions\[data-entry-actions\] \{ display: grid; grid-template-columns: minmax\(0, \.94fr\) minmax\(0, 1\.06fr\);/);
  assert.match(smallPhone, /@container landing \(max-width: 22rem\) \{\s*\.mt-actions\[data-entry-actions\] \{ display: grid; grid-template-columns: minmax\(0, 1fr\);/);
  assert.match(css, /\.mintea-landing \.mt-hero-secondary:is\(:hover, :focus-visible\) \{[^}]*border-color: var\(--green\);/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{\s*\.mintea-landing, \.mintea-landing \*[^}]*transition: none !important;[^}]*animation: none !important;[^}]*scroll-behavior: auto !important;/);
  assert.match(css, /\.mt-intro p \{ font-size: 1\.0625rem;/);
  assert.match(smallPhone, /\.mt-hero h1 \{ font-size: clamp\(2\.5rem, 12\.75vw, 3\.375rem\);/);
  const welcome = renderToStaticMarkup(createElement(loadLanding()));
  const header = welcome.match(/<header[^>]*>.*?<\/header>/)?.[0] ?? '';
  assert.match(header, /href="\/sign-in"[^>]*>Sign in/);
  assert.doesNotMatch(header, /mode=sign-up/);
  assert.match(welcome, /<h1 id="headline"[^>]*>.*?<\/h1>.*?href="\/preview"[^>]*>Try the demo/);
  assert.match(welcome, /New accounts are paused\. <a href="\/sign-in\?mode=sign-up"[^>]*>Check signup status/);
  assert.equal((welcome.match(/href="\/sign-in\?mode=sign-up"/g) ?? []).length, 1);
});

test('Welcome describes the demo separately from signup and uses the resolved theme for chart inspection', () => {
  const Landing = loadLanding();
  for (const configured of [true, false]) {
    const page = renderToStaticMarkup(createElement(Landing, { configured }));
    const hero = page.match(/<section class="mt-shell mt-hero"[^>]*>.*?<\/section>/)?.[0] ?? '';
    assert.match(hero, /href="\/preview"[^>]*class="mt-pill mt-green"[^>]*aria-describedby="demo-note"[^>]*>Try the demo/);
    assert.match(page, /stroke="var\(--spark-line\)"/);
    assert.match(page, /fill="var\(--spark-line\)" stroke="var\(--surface\)"/);
    if (configured) {
      assert.match(hero, /Your money,<br\/> in a <em>minute\.<\/em>/);
      assert.match(hero, /Check your spending, see upcoming bills.*tea cools/);
      assert.match(hero, /data-entry-actions="".*Try the demo.*href="\/sign-in"[^>]*class="mt-pill mt-hero-secondary"[^>]*>Sign in/);
      assert.match(hero, /class="mt-demo-note mt-signup-note">New accounts are paused\. <a href="\/sign-in\?mode=sign-up"[^>]*>Check signup status/);
      assert.match(hero, /id="demo-note"[^>]*>Explore a fictional household\. No sign-in needed\./);
    } else {
      assert.doesNotMatch(hero, /data-entry-actions|Check signup status|Bank linking/);
      assert.match(hero, /id="demo-note"[^>]*>Explore a fictional household\. No account needed to try the demo\./);
    }
  }
  for (const interruptedSignOut of [true, false]) {
    const page = renderToStaticMarkup(createElement(Landing, { isAuthenticated: true, interruptedSignOut }));
    assert.doesNotMatch(page, /href="\/sign-in\?mode=sign-up"|demo-note/);
    if (interruptedSignOut) {
      assert.match(page, /<div class="mt-account"><a [^>]*class="mt-pill"[^>]*>Finish signing out/);
      assert.match(page, /<div class="mt-actions"><a href="\/dashboard"[^>]*class="mt-pill mt-green"[^>]*>Finish signing out/);
      assert.doesNotMatch(page, /href="\/preview"|class="mt-balance"|interactive examples|closing scene/);
    } else {
      assert.match(page, /<div class="mt-actions"><a href="\/dashboard"[^>]*class="mt-pill mt-green"[^>]*>Open app<\/a><a href="\/preview"[^>]*class="mt-plain"[^>]*>Try the demo/);
    }
  }
});

test('Pricing shows only the current free household plan and keeps account actions scoped to sign-in state', () => {
  const Landing = loadLanding();
  const page = (props) => renderToStaticMarkup(createElement(Landing, props));
  for (const [props, action] of [[{}, /href="\/sign-in"[^>]*>Sign in/],
    [{ isAuthenticated: true }, /href="\/dashboard"[^>]*data-landing-account="open-app"[^>]*>Open app/],
    [{ authPending: true }, null]]) {
    const html = page(props);
    assert.equal((html.match(/href="#pricing"/g) ?? []).length, 2, 'full and compact navigation');
    const section = html.match(/<section [^>]*id="pricing"[^>]*>.*?<\/section>/)?.[0] ?? '';
    assert.match(section, /tabindex="-1" aria-labelledby="pricing-title"/i);
    assert.match(section, /Mintea Free.*\$0.*per household.*per month.*No trial or payment card/);
    assert.match(section, /without a bank login.*Import statements.*Split transactions.*save rules for private manual accounts/);
    assert.match(section, /href="\/help\?topic=import"[^>]*data-landing-pricing=""[^>]*>Import a CSV from Monarch Money or Rocket Money/);
    assert.equal(/href="\/preview"[^>]*data-landing-pricing=""[^>]*>Try the demo/.test(section), !props.isAuthenticated && !props.authPending);
    assert.match(section, /Share a budget.*separate login.*private.*export.*CSV/);
    assert.match(section, /optional.*New bank links and SimpleFIN imports are paused.*import statement files for free/);
    assert.doesNotMatch(section, /mode=sign-up|Check signup status/);
    assert.doesNotMatch(section, /checkout|4\.99|49\.99|forever|free trial|unlimited/i);
    if (action) assert.match(section, action);
    else assert.doesNotMatch(section, /href="\/(?:sign-in|dashboard)/);
  }
  for (const props of [{ configured: false }, { isAuthenticated: true, interruptedSignOut: true }]) {
    assert.doesNotMatch(page(props), /id="pricing"|href="#pricing"/);
  }
});

test('the public FAQ answers what Mintea costs and how to get started', () => {
  const Landing = loadLanding();
  const page = renderToStaticMarkup(createElement(Landing));
  const faq = /<details><summary>How much does Mintea cost\?<span[^>]*><\/span><\/summary><p>([^<]+)<\/p><\/details>/.exec(page)?.[1];
  assert.match(faq, /free to use today.*New accounts are paused.*try the demo without a payment card/);
  assert.match(faq, /Start with a statement import or a manual account.*Rules can organize activity in private manual cash, bank or credit card accounts.*export your records/);
  assert.match(faq, /Bank connections are optional.*SimpleFIN Bridge is a separate paid service/);
  const bank = /<details><summary>Do I have to connect my bank\?<span[^>]*><\/span><\/summary><p>([^<]+)<\/p><\/details>/.exec(page)?.[1];
  assert.match(bank, /Add balances and transactions by hand or import a CSV, OFX, QFX, QBO or CAMT\.053 file/);
  assert.match(bank, /transaction CSV from Monarch Money or Rocket Money/);
  assert.match(bank, /New bank connections and reconnecting are paused.*status or disconnect/);
  assert.match(page, /New invitations and joining a Family are paused.*older link.*Family → People/);
});

test('compact Welcome navigation opens its section links and dismisses with focus in the right place', () => {
  const listeners = new Map();
  const effects = [];
  const focus = [];
  const buttonNode = { focus: () => focus.push('Menu') };
  const linkNode = {};
  const menuElement = { contains: (target) => target === buttonNode || target === linkNode };
  let open = false;
  const LandingPage = loadLanding({ react: {
    useState: () => [open, (next) => { open = next; }],
    useRef: (current) => ({ current }),
    useCallback: (fn) => fn,
    useId: () => 'compact-menu',
    useEffect: (effect) => effects.push(effect),
  } }, { document: {
    addEventListener: (event, callback) => listeners.set(event, callback),
    removeEventListener: (event) => listeners.delete(event),
    getElementById: (id) => ({ focus: (options) => focus.push([id, options]) }),
  } });
  const header = findElement(LandingPage({}), 'header');
  const navigation = Children.toArray(header.props.children).at(-1).type;
  effects.length = 0;
  let cleanup;
  function render(showAbout = true, showPricing = true) {
    cleanup?.();
    const menu = navigation({ showAbout, showPricing });
    menu.props.ref.current = menuElement;
    const button = findElement(menu, 'button');
    const panel = findElement(menu, 'nav');
    button.props.ref.current = buttonNode;
    cleanup = effects.splice(0).map((effect) => effect()).find(Boolean);
    return { menu: menu.props, button: button.props, panel: panel.props };
  }

  let view = render();
  assert.equal(view.button['aria-controls'], view.panel.id);
  assert.equal(view.button['aria-expanded'], false);
  assert.equal(view.panel.hidden, true);
  view.button.onClick();
  view = render();
  assert.equal(view.button['aria-expanded'], true);
  assert.equal(view.panel.hidden, false);
  const links = (panel) => {
    const { type, props } = panel.children;
    return Children.toArray(type(props).props.children);
  };
  assert.deepEqual(links(view.panel).map(({ props }) => props.href), ['#features', '#how', '#pricing', '#questions', '#about']);
  assert.deepEqual(links(render(false).panel).map(({ props }) => props.href), ['#features', '#how', '#pricing', '#questions']);
  assert.deepEqual(links(render(false, false).panel).map(({ props }) => props.href), ['#features', '#how', '#questions']);

  view.menu.onBlur({ currentTarget: menuElement, relatedTarget: linkNode });
  assert.equal(open, true);
  const faq = links(view.panel).find(({ props }) => props.href === '#questions');
  faq.props.onClick({ metaKey: true });
  assert.deepEqual(focus, []);
  assert.equal(open, true);
  faq.props.onClick({ currentTarget: { hash: '#questions' } });
  assert.deepEqual(focus, [['questions', { preventScroll: true }]]);
  assert.equal(render().panel.hidden, true);
  assert.equal(listeners.size, 0);

  render().button.onClick();
  let handled = false;
  render().menu.onKeyDown({ key: 'Escape', preventDefault: () => { handled = true; } });
  assert.ok(handled);
  assert.equal(focus.at(-1), 'Menu');
  assert.equal(render().panel.hidden, true);
  render().button.onClick();
  render();
  listeners.get('pointerdown')({ target: buttonNode });
  assert.equal(open, true);
  listeners.get('pointerdown')({ target: {} });
  assert.equal(render().panel.hidden, true);
});

test('the signed-out marketing page publishes About and its public routes only with a validated publisher and mailbox', () => {
  const page = (publisherName, email) => {
    const LandingPage = loadLanding({ '../../lib/publicResources': {
      getPublicSupportContact: () => publicResources.getPublicSupportContact({ publisherName, email }),
    } });
    return renderToStaticMarkup(createElement(LandingPage));
  };
  const visible = page('  Fixture & Company LLC  ', 'help+mintea@example.test');
  const about = visible.match(/<section[^>]+id="about"[\s\S]*?<\/section>/)?.[0];
  assert.ok(about);
  assert.match(about, /tabindex="-1" aria-labelledby="about-title"/);
  assert.match(about, /id="about-title">About Mintea.*operated by <strong>Fixture &amp; Company LLC/);
  assert.match(about, /free personal finance app.*New accounts and new bank connections are paused/);
  assert.match(about, /Service providers outside Canada.*Privacy and Security Lead.*written policies and practices.*mailto:/);
  assert.match(about, /href="mailto:help%2Bmintea@example\.test">help\+mintea@example\.test/);
  for (const route of ['/help', '/privacy', '/delete-account']) assert.ok(about.includes(`href="${route}"`));
  assert.match(about, /href="\/privacy"[^>]*data-landing-resource[^>]*>Privacy policy/);
  assert.doesNotMatch(about, /href="\/sign-in|href="\/dashboard/);
  const header = visible.match(/<header[\s\S]*?<\/header>/)?.[0];
  assert.match(header, /<nav aria-label="Main navigation">.*href="#features".*href="#how".*href="#questions".*<a class="mt-about-link" href="#about" aria-label="About Mintea">About<\/a><\/nav>/);
  assert.match(header, /<div class="mt-account">.*href="\/sign-in"[^>]*>Sign in/);
  assert.doesNotMatch(header, /mode=sign-up/);
  assert.match(visible, /<main[\s\S]*?href="\/preview"[^>]*>Try the demo/);
  assert.match(visible, /<footer.*href="#about">About Mintea.*href="\/privacy"[^>]*data-landing-resource[^>]*>Privacy policy/);
  assert.match(visible, /<footer.*href="\/terms"[^>]*data-landing-resource[^>]*>Connect terms/);
  assert.match(visible, /<footer.*href="\/delete-account"[^>]*data-landing-resource[^>]*>Delete account/);

  for (const [publisher, email] of [
    [undefined, undefined], ['Fixture & Company LLC', ''], ['', 'help@example.test'],
    ['<invalid>', 'help@example.test'], ['Fixture & Company LLC', 'mailto:help@example.test'],
  ]) {
    const hidden = page(publisher, email);
    assert.doesNotMatch(hidden, /id="about"|href="#about"|mailto:|Fixture &amp; Company LLC/);
    for (const route of ['/help', '/privacy', '/delete-account']) assert.ok(hidden.includes(`href="${route}"`));
  }
});

for (const section of ['about', 'pricing']) test('a direct ' + section + ' fragment restores keyboard focus and scroll after the landing page mounts', () => {
  const effects = [];
  const visits = [];
  const target = {
    focus: (options) => visits.push(['focus', options]),
    scrollIntoView: (options) => visits.push(['scroll', options]),
  };
  const LandingPage = loadLanding({
    react: { useState: initialSampleState, useCallback: (fn) => fn, useEffect: (effect) => effects.push(effect), useRef: (current) => ({ current }) },
    '../../lib/publicResources': { getPublicSupportContact: () => publicResources.getPublicSupportContact({
      publisherName: 'Fixture & Company LLC', email: 'help@example.test',
    }) },
  }, {
    window: { location: { hash: '#' + section } },
    document: { getElementById: (id) => { assert.equal(id, section); return target; } },
  });
  LandingPage({});
  for (const effect of effects) effect();
  assert.deepEqual(visits, [['focus', { preventScroll: true }], ['scroll', { behavior: 'instant', block: 'start' }]]);
});

test('the Welcome calculator stays out of account recovery, signed-in and pending screens', () => {
  const Landing = loadLanding();
  for (const options of [{}, { configured: false }]) {
    assert.match(renderToStaticMarkup(createElement(Landing, options)), /purchase calculator/);
  }
  for (const options of [{ isAuthenticated: true }, { isAuthenticated: true, interruptedSignOut: true },
    { authPending: true }, { failedHomeLink: 'recovery' }, { failedHomeLink: 'sign-in' }]) {
    assert.doesNotMatch(renderToStaticMarkup(createElement(Landing, options)), /purchase calculator|href="#purchase"/);
  }
});

test('the calculator compares whole-month choices, clears private inputs on navigation and rejects broken totals', () => {
  const state = [];
  const handlers = new Map();
  let cleanup, index;
  const { PurchasePlanner } = loadRoute('components/landing/PurchasePlanner.web.tsx', {
    '@mintea/core': { ...money, ...planning },
    'expo-router': { useFocusEffect: (callback) => { cleanup ??= callback(); } },
    react: { ...require('react'), useId: () => 'guest', useCallback: (cb) => cb,
      useState: (initial) => {
        const key = index++;
        if (!Object.hasOwn(state, key)) state[key] = initial;
        return [state[key], (next) => { state[key] = typeof next === 'function' ? next(state[key]) : next; }];
      } },
  }, { window: {
    addEventListener: (type, callback) => handlers.set(type, callback),
    removeEventListener: (type, callback) => { assert.equal(handlers.get(type), callback); handlers.delete(type); },
  } });
  const view = () => { index = 0; return PurchasePlanner(); };
  const html = () => renderToStaticMarkup(view());
  const input = (key) => findElement(view(), 'input', (p) => p.id === 'guest-' + key);
  const click = () => findElement(view(), 'button').props.onClick();
  const change = (key, value) => {
    const field = input(key);
    field.props.onFocus();
    field.props.onChange({ currentTarget: { value } });
    field.props.onBlur();
  };
  const term = (label) => findElement(view(), 'label', (p) => renderToStaticMarkup(p.children).includes(label));
  const choose = (label) => findElement(term(label), 'input').props.onChange();
  assert.match(html(), /Enter all three amounts/);
  assert.doesNotMatch(html(), /<form|action=|href=|type="submit"/);
  assert.equal(html().match(/autoComplete="off"/ig).length, 3);
  click();
  assert.match(html(), /Example amounts.*?\$150<.*?\$550<.*?\$400</s);
  choose('1 month');
  assert.match(html(), /First month shortfall.*?\$650<.*?would take 3 months/s);
  choose('6 months');
  assert.match(html(), /\$350<.*?\$200</s);
  change('price', '1,20.75');
  assert.match(html(), /Edited example.*?aria-invalid="true".*?role="status".*?Enter all three amounts/s);
  assert.doesNotMatch(html(), /\$350</);
  change('price', '$1,200.01');
  assert.match(html(), /\$349.99<.*?\$200.01<.*?last 5 months/s);
  handlers.get('pageshow')({ persisted: false });
  assert.match(html(), /1,200\.01/);
  handlers.get('pagehide')();
  assert.doesNotMatch(html(), /1,200|4,200|3,650|\$349|Edited example/);
  click();
  click();
  assert.match(html(), /Use example.*?Enter all three amounts/s);
  click();
  handlers.get('pageshow')({ persisted: true });
  assert.doesNotMatch(html(), /4,200/);
  click();
  change('income', '0');
  assert.match(html(), /already exceed take-home pay/);
  change('price', '0');
  assert.match(html(), /aria-invalid="true".*?Enter .*?\$0.01/);
  change('price', '1.009');
  assert.equal(input('income').props.value, '0');
  assert.equal(input('price').props['aria-describedby'], 'guest-price-error');
  assert.match(html(), /Enter all three amounts/);
  choose('3 months');
  change('costs', '99999999.99');
  change('price', '100000000');
  assert.match(html(), /<strong data-long="true">\$133,<wbr\/>333,<wbr\/>333\.33<\/strong>/);
  assert.match(html(), /<dd>\$99,<wbr\/>999,<wbr\/>999\.99<\/dd>/);
  cleanup();
  assert.equal(handlers.size, 0);
  assert.doesNotMatch(html(), /3,650|1.009|99999999|100000000/);
});

test('release previews show the entire welcome page without offering unavailable account actions', () => {
  const LandingPage = loadLanding();
  const { default: Home } = loadRoute('app/index.tsx', {
    '../lib/webAuthStartup': { canShowWelcomeWhileOpening: unexpected }, '../components/BrandMark': { MinteaMark: unexpected },
    '../components/auth/VerificationExit': { PendingVerification: unexpected },
    'expo-router': { Redirect: unexpected, useFocusEffect: unexpected },
    'react-native': { Platform: { OS: 'web' } },
    '../lib/supabase': { isSupabaseConfigured: false },
    '../lib/auth': { useAuth: unexpected }, '../components/ui': { Loading: unexpected },
    '../components/auth/FinishSignIn': { FinishSignIn: unexpected },
    '../components/SetupScreen': { SetupScreen: unexpected },
    '../components/landing/LandingPage': { LandingPage },
  });
  const offline = renderToStaticMarkup(createElement(Home));
  assert.match(offline, /fictional household/);
  assert.match(offline, /\$76,<wbr\/>502\.68.*interactive examples.*tour.*closing scene/s);
  assert.match(offline, /href="\/preview"[^>]*>Try the demo/);
  assert.match(offline, /href="#purchase">Plan a purchase/);
  assert.match(offline, /purchase calculator/);
  assert.match(offline, /Personal accounts, bank connections and imports are unavailable/);
  assert.doesNotMatch(offline, /href="\/(?:sign-in|dashboard)|Check signup status|Developer setup|Supabase/);
  const configured = renderToStaticMarkup(createElement(LandingPage));
  assert.match(configured, /href="\/sign-in"[^>]*data-landing-auth[^>]*>Sign in/);
  assert.match(configured, /href="\/sign-in\?mode=sign-up"[^>]*data-landing-auth[^>]*>Check signup status/);
  assert.match(configured, /href="\/preview"[^>]*data-landing-preview[^>]*>Try the demo/);
  const signedIn = renderToStaticMarkup(createElement(LandingPage, { isAuthenticated: true }));
  assert.match(signedIn, /href="\/dashboard"[^>]*>Open app/);
  assert.doesNotMatch(signedIn, /href="\/sign-in/);
});

test('a fresh web Welcome opens during startup with only public actions', () => {
  const LandingPage = loadLanding();
  const fresh = { isLoading: true, authTask: authFlow.createAuthTask() };
  let auth = fresh;
  let freshBrowser = true;
  const { default: Home } = loadRoute('app/index.tsx', {
    '../components/auth/VerificationExit': { PendingVerification: unexpected },
    'expo-router': { Redirect: ({ href }) => `Redirect ${href}`, useFocusEffect: empty },
    'react-native': { Platform: { OS: 'web' }, View: pass, Text: ({ children, role }) => createElement('span', { role }, children) },
    '../lib/webAuthStartup': { canShowWelcomeWhileOpening: () => freshBrowser },
    '../components/BrandMark': { MinteaMark: () => 'Mintea mark' },
    '../lib/supabase': { isSupabaseConfigured: true },
    '../lib/auth': { useAuth: () => auth }, '../components/ui': { Loading: unexpected },
    '../components/auth/FinishSignIn': { FinishSignIn: unexpected },
    '../components/SetupScreen': { SetupScreen: unexpected },
    '../components/landing/LandingPage': { LandingPage },
  });
  const page = () => renderToStaticMarkup(createElement(Home));
  const opening = page();
  assert.match(opening, /Your money/);
  assert.match(opening, /href="\/preview"[^>]*>Try the demo/);
  assert.match(opening, /href="\/help"[^>]*>Help/);
  assert.doesNotMatch(opening, /href="\/(?:sign-in|dashboard|settings)|Personal accounts.*unavailable/);

  freshBrowser = false;
  assert.match(page(), /^Mintea mark<span role="status">Opening Mintea…<\/span>$/);
  freshBrowser = true;
  const task = authFlow.createAuthTask();
  task.rememberGuarded('/bills');
  for (const state of [
    { session: { user: { id: 'reader' } } },
    { signInRestore: { canForget: true } },
    { verificationExit: 'failed' },
    { isSigningOut: true },
    { isRecoveringPassword: true },
    { authReturn: { flow: 'oauth', outcome: 'failed', retryAccountSwitch: true } },
    { linkError: 'Interrupted callback' },
    { resumedInvite: 'a'.repeat(64) },
    { familySwitch: { token: 'a'.repeat(64) } },
    { authTask: task },
    { authTask: { peek: () => null, signInStatus: () => 'switch-account' } },
  ]) {
    auth = { ...fresh, ...state };
    assert.doesNotMatch(page(), /Try the demo|Open app|href="\/sign-in/);
  }

  auth = { ...fresh, isLoading: false };
  assert.match(page(), /href="\/sign-in"[^>]*>Sign in/);
  auth.isRecoveringPassword = true;
  assert.equal(page(), 'Redirect /(auth)/reset-password');
});

test('Welcome keeps public links stable and reserves inert account space for either startup outcome', () => {
  const LandingPage = loadLanding();
  const render = (props) => renderToStaticMarkup(createElement(LandingPage, props));
  const pendingProps = { authPending: true };
  const pending = render(pendingProps);
  const matches = (page, selector) => page.match(selector)?.[0];
  const publicDemo = /<a href="\/preview"[^>]*>Try the demo<\/a>/;
  const footerHelp = /<a href="\/help"[^>]*data-landing-resource[^>]*>Help<\/a>/;
  const header = /<header id="top"[\s\S]*?<\/header>/;
  const closing = /<section class="landing-final-cta[\s\S]*?<\/section>/;
  const footer = /<footer[\s\S]*?<\/footer>/;
  const placeholders = (page) => Array.from(page.matchAll(/<span class="[^"]*mt-account-placeholder" aria-hidden="true">([^<]+)<\/span>/g), ([, label]) => label);
  const accountSlots = ['Sign in', 'Open app', 'Try the demo', 'Open app', 'Sign in', 'Overview'];
  const signedInSlots = ['Sign in', 'Profile', 'Open app', ...accountSlots];
  const signedOutSlots = ['Sign in', 'Profile', 'Sign in', ...accountSlots];

  assert.deepEqual(placeholders(pending), ['Sign in', 'Profile', 'Open app', 'Sign in', ...accountSlots]);
  assert.doesNotMatch(pending, /mode=sign-up|Check signup status/);
  assert.doesNotMatch(matches(pending, header), /href="\/(?:help|preview|sign-in|dashboard|settings)/);
  assert.doesNotMatch(matches(pending, closing), /<a |tabindex=/);
  assert.match(matches(pending, footer), footerHelp);
  assert.match(pending, publicDemo);

  const inspectLanding = loadLanding({ react: {
    ...require('react'), useState: initialSampleState, useEffect: empty, useRef: (current) => ({ current }), useCallback: (fn) => fn,
  } });
  const heroLinks = (props) => Children.toArray(findElement(inspectLanding(props), 'div', ({ className }) => className === 'mt-actions').props.children);
  const pendingDemo = heroLinks(pendingProps)[0];
  assert.ok(pendingDemo.key);
  for (const authenticated of [false, true]) {
    const props = { isAuthenticated: authenticated };
    const ready = render(props);
    assert.deepEqual(placeholders(ready), authenticated ? signedInSlots : signedOutSlots);
    const links = heroLinks(props);
    const readyDemo = links.find(({ props }) => props.href === '/preview');
    assert.equal(readyDemo.type, pendingDemo.type);
    assert.equal(readyDemo.key, pendingDemo.key);
    if (authenticated) {
      assert.equal(links[0].props.href, '/dashboard');
      assert.notEqual(links[0].key, readyDemo.key);
      assert.match(matches(ready, publicDemo), /class="mt-plain"/);
    } else {
      assert.equal(matches(ready, publicDemo), matches(pending, publicDemo));
    }
    assert.equal(matches(matches(ready, footer), footerHelp), matches(matches(pending, footer), footerHelp));
    if (authenticated) {
      for (const section of [header, closing]) {
        assert.match(matches(ready, section), /href="\/dashboard"[^>]*>Open app<\/a>/);
      }
    } else {
      assert.match(matches(ready, header), /href="\/sign-in"[^>]*>Sign in<\/a>/);
      assert.match(matches(ready, closing), /href="\/preview"[^>]*>Try the demo<\/a>/);
    }
  }
  const css = readFileSync(new URL('../apps/mintea/landing.css', import.meta.url), 'utf8');
  assert.match(css, /\.mt-account-placeholder \{ visibility: hidden; pointer-events: none; \}/);
  assert.match(css, /@container landing \(max-width: 27rem\) \{[^}]*\.mt-account \.mt-plain \+ \.mt-pill \{ display: none; \}\s*\.mt-account > \.mt-account-slot \+ \.mt-account-slot \{ display: none; \}/);
});

test('the signed-in web welcome header links directly to Profile and keeps the demo in the page', () => {
  const LandingPage = loadLanding({ '../../lib/publicResources': {
    getPublicSupportContact: () => publicResources.getPublicSupportContact({ publisherName: 'Fixture Company', email: 'help@example.test' }),
  } });
  const signedIn = renderToStaticMarkup(createElement(LandingPage, { isAuthenticated: true }));
  const header = signedIn.match(/<header[\s\S]*?<\/header>/)?.[0];
  assert.match(header, /class="mt-about-link" href="#about"/);
  assert.match(header, /href="\/settings\?section=profile&amp;task=identity"[^>]*aria-label="Profile\. Switch account or sign out\."[^>]*>Profile<\/a>/);
  assert.match(header, /data-landing-account="profile"[^>]*>Profile<\/a>/);
  assert.match(header, /href="\/dashboard"[^>]*>Open app/);
  assert.match(signedIn, /<main[\s\S]*?href="\/preview"[^>]*>Try the demo/);
  const interrupted = renderToStaticMarkup(createElement(LandingPage, { isAuthenticated: true, interruptedSignOut: true }));
  assert.match(interrupted, /<header[\s\S]*?href="#about"[\s\S]*?href="\/dashboard"[^>]*>Finish signing out<\/a><\/div>.*aria-label="Menu"/);
  for (const props of [{}, { isAuthenticated: true, configured: false }]) {
    assert.doesNotMatch(renderToStaticMarkup(createElement(LandingPage, props)), /task=identity/);
  }
});

test('a failed legacy Home link shows a safe retry only for the matching browser entry', () => {
  const auth = { session: null, linkError: 'untrusted fixture-code and private@example.test' };
  const startup = { canShowWelcomeWhileOpening: unexpected, startedWithHomeAuthReturn: true };
  const { default: Home } = loadRoute('app/index.tsx', {
    '../lib/webAuthStartup': startup, '../components/BrandMark': { MinteaMark: unexpected },
    '../components/auth/VerificationExit': { PendingVerification: unexpected },
    'expo-router': { Redirect: unexpected, useFocusEffect: empty },
    'react-native': { Platform: { OS: 'web' } },
    '../lib/supabase': { isSupabaseConfigured: true },
    '../lib/auth': { useAuth: () => auth }, '../components/ui': { Loading: ({ label }) => label },
    '../components/auth/FinishSignIn': { FinishSignIn: unexpected },
    '../components/SetupScreen': { SetupScreen: unexpected },
    '../components/landing/LandingPage': { LandingPage: loadLanding() },
  });
  const page = () => renderToStaticMarkup(createElement(Home));
  assert.match(page(), /role="alert".*This link didn’t work.*href="\/sign-in"[^>]*>Try signing in/);
  assert.doesNotMatch(page(), /fixture-code|private@|\?code=|attempt=/);
  auth.authReturn = { flow: 'recovery', outcome: 'failed' };
  assert.match(page(), /href="\/forgot-password"[^>]*data-landing-auth[^>]*>Request a new reset link/);
  auth.session = { user: { id: 'fixture-user' } };
  assert.match(page(), /role="alert".*This link didn’t work.*href="\/reset-password"[^>]*>Review reset options/);
  assert.doesNotMatch(page(), /href="\/sign-in|fixture-user/);
  auth.authReturn = null;
  assert.match(page(), /role="alert".*This link didn’t work.*still signed in.*href="\/help"/);
  auth.verificationExit = 'failed';
  assert.doesNotMatch(page(), /This link didn’t work/);
  auth.verificationExit = null;
  auth.session = null;
  startup.startedWithHomeAuthReturn = false;
  assert.doesNotMatch(page(), /This link didn’t work/);
  startup.startedWithHomeAuthReturn = true;
  auth.linkError = null;
  assert.doesNotMatch(page(), /This link didn’t work/);
});

test('Home shows account invitation setup without exposing the address or switching a reader', () => {
  const auth = { session: null, linkError: 'untrusted access token and private@example.test' };
  const startup = { canShowWelcomeWhileOpening: unexpected, startedWithHomeAuthReturn: true, initialHomeAuthHelp: 'account-invite' };
  const { default: Home } = loadRoute('app/index.tsx', {
    '../lib/webAuthStartup': startup, '../components/BrandMark': { MinteaMark: unexpected },
    '../components/auth/VerificationExit': { PendingVerification: unexpected },
    'expo-router': { Redirect: unexpected, useFocusEffect: empty },
    'react-native': { Platform: { OS: 'web' } },
    '../lib/supabase': { isSupabaseConfigured: true },
    '../lib/auth': { useAuth: () => auth }, '../components/ui': { Loading: ({ label }) => label },
    '../components/auth/FinishSignIn': { FinishSignIn: unexpected },
    '../components/SetupScreen': { SetupScreen: unexpected },
    '../components/landing/LandingPage': { LandingPage: loadLanding() },
  });
  const notice = () => renderToStaticMarkup(createElement(Home)).match(/<div[^>]*mt-link-notice[\s\S]*?<\/div>/)?.[0] ?? '';
  assert.match(notice(), /Set up a Mintea password.*email that received the invitation.*in this browser/);
  assert.match(notice(), /href="\/forgot-password\?setup=account-invite"[^>]*>Set a Mintea password/);
  assert.doesNotMatch(notice(), /private@example|untrusted|invitation accepted|family\/accept/i);
  auth.session = { user: { email: 'existing@example.test' } };
  assert.match(notice(), /You’re signed in.*private browser window.*Forgot your password\?.*Continue to your account/);
  assert.doesNotMatch(notice(), /href="\/forgot-password|existing@example|switch-account/);
  auth.session = null;
  auth.signInRestore = { status: 'unavailable' };
  assert.equal(notice(), '');
  auth.signInRestore = null;
  startup.initialHomeAuthHelp = 'expired-email-link';
  assert.match(notice(), /This link didn’t work.*existing account.*Forgot your password.*Help.*New invitations are paused/);
  assert.doesNotMatch(notice(), /setup=account-invite/);
});

test('Home keeps an interrupted browser sign-out visible and sends the reader back to the gated app', () => {
  const LandingPage = loadLanding();
  const auth = { session: {}, verificationExit: 'failed', isSigningOut: false };
  const { default: Home } = loadRoute('app/index.tsx', {
    '../lib/webAuthStartup': { canShowWelcomeWhileOpening: unexpected }, '../components/BrandMark': { MinteaMark: unexpected },
    '../components/auth/VerificationExit': { PendingVerification: unexpected },
    'expo-router': { Redirect: unexpected, useFocusEffect: empty },
    'react-native': { Platform: { OS: 'web' } },
    '../lib/supabase': { isSupabaseConfigured: true },
    '../lib/auth': { useAuth: () => auth }, '../components/ui': { Loading: ({ label }) => label },
    '../components/auth/FinishSignIn': { FinishSignIn: unexpected },
    '../components/SetupScreen': { SetupScreen: unexpected },
    '../components/landing/LandingPage': { LandingPage },
  });
  const page = () => renderToStaticMarkup(createElement(Home));
  auth.isSigningOut = true;
  assert.equal(page(), 'Signing out…');
  auth.isSigningOut = false;
  auth.verificationExit = 'pending';
  assert.equal(page(), 'Signing out…');
  auth.verificationExit = 'failed';
  const paused = page();
  assert.match(paused, /role="alert".*You’re still signed in/);
  assert.match(paused, /href="\/dashboard"[^>]*>Finish signing out/);
  assert.doesNotMatch(paused, /<a[^>]*>Open app|task=identity|href="\/(?:sign-in|preview)/);
  auth.verificationExit = null;
  assert.match(page(), /Open app/);
  assert.doesNotMatch(page(), /Finish signing out|still signed in/);
  auth.session = null;
  auth.verificationExit = 'failed';
  assert.match(page(), /Check signup status/);
  assert.doesNotMatch(page(), /Finish signing out|still signed in/);
});

test('returning from preview, Help or an account form restores the exact Welcome link once', () => {
  let onFocus;
  const restored = [];
  const frames = new Map();
  let frame = 0;
  class Element {
    constructor(opener, kind) { this.opener = opener; this.kind = kind; }
    closest(selector) { return selector.includes(`a[data-landing-${this.kind}]`) ? this.opener : null; }
    getAttribute(name) { return name === 'href' ? '/route' : null; }
  }
  const tour = new Element();
  const child = new Element(tour, 'preview');
  const signup = new Element();
  const help = new Element();
  const document = {};
  const LandingPage = loadLanding({
    react: { ...require('react'), useState: initialSampleState, useCallback: (fn) => fn, useEffect: empty, useRef: (current) => ({ current }) },
    'expo-router': { useFocusEffect: (effect) => { onFocus = effect; } },
    '../../lib/modalRouteFocus': { focusReturnedControl: (target, doc) => { assert.equal(doc, document); restored.push(target.opener); } },
  }, { Element, document, requestAnimationFrame: (run) => { frames.set(++frame, run); return frame; },
    cancelAnimationFrame: (id) => frames.delete(id) });
  const page = LandingPage({ authPending: true });
  const currentTarget = { querySelectorAll: () => [tour, help] };
  function flush() {
    for (const run of frames.values()) run();
    frames.clear();
  }
  assert.equal(onFocus(), undefined);
  page.props.onClick({ target: child, defaultPrevented: false });
  assert.equal(onFocus(), undefined);
  page.props.onClick({ target: new Element(), defaultPrevented: true });
  assert.equal(onFocus(), undefined);
  page.props.onClick({ target: child, defaultPrevented: true, currentTarget });
  onFocus();
  assert.deepEqual(restored, []);
  flush();
  assert.deepEqual(restored, [tour]);
  onFocus();
  flush();
  assert.deepEqual(restored, [tour]);
  page.props.onClick({ target: new Element(help, 'resource'), defaultPrevented: true, currentTarget });
  onFocus();
  flush();
  assert.deepEqual(restored, [tour, help]);
  const ready = LandingPage({});
  ready.props.onClick({
    target: new Element(signup, 'auth'), defaultPrevented: true,
    currentTarget: { querySelectorAll: () => [tour, signup, help] },
  });
  onFocus();
  flush();
  assert.deepEqual(restored, [tour, help, signup]);
  ready.props.onClick({ target: child, defaultPrevented: true, currentTarget });
  onFocus()();
  flush();
  assert.deepEqual(restored, [tour, help, signup]);
});

test('a remounted welcome page only restores the initiating link on the same browser entry', () => {
  const frames = [];
  const restored = [];
  const document = {};
  const window = { location: { hash: '' }, history: { state: { id: 'welcome' } } };
  let onFocus;
  class Element {
    constructor(path) { this.path = path; }
    getAttribute(name) { return name === 'href' ? this.path : null; }
    closest() { return this; }
  }
  const LandingPage = loadLanding({
    react: { ...require('react'), useState: initialSampleState, useCallback: (fn) => fn, useEffect: empty, useRef: (current) => ({ current }) },
    'expo-router': { useFocusEffect: (effect) => { onFocus = effect; } },
    '../../lib/modalRouteFocus': { focusReturnedControl: (target) => { if (target.opener) restored.push(target.opener); } },
  }, { Element, document, window, requestAnimationFrame: (run) => frames.push(run), cancelAnimationFrame: () => {} });
  const first = new Element('/sign-in');
  const second = new Element('/sign-in');
  const home = { querySelectorAll: () => [first, second] };
  const back = new Element('/sign-in');
  function navigate(entry, url, handled = true) {
    window.history.state.id = 'welcome';
    const page = LandingPage({});
    page.props.ref.current = home;
    page.props.onClickCapture();
    window.history.state.id = 'sign-in';
    page.props.onClick({ target: second, defaultPrevented: handled, currentTarget: home });
    window.history.state.id = entry;
    const landing = LandingPage({});
    back.path = url;
    landing.props.ref.current = { querySelectorAll: () => [new Element(url), back] };
    onFocus();
    for (const run of frames.splice(0)) run();
    onFocus();
    for (const run of frames.splice(0)) run();
  }
  navigate('welcome', '/sign-in');
  assert.deepEqual(restored, [back]);
  assert.equal(restored[0], back);
  navigate('different', '/sign-in');
  navigate('welcome', '/dashboard');
  navigate('welcome', '/sign-in', false);
  assert.equal(restored.length, 1);
});

test('a new Welcome instance consumes the feature choices only for its own guide or example return', () => {
  const window = { location: { hash: '#features' }, history: { state: { id: 'welcome' } } };
  const MoneyStories = () => null;
  const tour = { story: 'budget', directory: { search: 'Score History', expanded: ['bills', 'goal'] } };
  let focus;
  class Element {
    constructor(attributes) { this.attributes = attributes; }
    closest() { return this; }
    getAttribute(name) { return this.attributes[name] ?? null; }
  }
  const LandingPage = loadLanding({
    react: { ...require('react'), useState: initialSampleState, useCallback: fn => fn, useEffect: empty, useRef: current => ({ current }) },
    'expo-router': { useFocusEffect: effect => { focus = effect; } },
    './MoneyStories.web': { Arrow: empty, MoneyStories },
  }, { Element, window, requestAnimationFrame: empty });
  const guide = { href: '/help?topic=credit-score', 'data-landing-guide': 'credit', 'data-landing-tool': 'Score history' };
  for (const [link, entry, capture] of [
    [guide, 'welcome', true],
    [guide, 'other', true],
    [{ href: '/preview?section=budget', 'data-landing-story': '' }, 'welcome', true],
    [{ href: guide.href }, 'welcome', false],
    [{ href: '/sign-in' }, 'welcome', false],
    [{ href: '/dashboard', 'data-landing-account': 'open-app' }, 'welcome', false],
  ]) {
    const target = new Element(link);
    window.history.state.id = 'welcome';
    const page = LandingPage({});
    findElement(page, MoneyStories).props.ref.current = { snapshot: capture ? () => tour : unexpected };
    page.props.onClickCapture();
    window.history.state.id = 'next';
    page.props.onClick({ target, defaultPrevented: true, currentTarget: { querySelectorAll: () => [target] } });
    window.history.state.id = entry;
    const returned = findElement(LandingPage({}), MoneyStories);
    assert.equal(returned.props.initialTour, capture && entry === 'welcome' ? tour : undefined);
    focus();
    window.history.state.id = 'welcome';
    assert.equal(findElement(LandingPage({}), MoneyStories).props.initialTour, undefined);
  }
});

test('Back to Welcome restores story, pricing and closing links over fragment focus while respecting user focus and modals', () => {
  const { MoneyStories } = loadRoute('components/landing/MoneyStories.web.tsx', {
    ...featureModules,
    '../sample/LisbonSkyline.web': lisbonSkyline, './LandingLink.web': landingLink,
    '@mintea/core': { ...budget, ...money, ...planning, ...dates }, '../../lib/sample': sample,
  });
  const frames = new Map();
  let nextFrame = 0;
  const listeners = new Map();
  const effects = [];
  const window = { location: { hash: '#features' }, history: { state: { id: 'welcome' } } };
  let dialogOpen = false;
  const document = {
    body: {}, visibilityState: 'visible', querySelectorAll: () => dialogOpen ? [dialog] : [],
    getElementById: (id) => ['features', 'pricing', 'ritual'].includes(id) ? fragment : null,
    addEventListener: (name, listener) => listeners.set(name, listener),
    removeEventListener: (name) => listeners.delete(name),
  };
  class Control {
    constructor(href = null, storyLink = false) {
      this.href = href;
      this.storyLink = storyLink;
      this.isConnected = true;
      this.ownerDocument = document;
    }
    closest(selector) { return this.href && selector.includes('a[data-landing-preview]') ? this : null; }
    getAttribute(name) {
      if (name === 'href') return this.href;
      if (name === 'data-landing-pricing' && this.section === '#pricing') return '';
      if (name === 'data-landing-ritual' && this.section === '#ritual') return '';
      if (name === 'data-landing-guide' && this.href === '/help?topic=other-sessions') return 'privacy';
      return name === 'data-landing-story' && this.storyLink ? '' : null;
    }
    getClientRects() { return [{}]; }
    getBoundingClientRect() { return this.bounds ?? { top: 100, bottom: 144 }; }
    focus() {
      if (document.activeElement === this) return;
      document.activeElement = this;
      listeners.get('focusin')?.({ target: this });
    }
    scrollIntoView(options) { this.scroll = options; }
  }
  const fragment = new Control();
  const other = new Control();
  const dialog = Object.assign(new Control(), { contains: () => false });
  document.defaultView = { HTMLElement: Control, getComputedStyle: () => ({ visibility: 'visible' }) };
  let focus;
  const LandingPage = loadLanding({ react: {
    ...require('react'), useState: initialSampleState, useRef: (current) => ({ current }), useCallback: (callback) => callback,
    useEffect: (effect) => effects.push(effect),
  }, 'expo-router': { useFocusEffect: (effect) => { focus = effect; } }, './MoneyStories.web': { Arrow: empty, MoneyStories } }, {
    Element: Control, window, document, getComputedStyle: () => ({ scrollMarginTop: '96px', scrollMarginBottom: '64px' }),
    requestAnimationFrame: (run) => { frames.set(++nextFrame, run); return nextFrame; },
    cancelAnimationFrame: (id) => frames.delete(id),
  });
  const launchHref = '/preview?section=goal&basket=1&paid=music&monthly=80000';
  function flushFrame() {
    const scheduled = [...frames.values()];
    frames.clear();
    for (const run of scheduled) run();
  }
  function navigate({
    remount, entry = 'welcome', linkPresent = true, storyLink = true, originHash = '#features',
    prefocused = fragment, modal = false, actionHref, section = '#features', retainFocus = false,
  }) {
    assert.equal(frames.size, 0);
    assert.equal(listeners.size, 0);
    const original = new Control(actionHref ?? launchHref, !actionHref && storyLink);
    original.section = section;
    const home = {
      querySelectorAll: () => [original],
      querySelector: (selector) => { assert.equal(selector, section); return fragment; },
      getBoundingClientRect: () => ({ top: 0, bottom: 568 }),
    };
    window.location.hash = originHash;
    window.history.state.id = 'welcome';
    const before = LandingPage({});
    before.props.ref.current = home;
    for (const effect of effects.splice(0)) effect();
    before.props.onClickCapture();
    window.location.hash = '';
    window.history.state.id = 'preview';
    before.props.onClick({ defaultPrevented: true, target: original, currentTarget: home });
    original.isConnected = !remount && linkPresent;

    window.location.hash = section;
    window.history.state.id = entry;
    document.activeElement = retainFocus ? original : prefocused;
    fragment.scroll = undefined;
    dialogOpen = modal;
    const landing = remount ? LandingPage({}) : before;
    let restored = original;
    if (remount && actionHref) {
      restored = new Control(actionHref);
      restored.section = section;
    } else if (remount) {
      const story = renderToStaticMarkup(findElement(landing, MoneyStories));
      const href = /<a href="([^"]+)" class="mt-story-link" data-landing-story=""/.exec(story)?.[1]?.replaceAll('&amp;', '&');
      if (entry === 'welcome') {
        assert.equal(href, launchHref);
        assert.match(story, /2 months.*2026-08-31/);
      } else {
        assert.equal(href, '/preview?section=budget');
      }
      restored = new Control(href, storyLink);
    }
    landing.props.ref.current = { ...home, querySelectorAll: () => linkPresent ? [restored] : [] };
    const cleanup = focus();
    for (const effect of effects.splice(0)) effect();
    flushFrame();
    return { restored, cleanup };
  }

  for (const remount of [false, true]) {
    for (const [section, actionHref] of [
      ['#pricing', '/help?topic=import'], ['#pricing', '/preview'], ['#pricing', '/sign-in?mode=sign-up'],
      ['#pricing', '/dashboard'], ['#ritual', '/preview'], ['#ritual', '/dashboard'],
    ]) {
      const action = { remount, actionHref, section, originHash: section };
      const link = navigate(action);
      assert.equal(document.activeElement, link.restored);
      assert.equal(link.restored.scroll.block, section === '#ritual' ? 'center' : 'nearest');
      fragment.focus();
      flushFrame();
      assert.equal(document.activeElement, link.restored);
      navigate({ ...action, prefocused: other });
      assert.equal(document.activeElement, other);
      navigate({ ...action, originHash: '#features' });
      assert.equal(document.activeElement, fragment);
      navigate({ ...action, linkPresent: false, prefocused: document.body });
      assert.equal(document.activeElement, fragment);
    }

    const early = navigate({ remount });
    assert.equal(document.activeElement, early.restored);
    assert.equal(early.restored.scroll?.behavior, 'instant');
    early.restored.scroll = undefined;
    flushFrame();
    assert.equal(early.restored.scroll, undefined);
    early.restored.bounds = { top: 1087, bottom: 1177 };
    flushFrame();
    assert.equal(early.restored.scroll?.block, 'nearest');
    assert.equal(document.activeElement, early.restored);

    const noHash = navigate({ remount, originHash: '', section: '', prefocused: document.body,
      actionHref: '/help?topic=other-sessions' });
    assert.equal(document.activeElement, noHash.restored);
    noHash.restored.scroll = undefined;
    noHash.restored.bounds = { top: 24, bottom: 68 };
    flushFrame();
    assert.equal(noHash.restored.scroll?.block, 'nearest');
    noHash.restored.scroll = undefined;
    noHash.restored.bounds = { top: 4742, bottom: 4786 };
    flushFrame();
    assert.equal(noHash.restored.scroll?.behavior, 'instant');

    // A browser can leave the entire link in view with its description
    // just below the window. Preserve context without moving a visible row.
    const bottomEdge = navigate({ remount, originHash: '', section: '', prefocused: document.body,
      actionHref: '/help?topic=other-sessions' });
    bottomEdge.restored.scroll = undefined;
    bottomEdge.restored.bounds = { top: 460, bottom: 504 };
    flushFrame();
    assert.equal(bottomEdge.restored.scroll, undefined);
    bottomEdge.restored.bounds = { top: 523.5, bottom: 567.5 };
    flushFrame();
    assert.equal(bottomEdge.restored.scroll?.block, 'nearest');

    if (!remount) {
      const retained = navigate({ remount, retainFocus: true });
      retained.restored.bounds = { top: 1087, bottom: 1177 };
      flushFrame();
      assert.equal(retained.restored.scroll?.block, 'nearest');
      assert.equal(document.activeElement, retained.restored);
      retained.cleanup();

      const retainedGuide = navigate({ remount, originHash: '', section: '', retainFocus: true,
        actionHref: '/help?topic=other-sessions' });
      retainedGuide.restored.scroll = undefined;
      retainedGuide.restored.bounds = { top: 1087, bottom: 1131 };
      flushFrame();
      assert.equal(retainedGuide.restored.scroll?.block, 'nearest');
      assert.equal(document.activeElement, retainedGuide.restored);
      retainedGuide.cleanup();
    }

    for (const interrupt of [
      () => listeners.get('wheel')(),
      () => { window.history.state.id = 'unrelated'; },
      () => { window.location.hash = '#pricing'; },
    ]) {
      const reading = navigate({ remount });
      reading.restored.scroll = undefined;
      reading.restored.bounds = { top: -20, bottom: 24 };
      interrupt();
      flushFrame();
      assert.equal(reading.restored.scroll, undefined);
    }

    const late = navigate({ remount, prefocused: document.body });
    assert.equal(document.activeElement, late.restored);
    fragment.focus();
    flushFrame();
    assert.equal(document.activeElement, late.restored);

    for (const move of [() => other.focus(), () => listeners.get('keydown')?.(), () => listeners.get('pointerdown')?.()]) {
      navigate({ remount });
      move();
      fragment.focus();
      flushFrame();
      assert.equal(document.activeElement, fragment);
    }

    const leaving = navigate({ remount });
    leaving.cleanup();
    fragment.focus();
    flushFrame();
    assert.equal(document.activeElement, fragment);

    navigate({ remount, prefocused: other });
    assert.equal(document.activeElement, other);

    navigate({ remount, linkPresent: false, prefocused: document.body });
    assert.equal(document.activeElement, fragment);
    assert.equal(fragment.scroll?.block, 'start');

    for (const linkPresent of [true, false]) {
      navigate({ remount, linkPresent, prefocused: document.body, modal: true });
      assert.equal(document.activeElement, document.body);
    }

    navigate({ remount, originHash: '' });
    assert.equal(document.activeElement, fragment);
    navigate({ remount, storyLink: false });
    assert.equal(document.activeElement, fragment);
  }

  navigate({ remount: true, entry: 'unrelated', prefocused: document.body });
  assert.equal(document.activeElement, fragment);
  assert.equal(fragment.scroll?.behavior, 'instant');
  assert.equal(frames.size, 0);
  assert.equal(listeners.size, 0);
});

test('Welcome restores the matching route link or the heading after the reset notice clears', () => {
  const frames = [];
  const document = { visibilityState: 'visible', body: {}, querySelectorAll: () => [] };
  const window = { location: { hash: '' }, history: { state: { id: 'welcome' } } };
  let onFocus;
  class Anchor {
    constructor(href, { kind = 'account', action = null, hidden = false } = {}) {
      Object.assign(this, { href, kind, action, hidden, isConnected: true, ownerDocument: document });
    }
    getAttribute(name) { return name === 'href' ? this.href : name === 'data-landing-account' ? this.action : null; }
    getClientRects() { return this.hidden ? [] : [{}]; }
    closest(selector) { return selector.includes(`a[data-landing-${this.kind}]`) ? this : null; }
    focus() { document.activeElement = this; }
    scrollIntoView() { this.revealed = true; }
  }
  document.defaultView = { HTMLElement: Anchor, getComputedStyle: () => ({ visibility: 'visible' }) };
  const LandingPage = loadLanding({
    react: { ...require('react'), useState: initialSampleState, useCallback: (fn) => fn, useEffect: empty, useRef: (current) => ({ current }) },
    'expo-router': { useFocusEffect: (effect) => { onFocus = effect; } },
  }, { Element: Anchor, document, window, requestAnimationFrame: (run) => frames.push(run), cancelAnimationFrame: empty });

  function returnToWelcome(opener, returnedLinks, {
    remount = true, signedIn = true, authPending = false, failedHomeLink, heading = null, activeElement = document.body,
    originLinks = [opener],
  } = {}) {
    const currentTarget = { querySelectorAll: () => originLinks };
    const page = LandingPage({ authPending, isAuthenticated: signedIn, failedHomeLink });
    if (failedHomeLink) assert.ok(findElement(page, landingLink.LandingLink, ({ href }) => href === opener.href));
    page.props.onClickCapture();
    page.props.onClick({ target: opener, defaultPrevented: true, currentTarget });
    const landing = remount ? LandingPage({ isAuthenticated: signedIn }) : page;
    landing.props.ref.current = { querySelectorAll: returnedLinks };
    findElement(landing, 'h1').props.ref.current = heading;
    document.activeElement = activeElement;
    onFocus();
    for (const run of frames.splice(0)) run();
  }

  const profileUrl = '/settings?section=profile&task=identity';
  const originalProfile = new Anchor(profileUrl, { action: 'profile' });
  const restoredProfile = new Anchor(profileUrl, { action: 'profile' });
  returnToWelcome(originalProfile, () => [restoredProfile]);
  assert.equal(document.activeElement, restoredProfile);
  assert.equal(restoredProfile.revealed, true);

  for (const signedIn of [false, true]) {
    const pendingHelp = new Anchor('/help', { kind: 'resource' });
    const restoredHelp = new Anchor('/help', { kind: 'resource' });
    const account = signedIn ? restoredProfile : new Anchor('/sign-in', { kind: 'auth' });
    returnToWelcome(pendingHelp, () => [account, restoredHelp], { signedIn, authPending: true });
    assert.equal(document.activeElement, restoredHelp);
    assert.equal(restoredHelp.revealed, true);
  }

  for (const path of ['/privacy', '/delete-account']) {
    const aboutLink = new Anchor(path, { kind: 'resource' });
    const footerLink = new Anchor(path, { kind: 'resource' });
    const returnedAbout = new Anchor(path, { kind: 'resource' });
    const returnedFooter = new Anchor(path, { kind: 'resource' });
    const signIn = new Anchor('/sign-in', { kind: 'auth' });
    const returned = () => [signIn, returnedAbout, returnedFooter];
    const options = { signedIn: false, authPending: true, originLinks: [aboutLink, footerLink] };
    returnToWelcome(footerLink, returned, options);
    assert.equal(document.activeElement, returnedFooter);
    assert.equal(returnedFooter.revealed, true);
    assert.equal(returnedAbout.revealed, undefined);
    returnToWelcome(footerLink, returned, { ...options, activeElement: signIn });
    assert.equal(document.activeElement, signIn);
  }

  for (const remount of [false, true]) {
    const signup = '/sign-in?mode=sign-up';
    const startFree = new Anchor(signup, { kind: 'auth' });
    const createAccount = new Anchor(signup, { kind: 'auth' });
    returnToWelcome(startFree, () => {
      const hiddenStartFree = remount ? new Anchor(signup, { kind: 'auth' }) : startFree;
      hiddenStartFree.hidden = true;
      return [hiddenStartFree, new Anchor('/sign-in', { kind: 'auth' }), createAccount];
    }, { remount, signedIn: false });
    assert.equal(document.activeElement, createAccount);
    assert.equal(createAccount.revealed, true);
  }

  const dashboard = '/dashboard';
  const openApp = new Anchor(dashboard, { action: 'open-app' });
  const interrupt = new Anchor(dashboard, { action: 'finish-sign-out' });
  returnToWelcome(interrupt, () => [openApp]);
  assert.equal(document.activeElement, document.body);

  for (const moved of [false, true]) {
    const heading = new Anchor();
    const resetOptions = new Anchor('/reset-password', { kind: 'auth' });
    returnToWelcome(resetOptions, () => [restoredProfile], {
      failedHomeLink: 'recovery', heading, activeElement: moved ? restoredProfile : document.body,
    });
    assert.equal(document.activeElement, moved ? restoredProfile : heading);
  }
});

test('Welcome moves focus to the heading when a live sign-in change removes the focused link', async () => {
  const listeners = new Map();
  const document = {
    visibilityState: 'visible', body: {}, querySelectorAll: () => [],
    hasFocus: () => document.visibilityState === 'visible',
    addEventListener: (type, listener) => listeners.set(type, listener),
    removeEventListener: (type, listener) => { if (listeners.get(type) === listener) listeners.delete(type); },
  };
  class Element {
    constructor(kind) { Object.assign(this, { kind, isConnected: true, ownerDocument: document }); }
    closest(selector) { return this.kind && selector.includes(`a[data-landing-${this.kind}]`) ? this : null; }
    getClientRects() { return [{}]; }
    focus() { document.activeElement = this; }
    scrollIntoView() {}
  }
  document.defaultView = { HTMLElement: Element, getComputedStyle: () => ({ visibility: 'visible' }) };
  const effects = [];
  const refs = [];
  let refIndex = 0;
  const LandingPage = loadLanding({ react: {
    ...require('react'), useState: initialSampleState, useCallback: (fn) => fn, useEffect: (effect) => effects.push(effect),
    useRef: (current) => refs[refIndex++] ??= { current },
  } }, { window: { location: { hash: '' } } });
  const headline = new Element();
  let cleanups = [];
  function render(isAuthenticated) {
    for (const cleanup of cleanups) cleanup();
    refIndex = 0;
    const page = LandingPage({ isAuthenticated });
    const heading = findElement(page, 'h1');
    assert.equal(heading.props.tabIndex, -1);
    heading.props.ref.current = headline;
    cleanups = effects.splice(0).map((effect) => effect()).filter(Boolean);
    return page;
  }
  function focus(page, anchor) {
    anchor.focus();
    page.props.onFocusCapture({ target: anchor });
  }

  let page = render(false);
  const signIn = new Element('auth');
  focus(page, signIn);
  page.props.onBlurCapture({ target: signIn, relatedTarget: null });
  signIn.isConnected = false;
  document.activeElement = document.body;
  page = render(true);
  assert.equal(document.activeElement, headline);

  const profile = new Element('account');
  focus(page, profile);
  document.visibilityState = 'hidden';
  page.props.onBlurCapture({ target: profile, relatedTarget: null });
  await Promise.resolve();
  profile.isConnected = false;
  document.activeElement = document.body;
  page = render(false);
  assert.equal(document.activeElement, document.body);
  document.visibilityState = 'visible';
  listeners.get('visibilitychange')();
  assert.equal(document.activeElement, headline);
  assert.equal(listeners.size, 0);

  const createAccount = new Element('auth');
  const help = new Element('help');
  focus(page, createAccount);
  page.props.onBlurCapture({ target: createAccount, relatedTarget: help });
  focus(page, help);
  createAccount.isConnected = false;
  render(true);
  assert.equal(document.activeElement, help);
});

test('native cold provider failures restore the switch form alongside any family invitation', () => {
  const invite = 'a'.repeat(64);
  const auth = {
    authTask: authFlow.createAuthTask(),
    linkError: 'Could not finish Apple sign-in. Try again.',
    authReturn: { flow: 'oauth', outcome: 'failed', invite, retryAccountSwitch: true },
  };
  const Redirect = empty;
  const { default: Home } = loadRoute('app/index.tsx', {
    '../lib/webAuthStartup': { canShowWelcomeWhileOpening: unexpected }, '../components/BrandMark': { MinteaMark: unexpected },
    '../components/auth/VerificationExit': { PendingVerification: unexpected },
    react: { useCallback: (callback) => callback },
    'expo-router': { Redirect, useFocusEffect: empty },
    'react-native': { Platform: { OS: 'ios' } },
    '../lib/supabase': { isSupabaseConfigured: true },
    '../lib/auth': { useAuth: () => auth }, '../components/ui': { Loading: empty },
    '../components/auth/FinishSignIn': { FinishSignIn: empty },
    '../components/SetupScreen': { SetupScreen: empty },
    '../components/landing/LandingPage': { LandingPage: empty },
  });
  const Gate = Home().type;
  const retry = Gate();
  assert.equal(retry.type, Redirect);
  assert.deepEqual(retry.props.href, {
    pathname: '/(auth)/sign-in', params: { resume: 'family', status: 'switch-account' },
  });

  delete auth.authReturn.retryAccountSwitch;
  assert.deepEqual(Gate().props.href, { pathname: '/(auth)/sign-in', params: { resume: 'family' } });
  auth.authReturn.invite = null;
  assert.deepEqual(Gate().props.href, { pathname: '/(auth)/sign-in' });
  auth.linkError = null;
  assert.equal(Gate().type, empty);
});

test('landing sample net worth reveals the plotted date, amount and change for mouse, keyboard and touch', () => {
  const slots = [];
  const effects = [];
  const listeners = new Map();
  const chartElement = { contains: (target) => target === chartElement };
  const rangeElement = { contains: (target) => target === rangeElement };
  let hook = 0;
  const LandingPage = loadLanding({ react: {
    useId: () => 'sample-plot',
    useRef(initial) {
      const index = hook++;
      return slots[index] ??= { current: initial };
    },
    useState(initial) {
      const index = hook++;
      if (!(index in slots)) slots[index] = initial;
      return [slots[index], (next) => { slots[index] = typeof next === 'function' ? next(slots[index]) : next; }];
    },
    useMemo: (compute) => compute(),
    useCallback: (callback) => callback,
    useEffect(effect) { effects.push(effect); },
  } }, {
    window: { location: { hash: '' } },
    document: {
      addEventListener: (event, callback) => listeners.set(event, callback),
      removeEventListener: (event) => listeners.delete(event),
    },
  });
  const main = findElement(LandingPage({}), 'main');
  const firstStoryHook = hook;
  const morning = findElement(main, 'section', ({ id }) => id === 'morning');
  const [, story] = Children.toArray(morning.props.children);
  const history = sample.sampleHistory();
  const fixture = (period) => graph.sampleGraph(history,
    dates.resolveRange(period, { todayIso: sample.sampleDate, earliest: sample.sampleStart }).start);
  const sampleGraph = fixture('6M');
  for (const point of sampleGraph.points) {
    assert.equal(point.cents, history.find(({ date }) => date === point.date).netCents);
    assert.equal(point.delta, point.cents - sampleGraph.points[0].cents);
  }
  let cleanup;
  function render() {
    cleanup?.();
    hook = firstStoryHook;
    const tree = story.type();
    const card = findElement(tree, 'div', ({ className }) => className === 'mt-balance');
    const children = Children.toArray(card.props.children);
    const plot = children.find(({ props }) => props.className === 'mt-spark-control');
    plot.props.ref.current = chartElement;
    const inspector = children.find(({ props }) => props.className === 'mt-spark-inspector');
    inspector.props.ref.current = rangeElement;
    const input = findElement(inspector, 'input').props;
    const label = findElement(inspector, 'label').props;
    assert.equal(label.htmlFor, input.id);
    assert.equal(label.children, 'Inspect');
    const svg = findElement(plot, 'svg');
    const marker = Children.toArray(svg.props.children).find(({ props }) => props.className === 'mt-spark-point');
    const titleDate = findElement(card, 'time').props.dateTime;
    const amountParts = Children.toArray(findElement(card, 'strong').props.children);
    const amount = amountParts.filter((part) => typeof part === 'string').join('');
    const change = findElement(card, 'b').props.children;
    const choices = children.find(({ props }) => props.className === 'mt-periods');
    cleanup = effects.splice(0).map((run) => run()).find(Boolean);
    return { amount, amountParts, change, input, marker, plot: plot.props, titleDate, choices };
  }
  const bounds = { left: 12, width: 200, right: 212, top: 20, bottom: 94 };
  const pointer = (point, { type = 'mouse', y = 55, primary = true, id = 3 } = {}) => ({
    pointerType: type, pointerId: id, isPrimary: primary,
    clientX: bounds.left + (point.x + 9) / 378 * bounds.width, clientY: y,
    currentTarget: { getBoundingClientRect: () => bounds },
  });
  function expectPoint(point, inspecting = true) {
    const screen = render();
    assert.equal(screen.titleDate, point.date);
    assert.equal(screen.amount, money.formatMoney(point.cents));
    assert.equal(screen.change, money.formatMoney(point.delta, { signDisplay: 'exceptZero' }));
    if (inspecting) {
      const circle = findElement(screen.marker, 'circle').props;
      assert.equal(circle.cx, point.x);
      assert.equal(circle.cy, point.y);
    } else assert.equal(screen.marker, undefined);
    return screen;
  }

  const first = sampleGraph.points[0];
  const interior = sampleGraph.points.find(({ date }) => date === '2026-01-03');
  const keyboardIndex = sampleGraph.points.findIndex(({ date }) => date === '2026-06-19');
  const keyboard = sampleGraph.points[keyboardIndex];
  const latest = sampleGraph.points.at(-1);
  const summary = expectPoint(latest, false);
  assert.deepEqual(summary.amountParts.map((part) => typeof part === 'string' ? part : part.type),
    ['$76', ',', 'wbr', '502.68']);
  assert.equal(summary.input.type, 'range');
  assert.equal(summary.input.max, 182);
  assert.equal(summary.input['aria-label'], 'Inspect sample net worth');
  const css = readFileSync(new URL('../apps/mintea/landing.css', import.meta.url), 'utf8');
  const rangeStyles = css.match(/\.mt-spark-range \{([^}]*)\}/)?.[1];
  assert.match(rangeStyles, /min-height: 44px;/);
  assert.doesNotMatch(rangeStyles, /opacity|position: absolute|pointer-events: none/);
  summary.plot.onPointerMove(pointer(interior));
  const hover = expectPoint(interior);
  assert.equal(hover.input['aria-valuetext'], summary.input['aria-valuetext']);
  hover.plot.onPointerLeave(pointer(interior));
  expectPoint(latest, false);
  render().plot.onPointerMove(pointer(interior));
  expectPoint(interior);
  listeners.get('keydown')({ key: 'Escape' });
  expectPoint(latest, false);

  render().input.onFocus();
  expectPoint(latest).input.onChange({ currentTarget: { valueAsNumber: keyboardIndex } });
  const keyValue = expectPoint(keyboard).input['aria-valuetext'];
  assert.ok(keyValue.includes(dates.formatFullDate(keyboard.date)));
  assert.ok(keyValue.includes(money.formatMoney(keyboard.cents)));
  assert.ok(keyValue.includes(money.formatMoney(keyboard.delta, { signDisplay: 'exceptZero' })));
  assert.ok(keyValue.includes(dates.formatFullDate(first.date)));
  render().plot.onPointerMove(pointer(interior));
  expectPoint(keyboard).plot.onPointerLeave(pointer(interior));
  listeners.get('pointerdown')({ target: rangeElement });
  expectPoint(keyboard);
  let handled = false;
  expectPoint(keyboard).input.onKeyDown({ key: 'Escape', preventDefault: () => { handled = true; } });
  assert.ok(handled);
  expectPoint(latest, false);

  const start = pointer(first, { type: 'touch' });
  render().plot.onPointerDown(start);
  render().plot.onPointerMove({ ...start, clientY: start.clientY + 22 });
  render().plot.onPointerUp({ ...start, clientY: start.clientY + 22 });
  expectPoint(latest, false);
  render().plot.onPointerDown(start);
  render().plot.onPointerUp(start);
  expectPoint(first);
  listeners.get('pointerdown')({ target: {} });
  expectPoint(latest, false);
  render().plot.onPointerDown(start);
  const move = pointer(interior, { type: 'touch' });
  render().plot.onPointerMove(move);
  expectPoint(interior).plot.onLostPointerCapture(move);
  render().plot.onPointerUp(move);
  expectPoint(latest, false);
  render().plot.onPointerDown(start);
  render().plot.onPointerMove(move);
  expectPoint(interior).plot.onPointerUp(move);
  expectPoint(interior).plot.onPointerLeave(move);
  function selectPeriod(label) {
    const option = Children.toArray(render().choices.props.children).find(({ props }) => props.children === label);
    option.props.onClick();
  }
  expectPoint(interior);
  selectPeriod('1 year');
  const year = fixture('1Y');
  const yearLow = year.points.find(({ date }) => date === '2025-07-03');
  const yearScreen = expectPoint(year.points.at(-1), false);
  assert.equal(yearScreen.input.max, 365);
  const yearTap = pointer(yearLow, { type: 'touch' });
  yearScreen.plot.onPointerDown(yearTap);
  render().plot.onPointerUp(yearTap);
  expectPoint(yearLow);
  selectPeriod('1 month');
  expectPoint(fixture('1M').points.at(-1), false);
  assert.equal(render().input.max, fixture('1M').points.length - 1);
  cleanup?.();
});

test('welcome opens the sample and its exit dismisses back to welcome without auth', () => {
  const calls = [];
  const welcomeLinks = new Map();
  let exit;
  const Link = ({ href, push, children }) => {
    welcomeLinks.set(href, () => calls.push([push ? 'push' : 'navigate', href]));
    return children;
  };
  const Pressable = ({ children, onPress }) => {
    if (children?.props?.children === 'Exit demo') exit = onPress;
    return children;
  };
  const hosts = {
    '@expo/vector-icons/Ionicons': { __esModule: true, default: empty },
    'react-native': { Image: empty, Pressable, ScrollView: pass, Text: pass, View: pass, Platform: { OS: 'ios' },
      useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1 }) },
    'react-native-safe-area-context': { SafeAreaView: pass },
    '../lib/theme': theme,
  };
  const { SetupScreen } = loadRoute('components/SetupScreen.tsx', {
    ...hosts,
    './BrandMark': { MinteaLockup: empty },
    '../public/static/landing/ritual-mint-tea-v1.webp': 1,
    'expo-router': { Link },
  });
  const welcome = renderToStaticMarkup(createElement(SetupScreen));
  assert.match(welcome, /Open interactive demo/);
  assert.match(welcome, /Fictional data/);
  assert.doesNotMatch(welcome, /Developer setup|Supabase/);
  assert.deepEqual([...welcomeLinks.keys()], ['/preview', '/help', '/privacy']);
  welcomeLinks.get('/preview')();

  const { default: Preview } = loadRoute('app/preview.tsx', {
    ...hosts,
    '../sample-preview.css': {},
    'expo-router': {
      Link,
      useFocusEffect: empty,
      useLocalSearchParams: () => ({ section: 'goal' }),
      useNavigation: () => ({}), useRoute: () => ({ key: 'native-sample' }),
      useRouter: () => ({ dismissTo: (href) => calls.push(['dismissTo', href]) }),
    },
    '@mintea/core': { ...budget, ...dates, ...money, ...planning },
    '../lib/auth': { useAuth: unexpected },
    '../lib/breakpoints': { BREAKPOINTS: { md: 768, lg: 1024 }, useBreakpoint: () => ({ width: 390 }) },
    '../lib/supabase': { isSupabaseConfigured: false },
    '../lib/sample': sample,
    '../lib/sampleBudget': sampleBudget,
    '../lib/formKeyboard': formKeyboard,
    '../lib/modalRouteFocus': modalRouteFocus,
    '../lib/overviewLayout': overviewLayout,
    '../lib/samplePreviewNavigation': previewNavigation,
    '../lib/useInlineFocus': { inlineEscape: () => ({}) },
    '../components/BrandMark': { MinteaLockup: empty },
    '../components/ActivityGlyph': { ActivityGlyph: empty },
    '../components/overview/Activity': {},
    '../components/overview/MonthlyCards': { BudgetSnapshot: empty, CashSnapshot: empty },
    '../components/overview/TrendPanel': {},
    '../components/sample/LisbonSkyline.web': lisbonSkyline,
    '../components/sample/SampleBillCalendar': { SampleBillCalendar: unexpected },
    '../components/ui': { Button: empty, Card: pass, IconBadge: empty, IconButton: empty, Money: empty },
  });
  const preview = renderToStaticMarkup(createElement(Preview));
  assert.match(preview, /Savings goal/);
  assert.match(preview, /Exit demo/);
  exit();
  assert.deepEqual(calls, [['push', '/preview'], ['dismissTo', '/']]);
});

test('landing tour links describe actions visitors can perform in the sample', () => {
  const { HowItWorks } = loadRoute('components/landing/HowItWorks.web.tsx', {
    './LandingLink.web': landingLink,
    '@mintea/core': money, '../../lib/sample': sample, './MoneyStories.web': { Arrow: empty },
  });
  const markup = renderToStaticMarkup(createElement(HowItWorks));
  assert.match(markup, /href="\/preview\?section=accounts"[^>]*aria-describedby="tour-accounts-description"/);
  assert.match(markup, /href="\/preview\?section=accounts"[^>]*data-landing-preview/);
  assert.match(markup, /href="\/preview\?section=review"[^>]*aria-describedby="tour-review-description"/);
  assert.match(markup, /href="\/preview\?section=report"[^>]*aria-describedby="tour-report-description"/);
  assert.match(markup, /Put a purchase in a category and see the budget update/);
  assert.doesNotMatch(markup, /split a purchase|make a rule|entries behind each total/i);
});

test('landing what-if results and instructions follow Budget and Bills edits, Undo, and the sample link', () => {
  let slot = 0;
  const states = [];
  const { MoneyStories } = loadRoute('components/landing/MoneyStories.web.tsx', {
    ...featureModules,
    './FeatureMotion.web': { FeatureArt: empty, useFeatureMotion: () => null },
    '../sample/LisbonSkyline.web': lisbonSkyline,
    './LandingLink.web': landingLink,
    react: {
      useImperativeHandle: empty,
      useRef: current => ({ current }),
      useMemo: (compute) => compute(),
      useState(initial) {
        const index = slot++;
        states[index] ??= typeof initial === 'function' ? initial() : initial;
        return [states[index], (next) => { states[index] = typeof next === 'function' ? next(states[index]) : next; }];
      },
    },
    '@mintea/core': { ...budget, ...money, ...planning, ...dates }, '../../lib/sample': sample,
  });
  const render = (returnHref) => {
    slot = 0;
    const { section, edits } = sample.landingSample(returnHref);
    states[2] ??= edits;
    const tree = MoneyStories({ initialSection: section, edits: states[2], onChange(next) { states[2] = next(states[2]); } });
    const stage = findElement(tree, 'div', ({ id }) => id === 'feature-example');
    const pages = Children.toArray(Children.toArray(stage.props.children).at(-1).props.children);
    const detail = findElement(tree, 'div', ({ id }) => id === 'feature-detail');
    assert.equal(detail.props['aria-live'], 'polite');
    const details = Children.toArray(detail.props.children);
    const labels = ['Budget', 'Bills', 'Goals', 'Accounts', 'Activity', 'Reports', 'Investing', 'Credit', 'Privacy'];
    const active = labels.findIndex(label => findElement(tree, 'button', props =>
      findElement(props.children?.[1], 'span', span => span.children === label)).props['aria-pressed']);
    assert.notEqual(active, -1);
    for (const panels of [pages, details]) {
      assert.equal(panels.length, labels.length);
      for (const [i, { props }] of panels.entries()) {
        assert.equal(props.inert, i !== active);
        assert.equal(props['aria-hidden'], i !== active);
      }
    }
    const example = pages[active].props.children;
    const html = renderToStaticMarkup(tree);
    assert.equal(html.match(/id="features-title"/g)?.length, 1);
    const description = findElement(details[active], 'p', props => !props['aria-hidden']).props.children;
    return { tree, description, example: example.type(example.props),
      html: renderToStaticMarkup(example) + renderToStaticMarkup(findElement(tree, landingLink.LandingLink)) };
  };
  const press = (tree, label) => findElement(tree, 'button',
    (props) => props.children === label || props['aria-label']?.startsWith(label) ||
      findElement(props.children?.[1], 'span', span => span.children === label)).props.onClick();

  const budgetBefore = render();
  assert.match(budgetBefore.html, /aria-live="polite" aria-atomic="true"><strong[^>]*>\$868\.32/);
  assert.match(budgetBefore.description, /Put the Cove Market purchase in Groceries/);
  press(render().example, 'Add to Groceries');
  assert.match(render().html, /aria-live="polite" aria-atomic="true"><strong[^>]*>\$781\.90/);
  assert.match(render().description, /Cove Market is in Groceries\. Undo/);
  press(render().example, 'Undo category');
  assert.equal(render().description, budgetBefore.description);
  assert.match(render().html, /<strong[^>]*>\$868\.32/);
  press(render().example, 'Add to Groceries');

  press(render().tree, 'Bills');
  const billsBefore = render();
  assert.match(billsBefore.description, /Mark a bill paid/);
  press(render().example, 'Mark Radio Wave paid');
  assert.match(render().html, /aria-live="polite" aria-atomic="true"><strong[^>]*>\$1,920\.99/);
  assert.match(render().description, /1 of 4 marked paid\. Uncheck/);
  press(render().example, 'Mark Beacon Internet paid');
  assert.match(render().description, /2 of 4 marked paid/);
  press(render().example, 'Mark Radio Wave paid');
  assert.match(render().description, /1 of 4 marked paid/);
  press(render().example, 'Mark Beacon Internet paid');
  assert.equal(render().description, billsBefore.description);
  press(render().example, 'Mark Radio Wave paid');

  press(render().tree, 'Goals');
  assert.match(render().html, /aria-live="polite" aria-atomic="true"><strong[^>]*>4 months.*dateTime="2026-10-31"/);
  press(render().example, '$800');
  assert.match(render().html, /aria-live="polite" aria-atomic="true"><strong[^>]*>2 months.*dateTime="2026-08-31"/);
  assert.match(render().html, /href="\/preview\?section=goal&amp;basket=1&amp;paid=music&amp;monthly=80000"/);

  states.length = 0;
  assert.match(render('/preview?section=bills&paid=music,wifi').description, /2 of 4 marked paid/);
});

test('the six additional feature examples show only their active controls and the appropriate destination', () => {
  const { MoneyStories } = loadRoute('components/landing/MoneyStories.web.tsx', {
    ...featureModules,
    '../sample/LisbonSkyline.web': lisbonSkyline, './LandingLink.web': landingLink,
    '@mintea/core': { ...budget, ...money, ...planning, ...dates }, '../../lib/sample': sample,
  });
  for (const [returnHref, expected] of [
    ['/preview?section=accounts', /Net worth.*\$76,502\.68.*Everyday checking/],
    ['/preview?section=activity&basket=1', /Cove Market.*Groceries.*Maple Coffee/],
    ['/preview?section=report', /June cash flow.*\$3,732\.90.*\$6,496\.00/],
    ['/help?topic=holdings', /Retirement.*\$66,548\.00.*including deposits/],
    ['/help?topic=credit-score', /Credit journal.*Manually entered.*No credit check/],
    ['/privacy', /Sample balances hidden.*Reveal sample balances/],
  ]) {
    const { section, edits } = sample.landingSample(returnHref);
    const html = renderToStaticMarkup(createElement(MoneyStories, { initialSection: section, edits, returnHref }));
    const stage = html.slice(html.indexOf('id="feature-example"'), html.indexOf('data-landing-story='));
    assert.match(stage, expected);
    assert.ok(stage.includes('href="' + returnHref.replaceAll('&', '&amp;') + '"'), returnHref);
    assert.equal(stage.match(/class="mt-example-page" aria-hidden="false"/g)?.length, 1);
    assert.doesNotMatch(stage, /Add to Groceries|Mark Radio Wave paid/);
    if (returnHref === '/privacy') assert.doesNotMatch(stage, /\$[0-9]/);
  }
});

let previewKey = 0;

function webPreview(section, width = 320, { configured = true, signedIn = false, auth = {}, fontScale = 1, limit, fromLanding = false,
  chart = false, height = 568 } = {}) {
  const params = section ? { section, ...(limit ? { limit } : {}) } : {};
  const entries = [{ name: 'preview', key: `preview-${++previewKey}`, params, slots: [], controls: new Map() }];
  if (fromLanding) entries.unshift({ name: 'index', key: 'landing', params: {}, slots: [], controls: new Map() });
  const actions = new Map();
  const links = new Map();
  const fields = new Map();
  const summaries = new Map();
  const focused = [];
  const frames = [];
  const layouts = [];
  const scrolls = [];
  const document = { activeElement: null, visibilityState: 'visible', querySelectorAll: () => [] };
  let scrollOffset = 0;
  const viewport = { measureInWindow: (done) => done(0, 56, width, height - 56) };
  const scrollContent = { measureInWindow: (done) => done(0, 56 - scrollOffset, width, 1200) };
  const panelScroll = { getNativeScrollRef: () => viewport, scrollTo: (options) => { scrolls.push(options); scrollOffset = options.y; } };
  let index = entries.length - 1;
  let lastPanel;
  let onFocus;
  let keyboard;
  let slot = 0;
  let mounted;
  const current = () => entries[index];
  function move(to) {
    if (to < 0 || to >= entries.length) return;
    for (const popped of entries.slice(to + 1, index + 1)) {
      popped.slots = [];
      popped.controls.forEach((node) => { node.isConnected = false; });
      popped.controls.clear();
    }
    index = to;
    document.activeElement = null;
  }
  function setParams(next) {
    current().params = { ...current().params, ...next };
  }
  const router = {
    push({ pathname, params }) {
      assert.equal(pathname, '/preview');
      entries.splice(index + 1, Infinity, { name: 'preview', key: `preview-${++previewKey}`, params, slots: [], controls: new Map() });
      move(index + 1);
    },
    back: () => move(index - 1),
    dismissTo(href) {
      assert.equal(href, '/');
      const landing = entries.slice(0, index + 1).findLastIndex(({ name }) => name === 'index');
      if (landing >= 0) move(landing);
      // With no previous welcome route, Expo replaces only the top entry.
      else entries[index] = { name: 'index', key: 'index', params: {}, slots: [], controls: new Map() };
    },
    setParams,
  };
  class Control {
    constructor(label) { this.label = label; }
    isConnected = true;
    ownerDocument = document;
    closest() { return null; }
    getClientRects() { return [{}]; }
    measureLayout(parent, done) { assert.equal(parent, scrollContent); done(0, 210, 144, 44); }
    scrollIntoView(options) { this.scrollOptions = options; }
    focus() { document.activeElement = this; focused.push(this.label); }
  }
  document.defaultView = { HTMLElement: Control, getComputedStyle: () => ({ visibility: 'visible' }) };
  function control(label) {
    if (!current().controls.has(label)) current().controls.set(label, new Control(label));
    const node = current().controls.get(label);
    if (mounted) {
      mounted.add(node);
      node.isConnected = true;
    }
    return node;
  }
  const react = {
    useState(initial) {
      const slots = current().slots;
      const index = slot++;
      if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial;
      return [slots[index], (next) => { slots[index] = typeof next === 'function' ? next(slots[index]) : next; }];
    },
    useRef(initial) {
      const index = slot++;
      return current().slots[index] ??= { current: initial };
    },
    useEffect: empty, useLayoutEffect: (effect) => layouts.push(effect), useCallback: (callback) => callback,
    useMemo: (callback) => callback(), useSyncExternalStore: (_subscribe, read) => read(),
    useId,
  };
  const platform = { OS: 'web' };
  const Button = (props) => {
    const text = Children.toArray(props.children).find((child) => isValidElement(child) && typeof child.props.children === 'string');
    const label = props.label ?? props.accessibilityLabel ?? text?.props.children;
    const node = control(label);
    if (typeof props.ref === 'function') props.ref(node);
    else if (props.ref) props.ref.current = node;
    actions.set(label, props);
    return props.children ?? props.label;
  };
  const inline = loadRoute('lib/useInlineFocus.ts', { react, 'react-native': { Platform: platform } });
  const native = {
    Platform: platform, Pressable: Button, useWindowDimensions: () => ({ width, height, fontScale }),
    ScrollView: ({ ref, children }) => { if (ref) ref.current = panelScroll; return children; },
    View: ({ children, ref, onKeyUp, role, accessibilityLabel, className, dataSet, 'aria-live': live, 'aria-labelledby': labelledBy }) => {
      if (ref && role === 'main') ref.current = scrollContent;
      if (onKeyUp) keyboard = onKeyUp;
      return createElement(role === 'main' ? 'main' : 'div', {
        'aria-live': live, ...(accessibilityLabel === 'Try a change' ? { className, 'aria-label': accessibilityLabel } : {}),
        ...(dataSet?.sampleCategoryGrid ? { role, 'aria-labelledby': labelledBy, 'data-sample-category-grid': dataSet.sampleCategoryGrid } : {}),
      }, children);
    },
    Text: ({ children, ref, nativeID, 'aria-level': level }) => {
      if (ref) ref.current = control(children);
      if (level) return createElement(`h${level}`, { id: nativeID }, children);
      return nativeID ? createElement('span', { id: nativeID }, children) : children;
    },
  };
  const core = { ...budget, ...dates, ...money, ...planning, addBillDays, addBillMonths, recurringTotals };
  const ui = { Button, Card: pass, DecorativeIcon: empty,
    Field: (props) => { fields.set(props.label, props); return null; },
    IconBadge: empty, IconButton: Button, Money: ({ cents }) => money.formatMoney(cents) };
  const shared = { react, 'react-native': native, '@mintea/core': core, '../ui': ui };
  const billCalendar = loadRoute('components/BillCalendar.tsx', {
    ...shared, './ui': ui, '../lib/theme': theme, './billCalendarView': billCalendarView,
  }, { document });
  const sampleBillCalendar = loadRoute('components/sample/SampleBillCalendar.tsx', {
    ...shared, '../../lib/sample': sample, '../BillCalendar': billCalendar,
  }, { requestAnimationFrame: (callback) => frames.push(callback) });
  const { ComingUp } = loadRoute('components/overview/Activity.tsx', {
    ...shared, '../../lib/theme': theme, '../ActivityGlyph': { ActivityGlyph: empty },
  });
  const icons = { __esModule: true, default: empty };
  const chartModules = { ...shared, '@mintea/core': { ...core, ...financialCharts }, '@expo/vector-icons/Ionicons': icons,
    '../../lib/theme': theme, '../../lib/choiceKeyboard': choiceKeyboard };
  const trend = chart ? loadRoute('components/overview/TrendPanel.tsx', {
    ...chartModules, '../../lib/overviewLayout': overviewLayout,
    '../../lib/useMotionAllowed': { useMotionAllowed: () => false },
    './MonthlyCards': { LeafContours: empty }, '../accounts/FittedAccountBalance': { FittedAccountBalance: empty },
    './TrendControls': loadRoute('components/overview/TrendControls.tsx', chartModules, { Node: Control, HTMLElement: Control }),
    '../FinancialChart': { FinancialChart: ({ onOverviewAxisReady, chartType, height: plotHeight }) => {
      onOverviewAxisReady?.({ measureLayout(parent, done) {
        assert.equal(parent, scrollContent);
        done(0, 460 + plotHeight, width - 32, 16);
      } });
      return `Financial plot ${chartType}`;
    }, balancePointStatus: empty },
  }, { document, requestAnimationFrame: (callback) => frames.push(callback), cancelAnimationFrame: empty }) : { TrendPanel: empty };
  const { default: Preview } = loadRoute('app/preview.tsx', {
    '../sample-preview.css': {},
    react, '@expo/vector-icons/Ionicons': { __esModule: true, default: empty }, 'react-native-safe-area-context': { SafeAreaView: pass },
    'react-native': native,
    'expo-router': {
      Link: ({ href, children, onPress, dismissTo, replace }) => {
        const path = typeof href === 'string' ? href : `${href.pathname}?${new URLSearchParams(href.params)}`;
        // A Link-level onPress overrides the handler injected into RN Web Pressable.
        assert.equal(onPress, undefined);
        links.set(path, { onPress: children.props.onPress, dismissTo, replace });
        return createElement('a', { href: path }, children);
      },
      useFocusEffect: (effect) => onFocus.push(effect),
      useLocalSearchParams: () => current().params, useRouter: () => router, useRoute: current,
      useNavigation: () => {
        const key = current().key;
        return { getState: () => ({ routes: entries.slice(0, index + 1) }), setParams, isFocused: () => current().key === key };
      },
    },
    '@mintea/core': core,
    '../lib/auth': { useAuth: () => ({ session: signedIn ? {} : null, ...auth }) },
    '../lib/breakpoints': { BREAKPOINTS: { md: 768, lg: 1024 }, useBreakpoint: native.useWindowDimensions },
    '../lib/supabase': { isSupabaseConfigured: configured }, '../lib/sample': sample, '../lib/useInlineFocus': inline,
    '../lib/sampleBudget': sampleBudget,
    '../lib/formKeyboard': formKeyboard,
    '../lib/modalRouteFocus': modalRouteFocus,
    '../lib/overviewLayout': overviewLayout,
    '../lib/samplePreviewNavigation': previewNavigation,
    '../lib/theme': theme, '../components/BrandMark': { MinteaMark: ({ size }) => 'Mark ' + size, MinteaLockup: () => 'Mintea' },
    '../components/ActivityGlyph': { ActivityGlyph: empty },
    '../components/overview/Activity': { Activity: empty, ComingUp },
    '../components/overview/TrendPanel': trend,
    '../components/overview/MonthlyCards': {
      BudgetSnapshot: (props) => { summaries.set('budget', props); return null; },
      CashSnapshot: (props) => { summaries.set('report', props); return null; },
    },
    '../components/sample/LisbonSkyline.web': lisbonSkyline,
    '../components/sample/SampleBillCalendar': sampleBillCalendar,
    '../components/ui': { ...ui, Loading: () => 'Opening Mintea' },
  }, { document, HTMLElement: Control, requestAnimationFrame: (callback) => frames.push(callback), cancelAnimationFrame: empty });
  return {
    actions, fields, focused, summaries, control, scrolls,
    active: () => document.activeElement,
    routeName: () => current().name,
    params: () => current().params,
    back: () => move(index - 1), forward: () => move(index + 1),
    resize(nextWidth) { width = nextWidth; },
    pressLink(href, options = {}) {
      links.get(href).onPress({ button: 0, currentTarget: { target: '' }, ...options });
    },
    followAccount(href, label, remount = false) {
      links.get(href).onPress({ button: 0, currentTarget: control(label) });
      if (remount) {
        current().slots = [];
        current().controls.forEach((node) => { node.isConnected = false; });
        current().controls.clear();
      }
      entries.splice(index + 1, Infinity, { name: '(auth)', key: 'auth', params: {}, slots: [], controls: new Map() });
      move(index + 1);
      lastPanel = null;
    },
    followExit() {
      const exit = links.get('/');
      assert.equal(exit.dismissTo, true);
      assert.equal(exit.replace, undefined);
      exit.onPress({ button: 0, currentTarget: { target: '' } });
      router.dismissTo('/');
    },
    press(label, input = 'keyboard') {
      const target = control(label);
      if (input === 'keyboard') document.activeElement = target;
      actions.get(label).onPress({ currentTarget: input === 'keyboard' ? document : target });
    },
    pressSummary(page) { summaries.get(page).onPress({ currentTarget: control(page) }); },
    escape(event) { keyboard(event); },
    render() {
      slot = 0;
      actions.clear();
      links.clear();
      fields.clear();
      summaries.clear();
      keyboard = undefined;
      onFocus = [];
      mounted = new Set();
      const markup = renderToStaticMarkup(createElement(Preview));
      const summaryControls = new Set(summaries.keys());
      for (const [label, node] of current().controls) {
        if (!mounted.has(node) && !summaryControls.has(label)) node.isConnected = false;
      }
      mounted = undefined;
      if (document.activeElement?.isConnected === false) document.activeElement = null;
      const panel = JSON.stringify([current().key, current().params]);
      if (lastPanel !== panel) onFocus.forEach((effect) => effect());
      lastPanel = panel;
      layouts.splice(0).forEach((effect) => effect());
      frames.splice(0).forEach((callback) => callback());
      return markup;
    },
  };
}

test('chart options in the demo reveal the changed plot at 320 × 568 and keep keyboard focus', () => {
  const trigger = 'Chart options, Net worth';
  for (const [width, height, expectedScrolls] of [[320, 568, [{ y: 80, animated: false }]], [1280, 900, []]]) {
    const screen = webPreview('overview', width, { chart: true, height });
    assert.match(screen.render(), /Financial plot line/);
    screen.press(trigger);
    screen.render();
    screen.press('Bar chart');
    assert.match(screen.render(), /Financial plot bar/);
    assert.equal(screen.active(), screen.control(trigger));
    assert.deepEqual(screen.scrolls, expectedScrolls);

    screen.press(trigger);
    screen.render();
    screen.press('Bar chart');
    screen.render();
    assert.deepEqual(screen.scrolls, expectedScrolls);
  }
});

test('sample overview cards navigate to detail summaries that leave navigation to the back controls', () => {
  for (const [page, hint, heading] of [
    ['budget', 'Opens the sample budget', 'June budget'],
    ['report', 'Opens the sample cash flow report', 'June cash flow'],
  ]) {
    const screen = webPreview('overview');
    screen.render();
    assert.equal(screen.summaries.get(page).navigationHint, hint);
    screen.pressSummary(page);
    assert.ok(screen.render().includes(`<h1>${heading}</h1>`));
    assert.equal(screen.summaries.get(page).onPress, undefined);
    assert.ok(screen.actions.get('Back to sample overview'));
    screen.press('Back to sample overview');
    screen.render();
    assert.equal(screen.focused.at(-1), page);
  }
});

test('shared monthly cards expose navigation cues only when attached to a destination', () => {
  const presses = [];
  const actions = new Map();
  const { BudgetSnapshot, CashSnapshot } = loadRoute('components/overview/MonthlyCards.tsx', {
    'react-native': {
      Pressable: ({ children, onPress, accessibilityHint, accessibilityLabel, accessibilityRole }) => {
        actions.set(accessibilityHint, onPress);
        return createElement('button', { role: accessibilityRole, 'data-hint': accessibilityHint, 'aria-label': accessibilityLabel }, children);
      },
      View: ({ children, className }) => createElement('div', { className }, children),
      Text: ({ children, accessibilityRole, 'aria-level': level }) =>
        accessibilityRole === 'header' ? createElement('h' + level, null, children) : children,
    },
    '@expo/vector-icons/Ionicons': { __esModule: true, default: ({ name }) => createElement('span', { 'data-icon': name }) },
    'react-native-svg': { __esModule: true, default: pass, Path: empty },
    '@mintea/core': money, '../../lib/theme': theme, '../../lib/overview': { cashFlowBars },
    '../reports/spendingDisplay': {}, '../reports/savingsRatePresentation': savingsRates,
    '../reports/SavingsRateDetails': { SavingsRateDetails: empty }, '../ui': { Card: pass, Money: ({ cents }) => money.formatMoney(cents) },
  });
  const rows = sample.sampleRows();
  for (const [Component, props, hint, amount] of [
    [BudgetSnapshot, { total: budget.budgetTotal(sample.sampleSpending(rows)), month: 'June' }, 'Opens this month in Budget', '$868.32'],
    [CashSnapshot, { report: sample.sampleCashFlow(rows), month: 'June', currency: 'USD' }, 'Opens this month in Reports', '$3,732.90'],
  ]) {
    const linked = renderToStaticMarkup(createElement(Component, { ...props, onPress: () => presses.push(hint) }));
    assert.ok(linked.includes(`role="button" data-hint="${hint}"`));
    assert.match(linked, /data-icon="arrow-forward"/);
    if (Component === BudgetSnapshot) {
      assert.doesNotMatch(linked, /categor(?:y|ies) over/);
      const multiple = renderToStaticMarkup(createElement(Component, { ...props, overLimitCount: 2 }));
      assert.match(multiple, /2 categories over their limits/);
      assert.match(linked, /<h2>June budget<\/h2>.*\$868\.32.*<button [^>]*aria-label="Open June budget"><\/button>/);
    }
    actions.get(hint)();

    const summary = renderToStaticMarkup(createElement(Component, props));
    assert.ok(summary.includes(amount));
    assert.doesNotMatch(summary, /<button|data-hint|arrow-forward|hover:/);
  }
  assert.deepEqual(presses, ['Opens this month in Budget', 'Opens this month in Reports']);
});

test('web sample returns review to its source and Escape cancels a budget edit with its trigger focused', () => {
  const screen = webPreview('budget');
  const initial = screen.render();
  assert.match(initial, /href="\/\(auth\)\/sign-in">Sign in<\/a>/);
  assert.match(initial, /<main><div><div>[^<]*<h1>June budget<\/h1>/);
  screen.press('Edit Groceries limit');
  screen.render();
  const input = screen.fields.get('Groceries limit (USD)');
  assert.equal(input.selectTextOnFocus, true);
  input.onChangeText('700');
  screen.render();
  const eventCalls = [];
  screen.escape({ key: 'Escape', preventDefault: () => eventCalls.push('prevent'), stopPropagation: () => eventCalls.push('stop') });
  assert.deepEqual(eventCalls, ['prevent', 'stop']);
  assert.equal(screen.render(), initial);
  assert.equal(screen.focused.at(-1), 'Edit Groceries limit');
  screen.press('Review unplanned purchase');
  assert.match(screen.render(), /<h1>Review a transaction<\/h1>/);
  assert.ok(screen.actions.get('Back to June budget'));
  screen.actions.get('Groceries').onPress();
  assert.match(screen.render(), /<h1>June budget<\/h1>.*Cove Market categorized as Groceries/);
});

test('demo Back and Forward restore the panel and retain committed edits only', () => {
  const screen = webPreview('overview');
  screen.render();
  screen.pressSummary('budget');
  assert.equal(screen.params().section, 'budget');
  assert.match(screen.render(), /<h1>June budget<\/h1>/);
  screen.press('Edit Groceries limit');
  assert.deepEqual(screen.params(), { section: 'budget', limit: 'Groceries' });
  screen.render();
  screen.fields.get('Groceries limit (USD)').onChangeText('600.25');
  screen.render();
  screen.back();
  assert.match(screen.render(), /\$550\.00/);
  assert.equal(screen.focused.at(-1), 'Edit Groceries limit');
  screen.forward();
  screen.render();
  assert.equal(screen.fields.get('Groceries limit (USD)').value, '550.00');
  screen.fields.get('Groceries limit (USD)').onChangeText('600.25');
  assert.match(screen.render(), /aria-live="polite">\$257\.09 left with the new limit/);
  screen.press('Apply limit');
  assert.match(screen.render(), /aria-live="polite">Groceries limit updated to \$600\.25\. \$257\.09 left with the new limit/);

  screen.back();
  assert.match(screen.render(), /<h1>Overview<\/h1>/);
  screen.forward();
  assert.match(screen.render(), /\$600\.25/);
  screen.press('Review unplanned purchase');
  assert.deepEqual(screen.params(), { section: 'review', entry: '1' });
  assert.match(screen.render(), /<h1>Review a transaction<\/h1>.*Cove Market/);
  screen.back();
  screen.render();
  assert.equal(screen.focused.at(-1), 'Review unplanned purchase');
  screen.forward();
  assert.match(screen.render(), /<h1>Review a transaction<\/h1>.*Cove Market/);
});

test('switching budget editors replaces the abandoned draft and restores focus to the new category', () => {
  const screen = webPreview('budget');
  screen.render();
  screen.press('Edit Groceries limit');
  screen.render();
  screen.fields.get('Groceries limit (USD)').onChangeText('777');
  screen.press('Edit Rent limit');
  screen.render();
  assert.equal(screen.fields.get('Groceries limit (USD)'), undefined);
  screen.back();
  screen.render();
  assert.equal(screen.fields.size, 0);
  assert.equal(screen.focused.at(-1), 'Edit Rent limit');

  screen.forward();
  screen.render();
  assert.ok(screen.fields.has('Rent limit (USD)'));
  screen.press('Cancel');
  screen.render();
  screen.press('Edit Groceries limit');
  screen.render();
  assert.equal(screen.fields.get('Groceries limit (USD)').value, '550.00');
});

test('reviewing an unplanned purchase interrupts a draft without leaving a second budget entry in history', () => {
  const screen = webPreview('overview');
  screen.render();
  screen.press('Adjust budget');
  screen.render();
  screen.press('Edit Groceries limit');
  screen.render();
  screen.fields.get('Groceries limit (USD)').onChangeText('777');
  screen.press('Review unplanned purchase');
  assert.match(screen.render(), /<h1>Review a transaction<\/h1>/);
  screen.press('Back to June budget');
  assert.match(screen.render(), /<h1>June budget<\/h1>/);
  assert.equal(screen.fields.size, 0);
  assert.equal(screen.focused.at(-1), 'Review unplanned purchase');

  screen.forward();
  assert.match(screen.render(), /<h1>Review a transaction<\/h1>/);
  screen.press('Groceries');
  assert.match(screen.render(), /<h1>June budget<\/h1>.*Cove Market categorized as Groceries/);
  assert.equal(screen.focused.at(-1), 'June budget');
  screen.back();
  assert.match(screen.render(), /<h1>Overview<\/h1>/);
  assert.equal(screen.focused.at(-1), 'Adjust budget');
});

test('reviewing from a directly linked editor returns to the budget even without a prior demo panel', () => {
  const screen = webPreview('budget', 320, { limit: 'Groceries' });
  screen.render();
  screen.fields.get('Groceries limit (USD)').onChangeText('777');
  screen.press('Review unplanned purchase');
  assert.match(screen.render(), /<h1>Review a transaction<\/h1>/);
  screen.press('Back to June budget');
  assert.match(screen.render(), /<h1>June budget<\/h1>/);
  assert.equal(screen.fields.size, 0);
  assert.equal(screen.focused.at(-1), 'Review unplanned purchase');
  screen.press('Edit Groceries limit');
  screen.render();
  assert.equal(screen.fields.get('Groceries limit (USD)').value, '550.00');
});

test('after changing the activity category the in-demo Back control returns to the cash flow report', () => {
  const screen = webPreview('overview');
  screen.render();
  screen.pressSummary('report');
  screen.render();
  screen.press('View all activity');
  screen.render();
  screen.press('Field Supply, June 10, 2026, Shopping, +$26.00');
  screen.render();
  screen.press('Subscriptions');
  assert.match(screen.render(), /<h1>June activity<\/h1>.*Field Supply categorized as Subscriptions/);
  screen.press('Back to June cash flow');
  assert.match(screen.render(), /<h1>June cash flow<\/h1>.*Subscriptions\$15\.01 net credit/);
  assert.equal(screen.focused.at(-1), 'View all activity');
  screen.back();
  assert.match(screen.render(), /<h1>Overview<\/h1>/);
});

test('canceling a directly linked editor focuses the now-collapsed limit control', () => {
  const screen = webPreview('budget', 320, { limit: 'Groceries' });
  screen.render();
  screen.press('Cancel');
  assert.match(screen.render(), /<h1>June budget<\/h1>/);
  assert.equal(screen.fields.size, 0);
  assert.equal(screen.focused.at(-1), 'Edit Groceries limit');
});

test('web demo stacks its full action labels at narrow readable widths and keeps the actions keyboard accessible', () => {
  for (const [width, fontScale] of [[280, 1], [390, 1.8]]) {
    const phone = webPreview('overview', width, { fontScale });
    assert.match(phone.render(), /class="[^"]*flex-col[^"]*" aria-label="Try a change"/);
    for (const label of ['Adjust budget', 'Check bills', 'Plan a goal']) {
      assert.match(renderToStaticMarkup(phone.actions.get(label).children), new RegExp(label));
      phone.press(label);
      phone.render();
      phone.press('Back to sample overview');
      phone.render();
      assert.equal(phone.focused.at(-1), label);
    }
  }

  const ordinaryPhone = webPreview('overview', 390);
  assert.match(ordinaryPhone.render(), /class="[^"]*flex-row flex-wrap[^"]*" aria-label="Try a change"/);
  assert.match(ordinaryPhone.actions.get('Adjust budget').className, /min-w-\[min\(100%,4\.875rem\)\] flex-\[1_1_4\.875rem\]/);
});

test('Exit demo discards offline edits even when browser history retains older preview routes', () => {
  const screen = webPreview('overview', 320, { configured: false });
  screen.render();
  screen.press('Check bills');
  screen.render();
  screen.press('Paid, Radio Wave');
  assert.match(screen.render(), /\$1,920\.99/);
  screen.back();
  screen.render();
  screen.forward();
  screen.render();
  assert.equal(screen.actions.get('Paid, Radio Wave').accessibilityState.checked, true);

  screen.press('Exit demo');
  assert.equal(screen.routeName(), 'index');
  screen.back();
  assert.match(screen.render(), /<h1>Overview<\/h1>/);
  screen.press('Check bills');
  assert.match(screen.render(), /\$1,935\.98/);
  assert.equal(screen.actions.get('Paid, Radio Wave').accessibilityState.checked, false);
});

test('abandoning an editor and leaving the demo clears its draft even when the budget entry is retained', () => {
  const screen = webPreview('budget', 320, { configured: false });
  screen.render();
  screen.press('Edit Groceries limit');
  screen.render();
  screen.fields.get('Groceries limit (USD)').onChangeText('777');
  screen.render();
  screen.press('Review unplanned purchase');
  screen.render();
  screen.press('Exit demo');
  screen.back();
  screen.render();
  assert.equal(screen.fields.size, 0);
  screen.press('Edit Groceries limit');
  screen.render();
  assert.equal(screen.fields.get('Groceries limit (USD)').value, '550.00');
});

test('small demo headers leave room for Reset and Exit without shrinking native touch targets', () => {
  for (const [width, fontScale, brand] of [[320, 1, 'Mark 32'], [390, 1, 'Mintea'], [390, 2, 'Mark 32']]) {
    const demo = webPreview('overview', width, { configured: false, fontScale });
    assert.ok(demo.render().includes(brand));
    for (const label of ['Reset demo', 'Exit demo', 'Adjust budget', 'Check bills', 'Plan a goal']) {
      const styles = demo.actions.get(label).className.split(' ');
      for (const [platform, minimum] of [['ios', 44], ['android', 48]]) {
        assert.ok(styles.includes(`${platform}:min-h-[${minimum}px]`), label);
        assert.ok(styles.includes(`${platform}:min-w-[${minimum}px]`), label);
      }
    }
  }
});

test('configured web demos visibly offer Exit demo to return home on small and wide screens', () => {
  for (const width of [320, 1080]) {
    for (const signedIn of [false, true]) {
      const screen = webPreview('bills', width, { signedIn });
      assert.match(screen.render(), /<a href="\/">Exit demo<\/a>/);
      assert.equal(screen.actions.get('Exit demo').accessibilityRole, 'link');
    }
  }
});

test('compact web demos group account links near the heading and above sample tasks', () => {
  for (const [width, fontScale] of [[320, 1], [390, 1], [430, 1], [390, 2]]) {
    const narrow = webPreview('overview', width, { fontScale, chart: true });
    const [header, content] = narrow.render().split('<main>');
    assert.match(header, /Exit demo.*Reset/);
    assert.doesNotMatch(header, /Sign in|Check signup availability/);
    assert.match(content, /<h1>Overview<\/h1>.*Check signup availability.*Sign in.*aria-label="Try a change".*Choose a category.*Financial plot/);
    for (const label of ['Check signup availability', 'Sign in']) {
      const action = narrow.actions.get(label);
      assert.equal(action.accessibilityRole, 'link');
      assert.match(action.className, /\bmin-h-11\b/);
      assert.equal(content.split(label).length, 2);
    }
  }
  const [, detail] = webPreview('goal', 320, { fontScale: 2 }).render().split('<main>');
  assert.match(detail, /<h1>Savings goal<\/h1>.*Check signup availability.*Sign in.*Projected completion/);

  const [desktopHeader, desktopContent] = webPreview('overview', 1080).render().split('<main>');
  assert.match(desktopHeader, /Exit demo.*Reset.*Sign in.*Check signup availability/);
  assert.doesNotMatch(desktopContent, /Check signup availability/);
});

test('Back from either auth form restores its demo link even after a remount and layout change', () => {
  for (const [href, label] of [['/(auth)/sign-in?mode=sign-up', 'Check signup availability'], ['/(auth)/sign-in', 'Sign in']]) {
    const screen = webPreview('goal', 1080);
    screen.render();
    screen.press('$800');
    assert.match(screen.render(), /2 months/);
    const originalLink = screen.control(label);
    originalLink.focus();
    screen.followAccount(href, label, true);
    assert.equal(screen.routeName(), '(auth)');
    screen.resize(320);
    screen.back();
    assert.match(screen.render(), /4 months/);
    assert.equal(originalLink.isConnected, false);
    assert.equal(screen.active(), screen.control(label));
    assert.deepEqual(screen.control(label).scrollOptions, { block: 'nearest', inline: 'nearest', behavior: 'instant' });

    screen.press('Back to sample overview');
    assert.match(screen.render(), /<h1>Overview<\/h1>/);
    assert.equal(screen.focused.at(-1), 'Overview');
  }
});

test('Exit demo returns to the landing entry and Back does not reopen a prior sample panel', () => {
  const screen = webPreview('overview', 320, { fromLanding: true });
  screen.render();
  screen.press('Check bills');
  screen.render();
  screen.press('Paid, Radio Wave');
  assert.match(screen.render(), /\$1,920\.99/);

  screen.followExit();
  assert.equal(screen.routeName(), 'index');
  screen.back();
  assert.equal(screen.routeName(), 'index');
});

test('sample goals compare every monthly pace against the same balance on compact and wide screens', () => {
  for (const [width, fontScale] of [[320, 1], [390, 1], [667, 1], [1280, 1], [320, 2]]) {
    const screen = webPreview('goal', width, { fontScale });
    const initial = screen.render();
    assert.match(initial, /\$1,600.*to go.*\$2,400 of \$4,000 saved · 60%/);
    assert.match(initial, /October 31, 2026.*4 months at this pace\./);
    assert.doesNotMatch(initial, /sooner than|later than/);
    assert.equal(initial.includes('viewBox="0 0 400 100"'), width / fontScale >= 380);
    for (const [label, expected] of [
      ['$800', /August 31, 2026.*2 months at this pace\. 2 months sooner than at \$400 a month/],
      ['$200', /February 28, 2027.*8 months at this pace\. 4 months later than at \$400 a month/],
      ['$400', /October 31, 2026.*4 months at this pace\./],
    ]) {
      screen.press(label);
      const markup = screen.render();
      assert.match(markup, expected);
      assert.match(markup, /\$1,600.*to go.*\$2,400 of \$4,000 saved · 60%/);
      assert.equal(screen.actions.get(label)['aria-pressed'], true);
      assert.equal(['$200', '$400', '$800'].filter(key => screen.actions.get(key)['aria-pressed']).length, 1);
    }
  }
});

test('the web demo stays interactive and offers Exit while a saved sign-in is restoring', () => {
  const auth = { isLoading: true };
  const screen = webPreview('goal', 320, { auth });
  assert.match(screen.render(), /<a href="\/">Exit demo<\/a>.*Savings goal/);
  assert.equal(screen.actions.has('Sign in'), false);
  assert.equal(screen.actions.has('Check signup availability'), false);
  assert.equal(screen.actions.has('Open app'), false);
  screen.press('$800');
  assert.match(screen.render(), /2 months/);

  auth.isLoading = false;
  auth.signInRestore = { canForget: true };
  assert.doesNotMatch(screen.render(), /Check signup availability|Open app/);
  auth.signInRestore = null;
  auth.session = {};
  assert.match(screen.render(), /Open app.*2 months/);
  screen.pressLink('/');
  assert.match(screen.render(), /4 months/);
});

test('configured exit links discard the demo only when followed in the same tab', () => {
  for (const [href, signedIn] of [
    ['/', false], ['/(auth)/sign-in', false], ['/(auth)/sign-in?mode=sign-up', false], ['/(tabs)/dashboard', true],
  ]) {
    const screen = webPreview('goal', 320, { signedIn });
    screen.render();
    screen.press('$800');
    assert.match(screen.render(), /2 months/);
    for (const options of [
      { metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 },
      { currentTarget: { target: '_blank' } }, { defaultPrevented: true },
    ]) {
      screen.pressLink(href, options);
      assert.match(screen.render(), /2 months/);
    }
    screen.pressLink(href);
    assert.match(screen.render(), /4 months/);
  }
});

test('the logged-out preview explains the sample reset and links directly to account setup', () => {
  const preview = webPreview('overview');
  const signedOut = preview.render();
  assert.match(signedOut, /href="\/\(auth\)\/sign-in\?mode=sign-up">Check signup availability<\/a>/);
  const notice = preview.actions.get('Check signup availability')['aria-describedby'];
  assert.ok(notice);
  assert.equal(preview.actions.get('Sign in')['aria-describedby'], notice);
  assert.ok(signedOut.includes(`<span id="${notice}">Fictional data. Leaving for signup or sign-in clears sample edits.</span>`));
  const signedIn = webPreview('overview', 320, { signedIn: true }).render();
  assert.match(signedIn, /href="\/\(tabs\)\/dashboard">Open app<\/a>/);
  assert.doesNotMatch(signedIn, /clears sample edits/);
  const offline = webPreview('overview', 320, { configured: false }).render();
  assert.match(offline, /Exit demo/);
  assert.doesNotMatch(offline, /Check signup availability|clears sample edits/);
});

test('demo Back focuses the pointer opener even when the browser leaves focus elsewhere', () => {
  const screen = webPreview('overview');
  screen.render();
  assert.equal(screen.focused.at(-1), 'Overview');
  screen.press('Adjust budget', 'pointer');
  screen.render();
  screen.back();
  screen.render();
  assert.equal(screen.focused.at(-1), 'Adjust budget');
  assert.deepEqual(screen.control('Adjust budget').scrollOptions, { block: 'nearest', inline: 'nearest', behavior: 'instant' });
  screen.press('Reset demo');
  assert.match(screen.render(), /Sample restored/);
  assert.equal(screen.active(), screen.control('Reset demo'));
});

test('demo panel links accept only known pages and fictional entries and editors', () => {
  assert.deepEqual(previewNavigation.previewPanel({ section: '__proto__', entry: '1', limit: 'Groceries' }),
    { page: 'overview', entry: '1', limit: null });
  assert.deepEqual(previewNavigation.previewPanel({ section: ['budget'], limit: 'Groceries' }),
    { page: 'overview', entry: '1', limit: null });
  assert.deepEqual(previewNavigation.previewPanel({ section: 'review', entry: '2', limit: 'Groceries' }),
    { page: 'review', entry: '2', limit: null });
  assert.deepEqual(previewNavigation.previewPanel({ section: 'budget', entry: '2', limit: 'other' }),
    { page: 'budget', entry: '1', limit: null });
});

test('a new demo visit seeds independently and reset clears the existing visit across panels', () => {
  const seeded = previewNavigation.previewSession('seeded-visit', { section: 'goal', monthly: '80000' });
  assert.equal(seeded.read().edits.monthlyCents, 80000);
  seeded.update((edits) => ({ ...edits, limits: { Groceries: 61000 } }));
  const anotherPanel = previewNavigation.previewSession('seeded-visit', { section: 'budget' });
  assert.equal(anotherPanel.read().edits.limits.Groceries, 61000);
  assert.deepEqual(previewNavigation.previewSession('new-visit', {}).read().edits, sample.createSampleEdits());
  anotherPanel.reset();
  assert.deepEqual(seeded.read().edits, sample.createSampleEdits());
});

test('web sample calendar filters the agenda and synchronizes bill markers and totals', () => {
  for (const width of [320, 1440]) {
    const screen = webPreview('bills', width);
    const june = screen.render();
    assert.match(june, /aria-live="polite">Still expected in the next 30 days<div>\$1,935\.98<\/div>/);
    assert.match(june, /0 of 4 bills marked paid\$0\.00/);
    if (width === 320) {
      assert.match(june, /<h2>Jun 20 – Jul 19<\/h2>/);
      assert.doesNotMatch(june, /<h2>Next 30 days<\/h2>/);
      assert.match(screen.actions.get('Paid, Apartment rent').className, /min-w-\[44px\]/);
      assert.match(june, /Apartment rentJul 1<\/div>\$1,850\.00/);
    } else {
      assert.match(june, /<h2>Next 30 days<\/h2>/);
      assert.match(june, /Jun 20 – Jul 19/);
    }
    assert.match(june, /<h3>Jun 2026<\/h3>.*\$74\.99 left.*Radio Wave.*Beacon Internet/);
    assert.match(june, /<h3>Jul 2026<\/h3>.*\$1,860\.99 left.*Apartment rent.*Clover Cinema/);
    assert.doesNotMatch(june, /Paid or posted|Skipped/);
    assert.equal(screen.actions.get('Paid, Apartment rent').accessibilityState.checked, false);
    if (width === 320) {
      assert.equal(screen.actions.has('Next month'), false);
      screen.press('View calendar');
    }
    assert.match(screen.render(), /<h2>Jun 2026<\/h2>/);
    assert.equal(screen.actions.get('June 20, 2026, Demo date').tabIndex, 0);
    assert.equal(screen.actions.get('Previous month').disabled, true);
    screen.press('June 21, 2026');
    assert.match(screen.render(), /No sample bills on this date/);
    assert.equal(screen.actions.get('June 21, 2026')['aria-pressed'], true);
    assert.equal(screen.actions.has('Paid, Radio Wave'), false);
    screen.press('Show full month');
    screen.render();
    assert.equal(screen.active(), screen.control('Bills this month'));
    screen.press('June 22, 2026, 1 scheduled');
    screen.render();
    assert.equal(screen.actions.has('Paid, Beacon Internet'), false);
    const bill = screen.actions.get('Paid, Radio Wave');
    assert.equal(bill.accessibilityRole, 'checkbox');
    assert.equal(bill.accessibilityState.checked, false);
    bill.onPress();
    const marked = screen.render();
    assert.match(marked, /aria-live="polite">Still expected in the next 30 days<div>\$1,920\.99<\/div>/);
    assert.match(marked, /1 of 4 bills marked paid\$14\.99/);
    if (width === 320) assert.match(marked, /\$1,920\.99 still expected in the next 30 days/);
    assert.equal(screen.actions.get('Paid, Radio Wave').accessibilityState.checked, true);
    assert.equal(screen.actions.get('June 22, 2026, 1 paid')['aria-pressed'], true);
    screen.press('Next month');
    assert.match(screen.render(), /<h2>Jul 2026<\/h2>.*Apartment rent/);
    assert.equal(screen.actions.get('Next month').disabled, true);
    assert.equal(screen.actions.has('Paid, Radio Wave'), false);
    screen.press('Go to demo date');
    assert.match(screen.render(), /<h2>Jun 2026<\/h2>/);
    assert.equal(screen.actions.get('Paid, Beacon Internet').accessibilityState.checked, false);
    assert.equal(screen.actions.get('Paid, Radio Wave').accessibilityState.checked, true);
    screen.actions.get('Paid, Radio Wave').onPress();
    assert.match(screen.render(), /\$1,935\.98/);
    assert.ok(screen.actions.has('June 22, 2026, 1 scheduled'));
    screen.press('Show 30 days');
    assert.match(screen.render(), /\$74\.99 left.*\$1,860\.99 left/);
    if (width === 1440) assert.equal(screen.active(), screen.control('Next 30 days'));
    screen.press('Paid, Apartment rent');
    assert.match(screen.render(), /\$85\.98.*\$74\.99 left.*\$10\.99 left/);
    screen.press('Paid, Clover Cinema');
    assert.match(screen.render(), /<h3>Jul 2026<\/h3>.*All paid/);
    screen.press('Paid, Apartment rent');
    assert.match(screen.render(), /<h3>Jul 2026<\/h3>.*\$1,850\.00 left/);
  }
});

test('sample budget keeps exact overages available after leaving the editor and returning', () => {
  for (const [width, fontScale] of [[320, 2], [390, 1], [1440, 1]]) {
    const screen = webPreview('overview', width, { fontScale });
    screen.render();
    screen.pressSummary('budget');
    assert.match(screen.render(), /Your plan excludes the \$86\.42 at Cove Market until you choose a category/);
    screen.press('Review unplanned purchase');
    screen.render();
    screen.actions.get('Groceries').onPress();
    assert.doesNotMatch(screen.render(), /Your plan excludes/);
    const edit = value => {
      screen.press('Edit Groceries limit');
      screen.render();
      screen.fields.get('Groceries limit (USD)').onChangeText(value);
      screen.render();
      screen.press('Apply limit');
      screen.render();
    };
    edit('400');
    screen.back();
    screen.render();
    assert.equal(screen.summaries.get('budget').total.remainingCents, 63190);
    assert.equal(screen.summaries.get('budget').overLimitCount, 1);
    screen.pressSummary('budget');
    const markup = screen.render();
    const ids = screen.actions.get('Edit Groceries limit')['aria-describedby'].split(' ');
    assert.ok(markup.includes('<span id="' + ids[0] + '">$429.58 of $400.00</span>'));
    assert.ok(markup.includes('<span id="' + ids[1] + '">$29.58 over limit</span>'));
    edit('0');
    assert.match(screen.render(), /\$429\.58 over limit/);
    edit('429.58');
    assert.equal(screen.summaries.get('budget').overLimitCount, 0);
    assert.doesNotMatch(screen.render(), /over limit/);
    assert.equal(screen.actions.get('Edit Groceries limit')['aria-describedby'].split(' ').length, 1);
  }
});

test('web sample category choices keep spending and over-limit status associated with their buttons', () => {
  const screen = webPreview('review', 390);
  const markup = screen.render();
  const headingId = markup.match(/<h2 id="([^"]+)">Choose a category<\/h2>/)?.[1];
  assert.ok(headingId);
  assert.ok(markup.includes(`role="group" aria-labelledby="${headingId}" data-sample-category-grid="true"`));
  const subscriptions = screen.actions.get('Subscriptions');
  assert.equal(subscriptions.accessibilityRole, 'button');
  assert.equal(subscriptions['aria-pressed'], false);
  assert.equal(subscriptions.disabled, false);
  const [spending, overLimit] = subscriptions['aria-describedby'].split(' ');
  assert.ok(markup.includes(`<span id="${spending}">$97.41 of $80.00</span>`));
  assert.ok(markup.includes(`<span id="${overLimit}">Over limit</span>`));
  const groceries = screen.actions.get('Groceries')['aria-describedby'];
  assert.ok(markup.includes(`<span id="${groceries}">$429.58 of $550.00</span>`));
});

test('web sample announces the new category spending when moving a refund without changing total cash flow', () => {
  const screen = webPreview('report');
  screen.render();
  const before = screen.summaries.get('report').report;
  screen.press('View all activity');
  screen.render();
  screen.press('Field Supply, June 10, 2026, Shopping, +$26.00');
  const preview = screen.render();
  const description = screen.actions.get('Subscriptions')['aria-describedby'];
  assert.ok(preview.includes(`<span id="${description}">$15.01 net credit · $80.00 limit</span>`));
  screen.press('Subscriptions');
  assert.match(screen.render(),
    /aria-live="polite">Field Supply categorized as Subscriptions\. \$15\.01 net credit · \$80\.00 limit in Subscriptions\. \$868\.32 left in planned categories/);
  screen.back();
  const report = screen.render();
  assert.deepEqual(screen.summaries.get('report').report, before);
  assert.match(report, /Shopping\$143\.28.*Subscriptions\$15\.01 net credit/);
});

test('the sample report can review its unplanned purchase and return to the updated breakdown', () => {
  const screen = webPreview('report');
  assert.match(screen.render(), /Groceries\$343\.16.*Uncategorized\$86\.42/);
  const before = screen.summaries.get('report').report;
  screen.press('Review unplanned purchase');
  assert.match(screen.render(), /Cove Market.*Uncategorized/);
  screen.press('Groceries');
  const after = screen.render();
  assert.match(after, /<h1>June cash flow<\/h1>.*Cove Market categorized as Groceries.*Groceries\$429\.58/);
  assert.doesNotMatch(after, /Uncategorized|Review unplanned purchase/);
  assert.deepEqual(screen.summaries.get('report').report, before);
});

test('web demo restores one category and returns to the activity it came from', () => {
  const screen = webPreview('report', 320, { fontScale: 2 });
  const restoreLabel = 'Restore original category (Uncategorized)';
  const pressRow = (prefix) => screen.press([...screen.actions.keys()].find((label) => label?.startsWith(prefix)));
  screen.render();
  const before = screen.summaries.get('report').report;
  screen.press('Review unplanned purchase');
  assert.doesNotMatch(screen.render(), /Restore original category/);
  screen.press('Groceries');
  screen.render();
  screen.press('View all activity');
  screen.render();
  screen.press('Field Supply, June 10, 2026, Shopping, +$26.00');
  screen.render();
  screen.press('Subscriptions');
  screen.render();
  pressRow('Cove Market, June 20, 2026, Groceries,');
  const review = screen.render();
  assert.match(review, /Current category · Groceries.*Restore original category \(Uncategorized\)/);
  const groceries = screen.actions.get('Groceries');
  assert.equal(groceries['aria-pressed'], true);
  assert.equal(groceries.disabled, true);
  assert.ok(review.includes(`<span id="${groceries['aria-describedby']}">$429.58 of $550.00</span>`));
  assert.equal(screen.actions.get(restoreLabel).variant, 'secondary');
  screen.press(restoreLabel);
  const restored = screen.render();
  assert.match(restored, /<h1>June activity<\/h1>.*aria-live="polite">Cove Market restored to its original category, Uncategorized\. \$868\.32 left in planned categories\./);
  assert.equal(restored.match(/restored to its original category/g).length, 1);
  assert.ok(screen.actions.has('Field Supply, June 10, 2026, Subscriptions, +$26.00'));
  pressRow('Cove Market, June 20, 2026, Uncategorized,');
  assert.doesNotMatch(screen.render(), /Restore original category/);
  screen.press('Back to June activity');
  screen.render();
  pressRow('Northstar Studio, June 18, 2026, Paycheck,');
  assert.match(screen.render(), /This paycheck counts toward June income/);
  assert.doesNotMatch(screen.render(), /Restore original category/);
  assert.equal(screen.actions.has('Groceries'), false);
  screen.press('Back to June activity');
  screen.render();
  screen.press('Back to June cash flow');
  assert.match(screen.render(), /Groceries\$343\.16.*Subscriptions\$15\.01 net credit.*Uncategorized\$86\.42/);
  assert.deepEqual(screen.summaries.get('report').report, before);
});

test('web overview describes the scheduled sample bills and acknowledges when all are paid', () => {
  const screen = webPreview('overview');
  const overview = screen.render();
  assert.match(overview, /Radio WaveJun 22 · Scheduled.*Showing 3 of 4.*30-day totals · Jun 20 – Jul 19.*USD1,935\.98.*4 tracked/);
  assert.doesNotMatch(overview, /estimated/i);
  screen.press('Check bills');
  screen.render();
  for (const name of ['Radio Wave', 'Beacon Internet']) {
    screen.press(`Paid, ${name}`);
    screen.render();
  }
  assert.match(screen.render(), /Jun 2026.*All paid.*Jul 2026.*\$1,860\.99 left/);
  for (const name of ['Apartment rent', 'Clover Cinema']) {
    screen.press(`Paid, ${name}`);
    screen.render();
  }
  screen.back();
  assert.match(screen.render(), /Upcoming bills.*All sample bills are marked paid/);
});

test('signed-in web navigation keeps Overview reachable without clamping enlarged labels', () => {
  let width = 320;
  let fontScale = 1;
  const { AppNavigation, ProfileShortcut } = loadRoute('components/AppNavigation.tsx', {
    'react-native': {
      Keyboard: {}, Platform: { OS: 'web' }, View: pass, ScrollView: pass,
      Text: ({ children, numberOfLines, maxFontSizeMultiplier }) =>
        createElement('span', { 'data-lines': numberOfLines, 'data-max': maxFontSizeMultiplier }, children),
      Pressable: pass, useWindowDimensions: () => ({ width, height: 850, fontScale }),
    },
    'expo-router': { Link: ({ href, children }) => createElement('a', { href }, children) },
    '@expo/vector-icons/Ionicons': { __esModule: true, default: empty },
    '@tanstack/react-query': { useQuery: () => ({ data: { scope: { userId: 'reader' }, notices: [], incomplete: false } }) },
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) },
    '@mintea/core': { countUnreadNotifications: () => 0, notificationsQuery: () => ({}) },
    '../lib/appDestinations': appDestinations,
    '../lib/choiceKeyboard': choiceKeyboard,
    '../lib/routeModal': { useRememberRouteModal: () => empty },
    '../lib/auth': { useAuth: () => ({ session: { user: { id: 'reader' } } }) },
    '../lib/breakpoints': { useBreakpoint: () => ({ width, isCompact: width < 768 }) },
    '../lib/theme': theme,
    './BrandMark': { MinteaLockup: () => 'Mintea', MinteaMark: () => 'Mintea' },
    './navigation/usePageIntent': { usePageIntent: () => () => ({}) },
    './navigation/WorkspaceSearch': { WorkspaceSearchButton: empty },
  });
  for (const [layoutWidth, scale, showsBrand] of [
    [320, 1, false], [390, 1.8, false], [900, 1, true], [900, 1.8, false], [1280, 1.8, true],
  ]) {
    width = layoutWidth;
    fontScale = scale;
    const markup = renderToStaticMarkup(createElement(AppNavigation, { current: 'dashboard' }));
    assert.match(markup, /<span>Accounts<\/span>/);
    assert.match(markup, /<span>(?:Activity|Transactions)<\/span>/);
    assert.match(markup, /<span>Budget<\/span>/);
    assert.match(markup, /href="\/\(tabs\)\/dashboard"><span>(?:Home|Overview)<\/span>/);
    assert.equal(/href="\/\(tabs\)\/dashboard">Mintea<\/a>/.test(markup), showsBrand);
    assert.doesNotMatch(markup, /href="\/">Mintea/);
    if (width < 768) {
      assert.match(markup, /<span>More<\/span>/);
    } else {
      assert.match(markup, /<span>Settings<\/span>/);
      assert.match(markup, /<span[^>]*>Profile<\/span>/);
    }
  }
  const compactProfile = renderToStaticMarkup(createElement(ProfileShortcut, { placement: 'more', current: 'more' }));
  assert.match(compactProfile, /<span>Profile<\/span><span>&amp; sign out<\/span>/);
  assert.doesNotMatch(compactProfile, /Switch account or sign out/);
});

test('More keeps profile and alerts in its header and puts money routes before utilities', () => {
  const paths = [];
  const remembered = [];
  const states = [];
  const platform = { OS: 'web' };
  let stateIndex = 0;
  let measureRem;
  let measureUtilities;
  let inline;
  let unread = 0;
  const Link = ({ href, children, ...props }) => {
    // Expo Router sets onClick on web, but RN Web Pressable dispatches its
    // own onPress. Overriding Link.onPress loses in-app history on Enter.
    assert.equal(Object.hasOwn(props, 'onPress'), false, href);
    if (href === '/(tabs)/notifications') {
      assert.equal(children.props.accessibilityLabel, unread ? `Alerts, ${unread} unread` : 'Alerts');
    }
    if (href === '/help') {
      assert.equal(props.asChild, true);
      assert.equal(children.props.accessibilityRole, 'link');
      assert.equal(children.props.accessibilityLabel, 'Help');
      assert.match(children.props.className, /min-h-\[56px\]/);
      assert.match(children.props.className, /focus-visible:ring-2/);
      assert.equal(children.props.className.split(' ').includes('flex-1'), inline);
    }
    paths.push(href);
    children.props.onPress?.({ currentTarget: href });
    return children;
  };
  let width = 320;
  let fontScale = 1;
  const { default: More } = loadRoute('app/(tabs)/more.tsx', {
    react: { ...require('react'), useState: (initial) => {
      const index = stateIndex++;
      if (!(index in states)) states[index] = initial;
      return [states[index], (value) => { states[index] = value; }];
    } },
    'expo-router': { Link },
    'react-native': { Platform: platform, Pressable: pass, Text: pass, useWindowDimensions: () => ({ width, fontScale }),
      View: ({ className, onLayout, children }) => {
        if (className === 'absolute h-px w-4 opacity-0') measureRem = onLayout;
        if (className === 'mx-4 mt-4' && onLayout) measureUtilities = onLayout;
        return children;
      } },
    '../../components/AppNavigation': {
      AppearancePicker: empty, useUnreadCount: () => unread,
      ProfileShortcut: ({ placement, current }) => {
        assert.equal(placement, 'more');
        assert.equal(current, 'more');
        return 'profile shortcut';
      },
    },
    '../../components/ui': { Card: pass, PageHeader: ({ action, compact, title }) =>
      createElement('header', { 'data-compact': compact }, title, action), DecorativeIcon: empty, Divider: empty, Screen: pass },
    '../../components/navigation/WorkspaceSearch': { WorkspaceSearchButton: () => 'search shortcut' },
    '../../lib/appDestinations': appDestinations,
    '../../lib/breakpoints': { BREAKPOINTS: { md: 768 } },
    '../../lib/routeModal': { useRememberRouteModal: () => (path, opener) => {
      assert.equal(path, opener);
      remembered.push(path);
    } },
    '../../lib/theme': theme,
  });
  function render(compact) {
    stateIndex = 0;
    paths.length = 0;
    remembered.length = 0;
    const markup = renderToStaticMarkup(createElement(More));
    assert.match(markup, /<header[^>]*>Moreprofile shortcutAlerts(?:99\+|1)?<\/header>search shortcutMoney.*Bills.*Plan.*Weekly review.*Reports.*Settings.*Help/);
    assert.match(markup, new RegExp(`<header data-compact="${compact}">`));
    assert.equal(markup.split('Weekly review').length, 2);
    assert.deepEqual(remembered, ['/review', '/credit', '/holdings', '/family', '/help', '/import', '/export']);
    assert.deepEqual(paths.filter((path) => !remembered.includes(path)), [
      '/(tabs)/notifications',
      '/(tabs)/bills', '/(tabs)/plan', '/(tabs)/reports',
      { pathname: '/(tabs)/settings', params: { section: 'profile', task: 'section' } },
    ]);
  }
  inline = true;
  render(true);
  measureRem({ nativeEvent: { layout: { width: 32 } } });
  measureUtilities({ nativeEvent: { layout: { width: 256 } } });
  inline = false;
  render(true);

  states.length = 0;
  platform.OS = 'android';
  fontScale = 2;
  unread = 105;
  render(true);

  states.length = 0;
  platform.OS = 'web';
  width = 1024;
  fontScale = 1;
  unread = 1;
  inline = true;
  render(false);

  fontScale = 2;
  render(true);
});

test('the sample overview puts edits and the new balance within reach on every screen', () => {
  for (const width of [320, 390, 768, 1280]) {
    const screen = webPreview('overview', width);
    screen.render();
    screen.press('Choose a category for the $86.42 Cove Market purchase' + (width > 620 ? '. Review now' : ''));
    assert.match(screen.render(), /Review a transaction/);
    screen.press('Groceries');
    const result = screen.render();
    assert.ok(result.includes('Cove Market categorized as Groceries. $429.58 of $550.00 in Groceries. $781.90 left in planned categories.'));
    assert.equal(screen.summaries.get('budget').total.remainingCents, 78190);
    for (const [label, page] of [['Adjust budget', 'budget'], ['Check bills', 'bills'], ['Plan a goal', 'goal']]) {
      screen.press(label);
      assert.equal(screen.params().section, page);
      screen.render();
      screen.back();
      screen.render();
      assert.equal(screen.focused.at(-1), label);
      assert.equal(screen.summaries.get('budget').total.remainingCents, 78190);
    }
    screen.press('Reset demo');
    screen.render();
    assert.equal(screen.summaries.get('budget').total.remainingCents, 86832);
  }
});
