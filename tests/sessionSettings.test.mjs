import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { createElement, isValidElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

import { CONFIRMATION_RESEND_DELAY_MS, createAuthTask, sessionExitCopy, validateAuthEmail } from '../apps/mintea/lib/authFlow.ts';
import { canLockDeviceNow } from '../apps/mintea/lib/deviceLockState.ts';
import * as catalog from '../apps/mintea/components/settings/settingsCatalog.ts';
import * as mutations from '../apps/mintea/components/settings/settingsMutations.ts';

const require = createRequire(import.meta.url);
const pass = ({ children }) => children;
const empty = () => null;
const palette = JSON.parse(readFileSync(new URL('../apps/mintea/lib/palette.json', import.meta.url), 'utf8'));

function load(component, modules, path = '../apps/mintea/components/settings/' + component + '.tsx') {
  const source = readFileSync(new URL(path, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  const exports = {};
  new Function('require', 'exports', outputText)((id) => modules[id] ?? require(id), exports);
  return exports[component];
}

function setup(platform = 'web') {
  const authTask = createAuthTask();
  authTask.setUser('reader');
  const screen = { messages: new Map(), focused: true, busy: false, pendingKeys: [], disclosureControls: new Map(), width: 390, fontScale: 1,
    profile: { id: 'reader', display_name: 'Taylor', timezone: 'UTC' } };
  const session = { user: { id: 'reader', email: 'taylor@example.test', app_metadata: { provider: 'email' } } };
  const scope = {};
  let sessionScope = scope;
  class AuthActionError extends Error {}
  const buttons = new Map();
  const events = [];
  let pending;
  let position;
  const state = [];
  const isMutating = (filters) => [
    ...(screen.busy ? [['settings']] : []), ...screen.pendingKeys,
  ].filter((mutationKey) => filters.mutationKey.every((value, i) => mutationKey[i] === value) &&
    (!filters.predicate || filters.predicate({ options: { mutationKey }, state: {} }))).length;
  const useState = (initial) => {
    const slot = position++;
    if (!(slot in state)) state[slot] = typeof initial === 'function' ? initial() : initial;
    return [state[slot], (value) => {
      if (!Object.is(state[slot], value)) screen.changed = true;
      state[slot] = value;
    }];
  };
  const modules = {
    react: {
      useId: () => 'session-choice', useState, useRef: (value) => useState({ current: value })[0],
      useEffect: (setup) => setup(),
      useImperativeHandle(ref, getTarget) { if (ref) screen.getEntryTarget = getTarget; },
    },
    'react-native': {
      Platform: { OS: platform }, Text: (props) => {
        if (props.accessibilityRole === 'header' && props['aria-level'] === 3 && props.ref) {
          props.ref.current = { label: props.children, tabIndex: props.tabIndex, focus() { screen.confirmationFocused = true; } };
        }
        if (props.nativeID) screen.messages.set(props.nativeID, props);
        return props.children;
      },
      useWindowDimensions: () => ({ width: screen.width, height: screen.height ?? 812, fontScale: screen.fontScale }),
      BackHandler: { addEventListener: (_event, handler) => {
        screen.back = handler;
        return { remove: () => { if (screen.back === handler) screen.back = undefined; } };
      } },
      AccessibilityInfo: { sendAccessibilityEvent: empty },
      View: (props) => {
        if (props.onKeyDown) screen.key = props.onKeyDown;
        if (props.nativeID === 'profile-session-actions') screen.sessionActions = props;
        if (props.testID === 'settings-identity-card') screen.identityCard = props;
        if (props.testID === 'settings-identity-text-scale') screen.identityTextScale = props;
        else if (props.testID === 'settings-identity-content') screen.identityContent = props;
        else if (props.onLayout) screen.layout = props;
        if (props.onAccessibilityEscape) screen.accessibilityEscape = props.onAccessibilityEscape;
        return props.children;
      },
      Pressable: (props) => {
        if (props.ref) props.ref.current = { label: props.accessibilityLabel, focus: empty };
        buttons.set(props.accessibilityLabel, props);
        return props.children;
      },
    },
    'expo-router': { useIsFocused: () => screen.focused },
    '@mintea/core': { profileQuery: empty },
    '@expo/vector-icons/Ionicons': { __esModule: true, default: empty },
    '@tanstack/react-query': {
      onlineManager: { isOnline: () => !screen.offline },
      useIsMutating: isMutating,
      useQuery: () => ({ data: screen.profile, isPending: !screen.profile, isError: screen.error, isPlaceholderData: screen.placeholder }),
      useQueryClient: () => ({ clear: () => events.push('clear'), isMutating }),
      useMutation: (options) => {
        const [status, setStatus] = useState({});
        return { ...status, reset: () => setStatus({}), mutate(value) {
          assert.equal(options.networkMode, 'always');
          assert.equal(options.retry, false);
          assert.equal(options.meta.shareChanges, false);
          setStatus({ isPending: true });
          screen.pendingKeys.push(options.mutationKey);
          pending = options.mutationFn(value).then(() => {
            options.onSuccess?.();
            setStatus({ isSuccess: true });
          }, (error) => {
            options.onError?.(error);
            setStatus({ isError: true, error });
          }).finally(() => {
            screen.pendingKeys.splice(screen.pendingKeys.indexOf(options.mutationKey), 1);
            options.onSettled?.();
          });
        } };
      },
    },
    '../../lib/useInlineFocus': { useInlineFocus: () => {
      const [intent] = useState({ key: null });
      return {
        request: (key) => { intent.key = screen.requestedFocus = key; },
        target: (key) => (node) => {
          if (!node || intent.key !== key) return;
          screen.resultFocus = key;
          intent.key = screen.requestedFocus = null;
        },
        cancel: () => {
          if (intent.key === screen.requestedFocus) screen.requestedFocus = null;
          intent.key = null;
        },
      };
    } },
    '../../lib/authFlow': { sessionExitCopy, validateAuthEmail },
    '../../lib/deviceLock': { useDeviceLock: () => platform === 'web' ? null : screen.deviceLock ?? null },
    '../../lib/deviceLockState': { canLockDeviceNow },
    '../../lib/auth': { AuthActionError, useAuth: () => ({ session, sessionScope, authTask, client: {}, mfaStatus: 'ready', requestPasswordReset: async (email) => {
      events.push(email);
      await screen.resetWait;
      if (screen.throttleReset) throw Object.assign(new AuthActionError('Try later'), { retryHint: 'email-cooldown' });
      if (screen.failReset) throw new Error('Private provider response');
    }, dismissExitWarning: () => { events.push('dismiss'); }, signOut: async () => {
      events.push('exit');
      await screen.signOutWait;
      if (screen.offline) throw new Error('private details');
      authTask.setUser(null);
    }, signOutOtherSessions: async () => {
      events.push('other sessions');
      await screen.otherSessionsWait;
      if (screen.failOtherSessions) throw new Error('Private provider response');
    } }) },
    '../../lib/theme': { palette, useTheme: () => ({ colors: {}, isDark: screen.isDark }) },
    '../overview/MonthlyCards': { LeafContours: empty },
    '../ui': {
      Button: (props) => { buttons.set(props.label, props); return props.label; },
      ErrorNotice: ({ message }) => message, Card: pass, DecorativeIcon: empty, Divider: empty, Skeleton: empty,
    },
    './HouseholdPlanSettings': { HouseholdPlanSettings: empty },
    './SettingsLinks': { SettingsDisclosure: ({ label, expanded, children, ...props }) => {
      screen.disclosures.push(label);
      screen.disclosureControls.set(label, props);
      return !expanded ? null : typeof children === 'function' ? children(empty) : children;
    }, SettingsLinks: empty, SettingsHeading: pass },
    './settingsCatalog': catalog, './settingsDrafts': {}, './settingsMutations': mutations,
    './DeclarationSettings': { DeclarationSettings: empty },
    './DeviceLockSettings': { DeviceLockSettings: empty },
    './SignInEmailSettings': { SignInEmailSettings: empty },
    './PushNotificationSettings': { PushNotificationSettings: empty },
  };
  modules['../auth/useEmailCooldown'] = { useEmailCooldown: load('useEmailCooldown', {
    react: { ...modules.react, useSyncExternalStore: (_subscribe, read) => read(),
      useCallback: (callback) => callback, useEffect: (effect) => { if (screen.runCooldown) effect(); } },
    '../../lib/auth': modules['../../lib/auth'],
    '../../lib/authFlow': { CONFIRMATION_RESEND_DELAY_MS },
  }, '../apps/mintea/components/auth/useEmailCooldown.ts') };
  modules['./PasswordSettings'] = { PasswordSettings: load('PasswordSettings', modules) };
  modules['./OtherSessionsSettings'] = { OtherSessionsSettings: load('OtherSessionsSettings', modules) };
  modules['./LockMinteaButton'] = { LockMinteaButton: load('LockMinteaButton', modules) };
  const SessionSettings = load('SessionSettings', modules);
  modules['./SessionSettings'] = { SessionSettings };
  const Profile = load('ProfileSettings', modules);
  const Access = load('AccessSettings', modules);
  const DeviceLock = load('DeviceLockSettings', modules);
  return {
    screen, buttons, events, authTask, user: session.user,
    remount(nextScope = scope) { state.length = 0; sessionScope = nextScope; },
    settled: () => pending,
    press: (name) => buttons.get(name).onPress(),
    renderSessionTree() {
      position = 0;
      return SessionSettings({ hasDrafts: false });
    },
    renderInvitationSwitch(confirmation) {
      position = 0;
      buttons.clear();
      return renderToStaticMarkup(createElement(SessionSettings, { hasDrafts: false, invitationSwitch: confirmation }));
    },
    renderAlertSwitch() {
      position = 0;
      buttons.clear();
      return renderToStaticMarkup(createElement(SessionSettings, { hasDrafts: true, alertPreferencesSwitch: true }));
    },
    renderDeviceLock() {
      position = 0;
      buttons.clear();
      screen.disclosures = [];
      return renderToStaticMarkup(createElement(DeviceLock, { topic: 'device', onTopic: empty }));
    },
    render({ access = false, hasDrafts = false, topic, targetRef } = {}) {
      position = 0;
      buttons.clear();
      screen.disclosures = [];
      screen.disclosureControls.clear();
      screen.key = undefined;
      screen.accessibilityEscape = undefined;
      screen.layout = undefined;
      return renderToStaticMarkup(createElement(access ? Access : Profile, {
        hasDrafts, targetRef, revealSession: (node) => { screen.revealed = node; }, topic: topic ?? (access ? 'session' : 'identity'), onTopic: (topic) => { screen.topic = topic; },
      }));
    },
  };
}

test('Profile and device settings offer one-tap locking only for the current enabled native reader', () => {
  for (const platform of ['ios', 'android', 'web']) {
    for (const place of ['profile', 'device settings']) {
      const ui = setup(platform);
      ui.screen.width = 320;
      ui.screen.fontScale = 1.5;
      const requests = [];
      const current = { userId: 'reader', preference: 'on', privacyReady: true, canAuthenticate: true,
        appState: 'active', busy: null, locked: false, lockNow: (userId) => { requests.push(userId); return true; } };
      const render = () => place === 'profile' ? ui.render({ hasDrafts: true }) : ui.renderDeviceLock();
      for (const unavailable of [
        { preference: 'off' }, { userId: 'older-reader' }, { canAuthenticate: false }, { privacyReady: false },
      ]) {
        ui.screen.deviceLock = { ...current, ...unavailable };
        assert.doesNotMatch(render(), /Lock Mintea/);
      }

      ui.screen.deviceLock = current;
      const enabled = render();
      if (platform === 'web') {
        assert.doesNotMatch(enabled, /Lock Mintea/);
        continue;
      }
      if (place === 'profile') assert.match(enabled, /Switch account.*Sign out.*Lock Mintea/s);
      else assert.match(enabled, /Lock Mintea.*Turn off device lock/s);
      const button = ui.buttons.get('Lock Mintea');
      assert.equal(button.disabled, false);
      if (place === 'profile') assert.match(button.className, /w-full/);
      button.onPress();
      assert.deepEqual(requests, ['reader']);
      assert.deepEqual(ui.events, []);
    }
  }
});

test('switching from Alerts needs a second action and only asks for Preferences after sign-out', async () => {
  for (const platform of ['web', 'ios', 'android']) {
    const ui = setup(platform);
    ui.renderAlertSwitch();
    assert.deepEqual([...ui.buttons.keys()], ['Switch account']);
    ui.press('Switch account');
    assert.match(ui.renderAlertSwitch(), /Switch accounts\?.*taylor@example\.test.*open Alerts preferences/s);
    ui.press('Cancel');
    ui.renderAlertSwitch();
    assert.deepEqual(ui.events, []);
    ui.press('Switch account');
    ui.renderAlertSwitch();
    ui.press('Switch account');
    await ui.settled();
    assert.deepEqual(ui.events, ['exit', 'clear']);
    assert.equal(ui.authTask.peek(), null);
    ui.authTask.rememberGuarded('/notifications', platform === 'web' ? { pathname: '/notifications', search: '?pane=preferences' } : undefined);
    ui.authTask.setUser('new');
    assert.deepEqual(ui.authTask.take('new'), { kind: 'alert-preferences' });
  }
});

test('Family invitations offer one switch action, explain the handoff, and require confirmation', async () => {
  for (const platform of ['web', 'android']) {
    const ui = setup(platform);
    let attempts = 0;
    const render = (enabled = true) => ui.renderInvitationSwitch({ enabled, confirm: async () => {
      if (++attempts === 1) throw new Error('Private storage error');
    } });
    render(false);
    assert.equal(ui.buttons.get('Switch account').disabled, true);
    assert.equal(ui.buttons.has('Sign out'), false);
    render();
    ui.press('Switch account');
    const confirmation = render();
    assert.match(confirmation, /keep this invitation so you can review it after signing in/);
    assert.doesNotMatch(confirmation, /taylor@example\.test/);
    ui.press('Cancel');
    assert.doesNotMatch(render(), /keep this invitation/);
    assert.equal(attempts, 0);

    ui.press('Switch account');
    render();
    ui.press('Switch account');
    await ui.settled();
    assert.match(render(), platform === 'web' ? /Sign-out hasn’t been confirmed/ : /Couldn’t sign out/);
    assert.deepEqual(ui.events, []);
    ui.press('Switch account');
    await ui.settled();
    assert.equal(attempts, 2);
    assert.deepEqual(ui.events, ['clear']);
  }
});

test('a password shortcut sends only on request and reopening Access honors the initiating session’s resend window', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000 });
  const ui = setup();
  const render = () => ui.render({ access: true, topic: 'password' });
  assert.match(render(), /taylor@example\.test.*change your Mintea password.*Stay signed in.*this browser.*authenticator/);
  assert.deepEqual(ui.events, []);
  ui.press('Email me a reset link');
  ui.press('Email me a reset link');
  await ui.settled();
  assert.match(render(), /Check your inbox/);
  assert.equal(ui.buttons.get('Resend in 60s').disabled, true);
  assert.match(ui.buttons.get('Resend in 60s').accessibilityLabel, /60 seconds/);
  ui.press('Resend in 60s');
  assert.deepEqual(ui.events, ['taylor@example.test']);
  t.mock.timers.tick(10_000);
  ui.remount();
  assert.match(render(), /Check your inbox/);
  assert.equal(ui.buttons.get('Resend in 50s').disabled, true);
  t.mock.timers.tick(50_000);
  ui.remount();
  render();
  ui.press('Resend reset link');
  await ui.settled();
  assert.deepEqual(ui.events, ['taylor@example.test', 'taylor@example.test']);
  ui.remount({});
  assert.doesNotMatch(render(), /Reset link requested|Resend/);
  assert.equal(ui.buttons.get('Email me a reset link').disabled, false);
  t.mock.timers.tick(60_000);
  ui.remount();
  render();
  ui.screen.failReset = true;
  ui.press('Resend reset link');
  await ui.settled();
  assert.match(render(), /Couldn’t send a reset link/);
  ui.remount();
  assert.doesNotMatch(render(), /Reset link requested/);
});

