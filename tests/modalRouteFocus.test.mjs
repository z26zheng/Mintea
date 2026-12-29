import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import ts from 'typescript';
import { accountAccessFingerprint, createAccountAccessMonitor, verifiedOutcomeAccount } from '../apps/mintea/lib/accountAccess.ts';
import * as routeFocus from '../apps/mintea/lib/modalRouteFocus.ts';

const { createModalRouteFocus, focusReturnedControl } = routeFocus;

const route = (key, name = key) => ({ key, name });
const tabs = (tab) => ({ ...route('tabs', '(tabs)'), state: { routes: [route(tab)] } });
const stack = (...routes) => ({ routes: [{ name: '__root', state: { routes } }] });
const editor = { ...route('edit-one', 'transaction/[id]'), params: { id: 'sample' } };
const transaction = { name: 'transaction/[id]', id: 'sample' };

test('closing a launched editor restores its exact originating tab and URL once', () => {
  const focus = createModalRouteFocus();
  const settings = tabs('settings');
  focus.arm(stack(settings), 'settings', '/settings?section=banks', transaction, 'correction button');
  focus.observe(stack(settings, editor));
  assert.equal(focus.pending(), null);
  focus.observe(stack(settings));
  assert.equal(focus.pending()?.focus, 'correction button');
  assert.equal(focus.matches(stack(settings), '/settings?section=profile'), false);
  assert.equal(focus.matches(stack(settings), '/settings?section=banks'), true);
  focus.finish();
  focus.observe(stack(settings));
  assert.equal(focus.pending(), null);
});

test('nested Back restores each modal opener while keeping the outer origin', () => {
  const focus = createModalRouteFocus();
  const accounts = tabs('accounts');
  const account = route('account-one', 'account/[id]');
  const history = route('history-one', 'account/history');
  focus.arm(stack(accounts), 'accounts', '/accounts', { name: 'account/[id]' }, 'account row');
  focus.observe(stack(accounts, account));
  focus.arm(stack(accounts, account), 'account-one', '/account/sample', { name: 'account/history' }, 'history button');
  focus.observe(stack(accounts, account, history));
  focus.observe(stack(accounts, account));
  assert.equal(focus.pending()?.focus, 'history button');
  focus.finish();
  focus.observe(stack(accounts));
  assert.equal(focus.pending()?.focus, 'account row');
});

test('deep links, a different tab, another modal and an expired push leave focus alone', () => {
  let now = 0;
  const focus = createModalRouteFocus(() => now);
  const ledger = tabs('transactions');
  const settings = tabs('settings');
  const statement = route('statement', 'account/statement');

  focus.observe(stack(ledger, editor));
  focus.observe(stack(ledger));
  assert.equal(focus.pending(), null);

  focus.arm(stack(ledger), 'transactions', '/transactions', transaction, 'ledger transaction');
  focus.observe(stack(ledger, editor));
  focus.observe(stack(settings));
  focus.observe(stack(ledger));
  assert.equal(focus.pending(), null);

  focus.arm(stack(ledger), 'transactions', '/transactions', transaction, 'ledger transaction');
  focus.observe(stack(ledger, editor));
  focus.observe(stack(ledger, statement));
  assert.equal(focus.pending(), null);
  focus.observe(stack(ledger));
  assert.equal(focus.pending(), null);

  focus.arm(stack(ledger), 'transactions', '/transactions', transaction, 'ledger transaction');
  now = 1_000;
  focus.observe(stack(ledger, editor));
  focus.observe(stack(ledger));
  assert.equal(focus.pending(), null);
});

test('a different transaction replacing an interrupted push cannot adopt its opener', () => {
  const focus = createModalRouteFocus();
  const ledger = tabs('transactions');
  focus.arm(stack(ledger), 'transactions', '/transactions', transaction, 'ledger transaction');
  focus.observe(stack(ledger, { ...editor, key: 'edit-other', params: { id: 'other' } }));
  focus.observe(stack(ledger));
  assert.equal(focus.pending(), null);
});

