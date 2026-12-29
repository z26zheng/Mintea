import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createElement } from 'react';
import * as jsxRuntime from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

import { validateAuthEmail } from '../apps/mintea/lib/authFlow.ts';
import * as mutations from '../apps/mintea/components/settings/settingsMutations.ts';

const source = new URL('../apps/mintea/components/settings/SignInEmailSettings.tsx', import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(source, 'utf8'), {
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
});
const focusSource = new URL('../apps/mintea/lib/useInlineFocus.ts', import.meta.url);
const { outputText: focusCode } = ts.transpileModule(readFileSync(focusSource, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
});
const pass = ({ children }) => children;
const tick = () => new Promise((resolve) => setImmediate(resolve));
class AuthActionError extends Error {}

function setup(platform = 'web') {
  const scope = {};
  const current = { email: 'current@example.test', pendingEmail: null };
  const checks = [];
  const requests = [];
  const buttons = new Map();
  const buttonNodes = new Map();
  const focusMoves = [];
  const body = { label: 'body' };
  const document = { body, activeElement: body, visibilityState: 'visible' };
  const slots = [];
  const effects = [];
  let position;
  let field;
  let settlement;
  const view = {
    scope, current, checks, requests, buttons, focusMoves, draft: undefined, eligible: true, retaining: false, disabled: false,
    check: async () => current,
    send: async (address) => ({ ...current, pendingEmail: address }),
    field: () => field,
    settled: () => settlement,
    press(label) {
      const button = buttons.get(label);
      if (!button.disabled && !button.loading) document.activeElement = buttonNodes.get(label);
      return button.onPress();
    },
    moveFocus: (label) => { document.activeElement = { label }; },
    focused: () => document.activeElement.label,
  };
  function useState(initial) {
    const index = position++;
    if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial;
    return [slots[index], (next) => { slots[index] = typeof next === 'function' ? next(slots[index]) : next; }];
  }
  const auth = {
    session: { user: { email: current.email } }, sessionScope: scope,
    checkSignInEmail: (...args) => { checks.push(args); return view.check(); },
    requestSignInEmailChange: (email, reviewed) => { requests.push({ email, reviewed }); return view.send(email); },
  };
  const modules = {
    react: {
      useState, useRef: (value) => useState({ current: value })[0],
      useCallback: (callback) => callback,
      useEffect: (effect, deps) => {
        const index = position++;
        const previous = slots[index];
        if (previous && deps?.every((dep, i) => Object.is(dep, previous.deps[i]))) return;
        effects.push(() => { previous?.cleanup?.(); slots[index] = { deps, cleanup: effect() }; });
      },
    },
    'react/jsx-runtime': jsxRuntime,
    'react-native': {
      Text: pass, View: pass, Platform: { OS: platform },
      AccessibilityInfo: { sendAccessibilityEvent: (node, event) => {
        assert.equal(event, 'focus');
        focusMoves.push(node.label);
      } },
    },
    '@tanstack/react-query': {
      useMutation: (options) => {
        const [state, setState] = useState({});
        assert.deepEqual(options.mutationKey, ['settings', 'auth-mail']);
        assert.equal(options.networkMode, 'always');
        assert.equal(options.retry, false);
        assert.equal(options.gcTime, 0);
        assert.equal(options.meta.shareChanges, false);
        return { ...state, reset: () => setState({}), mutate(...args) {
          assert.deepEqual(args, []);
          setState({ isPending: true });
          settlement = options.mutationFn().then(() => setState({}), (error) => {
            setState({ isError: true, error });
          }).finally(options.onSettled);
        } };
      },
    },
    '../../lib/auth': { AuthActionError, useAuth: () => ({
      ...auth, canChangeSignInEmail: view.eligible, retainingSession: view.retaining,
    }) },
    '../../lib/authFlow': { validateAuthEmail },
    './settingsMutations': mutations,
    '../ui': {
      Button: (props) => {
        const { label } = props;
        buttons.set(label, props);
        if (!buttonNodes.has(label)) {
          buttonNodes.set(label, { label, focus() {
            if (buttons.get(label)?.disabled) return;
            document.activeElement = this;
            focusMoves.push(label);
          } });
        }
        props.ref?.(buttonNodes.get(label));
        return label;
      },
      Field: (props) => { field = props; return null; },
      ErrorNotice: ({ message }) => message,
    },
  };
  const focusModule = {};
  new Function('require', 'exports', 'document', focusCode)((name) => modules[name], focusModule, document);
  modules['../../lib/useInlineFocus'] = focusModule;
  const exports = {};
  new Function('require', 'exports', outputText)((name) => modules[name], exports);
  return Object.assign(view, {
    render() {
      position = 0;
      buttons.clear();
      field = undefined;
      const markup = renderToStaticMarkup(createElement(exports.SignInEmailSettings, {
        disabled: view.disabled, draft: view.draft,
        onDraft: (draft, expected) => { if (!expected || expected === view.draft) view.draft = draft; },
      }));
      const active = document.activeElement;
      if (buttonNodes.get(active.label) === active && !buttons.has(active.label)) document.activeElement = body;
      effects.splice(0).forEach((effect) => effect());
      return markup;
    },
  });
}

