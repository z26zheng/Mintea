import assert from 'node:assert/strict';
import test from 'node:test';
import { AuthClient, AuthRetryableFetchError } from '@supabase/supabase-js';
import { createWebAuthStorage } from '../apps/mintea/lib/webAuthStorage.ts';

import {
  createAuthCommandQueue, createAuthSessionBoundary, forgetLocalSession, guardSessionWrites, recoverySessionId,
  restoredSignIn, storedPasswordRecovery, webChooserDeadlineKey, webExchangeKey, withPasswordRecovery,
} from '../apps/mintea/lib/authSession.ts';

const session = (userId, token) => ({ user: { id: userId }, access_token: token });

test('a request cannot pick up another reader from shared storage before the sign-in broadcast', async () => {
  const boundary = createAuthSessionBoundary();
  const first = session('first', 'first-token');
  const next = session('next', 'next-token');
  const scope = boundary.record('SIGNED_IN', first);
  assert.equal(await boundary.accessToken(scope, async () => first), 'first-token');
  await assert.rejects(boundary.accessToken(scope, async () => next), /session changed/);
  const nextScope = boundary.record('SIGNED_IN', next);
  await assert.rejects(boundary.accessToken(scope, async () => assert.fail('retired work read storage')), /session changed/);
  assert.equal(await boundary.accessToken(nextScope, async () => next), 'next-token');
});

test('requests awaiting a credential are retired across sign-out and same-user sign-in', async () => {
  const boundary = createAuthSessionBoundary();
  const first = session('reader', 'first-token');
  const initialScope = boundary.record('SIGNED_IN', first);
  const pending = Promise.withResolvers();
  const request = assert.rejects(boundary.accessToken(initialScope, () => pending.promise), /session changed/);
  const signedOut = boundary.record('SIGNED_OUT', null);
  const nextScope = boundary.record('SIGNED_IN', session('reader', 'other-token'));
  assert.notEqual(signedOut, initialScope);
  assert.notEqual(nextScope, initialScope);
  pending.resolve(first);
  await request;
});

test('token rotation and MFA preserve a live recovery session, and another sign-in retires it', async () => {
  const boundary = createAuthSessionBoundary();
  const recovering = boundary.record('PASSWORD_RECOVERY', session('reader', 'initial'));
  assert.equal(boundary.snapshot().recovering, true);
  assert.equal(boundary.record('TOKEN_REFRESHED', session('reader', 'refreshed')), recovering);
  assert.equal(boundary.record('MFA_CHALLENGE_VERIFIED', session('reader', 'verified')), recovering);
  await assert.rejects(boundary.accessToken(recovering, async () => assert.fail('recovery read financial data')), /session changed/);
  boundary.completeRecovery(recovering);
  assert.equal(await boundary.accessToken(recovering, async () => session('reader', 'verified')), 'verified');
  assert.notEqual(boundary.record('SIGNED_IN', session('reader', 'new-session')), recovering);
  assert.equal(boundary.snapshot().recovering, false);
});

test('recovery records can be tied to a session across refresh without retaining a bearer token', () => {
  const token = (sub, sessionId, iat) => `header.${Buffer.from(JSON.stringify({ sub, session_id: sessionId, iat })).toString('base64url')}.signature`;
  const read = (jwt) => recoverySessionId(session('reader', jwt), atob);
  assert.equal(read(token('reader', 'reset-session', 1)), 'reset-session');
  assert.equal(read(token('reader', 'reset-session', 2)), 'reset-session');
  assert.equal(read(token('reader', 'new-sign-in', 3)), 'new-sign-in');
  assert.equal(read(token('other-reader', 'reset-session', 1)), null);
  assert.equal(read('invalid'), null);
});

