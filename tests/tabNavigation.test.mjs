import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { dismissalHarness } from './support/iosDismissal.mjs';

import * as appDestinations from '../apps/mintea/lib/appDestinations.ts';
import * as modalRouteFocus from '../apps/mintea/lib/modalRouteFocus.ts';
import * as publicResources from '../apps/mintea/lib/publicResources.ts';
import * as workspaceCommands from '../apps/mintea/lib/workspaceCommands.ts';

const { destinations, workspacePages } = appDestinations;

const require = createRequire(import.meta.url);
function load(file, modules, document, globals = {}) {
  const source = readFileSync(new URL(`../apps/mintea/components/${file}`, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    fileName: file, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  const exports = {};
  new Function('exports', 'require', 'document', ...Object.keys(globals), outputText)(
    exports, (name) => modules[name] ?? require(name), document, ...Object.values(globals),
  );
  return exports;
}

function keyboardNavigation(os, compact = true, { width = compact ? 390 : 1100, height = 850, session } = {}) {
  const events = new EventEmitter();
  let keyboardVisible = false;
  let editing = false;
  let commit;
  let disconnect;
  let changes = 0;
  const subscribe = (event, listener) => {
    events.on(event, listener);
    return { remove: () => events.off(event, listener) };
  };
  const appState = { currentState: 'active', addEventListener: subscribe };
  const node = (type, props) => ({ type, props });
  const { AppNavigation, ProfileShortcut } = load('AppNavigation.tsx', {
    react: {
      useState: () => [editing, (value) => { editing = value; }],
      useEffect: (effect) => { commit = effect; },
      useSyncExternalStore: (listen, read) => {
        commit = () => listen(() => { changes++; });
        return read();
      },
    },
    'react/jsx-runtime': { jsx: node, jsxs: node, Fragment: 'Fragment' },
    'react-native': { AppState: appState, Keyboard: { isVisible: () => keyboardVisible, addListener: subscribe },
      Platform: { OS: os }, View: 'View', Text: 'Text', Pressable: 'Pressable', ScrollView: 'ScrollView',
      useWindowDimensions: () => ({ height }) },
    'expo-router': { Link: 'Link' },
    '@expo/vector-icons/Ionicons': { default: 'Icon' },
    '@tanstack/react-query': { useQuery: () => ({ data: [] }) },
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) },
    '@mintea/core': { countUnreadNotifications: () => 0, notificationsQuery: () => ({}) },
    '../lib/appDestinations': appDestinations,
    '../lib/choiceKeyboard': {},
    '../lib/routeModal': { useRememberRouteModal: () => () => {} },
    '../lib/auth': { useAuth: () => ({ session }) },
    '../lib/breakpoints': { useBreakpoint: () => ({ width, isCompact: compact }) },
    '../lib/theme': { useTheme: () => ({ colors: {} }) },
    './BrandMark': { MinteaLockup: 'Brand', MinteaMark: 'Brand' },
    './navigation/usePageIntent': { usePageIntent: () => () => ({}) },
    './navigation/WorkspaceSearch': { WorkspaceSearchButton: 'Search' },
  });
  return {
    profile(placement = 'more') { return ProfileShortcut({ placement }); },
    render(route = 'dashboard') {
      const tree = AppNavigation({ current: route });
      disconnect ??= commit?.();
      return tree;
    },
    suspend() { disconnect?.(); disconnect = undefined; },
    setKeyboard(visible) {
      // React Native updates its own snapshot even with the tab bar detached.
      keyboardVisible = visible;
      events.emit(visible ? 'keyboardDidShow' : 'keyboardDidHide');
    },
    setAppState(status) { appState.currentState = status; events.emit('change', status); },
    listeners: (name) => events.listenerCount(name),
    get changes() { return changes; },
  };
}

test('signed-in sidebars pin Profile below the scrolling destinations in narrow rails and short windows', () => {
  const session = { user: { id: 'private-session', email: 'private-account@example.test' } };
  for (const [width, expectedPlacement] of [[900, 'rail'], [1280, 'sidebar']]) {
    const navigation = keyboardNavigation('web', false, { width, height: 480, session });
    const [scroll, footer] = navigation.render().props.children;
    assert.equal(scroll.type, 'ScrollView');
    assert.match(scroll.props.className, /min-h-0 flex-1/);
    assert.notEqual(scroll.props.showsVerticalScrollIndicator, false);
    assert.equal(footer.props.placement, expectedPlacement);
    const shortcut = navigation.profile(expectedPlacement);
    assert.match(shortcut.props.className, /shrink-0/);
    assert.doesNotMatch(JSON.stringify(shortcut), /private-session|private-account/);
  }
});

