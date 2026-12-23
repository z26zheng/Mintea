import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import ts from 'typescript';
import plugin from '../apps/mintea/plugins/withHomeShortcuts.cjs';
import * as deviceLockState from '../apps/mintea/lib/deviceLockState.ts';
import * as nativeTabIntent from '../apps/mintea/lib/nativeTabIntent.ts';
import {
  createHomeShortcutInbox, homeShortcutDestination, homeShortcutStep, isCachedLauncherAction, isHomeShortcutUrl,
} from '../apps/mintea/lib/homeShortcuts.ts';

const link = (id, nonce) => `mintea://quick-action/${id}${nonce ? '?event=' + nonce : ''}`;
const nonce = 'e8ca32d8-243b-45ad-8b50-c57ae5835677';
const home = Object.freeze({});
const otherHome = Object.freeze({});

test('both launchers use the same three public labels and omit personal data', () => {
  assert.deepEqual(plugin.actions.map(({ id, title }) => [id, title]), [
    ['add-transaction', 'Add transaction'], ['activity', 'Activity'], ['bills', 'Bills'],
  ]);
  const plist = plugin.iosItems();
  const prior = { UIApplicationShortcutItemType: 'another.shortcut' };
  assert.deepEqual(plugin.iosItems([prior, ...plist]), [prior, ...plist]);
  assert.deepEqual(plist.map((item) => Object.keys(item)), Array(3).fill([
    'UIApplicationShortcutItemType', 'UIApplicationShortcutItemTitle', 'UIApplicationShortcutItemIconType',
  ]));
  const assets = plugin.androidResources({ packageName: 'com.mintea.app', scheme: 'mintea' });
  const manifest = assets['xml/mintea_shortcuts.xml'];
  assert.equal(Object.keys(assets).length, 5);
  for (const { id, title } of plugin.actions) {
    const inbox = createHomeShortcutInbox();
    assert.ok(manifest.includes(`android:targetClass="com.mintea.app.MinteaHomeShortcutActivity" android:data="${link(id)}"`));
    assert.ok(assets['values/mintea_shortcut_labels.xml'].includes(`>${title}</string>`));
    inbox.receive(link(id));
    assert.equal(inbox.getSnapshot()?.action, id);
  }
  assert.doesNotMatch(manifest, /<extra|encoded|accountId|userId|amount/);
});

test('the plugin modifies only the launcher and regenerates the Swift handler idempotently', () => {
  const launcher = { $: { 'android:name': '.MainActivity' }, 'intent-filter': [{
    action: [{ $: { 'android:name': 'android.intent.action.MAIN' } }],
    category: [{ $: { 'android:name': 'android.intent.category.LAUNCHER' } }],
  }] };
  const another = { $: { 'android:name': '.AnotherActivity' } };
  const manifest = { manifest: { application: [{ activity: [another, launcher] }] } };
  assert.equal(plugin.addAndroidShortcutMetadata(manifest, 'com.mintea.app'), '.MainActivity');
  plugin.addAndroidShortcutMetadata(manifest, 'com.mintea.app');
  assert.deepEqual(launcher['meta-data'], [{ $: {
    'android:name': 'android.app.shortcuts', 'android:resource': '@xml/mintea_shortcuts',
  } }]);
  assert.equal(another['meta-data'], undefined);
  const activities = manifest.manifest.application[0].activity;
  assert.equal(activities.length, 3);
  assert.equal(activities[2].$['android:taskAffinity'], 'com.mintea.app.home.shortcuts');
  assert.equal(activities[2].$['android:excludeFromRecents'], 'true');
  const java = plugin.androidForwarder({ packageName: 'com.mintea.app', activityName: '.MainActivity', scheme: 'mintea' });
  assert.match(java, /setClassName\(getPackageName\(\), "com.mintea.app.MainActivity"\)/);
  assert.match(java, /FLAG_ACTIVITY_NEW_TASK \| Intent.FLAG_ACTIVITY_SINGLE_TOP/);
  assert.doesNotMatch(java, /FLAG_ACTIVITY_CLEAR_TASK|getExtras/);

  launcher['meta-data'][0].$['android:resource'] = '@xml/existing';
  assert.throws(() => plugin.addAndroidShortcutMetadata(manifest, 'com.mintea.app'), /already declares/);

  const initial = 'public class AppDelegate: ExpoAppDelegate, ExpoReactNativeFactoryProvider {\n  /* Existing Expo methods */\n}\n';
  const swift = plugin.appDelegateWithShortcuts(initial, 'mintea');
  assert.equal(plugin.appDelegateWithShortcuts(swift, 'mintea'), swift);
  assert.ok(swift.includes('performActionFor shortcutItem: UIApplicationShortcutItem'));
  assert.ok(swift.includes('self.application(application, open: url, options: [:])'));
  assert.ok(swift.includes('/* Existing Expo methods */'));
});

