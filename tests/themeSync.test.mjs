import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

import * as themePreference from '../apps/mintea/lib/themePreference.ts';

const key = 'mintea.theme-preference';
const require = createRequire(import.meta.url);
function compile(path) {
  const file = new URL(path, import.meta.url);
  return ts.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file.pathname,
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  }).outputText;
}
const themeSource = compile('../apps/mintea/lib/theme.tsx');
const profileSource = compile('../apps/mintea/components/settings/ProfileSettings.tsx');

function storageEvent(window, changes) {
  window.dispatchEvent(Object.assign(new Event('storage'), { storageArea: window.localStorage, ...changes }));
}

function sharedStorage(initialValue) {
  let value = initialValue;
  const windows = [];
  const pending = [];
  const writes = [];

  return {
    writes,
    open() {
      const window = new EventTarget();
      function set(next, changedKey) {
        if (next === value) return;
        value = next;
        for (const other of windows) {
          if (other !== window) pending.push(() => storageEvent(other, { key: changedKey, newValue: next }));
        }
      }
      window.localStorage = {
        getItem(storageKey) {
          assert.equal(storageKey, key);
          return value;
        },
        setItem(storageKey, next) {
          assert.equal(storageKey, key);
          writes.push(next);
          set(next, storageKey);
        },
        clear() { set(null, null); },
      };
      windows.push(window);
      return window;
    },
    deliverNext() { pending.shift()?.(); },
    deliverAll() { while (pending.length) this.deliverNext(); },
  };
}

function mountTheme(window, native) {
  const initial = [];
  const effects = [];
  const changes = new EventTarget();
  let slot = 0;
  let device = 'dark';
  let applied;
  const react = {
    createContext: () => ({ Provider: 'ThemeContext' }),
    useCallback: (callback) => callback,
    useRef: (current) => react.useState(() => ({ current }))[0],
    useState(start) {
      const index = slot++;
      if (!(index in initial)) initial[index] = typeof start === 'function' ? start() : start;
      return [initial[index], (value) => { initial[index] = value; }];
    },
    useEffect(effect, deps) {
      const index = slot++;
      if (initial[index]?.deps.every((value, i) => Object.is(value, deps[i]))) return;
      effects.push(() => {
        initial[index]?.cleanup?.();
        initial[index] = { deps, cleanup: effect() };
      });
    },
  };
  const modules = {
    react: { ...react, useLayoutEffect: react.useEffect },
    'react/jsx-runtime': { jsx: (type, props) => ({ type, props }) },
    'react-native': native?.platform ?? {
      Platform: { OS: 'web' },
      Appearance: {
        getColorScheme: () => device,
        addChangeListener(listener) {
          changes.addEventListener('change', listener);
          return { remove: () => changes.removeEventListener('change', listener) };
        },
      },
    },
    nativewind: native?.runtime ?? { colorScheme: { set: (scheme) => { applied = scheme; } } },
    '@react-native-async-storage/async-storage': {
      getItem: async (storageKey) => window.localStorage.getItem(storageKey),
      setItem: async (storageKey, value) => window.localStorage.setItem(storageKey, value),
    },
    './themePreference': themePreference,
    './palette.json': { ink: {}, mint: {} },
  };
  const exports = {};
  new Function('require', 'exports', 'globalThis', themeSource)((name) => modules[name], exports, { window });

  function render() {
    slot = 0;
    const { value } = exports.ThemeProvider({}).props;
    effects.splice(0).forEach((commit) => commit());
    return value;
  }

  return {
    render,
    get applied() { return applied; },
    setDevice(value) { device = value; changes.dispatchEvent(new Event('change')); },
  };
}

