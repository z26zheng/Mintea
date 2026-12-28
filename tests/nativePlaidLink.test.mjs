import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setImmediate as flush } from 'node:timers/promises';
import test from 'node:test';
import ts from 'typescript';

import { createNativePlaidLauncher } from '../apps/mintea/lib/nativePlaidLink.ts';

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function fixture(timeout) {
  const visibility = new Set();
  const events = new Map();
  const calls = [];
  const app = {
    currentState: 'active',
    addEventListener(_name, callback) {
      visibility.add(callback);
      return { remove: () => visibility.delete(callback) };
    },
    state(value) {
      this.currentState = value;
      [...visibility].forEach((callback) => callback(value));
    },
  };
  const sdk = {
    addListener(name, callback) {
      events.set(name, callback);
      return { remove: () => events.delete(name) };
    },
    async createPlaidLinkSession(token) { calls.push(['create', token]); },
    async openLinkSession(fullScreen) { calls.push(['open', fullScreen]); },
  };
  function emit(name, value = {}) {
    events.get(`PlaidLink.on${name}`)?.(value);
  }
  function attempt(token, overrides = {}) {
    return {
      requestToken: async () => token,
      presentation: async () => 'ready',
      complete: async (publicToken) => { calls.push(['complete', token, publicToken]); },
      reset: () => { calls.push(['reset', token]); },
      fail: () => { calls.push(['fail', token]); },
      settled: () => { calls.push(['settled', token]); },
      ...overrides,
    };
  }
  return { app, sdk, calls, attempt, emit, events, visibility, launcher: createNativePlaidLauncher(sdk, app, timeout) };
}

test('foregrounding and repeated presses preserve one pending Link load and presentation', async () => {
  const { app, sdk, launcher, attempt, calls, emit } = fixture();
  const loading = deferred();
  sdk.createPlaidLinkSession = (token) => {
    calls.push(['create', token]);
    return loading.promise;
  };
  assert.equal(launcher.start(attempt('first')), true);
  await flush();
  app.state('background');
  loading.resolve();
  await flush();
  assert.deepEqual(calls, [['create', 'first']]);
  assert.equal(launcher.start(attempt('repeat')), false);
  app.state('active');
  launcher.resume();
  await flush();
  app.state('background');
  app.state('active');
  launcher.resume();
  await flush();
  assert.deepEqual(calls, [['create', 'first'], ['open', false]]);
  emit('Success', { publicToken: 'result', metadata: { linkSessionId: 'first-session' } });
  await flush();
  assert.deepEqual(calls.slice(-2), [['complete', 'first', 'result'], ['settled', 'first']]);
});

test('waits for a verified unlocked screen before presenting an unopened session', async () => {
  const { app, launcher, attempt, calls } = fixture();
  const request = deferred();
  const verification = deferred();
  let ready = false;
  launcher.start(attempt('first', {
    requestToken: () => request.promise,
    presentation: () => ready ? verification.promise : Promise.resolve('wait'),
  }));
  app.state('background');
  request.resolve('first');
  await flush();
  assert.deepEqual(calls, []);
  app.state('active');
  await flush();
  assert.deepEqual(calls, [['create', 'first']]);
  ready = true;
  launcher.resume();
  app.state('background');
  verification.resolve('ready');
  await flush();
  assert.deepEqual(calls, [['create', 'first']]);
  app.state('active');
  await flush();
  assert.deepEqual(calls, [['create', 'first'], ['open', false]]);
});

test('canceled exit is idle, a Link error is retryable, and a new attempt ignores retired sessions', async () => {
  const { launcher, attempt, calls, emit, events, visibility } = fixture();
  launcher.start(attempt('first'));
  await flush();
  emit('Exit', { error: {}, metadata: { linkSessionId: 'retired' } });
  await flush();
  assert.deepEqual(calls.slice(-2), [['reset', 'first'], ['settled', 'first']]);
  assert.equal(events.size, 0);
  assert.equal(visibility.size, 0);

  assert.equal(launcher.start(attempt('second')), true);
  await flush();
  emit('Success', { publicToken: 'late', metadata: { linkSessionId: 'retired' } });
  emit('Event', { eventName: 'OPEN', metadata: { linkSessionId: 'second-session' } });
  emit('Exit', { error: { errorCode: 'OTHER' }, metadata: { linkSessionId: 'unrelated' } });
  assert.deepEqual(calls.slice(-2), [['create', 'second'], ['open', false]]);
  emit('Exit', { error: { errorMessage: 'Could not open' }, metadata: { linkSessionId: 'second-session' } });
  await flush();
  assert.deepEqual(calls.slice(-2), [['fail', 'second'], ['settled', 'second']]);

  assert.equal(launcher.start(attempt('retry')), true);
  await flush();
  emit('Success', { publicToken: null });
  emit('Success', { publicToken: null, metadata: { linkSessionId: 'retry-session' } });
  await flush();
  assert.deepEqual(calls.slice(-2), [['complete', 'retry', null], ['settled', 'retry']]);
});

