import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { setImmediate as flush } from 'node:timers/promises';
import test from 'node:test';
import ts from 'typescript';

import { localSessionId } from '../apps/mintea/lib/authSession.ts';
import { bankConnectionsHref } from '../apps/mintea/lib/bankConnectionNavigation.ts';
import * as callback from '../apps/mintea/lib/plaidWebCallback.ts';
import { createWebPlaidLauncher } from '../apps/mintea/lib/webPlaidLink.ts';

const require = createRequire(import.meta.url);
const loading = registerHooks({
  resolve(name, context, next) {
    if (context.parentURL?.endsWith('/plaidWebReturn.ts') && ['./webAuthStorage', './plaidWebCallback'].includes(name)) {
      name += '.ts';
    }
    return next(name, context);
  },
});
const { createPlaidWebReturn } = await import('../apps/mintea/lib/plaidWebReturn.ts').finally(() => loading.deregister());

const origin = 'https://bank.example.com';
const accepted = origin + '/link/oauth';
const receivedRedirectUri = accepted + '?oauth_state_id=synthetic-state';

function compile(file) {
  const input = readFileSync(new URL('../apps/mintea/' + file, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(input, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  });
  const load = new Function('require', 'exports', 'process', 'window', outputText);
  return (modules, browser, env) => {
    const exports = {};
    load((name) => modules[name] ?? require(name), exports, { env }, browser);
    return exports;
  };
}
const connectModule = compile('lib/usePlaidConnect.ts');
const flowModule = compile('lib/useWebPlaidFlow.ts');
const returnModule = compile('components/PlaidBankReturn.web.tsx');

test('an expired browser return keeps connection review and opens import without a destination', () => {
  const routes = [];
  const received = [];
  const consumed = { current: false };
  let checked = false;
  let clearIntent = 0;
  let effect;
  const flow = {
    householdId: 'private-household', loadingHousehold: true, phase: 'idle', activeHere: false,
    start: (options) => {
      received.push(options.receivedRedirectUri);
      flow.phase = 'preparing';
      flow.activeHere = true;
    },
  };
  const node = (type, props) => ({ type, props });
  const { PlaidBankReturn } = returnModule({
    react: {
      useEffect: (next) => { effect = next; }, useRef: () => consumed,
      useState: () => [checked, (next) => { checked = next; }],
    },
    'react/jsx-runtime': { jsx: node, jsxs: node, Fragment: 'Fragment' },
    'react-native': { Text: 'Text', View: 'View' },
    'expo-router': { useIsFocused: () => true, useRouter: () => ({ replace: (route) => routes.push(route) }) },
    '../lib/bankConnectionNavigation': { bankConnectionsHref, bankConnectionIntent: { clear: () => { clearIntent++; } } },
    '../lib/plaidWebReturn': { clearPlaidWebAttempt: () => assert.fail('Return cleanup belongs to the resumed flow') },
    '../lib/plaidWebStartup': { takeInitialPlaidWebReturn: () => receivedRedirectUri },
    '../lib/useWebPlaidFlow': { useWebPlaidFlow: () => flow },
    './ui': { Button: 'Button', Card: 'Card', Screen: 'Screen' },
  }, {}, {});
  function render() {
    const actions = new Map();
    const copy = [];
    function visit(entry) {
      if (Array.isArray(entry)) return entry.forEach(visit);
      if (typeof entry === 'string') copy.push(entry);
      if (entry?.type === 'Button') actions.set(entry.props.label, entry.props);
      if (entry?.props) visit(entry.props.children);
    }
    visit(PlaidBankReturn());
    effect();
    return { actions, copy: copy.join(' ') };
  }

  const importLabel = 'Import statements';
  assert.equal(render().actions.has(importLabel), false);
  assert.deepEqual(received, []);
  flow.loadingHousehold = false;
  assert.equal(render().actions.has(importLabel), false);
  assert.deepEqual(received, [receivedRedirectUri]);
  assert.equal(render().actions.has(importLabel), false);
  flow.phase = 'open';
  assert.equal(render().actions.has(importLabel), false);
  flow.phase = 'finishing';
  assert.equal(render().actions.has(importLabel), false);
  flow.activeHere = false;
  flow.phase = 'idle';
  flow.error = 'This bank connection expired or was already used.';
  const { actions, copy } = render();
  assert.match(copy, /connection expired.*Check for a saved connection first.*matching existing account/);
  assert.deepEqual([...actions.keys()], ['Review bank connections', importLabel]);
  actions.get(importLabel).onPress();
  assert.deepEqual(routes, ['/import']);
  actions.get('Review bank connections').onPress();
  assert.deepEqual(routes[1], bankConnectionsHref);
  assert.equal(clearIntent, 1);
  assert.deepEqual(received, [receivedRedirectUri]);
});

function storage() {
  const entries = new Map();
  return {
    entries,
    getItem: (key) => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, value),
    removeItem: (key) => entries.delete(key),
  };
}

