import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import * as authFlow from '../apps/mintea/lib/authFlow.ts';

function load(path, modules) {
  const file = new URL(`../apps/mintea/components/${path}`, import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file.pathname,
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  const exports = {};
  new Function('exports', 'require', outputText)(exports, name => {
    assert.ok(Object.hasOwn(modules, name), name);
    return modules[name];
  });
  return exports;
}

function screenFixture() {
  let slots = [];
  let cursor = 0;
  let childKey;
  const react = {
    useState(initial) {
      const state = slots;
      const index = cursor++;
      if (!(index in state)) state[index] = typeof initial === 'function' ? initial() : initial;
      return [state[index], value => { state[index] = value; }];
    },
    useRef: current => react.useState(() => ({ current }))[0],
    useEffect() {},
    useCallback: callback => callback,
    useSyncExternalStore: (_subscribe, read) => read(),
  };
  const node = (type, props, key) => ({ type, props, key });
  class AuthActionError extends Error {
    retryHint = 'email-cooldown';
  }
  const message = 'Too many attempts to send email. Check your inbox and spam folder before requesting another link.';
  const auth = { AuthActionError, EMAIL_REQUEST_THROTTLED: message };
  const modules = {
    react, 'react/jsx-runtime': { jsx: node, jsxs: node, Fragment: 'Fragment' },
    'react-native': { Platform: { OS: 'web' }, Text: 'Text', View: 'View' },
    '../../lib/auth': auth, '../../lib/familyLaunchScope': { familyInvitationsOpen: true }, '../../lib/authFlow': authFlow,
    '../ui': { Field: 'Field', Card: 'Card', Button: 'Button', ErrorNotice: 'ErrorNotice' },
  };
  const { useEmailCooldown } = load('auth/useEmailCooldown.ts', modules);

  function render(component) {
    cursor = 0;
    let tree = component();
    if (typeof tree?.type === 'function') {
      if (tree.key !== childKey) {
        slots.splice(cursor);
        childKey = tree.key;
      }
      tree = tree.type(tree.props);
    }
    const nodes = [];
    function visit(value) {
      if (typeof value === 'function') visit(value(() => {}));
      else if (Array.isArray(value)) value.forEach(visit);
      else if (value?.props) {
        nodes.push(value);
        visit(value.props.children);
      }
    }
    visit(tree);
    return (type, match = () => true) => nodes.find(node => node.type === type && match(node.props))?.props;
  }
  return { modules, auth, message, render, useEmailCooldown, reopen() { slots = []; } };
}

test('a rejected confirmation blocks both submit paths after a remount and does not show success', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000 });
  const fixture = screenFixture();
  const { RequestConfirmationLink } = load('auth/RequestConfirmationLink.tsx', {
    ...fixture.modules, 'expo-router': { useFocusEffect() {} }, './useClearOnLeave': { useClearOnLeave() {} },
    './AuthFrame': {
      AuthButton: 'AuthButton', AuthFrame: 'AuthFrame', AuthNotice: 'AuthNotice', AuthResourceLinks: 'AuthResourceLinks',
      AuthTextButton: 'AuthTextButton', authKeyboardSubmit: {}, dismissNativeAuthKeyboard() {},
    },
  });
  let requests = 0;
  const show = () => fixture.render(() => RequestConfirmationLink({
    initialEmail: 'reader@example.test', cooldown: fixture.useEmailCooldown(), goToSignIn() {},
    onSend: async () => { if (++requests === 1) throw new fixture.auth.AuthActionError(fixture.message); },
  }));

  await show()('Field').onSubmitEditing();
  assert.notEqual(show()('AuthFrame').title, 'Check your inbox');
  assert.equal(show()('AuthNotice').children, fixture.message);
  fixture.reopen();
  const reopened = show();
  assert.equal(reopened('AuthButton').disabled, true);
  reopened('Field').onChangeText('other@example.test');
  assert.equal(show()('AuthButton').disabled, true);
  await reopened('AuthButton').onPress();
  await reopened('Field').onSubmitEditing();
  assert.equal(requests, 1);

  t.mock.timers.tick(authFlow.CONFIRMATION_RESEND_DELAY_MS);
  assert.equal(requests, 1, 'expiry does not retry');
  await show()('AuthButton').onPress();
  assert.equal(requests, 2);
  assert.equal(show()('AuthFrame').title, 'Check your inbox');
  show()('Field').onChangeText(' OTHER@EXAMPLE.TEST ');
  assert.equal(show()('AuthButton').disabled, true);
  show()('Field').onChangeText('reader@example.test');
  assert.equal(show()('AuthButton').disabled, false);
});

