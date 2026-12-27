import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import * as emailChange from '../apps/mintea/lib/signInEmailChange.ts';

const source = new URL('../apps/mintea/app/(auth)/auth/email-change.tsx', import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(source, 'utf8'), {
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
});

const pending = { email: 'previous@example.test', pendingEmail: 'confirmed@example.test' };
const confirmed = { email: pending.pendingEmail, pendingEmail: null };
const confirmLink = 'mintea://auth/email-change?code=unused-fixture#redacted-fixture';
const tick = () => new Promise((resolve) => setImmediate(resolve));

function setup(platform = 'ios') {
  let checked;
  let effect;
  let auth = { session: {}, sessionScope: {}, canChangeSignInEmail: true };
  const replies = [];
  const checks = [];
  const listeners = new Set();
  const checkSignInEmail = (...args) => {
    checks.push(args);
    return Promise.resolve(replies.shift());
  };
  const jsx = (type, props) => ({ type, props });
  const modules = {
    react: {
      useState: () => [checked ?? null, (value) => { checked = value; }],
      useEffect: (start, deps) => {
        if (effect && deps.every((dep, index) => dep === effect.deps[index])) return;
        effect?.cleanup?.();
        effect = { deps, cleanup: start() };
      },
    },
    'react/jsx-runtime': { jsx, jsxs: jsx },
    'react-native': { Platform: { OS: platform } },
    'expo-linking': {
      addEventListener(type, listener) {
        assert.equal(type, 'url');
        listeners.add(listener);
        return { remove: () => listeners.delete(listener) };
      },
    },
    'expo-router': { useRouter: () => ({}) },
    '../../../components/auth/AuthFrame': Object.fromEntries(
      ['AuthButton', 'AuthFrame', 'AuthNotice', 'AuthResourceLinks'].map((name) => [name, name])),
    '../../../lib/auth': { useAuth: () => ({ ...auth, checkSignInEmail }) },
    '../../../lib/signInEmailChange': emailChange,
  };
  const exports = {};
  new Function('require', 'exports', outputText)((name) => modules[name], exports);
  return {
    checks, replies, listeners,
    render: () => exports.default().props.children.find((node) => node?.type === 'AuthNotice')?.props.children,
    receive: (url) => { for (const listener of listeners) listener({ url }); },
    switchSession: () => { auth = { ...auth, sessionScope: {} }; },
    dispose: () => effect?.cleanup?.(),
  };
}

test('a second native confirmation rechecks the mounted return screen without using link parameters', async () => {
  const ui = setup();
  ui.replies.push(pending, confirmed);
  ui.render();
  await tick();
  assert.match(ui.render(), /pending email change/);

  ui.receive('mintea://auth/callback?code=unrelated-fixture');
  assert.deepEqual(ui.checks, [[]]);
  ui.receive(confirmLink);
  await tick();
  assert.equal(ui.render(), 'This account currently signs in with confirmed@example.test.');
  assert.deepEqual(ui.checks, [[], []]);
  ui.dispose();
  assert.equal(ui.listeners.size, 0);
});

test('an older check for the same login cannot restore pending status after another native confirmation', async () => {
  const ui = setup('android');
  const older = Promise.withResolvers();
  ui.replies.push(older.promise, confirmed);
  ui.render();
  ui.receive(confirmLink);
  await tick();
  assert.match(ui.render(), /confirmed@example\.test/);
  older.resolve(pending);
  await tick();
  assert.match(ui.render(), /confirmed@example\.test/);
});

test('a delayed native confirmation check cannot replace a newer session’s email status', async () => {
  const ui = setup();
  const older = Promise.withResolvers();
  ui.replies.push(pending, older.promise, { email: 'new-reader@example.test', pendingEmail: null });
  ui.render();
  await tick();
  ui.receive(confirmLink);
  const [oldListener] = ui.listeners;
  ui.switchSession();
  assert.equal(ui.render(), undefined);
  oldListener({ url: confirmLink });
  await tick();
  assert.match(ui.render(), /new-reader@example\.test/);
  assert.deepEqual(ui.checks, [[], [], []]);
  older.resolve(confirmed);
  await tick();
  assert.match(ui.render(), /new-reader@example\.test/);
  assert.equal(ui.listeners.size, 1);
});

test('web return checks on mount without subscribing to native links', async () => {
  const ui = setup('web');
  ui.replies.push(confirmed);
  ui.render();
  await tick();
  assert.match(ui.render(), /confirmed@example\.test/);
  assert.deepEqual(ui.checks, [[]]);
  assert.equal(ui.listeners.size, 0);
});
