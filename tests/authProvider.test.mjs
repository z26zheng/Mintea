import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { AuthClient } from '@supabase/supabase-js';
import ts from 'typescript';
import { parseAuthLink } from '../packages/core/src/domain/authLink.ts';
import * as authFlow from '../apps/mintea/lib/authFlow.ts';
import * as authSession from '../apps/mintea/lib/authSession.ts';
import * as sessionState from '../apps/mintea/lib/sessionState.ts';
import { createWebAuthStorage } from '../apps/mintea/lib/webAuthStorage.ts';

// Load the real provider with native services replaced by in-process fixtures.
const { outputText } = ts.transpileModule(readFileSync(new URL('../apps/mintea/lib/auth.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
});
const loadProvider = new Function('require', 'exports', 'process', 'globalThis', 'window', outputText);

const authSessionKey = 'fixture-auth-token';

function mount(send, { platform = 'ios', values = new Map(), launch = () => Promise.resolve(null), refresh, registration,
  beforeSessionRead, beforeSignOut, nativeExitWarning } = {}) {
  const hooks = [];
  const effects = [];
  let cursor = 0;
  function useSlot(initialize) {
    const index = cursor++;
    if (!(index in hooks)) hooks[index] = initialize();
    return index;
  }
  const react = {
    createContext: () => ({ Provider: 'provider' }),
    useState(initial) {
      const index = useSlot(() => typeof initial === 'function' ? initial() : initial);
      return [hooks[index], (update) => {
        hooks[index] = typeof update === 'function' ? update(hooks[index]) : update;
      }];
    },
    useRef: (current) => hooks[useSlot(() => ({ current }))],
    useMemo(create, deps) {
      const index = useSlot(() => ({ value: create(), deps }));
      if (deps.some((dep, indexOfDep) => !Object.is(dep, hooks[index].deps[indexOfDep]))) {
        hooks[index] = { value: create(), deps };
      }
      return hooks[index].value;
    },
    useCallback: (callback) => callback,
    useEffect: (effect) => useSlot(() => effects.push(effect)),
  };

  let onLink;
  let onAuthEvent;
  const handlers = new Map();
  const localStorage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  };
  const tabValues = new Map();
  const tabStorage = {
    getItem: (key) => tabValues.get(key) ?? null,
    setItem: (key, value) => tabValues.set(key, value),
    removeItem: (key) => tabValues.delete(key),
  };
  const storage = createWebAuthStorage(() => localStorage, async (write) => write());
  if (beforeSignOut) {
    const remove = storage.removeIfCurrent;
    storage.removeIfCurrent = async (...args) => { await beforeSignOut(); return remove(...args); };
  }
  let inspectRemoval = () => Promise.resolve(!values.has(authSessionKey));
  storage.confirmedAbsent = (key) => inspectRemoval(key);
  const browser = {
    location: { origin: 'https://fixture.invalid' },
    localStorage,
    sessionStorage: tabStorage,
    addEventListener: (event, handler) => handlers.set(event, handler),
    removeEventListener: (event) => handlers.delete(event),
  };
  const recoveryReturns = new Map();
  const replies = new Map();
  const requests = [];
  const renewals = [];
  const saved = () => JSON.parse(localStorage.getItem(authSessionKey));
  function save(next, recovering = false) {
    if (next) localStorage.setItem(authSessionKey, JSON.stringify({
      ...next, ...(recovering ? { mintea_password_recovery: true } : {}),
    }));
    else localStorage.removeItem(authSessionKey);
  }
  async function emit(event, next, recovering = event === 'PASSWORD_RECOVERY') {
    save(next, recovering);
    await onAuthEvent(event, next);
  }
  const client = { auth: {
    signUp: registration?.signUp,
    onAuthStateChange(callback) {
      onAuthEvent = callback;
      return { data: { subscription: { unsubscribe() {} } } };
    },
    async getSession() {
      if (beforeSessionRead) await beforeSessionRead();
      return { data: { session: saved() }, error: null };
    },
    async setSession({ access_token }) {
      assert.ok(replies.has(access_token));
      const reply = await replies.get(access_token);
      if (!reply.error) {
        const recovering = recoveryReturns.get(access_token);
        if (reply.initial) await emit('INITIAL_SESSION', reply.session, recovering);
        await emit(reply.event, reply.session, recovering);
      }
      return { error: reply.error ?? null, data: { session: reply.session ?? null } };
    },
    updateUser() {
      assert.fail('Recovery password writes must use the verified credential');
    },
  } };
  const modules = {
    react,
    'react/jsx-runtime': { jsx: (_component, props) => props.value },
    'expo-constants': { expoConfig: { scheme: 'mintea' } },
    'expo-linking': {
      getInitialURL: launch,
      addEventListener(_event, callback) { onLink = callback; return { remove() {} }; },
    },
    'react-native': { Platform: { OS: platform } },
    '@supabase/supabase-js': { AuthClient },
    '@mintea/core': { parseAuthLink, getDeviceTimeZone: () => 'UTC' },
    './supabase': { supabase: null, sessionDataClient: (_client, readToken) => ({ readToken }) },
    './sessionStorage': {
      authSessionKey,
      sessionStorage: storage,
      nativeExitWarning: platform === 'web' ? null : nativeExitWarning ??
        { ready: Promise.resolve(), matches: () => false, switching: () => false, clear: async () => {}, mark: async () => {} },
      sdkSessionStorage: {
        withRegistration: registration?.withRegistration,
        async withTokenReturn(token, _refresh, install, { recovering }) {
          recoveryReturns.set(token, recovering);
          try { return await install(); }
          finally { recoveryReturns.delete(token); }
        },
      },
    },
    './authFlow': authFlow,
    './authSession': authSession,
    './commitSessionExit': { commitSessionExit: (commit) => commit() },
    './sessionState': { ...sessionState, interruptedExit: (key, login) => !!login && tabStorage.getItem(key + '-interrupted-exit') === login },
  };
  const exports = {};
  loadProvider((name) => {
    assert.ok(name in modules, `Missing fixture for ${name}`);
    return modules[name];
  }, exports, { env: { EXPO_PUBLIC_SUPABASE_URL: 'https://fixture.invalid', EXPO_PUBLIC_SUPABASE_ANON_KEY: 'anonymous-fixture' } }, {
    fetch: async (url, options) => {
      if (new URL(url).searchParams.get('grant_type') === 'refresh_token') {
        renewals.push({ url, options });
        return refresh ? refresh(options) : assert.fail('Unexpected recovery refresh');
      }
      requests.push({ url, options });
      return send ? send() : Response.json({ id: saved().user.id });
    },
  }, platform === 'web' ? browser : undefined);
  function state() {
    cursor = 0;
    return exports.AuthProvider({ client, children: null });
  }
  state();
  effects.forEach((effect) => effect());
  return {
    state,
    emit,
    requests,
    renewals,
    saved,
    interruptExit: (login) => tabStorage.setItem(authSessionKey + '-interrupted-exit', login),
    interruptSibling(login, status = 'switch-account') {
      const marker = authSession.browserExitWarning(browser, authSessionKey, login);
      marker.mark(status);
      return { notify: () => handlers.get('storage')({ key: marker.key }), read: marker.read };
    },
    save,
    blockCompletion: () => { storage.setIfCurrent = async () => { throw new Error('Locked'); }; },
    inspectRemoval: (inspect) => { inspectRemoval = inspect; },
    storageChanged: () => handlers.get('storage')({ key: authSessionKey }),
    restore: () => onAuthEvent('INITIAL_SESSION', saved()),
    persistedRecovery: () => authSession.storedPasswordRecovery(localStorage.getItem(authSessionKey)),
    notify: (event, next) => onAuthEvent(event, next),
    openLink(incoming, reply, type = 'recovery') {
      replies.set(incoming.access_token, reply);
      const fragment = new URLSearchParams({ access_token: incoming.access_token, refresh_token: incoming.refresh_token, type });
      const url = `mintea:///#${fragment}`;
      onLink({ url });
      return url;
    },
  };
}