test('short sidebars and rails conserve height while keeping Search and every main link reachable', () => {
  for (const width of [900, 1280]) {
    const side = keyboardNavigation('web', false, { width, height: 720, session: { user: { id: 'reader' } } });
    const [scroll, footer] = side.render().props.children;
    assert.equal(footer.props.placement, width === 900 ? 'rail' : 'sidebar');
    const [top] = scroll.props.children;
    const [brand, search] = top.props.children;
    assert.match(brand.props.children.props.className, /min-h-11/);
    assert.equal(search.type, 'Search');
    assert.equal(search.props.short, true);
    if (width === 1280) {
      assert.match(top.props.className, /flex-row/);
      assert.doesNotMatch(top.props.className, /flex-wrap/);
      assert.match(brand.props.children.props.className, /w-11/);
      assert.equal(brand.props.children.props.children.props.size, 34);
      assert.equal(brand.props.children.props.accessibilityLabel, 'Mintea overview');
    }
    const items = [];
    function visit(node) {
      if (Array.isArray(node)) return node.forEach(visit);
      if (!node?.props) return;
      if (node.type === 'Link' && node !== brand) items.push(node);
      visit(node.props.children);
    }
    visit(scroll);
    assert.equal(items.length, 12);
    const credit = items.find(({ props }) => props.href === '/credit');
    assert.equal(credit?.props.children.props.accessibilityLabel, width === 900 ? 'Credit' : 'Credit center');
    assert.equal(items.at(-1).props.href, '/(tabs)/settings');
    assert.ok(items.every(({ props }) => props.children.props.className.includes('min-h-11')));
  }
});

test('Profile links only to the signed-in identity panel and provides visible action words on all placements', () => {
  const session = { user: { id: 'reader' } };
  for (const [os, placement] of [['web', 'rail'], ['web', 'sidebar'], ['ios', 'more'], ['android', 'more']]) {
    const nav = keyboardNavigation(os, placement === 'more', { session });
    const link = nav.profile(placement).props.children;
    assert.deepEqual(link.props.href, { pathname: '/(tabs)/settings', params: { section: 'profile', task: 'identity' } });
    assert.equal(link.props.asChild, true);
    const button = link.props.children.props;
    assert.equal(button.accessibilityRole, 'link');
    assert.equal(button.accessibilityLabel, 'Profile. Switch account or sign out.');
    assert.equal(button.onPress, undefined);
    assert.match(JSON.stringify(button.children), /"children":"Profile".*"children":"Switch account or sign out"/);
    assert.equal(keyboardNavigation(os).profile(placement), null);
  }
  assert.equal(keyboardNavigation('ios', true, { session }).render().props.children.length, appDestinations.phone.length);
});

for (const os of ['android', 'ios']) {
  test(`${os} restores the bottom bar after the keyboard hides while the scene is suspended`, () => {
    const nav = keyboardNavigation(os);
    assert.ok(nav.render());
    nav.setKeyboard(true);
    assert.equal(nav.render(), null);

    nav.suspend();
    assert.equal(nav.listeners('keyboardDidHide'), 0);
    nav.setAppState('background');
    nav.setKeyboard(false);
    nav.setAppState('active');
    assert.ok(nav.render('bills'), 'Bills has a visible bottom bar when the tab scene reconnects');
    assert.equal(nav.listeners('keyboardDidShow'), 1);

    nav.setKeyboard(true);
    nav.suspend();
    assert.equal(nav.render('bills'), null, 'reconnection respects a keyboard that remained visible');
    nav.setKeyboard(false);
    assert.ok(nav.render('bills'));
    nav.suspend();
    assert.deepEqual(['keyboardDidShow', 'keyboardDidHide', 'change'].map(nav.listeners), [0, 0, 0]);
  });

  test(`${os} compact navigation rereads keyboard visibility on app state changes`, () => {
    const nav = keyboardNavigation(os);
    nav.render();
    nav.setKeyboard(true);
    assert.equal(nav.render(), null);
    const before = nav.changes;
    nav.setAppState('background');
    assert.equal(nav.changes, before + 1);
    assert.ok(nav.render());
    nav.setAppState('active');
    assert.equal(nav.changes, before + 2);
    assert.equal(nav.render(), null);
    nav.setKeyboard(false);
    assert.ok(nav.render());
  });
}

