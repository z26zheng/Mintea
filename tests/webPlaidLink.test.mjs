import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { EdgeFunctionResponseError, EdgeFunctionTransportError } from '../packages/core/src/db/client.ts';
import { isPlaidSetupPending } from '../packages/core/src/domain/connectionHealth.ts';
import { setImmediate as flush } from 'node:timers/promises';
import test from 'node:test';
import ts from 'typescript';

import { createAccountAccessMonitor } from '../apps/mintea/lib/accountAccess.ts';
import { createNativePlaidLauncher } from '../apps/mintea/lib/nativePlaidLink.ts';
import { createWebPlaidLauncher, loadPlaidWeb } from '../apps/mintea/lib/webPlaidLink.ts';
import * as deadlines from '../apps/mintea/lib/requestDeadline.ts';
import siteUrl from '../apps/mintea/lib/siteUrl.js';

function fixture(load, timeout) {
  const calls = [];
  const handlers = [];
  const sdk = {
    create(config) {
      const handler = {
        open: () => calls.push(['open', config.token]),
        exit: () => { calls.push(['exit', config.token]); config.onExit(null); },
        destroy: () => calls.push(['destroy', config.token]),
      };
      handlers.push(config);
      return handler;
    },
  };
  const launcher = createWebPlaidLauncher(load ?? (async () => sdk), timeout);
  function attempt(token) {
    return {
      requestToken: async () => token,
      presentation: async () => true,
      complete: async (publicToken) => { calls.push(['complete', token, publicToken]); },
      reset: () => calls.push(['reset', token]),
      fail: () => calls.push(['fail', token]),
      settled: () => calls.push(['settled', token]),
    };
  }
  return { launcher, sdk, calls, handlers, attempt };
}

test('a failed Plaid script is removed and the next launch can load it again', async () => {
  const tags = [];
  const browser = {
    document: {
      createElement: () => ({ remove() { this.removed = true; } }),
      head: { appendChild: (script) => tags.push(script) },
    },
  };
  const signal = new AbortController().signal;
  const failed = loadPlaidWeb(signal, browser);
  tags[0].onerror();
  await assert.rejects(failed, /could not load/i);
  assert.equal(tags[0].removed, true);
  const canceled = new AbortController();
  const interrupted = loadPlaidWeb(canceled.signal, browser);
  canceled.abort();
  await assert.rejects(interrupted);
  assert.equal(tags[1].removed, true);
  const retry = loadPlaidWeb(signal, browser);
  assert.equal(tags[2].src, 'https://cdn.plaid.com/link/v2/stable/link-initialize.js');
  browser.Plaid = { create() {} };
  tags[2].onload();
  assert.equal(await retry, browser.Plaid);
  assert.equal(await loadPlaidWeb(signal, browser), browser.Plaid);
  assert.equal(tags.length, 3);
});

test('a stalled web script request or iframe load releases setup and ignores stale events', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = Promise.withResolvers();
  let signal;
  let load = (value) => { signal = value; return pending.promise; };
  const { launcher, sdk, calls, handlers, attempt } = fixture((args) => load(args), 50);
  launcher.start(attempt('no-script'));
  await flush();
  t.mock.timers.tick(50);
  await flush();
  assert.equal(signal.aborted, true);
  assert.equal(launcher.getSnapshot(), 'idle');

  load = async () => sdk;
  assert.equal(launcher.start(attempt('no-iframe')), true);
  await flush();
  t.mock.timers.tick(50);
  await flush();
  assert.equal(launcher.getSnapshot(), 'idle');
  assert.equal(launcher.start(attempt('retry')), true);
  await flush();
  pending.resolve(sdk);
  handlers[0].onLoad();
  handlers[0].onSuccess('old-token');
  handlers[1].onLoad();
  handlers[1].onLoad();
  await flush();
  handlers[1].onSuccess('fresh-token');
  handlers[1].onSuccess('duplicate-token');
  await flush();
  assert.deepEqual(calls, [
    ['fail', 'no-script'], ['settled', 'no-script'],
    ['destroy', 'no-iframe'], ['fail', 'no-iframe'], ['settled', 'no-iframe'],
    ['open', 'retry'], ['destroy', 'retry'], ['complete', 'retry', 'fresh-token'], ['settled', 'retry'],
  ]);
});

test('opening web Link stops the deadline and explicit cancel disposes the same handler', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { launcher, calls, handlers, attempt } = fixture(undefined, 50);
  launcher.start(attempt('first'));
  await flush();
  handlers[0].onLoad();
  await flush();
  t.mock.timers.tick(120_000);
  assert.equal(launcher.getSnapshot(), 'open');
  assert.equal(launcher.start(attempt('too-soon')), false);
  launcher.cancel();
  await flush();
  assert.deepEqual(calls, [['open', 'first'], ['exit', 'first'], ['destroy', 'first'], ['reset', 'first'], ['settled', 'first']]);
  assert.equal(launcher.start(attempt('second')), true);
  await flush();
  handlers[0].onSuccess('old-token');
  handlers[1].onLoad();
  await flush();
  handlers[1].onSuccess('new-token');
  await flush();
  assert.deepEqual(calls.filter(([name]) => name === 'complete'), [['complete', 'second', 'new-token']]);
});

