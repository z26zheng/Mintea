import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import * as react from 'react';
import * as jsxRuntime from 'react/jsx-runtime';
import ts from 'typescript';
import * as emailChange from '../apps/mintea/lib/signInEmailChange.ts';
import { mountDomFixture } from './support/mountDomFixture.mjs';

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

function loadScreen(modules) {
  const exports = {};
  new Function('require', 'exports', outputText)((name) => modules[name], exports);
  return exports.default;
}

function setup(platform = 'ios', { session = { user: { email: 'current@example.test' } }, status } = {}) {
  let checked;
  let focused = true;
  let effectIndex;
  let afterRender;
  const effects = [];
  let auth = { session, sessionScope: {}, canChangeSignInEmail: Boolean(session) };
  const request = { current: null };
  const replies = [];
  const checks = [];
  const listeners = new Set();
  const announcements = [];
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
        const index = effectIndex++;
        const effect = effects[index];
        if (effect && deps.every((dep, dependencyIndex) => dep === effect.deps[dependencyIndex])) return;
        afterRender.push(() => {
          effect?.cleanup?.();
          effects[index] = { deps, cleanup: start() };
        });
      },
    },
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
    'react-native': {
      Platform: { OS: platform }, Text: 'Text',
      AccessibilityInfo: { announceForAccessibility: (message) => announcements.push(message) },
    },
    'expo-linking': {
      addEventListener(type, listener) {
        assert.equal(type, 'url');
        listeners.add(listener);
        return { remove: () => listeners.delete(listener) };
      },
    },
    'expo-router': {
      useIsFocused: () => focused,
      useRouter: () => ({ replace: (destination) => destinations.push(destination) }),
      useLocalSearchParams: () => ({ status }),
    },
    '../../../components/auth/AuthFrame': Object.fromEntries(
      ['AuthButton', 'AuthFrame', 'AuthNotice', 'AuthResourceLinks'].map((name) => [name, name])),
    '../../../lib/appDestinations': { profileIdentityHref },
    '../../../lib/auth': { useAuth: () => ({ ...auth, checkSignInEmail }) },
    '../../../lib/signInEmailChange': emailChange,
  };
  const Screen = loadScreen(modules);
  const flatten = (node) => Array.isArray(node) ? node.flatMap(flatten)
    : node?.props ? [node, ...flatten(node.props.children)] : [];
  return {
    announcements, checks, replies, listeners, destinations,
    render() {
      effectIndex = 0;
      afterRender = [];
      const tree = Screen();
      for (const step of afterRender) step();
      const nodes = flatten(tree);
      const statusText = nodes.find(({ type }) => type === 'Text')?.props;
      return {
        title: tree.props.title, description: tree.props.description, statusText,
        notices: [...nodes.filter(({ type }) => type === 'AuthNotice').map(({ props }) => props.children), statusText?.children]
          .filter(Boolean).join(' '),
        button: (label) => nodes.find(({ type, props }) => type === 'AuthButton' && props.label === label)?.props,
      };
    },
    receive(url) {
      if (emailChange.isNativeEmailChangePath(url)) status = new URL(emailChange.emailChangeReturnPath(url), 'https://example.test').searchParams.get('status');
      for (const listener of listeners) listener({ url });
    },
    switchSession: () => { auth = { ...auth, sessionScope: {} }; },
    setFocused: (value) => { focused = value; },
    dispose: () => effects.forEach((effect) => effect.cleanup?.()),
  };
}

test('a second native confirmation clears the account check and waits for a new explicit check', async () => {
  const ui = setup();
  ui.replies.push(pending, confirmed);
  const initial = ui.render();
  assert.deepEqual(ui.checks, []);
  initial.button('Check this account').onPress();
  await tick();
  const waiting = ui.render();
  assert.match(waiting.notices, /still has a pending email change/);
  assert.deepEqual(ui.announcements, [waiting.statusText.children]);
  assert.equal(waiting.statusText['aria-live'], undefined);
  assert.equal(waiting.statusText.accessibilityLiveRegion, undefined);

  ui.receive('mintea://auth/callback?code=unrelated-fixture');
  assert.match(ui.render().notices, /still has a pending email change/);
  assert.equal(ui.announcements.length, 1);
  assert.deepEqual(ui.checks, [[]]);
  ui.receive(confirmLink);
  const next = ui.render();
  assert.doesNotMatch(next.notices, /pending email change/);
  assert.deepEqual(ui.checks, [[]]);
  next.button('Check this account').onPress();
  await tick();
  const done = ui.render();
  assert.match(done.notices, /no pending email change/);
  assert.doesNotMatch(ui.render().notices, /@example\.test/);
  assert.deepEqual(ui.announcements, [waiting.statusText.children, done.statusText.children]);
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
  const done = ui.render();
  assert.match(done.notices, /no pending email change/);
  assert.equal(done.statusText.accessibilityLiveRegion, 'polite');
  assert.equal(done.statusText['aria-live'], undefined);
  assert.deepEqual(ui.announcements, []);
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
  const done = ui.render();
  assert.match(done.notices, /no pending email change/);
  assert.doesNotMatch(ui.render().notices, /new-reader@example\.test/);
  assert.deepEqual(ui.announcements, [done.statusText.children]);
  assert.deepEqual(ui.checks, [[], []]);
  assert.equal(ui.listeners.size, 1);
});

