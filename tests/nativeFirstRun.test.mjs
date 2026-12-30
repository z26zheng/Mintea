import * as launchFamily from '../apps/mintea/lib/familyLaunchScope.ts';
import { loadMotionHook } from './support/motionHook.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { cloneElement, createElement, useId } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import palette from '../apps/mintea/lib/palette.json' with { type: 'json' };

import * as keyboard from '../apps/mintea/lib/formKeyboard.ts';
import * as authFlow from '../apps/mintea/lib/authFlow.ts';
import * as homeShortcuts from '../apps/mintea/lib/homeShortcuts.ts';
import * as webRecovery from '../apps/mintea/lib/webSignInRecovery.ts';
import * as requestDeadline from '../apps/mintea/lib/requestDeadline.ts';
import * as graph from '../apps/mintea/components/landing/sampleGraph.ts';
import * as sample from '../apps/mintea/lib/sample.ts';
import * as billCalendarView from '../apps/mintea/components/billCalendarView.ts';
import * as budget from '../packages/core/src/domain/budget.ts';
import * as dates from '../packages/core/src/domain/dates.ts';
import { buildFinancialChartSeries } from '../packages/core/src/domain/financialCharts.ts';
import * as money from '../packages/core/src/domain/money.ts';
import * as planning from '../packages/core/src/domain/planning.ts';
import { addBillDays, addBillMonths } from '../packages/core/src/domain/recurring.ts';

const require = createRequire(import.meta.url);
const pass = ({ children }) => children;
const empty = () => null;
class AuthActionError extends Error {
  constructor(message, needsConfirmation = false, checkRegistration = false) {
    super(message);
    this.needsConfirmation = needsConfirmation;
    this.checkRegistration = checkRegistration;
  }
}

function view(path, { params = {}, configured = true, signedIn = false, platform = 'ios', platformVersion, width = 390, height = 844,
  fontScale = 1, insets = {}, canGoBack = false, auth = {}, emailCooldown, dismissKeyboard = empty,
  familyScope = { familyInvitationsOpen: true }, // Prior approved-flow fixture; the held tests pass the actual build.
  deferFrames = false, shortcutInbox = homeShortcuts.createHomeShortcutInbox(), readRegistration = async () => true,
  beginRegistration = async () => '30000000-0000-4000-8000-000000000008' } = {}) {
  const actions = new Map();
  const tapTargets = [];
  const fields = new Map();
  const expiryTimers = new Map();
  const calls = [];
  const links = [];
  const classes = [];
  const images = [];
  const state = new Map();
  const effects = [];
  const cleanups = new Map();
  const focus = [];
  const accessibilityEvents = [];
  const headingLabels = [];
  const headingStyles = [];
  const liveNotices = [];
  const hiddenNotices = [];
  const animations = [];
  const scrolls = [];
  const scrollContentKeys = [];
  const activityRowBounds = new Map();
  let onSampleScroll;
  const viewport = { width, height, fontScale };
  const listeners = new Map();
  const frames = new Map();
  let frameId = 0;
  let keyboardVisible = false;
  function listen(event, listener) {
    if (!listeners.has(event)) listeners.set(event, new Set());
    const handlers = listeners.get(event);
    handlers.add(listener);
    return { remove: () => handlers.delete(listener) };
  }
  const browserListeners = new Map();
  const browser = {
    addEventListener(event, listener) {
      if (!browserListeners.has(event)) browserListeners.set(event, new Set());
      browserListeners.get(event).add(listener);
    },
    removeEventListener: (event, listener) => browserListeners.get(event)?.delete(listener),
    location: { pathname: '/sign-in', search: '' },
  };
  function requestFrame(callback) {
    if (!deferFrames) return callback();
    frames.set(++frameId, callback);
    return frameId;
  }
  let motionListener;
  const onRouteFocus = [];
  let routeBlur = [];
  let routeFocused = true;
  let cursor = 0;
  let hookOwner = 'route';
  const hookSlot = () => `${hookOwner}:${cursor++}`;
  function isolated(owner, component) {
    return (props) => {
      const previousOwner = hookOwner;
      const previousCursor = cursor;
      hookOwner = owner;
      cursor = 0;
      try {
        return component(props);
      } finally {
        hookOwner = previousOwner;
        cursor = previousCursor;
      }
    };
  }
  const button = ({ label, accessibilityLabel, children, onPress, disabled, accessibilityRole, accessibilityState, ref, loading }) => {
    if (ref && label) ref.current = { focus: () => { if (!disabled && !loading) focus.push(label); } };
    actions.set(label ?? accessibilityLabel ?? children?.props?.children, { onPress, disabled, accessibilityRole, accessibilityState });
    return children ?? label;
  };
  const field = (props) => {
    fields.set(props.label, props);
    if (props.ref) props.ref.current = { focus: () => {
      if (platform !== 'android' || props.editable !== false) focus.push(props.label);
    } };
    return props.accessory ?? null;
  };
  const trackEffect = (effect, deps) => {
    const slot = hookSlot();
    const previous = state.get(slot);
    if (!previous || deps.some((value, slot) => !Object.is(value, previous[slot]))) {
      effects.push(() => {
        cleanups.get(slot)?.();
        cleanups.set(slot, effect());
      });
    }
    state.set(slot, deps);
  };
  const module = {
    react: {
      useState(initial) {
        const slot = hookSlot();
        if (!state.has(slot)) state.set(slot, typeof initial === 'function' ? initial() : initial);
        return [state.get(slot), (next) => { state.set(slot, typeof next === 'function' ? next(state.get(slot)) : next); }];
      },
      useRef(initial) {
        const slot = hookSlot();
        if (!state.has(slot)) state.set(slot, { current: initial });
        return state.get(slot);
      },
      useCallback(callback, deps) {
        const slot = hookSlot();
        const previous = state.get(slot);
        if (previous && deps.length === previous.deps.length &&
            deps.every((value, index) => Object.is(value, previous.deps[index]))) return previous.callback;
        state.set(slot, { callback, deps });
        return callback;
      },
      useMemo: (callback) => callback(),
      useEffect: trackEffect, useLayoutEffect: trackEffect, useId,
      useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
    },
    'expo-router': {
      useFocusEffect: (effect) => { onRouteFocus.push(effect); }, useIsFocused: () => routeFocused,
      useLocalSearchParams: () => params,
      useRoute: () => ({ params }),
      Link: (props) => {
        const { href, dismissTo, asChild, children, onPress } = props;
        if (platform === 'web' && href === '/' && asChild) {
          assert.equal(Object.hasOwn(props, 'onPress'), false, 'keep Expo navigation for Home');
        }
        links.push({ href, dismissTo, asChild });
        return onPress ? cloneElement(children, { onPress }) : children;
      },
      Redirect: ({ href }) => { calls.push(['redirect', href]); return null; },
      useRouter: () => ({ canGoBack: () => canGoBack, back: () => calls.push(['back']), push: (href) => calls.push(['push', href]),
        replace: (href) => calls.push(['replace', href]), dismissTo: (href) => calls.push(['dismissTo', href]),
        setParams: (next) => { calls.push(['setParams', next]); params = { ...params, ...next }; } }),
    },
    'react-native': {
      useWindowDimensions: () => viewport, Platform: { OS: platform, Version: platformVersion }, Image: (props) => { images.push(props); return null; },
      Dimensions: { get: () => viewport, addEventListener: listen },
      BackHandler: { addEventListener: listen },
      AppState: { addEventListener: () => ({ remove: empty }) },
      Pressable: (props) => {
        if (props.ref) {
          const label = props.accessibilityLabel;
          props.ref.current = { label, measureLayout: (_content, measured) => {
            const { y, height } = activityRowBounds.get(label.split(',')[0]) ?? { y: 0, height: 48 };
            measured(0, y, viewport.width, height);
          } };
        }
        tapTargets.push(props);
        return button(props);
      },
      KeyboardAvoidingView: pass, ScrollView: ({ children, ref, onLayout, onScroll }) => {
        scrollContentKeys.push(children?.key);
        if (ref) ref.current = { scrollTo: (position) => scrolls.push(position) };
        onSampleScroll = onScroll;
        onLayout?.({ nativeEvent: { layout: viewport } });
        return children;
      },
      Text: ({ children, className, style, ref, accessibilityRole, accessibilityLabel, 'aria-live': live }) => {
        if (live === 'polite') liveNotices.push(children);
        if (ref) ref.current = platform === 'web' ? { focus: empty } : accessibilityLabel ?? children;
        if (accessibilityRole === 'header') {
          headingLabels.push(accessibilityLabel ?? children);
          headingStyles.push(style);
        }
        classes.push(className);
        return children;
      },
      View: ({ children, className, onLayout, accessibilityElementsHidden, collapsable, ref }) => {
        if (ref && collapsable === false) ref.current = {};
        classes.push(className);
        if (accessibilityElementsHidden) {
          for (const child of Array.isArray(children) ? children : [children]) {
            if (typeof child?.props?.children === 'string') hiddenNotices.push(child.props.children);
          }
        }
        onLayout?.({ nativeEvent: { layout: { y: 720 } } });
        return children;
      },
      AccessibilityInfo: {
        sendAccessibilityEvent: (target) => {
          const label = target?.label ?? target;
          focus.push(label);
          accessibilityEvents.push(['focus', label]);
        },
        announceForAccessibilityWithOptions: (text, options) => accessibilityEvents.push(['announcement', text, options]),
        addEventListener: (event, listener) => {
          assert.equal(event, 'reduceMotionChanged');
          motionListener = listener;
          return { remove() { motionListener = undefined; } };
        },
        isReduceMotionEnabled: async () => true,
      },
      Animated: {
        View: pass,
        Value: class { interpolate() { return '0%'; } setValue() {} },
        timing: (_, { toValue }) => ({
          start: () => animations.push(['start', toValue]),
          stop: () => animations.push(['stop', toValue]),
        }),
      },
      Easing: { out: empty },
      Keyboard: { dismiss: dismissKeyboard, isVisible: () => keyboardVisible, addListener: listen },
    },
    'react-native-safe-area-context': { SafeAreaView: pass, useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0, ...insets }) },
    'react-native-svg': { __esModule: true, default: pass, Circle: empty, Defs: pass, Ellipse: empty, LinearGradient: pass, Path: empty, Rect: empty, Stop: empty },
    '@expo/vector-icons/Ionicons': { __esModule: true, default: empty },
    '@mintea/core': { ...budget, ...dates, ...money, ...planning, addBillDays, addBillMonths },
    '../../lib/formKeyboard': keyboard, '../../lib/theme': { palette, useTheme: () => ({ colors: {} }) }, '../../lib/sample': sample,
    '../../lib/auth': { AuthActionError, useAuth: () => ({
      providers: platform === 'web' ? ['google'] : [], authTask: authFlow.createAuthTask(), clearLinkError: empty, ...auth,
    }) },
    '../../lib/authFlow': authFlow, '../../lib/familyLaunchScope': familyScope,
    '../../lib/homeShortcuts': { ...homeShortcuts, homeShortcutInbox: shortcutInbox },
    '../../lib/webSignInRecovery': webRecovery,
    '../../lib/registrationAvailability': { readRegistrationAvailability: readRegistration, beginRegistration },
    '../../components/auth/AuthFrame': {
      AuthFrame: pass, AuthButton: button, AuthTextButton: button, AuthDivider: empty, AuthNotice: pass,
      dismissNativeAuthKeyboard: empty, authKeyboardSubmit: {},
    },
    '../../components/auth/AuthPasswordField': { AuthPasswordField: field },
    '../../components/auth/FinishSignIn': { FinishSignIn: empty },
    '../../components/auth/VerificationExit': { PendingVerification: ({ label }) => label },
    '../../components/auth/useClearOnLeave': { useClearOnLeave: empty },
    '../../components/auth/useEmailCooldown': {
      useEmailCooldown: () => Object.assign(emailCooldown ?? { seconds: 0, clear: empty, start: empty, canResend: () => true },
        { applyThrottle: () => false }),
    },
    '../../components/ui': { Field: field, Loading: empty },
    '../../public/static/landing/ritual-mint-tea-v1.webp': 1, '../BrandMark': { MinteaLockup: empty, MinteaMark: empty },
    '../auth/AuthFrame': { AuthTextButton: button },
    '../overview/TrendPanel': { TrendPanel: ({ data, preset, onPreset, openAccounts }) => {
      actions.set('Trend', { data, preset, onPreset });
      return button({ label: 'View account balances', onPress: openAccounts });
    } },
    '../ui': { Button: button, Card: pass, DecorativeIcon: empty, Field: field,
      IconBadge: empty, Money: ({ cents }) => money.formatMoney(cents) },
  };
  module['../../lib/useMotionAllowed'] = loadMotionHook(module);
  function load(file, dependencies = module) {
    const source = readFileSync(new URL(`../apps/mintea/${file}`, import.meta.url), 'utf8');
    const { outputText } = ts.transpileModule(source, { fileName: file, compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS,
    } });
    const exports = {};
    new Function('require', 'exports', 'requestAnimationFrame', 'cancelAnimationFrame', 'document', 'HTMLElement', 'window', 'setTimeout', 'clearTimeout', outputText)(
      (name) => dependencies[name] ?? require(name), exports, requestFrame, (id) => frames.delete(id),
      { activeElement: null }, class {}, browser, (callback, delay) => {
        if (delay < 60_000) return setTimeout(callback, delay);
        const id = {};
        expiryTimers.set(id, callback);
        return id;
      }, id => { if (!expiryTimers.delete(id)) clearTimeout(id); },
    );
    return exports;
  }
  if (['app/(auth)/sign-in.tsx', 'app/(auth)/forgot-password.tsx', 'app/(auth)/reset-password.tsx'].includes(path)) {
    module['../../components/auth/useClearOnLeave'] = load('components/auth/useClearOnLeave.ts');
  }
  if (path.startsWith('app/(auth)/')) {
    module['../../lib/useUnobscuredWindowHeight'] = load('lib/useUnobscuredWindowHeight.ts');
    const { AuthDivider, AuthFrame, AuthNotice, AuthResourceLinks, AuthSampleAction, AuthTextButton, dismissNativeAuthKeyboard, narrowAuthField } = load('components/auth/AuthFrame.tsx');
    Object.assign(module['../../components/auth/AuthFrame'], {
      AuthDivider, AuthFrame: isolated('auth frame', AuthFrame), AuthNotice, AuthResourceLinks, AuthSampleAction, AuthTextButton, dismissNativeAuthKeyboard, narrowAuthField,
    });
  }
  if (path === 'app/(auth)/sign-in.tsx') {
    const { SignupEligibility } = load('components/auth/SignupEligibility.tsx', {
      ...module, './AuthFrame': module['../../components/auth/AuthFrame'],
    });
    module['../../components/auth/SignupEligibility'] = { SignupEligibility: isolated('eligibility', SignupEligibility) };
    const { AuthPasswordField } = load('components/auth/AuthPasswordField.tsx', {
      ...module, './AuthFrame': module['../../components/auth/AuthFrame'], './useClearOnLeave': module['../../components/auth/useClearOnLeave'],
    });
    module['../../components/auth/AuthPasswordField'] = { AuthPasswordField: isolated('password field', AuthPasswordField) };
  }
  if (['app/(auth)/sign-in.tsx', 'app/(auth)/auth/callback.tsx'].includes(path)) {
    const { RequestConfirmationLink } = load('components/auth/RequestConfirmationLink.tsx', {
      ...module, './AuthFrame': module['../../components/auth/AuthFrame'], '../ui': module['../../components/ui'],
      './useClearOnLeave': load('components/auth/useClearOnLeave.ts'),
    });
    module['../../components/auth/RequestConfirmationLink'] = { RequestConfirmationLink: isolated('confirmation request', RequestConfirmationLink) };
  }
  if (['app/(auth)/forgot-password.tsx', 'app/(auth)/reset-password.tsx', 'app/(auth)/auth/callback.tsx'].includes(path)) {
    module['../../components/auth/SignedInAccountHelp'] = load('components/auth/SignedInAccountHelp.tsx', {
      ...module, './AuthFrame': module['../../components/auth/AuthFrame'],
      '../../lib/appDestinations': load('lib/appDestinations.ts'),
    });
  }
  if (path === 'app/(auth)/auth/callback.tsx') {
    for (const name of ['lib/auth', 'lib/authFlow', 'components/ui', 'components/auth/AuthFrame', 'components/auth/SignedInAccountHelp',
      'components/auth/FinishSignIn', 'components/auth/VerificationExit', 'components/auth/RequestConfirmationLink', 'components/auth/useEmailCooldown']) {
      module[`../../../${name}`] = module[`../../${name}`];
    }
  }
  if (path === 'app/index.tsx') {
    for (const name of ['lib/auth', 'components/ui', 'components/auth/FinishSignIn', 'components/auth/VerificationExit']) {
      module[`../${name}`] = module[`../../${name}`];
    }
    module['../lib/supabase'] = { isSupabaseConfigured: configured };
    module['../lib/webAuthStartup'] = { canShowWelcomeWhileOpening: () => false };
    module['../components/BrandMark'] = { MinteaMark: empty };
    module['../components/SetupScreen'] = { SetupScreen: empty };
    module['../components/landing/LandingPage'] = { LandingPage: () => 'Welcome to Mintea' };
  }
  const sampleRoute = path === 'app/preview.native.tsx';
  const sampleComponent = 'components/sample/NativeSampleHousehold.tsx';
  if (path === 'components/landing/LandingPage.tsx' || path === sampleComponent || sampleRoute) {
    module['../../lib/useUnobscuredWindowHeight'] = load('lib/useUnobscuredWindowHeight.ts');
    const { AuthTextButton } = load('components/auth/AuthFrame.tsx');
    module['../auth/AuthFrame'] = { AuthTextButton };
    const card = load('components/sample/SampleBalanceCard.tsx', { ...module, '../landing/sampleGraph': graph });
    card.SampleBalanceCard = isolated('sample balance', card.SampleBalanceCard);
    module['../sample/SampleBalanceCard'] = card;
    module['./SampleBalanceCard'] = card;
  }
  if (path === sampleComponent || sampleRoute) {
    // React gives GoalProjection its own hook list. Visiting Budget first
    // must not make its progress bar width become the goal's date ref.
    const runtime = require('react/jsx-runtime');
    const withProjection = (render) => (type, ...args) => render(
      type?.name === 'GoalProjection' ? isolated('goal projection', type) : type, ...args);
    module['react/jsx-runtime'] = { ...runtime, jsx: withProjection(runtime.jsx), jsxs: withProjection(runtime.jsxs) };
    module['../../lib/sampleBudget'] = load('lib/sampleBudget.ts');
    module['../../lib/samplePreviewNavigation'] = load('lib/samplePreviewNavigation.ts', { './sample': sample });
    const billCalendar = load('components/BillCalendar.tsx', {
      ...module, './billCalendarView': billCalendarView, './ui': module['../ui'], '../lib/theme': module['../../lib/theme'],
    });
    module['./SampleBillCalendar'] = load('components/sample/SampleBillCalendar.tsx', {
      ...module, '../BillCalendar': billCalendar,
    });
    if (sampleRoute) {
      module['../components/sample/NativeSampleHousehold'] = load(sampleComponent);
      module['../components/ui'] = { Loading: () => 'Opening sample household' };
      module['../lib/auth'] = module['../../lib/auth'];
      module['../lib/supabase'] = { isSupabaseConfigured: configured };
    }
  }
  const exports = load(path);
  return {
    actions, tapTargets, fields, calls, links, classes, images, focus, animations, accessibilityEvents, scrolls, headingLabels, hiddenNotices, liveNotices,
    listeners, browserListeners, frames, expiryTimers, scrollContentKeys, headingStyles,
    moveSampleScroll(y) { onSampleScroll({ nativeEvent: { contentOffset: { y } } }); },
    setActivityRowBounds(label, y, height) { activityRowBounds.set(label, { y, height }); },
    resize(next) {
      Object.assign(viewport, next);
      for (const listener of listeners.get('change') ?? []) listener();
    },
    setKeyboardVisible(visible) {
      keyboardVisible = visible;
      if (!visible) for (const listener of listeners.get('keyboardDidHide') ?? []) listener();
    },
    flushFrames() {
      const callbacks = [...frames.values()];
      frames.clear();
      for (const callback of callbacks) callback();
    },
    unmount() { for (const cleanup of cleanups.values()) cleanup?.(); },
    receiveLink(next) { params = next; this.render(); return this.render(); },
    focusCurrentRoute() { routeFocused = true; routeBlur = onRouteFocus.map((effect) => effect()); },
    blurCurrentRoute() { routeFocused = false; routeBlur.splice(0).forEach((cleanup) => cleanup?.()); },
    setReduceMotion(reduced) { motionListener(reduced); },
    render() {
      cursor = 0;
      onRouteFocus.length = 0;
      actions.clear();
      tapTargets.length = 0;
      fields.clear();
      links.length = 0;
      classes.length = 0;
      images.length = 0;
      headingLabels.length = 0;
      headingStyles.length = 0;
      liveNotices.length = 0;
      hiddenNotices.length = 0;
      const Component = exports.LandingPage ?? exports.NativeSampleHousehold ?? exports.default;
      const markup = renderToStaticMarkup(createElement(Component, { configured, signedIn }));
      effects.splice(0).forEach((effect) => effect());
      return markup;
    },
  };
}

function assertAuthResources(screen, enabled = true) {
  for (const [label, href] of [['Help', '/help'], ['Privacy policy', '/privacy'], ['Delete account', '/delete-account']]) {
    const control = screen.actions.get(label);
    assert.equal(control.accessibilityRole, 'link');
    assert.equal(control.disabled, !enabled);
    assert.equal(screen.links.some((link) => link.href === href && link.asChild), enabled);
  }
}

const adultLabel = 'I’m at least 18 and a legal adult where I live.';
const usMarket = 'United States (50 states and D.C.)';
async function settleSignupCheck(screen) {
  screen.render();
  await Promise.resolve();
  const before = screen.render();
  if (screen.actions.has(usMarket)) {
    screen.actions.get(usMarket).onPress();
    screen.render();
    screen.actions.get(adultLabel).onPress();
    screen.render();
    await screen.actions.get('Continue with email').onPress();
    return screen.render();
  }
  return before;
}

