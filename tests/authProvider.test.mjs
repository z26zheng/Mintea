import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import { parseAuthLink } from '../packages/core/src/domain/authLink.ts';
import * as authFlow from '../apps/mintea/lib/authFlow.ts';
import * as authSession from '../apps/mintea/lib/authSession.ts';
import * as sessionState from '../apps/mintea/lib/sessionState.ts';

// Load the real provider with native services replaced by in-process fixtures.
const { outputText } = ts.transpileModule(readFileSync(new URL('../apps/mintea/lib/auth.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
});
const loadProvider = new Function('require', 'exports', 'process', 'globalThis', outputText);

function mount(send) {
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
  let saved = null;
  const accepted = new Map();
  const replies = new Map();
  const requests = [];
  async function emit(event, next) {
    saved = next;
    await onAuthEvent(event, next);
  }
  const client = { auth: {
    onAuthStateChange(callback) {
      onAuthEvent = callback;
      return { data: { subscription: { unsubscribe() {} } } };
    },
    getSession: async () => ({ data: { session: saved }, error: null }),
    async setSession({ access_token }) {
      assert.ok(replies.has(access_token));
      const reply = await replies.get(access_token);
      if (!reply.error) {
        accepted.get(access_token)?.(reply.session.access_token);
        if (reply.initial) await emit('INITIAL_SESSION', reply.session);
        await emit(reply.event, reply.session);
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
      getInitialURL: async () => null,
      addEventListener(_event, callback) { onLink = callback; return { remove() {} }; },
    },
    'react-native': { Platform: { OS: 'ios' } },
    '@mintea/core': { parseAuthLink },
    './supabase': { supabase: null, sessionDataClient: (_client, readToken) => ({ readToken }) },
    './sessionStorage': {
      authSessionKey: 'fixture-auth-token',
      sessionStorage: { getItem: async () => saved && JSON.stringify(saved) },
      nativeExitWarning: { ready: Promise.resolve(), matches: () => false, clear: async () => {} },
      sdkSessionStorage: {
        async withTokenReturn(token, _refresh, install, onAccepted) {
          accepted.set(token, onAccepted);
          try { return await install(); }
          finally { accepted.delete(token); }
        },
      },
    },
    './authFlow': authFlow,
    './authSession': authSession,
    './sessionState': sessionState,
  };
  const exports = {};
  loadProvider((name) => {
    assert.ok(name in modules, `Missing fixture for ${name}`);
    return modules[name];
  }, exports, { env: { EXPO_PUBLIC_SUPABASE_URL: 'https://fixture.invalid', EXPO_PUBLIC_SUPABASE_ANON_KEY: 'anonymous-fixture' } }, {
    fetch: async (url, options) => {
      requests.push({ url, options });
      return send ? send() : Response.json({ id: saved.user.id });
    },
  });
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
    save(next) { saved = next; },
    notify: (event, next) => onAuthEvent(event, next),
    openLink(incoming, reply, type = 'recovery') {
      replies.set(incoming.access_token, reply);
      const fragment = new URLSearchParams({ access_token: incoming.access_token, refresh_token: incoming.refresh_token, type });
      onLink({ url: `mintea:///#${fragment}` });
    },
  };
}

function session(userId, sessionId = userId, generation = 'initial') {
  const claims = Buffer.from(JSON.stringify({ sub: userId, session_id: sessionId })).toString('base64url');
  return { user: { id: userId }, access_token: `fixture.${claims}.${generation}`, refresh_token: `${generation}-refresh` };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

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
  const [{ url, options }] = app.requests;
  assert.equal(url, 'https://fixture.invalid/auth/v1/user');
  assert.equal(options.method, 'PUT');
  assert.equal(new Headers(options.headers).get('Authorization'), `Bearer ${recovery.access_token}`);
  assert.deepEqual(JSON.parse(options.body), { password: 'fixture password' });

  const next = session('next');
  await app.emit('PASSWORD_RECOVERY', next);
  response.resolve(Response.json({ id: recovery.user.id }));
  await assert.rejects(pending, /session changed/i);

  assert.equal(app.state().session, next);
  assert.equal(app.state().isRecoveringPassword, true);
  await assert.rejects(app.state().client.readToken(), /session changed/i);
});

test('a rejected password change keeps recovery active and preserves the validation message', async () => {
  const app = mount(() => Response.json({ code: 'weak_password', msg: 'Password should be at least 8 characters' }, { status: 422 }));
  await app.emit('PASSWORD_RECOVERY', session('recovery'));

  await assert.rejects(app.state().updatePassword('short'), /Password is too short/i);
  assert.equal(app.state().isRecoveringPassword, true);
});
