import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { createElement, Fragment } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

import * as commands from '../apps/mintea/lib/workspaceCommands.ts';
import { destinationHref, destinations, profileIdentityHref, tools } from '../apps/mintea/lib/appDestinations.ts';
import * as webRecovery from '../apps/mintea/lib/webSignInRecovery.ts';
import * as searchStyles from '../apps/mintea/lib/searchFieldStyles.ts';
import * as drafts from '../apps/mintea/components/settings/settingsDrafts.ts';
import * as catalog from '../apps/mintea/components/settings/settingsCatalog.ts';
import * as mutations from '../apps/mintea/components/settings/settingsMutations.ts';
import * as webFocus from '../apps/mintea/components/settings/webSettingsFocus.ts';
import * as nativeFocus from '../apps/mintea/components/settings/nativeSettingsFocus.ts';

const require = createRequire(import.meta.url);
const { TabRouter, CommonActions } = require('expo-router/build/react-navigation/routers');

function load(path, resolve, frames = {}) {
  const { outputText } = ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  const exports = {};
  new Function('require', 'exports', 'requestAnimationFrame', 'cancelAnimationFrame', outputText)(
    resolve, exports, frames.request, frames.cancel,
  );
  return exports;
}

const pass = ({ children }) => children;
const empty = () => null;
const compactBreakpoint = { BREAKPOINTS: { md: 768 } };
const tabOptions = { routeNames: destinations.map(({ route }) => route), routeParamList: {}, routeGetIdList: {} };

function editor(initial, save) {
  const current = { profile: initial, online: true };
  const buttons = new Map();
  const fields = new Map();
  const calls = [];
  const refreshes = [];
  const settlements = [];
  const states = [];
  let index;
  const state = (initial) => {
    const slot = index++;
    if (!(slot in states)) states[slot] = initial;
    return [states[slot], (value) => { states[slot] = value; }];
  };
  const modules = {
    react: { ...require('react'), useState: state },
    'react-native': { Platform: { OS: 'web' }, Text: pass, View: pass, Pressable: pass,
      useWindowDimensions: () => ({ width: 390, fontScale: 1 }) },
    '@expo/vector-icons/Ionicons': { __esModule: true, default: empty },
    '@tanstack/react-query': {
      onlineManager: { isOnline: () => current.online },
      useQuery: () => ({ data: current.profile, isSuccess: true }),
      useQueryClient: () => ({ async invalidateQueries(filters) { refreshes.push(filters?.queryKey); } }),
      useIsMutating: () => 0,
      useMutation: (options) => {
        const [status, setStatus] = state({});
        return { ...status, reset: () => setStatus({}), async mutate(input, completion) {
          assert.equal(options.networkMode, 'always');
          assert.equal(options.retry, false);
          try {
            const data = await options.mutationFn(input);
            await options.onSuccess(data, input);
            setStatus({ data, isSuccess: true });
            if (current.formMounted !== false) completion?.onSuccess(data);
          } catch (error) {
            options.onError(error);
            setStatus({ error, isError: true });
          }
        } };
      },
    },
    '@mintea/core': {
      getDeviceTimeZone: () => 'UTC', isValidTimeZone: () => true,
      profileQuery: () => 'profile', queryKeys: { profile: ['profile'], family: ['family'] },
      updateDisplayName: async (_, reviewed, name) => {
        calls.push(['name', reviewed, name]);
        return save('name', reviewed, name);
      },
      setReportingTimezone: async (_, reviewed, zone) => {
        calls.push(['timezone', reviewed, zone]);
        return save('timezone', reviewed, zone);
      },
    },
    '../../lib/auth': { useAuth: () => ({ client: {}, session: { user: { id: current.profile.id } } }) },
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../overview/MonthlyCards': { LeafContours: empty },
    '../ui': {
      Button: (props) => { buttons.set(props.label, props); return props.label; },
      Field: (props) => { fields.set(props.label, props); return null; },
      Card: pass, Divider: empty, Skeleton: empty, ErrorNotice: ({ message }) => message,
    },
    './SettingsLinks': { SettingsDisclosure: ({ children, expanded, label }) => expanded
      ? typeof children === 'function' ? children(() => settlements.push(label)) : children : null, SettingsLinks: empty, SettingsHeading: pass },
    './SessionSettings': { SessionSettings: pass },
    './settingsCatalog': catalog,
    './HouseholdPlanSettings': { HouseholdPlanSettings: empty },
    './settingsDrafts': drafts,
  };
  const { ProfileSettings } = load('../apps/mintea/components/settings/ProfileSettings.tsx', (module) => modules[module] ?? require(module));
  return {
    current, calls, buttons, fields, refreshes, settlements,
    render(props) {
      index = 0;
      buttons.clear();
      fields.clear();
      return renderToStaticMarkup(createElement(ProfileSettings, props));
    },
  };
}