test('native sample, welcome and sign-in controls have device-sized tap targets on a narrow phone', () => {
  for (const [platform, minimum] of [['ios', 44], ['android', 48]]) {
    const options = { platform, width: 320, height: 568, fontScale: 1.7 };
    const assertTarget = (screen, label) => {
      const target = screen.tapTargets.find(({ accessibilityLabel, children }) => {
        const name = accessibilityLabel ?? children?.props?.children;
        return typeof name === 'string' && (name === label || name.startsWith(`${label},`));
      });
      assert.ok(target?.className?.split(' ').includes(`${platform}:min-h-[${minimum}px]`), label);
      return target;
    };
    const welcome = view('components/landing/LandingPage.tsx', options);
    welcome.render();
    for (const label of ['Sign in', 'Help', 'Privacy policy']) assertTarget(welcome, label);

    const preview = view('components/sample/NativeSampleHousehold.tsx', options);
    preview.render();
    for (const label of ['Exit sample', 'Check signup status', 'Sign in', 'Categorize a purchase']) assertTarget(preview, label);
    assertTarget(preview, 'Mark a bill paid').onPress();
    preview.render();
    preview.actions.get('View calendar').onPress();
    preview.render();
    for (const label of ['Back to Sample household', 'Sign in', 'Check signup status', 'Previous month', 'Next month']) assertTarget(preview, label);

    const signIn = view('app/(auth)/sign-in.tsx', options);
    signIn.render();
    for (const label of ['Home', 'Show password', 'Forgot your password?', 'Help', 'Privacy policy', 'Connect terms']) assertTarget(signIn, label);
    const sample = assertTarget(signIn, 'Explore a sample household');
    assert.equal(sample.accessibilityHint, 'Try Mintea with fictional data.');
    assert.equal(signIn.tapTargets.filter(target => target.accessibilityLabel === sample.accessibilityLabel).length, 1);
    assert.ok(signIn.links.some(({ href, asChild }) => href === '/terms' && asChild));
  }
});

test('Expo Router selects the native sample route on iOS and Android and the current route on web', () => {
  const { getRoutes } = require('expo-router/build/getRoutesCore');
  const keys = ['./_layout.tsx', './preview.tsx', './preview.native.tsx'];
  const context = Object.assign(() => ({ default: empty }), { keys: () => keys });
  for (const platform of ['ios', 'android', 'web']) {
    const routes = getRoutes(context, { platform, ignoreEntryPoints: true, skipGenerated: true });
    assert.equal(routes.children.find(({ route }) => route === 'preview').contextKey,
      platform === 'web' ? './preview.tsx' : './preview.native.tsx');
  }
});

test('native welcome offers a sample, existing account sign-in and a separate signup status', () => {
  for (const platform of ['ios', 'android']) {
    const phone = view('components/landing/LandingPage.tsx', { platform, width: 320, height: 568, fontScale: 1.7 });
    const welcome = phone.render();
    assert.match(welcome, /^Sign in.*Explore a sample household.*fictional data.*No sign-in needed.*New accounts are paused.*Check signup status.*Delete account/s);
    assert.equal(welcome.match(/Sign in/g)?.length, 1);
    phone.actions.get('Explore a sample household').onPress();
    phone.actions.get('Sign in').onPress();
    phone.actions.get('Check signup status').onPress();
    assert.deepEqual(phone.calls, [
      ['push', '/preview'], ['push', '/(auth)/sign-in'],
      ['push', { pathname: '/(auth)/sign-in', params: { mode: 'sign-up' } }],
    ]);
    phone.actions.get('Delete account').onPress();
    assert.deepEqual(phone.calls.at(-1), ['push', '/delete-account']);
    assert.equal(phone.images[0].resizeMode, 'cover');
    assert.equal(phone.images[0].accessible, false);
    assert.match(phone.render(), /Check signup status.*Sample net worth/);
  }

  const standard = view('components/landing/LandingPage.tsx');
  assert.match(standard.render(), /Your money,\s*in a minute\./);
  const portrait = standard.render();
  assert.match(portrait, /^Sign in.*Sample net worth\$76,502\.68\+\$9,392\.27 since Dec 20, 2025.*Explore a sample household/s);
  assert.equal(portrait.match(/Sign in/g)?.length, 1);
  const pixels = view('components/landing/LandingPage.tsx', {
    platform: 'android', width: 469, height: 1044, insets: { top: 51, bottom: 56 },
  });
  assert.match(pixels.render(), /Sample net worth.*5 accounts · Jun 20, 2026.*Explore a sample household/);

  const landscape = view('components/landing/LandingPage.tsx', { width: 844, height: 390, insets: { left: 42, right: 42 } });
  assert.equal(landscape.render().match(/Sign in/g)?.length, 1);
  assert.equal(landscape.classes.includes('flex-row items-center gap-7'), true);
});

test('the balance card releases on a cancelled touch and stops feedback when Reduce Motion changes', async () => {
  for (const platform of ['ios', 'android']) {
    const screen = view('components/landing/LandingPage.tsx', { platform });
    const balance = () => {
      screen.render();
      return screen.tapTargets.find(target => target.accessibilityLabel?.startsWith('Sample net worth,'));
    };
    balance().onPressIn();
    assert.deepEqual(screen.animations, [], 'wait for the OS setting before animating');
    screen.setReduceMotion(false);
    await Promise.resolve();
    const card = balance();
    card.onPressIn();
    card.onPressOut();
    assert.deepEqual(screen.animations, [['start', 0.98], ['stop', 0.98], ['start', 1]]);
    assert.deepEqual(screen.calls, []);
    screen.setReduceMotion(true);
    const still = balance();
    still.onPressIn();
    still.onPressOut();
    assert.deepEqual(screen.animations.slice(3), [['stop', 1]]);
    still.onPress();
    assert.deepEqual(screen.calls, [['push', { pathname: '/preview', params: { section: 'accounts' } }]]);
    screen.unmount();
  }
});

test('native welcome remeasures text on live font changes and keeps the sign-in and sample routes', () => {
  for (const platform of ['ios', 'android']) {
    const phone = view('components/landing/LandingPage.tsx', { platform });
    let previousKey;
    for (const fontScale of [1, 2, 2.4, 1, 0.9]) {
      phone.resize({ fontScale });
      const welcome = phone.render();
      const key = phone.scrollContentKeys.at(-1);
      assert.notEqual(key, previousKey, 'discard measurements even within the same layout');
      previousKey = key;
      assert.match(welcome, /Check your spending, see upcoming bills and plan the day before your tea cools\./);
      assert.match(welcome, fontScale > 1
        ? /Explore a sample household.*Sample net worth/s
        : /Sample net worth.*Explore a sample household/s);
      phone.actions.get('Sign in').onPress();
      phone.actions.get('Explore a sample household').onPress();
      assert.deepEqual(phone.calls.slice(-2), [['push', '/(auth)/sign-in'], ['push', '/preview']]);
    }
    phone.resize({ width: 375 });
    phone.render();
    assert.equal(phone.scrollContentKeys.at(-1), previousKey, 'rotation or resize keeps the subtree mounted');
  }
});

test('Android 14+ keeps the welcome heading readable when the system scales body text more than titles', () => {
  for (const platformVersion of [34, 36]) {
    const phone = view('components/landing/LandingPage.tsx', { platform: 'android', platformVersion });
    phone.render();
    const regular = phone.headingStyles[0];
    phone.resize({ fontScale: 2 });
    assert.match(phone.render(), /^Sign in.*Explore a sample household.*Sample net worth/s);
    const large = phone.headingStyles[0];
    assert.equal(large.fontSize, regular.fontSize);
    assert.equal(large.letterSpacing * 2, regular.letterSpacing);
    phone.resize({ width: 320 });
    phone.render();
    assert.ok(phone.headingStyles[0].fontSize < large.fontSize, 'a narrower screen still gets a smaller heading');
  }
  for (const platform of ['ios', 'android']) {
    const phone = view('components/landing/LandingPage.tsx', { platform, platformVersion: 33, width: 320 });
    phone.render();
    const regular = phone.headingStyles[0];
    phone.resize({ fontScale: 2 });
    phone.render();
    assert.ok(phone.headingStyles[0].fontSize < regular.fontSize, 'fit the heading when scaling is linear');
  }
});

test('offline releases keep the native chart and sample without personal account actions', () => {
  for (const platform of ['ios', 'android']) {
    const demo = view('components/landing/LandingPage.tsx', { configured: false, platform });
    const welcome = demo.render();
    assert.match(welcome, /Interactive demo.*Sample net worth.*fictional data.*Personal accounts are unavailable/s);
    assert.doesNotMatch(welcome, /Sign in|Check signup status|New accounts are paused/);
    demo.actions.get('Explore a sample household').onPress();
    demo.actions.get('Help').onPress();
    demo.actions.get('Privacy policy').onPress();
    demo.actions.get('Connect terms').onPress();
    assert.deepEqual(demo.calls, [['push', '/preview'], ['push', '/help'], ['push', '/privacy'], ['push', '/terms']]);
  }
});

test('tapping the sample net worth chart opens the same dates and preserves a changed range on return', () => {
  for (const platform of ['ios', 'android']) {
    const opts = { platform, configured: false };
    const welcome = view('components/landing/LandingPage.tsx', opts);
    welcome.render();
    const balance = (screen) => [...screen.actions].find(([name]) => name?.startsWith('Sample net worth,'));
    const [label, link] = balance(welcome);
    assert.equal(link.accessibilityRole, 'button');
    assert.match(label, /\$76,502\.68.*June 20, 2026.*\+\$9,392\.27 since December 20, 2025.*5 accounts/);
    link.onPress();
    assert.deepEqual(welcome.calls, [['push', { pathname: '/preview', params: { section: 'accounts' } }]]);
    const screen = view('components/sample/NativeSampleHousehold.tsx', { ...opts, params: welcome.calls[0][1].params });
    assert.match(screen.render(), /Account balances/);
    const six = screen.actions.get('Trend');
    assert.equal(six.preset, '6M');
    assert.equal(six.data[0].date, '2025-12-20');
    assert.equal(six.data.at(-1).netCents - six.data[0].netCents, 939227);
    screen.actions.get('Back to Sample household').onPress();
    screen.render();
    assert.equal(balance(screen)[0], label);
    balance(screen)[1].onPress();
    screen.render();
    screen.actions.get('Trend').onPreset('1Y');
    screen.render();
    screen.actions.get('Back to Sample household').onPress();
    assert.match(screen.render(), /\+\$19,102\.06 since Jun 20, 2025/);
    balance(screen)[1].onPress();
    screen.render();
    assert.equal(screen.actions.get('Trend').preset, '1Y');
  }
});

test('the shared landing plot keeps every daily balance and both extrema from the detailed demo', () => {
  const history = sample.sampleHistory();
  for (const preset of ['1M', '6M', '1Y', 'ALL']) {
    const { start } = dates.resolveRange(preset, { todayIso: sample.sampleDate, earliest: sample.sampleStart });
    const detail = buildFinancialChartSeries(history.filter(({ date }) => date >= start), 'netWorth', 'daily');
    const result = graph.sampleGraph(history, start);
    assert.deepEqual(result.points.map(({ date, cents }) => ({ date, valueCents: cents })), detail);
    assert.equal(result.points.find(({ y }) => y === 116).cents, Math.min(...detail.map(({ valueCents }) => valueCents)));
    assert.equal(result.points.find(({ y }) => y === 14).cents, Math.max(...detail.map(({ valueCents }) => valueCents)));
    assert.equal(result.firstDate, start);
    assert.equal(result.lastDate, sample.sampleDate);
    assert.equal(result.last, sample.sampleSummary.netCents);
    assert.equal(result.delta, result.last - history.find((point) => point.date === start).netCents);
    assert.ok(result.path.startsWith('M0,'));
    assert.ok(result.path.endsWith(`360,${+result.y.toFixed(3)}`));
  }
});

test('the shared landing plot leaves a calendar gap for a missing balance', () => {
  const points = graph.sampleGraph([
    { date: '2026-06-01', netCents: 20000 },
    { date: '2026-06-02', netCents: 15000 },
    { date: '2026-06-03', netCents: null },
    { date: '2026-06-04', netCents: 30000 },
  ], '2026-06-01').points;
  assert.deepEqual(points.map(({ date, x }) => [date, x]), [
    ['2026-06-01', 0], ['2026-06-02', 120], ['2026-06-04', 360],
  ]);
});

test('categorizing a native sample purchase updates the local budget and can be reset', () => {
  const screen = view('components/sample/NativeSampleHousehold.tsx');
  const welcome = screen.render();
  assert.match(welcome, /Fictional data.*Try a change.*Categorize a purchase/);
  const review = [...screen.actions].find(([label]) => label?.startsWith('Categorize a purchase,'))[1];
  review.onPress();
  assert.match(screen.render(), /Review a transaction.*Cove Market/);
  const groceries = [...screen.actions].find(([label]) => label.startsWith('Groceries, after applying, '));
  assert.match(groceries[0], /\$429\.58 of \$550\.00/);
  groceries[1].onPress();
  assert.match(screen.render(), /Cove Market categorized as Groceries/);
  assert.notEqual(sample.sampleRows()[0].category, 'Groceries');
  screen.actions.get('Reset sample').onPress();
  assert.match(screen.render(), /Sample restored.*Categorize a purchase/);
});

test('native sample keeps existing sign-in and signup status routes separate', () => {
  const authored = view('components/sample/NativeSampleHousehold.tsx', { params: { from: 'sign-in' }, canGoBack: true });
  authored.render();
  authored.actions.get('Back to sign in').onPress();
  authored.actions.get('Check signup status').onPress();
  assert.deepEqual(authored.calls, [['back'], ['dismissTo', { pathname: '/(auth)/sign-in', params: { mode: 'sign-up' } }]]);

  const signup = view('components/sample/NativeSampleHousehold.tsx', { params: { from: 'sign-up' }, canGoBack: true });
  signup.render();
  signup.actions.get('Back to signup screen').onPress();
  signup.actions.get('Sign in').onPress();
  assert.deepEqual(signup.calls, [['back'], ['dismissTo', { pathname: '/(auth)/sign-in', params: { mode: 'sign-in' } }]]);

  const homeDemo = view('components/sample/NativeSampleHousehold.tsx', { canGoBack: true });
  homeDemo.render();
  homeDemo.actions.get('Sign in').onPress();
  homeDemo.actions.get('Check signup status').onPress();
  assert.deepEqual(homeDemo.calls, [
    ['dismissTo', { pathname: '/(auth)/sign-in', params: { mode: 'sign-in' } }],
    ['dismissTo', { pathname: '/(auth)/sign-in', params: { mode: 'sign-up' } }],
  ]);
});

test('held native sample offers signup status while the unconfigured sample offers no account actions', async () => {
  for (const platform of ['ios', 'android']) {
    const home = view('components/landing/LandingPage.tsx', { platform });
    home.render();
    home.actions.get('Explore a sample household').onPress();
    assert.deepEqual(home.calls, [['push', '/preview']]);

    const preview = view('components/sample/NativeSampleHousehold.tsx', { platform, canGoBack: true });
    assert.match(preview.render(), /Sign in.*Check signup status/);
    assert.doesNotMatch(preview.render(), /Start free|Create account/);
    preview.actions.get('Check signup status').onPress();
    assert.deepEqual(preview.calls, [['dismissTo', { pathname: '/(auth)/sign-in', params: { mode: 'sign-up' } }]]);

    const status = view('app/(auth)/sign-in.tsx', {
      platform, params: preview.calls[0][1].params, readRegistration: async () => false,
    });
    await settleSignupCheck(status);
    assert.match(status.render(), /New accounts are paused/);
    assert.equal(status.fields.size, 0);
    assert.ok(status.actions.has('Sign in'));
    status.actions.get('Explore a sample household').onPress();

    const returnPreview = view('components/sample/NativeSampleHousehold.tsx', {
      platform, params: status.calls.at(-1)[1].params, canGoBack: true,
    });
    assert.match(returnPreview.render(), /Back to signup screen.*Sign in/);
    assert.equal(returnPreview.actions.has('Check signup status'), false);
    returnPreview.actions.get('Back to signup screen').onPress();
    assert.deepEqual(returnPreview.calls, [['back']]);

    const offline = view('components/sample/NativeSampleHousehold.tsx', { configured: false, platform });
    assert.doesNotMatch(offline.render(), /Check signup status|Start free|Sign in|Open app/);
    offline.actions.get('Exit sample').onPress();
    assert.deepEqual(offline.calls, [['replace', '/']]);
  }
});

test('native sample detours preserve the guarded sign-in and signup destination without copying form data', async () => {
  for (const [mode, nextMode, planned] of [
    ['sign-in', 'sign-in', 'bills'], ['sign-up', 'sign-up', 'reports'],
    ['sign-in', 'sign-up', 'budget'], ['sign-up', 'sign-in', 'settings'],
    ['sign-in', 'sign-in', null], ['sign-up', 'sign-up', null],
  ]) {
    const task = authFlow.createAuthTask();
    if (planned) task.receiveNative(`mintea://${planned}`, true);
    const submits = [];
    const auth = {
      authTask: task,
      signIn: async () => { submits.push(task.peek()); },
      signUp: async () => {
        submits.push(task.peekForExternalFlow());
        return { status: 'confirmation-required' };
      },
    };
    async function fillForm(currentMode) {
      const screen = view('app/(auth)/sign-in.tsx', { params: { mode: currentMode }, auth });
      await settleSignupCheck(screen);
      screen.fields.get('Email address').onChangeText('first@example.test');
      screen.fields.get(currentMode === 'sign-up' ? 'Create password' : 'Password').onChangeText('fixture-password');
      screen.render();
      return screen;
    }
    const screen = await fillForm(mode);
    screen.actions.get('Explore a sample household').onPress();
    assert.deepEqual(screen.calls, [['push', { pathname: '/preview', params: { from: mode } }]]);
    const preview = view('components/sample/NativeSampleHousehold.tsx', { params: screen.calls[0][1].params, canGoBack: true });
    assert.doesNotMatch(preview.render(), /first@example\.test|fixture-password/);
    if (mode === nextMode) {
      preview.actions.get(mode === 'sign-up' ? 'Back to signup screen' : 'Back to sign in').onPress();
      assert.deepEqual(preview.calls, [['back']]);
    } else {
      preview.actions.get(nextMode === 'sign-up' ? 'Check signup status' : 'Sign in').onPress();
      assert.deepEqual(preview.calls, [['dismissTo', { pathname: '/(auth)/sign-in', params: { mode: nextMode } }]]);
    }
    const returned = await fillForm(nextMode);
    await returned.actions.get(nextMode === 'sign-up' ? 'Create account' : 'Sign in').onPress();
    assert.deepEqual(submits, [planned === null ? null : `/${planned}`]);
    task.setUser('reader');
    assert.equal(authFlow.signedInDestination(null, task.take('reader')), `/(tabs)/${planned ?? 'dashboard'}`);
  }
});

test('native sample detail panels keep sign-in and signup available outside a draft', () => {
  for (const platform of ['ios', 'android']) for (const from of [undefined, 'sign-in', 'sign-up']) {
    const demo = view('components/sample/NativeSampleHousehold.tsx', {
      platform, width: 320, height: 568, fontScale: 2,
      params: { section: 'report', basket: '1', monthly: '80000', from }, canGoBack: true,
    });
    assert.match(demo.render(), /Sign in.*Check signup status.*June cash flow/);
    demo.actions.get('Sign in').onPress();
    demo.actions.get('Check signup status').onPress();
    assert.deepEqual(demo.calls, ['sign-in', 'sign-up'].map((mode) => from === mode
      ? ['back'] : ['dismissTo', { pathname: '/(auth)/sign-in', params: { mode } }]));
  }

  const demo = view('components/sample/NativeSampleHousehold.tsx', {
    params: { section: 'budget', basket: '1', monthly: '80000', from: 'sign-up' }, canGoBack: true,
  });
  assert.match(demo.render(), /Sign in.*Check signup status.*June budget/);
  [...demo.actions].find(([label]) => label.startsWith('Groceries,'))[1].onPress();
  assert.doesNotMatch(demo.render(), /Check signup status|Sign in/);
  demo.fields.get('Groceries limit (USD)').onChangeText('888');
  assert.doesNotMatch(demo.render(), /Check signup status|Sign in/);
  demo.actions.get('Cancel').onPress();
  demo.render();
  [...demo.actions].find(([label]) => label.startsWith('Groceries,'))[1].onPress();
  demo.render();
  assert.equal(demo.fields.get('Groceries limit (USD)').value, '550.00');
  demo.actions.get('Cancel').onPress();
  demo.render();
  demo.actions.get('Check signup status').onPress();
  assert.deepEqual(demo.calls, [['back']]);

  const authenticated = view('components/sample/NativeSampleHousehold.tsx', {
    params: { section: 'goal' }, signedIn: true, canGoBack: true,
  });
  authenticated.render();
  authenticated.actions.get('Open app').onPress();
  assert.deepEqual(authenticated.calls, [['back']]);

  const cold = view('components/sample/NativeSampleHousehold.tsx', { signedIn: true });
  cold.render();
  cold.actions.get('Open app').onPress();
  assert.deepEqual(cold.calls, [['replace', '/']]);
});

test('native demos can be used and exited while a saved sign-in is restoring', () => {
  for (const platform of ['ios', 'android']) {
    const auth = { isLoading: true };
    const demo = view('app/preview.native.tsx', { platform, auth });
    assert.match(demo.render(), /Exit sample.*Sample household/);
    assert.equal(demo.actions.has('Sign in'), false);
    assert.equal(demo.actions.has('Check signup status'), false);
    assert.equal(demo.actions.has('Open app'), false);
    demo.actions.get('Exit sample').onPress();
    assert.deepEqual(demo.calls, [['replace', '/']]);

    auth.isLoading = false;
    auth.signInRestore = { canForget: true };
    assert.doesNotMatch(demo.render(), /Sign in|Check signup status|Open app/);
    auth.signInRestore = null;
    assert.match(demo.render(), /Sign in.*Check signup status/);
    auth.isRecoveringPassword = true;
    demo.render();
    assert.deepEqual(demo.calls.at(-1), ['redirect', '/(auth)/reset-password']);
  }
});

