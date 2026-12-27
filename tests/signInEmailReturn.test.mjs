import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import * as emailChange from '../apps/mintea/lib/signInEmailChange.ts';

const source = new URL('../apps/mintea/app/(auth)/auth/email-change.tsx', import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(source, 'utf8'), {
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
});

const pending = { email: 'previous@example.test', pendingEmail: 'confirmed@example.test' };
const confirmed = { email: pending.pendingEmail, pendingEmail: null };
const confirmLink = 'mintea://auth/email-change?code=unused-fixture#redacted-fixture';
const expiredLink = 'mintea://auth/email-change#error_code=otp_expired&error_description=Private';
const profileIdentityHref = { pathname: '/(tabs)/settings', params: { section: 'profile', task: 'identity' } };
const tick = () => new Promise((resolve) => setImmediate(resolve));

function setup(platform = 'ios', { session = { user: { email: 'current@example.test' } }, status } = {}) {
  let checked;
  let effect;
  let afterRender;
  let auth = { session, sessionScope: {}, canChangeSignInEmail: Boolean(session) };
  const request = { current: null };
  const replies = [];
  const checks = [];
  const listeners = new Set();
  const destinations = [];
  const checkSignInEmail = (...args) => {
    checks.push(args);
    return Promise.resolve(replies.shift());
  };
  const jsx = (type, props) => ({ type, props });
  const modules = {
    react: {
      useState: () => [checked ?? null, (value) => { checked = value; }],
      useRef: () => request,
      useEffect: (start, deps) => {
        if (effect && deps.every((dep, index) => dep === effect.deps[index])) return;
        afterRender = () => {
          effect?.cleanup?.();
          effect = { deps, cleanup: start() };
        };
      },
    },
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
    'react-native': { Platform: { OS: platform } },
    'expo-linking': {
      addEventListener(type, listener) {
        assert.equal(type, 'url');
        listeners.add(listener);
        return { remove: () => listeners.delete(listener) };
      },
    },
    'expo-router': {
      useRouter: () => ({ replace: (destination) => destinations.push(destination) }),
      useLocalSearchParams: () => ({ status }),
    },
    '../../../components/auth/AuthFrame': Object.fromEntries(
      ['AuthButton', 'AuthFrame', 'AuthNotice', 'AuthResourceLinks'].map((name) => [name, name])),
    '../../../lib/appDestinations': { profileIdentityHref },
    '../../../lib/auth': { useAuth: () => ({ ...auth, checkSignInEmail }) },
    '../../../lib/signInEmailChange': emailChange,
  };
  const exports = {};
  new Function('require', 'exports', outputText)((name) => modules[name], exports);
  const flatten = (node) => Array.isArray(node) ? node.flatMap(flatten)
    : node?.props ? [node, ...flatten(node.props.children)] : [];
  return {
    checks, replies, listeners, destinations,
    render() {
      const tree = exports.default();
      afterRender?.();
      afterRender = undefined;
      const nodes = flatten(tree);
      return {
        title: tree.props.title, description: tree.props.description,
        notices: nodes.filter(({ type }) => type === 'AuthNotice').map(({ props }) => props.children).join(' '),
        button: (label) => nodes.find(({ type, props }) => type === 'AuthButton' && props.label === label)?.props,
      };
    },
    receive(url) {
      if (emailChange.isNativeEmailChangePath(url)) status = new URL(emailChange.emailChangeReturnPath(url), 'https://example.test').searchParams.get('status');
      for (const listener of listeners) listener({ url });
    },
    switchSession: () => { auth = { ...auth, sessionScope: {} }; },
    dispose: () => effect?.cleanup?.(),
  };
}