function session(userId, sessionId = userId, generation = 'initial') {
  const claims = Buffer.from(JSON.stringify({ sub: userId, session_id: sessionId })).toString('base64url');
  return { user: { id: userId }, access_token: `fixture.${claims}.${generation}`, refresh_token: `${generation}-refresh` };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

test('registration keeps its original form and auth scope through an intervening login and logout', async () => {
  const reply = Promise.withResolvers();
  let validate;
  const app = mount(undefined, { platform: 'web', registration: {
    withRegistration(current, signUp) {
      validate = current;
      assert.ok(current());
      return signUp();
    },
    signUp({ email, options }) {
      assert.equal(email, 'fixture@example.invalid');
      assert.equal(options.emailRedirectTo, 'https://fixture.invalid/');
      return reply.promise;
    },
  } });
  await app.restore();
  let onForm = true;
  const request = app.state().signUp(' Fixture@example.invalid ', 'fixture', () => onForm);
  assert.ok(validate());
  onForm = false;
  assert.equal(validate(), false);
  onForm = true;
  await app.emit('SIGNED_IN', session('other'));
  assert.equal(validate(), false);
  await app.emit('SIGNED_OUT', null);
  assert.equal(validate(), false);
  reply.resolve({ data: { session: null }, error: null });
  assert.deepEqual(await request, { status: 'confirmation-required' });
  assert.equal(app.state().session, null);
});

test('a delayed native SIGNED_OUT cannot retire the replacement login that survived SDK cleanup', async () => {
  const app = mount();
  await app.emit('SIGNED_IN', session('previous'));
  const next = session('next');
  await app.emit('SIGNED_IN', next);
  const reader = app.state().client;
  await app.notify('SIGNED_OUT', null);
  assert.equal(app.state().session, next);
  assert.equal(await reader.readToken(), next.access_token);
  await app.emit('SIGNED_OUT', null);
  assert.equal(app.state().session, null);
});

test('a replacement wins while checking a native exit and a storage error cannot confirm it', async () => {
  const app = mount();
  await app.emit('SIGNED_IN', session('first'));
  const inspected = Promise.withResolvers();
  app.inspectRemoval(() => inspected.promise);
  const previous = app.notify('SIGNED_OUT', null);
  const next = session('next');
  await app.emit('SIGNED_IN', next);
  inspected.resolve(true);
  await previous;
  assert.equal(app.state().session, next);
  app.inspectRemoval(async () => { throw new Error('Phone locked'); });
  await app.notify('SIGNED_OUT', null);
  assert.equal(app.state().session, next);
});

test('a slow launch and a duplicate Android callback keep the previous account hidden during recovery', async () => {
  const launch = Promise.withResolvers();
  const reply = Promise.withResolvers();
  const app = mount(undefined, { platform: 'android', launch: () => launch.promise });
  await app.emit('INITIAL_SESSION', session('previous'));
  assert.equal(app.state().isLoading, true);
  const next = session('next');
  launch.resolve(app.openLink(next, reply.promise));
  await settle();
  assert.equal(app.state().isLoading, true);
  reply.resolve({ session: next, event: 'SIGNED_IN' });
  await settle();
  assert.equal(app.state().isLoading, false);
  assert.equal(app.state().isRecoveringPassword, true);
  assert.equal(app.state().session, next);
});

test('a stalled launch intent cannot replace a later sign-in when the OS finally replies', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const launch = Promise.withResolvers();
  const app = mount(undefined, { launch: () => launch.promise });
  await app.emit('INITIAL_SESSION', null);
  t.mock.timers.tick(4_001);
  await settle();
  assert.equal(app.state().isLoading, false);
  await app.emit('SIGNED_IN', session('current'));
  launch.resolve('mintea:///reset-password?error=otp_expired');
  await settle();
  assert.equal(app.state().linkError, null);
  assert.equal(app.state().session.user.id, 'current');
});

