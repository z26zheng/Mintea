import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import * as flow from '../apps/mintea/lib/authFlow.ts';

const tick = () => new Promise((resolve) => setImmediate(resolve));
const invite = 'a'.repeat(64);
const backup = { id: 'backup', status: 'verified', friendly_name: 'Backup phone' };

function screen(platform, initialCheck = false) {
  const auth = {
    client: {}, session: { user: { id: 'reader' } }, sessionScope: {}, mfaStatus: 'required', recheckMfa() {},
    async listSignInAuthenticators(signal) {
      if (fixture.loadError) throw new Error('Unavailable');
      await fixture.load?.(signal);
      return fixture.factors;
    },
    async verifySignInAuthenticator(id, code, signal) {
      fixture.attempts.push([id, code]);
      await fixture.verify?.(signal);
    },
    signOut() { assert.fail('Opening Help must keep the verification session'); },
    resumeInvite() { assert.fail('Opening Help must keep the pending invitation in place'); },
  };
  const fixture = { params: platform === 'web' ? { '#': `token=${invite}` } : { invite }, factors: [], attempts: [], replaced: [] };
  const jsx = (type, props, key) => ({ type, props, key });
  const frames = new Map();
  let focused = true;
  let frame, cursor;
  let seen;

  function useState(initial) {
    const slots = frame;
    const index = cursor++;
    if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial;
    return [slots[index], (value) => { slots[index] = typeof value === 'function' ? value(slots[index]) : value; }];
  }

  function useEffect(effect, deps) {
    const index = cursor++;
    const prior = frame[index];
    if (prior && deps.every((value, i) => Object.is(value, prior.deps[i]))) return;
    prior?.cleanup?.();
    frame[index] = { deps, cleanup: effect() };
  }

  const modules = {
    react: { useEffect, useState, useRef: (current) => useState({ current })[0], useCallback: (fn) => fn },
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
    'react-native': { Platform: { OS: platform }, Pressable: 'Pressable', Text: 'Text', View: 'View', Keyboard: { dismiss() {} } },
    'expo-router': {
      Link: 'Link', Redirect: 'Redirect', useIsFocused: () => focused, useLocalSearchParams: () => fixture.params,
      useFocusEffect: (fn) => useEffect(() => { if (focused) return fn(); }, [focused]),
      useRouter: () => ({ replace: (href) => fixture.replaced.push(href) }),
    },
    'react-native-safe-area-context': {}, 'react-native-svg': {}, '@expo/vector-icons/Ionicons': {}, '../BrandMark': {}, '../ui': {},
    '../../lib/theme': {}, '../../lib/formKeyboard': {}, '../../lib/familyLaunchScope': { familyInvitationsOpen: true }, '../../lib/authFlow': flow, '../../lib/useUnobscuredWindowHeight': {},
    '../../lib/useMotionAllowed': { useMotionAllowed: () => false },
    '../../lib/auth': { useAuth: () => auth },
    '@mintea/core': {
      isAuthenticatorCode: (code) => /^\d{6}$/.test(code),
    },
    '../../components/ui': { Field: 'Field', Loading: 'Loading' },
    '../../components/auth/FinishSignIn': { FinishSignIn: 'FinishSignIn' },
  };

  function load(relative) {
    const source = new URL(relative, import.meta.url);
    const { outputText } = ts.transpileModule(readFileSync(source, 'utf8'), {
      fileName: source.pathname, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
    });
    const exports = {};
    new Function('require', 'exports', 'window', 'requestAnimationFrame', 'cancelAnimationFrame', outputText)((id) => {
      assert.ok(Object.hasOwn(modules, id), id);
      return modules[id];
    }, exports, { addEventListener() {}, removeEventListener() {} }, () => 1, () => {});
    return exports;
  }

  const { AuthResourceLink } = load('../apps/mintea/components/auth/AuthFrame.tsx');
  modules['../../components/auth/AuthFrame'] = {
    AuthResourceLink, AuthFrame: 'AuthFrame', AuthNotice: 'Notice', AuthButton: 'Button', AuthTextButton: 'Button',
    dismissNativeAuthKeyboard() {}, authKeyboardSubmit: {},
  };
  modules['../../components/auth/useClearOnLeave'] = load('../apps/mintea/components/auth/useClearOnLeave.ts');
  modules['./AuthFrame'] = modules['../../components/auth/AuthFrame'];
  modules['../ui'] = modules['../../components/ui'];
  const verification = load('../apps/mintea/components/auth/VerificationExit.tsx');
  modules['../../components/auth/VerificationExit'] = verification;
  const Route = initialCheck ? verification.PendingVerification : load('../apps/mintea/app/(auth)/verify-mfa.tsx').default;

  function collect(element, path, nodes) {
    if (Array.isArray(element)) {
      element.forEach((child, i) => collect(child, `${path}.${i}`, nodes));
    } else if (typeof element?.type === 'function') {
      const id = `${path}:${element.type.name}:${element.key ?? ''}`;
      seen.add(id);
      if (!frames.has(id)) frames.set(id, []);
      frame = frames.get(id);
      cursor = 0;
      collect(element.type(element.props), id, nodes);
    } else if (element?.props) {
      nodes.push(element);
      collect(element.props.children, path, nodes);
    }
  }

  return {
    auth, fixture, setFocused(value) { focused = value; },
    render() {
      seen = new Set();
      const nodes = [];
      collect(jsx(Route, initialCheck ? fixture.params : {}), 'route', nodes);
      for (const [id, slots] of frames) {
        if (seen.has(id)) continue;
        slots.forEach((slot) => slot?.cleanup?.());
        frames.delete(id);
      }
      return nodes;
    },
  };
}