function session(login = 'original', reader = 'reader') {
  const body = Buffer.from(JSON.stringify({ sub: reader, session_id: login })).toString('base64url');
  return { user: { id: reader }, access_token: 'fixture.' + body + '.sample' };
}

function page({
  tab = storage(), shared = storage(), login = session(), home = 'family', enabled = true, site = origin,
  lock = async (operation) => operation(), echo = true, exchangeError, linkLifetimeMs = 60_000, afterSync,
} = {}) {
  const calls = [];
  const updates = [];
  const pageEvents = new Map();
  const navigationEvents = new Map();
  const browser = {
    location: { origin }, sessionStorage: tab, localStorage: shared,
    addEventListener: (name, handler) => pageEvents.set(name, handler),
    removeEventListener: (name, handler) => { if (pageEvents.get(name) === handler) pageEvents.delete(name); },
  };
  let listener;
  let sdk;
  let current = login;
  let household = home;
  let focused = true;
  let valid = true;
  let accessRevision = 7;
  const auth = {
    onAuthStateChange: (fn) => {
      listener = fn;
      return { data: { subscription: { unsubscribe: () => { listener = null; } } } };
    },
    getSession: async () => ({ data: { session: current } }),
  };
  const client = {
    auth,
    from: () => ({ select: () => ({ eq: () => ({
      setHeader: (_, bearer) => ({ single: async () => {
        calls.push(['profile', bearer === 'Bearer ' + current.access_token]);
        return { data: { household_id: household } };
      } }),
    }) }) }),
  };
  const react = {
    useRef: (value) => ({ current: value }),
    useState: (value) => [value, (next) => updates.push(next)],
    useCallback: (fn) => fn,
    useSyncExternalStore: (_, read) => read(),
  };
  const env = { EXPO_PUBLIC_MINTEA_PLAID_WEB_OAUTH: enabled ? 'true' : 'false', EXPO_PUBLIC_MINTEA_SITE_URL: site };
  const modules = {
    react, 'react-native': { Platform: { OS: 'web' } },
    'expo-router': { useNavigation: () => ({
      isFocused: () => focused,
      addListener: (name, handler) => {
        navigationEvents.set(name, handler);
        return () => { if (navigationEvents.get(name) === handler) navigationEvents.delete(name); };
      },
    }) },
    './accountAccessBoundary': { useAccountAccess: () => ({
      revision: accessRevision, monitor: { getSnapshot: () => ({ revision: accessRevision, status: 'ready' }) },
    }) },
    './auth': { useAuth: () => ({ client, session: login, mfaStatus: 'ready', isCurrentSession: () => valid }) },
    './authSession': { localSessionId },
    './siteUrl.js': require('../apps/mintea/lib/siteUrl.js'),
    './plaidWebCallback': callback,
    './plaidWebReturn': createPlaidWebReturn(() => browser, lock),
    '@tanstack/react-query': {
      useQuery: () => ({ data: { id: login.user.id, household_id: home } }),
      useQueryClient: () => ({ setQueryData() {}, async invalidateQueries() {
        if (afterSync) accessRevision++;
        if (afterSync === 'different family') household = 'someone-else';
        if (afterSync === 'reader left') focused = false;
      } }),
    },
    '@mintea/core': {
      profileQuery: () => ({}),
      createLinkToken: async (_, options) => {
        calls.push(['create', options]);
        return {
          linkToken: 'link-sandbox-only-once', expiration: new Date(Date.now() + linkLifetimeMs).toISOString(),
          redirectUri: echo ? options.redirectUri : undefined,
        };
      },
      exchangePublicToken: async (_, data) => {
        calls.push(['exchange', data]);
        if (exchangeError) throw exchangeError;
        return { itemId: 'created-item' };
      },
      syncPlaidItem: async (_, itemId, opts) => { calls.push(['sync', itemId, opts]); },
      plaidConnectionRefreshFeedback: () => ({}),
    },
  };
  const launcher = createWebPlaidLauncher(async () => ({
    create: (options) => {
      sdk = options;
      calls.push(['sdk', options.token, options.receivedRedirectUri]);
      return {
        open: () => calls.push(['open']), exit() {}, destroy: () => calls.push(['destroy']),
      };
    },
  }));
  modules['./webPlaidLink'] = { createWebPlaidLauncher: () => launcher };
  modules['./usePlaidConnect'] = connectModule(modules, browser, env);
  const { useWebPlaidFlow } = flowModule(modules, browser, env);
  const hook = useWebPlaidFlow();
  const start = (options = {}) => hook.start({ ...options, onLinked: () => calls.push(['linked']) });
  return {
    tab, shared, calls, start, updates, pageEvents,
    phase: launcher.getSnapshot, cancel: hook.cancel, sdk: () => sdk,
    received: () => start({ receivedRedirectUri }),
    precise: (event) => calls.filter(([name]) => name === event),
    blur: () => { focused = false; },
    navigateAway: () => { focused = false; navigationEvents.get('blur')?.(); },
    reviseAccess: () => { accessRevision++; },
    revoke: () => { valid = false; },
    move: (value) => { household = value; },
    change: (next, event = 'SIGNED_IN') => { current = next; listener?.(event, next); },
    disposed: () => !listener && !pageEvents.size && !navigationEvents.size,
  };
}