test('a rejected launch URL lookup shows help without trapping a signed-out reader on a spinner', async () => {
  const app = mount(undefined, { launch: async () => { throw new Error('OS lookup unavailable'); } });
  await app.emit('INITIAL_SESSION', null);
  await settle();
  assert.equal(app.state().isLoading, false);
  assert.match(app.state().linkError, /opening it again/);
});

test('a native recovery token replaces the signed-in account and blocks financial requests', async () => {
  const app = mount();
  const original = session('original');
  const recovery = session('recovery');
  await app.emit('INITIAL_SESSION', original);
  const oldReader = app.state().client;

  app.openLink(recovery, { session: recovery, event: 'SIGNED_IN' });
  await settle();

  let current = app.state();
  assert.equal(current.session, recovery);
  assert.equal(current.isRecoveringPassword, true);
  await assert.rejects(current.client.readToken(), /session changed/i);
  await assert.rejects(oldReader.readToken(), /session changed/i);

  await app.notify('TOKEN_REFRESHED', original);
  assert.equal(app.state().session, recovery);

  const next = session('next');
  app.openLink(next, { session: next, event: 'SIGNED_IN' }, 'signup');
  await settle();

  current = app.state();
  assert.equal(current.session, next);
  assert.equal(current.isRecoveringPassword, false);
  assert.equal(await current.client.readToken(), next.access_token);
});

