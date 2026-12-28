/**
 * Opt-in auth integration check using the real Supabase client and Mintea
 * provider. See CONTRIBUTING.md for the isolated fixture contract.
 * Set MINTEA_LOCAL_AUTH_CONFIRM_RESEND=1 to test signup confirmation instead.
 * This mode requires email autoconfirm off, an empty SMTP capture queue, and
 * the fixture's minimum SMTP frequency set to 1 second or less.
 * Set MINTEA_LOCAL_AUTH_THROTTLE=1 with a 60-second SMTP interval and
 * email confirmation required to verify rejected retries and original links.
 * Set MINTEA_LOCAL_AUTH_LOST_RESPONSE=1 with confirmation required and a
 * one-second SMTP interval to replace successful POST replies with a 502.
 * Set MINTEA_LOCAL_AUTH_MFA=1 with signup confirmation required and TOTP enrollment and verification enabled.
 * Set MINTEA_LOCAL_AUTH_INVITATION=1 with the isolated Auth invite described in CONTRIBUTING.md.
 * Set MINTEA_LOCAL_AUTH_EMAIL_CHANGE=1 to check secure email changes. That mode
 * also needs double confirmation and recipient addresses in SMTP capture.
 * Set MINTEA_LOCAL_AUTH_NATIVE=1 to rehearse native email returns with
 * confirmation required and the native signup and recovery redirects allowed.
 */
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { AuthClient, AuthRetryableFetchError, createClient } from '@supabase/supabase-js';
import ts from 'typescript';

import * as authFlow from '../apps/mintea/lib/authFlow.ts';
import * as authSession from '../apps/mintea/lib/authSession.ts';
import * as familyScope from '../apps/mintea/lib/familyLaunchScope.ts';
import { createWebAuthStorage } from '../apps/mintea/lib/webAuthStorage.ts';
import * as assurance from '../apps/mintea/lib/assuranceState.ts';
import * as nativeAuth from '../apps/mintea/lib/nativeAuth.ts';
import * as signInEmail from '../apps/mintea/lib/signInEmailChange.ts';
import { parseAuthLink } from '../packages/core/src/domain/authLink.ts';
import { authenticatorErrorMessage, isAuthenticatorCode, readMfaStatus } from '../packages/core/src/domain/mfa.ts';
import * as secureChunks from '../packages/core/src/domain/secureChunks.ts';

class CheckFailure extends Error {}
function check(condition, description) {
  if (!condition) throw new CheckFailure(description);
}

function loopback(value) {
  let url;
  try { url = new URL(value); } catch { /* Report the same setup error for an invalid address. */ }
  check(url?.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(url.hostname) &&
    !url.username && !url.password, 'Use an HTTP loopback address for the auth and SMTP fixtures.');
  return url;
}

function compileLib(file) {
  return compileSource(new URL(`../apps/mintea/lib/${file}`, import.meta.url));
}

function compileSource(source) {
  return ts.transpileModule(readFileSync(source, 'utf8'), {
    fileName: source.pathname,
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  }).outputText;
}

function loadModule(code, dependencies, browser, env, webFetch = fetch) {
  const exports = {};
  new Function('require', 'exports', 'window', 'process', 'globalThis', code)((name) => {
    check(Object.hasOwn(dependencies, name), 'The local provider harness needs an updated module binding.');
    return dependencies[name];
  }, exports, browser, { env }, { crypto: globalThis.crypto, navigator: {}, fetch: webFetch });
  return exports;
}

function nativeHarnessModules() {
  const app = JSON.parse(readFileSync(new URL('../apps/mintea/app.json', import.meta.url), 'utf8'));
  const scheme = app.expo.scheme;
  const constants = { __esModule: true, default: { expoConfig: app.expo, executionEnvironment: 'bare' } };
  // Load Expo's actual URL builder with the standalone application's scheme.
  // The OS launch cache and live URL events are the only Linking substitutes.
  const source = new URL('src/createURL.ts', import.meta.resolve('expo-linking/package.json'));
  const { createURL } = loadModule(compileSource(source), {
    'expo-constants': constants,
    './Schemes': { hasCustomScheme: () => true, resolveScheme: () => scheme },
    './validateURL': {},
  });
  const storage = loadModule(compileLib('nativeSessionStorage.ts'), { '@mintea/core': secureChunks });
  return { scheme, constants, createURL, ...storage };
}

// Keep the provider logic real while rendering hooks locally without a DOM,
// browser automation, Expo runtime, or additional React test dependencies.
function mountProvider({ client, storage, sdkSessionStorage, storageKey, href, makeSdk, env, authFetch,
  webFetch = authFetch, platform = 'web', native, nativeExitWarning, initialUrl = null }) {
  check(typeof authFetch === 'function', 'All authentication requests must use the local-only transport.');
  // Standalone auth clients do not inherit createClient's global fetch.
  // Preserve a more restrictive adapter when it wraps the local fetch itself.
  class LocalAuthClient extends AuthClient {
    constructor(options) {
      super({ ...options, fetch: options.fetch ?? authFetch });
    }
  }
  const slots = [];
  let index = 0;
  let effects = [];
  let offline = false;
  let disposed = false;
  const location = new URL(href);
  const browser = {
    location,
    history: { replaceState(_state, _title, path) { location.href = new URL(path, location).href; } },
    addEventListener() {},
    removeEventListener() {},
  };

  function updateMemo(create, deps) {
    const slot = index++;
    const prior = slots[slot];
    if (!prior || !deps.every((value, i) => Object.is(value, prior.deps[i]))) {
      slots[slot] = { deps, value: create(prior?.value) };
    }
    return slots[slot].value;
  }

  const hooks = {
    createContext: () => ({ Provider: 'Provider' }),
    useMemo: updateMemo,
    useCallback: (callback, deps) => updateMemo(() => callback, deps),
    useRef: (current) => slots[index++] ??= { current },
    useState(initial) {
      const slot = index++;
      if (!(slot in slots)) slots[slot] = typeof initial === 'function' ? initial() : initial;
      return [slots[slot], (next) => { slots[slot] = typeof next === 'function' ? next(slots[slot]) : next; }];
    },
    useEffect(effect, deps) {
      const slot = index++;
      const prior = slots[slot];
      if (prior && deps.every((value, i) => Object.is(value, prior.deps[i]))) return;
      effects.push(() => { prior?.cleanup?.(); slots[slot] = { deps, cleanup: effect() }; });
    },
  };
  const core = { authenticatorErrorMessage, isAuthenticatorCode, getDeviceTimeZone: () => 'UTC', readMfaStatus, parseAuthLink, createMinteaClient: () => client };
  const reactNative = { Platform: { OS: platform }, AppState: { currentState: 'background', addEventListener: () => ({ remove() {} }) } };
  const sessionStorage = { sessionStorage: storage, sdkSessionStorage, authSessionKey: storageKey, nativeExitWarning };
  const expoCrypto = { randomUUID, getRandomValues: (data) => globalThis.crypto.getRandomValues(data),
    CryptoDigestAlgorithm: { SHA256: 'SHA-256' }, digest: (algorithm, bytes) => globalThis.crypto.subtle.digest(algorithm, bytes),
    digestStringAsync: async (_algorithm, value) => createHash('sha256').update(value).digest('hex') };
  let receiver;
  const linking = native ? {
    createURL: native.createURL,
    getLinkingURL: () => initialUrl,
    getInitialURL: async () => initialUrl,
    addEventListener(_type, listener) {
      receiver = listener;
      return { remove() { if (receiver === listener) receiver = undefined; } };
    },
  } : {};
  const supabase = loadModule(compileLib('supabase.ts'), {
    'react-native-url-polyfill/auto': {},
    'react-native': reactNative,
    'expo-crypto': expoCrypto,
    '@supabase/supabase-js': { AuthClient: LocalAuthClient, createClient: makeSdk },
    '@mintea/core': core,
    './sessionStorage': sessionStorage,
    './nativeAuth': nativeAuth,
  }, browser, env, authFetch);
  check(supabase.authSessionKey === storageKey, 'The fixture must use the same storage key as Mintea.');
  const plaidWebCallback = loadModule(compileLib('plaidWebCallback.ts'), {}, browser, env);
  const { AuthProvider } = loadModule(compileLib('auth.tsx'), {
    react: hooks,
    'react/jsx-runtime': { jsx: (_type, props) => props.value },
    'react-native': reactNative,
    '@tanstack/react-query': { onlineManager: { isOnline: () => !offline, subscribe: () => () => {} } },
    'expo-constants': native?.constants ?? { default: { expoConfig: {} } },
    'expo-linking': linking,
    'expo-crypto': expoCrypto,
    'expo-web-browser': {},
    '@mintea/core': core,
    './sessionStorage': sessionStorage,
    // Our hook harness updates its state slots synchronously. Load the same
    // web exit adapter with an immediate commit in place of a browser render.
    './commitSessionExit': loadModule(compileLib(native ? 'commitSessionExit.ts' : 'commitSessionExit.web.ts'), {
      'react-dom': { flushSync: (commit) => commit() },
    }, browser, env),
    './supabase': supabase,
    './authSession': authSession,
    './familyLaunchScope': familyScope,
    './deletionReceipt': { retireOtherDeletionReceipt: async () => {} },
    './authFlow': authFlow,
    './signInEmailChange': signInEmail,
    './webAuthStartup': loadModule(compileLib('webAuthStartup.ts'), {
      './authFlow': authFlow,
      './signInEmailChange': signInEmail,
    }, browser, env),
    './webSignInRecovery': loadModule(compileLib('webSignInRecovery.ts'), {}, browser, env),
    './plaidWebReturn': loadModule(compileLib('plaidWebReturn.ts'), {
      './plaidWebCallback': plaidWebCallback,
      './webAuthStorage': loadModule(compileLib('webAuthStorage.ts'), {}, browser, env),
    }, browser, env),
    './plaidWebStartup': loadModule(compileLib('plaidWebStartup.ts'), {
      './plaidWebCallback': plaidWebCallback,
    }, browser, env),
    './assuranceState': assurance,
    './nativeAuth': nativeAuth,
    './homeShortcuts': { homeShortcutInbox: { receive() {}, duringSignOut: (endSession) => endSession() } },
    './pushEnrollment': { revokeNativePushForSignOut: async () => {} },
  }, native ? undefined : browser, env, webFetch);
  return {
    location,
    receiveUrl(url) {
      check(receiver, 'The local native provider should subscribe to return URLs.');
      receiver({ url });
    },
    setOffline() { offline = true; },
    render() {
      effects = [];
      index = 0;
      const state = AuthProvider({ client });
      effects.forEach((effect) => effect());
      return state;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      slots.forEach((slot) => slot?.cleanup?.());
    },
  };
}

