import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { jsx, jsxs, Fragment } from 'react/jsx-runtime';
import ts from 'typescript';
import * as authFlow from '../apps/mintea/lib/authFlow.ts';

const source = readFileSync(new URL('../apps/mintea/app/(auth)/sign-in.tsx', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
});

function form({ platform = 'web', mode, status, signIn, signUp } = {}) {
  let index;
  let focusEffect;
  let layoutEffects;
  const slots = [];
  const events = new Map();
  const destinations = [];
  const focused = [];
  const frames = new Map();
  let nextFrame = 0;
  const auth = { clearLinkError() {}, signIn, signUp };
  const router = { push: (path) => destinations.push(path) };
  const modules = {
    react: {
      useState(initial) {
        const slot = index++;
        if (!(slot in slots)) slots[slot] = initial;
        return [slots[slot], (value) => { slots[slot] = value; }];
      },
      useRef(initial) {
        const slot = index++;
        return slots[slot] ??= { current: initial };
      },
      useCallback: (callback) => callback,
      useLayoutEffect: (effect) => { layoutEffects.push(effect); },
    },
    'react/jsx-runtime': { jsx, jsxs, Fragment },
    'react-native': { Platform: { OS: platform }, Keyboard: { dismiss: () => focused.push('dismissed') },
      Pressable: 'Pressable', View: 'View', Text: 'Text',
      ScrollView: 'ScrollView', KeyboardAvoidingView: 'KeyboardAvoidingView' },
    'expo-router': { Redirect: 'Redirect', useLocalSearchParams: () => ({ mode, status }), useRouter: () => router,
      useFocusEffect: (effect) => { focusEffect = effect; } },
    '../../lib/auth': { useAuth: () => auth },
    '../../lib/authFlow': authFlow,
    '../../components/BrandMark': { MinteaLockup: 'Brand' },
    '../../components/ui': { Field: 'Field', Button: 'Button', Screen: 'Screen', Title: 'Title' },
  };
  const exports = {};
  new Function('require', 'exports', 'window', 'requestAnimationFrame', 'cancelAnimationFrame', outputText)((name) => modules[name], exports, {
    addEventListener: (name, handler) => events.set(name, handler), removeEventListener: (name) => events.delete(name),
  }, (callback) => { frames.set(++nextFrame, callback); return nextFrame; }, (id) => frames.delete(id));

  function elements() {
    index = 0;
    layoutEffects = [];
    const nodes = [];
    function visit(element) {
      if (Array.isArray(element)) return element.forEach(visit);
      if (!element?.props) return;
      if (element.type === 'Field' && element.props.ref) {
        element.props.ref.current = { focus: () => focused.push(element.props.label) };
      }
      nodes.push(element);
      visit(element.props.children);
    }
    visit(exports.default());
    layoutEffects.forEach((effect) => effect());
    return nodes;
  }
  const control = (label) => elements().find(({ props }) => props.label === label)?.props;
  const press = (label) => elements().find(({ type, props }) => type === 'Pressable' &&
    (props.children.props.children === label || props.children.props.children.at(-1)?.props?.children === label)).props.onPress();
  return { control, press, events, destinations, focused, enter: () => focusEffect(), elements,
    frame() { for (const handler of frames.values()) handler(); frames.clear(); } };
}

test('Android restores the secure keyboard after editing resumes, unless the reader leaves', async () => {
  for (const leave of [false, true]) {
    const delayed = Promise.withResolvers();
    const screen = form({ platform: 'android', signIn: () => delayed.promise });
    screen.elements();
    const blur = screen.enter();
    screen.control('Email').onChangeText('person@example.test');
    screen.control('Password').onChangeText('fictional password');
    const pending = screen.control('Sign in').onPress();
    assert.equal(screen.control('Password').editable, false);
    screen.control('Cancel sign-in').onPress();
    const field = screen.control('Password');
    assert.equal(field.editable, true);
    assert.equal(field.value, '');
    assert.equal(field.accessibilityLabel, 'Password');
    assert.ok(field.secureTextEntry);
    assert.deepEqual(screen.focused, ['dismissed']);
    if (leave) blur();
    screen.frame();
    assert.deepEqual(screen.focused, leave ? ['dismissed'] : ['dismissed', 'Password']);
    delayed.resolve();
    await pending;
  }
});