test('a refreshed native recovery return follows the committed access token', async () => {
  const app = mount();
  const incoming = session('recovery');
  const refreshed = session('recovery', 'recovery', 'refreshed');
  await app.emit('INITIAL_SESSION', session('original'));

  app.openLink(incoming, { session: refreshed, event: 'TOKEN_REFRESHED' });
  await settle();

  assert.equal(app.state().session, refreshed);
  assert.equal(app.state().isRecoveringPassword, true);
  await assert.rejects(app.state().client.readToken(), /session changed/i);

  await app.state().updatePassword('fixture password');
  assert.equal(app.state().isRecoveringPassword, false);
  assert.equal(await app.state().client.readToken(), refreshed.access_token);
});

test('a startup session read preserves a committed native recovery return', async () => {
  const app = mount();
  const recovery = session('recovery');
  app.openLink(recovery, { session: recovery, event: 'SIGNED_IN', initial: true });
  await settle();

  assert.equal(app.state().session, recovery);
  assert.equal(app.state().isRecoveringPassword, true);
  assert.equal(app.state().sessionVersion, 0);
  await assert.rejects(app.state().client.readToken(), /session changed/i);
});

test('a stale recovery reply leaves the newer recovery active', async () => {
  const app = mount();
  const original = session('original');
  const stale = session('stale');
  const newer = session('newer');
  await app.emit('INITIAL_SESSION', original);
  const delayed = Promise.withResolvers();
  app.openLink(stale, delayed.promise);
  assert.equal(app.state().session, original);
  assert.equal(app.state().isRecoveringPassword, false);

  app.openLink(newer, { session: newer, event: 'SIGNED_IN' });
  await settle();
  delayed.resolve({ error: new Error('Your session changed. Try again.') });
  await settle();

  assert.equal(app.state().session, newer);
  assert.equal(app.state().isRecoveringPassword, true);
  assert.equal(app.state().linkError, null);
});

test('a late reset form callback cannot write a password for the new login', async () => {
  const app = mount();
  await app.emit('PASSWORD_RECOVERY', session('recovery'));
  const { updatePassword } = app.state();
  const next = session('next');
  await app.emit('SIGNED_IN', next);

  await assert.rejects(updatePassword('fixture password'), /session changed/i);
  assert.equal(app.requests.length, 0);
  assert.equal(app.state().session, next);
});

test('a password update refuses a replacement already saved on this device', async () => {
  const app = mount();
  const recovery = session('recovery');
  await app.emit('PASSWORD_RECOVERY', recovery);
  app.save(session('recovery', 'different-login'));

  await assert.rejects(app.state().updatePassword('fixture password'), /session changed/i);
  assert.equal(app.requests.length, 0);
  assert.equal(app.state().session, recovery);
  assert.equal(app.state().isRecoveringPassword, true);
});