test('Password Settings preserves provider throttles and keeps successful reset prompts with their address', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000 });
  const fixture = screenFixture();
  const sessionScope = {};
  let error = null;
  let pending;
  let email = 'reader@example.test';
  const recipients = [];
  const { PasswordSettings } = load('settings/PasswordSettings.tsx', {
    ...fixture.modules,
    '../../lib/auth': { ...fixture.auth, useAuth: () => ({
      session: { user: { email } }, sessionScope,
      requestPasswordReset: async (recipient) => {
        recipients.push(recipient);
        if (recipients.length === 1) throw new fixture.auth.AuthActionError(fixture.message);
      },
    }) },
    '../auth/useEmailCooldown': { useEmailCooldown: fixture.useEmailCooldown },
    './SettingsLinks': { SettingsDisclosure: 'SettingsDisclosure' },
    './settingsCatalog': { settingsTopics: { password: { label: 'Password' } } },
    './settingsMutations': { settingsAuthMailKey: ['settings', 'email'] },
    '@tanstack/react-query': {
      onlineManager: { isOnline: () => true }, useIsMutating: () => 0,
      useMutation(options) {
        assert.equal(options.retry, false);
        return { isError: Boolean(error), error, mutate() {
          pending = options.mutationFn().then(options.onSuccess, caught => {
            error = caught;
            options.onError(caught);
          }).finally(options.onSettled);
        } };
      },
    },
  });
  const show = () => fixture.render(() => PasswordSettings({ topic: 'password', onTopic() {} }));

  const send = tree => tree('Button', ({ label }) => /reset link|resend in/i.test(label));
  send(show()).onPress();
  await pending;
  assert.equal(show()('ErrorNotice').message, fixture.message);
  assert.equal(recipients.length, 1);

  fixture.reopen();
  error = null;
  const reopened = show();
  assert.equal(send(reopened).disabled, true);
  assert.equal(reopened('ErrorNotice').message, fixture.message);
  send(reopened).onPress();
  assert.equal(recipients.length, 1);
  t.mock.timers.tick(authFlow.CONFIRMATION_RESEND_DELAY_MS);
  fixture.reopen();
  assert.equal(send(show()).label, 'Email me a reset link');
  assert.equal(show()('ErrorNotice'), undefined);
  assert.equal(recipients.length, 1);

  send(show()).onPress();
  await pending;
  assert.ok(show()('Text', ({ children }) => /Reset link requested/.test(children)));
  assert.equal(send(show()).disabled, true);
  email = 'changed@example.test';
  show();
  assert.equal(show()('Text', ({ children }) => /Reset link requested/.test(children)), undefined);
  assert.equal(send(show()).label, 'Email me a reset link');
  assert.equal(send(show()).disabled, false);
  send(show()).onPress();
  await pending;
  assert.deepEqual(recipients, ['reader@example.test', 'reader@example.test', 'changed@example.test']);
  assert.ok(show()('Text', ({ children }) => /Reset link requested/.test(children)));
});

test('a throttled password reset never announces a send and blocks the form keyboard', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000 });
  const fixture = screenFixture();
  let requests = 0;
  const { default: ForgotPassword } = load('../app/(auth)/forgot-password.tsx', {
    ...fixture.modules,
    'expo-router': { useLocalSearchParams: () => ({}), useRouter: () => ({}), useFocusEffect() {} },
    '../../lib/auth': { ...fixture.auth, useAuth: () => ({
      passwordResetDraft: 'reader@example.test', providers: [],
      requestPasswordReset: async () => {
        if (++requests !== 2) throw new fixture.auth.AuthActionError(fixture.message);
      },
    }) },
    '../../components/auth/AuthFrame': {
      AuthButton: 'AuthButton', AuthFrame: 'AuthFrame', AuthNotice: 'AuthNotice', AuthResourceLinks: 'AuthResourceLinks',
      AuthTextButton: 'AuthTextButton', authKeyboardSubmit: {}, dismissNativeAuthKeyboard() {},
    },
    '../../components/auth/VerificationExit': {}, '../../components/auth/SignedInAccountHelp': {},
    '../../components/auth/useClearOnLeave': { useClearOnLeave() {} },
    '../../components/auth/useEmailCooldown': { useEmailCooldown: fixture.useEmailCooldown },
    '../../components/ui': fixture.modules['../ui'],
  });
  const show = () => fixture.render(ForgotPassword);

  await show()('Field').onSubmitEditing();
  assert.equal(show()('AuthFrame').title, 'Reset your password');
  assert.equal(show()('AuthButton').disabled, true);
  show()('Field').onChangeText('other@example.test');
  assert.equal(show()('AuthButton').disabled, true, 'editing the address cannot clear an upstream rate limit');
  await show()('Field').onSubmitEditing();
  assert.equal(requests, 1);
  t.mock.timers.tick(authFlow.CONFIRMATION_RESEND_DELAY_MS);
  await show()('AuthButton').onPress();
  assert.equal(show()('AuthFrame').title, 'Check your inbox');

  t.mock.timers.tick(authFlow.CONFIRMATION_RESEND_DELAY_MS);
  await show()('AuthButton').onPress();
  assert.equal(show()('AuthFrame').title, 'Reset your password');
  assert.equal(show()('AuthNotice').children, fixture.message);
  assert.equal(requests, 3);
});

test('a local reset countdown keeps only the original remaining seconds and can clear on an address change', t => {
  t.mock.timers.enable({ apis: ['Date'], now: 5_000 });
  const fixture = screenFixture();
  const local = Object.assign(new fixture.auth.AuthActionError('Recently requested.'), { retryAt: Date.now() + 5_200 });
  const show = () => {
    let cooldown;
    fixture.render(() => {
      cooldown = fixture.useEmailCooldown(0, 'password-reset');
      return { type: 'View', props: {} };
    });
    return cooldown;
  };
  assert.equal(show().applyThrottle(local), true);
  assert.equal(show().seconds, 6);
  assert.equal(show().throttled, false);
  assert.equal(show().canResend(), false);
  show().clear();
  assert.equal(show().canResend(), true);
  assert.equal(show().applyThrottle(local), true);
  t.mock.timers.tick(5_199);
  assert.equal(show().canResend(), false);
  t.mock.timers.tick(1);
  assert.equal(show().canResend(), true);
});