function help(nodes) {
  const link = nodes.find(({ type, props }) => type === 'Link' && props.children.props.accessibilityLabel === 'Help with a lost authenticator');
  assert.ok(link);
  assert.equal(link.props.push, true);
  assert.deepEqual(link.props.href, { pathname: '/help', params: { topic: 'authenticator', from: 'verification' } });
  return link;
}

test('public authenticator Help is available during checking, load failures, and missing factors without losing the invite', async () => {
  for (const platform of ['web', 'ios']) {
    const view = screen(platform);
    view.auth.mfaStatus = 'checking';
    help(view.render());
    view.auth.mfaStatus = 'unavailable';
    const paused = view.render();
    const message = paused.find(({ type }) => type === 'AuthFrame').props;
    assert.equal(message.title, 'Sign-in paused');
    assert.match(message.description, /Try again or sign out to use another account/);
    assert.ok(paused.some(({ props }) => props.label === 'Try again'));
    assert.ok(paused.some(({ props }) => props.label === 'Cancel and sign out'));
    help(paused);
    view.auth.mfaStatus = 'required';
    view.fixture.loadError = true;
    help(view.render());
    await tick();
    const failed = view.render();
    assert.ok(failed.some(({ props }) => props.children === 'Could not load your authenticators.'));
    help(failed).props.children.props.onPress();
    view.setFocused(false);
    view.render();
    view.fixture.loadError = false;
    view.setFocused(true);
    view.render();
    await tick();
    const missing = view.render();
    assert.ok(missing.some(({ props }) => props.children === 'No supported authenticator is available for this session.'));
    help(missing);
    assert.deepEqual(view.fixture.attempts, []);

    view.auth.mfaStatus = 'ready';
    const destination = view.render().find(({ type }) => type === 'FinishSignIn');
    assert.equal(destination.props.invite, invite);
  }
});