function datedSession(value, expiryOffset) {
  const expires_at = Math.floor(Date.now() / 1000) + expiryOffset;
  return { ...value, user: { email: 'reader@example.test', ...value.user }, expires_at, expires_in: 3600, token_type: 'bearer' };
}

test('the SDK refreshes an expired reset login and the password request uses its renewed bearer', async () => {
  const recovery = datedSession(session('reader'), -60);
  const renewed = datedSession(session('reader', 'reader', 'renewed'), 3600);
  const app = mount(() => {
    assert.equal(app.persistedRecovery(), true);
    return Response.json({ id: 'reader' });
  }, { refresh: () => Response.json(renewed) });
  await app.emit('PASSWORD_RECOVERY', recovery);
  await app.state().updatePassword('fixture password');

  assert.equal(app.renewals.length, 1);
  assert.deepEqual(JSON.parse(app.renewals[0].options.body), { refresh_token: recovery.refresh_token });
  assert.equal(new Headers(app.requests[0].options.headers).get('Authorization'), `Bearer ${renewed.access_token}`);
  assert.equal(app.state().session.access_token, renewed.access_token);
  assert.equal(app.persistedRecovery(), false);
  assert.equal(await app.state().client.readToken(), renewed.access_token);
});

test('a replacement login with the same email survives a delayed SDK recovery refresh', async () => {
  const started = Promise.withResolvers();
  const response = Promise.withResolvers();
  const app = mount(undefined, { platform: 'web', refresh: () => { started.resolve(); return response.promise; } });
  const recovery = datedSession(session('reader'), -60);
  const replacement = datedSession(session('reader', 'replacement', 'new'), 3600);
  await app.emit('PASSWORD_RECOVERY', recovery);
  const saving = app.state().updatePassword('fixture password');
  await started.promise;
  // Shared storage can change before this tab sees its notification.
  app.save(replacement, true);
  response.resolve(Response.json(datedSession(session('reader', 'reader', 'renewed'), 3600)));
  await assert.rejects(saving, /session changed/i);
  assert.equal(app.requests.length, 0);
  assert.equal(app.saved().access_token, replacement.access_token);
  assert.equal(app.persistedRecovery(), true);
});

test('a recovery refresh rejects a returned credential for a different login of the same user', async () => {
  const recovery = datedSession(session('reader'), -60);
  const other = datedSession(session('reader', 'other-login', 'renewed'), 3600);
  const app = mount(undefined, { refresh: () => Response.json(other) });
  await app.emit('PASSWORD_RECOVERY', recovery);
  await assert.rejects(app.state().updatePassword('fixture password'), /session changed/i);
  assert.equal(app.requests.length, 0);
  assert.equal(app.saved().access_token, recovery.access_token);
  assert.equal(app.persistedRecovery(), true);
});

test('another tab’s failed switch covers this login through renewal and can only exit', async () => {
  const login = '137e10ba-2729-4c32-bb08-7bdca3e5eb02';
  for (const atStart of [false, true]) {
    const app = mount(undefined, { platform: 'web' });
    const first = session('reader', login);
    if (!atStart) await app.emit('SIGNED_IN', first);
    const warning = app.interruptSibling(login);
    if (atStart) await app.emit('INITIAL_SESSION', first);
    else {
      await assert.rejects(app.state().client.readToken(), /session changed/i);
      warning.notify();
    }
    assert.deepEqual(app.state().exit, { status: 'switch-account', pending: false });
    assert.equal('resumeSession' in app.state(), false);
    await app.emit('TOKEN_REFRESHED', session('reader', login, 'renewed'));
    assert.equal(app.state().exit.status, 'switch-account');
    await app.state().signOut('switch-account');
    assert.equal(app.saved(), null);
    assert.equal(warning.read(), null);
    assert.equal(app.state().signOutStatus, 'switch-account');
  }
});

