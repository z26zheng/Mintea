import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { AuthSessionMissingError, isAuthSessionMissingError } from '@supabase/supabase-js';
import { MutationObserver, onlineManager, QueryClient } from '@tanstack/react-query';
import ts from 'typescript';
import * as reviewHelpers from '../apps/mintea/lib/deletionReview.ts';
import * as requestDeadline from '../apps/mintea/lib/requestDeadline.ts';
import * as mutations from '../apps/mintea/components/settings/settingsMutations.ts';
import { createModalRouteFocus, focusReturnedControl, modalRouteName } from '../apps/mintea/lib/modalRouteFocus.ts';
import { keyboardFocus } from './support/keyboardFocus.mjs';

function compile(path) {
  const source = readFileSync(new URL(path, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  const evaluate = new Function('exports', 'require', outputText);
  return (modules) => {
    const exports = {};
    evaluate(exports, (name) => {
      assert.ok(Object.hasOwn(modules, name), name);
      return modules[name];
    });
    return exports;
  };
}

const loadScreen = compile('../apps/mintea/app/security/delete-account.tsx');
const loadSession = compile('../packages/core/src/db/session.ts');
const loadTabScene = compile('../apps/mintea/components/TabScene.tsx');
const preview = {
  outcome: 'left-household', blockedReason: null, ownedAccounts: 3, connections: 2, inProgress: false,
  reviewRevision: 'a'.repeat(64),
};
const changed = { ...preview, reviewRevision: 'b'.repeat(64) };

function deletionScreen({ resume, initial = preview, platform = 'web', profile = null, token = null } = {}) {
  const cache = new QueryClient();
  const requests = [];
  const receiptChecks = [];
  let verifiedReceipt = async () => false;
  let savedReceipt = null;
  let clearPlans = () => {};
  const finishes = [];
  const cleanupMarkers = [];
  const deviceRemovals = [];
  const clearedGenerations = [];
  const finishedDevicePauses = [];
  let unconfirmed;
  const destinations = [];
  const routeOpeners = [];
  const replies = [];
  const recoveryReplies = [];
  const profileReads = [];
  const cleanupMarkerReads = [];
  let focused = true;
  let sessionScope = {};
  let session = { user: { id: 'reader', email: 'test@example.test' }, access_token: 'first-login' };
  let stored = session;
  let storedError = null;
  let currentPreview = initial;
  let deleteReply = () => ({ deleted: true });
  let profileReply = () => ({ data: profile, error: null });
  let cleanupMarkerReply = () => Promise.resolve();
  let rememberedCleanup = () => undefined;
  let prepareDispatch = async () => {};
  let restorePause = async () => {};
  let clearPause = async () => {};
  let beforeDeleteCleanup = (verify) => verify();
  let refresh;
  let read;
  let recovery;
  let mutation;
  const outer = [];
  let inner = [];
  let key;
  let id = 0;
  let slots;
  let cursor;
  const useState = (initial) => {
    const state = slots;
    const index = cursor++;
    if (!(index in state)) state[index] = typeof initial === 'function' ? initial() : initial;
    return [state[index], (value) => { state[index] = typeof value === 'function' ? value(state[index]) : value; }];
  };
  const react = {
    useState,
    useRef: (current) => useState(() => ({ current }))[0],
    useId: () => useState(() => `review-${++id}`)[0],
    useLayoutEffect: (effect) => { effect(); },
    useSyncExternalStore: (_subscribe, read) => read(),
  };
  const node = (type, props, key) => ({ type, props, key });
  const core = loadSession({ './client': {
    invokeFunction: async (_client, name, body, { Authorization }, signal) => {
      assert.equal(name, 'delete-account');
      assert.ok(signal instanceof AbortSignal);
      requests.push({ body, Authorization });
      if (body.recoverDevicePlanSaving) {
        recovery = Promise.resolve().then(() => recoveryReplies.length ? recoveryReplies.shift()() : {
          preview: currentPreview, canResumeDevicePlanSaving: !currentPreview.inProgress,
        });
        return recovery;
      }
      return body.preview ? (replies.length ? replies.shift()() : currentPreview) : deleteReply();
    },
  } });
  const client = {
    auth: { getSession: async () => ({ data: { session: stored }, error: storedError }) },
    from(table) {
      assert.equal(table, 'profiles');
      return {
        select(columns) { assert.equal(columns, 'id,household_id'); return this; },
        eq(key, value) { assert.equal(key, 'id'); profileReads.push(value); return this; },
        abortSignal(signal) { assert.ok(signal instanceof AbortSignal); return this; },
        maybeSingle() { return Promise.resolve(profileReply()); },
      };
    },
  };
  const { default: Route } = loadScreen({
    react,
    'react/jsx-runtime': { jsx: node, jsxs: node, Fragment: 'Fragment' },
    'react-native': { Platform: { OS: platform }, ScrollView: 'ScrollView', Text: 'Text', View: 'View' },
    'expo-router': {
      useIsFocused: () => focused, useLocalSearchParams: () => ({ resume }),
      useRouter: () => ({
        replace: (location) => finishes.push(['replace', location]),
        push: (location) => destinations.push(location),
      }),
    },
    '@tanstack/react-query': {
      onlineManager,
      useQueryClient: () => cache,
      useQuery(options) {
        // The screen harness stands in for a mounted query observer.
        const refetch = () => { read = cache.fetchQuery({ ...options, gcTime: Infinity }).catch(() => {}); return read; };
        refresh = refetch;
        if (options.enabled && !cache.getQueryState(options.queryKey)) refetch();
        const state = cache.getQueryState(options.queryKey);
        return {
          data: state?.data, error: state?.error, refetch, isFetching: state?.fetchStatus === 'fetching',
          isSuccess: state?.status === 'success', isError: state?.status === 'error',
        };
      },
      useMutation(options) {
        const [observer] = useState(() => new MutationObserver(cache, options));
        observer.setOptions(options);
        return { ...observer.getCurrentResult(), reset: () => observer.reset(), mutate: (variables) => {
          mutation = observer.mutate(variables).catch(() => {});
        } };
      },
    },
    '@mintea/core': { ...core, queryKeys: { profile: ['profile'] } },
    '@supabase/supabase-js': { isAuthSessionMissingError },
    '../../components/RequireAuth': { RequireAuth: 'RequireAuth' },
    '../../components/Switch': { Switch: 'Switch' },
    '../../components/settings/settingsMutations': mutations,
    '../../components/ui': Object.fromEntries(['Button', 'Card', 'ErrorNotice', 'Field', 'ModalHeader', 'Screen'].map((type) => [type, type])),
    '../../lib/auth': { useAuth: () => ({ client, session, sessionScope, isCurrentSession: () => stored === session, signOut: async () => { finishes.push('sign-out'); } }) },
    '../../lib/deletionReview': reviewHelpers,
    '../../lib/deletionReceipt': {
      deletionReceiptLogin: (active) => token && active?.access_token,
      rememberDeletionReceipt: async (login, current, plans) => {
        if (!current()) return null;
        savedReceipt = { login, token, plans };
        return token;
      },
      readDeletionReceiptDetails: async (login) => savedReceipt?.login === login ? savedReceipt : null,
      checkDeletionReceipt: async (receipt, signal) => {
        assert.ok(signal instanceof AbortSignal);
        receiptChecks.push(receipt);
        return verifiedReceipt();
      },
      forgetDeletionReceipt: async (receipt) => { if (savedReceipt?.token === receipt) savedReceipt = null; },
    },
    '../../lib/requestDeadline': requestDeadline,
    '../../lib/routeModal': { useRouteModal: () => (destination, opener, fallback) => {
      destinations.push(destination);
      routeOpeners.push({ destination, opener, fallback });
    } },
    '../../lib/useDismiss': { useDismiss: () => () => {} },
    '../../lib/usePlanningWorkspace': {
      beginDevicePlanRemoval: (_cache, user, household, verify) => {
        deviceRemovals.push(['begin', user, household]);
        return {
          cleared: Promise.resolve().then(() => beforeDeleteCleanup(verify)),
          prepareDispatch: (verify) => prepareDispatch(verify),
          release: (confirmed) => {
            deviceRemovals.push(['release', confirmed]);
            if (confirmed === 'unconfirmed') unconfirmed = Symbol();
            if (confirmed === true) unconfirmed = undefined;
          },
        };
      },
      hasUnconfirmedDeviceRemoval: () => Boolean(unconfirmed),
      getUnconfirmedDeviceRemovalGeneration: () => unconfirmed,
      clearUnconfirmedDeviceRemoval: async (user, generation, isCurrent) => {
        if (!generation || generation !== unconfirmed || !isCurrent()) return;
        await clearPause();
        clearedGenerations.push(user);
        unconfirmed = undefined;
      },
      finishDevicePlanRemoval: async (user) => { finishedDevicePauses.push(user); },
      restoreDevicePlanPause: async () => restorePause((flag) => { if (flag && !unconfirmed) unconfirmed = Symbol(); }),
      readDevicePlanCleanup: async (user) => {
        cleanupMarkerReads.push(user);
        return rememberedCleanup();
      },
      rememberDevicePlanCleanup: async (user, household) => {
        cleanupMarkers.push([user, household]);
        await cleanupMarkerReply();
      },
      removeDevicePlans: async (user, household) => {
        finishes.push(household ? ['plans', user, household] : ['plans', user]);
        await clearPlans();
      },
    },
  });
  function render() {
    slots = outer;
    cursor = 0;
    const root = Route();
    if (!root) return render();
    let tree = root;
    if (root.type === 'RequireAuth') {
      const child = root.props.children;
      if (key !== child.key) {
        key = child.key;
        inner = [];
      }
      slots = inner;
      cursor = 0;
      tree = child.type(child.props);
    }
    const result = [];
    function visit(item) {
      if (Array.isArray(item)) return item.forEach(visit);
      if (!item?.props) return;
      result.push(item);
      visit(item.props.children);
    }
    visit(tree);
    return (type, match) => result.find((item) => item.type === type &&
      (typeof match === 'function' ? match(item.props) : !match || item.props.label === match))?.props;
  }
  return {
    cache, requests, finishes, replies, recoveryReplies, destinations, routeOpeners, profileReads, cleanupMarkers, cleanupMarkerReads, deviceRemovals, receiptChecks,
    setReceiptCheck(next) { verifiedReceipt = next; },
    savedReceipt: () => savedReceipt,
    setClearPlans(next) { clearPlans = next; },
    render, clearedGenerations, finishedDevicePauses, setPreview(next) { currentPreview = next; },
    setPrepareDispatch(next) { prepareDispatch = next; },
    setRestorePause(next) { restorePause = next; },
    setClearPause(next) { clearPause = next; },
    replaceGeneration() { unconfirmed = Symbol(); },
    setFocused(next) { focused = next; },
    setDeleteReply(next) { deleteReply = next; },
    setProfileReply(next) { profileReply = next; },
    setCleanupMarkerReply(next) { cleanupMarkerReply = next; },
    setRememberedCleanup(next) { rememberedCleanup = next; },
    setBeforeDeleteCleanup(next) { beforeDeleteCleanup = next; },
    read: () => read,
    async checkedStatus() {
      await new Promise(setImmediate);
      await recovery?.catch(() => {});
      await new Promise(setImmediate);
    },
    refresh: () => refresh(),
    mutation: () => mutation,
    confirm: () => render()('Field', 'Type DELETE to confirm').onChangeText('DELETE'),
    expireDeletedSession() { stored = null; storedError = new AuthSessionMissingError(); },
    publishSignOut() { stored = null; session = null; sessionScope = {}; render(); },
    replaceStorage(id = session.user.id) { stored = { user: { ...session.user, id }, access_token: 'replacement-login' }; },
    publishReplacement() { session = stored; sessionScope = {}; render(); },
    get writes() { return requests.filter(({ body }) => body.confirm); },
  };
}

test('bank and ownership blockers offer private deletion help without starting deletion', async () => {
  for (const blockedReason of ['bank-review', 'household-review', 'inconsistent-ownership']) {
    const screen = deletionScreen({ initial: { ...preview, blockedReason } });
    screen.render();
    await screen.read();
    const find = screen.render();
    assert.equal(find('Field', 'Type DELETE to confirm'), undefined);
    const bank = find('Button', 'Open Bank connections');
    assert.equal(Boolean(bank), blockedReason === 'bank-review');
    find('Button', 'Check again').onPress();
    await screen.read();
    bank?.onPress();
    screen.render()('Button', 'Get help with deletion').onPress();
    assert.deepEqual(screen.destinations, bank
      ? [{ pathname: '/(tabs)/settings', params: { section: 'banks', task: 'connections' } }, '/delete-account']
      : ['/delete-account']);
    assert.deepEqual(screen.writes, []);
  }
});

test('repeated review failures offer deletion help with no private route parameters', async () => {
  const screen = deletionScreen();
  const fail = () => { throw new Error('Review cannot be loaded.'); };
  screen.replies.push(fail, fail);
  screen.render();
  await screen.read();
  screen.render()('ErrorNotice').onRetry();
  await screen.read();
  const find = screen.render();
  assert.equal(find('Field', 'Type DELETE to confirm'), undefined);
  find('Button', 'Get help with deletion').onPress();
  assert.deepEqual(screen.destinations, ['/delete-account']);
  assert.deepEqual(screen.writes, []);
});

for (const [label, destination, detailRouteName, blockedReason, changedBlocker] of [
  ['Get help with deletion', '/delete-account', 'delete-account', 'household-review', null],
  ['What records can remain?', { pathname: '/privacy', params: { topic: 'retention' } }, 'privacy', null, 'last-owner'],
  ['Open Credit center', '/credit', 'credit', 'credit-session', 'last-owner'],
  ['Open Credit center', '/credit', 'credit', null, 'last-owner'],
  ['Manage family', '/family', 'family/index', 'last-owner', null],
  ['Export first', '/export', 'export/index', null, 'last-owner'],
]) {
  test(`Back from ${label} (${blockedReason ?? 'ready'}) restores the opener or the review title`, async () => {
    for (const openerStillPresent of [true, false]) {
      const screen = deletionScreen({ initial: { ...preview, blockedReason } });
      screen.render();
      await screen.read();
      const find = screen.render();
      const { document, Control } = keyboardFocus();
      const opener = new Control();
      const title = new Control();
      const button = find('Button', label);
      if (button.ref) button.ref.current = opener;
      find('ModalHeader').titleRef.current = title;
      button.onPress();
      assert.deepEqual(screen.destinations, [destination]);
      assert.equal(screen.routeOpeners.length, 1);
      const targets = screen.routeOpeners[0];
      assert.equal(targets.opener, opener);
      const review = { name: 'security/delete-account', key: 'deletion-review' };
      const reviewRoute = { routes: [review] };
      const focus = createModalRouteFocus();
      const pathname = typeof targets.destination === 'string' ? targets.destination : targets.destination.pathname;
      focus.arm(reviewRoute, review.key, '/security/delete-account', { name: modalRouteName(pathname) }, targets);
      focus.observe({ routes: [review, { name: detailRouteName, key: 'detail' }], index: 1 });
      if (!openerStillPresent) {
        screen.setPreview({ ...preview, blockedReason: changedBlocker });
        await screen.refresh();
        assert.equal(screen.render()('Button', label), undefined);
        opener.isConnected = false;
      }
      focus.observe(reviewRoute);
      assert.equal(focusReturnedControl(focus.pending()?.focus, document), 'focused');
      assert.equal(document.activeElement, openerStillPresent ? opener : title);
      assert.deepEqual(screen.writes, []);
    }
  });
}

test('solo and Family deletion explain active copies and open retention without carrying typed consent', async () => {
  for (const platform of ['web', 'ios', 'android']) {
    for (const outcome of ['left-household', 'household-deleted']) {
      const screen = deletionScreen({ platform, initial: { ...preview, outcome } });
      screen.render();
      await screen.read();
      const review = screen.render();
      const scope = review('Text', ({ children }) => String(children).includes('active systems'));
      assert.match(scope.children, /delete your sign-in/);
      if (outcome === 'left-household') {
        assert.match(scope.children, /private accounts and records.*Other members keep their accounts and shared household history/);
      } else {
        assert.match(scope.children, /remove your household.*transactions, properties, goals/);
        assert.doesNotMatch(scope.children, /Other members/);
      }
      assert.ok(review('Text', ({ children }) => /removed or merged accounts.*no longer appear/.test(String(children))));
      assert.ok(review('Text', ({ children }) => /disconnects Plaid.*SimpleFIN credential.*revoke access there separately/.test(String(children))));
      assert.ok(review('Text', ({ children }) =>
        /email address on a past Family invitation.*billing references.*logs, backups, provider systems.*downloaded or shared/.test(String(children))));
      assert.equal(review('Text', ({ children }) => /permanently removed/.test(String(children))), undefined);
      screen.confirm();
      const ready = screen.render();
      const stale = ready('Button', 'Delete permanently');
      assert.equal(stale.disabled, false);
      ready('Button', 'What records can remain?').onPress();
      stale.onPress();
      assert.deepEqual(screen.destinations, [{ pathname: '/privacy', params: { topic: 'retention' } }]);
      assert.equal(screen.render()('Field', 'Type DELETE to confirm').value, '');
      assert.deepEqual(screen.writes, []);
    }
  }
});

test('a resumed deletion can open retention and return without confirming or reusing a prior approval', async () => {
  for (const platform of ['web', 'ios', 'android']) {
    const screen = deletionScreen({ platform, resume: '1', initial: { ...preview, inProgress: true } });
    screen.render();
    await screen.read();
    screen.confirm();
    const before = screen.render();
    const stale = before('Button', 'Resume deletion');
    assert.equal(stale.disabled, false);
    before('Button', 'What records can remain?').onPress();
    assert.deepEqual(screen.destinations, [{ pathname: '/privacy', params: { topic: 'retention' } }]);
    screen.setFocused(false);
    screen.render();
    screen.setFocused(true);
    const after = screen.render();
    assert.equal(after('Field', 'Type DELETE to confirm').value, '');
    assert.equal(after('Button', 'Resume deletion').disabled, true);
    stale.onPress();
    assert.deepEqual(screen.writes, []);
    screen.confirm();
    assert.equal(screen.render()('Button', 'Resume deletion').disabled, false);
  }
});

test('the totals offer relevant review links and leaving clears typed consent', async () => {
  const screen = deletionScreen();
  screen.render();
  await screen.read();
  screen.confirm();
  const find = screen.render();
  const totals = find('Text', ({ children }) => Array.isArray(children) &&
    children.join('').includes('3 accounts and 2 bank connections.'));
  assert.equal(totals.children[0], 'This review covers ');
  const staleConfirm = find('Button', 'Delete permanently');
  find('Button', 'View accounts').onPress();
  staleConfirm.onPress();
  assert.deepEqual(screen.writes, []);
  assert.equal(screen.render()('Field').value, '');
  screen.render()('Button', 'View bank connections').onPress();
  assert.deepEqual(screen.destinations, ['/(tabs)/accounts',
    { pathname: '/(tabs)/settings', params: { section: 'banks', task: 'connections' } }]);
  assert.deepEqual(screen.routeOpeners, []);
});

test('iOS review destinations can pop their workspace to the same deletion review', async () => {
  const accounts = { fromDeletionReview: '1' };
  const banks = { section: 'banks', task: 'connections', fromDeletionReview: '1' };
  const plans = { section: 'goals', goalLocation: 'local', fromDeletionReview: '1' };
  for (const { label, blockedReason, tab, params: expectedParams } of [
    { label: 'View accounts', blockedReason: null, tab: 'accounts', params: accounts },
    { label: 'View bank connections', blockedReason: null, tab: 'settings', params: banks },
    { label: 'View accounts', blockedReason: 'shared-owned-history', tab: 'accounts', params: accounts },
    { label: 'Open Bank connections', blockedReason: 'bank-review', tab: 'settings', params: banks },
    { label: 'View savings goals', blockedReason: 'savings-pending', tab: 'plan', params: { ...plans, goalLocation: 'synced' } },
    { label: 'Open device plans', blockedReason: null, tab: 'plan', params: plans },
  ]) {
    const resume = blockedReason ? '1' : undefined;
    const screen = deletionScreen({ platform: 'ios', resume, initial: { ...preview, blockedReason, inProgress: Boolean(blockedReason) } });
    screen.render();
    await screen.read();
    if (!blockedReason) screen.confirm();
    screen.render()('Button', label).onPress();
    const [destination] = screen.destinations;
    assert.equal(destination.pathname, `/(tabs)/${tab}`);
    assert.deepEqual(destination.params, expectedParams);
    if (!blockedReason) assert.equal(screen.render()('Field').value, '');
    assert.deepEqual(screen.writes, []);

    const origin = { name: 'security/delete-account', key: 'review', params: { resume } };
    const workspace = { name: '(tabs)', key: 'review-workspace', state: { index: 1, routes: [
      { name: 'dashboard' }, { name: tab },
    ] } };
    const stack = { index: 2, key: 'app-stack', routes: [{ name: '(tabs)', key: 'main-workspace' }, origin, workspace] };
    const root = { routes: [{ name: '__root', state: stack }] };
    const actions = [];
    // The destination consumes the one-time expansion before returning.
    const retained = tab === 'settings' ? { ...destination.params, task: undefined } : destination.params;
    let params = retained;
    const node = (type, props) => ({ type, props });
    const { TabScene } = loadTabScene({
      'react/jsx-runtime': { jsx: node, jsxs: node, Fragment: 'Fragment' },
      'react-native': { Platform: { OS: 'ios' } },
      'expo-router': {
        useLocalSearchParams: () => params,
        useRootNavigationState: () => root,
        useNavigationContainerRef: () => ({
          getRootState: () => root,
          dispatch: (action) => { actions.push(action); stack.index--; stack.routes.pop(); },
        }),
      },
      'expo-router/react-navigation': { StackActions: { pop: (count) => ({ type: 'POP', payload: { count } }) } },
      'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView' },
      './ui': { Button: 'Button' },
    });
    const getReturn = () => TabScene({ children: node('Content', {}), route: tab }).props.children[0]?.props.children;
    const back = getReturn();
    assert.equal(back.props.label, 'Back to deletion review');
    params = { ...params, fromDeletionReview: undefined };
    assert.equal(getReturn(), undefined);
    params = retained;
    stack.routes[1] = { ...origin, name: 'credit' };
    assert.equal(getReturn(), undefined);
    stack.routes[1] = origin;
    back.props.onPress();
    assert.deepEqual(actions, [{ type: 'POP', payload: { count: 1 }, target: 'app-stack', source: workspace.key }]);
    assert.equal(stack.routes[stack.index], origin);
    assert.equal(getReturn(), undefined);
    back.props.onPress();
    assert.equal(actions.length, 1);
  }
});

test('pending savings opens synced goals once and leaves device plans and replacement logins alone', async () => {
  for (const platform of ['web', 'android', 'ios']) {
    const screen = deletionScreen({ platform, initial: { ...preview, blockedReason: 'savings-pending' } });
    screen.render();
    await screen.read();
    const open = screen.render()('Button', 'View savings goals').onPress;
    open();
    open();
    assert.deepEqual(screen.destinations, [{
      pathname: '/(tabs)/plan',
      params: { section: 'goals', goalLocation: 'synced', ...(platform === 'ios' ? { fromDeletionReview: '1' } : {}) },
    }]);
    screen.setFocused(false);
    screen.render();
    screen.setFocused(true);
    const stale = screen.render()('Button', 'View savings goals').onPress;
    assert.equal(screen.requests.length, 1);
    screen.replaceStorage('other');
    screen.publishReplacement();
    stale();
    await screen.read();
    assert.equal(screen.destinations.length, 1);
    assert.deepEqual(screen.deviceRemovals, []);
    assert.deepEqual(screen.finishes, []);
    assert.deepEqual(screen.writes, []);
  }
});

test('reviewing native device plans clears consent and checks deletion details on return', async () => {
  const screen = deletionScreen({ platform: 'android' });
  screen.render();
  await screen.read();
  screen.confirm();
  const find = screen.render();
  assert.ok(find('Text', ({ children }) => String(children).includes('copies may remain on this device')));
  const staleConfirm = find('Button', 'Delete permanently').onPress;
  find('Button', 'Open device plans').onPress();
  staleConfirm();
  assert.deepEqual(screen.destinations, [{ pathname: '/(tabs)/plan', params: { section: 'goals', goalLocation: 'local' } }]);
  assert.deepEqual(screen.finishes, []);
  screen.setFocused(false);
  screen.render();
  screen.setPreview({ ...changed, blockedReason: 'last-owner' });
  screen.setFocused(true);
  screen.render();
  await screen.read();
  const refreshed = screen.render();
  assert.ok(refreshed('Button', 'Manage family'));
  assert.equal(refreshed('Field', 'Type DELETE to confirm'), undefined);
  assert.equal(screen.requests.filter(({ body }) => body.preview).length, 2);
  assert.deepEqual(screen.writes, []);
});

test('the device plans preparation link is limited to a new native deletion review', async () => {
  for (const options of [{ platform: 'web' },
    { platform: 'ios', resume: '1', initial: { ...preview, inProgress: true } }]) {
    const screen = deletionScreen(options);
    screen.render();
    await screen.read();
    assert.equal(screen.render()('Button', 'Open device plans'), undefined);
  }
});

test('leaving for Credit or Export also retires consent before navigation', async () => {
  for (const label of ['Open Credit center', 'Export first']) {
    const screen = deletionScreen();
    screen.render();
    await screen.read();
    screen.confirm();
    const find = screen.render();
    find('Button', label).onPress();
    find('Button', 'Delete permanently').onPress();
    assert.equal(screen.render()('Field').value, '');
    assert.deepEqual(screen.writes, []);
  }
});

test('a cold native profile is scoped to the reader and saved for cleanup before deletion', async () => {
  const household = 'eb33e23b-7ce4-4890-91fb-9510988f9551';
  const screen = deletionScreen({ platform: 'ios', profile: { id: 'reader', household_id: household } });
  screen.setDeleteReply(() => {
    assert.deepEqual(screen.cleanupMarkers, [['reader', household]]);
    return { deleted: true };
  });
  screen.render();
  await screen.read();
  screen.confirm();
  screen.render()('Button', 'Delete permanently').onPress();
  await screen.mutation();
  assert.deepEqual(screen.profileReads, ['reader']);
  assert.deepEqual(screen.finishes[0], ['plans', 'reader', household]);
});

test('a failed native profile lookup pauses deletion until a checked retry or a new explicit choice', async () => {
  const household = 'eb33e23b-7ce4-4890-91fb-9510988f9551';
  for (const chooseUnverifiedCleanup of [false, true]) {
    const screen = deletionScreen({ platform: 'ios' });
    screen.setProfileReply(() => ({ data: null, error: { code: 'PGRST205' } }));
    if (chooseUnverifiedCleanup) screen.setRememberedCleanup(() => { throw new Error('Device storage is unavailable.'); });
    screen.render();
    await screen.read();
    screen.confirm();
    screen.render()('Button', 'Delete permanently').onPress();
    await screen.mutation();
    const decision = screen.render();
    assert.match(decision('ErrorNotice').message, /older plan data may remain on this device after your account is deleted/);
    assert.equal(decision('Field').value, '');
    assert.equal(decision('Switch').accessibilityLabel, 'Continue without verifying device cleanup');
    assert.equal(decision('Switch').value, false);
    if (chooseUnverifiedCleanup) decision('Switch').onValueChange(true);
    const label = chooseUnverifiedCleanup ? 'Delete without verifying device cleanup' : 'Retry deletion with cleanup check';
    assert.equal(screen.render()('Button', label).disabled, true);
    screen.render()('Button', label).onPress();
    assert.deepEqual(screen.writes, []);
    assert.deepEqual(screen.finishes, []);
    assert.deepEqual(screen.cleanupMarkerReads, ['reader']);

    if (!chooseUnverifiedCleanup) screen.setProfileReply(() => ({ data: { id: 'reader', household_id: household }, error: null }));
    screen.confirm();
    screen.render()('Button', label).onPress();
    await screen.mutation();
    assert.equal(screen.writes.length, 1);
    assert.deepEqual(screen.finishes[0], chooseUnverifiedCleanup ? ['plans', 'reader'] : ['plans', 'reader', household]);
  }
});

test('a remembered household scopes cleanup when only the native Auth identity remains', async () => {
  const household = 'eb33e23b-7ce4-4890-91fb-9510988f9551';
  const screen = deletionScreen({ platform: 'ios', resume: '1', initial: { ...preview, inProgress: true } });
  screen.setRememberedCleanup(() => household);
  screen.render();
  await screen.read();
  screen.confirm();
  screen.render()('Button', 'Resume deletion').onPress();
  await screen.mutation();
  assert.deepEqual(screen.cleanupMarkerReads, ['reader']);
  assert.deepEqual(screen.cleanupMarkers, []);
  assert.equal(screen.writes.length, 1);
  assert.deepEqual(screen.finishes[0], ['plans', 'reader', household]);
});

test('failure to save a native cleanup marker leaves deletion and immediate cleanup available', async () => {
  const household = 'eb33e23b-7ce4-4890-91fb-9510988f9551';
  const screen = deletionScreen({ platform: 'android', profile: { id: 'reader', household_id: household } });
  screen.setCleanupMarkerReply(() => Promise.reject(new Error('Device storage is unavailable.')));
  screen.render();
  await screen.read();
  screen.confirm();
  screen.render()('Button', 'Delete permanently').onPress();
  await screen.mutation();
  assert.equal(screen.writes.length, 1);
  assert.deepEqual(screen.finishes[0], ['plans', 'reader', household]);
});

test('a login replacement during the cold native profile lookup cannot start deletion or save a cleanup marker', async () => {
  const screen = deletionScreen({ platform: 'ios' });
  const started = Promise.withResolvers();
  const profile = Promise.withResolvers();
  screen.setProfileReply(() => { started.resolve(); return profile.promise; });
  screen.render();
  await screen.read();
  screen.confirm();
  screen.render()('Button', 'Delete permanently').onPress();
  await started.promise;
  screen.replaceStorage();
  profile.resolve({ data: { id: 'reader', household_id: 'eb33e23b-7ce4-4890-91fb-9510988f9551' }, error: null });
  await screen.mutation();
  assert.deepEqual(screen.profileReads, ['reader']);
  assert.deepEqual(screen.cleanupMarkers, []);
  assert.deepEqual(screen.writes, []);
});

test('typing DELETE sends only the exact reviewed revision under the original credential', async () => {
  const screen = deletionScreen();
  screen.render();
  await screen.read();
  assert.equal(screen.render()('Button', 'Delete permanently').disabled, true);
  screen.confirm();
  const confirm = screen.render()('Button', 'Delete permanently');
  assert.equal(confirm.disabled, false);
  confirm.onPress();
  confirm.onPress();
  await screen.mutation();
  assert.deepEqual(screen.requests.map(({ body }) => body), [{ preview: true }, { preview: true },
    { confirm: true, reviewRevision: preview.reviewRevision }]);
  assert.deepEqual(screen.profileReads, []);
  assert.ok(screen.requests.every(({ Authorization }) => Authorization === 'Bearer first-login'));
  assert.deepEqual(screen.finishes, [['plans', 'reader'], 'sign-out',
    ['replace', { pathname: '/(auth)/sign-in', params: { status: 'signed-out' } }]]);
});

test('a revision change with identical counts clears consent and loads the changed review', async () => {
  const screen = deletionScreen();
  screen.render();
  await screen.read();
  screen.confirm();
  screen.setPreview(changed);
  screen.render()('Button', 'Delete permanently').onPress();
  await screen.mutation();
  await screen.read();
  assert.deepEqual(screen.writes, []);
  assert.match(screen.render()('ErrorNotice').message, /details changed/);
  assert.equal(screen.render()('Field').value, '');
  assert.equal(screen.render()('Button', 'Delete permanently').disabled, true);
  screen.confirm();
  screen.render()('Button', 'Delete permanently').onPress();
  await screen.mutation();
  assert.equal(screen.writes[0].body.reviewRevision, changed.reviewRevision);
});

test('a server rejection after preflight requires fresh typed consent, even when the revision is unchanged', async () => {
  const screen = deletionScreen({ resume: '1', initial: { ...preview, inProgress: true } });
  screen.render();
  await screen.read();
  screen.confirm();
  screen.setDeleteReply(() => { throw new Error('Mintea couldn’t confirm your deletion details. Review them again before confirming.'); });
  screen.render()('Button', 'Resume deletion').onPress();
  await screen.mutation();
  await screen.read();
  assert.equal(screen.writes.length, 1);
  assert.equal(screen.render()('Field').value, '');
  assert.equal(screen.render()('Button', 'Resume deletion').disabled, true);
  assert.match(screen.render()('ErrorNotice').message, /Review them again/);
});

test('refreshing the same review clears typed consent before any delete request', async () => {
  const screen = deletionScreen();
  screen.render();
  await screen.read();
  screen.confirm();
  const staleButton = screen.render()('Button', 'Delete permanently');
  await screen.refresh();
  assert.equal(screen.render()('Field').value, '');
  assert.equal(screen.render()('Button', 'Delete permanently').disabled, true);
  staleButton.onPress();
  await screen.mutation();
  assert.deepEqual(screen.writes, []);
});

test('a legacy preview without a revision offers a retry and never presents the confirmation', async () => {
  const screen = deletionScreen({ initial: { ...preview, reviewRevision: undefined } });
  screen.render();
  await screen.read();
  assert.match(screen.render()('ErrorNotice').message, /Update Mintea/);
  assert.equal(screen.render()('Field'), undefined);
  assert.equal(screen.render()('Button', 'Delete permanently'), undefined);
  screen.setPreview(preview);
  screen.render()('ErrorNotice').onRetry();
  await screen.read();
  assert.equal(screen.render()('Field').value, '');
});

test('replacing the same account login during preflight retires the old confirmation before dispatch', async () => {
  const screen = deletionScreen();
  screen.render();
  await screen.read();
  screen.confirm();
  const started = Promise.withResolvers();
  const reply = Promise.withResolvers();
  screen.replies.push(() => { started.resolve(); return reply.promise; });
  screen.render()('Button', 'Delete permanently').onPress();
  await started.promise;
  assert.equal(screen.cache.isMutating(mutations.sessionExitBlockingMutations), 1);
  screen.replaceStorage();
  reply.resolve(preview);
  await screen.mutation();
  assert.equal(screen.cache.isMutating(mutations.sessionExitBlockingMutations), 0);
  assert.deepEqual(screen.writes, []);
  screen.publishReplacement();
  await screen.read();
  assert.equal(screen.render()('Field').value, '');
  assert.equal(screen.render()('Button', 'Delete permanently').disabled, true);
});

test('a late deletion response cannot clean up or sign out a replacement login', async () => {
  const screen = deletionScreen();
  screen.render();
  await screen.read();
  screen.confirm();
  const started = Promise.withResolvers();
  const reply = Promise.withResolvers();
  screen.setDeleteReply(() => { started.resolve(); return reply.promise; });
  screen.render()('Button', 'Delete permanently').onPress();
  await started.promise;
  screen.replaceStorage();
  screen.publishReplacement();
  reply.resolve({ deleted: true });
  await screen.mutation();
  await screen.read();
  assert.deepEqual(screen.finishes, []);
  assert.equal(screen.render()('Field').value, '');
});

test('a removed auth session does not prevent cleanup after confirmed deletion', async () => {
  const screen = deletionScreen();
  screen.render();
  await screen.read();
  screen.confirm();
  screen.setDeleteReply(() => {
    screen.expireDeletedSession();
    return { deleted: true };
  });
  screen.render()('Button', 'Delete permanently').onPress();
  await screen.mutation();
  assert.deepEqual(screen.finishes, [['plans', 'reader'],
    ['replace', { pathname: '/(auth)/sign-in', params: { status: 'signed-out' } }]]);
  assert.equal(screen.render()('Button', 'Finish signing out'), undefined);
});

test('sign-out before the deletion response still clears the deleted reader’s plans', async () => {
  const screen = deletionScreen();
  screen.render();
  await screen.read();
  screen.confirm();
  const started = Promise.withResolvers();
  const reply = Promise.withResolvers();
  screen.setDeleteReply(() => { started.resolve(); return reply.promise; });
  screen.render()('Button', 'Delete permanently').onPress();
  await started.promise;
  screen.publishSignOut();
  reply.resolve({ deleted: true });
  await screen.mutation();
  assert.deepEqual(screen.finishes, [['plans', 'reader']]);
});

const beforeDelete = 'Remove device copies and delete account';
const planHousehold = 'eb33e23b-7ce4-4890-91fb-9510988f9551';

async function nativePlanReview() {
  const screen = deletionScreen({ platform: 'ios', profile: { id: 'reader', household_id: planHousehold } });
  screen.render();
  await screen.read();
  screen.render()('Switch').onValueChange(true);
  screen.confirm();
  return screen;
}

test('consented device removal finishes before dispatch and remains visible after a lost reply and sign-out', async () => {
  const screen = await nativePlanReview();
  assert.ok(screen.render()('Text', ({ children }) => String(children).includes('even if account deletion fails')));
  const started = Promise.withResolvers();
  const cleared = Promise.withResolvers();
  screen.setBeforeDeleteCleanup(async (verify) => {
    await verify();
    started.resolve();
    await cleared.promise;
  });
  screen.setDeleteReply(() => {
    screen.publishSignOut();
    throw new Error('Response lost after deletion committed');
  });
  screen.render()('Button', beforeDelete).onPress();
  await started.promise;
  assert.deepEqual(screen.writes, []);
  cleared.resolve();
  await screen.mutation();
  assert.equal(screen.writes.length, 1);
  assert.deepEqual(screen.cleanupMarkers, []);
  assert.deepEqual(screen.deviceRemovals, [['begin', 'reader', planHousehold], ['release', 'unconfirmed']]);
  assert.equal(screen.render()('ModalHeader').title, 'Account deletion unconfirmed');
  assert.ok(screen.render()('Text', ({ children }) => String(children).includes('were removed from this device')));
  screen.render()('Button', 'Check deletion status').onPress();
  assert.deepEqual(screen.destinations, ['/delete-account']);
});

test('a failed device removal requires fresh consent to retry or continue', async () => {
  const screen = await nativePlanReview();
  screen.setBeforeDeleteCleanup(async (verify) => {
    await verify();
    throw new Error('SecureStore is locked');
  });
  const stale = screen.render()('Button', beforeDelete);
  stale.onPress();
  await screen.mutation();
  assert.deepEqual(screen.writes, []);
  assert.match(screen.render()('ErrorNotice').message, /Saved copies may remain/);
  assert.equal(screen.render()('Button', beforeDelete).disabled, true);
  assert.equal(screen.render()('Button', 'Delete without verifying device cleanup'), undefined);
  stale.onPress();
  await screen.mutation();
  assert.equal(screen.deviceRemovals.length, 2);
  screen.render()('Switch').onValueChange(true);
  assert.equal(screen.render()('Button', 'Delete without verifying device cleanup').disabled, true);
  screen.confirm();
  screen.render()('Button', 'Delete without verifying device cleanup').onPress();
  await screen.mutation();
  assert.equal(screen.writes.length, 1);
  assert.deepEqual(screen.deviceRemovals, [['begin', 'reader', planHousehold], ['release', false]]);
});

test('replacing the login before queued removal prevents cleanup and account deletion', async () => {
  const screen = await nativePlanReview();
  const waiting = Promise.withResolvers();
  const release = Promise.withResolvers();
  let removed = false;
  screen.setBeforeDeleteCleanup(async (verify) => {
    waiting.resolve();
    await release.promise;
    await verify();
    removed = true;
  });
  screen.render()('Button', beforeDelete).onPress();
  await waiting.promise;
  screen.replaceStorage();
  screen.publishReplacement();
  release.resolve();
  await screen.mutation();
  assert.equal(removed, false);
  assert.deepEqual(screen.writes, []);
  assert.equal(screen.render()('Field').value, '');
});

test('a failed receipt cleanup preserves the instruction and local removal result for the original login', async () => {
  const screen = await nativePlanReview();
  screen.setDeleteReply(() => { throw new Error('Receipt cleanup is pending. Retry deletion.'); });
  screen.render()('Button', beforeDelete).onPress();
  await screen.mutation();
  await screen.read();
  assert.equal(screen.writes.length, 1);
  assert.ok(screen.render()('Text', ({ children }) => String(children).includes('were removed from this device')));
  assert.equal(screen.render()('ErrorNotice').message, 'Receipt cleanup is pending. Retry deletion.');
  assert.equal(screen.render()('Field').value, '');
  screen.replaceStorage();
  screen.publishReplacement();
  assert.equal(screen.render()('Text', ({ children }) => String(children).includes('were removed from this device')), undefined);
});

test('a lost Android reply offers one status check, hides transport errors and requires no new deletion', async () => {
  for (const removeFirst of [false, true]) {
    const screen = deletionScreen({ platform: 'android', profile: { id: 'reader', household_id: planHousehold } });
    screen.render();
    await screen.read();
    if (removeFirst) screen.render()('Switch').onValueChange(true);
    screen.confirm();
    const broken = () => { throw new Error('Edge Function returned a non-2xx status code'); };
    screen.setDeleteReply(() => {
      screen.replies.push(broken);
      return broken();
    });
    screen.render()('Button', removeFirst ? beforeDelete : 'Delete permanently').onPress();
    await screen.mutation();
    await screen.read();
    const failed = screen.render();
    assert.equal(failed('Screen').standalone, true);
    assert.equal(failed('ErrorNotice'), undefined);
    assert.ok(failed('Text', ({ children }) => String(children).includes('couldn’t confirm account deletion')));
    assert.ok(failed('Button', 'Get help with deletion'));
    assert.equal(failed('Field'), undefined);
    (removeFirst ? screen.recoveryReplies : screen.replies).push(broken);
    failed('Button', 'Check deletion status').onPress();
    await screen.checkedStatus();
    await screen.read();
    const retry = screen.render();
    assert.equal(retry('ErrorNotice').message, removeFirst
      ? 'Device plan saving is still paused. Check deletion status again.'
      : 'Mintea couldn’t verify the result. Check deletion status again.');
    assert.equal(retry('ErrorNotice', (props) => Boolean(props.onRetry)), undefined);
    retry('Button', 'Check deletion status').onPress();
    await screen.checkedStatus();
    await screen.read();
    assert.equal(screen.render()('Button', 'Check deletion status'), undefined);
    assert.equal(screen.render()('Field').value, '');
    assert.equal(screen.writes.length, 1);
  }
});

test('offline native deletion status tells the reader to reconnect and preserves any device-plan pause', async () => {
  const wasOnline = onlineManager.isOnline();
  const reconnectMessage = 'Connect to the internet to check your deletion status.';
  try {
    for (const platform of ['ios', 'android']) {
      for (const removeFirst of [false, true]) {
        onlineManager.setOnline(true);
        const screen = deletionScreen({ platform, profile: { id: 'reader', household_id: planHousehold } });
        screen.render();
        await screen.read();
        if (removeFirst) screen.render()('Switch').onValueChange(true);
        screen.confirm();
        screen.setDeleteReply(() => { throw new Error('Lost reply'); });
        screen.render()('Button', removeFirst ? beforeDelete : 'Delete permanently').onPress();
        await screen.mutation();
        await screen.read();
        const requests = screen.requests.length;

        onlineManager.setOnline(false);
        screen.render()('Button', 'Check deletion status').onPress();
        await screen.checkedStatus();
        assert.equal(screen.render()('ErrorNotice').message, reconnectMessage);
        assert.equal(screen.requests.length, requests);
        assert.deepEqual(screen.clearedGenerations, []);

        onlineManager.setOnline(true);
        await screen.refresh(); // The ordinary review refreshes on reconnect.
        const online = screen.render();
        assert.equal(online('ErrorNotice'), undefined);
        assert.equal(online('Button', 'Check deletion status').disabled, false);
        assert.equal(Boolean(online('Text', ({ children }) => String(children).includes('Device plan saving is paused'))), removeFirst);
        assert.deepEqual(screen.requests.at(-1).body, { preview: true });
        assert.deepEqual(screen.clearedGenerations, []);

        online('Button', 'Check deletion status').onPress();
        await screen.checkedStatus();
        assert.equal(screen.render()('ErrorNotice'), undefined);
        assert.equal(screen.render()('Button', 'Check deletion status'), undefined);
        assert.deepEqual(screen.clearedGenerations, removeFirst ? ['reader'] : []);
        assert.equal(screen.writes.length, 1);
      }
    }
  } finally {
    onlineManager.setOnline(wasOnline);
  }
});

test('reopening a paused native deletion review while offline gives reconnect guidance immediately', async () => {
  const wasOnline = onlineManager.isOnline();
  try {
    onlineManager.setOnline(false);
    const screen = deletionScreen({ platform: 'android' });
    screen.setRestorePause(async (publish) => publish(true));
    screen.render();
    await screen.read();
    const paused = screen.render();
    assert.equal(paused('ErrorNotice').message, 'Connect to the internet to check your deletion status.');
    assert.ok(paused('Button', 'Check deletion status'));
    assert.deepEqual(screen.requests, []);
    assert.deepEqual(screen.clearedGenerations, []);
  } finally {
    onlineManager.setOnline(wasOnline);
  }
});

test('web does not display private error details after an unconfirmed deletion', async () => {
  const screen = deletionScreen();
  screen.render();
  await screen.read();
  screen.confirm();
  screen.setDeleteReply(() => { throw new Error('Unexpected input at private-fixture.invalid'); });
  screen.render()('Button', 'Delete permanently').onPress();
  await screen.mutation();
  await screen.read();
  assert.equal(screen.render()('ErrorNotice').message,
    'Mintea couldn’t verify the result. Review your deletion status before trying again.');
  assert.equal(screen.render()('Field').value, '');
  assert.equal(screen.writes.length, 1);
});

test('a stalled deletion reply reports the local result and keeps account deletion unconfirmed', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const screen = await nativePlanReview();
  const sent = Promise.withResolvers();
  const reply = Promise.withResolvers();
  screen.setDeleteReply(() => {
    sent.resolve();
    return reply.promise;
  });
  screen.render()('Button', beforeDelete).onPress();
  await sent.promise;
  screen.publishSignOut();
  assert.equal(screen.render()('ModalHeader').title, 'Checking account deletion…');
  t.mock.timers.tick(60_000);
  await screen.mutation();
  assert.equal(screen.render()('ModalHeader').title, 'Account deletion unconfirmed');
  assert.deepEqual(screen.deviceRemovals, [['begin', 'reader', planHousehold], ['release', 'unconfirmed']]);
  reply.resolve({ deleted: true });
  await new Promise(setImmediate);
  assert.equal(screen.render()('ModalHeader').title, 'Account deletion unconfirmed');
});