test('creating an account, recording and viewing its activity returns focus to the original workspace', () => {
  const focus = createModalRouteFocus();
  const home = tabs('dashboard');
  const account = route('setup', 'account/new');
  const recorder = route('record', 'transaction/new');
  focus.arm(stack(home), 'dashboard', '/dashboard', { name: account.name }, 'add a first account');
  focus.observe(stack(home, account));
  focus.replace(stack(home, account), account.key, { name: recorder.name });
  focus.observe(stack(home, account)); // An intermediate render of the old route.
  focus.observe(stack(home, recorder));
  focus.replace(stack(home, recorder), recorder.key, transaction);
  focus.observe(stack(home, editor));
  assert.equal(focus.pending(), null);
  focus.observe(stack(home));
  assert.equal(focus.pending()?.focus, 'add a first account');
  assert.equal(focus.matches(stack(home), '/dashboard'), true);
  focus.finish();
  focus.observe(stack(home));
  assert.equal(focus.pending(), null);
});

test('stale or unrelated replacements cannot carry an opener to another record', () => {
  for (const reason of ['wrong id', 'stale route', 'expired', 'wrong parent']) {
    let now = 0;
    const focus = createModalRouteFocus(() => now);
    const home = tabs('dashboard');
    const recorder = route('record', 'transaction/new');
    focus.arm(stack(home), 'dashboard', '/dashboard', { name: recorder.name }, 'add activity');
    focus.observe(stack(home, recorder));
    focus.replace(stack(home, recorder), reason === 'stale route' ? 'previous' : recorder.key, transaction);
    if (reason === 'expired') now = 1000;
    const owner = reason === 'wrong parent' ? route('other') : home;
    focus.observe(stack(owner, reason === 'wrong id' ? { ...editor, params: { id: 'other' } } : editor));
    focus.observe(stack(home));
    assert.equal(focus.pending(), null, reason);
  }
});

function documentFixture() {
  const doc = { body: {}, documentElement: {}, visibilityState: 'visible', dialogs: [] };
  class Element {
    ownerDocument = doc;
    isConnected = true;
    disabled = false;
    hidden = false;
    scrolled = false;
    contains() { return false; }
    closest(selector) { return this.disabled && selector.includes(':disabled') ? this : null; }
    getClientRects() { return this.hidden ? [] : [{}]; }
    focus(options) { this.focusOptions = options; doc.activeElement = this; }
    scrollIntoView(options) { this.scrolled = options; }
  }
  doc.activeElement = doc.body;
  doc.defaultView = { HTMLElement: Element, getComputedStyle: () => ({ visibility: 'visible' }) };
  doc.querySelectorAll = () => doc.dialogs;
  return { doc, Element };
}

test('Back from comparison activity focuses the duplicate accounts heading after the result clears', () => {
  const focus = createModalRouteFocus();
  const accounts = tabs('accounts');
  const duplicates = route('duplicates', 'account/duplicates');
  const activity = { ...route('activity', 'account/activity/[id]'), params: { id: 'linked' } };
  const { doc, Element } = documentFixture();
  const opener = new Element();
  const heading = new Element();
  const origin = stack(accounts, duplicates);
  focus.arm(origin, duplicates.key, '/account/duplicates', { name: activity.name, id: 'linked' }, {
    opener, fallback: () => heading,
  });
  focus.observe(stack(accounts, duplicates, activity));
  opener.isConnected = false;
  focus.observe(origin);
  assert.equal(focus.matches(origin, '/account/duplicates'), true);
  assert.equal(focusReturnedControl(focus.pending()?.focus, doc), 'focused');
  assert.equal(doc.activeElement, heading);
});

test('focuses the actual opener, then falls back when it is removed, disabled or hidden', () => {
  const { doc, Element } = documentFixture();
  const opener = new Element();
  const heading = new Element();
  const targets = { opener, fallback: () => heading };
  assert.equal(focusReturnedControl(targets, doc), 'focused');
  assert.equal(doc.activeElement, opener);
  assert.deepEqual(opener.focusOptions, { preventScroll: true });
  assert.deepEqual(opener.scrolled, { block: 'nearest', inline: 'nearest', behavior: 'instant' });
  for (const change of [{ isConnected: false }, { disabled: true }, { hidden: true }]) {
    Object.assign(opener, { isConnected: true, disabled: false, hidden: false }, change);
    doc.activeElement = doc.body;
    assert.equal(focusReturnedControl(targets, doc), 'focused');
    assert.equal(doc.activeElement, heading);
  }
});