test('the non-introspective Expo mod writes the Android resources and forwarder to its project root', async (t) => {
  const platformProjectRoot = await mkdtemp(join(tmpdir(), 'mintea-shortcuts-test-'));
  t.after(() => rm(platformProjectRoot, { recursive: true, force: true }));
  const config = plugin({ scheme: 'mintea', android: { package: 'com.mintea.app' } });
  const launcher = { $: { 'android:name': '.MainActivity' }, 'intent-filter': [{
    action: [{ $: { 'android:name': 'android.intent.action.MAIN' } }],
    category: [{ $: { 'android:name': 'android.intent.category.LAUNCHER' } }],
  }] };
  const manifest = { manifest: { application: [{ activity: [launcher] }] } };
  const apply = (introspect) => config.mods.android.manifest({
    ...config, modRequest: { platformProjectRoot, introspect }, modResults: manifest,
  });
  const base = join(platformProjectRoot, 'app/src/main');
  const resources = plugin.androidResources({ packageName: 'com.mintea.app', scheme: 'mintea' });

  await apply(true);
  await assert.rejects(readFile(join(base, 'res/xml/mintea_shortcuts.xml')), { code: 'ENOENT' });
  await apply(false);
  await apply(false);
  for (const [name, contents] of Object.entries(resources)) {
    assert.equal(await readFile(join(base, 'res', name), 'utf8'), contents);
  }
  const java = await readFile(join(base, 'java/com/mintea/app/MinteaHomeShortcutActivity.java'), 'utf8');
  assert.equal(java, plugin.androidForwarder({ packageName: 'com.mintea.app', activityName: '.MainActivity', scheme: 'mintea' }));
  assert.equal(manifest.manifest.application[0].activity.length, 2);
});

test('only the allowed action IDs are accepted and a duplicate iOS event does not replay', () => {
  const inbox = createHomeShortcutInbox();
  assert.equal(isHomeShortcutUrl(link('unknown')), true);
  assert.equal(isHomeShortcutUrl('mintea:///quick-action/activity'), true);
  assert.equal(isHomeShortcutUrl('mintea://auth/callback'), false);
  for (const invalid of [link('unknown'), link('activity') + '?query=salary', link('bills') + '#other',
    link('bills') + '?event=malformed', 'https://quick-action/bills', link('../activity')]) inbox.receive(invalid);
  assert.equal(inbox.getSnapshot(), null);
  inbox.setAccess('first', home);
  inbox.receive(link('activity', nonce));
  assert.equal(inbox.take(inbox.getSnapshot(), 'first', home), 'activity');
  inbox.receive(link('activity', nonce));
  assert.equal(inbox.getSnapshot(), null);
  inbox.receive(link('activity'));
  assert.equal(inbox.take(inbox.getSnapshot(), 'first', home), 'activity');
  inbox.receive('mintea:///quick-action/activity');
  assert.equal(inbox.take(inbox.getSnapshot(), 'first', home), 'activity');
});