test('server confirmation after pre-cleanup finishes without repeating storage removal', async () => {
  const screen = await nativePlanReview();
  screen.render()('Button', beforeDelete).onPress();
  await screen.mutation();
  assert.deepEqual(screen.deviceRemovals, [['begin', 'reader', planHousehold], ['release', true]]);
  assert.deepEqual(screen.cleanupMarkers, []);
  assert.deepEqual(screen.finishes, [
    'sign-out', ['replace', { pathname: '/(auth)/sign-in', params: { status: 'signed-out' } }],
  ]);
});

test('confirmed device cleanup clears only the original pause after a reader switch', async () => {
  const screen = await nativePlanReview();
  const dispatched = Promise.withResolvers();
  const response = Promise.withResolvers();
  screen.setDeleteReply(() => { dispatched.resolve(); return response.promise; });
  screen.render()('Button', beforeDelete).onPress();
  await dispatched.promise;
  screen.replaceStorage();
  screen.publishReplacement();

  response.resolve({ deleted: true });
  await screen.mutation();
  assert.deepEqual(screen.finishedDevicePauses, ['reader']);
  assert.deepEqual(screen.finishes, []);
});

test('native deletion offers one destructive choice and a changed choice always clears typed consent', async () => {
  const screen = await nativePlanReview();
  const earlier = screen.render();
  const stale = earlier('Button', beforeDelete);
  assert.equal(earlier('Button', 'Delete permanently'), undefined);
  assert.equal(earlier('Switch').value, true);
  earlier('Switch').onValueChange(false);
  stale.onPress();
  const current = screen.render();
  assert.equal(current('Field').value, '');
  assert.equal(current('Button', beforeDelete), undefined);
  assert.equal(current('Button', 'Delete permanently').disabled, true);
  earlier('Field').onChangeText('DELETE');
  assert.equal(screen.render()('Field').value, '');
  assert.equal(screen.render()('Switch').value, false);
  assert.deepEqual(screen.deviceRemovals, []);
  assert.deepEqual(screen.writes, []);
  const input = screen.render()('Field');
  for (const value of ['D', 'DE', 'DEL', 'DELE', 'DELET', 'DELETE']) input.onChangeText(value);
  assert.equal(screen.render()('Field').value, 'DELETE');
  assert.equal(screen.render()('Button', 'Delete permanently').disabled, false);
});

