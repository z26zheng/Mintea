import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import { createDeviceLock, deviceLockCoversSession } from '../apps/mintea/lib/deviceLockState.ts';

const file = new URL('../apps/mintea/lib/deviceLock.native.tsx', import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
  fileName: file.pathname, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
});

function privateScreen(version) {
  const states = [];
  const effects = new Map();
  const protections = [];
  const released = [];
  let slot = 0;
  let scheduled = [];
  const prevent = (key) => {
    const response = Promise.withResolvers();
    protections.push({ key, ...response });
    return response.promise;
  };
  const allow = async (key) => { released.push(key); };
  const useEffect = (setup, dependencies) => {
    const id = slot++;
    const prior = effects.get(id);
    if (prior && dependencies.every((value, index) => Object.is(prior.dependencies[index], value))) return;
    scheduled.push(() => {
      prior?.cleanup?.();
      effects.set(id, { dependencies, cleanup: setup() });
    });
  };
  const jsx = (type, props) => ({ type, props });
  const modules = {
    react: {
      Activity: 'Activity', createContext: () => null, useContext: () => null, useEffect,
      useId: () => 'private-form',
      useRef: (current) => (states[slot++] ??= { current }),
      useState: (initial) => {
        const id = slot++;
        if (!(id in states)) states[id] = initial;
        return [states[id], (value) => { states[id] = typeof value === 'function' ? value(states[id]) : value; }];
      },
    },
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
    'react-native': { Platform: { OS: 'android', Version: version }, View: 'View' },
    'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView' },
    'expo-secure-store': { WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'device-only' },
    'expo-screen-capture': {
      preventScreenCaptureAsync: prevent,
      allowScreenCaptureAsync: allow,
      usePreventScreenCapture: (key) => useEffect(() => {
        void prevent(key).catch(() => {});
        return () => { void allow(key); };
      }, [key]),
    },
    '../components/ui': { ErrorNotice: 'ErrorNotice', Loading: 'Loading' },
  };
  const exports = {};
  new Function('require', 'exports', outputText)((id) => modules[id] ?? {}, exports);
  return {
    protections, released,
    render(sensitive = true) {
      slot = 0;
      scheduled = [];
      const nodes = [];
      function visit(element) {
        if (Array.isArray(element)) { element.forEach(visit); return; }
        if (!element?.props) return;
        if (typeof element.type === 'function') { visit(element.type(element.props)); return; }
        nodes.push(element);
        visit(element.props.children);
      }
      visit(exports.DeviceLockScene({ sensitive, children: jsx('PrivateForm', {}) }));
      scheduled.forEach((commit) => commit());
      return (type) => nodes.find((node) => node.type === type)?.props;
    },
    unmount() {
      for (const { cleanup } of effects.values()) cleanup?.();
      effects.clear();
    },
  };
}

test('older Android keeps the private form covered until screen protection succeeds', async () => {
  const screen = privateScreen(32);
  let get = screen.render();
  assert.equal(screen.protections.length, 1);
  assert.equal(get('PrivateForm'), undefined);
  assert.ok(get('Loading'));

  screen.protections[0].reject(new Error('Missing native activity'));
  await Promise.resolve();
  get = screen.render();
  assert.equal(get('PrivateForm'), undefined);
  get('ErrorNotice').onRetry();
  assert.equal(screen.render()('PrivateForm'), undefined);
  assert.equal(screen.protections.length, 2);
  assert.notEqual(screen.protections[0].key, screen.protections[1].key);

  screen.protections[1].resolve();
  await Promise.resolve();
  assert.ok(screen.render()('PrivateForm'));
  screen.unmount();
  assert.deepEqual(screen.released, screen.protections.map(({ key }) => key));
});

test('modern Android and ordinary older Android routes do not acquire private-form screenshot protection', () => {
  for (const [version, sensitive] of [[33, true], [32, false]]) {
    const screen = privateScreen(version);
    assert.ok(screen.render(sensitive)('PrivateForm'));
    assert.equal(screen.protections.length, 0);
  }
});