async function redirect(options = {}, pageOptions) {
  const initial = page(pageOptions);
  assert.equal(initial.start(options), true);
  await flush();
  const sdk = initial.sdk();
  assert.equal(sdk.receivedRedirectUri, undefined);
  assert.equal(initial.precise('create')[0][1].redirectUri, accepted);
  sdk.onLoad();
  await flush();
  assert.equal(initial.phase(), 'open');
  assert.equal(initial.tab.entries.size, 1);
  return initial;
}

const reload = (initial, options = {}) => page({ tab: initial.tab, shared: initial.shared, ...options });

test('the returning page reuses exactly one original Link token and never requests a second connection', async () => {
  const before = await redirect();
  const next = reload(before);
  assert.equal(next.received(), true);
  await flush();
  assert.deepEqual(next.precise('create'), []);
  assert.deepEqual(next.precise('sdk'), [['sdk', before.sdk().token, receivedRedirectUri]]);
  assert.equal(next.tab.entries.size + next.shared.entries.size, 0);
  next.sdk().onLoad();
  await flush();
  next.sdk().onSuccess('public-sandbox-example');
  next.sdk().onSuccess('duplicate');
  await flush();
  assert.deepEqual(next.precise('exchange'), [['exchange', { publicToken: 'public-sandbox-example' }]]);
  assert.deepEqual(next.precise('sync'), [['sync', 'created-item', { transactionsOnly: true }]]);
  assert.equal(next.precise('linked').length, 1);
  assert.ok(next.precise('profile').length >= 3);
  assert.ok(next.precise('profile').every(([, scoped]) => scoped));
  assert.ok(next.disposed());
  const retry = reload(next);
  retry.received();
  await flush();
  assert.equal(retry.sdk(), undefined);
  assert.equal(retry.precise('create').length, 0);
  assert.ok(retry.disposed());
  before.pageEvents.get('pageshow')({ persisted: true });
  await flush();
  assert.ok(before.disposed());
});