test('a reset countdown reopened in its last second enables Resend without another action', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: 1_000 });
  const ui = setup();
  const render = () => ui.render({ access: true, topic: 'password' });
  render();
  ui.press('Email me a reset link');
  await ui.settled();
  t.mock.timers.tick(CONFIRMATION_RESEND_DELAY_MS - 250);
  ui.remount();
  ui.screen.runCooldown = true;
  render();
  assert.equal(ui.buttons.get('Resend in 1s').disabled, true);
  ui.screen.changed = false;
  t.mock.timers.tick(1_000);
  // React skips a render if the state setter receives the same value.
  if (ui.screen.changed) render();
  assert.equal(ui.buttons.get('Resend reset link')?.disabled, false);
  assert.deepEqual(ui.events, ['taylor@example.test']);
});

test('the last second of a rejected reset releases the button without claiming an email was sent', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: 1_000 });
  const ui = setup();
  ui.screen.throttleReset = true;
  const render = () => ui.render({ access: true, topic: 'password' });
  render();
  ui.press('Email me a reset link');
  await ui.settled();
  t.mock.timers.tick(CONFIRMATION_RESEND_DELAY_MS - 250);
  ui.remount();
  ui.screen.runCooldown = true;
  assert.doesNotMatch(render(), /Reset link requested/);
  assert.equal(ui.buttons.get('Resend in 1s').disabled, true);
  ui.screen.changed = false;
  t.mock.timers.tick(1_000);
  if (ui.screen.changed) render();
  assert.equal(ui.buttons.get('Email me a reset link')?.disabled, false);
  assert.deepEqual(ui.events, ['taylor@example.test']);
});

