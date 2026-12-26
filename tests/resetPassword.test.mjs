import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';

const app = new URL('../apps/mintea/', import.meta.url);

function compile(path) {
  const { outputText } = ts.transpileModule(readFileSync(new URL(path, app), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
  });
  return new Function('require', 'exports', 'requestAnimationFrame', 'cancelAnimationFrame', 'window', outputText);
}

const loadLayout = compile('app/(auth)/_layout.tsx');
const loadReset = compile('app/(auth)/reset-password.tsx');
const loadProfile = compile('components/ProfileAccess.tsx');
const loadGuard = compile('components/SessionGuard.tsx');

function fixture(os = 'web') {
  let back;
  let cursor;
  let hooks;
  let effects;
  let focused = true;
  const events = new Map();
  const destinations = [];
  const statuses = [];
  const auth = {
    session: { user: { email: 'alice@example.test' } },
    sessionVersion: 1,
    signOutStatus: null,
    isLoading: false,
    isRecoveringPassword: true,
    isUpdatingPassword: false,
    clearLinkError() {},
    signOut(status) { statuses.push(status); },
  };
  const authModule = { useAuth: () => auth, hasSupabaseClient: true };
  const modules = {
    react: {
      useState(initial) {
        const index = cursor++;
        if (!(index in hooks)) hooks[index] = initial;
        return [hooks[index], (value) => { hooks[index] = value; }];
      },
      useRef(initial) {
        const index = cursor++;
        return hooks[index] ??= { current: initial };
      },
      useEffect(effect) { effects.push(effect); },
    },
    'react/jsx-runtime': { jsx, jsxs },
    'react-native': {
      Platform: { OS: os },
      Pressable: 'Pressable',
      ScrollView: 'ScrollView',
      Text: 'Text',
      View: 'View',
      useWindowDimensions: () => ({ width: 390, fontScale: 1 }),
      BackHandler: {
        addEventListener(_name, listener) {
          back = listener;
          return { remove() { back = undefined; } };
        },
      },
    },
    'expo-router': {
      Redirect: 'Redirect', Stack: 'Stack', useIsFocused: () => focused,
      useRouter: () => ({ replace: (destination) => destinations.push(destination) }),
    },
    '../lib/auth': authModule,
    '../../lib/auth': authModule,
    './ui': { Button: 'Button', IconBadge: 'IconBadge', Loading: 'Loading', Screen: 'Screen' },
    '../../components/ui': { Button: 'Button', Field: 'Field', Loading: 'Loading', Screen: 'Screen', Title: 'Title', IconBadge: 'IconBadge' },
  };
  function load(source) {
    const exports = {};
    source((name) => {
      assert.ok(name in modules, `Missing fixture for ${name}`);
      return modules[name];
    }, exports, () => 0, () => {}, {
      addEventListener: (event, callback) => events.set(event, callback),
      removeEventListener: (event) => events.delete(event),
    });
    return exports;
  }
  const { ProfileAccess } = modules['../../components/ProfileAccess'] = load(loadProfile);
  const { SessionGuard } = modules['../../components/SessionGuard'] = load(loadGuard);
  function mount() {
    let previous;
    let slots = [];
    let cleanups = [];
    return (element) => {
      cleanups.forEach((cleanup) => cleanup?.());
      if (element.key !== previous?.key || element.type !== previous?.type) slots = [];
      previous = element;
      cursor = 0;
      hooks = slots;
      effects = [];
      const tree = element.type(element.props);
      cleanups = effects.map((effect) => effect());
      return tree;
    };
  }
  const ResetPassword = load(loadReset).default;
  const route = mount();
  return {
    auth,
    statuses,
    SessionGuard,
    ProfileAccess,
    authLayout: () => load(loadLayout).default().type(),
    reset: () => route(jsx(ResetPassword, { key: auth.sessionVersion })),
    focus: (next) => { focused = next; },
    events,
    destinations,
    mount,
    back: () => back?.(),
  };
}

