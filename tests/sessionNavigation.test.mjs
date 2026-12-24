import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { MutationObserver, QueryClient } from '@tanstack/react-query';
import * as jsxRuntime from 'react/jsx-runtime';
import ts from 'typescript';
import * as authSession from '../apps/mintea/lib/authSession.ts';
import * as sessionState from '../apps/mintea/lib/sessionState.ts';

function compile(file) {
  const { outputText } = ts.transpileModule(readFileSync(new URL(`../apps/mintea/${file}`, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  });
  return new Function('require', 'exports', 'window', outputText);
}

const loadCurrentRoute = compile('lib/useCurrentRoute.ts');
const loadDismiss = compile('lib/useDismiss.ts');
const loadInvitation = compile('app/family/accept.tsx');
const authSessionKey = 'fixture-session';
const originalLogin = '12345678-1234-1234-1234-123456789abc';
const newLogin = 'abcdefab-1234-1234-1234-123456789abc';

function session(user, login, credential = 'first-token') {
  const claims = Buffer.from(JSON.stringify({ sub: user, session_id: login })).toString('base64url');
  return { user: { id: user }, access_token: `fixture.${claims}.${credential}` };
}

function actionWithLabel(tree, label) {
  if (Array.isArray(tree)) {
    return tree.map((child) => actionWithLabel(child, label)).find(Boolean);
  }
  if (!tree?.props) return undefined;
  return tree.props.label === label ? tree.props.onPress : actionWithLabel(tree.props.children, label);
}

function mount() {
  const original = session('reader', originalLogin);
  let stored = original;
  let focused = true;
  let canGoBack = true;
  let pending;
  const response = Promise.withResolvers();
  const cleanups = [];
  const actions = [];
  const values = new Map();
  const cache = new QueryClient();
  const browser = { localStorage: {
    getItem: (key) => key === authSessionKey ? (stored ? JSON.stringify(stored) : null) : values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  } };
  const router = {
    canGoBack: () => canGoBack,
    back: () => actions.push('back'),
    replace: (href) => actions.push(href),
  };
  function useMutation(options) {
    const observer = new MutationObserver(cache, options);
    return { mutate: () => { pending = observer.mutate(); } };
  }
  const modules = {
    react: {
      useCallback: (callback) => callback,
      useLayoutEffect: (effect) => cleanups.push(effect()),
      useRef: (current) => ({ current }),
      useState: (value) => [value, () => {}],
    },
    'react/jsx-runtime': jsxRuntime,
    'react-native': { Platform: { OS: 'web' }, ScrollView: 'ScrollView', Text: 'Text', View: 'View' },
    'expo-router': {
      useRouter: () => router,
      useNavigation: () => ({ isFocused: () => focused }),
      useLocalSearchParams: () => ({ token: 'fixture-invitation' }),
    },
    '@tanstack/react-query': { useQueryClient: () => cache, useMutation },
    '@mintea/core': { acceptFamilyInvitation: () => response.promise },
    './auth': { useAuth: () => ({ session: original, isRecoveringPassword: false, sessionVersion: 1 }), useClient: () => ({}) },
    './authSession': authSession,
    './sessionState': sessionState,
    './sessionStorage': { authSessionKey },
    '../../components/ui': { Button: 'Button', Card: 'Card', Field: 'Field', IconBadge: 'Icon', ModalHeader: 'Header', Screen: 'Screen' },
  };
  function load(compiled) {
    const exports = {};
    compiled((name) => {
      const path = name.replace('../../lib/', './');
      assert.ok(Object.hasOwn(modules, path), name);
      return modules[path];
    }, exports, browser);
    return exports;
  }
  modules['./useCurrentRoute'] = load(loadCurrentRoute);
  const { useDismiss } = load(loadDismiss);
  const invitation = load(loadInvitation);
  return {
    actions, cache,
    detach() { cleanups.forEach((cleanup) => cleanup()); },
    leaveRoute() { focused = false; },
    withoutHistory() { canGoBack = false; },
    replaceStored(value) { stored = value; },
    markExit() { authSession.browserExitWarning(browser, authSessionKey, originalLogin).mark('switch-account'); },
    save() {
      const dismiss = useDismiss('/accounts');
      useMutation({ mutationFn: () => response.promise, onSuccess: dismiss }).mutate();
    },
    join() {
      actionWithLabel(invitation.default().type(), 'Leave current family and join')();
    },
    finish() {
      response.resolve();
      return pending;
    },
  };
}

for (const start of ['save', 'join']) {
  test(`a delayed ${start} cannot navigate after sign-out, a replacement login or a different screen`, async () => {
    for (const change of [
      (screen) => screen.replaceStored(null),
      (screen) => screen.replaceStored(session('another-reader', newLogin)),
      (screen) => screen.replaceStored(session('reader', newLogin)),
      (screen) => screen.markExit(),
      (screen) => screen.detach(),
      (screen) => screen.leaveRoute(),
    ]) {
      const screen = mount();
      screen[start]();
      change(screen);
      await screen.finish();
      assert.deepEqual(screen.actions, []);
    }
  });
}

test('a save can still go back or use its fallback with the same login', async () => {
  const back = mount();
  back.save();
  back.replaceStored(session('reader', originalLogin, 'refreshed-token'));
  await back.finish();
  assert.deepEqual(back.actions, ['back']);

  const fallback = mount();
  fallback.withoutHistory();
  fallback.save();
  await fallback.finish();
  assert.deepEqual(fallback.actions, ['/accounts']);
});

test('a completed invitation clears the original cache and opens the Dashboard', async () => {
  const screen = mount();
  screen.cache.setQueryData(['profile'], { household: 'previous-household' });
  screen.join();
  await screen.finish();
  assert.equal(screen.cache.getQueryData(['profile']), undefined);
  assert.deepEqual(screen.actions, ['/(tabs)/dashboard']);
});