function providerSessionStore(change) {
  const key = 'fixture-session';
  const expected = {
    ...session('reader', 'mintea-access'), refresh_token: 'mintea-refresh', mintea_password_recovery: true,
  };
  const old = { ...expected, provider_token: 'separate-access', provider_refresh_token: 'separate-refresh' };
  const verifier = key + '-code-verifier';
  const memory = new Map([[key, JSON.stringify(old)], [verifier, 'unrelated']]);
  let writes = 0;
  const store = createWebAuthStorage(() => ({
    getItem: (name) => memory.get(name) ?? null,
    setItem: (name, value) => { writes++; memory.set(name, value); },
    removeItem: (name) => { memory.delete(name); },
  }), async (run) => {
    change?.(memory, key);
    return run();
  });
  const sdk = guardSessionWrites(store, key, () => Error('stale'), async () => assert.fail('Unexpected request'));
  return { key, expected, old, verifier, memory, sdk, store, writes: () => writes };
}

test('earlier provider login inspection omits extra credentials and preserves exact malformed records', () => {
  const { expected, old } = providerSessionStore();
  assert.deepEqual(restoredSignIn(JSON.stringify(old)), { raw: JSON.stringify(expected), session: expected });
  const unchanged = JSON.stringify(expected, null, 2);
  assert.equal(restoredSignIn(unchanged).raw, unchanged);
  for (const raw of ['{', 'null', 'false', '{"no":"login"}', '{"access_token":""}']) {
    assert.deepEqual(restoredSignIn(raw), { raw, session: null });
  }
});

test('an earlier provider login loses only its extra credentials on the first SDK read', async () => {
  const { key, expected, verifier, memory, sdk, writes } = providerSessionStore();
  assert.deepEqual(JSON.parse(await sdk.getItem(key)), expected);
  assert.deepEqual(JSON.parse(memory.get(key)), expected);
  assert.deepEqual(JSON.parse(await sdk.getItem(key)), expected);
  assert.equal(await sdk.getItem(verifier), 'unrelated');
  assert.equal(writes(), 1);
});

test('provider credential cleanup cannot restore a logout, replace a login or roll back a same-login change', async () => {
  for (const replacement of [null, session('new', 'new-access'), session('reader', 'mintea-access')]) {
    const { key, sdk, memory, writes } = providerSessionStore((values, name) => {
      if (replacement) values.set(name, JSON.stringify(replacement));
      else values.delete(name);
    });
    const visible = await sdk.getItem(key);
    assert.deepEqual(visible === null ? null : JSON.parse(visible), replacement);
    assert.deepEqual(JSON.parse(memory.get(key) ?? 'null'), replacement);
    assert.equal(writes(), 0);
  }
});

test('an unavailable provider cleanup write preserves access and retries on the next read', async () => {
  let unavailable = true;
  const { key, expected, old, memory, sdk } = providerSessionStore(() => {
    if (unavailable) throw new Error('temporarily unavailable');
  });
  assert.deepEqual(JSON.parse(await sdk.getItem(key)), expected);
  assert.deepEqual(JSON.parse(memory.get(key)), old);
  unavailable = false;
  assert.deepEqual(JSON.parse(await sdk.getItem(key)), expected);
  assert.deepEqual(JSON.parse(memory.get(key)), expected);
});