test('unverified Google-only accounts cannot request setup and stale requests never queue or show provider errors', async () => {
  const ui = setup();
  const render = () => ui.render({ access: true, topic: 'password' });
  ui.user.app_metadata = { providers: ['google'] };
  assert.match(render(), /Manage your Google password/);
  assert.equal(ui.buttons.has('Email me a reset link'), false);
  ui.user.identities = [{ provider: 'email' }];
  assert.match(render(), /Google password.*reset link/);
  ui.screen.offline = true;
  ui.press('Email me a reset link');
  await ui.settled();
  assert.match(render(), /Connect to the internet/);
  assert.deepEqual(ui.events, []);
  ui.screen.offline = false;
  ui.screen.failReset = true;
  ui.press('Email me a reset link');
  await ui.settled();
  assert.match(render(), /Couldn’t send a reset link/);
  assert.doesNotMatch(render(), /Private provider response/);
  assert.equal(ui.buttons.get('Email me a reset link').disabled, false);
  assert.deepEqual(ui.events, ['taylor@example.test']);
});

test('Apple sign-in guidance keeps email recovery separate from provider passwords', () => {
  const ui = setup();
  const render = () => ui.render({ access: true, topic: 'password' });
  ui.user.app_metadata = { provider: 'apple' };
  assert.match(render(), /Manage your Apple password/);
  assert.doesNotMatch(render(), /Forgot your password/);
  assert.equal(ui.buttons.has('Email me a reset link'), false);
  ui.user.identities = [{ provider: 'email' }, { provider: 'google' }];
  assert.match(render(), /Manage your Google password.*Manage your Apple password.*Email me a reset link/);
  assert.equal(ui.buttons.has('Email me a reset link'), true);
  assert.deepEqual(ui.events, []);
});

