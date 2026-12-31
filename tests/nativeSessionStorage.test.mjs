import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import ts from 'typescript';
import { AuthClient, AuthRetryableFetchError } from '@supabase/supabase-js';
import { forgetLocalSession, guardSessionWrites, localSessionId } from '../apps/mintea/lib/authSession.ts';
import { chunkKey, MAX_SECURE_CHUNK_BYTES, splitIntoChunks, utf8ByteLength } from '../packages/core/src/domain/secureChunks.ts';

const storageUrl = new URL('../apps/mintea/lib/nativeSessionStorage.ts', import.meta.url).href;
const helpersUrl = new URL('../packages/core/src/domain/secureChunks.ts', import.meta.url).href;
// Simulate a separate JS runtime for tests that must be able to change
// the native store while the current runtime holds its per-key queue.
const otherRuntimeUrl = storageUrl + '?other-runtime';
const hook = registerHooks({ resolve(specifier, context, nextResolve) {
  return nextResolve([storageUrl, otherRuntimeUrl].includes(context.parentURL) && specifier === '@mintea/core' ? helpersUrl : specifier, context);
} });
const { createNativeExitWarning, createNativeSessionStorage } = await import(storageUrl);
const otherRuntime = await import(otherRuntimeUrl);
hook.deregister();

const key = 'synthetic-auth-token';
const oldValue = JSON.stringify({ metadata: 'Café 👩🏽‍💻 記録'.repeat(400) });
const newValue = JSON.stringify({ metadata: '冬 🍵'.repeat(500) });
const retiredKey = `${key}.session-v2.legacy-retired`;
const stagedKey = `${key}.session-v2.staged`;
const bankPrefix = (bank) => `${key}.session-v2.${bank}`;

function memory() {
  const data = new Map();
  const operations = [];
  const store = { data, operations, before: async () => {}, after: async () => {} };
  store.activateSignIn = (key, pointer) => {
    operations.push(['activate', key]);
    assert.match(pointer, /^(?:session-v2:[ab]:[1-9]\d*|session-v3:[ab]:[1-9]\d*:[a-f0-9]{32})$/);
    data.set(key, pointer);
  };
  store.getItem = async (key) => {
    operations.push(['get', key]);
    await store.before('get', key);
    return data.get(key) ?? null;
  };
  store.setItem = async (key, value) => {
    operations.push(['set', key]);
    assert.ok(utf8ByteLength(value) <= MAX_SECURE_CHUNK_BYTES);
    await store.before('set', key);
    data.set(key, value);
    await store.after('set', key);
  };
  store.removeItem = async (key) => {
    operations.push(['remove', key]);
    await store.before('remove', key);
    data.delete(key);
    await store.after('remove', key);
  };
  return store;
}

function fixture() {
  const secure = memory();
  const legacy = memory();
  const open = () => createNativeSessionStorage(secure, legacy);
  const outside = () => otherRuntime.createNativeSessionStorage(secure, legacy);
  return { secure, legacy, open, outside, storage: open() };
}

function iosStore(secure, local) {
  return createNativeSessionStorage(secure, local, randomUUID);
}