test('an iOS activation can replay a missing app delegate event but never an old widget URL', () => {
  for (const action of ['activity', 'bills', 'add-transaction']) {
    assert.equal(isCachedLauncherAction(link(action)), false);
    assert.equal(isCachedLauncherAction(link(action, nonce)), true);
    const inbox = createHomeShortcutInbox();
    const widget = link(action);
    const activate = (url) => { if (isCachedLauncherAction(url)) inbox.receive(url); };
    inbox.setAccess('first', home);
    inbox.receive(widget);
    assert.equal(inbox.take(inbox.getSnapshot(), 'first', home), action);
    activate(widget);
    assert.equal(inbox.getSnapshot(), null);
    inbox.setAccess('second', otherHome);
    activate(widget);
    assert.equal(inbox.getSnapshot(), null);
    inbox.receive(widget);
    assert.equal(inbox.take(inbox.getSnapshot(), 'second', otherHome), action);
    activate(link(action, nonce));
    assert.equal(inbox.take(inbox.getSnapshot(), 'second', otherHome), action);
    activate(link(action, nonce));
    assert.equal(inbox.getSnapshot(), null);
  }
  assert.equal(isCachedLauncherAction(link('other', nonce)), false);
  assert.equal(isCachedLauncherAction('mintea://auth/callback?event=' + nonce), false);
});

test('a second cold-start delivery cannot replay an action or displace the newest warm tap', () => {
  const inbox = createHomeShortcutInbox();
  inbox.setAccess('reader', home);
  inbox.receive(link('add-transaction'), { initial: true });
  assert.equal(inbox.take(inbox.getSnapshot(), 'reader', home), 'add-transaction');
  inbox.receive(link('add-transaction'), { initial: true });
  assert.equal(inbox.getSnapshot(), null);
  inbox.receive(link('bills'));
  inbox.receive(link('activity'), { initial: true });
  assert.equal(inbox.take(inbox.getSnapshot(), 'reader', home), 'bills');
  inbox.receive(link('bills'));
  assert.equal(inbox.take(inbox.getSnapshot(), 'reader', home), 'bills');

  const warmFirst = createHomeShortcutInbox();
  warmFirst.receive(link('bills'));
  warmFirst.receive(link('activity'), { initial: true });
  assert.equal(warmFirst.getSnapshot().action, 'bills');
});

test('queued navigation expires, is consumed once, and cannot survive an account switch', () => {
  let now = 0;
  const inbox = createHomeShortcutInbox(() => now);
  inbox.receive(link('bills'));
  const anonymous = inbox.getSnapshot();
  assert.equal(inbox.take(anonymous, 'first', home), null);
  inbox.setAccess('first', home);
  const first = inbox.getSnapshot();
  assert.equal(inbox.take(first, 'other', otherHome), null);
  assert.equal(inbox.take(first, 'first', home), 'bills');
  assert.equal(inbox.take(first, 'first', home), null);

  inbox.receive(link('add-transaction'));
  inbox.setAccess(null, null);
  inbox.setAccess('other', otherHome);
  assert.equal(inbox.getSnapshot(), null);
  inbox.receive(link('add-transaction'));
  inbox.setAccess('first', home);
  assert.equal(inbox.getSnapshot(), null);
  inbox.receive(link('activity'));
  now += 5 * 60_000;
  assert.equal(inbox.take(inbox.getSnapshot(), 'first', home), null);
  assert.equal(inbox.getSnapshot(), null);
  inbox.receive(link('activity'));
  const expired = inbox.getSnapshot();
  now += 5 * 60_000;
  inbox.expire(expired);
  assert.equal(inbox.getSnapshot(), null);
});

test('pending sign-out drops queued shortcuts and prevents a cached iOS event from opening for the next reader', async () => {
  const inbox = createHomeShortcutInbox();
  inbox.setAccess('reader', home);
  inbox.receive(link('add-transaction'));
  const oldIntent = inbox.getSnapshot();
  const { promise, resolve } = Promise.withResolvers();
  const signingOut = inbox.duringSignOut(() => promise);
  assert.equal(inbox.getSnapshot(), null);
  assert.equal(inbox.take(oldIntent, 'reader', home), null);

  // The auth state has not read a signed-out session yet.
  inbox.receive(link('bills', nonce), { initial: true });
  inbox.receive(link('activity'));
  assert.equal(inbox.getSnapshot(), null);
  resolve();
  await signingOut;

  // A fresh tap after successful sign-out is unsigned even before React rebinds the session.
  inbox.receive(link('activity'));
  assert.equal(inbox.getSnapshot().userId, null);

  inbox.setAccess('other', otherHome);
  inbox.receive(link('bills', nonce));
  assert.equal(inbox.take(inbox.getSnapshot(), 'other', otherHome), 'activity');
  assert.equal(inbox.getSnapshot(), null);
});