async function checkFamilyHold(start, reader, ticket, invite) {
  let refused = false;
  try { await start.signUp(reader.email, reader.password, ticket, invite); }
  catch (error) { refused = error.message === 'Family invitations are paused.'; }
  check(refused, 'A Family invitation must not initiate a new signup during the pause.');
}

// Check the module bindings and exercise native URL dispatch offline in the
// regular Node suite. No authentication service or runtime secrets are needed.
async function checkHarnessBindings() {
  const origin = 'http://127.0.0.1';
  const env = { EXPO_PUBLIC_SUPABASE_URL: origin, EXPO_PUBLIC_SUPABASE_ANON_KEY: 'fixture-key' };
  let requests = 0;
  const offline = () => {
    requests++;
    throw new CheckFailure('The local harness binding check must stay offline.');
  };
  const view = mountProvider({
    client: {},
    storage: {},
    sdkSessionStorage: { fetch: offline },
    storageKey: 'sb-127-auth-token',
    href: origin + '/sign-in',
    makeSdk: offline,
    env,
    authFetch: offline,
  });
  view.dispose();
  const native = nativeHarnessModules();
  const redirect = authFlow.nativeAuthReturnUrl('signup', `mail.${randomUUID()}`, native.createURL, false);
  check(redirect.startsWith(`${native.scheme}://auth/callback?flow=signup&attempt=mail.`),
    'Expo should build a two-slash standalone app return URL.');
  const makeSdk = (url, key, options = {}) => createClient(url, key, {
    ...options, global: { ...options.global, fetch: offline },
  });
  const client = makeSdk(origin, env.EXPO_PUBLIC_SUPABASE_ANON_KEY,
    { auth: { autoRefreshToken: false, detectSessionInUrl: false, persistSession: false } });
  const nativeView = mountProvider({ client, storage: { getItem: async () => null }, sdkSessionStorage: { fetch: offline },
    storageKey: 'sb-127-auth-token', href: origin + '/', makeSdk, env,
    authFetch: offline, platform: 'ios', native });
  try {
    const start = await untilState(nativeView, (state) => !state.isLoading, 'The offline native provider should finish starting.');
    await checkFamilyHold(start, { email: 'reader@example.test', password: randomUUID() }, randomUUID(), randomBytes(32).toString('hex'));
    check(requests === 0, 'A held invitation must not contact Auth.');
    nativeView.receiveUrl(`${redirect}&code=offline-fixture`);
    // A misbound Expo Constants mock leaves the provider's scheme unset and
    // silently drops the event. A recognized but unbound link must be rejected.
    const rejected = await untilState(nativeView, (state) => !state.isLoading && state.authReturn?.outcome === 'failed',
      'The native provider must recognize its configured scheme and reject a return without a pending attempt.');
    check(!rejected.session && requests === 0, 'The unbound native return must not make an Auth request.');
  } finally {
    nativeView.dispose();
    await client.auth.dispose();
  }
}

async function untilState(view, predicate, description) {
  for (let index = 0; index < 120; index++) {
    const state = view.render();
    if (predicate(state)) return state;
    await sleep(25);
  }
  throw new CheckFailure(description);
}