test('the session adapter pairs new iOS logins with this app installation and leaves Android and web unchanged', async () => {
  const source = new URL('../apps/mintea/lib/sessionStorage.ts', import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(source, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const web = memory();
  const secure = memory();
  const keychain = {
    WHEN_UNLOCKED_THIS_DEVICE_ONLY: 6,
    getItemAsync: secure.getItem, setItemAsync: secure.setItem, deleteItemAsync: secure.removeItem,
    setItem(name, value, options) {
      assert.equal(options.keychainAccessible, keychain.WHEN_UNLOCKED_THIS_DEVICE_ONLY);
      secure.activateSignIn(name, value);
    },
  };
  function load(OS, local) {
    const modules = {
      '@react-native-async-storage/async-storage': { __esModule: true, default: local },
      '@supabase/supabase-js': { AuthRetryableFetchError },
      'expo-crypto': { randomUUID }, 'expo-secure-store': keychain, 'react-native': { Platform: { OS } },
      './authSession': { guardSessionWrites }, './nativeSessionStorage': { createNativeExitWarning, createNativeSessionStorage },
      './webAuthStorage': { createWebAuthStorage: () => web },
    };
    const exports = {};
    new Function('require', 'exports', 'process', outputText)(name => modules[name], exports,
      { env: { EXPO_PUBLIC_SUPABASE_URL: 'https://fixture.example.test' } });
    return exports;
  }
  const local = memory();
  const { authSessionKey: name, sessionStorage: ios } = load('ios', local);
  assert.equal(await ios.updateIfCurrent(name, raw => raw === null, [[name, oldValue]], [], () => {}), true);
  assert.match(secure.data.get(name), /^session-v3:/);
  assert.equal(await load('ios', local).sdkSessionStorage.getItem(name), oldValue);
  assert.equal(await load('ios', memory()).sdkSessionStorage.getItem(name), null);
  const android = load('android', memory());
  await android.sessionStorage.setItem(name, newValue);
  assert.match(secure.data.get(name), /^session-v2:/);
  assert.equal(await android.sdkSessionStorage.getItem(name), newValue);
  assert.equal(load('web', memory()).sessionStorage, web);
});

test('iOS restores an ordinary upgrade but requires a new login after reinstall, even with Keychain intact', async () => {
  const { secure, legacy, storage } = fixture();
  await storage.setItem(key, oldValue);
  const upgraded = iosStore(secure, legacy);
  assert.equal(await upgraded.inspectStoredSession(key), oldValue);
  assert.equal(await upgraded.getItem(key), oldValue);
  assert.equal(await upgraded.setIfCurrent(key, newValue, (raw) => raw === oldValue), true);
  assert.equal(await iosStore(secure, legacy).getItem(key), newValue);

  const local = memory();
  const reinstalled = iosStore(secure, local);
  assert.equal(await reinstalled.getItem(key), null);
  assert.equal(await reinstalled.inspectStoredSession(key), null);
  assert.equal(await iosStore(secure, legacy).getItem(key), null);
  assert.equal([...secure.data.values()].some(value => value.includes('metadata')), false);
  assert.equal(await reinstalled.updateIfCurrent(key, raw => raw === null, [[key, oldValue]]), true);
  assert.equal(await iosStore(secure, local).getItem(key), oldValue);
  assert.equal([...local.data.values()].some(value => value.includes('metadata')), false);
});

test('an older iOS session cannot be adopted on the first launch of a new installation', async () => {
  for (const method of ['getItem', 'inspectStoredSession', 'setIfCurrent', 'updateIfCurrent', 'removeIfCurrent']) {
    const { secure, storage } = fixture();
    await storage.setItem(key, oldValue);
    const local = memory();
    const fresh = iosStore(secure, local);
    const seen = [];
    const current = raw => { seen.push(raw); return raw === oldValue; };
    if (method === 'getItem' || method === 'inspectStoredSession') {
      assert.equal(await fresh[method](key), null);
    } else {
      if (method === 'setIfCurrent') assert.equal(await fresh.setIfCurrent(key, newValue, current), false);
      if (method === 'updateIfCurrent') assert.equal(await fresh.updateIfCurrent(key, current, [[key, newValue]]), false);
      if (method === 'removeIfCurrent') assert.equal(await fresh.removeIfCurrent(key, current, []), false);
      assert.deepEqual(seen, [null]);
    }
    assert.equal(await iosStore(secure, local).getItem(key), null);
    assert.equal(await iosStore(secure, local).inspectStoredSession(key), null);
  }
});

test('iOS requires the old app marker before accepting a numeric Keychain record', async () => {
  for (const marker of [null, 'invalid', '1']) {
    const { secure, legacy } = fixture();
    const chunks = splitIntoChunks(oldValue);
    secure.data.set(key, String(chunks.length));
    chunks.forEach((part, index) => secure.data.set(chunkKey(key, index), part));
    if (marker) legacy.data.set(retiredKey, marker);
    const ios = iosStore(secure, legacy);
    if (marker === '1') {
      assert.equal(await ios.getItem(key), oldValue);
      await ios.setItem(key, newValue);
      assert.match(secure.data.get(key), /^session-v3:/);
      assert.equal(await iosStore(secure, legacy).getItem(key), newValue);
    } else {
      assert.equal(await ios.inspectStoredSession(key), null);
      assert.equal(secure.operations.some(([op, name]) => op === 'get' && name.startsWith(key + '.chunk.')), false);
      assert.equal(await iosStore(secure, legacy).getItem(key), null);
    }
    assert.equal(secure.data.has(chunkKey(key, 0)), false);
  }
});

test('iOS reinstall cannot reopen an interrupted sign-out even if its warning is gone and cleanup fails', async () => {
  const { secure, legacy } = fixture();
  const original = session('first', randomUUID());
  const ios = iosStore(secure, legacy);
  await ios.setItem(key, JSON.stringify(original));
  const warning = createNativeExitWarning(legacy, key);
  await warning.mark(localSessionId(original));
  secure.before = async (op, name) => {
    if (op === 'set' && name === key) throw new Error('Locked');
  };
  await assert.rejects(forgetLocalSession(ios, key, original), /Locked/);
  assert.match(secure.data.get(key), /^session-v3:/);
  const fresh = memory();
  const chunk = chunkKey(bankPrefix('a'), 0);
  secure.before = async (op, name) => {
    if (op === 'remove' && name === chunk) throw new Error('Cleanup interrupted');
  };
  assert.equal(await iosStore(secure, fresh).getItem(key), null);
  assert.equal(secure.data.has(chunk), true);
  assert.equal(secure.data.get(key), 'session-v2:removed');
  secure.before = async () => {};
  assert.equal(await iosStore(secure, fresh).getItem(key), null);
  assert.equal(secure.data.has(chunk), false);
  assert.equal(await iosStore(secure, legacy).getItem(key), null);
});

test('a missing or incorrect installation value cannot restore a paired session, even with a legacy retirement marker', async () => {
  for (const replacement of [null, 'wrong', 'c'.repeat(32)]) {
    const { secure, legacy } = fixture();
    await iosStore(secure, legacy).setItem(key, oldValue);
    const local = memory();
    local.data.set(retiredKey, '1');
    if (replacement) local.data.set(key + '.session-v3.generation', replacement);
    assert.equal(await iosStore(secure, local).inspectStoredSession(key), null);
    assert.equal(await iosStore(secure, legacy).getItem(key), null);
  }
});

test('an inaccessible iOS installation record blocks access without retiring a valid sign-in', async () => {
  for (const upgrade of [false, true]) {
    const { secure, legacy, storage } = fixture();
    await (upgrade ? storage : iosStore(secure, legacy)).setItem(key, newValue);
    const before = new Map(secure.data);
    legacy.before = async action => { if (action === 'get') throw new Error('Locked'); };
    const locked = iosStore(secure, legacy);
    assert.equal(await locked.getItem(key), null);
    await assert.rejects(locked.inspectStoredSession(key), /Locked/);
    await assert.rejects(locked.setIfCurrent(key, oldValue, () => true), /Locked/);
    assert.deepEqual(secure.data, before);
    legacy.before = async () => {};
    assert.equal(await locked.inspectStoredSession(key), newValue);
  }
});

test('an explicit iOS removal can retire the login when its installation record cannot be read', async () => {
  const { secure, legacy } = fixture();
  const storage = iosStore(secure, legacy);
  await storage.setItem(key, oldValue);
  legacy.before = async op => { if (op === 'get') throw new Error('Read failed'); };
  await storage.removeItem(key);
  legacy.before = async () => {};
  assert.equal(await iosStore(secure, legacy).getItem(key), null);
  assert.equal(legacy.data.has(key + '.session-v3.generation'), false);
});

test('a failed retirement on reinstall cannot recreate the evidence needed to adopt an older sign-in', async () => {
  const { secure, storage } = fixture();
  await storage.setItem(key, oldValue);
  const local = memory();
  secure.before = async (op, name) => {
    if (op !== 'get' && name === key) throw new Error('Removal unavailable');
  };
  const fresh = iosStore(secure, local);
  assert.equal(await fresh.getItem(key), null);
  await assert.rejects(fresh.inspectStoredSession(key), /Removal unavailable/);
  await assert.rejects(fresh.removeItem(key), /Removal unavailable/);
  assert.equal(local.data.has(retiredKey), false);
  secure.before = async () => {};
  assert.equal(await iosStore(secure, local).getItem(key), null);
});

test('iOS can delete a pointer when a removal marker cannot be saved and the legacy login cannot return', async () => {
  const { secure, legacy } = fixture();
  const ios = iosStore(secure, legacy);
  await ios.setItem(key, oldValue);
  legacy.data.set(key, 'retired plaintext');
  secure.before = async (op, name) => {
    if (op === 'set' && name === key) throw new Error('No space');
  };
  await ios.removeItem(key);
  assert.equal(secure.data.has(key), false);
  assert.equal(legacy.data.has(key), false);
  assert.equal(await iosStore(secure, legacy).getItem(key), null);
});

for (const pause of ['marker read', 'tombstone write', 'chunk cleanup']) {
  test(`a delayed iOS ${pause} cannot retire a replacement login through another adapter`, { timeout: 5000 }, async () => {
    const { secure, storage } = fixture();
    await storage.setItem(key, oldValue);
    const local = memory();
    const started = Promise.withResolvers();
    const resume = Promise.withResolvers();
    const wait = async () => { started.resolve(); await resume.promise; };

    // The adapters wrap the same native storage with distinct objects.
    const stale = iosStore({
      ...secure,
      async setItem(name, value) {
        if (pause === 'tombstone write' && name === key && value === 'session-v2:removed') await wait();
        return secure.setItem(name, value);
      },
      async removeItem(name) {
        if (pause === 'chunk cleanup' && name.startsWith(bankPrefix('a'))) await wait();
        return secure.removeItem(name);
      },
    }, {
      ...local,
      async getItem(name) {
        const saved = await local.getItem(name);
        if (pause === 'marker read' && name === retiredKey) await wait();
        return saved;
      },
    });
    const newer = iosStore(secure, local);
    const pending = stale.getItem(key);
    await started.promise;
    let completed = false;
    const replacement = newer.setItem(key, newValue).then(() => { completed = true; });
    let overtook;
    try {
      await newer.setItem('independent', 'other record');
      assert.equal(await newer.getItem('independent'), 'other record');
      await new Promise(resolve => setImmediate(resolve));
      overtook = completed;
    } finally {
      resume.resolve();
    }
    assert.equal(await pending, null);
    await replacement;
    assert.equal(await iosStore(secure, local).getItem(key), newValue);
    assert.equal(overtook, false);
  });
}

test('a changed pointer from another runtime interrupts an iOS marker check', { timeout: 5000 }, async () => {
  const { secure, storage } = fixture();
  await storage.setItem(key, oldValue);
  const local = memory();
  const started = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const stale = iosStore(secure, { ...local, async getItem(name) {
    const saved = await local.getItem(name);
    if (name === retiredKey) { started.resolve(); await resume.promise; }
    return saved;
  } });
  const pending = stale.getItem(key);
  await started.promise;
  try {
    await otherRuntime.createNativeSessionStorage(secure, local, randomUUID).setItem(key, newValue);
  } finally {
    resume.resolve();
  }
  assert.equal(await pending, null);
  assert.equal(await iosStore(secure, local).getItem(key), newValue);
});

test('iOS publishes a replacement only after saving the local record and accepting the login', async () => {
  const { secure, legacy, storage } = fixture();
  await storage.setItem(key, oldValue);
  const ios = iosStore(secure, legacy);
  let commits = 0;
  let current = true;
  const login = () => ios.updateIfCurrent(key, raw => current && raw === oldValue, [[key, newValue]], [], () => commits++);
  legacy.before = async op => { if (op === 'set') throw new Error('Full'); };
  await assert.rejects(login(), /Full/);
  assert.equal(await iosStore(secure, legacy).getItem(key), oldValue);
  legacy.before = async () => {};
  legacy.after = async (op, name) => {
    if (op === 'set' && name.endsWith('.generation')) current = false;
  };
  assert.equal(await login(), false);
  assert.equal(commits, 0);
  assert.equal(await iosStore(secure, legacy).getItem(key), oldValue);
  current = true;
  legacy.after = async () => {};
  assert.equal(await login(), true);
  assert.equal(commits, 1);
  assert.equal(await iosStore(secure, legacy).getItem(key), newValue);
  assert.equal(await ios.removeIfCurrent(key, raw => raw === oldValue, []), false);
  assert.equal(await ios.removeIfCurrent(key, raw => raw === newValue, []), true);
  assert.equal(await iosStore(secure, legacy).getItem(key), null);
  assert.equal(legacy.data.has(key + '.session-v3.generation'), false);
});

test('iOS reinstall ignores an earlier verifier and never asks the SDK to refresh the saved account', async () => {
  const { secure, legacy } = fixture();
  const storage = iosStore(secure, legacy);
  const verifier = key + '-code-verifier';
  const expired = JSON.stringify({ ...session('old', 'first'), refresh_token: 'old', expires_at: 1 });
  await storage.setItem(key, expired);
  await storage.setItem(verifier, 'old verifier');
  const fresh = iosStore(secure, memory());
  let attempts = 0;
  const guarded = guardSessionWrites(fresh, key, () => new AuthRetryableFetchError('stale', 409),
    async () => { attempts++; throw new Error('Unexpected network request'); });
  const auth = new AuthClient({ url: 'https://fixture.invalid/auth/v1', storage: guarded, storageKey: key,
    autoRefreshToken: false, detectSessionInUrl: false, fetch: guarded.fetch });
  try {
    const { data, error } = await auth.getSession();
    assert.equal(error, null);
    assert.equal(data.session, null);
    assert.equal(attempts, 0);
    assert.equal(await fresh.updateIfCurrent(key, raw => raw === null, [[key, oldValue]], [[verifier, 'old verifier']]), false);
    assert.equal(await fresh.getItem(verifier), null);
    await fresh.setItem(verifier, 'new verifier');
    assert.equal(await fresh.updateIfCurrent(key, raw => raw === null,
      [[key, newValue], [verifier, null]], [[verifier, 'new verifier']]), true);
    assert.equal(await fresh.getItem(key), newValue);
    assert.equal(await fresh.getItem(verifier), null);
  } finally {
    await auth.dispose();
  }
});

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

test('native sign-in inspection confirms absence only with a missing credential or durable removal', async () => {
  const { secure, legacy, storage } = fixture();
  assert.equal(await storage.inspectStoredSession(key), null);
  legacy.data.set(key, oldValue);
  assert.equal(await storage.inspectStoredSession(key), oldValue);

  await storage.setItem(key, newValue);
  assert.equal(await storage.inspectStoredSession(key), newValue);
  const pointer = secure.data.get(key);
  const first = chunkKey(bankPrefix(pointer.split(':')[1]), 0);
  const chunk = secure.data.get(first);
  secure.data.delete(first);
  await assert.rejects(storage.inspectStoredSession(key), /storage is unavailable/);
  secure.data.set(first, chunk);

  secure.data.set(key, 'invalid manifest');
  await assert.rejects(storage.inspectStoredSession(key), /storage is unavailable/);
  secure.data.set(key, pointer);
  secure.before = async (action, name) => {
    if (action === 'get' && name === key) throw new Error('Keystore locked');
  };
  assert.equal(await storage.getItem(key), null);
  await assert.rejects(storage.inspectStoredSession(key), /Keystore locked/);
  secure.before = async () => {};

  await storage.removeItem(key);
  assert.equal(await storage.inspectStoredSession(key), null);
});

for (const scenario of ['replacement session', 'verifier removal fails']) {
  test(`SDK revocation with conditional cleanup (${scenario})`, { timeout: 5000 }, async (t) => {
    const { secure, storage, open } = fixture();
    const verifier = key + '-code-verifier';
    const user = key + '-user';
    const first = { ...session('first', 'first'), refresh_token: 'first', expires_at: Math.floor(Date.now() / 1000) + 3600 };
    const next = { ...first, ...session('second', 'next'), refresh_token: 'second' };
    await storage.setItem(key, JSON.stringify(first));
    await storage.setItem(user, 'previous user');
    await storage.setItem(verifier, 'previous verifier');
    const entered = Promise.withResolvers();
    const reply = Promise.withResolvers();
    const guarded = guardSessionWrites(storage, key, () => new AuthRetryableFetchError('Session changed.', 409),
      async (url, init) => {
        assert.equal(new URL(url).pathname, '/auth/v1/user');
        assert.equal(new Headers(init.headers).get('Authorization'), 'Bearer ' + first.access_token);
        entered.resolve();
        return reply.promise;
      });
    const auth = new AuthClient({ url: 'https://fixture.invalid/auth/v1', storage: guarded, storageKey: key,
      autoRefreshToken: false, detectSessionInUrl: false, skipAutoInitialize: true, persistSession: true, fetch: guarded.fetch });
    t.after(() => auth.dispose());
    const events = [];
    auth.onAuthStateChange((event) => { events.push(event); });
    const check = auth.getUser(first.access_token);
    await entered.promise;
    if (scenario === 'replacement session') {
      await storage.setItem(key, JSON.stringify(next));
    } else {
      secure.before = async (action, name) => {
        if (name === verifier && action !== 'get') throw new Error('Verifier is locked');
      };
    }
    reply.resolve(Response.json({ code: 'session_not_found', message: 'Expired' },
      { status: 401, headers: { 'X-Supabase-Api-Version': '2024-01-01' } }));
    assert.equal((await check).error?.name, 'AuthSessionMissingError');
    assert.ok(events.includes('SIGNED_OUT'), 'The SDK emits even when the original credential was replaced');
    if (scenario === 'replacement session') {
      assert.equal(await open().getItem(key), JSON.stringify(next));
      assert.equal(await storage.getItem(verifier), 'previous verifier');
    } else {
      assert.equal(await open().getItem(key), null);
      assert.equal(await open().getItem(user), null);
      assert.equal(await storage.getItem(verifier), null);
    }
  });
}

test('a native startup refresh retry leaves a newly published recovery verifier intact', async () => {
  const { storage, open } = fixture();
  const verifier = key + '-code-verifier';
  const saved = JSON.stringify({ user: { id: 'first' }, access_token: 'first-token', refresh_token: 'first-refresh', expires_at: 1 });
  await storage.setItem(key, saved);
  await storage.setItem(verifier, 'first verifier');
  let calls = 0;
  const guarded = guardSessionWrites(storage, key, () => new AuthRetryableFetchError('stale refresh', 409), async (url, init) => {
    assert.equal(new URL(url).searchParams.get('grant_type'), 'refresh_token');
    assert.equal(JSON.parse(init.body).refresh_token, 'first-refresh');
    if (++calls === 1) {
      assert.equal(await storage.updateIfCurrent(key, (raw) => raw === saved,
        [[verifier, 'new recovery verifier']], [[verifier, 'first verifier']]), true);
      return Response.json({ error: 'Fixture temporarily unavailable' }, { status: 503 });
    }
    return Response.json({ error: 'invalid_grant', error_description: 'Fixture expired' }, { status: 400 });
  });
  const auth = new AuthClient({ url: 'https://example.test/auth/v1', storage: guarded, storageKey: key,
    autoRefreshToken: true, detectSessionInUrl: false, skipAutoInitialize: true, persistSession: true, fetch: guarded.fetch });
  try {
    await auth.initialize();
    assert.equal(calls, 2);
    assert.equal(await open().getItem(verifier), 'new recovery verifier');
    assert.equal(await open().getItem(key), saved);
  } finally {
    await auth.dispose();
  }
});

test('a failed native refresh cannot delete a recovery verifier written during removal staging', { timeout: 5000 }, async () => {
  const { secure, storage, open } = fixture();
  const verifier = `${key}-code-verifier`;
  const userKey = `${key}-user`;
  const saved = JSON.stringify({ user: { id: 'first' }, access_token: 'first-token', refresh_token: 'first-refresh' });
  await storage.setItem(key, saved);
  await storage.setItem(verifier, 'old verifier');
  await storage.setItem(userKey, 'old user');
  const guarded = guardSessionWrites(storage, key, () => new Error('stale refresh'), async () =>
    Response.json({ error: 'invalid_grant' }, { status: 400 }));
  await guarded.fetch('https://example.test/auth/v1/token?grant_type=refresh_token', {
    method: 'POST', body: JSON.stringify({ refresh_token: 'first-refresh' }),
  });

  const entered = deferred();
  const resume = deferred();
  secure.after = async (action, name) => {
    if (action !== 'set' || name !== stagedKey) return;
    entered.resolve();
    await resume.promise;
  };
  const removing = guarded.removeItem(key);
  await entered.promise;
  await guarded.setItem(verifier, 'new recovery verifier');
  resume.resolve();
  await removing;

  const restarted = open();
  assert.equal(await restarted.getItem(key), null);
  assert.equal(await restarted.getItem(userKey), null);
  assert.equal(await restarted.getItem(verifier), 'new recovery verifier');
});

test('the SDK refresh cleanup leaves a later native OAuth verifier available for its callback', async () => {
  const { storage, open } = fixture();
  const verifier = `${key}-code-verifier`;
  const saved = JSON.stringify({ user: { id: 'first' }, access_token: 'first-token', refresh_token: 'first-refresh', expires_at: 1 });
  await storage.setItem(key, saved);
  await storage.setItem(verifier, JSON.stringify('old verifier'));

  const guarded = guardSessionWrites(storage, key, () => new AuthRetryableFetchError('stale refresh', 409), async (url, init) => {
    assert.equal(new URL(url).searchParams.get('grant_type'), 'refresh_token');
    assert.equal(JSON.parse(init.body).refresh_token, 'first-refresh');
    return Response.json({ error: 'invalid_grant', error_description: 'Fixture expired' }, { status: 400 });
  });
  let newVerifier;
  const auth = new AuthClient({ url: 'https://example.test/auth/v1', storage: {
    ...guarded,
    async removeItem(name) {
      await guarded.removeItem(name);
      if (name !== key) return;
      // A new sign-in can start after the session removal has committed and
      // before GoTrue calls removeItem on the verifier as part of that exit.
      const { data, error } = await auth.signInWithOAuth({ provider: 'google', options: { skipBrowserRedirect: true } });
      assert.ifError(error);
      assert.equal(new URL(data.url).searchParams.get('code_challenge_method'), 's256');
      newVerifier = await storage.getItem(verifier);
      assert.ok(newVerifier);
    },
  }, storageKey: key, flowType: 'pkce', autoRefreshToken: false, detectSessionInUrl: false,
  skipAutoInitialize: true, persistSession: true, fetch: guarded.fetch });
  try {
    assert.ok((await auth.refreshSession()).error);
    const restarted = open();
    assert.equal(await restarted.getItem(key), null);
    assert.ok(await restarted.getItem(verifier) === newVerifier, 'the verifier belongs to the new OAuth attempt');
    // The app reserves the verifier and exchanges the callback code through
    // isolated SDK storage. Its explicit consumption must still remove it.
    assert.equal(await storage.updateIfCurrent(key, (raw) => raw === null,
      [[verifier, null]], [[verifier, newVerifier]]), true);
    assert.equal(await restarted.getItem(verifier), null);
  } finally {
    await auth.dispose();
  }
});

test('older numeric chunks remain readable and the next write retires them and plaintext', async () => {
  const { secure, legacy, storage, open } = fixture();
  const chunks = splitIntoChunks(oldValue);
  secure.data.set(key, String(chunks.length));
  for (const [index, chunk] of chunks.entries()) secure.data.set(`${key}.chunk.${index}`, chunk);
  legacy.data.set(key, 'stale plaintext');
  assert.equal(await storage.getItem(key), oldValue);
  assert.equal(legacy.data.has(key), false);
  await storage.setItem(key, newValue);
  assert.equal(await open().getItem(key), newValue);
  assert.ok([...secure.data.keys()].every((entry) => !entry.startsWith(`${key}.chunk.`)));
});

test('an abandoned staged tombstone does not retire a numeric or plaintext session on upgrade', async () => {
  for (const format of ['numeric', 'plaintext']) {
    const { secure, legacy, open } = fixture();
    if (format === 'numeric') {
      const chunks = splitIntoChunks(oldValue);
      secure.data.set(key, String(chunks.length));
      for (const [index, chunk] of chunks.entries()) secure.data.set(`${key}.chunk.${index}`, chunk);
    } else legacy.data.set(key, oldValue);
    secure.data.set(stagedKey, 'session-v2:removed:1');
    const storage = open();
    assert.equal(await storage.getItem(key), oldValue);
    assert.equal(await storage.setIfCurrent(key, newValue, (raw) => raw === oldValue), true);
    assert.equal(secure.data.has(stagedKey), false);
    assert.equal(await open().getItem(key), newValue);
  }
});

test('legacy adoption is committed before retirement, and its marker prevents re-adoption after keystore loss', async () => {
  const { secure, legacy, storage, open } = fixture();
  legacy.data.set(key, oldValue);
  secure.before = async (action, name) => {
    if (action === 'set' && name === key) throw new Error('unavailable');
  };
  assert.equal(await storage.getItem(key), null);
  assert.equal(legacy.data.get(key), oldValue);
  assert.equal(legacy.data.has(retiredKey), false);

  secure.before = async () => {};
  legacy.before = async (action, name) => {
    if (action === 'remove' && name === key) throw new Error('cleanup interrupted');
  };
  assert.equal(await open().getItem(key), oldValue);
  assert.equal(legacy.data.get(retiredKey), '1');
  assert.equal(legacy.data.get(key), oldValue);
  secure.data.clear();
  assert.equal(await open().getItem(key), null);
  assert.equal(secure.data.has(key), false);
});

test('invalid, oversized and incomplete secure manifests never fall back to plaintext', async () => {
  for (const raw of ['2', '01', '1e4', '999999999999999999999999', 'session-v2:a:65', 'session-v2:b:2']) {
    const { secure, legacy, storage } = fixture();
    secure.data.set(key, raw);
    legacy.data.set(key, oldValue);
    assert.equal(await storage.getItem(key), null);
    assert.ok(secure.operations.filter(([action]) => action === 'get').length <= 3, raw);
    assert.ok(!legacy.operations.some(([action, name]) => action === 'get' && name === key), raw);
  }

  const { secure, legacy, storage } = fixture();
  legacy.data.set(key, oldValue);
  secure.before = async (action) => { if (action === 'get') throw new Error('keystore locked'); };
  assert.equal(await storage.getItem(key), null);
  assert.deepEqual(legacy.operations, []);
});

test('large Unicode is lossless, oversized writes are bounded, and an empty stored value survives', async () => {
  const { storage, open } = fixture();
  const maximum = '🙂'.repeat(MAX_SECURE_CHUNK_BYTES / 4 * 64);
  await storage.setItem(key, maximum);
  assert.equal(await open().getItem(key), maximum);
  await assert.rejects(storage.setItem(key, maximum + 'x'), /exceeds the supported secure storage size/);
  assert.equal(await open().getItem(key), maximum);
  await storage.setItem(key, '');
  assert.equal(await open().getItem(key), '');
});

test('interrupting a chunk write or final manifest preserves the previous commit across a restart', async () => {
  for (const fault of [`${bankPrefix('b')}.chunk.1`, key]) {
    const { secure, storage, open } = fixture();
    await storage.setItem(key, oldValue);
    secure.before = async (action, name) => {
      if (action === 'set' && name === fault) throw new Error('interrupted');
    };
    await assert.rejects(storage.setItem(key, newValue), /interrupted/);
    assert.ok(secure.data.has(bankPrefix('b')));
    secure.before = async () => {};
    const restarted = open();
    assert.equal(await restarted.getItem(key), oldValue);
    assert.ok([...secure.data.keys()].every((entry) => !entry.startsWith(bankPrefix('b'))));
    await restarted.setItem(key, newValue);
    assert.equal(await restarted.getItem(key), newValue);
    assert.ok([...secure.data.keys()].every((entry) => !entry.startsWith(bankPrefix('a'))));
  }
});

test('canceling a conditional credential publication during staging preserves the old commit', async () => {
  const { secure, storage, open } = fixture();
  await storage.setItem(key, oldValue);
  const entered = deferred();
  const resume = deferred();
  secure.before = async (action, name) => {
    if (action === 'set' && name === stagedKey) {
      entered.resolve();
      await resume.promise;
    }
  };
  let current = true;
  const publish = storage.updateIfCurrent(key, (raw) => current && raw === oldValue,
    [[key, newValue]], [], () => assert.fail('Canceled credentials must not be published.'));
  await entered.promise;
  current = false;
  resume.resolve();
  assert.equal(await publish, false);
  assert.equal(await open().getItem(key), oldValue);
});

test('a lost staging acknowledgment follows the current decision before committing the credential', async () => {
  for (const initial of [null, oldValue]) for (const canceled of [true, false]) {
    const { secure, storage, open } = fixture();
    if (initial) await storage.setItem(key, initial);
    const entered = deferred();
    const resume = deferred();
    let current = true;
    let commits = 0;
    secure.after = async (action, name) => {
      if (name !== stagedKey || action !== 'set') return;
      entered.resolve();
      await resume.promise;
      throw new Error('lost native acknowledgment');
    };
    const result = storage.updateIfCurrent(key, (raw) => current && raw === initial, [[key, newValue]], [], () => commits++);
    await entered.promise;
    current = !canceled;
    resume.resolve();
    assert.equal(await result, !canceled);
    assert.equal(commits, canceled ? 0 : 1);
    assert.equal(await open().getItem(key), canceled ? initial : newValue);
  }
});

test('first and replacement sign-ins activate their short manifest in the same turn as the session callback', async () => {
  const { secure, storage, open } = fixture();
  let turn = 'preparing';
  const activate = secure.activateSignIn;
  secure.activateSignIn = (name, pointer) => {
    assert.equal(name, key);
    assert.equal(turn, 'preparing');
    activate(name, pointer);
    turn = 'activated';
    queueMicrotask(() => { turn = 'later'; });
  };
  let commits = 0;
  const accepted = await storage.updateIfCurrent(key, (raw) => raw === null, [[key, oldValue]], [], () => {
    assert.equal(turn, 'activated');
    commits++;
  });
  assert.equal(accepted, true);
  assert.equal(commits, 1);
  assert.equal(await open().getItem(key), oldValue);
  turn = 'preparing';
  assert.equal(await storage.updateIfCurrent(key, (raw) => raw === oldValue, [[key, newValue]], [], () => {
    assert.equal(turn, 'activated');
    commits++;
  }), true);
  assert.equal(commits, 2);
  assert.equal(await open().getItem(key), newValue);
  assert.deepEqual(secure.operations.filter(([operation]) => operation === 'activate'), [['activate', key], ['activate', key]]);
  assert.equal(await storage.updateIfCurrent(key, (raw) => raw === newValue, [[key, oldValue]]), true);
  assert.equal(secure.operations.filter(([operation]) => operation === 'activate').length, 2,
    'ordinary credential refresh still uses asynchronous storage');
  assert.equal(await open().getItem(key), oldValue);
});

test('a failed replacement link keeps the original login through a restart', async () => {
  const { secure, storage, open } = fixture();
  await storage.setItem(key, oldValue);
  const activate = secure.activateSignIn;
  secure.activateSignIn = () => { throw new Error('keystore unavailable'); };
  await assert.rejects(storage.updateIfCurrent(key, (raw) => raw === oldValue, [[key, newValue]], [],
    () => assert.fail('A failed link must not be accepted.')), /keystore unavailable/);
  assert.equal(await open().getItem(key), oldValue);
  secure.activateSignIn = activate;
  let accepted = false;
  assert.equal(await storage.updateIfCurrent(key, (raw) => raw === oldValue, [[key, newValue]], [],
    () => { accepted = true; }), true);
  assert.equal(accepted, true);
  assert.equal(await open().getItem(key), newValue);
});

test('failure to activate a sign-in never opens it and a later login can still succeed', async () => {
  const { secure, storage, open } = fixture();
  const activate = secure.activateSignIn;
  secure.activateSignIn = () => { throw new Error('unavailable'); };
  await assert.rejects(storage.updateIfCurrent(key, (raw) => raw === null, [[key, oldValue]], [],
    () => assert.fail('Failed activation must not publish a session.')), /unavailable/);
  assert.equal(await open().getItem(key), null);
  secure.activateSignIn = activate;
  assert.equal(await storage.updateIfCurrent(key, (raw) => raw === null, [[key, newValue]], [], () => {}), true);
  assert.equal(await open().getItem(key), newValue);
});

test('a lost final pointer acknowledgment still reports an already committed refresh', async () => {
  const { secure, storage, open } = fixture();
  await storage.setItem(key, oldValue);
  const entered = deferred();
  const resume = deferred();
  let current = true;
  secure.after = async (action, name) => {
    if (action !== 'set' || name !== key) return;
    entered.resolve();
    await resume.promise;
    throw new Error('lost final acknowledgment');
  };
  const result = storage.updateIfCurrent(key, (raw) => current && raw === oldValue,
    [[key, newValue]]);
  await entered.promise;
  current = false;
  resume.resolve();
  assert.equal(await result, true);
  assert.equal(await open().getItem(key), newValue);
});

test('a rejected pointer write that never landed cannot publish a credential', async () => {
  const { secure, storage, open } = fixture();
  await storage.setItem(key, oldValue);
  secure.before = async (action, name) => {
    if (action === 'set' && name === key) throw new Error('keystore locked');
  };
  await assert.rejects(storage.updateIfCurrent(key, (raw) => raw === oldValue, [[key, newValue]]), /keystore locked/);
  assert.equal(await open().getItem(key), oldValue);
});

test('a canceled credential publication never rolls back a newer writer', async () => {
  for (const lost of [false, true]) {
    const { secure, storage, open, outside } = fixture();
    await storage.setItem(key, oldValue);
    const entered = deferred();
    const resume = deferred();
    let current = true;
    let first = true;
    secure.after = async (action, name) => {
      if (!first || action !== 'set' || name !== stagedKey) return;
      first = false;
      entered.resolve();
      await resume.promise;
      if (lost) throw new Error('lost native acknowledgment');
    };
    const result = storage.updateIfCurrent(key, (raw) => current && raw === oldValue,
      [[key, newValue]], [], () => assert.fail('A displaced writer must not publish.'));
    await entered.promise;
    current = false;
    await outside().setItem(key, 'replacement');
    resume.resolve();
    assert.equal(await result, false);
    assert.equal(await open().getItem(key), 'replacement');
  }
});

test('restart cannot restore a canceled credential even when cleanup writes fail', async () => {
  for (const initial of [null, oldValue]) {
    const { secure, storage, open } = fixture();
    if (initial !== null) await storage.setItem(key, initial);
    const entered = deferred();
    const resume = deferred();
    let canceled = false;
    secure.before = async (action) => {
      if (canceled && action !== 'get') throw new Error('keystore no longer accepts writes');
    };
    secure.after = async (action, name) => {
      if (action !== 'set' || (name !== stagedKey && name !== key)) return;
      entered.resolve();
      await resume.promise;
    };
    const publish = storage.updateIfCurrent(key, (raw) => !canceled && raw === initial, [[key, newValue]],
      [], () => assert.fail('Canceled credentials must not be published.'));
    await entered.promise;
    canceled = true;
    resume.resolve();
    const result = await publish.catch((error) => error.message);
    assert.equal(await open().getItem(key), initial);
    assert.equal(secure.data.has(stagedKey), true);
    assert.equal(result, false);
  }
});

test('a failed shorter-value cleanup does not fail the committed save, and sign-out retries it', async () => {
  const { secure, storage, open } = fixture();
  await storage.setItem(key, oldValue);
  secure.before = async (action, name) => {
    if (action === 'remove' && name.startsWith(bankPrefix('a'))) throw new Error('cleanup paused');
  };
  await storage.setItem(key, 'new');
  assert.equal(await storage.getItem(key), 'new');
  assert.ok(secure.data.has(bankPrefix('a')));
  secure.before = async () => {};
  await storage.removeItem(key);
  assert.equal(await open().getItem(key), null);
  assert.deepEqual([...secure.data.keys()], [key]);
});

test('removal persists across restart even if chunk and plaintext cleanup are interrupted', async () => {
  const { secure, legacy, storage, open } = fixture();
  await storage.setItem(key, oldValue);
  // Model an old plaintext copy and a partial write in the inactive bank.
  legacy.data.delete(retiredKey);
  legacy.data.set(key, 'stale plaintext');
  secure.data.set(bankPrefix('b'), '2');
  secure.data.set(`${bankPrefix('b')}.chunk.1`, 'unfinished');
  secure.before = async (action) => { if (action === 'remove') throw new Error('interrupted'); };
  legacy.before = async (action) => { if (action === 'remove') throw new Error('interrupted'); };
  // A new instance ensures the retirement cache is cold as it is on startup.
  await open().removeItem(key);
  assert.equal(await open().getItem(key), null);
  assert.equal(secure.data.get(key), 'session-v2:removed');

  secure.before = async () => {};
  legacy.before = async () => {};
  assert.equal(await open().getItem(key), null);
  assert.deepEqual([...secure.data.keys()], [key]);
  assert.equal(legacy.data.has(key), false);

  await storage.setItem(key, newValue);
  assert.equal(await open().getItem(key), newValue);
});

test('failed tombstone write falls back to deleting the pointer after retiring legacy', async () => {
  const { secure, legacy, storage, open } = fixture();
  await storage.setItem(key, oldValue);
  legacy.data.set(key, 'stale plaintext');
  secure.before = async (action, name) => {
    if (action === 'set' && name === key) throw new Error('could not write');
  };
  await storage.removeItem(key);
  assert.equal(await open().getItem(key), null);
  assert.equal(secure.data.has(key), false);
  assert.equal(legacy.data.has(key), false);
});

test('unconditional removal requires retirement or confirmed absence of plaintext', async () => {
  for (const recoverable of [true, false]) {
    const { secure, legacy, storage, open } = fixture();
    await storage.setItem(key, newValue);
    legacy.data.delete(retiredKey);
    if (recoverable) legacy.data.set(key, oldValue);
    legacy.before = async (action) => {
      if (action !== 'get') throw new Error('legacy store is read-only');
    };

    if (recoverable) {
      await assert.rejects(storage.removeItem(key), /legacy sign-in/i);
      assert.equal(await storage.getItem(key), null);
      assert.equal(legacy.data.get(key), oldValue);
      legacy.before = async () => {};
    }
    await storage.removeItem(key);
    secure.data.clear();
    assert.equal(await open().getItem(key), null);
  }
});

test('an unavailable keystore makes removal reject and suppresses reads until a later write', async () => {
  const { secure, storage } = fixture();
  await storage.setItem(key, oldValue);
  secure.before = async () => { throw new Error('locked'); };
  await assert.rejects(storage.removeItem(key), /locked/);
  secure.before = async () => {};
  assert.equal(await storage.getItem(key), null);
  await storage.setItem(key, newValue);
  assert.equal(await storage.getItem(key), newValue);
});

test('conditional removal distinguishes a failed durable read and preserves replacement credentials', async () => {
  const { secure, storage, open } = fixture();
  const verifier = `${key}-code-verifier`;
  await storage.setItem(key, oldValue);
  await storage.setItem(verifier, 'verifier');
  secure.before = async (action, name) => {
    if (action === 'get' && name === key) throw new Error('locked');
  };
  assert.equal(await storage.getItem(key), null);
  await assert.rejects(storage.removeIfCurrent(key, () => assert.fail('Storage read did not succeed'), [verifier]), /locked/);

  secure.before = async () => {};
  await storage.setItem(key, newValue);
  assert.equal(await storage.removeIfCurrent(key, (value) => value === oldValue, [verifier]), false);
  assert.equal(await open().getItem(key), newValue);
  assert.equal(await open().getItem(verifier), 'verifier');
});

test('replacing a pending conditional removal preserves the session and every related record', async () => {
  const related = [`${key}-code-verifier`, 'password-reset', 'native-oauth'];
  for (const stage of ['read', 'before-stage', 'after-stage', 'after-stage-error', 'legacy-only']) {
    const { secure, legacy, storage, open } = fixture();
    if (stage === 'legacy-only') legacy.data.set(key, oldValue);
    else await storage.setItem(key, oldValue);
    for (const name of related) await storage.setItem(name, `record:${name}`);
    const previousSecure = new Map(secure.data);
    const previousLegacy = new Map(legacy.data);
    const entered = deferred();
    const resume = deferred();
    let waiting = true;
    const pause = async (action, name) => {
      const match = stage === 'read' ? action === 'get' && name === `${bankPrefix('a')}.chunk.0`
        : action === 'set' && name === stagedKey;
      if (!waiting || !match) return;
      waiting = false;
      entered.resolve();
      await resume.promise;
      if (stage === 'after-stage-error') throw new Error('native acknowledgment lost');
    };
    if (stage.startsWith('after-stage') || stage === 'legacy-only') secure.after = pause;
    else secure.before = pause;

    let current = true;
    const removing = storage.removeIfCurrent(key, (raw) => current && raw === oldValue, related);
    await entered.promise;
    current = false;
    resume.resolve();
    assert.equal(await removing, false, stage);
    assert.deepEqual(secure.data, previousSecure, stage);
    assert.deepEqual(legacy.data, previousLegacy, stage);
    const restarted = open();
    assert.equal(await restarted.getItem(key), oldValue, stage);
    for (const name of related) assert.equal(await restarted.getItem(name), `record:${name}`, stage);
  }
});

test('canceling after a staged removal cannot overwrite a newer session', async () => {
  for (const independentWriter of [false, true]) {
    const { secure, storage, open, outside } = fixture();
    await storage.setItem(key, oldValue);
    const verifier = `${key}-code-verifier`;
    await storage.setItem(verifier, 'old verifier');
    const entered = deferred();
    const resume = deferred();
    let staged = false;
    secure.after = async (action, name) => {
      if (staged || action !== 'set' || name !== stagedKey) return;
      staged = true;
      entered.resolve();
      await resume.promise;
    };
    let current = true;
    const removing = storage.removeIfCurrent(key, (raw) => current && raw === oldValue, [verifier]);
    await entered.promise;
    current = false;
    const newer = independentWriter ? outside() : storage;
    const write = newer.setItem(key, newValue);
    await newer.setItem(verifier, 'new verifier');
    if (independentWriter) await write;
    resume.resolve();
    assert.equal(await removing, false);
    await write;
    assert.equal(await open().getItem(key), newValue);
    assert.equal(await open().getItem(verifier), 'new verifier');
  }
});

test('restart keeps the original session and verifier if a canceled removal cannot clean up', async () => {
  const { secure, storage, open } = fixture();
  const verifier = `${key}-code-verifier`;
  await storage.setItem(key, oldValue);
  await storage.setItem(verifier, 'verifier');
  const entered = deferred();
  const resume = deferred();
  let canceled = false;
  secure.before = async (action) => {
    if (canceled && action !== 'get') throw new Error('keystore no longer accepts writes');
  };
  secure.after = async (action, name) => {
    if (action !== 'set' || (name !== stagedKey && name !== key)) return;
    entered.resolve();
    await resume.promise;
  };
  const removing = storage.removeIfCurrent(key, (raw) => !canceled && raw === oldValue, [verifier]);
  await entered.promise;
  canceled = true;
  resume.resolve();
  const result = await removing.catch((error) => error.message);
  const restarted = open();
  assert.equal(await restarted.getItem(key), oldValue);
  assert.equal(await restarted.getItem(verifier), 'verifier');
  assert.equal(secure.data.has(stagedKey), true);
  assert.equal(result, false);
});

test('a canceled sign-out can reject an uncommitted marker without retiring related records', async () => {
  const { secure, storage, open } = fixture();
  const verifier = `${key}-code-verifier`;
  await storage.setItem(key, oldValue);
  await storage.setItem(verifier, 'verifier');
  const entered = deferred();
  const resume = deferred();
  let rejectedTombstone = false;
  secure.before = async (action, name) => {
    if (action === 'set' && name === key) {
      rejectedTombstone = true;
      throw new Error('tombstone unavailable');
    }
    if (rejectedTombstone && action === 'get' && name === key) {
      entered.resolve();
      await resume.promise;
    }
  };
  let current = true;
  const removing = storage.removeIfCurrent(key, (raw) => current && raw === oldValue, [verifier]);
  await entered.promise;
  current = false;
  resume.resolve();
  assert.equal(await removing, false);
  assert.equal(await open().getItem(key), oldValue);
  assert.equal(await open().getItem(verifier), 'verifier');
});

test('a checked sign-out never deletes an unidentifiable pointer after the marker fails', async () => {
  const { secure, storage, open } = fixture();
  const previous = session('reader', 'original');
  const verifier = key + '-code-verifier';
  await storage.setItem(key, JSON.stringify(previous));
  await storage.setItem(verifier, 'original verifier');
  const pointer = secure.data.get(key);
  let unreadable = false;
  secure.before = async (action, name) => {
    if (name !== key) return;
    if (action === 'set') throw new Error('cannot write marker');
    if (action === 'get' && unreadable) throw new Error('keystore locked');
  };
  secure.after = async (action, name) => {
    if (action !== 'remove' || name !== key) return;
    unreadable = true;
    throw new Error('lost deletion acknowledgment');
  };
  await assert.rejects(forgetLocalSession(storage, key, previous), /cannot write marker/);
  assert.equal(secure.operations.some(([action, name]) => action === 'remove' && name === key), false);
  assert.equal(secure.data.get(key), pointer);
  assert.equal(await storage.getItem(key), null);
  assert.equal(await open().getItem(verifier), 'original verifier');
  secure.before = async () => {};
  assert.deepEqual(await forgetLocalSession(storage, key, previous), { accessToken: previous.access_token });
  assert.equal(await open().getItem(key), null);
  assert.equal(await open().getItem(verifier), null);
});

test('a lost final removal acknowledgment still reports the committed removal', async () => {
  const { secure, storage, open } = fixture();
  const verifier = key + '-code-verifier';
  await storage.setItem(key, oldValue);
  await storage.setItem(verifier, 'verifier');
  const entered = deferred();
  const resume = deferred();
  let current = true;
  secure.after = async (action, name) => {
    if (name !== key || action !== 'set') return;
    entered.resolve();
    await resume.promise;
    throw new Error('lost final acknowledgment');
  };
  const result = storage.removeIfCurrent(key, (raw) => current && raw === oldValue, [verifier]);
  await entered.promise;
  current = false;
  resume.resolve();
  assert.equal(await result, true);
  assert.equal(await open().getItem(key), null);
  assert.equal(await open().getItem(verifier), null);
});

test('a sign-up started from the sign-out callback keeps its verifier after private cleanup', { timeout: 5000 }, async () => {
  const { secure, storage, open } = fixture();
  const verifier = `${key}-code-verifier`;
  const userKey = `${key}-user`;
  const previous = session('first', 'original');
  await storage.setItem(key, JSON.stringify(previous));
  await storage.setItem(verifier, 'old verifier');
  await storage.setItem(userKey, 'old user');
  const entered = deferred();
  const resume = deferred();
  secure.before = async (action, name) => {
    if (action !== 'remove' || name !== stagedKey) return;
    entered.resolve();
    await resume.promise;
  };
  let newSignup;
  const removing = forgetLocalSession(storage, key, previous, [userKey], () => true, () => {
    newSignup = storage.setItem(verifier, 'new sign-up verifier');
  });
  await entered.promise;
  assert.ok(newSignup);
  await newSignup;
  resume.resolve();
  assert.deepEqual(await removing, { accessToken: previous.access_token });

  const restarted = open();
  assert.equal(await restarted.getItem(key), null);
  assert.equal(await restarted.getItem(userKey), null);
  assert.equal(await restarted.getItem(verifier), 'new sign-up verifier');
  const replacement = JSON.stringify(session('second', 'replacement'));
  assert.equal(await storage.updateIfCurrent(key, (raw) => raw === null, [[key, replacement]]), true);
  assert.equal(await restarted.getItem(key), replacement);
  assert.equal(await restarted.getItem(userKey), null);
});

test('a verifier written during related cleanup gets its turn even if the old deletion fails', { timeout: 5000 }, async () => {
  for (const fails of [false, true]) {
    const { secure, storage, open } = fixture();
    const verifier = `${key}-code-verifier`;
    const previous = session('first', 'original');
    await storage.setItem(key, JSON.stringify(previous));
    await storage.setItem(verifier, 'old verifier');
    const entered = deferred();
    const resume = deferred();
    let firstWrite = true;
    secure.before = async (action, name) => {
      if (name !== verifier) return;
      if (fails && action === 'remove') throw new Error('cannot delete verifier');
      if (action !== 'set' || !firstWrite) return;
      firstWrite = false;
      entered.resolve();
      await resume.promise;
      if (fails) throw new Error('cannot retire verifier');
    };
    const signingOut = forgetLocalSession(storage, key, previous);
    await entered.promise;
    const reading = storage.getItem(verifier);
    const replacing = storage.setItem(verifier, 'new verifier');
    resume.resolve();
    assert.deepEqual(await signingOut, { accessToken: previous.access_token });
    assert.equal(await reading, null);
    await replacing;
    assert.equal(await open().getItem(key), null);
    assert.equal(await open().getItem(verifier), 'new verifier');
  }
});

function session(reader, id, generation = 1) {
  const claims = Buffer.from(JSON.stringify({ sub: reader, session_id: id, iat: generation })).toString('base64url');
  return { user: { id: reader }, access_token: `fixture.${claims}.fixture` };
}

test('a failed phone exit stays covered on cold startup, through renewal, and until removal succeeds', async () => {
  const { secure, legacy, storage, open } = fixture();
  const id = '11111111-1111-4111-8111-111111111111';
  const replacement = session('reader', '22222222-2222-4222-8222-222222222222');
  const original = session('reader', id);
  await storage.setItem(key, JSON.stringify(original));
  const warning = createNativeExitWarning(legacy, key);
  await warning.ready;
  assert.equal(warning.matches(id), false);
  await warning.mark(localSessionId(original));
  secure.before = async (action, name) => {
    if (action === 'set' && name === key) throw new Error('locked');
  };
  await assert.rejects(forgetLocalSession(storage, key, original), /locked/);
  assert.equal(await storage.getItem(key), null);
  assert.deepEqual([...legacy.data], [[retiredKey, '1'], [key + '.session-v2.exit', id]]);
  secure.before = async () => {};

  const restored = createNativeExitWarning(legacy, key);
  await restored.ready;
  const durable = JSON.parse(await open().getItem(key));
  assert.ok(restored.matches(localSessionId(durable)));
  assert.ok(restored.matches(localSessionId(session('reader', id, 2))));
  assert.equal(restored.matches(localSessionId(replacement)), false);
  assert.equal(await forgetLocalSession(storage, key, replacement), null);
  assert.equal(await storage.getItem(key), null);
  assert.equal('reopenIfCurrent' in storage, false);
  assert.ok(await forgetLocalSession(storage, key, original));
  await restored.clear();
  assert.equal(await storage.getItem(key), null);
  assert.equal(await open().getItem(key), null);
  const nextStart = createNativeExitWarning(legacy, key);
  await nextStart.ready;
  assert.equal(nextStart.matches(id), false);
});

test('a switch warning survives restart only for a recognized login and never grants access', async () => {
  const legacy = memory();
  const id = '11111111-1111-4111-8111-111111111111';
  const other = '22222222-2222-4222-8222-222222222222';
  const exit = createNativeExitWarning(legacy, key);
  await exit.mark(id, true);
  const restored = createNativeExitWarning(legacy, key);
  await restored.ready;
  assert.equal(restored.matches(id), true);
  assert.equal(restored.switching(id), true);
  assert.equal(restored.matches(other), false);
  assert.equal(restored.switching(other), false);
  await restored.mark(id);
  assert.equal(restored.matches(id), true);
  assert.equal(restored.switching(id), false);
  await restored.mark('not-an-id@example.test', true);
  assert.deepEqual([...legacy.data.values()], ['pending']);
  assert.equal(restored.matches(id), true);
  assert.equal(restored.switching(id), false);
  await restored.clear();
  assert.equal(restored.matches(id), false);
});

test('sign-out warnings store no unrecognized identifiers and cannot dismiss a later request', async () => {
  const legacy = memory();
  const exit = createNativeExitWarning(legacy, key);
  await exit.mark('unexpected-user@example.test');
  assert.deepEqual([...legacy.data.values()], ['pending']);
  const entered = deferred();
  const proceed = deferred();
  legacy.before = async (action) => {
    if (action === 'remove') { entered.resolve(); await proceed.promise; }
  };
  const clear = exit.clear();
  await entered.promise;
  const mark = exit.mark(null);
  proceed.resolve();
  await Promise.all([mark, clear]);
  const restarted = createNativeExitWarning(legacy, key);
  await restarted.ready;
  assert.ok(restarted.matches(null));
  assert.deepEqual([...legacy.data.values()], ['pending']);
});

test('an unreadable warning keeps the login private and must not prevent a successful removal', async () => {
  const { storage, legacy, open } = fixture();
  const original = session('reader', '11111111-1111-4111-8111-111111111111');
  await storage.setItem(key, JSON.stringify(original));
  legacy.before = async (_action, name) => {
    if (name === key + '.session-v2.exit') throw new Error('unavailable');
  };
  const warning = createNativeExitWarning(legacy, key);
  await warning.ready;
  assert.ok(warning.matches(localSessionId(original)));
  await warning.mark(localSessionId(original));
  assert.ok(await forgetLocalSession(storage, key, original));
  await warning.clear();
  assert.equal(await open().getItem(key), null);
  assert.equal(await storage.getItem(key), null);
});

test('a concurrent removal blocks a credential read waiting on the keystore', async () => {
  const { storage, secure } = fixture();
  const entered = deferred();
  const proceed = deferred();
  await storage.setItem(key, oldValue);
  secure.before = async (action, name) => {
    if (action === 'get' && name === key) { entered.resolve(); await proceed.promise; }
  };
  const read = storage.getItem(key);
  await entered.promise;
  const removing = storage.removeItem(key);
  proceed.resolve();
  assert.equal(await read, null);
  await removing;
  assert.equal(await storage.getItem(key), null);
});

async function interruptRemoval({ secure, storage }, expected, related = [], lands = true) {
  const entered = deferred();
  const locked = deferred();
  let unreadable = false;
  const interrupt = async (action, name) => {
    if (action !== 'set' || name !== key) return;
    entered.resolve();
    await locked.promise;
    unreadable = true;
    throw new Error('lost final removal acknowledgment');
  };
  secure.before = async (action, name) => {
    if (unreadable && action === 'get' && name === key) throw new Error('keystore locked');
    if (!lands) await interrupt(action, name);
  };
  if (lands) secure.after = interrupt;
  const failed = assert.rejects(forgetLocalSession(storage, key, expected, related), /keystore locked/);
  await entered.promise;
  locked.resolve();
  await failed;
  return () => {
    secure.before = async () => {};
    secure.after = async () => {};
  };
}

test('a retry can finish the original removal after the keystore wrote the marker and became unreadable', async () => {
  const env = fixture();
  const { secure, legacy, storage, open } = env;
  const previous = session('reader', 'original');
  const refreshed = session('reader', 'original', 2);
  const verifier = `${key}-code-verifier`;
  const related = ['native-auth-return'];
  await storage.setItem(key, JSON.stringify(refreshed));
  await storage.setItem(verifier, 'first verifier');
  await storage.setItem(related[0], 'first return');
  legacy.data.set(key, 'retired plaintext');
  const unlock = await interruptRemoval(env, previous, related);
  await assert.rejects(forgetLocalSession(storage, key, previous, related), /keystore locked/);
  assert.equal(await storage.getItem(key), null);
  unlock();

  assert.equal(await forgetLocalSession(storage, key, session('reader', 'wrong'), related), null);
  assert.equal(await forgetLocalSession(storage, key, previous, related, () => false), null);
  assert.equal(await forgetLocalSession(storage, key, previous, ['different cleanup']), null);
  assert.equal(await storage.getItem(verifier), 'first verifier');
  assert.deepEqual(await forgetLocalSession(storage, key, previous, related), { accessToken: refreshed.access_token });
  assert.equal(await open().getItem(key), null);
  assert.equal(await open().getItem(verifier), null);
  assert.equal(await open().getItem(related[0]), null);
  assert.ok(!secure.data.has(bankPrefix('a')));
  assert.equal(legacy.data.has(key), false);
});

test('a checked exit keeps its receipt and delays the exit callback until plaintext cannot return', async () => {
  for (const primary of ['secure', 'plaintext']) {
    const { secure, legacy, storage, open } = fixture();
    const original = session('reader', 'original');
    const raw = JSON.stringify(original);
    const verifier = `${key}-code-verifier`;
    if (primary === 'secure') await storage.setItem(key, raw);
    await storage.setItem(verifier, 'original verifier');
    legacy.data.delete(retiredKey);
    legacy.data.set(key, raw);
    let canWriteMarker = false;
    legacy.before = async (action, name) => {
      if ((!canWriteMarker && action === 'set' && name === retiredKey) ||
          (action === 'remove' && name === key)) throw new Error('legacy store is read-only');
    };

    let commits = 0;
    const remove = (expected = original, related = []) => forgetLocalSession(storage, key, expected, related, () => true,
      () => { commits++; });
    await assert.rejects(remove(), /legacy sign-in/i);
    assert.match(secure.data.get(key), /^session-v2:removed:/);
    assert.equal(await storage.getItem(key), null);
    assert.equal(await storage.getItem(verifier), 'original verifier');
    assert.equal(legacy.data.get(key), raw);
    assert.equal(commits, 0);
    assert.equal(await remove(session('reader', 'other')), null);
    assert.equal(await remove(original, ['different return']), null);
    await assert.rejects(remove(), /legacy sign-in/i);
    assert.equal(commits, 0);

    await storage.setItem(verifier, 'replacement verifier');
    canWriteMarker = true;
    assert.deepEqual(await remove(), { accessToken: original.access_token });
    assert.equal(commits, 1);
    assert.equal(await open().getItem(verifier), 'replacement verifier');
    assert.equal(legacy.data.get(key), raw);
    assert.equal(legacy.data.get(retiredKey), '1');
    secure.data.clear();
    assert.equal(await open().getItem(key), null);
  }
});

test('a newer sign-in survives an exit waiting to verify legacy cleanup', { timeout: 5000 }, async () => {
  for (const retry of [false, true]) {
    const { legacy, storage, open, outside } = fixture();
    const original = session('reader', 'original');
    const next = JSON.stringify(session('reader', 'replacement'));
    await storage.setItem(key, JSON.stringify(original));
    legacy.data.delete(retiredKey);
    legacy.data.set(key, JSON.stringify(original));
    if (retry) {
      legacy.before = async (action) => {
        if (action !== 'get') throw new Error('legacy store is read-only');
      };
      await assert.rejects(forgetLocalSession(storage, key, original), /legacy sign-in/i);
    }

    const entered = deferred();
    const resume = deferred();
    let pause = true;
    legacy.before = async (action, name) => {
      if (action !== 'set' || name !== retiredKey || !pause) return;
      pause = false;
      entered.resolve();
      await resume.promise;
    };
    const remove = forgetLocalSession(storage, key, original, [], () => true,
      () => assert.fail('An earlier exit cannot complete over a replacement'));
    await entered.promise;
    await outside().setItem(key, next);
    resume.resolve();
    assert.equal(await remove, null);
    assert.equal(await open().getItem(key), next);
  }
});

test('sign-out retry leaves a recovery verifier saved after the original removal began', async () => {
  const env = fixture();
  const { storage, open } = env;
  const previous = session('first', 'original');
  const verifier = `${key}-code-verifier`;
  const userKey = `${key}-user`;
  await storage.setItem(key, JSON.stringify(previous));
  await storage.setItem(verifier, 'old verifier');
  await storage.setItem(userKey, 'old user');
  const unlock = await interruptRemoval(env, previous, [userKey]);
  unlock();
  await storage.setItem(verifier, 'new recovery verifier');

  assert.deepEqual(await forgetLocalSession(storage, key, previous, [userKey]), { accessToken: previous.access_token });
  const restarted = open();
  assert.equal(await restarted.getItem(key), null);
  assert.equal(await restarted.getItem(userKey), null);
  assert.equal(await restarted.getItem(verifier), 'new recovery verifier');
});

test('a retry still checks and removes a session when the unconfirmed write never landed', async () => {
  const env = fixture();
  const { secure, storage, open } = env;
  const previous = session('reader', 'original');
  await storage.setItem(key, JSON.stringify(previous));
  const pointer = secure.data.get(key);
  const unlock = await interruptRemoval(env, previous, [], false);
  unlock();

  assert.equal(secure.data.get(key), pointer);
  assert.equal(await open().getItem(key), JSON.stringify(previous));
  assert.equal(await forgetLocalSession(storage, key, session('reader', 'wrong')), null);
  assert.deepEqual(await forgetLocalSession(storage, key, previous), { accessToken: previous.access_token });
  assert.equal(await open().getItem(key), null);
});

test('a retry cannot claim a replacement login or its later removal marker', async () => {
  for (const nextReader of ['reader', 'another-reader']) {
    for (const removeReplacement of [false, true]) {
      const env = fixture();
      const { storage, open } = env;
      const previous = session('reader', 'original');
      const next = session(nextReader, 'new-login');
      await storage.setItem(key, JSON.stringify(previous));
      const unlock = await interruptRemoval(env, previous);
      unlock();
      const replacement = open();
      await replacement.setItem(key, JSON.stringify(next));
      if (removeReplacement) {
        assert.deepEqual(await forgetLocalSession(replacement, key, next), { accessToken: next.access_token });
      }
      const verifier = `${key}-code-verifier`;
      await replacement.setItem(verifier, 'new verifier');
      assert.equal(await forgetLocalSession(storage, key, previous), null);
      assert.equal(await open().getItem(key), removeReplacement ? null : JSON.stringify(next));
      assert.equal(await open().getItem(verifier), 'new verifier');
    }
  }
});

test('retry cleanup finishes under the session lock before a queued login publishes its verifier', async () => {
  const env = fixture();
  const { secure, storage } = env;
  const previous = session('reader', 'original');
  const next = session('reader', 'new-login');
  const verifier = `${key}-code-verifier`;
  await storage.setItem(key, JSON.stringify(previous));
  await storage.setItem(verifier, 'first verifier');
  const unlock = await interruptRemoval(env, previous);
  unlock();

  const entered = deferred();
  const resume = deferred();
  secure.before = async (action, name) => {
    if (action !== 'set' || name !== verifier) return;
    entered.resolve();
    await resume.promise;
  };
  const retry = forgetLocalSession(storage, key, previous);
  await entered.promise;
  const replacement = storage.updateIfCurrent(key, (raw) => raw === null, [
    [key, JSON.stringify(next)], [verifier, 'new verifier'],
  ]);
  resume.resolve();
  assert.deepEqual(await retry, { accessToken: previous.access_token });
  assert.equal(await replacement, true);
  assert.equal(await storage.getItem(key), JSON.stringify(next));
  assert.equal(await storage.getItem(verifier), 'new verifier');
});

test('a failed native tombstone does not retire a live plaintext session to make fallback possible', async () => {
  const { secure, legacy, storage } = fixture();
  const verifier = `${key}-code-verifier`;
  legacy.data.set(key, oldValue);
  legacy.data.set(verifier, 'verifier');
  secure.before = async (action, name) => {
    if (name === key && action === 'set') throw new Error('keystore locked');
  };
  await assert.rejects(storage.removeIfCurrent(key, (raw) => raw === oldValue, [verifier]), /keystore locked/);
  assert.deepEqual(legacy.data, new Map([[key, oldValue], [verifier, 'verifier']]));
  assert.equal(secure.data.size, 0);
});

test('conditional removal rejects a real commit failure and finishes after a committed removal', async () => {
  const { secure, storage, open } = fixture();
  const verifier = `${key}-code-verifier`;
  await storage.setItem(key, oldValue);
  await storage.setItem(verifier, 'verifier');
  secure.before = async (action, name) => {
    if (name === key && (action === 'set' || action === 'remove')) throw new Error('keystore locked');
  };
  const sameSession = (raw) => raw === oldValue;
  await assert.rejects(storage.removeIfCurrent(key, sameSession, [verifier]), /keystore locked/);
  assert.equal(await storage.getItem(key), null);
  assert.equal(await open().getItem(key), oldValue);
  assert.equal(await open().getItem(verifier), 'verifier');

  const entered = deferred();
  const resume = deferred();
  secure.before = async (action, name) => {
    if (name === verifier && action === 'set') {
      entered.resolve();
      await resume.promise;
    }
  };
  let current = true;
  const removing = storage.removeIfCurrent(key, (raw) => current && sameSession(raw), [verifier]);
  await entered.promise;
  current = false;
  resume.resolve();
  assert.equal(await removing, true);
  assert.equal(await open().getItem(key), null);
  assert.equal(await open().getItem(verifier), null);
});

test('removal fences an in-flight read and an earlier staged write', async () => {
  for (const operation of ['get', 'set']) {
    const { secure, storage, open } = fixture();
    await storage.setItem(key, oldValue);
    const reached = deferred();
    const resume = deferred();
    secure.before = async (action, name) => {
      if (action === operation && name.endsWith('.chunk.0')) {
        reached.resolve();
        await resume.promise;
      }
    };
    const before = operation === 'get' ? storage.getItem(key) : storage.setItem(key, newValue);
    await reached.promise;
    const removed = storage.removeItem(key);
    resume.resolve();
    assert.equal(await before, operation === 'get' ? null : undefined);
    await removed;
    assert.equal(await open().getItem(key), null);
    assert.deepEqual([...secure.data.keys()], [key]);
  }
});

test('writes serialize per key and a queued failure does not delay unrelated keys or poison later writes', async () => {
  const { secure, storage, open } = fixture();
  const reached = deferred();
  const resume = deferred();
  let first = true;
  secure.before = async (action, name) => {
    if (first && action === 'set' && name === `${bankPrefix('a')}.chunk.0`) {
      first = false;
      reached.resolve();
      await resume.promise;
      throw new Error('first writer failed');
    }
  };
  const earlier = assert.rejects(storage.setItem(key, oldValue), /first writer failed/);
  await reached.promise;
  const later = storage.setItem(key, newValue);
  const readAfter = storage.getItem(key);
  await storage.setItem('another-key', 'independent');
  assert.equal(await storage.getItem('another-key'), 'independent');
  resume.resolve();
  await earlier;
  await later;
  assert.equal(await readAfter, newValue);
  assert.equal(await open().getItem(key), newValue);
});

test('two successful writes and intervening reads are ordered for the same key', async () => {
  const { storage, open } = fixture();
  const first = storage.setItem(key, oldValue);
  const during = storage.getItem(key);
  const second = storage.setItem(key, newValue);
  assert.equal(await during, oldValue);
  await Promise.all([first, second]);
  assert.equal(await open().getItem(key), newValue);
});
