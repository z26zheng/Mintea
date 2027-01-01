import * as launchFamily from '../apps/mintea/lib/familyLaunchScope.ts';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { AuthClient } from '@supabase/supabase-js';
import ts from 'typescript';
import * as flow from '../apps/mintea/lib/authFlow.ts';
import * as boundaries from '../apps/mintea/lib/authSession.ts';
import { createWebAuthStorage } from '../apps/mintea/lib/webAuthStorage.ts';
import * as assurance from '../apps/mintea/lib/assuranceState.ts';
import * as native from '../apps/mintea/lib/nativeAuth.ts';
import * as signInEmail from '../apps/mintea/lib/signInEmailChange.ts';
import * as webRecovery from '../apps/mintea/lib/webSignInRecovery.ts';
import { parseAuthLink } from '../packages/core/src/domain/authLink.ts';
import { authenticatorErrorMessage, isAuthenticatorCode, readMfaStatus } from '../packages/core/src/domain/mfa.ts';
import { chunkKey } from '../packages/core/src/domain/secureChunks.ts';

const nativeStorageUrl = new URL('../apps/mintea/lib/nativeSessionStorage.ts', import.meta.url).href;
const restartedStorageUrl = nativeStorageUrl + '?restarted';
const chunksUrl = new URL('../packages/core/src/domain/secureChunks.ts', import.meta.url).href;
const plaidStorageUrl = new URL('../apps/mintea/lib/plaidWebReturn.ts', import.meta.url).href;
const hook = registerHooks({ resolve(specifier, context, nextResolve) {
  if (context.parentURL === plaidStorageUrl && ['./plaidWebCallback', './webAuthStorage'].includes(specifier)) {
    return nextResolve(specifier + '.ts', context);
  }
  return nextResolve([nativeStorageUrl, restartedStorageUrl].includes(context.parentURL) &&
    specifier === '@mintea/core' ? chunksUrl : specifier, context);
} });
const { createNativeExitWarning, createNativeSessionStorage } = await import(nativeStorageUrl);
const restartedRuntime = await import(restartedStorageUrl);
const { createPlaidWebReturn } = await import(plaidStorageUrl);
hook.deregister();

const knownSession = (id, issuedAt = 0, sessionId = `${id}-session`) => ({
  user: { id, email: `${id}@example.test` },
  access_token: `header.${Buffer.from(JSON.stringify({ sub: id, session_id: sessionId, iat: issuedAt })).toString('base64url')}.signature`,
});
const source = new URL('../apps/mintea/lib/auth.tsx', import.meta.url);
const compiled = ts.transpileModule(readFileSync(source, 'utf8'), {
  fileName: source.pathname, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
}).outputText;

const webStartupSource = new URL('../apps/mintea/lib/webAuthStartup.ts', import.meta.url);
const compiledWebStartup = ts.transpileModule(readFileSync(webStartupSource, 'utf8'), {
  fileName: webStartupSource.pathname, compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText;

function loadWebAuthStartup(browser) {
  const exports = {};
  const modules = { './authFlow': flow, './signInEmailChange': signInEmail };
  new Function('require', 'exports', 'window', compiledWebStartup)((name) => modules[name], exports, browser);
  return exports;
}

function authProvider(path, first, callback, {
  signupSession = null, afterConfirmationRequest, beforeConfirmationVerifier, beforeConfirmationSend, confirmationHttp,
  platform = 'web', flags, initialUrl = null, getInitialURL = async () => null, stored = [], tabStored = [], mfaStatus = 'ready', deferExchange, browserOrigin, siteUrl,
  revokeSession = async () => ({ error: null }), beforeStorageWrite, beforePasswordSignIn, beforePasswordRequest, passwordResult,
  beforeOAuthExchange, beforeOAuthAuthorize, afterSessionRead, afterStorageRead, nativeStorage, nativeExitWarning, locks, emailChange, mfaClient, resetRequest, beforeResetVerifier,
  resetVerifier = 'recovery-verifier', beforeResetSend, resetHttp, sharedItems, startOffline = false, initialize, getSessionResult, readAssurance, recoveryHttp, openBrowser, dismissBrowser,
  initialPlaidReturn = null, webGoogleSignIn, exchangeIsRecovery,
  familyScope = { familyInvitationsOpen: true }, // Historical invitation and callback behavior.
} = {}) {
  const key = 'sb-project-auth-token';
  const items = sharedItems ?? new Map(stored);
  const tabItems = new Map(tabStored);
  if (first) items.set(key, JSON.stringify(first));
  const listeners = new Map();
  const slots = [];
  const calls = [];
  const passwordUpdates = [];
  const passwordBearers = [];
  const authorizations = [];
  const oauthExchanges = [];
  const storedCodeExchanges = [];
  const revocations = [];
  const redirects = [];
  const browserOpen = Promise.withResolvers();
  let linkingListener;
  let cachedUrl = initialUrl;
  const origin = browserOrigin ?? (emailChange ? 'http://127.0.0.1:54624' : 'https://mintea-seven.vercel.app');
  const location = new URL(`${origin}${path}`);
  location.assign = (url) => redirects.push(url);
  const browser = {
    location,
    localStorage: {
      getItem: (item) => items.get(item) ?? null,
      setItem: (item, value) => { items.set(item, value); },
      removeItem: (item) => { items.delete(item); },
    },
    navigator: { get onLine() { return !offline; } },
    sessionStorage: {
      getItem: (item) => tabItems.get(item) ?? null,
      setItem: (item, value) => { tabItems.set(item, value); },
      removeItem: (item) => { tabItems.delete(item); },
    },
    history: { replaceState(_state, _title, url) { browser.location.href = `${origin}${url}`; } },
    addEventListener(name, listener) { listeners.set(name, listener); },
    removeEventListener(name) { listeners.delete(name); },
  };
  let plaidCallback = initialPlaidReturn;
  const plaidReturns = createPlaidWebReturn(() => browser, async (operation) => operation());
  let index = 0;
  let effects = [];
  let authEvent;
  let offline = startOffline;
  const networkListeners = new Set();
  let passwordSession;
  function store(next) { if (next) items.set(key, JSON.stringify(next)); else items.delete(key); }
  function authorize(credentials) {
    authorizations.push(credentials);
    const params = new URLSearchParams({
      provider: credentials.provider, redirect_to: credentials.options.redirectTo, code_challenge_method: 's256',
      code_challenge: 'a'.repeat(43),
    });
    return { data: { url: `https://example.test/auth/v1/authorize?${params}` }, error: null };
  }
  async function sendConfirmation(email, options, publishVerifier, signal, beforeRequest, session = null) {
    await beforeConfirmationVerifier?.();
    await publishVerifier('confirmation-verifier');
    await beforeConfirmationSend?.();
    await beforeRequest?.();
    calls.push([email, options.emailRedirectTo]);
    await afterConfirmationRequest?.(signal);
    return { error: null, data: { session } };
  }
  async function sendSdkEmail(publishVerifier, fetch, send) {
    const storageKey = randomUUID();
    const auth = new AuthClient({ url: 'https://example.test/auth/v1', storageKey, flowType: 'pkce',
      persistSession: true, autoRefreshToken: false, skipAutoInitialize: true,
      storage: { getItem: () => null, removeItem() {}, setItem: (name, value) => {
        if (name === `${storageKey}-code-verifier`) return publishVerifier(value);
      } },
      fetch });
    try { return await send(auth); }
    finally { await auth.dispose(); }
  }
  async function reportEmailThrottle(response, emailThrottle) {
    const reply = await response;
    if (reply.status === 429) emailThrottle?.onThrottle();
    return reply;
  }
  function sendSdkConfirmation(method, credentials, publishVerifier, signal, beforeRequest, emailThrottle) {
    return sendSdkEmail(publishVerifier, async (url, init) => {
      await beforeConfirmationSend?.();
      await beforeRequest();
      return reportEmailThrottle(confirmationHttp(url, init, signal), emailThrottle);
    }, (auth) => auth[method](credentials));
  }
  async function passwordResponse() {
    const session = passwordSession;
    await beforePasswordSignIn?.();
    return session ? { error: null, data: { session } }
      : { error: { message: 'Invalid login credentials' }, data: { session: null } };
  }
  const client = { auth: {
    onAuthStateChange(listener) { authEvent = listener; return { data: { subscription: { unsubscribe() {} } } }; },
    initialize: initialize ?? (async () => ({})),
    getSession: async () => {
      if (getSessionResult) return getSessionResult();
      const session = JSON.parse((nativeStorage ? await nativeStorage.getItem(key) : items.get(key)) ?? 'null');
      const read = afterSessionRead?.();
      if (read) await read;
      return { data: { session } };
    },
    exchangeCodeForSession: async (code) => {
      calls.push([code, browser.location.href]);
      if (deferExchange) await deferExchange;
      items.delete(`${key}-code-verifier`);
      if (!callback) return { error: { message: 'Expired' }, data: { session: null } };
      store(callback);
      authEvent(platform === 'web' && flow.readAuthReturn(browser.location.href).flow === 'recovery' ? 'PASSWORD_RECOVERY' : 'SIGNED_IN', callback);
      return { error: null, data: { session: callback } };
    },
    resetPasswordForEmail: async (email, options) => {
      items.set(`${key}-code-verifier`, 'recovery-verifier');
      calls.push([email, options.redirectTo]);
      return { error: null };
    },
    signInWithPassword: async () => {
      const result = await passwordResponse();
      if (result.data.session) {
        store(result.data.session);
        authEvent('SIGNED_IN', result.data.session);
      }
      return result;
    },
    updateUser: async ({ password }) => {
      beforePasswordRequest?.();
      passwordUpdates.push([JSON.parse(items.get(key)).user.id, password]);
      return { error: null };
    },
    signInWithOAuth: async () => assert.fail('Provider authorization must not write through the live client.'),
    admin: { signOut: (token, scope) => { revocations.push([token, scope]); return revokeSession(token, scope); } },
    signOut: async () => assert.fail('Sign-out must target the departing credential explicitly.'),
    startAutoRefresh: async () => {},
    stopAutoRefresh: async () => {},
    mfa: { getAuthenticatorAssuranceLevel: readAssurance ?? (async () => ({})) },
  } };
  function memo(create, deps) {
    const slot = index++;
    if (!slots[slot] || !deps.every((value, i) => Object.is(value, slots[slot].deps[i]))) slots[slot] = { deps, value: create() };
    return slots[slot].value;
  }
  async function isolatedRecovery(signal, run) {
    assert.ok(recoveryHttp, 'Unexpected recovery request');
    const auth = new AuthClient({ url: 'https://example.test/auth/v1', storageKey: randomUUID(),
      persistSession: false, autoRefreshToken: false, skipAutoInitialize: true,
      fetch: (url, init) => recoveryHttp(url, init, signal) });
    try { return await run(auth); }
    finally { await auth.dispose(); }
  }
  let exitCommits = 0;
  const modules = {
    './commitSessionExit': { commitSessionExit(commit) { exitCommits++; commit(); } },
    react: {
      createContext: () => ({ Provider: 'Provider' }), useMemo: memo, useCallback: (fn, deps) => memo(() => fn, deps),
      useRef: (current) => slots[index++] ??= { current },
      useState(initial) {
        const slot = index++;
        if (!(slot in slots)) slots[slot] = typeof initial === 'function' ? initial() : initial;
        return [slots[slot], (next) => { slots[slot] = typeof next === 'function' ? next(slots[slot]) : next; }];
      },
      useEffect(effect, deps) {
        const slot = index++;
        const previous = slots[slot];
        if (previous && deps.every((value, i) => Object.is(value, previous.deps[i]))) return;
        const next = { deps };
        slots[slot] = next;
        effects.push(() => { previous?.cleanup?.(); next.cleanup = effect(); });
      },
    },
    'react/jsx-runtime': { jsx: (_type, props) => props.value },
    'react-native': { Platform: { OS: platform }, AppState: {
      currentState: 'active', addEventListener: () => ({ remove() {} }),
    } },
    '@tanstack/react-query': { onlineManager: {
      isOnline: () => !offline,
      subscribe: (listener) => { networkListeners.add(listener); return () => { networkListeners.delete(listener); }; },
    } },
    'expo-constants': { __esModule: true, default: { expoConfig: { scheme: 'mintea', extra: { nativeSignIn: flags } } } },
    'expo-linking': {
      getLinkingURL: () => cachedUrl, getInitialURL,
      createURL: (route, { queryParams }) => `mintea://${route}?${new URLSearchParams(queryParams)}`,
      addEventListener(_event, listener) { linkingListener = listener; return { remove() {} }; },
    },
    'expo-crypto': { randomUUID, CryptoDigestAlgorithm: { SHA256: 'sha256' },
      digestStringAsync: async (algorithm, input) => createHash(algorithm).update(input).digest('hex') },
    'expo-web-browser': { dismissAuthSession: dismissBrowser, openAuthSessionAsync: (...args) => {
      assert.match(args[0], /^https:\/\/example\.test\/auth\/v1\/authorize\?/);
      assert.equal(args[1], native.NATIVE_OAUTH_CALLBACK);
      browserOpen.options = args[2];
      return openBrowser ? openBrowser() : browserOpen.promise;
    } },
    '@mintea/core': { authenticatorErrorMessage, isAuthenticatorCode, parseAuthLink, readMfaStatus: readAssurance ? readMfaStatus : async () => mfaStatus, getDeviceTimeZone: () => 'UTC' },
    './deletionReceipt': { retireOtherDeletionReceipt: async () => {} },
    './familyLaunchScope': familyScope, './authFlow': flow, './authSession': boundaries, './assuranceState': assurance, './signInEmailChange': signInEmail,
    './nativeAuth': native,
    './webAuthStartup': loadWebAuthStartup(platform === 'web' ? browser : undefined),
    './plaidWebStartup': { takeInitialPlaidWebReturn: () => {
      const next = plaidCallback;
      plaidCallback = null;
      return next;
    } },
    './plaidWebReturn': plaidReturns,
    './webSignInRecovery': webRecovery,
    './homeShortcuts': { homeShortcutInbox: { receive() {}, duringSignOut: (endSession) => endSession() } },
    './pushEnrollment': { revokeNativePushForSignOut: async () => {} },
    './sessionStorage': { nativeExitWarning, sessionStorage: nativeStorage ?? createWebAuthStorage(() => ({
      getItem: (item) => {
        const value = items.get(item) ?? null;
        afterStorageRead?.(item);
        return value;
      },
      setItem: (item, value) => { items.set(item, value); },
      removeItem: (item) => { items.delete(item); },
    }), async (write) => { await beforeStorageWrite?.(); return write(); }) },
    './supabase': {
      authSessionKey: key,
      withSignInEmailClient: emailChange?.client,
      withSignInMfaClient: mfaClient,
      sessionDataClient: (_client, accessToken) => ({ accessToken }),
      withWebOAuthClient: (verifier, run, publishVerifier, signal, beforeRequest, emailThrottle) => run({
        signInWithPassword: passwordResponse,
        signUp: (credentials) => confirmationHttp ? sendSdkConfirmation('signUp', credentials, publishVerifier, signal, beforeRequest, emailThrottle)
          : sendConfirmation(credentials.email, credentials.options, publishVerifier, signal, beforeRequest, signupSession),
        resend: (credentials) => confirmationHttp ? sendSdkConfirmation('resend', credentials, publishVerifier, signal, beforeRequest, emailThrottle)
          : sendConfirmation(credentials.email, credentials.options, publishVerifier, signal, beforeRequest),
        signInWithOAuth: async (credentials) => {
          await beforeOAuthAuthorize?.(signal);
          verifier = platform === 'web' ? randomUUID() : 'fixture-verifier';
          return authorize(credentials);
        },
        exchangeCodeForSession: async (code) => {
          const info = flow.readAuthReturn(browser.location.href);
          if (platform === 'web' && info.flow === 'oauth') {
            beforeOAuthExchange?.();
            oauthExchanges.push([code, verifier]);
          } else {
            calls.push([code, browser.location.href]);
            storedCodeExchanges.push([code, verifier]);
          }
          if (deferExchange) await deferExchange;
          const recovery = exchangeIsRecovery ?? (info.flow === 'recovery' || /\/recovery"?$/.test(verifier ?? ''));
          return callback ? { data: { session: callback, redirectType: recovery ? 'recovery' : null }, error: null }
            : { data: { session: null }, error: { message: 'Expired' } };
        },
        resetPasswordForEmail: async (email, options) => {
          if (resetHttp) return sendSdkEmail(publishVerifier, async (url, init) => {
            await beforeResetSend?.();
            await beforeRequest?.();
            return reportEmailThrottle(resetHttp(url, init, signal), emailThrottle);
          }, (auth) => auth.resetPasswordForEmail(email, options));
          await beforeResetVerifier?.();
          verifier = resetVerifier;
          await publishVerifier?.(verifier);
          await beforeRequest?.();
          calls.push([email, options.redirectTo]);
          return resetRequest ? resetRequest(signal) : { error: null };
        },
        refreshSession: (session) => isolatedRecovery(signal, (auth) => auth.refreshSession(session)),
        mfa: { getAuthenticatorAssuranceLevel: (jwt) => isolatedRecovery(signal, (auth) => auth.mfa.getAuthenticatorAssuranceLevel(jwt)) },
      }, () => verifier),
    },
  };
  const exports = {};
  new Function('require', 'exports', 'window', 'process', 'globalThis', compiled)((specifier) => {
    assert.ok(Object.hasOwn(modules, specifier), specifier);
    return modules[specifier];
  }, exports, browser, { env: {
    EXPO_PUBLIC_SUPABASE_URL: emailChange ? 'http://127.0.0.1:54624' : 'https://example.test', EXPO_PUBLIC_SUPABASE_ANON_KEY: 'fixture-public-key',
    EXPO_PUBLIC_MINTEA_LOCAL_EMAIL_CHANGE: emailChange ? 'true' : undefined,
    EXPO_PUBLIC_MINTEA_SITE_URL: siteUrl,
    EXPO_PUBLIC_MINTEA_WEB_GOOGLE_SIGN_IN: webGoogleSignIn,
  } }, {
    crypto: { randomUUID }, navigator: { locks },
    fetch: async (url, options) => {
      beforePasswordRequest?.();
      assert.equal(url, 'https://example.test/auth/v1/user');
      assert.equal(options.method, 'PUT');
      assert.equal(options.redirect, 'error');
      assert.equal(options.credentials, 'omit');
      assert.equal(options.headers.apikey, 'fixture-public-key');
      const authorization = options.headers.Authorization;
      assert.match(authorization, /^Bearer [^.]+\./);
      const id = JSON.parse(Buffer.from(authorization.split('.')[1], 'base64url')).sub;
      const body = JSON.parse(options.body);
      assert.deepEqual(Object.keys(body), ['password']);
      passwordUpdates.push([id, body.password]);
      passwordBearers.push(authorization);
      return passwordResult ? passwordResult() : Response.json({ id });
    },
  });
  return {
    calls, items, tabItems, key, store, authorizations, oauthExchanges, storedCodeExchanges, redirects, browserOpen, passwordUpdates, passwordBearers, browser, revocations,
    plaidReturns, get plaidCallback() { return plaidCallback; },
    visit(path) {
      browser.location = new URL(`${origin}${path}`);
      browser.location.assign = location.assign;
    },
    setPasswordSession(next) { passwordSession = next; },
    cacheLink(url) { cachedUrl = url; },
    link(url) { linkingListener({ url }); },
    signIn(next) { store(next); authEvent('SIGNED_IN', next); },
    receive(event, next) { store(next); authEvent(event, next); },
    notify(event, next) { authEvent(event, next); },
    disconnect() { offline = true; },
    reconnect() { offline = false; networkListeners.forEach((listener) => listener(true)); },
    storageChanged(event = {}) { listeners.get('storage')?.({ key, newValue: items.get(key) ?? null, ...event }); },
    get exitCommits() { return exitCommits; },
    navigateFragment(hash, event = 'hashchange') {
      browser.location.hash = hash;
      listeners.get(event)?.({ newURL: browser.location.href });
    },
    resumeBrowser() { listeners.get('pageshow')?.({ persisted: true }); },
    unmount() {
      for (const slot of slots) slot?.cleanup?.();
    },
    render() {
      index = 0;
      effects = [];
      const value = exports.AuthProvider({ client });
      effects.forEach((effect) => effect());
      return value;
    },
  };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

test('Web Google opt-out blocks new authorizations without changing the default or native providers', async () => {
  const disabled = authProvider('/sign-in', null, null, { webGoogleSignIn: 'false' });
  assert.deepEqual(disabled.render().providers, []);
  await assert.rejects(disabled.render().signInWithProvider('google'), /sign-in option is unavailable/);
  assert.deepEqual(disabled.authorizations, []);
  assert.deepEqual(disabled.redirects, []);

  const defaultWeb = authProvider('/sign-in', null, null);
  assert.deepEqual(defaultWeb.render().providers, ['google']);
  const native = authProvider('/sign-in', null, null, {
    platform: 'android', flags: { androidGoogle: true }, webGoogleSignIn: 'false',
  });
  assert.deepEqual(native.render().providers, ['google']);
  await tick();
});

const noSecondFactor = { data: { currentLevel: 'aal1', nextLevel: 'aal1' }, error: null };
const needsSecondFactor = { data: { currentLevel: 'aal1', nextLevel: 'aal2' }, error: null };

test('a hung assurance check after password sign-in times out closed and retries the same credential', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const first = knownSession('reader');
  const pending = Promise.withResolvers();
  const retry = Promise.withResolvers();
  const tokens = [];
  const view = authProvider('/sign-in', null, null, { readAssurance: (token) => {
    tokens.push(token);
    return tokens.length === 1 ? pending.promise : retry.promise;
  } });
  view.render();
  await tick();
  view.setPasswordSession(first);
  await view.render().signIn(first.user.email, 'A fictional password');
  assert.equal(view.render().mfaStatus, 'checking');
  assert.equal(view.render().queryViewer, null);
  t.mock.timers.tick(9_999);
  assert.equal(view.render().mfaStatus, 'checking');
  t.mock.timers.tick(1);
  const stalled = view.render();
  assert.equal(stalled.mfaStatus, 'unavailable');
  assert.equal(stalled.queryViewer, null);
  assert.equal(stalled.session.user.id, first.user.id);
  assert.deepEqual(tokens, [first.access_token]);

  stalled.recheckMfa();
  assert.equal(view.render().mfaStatus, 'checking');
  assert.deepEqual(tokens, [first.access_token, first.access_token]);
  pending.resolve(noSecondFactor);
  await tick();
  assert.equal(view.render().queryViewer, null, 'the previous attempt cannot open the household during retry');
  retry.resolve(needsSecondFactor);
  await tick();
  assert.equal(view.render().mfaStatus, 'required');
  assert.equal(view.render().queryViewer, null);
});

test('canceling a hung assurance check leaves the late result unable to open an old or replacement household', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const first = knownSession('first');
  const next = knownSession('replacement');
  const pending = Promise.withResolvers();
  const replacement = Promise.withResolvers();
  const view = authProvider('/sign-in', null, null, {
    readAssurance: (token) => token === first.access_token ? pending.promise : replacement.promise,
  });
  view.render();
  await tick();
  view.setPasswordSession(first);
  await view.render().signIn(first.user.email, 'A fictional password');
  view.render();
  t.mock.timers.tick(10_000);
  assert.equal(view.render().mfaStatus, 'unavailable');
  view.disconnect();
  await view.render().signOut();
  assert.equal(view.render().session, null);
  assert.equal(view.items.has(view.key), false);
  assert.deepEqual(view.revocations, []);
  view.reconnect();
  view.signIn(next);
  assert.equal(view.render().mfaStatus, 'checking');
  pending.resolve(noSecondFactor);
  await tick();
  assert.equal(view.render().session.user.id, next.user.id);
  assert.equal(view.render().queryViewer, null);
  replacement.resolve(noSecondFactor);
  await tick();
  assert.equal(view.render().queryViewer, next.user.id);
});

test('a failed exit during assurance never publishes the late result, and retry can finish locally', async () => {
  for (const platform of ['web', 'ios', 'android']) {
    const original = knownSession('first');
    const assurance = Promise.withResolvers();
    const storage = Promise.withResolvers();
    let stall = false;
    let reads = 0;
    const view = authProvider('/sign-in', original, null, {
      platform,
      readAssurance() { reads++; return assurance.promise; },
      beforeStorageWrite() { if (stall) return storage.promise; },
    });
    view.render();
    await tick();
    const checking = view.render();
    assert.equal(checking.mfaStatus, 'checking');
    stall = true;
    const exit = assert.rejects(checking.signOut(), /sign-in storage/);
    assurance.resolve(noSecondFactor);
    await tick();
    const pending = view.render();
    assert.equal(pending.verificationExit, 'pending', platform);
    assert.equal(pending.isSigningOut, true);
    assert.equal(pending.queryViewer, null);
    assert.equal('resumeVerification' in pending, false);
    storage.reject(new Error('locked'));
    await exit;
    const failed = view.render();
    assert.equal(failed.isSigningOut, false);
    assert.equal(failed.verificationExit, 'failed');
    assert.equal(failed.mfaStatus, 'checking');
    assert.equal(failed.retainingSession, false);
    assert.equal(failed.queryViewer, null);
    assert.deepEqual(view.revocations, []);
    view.receive('TOKEN_REFRESHED', knownSession('first', 2));
    view.render();
    await tick();
    assert.equal(view.render().verificationExit, 'failed');
    assert.equal(view.render().queryViewer, null);
    assert.equal(reads, 1);
    stall = false;
    view.disconnect();
    await view.render().signOut();
    assert.equal(view.render().session, null);
    assert.equal(view.render().verificationExit, null);
    assert.equal(view.items.has(view.key), false);
  }
});

test('a failed security-check exit cannot restore access from the old credential', async () => {
  const initial = Promise.withResolvers();
  let reads = 0;
  let locked = false;
  const view = authProvider('/verify-mfa', knownSession('first'), null, {
    readAssurance: () => { reads++; return initial.promise; },
    beforeStorageWrite() { if (locked) throw new Error('locked'); },
  });
  view.render();
  await tick();
  const checking = view.render();
  locked = true;
  await assert.rejects(checking.switchFamilyAccount({ token: 'a'.repeat(64), pasted: true, from: null }, () => true), /sign-in storage/);
  const failed = view.render();
  assert.equal(failed.verificationExit, 'failed');
  assert.equal(failed.authTask.signInStatus(), null);
  initial.resolve(noSecondFactor);
  await tick();
  assert.equal(view.render().queryViewer, null);
  assert.equal('resumeVerification' in failed, false);
  failed.recheckMfa();
  await tick();
  assert.equal(view.render().queryViewer, null);
  assert.equal(view.render().verificationExit, 'failed');
  assert.equal(reads, 1);
  locked = false;
  await failed.signOut();
  assert.equal(view.render().session, null);
});

test('a failed browser exit covers active, restored and new tabs for the same login only', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const status of ['signed-out', 'switch-account']) {
    const sharedItems = new Map();
    const login = randomUUID();
    const original = knownSession('first', 1, login);
    const first = authProvider('/settings', original, null, {
      sharedItems, beforeStorageWrite() { throw new Error('locked'); },
    });
    const sibling = authProvider('/dashboard', original, null, { sharedItems });
    const suspended = authProvider('/dashboard', original, null, { sharedItems });
    for (const tab of [first, sibling, suspended]) {
      tab.render();
      await tick();
      tab.render();
      await tick();
      assert.equal(tab.render().queryViewer, 'first');
    }
    const state = first.render();
    assert.equal(state.isCurrentSession(), true);
    const previousFile = sibling.render().isCurrentSession;
    assert.ok(previousFile());
    await assert.rejects(state.authTask.endSession(status, state.signOut), /sign-in storage/);
    assert.equal(previousFile(), false);
    const marker = boundaries.browserExitWarning(first.browser, first.key, login);
    assert.equal(sharedItems.get(marker.key), status);
    await assert.rejects(sibling.render().client.accessToken(), /session changed/);
    sibling.storageChanged({ key: marker.key });
    suspended.resumeBrowser();
    const fresh = authProvider('/dashboard', null, null, { sharedItems });
    fresh.render();
    await tick();
    for (const tab of [first, sibling, suspended, fresh]) {
      const current = tab.render();
      assert.equal(current.verificationExit, 'failed');
      assert.equal(current.queryViewer, null);
      assert.equal(current.retryingAccountSwitch, status === 'switch-account');
      assert.equal('resumeVerification' in current, false);
    }
    const replacement = authProvider('/dashboard', knownSession('first', 2, randomUUID()), null, { sharedItems });
    replacement.render();
    await tick();
    replacement.storageChanged({ key: marker.key });
    replacement.render();
    await tick();
    assert.equal(replacement.render().queryViewer, 'first');
    assert.ok(replacement.render().isCurrentSession());
    assert.equal(previousFile(), false);
    assert.equal(replacement.render().verificationExit, null);
    // The stale previous warning cannot authorize deletion of the newer login.
    await assert.rejects(fresh.render().signOut(), /session changed/);
    assert.equal(JSON.parse(sharedItems.get(fresh.key)).access_token, replacement.render().session.access_token);
    assert.equal(fresh.render().queryViewer, null);
    // Run each tab's deferred storage check before the next fixture can
    // arm its own document-wide recovery after sign-out.
    t.mock.timers.tick(150);
    await tick();
    assert.equal(replacement.render().queryViewer, 'first');
    assert.equal(replacement.render().isCurrentSession(), true);
  }
});

test('an interrupted switch can be completed in another tab without a usable tab storage area', async () => {
  const sharedItems = new Map();
  const login = randomUUID();
  const first = authProvider('/settings', knownSession('first', 1, login), null, {
    sharedItems, beforeStorageWrite() { throw new Error('locked'); },
  });
  Object.defineProperty(first.browser, 'sessionStorage', { get() { throw new Error('denied'); } });
  first.render();
  await tick();
  first.render();
  await tick();
  const current = first.render();
  await assert.rejects(current.authTask.endSession('switch-account', current.signOut), /sign-in storage/);
  const next = authProvider('/settings', null, null, { sharedItems });
  Object.defineProperty(next.browser, 'sessionStorage', { get() { throw new Error('denied'); } });
  next.render();
  await tick();
  const retry = next.render();
  assert.equal(retry.retryingAccountSwitch, true);
  assert.equal(retry.queryViewer, null);
  await retry.authTask.endSession('switch-account', retry.signOut);
  assert.equal(next.render().authTask.signInStatus(), 'switch-account');
  assert.equal(sharedItems.has(next.key), false);
  assert.equal(boundaries.browserExitWarning(next.browser, next.key, login).read(), null);
  assert.equal(next.render().session, null);
});

test('a blocked sign-out and its late failure cannot pause a replacement session', async () => {
  const storage = Promise.withResolvers();
  const first = knownSession('reader');
  const replacement = knownSession('reader', 2, 'another-sign-in');
  const initial = Promise.withResolvers();
  let stall = false;
  const view = authProvider('/sign-in', first, null, {
    readAssurance: async (token) => token === first.access_token ? initial.promise : noSecondFactor,
    beforeStorageWrite() { if (stall) return storage.promise; },
  });
  view.render();
  await tick();
  const checking = view.render();
  stall = true;
  const failed = assert.rejects(checking.signOut(), /session changed/);
  assert.equal(view.render().verificationExit, 'pending');
  view.signIn(replacement);
  assert.equal(view.render().verificationExit, null);
  await tick();
  assert.equal(view.render().queryViewer, 'reader');
  initial.resolve(needsSecondFactor);
  storage.resolve();
  await failed;
  await tick();
  assert.equal(view.render().session.access_token, replacement.access_token);
  assert.equal(view.render().queryViewer, 'reader');
  assert.equal(view.render().verificationExit, null);
});

test('a reload during a blocked exit keeps this tab private without pausing another login', async () => {
  for (const initial of [true, false]) {
    const original = knownSession('first', 1, randomUUID());
    const storage = Promise.withResolvers();
    let locked = false;
    const assurance = Promise.withResolvers();
    const view = authProvider('/sign-in', original, null, {
      readAssurance: () => assurance.promise,
      beforeStorageWrite() { if (locked) return storage.promise; },
    });
    view.render();
    await tick();
    view.render();
    if (!initial) {
      assurance.resolve(noSecondFactor);
      await tick();
      assert.equal(view.render().queryViewer, 'first');
    }
    locked = true;
    const current = view.render();
    const exit = assert.rejects(current.signOut(), /sign-in storage/);
    const key = view.key + '-interrupted-exit';
    assert.equal(view.items.has(key), false);
    assert.equal(view.tabItems.get(key), boundaries.localSessionId(original));
    assert.doesNotMatch(view.tabItems.get(key), /first|@|header|signature/);
    const during = new Map(view.tabItems);
    storage.reject(new Error('busy'));
    await exit;
    assert.equal(view.tabItems.get(key), during.get(key));
    const interrupted = view.render();
    assert.equal(interrupted.verificationExit, 'failed');
    assert.equal(interrupted.queryViewer, null);
    assert.equal(interrupted.mfaStatus, 'checking');
    assert.equal(interrupted.retainingSession, false);
    interrupted.dismissExitWarning();
    assert.equal(view.tabItems.get(key), during.get(key));
    const newer = knownSession('first', 2, boundaries.localSessionId(original));
    let checks = 0;
    const reloaded = authProvider('/dashboard', newer, null, {
      tabStored: during, readAssurance: async () => { checks++; return noSecondFactor; },
    });
    reloaded.render();
    await tick();
    const warning = reloaded.render();
    assert.equal(warning.verificationExit, 'failed');
    assert.equal(warning.queryViewer, null);
    assert.equal(checks, 0);
    warning.dismissExitWarning();
    assert.ok(reloaded.tabItems.has(key));
    assert.equal('resumeVerification' in warning, false);
    await warning.signOut();
    assert.equal(reloaded.render().session, null);
    assert.equal(reloaded.tabItems.has(key), false);
    await tick();
    assert.equal(checks, 0);
    assert.equal(reloaded.render().queryViewer, null);

    const replacement = authProvider('/dashboard', knownSession('first', 3, randomUUID()), null, { tabStored: during });
    replacement.render();
    await tick();
    assert.equal(replacement.render().verificationExit, null);
    assert.equal(replacement.tabItems.has(key), false);
    await tick();
    assert.equal(replacement.render().queryViewer, 'first');
    await tick();
    assert.equal(view.render().queryViewer, null);
    assert.equal(view.tabItems.get(key), during.get(key));
  }
});

test('a tab keeps the interrupted switch destination for its original login', async () => {
  const original = knownSession('first', 1, randomUUID());
  const id = boundaries.localSessionId(original);
  const view = authProvider('/settings', original, null, {
    beforeStorageWrite() { throw new Error('busy'); },
  });
  view.render();
  await tick();
  view.render();
  await tick();
  const current = view.render();
  await assert.rejects(current.authTask.endSession('switch-account', current.signOut), /sign-in storage/);
  const key = view.key + '-interrupted-exit';
  const destination = key + '-switch';
  assert.equal(view.tabItems.get(key), id);
  assert.equal(view.tabItems.get(destination), id);
  assert.equal(view.items.has(destination), false);
  assert.equal(view.render().queryViewer, null);
  assert.equal(view.render().retryingAccountSwitch, true);
  assert.equal(current.authTask.signInStatus(), null);
  assert.equal(current.authTask.switchingAccount(), false);

  for (const [login, warning, switching] of [
    [id, id, true], [id, randomUUID(), false], [randomUUID(), id, false],
  ]) {
    const restored = authProvider('/dashboard', knownSession('first', 2, login), null, {
      tabStored: [[key, id], [destination, warning]],
    });
    restored.render();
    await tick();
    const restoredAuth = restored.render();
    assert.equal(restoredAuth.retryingAccountSwitch, switching);
    if (login !== id) {
      assert.equal(restoredAuth.verificationExit, null);
      assert.equal(restored.tabItems.has(destination), false);
      continue;
    }
    assert.equal(restoredAuth.verificationExit, 'failed');
    assert.equal(restoredAuth.queryViewer, null);
    if (switching) {
      await restoredAuth.authTask.endSession('switch-account', restoredAuth.signOut);
      assert.equal(restored.render().authTask.signInStatus(), 'switch-account');
      assert.equal(restored.tabItems.has(destination), false);
      assert.equal(restored.tabItems.has(key), false);
    }
  }

  const denied = authProvider('/dashboard', original, null, { tabStored: view.tabItems });
  const read = denied.browser.sessionStorage.getItem;
  denied.browser.sessionStorage.getItem = (name) => {
    if (name === destination) throw new Error('Storage unavailable');
    return read(name);
  };
  denied.render();
  await tick();
  assert.equal(denied.render().verificationExit, 'failed');
  assert.equal(denied.render().retryingAccountSwitch, false);
  assert.equal(denied.render().queryViewer, null);
  assert.equal('resumeVerification' in view.render(), false);
  assert.equal(view.render().retryingAccountSwitch, true);
  assert.equal(view.tabItems.get(destination), id);
});

test('an interrupted Profile retry cannot remove a different stored login for the same email', async () => {
  const view = authProvider('/settings', knownSession('reader', 1, randomUUID()), null, {
    beforeStorageWrite() { throw new Error('busy'); },
  });
  view.render();
  await tick();
  view.render();
  await tick();
  assert.equal(view.render().queryViewer, 'reader');
  await assert.rejects(view.render().signOut(), /sign-in storage/);
  const paused = view.render();
  assert.equal(paused.verificationExit, 'failed');
  const replacement = knownSession('reader', 2, randomUUID());
  view.items.set(view.key, JSON.stringify(replacement));
  assert.equal('resumeVerification' in paused, false);
  await assert.rejects(paused.signOut(), /sign-in storage/);
  assert.equal(view.render().queryViewer, null);
  assert.equal(view.render().verificationExit, 'failed');
  assert.equal(view.items.get(view.key), JSON.stringify(replacement));
});

test('when neither warning can persist, a confirmed exit still retires in-flight and queued financial reads', async () => {
  for (const status of ['signed-out', 'switch-account']) {
    const original = knownSession('reader', 1, randomUUID());
    const removal = Promise.withResolvers();
    const read = Promise.withResolvers();
    let holdRead = false;
    let blocked = false;
    const view = authProvider('/settings', original, null, {
      afterSessionRead() { if (holdRead) return read.promise; },
      async beforeStorageWrite() {
        if (blocked) { await removal.promise; throw new Error('storage busy'); }
      },
    });
    view.render();
    await tick();
    view.render();
    await tick();
    const active = view.render();
    assert.equal(active.queryViewer, 'reader');
    assert.equal(await active.client.accessToken(), original.access_token);
    const noSpace = () => { throw new Error('Storage full'); };
    view.browser.localStorage.setItem = noSpace;
    view.browser.sessionStorage.setItem = noSpace;
    holdRead = true;
    const underway = active.client.accessToken();
    await tick();
    holdRead = false;
    blocked = true;
    const exit = assert.rejects(active.authTask.endSession(status, active.signOut), /sign-in storage/);
    await tick();
    read.resolve();
    await assert.rejects(underway, /session changed/);
    await assert.rejects(active.client.accessToken(), /session changed/);
    removal.resolve();
    await exit;
    assert.equal(active.isCurrentSession(), false);
    await assert.rejects(active.client.accessToken(), /session changed/);
    const failed = view.render();
    assert.equal(failed.verificationExit, 'failed');
    assert.equal(failed.queryViewer, null);
    assert.equal(failed.retryingAccountSwitch, status === 'switch-account');
    assert.equal('resumeVerification' in failed, false);
    await assert.rejects(failed.client.accessToken(), /session changed/);
    blocked = false;
    await failed.authTask.endSession(status, failed.signOut);
    assert.equal(view.render().session, null);
  }
});

test('denied tab storage still keeps the interrupted verification private in memory and permits retry', async () => {
  let locked = false;
  const view = authProvider('/sign-in', knownSession('reader'), null, {
    beforeStorageWrite() { if (locked) throw new Error('busy'); },
  });
  Object.defineProperty(view.browser, 'sessionStorage', { get() { throw new Error('Blocked'); } });
  view.render();
  await tick();
  locked = true;
  await assert.rejects(view.render().signOut(), /sign-in storage/);
  const failed = view.render();
  assert.equal(failed.queryViewer, null);
  assert.equal(failed.verificationExit, 'failed');
  locked = false;
  await failed.signOut();
  assert.equal(view.render().session, null);
});

test('an initial SDK notification cannot replace the authoritative session read', async () => {
  for (const platform of ['web', 'ios', 'android']) {
    const current = knownSession('current');
    const view = authProvider('/settings', current, null, { platform });
    view.render();
    view.notify('INITIAL_SESSION', null);
    await tick();
    assert.equal(view.render().session?.user.id, 'current', platform);
    view.notify('INITIAL_SESSION', knownSession('previous'));
    await tick();
    assert.equal(view.render().session?.user.id, 'current', platform);
  }
});

test('another tab can replace a session while this tab reads its recovery marker', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const next = knownSession('replacement');
  const view = authProvider('/settings', knownSession('previous'), null, {
    afterStorageRead(key) {
      if (key === 'mintea.auth-recovery') view.store(next);
    },
  });
  view.render();
  await tick();
  assert.notEqual(view.render().session?.user.id, 'previous');
  t.mock.timers.tick(150);
  await tick();
  assert.equal(view.render().session?.user.id, 'replacement');
});

test('a rejected refresh during startup cannot hide the saved replacement login or its recovery guard', async () => {
  for (const platform of ['web', 'ios', 'android']) {
    for (const recovering of [false, true]) {
      const next = knownSession('replacement');
      const view = authProvider('/settings', next, null, { platform });
      if (recovering) view.items.set('mintea.auth-recovery', JSON.stringify({
        userId: 'replacement', sessionId: 'replacement-session', expiresAt: Date.now() + 30_000,
      }));
      assert.equal(view.render().isLoading, true);
      // The SDK emits the old login's exit even when the storage adapter
      // preserved the new credential. Its initial session resolves next.
      view.notify('SIGNED_OUT', null);
      view.notify('INITIAL_SESSION', next);
      await tick();
      const restored = view.render();
      assert.equal(restored.isLoading, false);
      assert.equal(restored.session?.user.id, 'replacement', platform);
      assert.equal(restored.isRecoveringPassword, recovering, platform);
      if (recovering) {
        assert.equal(restored.queryViewer, null);
        await assert.rejects(restored.client.accessToken(), /session changed/);
      } else assert.equal(await restored.client.accessToken(), next.access_token);
    }
  }
});

test('a genuine sign-out during the initial SDK read wins over its stale result', async () => {
  for (const platform of ['web', 'ios', 'android']) {
    let firstRead = true;
    const view = authProvider('/settings', knownSession('previous'), null, {
      platform,
      afterSessionRead() {
        if (!firstRead) return;
        firstRead = false;
        view.receive('SIGNED_OUT', null);
      },
    });
    view.render();
    await tick();
    const restored = view.render();
    assert.equal(restored.isLoading, false);
    assert.equal(restored.session, null, platform);
    assert.equal(restored.queryViewer, null);
    assert.equal(await restored.client.accessToken(), null);
  }
});

test('a stale SDK sign-out after failed refresh cannot evict the replacement reader', async () => {
  for (const platform of ['web', 'ios', 'android']) {
    const view = authProvider('/settings', knownSession('first'), null, { platform });
    view.render();
    await tick();
    const next = knownSession('replacement');
    view.signIn(next);
    await tick();
    const current = view.render();
    view.notify('SIGNED_OUT', null);
    await tick();
    assert.equal(view.render().session?.user.id, 'replacement', platform);
    assert.equal(view.render().sessionScope, current.sessionScope, platform);
  }
});

test('an unreadable shared login covers a returning tab until it can recheck the current reader', async () => {
  for (const signal of ['storage', 'pageshow']) {
    for (const next of [knownSession('first'), knownSession('replacement'), null]) {
      let unavailable = false;
      const first = knownSession('first');
      const view = authProvider('/dashboard', first, null, {
        afterStorageRead(item) {
          if (unavailable && item === 'sb-project-auth-token') throw new Error('Site data blocked');
        },
      });
      view.render();
      await tick();
      view.render();
      await tick();
      const prior = view.render();
      assert.equal(prior.queryViewer, first.user.id);
      unavailable = true;
      view.store(next);
      if (signal === 'storage') view.storageChanged();
      else view.resumeBrowser();
      const paused = view.render();
      assert.equal(view.exitCommits, 1);
      assert.equal(paused.queryViewer, null);
      assert.equal(paused.session, null);
      assert.equal(paused.signInRestore?.canForget, false);
      await assert.rejects(prior.client.accessToken(), /session changed/);
      await assert.rejects(paused.signInRestore.retry());
      assert.equal(view.render().queryViewer, null);
      unavailable = false;
      await paused.signInRestore.retry();
      const restored = view.render();
      assert.equal(restored.signInRestore, null);
      assert.equal(restored.session?.user.id, next?.user.id);
      assert.notEqual(restored.sessionScope, prior.sessionScope);
      await tick();
      assert.equal(view.render().queryViewer, next?.user.id ?? null);
      assert.deepEqual(view.revocations, []);
    }
  }
});

test('browser storage changes and restored tabs immediately retire an account replaced in shared storage', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const first = knownSession('first');
  const cases = [
    { next: knownSession('another-reader'), replacement: true, event: 'storage' },
    { next: knownSession('another-reader'), replacement: true, event: 'delayed-removal' },
    { next: knownSession('another-reader'), replacement: true, event: 'pageshow' },
    { next: knownSession('first', 1, 'another-session'), replacement: true, event: 'storage' },
    { next: knownSession('first', 1), replacement: false, event: 'pageshow' },
  ];
  for (const { next, replacement, event } of cases) {
    const reading = Promise.withResolvers();
    const resume = Promise.withResolvers();
    let wait = false;
    const view = authProvider('/dashboard', first, null, {
      afterSessionRead() {
        if (!wait) return;
        reading.resolve();
        return resume.promise;
      },
    });
    view.render();
    await tick();
    view.render();
    await tick();
    const old = view.render();
    assert.equal(old.queryViewer, first.user.id);

    wait = true;
    view.store(next);
    // An earlier removal can arrive after the next credential was written.
    if (event === 'pageshow') view.resumeBrowser();
    else view.storageChanged(event === 'delayed-removal' ? { newValue: null } : {});
    assert.equal(view.exitCommits, replacement ? 1 : 0, event);
    const beforeTimer = view.render();
    assert.equal(beforeTimer.session?.access_token, replacement ? undefined : first.access_token, event);
    assert.equal(beforeTimer.queryViewer, replacement ? null : first.user.id, event);
    if (replacement) await assert.rejects(old.client.accessToken(), /session changed/);
    t.mock.timers.tick(150);
    await reading.promise;
    const whileReading = view.render();
    assert.equal(whileReading.session?.access_token, replacement ? undefined : first.access_token);
    assert.equal(whileReading.queryViewer, replacement ? null : first.user.id);
    if (replacement) await assert.rejects(old.client.accessToken(), /session changed/);

    // A stale notification from the departing session cannot open it again.
    if (replacement) {
      view.notify('TOKEN_REFRESHED', knownSession('first', 2));
      assert.equal(view.render().session, null);
    }
    resume.resolve();
    await tick();
    assert.equal(view.render().session?.access_token, next.access_token);
  }
});

test('bank OAuth survives a refresh of its login and retires on a sibling-tab account switch', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const browserOrigin = 'https://bank.example.test';
  const received = `${browserOrigin}/link/oauth?oauth_state_id=fixture`;
  const session = knownSession('reader');
  const scope = { userId: 'reader', householdId: 'household', sessionId: 'reader-session', origin: browserOrigin };
  const link = { token: 'link-sandbox-original', expiration: new Date(Date.now() + 60_000).toISOString() };
  const original = authProvider('/link/oauth', session, null, { browserOrigin, initialPlaidReturn: received });
  original.render();
  await tick();
  original.render();
  await tick();
  assert.equal(original.render().queryViewer, 'reader');
  await original.plaidReturns.savePlaidWebAttempt(scope, link);

  original.receive('TOKEN_REFRESHED', knownSession('reader', 1));
  await tick();
  assert.equal(original.plaidCallback, received);
  assert.equal(original.tabItems.has('mintea.plaid-web:return:v1'), true);

  const replacement = knownSession('reader', 2, 'different-login');
  const otherTab = authProvider('/dashboard', replacement, null, { browserOrigin, sharedItems: original.items });
  otherTab.render();
  await tick();
  const nextScope = { ...scope, sessionId: 'different-login' };
  const { id } = await otherTab.plaidReturns.savePlaidWebAttempt(nextScope, { ...link, token: 'link-sandbox-replacement' });
  original.storageChanged();
  await tick();
  assert.equal(original.render().queryViewer, null);
  assert.equal(original.plaidCallback, null);
  assert.equal(original.tabItems.has('mintea.plaid-web:return:v1'), false);
  assert.equal(original.items.get('mintea.plaid-web:active:v1'), id);
  assert.equal((await otherTab.plaidReturns.claimPlaidWebAttempt(nextScope))?.token, 'link-sandbox-replacement');
  t.mock.timers.tick(150);
  await tick();
});

test('password recovery and explicit sign-out clear an unconsumed bank OAuth return', async () => {
  for (const action of ['PASSWORD_RECOVERY', 'sign-out']) {
    const browserOrigin = 'https://bank.example.test';
    const reader = knownSession('reader');
    const view = authProvider('/link/oauth', reader, null, {
      browserOrigin, initialPlaidReturn: `${browserOrigin}/link/oauth?oauth_state_id=fixture`,
    });
    view.render();
    await tick();
    await view.plaidReturns.savePlaidWebAttempt({
      userId: 'reader', householdId: 'household', sessionId: 'reader-session', origin: browserOrigin,
    }, { token: 'link-sandbox-fixture', expiration: new Date(Date.now() + 60_000).toISOString() });
    if (action === 'sign-out') await view.render().signOut();
    else view.receive(action, reader);
    await tick();
    assert.equal(view.plaidCallback, null, action);
    assert.equal(view.tabItems.has('mintea.plaid-web:return:v1'), false, action);
    assert.equal(view.items.has('mintea.plaid-web:active:v1'), false, action);
  }
});

test('a late email check cannot overwrite a newer confirmed address on the same token', async () => {
  const first = knownSession('first');
  Object.assign(first.user, { email_confirmed_at: '2026-12-22T00:00:00Z', app_metadata: { providers: ['email'] } });
  const confirmed = { ...first.user, email: 'confirmed@example.test', email_confirmed_at: '2026-12-23T00:00:00Z' };
  const started = Promise.withResolvers();
  const delayed = Promise.withResolvers();
  let count = 0;
  const view = authProvider('/settings', first, null, {
    emailChange: { client: async (_session, stillCurrent, run) => run({
      getUser: async () => {
        if (count++ > 0) return { data: { user: confirmed } };
        started.resolve(stillCurrent);
        return delayed.promise;
      },
    }) },
  });
  view.render();
  await tick();
  view.render();
  await tick();
  const older = assert.rejects(view.render().checkSignInEmail(), /session changed/);
  const canSend = await started.promise;
  assert.equal(await canSend(), true);
  assert.deepEqual(await view.render().checkSignInEmail(), { email: confirmed.email, pendingEmail: null });
  delayed.resolve({ data: { user: first.user } });
  await older;
  assert.equal(await canSend(), false);
  assert.equal(view.render().session.user.email, confirmed.email);
  assert.equal(JSON.parse(view.items.get(view.key)).user.email, confirmed.email);
});

test('a delayed web notification uses the address confirmed in shared storage for that token', async () => {
  const first = knownSession('first');
  const view = authProvider('/settings', first);
  view.render();
  await tick();
  const confirmed = { ...first.user, email: 'confirmed@example.test', email_confirmed_at: '2026-12-23T00:00:00Z' };
  view.receive('USER_UPDATED', { ...first, user: confirmed });
  assert.equal(view.render().session.user.email, confirmed.email);
  view.notify('SIGNED_IN', first);
  assert.equal(view.render().session.user.email, confirmed.email);
  assert.equal(view.render().session.user.email_confirmed_at, confirmed.email_confirmed_at);
});

test('a stale email change cannot update a replacement session or remove its callback verifier', async () => {
  const first = knownSession('first');
  Object.assign(first.user, { email_confirmed_at: '2026-12-23T00:00:00Z', app_metadata: { providers: ['email'] } });
  const replacement = knownSession('next');
  const requestStarted = Promise.withResolvers();
  const response = Promise.withResolvers();
  const view = authProvider('/settings', first, null, {
    emailChange: { client: async (session, stillCurrent, run) => {
      assert.equal(session.access_token, first.access_token);
      assert.equal(await stillCurrent(), true);
      return run({
        getUser: async () => ({ data: { user: first.user } }),
        updateUser: async ({ email }, options) => {
          assert.equal(email, 'new@example.test');
          assert.equal(options.emailRedirectTo, 'http://127.0.0.1:54624/auth/email-change');
          assert.equal(await stillCurrent(), true);
          requestStarted.resolve();
          return response.promise;
        },
      });
    } },
  });
  view.render();
  await tick();
  view.render();
  await tick();
  assert.equal(view.render().canChangeSignInEmail, true);
  await assert.rejects(view.render().requestSignInEmailChange('new@example.test', {
    email: first.user.email, pendingEmail: 'older@example.test',
  }), /details changed/);
  const result = assert.rejects(view.render().requestSignInEmailChange('new@example.test', {
    email: first.user.email, pendingEmail: null,
  }), /session changed/);
  await requestStarted.promise;
  view.signIn(replacement);
  view.items.set(`${view.key}-code-verifier`, 'replacement verifier');
  response.resolve({ data: { user: { ...first.user, new_email: 'new@example.test' } } });
  await result;
  assert.equal(view.render().session.user.id, 'next');
  assert.equal(view.items.get(`${view.key}-code-verifier`), 'replacement verifier');
});

test('email-change throttles distinguish retries from a lost reply through the isolated SDK', async () => {
  const path = new URL('../apps/mintea/lib/supabase.ts', import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(path, 'utf8'), {
    fileName: path.pathname, compilerOptions: { module: ts.ModuleKind.CommonJS },
  });
  const modules = {
    'react-native-url-polyfill/auto': {}, 'react-native': { Platform: { OS: 'web' } },
    'expo-crypto': { randomUUID }, '@mintea/core': { createMinteaClient: () => ({}) },
    '@supabase/supabase-js': { AuthClient },
    './sessionStorage': { authSessionKey: 'fixture', sdkSessionStorage: {} }, './nativeAuth': {},
  };
  const cases = [
    { label: 'bare 429', status: 429, bare: true },
    { label: 'JSON 429', status: 429 },
    { label: 'documented limit code', status: 422, code: 'over_email_send_rate_limit' },
    { label: 'lost reply after acceptance', status: 502, accepted: true },
    { label: '429 on the status read', status: 429, statusOnly: true },
  ];
  for (const { label, status, bare, code, accepted, statusOnly } of cases) {
    const first = { ...knownSession('reader'), expires_at: Math.floor(Date.now() / 1000) + 3600,
      refresh_token: 'fictional-email-refresh' };
    Object.assign(first.user, {
      email_confirmed_at: '2026-12-23T00:00:00Z', app_metadata: { providers: ['email'] },
    });
    const earlier = 'pending@example.test';
    const next = 'next@example.test';
    let pending = earlier;
    let reads = 0;
    let writes = 0;
    const origin = 'http://127.0.0.1:54624';
    const exports = {};
    new Function('require', 'exports', 'globalThis', 'process', outputText)(
      name => modules[name], exports, { async fetch(input, options) {
        const endpoint = new URL(input);
        assert.equal(endpoint.origin + endpoint.pathname, origin + '/auth/v1/user');
        assert.equal(new Headers(options.headers).get('Authorization'), 'Bearer ' + first.access_token);
        if (options.method === 'GET') {
          if (++reads === 1 && statusOnly) return new Response('Fictional upstream limit', { status });
          return Response.json({ ...first.user, new_email: pending });
        }
        assert.equal(options.method, 'PUT');
        assert.equal(endpoint.searchParams.get('redirect_to'), origin + '/auth/email-change');
        assert.equal(JSON.parse(options.body).email, next);
        writes++;
        if (accepted) pending = next;
        if (bare || accepted) return new Response('Private fixture provider reply ' + next, { status });
        return Response.json({ code, message: 'Private fixture provider reply ' + next }, {
          status, headers: { 'X-Supabase-Api-Version': '2024-01-01' },
        });
      } }, { env: { EXPO_PUBLIC_SUPABASE_URL: origin, EXPO_PUBLIC_SUPABASE_ANON_KEY: 'fixture' } },
    );
    const view = authProvider('/settings', first, null, { emailChange: { client: exports.withSignInEmailClient } });
    view.render();
    await tick();
    view.render();
    await tick();
    const account = view.render();
    assert.equal(account.canChangeSignInEmail, true, label);
    const verifier = view.key + '-code-verifier';
    view.items.set(verifier, 'original verifier');
    await assert.rejects(account.requestSignInEmailChange(next, { email: first.user.email, pendingEmail: earlier }), error => {
      if (statusOnly) {
        assert.match(error.message, /Could not check your sign-in email/, label);
      } else {
        assert.match(error.message, accepted ? /Couldn’t confirm your email change request/ : /Too many email change requests/, label);
        assert.match(error.message, /Check both inboxes and spam/i, label);
        assert.match(error.message, /Check email status/, label);
        if (!accepted) assert.match(error.message, /wait before requesting them/i, label);
      }
      assert.doesNotMatch(error.message, /fixture provider|next@example\.test|\b429\b/, label);
      return true;
    });
    assert.equal(writes, statusOnly ? 0 : 1, label);
    assert.equal(reads, 1, label);
    assert.deepEqual(await view.render().checkSignInEmail(), { email: first.user.email, pendingEmail: pending }, label);
    assert.equal(pending, accepted ? next : earlier, label);
    assert.equal(writes, statusOnly ? 0 : 1, label);
    assert.equal(view.items.get(view.key), JSON.stringify(first), label);
    assert.equal(view.items.get(verifier), 'original verifier', label);
  }
});

test('a delayed SDK sign-out cannot eject a replacement login in the same browser', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const replacement = knownSession('replacement');
  const view = authProvider('/settings', knownSession('first'));
  view.render();
  await tick();

  // A storage event can report the old session's removal before the SDK
  // broadcasts that same sign-out. The reader can sign in again meanwhile.
  view.store(null);
  view.storageChanged();
  const signedOut = view.render();
  assert.equal(signedOut.session, null);
  assert.equal(signedOut.queryViewer, null);
  view.storageChanged();
  view.notify('SIGNED_OUT', null);
  t.mock.timers.tick(150);
  await tick();
  assert.equal(view.render().sessionScope, signedOut.sessionScope);
  view.setPasswordSession(replacement);
  await view.render().signIn(replacement.user.email, 'fixture-password');
  view.render();
  await tick();
  assert.equal(view.render().queryViewer, 'replacement');

  view.storageChanged({ newValue: null });
  assert.equal(view.render().queryViewer, 'replacement');
  t.mock.timers.tick(150);
  view.notify('SIGNED_OUT', null);
  await tick();
  assert.equal(view.render().session?.access_token, replacement.access_token);
  assert.equal(view.render().queryViewer, 'replacement');
  assert.equal(JSON.parse(view.items.get(view.key)).access_token, replacement.access_token);
});

test('a delayed email update from a replaced login cannot restore the previous browser reader', async () => {
  const first = knownSession('first');
  const replacement = knownSession('replacement');
  const view = authProvider('/settings', first);
  view.render();
  await tick();
  // BroadcastChannel can deliver the sign-in before browser storage reconciliation.
  view.receive('SIGNED_IN', replacement);
  view.render();
  await tick();
  assert.equal(view.render().queryViewer, 'replacement');

  view.notify('USER_UPDATED', { ...first, user: { ...first.user, email: 'old-account@example.test' } });
  await tick();
  assert.equal(view.render().session?.user.id, 'replacement');
  assert.equal(view.render().queryViewer, 'replacement');
  assert.equal(await view.render().client.accessToken(), replacement.access_token);
});

test('remote sign-out revokes other sessions and leaves the verified current sign-in and PKCE state intact', async () => {
  const current = knownSession('reader');
  const view = authProvider('/settings', current);
  view.items.set(`${view.key}-code-verifier`, 'leave-this-verifier');
  view.render();
  await tick();
  view.render();
  await tick();
  const auth = view.render();
  await auth.signOutOtherSessions();
  assert.deepEqual(view.revocations, [[current.access_token, 'others']]);
  assert.equal(view.render().sessionScope, auth.sessionScope);
  assert.equal(view.render().queryViewer, 'reader');
  assert.equal(JSON.parse(view.items.get(view.key)).access_token, current.access_token);
  assert.equal(view.items.get(`${view.key}-code-verifier`), 'leave-this-verifier');
  assert.equal(auth.authTask.signInStatus(), null);

  view.disconnect();
  await assert.rejects(auth.signOutOtherSessions(), /connect to the internet/i);
  assert.equal(view.revocations.length, 1);
});

test('remote sign-out requires a verified login and protects a replacement while the request is in flight', async () => {
  const current = knownSession('reader');
  const replacement = knownSession('new-reader');
  const started = Promise.withResolvers();
  const response = Promise.withResolvers();
  const view = authProvider('/settings', current, null, { revokeSession: () => { started.resolve(); return response.promise; } });
  const checking = view.render();
  await assert.rejects(checking.signOutOtherSessions(), /verify your sign-in/i);
  await tick();
  view.render();
  await tick();
  const verified = view.render();
  view.store(replacement);
  await assert.rejects(verified.signOutOtherSessions(), /sign-in changed/i);
  assert.deepEqual(view.revocations, []);

  view.store(current);
  const pending = verified.signOutOtherSessions();
  assert.equal(verified.signOutOtherSessions(), pending);
  const failed = assert.rejects(pending, /sign-in changed/i);
  await started.promise;
  view.signIn(replacement);
  view.items.set(`${view.key}-code-verifier`, 'replacement-verifier');
  response.resolve({ error: null });
  await failed;
  assert.deepEqual(view.revocations, [[current.access_token, 'others']]);
  assert.equal(view.render().session.user.id, 'new-reader');
  assert.equal(view.items.get(`${view.key}-code-verifier`), 'replacement-verifier');
});

test('a lost other-device reply leaves this login active and an explicit retry available', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const started = Promise.withResolvers();
  const stalled = Promise.withResolvers();
  const current = knownSession('reader');
  let requests = 0;
  const view = authProvider('/settings', current, null, {
    revokeSession: async () => {
      if (++requests > 1) return { error: null };
      started.resolve();
      return stalled.promise;
    },
  });
  view.render();
  await tick();
  view.render();
  await tick();
  const auth = view.render();
  const request = auth.signOutOtherSessions();
  const uncertain = assert.rejects(request, /couldn’t confirm/i);
  await started.promise;
  t.mock.timers.tick(20_000);
  await uncertain;
  assert.equal(requests, 1);
  assert.equal(view.render().sessionScope, auth.sessionScope);
  await auth.signOutOtherSessions();
  stalled.resolve({ error: null });
  await tick();
  assert.equal(view.render().queryViewer, 'reader');
  assert.equal(auth.authTask.signInStatus(), null);
  assert.equal(requests, 2);
});

test('remote sign-out surfaces a safe failure when the logout endpoint rejects its bearer', async () => {
  const view = authProvider('/settings', knownSession('reader'), null, {
    revokeSession: async () => ({ error: { status: 401, message: 'Private provider response' } }),
  });
  view.render();
  await tick();
  view.render();
  await tick();
  await assert.rejects(view.render().signOutOtherSessions(), (error) => {
    assert.match(error.message, /couldn’t confirm/i);
    assert.doesNotMatch(error.message, /private provider/i);
    return true;
  });
  assert.equal(view.render().session.user.id, 'reader');
});

test('only a confirmed web sign-out arms recovery, including when only shared storage changes', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const signal of ['cold', 'sdk', 'storage', 'replacement', 'sign-in started']) {
    webRecovery.clearWebSignInRecovery();
    const view = authProvider('/dashboard', signal === 'cold' ? null : knownSession('first'));
    view.render();
    await tick();
    if (signal === 'storage') {
      view.store(null);
      view.storageChanged();
      // A removed credential covers the old reader synchronously, before
      // the SDK or a delayed cross-tab reconciliation could run.
      assert.equal(view.exitCommits, 1);
      assert.equal(view.render().session, null);
    } else if (signal !== 'cold') {
      view.receive('SIGNED_OUT', null);
      await tick();
    }
    view.visit('/sign-in');
    if (signal === 'replacement') view.signIn(knownSession('next'));
    if (signal === 'sign-in started') await assert.rejects(view.render().signIn('first@example.test', 'fixture'), /not right/);
    webRecovery.prepareSignedOutWebLogin();
    let reloaded = 0;
    view.browser.location.reload = () => { reloaded++; };
    webRecovery.recoverSignedOutWebLogin(view.browser);
    webRecovery.recoverSignedOutWebLogin(view.browser);
    assert.equal(reloaded, signal === 'sdk' || signal === 'storage' ? 1 : 0, signal);
  }
});

function openTaskSignIn(view) {
  const id = view.render().authTask.prepareWebSignIn();
  assert.ok(id);
  const pathname = `/sign-in?task=${id}`;
  view.visit(pathname);
  return pathname;
}

function passwordResetRoute(platform = 'web') {
  const file = new URL('../apps/mintea/app/(auth)/reset-password.tsx', import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file.pathname, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  let auth, cursor, slots, formKey;
  const routeState = [];
  let formState = [];
  let needsRender;
  const jsx = (type, props, key) => ({ type, props, key });
  const modules = {
    'react/jsx-runtime': { jsx, jsxs: jsx },
    react: {
      useState(initial) {
        const slot = cursor++;
        if (!(slot in slots)) slots[slot] = typeof initial === 'function' ? initial() : initial;
        const currentSlots = slots;
        return [slots[slot], (next) => { currentSlots[slot] = next; needsRender = true; }];
      },
      useRef: (current) => slots[cursor++] ??= { current },
      useCallback: (callback) => callback,
      useEffect() {},
    },
    'react-native': { Platform: { OS: platform }, View: 'View' },
    'expo-router': { useFocusEffect() {}, useIsFocused: () => true, useRouter: () => ({}) },
    '../../lib/auth': { useAuth: () => auth }, '../../lib/authFlow': flow,
    '../../components/auth/AuthFrame': {
      AuthFrame: 'AuthFrame', AuthButton: 'Button', AuthNotice: 'Notice', AuthTextButton: 'Button',
      dismissNativeAuthKeyboard() {},
    },
    '../../components/auth/AuthPasswordField': { AuthPasswordField: 'PasswordField' },
    '../../components/auth/FinishSignIn': { FinishSignIn: 'FinishSignIn' },
    '../../components/auth/VerificationExit': { PendingVerification: 'PendingVerification' },
    // Both windows stay visible, and the route stays focused.
    '../../components/auth/useClearOnLeave': { useClearOnLeave() {} },
    '../../components/ui': { Loading: 'Loading' },
  };
  const exports = {};
  new Function('require', 'exports', outputText)((id) => modules[id], exports);
  function renderComponent(component, state) {
    let result;
    do {
      cursor = 0;
      slots = state;
      needsRender = false;
      result = component();
    } while (needsRender);
    return result;
  }
  function* children(element) {
    if (!element?.props) return;
    yield element;
    const nested = element.props.children;
    for (const child of Array.isArray(nested) ? nested : [nested]) yield* children(child);
  }
  return (context) => {
    auth = context;
    let tree = renderComponent(exports.default, routeState);
    if (typeof tree?.type === 'function') {
      if (formKey !== tree.key) { formKey = tree.key; formState = []; }
      tree = renderComponent(tree.type, formState);
    }
    const nodes = [...children(tree)];
    return {
      type: tree?.type,
      passwords: nodes.filter(({ type }) => type === 'PasswordField').map(({ props }) => props),
      save: nodes.find(({ props }) => props.label === 'Save password')?.props.onPress,
      switchAccount: nodes.find(({ props }) => props.label === 'Switch account')?.props.onPress,
      notice: [nodes.find(({ type }) => type === 'Notice')?.props.children].flat().join(''),
    };
  };
}

test('the password reset exit review describes the scope of browser and device sign-out', () => {
  for (const platform of ['web', 'ios', 'android']) {
    const route = passwordResetRoute(platform);
    const context = {
      sessionScope: {}, session: knownSession('reader'), isRecoveringPassword: true, mfaStatus: 'ready',
      authTask: flow.createAuthTask(),
    };
    route(context).switchAccount();
    assert.match(route(context).notice, /lose your password draft.*savings goals or scenarios kept only for this session.*Request a new reset link/);
    assert.match(route(context).notice, platform === 'web'
      ? /You’ll sign out in all tabs at this Mintea web address/
      : /You’ll sign out on this device/);
  }
});

for (const platform of ['web', 'ios']) {
  test(`a replacement between recovery preflight and password submission on ${platform} never receives the draft`, async () => {
    const original = knownSession('first');
    const replacement = knownSession('replacement');
    const password = 'Fixture-only draft';
    let replaced = false;
    let view;
    view = authProvider('/reset-password', original, null, {
      platform,
      beforePasswordRequest: () => {
        // SDK updateUser reads shared storage here before choosing the account.
        view.store(replacement);
        view.items.set(view.key + '-code-verifier', 'replacement verifier');
        view.items.set('mintea.auth-recovery', 'replacement recovery');
        replaced = true;
      },
    });
    view.render();
    await tick();
    view.receive('PASSWORD_RECOVERY', original);
    view.render();
    await tick();
    const reset = view.render();
    assert.equal(reset.isRecoveringPassword, true);
    await assert.rejects(reset.updatePassword(password), /session changed/);
    assert.equal(replaced, true);
    assert.deepEqual(view.passwordUpdates, [[original.user.id, password]]);
    assert.deepEqual(JSON.parse(view.items.get(view.key)), replacement);
    assert.equal(view.items.get(view.key + '-code-verifier'), 'replacement verifier');
    assert.equal(view.items.get('mintea.auth-recovery'), 'replacement recovery');
    assert.equal(view.render().queryViewer, null);
  });
}

function recoveryCredential(generation, expiresIn, login = 'reader-session', level = 'aal2') {
  const value = knownSession('reader', generation, login);
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const claims = JSON.parse(Buffer.from(value.access_token.split('.')[1], 'base64url'));
  const payload = Buffer.from(JSON.stringify({ ...claims, aal: level })).toString('base64url');
  const signature = Buffer.from('fixture-signature').toString('base64url');
  return { ...value, access_token: `${header}.${payload}.${signature}`, refresh_token: `fixture-${generation}`,
    expires_at: Math.floor(Date.now() / 1000) + expiresIn, expires_in: expiresIn, token_type: 'bearer' };
}

async function expiredRecovery(options = {}) {
  const original = recoveryCredential(1, -60);
  const marker = JSON.stringify({ userId: 'reader', sessionId: 'reader-session',
    expiresAt: Date.now() + 60_000, invite: 'a'.repeat(64), destination: '/accounts' });
  const view = authProvider('/reset-password', { ...original, mintea_password_recovery: true }, null, {
    stored: [['mintea.auth-recovery', marker]], readAssurance: async () => noSecondFactor, ...options,
  });
  view.render();
  await tick();
  view.render();
  await tick();
  assert.equal(view.render().isRecoveringPassword, true);
  assert.equal(view.render().mfaStatus, 'ready');
  return { original, marker, view };
}

test('password reset renews its expired bearer and checks MFA on the renewed credential without changing its intent', async () => {
  const refreshed = recoveryCredential(2, 3600);
  const calls = [];
  const { view, original, marker } = await expiredRecovery({
    recoveryHttp: (url, options) => {
      calls.push([options.method, url]);
      if (options.method === 'POST') {
        assert.equal(new URL(url).searchParams.get('grant_type'), 'refresh_token');
        assert.deepEqual(JSON.parse(options.body), { refresh_token: original.refresh_token });
        return Response.json(refreshed);
      }
      assert.equal(new Headers(options.headers).get('Authorization'), `Bearer ${refreshed.access_token}`);
      return Response.json({ id: 'reader', factors: [{ status: 'verified' }] });
    },
    beforePasswordRequest: () => {
      assert.equal(view.items.get('mintea.auth-recovery'), marker);
      assert.equal(boundaries.storedPasswordRecovery(view.items.get(view.key)), true);
    },
  });
  const draft = view.render();
  await draft.updatePassword('Fixture-only new password');
  assert.deepEqual(calls.map(([method]) => method), ['POST', 'GET']);
  assert.deepEqual(view.passwordBearers, [`Bearer ${refreshed.access_token}`]);
  assert.equal(view.render().sessionScope, draft.sessionScope);
  assert.equal(view.render().isRecoveringPassword, false);
  assert.equal(boundaries.storedPasswordRecovery(view.items.get(view.key)), false);
});

test('a delayed password recovery renewal cannot overwrite another login for the same email', async () => {
  const started = Promise.withResolvers();
  const response = Promise.withResolvers();
  const { view } = await expiredRecovery({ recoveryHttp: () => { started.resolve(); return response.promise; } });
  const saving = assert.rejects(view.render().updatePassword('Fixture-only new password'), /session changed/i);
  await started.promise;
  const replacement = recoveryCredential(3, 3600, 'replacement-login');
  // This tab has not received the replacement notification yet.
  view.store(replacement);
  view.items.set('mintea.auth-recovery', 'replacement recovery');
  response.resolve(Response.json(recoveryCredential(2, 3600)));
  await saving;
  assert.deepEqual(JSON.parse(view.items.get(view.key)), replacement);
  assert.equal(view.items.get('mintea.auth-recovery'), 'replacement recovery');
  assert.deepEqual(view.passwordUpdates, []);
});

test('a renewed bearer that requires MFA cannot submit the existing password draft', async () => {
  const refreshed = recoveryCredential(2, 3600, 'reader-session', 'aal1');
  const { view } = await expiredRecovery({
    readAssurance: async (token) => token === refreshed.access_token ? needsSecondFactor : noSecondFactor,
    recoveryHttp: (_url, options) => options.method === 'POST' ? Response.json(refreshed)
      : Response.json({ id: 'reader', factors: [{ status: 'verified' }] }),
  });
  await assert.rejects(view.render().updatePassword('Fixture-only new password'), /verify your authenticator/i);
  assert.deepEqual(view.passwordUpdates, []);
  assert.equal(view.render().mfaStatus, 'required');
  assert.equal(view.render().isRecoveringPassword, true);
  assert.equal(view.render().session.access_token, refreshed.access_token);
});

test('an interrupted local exit prevents renewal of the reset credential', async () => {
  const { view } = await expiredRecovery();
  view.tabItems.set(view.key + '-interrupted-exit', 'reader-session');
  await assert.rejects(view.render().updatePassword('Fixture-only new password'), /session changed/i);
  assert.deepEqual(view.passwordUpdates, []);
});

test('recovery cannot erase another tab’s newer recovery record while waiting on storage', async () => {
  const original = knownSession('first');
  let replace = false;
  const view = authProvider('/reset-password', original, null, {
    beforeStorageWrite: () => {
      if (!replace) return;
      replace = false;
      view.items.set('mintea.auth-recovery', 'newer recovery');
    },
  });
  view.render();
  await tick();
  view.receive('PASSWORD_RECOVERY', original);
  view.render();
  await tick();
  const reset = view.render();
  assert.ok(view.items.has('mintea.auth-recovery'));
  replace = true;
  await assert.rejects(reset.updatePassword('Fictional recovery only'), /session changed/);
  assert.equal(view.items.get('mintea.auth-recovery'), 'newer recovery');
  assert.equal(view.render().isRecoveringPassword, true);
});

test('a password save excludes duplicate writes and sign-out until it completes through a same-login renewal', async () => {
  const original = knownSession('reader');
  const renewed = knownSession('reader', 1);
  const result = Promise.withResolvers();
  const view = authProvider('/reset-password', original, null, { passwordResult: () => result.promise });
  view.render();
  await tick();
  view.receive('PASSWORD_RECOVERY', original);
  view.render();
  await tick();
  const recovering = view.render();
  const save = recovering.updatePassword('Fictional recovery only');
  await tick();
  try {
    assert.equal(view.render().isUpdatingPassword, true);
    await assert.rejects(recovering.updatePassword('Duplicate draft'), /finishes saving/);
    await assert.rejects(recovering.signOut(), /finishes saving/);
    view.receive('TOKEN_REFRESHED', renewed);
    assert.equal(view.render().isUpdatingPassword, true);
  } finally {
    result.resolve(Response.json({ id: original.user.id }));
    await save;
  }
  const completed = view.render();
  assert.equal(completed.isUpdatingPassword, false);
  assert.equal(completed.isRecoveringPassword, false);
  assert.equal(completed.session.access_token, renewed.access_token);
  assert.deepEqual(view.passwordUpdates, [[original.user.id, 'Fictional recovery only']]);
});

test('a storage failure after the password changed keeps recovery guarded on restart', async () => {
  const original = knownSession('reader');
  let failWrite = false;
  const view = authProvider('/reset-password', original, null, {
    beforeStorageWrite: () => { if (failWrite) throw Error('Storage unavailable'); },
  });
  view.render();
  await tick();
  view.receive('PASSWORD_RECOVERY', original);
  view.render();
  await tick();
  failWrite = true;
  await assert.rejects(view.render().updatePassword('Fictional recovery only'), /password was saved/i);
  assert.equal(view.render().isUpdatingPassword, false);
  assert.equal(view.render().isRecoveringPassword, true);
  const restarted = authProvider('/reset-password', null, null, { sharedItems: view.items });
  restarted.render();
  await tick();
  assert.equal(restarted.render().isRecoveringPassword, true);
  await assert.rejects(restarted.render().client.accessToken(), /session changed/);
});

test('the recovery credential keeps cold startup private without its side record', async () => {
  const original = knownSession('reader');
  for (const platform of ['web', 'ios']) {
    for (const metadata of ['missing', 'corrupt', 'unreadable']) {
      const view = authProvider('/dashboard', { ...original, mintea_password_recovery: true }, null, {
        platform,
        stored: metadata === 'missing' ? [] : [['mintea.auth-recovery', 'unreadable reset information']],
        afterStorageRead(key) {
          if (metadata === 'unreadable' && key === 'mintea.auth-recovery') throw new Error('Related storage is unavailable.');
        },
      });
      view.render();
      await tick();
      const recovering = view.render();
      assert.equal(recovering.session?.user.id, original.user.id, `${platform} ${metadata}`);
      assert.equal(recovering.isRecoveringPassword, true, `${platform} ${metadata}`);
      assert.equal(recovering.queryViewer, null, `${platform} ${metadata}`);
      await assert.rejects(recovering.client.accessToken(), /session changed/);
      if (metadata !== 'unreadable') {
        await view.render().updatePassword('Fictional recovery only');
        assert.equal(boundaries.storedPasswordRecovery(view.items.get(view.key)), false);
        assert.equal(view.render().isRecoveringPassword, false);
        assert.equal(await view.render().client.accessToken(), original.access_token);
      }
    }
  }
});

// An older client can remove only the credential flag, leaving this tab
// to record that the recovery finished. The write can wait for storage.
async function finishLegacyRecovery(change) {
  const login = knownSession('reader');
  const key = 'mintea.auth-recovery';
  let beforeWrite;
  const view = authProvider('/reset-password', login, null, {
    beforeStorageWrite() { beforeWrite?.(); },
  });
  view.render();
  await tick();
  view.receive('PASSWORD_RECOVERY', login);
  view.render();
  await tick();
  assert.equal(view.render().isRecoveringPassword, true);
  const marker = view.items.get(key);
  assert.ok(flow.readRecoveryRecord(marker, 'reader', 'reader-session', Date.now()));
  const older = { ...login, provider_token: 'unused', provider_refresh_token: 'also-unused' };
  const unmarked = JSON.stringify(older);
  const marked = boundaries.withPasswordRecovery(unmarked, true);
  view.items.set(view.key, unmarked);
  let entered = false;
  beforeWrite = () => {
    entered = true;
    beforeWrite = undefined;
    change(view, login, key, marker);
  };
  view.storageChanged({ oldValue: marked });
  await tick();
  view.render();
  await tick();
  assert.equal(entered, true);
  assert.deepEqual(view.passwordUpdates, []);
  return { view, login, key };
}

for (const cleaned of [false, true]) {
  test('legacy reset completion with a continuation survives ' +
    (cleaned ? 'provider cleanup while waiting for storage' : 'an unchanged credential'), async () => {
    const { view, login, key } = await finishLegacyRecovery((tab, saved) => {
      if (cleaned) tab.store(saved);
    });
    assert.deepEqual(JSON.parse(view.items.get(key)), {
      completed: { userId: 'reader', sessionId: 'reader-session' },
    });
    assert.equal(view.render().isRecoveringPassword, false);
    assert.equal(await view.render().client.accessToken(), login.access_token);
    if (cleaned) assert.equal(view.items.get(view.key), JSON.stringify(login));
    view.unmount();
  });
}

test('legacy reset completion with a continuation cannot replace a newer decision', async () => {
  for (const change of ['marker', 'reset', 'rotation', 'address', 'other', 'sign-out', 'provider']) {
    let expected;
    const { view, key } = await finishLegacyRecovery((tab, saved, name, marker) => {
      tab.store(saved);
      if (change === 'marker') tab.items.set(name, JSON.stringify({ ...JSON.parse(marker), expiresAt: Date.now() + 45_000 }));
      if (change === 'reset') tab.store({ ...saved, mintea_password_recovery: true });
      if (change === 'rotation') tab.store(knownSession('reader', 2));
      if (change === 'address') tab.store({ ...saved, user: { ...saved.user, email: 'other@example.test' } });
      if (change === 'other') tab.store(knownSession('other'));
      if (change === 'sign-out') tab.store(null);
      if (change === 'provider') tab.store({ ...saved, provider_token: 'replacement' });
      expected = [tab.items.get(name), tab.items.get(tab.key)];
    });
    assert.deepEqual([view.items.get(key), view.items.get(view.key)], expected, change);
    assert.equal(view.render().isRecoveringPassword, true, change);
    assert.equal(view.render().queryViewer, null, change);
    view.unmount();
  }
});

test('provider credential cleanup can accompany a sibling reset but cannot complete it alone', async () => {
  for (const completed of [false, true]) {
    const original = knownSession('reader');
    const view = authProvider('/dashboard', original);
    view.render();
    await tick();
    const older = { ...original, provider_token: 'provider-only', provider_refresh_token: 'provider-refresh-only' };
    const guarded = JSON.stringify({ ...older, mintea_password_recovery: true });
    const saved = view.items.get(view.key);
    view.items.set(view.key, guarded);
    view.storageChanged({ oldValue: saved });
    assert.equal(view.render().isRecoveringPassword, true);
    view.items.set(view.key, completed ? saved : boundaries.withPasswordRecovery(saved, true));
    view.storageChanged({ oldValue: guarded });
    view.render();
    await tick();
    assert.equal(view.render().isRecoveringPassword, !completed);
    assert.deepEqual(view.render().session, original);
    if (completed) assert.equal(await view.render().client.accessToken(), original.access_token);
    else assert.equal(view.render().queryViewer, null);
  }
});

test('a sibling tab sees a credential-only reset start and complete without an SDK event', async () => {
  const original = knownSession('reader');
  const view = authProvider('/dashboard', original);
  view.render();
  await tick();
  view.render();
  await tick();
  const active = view.render();
  assert.equal(await active.client.accessToken(), original.access_token);

  const saved = view.items.get(view.key);
  const guarded = boundaries.withPasswordRecovery(saved, true);
  view.items.set(view.key, guarded);
  await assert.rejects(active.client.accessToken(), /session changed/);
  view.storageChanged({ oldValue: saved });
  assert.equal(view.render().isRecoveringPassword, true);
  assert.equal(view.items.has('mintea.auth-recovery'), false);

  view.items.set(view.key, saved);
  view.storageChanged({ oldValue: guarded });
  view.render();
  await tick();
  assert.equal(view.render().isRecoveringPassword, false);
  assert.equal(await view.render().client.accessToken(), original.access_token);
});

test('signing out a recovery session blocks a save from a previously mounted form', async () => {
  const original = knownSession('reader');
  const exit = Promise.withResolvers();
  let holdExit = false;
  const view = authProvider('/reset-password', original, null, {
    beforeStorageWrite: () => holdExit ? exit.promise : undefined,
  });
  view.render();
  await tick();
  view.receive('PASSWORD_RECOVERY', original);
  view.render();
  await tick();
  const recovering = view.render();
  holdExit = true;
  const leaving = recovering.signOut();
  try {
    await assert.rejects(recovering.updatePassword('Fictional recovery only'), /session changed/);
    assert.deepEqual(view.passwordUpdates, []);
  } finally {
    exit.resolve();
    await leaving;
  }
  assert.equal(view.render().session, null);
});

test('recovery completion reaches another tab and a delayed recovery event cannot reopen it', async () => {
  const original = knownSession('reader');
  const view = authProvider('/reset-password', original);
  const other = authProvider('/reset-password', null, null, { sharedItems: view.items });
  view.render();
  other.render();
  await tick();
  other.render();
  await tick();
  const previousReader = other.render().client;
  assert.equal(await previousReader.accessToken(), original.access_token);
  view.receive('PASSWORD_RECOVERY', original);
  view.render();
  await tick();
  const marker = view.items.get('mintea.auth-recovery');
  // The durable marker blocks reads before this tab receives any event.
  await assert.rejects(previousReader.accessToken(), /session changed/);
  other.storageChanged({ key: 'mintea.auth-recovery', newValue: marker });
  assert.equal(other.render().isRecoveringPassword, true);
  await view.render().updatePassword('Fictional recovery only');
  other.storageChanged({ key: 'mintea.auth-recovery', oldValue: marker, newValue: view.items.get('mintea.auth-recovery') ?? null });
  await tick();
  assert.equal(other.render().isRecoveringPassword, false);
  const reopened = authProvider('/reset-password', null, null, { sharedItems: view.items });
  reopened.render();
  await tick();
  for (const tab of [view, other, reopened]) {
    const scope = tab.render().sessionScope;
    tab.notify('PASSWORD_RECOVERY', original);
    assert.equal(tab.render().isRecoveringPassword, false);
    assert.equal(tab.render().sessionScope, scope);
  }
});

test('an unverified recovery response cannot complete recovery or display private server details', async () => {
  for (const result of [
    () => Response.json({ id: 'other' }),
    () => Response.json({ code: 'same_password', msg: 'private details' }, { status: 422 }),
    () => Response.json({ error_code: 'weak_password', msg: 'private details' }, { status: 422 }),
    () => new Response('private details', { status: 504 }),
    () => { throw Error('private details'); },
  ]) {
    const first = knownSession('first');
    const view = authProvider('/reset-password', first, null, { passwordResult: result });
    view.render();
    await tick();
    view.receive('PASSWORD_RECOVERY', first);
    view.render();
    await tick();
    await assert.rejects(view.render().updatePassword('Fixture password'), (error) => {
      assert.doesNotMatch(error.message, /private details|Fixture password/);
      assert.match(error.message, /Could not save|different from|stronger password|internet connection/);
      return true;
    });
    assert.equal(view.render().isRecoveringPassword, true);
    assert.equal(view.render().queryViewer, null);
  }
});

test('a reset draft survives token refresh but cannot cross a recovery event on the same route', async () => {
  const first = knownSession('first');
  const draft = 'First-draft-fixture!';
  for (const replacement of [knownSession('second'), knownSession('first', 1)]) {
    const auth = authProvider('/reset-password', first);
    const route = passwordResetRoute();
    auth.render();
    await tick();
    auth.receive('PASSWORD_RECOVERY', first);
    auth.render();
    await tick();
    const initial = auth.render();
    assert.equal(initial.isRecoveringPassword, true);
    for (const field of route(initial).passwords) field.onChangeText(draft);
    assert.deepEqual(route(initial).passwords.map(({ value }) => value), [draft, draft]);

    const refresh = knownSession('first', 1);
    auth.receive('TOKEN_REFRESHED', refresh);
    assert.equal(route(auth.render()).type, 'PendingVerification');
    await tick();
    assert.deepEqual(route(auth.render()).passwords.map(({ value }) => value), [draft, draft]);

    // The other tab can open a second reset even for the same account.
    auth.receive('PASSWORD_RECOVERY', replacement);
    assert.equal(route(auth.render()).type, 'PendingVerification');
    await tick();
    const current = auth.render();
    assert.equal(current.session.user.id, replacement.user.id);
    assert.equal(current.isRecoveringPassword, true);
    await route(current).save();
    assert.deepEqual(auth.passwordUpdates, [], 'the new recovery must never submit the previous draft');
    assert.deepEqual(route(current).passwords.map(({ value }) => value), ['', '']);

    const newPassword = 'New-draft-fixture!';
    for (const field of route(current).passwords) field.onChangeText(newPassword);
    await route(current).save();
    assert.deepEqual(auth.passwordUpdates, [[replacement.user.id, newPassword]]);
    assert.equal(route(auth.render()).type, 'FinishSignIn');
  }
});

test('browser recovery removes the code before exchange and keeps financial requests blocked', async () => {
  const first = knownSession('first');
  const attempt = `${flow.SIGNED_IN_RESET_PREFIX}fixture`;
  const view = authProvider(`/reset-password?flow=recovery&attempt=${attempt}&code=fixture-code`, first, first);
  view.items.set(view.key + '-code-verifier', 'first-verifier/recovery');
  view.items.set('mintea.auth-signed-in-reset', JSON.stringify({ attempt, sessionId: 'first-session', expiresAt: Date.now() + 1000 }));
  assert.equal(view.render().isLoading, true);
  await tick();
  const auth = view.render();
  assert.deepEqual(view.calls, [['fixture-code', 'https://mintea-seven.vercel.app/reset-password?flow=recovery']]);
  assert.equal(auth.session.user.id, 'first');
  assert.equal(auth.isRecoveringPassword, true);
  assert.equal(auth.queryViewer, null);
  await assert.rejects(auth.client.accessToken(), /session changed/);
});

test('cold signed-out web entries survive a sign-in reload and return to the safe task once', async () => {
  for (const [uri, destination] of [
    ['/transaction/new?accountId=old&amount=20', '/transaction/new'],
    ['/account/new?transferSetup=old', '/account/new'],
    ['/import?household=old&next=%2Faccount%2Fprivate', '/import'],
    ['/budget?month=2027-04-01&account=old', { pathname: '/(tabs)/budget', params: { month: '2027-04' } }],
    ['/transactions?review=1&account=old#private', { pathname: '/(tabs)/transactions', params: { review: '1' } }],
    ['/bills?section=subscriptions&billId=old-account#private', { pathname: '/(tabs)/bills', params: { section: 'subscriptions' } }],
  ]) {
    const opened = authProvider(uri, null);
    opened.render();
    await tick();
    const signInPath = openTaskSignIn(opened);
    assert.equal(opened.items.has('mintea.web-sign-in-task'), false);
    assert.doesNotMatch(JSON.stringify([...opened.tabItems]), /old|foreign|private|amount|accountId/);
    const view = authProvider(signInPath, null, null, { tabStored: opened.tabItems });
    view.render();
    await tick();
    view.setPasswordSession(knownSession('first'));
    await view.render().signIn('reader@example.test', 'Fictional password');
    await tick();
    const signedIn = view.render();
    const task = signedIn.finishAuthTask('first');
    assert.deepEqual(flow.signedInDestination(null, task.path, true), destination, uri);
    assert.equal(signedIn.finishAuthTask('first').path, null);
    assert.equal(view.tabItems.has('mintea.web-sign-in-task'), false);
    view.receive('SIGNED_OUT', null);
    const previous = new URL(`https://example.test${uri}`);
    view.render().authTask.rememberGuarded(previous.pathname, previous);
    view.signIn(knownSession('replacement'));
    assert.equal(view.render().finishAuthTask('replacement').path, null);
  }

  const existing = authProvider('/budget?month=2027-04', knownSession('existing'));
  existing.render();
  await tick();
  assert.equal(existing.render().finishAuthTask('existing').path, null);
});

test('an unrelated or cross-tab login cannot claim an open web task', async () => {
  const launch = authProvider('/budget?month=2027-04', null);
  launch.render();
  await tick();
  const signInPath = openTaskSignIn(launch);
  const taskEntries = launch.tabItems;
  const expired = new Map(taskEntries);
  const key = 'mintea.web-sign-in-task';
  expired.set(key, JSON.stringify({ ...JSON.parse(expired.get(key)), expiresAt: Date.now() - 1 }));
  for (const [path, tabStored] of [
    ['/sign-in', taskEntries],
    [`${signInPath}&status=switch-account`, taskEntries],
    [`${signInPath}&task=duplicate`, taskEntries],
    [signInPath, []],
    [signInPath, expired],
  ]) {
    const view = authProvider(path, null, null, { tabStored });
    view.render();
    await tick();
    view.setPasswordSession(knownSession('other'));
    await view.render().signIn('other@example.test', 'Fictional password');
    assert.equal(view.render().finishAuthTask('other').path, null);
  }
  const outsideLogin = authProvider(signInPath, null, null, { tabStored: taskEntries });
  outsideLogin.render();
  await tick();
  outsideLogin.signIn(knownSession('other'));
  assert.equal(outsideLogin.render().finishAuthTask('other').path, null);
  assert.equal(outsideLogin.tabItems.has('mintea.web-sign-in-task'), false);
});

test('signed-out iOS and Android Subscriptions links resume once after password sign-in', async () => {
  const url = 'mintea:///bills?section=subscriptions&billId=old-account#private';
  const destination = { pathname: '/(tabs)/bills', params: { section: 'subscriptions' } };
  for (const platform of ['ios', 'android']) {
    for (const launch of ['cold', 'warm']) {
      const view = authProvider('/bills', null, null, { platform, initialUrl: launch === 'cold' ? url : null });
      view.render();
      await tick();
      if (launch === 'warm') {
        view.link(url);
        await tick();
      }
      view.render().authTask.rememberGuarded('/bills');
      assert.deepEqual(view.render().authTask.peek(), { kind: 'bill-subscriptions' }, `${platform} ${launch}`);
      view.setPasswordSession(knownSession('reader'));
      await view.render().signIn('reader@example.test', 'Fictional password');
      await tick();
      const signedIn = view.render();
      assert.deepEqual(flow.signedInDestination(null, signedIn.finishAuthTask('reader').path), destination);
      assert.equal(signedIn.finishAuthTask('reader').path, null);
    }
  }
});

test('navigation away, a rejected password and password recovery retire the open task', async () => {
  for (const exit of ['navigation', 'password', 'recovery', 'switch']) {
    const open = authProvider('/transaction/new?accountId=private', null);
    open.render();
    await tick();
    const signInPath = openTaskSignIn(open);
    const auth = open.render();
    if (exit === 'navigation') {
      auth.authTask.leaveWebSignIn(new URL(`https://example.test${signInPath}`).searchParams.get('task'),
        new URL('https://example.test/help'));
    } else if (exit === 'password') {
      await assert.rejects(auth.signIn('reader@example.test', 'Incorrect password'));
    } else if (exit === 'recovery') {
      await auth.requestPasswordReset('reader@example.test');
      assert.equal(new URL(open.calls.at(-1)[1]).pathname, '/reset-password');
    } else {
      open.signIn(knownSession('first'));
      const signedIn = open.render();
      open.disconnect();
      await signedIn.authTask.endSession('switch-account', signedIn.signOut);
      assert.equal(open.render().authTask.signInStatus(), 'switch-account');
    }
    assert.equal(open.tabItems.has('mintea.web-sign-in-task'), false, exit);
    assert.equal(open.render().authTask.peek(), null, exit);
    const reopened = authProvider(signInPath, null, null, { tabStored: open.tabItems });
    reopened.render();
    await tick();
    reopened.setPasswordSession(knownSession('new-reader'));
    await reopened.render().signIn('new@example.test', 'Fictional password');
    assert.equal(reopened.render().finishAuthTask('new-reader').path, null, exit);
  }
});

test('a corrected password resumes only the same web form’s safe task and consumes it once', async () => {
  for (const [uri, destination] of [
    ['/transaction/new?accountId=private', '/transaction/new'],
    ['/account/new?transferSetup=private', '/account/new'],
    ['/import?household=private', '/import'],
    ['/budget?month=2027-04&account=private', { pathname: '/(tabs)/budget', params: { month: '2027-04' } }],
    ['/transactions?review=1&account=private', { pathname: '/(tabs)/transactions', params: { review: '1' } }],
  ]) {
    const view = authProvider(uri, null);
    view.render();
    await tick();
    openTaskSignIn(view);
    const form = {};
    await assert.rejects(view.render().signIn('reader@example.test', 'Incorrect password', false, form));
    assert.equal(view.tabItems.has('mintea.web-sign-in-task'), false);
    assert.doesNotMatch(JSON.stringify([...view.tabItems, ...view.items]), /reader@example|accountId|household=|private/);
    view.setPasswordSession(knownSession('reader'));
    await view.render().signIn('reader@example.test', 'Correct password', false, form);
    const signedIn = view.render();
    assert.deepEqual(flow.signedInDestination(null, signedIn.finishAuthTask('reader').path, true), destination, uri);
    assert.equal(signedIn.finishAuthTask('reader').path, null);
  }
});

test('a failed password’s web task cannot follow an email edit, different method, or replacement login', async () => {
  for (const reason of ['email edit', 'Google', 'recovery', 'leave', 'reload', 'replacement']) {
    const view = authProvider('/transaction/new?accountId=private', null);
    view.render();
    await tick();
    const signInPath = openTaskSignIn(view);
    const form = {};
    await assert.rejects(view.render().signIn('reader@example.test', 'Incorrect password', false, form));
    const auth = view.render();
    if (reason === 'Google') {
      await auth.signInWithProvider('google');
      assert.equal(auth.authTask.peek(), null);
    } else if (reason === 'recovery') {
      await auth.requestPasswordReset('reader@example.test');
    } else if (reason === 'leave') {
      auth.authTask.leaveWebSignIn(new URL(`https://example.test${signInPath}`).searchParams.get('task'),
        new URL('https://example.test/help'));
    }
    if (reason === 'reload') {
      const reopened = authProvider(signInPath, null, null, { tabStored: view.tabItems });
      reopened.render();
      await tick();
      reopened.setPasswordSession(knownSession('replacement'));
      await reopened.render().signIn('reader@example.test', 'Correct password', false, {});
      assert.equal(reopened.render().finishAuthTask('replacement').path, null);
      continue;
    }
    if (reason === 'replacement') view.signIn(knownSession('replacement'));
    else {
      view.setPasswordSession(knownSession('replacement'));
      await view.render().signIn(reason === 'email edit' ? 'other@example.test' : 'reader@example.test',
        'Correct password', false, reason === 'email edit' ? {} : form);
    }
    assert.equal(view.render().finishAuthTask('replacement').path, null, reason);
  }
});

test('a password response cannot replace a newer login or claim the older form’s task', async () => {
  const started = Promise.withResolvers();
  const complete = Promise.withResolvers();
  let retrying = false;
  const view = authProvider('/transaction/new', null, null, { beforePasswordSignIn: () => {
    if (retrying) { started.resolve(); return complete.promise; }
  } });
  view.render();
  await tick();
  openTaskSignIn(view);
  const form = {};
  await assert.rejects(view.render().signIn('reader@example.test', 'Incorrect password', false, form));
  retrying = true;
  view.setPasswordSession(knownSession('reader'));
  const retry = assert.rejects(view.render().signIn('reader@example.test', 'Correct password', false, form), /sign-in changed/);
  await started.promise;
  const replacement = knownSession('reader', 1, 'replacement-session');
  view.signIn(replacement);
  complete.resolve();
  await retry;
  assert.deepEqual(view.render().session, replacement);
  assert.deepEqual(JSON.parse(view.items.get(view.key)), replacement);
  assert.equal(view.render().finishAuthTask('reader').path, null);
});

test('a queued web OAuth launch is dropped when Back leaves sign-in', async () => {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  let holdLock = false;
  const view = authProvider('/sign-in', null, null, {
    locks: { async request(_key, _options, command) {
      if (holdLock) {
        entered.resolve();
        await release.promise;
      }
      return command();
    } },
  });
  view.render();
  await tick();
  holdLock = true;
  const pending = view.render().signInWithProvider('google', null, false);
  await entered.promise;
  view.visit('/preview');
  release.resolve();
  const result = await pending;
  assert.deepEqual(view.authorizations, []);
  assert.deepEqual(view.redirects, []);
  assert.equal(view.tabItems.has(`${view.key}-web-oauth`), false);
  assert.equal(result, false);
});

test('stalled web Google preparation leaves the auth lock free and stops on cancel or timeout', { timeout: 3000 }, async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const exit of ['cancel', 'timeout']) {
    const started = Promise.withResolvers();
    const oldReply = Promise.withResolvers();
    const sharedItems = new Map();
    const serial = boundaries.createAuthCommandQueue();
    const locks = { request: (_key, { signal }, command) => serial(command, signal) };
    const first = authProvider('/sign-in', null, null, {
      sharedItems, locks, beforeOAuthAuthorize(signal) { started.resolve(signal); return oldReply.promise; },
    });
    const second = authProvider('/sign-in', null, null, { sharedItems, locks });
    first.render();
    second.render();
    await tick();
    const controller = new AbortController();
    const opening = first.render().signInWithProvider('google', null, false, undefined, controller.signal);
    const result = exit === 'cancel' ? opening : assert.rejects(opening, /Google sign-in timed out/);
    const preparation = await started.promise;
    assert.equal(preparation.aborted, false);
    assert.ok(sharedItems.has(boundaries.webExchangeKey(first.key)));
    assert.equal(first.tabItems.has(`${first.key}-web-oauth`), false);

    const replacement = knownSession('replacement');
    second.setPasswordSession(replacement);
    await second.render().signIn('replacement@example.test', 'Fictional password');
    assert.deepEqual(second.render().session, replacement);
    assert.equal(preparation.aborted, false);
    if (exit === 'cancel') {
      controller.abort();
      assert.equal(await result, false);
    } else {
      t.mock.timers.tick(20_000);
      await result;
    }
    assert.equal(preparation.aborted, true);
    oldReply.resolve();
    await tick();
    assert.deepEqual(first.redirects, []);
    assert.equal(first.tabItems.has(`${first.key}-web-oauth`), false);
    assert.deepEqual(JSON.parse(sharedItems.get(first.key)), replacement);
    assert.equal(sharedItems.has(boundaries.webExchangeKey(first.key)), false);
  }
});

test('canceling web Google preparation retires its reservation and lets the same tab retry', { timeout: 3000 }, async () => {
  const started = Promise.withResolvers();
  const oldReply = Promise.withResolvers();
  let firstAttempt = true;
  const view = authProvider('/sign-in', null, null, {
    beforeOAuthAuthorize() {
      if (!firstAttempt) return;
      started.resolve();
      return oldReply.promise;
    },
  });
  view.render();
  await tick();
  const controller = new AbortController();
  const opening = view.render().signInWithProvider('google', null, false, undefined, controller.signal);
  await started.promise;
  controller.abort();
  assert.equal(await opening, false);
  await tick();
  assert.equal(view.items.has(boundaries.webExchangeKey(view.key)), false);
  assert.equal(view.tabItems.has(`${view.key}-web-oauth`), false);

  firstAttempt = false;
  await view.render().signInWithProvider('google');
  const receipt = new Map(view.items);
  const tabReceipt = new Map(view.tabItems);
  oldReply.resolve();
  await tick();
  assert.equal(view.redirects.length, 1);
  assert.deepEqual(view.items, receipt);
  assert.deepEqual(view.tabItems, tabReceipt);
});

test('a slow web Google preparation cannot replace a newer chooser', { timeout: 3000 }, async () => {
  const started = Promise.withResolvers();
  const oldReply = Promise.withResolvers();
  const sharedItems = new Map();
  const first = authProvider('/sign-in', null, null, {
    sharedItems, beforeOAuthAuthorize() { started.resolve(); return oldReply.promise; },
  });
  const second = authProvider('/sign-in', null, null, { sharedItems });
  first.render();
  second.render();
  await tick();
  const stale = assert.rejects(first.render().signInWithProvider('google'), /session changed/);
  await started.promise;
  const controller = new AbortController();
  await second.render().signInWithProvider('google', null, false, undefined, controller.signal);
  // Page hide after the redirect can abort the source screen without retiring the published callback.
  controller.abort();
  const receipt = new Map(sharedItems);
  oldReply.resolve();
  await stale;
  await tick();
  assert.deepEqual(first.redirects, []);
  assert.equal(first.tabItems.has(`${first.key}-web-oauth`), false);
  assert.deepEqual(sharedItems, receipt);
  const incoming = authProvider(webOAuthReturn(second), null, knownSession('new-reader'), {
    sharedItems, tabStored: second.tabItems,
  });
  incoming.render();
  await tick();
  assert.equal(incoming.render().session?.user.id, 'new-reader');
});

test('a delayed password response cannot sign in after leaving the web form', async () => {
  for (const exit of ['Back', 'blur followed by returning to the same address']) {
    const started = Promise.withResolvers();
    const release = Promise.withResolvers();
    const view = authProvider('/sign-in', null, null, {
      beforePasswordSignIn() { started.resolve(); return release.promise; },
    });
    view.render();
    await tick();
    const reader = knownSession('departed');
    const controller = new AbortController();
    view.setPasswordSession(reader);
    const login = view.render().signIn(reader.user.email, 'Fictional password', false, {}, controller.signal);
    const abandoned = assert.rejects(login, /sign-in changed/i);
    await started.promise;
    if (exit === 'Back') view.visit('/');
    else controller.abort();
    release.resolve();
    await abandoned;
    assert.equal(view.render().session, null, exit);
    assert.equal(view.items.has(view.key), false, exit);
  }
});

test('canceling or timing out a stalled web password request releases another tab before the old reply', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const exit of ['cancel', 'timeout']) {
    const started = Promise.withResolvers();
    const oldReply = Promise.withResolvers();
    const sharedItems = new Map();
    const serial = boundaries.createAuthCommandQueue();
    const locks = { request: (_key, { signal }, command) => serial(command, signal) };
    const first = authProvider('/sign-in', null, null, {
      sharedItems, locks, beforePasswordSignIn() { started.resolve(); return oldReply.promise; },
    });
    const second = authProvider('/sign-in', null, null, { sharedItems, locks });
    first.render();
    second.render();
    await tick();
    first.setPasswordSession(knownSession('abandoned'));
    const controller = new AbortController();
    const rejected = assert.rejects(first.render().signIn('abandoned@example.test', 'Fictional password', false, {}, controller.signal),
      exit === 'cancel' ? /sign-in changed/i : /sign-in timed out/i);
    await started.promise;
    if (exit === 'cancel') controller.abort();
    else t.mock.timers.tick(20_000);
    await rejected;
    const replacement = knownSession('replacement');
    second.setPasswordSession(replacement);
    await second.render().signIn('replacement@example.test', 'Fictional password');
    assert.deepEqual(second.render().session, replacement);
    oldReply.resolve();
    await tick();
    assert.equal(first.render().session, null);
    assert.deepEqual(JSON.parse(sharedItems.get(first.key)), replacement);
    assert.equal(sharedItems.has(boundaries.webExchangeKey(first.key)), false);
  }
});

test('a canceled or expired web lock request cannot sign in when the lock is eventually released', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const exit of ['cancel', 'timeout']) {
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    let attempts = 0;
    let lockSignal;
    const view = authProvider('/sign-in', null, null, {
      locks: { async request(_key, { signal }, command) {
        lockSignal = signal;
        entered.resolve();
        await release.promise;
        return command();
      } },
      beforePasswordSignIn() { attempts++; },
    });
    view.render();
    await tick();
    const controller = new AbortController();
    const rejected = assert.rejects(view.render().signIn('reader@example.test', 'Fictional password', false, {}, controller.signal),
      exit === 'cancel' ? /aborted/i : /busy in another tab/i);
    await entered.promise;
    if (exit === 'cancel') controller.abort();
    else t.mock.timers.tick(5_000);
    await rejected;
    assert.equal(lockSignal.aborted, true);
    release.resolve();
    await tick();
    assert.equal(attempts, 0);
    assert.equal(view.items.size, 0);
  }
});

test('an abandoned native password request cannot sign in and leaves the next login free to verify MFA', async () => {
  for (const platform of ['ios', 'android']) {
    const started = Promise.withResolvers();
    const late = Promise.withResolvers();
    const departing = knownSession('departing');
    const next = knownSession('next');
    let requests = 0;
    const view = authProvider('/settings', departing, null, {
      platform,
      beforePasswordSignIn() {
        if (++requests === 1) { started.resolve(); return late.promise; }
      },
      readAssurance: async (token) => token === next.access_token ? needsSecondFactor : noSecondFactor,
    });
    view.render();
    await tick();
    const current = view.render();
    await current.authTask.endSession('switch-account', current.signOut);

    const canceled = new AbortController();
    view.setPasswordSession(knownSession('abandoned'));
    const signingIn = view.render().signIn('abandoned@example.test', 'Fictional password', false, undefined, canceled.signal);
    const rejected = assert.rejects(signingIn, /sign-in changed/i);
    await started.promise;
    canceled.abort();
    try {
      await rejected;
      assert.equal(view.render().session, null, platform);
      assert.equal(view.items.has(view.key), false, platform);
      assert.equal(view.render().authTask.signInStatus(), 'switch-account', platform);

      view.setPasswordSession(next);
      await view.render().signIn(next.user.email, 'Fictional password');
      view.render();
      await tick();
      assert.equal(view.render().mfaStatus, 'required', platform);
      assert.equal(view.render().queryViewer, null, platform);
    } finally {
      late.resolve();
    }
    await tick();
    assert.deepEqual(view.render().session, next, platform);
    assert.deepEqual(JSON.parse(view.items.get(view.key)), next, platform);
  }
});

test('Back before native sign-in activation leaves no restorable account, even on abrupt restart', async () => {
  for (const phase of ['staging', 'final-check', 'post-write']) {
    const key = 'sb-project-auth-token';
    const staged = key + '.session-v2.staged';
    const writing = Promise.withResolvers();
    const resume = Promise.withResolvers();
    let blocked = false;
    function memory() {
      const values = new Map();
      return {
        getItem: async (name) => values.get(name) ?? null,
        setItem: async (name, value) => { values.set(name, value); },
        removeItem: async (name) => { values.delete(name); },
        activateSignIn(name, value) { values.set(name, value); },
      };
    }
    const secure = memory();
    const legacy = memory();
    const pause = () => {
      blocked = true;
      writing.resolve();
      return resume.promise;
    };
    let staging = false;
    const nativeStorage = createNativeSessionStorage({
      ...secure,
      async setItem(name, value) {
        await secure.setItem(name, value);
        if (name === staged && value.startsWith('session-v2:a:')) {
          staging = true;
          if (phase === 'staging') await pause();
        }
        if (name === key && phase === 'post-write') await pause();
      },
      async getItem(name) {
        const value = await secure.getItem(name);
        if (staging && name === key && phase === 'final-check' && !blocked) await pause();
        return value;
      },
    }, legacy);
    const view = authProvider('/sign-in', null, null, { platform: 'ios', nativeStorage });
    view.render();
    await tick();
    const canceled = new AbortController();
    const next = knownSession('test-login');
    view.setPasswordSession(next);
    const signingIn = view.render().signIn('reader@example.test', 'Fictional password', false, undefined, canceled.signal);
    const result = await Promise.race([writing.promise.then(() => 'writing'), signingIn.then(() => 'committed')]);
    if (result === 'committed') {
      // The JS thread must have accepted this login in the same turn as the
      // durable change. A later navigation is no longer canceling a login.
      assert.equal(phase, 'post-write');
      assert.deepEqual(view.render().session, next);
      assert.deepEqual(JSON.parse(await createNativeSessionStorage(secure, legacy).getItem(key)), next);
      continue;
    }
    canceled.abort();
    const rejected = assert.rejects(signingIn, /sign-in changed/i);
    try {
      assert.equal(view.render().session, null, phase);
      // A restart keeps the same native data, without the old runtime's
      // in-memory queue. No continuation or compensating deletion has run.
      assert.equal(await restartedRuntime.createNativeSessionStorage(secure, legacy).getItem(key), null, phase);
    } finally {
      resume.resolve();
      await rejected;
    }
    assert.equal(await createNativeSessionStorage(secure, legacy).getItem(key), null, phase);
  }
});

test('a password response cannot publish after a newer sign-in changed shared storage without a broadcast', async () => {
  for (const signedOutAgain of [false, true]) {
    const sharedItems = new Map();
    const started = Promise.withResolvers();
    const release = Promise.withResolvers();
    const older = authProvider('/sign-in', null, null, {
      sharedItems, beforePasswordSignIn() { started.resolve(); return release.promise; },
    });
    const newer = authProvider('/sign-in', null, null, { sharedItems });
    older.render();
    newer.render();
    await tick();
    older.setPasswordSession(knownSession('previous'));
    const stale = assert.rejects(older.render().signIn('previous@example.test', 'Fictional password'), /sign-in changed/i);
    await started.promise;

    const next = knownSession('newer');
    newer.setPasswordSession(next);
    await newer.render().signIn('newer@example.test', 'Fictional password');
    if (signedOutAgain) await newer.render().signOut();
    release.resolve();
    await stale;
    assert.equal(older.render().session, null);
    assert.deepEqual(JSON.parse(sharedItems.get(older.key) ?? 'null'), signedOutAgain ? null : next);
  }
});

test('a web OAuth response cannot redirect the demo or carry over the sign-in task', async () => {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const view = authProvider('/budget?month=2027-04', null, null, {
    beforeOAuthAuthorize() { entered.resolve(); return release.promise; },
  });
  view.render();
  await tick();
  openTaskSignIn(view);
  const pending = view.render().signInWithProvider('google', null, false);
  await entered.promise;
  view.visit('/preview');
  release.resolve();
  const result = await pending;
  assert.deepEqual(view.redirects, []);
  assert.equal(view.tabItems.has(`${view.key}-web-oauth`), false);
  assert.equal(view.tabItems.has('mintea.auth-task'), false);
  assert.equal(view.render().authTask.peek(), null);
  assert.equal(result, false);
});

test('web OAuth keeps a public task out of the callback URL and resumes it only on the matching return', async () => {
  const launch = authProvider('/budget?month=2027-04&account=old&next=foreign', null);
  launch.render();
  await tick();
  const signInPath = openTaskSignIn(launch);
  await launch.render().signInWithProvider('google');
  const { options } = launch.authorizations[0];
  const callback = new URL(options.redirectTo);
  assert.deepEqual([...callback.searchParams.keys()], ['flow', 'attempt']);
  assert.equal(options.queryParams.prompt, 'select_account');
  assert.equal(options.skipBrowserRedirect, true);
  assert.equal(launch.redirects.length, 1);
  assert.equal(launch.items.has('mintea.auth-task'), false);
  assert.equal(launch.items.has(`${launch.key}-code-verifier`), false);
  assert.equal(launch.tabItems.has('mintea.web-sign-in-task'), false);
  const task = JSON.parse(launch.tabItems.get('mintea.auth-task'));
  assert.deepEqual(task.path, { kind: 'budget-month', month: '2027-04' });

  const reader = knownSession('oauth-reader');
  const view = authProvider(`/auth/callback?flow=oauth&attempt=${task.attempt}&code=sample`, null, reader, { stored: launch.items, tabStored: launch.tabItems });
  view.render();
  await tick();
  assert.equal(view.render().session.user.id, reader.user.id);
  assert.deepEqual(view.render().finishAuthTask(reader.user.id).path, task.path);
  assert.equal(view.tabItems.has('mintea.auth-task'), false);
  assert.equal(view.tabItems.has(`${view.key}-web-oauth`), false);

  const failed = authProvider(`/auth/callback?flow=oauth&attempt=${task.attempt}&code=expired`, null, null, { stored: launch.items, tabStored: launch.tabItems });
  failed.items.set(`${failed.key}-code-verifier`, 'new-recovery-verifier');
  failed.render();
  await tick();
  assert.equal(failed.oauthExchanges.length, 1);
  assert.equal(failed.items.get(`${failed.key}-code-verifier`), 'new-recovery-verifier');
  assert.equal(failed.items.has(boundaries.webExchangeKey(failed.key)), false);
  assert.equal(failed.render().authTask.peek(), null);
  assert.equal(failed.tabItems.has('mintea.auth-task'), false);

  const cancelled = authProvider(signInPath, null, null, { stored: launch.items, tabStored: launch.tabItems });
  cancelled.render();
  await tick();
  assert.equal(cancelled.tabItems.has('mintea.auth-task'), false);
  assert.equal(cancelled.render().authTask.peek(), null);
});

function webOAuthReturn(launch, index = 0) {
  const callback = new URL(launch.authorizations[index].options.redirectTo);
  return `${callback.pathname}${callback.search}&code=oauth-fixture`;
}

for (const browserOrigin of ['https://mintea-ai.app', 'https://mintea-seven.vercel.app']) {
  const origin = new URL(browserOrigin).hostname;
  const compatibility = { browserOrigin, siteUrl: 'https://mintea-ai.app', webGoogleSignIn: 'true' };

  test(`an earlier Home sign-in or recovery can finish without a competing return on ${origin}`, async () => {
    for (const recovery of [false, true]) {
      const reader = knownSession('returning');
      const path = recovery ? '/reset-password?code=issued' : '/?code=issued';
      const view = authProvider(path, null, reader, compatibility);
      const verifier = recovery ? 'earlier-verifier/recovery' : 'earlier-verifier';
      view.items.set(`${view.key}-code-verifier`, verifier);
      view.render();
      await tick();
      assert.deepEqual(view.storedCodeExchanges, [['issued', verifier]]);
      assert.equal(view.render().session?.user.id, reader.user.id);
      assert.equal(view.render().isRecoveringPassword, recovery);
      assert.equal(view.items.has(`${view.key}-code-verifier`), false);
      assert.equal(view.items.has(boundaries.webExchangeKey(view.key)), false);
      assert.equal(view.browser.location.href, browserOrigin + (recovery ? '/reset-password' : '/'));
    }
  });

  test(`a delayed Home code cannot take over a newer Google sign-in on ${origin}`, async () => {
    const sharedItems = new Map();
    const launch = authProvider('/sign-in', null, null, { ...compatibility, sharedItems });
    const sharedVerifier = `${launch.key}-code-verifier`;
    sharedItems.set(sharedVerifier, 'earlier-verifier');
    launch.render();
    await tick();
    await launch.render().signInWithProvider('google');
    const attempt = JSON.parse(launch.tabItems.get(`${launch.key}-web-oauth`));
    const reservation = boundaries.webExchangeKey(launch.key);
    assert.equal(sharedItems.get(reservation), attempt.id);
    const earlier = authProvider('/?code=earlier', null, knownSession('old-choice'), { ...compatibility, sharedItems });
    earlier.render();
    await tick();
    assert.deepEqual(earlier.storedCodeExchanges, []);
    assert.equal(earlier.render().session, null);
    assert.equal(earlier.browser.location.href, browserOrigin + '/');
    assert.equal(sharedItems.has(launch.key), false);
    assert.equal(sharedItems.get(reservation), attempt.id);

    const chosen = knownSession('chosen-reader');
    const current = authProvider(webOAuthReturn(launch), null, chosen, {
      ...compatibility, sharedItems, tabStored: launch.tabItems,
    });
    current.render();
    await tick();
    assert.deepEqual(current.oauthExchanges, [['oauth-fixture', attempt.verifier]]);
    assert.deepEqual(current.render().session, chosen);
    assert.deepEqual(JSON.parse(sharedItems.get(launch.key)), chosen);
  });
}

test('an unbound return cannot replace an active web login even for the same reader', async () => {
  const active = knownSession('returning', 2, 'newer-session');
  for (const path of ['/?code=earlier', '/reset-password?code=earlier', '/auth/callback?flow=signup&code=earlier']) {
    const view = authProvider(path, active, knownSession('returning'));
    const proof = `${view.key}-code-verifier`;
    view.items.set(proof, path.startsWith('/reset') ? 'legacy/recovery' : 'legacy');
    const before = new Map(view.items);
    view.render();
    await tick();
    assert.deepEqual(view.storedCodeExchanges, [], path);
    assert.deepEqual(view.items, before, path);
    assert.deepEqual(view.render().session, active, path);
    assert.equal(view.render().isRecoveringPassword, false);
    assert.equal(view.browser.location.searchParams.has('code'), false);
  }
});

test('an unbound return checks for a newer reservation when consuming the verifier', async () => {
  for (const at of ['before', 'during']) {
    const sharedItems = new Map();
    const view = authProvider('/auth/callback?flow=signup&attempt=unknown&code=earlier', null, knownSession('earlier'), {
      sharedItems, afterStorageRead(key) {
        if (at === 'during' && key === proof) sharedItems.set(reservation, 'other-tab');
      },
    });
    const proof = `${view.key}-code-verifier`;
    const reservation = boundaries.webExchangeKey(view.key);
    sharedItems.set(proof, 'legacy');
    if (at === 'before') sharedItems.set(reservation, 'other-tab');
    view.render();
    await tick();
    assert.equal(sharedItems.get(reservation), 'other-tab');
    assert.equal(sharedItems.get(proof), 'legacy');
    assert.deepEqual(view.storedCodeExchanges, []);
    assert.equal(view.render().session, null);
  }
});

test('a delayed legacy reset cannot take a pending password login', async () => {
  const sharedItems = new Map();
  const waiting = Promise.withResolvers();
  const start = Promise.withResolvers();
  const form = authProvider('/sign-in', null, null, {
    sharedItems, beforePasswordSignIn() { start.resolve(); return waiting.promise; },
  });
  const chosen = knownSession('chosen');
  sharedItems.set(`${form.key}-code-verifier`, 'legacy/recovery');
  form.render();
  await tick();
  form.setPasswordSession(chosen);
  const signingIn = form.render().signIn(chosen.user.email, 'Fictional password');
  await start.promise;
  const before = new Map(sharedItems);
  const earlier = authProvider('/reset-password?code=old', null, knownSession('older'), { sharedItems });
  earlier.render();
  await tick();
  const pending = new Map(sharedItems);
  waiting.resolve();
  await signingIn;
  assert.deepEqual(earlier.storedCodeExchanges, []);
  assert.deepEqual(pending, before);
  assert.deepEqual(form.render().session, chosen);
  assert.equal(sharedItems.has(boundaries.webExchangeKey(form.key)), false);
});

test('a superseded legacy exchange cannot sign in after the newer login is canceled', async () => {
  const sharedItems = new Map();
  const reply = Promise.withResolvers();
  const earlier = authProvider('/?code=old', null, knownSession('earlier'), { sharedItems, deferExchange: reply.promise });
  sharedItems.set(`${earlier.key}-code-verifier`, 'legacy');
  earlier.render();
  await tick();
  assert.deepEqual(earlier.storedCodeExchanges, [['old', 'legacy']]);
  const chooser = authProvider('/sign-in', null, null, { sharedItems });
  chooser.render();
  await tick();
  await chooser.render().signInWithProvider('google');
  chooser.render().cancelWebSignIn();
  await tick();
  reply.resolve();
  await tick();
  assert.equal(earlier.render().session, null);
  assert.equal(sharedItems.has(earlier.key), false);
  assert.equal(sharedItems.has(boundaries.webExchangeKey(earlier.key)), false);
});

test('a failed web exchange releases only its own reservation', async () => {
  for (const method of ['legacy', 'google']) {
    for (const replacement of [null, 'other-tab']) {
      const sharedItems = new Map();
      const launch = authProvider('/sign-in', null, null, { sharedItems });
      launch.render();
      await tick();
      if (method === 'google') await launch.render().signInWithProvider('google');
      else sharedItems.set(`${launch.key}-code-verifier`, 'legacy');
      const reply = Promise.withResolvers();
      const view = authProvider(method === 'google' ? webOAuthReturn(launch) : '/?code=expired', null, null, {
        sharedItems, tabStored: launch.tabItems, deferExchange: reply.promise,
      });
      view.render();
      await tick();
      const reservation = boundaries.webExchangeKey(view.key);
      assert.equal(view.oauthExchanges.length + view.storedCodeExchanges.length, 1);
      assert.ok(sharedItems.has(reservation));
      if (replacement) sharedItems.set(reservation, replacement);
      reply.resolve();
      await tick();
      assert.equal(sharedItems.get(reservation) ?? null, replacement);
      assert.equal(sharedItems.has(`${view.key}-code-verifier`), false);
      assert.equal(view.render().session, null);
    }
  }
});

test('an ordinary exchange cannot authorize an earlier reset solely from its path', async () => {
  const view = authProvider('/reset-password?code=old', null, knownSession('earlier'), { exchangeIsRecovery: false });
  view.items.set(`${view.key}-code-verifier`, 'legacy');
  view.render();
  await tick();
  assert.deepEqual(view.storedCodeExchanges, [['old', 'legacy']]);
  assert.equal(view.render().authReturn.outcome, 'failed');
  assert.equal(view.render().session, null);
  assert.equal(view.render().isRecoveringPassword, false);
  assert.deepEqual([...view.items], []);
});

for (const exit of ['unmount', 'navigate']) {
  test(`leaving a Google return by ${exit} prevents a delayed sign-in`, async () => {
    for (const replacement of [null, 'another-attempt']) {
      const sharedItems = new Map();
      const launch = authProvider('/sign-in', null, null, { sharedItems });
      launch.render();
      await tick();
      await launch.render().signInWithProvider('google');
      const reply = Promise.withResolvers();
      const view = authProvider(webOAuthReturn(launch), null, knownSession('late'), {
        sharedItems, tabStored: launch.tabItems, deferExchange: reply.promise,
      });
      view.render();
      await tick();
      const slot = boundaries.webExchangeKey(view.key);
      assert.equal(view.oauthExchanges.length, 1);
      assert.ok(sharedItems.has(slot));
      if (exit === 'unmount') view.unmount();
      else view.visit('/help');
      if (replacement) sharedItems.set(slot, replacement);
      reply.resolve();
      await tick();
      assert.equal(sharedItems.has(view.key), false);
      assert.equal(sharedItems.get(slot) ?? null, replacement);
      if (exit === 'navigate') {
        assert.equal(view.browser.location.pathname, '/help');
        assert.equal(view.render().session, null);
        assert.equal(view.render().authReturn, null);
      }
    }
  });
}

test('Google checks the return again after the storage write completes and before using the code', async () => {
  for (const action of ['stay', 'navigate', 'unmount', 'navigate and start again']) {
    const launch = authProvider('/sign-in', null);
    launch.render();
    await tick();
    await launch.render().signInWithProvider('google');
    const slot = boundaries.webExchangeKey(launch.key);
    const attempt = launch.items.get(slot);
    const complete = Promise.withResolvers();
    // IndexedDB completes its transaction after the synchronous storage write.
    const storage = createWebAuthStorage(() => launch.browser.localStorage, async write => {
      const result = write();
      if (launch.items.has(slot) && launch.items.get(slot) !== attempt) await complete.promise;
      return result;
    });
    const reader = knownSession('returning');
    const view = authProvider(webOAuthReturn(launch), null, reader, {
      sharedItems: launch.items, tabStored: launch.tabItems, nativeStorage: storage,
    });
    view.render();
    await tick();
    assert.ok(attempt && launch.items.has(slot) && launch.items.get(slot) !== attempt);
    assert.equal(view.oauthExchanges.length + view.storedCodeExchanges.length, 0);
    if (action === 'unmount') view.unmount();
    if (action.startsWith('navigate')) view.visit('/help');
    if (action === 'navigate and start again') launch.items.set(slot, 'new-choice');
    complete.resolve();
    await tick();
    assert.equal(view.oauthExchanges.length, action === 'stay' ? 1 : 0, action);
    assert.deepEqual(view.storedCodeExchanges, [], action);
    assert.deepEqual(JSON.parse(launch.items.get(view.key) ?? 'null'), action === 'stay' ? reader : null, action);
    assert.equal(launch.items.get(slot), action === 'navigate and start again' ? 'new-choice' : undefined, action);
  }
});

function withLaunchHistory(view, key = 'original-sign-in') {
  view.browser.performance = { getEntriesByType: () => [{ type: 'navigate' }] };
  view.browser.navigation = {
    currentEntry: { key }, entries: () => [{ key }], removeEventListener() {},
  };
}

test('leaving a Google return before startup finishes never starts an exchange', async () => {
  for (const method of ['google', 'recovery']) {
    const launch = authProvider('/sign-in', null);
    withLaunchHistory(launch);
    launch.render();
    await tick();
    if (method === 'google') await launch.render().signInWithProvider('google');
    const proof = `${launch.key}-code-verifier`;
    launch.items.set(proof, 'earlier/recovery');
    const start = Promise.withResolvers();
    const path = method === 'google' ? webOAuthReturn(launch) : '/reset-password?code=old';
    const view = authProvider(path, null, knownSession('late'), {
      stored: launch.items, tabStored: launch.tabItems, initialize: () => start.promise,
    });
    withLaunchHistory(view);
    view.render();
    await tick();
    view.visit('/help');
    start.resolve({});
    await tick();
    assert.deepEqual(view.oauthExchanges, []);
    assert.deepEqual(view.storedCodeExchanges, []);
    assert.equal(view.items.get(proof), 'earlier/recovery');
    assert.equal(view.items.has(boundaries.webExchangeKey(view.key)), false);
    assert.equal(view.items.has(view.key), false);
    assert.equal(view.render().session, null);
    assert.equal(view.render().authReturn, null);
    assert.equal(view.render().isLoading, false);
  }
});

test('a copied tab cannot cancel the Google chooser in the original tab', async () => {
  for (const navigation of ['navigate', 'reload', 'back_forward', 'unavailable', 'denied', 'stale expiry']) {
    const sharedItems = new Map();
    const launch = authProvider('/sign-in', null, null, { sharedItems });
    launch.render();
    await tick();
    await launch.render().signInWithProvider('google');
    const key = `${launch.key}-web-oauth`;
    const slot = boundaries.webExchangeKey(launch.key);
    const attempt = JSON.parse(launch.tabItems.get(key));
    assert.equal(sharedItems.get(slot), attempt.id);
    assert.deepEqual(JSON.parse(sharedItems.get(`${key}-deadline`)), { id: attempt.id, expiresAt: attempt.expiresAt });
    // A new window can inherit a snapshot of the opener's sessionStorage.
    const copy = authProvider('/sign-in', null, null, { sharedItems, tabStored: launch.tabItems });
    if (navigation === 'stale expiry') {
      copy.tabItems.set(key, JSON.stringify({ ...attempt, expiresAt: 0 }));
    } else if (navigation !== 'unavailable') {
      copy.browser.performance = { getEntriesByType(type) {
        if (navigation === 'denied') throw new Error('Navigation timing unavailable');
        return type === 'navigation' ? [{ type: navigation }] : [];
      } };
    }
    copy.render();
    await tick();
    assert.equal(copy.tabItems.has(key), false);
    assert.equal(copy.render().session, null);
    copy.render().cancelWebSignIn();
    await tick();
    assert.equal(sharedItems.get(slot), attempt.id, navigation);
    const reader = knownSession('original');
    const returned = authProvider(webOAuthReturn(launch), null, reader, { sharedItems, tabStored: launch.tabItems });
    returned.render();
    await tick();
    assert.deepEqual(returned.oauthExchanges, [['oauth-fixture', attempt.verifier]]);
    assert.deepEqual(returned.render().session, reader);
    assert.equal(sharedItems.has(slot), false);
    assert.equal(sharedItems.has(`${key}-deadline`), false);
  }
});

test('a copied tab can release a matching expired Google chooser', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const sharedItems = new Map();
  const launch = authProvider('/sign-in', null, null, { sharedItems });
  launch.render();
  await tick();
  await launch.render().signInWithProvider('google');
  const key = `${launch.key}-web-oauth`;
  const slot = boundaries.webExchangeKey(launch.key);
  const attempt = JSON.parse(launch.tabItems.get(key));
  assert.equal(sharedItems.get(slot), attempt.id);
  t.mock.timers.tick(attempt.expiresAt - Date.now());
  const copy = authProvider('/sign-in', null, null, { sharedItems, tabStored: launch.tabItems });
  copy.render();
  await tick();
  assert.equal(sharedItems.has(slot), false);
  assert.equal(sharedItems.has(`${key}-deadline`), false);
  assert.equal(copy.tabItems.has(key), false);
  assert.equal(copy.render().session, null);
});

test('Back reloading the form drops its proof and leaves a live chooser alone until expiry', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  for (const replacement of [null, 'another-tab']) {
    const sharedItems = new Map();
    const launch = authProvider('/sign-in', null, null, { sharedItems });
    launch.render();
    await tick();
    const proof = `${launch.key}-code-verifier`;
    const slot = boundaries.webExchangeKey(launch.key);
    sharedItems.set(proof, 'legacy');
    await launch.render().signInWithProvider('google');
    const id = sharedItems.get(slot);
    assert.ok(id);
    if (replacement) sharedItems.set(slot, replacement);
    const reload = authProvider('/sign-in', null, null, { sharedItems, tabStored: launch.tabItems });
    reload.browser.performance = { getEntriesByType: type => type === 'navigation' ? [{ type: 'back_forward' }] : [] };
    reload.render();
    await tick();
    assert.equal(reload.tabItems.has(`${launch.key}-web-oauth`), false);
    assert.equal(sharedItems.get(slot), replacement ?? id);
    assert.equal(sharedItems.get(proof), 'legacy');
    t.mock.timers.tick(10 * 60_000 - 1);
    const premature = authProvider('/?code=old', null, knownSession('reader'), { sharedItems });
    premature.render();
    await tick();
    assert.deepEqual(premature.storedCodeExchanges, []);
    assert.equal(sharedItems.get(proof), 'legacy');
    assert.equal(sharedItems.get(slot), replacement ?? id);
    t.mock.timers.tick(1);
    const earlier = authProvider('/?code=old', null, knownSession('reader'), { sharedItems });
    earlier.render();
    await tick();
    assert.equal(earlier.storedCodeExchanges.length, replacement ? 0 : 1);
    assert.equal(sharedItems.get(slot) ?? null, replacement);
    if (!replacement) assert.equal(sharedItems.has(`${launch.key}-web-oauth-deadline`), false);
  }
});

test('a copied tab can deliberately begin a new Google sign-in without an older return taking it over', async () => {
  const sharedItems = new Map();
  const first = authProvider('/sign-in', null, null, { sharedItems });
  first.render();
  await tick();
  await first.render().signInWithProvider('google');
  const copy = authProvider('/sign-in', null, null, { sharedItems, tabStored: first.tabItems });
  copy.render();
  await tick();
  await copy.render().signInWithProvider('google');
  const slot = boundaries.webExchangeKey(first.key);
  const key = `${first.key}-web-oauth`;
  const current = JSON.parse(copy.tabItems.get(key));
  assert.notEqual(current.id, JSON.parse(first.tabItems.get(key)).id);
  const old = authProvider(webOAuthReturn(first), null, knownSession('older'), { sharedItems, tabStored: first.tabItems });
  old.render();
  await tick();
  assert.deepEqual(old.oauthExchanges, []);
  assert.equal(old.render().session, null);
  assert.equal(sharedItems.get(slot), current.id);
  assert.equal(JSON.parse(sharedItems.get(`${key}-deadline`)).id, current.id);
  const chosen = knownSession('newer');
  const completed = authProvider(webOAuthReturn(copy), null, chosen, { sharedItems, tabStored: copy.tabItems });
  completed.render();
  await tick();
  assert.deepEqual(completed.oauthExchanges, [['oauth-fixture', current.verifier]]);
  assert.deepEqual(completed.render().session, chosen);
  assert.equal(sharedItems.has(slot), false);
  assert.equal(sharedItems.has(`${key}-deadline`), false);
});

test('a copied tab can replace a Google chooser with password sign-in or an email request', async () => {
  for (const action of ['password', 'reset', 'rejected reset']) {
    const sharedItems = new Map();
    const launch = authProvider('/sign-in', null, null, { sharedItems });
    launch.render();
    await tick();
    await launch.render().signInWithProvider('google');
    const slot = boundaries.webExchangeKey(launch.key);
    const deadline = boundaries.webChooserDeadlineKey(launch.key);
    const copy = authProvider(action === 'password' ? '/sign-in' : '/forgot-password', null, null, {
      sharedItems, tabStored: launch.tabItems,
      ...(action === 'rejected reset' && { resetRequest: () => ({
        error: { status: 429, code: 'over_email_send_rate_limit', message: 'Rate limit' },
      }) }),
    });
    copy.render();
    await tick();
    assert.ok(sharedItems.has(slot) && sharedItems.has(deadline), action);
    const reader = knownSession('chosen');
    if (action === 'password') {
      copy.setPasswordSession(reader);
      await copy.render().signIn(reader.user.email, 'Fictional password');
      assert.deepEqual(copy.render().session, reader);
    } else {
      const request = copy.render().requestPasswordReset(reader.user.email);
      if (action === 'reset') await request;
      else await assert.rejects(request, /too many attempts/i);
      assert.equal(sharedItems.has(`${copy.key}-code-verifier`), action === 'reset');
    }
    assert.equal(sharedItems.has(slot), false, action);
    assert.equal(sharedItems.has(deadline), false, action);
    const before = new Map(sharedItems);
    const late = authProvider(webOAuthReturn(launch), null, knownSession('older'), {
      sharedItems, tabStored: launch.tabItems,
    });
    late.render();
    await tick();
    assert.deepEqual(late.oauthExchanges, [], action);
    assert.deepEqual(sharedItems, before, action);
  }
});

test('a rejected email retry from a copied Google tab keeps only the previously issued email usable', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  for (const kind of ['reset', 'confirmation']) {
    const sharedItems = new Map();
    const reader = knownSession('reader');
    let issued;
    const send = view => kind === 'reset' ? view.render().requestPasswordReset(reader.user.email)
      : view.render().resendConfirmation(reader.user.email);
    const first = authProvider('/sign-in', null, null, {
      sharedItems, resetVerifier: 'first-verifier/recovery',
      confirmationHttp: url => {
        issued = new URL(url).searchParams.get('redirect_to');
        return Response.json({});
      },
    });
    first.render();
    await tick();
    await send(first);
    const link = new URL(kind === 'reset' ? first.calls[0][1] : issued);
    const key = first.key + '-code-verifier';
    const original = sharedItems.get(key);
    assert.ok(original);
    t.mock.timers.tick(flow.CONFIRMATION_RESEND_DELAY_MS);
    await first.render().signInWithProvider('google');
    const slot = boundaries.webExchangeKey(first.key);
    const deadline = boundaries.webChooserDeadlineKey(first.key);
    const retry = authProvider('/sign-in', null, null, {
      sharedItems, tabStored: first.tabItems,
      resetRequest: () => ({ error: { status: 429, message: 'Rate limited' } }),
      confirmationHttp: () => new Response('Rate limited', { status: 429 }),
    });
    retry.render();
    await tick();
    assert.equal(JSON.parse(sharedItems.get(deadline)).id, sharedItems.get(slot));
    await assert.rejects(send(retry), /too many attempts/i);
    assert.equal(sharedItems.has(slot), false);
    assert.equal(sharedItems.has(deadline), false);
    assert.equal(sharedItems.get(key), original, kind);

    const late = authProvider(webOAuthReturn(first), null, knownSession('older'), { sharedItems, tabStored: first.tabItems });
    late.render();
    await tick();
    assert.deepEqual(late.oauthExchanges, []);
    assert.equal(late.render().session, null);
    link.searchParams.set('code', 'original-email-code');
    const returned = authProvider(link.pathname + link.search, null, reader, { sharedItems });
    returned.render();
    await tick();
    assert.deepEqual(returned.storedCodeExchanges, [['original-email-code', original]], kind);
    assert.equal(returned.render().authReturn?.outcome, 'success');
  }
});

test('an email retry cannot mistake another reservation for a Google chooser', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  for (const state of ['missing', 'mismatched', 'malformed', 'changed during preparation']) {
    const sharedItems = new Map();
    const first = authProvider('/forgot-password', null, null, { sharedItems });
    first.render();
    await tick();
    await first.render().requestPasswordReset('reader@example.test');
    t.mock.timers.tick(flow.CONFIRMATION_RESEND_DELAY_MS);
    const slot = boundaries.webExchangeKey(first.key);
    const deadline = boundaries.webChooserDeadlineKey(first.key);
    const id = randomUUID();
    sharedItems.set(slot, id);
    if (state !== 'missing') sharedItems.set(deadline, JSON.stringify({
      id: state === 'mismatched' ? randomUUID() : id, expiresAt: state === 'malformed' ? 0 : Date.now() + 1000,
    }));
    const retry = authProvider('/forgot-password', null, null, {
      sharedItems, beforeResetVerifier() {
        if (state === 'changed during preparation') sharedItems.delete(deadline);
      },
      resetRequest: () => ({ error: { status: 429, message: 'Rate limited' } }),
    });
    retry.render();
    await tick();
    const request = retry.render().requestPasswordReset('reader@example.test');
    if (state === 'changed during preparation') {
      await assert.rejects(request, /changed/i);
      assert.equal(retry.calls.length, 0);
      assert.equal(sharedItems.get(slot), id);
      assert.ok(sharedItems.has(first.key + '-code-verifier'));
    } else {
      await assert.rejects(request, /too many attempts/i);
      assert.equal(sharedItems.has(first.key + '-code-verifier'), false, state);
    }
  }
});

test('a confirmation resend stops if a chooser deadline changes before reserving the browser', async () => {
  const sharedItems = new Map();
  const first = authProvider('/sign-in', null, null, { sharedItems });
  first.render();
  await tick();
  await first.render().resendConfirmation('reader@example.test');
  const proof = first.key + '-code-verifier';
  const original = sharedItems.get(proof);
  assert.ok(original);
  await first.render().signInWithProvider('google');
  const slot = boundaries.webExchangeKey(first.key);
  const deadline = boundaries.webChooserDeadlineKey(first.key);
  const id = sharedItems.get(slot);
  assert.equal(JSON.parse(sharedItems.get(deadline)).id, id);
  let sending = false;
  const retry = authProvider('/sign-in', null, null, {
    sharedItems, tabStored: first.tabItems,
    afterStorageRead(key) {
      if (sending && key === deadline) {
        sending = false;
        sharedItems.set(deadline, '{');
      }
    },
  });
  retry.render();
  await tick();
  sending = true;
  await assert.rejects(retry.render().resendConfirmation('reader@example.test'), /changed/i);
  assert.equal(retry.calls.length, 0);
  assert.equal(sharedItems.get(proof), original);
  assert.equal(sharedItems.get(slot), id);
  assert.equal(sharedItems.get(deadline), '{');
});

test('an expired chooser cannot free a changed reservation while checking an older return', async () => {
  for (const change of ['other login', 'updated deadline', 'invalid', 'missing']) {
    const sharedItems = new Map();
    const slot = boundaries.webExchangeKey('sb-project-auth-token');
    const deadline = 'sb-project-auth-token-web-oauth-deadline';
    const proof = 'sb-project-auth-token-code-verifier';
    sharedItems.set(slot, 'old');
    sharedItems.set(proof, 'verifier');
    if (change !== 'missing') sharedItems.set(deadline, change === 'invalid' ? '{' : JSON.stringify({ id: 'old', expiresAt: 1 }));
    const view = authProvider('/?code=old', null, knownSession('reader'), {
      sharedItems,
      afterStorageRead: (key) => {
        if (key !== deadline) return;
        if (change === 'other login') sharedItems.set(slot, 'new');
        if (change === 'updated deadline') sharedItems.set(deadline, JSON.stringify({ id: 'old', expiresAt: Date.now() + 1000 }));
      },
    });
    view.render();
    await tick();
    assert.deepEqual(view.storedCodeExchanges, [], change);
    assert.equal(view.render().session, null, change);
    assert.equal(sharedItems.get(proof), 'verifier', change);
    assert.equal(sharedItems.get(slot), change === 'other login' ? 'new' : 'old', change);
  }
});

test('Google sign-in started before the email-only cutover completes on both web origins', async (t) => {
  const siteUrl = 'https://mintea-ai.app';
  const destination = flow.accountDeletionReviewPath;
  for (const browserOrigin of [siteUrl, 'https://mintea-seven.vercel.app']) {
    await t.test(new URL(browserOrigin).hostname, async () => {
      const options = { browserOrigin, siteUrl };
      const launch = authProvider(destination, null, null, { ...options, webGoogleSignIn: 'true' });
      launch.render();
      await tick();
      openTaskSignIn(launch);
      assert.deepEqual(launch.render().providers, ['google']);
      await launch.render().signInWithProvider('google');
      const [authorization] = launch.authorizations;
      const redirect = new URL(authorization.options.redirectTo);
      const oauthKey = `${launch.key}-web-oauth`;
      const attempt = JSON.parse(launch.tabItems.get(oauthKey));
      assert.equal(redirect.origin, browserOrigin);
      assert.equal(redirect.searchParams.get('attempt'), attempt.id);

      const existing = knownSession('returning-google-reader');
      const reader = { ...existing, user: { ...existing.user, app_metadata: { provider: 'google' } } };
      const returned = authProvider(webOAuthReturn(launch), null, reader, {
        ...options, webGoogleSignIn: 'false', familyScope: launchFamily,
        sharedItems: launch.items, tabStored: launch.tabItems,
      });
      returned.render();
      await tick();
      const auth = returned.render();
      assert.deepEqual(auth.providers, []);
      assert.deepEqual(returned.authorizations, []);
      assert.deepEqual(returned.oauthExchanges, [['oauth-fixture', attempt.verifier]]);
      assert.deepEqual(auth.session, reader);
      assert.equal(auth.authReturn?.outcome, 'success');
      assert.deepEqual(JSON.parse(returned.items.get(returned.key)), reader);
      assert.equal(returned.browser.location.href, `${browserOrigin}/auth/callback?flow=oauth`);
      assert.equal(returned.tabItems.has(oauthKey), false);
      assert.equal(auth.finishAuthTask('different-reader'), null);
      assert.deepEqual(auth.finishAuthTask(reader.user.id), { path: destination });
      assert.deepEqual(auth.finishAuthTask(reader.user.id), { path: null });
      assert.equal(returned.tabItems.has('mintea.auth-task'), false);
    });
  }
});

test('rejecting a mixed Google return releases only its own slot and preserves email recovery', async () => {
  for (const replacement of [false, true]) {
    for (const suffix of ['&provider_token=fixture', '#provider_refresh_token=fixture']) {
      const launch = authProvider('/sign-in', null);
      launch.render();
      await tick();
      await launch.render().signInWithProvider('google');
      const slot = boundaries.webExchangeKey(launch.key);
      const proof = `${launch.key}-code-verifier`;
      const saved = launch.items;
      assert.ok(saved.has(slot));
      saved.set(proof, 'earlier/recovery');
      if (replacement) saved.set(slot, 'other-tab');
      const view = authProvider(webOAuthReturn(launch) + suffix, null, knownSession('unexpected'), {
        sharedItems: saved, tabStored: launch.tabItems,
      });
      view.render();
      await tick();
      assert.equal(view.browser.location.search, '?flow=oauth');
      assert.equal(view.browser.location.hash, '');
      assert.equal(view.render().authReturn?.outcome, 'failed');
      assert.deepEqual(view.oauthExchanges, []);
      assert.deepEqual(view.storedCodeExchanges, []);
      assert.equal(view.render().session, null);
      assert.equal(saved.has(view.key), false);
      assert.equal(saved.get(proof), 'earlier/recovery');
      assert.equal(saved.get(slot), replacement ? 'other-tab' : undefined);
      const reset = authProvider('/reset-password?code=earlier', null, knownSession('intended'), { sharedItems: saved });
      reset.render();
      await tick();
      assert.equal(reset.storedCodeExchanges.length, replacement ? 0 : 1);
      assert.equal(reset.render().isRecoveringPassword, !replacement);
      assert.equal(saved.get(slot), replacement ? 'other-tab' : undefined);
      assert.equal(saved.has(proof), replacement);
    }
  }
});

test('a matching Google attempt cannot exchange a code accompanied by a provider token', async () => {
  const launch = authProvider('/sign-in', null);
  launch.render();
  await tick();
  await launch.render().signInWithProvider('google');
  const path = webOAuthReturn(launch);
  const returned = knownSession('returning');
  const { verifier } = JSON.parse(launch.tabItems.get(`${launch.key}-web-oauth`));
  for (const suffix of ['&provider_token=fixture', '#provider_refresh_token=fixture', '']) {
    const view = authProvider(path + suffix, null, returned, { stored: launch.items, tabStored: launch.tabItems });
    view.render();
    await tick();
    const auth = view.render();
    assert.equal(view.browser.location.search, '?flow=oauth');
    assert.equal(view.browser.location.hash, '');
    assert.deepEqual(view.oauthExchanges, suffix ? [] : [['oauth-fixture', verifier]]);
    assert.deepEqual(view.storedCodeExchanges, []);
    assert.equal(auth.authReturn?.outcome, suffix ? 'failed' : 'success');
    assert.deepEqual(auth.session, suffix ? null : returned);
    assert.deepEqual(JSON.parse(view.items.get(view.key) ?? 'null'), auth.session);
  }
});

test('a declined Google account choice restores only the matching browser switch prompt', async () => {
  for (const switching of [true, false]) {
    const launch = authProvider(switching ? '/sign-in?status=switch-account' : '/sign-in', null);
    launch.render();
    await tick();
    await launch.render().signInWithProvider('google', null, switching);
    const callback = new URL(launch.authorizations[0].options.redirectTo);
    assert.deepEqual([...callback.searchParams.keys()], ['flow', 'attempt']);
    const path = `${callback.pathname}${callback.search}&error=access_denied`;
    for (const matchingTab of [true, false]) {
      const retry = authProvider(path, null, null, {
        stored: launch.items, tabStored: matchingTab ? launch.tabItems : [],
      });
      retry.render();
      await tick();
      const auth = retry.render();
      assert.equal(auth.session, null);
      assert.equal(auth.authReturn.outcome, 'failed');
      assert.equal(auth.authReturn.retryAccountSwitch, switching && matchingTab ? true : undefined);
      assert.deepEqual(retry.oauthExchanges, []);
      assert.equal(retry.items.has(boundaries.webExchangeKey(retry.key)), !matchingTab);
    }
  }
});

test('a web OAuth return cannot replace a browser session that is already active', async () => {
  const launch = authProvider('/sign-in', null);
  launch.render();
  await tick();
  await launch.render().signInWithProvider('google');
  const replacement = knownSession('replacement');
  for (const suffix of ['', '&provider_refresh_token=fixture', '#provider_token=fixture']) {
    const view = authProvider(webOAuthReturn(launch) + suffix, replacement, knownSession('old-oauth'), {
      stored: launch.items, tabStored: launch.tabItems,
    });
    view.items.set(`${view.key}-code-verifier`, 'replacement-recovery-verifier');
    view.render();
    await tick();
    assert.equal(view.browser.location.search, '?flow=oauth');
    assert.equal(view.browser.location.hash, '');
    assert.equal(view.render().session.user.id, replacement.user.id);
    assert.deepEqual(view.oauthExchanges, []);
    assert.deepEqual(view.storedCodeExchanges, []);
    assert.deepEqual(view.calls, []);
    assert.equal(view.items.get(`${view.key}-code-verifier`), 'replacement-recovery-verifier');
  }
});

test('a replacement login wins a web OAuth race even without Web Locks', async () => {
  const launch = authProvider('/sign-in', null);
  launch.render();
  await tick();
  await launch.render().signInWithProvider('google');
  const replacement = knownSession('replacement');
  for (const stage of ['after bootstrap', 'after preflight', 'during exchange', 'during write']) {
    const exchange = Promise.withResolvers();
    let writes = 0;
    const view = authProvider(webOAuthReturn(launch), null, knownSession('old-oauth'), {
      stored: launch.items, tabStored: launch.tabItems,
      afterSessionRead: () => { if (stage === 'after bootstrap') replace(); },
      beforeOAuthExchange: () => { if (stage === 'after preflight') replace(); },
      deferExchange: exchange.promise,
      beforeStorageWrite: () => { if (stage === 'during write' && ++writes === 2) replace(); },
    });
    function replace() {
      view.store(replacement);
      view.items.set(`${view.key}-code-verifier`, 'replacement-recovery-verifier');
    }
    view.render();
    await tick();
    assert.equal(view.oauthExchanges.length, stage === 'after bootstrap' ? 0 : 1, stage);
    if (stage === 'during exchange') replace();
    exchange.resolve();
    await tick();
    assert.deepEqual(JSON.parse(view.items.get(view.key)), replacement, stage);
    assert.equal(view.items.get(`${view.key}-code-verifier`), 'replacement-recovery-verifier', stage);
    assert.equal(view.render().authReturn.outcome, 'failed', stage);
  }
});

test('Back, a replacement sign-in and restarting OAuth retire only the old browser attempt', async () => {
  const reader = knownSession('oauth-reader');
  for (const exit of ['Back restores form', 'Back reloads form', 'password', 'recovery', 'new OAuth']) {
    const launch = authProvider('/sign-in', null);
    launch.render();
    await tick();
    await launch.render().signInWithProvider('google');
    const callback = webOAuthReturn(launch);
    let signIn = launch;
    if (exit === 'Back restores form') launch.render().cancelWebSignIn();
    else if (exit === 'Back reloads form') {
      signIn = authProvider('/sign-in', null, null, { stored: launch.items, tabStored: launch.tabItems });
      signIn.render();
      await tick();
    } else if (exit === 'password') {
      launch.setPasswordSession(knownSession('replacement'));
      await launch.render().signIn('replacement@example.test', 'Fictional password');
      launch.store(null); // The old authorization stays retired after this session ends.
    } else if (exit === 'recovery') await launch.render().requestPasswordReset('replacement@example.test');
    else await launch.render().signInWithProvider('google');

    await tick();
    const reserved = exit === 'Back reloads form' || exit === 'new OAuth';
    assert.equal(signIn.items.has(boundaries.webExchangeKey(launch.key)), reserved, exit);
    assert.equal(signIn.items.has(boundaries.webChooserDeadlineKey(launch.key)), reserved, exit);
    const view = authProvider(callback, null, reader, { stored: signIn.items, tabStored: signIn.tabItems });
    view.render();
    await tick();
    assert.equal(view.render().session, null, exit);
    assert.deepEqual(view.oauthExchanges, [], exit);
    assert.deepEqual(view.calls, [], exit);
    assert.equal(view.items.get(`${view.key}-code-verifier`), exit === 'recovery' ? 'recovery-verifier' : undefined, exit);
    assert.equal(view.tabItems.get(`${view.key}-web-oauth`), exit === 'new OAuth' ? signIn.tabItems.get(`${view.key}-web-oauth`) : undefined, exit);
    if (exit === 'new OAuth') {
      const current = authProvider(webOAuthReturn(launch, 1), null, reader, { stored: view.items, tabStored: view.tabItems });
      current.render();
      await tick();
      assert.equal(current.render().session.user.id, reader.user.id);
    }
  }
});

test('Google and email confirmation each preserve their family invitation', async () => {
  const confirmationInvite = 'a'.repeat(64);
  const googleInvite = 'b'.repeat(64);
  const launch = authProvider('/sign-in', null);
  launch.render();
  await tick();
  assert.equal((await launch.render().signUp('reader@example.test', 'Fictional password', randomUUID(), confirmationInvite)).status,
    'confirmation-required');
  const confirmation = new URL(launch.calls[0][1]);
  const confirmationIntent = launch.items.get('mintea.auth-intent');
  await launch.render().signInWithProvider('google', googleInvite);
  assert.equal(launch.items.get('mintea.auth-intent'), confirmationIntent);
  assert.equal(launch.items.get(`${launch.key}-code-verifier`), 'confirmation-verifier');
  assert.equal(webOAuthReturn(launch).includes(googleInvite), false);

  const google = authProvider(webOAuthReturn(launch), null, knownSession('google'), { stored: launch.items, tabStored: launch.tabItems });
  google.render();
  await tick();
  assert.equal(google.render().authReturn.invite, googleInvite);
  assert.equal(google.items.get(`${launch.key}-code-verifier`), 'confirmation-verifier');
  const confirmed = authProvider(`${confirmation.pathname}${confirmation.search}&code=confirm-fixture`, null, knownSession('confirmed'),
    { stored: launch.items });
  confirmed.render();
  await tick();
  assert.equal(confirmed.render().session.user.id, 'confirmed');
  assert.equal(confirmed.render().authReturn.invite, confirmationInvite);
  assert.deepEqual(confirmed.calls, [['confirm-fixture', 'https://mintea-seven.vercel.app/auth/callback?flow=signup']]);
});

test('web confirmation sends the configured site callback only from an approved browser', async () => {
  const siteUrl = 'https://mintea.example.com';
  const email = 'reader@example.test';
  const launch = authProvider('/sign-in', null, null, { browserOrigin: siteUrl, siteUrl });
  launch.render();
  await tick();
  await launch.render().resendConfirmation(email);
  const returnUrl = new URL(launch.calls[0][1]);
  assert.equal(returnUrl.origin, siteUrl);
  assert.equal(returnUrl.pathname, '/auth/callback');
  assert.equal(returnUrl.searchParams.get('flow'), 'signup');
  assert.ok(returnUrl.searchParams.get('attempt'));

  const other = authProvider('/sign-in', null, null, { browserOrigin: 'https://other.example.com', siteUrl });
  other.render();
  await tick();
  await assert.rejects(other.render().resendConfirmation(email), /open the published Mintea site/i);
  assert.deepEqual(other.calls, []);
  assert.equal(other.items.has(`${other.key}-code-verifier`), false);
});

test('an old email return cannot carry its family invitation across a confirmed account switch', async () => {
  for (const platform of ['web', 'ios', 'android']) {
    for (const flow of ['signup', 'recovery']) {
      const label = `${platform} ${flow}`;
      const invite = 'a'.repeat(64);
      const starting = authProvider('/sign-in', null, null, { platform });
      starting.render();
      await tick();
      const email = 'invited@example.test';
      if (flow === 'signup') await starting.render().resendConfirmation(email, invite);
      else await starting.render().requestPasswordReset(email, invite);
      const link = new URL(starting.calls.at(-1)[1]);
      link.searchParams.set('code', 'older-email-return');
      const first = knownSession('first');
      starting.setPasswordSession(first);
      await starting.render().signIn(first.user.email, 'Fictional password');
      const current = starting.render();
      await current.authTask.endSession('switch-account', current.signOut);
      assert.equal(starting.render().authTask.signInStatus(), 'switch-account', label);

      const returned = platform === 'web'
        ? authProvider(link.pathname + link.search, null, knownSession('previous'), { stored: starting.items, tabStored: starting.tabItems })
        : starting;
      if (platform === 'web') returned.render();
      else returned.link(link.href);
      await tick();
      const failed = returned.render();
      assert.equal(failed.authReturn?.outcome, 'failed', label);
      assert.equal(failed.authReturn?.invite, null, label);
      assert.equal(failed.session, null, label);
      assert.deepEqual(returned.storedCodeExchanges, [], label);
      assert.equal(returned.items.has('mintea.auth-intent'), false, label);
    }
  }
});

test('the provider retires an old data client and can clear current credentials offline', async () => {
  const first = knownSession('first');
  const next = knownSession('next');
  const view = authProvider('/dashboard', first);
  view.render();
  await tick();
  const prior = view.render();
  assert.equal(await prior.client.accessToken(), first.access_token);
  view.store(next);
  await assert.rejects(prior.client.accessToken(), /session changed/);
  view.signIn(next);
  const current = view.render();
  assert.equal(await current.client.accessToken(), next.access_token);
  view.items.set(`${view.key}-code-verifier`, 'pending-verifier');
  view.items.set('mintea.auth-signed-in-reset', 'pending-reset');
  view.disconnect();
  await current.signOut();
  assert.deepEqual(view.revocations, []);
  assert.equal(view.render().session, null);
  assert.equal(view.items.has(view.key), false);
  assert.equal(view.items.has(`${view.key}-code-verifier`), false);
  assert.equal(view.items.has('mintea.auth-signed-in-reset'), false);
  await assert.rejects(current.client.accessToken(), /session changed/);
});

test('a sign-out queued before a new login cannot clear the replacement session or its verifier', async () => {
  const view = authProvider('/settings', knownSession('first'));
  view.render();
  await tick();
  const prior = view.render();
  const signOut = prior.signOut();
  const next = knownSession('next');
  view.signIn(next);
  view.items.set(`${view.key}-code-verifier`, 'new-verifier');
  await assert.rejects(signOut, /session changed/);
  assert.equal(view.render().session.user.id, 'next');
  assert.equal(view.items.get(`${view.key}-code-verifier`), 'new-verifier');
});

test('earlier provider login cannot reintroduce extra credentials on startup or a broadcast', async () => {
  for (const platform of ['web', 'ios', 'android']) {
    const login = knownSession('first');
    const earlier = { ...login, provider_token: 'old-access', provider_refresh_token: 'old-refresh' };
    const view = authProvider('/settings', earlier, null, { platform });
    view.render();
    await tick();
    assert.deepEqual(view.render().session, login);
    const rotated = knownSession('first', 1, boundaries.localSessionId(login));
    view.receive('TOKEN_REFRESHED', { ...rotated, provider_token: 'separate' });
    await tick();
    assert.deepEqual(view.render().session, rotated);
  }
});

test('earlier provider login remains forgettable offline without exposing it or removing another login', async () => {
  for (const platform of ['web', 'ios', 'android']) {
    for (const interrupted of [true, false]) {
      const init = Promise.withResolvers();
      const earlier = {
        ...knownSession('first'), expires_at: 1, provider_token: 'old-access', provider_refresh_token: 'old-refresh',
      };
      const view = authProvider('/settings', earlier, null, {
        platform, startOffline: true, initialize: interrupted ? () => init.promise : async () => { throw Error('Offline'); },
        getSessionResult: async () => { throw Error('Offline'); },
      });
      view.render();
      await tick();
      const state = view.render();
      assert.equal(state.session, null);
      assert.equal(state.queryViewer, null);
      assert.equal(state.signInRestore?.canForget, true);
      if (interrupted) {
        const replacement = knownSession('replacement');
        view.store(replacement);
        await assert.rejects(state.signInRestore.forget(), /could not forget/i);
        assert.deepEqual(JSON.parse(view.items.get(view.key)), replacement);
        init.resolve({});
        await tick();
      } else {
        await state.signInRestore.forget();
        assert.equal(view.items.has(view.key), false);
        assert.equal(view.render().signInRestore, null);
      }
      assert.deepEqual(view.revocations, []);
    }
  }
});

test('offline relaunch can forget a saved sign-in before SDK initialization completes', async () => {
  for (const platform of ['web', 'ios']) {
    const init = Promise.withResolvers();
    const expired = { ...knownSession('first'), expires_at: 1 };
    const view = authProvider('/settings', expired, null, { platform, startOffline: true, initialize: () => init.promise });
    view.items.set(`${view.key}-code-verifier`, 'old-verifier');
    view.render();
    await tick();
    const waiting = view.render();
    assert.equal(waiting.session, null);
    assert.equal(waiting.queryViewer, null);
    assert.equal(waiting.signInRestore?.canForget, true);
    const refreshed = knownSession('first', 1);
    // Renewal may have reached disk immediately before the user confirms.
    view.store(refreshed);
    await waiting.signInRestore.forget();
    assert.equal(view.items.has(view.key), false);
    assert.equal(view.items.has(`${view.key}-code-verifier`), false);
    assert.equal(view.render().isLoading, false);
    assert.equal(view.render().signInRestore, null);
    const replacement = knownSession('next');
    view.setPasswordSession(replacement);
    await view.render().signIn(replacement.user.email, 'fixture-password');
    view.notify('TOKEN_REFRESHED', refreshed);
    view.notify('SIGNED_OUT', null);
    init.resolve({});
    await tick();
    assert.equal(view.render().session.access_token, replacement.access_token);
    assert.equal(JSON.parse(view.items.get(view.key)).access_token, replacement.access_token);
    assert.deepEqual(view.revocations, []);
  }
});

test('a stalled bootstrap can offer local forget even when the browser reports a connection', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const init = Promise.withResolvers();
  const view = authProvider('/settings', knownSession('first'), null, { initialize: () => init.promise });
  view.render();
  await tick();
  assert.equal(view.render().signInRestore, null);
  t.mock.timers.tick(1_500);
  assert.equal(view.render().signInRestore?.canForget, true);
  await view.render().signInRestore.forget();
  assert.equal(view.items.has(view.key), false);
  init.resolve({});
  await tick();
  assert.equal(view.render().session, null);
});

test('native startup offers bounded retry while exit-warning or credential storage is still unreadable', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const stage of ['exit warning', 'keystore']) {
    const pending = Promise.withResolvers();
    const reader = knownSession('reader', 0, randomUUID());
    const raw = JSON.stringify(reader);
    const key = 'sb-project-auth-token';
    const storage = {
      getItem: async (name) => name === key ? raw : null,
      setItem: async () => assert.fail('Startup must not write the saved credential.'),
      removeItem: async () => assert.fail('Startup must not remove the saved credential.'),
    };
    const view = authProvider('/settings', null, null, {
      platform: 'ios',
      nativeStorage: { ...storage, inspectStoredSession: stage === 'keystore' ? () => pending.promise : async () => raw },
      nativeExitWarning: stage === 'exit warning' ? createNativeExitWarning({ ...storage, getItem: () => pending.promise }, key) : undefined,
    });
    view.render();
    await tick();
    t.mock.timers.tick(1_500);
    const waiting = view.render();
    assert.equal(waiting.signInRestore.startingUp, true, stage);
    assert.equal(waiting.signInRestore.canForget, false, stage);
    assert.equal(waiting.session, null, stage);
    assert.equal(waiting.queryViewer, null, stage);
    await assert.rejects(waiting.signInRestore.forget(), /storage is unavailable/i);
    const retry = assert.rejects(waiting.signInRestore.retry(), /still waiting/i);
    t.mock.timers.tick(1_500);
    await retry;
    pending.resolve(stage === 'keystore' ? raw : `switch:${boundaries.localSessionId(reader)}`);
    await tick();
    assert.equal(view.render().signInRestore, null, stage);
    assert.deepEqual(view.render().session, reader, stage);
    if (stage === 'exit warning') {
      assert.equal(view.render().verificationExit, 'failed');
      assert.equal(view.render().retryingAccountSwitch, true);
      assert.equal(view.render().queryViewer, null);
    }
  }
});

function nativeStartupStorage() {
  const key = 'sb-project-auth-token';
  const warning = key + '.session-v2.exit';
  const secure = new Map();
  const legacy = new Map();
  const blocked = new Set();
  function storage(values) {
    return {
      async getItem(name) {
        if (blocked.has(name)) throw new Error('Device storage locked');
        return values.get(name) ?? null;
      },
      async setItem(name, value) { values.set(name, value); },
      async removeItem(name) { values.delete(name); },
      activateSignIn(name, value) { values.set(name, value); },
    };
  }
  const nativeStorage = createNativeSessionStorage(storage(secure), storage(legacy));
  const exitWarning = () => createNativeExitWarning(storage(legacy), key);
  return { key, warning, nativeStorage, exitWarning, legacy, blocked };
}

test('a saved native SDK session stays covered when the device locks before startup finishes', async () => {
  for (const platform of ['ios', 'android']) {
    const { key, nativeStorage, exitWarning, warning, legacy, blocked } = nativeStartupStorage();
    const first = knownSession('first', 1, randomUUID());
    const marker = 'switch:' + boundaries.localSessionId(first);
    legacy.set(warning, marker);
    await nativeStorage.setItem(key, JSON.stringify(first));
    const view = authProvider('/settings', null, null, {
      platform, nativeStorage, nativeExitWarning: exitWarning(),
      afterSessionRead() { blocked.add(key); },
    });
    view.render();
    await tick();
    const paused = view.render();
    assert.equal(paused.session, null, platform);
    assert.equal(paused.queryViewer, null, platform);
    assert.equal(paused.signInRestore?.canForget, false, platform);
    await assert.rejects(paused.signInRestore.forget(), /unavailable/i);
    await assert.rejects(paused.signInRestore.retry(), /could not restore/i);
    assert.equal(legacy.get(warning), marker, platform);
    assert.equal(await nativeStorage.getItem(key), null);
    blocked.delete(key);
    await nativeStorage.removeItem(key);
    await paused.signInRestore.retry();
    await tick();
    assert.equal(view.render().session, null);
    assert.equal(view.render().signInRestore, null);
    assert.equal(legacy.has(warning), false);
  }
});

test('a native retry restores an interrupted switch without exposing the original household', async () => {
  const { key, nativeStorage, exitWarning, warning, legacy, blocked } = nativeStartupStorage();
  const reader = knownSession('first', 1, randomUUID());
  await nativeStorage.setItem(key, JSON.stringify(reader));
  legacy.set(warning, 'switch:' + boundaries.localSessionId(reader));
  let lock = true;
  const view = authProvider('/settings', null, null, {
    platform: 'ios', nativeStorage, nativeExitWarning: exitWarning(),
    afterSessionRead() { if (lock) blocked.add(key); },
  });
  view.render();
  await tick();
  const paused = view.render();
  assert.equal(paused.signInRestore?.canForget, false);
  lock = false;
  blocked.clear();
  await paused.signInRestore.retry();
  const covered = view.render();
  assert.equal(covered.signInRestore, null);
  assert.equal(covered.session?.user.id, 'first');
  assert.equal(covered.verificationExit, 'failed');
  assert.equal(covered.retryingAccountSwitch, true);
  assert.equal(covered.queryViewer, null);
  await assert.rejects(covered.client.accessToken(), /session changed/i);
  await covered.authTask.endSession('switch-account', covered.signOut);
  await tick();
  assert.equal(legacy.has(warning), false);
  assert.equal(await nativeStorage.inspectStoredSession(key), null);
  assert.equal(view.render().authTask.signInStatus(), 'switch-account');
});

test('a stale empty native inspection cannot clear a replacement login’s exit warning', async () => {
  const { key, nativeStorage, exitWarning } = nativeStartupStorage();
  const pause = Promise.withResolvers();
  const replacement = knownSession('replacement', 1, randomUUID());
  const nativeExitWarning = exitWarning();
  const inspect = nativeStorage.inspectStoredSession;
  let afterRead = false;
  let paused = false;
  nativeStorage.inspectStoredSession = async (name) => {
    const result = await inspect(name);
    if (name === key && afterRead && !paused) {
      paused = true;
      await pause.promise;
    }
    return result;
  };
  const view = authProvider('/settings', null, null, {
    platform: 'android', nativeStorage, nativeExitWarning, afterSessionRead() { afterRead = true; },
  });
  view.render();
  await tick();
  assert.ok(paused);
  await nativeStorage.setItem(key, JSON.stringify(replacement));
  await nativeExitWarning.mark(boundaries.localSessionId(replacement));
  view.notify('SIGNED_IN', replacement);
  pause.resolve();
  await tick();
  const restored = view.render();
  assert.equal(restored.session?.user.id, 'replacement');
  assert.equal(restored.verificationExit, 'failed');
  assert.equal(restored.queryViewer, null);
  await assert.rejects(restored.client.accessToken(), /session changed/i);
});

test('an unreadable native warning applies to a saved credential and clears only on confirmed absence', async () => {
  for (const scenario of ['empty', 'locked then empty', 'locked then restored', 'SDK failure']) {
    const { key, nativeStorage, exitWarning, warning, blocked } = nativeStartupStorage();
    const first = knownSession('first', 1, randomUUID());
    const replacement = knownSession('replacement', 1, randomUUID());
    if (scenario === 'locked then restored') await nativeStorage.setItem(key, JSON.stringify(first));
    if (scenario.startsWith('locked')) blocked.add(key);
    blocked.add(warning);
    const nativeExitWarning = exitWarning();
    const view = authProvider('/settings', null, null, {
      platform: 'android', nativeStorage, nativeExitWarning,
      initialize: scenario === 'SDK failure' ? async () => { throw new Error('SDK offline'); } : undefined,
    });
    view.render();
    await tick();
    blocked.delete(warning);
    if (scenario.startsWith('locked')) {
      assert.equal(view.render().signInRestore?.canForget, false, scenario);
      assert.equal(nativeExitWarning.matches(boundaries.localSessionId(first)), true);
      blocked.delete(key);
      await view.render().signInRestore.retry();
    }
    const ready = view.render();
    assert.equal(ready.signInRestore, null, scenario);
    if (scenario === 'locked then restored') {
      assert.equal(ready.session?.user.id, 'first');
      assert.equal(ready.verificationExit, 'failed');
      assert.equal(ready.queryViewer, null);
      await assert.rejects(ready.client.accessToken(), /session changed/i);
      continue;
    }
    assert.equal(ready.session, null, scenario);
    assert.equal(nativeExitWarning.matches(boundaries.localSessionId(replacement)), false, scenario);
    await nativeStorage.setItem(key, JSON.stringify(replacement));
    view.notify('SIGNED_IN', replacement);
    view.render();
    await tick();
    assert.equal(view.render().verificationExit, null, scenario);
    assert.equal(view.render().queryViewer, 'replacement', scenario);
    assert.equal(await view.render().client.accessToken(), replacement.access_token, scenario);
  }
});

test('a delayed native startup check never publishes the previous reader over a replacement login', async () => {
  for (const notify of [false, true]) {
    const { key, nativeStorage, exitWarning } = nativeStartupStorage();
    const first = knownSession('first', 1, randomUUID());
    const next = { ...knownSession('replacement', 1, randomUUID()), mintea_password_recovery: true };
    await nativeStorage.setItem(key, JSON.stringify(first));
    const pause = Promise.withResolvers();
    let initial = true;
    const view = authProvider('/settings', null, null, {
      platform: 'ios', nativeStorage, nativeExitWarning: exitWarning(),
      afterSessionRead() { if (initial) { initial = false; return pause.promise; } },
    });
    view.render();
    await tick();
    await nativeStorage.setItem(key, JSON.stringify(next));
    if (notify) view.notify('SIGNED_IN', next);
    pause.resolve();
    await tick();
    const checked = view.render();
    assert.equal(checked.queryViewer, null);
    if (!notify) {
      assert.equal(checked.session, null);
      assert.equal(checked.signInRestore?.canForget, true);
      await checked.signInRestore.retry();
    }
    assert.equal(view.render().session?.user.id, 'replacement');
    assert.equal(view.render().isRecoveringPassword, true);
    assert.equal(view.render().queryViewer, null);
    await assert.rejects(view.render().client.accessToken(), /session changed/i);
  }
});

test('a stalled iOS initial URL lets ordinary startup continue and a late link cannot replace it', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const initialLink = Promise.withResolvers();
  const reader = knownSession('reader');
  const view = authProvider('/settings', reader, knownSession('unexpected'), { platform: 'ios', getInitialURL: () => initialLink.promise });
  view.render();
  await tick();
  t.mock.timers.tick(1_500);
  assert.equal(view.render().signInRestore.startingUp, true);
  t.mock.timers.tick(3_500);
  await tick();
  assert.equal(view.render().signInRestore, null);
  assert.deepEqual(view.render().session, reader);
  initialLink.resolve('mintea://auth/callback?code=late');
  await tick();
  assert.deepEqual(view.storedCodeExchanges, []);
  assert.deepEqual(view.render().session, reader);
});

test('web startup cleans auth returns before navigation and hands off each callback once', () => {
  const cases = [
    { path: '/reset-password?flow=recovery&error=access_denied&error_code=otp_expired',
      clean: '/reset-password?flow=recovery', flow: 'recovery', code: null },
    { path: '/reset-password?flow=recovery&attempt=fixture-attempt&code=fixture-code',
      clean: '/reset-password?flow=recovery', flow: 'recovery', code: 'fixture-code', attempt: 'fixture-attempt' },
    { path: '/auth/callback?flow=oauth&attempt=fixture-attempt&code=fixture-code',
      clean: '/auth/callback?flow=oauth', flow: 'oauth', code: 'fixture-code', attempt: 'fixture-attempt' },
    { path: '/auth/callback?flow=signup&attempt=fixture-attempt&source=invite#access_token=fixture',
      clean: '/auth/callback?flow=signup&source=invite', flow: 'signup', code: null, attempt: 'fixture-attempt' },
    { path: '/auth/email-change/?code=fixture-code#type=email_change', clean: '/auth/email-change' },
    { path: '/auth/email-change?error=access_denied&error_code=otp_expired#access_token=fixture',
      clean: '/auth/email-change?status=unavailable' },
    { path: '/auth/email-change?code=fixture#error_description=Private%20failure',
      clean: '/auth/email-change?status=unavailable' },
    { path: '/auth/email-change?status=unavailable', clean: '/auth/email-change?status=unavailable' },
    { path: '/family/accept#token=family-fixture', clean: '/family/accept#token=family-fixture' },
    { path: '/sign-in?task=safe-task', clean: '/sign-in?task=safe-task' },
    { path: '/review?window=week', clean: '/review?window=week' },
  ];
  const historyState = { id: 'existing-entry' };
  for (const fixture of cases) {
    const origin = 'https://example.test';
    const location = new URL(origin + fixture.path);
    const writes = [];
    const startup = loadWebAuthStartup({
      location,
      history: { state: historyState, replaceState(state, _unused, path) {
        assert.equal(state, historyState);
        writes.push(path);
        location.href = origin + path;
      } },
    });

    // This is the address the Expo entry will read, before the provider takes the callback.
    assert.equal(location.href, origin + fixture.clean, fixture.path);
    assert.deepEqual(writes, fixture.path === fixture.clean ? [] : [fixture.clean], fixture.path);
    const callback = startup.takeInitialWebAuthReturn();
    if (fixture.flow) {
      assert.equal(callback.info.flow, fixture.flow, fixture.path);
      assert.equal(callback.info.attempt, fixture.attempt ?? null, fixture.path);
      assert.equal(callback.code, fixture.code, fixture.path);
    } else assert.equal(callback, null, fixture.path);
    assert.equal(startup.takeInitialWebAuthReturn(), null, fixture.path);
  }
});

test('same-document credentials leave the other tab’s Google attempt and the current reader alone', async () => {
  for (const original of [null, knownSession('already-signed-in')]) {
    const launch = authProvider('/sign-in', null);
    launch.render();
    await tick();
    await launch.render().signInWithProvider('google');
    const pending = [...launch.tabItems];
    const view = authProvider('/', original, knownSession('unexpected'), { sharedItems: launch.items });
    view.render();
    await tick();
    const stored = [...view.items];
    const tab = [...view.tabItems];
    for (const fragment of ['#provider_refresh_token=fixture-marker', '#provider_token=fixture-marker',
      '#provider%5ftoken=', '#refresh_token=fixture', '#type=recovery&access_token=fixture',
      '#code=obsolete&provider_token=fixture', '#code=obsolete']) {
      view.navigateFragment(fragment);
      assert.equal(view.browser.location.hash, '');
      await tick();
      assert.deepEqual(view.render().session, original);
      assert.deepEqual(view.oauthExchanges, []);
      assert.deepEqual(view.storedCodeExchanges, []);
      assert.deepEqual(view.revocations, []);
      assert.deepEqual([...launch.tabItems], pending);
      assert.deepEqual([...view.items], stored);
      assert.deepEqual([...view.tabItems], tab);
    }
  }
});

test('same-document navigation before the first render retires a captured code', async () => {
  const view = authProvider('/?code=issued', null, knownSession('obsolete'));
  view.items.set(view.key + '-code-verifier', 'earlier-verifier');
  view.visit('/help');
  view.render();
  await tick();
  assert.equal(view.render().session, null);
  assert.deepEqual(view.storedCodeExchanges, []);
  assert.equal(view.items.has(view.key), false);
});

test('leaving a captured Google return before mounting releases only the matching chooser', async () => {
  for (const change of ['leave', 'provider denial', 'new shared chooser', 'other tab', 'new local attempt',
    'different callback', 'copied proof', 'lost opener', 'no history', 'old client', 'reload',
    'back_forward', 'timing denied', 'timing absent']) {
    const launch = authProvider('/sign-in', null);
    if (change !== 'old client') withLaunchHistory(launch);
    launch.render();
    await tick();
    await launch.render().signInWithProvider('google');
    const slot = boundaries.webExchangeKey(launch.key);
    const deadline = boundaries.webChooserDeadlineKey(launch.key);
    const local = launch.key + '-web-oauth';
    const email = launch.key + '-code-verifier';
    const attempt = JSON.parse(launch.tabItems.get(local));
    assert.equal(launch.items.get(slot), attempt.id);
    launch.items.set(email, 'earlier/recovery');
    const path = change === 'different callback'
      ? '/auth/callback?flow=oauth&attempt=unrelated&code=ignored'
      : change === 'provider denial' ? '/auth/callback?flow=oauth&attempt=' + attempt.id + '&error=access_denied'
      : webOAuthReturn(launch);
    const view = authProvider(path, null, knownSession('obsolete'), {
      sharedItems: launch.items, tabStored: change === 'other tab' ? [] : launch.tabItems,
    });
    withLaunchHistory(view, change === 'lost opener' ? 'unrelated' : 'original-sign-in');
    if (change === 'copied proof') view.browser.opener = launch.browser;
    if (change === 'no history') delete view.browser.navigation;
    if (change === 'timing absent') delete view.browser.performance;
    else view.browser.performance = { getEntriesByType(kind) {
      if (change === 'timing denied') throw new Error('Unavailable');
      return kind === 'navigation' ? [{ type: ['reload', 'back_forward'].includes(change) ? change : 'navigate' }] : [];
    } };
    if (change === 'new shared chooser' || change === 'new local attempt') {
      launch.items.set(slot, 'new-attempt');
      launch.items.set(deadline, JSON.stringify({ id: 'new-attempt', expiresAt: attempt.expiresAt }));
    }
    if (change === 'new local attempt') view.tabItems.set(local, JSON.stringify({ ...attempt, id: 'new-attempt' }));
    const localAttempt = view.tabItems.get(local);
    const task = JSON.stringify({ attempt: change === 'new local attempt' ? 'new-attempt' : attempt.id,
      flow: 'oauth', path: '/accounts', expiresAt: attempt.expiresAt });
    if (localAttempt) view.tabItems.set('mintea.auth-task', task);
    const previous = new Map(launch.items);
    view.visit('/help');
    view.render();
    await tick();
    assert.equal(view.browser.location.pathname, '/help', change);
    assert.deepEqual(view.redirects, [], change);
    assert.equal(view.render().session, null, change);
    assert.equal(view.render().authReturn, null, change);
    assert.equal(view.render().authTask.peek(), null, change);
    assert.deepEqual(view.oauthExchanges, [], change);
    assert.deepEqual(view.storedCodeExchanges, [], change);
    const matched = !['different callback', 'other tab', 'new local attempt'].includes(change);
    assert.equal(view.tabItems.get(local), matched ? undefined : localAttempt, change);
    assert.equal(view.tabItems.get('mintea.auth-task'), !matched && localAttempt ? task : undefined, change);
    const released = change === 'leave' || change === 'provider denial';
    if (released) {
      previous.delete(slot);
      previous.delete(deadline);
    }
    assert.deepEqual(launch.items, previous, change);
    const reset = authProvider('/reset-password?code=earlier', null, knownSession('intended'), { sharedItems: launch.items });
    reset.render();
    await tick();
    assert.equal(reset.render().isRecoveringPassword, released, change);
    assert.equal(reset.storedCodeExchanges.length, released ? 1 : 0, change);
    if (!released) assert.deepEqual(launch.items, previous, change);
    if (change === 'copied proof' || change === 'lost opener') {
      const reader = knownSession('original');
      const original = authProvider(path, null, reader, { sharedItems: launch.items, tabStored: launch.tabItems });
      original.render();
      await tick();
      assert.deepEqual(original.render().session, reader);
      assert.deepEqual(original.oauthExchanges, [['oauth-fixture', attempt.verifier]]);
    }
  }
});

test('history traversal removes response queries and mixed credential fragments without starting a login', async () => {
  const reader = knownSession('active');
  const view = authProvider('/', reader, knownSession('unexpected'));
  view.render();
  await tick();
  const storage = new Map(view.items);
  for (const [address, expected] of [
    ['/?provider_refresh_token=fixture', '/'],
    ['/?provider_token=fixture#features', '/#features'],
    ['/?provider%5ftoken=a&provider_token=b&attempt=obsolete&from=guide#about', '/?from=guide#about'],
    ['/?access_token=fixture#provider_refresh_token=fixture', '/'],
    ['/auth/callback?flow=oauth&code=obsolete&attempt=wrong#refresh_token=fixture', '/auth/callback?flow=oauth'],
    ['/reset-password?flow=recovery&refresh_token=old#code=ignored', '/reset-password?flow=recovery'],
    ['/auth/email-change?provider_token=fixture&error=denied', '/auth/email-change?status=unavailable'],
    ['/auth/email-change?status=unavailable', '/auth/email-change?status=unavailable'],
    ['/?from=help%20page#pricing', '/?from=help%20page#pricing'],
    ['/accounts?type=checking#features', '/accounts?type=checking#features'],
  ]) {
    view.visit(address);
    view.navigateFragment(view.browser.location.hash, 'popstate');
    await tick();
    const { pathname, search, hash } = view.browser.location;
    assert.equal(pathname + search + hash, expected, address);
    assert.deepEqual(view.render().session, reader, address);
    assert.deepEqual(view.items, storage, address);
    assert.deepEqual(view.storedCodeExchanges, [], address);
    assert.deepEqual(view.oauthExchanges, [], address);
    assert.deepEqual(view.revocations, [], address);
  }
});

test('a cleaned history query cannot revive a different Google or email return at the same path', async () => {
  for (const method of ['google', 'home', 'reset']) {
    for (const phase of ['captured', 'exchanging']) {
      const launch = authProvider('/sign-in', null);
      withLaunchHistory(launch);
      launch.render();
      await tick();
      if (method === 'google') await launch.render().signInWithProvider('google');
      else launch.items.set(launch.key + '-code-verifier', method === 'reset' ? 'prior/recovery' : 'prior');
      const source = method === 'google' ? webOAuthReturn(launch)
        : method === 'home' ? '/?code=prior' : '/reset-password?code=prior';
      const pending = Promise.withResolvers();
      const view = authProvider(source, null, knownSession('obsolete'), {
        sharedItems: launch.items, tabStored: launch.tabItems, deferExchange: pending.promise,
      });
      withLaunchHistory(view);
      const entry = view.browser.location.href;
      const starts = () => view.oauthExchanges.length + view.storedCodeExchanges.length;
      if (phase === 'exchanging') {
        view.render();
        await tick();
        assert.equal(starts(), 1);
      }
      view.browser.location.searchParams.set('provider_token', 'unrelated');
      view.navigateFragment('#provider_refresh_token=discard', 'popstate');
      assert.equal(view.browser.location.href, entry, method);
      if (phase === 'captured') view.render();
      pending.resolve();
      await tick();
      assert.equal(starts(), phase === 'exchanging' ? 1 : 0, method);
      assert.equal(view.render().session, null, method);
      assert.equal(view.render().authReturn, null, method);
      assert.equal(view.items.has(view.key), false, method);
      assert.equal(view.items.has(boundaries.webExchangeKey(view.key)), false, method);
    }
  }
  for (const navigationApi of [true, false]) {
    for (const hash of ['', '#provider_token=other']) {
      const listeners = new Map();
      const location = new URL('https://example.test/?code=prior');
      const browser = {
        location,
        history: { length: 4, replaceState(_state, _title, path) { location.href = location.origin + path; } },
        addEventListener(name, listener) { listeners.set(name, listener); },
      };
      if (navigationApi) browser.navigation = {
        addEventListener: browser.addEventListener,
        removeEventListener(name) { listeners.delete(name); },
      };
      const startup = loadWebAuthStartup(browser);
      location.hash = hash;
      listeners.get('currententrychange')?.({ navigationType: 'traverse' });
      listeners.get('popstate')({});
      assert.equal(location.href, 'https://example.test/');
      assert.equal(startup.takeInitialWebAuthReturn(), null);
    }
  }
  // Legacy popstate can also fire when appending a hash. Only a known
  // append can keep the pending exchange alive in that browser.
  for (const replacesForwardEntry of [false, true]) {
    const listeners = new Map();
    const location = new URL('https://example.test/?code=issued');
    const history = { length: 2, replaceState(_state, _title, path) { location.href = location.origin + path; } };
    const startup = loadWebAuthStartup({
      location, history, addEventListener(name, listener) { listeners.set(name, listener); },
    });
    for (const hash of ['#provider_token=test', '#provider_refresh_token=test']) {
      if (!replacesForwardEntry) history.length++;
      location.hash = hash;
      listeners.get('popstate')({});
      listeners.get('hashchange')({});
      assert.equal(location.href, 'https://example.test/');
    }
    assert.equal(startup.takeInitialWebAuthReturn()?.code ?? null, replacesForwardEntry ? null : 'issued');
  }
});

test('same-document credentials after startup do not interrupt or repeat the original exchange', async () => {
  for (const method of ['google', 'recovery', 'home']) {
    const launch = authProvider('/sign-in', null);
    launch.render();
    await tick();
    const recovery = method === 'recovery';
    if (method === 'google') await launch.render().signInWithProvider('google');
    else launch.items.set(launch.key + '-code-verifier', recovery ? 'earlier-verifier/recovery' : 'earlier-verifier');
    const incoming = method === 'google' ? webOAuthReturn(launch)
      : recovery ? '/reset-password?code=issued' : '/?code=issued';
    const pending = Promise.withResolvers();
    const reader = knownSession('returning');
    const view = authProvider(incoming, null, reader, {
      sharedItems: launch.items, tabStored: launch.tabItems, deferExchange: pending.promise,
    });
    view.render();
    await tick();
    assert.equal(view.oauthExchanges.length + view.storedCodeExchanges.length, 1);
    const clean = view.browser.location.href;
    assert.equal(new URL(clean).searchParams.has('code'), false);
    // The exchange completes before the queued hashchange event fires.
    view.browser.location.hash = '#provider_refresh_token=fixture&code=unexpected';
    pending.resolve();
    await tick();
    view.navigateFragment(view.browser.location.hash);
    await tick();
    assert.equal(view.browser.location.href, clean);
    assert.deepEqual(view.render().session, reader);
    assert.equal(view.render().isRecoveringPassword, recovery);
    assert.equal(view.oauthExchanges.length + view.storedCodeExchanges.length, 1);
    assert.deepEqual(view.revocations, []);
  }
});

test('same-document credentials never hide an unrelated change to the return address', async () => {
  for (const next of ['/sign-in#provider_token=fixture', '/?other=value#provider_token=fixture', '/#features']) {
    const pending = Promise.withResolvers();
    const view = authProvider('/?code=issued', null, knownSession('obsolete'), { deferExchange: pending.promise });
    view.items.set(view.key + '-code-verifier', 'earlier-verifier');
    view.render();
    await tick();
    assert.deepEqual(view.storedCodeExchanges, [['issued', 'earlier-verifier']]);
    view.browser.location.href = view.browser.location.origin + next;
    pending.resolve();
    await tick();
    assert.equal(view.render().session, null);
    assert.equal(view.items.has(view.key), false);
  }
});

test('same-document credentials do not excuse leaving a pending Google return', async () => {
  for (const change of ['path', 'query', 'anchor']) {
    const launch = authProvider('/sign-in', null);
    launch.render();
    await tick();
    await launch.render().signInWithProvider('google');
    const pending = Promise.withResolvers();
    const view = authProvider(webOAuthReturn(launch), null, knownSession('obsolete'), {
      sharedItems: launch.items, tabStored: launch.tabItems, deferExchange: pending.promise,
    });
    view.render();
    await tick();
    const slot = boundaries.webExchangeKey(view.key);
    assert.equal(view.oauthExchanges.length, 1);
    assert.equal(view.items.has(slot), true);
    const address = view.browser.location;
    if (change === 'path') address.pathname = '/help';
    if (change === 'query') address.searchParams.set('other', 'updated');
    address.hash = change === 'anchor' ? '#features' : '#provider_refresh_token=fixture';
    pending.resolve();
    await tick();
    view.navigateFragment(address.hash);
    await tick();
    assert.equal(view.render().session, null);
    assert.equal(view.items.has(view.key), false);
    assert.equal(view.items.has(slot), false);
    assert.equal(view.oauthExchanges.length, 1);
    assert.deepEqual(view.storedCodeExchanges, []);
  }
});

test('same-document credentials cannot turn an unavailable email change into a sign-in', async () => {
  const view = authProvider('/auth/email-change?error=expired', null, knownSession('unexpected'));
  view.render();
  await tick();
  view.navigateFragment('#provider_token=fixture&code=unexpected');
  await tick();
  assert.equal(view.browser.location.pathname + view.browser.location.search, '/auth/email-change?status=unavailable');
  assert.equal(view.browser.location.hash, '');
  assert.deepEqual(view.oauthExchanges, []);
  assert.deepEqual(view.storedCodeExchanges, []);
  assert.equal(view.render().session, null);
});

test('same-document returns keep the current route, history state and ordinary anchors', () => {
  for (const path of ['/', '/auth/callback?flow=oauth', '/reset-password?from=help%20page']) {
    const origin = 'https://example.test';
    const location = new URL(origin + path);
    const state = { key: 'live-entry' };
    const listeners = new Map();
    const writes = [];
    const startup = loadWebAuthStartup({
      location, addEventListener: (name, listener) => listeners.set(name, listener),
      history: { state, replaceState(previous, _unused, address) {
        assert.equal(previous, state);
        writes.push(address);
        location.href = new URL(address, location).href;
      } },
    });
    assert.equal(startup.takeInitialWebAuthReturn(), null);
    location.hash = '#provider_refresh_token=fixture';
    const stale = { newURL: location.href };
    listeners.get('popstate')?.({});
    assert.equal(location.href, origin + path);
    for (const hash of ['#features', '#pricing', '#main-content', '#code-example', '#about', '']) {
      location.hash = hash;
      listeners.get('hashchange')?.(stale);
      assert.equal(location.href, origin + path + hash);
    }
    assert.equal(writes.length, 1);
    assert.equal(startup.takeInitialWebAuthReturn(), null);
    assert.equal(startup.startedWithHomeAuthReturn, false);
  }
});

test('same-document credential cleanup never follows a fragment destination on history denial', () => {
  const navigations = [];
  const location = new URL('https://example.test/');
  location.replace = url => navigations.push(url);
  const listeners = new Map();
  const startup = loadWebAuthStartup({
    location, addEventListener: (name, listener) => listeners.set(name, listener),
    history: { replaceState() { throw new Error('History unavailable'); } },
  });
  location.hash = '#provider_token=fixture&next=//elsewhere.example.test';
  listeners.get('hashchange')?.({});
  assert.deepEqual(navigations, ['https://example.test/']);
  assert.equal(startup.takeInitialWebAuthReturn(), null);
  location.href = 'https://example.test/reset-password?flow=recovery&next=untrusted#provider_token=fixture';
  listeners.get('popstate')?.({});
  assert.deepEqual(navigations, ['https://example.test/', 'https://example.test/reset-password']);
  location.href = 'https://example.test/auth/email-change?status=unavailable#provider_token=fixture';
  listeners.get('hashchange')?.({});
  assert.equal(navigations.at(-1), 'https://example.test/auth/email-change?status=unavailable');
  location.replace = () => { throw new Error('Navigation denied'); };
  assert.doesNotThrow(() => listeners.get('hashchange')?.({}));
  assert.equal(startup.takeInitialWebAuthReturn(), null);
});

test('legacy Home failures retain a safe retry after scrubbing the original address', async () => {
  for (const path of ['/?code=private-fixture', '/?error=private-fixture', '/?error_code=private-fixture',
    '/?provider_token=private-fixture', '/#provider_token=private-fixture',
    '/?provider_refresh_token=private-fixture', '/#provider_refresh_token=private-fixture',
    '/?error_description=private-fixture', '/#type=recovery&error=private-fixture', '/#access_token=private-fixture']) {
    const location = new URL('https://example.test' + path);
    const startup = loadWebAuthStartup({ location, history: {
      replaceState(_state, _title, clean) { location.href = location.origin + clean; },
    } });
    assert.equal(location.href, 'https://example.test/', path);
    assert.equal(startup.startedWithHomeAuthReturn, true, path);
    assert.ok(startup.takeInitialWebAuthReturn());
    assert.equal(startup.startedWithHomeAuthReturn, true);
    const view = authProvider(path, null, null);
    view.render();
    await tick();
    const current = view.render();
    assert.equal(view.browser.location.href, view.browser.location.origin + '/');
    assert.equal(current.isLoading, false, path);
    assert.equal(current.session, null);
    assert.match(current.linkError, /expired/);
    assert.doesNotMatch(current.linkError, /private-fixture/);
    assert.equal(current.authReturn?.flow, path.includes('recovery') ? 'recovery' : undefined);
    current.clearLinkError();
    assert.equal(view.render().linkError, null);
  }
  for (const path of ['/', '/#features', '/auth/callback?error=fixture', '/reset-password?error=fixture']) {
    const startup = loadWebAuthStartup({ location: new URL('https://example.test' + path), history: { replaceState() {} } });
    assert.equal(startup.startedWithHomeAuthReturn, false, path);
  }
});

test('admin Auth invitation returns preserve no credentials and leave both readers and Family state untouched', async () => {
  const path = '/#access_token=untrusted-access&expires_at=1000000&expires_in=3600&refresh_token=untrusted-refresh&sb=&token_type=bearer&type=invite';
  assert.equal(flow.webAccountInvitationReturn('https://example.test' + path.replace('&sb=', '')), 'instructions');
  const origin = 'https://example.test';
  const location = new URL(origin + path);
  const entry = { id: 'original-entry' };
  const startup = loadWebAuthStartup({ location, history: { state: entry,
    replaceState(state, _title, clean) { assert.equal(state, entry); location.href = origin + clean; },
  } });
  assert.equal(location.href, origin + '/');
  assert.equal(startup.initialHomeAuthHelp, 'account-invite');
  assert.deepEqual(startup.takeInitialWebAuthReturn(), {
    info: { flow: null, attempt: null, hasCode: false, hasTokens: true, hasError: false },
    code: null, help: 'account-invite',
  });
  assert.equal(startup.takeInitialWebAuthReturn(), null);
  for (const original of [null, knownSession('original-reader')]) {
    const provider = authProvider(path, original, knownSession('unexpected-invite-reader'));
    provider.render();
    await tick();
    const auth = provider.render();
    assert.equal(provider.browser.location.href, provider.browser.location.origin + '/');
    assert.deepEqual(auth.session, original);
    assert.match(auth.linkError, /couldn’t finish opening this link/);
    assert.equal(auth.authReturn, null);
    assert.equal(auth.resumedInvite, null);
    assert.equal(auth.familySwitch, null);
    assert.deepEqual(provider.storedCodeExchanges, []);
    assert.deepEqual(provider.oauthExchanges, []);
    assert.deepEqual(provider.redirects, []);
    assert.deepEqual(provider.revocations, []);
    for (const saved of [...provider.items.values(), ...provider.tabItems.values()]) {
      assert.doesNotMatch(saved, /untrusted-access|untrusted-refresh|unexpected-invite-reader/);
    }
  }
});

test('unsupported invitation returns are scrubbed without selecting invitation instructions or exchanging a code', () => {
  const fragment = 'access_token=first&refresh_token=second&type=invite';
  const cases = [
    ['/#type=invite', '/'],
    ['/#type=invite&access_token=first', '/'],
    ['/#type=invite&access_token=first&refresh_token=', '/'],
    [`/#${fragment}&type=invite`, '/'],
    [`/#${fragment}&sb=untrusted`, '/'],
    [`/#${fragment}&sb=&sb=`, '/'],
    [`/#${fragment}&email=fixture%40example.test`, '/'],
    [`/?email=fixture%40example.test&attempt=untrusted#${fragment}`, '/'],
    ['/?flow=signup&code=fixture#type=invite', '/'],
    ['/?type=invite&access_token=first&refresh_token=second', '/'],
    [`/auth/callback?flow=signup&code=fixture#${fragment}`, '/auth/callback'],
    [`/reset-password?flow=recovery&attempt=fixture#${fragment}`, '/reset-password'],
    [`/help#${fragment}`, '/help'],
  ];
  const origin = 'https://example.test';
  for (const [path, safe] of cases) {
    const location = new URL(origin + path);
    const startup = loadWebAuthStartup({ location, history: {
      replaceState(_state, _title, clean) { location.href = origin + clean; },
    } });
    assert.equal(location.href, origin + safe);
    assert.equal(startup.initialHomeAuthHelp, null);
    const result = startup.takeInitialWebAuthReturn();
    assert.equal(result.code, null);
    assert.equal(result.info.flow, null);
    assert.equal(result.info.attempt, null);
    assert.equal(flow.webAuthCode(origin + path), null);
  }
  for (const pathname of ['/', '//untrusted.example']) {
    const denied = new URL(origin + pathname + '#' + fragment);
    let replacement;
    denied.replace = (clean) => { replacement = clean; };
    const startup = loadWebAuthStartup({ location: denied, history: { replaceState() { throw new Error('History unavailable'); } } });
    assert.equal(replacement, origin + pathname);
    assert.equal(startup.initialHomeAuthHelp, null);
    assert.equal(startup.takeInitialWebAuthReturn().code, null);
  }
});

test('an expired GoTrue email link can offer a fresh invitation without identifying the email', () => {
  const path = '/#error=access_denied&error_code=otp_expired&error_description=Private+fixture%40example.test';
  const origin = 'https://example.test';
  const location = new URL(origin + path);
  const startup = loadWebAuthStartup({ location, history: {
    replaceState(_state, _title, clean) { location.href = origin + clean; },
  } });
  assert.equal(location.href, origin + '/');
  assert.equal(startup.initialHomeAuthHelp, 'expired-email-link');
  assert.deepEqual(startup.takeInitialWebAuthReturn(), {
    info: { flow: null, attempt: null, hasCode: false, hasTokens: false, hasError: true },
    code: null, help: 'expired-email-link',
  });
});

test('early web Welcome requires a bare original root and readable empty sign-in storage', () => {
  const origin = 'https://example.test';
  function start(path = '/', localKeys = [], tabKeys = []) {
    const location = new URL(origin + path);
    const browser = {
      location,
      localStorage: { get length() { return localKeys.length; }, key: (index) => localKeys[index] },
      sessionStorage: { get length() { return tabKeys.length; } },
      history: { replaceState(_state, _title, href) { location.href = origin + href; } },
    };
    return { ...loadWebAuthStartup(browser), browser };
  }
  assert.equal(start().canShowWelcomeWhileOpening(), true);
  assert.equal(start('/', ['mintea.theme-preference']).canShowWelcomeWhileOpening(), true);
  for (const [path, local, tab] of [
    ['/?flow=recovery&code=fixture'],
    ['/#access_token=fixture'],
    ['/#features'],
    ['/family/accept#token=fixture'],
    ['/sign-in?status=switch-account'],
    ['/?resume=family'],
    ['/', ['sb-project-auth-token']],
    ['/', ['mintea.auth-recovery']],
    ['/', ['sb-project-auth-token-leaving-fixture']],
    ['/', ['sb-project-auth-token-web-exchange']],
    ['/', [], ['sb-project-auth-token-interrupted-exit']],
    ['/', [], ['sb-project-auth-token-web-oauth']],
  ]) {
    const startup = start(path, local, tab);
    startup.takeInitialWebAuthReturn();
    startup.browser.location.href = origin + '/';
    assert.equal(startup.canShowWelcomeWhileOpening(), false, path + String(local ?? tab ?? ''));
  }
  const local = [];
  const startup = start('/', local);
  for (const section of ['#top', '#main-content', '#features', '#how', '#pricing', '#questions', '#about']) {
    startup.browser.location.hash = section;
    assert.equal(startup.canShowWelcomeWhileOpening(), true, section);
  }
  for (const path of ['/#unknown', '/#access_token=fixture', '/#pricing&access_token=fixture', '/?resume=family#questions', '/preview#questions']) {
    startup.browser.location.href = origin + path;
    assert.equal(startup.canShowWelcomeWhileOpening(), false, path);
  }
  startup.browser.location.href = origin + '/#questions';
  local.push('sb-project-auth-token');
  assert.equal(startup.canShowWelcomeWhileOpening(), false);
  local.length = 0;
  Object.defineProperty(startup.browser, 'sessionStorage', { get() { throw new Error('Unavailable'); } });
  assert.equal(startup.canShowWelcomeWhileOpening(), false);
});

test('a denied history update keeps startup available without an exchangeable code', () => {
  const startup = loadWebAuthStartup({
    location: new URL('https://example.test/reset-password?code=fixture-code'),
    history: { replaceState() { throw new Error('History update denied'); } },
  });
  assert.equal(startup.takeInitialWebAuthReturn()?.code, null);
  assert.equal(startup.takeInitialWebAuthReturn(), null);
});

test('a denied history update drops a provider token without following another destination', () => {
  const origin = 'https://example.test';
  for (const path of ['/?provider_token=fixture', '/auth/callback?flow=oauth&code=fixture#provider_refresh_token=other',
    '/reset-password?code=fixture&provider_token=other&next=https://elsewhere.example']) {
    const location = new URL(origin + path);
    const replacements = [];
    location.replace = (url) => replacements.push(url);
    const startup = loadWebAuthStartup({
      location,
      history: { replaceState() { throw new Error('History unavailable'); } },
    });
    assert.deepEqual(replacements, [origin + location.pathname]);
    assert.equal(startup.takeInitialWebAuthReturn().code, null);
    assert.equal(startup.takeInitialWebAuthReturn(), null);
  }
});

test('denied history and navigation never offer a mixed code for exchange', () => {
  const location = new URL('https://example.test/auth/callback?flow=oauth&code=fixture#provider_token=other');
  location.replace = () => { throw new Error('Navigation unavailable'); };
  const startup = loadWebAuthStartup({
    location,
    history: { replaceState() { throw new Error('History unavailable'); } },
  });
  const result = startup.takeInitialWebAuthReturn();
  assert.equal(result.info.hasTokens, true);
  assert.equal(result.code, null);
  assert.equal(startup.takeInitialWebAuthReturn(), null);
});

test('a denied history update redirects an unavailable email-change return to its clean address', () => {
  const location = new URL('https://example.test/auth/email-change?code=fixture#error_code=otp_expired');
  const navigations = [];
  location.replace = (href) => navigations.push(href);
  const startup = loadWebAuthStartup({
    location,
    history: { replaceState() { throw new Error('History update denied'); } },
  });
  assert.deepEqual(navigations, ['https://example.test/auth/email-change?status=unavailable']);
  assert.equal(startup.takeInitialWebAuthReturn(), null);
});

test('a failed recovery link leaves local forget available before the next sign-in', async () => {
  for (const platform of ['web', 'ios']) {
    const path = '/reset-password?flow=recovery&code=fixture-code';
    const expired = knownSession('first');
    const view = authProvider(path, expired, null, {
      platform, initialUrl: platform === 'ios' ? `mintea://${path.slice(1)}` : null,
      startOffline: true, getSessionResult: () => ({ data: { session: null }, error: new Error('offline') }),
    });
    view.render();
    await tick();
    const auth = view.render();
    assert.equal(auth.signInRestore?.afterAuthLink, true, platform);
    assert.equal(auth.signInRestore.canForget, true, platform);
    assert.equal(auth.authReturn?.outcome, 'failed', platform);
    assert.equal(auth.queryViewer, null, platform);
    assert.equal(JSON.parse(view.items.get(view.key)).access_token, expired.access_token, platform);
    assert.deepEqual(view.calls, [], platform);

    const invite = 'a'.repeat(64);
    auth.resumeInvite(invite);
    await auth.signInRestore.forget();
    const signedOut = view.render();
    assert.equal(signedOut.signInRestore, null, platform);
    assert.equal(signedOut.authReturn, auth.authReturn, platform);
    assert.equal(signedOut.linkError, auth.linkError, platform);
    assert.equal(signedOut.resumedInvite, invite, platform);
    assert.equal(view.items.has(view.key), false, platform);
    const replacement = knownSession('next');
    view.setPasswordSession(replacement);
    await signedOut.signIn(replacement.user.email, 'fixture-password');
    assert.equal(view.render().session?.access_token, replacement.access_token, platform);
  }
});

test('offline restore keeps a saved password recovery session gated after reconnect', async () => {
  const expired = knownSession('first');
  const refreshed = knownSession('first', 1);
  let session = null;
  const view = authProvider('/settings', expired, null, {
    startOffline: true, getSessionResult: () => ({ data: { session }, error: session ? null : new Error('offline') }),
  });
  view.items.set('mintea.auth-recovery', JSON.stringify({ userId: 'first', sessionId: 'first-session',
    expiresAt: Date.now() + 60_000, invite: null, destination: null }));
  view.render();
  await tick();
  assert.equal(view.render().signInRestore?.canForget, true);
  session = refreshed;
  view.store(refreshed);
  view.reconnect();
  await tick();
  const recovery = view.render();
  assert.equal(recovery.signInRestore, null);
  assert.equal(recovery.session.access_token, refreshed.access_token);
  assert.equal(recovery.isRecoveringPassword, true);
  assert.equal(recovery.authReturn?.flow, 'recovery');
  assert.equal(recovery.queryViewer, null);
});

test('offline email-change return scrubs the address and restores the newest verified email without exchanging a code', async () => {
  const expired = knownSession('first');
  Object.assign(expired.user, { email_confirmed_at: '2026-12-23T00:00:00Z', app_metadata: { providers: ['email'] } });
  let session = null;
  const view = authProvider('/auth/email-change/?code=fixture-code#access_token=fixture-token', expired, null, {
    startOffline: true, emailChange: {},
    getSessionResult: () => ({ data: { session }, error: session ? null : new Error('offline') }),
  });
  view.items.set(`${view.key}-code-verifier`, 'other-flow-verifier');
  view.render();
  await tick();
  assert.equal(view.browser.location.pathname, '/auth/email-change');
  assert.equal(view.browser.location.search, '');
  assert.equal(view.browser.location.hash, '');
  assert.equal(view.render().signInRestore?.canForget, true);
  assert.equal(view.render().canChangeSignInEmail, false);
  session = { ...expired, access_token: knownSession('first', 1).access_token };
  view.store({ ...session, user: { ...session.user, email: 'new@example.test', new_email: 'pending@example.test' } });
  view.reconnect();
  await tick();
  assert.equal(view.render().signInRestore, null);
  assert.equal(view.render().session.user.email, 'new@example.test');
  assert.equal(view.render().session.user.new_email, undefined);
  await tick();
  assert.equal(view.render().canChangeSignInEmail, true);
  assert.equal(view.items.get(`${view.key}-code-verifier`), 'other-flow-verifier');
  assert.deepEqual(view.calls, []);
});

test('reconnect restores only the credential still on disk and runs MFA verification', async () => {
  const expired = knownSession('first');
  const refreshed = knownSession('first', 1);
  let result = { data: { session: null }, error: new Error('offline') };
  const view = authProvider('/settings', expired, null, { startOffline: true, mfaStatus: 'required', getSessionResult: () => result });
  view.render();
  await tick();
  assert.equal(view.render().signInRestore?.canForget, true);
  await assert.rejects(view.render().signInRestore.retry(), /could not restore/i);
  view.notify('TOKEN_REFRESHED', refreshed);
  await tick();
  assert.equal(view.render().session, null);
  view.store(refreshed);
  result = { data: { session: refreshed }, error: null };
  view.reconnect();
  await tick();
  const restored = view.render();
  assert.equal(restored.session.access_token, refreshed.access_token);
  assert.equal(restored.signInRestore, null);
  assert.equal(restored.queryViewer, null);
  await tick();
  assert.equal(view.render().mfaStatus, 'required');
  assert.equal(view.render().queryViewer, null);
});

test('forgetting an expired sign-in cannot erase a replacement login or its verifier', async () => {
  const expired = knownSession('first');
  const next = knownSession('first', 2, 'replacement-login');
  const view = authProvider('/settings', expired, null, {
    startOffline: true, getSessionResult: () => ({ data: { session: null }, error: new Error('offline') }),
  });
  view.render();
  await tick();
  const restore = view.render().signInRestore;
  view.store(next);
  view.items.set(`${view.key}-code-verifier`, 'replacement-verifier');
  await assert.rejects(restore.forget(), /could not forget/i);
  assert.equal(JSON.parse(view.items.get(view.key)).access_token, next.access_token);
  assert.equal(view.items.get(`${view.key}-code-verifier`), 'replacement-verifier');
  view.notify('SIGNED_IN', next);
  await tick();
  assert.equal(view.render().session.access_token, next.access_token);
  assert.equal(view.render().signInRestore, null);
  await assert.rejects(restore.forget(), /could not forget/i);
});

test('an unrestorable browser replacement requires a new local forget review', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const detect of ['stale-confirmation', 'retry', 'storage-event']) {
    const first = knownSession('first');
    const next = knownSession('replacement');
    const view = authProvider('/settings', first, null, {
      startOffline: true, getSessionResult: () => ({ data: { session: null }, error: new Error('offline') }),
    });
    view.render();
    await tick();
    const original = view.render().signInRestore;
    assert.equal(original.canForget, true);
    view.store(next);
    view.items.set(`${view.key}-code-verifier`, 'replacement-verifier');

    if (detect === 'stale-confirmation') await assert.rejects(original.forget(), /could not forget/i);
    else if (detect === 'retry') await assert.rejects(original.retry(), /could not restore/i);
    else {
      view.storageChanged();
      t.mock.timers.tick(150);
      await tick();
    }
    const replacement = view.render().signInRestore;
    assert.notEqual(replacement, original, detect);
    assert.equal(replacement?.canForget, true, detect);
    await assert.rejects(original.forget(), /could not forget/i);
    assert.equal(JSON.parse(view.items.get(view.key)).access_token, next.access_token, detect);
    assert.equal(view.items.get(`${view.key}-code-verifier`), 'replacement-verifier', detect);

    await replacement.forget();
    assert.equal(view.items.has(view.key), false, detect);
    assert.equal(view.items.has(`${view.key}-code-verifier`), false, detect);
    assert.equal(view.render().signInRestore, null, detect);
  }
});

test('a native keystore that cannot be read keeps private access closed until retry can inspect the stored sign-in', async () => {
  const expired = knownSession('first');
  const key = 'sb-project-auth-token';
  let locked = false;
  const makeStore = () => {
    const data = new Map();
    return {
      getItem: async (name) => { if (locked) throw new Error('keystore locked'); return data.get(name) ?? null; },
      setItem: async (name, value) => { data.set(name, value); },
      removeItem: async (name) => { data.delete(name); },
    };
  };
  const storage = createNativeSessionStorage(makeStore(), makeStore());
  await storage.setItem(key, JSON.stringify(expired));
  locked = true;
  const reconnect = Promise.withResolvers();
  const view = authProvider('/settings', null, null, { platform: 'ios', nativeStorage: storage,
    startOffline: true, getSessionResult: () => locked ? { data: { session: null }, error: new Error('offline') } : reconnect.promise });
  view.render();
  await tick();
  assert.equal(view.render().session, null);
  assert.equal(view.render().queryViewer, null);
  assert.equal(view.render().signInRestore?.canForget, false);
  locked = false;
  const retry = view.render().signInRestore.retry();
  await tick();
  assert.equal(view.render().signInRestore?.canForget, true);
  await view.render().signInRestore.forget();
  reconnect.resolve({ data: { session: expired }, error: null });
  await retry;
  assert.equal(await storage.getItem(key), null);
  assert.equal(view.render().signInRestore, null);
  assert.equal(view.render().session, null);
});

test('native SDK sign-out hides unreadable storage without retiring a recoverable login', async () => {
  for (const fault of ['malformed manifest', 'missing chunk', 'malformed credential']) {
    const key = 'sb-project-auth-token';
    const values = new Map();
    const storage = {
      getItem: async (name) => values.get(name) ?? null,
      setItem: async (name, value) => { values.set(name, value); },
      removeItem: async (name) => { values.delete(name); },
    };
    const legacy = new Map();
    const nativeStorage = createNativeSessionStorage(storage, {
      getItem: async (name) => legacy.get(name) ?? null,
      setItem: async (name, value) => { legacy.set(name, value); },
      removeItem: async (name) => { legacy.delete(name); },
    });
    const original = knownSession('reader');
    await nativeStorage.setItem(key, JSON.stringify(original));
    const view = authProvider('/settings', null, null, { platform: 'ios', nativeStorage });
    view.render();
    await tick();
    view.render();
    await tick();
    const reviewed = view.render();
    assert.equal(reviewed.queryViewer, 'reader');

    const affected = fault === 'malformed manifest' ? key : chunkKey(`${key}.session-v2.${values.get(key).split(':')[1]}`, 0);
    const saved = values.get(affected);
    if (fault === 'missing chunk') values.delete(affected);
    else values.set(affected, 'unreadable storage');
    view.notify('SIGNED_OUT', null);
    await tick();
    const covered = view.render();
    assert.equal(covered.queryViewer, null, fault);
    assert.equal(covered.signInRestore?.canForget, false, fault);
    await assert.rejects(reviewed.client.accessToken(), /session changed/i);

    values.set(affected, saved);
    await covered.signInRestore.retry();
    view.render();
    await tick();
    assert.equal(view.render().signInRestore, null, fault);
    assert.equal(view.render().queryViewer, 'reader', fault);

    const replacement = knownSession('replacement');
    await nativeStorage.setItem(key, JSON.stringify(replacement));
    view.notify('SIGNED_IN', replacement);
    view.notify('SIGNED_OUT', null);
    view.render();
    await tick();
    assert.equal(view.render().queryViewer, 'replacement', fault);
    assert.equal(view.render().signInRestore, null, fault);

    await nativeStorage.removeItem(key);
    view.notify('SIGNED_OUT', null);
    await tick();
    assert.equal(view.render().session, null, fault);
    assert.equal(view.render().queryViewer, null, fault);
    assert.equal(view.render().signInRestore, null, fault);
  }
});

test('a failed native forget keeps the recovery gate until the durable deletion can be retried', async () => {
  const expired = knownSession('first');
  const key = 'sb-project-auth-token';
  let failRemoval = false;
  function store(fail = () => {}) {
    const data = new Map();
    return {
      getItem: async (name) => data.get(name) ?? null,
      setItem: async (name, value) => { fail(name); data.set(name, value); },
      removeItem: async (name) => { fail(name); data.delete(name); },
    };
  }
  const storage = createNativeSessionStorage(store((name) => {
    if (failRemoval && name === key) throw new Error('keystore write failed');
  }), store());
  await storage.setItem(key, JSON.stringify(expired));
  const view = authProvider('/settings', null, null, { platform: 'ios', nativeStorage: storage, startOffline: true,
    getSessionResult: () => ({ data: { session: null }, error: new Error('offline') }) });
  view.render();
  await tick();
  const restore = view.render().signInRestore;
  assert.ok(restore?.canForget);
  failRemoval = true;
  await assert.rejects(restore.forget(), /keystore write failed/);
  assert.equal(await storage.getItem(key), null);
  view.notify('TOKEN_REFRESHED', expired);
  await tick();
  await assert.rejects(restore.retry(), /Could not restore/);
  assert.equal(view.render().signInRestore, restore);
  assert.equal(view.render().queryViewer, null);
  failRemoval = false;
  await restore.forget();
  assert.equal(view.render().signInRestore, null);
  assert.equal(view.render().session, null);
});

test('local sign-out and the next password sign-in can finish while a reset request is stalled', async () => {
  for (const response of [{ error: null }, { error: { message: 'Request failed' } }]) {
    const started = Promise.withResolvers();
    const reset = Promise.withResolvers();
    const first = knownSession('first');
    let lockBusy = false;
    const view = authProvider('/settings', first, null, {
      locks: { async request(_key, _options, command) {
        if (lockBusy) await reset.promise;
        lockBusy = true;
        try { return await command(); } finally { lockBusy = false; }
      } },
      resetRequest() { started.resolve(); return reset.promise; },
    });
    view.render();
    await tick();
    view.render();
    await tick();
    const old = view.render();
    const requesting = assert.rejects(old.requestPasswordReset(first.user.email), /session changed|reset link/i);
    await started.promise;
    assert.equal(lockBusy, false);
    const exit = old.signOut();
    await tick();
    assert.equal(view.render().session, null);
    await exit;
    assert.equal(view.items.has(view.key), false);
    const replacement = knownSession('replacement');
    view.setPasswordSession(replacement);
    const signIn = view.render().signIn(replacement.user.email, 'fixture-password');
    await tick();
    assert.equal(view.render().session?.user.id, 'replacement');
    await signIn;
    view.items.set(`${view.key}-code-verifier`, 'replacement-verifier');
    reset.resolve(response);
    await requesting;
    assert.equal(view.render().session.user.id, 'replacement');
    assert.equal(view.items.get(`${view.key}-code-verifier`), 'replacement-verifier');
    assert.deepEqual(view.revocations, [[first.access_token, 'local']]);
  }
});

test('a password reset accepts refreshes of the same login before its verifier is saved and after sending', async () => {
  const preparing = Promise.withResolvers();
  const publish = Promise.withResolvers();
  const sending = Promise.withResolvers();
  const reply = Promise.withResolvers();
  const first = knownSession('first');
  const view = authProvider('/settings', first, null, {
    beforeResetVerifier() { preparing.resolve(); return publish.promise; },
    resetRequest() { sending.resolve(); return reply.promise; },
  });
  view.render();
  await tick();
  view.render();
  await tick();
  const old = view.render();
  view.store(knownSession('first', 1));
  const request = old.requestPasswordReset(first.user.email);
  await preparing.promise;
  view.receive('TOKEN_REFRESHED', knownSession('first', 2));
  publish.resolve();
  await sending.promise;
  view.receive('TOKEN_REFRESHED', knownSession('first', 3));
  reply.resolve({ error: null });
  await request;
  const [[, url]] = view.calls;
  const { searchParams } = new URL(url);
  assert.ok(flow.matchesSignedInReset(view.items.get('mintea.auth-signed-in-reset'), searchParams.get('attempt'), 'first-session', Date.now()));
  assert.equal(view.items.get(`${view.key}-code-verifier`), 'recovery-verifier');

  // A new login can have the same user ID and email before its notification arrives.
  view.store(knownSession('first', 4, 'replacement-session'));
  await assert.rejects(old.requestPasswordReset(first.user.email), /session changed/);
  assert.equal(view.calls.length, 1);
});

test('a signed-in reset checks the current address even when the login stays the same', async () => {
  for (const platform of ['web', 'ios', 'android']) {
    for (const changedBefore of ['request', 'send']) {
      const original = knownSession('reader');
      const updated = { ...original, user: { ...original.user, email: 'changed@example.test' } };
      const ready = Promise.withResolvers();
      const release = Promise.withResolvers();
      const recipients = [];
      let blocked = changedBefore === 'send';
      const view = authProvider('/settings', original, null, {
        platform,
        beforeResetSend() {
          if (!blocked) return;
          ready.resolve();
          return release.promise;
        },
        resetHttp(_url, init) {
          recipients.push(JSON.parse(init.body).email);
          return Response.json({});
        },
      });
      view.render();
      await tick();
      view.render();
      await tick();
      const old = view.render();
      if (changedBefore === 'request') view.store(updated);
      const stale = assert.rejects(old.requestPasswordReset(original.user.email), /session changed|reset request changed/i);
      if (blocked) {
        await ready.promise;
        view.receive('USER_UPDATED', updated);
        blocked = false;
        release.resolve();
      }
      await stale;
      assert.deepEqual(recipients, [], `${platform} ${changedBefore}`);
      view.receive('USER_UPDATED', updated);
      const current = view.render();
      assert.equal(current.sessionScope, old.sessionScope);
      await current.requestPasswordReset(updated.user.email);
      assert.deepEqual(recipients, [updated.user.email]);
    }
  }
});

test('a pending reset across tabs cannot replace a newer reset or clear its verifier on error', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  for (const [waitingFor, responseError, message] of [
    ['verifier', { status: 429, message: 'Rate limit' }, /session changed/i],
    ['response', { status: 429, message: 'Rate limit' }, /too many attempts/i],
    ['response', { status: 502, message: 'Bad gateway' }, /confirm the reset email/i],
  ]) {
    const first = knownSession('first');
    const oldStarted = Promise.withResolvers();
    const releaseOld = Promise.withResolvers();
    const sharedItems = new Map();
    const oldView = authProvider('/settings', first, null, {
      sharedItems, resetVerifier: 'older-verifier',
      beforeResetVerifier: waitingFor === 'verifier' ? () => { oldStarted.resolve(); return releaseOld.promise; } : undefined,
      resetRequest: waitingFor === 'response' ? () => { oldStarted.resolve(); return releaseOld.promise; } : undefined,
    });
    const newView = authProvider('/settings', first, null, { sharedItems, resetVerifier: 'newer-verifier' });
    oldView.render();
    newView.render();
    await tick();
    oldView.render();
    newView.render();
    await tick();
    const old = assert.rejects(oldView.render().requestPasswordReset(first.user.email), message);
    await oldStarted.promise;
    if (waitingFor === 'response') {
      await assert.rejects(newView.render().requestPasswordReset(first.user.email), { retryHint: 'email-cooldown' });
      assert.equal(newView.calls.length, 0);
      t.mock.timers.tick(flow.CONFIRMATION_RESEND_DELAY_MS);
    }
    await newView.render().requestPasswordReset(first.user.email);
    const newerReset = sharedItems.get('mintea.auth-signed-in-reset');
    assert.ok(newerReset);
    assert.equal(sharedItems.get(`${newView.key}-code-verifier`), 'newer-verifier');
    releaseOld.resolve({ error: responseError });
    await old;
    assert.equal(sharedItems.get('mintea.auth-signed-in-reset'), newerReset);
    assert.equal(sharedItems.get(`${newView.key}-code-verifier`), 'newer-verifier');
    assert.equal(oldView.calls.length, waitingFor === 'verifier' ? 0 : 1);
  }
});

test('an older SDK reset cannot send after another browser request takes over', async () => {
  for (const replacement of ['reset', 'sign-in', 'google']) {
    const sharedItems = new Map();
    const ready = Promise.withResolvers();
    const release = Promise.withResolvers();
    const sent = [];
    const resetHttp = (url, init) => {
      assert.equal(new URL(url).pathname, '/auth/v1/recover');
      assert.equal(init.method, 'POST');
      const { email, code_challenge_method: challengeMethod } = JSON.parse(init.body);
      assert.equal(challengeMethod, 's256');
      sent.push(email);
      return Response.json({});
    };
    const old = authProvider('/forgot-password', null, null, {
      sharedItems, resetHttp, beforeResetSend() { ready.resolve(); return release.promise; },
    });
    const next = authProvider(replacement === 'reset' ? '/forgot-password' : '/sign-in', null, null, { sharedItems, resetHttp });
    old.render();
    next.render();
    await tick();
    const request = assert.rejects(old.render().requestPasswordReset('older@example.test'), /reset request changed/i);
    await ready.promise;
    assert.ok(sharedItems.get('mintea.auth-signed-in-reset'));
    assert.ok(sharedItems.get(`${old.key}-code-verifier`));
    assert.deepEqual(sent, []);

    if (replacement === 'reset') await next.render().requestPasswordReset('newer@example.test');
    else if (replacement === 'google') await next.render().signInWithProvider('google');
    else {
      const reader = knownSession('newer');
      next.setPasswordSession(reader);
      await next.render().signIn(reader.user.email, 'fixture-password');
    }
    const saved = [...sharedItems];
    release.resolve();
    await request;
    assert.deepEqual(sent, replacement === 'reset' ? ['newer@example.test'] : []);
    assert.deepEqual([...sharedItems], saved);
  }
});

test('an unconfirmed reset email remains usable in the browser that requested it', async () => {
  for (const [status, message] of [[0, 'Failed to fetch'], [408, 'Request timeout'], [502, 'Bad gateway']]) {
    const view = authProvider('/forgot-password', null, null, {
      resetRequest: () => ({ error: { status, message } }),
    });
    view.render();
    await tick();
    await assert.rejects(view.render().requestPasswordReset('reader@example.test'), /confirm the reset email.*check your inbox/i);
    assert.equal(view.items.get(`${view.key}-code-verifier`), 'recovery-verifier');

    const [[, redirectTo]] = view.calls;
    const link = new URL(redirectTo);
    link.searchParams.set('code', 'fixture-code');
    const returned = authProvider(link.pathname + link.search, null, knownSession('reader'), { sharedItems: view.items });
    returned.render();
    await tick();
    assert.deepEqual(returned.storedCodeExchanges, [['fixture-code', 'recovery-verifier']]);
    assert.equal(returned.render().isRecoveringPassword, true);
  }
});

test('a rejected reset email clears its own verifier and reports the server rejection', async () => {
  const view = authProvider('/forgot-password', null, null, {
    resetRequest: () => ({ error: { status: 429, code: 'over_email_send_rate_limit', message: 'Rate limit' } }),
  });
  view.render();
  await tick();
  await assert.rejects(view.render().requestPasswordReset('reader@example.test'), /too many attempts/i);
  assert.equal(view.items.has('mintea.auth-signed-in-reset'), false);
  assert.equal(view.items.has(`${view.key}-code-verifier`), false);
});

test('a reset survives reopening the app and a premature retry stops before the SDK on every client', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  for (const platform of ['web', 'ios', 'android']) {
    const { nativeStorage } = platform === 'web' ? {} : nativeStartupStorage();
    const reader = knownSession('reader');
    const first = authProvider('/forgot-password', null, null, { platform, nativeStorage });
    first.render();
    await tick();
    await first.render().requestPasswordReset(reader.user.email, 'a'.repeat(64));
    const read = key => nativeStorage ? nativeStorage.getItem(key) : first.items.get(key);
    const names = ['mintea.auth-signed-in-reset', 'mintea.auth-intent', 'mintea.auth-email-link-sent', `${first.key}-code-verifier`];
    const saved = await Promise.all(names.map(read));
    assert.ok(saved.every(Boolean), platform);
    assert.doesNotMatch(JSON.stringify(saved), /reader@example\.test/i);
    const until = Date.now() + flow.CONFIRMATION_RESEND_DELAY_MS;
    const receipt = JSON.parse(saved[2]);
    assert.equal(receipt.confirmed, true);
    assert.equal(receipt.retryAt, until);
    let generated = 0;
    const next = authProvider('/forgot-password', null, null, {
      platform, nativeStorage, sharedItems: first.items, beforeResetVerifier: () => { generated++; },
    });
    next.render();
    await tick();
    t.mock.timers.tick(flow.CONFIRMATION_RESEND_DELAY_MS - 1);
    await assert.rejects(next.render().requestPasswordReset(' READER@EXAMPLE.TEST ', 'b'.repeat(64)), {
      retryHint: 'email-cooldown', retryAt: until, message: /requested recently/i,
    });
    assert.equal(generated, 0);
    assert.equal(next.calls.length, 0);
    assert.deepEqual(await Promise.all(names.map(read)), saved);
    t.mock.timers.tick(1);
    await next.render().requestPasswordReset(reader.user.email);
    assert.equal(generated, 1);
    assert.equal(next.calls.length, 1);
    assert.notEqual(await read(names[0]), saved[0]);
  }
});

test('a confirmation in flight or with a lost reply keeps its usable link across tabs and app restarts', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  for (const platform of ['web', 'ios', 'android']) {
    for (const firstAction of ['signup', 'resend']) {
      const label = `${platform} ${firstAction}`;
      const reader = knownSession('reader');
      const invite = 'a'.repeat(64);
      const { nativeStorage } = platform === 'web' ? {} : nativeStartupStorage();
      const sent = Promise.withResolvers();
      const reply = Promise.withResolvers();
      const requests = [];
      function confirmationHttp(raw) {
        const url = new URL(raw);
        requests.push(url.pathname);
        sent.resolve(url.searchParams.get('redirect_to'));
        return requests.length === 1 ? reply.promise : new Response('Rate limited', { status: 429 });
      }
      const first = authProvider('/sign-in', null, reader, { platform, nativeStorage, confirmationHttp });
      first.render();
      await tick();
      const auth = first.render();
      const retryAt = Date.now() + flow.CONFIRMATION_RESEND_DELAY_MS;
      const sending = assert.rejects(firstAction === 'signup'
        ? auth.signUp(reader.user.email, 'Fictional password', randomUUID(), invite)
        : auth.resendConfirmation(reader.user.email, invite), {
        message: /confirm the email request.*check your inbox/i,
        checkRegistration: firstAction === 'signup', retryHint: 'email-cooldown', retryAt,
      });
      const originalReturn = await sent.promise;
      const names = ['mintea.auth-signed-in-reset', 'mintea.auth-intent', 'mintea.auth-email-link-sent', `${first.key}-code-verifier`];
      const read = () => Promise.all(names.map((key) => nativeStorage ? nativeStorage.getItem(key) : first.items.get(key)));
      const original = await read();
      assert.ok(original.every(Boolean), label);
      assert.doesNotMatch(JSON.stringify(original), /reader@example\.test/i, label);
      assert.equal(JSON.parse(original[2]).retryAt, retryAt);

      const next = authProvider('/sign-in', null, null, { platform, nativeStorage, confirmationHttp, sharedItems: first.items });
      next.render();
      await tick();
      const address = ' READER@EXAMPLE.TEST ';
      const retry = () => firstAction === 'signup'
        ? next.render().resendConfirmation(address, 'b'.repeat(64))
        : next.render().signUp(address, 'Fictional password', randomUUID(), 'b'.repeat(64));
      const cooldown = { retryHint: 'email-cooldown', retryAt, message: /requested recently.*check your inbox/i };
      await assert.rejects(retry(), cooldown, label);

      t.mock.timers.tick(5_000);
      reply.resolve(Response.json({ msg: 'Lost response' }, { status: 502 }));
      await sending;
      t.mock.timers.tick(flow.CONFIRMATION_RESEND_DELAY_MS - 5_001);
      await assert.rejects(retry(), cooldown, label);
      assert.deepEqual(requests, [`/auth/v1/${firstAction}`], label);
      assert.deepEqual(await read(), original, label);

      const link = new URL(originalReturn);
      link.searchParams.set('code', 'original-email-code');
      const returned = platform === 'web'
        ? authProvider(link.pathname + link.search, null, reader, { sharedItems: first.items }) : first;
      if (platform === 'web') returned.render();
      else returned.link(link.href);
      await tick();
      assert.deepEqual(returned.storedCodeExchanges, [['original-email-code', original[3]]], label);
      assert.equal(returned.render().authReturn?.outcome, 'success', label);
      assert.equal(returned.render().authReturn?.invite, invite, label);
    }
  }
});

test('a definitively rejected repeat email preserves the earlier issued link and Family continuation', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  for (const platform of ['web', 'ios', 'android']) {
    for (const action of ['signup', 'resend', 'reset']) {
      const label = `${platform} ${action}`;
      const reader = knownSession('reader');
      const originalInvite = 'a'.repeat(64);
      const { nativeStorage } = platform === 'web' ? {} : nativeStartupStorage();
      let originalReturn;
      let rejected = false;
      const respond = (url) => {
        if (rejected) return new Response('Rate limited', { status: 429 });
        originalReturn = new URL(url).searchParams.get('redirect_to');
        return Response.json({});
      };
      const launch = authProvider('/sign-in', null, reader, {
        platform, nativeStorage, confirmationHttp: respond, resetVerifier: 'issued-verifier/recovery',
        resetRequest: () => ({ error: rejected ? { status: 429, message: 'Rate limited' } : null }),
      });
      const read = (key) => nativeStorage ? nativeStorage.getItem(key) : launch.items.get(key) ?? null;
      launch.render();
      await tick();
      const send = (kind, address, invite) => kind === 'reset' ? launch.render().requestPasswordReset(address, invite)
        : kind === 'resend' ? launch.render().resendConfirmation(address, invite)
          : launch.render().signUp(address, 'Fictional password', randomUUID(), invite);
      await send(action, reader.user.email, originalInvite);
      if (action === 'reset') originalReturn = launch.calls[0][1];
      const verifier = await read(`${launch.key}-code-verifier`);
      const attempt = await read('mintea.auth-signed-in-reset');
      const marker = await read('mintea.auth-email-link-sent');
      assert.ok(verifier && attempt && originalReturn, label);
      assert.match(action === 'reset' ? JSON.parse(marker).marker : marker, /^[a-f0-9]{64}$/, label);
      t.mock.timers.tick(flow.CONFIRMATION_RESEND_DELAY_MS);
      assert.doesNotMatch(attempt, /reader@example\.test/, label);
      rejected = true;
      const retryAction = action === 'signup' ? 'resend' : action === 'resend' ? 'signup' : action;
      await assert.rejects(send(retryAction, ` ${reader.user.email.toUpperCase()} `, 'b'.repeat(64)), /too many attempts/i, label);
      assert.equal(await read(`${launch.key}-code-verifier`), verifier, label);
      assert.equal(await read('mintea.auth-signed-in-reset'), attempt, label);
      assert.equal(await read('mintea.auth-email-link-sent'), marker, label);

      const link = new URL(originalReturn);
      link.searchParams.set('code', 'issued-email-code');
      const returned = platform === 'web'
        ? authProvider(link.pathname + link.search, null, reader, { sharedItems: launch.items, tabStored: launch.tabItems })
        : launch;
      if (platform === 'web') returned.render();
      else returned.link(link.href);
      await tick();
      assert.deepEqual(returned.storedCodeExchanges, [['issued-email-code', verifier]], label);
      assert.equal(returned.render().authReturn?.outcome, 'success', label);
      assert.equal(returned.render().authReturn?.invite, originalInvite, label);
      assert.equal(await read('mintea.auth-email-link-sent'), null, label);
    }
  }
});

test('a rejected request cannot restore another address, another flow or an expired mail attempt', async () => {
  for (const platform of ['web', 'ios', 'android']) {
    for (const [first, retry, address, expired] of [
      ['signup', 'reset', 'reader@example.test', false],
      ['reset', 'signup', 'reader@example.test', false],
      ['signup', 'signup', 'another@example.test', false],
      ['reset', 'reset', 'another@example.test', false],
      ['reset', 'reset', 'reader@example.test', true],
    ]) {
      const label = `${platform} ${first} ${retry} ${address} ${expired}`;
      const { nativeStorage } = platform === 'web' ? {} : nativeStartupStorage();
      const invite = 'a'.repeat(64);
      let rejected = false;
      const view = authProvider('/sign-in', null, null, {
        platform, nativeStorage,
        confirmationHttp: () => rejected ? new Response(null, { status: 429 }) : Response.json({}),
        resetRequest: () => ({ error: rejected ? { status: 429, message: 'Rate limited' } : null }),
      });
      const read = (key) => nativeStorage ? nativeStorage.getItem(key) : view.items.get(key) ?? null;
      const recordKey = 'mintea.auth-signed-in-reset';
      const send = (kind, email) => kind === 'reset' ? view.render().requestPasswordReset(email, invite)
        : view.render().resendConfirmation(email, invite);
      view.render();
      await tick();
      await send(first, 'reader@example.test');
      assert.ok(await read('mintea.auth-email-link-sent'), label);
      if (expired) {
        const record = JSON.stringify({ ...JSON.parse(await read(recordKey)), expiresAt: Date.now() - 1 });
        if (nativeStorage) await nativeStorage.setItem(recordKey, record);
        else view.items.set(recordKey, record);
      }
      rejected = true;
      await assert.rejects(send(retry, address), /too many attempts/i, label);
      for (const key of [recordKey, `${view.key}-code-verifier`, 'mintea.auth-intent', 'mintea.auth-email-link-sent']) {
        assert.equal(await read(key), null, `${label} ${key}`);
      }
    }
  }
});

test('a failed mail preflight restores the earlier issued attempt without sending another request', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  for (const platform of ['web', 'ios', 'android']) {
    for (const action of ['signup', 'reset']) {
      const label = `${platform} ${action}`;
      const { nativeStorage } = platform === 'web' ? {} : nativeStartupStorage();
      let repeat = false;
      let failNextCheck = false;
      let sends = 0;
      const beforeSend = () => { failNextCheck = repeat; };
      function checkStorage() {
        if (!failNextCheck) return;
        failNextCheck = false;
        throw new Error('Fixture preflight storage unavailable');
      }
      const transport = () => { sends++; return Response.json({}); };
      const view = authProvider('/sign-in', null, null, {
        platform, beforeStorageWrite: checkStorage, beforeConfirmationSend: beforeSend, beforeResetSend: beforeSend,
        confirmationHttp: transport, resetHttp: transport,
        nativeStorage: nativeStorage && {
          ...nativeStorage,
          async updateIfCurrent(...args) {
            checkStorage();
            return nativeStorage.updateIfCurrent(...args);
          },
        },
      });
      const keys = [`${view.key}-code-verifier`, 'mintea.auth-signed-in-reset', 'mintea.auth-intent', 'mintea.auth-email-link-sent'];
      const read = () => Promise.all(keys.map((key) => nativeStorage ? nativeStorage.getItem(key) : view.items.get(key) ?? null));
      const send = () => action === 'signup' ? view.render().resendConfirmation('reader@example.test', 'a'.repeat(64))
        : view.render().requestPasswordReset('reader@example.test', 'a'.repeat(64));
      view.render();
      await tick();
      await send();
      const before = await read();
      assert.ok(before.every(Boolean), label);

      t.mock.timers.tick(flow.CONFIRMATION_RESEND_DELAY_MS);
      repeat = true;
      await assert.rejects(send(), /session changed|reset request changed/i, label);
      assert.equal(sends, 1, label);
      assert.deepEqual(await read(), before, label);
    }
  }
});

test('canceling a repeat email request preserves the earlier link when the retry could not send', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  for (const platform of ['web', 'ios', 'android']) {
    for (const action of ['signup', 'reset']) {
      const phases = platform !== 'web' && action === 'signup'
        ? ['preflight', 'receipt', 'response'] : ['preflight', 'response'];
      for (const phase of phases) {
        const label = `${platform} ${action} ${phase}`;
        const { nativeStorage } = platform === 'web' ? {} : nativeStartupStorage();
        const started = Promise.withResolvers();
        const release = Promise.withResolvers();
        let retrying = false;
        let sends = 0;
        function pause() {
          started.resolve();
          return release.promise;
        }
        const beforeSend = () => retrying && phase === 'preflight' ? pause() : undefined;
        const transport = async () => {
          sends++;
          if (!retrying) return Response.json({});
          await pause();
          return new Response(null, { status: 429 });
        };
        const view = authProvider('/sign-in', null, null, {
          platform, beforeConfirmationSend: beforeSend, beforeResetSend: beforeSend,
          nativeStorage: phase === 'receipt' ? {
            ...nativeStorage,
            async updateIfCurrent(key, matches, updates, ...args) {
              const written = await nativeStorage.updateIfCurrent(key, matches, updates, ...args);
              if (retrying && written && Array.isArray(updates) && updates.length === 1 &&
                updates[0][0] === 'mintea.auth-email-link-sent' && updates[0][1]) await pause();
              return written;
            },
          } : nativeStorage,
          confirmationHttp: transport, resetHttp: transport,
        });
        const keys = [`${view.key}-code-verifier`, 'mintea.auth-signed-in-reset', 'mintea.auth-intent', 'mintea.auth-email-link-sent'];
        const read = () => Promise.all(keys.map((key) => nativeStorage ? nativeStorage.getItem(key) : view.items.get(key) ?? null));
        view.render();
        await tick();
        const address = 'reader@example.test';
        const invite = 'a'.repeat(64);
        const send = (signal) => action === 'signup' ? view.render().resendConfirmation(address, invite, signal)
          : view.render().requestPasswordReset(address, invite, signal);
        await send();
        const first = await read();
        assert.ok(first.every(Boolean), label);

        t.mock.timers.tick(flow.CONFIRMATION_RESEND_DELAY_MS);
        retrying = true;
        const stop = new AbortController();
        const pending = assert.rejects(send(stop.signal), /session changed|stopped waiting/i);
        await started.promise;
        assert.notDeepEqual(await read(), first, label);
        stop.abort();
        if (platform === 'web') view.browser.location.pathname = '/help';
        await pending;
        if (phase === 'preflight') {
          const restored = await read();
          assert.ok(restored.every((value, index) => value === first[index]), label);
        }
        release.resolve();
        await tick();
        assert.equal(sends, phase === 'response' ? 2 : 1, label);
        const restored = await read();
        assert.ok(restored.every((value, index) => value === first[index]), label);
      }
    }
  }
});

test('an earlier email return waits for a matching retry to reject and exchanges only the restored proof', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  for (const platform of ['web', 'ios', 'android']) {
    for (const action of ['signup', 'reset']) {
      const label = `${platform} ${action}`;
      const { nativeStorage } = platform === 'web' ? {} : nativeStartupStorage();
      const reader = knownSession('reader');
      const started = Promise.withResolvers();
      const response = Promise.withResolvers();
      const invite = 'a'.repeat(64);
      let firstUrl;
      const respond = (url) => {
        if (!firstUrl) {
          firstUrl = new URL(url).searchParams.get('redirect_to');
          return Response.json({});
        }
        started.resolve();
        return response.promise;
      };
      const launch = authProvider('/sign-in', null, reader, { platform, nativeStorage, confirmationHttp: respond, resetHttp: respond });
      const read = (key) => nativeStorage ? nativeStorage.getItem(key) : launch.items.get(key) ?? null;
      const send = (address, continuation) => action === 'signup' ? launch.render().resendConfirmation(address, continuation)
        : launch.render().requestPasswordReset(address, continuation);
      launch.render();
      await tick();
      await send(reader.user.email, invite);
      const firstVerifier = await read(`${launch.key}-code-verifier`);
      t.mock.timers.tick(flow.CONFIRMATION_RESEND_DELAY_MS);
      const retry = assert.rejects(send(` ${reader.user.email.toUpperCase()} `, 'b'.repeat(64)), /too many attempts/i);
      await started.promise;
      const waiting = JSON.parse(await read('mintea.auth-email-retry'));
      const link = new URL(firstUrl);
      assert.equal(waiting.replaces, link.searchParams.get('attempt'), label);
      assert.deepEqual(Object.keys(waiting).sort(), ['attempt', 'expiresAt', 'replaces', 'reservation'], label);
      assert.ok(await read(`${launch.key}-code-verifier`) !== firstVerifier, label);
      link.searchParams.set('code', 'earlier-code');
      const returned = platform === 'web' ? authProvider(link.pathname + link.search, null, reader, { sharedItems: launch.items }) : launch;
      if (platform === 'web') returned.render();
      else returned.link(link.href);
      await tick();
      assert.equal(returned.render().authReturn, null, label);
      assert.equal(returned.storedCodeExchanges.length, 0, label);

      response.resolve(new Response(null, { status: 429 }));
      await retry;
      t.mock.timers.tick(100);
      await tick();
      assert.equal(returned.storedCodeExchanges.length, 1, label);
      assert.equal(returned.storedCodeExchanges[0][0], 'earlier-code', label);
      assert.ok(returned.storedCodeExchanges[0][1] === firstVerifier, label);
      assert.equal(returned.render().authReturn?.invite, invite, label);
      assert.equal(returned.render().isRecoveringPassword, action === 'reset', label);
      assert.equal(await read('mintea.auth-email-retry'), null, label);
    }
  }
});

test('a waiting earlier browser reset stops on a competing request, new login, expiry or an unresolved send', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  for (const outcome of ['newer reset', 'replacement login', 'expired proof', 'successful retry', 'ambiguous retry', 'cancel retry', 'leave return', 'timeout']) {
    const reader = knownSession('reader');
    const started = Promise.withResolvers();
    const response = Promise.withResolvers();
    const urls = [];
    const respond = (url) => {
      urls.push(new URL(url).searchParams.get('redirect_to'));
      if (urls.length === 1) return Response.json({});
      started.resolve();
      return response.promise;
    };
    const view = authProvider('/settings', reader, null, { resetHttp: respond });
    view.render();
    await tick();
    view.render();
    await tick();
    await view.render().requestPasswordReset(reader.user.email);
    t.mock.timers.tick(flow.CONFIRMATION_RESEND_DELAY_MS);
    const recordKey = 'mintea.auth-signed-in-reset';
    if (outcome === 'expired proof') {
      view.items.set(recordKey, JSON.stringify({ ...JSON.parse(view.items.get(recordKey)), expiresAt: Date.now() + 50 }));
    }
    const stop = new AbortController();
    const request = view.render().requestPasswordReset(reader.user.email, null, stop.signal);
    const retry = outcome === 'successful retry' ? request : assert.rejects(request, /too many attempts|session changed|confirm the reset email|stopped waiting/i);
    await started.promise;
    function open(url, code) {
      const link = new URL(url);
      link.searchParams.set('code', code);
      const returned = authProvider(link.pathname + link.search, null, reader, { sharedItems: view.items });
      returned.render();
      return returned;
    }
    const returned = open(urls[0], 'earlier-code');
    await tick();
    assert.equal(returned.render().authReturn, null, outcome);

    if (outcome === 'newer reset') {
      // An older tab has no knowledge of the new local retry deadline.
      view.items.delete('mintea.auth-email-link-sent');
      const next = authProvider('/settings', null, null, { sharedItems: view.items });
      next.render();
      await tick();
      next.render();
      await tick();
      await next.render().requestPasswordReset(reader.user.email);
    } else if (outcome === 'replacement login') view.store(knownSession('replacement'));
    else if (outcome === 'cancel retry') stop.abort();
    else if (outcome === 'leave return') returned.visit('/help');
    else if (outcome === 'successful retry') response.resolve(Response.json({}));
    else if (outcome === 'ambiguous retry') response.resolve(new Response(null, { status: 502 }));

    if (['successful retry', 'ambiguous retry', 'cancel retry'].includes(outcome)) await retry;
    t.mock.timers.tick(outcome === 'timeout' ? 20_000 : 100);
    await tick();
    assert.equal(returned.storedCodeExchanges.length, 0, outcome);
    if (outcome === 'leave return' || outcome === 'replacement login') assert.equal(returned.render().authReturn, null, outcome);
    else assert.equal(returned.render().authReturn?.outcome, 'failed', outcome);

    if (outcome !== 'successful retry' && outcome !== 'ambiguous retry') response.resolve(new Response(null, { status: 429 }));
    await retry;
    if (outcome === 'successful retry' || outcome === 'ambiguous retry') {
      const newest = open(urls[1], 'newer-code');
      await tick();
      assert.equal(newest.storedCodeExchanges.length, 1, outcome);
      assert.equal(newest.render().isRecoveringPassword, true, outcome);
    }
  }
});

test('an existing-address signup stays generic and preserves a previously issued confirmation', async () => {
  let exists = false;
  const view = authProvider('/sign-in', null, null, {
    confirmationHttp: () => exists
      ? Response.json({ code: 'user_already_exists', message: 'Existing user' },
        { status: 422, headers: { 'X-Supabase-Api-Version': '2024-01-01' } })
      : Response.json({}),
  });
  view.render();
  await tick();
  await view.render().resendConfirmation('reader@example.test');
  const issued = new Map(view.items);
  exists = true;
  assert.deepEqual(await view.render().signUp('reader@example.test', 'Fictional password', randomUUID()), { status: 'confirmation-required' });
  assert.deepEqual(view.items, issued);
});

test('a failed send-marker write leaves the accepted signup link usable', async () => {
  let failWrite = false;
  const view = authProvider('/sign-in', null, null, {
    afterConfirmationRequest() { failWrite = true; },
    beforeStorageWrite() {
      if (failWrite) {
        failWrite = false;
        throw new Error('Fixture marker storage unavailable');
      }
    },
  });
  view.render();
  await tick();
  assert.deepEqual(await view.render().signUp('reader@example.test', 'Fictional password', randomUUID()), { status: 'confirmation-required' });
  assert.equal(JSON.parse(view.items.get('mintea.auth-email-link-sent')).confirmed, false);
  const returned = authProvider(mailReturn(view, 'accepted-code'), null, knownSession('reader'), { sharedItems: view.items });
  returned.render();
  await tick();
  assert.deepEqual(returned.storedCodeExchanges, [['accepted-code', 'confirmation-verifier']]);
  assert.equal(returned.render().authReturn?.outcome, 'success');
});

test('a replacement reset from deletion sign-in Help returns to the private review', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const deletion = '/security/delete-account';
  const reader = knownSession('reader');
  const familyScope = { familyInvitationsOpen: false };
  const launch = authProvider(deletion, null, reader, { familyScope });
  launch.render();
  await tick();
  const signIn = new URL(openTaskSignIn(launch), launch.browser.location.origin);
  const id = signIn.searchParams.get('task');
  launch.visit(`/help?topic=sign-in&task=${id}`);
  launch.render().authTask.leaveWebSignIn(id, launch.browser.location);
  assert.equal(launch.render().authTask.canUseDeletionRecoveryTask(id), true);
  launch.visit(`/forgot-password?task=${id}`);
  launch.render().authTask.leaveWebSignIn(id, launch.browser.location);
  await launch.render().requestPasswordReset(reader.user.email);
  assert.equal(launch.tabItems.has('mintea.web-sign-in-task'), false);

  t.mock.timers.tick(flow.CONFIRMATION_RESEND_DELAY_MS);
  await launch.render().requestPasswordReset(reader.user.email);
  const link = new URL(launch.calls.at(-1)[1]);
  link.searchParams.set('code', 'fixture-reset-code');
  assert.equal(JSON.parse(launch.tabItems.get('mintea.auth-task')).path, deletion);

  const returned = authProvider(link.pathname + link.search, null, reader, {
    familyScope, sharedItems: launch.items, tabStored: launch.tabItems, readAssurance: async () => noSecondFactor,
  });
  returned.render();
  await tick();
  returned.render();
  await tick();
  assert.equal(returned.render().isRecoveringPassword, true);
  await returned.render().updatePassword('Fictional recovered password');
  assert.equal(returned.render().finishAuthTask(reader.user.id).path, deletion);
  assert.equal(returned.render().finishAuthTask(reader.user.id).path, null);
});

test('Family People review continues through password recovery without an invitation on web, iOS or Android', async () => {
  const reader = knownSession('reader');
  const familyScope = { familyInvitationsOpen: false };
  for (const platform of ['web', 'ios', 'android']) {
    const web = platform === 'web';
    const launch = authProvider('/family/accept', null, reader, {
      platform, familyScope, resetVerifier: 'fixture-verifier/recovery', readAssurance: async () => noSecondFactor,
    });
    launch.render();
    await tick();
    const task = launch.render().authTask;
    task.requestFamilyPeopleReview();
    launch.visit('/family?task=people');
    task.rememberGuarded('/family', web ? launch.browser.location : undefined);
    if (web) {
      openTaskSignIn(launch);
      const review = task.peek();
      task.discardPublicTask();
      assert.equal(task.restore(review, null, task.getEpoch()), true);
    }
    launch.visit('/forgot-password');
    await launch.render().requestPasswordReset(reader.user.email);
    const link = new URL(launch.calls.at(-1)[1]);
    link.searchParams.set('code', 'fixture-family-recovery');
    const storage = web ? launch.tabItems : launch.items;
    const saved = JSON.parse(storage.get('mintea.auth-task'));
    assert.deepEqual(saved.path, { kind: 'email-family' });
    assert.equal(storage.has('mintea.auth-intent'), false);

    const returned = web ? authProvider(link.pathname + link.search, null, reader, {
      familyScope, sharedItems: launch.items, tabStored: launch.tabItems, readAssurance: async () => noSecondFactor,
    }) : launch;
    if (web) returned.render();
    else returned.link(link.href);
    await tick();
    returned.render();
    await tick();
    assert.equal(returned.render().isRecoveringPassword, true, platform);
    await returned.render().updatePassword('Fictional recovered password');
    const completion = returned.render().finishAuthTask(reader.user.id);
    assert.deepEqual(flow.signedInDestination(null, completion.path, web),
      { pathname: '/family', params: { task: 'people' } });
    assert.equal(returned.render().finishAuthTask(reader.user.id).path, null);
  }
});

test('a password setup or replacement link resumes only Alerts preferences for the recovered login on every client', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  for (const platform of ['web', 'ios', 'android']) {
    const web = platform === 'web';
    const reader = knownSession('reader');
    const launch = authProvider('/notifications?pane=preferences', null, reader, {
      platform, resetVerifier: 'fixture-verifier/recovery', readAssurance: async () => noSecondFactor,
    });
    launch.render();
    await tick();
    const task = launch.render().authTask;
    if (web) {
      const id = new URL(openTaskSignIn(launch), launch.browser.location.origin).searchParams.get('task');
      assert.equal(launch.render().cancelWebSignIn(id), id);
      launch.visit(`/forgot-password?setup=google&task=${id}`);
      task.leaveWebSignIn(id, launch.browser.location);
    } else {
      task.receiveNative('mintea://notifications?pane=preferences');
      launch.visit('/forgot-password?setup=google');
    }
    const storage = web ? launch.tabItems : launch.items;
    for (let i = 0; i < 2; i++) {
      if (i) t.mock.timers.tick(flow.CONFIRMATION_RESEND_DELAY_MS);
      await launch.render().requestPasswordReset(reader.user.email);
      const saved = JSON.parse(storage.get('mintea.auth-task'));
      assert.deepEqual(saved.path, { kind: 'alert-preferences' });
      assert.equal(saved.expiresAt, Date.now() + flow.WEB_TASK_TTL_MS);
      assert.equal(storage.has('mintea.auth-intent'), false);
      assert.equal(storage.has('mintea.web-sign-in-task'), false);
    }
    const link = new URL(launch.calls.at(-1)[1]);
    assert.deepEqual([...link.searchParams.keys()], ['flow', 'attempt']);
    link.searchParams.set('code', 'fixture-preferences-recovery');
    const returned = web ? authProvider(link.pathname + link.search, null, reader, {
      sharedItems: launch.items, tabStored: launch.tabItems, readAssurance: async () => noSecondFactor,
    }) : launch;
    if (web) returned.render();
    else returned.link(link.href);
    await tick();
    returned.render();
    await tick();
    assert.equal(returned.render().isRecoveringPassword, true, platform);
    await returned.render().updatePassword('Fictional recovered password');
    assert.deepEqual(flow.signedInDestination(null, returned.render().finishAuthTask(reader.user.id).path, web),
      { pathname: '/(tabs)/notifications', params: { pane: 'preferences' } });
    assert.equal(returned.render().finishAuthTask(reader.user.id).path, null);
  }
});

test('a rejected repeat reset preserves the earlier task on its requesting browser or app', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  for (const platform of ['web', 'ios', 'android']) {
    const reader = knownSession('reader');
    let rejected = false;
    const launch = authProvider('/forgot-password', null, reader, {
      platform, resetVerifier: 'issued-verifier/recovery', resetRequest: () => ({ error: rejected ? { status: 429, message: 'Rate limited' } : null }),
    });
    launch.render();
    await tick();
    launch.render().authTask.rememberGuarded('/security/delete-account');
    await launch.render().requestPasswordReset(reader.user.email);
    const link = new URL(launch.calls[0][1]);
    link.searchParams.set('code', 'earlier-reset-code');
    const taskStorage = platform === 'web' ? launch.tabItems : launch.items;
    const originalTask = taskStorage.get('mintea.auth-task');
    assert.equal(JSON.parse(originalTask).path, '/security/delete-account', platform);
    launch.render().authTask.rememberGuarded('/settings');
    t.mock.timers.tick(flow.CONFIRMATION_RESEND_DELAY_MS);
    rejected = true;
    await assert.rejects(launch.render().requestPasswordReset(reader.user.email), /too many attempts/i, platform);
    assert.equal(taskStorage.get('mintea.auth-task'), originalTask, platform);

    const returned = platform === 'web'
      ? authProvider(link.pathname + link.search, null, reader, { sharedItems: launch.items, tabStored: launch.tabItems })
      : launch;
    if (platform === 'web') returned.render();
    else returned.link(link.href);
    await tick();
    assert.equal(returned.render().isRecoveringPassword, true, platform);
    assert.equal(returned.render().authTask.peek(), '/security/delete-account', platform);
  }
});

test('a late reset rejection cannot restore an issued attempt over a newer request or login', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  for (const change of ['new request', 'replacement login', 'sign-out']) {
    const reader = knownSession('reader');
    const started = Promise.withResolvers();
    const response = Promise.withResolvers();
    let hold = false;
    const launch = authProvider('/settings', reader, null, {
      resetRequest() {
        if (!hold) return { error: null };
        started.resolve();
        return response.promise;
      },
    });
    launch.render();
    await tick();
    launch.render();
    await tick();
    await launch.render().requestPasswordReset(reader.user.email);
    const original = launch.items.get('mintea.auth-signed-in-reset');
    assert.ok(original);
    t.mock.timers.tick(flow.CONFIRMATION_RESEND_DELAY_MS);
    hold = true;
    const late = assert.rejects(launch.render().requestPasswordReset(reader.user.email), /too many attempts|session changed/i);
    await started.promise;
    if (change === 'new request') {
      t.mock.timers.tick(flow.CONFIRMATION_RESEND_DELAY_MS);
      const next = authProvider('/settings', reader, null, { sharedItems: launch.items, resetVerifier: 'newer-verifier' });
      next.render();
      await tick();
      next.render();
      await tick();
      await next.render().requestPasswordReset(reader.user.email);
    } else if (change === 'replacement login') {
      launch.store(knownSession('reader', 1, 'different-login'));
    } else {
      await launch.render().signOut();
    }
    const latest = new Map(launch.items);
    assert.notEqual(latest.get('mintea.auth-signed-in-reset'), original, change);
    response.resolve({ error: { status: 429, message: 'Rate limited' } });
    await late;
    assert.deepEqual(launch.items, latest, change);
  }
});

test('a reset retry never restores an unconfirmed send or supersedes an ambiguously sent retry', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  for (const firstStatus of [null, 502]) {
    let status = firstStatus;
    const view = authProvider('/forgot-password', null, null, {
      resetRequest: () => ({ error: status ? { status, message: 'Request failed' } : null }),
    });
    view.render();
    await tick();
    const send = () => view.render().requestPasswordReset('reader@example.test');
    if (status) await assert.rejects(send(), /confirm the reset email/i);
    else await send();
    const first = view.items.get('mintea.auth-signed-in-reset');
    assert.ok(first);
    const firstMarker = view.items.get('mintea.auth-email-link-sent');
    assert.equal(JSON.parse(firstMarker).confirmed, firstStatus === null);
    await assert.rejects(send(), { retryHint: 'email-cooldown' });
    assert.equal(view.calls.length, 1);
    t.mock.timers.tick(flow.CONFIRMATION_RESEND_DELAY_MS);
    status = firstStatus ? 429 : 502;
    await assert.rejects(send(), firstStatus ? /too many attempts/i : /confirm the reset email/i);
    assert.notEqual(view.items.get('mintea.auth-signed-in-reset'), first);
    assert.equal(view.items.has('mintea.auth-signed-in-reset'), !firstStatus);
    assert.equal(JSON.parse(view.items.get('mintea.auth-email-link-sent') ?? 'null')?.confirmed, firstStatus ? undefined : false);

    status = null;
    t.mock.timers.tick(flow.CONFIRMATION_RESEND_DELAY_MS);
    await send();
    assert.match(JSON.parse(view.items.get('mintea.auth-email-link-sent')).marker, /^[a-f0-9]{64}$/);
    assert.notEqual(view.items.get('mintea.auth-email-link-sent'), firstMarker);
  }
});

test('stalled reset mail stops waiting on timeout and leaves its issued link usable', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const started = Promise.withResolvers();
  const reply = Promise.withResolvers();
  const view = authProvider('/forgot-password', null, null, {
    resetRequest(signal) { started.resolve(signal); return reply.promise; },
  });
  view.render();
  await tick();
  const sending = assert.rejects(view.render().requestPasswordReset('reader@example.test'), /confirm the reset email.*check your inbox/i);
  const signal = await started.promise;
  const record = view.items.get('mintea.auth-signed-in-reset');
  assert.ok(record);
  assert.equal(signal.aborted, false);
  t.mock.timers.tick(20_000);
  await sending;
  assert.equal(signal.aborted, true);
  reply.resolve({ error: { message: 'Late failure' } });
  await tick();
  assert.equal(view.items.get('mintea.auth-signed-in-reset'), record);
  assert.equal(view.items.get(`${view.key}-code-verifier`), 'recovery-verifier');
  assert.deepEqual(view.revocations, []);
});

test('going back stops reset mail before a late verifier or reply can replace a new attempt', async () => {
  for (const waitingFor of ['verifier', 'response']) {
    const started = Promise.withResolvers();
    const release = Promise.withResolvers();
    const sharedItems = new Map();
    const old = authProvider('/forgot-password', null, null, {
      sharedItems, resetVerifier: 'abandoned-verifier',
      beforeResetVerifier: waitingFor === 'verifier' ? () => { started.resolve(); return release.promise; } : undefined,
      resetRequest: waitingFor === 'response' ? (signal) => { started.resolve(signal); return release.promise; } : undefined,
    });
    const next = authProvider('/forgot-password', null, null, { sharedItems, resetVerifier: 'new-verifier' });
    old.render();
    next.render();
    await tick();
    const back = new AbortController();
    const sending = assert.rejects(old.render().requestPasswordReset('previous@example.test', null, back.signal), /stopped waiting/i);
    const transport = await started.promise;
    back.abort();
    await sending;
    if (transport) assert.equal(transport.aborted, true);

    await next.render().requestPasswordReset('next@example.test');
    const record = sharedItems.get('mintea.auth-signed-in-reset');
    assert.ok(record);
    release.resolve({ error: { message: 'Late failure' } });
    await tick();
    assert.equal(sharedItems.get('mintea.auth-signed-in-reset'), record);
    assert.equal(sharedItems.get(`${old.key}-code-verifier`), 'new-verifier');
    assert.equal(old.calls.length, waitingFor === 'verifier' ? 0 : 1);
    assert.deepEqual(old.revocations, []);
  }
});

test('sign-out accepts a stored rotation of the same session and revokes the newer token', async () => {
  const first = knownSession('first');
  const refreshed = knownSession('first', 1);
  const view = authProvider('/settings', first);
  view.render();
  await tick();
  const old = view.render();
  view.store(refreshed);
  await old.signOut();
  assert.equal(view.render().session, null);
  assert.equal(view.items.has(view.key), false);
  assert.deepEqual(view.revocations, [[refreshed.access_token, 'local']]);
});

test('an invitation switch publishes only an in-memory handoff after local sign-out on web and native', async () => {
  for (const [platform, pasted] of [['web', true], ['web', false], ['ios', true]]) {
    const first = knownSession('first');
    const next = knownSession('following');
    const token = 'a'.repeat(64);
    const invite = { token, pasted, from: pasted ? null : token };
    const view = authProvider('/family/accept', first, null, { platform });
    view.render();
    await tick();
    const old = view.render();
    await old.switchFamilyAccount(invite, () => true);
    assert.equal(view.render().session, null);
    assert.equal(view.render().authTask.signInStatus(), 'switch-account');
    assert.deepEqual(view.render().familySwitch, invite);
    assert.equal(view.tabItems.has(view.key + '-interrupted-exit'), false);
    assert.equal([...view.items.values(), ...view.tabItems.values()].some((value) => value.includes(token)), false);
    await assert.rejects(old.client.accessToken(), /session changed/);

    view.setPasswordSession(next);
    await view.render().signIn('following@example.test', 'fixture-password', true);
    assert.equal(view.render().session.user.id, 'following');
    assert.deepEqual(view.render().familySwitch, invite);
    assert.equal(view.render().authReturn, null);
    view.signIn(knownSession('unrelated'));
    assert.equal(view.render().familySwitch, null);
  }
});

test('a retried switch retains only the invitation that still owns the local exit', async () => {
  for (const platform of ['web', 'ios', 'android']) {
    for (const outcome of ['finished', 'left', 'replaced']) {
      const ready = Promise.withResolvers();
      const release = Promise.withResolvers();
      const invite = 'a'.repeat(64);
      const original = knownSession('reader');
      let active = true;
      let fault = false;
      let pause = false;
      const view = authProvider('/family/accept', original, null, {
        platform,
        async beforeStorageWrite() {
          if (fault) throw new Error('Sign-in storage denied');
          if (pause) { ready.resolve(); await release.promise; }
        },
      });
      view.render();
      await tick();
      const initial = view.render();
      fault = true;
      await assert.rejects(initial.authTask.endSession('switch-account', initial.signOut));
      fault = false;
      pause = true;
      const retry = view.render();
      assert.equal(retry.retryingAccountSwitch, true);
      const exit = retry.retryAccountSwitchWithInvite(invite, () => active);
      const settled = outcome === 'finished' ? exit : assert.rejects(exit, /session changed/i);
      await ready.promise;
      if (outcome === 'left') active = false;
      if (outcome === 'replaced') view.signIn(knownSession('replacement'));
      release.resolve();
      await settled;
      const state = view.render();
      assert.equal(state.resumedInvite, outcome === 'finished' ? invite : null);
      assert.equal(state.session?.user.id ?? null, { finished: null, left: 'reader', replaced: 'replacement' }[outcome]);
      assert.equal(state.authTask.signInStatus(), outcome === 'finished' ? 'switch-account' : null);
      assert.equal([...view.items.values(), ...view.tabItems.values()].some((value) => value.includes(invite)), false);
    }
  }
});

test('a duplicate SDK exit cannot retire a confirmed invitation or interrupt the next sign-in', async () => {
  for (const platform of ['web', 'ios', 'android']) {
    const invite = { token: 'a'.repeat(64), pasted: true, from: null };
    const view = authProvider('/family/accept', knownSession('first'), null, { platform });
    view.render();
    await tick();
    await view.render().switchFamilyAccount(invite, () => true);
    const exited = view.render();
    view.notify('SIGNED_OUT', null);
    await tick();
    assert.equal(view.render().sessionScope, exited.sessionScope, platform);
    assert.deepEqual(view.render().familySwitch, invite);
    assert.equal(view.render().authTask.signInStatus(), 'switch-account');
    view.setPasswordSession(knownSession('following'));
    await view.render().signIn('following@example.test', 'fixture-password', true);
    assert.deepEqual(view.render().familySwitch, invite);
    view.receive('SIGNED_OUT', null);
    await tick();
    assert.equal(view.render().session, null);
    assert.equal(view.render().familySwitch, null);
  }
});

test('a confirmed native invitation survives loss of focus after the final removal write', async () => {
  for (const platform of ['ios', 'android']) {
    const key = 'sb-project-auth-token';
    const invite = { token: 'a'.repeat(64), pasted: true, from: null };
    let focused = true;
    const memory = (afterSet = () => {}) => {
      const values = new Map();
      return {
        getItem: async (name) => values.get(name) ?? null,
        setItem: async (name, value) => { values.set(name, value); afterSet(name, value); },
        removeItem: async (name) => { values.delete(name); },
      };
    };
    const secure = memory((name, value) => {
      if (name === key && value.startsWith('session-v2:removed:')) focused = false;
    });
    const nativeStorage = createNativeSessionStorage(secure, memory());
    await nativeStorage.setItem(key, JSON.stringify(knownSession('first')));
    const view = authProvider('/family/accept', null, null, { platform, nativeStorage });
    view.render();
    await tick();
    await view.render().switchFamilyAccount(invite, () => focused);
    assert.equal(focused, false);
    assert.equal(await nativeStorage.getItem(key), null);
    assert.equal(view.render().session, null);
    assert.deepEqual(view.render().familySwitch, invite, platform);
    assert.equal(view.render().authTask.signInStatus(), 'switch-account');
  }
});

test('a failed or superseded invitation switch keeps the current login and leaves no handoff', async () => {
  for (const platform of ['web', 'ios']) {
    const checked = Promise.withResolvers();
    const release = Promise.withResolvers();
    const first = knownSession('first');
    const replacement = knownSession('replacement');
    let fault = false;
    let pause = false;
    const view = authProvider('/family/accept', first, null, {
      platform,
      async beforeStorageWrite() {
        if (fault) throw new Error('Sign-in storage denied');
        if (pause) { checked.resolve(); await release.promise; }
      },
    });
    view.render();
    await tick();
    const old = view.render();
    const invite = { token: 'a'.repeat(64), pasted: true, from: null };
    await assert.rejects(old.switchFamilyAccount({ ...invite, token: 'invalid' }, () => true), /valid family invitation/);
    fault = true;
    await assert.rejects(old.switchFamilyAccount(invite, () => true), /Allow site data/);
    fault = false;
    assert.equal(view.render().familySwitch, null);
    assert.equal(view.render().session.user.id, 'first');

    let currentInput = invite.token;
    pause = true;
    const switching = assert.rejects(old.switchFamilyAccount(invite, () => currentInput === invite.token), /session changed/i);
    await checked.promise;
    currentInput = 'b'.repeat(64);
    release.resolve();
    await switching;
    assert.equal(view.render().familySwitch, null);
    assert.equal(view.render().session.user.id, 'first');
    assert.deepEqual(view.revocations, []);

    const stale = old.switchFamilyAccount(invite, () => true);
    view.signIn(replacement);
    await assert.rejects(stale, /session changed/);
    assert.equal(view.render().session.user.id, 'replacement');
    assert.equal(view.render().familySwitch, null);
  }
});

test('a web invitation switch interrupted by reload or a storage failure keeps the saved login private', async () => {
  const invite = { token: 'a'.repeat(64), pasted: true, from: null };
  const first = knownSession('first', 1, randomUUID());
  const storage = Promise.withResolvers();
  let blocked = false;
  const view = authProvider('/family/accept', first, null, {
    beforeStorageWrite() { if (blocked) return storage.promise; },
  });
  view.render();
  await tick();
  view.render();
  await tick();
  const current = view.render();
  assert.equal(current.queryViewer, 'first');
  blocked = true;
  const exit = assert.rejects(current.switchFamilyAccount(invite, () => true), /Allow site data/);
  const warningKey = view.key + '-interrupted-exit';
  assert.equal(view.render().isSigningOut, false);
  current.dismissExitWarning();
  assert.equal(view.tabItems.get(warningKey), boundaries.localSessionId(first));
  assert.equal(view.items.has(warningKey), false);
  assert.equal([...view.items.values(), ...view.tabItems.values()].some((value) => value.includes(invite.token)), false);

  const during = new Map(view.tabItems);
  storage.reject(new Error('locked'));
  await exit;
  assert.equal(view.tabItems.get(warningKey), during.get(warningKey));
  assert.equal(view.render().familySwitch, null);
  assert.equal(view.render().verificationExit, 'failed');
  assert.equal(view.render().queryViewer, null);
  assert.deepEqual(view.revocations, []);

  const rotated = knownSession('first', 2, boundaries.localSessionId(first));
  let checks = 0;
  const reloaded = authProvider('/dashboard', rotated, null, {
    tabStored: during, readAssurance: async () => { checks++; return noSecondFactor; },
  });
  reloaded.render();
  await tick();
  const warning = reloaded.render();
  assert.equal(warning.verificationExit, 'failed');
  assert.equal(warning.queryViewer, null);
  assert.equal(warning.familySwitch, null);
  assert.equal(checks, 0);
  assert.equal('resumeVerification' in warning, false);
  await warning.signOut();
  await tick();
  assert.equal(reloaded.render().session, null);
  assert.equal(reloaded.render().queryViewer, null);
  assert.equal(reloaded.tabItems.has(warningKey), false);

  const replaced = authProvider('/dashboard', knownSession('replacement'), null, { tabStored: during });
  replaced.render();
  await tick();
  replaced.render();
  await tick();
  assert.equal(replaced.render().queryViewer, 'replacement');
  assert.equal(replaced.render().verificationExit, null);
  assert.equal(replaced.tabItems.has(warningKey), false);
});

test('an abandoned web invitation switch clears only the warning it introduced', async () => {
  for (const priorFailure of [false, true]) {
    const invite = { token: 'a'.repeat(64), pasted: true, from: null };
    const first = knownSession('first');
    const storage = Promise.withResolvers();
    let blocked = false;
    let focused = true;
    const view = authProvider('/family/accept', first, null, {
      beforeStorageWrite() { if (blocked) return storage.promise; },
    });
    view.render();
    await tick();
    view.render();
    await tick();
    const warningKey = view.key + '-interrupted-exit';
    if (priorFailure) view.tabItems.set(warningKey, boundaries.localSessionId(first));
    blocked = true;
    const exit = assert.rejects(view.render().switchFamilyAccount(invite, () => focused), /session changed/i);
    assert.equal(view.tabItems.has(warningKey), true);
    focused = false;
    storage.resolve();
    await exit;
    assert.equal(view.tabItems.has(warningKey), priorFailure);
    assert.equal(view.render().queryViewer, 'first');
    assert.equal(view.render().familySwitch, null);
    assert.deepEqual(view.revocations, []);
  }
});

test('an older web invitation switch cannot clear the warning for a newer exit', async () => {
  const invite = { token: 'a'.repeat(64), pasted: true, from: null };
  const first = knownSession('first');
  const previousStorage = Promise.withResolvers();
  const nextStorage = Promise.withResolvers();
  const view = authProvider('/family/accept', first, null, {
    beforeStorageWrite() { return blockedStorage?.promise; },
  });
  let blockedStorage;
  view.render();
  await tick();
  view.render();
  await tick();
  const warningKey = view.key + '-interrupted-exit';
  let focused = true;
  blockedStorage = previousStorage;
  const previous = assert.rejects(view.render().switchFamilyAccount(invite, () => focused), /session changed/i);
  await tick();
  focused = false;
  blockedStorage = nextStorage;
  const next = assert.rejects(view.render().switchFamilyAccount(invite, () => true), /Allow site data/);
  await tick();
  previousStorage.resolve();
  await previous;
  assert.equal(view.tabItems.get(warningKey), boundaries.localSessionId(first));
  nextStorage.reject(new Error('locked'));
  await next;
  assert.equal(view.tabItems.get(warningKey), boundaries.localSessionId(first));
  assert.equal(view.render().familySwitch, null);
});

test('web Google resumes a blank Family review without storing the pasted invitation', async () => {
  const token = 'a'.repeat(64);
  const launch = authProvider('/sign-in?status=switch-account&resume=family-switch', null);
  launch.render();
  await tick();
  await launch.render().signInWithProvider('google', token, true, true);
  assert.equal(launch.authorizations[0].options.queryParams.prompt, 'select_account');
  const href = webOAuthReturn(launch);
  assert.equal(href.includes(token), false);
  assert.equal([...launch.items.values(), ...launch.tabItems.values()].some((value) => value.includes(token)), false);

  const returned = authProvider(href, null, knownSession('following'), { stored: launch.items, tabStored: launch.tabItems });
  returned.render();
  await tick();
  assert.equal(returned.render().authReturn.reviewFamily, true);
  assert.equal(returned.render().authReturn.invite, null);
  assert.equal(returned.render().familySwitch, null);
});

test('local sign-out completes during a stalled revocation and preserves a later login and verifier', async () => {
  for (const [platform, hasLocks] of [['web', true], ['web', false], ['ios', false]]) {
    const requests = [];
    const revoke = Promise.withResolvers();
    const first = knownSession('first');
    const view = authProvider('/settings', first, null, {
      platform,
      locks: hasLocks ? { request: async (_key, _options, command) => command() } : undefined,
      revokeSession: async (token, scope) => { requests.push([token, scope]); return revoke.promise; },
    });
    view.render();
    await tick();
    const old = view.render();
    await old.signOut();
    assert.deepEqual(requests, [[first.access_token, 'local']]);
    assert.equal(view.render().session, null);
    assert.equal(view.items.has(view.key), false);
    await assert.rejects(old.client.accessToken(), /session changed/);

    // The SDK can notify subscribers about a refresh whose write happened
    // before sign-out removed the session from storage.
    view.notify('TOKEN_REFRESHED', knownSession('first', 1));
    assert.equal(view.render().session, null);

    const next = knownSession('following');
    view.setPasswordSession(next);
    await view.render().signIn('following@example.test', 'fixture-password');
    view.items.set(`${view.key}-code-verifier`, 'new-verifier');
    view.items.set('mintea.auth-signed-in-reset', 'other-reset');
    revoke.resolve({ error: null });
    await tick();
    assert.deepEqual(JSON.parse(view.items.get(view.key)), next);
    assert.equal(view.items.get(`${view.key}-code-verifier`), 'new-verifier');
    assert.equal(view.items.get('mintea.auth-signed-in-reset'), 'other-reset');
    assert.equal(view.render().session.user.id, 'following');
  }
});

test('native account switching covers the pending write and signs out before key cleanup finishes', async () => {
  for (const platform of ['ios', 'android']) {
    const key = 'sb-project-auth-token';
    const staged = Promise.withResolvers();
    const write = Promise.withResolvers();
    const cleaning = Promise.withResolvers();
    const cleanup = Promise.withResolvers();
    let removing = false;
    function memory() {
      const values = new Map();
      return {
        getItem: async (name) => values.get(name) ?? null,
        async setItem(name, value) {
          if (name === key && value.startsWith('session-v2:removed:')) {
            staged.resolve();
            await write.promise;
            removing = true;
          }
          values.set(name, value);
        },
        async removeItem(name) {
          if (removing && name === key + '.session-v2.staged') {
            cleaning.resolve();
            await cleanup.promise;
          }
          values.delete(name);
        },
      };
    }
    const nativeStorage = createNativeSessionStorage(memory(), memory());
    await nativeStorage.setItem(key, JSON.stringify(knownSession('reader')));
    const view = authProvider('/settings', null, null, { platform, nativeStorage });
    view.render();
    await tick();
    const signedIn = view.render();
    assert.equal(signedIn.session.user.id, 'reader');
    const leave = signedIn.authTask.endSession('switch-account', signedIn.signOut);
    try {
      await staged.promise;
      assert.equal(view.render().isSigningOut, true, platform);
      assert.equal(view.render().authTask.signInStatus(), null);
      write.resolve();
      await cleaning.promise;
      const afterCommit = view.render();
      assert.equal(afterCommit.session, null);
      assert.equal(afterCommit.isSigningOut, false);
      assert.equal(afterCommit.queryViewer, null);
      assert.equal(afterCommit.authTask.signInStatus(), 'switch-account');
      await assert.rejects(signedIn.client.accessToken(), /session changed/);
    } finally {
      write.resolve();
      cleanup.resolve();
      await leave;
    }
  }
});

test('another browser login during a delayed exit is never hidden by the previous reader', async () => {
  const paused = Promise.withResolvers();
  const release = Promise.withResolvers();
  let stall = false;
  const view = authProvider('/settings', knownSession('reader'), null, {
    beforeStorageWrite() { if (stall) { paused.resolve(); return release.promise; } },
  });
  view.render();
  await tick();
  stall = true;
  const current = view.render();
  const leave = current.authTask.endSession('signed-out', current.signOut);
  const rejected = assert.rejects(leave, /session changed/);
  try {
    await paused.promise;
    assert.equal(view.render().isSigningOut, true);
    const replacement = knownSession('new-login');
    view.store(replacement);
    view.notify('SIGNED_IN', replacement);
    assert.equal(view.render().session.user.id, 'new-login');
    assert.equal(view.render().isSigningOut, false);
  } finally {
    release.resolve();
    await rejected;
  }
  assert.equal(view.render().session.user.id, 'new-login');
});

test('iOS keeps an upgraded login but never restores the previous reader on reinstall', async () => {
  const key = 'sb-project-auth-token';
  const memory = () => {
    const values = new Map();
    return {
      getItem: async name => values.get(name) ?? null,
      setItem: async (name, value) => { values.set(name, value); },
      removeItem: async name => { values.delete(name); },
      activateSignIn(name, value) { values.set(name, value); },
    };
  };
  const secure = memory();
  const prior = memory();
  const first = knownSession('first', 1, randomUUID());
  const next = knownSession('second', 1, randomUUID());
  await createNativeSessionStorage(secure, prior).setItem(key, JSON.stringify(first));
  const checks = [];
  async function launch(local) {
    const view = authProvider('/dashboard', null, null, {
      platform: 'ios', nativeStorage: createNativeSessionStorage(secure, local, randomUUID),
      nativeExitWarning: createNativeExitWarning(local, key),
      readAssurance: async token => { checks.push(token); return noSecondFactor; },
    });
    assert.equal(view.render().queryViewer, null);
    await tick();
    view.render();
    await tick();
    return view;
  }
  const upgraded = await launch(prior);
  assert.equal(upgraded.render().queryViewer, first.user.id);
  checks.length = 0;
  const fresh = memory();
  const reinstalled = await launch(fresh);
  assert.equal(reinstalled.render().session, null);
  assert.equal(reinstalled.render().queryViewer, null);
  assert.deepEqual(checks, []);
  reinstalled.setPasswordSession(next);
  await reinstalled.render().signIn(next.user.email, 'A fictional password');
  assert.equal(reinstalled.render().mfaStatus, 'checking');
  await tick();
  assert.equal(reinstalled.render().queryViewer, next.user.id);
  assert.equal((await launch(fresh)).render().queryViewer, next.user.id);
  assert.equal((await launch(memory())).render().session, null);
  assert.equal(checks.includes(first.access_token), false);
});

test('native sign-out reports an unwritten deletion and retries the durable session', async () => {
  const key = 'sb-project-auth-token';
  const memory = (before = () => {}) => {
    const values = new Map();
    return {
      getItem: async (name) => values.get(name) ?? null,
      setItem: async (name, value) => { before(name); values.set(name, value); },
      removeItem: async (name) => { before(name); values.delete(name); },
    };
  };
  let locked = false;
  const secure = memory((name) => { if (locked && name === key) throw new Error('Keystore write failed'); });
  const legacy = memory();
  const open = () => createNativeSessionStorage(secure, legacy);
  const nativeStorage = open();
  const first = knownSession('first', 1, randomUUID());
  await nativeStorage.setItem(key, JSON.stringify(first));
  const requests = [];
  const view = authProvider('/settings', null, null, {
    platform: 'ios', nativeStorage, nativeExitWarning: createNativeExitWarning(legacy, key),
    revokeSession: async (...args) => { requests.push(args); },
  });
  view.render();
  await tick();
  assert.equal(view.render().session.user.id, 'first');

  locked = true;
  await assert.rejects(view.render().signOut(), /Keystore write failed/);
  assert.equal(view.render().isSigningOut, false);
  assert.equal(view.render().session.user.id, 'first');
  assert.equal(view.render().verificationExit, 'failed');
  assert.equal(view.render().queryViewer, null);
  assert.deepEqual(requests, []);
  assert.equal(await nativeStorage.getItem(key), null);
  assert.equal(await open().getItem(key), JSON.stringify(first));

  locked = false;
  const restarted = authProvider('/dashboard', null, null, {
    platform: 'ios', nativeStorage: open(), nativeExitWarning: createNativeExitWarning(legacy, key),
  });
  assert.equal(restarted.render().queryViewer, null);
  await tick();
  assert.equal(restarted.render().verificationExit, 'failed');
  assert.equal(restarted.render().queryViewer, null);
  await tick();
  assert.equal(restarted.render().queryViewer, null);
  await view.render().signOut();
  assert.equal(view.render().session, null);
  assert.equal(await open().getItem(key), null);
  assert.deepEqual(requests, [[first.access_token, 'local']]);
  assert.equal(await legacy.getItem(key + '.session-v2.exit'), null);
});

test('native sign-out keeps its retry warning when the keystore retires a login but plaintext cleanup fails', async () => {
  const key = 'sb-project-auth-token';
  const retirement = key + '.session-v2.legacy-retired';
  const warning = key + '.session-v2.exit';
  const original = knownSession('reader', 1, randomUUID());
  const secureValues = new Map();
  const legacyValues = new Map();
  let legacyReadOnly = false;
  function memory(values) {
    return {
      getItem: async (name) => values.get(name) ?? null,
      async setItem(name, value) {
        if (legacyReadOnly && values === legacyValues && name === retirement) throw new Error('Legacy marker blocked');
        values.set(name, value);
      },
      async removeItem(name) {
        if (legacyReadOnly && values === legacyValues && name === key) throw new Error('Legacy deletion blocked');
        values.delete(name);
      },
    };
  }
  const secure = memory(secureValues);
  const legacy = memory(legacyValues);
  const nativeStorage = createNativeSessionStorage(secure, legacy);
  await nativeStorage.setItem(key, JSON.stringify(original));
  const view = authProvider('/settings', null, null, {
    platform: 'ios', nativeStorage, nativeExitWarning: createNativeExitWarning(legacy, key),
  });
  view.render();
  await tick();
  view.render();
  await tick();
  assert.equal(view.render().queryViewer, 'reader');

  legacyValues.delete(retirement);
  legacyValues.set(key, JSON.stringify(original));
  legacyReadOnly = true;
  await assert.rejects(view.render().signOut(), /legacy sign-in/i);
  const failed = view.render();
  assert.equal(failed.verificationExit, 'failed');
  assert.equal(failed.queryViewer, null);
  assert.equal(await nativeStorage.getItem(key), null);
  assert.equal(legacyValues.get(warning), boundaries.localSessionId(original));
  assert.deepEqual(view.revocations, []);

  const restarted = authProvider('/dashboard', null, null, {
    platform: 'ios', nativeStorage: createNativeSessionStorage(secure, legacy),
    nativeExitWarning: createNativeExitWarning(legacy, key),
  });
  restarted.render();
  await tick();
  assert.equal(restarted.render().queryViewer, null);
  assert.ok(restarted.render().signInRestore);

  legacyReadOnly = false;
  await failed.signOut();
  assert.equal(view.render().session, null);
  assert.equal(legacyValues.has(warning), false);
  assert.deepEqual(view.revocations, [[original.access_token, 'local']]);
  await restarted.render().signInRestore.retry();
  assert.equal(restarted.render().signInRestore, null);
  secureValues.clear();
  assert.equal(await createNativeSessionStorage(secure, legacy).getItem(key), null);
});

test('a failed native account switch keeps its chooser through a cold restart, then clears it', async () => {
  const key = 'sb-project-auth-token';
  let locked = false;
  const store = (secure = false) => {
    const values = new Map();
    return {
      getItem: async (name) => values.get(name) ?? null,
      async setItem(name, value) {
        if (secure && locked && name === key) throw new Error('Keystore locked');
        values.set(name, value);
      },
      removeItem: async (name) => { values.delete(name); },
    };
  };
  const secure = store(true);
  const legacy = store();
  const nativeStorage = createNativeSessionStorage(secure, legacy);
  const original = knownSession('reader', 1, randomUUID());
  await nativeStorage.setItem(key, JSON.stringify(original));
  const open = () => authProvider('/dashboard', null, null, {
    platform: 'android', nativeStorage: createNativeSessionStorage(secure, legacy),
    nativeExitWarning: createNativeExitWarning(legacy, key),
  });
  const view = open();
  view.render();
  await tick();
  view.render();
  await tick();
  const auth = view.render();
  assert.equal(auth.queryViewer, 'reader');
  locked = true;
  await assert.rejects(auth.authTask.endSession('switch-account', auth.signOut), /Keystore locked/);
  assert.equal(view.render().retryingAccountSwitch, true);
  assert.equal(view.render().queryViewer, null);
  const restarted = open();
  restarted.render();
  await tick();
  const retry = restarted.render();
  assert.equal(retry.retryingAccountSwitch, true);
  assert.equal(retry.verificationExit, 'failed');
  assert.equal(retry.queryViewer, null);
  locked = false;
  await retry.authTask.endSession('switch-account', retry.signOut);
  assert.equal(restarted.render().authTask.signInStatus(), 'switch-account');
  assert.equal(restarted.render().retryingAccountSwitch, false);
  assert.equal(await legacy.getItem(key + '.session-v2.exit'), null);
  assert.equal(await nativeStorage.getItem(key), null);
});

test('unlocking after a failed phone exit allows retry without exposing the saved login', async () => {
  const key = 'sb-project-auth-token';
  const cache = new Map();
  const keystore = new Map();
  let locked = false;
  function memory(data) {
    return {
      getItem: async (name) => data.get(name) ?? null,
      setItem: async (name, value) => {
        if (locked && name === key) throw new Error('Keystore locked');
        data.set(name, value);
      },
      removeItem: async (name) => { data.delete(name); },
    };
  }
  const legacy = memory(cache);
  const secure = memory(keystore);
  const nativeStorage = createNativeSessionStorage(secure, legacy);
  const original = knownSession('first', 1, randomUUID());
  await nativeStorage.setItem(key, JSON.stringify(original));
  let reads = 0;
  const verification = Promise.withResolvers();
  const view = authProvider('/settings', null, null, {
    platform: 'android', nativeStorage, nativeExitWarning: createNativeExitWarning(legacy, key),
    readAssurance: async () => ++reads === 1 ? noSecondFactor : verification.promise,
  });
  view.render();
  await tick();
  view.render();
  await tick();
  assert.equal(view.render().queryViewer, 'first');
  locked = true;
  await assert.rejects(view.render().signOut(), /Keystore locked/);
  assert.equal(view.render().verificationExit, 'failed');
  assert.equal(view.render().queryViewer, null);
  assert.equal(await nativeStorage.getItem(key), null);
  locked = false;
  assert.equal('resumeVerification' in view.render(), false);
  assert.equal(view.render().mfaStatus, 'checking');
  assert.equal(view.render().queryViewer, null);
  assert.equal(await nativeStorage.getItem(key), null);
  verification.resolve(noSecondFactor);
  await tick();
  assert.equal(view.render().queryViewer, null);
  assert.equal(reads, 1);
  await view.render().signOut();
  assert.equal(view.render().session, null);
  assert.equal(await createNativeSessionStorage(secure, legacy).getItem(key), null);
  assert.equal(cache.has(key + '.session-v2.exit'), false);
});

test('replacement during an offline sign-out cannot fall through to an unconditional SDK sign-out', async () => {
  let writesBeforeInterruption = Infinity;
  const next = knownSession('following');
  const view = authProvider('/settings', knownSession('first'), null, {
    beforeStorageWrite() {
      if (--writesBeforeInterruption !== 0) return;
      view.store(next);
      view.items.set(`${view.key}-code-verifier`, 'second-reader');
    },
  });
  view.render();
  await tick();
  view.disconnect();
  // The tab-scoped task cleanup leaves the first shared write for conditional logout.
  writesBeforeInterruption = 1;
  await assert.rejects(view.render().signOut(), /session changed/);
  assert.deepEqual(JSON.parse(view.items.get(view.key)), next);
  assert.equal(view.items.get(`${view.key}-code-verifier`), 'second-reader');
});

test('a signed-in reset requires the current verified email and attaches a session-bound attempt', async () => {
  const first = knownSession('first');
  const view = authProvider('/settings', first);
  view.render();
  await tick();
  view.render();
  await tick();
  const current = view.render();
  await assert.rejects(current.requestPasswordReset('someone-else@example.test'), /email address on your Mintea account/);
  assert.deepEqual(view.calls, []);
  await current.requestPasswordReset(' First@example.test ');
  const [[email, href]] = view.calls;
  assert.equal(email, 'first@example.test');
  const url = new URL(href);
  assert.equal(url.pathname, '/reset-password');
  const attempt = url.searchParams.get('attempt');
  assert.ok(attempt.startsWith(flow.SIGNED_IN_RESET_PREFIX));
  const stored = view.items.get('mintea.auth-signed-in-reset');
  assert.ok(flow.matchesSignedInReset(stored, attempt, 'first-session', Date.now()));
  assert.equal(href.includes('first-session'), false);
  view.store(knownSession('next'));
  await assert.rejects(current.requestPasswordReset('first@example.test'), /session changed/);
  assert.equal(view.calls.length, 1);
});

function browserResetAttempt(name) {
  const attempt = `${flow.SIGNED_IN_RESET_PREFIX}${name}`;
  return {
    path: `/reset-password?flow=recovery&attempt=${attempt}&code=${name}-code`,
    record: JSON.stringify({ attempt, sessionId: 'first-session', expiresAt: Date.now() + 60_000 }),
    verifier: `${name}-verifier`,
  };
}

test('sign-out clears the previous reader’s link error while preserving a new sign-out prompt', async () => {
  const first = knownSession('first');
  const reset = browserResetAttempt('expired');
  const view = authProvider(reset.path, first, null, { stored: [['mintea.auth-signed-in-reset', reset.record]] });
  view.items.set(`${view.key}-code-verifier`, reset.verifier);
  view.render();
  await tick();
  const current = view.render();
  assert.equal(current.session.user.id, 'first');
  assert.equal(current.authReturn?.outcome, 'failed');
  assert.match(current.linkError, /expired/);

  view.disconnect();
  await current.authTask.endSession('switch-account', current.signOut);
  const signedOut = view.render();
  assert.equal(signedOut.session, null);
  assert.equal(signedOut.authReturn, null);
  assert.equal(signedOut.linkError, null);
  assert.equal(signedOut.authTask.signInStatus(), 'switch-account');
});

for (const flowName of ['recovery', 'oauth']) {
  test(`a new tab can sign in while the ${flowName} code exchange is still pending`, async () => {
    const serial = boundaries.createAuthCommandQueue();
    const locks = { request: (_key, _options, command) => serial(command) };
    const sharedItems = new Map();
    const first = flowName === 'recovery' ? knownSession('first') : null;
    const reset = browserResetAttempt('pending');
    const delayed = Promise.withResolvers();
    const launch = authProvider('/sign-in', null, null, { sharedItems });
    launch.render();
    await tick();
    if (!first) await launch.render().signInWithProvider('google');
    const incoming = authProvider(first ? reset.path : webOAuthReturn(launch), first, knownSession('first', 1, 'stale'), {
      sharedItems, locks, tabStored: launch.tabItems, deferExchange: delayed.promise,
    });
    const verifier = `${incoming.key}-code-verifier`;
    if (first) {
      sharedItems.set('mintea.auth-signed-in-reset', reset.record);
      sharedItems.set(verifier, reset.verifier);
    }
    const other = authProvider('/settings', first, null, { sharedItems, locks });
    other.render();
    await tick();
    incoming.render();
    await tick();
    assert.equal((first ? incoming.storedCodeExchanges : incoming.oauthExchanges).length, 1);
    assert.equal(sharedItems.has(verifier), false);
    if (first) await other.render().signOut();
    const replacement = knownSession('replacement');
    other.setPasswordSession(replacement);
    const login = other.render().signIn(replacement.user.email, 'fixture-password');
    try {
      await tick();
      assert.deepEqual(other.render().session, replacement, 'login completed before the old exchange returned');
      sharedItems.set(verifier, 'new-verifier');
    } finally {
      delayed.resolve();
      await login;
      await tick();
    }
    assert.deepEqual(JSON.parse(sharedItems.get(other.key)), replacement);
    assert.equal(sharedItems.get(verifier), 'new-verifier');
    assert.equal(other.render().isRecoveringPassword, false);
    assert.notEqual(incoming.render().session?.user.id, 'first');
  });
}

test('a stalled browser recovery releases startup and a later reply cannot reopen the account', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const delayed = Promise.withResolvers();
  const first = knownSession('first');
  const reset = browserResetAttempt('slow');
  const callback = authProvider(reset.path, first, knownSession('first', 2, 'unconfirmed'), {
    stored: [['mintea.auth-signed-in-reset', reset.record]], deferExchange: delayed.promise,
  });
  const key = `${callback.key}-code-verifier`;
  callback.items.set(key, reset.verifier);
  callback.render();
  await tick();
  assert.equal(callback.render().isLoading, true);
  assert.equal(callback.storedCodeExchanges.length, 1);
  t.mock.timers.tick(20_000);
  await tick();
  assert.equal(callback.render().isLoading, false);
  assert.equal(callback.render().authReturn.outcome, 'failed');
  assert.deepEqual(callback.render().session, first);
  await callback.render().signOut();
  callback.items.set(key, 'unrelated-verifier');
  delayed.resolve();
  await tick();
  assert.equal(callback.render().session, null);
  assert.equal(callback.items.has(callback.key), false);
  assert.equal(callback.items.get(key), 'unrelated-verifier');
});

test('a second tab opening at the first recovery credential write cannot read financial data', async () => {
  const previous = knownSession('first');
  const recovered = knownSession('first', 1, 'recovered-session');
  const reset = browserResetAttempt('early-open');
  const key = 'sb-project-auth-token';
  let firstVisible;
  const sharedItems = new class extends Map {
    set(item, value) {
      super.set(item, value);
      if (item === key && JSON.parse(value).access_token === recovered.access_token) firstVisible ??= new Map(this);
      return this;
    }
  }([['mintea.auth-signed-in-reset', reset.record], [key + '-code-verifier', reset.verifier]]);
  const initiator = authProvider(reset.path, previous, recovered, { sharedItems });
  initiator.render();
  await tick();
  assert.ok(firstVisible);
  assert.equal(boundaries.storedPasswordRecovery(firstVisible.get(key)), true);
  firstVisible.delete('mintea.auth-recovery');
  const reopened = authProvider('/dashboard', null, null, { sharedItems: firstVisible });
  reopened.render();
  await tick();
  const gate = reopened.render();
  assert.equal(gate.isRecoveringPassword, true);
  assert.equal(gate.queryViewer, null);
  await assert.rejects(gate.client.accessToken(), /session changed/);
  assert.equal(initiator.render().isRecoveringPassword, true);
});

test('a running tab guards a replacement recovery before accepting SDK sign-in and refresh events', async () => {
  for (const event of ['SIGNED_IN', 'TOKEN_REFRESHED', 'USER_UPDATED']) {
    const first = knownSession('first');
    const next = knownSession('first', 1, 'recovered-session');
    const tab = authProvider('/dashboard', first);
    tab.render();
    await tick();
    tab.render();
    await tick();
    const previous = tab.render();
    assert.equal(previous.queryViewer, 'first');
    tab.items.set('mintea.auth-recovery', JSON.stringify({
      userId: 'first', sessionId: 'recovered-session', expiresAt: Date.now() + 60_000,
    }));
    tab.receive(event, next);
    const guarded = tab.render();
    assert.equal(guarded.isRecoveringPassword, true, event);
    assert.equal(guarded.queryViewer, null, event);
    await assert.rejects(previous.client.accessToken(), /session changed/);
    await assert.rejects(guarded.client.accessToken(), /session changed/);
    await tick();
    const refreshed = knownSession('first', 2, 'recovered-session');
    tab.receive('SIGNED_IN', refreshed);
    const after = tab.render();
    assert.equal(after.session.access_token, refreshed.access_token);
    assert.equal(after.sessionScope, guarded.sessionScope);
    assert.equal(after.isRecoveringPassword, true);
    assert.equal(after.queryViewer, null);
    await assert.rejects(after.client.accessToken(), /session changed/);
  }
});

test('a late SDK sign-in cannot reopen the session that shared storage already replaced', async () => {
  const current = knownSession('current');
  const tab = authProvider('/dashboard', current);
  tab.render();
  await tick();
  tab.notify('SIGNED_IN', knownSession('earlier'));
  await tick();
  assert.equal(tab.render().session.user.id, 'current');
});

test('a delayed recovery event cannot replace another saved login, a newer token or a signed-out tab', async () => {
  const current = knownSession('current', 3);
  for (const obsolete of [knownSession('previous'), knownSession('current', 1, 'old-login'), knownSession('current', 2)]) {
    const tab = authProvider('/dashboard', current);
    tab.render();
    await tick();
    tab.render();
    await tick();
    const original = tab.render();
    assert.equal(original.queryViewer, current.user.id);
    tab.notify('PASSWORD_RECOVERY', obsolete);
    const after = tab.render();
    assert.equal(after.session.access_token, current.access_token);
    assert.equal(after.sessionScope, original.sessionScope);
    assert.equal(after.queryViewer, current.user.id);
    assert.equal(after.isRecoveringPassword, false);
    await tick();
    assert.equal(tab.items.has('mintea.auth-recovery'), false);
    assert.deepEqual(JSON.parse(tab.items.get(tab.key)), current);
  }
  const signedOut = authProvider('/sign-in', null);
  signedOut.render();
  await tick();
  signedOut.notify('PASSWORD_RECOVERY', current);
  assert.equal(signedOut.render().session, null);
  assert.equal(signedOut.render().isRecoveringPassword, false);
  assert.equal(signedOut.items.has('mintea.auth-recovery'), false);
});

test('an explicit recovery event for the saved token immediately covers the household without a previous marker', async () => {
  const current = knownSession('current');
  const tab = authProvider('/dashboard', current);
  tab.render();
  await tick();
  tab.render();
  await tick();
  const original = tab.render();
  assert.equal(original.queryViewer, current.user.id);
  assert.equal(tab.items.has('mintea.auth-recovery'), false);
  tab.notify('PASSWORD_RECOVERY', current);
  const guarded = tab.render();
  assert.equal(guarded.isRecoveringPassword, true);
  assert.equal(guarded.queryViewer, null);
  await assert.rejects(original.client.accessToken(), /session changed/);
  await tick();
  assert.equal(JSON.parse(tab.items.get('mintea.auth-recovery')).sessionId, 'current-session');
});

test('a recovery response must be bound to a durable marker before replacing a login', async () => {
  for (const failure of ['marker write', 'missing session ID']) {
    const previous = knownSession('first');
    const recovered = knownSession('first', 1, failure === 'marker write' ? 'new-session' : null);
    const reset = browserResetAttempt('blocked');
    const sharedItems = new class extends Map {
      set(item, value) {
        if (item === 'mintea.auth-recovery' && failure === 'marker write') throw Error('Storage full');
        return super.set(item, value);
      }
    }([['mintea.auth-signed-in-reset', reset.record], ['sb-project-auth-token-code-verifier', reset.verifier]]);
    const view = authProvider(reset.path, previous, recovered, { sharedItems });
    view.render();
    await tick();
    assert.equal(view.storedCodeExchanges.length, 1);
    assert.deepEqual(JSON.parse(sharedItems.get(view.key)), previous, failure);
    const restored = view.render();
    assert.equal(restored.isRecoveringPassword, false, failure);
    assert.deepEqual(restored.session, previous, failure);
    assert.equal(restored.authReturn?.outcome, 'failed', failure);
    await tick();
    assert.equal(view.render().queryViewer, previous.user.id, failure);
    assert.equal(await restored.client.accessToken(), previous.access_token, failure);
  }
});

test('another reset cannot replace the recovery protecting an unfinished session', async () => {
  const previous = knownSession('first');
  const reset = browserResetAttempt('unfinished');
  const guard = JSON.stringify({ userId: 'first', sessionId: 'first-session', expiresAt: Date.now() + 10000 });
  const view = authProvider(reset.path, previous, knownSession('first', 2, 'later-session'), {
    stored: [['mintea.auth-signed-in-reset', reset.record], ['mintea.auth-recovery', guard],
      ['sb-project-auth-token-code-verifier', reset.verifier]],
  });
  view.render();
  await tick();
  assert.equal(view.items.get('mintea.auth-recovery'), guard);
  assert.deepEqual(JSON.parse(view.items.get(view.key)), { ...previous, mintea_password_recovery: true });
  assert.equal(view.render().isRecoveringPassword, true);
  assert.equal(view.render().queryViewer, null);
});

test('a delayed password recovery notification cannot overwrite another tab’s recovery', async () => {
  const first = knownSession('first');
  const replacement = knownSession('first', 2, 'other-session');
  const guard = JSON.stringify({ userId: 'first', sessionId: 'other-session', expiresAt: Date.now() + 10000 });
  let replace = false;
  const view = authProvider('/reset-password', first, null, {
    beforeStorageWrite() {
      if (!replace) return;
      replace = false;
      view.store(replacement);
      view.items.set('mintea.auth-recovery', guard);
    },
  });
  view.render();
  await tick();
  replace = true;
  view.receive('PASSWORD_RECOVERY', first);
  await tick();
  assert.equal(replace, false);
  assert.equal(view.items.get('mintea.auth-recovery'), guard);
  assert.deepEqual(JSON.parse(view.items.get(view.key)), replacement);
});

test('an older browser reset cannot reserve a newer verifier after validating its own record', async () => {
  const first = knownSession('first');
  const recovered = knownSession('first', 1, 'recovered-session');
  const old = browserResetAttempt('older');
  const next = browserResetAttempt('newer');
  const resetKey = 'mintea.auth-signed-in-reset';
  const sharedItems = new Map([[resetKey, old.record]]);
  let replaced = false;
  const oldTab = authProvider(old.path, first, null, { sharedItems,
    afterStorageRead(key) {
      if (key !== resetKey || replaced) return;
      replaced = true;
      sharedItems.set(resetKey, next.record);
      sharedItems.set(`${oldTab.key}-code-verifier`, next.verifier);
    },
  });
  const verifierKey = `${oldTab.key}-code-verifier`;
  sharedItems.set(verifierKey, old.verifier);
  oldTab.render();
  await tick();
  assert.equal(replaced, true);
  assert.deepEqual(oldTab.storedCodeExchanges, []);
  assert.equal(sharedItems.get(resetKey), next.record);
  assert.equal(sharedItems.get(verifierKey), next.verifier);
  assert.equal(oldTab.render().authReturn.outcome, 'failed');

  const newTab = authProvider(next.path, first, recovered, { sharedItems });
  newTab.render();
  await tick();
  assert.deepEqual(newTab.storedCodeExchanges, [['newer-code', next.verifier]]);
  assert.equal(newTab.render().isRecoveringPassword, true);
  assert.equal(sharedItems.has(verifierKey), false);
});

test('a running browser reset cannot publish after a newer reset reserves its own verifier', async () => {
  const first = knownSession('first');
  const old = browserResetAttempt('older');
  const next = browserResetAttempt('newer');
  const resetKey = 'mintea.auth-signed-in-reset';
  const sharedItems = new Map([[resetKey, old.record]]);
  const oldExchange = Promise.withResolvers();
  const newExchange = Promise.withResolvers();
  const oldTab = authProvider(old.path, first, knownSession('first', 1, 'older-session'), {
    sharedItems, deferExchange: oldExchange.promise,
  });
  const newerSession = knownSession('first', 2, 'newer-session');
  const verifierKey = `${oldTab.key}-code-verifier`;
  sharedItems.set(verifierKey, old.verifier);
  oldTab.render();
  await tick();
  assert.deepEqual(oldTab.storedCodeExchanges, [['older-code', old.verifier]]);
  assert.equal(sharedItems.has(verifierKey), false);

  const newTab = authProvider(next.path, first, newerSession, { sharedItems, deferExchange: newExchange.promise });
  sharedItems.set(resetKey, next.record);
  sharedItems.set(verifierKey, next.verifier);
  newTab.render();
  await tick();
  assert.deepEqual(newTab.storedCodeExchanges, [['newer-code', next.verifier]]);
  assert.equal(sharedItems.has(verifierKey), false);

  oldExchange.resolve();
  await tick();
  assert.deepEqual(JSON.parse(sharedItems.get(oldTab.key)), first);
  assert.equal(oldTab.render().authReturn.outcome, 'failed');
  newExchange.resolve();
  await tick();
  assert.deepEqual(JSON.parse(sharedItems.get(newTab.key)), { ...newerSession, mintea_password_recovery: true });
  assert.equal(newTab.render().isRecoveringPassword, true);
});

test('a signed-in reset link cannot exchange under a different browser session', async () => {
  const attempt = `${flow.SIGNED_IN_RESET_PREFIX}fixture`;
  const view = authProvider(`/reset-password?flow=recovery&attempt=${attempt}&code=fixture-code`, knownSession('next'), knownSession('first'));
  view.items.set('mintea.auth-signed-in-reset', JSON.stringify({ attempt, sessionId: 'first-session', expiresAt: Date.now() + 1000 }));
  view.render();
  await tick();
  const auth = view.render();
  assert.equal(auth.session.user.id, 'next');
  assert.equal(auth.isRecoveringPassword, false);
  assert.deepEqual(view.calls, []);
});

const ios = { platform: 'ios', flags: { iosGoogleAndApple: true } };
const android = { platform: 'android', flags: { androidGoogle: true } };

for (const [flowName, configuration] of [['signup', ios], ['recovery', android]]) {
  test(`an interrupted native ${flowName} exchange retires its verifier and offers a fresh email or sign-in`, async () => {
    const { nativeStorage } = nativeStartupStorage();
    const exchange = Promise.withResolvers();
    const redirects = [];
    const emailResponse = async (url) => {
      redirects.push(new URL(url).searchParams.get('redirect_to'));
      return Response.json({});
    };
    const view = authProvider('/sign-in', null, null, {
      ...configuration, nativeStorage, deferExchange: exchange.promise, confirmationHttp: emailResponse, resetHttp: emailResponse,
    });
    const invite = 'a'.repeat(64);
    const draft = 'draft@example.test';
    const address = 'mail@example.test';
    const send = (auth, token) => flowName === 'signup'
      ? auth.resendConfirmation(address, token)
      : auth.requestPasswordReset(address, token);
    view.render();
    await tick();
    view.render().setPasswordResetDraft(draft);
    if (flowName === 'signup') await view.render().signUp(address, 'Fictional password', randomUUID(), invite);
    else await send(view.render(), invite);
    const url = new URL(redirects.at(-1));
    const route = flowName === 'signup' ? 'auth/callback' : 'reset-password';
    assert.ok(url.href.startsWith(`mintea://${route}?flow=${flowName}&attempt=mail.`));
    url.searchParams.set('code', 'interrupted-code');

    const verifierKey = `${view.key}-code-verifier`;
    const verifier = await nativeStorage.getItem(verifierKey);
    assert.ok(verifier);
    assert.ok(await nativeStorage.getItem('mintea.auth-email-link-sent'));
    assert.equal(JSON.parse(verifier).endsWith('/recovery'), flowName === 'recovery');
    view.link(url.href);
    await tick();
    assert.deepEqual(view.storedCodeExchanges, [['interrupted-code', verifier]]);
    assert.equal(await nativeStorage.getItem(verifierKey), null, 'the exchange spends the local verifier before contacting Auth');
    assert.equal(await nativeStorage.getItem('mintea.auth-email-link-sent'), null);
    exchange.reject(new TypeError('fixture transport disconnected'));
    await tick();
    const failed = view.render();
    assert.equal(failed.isLoading, false);
    assert.equal(failed.session, null);
    assert.equal(failed.isRecoveringPassword, false);
    assert.equal(failed.passwordResetDraft, draft);
    assert.deepEqual(failed.authReturn, { flow: flowName, outcome: 'failed', invite, userId: null });
    assert.match(failed.linkError, /couldn’t finish opening this link/i);
    assert.equal(await nativeStorage.getItem(verifierKey), null);

    view.link(url.href);
    await tick();
    assert.deepEqual(view.storedCodeExchanges, [['interrupted-code', verifier]]);
    assert.equal(await nativeStorage.getItem(verifierKey), null);

    await send(view.render(), invite);
    const fresh = new URL(redirects.at(-1));
    assert.notEqual(fresh.searchParams.get('attempt'), url.searchParams.get('attempt'));
    const freshVerifier = await nativeStorage.getItem(verifierKey);
    assert.ok(freshVerifier);
    assert.notEqual(freshVerifier, verifier);
    view.link(url.href);
    await tick();
    assert.deepEqual(view.storedCodeExchanges, [['interrupted-code', verifier]]);
    assert.equal(await nativeStorage.getItem(verifierKey), freshVerifier);
    assert.equal(view.render().authReturn.invite, null);

    const replacement = knownSession('password-reader');
    view.setPasswordSession(replacement);
    await view.render().signIn(replacement.user.email, 'Fictional password');
    view.render();
    await tick();
    const signedIn = view.render();
    assert.deepEqual(signedIn.session, replacement);
    assert.equal(signedIn.queryViewer, replacement.user.id);
    assert.equal(signedIn.authReturn, null);
    assert.equal(signedIn.linkError, null);
    assert.equal(signedIn.passwordResetDraft, '');
    assert.deepEqual(JSON.parse(await nativeStorage.getItem(view.key)), replacement);
  });
}

test('a late native email failure cannot attach its invitation or draft to a replacement login', async () => {
  const { nativeStorage } = nativeStartupStorage();
  const exchange = Promise.withResolvers();
  const view = authProvider('/sign-in', null, null, { ...ios, nativeStorage, deferExchange: exchange.promise });
  const invite = 'b'.repeat(64);
  view.render();
  await tick();
  view.render().setPasswordResetDraft('previous@example.test');
  await view.render().signUp('mail@example.test', 'Fictional password', randomUUID(), invite);
  const url = new URL(view.calls.at(-1)[1]);
  url.searchParams.set('code', 'late-code');
  view.link(url.href);
  await tick();
  assert.equal(view.storedCodeExchanges.length, 1);

  const replacement = knownSession('replacement-reader');
  await nativeStorage.setItem(view.key, JSON.stringify(replacement));
  view.notify('SIGNED_IN', replacement);
  view.render().setPasswordResetDraft('replacement-draft@example.test');
  exchange.reject(new TypeError('fixture transport disconnected'));
  await tick();
  const signedIn = view.render();
  assert.deepEqual(signedIn.session, replacement);
  assert.equal(signedIn.queryViewer, replacement.user.id);
  assert.equal(signedIn.authReturn, null);
  assert.equal(signedIn.linkError, null);
  assert.equal(signedIn.passwordResetDraft, 'replacement-draft@example.test');
  assert.equal(await nativeStorage.getItem(`${view.key}-code-verifier`), null);
  assert.deepEqual(JSON.parse(await nativeStorage.getItem(view.key)), replacement);
});

test('a failed native settings recovery leaves the original device login intact', async () => {
  const { key, nativeStorage } = nativeStartupStorage();
  const original = knownSession('original-reader');
  await nativeStorage.setItem(key, JSON.stringify(original));
  const exchange = Promise.withResolvers();
  const view = authProvider('/settings', null, null, {
    ...android, nativeStorage, deferExchange: exchange.promise, resetVerifier: 'fixture-verifier/recovery',
  });
  view.render();
  await tick();
  view.render();
  await tick();
  const signedIn = view.render();
  assert.equal(signedIn.queryViewer, original.user.id);
  await signedIn.requestPasswordReset(original.user.email);
  const url = new URL(view.calls.at(-1)[1]);
  assert.match(url.href, /^mintea:\/\/reset-password\?flow=recovery&attempt=signed-in\./);
  url.searchParams.set('code', 'interrupted-settings-code');
  view.link(url.href);
  await tick();
  assert.deepEqual(view.storedCodeExchanges, [['interrupted-settings-code', 'fixture-verifier/recovery']]);
  exchange.reject(new TypeError('fixture transport disconnected'));
  await tick();
  const failed = view.render();
  assert.deepEqual(failed.authReturn, { flow: 'recovery', outcome: 'failed', invite: null, userId: null });
  assert.deepEqual(failed.session, original);
  assert.equal(failed.queryViewer, original.user.id);
  assert.equal(failed.isRecoveringPassword, false);
  assert.equal(await nativeStorage.getItem(`${view.key}-code-verifier`), null);
  assert.equal(await nativeStorage.getItem('mintea.auth-recovery'), null);
  assert.deepEqual(JSON.parse(await nativeStorage.getItem(view.key)), original);
});

test('a cold native reset can exchange before the initial session notification arrives', async () => {
  const attempt = `${flow.SIGNED_IN_RESET_PREFIX}fixture`;
  const reader = knownSession('first');
  const recovered = knownSession('first', 1);
  const view = authProvider('/', reader, recovered, { ...ios,
    initialUrl: `mintea:///reset-password?flow=recovery&attempt=${attempt}&code=fixture-code`,
  });
  view.items.set('mintea.auth-signed-in-reset', JSON.stringify({ attempt, sessionId: 'first-session', expiresAt: Date.now() + 1000 }));
  view.items.set(`${view.key}-code-verifier`, 'fixture-verifier/recovery');
  view.render();
  await tick();
  const auth = view.render();
  assert.equal(auth.isRecoveringPassword, true);
  assert.equal(auth.session.access_token, recovered.access_token);
  assert.equal(view.items.has(`${view.key}-code-verifier`), false);
});

test('a native settings reset with a provider token preserves the original session', async () => {
  const attempt = `${flow.SIGNED_IN_RESET_PREFIX}fixture`;
  const reader = knownSession('first');
  for (const configuration of [ios, android]) {
    for (const suffix of ['&provider_token=fixture', '#provider_refresh_token=fixture']) {
      const view = authProvider('/', reader, knownSession('first', 1), {
        ...configuration,
        initialUrl: `mintea:///reset-password?flow=recovery&attempt=${attempt}&code=fixture-code${suffix}`,
      });
      view.items.set('mintea.auth-signed-in-reset', JSON.stringify({
        attempt, sessionId: 'first-session', expiresAt: Date.now() + 60_000,
      }));
      view.items.set(`${view.key}-code-verifier`, 'fixture-verifier/recovery');
      view.render();
      await tick();
      const auth = view.render();
      assert.deepEqual(view.storedCodeExchanges, []);
      assert.deepEqual(auth.session, reader);
      assert.deepEqual(JSON.parse(view.items.get(view.key)), reader);
      assert.equal(auth.isRecoveringPassword, false);
    }
  }
});

test('a live native settings reset can follow only its verified saved login during startup', async () => {
  for (const configuration of [ios, android]) {
    for (const change of ['restore', 'refresh', 'switch']) {
      const reader = knownSession('first');
      const recovered = knownSession('first', 1, 'recovery-session');
      const startupRead = Promise.withResolvers();
      const startupReady = Promise.withResolvers();
      const returnRead = Promise.withResolvers();
      const returnReady = Promise.withResolvers();
      let reads = 0;
      const view = authProvider('/', reader, recovered, {
        ...configuration,
        afterSessionRead() {
          if (++reads === 1) { startupRead.resolve(); return startupReady.promise; }
          if (reads === 2) { returnRead.resolve(); return returnReady.promise; }
        },
      });
      const attempt = `${flow.SIGNED_IN_RESET_PREFIX}fixture`;
      view.items.set('mintea.auth-signed-in-reset', JSON.stringify({ attempt, sessionId: 'first-session', expiresAt: Date.now() + 60_000 }));
      const verifierKey = `${view.key}-code-verifier`;
      view.items.set(verifierKey, 'fixture-verifier/recovery');
      view.render();
      await startupRead.promise;
      view.link(`mintea://reset-password?flow=recovery&attempt=${attempt}&code=fixture-code`);
      await returnRead.promise;

      startupReady.resolve();
      await tick();
      assert.equal(view.render().session?.access_token, reader.access_token);
      const replacement = change === 'switch' ? knownSession('other') : null;
      if (replacement) view.receive('SIGNED_IN', replacement);
      else if (change === 'refresh') view.receive('TOKEN_REFRESHED', knownSession('first', 2));

      returnReady.resolve();
      await tick();
      const auth = view.render();
      assert.equal(auth.isRecoveringPassword, !replacement, `${configuration.platform} ${change}`);
      assert.equal(auth.session.access_token, (replacement ?? recovered).access_token);
      assert.deepEqual(view.storedCodeExchanges, replacement ? [] : [['fixture-code', 'fixture-verifier/recovery']]);
      assert.equal(auth.authReturn?.flow ?? null, replacement ? null : 'recovery');
      assert.equal(auth.linkError, null);
      assert.equal(view.items.has(verifierKey), Boolean(replacement));
    }
  }
});

test('a native recovery return accepts a refreshed reader and rejects a different returned user', async () => {
  const attempt = `${flow.SIGNED_IN_RESET_PREFIX}fixture`;
  const reader = knownSession('first');
  const refreshed = knownSession('first', 1);
  for (const sameReader of [true, false]) {
    const exchange = Promise.withResolvers();
    const returned = knownSession(sameReader ? 'first' : 'other', 2, 'recovery-session');
    const view = authProvider('/', reader, returned, { ...ios, deferExchange: exchange.promise });
    view.items.set('mintea.auth-signed-in-reset', JSON.stringify({ attempt, sessionId: 'first-session', expiresAt: Date.now() + 60_000 }));
    view.items.set(`${view.key}-code-verifier`, 'fixture-verifier/recovery');
    view.render();
    await tick();
    view.link(`mintea://reset-password?flow=recovery&attempt=${attempt}&code=fixture-code`);
    await tick();
    assert.deepEqual(view.storedCodeExchanges, [['fixture-code', 'fixture-verifier/recovery']]);
    view.receive('TOKEN_REFRESHED', refreshed);
    exchange.resolve();
    await tick();
    const auth = view.render();
    assert.equal(auth.isRecoveringPassword, sameReader);
    assert.deepEqual(auth.session, sameReader ? returned : refreshed);
    assert.deepEqual(JSON.parse(view.items.get(view.key)), sameReader ? { ...returned, mintea_password_recovery: true } : refreshed);
  }
});

test('a committed iOS provider return retains its MFA invitation when the auth route suspends', async () => {
  const invite = 'a'.repeat(64);
  const form = new AbortController();
  const committed = Promise.withResolvers();
  const finish = Promise.withResolvers();
  function memory(beforeRemove) {
    const values = new Map();
    return {
      getItem: async (name) => values.get(name) ?? null,
      setItem: async (name, value) => { values.set(name, value); },
      activateSignIn(name, value) { values.set(name, value); },
      async removeItem(name) {
        await beforeRemove?.(name);
        values.delete(name);
      },
    };
  }
  const storage = createNativeSessionStorage(memory(async (name) => {
    if (name !== 'sb-project-auth-token.session-v2.staged') return;
    committed.resolve();
    await finish.promise;
  }), memory());
  const view = authProvider('/', null, knownSession('apple-reader'), { ...ios, mfaStatus: 'required', nativeStorage: storage });
  view.render();
  await tick();
  const auth = view.render();
  assert.deepEqual(auth.providers, ['google', 'apple']);
  const opened = auth.signInWithProvider('apple', invite, true, undefined, form.signal);
  await tick();
  const [{ provider, options }] = view.authorizations;
  assert.equal(provider, 'apple');
  assert.equal(options.skipBrowserRedirect, true);
  assert.equal(options.queryParams, undefined);
  assert.doesNotMatch(options.redirectTo, new RegExp(invite));
  assert.equal(view.browserOpen.options.preferEphemeralSession, true);
  assert.equal(await storage.getItem(`${view.key}-code-verifier`), 'fixture-verifier');
  view.browserOpen.resolve({ type: 'success', url: `${options.redirectTo}&code=fixture-apple` });
  await Promise.race([committed.promise, opened.then(() => assert.fail('The returned credential did not reach its commit.'))]);
  try {
    assert.equal(view.render().session?.user.id, 'apple-reader');
    form.abort();
  } finally {
    finish.resolve();
    await opened;
  }
  view.render();
  await tick();
  const signedIn = view.render();
  assert.equal(signedIn.mfaStatus, 'required');
  assert.equal(signedIn.authReturn.invite, invite);
  assert.equal(signedIn.authReturn.retryAccountSwitch, undefined);
  assert.equal(signedIn.session.user.id, 'apple-reader');
});

test('held native upgrades disclose a pending provider failure and can recover the existing account', async (t) => {
  for (const [configuration, provider] of [[android, 'google'], [ios, 'google'], [ios, 'apple']]) {
    await t.test(`${configuration.platform} ${provider}`, async (t) => {
      const oldBuild = authProvider('/', null, null, configuration);
      oldBuild.render();
      await tick();
      const opening = oldBuild.render().signInWithProvider(provider);
      let installedStorage;
      let providerReturn;
      try {
        await tick();
        const [{ options }] = oldBuild.authorizations;
        const pending = `${oldBuild.key}-native-oauth`;
        const attempt = JSON.parse(oldBuild.items.get(pending));
        assert.equal(attempt.provider, provider);
        assert.ok(attempt.expiresAt > Date.now());
        assert.equal(oldBuild.items.get(`${oldBuild.key}-code-verifier`), 'fixture-verifier');
        providerReturn = `${options.redirectTo}&code=fixture-provider-return`;
        assert.deepEqual(native.readNativeOAuthReturn(providerReturn), { attempt: attempt.id, code: 'fixture-provider-return' });
        // The upgraded process opens the storage left while the old browser
        // attempt was still active. Cancel the discarded fixture afterward.
        installedStorage = new Map(oldBuild.items);
      } finally {
        oldBuild.browserOpen.resolve({ type: 'cancel' });
        await opening;
      }

      const existing = knownSession('returning-reader');
      const retainedProvider = authProvider('/', null, existing, {
        ...configuration, initialUrl: providerReturn, stored: installedStorage,
      });
      retainedProvider.render();
      await tick();
      assert.deepEqual(retainedProvider.storedCodeExchanges, [['fixture-provider-return', 'fixture-verifier']]);
      assert.equal(retainedProvider.render().session?.user.id, existing.user.id);

      const recoveryVerifier = 'fixture-recovery-verifier/recovery';
      const heldFlags = { androidGoogle: false, iosGoogleAndApple: false };
      let sessionReads = 0;
      const held = authProvider('/', null, existing, {
        platform: configuration.platform, flags: heldFlags,
        familyScope: launchFamily, initialUrl: providerReturn, stored: installedStorage, resetVerifier: recoveryVerifier,
        afterSessionRead() { sessionReads++; },
      });
      held.render();
      await tick();
      const signedOut = held.render();
      assert.equal(signedOut.isLoading, false);
      assert.equal(signedOut.session, null);
      assert.equal(signedOut.isRecoveringPassword, false);
      assert.deepEqual(signedOut.providers, []);
      assert.deepEqual(held.authorizations, []);
      assert.deepEqual(held.storedCodeExchanges, []);
      assert.equal(sessionReads, 1);
      assert.equal(held.items.has(held.key), false);
      assert.deepEqual(signedOut.authReturn, { flow: 'oauth', outcome: 'failed', invite: null, userId: null });
      assert.match(signedOut.linkError, new RegExp(`Could not finish ${provider === 'apple' ? 'Apple' : 'Google'} sign-in`));
      assert.equal(held.items.has(`${held.key}-native-oauth`), false);
      assert.equal(held.items.has(`${held.key}-code-verifier`), false);

      signedOut.clearLinkError();
      await signedOut.requestPasswordReset(existing.user.email);
      assert.equal(held.calls.length, 1);
      const [[address, redirect]] = held.calls;
      assert.equal(address, existing.user.email);
      const recoveryReturn = new URL(redirect);
      assert.equal(recoveryReturn.protocol, 'mintea:');
      assert.equal(recoveryReturn.hostname, 'reset-password');
      assert.equal(recoveryReturn.searchParams.get('flow'), 'recovery');
      assert.match(recoveryReturn.searchParams.get('attempt'), /^mail\./);
      assert.equal(held.items.has(`${held.key}-native-oauth`), false);

      const pendingReset = new Map(held.items);
      held.link(providerReturn);
      await tick();
      assert.equal(held.render().linkError, null);
      assert.deepEqual(held.items, pendingReset);
      assert.deepEqual(held.storedCodeExchanges, []);

      recoveryReturn.searchParams.set('code', 'fixture-recovery-return');
      held.link(recoveryReturn.href);
      await tick();
      assert.deepEqual(held.storedCodeExchanges, [['fixture-recovery-return', recoveryVerifier]]);
      const recovered = held.render();
      assert.equal(recovered.session?.user.id, existing.user.id);
      assert.equal(recovered.isRecoveringPassword, true);

      if (provider !== 'apple') return;
      for (const scenario of ['unsolicited', 'malformed', 'provider error', 'expired', 'mismatched', 'missing verifier', 'signed in']) {
        await t.test(scenario, async () => {
          const oauthKey = `${oldBuild.key}-native-oauth`;
          const stored = new Map(installedStorage);
          const url = new URL(providerReturn);
          if (scenario === 'unsolicited') stored.delete(oauthKey);
          if (scenario === 'malformed') url.searchParams.append('code', 'another-code');
          if (scenario === 'provider error') {
            url.searchParams.delete('code');
            url.searchParams.set('error', 'access_denied');
          }
          if (scenario === 'expired') {
            const saved = JSON.parse(stored.get(oauthKey));
            stored.set(oauthKey, JSON.stringify({ ...saved, expiresAt: Date.now() - 1 }));
          }
          if (scenario === 'mismatched') url.searchParams.set('attempt', randomUUID());
          if (scenario === 'missing verifier') stored.delete(`${oldBuild.key}-code-verifier`);
          const current = scenario === 'signed in' ? knownSession('current-reader') : null;
          const reloaded = authProvider('/', current, existing, {
            platform: configuration.platform, flags: heldFlags, initialUrl: url.href, stored,
          });
          const before = new Map(reloaded.items);
          reloaded.render();
          await tick();
          const auth = reloaded.render();
          assert.equal(auth.linkError, null);
          assert.equal(auth.authReturn, null);
          assert.deepEqual(auth.session, current);
          assert.deepEqual(reloaded.items, before);
          assert.deepEqual(reloaded.authorizations, []);
          assert.deepEqual(reloaded.storedCodeExchanges, []);
        });
      }

      await t.test('a replacement sign-in wins before the attempt can be retired', async () => {
        const retiring = Promise.withResolvers();
        const resume = Promise.withResolvers();
        const reloaded = authProvider('/', null, existing, {
          platform: configuration.platform, flags: heldFlags, stored: installedStorage,
          beforeStorageWrite() { retiring.resolve(); return resume.promise; },
        });
        reloaded.render();
        await tick();
        reloaded.link(providerReturn);
        await retiring.promise;
        const another = knownSession('replacement-reader');
        reloaded.signIn(another);
        resume.resolve();
        await tick();
        const auth = reloaded.render();
        assert.deepEqual(auth.session, another);
        assert.equal(auth.linkError, null);
        assert.equal(auth.authReturn, null);
        assert.deepEqual(reloaded.storedCodeExchanges, []);
        assert.deepEqual(reloaded.items, new Map([...installedStorage, [reloaded.key, JSON.stringify(another)]]));
      });
    });
  }
});

test('Google sign-in completes as soon as the matching Android URL arrives after dismissal', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const view = authProvider('/', null, knownSession('google-reader'), android);
  view.render();
  await tick();
  const opened = view.render().signInWithProvider('google', null, true);
  await tick();
  const [{ options }] = view.authorizations;
  assert.deepEqual(options.queryParams, { prompt: 'select_account' });
  view.browserOpen.resolve({ type: 'dismiss' });
  await tick();
  const result = `${options.redirectTo}&code=fixture-google`;
  view.link(result);
  view.link(result);
  assert.equal(await Promise.race([opened.then(() => true), tick().then(() => false)]), true);
  await tick();
  assert.deepEqual(view.calls.map(([code]) => code), ['fixture-google']);
  assert.equal(view.render().session.user.id, 'google-reader');
});

test('Google uses the Android native URL cache when resume arrives before the JS event', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const view = authProvider('/', null, knownSession('google-reader'), android);
  view.render();
  await tick();
  const opened = view.render().signInWithProvider('google', null, false);
  await tick();
  view.cacheLink(`${view.authorizations[0].options.redirectTo}&code=cached-return`);
  view.browserOpen.resolve({ type: 'dismiss' });
  assert.equal(await Promise.race([opened.then(() => true), tick().then(() => false)]), true);
  assert.deepEqual(view.calls.map(([code]) => code), ['cached-return']);
});

function mockAndroidReturnClock(t) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000 });
  t.mock.method(performance, 'now', () => Date.now());
}

test('an old Android browser success leaves the retry waiting for its own return', async (t) => {
  mockAndroidReturnClock(t);
  const firstBrowser = Promise.withResolvers();
  const retryBrowser = Promise.withResolvers();
  const browsers = [firstBrowser, retryBrowser];
  const view = authProvider('/', null, knownSession('google-reader'), { ...android, openBrowser: () => browsers.shift().promise });
  view.render();
  await tick();

  const first = view.render().signInWithProvider('google', null, true);
  await tick();
  const stale = `${view.authorizations[0].options.redirectTo}&code=first-attempt`;
  firstBrowser.resolve({ type: 'cancel' });
  await first;

  const retry = view.render().signInWithProvider('google', null, true).then(() => null, (error) => error);
  await tick();
  const { attempt } = native.readNativeOAuthReturn(view.authorizations[1].options.redirectTo);
  assert.notEqual(attempt, native.readNativeOAuthReturn(stale).attempt);
  retryBrowser.resolve({ type: 'success', url: stale });
  view.cacheLink(stale);
  await tick();
  assert.deepEqual(view.calls, []);
  assert.equal(view.render().session, null);
  assert.equal(JSON.parse(view.items.get(`${view.key}-native-oauth`) ?? 'null')?.id, attempt);
  assert.equal(view.items.get(`${view.key}-code-verifier`), 'fixture-verifier');

  t.mock.timers.tick(500);
  view.link(`${native.NATIVE_OAUTH_CALLBACK}?code=retry-attempt&attempt=${attempt}&flow=oauth`);
  assert.equal(await Promise.race([retry, tick().then(() => 'still waiting')]), null);
  assert.deepEqual(view.calls.map(([code]) => code), ['retry-attempt']);
  assert.equal(view.render().session.user.id, 'google-reader');
});

test('Android receives a cache-only return that arrives late in the dismissal window', async (t) => {
  mockAndroidReturnClock(t);
  const view = authProvider('/', null, knownSession('google-reader'), android);
  view.render();
  await tick();
  const opened = view.render().signInWithProvider('google', null, true);
  await tick();
  view.browserOpen.resolve({ type: 'dismiss' });
  await tick();
  t.mock.timers.tick(725);
  view.cacheLink(`${view.authorizations[0].options.redirectTo}&code=cache-only`);
  t.mock.timers.tick(25);
  assert.equal(await Promise.race([opened.then(() => true), tick().then(() => false)]), true);
  assert.deepEqual(view.calls.map(([code]) => code), ['cache-only']);
  assert.equal(view.render().session.user.id, 'google-reader');
});

test('Android dismissal without a matching callback gives retry guidance and rejects late returns', async (t) => {
  mockAndroidReturnClock(t);
  const view = authProvider('/', null, knownSession('unexpected'), android);
  view.render();
  await tick();
  const opened = view.render().signInWithProvider('google', null, true);
  const failed = assert.rejects(opened, /Google sign-in didn’t finish.*wait for Mintea to reopen/);
  await tick();
  const lateReturn = `${view.authorizations[0].options.redirectTo}&code=late`;
  const staleReturn = `${native.NATIVE_OAUTH_CALLBACK}?flow=oauth&attempt=${randomUUID()}&code=stale`;
  view.cacheLink(staleReturn);
  view.browserOpen.resolve({ type: 'dismiss' });
  await tick();
  view.link(staleReturn);
  assert.deepEqual(view.calls, []);
  t.mock.timers.tick(750);
  await failed;
  assert.equal(view.items.has(`${view.key}-native-oauth`), false);
  assert.equal(view.items.has(`${view.key}-code-verifier`), false);
  view.link(lateReturn);
  await tick();
  assert.deepEqual(view.calls, []);
  assert.equal(view.render().session, null);
});

test('an explicit Android browser cancellation immediately retires the attempt', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const view = authProvider('/', null, knownSession('unexpected'), android);
  view.render();
  await tick();
  const opened = view.render().signInWithProvider('google', null, false);
  await tick();
  const lateReturn = `${view.authorizations[0].options.redirectTo}&code=late`;
  view.cacheLink(lateReturn);
  view.browserOpen.resolve({ type: 'cancel' });
  assert.equal(await Promise.race([opened.then(() => true), tick().then(() => false)]), true);
  assert.equal(view.items.has(`${view.key}-code-verifier`), false);
  view.link(lateReturn);
  await tick();
  assert.deepEqual(view.calls, []);
  assert.equal(view.render().session, null);
});

test('Android rejects a callback beyond its wall-clock window even if JS did not run the timeout', async (t) => {
  mockAndroidReturnClock(t);
  const view = authProvider('/', null, knownSession('unexpected'), android);
  view.render();
  await tick();
  const opening = view.render().signInWithProvider('google', null, true);
  const failed = assert.rejects(opening, /Google sign-in didn’t finish/);
  await tick();
  view.browserOpen.resolve({ type: 'dismiss' });
  await tick();
  t.mock.timers.setTime(1_751);
  view.link(`${view.authorizations[0].options.redirectTo}&code=late`);
  await failed;
  assert.deepEqual(view.calls, []);
  assert.equal(view.items.has(`${view.key}-code-verifier`), false);
});

test('Android refuses an unobserved cached return when JS wakes after the deadline', async (t) => {
  mockAndroidReturnClock(t);
  const view = authProvider('/', null, knownSession('unexpected'), android);
  view.render();
  await tick();
  const opening = view.render().signInWithProvider('google', null, true);
  const failed = assert.rejects(opening, /Google sign-in didn’t finish/);
  await tick();
  view.browserOpen.resolve({ type: 'dismiss' });
  await tick();
  t.mock.timers.setTime(1_751);
  view.cacheLink(`${view.authorizations[0].options.redirectTo}&code=late-cache`);
  t.mock.timers.tick(0);
  await failed;
  assert.deepEqual(view.calls, []);
  assert.equal(view.items.has(`${view.key}-code-verifier`), false);
});

test('a canceled native browser cannot publish an already-started exchange on iOS or Android', async () => {
  for (const configuration of [ios, android]) {
    const exchange = Promise.withResolvers();
    const view = authProvider('/', null, knownSession('unexpected'), { ...configuration, deferExchange: exchange.promise });
    view.render();
    await tick();
    const opening = view.render().signInWithProvider('google', null, false);
    await tick();
    const callback = `${view.authorizations[0].options.redirectTo}&code=in-flight`;
    view.link(callback);
    await tick();
    assert.equal(view.calls.length, 1);
    let browserSettled = false;
    void opening.then(() => { browserSettled = true; });
    try {
      view.browserOpen.resolve({ type: 'cancel' });
      await tick();
      assert.equal(browserSettled, true);
      assert.equal(view.render().isLoading, false);
    } finally {
      exchange.resolve();
      await opening;
    }
    view.link(callback);
    await tick();
    assert.equal(view.calls.length, 1);
    assert.equal(view.render().session, null);
    assert.equal(view.render().authReturn, null);
    assert.equal(view.items.has(view.key), false);
    assert.equal(view.items.has(`${view.key}-code-verifier`), false);
  }
});

test('cancel and sign-out retire the attempt and reject old native returns during a retry', async () => {
  const view = authProvider('/', null, knownSession('unexpected'), ios);
  view.render();
  await tick();
  const auth = view.render();
  const first = auth.signInWithProvider('google', null, false);
  await tick();
  const oldReturn = `${view.authorizations[0].options.redirectTo}&code=stale`;
  view.browserOpen.resolve({ type: 'cancel' });
  await first;
  assert.equal(view.items.has(`${view.key}-code-verifier`), false);

  // A retry must use a new attempt. Neither an earlier URL nor a result
  // delivered after sign-out can consume its verifier or start a session.
  const retry = auth.signInWithProvider('google', null, false);
  view.link(oldReturn);
  await tick();
  const nextReturn = `${view.authorizations[1].options.redirectTo}&code=after-sign-out`;
  await view.render().signOut();
  view.link(nextReturn);
  await retry;
  await tick();
  assert.deepEqual(view.calls, []);
  assert.equal(view.render().session, null);
});

test('Google sign-in can reopen Subscriptions after Mintea restarts without carrying any account details', async () => {
  for (const configuration of [ios, android]) {
    const launch = authProvider('/bills', null, null, { ...configuration,
      initialUrl: 'mintea:///bills?section=subscriptions&billId=private#old-household' });
    launch.render();
    await tick();
    const pending = launch.render().signInWithProvider('google', null, false);
    await tick();
    const record = JSON.parse(launch.items.get(`${launch.key}-native-oauth`));
    const stored = [...launch.items];
    const initialUrl = `${launch.authorizations[0].options.redirectTo}&code=return`;
    launch.browserOpen.resolve({ type: 'cancel' });
    await pending;
    assert.deepEqual(record.destination, { kind: 'bill-subscriptions' });
    assert.doesNotMatch(JSON.stringify(record), /billId|old-household|private/);
    const resumed = authProvider('/', null, knownSession('reader'), { ...configuration, initialUrl, stored });
    resumed.render();
    await tick();
    const signedIn = resumed.render();
    assert.equal(signedIn.session?.user.id, 'reader', configuration.platform);
    assert.equal(signedIn.authReturn?.outcome, 'success', configuration.platform);
    assert.deepEqual(signedIn.authTask.peek(), { kind: 'bill-subscriptions' }, configuration.platform);
    assert.deepEqual(flow.signedInDestination(null, signedIn.finishAuthTask('reader').path),
      { pathname: '/(tabs)/bills', params: { section: 'subscriptions' } });
    assert.equal(signedIn.finishAuthTask('reader').path, null);
  }
});

// An older tab or a failed storage upgrade can leave provider fields in
// place until another tab first reads this login. Only their exact removal
// may coexist with a protected action.
function cleanupOnAnotherTab(view) {
  const saved = JSON.parse(view.items.get(view.key));
  view.store({ ...saved, provider_token: 'extra-access', provider_refresh_token: 'extra-renewal' });
  return () => view.store(saved);
}

test('provider cleanup during reset renewal preserves the pending password operation', async () => {
  const refreshed = recoveryCredential(2, 3600);
  const started = Promise.withResolvers();
  const response = Promise.withResolvers();
  const { view, marker } = await expiredRecovery({
    recoveryHttp: (_url, options) => {
      if (options.method === 'GET') return Response.json({ id: 'reader', factors: [{ status: 'verified' }] });
      started.resolve();
      return response.promise;
    },
    beforePasswordRequest: () => {
      assert.equal(view.items.get('mintea.auth-recovery'), marker);
      assert.equal(boundaries.storedPasswordRecovery(view.items.get(view.key)), true);
    },
  });
  const cleanup = cleanupOnAnotherTab(view);
  const draft = view.render();
  const saving = draft.updatePassword('Fixture-only new password');
  await started.promise;
  cleanup();
  response.resolve(Response.json(refreshed));
  await saving;
  assert.deepEqual(view.passwordBearers, ['Bearer ' + refreshed.access_token]);
  assert.equal(view.render().sessionScope, draft.sessionScope);
  assert.equal(view.render().isRecoveringPassword, false);
  assert.doesNotMatch(view.items.get(view.key), /provider_(refresh_)?token/);
});

for (const when of ['checking', 'publishing']) {
  test('provider cleanup while ' + when + ' an email status preserves the confirmed email', async () => {
    const first = knownSession('first');
    Object.assign(first.user, { email_confirmed_at: '2026-12-22T00:00:00Z', app_metadata: { providers: ['email'] } });
    const confirmed = { ...first.user, email: 'confirmed@example.test', email_confirmed_at: '2026-12-23T00:00:00Z' };
    let beforeWrite;
    const view = authProvider('/settings', first, null, {
      beforeStorageWrite() { beforeWrite?.(); },
      emailChange: { client: async (_session, current, run) => run({
        getUser: async () => {
          if (when === 'checking') cleanup();
          else beforeWrite = () => { beforeWrite = undefined; cleanup(); };
          assert.equal(await current(), true);
          return { data: { user: confirmed } };
        },
      }) },
    });
    view.render();
    await tick();
    view.render();
    await tick();
    const cleanup = cleanupOnAnotherTab(view);
    const result = await view.render().checkSignInEmail();
    assert.deepEqual(result, { email: confirmed.email, pendingEmail: null });
    assert.equal(JSON.parse(view.items.get(view.key)).user.email, confirmed.email);
    assert.equal(view.render().session.user.email, confirmed.email);
    assert.doesNotMatch(view.items.get(view.key), /provider_(refresh_)?token/);
  });
}

test('provider cleanup during an authenticator list read preserves the active login', async () => {
  const started = Promise.withResolvers();
  const response = Promise.withResolvers();
  const { view, state } = await readyAuthenticatorSettings({
    mfaClient: async (_session, _op, _signal, current) => {
      started.resolve(current);
      return response.promise;
    },
  });
  const cleanup = cleanupOnAnotherTab(view);
  const listing = state.authenticatorSettings.list();
  const current = await started.promise;
  cleanup();
  const stillCurrent = await current();
  response.resolve([]);
  assert.deepEqual(await listing, []);
  assert.equal(stillCurrent, true);
  assert.equal(view.render().sessionScope, state.sessionScope);
});

test('provider cleanup during renewal cannot undo a completed password recovery', async () => {
  const started = Promise.withResolvers();
  const response = Promise.withResolvers();
  const { view } = await expiredRecovery({
    recoveryHttp: () => { started.resolve(); return response.promise; },
  });
  const cleanup = cleanupOnAnotherTab(view);
  const saving = assert.rejects(view.render().updatePassword('Fixture-only new password'), /session changed/i);
  await started.promise;
  cleanup();
  const finished = boundaries.withPasswordRecovery(view.items.get(view.key), false);
  view.items.set(view.key, finished);
  view.items.delete('mintea.auth-recovery');
  response.resolve(Response.json(recoveryCredential(2, 3600)));
  await saving;
  assert.equal(view.items.get(view.key), finished);
  assert.equal(view.items.has('mintea.auth-recovery'), false);
  assert.deepEqual(view.passwordUpdates, []);
});

test('provider cleanup during an authenticator check cannot cover up another change', async () => {
  for (const change of ['sign-out', 'login', 'guard', 'address', 'provider']) {
    const started = Promise.withResolvers();
    const response = Promise.withResolvers();
    const { view, first, state } = await readyAuthenticatorSettings({
      mfaClient: async (_session, _op, _signal, current) => {
        started.resolve(current);
        return response.promise;
      },
    });
    const cleanup = cleanupOnAnotherTab(view);
    const denied = assert.rejects(state.authenticatorSettings.list(), /sign-in changed/);
    const current = await started.promise;
    cleanup();
    if (change === 'sign-out') view.store(null);
    if (change === 'login') view.store(knownSession('reader', 2, 'different-login'));
    if (change === 'guard') view.store({ ...first, mintea_password_recovery: true });
    if (change === 'address') view.store({ ...first, user: { ...first.user, email: 'new@example.test' } });
    if (change === 'provider') view.store({ ...first, provider_token: 'unrelated' });
    const saved = view.items.get(view.key);
    assert.equal(await current(), false, change);
    response.resolve([]);
    await denied;
    assert.equal(view.items.get(view.key), saved);
  }
});

// A provider's credentials grant different access from the Mintea session.
// Pass the installed SDK's response through both app callback paths.
async function providerExchangeFixture() {
  const storageKey = randomUUID();
  const response = {
    ...knownSession('provider-reader'), refresh_token: 'mintea-refresh', expires_in: 3600, token_type: 'bearer',
    provider_token: 'provider-only', provider_refresh_token: 'provider-refresh-only',
  };
  const client = new AuthClient({
    url: 'https://example.test/auth/v1', storageKey, flowType: 'pkce',
    persistSession: true, autoRefreshToken: false, skipAutoInitialize: true,
    storage: {
      getItem: (name) => name === `${storageKey}-code-verifier` ? JSON.stringify('fixture') : null,
      removeItem() {}, setItem() {},
    },
    fetch: async (url, init) => {
      assert.equal(new URL(url).searchParams.get('grant_type'), 'pkce');
      assert.equal(init.method, 'POST');
      return Response.json(response);
    },
  });
  try {
    const { data, error } = await client.exchangeCodeForSession('fixture');
    assert.equal(error, null);
    const { provider_token, provider_refresh_token, ...expected } = data.session;
    assert.equal(provider_token, response.provider_token);
    assert.equal(provider_refresh_token, response.provider_refresh_token);
    return { returned: Object.freeze(data.session), expected };
  } finally { await client.dispose(); }
}

for (const platform of ['web', 'android', 'ios']) {
  test(`provider sign-in on ${platform} keeps only the Mintea credentials`, async () => {
    const { returned, expected } = await providerExchangeFixture();
    let view;
    let stored;
    if (platform === 'web') {
      const launch = authProvider('/sign-in', null);
      launch.render();
      await tick();
      await launch.render().signInWithProvider('google');
      view = authProvider(webOAuthReturn(launch), null, returned, { stored: launch.items, tabStored: launch.tabItems });
      stored = () => view.items.get(view.key);
    } else {
      const { key, nativeStorage } = nativeStartupStorage();
      const attempt = randomUUID();
      const initialUrl = `${native.NATIVE_OAUTH_CALLBACK}?flow=oauth&attempt=${attempt}&code=fixture`;
      await nativeStorage.setItem(key + '-code-verifier', 'fixture-verifier');
      await nativeStorage.setItem(key + '-native-oauth', JSON.stringify({
        id: attempt, provider: 'google', expiresAt: Date.now() + 60_000, destination: '/bills',
      }));
      view = authProvider('/', null, returned, { ...(platform === 'android' ? android : ios), initialUrl, nativeStorage });
      stored = () => nativeStorage.getItem(key);
    }
    view.render();
    await tick();
    assert.deepEqual(JSON.parse(await stored()), expected);
    assert.deepEqual(view.render().session, expected);
    assert.equal(returned.provider_token, 'provider-only');
  });
}

test('a cold native provider return restores only a fresh matching continuation', async () => {
  const attempt = randomUUID();
  const initialUrl = `${native.NATIVE_OAUTH_CALLBACK}?flow=oauth&attempt=${attempt}&code=cold`;
  for (const expired of [false, true]) {
    const stored = [['sb-project-auth-token-code-verifier', 'cold-verifier'], ['sb-project-auth-token-native-oauth', JSON.stringify({
      id: attempt, provider: 'google', expiresAt: Date.now() + (expired ? -1 : 60_000), destination: '/bills',
    })]];
    const view = authProvider('/', null, knownSession('cold-reader'), { ...android, initialUrl, stored });
    assert.equal(view.render().isLoading, true);
    await tick();
    const auth = view.render();
    assert.equal(auth.isLoading, false);
    if (expired) {
      assert.equal(auth.session, null);
      assert.equal(view.calls.length, 0);
      assert.match(auth.linkError, /Could not finish Google/);
    } else {
      assert.equal(auth.session.user.id, 'cold-reader');
      assert.deepEqual(auth.finishAuthTask('cold-reader'), { path: '/bills' });
    }
  }
});

test('failed cold Apple returns distinguish account switches from ordinary sign-in', async () => {
  const invite = 'a'.repeat(64);
  for (const switching of [true, false]) {
    const original = authProvider('/', null, null, ios);
    original.render();
    await tick();
    const opened = original.render().signInWithProvider('apple', invite, switching);
    await tick();
    assert.equal(original.browserOpen.options.preferEphemeralSession, switching);
    const initialUrl = `${original.authorizations[0].options.redirectTo}&code=fixture-apple`;
    const stored = [...original.items];
    original.browserOpen.resolve({ type: 'cancel' });
    await opened;

    const reloaded = authProvider('/', null, null, { ...ios, initialUrl, stored });
    reloaded.render();
    await tick();
    const auth = reloaded.render();
    assert.equal(auth.session, null);
    assert.equal(auth.queryViewer, null);
    assert.equal(auth.authReturn.invite, invite);
    assert.equal(auth.authReturn.outcome, 'failed');
    assert.equal(auth.authReturn.retryAccountSwitch, switching ? true : undefined);
    assert.match(auth.linkError, /Could not finish Apple sign-in/);
    assert.doesNotMatch(auth.linkError, /Google/);
  }
});

test('canceling a stalled native provider preparation releases password sign-in and preserves an unrelated continuation', async () => {
  for (const [configuration, provider] of [[ios, 'apple'], [android, 'google']]) {
    const prepare = Promise.withResolvers();
    const entered = Promise.withResolvers();
    const priorVerifier = ['sb-project-auth-token-code-verifier', 'email-verifier'];
    const view = authProvider('/sign-in', null, null, { ...configuration, stored: [priorVerifier],
      beforeOAuthAuthorize() { entered.resolve(); return prepare.promise; },
      openBrowser() { assert.fail('A canceled preparation must not open the browser.'); },
    });
    view.render();
    await tick();
    const form = new AbortController();
    const opening = view.render().signInWithProvider(provider, null, true, undefined, form.signal);
    await entered.promise;
    assert.equal(view.render().isLoading, false);
    try {
      form.abort();
      assert.equal(await Promise.race([opening.then(() => true), tick().then(() => false)]), true);
      assert.equal(view.items.get(priorVerifier[0]), priorVerifier[1]);
      const replacement = knownSession('password-reader');
      view.setPasswordSession(replacement);
      await view.render().signIn('password-reader@example.test', 'fixture-password');
      assert.equal(view.render().session?.user.id, 'password-reader');
      view.items.set(priorVerifier[0], 'newer-email-verifier');
    } finally { prepare.resolve(); }
    await tick();
    assert.equal(view.render().session?.user.id, 'password-reader');
    assert.equal(view.items.get(priorVerifier[0]), 'newer-email-verifier');
    assert.equal(view.items.has(`${view.key}-native-oauth`), false);
    assert.equal(view.render().linkError, null);
  }
});

test('native provider setup cannot replace a sign-in or verifier published while it was preparing', async () => {
  for (const replacement of ['credential', 'email']) {
    const prepare = Promise.withResolvers();
    const entered = Promise.withResolvers();
    const view = authProvider('/sign-in', null, null, { ...ios,
      beforeOAuthAuthorize() { entered.resolve(); return prepare.promise; },
      openBrowser() { assert.fail('A superseded preparation must not open the browser.'); },
    });
    view.render();
    await tick();
    const opening = view.render().signInWithProvider('apple', null, false);
    const refused = assert.rejects(opening, /session changed/);
    await entered.promise;
    const next = replacement === 'credential' ? knownSession('new-reader') : null;
    if (next) view.signIn(next);
    view.items.set(`${view.key}-code-verifier`, 'replacement-verifier');
    prepare.resolve();
    await refused;
    assert.equal(view.items.has(`${view.key}-native-oauth`), false);
    assert.equal(view.items.get(`${view.key}-code-verifier`), 'replacement-verifier');
    assert.equal(view.render().session?.user.id ?? null, next?.user.id ?? null);
  }
});

test('a canceled native browser result never consumes another attempt or its verifier', async () => {
  for (const [configuration, provider] of [[ios, 'apple'], [android, 'google']]) {
    const old = Promise.withResolvers();
    const next = Promise.withResolvers();
    const waiting = [old, next];
    let dismissals = 0;
    const view = authProvider('/sign-in', null, knownSession('provider-reader'), { ...configuration,
      openBrowser: () => waiting.shift().promise,
      dismissBrowser: () => { dismissals++; },
    });
    view.render();
    await tick();
    const form = new AbortController();
    const opening = view.render().signInWithProvider(provider, null, true, undefined, form.signal);
    await tick();
    const [first] = view.authorizations;
    const lateUrl = `${first.options.redirectTo}&code=abandoned`;
    if (provider === 'apple') view.items.set(`${view.key}-code-verifier`, 'new-email-verifier');
    form.abort();
    try {
      assert.equal(await Promise.race([opening.then(() => true), tick().then(() => false)]), true);
      assert.equal(dismissals, configuration.platform === 'ios' ? 1 : 0);
      assert.equal(view.items.has(`${view.key}-native-oauth`), false);
      assert.equal(view.items.get(`${view.key}-code-verifier`), provider === 'apple' ? 'new-email-verifier' : undefined);

      const retry = view.render().signInWithProvider('google', null, false);
      await tick();
      const [, latest] = view.authorizations;
      const currentAttempt = view.items.get(`${view.key}-native-oauth`);
      const currentVerifier = view.items.get(`${view.key}-code-verifier`);
      assert.ok(currentAttempt);
      assert.ok(currentVerifier);
      old.resolve({ type: 'success', url: lateUrl });
      view.link(lateUrl);
      await tick();
      assert.deepEqual(view.calls, []);
      assert.equal(view.items.get(`${view.key}-native-oauth`), currentAttempt);
      assert.equal(view.items.get(`${view.key}-code-verifier`), currentVerifier);
      assert.equal(view.render().session, null);
      next.resolve({ type: 'success', url: `${latest.options.redirectTo}&code=accepted` });
      await retry;
      assert.equal(view.render().session?.user.id, 'provider-reader');
      assert.deepEqual(view.calls.map(([code]) => code), ['accepted']);
    } finally {
      old.resolve({ type: 'cancel' });
      next.resolve({ type: 'cancel' });
    }
  }
});

test('leaving native provider sign-in retires both a late browser return and an in-flight exchange', async () => {
  for (const options of [ios, android]) {
    for (const phase of ['browser', 'exchange']) {
      const form = new AbortController();
      const exchange = Promise.withResolvers();
      const view = authProvider('/sign-in', null, knownSession('abandoned-reader'), { ...options, deferExchange: exchange.promise });
      view.render();
      await tick();
      const opened = view.render().signInWithProvider('google', null, true, undefined, form.signal);
      await tick();
      const [authorization] = view.authorizations;
      const url = `${authorization.options.redirectTo}&code=fixture-departed`;
      try {
        if (phase === 'exchange') {
          view.link(url);
          await tick();
          assert.equal(view.calls.length, 1);
          assert.equal(view.render().isLoading, true);
          // Expo returns the same URL through Linking and the browser.
          view.browserOpen.resolve({ type: 'success', url });
          await tick();
        }

        view.visit('/');
        form.abort();
        if (phase === 'browser') view.browserOpen.resolve({ type: 'success', url });
        await opened;
        assert.equal(view.render().isLoading, false, phase);
        assert.equal(view.render().session, null, phase);
        assert.equal(view.items.has(`${view.key}-native-oauth`), false, phase);
        assert.equal(view.items.has(`${view.key}-code-verifier`), false, phase);
      } finally {
        exchange.resolve();
      }
      view.link(url);
      await tick();
      assert.equal(view.calls.length, phase === 'exchange' ? 1 : 0, phase);
      assert.equal(view.render().session, null, phase);
      assert.equal(view.items.has(view.key), false, phase);
      assert.equal(view.render().authReturn, null, phase);
      assert.equal(view.render().linkError, null, phase);
    }
  }
});

test('sign-out during a native exchange releases sign-in and retires the late result', async () => {
  for (const options of [ios, android]) {
    const exchange = Promise.withResolvers();
    const view = authProvider('/', null, knownSession('stale-reader'), { ...options, deferExchange: exchange.promise });
    view.render();
    await tick();
    const auth = view.render();
    const opened = auth.signInWithProvider('google', null, false);
    await tick();
    const [authorization] = view.authorizations;
    view.browserOpen.resolve({ type: 'success', url: `${authorization.options.redirectTo}&code=in-flight` });
    await tick();
    try {
      assert.equal(view.calls.length, 1);
      assert.equal(view.render().isLoading, true);
      view.disconnect();
      await auth.signOut();
      assert.equal(view.render().session, null);
      assert.equal(view.render().isLoading, false, options.platform);
    } finally {
      exchange.resolve();
      await opened;
    }
    assert.equal(view.render().session, null);
    assert.equal(view.items.has(view.key), false);
    assert.equal(view.render().authReturn, null);
  }
});

test('a canceled native provider exchange releases loading and password sign-in before the response', async () => {
  for (const configuration of [ios, android]) {
    for (const late of ['success', 'failure']) {
      const exchange = Promise.withResolvers();
      let passwordStarted = false;
      const view = authProvider('/', null, knownSession('stale-reader'), {
        ...configuration, deferExchange: exchange.promise, beforePasswordSignIn: () => { passwordStarted = true; },
      });
      const next = knownSession('password-reader');
      view.setPasswordSession(next);
      view.render();
      await tick();
      const opened = view.render().signInWithProvider('google', null, false);
      let password;
      try {
        await tick();
        const [{ options }] = view.authorizations;
        view.browserOpen.resolve({ type: 'success', url: `${options.redirectTo}&code=in-flight` });
        await tick();
        assert.equal(view.calls.length, 1);
        assert.equal(view.render().isLoading, true);

        await view.render().signOut();
        password = view.render().signIn('reader@example.test', 'test password');
        await tick();
        assert.deepEqual({ loading: view.render().isLoading, passwordStarted }, { loading: false, passwordStarted: true },
          `${configuration.platform}, late ${late}`);
        await password;
        assert.equal(view.render().session?.user.id, next.user.id);
      } finally {
        if (late === 'failure') exchange.reject(new Error('Network closed'));
        else exchange.resolve();
        await Promise.all([opened, password]);
      }
      await tick();
      assert.equal(view.render().session?.user.id, next.user.id);
      assert.equal(view.render().authReturn, null);
      assert.equal(view.render().linkError, null);
      assert.deepEqual(JSON.parse(view.items.get(view.key)), next);
    }
  }
});

test('sign-out releases a cold native email return so startup and password sign-in can finish', async () => {
  const exchange = Promise.withResolvers();
  const view = authProvider('/', null, knownSession('stale-reader'), {
    ...android, deferExchange: exchange.promise,
    initialUrl: 'mintea:///auth/callback?flow=signup&code=cold-return',
    stored: [['sb-project-auth-token-code-verifier', 'fixture-verifier']],
  });
  const next = knownSession('password-reader');
  view.setPasswordSession(next);
  view.render();
  let password;
  try {
    await tick();
    assert.deepEqual(view.storedCodeExchanges, [['cold-return', 'fixture-verifier']]);
    assert.equal(view.render().isLoading, true);
    await view.render().signOut();
    password = view.render().signIn('reader@example.test', 'test password');
    await tick();
    assert.equal(view.render().isLoading, false);
    assert.deepEqual(view.render().session, next);
  } finally {
    exchange.resolve();
    await password;
  }
  await tick();
  assert.deepEqual(view.render().session, next);
  assert.equal(view.render().authReturn, null);
  assert.deepEqual(JSON.parse(view.items.get(view.key)), next);
});

for (const method of ['oauth', 'recovery', 'signup']) {
  test(`a delayed ${method} callback cannot reopen a login after another tab signs in and out`, async () => {
    const sharedItems = new Map();
    const launch = authProvider('/sign-in', null, null, { sharedItems });
    launch.render();
    await tick();
    if (method === 'oauth') await launch.render().signInWithProvider('google');
    else sharedItems.set(launch.key + '-code-verifier', 'old-verifier');
    const path = method === 'oauth' ? webOAuthReturn(launch) : method === 'recovery'
      ? '/reset-password?flow=recovery&code=old' : '/auth/callback?flow=signup&code=old';
    const pending = Promise.withResolvers();
    const incoming = authProvider(path, null, knownSession('old-reader'), {
      sharedItems, tabStored: launch.tabItems, deferExchange: pending.promise,
    });
    incoming.render();
    await tick();
    assert.equal(incoming.storedCodeExchanges.length + incoming.oauthExchanges.length, 1);
    const other = authProvider('/sign-in', null, null, { sharedItems });
    other.render();
    await tick();
    other.signIn(knownSession('new-reader'));
    await other.render().signOut();
    assert.equal(sharedItems.has(incoming.key), false);
    // The callback tab receives no storage events or broadcasts before its commit.
    pending.resolve();
    await tick();
    assert.equal(sharedItems.has(incoming.key), false);
    assert.equal(sharedItems.has('mintea.auth-recovery'), false);
    assert.equal(incoming.render().session, null);
    assert.equal(incoming.render().authReturn?.outcome, 'failed');
  });
}

test('a second signed-out reset can reserve a verifier without reviving an earlier callback', async () => {
  const sharedItems = new Map();
  const pending = Promise.withResolvers();
  const next = Promise.withResolvers();
  const old = authProvider('/reset-password?flow=recovery&code=old', null, knownSession('old'), {
    sharedItems, deferExchange: pending.promise,
  });
  const verifier = old.key + '-code-verifier';
  sharedItems.set(verifier, 'first-verifier');
  old.render();
  await tick();
  assert.deepEqual(old.storedCodeExchanges, [['old', 'first-verifier']]);
  const request = authProvider('/forgot-password', null, null, { sharedItems, resetVerifier: 'next-verifier' });
  request.render();
  await tick();
  await request.render().requestPasswordReset('next@example.test');
  const newer = authProvider(mailReturn(request, 'next'), null, knownSession('next'), {
    sharedItems, deferExchange: next.promise,
  });
  newer.render();
  await tick();
  assert.deepEqual(newer.storedCodeExchanges, [['next', 'next-verifier']]);
  assert.equal(sharedItems.has(verifier), false);
  pending.resolve();
  await tick();
  assert.equal(sharedItems.has(old.key), false);
  assert.equal(sharedItems.has('mintea.auth-recovery'), false);
  next.resolve();
  await tick();
  assert.equal(newer.render().session.user.id, 'next');
  assert.equal(newer.render().isRecoveringPassword, true);
});

test('a browser that signed out during the Google chooser cannot accept the older return', async () => {
  const sharedItems = new Map();
  const launch = authProvider('/sign-in', null, null, { sharedItems });
  launch.render();
  await tick();
  await launch.render().signInWithProvider('google');
  const other = authProvider('/settings', knownSession('newer'), null, { sharedItems });
  other.render();
  await tick();
  await other.render().signOut();
  assert.equal(sharedItems.has(boundaries.webChooserDeadlineKey(launch.key)), false);
  const incoming = authProvider(webOAuthReturn(launch), null, knownSession('stale'), {
    sharedItems, tabStored: launch.tabItems,
  });
  incoming.render();
  await tick();
  assert.equal(incoming.render().session, null);
  assert.equal(sharedItems.has(launch.key), false);
  assert.deepEqual(incoming.oauthExchanges, []);
});

function mailReturn(view, code) {
  const url = new URL(view.calls.at(-1)[1]);
  url.searchParams.set('code', code);
  return url.pathname + url.search;
}

for (const action of ['signup', 'resend']) {
  for (const stage of ['chooser', 'exchange']) {
    test(`${action} in a second tab retires an older Google ${stage}`, async () => {
      const sharedItems = new Map();
      const launch = authProvider('/sign-in', null, null, { sharedItems });
      launch.render();
      await tick();
      await launch.render().signInWithProvider('google');
      const exchange = Promise.withResolvers();
      const incoming = authProvider(webOAuthReturn(launch), null, knownSession('old-google'), {
        sharedItems, tabStored: launch.tabItems, deferExchange: exchange.promise,
      });
      if (stage === 'exchange') {
        incoming.render();
        await tick();
        assert.equal(incoming.oauthExchanges.length, 1);
      }

      const request = authProvider('/sign-in', null, null, { sharedItems });
      request.render();
      await tick();
      const invite = 'd'.repeat(64);
      if (action === 'signup') {
        assert.deepEqual(await request.render().signUp('mail@example.test', 'Fictional password', randomUUID(), invite),
          { status: 'confirmation-required' });
      } else {
        await request.render().resendConfirmation('mail@example.test', invite);
      }

      if (stage === 'chooser') incoming.render();
      exchange.resolve();
      await tick();
      assert.equal(incoming.oauthExchanges.length, stage === 'exchange' ? 1 : 0);
      assert.equal(incoming.render().authReturn?.outcome, 'failed');
      assert.equal(sharedItems.has(launch.key), false);
      const confirmed = authProvider(mailReturn(request, 'new-mail'), null, knownSession('mail'), { sharedItems });
      confirmed.render();
      await tick();
      assert.deepEqual(confirmed.storedCodeExchanges, [['new-mail', 'confirmation-verifier']]);
      assert.equal(confirmed.render().session?.user.id, 'mail');
      assert.equal(confirmed.render().authReturn?.invite, invite);
    });
  }
}

for (const newer of ['Google chooser', 'password reset']) {
  test(`signup cannot retire a ${newer} published while its verifier write waits`, async () => {
    const sharedItems = new Map();
    const ready = Promise.withResolvers();
    const release = Promise.withResolvers();
    const request = authProvider('/sign-in', null, null, {
      sharedItems, beforeStorageWrite() { ready.resolve(); return release.promise; },
    });
    const other = authProvider('/sign-in', null, null, { sharedItems });
    request.render();
    other.render();
    await tick();
    const signup = assert.rejects(request.render().signUp('mail@example.test', 'Fictional password', randomUUID()), /session changed/i);
    await ready.promise;
    if (newer === 'Google chooser') await other.render().signInWithProvider('google');
    else await other.render().requestPasswordReset('mail@example.test');
    const receipt = new Map(sharedItems);
    release.resolve();
    await signup;
    assert.deepEqual(request.calls, []);
    assert.deepEqual(sharedItems, receipt);

    const callback = newer === 'Google chooser' ? webOAuthReturn(other) : mailReturn(other, 'new-reset');
    const current = authProvider(callback, null, knownSession('current'), { sharedItems, tabStored: other.tabItems });
    current.render();
    await tick();
    assert.equal(current.render().session?.user.id, 'current');
    assert.equal(current.render().isRecoveringPassword, newer === 'password reset');
  });
}

for (const replacement of [null, 'Google chooser', 'password login for the same account', 'completed sign-in and sign-out in another tab']) {
  test(`immediate signup respects ${replacement ?? 'its own browser state'}`, async () => {
    const sharedItems = new Map();
    const ready = Promise.withResolvers();
    const release = Promise.withResolvers();
    const signedUp = knownSession('reader', 0, 'signup-session');
    const request = authProvider('/sign-in', null, null, {
      sharedItems, signupSession: signedUp, afterConfirmationRequest() { ready.resolve(); return release.promise; },
    });
    const other = authProvider('/sign-in', null, null, { sharedItems });
    request.render();
    other.render();
    await tick();
    await other.render().signInWithProvider('google');
    const signup = request.render().signUp('reader@example.test', 'Fictional password', randomUUID());
    const result = replacement ? assert.rejects(signup, /session changed/i) : signup;
    await ready.promise;
    assert.ok(sharedItems.has(boundaries.webExchangeKey(request.key)), 'signup keeps its own reservation until it settles');

    const passwordSession = knownSession('reader', 1, 'password-session');
    if (replacement === 'Google chooser') await other.render().signInWithProvider('google');
    else if (replacement) {
      other.setPasswordSession(passwordSession);
      await other.render().signIn('reader@example.test', 'Fictional password');
      if (replacement === 'completed sign-in and sign-out in another tab') await other.render().signOut();
    }
    release.resolve();
    if (!replacement) {
      assert.deepEqual(await result, { status: 'signed-in' });
      assert.deepEqual(request.render().session, signedUp);
      assert.equal(sharedItems.has(request.key + '-code-verifier'), false);
    } else {
      await result;
      assert.equal(request.render().session, null);
      if (replacement === 'Google chooser') {
        const current = authProvider(webOAuthReturn(other, 1), null, knownSession('new-google'), {
          sharedItems, tabStored: other.tabItems,
        });
        current.render();
        await tick();
        assert.equal(current.render().session?.user.id, 'new-google');
      } else if (replacement === 'completed sign-in and sign-out in another tab') {
        assert.equal(sharedItems.has(request.key), false);
      } else {
        assert.deepEqual(JSON.parse(sharedItems.get(request.key)), passwordSession);
      }
    }
  });
}

for (const action of ['signup', 'resend']) {
  test(`${action} refuses to send after a second tab signs in and out during PKCE preparation`, async () => {
    const sharedItems = new Map();
    const ready = Promise.withResolvers();
    const release = Promise.withResolvers();
    const request = authProvider('/sign-in', null, null, {
      sharedItems, beforeConfirmationVerifier() { ready.resolve(); return release.promise; },
    });
    const other = authProvider('/sign-in', null, null, { sharedItems });
    request.render();
    other.render();
    await tick();
    const auth = request.render();
    const pending = assert.rejects(action === 'signup' ? auth.signUp('mail@example.test', 'Fictional password', randomUUID())
      : auth.resendConfirmation('mail@example.test'), /session changed/i);
    await ready.promise;
    other.setPasswordSession(knownSession('different-reader'));
    await other.render().signIn('other@example.test', 'Fictional password');
    await other.render().signOut();
    const snapshot = new Map(sharedItems);
    release.resolve();
    await pending;
    assert.deepEqual(request.calls, []);
    assert.deepEqual(sharedItems, snapshot);
    assert.equal(request.render().session, null);
  });
}

test('an older resend cannot send after a new confirmation replaces its published verifier', async () => {
  const sharedItems = new Map();
  const ready = Promise.withResolvers();
  const release = Promise.withResolvers();
  const request = authProvider('/sign-in', null, null, {
    sharedItems, beforeConfirmationSend() { ready.resolve(); return release.promise; },
  });
  const latest = authProvider('/sign-in', null, null, { sharedItems });
  request.render();
  latest.render();
  await tick();
  const abandoned = assert.rejects(request.render().resendConfirmation('reader@example.test'), /session changed/i);
  await ready.promise;
  await latest.render().resendConfirmation('reader@example.test', 'a'.repeat(64));
  const snapshot = new Map(sharedItems);
  release.resolve();
  await abandoned;
  assert.deepEqual(request.calls, []);
  assert.deepEqual(sharedItems, snapshot);
  const confirmed = authProvider(mailReturn(latest, 'valid-confirmation'), null, knownSession('latest-reader'), { sharedItems });
  confirmed.render();
  await tick();
  assert.equal(confirmed.render().session?.user.id, 'latest-reader');
  assert.equal(confirmed.render().authReturn?.invite, 'a'.repeat(64));
});

test('restricted email delivery gives signup, resend and recovery a safe alternative to a retry loop', async () => {
  for (const flow of ['signup', 'resend', 'reset']) {
    const error = { status: 403, code: 'email_address_not_authorized', message: 'Private SMTP route for reader@example.test' };
    const view = authProvider(flow === 'reset' ? '/forgot-password' : '/sign-in', null, null, {
      confirmationHttp: () => Response.json({ code: error.code, message: error.message },
        { status: error.status, headers: { 'X-Supabase-Api-Version': '2024-01-01' } }),
      resetRequest: () => ({ error }),
    });
    view.render();
    await tick();
    const auth = view.render();
    const email = 'reader@example.test';
    const request = flow === 'signup' ? auth.signUp(email, 'Fictional password', randomUUID())
      : flow === 'resend' ? auth.resendConfirmation(email) : auth.requestPasswordReset(email);
    await assert.rejects(request, (reported) => {
      assert.match(reported.message, /can’t send account email.*Help/i, flow);
      assert.doesNotMatch(reported.message, /SMTP|reader@|already exists|try again|a minute/i);
      return true;
    });
    assert.equal(view.items.has(`${view.key}-code-verifier`), false);
    assert.equal(view.items.has(view.key), false);
  }
});

test('account and email restrictions avoid repeating a blocked action', async () => {
  for (const [code, expected] of [
    ['signup_disabled', /New accounts are unavailable.*sign in/i],
    ['email_provider_disabled', /Email sign-in is unavailable.*Help/i],
    ['over_email_send_rate_limit', /Too many attempts.*email.*Check your inbox and spam folder before requesting another link/i],
  ]) {
    const view = authProvider('/sign-in', null, null, {
      confirmationHttp: () => Response.json({ code, message: 'Private response' },
        { status: code.startsWith('over_') ? 429 : 403, headers: { 'X-Supabase-Api-Version': '2024-01-01' } }),
    });
    view.render();
    await tick();
    await assert.rejects(view.render().signUp('reader@example.test', 'Fictional password', randomUUID()), expected);
    assert.equal(view.items.has(`${view.key}-code-verifier`), false);
  }
});

test('account email throttles report a cooldown hint for bare and generic 429s and the documented email limit', async () => {
  for (const [status, code, bare] of [[429, undefined, true], [429, undefined, false], [422, 'over_email_send_rate_limit', false]]) {
    for (const flow of ['signup', 'resend', 'reset']) {
      const email = 'reader@example.test';
      const requests = [];
      const response = (url, options) => {
        requests.push(new URL(url).pathname);
        assert.equal(options.method, 'POST');
        if (bare) return new Response('Upstream limit', { status });
        return Response.json({ code, message: 'Private SMTP response for reader@example.test' }, {
          status, headers: { 'X-Supabase-Api-Version': '2024-01-01' },
        });
      };
      const session = flow === 'reset' ? knownSession('reader') : null;
      const view = authProvider(session ? '/settings' : '/sign-in', session, null, {
        confirmationHttp: response, resetHttp: response,
      });
      view.render();
      await tick();
      view.render();
      await tick();
      const auth = view.render();
      const request = flow === 'signup' ? auth.signUp(email, 'Fictional password', randomUUID())
        : flow === 'resend' ? auth.resendConfirmation(email) : auth.requestPasswordReset(email);
      await assert.rejects(request, (error) => {
        assert.equal(error.retryHint, 'email-cooldown', `${flow}: ${error.message}`);
        assert.equal(error.needsConfirmation, false);
        assert.equal(error.checkRegistration, false);
        assert.match(error.message, /Too many attempts to send email/);
        assert.doesNotMatch(error.message, /SMTP|reader@/);
        return true;
      });
      assert.deepEqual(requests, [`/auth/v1/${flow === 'reset' ? 'recover' : flow}`]);
      assert.equal(view.items.has(`${view.key}-code-verifier`), false);
      assert.equal(view.items.has('mintea.auth-signed-in-reset'), false);
      assert.equal(view.items.get(view.key), session ? JSON.stringify(session) : undefined);
      assert.deepEqual(view.revocations, []);
    }
  }
});

test('an isolated Auth transport reports 429 only for its email POST, not unrelated or parallel requests', async () => {
  const path = new URL('../apps/mintea/lib/supabase.ts', import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(path, 'utf8'), {
    fileName: path.pathname, compilerOptions: { module: ts.ModuleKind.CommonJS },
  });
  const reached = Promise.withResolvers();
  const reply = Promise.withResolvers();
  const bareThrottle = () => new Response('Upstream limit', { status: 429 });
  const fakeGlobal = { fetch: (input) => {
    if (String(input).endsWith('?fixture=pending')) {
      reached.resolve();
      return reply.promise;
    }
    return Promise.resolve(bareThrottle());
  } };
  const modules = {
    'react-native-url-polyfill/auto': {}, 'react-native': { Platform: { OS: 'web' } },
    'expo-crypto': { randomUUID }, '@mintea/core': { createMinteaClient: () => ({}) },
    '@supabase/supabase-js': { AuthClient: class {
      constructor({ fetch }) { this.request = fetch; }
      async dispose() {}
    } },
    './sessionStorage': { authSessionKey: 'fixture', sdkSessionStorage: {} }, './nativeAuth': {},
  };
  const exports = {};
  const origin = 'https://fixture-auth.example.test';
  new Function('require', 'exports', 'globalThis', 'process', outputText)(
    name => modules[name], exports, fakeGlobal,
    { env: { EXPO_PUBLIC_SUPABASE_URL: origin, EXPO_PUBLIC_SUPABASE_ANON_KEY: 'fixture' } },
  );
  const { withWebOAuthClient } = exports;
  const throttles = [];

  const first = withWebOAuthClient(null, async auth => {
    await auth.request(`${origin}/auth/v1/user`, { method: 'POST' });
    await auth.request(`${origin}/auth/v1/recover`, { method: 'GET' });
    await auth.request('https://other.example.test/auth/v1/recover', { method: 'POST' });
    return auth.request(`${origin}/auth/v1/recover?fixture=pending`, { method: 'POST' });
  }, undefined, undefined, undefined, { endpoint: 'recover', onThrottle: () => throttles.push('reset') });
  await reached.promise;
  await withWebOAuthClient(null, auth => auth.request(`${origin}/auth/v1/resend`, { method: 'POST' }),
    undefined, undefined, undefined, { endpoint: 'resend', onThrottle: () => throttles.push('resend') });
  assert.deepEqual(throttles, ['resend']);
  reply.resolve(bareThrottle());
  assert.equal((await first).status, 429);
  assert.deepEqual(throttles, ['resend', 'reset']);
});

test('real SDK signup and resend both send PKCE only while the matching verifier is published', async () => {
  const requests = [];
  const sharedItems = new Map();
  const request = authProvider('/sign-in', null, null, {
    sharedItems,
    confirmationHttp(url, options, signal) {
      const endpoint = new URL(url);
      const body = JSON.parse(options.body);
      assert.equal(signal.aborted, false);
      assert.equal(options.method, 'POST');
      assert.equal(body.code_challenge_method, 's256');
      const verifier = sharedItems.get('sb-project-auth-token-code-verifier');
      assert.equal(body.code_challenge, createHash('sha256').update(JSON.parse(verifier)).digest('base64url'));
      assert.ok(sharedItems.has(boundaries.webExchangeKey('sb-project-auth-token')));
      requests.push({ path: endpoint.pathname, verifier });
      return Response.json({ id: 'fictional-reader', email: 'reader@example.test' });
    },
  });
  request.render();
  await tick();
  const auth = request.render();
  assert.deepEqual(await auth.signUp('reader@example.test', 'Fictional password', randomUUID()), { status: 'confirmation-required' });
  await auth.resendConfirmation('reader@example.test');
  assert.deepEqual(requests.map(({ path }) => path), ['/auth/v1/signup', '/auth/v1/resend']);
  assert.notEqual(requests[0].verifier, requests[1].verifier);
  assert.equal(sharedItems.get('sb-project-auth-token-code-verifier'), requests[1].verifier);
  assert.equal(sharedItems.has(boundaries.webExchangeKey('sb-project-auth-token')), false);
});

test('a stalled signup releases the auth command queue while keeping its pending email', async (t) => {
  const ready = Promise.withResolvers();
  const release = Promise.withResolvers();
  const request = authProvider('/sign-in', null, null, {
    signupSession: knownSession('late-signup'), afterConfirmationRequest(signal) { ready.resolve(signal); return release.promise; },
  });
  request.render();
  await tick();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const timedOut = assert.rejects(request.render().signUp('reader@example.test', 'Fictional password', randomUUID()), /check your inbox/i);
  const signal = await ready.promise;
  t.mock.timers.tick(20_000);
  await timedOut;
  assert.equal(signal.aborted, true);
  assert.equal(request.items.get(`${request.key}-code-verifier`), 'confirmation-verifier');
  const replacement = knownSession('replacement');
  request.setPasswordSession(replacement);
  await request.render().signIn('replacement@example.test', 'Fictional password');
  release.resolve();
  await tick();
  assert.deepEqual(request.render().session, replacement);
});

for (const platform of ['web', 'android']) {
  test(`abandoning a pending ${platform} signup cannot install a late session`, async () => {
    const ready = Promise.withResolvers();
    const release = Promise.withResolvers();
    const request = authProvider('/sign-in', null, null, {
      platform, signupSession: knownSession('late-signup'),
      afterConfirmationRequest(signal) { ready.resolve(signal); return release.promise; },
    });
    request.render();
    await tick();
    const controller = new AbortController();
    const pending = assert.rejects(request.render().signUp('mail@example.test', 'Fictional password', randomUUID(), null, false, controller.signal),
      /session changed/i);
    const sentSignal = await ready.promise;
    controller.abort();
    await pending;
    assert.equal(sentSignal.aborted, true);
    assert.equal(request.items.get(`${request.key}-code-verifier`), 'confirmation-verifier');
    release.resolve();
    await tick();
    assert.equal(request.render().session, null);
    assert.equal(request.items.has(request.key), false);
  });
}

for (const firstFlow of ['signup', 'recovery']) {
  for (const lastFlow of ['signup', 'recovery']) {
    test(`an older ${firstFlow} link cannot take the latest signed-out ${lastFlow} verifier`, async () => {
      const sharedItems = new Map();
      const request = authProvider('/sign-in', null, null, { sharedItems });
      request.render();
      await tick();
      const send = async (kind, name) => {
        const address = name + '@example.test';
        if (kind === 'signup') await request.render().signUp(address, 'Fictional password', randomUUID());
        else await request.render().requestPasswordReset(address);
        return mailReturn(request, name);
      };
      const old = await send(firstFlow, 'old');
      const current = await send(lastFlow, 'current');
      const id = (path) => new URL(path, 'https://example.test').searchParams.get('attempt');
      const verifier = request.key + '-code-verifier';
      const expected = sharedItems.get(verifier);
      assert.ok(expected);
      const receipt = new Map(sharedItems);
      const stale = authProvider(old, null, null, { sharedItems });
      stale.render();
      await tick();
      assert.deepEqual(stale.storedCodeExchanges, [], 'wrong attempt must not reach the provider');
      assert.deepEqual(sharedItems, receipt);
      assert.ok(id(old) && id(current) && id(old) !== id(current));
      const valid = authProvider(current, null, knownSession('current'), { sharedItems });
      valid.render();
      await tick();
      assert.deepEqual(valid.storedCodeExchanges, [['current', expected]]);
      assert.equal(valid.render().isRecoveringPassword, lastFlow === 'recovery');
      assert.equal(valid.render().session?.user.id, 'current');
    });
  }

  test(`a second tab opening the same ${firstFlow} link leaves the first exchange intact`, async () => {
    const sharedItems = new Map();
    const request = authProvider('/sign-in', null, null, { sharedItems });
    request.render();
    await tick();
    const invite = 'c'.repeat(64);
    if (firstFlow === 'signup') await request.render().signUp('mail@example.test', 'Fictional password', randomUUID(), invite);
    else await request.render().requestPasswordReset('mail@example.test', invite);
    const path = mailReturn(request, 'once');
    const delayed = Promise.withResolvers();
    const first = authProvider(path, null, knownSession('mail'), { sharedItems, deferExchange: delayed.promise });
    first.render();
    await tick();
    assert.equal(first.storedCodeExchanges.length, 1);
    const reserved = new Map(sharedItems);
    const duplicate = authProvider(path, null, null, { sharedItems });
    duplicate.render();
    await tick();
    assert.deepEqual(duplicate.storedCodeExchanges, []);
    assert.deepEqual(sharedItems, reserved, 'the still-pending reservation and family invitation must survive');
    delayed.resolve();
    await tick();
    assert.equal(first.render().session?.user.id, 'mail');
    assert.equal(first.render().isRecoveringPassword, firstFlow === 'recovery');
    assert.equal(first.render().authReturn.invite, invite);
  });
}

const verifiedFactor = '50b66cd4-ab2c-45e1-91ce-32dc55c78b20';
const elevated = (name, sessionId) => ({
  ...knownSession(name, 1, sessionId), token_type: 'bearer', refresh_token: 'updated-fixture', expires_in: 3600,
});

async function startChallenge(options = {}) {
  const first = knownSession('reader');
  const view = authProvider('/verify-mfa', first, null, {
    readAssurance: async (token) => token === first.access_token ? needsSecondFactor
      : { data: { currentLevel: 'aal2', nextLevel: 'aal2' }, error: null },
    ...options,
  });
  view.render();
  await tick();
  view.render();
  await tick();
  const state = view.render();
  assert.equal(state.mfaStatus, 'required');
  assert.equal(state.queryViewer, null);
  return { view, state, first };
}

test('verification lists only this reader’s confirmed authenticators and checks assurance before access', async () => {
  for (const platform of ['web', 'ios', 'android']) {
    const factor = { factor_type: 'totp', status: 'verified', id: verifiedFactor };
    const requests = [];
    const { view, state, first } = await startChallenge({ platform,
      mfaClient: async (original, selected, signal, current, run) => {
        requests.push(selected);
        assert.equal(original.access_token, first.access_token);
        assert.equal(await current(), true);
        assert.equal(signal.aborted, false);
        return run({
          getUser: async (token) => {
            assert.equal(token, first.access_token);
            return { data: { user: { ...first.user, factors: [factor, { ...factor, status: 'unverified' },
              { ...factor, factor_type: 'phone' }] } } };
          },
          mfa: { challengeAndVerify: async (details) => {
            assert.deepEqual(details, { factorId: verifiedFactor, code: '123456' });
            return { data: elevated('reader') };
          } },
        });
      },
    });
    const signal = new AbortController().signal;
    assert.deepEqual(await state.listSignInAuthenticators(signal), [factor]);
    await assert.rejects(state.verifySignInAuthenticator(verifiedFactor, '123', signal), /six-digit/);
    await state.verifySignInAuthenticator(verifiedFactor, '123456', signal);
    assert.deepEqual(requests, [null, verifiedFactor]);
    const pending = view.render();
    assert.equal(pending.sessionScope, state.sessionScope);
    assert.equal(pending.queryViewer, null);
    assert.equal(pending.mfaStatus, 'checking');
    assert.equal(pending.session.access_token, elevated('reader').access_token);
    assert.deepEqual(JSON.parse(view.items.get(view.key)), pending.session);
    assert.ok(pending.session.expires_at > Date.now() / 1000);
    await tick();
    assert.equal(view.render().queryViewer, 'reader');
    await assert.rejects(state.verifySignInAuthenticator(verifiedFactor, '123456', signal), /sign-in changed/);
  }
});

test('a cancelled MFA verification cannot publish after sign-out, including re-entry by the same reader', async () => {
  for (const platform of ['web', 'ios', 'android']) {
    for (const next of [null, knownSession('reader', 2, 'new-session'), knownSession('another')]) {
      const response = Promise.withResolvers();
      const started = Promise.withResolvers();
      const { view, state } = await startChallenge({ platform, mfaClient: async (_, _factor, signal, current, run) => {
        started.resolve({ signal, current });
        return run({ mfa: { challengeAndVerify: () => response.promise } });
      } });
      const controller = new AbortController();
      const verify = state.verifySignInAuthenticator(verifiedFactor, '123456', controller.signal);
      const { signal, current } = await started.promise;
      assert.equal(await current(), true);
      controller.abort();
      await assert.rejects(verify, /sign-in changed/);
      assert.equal(signal.aborted, true);
      await state.signOut();
      if (next) view.signIn(next);
      assert.equal(await current(), false);
      response.resolve({ data: elevated('reader') });
      await tick();
      assert.equal(view.render().session?.access_token, next?.access_token);
      assert.equal(view.items.get(view.key), next ? JSON.stringify(next) : undefined);
    }
  }
});

test('a hung authenticator request times out even when transport ignores abort, and a fresh code can be tried', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const loading of [true, false]) {
    const pending = Promise.withResolvers();
    const checks = [];
    const { view, state, first } = await startChallenge({ mfaClient: async (_, _factor, signal, current) => {
      checks.push({ signal, current });
      return checks.length === 1 ? pending.promise : elevated('reader');
    } });
    const signal = new AbortController().signal;
    const action = loading ? state.listSignInAuthenticators(signal) : state.verifySignInAuthenticator(verifiedFactor, '123456', signal);
    await tick();
    t.mock.timers.tick(15_000);
    await assert.rejects(action, /timed out/);
    assert.equal(checks[0].signal.aborted, true);
    assert.equal(await checks[0].current(), false);
    assert.equal(view.render().session.access_token, first.access_token);
    assert.equal(view.render().queryViewer, null);
    await state.verifySignInAuthenticator(verifiedFactor, '654321', signal);
    pending.resolve(elevated('reader', 'expired-attempt'));
    await tick();
    assert.equal(view.render().session.access_token, elevated('reader').access_token);
  }
});

test('verification rejects mismatched sessions, other tabs’ writes, and cancellation while waiting to publish', async () => {
  for (const scenario of ['changed tab', 'wrong session', 'different person', 'cancel at commit', 'invalid response', 'service error']) {
    let writing = false;
    const controller = new AbortController();
    const replacement = knownSession('replacement');
    const { view, state, first } = await startChallenge({
      beforeStorageWrite: () => { if (writing && scenario === 'cancel at commit') controller.abort(); },
      mfaClient: async (_, _factor, _signal, _current, run) => run({ mfa: { challengeAndVerify: async () => {
        writing = true;
        if (scenario === 'changed tab') view.store(replacement);
        if (scenario === 'service error') return { error: { code: 'mfa_verification_failed', message: 'private service details' } };
        return { data: scenario === 'wrong session' ? elevated('reader', 'unexpected') :
          scenario === 'different person' ? elevated('another') : scenario === 'invalid response' ? first : elevated('reader') };
      } } }),
    });
    await assert.rejects(state.verifySignInAuthenticator(verifiedFactor, '123456', controller.signal),
      scenario === 'service error' ? /Enter a fresh code/ : /sign-in changed|Could not confirm/);
    assert.equal(view.items.get(view.key), JSON.stringify(scenario === 'changed tab' ? replacement : first));
    assert.equal(view.render().queryViewer, null);
  }
});

for (const exit of ['Back', 'sign-out', 'account switching']) {
  for (const phase of ['before activation', 'after activation']) {
    test(`native verification handles ${exit} ${phase}`, async () => {
      const key = 'sb-project-auth-token';
      const staged = key + '.session-v2.staged';
      const reached = Promise.withResolvers();
      const resume = Promise.withResolvers();
      const removalWrite = Promise.withResolvers();
      const finishRemoval = Promise.withResolvers();
      const committed = phase === 'after activation';
      function memory() {
        const values = new Map();
        return {
          getItem: async (name) => values.get(name) ?? null,
          setItem: async (name, value) => { values.set(name, value); },
          activateSignIn(name, value) { values.set(name, value); },
          removeItem: async (name) => { values.delete(name); },
        };
      }
      const secure = memory();
      const pause = () => {
        reached.resolve();
        return resume.promise;
      };
      // Activation and its callback are synchronous. Pause at the last
      // staging write or at the first cleanup after the verified login won.
      const nativeStorage = createNativeSessionStorage({
        ...secure,
        async setItem(name, value) {
          if (name === key && value.startsWith('session-v2:removed:')) {
            removalWrite.resolve();
            await finishRemoval.promise;
          }
          await secure.setItem(name, value);
          if (!committed && name === staged && value.startsWith('session-v2:b:')) await pause();
        },
        async removeItem(name) {
          if (committed && name === staged) await pause();
          await secure.removeItem(name);
        },
      }, memory());
      await nativeStorage.setItem(key, JSON.stringify(knownSession('reader')));
      const verified = elevated('reader');
      const { view, state, first } = await startChallenge({ platform: 'ios', nativeStorage, mfaClient: async () => verified });
      const controller = new AbortController();
      const verification = state.verifySignInAuthenticator(verifiedFactor, '123456', controller.signal);
      await Promise.race([reached.promise, verification.then(() => assert.fail('Expected verification to pause.'))]);
      const expected = committed ? verified : first;
      const active = view.render();
      assert.equal(active.session.access_token, expected.access_token);
      assert.equal(active.queryViewer, null);
      assert.equal(active.mfaStatus, committed ? 'checking' : 'required');
      assert.equal(active.sessionScope, state.sessionScope);
      assert.match(await secure.getItem(key), committed ? /^session-v2:b:/ : /^session-v2:a:/);
      controller.abort();
      const invite = { token: 'a'.repeat(64), pasted: true, from: null };
      const leaving = exit === 'sign-out' ? active.signOut() : exit === 'account switching'
        ? active.switchFamilyAccount(invite, () => true) : null;
      const verifiedResult = committed ? verification : assert.rejects(verification, /sign-in changed/);
      resume.resolve();
      await verifiedResult;

      if (leaving) {
        await Promise.race([removalWrite.promise, leaving.then(() => assert.fail('Expected removal to pause.'))]);
        assert.equal(view.render().session?.access_token, expected.access_token);
        assert.equal(view.render().queryViewer, null);
        finishRemoval.resolve();
        await leaving;
        assert.equal(view.render().session, null);
        assert.equal(await nativeStorage.getItem(key), null);
        assert.deepEqual(view.revocations, [[expected.access_token, 'local']]);
        if (exit === 'account switching') assert.deepEqual(view.render().familySwitch, invite);
      } else {
        assert.deepEqual(JSON.parse(await nativeStorage.getItem(key)), active.session);
        await tick();
        const restored = view.render();
        assert.equal(restored.session.access_token, expected.access_token);
        assert.equal(restored.mfaStatus, committed ? 'ready' : 'required');
        assert.equal(restored.queryViewer, committed ? 'reader' : null);
      }
    });
  }
}

test('verification keeps a password recovery session isolated until password reset completes', async () => {
  const marker = JSON.stringify({ userId: 'reader', sessionId: 'reader-session', expiresAt: Date.now() + 60_000 });
  for (const platform of ['web', 'ios']) {
    const { view, state } = await startChallenge({ platform, stored: [['mintea.auth-recovery', marker]],
      mfaClient: async () => elevated('reader') });
    assert.equal(state.isRecoveringPassword, true);
    await state.verifySignInAuthenticator(verifiedFactor, '123456', new AbortController().signal);
    view.render();
    await tick();
    const ready = view.render();
    assert.equal(ready.mfaStatus, 'ready');
    assert.equal(ready.isRecoveringPassword, true);
    assert.equal(ready.queryViewer, null);
    assert.equal(ready.sessionScope, state.sessionScope);
    assert.equal(view.items.get('mintea.auth-recovery'), marker);
    assert.equal(boundaries.storedPasswordRecovery(view.items.get(view.key)), true);
    await assert.rejects(ready.client.accessToken(), /session changed/);
    await ready.updatePassword('Fictional recovery only');
    assert.equal(boundaries.storedPasswordRecovery(view.items.get(view.key)), false);
    assert.equal(view.render().isRecoveringPassword, false);
  }
});

async function readyAuthenticatorSettings(options) {
  const first = knownSession('reader');
  const view = authProvider('/security/mfa', first, null, options);
  view.render();
  await tick();
  view.render();
  await tick();
  const state = view.render();
  assert.equal(state.mfaStatus, 'ready');
  return { view, state, first };
}

test('settings lists incomplete TOTP setups and permits changes only after sign-in verification', async () => {
  const outstanding = { id: verifiedFactor, factor_type: 'totp', status: 'unverified' };
  const operations = [];
  const { view, state, first } = await readyAuthenticatorSettings({
    mfaClient: async (original, operation, signal, current, run) => {
      assert.equal(original.access_token, first.access_token);
      assert.ok(await current());
      operations.push(operation);
      return run({
        getUser: async () => ({ data: { user: { ...first.user, factors: [outstanding, { ...outstanding, factor_type: 'phone' }] } } }),
        mfa: {
          enroll: async (body) => {
            assert.deepEqual(body, { factorType: 'totp', issuer: 'Mintea', friendlyName: 'Phone' });
            return { data: { id: verifiedFactor } };
          },
          unenroll: async ({ factorId }) => { assert.equal(factorId, verifiedFactor); return { error: null }; },
          challengeAndVerify: async () => ({ data: elevated('reader') }),
        },
      });
    },
  });
  const settings = state.authenticatorSettings;
  await assert.rejects(settings.enroll('  '), /name/);
  assert.deepEqual(await settings.list(), [outstanding]);
  await settings.remove(verifiedFactor);
  assert.equal((await settings.enroll(' Phone ')).id, verifiedFactor);
  await settings.verify(verifiedFactor, '123456');
  assert.deepEqual(operations, [null, { kind: 'remove', id: verifiedFactor }, { kind: 'enroll', name: 'Phone' }, verifiedFactor]);
  assert.equal(view.render().session.access_token, elevated('reader').access_token);
  assert.equal(view.render().queryViewer, null);
  await assert.rejects(settings.list(), /sign-in changed/);
  const challenge = await startChallenge();
  await assert.rejects(challenge.state.authenticatorSettings.list(), /sign-in changed/);
  await assert.rejects(challenge.state.authenticatorSettings.remove(verifiedFactor), /sign-in changed/);
  await assert.rejects(challenge.state.authenticatorSettings.enroll('Home'), /sign-in changed/);
  await assert.rejects(challenge.state.authenticatorSettings.verify(verifiedFactor, '123456'), /sign-in changed/);
});

test('stalled authenticator settings never hold up sign-out or replace a newer login', async () => {
  for (const platform of ['web', 'ios', 'android']) {
    for (const operation of ['list', 'enroll', 'verify', 'remove']) {
      const started = Promise.withResolvers();
      const late = Promise.withResolvers();
      const { view, state } = await readyAuthenticatorSettings({
        platform, mfaClient: async (_session, _operation, _signal, current) => {
          started.resolve(current);
          return late.promise;
        },
      });
      const action = state.authenticatorSettings[operation](verifiedFactor, '123456');
      const current = await started.promise;
      assert.ok(await current());
      await state.signOut();
      const replacement = knownSession('another');
      view.signIn(replacement);
      assert.equal(await current(), false);
      late.resolve(elevated('reader'));
      await assert.rejects(action, /sign-in changed/);
      assert.equal(view.render().session.access_token, replacement.access_token);
      assert.equal(view.items.get(view.key), JSON.stringify(replacement));
    }
  }
});

test('authenticator settings stop waiting for an unresponsive transport and reject its late disclosure', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const late = Promise.withResolvers();
  let transport;
  const { view, state, first } = await readyAuthenticatorSettings({
    mfaClient: async (_session, _operation, signal) => { transport = signal; return late.promise; },
  });
  const result = state.authenticatorSettings.verify(verifiedFactor, '123456');
  await tick();
  t.mock.timers.tick(15_000);
  await assert.rejects(result, /timed out.*Reopen/);
  assert.ok(transport.aborted);
  late.resolve(elevated('reader'));
  await tick();
  assert.equal(view.render().session.access_token, first.access_token);
});

test('the launch hold discards old Family continuations and cannot start signup, social auth or an account switch for one', async () => {
  const token = 'c'.repeat(64);
  const familyScope = launchFamily;
  const launch = authProvider('/sign-in', null, null, { familyScope });
  launch.render();
  await tick();
  const auth = launch.render();
  await assert.rejects(auth.signUp('fixture@example.test', 'Fictional password', randomUUID(), token), /invitations are paused/);
  await assert.rejects(auth.signInWithProvider('google', token), /invitations are paused/);
  await assert.rejects(auth.signInWithProvider('google', null, true, true), /invitations are paused/);
  auth.resumeInvite(token);
  assert.equal(launch.render().resumedInvite, null);
  assert.deepEqual(launch.calls, []);
  const previous = authProvider('/sign-in', null);
  previous.render();
  await tick();
  await previous.render().signInWithProvider('google', token);
  const recovered = authProvider(webOAuthReturn(previous), null, knownSession('returning'),
    { stored: previous.items, tabStored: previous.tabItems, familyScope });
  recovered.render();
  await tick();
  const current = recovered.render();
  assert.equal(current.session.user.id, 'returning');
  assert.equal(current.authReturn.invite, null);
  await assert.rejects(current.switchFamilyAccount({ token, pasted: false, from: null }, () => true), /invitations are paused/);
  await assert.rejects(current.retryAccountSwitchWithInvite(token, () => true), /invitations are paused/);
  assert.equal(recovered.render().session.user.id, 'returning');
});