test('a reconnected Item refreshes the original bank without exchanging a second public token', async () => {
  const before = await redirect({ itemId: 'existing-item' });
  const next = reload(before);
  next.received();
  await flush();
  next.sdk().onLoad();
  await flush();
  next.sdk().onSuccess(null);
  await flush();
  assert.deepEqual(next.precise('exchange'), []);
  assert.deepEqual(next.precise('sync'), [['sync', 'existing-item', { transactionsOnly: true, afterReconnect: true }]]);
  assert.equal(next.precise('linked').length, 1);
  before.cancel();
  await flush();
});

test('only the original login and household can present a return, even for the same reader', async () => {
  for (const changes of [{ login: session('replacement') }, { login: session('other', 'other-reader') },
    { home: 'different' }, { site: 'https://other.example.com' }, { enabled: false }]) {
    const before = await redirect();
    const next = reload(before, changes);
    next.received();
    await flush();
    assert.equal(next.sdk(), undefined);
    assert.deepEqual(next.precise('create'), []);
    assert.equal(next.phase(), 'idle');
    assert.equal(next.tab.entries.size + next.shared.entries.size, 0);
    before.cancel();
    await flush();
  }
});

test('a change at the bank, before presentation or exchange cannot write to another household', async () => {
  for (const phase of ['before-open', 'before-save', 'login-replaced', 'lost-access', 'navigated-away']) {
    const before = await redirect();
    const next = reload(before);
    next.received();
    await flush();
    const sdk = next.sdk();
    if (phase === 'before-open') next.move('new-home');
    if (phase === 'navigated-away') next.blur();
    sdk.onLoad();
    await flush();
    if (phase === 'before-save') next.move('new-home');
    if (phase === 'login-replaced') next.change(session('different-login'));
    if (phase === 'lost-access') next.revoke();
    sdk.onSuccess('stale-public-token');
    await flush();
    assert.deepEqual(next.precise('exchange'), []);
    assert.deepEqual(next.precise('linked'), []);
    assert.ok(next.disposed());
    before.cancel();
    await flush();
  }
});

test('in-app blur closes a resumed Link and ignores late success', async () => {
  const before = await redirect();
  const returned = reload(before);
  returned.received();
  await flush();
  const sdk = returned.sdk();
  sdk.onLoad();
  await flush();
  assert.equal(returned.phase(), 'open');
  returned.navigateAway();
  await flush();
  assert.equal(returned.phase(), 'idle');
  assert.equal(returned.precise('destroy').length, 1);
  assert.ok(returned.disposed());
  sdk.onSuccess('late-public-token');
  await flush();
  assert.deepEqual(returned.precise('exchange'), []);
  assert.deepEqual(returned.precise('linked'), []);
  before.cancel();
  await flush();
});

test('a resumed Link rechecks focus, access revision and expiry before exchanging an on-screen result', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  for (const invalidation of ['focus', 'access revision', 'expiry']) {
    const before = await redirect();
    try {
      const returned = reload(before);
      returned.received();
      await flush();
      const sdk = returned.sdk();
      sdk.onLoad();
      await flush();
      assert.equal(returned.phase(), 'open', invalidation);
      if (invalidation === 'focus') returned.blur();
      if (invalidation === 'access revision') returned.reviseAccess();
      if (invalidation === 'expiry') t.mock.timers.tick(60_000);
      sdk.onSuccess('stale-public-token');
      await flush();
      assert.deepEqual(returned.precise('exchange'), [], invalidation);
      assert.deepEqual(returned.precise('sync'), [], invalidation);
      assert.deepEqual(returned.precise('linked'), [], invalidation);
      assert.ok(returned.disposed(), invalidation);
    } finally {
      before.cancel();
      await flush();
    }
  }
});