test('web provider exits distinguish sign-in, unsupported banks, outages and cancellation', async () => {
  const { launcher, calls, handlers, attempt } = fixture();
  for (const [code, copy, recovery] of [
    ['INVALID_CREDENTIALS', /sign in directly with your bank/],
    ['ITEM_NOT_SUPPORTED', /Plaid can’t sync this bank.*import a statement/, 'import-first'],
    ['PRODUCTS_NOT_SUPPORTED', /couldn’t find an eligible account.*import a statement/, 'import-first'],
    ['NO_ACCOUNTS', /couldn’t find an eligible account.*import a statement/, 'import-first'],
    ['INSTITUTION_DOWN', /unavailable through Plaid right now/, 'retry-first'],
    ['INSTITUTION_NOT_RESPONDING', /unavailable through Plaid right now/, 'retry-first'],
    ['INSTITUTION_NOT_AVAILABLE', /unavailable through Plaid right now/, 'retry-first'],
    ['UNEXPECTED_PRIVATE_CODE', /couldn’t finish connecting this bank/],
    [null, null],
  ]) {
    const active = attempt(code ?? 'canceled');
    let message;
    let statementRecovery;
    active.fail = (failure, next) => { message = failure; statementRecovery = next; };
    assert.ok(launcher.start(active));
    await flush();
    handlers.at(-1).onLoad();
    await flush();
    handlers.at(-1).onExit(code ? { error_code: code, error_message: 'private provider text' } : null,
      { status: 'requires_credentials', institution: { id: 'private provider metadata' } });
    await flush();
    if (copy) {
      assert.match(message, copy);
      assert.equal(statementRecovery, recovery);
      assert.doesNotMatch(message, /private|[A-Z]+_/i);
    } else {
      assert.equal(message, undefined);
      assert.deepEqual(calls.slice(-2), [['reset', 'canceled'], ['settled', 'canceled']]);
    }
  }
});

test('only resuming a bank return sends the full received URI to the SDK', async () => {
  const { launcher, handlers, attempt, calls } = fixture();
  const receivedRedirectUri = 'https://mintea.example.com/link/oauth?oauth_state_id=fixture';
  launcher.start(attempt('initial'));
  await flush();
  assert.equal(Object.hasOwn(handlers[0], 'receivedRedirectUri'), false);
  launcher.cancel();
  await flush();
  launcher.start({ ...attempt('initial'), receivedRedirectUri });
  await flush();
  assert.equal(handlers[1].token, 'initial');
  assert.equal(handlers[1].receivedRedirectUri, receivedRedirectUri);
  handlers[1].onLoad();
  await flush();
  handlers[1].onSuccess('resumed-public-token');
  await flush();
  assert.deepEqual(calls.filter(([name]) => name === 'complete'), [['complete', 'initial', 'resumed-public-token']]);
});

const connectSource = await readFile(new URL('../apps/mintea/lib/usePlaidConnect.ts', import.meta.url), 'utf8');
const { outputText: connectCode } = ts.transpileModule(connectSource, { compilerOptions: { module: ts.ModuleKind.CommonJS } });

function feedbackCache() {
  const data = new Map();
  const invalidations = [];
  return {
    invalidations,
    invalidateQueries: async (options) => { invalidations.push(options); },
    getQueryData: (key) => data.get(JSON.stringify(key)),
    setQueryData(key, value) {
      const serialized = JSON.stringify(key);
      const next = typeof value === 'function' ? value(data.get(serialized)) : value;
      data.set(serialized, next);
      return next;
    },
    isMutating: () => 0,
  };
}

function connectFixture({ createLinkToken, exchangePublicToken, monitor, platform = 'web', mfaStatus = 'ready', plaidIosLink,
  rotateSessionScope = false, fetchPlaidItems = async () => [], readAccounts = async () => ({ data: [] }) }) {
  const updates = [];
  const headers = [];
  const syncs = [];
  const fallbackCache = feedbackCache();
  const queryCache = () => monitor?.getSnapshot().cache?.invalidateQueries ? monitor.getSnapshot().cache : fallbackCache;
  let current = true;
  let sessionScope = {};
  const authListeners = new Set();
  let session = { user: { id: 'reader' }, access_token: 'first-bearer', session_id: 'original-login' };
  let profileHousehold = 'household';
  let readHousehold = async () => ({ data: { household_id: 'household' }, error: null });
  const client = {
    auth: {
      getSession: async () => ({ data: { session }, error: null }),
      onAuthStateChange(listener) {
        authListeners.add(listener);
        return { data: { subscription: { unsubscribe: () => authListeners.delete(listener) } } };
      },
    },
    from(table) {
      if (table === 'accounts') {
        const filters = {};
        const query = {
          select: () => query,
          eq(name, value) { filters[name] = value; return query; },
          is(name, value) { filters[name] = value; return query; },
          limit: () => query,
          abortSignal: (signal) => readAccounts(filters, signal),
        };
        return query;
      }
      return { select: () => ({ eq: () => ({
        setHeader: (...args) => {
          headers.push(args);
          const single = () => readHousehold();
          return { single, abortSignal: () => ({ single }) };
        },
      }) }) };
    },
  };
  const modules = {
    react: {
      useCallback: (callback) => callback,
      useRef: (current) => ({ current }),
      useState: (initial) => [initial, (value) => updates.push(value)],
      useSyncExternalStore: (_subscribe, read) => read(),
    },
    'react-native': { Platform: { OS: platform } },
    'expo-constants': { __esModule: true, default: { expoConfig: { extra: { plaidIosLink } } } },
    '@tanstack/react-query': {
      useQueryClient: queryCache,
      useQuery: ({ queryKey }) => ({ data: queryKey?.[0] === 'plaid-connection-feedback'
        ? queryCache().getQueryData(queryKey)
        : { id: session?.user.id, household_id: profileHousehold } }),
      useIsMutating: () => 0,
      useMutation: ({ mutationFn, onSuccess }) => ({
        mutate: (current) => { void mutationFn(current).then(onSuccess); },
      }),
    },
    '@mintea/core': { EdgeFunctionResponseError, EdgeFunctionTransportError, profileQuery: () => ({}),
      createLinkToken, exchangePublicToken, fetchPlaidItems, isPlaidSetupPending,
      fetchPlaidExchangeStatus: async () => 'none', queryKeys: { plaidItems: ['plaid-items'] },
      syncPlaidItem: async (_, itemId, options) => { syncs.push({ itemId, options }); return {}; },
      plaidConnectionRefreshFeedback: () => ({ balancesUnresolved: false, notice: null }),
    },
    './auth': { useAuth: () => {
      const expected = sessionScope;
      return { client, session, sessionScope, mfaStatus, isCurrentSession: () => current && sessionScope === expected };
    } },
    './authSession': { localSessionId: (candidate) => candidate.session_id },
    './requestDeadline': deadlines,
    './siteUrl.js': siteUrl,
  };
  const exports = {};
  new Function('require', 'exports', connectCode)((id) => modules[id], exports);
  const read = () => exports.usePlaidConnect(monitor && { monitor, ...monitor.getSnapshot() });
  return {
    hook: read(), read, review: exports.usePlaidExchangeReview, updates, headers, authListeners,
    syncs, queryCache, feedback: exports.usePlaidConnectionFeedback,
    replaceSession(next) {
      if (rotateSessionScope && (session?.user.id !== next?.user.id || session?.session_id !== next?.session_id)) {
        sessionScope = {};
      }
      session = next;
      for (const listener of authListeners) listener(next ? 'SIGNED_IN' : 'SIGNED_OUT', next);
    },
    showHousehold(next) { profileHousehold = next; },
    retire() { current = false; },
    holdHousehold(promise) { readHousehold = () => promise; },
  };
}