test('web and wide navigation do not subscribe to native keyboard events', () => {
  for (const [os, compact] of [['web', true], ['android', false], ['ios', false]]) {
    const nav = keyboardNavigation(os, compact);
    nav.setKeyboard(true);
    assert.ok(nav.render());
    assert.deepEqual(['keyboardDidShow', 'keyboardDidHide', 'change'].map(nav.listeners), [0, 0, 0]);
  }
});

test('compact More represents its own page and keeps the visual highlight on child pages', () => {
  const nav = keyboardNavigation('web');
  const moreLink = (route) => nav.render(route).props.children
    .find(({ props }) => props.href === '/(tabs)/more').props.children.props;
  const more = moreLink('more');
  assert.equal(more['aria-current'], 'page');
  assert.equal(more.accessibilityState.selected, true);
  const bills = moreLink('bills');
  assert.equal(bills['aria-current'], undefined);
  assert.equal(bills.accessibilityState.selected, false);
  assert.equal(bills.children[0].props.className, more.children[0].props.className);
  assert.equal(bills.children[1].props.className, more.children[1].props.className);
});

test('compact navigation reserves the same icon space and gives the selected destination a visible pill', () => {
  const nav = keyboardNavigation('web');
  const links = nav.render('accounts').props.children.map(({ props }) => props.children.props);
  for (const link of links) {
    const [icon, label] = link.children;
    assert.match(icon.props.className, /h-7 w-11/);
    assert.equal(icon.props.className.includes('bg-mint-100/70'), link['aria-current'] === 'page');
    assert.equal(label.props.maxFontSizeMultiplier, 2);
    assert.equal(label.props.numberOfLines, 2);
  }
});

test('native phone navigation announces More as selected while showing a secondary tab', () => {
  for (const os of ['android', 'ios']) {
    const nav = keyboardNavigation(os);
    function selected(route) {
      return nav.render(route).props.children
        .filter(({ props }) => props.children.props.accessibilityState.selected)
        .map(({ props }) => props.href);
    }
    for (const route of ['more', 'bills', 'plan', 'reports', 'notifications', 'settings']) {
      assert.deepEqual(selected(route), ['/(tabs)/more'], `${os}: ${route}`);
    }
    assert.deepEqual(selected('accounts'), ['/(tabs)/accounts']);
  }
});

test('only the focused web tab owns the keyboard target', () => {
  let focused = false;
  const { TabScene } = load('TabScene.web.tsx', {
    'expo-router': { useIsFocused: () => focused }, './tabScene.web.css': {},
  });
  const page = () => renderToStaticMarkup(createElement(TabScene, { label: 'Budget' }, createElement('p', null, 'private data')));
  const hidden = page();
  assert.match(hidden, /inert=""/);
  assert.doesNotMatch(hidden, /mintea-content|Opening page/);
  focused = true;
  const visible = page();
  assert.match(visible, /<main .*aria-label="Budget".*id="mintea-content".*tabindex="-1"/i);
  assert.doesNotMatch(visible, /inert=/);
  assert.match(visible, /role="status"><span>Opening Budget…<\/span>/);
  assert.doesNotMatch(hidden, /Opening Budget/);
});

function browserTitles(loadFont = async () => {}, fonts, initialTitle = publicResources.landingSiteTitle) {
  let segments = [];
  const landingTitle = 'Mintea — Free budgeting and personal finance';
  const document = { title: initialTitle, fonts };
  const ref = {};
  const { WebDestinationTitle } = load('WebDestinationTitle.tsx', {
    '@expo/vector-icons/Ionicons': { __esModule: true, default: { loadFont, getFontFamily: () => 'ionicons' } },
    'expo-router': { useSegments: () => segments },
    '../lib/appDestinations': { destinations, workspacePages },
    '../lib/publicResources': publicResources,
    react: { useEffect(effect) { effect(); }, useRef: () => ref },
  }, document);
  return {
    landingTitle,
    open(...route) {
      segments = route;
      WebDestinationTitle();
      return document.title;
    },
  };
}