test('native provider exits expose fixed recovery copy for verified callbacks', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { launcher, attempt, calls, emit } = fixture();
  const failures = [];
  const recommendations = [];
  const run = (label) => launcher.start(attempt(label, { fail: (message, recommend) => {
    failures.push(message);
    recommendations.push(recommend);
  } }));
  run('rejected');
  await flush();
  emit('Exit', {
    error: { errorCode: 'INVALID_MFA', errorMessage: 'private provider text' },
    metadata: { linkSessionId: 'rejected', institution: { id: 'private metadata' } },
  });
  await flush();
  assert.match(failures[0], /bank didn’t accept the verification/);

  run('unsupported');
  await flush();
  emit('Event', { eventName: 'EXIT', metadata: { linkSessionId: 'unsupported', errorCode: 'INSTITUTION_NO_LONGER_SUPPORTED' } });
  t.mock.timers.tick(3_000);
  await flush();
  assert.match(failures[1], /Plaid can’t sync this bank.*import a statement/);

  for (const code of ['PRODUCTS_NOT_SUPPORTED', 'NO_ACCOUNTS']) {
    run(code);
    await flush();
    emit('Exit', { error: { errorCode: code }, metadata: { linkSessionId: code } });
    await flush();
    assert.match(failures.at(-1), /couldn’t find an eligible account.*import a statement/);
  }

  for (const code of ['INSTITUTION_DOWN', 'INSTITUTION_NOT_RESPONDING', 'INSTITUTION_NOT_AVAILABLE']) {
    run(code);
    await flush();
    emit('Exit', { error: { errorCode: code }, metadata: { linkSessionId: code } });
    await flush();
    assert.match(failures.at(-1), /unavailable through Plaid.*import a statement/);
    assert.equal(recommendations.at(-1), 'retry-first');
  }

  run('canceled');
  await flush();
  emit('Exit', { metadata: { linkSessionId: 'canceled', status: 'requires_credentials' } });
  await flush();
  assert.deepEqual(calls.slice(-2), [['reset', 'canceled'], ['settled', 'canceled']]);
  assert.equal(failures.length, 7);
  assert.deepEqual(recommendations.slice(0, 4), [undefined, 'import-first', 'import-first', 'import-first']);
  assert.doesNotMatch(failures.join(' '), /private|INVALID_MFA|INSTITUTION_NO_LONGER_SUPPORTED/);
});

test('load and open rejections release the process-wide launcher for later retry', async () => {
  for (const method of ['createPlaidLinkSession', 'openLinkSession']) {
    const { sdk, launcher, attempt, calls, events, visibility } = fixture();
    const original = sdk[method];
    sdk[method] = async () => { throw new Error('Simulated native rejection'); };
    launcher.start(attempt('failed'));
    await flush();
    assert.deepEqual(calls.slice(-2), [['fail', 'failed'], ['settled', 'failed']]);
    assert.equal(events.size, 0);
    assert.equal(visibility.size, 0);
    sdk[method] = original;
    assert.equal(launcher.start(attempt('retry')), true);
    await flush();
    assert.deepEqual(calls.slice(-2), [['create', 'retry'], ['open', false]]);
  }
});

test('a result received before the open promise settles wins over its later rejection', async () => {
  const { sdk, launcher, attempt, calls, emit } = fixture();
  const presented = deferred();
  sdk.openLinkSession = () => presented.promise;
  launcher.start(attempt('first'));
  await flush();
  emit('Success', { publicToken: 'result', metadata: { linkSessionId: 'first-session' } });
  emit('Exit', { error: { errorCode: 'DUPLICATE' } });
  presented.reject(new Error('Late open rejection'));
  await flush();
  assert.deepEqual(calls, [['create', 'first'], ['complete', 'first', 'result'], ['settled', 'first']]);
});