test('invitation, failed-auth and web forms retain their existing navigation', () => {
  for (const options of [
    { params: { invite: 'a'.repeat(64) } },
    { auth: { linkError: 'Confirmation expired' } },
    { platform: 'web' },
  ]) {
    const screen = view('app/(auth)/sign-in.tsx', options);
    screen.render();
    assert.equal(screen.actions.has('Explore a sample household'), false);
    assertAuthResources(screen);
    if (options.platform === 'web') {
      assert.deepEqual(screen.links.find(({ href }) => href === '/'), { href: '/', dismissTo: true, asChild: true });
    } else {
      assert.equal(screen.actions.has('Home'), false);
    }
  }
});

test('native sign-in and signup offer an accessible link back to welcome', () => {
  for (const platform of ['ios', 'android']) {
    for (const mode of ['sign-in', 'sign-up']) {
      const screen = view('app/(auth)/sign-in.tsx', { params: { mode }, platform });
      assert.match(screen.render(), /Home.*(?:Sign in to Mintea|Checking signup availability)/);
      const heading = screen.classes.find((value) => value?.includes('font-display web:font-bold tracking-tight'));
      assert.match(heading, /text-\[(28|32)px\]/);
      if (platform === 'android') assert.doesNotMatch(heading, /leading-/, 'leave room for Manrope descenders at every system text size');
      else assert.match(heading, /leading-/);
      assert.deepEqual(screen.links.find(({ href }) => href === '/'), { href: '/', dismissTo: true, asChild: true });
      const home = screen.actions.get('Home');
      assert.equal(home.accessibilityRole, 'link');
      assert.equal(home.accessibilityState.disabled, false);
    }
  }
});

test('narrow web signup shows the exact recipient and keeps available actions ahead of the resend cooldown', async () => {
  const cooldown = {
    seconds: 0, canResend: () => cooldown.seconds === 0,
    start: () => { cooldown.seconds = 60; }, clear: () => { cooldown.seconds = 0; },
  };
  const screen = view('app/(auth)/sign-in.tsx', {
    platform: 'web', width: 320, height: 568, fontScale: 2, emailCooldown: cooldown,
    params: { mode: 'sign-up' }, auth: { signUp: async () => ({ status: 'confirmation-required' }) },
  });
  await settleSignupCheck(screen);
  screen.fields.get('Email address').onChangeText('new-reader+fixture@example.test');
  screen.fields.get('Create password').onChangeText('fixture-password');
  screen.render();
  await screen.actions.get('Create account').onPress();
  const inbox = screen.render();
  assert.match(inbox, /Check your inbox.*Email addressnew-reader\+fixture@<wbr\/>example\.test.*If you receive a confirmation email, open the newest link in this browser/);
  assert.match(inbox, /Back to sign in.*Change email.*Resend in 60s.*Already confirmed\? Sign in with this email.*On another browser or device, request and open a fresh link there/);
  assert.equal(screen.actions.get('Resend in 60s').disabled, true);
  assert.equal(screen.actions.get('Back to sign in').disabled, false);
  assert.ok(screen.classes.some((name) => name?.includes('text-[calc(16px_+_0.75rem)]')));
  assert.ok(screen.classes.some((name) => name?.includes('text-base') && name.includes('overflow-wrap:anywhere')));
  assert.deepEqual(screen.links.find(({ href }) => href === '/'), { href: '/', dismissTo: true, asChild: true });
});

test('native Home returns to welcome after sign-in opened for a protected link', () => {
  for (const platform of ['ios', 'android']) {
    const authTask = authFlow.createAuthTask();
    authTask.receiveNative('mintea://bills', true);
    const options = { platform, auth: { authTask } };
    const welcome = view('app/index.tsx', options);
    welcome.render();
    assert.deepEqual(welcome.calls, [['redirect', { pathname: '/(auth)/sign-in' }]]);
    const signIn = view('app/(auth)/sign-in.tsx', options);
    signIn.render();
    assert.equal(authTask.peek(), '/bills');
    assert.ok(signIn.links.some(({ href, dismissTo }) => href === '/' && dismissTo));
    signIn.actions.get('Home').onPress?.();
    assert.match(welcome.render(), /Welcome to Mintea/);
    assert.deepEqual(welcome.calls, [['redirect', { pathname: '/(auth)/sign-in' }]]);
    assert.equal(authTask.peek(), null);
  }
});

test('sign-in scopes local sign-out notices and iOS reads the notice with the heading', () => {
  for (const status of ['switch-account', 'signed-out']) {
    for (const platform of ['ios', 'android', 'web']) {
      const notice = platform === 'web' ? 'You’re signed out of Mintea in this browser.' : 'You’re signed out of Mintea on this device.';
      const screen = view('app/(auth)/sign-in.tsx', { params: { status }, platform });
      const markup = screen.render();
      assert.equal(markup.split(notice).length - 1, 1);
      assert.deepEqual(screen.headingLabels, [platform === 'ios' ? `Sign in to Mintea. ${notice}` : 'Sign in to Mintea']);
      assert.deepEqual(screen.hiddenNotices, platform === 'ios' ? [notice] : []);
      if (platform === 'ios') {
        screen.focusCurrentRoute();
        assert.deepEqual(screen.accessibilityEvents, [['focus', `Sign in to Mintea. ${notice}`]]);
      }
    }
  }
});

test('short switch screens compact the same visible sign-in form and keep recovery accessible', () => {
  for (const fontScale of [1, 2]) {
    const screen = view('app/(auth)/sign-in.tsx', {
      params: { status: 'switch-account' }, platform: 'web', width: 320, height: 530, fontScale,
    });
    const markup = screen.render();
    assert.equal(screen.listeners.size, 0);
    assert.ok(screen.classes.includes('mt-3 gap-2.5'));
    assert.match(markup, /You’re signed out of Mintea in this browser\..*Choose a Google account.*or use email/s);
    assert.doesNotMatch(markup, /Use a different Google account or enter another email\./);
    assert.deepEqual([...screen.fields.keys()], ['Email address', 'Password']);
    for (const label of ['Sign in', 'Forgot your password?', 'Resend confirmation', 'Check signup availability']) {
      assert.equal(screen.actions.get(label)?.disabled, false, label);
    }
    assertAuthResources(screen);
    screen.fields.get('Email address').onChangeText('another@example.test');
    screen.render();
    assert.equal(screen.fields.get('Email address').value, 'another@example.test');
  }

  const tall = view('app/(auth)/sign-in.tsx', { params: { status: 'switch-account' }, platform: 'web', width: 320, height: 844 });
  assert.match(tall.render(), /Use a different Google account or enter another email\./);
  assert.ok(!tall.classes.includes('mt-3 gap-2.5'));
  const family = view('app/(auth)/sign-in.tsx', {
    params: { resume: 'family-switch' }, platform: 'web', width: 320, height: 530,
  });
  assert.match(family.render(), /Use the email address your family invitation was sent to\..*paste the invitation again after signing in/s);
});

test('ordinary phone sign-in keeps email first and surfaces configured Google before account help', () => {
  for (const [width, height, fontScale] of [[320, 568, 1], [390, 844, 1], [320, 568, 2], [390, 844, 2]]) {
    const screen = view('app/(auth)/sign-in.tsx', { platform: 'web', width, height, fontScale });
    screen.render();
    assert.ok(screen.classes.includes('mt-[12px] gap-[10px]'));
    assert.deepEqual([...screen.fields.keys()], ['Email address', 'Password']);
    const order = [...screen.actions.keys()];
    assert.deepEqual(order.slice(0, 7), [
      'Home', 'Show password', 'Sign in', 'Continue with Google',
      'Forgot your password?', 'Resend confirmation', 'Check signup availability',
    ]);
    for (const label of ['Forgot your password?', 'Resend confirmation']) {
      const target = screen.tapTargets.find(({ children }) => children?.props?.children === label);
      assert.match(target.className, /min-h-11.*web:basis-\[8rem\] web:grow web:shrink/);
    }
    assertAuthResources(screen);
    screen.fields.get('Email address').onChangeText('reader@example.test');
    screen.resize({ height: 300 });
    screen.render();
    assert.deepEqual([...screen.actions.keys()], order);
    assert.equal(screen.fields.get('Email address').value, 'reader@example.test');
    screen.fields.get('Email address').onSubmitEditing();
    assert.equal(screen.focus.at(-1), 'Password');
  }

  const emailOnly = view('app/(auth)/sign-in.tsx', { platform: 'web', width: 320, height: 568, auth: { providers: [] } });
  emailOnly.render();
  assert.equal(emailOnly.actions.has('Continue with Google'), false);
  assert.ok(emailOnly.actions.has('Previously used Google?'));
  assert.ok(emailOnly.actions.has('Sign in'));

  for (const options of [{ platform: 'web', width: 1260 }, { platform: 'android', width: 320, height: 568 }]) {
    const screen = view('app/(auth)/sign-in.tsx', { ...options, auth: { providers: ['google'] } });
    screen.render();
    const order = [...screen.actions.keys()];
    const signup = 'Check signup availability';
    assert.ok(order.includes(signup) && order.indexOf(signup) < order.indexOf('Continue with Google'));
    assert.ok(!screen.classes.includes('mt-[12px] gap-[10px]'));
    assert.equal(screen.fields.get('Email address').className, '');
  }
});

test('narrow web signup keeps the email, password and review controls in order with large text and the keyboard open', async () => {
  const screen = view('app/(auth)/sign-in.tsx', { platform: 'web', width: 320, height: 568, fontScale: 2 });
  screen.render();
  screen.fields.get('Email address').onChangeText('reader@example.test');
  screen.actions.get('Check signup availability').onPress();
  await settleSignupCheck(screen);
  assert.deepEqual(screen.headingLabels, ['Create your account']);
  assert.ok(screen.classes.includes('mt-[12px] gap-[10px]'));
  assert.ok(screen.classes.some((value) => value?.includes('text-[calc(16px_+_0.75rem)] leading-[1.1]')));
  assert.ok(screen.classes.includes('flex-row flex-wrap items-center justify-between gap-[8px]'));
  assert.deepEqual([...screen.fields.keys()], ['Email address', 'Create password']);
  for (const name of ['Email address', 'Create password']) {
    assert.match(screen.fields.get(name).className, /web:\[&_input\]:!min-h-\[48px\].*web:\[&_input\]:!py-\[4px\]/);
  }
  const home = screen.tapTargets.find(({ accessibilityLabel }) => accessibilityLabel === 'Home');
  const reveal = screen.tapTargets.find(({ accessibilityLabel }) => accessibilityLabel === 'Show create password');
  assert.match(home.className, /min-h-\[44px\] min-w-\[44px\]/);
  assert.match(reveal.className, /min-h-\[48px\] min-w-\[48px\]/);
  const order = [...screen.actions.keys()];
  assert.deepEqual(order.slice(0, 5), ['Home', 'Show create password', 'Create account', 'Sign in', 'Review eligibility']);
  assertAuthResources(screen);
  screen.resize({ height: 300 });
  screen.render();
  assert.deepEqual([...screen.actions.keys()], order);
  assert.equal(screen.fields.get('Email address').value, 'reader@example.test');
  screen.fields.get('Email address').onSubmitEditing();
  assert.equal(screen.focus.at(-1), 'Create password');
  screen.actions.get('Sign in').onPress();
  screen.render();
  assert.deepEqual(screen.headingLabels, ['Sign in to Mintea']);
  assert.equal(screen.fields.get('Email address').value, 'reader@example.test');
});

test('Android switch keeps its layout when the keyboard opens and reacts to rotation and split-screen', () => {
  const dismissals = [];
  const screen = view('app/(auth)/sign-in.tsx', {
    params: { status: 'switch-account' }, platform: 'android', deferFrames: true,
    dismissKeyboard: () => dismissals.push('dismiss'),
    auth: { resumeInvite: empty, setPasswordResetDraft: empty },
  });
  const fullLayout = 'w-full max-w-[410px] grow self-center justify-center py-8';
  const shortLayout = 'w-full max-w-[410px] grow self-center pt-5 pb-4';
  screen.render();
  screen.flushFrames();
  assert.equal(screen.listeners.get('change').size, 1);
  screen.fields.get('Email address').onChangeText('another@example.test');

  // Android may notify the resize before the keyboard shows.
  screen.resize({ height: 490 });
  assert.match(screen.render(), /Enter the email and password for the other account/);
  screen.setKeyboardVisible(true);
  screen.flushFrames();
  assert.match(screen.render(), /Enter the email and password for the other account/);
  assert.ok(screen.classes.includes(fullLayout));
  assert.equal(screen.fields.get('Email address').value, 'another@example.test');

  screen.resize({ width: 844, height: 220 });
  screen.flushFrames();
  screen.render();
  assert.ok(screen.classes.includes(shortLayout));
  assert.equal(screen.fields.get('Email address').value, 'another@example.test');
  screen.resize({ width: 390, height: 490 });
  screen.flushFrames();
  screen.render();
  assert.ok(screen.classes.includes('mt-3 gap-2.5'));
  screen.setKeyboardVisible(false);
  screen.resize({ height: 844 });
  screen.flushFrames();
  screen.render();
  assert.ok(screen.classes.includes(fullLayout));

  // An actual short window still gets the compact form, including with a
  // hardware keyboard, which does not report the soft keyboard as visible.
  screen.resize({ height: 530 });
  screen.flushFrames();
  assert.doesNotMatch(screen.render(), /Enter the email and password for the other account/);
  assert.ok(screen.classes.includes('mt-3 gap-2.5'));
  assert.equal(screen.fields.get('Email address').value, 'another@example.test');

  screen.resize({ height: 300 });
  screen.setKeyboardVisible(true);
  screen.actions.get('Forgot your password?').onPress();
  assert.deepEqual(dismissals, ['dismiss']);
  assert.deepEqual(screen.calls, [['push', { pathname: '/(auth)/forgot-password', params: { status: 'switch-account' } }]]);
  assert.equal(screen.frames.size, 1);
  screen.unmount();
  assert.equal(screen.frames.size, 0);
  assert.equal(screen.listeners.get('change').size, 0);
  assert.equal(screen.listeners.get('keyboardDidHide').size, 0);
});

test('Android password help keeps its heading and form spacing with the soft keyboard open', () => {
  const screen = view('app/(auth)/forgot-password.tsx', {
    platform: 'android', deferFrames: true, auth: { passwordResetDraft: '' },
  });
  screen.render();
  screen.flushFrames();
  screen.resize({ height: 450 });
  screen.setKeyboardVisible(true);
  screen.flushFrames();
  screen.render();
  assert.deepEqual(screen.headingLabels, ['Reset your password']);
  assert.ok(screen.classes.includes('w-full max-w-[410px] grow self-center justify-center py-8'));
  assert.ok(!screen.actions.get('Back to sign in').disabled);
});

test('iOS clears a retained email and password when the sign-in route receives an account switch', () => {
  const screen = view('app/(auth)/sign-in.tsx', { platform: 'ios' });
  screen.render();
  screen.fields.get('Email address').onChangeText('previous@example.test');
  screen.fields.get('Password').onChangeText('fixture-password');
  screen.render();
  assert.equal(screen.fields.get('Email address').value, 'previous@example.test');
  screen.receiveLink({ status: 'switch-account' });
  assert.equal(screen.fields.get('Email address').value, '');
  assert.equal(screen.fields.get('Password').value, '');
  assert.deepEqual(screen.headingLabels, ['Sign in to Mintea. You’re signed out of Mintea on this device.']);
  screen.receiveLink({});
  assert.deepEqual(screen.headingLabels, ['Sign in to Mintea']);
  assert.deepEqual(screen.hiddenNotices, []);
});

test('local sign-out clears Mintea-entered credentials from a retained sign-in form on every platform', () => {
  for (const platform of ['web', 'ios', 'android']) {
    const screen = view('app/(auth)/sign-in.tsx', { platform });
    screen.render();
    screen.fields.get('Email address').onChangeText('previous@example.test');
    screen.fields.get('Password').onChangeText('fixture-password');
    screen.receiveLink({ status: 'signed-out' });
    assert.equal(screen.fields.get('Email address').value, '', platform);
    assert.equal(screen.fields.get('Password').value, '', platform);
  }
});

test('a web session arriving and signing out in another tab clears the retained sign-in form', () => {
  for (const observedLogin of [true, false]) {
    const auth = { session: null, sessionScope: {} };
    const screen = view('app/(auth)/sign-in.tsx', { platform: 'web', auth });
    screen.render();
    screen.fields.get('Email address').onChangeText('previous@example.test');
    screen.fields.get('Password').onChangeText('fixture-password');
    auth.session = { user: { id: 'other-reader' } };
    auth.sessionScope = {};
    if (observedLogin) screen.render();

    auth.session = null;
    auth.sessionScope = {};
    const markup = screen.receiveLink({});
    assert.match(markup, /Sign in to Mintea/);
    assert.equal(screen.fields.get('Email address').value, '');
    assert.equal(screen.fields.get('Password').value, '');
  }
});

test('sign-in dismisses the native keyboard only for the first valid submission', async () => {
  for (const platform of ['web', 'ios', 'android']) {
    const events = [];
    const pending = Promise.withResolvers();
    const screen = view('app/(auth)/sign-in.tsx', {
      platform, dismissKeyboard: () => events.push('dismiss'),
      auth: { signIn: () => { events.push('submit'); return pending.promise; } },
    });
    screen.render();
    await screen.actions.get('Sign in').onPress();
    assert.deepEqual(events, [], platform);
    screen.fields.get('Email address').onChangeText('reader@example.test');
    screen.fields.get('Password').onChangeText('fixture-password');
    screen.render();
    const submit = screen.actions.get('Sign in').onPress;
    const first = submit();
    await submit();
    assert.deepEqual(events, platform === 'web' ? ['submit'] : ['dismiss', 'submit'], platform);
    pending.resolve();
    await first;
  }
});

test('a response from before account switch cannot restore the earlier email confirmation or disable sign-in', async () => {
  for (const platform of ['web', 'ios', 'android']) {
    const original = Promise.withResolvers();
    const replacement = Promise.withResolvers();
    const attempts = [original, replacement];
    const screen = view('app/(auth)/sign-in.tsx', { platform, auth: { signIn: () => attempts.shift().promise } });
    function submit(email) {
      screen.render();
      screen.fields.get('Email address').onChangeText(email);
      screen.fields.get('Password').onChangeText('fixture-password');
      screen.render();
      return screen.actions.get('Sign in').onPress();
    }

    const pendingOriginal = submit('previous@example.test');
    screen.receiveLink({ status: 'switch-account' });
    assert.equal(screen.actions.get('Sign in').disabled, false, platform);
    const pendingReplacement = submit('next@example.test');
    original.reject(Object.assign(new AuthActionError('Confirm the previous address'), { needsConfirmation: true }));
    await pendingOriginal;
    assert.doesNotMatch(screen.render(), /previous@example.test|Confirm your email/, platform);
    assert.equal(screen.fields.get('Email address').value, 'next@example.test', platform);
    assert.equal(screen.fields.get('Email address').editable, false, platform);
    replacement.resolve();
    await pendingReplacement;
    screen.render();
    assert.equal(screen.fields.get('Email address').editable, true, platform);
  }
});

test('the account switch form releases provider and password actions after browser cancellation', async () => {
  const browser = Promise.withResolvers();
  const starts = [];
  const screen = view('app/(auth)/sign-in.tsx', {
    params: { status: 'switch-account' }, platform: 'ios',
    auth: {
      providers: ['google', 'apple'],
      signInWithProvider: (...args) => { starts.push(args); return browser.promise; },
    },
  });
  screen.render();
  const pending = screen.actions.get('Choose a Google account').onPress();
  screen.render();
  assert.equal(screen.actions.get('Sign in with Apple').disabled, true);
  assert.equal(screen.actions.get('Sign in').disabled, true);
  assert.deepEqual(screen.headingLabels, ['Sign in to Mintea']);
  browser.resolve();
  await pending;
  screen.render();
  assert.equal(screen.actions.get('Sign in with Apple').disabled, false);
  assert.equal(screen.actions.get('Sign in').disabled, false);
  assert.deepEqual(starts.map((args) => args.slice(0, 4)), [['google', null, true, undefined]]);
  assert.equal(starts[0][4]?.aborted, false);
});

test('a stalled Google or Apple launch can be canceled in the native form before the callback loads', async () => {
  for (const [platform, oldLabel] of [['ios', 'Sign in with Apple'], ['android', 'Continue with Google']]) {
    const first = Promise.withResolvers();
    const second = Promise.withResolvers();
    const requests = [first, second];
    const signals = [];
    const authTask = authFlow.createAuthTask();
    authTask.receiveNative('mintea://bills', true);
    const screen = view('app/(auth)/sign-in.tsx', { platform, auth: {
      authTask,
      providers: platform === 'ios' ? ['google', 'apple'] : ['google'],
      signInWithProvider: (_provider, _invite, _switching, _review, signal) => {
        signals.push(signal);
        return requests.shift().promise;
      },
    } });
    screen.render();
    screen.fields.get('Email address').onChangeText('reader@example.test');
    const stranded = screen.actions.get(oldLabel).onPress();
    screen.render();
    assert.equal(screen.actions.get('Sign in').disabled, true);
    const cancel = screen.actions.get('Cancel sign-in').onPress;
    cancel();
    assert.equal(signals[0].aborted, true);
    assert.match(screen.render(), /Sign-in canceled/);
    assert.equal(screen.fields.get('Email address').value, 'reader@example.test');
    assert.equal(screen.fields.get('Email address').editable, true);
    assert.equal(screen.actions.get('Sign in').disabled, false);
    assert.equal(authTask.peek(), '/bills');
    assert.deepEqual(screen.calls, []);

    const replacement = screen.actions.get('Continue with Google').onPress();
    cancel();
    assert.equal(signals[1].aborted, false);
    first.reject(new AuthActionError('Abandoned provider response'));
    await stranded;
    assert.doesNotMatch(screen.render(), /Abandoned provider response/);
    assert.equal(screen.actions.get('Sign in').disabled, true);
    second.resolve();
    await replacement;
    screen.render();
    assert.equal(screen.actions.get('Cancel sign-in'), undefined);
    assert.equal(screen.actions.get('Sign in').disabled, false);
  }
});

