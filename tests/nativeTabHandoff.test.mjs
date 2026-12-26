import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import ts from 'typescript';
import { createNativeTabHandoff, isNativeTabRemoval } from '../apps/mintea/lib/nativeTabIntent.ts';
import * as webRecovery from '../apps/mintea/lib/webSignInRecovery.ts';

const require = createRequire(import.meta.url);
const { StackActions, StackRouter } = require('expo-router/build/react-navigation/routers/StackRouter');
const { shouldPreventRemove } = require('expo-router/build/react-navigation/core/useOnPreventRemove');
const source = new URL('../apps/mintea/components/useDraftExit.tsx', import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(source, 'utf8'), {
  fileName: source.pathname, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
});
const destination = { pathname: '/(tabs)/bills', params: { fromOverview: 'calendar' } };
const activity = { pathname: '/(tabs)/transactions', params: { resetFilters: '1' } };
const scope = { userId: 'reader', monitor: {}, revision: 0 };

function fixture(platform, { routes = ['(tabs)', 'import/index', 'account/new'], connect = true } = {}) {
  const handoff = createNativeTabHandoff(() => 0);
  const config = { routeNames: ['(tabs)', 'import/index', 'account/new', 'transaction/new'], routeParamList: {}, routeGetIdList: {} };
  const stackRouter = StackRouter({ initialRouteName: routes[0] });
  let stack = stackRouter.getInitialState(config);
  for (const name of routes.slice(1)) stack = stackRouter.getStateForAction(stack, StackActions.push(name), config);
  const mounted = new Map(stack.routes.filter(({ name }) => name !== '(tabs)').map(({ key, name }) =>
    [key, { key, name, dirty: true, busy: false, hooks: [], effects: [] }]));
  let current;
  let slot;
  const top = () => stack.routes[stack.index];
  const dispatched = [];
  const opened = [];
  const router = { navigate: (target) => opened.push(target), dismissTo: (target) => opened.push(target) };
  const jsx = (type, props) => ({ type, props });
  function dispatch(action) {
    dispatched.push(action);
    const previous = mounted.get(top().key);
    const result = stackRouter.getStateForAction(stack, action, config);
    if (!result) return;
    const prevented = shouldPreventRemove({ emit(event) {
      const editor = mounted.get(event.target);
      if (!editor?.guard) return { defaultPrevented: false };
      assert.equal(editor.key, top().key, 'only the focused editor receives the decision');
      editor.onRemove(event);
      return { defaultPrevented: true };
    } }, {}, stack.routes, result.routes, action);
    if (!prevented) {
      stack = result;
      if (previous) render(previous);
      const editor = mounted.get(top().key);
      if (editor && editor !== previous) render(editor);
    }
  }
  const modules = {
    'react/jsx-runtime': { jsx, jsxs: jsx },
    react: {
      useCallback: (fn) => fn,
      useRef(initial) { const index = slot++; return current.hooks[index] ??= { current: initial }; },
      useState(initial) {
        const index = slot++;
        const editor = current;
        if (!(index in editor.hooks)) editor.hooks[index] = initial;
        return [editor.hooks[index], (value) => {
          editor.hooks[index] = typeof value === 'function' ? value(editor.hooks[index]) : value;
        }];
      },
      useEffect(fn, deps) {
        const index = slot++;
        const previous = current.hooks[index];
        if (previous && deps.every((dep, at) => dep === previous.deps[at])) return;
        current.effects.push(() => {
          previous?.cleanup?.();
          current.hooks[index] = { deps, cleanup: fn() };
        });
      },
    },
    'react-native': { Platform: { OS: platform }, Keyboard: { dismiss() {} }, Text: 'Text' },
    'expo-router': { useNavigation: () => ({ dispatch }), usePathname: () => '/transaction/new', useRoute: () => current,
      useIsFocused: () => current.key === top().key, useFocusEffect() {} },
    'expo-router/react-navigation': { usePreventRemove(guard, onRemove) { Object.assign(current, { guard, onRemove }); } },
    '../lib/nativeTabIntent': { nativeTabHandoff: handoff, isNativeTabRemoval },
    '../lib/transactionEditorExit': {}, './LedgerActionDialog': { LedgerActionDialog: 'Dialog' }, './ui': { Button: 'Button' },
    '../lib/webSignInRecovery': webRecovery,
  };
  modules.react.useLayoutEffect = modules.react.useEffect;
  const out = {};
  new Function('require', 'exports', 'setTimeout', 'clearTimeout', outputText)((name) => modules[name], out, () => 0, () => {});
  function render(editor) {
    current = editor;
    slot = 0;
    editor.draft = out.useDraftExit({ dirty: editor.dirty, busy: editor.busy, dismiss() {}, message: editor.name });
    editor.effects.splice(0).forEach((effect) => effect());
  }
  if (connect) mounted.forEach(render);
  function discard(label = 'Discard changes') {
    const editor = mounted.get(top().key);
    render(editor);
    assert.ok(editor.draft.confirmation, 'discard decision is offered');
    editor.draft.confirmation.props.children.find((child) => child.props.label === label).props.onPress();
    render(editor);
    if (platform === 'ios' && label === 'Discard changes') {
      assert.equal(editor.draft.confirmation.props.visible, false);
      editor.draft.confirmation.props.onDismiss();
      render(editor);
    }
  }
  return { handoff, dispatched, opened, discard,
    start(target = destination) { handoff.open(router, stack, target, scope, 100); },
    advance(ready = true, nextScope = scope) { handoff.advance(stack, nextScope, ready, router, dispatch); },
    routes: () => stack.routes.map(({ name }) => name),
    top,
    connect() { render(mounted.get(top().key)); },
    busy(value) { const editor = mounted.get(top().key); editor.busy = value; render(editor); },
    save() { const editor = mounted.get(top().key); editor.dirty = editor.busy = false; render(editor); dispatch(StackActions.pop()); },
  };
}