test('a successful import can rotate account access without stranding the confirmed return', async () => {
  for (const afterSync of ['linked accounts', 'different family', 'reader left']) {
    const before = await redirect();
    try {
      const returned = reload(before, { afterSync });
      returned.received();
      await flush();
      returned.sdk().onLoad();
      await flush();
      returned.sdk().onSuccess('public-sandbox-example');
      await flush();
      assert.equal(returned.precise('exchange').length, 1);
      assert.equal(returned.precise('sync').length, 1);
      assert.equal(returned.precise('linked').length, afterSync === 'linked accounts' ? 1 : 0, afterSync);
      assert.ok(returned.disposed());
    } finally {
      before.cancel();
      await flush();
    }
  }
});

test('the initial sandbox Link cannot exchange after the local cap even if its token is still live', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const view = await redirect({}, { linkLifetimeMs: 30 * 60_000 });
  t.mock.timers.tick(15 * 60_000);
  view.sdk().onSuccess('expired-public-token');
  await flush();
  assert.deepEqual(view.precise('exchange'), []);
  assert.deepEqual(view.precise('sync'), []);
  assert.deepEqual(view.precise('linked'), []);
  assert.equal(view.tab.entries.size + view.shared.entries.size, 0);
  assert.ok(view.disposed());
});

test('an unconfirmed exchange offers saved connections without reopening the bank or exchanging again', async () => {
  const before = await redirect();
  const returned = reload(before, { exchangeError: new Error('private provider details') });
  returned.received();
  await flush();
  const sdk = returned.sdk();
  sdk.onLoad();
  await flush();
  sdk.onSuccess('public-sandbox-example');
  sdk.onSuccess('late-public-token');
  await flush();
  assert.equal(returned.phase(), 'idle');
  assert.deepEqual(returned.precise('exchange'), [['exchange', { publicToken: 'public-sandbox-example' }]]);
  assert.deepEqual(returned.precise('create'), []);
  assert.deepEqual(returned.precise('sync'), []);
  assert.deepEqual(returned.precise('linked'), []);
  assert.deepEqual(returned.updates.filter((value) => value?.reviewConnections), [{
    message: 'Could not confirm whether this bank connection was saved.', reviewConnections: true,
  }]);
  assert.doesNotMatch(JSON.stringify(returned.updates), /private provider details/);
  assert.equal(returned.tab.entries.size + returned.shared.entries.size, 0);
  assert.ok(returned.disposed());
  const retriedCallback = reload(returned);
  retriedCallback.received();
  await flush();
  assert.equal(retriedCallback.sdk(), undefined);
  assert.deepEqual(retriedCallback.calls, []);
  before.cancel();
  await flush();
});

test('missing, malformed or untrusted state never triggers a replacement Link token', async () => {
  for (const uri of ['', receivedRedirectUri + '&extra=1', receivedRedirectUri.replace(origin, 'https://elsewhere.example.com')]) {
    const view = page();
    assert.equal(view.start({ receivedRedirectUri: uri }), false);
    assert.equal(view.sdk(), undefined);
    assert.deepEqual(view.calls, []);
  }
});

test('a legacy function or blocked storage cannot open an unresumable redirect', async () => {
  for (const options of [{ echo: false }, { lock: async () => { throw new Error('blocked'); } }]) {
    const view = page(options);
    view.start();
    await flush();
    assert.equal(view.sdk(), undefined);
    assert.equal(view.tab.entries.size + view.shared.entries.size, 0);
    assert.ok(view.disposed());
  }
});