async function nativeOAuthFixture(platform, onExchange, linkLifetime = 300_000, linkToken = 'link-production-fixture') {
  const original = JSON.stringify(['household', [], []]);
  let read = () => Promise.resolve(original);
  const monitor = createAccountAccessMonitor({ initialCache: {}, read: () => read(), replaceCache: () => ({}) });
  await monitor.activate();
  const sends = [];
  const starts = [];
  const view = connectFixture({
    platform, monitor, rotateSessionScope: true,
    createLinkToken: async (_, options) => {
      starts.push(options);
      return {
        linkToken,
        expiration: new Date(Date.now() + linkLifetime).toISOString(),
        ...(platform === 'ios' ? { iosRedirectUri: options.iosRedirectUri } : {}),
      };
    },
    exchangePublicToken: async (_, request) => {
      sends.push(request);
      return onExchange(sends.length);
    },
  });
  assert.equal(await view.hook.begin(), linkToken);
  return {
    ...view, monitor, sends, starts,
    foreground() {
      monitor.pause();
      const access = Promise.withResolvers();
      read = () => access.promise;
      const checked = monitor.activate();
      return async (fingerprint = original) => {
        read = () => Promise.resolve(original);
        if (fingerprint instanceof Error) access.reject(fingerprint);
        else access.resolve(fingerprint);
        await checked;
      };
    },
  };
}

const confirmationPending = () => new EdgeFunctionResponseError('private 409 response', 409, 'PLAID_LINK_CONFIRMATION_PENDING');

test('native OAuth success keeps the exact retry when original access clears during or after authorization', async () => {
  for (const platform of ['ios', 'android']) {
    const view = await nativeOAuthFixture(platform, async count => {
      if (count === 1) throw confirmationPending();
      return { itemId: 'fixture-item' };
    });
    const ready = view.foreground();
    const authorization = Promise.withResolvers();
    const options = { phoneNumber: '+15555550123' };
    const completed = view.hook.complete('fictional-native-public-token', options, () => authorization.promise);
    if (platform === 'ios') await ready();
    authorization.resolve('first-bearer');
    await flush();
    if (platform === 'android') {
      assert.deepEqual(view.sends, []);
      assert.equal(view.authListeners.size, 1);
      await ready();
    }
    assert.equal(await completed, null);
    const { review, store } = view.review();
    assert.equal(review.phase, 'awaiting-confirmation');
    assert.equal(view.authListeners.size, 0);
    assert.equal((await view.read().retryConfirmation(review, () => true)).itemId, 'fixture-item');
    const exact = { publicToken: 'fictional-native-public-token', ...options };
    assert.deepEqual(view.sends, [{ initialSync: 'background', ...exact }, { action: 'continue-link', ...exact }]);
    assert.equal(store.read(), null);
    assert.doesNotMatch(JSON.stringify(view.updates), /fictional-native-public-token|private 409 response/);
  }
});

test('native OAuth drops the original result if the foreground scope changes or the login is replaced', async () => {
  for (const changed of ['household', 'reader', 'same-reader login', 'sign-out']) {
    const view = await nativeOAuthFixture('ios', () => assert.fail('must not exchange a stale token'));
    const original = view.review().store;
    const ready = view.foreground();
    const completed = view.hook.complete('retired-public-token', {}, () => view.hook.readActiveToken(true));
    await flush();
    assert.equal(view.authListeners.size, 1);
    if (changed === 'household') {
      await ready(JSON.stringify(['another-household', [], []]));
      view.showHousehold('another-household');
    } else {
      view.replaceSession(changed === 'sign-out' ? null : { user: { id: changed === 'reader' ? 'another-reader' : 'reader' },
        access_token: 'replacement', session_id: 'replacement-login' });
      assert.equal(await completed, null, 'auth changes retire the candidate while the monitor is still checking');
      await ready();
    }
    assert.equal(await completed, null);
    assert.deepEqual(view.sends, []);
    assert.equal(view.authListeners.size, 0);
    assert.equal(original.read(), null);
    assert.equal(view.review().review, null);
  }
});

