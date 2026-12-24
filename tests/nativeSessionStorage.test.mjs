import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { AuthClient, AuthRetryableFetchError } from '@supabase/supabase-js';
import { forgetLocalSession, guardSessionWrites, localSessionId, storedPasswordRecovery } from '../apps/mintea/lib/authSession.ts';
import { MAX_SECURE_CHUNK_BYTES, splitIntoChunks, utf8ByteLength } from '../packages/core/src/domain/secureChunks.ts';

const storageUrl = new URL('../apps/mintea/lib/nativeSessionStorage.ts', import.meta.url).href;
const helpersUrl = new URL('../packages/core/src/domain/secureChunks.ts', import.meta.url).href;
const hook = registerHooks({ resolve(specifier, context, nextResolve) {
  return nextResolve(context.parentURL === storageUrl && specifier === '@mintea/core' ? helpersUrl : specifier, context);
} });
const { createNativeExitWarning, createNativeSessionStorage } = await import(storageUrl);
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
    assert.match(pointer, /^session-v2:[ab]:[1-9]\d*$/);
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
  return { secure, legacy, open, storage: open() };
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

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

test('confirming native removal requires a durable absence, including old storage and locked devices', async () => {
  const { storage, legacy, secure } = fixture();
  assert.equal(await storage.confirmedAbsent(key), true);
  legacy.data.set(key, 'old login');
  assert.equal(await storage.confirmedAbsent(key), false);
  await storage.setItem(key, 'new login');
  assert.equal(await storage.confirmedAbsent(key), false);
  secure.before = async (_action, name) => {
    if (name === key) throw new Error('Locked');
  };
  assert.equal(await storage.getItem(key), null);
  await assert.rejects(storage.confirmedAbsent(key), /Locked/);
  secure.before = async () => {};
  await storage.removeItem(key);
  assert.equal(await storage.confirmedAbsent(key), true);
  secure.data.set(key, 'corrupt manifest');
  assert.equal(await storage.confirmedAbsent(key), false);
});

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

for (const grant of ['pkce', 'password']) {
  test(`a held native ${grant} response cannot restore the login after local sign-out`, { timeout: 5000 }, async (t) => {
    const { storage, open } = fixture();
    const verifier = key + '-code-verifier';
    const old = {
      ...session('old', 'original'), refresh_token: 'fixture-refresh',
      expires_at: Math.floor(Date.now() / 1000) + 3600, expires_in: 3600,
    };
    const returned = { ...old, ...session('old', 'delayed-return') };
    const replacement = { ...old, ...session('other', 'replacement') };
    await storage.setItem(key, JSON.stringify(old));
    await storage.setItem(verifier, JSON.stringify('fixture-verifier'));
    const started = Promise.withResolvers();
    const reply = Promise.withResolvers();
    const guarded = guardSessionWrites(storage, key, () => new AuthRetryableFetchError('Session changed.', 409), async (url) => {
      const requestedGrant = new URL(url).searchParams.get('grant_type');
      if (requestedGrant === 'password' && grant !== requestedGrant) return Response.json(replacement);
      assert.equal(requestedGrant, grant);
      started.resolve();
      return reply.promise;
    });
    const auth = new AuthClient({
      url: 'https://fixture.invalid/auth/v1', storage: guarded, storageKey: key,
      autoRefreshToken: false, detectSessionInUrl: false, skipAutoInitialize: true, persistSession: true,
      flowType: 'pkce', fetch: guarded.fetch,
    });
    t.after(() => auth.dispose());
    const credentials = { email: 'fictional@example.invalid', password: 'fixture' };
    const attempt = grant === 'pkce'
      ? guarded.withCodeReturn('fixture', false, () => auth.exchangeCodeForSession('fixture'))
      : auth.signInWithPassword(credentials);
    await started.promise;
    assert.ok(await forgetLocalSession(storage, key, old));
    reply.resolve(Response.json(returned));
    assert.match((await attempt).error?.message, /Session changed/);
    assert.equal(await open().getItem(key), null);
    assert.equal(await open().getItem(verifier), null);

    // A new callback or password login must still be able to write through
    // the native removal fence after a successful sign-out.
    if (grant === 'pkce') {
      assert.ifError((await auth.signInWithPassword(credentials)).error);
      assert.equal(JSON.parse(await open().getItem(key)).user.id, 'other');
    }
  });
}