test('the selected action shows progress and announces local removal when the last review stalls', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const screen = await nativePlanReview();
  const started = Promise.withResolvers();
  const late = Promise.withResolvers();
  screen.replies.push(() => preview, () => { started.resolve(); return late.promise; });
  screen.render()('Button', beforeDelete).onPress();
  await started.promise;
  const pending = screen.render();
  assert.equal(pending('ModalHeader').closeDisabled, true);
  assert.equal(pending('Button', beforeDelete).loading, true);
  assert.equal(pending('Switch').disabled, true);
  assert.equal(pending('Button', 'Delete permanently'), undefined);
  assert.ok(pending('Text', ({ children }) => String(children).includes('were removed from this device')));
  t.mock.timers.tick(15_000);
  await screen.mutation();
  await screen.read();
  late.resolve(preview);
  await new Promise(setImmediate);
  const checked = screen.render();
  assert.equal(checked('ModalHeader').closeDisabled, false);
  assert.ok(checked('Text', ({ children }) => String(children).includes('No account deletion request was sent')));
  assert.deepEqual(screen.deviceRemovals, [['begin', 'reader', planHousehold], ['release', false]]);
  assert.deepEqual(screen.writes, []);
  screen.publishSignOut();
  assert.equal(screen.render()('ModalHeader').title, 'Deletion request not sent');
  assert.ok(screen.render()('Text', (props) => props.accessibilityLiveRegion === 'polite' &&
    String(props.children).includes('Deletion request not sent')));
});