test('Access puts the sign-out and account switch disclosure first, including from search', () => {
  const ui = setup();
  for (const topic of ['session', 'password']) {
    ui.remount();
    ui.render({ access: true, topic });
    assert.deepEqual(ui.screen.disclosures.slice(0, 3), ['Sign out or switch account', 'Sign out other devices', 'Password and sign-in']);
    assert.equal(ui.buttons.has('Switch account'), topic === 'session');
    assert.equal(ui.buttons.has('Sign out'), topic === 'session');
    assert.deepEqual(ui.events, []);
  }
});

test('signing out other devices takes an explicit confirmation and explains the scope and expiry', async () => {
  const ui = setup();
  const deferred = Promise.withResolvers();
  ui.screen.otherSessionsWait = deferred.promise;
  const review = () => ui.render({ access: true, topic: 'other-sessions' });
  assert.match(review(), /taylor@example\.test.*tabs that share it stay active.*current access expires/);
  assert.equal(ui.buttons.has('Sign out here too'), false);
  assert.deepEqual(ui.events, []);
  assert.equal(ui.buttons.get('Confirm sign-out').accessibilityLabel, 'Confirm sign-out on other devices');
  ui.press('Cancel');
  assert.deepEqual(ui.events, []);

  ui.screen.failOtherSessions = true;
  review();
  ui.press('Confirm sign-out');
  ui.press('Confirm sign-out');
  review();
  assert.equal(ui.buttons.get('Confirm sign-out').loading, true);
  assert.equal(ui.buttons.get('Confirm sign-out').ref, undefined);
  assert.equal(ui.buttons.get('Cancel').disabled, true);
  assert.deepEqual(ui.events, ['other sessions']);
  deferred.resolve();
  await ui.settled();
  assert.match(review(), /Couldn’t confirm that other devices signed out/);
  assert.equal(ui.buttons.has('Sign out here too'), false);
  assert.doesNotMatch(review(), /Private provider response/);
  ui.buttons.get('Confirm sign-out').ref({});
  assert.equal(ui.screen.resultFocus, 'result');
  ui.screen.resultFocus = null;

  ui.screen.failOtherSessions = false;
  ui.press('Confirm sign-out');
  await ui.settled();
  assert.match(review(), /Other devices will need to sign in again/);
  assert.equal(ui.buttons.has('Confirm sign-out'), false);
  ui.buttons.get('Done').ref({});
  assert.equal(ui.screen.resultFocus, 'result');
  assert.deepEqual(ui.events, ['other sessions', 'other sessions']);
  assert.equal(ui.authTask.isUser('reader'), true);

  // Reopening the disclosure is a fresh review. A device may have signed in since.
  ui.screen.disclosureControls.get('Sign out other devices').onToggle();
  ui.render({ access: true, topic: 'password' });
  assert.doesNotMatch(review(), /Other devices will need to sign in again/);
  assert.equal(ui.buttons.has('Confirm sign-out'), true);
  assert.deepEqual(ui.events, ['other sessions', 'other sessions']);
});