test('native data requests stay covered during a failed switch and a stale retry cannot sign out the replacement', async () => {
  for (const platform of ['ios', 'android']) {
    const blockedExit = Promise.withResolvers();
    const delayedRead = Promise.withResolvers();
    let holdRead = false;
    let marked;
    const first = session('reader', '137e10ba-2729-4c32-bb08-7bdca3e5eb02');
    const app = mount(undefined, {
      platform,
      beforeSignOut: () => blockedExit.promise,
      beforeSessionRead() {
        if (!holdRead) return;
        holdRead = false;
        return delayedRead.promise;
      },
      nativeExitWarning: {
        ready: Promise.resolve(), matches: (login) => marked === login, switching: (login) => marked === login,
        async mark(login) { marked = login; }, async clear() { marked = undefined; },
      },
    });
    await app.emit('INITIAL_SESSION', first);
    const original = app.state();
    assert.equal(await original.client.readToken(), first.access_token, platform);
    holdRead = true;
    const inFlight = original.client.readToken().catch((error) => error);
    const exiting = assert.rejects(original.signOut('switch-account'), /Locked/);
    await settle();
    assert.deepEqual(app.state().exit, { status: 'switch-account', pending: true }, platform);
    const duringExit = app.state().client.readToken().catch((error) => error);
    delayedRead.resolve();
    blockedExit.reject(new Error('Locked before credential removal'));
    await exiting;
    assert.match((await inFlight)?.message ?? '', /session changed/i, platform);
    assert.match((await duringExit)?.message ?? '', /session changed/i, platform);
    const failed = app.state();
    assert.deepEqual(failed.exit, { status: 'switch-account', pending: false }, platform);
    assert.equal(app.saved().access_token, first.access_token, platform);
    await assert.rejects(failed.client.readToken(), /session changed/i);

    const replacement = session('reader', '5701bb0f-1e80-49c8-a116-068e1ed5d5cd');
    await app.emit('SIGNED_IN', replacement);
    assert.equal(app.state().exit, null, platform);
    await assert.rejects(failed.signOut('switch-account'), /current account/i);
    assert.equal(await app.state().client.readToken(), replacement.access_token, platform);
    assert.equal(app.saved().access_token, replacement.access_token, platform);
  }
});

test('a delayed exit notice cannot cover a replacement login by the same person', async () => {
  const app = mount(undefined, { platform: 'web' });
  const previous = '137e10ba-2729-4c32-bb08-7bdca3e5eb02';
  await app.emit('SIGNED_IN', session('reader', previous));
  const warning = app.interruptSibling(previous);
  const next = session('reader', '5701bb0f-1e80-49c8-a116-068e1ed5d5cd');
  await app.emit('SIGNED_IN', next);
  warning.notify();
  assert.equal(app.state().exit, null);
  assert.equal(await app.state().client.readToken(), next.access_token);
});

test('an interrupted exit blocks recovery refresh and password update before its storage event', async () => {
  const app = mount(undefined, { platform: 'web' });
  const recovery = datedSession(session('reader'), -60);
  await app.emit('PASSWORD_RECOVERY', recovery);
  app.interruptExit('reader');
  await assert.rejects(app.state().updatePassword('fixture password'), /session changed/i);
  assert.equal(app.renewals.length, 0);
  assert.equal(app.requests.length, 0);
  assert.equal(app.saved().access_token, recovery.access_token);
});

test('a newer rotation of the reviewed login wins over an in-flight recovery refresh', async () => {
  const started = Promise.withResolvers();
  const response = Promise.withResolvers();
  const app = mount(undefined, { refresh: () => { started.resolve(); return response.promise; } });
  const recovery = datedSession(session('reader'), -60);
  const newer = datedSession(session('reader', 'reader', 'newer'), 3600);
  await app.emit('PASSWORD_RECOVERY', recovery);
  const saving = app.state().updatePassword('fixture password');
  await started.promise;
  app.save(newer, true);
  response.resolve(Response.json(datedSession(session('reader', 'reader', 'late'), 3600)));
  await saving;
  assert.equal(new Headers(app.requests[0].options.headers).get('Authorization'), `Bearer ${newer.access_token}`);
  assert.equal(app.saved().access_token, newer.access_token);
  assert.equal(app.persistedRecovery(), false);
});