for (const stage of ['session read', 'verifier read', 'SDK verifier read', 'dispatch check', 'server reply']) {
  for (const change of ['password granted', 'password granted then signed out', 'new verifier']) {
    test(`native callback paused at ${stage} stays retired after ${change}`, { timeout: 5000 }, async (t) => {
      const { storage, open } = fixture();
      const verifier = key + '-code-verifier';
      const prior = JSON.stringify('original-verifier/recovery');
      const newer = JSON.stringify('newer-verifier');
      await storage.setItem(verifier, prior);
      const entered = deferred();
      const resume = deferred();
      const get = storage.getItem;
      let held = false;
      let verifierReads = 0;
      storage.getItem = async (name) => {
        const value = await get(name);
        const reading = name === key ? 'session read' : name === verifier
          ? (++verifierReads === 1 ? 'verifier read' : 'SDK verifier read') : null;
        if (!held && reading === stage) {
          held = true;
          entered.resolve();
          await resume.promise;
        }
        return value;
      };
      if (stage === 'dispatch check') {
        const update = storage.updateIfCurrent;
        storage.updateIfCurrent = async (...args) => {
          const result = await update(...args);
          if (!held) {
            held = true;
            entered.resolve();
            await resume.promise;
          }
          return result;
        };
      }
      const fresh = { ...session('fresh', 'password'), expires_in: 3600,
        expires_at: Math.floor(Date.now() / 1000) + 3600, refresh_token: 'current' };
      const late = { ...fresh, ...session('older', 'callback'), refresh_token: 'old' };
      let calls = 0;
      const guarded = guardSessionWrites(storage, key, () => new AuthRetryableFetchError('Session changed.', 409),
        async (url) => {
          if (new URL(url).searchParams.get('grant_type') === 'password') return Response.json(fresh);
          calls++;
          entered.resolve();
          await resume.promise;
          return Response.json(late);
        }, true);
      const auth = new AuthClient({
        url: 'https://fixture.invalid/auth/v1', storage: guarded, storageKey: key, fetch: guarded.fetch,
        autoRefreshToken: false, detectSessionInUrl: false, skipAutoInitialize: true, flowType: 'pkce',
      });
      t.after(() => auth.dispose());
      const callback = guarded.withCodeReturn('fixture', true, () => auth.exchangeCodeForSession('fixture'))
        .then(({ error }) => error, (error) => error);
      await entered.promise;
      if (change === 'new verifier') await guarded.setItem(verifier, newer);
      else {
        const grant = await guarded.withPasswordSignIn({ signal: new AbortController().signal, accepted() {} },
          () => auth.signInWithPassword({ email: 'fixture@example.invalid', password: 'fixture' }));
        assert.ifError(grant.error);
        if (change === 'password granted then signed out') assert.ok(await forgetLocalSession(storage, key, fresh));
      }
      resume.resolve();
      assert.match((await callback)?.message, /session changed/i);
      assert.equal(calls, stage === 'server reply' ? 1 : 0);
      const restarted = open();
      const raw = await restarted.getItem(key);
      if (change === 'password granted') assert.equal(JSON.parse(raw).access_token, fresh.access_token);
      else assert.equal(raw, null);
      assert.equal(storedPasswordRecovery(raw), false);
      assert.equal(await restarted.getItem(verifier), change === 'password granted' ? prior
        : change === 'new verifier' ? newer : null);
    });
  }
}

for (const recognition of ['the SDK verifier', 'the reset link']) {
  test(`a native recovery callback records its login from ${recognition}`, async (t) => {
    const { storage, open } = fixture();
    const verifier = key + '-code-verifier';
    const previous = session('old', 'signed-out');
    await storage.setItem(key, JSON.stringify(previous));
    assert.ok(await forgetLocalSession(storage, key, previous));
    const sdkRecovery = recognition === 'the SDK verifier';
    await storage.setItem(verifier, JSON.stringify(sdkRecovery ? 'fresh-verifier/recovery' : 'fresh-verifier'));
    const fresh = { ...session('fresh', 'callback'), refresh_token: 'fixture-refresh', expires_in: 3600 };
    const guarded = guardSessionWrites(storage, key, () => new AuthRetryableFetchError('Session changed.', 409), async (url, options) => {
      assert.equal(new URL(url).searchParams.get('grant_type'), 'pkce');
      assert.equal(JSON.parse(options.body).code_verifier, 'fresh-verifier');
      return Response.json(fresh);
    });
    const auth = new AuthClient({
      url: 'https://fixture.invalid/auth/v1', storage: guarded, storageKey: key,
      autoRefreshToken: false, detectSessionInUrl: false, skipAutoInitialize: true, persistSession: true,
      flowType: 'pkce', fetch: guarded.fetch,
    });
    t.after(() => auth.dispose());
    const exchange = () => auth.exchangeCodeForSession('fixture');
    const result = await guarded.withCodeReturn('fixture', !sdkRecovery, exchange);
    assert.ifError(result.error);
    assert.equal(result.data.redirectType, sdkRecovery ? 'recovery' : null);
    const restarted = open();
    assert.equal(JSON.parse(await restarted.getItem(key)).user.id, 'fresh');
    assert.equal(storedPasswordRecovery(await restarted.getItem(key)), true);
    assert.equal(await restarted.getItem(verifier), null);
  });
}