// Run NativeWind's installed appearance adapter with production behavior.
// Its test-mode fallback always substitutes light when asked for System.
function nativeDevice(os, initial) {
  let device = initial;
  let override = 'unspecified';
  const requests = [];
  const appearance = new Set();
  const states = new Set();
  const current = () => override === 'unspecified' ? device : override;
  const change = (apply) => {
    const before = current();
    apply();
    if (current() !== before) for (const listener of appearance) listener({ colorScheme: current() });
  };
  const subscribe = (listeners, handler) => {
    listeners.add(handler);
    return { remove: () => listeners.delete(handler) };
  };
  const platform = {
    Platform: { OS: os, constants: { reactNativeVersion: { minor: Number(require('react-native/package.json').version.split('.')[1]) } } },
    Appearance: {
      getColorScheme: current,
      setColorScheme: (scheme) => change(() => { requests.push(scheme); override = scheme; }),
      addChangeListener: (listener) => subscribe(appearance, listener),
    },
    AppState: {
      currentState: 'active',
      addEventListener: (_, listener) => subscribe(states, listener),
    },
    AccessibilityInfo: { isReduceMotionEnabled: () => Promise.resolve(false), addEventListener() {} },
  };
  const file = require.resolve('react-native-css-interop/dist/runtime/native/appearance-observables');
  const fromAdapter = createRequire(file);
  const runtime = {};
  new Function('exports', 'require', 'process', readFileSync(file, 'utf8'))(runtime,
    name => name === 'react-native' ? platform : fromAdapter(name), { env: { NODE_ENV: 'production' } });
  return {
    platform, runtime, requests,
    scheme: () => runtime.colorScheme.get(),
    setDevice(value) { change(() => { device = value; }); },
    setState(value) {
      platform.AppState.currentState = value;
      for (const listener of states) listener(value);
    },
  };
}

for (const os of ['ios', 'android']) {
  test(os + ' System releases either native override and follows live and background changes', async () => {
    for (const [initial, opposite] of [['dark', 'light'], ['light', 'dark']]) {
      const storage = sharedStorage('system');
      const phone = nativeDevice(os, initial);
      const app = mountTheme(storage.open(), phone);
      assert.equal(app.render().isReady, false);
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(app.render().isReady, true);
      assert.equal(phone.scheme(), initial);
      phone.setDevice(opposite);
      assert.equal(phone.scheme(), opposite, 'device changes must be visible without restarting');
      await app.render().setPreference(initial);
      assert.equal(app.render().preference, initial);
      assert.equal(phone.scheme(), initial);
      phone.setDevice(initial);
      phone.setDevice(opposite);
      assert.equal(phone.scheme(), initial);
      await app.render().setPreference('system');
      assert.equal(app.render().preference, 'system');
      assert.equal(phone.scheme(), opposite);
      phone.setState('background');
      phone.setDevice(initial);
      phone.setState('active');
      assert.equal(phone.scheme(), initial);
      phone.setDevice(opposite);
      assert.equal(phone.scheme(), opposite);
      assert.deepEqual(phone.requests, ['unspecified', initial, 'unspecified']);
      assert.deepEqual(storage.writes, [initial, 'system']);
    }
  });

  test(os + ' restores a saved appearance and releases it when System is selected', async () => {
    const storage = sharedStorage('light');
    const phone = nativeDevice(os, 'dark');
    const app = mountTheme(storage.open(), phone);
    app.render();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(app.render().preference, 'light');
    assert.equal(phone.scheme(), 'light');
    assert.deepEqual(storage.writes, []);
    await app.render().setPreference('system');
    assert.equal(app.render().preference, 'system');
    assert.equal(phone.scheme(), 'dark');
    assert.deepEqual(storage.writes, ['system']);
  });
}