const profile = { id: 'reader', household_id: 'home', display_name: 'Original name', updated_at: 'before', timezone: 'UTC' };

test('a name draft stays open offline, refreshes after conflict, and needs review before saving again', async () => {
  const view = editor(profile, (_, reviewed) => reviewed.updated_at === 'after');
  const props = { topic: 'name', nameDraft: { value: 'My draft', profile }, onNameDraft: (next) => { props.nameDraft = next; } };
  view.current.online = false;
  view.render(props);
  await view.buttons.get('Save name').onPress();
  assert.deepEqual(view.calls, []);
  assert.match(view.render(props), /Connect to save your name/);
  assert.equal(view.fields.get('Display name').value, 'My draft');

  view.current.online = true;
  await view.buttons.get('Save name').onPress();
  assert.deepEqual(view.calls, [['name', profile, 'My draft']]);
  assert.deepEqual(view.settlements, []);
  assert.deepEqual(view.refreshes.at(-1), ['profile']);
  view.current.profile = { ...profile, display_name: 'Other editor', updated_at: 'after' };
  assert.match(view.render(props), /The saved name is now “Other editor”/);
  assert.equal(view.buttons.get('Save name').disabled, true);
  view.buttons.get('Keep my draft').onPress();
  view.render(props);
  assert.equal(view.fields.get('Display name').value, 'My draft');
  assert.equal(view.buttons.get('Save name').disabled, false);
  await view.buttons.get('Save name').onPress();
  assert.equal(view.calls.at(-1)[1].updated_at, 'after');
  assert.equal(props.nameDraft, undefined);
  assert.equal(view.settlements.length, 1);
});

test('clearing a display name requires confirming removal and keeps the reviewed write preconditions', async () => {
  const view = editor(profile, () => true);
  const props = { topic: 'name', onNameDraft: (next) => { props.nameDraft = next; } };
  view.render(props);
  assert.equal(view.buttons.get('Save name').disabled, true);
  assert.match(view.fields.get('Display name').description, /Clear the field to remove your name.*still see your sign-in email/);
  view.fields.get('Display name').onChangeText('  ');
  assert.deepEqual(view.calls, []);
  view.render(props);
  assert.equal(view.buttons.get('Remove name').disabled, false);
  await view.buttons.get('Remove name').onPress();
  assert.deepEqual(view.calls, [['name', { id: profile.id, household_id: profile.household_id,
    updated_at: profile.updated_at, display_name: profile.display_name }, '  ']]);
  assert.equal(props.nameDraft, undefined);
  view.current.profile = { ...profile, display_name: null };
  assert.match(view.render(props), /Display name removed/);
  assert.match(view.fields.get('Display name').description, /Family members can see this name and your sign-in email/);
  assert.equal(view.buttons.get('Save name').disabled, true);
});

test('removing a display name writes null to the exact reviewed profile', async () => {
  const { updateDisplayName } = load('../packages/core/src/db/session.ts', () => ({}));
  let request;
  const client = createClient('https://local.example.test', 'test-key', {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
    global: { fetch: async (url, init) => {
      request = new Request(url, init);
      return Response.json([{ id: profile.id }]);
    } },
  });
  assert.equal(await updateDisplayName(client, profile, '  '), true);
  assert.equal(request.method, 'PATCH');
  assert.deepEqual(await request.json(), { display_name: null });
  assert.deepEqual(Object.fromEntries(new URL(request.url).searchParams), {
    id: 'eq.reader', household_id: 'eq.home', updated_at: 'eq.before', select: 'id',
  });
});

test('a household change with an identical time zone requires discarding the previous household draft', () => {
  const view = editor({ ...profile, household_id: 'new-household' }, () => assert.fail('Old household draft submitted'));
  const props = { topic: 'timezone', timeZoneDraft: { value: 'America/Chicago', profile },
    onTimeZoneDraft: (next) => { props.timeZoneDraft = next; } };
  assert.match(view.render(props), /draft belongs to your previous household/);
  assert.equal(view.fields.has('City or time zone'), false);
  assert.equal(view.buttons.has('Save time zone'), false);
  view.buttons.get('Discard draft').onPress();
  assert.equal(props.timeZoneDraft, undefined);
  view.render(props);
  assert.equal(view.fields.has('City or time zone'), true);
});