test('web starts the workspace font on direct app links and skips public reading pages', async () => {
  const calls = [];
  const browser = browserTitles(async () => { calls.push('register'); }, { load: (name) => calls.push(name) });
  for (const route of [[], ['help'], ['privacy'], ['delete-account'], ['+not-found']]) browser.open(...route);
  assert.deepEqual(calls, []);
  assert.equal(browser.open('(tabs)', 'dashboard'), 'Overview · Mintea');
  assert.deepEqual(calls, ['register']);
  await Promise.resolve();
  assert.deepEqual(calls, ['register', '16px "ionicons"']);
  const offline = browserTitles(async () => { throw new Error('offline'); });
  assert.equal(offline.open('preview'), 'Product preview · Mintea');
});

test('a direct public resource keeps its own title and restores the homepage title after navigation', () => {
  for (const [route, page] of Object.entries(publicResources.publicResources)) {
    const initial = `${page.title} · Mintea`;
    const browser = browserTitles(undefined, undefined, initial);
    assert.equal(browser.open(route), initial);
    assert.equal(browser.open(), publicResources.landingSiteTitle);
  }
});

test('app imports select icon families directly so Expo does not bundle every font', () => {
  for (const folder of ['app', 'components', 'lib']) {
    const root = new URL(`../apps/mintea/${folder}/`, import.meta.url);
    for (const file of readdirSync(root, { recursive: true })) {
      if (!/\.tsx?$/.test(file)) continue;
      assert.doesNotMatch(readFileSync(new URL(file, root), 'utf8'), /['"]@expo\/vector-icons['"]/, file);
    }
  }
});

test('root title follows direct links and the active destination through nested Back', () => {
  const browser = browserTitles();
  assert.equal(browser.open('holdings'), 'Investments · Mintea');
  assert.equal(browser.open('account', 'history'), 'Balance history · Mintea');
  assert.equal(browser.open('holdings'), 'Investments · Mintea');
  assert.equal(browser.open('family'), 'Family · Mintea');
  assert.equal(browser.open('family', 'accept'), 'Join a family · Mintea');
  assert.equal(browser.open('(tabs)', 'accounts'), 'Accounts · Mintea');
  assert.equal(browser.open('account', '[id]'), 'Account details · Mintea');
  assert.equal(browser.open('(tabs)', 'accounts'), 'Accounts · Mintea');
  assert.equal(browser.open('(tabs)', 'budget'), 'Budget · Mintea');
  assert.equal(browser.open('transaction', '[id]'), 'Transaction details · Mintea');
  assert.equal(browser.open('(auth)', 'sign-in'), 'Sign in · Mintea');
  assert.equal(browser.open('(auth)', 'auth', 'callback'), 'Finish sign-in · Mintea');
  assert.equal(browser.open('preview'), 'Product preview · Mintea');
  assert.equal(browser.open(), browser.landingTitle);
  assert.equal(browser.open('account', 'Sample brokerage (personal)'), browser.landingTitle);
});

test('a late workspace main inherits loading focus without taking it from a control', () => {
  let focused = true;
  const { TabScene } = load('TabScene.web.tsx', {
    'expo-router': { useIsFocused: () => focused }, './tabScene.web.css': {},
  });
  const frame = {};
  const doc = { activeElement: frame, visibilityState: 'visible' };
  const calls = [];
  const main = {
    ownerDocument: doc, closest: (selector) => selector === '.mintea-detail-scene' ? frame : null,
    focus: (opts) => calls.push(opts),
  };
  const mount = () => TabScene({ label: 'Investments' }).props.ref?.(main);
  mount();
  assert.deepEqual(calls, [{ preventScroll: true }]);
  doc.activeElement = {};
  mount();
  doc.activeElement = frame;
  doc.visibilityState = 'hidden';
  mount();
  doc.visibilityState = 'visible';
  focused = false;
  mount();
  assert.equal(calls.length, 1);
});

test('Family and Investments keep search, a single main target and the selected desktop destination', () => {
  let wide = true;
  let focused = true;
  const { WebDetailScene } = load('WebDetailScene.web.tsx', {
    'expo-router': { useIsFocused: () => focused },
    '../lib/appDestinations': appDestinations,
    './WebDestinationTitle': { webDestinationTitle: (name) => workspacePages[name.replace(/\/index$/, '')]?.label },
    './webDetailScene.css': {},
  });
  const { WorkspacePage } = load('WorkspacePage.web.tsx', {
    'expo-router': { useIsFocused: () => focused },
    'react-native': { View: ({ children }) => children },
    '../lib/appDestinations': { workspacePages },
    '../lib/breakpoints': { useBreakpoint: () => ({ isWide: wide }) },
    '../lib/useAdoptDeviceTimezone': { useAdoptDeviceTimezone: () => {} },
    './AppNavigation': { AppNavigation: ({ current }) => createElement('nav', null, current) },
    './TabScene': load('TabScene.web.tsx', { 'expo-router': { useIsFocused: () => focused }, './tabScene.web.css': {} }),
    './navigation/WorkspaceSearch': { WorkspaceSearchProvider: ({ children }) => createElement('section', { 'aria-label': 'Search' }, children) },
  });
  for (const [route, { label }] of Object.entries(workspacePages)) {
    wide = focused = true;
    const render = (name = route + '/index') => renderToStaticMarkup(createElement(WebDetailScene, { route: name },
      createElement(WorkspacePage, { route }, createElement('p', null, 'page content'))));
    const desktop = render();
    assert.equal(desktop.match(/<main\b/g)?.length, 1);
    assert.match(desktop, new RegExp(`<nav>${route}</nav><main .*aria-label="${label}"`));
    assert.match(desktop, /aria-label="Search"/);
    assert.equal(desktop.match(/id="mintea-content"/g)?.length, 1);
    wide = false;
    assert.doesNotMatch(render(), /<nav>/);
    assert.match(render(), /id="mintea-content"/);
    assert.equal(render(route).match(/<main\b/g)?.length, 1);
    wide = true;
    focused = false;
    assert.doesNotMatch(render(), /<nav>|id="mintea-content"/);
    assert.match(render(), /inert=""/);
  }
  assert.match(renderToStaticMarkup(createElement(WebDetailScene, { route: 'family/accept' })), /^<main\b/);
});

test('the native root pages keep their own sheet navigation', () => {
  const { WorkspacePage, useWorkspaceSidebar } = load('WorkspacePage.tsx', {});
  const child = createElement('p', null, 'native content');
  assert.equal(useWorkspaceSidebar(), false);
  assert.equal(WorkspacePage({ route: 'family', children: child }), child);
  assert.equal(WorkspacePage({ route: 'holdings', children: child }), child);
});

test('every browser destination file has a static title', () => {
  const browser = browserTitles();
  const routeFiles = readdirSync(new URL('../apps/mintea/app/', import.meta.url), { recursive: true })
    .filter((file) => file.endsWith('.tsx') && !file.endsWith('.native.tsx') &&
      !file.endsWith('_layout.tsx') && !['index.tsx', '+native-intent.tsx'].includes(file));
  for (const file of routeFiles) {
    const route = file.replace(/\.tsx$/, '').replace(/\/index$/, '').split('/');
    assert.match(browser.open(...route), / · Mintea$/, `Missing title for ${file}`);
  }
});

test('the skip link precedes the workspace, respects access checks, and avoids adding a URL fragment', () => {
  let blocked = false;
  let focused = true;
  let skip;
  const calls = [];
  const runtime = require('react/jsx-runtime');
  const platform = { OS: 'web' };
  const { WorkspaceSearchProvider } = load('navigation/WorkspaceSearch.tsx', {
    '../../lib/useIosDismissalRecovery': { useIosDismissalRecovery() {} },
    'expo-router': { useIsFocused: () => focused, useRouter: () => ({}) },
    'react-native': { Platform: platform }, '@expo/vector-icons/Ionicons': {},
    '../../lib/modalRouteFocus': modalRouteFocus,
    '../../lib/routeModal': { useRememberRouteModal: () => () => {} },
    '../../lib/theme': {}, '../../lib/accountAccessBoundary': { useTabAccess: () => ({ blocked }) },
    '../../lib/workspaceCommands': {}, './WorkspaceSearchPanel': {},
    'react/jsx-runtime': { ...runtime, jsx(type, props, key) {
      if (type === 'a') skip = props;
      return runtime.jsx(type, props, key);
    } },
  }, { getElementById: (id) => ({ focus: (opts) => calls.push({ id, ...opts }) }) });
  const render = () => renderToStaticMarkup(createElement(WorkspaceSearchProvider, null, 'Workspace'));
  assert.match(render(), /href="#mintea-content".*>Skip to content<\/a>Workspace/);
  skip.onClick({ preventDefault: () => calls.push('cancel') });
  assert.deepEqual(calls, ['cancel', { id: 'mintea-content', preventScroll: true }]);
  blocked = true;
  assert.doesNotMatch(render(), /Skip to content/);
  blocked = false;
  focused = false;
  assert.doesNotMatch(render(), /Skip to content/);
  focused = true;
  platform.OS = 'ios';
  assert.doesNotMatch(render(), /Skip to content/);
});

function workspaceSearch(platform, placement = 'sidebar') {
  const dismissal = dismissalHarness(platform);
  let blocked = false;
  let phase = 'closed';
  let slot = 0;
  let layout;
  let cleanUp;
  let launcher;
  let panel;
  let keyListener;
  let effects;
  let dialog;
  const refs = [];
  const visits = [];
  const focusChanges = [];
  const frames = new Map();
  let frame = 0;
  const router = { navigate: (href) => visits.push(href) };
  class HTMLElement {
    constructor(name) { this.name = name; }
    isConnected = true;
    ownerDocument = document;
    getClientRects() { return [1]; }
    closest() { return this.hidden ? this : null; }
    contains() { return false; }
    focus() { document.activeElement = this; focusChanges.push(this.name); }
    scrollIntoView() {}
  }
  const fallbacks = new Map();
  const document = {
    activeElement: null, body: {}, visibilityState: 'visible',
    defaultView: { HTMLElement, getComputedStyle: () => ({ visibility: 'visible' }) },
    getElementById: (id) => fallbacks.get(id),
    querySelector: () => dialog,
    querySelectorAll: () => dialog ? [dialog] : [],
  };
  const { WorkspaceSearchButton, WorkspaceSearchProvider } = load('navigation/WorkspaceSearch.tsx', {
    '../../lib/useIosDismissalRecovery': dismissal.hook,
    react: {
      ...require('react'),
      useCallback: (callback) => callback,
      useEffect(effect) { effects.push(effect); },
      useLayoutEffect(effect) { layout = effect; },
      useRef(initial) { return refs[slot++] ??= { current: initial }; },
      useState: () => [phase, (next) => { phase = next; }],
    },
    'expo-router': { useIsFocused: () => true, useRouter: () => router },
    'react-native': {
      Platform: { OS: platform }, Keyboard: { dismiss() {} },
      AccessibilityInfo: { sendAccessibilityEvent: (target, event) => focusChanges.push([target.name, event]) },
      Pressable: (props) => { launcher = props; return props.children; },
      Text: ({ children }) => children,
    },
    '@expo/vector-icons/Ionicons': { __esModule: true, default: () => null },
    '../../lib/modalRouteFocus': modalRouteFocus,
    '../../lib/routeModal': { useRememberRouteModal: () => () => {} },
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../../lib/accountAccessBoundary': { useTabAccess: () => ({ blocked }), TabContent: ({ children }) => blocked ? null : children },
    '../../lib/workspaceCommands': workspaceCommands,
    './WorkspaceSearchPanel': { WorkspaceSearchPanel: (props) => { panel = props; return null; } },
  }, document, {
    HTMLElement,
    window: { addEventListener: (_type, listener) => { keyListener = listener; }, removeEventListener() {} },
    requestAnimationFrame(callback) { frames.set(++frame, callback); return frame; },
    cancelAnimationFrame(id) { frames.delete(id); },
  });
  const render = () => {
    slot = 0;
    panel = undefined;
    effects = [];
    return renderToStaticMarkup(createElement(WorkspaceSearchProvider, null, createElement(WorkspaceSearchButton, { placement })));
  };
  const setBlocked = (value) => {
    blocked = value;
    render();
    cleanUp?.();
    cleanUp = layout();
    return render();
  };
  const flush = () => {
    for (const [id, callback] of frames) {
      frames.delete(id);
      callback();
    }
  };

  return {
    visit: () => visits, render, setBlocked, flush,
    focusChanges, document,
    node: (name) => new HTMLElement(name),
    launcher: () => launcher,
    setLauncher: (node) => { launcher.ref.current = node; },
    setFallback: (id, node) => { fallbacks.set(id, node); },
    setDialog: (value) => { dialog = value; },
    commitEffects: () => { for (const effect of effects) effect(); },
    pressKey: (key, options = {}) => {
      const event = { key, ctrlKey: false, metaKey: false, preventDefault() {}, stopPropagation() {}, ...options };
      keyListener(event);
    },
    dismissal,
    open: () => launcher.onPress(), panel: () => panel,
    suspend: () => { dismissal.suspend(); cleanUp?.(); }, resume: () => { cleanUp = layout(); },
  };
}

test('the phone Overview launcher opens Search, restores focus and routes logout to Settings', () => {
  for (const platform of ['web', 'ios', 'android']) {
    const search = workspaceSearch(platform, 'overview');
    assert.match(search.setBlocked(false), /Search$/);
    const launcher = search.launcher();
    assert.equal(launcher.nativeID, 'workspace-search-overview');
    assert.equal(launcher.accessibilityRole, 'button');
    assert.equal(launcher.accessibilityLabel, 'Search Mintea');
    assert.match(launcher.className, /min-h-\[44px\] min-w-\[44px\]/);
    if (platform === 'web') assert.equal(launcher['aria-haspopup'], 'dialog');
    search.setLauncher(search.node('Overview Search'));

    const dismiss = () => {
      search.render();
      if (platform === 'android') search.commitEffects();
      else search.panel().dismissed();
      search.flush();
    };
    search.open();
    search.render();
    assert.equal(search.launcher().accessibilityState.expanded, true);
    assert.equal(search.panel().visible, true);
    search.panel().close();
    dismiss();
    search.render();
    assert.equal(search.launcher().accessibilityState.expanded, false);
    assert.deepEqual(search.focusChanges, platform === 'web' ? ['Overview Search'] : [['Overview Search', 'focus']]);

    search.open();
    search.render();
    const [task] = workspaceCommands.searchWorkspaceCommands('logout');
    search.panel().select(task);
    assert.deepEqual(search.visit(), []);
    dismiss();
    assert.deepEqual(search.visit(), [{ pathname: '/(tabs)/settings', params: { section: 'access', task: 'session' } }]);
  }
});

test('workspace Escape preserves IME composition and restores the keyboard shortcut opener', () => {
  const search = workspaceSearch('web');
  search.setBlocked(false);
  search.commitEffects();
  const previous = search.node('prior control');
  search.document.activeElement = previous;
  search.pressKey('k', { ctrlKey: true });
  search.render();
  assert.equal(search.panel()?.visible, true);

  search.pressKey('Escape', { isComposing: true });
  search.render();
  assert.equal(search.panel()?.visible, true);
  search.pressKey('Escape', { keyCode: 229 });
  search.render();
  assert.equal(search.panel()?.visible, true);
  search.pressKey('Escape');
  search.render();
  assert.equal(search.panel()?.visible, false);

  search.document.activeElement = search.document.body;
  search.panel().dismissed();
  search.flush();
  assert.deepEqual(search.focusChanges, ['prior control']);
});

test('search dismissal skips hidden launchers and leaves a newer focus or dialog alone', () => {
  const search = workspaceSearch('web');
  search.setBlocked(false);
  const launcher = search.node('launcher');
  const content = search.node('content');
  search.setLauncher(launcher);
  search.setFallback('workspace-search-launcher', launcher);
  search.setFallback('mintea-content', content);

  function dismissSearch() {
    search.open();
    search.render();
    search.panel().close();
    search.render();
    search.panel().dismissed();
  }

  dismissSearch();
  search.document.activeElement = search.node('newly focused control');
  search.flush();
  assert.deepEqual(search.focusChanges, []);

  search.document.activeElement = search.document.body;
  dismissSearch();
  search.setDialog(search.node('other dialog'));
  search.flush();
  assert.deepEqual(search.focusChanges, []);

  search.setDialog(null);
  dismissSearch();
  launcher.hidden = true;
  const overview = search.node('Overview Search');
  search.setFallback('workspace-search-overview', overview);
  search.flush();
  assert.deepEqual(search.focusChanges, ['Overview Search']);

  search.document.activeElement = search.document.body;
  dismissSearch();
  overview.hidden = true;
  search.flush();
  assert.deepEqual(search.focusChanges, ['Overview Search', 'content']);
});

test('no workspace search results leave focus in the input and clear back to quick access', () => {
  const state = ['', 0];
  const selections = [];
  let slot = 0;
  let focused = false;
  const element = (type, props) => ({ type, props });
  const { WorkspaceSearchPanel } = load('navigation/WorkspaceSearchPanel.tsx', {
    react: {
      useEffect() {}, useId: () => 'workspace', useMemo: (factory) => factory(),
      useRef: () => ({ current: { focus: () => { focused = true; } } }),
      useState() {
        const index = slot++;
        return [state[index], (value) => { state[index] = value; }];
      },
    },
    'react/jsx-runtime': { jsx: element, jsxs: element },
    'react-native': {
      Platform: { OS: 'web' }, useWindowDimensions: () => ({ width: 390, height: 700 }),
      KeyboardAvoidingView: 'KeyboardAvoidingView', ScrollView: 'ScrollView', Text: 'Text',
      Pressable: 'Pressable', TextInput: 'TextInput', View: 'View',
    },
    'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView' },
    '@expo/vector-icons/Ionicons': { default: 'Icon' },
    '../SceneModal': { SceneModal: 'SceneModal' },
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../../lib/workspaceCommands': workspaceCommands,
  });
  function render() {
    slot = 0;
    const elements = [];
    function visit(node) {
      if (Array.isArray(node)) return node.forEach(visit);
      if (!node?.props) return;
      elements.push(node);
      visit(node.props.children);
    }
    visit(WorkspaceSearchPanel({ visible: true, close() {}, dismissed() {}, select: (command) => selections.push(command) }));
    return elements;
  }
  const input = (elements) => elements.find(({ type }) => type === 'TextInput').props;
  input(render()).onChangeText('zebra unknown task');
  const empty = render();
  assert.equal(input(empty)['aria-expanded'], false);
  assert.equal(input(empty)['aria-activedescendant'], undefined);
  assert.equal(empty.some(({ props }) => props.role === 'listbox'), false);
  assert.ok(empty.some(({ props }) => props['aria-live'] === 'polite' && props.children === 'No matching pages or tasks'));
  input(empty).onSubmitEditing({ nativeEvent: { text: 'zebra unknown task' } });
  assert.deepEqual(selections, []);

  empty.find(({ props }) => props.accessibilityLabel === 'Clear search').props.onPress();
  assert.equal(focused, true);
  const quick = render();
  assert.equal(input(quick)['aria-expanded'], true);
  assert.ok(quick.some(({ props }) => props.role === 'option' && props.accessibilityLabel === 'Sign out or switch account'));
});

test('an access check clears workspace search and discards an interrupted selection', () => {
  const search = workspaceSearch('web');
  const command = { href: '/(tabs)/reports' };
  search.setBlocked(false);
  search.open();
  search.render();
  assert.equal(search.panel()?.visible, true);
  search.setBlocked(true);
  assert.equal(search.panel(), undefined);
  assert.match(search.setBlocked(false), /Skip to content/);

  search.open();
  search.render();
  assert.equal(search.panel()?.visible, true);
  search.panel().select(command);
  search.render();
  assert.equal(search.panel()?.visible, false);
  const interrupted = search.panel().dismissed;
  search.setBlocked(true);
  assert.equal(search.panel(), undefined);
  assert.match(search.setBlocked(false), /Skip to content/);
  interrupted();
  search.flush();
  assert.deepEqual(search.visit(), []);

  search.open();
  search.render();
  assert.equal(search.panel()?.visible, true);
  search.panel().select(command);
  search.render();
  search.panel().dismissed();
  search.setBlocked(true);
  search.setBlocked(false);
  search.flush();
  assert.deepEqual(search.visit(), []);

  search.open();
  search.render();
  search.panel().select(command);
  search.render();
  search.panel().dismissed();
  search.flush();
  assert.deepEqual(search.visit(), [command.href]);
});

test('iOS search cancels a destination after a silent dismissal and can immediately reopen', () => {
  const search = workspaceSearch('ios');
  search.setBlocked(false);
  search.open();
  search.render();
  search.panel().select({ href: '/(tabs)/reports' });
  search.render();
  const stale = search.panel().dismissed;
  search.dismissal.expire();
  search.render();
  assert.equal(search.panel(), undefined);
  search.open();
  search.render();
  stale();
  search.flush();
  assert.equal(search.panel().visible, true);
  assert.deepEqual(search.visit(), []);
});

test('iOS workspace search can reopen after losing a dismissal and ignores the old callback', () => {
  const search = workspaceSearch('ios');
  const interrupted = { href: '/(tabs)/reports' };
  const next = { href: '/(tabs)/budget' };
  search.setBlocked(false);
  search.open();
  search.render();
  search.panel().select(interrupted);
  search.render();
  const dismissed = search.panel().dismissed;
  assert.equal(search.panel().visible, false);

  search.suspend();
  search.render();
  search.resume();
  assert.equal(search.panel(), undefined);
  search.open();
  search.render();
  search.panel().select(next);
  search.render();
  dismissed();
  search.flush();
  assert.deepEqual(search.visit(), []);
  search.panel().dismissed();
  search.flush();
  assert.deepEqual(search.visit(), [next.href]);
});