test('a failed sign-out can resume shortcut handling once all attempts settle', async () => {
  const inbox = createHomeShortcutInbox();
  inbox.setAccess('reader', home);
  const first = Promise.withResolvers();
  const second = Promise.withResolvers();
  const signingOutFirst = inbox.duringSignOut(() => first.promise);
  const signingOutSecond = inbox.duringSignOut(() => second.promise);
  first.reject(new Error('Could not sign out'));
  await assert.rejects(signingOutFirst, /Could not sign out/);
  inbox.receive(link('activity'));
  assert.equal(inbox.getSnapshot(), null);
  second.reject(new Error('Could not sign out'));
  await assert.rejects(signingOutSecond, /Could not sign out/);
  inbox.receive(link('activity'));
  assert.equal(inbox.take(inbox.getSnapshot(), 'reader', home), 'activity');
});

test('verified foreground sessions receive static route targets rather than launch-supplied data', () => {
  const input = { action: 'activity', expiresAt: 123, userId: 'person', workspace: home };
  const state = { userId: 'person', loading: false, foreground: true, routerReady: true, accountFlow: false, workspace: home, mayOpen: true };
  assert.equal(homeShortcutStep(input, state), 'open');
  for (const unready of [{ loading: true }, { foreground: false }, { routerReady: false },
    { mayOpen: false }, { userId: 'another' }, { workspace: null }, { workspace: otherHome }, { accountFlow: true }]) assert.equal(homeShortcutStep(input, { ...state, ...unready }), 'wait');
  assert.equal(homeShortcutStep({ ...input, userId: null }, { ...state, userId: null }), 'sign-in');
  assert.equal(homeShortcutStep({ ...input, userId: null }, { ...state, userId: null, accountFlow: true }), 'wait');
  assert.equal(homeShortcutDestination('add-transaction'), '/transaction/new');
  assert.deepEqual(homeShortcutDestination('activity'), { pathname: '/(tabs)/transactions', params: { resetFilters: '1' } });
  assert.deepEqual(homeShortcutDestination('bills'), { pathname: '/(tabs)/bills', params: { fromOverview: 'calendar' } });
});

test('an unsigned tap waits for MFA, unlock and the first verified household before it can open', () => {
  const inbox = createHomeShortcutInbox();
  inbox.receive(link('bills'));
  const tap = () => inbox.getSnapshot();
  const common = { foreground: true, loading: false, routerReady: true, accountFlow: false };
  assert.equal(homeShortcutStep(tap(), { ...common, userId: null, workspace: null, mayOpen: false }), 'sign-in');
  assert.equal(homeShortcutStep(tap(), { ...common, accountFlow: true, userId: null, workspace: null, mayOpen: false }), 'wait');
  inbox.setAccess('reader', null);
  assert.equal(tap().workspace, null);
  assert.equal(inbox.take(tap(), 'reader', home), null);
  assert.equal(homeShortcutStep(tap(), { ...common, userId: 'reader', workspace: null, mayOpen: true }), 'wait');

  inbox.setAccess('reader', home);
  assert.equal(homeShortcutStep(tap(), { ...common, userId: 'reader', workspace: home, mayOpen: false }), 'wait');
  assert.equal(homeShortcutStep(tap(), { ...common, userId: 'reader', workspace: home, mayOpen: true }), 'open');
  assert.equal(inbox.take(tap(), 'reader', home), 'bills');
});

