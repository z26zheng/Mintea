import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import { createAuthTask, sessionExitCopy } from '../apps/mintea/lib/authFlow.ts';
import { canExitLockedSession, createDeviceLock, deviceLockCoversSession } from '../apps/mintea/lib/deviceLockState.ts';

const file = new URL('../apps/mintea/lib/deviceLock.native.tsx', import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
  fileName: file.pathname, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
});

function privateScreen(version) {
  const states = [];
  const effects = new Map();
  const protections = [];
  const released = [];
  const destinations = [];
  let sessionScope = {};
  let isSigningOut = false;
  let verificationExit = null;
  let focused = true;
  let currentSession = true;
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
      Activity: 'Activity', createContext: () => null, useContext: () => null, useEffect, useLayoutEffect: useEffect,
      useId: () => 'private-form',
      useRef: (current) => (states[slot++] ??= { current }),
      useState: (initial) => {
        const id = slot++;
        if (!(id in states)) states[id] = initial;
        return [states[id], (value) => { states[id] = typeof value === 'function' ? value(states[id]) : value; }];
      },
    },
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
    'react-native': { Platform: { OS: 'android', Version: version }, AppState: { currentState: 'active' }, View: 'View', ScrollView: 'ScrollView' },
    'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView' },
    'expo-router': { useRouter: () => ({ replace: (destination) => destinations.push(destination) }),
      useNavigation: () => ({ isFocused: () => focused }) },
    'expo-secure-store': { WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'device-only' },
    'expo-screen-capture': {
      preventScreenCaptureAsync: prevent,
      allowScreenCaptureAsync: allow,
      usePreventScreenCapture: (key) => useEffect(() => {
        void prevent(key).catch(() => {});
        return () => { void allow(key); };
      }, [key]),
    },
    '../components/ui': { Button: 'Button', ErrorNotice: 'ErrorNotice', Loading: 'Loading' },
    './authFlow': { sessionExitCopy },
    './auth': { useAuth: () => ({ sessionScope, isSigningOut, verificationExit, queryViewer: 'fixture-viewer',
      isCurrentSession: () => currentSession }) },
  };
  const exports = {};
  new Function('require', 'exports', outputText)((id) => modules[id] ?? {}, exports);
  return {
    protections, released, destinations,
    replaceSession() { sessionScope = {}; },
    setSigningOut(value) { isSigningOut = value; },
    setVerificationExit(value) { verificationExit = value; },
    setFocused(value) { focused = value; },
    setCurrentSession(value) { currentSession = value; },
    render(sensitive = true, dialog = false) {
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
      visit(dialog ? exports.ProtectOlderAndroid({ children: jsx('PrivateModal', {}), fallback: (retry) => jsx('PrivacyStatusModal', { retry }) })
        : exports.DeviceLockScene({ sensitive, children: jsx('PrivateForm', {}) }));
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

test('the older Android capture failure can leave a cold route for public Help', async () => {
  const screen = privateScreen(32);
  screen.render();
  screen.protections[0].reject(new Error('Protection unavailable'));
  await Promise.resolve();
  const unavailable = screen.render();
  assert.equal(unavailable('PrivateForm'), undefined);
  assert.equal(unavailable('Button').label, 'Open Mintea Help');
  assert.ok(unavailable('ErrorNotice').onRetry);
  unavailable('Button').onPress();
  unavailable('Button').onPress();
  const leaving = screen.render();
  assert.deepEqual(screen.destinations, ['/help']);
  assert.equal(leaving('PrivateForm'), undefined);
  assert.equal(leaving('Button').disabled, true);
  assert.deepEqual(screen.released, []);
  screen.unmount();
  assert.deepEqual(screen.released, [screen.protections[0].key]);
});

test('leaving during a capture check ignores late success and releases only the departed capture tag', async () => {
  for (const unmountFirst of [false, true]) {
    const screen = privateScreen(32);
    const checking = screen.render();
    assert.equal(checking('PrivateForm'), undefined);
    checking('Button').onPress();
    assert.deepEqual(screen.destinations, ['/help']);
    if (unmountFirst) screen.unmount();
    assert.deepEqual(screen.released, []);
    screen.protections[0].resolve();
    await Promise.resolve();
    if (!unmountFirst) {
      assert.equal(screen.render()('PrivateForm'), undefined);
      assert.deepEqual(screen.released, []);
      screen.unmount();
    }
    assert.deepEqual(screen.released, [screen.protections[0].key]);
  }
});

test('a stale legacy capture escape cannot reroute a replacement account or an active sign-out', async () => {
  const screen = privateScreen(32);
  const previous = screen.render()('Button');
  screen.replaceSession();
  const current = screen.render()('Button');
  previous.onPress();
  screen.setFocused(false);
  current.onPress();
  screen.setFocused(true);
  screen.setCurrentSession(false);
  current.onPress();
  screen.setCurrentSession(true);
  screen.setSigningOut(true);
  const busy = screen.render()('Button');
  assert.equal(busy.disabled, true);
  busy.onPress();
  current.onPress();
  screen.setSigningOut(false);
  screen.setVerificationExit('pending');
  assert.equal(screen.render()('Button').disabled, true);
  assert.deepEqual(screen.destinations, []);
  screen.setVerificationExit(null);
  screen.render()('Button').onPress();
  assert.deepEqual(screen.destinations, ['/help']);
  screen.protections[0].resolve();
  await Promise.resolve();
  screen.unmount();
});

test('modern Android and ordinary older Android routes do not acquire private-form screenshot protection', () => {
  for (const [version, sensitive] of [[33, true], [32, false]]) {
    const screen = privateScreen(version);
    assert.ok(screen.render(sensitive)('PrivateForm'));
    assert.equal(screen.protections.length, 0);
  }
});

test('an older Android receipt window waits for capture protection again after scene suspension', async () => {
  const screen = privateScreen(32);
  const render = () => screen.render(true, true);
  assert.ok(render()('PrivacyStatusModal'));
  assert.equal(render()('PrivateModal'), undefined);
  screen.protections[0].resolve();
  await Promise.resolve();
  assert.ok(render()('PrivateModal'));
  assert.equal(render()('PrivacyStatusModal'), undefined);

  screen.unmount();
  assert.deepEqual(screen.released, [screen.protections[0].key]);
  assert.ok(render()('PrivacyStatusModal'));
  assert.equal(render()('PrivateModal'), undefined);
  screen.protections[1].resolve();
  await Promise.resolve();
  assert.ok(render()('PrivateModal'));
  screen.unmount();
  assert.deepEqual(screen.released, screen.protections.map(({ key }) => key));

  const modern = privateScreen(33);
  assert.ok(modern.render(true, true)('PrivateModal'));
  assert.equal(modern.protections.length, 0);
});

function lockedScreen(platform, {
  readPreference = async () => true, writePreference = async () => {}, supported = async () => true, authenticate, signOut,
}) {
  const reader = { id: 'reader', email: 'reader@example.test' };
  let session = { user: reader };
  let sessionScope = {};
  const authTask = createAuthTask();
  authTask.setUser(reader.id);
  const destinations = [];
  const lock = createDeviceLock({
    appState: 'active', readPreference, writePreference,
    supported, authenticate, privacy: async () => {},
  });
  const preference = lock.setUser(reader.id);
  const state = [];
  let layoutScope;
  let cleanUpLayout;
  let slot = 0;
  const jsx = (type, props) => ({ type, props });
  const modules = {
    react: {
      createContext: () => ({ Provider: 'Provider' }), useCallback: (callback) => callback, useEffect() {},
      useLayoutEffect(setup, [scope]) {
        if (layoutScope === scope) return;
        cleanUpLayout?.();
        layoutScope = scope;
        cleanUpLayout = setup();
      },
      useMemo: (create) => create(), useRef: (current) => state[slot++] ??= { current },
      useState(initial) {
        const index = slot++;
        if (!(index in state)) state[index] = typeof initial === 'function' ? initial() : initial;
        return [state[index], (next) => { state[index] = next; }];
      },
      useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
    },
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
    'react-native': { Platform: { OS: platform, Version: 34 }, AppState: { currentState: 'active' }, Keyboard: { dismiss() {} },
      Modal: 'Modal', Text: 'Text', View: 'View', ScrollView: 'ScrollView' },
    'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView', SafeAreaProvider: 'SafeAreaProvider' },
    'react-native-screens': { FullWindowOverlay: 'FullWindowOverlay' },
    'expo-router': { usePathname: () => '/settings', useRouter: () => ({ replace: (href) => { destinations.push(href); } }) },
    expo: { requireOptionalNativeModule: () => null },
    'expo-secure-store': {},
    '../components/ui': { Button: 'Button', ErrorNotice: 'ErrorNotice', IconBadge: 'IconBadge', Loading: 'Loading' },
    './deviceLockState': { canExitLockedSession, createDeviceLock: () => lock, deviceLockCoversSession },
    './authFlow': { sessionExitCopy },
    './auth': { useAuth: () => ({
      session, sessionScope, authTask, signOut: async () => {
        const scope = sessionScope;
        await signOut();
        if (scope !== sessionScope) return;
        session = null;
        sessionScope = {};
        authTask.setUser(null);
        void lock.setUser(null);
      },
    }) },
  };
  const exports = {};
  new Function('require', 'exports', outputText)((id) => modules[id] ?? {}, exports);
  return {
    lock, preference, destinations,
    replaceSession(user = session?.user) {
      sessionScope = {};
      session = user ? { user } : null;
      authTask.setUser(user?.id ?? null);
      return lock.setUser(user?.id ?? null);
    },
    setAppState(next) { modules['react-native'].AppState.currentState = next; },
    status: authTask.signInStatus,
    covered: () => deviceLockCoversSession(lock.getSnapshot(), reader.id),
    render() {
      slot = 0;
      const buttons = new Map();
      const buttonPaths = new Map();
      const nodes = [];
      const text = [];
      function visit(element, path = []) {
        if (Array.isArray(element)) { element.forEach((child, index) => visit(child, [...path, index])); return; }
        if (typeof element === 'string') { text.push(element); return; }
        if (!element?.props) return;
        if (typeof element.type === 'function') { visit(element.type(element.props), path); return; }
        nodes.push(element);
        if (element.type === 'Button') {
          buttons.set(element.props.label, element.props);
          buttonPaths.set(element.props.label, path);
        }
        visit(element.props.children, path);
      }
      visit(exports.DeviceLockProvider({}));
      return { buttons, buttonPaths, text: text.join(' '), node: (type) => nodes.find((node) => node.type === type)?.props };
    },
  };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

test('the Android lock keeps the focused exit opener as Cancel, before confirmation in Tab order', async () => {
  for (const label of ['Switch account', 'Sign out']) {
    const screen = lockedScreen('android', {
      authenticate: async () => assert.fail('A session exit does not authenticate the device.'),
      signOut: async () => assert.fail('Opening or canceling the review does not end the session.'),
    });
    await screen.preference;
    const initial = screen.render();
    const opener = initial.buttons.get(label);
    opener.onPress();
    const review = screen.render();
    assert.deepEqual([...review.buttons.keys()], ['Cancel', label]);
    assert.equal(review.buttons.get('Cancel').ref, opener.ref);
    assert.deepEqual(review.buttonPaths.get('Cancel'), initial.buttonPaths.get(label));
    review.buttons.get('Cancel').onPress();
    const returned = screen.render();
    assert.equal(returned.buttons.get(label).ref, opener.ref);
    assert.deepEqual(returned.buttonPaths.get(label), initial.buttonPaths.get(label));
    assert.equal(screen.covered(), true);
    assert.deepEqual(screen.destinations, []);
  }
});

test('native lock help stays inside the cover and keeps unlock, retry and exits ahead of the disclosure', async () => {
  for (const platform of ['ios', 'android']) {
    const expected = platform === 'ios' ? /Face ID & Passcode or Touch ID & Passcode/ : /Screen lock in Android Settings/;
    for (const unavailable of [false, true]) {
      let prompts = 0;
      let exits = 0;
      const screen = lockedScreen(platform, {
        readPreference: async () => {
          if (unavailable) throw new Error('fictional keystore failure');
          return true;
        },
        authenticate: async () => { prompts++; return { success: true }; },
        signOut: async () => { exits++; },
      });
      await screen.preference;
      const unlock = unavailable ? 'Retry device lock' : 'Unlock Mintea';
      const labels = [unlock, 'Switch account', 'Sign out', 'Trouble unlocking?'];
      const initial = screen.render();
      assert.deepEqual([...initial.buttons.keys()], labels);
      assert.equal(initial.buttons.get('Trouble unlocking?').expanded, false);
      assert.doesNotMatch(initial.text, expected);

      initial.buttons.get('Trouble unlocking?').onPress();
      const disclosed = screen.render();
      assert.equal(disclosed.buttons.get('Trouble unlocking?').expanded, true);
      assert.deepEqual([...disclosed.buttons.keys()], labels);
      assert.ok(disclosed.node('ScrollView'));
      assert.match(disclosed.text, expected);
      assert.match(disclosed.text, /Enter your device code only in the system prompt/);
      assert.doesNotMatch(disclosed.text, /reader@example\.test/);
      assert.equal(disclosed.node('Provider').value.covered, true);
      assert.deepEqual(screen.destinations, []);
      assert.equal(prompts, 0);
      assert.equal(exits, 0);

      disclosed.buttons.get('Sign out').onPress();
      const review = screen.render();
      assert.equal(review.buttons.has('Trouble unlocking?'), false);
      assert.equal(review.node('Provider').value.covered, true);
      review.buttons.get('Cancel').onPress();
      const reopened = screen.render();
      assert.match(reopened.text, expected);
      if (platform === 'ios') reopened.node('SafeAreaView').onAccessibilityEscape();
      else reopened.node('Modal').onRequestClose();
      assert.equal(screen.render().buttons.get('Trouble unlocking?').expanded, false);
      assert.equal(screen.covered(), true);
      assert.equal(exits, 0);
    }
  }
});

test('manually locking uses the same native cover and verified account exit', async () => {
  for (const platform of ['ios', 'android']) {
    let prompts = 0;
    let exits = 0;
    const screen = lockedScreen(platform, {
      authenticate: async () => { prompts++; return { success: true }; },
      signOut: async () => { exits++; },
    });
    await screen.preference;
    screen.render().buttons.get('Unlock Mintea').onPress();
    await tick();
    assert.equal(screen.covered(), false);

    const controls = screen.render().node('Provider').value.controls;
    assert.equal(controls.lockNow('reader'), true);
    assert.equal(screen.covered(), true);
    const locked = screen.render().buttons;
    assert.equal(locked.has('Unlock Mintea'), true);
    assert.equal(prompts, 1);
    assert.equal(exits, 0);

    locked.get('Switch account').onPress();
    assert.equal(screen.covered(), true);
    assert.equal(exits, 0);
    screen.render().buttons.get('Switch account').onPress();
    await tick();
    assert.equal(exits, 1);
    assert.equal(screen.status(), 'switch-account');
  }
});

test('reviewing and confirming either device lock exit keeps the workspace covered during a pending unlock', async () => {
  for (const platform of ['ios', 'android']) {
    for (const [label, status] of [['Switch account', 'switch-account'], ['Sign out', 'signed-out']]) {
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
        const initial = screen.render().buttons;
        initial.get('Unlock Mintea').onPress();
        await tick();
        const open = screen.render().buttons.get(label).onPress;
        open();
        open();
        assert.equal(exits, 0, platform);
        const review = screen.render();
        assert.equal(review.buttons.has('Unlock Mintea'), false);
        assert.doesNotMatch(review.text, /reader@example\.test/);
        assert.match(review.text, /sign out on this device.*unsaved drafts.*savings goals or scenarios kept only for this session.*keep synced goals and plans saved on this device/);
        assert.ok(review.node('ScrollView'), platform);
        if (timing === 'before prompt') {
          capability.resolve(true);
          await tick();
          assert.equal(screen.covered(), true, platform);
        }
        const confirm = review.buttons.get(label).onPress;
        confirm();
        confirm();
        proof.resolve({ success: true });
        await tick();
        assert.equal(screen.covered(), true, `${platform}, ${timing}`);
        assert.equal(exits, 1, platform);
        const pending = screen.render();
        assert.equal(pending.buttons.get(label).loading, true);
        assert.equal(pending.buttons.get('Cancel').disabled, true);
        review.buttons.get('Cancel').onPress();
        initial.get('Unlock Mintea').onPress();
        await tick();
        assert.equal(prompts, timing === 'before prompt' ? 0 : 1, `${platform}, ${timing}`);
        assert.deepEqual(screen.destinations, []);
        leaving.resolve();
        await tick();
        assert.equal(screen.status(), status);
        assert.deepEqual(screen.destinations, [{ pathname: '/(auth)/sign-in', params: { status } }]);
      }
    }
  }
});

test('a pending lock preference save allows a reviewed exit without uncovering the workspace', async () => {
  for (const platform of ['ios', 'android']) {
    for (const [label, status, succeeds] of [['Switch account', 'switch-account', true], ['Sign out', 'signed-out', false]]) {
      const writeStarted = Promise.withResolvers();
      const write = Promise.withResolvers();
      const leaving = Promise.withResolvers();
      let exits = 0;
      const screen = lockedScreen(platform, {
        readPreference: async () => false,
        writePreference: () => { writeStarted.resolve(); return write.promise; },
        authenticate: async () => ({ success: true }),
        signOut: () => ++exits === 1 ? leaving.promise : Promise.resolve(),
      });
      await screen.preference;
      const enable = screen.lock.action('enable');
      await writeStarted.promise;
      screen.lock.updateAppState('background');
      screen.lock.updateAppState('active');
      const locked = screen.render();
      assert.equal(locked.node('Provider').value.covered, true);
      assert.equal(locked.buttons.get('Sign out').disabled, false);
      assert.equal(locked.buttons.get('Switch account').disabled, false);
      locked.buttons.get(label).onPress();
      const review = screen.render();
      assert.equal(exits, 0);
      assert.equal(review.buttons.get(label).disabled, false);
      assert.doesNotMatch(review.text, /reader@example\.test/);
      review.buttons.get(label).onPress();
      assert.equal(exits, 1);

      const pending = screen.render();
      assert.equal(pending.node('Provider').value.covered, true);
      assert.equal(pending.buttons.get(label).loading, true);
      assert.equal(pending.buttons.get('Cancel').disabled, true);
      review.buttons.get('Cancel').onPress();
      assert.equal(screen.render().node('Provider').value.covered, true);
      assert.deepEqual(screen.destinations, []);

      if (succeeds) {
        leaving.resolve();
        await tick();
        assert.deepEqual(screen.destinations, [{ pathname: '/(auth)/sign-in', params: { status } }]);
        assert.equal(screen.render().node('Provider').value.covered, false);
        write.resolve();
        await enable;
      } else {
        write.reject(new Error('fictional storage failure'));
        await enable;
        assert.equal(screen.render().node('Provider').value.covered, true);
        leaving.reject(new Error('fictional sign-out failure'));
        await tick();
        const failed = screen.render();
        assert.equal(failed.node('Provider').value.covered, true);
        assert.equal(failed.node('ErrorNotice').message, 'Could not sign out. Try again.');
        assert.deepEqual(screen.destinations, []);
        failed.buttons.get(label).onPress();
      }
      await tick();
      assert.equal(screen.status(), status);
      assert.deepEqual(screen.destinations, [{ pathname: '/(auth)/sign-in', params: { status } }]);
    }
  }
});

test('a delayed preference write and exit response leave the replacement reader in their own device lock', async () => {
  for (const platform of ['ios', 'android']) {
    const writeStarted = Promise.withResolvers();
    const write = Promise.withResolvers();
    const leaving = Promise.withResolvers();
    const replacementProof = Promise.withResolvers();
    let unlocks = 0;
    const screen = lockedScreen(platform, {
      readPreference: async (id) => id === 'next-reader',
      writePreference: () => { writeStarted.resolve(); return write.promise; },
      authenticate: async (action) => {
        if (action === 'enable') return { success: true };
        unlocks++;
        return replacementProof.promise;
      },
      signOut: () => leaving.promise,
    });
    await screen.preference;
    const enable = screen.lock.action('enable');
    await writeStarted.promise;
    screen.lock.updateAppState('background');
    screen.lock.updateAppState('active');
    screen.render().buttons.get('Switch account').onPress();
    const confirm = screen.render().buttons.get('Switch account').onPress;
    confirm();
    assert.equal(screen.render().buttons.get('Switch account').loading, true);

    await screen.replaceSession({ id: 'next-reader', email: 'next@example.test' });
    let replacement = screen.render();
    assert.equal(replacement.node('Provider').value.covered, true);
    assert.equal(replacement.buttons.has('Cancel'), false);
    replacement.buttons.get('Unlock Mintea').onPress();
    await tick();
    assert.equal(unlocks, 1);
    write.resolve();
    await enable;
    leaving.resolve();
    await tick();
    replacement = screen.render();
    assert.equal(replacement.node('Provider').value.controls.userId, 'next-reader');
    assert.equal(replacement.node('Provider').value.covered, true);
    assert.equal(replacement.buttons.get('Unlock Mintea').loading, true);
    assert.deepEqual(screen.destinations, []);
    assert.equal(screen.status(), null);
    replacementProof.resolve({ success: true });
    await tick();
    assert.equal(screen.render().node('Provider').value.covered, false);
  }
});

test('the locked switch can be cancelled by the platform gesture or retried after failure', async () => {
  for (const platform of ['ios', 'android']) {
    let exits = 0;
    const oldProof = Promise.withResolvers();
    const screen = lockedScreen(platform, {
      authenticate: () => oldProof.promise,
      signOut: async () => { if (++exits === 1) throw new Error('reader@example.test'); },
    });
    await screen.preference;
    screen.render().buttons.get('Unlock Mintea').onPress();
    await tick();
    screen.render().buttons.get('Switch account').onPress();
    const review = screen.render();
    assert.match(review.text, /Switch accounts\?/);
    if (platform === 'ios') {
      const cover = review.node('SafeAreaView');
      assert.equal(cover.accessibilityViewIsModal, true);
      cover.onAccessibilityEscape();
    } else {
      review.node('Modal').onRequestClose();
    }
    // A confirm handler left over from a cancelled screen cannot sign out.
    review.buttons.get('Switch account').onPress();
    oldProof.resolve({ success: true });
    await tick();
    assert.equal(exits, 0);
    assert.equal(screen.covered(), true);
    screen.render().buttons.get('Switch account').onPress();
    screen.render().buttons.get('Switch account').onPress();
    await tick();
    const failed = screen.render();
    assert.equal(failed.node('ErrorNotice').message, 'Could not sign out. Try again.');
    assert.equal(failed.buttons.get('Cancel').disabled, false);
    assert.equal(screen.covered(), true);
    assert.deepEqual(screen.destinations, []);
    failed.buttons.get('Switch account').onPress();
    await tick();
    assert.equal(exits, 2);
    assert.equal(screen.status(), 'switch-account');
  }
});

test('a failed switch can be dismissed and the reader can unlock again', async () => {
  for (const platform of ['ios', 'android']) {
    const screen = lockedScreen(platform, {
      authenticate: async () => ({ success: true }),
      signOut: async () => { throw new Error('fictional sign-out failure'); },
    });
    await screen.preference;
    screen.render().buttons.get('Switch account').onPress();
    screen.render().buttons.get('Switch account').onPress();
    await tick();
    screen.render().buttons.get('Cancel').onPress();
    assert.equal(screen.covered(), true);
    screen.render().buttons.get('Unlock Mintea').onPress();
    await tick();
    assert.equal(screen.covered(), false);
    assert.deepEqual(screen.destinations, []);
  }
});

test('a slow or unreadable device lock setting keeps the workspace covered with both exits available', async () => {
  for (const platform of ['ios', 'android']) {
    const storedPreference = Promise.withResolvers();
    let exits = 0;
    const screen = lockedScreen(platform, {
      readPreference: () => storedPreference.promise,
      signOut: async () => { exits++; },
    });
    const checking = screen.render().buttons;
    for (const label of ['Switch account', 'Sign out']) {
      assert.equal(checking.get(label).disabled, false, platform);
    }
    checking.get('Switch account').onPress();
    assert.match(screen.render().text, /Switch accounts\?/);
    assert.equal(exits, 0, platform);
    storedPreference.reject(new Error('fictional keystore failure'));
    await screen.preference;
    assert.equal(screen.covered(), true, platform);
    screen.render().buttons.get('Cancel').onPress();
    const unavailable = screen.render().buttons;
    assert.equal(unavailable.get('Sign out').disabled, false, platform);
    assert.equal(unavailable.get('Switch account').disabled, false, platform);
    unavailable.get('Switch account').onPress();
    screen.render().buttons.get('Switch account').onPress();
    assert.equal(exits, 1, platform);
    await tick();
  }
});

test('either reviewed exit survives a late device lock result that would have opened the workspace', async () => {
  for (const platform of ['ios', 'android']) {
    for (const [label, status] of [['Switch account', 'switch-account'], ['Sign out', 'signed-out']]) {
      for (const resultDuringReview of [true, false]) {
        const storedPreference = Promise.withResolvers();
        const leaving = Promise.withResolvers();
        let exits = 0;
        const screen = lockedScreen(platform, {
          readPreference: () => storedPreference.promise,
          signOut: () => { exits++; return leaving.promise; },
        });
        const checking = screen.render();
        assert.equal(checking.node('Loading').label, 'Checking your device lock…');
        assert.equal(checking.node('Provider').value.covered, true);
        checking.buttons.get(label).onPress();
        assert.equal(exits, 0, platform);

        if (resultDuringReview) {
          storedPreference.resolve(false);
          await screen.preference;
        }
        const review = screen.render();
        assert.equal(review.node('Provider').value.covered, true);
        assert.equal(review.buttons.get('Cancel').disabled, false);
        assert.equal(review.buttons.get(label).disabled, false);
        review.buttons.get(label).onPress();
        assert.equal(exits, 1, platform);
        if (!resultDuringReview) {
          storedPreference.resolve(false);
          await screen.preference;
        }
        const pending = screen.render();
        assert.equal(pending.node('Provider').value.covered, true);
        assert.equal(pending.buttons.get(label).loading, true);
        assert.equal(pending.buttons.get('Cancel').disabled, true);
        assert.equal(screen.status(), null);
        leaving.resolve();
        await tick();
        assert.equal(screen.status(), status);
        assert.deepEqual(screen.destinations, [{ pathname: '/(auth)/sign-in', params: { status } }]);
        assert.equal(screen.render().node('Provider').value.covered, false);
      }
    }
  }
});

test('cancelling or replacing a sign-in drops its exit review and ignores the old confirmation', async () => {
  for (const platform of ['ios', 'android']) {
    for (const replace of [false, true]) {
      const storedPreference = Promise.withResolvers();
      let exits = 0;
      const screen = lockedScreen(platform, {
        readPreference: () => storedPreference.promise,
        signOut: async () => { exits++; },
      });
      screen.render().buttons.get('Sign out').onPress();
      const review = screen.render();
      storedPreference.resolve(false);
      await screen.preference;
      assert.equal(screen.render().node('Provider').value.covered, true);
      if (replace) screen.replaceSession();
      else review.buttons.get('Cancel').onPress();
      assert.equal(screen.render().node('Provider').value.covered, false);
      review.buttons.get('Sign out').onPress();
      await tick();
      assert.equal(exits, 0);
      assert.deepEqual(screen.destinations, []);
    }
  }
});

test('a retained confirmation cannot sign out when a system activity makes the app inactive', async () => {
  for (const platform of ['ios', 'android']) {
    const storedPreference = Promise.withResolvers();
    let exits = 0;
    const screen = lockedScreen(platform, {
      readPreference: () => storedPreference.promise,
      signOut: async () => { exits++; },
    });
    screen.render().buttons.get('Sign out').onPress();
    const confirm = screen.render().buttons.get('Sign out').onPress;
    screen.setAppState('inactive');
    confirm();
    assert.equal(exits, 0);
    assert.equal(screen.render().node('Provider').value.covered, true);
    screen.setAppState('active');
    confirm();
    await tick();
    assert.equal(exits, 1);
    storedPreference.resolve(false);
    await screen.preference;
  }
});