for (const leaving of [false, true]) {
  test(`a native token link ${leaving ? 'cannot restore access after sign-out' : 'establishes a fresh login'}`,
    { timeout: 5000 }, async (t) => {
      const { storage, open } = fixture();
      const old = session('old', 'reviewed');
      if (leaving) await storage.setItem(key, JSON.stringify(old));
      const expiry = Math.floor(Date.now() / 1000) + 3600;
      const toBase64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
      const token = `${toBase64({ alg: 'HS256' })}.${toBase64({ sub: 'fresh', session_id: 'token-link', exp: expiry })}.fixture`;
      const started = Promise.withResolvers();
      const response = Promise.withResolvers();
      const guarded = guardSessionWrites(storage, key, () => new AuthRetryableFetchError('Session changed.', 409), async (url, options) => {
        assert.equal(new URL(url).pathname, '/auth/v1/user');
        assert.equal(new Headers(options.headers).get('authorization'), `Bearer ${token}`);
        started.resolve();
        return response.promise;
      });
      const auth = new AuthClient({
        url: 'https://fixture.invalid/auth/v1', storage: guarded, storageKey: key,
        autoRefreshToken: false, detectSessionInUrl: false, skipAutoInitialize: true, persistSession: true,
        flowType: 'pkce', fetch: guarded.fetch,
      });
      t.after(() => auth.dispose());
      const accepted = [];
      const attempt = guarded.withTokenReturn(token, 'fixture-refresh', () => auth.setSession({
        access_token: token,
        refresh_token: 'fixture-refresh',
      }), { onAcceptedAccessToken: (accessToken) => accepted.push(accessToken) });
      await started.promise;
      if (leaving) assert.ok(await forgetLocalSession(storage, key, old));
      response.resolve(Response.json({ id: 'fresh' }));
      const { error } = await attempt;
      if (leaving) {
        assert.match(error?.message, /Session changed/);
        assert.equal(await open().getItem(key), null);
        assert.deepEqual(accepted, []);
      } else {
        assert.ifError(error);
        assert.equal(JSON.parse(await open().getItem(key)).user.id, 'fresh');
        assert.deepEqual(accepted, [token]);
      }
    });
}

function nativeTokenLink(reader, expiresAt) {
  const toBase64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return {
    user: { id: reader },
    access_token: `${toBase64({ alg: 'HS256' })}.${toBase64({ sub: reader, session_id: `${reader}-login`, exp: expiresAt })}.fixture`,
    refresh_token: `${reader}-refresh`,
    expires_at: expiresAt,
    expires_in: 3600,
  };
}

function nativeTokenClient(t, storage, fetch) {
  const guarded = guardSessionWrites(storage, key, () => new AuthRetryableFetchError('Session changed.', 409), fetch);
  const auth = new AuthClient({ url: 'https://fixture.invalid/auth/v1', storage: guarded, storageKey: key,
    autoRefreshToken: false, detectSessionInUrl: false, skipAutoInitialize: true, persistSession: true, fetch: guarded.fetch });
  t.after(() => auth.dispose());
  return { auth, guarded };
}

for (const kind of ['token', 'pkce']) {
  test(`a native ${kind} return replacing a saved login never waits to publish its final pointer`, async (t) => {
    const { storage, secure, open } = fixture();
    const expiry = Math.floor(Date.now() / 1000) + 3600;
    const original = nativeTokenLink('previous', expiry);
    const replacement = nativeTokenLink('next', expiry);
    await storage.setItem(key, JSON.stringify(original));
    if (kind === 'pkce') await storage.setItem(key + '-code-verifier', JSON.stringify('link-verifier'));
    secure.operations.length = 0;
    const { auth, guarded } = nativeTokenClient(t, storage, async (url, options) => {
      if (kind === 'token') {
        assert.equal(new URL(url).pathname, '/auth/v1/user');
        return Response.json(replacement.user);
      }
      assert.equal(new URL(url).searchParams.get('grant_type'), 'pkce');
      assert.equal(JSON.parse(options.body).code_verifier, 'link-verifier');
      return Response.json(replacement);
    });
    const result = kind === 'pkce'
      ? await guarded.withCodeReturn('link', false, () => auth.exchangeCodeForSession('link'))
      : await guarded.withTokenReturn(replacement.access_token, replacement.refresh_token, () => auth.setSession(replacement));
    assert.ifError(result.error);
    const writes = secure.operations.filter(([action, name]) => name === key && action !== 'get');
    assert.deepEqual(writes, [['activate', key]]);
    assert.equal(JSON.parse(await open().getItem(key)).user.id, 'next');
  });
}

