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
const pass = ({ children }) => children;
const tick = () => new Promise((resolve) => setImmediate(resolve));
class AuthActionError extends Error {}

function setup() {
  const scope = {};
  const current = { email: 'current@example.test', pendingEmail: null };
  const checks = [];
  const requests = [];
  const buttons = new Map();
  const slots = [];
  const effects = [];
  let position;
  let field;
  let settlement;
  const view = {
    scope, current, checks, requests, buttons, draft: undefined, eligible: true,
    check: async () => current,
    send: async (address) => ({ ...current, pendingEmail: address }),
    field: () => field,
    settled: () => settlement,
    press: (label) => buttons.get(label).onPress(),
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
      useEffect: (effect, deps) => {
        const index = position++;
        const previous = slots[index];
        if (previous && deps.every((dep, i) => Object.is(dep, previous.deps[i]))) return;
        effects.push(() => { previous?.cleanup?.(); slots[index] = { deps, cleanup: effect() }; });
      },
    },
    'react/jsx-runtime': jsxRuntime,
    'react-native': { Text: pass, View: pass },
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
    '../../lib/auth': { AuthActionError, useAuth: () => ({ ...auth, canChangeSignInEmail: view.eligible }) },
    '../../lib/authFlow': { validateAuthEmail },
    './settingsMutations': mutations,
    '../ui': {
      Button: (props) => { buttons.set(props.label, props); return props.label; },
      Field: (props) => { field = props; return null; },
      ErrorNotice: ({ message }) => message,
    },
  };
  const exports = {};
  new Function('require', 'exports', outputText)((name) => modules[name], exports);
  return Object.assign(view, {
    render() {
      position = 0;
      buttons.clear();
      field = undefined;
      const markup = renderToStaticMarkup(createElement(exports.SignInEmailSettings, {
        disabled: false, draft: view.draft,
        onDraft: (draft, expected) => { if (!expected || expected === view.draft) view.draft = draft; },
      }));
      effects.splice(0).forEach((effect) => effect());
      return markup;
    },
  });
}

test('Sign-in email previews both confirmations and sends only an explicitly reviewed draft', async () => {
  const ui = setup();
  assert.match(ui.render(), /current@example\.test.*Family members can see your sign-in email.*Confirm from both inboxes/);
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
  assert.match(ui.render(), /Email changes aren’t available here/);
  assert.equal(ui.field(), undefined);
  assert.equal(ui.buttons.has('Send confirmation emails'), false);
  assert.deepEqual(ui.requests, []);
});