test('only an explicitly fenced nonpending status can unblock saving for the original attempt', async () => {
  for (const step of ['pending', 'malformed', 'unknown-blocker', 'error', 'old-worker', 'replacement', 'changed-storage', 'new-attempt', 'confirmed']) {
    const screen = await nativePlanReview();
    screen.setDeleteReply(() => { throw new Error('Connection lost'); });
    screen.render()('Button', beforeDelete).onPress();
    await screen.mutation();
    await screen.read();
    assert.deepEqual(screen.clearedGenerations, []);
    const status = Promise.withResolvers();
    screen.recoveryReplies.push(() => status.promise);
    screen.render()('Button', 'Check deletion status').onPress();
    await new Promise(setImmediate);
    assert.deepEqual(screen.requests.at(-1), {
      body: { recoverDevicePlanSaving: true }, Authorization: 'Bearer first-login',
    });
    if (step === 'replacement') {
      screen.replaceStorage('other-reader');
      screen.publishReplacement();
    }
    if (step === 'changed-storage') screen.replaceStorage('other-reader');
    if (step === 'new-attempt') screen.replaceGeneration();
    if (step === 'error') status.reject(new Error('Read failed'));
    else if (step === 'old-worker') status.resolve(preview);
    else if (step === 'pending') status.resolve({ preview: { ...preview, inProgress: true }, canResumeDevicePlanSaving: false });
    else if (step === 'malformed') status.resolve({ preview: { ...preview, reviewRevision: '' }, canResumeDevicePlanSaving: true });
    else if (step === 'unknown-blocker') status.resolve({ preview: { ...preview, blockedReason: 'unknown' }, canResumeDevicePlanSaving: true });
    else status.resolve({ preview, canResumeDevicePlanSaving: true });
    await screen.checkedStatus();
    assert.deepEqual(screen.clearedGenerations, step === 'confirmed' ? ['reader'] : [], step);
    assert.equal(screen.writes.length, 1);
    if (step === 'confirmed') assert.equal(screen.render()('Button', 'Check deletion status'), undefined);
  }
});