test('native provider sign-in aborts on route departure without interrupting a later choice', async () => {
  for (const platform of ['ios', 'android']) {
    const first = Promise.withResolvers();
    const second = Promise.withResolvers();
    const requests = [first, second];
    const signals = [];
    const screen = view('app/(auth)/sign-in.tsx', { platform, auth: {
      providers: ['google'],
      signInWithProvider: (_provider, _invite, _switching, _review, signal) => {
        signals.push(signal);
        return requests.shift().promise;
      },
    } });
    screen.render();
    screen.focusCurrentRoute();
    const leaving = screen.actions.get('Continue with Google').onPress();
    screen.render();
    assert.equal(signals[0].aborted, false);
    assert.equal(screen.actions.get('Sign in').disabled, true);

    screen.blurCurrentRoute();
    assert.equal(signals[0].aborted, true);
    screen.render();
    screen.focusCurrentRoute();
    const retrying = screen.actions.get('Continue with Google').onPress();
    assert.equal(signals[1].aborted, false);

    first.reject(new AuthActionError('Abandoned provider response'));
    await leaving;
    assert.doesNotMatch(screen.render(), /Abandoned provider response/);
    assert.equal(screen.actions.get('Sign in').disabled, true);
    second.resolve();
    await retrying;
    screen.render();
    assert.equal(screen.actions.get('Sign in').disabled, false);
  }
});

test('canceling a pending native provider return opens a signed-out welcome route', async () => {
  const provider = Promise.withResolvers();
  let signal;
  const authTask = authFlow.createAuthTask();
  authTask.rememberGuarded('/account/new');
  const auth = {
    authTask, providers: ['google'],
    signInWithProvider: (_provider, _invite, _switching, _review, current) => { signal = current; return provider.promise; },
  };
  const screen = view('app/(auth)/sign-in.tsx', { platform: 'android', auth });
  screen.render();
  const signingIn = screen.actions.get('Continue with Google').onPress();
  auth.isLoading = true;
  screen.render();
  screen.actions.get('Cancel sign-in').onPress();

  assert.equal(signal.aborted, true);
  assert.deepEqual(screen.calls, [['dismissTo', '/']]);
  assert.equal(authTask.peek(), null);
  auth.isLoading = false;
  provider.resolve();
  await signingIn;
  const home = view('app/index.tsx', { platform: 'android', auth });
  assert.match(home.render(), /Welcome to Mintea/);
  assert.deepEqual(home.calls, []);
});

test('web Cancel restores focus to Google and makes the email form available during a stalled launch', async () => {
  for (const familySwitch of [false, true]) {
    const first = Promise.withResolvers();
    const second = Promise.withResolvers();
    const replies = [first, second];
    const requests = [];
    let cancellations = 0;
    const invite = 'd'.repeat(64);
    const screen = view('app/(auth)/sign-in.tsx', {
      platform: 'web', width: 320, height: 530,
      params: familySwitch ? { resume: 'family-switch', status: 'switch-account' } : {},
      auth: {
        familySwitch: familySwitch ? { token: invite, pasted: true } : null,
        cancelWebSignIn: () => { cancellations++; },
        signInWithProvider: (provider, token, switching, review, signal) => {
          requests.push({ provider, token, switching, review, signal });
          return replies.shift().promise;
        },
      },
    });
    screen.render();
    const label = familySwitch ? 'Choose a Google account' : 'Continue with Google';
    screen.fields.get('Email address').onChangeText('reader@example.test');
    const old = screen.actions.get(label).onPress();
    assert.match(screen.render(), /Opening Google…/);
    assert.equal(screen.actions.get('Forgot your password?').disabled, true);
    const cancel = screen.actions.get('Cancel sign-in').onPress;
    cancel();
    assert.equal(requests[0].signal.aborted, true);
    assert.equal(cancellations, 1);
    assert.match(screen.render(), /Sign-in canceled/);
    assert.deepEqual(screen.focus, [label]);
    assert.equal(screen.actions.get('Cancel sign-in'), undefined);
    assert.equal(screen.actions.get('Forgot your password?').disabled, false);
    assert.equal(screen.fields.get('Email address').value, 'reader@example.test');
    assert.equal(screen.fields.get('Email address').editable, true);
    assert.deepEqual(screen.calls, []);

    const retry = screen.actions.get(label).onPress();
    cancel();
    const { signal, ...request } = requests[1];
    assert.deepEqual(request, { provider: 'google', token: null, switching: familySwitch, review: familySwitch ? true : undefined });
    assert.equal(signal.aborted, false);
    assert.equal(cancellations, 1);
    first.reject(new AuthActionError('Abandoned provider response'));
    await old;
    assert.doesNotMatch(screen.render(), /Abandoned provider response/);
    assert.equal(screen.fields.get('Email address').editable, false);
    second.resolve(false);
    await retry;
    screen.render();
    assert.equal(screen.actions.get('Sign in').disabled, false);
  }
});

test('web sign-in cancels Google on blur and ignores a late result after refocus', async () => {
  const first = Promise.withResolvers();
  const second = Promise.withResolvers();
  const requests = [first, second];
  let cancellations = 0;
  const signals = [];
  const screen = view('app/(auth)/sign-in.tsx', {
    platform: 'web',
    auth: {
      cancelWebSignIn: () => { cancellations++; },
      signInWithProvider: (_provider, _invite, _switching, _review, signal) => {
        signals.push(signal);
        return requests.shift().promise;
      },
    },
  });
  screen.render();
  screen.focusCurrentRoute();
  const oldAction = screen.actions.get('Continue with Google').onPress();
  assert.match(screen.render(), /Opening Google…/);
  assert.equal(screen.actions.get('Sign in').disabled, true);

  screen.blurCurrentRoute();
  assert.equal(cancellations, 1);
  assert.equal(signals[0].aborted, true);
  screen.render();
  screen.focusCurrentRoute();
  assert.equal(screen.actions.get('Sign in').disabled, false);
  const newAction = screen.actions.get('Continue with Google').onPress();
  assert.equal(signals[1].aborted, false);

  first.reject(new AuthActionError('Abandoned provider response'));
  await oldAction;
  assert.doesNotMatch(screen.render(), /Abandoned provider response/);
  assert.equal(screen.actions.get('Sign in').disabled, true);

  second.resolve(false);
  await newAction;
  screen.render();
  assert.equal(screen.actions.get('Sign in').disabled, false);
});

test('web sign-in becomes usable again when Back restores the Google launch page', async () => {
  let signal;
  let cancellations = 0;
  const screen = view('app/(auth)/sign-in.tsx', { platform: 'web', auth: {
    cancelWebSignIn: () => { cancellations++; },
    signInWithProvider: async (_provider, _invite, _switching, _review, current) => { signal = current; },
  } });
  screen.render();
  screen.focusCurrentRoute();
  await screen.actions.get('Continue with Google').onPress();
  assert.match(screen.render(), /Opening Google…/);
  for (const hide of screen.browserListeners.get('pagehide')) hide({ persisted: true });
  assert.equal(signal.aborted, true);
  assert.equal(cancellations, 0);
  for (const show of screen.browserListeners.get('pageshow')) show({ persisted: true });
  assert.equal(cancellations, 1);
  assert.doesNotMatch(screen.render(), /Opening Google…/);
  assert.equal(screen.fields.get('Email address').editable, true);
});

test('leaving password sign-in clears the password and aborts the pending action', async () => {
  for (const [platform, exit] of [['web', 'blur'], ['web', 'pagehide'], ['ios', 'blur'], ['android', 'blur']]) {
    const response = Promise.withResolvers();
    let signal;
    const screen = view('app/(auth)/sign-in.tsx', { platform, auth: {
      signIn: (_email, _password, _review, form, currentSignal) => {
        assert.equal(Boolean(form), platform === 'web');
        signal = currentSignal;
        return response.promise;
      },
    } });
    screen.render();
    screen.focusCurrentRoute();
    screen.fields.get('Email address').onChangeText('reader@example.test');
    screen.fields.get('Password').onChangeText('fixture-password');
    screen.render();
    const pending = screen.actions.get('Sign in').onPress();
    assert.equal(signal?.aborted, false, exit);

    if (exit === 'blur') screen.blurCurrentRoute();
    else for (const listener of screen.browserListeners.get('pagehide') ?? []) listener();
    assert.equal(signal.aborted, true, exit);
    screen.render();
    assert.equal(screen.fields.get('Password').value, '', exit);
    assert.equal(screen.fields.get('Email address').editable, true, exit);

    response.reject(new AuthActionError('Abandoned sign-in response'));
    await pending;
    assert.doesNotMatch(screen.render(), /Abandoned sign-in response/, exit);
  }
});

test('canceling pending password sign-in keeps the form and invitation available for another attempt', async () => {
  for (const platform of ['web', 'ios', 'android']) {
    const pending = [Promise.withResolvers(), Promise.withResolvers()];
    const requests = [];
    const invite = 'a'.repeat(64);
    const task = authFlow.createAuthTask();
    task.rememberGuarded('/dashboard');
    const screen = view('app/(auth)/sign-in.tsx', { platform, params: { resume: 'family-switch' }, auth: {
      authTask: task, familySwitch: { token: invite, pasted: true },
      signIn: (email, _password, reviewFamily, _form, signal) => {
        requests.push({ email, reviewFamily, signal });
        return pending[requests.length - 1].promise;
      },
    } });
    screen.render();
    assert.equal(screen.actions.has('Cancel sign-in'), false, platform);
    screen.fields.get('Email address').onChangeText('reader@example.test');
    screen.fields.get('Password').onChangeText('fixture-password');
    screen.render();
    const canceledLogin = screen.actions.get('Sign in').onPress();
    screen.render();
    assert.equal(requests[0].signal.aborted, false, platform);
    screen.actions.get('Cancel sign-in').onPress();
    assert.equal(requests[0].signal.aborted, true, platform);
    assert.match(screen.render(), /family invitation.*Sign-in canceled\./s, platform);
    assert.equal(screen.fields.get('Email address').value, 'reader@example.test', platform);
    assert.equal(screen.fields.get('Password').value, '', platform);
    assert.equal(screen.fields.get('Password').editable, true, platform);
    assert.equal(screen.actions.has('Cancel sign-in'), false, platform);
    assert.deepEqual(screen.calls, [], platform);
    assert.equal(task.peek(), '/dashboard', platform);
    if (platform === 'web') assert.equal(screen.focus.at(-1), 'Password');

    screen.fields.get('Password').onChangeText('replacement-password');
    screen.render();
    const nextLogin = screen.actions.get('Sign in').onPress();
    pending[0].reject(Object.assign(new AuthActionError('Confirm the canceled address'), { needsConfirmation: true }));
    await canceledLogin;
    assert.doesNotMatch(screen.render(), /Confirm your email|Confirm the canceled address/, platform);
    assert.equal(screen.fields.get('Password').value, 'replacement-password', platform);
    assert.equal(screen.fields.get('Password').editable, false, platform);
    assert.deepEqual(requests.map(({ email, reviewFamily, signal }) => [email, reviewFamily, signal.aborted]),
      [['reader@example.test', true, true], ['reader@example.test', true, false]], platform);

    pending[1].resolve();
    await nextLogin;
    screen.render();
    assert.equal(screen.fields.get('Password').editable, true, platform);
    assert.equal(screen.fields.get('Password').value, '', platform);
  }
});

test('Android sign-in cancel focuses a blank, masked password unless the reader edits email or leaves', async () => {
  for (const next of ['retry', 'edit email', 'back', 'blur']) {
    const pending = Promise.withResolvers();
    const keyboardEvents = [];
    const screen = view('app/(auth)/sign-in.tsx', {
      platform: 'android', deferFrames: true, dismissKeyboard: () => keyboardEvents.push('dismiss'),
      auth: { signIn: () => pending.promise },
    });
    screen.render();
    screen.focusCurrentRoute();
    screen.flushFrames();
    assert.equal(screen.fields.get('Email address').value, '');
    assert.equal(screen.fields.get('Password').value, '');
    assert.equal(screen.fields.get('Password').placeholder, undefined);
    screen.fields.get('Email address').onChangeText('reader@example.test');
    screen.fields.get('Password').onChangeText('fixture-password');
    screen.render();
    screen.actions.get('Show password').onPress();
    screen.render();
    assert.equal(screen.fields.get('Password').secureTextEntry, false);
    assert.ok(screen.actions.has('Hide password'));

    const signingIn = screen.actions.get('Sign in').onPress();
    screen.render();
    assert.deepEqual(keyboardEvents, ['dismiss']);
    assert.equal(screen.fields.get('Password').editable, false);
    assert.equal(screen.fields.get('Password').secureTextEntry, true);
    screen.actions.get('Cancel sign-in').onPress();
    screen.render();
    const password = screen.fields.get('Password');
    assert.equal(password.value, '');
    assert.equal(password.secureTextEntry, true);
    assert.equal(password.autoComplete, 'current-password');
    assert.ok(screen.actions.has('Show password'));
    assert.equal(screen.focus.includes('Password'), false);

    screen.flushFrames();
    assert.equal(screen.focus.includes('Password'), false, 'Let the disappearing Cancel button release focus first');
    if (next === 'edit email') {
      const email = screen.fields.get('Email address');
      email.onPressIn();
      email.onChangeText('new-address@example.test');
    } else if (next === 'back') {
      const [back] = screen.listeners.get('hardwareBackPress');
      assert.equal(back(), false);
    } else if (next === 'blur') {
      screen.blurCurrentRoute();
    }
    screen.flushFrames();
    assert.equal(screen.focus.includes('Password'), next === 'retry', next);
    if (next === 'retry') password.onChangeText('replacement-password');
    screen.render();
    assert.equal(screen.fields.get('Email address').value, next === 'edit email' ? 'new-address@example.test' : 'reader@example.test');
    assert.equal(screen.fields.get('Password').value, next === 'retry' ? 'replacement-password' : '');
    assert.equal(screen.fields.get('Password').secureTextEntry, true);
    pending.resolve();
    await signingIn;
  }
});

test('an Apple sign-in retry uses account switch mode only when the route restores it', async () => {
  for (const status of ['switch-account', undefined]) {
    const starts = [];
    const screen = view('app/(auth)/sign-in.tsx', {
      params: { status }, platform: 'ios',
      auth: {
        providers: ['google', 'apple'],
        linkError: 'Could not finish Apple sign-in. Try again.',
        signInWithProvider: async (...args) => { starts.push(args); },
      },
    });
    assert.match(screen.render(), /Could not finish Apple sign-in/);
    await screen.actions.get('Sign in with Apple').onPress();
    assert.deepEqual(starts.map((args) => args.slice(0, 4)), [['apple', null, status === 'switch-account', undefined]]);
    assert.equal(starts[0][4]?.aborted, false);
  }
});

test('native Home dismisses a failed account switch and its previous destination without dropping Family invitations', () => {
  for (const [platform, provider] of [['ios', 'Apple'], ['android', 'Google']]) {
    const authTask = authFlow.createAuthTask();
    authTask.receiveNative('mintea://bills', true);
    const failure = `Could not finish ${provider} sign-in. Try again.`;
    const auth = {
      providers: platform === 'ios' ? ['google', 'apple'] : ['google'],
      authTask, linkError: failure,
      authReturn: { flow: 'oauth', outcome: 'failed', invite: null, retryAccountSwitch: true },
      clearLinkError: () => { auth.linkError = null; },
    };
    const options = { platform, auth, width: 320, height: 568, fontScale: 2 };
    const welcome = view('app/index.tsx', options);
    welcome.render();
    const retry = { pathname: '/(auth)/sign-in', params: { status: 'switch-account' } };
    assert.deepEqual(welcome.calls, [['redirect', retry]]);
    const signIn = view('app/(auth)/sign-in.tsx', { ...options, params: retry.params });
    assert.ok(signIn.render().includes(failure));
    assert.deepEqual(signIn.links.find(({ href }) => href === '/'), { href: '/', dismissTo: true, asChild: true });
    signIn.actions.get('Home').onPress();
    assert.equal(auth.linkError, null);
    assert.equal(authTask.peek(), null);
    assert.match(welcome.render(), /Welcome to Mintea/);
    assert.deepEqual(welcome.calls, [['redirect', retry]]);

    auth.linkError = failure;
    auth.authReturn.invite = 'a'.repeat(64);
    welcome.render();
    const invitation = { ...retry, params: { resume: 'family', status: 'switch-account' } };
    assert.deepEqual(welcome.calls.at(-1), ['redirect', invitation]);
    const familySignIn = view('app/(auth)/sign-in.tsx', { ...options, params: invitation.params });
    assert.match(familySignIn.render(), /Use the email address your family invitation was sent to/);
    assert.equal(familySignIn.actions.has('Home'), false);
  }
});

test('native Home exits a failed cold provider sign-in without discarding an invitation', () => {
  for (const [platform, provider] of [['ios', 'Apple'], ['android', 'Google']]) {
    const authTask = authFlow.createAuthTask();
    authTask.receiveNative('mintea://bills', true);
    const message = `Could not finish ${provider} sign-in. Try again.`;
    const auth = {
      providers: platform === 'ios' ? ['google', 'apple'] : ['google'],
      authTask, linkError: message, authReturn: { flow: 'oauth', outcome: 'failed', invite: null },
      clearLinkError: () => { auth.linkError = null; },
    };
    const options = { platform, auth, width: 320, height: 568, fontScale: 2 };
    const home = view('app/index.tsx', options);
    home.render();
    assert.deepEqual(home.calls, [['redirect', { pathname: '/(auth)/sign-in' }]]);

    const signIn = view('app/(auth)/sign-in.tsx', options);
    assert.ok(signIn.render().includes(message));
    assert.deepEqual(signIn.links.find(({ href }) => href === '/'), { href: '/', dismissTo: true, asChild: true });
    signIn.actions.get('Home').onPress();
    assert.equal(authTask.peek(), null);
    assert.equal(auth.linkError, null);
    assert.match(home.render(), /Welcome to Mintea/);
    assert.equal(home.calls.length, 1);

    auth.linkError = message;
    auth.authReturn.invite = 'a'.repeat(64);
    const invited = view('app/(auth)/sign-in.tsx', { ...options, params: { resume: 'family' } });
    invited.render();
    assert.equal(invited.actions.has('Home'), false);
    auth.authReturn = { flow: 'recovery', outcome: 'failed', invite: null };
    const recovery = view('app/(auth)/sign-in.tsx', options);
    recovery.render();
    assert.equal(recovery.actions.has('Home'), false);
  }
});

test('native Home stays available after a provider returns to a signed-out sign-in form', () => {
  for (const [platform, provider] of [['ios', 'Apple'], ['android', 'Google']]) {
    const authTask = authFlow.createAuthTask();
    const auth = {
      providers: platform === 'ios' ? ['google', 'apple'] : ['google'],
      authTask, linkError: null, authReturn: null,
      clearLinkError: () => { auth.linkError = null; },
    };
    const signIn = view('app/(auth)/sign-in.tsx', { platform, auth, params: { status: 'signed-out' } });
    signIn.render();
    assert.equal(signIn.actions.has('Home'), true);

    const failure = `Could not finish ${provider} sign-in. Try again.`;
    auth.linkError = failure;
    auth.authReturn = { flow: 'oauth', outcome: 'failed', invite: null };
    assert.ok(signIn.render().includes(failure));
    assert.deepEqual(signIn.links.find(({ href }) => href === '/'), { href: '/', dismissTo: true, asChild: true });
    signIn.actions.get('Home').onPress();
    assert.equal(auth.linkError, null);
    const welcome = view('app/index.tsx', { platform, auth });
    assert.match(welcome.render(), /Welcome to Mintea/);
    assert.deepEqual(welcome.calls, []);
  }
});

test('the web sign-in form keeps its retry marker for password corrections and retires it on an email edit', async () => {
  const attempts = [];
  const screen = view('app/(auth)/sign-in.tsx', { platform: 'web',
    auth: { signIn: async (_email, _password, _reviewFamily, marker) => {
      attempts.push(marker);
      throw new AuthActionError('Incorrect password');
    } },
  });
  screen.render();
  screen.fields.get('Email address').onChangeText('first@example.test');
  screen.fields.get('Password').onChangeText('incorrect-password');
  screen.render();
  await screen.actions.get('Sign in').onPress();
  screen.render();
  screen.fields.get('Password').onChangeText('corrected-password');
  screen.render();
  await screen.actions.get('Sign in').onPress();
  screen.render();
  screen.fields.get('Email address').onChangeText('other@example.test');
  screen.render();
  await screen.actions.get('Sign in').onPress();
  assert.equal(attempts.length, 3);
  assert.deepEqual(attempts[0], {});
  assert.equal(attempts[0], attempts[1]);
  assert.notEqual(attempts[1], attempts[2]);
});

test('native Home is disabled while submitting signup and returns on email confirmation', async () => {
  let finishSignup;
  const screen = view('app/(auth)/sign-in.tsx', {
    params: { mode: 'sign-up' },
    auth: { signUp: () => new Promise((resolve) => { finishSignup = resolve; }) },
  });
  await settleSignupCheck(screen);
  screen.fields.get('Email address').onChangeText('new@example.test');
  screen.fields.get('Create password').onChangeText('fixture-password');
  screen.render();
  const pending = screen.actions.get('Create account').onPress();
  screen.render();
  assert.equal(screen.actions.get('Home').accessibilityState.disabled, true);
  assert.equal(screen.actions.get('Explore a sample household').accessibilityState.disabled, true);
  assertAuthResources(screen, false);
  finishSignup({ status: 'confirmation-required' });
  await pending;
  assert.match(screen.render(), /Home.*Check your inbox/);
  assert.equal(screen.actions.get('Home').accessibilityState.disabled, false);
  assertAuthResources(screen);
});