for (const operation of ['rotation', 'failed refresh', 'revoked user']) {
  test(`provider credential cleanup during ${operation} preserves the exact login check`, async () => {
    for (const update of ['cleanup only', 'signed out', 'new login', 'new recovery state', 'new verifier']) {
      const { key, verifier, memory, expected, sdk: otherTab, store } = providerSessionStore();
      const next = {
        ...session('reader', 'next-access'), refresh_token: 'next-refresh', provider_token: 'temporary',
      };
      const refreshing = guardSessionWrites(store, key, () => Error('stale'), async () => {
        // This request captured the unmodified credential. A new tab opens
        // before the provider responds and removes the extra fields.
        await otherTab.getItem(key);
        assert.deepEqual(JSON.parse(memory.get(key)), expected);
        if (update === 'signed out') memory.delete(key);
        if (update === 'new login') memory.set(key, JSON.stringify(session('other', 'second-login')));
        if (update === 'new recovery state') memory.set(key, withPasswordRecovery(memory.get(key), false));
        if (update === 'new verifier') memory.set(verifier, 'next-verifier');
        if (operation === 'rotation') return Response.json(next);
        return Response.json({ error_code: 'session_not_found' }, { status: 401 });
      });
      if (operation === 'revoked user') {
        await refreshing.fetch('https://example.test/auth/v1/user', {
          method: 'GET', headers: { Authorization: 'Bearer ' + expected.access_token },
        });
      } else {
        await refreshing.fetch('https://example.test/auth/v1/token?grant_type=refresh_token', {
          method: 'POST', body: JSON.stringify({ refresh_token: expected.refresh_token }),
        });
      }
      const before = new Map(memory);
      if (operation === 'rotation') {
        const save = () => refreshing.setItem(key, JSON.stringify(next));
        if (update === 'cleanup only' || update === 'new verifier') {
          await save();
          assert.deepEqual(JSON.parse(memory.get(key)), {
            ...expected, access_token: next.access_token, refresh_token: next.refresh_token,
          });
          assert.equal(memory.get(verifier), before.get(verifier));
        } else {
          await assert.rejects(save, /stale/);
          assert.deepEqual(memory, before);
        }
      } else {
        await refreshing.removeItem(key);
        if (update === 'cleanup only') assert.equal(memory.size, 0);
        else assert.deepEqual(memory, before);
      }
    }
  });
}

test('SDK writes exclude either optional provider credential only from a Mintea session', async () => {
  const { key, expected, memory, sdk, verifier } = providerSessionStore();
  for (const field of ['provider_token', 'provider_refresh_token']) {
    const raw = JSON.stringify({ ...expected, [field]: 'separate' });
    await sdk.setItem(key, raw);
    assert.deepEqual(JSON.parse(memory.get(key)), expected);
    await sdk.setItem(verifier, raw);
    assert.equal(await sdk.getItem(verifier), raw);
  }
});

test('SDK refreshes and same-login updates preserve the current credential recovery guard', async () => {
  const key = 'fixture-session';
  const forLogin = (login, rotation) => ({
    ...session('reader', `header.${Buffer.from(JSON.stringify({ sub: 'reader', session_id: login, iat: rotation })).toString('base64url')}.signature`),
    refresh_token: `${login}-${rotation}`,
  });
  const original = forLogin('recovery', 1);
  const refreshed = forLogin('recovery', 2);
  const memory = new Map([[key, withPasswordRecovery(JSON.stringify(original), true)]]);
  const storage = createWebAuthStorage(() => ({
    getItem: (item) => memory.get(item) ?? null,
    setItem: (item, value) => { memory.set(item, value); },
  }), async (write) => write());
  const sdk = guardSessionWrites(storage, key, () => Error('stale'), async () => Response.json(refreshed));

  await sdk.getItem(key);
  await sdk.fetch('https://example.test/auth/v1/token?grant_type=refresh_token', {
    method: 'POST', body: JSON.stringify({ refresh_token: original.refresh_token }),
  });
  await sdk.setItem(key, JSON.stringify(refreshed));
  assert.equal(storedPasswordRecovery(memory.get(key)), true);

  const verified = JSON.stringify(forLogin('recovery', 3));
  await sdk.setItem(key, verified);
  assert.equal(storedPasswordRecovery(memory.get(key)), true);
  memory.set(key, verified);
  await sdk.setItem(key, withPasswordRecovery(verified, true));
  assert.equal(storedPasswordRecovery(memory.get(key)), false);
  await sdk.setItem(key, JSON.stringify(forLogin('replacement', 1)));
  assert.equal(storedPasswordRecovery(memory.get(key)), false);
});

test('offline sign-out forgets the old credential and PKCE verifier without removing another session', async () => {
  const key = 'sb-project-auth-token';
  const data = new Map([[key, JSON.stringify(session('first', 'first-token'))], [`${key}-code-verifier`, 'verifier']]);
  const storage = createWebAuthStorage(() => ({
    getItem: (item) => data.get(item) ?? null,
    removeItem: (item) => { data.delete(item); },
  }), async (write) => write());
  assert.equal(await forgetLocalSession(storage, key, session('first', 'obsolete-token')), null);
  assert.equal(data.size, 2);
  assert.deepEqual(await forgetLocalSession(storage, key, session('first', 'first-token')), { accessToken: 'first-token' });
  assert.equal(data.size, 0);
  data.set(`${key}-code-verifier`, 'orphaned-verifier');
  assert.deepEqual(await forgetLocalSession(storage, key, null), { accessToken: null });
  assert.equal(data.size, 0);
});