for (const platform of ['android', 'ios']) {
  test(`the ${platform} Bills shortcut asks each editor in order after the previous one closes`, () => {
    const screen = fixture(platform);
    screen.start();
    screen.advance();
    assert.deepEqual(screen.routes(), ['(tabs)', 'import/index', 'account/new']);
    screen.discard();
    assert.equal(screen.dispatched.length, 1);
    screen.advance();
    assert.deepEqual(screen.routes(), ['(tabs)', 'import/index']);
    screen.advance();
    screen.discard();
    screen.advance();
    assert.deepEqual(screen.routes(), ['(tabs)']);
    screen.advance();
    assert.deepEqual(screen.opened, [destination]);
    assert.ok(screen.dispatched.every((action) => action.type === 'POP' && action.payload.count === 1));
  });
}

test('Keep editing on the lower draft cancels the rest of the handoff', () => {
  const screen = fixture('android');
  screen.start(); screen.advance(); screen.discard(); screen.advance();
  screen.advance(); screen.start(activity); screen.discard('Keep editing'); screen.advance();
  assert.deepEqual(screen.routes(), ['(tabs)', 'import/index']);
  assert.deepEqual(screen.opened, []);
  assert.equal(screen.handoff.getSnapshot(), null);
});

test('a handoff waits out a busy editor and continues after a successful save without prompting for its old draft', () => {
  const screen = fixture('android');
  screen.busy(true);
  screen.start(); screen.advance(); screen.advance();
  assert.deepEqual(screen.routes(), ['(tabs)', 'import/index', 'account/new']);
  assert.equal(screen.dispatched.length, 1);
  screen.save(); screen.advance();
  assert.deepEqual(screen.routes(), ['(tabs)', 'import/index']);
  screen.discard(); screen.advance(); screen.advance();
  assert.deepEqual(screen.opened, [destination]);
});

test('an editor that becomes idle with a dirty draft still asks before leaving', () => {
  const screen = fixture('android');
  screen.busy(true);
  screen.start(); screen.advance();
  screen.busy(false);
  screen.discard('Keep editing'); screen.advance();
  assert.deepEqual(screen.routes(), ['(tabs)', 'import/index', 'account/new']);
  assert.deepEqual(screen.opened, []);
  assert.equal(screen.handoff.getSnapshot(), null);
});

test('a cold editor replaces only its own route and opens the requested tab once', () => {
  const screen = fixture('ios', { routes: ['transaction/new'] });
  screen.start(); screen.advance(); screen.discard(); screen.advance(); screen.advance();
  assert.deepEqual(screen.routes(), ['(tabs)']);
  assert.deepEqual(screen.top().params, { screen: 'bills', params: { fromOverview: 'calendar' } });
  assert.deepEqual(screen.opened, []);
});

test('a second tab shortcut keeps the existing reviews and opens the new destination', () => {
  const screen = fixture('android');
  screen.start(); screen.advance();
  screen.start(activity); screen.advance();
  assert.equal(screen.dispatched.length, 1);
  screen.discard(); screen.advance();
  screen.advance(); screen.discard(); screen.advance(); screen.advance();
  assert.deepEqual(screen.routes(), ['(tabs)']);
  assert.deepEqual(screen.opened, [activity]);
});

test('a notification can change the destination while reviewing a cold editor', () => {
  const screen = fixture('ios', { routes: ['transaction/new'] });
  screen.start(); screen.advance();
  screen.start('/(tabs)/notifications'); screen.advance();
  assert.equal(screen.dispatched.length, 1);
  screen.discard(); screen.advance(); screen.advance();
  assert.deepEqual(screen.routes(), ['(tabs)']);
  assert.deepEqual(screen.top().params, { screen: 'notifications', params: undefined });
  assert.deepEqual(screen.opened, []);
});

test('a detached guard delays removal and a new access scope rejects the old confirmation', () => {
  const screen = fixture('android', { routes: ['transaction/new'], connect: false });
  screen.start(); screen.advance();
  assert.deepEqual(screen.dispatched, []);
  screen.connect(); screen.advance(); screen.discard();
  screen.advance(false);
  assert.equal(screen.dispatched.length, 1);
  screen.advance(true, { ...scope, revision: 1 });
  assert.equal(screen.dispatched.length, 1);
  assert.deepEqual(screen.routes(), ['transaction/new']);
  assert.equal(screen.handoff.getSnapshot(), null);
});