test('retrying a failed account switch restores the chooser unless another login took over', async () => {
  for (const platform of ['web', 'ios', 'android']) {
    for (const replaced of [true, false]) {
      const view = screen(platform, true);
      view.fixture.params = {};
      const task = flow.createAuthTask();
      task.setUser('reader');
      view.auth.authTask = task;
      view.auth.mfaStatus = 'checking';
      view.auth.verificationExit = 'failed';
      view.auth.retryingAccountSwitch = true;
      const leaving = Promise.withResolvers();
      let calls = 0;
      view.auth.signOut = async () => {
        calls++;
        assert.equal(task.switchingAccount(), true);
        assert.equal(task.signInStatus(), null);
        await leaving.promise;
        task.setUser(null);
        if (replaced) task.setUser('next');
      };
      const retry = view.render().find(({ props }) => props.label === 'Retry account switch').props;
      retry.onPress();
      retry.onPress();
      assert.equal(calls, 1);
      assert.deepEqual(view.fixture.replaced, []);
      leaving.resolve();
      await tick();
      assert.deepEqual(view.fixture.replaced, replaced ? []
        : [{ pathname: '/(auth)/sign-in', params: { status: 'switch-account' } }]);
    }
  }
});

test('the Family verification switch retry accepts only a focused invitation', async () => {
  const view = screen('web', true);
  const nextInvite = 'b'.repeat(64);
  const task = flow.createAuthTask();
  task.setUser('reader');
  view.auth.authTask = task;
  view.auth.mfaStatus = 'checking';
  view.auth.verificationExit = 'failed';
  view.auth.retryingAccountSwitch = true;
  const pending = Promise.withResolvers();
  const attempts = [];
  view.auth.retryAccountSwitchWithInvite = (token, isActive) => { attempts.push({ token, isActive }); return pending.promise; };
  view.fixture.params = { invite, switchInvite: invite };
  const button = () => view.render().find(({ props }) => props.label === 'Retry account switch').props;
  button().onPress();
  assert.equal(attempts.length, 1);
  assert.equal(attempts[0].token, invite);
  assert.equal(attempts[0].isActive(), true);
  view.fixture.params = { invite: nextInvite, switchInvite: nextInvite };
  view.render();
  assert.equal(attempts[0].isActive(), false);
  pending.resolve();
  await tick();
  assert.deepEqual(view.fixture.replaced, []);
});

test('a slow first security check offers a scoped exit without navigating away or exposing the invitation', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const platform of ['web', 'ios', 'android']) {
    const view = screen(platform, true);
    view.fixture.params = { label: 'Opening Mintea…', invite };
    view.auth.mfaStatus = 'checking';
    const request = Promise.withResolvers();
    let calls = 0;
    let resumed;
    view.auth.signOut = () => { calls++; return request.promise; };
    view.auth.resumeInvite = (value) => { resumed = value; };
    const cancel = () => view.render().find(({ props }) => props.label === 'Cancel and sign out')?.props;
    assert.equal(cancel(), undefined);
    t.mock.timers.tick(1_499);
    assert.equal(cancel(), undefined);
    t.mock.timers.tick(1);
    const stale = cancel();
    assert.ok(stale);
    assert.deepEqual(view.fixture.replaced, []);
    const prompt = view.render().find(({ type }) => type === 'AuthFrame').props;
    assert.match(prompt.description, platform === 'web' ? /all tabs at this Mintea web address/ : /on this device/);
    assert.doesNotMatch(prompt.description, new RegExp(invite));
    const helpLink = view.render().find(({ type, props }) => type === 'Link' && props.children.props.accessibilityLabel === 'Sign-in help');
    assert.equal(helpLink.props.push, true);
    assert.deepEqual(helpLink.props.href, { pathname: '/help', params: { topic: 'sign-in', from: 'verification' } });
    view.auth.sessionScope = {};
    assert.equal(cancel(), undefined);
    stale.onPress();
    await tick();
    assert.equal(calls, 0);
    assert.deepEqual(view.fixture.replaced, []);
    t.mock.timers.tick(1_500);
    const exit = cancel();
    exit.onPress();
    exit.onPress();
    assert.equal(calls, 1);
    assert.equal(view.render().find(({ props }) => props.label === 'Signing out…').props.disabled, true);
    request.resolve();
    await tick();
    assert.equal(resumed, invite);
    assert.deepEqual(view.fixture.replaced, [{ pathname: '/(auth)/sign-in', params: { resume: 'family' } }]);
  }
});

