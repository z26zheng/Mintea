import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

import { createAuthenticatorSetup, discardAuthenticatorSetup } from '../apps/mintea/lib/authenticatorSetup.ts';
import { createDeviceLock, deviceLockCoversSession } from '../apps/mintea/lib/deviceLockState.ts';

const route = new URL('../apps/mintea/app/security/mfa.tsx', import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(route, 'utf8'), {
  fileName: route.pathname, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
});
const tick = () => new Promise((resolve) => setImmediate(resolve));
const subject = 'fixture-reader';
const firstFactor = 'factor-first';
const session = (access_token) => ({ user: { id: subject }, access_token });

function screen() {
  const auth = { session: session('original-token'), sessionScope: {}, client: {}, recheckMfa() {} };
  const discarded = [];
  const verified = [];
  let dismissed = 0;
  auth.isCurrentSession = () => true;
  auth.authenticatorSettings = {
    list: async () => [],
    enroll: async (name) => {
      assert.equal(name, 'My phone');
      return { id: firstFactor, totp: { qr_code: '<svg />', secret: 'fixture-setup-key' } };
    },
    verify: async (id, code) => { verified.push([id, code]); },
  };
  const jsx = (type, props, key) => ({ type, props, key });
  const frame = () => ({ slots: [], mounted: false, focus: null, cleanup: null, key: null });
  let current;
  let slot;
  function useState(initial) {
    const { slots } = current;
    const index = slot++;
    if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial;
    return [slots[index], (value) => { slots[index] = value; }];
  }
  const modules = {
    react: { useState, useRef: (value) => useState({ current: value })[0], useCallback: (fn) => fn, useLayoutEffect: (fn) => fn() },
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
    'react-native': { Text: 'Text', ScrollView: 'ScrollView', View: 'View' },
    'expo-router': { useFocusEffect: (fn) => { current.focus = fn; } },
    'react-native-svg': { SvgXml: 'SvgXml' },
    '@mintea/core': {
      isAuthenticatorCode: (code) => /^\d{6}$/.test(code),
    },
    '../../components/RequireAuth': { RequireAuth: 'RequireAuth' },
    '../../components/auth/AuthFrame': { AuthButton: 'Button', AuthTextButton: 'Button', AuthNotice: 'Notice' },
    '../../components/ui': { Card: 'Card', Field: 'Field', Loading: 'Loading', ModalHeader: 'Header', Screen: 'Screen' },
    '../../lib/auth': { useAuth: () => auth },
    '../../lib/authenticatorSetup': {
      createAuthenticatorSetup,
      async discardAuthenticatorSetup(...args) { discarded.push(args); },
    },
    '../../lib/deviceLock': { DeviceLockScene: 'DeviceLockScene' },
    '../../lib/useDismiss': { useDismiss: () => () => { dismissed++; } },
  };
  const exports = {};
  new Function('require', 'exports', outputText)((id) => modules[id], exports);

  function render(instance, component, props) {
    slot = 0;
    current = instance;
    const element = component(props);
    if (!instance.mounted) {
      instance.mounted = true;
      instance.cleanup = instance.focus?.();
    }
    return element;
  }

  function disconnect(instance) {
    instance.cleanup?.();
    instance.cleanup = null;
    instance.mounted = false;
  }

  const root = frame();
  let owner = frame();
  let editor = frame();
  return {
    auth, discarded, verified, get dismissed() { return dismissed; },
    render({ covered = false } = {}) {
      const outer = render(root, exports.default);
      if (!outer) {
        disconnect(editor);
        disconnect(owner);
        return [];
      }
      if (outer.key !== owner.key) {
        disconnect(editor);
        disconnect(owner);
        owner = frame();
        editor = frame();
        owner.key = outer.key;
      }
      let scene = render(owner, outer.type);
      if (!scene.props.children.props.children) scene = render(owner, outer.type);
      assert.equal(scene.type, 'DeviceLockScene');
      assert.equal(scene.props.sensitive, true);
      const guard = scene.props.children;
      assert.equal(guard.type, 'RequireAuth');
      if (covered) {
        // React Activity disconnects effects below the cover and keeps their state.
        disconnect(editor);
        return [];
      }
      const content = guard.props.children;
      if (content.key !== editor.key) {
        editor = frame();
        editor.key = content.key;
      }
      const nodes = [];
      function collect(element) {
        if (Array.isArray(element)) { element.forEach(collect); return; }
        if (!element?.props) return;
        nodes.push(element);
        collect(element.props.children);
      }
      collect(render(editor, content.type, content.props));
      return nodes;
    },
    leave() { disconnect(editor); disconnect(owner); },
  };
}