test('a cold native status check resumes device saving while account deletion is blocked', async () => {
  for (const blocked of [
    { ...preview, blockedReason: 'last-owner' },
    { ...preview, blockedReason: 'inconsistent-ownership', outcome: null },
  ]) {
    const screen = deletionScreen({ platform: 'ios', initial: blocked });
    screen.setRestorePause(async (publish) => publish(true));
    screen.render();
    await screen.read();
    assert.deepEqual(screen.clearedGenerations, []);

    screen.render()('Button', 'Check deletion status').onPress();
    await screen.checkedStatus();

    assert.deepEqual(screen.clearedGenerations, ['reader']);
    assert.equal(screen.render()('Button', 'Check deletion status'), undefined);
    assert.equal(screen.render()('Field'), undefined);
    assert.equal(screen.writes.length, 0);
  }
});

test('a cold native deletion review restores a pause and surfaces failed durable recovery', async () => {
  const screen = deletionScreen({ platform: 'android', profile: { id: 'reader', household_id: planHousehold } });
  screen.setRestorePause(async (publish) => publish(true));
  screen.render();
  await screen.read();

  assert.ok(screen.render()('Button', 'Check deletion status'));
  screen.setClearPause(async () => { throw new Error('Device locked'); });
  screen.render()('Button', 'Check deletion status').onPress();
  await screen.checkedStatus();
  assert.deepEqual(screen.clearedGenerations, []);
  assert.ok(screen.render()('Button', 'Check deletion status'));
  assert.equal(screen.render()('ErrorNotice').message, 'Device plan saving is still paused. Check deletion status again.');

  screen.setClearPause(async () => {});
  const retry = screen.render()('Button', 'Check deletion status');
  assert.equal(retry.disabled, false);
  const previousReads = screen.requests.length;
  retry.onPress();
  await screen.checkedStatus();
  assert.equal(screen.requests.length, previousReads + 1);
  assert.deepEqual(screen.clearedGenerations, ['reader']);
  assert.equal(screen.render()('Button', 'Check deletion status'), undefined);
  assert.equal(screen.writes.length, 0);
});