test('an interrupted verification exit offers retry without letting a new reader reopen the old login', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const initial of [true, false]) {
    const view = screen('web', initial);
    view.auth.mfaStatus = 'checking';
    view.auth.verificationExit = 'pending';
    let exits = 0;
    view.auth.signOut = () => { exits++; return new Promise(() => {}); };
    const button = (label) => view.render().find(({ props }) => props.label === label)?.props;
    assert.equal(button('Signing out…').disabled, true);
    assert.equal(button('Continue sign-in'), undefined);
    view.setFocused(false);
    view.render();
    view.auth.verificationExit = 'failed';
    view.setFocused(true);
    const failed = view.render();
    const warning = failed.find(({ type }) => type === 'AuthFrame')?.props;
    assert.equal(warning.title, 'You’re still signed in');
    assert.match(warning.description, /Your details are hidden.*Close other tabs at this Mintea web address/);
    assert.equal(warning.announceDescription, true);
    assert.ok(warning.webFocus);
    assert.equal(warning.webFocus, button('Try signing out again').ref);
    assert.equal(failed.some(({ type }) => type === 'Loading'), false);
    for (const { props } of failed) {
      const { title, description, label, accessibilityLabel, href, children } = props;
      assert.doesNotMatch(JSON.stringify([title, description, label, accessibilityLabel, href,
        typeof children === 'string' ? children : '']), new RegExp(invite));
    }
    assert.equal(button('Continue sign-in'), undefined);
    const retry = button('Try signing out again');
    assert.equal(retry.disabled, false);
    retry.onPress();
    retry.onPress();
    assert.equal(exits, 1);
    assert.deepEqual(view.fixture.replaced, []);
  }
});

test('a fast, background or retained security check never opens the initial exit panel', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const view = screen('web', true);
  view.auth.mfaStatus = 'checking';
  const waiting = () => assert.equal(view.render().some(({ type }) => type === 'AuthFrame'), false);
  waiting();
  t.mock.timers.tick(1_000);
  view.auth.mfaStatus = 'ready';
  waiting();
  t.mock.timers.tick(1_000);
  waiting();
  view.auth.mfaStatus = 'checking';
  view.setFocused(false);
  waiting();
  t.mock.timers.tick(2_000);
  waiting();
  view.setFocused(true);
  view.auth.retainingSession = true;
  waiting();
  t.mock.timers.tick(2_000);
  waiting();
});

test('a failed assurance check offers Retry, and the reader can sign out while the retry is still checking', async () => {
  const view = screen('web');
  view.fixture.params = {};
  view.auth.resumedInvite = null;
  view.auth.mfaStatus = 'unavailable';
  view.auth.recheckMfa = () => { view.auth.mfaStatus = 'checking'; };
  const exit = Promise.withResolvers();
  let calls = 0;
  view.auth.signOut = () => { calls++; return exit.promise; };
  view.auth.resumeInvite = (token) => assert.equal(token, null);

  const control = (label) => view.render().find(({ props }) => props.label === label)?.props;
  assert.ok(control('Cancel and sign out'));
  control('Try again').onPress();
  assert.equal(view.auth.mfaStatus, 'checking');
  const cancel = control('Cancel and sign out');
  cancel.onPress();
  cancel.onPress();
  assert.equal(calls, 1);
  assert.equal(control('Signing out…').disabled, true);
  exit.resolve();
  await tick();
  assert.deepEqual(view.fixture.replaced, [{ pathname: '/(auth)/sign-in', params: {} }]);
});