for (const platform of ['ios', 'web']) {
  test(`Forgot password and route blur clear the ${platform} password draft while retaining the email`, () => {
    const screen = form({ platform });
    screen.elements();
    const leave = screen.enter();
    screen.control('Email').onChangeText('person@example.test');
    screen.control('Password').onChangeText('fictional password');
    screen.press('Forgot your password?');
    assert.deepEqual(screen.destinations, ['/(auth)/forgot-password']);
    leave();
    assert.equal(screen.control('Password').value, '');
    assert.equal(screen.control('Email').value, 'person@example.test');
  });
}

test('email-only native forms direct existing Google users to password recovery', () => {
  for (const platform of ['ios', 'android']) {
    for (const mode of ['sign-in', 'sign-up']) {
      const screen = form({ platform, mode, status: 'switch-account',
        signUp: () => assert.fail('Recovery must not create a second account.'),
      });
      assert.ok(screen.elements().some(({ type, props }) => type === 'Text' &&
        /Used Google on the web\?.*same email.*existing Mintea account/.test(props.children)));
      assert.equal(screen.control('Choose a Google account'), undefined);
      screen.control('Email').onChangeText('person@example.test');
      screen.control('Password').onChangeText('fictional password');
      screen.control('Set a Mintea password').onPress();
      assert.deepEqual(screen.destinations, ['/(auth)/forgot-password']);
      assert.equal(screen.control('Password').value, '');
      assert.deepEqual(screen.focused, ['dismissed']);
    }
  }

  const web = form({ status: 'switch-account' });
  assert.ok(web.control('Choose a Google account'));
  assert.equal(web.control('Set a Mintea password'), undefined);
});

for (const platform of ['web', 'ios', 'android']) {
  test(`leaving the ${platform} account creation form retires only its own request`, async () => {
    const reply = Promise.withResolvers();
    const checks = [];
    const screen = form({ platform, mode: 'sign-up', signUp: (_email, _password, current) => {
      checks.push(current);
      return checks.length === 1 ? reply.promise : Promise.resolve({ status: 'confirmation-required' });
    } });
    screen.elements();
    const leave = screen.enter();
    screen.control('Email').onChangeText('person@example.test');
    screen.control('Password').onChangeText('fictional password');
    const first = screen.control('Create account').onPress();
    assert.equal(checks[0](), true);
    if (platform === 'web') screen.events.get('pagehide')();
    else leave();
    assert.equal(checks[0](), false);
    assert.equal(screen.control('Password').value, '');
    screen.enter();
    screen.control('Password').onChangeText('second fictional password');
    const second = screen.control('Create account').onPress();
    assert.equal(checks[0](), false);
    assert.equal(checks[1](), true);
    await second;
    reply.reject(new Error('late failure'));
    await first;
    assert.equal(screen.control('Password').error, undefined);
    assert.ok(screen.elements().some(({ props }) => props.role === 'status' && /confirmation link/.test(props.children)));
  });
}

test('changing sign-up mode or restoring from the browser cache clears the password', () => {
  const screen = form({ mode: 'sign-up' });
  screen.elements();
  screen.enter();
  screen.control('Password').onChangeText('fictional new password');
  screen.press('Sign in');
  assert.equal(screen.control('Password').value, '');
  assert.equal(screen.control('Password').autoComplete, 'current-password');
  screen.control('Password').onChangeText('fictional cached password');
  screen.events.get('pageshow')({ persisted: true });
  assert.equal(screen.control('Password').value, '');
});

test('Cancel sign-in releases the form with accessible feedback and ignores a late rejection', async () => {
  const reply = Promise.withResolvers();
  const signals = [];
  const screen = form({ signIn: (_email, _password, attempt) => {
    signals.push(attempt.signal);
    return signals.length === 1 ? reply.promise : Promise.resolve();
  } });
  screen.control('Email').onChangeText('person@example.test');
  screen.control('Password').onChangeText('fictional password');
  const first = screen.control('Sign in').onPress();
  assert.equal(screen.control('Sign in').loading, true);
  screen.control('Cancel sign-in').onPress();
  assert.equal(signals[0].aborted, true);
  assert.ok(screen.elements().some(({ props }) => props.role === 'status' && /Sign-in canceled/.test(props.children)));
  assert.equal(screen.control('Password').value, '');
  assert.equal(screen.focused.at(-1), 'Password');
  screen.control('Password').onChangeText('different fictional password');
  await screen.control('Sign in').onPress();
  reply.reject(new Error('late failure'));
  await first;
  assert.equal(screen.control('Password').error, undefined);
  assert.equal(signals.length, 2);
});