test('an issued native Production Link needs review after verification fails, even after access recovers', async () => {
  for (const cause of [new Error('fixture access verification failed'), JSON.stringify(['household', [['reader', 'owner']], []])]) {
    const view = await nativeOAuthFixture('ios', () => assert.fail('must discard the unverified public token'));
    const checked = view.foreground();
    const completing = view.hook.complete('discarded-native-token', {}, () => view.hook.readActiveToken(true));
    await flush();
    await checked(cause);
    assert.equal(await completing, null);
    await view.monitor.verify();
    const { review, store } = view.review();
    assert.deepEqual(review, { phase: 'link-issuance-review' });
    assert.equal(view.read().canLinkNewBank(), false);
    assert.equal(await view.hook.begin(), null);
    assert.equal(await view.read().retryConfirmation(review, () => true), null);
    assert.equal(store.observe(review, 'none'), review);
    assert.equal(await view.read().begin(), null);
    assert.equal(view.starts.length, 1);
    assert.deepEqual(view.sends, []);
    assert.doesNotMatch(JSON.stringify(view.updates), /discarded-native-token/);
    store.acknowledge(review, 'none');
    assert.equal(view.read().canLinkNewBank(), true);
    assert.equal(await view.read().begin(), 'link-production-fixture');
    assert.equal(view.starts.length, 2);
  }
});

test('a failed Sandbox completion leaves setup available', async () => {
  const view = await nativeOAuthFixture('android', () => assert.fail('must not exchange without authorization'),
    300_000, 'link-sandbox-fixture');
  assert.equal(await view.hook.complete('sandbox-public-token', {}, () => { throw new Error('fixture lost access'); }), null);
  assert.equal(view.review().review, null);
  assert.equal(view.read().canLinkNewBank(), true);
  assert.equal(await view.read().begin(), 'link-sandbox-fixture');
  assert.equal(view.starts.length, 2);
});

test('a native confirmation reply waits for the original scope to clear a subsequent foreground check', async () => {
  const response = Promise.withResolvers();
  const view = await nativeOAuthFixture('ios', count => count === 1 ? response.promise : { itemId: 'fixture-item' });
  const completed = view.hook.complete('retryable-native-token', {}, () => view.hook.readActiveToken(true));
  await flush();
  assert.deepEqual(view.sends, [{ initialSync: 'background', publicToken: 'retryable-native-token' }]);
  const ready = view.foreground();
  response.reject(confirmationPending());
  await flush();
  assert.equal(view.review().review.phase, 'exchanging');
  await ready();
  assert.equal(await completed, null);
  const { review } = view.review();
  assert.equal(review.phase, 'awaiting-confirmation');
  assert.equal((await view.read().retryConfirmation(review, () => true)).itemId, 'fixture-item');
  assert.deepEqual(view.sends[1], { action: 'continue-link', publicToken: 'retryable-native-token' });
});

test('native OAuth access verification spends the original two-minute window', async (t) => {
  const initial = Date.now();
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: initial });
  const view = await nativeOAuthFixture('ios', async () => { throw confirmationPending(); }, 2_000);
  view.monitor.pause();
  const completed = view.hook.complete('expiring-public-token', {}, () => view.hook.readActiveToken(true));
  await flush();
  assert.deepEqual(view.sends, []);
  t.mock.timers.tick(119_999);
  await view.monitor.activate();
  assert.equal(await completed, null);
  const { review, store } = view.review();
  assert.equal(review.phase, 'awaiting-confirmation');
  t.mock.timers.tick(1);
  assert.equal(await view.read().retryConfirmation(review, () => true), null);
  assert.equal(store.read().phase, 'unconfirmed');
  assert.equal(view.sends.length, 1);

  const stalled = await nativeOAuthFixture('android', () => assert.fail('must not exchange an expired token'));
  stalled.monitor.pause();
  const expired = stalled.hook.complete('expired-without-access', {}, () => stalled.hook.readActiveToken(true));
  await flush();
  t.mock.timers.tick(120_000);
  assert.equal(await expired, null);
  await stalled.monitor.activate();
  assert.deepEqual(stalled.review().review, { phase: 'link-issuance-review' });
  assert.equal(stalled.read().canLinkNewBank(), false);
  assert.equal(await stalled.hook.begin(), null);
  assert.equal(stalled.starts.length, 1);
  assert.deepEqual(stalled.sends, []);
  assert.equal(stalled.authListeners.size, 0);
});

const newItem = { id: 'saved-item', owner_user_id: 'reader', household_id: 'household',
  status: 'good', error_code: null, last_synced_at: null, initial_history_complete: false };

function importExchange(initialSync) {
  return { itemId: newItem.id, institutionName: null, accountsLinked: 0, setupPending: true, initialSync };
}