test('cancelling verification during an account switch preserves the private Family review across sign-in', async () => {
  for (const [platform, status] of [['web', 'required'], ['android', 'unavailable'], ['ios', 'required']]) {
    const view = screen(platform);
    view.fixture.params = { resume: flow.FAMILY_SWITCH_RESUME };
    view.auth.mfaStatus = status;
    view.auth.familySwitch = { token: invite, pasted: true, from: null };
    const attempts = [];
    const gate = Promise.withResolvers();
    view.auth.switchFamilyAccount = async (pending, isActive) => {
      attempts.push(pending);
      assert.equal(isActive(), true);
      await gate.promise;
      assert.equal(isActive(), true);
      view.auth.session = null;
    };
    help(view.render()).props.children.props.onPress();
    view.setFocused(false);
    view.render();
    view.setFocused(true);
    const cancel = view.render().find(({ props }) => props.label === 'Cancel and sign out');
    cancel.props.onPress();
    cancel.props.onPress();
    assert.deepEqual(attempts, [view.auth.familySwitch]);
    gate.resolve();
    await tick();
    const route = view.render().find(({ type }) => type === 'Redirect').props.href;
    assert.deepEqual(route, { pathname: '/(auth)/sign-in', params: { resume: 'family-switch', status: 'switch-account' } });
    assert.doesNotMatch(JSON.stringify(route), new RegExp(invite));
    view.auth.session = { user: { id: 'recipient' } };
    view.auth.mfaStatus = 'ready';
    const review = view.render().find(({ type }) => type === 'FinishSignIn');
    assert.deepEqual(review.props, { reviewFamily: true, invite });
  }
});

test('leaving verification retires a delayed account switch and a failed exit can be retried', async () => {
  const view = screen('web');
  view.fixture.params = { resume: flow.FAMILY_SWITCH_RESUME };
  view.auth.familySwitch = { token: invite, pasted: true, from: null };
  const guards = [];
  view.auth.switchFamilyAccount = async (_, isActive) => {
    guards.push(isActive);
    if (guards.length === 1) throw new Error('Unexpected provider text');
  };
  const cancel = () => view.render().find(({ props }) => props.label === 'Cancel and sign out').props.onPress();
  cancel();
  await tick();
  assert.ok(view.render().some(({ props }) => props.children === 'Could not sign out. Try again.'));
  cancel();
  assert.equal(guards[1](), true);
  view.setFocused(false);
  view.render();
  assert.equal(guards[1](), false);
});

test('a backup factor remains usable and leaving for Help clears the code while preserving password recovery', async () => {
  const view = screen('web');
  view.auth.isRecoveringPassword = true;
  view.fixture.factors = [{ id: 'primary', status: 'verified', friendly_name: 'Primary phone' }, backup];
  const response = Promise.withResolvers();
  view.fixture.verify = () => response.promise;
  view.render();
  await tick();
  view.render().find(({ type, props }) => type === 'Pressable' && props.children?.props?.children === 'Backup phone').props.onPress();
  view.render().find(({ type }) => type === 'Field').props.onChangeText('123456');
  view.render().find(({ props }) => props.label === 'Verify sign-in').props.onPress();
  assert.deepEqual(view.fixture.attempts, [['backup', '123456']]);
  const busy = view.render();
  assert.equal(busy.find(({ props }) => props.accessibilityLabel === 'Help with a lost authenticator').props.disabled, true);
  response.reject(new Error('Enter a fresh code.'));
  await tick();
  assert.ok(view.render().some(({ props }) => props.error === 'Enter a fresh code.'));

  view.render().find(({ type }) => type === 'Field').props.onChangeText('654321');
  help(view.render()).props.children.props.onPress();
  view.setFocused(false);
  view.render();
  view.setFocused(true);
  view.render();
  await tick();
  assert.equal(view.render().find(({ type }) => type === 'Field').props.value, '');
  assert.equal(view.auth.isRecoveringPassword, true);
  assert.deepEqual(view.fixture.params, { '#': `token=${invite}` });

  view.render().find(({ type }) => type === 'Field').props.onChangeText('112233');
  view.auth.sessionScope = {};
  assert.deepEqual(view.render(), []);
  view.render();
  await tick();
  assert.equal(view.render().find(({ type }) => type === 'Field').props.value, '');

  view.auth.mfaStatus = 'ready';
  assert.equal(view.render().find(({ type }) => type === 'Redirect').props.href, '/(auth)/reset-password');
});