test('a profile save that settles after leaving the form clears only its submitted draft', async () => {
  for (const [topic, draftKey, setterKey, button, values] of [
    ['name', 'nameDraft', 'onNameDraft', 'Save name', ['My draft', 'New draft']],
    ['timezone', 'timeZoneDraft', 'onTimeZoneDraft', 'Save time zone', ['America/Chicago', 'America/Toronto']],
  ]) {
    const reply = Promise.withResolvers();
    const view = editor(profile, () => reply.promise);
    const submitted = { value: values[0], profile };
    const props = { topic, [draftKey]: submitted,
      [setterKey]: (next, expected) => {
        assert.equal(expected, submitted);
        if (props[draftKey] === expected) props[draftKey] = next;
      } };
    view.render(props);
    const saving = view.buttons.get(button).onPress();
    view.current.formMounted = false;
    const newer = { value: values[1], profile };
    props[draftKey] = newer;
    reply.resolve(true);
    await saving;
    assert.equal(props[draftKey], newer);
    assert.deepEqual(view.settlements, []);
  }
});

test('the phone compare-and-set request posts both labels in the body and sanitizes provider errors', async () => {
  const { updatePlaidItemPhone } = load('../packages/core/src/db/accounts.ts', () => ({}));
  const prior = '+14155550100';
  const next = '+14155550101';
  let request;
  const client = createClient('https://local.example.test', 'test-key', {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
    global: { fetch: async (url, init) => {
      request = new Request(url, init);
      return new Response(JSON.stringify({ code: '22023', message: next }), { status: 400 });
    } },
  });
  await assert.rejects(updatePlaidItemPhone(client,
    { id: 'bank', owner_user_id: 'reader', household_id: 'home', plaid_phone_number: prior }, next),
  /^Error: The phone label couldn’t be saved\. Try again\.$/);
  assert.equal(request.method, 'POST');
  assert.equal(new URL(request.url).search, '');
  assert.ok(request.url.endsWith('/rpc/set_reviewed_plaid_phone'));
  assert.deepEqual(await request.json(), {
    p_item_id: 'bank', p_owner_id: 'reader', p_household_id: 'home', p_expected_phone: prior, p_phone: next,
  });
});