test('scheduled Link saves immediately and refreshes the current cache as saved accounts and activity arrive', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let fingerprint = JSON.stringify(['household', [], []]);
  const originalCache = feedbackCache();
  const monitor = createAccountAccessMonitor({
    initialCache: originalCache, read: async () => fingerprint, replaceCache: feedbackCache,
  });
  await monitor.activate();
  const firstRead = Promise.withResolvers();
  let item = newItem;
  let reads = 0;
  let accountReads = 0;
  const exchange = importExchange('scheduled');
  const view = connectFixture({
    monitor,
    exchangePublicToken: async (_, request) => {
      assert.deepEqual(request, { publicToken: 'new-token', initialSync: 'background' });
      return exchange;
    },
    fetchPlaidItems: async (_, __, options) => {
      assert.equal(options.includeInitialHistory, true);
      return ++reads === 1 ? firstRead.promise : [item];
    },
    readAccounts: async (filters) => {
      accountReads++;
      assert.deepEqual(filters, { plaid_item_id: newItem.id, owner_user_id: 'reader', household_id: 'household', deleted_at: null });
      return { data: [{ id: 'imported-account' }] };
    },
  });
  assert.equal(await view.hook.complete('new-token'), exchange);
  assert.equal(view.updates.at(-1), 'done');
  assert.equal(reads, 0, 'saved confirmation does not wait for a data read');
  assert.match(view.feedback().feedback.notice.message, /still importing/);
  assert.deepEqual(view.syncs, []);

  t.mock.timers.tick(1_000);
  await flush();
  firstRead.resolve([{ ...newItem, status: 'error', error_code: 'INITIAL_SETUP_PENDING' }]);
  await flush();
  assert.equal(accountReads, 0);
  assert.equal(view.queryCache(), originalCache);
  assert.deepEqual(originalCache.invalidations, [{ queryKey: ['plaid-items'] }]);

  fingerprint = JSON.stringify(['household', [], [['imported-account']]]);
  t.mock.timers.tick(2_000);
  await flush();
  const currentCache = view.queryCache();
  assert.notEqual(currentCache, originalCache);
  assert.equal(accountReads, 1);
  assert.equal(currentCache.invalidations.length, 1);
  assert.match(view.feedback().feedback.notice.message, /still importing/);

  item = { ...newItem, last_synced_at: '2026-12-27T17:30:00Z' };
  t.mock.timers.tick(4_000);
  await flush();
  assert.match(view.feedback().feedback.notice.message, /still importing/);
  assert.equal(currentCache.invalidations.length, 1);

  item = { ...item, initial_history_complete: true };
  t.mock.timers.tick(8_000);
  await flush();
  assert.equal(view.feedback().feedback, null);
  assert.equal(currentCache.invalidations.length, 2);
  assert.deepEqual(view.syncs, []);
  assert.equal(view.authListeners.size, 0);
});

test('an incomplete replay offers manual sync and ignores saved rows owned by another person', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const result = importExchange('needs-refresh');
  const view = connectFixture({
    exchangePublicToken: async () => result,
    fetchPlaidItems: async () => [{ ...newItem, owner_user_id: 'another-reader', last_synced_at: '2026-12-27T17:30:00Z' }],
    readAccounts: async () => assert.fail('the saved Item must match the original owner and household'),
  });
  assert.equal(await view.hook.complete('replayed-token'), result);
  assert.equal(view.feedback().feedback.notice.action, 'refresh');
  t.mock.timers.tick(1);
  await flush();
  assert.deepEqual(view.syncs, []);
  assert.equal(view.feedback().feedback.notice.action, 'refresh');
  view.feedback().retry();
  await flush();
  assert.deepEqual(view.syncs, [{ itemId: newItem.id, options: { transactionsOnly: false } }]);
  assert.equal(view.feedback().feedback, null);
});

test('a pending import offers explicit sync after partial history has posted', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const view = connectFixture({
    exchangePublicToken: async () => importExchange('scheduled'),
    fetchPlaidItems: async () => [{ ...newItem, last_synced_at: '2026-12-27T17:30:00Z' }],
    readAccounts: async () => ({ data: [{ id: 'imported-account' }] }),
  });
  assert.ok(await view.hook.complete('new-token'));
  for (const delay of [1_000, 2_000, 4_000, 8_000, 12_000, 15_000]) {
    t.mock.timers.tick(delay);
    await flush();
  }
  assert.equal(view.feedback().feedback.notice.action, 'refresh');
  assert.deepEqual(view.syncs, []);
  assert.equal(view.authListeners.size, 0);
});

test('logout, a household change, and dismissal abort saved-data reads and drop late results', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const reason of ['logout', 'household', 'dismissed']) {
    let fingerprint = JSON.stringify(['household', [], []]);
    const originalCache = feedbackCache();
    const monitor = createAccountAccessMonitor({
      initialCache: originalCache, read: async () => fingerprint, replaceCache: feedbackCache,
    });
    await monitor.activate();
    const read = Promise.withResolvers();
    let signal;
    const view = connectFixture({
      monitor, rotateSessionScope: true,
      exchangePublicToken: async () => importExchange('scheduled'),
      fetchPlaidItems: (_, activeSignal) => { signal = activeSignal; return read.promise; },
      readAccounts: async () => assert.fail('stale Items must not trigger account reads'),
    });
    assert.ok(await view.hook.complete('new-token'));
    t.mock.timers.tick(1_000);
    await flush();
    assert.equal(signal.aborted, false);
    if (reason === 'logout') view.replaceSession(null);
    else if (reason === 'household') {
      fingerprint = JSON.stringify(['different-household', [], []]);
      view.showHousehold('different-household');
      await monitor.verify();
    } else view.feedback().dismiss();
    assert.equal(signal.aborted, true);
    read.resolve([{ ...newItem, last_synced_at: '2026-12-27T17:30:00Z' }]);
    await flush();
    assert.equal(view.feedback().feedback, null);
    assert.deepEqual(originalCache.invalidations, []);
    assert.deepEqual(view.queryCache().invalidations, []);
    assert.deepEqual(view.syncs, []);
    assert.equal(view.authListeners.size, 0);
  }
});

