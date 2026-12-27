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

function mountTheme(window) {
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
    'react-native': {
      Platform: { OS: 'web' },
      Appearance: {
        getColorScheme: () => device,
        addChangeListener(listener) {
          changes.addEventListener('change', listener);
          return { remove: () => changes.removeEventListener('change', listener) };
        },
      },
    },
    nativewind: { colorScheme: { set: (scheme) => { applied = scheme; } } },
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