function find(tree, predicate) {
  if (Array.isArray(tree)) {
    for (const child of tree) {
      const result = find(child, predicate);
      if (result) return result;
    }
    return;
  }
  if (!tree?.props) return;
  return predicate(tree) ? tree : find(tree.props.children, predicate);
}

const control = (tree, label) => find(tree, (element) => element.props.label === label);
const pressable = (tree, label) => find(tree, (element) =>
  element.type === 'Pressable' && element.props.children.props.children === label);

test('recovery intercepts other auth screens and private browser history', () => {
  const { auth, authLayout, SessionGuard } = fixture();
  const children = jsx('Page', {});
  const layout = authLayout();
  function screen(name) {
    const element = layout.props.screenLayout({ children, route: { name } });
    assert.equal(element.type, SessionGuard);
    return element.type(element.props);
  }

  assert.equal(screen('sign-in').props.href, '/(auth)/reset-password');
  assert.equal(screen('forgot-password').props.href, '/(auth)/reset-password');
  assert.equal(SessionGuard({ name: '(tabs)', children }).props.href, '/(auth)/reset-password');
  assert.equal(screen('reset-password'), children);

  auth.isRecoveringPassword = false;
  assert.equal(screen('sign-in'), children);
});

test('an interrupted account switch covers auth and private routes and explains how to finish', () => {
  for (const os of ['ios', 'android', 'web']) {
    const { auth, SessionGuard, mount, statuses } = fixture(os);
    const render = mount();
    const children = jsx('PrivateProfile', { children: 'Account balance' });
    auth.exit = { status: 'switch-account', pending: true };
    assert.equal(render(SessionGuard({ name: '(tabs)', children })).props.label, 'Signing out…');

    auth.exit = { status: 'switch-account', pending: false };
    for (const name of ['(tabs)', '(auth)/reset-password', 'transaction/[id]']) {
      const covered = render(SessionGuard({ name, children }));
      assert.equal(find(covered, (element) => element.type === 'PrivateProfile'), undefined);
      const notice = find(covered, (element) => element.props.accessibilityRole === 'alert');
      assert.match(notice.props.children.join(''), /Wait for the sign-in screen before sharing this device/);
      assert.match(notice.props.children.join(''), os === 'web' ? /allow site data, then try again/ : /Unlock your device and try again/);
      assert.ok(control(covered, 'Retry account switch'));
      assert.equal(control(covered, 'Stay signed in'), undefined);
    }
    const cover = render(SessionGuard({ name: '(tabs)', children }));
    control(cover, 'Retry account switch').props.onPress();
    assert.deepEqual(statuses, ['switch-account']);
  }
});

test('reset links require active recovery and preserve the sign-out destination', () => {
  const { auth, reset } = fixture();
  auth.isLoading = true;
  assert.equal(reset().type, 'Loading');
  auth.isLoading = false;
  auth.isRecoveringPassword = false;
  assert.equal(reset().props.href, '/(tabs)/dashboard');
  auth.session = null;
  assert.equal(reset().props.href, '/(auth)/sign-in');
  auth.signOutStatus = 'switch-account';
  assert.deepEqual(reset().props.href, {
    pathname: '/(auth)/sign-in',
    params: { status: 'switch-account' },
  });
});

test('an expired reset on launch has an explicit next step for each sign-in state', () => {
  const { auth, reset, mount, destinations } = fixture();
  auth.sessionVersion = 0;
  auth.isRecoveringPassword = false;
  const render = mount();
  const signedIn = render(reset());
  assert.equal(control(signedIn, 'Save password'), undefined);
  control(signedIn, 'Open Profile').props.onPress();
  assert.deepEqual(destinations.pop(), { pathname: '/(tabs)/settings', params: { section: 'profile' } });
  auth.session = null;
  const signedOut = render(reset());
  control(signedOut, 'Request a reset link').props.onPress();
  assert.equal(destinations.pop(), '/(auth)/forgot-password');
  control(signedOut, 'Back to sign in').props.onPress();
  assert.equal(destinations.pop(), '/(auth)/sign-in');
});