function renderAppearance(theme, platform = 'web') {
  const buttons = new Map();
  const saves = [];
  const pass = ({ children }) => children;
  const empty = () => null;
  const modules = {
    'react-native': {
      Platform: { OS: platform }, View: pass, Text: pass,
      useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1 }),
      Pressable: (props) => { buttons.set(props.accessibilityLabel, props); return null; },
    },
    '@expo/vector-icons/Ionicons': { __esModule: true, default: empty },
    '@tanstack/react-query': {
      useQuery: () => ({}), useIsMutating: () => 0,
      useMutation: ({ mutationFn }) => ({ mutate: (choice) => saves.push(mutationFn(choice)) }),
    },
    '@mintea/core': { profileQuery: () => ({}) },
    '../../lib/auth': { useAuth: () => ({}) },
    '../../lib/theme': { useTheme: () => ({ colors: {}, ...theme }) },
    '../overview/MonthlyCards': { LeafContours: empty },
    '../ui': { Card: pass },
    './SessionSettings': { SessionSettings: pass },
    './HouseholdPlanSettings': { HouseholdPlanSettings: empty },
    './SettingsLinks': {
      SettingsHeading: pass, SettingsLinks: empty,
      SettingsDisclosure: ({ expanded, children }) => expanded ? children : null,
    },
    './settingsCatalog': { settingsTopics: { appearance: { label: 'Appearance' } } },
    './settingsDrafts': {},
  };
  const exports = {};
  new Function('require', 'exports', profileSource)((name) => modules[name] ?? require(name), exports);
  renderToStaticMarkup(createElement(exports.ProfileSettings, { topic: 'appearance' }));
  return { buttons, settled: () => Promise.all(saves) };
}

test('Appearance follows an explicit choice and a return to System in other tabs and frames', async () => {
  const shared = sharedStorage('dark');
  const firstTab = mountTheme(shared.open());
  const secondTab = mountTheme(shared.open());
  const frame = mountTheme(shared.open());
  for (const page of [firstTab, secondTab, frame]) {
    const theme = page.render();
    assert.equal(theme.isReady, true);
    assert.equal(theme.preference, 'dark');
  }

  await firstTab.render().setPreference('light');
  assert.equal(firstTab.render().preference, 'light');
  shared.deliverAll();
  assert.equal(secondTab.render().preference, 'light');
  assert.equal(frame.render().preference, 'light');

  await secondTab.render().setPreference('system');
  shared.deliverAll();
  for (const page of [firstTab, secondTab, frame]) {
    assert.equal(page.render().preference, 'system');
    assert.equal(page.applied, 'dark');
    page.setDevice('light');
    assert.equal(page.applied, 'light');
  }
  assert.deepEqual(shared.writes, ['light', 'system']);
});

test('Appearance reads the latest theme on delayed events and ignores other storage areas', async () => {
  const shared = sharedStorage('dark');
  const firstTab = mountTheme(shared.open());
  const secondWindow = shared.open();
  const secondTab = mountTheme(secondWindow);
  firstTab.render();
  secondTab.render();

  await firstTab.render().setPreference('light');
  await firstTab.render().setPreference('system');
  storageEvent(secondWindow, { key: 'another-setting' });
  storageEvent(secondWindow, { key, storageArea: {} });
  assert.equal(secondTab.render().preference, 'dark');

  shared.deliverNext(); // The event for Light arrives after System was saved.
  assert.equal(secondTab.render().preference, 'system');
  assert.equal(secondTab.applied, 'dark');
  shared.deliverAll();

  // The UI still shows System in the first tab when a later Light write is queued.
  // Choosing System there must win even though that tab already shows it.
  const otherAppearance = renderAppearance(secondTab.render());
  otherAppearance.buttons.get('Light theme').onPress();
  await otherAppearance.settled();
  const staleAppearance = renderAppearance(firstTab.render());
  const system = staleAppearance.buttons.get('System theme');
  assert.equal(system['aria-pressed'], true);
  assert.equal(system.disabled, false);
  system.onPress();
  await staleAppearance.settled();
  shared.deliverAll();
  assert.equal(firstTab.render().preference, 'system');
  assert.equal(secondTab.render().preference, 'system');

  await firstTab.render().setPreference('light');
  shared.deliverAll();
  secondWindow.localStorage.clear();
  shared.deliverAll();
  assert.equal(firstTab.render().preference, 'system');
  assert.deepEqual(shared.writes, ['light', 'system', 'light', 'system', 'light']);
});

test('native Appearance saves a changed choice and skips the already selected choice', async () => {
  const saved = [];
  const { buttons, settled } = renderAppearance({ preference: 'system', isReady: true, setPreference: async (choice) => saved.push(choice) }, 'ios');
  buttons.get('System theme').onPress();
  buttons.get('Light theme').onPress();
  await settled();
  assert.deepEqual(saved, ['light']);
});