test('a native pause must be saved before sending account deletion', async () => {
  const screen = await nativePlanReview();
  screen.setPrepareDispatch(async () => { throw new Error('Could not save the deletion status on this device.'); });
  screen.render()('Button', beforeDelete).onPress();
  await screen.mutation();
  assert.equal(screen.writes.length, 0);
  assert.deepEqual(screen.deviceRemovals, [['begin', 'reader', planHousehold], ['release', false]]);
  assert.match(screen.render()('ErrorNotice').message, /Could not save the deletion status/);
});

test('a signed-out response without consent to remove first does not claim local plans or account were deleted', async () => {
  const screen = deletionScreen({ platform: 'android', profile: { id: 'reader', household_id: planHousehold } });
  screen.render();
  await screen.read();
  screen.confirm();
  screen.setDeleteReply(() => {
    screen.publishSignOut();
    throw new Error('Lost reply');
  });
  screen.render()('Button', 'Delete permanently').onPress();
  await screen.mutation();
  const result = screen.render();
  assert.equal(result('ModalHeader').title, 'Account deletion unconfirmed');
  assert.ok(result('Text', ({ children }) => String(children).includes('hasn’t been confirmed')));
  assert.deepEqual(screen.finishes, []);
  assert.deepEqual(screen.deviceRemovals, []);
});

