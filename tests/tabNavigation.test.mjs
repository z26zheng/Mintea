import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import palette from '../apps/mintea/lib/palette.json' with { type: 'json' };
import * as familyLaunchScope from '../apps/mintea/lib/familyLaunchScope.ts';
import { dismissalHarness } from './support/iosDismissal.mjs';

import * as appDestinations from '../apps/mintea/lib/appDestinations.ts';
import { simplefinImportHref } from '../apps/mintea/lib/bankConnectionNavigation.ts';
import * as modalRouteFocus from '../apps/mintea/lib/modalRouteFocus.ts';
import * as publicResources from '../apps/mintea/lib/publicResources.ts';
import * as searchStyles from '../apps/mintea/lib/searchFieldStyles.ts';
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

function keyboardNavigation(os, compact = true, { width = compact ? 390 : 1100, height = 850, fontScale = 1, session, insets, unread = 0 } = {}) {
  const events = new EventEmitter();
  const remembered = [];
  const searchLauncher = { id: 'workspace-search-launcher' };
  let keyboardVisible = false;
  let editing = false;
  let edge = null;
  let webTextScale = 1;
  const refs = [];
  let refIndex = 0;
  let commit;
  let disconnect;
  let changes = 0;
  const subscribe = (event, listener) => {
    events.on(event, listener);
    return { remove: () => events.off(event, listener) };
  };
  const appState = { currentState: 'active', addEventListener: subscribe };
  const node = (type, props) => ({ type, props });
  const { AppNavigation, AppearancePicker, ProfileShortcut } = load('AppNavigation.tsx', {
    react: {
      useId: () => 'sidebar-links',
      useRef: (initial) => refs[refIndex++] ??= { current: initial },
      useState(initial) {
        if (initial === null) return [edge, (value) => { edge = value; }];
        if (typeof initial === 'number') return [webTextScale, (value) => { webTextScale = value; }];
        return [editing, (value) => { editing = value; }];
      },
      useEffect: (effect) => { commit = effect; },
      useSyncExternalStore: (listen, read) => {
        commit = () => listen(() => { changes++; });
        return read();
      },
    },
    'react/jsx-runtime': { jsx: node, jsxs: node, Fragment: 'Fragment' },
    'react-native': { AppState: appState, Keyboard: { isVisible: () => keyboardVisible, addListener: subscribe },
      Platform: { OS: os }, View: 'View', Text: 'Text', Pressable: 'Pressable', ScrollView: 'ScrollView',
      useWindowDimensions: () => ({ height, fontScale }) },
    'expo-router': { Link: 'Link' },
    '@expo/vector-icons/Ionicons': { default: 'Icon' },
    '@tanstack/react-query': { useQuery: () => ({ data: { scope: { userId: session?.user.id }, notices: [], incomplete: false } }) },
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0, ...insets }) },
    '@mintea/core': { countUnreadNotifications: () => unread, notificationsQuery: () => ({}) },
    '../lib/appDestinations': appDestinations,
    '../lib/choiceKeyboard': {},
    '../lib/routeModal': { useRememberRouteModal: () => (...args) => remembered.push(args) },
    '../lib/auth': { useAuth: () => ({ session }) },
    '../lib/breakpoints': { useBreakpoint: () => ({ width, isCompact: compact }) },
    '../lib/theme': { palette, useTheme: () => ({ colors: {}, preference: 'dark' }) },
    './BrandMark': { MinteaLockup: 'Brand', MinteaMark: 'Brand' },
    './navigation/usePageIntent': { usePageIntent: () => () => ({}) },
    './navigation/WorkspaceSearch': { WorkspaceSearchButton: 'Search' },
  }, { getElementById: (id) => id === searchLauncher.id ? searchLauncher : null });
  return {
    remembered, searchLauncher,
    appearance() { return AppearancePicker({}); },
    pages(children) {
      refIndex = 0;
      const region = children.find(({ type }) => type.name === 'SidebarPages');
      return region.type(region.props);
    },
    profile(placement = 'more', compact = false, horizontalRail = false) { return ProfileShortcut({ placement, compact, horizontalRail }); },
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

function findNavigationNode(root, matches) {
  if (Array.isArray(root)) {
    for (const child of root) {
      const found = findNavigationNode(child, matches);
      if (found) return found;
    }
    return undefined;
  }
  if (!root?.props) return undefined;
  return matches(root) ? root : findNavigationNode(root.props.children, matches);
}

function measureNavigationRem(tree, width) {
  const probe = findNavigationNode(tree, ({ props }) => props.testID === 'navigation-text-scale');
  assert.equal(probe.props['aria-hidden'], true);
  probe.props.onLayout({ nativeEvent: { layout: { width } } });
}

test('signed-in sidebars place Profile outside the destinations at ordinary laptop heights', () => {
  const session = { user: { id: 'private-session', email: 'private-account@example.test' } };
  for (const [width, expectedPlacement] of [[900, 'rail'], [1280, 'sidebar']]) {
    const navigation = keyboardNavigation('web', false, { width, height: 480, session });
    const children = navigation.render().props.children.filter(Boolean);
    assert.equal(children.length, 3);
    const [scroll] = navigation.pages(children).props.children;
    const footer = children.at(-1);
    assert.equal(scroll.type, 'ScrollView');
    assert.match(scroll.props.className, /min-h-0 flex-1/);
    assert.notEqual(scroll.props.showsVerticalScrollIndicator, false);
    const profile = width === 900 ? footer : footer.props.children.at(-1);
    assert.equal(profile.props.placement, expectedPlacement);
    const shortcut = navigation.profile(expectedPlacement);
    assert.match(shortcut.props.className, /shrink-0/);
    assert.doesNotMatch(JSON.stringify(shortcut), /private-session|private-account/);
  }
});

test('tablet and desktop navigation keeps Help and Profile reachable', () => {
  for (const [width, height] of [[900, 820], [900, 890], [900, 970], [900, 1100], [1280, 720], [1280, 852], [1280, 900], [1440, 1000], [1440, 1070]]) {
    const rail = width === 900;
    const short = height < (rail ? 936 : 900);
    const side = keyboardNavigation('web', false, { width, height, session: { user: { id: 'reader' } } });
    const tree = side.render();
    const children = tree.props.children.filter(Boolean);
    assert.equal(children.length, 3);
    const [scroll] = side.pages(children).props.children;
    const footer = children.at(-1);
    const top = children[0].props.children;
    const [brand, search] = top.props.children;
    assert.match(brand.props.children.props.className, /min-h-11/);
    assert.equal(search.type, 'Search');
    assert.equal(search.props.short, short);
    let pinnedHelp;
    if (!rail) {
      assert.notEqual(children[0], scroll);
      assert.match(children[0].props.className, /shrink-0/);
      if (short) {
        assert.match(top.props.className, /flex-row/);
        assert.doesNotMatch(top.props.className, /flex-wrap/);
        assert.match(brand.props.children.props.className, /w-11/);
        assert.equal(brand.props.children.props.children.props.size, 34);
        assert.equal(brand.props.children.props.accessibilityLabel, 'Mintea overview');
        const compactProfile = side.profile('sidebar', true).props.children.props.children.props;
        assert.match(compactProfile.className, /min-h-12/);
        assert.match(JSON.stringify(compactProfile.children), /Switch or sign out/);
      }
      assert.match(footer.props.className, /shrink-0/);
      const [footerRow, profile] = footer.props.children;
      const [appearance, help] = footerRow.props.children;
      pinnedHelp = help;
      assert.equal(appearance.props.children.type.name, 'AppearancePicker');
      assert.equal(profile.props.placement, 'sidebar');
      assert.equal(profile.props.compact, short);
      const options = side.appearance().props.children[0];
      assert.equal(options.props.accessibilityLabel, 'Appearance');
      assert.deepEqual(options.props.children.map(({ props }) => props.tabIndex), [-1, -1, 0]);
      assert.ok(options.props.children.every(({ props }) => props.className.includes('min-h-11')));
    }
    function links(node) {
      if (Array.isArray(node)) return node.flatMap(links);
      if (!node?.props) return [];
      if (node.type === 'Link') return node === brand ? [] : [node];
      return links(node.props.children);
    }
    const items = links(scroll);
    assert.equal(items.length, rail ? 13 : 12);
    const credit = items.find(({ props }) => props.href === '/credit');
    assert.equal(credit?.props.children.props.accessibilityLabel, rail ? 'Credit' : 'Credit center');
    assert.deepEqual(items.at(rail ? -2 : -1).props.href, { pathname: '/(tabs)/settings', params: { section: 'profile', task: 'section' } });
    assert.ok(items.every(({ props }) => props.children.props.className.includes(height < (rail ? 936 : 1020) ? 'min-h-11' : 'min-h-12')));
    const help = rail ? items.at(-1) : pinnedHelp;
    assert.deepEqual(links(tree).filter(({ props }) => props.href === '/help'), [help]);
    assert.equal(help.props.asChild, true);
    const button = help.props.children.props;
    assert.equal(button.accessibilityRole, 'link');
    assert.equal(button.accessibilityLabel, 'Help');
    assert.equal(button.children[1].props.children, 'Help');
    assert.match(button.className, /focus-visible:ring-2/);
    if (!rail) assert.match(button.className, /min-h-11 min-w-11/);
    const opener = {};
    button.onPress({ currentTarget: opener });
    assert.equal(side.remembered.length, 1);
    const [[href, target, getFallback]] = side.remembered;
    assert.equal(href, '/help');
    assert.equal(target, opener);
    assert.equal(getFallback(), side.searchLauncher);
  }
});

test('very short windows keep Profile outside scrolling destinations and pin Search on web tablets', () => {
  const session = { user: { id: 'reader' } };
  for (const viewport of [{ width: 1280, height: 360 }, { width: 1280, height: 720, fontScale: 2 }, { width: 900, height: 360 }]) {
    const nav = keyboardNavigation('web', false, { session, ...viewport });
    const children = nav.render().props.children.filter(Boolean);
    const rail = viewport.width === 900;
    assert.equal(children.length, rail ? 3 : 2);
    const profile = children.at(-1);
    const [scroll] = nav.pages(children).props.children;
    assert.equal(scroll.type, 'ScrollView');
    const content = scroll.props.children.filter(Boolean);
    const header = rail ? children[0].props.children : content[0];
    assert.equal(header.props.children[1].type, 'Search');
    if (viewport.width === 1280) assert.equal(content.at(-1).props.children.type.name, 'AppearancePicker');
    assert.ok(content.every(({ props }) => props.placement === undefined));
    assert.equal(profile.props.placement, viewport.width === 1280 ? 'sidebar' : 'rail');
  }
});

test('a short tablet keeps Search and the four daily destinations ahead of a compact Profile', () => {
  for (const [width, height] of [[850, 402], [980, 344], [820, 720], [900, 800]]) {
    const nav = keyboardNavigation('web', false, { width, height, session: { user: { id: 'reader' } } });
    const children = nav.render().props.children.filter(Boolean);
    const [scroll] = nav.pages(children).props.children;
    const header = children[0].props.children;
    const [scrollHeader, daily, gap, planning] = scroll.props.children;
    assert.equal(scrollHeader, null);
    assert.equal(header.props.children[0], null);
    assert.equal(header.props.children[1].type, 'Search');
    assert.equal(gap, null);
    const rows = [...daily.props.children, planning.props.children[0]];
    assert.deepEqual(rows.map((link) => link.props.children.props.accessibilityLabel), ['Home', 'Accounts', 'Activity', 'Budget']);
    assert.equal(children.at(-1).props.compact, true);
    const profile = nav.profile('rail', true).props.children.props.children.props;
    assert.ok(profile.className.split(' ').includes('min-h-11'));
    assert.ok(profile.className.split(' ').includes('flex-row'));
    assert.ok(profile.className.split(' ').includes('android:min-h-[48px]'));
    assert.match(profile.accessibilityLabel, /Switch account or sign out/);
    assert.deepEqual(profile.children.props.children.map(({ props }) => props.children), ['Profile', '& sign out']);
  }
});

test('short sidebar pages reveal lower links and scroll back up without displacing Profile', () => {
  for (const [os, width] of [['web', 1180], ['web', 850], ['ios', 850], ['android', 1180]]) {
    const nav = keyboardNavigation(os, false, { width, height: 410, session: { user: { id: 'reader' } } });
    const children = nav.render().props.children.filter(Boolean);
    const region = () => nav.pages(children).props;
    const list = () => region().children[0].props;
    const action = () => region().children[1]?.props;
    const layout = (height) => ({ nativeEvent: { layout: { height } } });
    const move = (y) => list().onScroll({ nativeEvent: { contentOffset: { y } } });
    const scrollLabel = width < 1060 ? 'Scroll down in navigation' : 'Show more navigation links';
    const positions = [];
    list().ref.current = { scrollTo: (position) => positions.push(position) };
    region().onLayout(layout(320));
    list().onLayout(layout(320));
    list().onContentSizeChange(width, 320);
    assert.equal(action(), undefined);
    list().onContentSizeChange(width, 740);
    list().onLayout(layout(276));
    assert.equal(action().accessibilityLabel, scrollLabel);
    assert.equal(action().children[1].props.children, width < 1060 ? 'Scroll down' : 'More links');
    assert.match(action().className, /min-h-11/);
    if (os !== 'web') {
      const size = os === 'ios' ? 44 : 48;
      assert.ok(action().className.split(' ').includes(`${os}:min-h-[${size}px]`));
      const firstDestination = list().children.filter(Boolean)[1].props.children[0].props.children.props;
      assert.ok(firstDestination.className.split(' ').includes(`${os}:min-h-[${size}px]`));
    }
    assert.equal(list().dataSet?.navigationEdge, os === 'web' ? 'start' : undefined);
    action().onPress();
    move(220);
    assert.equal(list().dataSet?.navigationEdge, os === 'web' ? 'middle' : undefined);
    action().onPress();
    move(440);
    action().onPress();
    move(464);
    assert.equal(action().accessibilityLabel, 'Back to top of navigation');
    assert.equal(action().children[1].props.children, 'Back to top');
    action().onPress();
    assert.deepEqual(positions, [220, 440, 464, 0].map(y => ({ y, animated: false })));
    move(0);
    assert.equal(action().accessibilityLabel, scrollLabel);
    // 740 fits without the paging control even if the shrunken list is still 700.
    list().onLayout(layout(700));
    region().onLayout(layout(744));
    assert.equal(action(), undefined);
    assert.equal(list().dataSet, undefined);
    assert.equal(children.at(-1).props.placement, width === 850 ? 'rail' : 'sidebar');
  }
});

test('activating the sidebar pager from the keyboard continues at a revealed destination', () => {
  for (const width of [850, 1180]) {
    const nav = keyboardNavigation('web', false, { width, height: width < 1060 ? 410 : 600 });
    const children = nav.render().props.children.filter(Boolean);
    const region = () => nav.pages(children).props;
    const list = () => region().children[0].props;
    const pager = () => region().children[1].props;
    const layout = (height) => ({ nativeEvent: { layout: { height } } });
    const focus = [];
    const positions = [];
    let offset = 0;
    const destinations = ['dashboard', 'accounts', 'transactions', 'budget', 'bills', 'plan', 'reports', 'credit'];
    const links = destinations.map((route, index) => ({
      getBoundingClientRect() {
        const top = 20 + index * 44 - offset;
        return { top, bottom: top + 44 };
      },
      focus(options) { focus.push({ route, options, offset }); },
    }));
    const viewport = {
      clientHeight: 220, scrollHeight: 630, get scrollTop() { return offset; },
      getBoundingClientRect: () => ({ top: 20 }),
      querySelectorAll(selector) {
        assert.equal(selector, '[data-navigation-destination]');
        return links;
      },
    };
    list().ref.current = {
      getScrollableNode: () => viewport,
      scrollTo({ y, animated }) { positions.push({ y, animated }); offset = y; },
    };
    region().onLayout(layout(264));
    list().onLayout(layout(220));
    list().onContentSizeChange(width, 630);
    assert.equal(pager()['aria-controls'], list().nativeID);
    const dailyLinks = list().children.filter(Boolean)[0].props.children;
    const home = dailyLinks[0].props.children.props;
    assert.equal(home.dataSet.navigationDestination, 'dashboard');
    assert.equal(home.tabIndex, undefined);

    pager().onPress({ nativeEvent: { detail: 1 } });
    assert.deepEqual(focus, []);
    offset = 0;
    pager().onPress({ nativeEvent: { detail: 0 } });
    assert.deepEqual(focus, [{ route: 'plan', options: { preventScroll: true }, offset: 164 }]);
    assert.deepEqual(positions, [164, 164].map(y => ({ y, animated: false })));

    offset = 410;
    list().onScroll({ nativeEvent: { contentOffset: { y: offset } } });
    assert.equal(pager().accessibilityLabel, 'Back to top of navigation');
    assert.equal(focus.length, 1);
    pager().onPress({ nativeEvent: { detail: 0 } });
    assert.equal(offset, 0);
    assert.deepEqual(focus.at(-1), { route: 'dashboard', options: { preventScroll: true }, offset: 0 });
  }
});

test('Profile links to the signed-in identity panel and names both actions in the sidebar and More', () => {
  const session = { user: { id: 'reader' } };
  for (const [os, placement] of [['web', 'rail'], ['web', 'sidebar'], ['web', 'more'], ['ios', 'more'], ['android', 'more']]) {
    const nav = keyboardNavigation(os, placement === 'more', { session });
    const profile = nav.profile(placement);
    const link = placement === 'more' ? profile : profile.props.children;
    assert.deepEqual(link.props.href, { pathname: '/(tabs)/settings', params: { section: 'profile', task: 'identity' } });
    assert.equal(link.props.asChild, true);
    const button = link.props.children.props;
    assert.equal(button.accessibilityRole, 'link');
    assert.equal(button.accessibilityLabel, 'Profile. Switch account or sign out.');
    assert.equal(button.onPress, undefined);
    const [icon, copy] = button.children;
    assert.equal((placement === 'more' ? icon : icon.props.children).props.name, 'person-outline');
    assert.equal(copy.props.children[0].props.children, 'Profile');
    if (placement === 'rail' || placement === 'more') assert.equal(copy.props.children[1].props.children, '& sign out');
    else assert.equal(copy.props.children[1].props.children, 'Switch account or sign out');
    assert.equal(keyboardNavigation(os).profile(placement), null);
  }
  assert.equal(keyboardNavigation('ios', true, { session }).render().props.children.length, appDestinations.phone.length);
});

test('phone headings show one Profile shortcut to the same account controls as the sidebar', () => {
  const session = { user: { id: 'private-reader', email: 'private@example.test' } };
  for (const os of ['web', 'ios', 'android']) {
    for (const width of [320, 375, 540, 767, 768, 1100]) {
      const nav = keyboardNavigation(os, width < 768, { width, session });
      const link = nav.profile('header');
      if (width >= 768) {
        assert.equal(link, null);
        continue;
      }
      assert.equal(keyboardNavigation(os, true, { width }).profile('header'), null);
      assert.deepEqual(link.props.href, appDestinations.profileIdentityHref);
      const control = link.props.children.props;
      assert.equal(control.accessibilityLabel, 'Profile. Switch account or sign out.');
      assert.deepEqual(control.children[1].props.children.map(({ props }) => props.children), ['Profile', '& sign out']);
      assert.doesNotMatch(JSON.stringify(link), /private-reader|private@example/);
      assert.match(control.className, /min-h-\[44px\].*min-w-\[44px\]/);
      const styles = control.className.split(' ');
      for (const style of ['bg-white', 'dark:bg-ink-900', 'hover:bg-ink-100', 'dark:hover:bg-ink-800',
        'focus-visible:ring-2', 'android:min-h-[48px]', 'android:min-w-[48px]']) assert.ok(styles.includes(style), style);
    }
  }
});

test('phone Overview links directly to Profile without disclosing the signed-in reader', () => {
  const session = { user: { id: 'reader', email: 'taylor@example.test' } };
  for (const os of ['web', 'ios', 'android']) {
    assert.equal(keyboardNavigation(os, true).profile('overview'), null);
    for (const compact of [false, true]) {
      const link = keyboardNavigation(os, true, { session }).profile('overview', compact);
      assert.deepEqual(link.props.href, { pathname: '/(tabs)/settings', params: { section: 'profile', task: 'identity' } });
      assert.equal(link.props.asChild, true);
      const button = link.props.children.props;
      assert.equal(button.accessibilityRole, 'link');
      assert.equal(button.accessibilityLabel, 'Profile. Switch account or sign out.');
      assert.match(button.className, /min-h-\[44px\].*min-w-\[44px\]/);
      if (os === 'android') assert.ok(button.className.split(' ').includes('android:min-h-[48px]'));
      assert.doesNotMatch(JSON.stringify(button), /reader|taylor/);
      assert.ok(JSON.stringify(button.children).includes('"children":"Profile"'));
      assert.ok(JSON.stringify(button.children).includes('"children":"& sign out"'));
    }
  }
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

test('compact web navigation distinguishes the current page from the current More section', () => {
  const nav = keyboardNavigation('web');
  const currentLinks = (route) => nav.render(route).props.children.filter(({ props }) => props.children.props['aria-current']);
  const verify = (route, href, current, selected) => {
    const links = currentLinks(route);
    assert.equal(links.length, 1, route);
    assert.equal(links[0].props.href, href);
    const control = links[0].props.children.props;
    assert.equal(control['aria-current'], current);
    assert.equal(control.accessibilityState.selected, selected);
    const { Pressable } = require('react-native-web');
    const markup = renderToStaticMarkup(createElement(Pressable, {
      accessibilityRole: control.accessibilityRole, href, 'aria-current': control['aria-current'],
    }));
    assert.match(markup, new RegExp(`<a [^>]*aria-current="${current}"`));
    return control;
  };
  verify('accounts', '/(tabs)/accounts', 'page', true);
  const more = verify('more', '/(tabs)/more', 'page', true);
  for (const { route } of appDestinations.secondary) {
    const child = verify(route, '/(tabs)/more', 'location', false);
    assert.equal(child.children[0].props.className, more.children[0].props.className);
    assert.equal(child.children[1].props.className, more.children[1].props.className);
  }
});

test('wide web navigation marks the secondary route as the current page', () => {
  for (const width of [900, 1280]) {
    const nav = keyboardNavigation('web', false, { width });
    const [scroll] = nav.pages(nav.render('bills').props.children.filter(Boolean)).props.children;
    const links = scroll.props.children.flatMap((child) => child?.props?.children ?? []).filter((child) => child?.type === 'Link');
    const current = links.filter(({ props }) => props.children.props['aria-current']);
    assert.deepEqual(current.map(({ props }) => [props.href, props.children.props['aria-current']]), [['/(tabs)/bills', 'page']]);
  }
});

test('a wide More visit has a current link and a direct route to Overview', () => {
  for (const [os, width, height] of [['web', 900, 450], ['web', 1280, 800], ['ios', 850, 420], ['android', 1180, 450]]) {
    const nav = keyboardNavigation(os, false, { width, height });
    function links(route) {
      const [scroll] = nav.pages(nav.render(route).props.children.filter(Boolean)).props.children;
      return scroll.props.children.flatMap((child) => child?.props?.children ?? []).filter((child) => child?.type === 'Link');
    }
    const more = links('more');
    const currentLinks = more.filter(({ props }) => props.children.props['aria-current'] === 'page');
    assert.deepEqual(currentLinks.map(({ props }) => props.href), ['/(tabs)/more']);
    assert.deepEqual(currentLinks[0].props.children.props.accessibilityState, { selected: true });
    assert.equal(currentLinks[0].props.children.props.accessibilityLabel, 'More');
    assert.ok(more.some(({ props }) => props.href === '/(tabs)/dashboard'));
    assert.ok(!links('dashboard').some(({ props }) => props.href === '/(tabs)/more'));
  }
});

test('native navigation and Screen reserve the right window inset once for each placement', () => {
  const insets = { top: 2, left: 31, right: 47, bottom: 13 };
  const node = (type, props) => ({ type, props });
  for (const os of ['ios', 'android', 'web']) {
    const { Screen } = load('ui.tsx', {
      'react/jsx-runtime': { jsx: node, jsxs: node, Fragment: 'Fragment' },
      'react-native': { Animated: { View: 'AnimatedView' }, Platform: { OS: os }, View: 'View', ScrollView: 'ScrollView' },
      'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView' },
      '@expo/vector-icons/Ionicons': {}, '@mintea/core': {}, nativewind: { cssInterop: (view) => view },
      '../lib/theme': {}, '../lib/segmentStyles': {}, '../lib/useMotionAllowed': {}, '../lib/formKeyboard': {},
    });
    const scene = Screen({ header: 'Profile', children: 'Sign out', scroll: true });
    assert.equal(scene.type, 'SafeAreaView');
    assert.deepEqual(scene.props.edges, os === 'web' ? ['top'] : ['top', 'right']);
    assert.equal(scene.props.children.props.children[0], 'Profile');
    assert.equal(scene.props.children.props.children[1].props.children, 'Sign out');
    const rail = keyboardNavigation(os, false, { width: 900, height: 430, insets }).render('settings');
    assert.deepEqual(rail.props.style, { width: 131, paddingLeft: 31, paddingTop: 2, paddingBottom: 13 });
    const bottom = keyboardNavigation(os, true, { width: 730, height: 430, insets }).render('settings');
    assert.deepEqual(bottom.props.style, { paddingBottom: 13, paddingLeft: 31, paddingRight: 47 });
  }
});

test('compact navigation reserves the same icon space and gives the selected destination a visible pill', () => {
  for (const os of ['web', 'ios', 'android']) {
    const nav = keyboardNavigation(os);
    const links = nav.render('accounts').props.children.map(({ props }) => props.children.props);
    for (const link of links) {
      const [icon, label] = link.children;
      assert.match(icon.props.className, /h-\[28px\] w-\[44px\] max-w-full/);
      assert.match(link.className, /min-h-\[54px\]/);
      const [indicator, glyph] = icon.props.children;
      assert.ok(glyph);
      assert.equal(Boolean(indicator), link['aria-current'] === 'page');
      if (indicator) {
        assert.match(indicator.props.className, /absolute inset-0 rounded-\[14px\] bg-mint-100 dark:bg-mint-900/);
        assert.equal(indicator.props.pointerEvents, 'none');
        assert.equal(indicator.props['aria-hidden'], true);
      }
      assert.equal(label.props.style.fontSize, os === 'web' ? undefined : 12);
      assert.equal(label.props.maxFontSizeMultiplier, os === 'web' ? undefined : 2);
      assert.equal(label.props.numberOfLines, os === 'web' ? undefined : 2);
    }
  }
});

test('large native text reflows the five tabs in place after accounting for safe-area width', () => {
  for (const os of ['ios', 'android']) {
    for (const [width, fontScale, side, firstRow] of [[320, 1, 0, 5], [320, 2, 0, 3], [390, 2, 0, 3],
      [660, 2, 0, 5], [660, 2, 48, 3], [320, 2.5, 20, 2]]) {
      const nav = keyboardNavigation(os, true, { width, fontScale, insets: { left: side, right: side } });
      const tree = nav.render('accounts');
      assert.equal(tree.props.className.includes('flex-wrap'), firstRow < 5);
      const links = tree.props.children.map(({ props }) => props.children.props);
      assert.deepEqual(links.map((link) => link.accessibilityLabel), ['Home', 'Accounts', 'Activity', 'Budget', 'More']);
      assert.equal(links[1].accessibilityState.selected, true);
      assert.deepEqual(links.map((link) => link.className.split(' ').find((token) => token.startsWith('basis-'))),
        links.map((_, index) => firstRow === 5 ? undefined : firstRow === 3 && index < 3 ? 'basis-[33%]' : 'basis-1/2'));
    }
  }
});

test('browser text zoom reflows the compact links in place and keeps the unread dot private', () => {
  for (const [width, height, rem, expectedBasis] of [
    [320, 530, 16, Array(5).fill('basis-[3.1875rem]')],
    [320, 530, 32, ['basis-[33%]', 'basis-[33%]', 'basis-[33%]', 'basis-1/2', 'basis-1/2']],
    [280, 530, 32, Array(5).fill('basis-1/2')],
    [660, 340, 32, Array(5).fill('basis-[3.5625rem]')],
  ]) {
    const nav = keyboardNavigation('web', true, { width, height, unread: 173 });
    measureNavigationRem(nav.render('bills'), rem);
    const tree = nav.render('bills');
    assert.match(tree.props.className, /flex-row .*flex-wrap/);
    assert.deepEqual(tree.props.children.map(({ props }) => props.href), appDestinations.phone.map(appDestinations.destinationHref));
    const controls = tree.props.children.map(({ props }) => props.children.props);
    assert.deepEqual(controls.map(({ className }) => className.split(' ').find((token) => token.startsWith('basis-'))), expectedBasis);
    assert.deepEqual(controls.map(({ children }) => children[1].props.children), ['Home', 'Accounts', 'Activity', 'Budget', 'More']);
    for (const control of controls) {
      assert.ok(control.children[1].props.className.includes(width < 360 ? 'text-[0.6875rem]' : 'text-xs'));
      assert.match(control.children[1].props.className, /\[overflow-wrap:normal\]/);
      assert.equal(control.children.length, 3);
      assert.equal(control.children[2], null);
    }
    const more = controls.at(-1);
    assert.equal(more['aria-current'], 'location');
    assert.equal(more.accessibilityLabel, 'More, 173 unread notifications');
    const [indicator, glyph] = more.children[0].props.children;
    assert.ok(indicator);
    assert.equal(glyph.props.children[2].props['aria-hidden'], true);
  }
});

test('browser text zoom makes room for whole rail and sidebar labels with lower links still in the scroll region', () => {
  for (const [width, height, defaultWidth, zoomedWidth, labelSize] of [
    [900, 390, 100, 148, 'text-[0.6875rem]'],
    [1280, 720, 236, 328, 'text-[0.9375rem]'],
  ]) {
    const nav = keyboardNavigation('web', false, { width, height, session: { user: { id: 'reader' } }, unread: 173 });
    const original = nav.render('settings');
    assert.equal(original.props.style.width, defaultWidth);
    measureNavigationRem(original, 32);
    const zoomed = nav.render('settings');
    assert.equal(zoomed.props.style.width, zoomedWidth);
    const children = zoomed.props.children.filter(Boolean);
    const pages = children.find(({ type }) => type.name === 'SidebarPages');
    assert.equal(pages.props.pageOverlap, width === 900 ? 64 : 112);
    assert.equal(children.at(-1).props.compact, true);
    const [scroll] = nav.pages(children).props.children;
    assert.equal(scroll.type, 'ScrollView');
    const settingsHref = appDestinations.destinationHref(destinations.find(({ route }) => route === 'settings'));
    for (const href of ['/(tabs)/accounts', '/(tabs)/transactions', '/holdings', '/help', settingsHref]) {
      const link = findNavigationNode(scroll, (node) => node.type === 'Link' &&
        (typeof href === 'string' ? node.props.href === href : node.props.href.pathname === href.pathname));
      assert.ok(link);
      const [, label] = link.props.children.props.children;
      assert.ok(label.props.className.includes(labelSize));
      assert.equal(label.props.style.fontSize, undefined);
      assert.equal(label.props.numberOfLines, undefined);
      if (width === 900) {
        assert.match(link.props.children.props.className, /web:!min-h-\[44px\].*flex-row/);
        assert.match(label.props.className, /\bflex-1\b/);
      }
    }
    const alerts = findNavigationNode(scroll, (node) => node.type === 'Link' && node.props.href === '/(tabs)/notifications').props.children.props;
    assert.equal(alerts.accessibilityLabel, 'Alerts, 173 unread notifications');
    assert.equal(alerts.children[2]?.props.children, width === 900 ? undefined : '99+');
  }
});

test('a short zoomed rail reserves space for destinations before offering its pager', () => {
  const nav = keyboardNavigation('web', false, { width: 900, height: 344, session: { user: { id: 'reader' } } });
  measureNavigationRem(nav.render(), 32);
  const children = nav.render().props.children.filter(Boolean);
  const page = () => nav.pages(children).props;
  const scroll = () => page().children[0].props;
  const pager = () => page().children[1];
  const layout = (height) => ({ nativeEvent: { layout: { height } } });
  page().onLayout(layout(120));
  scroll().onContentSizeChange(148, 700);
  assert.equal(pager(), null);
  page().onLayout(layout(180));
  assert.equal(pager().props.accessibilityLabel, 'Show more navigation links');
  assert.ok(pager().props.className.split(' ').includes('web:!min-h-[44px]'));
});

test('the enlarged tablet rail keeps Search, all destinations, and Profile in reading order', () => {
  for (const viewport of [{ width: 768, height: 690 }, { width: 900, height: 344 }]) {
    const nav = keyboardNavigation('web', false, { ...viewport, session: { user: { id: 'reader' } } });
    measureNavigationRem(nav.render('reports'), 32);
    const tree = nav.render('reports');
    const [header, pages, profile] = tree.props.children.filter(Boolean);
    assert.match(header.props.className, /\bshrink-0\b/);
    const search = findNavigationNode(header, (node) => node.type === 'Search');
    assert.equal(search.props.placement, 'rail');
    assert.equal(search.props.horizontalRail, true);
    assert.equal(pages.type.name, 'SidebarPages');
    assert.equal(findNavigationNode(pages, (node) => node.type === 'Search'), undefined);
    assert.equal(profile.type.name, 'ProfileShortcut');
    assert.equal(profile.props.horizontalRail, true);
    const shortcut = nav.profile('rail', profile.props.compact, true).props.children;
    assert.deepEqual(shortcut.props.href, appDestinations.profileIdentityHref);
    assert.equal(shortcut.props.children.props.accessibilityLabel, 'Profile. Switch account or sign out.');
    assert.match(JSON.stringify(shortcut.props.children), /Switch or sign out/);

    const links = pages.props.children.flatMap((group) => Array.isArray(group?.props.children) ? group.props.children : [])
      .filter((link) => link.type === 'Link').map(({ props }) => props.children.props);
    assert.deepEqual(links.map((link) => link.accessibilityLabel), [
      'Home', 'Accounts', 'Activity', 'Budget', 'Bills', 'Plan', 'Reports', 'Credit', 'Portfolio', 'Family', 'Alerts', 'Settings', 'Help',
    ]);
    assert.deepEqual(links.filter((link) => link['aria-current']).map((link) => link.accessibilityLabel), ['Reports']);
    assert.ok(links.every((link) => link.tabIndex === undefined && /flex-row/.test(link.className)));
  }
});

test('tablet labels have room for the icon when the enlarged layout first applies', () => {
  const nav = keyboardNavigation('web', false, { width: 768, height: 690 });
  measureNavigationRem(nav.render(), 24);
  const tree = nav.render();
  assert.equal(tree.props.style.width, 136);
  const accounts = findNavigationNode(tree, (node) => node.type === 'Link' && node.props.href === '/(tabs)/accounts');
  assert.match(accounts.props.children.props.className, /flex-row gap-\[6px\] px-\[7px\]/);
  assert.equal(accounts.props.children.props.children[1].props.children, 'Accounts');
});

test('the enlarged tablet pager aligns the next page to a row and focuses a newly revealed destination by keyboard', () => {
  const nav = keyboardNavigation('web', false, { width: 768, height: 390 });
  measureNavigationRem(nav.render(), 32);
  const children = nav.render().props.children.filter(Boolean);
  const region = () => nav.pages(children).props;
  const scroll = () => region().children[0].props;
  const pager = () => region().children[1].props;
  const positions = [];
  const focus = [];
  let y = 0;
  const destinations = ['Home', 'Accounts', 'Activity', 'Budget', 'Bills', 'Plan', 'Reports', 'Credit', 'Portfolio', 'Family', 'Alerts', 'Settings', 'Help'];
  const viewport = {
    clientHeight: 166, scrollHeight: 572, get scrollTop() { return y; }, getBoundingClientRect: () => ({ top: 52 }),
    querySelectorAll: () => destinations.map((label, index) => ({
      getBoundingClientRect() { return { top: 52 + index * 44 - y, bottom: 52 + (index + 1) * 44 - y }; },
      focus(options) { focus.push([label, options]); },
    })),
  };
  scroll().ref.current = { getScrollableNode: () => viewport,
    scrollTo({ y: offset, animated }) { y = offset; positions.push({ y, animated }); },
  };
  region().onLayout({ nativeEvent: { layout: { height: 210 } } });
  scroll().onLayout({ nativeEvent: { layout: { height: 166 } } });
  scroll().onContentSizeChange(148, 572);
  pager().onPress({ nativeEvent: { detail: 1 } });
  assert.deepEqual(focus, []);
  y = 0;
  pager().onPress({ nativeEvent: { detail: 0 } });
  assert.deepEqual(positions, [{ y: 132, animated: false }, { y: 132, animated: false }]);
  assert.deepEqual(focus, [['Budget', { preventScroll: true }]]);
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
  const page = () => renderToStaticMarkup(createElement(TabScene, { label: 'Budget', route: 'budget' }, createElement('p', null, 'private data')));
  const hidden = page();
  assert.match(hidden, /inert=""/);
  assert.doesNotMatch(hidden, /mintea-content|Opening page/);
  focused = true;
  const visible = page();
  assert.match(visible, /<main .*aria-label="Budget".*id="mintea-content".*data-workspace-route="budget".*tabindex="-1"/i);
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
    '../lib/familyLaunchScope': familyLaunchScope,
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
  for (const route of [[], ['help'], ['privacy'], ['terms'], ['delete-account'], ['+not-found']]) browser.open(...route);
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
  assert.equal(browser.open('family', 'accept'), 'Family invitations · Mintea');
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
    '../../lib/auth': { useAuth: () => ({ sessionScope: {} }) },
    '../../lib/useIosDismissalRecovery': { useIosDismissalRecovery() {} },
    'expo-router': { useIsFocused: () => focused, useRouter: () => ({}) },
    'react-native': { Platform: platform }, '@expo/vector-icons/Ionicons': {},
    '../../lib/modalRouteFocus': modalRouteFocus,
    '../../lib/routeModal': { useRememberRouteModal: () => () => {} },
    '../../lib/theme': {}, '../../lib/accountAccessBoundary': { useTabAccess: () => ({ blocked }), useAccountAccess: () => null },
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

function workspaceSearch(platform, placement = 'sidebar', short = false, horizontalRail = false) {
  const dismissal = dismissalHarness(platform);
  let sessionScope = {};
  let blocked = false;
  let revision = 0;
  let householdScope;
  let verifiedRevision;
  let currentSession = true;
  const monitor = { verifiedScope: () => householdScope, getSnapshot: () => ({ revision: verifiedRevision ?? revision }) };
  let phase = 'closed';
  let slot = 0;
  let layout;
  let cleanUp;
  let launcher;
  let panel;
  let keyListener;
  let effects;
  let dialog;
  let consumeActivitySearch;
  const refs = [];
  const visits = [];
  const remembered = [];
  const focusChanges = [];
  const frames = new Map();
  let frame = 0;
  const router = { navigate: (href) => visits.push(href), push: (href) => visits.push(href) };
  class HTMLElement {
    constructor(name, route) { this.name = name; this.dataset = { workspaceRoute: route }; }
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
  const { WorkspaceSearchButton, WorkspaceSearchProvider, useWorkspaceActivitySearch } = load('navigation/WorkspaceSearch.tsx', {
    '../../lib/auth': { useAuth: () => ({ sessionScope, isCurrentSession: () => currentSession }) },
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
    '../../lib/routeModal': { useRememberRouteModal: () => (...target) => remembered.push(target) },
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../../lib/accountAccessBoundary': {
      useTabAccess: () => ({ blocked, revision }), useAccountAccess: () => ({ managed: true, revision, monitor }),
      TabContent: ({ children }) => blocked ? null : children,
    },
    '../../lib/workspaceCommands': workspaceCommands,
    './WorkspaceSearchPanel': { WorkspaceSearchPanel: (props) => { panel = props; return null; } },
  }, document, {
    HTMLElement,
    window: { addEventListener: (_type, listener) => { keyListener = listener; }, removeEventListener() {} },
    requestAnimationFrame(callback) { frames.set(++frame, callback); return frame; },
    cancelAnimationFrame(id) { frames.delete(id); },
  });
  function ActivitySearchRecipient() {
    consumeActivitySearch = useWorkspaceActivitySearch();
    return null;
  }
  const render = () => {
    slot = 0;
    panel = undefined;
    effects = [];
    return renderToStaticMarkup(createElement(WorkspaceSearchProvider, null,
      createElement(WorkspaceSearchButton, { placement, short, horizontalRail }), createElement(ActivitySearchRecipient)));
  };
  const setBlocked = (value, nextRevision = revision) => {
    blocked = value;
    revision = nextRevision;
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
  const nextFrame = () => {
    const queued = [...frames];
    for (const [id, callback] of queued) if (frames.delete(id)) callback();
  };

  return {
    visit: () => visits, render, setBlocked, flush, nextFrame,
    setHouseholdScope(scope, liveRevision) { householdScope = scope; verifiedRevision = liveRevision; },
    retireSession() { currentSession = false; },
    consumeActivitySearch: (id) => consumeActivitySearch(id),
    changeSession() { sessionScope = {}; setBlocked(blocked); },
    focusChanges, remembered, document,
    node: (name, route) => new HTMLElement(name, route),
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

test('More advertises transaction search by name for touch and voice control', () => {
  for (const platform of ['web', 'ios', 'android']) {
    const search = workspaceSearch(platform, 'more');
    assert.match(search.setBlocked(false), /Find pages or transactions/);
    assert.equal(search.launcher().accessibilityLabel, 'Find pages or transactions in Mintea');
    assert.match(search.launcher().accessibilityHint, /merchant, description or amount/);
  }
});

test('a small phone keeps Search accessible when it gives the visible label to Profile', () => {
  for (const platform of ['web', 'ios', 'android']) {
    const search = workspaceSearch(platform, 'overview', true);
    assert.doesNotMatch(search.setBlocked(false), /Search$/);
    assert.equal(search.launcher().accessibilityLabel, 'Search Mintea');
    assert.match(search.launcher().className, /min-h-\[44px\] min-w-\[44px\]/);
    if (platform === 'android') assert.ok(search.launcher().className.split(' ').includes('android:min-h-[48px]'));
    search.open();
    search.render();
    assert.equal(search.panel().visible, true);
  }
});

test('the enlarged rail presents a scaled Search label and restores focus to the same launcher', () => {
  const search = workspaceSearch('web', 'rail', true, true);
  assert.match(search.setBlocked(false), /Search$/);
  const control = search.launcher();
  assert.equal(control.nativeID, 'workspace-search-launcher');
  assert.equal(control.accessibilityLabel, 'Search Mintea');
  assert.equal(control['aria-haspopup'], 'dialog');
  assert.match(control.className, /min-h-\[44px\].*flex-row/);
  const label = control.children.find((child) => child?.props.children === 'Search');
  assert.match(label.props.className, /text-\[0\.6875rem\]/);
  search.setLauncher(search.node('Pinned Search'));
  search.open();
  search.render();
  assert.equal(search.panel().visible, true);
  search.panel().close();
  search.render();
  search.panel().dismissed();
  search.flush();
  assert.deepEqual(search.focusChanges, ['Pinned Search']);
});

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

test('opening Help from keyboard Search records the opener for return focus', () => {
  const search = workspaceSearch('web');
  search.setBlocked(false);
  search.commitEffects();
  const opener = search.node('sidebar Help search opener');
  search.document.activeElement = opener;
  search.pressKey('k', { ctrlKey: true });
  search.render();
  search.panel().select(workspaceCommands.searchWorkspaceCommands('contact support')[0]);
  search.render();
  search.panel().dismissed();
  assert.deepEqual(search.visit(), []);
  search.flush();
  assert.deepEqual(search.visit(), ['/help']);
  const [[href, returnFocus]] = search.remembered;
  assert.equal(href, '/help');
  assert.equal(returnFocus, opener);
});

test('explicit SimpleFIN Search opens only the access panel while the household and session remain current', () => {
  for (const platform of ['web', 'ios', 'android']) {
    const [command] = workspaceCommands.searchWorkspaceCommands('Open SimpleFIN', platform !== 'web');
    const select = search => {
      search.setBlocked(false);
      search.open();
      search.render();
      search.panel().select(command);
      search.render();
    };
    const dismiss = search => {
      if (platform === 'android') search.commitEffects();
      else search.panel().dismissed();
    };

    const unavailable = workspaceSearch(platform);
    select(unavailable);
    assert.equal(unavailable.panel().visible, true);
    dismiss(unavailable);
    unavailable.flush();
    assert.deepEqual(unavailable.visit(), []);

    for (const loseAccess of [
      (search) => search.setHouseholdScope(undefined),
      (search) => search.setHouseholdScope('different-household', 1),
      (search) => search.retireSession(),
    ]) {
      const search = workspaceSearch(platform);
      search.setHouseholdScope('verified-household');
      select(search);
      dismiss(search);
      loseAccess(search);
      search.flush();
      assert.deepEqual(search.visit(), []);
    }

    const verified = workspaceSearch(platform);
    verified.setHouseholdScope('verified-household');
    select(verified);
    dismiss(verified);
    verified.flush();
    assert.deepEqual(verified.visit(), [simplefinImportHref]);
  }
});

function selectWorkspaceCommand(search, id) {
  search.open();
  search.render();
  search.panel().select(workspaceCommands.workspaceCommands.find((command) => command.id === id));
  search.render();
  search.panel().dismissed();
}

test('plain Search results focus the destination after its tab arrives, including an already active tab', () => {
  const search = workspaceSearch('web');
  search.setBlocked(false);
  const previous = search.node('Search opener');
  const overview = search.node('Overview main', 'dashboard');
  const accounts = search.node('Accounts main', 'accounts');
  search.setFallback('mintea-content', overview);
  search.document.activeElement = previous;

  selectWorkspaceCommand(search, 'accounts');
  assert.deepEqual(search.visit(), []);
  search.nextFrame();
  assert.deepEqual(search.visit(), ['/(tabs)/accounts']);
  search.nextFrame();
  assert.deepEqual(search.focusChanges, []);

  search.setFallback('mintea-content', accounts);
  search.nextFrame();
  assert.deepEqual(search.focusChanges, ['Accounts main']);

  search.document.activeElement = search.document.body;
  selectWorkspaceCommand(search, 'accounts');
  search.nextFrame();
  search.nextFrame();
  assert.deepEqual(search.focusChanges, ['Accounts main', 'Accounts main']);
});

test('both savings guides take focus from the sidebar Search opener when their heading arrives', () => {
  for (const [command, task] of [['recurring-savings', 'recurring-contributions'], ['automated-savings', 'automated-savings']]) {
    const search = workspaceSearch('web');
    search.setBlocked(false);
    const launcher = search.node('sidebar Search');
    const plan = search.node('Plan main', 'plan');
    const heading = search.node(`${task} heading`);
    plan.querySelector = () => null;
    search.setLauncher(launcher);
    search.setFallback('mintea-content', search.node('Overview main', 'dashboard'));
    search.document.activeElement = command === 'recurring-savings' ? launcher : search.document.body;

    selectWorkspaceCommand(search, command);
    search.document.activeElement = launcher;
    search.nextFrame();
    assert.deepEqual(search.visit(), [{ pathname: '/(tabs)/plan', params: { section: 'goals', goalLocation: 'synced', task } }]);
    search.setFallback('mintea-content', plan);
    search.nextFrame();
    assert.equal(search.document.activeElement, launcher);

    plan.querySelector = (selector) => selector === `#${task}` ? heading : null;
    search.nextFrame();
    assert.deepEqual(search.focusChanges, [heading.name]);

    search.document.activeElement = launcher;
    selectWorkspaceCommand(search, command);
    search.nextFrame();
    const newlyFocused = search.node('newly focused control');
    search.document.activeElement = newlyFocused;
    search.nextFrame();
    assert.equal(search.document.activeElement, newlyFocused);
    assert.deepEqual(search.focusChanges, [heading.name]);
  }
});

test('Workspace Search focuses the Overview privacy control from the original keyboard location', () => {
  const search = workspaceSearch('web');
  search.setBlocked(false);
  const prior = search.node('Add transaction');
  const overview = search.node('Overview', 'dashboard');
  const control = search.node('Show overview details');
  search.setFallback('mintea-content', overview);
  search.document.activeElement = prior;
  overview.querySelector = () => null;
  selectWorkspaceCommand(search, 'overview-privacy');
  search.nextFrame();
  assert.deepEqual(search.visit(), [{ pathname: '/(tabs)/dashboard', params: { task: 'overview-privacy' } }]);
  search.nextFrame();
  assert.deepEqual(search.focusChanges, []);
  overview.querySelector = (selector) => selector === '#overview-privacy-control' ? control : null;
  search.nextFrame();
  assert.deepEqual(search.focusChanges, [control.name]);
});

test('destination focus leaves task prompts and newer interactions alone', () => {
  const search = workspaceSearch('web');
  search.setBlocked(false);
  const overview = search.node('Overview main', 'dashboard');
  const accounts = search.node('Accounts main', 'accounts');
  search.setFallback('mintea-content', overview);

  selectWorkspaceCommand(search, 'session');
  search.nextFrame();
  search.setFallback('mintea-content', search.node('Settings main', 'settings'));
  search.nextFrame();
  assert.deepEqual(search.visit(), [{ pathname: '/(tabs)/settings', params: { section: 'access', task: 'session' } }]);
  assert.deepEqual(search.focusChanges, []);

  for (const interrupt of [
    () => { search.document.activeElement = search.node('newly focused control'); },
    () => { search.setDialog(search.node('new dialog')); },
    () => { search.setFallback('mintea-content', search.node('Budget main', 'budget')); },
    () => { search.setBlocked(true); },
    () => { search.setBlocked(false, 1); },
  ]) {
    search.setFallback('mintea-content', overview);
    search.document.activeElement = search.document.body;
    selectWorkspaceCommand(search, 'accounts');
    search.nextFrame();
    interrupt();
    search.nextFrame();

    search.setFallback('mintea-content', accounts);
    search.document.activeElement = search.document.body;
    search.setDialog(null);
    search.nextFrame();
    assert.deepEqual(search.focusChanges, []);
    search.setBlocked(false);
  }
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

function searchPanel(os = 'web', viewportSize = {}) {
  const dimensions = { width: os === 'web' ? 1280 : 320, height: 700, fontScale: 1, ...viewportSize };
  const state = [];
  const selections = [];
  const activityQueries = [];
  const accessibilityFocus = [];
  const scrolls = [];
  const rows = new Map();
  const viewport = { scrollTop: 0, clientHeight: 112, getBoundingClientRect: () => ({ top: 100 }), contains: (row) => row?.isResult };
  const scroll = { getScrollableNode: () => viewport, scrollTo: (position) => {
    scrolls.push(position);
    viewport.scrollTop = position.y;
  } };
  let slot = 0;
  let focused = false;
  const element = (type, props) => ({ type, props });
  const { WorkspaceSearchPanel } = load('navigation/WorkspaceSearchPanel.tsx', {
    react: {
      useEffect() {}, useId: () => 'workspace', useMemo: (factory) => factory(),
      useRef: (initial) => ({ current: initial }),
      useState(initial) {
        const index = slot++;
        if (!(index in state)) state[index] = initial;
        return [state[index], (value) => { state[index] = value; }];
      },
    },
    'react/jsx-runtime': { jsx: element, jsxs: element },
    'react-native': {
      Platform: { OS: os }, useWindowDimensions: () => dimensions,
      AccessibilityInfo: { sendAccessibilityEvent: (target, event) => accessibilityFocus.push([target, event]) },
      KeyboardAvoidingView: 'KeyboardAvoidingView', ScrollView: 'ScrollView', Text: 'Text',
      Pressable: 'Pressable', TextInput: 'TextInput', View: 'View',
    },
    'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView' },
    '@expo/vector-icons/Ionicons': { default: 'Icon' },
    '../SceneModal': { SceneModal: 'SceneModal' },
    '../ui': { Button: 'Button' },
    '../../lib/searchFieldStyles': searchStyles,
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../../lib/useWebVisualViewport': { useWebVisualViewport: (enabled) => enabled ? dimensions.bounds : undefined },
    '../../lib/workspaceCommands': workspaceCommands,
  }, { getElementById: (id) => rows.get(id) });
  function render() {
    slot = 0;
    rows.clear();
    const elements = [];
    function visit(node) {
      if (Array.isArray(node)) return node.forEach(visit);
      if (!node?.props) return;
      elements.push(node);
      if (node.type === 'TextInput') node.props.ref.current = { focus: () => { focused = true; } };
      if (node.type === 'ScrollView') node.props.ref.current = scroll;
      if (node.props.role === 'option') {
        const offset = 20 + rows.size * 56;
        rows.set(node.props.nativeID, { isResult: true, getBoundingClientRect: () => {
          const top = 100 + offset - viewport.scrollTop;
          return { top, bottom: top + 56, height: 56 };
        } });
      }
      visit(node.props.children);
    }
    visit(WorkspaceSearchPanel({ visible: true, close() {}, dismissed() {}, select: (command, activityQuery) => {
      selections.push(command);
      activityQueries.push(activityQuery);
    } }));
    return {
      elements, input: elements.find(({ type }) => type === 'TextInput').props,
      button: (label) => elements.find(({ props }) => props.accessibilityLabel === label || props.label === label)?.props,
      options: elements.filter(({ props }) => props.role === 'option').map(({ props }) => props.nativeID),
    };
  }
  function key(input, key, options = {}) {
    let prevented = false;
    input.onKeyPress({ nativeEvent: { key, ...options }, preventDefault: () => { prevented = true; } });
    return prevented;
  }
  return { render, key, dimensions, viewport, scrolls, selections, activityQueries, accessibilityFocus, get focused() { return focused; } };
}

test('an unmatched search selects the Activity lookup and clearing it returns to quick access', () => {
  const panel = searchPanel();
  panel.render().input.onChangeText('zebra unknown task');
  const empty = panel.render();
  const searchRow = empty.elements.find(({ props }) =>
    Array.isArray(props.children) && props.children.some((child) => child?.type === 'TextInput'));
  assert.match(searchRow.props.className, /\bborder-field-outline\b/);
  assert.ok(empty.input.className.includes(searchStyles.searchControlFocus));
  assert.ok(empty.button('Clear search').className.includes(searchStyles.searchControlFocus));
  assert.ok(empty.button('Close search').className.includes(searchStyles.searchControlFocus));
  assert.equal(empty.input['aria-expanded'], true);
  assert.equal(empty.input['aria-activedescendant'], empty.button('Search transactions').nativeID);
  assert.equal(empty.options.length, 1);
  assert.equal(empty.button('Search transactions')['aria-selected'], true);
  assert.ok(empty.elements.some(({ props }) => props['aria-live'] === 'polite' && props.children === 'Search in Activity'));
  assert.equal(panel.key(empty.input, 'ArrowDown'), true);
  assert.deepEqual(panel.selections, []);

  empty.button('Clear search').onPress();
  assert.equal(panel.focused, true);
  const quick = panel.render();
  assert.equal(quick.input['aria-expanded'], true);
  assert.equal(quick.button('Sign out or switch account').role, 'option');
  assert.equal(quick.button('Search transactions'), undefined);
});

test('an unmatched merchant or amount can be sent to the current Activity search on web or phone', () => {
  for (const [platform, query] of [['web', 'Willow Cafe'], ['android', '-$12.34'], ['ios', 'Garden Market']]) {
    const panel = searchPanel(platform);
    panel.render().input.onChangeText(query);
    panel.render().button('Search transactions').onPress();
    assert.equal(panel.selections[0].id, 'find-transaction');
    assert.equal(panel.activityQueries[0], query);
  }
});

test('Enter opens account setup, removal review or the explicit entry type without passing search text', () => {
  for (const [phrase, id] of [
    ['record a refund for a purchase', 'record-refund'], ['record a cash transfer', 'record-transfer'],
    ['enter a paycheck', 'record-income'], ['set up my first account', 'add-account'],
    ['review my removed accounts', 'review-removed-accounts'],
  ]) {
    const panel = searchPanel();
    panel.render().input.onChangeText(phrase);
    const result = panel.render();
    assert.ok(result.button('Search transactions'));
    result.input.onSubmitEditing({ nativeEvent: { text: phrase } });
    assert.equal(panel.selections[0].id, id);
    assert.deepEqual(panel.activityQueries, [undefined]);
  }
  const panel = searchPanel();
  panel.render().input.onChangeText('Cash Transfer Cafe');
  panel.render().input.onSubmitEditing({ nativeEvent: { text: 'Cash Transfer Cafe' } });
  assert.deepEqual(panel.selections, [workspaceCommands.findTransactionCommand]);
  assert.deepEqual(panel.activityQueries, ['Cash Transfer Cafe']);
});

test('Enter sends an unmatched query, even if the last keystroke has not rendered', () => {
  for (const platform of ['web', 'android', 'ios']) {
    for (const rendered of ['  Willow ceramics  ', 'weekly review', '']) {
      const panel = searchPanel(platform);
      panel.render().input.onChangeText(rendered);
      panel.render().input.onSubmitEditing({ nativeEvent: { text: '  Willow ceramics  ' } });
      assert.deepEqual(panel.selections, [workspaceCommands.findTransactionCommand]);
      assert.deepEqual(panel.activityQueries, ['Willow ceramics']);
    }
  }
});

test('submitting privacy tasks selects a destination for the current platform', () => {
  for (const platform of ['web', 'android', 'ios']) {
    const panel = searchPanel(platform);
    panel.render().input.onSubmitEditing({ nativeEvent: { text: 'Lock Mintea' } });
    panel.render().input.onChangeText('make account private');
    panel.render().input.onSubmitEditing({ nativeEvent: { text: 'make account private' } });
    panel.render().input.onChangeText('hide balances');
    panel.render().input.onSubmitEditing({ nativeEvent: { text: 'hide balances' } });
    assert.deepEqual(panel.selections.map(({ id }) => id),
      [platform === 'web' ? 'browser-privacy' : 'device-lock', 'account-sharing', 'overview-privacy']);
    assert.deepEqual(panel.activityQueries, [undefined, undefined, undefined]);
  }
});

test('workspace sign-out phrases open the correct Access review instead of searching Activity', () => {
  for (const platform of ['web', 'android', 'ios']) {
    for (const [text, task, label] of [
      ['sign out all tabs', 'session', 'Sign out or switch account'],
      ['log out of all tabs', 'session', 'Sign out or switch account'],
      ['log out just this phone', 'session', 'Sign out or switch account'],
      ['sign out on another device', 'other-sessions', 'Sign out other devices'],
      ['sign out of another browser', 'other-sessions', 'Sign out other devices'],
      ['logout all devices', 'other-sessions', 'Sign out other devices'],
      ['sign out everywhere except here', 'other-sessions', 'Sign out other devices'],
    ]) {
      const panel = searchPanel(platform);
      panel.render().input.onChangeText(text);
      const results = panel.render();
      assert.ok(results.button(label), text);
      results.input.onSubmitEditing({ nativeEvent: { text } });
      assert.deepEqual(panel.selections.map(({ href }) => href), [
        { pathname: '/(tabs)/settings', params: { section: 'access', task } },
      ], text);
      assert.deepEqual(panel.activityQueries, [undefined]);
    }
  }
});

test('a merchant that also matches a task is reachable without overriding the first command', () => {
  const panel = searchPanel();
  panel.render().input.onChangeText('Target');
  const filtered = panel.render();
  assert.equal(filtered.input['aria-activedescendant'], filtered.options[0]);
  assert.equal(filtered.options[1], filtered.button('Search transactions').nativeID);
  assert.equal(panel.key(filtered.input, 'ArrowDown'), true);
  const search = panel.render();
  assert.equal(search.input['aria-activedescendant'], filtered.options[1]);
  search.input.onSubmitEditing({ nativeEvent: { text: 'Target' } });
  assert.deepEqual(panel.selections, [workspaceCommands.findTransactionCommand]);
  assert.deepEqual(panel.activityQueries, ['Target']);

  const exact = searchPanel();
  exact.render().input.onChangeText('sign out');
  exact.render().input.onSubmitEditing({ nativeEvent: { text: 'sign out' } });
  assert.equal(exact.selections[0].id, 'session');
  assert.deepEqual(exact.activityQueries, [undefined]);
  exact.render().input.onChangeText('  ');
  assert.equal(exact.render().button('Search transactions'), undefined);
});

test('transaction search text stays out of navigation and can only be consumed once in the originating session and access revision', () => {
  for (const [platform, scenario] of [['web', 'same scope'], ['ios', 'same scope'], ['android', 'same scope'],
    ['web', 'access recheck'], ['web', 'changed access'], ['web', 'new sign-in']]) {
    const search = workspaceSearch(platform);
    search.setBlocked(false);
    search.open();
    search.render();
    search.panel().select(workspaceCommands.findTransactionCommand, 'Willow Cafe');
    search.render();
    if (platform === 'android') search.commitEffects();
    else search.panel().dismissed();
    search.flush();
    const [destination] = search.visit();
    assert.equal(destination.pathname, '/(tabs)/transactions');
    assert.doesNotMatch(JSON.stringify(destination), /Willow|Cafe/);
    const id = destination.params.focusSearch;
    assert.match(id, /^workspace-/);
    if (scenario === 'changed access') search.setBlocked(false, 1);
    if (scenario === 'new sign-in') search.changeSession();
    if (scenario === 'access recheck') {
      search.setBlocked(true);
      assert.equal(search.consumeActivitySearch(id), undefined);
      search.setBlocked(false);
    }
    assert.equal(search.consumeActivitySearch('unrelated'), undefined);
    assert.equal(search.consumeActivitySearch(id), ['same scope', 'access recheck'].includes(scenario) ? 'Willow Cafe' : undefined);
    assert.equal(search.consumeActivitySearch(id), undefined);
  }
});

test('a slow Activity access check retains a search until it is used or superseded', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const superseded of [false, true]) {
    const search = workspaceSearch('web');
    search.setBlocked(false);
    search.open();
    search.render();
    search.panel().select(workspaceCommands.findTransactionCommand, '-$12.34');
    search.render();
    search.panel().dismissed();
    search.flush();
    const [destination] = search.visit();
    const id = destination.params.focusSearch;
    search.setBlocked(true);
    t.mock.timers.tick(30_000);
    assert.equal(search.consumeActivitySearch(id), undefined);
    search.setBlocked(false);
    if (superseded) search.open();
    assert.equal(search.consumeActivitySearch(id), superseded ? undefined : '-$12.34');
    assert.equal(search.consumeActivitySearch(id), undefined);
  }
});

test('workspace search keeps arrow navigation inside the results and resets scrolling on query edits', () => {
  const panel = searchPanel();
  const first = panel.render();
  assert.equal(first.elements.find(({ type }) => type === 'ScrollView').props.keyboardDismissMode, 'none');
  assert.equal(first.input['aria-activedescendant'], first.options[0]);
  assert.equal(panel.key(first.input, 'ArrowDown'), true);
  const second = panel.render();
  assert.equal(second.input['aria-activedescendant'], first.options[1]);
  assert.deepEqual(panel.scrolls, [{ y: 20, animated: false }]);

  for (const options of [{ shiftKey: true }, { altKey: true }, { ctrlKey: true }, { metaKey: true },
    { defaultPrevented: true }, { isComposing: true }, { keyCode: 229 }]) {
    assert.equal(panel.key(second.input, 'ArrowUp', options), false);
  }
  assert.equal(panel.render().input['aria-activedescendant'], first.options[1]);
  assert.equal(panel.key(second.input, 'ArrowUp'), true);
  assert.equal(panel.scrolls.length, 1);
  assert.equal(panel.key(panel.render().input, 'ArrowUp'), true);
  const last = panel.render();
  assert.equal(last.input['aria-activedescendant'], first.options.at(-1));
  assert.deepEqual(panel.scrolls.at(-1), { y: 20 + 56 * first.options.length - panel.viewport.clientHeight, animated: false });
  assert.equal(panel.key(last.input, 'ArrowDown'), true);
  assert.deepEqual(panel.scrolls.at(-1), { y: 20, animated: false });

  panel.render().input.onChangeText('bank');
  assert.deepEqual(panel.scrolls.at(-1), { y: 0, animated: false });
  const filtered = panel.render();
  assert.equal(filtered.input['aria-activedescendant'], filtered.options[0]);
  filtered.input.onSubmitEditing({ nativeEvent: { text: 'bank' } });
  assert.equal(panel.selections[0].id, workspaceCommands.searchWorkspaceCommands('bank')[0].id);
});

test('workspace search keeps the title visible when a result is taller than the available scroll area', () => {
  const panel = searchPanel();
  panel.viewport.clientHeight = 36;
  const first = panel.render();
  assert.equal(panel.key(first.input, 'ArrowDown'), true);
  assert.deepEqual(panel.scrolls, [{ y: 76, animated: false }]);
  assert.equal(panel.render().input['aria-activedescendant'], first.options[1]);
});

test('short and scaled search keeps one control row, an accessible title and room for results', () => {
  for (const dimensions of [{ width: 640, height: 260 }, { width: 320, height: 530, fontScale: 2 }]) {
    const panel = searchPanel('web', dimensions);
    const compact = panel.render();
    assert.equal(compact.input.placeholder, 'Search');
    assert.equal(compact.input.accessibilityLabel, 'Find pages, tasks and transactions');
    const titleId = compact.elements.find(({ type }) => type === 'SceneModal').props['aria-labelledby'];
    assert.ok(compact.elements.some(({ props }) => props.nativeID === titleId && props.children === 'Search Mintea'));
    assert.ok(compact.elements.some(({ props }) => props.children?.props?.nativeID === titleId && props.className.includes('h-px')));
    assert.ok(compact.button('Close search'));
    assert.equal(compact.elements.some(({ props }) => typeof props.children === 'string' && props.children.includes('Enter Open')), false);
    assert.ok(compact.options.length > 0);
    assert.equal(panel.key(compact.input, 'ArrowDown'), true);
    panel.render().input.onSubmitEditing({ nativeEvent: { text: '' } });
    assert.equal(panel.selections[0].id, workspaceCommands.searchWorkspaceCommands('')[1].id);
  }
  const desktop = searchPanel().render();
  assert.equal(desktop.input.placeholder, 'Pages, tasks or transactions');
  assert.ok(desktop.elements.some(({ props }) => typeof props.children === 'string' && props.children.includes('Enter Open')));
});

test('search fits its visible area when a web keyboard pans or shortens the viewport', () => {
  const bounds = { position: 'absolute', top: 36, left: 0, height: 228, width: 320 };
  const panel = searchPanel('web', { width: 320, height: 690, bounds });
  const compact = panel.render();
  assert.equal(compact.input.placeholder, 'Search');
  assert.equal(compact.elements.find(({ type }) => type === 'SafeAreaView').props.style, bounds);
  assert.equal(panel.key(compact.input, 'ArrowUp'), true);
  panel.render().input.onSubmitEditing({ nativeEvent: { text: '' } });
  assert.equal(panel.selections[0].id, 'session');
});

test('compact native search opens Quick access without requesting the keyboard', () => {
  for (const os of ['ios', 'android']) {
    const panel = searchPanel(os, { width: 320, height: 530, fontScale: 2 });
    const quick = panel.render();
    assert.equal(quick.elements.find(({ type }) => type === 'ScrollView').props.keyboardDismissMode, 'on-drag', os);
    quick.elements.find(({ type }) => type === 'SceneModal').props.onShow();
    assert.equal(panel.focused, false, os);
    assert.deepEqual(panel.accessibilityFocus, [[quick.input.ref.current, 'focus']], os);
    quick.button('Add transaction').onPress();
    assert.equal(panel.selections[0].id, 'add-transaction');

    quick.input.onChangeText('weekly review');
    const filtered = panel.render();
    filtered.input.onSubmitEditing({ nativeEvent: { text: 'weekly review' } });
    assert.equal(panel.selections[1].id, 'weekly-review');

    const roomy = searchPanel(os);
    roomy.render().elements.find(({ type }) => type === 'SceneModal').props.onShow();
    assert.equal(roomy.focused, true, os);
  }
});

test('when a native keyboard shortens the measured search panel the query and actions stay available', () => {
  for (const os of ['ios', 'android']) {
    const panel = searchPanel(os);
    panel.render().input.onChangeText('bank');
    const normal = panel.render();
    assert.equal(normal.input.placeholder, 'Pages, tasks or transactions');
    const measure = normal.elements.find(({ props }) => props.accessibilityViewIsModal).props.onLayout;
    measure({ nativeEvent: { layout: { height: 224 } } });
    const compact = panel.render();
    assert.equal(compact.input.placeholder, 'Search');
    assert.equal(compact.input.value, 'bank');
    assert.equal(compact.elements.find(({ type }) => type === 'SceneModal').props.accessibilityLabel, 'Search Mintea');
    assert.equal(compact.button('Close search').className, compact.button('Clear search').className);
    compact.input.onSubmitEditing({ nativeEvent: { text: 'bank' } });
    assert.equal(panel.selections[0].id, workspaceCommands.searchWorkspaceCommands('bank')[0].id);
    measure({ nativeEvent: { layout: { height: 500 } } });
    assert.equal(panel.render().input.placeholder, 'Pages, tasks or transactions');
  }
});

test('compact native search resets a scrolled list and offers equally sized touch controls', () => {
  for (const os of ['ios', 'android']) {
    const panel = searchPanel(os);
    panel.viewport.scrollTop = 180;
    panel.render().input.onChangeText('bank');
    const filtered = panel.render();
    const clear = filtered.button('Clear search');
    const close = filtered.button('Close search');
    assert.deepEqual(panel.scrolls, [{ y: 0, animated: false }]);
    assert.equal(close.className, clear.className);
    assert.match(close.className, /\bh-\[44px\] w-\[44px\]/);
    assert.match(close.className, /\bactive:bg-ink-200\b/);
    assert.match(close.className, /web:motion-safe:transition-colors/);
    panel.viewport.scrollTop = 100;
    clear.onPress();
    assert.equal(panel.focused, true);
    assert.equal(panel.viewport.scrollTop, 0);
    assert.equal(panel.render().button('Clear search'), undefined);
  }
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

test('Search carries a completed navigation through access verification but abandons it on revision change', () => {
  for (const changed of [false, true]) for (const find of [false, true]) {
    const search = workspaceSearch('web');
    search.setBlocked(false);
    search.setFallback('mintea-content', search.node('Overview', 'dashboard'));
    const transactions = search.node('Transactions', 'transactions');
    const field = search.node('Search transactions');
    transactions.querySelector = (selector) => selector === 'input[role="searchbox"]' ? field : null;
    selectWorkspaceCommand(search, find ? 'find-transaction' : 'transactions');
    search.nextFrame();
    search.setBlocked(true);
    search.setFallback('mintea-content', transactions);
    search.nextFrame();
    assert.deepEqual(search.focusChanges, []);
    search.setBlocked(false, changed ? 1 : 0);
    search.nextFrame();
    assert.deepEqual(search.focusChanges, changed ? [] : [find ? 'Search transactions' : 'Transactions']);
  }
});
