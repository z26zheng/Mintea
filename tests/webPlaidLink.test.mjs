import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { EdgeFunctionResponseError, EdgeFunctionTransportError } from '../packages/core/src/db/client.ts';
import { setImmediate as flush } from 'node:timers/promises';
import test from 'node:test';
import ts from 'typescript';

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

function connectFixture({ createLinkToken, platform = 'web', mfaStatus = 'ready', plaidIosLink }) {
  const updates = [];
  const headers = [];
  let current = true;
  const sessionScope = {};
  let session = { user: { id: 'reader' }, access_token: 'first-bearer', session_id: 'original-login' };
  let readHousehold = async () => ({ data: { household_id: 'household' }, error: null });
  const client = {
    auth: { getSession: async () => ({ data: { session }, error: null }) },
    from: () => ({ select: () => ({ eq: () => ({
      setHeader: (...args) => {
        headers.push(args);
        const single = () => readHousehold();
        return { single, abortSignal: () => ({ single }) };
      },
    }) }) }),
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
      useQueryClient: () => ({}),
      useQuery: () => ({ data: { id: 'reader', household_id: 'household' } }),
    },
    '@mintea/core': { EdgeFunctionResponseError, EdgeFunctionTransportError, profileQuery: () => ({}), createLinkToken, fetchPlaidExchangeStatus: async () => 'none' },
    './auth': { useAuth: () => ({ client, session, sessionScope, mfaStatus, isCurrentSession: () => current }) },
    './authSession': { localSessionId: (candidate) => candidate.session_id },
    './requestDeadline': deadlines,
    './siteUrl.js': siteUrl,
  };
  const exports = {};
  new Function('require', 'exports', connectCode)((id) => modules[id], exports);
  return {
    hook: exports.usePlaidConnect(), read: exports.usePlaidConnect, review: exports.usePlaidExchangeReview, updates, headers,
    replaceSession(next) { session = next; },
    retire() { current = false; },
    holdHousehold(promise) { readHousehold = () => promise; },
  };
}

test('the enrollment pause blocks new Link tokens on web, iOS and Android while reconnect still works', async () => {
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
