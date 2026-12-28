import assert from 'node:assert/strict';
import { randomFillSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import { withRequestDeadline } from '../apps/mintea/lib/requestDeadline.ts';

const { outputText } = ts.transpileModule(readFileSync(new URL('../apps/mintea/lib/deletionReceipt.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
});

const storageKey = 'fixture-auth.deletion-receipt';
const generationKey = storageKey + '.generation';
const userId = 'b531a699-6270-4e6b-bb2e-47b5717c4ac2';
const householdId = 'af645227-f0f1-4ec3-aea4-d650a14273f2';
const plans = { userId, householdId };

function client({ platform, saved = new Map(), now = () => Date.now(), fetch, beforeWrite, beforeRead, beforeDelete, beforeMarker }) {
  const exports = {};
  const secureCalls = [];
  const secure = (operation, callback) => async (key, ...args) => {
    assert.deepEqual(args.at(-1), { keychainAccessible: 'unlocked-device-only' });
    secureCalls.push(operation);
    return callback(key, ...args);
  };
  const modules = {
    'react-native': { Platform: { OS: platform } },
    '@react-native-async-storage/async-storage': { __esModule: true, default: {
      getItem: async (key) => { beforeMarker?.('read'); return saved.get(key) ?? null; },
      setItem: async (key, value) => { beforeMarker?.('write'); saved.set(key, value); },
      removeItem: async (key) => { beforeMarker?.('delete'); saved.delete(key); },
    } },
    'expo-crypto': { getRandomValues: randomFillSync },
    'expo-secure-store': {
      WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'unlocked-device-only',
      getItemAsync: secure('read', async (key) => { await beforeRead?.(); return saved.get(key) ?? null; }),
      setItemAsync: secure('write', async (key, value) => { await beforeWrite?.(); saved.set(key, value); }),
      deleteItemAsync: secure('delete', (key) => { beforeDelete?.(); saved.delete(key); }),
    },
    './authSession': { localSessionId: ({ login }) => login },
    './sessionStorage': { authSessionKey: 'fixture-auth' },
  };
  const browser = { sessionStorage: {
    getItem: (key) => { if (key === storageKey) beforeRead?.(); return saved.get(key) ?? null; },
    setItem: (key, value) => { saved.set(key, value); },
    removeItem: (key) => { if (key === storageKey) beforeDelete?.(); saved.delete(key); },
  } };
  new Function('exports', 'require', 'window', 'fetch', 'process', 'Date', outputText)(exports,
    (name) => modules[name], browser, fetch,
    { env: { EXPO_PUBLIC_SUPABASE_URL: 'https://mintea.example.test', EXPO_PUBLIC_SUPABASE_ANON_KEY: 'public-fixture-key' } },
    { now });
  return { ...exports, saved, secureCalls };
}

for (const platform of ['web', 'ios', 'android']) {
  test(`${platform} an unreadable and undeletable receipt stays retired after switching users and restarting`, async () => {
    let locked = false;
    const fail = () => { if (locked) throw new Error('Storage stubbornly unavailable'); };
    const app = client({ platform, beforeRead: fail, beforeDelete: fail });
    await app.rememberDeletionReceipt('first', () => true, plans);
    locked = true;
    await assert.rejects(app.retireOtherDeletionReceipt('second'));
    assert.ok(app.saved.has(storageKey));
    assert.ok(!app.saved.has(generationKey));
    const restarted = client({ platform, saved: app.saved });
    assert.equal(await restarted.readDeletionReceipt(null), null);
    assert.equal(await restarted.readDeletionReceipt('first'), null);
    await restarted.retireOtherDeletionReceipt('second');
    const second = await restarted.rememberDeletionReceipt('second', () => true);
    assert.equal(await restarted.readDeletionReceipt(null), second);
  });

  test(`${platform} restoring the same login preserves the receipt without widening its lifetime`, async () => {
    let time = 10_000;
    const options = { platform, saved: new Map(), now: () => time };
    const first = client(options);
    const token = await first.rememberDeletionReceipt('login', () => true, plans);
    assert.match(options.saved.get(generationKey), /^[a-f0-9]{32}$/);
    assert.equal(options.saved.size, 2);
    if (platform === 'web') assert.ok(!options.saved.get(storageKey).includes(userId));
    time += 6 * 86_400_000;
    const second = client(options);
    await second.retireOtherDeletionReceipt('login');
    assert.equal(await second.rememberDeletionReceipt('login', () => true), token);
    assert.deepEqual(await second.readDeletionReceiptDetails(null), {
      token, plans: platform === 'web' ? undefined : plans,
    });
    time += 86_400_000;
    assert.equal(await second.readDeletionReceipt(null), null);
    assert.equal(options.saved.size, 0);
  });

  test(`${platform} receipt survives a local sign-out and reload, and retires at the next login`, async () => {
    const first = client({ platform });
    await first.retireOtherDeletionReceipt('original-login');
    const token = await first.rememberDeletionReceipt('original-login', () => true);
    assert.match(token, /^[a-f0-9]{64}$/);
    assert.equal(await first.rememberDeletionReceipt('original-login', () => true), token);
    assert.equal(await first.readDeletionReceipt('someone-else'), null);
    assert.equal(await first.readDeletionReceipt(null), token);
    const reloaded = client({ platform, saved: first.saved });
    assert.equal(await reloaded.readDeletionReceipt(null), token);
    await reloaded.retireOtherDeletionReceipt('new-login');
    assert.equal(await reloaded.readDeletionReceipt(null), null);
    assert.equal(first.saved.size, 0);
    if (platform === 'web') assert.deepEqual(first.secureCalls, []);
    else assert.ok(reloaded.secureCalls.includes('delete'));
  });
}

test('retirement denies an older receipt even if device storage is temporarily unreadable', async () => {
  let unreadable = false;
  const app = client({ platform: 'ios', beforeRead: () => { if (unreadable) throw new Error('Keystore unavailable'); } });
  await app.rememberDeletionReceipt('first', () => true);
  unreadable = true;
  await assert.rejects(app.retireOtherDeletionReceipt('second'));
  unreadable = false;
  assert.equal(await app.readDeletionReceipt(null), null);
  assert.equal(await app.readDeletionReceipt('first'), null);
});

test('a marker failure still attempts to delete the secure receipt before a restart', async () => {
  let unavailable = false;
  const app = client({ platform: 'ios', beforeMarker: () => { if (unavailable) throw new Error('Unavailable'); } });
  await app.rememberDeletionReceipt('first', () => true, plans);
  unavailable = true;
  await assert.rejects(app.retireOtherDeletionReceipt('second'));
  assert.equal(app.saved.has(storageKey), false);
  assert.equal(await client({ platform: 'ios', saved: app.saved }).readDeletionReceipt(null), null);
});

test('an unrelated marker or malformed plan identity cannot authorize device cleanup', async () => {
  const app = client({ platform: 'android' });
  const token = await app.rememberDeletionReceipt('reader', () => true, { userId: userId + '.other', householdId });
  assert.deepEqual(await app.readDeletionReceiptDetails(null), { token, plans: undefined });
  const original = JSON.parse(app.saved.get(storageKey));
  app.saved.set(storageKey, JSON.stringify({ ...original, plans: { userId, householdId: 'other' } }));
  assert.equal((await app.readDeletionReceiptDetails(null)).plans, undefined);
  app.saved.set(generationKey, 'stale');
  assert.equal(await app.readDeletionReceipt(null), null);
  app.saved.set(storageKey, JSON.stringify({ token, login: 'reader', expiresAt: original.expiresAt, plans }));
  assert.equal(await app.readDeletionReceipt(null), null);
  assert.deepEqual(await app.readDeletionReceiptDetails('reader'), { token, plans: undefined });
});

test('a stalled native save cannot recreate a receipt after the reader changes', async () => {
  const entered = Promise.withResolvers();
  const resume = Promise.withResolvers();
  let active = true;
  const app = client({ platform: 'android', beforeWrite: () => { entered.resolve(); return resume.promise; } });
  const oldSave = app.rememberDeletionReceipt('first', () => active);
  await entered.promise;
  active = false;
  const retirement = app.retireOtherDeletionReceipt('second');
  resume.resolve();
  assert.equal(await oldSave, null);
  await retirement;
  const latest = await app.rememberDeletionReceipt('second', () => true);
  await app.forgetDeletionReceipt('a'.repeat(64));
  assert.equal(await app.readDeletionReceipt('second'), latest);
});

test('expired receipts are removed before use', async () => {
  let now = 10_000;
  const app = client({ platform: 'web', now: () => now });
  await app.rememberDeletionReceipt('reader', () => true);
  now += 7 * 24 * 60 * 60 * 1000;
  assert.equal(await app.readDeletionReceipt(null), null);
  assert.equal(app.saved.size, 0);
});

test('anonymous lookup sends the capability only in an uncached POST body and verifies a strict boolean', async () => {
  const token = 'a'.repeat(64);
  const signal = new AbortController().signal;
  const received = [];
  let reply = 'true';
  const app = client({ platform: 'web', fetch: async (...args) => {
    received.push(args);
    return new Response(reply);
  } });
  assert.equal(await app.checkDeletionReceipt(token, signal), true);
  assert.deepEqual(received, [['https://mintea.example.test/rest/v1/rpc/check_account_deletion_receipt', {
    method: 'POST', headers: { apikey: 'public-fixture-key', 'Content-Type': 'application/json' },
    body: JSON.stringify({ p_receipt_token: token }), cache: 'no-store', credentials: 'omit', redirect: 'error', signal,
  }]]);
  reply = 'false';
  assert.equal(await app.checkDeletionReceipt(token, signal), false);
  reply = '{"deleted":true}';
  await assert.rejects(app.checkDeletionReceipt(token, signal), /Could not check deletion status/);
  await assert.rejects(app.checkDeletionReceipt(token + '\n', signal), /Could not check deletion status/);
});

const { outputText: pageSource } = ts.transpileModule(
  readFileSync(new URL('../apps/mintea/app/delete-account.tsx', import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } });

// Exercise the public route with the actual receipt client after an SDK
// sign-out and app restart. No private profile query or Auth token is available.
function publicScreen({ platform, saved, fetch, remove = async () => {}, session = null }) {
  const receipts = client({ platform, saved, fetch });
  const cache = {};
  const cleanup = [];
  const routeHooks = [];
  const checkHooks = [];
  let hooks;
  const auth = { session, sessionScope: {} };
  let cursor;
  let focused = true;
  let leave;
  const jsx = (type, props) => ({ type, props });
  const modules = {
    'react/jsx-runtime': { jsx, jsxs: jsx },
    react: {
      useCallback: fn => fn,
      useMemo: (create, deps) => {
        const slot = cursor++;
        if (deps.some((value, index) => value !== hooks[slot]?.deps[index])) hooks[slot] = { value: create(), deps };
        return hooks[slot].value;
      },
      useRef: (value) => hooks[cursor++] ??= { current: value },
      useState: (initial) => {
        const slot = cursor++;
        return [hooks[slot] ?? initial, (value) => { hooks[slot] = value; }];
      },
    },
    'expo-router': { useIsFocused: () => focused, useFocusEffect: (effect) => {
      if (focused && hooks === checkHooks) leave = effect();
    } },
    'react-native': { Text: 'Text', View: 'View', ScrollView: 'ScrollView', Platform: { OS: platform },
      useWindowDimensions: () => ({ width: 320, fontScale: 2 }) },
    'react-native-safe-area-context': { SafeAreaView: 'Screen' },
    '@tanstack/react-query': { useQueryClient: () => cache },
    '../components/ui': { Button: 'Button' },
    '../components/PublicResources': {},
    '../lib/useDismiss': { useDismiss: () => () => {} },
    '../lib/auth': { useAuth: () => auth },
    '../lib/supabase': { isSupabaseConfigured: true },
    '../lib/publicResources': { deletionSections: [], publicResources: { 'delete-account': {} } },
    '../lib/requestDeadline': { withRequestDeadline },
    '../lib/deletionReceipt': receipts,
    '../lib/usePlanningWorkspace': { removeDevicePlans: async (owner, household, queries) => {
      assert.equal(queries, cache);
      cleanup.push([owner, household]);
      await remove();
    } },
  };
  const page = {};
  new Function('exports', 'require', pageSource)(page, name => {
    assert.ok(Object.hasOwn(modules, name), name);
    return modules[name];
  });
  function find(node, type) {
    if (Array.isArray(node)) return node.map(child => find(child, type)).find(Boolean);
    if (!node?.props) return;
    if (node.type === type || node.type?.name === type) return node;
    return find(node.props.children, type);
  }
  function render() {
    cursor = 0;
    hooks = routeHooks;
    const child = find(page.default(), 'DeletionReceiptCheck');
    hooks = checkHooks;
    cursor = 0;
    const tree = child.type();
    return { button: find(tree, 'Button')?.props, message: find(tree, 'Text')?.props.children };
  }
  return {
    receipts, cleanup, render,
    changeLogin(next) { auth.session = next; auth.sessionScope = {}; render(); },
    blur() { leave?.(); focused = false; render(); },
    focus() { focused = true; render(); },
    async check() {
      render().button.onPress();
      await new Promise(setImmediate);
      return render();
    },
  };
}

for (const platform of ['ios', 'android']) {
  test(`${platform} a lost deletion reply can clear only the saved owner's plans after sign-out`, async () => {
    const app = client({ platform });
    const token = await app.rememberDeletionReceipt('reader', () => true, plans);
    let fail = true;
    const requests = [];
    const page = publicScreen({ platform, saved: app.saved,
      fetch: async (_url, request) => { requests.push(request.body); return new Response('true'); },
      remove: () => { if (fail) throw new Error('PRIVATE storage details'); } });
    const failed = await page.check();
    assert.match(failed.message, /account was deleted.*couldn’t confirm removal/i);
    assert.doesNotMatch(failed.message, /PRIVATE/);
    assert.equal(failed.button.label, 'Retry device cleanup');
    assert.equal(await page.receipts.readDeletionReceipt(null), token);
    page.blur();
    page.focus();
    fail = false;
    const completed = await page.check();
    assert.match(completed.message, /account was deleted.*cleared from this device/i);
    assert.equal(completed.button, undefined);
    assert.equal(await page.receipts.readDeletionReceipt(null), null);
    assert.deepEqual(page.cleanup, [[userId, householdId], [userId, householdId]]);
    assert.deepEqual(requests.map(value => JSON.parse(value)), [{ p_receipt_token: token }, { p_receipt_token: token }]);
  });
}

test('an unconfirmed receipt, other reader or late response cannot clear saved plans', async () => {
  const platform = 'android';
  for (const outcome of ['unconfirmed', 'changed', 'left', 'replaced', 'same-login-wrong-user']) {
    const app = client({ platform });
    await app.rememberDeletionReceipt('reader', () => true, plans);
    const reply = Promise.withResolvers();
    let signal;
    const page = publicScreen({ platform, saved: app.saved,
      session: outcome === 'same-login-wrong-user' ? { login: 'reader', user: { id: 'different' } } : null,
      fetch: (_url, options) => { signal = options.signal; return reply.promise; } });
    await page.check();
    if (outcome === 'same-login-wrong-user') assert.equal(signal, undefined);
    else assert.ok(signal);
    if (outcome === 'left') {
      page.blur();
      assert.equal(signal.aborted, true);
      page.focus();
    }
    if (outcome === 'changed') page.changeLogin({ login: 'different', user: { id: 'new' } });
    if (outcome === 'replaced') await page.receipts.retireOtherDeletionReceipt('replacement');
    reply.resolve(new Response(outcome === 'unconfirmed' ? 'false' : 'true'));
    await new Promise(setImmediate);
    assert.deepEqual(page.cleanup, [], outcome);
    assert.doesNotMatch(page.render().message ?? '', /account was deleted/i);
  }
});

test('missing or partial device details never claim all older plan copies were removed', async () => {
  for (const owner of [undefined, { userId }]) {
    const platform = 'ios';
    const app = client({ platform });
    await app.rememberDeletionReceipt('reader', () => true, owner);
    const page = publicScreen({ platform, saved: app.saved, fetch: async () => new Response('true') });
    const status = await page.check();
    assert.match(status.message, owner ? /Older copies may remain/ : /couldn’t check for saved plans/);
    assert.deepEqual(page.cleanup, owner ? [[userId, undefined]] : []);
    assert.equal(status.button, undefined);
  }
});

test('web receipt checks do not attempt native storage cleanup', async () => {
  const platform = 'web';
  const app = client({ platform });
  await app.rememberDeletionReceipt('reader', () => true, plans);
  const page = publicScreen({ platform, saved: app.saved, fetch: async () => new Response('true') });
  assert.equal((await page.check()).message, 'Your Mintea account was deleted.');
  assert.deepEqual(page.cleanup, []);
  assert.equal(app.saved.size, 0);
});