test('resume keeps a shortcut for the same household but retires it on an access revision change', () => {
  const inbox = createHomeShortcutInbox();
  inbox.setAccess('reader', home);
  inbox.receive(link('activity'));
  inbox.setAccess('reader', null);
  const retained = inbox.getSnapshot();
  assert.equal(retained.workspace, home);
  inbox.setAccess('reader', home);
  assert.equal(inbox.getSnapshot(), retained);
  assert.equal(inbox.take(inbox.getSnapshot(), 'reader', home), 'activity');

  inbox.receive(link('add-transaction'));
  inbox.setAccess('reader', null);
  assert.equal(inbox.getSnapshot().workspace, home);
  inbox.setAccess('reader', otherHome);
  assert.equal(inbox.getSnapshot(), null);
  inbox.receive(link('bills'));
  assert.equal(inbox.take(inbox.getSnapshot(), 'reader', home), null);
  assert.equal(inbox.take(inbox.getSnapshot(), 'reader', otherHome), 'bills');
});

async function loadShortcutHook(modules) {
  const file = new URL('../apps/mintea/lib/useHomeShortcuts.ts', import.meta.url);
  const source = await readFile(file, 'utf8');
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } });
  const exports = {};
  new Function('require', 'exports', 'setTimeout', 'clearTimeout', outputText)((id) => modules[id], exports, () => 0, () => {});
  return exports.useHomeShortcuts;
}

test('a shortcut respects the latest lock and passes tab changes through any focused editor guard', async () => {
  const inbox = createHomeShortcutInbox();
  inbox.setAccess('reader', home);
  inbox.receive(link('bills'));

  const routes = [];
  let segments = ['(tabs)', 'dashboard'];
  const navigator = () => ({ key: 'root', index: 0, routes: [{ key: 'screen', name: segments[0] === '(tabs)' ? '(tabs)' : segments.join('/') }] });
  const router = { navigate: (route) => routes.push(route), dismissTo: () => assert.fail('unexpected dismissal') };
  const handoff = nativeTabIntent.createNativeTabHandoff();
  const monitor = { getSnapshot: () => ({ status: 'ready', revision: 0 }) };
  const effects = [];
  const unlocked = { userId: 'reader', preference: 'on', locked: false, privacyReady: true, appState: 'active' };
  let currentLock = unlocked;
  const modules = {
    react: {
      useEffect: (effect) => effects.push(effect),
      useLayoutEffect: (effect) => effect(),
      useMemo: () => home,
      useRef: (current) => ({ current }),
      useState: (initial) => [initial, () => {}],
      useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
    },
    'react-native': { AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) }, Platform: { OS: 'ios' } },
    'expo-router': {
      usePathname: () => '/' + segments.filter((segment) => segment !== '(tabs)').join('/'),
      useRootNavigationState: navigator,
      useNavigationContainerRef: () => ({ isReady: () => true, getRootState: navigator }),
      useRouter: () => router,
      useSegments: () => segments,
    },
    'expo-linking': { getLinkingURL: () => null },
    './auth': { useAuth: () => ({ session: { user: { id: 'reader' } }, mfaStatus: 'ready', queryViewer: 'reader' }) },
    './accountAccessBoundary': {
      useAccountAccess: () => ({
        monitor,
        status: 'ready', revision: 0, managed: true,
      }),
    },
    './deviceLock': { useDeviceLock: () => ({ ...unlocked, getSnapshot: () => currentLock }) },
    './deviceLockState': deviceLockState,
    './nativeTabIntent': { nativeTabHandoff: handoff },
    './homeShortcuts': { homeShortcutInbox: inbox, homeShortcutDestination, homeShortcutStep },
  };
  const useHomeShortcuts = await loadShortcutHook(modules);

  useHomeShortcuts();
  const tap = inbox.getSnapshot();
  // The app has returned from a new background transition before React runs
  // the routing effect from the prior, unlocked render.
  currentLock = { ...unlocked, locked: true };
  effects.splice(0).forEach((effect) => effect());
  assert.equal(inbox.getSnapshot(), tap);
  assert.deepEqual(routes, []);

  currentLock = unlocked;
  effects.length = 0;
  useHomeShortcuts();
  effects.splice(0).forEach((effect) => effect());
  assert.deepEqual(routes, [homeShortcutDestination('bills')]);
  assert.equal(inbox.getSnapshot(), null);

  const launch = (action) => {
    effects.length = 0;
    inbox.receive(link(action));
    useHomeShortcuts();
    effects.splice(0).forEach((effect) => effect());
    assert.equal(inbox.getSnapshot(), null);
  };
  for (const editor of ['transaction/new', 'transaction/[id]', 'account/[id]', 'account/history', 'account/new',
    'account/reconcile', 'account/new-property', 'import', 'import/index']) {
    segments = editor.split('/');
    for (const action of ['activity', 'bills']) {
      launch(action);
      assert.deepEqual(handoff.getSnapshot()?.destination, homeShortcutDestination(action));
      handoff.advance(navigator(), null, false, router, () => assert.fail('unexpected dismissal'));
    }
  }
  segments = ['transaction', 'new'];
  launch('add-transaction');
  assert.deepEqual(routes, [homeShortcutDestination('bills')]);
  segments = ['(tabs)', 'bills'];
  launch('add-transaction');
  assert.deepEqual(routes.at(-1), '/transaction/new');
  assert.equal(handoff.getSnapshot(), null);
});