test('Sign-in email previews both confirmations and sends only an explicitly reviewed draft', async () => {
  const ui = setup();
  const beforeRequest = ui.render();
  assert.match(beforeRequest, /current@example\.test.*Family members can see your sign-in email.*Confirm from both inboxes/);
  assert.match(beforeRequest, /all four optional alert email topics turn off.*stay off if you change back.*Alerts → Preferences/);
  assert.doesNotMatch(beforeRequest, /outstanding Family invitations/);
  assert.deepEqual(ui.requests, []);
  await tick();
  ui.render();
  ui.press('Change sign-in email');
  ui.render();
  ui.field().onChangeText('invalid address');
  ui.render();
  assert.ok(ui.field().error);
  assert.equal(ui.buttons.get('Send confirmation emails').disabled, true);
  ui.press('Send confirmation emails');
  assert.deepEqual(ui.requests, []);

  const reply = Promise.withResolvers();
  ui.send = () => reply.promise;
  ui.field().onChangeText('next@example.test');
  assert.doesNotMatch(ui.render(), /next@example\.test/);
  const draft = ui.draft;
  ui.press('Send confirmation emails');
  ui.press('Send confirmation emails');
  ui.render();
  assert.equal(ui.buttons.get('Send confirmation emails').loading, true);
  assert.equal(ui.buttons.get('Discard address').disabled, true);
  assert.equal(ui.buttons.get('Check email status').disabled, true);
  assert.equal(ui.field().editable, false);
  ui.field().onChangeText('different@example.test');
  assert.equal(ui.draft, draft);
  assert.deepEqual(ui.requests, [{ email: 'next@example.test', reviewed: ui.current }]);
  assert.deepEqual(ui.checks, [[]]);

  reply.resolve({ ...ui.current, pendingEmail: 'next@example.test' });
  await ui.settled();
  assert.match(ui.render(), /Awaiting confirmation for next@example\.test/);
  assert.equal(ui.draft, undefined);
  assert.equal(ui.field(), undefined);
  ui.press('Request another change');
  assert.match(ui.render(), /Sending new emails replaces the pending request/);
  assert.equal(ui.requests.length, 1);
});

test('Sign-in email hides a different session’s draft and keeps the active draft after safe errors', async () => {
  const ui = setup();
  ui.draft = { value: 'prior-session@example.test', sessionScope: {} };
  ui.check = async () => { throw new Error('Private status details'); };
  assert.doesNotMatch(ui.render(), /prior-session@example\.test/);
  await tick();
  const failedCheck = ui.render();
  assert.match(failedCheck, /Couldn’t check your sign-in email/);
  assert.doesNotMatch(failedCheck, /Private status details/);
  assert.equal(ui.field(), undefined);
  ui.check = async () => ui.current;
  ui.press('Check email status');
  ui.render();
  await tick();
  ui.render();
  ui.press('Change sign-in email');
  ui.render();
  assert.equal(ui.field().value, '');
  ui.field().onChangeText('active@example.test');
  ui.render();
  for (const [error, message] of [
    [new Error('Private provider details'), /Couldn’t send confirmation emails/],
    [new AuthActionError('Connect to the internet to change your sign-in email.'), /Connect to the internet/],
  ]) {
    ui.send = async () => { throw error; };
    ui.press('Send confirmation emails');
    await ui.settled();
    const failed = ui.render();
    assert.match(failed, message);
    assert.doesNotMatch(failed, /Private provider details/);
    assert.equal(ui.field().value, 'active@example.test');
    assert.deepEqual(ui.focusMoves, []);
  }
  ui.press('Discard address');
  assert.doesNotMatch(ui.render(), /Couldn’t send confirmation emails|Connect to the internet/);
  assert.equal(ui.draft, undefined);
});