test('a saved exchange reply cannot acknowledge a canceled attempt or a replaced login', async () => {
  for (const reason of ['canceled', 'new login']) {
    const reply = Promise.withResolvers();
    const view = connectFixture({
      rotateSessionScope: true,
      exchangePublicToken: () => reply.promise,
      fetchPlaidItems: async () => assert.fail('stale acknowledgments must not start observing'),
    });
    const completing = view.hook.complete('original-token');
    await flush();
    if (reason === 'canceled') view.hook.reset();
    else view.replaceSession({ user: { id: 'reader' }, session_id: 'new-login', access_token: 'new-bearer' });
    reply.resolve(importExchange('scheduled'));
    assert.equal(await completing, null);
    assert.equal(view.feedback().feedback, null);
    assert.deepEqual(view.syncs, []);
    assert.equal(view.authListeners.size, 0);
  }
});

test('older workers still finish with foreground transaction sync, and reconnect never exchanges a token', async () => {
  const result = { itemId: newItem.id, institutionName: 'Fixture Bank', accountsLinked: 1 };
  const view = connectFixture({ exchangePublicToken: async () => result });
  assert.equal(await view.hook.complete('legacy-token'), result);
  assert.deepEqual(view.syncs, [{ itemId: newItem.id, options: { transactionsOnly: true } }]);
  assert.equal(view.updates.at(-1), 'done');

  const reconnect = connectFixture({ exchangePublicToken: async () => assert.fail('update mode uses the saved Item') });
  assert.equal((await reconnect.hook.complete(null, { itemId: newItem.id })).itemId, newItem.id);
  assert.deepEqual(reconnect.syncs, [{ itemId: newItem.id, options: { transactionsOnly: true, afterReconnect: true } }]);
});

for (const platform of ['web', 'ios', 'android']) test(`${platform} never starts Link after a setup or repair pause`, async () => {
  const activity = [];
  const subscription = () => ({ remove() {} });
  const launcher = platform === 'web'
    ? createWebPlaidLauncher(async () => { activity.push('load'); throw new Error('Unexpected load'); })
    : createNativePlaidLauncher({
      addListener: subscription,
      createPlaidLinkSession: async () => { activity.push('create'); },
      openLinkSession: async () => { activity.push('open'); },
    }, { currentState: 'active', addEventListener: subscription });
  const requests = [];
  const view = connectFixture({ platform, createLinkToken: async (_, request) => {
    requests.push([request.platform, request.itemId]);
    throw new EdgeFunctionResponseError('private provider text', 503, request.itemId
      ? 'PLAID_PRODUCTION_REPAIR_PAUSED' : 'PLAID_PRODUCTION_ENROLLMENT_PAUSED');
  } });
  for (const itemId of [undefined, 'saved-bank']) {
    assert.ok(launcher.start({
      requestToken: () => view.hook.begin({ itemId }, async () => 'first-bearer'),
      presentation: async () => { activity.push('present'); return platform === 'web' ? true : 'ready'; },
      fail: () => activity.push('generic error'),
      settled: () => activity.push('settled'),
    }));
    await flush();
    assert.equal(launcher.getSnapshot(), 'idle');
    assert.deepEqual(activity.splice(0), ['settled']);
    if (!itemId) assert.equal(view.read().error, 'New live bank connections are paused.');
    else {
      assert.match(view.updates.at(-1).message, /Reconnecting live banks is paused.*import a statement/);
      assert.equal(view.updates.at(-1).statementRecovery, 'import-first');
    }
  }
  assert.deepEqual(requests, [[platform, undefined], [platform, 'saved-bank']]);
  assert.equal(view.review().enrollmentPaused, true);
  assert.deepEqual(view.syncs, []);
  assert.doesNotMatch(JSON.stringify(view.updates), /private provider text/);
});

test('a repair pause is specific to the saved bank and current sign-in', async () => {
  const paused = () => new EdgeFunctionResponseError('provider details', 503, 'PLAID_PRODUCTION_REPAIR_PAUSED');
  const view = connectFixture({ createLinkToken: async () => { throw paused(); } });
  assert.equal(await view.hook.begin({ itemId: 'saved-bank' }), null);
  assert.equal(view.review().enrollmentPaused, false);
  assert.equal(view.read().canLinkNewBank(), true);
  assert.equal(await view.hook.begin(), null);
  assert.equal(view.updates.at(-1).message, 'Plaid Link could not open. Try again.');
  const pending = Promise.withResolvers();
  const retired = connectFixture({ createLinkToken: () => pending.promise });
  const repair = retired.hook.begin({ itemId: 'saved-bank' });
  await flush();
  retired.retire();
  pending.reject(paused());
  assert.equal(await repair, null);
  assert.doesNotMatch(JSON.stringify(retired.updates), /provider details|Reconnecting live banks/);
});