test('a password write uses the reviewed credential and leaves a newer recovery active', { timeout: 5000 }, async (t) => {
  const started = Promise.withResolvers();
  const response = Promise.withResolvers();
  t.after(() => response.resolve(Response.json(null, { status: 500 })));
  const app = mount(() => {
    started.resolve();
    return response.promise;
  });
  const recovery = session('recovery');
  await app.emit('PASSWORD_RECOVERY', recovery);
  const pending = app.state().updatePassword('fixture password');
  await Promise.race([
    started.promise,
    pending.then(() => assert.fail('Password write did not reach the endpoint')),
  ]);
  assert.equal(app.requests.length, 1);
  assert.equal(app.state().isUpdatingPassword, true);
  await assert.rejects(app.state().signOut(), /password finishes saving/i);
  await assert.rejects(app.state().updatePassword('duplicate password'), /password finishes saving/i);
  const [{ url, options }] = app.requests;
  assert.equal(url, 'https://fixture.invalid/auth/v1/user');
  assert.equal(options.method, 'PUT');
  assert.equal(new Headers(options.headers).get('Authorization'), `Bearer ${recovery.access_token}`);
  assert.deepEqual(JSON.parse(options.body), { password: 'fixture password' });

  const next = session('next');
  await app.emit('PASSWORD_RECOVERY', next);
  assert.equal(app.state().isUpdatingPassword, false);
  response.resolve(Response.json({ id: recovery.user.id }));
  await assert.rejects(pending, /session changed/i);

  assert.equal(app.state().session, next);
  assert.equal(app.state().isRecoveringPassword, true);
  assert.equal(app.persistedRecovery(), true);
  await assert.rejects(app.state().client.readToken(), /session changed/i);
});

test('a confirmed password save followed by a storage failure stays private and explains how to finish', async () => {
  const app = mount();
  await app.emit('PASSWORD_RECOVERY', session('reader'));
  app.blockCompletion();
  await assert.rejects(app.state().updatePassword('fixture password'), /password was saved.*Sign out/);
  assert.equal(app.requests.length, 1);
  assert.equal(app.state().isRecoveringPassword, true);
  assert.equal(app.state().isUpdatingPassword, false);
  await app.state().signOut();
  assert.equal(app.state().session, null);
});

test('a rejected password change keeps recovery active and preserves the validation message', async () => {
  const app = mount(() => Response.json({ code: 'weak_password', msg: 'Password should be at least 8 characters' }, { status: 422 }));
  await app.emit('PASSWORD_RECOVERY', session('recovery'));

  await assert.rejects(app.state().updatePassword('short'), /Password is too short/i);
  assert.equal(app.state().isRecoveringPassword, true);
});

test('restarting a native recovery keeps requests blocked until saved password confirmation', async () => {
  const values = new Map();
  const original = mount(undefined, { values });
  const recovery = session('reader');
  original.openLink(recovery, { session: recovery, event: 'SIGNED_IN' });
  await settle();

  const restarted = mount(undefined, { values });
  await restarted.restore();
  assert.equal(restarted.state().isRecoveringPassword, true);
  await assert.rejects(restarted.state().client.readToken(), /session changed/i);
  await restarted.state().updatePassword('fixture password');

  const later = mount(undefined, { values });
  await later.restore();
  assert.equal(later.state().isRecoveringPassword, false);
  assert.equal(await later.state().client.readToken(), recovery.access_token);
});