test('a confirmed deletion after a replacement login marks only the original device-plan owner as deleted', async () => {
  const screen = await nativePlanReview();
  screen.setDeleteReply(() => {
    screen.replaceStorage();
    screen.publishReplacement();
    return { deleted: true };
  });
  screen.render()('Button', beforeDelete).onPress();
  await screen.mutation();
  assert.deepEqual(screen.deviceRemovals, [['begin', 'reader', planHousehold], ['release', true]]);
  assert.deepEqual(screen.finishes, []);
  assert.equal(screen.render()('Text', ({ children }) => String(children).includes('were removed from this device')), undefined);
});

test('offline confirmation settles without queuing a request and requires retyping after reconnect', async () => {
  const screen = deletionScreen();
  screen.render();
  await screen.read();
  screen.confirm();
  const wasOnline = onlineManager.isOnline();
  try {
    onlineManager.setOnline(false);
    screen.render()('Button', 'Delete permanently').onPress();
    assert.equal(await Promise.race([
      screen.mutation().then(() => 'settled'), new Promise((resolve) => setImmediate(resolve, 'queued')),
    ]), 'settled');
    assert.deepEqual(screen.requests.map(({ body }) => body), [{ preview: true }]);
    onlineManager.setOnline(true);
    screen.render()('ErrorNotice', (notice) => Boolean(notice.onRetry)).onRetry();
    await screen.read();
    assert.deepEqual(screen.writes, []);
    assert.equal(screen.render()('Button', 'Delete permanently').disabled, true);
  } finally {
    onlineManager.setOnline(wasOnline);
  }
});