test('stopping signup or leaving the form retires the request and clears the password', async () => {
  for (const [platform, departure] of [['ios', 'stop'], ['ios', 'blur'], ['web', 'stop'], ['web', 'blur']]) {
    const response = Promise.withResolvers();
    let signal;
    const screen = view('app/(auth)/sign-in.tsx', { platform, params: { mode: 'sign-up' }, auth: {
      signUp: (_email, _password, _ticket, _invite, _familyReview, current) => { signal = current; return response.promise; },
    } });
    await settleSignupCheck(screen);
    screen.focusCurrentRoute();
    screen.fields.get('Email address').onChangeText('new@example.test');
    screen.fields.get('Create password').onChangeText('fictional password');
    screen.render();
    const submission = screen.actions.get('Create account').onPress();
    screen.render();
    screen.focus.length = 0;
    if (departure === 'stop') screen.actions.get('Stop waiting').onPress();
    else screen.blurCurrentRoute();
    assert.equal(signal.aborted, true, departure);
    screen.render();
    assert.equal(screen.fields.size, 0);
    assert.equal(screen.actions.has('Create account'), false);
    if (departure === 'stop') {
      assert.match(await settleSignupCheck(screen), /Create your account/);
      assert.equal(screen.fields.get('Create password').value, '');
    }
    response.resolve({ status: 'confirmation-required' });
    await submission;
    assert.doesNotMatch(screen.render(), /Check your inbox/);
  }
});

test('a full pilot leaves returning and pending-confirmation users a clear path on each platform', async () => {
  for (const platform of ['web', 'ios', 'android']) {
    const provider = platform === 'ios' ? 'apple' : 'google';
    let checks = 0;
    const screen = view('app/(auth)/sign-in.tsx', { platform, width: 320, height: 568, fontScale: 2,
      params: { mode: 'sign-up' }, readRegistration: async () => { checks++; return false; },
      auth: { providers: [provider], resumeInvite: empty },
    });
    screen.render();
    await Promise.resolve();
    assert.match(screen.render(), /New accounts are paused/);
    assert.ok(screen.headingLabels.some((label) => label.includes('New accounts are paused')));
    assert.equal(screen.fields.has('Create password'), false);
    assert.equal(screen.actions.has('Create account'), false);
    assertAuthResources(screen);
    assert.equal(screen.links.some(({ href, asChild }) => href === '/terms' && asChild), platform !== 'web');
    screen.actions.get('Explore a sample household').onPress();
    assert.deepEqual(screen.calls.at(-1), ['push', { pathname: '/preview', params: { from: 'sign-up' } }]);
    screen.actions.get('Resend confirmation').onPress();
    assert.match(screen.render(), /Send a new confirmation email/);
    assert.equal(screen.fields.has('Email address'), true);
    screen.actions.get('Back to sign in').onPress();
    assert.match(screen.render(), /Sign in to Mintea/);
    assert.ok(screen.actions.has(provider === 'apple' ? 'Sign in with Apple' : 'Continue with Google'));
    assert.ok(screen.actions.has('Forgot your password?'));
    assert.equal(checks, 1);
  }
});

test('an unknown recheck keeps the paused signup form closed until availability is verified', async () => {
  for (const platform of ['web', 'ios', 'android']) {
    const results = [false, false, null, true];
    const screen = view('app/(auth)/sign-in.tsx', { platform, params: { mode: 'sign-up' },
      readRegistration: async () => results.shift(),
    });
    screen.render();
    await Promise.resolve();
    screen.render();
    const recheck = screen.actions.get('Check availability').onPress;
    recheck();
    recheck();
    assert.match(screen.render(), /Checking signup availability/);
    await Promise.resolve();
    assert.match(screen.render(), /New signups are still paused/);
    screen.actions.get('Check availability').onPress();
    await Promise.resolve();
    assert.match(screen.render(), /Couldn’t confirm that signup has reopened/);
    assert.equal(screen.actions.has('Create account'), false);
    for (const label of ['Sign in', 'Resend confirmation', 'Check availability']) assert.ok(screen.actions.has(label));
    if (platform === 'ios') {
      assert.ok(screen.accessibilityEvents.some(([kind, text]) => kind === 'announcement' && text === 'New signups are still paused.'));
      assert.ok(screen.accessibilityEvents.some(([kind, text]) => kind === 'announcement' && text.includes('Couldn’t confirm that signup has reopened')));
    }
    screen.actions.get('Check availability').onPress();
    assert.match(screen.render(), /Checking signup availability/);
    await Promise.resolve();
    assert.match(screen.render(), /Check your eligibility/);
    assert.equal(screen.fields.size, 0);
    await settleSignupCheck(screen);
    assert.equal(screen.actions.get('Create account').disabled, false);
    assert.deepEqual(results, []);
  }
});

test('a rejected signup uses a fresh capacity check while a successful signup keeps confirmation', async () => {
  for (const scenario of ['last slot', 'lost reply at capacity', 'unknown status', 'ordinary error', 'pending confirmation']) {
    const response = Promise.withResolvers();
    let checks = 0;
    const screen = view('app/(auth)/sign-in.tsx', { platform: 'web', params: { mode: 'sign-up' },
      readRegistration: async () => ++checks === 1 ? true : scenario === 'unknown status' ? null : false,
      auth: { signUp: () => response.promise },
    });
    await settleSignupCheck(screen);
    screen.fields.get('Email address').onChangeText('example@example.test');
    screen.fields.get('Create password').onChangeText('fictional password');
    screen.render();
    const submission = screen.actions.get('Create account').onPress();
    if (scenario === 'pending confirmation') response.resolve({ status: 'confirmation-required' });
    else if (scenario === 'ordinary error') response.reject(new Error('provider details must stay private'));
    else if (scenario === 'lost reply at capacity') response.reject(Object.assign(
      new AuthActionError('Couldn’t confirm the email request. Check your inbox and spam before trying again.', false, true),
      { retryAt: Date.now() + 60_000 },
    ));
    else response.reject(new AuthActionError('Could not create your account. Try again.', false, true));
    await submission;
    const markup = screen.render();
    assert.doesNotMatch(markup, /provider details|already registered|already exists/);
    if (scenario === 'last slot') assert.match(markup, /New accounts are paused/);
    else if (scenario === 'lost reply at capacity') assert.match(markup, /New accounts are paused.*Check your inbox and spam/);
    else if (scenario === 'pending confirmation') {
      assert.match(markup, /Check your inbox/);
      assert.ok(screen.actions.has('Resend confirmation email'));
    } else assert.match(markup, /Could not create your account/);
    assert.equal(checks, ['last slot', 'lost reply at capacity', 'unknown status'].includes(scenario) ? 2 : 1);
  }
});

test('a first web signup keeps sign-in, confirmation and the demo available while checking for space', async () => {
  for (const available of [true, false, null]) {
    const reply = Promise.withResolvers();
    const screen = view('app/(auth)/sign-in.tsx', { platform: 'web', width: 320, height: 568, fontScale: 2,
      params: { mode: 'sign-up' }, readRegistration: () => reply.promise,
    });
    for (let render = 0; render < 2; render++) {
      assert.match(screen.render(), /Checking signup availability/);
      assert.deepEqual([...screen.fields.keys()], []);
      assert.equal(screen.actions.has('Create account'), false);
      for (const label of ['Sign in', 'Resend confirmation', 'Explore a sample household']) {
        assert.equal(screen.actions.has(label), true);
      }
      assertAuthResources(screen);
    }
    reply.resolve(available);
    await reply.promise;
    assert.match(screen.render(), available === false ? /New accounts are paused/ :
      available === true ? /Check your eligibility/ : /Check signup availability/);
    assert.equal(screen.fields.size, 0);
    assert.ok(screen.actions.has('Explore a sample household'));
  }
});

test('a web signup restored by the browser rechecks capacity after clearing the previous form', async () => {
  const reads = [];
  const screen = view('app/(auth)/sign-in.tsx', { platform: 'web', params: { mode: 'sign-up' },
    readRegistration: ({ signal }) => {
      const reply = Promise.withResolvers();
      reads.push({ signal, ...reply });
      return reply.promise;
    },
  });
  screen.render();
  screen.focusCurrentRoute();
  for (const hide of screen.browserListeners.get('pagehide')) hide({ persisted: true });
  assert.equal(reads[0].signal.aborted, true);
  for (const show of screen.browserListeners.get('pageshow')) show({ persisted: true });
  assert.match(screen.render(), /Checking signup availability/);
  assert.equal(reads.length, 2);
  reads[0].resolve(true);
  await reads[0].promise;
  assert.match(screen.render(), /Checking signup availability/);
  assert.equal(screen.fields.size, 0);
  reads[1].resolve(false);
  await reads[1].promise;
  assert.match(screen.render(), /New accounts are paused/);
  assert.ok(screen.actions.has('Explore a sample household'));
});

test('leaving signup retires an availability read and preserves the Family return', async () => {
  const reply = Promise.withResolvers();
  let signal;
  const calls = [];
  const invite = 'e3c8544ed83d4139b89b87307f0edc13'.repeat(2);
  const screen = view('app/(auth)/sign-in.tsx', { platform: 'web', params: { mode: 'sign-up', invite },
    readRegistration: (controller) => { signal = controller.signal; return reply.promise; },
    auth: { signInWithProvider: (provider, token) => { calls.push([provider, token]); return false; } },
  });
  screen.render();
  screen.actions.get('Sign in').onPress();
  screen.render();
  assert.equal(signal.aborted, true);
  reply.resolve(false);
  await Promise.resolve();
  assert.match(screen.render(), /Sign in to Mintea/);
  assert.doesNotMatch(screen.render(), /New accounts are paused/);
  await screen.actions.get('Continue with Google').onPress();
  assert.deepEqual(calls, [['google', invite]]);
});

test('signup checks use anonymous requests with no credentials and reject malformed, unsupported and failed responses', async () => {
  const file = new URL('../apps/mintea/lib/registrationAvailability.ts', import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } });
  const exports = {};
  const client = { env: { EXPO_PUBLIC_SUPABASE_URL: 'https://example.test', EXPO_PUBLIC_SUPABASE_ANON_KEY: 'test-anon' } };
  const requests = [];
  let response;
  new Function('require', 'exports', 'process', 'fetch', outputText)((name) => {
    assert.equal(name, './requestDeadline');
    return requestDeadline;
  }, exports, client, async (...request) => { requests.push(request); return response(); });
  for (const available of [true, false]) {
    response = async () => ({ ok: true, json: async () => available });
    const controller = new AbortController();
    assert.equal(await exports.readRegistrationAvailability(controller), available);
    assert.deepEqual(requests.at(-1), ['https://example.test/rest/v1/rpc/mintea_signup_open', {
      method: 'POST', headers: { apikey: 'test-anon', Authorization: 'Bearer test-anon', 'Content-Type': 'application/json' },
      body: '{}', credentials: 'omit', redirect: 'error', cache: 'no-store', signal: controller.signal,
    }]);
  }
  response = async () => ({ ok: false, json: async () => false });
  assert.equal(await exports.readRegistrationAvailability(new AbortController()), null);
  response = async () => ({ ok: true, json: async () => 'false' });
  assert.equal(await exports.readRegistrationAvailability(new AbortController()), null);
  response = async () => { throw new Error('network error'); };
  assert.equal(await exports.readRegistrationAvailability(new AbortController()), null);
  for (const market of ['CA-QC', 'QC', 'CA', '', null]) {
    assert.equal(await exports.beginRegistration(market, true, new AbortController()), null);
  }
  assert.equal(await exports.beginRegistration('US', false, new AbortController()), null);
  assert.equal(requests.length, 5);
  const ticket = '30000000-0000-4000-8000-000000000008';
  response = async () => ({ ok: true, json: async () => ticket });
  assert.equal(await exports.beginRegistration('US', true, new AbortController()), ticket);
  assert.equal(requests.at(-1)[0], 'https://example.test/rest/v1/rpc/begin_mintea_signup');
  assert.deepEqual(JSON.parse(requests.at(-1)[1].body), { p_adult: true, p_market: 'US', p_notice: 'manual-account-2026-12-28' });
  response = async () => ({ ok: true, json: async () => true });
  assert.equal(await exports.beginRegistration('US', true, new AbortController()), null);
  client.env.EXPO_PUBLIC_SUPABASE_URL = '';
  assert.equal(await exports.readRegistrationAvailability(new AbortController()), null);
  assert.equal(requests.length, 7);
});

for (const [platform, departure, returnsToSignIn] of [
  ['web', 'Back to sign in', true],
  ['ios', 'Change email', false],
  ['android', 'hardware Back', false],
]) {
  test(`${platform} can leave the signup inbox with ${departure} while a resend is pending`, async () => {
    const reply = Promise.withResolvers();
    let signal;
    let cooldownStarts = 0;
    const emailCooldown = { seconds: 0, canResend: () => true, start: () => { cooldownStarts++; }, clear: empty };
    const screen = view('app/(auth)/sign-in.tsx', { platform, params: { mode: 'sign-up' }, emailCooldown, auth: {
      signUp: async () => ({ status: 'confirmation-required' }),
      resendConfirmation: (email, _invite, requestSignal) => {
        assert.equal(email, 'new@example.test');
        signal = requestSignal;
        return reply.promise;
      },
    } });
    await settleSignupCheck(screen);
    screen.fields.get('Email address').onChangeText('new@example.test');
    screen.fields.get('Create password').onChangeText('fictional password');
    screen.render();
    await screen.actions.get('Create account').onPress();
    assert.match(screen.render(), /Check your inbox/);
    const sending = screen.actions.get('Resend confirmation email').onPress();
    screen.render();
    screen.focusCurrentRoute();
    assert.equal(signal.aborted, false);

    if (departure === 'hardware Back') {
      const listeners = [...screen.listeners.get('hardwareBackPress')].reverse();
      assert.ok(listeners.some((back) => back()), 'Back should close the inbox before leaving signup');
      assert.deepEqual(screen.calls, []);
    } else {
      const action = screen.actions.get(departure);
      assert.notEqual(action.disabled, true);
      action.onPress();
    }

    assert.equal(signal.aborted, true);
    assert.match(await settleSignupCheck(screen), returnsToSignIn ? /Sign in to Mintea/ : /Create your account/);
    assert.equal(screen.fields.get('Email address').editable, true);
    assert.equal(screen.fields.get(returnsToSignIn ? 'Password' : 'Create password').value, '');
    screen.fields.get('Email address').onChangeText('corrected@example.test');

    reply.resolve();
    await sending;
    assert.doesNotMatch(screen.render(), /Check your inbox|look for a Mintea email/);
    assert.equal(screen.fields.get('Email address').value, 'corrected@example.test');
    assert.equal(cooldownStarts, 1);
    if (departure === 'hardware Back') {
      screen.blurCurrentRoute();
      screen.focusCurrentRoute();
      assert.ok([...screen.listeners.get('hardwareBackPress')].every((back) => !back()), 'Let a later Back leave signup');
    }
  });
}

test('native shortcut sign-in names the action and Home cancels exactly that tap', () => {
  for (const [platform, action, title] of [
    ['ios', 'add-transaction', 'Sign in to add a transaction'],
    ['android', 'activity', 'Sign in to open Activity'],
    ['ios', 'bills', 'Sign in to open Bills'],
  ]) {
    const shortcutInbox = homeShortcuts.createHomeShortcutInbox();
    shortcutInbox.receive(`mintea://quick-action/${action}`);
    const screen = view('app/(auth)/sign-in.tsx', { platform, shortcutInbox });
    screen.render();
    assert.equal(screen.headingLabels[0], title);
    assert.ok(screen.links.some(({ href, dismissTo }) => href === '/' && dismissTo));
    screen.focusCurrentRoute();
    screen.blurCurrentRoute();
    assert.equal(shortcutInbox.getSnapshot().action, action);
    const earlierHome = screen.actions.get('Home').onPress;

    shortcutInbox.receive('mintea://quick-action/activity');
    earlierHome();
    assert.equal(shortcutInbox.getSnapshot().action, 'activity');
    screen.render();
    screen.actions.get('Resend confirmation').onPress();
    screen.render();
    screen.actions.get('Home').onPress();
    assert.equal(shortcutInbox.getSnapshot(), null);
    screen.actions.get('Back to sign in').onPress();
    screen.render();
    assert.equal(screen.headingLabels[0], 'Sign in to Mintea');
  }
});

test('fresh signed-out readers can resend a missing confirmation on web, Android and iOS', async () => {
  for (const platform of ['web', 'android', 'ios']) {
    const calls = [];
    const delivered = Promise.withResolvers();
    const cooldown = {
      seconds: 0,
      canResend: () => cooldown.seconds === 0,
      start: () => { cooldown.seconds = 60; },
      clear: () => { cooldown.seconds = 0; },
    };
    const auth = { resendConfirmation: (...args) => { calls.push(args); return delivered.promise; } };
    const screen = view('app/(auth)/sign-in.tsx', { platform, auth, emailCooldown: cooldown, width: 320, height: 530 });
    screen.render();
    assert.equal(screen.actions.has('Forgot your password?'), true, platform);
    screen.fields.get('Password').onChangeText('previous-draft');
    screen.actions.get('Resend confirmation').onPress();
    assert.match(screen.render(), /Send a new confirmation email/, platform);
    screen.focusCurrentRoute();
    if (platform !== 'web') assert.equal(screen.focus.at(-1), 'Send a new confirmation email', platform);
    assert.deepEqual([...screen.fields.keys()], ['Email address'], platform);
    assert.deepEqual(calls, [], platform);

    await screen.actions.get('Send confirmation email').onPress();
    assert.equal(screen.focus.at(-1), 'Email address', platform);
    screen.fields.get('Email address').onChangeText(' reader@example.test ');
    screen.render();
    const submit = screen.fields.get('Email address').onSubmitEditing;
    const sending = submit();
    await submit();
    screen.render();
    assert.notEqual(screen.actions.get('Back to sign in').disabled, true, platform);
    assertAuthResources(screen, false);
    assert.deepEqual(calls.map((args) => args.slice(0, 2)), [['reader@example.test', null]], platform);
    assert.equal(calls[0][2].aborted, false, platform);
    delivered.resolve();
    await sending;
    const notice = screen.render();
    assert.match(notice, /If this address still needs confirmation, look for a Mintea email/, platform);
    assert.match(notice, platform === 'web' ? /in this browser\./ : /in Mintea on this device\./);
    if (platform === 'ios') {
      screen.focusCurrentRoute();
      assert.match(screen.focus.at(-1), /Check your inbox.*Open the newest link in Mintea on this device/);
      assert.equal(screen.hiddenNotices.some((notice) => notice.includes('look for a Mintea email')), true);
    }
    assert.equal(screen.actions.get('Resend in 60s').disabled, true, platform);
    assertAuthResources(screen);

    screen.actions.get('Back to sign in').onPress();
    screen.render();
    assert.equal(screen.fields.get('Password').value, '', platform);
    screen.actions.get('Resend confirmation').onPress();
    screen.render();
    assert.equal(screen.actions.get('Resend in 60s').disabled, true, platform);
    assert.deepEqual(screen.calls, [], platform);
  }
});

test('resending from sign-in preserves a delivered invitation and keeps a pasted invitation private', async () => {
  const invite = 'a'.repeat(64);
  for (const [params, expectedInvite] of [[{ '#': `token=${invite}` }, invite], [{ resume: 'family-switch' }, null]]) {
    const calls = [];
    const screen = view('app/(auth)/sign-in.tsx', { params, platform: 'web', auth: {
      familySwitch: { token: invite, pasted: true },
      resendConfirmation: async (...args) => { calls.push(args); },
    } });
    screen.render();
    screen.fields.get('Email address').onChangeText('reader@example.test');
    screen.render();
    screen.actions.get('Resend confirmation').onPress();
    assert.equal(screen.render().includes('paste your invitation again'), !expectedInvite);
    assert.equal(screen.fields.get('Email address').value, 'reader@example.test');
    await screen.actions.get('Send confirmation email').onPress();
    assert.deepEqual(calls.map((args) => args.slice(0, 2)), [['reader@example.test', expectedInvite]]);
  }
});

test('leaving a confirmation resend stops waiting and ignores a late delivery notice', async () => {
  for (const departure of ['return', 'blur', 'android-back']) {
    const sent = Promise.withResolvers();
    let signal;
    let cooldownStarts = 0;
    const cooldown = { seconds: 0, canResend: () => true, start: () => { cooldownStarts++; }, clear() {} };
    const screen = view('app/(auth)/sign-in.tsx', {
      platform: departure === 'android-back' ? 'android' : 'ios',
      params: { status: 'switch-account' },
      emailCooldown: cooldown, auth: {
        resendConfirmation: (_address, _invite, current) => { signal = current; return sent.promise; },
      },
    });
    screen.render();
    screen.actions.get('Resend confirmation').onPress();
    screen.render();
    screen.focusCurrentRoute();
    screen.fields.get('Email address').onChangeText('new@example.test');
    screen.render();
    const request = screen.actions.get('Send confirmation email').onPress();
    screen.render();
    if (departure === 'return') screen.actions.get('Back to sign in').onPress();
    else if (departure === 'android-back') {
      const listeners = [...screen.listeners.get('hardwareBackPress')].reverse();
      assert.ok(listeners.some((back) => back()), 'Back should return from the resend form before leaving sign-in');
      assert.deepEqual(screen.calls, []);
      assert.match(screen.render(), /Sign in to Mintea.*You’re signed out of Mintea on this device/);
      assert.ok(screen.actions.has('Sign in'));
      screen.blurCurrentRoute();
      screen.focusCurrentRoute();
      assert.ok([...screen.listeners.get('hardwareBackPress')].every((back) => !back()), 'Let the next Back leave sign-in');
    } else screen.blurCurrentRoute();
    assert.equal(signal.aborted, true, departure);
    sent.resolve();
    await request;
    assert.doesNotMatch(screen.render(), /Check your inbox/);
    assert.equal(cooldownStarts, 0);
  }
});