test('Sign-in email resumes an unsent draft only when the session can change its address', async () => {
  const ui = setup();
  ui.draft = { value: 'unsent@example.test', sessionScope: ui.scope };
  assert.doesNotMatch(ui.render(), /unsent@example\.test/);
  assert.equal(ui.field().value, ui.draft.value);
  await tick();
  ui.render();
  assert.equal(ui.buttons.get('Send confirmation emails').disabled, false);
  assert.deepEqual(ui.requests, []);

  ui.eligible = false;
  const unavailable = ui.render();
  assert.match(unavailable, /Email changes aren’t available here.*requires a Mintea account that signs in only with email/);
  assert.doesNotMatch(unavailable, /Google or Apple/);
  assert.equal(ui.field(), undefined);
  assert.equal(ui.buttons.has('Send confirmation emails'), false);
  assert.deepEqual(ui.requests, []);
});

test('Cancel and Discard address return focus to the email editor’s entry button', async () => {
  for (const platform of ['web', 'ios']) {
    const ui = setup(platform);
    ui.render();
    await tick();
    ui.render();
    ui.press('Change sign-in email');
    ui.render();
    ui.press('Cancel');
    ui.render();
    assert.deepEqual(ui.focusMoves, ['Change sign-in email']);

    ui.press('Change sign-in email');
    ui.render();
    ui.field().onChangeText('unsent@example.test');
    ui.render();
    ui.press('Discard address');
    ui.render();
    assert.deepEqual(ui.focusMoves, ['Change sign-in email', 'Change sign-in email']);
    assert.equal(ui.draft, undefined);
    assert.deepEqual(ui.requests, []);
  }
});

test('a retained sign-in keeps the eligible email editor and draft read-only until status can be checked again', async () => {
  const ui = setup();
  ui.check = async () => ({ ...ui.current, pendingEmail: 'awaiting@example.test' });
  ui.render();
  await tick();
  ui.render();
  ui.press('Request another change');
  ui.render();
  ui.field().onChangeText('retained@example.test');
  ui.render();
  const draft = ui.draft;

  ui.retaining = true;
  ui.eligible = false;
  assert.doesNotMatch(ui.render(), /Email changes aren’t available here/);
  assert.equal(ui.field().value, draft.value);
  assert.equal(ui.field().editable, false);
  for (const label of ['Check email status', 'Send confirmation emails', 'Discard address']) {
    assert.equal(ui.buttons.get(label).disabled, true);
  }
  ui.press('Send confirmation emails');
  ui.press('Check email status');
  ui.press('Discard address');
  ui.field().onChangeText('unverified@example.test');
  ui.render();
  await tick();
  assert.equal(ui.draft, draft);
  assert.deepEqual(ui.requests, []);
  assert.deepEqual(ui.checks, [[]]);

  ui.retaining = false;
  ui.eligible = true;
  ui.render();
  await tick();
  assert.match(ui.render(), /Awaiting confirmation for awaiting@example\.test/);
  assert.equal(ui.field().value, draft.value);
  assert.equal(ui.field().editable, true);
  assert.equal(ui.buttons.get('Send confirmation emails').disabled, false);
  assert.deepEqual(ui.checks, [[], []]);

  ui.eligible = false;
  assert.match(ui.render(), /Email changes aren’t available here/);
  assert.equal(ui.field(), undefined);
});

test('opening email settings during retention does not imply a social sign-in or request a status check', async () => {
  const ui = setup();
  ui.retaining = true;
  ui.eligible = false;
  assert.doesNotMatch(ui.render(), /Email changes aren’t available here/);
  await tick();
  assert.equal(ui.field(), undefined);
  assert.deepEqual(ui.checks, []);
});

test('successful submission restores focus when the entry button is ready and respects focus moved elsewhere', async () => {
  for (const movedFocus of [false, true]) {
    const ui = setup();
    const response = Promise.withResolvers();
    ui.send = () => response.promise;
    ui.render();
    await tick();
    ui.render();
    ui.press('Change sign-in email');
    ui.render();
    ui.field().onChangeText('pending@example.test');
    ui.render();
    ui.press('Send confirmation emails');
    ui.disabled = true;
    ui.render();
    if (movedFocus) ui.moveFocus('Another settings control');

    response.resolve({ ...ui.current, pendingEmail: 'pending@example.test' });
    await ui.settled();
    assert.match(ui.render(), /Awaiting confirmation for pending@example\.test/);
    assert.equal(ui.buttons.get('Request another change').disabled, true);
    assert.deepEqual(ui.focusMoves, []);

    ui.disabled = false;
    ui.render();
    assert.equal(ui.focused(), movedFocus ? 'Another settings control' : 'Request another change');
    assert.deepEqual(ui.focusMoves, movedFocus ? [] : ['Request another change']);
  }
});