test('an old refresh write cannot restore a signed-out browser session or overwrite a replacement', async () => {
  const key = 'fixture-session';
  const makeSession = (sid, iat) => JSON.stringify(session('reader',
    `header.${Buffer.from(JSON.stringify({ sub: 'reader', session_id: sid, iat })).toString('base64url')}.signature`));
  const first = makeSession('first', 1);
  const refreshed = makeSession('first', 2);
  const replacement = makeSession('replacement', 3);
  const values = new Map([[key, first]]);
  const backend = {
    getItem: (item) => values.get(item) ?? null,
    setItem: (item, value) => { values.set(item, value); },
    removeItem: (item) => { values.delete(item); },
  };
  const open = () => createWebAuthStorage(() => backend, async (write) => write());
  const oldTab = guardSessionWrites(open(), key, () => new Error('stale refresh'));
  const newTab = guardSessionWrites(open(), key, () => new Error('stale refresh'));
  assert.equal(await oldTab.getItem(key), first);
  await oldTab.setItem(key, refreshed);
  assert.equal(await oldTab.getItem(key), refreshed);
  assert.deepEqual(await forgetLocalSession(newTab, key, JSON.parse(first)), { accessToken: JSON.parse(refreshed).access_token });
  await assert.rejects(oldTab.setItem(key, refreshed), /stale refresh/);
  assert.equal(await newTab.getItem(key), null);
  await newTab.setItem(key, replacement);
  await assert.rejects(oldTab.setItem(key, refreshed), /stale refresh/);
  assert.equal(await oldTab.getItem(key), replacement);
});

for (const timing of ['before response', 'after final read', 'after removal', 'new verifier only', 'unchanged']) {
  test(`a failed SDK refresh cleans up only the attempted session and verifier (${timing})`, async () => {
    const key = 'fixture-session';
    const verifier = key + '-code-verifier';
    const saved = (id) => JSON.stringify({
      ...session(id, id + '-token'), refresh_token: id + '-refresh', expires_at: 1,
    });
    const values = new Map([[key, saved('first')], [verifier, 'first verifier']]);
    const publishChooser = id => {
      values.set(webExchangeKey(key), id);
      values.set(webChooserDeadlineKey(key), JSON.stringify({ id, expiresAt: Date.now() + 60_000 }));
    };
    publishChooser('first');
    const replace = () => {
      // Even an already-expired replacement belongs to its own refresh attempt.
      values.set(key, saved('second'));
      values.set(verifier, 'second verifier');
      publishChooser('second');
    };
    let response = false;
    let writes = 0;
    const store = createWebAuthStorage(() => ({
      getItem: (name) => values.get(name) ?? null,
      setItem: (name, value) => values.set(name, value),
      removeItem: (name) => values.delete(name),
    }), async (write) => {
      if (response && !writes++ && timing === 'after final read') replace();
      const result = write();
      if (response && writes === 1 && timing === 'after removal') replace();
      return result;
    });
    let calls = 0;
    const refuse = async (url, init) => {
      assert.equal(new URL(url).searchParams.get('grant_type'), 'refresh_token');
      assert.equal(JSON.parse(init.body).refresh_token, 'first-refresh');
      calls++;
      if (timing === 'before response') replace();
      if (timing === 'new verifier only') values.set(verifier, 'second verifier');
      response = true;
      return Response.json({ error: 'invalid_grant', error_description: 'Fixture expired' }, { status: 400 });
    };
    const guarded = guardSessionWrites(store, key, () => new AuthRetryableFetchError('stale refresh', 409), refuse);
    const auth = new AuthClient({
      url: 'https://example.test/auth/v1', storage: guarded, storageKey: key,
      autoRefreshToken: false, detectSessionInUrl: false, skipAutoInitialize: true, persistSession: true,
      fetch: guarded.fetch,
    });
    try {
      const { error } = await auth.refreshSession();
      assert.ok(error);
      assert.equal(calls, 1);
      if (timing === 'unchanged') assert.equal(values.size, 0);
      else {
        const expected = timing === 'new verifier only' ? 'first' : 'second';
        assert.equal(values.get(key), saved(expected));
        assert.equal(values.get(webExchangeKey(key)), expected);
        assert.equal(JSON.parse(values.get(webChooserDeadlineKey(key))).id, expected);
        assert.equal(values.get(verifier), 'second verifier');
      }
      assert.equal(writes, 1, 'credential and related cleanup share one storage transaction');
    } finally {
      await auth.dispose();
    }
  });
}