test('Settings returns to the previous tab and scopes retained drafts to the verified reader', (t) => {
  let searchFieldClasses;
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {
    addEventListener: empty, removeEventListener: empty,
  } });
  t.after(() => { delete globalThis.window; });
  const auth = { queryViewer: 'alex', sessionScope: {}, canChangeSignInEmail: true, retainingSession: false };
  const params = { section: 'profile' };
  const fields = new Map();
  const buttons = new Map();
  const results = new Map();
  const visits = [];
  const panels = {};
  const dimensions = { width: 320, height: 530, fontScale: 1 };
  const slots = [];
  let hook;
  let saving = false;
  let bankWritePending = false;
  let exitPending = false;
  let routeEffects;
  let focused = true;
  const focusEvents = [];
  const identityAction = {
    focus: () => focusEvents.push('focus'),
    querySelector: () => null, closest: () => null,
    scrollIntoView: () => focusEvents.push('reveal'),
  };
  const planTrigger = {
    focus: () => focusEvents.push('plan focus'),
    scrollIntoView: () => focusEvents.push('plan reveal'),
  };
  const planContainer = {
    querySelector(selector) {
      assert.equal(selector, '[aria-expanded="true"]', 'pricing search should focus the disclosure before a purchase option');
      return planTrigger;
    },
  };
  let tabState;
  let tabs;
  const tabNavigation = {
    getState: () => tabState,
    isFocused: () => tabState.routes[tabState.index].name === 'settings',
    dispatch(action) {
      assert.equal(action.target, tabState.key);
      tabState = tabs.getStateForAction(tabState, action, tabOptions);
      assert.ok(tabState);
    },
  };
  function useState(initial) {
    const n = hook++;
    if (!(n in slots)) slots[n] = initial;
    return [slots[n], (update) => { slots[n] = typeof update === 'function' ? update(slots[n]) : update; }];
  }
  const modules = {
    react: {
      Fragment, useState, useEffect: (effect) => { routeEffects?.push(effect); },
      useId: () => 'results', useCallback: (fn) => fn, useRef: (current) => ({ current }),
    },
    'react-native': {
      Platform: { OS: 'web' }, useWindowDimensions: () => dimensions,
      Keyboard: { dismiss: empty },
      AccessibilityInfo: { sendAccessibilityEvent: (node, action) => {
        assert.ok(node === identityAction || node === planTrigger);
        focusEvents.push(node === planTrigger ? `plan ${action}` : action);
      } },
      Text: pass, ScrollView: ({ children, ref }) => {
        if (ref) ref.current = { scrollTo: () => focusEvents.push('scroll'), getScrollableNode: empty };
        return createElement('section', null, children);
      }, View: (props) => {
        if (props.testID === 'settings-search-field') searchFieldClasses = props.className;
        return props.children;
      },
      TextInput: (props) => { fields.set(props.accessibilityLabel, props); return props.accessibilityLabel; },
      Pressable: (props) => { buttons.set(props.accessibilityLabel, props); return props.children; },
    },
    'expo-router': {
      Tabs: Object.assign(({ children }) => children, { Screen: empty }),
      useIsFocused: () => focused, useLocalSearchParams: () => params,
      useNavigation: () => tabNavigation,
      useRouter: () => ({ setParams: (next) => Object.assign(params, next), navigate: (path) => visits.push(path) }),
    },
    'expo-router/react-navigation': { CommonActions, useNavigationState: (select) => tabState && select(tabState) },
    '@expo/vector-icons/Ionicons': { __esModule: true, default: empty },
    '@tanstack/react-query': { useIsMutating: (filters) => filters === mutations.settingsNavigationBlockingMutations
      ? Number(exitPending) : Number(saving || bankWritePending || exitPending) },
    '../../lib/auth': { useAuth: () => auth },
    '../../lib/appDestinations': { destinations },
    '../../lib/breakpoints': { ...compactBreakpoint, useBreakpoint: () => ({ isCompact: dimensions.width < 768 }) },
    '../../lib/workspaceCommands': commands,
    '../../lib/searchFieldStyles': searchStyles,
    '../../lib/webSignInRecovery': webRecovery,
    '../../lib/routeModal': { useRememberRouteModal: empty },
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../../components/ui': { Screen: ({ children, header }) => createElement(Fragment, null, header, children),
      Title: pass, Card: pass, Divider: empty, DecorativeIcon: empty },
    '../../components/settings/settingsCatalog': catalog,
    '../../components/settings/settingsDrafts': drafts,
    '../../components/settings/settingsMutations': mutations,
    '../../components/settings/nativeSettingsFocus': nativeFocus,
    '../../components/settings/webSettingsFocus': webFocus,
    '../../components/settings/ProfileSettings': { ProfileSettings: (props) => {
      panels.profile = props;
      if (props.topic === 'identity') props.targetRef(identityAction);
      if (props.topic === 'household-plan') props.targetRef(modules['react-native'].Platform.OS === 'web' ? planContainer : planTrigger);
      return null;
    } },
    '../../components/settings/BankSettings': { BankSettings: (props) => { panels.banks = props; return null; } },
    '../../components/settings/AccessSettings': { AccessSettings: (props) => { panels.access = props; return 'Account controls'; } },
    '../../components/settings/SettingsLinks': { SettingsRow: (props) => { results.set(props.label, props); return props.detail; } },
  };
  const resolve = (id) => modules[id] ?? require(id);
  // Keyboard resize effects have a separate Android harness below.
  modules['../../lib/useUnobscuredWindowHeight'] = { useUnobscuredWindowHeight: (_width, height) => height };
  const { default: Settings } = load('../apps/mintea/app/(tabs)/settings.tsx', resolve);
  const { default: TabsLayout } = load('../apps/mintea/app/(tabs)/_layout.tsx', (id) => ({
    'react/jsx-runtime': require('react/jsx-runtime'),
    '../../components/RequireAuth': { RequireAuth: pass },
    '../../components/navigation/WorkspaceSearch': { WorkspaceSearchProvider: pass },
  }[id] ?? modules[id] ?? {}));
  const workspace = Settings();
  const render = () => {
    hook = 0;
    buttons.clear();
    results.clear();
    return renderToStaticMarkup(workspace);
  };
  const renderWithEffects = () => {
    routeEffects = [];
    render();
    for (const effect of routeEffects) effect();
    routeEffects = undefined;
  };
  render();
  assert.equal(buttons.has('Review 1 draft'), false);
  assert.equal(panels.profile.hasDrafts, false);
  for (const platform of ['ios', 'web', 'android']) {
    modules['react-native'].Platform.OS = platform;
    const tabsScreen = TabsLayout().props.children.type().props.children;
    tabs = TabRouter(tabsScreen.props);
    tabState = tabs.getRehydratedState({ routes: [{ name: 'settings' }] }, tabOptions);
    assert.doesNotMatch(render(), /Back to/);

    const open = (name, params) => { tabState = tabs.getStateForAction(tabState, CommonActions.navigate(name, params), tabOptions); };
    open('reports', { currency: 'CAD' });
    const previous = tabState.routes[tabState.index];
    const priorDepth = tabState.history.length;
    open('settings', profileIdentityHref.params);
    assert.match(render(), /^Back to Reports<section>Settings/);
    // Both iOS deletion-review shortcuts push the existing bank destination
    // with a return marker. Consuming the task must leave that marker intact.
    for (const [extra, expected] of [
      [{ fromDeletionReview: '1' }, platform === 'ios' ? 'connections' : null],
      [{ fromDeletionReview: ['1', '1'] }, null],
      [{ fromDeletionReview: '0' }, null],
      [{ fromDeletionReview: '1', accountId: 'unrelated' }, null],
      [{ accountId: '' }, null],
      [{ fromDeletionReview: undefined, accountId: undefined }, 'connections'],
      [{}, 'connections'],
    ]) {
      Object.assign(params, { section: 'banks', task: 'connections' }, extra);
      renderWithEffects();
      render();
      assert.equal(panels.banks.topic, expected, platform + ' bank destination ' + JSON.stringify(extra));
      assert.deepEqual(params, { section: 'banks', task: undefined, ...extra });
      for (const key of Object.keys(extra)) delete params[key];
      panels.banks.onTopic(null);
    }
    // An explicit Profile shortcut reveals the account once. A subpage
    // taking focus, then returning with Back, must leave the panel alone.
    for (let visit = 0; visit < 2; visit++) {
      focusEvents.length = 0;
      Object.assign(params, profileIdentityHref.params);
      renderWithEffects();
      renderWithEffects();
      assert.equal(params.task, undefined);
      assert.equal(params.section, 'profile');
      assert.deepEqual(focusEvents, platform === 'web' ? ['focus', 'reveal'] : ['focus']);
      focusEvents.length = 0;
      focused = false;
      renderWithEffects();
      focused = true;
      renderWithEffects();
      renderWithEffects();
      assert.deepEqual(focusEvents, []);
    }
    focusEvents.length = 0;
    Object.assign(params, commands.searchWorkspaceCommands('Mintea pricing', platform !== 'web')[0].href.params);
    renderWithEffects();
    renderWithEffects();
    assert.equal(panels.profile.topic, 'household-plan');
    assert.equal(params.task, undefined);
    assert.deepEqual(focusEvents, platform === 'web' ? ['plan focus', 'plan reveal'] : ['plan focus']);
    const back = buttons.get('Back to Reports');
    assert.equal(back.disabled, false);
    if (platform === 'web') assert.equal(tabState.history.length, priorDepth + 1);
    dimensions.width = 768;
    assert.doesNotMatch(render(), /Back to Reports/);
    dimensions.width = 320;
    exitPending = true;
    render();
    const disabledBack = buttons.get('Back to Reports');
    assert.equal(disabledBack.disabled, true);
    disabledBack.onPress();
    assert.equal(tabState.routes[tabState.index].name, 'settings');
    exitPending = false;

    render();
    buttons.get('Back to Reports').onPress();
    assert.equal(tabState.routes[tabState.index], previous);
    assert.deepEqual(tabState.routes[tabState.index].params, { currency: 'CAD' });
    back.onPress();
    assert.equal(tabState.routes[tabState.index], previous);
    tabState = undefined;
    render();
    if (platform !== 'web') {
      const minimum = platform === 'ios' ? 44 : 48;
      const search = fields.get('Search settings');
      // The editable area sits inside two 2 pt borders on iOS. Check the
      // larger input box separately from the section buttons.
      assert.ok(search.className.split(' ').includes(`${platform}:min-h-[48px]`));
      for (const section of ['Profile', 'Banks', 'Tools', 'Access']) {
        assert.ok(buttons.get(section).className.split(' ').includes(`${platform}:min-h-[${minimum}px]`), section);
      }
    }
    fields.get('Search settings').onChangeText('hide balances');
    render();
    assert.match(searchFieldClasses, /\bborder-field-outline\b/);
    assert.ok(fields.get('Search settings').className.includes(searchStyles.searchInputFocus));
    assert.ok(buttons.get('Clear settings search').className.includes(searchStyles.searchControlFocus));
    results.get('Overview privacy').onPress();
    assert.deepEqual(visits.at(-1), { pathname: '/(tabs)/dashboard', params: { task: 'overview-privacy' } });
    fields.get('Search settings').onChangeText('');
  }
  modules['react-native'].Platform.OS = 'web';
  render();
  for (const title of ['Profile', 'Banks', 'Tools', 'Access']) {
    assert.match(buttons.get(title).className, /basis-\[46%\]/);
    assert.match(buttons.get(title).className, /web:motion-safe:transition-colors/);
    assert.match(buttons.get(title).className, /focus-visible:ring-2/);
    assert.equal(buttons.get(title).accessibilityState.selected, title === 'Profile');
  }
  const scrolls = [];
  const decision = { scrollIntoView: (options) => scrolls.push(options) };
  panels.profile.revealSession(decision);
  buttons.get('Access').onPress();
  Object.assign(dimensions, { width: 667, height: 375 });
  render();
  panels.access.revealSession(decision);
  // At 320 × 530 the two-row section bar left only 229px for a 257px
  // switch confirmation. The header must be able to move with the panel.
  for (const [width, height, fontScale] of [
    [320, 530, 1], [320, 568, 1], [360, 520, 1], [390, 650, 1.25],
    [640, 260, 1], [667, 375, 1], [320, 530, 2], [1280, 260, 1],
  ]) {
    Object.assign(dimensions, { width, height, fontScale });
    const page = render();
    assert.match(page, /<section>SettingsSearch settings.*Account controls<\/section>/, `${width} × ${height} at ${fontScale}`);
    assert.equal(page.match(/<section>/g).length, 1);
    fields.get('Search settings').onChangeText('logout');
    const search = render();
    assert.match(search, /<section>SettingsSearch settings/);
    assert.equal(search.match(/<section>/g).length, 1);
    fields.get('Search settings').onChangeText('');
  }
  Object.assign(dimensions, { width: 390, height: 844, fontScale: 1 });
  assert.match(render(), /SettingsSearch settings.*<section>.*Account controls<\/section>/);
  Object.assign(dimensions, { width: 667, height: 375, fontScale: 1 });
  render();
  assert.deepEqual(scrolls, Array(2).fill({ block: 'nearest', inline: 'nearest' }));

  const settingsLink = destinationHref(tools.find(({ route }) => route === 'settings'));
  for (const [width, height, fontScale] of [[320, 530, 2], [1280, 740, 1]]) {
    Object.assign(dimensions, { width, height, fontScale });
    render();
    buttons.get('Access').onPress();
    render();
    fields.get('Search settings').onChangeText('unrelated search');
    assert.match(render(), /No settings found/);
    if (typeof settingsLink !== 'string') Object.assign(params, settingsLink.params);
    renderWithEffects();
    render();
    assert.equal(fields.get('Search settings').value, '');
    assert.equal(buttons.get('Profile').accessibilityState.selected, true);
    assert.equal(panels.profile.topic, null);
    assert.equal(params.task, undefined);
  }

  buttons.get('Profile').onPress();
  render();
  panels.profile.onNameDraft({ value: 'Personal draft', profile });
  render();
  buttons.get('Banks').onPress();
  render();
  buttons.get('Review 1 draft').onPress();
  assert.match(render(), /1 draft/);
  assert.equal(panels.profile.topic, 'name');
  panels.profile.onTimeZoneDraft({ value: 'Pacific/Auckland', profile });
  saving = true;
  render();
  assert.equal(buttons.get('Review 2 drafts').disabled, true);
  assert.equal(buttons.get('Access').disabled, false);
  assert.equal(buttons.get('Profile').disabled, false);
  assert.equal(buttons.get('Banks').disabled, true);
  assert.equal(fields.get('Search settings').editable, true);
  fields.get('Search settings').onChangeText('logout');
  render();
  assert.equal(results.get('Sign out or switch account').disabled, false);
  fields.get('Search settings').onSubmitEditing({ nativeEvent: { text: 'logout' } });
  render();
  assert.equal(panels.access.topic, 'session');
  // A workspace command also works with a retained Settings search.
  fields.get('Search settings').onChangeText('unrelated search');
  params.task = 'session';
  renderWithEffects();
  render();
  assert.equal(fields.get('Search settings').value, '');
  assert.equal(panels.access.topic, 'session');
  assert.equal(params.task, undefined);
  saving = false;
  bankWritePending = true;
  render();
  assert.equal(buttons.get('Profile').disabled, false);
  assert.equal(buttons.get('Access').disabled, false);
  assert.equal(fields.get('Search settings').editable, true);
  fields.get('Search settings').onChangeText('log out of this phone');
  render();
  assert.equal(results.get('Sign out or switch account').disabled, false);
  fields.get('Search settings').onSubmitEditing({ nativeEvent: { text: 'log out of this phone' } });
  render();
  assert.equal(panels.access.topic, 'session');
  bankWritePending = false;
  exitPending = true;
  render();
  assert.equal(buttons.get('Profile').disabled, true);
  assert.equal(fields.get('Search settings').editable, false);
  exitPending = false;
  saving = false;
  render();
  buttons.get('Review 2 drafts').onPress();
  assert.doesNotMatch(render(), /Personal draft|Auckland/);
  assert.deepEqual([...results.keys()], ['Display name', 'Reporting time zone']);
  const field = fields.get('Search settings');
  assert.equal(field.value, 'drafts');
  field.onSubmitEditing({ nativeEvent: { text: 'drafts' } });
  render();
  assert.equal(panels.profile.topic, 'name');
  assert.equal(panels.profile.nameDraft.value, 'Personal draft');
  assert.equal(panels.profile.hasDrafts, true);
  assert.equal(fields.get('Search settings').value, '');
  Object.assign(dimensions, { fontScale: 2 });
  assert.match(render(), /2 drafts/);
  assert.equal(fields.get('Search settings').value, '');

  buttons.get('Access').onPress();
  render();
  const firstEmailDraft = { value: 'first-draft@example.test', sessionScope: auth.sessionScope };
  const firstDraftSetter = panels.access.onEmailDraft;
  firstDraftSetter(firstEmailDraft);
  assert.doesNotMatch(render(), /first-draft@example\.test/);
  assert.equal(panels.access.emailDraft, firstEmailDraft);
  auth.retainingSession = true;
  auth.canChangeSignInEmail = false;
  render();
  assert.doesNotMatch(render(), /first-draft@example\.test/);
  assert.equal(panels.access.emailDraft, firstEmailDraft);
  assert.equal(buttons.has('Review 3 drafts'), true);
  auth.retainingSession = false;
  auth.canChangeSignInEmail = true;
  render();
  assert.equal(panels.access.emailDraft, firstEmailDraft);

  auth.retainingSession = true;
  auth.canChangeSignInEmail = false;
  auth.sessionScope = {};
  render();
  render();
  assert.equal(panels.access.emailDraft, undefined);
  auth.retainingSession = false;
  auth.canChangeSignInEmail = true;
  const nextEmailDraft = { value: firstEmailDraft.value, sessionScope: auth.sessionScope };
  panels.access.onEmailDraft(nextEmailDraft);
  firstDraftSetter(undefined, firstEmailDraft);
  assert.doesNotMatch(render(), /first-draft@example\.test/);
  assert.equal(panels.access.emailDraft, nextEmailDraft);
  auth.canChangeSignInEmail = false;
  render();
  render();
  assert.equal(panels.access.emailDraft, undefined);
  auth.canChangeSignInEmail = true;
  render();
  assert.equal(panels.access.emailDraft, undefined);

  assert.equal(Settings().key, workspace.key);
  auth.queryViewer = 'jules';
  assert.notEqual(Settings().key, workspace.key);
  auth.queryViewer = null;
  assert.equal(Settings(), null);
});