function labelled(nodes, label) {
  return nodes.find(({ props }) => props.label === label)?.props;
}

test('mobile setup stays covered while locked and resumes with the same factor on a refreshed token', async () => {
  const view = screen();
  const lock = createDeviceLock({
    appState: 'active', readPreference: async () => true, writePreference: async () => {},
    supported: async () => true, authenticate: async () => ({ success: true }), privacy: async () => {},
  });
  await lock.setUser(subject);
  await lock.action('unlock');
  const render = () => view.render({ covered: deviceLockCoversSession(lock.getSnapshot(), subject) });
  render();
  await tick();
  labelled(render(), 'Authenticator name').onChangeText('My phone');
  await labelled(render(), 'Add authenticator').onPress();
  await tick();
  labelled(render(), 'Show setup key').onPress();
  assert.ok(render().some(({ props }) => props.children === 'fixture-setup-key'));

  lock.updateAppState('background');
  assert.deepEqual(render(), []);
  view.auth.session = session('refreshed-token');
  lock.updateAppState('active');
  assert.deepEqual(render(), []);
  assert.deepEqual(view.discarded, []);
  await lock.action('unlock');
  assert.ok(render().some(({ props }) => props.children === 'fixture-setup-key'));
  labelled(render(), 'Authenticator code').onChangeText('123456');
  await labelled(render(), 'Verify and add authenticator').onPress();
  await tick();
  assert.deepEqual(view.verified, [[firstFactor, '123456']]);
  view.leave();
  assert.deepEqual(view.discarded, []);
});

test('actual navigation leave and same-user session replacement retire the exact original setup', async () => {
  for (const transition of ['leave', 'replace', 'cancel']) {
    const view = screen();
    view.render();
    await tick();
    labelled(view.render(), 'Authenticator name').onChangeText('My phone');
    await labelled(view.render(), 'Add authenticator').onPress();
    await tick();
    assert.ok(labelled(view.render(), 'Cancel setup'));
    if (transition === 'replace') {
      view.auth.session = session('replacement-token');
      view.auth.sessionScope = {};
      assert.deepEqual(view.render(), []);
    } else if (transition === 'leave') {
      view.leave();
    } else {
      await labelled(view.render(), 'Cancel setup').onPress();
    }
    await tick();
    assert.deepEqual(view.discarded, [[subject, 'original-token', firstFactor]]);
    assert.equal(labelled(view.render(), 'Cancel setup'), undefined);
  }
});

test('a late enrollment is discarded and a successful verification survives a route exit', async () => {
  const discarded = [];
  const retired = createAuthenticatorSetup(async (id) => { discarded.push(id); });
  retired.close();
  assert.equal(retired.track('late'), false);
  assert.deepEqual(discarded, ['late']);

  const live = createAuthenticatorSetup(async (id) => { discarded.push(id); });
  live.track('verifying');
  const reply = Promise.withResolvers();
  const verify = live.verify((id) => { assert.equal(id, 'verifying'); return reply.promise; });
  live.close();
  assert.deepEqual(discarded, ['late']);
  reply.resolve();
  assert.equal(await verify, true);
  assert.deepEqual(discarded, ['late']);

  const uncertain = createAuthenticatorSetup(async (id) => { discarded.push(id); });
  uncertain.track('uncertain');
  const declined = Promise.withResolvers();
  const failed = uncertain.verify(() => declined.promise);
  uncertain.close();
  assert.deepEqual(discarded, ['late']);
  declined.reject(new Error('Connection interrupted'));
  await assert.rejects(failed, /Connection interrupted/);
  assert.deepEqual(discarded, ['late', 'uncertain']);
});