test('an automatic SDK retry keeps the verifier snapshot from the first refresh request', async () => {
  const key = 'fixture-session';
  const verifier = key + '-code-verifier';
  const saved = JSON.stringify({ ...session('first', 'first-token'), refresh_token: 'first-refresh', expires_at: 1 });
  const values = new Map([[key, saved], [verifier, 'first verifier']]);
  const store = createWebAuthStorage(() => ({
    getItem: (name) => values.get(name) ?? null,
    setItem: (name, value) => values.set(name, value),
    removeItem: (name) => values.delete(name),
  }), async (write) => write());
  let calls = 0;
  const guarded = guardSessionWrites(store, key, () => new AuthRetryableFetchError('stale refresh', 409), async (url, init) => {
    assert.equal(new URL(url).searchParams.get('grant_type'), 'refresh_token');
    assert.equal(JSON.parse(init.body).refresh_token, 'first-refresh');
    if (++calls === 1) {
      await store.setItem(verifier, 'new recovery verifier');
      return Response.json({ message: 'Fixture temporarily unavailable' }, { status: 503 });
    }
    return Response.json({ error: 'invalid_grant', error_description: 'Fixture expired' }, { status: 400 });
  });
  const auth = new AuthClient({ url: 'https://example.test/auth/v1', storage: guarded, storageKey: key,
    autoRefreshToken: false, detectSessionInUrl: false, skipAutoInitialize: true, persistSession: true, fetch: guarded.fetch });
  try {
    assert.ok((await auth.refreshSession()).error);
    assert.equal(calls, 2);
    assert.equal(values.get(verifier), 'new recovery verifier');
    assert.equal(values.get(key), saved);
  } finally {
    await auth.dispose();
  }
});

for (const replacement of ['sdk sign-in', 'other tab']) {
  test(`a proactive refresh failure does not prevent later revocation cleanup after ${replacement}`, async () => {
    const key = 'fixture-session';
    const now = Math.floor(Date.now() / 1000);
    const first = { ...session('first', 'first-token'), refresh_token: 'first-refresh', expires_at: now + 45 };
    const second = { ...session('second', 'second-token'), refresh_token: 'second-refresh', expires_at: now + 3600, expires_in: 3600 };
    const values = new Map([[key, JSON.stringify(first)]]);
    const store = createWebAuthStorage(() => ({
      getItem: (name) => values.get(name) ?? null,
      setItem: (name, value) => values.set(name, value),
      removeItem: (name) => values.delete(name),
    }), async (write) => write());
    const guarded = guardSessionWrites(store, key, () => new AuthRetryableFetchError('stale refresh', 409), async (url) => {
      const target = new URL(url);
      if (target.pathname.endsWith('/user')) {
        return Response.json({ code: 'session_not_found', message: 'Fixture revoked' },
          { status: 401, headers: { 'X-Supabase-Api-Version': '2024-01-01' } });
      }
      if (target.searchParams.get('grant_type') === 'password') return Response.json(second);
      assert.equal(target.searchParams.get('grant_type'), 'refresh_token');
      return Response.json({ error: 'invalid_grant', error_description: 'Fixture expired' }, { status: 400 });
    });
    const auth = new AuthClient({ url: 'https://example.test/auth/v1', storage: guarded, storageKey: key,
      autoRefreshToken: false, detectSessionInUrl: false, skipAutoInitialize: true, persistSession: true, fetch: guarded.fetch });
    try {
      assert.ok((await auth.refreshSession()).error);
      assert.equal(JSON.parse(values.get(key)).user.id, 'first', 'the proactive failure preserves a usable access token');
      if (replacement === 'sdk sign-in') {
        const signedIn = await auth.signInWithPassword({ email: 'fixture@example.test', password: 'unused fixture' });
        assert.ifError(signedIn.error);
        assert.equal(signedIn.data.user.id, 'second');
      } else await store.setItem(key, JSON.stringify(second));
      assert.equal((await auth.getUser()).error?.name, 'AuthSessionMissingError');
      assert.equal(values.has(key), false);
    } finally {
      await auth.dispose();
    }
  });
}

