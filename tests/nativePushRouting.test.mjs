import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

import * as deviceLockState from '../apps/mintea/lib/deviceLockState.ts';
import * as nativePushState from '../apps/mintea/lib/nativePushState.ts';
import * as nativeTabIntent from '../apps/mintea/lib/nativeTabIntent.ts';

const source = new URL('../apps/mintea/lib/nativePush.native.tsx', import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(source, 'utf8'), {
  fileName: source.pathname,
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
});
const firstDelivery = '7ba2fe74-ed45-46b1-9b84-607d72af59aa';
const secondDelivery = '593384e6-c673-41f7-b387-3f1d57cf64cc';
const reader = { userId: 'user', sessionId: '446ec9aa-de97-4fa3-b15d-558bc1292d96' };
const deviceId = '0410a6ba-4dd2-4479-8330-365d7cee0cd3';

function loadProvider(t, { connection = { online: true }, signedOut = false, pushEnrollment } = {}) {
  const routes = [];
  const dismissals = [];
  let segments = ['(tabs)', 'dashboard'];
  const navigator = () => ({ key: 'root', routes: [{ key: 'screen', name: segments[0] === '(tabs)' ? '(tabs)' : segments.join('/') }] });
  const navigationRef = { isReady: () => true, getRootState: navigator };
  const handoff = nativeTabIntent.createNativeTabHandoff();
  const requests = [];
  const hooks = [];
  const effects = [];
  const timers = new Map();
  let cursor = 0;
  let receive;
  const unlocked = { userId: reader.userId, preference: 'on', locked: false, privacyReady: true, appState: 'active' };
  let lock = unlocked;
  const getLockSnapshot = () => lock;
  const accessState = { status: 'ready', revision: 0 };
  const monitor = { getSnapshot: () => accessState, verify: async () => {} };
  const enrollment = { loaded: true, binding: { ...reader, id: deviceId, phase: 'active' } };
  const router = { navigate: (route) => routes.push(route), dismissTo: (route) => dismissals.push(route) };
  const client = {
    auth: { getClaims: async () => ({ data: { claims: { sub: reader.userId, session_id: reader.sessionId } } }) },
    rpc(name, args) {
      assert.equal(name, 'open_native_push_delivery');
      assert.equal(args.p_device_id, deviceId);
      const { promise, resolve } = Promise.withResolvers();
      requests.push({ id: args.p_id, finish: (data) => resolve({ data, status: 200 }),
        fail: (status) => resolve({ data: null, error: {}, status }) });
      return { abortSignal: () => promise };
    },
  };
  const modules = {
    react: {
      createContext: () => ({ Provider: {} }),
      useState(initial) {
        const slot = cursor++;
        if (!(slot in hooks)) hooks[slot] = initial;
        return [hooks[slot], (next) => { hooks[slot] = typeof next === 'function' ? next(hooks[slot]) : next; }];
      },
      useRef: (initial) => hooks[cursor++] ??= { current: initial },
      useLayoutEffect: (effect) => effect(),
      useEffect(effect, deps) {
        const slot = cursor++;
        const previous = hooks[slot];
        if (previous && deps.every((dep, index) => Object.is(dep, previous.deps[index]))) return;
        effects.push(() => {
          previous?.cleanup?.();
          hooks[slot] = { deps, cleanup: effect() };
        });
      },
      useSyncExternalStore: (_, getSnapshot) => getSnapshot(),
    },
    'react/jsx-runtime': { jsx: () => null },
    '@tanstack/react-query': { onlineManager: { isOnline: () => connection.online, subscribe: () => () => {} } },
    'react-native': { AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) } },
    'expo-router': {
      usePathname: () => '/' + segments.at(-1), useSegments: () => segments,
      useRootNavigationState: navigator, useRouter: () => router,
      useNavigationContainerRef: () => navigationRef,
    },
    'expo-notifications': {
      DEFAULT_ACTION_IDENTIFIER: 'default',
      addPushTokenListener: () => ({ remove() {} }),
      addNotificationResponseReceivedListener(listener) {
        receive = listener;
        return { remove: () => { receive = undefined; } };
      },
      getLastNotificationResponse: () => null,
      clearLastNotificationResponse() {},
    },
    './auth': { useAuth: () => ({
      client, session: signedOut ? null : { user: { id: reader.userId }, access_token: 'token' },
      mfaStatus: 'ready', queryViewer: signedOut ? null : reader.userId,
    }) },
    './accountAccessBoundary': { useAccountAccess: () => ({ ...accessState, managed: true, monitor }) },
    './deviceLock': { useDeviceLock: () => ({ ...lock, getSnapshot: getLockSnapshot }) },
    './deviceLockState': deviceLockState,
    './nativePushState': nativePushState,
    './nativeTabIntent': { nativeTabHandoff: handoff },
    './pushEnrollment.native': {
      pushProjectId: 'test', withPushTimeout: (work) => work(),
      pushEnrollment: pushEnrollment ?? { getSnapshot: () => enrollment, reconcile: async () => {} },
    },
  };
  const exports = {};
  new Function('require', 'exports', 'setTimeout', 'clearTimeout', outputText)((id) => modules[id], exports,
    (run, delay) => { timers.set(run, delay); return run; }, (run) => timers.delete(run));
  t.after(() => hooks.forEach((hook) => hook?.cleanup?.()));
  return {
    routes, requests, dismissals, handoff,
    openEditor() { segments = ['transaction', 'new']; },
    render() {
      cursor = 0;
      exports.NativePushProvider({});
      effects.splice(0).forEach((effect) => effect());
    },
    tap(deliveryId) {
      receive({ actionIdentifier: 'default', notification: { request: { content: { data: { deliveryId } } } } });
    },
    setOnline(value) { connection.online = value; },
    runRetryTimer() {
      const retry = [...timers].find(([, delay]) => delay === 1_000)?.[0];
      if (!retry) return false;
      timers.delete(retry);
      retry();
      return true;
    },
    setLocked(locked) { lock = { ...unlocked, locked }; },
  };
}