test('a short Android window scrolls the Settings header, even on a tall display', () => {
  const window = { width: 640, height: 260, fontScale: 1 };
  const listeners = new Map();
  const listen = (name, fn) => {
    listeners.set(name, fn);
    return { remove: () => listeners.delete(name) };
  };
  const slots = [];
  const effects = [];
  let hook = 0;
  let keyboard = false;
  let nextFrame = 0;
  const frames = new Map();
  const flush = () => {
    for (const run of frames.values()) run();
    frames.clear();
  };
  const native = {
    Platform: { OS: 'android' }, useWindowDimensions: () => window,
    Dimensions: { get: (type) => type === 'window' ? window : { width: 1280, height: 800 }, addEventListener: listen },
    Keyboard: { isVisible: () => keyboard, addListener: listen },
    ScrollView: ({ children }) => createElement('section', null, children),
    View: pass, Text: pass, TextInput: () => 'Search settings', Pressable: pass,
  };
  const modules = {
    react: {
      Fragment, useId: () => 'results', useCallback: (fn) => fn, useRef: (current) => ({ current }),
      useEffect: (effect, deps) => {
        const slot = hook++;
        const previous = effects[slot];
        if (!previous || deps.some((value, index) => !Object.is(value, previous.deps[index]))) {
          previous?.cleanup?.();
          effects[slot] = { deps, cleanup: effect() };
        }
      },
      useState: (value) => {
        const slot = hook++;
        if (!(slot in slots)) slots[slot] = value;
        return [slots[slot], (next) => { slots[slot] = typeof next === 'function' ? next(slots[slot]) : next; }];
      },
    },
    'react-native': native, 'react/jsx-runtime': require('react/jsx-runtime'),
    'expo-router': { useIsFocused: () => true, useLocalSearchParams: () => ({ section: 'access' }), useNavigation: empty, useRouter: empty },
    'expo-router/react-navigation': { useNavigationState: empty },
    '@expo/vector-icons/Ionicons': { __esModule: true, default: empty },
    '@tanstack/react-query': { useIsMutating: () => 0 },
    '../../lib/auth': { useAuth: () => ({ queryViewer: 'reader' }) },
    '../../lib/breakpoints': compactBreakpoint,
    '../../lib/searchFieldStyles': searchStyles,
    '../../lib/routeModal': { useRememberRouteModal: empty },
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../../components/ui': { Screen: pass, Title: pass },
    '../../components/settings/settingsCatalog': catalog,
    '../../components/settings/settingsDrafts': drafts,
    '../../components/settings/AccessSettings': { AccessSettings: () => 'Account controls' },
  };
  const layoutFrames = {
    request: (fn) => { frames.set(++nextFrame, fn); return nextFrame; },
    cancel: (id) => frames.delete(id),
  };
  const resolve = (id) => modules[id] ?? {};
  modules['../../lib/useUnobscuredWindowHeight'] = load('../apps/mintea/lib/useUnobscuredWindowHeight.ts', resolve, layoutFrames);
  const { default: Settings } = load('../apps/mintea/app/(tabs)/settings.tsx', resolve, layoutFrames);
  const render = () => { hook = 0; return renderToStaticMarkup(Settings()); };
  const scrolling = /<section>SettingsSearch settings.*Account controls<\/section>/;
  const fixed = /SettingsSearch settings.*<section>.*Account controls<\/section>/;
  assert.match(render(), scrolling);
  window.height = 740;
  listeners.get('change')();
  flush();
  assert.match(render(), fixed);

  // The resize can precede keyboardDidShow in the same frame.
  window.height = 250;
  listeners.get('change')();
  assert.match(render(), fixed);
  keyboard = true;
  flush();
  assert.match(render(), fixed);
  keyboard = false;
  window.height = 320;
  listeners.get('keyboardDidHide')();
  flush();
  assert.match(render(), scrolling);
  listeners.get('change')();
  for (const effect of effects) effect?.cleanup?.();
  assert.equal(listeners.size, 0);
  assert.equal(frames.size, 0);
});

test('reopening Profile reveals the email and both exits, falling back to reachable actions in a short panel', () => {
  const reveals = [];
  const item = (name, clientHeight) => ({ clientHeight, scrollIntoView: (options) => {
    assert.deepEqual(options, { block: 'nearest', inline: 'nearest' });
    reveals.push(name);
  } });
  const actions = item('actions', 96);
  const control = { ...item('switch', 44), closest: (selector) => {
    assert.equal(selector, '#profile-session-actions');
    return actions;
  } };
  const identity = { ...item('card', 196), contains: (node) => node === control };
  for (const clientHeight of [503, 196, 195, 96, 55]) {
    webFocus.revealProfileIdentity(control, identity, { clientHeight });
  }
  webFocus.revealProfileIdentity(control, null, undefined);
  webFocus.revealProfileIdentity(control, { ...identity, contains: () => false }, { clientHeight: 700 });
  assert.deepEqual(reveals, ['card', 'card', 'actions', 'actions', 'switch', 'actions', 'actions']);
});