test('after signing out other devices, this sign-in has its own draft-aware review and Cancel', async () => {
  for (const platform of ['web', 'ios', 'android']) {
    const ui = setup(platform);
    const review = () => ui.render({ access: true, topic: 'other-sessions' });
    review();
    ui.press('Confirm sign-out');
    await ui.settled();
    assert.match(review(), /still signed in here/);
    ui.press('Sign out here too');
    assert.equal(ui.screen.topic, 'session');
    assert.deepEqual(ui.events, ['other sessions']);
    ui.remount();
    const local = () => ui.render({ access: true, topic: 'session', hasDrafts: true });
    local();
    ui.press('Sign out');
    assert.match(local(), /unsaved/i);
    ui.press('Cancel');
    local();
    assert.ok(ui.buttons.has('Switch account'));
    assert.deepEqual(ui.events, ['other sessions']);
    assert.equal(ui.authTask.isUser('reader'), true);
  }
});

test('a late other-device sign-out result cannot take focus on a different screen', async () => {
  const ui = setup();
  const deferred = Promise.withResolvers();
  ui.screen.otherSessionsWait = deferred.promise;
  const review = () => ui.render({ access: true, topic: 'other-sessions' });
  review();
  ui.press('Confirm sign-out');
  assert.equal(ui.screen.requestedFocus, 'result');
  ui.screen.focused = false;
  review();
  assert.equal(ui.screen.requestedFocus, null);
  deferred.resolve();
  await ui.settled();
  ui.screen.focused = true;
  assert.doesNotMatch(review(), /Other devices will need to sign in again/);
  assert.equal(ui.buttons.has('Confirm sign-out'), true);
});

test('Access can sign out during a pending password reset without sending another email', async () => {
  const ui = setup();
  const reply = Promise.withResolvers();
  ui.screen.resetWait = reply.promise;
  ui.render({ access: true, topic: 'password' });
  ui.press('Email me a reset link');
  const reset = ui.settled();
  ui.render({ access: true, topic: 'password' });
  assert.deepEqual(ui.screen.pendingKeys, [['settings', 'auth-mail']]);
  assert.equal(ui.buttons.get('Email me a reset link').loading, true);
  ui.press('Email me a reset link');
  const session = ui.screen.disclosureControls.get('Sign out or switch account');
  assert.equal(session.disabled, false);
  assert.equal(ui.screen.disclosureControls.get('Sign-in email').disabled, true);
  session.onToggle();
  assert.equal(ui.screen.topic, 'session');

  ui.remount();
  ui.screen.width = 320;
  ui.render({ access: true, topic: 'session' });
  assert.equal(ui.buttons.get('Sign out').disabled, false);
  ui.press('Sign out');
  assert.match(ui.render({ access: true, topic: 'session' }), /You’ll sign out in all tabs at this Mintea web address\.\s+You’ll lose unsaved drafts and any savings goals or scenarios kept only for this session\./);
  ui.press('Sign out');
  await ui.settled();
  assert.deepEqual(ui.events, ['taylor@example.test', 'exit', 'clear']);
  assert.deepEqual(ui.screen.pendingKeys, [['settings', 'auth-mail']]);
  reply.resolve();
  await reset;
});

test('only selected in-flight operations block switching accounts', async () => {
  const ui = setup();
  ui.screen.pendingKeys.push(mutations.settingsAuthMailKey, ['settings']);
  ui.render({ access: true });
  assert.equal(ui.buttons.get('Switch account').disabled, false);
  ui.press('Switch account');
  assert.match(ui.render({ access: true }), /Switch accounts\?/);
  assert.equal(ui.buttons.get('Switch account').disabled, false);
  for (const key of [
    mutations.settingsSessionExitKey, mutations.settingsAccountDeletionKey, mutations.settingsBankDisconnectKey, mutations.settingsBankReviewKey,
  ]) {
    const confirm = ui.buttons.get('Switch account').onPress;
    ui.screen.pendingKeys.push(key);
    confirm(); // A second operation may start before React updates the buttons.
    assert.deepEqual(ui.events, []);
    assert.match(ui.render({ access: true }), /A change is still saving/);
    assert.equal(ui.screen.disclosureControls.get('Sign out or switch account').disabled,
      key === mutations.settingsSessionExitKey || key === mutations.settingsAccountDeletionKey);
    assert.equal(ui.buttons.get('Switch account').disabled, true);
    ui.press('Switch account');
    assert.deepEqual(ui.events, []);
    ui.screen.pendingKeys.pop();
    ui.render({ access: true });
  }
  ui.press('Switch account');
  await ui.settled();
  assert.deepEqual(ui.events, ['exit', 'clear']);
  assert.equal(ui.authTask.signInStatus(), 'switch-account');
});

test('the Profile shortcut lands on the identity while a bank change disables both session actions', () => {
  for (const [platform, width] of [['web', 1240], ['web', 320], ['ios', 390], ['android', 320]]) {
    const ui = setup(platform);
    ui.screen.width = width;
    const render = () => ui.render({ targetRef: empty });
    render();
    assert.equal(ui.screen.getEntryTarget().label, 'Switch account');

    ui.screen.pendingKeys.push(mutations.settingsBankDisconnectKey);
    assert.match(render(), /A change is still saving/);
    assert.equal(ui.buttons.get('Switch account').disabled, true);
    assert.equal(ui.buttons.get('Sign out').disabled, true);
    assert.deepEqual({ label: ui.screen.getEntryTarget().label, tabIndex: ui.screen.getEntryTarget().tabIndex },
      { label: 'Taylor', tabIndex: -1 });

    ui.screen.pendingKeys.length = 0;
    render();
    assert.equal(ui.screen.getEntryTarget().label, 'Switch account');
    assert.deepEqual(ui.events, []);
  }
});