test('getUser does not mistake its own failed refresh for revocation of a replacement', async () => {
  const key = 'fixture-session';
  const now = Math.floor(Date.now() / 1000);
  const original = { ...session('first', 'first-token'), refresh_token: 'first-refresh', expires_at: 1 };
  const replacement = JSON.stringify({ ...session('second', 'second-token'), refresh_token: 'second-refresh', expires_at: now + 3600 });
  const values = new Map([[key, JSON.stringify(original)]]);
  const store = createWebAuthStorage(() => ({
    getItem: (name) => values.get(name) ?? null,
    setItem: (name, value) => values.set(name, value),
    removeItem: (name) => values.delete(name),
  }), async (write) => write());
  const guarded = guardSessionWrites(store, key, () => new AuthRetryableFetchError('stale refresh', 409), async (url) => {
    assert.equal(new URL(url).searchParams.get('grant_type'), 'refresh_token');
    await store.setItem(key, replacement);
    return Response.json({ code: 'session_not_found', message: 'Fixture revoked' },
      { status: 400, headers: { 'X-Supabase-Api-Version': '2024-01-01' } });
  });
  const auth = new AuthClient({ url: 'https://example.test/auth/v1', storage: guarded, storageKey: key,
    autoRefreshToken: false, detectSessionInUrl: false, skipAutoInitialize: true, persistSession: true, fetch: guarded.fetch });
  try {
    assert.equal((await auth.getUser()).error?.name, 'AuthSessionMissingError');
    assert.equal(values.get(key), replacement);
  } finally {
    await auth.dispose();
  }
});