test('a stalled code never disables sign-out or erases a newer attempt after an exit failure', async () => {
  for (const platform of ['web', 'ios', 'android']) {
    const view = screen(platform);
    const first = Promise.withResolvers();
    const next = Promise.withResolvers();
    const exit = Promise.withResolvers();
    const checks = [];
    let signOuts = 0;
    view.fixture.factors = [backup];
    view.fixture.verify = (signal) => {
      checks.push(signal);
      return checks.length === 1 ? first.promise : next.promise;
    };
    view.auth.signOut = () => { signOuts++; return exit.promise; };
    const button = (label) => view.render().find(({ props }) => props.label === label)?.props;
    const field = () => view.render().find(({ type }) => type === 'Field')?.props;
    view.render();
    await tick();
    field().onChangeText('123456');
    const submit = button('Verify sign-in');
    submit.onPress();
    submit.onPress();
    assert.equal(checks.length, 1);
    const cancel = button('Cancel and sign out');
    assert.equal(cancel.disabled, false);
    cancel.onPress();
    cancel.onPress();
    assert.equal(signOuts, 1);
    assert.equal(checks[0].aborted, true);
    assert.equal(button('Signing out…').disabled, true);
    assert.equal(field().value, '');
    exit.reject(new Error('private transport detail'));
    await tick();
    assert.ok(view.render().some(({ props }) => props.children === 'Could not sign out. Try again.'));
    await tick();
    field().onChangeText('654321');
    button('Verify sign-in').onPress();
    assert.equal(checks.length, 2);
    first.reject(new Error('late private detail'));
    await tick();
    assert.ok(button('Verifying…'));
    assert.equal(field().value, '654321');
    assert.equal(field().error, undefined);
    next.reject(new Error('That code expired.'));
    await tick();
    assert.equal(field().value, '');
    assert.equal(field().error, 'That code expired.');
    assert.deepEqual(view.fixture.replaced, []);
  }
});

test('cancelling factor loading retires its result and preserves the invite on return to sign-in', async () => {
  for (const platform of ['web', 'ios', 'android']) {
    const view = screen(platform);
    const pending = Promise.withResolvers();
    const leaving = Promise.withResolvers();
    let signal;
    let resumed;
    view.fixture.load = (request) => { signal = request; return pending.promise; };
    view.fixture.factors = [backup];
    view.auth.signOut = () => leaving.promise;
    view.auth.resumeInvite = (value) => { resumed = value; };
    view.render().find(({ props }) => props.label === 'Cancel and sign out').props.onPress();
    view.render();
    assert.equal(signal.aborted, true);
    pending.resolve();
    await tick();
    assert.equal(view.render().some(({ type }) => type === 'Field'), false);
    leaving.resolve();
    await tick();
    assert.equal(resumed, invite);
    assert.deepEqual(view.fixture.replaced, [{ pathname: '/(auth)/sign-in', params: { resume: 'family' } }]);
  }
});

test('changing the verification session or leaving the route aborts its code and ignores delayed completion', async () => {
  for (const exit of ['blur', 'switch']) {
    const view = screen('web');
    const pending = Promise.withResolvers();
    let signal;
    view.fixture.factors = [backup];
    view.fixture.verify = (request) => { signal = request; return pending.promise; };
    view.render();
    await tick();
    view.render().find(({ type }) => type === 'Field').props.onChangeText('123456');
    view.render().find(({ props }) => props.label === 'Verify sign-in').props.onPress();
    if (exit === 'blur') view.setFocused(false);
    else view.auth.sessionScope = {};
    view.render();
    assert.equal(signal.aborted, true);
    view.setFocused(true);
    view.render();
    pending.resolve();
    await tick();
    const field = view.render().find(({ type }) => type === 'Field').props;
    assert.equal(field.value, '');
    assert.equal(field.error, undefined);
    assert.equal(field.editable, true);
  }
});