test('an expired signup link can be resent by email with its family invitation intact', async () => {
  const invite = 'a'.repeat(64);
  const requests = [];
  const signInActions = [];
  const pending = Promise.withResolvers();
  const emailCooldown = {
    seconds: 0,
    canResend: () => emailCooldown.seconds === 0,
    clear: () => { emailCooldown.seconds = 0; },
    start: () => { emailCooldown.seconds = 60; },
  };
  const screen = view('app/(auth)/auth/callback.tsx', {
    platform: 'web', emailCooldown,
    auth: {
      authReturn: { flow: 'signup', outcome: 'failed', invite },
      linkError: 'This link has expired.',
      resendConfirmation: (...args) => { requests.push(args); return pending.promise; },
      clearLinkError: () => signInActions.push('clear link error'),
      resumeInvite: (token) => signInActions.push(token),
    },
  });

  assert.match(screen.render(), /Confirmation link unavailable.*This link has expired.*Already confirmed your address\? Go to sign in/);
  assertAuthResources(screen);
  assert.deepEqual([...screen.fields.keys()], ['Email address']);
  assert.deepEqual(requests, []);
  await screen.actions.get('Send confirmation email').onPress();
  screen.render();
  assert.equal(screen.focus.at(-1), 'Email address');
  assert.equal(screen.fields.get('Email address').error, 'Enter your email address.');
  screen.fields.get('Email address').onChangeText('typo');
  screen.render();
  await screen.fields.get('Email address').onSubmitEditing();
  screen.render();
  assert.equal(screen.fields.get('Email address').error, 'Enter a valid email address.');
  assert.deepEqual(requests, []);

  screen.fields.get('Email address').onChangeText('  reader@example.test  ');
  screen.render();
  const submit = screen.fields.get('Email address').onSubmitEditing;
  const request = submit();
  await submit();
  screen.render();
  assert.equal(screen.fields.get('Email address').editable, false);
  assert.notEqual(screen.actions.get('Go to sign in').disabled, true);
  assertAuthResources(screen, false);
  assert.deepEqual(requests.map((args) => args.slice(0, 2)), [['reader@example.test', invite]]);
  assert.ok(screen.liveNotices.includes(''), 'the status region exists before the response');
  pending.resolve();
  await request;

  const inbox = screen.render();
  assert.match(inbox, /If this address still needs confirmation, look for a Mintea email\. Open the newest link in this browser\./);
  assert.doesNotMatch(inbox, /This link has expired/);
  assert.equal(screen.liveNotices.filter((text) => /Open the newest link in this browser/.test(text)).length, 1);
  assert.equal(screen.actions.get('Resend in 60s').disabled, true);
  assertAuthResources(screen);
  await screen.fields.get('Email address').onSubmitEditing();
  assert.equal(requests.length, 1);
  emailCooldown.seconds = 0;
  screen.render();
  await screen.actions.get('Resend confirmation email').onPress();
  assert.deepEqual(requests.map((args) => args.slice(0, 2)), [['reader@example.test', invite], ['reader@example.test', invite]]);
  screen.render();
  screen.actions.get('Go to sign in').onPress();
  assert.deepEqual(signInActions, ['clear link error', invite]);
  assert.deepEqual(screen.calls, [['replace', { pathname: '/(auth)/sign-in', params: { resume: 'family' } }]]);
});

test('a confirmation resend failure leaves the entered email available to retry', async () => {
  let requests = 0;
  const screen = view('app/(auth)/auth/callback.tsx', {
    auth: {
      authReturn: { flow: 'signup', outcome: 'failed', invite: null },
      linkError: 'This link was opened on a different device.',
      resendConfirmation: async () => {
        if (++requests === 1) throw new AuthActionError('Check your internet connection and try again.');
      },
    },
  });
  screen.render();
  screen.fields.get('Email address').onChangeText('reader@example.test');
  screen.render();
  await screen.actions.get('Send confirmation email').onPress();
  assert.match(screen.render(), /Check your internet connection and try again/);
  assert.equal(screen.fields.get('Email address').value, 'reader@example.test');
  assert.equal(screen.fields.get('Email address').editable, true);
  await screen.actions.get('Send confirmation email').onPress();
  assert.match(screen.render(), /If this address still needs confirmation.*Open the newest link in Mintea on this device/);
  assert.equal(requests, 2);
});

test('a failed signed-out provider callback returns to sign-in without a signup resend', () => {
  const screen = view('app/(auth)/auth/callback.tsx', { auth: {
    providers: ['google'],
    linkError: 'Could not open link.', authReturn: { flow: 'oauth', outcome: 'failed', invite: null },
  } });
  assert.match(screen.render(), /Google sign-in didn’t finish.*select “Continue with Google” to try again, or sign in with email/);
  assert.equal(screen.fields.size, 0);
  assert.equal(screen.actions.has('Send confirmation email'), false);
  assert.equal(screen.actions.has('Go to sign in'), true);
  assertAuthResources(screen);
});

test('a failed Google callback returns to switch-account sign-in with a blank email', () => {
  const callback = view('app/(auth)/auth/callback.tsx', { platform: 'web', auth: {
    linkError: 'You can return to sign in and try Google again.',
    resumeInvite: empty,
    authReturn: { flow: 'oauth', outcome: 'failed', invite: null, retryAccountSwitch: true },
  } });
  assert.match(callback.render(), /select “Choose a Google account” to try again/);
  callback.actions.get('Go to sign in').onPress();
  const destination = { pathname: '/(auth)/sign-in', params: { status: 'switch-account' } };
  assert.deepEqual(callback.calls, [['replace', destination]]);

  const screen = view('app/(auth)/sign-in.tsx', { platform: 'web', params: destination.params, auth: { providers: ['google'] } });
  assert.match(screen.render(), /You’re signed out of Mintea in this browser/);
  assert.ok(screen.actions.has('Choose a Google account'));
  assert.equal(screen.fields.get('Email address').value, '');
});

for (const platform of ['web', 'android', 'ios']) {
  test(`a stale Google return on email-only ${platform} points to existing-account recovery and Help`, async () => {
    const retryAccountSwitch = platform !== 'ios';
    const label = platform === 'web' ? 'Previously used Google?' : 'Used Google on the web?';
    const linkError = 'Could not finish Google sign-in. Try again.';
    const resets = [];
    let draft = '';
    const auth = {
      providers: [], linkError,
      authReturn: { flow: 'oauth', outcome: 'failed', invite: null, retryAccountSwitch },
      resumeInvite: empty,
      cancelWebSignIn: empty,
      setPasswordResetDraft: address => { draft = address; },
      requestPasswordReset: async address => resets.push(address),
      signInWithProvider: () => assert.fail('The held build must not launch Google'),
      signUp: () => assert.fail('Recovery must not create an account'),
    };
    const options = { platform, auth, familyScope: launchFamily };
    const callback = view('app/(auth)/auth/callback.tsx', options);
    const copy = callback.render();
    assert.match(copy, /Google sign-in didn’t finish.*existing Mintea account/);
    assert.ok(copy.includes(label));
    assert.doesNotMatch(copy, /Continue with Google|Choose a Google account|Try again/);
    assert.equal(callback.fields.size, 0);
    assertAuthResources(callback);
    callback.actions.get('Go to sign in').onPress();
    const destination = { pathname: '/(auth)/sign-in', ...(retryAccountSwitch && { params: { status: 'switch-account' } }) };
    assert.deepEqual(callback.calls, [['replace', destination]]);
    assert.deepEqual(resets, []);

    if (platform !== 'web') {
      const home = view('app/index.tsx', options);
      home.render();
      assert.deepEqual(home.calls, [['redirect', destination]]);
    }
    const signIn = view('app/(auth)/sign-in.tsx', { ...options, params: destination.params, auth: {
      ...auth, linkError: platform === 'web' ? null : linkError,
    } });
    const signInCopy = signIn.render();
    assert.doesNotMatch(signInCopy, /Continue with Google|Choose a Google account|Try again/);
    if (platform !== 'web') {
      assert.match(signInCopy, /Provider sign-in didn’t finish.*email address on your existing Mintea account.*Forgot your password\?/);
    }
    assert.ok(signIn.actions.has('Sign in'));
    assert.ok(signIn.actions.has('Forgot your password?'));
    assert.equal(signIn.fields.get('Email address').value, '');
    assertAuthResources(signIn);

    signIn.fields.get('Email address').onChangeText('returning@example.test');
    signIn.render();
    signIn.actions.get(label).onPress();
    const resetParams = { setup: 'google', ...destination.params };
    assert.deepEqual(signIn.calls, [['push', { pathname: '/(auth)/forgot-password', params: resetParams }]]);
    const recovery = view('app/(auth)/forgot-password.tsx', { ...options, params: resetParams, auth: { ...auth, passwordResetDraft: draft } });
    assert.match(recovery.render(), /Set a Mintea password.*existing Mintea account/);
    assertAuthResources(recovery);
    assert.deepEqual(resets, []);
    await recovery.actions.get('Send reset link').onPress();
    assert.deepEqual(resets, ['returning@example.test']);
    assert.match(recovery.render(), /Check your inbox/);

    const signIns = [];
    const returning = view('app/(auth)/sign-in.tsx', { ...options, params: destination.params, auth: {
      ...auth, linkError: null, signIn: async (address, password) => signIns.push([address, password]),
    } });
    returning.render();
    returning.fields.get('Email address').onChangeText('returning@example.test');
    returning.fields.get('Password').onChangeText('fictional-password');
    returning.render();
    await returning.actions.get('Sign in').onPress();
    assert.deepEqual(signIns, [['returning@example.test', 'fictional-password']]);
  });
}

test('a failed callback with a different sign-in gives a fresh next step for the original flow', () => {
  const auth = { session: { user: { id: 'current', email: 'private@example.test' } }, mfaStatus: 'ready',
    signOut: () => assert.fail('No sign-out requested'), resendConfirmation: () => assert.fail('No email requested') };
  for (const [path, flow, expected] of [
    ['auth/callback', 'signup', /try signing in with that email\. If it still needs confirmation, choose “Resend confirmation”/],
    ['auth/callback', 'oauth', /switch from Profile and start a new sign-in/],
    ['reset-password', 'recovery', /switch from Profile and choose “Forgot your password\?”/],
  ]) {
    const screen = view(`app/(auth)/${path}.tsx`, { platform: 'web', auth: { ...auth,
      authReturn: { flow, outcome: 'failed', invite: null }, linkError: authFlow.authReturnFailureMessage(flow),
    } });
    const help = screen.render();
    assert.match(help, expected);
    assert.doesNotMatch(help, /private@example|trying the link again|email (?:is|was) confirmed/i);
    assert.equal(screen.fields.size, 0);
    assert.deepEqual(screen.calls, []);
    screen.actions.get('Open Profile to switch').onPress();
    assert.deepEqual(screen.calls, [['replace', { pathname: '/(tabs)/settings', params: { section: 'profile', task: 'identity' } }]]);
  }
});

test('inactive links with a session offer a deliberate account choice instead of a misleading sign-in or email form', () => {
  for (const path of ['forgot-password', 'reset-password', 'auth/callback']) {
    const signup = path === 'auth/callback';
    const auth = {
      session: { user: { id: 'reader', email: 'private@example.test' } }, mfaStatus: 'ready',
      linkError: 'This link expired.', authReturn: { flow: signup ? 'signup' : 'recovery', outcome: 'failed', invite: null },
      requestPasswordReset: () => assert.fail('No link requested'), signOut: () => assert.fail('No sign-out requested'),
    };
    const screen = view(`app/(auth)/${path}.tsx`, { auth });
    const text = screen.render();
    assert.match(text, /already signed in/i);
    assert.doesNotMatch(text, /private@example|Back to sign in|Go to sign in|Send confirmation email/);
    assert.equal(screen.fields.size, 0);
    assert.deepEqual(screen.calls, []);
    assertAuthResources(screen);
    screen.actions.get('Open Profile to switch').onPress();
    assert.deepEqual(screen.calls.pop(), ['replace', { pathname: '/(tabs)/settings', params: { section: 'profile', task: 'identity' } }]);
    screen.actions.get(signup ? 'Continue to Mintea' : 'Open password settings').onPress();
    assert.deepEqual(screen.calls.pop(), ['replace', signup ? '/(tabs)/dashboard'
      : { pathname: '/(tabs)/settings', params: { section: 'access', task: 'password' } }]);
    const locked = view(`app/(auth)/${path}.tsx`, { auth: { ...auth, mfaStatus: 'required' } });
    locked.render();
    assert.deepEqual(locked.calls, [['redirect', '/(auth)/verify-mfa']]);
    assert.equal(locked.actions.size, 0);
  }
});

test('a signed-out recovery retains email entry, invitation context, public guides and a way back', async () => {
  const invite = 'f'.repeat(64);
  const calls = [];
  const route = view('app/(auth)/reset-password.tsx', { auth: {
    authReturn: { flow: 'recovery', outcome: 'failed', invite }, linkError: authFlow.authReturnFailureMessage('recovery'),
    resumeInvite: (token) => calls.push(token),
  } });
  assert.match(route.render(), /Get a new reset link.*Request a new link and open it on this device/);
  assertAuthResources(route);
  route.actions.get('Request a reset link').onPress();
  assert.deepEqual(calls, [invite]);
  assert.deepEqual(route.calls, [['replace', { pathname: '/(auth)/forgot-password', params: { resume: 'family' } }]]);
  const form = view('app/(auth)/forgot-password.tsx', {
    auth: { resumedInvite: invite, passwordResetDraft: '', requestPasswordReset: async (...args) => calls.push(args) },
    params: { resume: 'family' },
  });
  form.render();
  assert.equal(form.fields.get('Email address').value, '');
  assertAuthResources(form);
  form.fields.get('Email address').onChangeText('reader@example.test');
  form.render();
  await form.fields.get('Email address').onSubmitEditing();
  assert.match(form.render(), /Check your inbox/);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].slice(0, 2), ['reader@example.test', invite]);
  assert.ok(calls[1][2] instanceof AbortSignal);
  assertAuthResources(form);
  form.actions.get('Back to sign in').onPress();
  assert.deepEqual(form.calls, [['dismissTo', { pathname: '/(auth)/sign-in', params: { resume: 'family' } }]]);
});

test('password reset guides Apple relay users and keeps the same conditional result for any address', async () => {
  for (const platform of ['web', 'ios', 'android']) {
    const inputs = ['relay@example.test', 'other@example.test'];
    const requests = [];
    const results = [];
    for (const email of inputs) {
      const form = view('app/(auth)/forgot-password.tsx', {
        platform, width: 320, fontScale: 1.6,
        auth: { providers: [], passwordResetDraft: '', requestPasswordReset: async address => requests.push(address) },
      });
      assert.match(form.render(), /Enter the email on your Mintea account.*If you used Apple’s Hide My Email, enter the relay address Apple shared with Mintea/);
      assert.deepEqual(requests, inputs.slice(0, results.length));
      form.fields.get('Email address').onChangeText(email);
      form.render();
      await form.actions.get('Send reset link').onPress();

      const confirmation = form.render().replace(email, '[address]');
      const destination = platform === 'web' ? /in this browser/ : /in Mintea on this device/;
      assert.match(confirmation, /Check your inbox.*If a Mintea account uses.*check your inbox for a reset link/);
      assert.match(confirmation, destination);
      assert.match(confirmation, /If it doesn’t arrive, check spam or use Help for account support/);
      assertAuthResources(form);
      results.push(confirmation);
    }
    assert.deepEqual(requests, inputs);
    assert.equal(results[0], results[1]);
  }
});

for (const platform of ['ios', 'android']) {
  test(`${platform} can leave an unfinished reset-mail request without applying its late reply`, async () => {
    const reply = Promise.withResolvers();
    const invite = 'f'.repeat(64);
    let signal;
    const form = view('app/(auth)/forgot-password.tsx', {
      platform, params: { resume: 'family', status: 'switch-account' },
      auth: { resumedInvite: invite, passwordResetDraft: '', requestPasswordReset: (email, currentInvite, requestSignal) => {
        assert.equal(email, 'reader@example.test');
        assert.equal(currentInvite, invite);
        signal = requestSignal;
        return reply.promise;
      } },
    });
    form.render();
    form.focusCurrentRoute();
    form.fields.get('Email address').onChangeText('reader@example.test');
    form.render();
    const sending = form.actions.get('Send reset link').onPress();
    form.render();
    assert.ok(!form.actions.get('Back to sign in').disabled);
    assert.equal(signal.aborted, false);
    if (platform === 'android') {
      const [back] = form.listeners.get('hardwareBackPress');
      assert.equal(back(), true);
    } else form.actions.get('Back to sign in').onPress();
    assert.equal(signal.aborted, true);
    assert.deepEqual(form.calls, [['dismissTo', { pathname: '/(auth)/sign-in', params: { status: 'switch-account', resume: 'family' } }]]);
    form.blurCurrentRoute();
    reply.resolve();
    await sending;
    assert.doesNotMatch(form.render(), /Check your inbox/);
  });
}

for (const [platform, label, status] of [
  ['web', 'Switch account', 'switch-account'],
  ['android', 'Sign out', 'signed-out'],
]) {
  test(`password recovery confirms ${status} on ${platform} and keeps the invite out of the URL`, async () => {
    const authTask = authFlow.createAuthTask();
    authTask.setUser('reader');
    const invite = 'f'.repeat(64);
    const actions = [];
    const screen = view('app/(auth)/reset-password.tsx', { platform, auth: {
      session: { user: { id: 'reader', email: 'reader@example.test' } }, mfaStatus: 'ready', isRecoveringPassword: true,
      authTask, authReturn: { flow: 'recovery', invite },
      resumeInvite: (token) => actions.push(['resume', token]),
      signOut: async () => {
        actions.push(['sign out']);
        authTask.setUser(null);
      },
    } });
    assert.match(screen.render(), /Resetting the password for reader@example\.test/);
    assert.ok(screen.actions.has('Sign out'));
    assert.ok(screen.actions.has('Switch account'));
    const draft = 'Fixture Password!';
    screen.fields.get('New password').onChangeText(draft);
    screen.actions.get(label).onPress();
    assert.match(screen.render(), /reader@example\.test.*lose your password draft.*savings goals or scenarios kept only for this session.*Request a new reset link/);
    assert.equal(screen.fields.size, 0);
    assert.deepEqual(actions, []);
    screen.focusCurrentRoute();
    if (platform === 'web') {
      let prevented = false;
      for (const listener of screen.browserListeners.get('keydown')) {
        listener({ key: 'Escape', preventDefault: () => { prevented = true; } });
      }
      assert.equal(prevented, true);
    } else {
      for (const listener of screen.listeners.get('hardwareBackPress')) assert.equal(listener(), true);
    }
    screen.render();
    assert.equal(screen.fields.get('New password').value, draft);
    assert.deepEqual(actions, []);
    screen.actions.get(label).onPress();
    screen.render();
    const staleConfirm = screen.actions.get(label).onPress;
    screen.blurCurrentRoute();
    screen.render();
    assert.equal(screen.fields.get('New password').value, '');
    await staleConfirm();
    assert.deepEqual(actions, []);

    screen.focusCurrentRoute();
    screen.render();
    screen.actions.get(label).onPress();
    screen.render();
    await screen.actions.get(label).onPress();
    assert.deepEqual(actions, [['sign out'], ['resume', invite]]);
    assert.deepEqual(screen.calls, [['replace', { pathname: '/(auth)/sign-in', params: { resume: 'family', status } }]]);
  });
}

test('password recovery blocks both exits during a save and lets the user retry sign-out after an error', async () => {
  const authTask = authFlow.createAuthTask();
  authTask.setUser('reader');
  const pending = Promise.withResolvers();
  const auth = {
    session: { user: { id: 'reader' } }, mfaStatus: 'ready', isRecoveringPassword: true, authTask,
    isUpdatingPassword: false, isSigningOut: false,
    updatePassword: () => pending.promise,
    signOut: async () => { throw new Error('Fixture storage failure'); },
  };
  const screen = view('app/(auth)/reset-password.tsx', { auth });
  screen.render();
  screen.fields.get('New password').onChangeText('Fixture Password!');
  screen.fields.get('Confirm new password').onChangeText('Fixture Password!');
  screen.render();
  const staleSwitch = screen.actions.get('Switch account').onPress;
  const save = screen.actions.get('Save password').onPress();
  staleSwitch();
  screen.render();
  assert.equal(screen.actions.get('Switch account').disabled, true);
  assert.equal(screen.actions.get('Sign out').disabled, true);
  assert.equal(screen.actions.has('Cancel'), false);
  const revisited = view('app/(auth)/reset-password.tsx', { auth: { ...auth, isUpdatingPassword: true } });
  revisited.render();
  assert.equal(revisited.actions.get('Sign out').disabled, true);
  assert.equal(revisited.actions.get('Switch account').disabled, true);

  pending.reject(new Error('Could not save your password.'));
  await save;
  assert.match(screen.render(), /Could not save your password/);
  assert.equal(screen.actions.get('Sign out').disabled, false);
  screen.actions.get('Sign out').onPress();
  screen.render();
  await screen.actions.get('Sign out').onPress();
  assert.match(screen.render(), /Could not sign out. Try again./);
  assert.equal(screen.actions.get('Sign out').disabled, false);
  assert.deepEqual(screen.calls, []);
});

