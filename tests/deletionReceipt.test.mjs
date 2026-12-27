import assert from 'node:assert/strict';
import { randomFillSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const { outputText } = ts.transpileModule(readFileSync(new URL('../apps/mintea/lib/deletionReceipt.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
});

function client({ platform, saved = new Map(), now = () => Date.now(), fetch, beforeWrite, beforeRead }) {
  const exports = {};
  const secureCalls = [];
  const secure = (operation, callback) => async (key, ...args) => {
    assert.deepEqual(args.at(-1), { keychainAccessible: 'unlocked-device-only' });
    secureCalls.push(operation);
    return callback(key, ...args);
  };
  const modules = {
    'react-native': { Platform: { OS: platform } },
    'expo-crypto': { getRandomValues: randomFillSync },
    'expo-secure-store': {
      WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'unlocked-device-only',
      getItemAsync: secure('read', async (key) => { await beforeRead?.(); return saved.get(key) ?? null; }),
      setItemAsync: secure('write', async (key, value) => { await beforeWrite?.(); saved.set(key, value); }),
      deleteItemAsync: secure('delete', (key) => { saved.delete(key); }),
    },
    './authSession': { localSessionId: ({ login }) => login },
    './sessionStorage': { authSessionKey: 'fixture-auth' },
  };
  const browser = { sessionStorage: {
    getItem: (key) => saved.get(key) ?? null,
    setItem: (key, value) => { saved.set(key, value); },
    removeItem: (key) => { saved.delete(key); },
  } };
  new Function('exports', 'require', 'window', 'fetch', 'process', 'Date', outputText)(exports,
    (name) => modules[name], browser, fetch,
    { env: { EXPO_PUBLIC_SUPABASE_URL: 'https://mintea.example.test', EXPO_PUBLIC_SUPABASE_ANON_KEY: 'public-fixture-key' } },
    { now });
  return { ...exports, saved, secureCalls };
}

for (const platform of ['web', 'ios', 'android']) {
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