async function shortcutSignIn({ platform = 'ios' } = {}) {
  const inbox = createHomeShortcutInbox();
  const handoff = nativeTabIntent.createNativeTabHandoff();
  const opened = [];
  const refs = [];
  const effects = [];
  let cleanups = [];
  let cursor;
  let segments = [];
  let navigation;
  let canGoBack;
  let hardwareBack;
  let keyboardVisible = false;
  const auth = { session: null, sessionScope: {}, queryViewer: null, mfaStatus: 'ready' };
  const monitor = { getSnapshot: () => ({ status: 'ready', revision: 0 }) };
  const modules = {
    react: {
      useEffect: (effect) => effects.push(effect),
      useLayoutEffect: (effect) => effect(),
      useMemo: () => home,
      useRef: (current) => refs[cursor++] ??= { current },
      useState: (initial) => [initial, () => {}],
      useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
    },
    'react-native': {
      AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) },
      BackHandler: { addEventListener: (_, listener) => {
        hardwareBack = listener;
        return { remove() { hardwareBack = undefined; } };
      } },
      Keyboard: { isVisible: () => keyboardVisible },
      Platform: { OS: platform },
    },
    'expo-router': {
      usePathname: () => '/' + segments.filter((segment) => !segment.startsWith('(')).join('/'),
      useSegments: () => segments,
      useRootNavigationState: () => navigation,
      useNavigationContainerRef: () => ({
        isReady: () => true, getRootState: () => navigation, canGoBack: () => canGoBack,
      }),
      useRouter: () => ({ navigate: (target) => opened.push(target) }),
    },
    'expo-linking': { getLinkingURL: () => null },
    './auth': { useAuth: () => auth },
    './accountAccessBoundary': { useAccountAccess: () => ({ monitor, status: 'ready', revision: 0, managed: true }) },
    './deviceLock': { useDeviceLock: () => ({ getSnapshot: () => ({
      userId: auth.queryViewer, preference: 'on', locked: false, privacyReady: true, appState: 'active',
    }) }) },
    './deviceLockState': deviceLockState,
    './nativeTabIntent': { nativeTabHandoff: handoff },
    './homeShortcuts': { homeShortcutInbox: inbox, homeShortcutDestination, homeShortcutStep, isCachedLauncherAction },
  };
  const useHomeShortcuts = await loadShortcutHook(modules);

  return {
    inbox, opened, auth,
    backAtAppBoundary(visible = false) {
      keyboardVisible = visible;
      assert.equal(hardwareBack(), false);
    },
    render(path, rootRoutes) {
      segments = path;
      canGoBack = rootRoutes.length > 1;
      const stack = {
        key: 'app', index: rootRoutes.length - 1,
        routes: rootRoutes.map((name) => ({ key: name, name })),
      };
      navigation = {
        key: 'root', index: 0,
        routes: [{ key: 'app-root', name: '__root', state: stack }],
      };
      let before;
      do {
        before = inbox.getSnapshot();
        cursor = 0;
        cleanups.forEach((cleanup) => cleanup?.());
        useHomeShortcuts();
        cleanups = effects.splice(0).map((effect) => effect());
      } while (before !== inbox.getSnapshot());
    },
  };
}