test('a late recovery exit cannot redirect or hand its invitation to a replacement login', async () => {
  const authTask = authFlow.createAuthTask();
  authTask.setUser('reader');
  const pending = Promise.withResolvers();
  const screen = view('app/(auth)/reset-password.tsx', { auth: {
    session: { user: { id: 'reader' } }, mfaStatus: 'ready', isRecoveringPassword: true, authTask,
    authReturn: { flow: 'recovery', invite: 'f'.repeat(64) },
    resumeInvite: () => assert.fail('Previous invitation reached a replacement login'),
    signOut: () => pending.promise,
  } });
  screen.render();
  screen.actions.get('Switch account').onPress();
  screen.render();
  const exit = screen.actions.get('Switch account').onPress();
  authTask.setUser('replacement');
  pending.resolve();
  await exit;
  assert.deepEqual(screen.calls, []);
});

test('password help hands deletion review to the recovery attempt without carrying it into a Family or switch flow', () => {
  const deletion = '/security/delete-account';
  for (const params of [{}, { status: 'switch-account' }, { resume: 'family-switch' }]) {
    const items = new Map();
    const task = authFlow.createAuthTask(() => 1000, deletion, {
      location: { pathname: deletion, search: '' },
      storage: () => ({
        getItem: (key) => items.get(key) ?? null,
        setItem: (key, value) => items.set(key, value),
        removeItem: (key) => items.delete(key),
      }),
      newId: () => '12345678-1234-4234-8234-123456789abc',
    });
    const id = task.prepareWebSignIn();
    assert.ok(id);
    const form = view('app/(auth)/sign-in.tsx', { platform: 'web', params: { task: id, ...params }, auth: {
      authTask: task, cancelWebSignIn: task.discardPublicTask, resumeInvite: empty, setPasswordResetDraft: empty,
    } });
    form.render();
    if (!Object.keys(params).length) {
      assert.ok(form.links.some(({ href }) => href?.pathname === '/help' &&
        href.params.topic === 'sign-in' && href.params.task === id));
    }
    form.actions.get('Forgot your password?').onPress();
    assert.equal(form.calls[0][1].pathname, '/(auth)/forgot-password');
    assert.equal(items.size, 0);
    const info = { flow: 'recovery', attempt: 'recovery-attempt' };
    const record = JSON.stringify({ ...info, path: task.peekForExternalFlow(), expiresAt: 2000 });
    assert.equal(authFlow.readAuthTaskIntent(record, info, 1000, true), Object.keys(params).length ? null : deletion);
    assert.equal(authFlow.readAuthTaskIntent(record, { ...info, attempt: 'unrelated' }, 1000, true), null);
  }
});

test('both password help buttons carry only the bound Preferences entry to the web reset form', () => {
  for (const setup of [false, true]) {
    const id = '12345678-1234-4234-8234-123456789abc';
    const location = { pathname: '/sign-in', search: `?task=${id}` };
    const task = authFlow.createAuthTask(() => 1000, { kind: 'alert-preferences' }, {
      location, storage: () => ({ setItem: empty, getItem: () => null, removeItem: empty }), newId: () => id,
    });
    task.prepareWebSignIn();
    const form = view('app/(auth)/sign-in.tsx', { platform: 'web', params: { task: id }, auth: {
      providers: [], authTask: task, cancelWebSignIn: entry => task.closeWebSignIn(location, entry),
      resumeInvite: empty, setPasswordResetDraft: empty,
    } });
    form.render();
    form.actions.get(setup ? 'Previously used Google?' : 'Forgot your password?').onPress();
    const params = { task: id, ...(setup ? { setup: 'google' } : {}) };
    assert.deepEqual(form.calls, [['push', { pathname: '/(auth)/forgot-password', params }]]);
    const reset = { pathname: '/forgot-password', search: '?' + new URLSearchParams(params) };
    task.leaveWebSignIn(id, reset);
    assert.deepEqual(task.peekForExternalFlow(reset), { kind: 'alert-preferences' });
  }
});

test('returning from password help keeps account switching and the provider picker', async () => {
  for (const platform of ['web', 'android', 'ios']) for (const invitation of [null, 'a'.repeat(64)]) {
    const providerCalls = [];
    const auth = {
      providers: platform === 'ios' ? ['google', 'apple'] : ['google'],
      resumedInvite: invitation,
      cancelWebSignIn: empty,
      resumeInvite: empty,
      setPasswordResetDraft: empty,
      signInWithProvider: async (...args) => { providerCalls.push(args); return false; },
    };
    const params = { status: 'switch-account', ...(invitation ? { resume: 'family' } : {}) };
    const form = view('app/(auth)/sign-in.tsx', { platform, params, auth });
    form.render();
    form.actions.get('Forgot your password?').onPress();
    assert.deepEqual(form.calls, [['push', { pathname: '/(auth)/forgot-password', params }]]);
    const request = view('app/(auth)/forgot-password.tsx', { platform, params: form.calls[0][1].params, auth });
    request.render();
    request.actions.get('Back to sign in').onPress();
    assert.deepEqual(request.calls, [['dismissTo', { pathname: '/(auth)/sign-in', params }]]);

    const returned = view('app/(auth)/sign-in.tsx', { platform, params: request.calls[0][1].params, auth });
    const text = returned.render();
    assert.match(text, /You’re signed out of Mintea/);
    if (invitation) assert.match(text, /Use the email address your family invitation was sent to/);
    assert.ok(returned.actions.has('Choose a Google account'));
    await returned.actions.get(platform === 'ios' ? 'Sign in with Apple' : 'Choose a Google account').onPress();
    assert.equal(providerCalls.length, 1);
    const [provider, invite, switching, review, signal] = providerCalls[0];
    assert.deepEqual([provider, invite, switching, review], [platform === 'ios' ? 'apple' : 'google', invitation, true, undefined]);
    assert.ok(signal instanceof AbortSignal);
    assert.equal(signal.aborted, false);
  }
});

test('the password help detour retains a pending Family switch without including its pasted invitation', () => {
  const invited = 'd'.repeat(64);
  const resumed = [];
  const auth = { familySwitch: { token: invited, pasted: true }, cancelWebSignIn: empty,
    resumeInvite: (token) => resumed.push(token), setPasswordResetDraft: empty };
  const form = view('app/(auth)/sign-in.tsx', { platform: 'web', params: { resume: 'family-switch' }, auth });
  form.render();
  form.actions.get('Forgot your password?').onPress();
  const params = { resume: 'family-switch', status: 'switch-account' };
  assert.deepEqual(resumed, [null]);
  assert.deepEqual(form.calls, [['push', { pathname: '/(auth)/forgot-password', params }]]);
  const request = view('app/(auth)/forgot-password.tsx', { platform: 'web', params, auth });
  request.render();
  request.actions.get('Back to sign in').onPress();
  assert.deepEqual(request.calls, [['dismissTo', { pathname: '/(auth)/sign-in', params }]]);
});

test('native recovery and MFA still take priority over the sign-in form', () => {
  for (const [auth, destination] of [
    [{ isRecoveringPassword: true }, '/(auth)/reset-password'],
    [{ session: { user: { id: 'reader' } }, mfaStatus: 'required' }, { pathname: '/(auth)/verify-mfa', params: {} }],
  ]) {
    const screen = view('app/(auth)/sign-in.tsx', { auth });
    screen.render();
    assert.deepEqual(screen.calls, [['redirect', destination]]);
    assert.equal(screen.actions.has('Home'), false);
  }
});

test('the sample budget shows a category overage separately from overall room on both phones', () => {
  for (const platform of ['ios', 'android']) {
    const screen = view('components/sample/NativeSampleHousehold.tsx', {
      platform, width: 320, fontScale: 2, params: { section: 'budget', basket: '1' },
    });
    screen.render();
    [...screen.actions].find(([label]) => label?.startsWith('Groceries,'))[1].onPress();
    screen.render();
    screen.fields.get('Groceries limit (USD)').onChangeText('400.00');
    screen.render();
    screen.actions.get('Apply limit').onPress();
    assert.match(screen.render(), /Room in planned categories\$631\.90.*1 category over its limit.*\$29\.58 over limit/);
    screen.actions.get('Back to Sample household').onPress();
    assert.match(screen.render(), /Adjust a budget limit.*\$631\.90 left in planned categories.*1 category over its limit/);
    screen.actions.get('Reset sample').onPress();
    assert.doesNotMatch(screen.render(), /category over its limit/);
  }
});

test('native sample budget, bill, and savings controls recompute their fictional summaries', () => {
  const plans = view('components/sample/NativeSampleHousehold.tsx', { params: { section: 'budget' } });
  plans.render();
  [...plans.actions].find(([label]) => label?.startsWith('Groceries,'))[1].onPress();
  plans.render();
  plans.fields.get('Groceries limit (USD)').onChangeText('600.25');
  plans.render();
  plans.actions.get('Apply limit').onPress();
  assert.match(plans.render(), /Groceries limit updated to \$600\.25/);

  const bills = view('components/sample/NativeSampleHousehold.tsx', { params: { section: 'bills' } });
  const initialBills = bills.render();
  assert.match(initialBills, /\$1,935\.98/);
  assert.match(initialBills, /Jun 2026.*\$74\.99 left.*Jul 2026.*\$1,860\.99 left.*Apartment rent/);
  assert.ok(bills.actions.has('Mark Apartment rent paid'));
  bills.actions.get('View calendar').onPress();
  assert.doesNotMatch(bills.render(), /Apartment rent/);
  assert.ok(bills.actions.has('June 22, 2026, 1 scheduled'));
  bills.actions.get('Mark Radio Wave paid').onPress();
  assert.match(bills.render(), /\$1,920\.99/);
  assert.ok(bills.actions.has('June 22, 2026, 1 paid'));
  assert.match(bills.render(), /1 of 4 bills marked paid · \$14\.99/);
  assert.deepEqual(bills.accessibilityEvents, [
    ['focus', 'Upcoming bills'],
    ['announcement', 'Radio Wave marked paid in the sample. $1,920.99 still expected.', { queue: true }],
  ]);
  bills.actions.get('Undo Radio Wave payment').onPress();
  assert.match(bills.render(), /\$1,935\.98/);
  assert.deepEqual(bills.accessibilityEvents.at(-1),
    ['announcement', 'Radio Wave restored to upcoming bills. $1,935.98 still expected.', { queue: true }]);

  bills.actions.get('Show 30 days').onPress();
  bills.render();
  bills.actions.get('Mark Apartment rent paid').onPress();
  assert.match(bills.render(), /\$85\.98.*\$74\.99 left.*\$10\.99 left/);
  bills.actions.get('Mark Clover Cinema paid').onPress();
  assert.match(bills.render(), /Jul 2026.*All paid/);
  bills.actions.get('Undo Apartment rent payment').onPress();
  assert.match(bills.render(), /Jul 2026.*\$1,850\.00 left/);

  const savings = view('components/sample/NativeSampleHousehold.tsx', { params: { section: 'goal' } });
  assert.match(savings.render(), /4 months at this pace/);
  savings.actions.get('$800').onPress();
  assert.match(savings.render(), /2 months at this pace\. 2 months sooner than at \$400 a month/);
  savings.actions.get('$200').onPress();
  assert.match(savings.render(), /February 28, 2027.*8 months at this pace\. 4 months later than at \$400 a month/);
});

test('native sample subpages offer a footer Back and keep edits when returning to the overview', () => {
  for (const platform of ['ios', 'android']) {
    const screen = view('components/sample/NativeSampleHousehold.tsx', { platform, width: 320, height: 568, fontScale: 1.5 });
    const press = (prefix) => [...screen.actions].find(([label]) => label?.startsWith(prefix))[1].onPress();
    assert.doesNotMatch(screen.render(), /Back to Sample household/);
    press('Mark a bill paid,');
    assert.match(screen.render(), /Back to Sample household.*Upcoming bills.*Mark Radio Wave paid.*Back to Sample household$/);
    press('Mark Radio Wave paid');
    assert.match(screen.render(), /1 of 4 bills marked paid.*Back to Sample household$/);
    press('Back to Sample household');
    assert.match(screen.render(), /Sample household.*\$1,920\.99 still expected/);
    assert.deepEqual(screen.scrolls.at(-1), { y: 0, animated: false });
    assert.equal(screen.focus.at(-1), 'Sample household');
    assert.deepEqual(screen.calls, []);
    press('Mark a bill paid,');
    assert.match(screen.render(), /Undo Radio Wave payment.*Back to Sample household$/);
  }
});

test('cash flow and budget can review an unplanned purchase in place without changing total spending', () => {
  for (const platform of ['ios', 'android']) for (const section of ['report', 'budget']) {
    const screen = view('components/sample/NativeSampleHousehold.tsx', {
      platform, params: { section }, width: 320, fontScale: 1.65,
    });
    const before = screen.render();
    const page = section === 'report' ? 'June cash flow' : 'June budget';
    if (section === 'report') {
      assert.match(before, /Net spending\$2,763\.10.*Where it went.*Groceries\$343\.16.*Uncategorized\$86\.42/);
    } else {
      assert.match(before, /Your plan excludes the \$86\.42 at Cove Market until you choose a category/);
    }
    screen.actions.get('Review unplanned purchase').onPress();
    assert.match(screen.render(), /Review a transaction.*Cove Market.*Uncategorized/);
    screen.actions.get('Back to ' + page).onPress();
    assert.equal(screen.render(), before);
    screen.actions.get('Review unplanned purchase').onPress();
    screen.render();
    const groceries = [...screen.actions].find(([label]) => label?.startsWith('Groceries, after applying,'));
    groceries[1].onPress();
    const after = screen.render();
    assert.equal(screen.focus.at(-1), page);
    assert.match(after, /Cove Market categorized as Groceries\. \$429\.58/);
    assert.doesNotMatch(after, /Your plan excludes/);
    assert.equal(screen.actions.has('Review unplanned purchase'), false);
    if (section === 'report') {
      assert.match(after, /Net spending\$2,763\.10.*Where it went.*Groceries\$429\.58/);
      assert.doesNotMatch(after, /Uncategorized/);
    }
  }
});

test('native demo restores an uncategorized purchase without resetting the budget, bills, or goal', () => {
  for (const platform of ['ios', 'android']) {
    const screen = view('components/sample/NativeSampleHousehold.tsx', {
      platform, width: 320, fontScale: 2,
      params: { section: 'budget', basket: '1', monthly: '80000', paid: 'music' },
    });
    const restoreLabel = 'Restore original category (Uncategorized)';
    const pressMatching = (prefix) => [...screen.actions].find(([label]) => label?.startsWith(prefix))[1].onPress();
    assert.match(screen.render(), /Room in planned categories\$781\.90/);
    pressMatching('Groceries,');
    screen.render();
    screen.fields.get('Groceries limit (USD)').onChangeText('600.00');
    screen.render();
    screen.actions.get('Apply limit').onPress();
    assert.match(screen.render(), /Room in planned categories\$831\.90/);
    screen.actions.get('Back to Sample household').onPress();
    screen.render();
    screen.actions.get('Read the activity').onPress();
    screen.render();
    pressMatching('Cove Market,');
    assert.match(screen.render(), /Current category · Groceries.*Restore original category \(Uncategorized\)/);
    screen.actions.get(restoreLabel).onPress();
    const notice = 'Cove Market restored to its original category, Uncategorized. $918.32 left in planned categories.';
    assert.match(screen.render(), /June activity.*Cove Market restored to its original category, Uncategorized\. \$918\.32 left in planned categories\./);
    assert.match(screen.focus.at(-1), /^Cove Market, .*Uncategorized/);
    screen.render();
    const announcements = screen.accessibilityEvents.filter(([event, text]) => event === 'announcement' && text === notice);
    assert.deepEqual(announcements, platform === 'ios' ? [['announcement', notice, { queue: true }]] : []);

    pressMatching('Cove Market,');
    assert.doesNotMatch(screen.render(), /Restore original category/);
    screen.actions.get('Back to June activity').onPress();
    screen.render();
    screen.actions.get('Back to Sample household').onPress();
    assert.match(screen.render(), /\$918\.32 left in planned categories.*\$1,920\.99 still expected/);
    pressMatching('Try a savings contribution,');
    assert.match(screen.render(), /2 months at this pace/);
  }
});

test('native sample Back follows cash flow and transaction drilldowns in order', () => {
  for (const platform of ['ios', 'android']) {
    let keyboardDismissals = 0;
    const screen = view('components/sample/NativeSampleHousehold.tsx', {
      platform, params: { section: 'report' }, dismissKeyboard: () => { keyboardDismissals++; },
    });
    const press = (prefix) => [...screen.actions].find(([label]) => label?.startsWith(prefix))[1].onPress();
    screen.render();
    press('View the sample activity');
    assert.match(screen.render(), /Back to June cash flow.*June activity.*Back to June cash flow$/);
    press('Maple Coffee,');
    assert.match(screen.render(), /Back to June activity.*Review a transaction.*Back to June activity$/);
    press('Back to June activity');
    assert.match(screen.render(), /June activity.*Back to June cash flow$/);
    assert.match(screen.focus.at(-1), /^Maple Coffee, .*Dining/);
    assert.deepEqual(screen.scrolls.at(-1), { y: 0, animated: false });

    if (platform === 'android') {
      screen.focusCurrentRoute();
      const hardwareBack = [...screen.listeners.get('hardwareBackPress')][0];
      assert.equal(hardwareBack(), true);
      screen.blurCurrentRoute();
    } else press('Back to June cash flow');
    assert.match(screen.render(), /June cash flow.*View the sample activity.*Back to Sample household$/);
    assert.equal(screen.focus.at(-1), 'June cash flow');
    assert.equal(keyboardDismissals, 4);
    assert.deepEqual(screen.calls, []);

    press('Back to Sample household');
    screen.render();
    press('Read the activity');
    assert.match(screen.render(), /Back to Sample household.*June activity.*Back to Sample household$/);
  }
});

test('returning from a native sample transaction restores the same scrolled row', () => {
  for (const platform of ['ios', 'android']) {
    const screen = view('components/sample/NativeSampleHousehold.tsx', {
      platform, width: 320, height: 568, fontScale: 2, params: { section: 'activity' },
    });
    const press = (prefix) => [...screen.actions].find(([label]) => label?.startsWith(prefix))[1].onPress();
    screen.render();
    screen.setActivityRowBounds('Clover Cinema', 1400, 120);
    screen.moveSampleScroll(970);
    press('Clover Cinema,');
    assert.match(screen.render(), /Review a transaction.*Clover Cinema/);
    if (platform === 'android') {
      screen.focusCurrentRoute();
      assert.equal([...screen.listeners.get('hardwareBackPress')][0](), true);
      screen.blurCurrentRoute();
    } else press('Back to June activity');
    screen.render();
    assert.deepEqual(screen.scrolls.at(-1), { y: 970, animated: false });
    assert.match(screen.focus.at(-1), /^Clover Cinema, .*Subscriptions/);

    press('Clover Cinema,');
    screen.render();
    screen.setActivityRowBounds('Clover Cinema', 1500, 120);
    press('Dining, after applying');
    assert.match(screen.render(), /Clover Cinema categorized as Dining/);
    assert.deepEqual(screen.scrolls.at(-1), { y: 1052, animated: false });
    assert.match(screen.focus.at(-1), /^Clover Cinema, .*Dining/);
    if (platform === 'ios') assert.match(screen.accessibilityEvents.at(-1)[1], /^Clover Cinema categorized as Dining/);
    press('Clover Cinema,');
    assert.match(screen.render(), /Restore original category \(Subscriptions\)/);
    press('Restore original category (Subscriptions)');
    assert.match(screen.render(), /Clover Cinema restored to its original category, Subscriptions\./);
    assert.match(screen.focus.at(-1), /^Clover Cinema, .*Subscriptions/);
    assert.deepEqual(screen.calls, []);
  }
});

test('native sample interrupts motion when guests undo a bill or enable Reduce Motion', async () => {
  const bills = view('components/sample/NativeSampleHousehold.tsx', { params: { section: 'bills' } });
  bills.render();
  bills.setReduceMotion(false);
  // The change event takes precedence over the pending initial setting lookup.
  await Promise.resolve();
  bills.render();
  bills.actions.get('Mark Radio Wave paid').onPress();
  assert.match(bills.render(), /\$1,920\.99/);
  const [, paidTarget] = bills.animations[0];
  assert.equal(paidTarget, 25);
  bills.actions.get('Undo Radio Wave payment').onPress();
  assert.match(bills.render(), /\$1,935\.98/);
  assert.deepEqual(bills.animations, [['start', paidTarget], ['stop', paidTarget], ['start', 0]]);

  bills.setReduceMotion(true);
  bills.render();
  bills.actions.get('Mark Radio Wave paid').onPress();
  assert.match(bills.render(), /\$1,920\.99/);
  assert.deepEqual(bills.animations.slice(3), [['stop', 0]]);
});

test('the native sample chart jumps to the start of the account list without animation and moves accessibility focus', () => {
  const screen = view('components/sample/NativeSampleHousehold.tsx', {
    params: { section: 'accounts' }, width: 320, height: 568, fontScale: 1.7,
  });
  assert.match(screen.render(), /View account balancesFive sample accounts/);
  screen.actions.get('View account balances').onPress();
  assert.deepEqual(screen.scrolls, [{ y: 720, animated: false }]);
  assert.deepEqual(screen.focus, ['Account balances', 'Five sample accounts']);
});

test('Android budget editor replaces the old amount, accepts a decimal comma and states the exact overage', () => {
  const screen = view('components/sample/NativeSampleHousehold.tsx', {
    params: { section: 'budget' }, platform: 'android', width: 412, height: 915,
  });
  screen.render();
  const toggle = [...screen.actions].find(([label]) => label.startsWith('Subscriptions,'));
  toggle[1].onPress();
  screen.render();
  const field = () => screen.fields.get('Subscriptions limit (USD)');
  assert.equal(field().selectTextOnFocus, true);
  field().onChangeText('10,001.00');
  screen.render();
  assert.ok(field().error);
  assert.equal(screen.actions.get('Apply limit').disabled, true);
  field().onSubmitEditing();
  screen.render();
  assert.ok(field());
  field().onChangeText('10,01');
  assert.match(screen.render(), /Edit June limit.*\$0\.98 over the new limit/);
  assert.equal(screen.actions.has('Back to June budget'), true);
  assert.equal(screen.actions.has('Back to Sample household'), false);
  assert.equal(field().error, undefined);
  field().onSubmitEditing();
  assert.match(screen.render(), /Subscriptions limit updated to \$10\.01\. \$0\.98 over the new limit/);
  assert.match([...screen.actions.keys()].find((name) => name.startsWith('Subscriptions,')), /\$0\.98 over limit/);
  assert.equal(field(), undefined);
});