test('a delayed sign-out cannot retire a renewed login with a newer stored token', async () => {
  const app = mount(undefined, { platform: 'web' });
  const initial = session('reader');
  await app.emit('INITIAL_SESSION', initial);
  const before = app.state().sessionVersion;
  const next = session('reader', 'reader', 'renewed');
  app.save(next);
  await app.notify('SIGNED_OUT', null);
  assert.equal(app.state().session, initial);
  app.storageChanged();
  await settle();
  assert.equal(app.state().session.access_token, next.access_token);
  assert.equal(app.state().sessionVersion, before);
});

test('switching logins immediately hides prior drafts and preserves an interrupted exit for the new login', async () => {
  const app = mount(undefined, { platform: 'web' });
  await app.emit('INITIAL_SESSION', session('reader'));
  const previous = app.state().client;
  const next = session('reader', 'another');
  app.save(next);
  app.interruptExit('another');
  app.storageChanged();
  assert.equal(app.state().session, null);
  await settle();
  assert.equal(app.state().session.access_token, next.access_token);
  assert.deepEqual(app.state().exit, { status: 'signed-out', pending: false });
  await assert.rejects(previous.readToken(), /session changed/i);
});

test('browser tabs gate recovery and reconcile completion without a token change or SDK broadcast', async () => {
  const values = new Map();
  const first = mount(undefined, { values, platform: 'web' });
  const recovery = session('reader');
  await first.emit('INITIAL_SESSION', recovery);
  const reader = first.state().client;

  // The committed recovery can be observed in the credential before the app
  // receives the SDK or localStorage event.
  first.save(recovery, true);
  await assert.rejects(reader.readToken(), /session changed/i);
  first.storageChanged();
  assert.equal(first.state().isRecoveringPassword, true);
  const second = mount(undefined, { values, platform: 'web' });
  await second.restore();
  assert.equal(second.state().isRecoveringPassword, true);
  await assert.rejects(second.state().client.readToken(), /session changed/i);

  await second.state().updatePassword('fixture password');
  first.storageChanged();
  await first.notify('PASSWORD_RECOVERY', recovery);
  assert.equal(first.state().isRecoveringPassword, false);
  assert.equal(await first.state().client.readToken(), recovery.access_token);
  await assert.rejects(reader.readToken(), /session changed/i);
});

test('successful recovery completion clears the marker on a renewed credential', async () => {
  const reply = Promise.withResolvers();
  const app = mount(() => reply.promise);
  const recovery = session('reader');
  const refreshed = session('reader', 'reader', 'refreshed');
  await app.emit('PASSWORD_RECOVERY', recovery);
  const saving = app.state().updatePassword('fixture password');
  await settle();

  await app.emit('TOKEN_REFRESHED', refreshed, true);
  assert.equal(app.state().isUpdatingPassword, true);
  reply.resolve(Response.json({ id: recovery.user.id }));
  await saving;
  assert.equal(app.state().isRecoveringPassword, false);
  assert.equal(app.state().isUpdatingPassword, false);
  assert.equal(app.persistedRecovery(), false);
  assert.equal(await app.state().client.readToken(), refreshed.access_token);
});

test('a delayed password response cannot clear a replacement recovery already saved by another tab', async (t) => {
  const reply = Promise.withResolvers();
  t.after(() => reply.resolve(Response.json(null, { status: 500 })));
  const app = mount(() => reply.promise, { platform: 'web' });
  const recovery = session('reader');
  await app.emit('PASSWORD_RECOVERY', recovery);
  const saving = app.state().updatePassword('fixture password');
  await settle();
  assert.equal(app.requests.length, 1);

  app.save(session('reader', 'different-login'), true);
  reply.resolve(Response.json({ id: recovery.user.id }));
  await assert.rejects(saving, /session changed/i);
  assert.equal(app.persistedRecovery(), true);
});

test('signing out of recovery removes its stored session and pending marker', async () => {
  const values = new Map();
  const app = mount(undefined, { values });
  await app.emit('PASSWORD_RECOVERY', session('reader'));

  await app.state().signOut();
  assert.equal(values.has(authSessionKey), false);
  assert.equal(app.state().isRecoveringPassword, false);
  assert.equal(app.state().session, null);
});
