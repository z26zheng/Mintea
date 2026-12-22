import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

import * as deviceLockState from '../apps/mintea/lib/deviceLockState.ts';
import * as nativePushState from '../apps/mintea/lib/nativePushState.ts';

const source = new URL('../apps/mintea/lib/nativePush.native.tsx', import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(source, 'utf8'), {
  fileName: source.pathname,
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
});
const firstDelivery = '7ba2fe74-ed45-46b1-9b84-607d72af59aa';
const secondDelivery = '593384e6-c673-41f7-b387-3f1d57cf64cc';
const reader = { userId: 'user', sessionId: '446ec9aa-de97-4fa3-b15d-558bc1292d96' };
const deviceId = '0410a6ba-4dd2-4479-8330-365d7cee0cd3';

function loadProvider(t) {
  const routes = [];
  const requests = [];
  const hooks = [];
  const effects = [];
  let cursor = 0;
  let receive;
  const unlocked = { userId: reader.userId, preference: 'on', locked: false, privacyReady: true, appState: 'active' };
  let lock = unlocked;
  const getLockSnapshot = () => lock;
  const accessState = { status: 'ready', revision: 0 };
  const monitor = { getSnapshot: () => accessState, verify: async () => {} };
  const enrollment = { loaded: true, binding: { ...reader, id: deviceId, phase: 'active' } };
  const router = { navigate: (route) => routes.push(route) };
  const client = {
    auth: { getClaims: async () => ({ data: { claims: { sub: reader.userId, session_id: reader.sessionId } } }) },
    rpc(name, args) {
      assert.equal(name, 'open_native_push_delivery');
      assert.equal(args.p_device_id, deviceId);
      const { promise, resolve } = Promise.withResolvers();
      requests.push({ id: args.p_id, finish: (data) => resolve({ data }) });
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
    'react-native': { AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) } },
    'expo-router': {
      usePathname: () => '/dashboard', useSegments: () => ['(tabs)'],
      useRootNavigationState: () => ({ key: 'root' }), useRouter: () => router,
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
      client, session: { user: { id: reader.userId }, access_token: 'token' }, mfaStatus: 'ready', queryViewer: reader.userId,
    }) },
    './accountAccessBoundary': { useAccountAccess: () => ({ ...accessState, managed: true, monitor }) },
    './deviceLock': { useDeviceLock: () => ({ ...lock, getSnapshot: getLockSnapshot }) },
    './deviceLockState': deviceLockState,
    './nativePushState': nativePushState,
    './pushEnrollment.native': {
      pushProjectId: 'test', withPushTimeout: (work) => work(),
      pushEnrollment: { getSnapshot: () => enrollment, reconcile: async () => {} },
    },
  };
  const exports = {};
  new Function('require', 'exports', outputText)((id) => modules[id], exports);
  t.after(() => hooks.forEach((hook) => hook?.cleanup?.()));
  return {
    routes, requests,
    render() {
      cursor = 0;
      exports.NativePushProvider({});
      effects.splice(0).forEach((effect) => effect());
    },
    tap(deliveryId) {
      receive({ actionIdentifier: 'default', notification: { request: { content: { data: { deliveryId } } } } });
    },
    setLocked(locked) { lock = { ...unlocked, locked }; },
  };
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