async function run() {
  check(process.env.MINTEA_LOCAL_AUTH_QA === '1', 'Set MINTEA_LOCAL_AUTH_QA=1 to run against your isolated GoTrue fixture.');
  const nativeMode = process.env.MINTEA_LOCAL_AUTH_NATIVE === '1';
  const modes = ['MINTEA_LOCAL_AUTH_MFA', 'MINTEA_LOCAL_AUTH_EMAIL_CHANGE', 'MINTEA_LOCAL_AUTH_CONFIRM_RESEND',
    'MINTEA_LOCAL_AUTH_NATIVE', 'MINTEA_LOCAL_AUTH_INVITATION', 'MINTEA_LOCAL_AUTH_THROTTLE', 'MINTEA_LOCAL_AUTH_LOST_RESPONSE'];
  check(modes.filter((mode) => process.env[mode] === '1').length <= 1,
    'Run each local email rehearsal separately from the other auth modes.');
  const local = loopback(process.env.MINTEA_LOCAL_AUTH_URL);
  check(local.href === local.origin + '/', 'MINTEA_LOCAL_AUTH_URL must be an origin without a path.');
  const mail = loopback(process.env.MINTEA_LOCAL_AUTH_MAIL_URL);
  const keyPath = process.env.MINTEA_LOCAL_AUTH_ANON_KEY_FILE;
  check(keyPath, 'Provide a file containing the ephemeral anon key for the isolated fixture.');
  const anonKey = readFileSync(keyPath, 'utf8').trim();
  check(anonKey.length > 0, 'The isolated anon key file is empty.');
  const base = local.origin;
  const storageKey = `sb-${local.hostname.split('.')[0]}-auth-token`;
  const env = { EXPO_PUBLIC_SUPABASE_URL: base, EXPO_PUBLIC_SUPABASE_ANON_KEY: anonKey };
  let readerRequests = 0;
  let resetRequests = 0;
  let codeExchanges = 0;
  let logoutResponse;

  async function localFetch(input, init) {
    const url = loopback(typeof input === 'string' || input instanceof URL ? input : input.url);
    if (url.origin === base && url.pathname === '/rest/v1/local_auth_reader') {
      readerRequests++;
      // Route this fixture read through GoTrue's real bearer-token check. A
      // PostgREST install or application rows are unnecessary for this test.
      const user = await localFetch(`${base}/auth/v1/user`, init);
      if (!user.ok) return user;
      return Response.json([{ id: (await user.json()).id }]);
    }
    check(url.origin === base || url.href === mail.href, 'Fixture request left the configured loopback endpoints.');
    if (nativeMode && url.origin === base && ['/auth/v1/signup', '/auth/v1/resend', '/auth/v1/recover'].includes(url.pathname)) {
      const body = JSON.parse(init?.body ?? 'null');
      const recovery = url.pathname === '/auth/v1/recover';
      const redirect = url.searchParams.get('redirect_to') ?? '';
      const prefix = recovery ? 'mintea://reset-password?flow=recovery&attempt=' : 'mintea://auth/callback?flow=signup&attempt=';
      const attempt = redirect.slice(prefix.length);
      check(body?.code_challenge_method === 's256' && /^[\w-]{43}$/.test(body.code_challenge) &&
        redirect.startsWith(prefix) && /^(?:mail|signed-in)\.[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(attempt) &&
        (recovery || attempt.startsWith('mail.')),
      'The native provider must submit a scoped two-slash return URL and an S256 PKCE challenge.');
    }
    if (url.origin === base && url.pathname === '/auth/v1/recover') resetRequests++;
    if (url.origin === base && url.pathname === '/auth/v1/token' && url.searchParams.get('grant_type') === 'pkce') codeExchanges++;
    const deadline = AbortSignal.timeout(8000);
    const signal = init?.signal ? AbortSignal.any([init.signal, deadline]) : deadline;
    const response = fetch(input, { ...init, redirect: 'manual', signal });
    if (url.origin === base && url.pathname === '/auth/v1/logout') logoutResponse = response;
    return response;
  }

  const makeSdk = (url, key, options = {}) => createClient(url, key, {
    ...options, global: { ...options.global, fetch: options.global?.fetch ?? localFetch },
  });

  function deviceClient(storage) {
    return makeSdk(base, anonKey, { global: { fetch: storage.fetch }, auth: {
      storage, storageKey, flowType: 'pkce', detectSessionInUrl: false, autoRefreshToken: false,
    } });
  }

  function createDevice(shared = new Map(), onSessionWrite) {
    const browserStorage = createWebAuthStorage(() => ({
      getItem: (name) => shared.get(name) ?? null,
      setItem: (name, value) => {
        shared.set(name, value);
        if (name === storageKey) onSessionWrite?.(shared);
      },
      removeItem: (name) => { shared.delete(name); },
    }), async (operation) => operation());
    const storage = authSession.guardSessionWrites(browserStorage, storageKey,
      () => new AuthRetryableFetchError('Your session changed. Try again.', 409), localFetch);
    return {
      storage: browserStorage,
      sdkSessionStorage: storage,
      shared,
      authFetch: localFetch,
      client: deviceClient(storage),
    };
  }

  async function admission() {
    // Standalone GoTrue has no Mintea schema. The combined mail fixture
    // issues an actual single-use self-declaration through PostgREST.
    if (process.env.MINTEA_LOCAL_AUTH_LEDGER !== '1') return randomUUID();
    const response = await localFetch(base + '/eligibility', {
      method: 'POST', headers: { Authorization: 'Bearer ' + anonKey },
    });
    check(response.ok, 'Could not reach the local registration fixture.');
    const ticket = await response.json();
    check(typeof ticket === 'string', 'The local registration fixture is closed.');
    return ticket;
  }

  function fixtureUser() {
    return { email: `${randomBytes(12).toString('hex')}@example.test`, password: password() };
  }

  function password() {
    return `Local-Test-${randomBytes(20).toString('base64url')}`;
  }

  async function seed(device, user) {
    const { data, error } = await device.client.auth.signUp({ ...user, options: { data: { mintea_signup: await admission() } } });
    check(!error && data.session, 'GoTrue should allow local fixture signup with email autoconfirm.');
    return data.session.user.id;
  }

  const deferredMail = new Map();
  async function captureEmail(recipient) {
    const cached = recipient && deferredMail.get(recipient);
    if (cached) {
      deferredMail.delete(recipient);
      return cached;
    }
    for (let index = 0; index < 25; index++) {
      const response = await localFetch(mail);
      if (response.ok) {
        const { link, to } = await response.json();
        const verification = loopback(link);
        check(verification.origin === base && ['/verify', '/auth/v1/verify'].includes(verification.pathname),
          'The captured email must contain a verification URL on the isolated GoTrue origin.');
        if (!recipient || to === recipient) return verification;
        check(typeof to === 'string', 'The email-change fixture must return captured recipient addresses.');
        deferredMail.set(to, verification);
      }
      await sleep(100);
    }
    throw new CheckFailure('The isolated SMTP capture did not return a verification email.');
  }

  async function verificationLocation(verification) {
    const result = await localFetch(verification);
    check(result.status >= 300 && result.status < 400, 'GoTrue should verify the emailed link.');
    return result.headers.get('Location');
  }

  async function verifyEmail(verification) {
    const redirect = loopback(await verificationLocation(verification));
    check(redirect.origin === base, 'GoTrue should return to the isolated origin.');
    return redirect;
  }

  async function verifyNativeReturns(platform, native) {
    const mounts = new Set();
    const verifierKey = `${storageKey}-code-verifier`;
    const attemptKey = 'mintea.auth-signed-in-reset';
    const deletion = authFlow.accountDeletionReviewPath;
    const signedOut = (state) => !state.isLoading && !state.session;
    const rejected = (state) => !state.isLoading && state.authReturn?.outcome === 'failed';
    const signedIn = (state) => !state.isLoading && state.queryViewer && state.authReturn?.outcome === 'success';

    function memory(values) {
      return {
        getItem: async (key) => values.get(key) ?? null,
        setItem: async (key, value) => { values.set(key, value); },
        removeItem: async (key) => { values.delete(key); },
      };
    }

    function createNativeDevice() {
      const encryptedEntries = new Map();
      const legacyEntries = new Map();
      return {
        legacyEntries,
        open(initialUrl = null) {
          const legacy = memory(legacyEntries);
          const storage = native.createNativeSessionStorage({ ...memory(encryptedEntries),
            activateSignIn: (key, value) => { encryptedEntries.set(key, value); },
          }, legacy);
          const sdkSessionStorage = authSession.guardSessionWrites(storage, storageKey,
            () => new AuthRetryableFetchError('Your session changed. Try again.', 409), localFetch);
          const client = deviceClient(sdkSessionStorage);
          const view = mountProvider({ client, storage, sdkSessionStorage, storageKey, href: base, makeSdk, env,
            authFetch: localFetch, platform, native, nativeExitWarning: native.createNativeExitWarning(legacy, storageKey), initialUrl });
          mounts.add(view);
          return { ...view, storage, client };
        },
      };
    }

    async function callback(flow, verification = null, attemptPrefix = 'mail.') {
      // Follow only the loopback verification URL. Deliver the returned custom
      // URL to the harness without asking the network or the OS to open it.
      const url = await verificationLocation(verification ?? await captureEmail());
      const info = authFlow.readAuthReturn(url ?? '');
      check(parseAuthLink(url, { scheme: native.scheme }).kind === 'code' && info.flow === flow &&
        info.attempt?.startsWith(attemptPrefix) && !info.hasError && !info.hasTokens,
      'The local mail link must return a scoped native authorization code. Check the GoTrue redirect allowlist.');
      return { url, attempt: info.attempt };
    }

    async function pendingAttempt(device, view) {
      const verifier = await view.storage.getItem(verifierKey);
      const metadata = await view.storage.getItem(attemptKey);
      check(verifier && metadata && !device.legacyEntries.has(verifierKey) && !device.legacyEntries.has(attemptKey),
        'The native session adapter must retain the pending attempt and verifier in secure storage only.');
      return { verifier, metadata };
    }

    try {
      const reader = fixtureUser();
      const invite = randomBytes(32).toString('hex');
      const device = createNativeDevice();
      let request = device.open();
      const start = await untilState(request, signedOut, 'The fresh native installation should reach sign-in.');
      const ticket = await admission();
      await checkFamilyHold(start, reader, ticket, invite);
      check((await start.signUp(reader.email, reader.password, ticket)).status === 'confirmation-required',
        'The native rehearsal needs signup confirmation with email autoconfirm disabled.');
      await pendingAttempt(device, request);
      const signup = await callback('signup');
      request.receiveUrl(signup.url);
      const joined = await untilState(request, signedIn, 'The running native provider should redeem the signup link.');
      check(joined.session.user.email === reader.email && joined.authReturn.invite === null && !signup.url.includes(invite),
        'The separate email signup must not resume the held Family invitation.');
      const readerId = joined.queryViewer;
      await joined.signOut();
      const recover = await untilState(request, signedOut, 'Sign-out should retire the native credential before recovery.');

      await sleep(1100); // The disposable SMTP fixture permits one request per second.
      await recover.requestPasswordReset(reader.email);
      const previous = await callback('recovery');
      await sleep(authFlow.CONFIRMATION_RESEND_DELAY_MS + 100);
      await recover.requestPasswordReset(reader.email);
      const current = await callback('recovery');
      check(current.attempt !== previous.attempt, 'Each native recovery email must have a separate attempt.');
      const pending = await pendingAttempt(device, request);
      const beforeRejected = codeExchanges;
      request.receiveUrl(previous.url);
      await untilState(request, rejected, 'The running native provider should reject the superseded reset.');
      const retained = await pendingAttempt(device, request);
      check(codeExchanges === beforeRejected && retained.verifier === pending.verifier && retained.metadata === pending.metadata,
        'A stale link must leave the newer native attempt intact without reaching the SDK exchange.');
      request.dispose();
      request = device.open(current.url);
      const resetting = await untilState(request, (state) => !state.isLoading && state.isRecoveringPassword && state.mfaStatus === 'ready',
        'A cold native launch should enter password recovery from the latest link.');
      check(!resetting.queryViewer && resetting.session?.user.id === readerId && codeExchanges === beforeRejected + 1 &&
        !await request.storage.getItem(verifierKey) && !await request.storage.getItem(attemptKey),
      'Recovery must guard the correct account and consume its attempt and verifier once.');
      const newPassword = password();
      await resetting.updatePassword(newPassword);
      const reset = await untilState(request, (state) => state.queryViewer === readerId && !state.isRecoveringPassword,
        'Saving the password should release the protected session for the original reader.');
      await reset.signOut();
      await untilState(request, signedOut, 'The recovered reader should be able to sign out.');
      request.dispose();
      request = device.open(current.url);
      await untilState(request, rejected, 'A used link must not reopen the signed-out native session.');
      check(!request.render().session && codeExchanges === beforeRejected + 1, 'Replaying a used link must not contact the SDK exchange.');
      await request.render().signIn(reader.email, newPassword);
      const signedInReader = await untilState(request, (state) => state.queryViewer === readerId,
        'The new password should sign in to the same native account.');
      await sleep(1100);
      await signedInReader.requestPasswordReset(reader.email);
      await pendingAttempt(device, request);
      const signedInReset = await callback('recovery', null, authFlow.SIGNED_IN_RESET_PREFIX);
      request.receiveUrl(signedInReset.url);
      const settingsRecovery = await untilState(request, (state) => state.isRecoveringPassword && state.mfaStatus === 'ready',
        'The signed-in native reset link should enter password recovery.');
      check(!settingsRecovery.queryViewer && settingsRecovery.session?.user.id === readerId && codeExchanges === beforeRejected + 2,
        'The signed-in reset should guard only the reader who initiated it.');
      await settingsRecovery.updatePassword(password());
      await untilState(request, (state) => state.queryViewer === readerId && !state.isRecoveringPassword,
        'Completing the signed-in reset should restore only the original reader.');

      const resendUser = fixtureUser();
      const source = createNativeDevice().open();
      const unconfirmed = await untilState(source, signedOut, 'The original signup device should start signed out.');
      check((await unconfirmed.signUp(resendUser.email, resendUser.password, await admission())).status === 'confirmation-required',
        'Leave a separate fixture account unconfirmed for resend.');
      const oldMail = await captureEmail();
      const replacementDevice = createNativeDevice();
      let replacement = replacementDevice.open(native.createURL(deletion));
      const resend = await untilState(replacement, signedOut, 'A signed-out deletion request should open the sign-in gate.');
      check(resend.authTask.peek() === deletion, 'The protected destination should be held as a native account task.');
      await sleep(1100);
      await resend.resendConfirmation(resendUser.email);
      await pendingAttempt(replacementDevice, replacement);
      const newMail = await captureEmail();
      check(newMail.href !== oldMail.href, 'Resending should issue a fresh confirmation email.');
      const confirmation = await callback('signup', newMail);
      const beforeResend = codeExchanges;
      source.receiveUrl(confirmation.url);
      await untilState(source, rejected, 'The old device should reject the other device’s confirmation attempt.');
      check(!source.render().session && codeExchanges === beforeResend, 'A mismatched device must not spend the new confirmation code.');
      replacement.dispose();
      replacement = replacementDevice.open(confirmation.url);
      const returned = await untilState(replacement, signedIn, 'A cold native launch should redeem the replacement confirmation.');
      check(returned.session.user.email === resendUser.email && codeExchanges === beforeResend + 1 &&
        returned.finishAuthTask(readerId) === null && returned.finishAuthTask(returned.queryViewer)?.path === deletion &&
        returned.finishAuthTask(returned.queryViewer)?.path === null,
      'Only the confirmed reader may consume the deletion review destination, and only once.');
    } finally {
      mounts.forEach((view) => view.dispose());
    }
  }

  async function verifyRecoverySwitch(device, original, originalId, replacement, replacementId) {
    const settings = mountProvider({ ...device, storageKey, href: `${base}/settings`, makeSdk, env });
    let recovery;
    try {
      const start = await untilState(settings, (state) => state.queryViewer === originalId, 'The second fixture should start signed in.');
      await start.requestPasswordReset(original.email);
      const callback = await verifyEmail(await captureEmail());
      settings.dispose();
      const tab = createDevice(device.shared);
      let saved;
      async function switchBeforeSend(url, request) {
        check(loopback(url).origin === base && request.method === 'PUT', 'Only the local password request may trigger a switch.');
        const { data, error } = await tab.client.auth.signInWithPassword(replacement);
        check(!error && data.session?.user.id === replacementId, 'The replacement reader should sign in before the update is sent.');
        saved = device.shared.get(storageKey);
        return localFetch(url, request);
      }
      recovery = mountProvider({ ...device, storageKey, href: callback.href, makeSdk, env, webFetch: switchBeforeSend });
      const reset = await untilState(recovery, (state) => state.isRecoveringPassword && state.mfaStatus === 'ready',
        'The second fixture should enter recovery.');
      const changed = password();
      let rejected = false;
      try { await reset.updatePassword(changed); }
      catch (error) { rejected = error.message === 'Your session changed. Sign in again.'; }
      check(rejected && saved && device.shared.get(storageKey) === saved,
        'A delayed update must preserve the new reader and retire the previous screen.');
      const updated = await createDevice().client.auth.signInWithPassword({ email: original.email, password: changed });
      check(!updated.error && updated.data.session?.user.id === originalId, 'The password should change only for the initiating account.');
      const unchanged = await createDevice().client.auth.signInWithPassword(replacement);
      check(!unchanged.error && unchanged.data.session?.user.id === replacementId, 'The replacement account should retain its own password.');
    } finally {
      settings.dispose();
      recovery?.dispose();
    }
  }

  async function verifyOverlappingMail() {
    const shared = new Map();
    const views = [];
    const open = (href, authFetch = localFetch) => {
      const view = mountProvider({ ...createDevice(shared), storageKey, href, makeSdk, env, authFetch });
      views.push(view);
      return view;
    };
    const waiting = Promise.withResolvers();
    const reader = fixtureUser();
    try {
      const signup = open(`${base}/sign-in`);
      const empty = await untilState(signup, (state) => !state.isLoading, 'The new device should reach sign-in.');
      const result = await empty.signUp(reader.email, reader.password, await admission());
      check(result.status === 'signed-in', 'The provider should accept autoconfirmed local signup.');
      const created = await untilState(signup, (state) => state.queryViewer, 'Autoconfirmed signup should open the new household.');
      const id = created.queryViewer;
      await created.signOut();
      const start = await untilState(signup, (state) => !state.session, 'The new reader should sign out.');
      await start.requestPasswordReset(reader.email);
      const first = await verifyEmail(await captureEmail());
      await sleep(authFlow.CONFIRMATION_RESEND_DELAY_MS + 100);
      await start.requestPasswordReset(reader.email);
      const latest = await verifyEmail(await captureEmail());
      const attempt = authFlow.readAuthReturn(latest.href).attempt;
      check(attempt && attempt !== authFlow.readAuthReturn(first.href).attempt, 'Each signed-out reset needs a distinct attempt.');
      const before = codeExchanges;
      const rejected = (state) => !state.isLoading && state.authReturn?.outcome === 'failed';
      await untilState(open(first.href), rejected, 'An earlier link should be rejected on the device that requested both.');
      check(codeExchanges === before && shared.has(storageKey + '-code-verifier'), 'The earlier link should leave the new verifier untouched.');
      let paused = false;
      const processing = open(latest.href, async (input, init) => {
        const response = await localFetch(input, init);
        if (codeExchanges > before) {
          paused = true;
          await waiting.promise;
        }
        return response;
      });
      await untilState(processing, () => paused, 'The new link should reach the local code exchange.');
      await untilState(open(latest.href), rejected, 'A second tab should recognize that the link has been taken.');
      check(codeExchanges === before + 1, 'Two tabs should make one exchange request.');
      waiting.resolve();
      const reset = await untilState(processing, (state) => state.isRecoveringPassword, 'The original tab should finish the exchange.');
      check(!reset.queryViewer && reset.session?.user.id === id, 'The reset should guard the correct account.');
      await reset.signOut();
      process.stdout.write('Passed local GoTrue signup, superseded signed-out reset, and duplicate-link recovery in two tabs.\n');
    } finally {
      waiting.resolve();
      views.forEach((view) => view.dispose());
    }
  }

  async function verifyConfirmationResend() {
    const user = fixtureUser();
    const invite = randomBytes(32).toString('hex');
    const original = createDevice();
    const replacement = createDevice();
    const mount = (device, href) => mountProvider({ ...device, storageKey, href, makeSdk, env });
    const originalView = mount(original, `${base}/sign-in`);
    const replacementView = mount(replacement, `${base}/auth/callback`);
    const verifierKey = `${storageKey}-code-verifier`;
    let callbackView;

    try {
      const signup = await untilState(originalView, (state) => !state.isLoading, 'The signup view should finish loading.');
      const ticket = await admission();
      await checkFamilyHold(signup, user, ticket, invite);
      check(!original.shared.has(verifierKey), 'A held invitation must not leave a pending signup.');
      const created = await signup.signUp(user.email, user.password, ticket);
      check(created.status === 'confirmation-required', 'GoTrue should require email confirmation for the fixture account.');
      const originalLink = await captureEmail();
      const resend = await untilState(replacementView, (state) => !state.isLoading, 'The replacement device should finish loading.');
      check(!resend.session && !replacement.shared.has(verifierKey), 'The replacement device should start without a session or verifier.');

      // Let the isolated fixture's one-second SMTP interval expire after signup.
      await sleep(1100);
      await resend.resendConfirmation(user.email, invite);
      check(replacement.shared.has(verifierKey), 'The real SDK should store a verifier for the resend on the replacement device.');
      const newLink = await captureEmail();
      check(newLink.href !== originalLink.href, 'The SMTP sink should receive a different confirmation link after resend.');
      const callback = await verifyEmail(newLink);
      check(authFlow.webAuthCode(callback.href) && authFlow.readAuthReturn(callback.href).flow === 'signup',
        'The replacement link should return a signup authorization code.');
      replacementView.dispose();

      callbackView = mount(replacement, callback.href);
      const signedIn = await untilState(callbackView, (state) => state.queryViewer && state.authReturn?.outcome === 'success',
        'The replacement device should sign in using the new confirmation link.');
      check(signedIn.session.user.email === user.email && signedIn.authReturn.invite === null &&
        !newLink.href.includes(invite) && !callback.href.includes(invite),
        'A resend must sign in the fixture user without restoring a stale Family invitation.');
      check(!callbackView.location.searchParams.has('code') && !replacement.shared.has(verifierKey),
        'The callback should scrub the authorization code and consume the verifier.');
      process.stdout.write('Passed local GoTrue confirmation resend, SMTP delivery, and fresh-device PKCE redemption.\n');
    } finally {
      originalView.dispose();
      replacementView.dispose();
      callbackView?.dispose();
    }
  }

  async function verifyLostResponse() {
    // The server and SMTP sink finish the request. Simulate an intermediary
    // dropping its response before the SDK can see the success.
    const user = fixtureUser();
    const verifierKey = `${storageKey}-code-verifier`;
    let account;
    for (const endpoint of ['signup', 'recover', 'resend']) {
      const reader = endpoint === 'resend' ? fixtureUser() : user;
      const device = createDevice();
      const invite = endpoint === 'recover' ? null : randomBytes(32).toString('hex');
      let attempts = 0;
      const authFetch = async (input, init) => {
        const response = await localFetch(input, init);
        const path = loopback(response.url).pathname;
        if (init?.method !== 'POST' || !['/auth/v1/signup', '/auth/v1/resend', '/auth/v1/recover'].includes(path)) return response;
        attempts++;
        check(path === '/auth/v1/' + endpoint && response.ok, 'The local Auth POST must succeed before losing the reply.');
        await response.body?.cancel();
        return new Response(null, { status: 502 });
      };
      const open = href => mountProvider({ ...device, storageKey, href, makeSdk, env, authFetch });
      const start = `${base}/${endpoint === 'recover' ? 'forgot-password' : 'sign-in'}`;
      if (endpoint === 'resend') {
        const first = mountProvider({ ...createDevice(), storageKey, href: start, makeSdk, env });
        try {
          const initial = await untilState(first, state => !state.isLoading, 'Independent signup must be available.');
          const result = await initial.signUp(reader.email, reader.password, await admission());
          check(result.status === 'confirmation-required', 'Resend needs an unconfirmed account.');
          await captureEmail(reader.email);
          await sleep(1100);
        } finally {
          first.dispose();
        }
      }
      let view = open(start);
      try {
        const before = codeExchanges;
        const blank = state => !state.isLoading && !state.session;
        const first = await untilState(view, blank, 'The requesting device should start signed out.');
        let uncertain = false;
        try {
          if (endpoint === 'signup') await first.signUp(reader.email, reader.password, await admission());
          else if (endpoint === 'recover') await first.requestPasswordReset(reader.email);
          else await first.resendConfirmation(reader.email, invite);
        } catch (error) {
          uncertain = /check your inbox/i.test(error.message);
        }
        const original = device.shared.get(verifierKey);
        check(uncertain && attempts === 1 && original, 'The interrupted reply must retain the one issued proof.');
        const action = await captureEmail(reader.email);
        view.dispose();
        view = open(start);
        const reopened = await untilState(view, blank, 'The requesting device must reopen signed out.');
        let stopped = false;
        try {
          if (endpoint === 'recover') await reopened.requestPasswordReset(reader.email.toUpperCase());
          else await reopened.resendConfirmation(reader.email.toUpperCase(), invite);
        } catch (error) {
          stopped = error.retryHint === 'email-cooldown' && error.retryAt > Date.now();
        }
        check(stopped && attempts === 1 && device.shared.get(verifierKey) === original && codeExchanges === before,
          'An immediate retry after a lost reply must preserve the proof and avoid another POST.');
        const callback = await verifyEmail(action);
        view.dispose();
        view = open(callback.href);
        const confirmed = await untilState(view, state => endpoint === 'recover'
          ? state.isRecoveringPassword && state.mfaStatus === 'ready'
          : state.queryViewer && state.authReturn?.outcome === 'success', 'The delivered link must still work.');
        if (endpoint === 'signup') account = confirmed.queryViewer;
        check(confirmed.session?.user.email === reader.email && !device.shared.has(verifierKey) &&
          codeExchanges === before + 1 && !view.location.searchParams.has('code') &&
          (endpoint === 'recover' ? !confirmed.queryViewer && confirmed.session.user.id === account
            : confirmed.authReturn.invite === null), 'The first link must finish once without resuming a Family invitation.');
      } finally {
        view.dispose();
      }
    }
  }

  async function verifyThrottledEmail() {
    const user = fixtureUser();
    const invite = randomBytes(32).toString('hex');
    const device = createDevice();
    const verifierKey = `${storageKey}-code-verifier`;
    const rejected = [];
    const authFetch = async (input, init) => {
      const response = await localFetch(input, init);
      if (response.status === 429 && init?.method === 'POST') {
        rejected.push(loopback(response.url).pathname);
      }
      return response;
    };
    const open = (href) => mountProvider({ ...device, storageKey, href, makeSdk, env, authFetch });
    async function rejectRetry(endpoint, retry) {
      const original = device.shared.get(verifierKey);
      const exchanges = codeExchanges;
      const attempts = resetRequests;
      let cooldown = false;
      try { await retry(); }
      catch (error) {
        cooldown = error.retryHint === 'email-cooldown' && (endpoint === 'resend' || error.retryAt > Date.now());
      }
      if (endpoint === 'resend') {
        check(cooldown && rejected.length === 1 && rejected.shift() === '/auth/v1/resend',
          'The actual confirmation resend must be rate limited and produce a cooldown.');
      } else {
        check(cooldown && attempts === 1 && resetRequests === attempts && rejected.length === 0,
          'A recent reset must stop locally before another request reaches Auth.');
      }
      check(original && original === device.shared.get(verifierKey) && codeExchanges === exchanges,
        'A rejected email retry must leave the original proof untouched.');
    }
    let view = open(`${base}/sign-in`);
    try {
      const signup = await untilState(view, state => !state.isLoading, 'The signup view should be ready.');
      const created = await signup.signUp(user.email, user.password, await admission());
      check(created.status === 'confirmation-required', 'Confirmation must be required for the retry rehearsal.');
      const confirmation = await captureEmail(user.email);
      await rejectRetry('resend', () => signup.resendConfirmation(user.email, invite));
      const returned = await verifyEmail(confirmation);
      view.dispose();
      view = open(returned.href);
      const confirmed = await untilState(view, state => state.queryViewer && state.authReturn?.outcome === 'success',
        'The original signup link must still sign in after the rejected resend.');
      check(confirmed.session.user.email === user.email && confirmed.authReturn.invite === null &&
        !device.shared.has(verifierKey) && !view.location.searchParams.has('code') && codeExchanges === 1,
      'The original signup must consume its proof once without restoring an invitation.');
      await confirmed.requestPasswordReset(user.email);
      const reset = await captureEmail(user.email);
      view.dispose();
      view = open(`${base}/settings`);
      const restored = await untilState(view, state => state.queryViewer === confirmed.queryViewer,
        'Reloading settings should restore the signed-in reader.');
      await rejectRetry('recover', () => restored.requestPasswordReset(user.email));
      const callback = await verifyEmail(reset);
      view.dispose();
      view = open(callback.href);
      const recovery = await untilState(view, state => state.isRecoveringPassword && state.mfaStatus === 'ready',
        'The first reset link must still open recovery after a rejected retry.');
      check(!recovery.queryViewer && recovery.session.user.id === confirmed.session.user.id &&
        !device.shared.has(verifierKey) && !view.location.searchParams.has('code') && codeExchanges === 2,
      'The original reset must enter protected recovery once for the correct login.');
    } finally {
      view.dispose();
    }
  }

  async function verifyEmailChange(oldFirst) {
    const user = fixtureUser();
    const next = fixtureUser().email;
    const device = createDevice();
    const verifier = `${storageKey}-code-verifier`;
    const mount = (device, href) => mountProvider({ ...device, storageKey, href, makeSdk,
      env: { ...env, EXPO_PUBLIC_MINTEA_LOCAL_EMAIL_CHANGE: 'true' } });
    const signup = await device.client.auth.signUp({ ...user, options: { data: { mintea_signup: await admission() }, emailRedirectTo: `${base}/auth/callback?flow=signup&attempt=mail.${randomUUID()}` } });
    check(!signup.error && !signup.data.session, 'The email-change fixture must require signup confirmation.');
    const confirmation = await verifyEmail(await captureEmail(user.email));
    const initial = await device.client.auth.exchangeCodeForSession(confirmation.searchParams.get('code'));
    check(!initial.error && initial.data.session, 'The email-change fixture user should sign in.');
    const initialSession = initial.data.session;
    const settings = mount(device, `${base}/settings`);
    let callbackView;
    let otherView;
    try {
      const eligible = await untilState(settings, (state) => state.canChangeSignInEmail, 'The confirmed email user should be eligible.');
      device.shared.set(verifier, 'unrelated-fixture-verifier');
      await sleep(1100);
      const reviewed = await eligible.checkSignInEmail();
      const pending = await eligible.requestSignInEmailChange(next, reviewed);
      check(pending.email === user.email && pending.pendingEmail === next, 'An email request should keep the old address current.');
      check(device.shared.get(verifier) === 'unrelated-fixture-verifier', 'The request should preserve the primary verifier.');

      const first = await verifyEmail(await captureEmail(oldFirst ? user.email : next));
      check(first.pathname === signInEmail.SIGN_IN_EMAIL_CHANGE_PATH && !first.searchParams.has('code'),
        'One confirmation must return without a sign-in code.');
      const afterFirst = await eligible.checkSignInEmail();
      check(afterFirst.email === user.email, 'Either confirmation alone must leave the old email current.');
      const second = await verifyEmail(await captureEmail(oldFirst ? next : user.email));
      check(second.pathname === signInEmail.SIGN_IN_EMAIL_CHANGE_PATH && second.searchParams.has('code'),
        'The final confirmation should return to the status screen with a PKCE code.');

      otherView = mount(createDevice(), second.href);
      const other = await untilState(otherView, (state) => !state.isLoading, 'The callback should finish on a fresh device.');
      check(!other.session && !otherView.location.searchParams.has('code'), 'The callback must not sign in a fresh device.');
      settings.dispose();
      callbackView = mount(device, second.href);
      const returning = await untilState(callbackView, (state) => state.canChangeSignInEmail, 'The initiating session should still be ready.');
      const confirmed = await returning.checkSignInEmail();
      check(confirmed.email === next && !confirmed.pendingEmail, 'Both confirmations must commit without exchanging the returned code.');
      check(callbackView.render().session.access_token === initialSession.access_token && device.shared.get(verifier) === 'unrelated-fixture-verifier' &&
        !callbackView.location.searchParams.has('code'), 'The callback should keep the active session and the primary verifier.');
      const currentLogin = await createDevice().client.auth.signInWithPassword({ email: next, password: user.password });
      const oldLogin = await createDevice().client.auth.signInWithPassword(user);
      check(currentLogin.data.user?.id === initialSession.user.id && oldLogin.error, 'Only the new address should sign in to the same account.');
      const refreshed = await device.client.auth.refreshSession();
      check(refreshed.data.user?.id === initialSession.user.id && refreshed.data.user.email === next,
        'The original session should refresh with the new email.');
    } finally {
      settings.dispose();
      otherView?.dispose();
      callbackView?.dispose();
    }
  }

  if (process.env.MINTEA_LOCAL_AUTH_INVITATION === '1') {
    // An admin invitation has no originating PKCE attempt. Never redeem
    // the supplied implicit credentials in the Mintea session.
    const email = 'mintea-invite@example.test';
    const invitation = await captureEmail(email);
    check(invitation.searchParams.get('type') === 'invite', 'The capture queue should contain an Auth invitation.');
    const returned = await verifyEmail(invitation);
    const fragment = new URLSearchParams(returned.hash.slice(1));
    check(fragment.get('type') === 'invite' && fragment.has('access_token') && fragment.has('refresh_token'),
      'The invitation must exercise an implicit Auth return.');
    check(authFlow.webAccountInvitationReturn(returned.href) === 'instructions',
      'An invitation from GoTrue must show safe next steps for the recipient.');
    const device = createDevice();
    const view = mountProvider({ ...device, storageKey, href: returned.href, makeSdk, env });
    let recovery;
    try {
      const start = await untilState(view, (state) => !state.isLoading,
        'The invitation confirmation should finish opening.');
      check(!start.session && !start.queryViewer && !device.shared.has(storageKey) &&
        !view.location.hash && !view.location.search && !codeExchanges && !resetRequests,
      'The invitation must be scrubbed without signing in or sending anything.');
      await sleep(1100);
      await start.requestPasswordReset(email);
      const callback = await verifyEmail(await captureEmail(email));
      view.dispose();
      recovery = mountProvider({ ...device, storageKey, href: callback.href, makeSdk, env });
      const setup = await untilState(recovery, (state) => state.isRecoveringPassword && state.mfaStatus === 'ready',
        'The new user-requested recovery must open password setup.');
      check(!setup.queryViewer && setup.session?.user.email === email && codeExchanges === 1 && resetRequests === 1,
        'Password setup must use only the invitation recipient’s own new recovery request.');
      const next = password();
      await setup.updatePassword(next);
      const login = await createDevice().client.auth.signInWithPassword({ email, password: next });
      check(!login.error && login.data.user?.id === setup.session.user.id,
        'The new password should sign in to the invited account.');
      const used = await verifyEmail(invitation);
      check(authFlow.readAuthReturn(used.href).hasError && !authFlow.readAuthReturn(used.href).hasTokens,
        'A second visit must not return a new login.');
    } finally {
      recovery?.dispose();
      view.dispose();
    }
    process.stdout.write('Passed local GoTrue invitation verification, private reset, same-user sign-in and used link rejection.\n');
    return;
  }

  if (nativeMode) {
    const native = nativeHarnessModules();
    await verifyNativeReturns('ios', native);
    await verifyNativeReturns('android', native);
    process.stdout.write('Passed local GoTrue native iOS and Android signup, resend, signed-out and signed-in recovery, stale and used link rejection, and review continuation.\n');
    return;
  }

  if (process.env.MINTEA_LOCAL_AUTH_MFA === '1') {
    const user = fixtureUser();
    const enrollment = createDevice();
    const signup = await enrollment.client.auth.signUp({ ...user, options: { data: { mintea_signup: await admission() }, emailRedirectTo: `${base}/auth/callback?flow=signup&attempt=mail.${randomUUID()}` } });
    check(!signup.error && !signup.data.session, 'Use a local fixture that requires signup confirmation.');
    const confirmation = await verifyEmail(await captureEmail(user.email));
    const initial = await enrollment.client.auth.exchangeCodeForSession(confirmation.searchParams.get('code'));
    check(!initial.error && initial.data.session, 'The local MFA account should be confirmed.');
    const setup = mountProvider({ ...enrollment, storageKey, href: base + '/security/mfa', makeSdk, env });
    const settings = await untilState(setup, (state) => state.mfaStatus === 'ready', 'The confirmed account should open settings.');
    const incomplete = await settings.authenticatorSettings.enroll('Temporary');
    const pending = await settings.authenticatorSettings.list();
    check(pending.length === 1 && pending[0].status === 'unverified' && pending[0].id === incomplete.id,
      'The original account should see an unfinished setup.');
    await settings.authenticatorSettings.remove(incomplete.id);
    check((await settings.authenticatorSettings.list()).length === 0, 'Discarding setup should remove only that unfinished factor.');
    const enrolled = await settings.authenticatorSettings.enroll('Mintea fixture');
    check(enrolled.totp?.secret, 'The isolated fixture must enable TOTP enrollment.');

    // Use only the secret issued to this new, disposable fixture account. Keep
    // enrollment data and one-time codes in process memory and out of logs.
    function fixtureCode() {
      const bits = Array.from(enrolled.totp.secret.toUpperCase().replace(/=+$/, ''), (symbol) => {
        const value = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(symbol);
        check(value !== -1, 'The local enrollment must return a valid Base32 secret.');
        return value.toString(2).padStart(5, '0');
      }).join('');
      const secret = Buffer.from(bits.match(/.{8}/g).map((byte) => parseInt(byte, 2)));
      const counter = Buffer.alloc(8);
      counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
      const digest = createHmac('sha1', secret).update(counter).digest();
      return String((digest.readUInt32BE(digest.at(-1) & 15) & 0x7fffffff) % 1_000_000).padStart(6, '0');
    }
    const factorId = enrolled.id;
    await settings.authenticatorSettings.verify(factorId, fixtureCode());
    const configured = await untilState(setup, (state) => state.mfaStatus === 'ready' &&
      state.session?.access_token !== settings.session.access_token, 'The updated settings credential must pass an assurance check.');
    const linked = await configured.authenticatorSettings.list();
    check(linked.length === 1 && linked[0].status === 'verified' && linked[0].id === factorId,
      'Settings must show the confirmed authenticator for its original reader.');
    setup.dispose();

    const runtime = createDevice();
    const login = await runtime.client.auth.signInWithPassword(user);
    check(!login.error && login.data.session, 'Password sign-in should start a fresh verification session.');
    const original = login.data.session;
    const screen = mountProvider({ ...runtime, storageKey, href: base + '/verify-mfa', makeSdk, env });
    try {
      const required = await untilState(screen, (state) => state.mfaStatus === 'required', 'The new sign-in must require verification.');
      check(!required.queryViewer, 'Before verification the user must have no data access.');
      const signal = new AbortController().signal;
      const factors = await required.listSignInAuthenticators(signal).catch(() => null);
      check(factors?.length === 1 && factors[0].id === factorId, 'The disposable sign-in should list its verified authenticator.');
      // Wait for a fresh time step rather than reusing the enrollment code.
      await sleep(30_200 - Date.now() % 30_000);
      const verified = await required.verifySignInAuthenticator(factorId, fixtureCode(), signal).then(() => true, () => false);
      check(verified, 'A new authenticator code should verify the original credential.');
      const ready = await untilState(screen, (state) => state.mfaStatus === 'ready', 'The updated credential should pass the assurance check.');
      check(ready.queryViewer === original.user.id && ready.sessionScope === required.sessionScope &&
        authSession.localSessionId(ready.session) === authSession.localSessionId(original) &&
        ready.session.access_token !== original.access_token, 'Verification should upgrade only the original reader and sign-in.');
      const refresh = await runtime.client.auth.refreshSession();
      check(!refresh.error && refresh.data.session?.user.id === original.user.id,
        'The primary client must read and refresh the verified session.');
      const fresh = await untilState(screen, (state) => state.mfaStatus === 'ready' &&
        state.session.access_token === refresh.data.session.access_token, 'The refreshed sign-in should retain full assurance.');
      await fresh.signOut();
      check(!runtime.shared.has(storageKey), 'Signing out after MFA should remove the credential.');
    } finally {
      screen.dispose();
    }

    const stalled = createDevice();
    const again = await stalled.client.auth.signInWithPassword(user);
    check(!again.error && again.data.session, 'The fixture can start a second independent sign-in.');
    const received = Promise.withResolvers();
    const release = Promise.withResolvers();
    let sentVerify = false;
    const delayed = mountProvider({ ...stalled, storageKey, href: base + '/verify-mfa', makeSdk, env,
      authFetch: async (input, init) => {
        const url = loopback(input);
        if (url.pathname.endsWith('/verify')) sentVerify = true;
        const response = await localFetch(input, init);
        if (url.pathname.endsWith('/challenge')) {
          // Simulate a late transport that ignores cancellation after receipt.
          const buffered = await response.arrayBuffer();
          received.resolve();
          await release.promise;
          return new Response(buffered, { status: response.status, headers: response.headers });
        }
        return response;
      } });
    try {
      const required = await untilState(delayed, (state) => state.mfaStatus === 'required', 'The second sign-in must require verification.');
      const operation = new AbortController();
      const result = required.verifySignInAuthenticator(factorId, fixtureCode(), operation.signal).then(() => true, () => false);
      await Promise.race([received.promise, result.then(() => { throw new CheckFailure('The local challenge should reach GoTrue.'); })]);
      operation.abort();
      await required.signOut();
      check(!await result && !stalled.shared.has(storageKey), 'Sign-out should finish before a delayed challenge returns.');
      release.resolve();
      await sleep(100);
      check(!sentVerify && !stalled.shared.has(storageKey) && !delayed.render().queryViewer,
        'The retired challenge must never verify a code or reopen the reader.');
    } finally {
      release.resolve();
      delayed.dispose();
    }
    // Exercise verified removal separately from discarding an unfinished
    // setup. The capture fixture can count the two security notices.
    const removal = createDevice();
    const signedIn = await removal.client.auth.signInWithPassword(user);
    check(!signedIn.error && signedIn.data.user?.id === original.user.id,
      'The original reader should be able to sign back in before removing a method.');
    const account = mountProvider({ ...removal, storageKey, href: base + '/security/mfa', makeSdk, env });
    try {
      const locked = await untilState(account, (state) => state.mfaStatus === 'required',
        'The active method must still be required after signing out during a challenge.');
      await sleep(30_200 - Date.now() % 30_000);
      await locked.verifySignInAuthenticator(factorId, fixtureCode(), new AbortController().signal);
      const verified = await untilState(account, (state) => state.mfaStatus === 'ready' && state.queryViewer === original.user.id,
        'The original verified sign-in must be active before removing the authenticator.');
      await verified.authenticatorSettings.remove(factorId);
      check((await verified.authenticatorSettings.list()).length === 0,
        'The verified factor should be gone after removing it in settings.');
      await verified.signOut();
    } finally {
      account.dispose();
    }
    process.stdout.write('Passed local GoTrue TOTP setup, discard, verification, sign-in, session renewal, delayed challenge sign-out and verified removal.\n');
    return;
  }

  if (process.env.MINTEA_LOCAL_AUTH_EMAIL_CHANGE === '1') {
    await verifyEmailChange(true);
    await verifyEmailChange(false);
    process.stdout.write('Passed local GoTrue secure email change in both confirmation orders and same-account sign-in and session continuity.\n');
    return;
  }

  if (process.env.MINTEA_LOCAL_AUTH_CONFIRM_RESEND === '1') {
    await verifyConfirmationResend();
    return;
  }

  if (process.env.MINTEA_LOCAL_AUTH_LOST_RESPONSE === '1') {
    await verifyLostResponse();
    return;
  }

  if (process.env.MINTEA_LOCAL_AUTH_THROTTLE === '1') {
    await verifyThrottledEmail();
    return;
  }

  const first = fixtureUser();
  const second = fixtureUser();
  let watchRecovery = false;
  let firstVisible;
  const primary = createDevice(new Map(), (shared) => {
    if (watchRecovery) firstVisible ??= new Map(shared);
  });
  const independent = createDevice();
  const firstId = await seed(primary, first);
  const secondId = await seed(independent, second);
  let browser = mountProvider({ ...primary, storageKey, href: `${base}/settings`, makeSdk, env });
  let recovered;
  try {
    const signedIn = await untilState(browser, (state) => state.queryViewer === firstId, 'The provider should restore the first session.');
    await signedIn.signOut();
    const welcome = await untilState(browser, (state) => !state.session, 'Signing out should allow a new login.');
    await welcome.signIn(first.email, first.password);
    const firstView = await untilState(browser, (state) => state.queryViewer === firstId, 'The provider should sign in with a password.');
    const allowed = await firstView.client.from('local_auth_reader').select('id');
    check(allowed.data?.[0]?.id === firstId, 'The scoped data request should use the current reader.');

    // Another installation of this same account has its own refresh token.
    // Retiring it must keep this browser, tabs sharing it and unrelated users.
    const lostDevice = createDevice();
    const lostLogin = await lostDevice.client.auth.signInWithPassword(first);
    check(!lostLogin.error && lostLogin.data.session?.user.id === firstId, 'The other device should have its own sign-in.');
    const current = firstView.session;
    check(current && current.refresh_token !== lostLogin.data.session.refresh_token, 'The two device sessions must be independent.');
    await firstView.signOutOtherSessions();
    const revoked = await lostDevice.client.auth.refreshSession();
    check(revoked.error && !revoked.data.session, 'Signing out other devices must retire the other device’s refresh token.');
    const renewed = await primary.client.auth.refreshSession();
    check(!renewed.error && renewed.data.session?.user.id === firstId, 'The initiating device must be able to renew.');
    const active = await untilState(browser, (state) => state.queryViewer === firstId &&
      state.session?.access_token === renewed.data.session.access_token, 'The initiating session should remain active after renewal.');
    const anotherTab = createDevice(primary.shared);
    const shared = await anotherTab.client.auth.getSession();
    check(shared.data.session?.refresh_token === renewed.data.session.refresh_token, 'A shared browser tab should retain the same sign-in.');
    const { error: switchError } = await anotherTab.client.auth.signInWithPassword(second);
    check(!switchError, 'The second tab should sign in as the other fixture user.');
    const before = readerRequests;
    const previous = await active.client.from('local_auth_reader').select('id');
    check(previous.error && readerRequests === before, 'A stale data request should stop before reaching GoTrue.');

    // A password submission from the previous tab must never replace the
    // new reader. Only that reader may leave the current browser session.
    const saved = primary.shared.get(storageKey);
    let staleRejected = false;
    try { await active.signIn(first.email, first.password); } catch { staleRejected = true; }
    check(saved && staleRejected && primary.shared.get(storageKey) === saved,
      'The previous reader must not replace a different stored session.');
    browser.dispose();
    browser = mountProvider({ ...primary, storageKey, href: `${base}/settings`, makeSdk, env });
    const switched = await untilState(browser, (state) => state.queryViewer === secondId, 'A reload should restore the new reader.');
    await switched.signOut();
    const left = await untilState(browser, (state) => !state.session, 'The new reader should be able to sign out.');
    await left.signIn(first.email, first.password);
    const settings = await untilState(browser, (state) => state.queryViewer === firstId, 'The original reader should return after signing in.');
    let wrongEmailRejected = false;
    try { await settings.requestPasswordReset(second.email); } catch { wrongEmailRejected = true; }
    check(wrongEmailRejected, 'Signed-in Settings should reject a reset request for another email.');
    const requestsBefore = resetRequests;
    const exchangesBefore = codeExchanges;
    await settings.requestPasswordReset(first.email);
    check(resetRequests === requestsBefore + 1, 'The isolated reset must use the guarded fixture transport.');
    const callback = await verifyEmail(await captureEmail());
    check(authFlow.webAuthCode(callback.href) && authFlow.readAuthReturn(callback.href).attempt?.startsWith(authFlow.SIGNED_IN_RESET_PREFIX),
      'The real GoTrue return should preserve the provider’s signed-in reset attempt.');
    browser.dispose();

    watchRecovery = true;
    recovered = mountProvider({ ...primary, storageKey, href: callback.href, makeSdk, env });
    const reset = await untilState(recovered, (state) => state.isRecoveringPassword && state.mfaStatus === 'ready',
      'The provider should enter recovery after exchanging the real code.');
    check(codeExchanges === exchangesBefore + 1, 'The isolated code exchange must use the guarded fixture transport.');
    check(!recovered.location.searchParams.has('code') && !reset.queryViewer, 'Recovery should scrub the code and keep financial data hidden.');
    watchRecovery = false;
    // An opening tab can read the new credential before the initiating tab
    // has finished rendering. Use the first synchronous storage snapshot.
    check(firstVisible && authSession.storedAccessToken(firstVisible.get(storageKey)) === reset.session?.access_token,
      'The second browser must see the original recovery credential.');
    const peer = mountProvider({ ...createDevice(firstVisible), storageKey, href: `${base}/dashboard`, makeSdk, env });
    try {
      const gated = await untilState(peer, (state) => !state.isLoading, 'The second browser should finish loading.');
      check(gated.isRecoveringPassword && !gated.queryViewer, 'The first visible credential should already require password recovery.');
      const reads = readerRequests;
      const hidden = await gated.client.from('local_auth_reader').select('id');
      check(hidden.error && readerRequests === reads, 'The second browser must block financial requests before they reach the network.');
    } finally {
      peer.dispose();
    }
    const blocked = await reset.client.from('local_auth_reader').select('id');
    check(blocked.error, 'Financial requests should be blocked until recovery completes.');
    const replacementPassword = password();
    await reset.updatePassword(replacementPassword);
    const final = await untilState(recovered, (state) => state.queryViewer === firstId, 'Saving the password should finish recovery.');
    await final.signOut();
    const cleared = await untilState(recovered, (state) => !state.session, 'After reset the user should be able to sign out.');
    await cleared.signIn(first.email, replacementPassword);
    const resetComplete = await untilState(recovered, (state) => state.queryViewer === firstId, 'The new password should sign in normally.');
    const previousSession = (await primary.client.auth.getSession()).data.session;
    check(previousSession?.refresh_token, 'The original device should have a refresh token.');
    logoutResponse = undefined;
    await resetComplete.signOut();
    const exited = await untilState(recovered, (state) => !state.session, 'Online sign-out should clear the original reader.');
    check(!primary.shared.has(storageKey), 'Online sign-out should clear the stored credential.');
    check(logoutResponse && (await logoutResponse).ok, 'GoTrue should accept the original device’s revocation request.');
    // Probe GoTrue directly. The app's empty-storage guard would reject even a
    // successful refresh if a departed user tried to save it into a fresh tab.
    const probe = makeSdk(base, anonKey, { auth: {
      autoRefreshToken: false, detectSessionInUrl: false, persistSession: false,
    } });
    const retired = await probe.auth.refreshSession({ refresh_token: previousSession.refresh_token });
    check(retired.error?.status === 400 && !retired.data.session &&
      ['refresh_token_not_found', 'refresh_token_already_used'].includes(retired.error.code),
      'GoTrue should reject the original refresh token as revoked.');
    await exited.signIn(first.email, replacementPassword);
    const returning = await untilState(recovered, (state) => state.queryViewer === firstId, 'The reader should be able to sign back in.');
    recovered.setOffline();
    await returning.signOut();
    const signedOut = await untilState(recovered, (state) => !state.session, 'Offline sign-out should clear the provider session.');
    check(!primary.shared.has(storageKey) && !primary.shared.has(`${storageKey}-code-verifier`) && !signedOut.queryViewer,
      'Offline sign-out should clear credentials and the PKCE verifier.');
    const otherSession = await independent.client.auth.refreshSession();
    check(!otherSession.error && otherSession.data.session?.user.id === secondId, 'The independent device should still refresh.');
    await verifyRecoverySwitch(independent, second, secondId, { email: first.email, password: replacementPassword }, firstId);
    await verifyOverlappingMail();
    process.stdout.write('Passed local GoTrue password sign-in, session isolation, signed-in PKCE recovery with a second browser at first write, a concurrent account switch, other-device sign-out, current session renewal, online revocation and offline sign-out.\n');
  } finally {
    browser.dispose();
    recovered?.dispose();
  }
}

const { warn, error: logError } = console;
console.warn = console.error = () => {};
try {
  if (process.argv.includes('--check-harness-bindings')) await checkHarnessBindings();
  else await run();
} catch (error) {
  // Authentication SDK errors and URLs can contain credentials. Only render
  // assertion descriptions constructed in this file.
  process.stderr.write((error instanceof CheckFailure ? error.message : 'The isolated authentication check failed.') + '\n');
  process.exitCode = 1;
} finally {
  console.warn = warn;
  console.error = logError;
}
