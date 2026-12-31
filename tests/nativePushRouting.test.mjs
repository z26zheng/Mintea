import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

import * as deviceLockState from '../apps/mintea/lib/deviceLockState.ts';
import * as nativePushRelease from '../apps/mintea/lib/nativePushRelease.ts';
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
const replacementReader = { userId: 'another-user', sessionId: '0c7c2ad9-da2a-41dd-b61c-6532ac4fbcc8' };
const deviceId = '0410a6ba-4dd2-4479-8330-365d7cee0cd3';
const alertsKey = ['notifications'];

function renderNotificationSettings(push, disabled = false) {
  const file = new URL('../apps/mintea/components/settings/PushNotificationSettings.tsx', import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file.pathname, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  const jsx = (type, props) => ({ type, props });
  const modules = {
    'react/jsx-runtime': { jsx, jsxs: jsx }, 'react-native': { Text: 'Text', View: 'View' },
    '../../lib/nativePush': { usePushSettings: () => push }, '../ui': { Button: 'Button', Card: 'Card', ErrorNotice: 'ErrorNotice' },
  };
  const exports = {};
  new Function('require', 'exports', outputText)((name) => modules[name], exports);
  const settings = exports.PushNotificationSettings({ disabled });
  return settings.props.children.props.children;
}

function notificationSettingsButtons(push) {
  return renderNotificationSettings(push).filter((child) => child?.type === 'Button').map(({ props }) => props);
}

const enrollmentSource = new URL('../apps/mintea/lib/pushEnrollment.native.ts', import.meta.url);
const enrollmentCode = ts.transpileModule(readFileSync(enrollmentSource, 'utf8'), {
  fileName: enrollmentSource.pathname, compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText;

function loadEnrollmentAdapter(modules, env = {}) {
  const exports = {};
  const imports = { './nativePushRelease': { nativePushEnrollmentApproved: true }, ...modules };
  new Function('require', 'exports', 'process', enrollmentCode)((id) => imports[id], exports, { env });
  return exports;
}

test('native push uses the verified package marker even when Metro and prebuild settings differ', () => {
  const project = firstDelivery, other = secondDelivery;
  const metroOn = { EXPO_PUBLIC_MINTEA_NATIVE_PUSH: 'true', EXPO_PUBLIC_MINTEA_PUSH_PROJECT_ID: project };
  for (const OS of ['ios', 'android']) {
    function binding(extra, runtime, env, executionEnvironment = 'standalone') {
      const constants = { expoConfig: { extra }, easConfig: { projectId: runtime }, executionEnvironment };
      return loadEnrollmentAdapter({
        'expo-constants': { __esModule: true, default: constants, ExecutionEnvironment: { StoreClient: 'store' } },
        'expo-crypto': {}, 'expo-secure-store': {}, 'react-native': { Platform: { OS } },
        'expo-notifications': {}, './nativePushState': nativePushState,
      }, env).pushProjectId;
    }
    const active = { nativePushProjectId: project, eas: { projectId: project } };
    assert.equal(binding(active, project, {}), project);
    assert.equal(binding(active, undefined, { EXPO_PUBLIC_MINTEA_NATIVE_PUSH: 'false' }), project);
    assert.equal(binding(active, project, { ...metroOn, EXPO_PUBLIC_MINTEA_PUSH_PROJECT_ID: other }), project);
    assert.equal(binding({ eas: active.eas }, project, metroOn), null);
    assert.equal(binding({ nativePushProjectId: project }, project, metroOn), null);
    assert.equal(binding(active, other, metroOn), null);
    assert.equal(binding(active, project, metroOn, 'store'), null);
    assert.equal(binding({ ...active, eas: { projectId: other } }, project, metroOn), null);
    for (const bad of [null, true, [project], 'not-a-project', '']) {
      assert.equal(binding({ nativePushProjectId: bad, eas: { projectId: bad } }, bad, metroOn), null);
    }
  }
});

test('the release hold overrides a legacy Expo project before enrollment and preserves proof-based removal', async (t) => {
  const project = firstDelivery;
  const storedBinding = { ...reader, id: deviceId, userId: secondDelivery, proof: 'a'.repeat(64), phase: 'active' };
  let stored = JSON.stringify(storedBinding);
  const removalCalls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://fixture.example.test/rest/v1/rpc/revoke_native_push_device');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.headers.apikey, 'fixture');
    const payload = JSON.parse(options.body);
    assert.deepEqual(payload, { p_id: storedBinding.id, p_proof: storedBinding.proof });
    removalCalls.push(payload.p_id);
    return new Response(null, { status: 204 });
  });
  const forbidden = () => assert.fail('The held build attempted enrollment work.');
  const adapter = loadEnrollmentAdapter({
    './nativePushRelease': nativePushRelease,
    './nativePushState': nativePushState,
    'expo-constants': { default: { expoConfig: { extra: { nativePushProjectId: project, eas: { projectId: project } } } },
      ExecutionEnvironment: { StoreClient: 'store' } },
    'react-native': { Platform: { OS: 'android' } },
    'expo-crypto': { randomUUID: forbidden },
    'expo-notifications': { getPermissionsAsync: forbidden, getExpoPushTokenAsync: forbidden },
    'expo-secure-store': {
      getItemAsync: async () => stored,
      setItemAsync: async (_name, value) => { stored = value; },
      deleteItemAsync: async () => { stored = null; },
    },
  }, {
    EXPO_PUBLIC_MINTEA_NATIVE_PUSH: 'true', EXPO_PUBLIC_MINTEA_PUSH_PROJECT_ID: project,
    EXPO_PUBLIC_SUPABASE_URL: 'https://fixture.example.test', EXPO_PUBLIC_SUPABASE_ANON_KEY: 'fixture',
  });
  assert.equal(adapter.pushProjectId, null);
  await adapter.pushEnrollment.enable(reader, { reserve: forbidden, activate: forbidden }, () => true);
  assert.equal(stored, JSON.stringify(storedBinding));
  await adapter.pushEnrollment.reconcile({
    reader: null, userId: null, identityKnown: true, available: true, canReconcile: () => true, canRenew: () => true,
    getPermission: forbidden, renew: forbidden,
  });
  assert.deepEqual(removalCalls, [storedBinding.id]);
  assert.equal(stored, null);
  await adapter.pushEnrollment.enable(reader, { reserve: forbidden, activate: forbidden }, () => true);
  assert.equal(stored, null);
});

test('native notification preflight recognizes Android app and channel settings without prompting', async () => {
  const platform = { OS: 'android' };
  let permission = { status: 'denied', granted: true, canAskAgain: true };
  let channel = null;
  const modules = {
    'expo-constants': { default: {}, ExecutionEnvironment: { StoreClient: 'store' } },
    'expo-crypto': {},
    'expo-secure-store': {},
    'react-native': { Platform: platform },
    'expo-notifications': {
      getPermissionsAsync: async () => permission,
      getNotificationChannelAsync: async () => channel,
      AndroidImportance: { NONE: 0 },
      IosAuthorizationStatus: { AUTHORIZED: 2 },
      requestPermissionsAsync: () => assert.fail('Permission preflight must be read-only'),
      setNotificationChannelAsync: () => assert.fail('Permission preflight must not create a channel'),
    },
    './nativePushState': nativePushState,
  };
  const adapter = loadEnrollmentAdapter(modules);
  assert.equal(await adapter.nativePushPermissionStatus(), 'blocked');
  permission = { status: 'denied', granted: false, canAskAgain: true };
  assert.equal(await adapter.nativePushPermissionStatus(), 'requestable');
  permission = { status: 'granted', granted: true, canAskAgain: true };
  assert.equal(await adapter.nativePushPermissionStatus(), 'allowed');
  channel = { importance: 0 };
  assert.equal(await adapter.nativePushPermissionStatus(), 'blocked');
  platform.OS = 'ios';
  permission = { status: 'denied', ios: { status: 1 }, granted: false, canAskAgain: false };
  assert.equal(await adapter.nativePushPermissionStatus(), 'blocked');
  permission = { status: 'granted', ios: { status: 2 }, granted: true, canAskAgain: true };
  assert.equal(await adapter.nativePushPermissionStatus(), 'allowed');
});

test('confirmed native sign-out dismisses delivered alerts before slow remote removal', async () => {
  for (const OS of ['ios', 'android']) {
    const removal = Promise.withResolvers();
    const dismissed = Promise.withResolvers();
    const calls = [];
    let delivered = ['previous alert'];
    let response = 'previous response';
    const adapter = loadEnrollmentAdapter({
      'expo-constants': { default: {}, ExecutionEnvironment: { StoreClient: 'store' } },
      'expo-crypto': {}, 'expo-secure-store': {}, 'react-native': { Platform: { OS } },
      'expo-notifications': {
        clearLastNotificationResponse() { calls.push('clear response'); response = null; },
        dismissAllNotificationsAsync() { calls.push('dismiss'); delivered = []; return dismissed.promise; },
      },
      './nativePushState': { createPushEnrollment: () => ({
        revoke() { calls.push('revoke'); return removal.promise; },
      }) },
    });
    const signingOut = adapter.revokeNativePushForSignOut();
    assert.deepEqual(calls, ['clear response', 'dismiss', 'revoke']);
    assert.deepEqual(delivered, []);
    assert.equal(response, null);

    delivered.push('new alert');
    response = 'new response';
    removal.resolve(true);
    await signingOut;
    dismissed.resolve();
    assert.deepEqual(delivered, ['new alert']);
    assert.equal(response, 'new response');
    assert.deepEqual(calls, ['clear response', 'dismiss', 'revoke']);
  }
});

test('native sign-out still attempts remote removal after local notification failures', async () => {
  const calls = [];
  const adapter = loadEnrollmentAdapter({
    'expo-constants': { default: {}, ExecutionEnvironment: { StoreClient: 'store' } },
    'expo-crypto': {}, 'expo-secure-store': {}, 'react-native': { Platform: { OS: 'ios' } },
    'expo-notifications': {
      clearLastNotificationResponse() { calls.push('clear response'); throw new Error('Unavailable'); },
      async dismissAllNotificationsAsync() { calls.push('dismiss'); throw new Error('Unavailable'); },
    },
    './nativePushState': { createPushEnrollment: () => ({
      async revoke() { calls.push('revoke'); return false; },
    }) },
  });
  await adapter.revokeNativePushForSignOut();
  assert.deepEqual(calls, ['clear response', 'dismiss', 'revoke']);
});

function loadProvider(t, { connection = { online: true }, signedOut = false, pushEnrollment, enrolled = true,
  project = 'test', approved = true, permissionStatus = async () => 'allowed', openSettings = async () => {},
  refreshAlerts = async () => {} } = {}) {
  const routes = [];
  const dismissals = [];
  const invalidations = [];
  let segments = ['(tabs)', 'dashboard'];
  const navigator = () => ({ key: 'root', routes: [{ key: 'screen', name: segments[0] === '(tabs)' ? '(tabs)' : segments.join('/') }] });
  const navigationRef = { isReady: () => true, getRootState: navigator };
  const handoff = nativeTabIntent.createNativeTabHandoff();
  const requests = [];
  const hooks = [];
  const effects = [];
  const timers = new Map();
  const appStateListeners = new Set();
  const appState = { currentState: 'active', addEventListener(_event, listener) {
    appStateListeners.add(listener);
    return { remove: () => appStateListeners.delete(listener) };
  } };
  let cursor = 0;
  let receive;
  let activeReader = reader;
  const unlocked = { userId: reader.userId, preference: 'on', locked: false, privacyReady: true, appState: 'active' };
  let lock = unlocked;
  const getLockSnapshot = () => lock;
  const accessState = { status: 'ready', revision: 0, cache: {
    invalidateQueries(filters) {
      invalidations.push(filters);
      return refreshAlerts();
    },
  } };
  const monitor = { getSnapshot: () => accessState, verify: async () => {} };
  const enrollment = { loaded: true, binding: enrolled ? { ...reader, id: deviceId, phase: 'active' } : null };
  const router = { navigate: (route) => routes.push(route), dismissTo: (route) => dismissals.push(route) };
  const client = {
    auth: { getClaims: async () => ({ data: { claims: { sub: activeReader.userId, session_id: activeReader.sessionId } } }) },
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
    'react/jsx-runtime': { jsx: (_type, props) => props.value },
    '@mintea/core': { queryKeys: { notifications: alertsKey } },
    '@tanstack/react-query': { onlineManager: { isOnline: () => connection.online, subscribe: () => () => {} } },
    'react-native': { AppState: appState, Linking: { openSettings } },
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
      client, session: signedOut ? null : { user: { id: activeReader.userId }, access_token: activeReader.sessionId },
      mfaStatus: 'ready', queryViewer: signedOut ? null : activeReader.userId,
    }) },
    './accountAccessBoundary': { useAccountAccess: () => ({ ...accessState, managed: true, monitor }) },
    './deviceLock': { useDeviceLock: () => ({ ...lock, getSnapshot: getLockSnapshot }) },
    './deviceLockState': deviceLockState,
    './nativePushRelease': { nativePushEnrollmentApproved: approved },
    './nativePushState': nativePushState,
    './nativeTabIntent': { nativeTabHandoff: handoff },
    './pushEnrollment.native': {
      pushProjectId: project, withPushTimeout: (work) => work(), nativePushPermissionStatus: permissionStatus,
      pushEnrollment: pushEnrollment ?? { getSnapshot: () => enrollment, reconcile: async () => {} },
    },
  };
  const exports = {};
  new Function('require', 'exports', 'setTimeout', 'clearTimeout', outputText)((id) => modules[id], exports,
    (run, delay) => { timers.set(run, delay); return run; }, (run) => timers.delete(run));
  t.after(() => hooks.forEach((hook) => hook?.cleanup?.()));
  return {
    routes, requests, dismissals, handoff, invalidations,
    openEditor() { segments = ['transaction', 'new']; },
    render() {
      cursor = 0;
      const controls = exports.NativePushProvider({});
      effects.splice(0).forEach((effect) => effect());
      return controls;
    },
    tap(deliveryId) {
      receive({ actionIdentifier: 'default', notification: { request: { content: { data: { deliveryId } } } } });
    },
    setOnline(value) { connection.online = value; },
    setAppState(value) { appState.currentState = value; appStateListeners.forEach((listener) => listener(value)); },
    signOut() { signedOut = true; },
    signIn(next) {
      activeReader = next;
      signedOut = false;
      lock = { ...unlocked, userId: next.userId };
    },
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

test('held Settings retain device turn-off and retry removal without an enrollment action', (t) => {
  const snapshot = { loaded: true, binding: { ...reader, id: deviceId, phase: 'active' }, busy: false };
  const calls = [];
  const view = loadProvider(t, {
    approved: nativePushRelease.nativePushEnrollmentApproved,
    permissionStatus: () => assert.fail('The held provider checked notification permission.'),
    pushEnrollment: {
      getSnapshot: () => snapshot, enable: () => assert.fail('The held provider attempted enrollment.'),
      async reconcile({ available }) { assert.equal(available, false); }, revoke: () => { calls.push('remove'); },
    },
  });
  const held = view.render();
  assert.equal(held.canEnable, false);
  held.enable();
  assert.equal(held.held, true);
  assert.deepEqual(notificationSettingsButtons(held).map(({ label }) => label), ['Turn off on this device']);
  notificationSettingsButtons(held)[0].onPress();
  snapshot.binding = { ...snapshot.binding, phase: 'revoking' };
  const retry = view.render();
  assert.deepEqual(notificationSettingsButtons(retry).map(({ label }) => label), ['Retry removal']);
  notificationSettingsButtons(retry)[0].onPress();
  assert.deepEqual(calls, ['remove', 'remove']);
  snapshot.binding = null;
  const removed = view.render();
  assert.deepEqual(notificationSettingsButtons(removed), []);
  const text = renderNotificationSettings(removed).find((child) => child?.props?.children?.includes?.('check Alerts'));
  assert.match(text.props.children, /Phone notifications are paused.*check Alerts/);
});

test('notification settings show enrollment errors only to the login that started the request', async (t) => {
  const message = 'Could not enable phone notifications. Try again.';
  const snapshot = { loaded: true, binding: null, busy: false, enrollmentError: { reader, message } };
  const view = loadProvider(t, {
    connection: { online: false }, pushEnrollment: { getSnapshot: () => snapshot, reconcile: async () => {} },
  });
  async function settings() {
    view.render();
    await Promise.resolve();
    view.render();
    await Promise.resolve();
    return view.render();
  }

  assert.equal((await settings()).message, message);
  view.signIn(replacementReader);
  assert.equal((await settings()).message, null);
  view.signIn({ userId: reader.userId, sessionId: '5d90de38-af40-4df4-a02e-58368b5e4f32' });
  assert.equal((await settings()).message, null);

  snapshot.binding = { ...reader, id: deviceId, phase: 'revoking' };
  snapshot.removalFailed = true;
  const pending = await settings();
  assert.equal(pending.status, 'removing');
  assert.equal(pending.canEnable, false);
  assert.equal(pending.message, 'Removal is pending. Connect to the internet and try again.');
  assert.ok(notificationSettingsButtons(pending).some(({ label }) => label === 'Retry removal'));

  snapshot.binding = null;
  snapshot.removalFailed = false;
  const removed = await settings();
  assert.equal(removed.canEnable, true);
  assert.equal(removed.message, null);
});

test('blocked notification access offers settings and returning only rechecks permission', async (t) => {
  let permission = 'blocked';
  const events = [];
  const enrollment = {
    getSnapshot: () => ({ loaded: true, busy: false, binding: null }),
    reconcile: async () => {},
    enable: () => { events.push('enable'); },
  };
  const view = loadProvider(t, {
    pushEnrollment: enrollment, permissionStatus: async () => permission,
    openSettings: async () => { events.push('settings'); },
  });
  const renderPermission = async () => {
    view.render();
    await Promise.resolve();
    view.render();
    await Promise.resolve();
    return view.render();
  };
  const blocked = await renderPermission();
  assert.equal(blocked.status, 'permission-blocked');
  assert.equal(blocked.canEnable, false);
  blocked.openDeviceSettings();
  blocked.enable();
  assert.deepEqual(events, ['settings']);
  view.setAppState('background');
  view.render();
  permission = 'allowed';
  view.setAppState('active');
  const ready = await renderPermission();
  assert.equal(ready.status, 'off');
  assert.equal(ready.canEnable, true);
  assert.equal(ready.openDeviceSettings, undefined);
  assert.deepEqual(events, ['settings']);
  ready.enable();
  assert.deepEqual(events, ['settings', 'enable']);
  view.signOut();
  view.render();
  blocked.openDeviceSettings();
  assert.deepEqual(events, ['settings', 'enable']);
});

test('retryable notification permission, failed checks and disabled builds have distinct actions', async (t) => {
  const readerReady = async (view) => {
    for (let pass = 0; pass < 4; pass++) {
      view.render();
      await Promise.resolve();
    }
    return view.render();
  };
  const retry = await readerReady(loadProvider(t, { enrolled: false, permissionStatus: async () => 'requestable' }));
  assert.equal(retry.status, 'off');
  assert.equal(retry.canEnable, true);
  assert.equal(retry.openDeviceSettings, undefined);
  const unavailable = await readerReady(loadProvider(t, { enrolled: false, permissionStatus: async () => { throw Error(); } }));
  assert.equal(unavailable.status, 'permission-unavailable');
  assert.equal(typeof unavailable.retryPermission, 'function');
  assert.equal(unavailable.openDeviceSettings, undefined);
  const unsupported = await readerReady(loadProvider(t, { enrolled: false, project: null,
    permissionStatus: () => assert.fail('Disabled builds must not read device permissions') }));
  assert.equal(unsupported.status, 'unsupported');
  assert.equal(unsupported.canEnable, false);
  assert.equal(unsupported.openDeviceSettings, undefined);
});

test('a failed permission check can be retried while notifications are on or removal is pending', async (t) => {
  for (const [phase, status, label] of [
    ['active', 'on', 'Turn off on this device'],
    ['revoking', 'removing', 'Retry removal'],
  ]) {
    let permissionReads = 0;
    let removals = 0;
    const binding = { ...reader, id: deviceId, phase };
    const view = loadProvider(t, {
      pushEnrollment: {
        getSnapshot: () => ({ loaded: true, busy: false, binding }),
        reconcile: async () => {},
        revoke: () => { removals++; },
      },
      permissionStatus: async () => {
        if (++permissionReads === 1) throw new Error('Permission check failed');
        return 'allowed';
      },
    });
    async function settle() {
      for (let pass = 0; pass < 4; pass++) { view.render(); await Promise.resolve(); }
      return view.render();
    }
    const notice = (nodes) => nodes.find((node) => node?.type === 'ErrorNotice');
    const failed = await settle();
    assert.equal(failed.status, status);
    assert.equal(typeof failed.retryPermission, 'function');
    const settings = renderNotificationSettings(failed);
    assert.equal(notice(settings)?.props.message, 'Could not check notification access.');
    assert.equal(notice(settings).props.onRetry, failed.retryPermission);
    assert.equal(notice(renderNotificationSettings(failed, true)).props.onRetry, undefined);
    assert.equal(notice(renderNotificationSettings({ ...failed, busy: true })).props.onRetry, undefined);
    const removal = settings.find((node) => node?.type === 'Button');
    assert.equal(removal.props.label, label);
    assert.equal(removal.props.disabled, false);

    notice(settings).props.onRetry();
    const checked = await settle();
    assert.equal(checked.status, status);
    assert.equal(permissionReads, 2);
    assert.equal(removals, 0);
    assert.equal(notice(renderNotificationSettings(checked)), undefined);
    removal.props.onPress();
    assert.equal(removals, 1);
  }
});

test('an active device can repair blocked notifications offline or turn them off without a server check', async (t) => {
  const events = [];
  const binding = { ...reader, id: deviceId, phase: 'active' };
  const pushEnrollment = {
    getSnapshot: () => ({ binding, loaded: true, busy: false }),
    reconcile: async () => assert.fail('an offline permission check must stay local'),
    enable: () => events.push('register'),
    revoke: () => events.push('remove'),
  };
  const view = loadProvider(t, { connection: { online: false }, pushEnrollment, permissionStatus: async () => 'blocked',
    openSettings: async () => { events.push('settings'); } });
  for (let pass = 0; pass < 4; pass++) { view.render(); await Promise.resolve(); }
  const active = view.render();
  assert.equal(active.status, 'on');
  assert.equal(active.canEnable, false);
  const buttons = notificationSettingsButtons(active);
  assert.deepEqual(buttons.map(({ label, disabled }) => [label, disabled]), [
    ['Open device settings', false], ['Turn off on this device', false],
  ]);
  buttons[0].onPress();
  buttons[1].onPress();
  active.enable();
  assert.deepEqual(events, ['settings', 'remove']);
  view.setAppState('background');
  active.openDeviceSettings();
  assert.deepEqual(events, ['settings', 'remove']);
});

test('blocked OS notifications can be repaired while registration removal is pending', async (t) => {
  const events = [];
  let binding = { ...reader, id: deviceId, phase: 'revoking' };
  let permission = 'blocked';
  const pushEnrollment = {
    getSnapshot: () => ({ binding, loaded: true, busy: false }),
    reconcile: async () => {},
    enable: () => events.push('register'),
    revoke: () => events.push('retry removal'),
  };
  const view = loadProvider(t, { pushEnrollment, permissionStatus: async () => permission,
    openSettings: async () => { events.push('settings'); } });
  async function settle() {
    for (let pass = 0; pass < 4; pass++) { view.render(); await Promise.resolve(); }
    return view.render();
  }
  const pending = await settle();
  assert.equal(pending.status, 'removing');
  assert.equal(pending.canEnable, false);
  assert.equal(typeof pending.openDeviceSettings, 'function');
  const buttons = notificationSettingsButtons(pending);
  assert.deepEqual(buttons.map(({ label, disabled }) => [label, disabled]), [
    ['Open device settings', false], ['Retry removal', false],
  ]);
  buttons[0].onPress();
  buttons[1].onPress();
  pending.enable();
  assert.deepEqual(events, ['settings', 'retry removal']);

  view.setAppState('background');
  view.setAppState('active');
  permission = 'allowed';
  const allowed = await settle();
  assert.equal(allowed.status, 'removing');
  assert.equal(allowed.openDeviceSettings, undefined);
  allowed.enable();
  assert.deepEqual(events, ['settings', 'retry removal']);

  binding = null;
  const removed = await settle();
  assert.equal(removed.canEnable, true);
  assert.deepEqual(events, ['settings', 'retry removal']);
});

test('foreground immediately invalidates old notification permission and its actions', async (t) => {
  const events = [];
  let permission = Promise.resolve('allowed');
  const view = loadProvider(t, { permissionStatus: () => permission, enrolled: false,
    pushEnrollment: { getSnapshot: () => ({ binding: null, loaded: true, busy: false }), reconcile: async () => {},
      enable: () => events.push('register') }, openSettings: async () => { events.push('settings'); } });
  view.render();
  await Promise.resolve();
  view.render();
  await Promise.resolve();
  const old = view.render();
  assert.equal(old.canEnable, true);

  const fresh = Promise.withResolvers();
  permission = fresh.promise;
  // Both events may arrive before React commits the intermediate background.
  view.setAppState('background');
  view.setAppState('active');
  old.enable();
  const checking = view.render();
  assert.equal(checking.canEnable, false);
  assert.equal(checking.openDeviceSettings, undefined);
  checking.enable();
  assert.deepEqual(events, []);

  fresh.resolve('blocked');
  await Promise.resolve();
  const blocked = view.render();
  assert.equal(blocked.canEnable, false);
  assert.equal(typeof blocked.openDeviceSettings, 'function');
  old.enable();
  blocked.openDeviceSettings();
  assert.deepEqual(events, ['settings']);
});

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
      registrationAllowed: true,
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

test('a notification tap resolved after an account switch never opens the old account alert', async (t) => {
  const provider = loadProvider(t);
  await startLookup(provider);
  provider.signIn(replacementReader);
  provider.render();
  provider.requests[0].finish('review');
  await Promise.resolve();
  provider.render();
  assert.deepEqual(provider.routes, []);
  assert.deepEqual(provider.dismissals, []);
  assert.deepEqual(provider.invalidations, []);
});

test('an acknowledged weekly push refreshes the exact Alerts query without waiting to open the review', async (t) => {
  const refresh = Promise.withResolvers();
  const provider = loadProvider(t, { refreshAlerts: () => refresh.promise });
  await startLookup(provider);

  provider.requests[0].fail(503);
  await Promise.resolve();
  assert.deepEqual(provider.invalidations, []);
  assert.equal(provider.runRetryTimer(), true);

  provider.render();
  await Promise.resolve();
  assert.deepEqual(provider.requests.map(({ id }) => id), [firstDelivery, firstDelivery]);
  provider.requests[1].finish('review');
  await Promise.resolve();
  assert.deepEqual(provider.routes, ['/review']);
  assert.deepEqual(provider.invalidations, [{ queryKey: alertsKey, exact: true }]);

  refresh.reject(new Error('Could not refresh Alerts'));
  await Promise.resolve();
  assert.equal(provider.runRetryTimer(), false);
  assert.deepEqual(provider.routes, ['/review']);
});

test('a push lookup finishing after an editor opens respects its discard guard', async (t) => {
  const provider = loadProvider(t);
  await startLookup(provider);
  provider.openEditor();
  provider.render();
  provider.requests[0].finish('alerts');
  await Promise.resolve();
  assert.deepEqual(provider.routes, []);
  assert.deepEqual(provider.dismissals, []);
  assert.deepEqual(provider.invalidations, []);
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
  assert.deepEqual(provider.invalidations, []);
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
