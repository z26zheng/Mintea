import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import * as flow from '../apps/mintea/lib/authFlow.ts';
import * as boundaries from '../apps/mintea/lib/authSession.ts';
import * as assurance from '../apps/mintea/lib/assuranceState.ts';

const knownSession = (id) => ({ user: { id }, access_token: `header.${Buffer.from(JSON.stringify({ sub: id, session_id: `${id}-session` })).toString('base64url')}.signature` });
const source = new URL('../apps/mintea/lib/auth.tsx', import.meta.url);
const compiled = ts.transpileModule(readFileSync(source, 'utf8'), {
  fileName: source.pathname, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
}).outputText;

function webProvider(path, first, callback) {
  const key = 'sb-project-auth-token';
  const items = new Map([[key, JSON.stringify(first)]]);
  const listeners = new Map();
  const slots = [];
  const calls = [];
  const browser = {
    location: { href: `https://example.test${path}`, pathname: path.split('?')[0] },
    history: { replaceState(_state, _title, url) { browser.location.href = `https://example.test${url}`; } },
    addEventListener(name, listener) { listeners.set(name, listener); },
    removeEventListener(name) { listeners.delete(name); },
  };
  let index = 0;
  let effects = [];
  let authEvent;
  let offline = false;
  function store(next) { if (next) items.set(key, JSON.stringify(next)); else items.delete(key); }
  const client = { auth: {
    onAuthStateChange(listener) { authEvent = listener; return { data: { subscription: { unsubscribe() {} } } }; },
    initialize: async () => ({}),
    getSession: async () => ({ data: { session: JSON.parse(items.get(key) ?? 'null') } }),
    exchangeCodeForSession: async (code) => {
      calls.push([code, browser.location.href]);
      if (!callback) return { error: { message: 'Expired' }, data: { session: null } };
      store(callback);
      authEvent('PASSWORD_RECOVERY', callback);
      return { error: null, data: { session: callback } };
    },
    signOut: async () => assert.fail('offline sign-out should not contact the server'),
    mfa: { getAuthenticatorAssuranceLevel: async () => ({}) },
  } };
  function memo(create, deps) {
    const slot = index++;
    if (!slots[slot] || !deps.every((value, i) => Object.is(value, slots[slot].deps[i]))) slots[slot] = { deps, value: create() };
    return slots[slot].value;
  }
  const modules = {
    react: {
      createContext: () => ({ Provider: 'Provider' }), useMemo: memo, useCallback: (fn, deps) => memo(() => fn, deps),
      useRef: (current) => slots[index++] ??= { current },
      useState(initial) {
        const slot = index++;
        if (!(slot in slots)) slots[slot] = typeof initial === 'function' ? initial() : initial;
        return [slots[slot], (next) => { slots[slot] = typeof next === 'function' ? next(slots[slot]) : next; }];
      },
      useEffect(effect, deps) { memo(() => { effects.push(effect); }, deps); },
    },
    'react/jsx-runtime': { jsx: (_type, props) => props.value },
    'react-native': { Platform: { OS: 'web' } },
    '@tanstack/react-query': { onlineManager: { isOnline: () => !offline } },
    'expo-constants': { default: { expoConfig: {} } }, 'expo-linking': {}, 'expo-crypto': {},
    '@mintea/core': { readMfaStatus: async () => 'ready' },
    './authFlow': flow, './authSession': boundaries, './assuranceState': assurance,
    './nativeAuth': { createNativeLinkQueue: () => () => {} }, './homeShortcuts': {},
    './pushEnrollment': { revokeNativePushForSignOut: async () => {} },
    './sessionStorage': { sessionStorage: {
      getItem: async (item) => items.get(item) ?? null,
      setItem: async (item, value) => { items.set(item, value); },
      removeItem: async (item) => { items.delete(item); },
    } },
    './supabase': { authSessionKey: key, sessionDataClient: (_client, accessToken) => ({ accessToken }) },
  };
  const exports = {};
  new Function('require', 'exports', 'window', compiled)((specifier) => {
    assert.ok(Object.hasOwn(modules, specifier), specifier);
    return modules[specifier];
  }, exports, browser);
  return {
    calls, items, key, store,
    signIn(next) { store(next); authEvent('SIGNED_IN', next); },
    disconnect() { offline = true; },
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

test('browser recovery removes the code before exchange and keeps financial requests blocked', async () => {
  const first = knownSession('first');
  const returned = knownSession('return');
  const view = webProvider('/reset-password?flow=recovery&code=fixture-code', first, returned);
  assert.equal(view.render().isLoading, true);
  await tick();
  const auth = view.render();
  assert.deepEqual(view.calls, [['fixture-code', 'https://example.test/reset-password?flow=recovery']]);
  assert.equal(auth.session.user.id, 'return');
  assert.equal(auth.isRecoveringPassword, true);
  assert.equal(auth.queryViewer, null);
  await assert.rejects(auth.client.accessToken(), /session changed/);
});

test('the provider retires an old data client and can clear current credentials offline', async () => {
  const first = knownSession('first');
  const next = knownSession('next');
  const view = webProvider('/dashboard', first);
  view.render();
  await tick();
  const prior = view.render();
  assert.equal(await prior.client.accessToken(), first.access_token);
  view.store(next);
  await assert.rejects(prior.client.accessToken(), /session changed/);
  view.signIn(next);
  const current = view.render();
  assert.equal(await current.client.accessToken(), next.access_token);
  view.disconnect();
  await current.signOut();
  assert.equal(view.render().session, null);
  assert.equal(view.items.has(view.key), false);
  await assert.rejects(current.client.accessToken(), /session changed/);
});