test('an enrollment-only pause still permits a separate authorized repair on web, iOS and Android', async () => {
  for (const platform of ['web', 'ios', 'android']) {
    const requests = [];
    const view = connectFixture({ platform, createLinkToken: async (_, options) => {
      requests.push(options);
      if (!options.itemId) throw new EdgeFunctionResponseError('provider details', 503, 'PLAID_PRODUCTION_ENROLLMENT_PAUSED');
      return { linkToken: 'fixture-reconnect',
        ...(Object.hasOwn(options, 'iosRedirectUri') ? { iosRedirectUri: options.iosRedirectUri } : {}) };
    } });
    assert.equal(await view.hook.begin(), null);
    assert.equal(view.read().error, 'New live bank connections are paused.');
    assert.equal(view.review().review, null);
    assert.equal(view.review().enrollmentPaused, true);
    assert.equal(view.read().canLinkNewBank(), false);
    assert.equal(await view.hook.begin({ phoneNumber: '+15550100001' }), null);
    assert.equal(await view.hook.begin({ itemId: 'saved-bank' }), 'fixture-reconnect');
    assert.deepEqual(requests.map(({ itemId }) => itemId), [undefined, 'saved-bank']);
    assert.doesNotMatch(JSON.stringify(view.updates), /provider details/);
  }
});

test('a late link token cannot restore canceled setup or replace the new request', async () => {
  const pending = [Promise.withResolvers(), Promise.withResolvers()];
  let calls = 0;
  const { hook, updates } = connectFixture({ createLinkToken: () => pending[calls++].promise });
  const stale = hook.begin();
  await flush();
  hook.failToOpen('Setup expired.');
  const current = hook.begin();
  await flush();
  pending[1].resolve({ linkToken: 'new-link' });
  assert.equal(await current, 'new-link');
  const afterCurrent = [...updates];
  pending[0].resolve({ linkToken: 'old-link' });
  assert.equal(await stale, null);
  assert.deepEqual(updates, afterCurrent);
});

const redirectUri = 'https://mintea.example.com/link/oauth';
const sandboxResponse = () => ({
  linkToken: 'link-sandbox-fixture', expiration: new Date(Date.now() + 60_000).toISOString(), redirectUri,
});

test('an explicit web redirect accepts a verified Sandbox response before handing it off', async () => {
  const response = sandboxResponse();
  const requests = [];
  const { hook } = connectFixture({ createLinkToken: async (_client, options, token) => {
    requests.push({ options, token });
    return response;
  } });
  const prepared = [];
  const token = await hook.begin({ redirectUri, itemId: 'bank', onPrepared: async (link, isCurrent) => {
    assert.equal(isCurrent(), true);
    prepared.push(link);
  } });
  assert.equal(token, response.linkToken);
  assert.deepEqual(requests, [{ options: { redirectUri, itemId: 'bank', platform: 'web', webRedirectMode: 'sandbox-resume' }, token: 'first-bearer' }]);
  assert.deepEqual(prepared, [response]);
});

test('an unverified redirect or token never reaches the handoff', async () => {
  for (const change of [
    { redirectUri: undefined },
    { redirectUri: 'https://elsewhere.example.com/link/oauth' },
    { webRedirectMode: 'in-page' },
    { linkToken: 'link-production-fixture' },
    { expiration: 'missing-date' },
    { expiration: '2000-01-01T00:00:00Z' },
  ]) {
    const { hook } = connectFixture({ createLinkToken: async () => ({ ...sandboxResponse(), ...change }) });
    assert.equal(await hook.begin({ redirectUri, onPrepared: async () => assert.fail('must not prepare') }), null);
  }
  for (const [platform, options] of [
    ['web', { redirectUri }],
    ['web', { onPrepared: async () => {} }],
    ['web', { redirectUri, onPrepared: async () => {}, phoneNumber: '+15550100000' }],
    ['ios', { redirectUri, onPrepared: async () => {} }],
    ['android', { redirectUri, onPrepared: async () => {} }],
  ]) {
    const { hook } = connectFixture({ platform, createLinkToken: async () => assert.fail('must not request Link') });
    assert.equal(await hook.begin(options), null);
  }
});

const iosCallback = 'https://mintea.example.com/link/ios';

test('iOS Link requests bind new connections and updates to their signed build callback', async () => {
  for (const plaidIosLink of [undefined, iosCallback]) {
    for (const itemId of [undefined, 'original-bank']) {
      const iosRedirectUri = plaidIosLink ?? null;
      const requests = [];
      const { hook, updates } = connectFixture({ platform: 'ios', plaidIosLink, createLinkToken: async (_, request) => {
        requests.push(request);
        return { linkToken: 'synthetic-ios-link', iosRedirectUri };
      } });
      // Callers cannot introduce a callback or switch platform at runtime.
      assert.equal(await hook.begin({ itemId, platform: 'web', iosRedirectUri: 'https://elsewhere.example.com/link/ios' }),
        'synthetic-ios-link');
      assert.deepEqual(requests, [{ platform: 'ios', ...(itemId ? { itemId } : {}), iosRedirectUri }]);
      assert.equal(updates.at(-1), 'awaiting-user');
    }
  }
});

test('iOS Link stays closed when its callback echo is absent, unverified, or combined with a web return', async () => {
  for (const plaidIosLink of [undefined, iosCallback]) {
    for (const fields of [
      {}, { iosRedirectUri: undefined }, { iosRedirectUri: false }, { iosRedirectUri: [] },
      { iosRedirectUri: plaidIosLink ? null : iosCallback },
      { iosRedirectUri: iosCallback + '/' }, { iosRedirectUri: iosCallback + '?extra=1' },
      { iosRedirectUri: 'https://elsewhere.example.com/link/ios' },
      { iosRedirectUri: plaidIosLink ?? null, redirectUri },
      { iosRedirectUri: plaidIosLink ?? null, redirectUri: null },
      { iosRedirectUri: plaidIosLink ?? null, webRedirectMode: 'in-page' },
    ]) {
      for (const itemId of [undefined, 'original-bank']) {
        const { hook, updates } = connectFixture({ platform: 'ios', plaidIosLink,
          createLinkToken: async () => ({ linkToken: 'synthetic-ios-link', ...fields }) });
        assert.equal(await hook.begin({ itemId }), null, JSON.stringify(fields));
        assert.equal(updates.includes('awaiting-user'), false);
        // A mismatched return says nothing about whether the bank is supported.
        assert.deepEqual(updates.at(-1), {
          message: 'Plaid Link could not open. Try again.', statementRecovery: undefined,
        });
      }
    }
  }
});