for (const timing of ['replacement read by the old client', 'new verifier only', 'explicit old token', 'unchanged']) {
  test(`a delayed user revocation cleans up only the submitted session and verifier (${timing})`, async () => {
    const key = 'fixture-session';
    const verifier = `${key}-code-verifier`;
    const expiresAt = Math.floor(Date.now() / 1000) + 3600;
    const first = { ...session('first', 'first-token'), refresh_token: 'first-refresh', expires_at: expiresAt };
    const second = { ...session('second', 'second-token'), refresh_token: 'second-refresh', expires_at: expiresAt, expires_in: 3600 };
    const values = new Map([[key, JSON.stringify(timing === 'explicit old token' ? second : first)], [verifier, 'first verifier']]);
    const backend = {
      getItem: (name) => values.get(name) ?? null,
      setItem: (name, value) => values.set(name, value),
      removeItem: (name) => values.delete(name),
    };
    const open = () => createWebAuthStorage(() => backend, async (write) => write());
    const started = Promise.withResolvers();
    const revocation = Promise.withResolvers();
    const client = (send) => {
      const storage = guardSessionWrites(open(), key, () => new AuthRetryableFetchError('stale refresh', 409), send);
      return new AuthClient({ url: 'https://example.test/auth/v1', storage, storageKey: key,
        autoRefreshToken: false, detectSessionInUrl: false, skipAutoInitialize: true, persistSession: true, fetch: storage.fetch });
    };
    const oldTab = client(async (url, init) => {
      assert.equal(new URL(url).pathname, '/auth/v1/user');
      assert.equal(new Headers(init.headers).get('Authorization'), 'Bearer first-token');
      started.resolve();
      return revocation.promise;
    });
    const newTab = client(async (url) => {
      assert.equal(new URL(url).searchParams.get('grant_type'), 'password');
      return Response.json(second);
    });
    if (timing === 'explicit old token') assert.equal((await oldTab.getSession()).data.session.user.id, 'second');
    const user = oldTab.getUser(timing === 'explicit old token' ? first.access_token : undefined);
    const respond = () => revocation.resolve(Response.json({ code: 'session_not_found', message: 'Fixture revoked' },
      { status: 401, headers: { 'X-Supabase-Api-Version': '2024-01-01' } }));
    try {
      await started.promise;
      if (timing === 'replacement read by the old client') {
        assert.ifError((await newTab.signInWithPassword({ email: 'fixture@example.test', password: 'unused fixture' })).error);
        assert.equal((await oldTab.getSession()).data.session.user.id, 'second');
      }
      if (timing !== 'unchanged') await open().setItem(verifier, 'new verifier');

      respond();
      assert.equal((await user).error?.name, 'AuthSessionMissingError');
      if (timing === 'unchanged') assert.equal(values.size, 0);
      else {
        const current = timing === 'new verifier only' ? first : second;
        assert.equal(JSON.parse(values.get(key) ?? 'null')?.user.id, current.user.id);
        assert.equal(values.get(verifier), 'new verifier');
        if (current === second) {
          assert.equal(await forgetLocalSession(open(), key, first), null);
          assert.deepEqual(await forgetLocalSession(open(), key, second), { accessToken: second.access_token });
          assert.equal(values.size, 0);
        }
      }
    } finally {
      respond();
      await Promise.all([oldTab.dispose(), newTab.dispose()]);
    }
  });
}

test('a credential replacement inside the old read/delete interval wins over a waiting sign-out', async () => {
  const key = 'fixture-session';
  const values = new Map([[key, JSON.stringify(session('first', 'old-token'))]]);
  const storage = {
    getItem: (k) => values.get(k) ?? null,
    setItem: (k, value) => { values.set(k, value); },
    removeItem: (k) => { values.delete(k); },
  };
  const release = Promise.withResolvers();
  let tail = release.promise;
  let writes = 0;
  const lock = (write) => {
    writes++;
    const job = tail.then(write);
    tail = job.catch(() => {});
    return job;
  };
  const oldTab = createWebAuthStorage(() => storage, lock);
  const newTab = createWebAuthStorage(() => storage, lock);
  const replacement = JSON.stringify(session('second', 'replacement-token'));
  const saves = [newTab.setItem(key, replacement), newTab.setItem(key + '-code-verifier', 'new flow')];
  assert.equal(JSON.parse(await oldTab.getItem(key)).user.id, 'first');
  const leaving = forgetLocalSession(oldTab, key, session('first', 'old-token'));
  release.resolve();
  await Promise.all(saves);
  assert.equal(await leaving, null);
  assert.equal(writes, 3);
  assert.equal(await oldTab.getItem(key), replacement);
  assert.equal(await oldTab.getItem(key + '-code-verifier'), 'new flow');
  assert.deepEqual(await forgetLocalSession(newTab, key, JSON.parse(replacement)), { accessToken: 'replacement-token' });
  assert.equal(writes, 4);
  assert.equal(values.size, 0);
});

test('denied browser storage never falls back to an uncoordinated delete or displays raw errors', async () => {
  const key = 'fixture-session';
  const value = JSON.stringify(session('first', 'fixture-only'));
  const blocked = () => { throw new Error('private browser details'); };
  let writes = 0;
  const storage = createWebAuthStorage(() => ({
    getItem: () => value,
    setItem: () => { writes++; },
    removeItem: () => { writes++; },
  }), blocked);
  const safeError = (error) => {
    assert.match(error.message, /Allow site data/);
    assert.doesNotMatch(error.message, /private browser details/);
    return true;
  };
  await assert.rejects(forgetLocalSession(storage, key, session('first', 'fixture-only')), safeError);
  await assert.rejects(storage.setItem(key, 'new'), safeError);
  await assert.rejects(storage.setIfCurrent(key, 'new', () => true), safeError);
  await assert.rejects(createWebAuthStorage(blocked).getItem(key), safeError);
  assert.equal(writes, 0);
});

