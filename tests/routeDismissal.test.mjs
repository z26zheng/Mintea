import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const source = new URL('../apps/mintea/lib/useDismiss.ts', import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(source, 'utf8'), {
  fileName: source.pathname, compilerOptions: { module: ts.ModuleKind.CommonJS },
});

function route() {
  const calls = [];
  let visit, active, cleanup, blur;
  let auth = null;
  let focused = true;
  const navigation = {
    isFocused: () => focused,
    addListener(event, callback) {
      assert.equal(event, 'blur');
      blur = callback;
      return () => { blur = undefined; };
    },
  };
  const modules = {
    react: {
      useCallback: callback => callback,
      useLayoutEffect(effect) { cleanup?.(); cleanup = effect(); },
      useRef(current) { return active ??= { current }; },
      useState(initial) { return [visit ??= initial, value => { visit = value; }]; },
    },
    'expo-router': {
      useNavigation: () => navigation,
      useRouter: () => ({ canGoBack: () => true, back: () => calls.push('back') }),
    },
    './auth': { useOptionalAuth: () => auth },
  };
  const exports = {};
  new Function('require', 'exports', outputText)(name => modules[name], exports);
  return {
    calls, render(next = auth) { auth = next; return exports.useDismiss('/'); },
    leave() { focused = false; blur(); }, returnToRoute() { focused = true; },
    unmount() { cleanup(); },
  };
}

test('a delayed save cannot close the next visit even when focus returns before a render', () => {
  const screen = route();
  const original = screen.render({ queryViewer: 'viewer', sessionScope: {}, isCurrentSession: () => true });
  screen.leave();
  original();
  screen.returnToRoute();
  original();
  const reopened = screen.render();
  original();
  assert.deepEqual(screen.calls, []);
  reopened();
  assert.deepEqual(screen.calls, ['back']);
  screen.unmount();
  reopened();
  assert.deepEqual(screen.calls, ['back']);
});

test('credential commit retires the original navigation callback before the next render', () => {
  const screen = route();
  let current = true;
  const prior = screen.render({ queryViewer: 'viewer', sessionScope: {}, isCurrentSession: () => current });
  current = false;
  prior();
  assert.deepEqual(screen.calls, []);
  const renewed = screen.render({ queryViewer: 'viewer', sessionScope: {}, isCurrentSession: () => true });
  prior();
  assert.deepEqual(screen.calls, []);
  renewed();
  assert.deepEqual(screen.calls, ['back']);
});

test('public information can close without an account, including during a recovery check', () => {
  const screen = route();
  const guide = screen.render(null);
  guide();
  const paused = screen.render({ queryViewer: null, sessionScope: {}, isCurrentSession: () => false });
  guide();
  paused();
  assert.deepEqual(screen.calls, ['back', 'back']);
});