test('Back out of shortcut sign-in retires the tap before a later sign-in', async () => {
  const view = await shortcutSignIn();
  view.inbox.receive(link('add-transaction', nonce));
  view.render([], ['index']);
  view.render(['(auth)', 'sign-in'], ['index', '(auth)']);
  assert.deepEqual(view.opened, ['/(auth)/sign-in']);

  view.render([], ['index']);
  assert.equal(view.inbox.getSnapshot(), null);
  view.inbox.receive(link('add-transaction', nonce));
  assert.equal(view.inbox.getSnapshot(), null);

  view.render(['(auth)', 'sign-in'], ['index', '(auth)']);
  Object.assign(view.auth, { session: { user: { id: 'another-reader' } }, sessionScope: {}, queryViewer: 'another-reader' });
  view.render(['(tabs)', 'dashboard'], ['index', '(tabs)']);
  assert.deepEqual(view.opened, ['/(auth)/sign-in']);
});

test('auth continuation and Help keep the tap until the active sign-in completes', async () => {
  const view = await shortcutSignIn();
  view.inbox.receive(link('add-transaction'));
  const pending = view.inbox.getSnapshot();
  const authRoutes = ['index', '(auth)'];
  view.render(['(auth)', 'sign-in'], authRoutes);
  view.render(['help'], [...authRoutes, 'help']);
  assert.equal(view.inbox.getSnapshot(), pending);
  assert.deepEqual(view.opened, []);
  for (const route of [['forgot-password'], ['auth', 'callback'], ['reset-password'], ['sign-in']]) {
    view.render(['(auth)', ...route], authRoutes);
    assert.equal(view.inbox.getSnapshot(), pending);
  }

  Object.assign(view.auth, { session: { user: { id: 'reader' } }, sessionScope: {}, queryViewer: 'reader', mfaStatus: 'required' });
  view.render(['(auth)', 'verify-mfa'], authRoutes);
  assert.equal(view.inbox.getSnapshot().id, pending.id);
  assert.deepEqual(view.opened, []);
  view.auth.mfaStatus = 'ready';
  view.render(['(tabs)', 'dashboard'], ['index', '(tabs)']);
  assert.deepEqual(view.opened, ['/transaction/new']);
  assert.equal(view.inbox.getSnapshot(), null);
});

test('an auth stack exit cannot cancel a newer launcher tap', async () => {
  const view = await shortcutSignIn();
  view.inbox.receive(link('activity'));
  view.render(['(auth)', 'sign-in'], ['index', '(auth)']);
  view.inbox.receive(link('bills'));
  view.render([], ['index']);
  assert.equal(view.inbox.getSnapshot().action, 'bills');
  assert.deepEqual(view.opened, ['/(auth)/sign-in']);
});

test('Android Back at the root retires the tap only when leaving the app', async () => {
  const view = await shortcutSignIn({ platform: 'android' });
  view.inbox.receive(link('activity'));
  const pending = view.inbox.getSnapshot();
  view.render(['(auth)', 'sign-in'], ['index', '(auth)']);
  view.backAtAppBoundary();
  assert.equal(view.inbox.getSnapshot(), pending);
  view.render(['(auth)', 'sign-in'], ['(auth)']);
  view.backAtAppBoundary(true);
  assert.equal(view.inbox.getSnapshot(), pending);
  view.backAtAppBoundary();
  assert.equal(view.inbox.getSnapshot(), null);
});

test('a replacement sign-in for the same reader cannot inherit a bound shortcut', () => {
  const inbox = createHomeShortcutInbox();
  const originalScope = {};
  const replacementScope = {};
  inbox.receive(link('activity'));
  const pending = inbox.getSnapshot();
  inbox.setAccess('reader', null, originalScope);
  assert.equal(inbox.getSnapshot().id, pending.id);
  inbox.setAccess('reader', null, replacementScope);
  inbox.setAccess('reader', home, replacementScope);
  assert.equal(inbox.getSnapshot(), null);
});