test('malformed iOS build callbacks fail before requesting Link', async () => {
  for (const plaidIosLink of [null, false, '', 'http://mintea.example.com/link/ios', iosCallback + '#fragment',
    'https://mintea.example.com:443/link/ios', 'https://mintea-seven.vercel.app/link/ios', redirectUri]) {
    const requests = [];
    const { hook } = connectFixture({ platform: 'ios', plaidIosLink, createLinkToken: (...args) => { requests.push(args); } });
    assert.equal(await hook.begin(), null);
    assert.deepEqual(requests, []);
  }
});

test('Android and in-page web launches omit the iOS callback field', async () => {
  for (const platform of ['android', 'web']) {
    const requests = [];
    const { hook } = connectFixture({ platform, plaidIosLink: iosCallback,
      createLinkToken: async (_, request) => {
        requests.push(request);
        return { linkToken: 'synthetic-link' };
      } });
    assert.equal(await hook.begin({ itemId: 'original-bank', iosRedirectUri: iosCallback }), 'synthetic-link');
    assert.deepEqual(requests, [{ platform, itemId: 'original-bank',
      ...(platform === 'web' ? { webRedirectMode: 'in-page' } : {}) }]);
  }
});

test('an in-page launch accepts older ordinary replies and refuses reported redirects', async () => {
  const itemId = 'original-bank';
  const options = [];
  for (const reply of [
    { allowed: true }, { allowed: true, webRedirectMode: 'in-page' },
    { allowed: false, webRedirectMode: 'sandbox-resume' }, { allowed: false, redirectUri },
    { allowed: false, webRedirectMode: 'in-page', redirectUri },
  ]) {
    const { allowed, ...response } = reply;
    const { hook } = connectFixture({ createLinkToken: async (_, request) => {
      options.push(request);
      return { linkToken: 'fixture-in-page-link', ...response };
    } });
    assert.equal(await hook.begin({ itemId }), allowed ? 'fixture-in-page-link' : null);
  }
  assert.deepEqual(options, Array.from({ length: 5 }, () => ({ itemId, platform: 'web', webRedirectMode: 'in-page' })));
});

test('canceling before or during the handoff keeps a token from reaching the launcher', async () => {
  const response = Promise.withResolvers();
  const { hook } = connectFixture({ createLinkToken: () => response.promise });
  const first = hook.begin({ redirectUri, onPrepared: async () => assert.fail('must not prepare after canceling') });
  await flush();
  hook.reset();
  response.resolve(sandboxResponse());
  assert.equal(await first, null);

  const preparing = Promise.withResolvers();
  let isCurrent;
  const second = hook.begin({ redirectUri, onPrepared: async (_link, check) => {
    isCurrent = check;
    await preparing.promise;
  } });
  await flush();
  assert.equal(isCurrent(), true);
  hook.reset();
  assert.equal(isCurrent(), false);
  preparing.resolve();
  assert.equal(await second, null);
});

test('a household change while creating the Link token invalidates preparation', async () => {
  const response = Promise.withResolvers();
  const { hook, holdHousehold } = connectFixture({ createLinkToken: () => response.promise });
  const pending = hook.begin({ redirectUri, onPrepared: async () => assert.fail('must not store a stale launch') });
  await flush();
  holdHousehold(Promise.resolve({ data: { household_id: 'new-household' }, error: null }));
  response.resolve(sandboxResponse());
  assert.equal(await pending, null);
});

test('resume admits a refreshed bearer from the same login and rejects a replacement or stale household', async () => {
  const { hook, headers, replaceSession, holdHousehold, retire } = connectFixture({});
  const expected = { userId: 'reader', householdId: 'household', sessionId: 'original-login' };
  assert.equal(hook.householdId, expected.householdId);
  replaceSession({ user: { id: 'reader' }, access_token: 'renewed-bearer', session_id: 'original-login' });
  assert.equal(await hook.readActiveToken(true, expected), 'renewed-bearer');
  assert.deepEqual(headers, [['Authorization', 'Bearer renewed-bearer']]);
  await assert.rejects(hook.readActiveToken(true, { ...expected, householdId: 'old-household' }), /sign-in changed/i);
  replaceSession({ user: { id: 'reader' }, access_token: 'replacement', session_id: 'replacement-login' });
  await assert.rejects(hook.readActiveToken(true, expected), /sign-in changed/i);

  replaceSession({ user: { id: 'reader' }, access_token: 'renewed-bearer', session_id: 'original-login' });
  const household = Promise.withResolvers();
  holdHousehold(household.promise);
  const pending = hook.readActiveToken(true, expected);
  await flush();
  retire();
  household.resolve({ data: { household_id: 'household' }, error: null });
  await assert.rejects(pending, /sign-in changed/i);
  const unverified = connectFixture({ mfaStatus: 'checking' }).hook;
  await assert.rejects(unverified.readActiveToken(true, expected), /sign-in changed/i);
});