test('sign-out, password recovery, replacement and cancel retire the stored setup', async () => {
  for (const action of ['SIGNED_OUT', 'PASSWORD_RECOVERY', 'SIGNED_IN', 'cancel']) {
    const view = await redirect();
    if (action === 'cancel') view.cancel();
    else view.change(action === 'SIGNED_OUT' ? null : session(action === 'SIGNED_IN' ? 'replacement' : 'original'), action);
    await flush();
    assert.deepEqual(view.precise('exchange'), []);
    assert.equal(view.tab.entries.size + view.shared.entries.size, 0);
    assert.ok(view.disposed());
  }
});

test('cancel and route blur retire the original return before and during a queued claim', async () => {
  for (const action of ['cancel', 'navigateAway']) {
    for (const waitForLock of [false, true]) {
      const before = await redirect();
      const barrier = Promise.withResolvers();
      const returned = reload(before, { lock: (run) => barrier.promise.then(run) });
      try {
        assert.equal(returned.received(), true);
        if (waitForLock) await flush();
        returned[action]();
        await flush();
        assert.equal(returned.tab.entries.size, 0);
        assert.ok(returned.disposed());
        barrier.resolve();
        await flush();
        assert.equal(returned.shared.entries.size, 0);
        assert.deepEqual(returned.calls, []);
        const replay = reload(returned);
        replay.received();
        await flush();
        assert.deepEqual(replay.calls, []);
        assert.ok(replay.disposed());
      } finally {
        barrier.resolve();
        before.cancel();
        await flush();
      }
    }
  }
});

test('a delayed return cannot use or clear a replacement setup in this tab', async () => {
  for (const cancel of [false, true]) {
    const before = await redirect();
    const barrier = Promise.withResolvers();
    const returned = reload(before, { lock: (run) => barrier.promise.then(run) });
    const latest = reload(before);
    try {
      returned.received();
      await flush();
      if (cancel) returned.cancel();
      await flush();
      latest.start({ itemId: 'new-item' });
      await flush();
      const marker = [...latest.shared.entries.values()];
      assert.equal(marker.length, 1);
      barrier.resolve();
      await flush();
      assert.deepEqual(returned.calls, []);
      assert.ok(returned.disposed());
      assert.deepEqual([...latest.shared.entries.values()], marker);
      const retry = reload(latest);
      retry.received();
      await flush();
      retry.sdk().onLoad();
      await flush();
      retry.sdk().onSuccess(null);
      await flush();
      assert.equal(retry.precise('sync')[0][1], 'new-item');
    } finally {
      barrier.resolve();
      latest.cancel();
      before.cancel();
      await flush();
    }
  }
});

test('an old save waiting on the storage lock cannot replace a newer attempt after cancellation', async () => {
  const pending = Promise.withResolvers();
  const old = page({ lock: (operation) => pending.promise.then(operation) });
  old.start();
  await flush();
  old.cancel();
  await flush();
  const latest = reload(old);
  latest.start();
  await flush();
  const marker = [...latest.shared.entries.values()];
  assert.equal(marker.length, 1);
  pending.resolve();
  await flush();
  assert.deepEqual([...latest.shared.entries.values()], marker);
  assert.equal(old.sdk(), undefined);
  latest.cancel();
  await flush();
});

test('ordinary and phone-based Link requests do not write a return record', async () => {
  for (const phoneNumber of [undefined, '+12025550123']) {
    const view = page({ enabled: Boolean(phoneNumber) });
    view.start({ phoneNumber });
    await flush();
    assert.equal(view.precise('create')[0][1].redirectUri, undefined);
    assert.equal(view.tab.entries.size + view.shared.entries.size, 0);
    view.sdk().onLoad();
    await flush();
    view.sdk().onSuccess('public-sandbox-example');
    await flush();
    assert.deepEqual(view.precise('exchange'), [
      ['exchange', { publicToken: 'public-sandbox-example', ...(phoneNumber ? { phoneNumber } : {}) }],
    ]);
    assert.ok(view.disposed());
  }
});