test('a lost web deletion reply can be verified without the expired login or a second deletion', async () => {
  const token = 'c'.repeat(64);
  const screen = deletionScreen({ token });
  screen.render();
  await screen.read();
  screen.confirm();
  screen.setDeleteReply(() => {
    screen.expireDeletedSession();
    throw new Error('Response lost after deletion committed');
  });
  screen.render()('Button', 'Delete permanently').onPress();
  await screen.mutation();
  await screen.read();
  assert.deepEqual(screen.writes.map(({ body }) => body.receiptToken), [token]);
  screen.setReceiptCheck(async () => true);
  screen.render()('Button', 'Check deletion status').onPress();
  await screen.checkedStatus();
  assert.deepEqual(screen.receiptChecks, [token]);
  assert.equal(screen.render()('ModalHeader').title, 'Account deleted');
  assert.deepEqual(screen.finishes, [['plans', 'reader'],
    ['replace', { pathname: '/(auth)/sign-in', params: { status: 'signed-out' } }]]);
  assert.equal(screen.writes.length, 1);
});

test('a verified native receipt finishes an uncertain pre-removal after the profile disappears', async () => {
  const screen = deletionScreen({ token: 'e'.repeat(64), platform: 'ios',
    profile: { id: 'reader', household_id: planHousehold } });
  screen.render();
  await screen.read();
  screen.render()('Switch').onValueChange(true);
  screen.confirm();
  screen.setDeleteReply(() => { throw new Error('Reply lost'); });
  screen.render()('Button', beforeDelete).onPress();
  await screen.mutation();
  await screen.read();
  assert.deepEqual(screen.savedReceipt().plans, { userId: 'reader', householdId: planHousehold });
  screen.setProfileReply(() => ({ data: null, error: null }));
  screen.setReceiptCheck(async () => true);
  screen.render()('Button', 'Check deletion status').onPress();
  await screen.checkedStatus();
  assert.equal(screen.savedReceipt(), null);
  assert.equal(screen.writes.length, 1);
  assert.deepEqual(screen.finishedDevicePauses, []);
  assert.deepEqual(screen.finishes[0], ['plans', 'reader', planHousehold]);
});

test('an acknowledged deletion keeps the device receipt until local cleanup succeeds', async () => {
  const token = 'f'.repeat(64);
  const screen = deletionScreen({ token, platform: 'android', profile: { id: 'reader', household_id: planHousehold } });
  screen.render();
  await screen.read();
  screen.confirm();
  screen.setClearPlans(() => { throw new Error('Device storage unavailable'); });
  screen.render()('Button', 'Delete permanently').onPress();
  await screen.mutation();
  assert.equal(screen.savedReceipt().token, token);
  assert.deepEqual(screen.savedReceipt().plans, { userId: 'reader', householdId: planHousehold });
  screen.setClearPlans(() => {});
  screen.render()('Button', 'Retry cleanup and sign out').onPress();
  await new Promise(setImmediate);
  assert.equal(screen.savedReceipt(), null);
  assert.equal(screen.writes.length, 1);
  assert.deepEqual(screen.finishes.slice(0, 2), [['plans', 'reader', planHousehold], ['plans', 'reader', planHousehold]]);
});

test('a delayed deletion receipt cannot confirm or clean up the next sign-in', async () => {
  const screen = deletionScreen({ token: 'd'.repeat(64) });
  screen.render();
  await screen.read();
  screen.confirm();
  screen.setDeleteReply(() => { throw new Error('Response lost'); });
  screen.render()('Button', 'Delete permanently').onPress();
  await screen.mutation();
  await screen.read();
  const started = Promise.withResolvers();
  const reply = Promise.withResolvers();
  screen.setReceiptCheck(() => { started.resolve(); return reply.promise; });
  screen.render()('Button', 'Check deletion status').onPress();
  await started.promise;
  screen.replaceStorage('next-reader');
  screen.publishReplacement();
  reply.resolve(true);
  await screen.checkedStatus();
  assert.notEqual(screen.render()('ModalHeader').title, 'Account deleted');
  assert.deepEqual(screen.finishes, []);
});