test('the native button keeps its original options across renders and drops results after sign-out', async () => {
  const file = new URL('../apps/mintea/components/PlaidLink.tsx', import.meta.url);
  const source = await readFile(file, 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  });
  const { sdk, app, emit } = fixture();
  const authListeners = new Set();
  const calls = [];
  let activeReader = 'reader-a';
  let showRecovery = false;
  let pendingToken;
  const monitor = { getSnapshot: () => ({ revision: 0, status: 'ready' }) };
  const modules = {
    'react/jsx-runtime': { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) },
    react: { useEffect: (effect) => effect(), useState: () => [showRecovery, (value) => { showRecovery = value; }],
      useSyncExternalStore: (_subscribe, snapshot) => snapshot() },
    'expo-router': { useNavigation: () => ({ isFocused: () => true }) },
    'react-native': { AppState: app, Text: 'Text', View: 'View' },
    'react-native-plaid-link-sdk': { __esModule: true, default: sdk },
    '../lib/auth': {
      useAuth: () => {
        const reader = activeReader;
        return { session: { user: { id: reader } }, isCurrentSession: () => activeReader === reader,
          client: { auth: { onAuthStateChange: (listener) => {
          authListeners.add(listener);
          return { data: { subscription: { unsubscribe: () => authListeners.delete(listener) } } };
          } } },
        };
      },
    },
    '../lib/accountAccessBoundary': { useAccountAccess: () => ({ monitor, revision: 0 }) },
    '../lib/deviceLock': { useDeviceLock: () => ({ getSnapshot: () => ({}) }) },
    '../lib/deviceLockState': { deviceLockCoversSession: () => false },
    '../lib/nativePlaidLink': { createNativePlaidLauncher },
    '../lib/usePlaidConnect': {
      usePlaidConnect: () => {
        const reader = activeReader;
        return {
          canLinkNewBank: () => true,
          readActiveToken: async () => {
            assert.equal(activeReader, reader);
            return reader;
          },
          begin: async (options, authorize) => {
            calls.push(['begin', await authorize(), options]);
            return pendingToken?.promise ?? 'link-token';
          },
          complete: async (token, options, authorize) => {
            calls.push(['complete', await authorize(), token, options]);
            return true;
          },
          reset: () => calls.push(['reset', reader]),
          failToOpen: () => calls.push(['fail', reader]),
        };
      },
    },
    './ui': { Button: 'Button' },
  };
  const exports = {};
  new Function('require', 'exports', outputText)((id) => modules[id], exports);
  const render = (props, label = 'Connect an account') => exports.LinkAccountButton(props)?.props.children
    .find((child) => child?.type === 'Button' && child.props.label === label)?.props;

  assert.equal(render({}).disabled, true);
  render({}).onPress();
  let eligible = false;
  const canStartSetup = () => eligible;
  const launch = render({ canStartSetup });
  launch.onPress();
  await flush();
  assert.deepEqual(calls, []);

  render({ itemId: 'first-bank', onLinked: () => calls.push(['linked-first']) }).onPress();
  await flush();
  render({ itemId: 'other-bank', onLinked: () => calls.push(['linked-other']) });
  emit('Success', { publicToken: null, metadata: { linkSessionId: 'first-bank-session' } });
  await flush();
  assert.deepEqual(calls, [
    ['begin', 'reader-a', { itemId: 'first-bank', phoneNumber: undefined }],
    ['complete', 'reader-a', null, { itemId: 'first-bank', phoneNumber: undefined }],
    ['linked-first'],
  ]);
  assert.equal(authListeners.size, 0);

  eligible = true;
  pendingToken = deferred();
  launch.onPress();
  await flush();
  eligible = false;
  render({ bankStatus: null, disabled: true, canStartSetup }, 'Cancel bank connection attempt').onPress();
  await flush();
  pendingToken.resolve(null);
  pendingToken = undefined;
  await flush();
  assert.deepEqual(calls.slice(-2), [['begin', 'reader-a', { itemId: undefined, phoneNumber: undefined }], ['reset', 'reader-a']]);
  assert.equal(authListeners.size, 0);

  eligible = true;
  render({ phoneNumber: '+15550100000', canStartSetup }).onPress();
  await flush();
  for (const listener of authListeners) listener('SIGNED_OUT', null);
  activeReader = 'reader-b';
  for (const listener of authListeners) listener('SIGNED_IN', { user: { id: activeReader } });
  emit('Success', { publicToken: 'old-result', metadata: { linkSessionId: 'old-session' } });
  await flush();
  assert.deepEqual(calls.slice(-2), [
    ['begin', 'reader-a', { itemId: undefined, phoneNumber: '+15550100000' }],
    ['reset', 'reader-a'],
  ]);
  assert.equal(authListeners.size, 0);

  render({ phoneNumber: '+15550100001', canStartSetup }).onPress();
  await flush();
  render({ phoneNumber: '+15550100002', canStartSetup });
  emit('Success', { publicToken: 'new-result', metadata: { linkSessionId: 'new-session' } });
  await flush();
  assert.deepEqual(calls.slice(-2), [
    ['begin', 'reader-b', { itemId: undefined, phoneNumber: '+15550100001' }],
    ['complete', 'reader-b', 'new-result', { itemId: undefined, phoneNumber: '+15550100001' }],
  ]);
});

