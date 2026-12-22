import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

import { createAuthTask, validateAuthEmail } from '../apps/mintea/lib/authFlow.ts';
import * as catalog from '../apps/mintea/components/settings/settingsCatalog.ts';

const require = createRequire(import.meta.url);
const pass = ({ children }) => children;
const empty = () => null;

function load(component, modules) {
  const source = readFileSync(new URL('../apps/mintea/components/settings/' + component + '.tsx', import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  const exports = {};
  new Function('require', 'exports', outputText)((id) => modules[id] ?? require(id), exports);
  return exports[component];
}

function setup() {
  const authTask = createAuthTask();
  authTask.setUser('reader');
  const screen = { focused: true, busy: false, profile: { id: 'reader', display_name: 'Taylor', timezone: 'UTC' } };
  const session = { user: { id: 'reader', email: 'taylor@example.test', app_metadata: { provider: 'email' } } };
  const cooldown = {
    seconds: 0, canResend: () => cooldown.seconds === 0, start: () => { cooldown.seconds = 60; },
  };
  const buttons = new Map();
  const events = [];
  let pending;
  let position;
  const state = [];
  const useState = (initial) => {
    const slot = position++;
    if (!(slot in state)) state[slot] = initial;
    return [state[slot], (value) => { state[slot] = value; }];
  };
  const modules = {
    react: {
      useState, useRef: (value) => useState({ current: value })[0],
      useEffect: (setup) => setup(), useImperativeHandle: empty,
    },
    'react-native': {
      Platform: { OS: 'web' }, Text: pass,
      View: (props) => {
        if (props.onKeyDown) screen.key = props.onKeyDown;
        if (props.onLayout) screen.layout = props;
        return props.children;
      },
      Pressable: (props) => { buttons.set(props.accessibilityLabel, props); return props.children; },
    },
    'expo-router': { useIsFocused: () => screen.focused },
    '@mintea/core': { profileQuery: empty },
    '@expo/vector-icons/Ionicons': { __esModule: true, default: empty },
    '@tanstack/react-query': {
      onlineManager: { isOnline: () => !screen.offline },
      useIsMutating: () => Number(screen.busy),
      useQuery: () => ({ data: screen.profile, isPending: !screen.profile, isError: screen.error }),
      useQueryClient: () => ({ clear: () => events.push('clear') }),
      useMutation: (options) => {
        const [status, setStatus] = useState({});
        return { ...status, reset: () => setStatus({}), mutate(value) {
          assert.equal(options.networkMode, 'always');
          assert.equal(options.retry, false);
          assert.equal(options.meta.shareChanges, false);
          setStatus({ isPending: true });
          pending = options.mutationFn(value).then(() => {
            options.onSuccess?.();
            setStatus({ isSuccess: true });
          }, (error) => {
            options.onError?.(error);
            setStatus({ isError: true });
          }).finally(() => options.onSettled?.());
        } };
      },
    },
    '../../lib/authFlow': { validateAuthEmail },
    '../auth/useEmailCooldown': { useEmailCooldown: () => cooldown },
    '../../lib/auth': { useAuth: () => ({ session, authTask, client: {}, requestPasswordReset: async (email) => {
      events.push(email);
      if (screen.failReset) throw new Error('Private provider response');
    }, signOut: async () => {
      events.push('exit');
      if (screen.offline) throw new Error('private details');
      authTask.setUser(null);
    } }) },
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../ui': {
      Button: (props) => { buttons.set(props.label, props); return props.label; },
      ErrorNotice: ({ message }) => message, Card: pass, DecorativeIcon: empty, Divider: empty, Skeleton: empty,
    },
    './SettingsLinks': { SettingsDisclosure: ({ expanded, children }) =>
      !expanded ? null : typeof children === 'function' ? children(empty) : children, SettingsLinks: empty, SettingsHeading: pass },
    './settingsCatalog': catalog, './settingsDrafts': {}, './DeviceLockSettings': { DeviceLockSettings: empty },
    './PushNotificationSettings': { PushNotificationSettings: empty },
  };
  modules['./PasswordSettings'] = { PasswordSettings: load('PasswordSettings', modules) };
  modules['./SessionSettings'] = { SessionSettings: load('SessionSettings', modules) };
  const Profile = load('ProfileSettings', modules);
  const Access = load('AccessSettings', modules);
  return {
    screen, buttons, events, authTask, user: session.user, cooldown,
    settled: () => pending,
    press: (name) => buttons.get(name).onPress(),
    render({ access = false, hasDrafts = false, topic } = {}) {
      position = 0;
      buttons.clear();
      screen.key = undefined;
      screen.layout = undefined;
      return renderToStaticMarkup(createElement(access ? Access : Profile, {
        hasDrafts, revealSession: (node) => { screen.revealed = node; }, topic: topic ?? (access ? 'session' : 'identity'), onTopic: (topic) => { screen.topic = topic; },
      }));
    },
  };
}

test('a password shortcut never sends an email until a user requests one and honors the cooldown', async () => {
  const ui = setup();
  const render = () => ui.render({ access: true, topic: 'password' });
  assert.match(render(), /taylor@example.test.*reset link.*this browser.*authenticator/);
  assert.deepEqual(ui.events, []);
  ui.press('Send reset link');
  ui.press('Send reset link');
  await ui.settled();
  assert.match(render(), /Check your inbox/);
  assert.equal(ui.buttons.get('Resend in 60s').disabled, true);
  ui.press('Resend in 60s');
  assert.deepEqual(ui.events, ['taylor@example.test']);
  ui.cooldown.seconds = 0;
  render();
  ui.press('Resend reset link');
  await ui.settled();
  assert.deepEqual(ui.events, ['taylor@example.test', 'taylor@example.test']);
});

test('reset is unavailable for Google-only accounts and never queues stale requests or shows provider errors', async () => {
  const ui = setup();
  const render = () => ui.render({ access: true, topic: 'password' });
  ui.user.app_metadata = { providers: ['google'] };
  assert.match(render(), /Manage your Google password/);
  assert.equal(ui.buttons.has('Send reset link'), false);
  ui.user.identities = [{ provider: 'email' }];
  assert.match(render(), /Google password.*reset link/);
  ui.screen.offline = true;
  ui.press('Send reset link');
  await ui.settled();
  assert.match(render(), /Connect to the internet/);
  assert.deepEqual(ui.events, []);
  ui.screen.offline = false;
  ui.screen.failReset = true;
  ui.press('Send reset link');
  await ui.settled();
  assert.match(render(), /Couldn’t send a reset link/);
  assert.doesNotMatch(render(), /Private provider response/);
  assert.equal(ui.buttons.get('Send reset link').disabled, false);
  assert.deepEqual(ui.events, ['taylor@example.test']);
});

test('Apple sign-in guidance keeps email recovery separate from provider passwords', () => {
  const ui = setup();
  const render = () => ui.render({ access: true, topic: 'password' });
  ui.user.app_metadata = { provider: 'apple' };
  assert.match(render(), /Manage your Apple password/);
  assert.doesNotMatch(render(), /Forgot your password/);
  assert.equal(ui.buttons.has('Send reset link'), false);
  ui.user.identities = [{ provider: 'email' }, { provider: 'google' }];
  assert.match(render(), /Manage your Google password.*Manage your Apple password.*request a reset link/);
  assert.equal(ui.buttons.has('Send reset link'), true);
  assert.deepEqual(ui.events, []);
});

test('Profile always offers both actions once, including pending, failed and stale profile reads', () => {
  const ui = setup();
  for (const result of [
    { profile: ui.screen.profile }, { profile: undefined }, { profile: undefined, error: true },
    { profile: { id: 'previous', display_name: 'Previous owner' }, error: false },
  ]) {
    Object.assign(ui.screen, result);
    const text = ui.render();
    assert.equal(text.split('taylor@example.test').length, 2);
    assert.doesNotMatch(text, /Previous owner/);
    assert.deepEqual([...ui.buttons.keys()], ['Switch account', 'Sign out']);
    assert.deepEqual(ui.events, []);
  }
  ui.screen.busy = true;
  ui.render();
  assert.equal(ui.buttons.get('Sign out').disabled, true);
  assert.equal(ui.buttons.get('Switch account').disabled, true);
});

test('Profile and Access reveal the entire decision on layout, including when its height changes', () => {
  for (const access of [false, true]) {
    const ui = setup();
    ui.render({ access });
    assert.equal(ui.screen.layout, undefined);
    ui.press('Switch account');
    ui.render({ access });
    const decision = ui.screen.layout;
    decision.ref.current = { height: 140 };
    decision.onLayout();
    assert.equal(ui.screen.revealed, decision.ref.current);
    decision.ref.current = { height: 200 };
    decision.onLayout();
    assert.equal(ui.screen.revealed, decision.ref.current);
    ui.press('Cancel');
    ui.render({ access });
    assert.equal(ui.screen.layout, undefined);
    assert.deepEqual(ui.events, []);
  }
});

test('switching accounts requires confirmation and cancels with Escape or loss of focus', () => {
  const ui = setup();
  ui.render();
  ui.press('Switch account');
  assert.equal(ui.screen.topic, null);
  assert.match(ui.render({ hasDrafts: true }), /Switch accounts\?.*unsaved settings drafts/);
  assert.deepEqual(ui.events, []);
  ui.screen.key({ key: 'Escape', isComposing: true });
  assert.match(ui.render(), /Switch accounts\?/);
  ui.screen.key({ key: 'Escape', preventDefault: empty, stopPropagation: empty });
  assert.doesNotMatch(ui.render(), /Switch accounts\?/);
  ui.press('Sign out');
  assert.match(ui.render(), /Sign out of Mintea\?/);
  ui.screen.focused = false;
  ui.render();
  ui.screen.focused = true;
  assert.doesNotMatch(ui.render(), /Sign out of Mintea\?/);
  assert.deepEqual(ui.events, []);
});

test('Profile and Access share the same single-submit exit with safe retry and the intended sign-in prompt', async () => {
  for (const access of [false, true]) {
    for (const [name, status] of [['Sign out', 'signed-out'], ['Switch account', 'switch-account']]) {
      const ui = setup();
      ui.render({ access });
      ui.press(name);
      ui.render({ access });
      ui.screen.offline = true;
      ui.press(name);
      ui.press(name);
      assert.deepEqual(ui.events, ['exit']);
      ui.render({ access });
      assert.equal(ui.buttons.get('Cancel').disabled, true);
      await ui.settled();
      const failed = ui.render({ access });
      assert.match(failed, /Couldn’t sign out/);
      assert.doesNotMatch(failed, /private details/);
      assert.equal(ui.authTask.signInStatus(), null);
      assert.deepEqual(ui.events, ['exit']);
      ui.screen.offline = false;
      ui.press(name);
      await ui.settled();
      assert.deepEqual(ui.events, ['exit', 'exit', 'clear']);
      assert.equal(ui.authTask.signInStatus(), status);
    }
  }
});