test('an expired link opened after a login or exit offers help for the current reader', () => {
  for (const signedIn of [true, false]) {
    const { auth, reset, mount } = fixture();
    auth.isRecoveringPassword = false;
    auth.sessionVersion = 5;
    auth.linkError = 'Your link has expired.';
    if (!signedIn) {
      auth.session = null;
      auth.signOutStatus = 'switch-account';
    }
    const help = mount()(reset());
    assert.ok(control(help, signedIn ? 'Open Profile' : 'Request a reset link'));
    assert.equal(control(help, 'Save password'), undefined);
  }
});

test('recovery passwords do not survive a browser history restore or leaving the route', () => {
  const { reset, mount, events, focus } = fixture();
  const render = mount();
  for (const event of ['pagehide', 'pageshow']) {
    const form = render(reset());
    control(form, 'New password').props.onChangeText('new password');
    control(form, 'Confirm new password').props.onChangeText('new password');
    events.get(event)({ persisted: true });
    const restored = render(reset());
    assert.equal(control(restored, 'New password').props.value, '');
    assert.equal(control(restored, 'Confirm new password').props.value, '');
  }
  focus(false);
  assert.equal(reset(), null);
});

test('the reset form disables actions during a password save and clears drafts for a replacement login', async () => {
  const { auth, reset, ProfileAccess, mount } = fixture();
  const render = mount();
  const saved = [];
  auth.updatePassword = async (password) => { saved.push(password); };
  let tree = render(reset());
  control(tree, 'New password').props.onChangeText('fixture password');
  control(tree, 'Confirm new password').props.onChangeText('fixture password');

  auth.isUpdatingPassword = true;
  tree = render(reset());
  assert.equal(control(tree, 'New password').props.editable, false);
  assert.equal(control(tree, 'Save password').props.loading, true);
  assert.equal(find(tree, (element) => element.type === ProfileAccess).props.busy, true);
  await control(tree, 'Confirm new password').props.onSubmitEditing();
  assert.deepEqual(saved, []);

  auth.isUpdatingPassword = false;
  tree = render(reset());
  assert.equal(find(tree, (element) => element.type === ProfileAccess).props.busy, false);
  find(tree, (element) => element.type === ProfileAccess).props.onReviewChange(true);
  tree = render(reset());
  assert.ok(control(tree, 'Save password').props.disabled);
  await control(tree, 'Confirm new password').props.onSubmitEditing();
  assert.equal(saved.length, 0);
  find(tree, (element) => element.type === ProfileAccess).props.onReviewChange(false);
  tree = render(reset());
  await control(tree, 'Save password').props.onPress();
  assert.deepEqual(saved, ['fixture password']);
  auth.sessionVersion++;
  tree = render(reset());
  assert.equal(control(tree, 'New password').props.value, '');
  assert.equal(control(tree, 'Confirm new password').props.value, '');
});

for (const os of ['web', 'android']) {
  test(`recovery sign-out and switch require confirmation on ${os}`, async () => {
    const { statuses, ProfileAccess, mount, back } = fixture(os);
    const render = mount();
    const profile = (busy) => render(jsx(ProfileAccess, {
      recovery: true, busy, fromDashboard: false, revealReview() {},
    }));
    let tree = profile(true);
    assert.equal(pressable(tree, 'Switch account').props.disabled, true);
    assert.equal(pressable(tree, 'Sign out').props.disabled, true);

    tree = profile(false);
    pressable(tree, 'Sign out').props.onPress();
    tree = profile(false);
    assert.ok(pressable(tree, 'Cancel'));
    assert.deepEqual(statuses, []);
    if (os === 'android') assert.equal(back(), true);
    else tree.props.onKeyDown({ key: 'Escape', preventDefault() {} });
    tree = profile(false);
    assert.equal(pressable(tree, 'Cancel'), undefined);
    assert.deepEqual(statuses, []);

    const label = os === 'android' ? 'Sign out' : 'Switch account';
    pressable(tree, label).props.onPress();
    tree = profile(false);
    assert.deepEqual(statuses, []);
    pressable(tree, label).props.onPress();
    assert.deepEqual(statuses, [os === 'android' ? 'signed-out' : 'switch-account']);
  });
}