test('an expired native token link saves the SDK rotation before announcing the accepted token', async (t) => {
  const { storage, open, secure } = fixture();
  const now = Math.floor(Date.now() / 1000);
  const expired = nativeTokenLink('returning', now - 10);
  const refreshed = { ...nativeTokenLink('returning', now + 3600), refresh_token: 'rotated-refresh' };
  const events = [];
  let calls = 0;
  const { auth, guarded } = nativeTokenClient(t, storage, async (url, init) => {
    assert.equal(new URL(url).searchParams.get('grant_type'), 'refresh_token');
    assert.equal(JSON.parse(init.body).refresh_token, expired.refresh_token);
    return ++calls === 1 ? Response.json({ message: 'Try again.' }, { status: 503 }) : Response.json(refreshed);
  });
  auth.onAuthStateChange((event, next) => {
    if (event === 'TOKEN_REFRESHED') events.push([event, next.access_token]);
  });
  const result = await guarded.withTokenReturn(expired.access_token, expired.refresh_token, () => auth.setSession(expired), { recovering: true, onAcceptedAccessToken: (token) => {
    assert.match(secure.data.get(key), /^session-v2:/);
    assert.ok(secure.data.has(stagedKey), 'accepts the token at pointer activation before cleanup');
    events.push(['accepted', token]);
  } });

  assert.ifError(result.error);
  assert.equal(calls, 2);
  assert.equal(result.data.session.access_token, refreshed.access_token);
  assert.equal(JSON.parse(await open().getItem(key)).refresh_token, refreshed.refresh_token);
  assert.equal(storedPasswordRecovery(await open().getItem(key)), true);
  assert.deepEqual(events, [['accepted', refreshed.access_token], ['TOKEN_REFRESHED', refreshed.access_token]]);
});

for (const signedOut of [false, true]) {
  test(`an expired native link refresh cannot ${signedOut ? 'restore access after sign-out' : 'displace a new login'}`,
    { timeout: 5000 }, async (t) => {
      const { storage, open } = fixture();
      const now = Math.floor(Date.now() / 1000);
      const expired = nativeTokenLink('returning', now - 10);
      const refreshed = nativeTokenLink('returning', now + 3600);
      const replacement = nativeTokenLink('replacement', now + 3600);
      const started = Promise.withResolvers();
      const reply = Promise.withResolvers();
      const { auth, guarded } = nativeTokenClient(t, storage, async (url, init) => {
        if (new URL(url).searchParams.get('grant_type') === 'password') return Response.json(replacement);
        assert.equal(JSON.parse(init.body).refresh_token, expired.refresh_token);
        started.resolve();
        return reply.promise;
      });
      const accepted = [];
      const attempt = guarded.withTokenReturn(expired.access_token, expired.refresh_token, () => auth.setSession(expired),
        { recovering: true, onAcceptedAccessToken: (token) => accepted.push(token) });
      await started.promise;

      // The SDK started with an empty slot, so its own storage check alone
      // would accept the stale reply even if another login came and went.
      assert.ifError((await auth.signInWithPassword({ email: 'fixture@example.invalid', password: 'fixture' })).error);
      if (signedOut) assert.ok(await forgetLocalSession(storage, key, replacement));
      reply.resolve(Response.json(refreshed));

      assert.match((await attempt).error?.message, /Session changed/);
      const stored = JSON.parse(await open().getItem(key));
      assert.equal(stored?.access_token ?? null, signedOut ? null : replacement.access_token);
      assert.deepEqual(accepted, []);
    });
}