test('a stalled token request, SDK load, or presentation check releases setup without opening stale sessions', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const stage of ['token', 'load', 'presentation']) {
    const { sdk, launcher, attempt, emit, calls } = fixture(50);
    const originalCreate = sdk.createPlaidLinkSession;
    const blocked = deferred();
    if (stage === 'load') sdk.createPlaidLinkSession = () => blocked.promise;
    assert.equal(launcher.start(attempt('stalled', {
      ...(stage === 'token' ? { requestToken: () => blocked.promise } : {}),
      ...(stage === 'presentation' ? { presentation: () => blocked.promise } : {}),
    })), true);
    await flush();
    t.mock.timers.tick(50);
    await flush();
    assert.equal(launcher.getSnapshot(), 'idle', stage);
    assert.deepEqual(calls.slice(-2), [['fail', 'stalled'], ['settled', 'stalled']]);
    sdk.createPlaidLinkSession = originalCreate;
    assert.equal(launcher.start(attempt('fresh')), true);
    await flush();
    blocked.resolve(stage === 'presentation' ? 'ready' : 'stale');
    await flush();
    assert.equal(calls.filter(([name]) => name === 'open').length, 1);
    emit('Success', { publicToken: 'fresh-result', metadata: { linkSessionId: 'fresh-session' } });
    await flush();
    assert.deepEqual(calls.slice(-2), [['complete', 'fresh', 'fresh-result'], ['settled', 'fresh']]);
  }
});

test('an opened session survives long OAuth handoff and recovers from a missing exit callback', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { app, launcher, attempt, emit, calls } = fixture(50);
  launcher.start(attempt('oauth'));
  await flush();
  emit('Event', { eventName: 'OPEN', metadata: { linkSessionId: 'oauth-session' } });
  app.state('background');
  t.mock.timers.tick(120_000);
  assert.equal(launcher.start(attempt('too-early')), false);
  app.state('active');
  assert.equal(launcher.getSnapshot(), 'open');
  emit('Event', { eventName: 'EXIT', metadata: { linkSessionId: 'oauth-session' } });
  t.mock.timers.tick(3_000);
  await flush();
  assert.deepEqual(calls.slice(-2), [['reset', 'oauth'], ['settled', 'oauth']]);
  assert.equal(launcher.start(attempt('retry')), true);
  await flush();
  emit('Success', { publicToken: 'late', metadata: { linkSessionId: 'oauth-session' } });
  emit('Success', { publicToken: 'no-id' });
  emit('Success', { publicToken: 'fresh', metadata: { linkSessionId: 'retry-session' } });
  emit('Success', { publicToken: 'fresh', metadata: { linkSessionId: 'retry-session' } });
  await flush();
  assert.deepEqual(calls.filter(([name]) => name === 'complete'), [['complete', 'retry', 'fresh']]);
});

test('canceling an invoked native session blocks retries until that provider ends', async () => {
  const { sdk, launcher, attempt, emit, calls } = fixture();
  const open = sdk.openLinkSession;
  const hanging = deferred();
  sdk.openLinkSession = () => hanging.promise;
  launcher.start(attempt('uncertain'));
  await flush();
  launcher.cancel();
  assert.equal(launcher.getSnapshot(), 'restart');
  assert.equal(launcher.start(attempt('too-early')), false);
  emit('Success', { publicToken: 'late', metadata: { linkSessionId: 'abandoned' } });
  await flush();
  assert.equal(launcher.getSnapshot(), 'idle');
  assert.deepEqual(calls.filter(([name]) => name === 'complete'), []);
  assert.equal(calls.filter(([name]) => name === 'settled').length, 1);
  sdk.openLinkSession = open;
  assert.equal(launcher.start(attempt('retry')), true);
  await flush();
  emit('Exit', { metadata: { linkSessionId: 'retry' } });
  hanging.resolve();
  await flush();
});

test('a foreground progress signal during presentation verification is not lost', async () => {
  const { launcher, attempt, calls, emit } = fixture();
  const check = deferred();
  let checks = 0;
  launcher.start(attempt('bank', { presentation: () => ++checks === 1 ? check.promise : Promise.resolve('ready') }));
  await flush();
  assert.equal(checks, 1);
  launcher.resume();
  check.resolve('wait');
  await flush();
  assert.equal(checks, 2);
  assert.deepEqual(calls, [['create', 'bank'], ['open', false]]);
  emit('Exit', { metadata: { linkSessionId: 'bank' } });
  await flush();
});
