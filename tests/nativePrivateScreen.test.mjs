import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const file = new URL('../apps/mintea/lib/deviceLock.native.tsx', import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
  fileName: file.pathname, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
});

function privateScreen(version) {
  const states = [];
  const effects = new Map();
  const protections = [];
  const released = [];
  let slot = 0;
  let scheduled = [];
  const prevent = (key) => {
    const response = Promise.withResolvers();
    protections.push({ key, ...response });
    return response.promise;
  };
  const allow = async (key) => { released.push(key); };
  const useEffect = (setup, dependencies) => {
    const id = slot++;
    const prior = effects.get(id);
    if (prior && dependencies.every((value, index) => Object.is(prior.dependencies[index], value))) return;
    scheduled.push(() => {
      prior?.cleanup?.();
      effects.set(id, { dependencies, cleanup: setup() });
    });
  };
  const jsx = (type, props) => ({ type, props });
  const modules = {
    react: {
      Activity: 'Activity', createContext: () => null, useContext: () => null, useEffect,
      useId: () => 'private-form',
      useRef: (current) => (states[slot++] ??= { current }),
      useState: (initial) => {
        const id = slot++;
        if (!(id in states)) states[id] = initial;
        return [states[id], (value) => { states[id] = typeof value === 'function' ? value(states[id]) : value; }];
      },
    },
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
    'react-native': { Platform: { OS: 'android', Version: version }, View: 'View' },
    'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView' },
    'expo-secure-store': { WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'device-only' },
    'expo-screen-capture': {
      preventScreenCaptureAsync: prevent,
      allowScreenCaptureAsync: allow,
      usePreventScreenCapture: (key) => useEffect(() => {
        void prevent(key).catch(() => {});
        return () => { void allow(key); };
      }, [key]),
    },
    '../components/ui': { ErrorNotice: 'ErrorNotice', Loading: 'Loading' },
  };
  const exports = {};
  new Function('require', 'exports', outputText)((id) => modules[id] ?? {}, exports);
  return {
    protections, released,
    render(sensitive = true) {
      slot = 0;
      scheduled = [];
      const nodes = [];
      function visit(element) {
        if (Array.isArray(element)) { element.forEach(visit); return; }
        if (!element?.props) return;
        if (typeof element.type === 'function') { visit(element.type(element.props)); return; }
        nodes.push(element);
        visit(element.props.children);
      }
      visit(exports.DeviceLockScene({ sensitive, children: jsx('PrivateForm', {}) }));
      scheduled.forEach((commit) => commit());
      return (type) => nodes.find((node) => node.type === type)?.props;
    },
    unmount() {
      for (const { cleanup } of effects.values()) cleanup?.();
      effects.clear();
    },
  };
}

test('older Android keeps the private form covered until screen protection succeeds', async () => {
  const screen = privateScreen(32);
  let get = screen.render();
  assert.equal(screen.protections.length, 1);
  assert.equal(get('PrivateForm'), undefined);
  assert.ok(get('Loading'));

  screen.protections[0].reject(new Error('Missing native activity'));
  await Promise.resolve();
  get = screen.render();
  assert.equal(get('PrivateForm'), undefined);
  get('ErrorNotice').onRetry();
  assert.equal(screen.render()('PrivateForm'), undefined);
  assert.equal(screen.protections.length, 2);
  assert.notEqual(screen.protections[0].key, screen.protections[1].key);

  screen.protections[1].resolve();
  await Promise.resolve();
  assert.ok(screen.render()('PrivateForm'));
  screen.unmount();
  assert.deepEqual(screen.released, screen.protections.map(({ key }) => key));
});

test('modern Android and ordinary older Android routes do not acquire private-form screenshot protection', () => {
  for (const [version, sensitive] of [[33, true], [32, false]]) {
    const screen = privateScreen(version);
    assert.ok(screen.render(sensitive)('PrivateForm'));
    assert.equal(screen.protections.length, 0);
  }
});