function lockedScreen(platform, { readPreference = async () => true, supported = async () => true, authenticate, signOut }) {
  const session = { user: { id: 'reader' } };
  const lock = createDeviceLock({
    appState: 'active', readPreference, writePreference: async () => {},
    supported, authenticate, privacy: async () => {},
  });
  const preference = lock.setUser(session.user.id);
  const state = [];
  let slot = 0;
  const jsx = (type, props) => ({ type, props });
  const modules = {
    react: {
      createContext: () => ({ Provider: 'Provider' }), useCallback: (callback) => callback, useEffect() {},
      useMemo: (create) => create(), useRef: (current) => state[slot++] ??= { current },
      useState(initial) {
        const index = slot++;
        if (!(index in state)) state[index] = typeof initial === 'function' ? initial() : initial;
        return [state[index], (next) => { state[index] = next; }];
      },
      useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
    },
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
    'react-native': { Platform: { OS: platform, Version: 34 }, AppState: { currentState: 'active' },
      Modal: 'Modal', Text: 'Text', View: 'View', ScrollView: 'ScrollView' },
    'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView', SafeAreaProvider: 'SafeAreaProvider' },
    'react-native-screens': { FullWindowOverlay: 'FullWindowOverlay' },
    'expo-router': { usePathname: () => '/settings', useRouter: () => ({ replace() {} }) },
    expo: { requireOptionalNativeModule: () => null },
    'expo-secure-store': {},
    '../components/ui': { Button: 'Button', ErrorNotice: 'ErrorNotice', IconBadge: 'IconBadge' },
    './deviceLockState': { createDeviceLock: () => lock, deviceLockCoversSession },
    './auth': { useAuth: () => ({ session, signOut }) },
  };
  const exports = {};
  new Function('require', 'exports', outputText)((id) => modules[id] ?? {}, exports);
  return {
    preference,
    covered: () => deviceLockCoversSession(lock.getSnapshot(), session.user.id),
    render() {
      slot = 0;
      const buttons = new Map();
      function visit(element) {
        if (Array.isArray(element)) { element.forEach(visit); return; }
        if (!element?.props) return;
        if (typeof element.type === 'function') { visit(element.type(element.props)); return; }
        if (element.type === 'Button') buttons.set(element.props.label, element.props);
        visit(element.props.children);
      }
      visit(exports.DeviceLockProvider({}));
      return buttons;
    },
  };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

test('signing out from the device lock keeps the old workspace covered during a pending unlock', async () => {
  for (const platform of ['ios', 'android']) {
    for (const timing of ['before prompt', 'during prompt']) {
      const capability = Promise.withResolvers();
      const proof = Promise.withResolvers();
      const leaving = Promise.withResolvers();
      let checks = 0;
      let prompts = 0;
      let exits = 0;
      const screen = lockedScreen(platform, {
        supported: () => ++checks === 2 && timing === 'before prompt' ? capability.promise : Promise.resolve(true),
        authenticate: () => { prompts++; return proof.promise; },
        signOut: () => { exits++; return leaving.promise; },
      });
      await screen.preference;
      const initial = screen.render();
      initial.get('Unlock Mintea').onPress();
      await tick();
      const signOutControl = screen.render().get('Sign out').onPress;
      signOutControl();
      signOutControl();
      capability.resolve(true);
      proof.resolve({ success: true });
      await tick();
      assert.equal(screen.covered(), true, `${platform}, ${timing}`);
      assert.equal(exits, 1, platform);
      initial.get('Unlock Mintea').onPress();
      await tick();
      assert.equal(prompts, timing === 'before prompt' ? 0 : 1, `${platform}, ${timing}`);
      if (timing === 'before prompt') {
        leaving.resolve();
        await tick();
        initial.get('Unlock Mintea').onPress();
        await tick();
        assert.equal(screen.covered(), true, platform);
        assert.equal(prompts, 0, platform);
      } else {
        leaving.reject(new Error('fictional sign-out failure'));
        await tick();
        assert.equal(screen.covered(), true, platform);
        screen.render().get('Unlock Mintea').onPress();
        await tick();
        assert.equal(screen.covered(), false, platform);
      }
    }
  }
});

test('a cached session offers sign-out once the device lock check resolves, even when it cannot read the setting', async () => {
  for (const platform of ['ios', 'android']) {
    const storedPreference = Promise.withResolvers();
    let exits = 0;
    const screen = lockedScreen(platform, {
      readPreference: () => storedPreference.promise,
      signOut: async () => { exits++; },
    });
    const checking = screen.render().get('Sign out');
    assert.equal(checking.disabled, true, platform);
    checking.onPress();
    assert.equal(exits, 0, platform);
    storedPreference.reject(new Error('fictional keystore failure'));
    await screen.preference;
    assert.equal(screen.covered(), true, platform);
    const unavailable = screen.render().get('Sign out');
    assert.equal(unavailable.disabled, false, platform);
    unavailable.onPress();
    assert.equal(exits, 1, platform);
    await tick();
  }
});