for (const reconnectBeforeFailure of [false, true]) {
  test(`foreground reconnect retries old push removal ${reconnectBeforeFailure ? 'while the offline request is pending' : 'after an offline failure'}`, async (t) => {
    const connection = { online: false };
    const binding = { ...reader, id: deviceId, proof: 'a'.repeat(64), phase: 'active' };
    let stored = binding;
    const firstAttempt = Promise.withResolvers();
    const offlineResponse = Promise.withResolvers();
    const revoked = [];
    let started = false;
    const pushEnrollment = nativePushState.createPushEnrollment({
      load: async () => stored,
      save: async (next) => { stored = next; },
      identifiers: () => assert.fail('Sign-out must not enroll a new device'),
      requestPermission: () => assert.fail('Sign-out must not prompt for permission'),
      getToken: () => assert.fail('Sign-out must not fetch a device token'),
      async revokeRemote(pending) {
        if (!started) {
          started = true;
          firstAttempt.resolve();
          await offlineResponse.promise;
          throw new Error('Offline request failed');
        }
        if (!connection.online) throw new Error('Offline');
        revoked.push(pending);
      },
    });
    const signingOut = pushEnrollment.revoke();
    await firstAttempt.promise;
    const provider = loadProvider(t, { connection, signedOut: true, pushEnrollment });
    provider.render();
    assert.equal(stored.phase, 'revoking');

    if (!reconnectBeforeFailure) {
      offlineResponse.resolve();
      assert.equal(await signingOut, false);
    }
    provider.setOnline(true);
    provider.render();
    await new Promise((resolve) => setImmediate(resolve));
    if (reconnectBeforeFailure) {
      offlineResponse.resolve();
      assert.equal(await signingOut, false);
      await new Promise((resolve) => setImmediate(resolve));
    }

    assert.deepEqual(revoked, [{ ...binding, phase: 'revoking' }]);
    assert.equal(stored, null);
    assert.deepEqual(provider.routes, []);
  });
}