test('canceling a limit edit returns to the same unchanged budget before leaving it', () => {
  const screen = view('components/sample/NativeSampleHousehold.tsx', {
    params: { section: 'budget' }, platform: 'android',
  });
  const initial = screen.render();
  assert.deepEqual(screen.focus, ['June budget']);
  for (const close of ['Cancel', 'Back to June budget']) {
    [...screen.actions].find(([label]) => label.startsWith('Groceries,'))[1].onPress();
    assert.equal(screen.render().match(/Back to June budget/g)?.length, 1);
    assert.equal(screen.actions.has('Cancel'), true);
    screen.fields.get('Groceries limit (USD)').onChangeText('800');
    assert.match(screen.render(), /\$456\.84 left with the new limit/);
    const announcements = screen.focus.length;
    screen.actions.get(close).onPress();
    assert.equal(screen.render(), initial);
    assert.equal(screen.focus.length, announcements + 1);
    assert.equal(screen.focus.at(-1), 'June budget');
  }
});

test('VoiceOver reads the native demo result after focusing the destination heading', () => {
  const screen = view('components/sample/NativeSampleHousehold.tsx', { params: { section: 'budget' } });
  const pressMatching = (prefix) => [...screen.actions].find(([label]) => label.startsWith(prefix))[1].onPress();
  screen.render();
  assert.deepEqual(screen.accessibilityEvents, [['focus', 'June budget']]);
  pressMatching('Groceries,');
  screen.render();
  screen.fields.get('Groceries limit (USD)').onChangeText('600.25');
  screen.render();
  screen.actions.get('Apply limit').onPress();
  assert.match(screen.render(), /Groceries limit updated to \$600\.25/);
  assert.deepEqual(screen.accessibilityEvents.slice(-2), [
    ['focus', 'June budget'], ['announcement', 'Groceries limit updated to $600.25. $257.09 left with the new limit.', { queue: true }],
  ]);

  screen.actions.get('Back to Sample household').onPress();
  screen.render();
  pressMatching('Categorize a purchase,');
  screen.render();
  pressMatching('Groceries, after applying');
  assert.match(screen.render(), /Cove Market categorized as Groceries/);
  assert.deepEqual(screen.accessibilityEvents.slice(-2), [
    ['focus', 'Sample household'],
    ['announcement', 'Cove Market categorized as Groceries. $429.58 of $600.25 in Groceries. $832.15 left in planned categories.', { queue: true }],
  ]);

  screen.actions.get('Reset sample').onPress();
  assert.match(screen.render(), /Sample restored/);
  assert.deepEqual(screen.accessibilityEvents.slice(-2), [
    ['focus', 'Sample household'], ['announcement', 'Sample restored.', { queue: true }],
  ]);
  const eventCount = screen.accessibilityEvents.length;
  screen.render();
  assert.equal(screen.accessibilityEvents.length, eventCount);
});

test('the savings projection announces changed estimates only on VoiceOver alongside Android live regions', () => {
  for (const platform of ['ios', 'android']) {
    const screen = view('components/sample/NativeSampleHousehold.tsx', { platform, params: { section: 'goal' } });
    screen.render();
    assert.deepEqual(screen.accessibilityEvents, [['focus', 'Savings goal']]);
    screen.actions.get('$800').onPress();
    assert.match(screen.render(), /2 months at this pace/);
    screen.actions.get('$800').onPress();
    screen.render();
    const announcements = screen.accessibilityEvents.filter(([event]) => event === 'announcement');
    if (platform === 'ios') {
      assert.equal(announcements.length, 1);
      const [, text, options] = announcements[0];
      assert.equal(text, 'Projected completion. August 31, 2026. 2 months at this pace. 2 months sooner than at $400 a month.');
      assert.deepEqual(options, { queue: true });
    } else assert.deepEqual(announcements, []);
  }
});

test('resetting a native sample clears the deep-linked choices and preserves its sign-in origin', () => {
  const screen = view('components/sample/NativeSampleHousehold.tsx', {
    params: { section: 'goal', monthly: '80000', from: 'sign-in' },
  });
  assert.match(screen.render(), /2 months at this pace/);
  screen.actions.get('Back to Sample household').onPress();
  screen.render();
  screen.actions.get('Reset sample').onPress();
  assert.match(screen.render(), /Back to sign in.*Sample restored/);
  assert.match(screen.render(), /Back to sign in.*Sample restored/);
  assert.deepEqual(screen.calls, [['setParams', { section: undefined, entry: undefined, limit: undefined, basket: undefined, monthly: undefined, paid: undefined }]]);
});

test('native preview links open the requested transaction or category editor immediately', () => {
  const transaction = view('components/sample/NativeSampleHousehold.tsx', { params: { section: 'review', entry: '2' } });
  assert.match(transaction.render(), /Review a transaction.*Maple Coffee.*\$6\.25.*Current category · Dining/);
  assert.doesNotMatch(transaction.render(), /Cove Market/);

  const limit = view('components/sample/NativeSampleHousehold.tsx', { params: { section: 'budget', limit: 'Groceries', basket: '1' } });
  assert.match(limit.render(), /Edit June limit.*\$429\.58 of \$550\.00/);
  assert.equal(limit.fields.get('Groceries limit (USD)').value, '550.00');
  limit.actions.get('Back to June budget').onPress();
  assert.match(limit.render(), /June budget.*Category limits/);
});

test('warm native preview links replace the panel and its draft while keeping the sample visit and its origin', () => {
  const screen = view('components/sample/NativeSampleHousehold.tsx', { params: { from: 'sign-up' } });
  screen.render();
  assert.match(screen.receiveLink({ section: 'budget', limit: 'Groceries', basket: '1' }), /Edit June limit/);
  screen.fields.get('Groceries limit (USD)').onChangeText('600');
  screen.render();
  screen.actions.get('Apply limit').onPress();
  screen.render();
  assert.match(screen.receiveLink({ section: 'budget', limit: 'Groceries' }), /\$429\.58 of \$600\.00/);
  assert.equal(screen.fields.get('Groceries limit (USD)').value, '600.00');
  screen.fields.get('Groceries limit (USD)').onChangeText('999');
  assert.match(screen.receiveLink({ section: 'budget', limit: 'Dining' }), /Edit June limit/);
  assert.equal(screen.fields.has('Groceries limit (USD)'), false);
  assert.equal(screen.fields.get('Dining limit (USD)').value, '240.00');
  assert.match(screen.receiveLink({ section: 'review', entry: '2' }), /Review a transaction.*Maple Coffee/);
  assert.match(screen.receiveLink({ section: 'review', entry: '4' }), /Review a transaction.*Northstar Studio.*counts toward June income/);
  screen.actions.get('Back to Sample household').onPress();
  assert.match(screen.render(), /Back to signup screen/);
  assert.match(screen.receiveLink({ section: 'review', entry: '4' }), /Review a transaction.*Northstar Studio/);
  screen.actions.get('Back to Sample household').onPress();
  screen.render();
  screen.actions.get('Reset sample').onPress();
  screen.render();
  assert.match(screen.render(), /Back to signup screen.*Sample restored.*Categorize a purchase/);
  assert.deepEqual(screen.calls, [['setParams', { section: undefined, entry: undefined, limit: undefined, basket: undefined, monthly: undefined, paid: undefined }]]);
});

test('invalid or repeated native preview parameters use the same defaults as the web preview', () => {
  const screen = view('components/sample/NativeSampleHousehold.tsx', {
    params: { section: ['review', 'budget'], entry: '2', from: ['sign-in', 'sign-up'] },
  });
  assert.match(screen.render(), /Exit sample.*Sample household/);
  for (const entry of ['invalid', ['2', '4']]) {
    assert.match(screen.receiveLink({ section: 'review', entry }), /Review a transaction.*Cove Market/);
  }
  for (const limit of ['invalid', ['Dining', 'Groceries']]) {
    assert.match(screen.receiveLink({ section: 'budget', limit }), /June budget.*Category limits/);
    assert.equal(screen.fields.size, 0);
  }
  const goal = view('components/sample/NativeSampleHousehold.tsx', { params: { section: 'goal', monthly: ['20000', '40000'] } });
  assert.match(goal.render(), /4 months at this pace/);
  assert.match(goal.receiveLink({ section: 'goal', monthly: '80000' }), /2 months at this pace/);
  assert.match(goal.receiveLink({ section: 'goal', monthly: ['20000', '40000'] }), /2 months at this pace/);
});

test('native category review previews a refund against the current limits, without counting it twice or changing cash flow', () => {
  const screen = view('components/sample/NativeSampleHousehold.tsx', {
    params: { section: 'budget', basket: '1' }, width: 320, fontScale: 1.65, platform: 'android',
  });
  const action = (match) => [...screen.actions].find(([label]) => match.test(label));

  screen.render();
  action(/^Groceries,/)[1].onPress();
  screen.render();
  screen.fields.get('Groceries limit (USD)').onChangeText('300');
  screen.render();
  screen.actions.get('Apply limit').onPress();
  screen.render();
  screen.actions.get('Back to Sample household').onPress();
  screen.render();
  screen.actions.get('Read the activity').onPress();
  screen.render();
  const refund = action(/^Field Supply, .*\+\$26\.00$/);
  refund[1].onPress();
  assert.match(screen.render(), /Review a transaction.*Field Supply.*\$26\.00/);
  assert.ok(screen.classes.some((value) => value?.includes('text-[25px] leading-8')));
  const grocery = action(/^Groceries, after applying,/);
  assert.match(grocery[0], /\$403\.58 of \$300\.00 · over limit/);
  const current = action(/^Shopping, current category,/);
  assert.match(current[0], /\$117\.28 of \$225\.00/);
  assert.equal(current[1].disabled, true);
  assert.equal([...screen.actions.keys()].filter((label) => /after applying|current category/.test(label)).length, sample.sampleLimits.length);
  action(/^Subscriptions, after applying,/);
  assert.match(action(/^Subscriptions, after applying,/)[0], /\$15\.01 net credit/);
  grocery[1].onPress();
  assert.match(screen.render(), /Field Supply categorized as Groceries\. \$403\.58 of \$300\.00 in Groceries\. \$531\.90 left in planned categories/);
  action(/^Field Supply, .*\+\$26\.00$/)[1].onPress();
  screen.render();
  assert.match(action(/^Groceries, current category,/)[0], /\$403\.58 of \$300\.00/);
  assert.match(action(/^Shopping, after applying,/)[0], /\$117\.28 of \$225\.00/);

  screen.actions.get('Back to June activity').onPress();
  screen.render();
  screen.actions.get('Back to Sample household').onPress();
  screen.render();
  action(/^See cash flow,/)[1].onPress();
  const cashFlow = screen.render();
  assert.match(cashFlow, /Net cash flow\$3,732\.90/);
  assert.match(cashFlow, /Net spending\$2,763\.10/);
  assert.equal(sample.sampleRows()[10].category, 'Shopping');
});

test('an email-only phone can set a Mintea password for an existing web account without creating another one', async () => {
  for (const platform of ['ios', 'android']) {
    const invite = 'a'.repeat(64);
    const calls = [];
    const auth = {
      resumeInvite: (token) => calls.push(['invite', token]),
      setPasswordResetDraft: (address) => calls.push(['draft', address]),
      requestPasswordReset: async (...args) => calls.push(['reset', ...args]),
      signUp: () => assert.fail('Setup must not create an account.'),
      signInWithProvider: () => assert.fail('This build has no native browser provider.'),
    };
    const signIn = view('app/(auth)/sign-in.tsx', { platform, auth, params: { invite }, width: 320, height: 530 });
    signIn.render();
    signIn.fields.get('Password').onChangeText('do-not-carry');
    signIn.fields.get('Email address').onChangeText(' web@example.test ');
    signIn.render();
    signIn.actions.get('Used Google on the web?').onPress();
    signIn.render();
    assert.equal(signIn.fields.get('Password').value, '');
    assert.deepEqual(calls, [['invite', invite], ['draft', 'web@example.test']]);
    const params = { setup: 'google', resume: 'family' };
    assert.deepEqual(signIn.calls, [['push', { pathname: '/(auth)/forgot-password', params }]]);
    const request = view('app/(auth)/forgot-password.tsx', { platform, params, auth: {
      ...auth, resumedInvite: invite, passwordResetDraft: 'web@example.test',
    } });
    assert.match(request.render(), /Set a Mintea password.*existing Mintea account.*Google password stays the same/);
    assert.deepEqual([...request.fields.keys()], ['Email address']);
    assert.equal(calls.some(([name]) => name === 'reset'), false);
    await request.actions.get('Send reset link').onPress();
    assert.deepEqual(calls.at(-1).slice(0, 3), ['reset', 'web@example.test', invite]);
    assert.ok(calls.at(-1)[3] instanceof AbortSignal);
    assert.match(request.render(), /Check your inbox.*If a Mintea account uses.*on this device/);
    assertAuthResources(request);
  }
});

test('Google-enabled builds retain direct provider sign-in and web setup does not claim a native provider', async () => {
  for (const platform of ['web', 'android', 'ios']) {
    const options = { platform, auth: { providers: platform === 'ios' ? ['google', 'apple'] : ['google'] } };
    const form = view('app/(auth)/sign-in.tsx', options);
    form.render();
    assert.equal(form.actions.has('Used Google on the web?'), false);
    assert.equal(form.actions.has('Previously used Google?'), false);
    assert.ok(form.actions.has('Continue with Google'));
    if (platform === 'web') {
      const signup = view('app/(auth)/sign-in.tsx', { ...options, params: { mode: 'sign-up' } });
      assert.match(await settleSignupCheck(signup), /Create your account/);
      assert.equal(signup.actions.has('Continue with Google'), false);
    }
  }
});

test('email-only Web sign-in offers password setup for existing Google users', async () => {
  const addresses = [];
  const previousAttempts = [];
  const screen = view('app/(auth)/sign-in.tsx', { platform: 'web', auth: {
    providers: [], setPasswordResetDraft: (address) => addresses.push(address),
    cancelWebSignIn: () => previousAttempts.push('cancel'), resumeInvite() {},
  } });
  screen.render();
  assert.equal(screen.actions.has('Continue with Google'), false);
  assert.ok(screen.actions.has('Sign in'));
  screen.fields.get('Email address').onChangeText('existing@example.test');
  screen.render();
  screen.actions.get('Previously used Google?').onPress();
  assert.deepEqual(previousAttempts, ['cancel']);
  assert.deepEqual(addresses, ['existing@example.test']);
  assert.deepEqual(screen.calls, [['push', { pathname: '/(auth)/forgot-password', params: { setup: 'google' } }]]);
  const resets = [];
  const help = view('app/(auth)/forgot-password.tsx', {
    platform: 'web', params: screen.calls[0][1].params, auth: {
      providers: [], passwordResetDraft: addresses[0], setPasswordResetDraft() {},
      requestPasswordReset: async address => resets.push(address),
      signUp: () => assert.fail('Password setup cannot create a new account'),
    },
  });
  assert.match(help.render(), /Set a Mintea password.*in this browser.*existing Mintea account.*Google password stays the same/);
  assert.deepEqual([...help.fields.keys()], ['Email address']);
  assert.deepEqual(resets, []);
  await help.actions.get('Send reset link').onPress();
  assert.deepEqual(resets, ['existing@example.test']);
  assert.match(help.render(), /Check your inbox.*in this browser/);
  const ordinary = view('app/(auth)/forgot-password.tsx', { platform: 'web', params: { setup: 'google' } });
  assert.match(ordinary.render(), /Reset your password/);
  assert.doesNotMatch(ordinary.render(), /Google password/);
});


test('web account invitation opens a blank manual reset form without reusing Family or sign-in context', async () => {
  const resets = [];
  const params = { setup: 'account-invite', resume: 'family-switch', status: 'switch-account', email: 'fragment@example.test' };
  const request = view('app/(auth)/forgot-password.tsx', {
    platform: 'web', params, auth: {
      passwordResetDraft: 'previous@example.test', setPasswordResetDraft() {}, resumedInvite: 'previous-family-token',
      requestPasswordReset: async (...args) => resets.push(args),
    },
  });
  const setup = request.render();
  assert.match(setup, /Set a Mintea password.*email that received the invitation.*in this browser/);
  assert.doesNotMatch(setup, /fragment@example|previous@example|Family/);
  assert.deepEqual(resets, []);
  assert.equal(request.fields.get('Email address').value, '');
  await request.actions.get('Send reset link').onPress();
  assert.deepEqual(resets, []);
  request.fields.get('Email address').onChangeText(' entered@example.test ');
  request.render();
  await request.actions.get('Send reset link').onPress();
  assert.equal(resets.length, 1);
  assert.deepEqual(resets[0].slice(0, 2), ['entered@example.test', null]);
  assert.ok(resets[0][2] instanceof AbortSignal);
  assert.match(request.render(), /Check your inbox.*in this browser/);
  request.actions.get('Back to sign in').onPress();
  assert.deepEqual(request.calls, [['dismissTo', { pathname: '/(auth)/sign-in' }]]);

  const authenticated = view('app/(auth)/forgot-password.tsx', {
    platform: 'web', params, auth: { session: { user: { id: 'reader', email: 'active@example.test' } },
      requestPasswordReset: () => assert.fail('A saved sign-in cannot request an invitation reset') },
  });
  assert.doesNotMatch(authenticated.render(), /email that received the invitation/);
  assert.equal(authenticated.fields.has('Email address'), false);
  assert.equal(authenticated.actions.has('Send reset link'), false);
});

test('no signup entry collects credentials before market and adult approval, including deep links and status failures', async () => {
  for (const platform of ['web', 'ios', 'android']) {
    for (const available of [null, false, true]) {
      const decisions = [];
      const pending = Promise.withResolvers();
      const screen = view('app/(auth)/sign-in.tsx', { platform, params: { mode: 'sign-up', invite: 'f'.repeat(64) },
        readRegistration: async () => available,
        beginRegistration: (market, adult) => { decisions.push([market, adult]); return pending.promise; },
        auth: { providers: ['google', 'apple'] },
      });
      screen.render();
      assert.equal(screen.fields.size, 0);
      await Promise.resolve();
      const page = screen.render();
      assertAuthResources(screen);
      assert.deepEqual([...screen.fields.keys()], []);
      for (const label of ['Create account', 'Sign in with Apple', 'Continue with Google']) assert.equal(screen.actions.has(label), false);
      if (available !== true) {
        assert.match(page, available === false ? /New accounts are paused/ : /Check signup availability/);
        assert.equal(screen.actions.has(usMarket), false);
        assert.deepEqual(decisions, []);
        continue;
      }
      assert.match(page, /Québec isn’t included/);
      assert.match(page, /Service providers outside Canada.*written policies and practices.*Privacy and Security Lead.*Privacy policy → Privacy contact/);
      assert.deepEqual(decisions, []);
      screen.actions.get('Somewhere else or I’m unsure').onPress();
      assert.match(screen.render(), /can’t offer a new account/);
      assert.equal(screen.actions.has('Continue with email'), false);
      screen.actions.get('Canada outside Québec').onPress();
      screen.render();
      assert.equal(screen.actions.get('Continue with email').disabled, true);
      await screen.actions.get('Continue with email').onPress();
      assert.equal(decisions.length, 0);
      screen.actions.get(adultLabel).onPress();
      screen.render();
      const confirm = screen.actions.get('Continue with email').onPress;
      const request = confirm();
      await confirm();
      screen.render();
      assert.equal(screen.fields.size, 0);
      assert.deepEqual(decisions, [['CA-excluding-QC', true]]);
      pending.resolve(null);
      await request;
      assert.match(screen.render(), /couldn’t confirm availability/);
      assert.equal(screen.fields.size, 0);
    }
  }
});

test('a signup ticket stays in memory, reaches only the password submission and expires with the form', async () => {
  const args = [];
  const ticket = '00000000-0000-4000-8000-111111111111';
  const screen = view('app/(auth)/sign-in.tsx', { platform: 'web', params: { mode: 'sign-up' },
    beginRegistration: async () => ticket,
    auth: { signUp: async (...call) => { args.push(call); return { status: 'confirmation-required' }; } },
  });
  assert.doesNotMatch(await settleSignupCheck(screen), new RegExp(ticket));
  screen.fields.get('Email address').onChangeText('reader@example.test');
  screen.fields.get('Create password').onChangeText('fictional password');
  screen.render();
  assert.equal(screen.expiryTimers.size, 1);
  [...screen.expiryTimers.values()][0]();
  assert.match(screen.render(), /signup check expired/);
  assert.equal(screen.fields.size, 0);
  await settleSignupCheck(screen);
  assert.equal(screen.fields.get('Create password').value, '');
  screen.fields.get('Create password').onChangeText('fictional password');
  screen.render();
  await screen.actions.get('Create account').onPress();
  assert.equal(args.length, 1);
  assert.equal(args[0][2], ticket);
  assert.doesNotMatch(JSON.stringify(screen.calls), new RegExp(ticket));
  assert.match(screen.render(), /Check your inbox/);
});

test('the held build routes old Family sign-in and signup continuations to a clean notice before credentials', async () => {
  const token = 'd'.repeat(64);
  for (const platform of ['web', 'android', 'ios']) {
    for (const route of [{ '#': 'token=' + token }, { invite: token }, { resume: 'family' }, { resume: 'family-switch' }]) {
      let checks = 0;
      const screen = view('app/(auth)/sign-in.tsx', { platform, params: { ...route, mode: 'sign-up' },
        familyScope: launchFamily, readRegistration: async () => { checks++; return true; } });
      screen.render();
      assert.deepEqual(screen.calls, [['redirect', '/family/accept']]);
      assert.equal(screen.fields.size, 0);
      assert.equal(checks, 0);
    }
  }
});