test('a second native confirmation clears the account check and waits for a new explicit check', async () => {
  const ui = setup();
  ui.replies.push(pending, confirmed);
  const initial = ui.render();
  assert.deepEqual(ui.checks, []);
  initial.button('Check this account').onPress();
  await tick();
  assert.match(ui.render().notices, /still has a pending email change/);

  ui.receive('mintea://auth/callback?code=unrelated-fixture');
  assert.match(ui.render().notices, /still has a pending email change/);
  assert.deepEqual(ui.checks, [[]]);
  ui.receive(confirmLink);
  const next = ui.render();
  assert.doesNotMatch(next.notices, /pending email change/);
  assert.deepEqual(ui.checks, [[]]);
  next.button('Check this account').onPress();
  await tick();
  assert.match(ui.render().notices, /no pending email change/);
  assert.doesNotMatch(ui.render().notices, /@example\.test/);
  assert.deepEqual(ui.checks, [[], []]);
  ui.dispose();
  assert.equal(ui.listeners.size, 0);
});

test('an older check for the same login cannot restore pending status after another native confirmation', async () => {
  const ui = setup('android');
  const older = Promise.withResolvers();
  ui.replies.push(older.promise, confirmed);
  ui.render().button('Check this account').onPress();
  ui.receive(confirmLink);
  ui.render().button('Check this account').onPress();
  await tick();
  assert.match(ui.render().notices, /no pending email change/);
  older.resolve(pending);
  await tick();
  assert.match(ui.render().notices, /no pending email change/);
});

test('a delayed native confirmation check cannot replace a newer session’s email status', async () => {
  const ui = setup();
  const older = Promise.withResolvers();
  ui.replies.push(older.promise, { email: 'new-reader@example.test', pendingEmail: null });
  ui.render().button('Check this account').onPress();
  const [oldListener] = ui.listeners;
  ui.switchSession();
  ui.render().button('Check this account').onPress();
  await tick();
  assert.match(ui.render().notices, /no pending email change/);
  oldListener({ url: confirmLink });
  older.resolve(pending);
  await tick();
  assert.match(ui.render().notices, /no pending email change/);
  assert.doesNotMatch(ui.render().notices, /new-reader@example\.test/);
  assert.deepEqual(ui.checks, [[], []]);
  assert.equal(ui.listeners.size, 1);
});

test('web return makes an explicit status check available without subscribing to native links', async () => {
  const ui = setup('web');
  ui.replies.push(confirmed);
  const initial = ui.render();
  assert.deepEqual(ui.checks, []);
  initial.button('Check this account').onPress();
  await tick();
  assert.match(ui.render().notices, /no pending email change/);
  assert.deepEqual(ui.checks, [[]]);
  assert.equal(ui.listeners.size, 0);
});

test('an unavailable return on web, iOS and Android shows the same safe help without checking a signed-in or signed-out account', () => {
  for (const platform of ['web', 'ios', 'android']) {
    for (const session of [null, { user: { email: 'unrelated@example.test' } }]) {
      const ui = setup(platform, { session, status: 'unavailable' });
      const result = ui.render();
      assert.match(result.title, /unavailable/);
      assert.match(result.description, /expired or already been used/);
      assert.doesNotMatch(result.description + result.notices, /unrelated@example\.test|Private|otp_expired/);
      assert.equal(result.button('Check this account'), undefined);
      assert.deepEqual(ui.checks, []);
      assert.deepEqual(ui.destinations, []);
      result.button(session ? 'Open Profile' : 'Continue to sign in').onPress();
      assert.deepEqual(ui.destinations, [session ? profileIdentityHref : '/(auth)/sign-in']);
    }
  }
});

test('a warm native failure hides the current account check and ignores its delayed result', async () => {
  for (const platform of ['ios', 'android']) {
    const ui = setup(platform);
    const delayed = Promise.withResolvers();
    ui.replies.push(delayed.promise);
    ui.render().button('Check this account').onPress();
    ui.receive(expiredLink);
    assert.match(ui.render().title, /unavailable/);
    delayed.resolve(pending);
    await tick();
    assert.equal(ui.render().notices, '');
    assert.deepEqual(ui.checks, [[]]);
    assert.deepEqual(ui.destinations, []);
  }
});