test('cleanup authenticates as the original reader and deletes only the exact unverified factor', async (t) => {
  const requests = [];
  let user = { id: subject, factors: [
    { id: firstFactor, status: 'verified', factor_type: 'totp' },
    { id: 'different-unverified', status: 'unverified', factor_type: 'totp' },
  ] };
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push([url, options.method ?? 'GET', options.headers.Authorization]);
    return options.method === 'DELETE' ? new Response(null, { status: 204 }) : Response.json(user);
  });
  const discard = () => discardAuthenticatorSetup(subject, 'original-token', firstFactor, 'https://auth.example.test', 'fixture-key');
  await discard();
  assert.deepEqual(requests, [['https://auth.example.test/auth/v1/user', 'GET', 'Bearer original-token']]);
  requests.length = 0;
  user = { ...user, id: 'unrelated-reader' };
  await assert.rejects(discard(), /Could not discard your authenticator setup/);
  assert.equal(requests.length, 1);
  requests.length = 0;
  user = { id: subject, factors: [{ id: firstFactor, status: 'unverified', factor_type: 'totp' }] };
  await discard();
  assert.deepEqual(requests, [
    ['https://auth.example.test/auth/v1/user', 'GET', 'Bearer original-token'],
    ['https://auth.example.test/auth/v1/factors/factor-first', 'DELETE', 'Bearer original-token'],
  ]);
});

test('Close works during enrollment and discards only the late, unfinished setup', async () => {
  const view = screen();
  const enrollment = Promise.withResolvers();
  view.auth.authenticatorSettings.enroll = () => enrollment.promise;
  view.render();
  await tick();
  labelled(view.render(), 'Authenticator name').onChangeText('My phone');
  labelled(view.render(), 'Add authenticator').onPress();
  const header = view.render().find(({ type }) => type === 'Header').props;
  assert.match(header.subtitle, /close now/i);
  header.onClose();
  assert.equal(view.dismissed, 1);
  view.leave();
  enrollment.resolve({ id: firstFactor, totp: { qr_code: '<svg />', secret: 'fixture-setup-key' } });
  await tick();
  assert.deepEqual(view.discarded, [[subject, 'original-token', firstFactor]]);
});

test('leaving a pending verification keeps the confirmed authenticator and avoids a stale list read', async () => {
  const view = screen();
  const verified = Promise.withResolvers();
  let reads = 0;
  view.auth.authenticatorSettings.list = async () => { reads++; return []; };
  view.auth.authenticatorSettings.verify = () => verified.promise;
  view.render();
  await tick();
  labelled(view.render(), 'Authenticator name').onChangeText('My phone');
  labelled(view.render(), 'Add authenticator').onPress();
  await tick();
  labelled(view.render(), 'Authenticator code').onChangeText('123456');
  labelled(view.render(), 'Verify and add authenticator').onPress();
  view.render().find(({ type }) => type === 'Header').props.onClose();
  assert.equal(view.dismissed, 1);
  view.leave();
  verified.resolve();
  await tick();
  assert.equal(reads, 1);
  assert.deepEqual(view.discarded, []);
});

test('closing during removal cannot refresh or recheck a replacement session', async () => {
  const view = screen();
  const removal = Promise.withResolvers();
  let refreshes = 0;
  let rechecks = 0;
  let current = true;
  view.auth.isCurrentSession = () => current;
  view.auth.client.auth = { refreshSession: async () => { refreshes++; return {}; } };
  view.auth.recheckMfa = () => { rechecks++; };
  view.auth.authenticatorSettings.list = async () => [{ id: firstFactor, status: 'verified', friendly_name: 'Home' }];
  view.auth.authenticatorSettings.remove = () => removal.promise;
  view.render();
  await tick();
  labelled(view.render(), 'Remove authenticator').onPress();
  labelled(view.render(), 'Confirm removal').onPress();
  view.render().find(({ type }) => type === 'Header').props.onClose();
  assert.equal(view.dismissed, 1);
  view.leave();
  current = false;
  removal.resolve();
  await tick();
  assert.deepEqual([refreshes, rechecks], [0, 0]);
});