async function startLookup(provider) {
  provider.render();
  await Promise.resolve();
  provider.render();
  provider.tap(firstDelivery);
  provider.render();
  await Promise.resolve();
  assert.deepEqual(provider.requests.map(({ id }) => id), [firstDelivery]);
}

test('a push lookup finishing after an editor opens respects its discard guard', async (t) => {
  const provider = loadProvider(t);
  await startLookup(provider);
  provider.openEditor();
  provider.render();
  provider.requests[0].finish('alerts');
  await Promise.resolve();
  assert.deepEqual(provider.routes, []);
  assert.deepEqual(provider.dismissals, []);
  assert.equal(provider.handoff.getSnapshot()?.destination, '/(tabs)/notifications');
});

test('a newer notification tap supersedes an in-flight lookup before React renders it', async (t) => {
  const provider = loadProvider(t);
  await startLookup(provider);
  provider.tap(secondDelivery);
  provider.tap(firstDelivery); // Duplicate delivery of the old response must not replace the new one.
  provider.requests[0].finish('review');
  await Promise.resolve();
  assert.deepEqual(provider.routes, []);

  provider.render();
  await Promise.resolve();
  assert.deepEqual(provider.requests.map(({ id }) => id), [firstDelivery, secondDelivery]);
  provider.requests[1].finish('alerts');
  await Promise.resolve();
  assert.deepEqual(provider.routes, ['/(tabs)/notifications']);
});

test('an in-flight lookup waits for unlock when the device locks before React renders it', async (t) => {
  const provider = loadProvider(t);
  await startLookup(provider);
  provider.setLocked(true);
  provider.requests[0].finish('review');
  await Promise.resolve();
  assert.deepEqual(provider.routes, []);

  provider.render();
  provider.setLocked(false);
  provider.render();
  await Promise.resolve();
  assert.deepEqual(provider.requests.map(({ id }) => id), [firstDelivery, firstDelivery]);
  provider.requests[1].finish('review');
  await Promise.resolve();
  assert.deepEqual(provider.routes, ['/review']);
});

test('an offline tap waits and a transient lookup failure can recover on reconnect', async (t) => {
  const provider = loadProvider(t);
  provider.render();
  await Promise.resolve();
  provider.render();
  provider.setOnline(false);
  provider.tap(firstDelivery);
  provider.render();
  await Promise.resolve();
  assert.equal(provider.requests.length, 0);

  provider.setOnline(true);
  provider.render();
  await Promise.resolve();
  assert.deepEqual(provider.requests.map(({ id }) => id), [firstDelivery]);
  provider.requests[0].fail(503);
  await Promise.resolve();
  provider.setOnline(false);
  provider.render();
  assert.equal(provider.runRetryTimer(), false);
  assert.deepEqual(provider.routes, []);

  provider.setOnline(true);
  provider.render();
  await Promise.resolve();
  assert.deepEqual(provider.requests.map(({ id }) => id), [firstDelivery, firstDelivery]);
  provider.requests[1].finish('alerts');
  await Promise.resolve();
  assert.deepEqual(provider.routes, ['/(tabs)/notifications']);
});

test('an online transient failure gets one scheduled retry and a denied tap stays closed', async (t) => {
  const provider = loadProvider(t);
  await startLookup(provider);
  provider.requests[0].fail(0);
  await Promise.resolve();
  assert.equal(provider.runRetryTimer(), true);
  provider.render();
  await Promise.resolve();
  provider.requests[1].fail(503);
  await Promise.resolve();
  assert.equal(provider.runRetryTimer(), false);
  assert.deepEqual(provider.routes, []);

  provider.tap(secondDelivery);
  provider.render();
  await Promise.resolve();
  provider.requests[2].fail(403);
  await Promise.resolve();
  provider.setOnline(false);
  provider.render();
  provider.setOnline(true);
  provider.render();
  await Promise.resolve();
  assert.deepEqual(provider.requests.map(({ id }) => id), [firstDelivery, firstDelivery, secondDelivery]);
  assert.deepEqual(provider.routes, []);
});