test('a native sign-in accepts a minimal AbortSignal and skips a canceled queued command', async () => {
  const run = createAuthCommandQueue();
  const signal = { aborted: false };
  const first = Promise.withResolvers();
  const started = Promise.withResolvers();
  const pending = run(() => { started.resolve(); return first.promise; }, signal);
  await started.promise;
  const waiting = run(() => assert.fail('canceled command ran'), signal);
  signal.aborted = true;
  first.resolve('ok');
  assert.equal(await pending, 'ok');
  await assert.rejects(waiting, { name: 'AbortError' });
  assert.equal(await run(async () => 'another reader', { aborted: false }), 'another reader');
});

test('a queued auth command waits for a running exchange and proceeds after it rejects', async () => {
  const run = createAuthCommandQueue();
  const exchange = Promise.withResolvers();
  const calls = [];
  const first = assert.rejects(run(async () => {
    calls.push('exchange');
    await exchange.promise;
    throw new Error('expired return');
  }), /expired return/);
  const second = run(async () => { calls.push('next'); });
  await Promise.resolve();
  assert.deepEqual(calls, ['exchange']);
  exchange.resolve();
  await Promise.all([first, second]);
  assert.deepEqual(calls, ['exchange', 'next']);
});

for (const change of ['sign-out', 'switch', 'unchanged']) {
  test(`a refresh without a session ID checks its original credential at commit after ${change}`, async () => {
    const key = 'fixture-session';
    const saved = (id) => ({ ...session(id, id + '-token'), refresh_token: id + '-refresh',
      expires_at: Math.floor(Date.now() / 1000) + 3600, expires_in: 3600 });
    const first = saved('first');
    const rotated = { ...saved('first'), access_token: 'rotated-token', refresh_token: 'rotated-refresh' };
    const next = saved('replacement');
    const values = new Map([[key, JSON.stringify(first)]]);
    let afterResponse = false;
    let writes = 0;
    const store = createWebAuthStorage(() => ({
      getItem: (name) => values.get(name) ?? null,
      setItem: (name, value) => values.set(name, value),
      removeItem: (name) => values.delete(name),
    }), async (write) => {
      // Sign out after the SDK's last getItem but before its actual write.
      if (afterResponse && !writes++) {
        if (change === 'sign-out') values.delete(key);
        if (change === 'switch') values.set(key, JSON.stringify(next));
      }
      return write();
    });
    const guarded = guardSessionWrites(store, key, () => new AuthRetryableFetchError('stale refresh', 409), async (url) => {
      if (new URL(url).searchParams.get('grant_type') === 'password') return Response.json(next);
      afterResponse = true;
      return Response.json(rotated);
    });
    const auth = new AuthClient({ url: 'https://example.test/auth/v1', storage: guarded, storageKey: key,
      autoRefreshToken: false, detectSessionInUrl: false, skipAutoInitialize: true, persistSession: true, fetch: guarded.fetch });
    try {
      const result = await auth.refreshSession();
      assert.equal(writes, 1);
      if (change === 'unchanged') {
        assert.ifError(result.error);
        assert.equal(JSON.parse(values.get(key)).access_token, rotated.access_token);
      } else {
        assert.ok(result.error, 'a stale rotation must not become a sign-in');
        assert.equal(values.get(key), change === 'switch' ? JSON.stringify(next) : undefined);
      }
      const login = await auth.signInWithPassword({ email: 'fixture@example.test', password: 'unused fixture' });
      assert.ifError(login.error);
      assert.equal(JSON.parse(values.get(key)).user.id, 'replacement');
    } finally {
      await auth.dispose();
    }
  });
}