test('VoiceOver ignores a check after leaving the screen and announces a new error once', async () => {
  const ui = setup();
  const old = Promise.withResolvers();
  ui.replies.push(old.promise);
  ui.render().button('Check this account').onPress();
  ui.setFocused(false);
  assert.equal(ui.render().statusText, undefined);
  old.resolve(pending);
  await tick();
  ui.setFocused(true);
  assert.equal(ui.render().statusText.children, '');
  assert.deepEqual(ui.announcements, []);

  ui.replies.push(Promise.reject(new Error('Fixture check failed')));
  ui.render().button('Check this account').onPress();
  await tick();
  const failure = ui.render();
  assert.match(failure.notices, /Couldn’t check this account/);
  assert.match(failure.statusText.className, /border-red-200/);
  ui.render();
  ui.setFocused(false);
  ui.render();
  ui.setFocused(true);
  assert.equal(ui.render().statusText.children, '');
  assert.deepEqual(ui.announcements, [failure.statusText.children]);

  const leaving = Promise.withResolvers();
  ui.replies.push(leaving.promise);
  ui.render().button('Check this account').onPress();
  ui.render().button('Open Profile').onPress();
  leaving.resolve(confirmed);
  await tick();
  assert.deepEqual(ui.destinations, [profileIdentityHref]);
  assert.equal(ui.render().statusText.children, '');
  assert.deepEqual(ui.announcements, [failure.statusText.children]);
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

test('the web check updates one live region and keeps keyboard focus on the current control', async (t) => {
  const { root, document, visibleNodes } = mountDomFixture(t);
  const { act, createElement } = react;
  const first = Promise.withResolvers();
  const second = Promise.withResolvers();
  const answers = [first.promise, second.promise];
  const presses = new Map();
  const auth = { session: { user: {} }, sessionScope: {}, canChangeSignInEmail: true, checkSignInEmail: () => answers.shift() };
  const Screen = loadScreen({
    react, 'react/jsx-runtime': jsxRuntime,
    'react-native': {
      Platform: { OS: 'web' }, Text: ({ accessibilityLiveRegion, ...props }) => {
        assert.equal(accessibilityLiveRegion, undefined);
        return createElement('p', props);
      },
    },
    'expo-router': { useIsFocused: () => true, useRouter: () => ({}), useLocalSearchParams: () => ({}) },
    '../../../components/auth/AuthFrame': {
      AuthFrame: ({ children }) => createElement('main', null, children),
      AuthButton: ({ label, onPress, disabled, loading }) => {
        presses.set(label, onPress);
        return createElement('button', { disabled: disabled || loading }, label);
      },
      AuthNotice: ({ children }) => createElement('p', null, children), AuthResourceLinks: () => null,
    },
    '../../../lib/auth': { useAuth: () => auth },
    '../../../lib/appDestinations': { profileIdentityHref }, '../../../lib/signInEmailChange': emailChange,
  });
  const regions = () => visibleNodes().filter((node) => node.getAttribute('aria-live') === 'polite');
  const button = (label) => visibleNodes().find((node) => node.tagName === 'BUTTON' && node.textContent === label);
  await act(() => root.render(createElement(Screen)));
  const [region] = regions();
  assert.equal(region.textContent, '');
  assert.equal(region.getAttribute('aria-atomic'), 'true');
  const check = button('Check this account');
  check.focus();
  await act(() => presses.get('Check this account')());
  await act(() => presses.get('Check this account')());
  assert.equal(answers.length, 1);
  assert.equal(check.getAttribute('disabled'), null);
  assert.equal(document.activeElement, check);
  assert.match(region.textContent, /Checking this account/);
  await act(async () => first.resolve(pending));
  assert.deepEqual(regions(), [region]);
  assert.match(region.textContent, /still has a pending email change/);
  assert.equal(document.activeElement, check);

  await act(() => presses.get('Check this account')());
  const profile = button('Open Profile');
  profile.focus();
  await act(async () => second.resolve(confirmed));
  assert.deepEqual(regions(), [region]);
  assert.match(region.textContent, /no pending email change/);
  assert.equal(document.activeElement, profile);
});

test('an unavailable return on web, iOS and Android shows the same safe help without checking a signed-in or signed-out account', () => {
  for (const platform of ['web', 'ios', 'android']) {
    for (const session of [null, { user: { email: 'unrelated@example.test' } }]) {
      const ui = setup(platform, { session, status: 'unavailable' });
      const result = ui.render();
      assert.match(result.title, /unavailable/);
      assert.match(result.description, /expired or already been used/);
      assert.match(result.description, /Settings → Access → Sign-in email and choose Check email status before requesting new links/);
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
    assert.deepEqual(ui.announcements, []);
    assert.deepEqual(ui.checks, [[]]);
    assert.deepEqual(ui.destinations, []);
  }
});
