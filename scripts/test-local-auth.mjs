/**
 * Opt-in auth integration check using the real Supabase client and Mintea
 * provider. See CONTRIBUTING.md for the isolated fixture contract.
 */
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { createClient } from '@supabase/supabase-js';
import ts from 'typescript';

import * as authFlow from '../apps/mintea/lib/authFlow.ts';
import * as authSession from '../apps/mintea/lib/authSession.ts';
import * as assurance from '../apps/mintea/lib/assuranceState.ts';
import * as nativeAuth from '../apps/mintea/lib/nativeAuth.ts';
import { readMfaStatus } from '../packages/core/src/domain/mfa.ts';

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
  const source = new URL(`../apps/mintea/lib/${file}`, import.meta.url);
  return ts.transpileModule(readFileSync(source, 'utf8'), {
    fileName: source.pathname,
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  }).outputText;
}

function loadModule(code, dependencies, browser, env) {
  const exports = {};
  new Function('require', 'exports', 'window', 'process', code)((name) => {
    check(Object.hasOwn(dependencies, name), 'The local provider harness needs an updated module binding.');
    return dependencies[name];
  }, exports, browser, { env });
  return exports;
}

// Keep the provider logic real while rendering hooks locally without a DOM,
// browser automation, Expo runtime, or additional React test dependencies.
function mountProvider({ client, storage, storageKey, href, makeSdk, env }) {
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
  const core = { getDeviceTimeZone: () => 'UTC', readMfaStatus, createMinteaClient: () => client };
  const reactNative = { Platform: { OS: 'web' } };
  const sessionStorage = { sessionStorage: storage };
  const supabase = loadModule(compileLib('supabase.ts'), {
    'react-native-url-polyfill/auto': {},
    'react-native': reactNative,
    'expo-crypto': {},
    '@supabase/supabase-js': { createClient: makeSdk },
    '@mintea/core': core,
    './sessionStorage': sessionStorage,
    './nativeAuth': nativeAuth,
  }, browser, env);
  check(supabase.authSessionKey === storageKey, 'The fixture must use the same storage key as Mintea.');
  const { AuthProvider } = loadModule(compileLib('auth.tsx'), {
    react: hooks,
    'react/jsx-runtime': { jsx: (_type, props) => props.value },
    'react-native': reactNative,
    '@tanstack/react-query': { onlineManager: { isOnline: () => !offline } },
    'expo-constants': { default: { expoConfig: {} } },
    'expo-linking': {},
    'expo-crypto': {},
    'expo-web-browser': {},
    '@mintea/core': core,
    './sessionStorage': sessionStorage,
    './supabase': supabase,
    './authSession': authSession,
    './authFlow': authFlow,
    './assuranceState': assurance,
    './nativeAuth': nativeAuth,
    './homeShortcuts': {},
    './pushEnrollment': { revokeNativePushForSignOut: async () => {} },
  }, browser, env);
  return {
    location,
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
    return fetch(input, { ...init, redirect: 'manual', signal: init?.signal ?? AbortSignal.timeout(8000) });
  }

  const makeSdk = (url, key, options = {}) => createClient(url, key, {
    ...options, global: { ...options.global, fetch: localFetch },
  });

  function createDevice(shared = new Map()) {
    const storage = {
      getItem: async (name) => shared.get(name) ?? null,
      setItem: async (name, value) => { shared.set(name, value); },
      removeItem: async (name) => { shared.delete(name); },
    };
    return {
      storage,
      shared,
      client: makeSdk(base, anonKey, { auth: {
        storage, storageKey, flowType: 'pkce', detectSessionInUrl: false, autoRefreshToken: false,
      } }),
    };
  }

  function fixtureUser() {
    return { email: `${randomBytes(12).toString('hex')}@example.test`, password: password() };
  }

  function password() {
    return `Local-Test-${randomBytes(20).toString('base64url')}`;
  }

  async function seed(device, user) {
    const { data, error } = await device.client.auth.signUp(user);
    check(!error && data.session, 'GoTrue should allow local fixture signup with email autoconfirm.');
    return data.session.user.id;
  }

  async function consumeEmail() {
    for (let index = 0; index < 25; index++) {
      const response = await localFetch(mail);
      if (response.ok) {
        const { link } = await response.json();
        const verification = loopback(link);
        check(verification.origin === base && ['/verify', '/auth/v1/verify'].includes(verification.pathname),
          'The captured email must contain a verification URL on the isolated GoTrue origin.');
        const result = await localFetch(verification);
        check(result.status >= 300 && result.status < 400, 'GoTrue should verify the emailed link.');
        const redirect = loopback(result.headers.get('Location'));
        check(redirect.origin === base, 'GoTrue should return to the isolated origin.');
        return redirect;
      }
      await sleep(100);
    }
    throw new CheckFailure('The isolated SMTP capture did not return a verification email.');
  }

  const first = fixtureUser();
  const second = fixtureUser();
  const primary = createDevice();
  const independent = createDevice();
  const firstId = await seed(primary, first);
  const secondId = await seed(independent, second);
  const browser = mountProvider({ ...primary, storageKey, href: `${base}/settings`, makeSdk, env });
  let recovered;
  try {
    const signedIn = await untilState(browser, (state) => state.queryViewer === firstId, 'The provider should restore the first session.');
    await signedIn.signIn(first.email, first.password);
    const firstView = await untilState(browser, (state) => state.queryViewer === firstId, 'The provider should sign in with a password.');
    const allowed = await firstView.client.from('local_auth_reader').select('id');
    check(allowed.data?.[0]?.id === firstId, 'The scoped data request should use the current reader.');

    const anotherTab = createDevice(primary.shared);
    const { error: switchError } = await anotherTab.client.auth.signInWithPassword(second);
    check(!switchError, 'The second tab should sign in as the other fixture user.');
    const before = readerRequests;
    const previous = await firstView.client.from('local_auth_reader').select('id');
    check(previous.error && readerRequests === before, 'A stale data request should stop before reaching GoTrue.');

    await firstView.signIn(first.email, first.password);
    const settings = await untilState(browser, (state) => state.queryViewer === firstId, 'The original reader should return after signing in.');
    let wrongEmailRejected = false;
    try { await settings.requestPasswordReset(second.email); } catch { wrongEmailRejected = true; }
    check(wrongEmailRejected, 'Signed-in Settings should reject a reset request for another email.');
    await settings.requestPasswordReset(first.email);
    const callback = await consumeEmail();
    check(authFlow.webAuthCode(callback.href) && authFlow.readAuthReturn(callback.href).attempt?.startsWith(authFlow.SIGNED_IN_RESET_PREFIX),
      'The real GoTrue return should preserve the provider’s signed-in reset attempt.');
    browser.dispose();

    recovered = mountProvider({ ...primary, storageKey, href: callback.href, makeSdk, env });
    const reset = await untilState(recovered, (state) => state.isRecoveringPassword && state.mfaStatus === 'ready',
      'The provider should enter recovery after exchanging the real code.');
    check(!recovered.location.searchParams.has('code') && !reset.queryViewer, 'Recovery should scrub the code and keep financial data hidden.');
    const blocked = await reset.client.from('local_auth_reader').select('id');
    check(blocked.error, 'Financial requests should be blocked until recovery completes.');
    const replacementPassword = password();
    await reset.updatePassword(replacementPassword);
    const final = await untilState(recovered, (state) => state.queryViewer === firstId, 'Saving the password should finish recovery.');
    await final.signIn(first.email, replacementPassword);
    const resetComplete = await untilState(recovered, (state) => state.queryViewer === firstId, 'The new password should sign in normally.');
    recovered.setOffline();
    await resetComplete.signOut();
    const signedOut = await untilState(recovered, (state) => !state.session, 'Offline sign-out should clear the provider session.');
    check(!primary.shared.has(storageKey) && !primary.shared.has(`${storageKey}-code-verifier`) && !signedOut.queryViewer,
      'Offline sign-out should clear credentials and the PKCE verifier.');
    const otherSession = await independent.client.auth.refreshSession();
    check(!otherSession.error && otherSession.data.session?.user.id === secondId, 'The independent device should still refresh.');
    process.stdout.write('Passed local GoTrue password sign-in, session isolation, signed-in PKCE recovery, and offline sign-out.\n');
  } finally {
    browser.dispose();
    recovered?.dispose();
  }
}

const { warn, error: logError } = console;
console.warn = console.error = () => {};
try {
  await run();
} catch (error) {
  // Authentication SDK errors and URLs can contain credentials. Only render
  // assertion descriptions constructed in this file.
  process.stderr.write((error instanceof CheckFailure ? error.message : 'The isolated authentication check failed.') + '\n');
  process.exitCode = 1;
} finally {
  console.warn = warn;
  console.error = logError;
}