test('Profile always offers both actions once, including pending, failed and stale profile reads', () => {
  const ui = setup();
  for (const result of [
    { profile: ui.screen.profile }, { profile: undefined }, { profile: undefined, error: true },
    { profile: { id: 'previous', display_name: 'Previous owner' }, error: false },
    { profile: { id: 'reader', display_name: 'Previous owner' }, placeholder: true },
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
  assert.equal(ui.buttons.get('Sign out').disabled, false);
  assert.equal(ui.buttons.get('Switch account').disabled, false);
});

test('Profile keeps both labeled actions in the identity card and stacks them when large type needs the space', () => {
  const ui = setup();
  const text = ui.render();
  assert.match(text, /Taylor.*taylor@example\.test.*Switch account.*Sign out.*Preferences.*Plan, sharing and alerts/);
  assert.match(ui.screen.identityCard.className, /bg-mint-50.*dark:bg-mint-900/);
  assert.deepEqual(ui.screen.sessionActions.children.filter(isValidElement).map(({ props }) => props.accessibilityLabel),
    ['Switch account', 'Sign out']);
  assert.match(ui.screen.sessionActions.className, /web:scroll-my-2/);

  ui.screen.width = 1907;
  ui.screen.identityContent.onLayout({ nativeEvent: { layout: { width: 742 } } });
  ui.render();
  const actionStyles = (label) => ui.buttons.get(label).className.split(/\s+/);
  assert.equal(actionStyles('Switch account').includes('grow'), false);
  assert.equal(actionStyles('Switch account').includes('w-full'), false);
  assert.match(ui.buttons.get('Switch account').className, /web:motion-safe:transition-colors/);
  assert.match(ui.buttons.get('Sign out').className, /focus-visible:ring-2/);

  ui.screen.width = 320;
  ui.screen.identityContent.onLayout({ nativeEvent: { layout: { width: 256 } } });
  ui.render();
  assert.ok(actionStyles('Switch account').includes('grow'));
  assert.ok(actionStyles('Sign out').includes('grow'));

  ui.screen.fontScale = 1.75;
  ui.screen.isDark = true;
  assert.match(ui.render(), /Taylor.*Switch account.*Sign out/);
  for (const label of ['Switch account', 'Sign out']) {
    assert.ok(actionStyles(label).includes('w-full'));
    assert.match(ui.buttons.get(label).className, /min-h-11/);
    assert.equal(ui.buttons.get(label).disabled, false);
  }
  assert.deepEqual(ui.events, []);
});

test('Profile reflows the account actions for browser text enlargement at the same viewport width', () => {
  const ui = setup('web');
  const measured = (width) => ({ nativeEvent: { layout: { width } } });
  ui.screen.width = 750;
  ui.render();
  ui.screen.identityContent.onLayout(measured(596));
  ui.render();
  const classes = (label) => ui.buttons.get(label).className.split(/\s+/);
  assert.ok(!classes('Switch account').includes('grow'));

  ui.screen.identityTextScale.onLayout(measured(32));
  ui.render();
  assert.ok(classes('Switch account').includes('grow'));
  assert.ok(classes('Sign out').includes('grow'));

  ui.screen.width = 390;
  ui.screen.identityContent.onLayout(measured(294));
  assert.match(ui.render(), /Taylor.*taylor@example\.test.*Switch account.*Sign out/);
  assert.ok(classes('Switch account').includes('w-full'));
  assert.ok(classes('Sign out').includes('w-full'));
  assert.deepEqual(ui.events, []);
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

test('the final switch and sign-out buttons describe the local consequences before activation', () => {
  for (const platform of ['web', 'ios', 'android']) {
    for (const access of [false, true]) {
      for (const action of ['Switch account', 'Sign out']) {
        const ui = setup(platform);
        ui.render({ access, hasDrafts: true });
        const first = ui.buttons.get(action);
        assert.equal(first.describedBy, undefined);
        ui.press(action);
        ui.render({ access, hasDrafts: true });
        const confirm = ui.buttons.get(action);
        assert.equal(ui.buttons.get('Cancel').describedBy, undefined);
        if (platform === 'web') {
          assert.ok(confirm.describedBy);
          const disclosure = ui.screen.messages.get(confirm.describedBy);
          const message = renderToStaticMarkup(createElement(pass, null, disclosure.children));
          const emphasized = disclosure.children.filter(isValidElement).map(({ props }) => props);
          assert.deepEqual(emphasized.map(({ children }) => children), [
            'You’ll sign out in all tabs at this Mintea web address.', 'You’ll lose unsaved drafts and any savings goals or scenarios kept only for this session.',
          ]);
          assert.ok(emphasized.every(({ className }) => className.includes('font-semibold')));
          assert.match(message, /You’ll sign out in all tabs at this Mintea web address\..*\nYou’ll lose unsaved drafts and any savings goals or scenarios kept only for this session\.\nYou’ll keep synced goals\. Other devices stay signed in\. Banks stay connected\./);
          assert.equal(message.includes('Then sign in to another Mintea account.'), action === 'Switch account');
        } else {
          assert.match(confirm.accessibilityHint, /You’ll sign out on this device\..*unsaved settings drafts and any savings goals or scenarios kept only for this session.*You’ll keep synced goals and plans saved on this device.*Other devices stay signed in\. Banks stay connected\./);
          assert.equal(confirm.accessibilityHint.includes('Then sign in to another Mintea account.'), action === 'Switch account');
          assert.doesNotMatch(confirm.accessibilityHint, /browser|@example/);
        }
        assert.deepEqual(ui.events, []);
      }
    }
  }
});

test('Profile keeps the account identity through review when it fits and prioritizes confirmation on short screens', () => {
  for (const platform of ['web', 'ios', 'android']) {
    const ui = setup(platform);
    for (const action of ['Switch account', 'Sign out']) {
      for (const [width, height, fontScale, showIdentity] of [[390, 812, 1, true], [1240, 860, 1, true],
        [320, 510, 1, false], [568, 320, 1, false], [720, 350, 1, false], [390, 820, 2, false]]) {
        Object.assign(ui.screen, { width, height, fontScale });
        ui.remount();
        assert.match(ui.render(), /Taylor.*taylor@example\.test.*Switch account.*Sign out/);
        ui.press(action);
        ui.render();
        const panel = renderToStaticMarkup(createElement(pass, null, ui.screen.layout.children));
        assert.equal(panel.includes('Taylor'), showIdentity, platform + ' ' + width + ' ' + height);
        assert.equal(panel.split('taylor@example.test').length, 2);
        assert.ok(ui.buttons.has('Cancel') && ui.buttons.has(action));
        ui.press('Cancel');
        assert.match(ui.render(), /Taylor.*taylor@example\.test.*Switch account.*Sign out/);
        assert.deepEqual(ui.events, []);
      }
    }
  }
});

test('the decision identifies the signed-in account once in Profile and Access at every width', () => {
  const address = `${'long-address'.repeat(4)}@example.test`;
  for (const platform of ['web', 'ios', 'android']) {
    const ui = setup(platform);
    ui.user.email = address;
    for (const [width, fontScale] of [[320, 2], [1280, 1]]) {
      Object.assign(ui.screen, { width, fontScale });
      for (const access of [false, true]) {
        for (const [action, title] of [['Switch account', 'Switch accounts?'], ['Sign out', 'Sign out of Mintea?']]) {
          ui.remount();
          ui.render({ access });
          ui.press(action);
          const hasDrafts = action === 'Switch account';
          const markup = ui.render({ access, hasDrafts });
          const decision = renderToStaticMarkup(createElement(pass, null, ui.screen.layout.children));
          assert.ok(decision.includes(title), `${platform} ${width} ${action}`);
          assert.ok(decision.includes(address), `${platform} ${width} ${action}`);
          assert.equal(markup.split(address).length, 2);
          if (action === 'Switch account') {
            assert.match(decision, /Then sign in to another Mintea account\.\n/);
          } else {
            assert.doesNotMatch(decision, /another Mintea account/);
          }
          assert.match(decision, /Other devices stay signed in\. Banks stay connected\./);
          assert.match(decision, platform === 'web' ? /You’ll sign out in all tabs at this Mintea web address\..*\nYou’ll lose unsaved drafts and any savings goals or scenarios kept only for this session\./
            : hasDrafts ? /unsaved settings drafts and any savings goals or scenarios kept only for this session/ : /You’ll lose any savings goals or scenarios kept only for this session/);
          assert.match(decision, platform === 'web' ? /You’ll keep synced goals\./ : /You’ll keep synced goals and plans saved on this device\./);
          for (const label of ['Cancel', action]) {
            assert.ok(ui.buttons.has(label));
            assert.ok(!ui.buttons.get(label).disabled);
          }
          assert.deepEqual(ui.events, []);
          ui.press('Cancel');
          assert.doesNotMatch(ui.render({ access }), /Switch accounts\?|Sign out of Mintea\?/);
        }
      }
    }
  }
});

test('unavailable addresses use a generic account label for the local and other-device decisions', () => {
  const ui = setup();
  ui.user.email = undefined;
  ui.render({ access: true });
  ui.press('Sign out');
  assert.match(ui.render({ access: true }), /Sign out of Mintea\?\s+Current Mintea account/);
  ui.press('Cancel');
  ui.remount();
  assert.match(ui.render({ access: true, topic: 'other-sessions' }), /Current Mintea account.*tabs that share it stay active/);
});

test('switching accounts requires confirmation and cancels with Escape or loss of focus', () => {
  const ui = setup();
  ui.render();
  ui.press('Switch account');
  assert.equal(ui.screen.topic, null);
  assert.match(ui.render({ hasDrafts: true }), /Switch accounts\?.*unsaved drafts/is);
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

test('native Cancel, Android Back and iOS accessibility escape preserve the current session', () => {
  for (const platform of ['ios', 'android']) {
    const ui = setup(platform);
    for (const action of ['Sign out', 'Switch account']) {
      ui.render();
      ui.press(action);
      ui.render();
      ui.press('Cancel');
      ui.render();
      assert.equal(ui.buttons.has('Cancel'), false);
      ui.press(action);
      ui.render();
      if (platform === 'android') assert.equal(ui.screen.back(), true);
      else ui.screen.accessibilityEscape();
      ui.render();
      assert.equal(ui.buttons.has('Cancel'), false);
      assert.equal(ui.authTask.signInStatus(), null);
      assert.deepEqual(ui.events, []);
    }
  }
});

test('Android keeps the focused session opener in place as Cancel before the explicit confirmation', () => {
  function controls(element, path = []) {
    if (!isValidElement(element)) return [];
    const { props } = element;
    const children = Array.isArray(props.children) ? props.children : [props.children];
    const descendants = children.flatMap((child, index) => controls(child, [...path, index]));
    const label = props.accessibilityLabel ?? props.label;
    return label ? [{ element, path, label }, ...descendants] : descendants;
  }
  for (const [label, other] of [['Switch account', 'Sign out'], ['Sign out', 'Switch account']]) {
    const ui = setup('android');
    const initial = controls(ui.renderSessionTree());
    const opener = initial.find((control) => control.label === label);
    assert.match(opener.element.props.className, /android:focus:border-ink-950/);
    opener.element.props.onPress();
    assert.deepEqual(ui.events, []);

    const decision = controls(ui.renderSessionTree());
    const [cancel, confirm] = decision.filter(({ element }) => !element.props.disabled);
    assert.equal(cancel.label, 'Cancel');
    assert.equal(confirm.label, label);
    assert.deepEqual(cancel.path, opener.path);
    assert.equal(cancel.element.type, opener.element.type);
    assert.equal(cancel.element.props.ref, opener.element.props.ref);
    assert.match(cancel.element.props.className, /android:focus:border-ink-950/);
    assert.match(confirm.element.props.className, /dark:android:focus:border-ink-50/);
    const inactive = decision.find((control) => control.label === other).element.props;
    assert.equal(inactive.tabIndex, -1);
    assert.equal(inactive.importantForAccessibility, 'no-hide-descendants');
    cancel.element.props.onPress();

    const restored = controls(ui.renderSessionTree()).find((control) => control.label === label);
    assert.deepEqual(restored.path, opener.path);
    assert.equal(restored.element.props.ref, opener.element.props.ref);
    assert.deepEqual(ui.events, []);
  }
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
      assert.equal(ui.buttons.get(name).ref, undefined);
      await ui.settled();
      const failed = ui.render({ access });
      assert.match(failed, /Sign-out hasn’t been confirmed/);
      assert.doesNotMatch(failed, /private details/);
      assert.doesNotMatch(failed, /Still signed in as/);
      assert.equal(Boolean(ui.buttons.get('Cancel').disabled), false);
      assert.match(ui.screen.messages.get(ui.buttons.get(name).describedBy).children, /Close other tabs at this Mintea web address/);
      assert.equal(ui.authTask.signInStatus(), null);
      assert.deepEqual(ui.events, ['exit']);
      ui.buttons.get(name).ref({});
      assert.equal(ui.screen.resultFocus, 'retry');
      ui.screen.offline = false;
      ui.press(name);
      await ui.settled();
      assert.deepEqual(ui.events, ['exit', 'exit', 'clear']);
      assert.equal(ui.authTask.signInStatus(), status);
    }
  }
});

test('canceling a failed profile exit dismisses its reload warning only after the failure', async () => {
  const ui = setup();
  ui.render();
  ui.press('Switch account');
  ui.render();
  ui.press('Cancel');
  assert.deepEqual(ui.events, []);
  ui.render();
  ui.press('Sign out');
  ui.render();
  ui.screen.offline = true;
  ui.press('Sign out');
  await ui.settled();
  assert.match(ui.render(), /Sign-out hasn’t been confirmed/);
  assert.deepEqual(ui.events, ['exit']);
  ui.press('Cancel');
  assert.deepEqual(ui.events, ['exit', 'dismiss']);
  assert.doesNotMatch(ui.render(), /Sign-out hasn’t been confirmed/);
});

test('leaving Profile without acknowledging a failed exit keeps the warning for reload', async () => {
  const ui = setup();
  ui.render();
  ui.press('Switch account');
  ui.render();
  ui.screen.offline = true;
  ui.press('Switch account');
  await ui.settled();
  assert.match(ui.render(), /Sign-out hasn’t been confirmed/);
  ui.screen.focused = false;
  ui.render();
  ui.screen.focused = true;
  assert.doesNotMatch(ui.render(), /Sign-out hasn’t been confirmed/);
  assert.deepEqual(ui.events, ['exit']);
});

test('showing the original decision after a failed exit does not take focus back from Retry', async () => {
  for (const action of ['Sign out', 'Switch account']) {
    const ui = setup();
    ui.render();
    ui.press(action);
    ui.render();
    ui.screen.offline = true;
    ui.press(action);
    await ui.settled();
    ui.screen.confirmationFocused = false;
    // A covered React Activity reconnects its effects on becoming visible.
    ui.render();
    ui.buttons.get(action).ref({});
    assert.equal(ui.screen.resultFocus, 'retry');
    assert.equal(ui.screen.confirmationFocused, false);
  }
});

test('a late current-session sign-out error cannot take focus on a different screen', async () => {
  const ui = setup();
  const deferred = Promise.withResolvers();
  ui.screen.signOutWait = deferred.promise;
  ui.screen.offline = true;
  ui.render();
  ui.press('Sign out');
  ui.render();
  ui.press('Sign out');
  assert.equal(ui.screen.requestedFocus, 'retry');

  ui.screen.focused = false;
  ui.render();
  assert.equal(ui.screen.requestedFocus, null);
  deferred.resolve();
  await ui.settled();
  ui.render();
  assert.equal(ui.buttons.get('Sign out').ref, undefined);
  assert.equal(ui.screen.resultFocus, undefined);
});


test('verified Google readers can set a separate Mintea password using their current inbox', async () => {
  const ui = setup();
  ui.user.app_metadata = { providers: ['google'] };
  ui.user.email_confirmed_at = '2026-12-22T15:00:00Z';
  const render = () => ui.render({ access: true, topic: 'password' });
  ui.user.new_email = 'pending@example.test';
  render();
  assert.equal(ui.buttons.has('Email me a reset link'), false);
  delete ui.user.new_email;
  assert.match(render(), /Manage your Google password.*separate Mintea password.*authenticator/);
  assert.deepEqual(ui.events, []);
  ui.press('Email me a reset link');
  await ui.settled();
  assert.deepEqual(ui.events, ['taylor@example.test']);
  assert.match(render(), /Reset link requested/);
});