test('a token link does not inherit the result of an unrelated in-flight SDK refresh', { timeout: 5000 }, async (t) => {
  const { storage, open } = fixture();
  const now = Math.floor(Date.now() / 1000);
  const original = nativeTokenLink('existing', now + 3600);
  const rotated = nativeTokenLink('existing', now + 3601);
  const expired = nativeTokenLink('returning', now - 10);
  await storage.setItem(key, JSON.stringify(original));
  const started = Promise.withResolvers();
  const reply = Promise.withResolvers();
  const { auth, guarded } = nativeTokenClient(t, storage, async (url, init) => {
    assert.equal(new URL(url).searchParams.get('grant_type'), 'refresh_token');
    assert.equal(JSON.parse(init.body).refresh_token, original.refresh_token);
    started.resolve();
    return reply.promise;
  });
  const refresh = auth.refreshSession();
  await started.promise;
  const installing = Promise.withResolvers();
  const attempt = guarded.withTokenReturn(expired.access_token, expired.refresh_token, () => {
    installing.resolve();
    return auth.setSession(expired);
  }, { recovering: true, onAcceptedAccessToken: () => assert.fail('An unrelated refresh must not accept the token link') });
  await installing.promise;
  reply.resolve(Response.json(rotated));

  await assert.rejects(attempt, /Session changed/);
  assert.ifError((await refresh).error);
  assert.equal(JSON.parse(await open().getItem(key)).access_token, rotated.access_token);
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
    const { secure, storage, open } = fixture();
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
    await open().setItem(key, 'replacement');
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
    const { secure, storage, open } = fixture();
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
    const newer = independentWriter ? open() : storage;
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

test('Back while a password sign-in is staged leaves no native session to restore', async (t) => {
  const { secure, storage, open } = fixture();
  const entered = deferred();
  const resume = deferred();
  secure.after = async (action, name) => {
    if (action !== 'set' || name !== stagedKey) return;
    entered.resolve();
    await resume.promise;
  };
  const returned = { ...session('late', 'password'), expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, refresh_token: 'fixture' };
  const guarded = guardSessionWrites(storage, key, () => new AuthRetryableFetchError('Session changed.', 409),
    async () => Response.json(returned), true);
  const auth = new AuthClient({ url: 'https://fixture.invalid/auth/v1', storage: guarded, storageKey: key,
    fetch: guarded.fetch, autoRefreshToken: false, detectSessionInUrl: false, skipAutoInitialize: true });
  t.after(() => auth.dispose());
  const attempt = new AbortController();
  const signingIn = guarded.withPasswordSignIn({ signal: attempt.signal, accepted: () => assert.fail('Abandoned sign-in activated') },
    () => auth.signInWithPassword({ email: 'fixture@example.invalid', password: 'fixture' }));
  await entered.promise;
  attempt.abort();
  assert.equal(await open().getItem(key), null);
  resume.resolve();
  assert.match((await signingIn).error?.message, /session changed/i);
  assert.equal(await open().getItem(key), null);
  assert.ok(!secure.operations.some(([operation, name]) => operation === 'activate' && name === key));
});

for (const outcome of ['leave form', 'confirm email', 'immediate sign-in']) {
  test(`native registration across restart after ${outcome}`, { timeout: 5000 }, async (t) => {
    const { secure, storage, open } = fixture();
    const entered = deferred();
    const resume = deferred();
    const verifier = key + '-code-verifier';
    if (outcome === 'leave form') secure.after = async (action, name) => {
      if (action !== 'set' || name !== stagedKey) return;
      entered.resolve();
      await resume.promise;
    };
    const returned = { ...session('signup', 'fixture'), expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, refresh_token: 'fixture' };
    const guarded = guardSessionWrites(storage, key, () => new AuthRetryableFetchError('Session changed.', 409),
      async () => Response.json(outcome === 'confirm email' ? returned.user : returned), true);
    const auth = new AuthClient({ url: 'https://fixture.invalid/auth/v1', storage: guarded, storageKey: key,
      fetch: guarded.fetch, flowType: 'pkce', autoRefreshToken: false, detectSessionInUrl: false, skipAutoInitialize: true });
    t.after(() => auth.dispose());
    let current = true;
    const signingUp = guarded.withRegistration(() => current, () => auth.signUp({ email: 'fixture@example.invalid', password: 'fixture' }));
    if (outcome === 'leave form') {
      await entered.promise;
      current = false;
      assert.equal(await open().getItem(key), null);
      resume.resolve();
    }
    const { error } = await signingUp;
    if (outcome === 'leave form') assert.match(error?.message, /session changed/i);
    else assert.ifError(error);
    const restored = open();
    const saved = await restored.getItem(key);
    if (outcome === 'immediate sign-in') assert.equal(JSON.parse(saved).user.id, returned.user.id);
    else assert.equal(saved, null);
    assert.equal(Boolean(await restored.getItem(verifier)), outcome === 'confirm email');
    assert.equal(secure.operations.filter(([op, name]) => op === 'activate' && name === key).length, outcome === 'immediate sign-in' ? 1 : 0);
  });
}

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