test('never steals existing focus, restores behind another dialog or focuses a hidden browser tab', () => {
  const { doc, Element } = documentFixture();
  const opener = new Element();
  const other = new Element();
  const targets = { opener, fallback: () => null };
  doc.activeElement = other;
  assert.equal(focusReturnedControl(targets, doc), 'skip');
  assert.equal(doc.activeElement, other);
  doc.activeElement = doc.body;
  doc.visibilityState = 'hidden';
  assert.equal(focusReturnedControl(targets, doc), 'skip');
  doc.visibilityState = 'visible';
  doc.dialogs = [other];
  assert.equal(focusReturnedControl(targets, doc), 'wait');
  assert.equal(doc.activeElement, doc.body);
  other.contains = (element) => element === opener;
  assert.equal(focusReturnedControl(targets, doc), 'focused');
  assert.equal(doc.activeElement, opener);
});

test('account-picker dismissal keeps focus in Amount or returns it to the To account opener', () => {
  const { doc, Element } = documentFixture();
  const from = { current: new Element() };
  const to = { current: new Element() };
  const amount = new Element();
  const refs = [];
  let cursor;
  let dependencies;
  let cleanup;
  const file = new URL('../apps/mintea/components/PickerModal.tsx', import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file.pathname, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  const modules = {
    react: {
      useRef: (current) => refs[cursor++] ??= { current },
      useCallback: (fn) => fn,
      useLayoutEffect(effect, deps) {
        if (dependencies && deps.every((value, index) => value === dependencies[index])) return;
        cleanup?.();
        cleanup = effect();
        dependencies = deps;
      },
    },
    'react/jsx-runtime': {}, 'react-native': { Platform: { OS: 'web' } },
    'react-native-safe-area-context': {}, './SceneModal': {},
    '../lib/modalRouteFocus': { focusReturnedControl: (target) => focusReturnedControl(target, doc) },
  };
  const exports = {};
  new Function('require', 'exports', 'document', 'HTMLElement', outputText)((id) => modules[id], exports, doc, Element);
  const render = (visible, opener, fallback) => {
    cursor = 0;
    return exports.usePickerReturnFocus(visible, opener, fallback);
  };

  render(false, from);
  for (const focusedAfterClose of [amount, doc.body]) {
    doc.activeElement = to.current;
    render(true, to);
    const dismissed = render(false, from);
    doc.activeElement = focusedAfterClose;
    dismissed();
    assert.equal(doc.activeElement, focusedAfterClose === amount ? amount : to.current);
  }
  const trigger = { current: new Element() };
  const heading = { current: new Element() };
  doc.activeElement = trigger.current;
  render(true, trigger, heading);
  trigger.current.isConnected = false;
  trigger.current = null;
  const dismissed = render(false, trigger, heading);
  doc.activeElement = doc.body;
  dismissed();
  assert.equal(doc.activeElement, heading.current);
});

test('private recovery focuses the pending notice and the settled notice when the previous target disappears', () => {
  const { doc, Element } = documentFixture();
  const outcome = { kind: 'recovery', accountId: 'restored', householdId: 'home', viewer: 'reader', revision: 2 };
  const file = new URL('../apps/mintea/components/accounts/AccountOutcomeNotice.tsx', import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file.pathname, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  const effects = [];
  const frames = [];
  const refs = [];
  let cursor = 0;
  const jsx = (type, props) => ({ type, props });
  const modules = {
    react: { useRef: (current) => refs[cursor++] ??= { current }, useEffect: (effect) => effects.push(effect) },
    'react/jsx-runtime': { jsx, jsxs: jsx },
    'react-native': { Platform: { OS: 'web' }, Text: 'Text', View: 'View' },
    'expo-router': { Link: 'Link', useIsFocused: () => true },
    '../../lib/accountAccess': { verifiedOutcomeAccount },
    '../../lib/accountAccessBoundary': { useAccountOutcome: () => ({ outcome, revision: 3, report() {} }) },
    '../../lib/modalRouteFocus': { focusReturnedControl: (target) => focusReturnedControl(target, doc) },
    '../../lib/routeModal': { useRememberRouteModal: () => () => {} },
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../ui': { Card: 'Card', Button: 'Button' },
  };
  const ui = {};
  new Function('require', 'exports', 'requestAnimationFrame', 'cancelAnimationFrame', outputText)(
    (id) => modules[id], ui, (fn) => frames.push(fn), () => {},
  );
  function nodes(node) {
    if (Array.isArray(node)) return node.flatMap(nodes);
    return node?.props ? [node, ...nodes(node.props.children)] : [];
  }
  function render(accounts, recoveryCheck) {
    cursor = 0;
    const tree = nodes(ui.AccountOutcomeNotice({ accounts, viewer: 'reader', heading: { current: null }, recoveryCheck }));
    const notice = tree.find(({ props }) => props.ref && props.tabIndex === -1).props;
    notice.ref.current = new Element();
    effects.splice(0).forEach((effect) => effect());
    frames.splice(0).forEach((frame) => frame());
    return notice.ref.current;
  }
  const checking = render([], { checking: true, offline: false, retry() {} });
  assert.equal(doc.activeElement, checking);
  checking.isConnected = false;
  const recovered = render([{ id: 'restored', name: 'Checking', household_id: 'home', owner_user_id: 'reader', visibility: 'private' }]);
  assert.equal(doc.activeElement, recovered);
});

function dialogFixture() {
  const { doc, Element } = documentFixture();
  doc.location = { href: '/holdings' };
  doc.querySelector = () => doc.dialogs[0];
  const original = new Element();
  const fallback = { current: new Element() };
  const section = { current: new Element() };
  doc.activeElement = original;
  let cleanup;
  let frame;
  const source = readFileSync(new URL('../apps/mintea/components/DialogFocusReturn.tsx', import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    fileName: 'DialogFocusReturn.tsx', compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  const modules = {
    react: { useState: (initial) => [initial()], useEffect: (effect) => { cleanup = effect(); } },
    'react-native': { Platform: { OS: 'web' } },
    '../lib/modalRouteFocus': routeFocus,
  };
  const ui = {};
  new Function('require', 'exports', 'document', 'HTMLElement', 'requestAnimationFrame', outputText)(
    (name) => modules[name], ui, doc, Element, (fn) => { frame = fn; },
  );
  ui.DialogFocusReturn({ fallback, section });
  doc.activeElement = doc.body;
  return { doc, original, fallback, section, close() { cleanup(); frame(); } };
}

test('a dialog restores the current action or section if the original button was replaced or removed', () => {
  const unchanged = dialogFixture();
  unchanged.close();
  assert.equal(unchanged.doc.activeElement, unchanged.original);
  for (const change of [{ isConnected: false }, { disabled: true }, { hidden: true }]) {
    const replaced = dialogFixture();
    Object.assign(replaced.original, change);
    replaced.close();
    assert.equal(replaced.doc.activeElement, replaced.fallback.current);
  }
  const removed = dialogFixture();
  removed.original.isConnected = false;
  removed.fallback.current = null;
  removed.close();
  assert.equal(removed.doc.activeElement, removed.section.current);
});

test('closing a dialog never moves focus across routes, a new action, another dialog or a hidden tab', () => {
  for (const change of [
    (doc) => { doc.location.href = '/accounts'; },
    (doc) => { doc.activeElement = new doc.defaultView.HTMLElement(); },
    (doc) => { doc.dialogs.push(new doc.defaultView.HTMLElement()); },
    (doc) => { doc.visibilityState = 'hidden'; },
  ]) {
    const { doc, original, close } = dialogFixture();
    original.isConnected = false;
    change(doc);
    const previous = doc.activeElement;
    close();
    assert.equal(doc.activeElement, previous);
  }
});

function accountRouteFixture(monitor, tab = 'accounts') {
  const { doc, Element } = documentFixture();
  const owner = tabs(tab);
  const account = { ...route('account-card', 'account/[id]'), params: { id: 'card' } };
  const access = { revision: 0, status: 'ready' };
  const openButton = new Element();
  const accountRow = new Element();
  const heading = new Element();
  let elapsed = 0;
  const frames = new Map();
  let frameId = 0;
  let state = stack(owner);
  let leaf = tab;
  let context;
  let effect;
  let cleanup;
  const memos = [];
  let memoSlot;
  let sessionScope = {};
  let replacement = accountRow;
  const scope = monitor ?? { getSnapshot: () => access };
  const listeners = new Map();
  const nav = {
    isReady: () => true,
    getRootState: () => state,
    addListener(name, listener) {
      listeners.set(name, listener);
      return () => listeners.delete(name);
    },
  };
  const documentListeners = new Map();
  doc.addEventListener = (name, listener) => documentListeners.set(name, listener);
  doc.removeEventListener = (name) => documentListeners.delete(name);
  doc.getElementById = (id) => id === 'mintea-content' ? heading : null;
  const require = createRequire(import.meta.url);
  const source = readFileSync(new URL('../apps/mintea/lib/routeModal.tsx', import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    fileName: 'routeModal.tsx', compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  const modules = {
    react: {
      createContext: () => (context = { Provider: () => null }),
      useContext: () => context.value,
      useLayoutEffect: (fn) => { effect = fn; },
      useMemo: (read, deps) => {
        const slot = memoSlot++;
        const memo = memos[slot];
        if (!memo || memo.deps.some((value, index) => value !== deps[index])) memos[slot] = { deps, value: read() };
        return memos[slot].value;
      },
      useCallback: (fn) => fn,
    },
    'expo-router': { useNavigationContainerRef: () => nav, useRoute: () => route(leaf),
      useRouter: () => ({ replace() {}, push: () => navigate(editor) }) },
    'react-native': { Platform: { OS: 'web' } },
    './modalRouteFocus': { ...routeFocus,
      focusReturnedControl: (targets) => routeFocus.focusReturnedControl(targets, doc),
      routePressOpener: (opener) => routeFocus.routePressOpener(opener, doc),
    },
  };
  const exports = {};
  new Function('require', 'exports', 'document', 'window', 'requestAnimationFrame', 'cancelAnimationFrame', 'performance', outputText)(
    (name) => modules[name] ?? require(name), exports, doc,
    { location: { pathname: `/${tab}`, search: '' } },
    (fn) => { frames.set(++frameId, fn); return frameId; },
    (id) => frames.delete(id), { now: () => elapsed },
  );
  function render() {
    cleanup?.();
    memoSlot = 0;
    const { revision, status } = scope.getSnapshot();
    const provider = exports.RouteFocusProvider({ scope, sessionScope, revision, ready: status === 'ready' });
    context.value = provider.type(provider.props).props.value;
    cleanup = effect();
  }
  function navigate(next) {
    leaf = next?.key ?? tab;
    state = next ? stack(owner, next) : stack(owner);
    listeners.get('state')();
  }
  render();
  return {
    doc, access, openButton, accountRow, heading, render,
    hideReplacement: () => { replacement = undefined; },
    open(opener = doc) {
      doc.activeElement = openButton;
      exports.useRememberRouteModal()({ pathname: '/account/[id]', params: { id: 'card' } },
        opener, () => replacement ?? heading);
      navigate(account);
    },
    openEvidence(fallback) {
      doc.activeElement = openButton;
      exports.useRouteModal()({ pathname: '/transaction/[id]', params: { id: 'sample' } }, doc,
        fallback, { delayMs: 2_000, fallback: () => heading });
    },
    interact(name) { documentListeners.get(name)?.(); },
    openSetup() {
      doc.activeElement = openButton;
      exports.useRememberRouteModal()({ pathname: '/account/new', params: { recordActivity: '1' } },
        openButton, () => replacement);
      navigate(route('setup', 'account/new'));
    },
    confirmSetup(expected = {}) {
      exports.useRememberCreatedAccountFocus()({
        accountId: 'created', viewer: 'viewer', householdId: 'home', revision: 0, sessionScope, ...expected,
      });
    },
    confirmRemoval(expected = {}) {
      exports.useRememberRemovedAccountFocus()({
        accountId: 'card', viewer: 'viewer', householdId: 'home', revision: 0, sessionScope, ...expected,
      });
    },
    replace(href, next) {
      exports.useReplaceRouteModal()(href);
      navigate(next);
    },
    changeSession() {
      sessionScope = {};
      render();
    },
    back(active = doc.body) {
      doc.activeElement = active;
      navigate(null);
    },
    frame(ms = 16) {
      elapsed += ms;
      const work = [...frames.values()];
      frames.clear();
      for (const run of work) run();
    },
  };
}

test('keyboard navigation remembers the account button even when keyup reports the document', () => {
  const { doc, openButton, open, back, frame } = accountRouteFixture();
  open();
  back();
  frame();
  assert.equal(doc.activeElement, openButton);
});

test('a temporarily disabled opener receives focus once its bank refresh finishes', () => {
  const { doc, openButton, open, back, frame } = accountRouteFixture();
  open();
  openButton.disabled = true;
  back();
  frame();
  assert.equal(doc.activeElement, doc.body);
  openButton.disabled = false;
  frame(50);
  assert.equal(doc.activeElement, openButton);
});

test('a disabled trigger falls back promptly and a refresh never overrides new user focus', () => {
  for (const movedFocus of [false, true]) {
    const { doc, openButton, open, accountRow, back, frame } = accountRouteFixture();
    open();
    openButton.disabled = true;
    back();
    frame();
    assert.equal(doc.activeElement, doc.body);
    const other = new doc.defaultView.HTMLElement();
    if (movedFocus) doc.activeElement = other;
    frame(270);
    assert.equal(doc.activeElement, movedFocus ? other : accountRow);
    openButton.disabled = false;
    frame();
    assert.equal(doc.activeElement, movedFocus ? other : accountRow);
  }
});

test('focus returns to the same account after its opener unmounts and recovers from hidden focus', () => {
  const { doc, openButton, accountRow, heading, hideReplacement, open, back, frame } = accountRouteFixture();
  open(openButton);
  openButton.isConnected = false;
  const detail = new doc.defaultView.HTMLElement();
  detail.hidden = true;
  back(detail);
  frame();
  assert.equal(doc.activeElement, accountRow);
  open(openButton);
  hideReplacement();
  back();
  frame();
  assert.equal(doc.activeElement, heading);
});

test('Back from report evidence waits for the trigger to remount after the report refresh', () => {
  const { doc, openButton, openEvidence, back, frame } = accountRouteFixture(undefined, 'reports');
  let trigger = null;
  openEvidence(() => trigger);
  openButton.isConnected = false;
  back();
  frame(16);
  assert.equal(doc.activeElement, doc.body);
  frame(650);
  assert.equal(doc.activeElement, doc.body);
  trigger = new doc.defaultView.HTMLElement();
  frame(32);
  assert.equal(doc.activeElement, trigger);
});

test('Back from report evidence uses the Reports region when its trigger stays missing or disabled', () => {
  for (const mounted of [false, true]) {
    const { doc, openButton, heading, openEvidence, back, frame } = accountRouteFixture(undefined, 'reports');
    const trigger = new doc.defaultView.HTMLElement();
    trigger.disabled = true;
    openEvidence(() => mounted ? trigger : null);
    openButton.isConnected = false;
    back();
    frame(900);
    assert.equal(doc.activeElement, doc.body);
    frame(1_110);
    assert.equal(doc.activeElement, heading);
    trigger.disabled = false;
    frame();
    assert.equal(doc.activeElement, heading);
  }
});

test('manual interaction cancels delayed report focus before its trigger remounts', () => {
  for (const event of ['keydown', 'pointerdown']) {
    const { doc, openButton, openEvidence, back, frame, interact } = accountRouteFixture(undefined, 'reports');
    let trigger = null;
    openEvidence(() => trigger);
    openButton.isConnected = false;
    back();
    frame();
    interact(event);
    trigger = new doc.defaultView.HTMLElement();
    frame(650);
    frame(2_000);
    assert.equal(doc.activeElement, doc.body, event);
  }
});

test('a pending live access check defers focus and a membership change discards the original opener', () => {
  const unchanged = accountRouteFixture();
  unchanged.open();
  unchanged.back();
  unchanged.access.status = 'checking';
  unchanged.frame();
  assert.equal(unchanged.doc.activeElement, unchanged.doc.body);
  unchanged.access.status = 'ready';
  unchanged.frame();
  assert.equal(unchanged.doc.activeElement, unchanged.openButton);

  const changed = accountRouteFixture();
  changed.open();
  changed.back();
  changed.access.revision++;
  changed.frame();
  assert.equal(changed.doc.activeElement, changed.doc.body);
  assert.equal(changed.openButton.scrolled, false);
});

const member = { household_id: 'home', user_id: 'viewer', role: 'owner' };
const otherMember = { household_id: 'home', user_id: 'other', role: 'member' };
const savedAccount = {
  household_id: 'home', id: 'created', owner_user_id: 'viewer', plaid_item_id: null, visibility: 'private',
};
const otherAccount = { ...savedAccount, id: 'existing', visibility: 'family' };

async function firstAccountFixture() {
  let fingerprint = accountAccessFingerprint('viewer', [member], [otherAccount]);
  const monitor = createAccountAccessMonitor({ initialCache: {}, replaceCache: () => ({}), read: async () => fingerprint });
  await monitor.activate();
  const fixture = accountRouteFixture(monitor);
  fixture.openSetup();
  async function verify(accounts = [otherAccount, savedAccount], members = [member]) {
    fingerprint = accountAccessFingerprint('viewer', members, accounts);
    await monitor.verify();
  }
  return Object.assign(fixture, {
    verify,
    async refresh(accounts, members) {
      await verify(accounts, members);
      fixture.render();
    },
    record(accountId = 'created') {
      fixture.replace({ pathname: '/transaction/new', params: { accountId: 'created' } },
        { ...route('recorder', 'transaction/new'), params: { accountId } });
    },
    viewEntry() {
      fixture.replace({ pathname: '/transaction/[id]', params: { id: 'sample' } }, editor);
    },
  });
}

test('a verified account creation restores focus after Done, recorder close or saved-entry close', async () => {
  for (const step of ['done', 'recorder', 'entry']) {
    const fixture = await firstAccountFixture();
    const { doc, openButton, heading, confirmSetup, refresh, record, viewEntry, back, frame } = fixture;
    confirmSetup();
    if (step === 'entry') record(); // The access check can also finish after Record activity.
    await refresh();
    if (step === 'recorder') record();
    if (step === 'entry') viewEntry();
    if (step !== 'done') {
      openButton.isConnected = false;
      fixture.hideReplacement();
    }
    back();
    frame();
    assert.equal(doc.activeElement, step === 'done' ? openButton : heading, step);
  }
});

test('first-account focus does not survive unexpected access changes or a replacement recording route', async () => {
  for (const reason of ['different id', 'extra account', 'existing visibility', 'family membership', 'different household',
    'wrong owner', 'linked account', 'second rotation', 'session changed', 'stale confirmation', 'wrong recorder']) {
    const fixture = await firstAccountFixture();
    const { doc, confirmSetup, refresh, record, back, frame } = fixture;
    confirmSetup(reason === 'stale confirmation' ? { sessionScope: {} } : {});
    if (reason === 'different id') await refresh([otherAccount, { ...savedAccount, id: 'different' }]);
    else if (reason === 'extra account') await refresh([otherAccount, savedAccount, { ...savedAccount, id: 'extra' }]);
    else if (reason === 'existing visibility') await refresh([{ ...otherAccount, visibility: 'private' }, savedAccount]);
    else if (reason === 'family membership') await refresh(undefined, [member, otherMember]);
    else if (reason === 'different household') await refresh([], [{ ...member, household_id: 'other-home' }]);
    else if (reason === 'wrong owner') await refresh([otherAccount, { ...savedAccount, owner_user_id: 'other' }]);
    else if (reason === 'linked account') await refresh([otherAccount, { ...savedAccount, plaid_item_id: 'link' }]);
    else await refresh();
    record(reason === 'wrong recorder' ? 'different' : 'created');
    if (reason === 'second rotation') await refresh([otherAccount, savedAccount, { ...savedAccount, id: 'later' }]);
    if (reason === 'session changed') fixture.changeSession();
    back();
    frame();
    assert.equal(doc.activeElement, doc.body, reason);
  }
});

test('cancelling account setup before a save still restores the opener', async () => {
  const { doc, openButton, back, frame } = await firstAccountFixture();
  back();
  frame();
  assert.equal(doc.activeElement, openButton);
});

test('a verified account addition waits for the matching workspace revision before returning focus', async () => {
  const { doc, openButton, confirmSetup, verify, back, frame, render } = await firstAccountFixture();
  confirmSetup();
  back();
  await verify();
  frame();
  assert.equal(doc.activeElement, doc.body);
  render();
  frame();
  assert.equal(doc.activeElement, openButton);
});

async function accountRemovalFocusFixture(accounts) {
  let fingerprint = accountAccessFingerprint('viewer', [member], accounts);
  const monitor = createAccountAccessMonitor({ initialCache: {}, replaceCache: () => ({}), read: async () => fingerprint });
  await monitor.activate();
  const fixture = accountRouteFixture(monitor);
  fixture.open();
  return Object.assign(fixture, {
    async verify(remaining = [], members = [member]) {
      fingerprint = accountAccessFingerprint('viewer', members, remaining);
      await monitor.verify();
      fixture.render();
    },
  });
}

test('removing the only account focuses the current Accounts main in either verification order', async () => {
  for (const returnFirst of [false, true]) {
    const { doc, openButton, heading, confirmRemoval, verify, back, frame } =
      await accountRemovalFocusFixture([{ ...savedAccount, id: 'card' }]);
    confirmRemoval();
    if (returnFirst) {
      back();
      frame();
      assert.equal(doc.activeElement, doc.body);
    }
    await verify();
    if (!returnFirst) back();
    frame();
    assert.equal(doc.activeElement, heading);
    assert.equal(openButton.scrolled, false);
  }
});

test('last-account removal focus is discarded on a changed reader, roster, or different account change', async () => {
  const card = { ...savedAccount, id: 'card' };
  for (const reason of ['new sign-in', 'changed roster', 'different account', 'account remains', 'later revision']) {
    const { doc, confirmRemoval, verify, changeSession, back, frame } =
      await accountRemovalFocusFixture(reason === 'account remains' ? [card, otherAccount] : [card]);
    confirmRemoval(reason === 'different account' ? { accountId: 'another' } : {});
    if (reason === 'new sign-in') changeSession();
    await verify(reason === 'account remains' ? [otherAccount] : [], reason === 'changed roster' ? [member, otherMember] : [member]);
    if (reason === 'later revision') await verify([otherAccount]);
    back();
    frame();
    assert.equal(doc.activeElement, doc.body, reason);
  }
});

test('sidebar modal links and search restore only the original tab and route', async () => {
  const { modalRouteName } = await import('../apps/mintea/lib/modalRouteFocus.ts');
  const focus = createModalRouteFocus();
  const dashboard = tabs('dashboard');
  for (const name of ['family', 'holdings', 'tags', 'categories', 'rules', 'export', 'import']) {
    const target = modalRouteName('/' + name);
    assert.equal(target, name + '/index');
    focus.arm(stack(dashboard), 'tabs', '/dashboard', { name: target }, name);
    focus.observe(stack(dashboard, route('sheet', target)));
    focus.observe(stack(dashboard));
    assert.equal(focus.pending()?.focus, name);
    focus.finish();
    focus.arm(stack(dashboard), 'tabs', '/dashboard', { name: target }, name);
    focus.observe(stack(dashboard, route('sheet', target)));
    focus.observe(stack(tabs('transactions')));
    assert.equal(focus.pending(), null);
  }
  assert.equal(modalRouteName('/family/accept'), 'family/accept');
  assert.equal(modalRouteName('/account/history'), 'account/history');
  assert.equal(modalRouteName('/review'), 'review');
});
