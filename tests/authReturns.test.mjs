import assert from 'node:assert/strict';
import test from 'node:test';
import { AuthClient, AuthRetryableFetchError } from '@supabase/supabase-js';
import { completeStoredPasswordRecovery, forgetLocalSession, guardSessionWrites, storedPasswordRecovery, webExchangeKey } from '../apps/mintea/lib/authSession.ts';
import { createWebAuthStorage } from '../apps/mintea/lib/webAuthStorage.ts';

const key = 'test-session';
const verifierKey = key + '-code-verifier';
const claimKey = webExchangeKey(key);
const verifier = JSON.stringify('accepted-verifier/recovery');
const nextVerifier = JSON.stringify('later-verifier');
const session = (id) => ({
  user: { id },
  access_token: id + '-access',
  refresh_token: id + '-refresh',
  expires_at: Math.floor(Date.now() / 1000) + 3600,
  expires_in: 3600,
  token_type: 'bearer',
});
const original = session('original');
const pending = session('pending');
const next = session('next');
const credentials = { email: 'fictional@example.invalid', password: 'fixture' };

function fixture(t, entries = []) {
  const values = new Map(entries);
  const storage = () => createWebAuthStorage(() => ({
    getItem: (name) => values.get(name) ?? null,
    setItem: (name, value) => { values.set(name, value); },
    removeItem: (name) => { values.delete(name); },
  }), async (write) => write());
  function open(fetch, options = {}, requirePasswordAttempt = false) {
    const guarded = guardSessionWrites(storage(), key, () => new AuthRetryableFetchError('Session changed.', 409), fetch, requirePasswordAttempt);
    const auth = new AuthClient({
      url: 'https://fixture.invalid/auth/v1',
      storage: guarded, storageKey: key, fetch: guarded.fetch,
      autoRefreshToken: false, detectSessionInUrl: false, skipAutoInitialize: true,
      persistSession: true, flowType: 'pkce', ...options,
    });
    t.after(() => auth.dispose());
    return Object.assign(auth, {
      withPasswordSignIn: guarded.withPasswordSignIn, withRegistration: guarded.withRegistration,
      withCodeReturn: guarded.withCodeReturn,
      exchange: () => guarded.withCodeReturn('fixture', false, () => auth.exchangeCodeForSession('fixture')),
    });
  }
  return { values, open, storage: storage() };
}

test('PKCE requires an owned, unique code and the matching verifier', async (t) => {
  const env = fixture(t);
  let sent = 0;
  const auth = env.open(async () => { sent++; return Response.json(pending); });
  await assert.rejects(auth.exchange(), /session changed/i);
  env.values.set(verifierKey, verifier);
  await assert.rejects(auth.withCodeReturn('', true, () => assert.fail('Missing code')), /session changed/i);
  assert.match((await auth.exchangeCodeForSession('fixture')).error?.message, /session changed/i);
  await auth.withCodeReturn('fixture', false, async () => {
    await assert.rejects(auth.exchange(), /session changed/i);
    assert.match((await auth.exchangeCodeForSession('unrelated')).error?.message, /session changed/i);
  });
  assert.equal(sent, 0);
  assert.deepEqual([...env.values], [[verifierKey, verifier]]);
  assert.ifError((await auth.exchange()).error);
  assert.equal(sent, 1);
  assert.equal(JSON.parse(env.values.get(key)).user.id, pending.user.id);
});

for (const change of ['login', 'verifier']) {
  test(`a web callback cannot adopt a new ${change} while acquiring storage`, async (t) => {
    const env = fixture(t, [[verifierKey, verifier]]);
    const guarded = guardSessionWrites({
      ...env.storage,
      async updateIfCurrent(...args) {
        if (change === 'login') env.values.set(key, JSON.stringify(next));
        else env.values.set(verifierKey, nextVerifier);
        return env.storage.updateIfCurrent(...args);
      },
    }, key, () => new Error('Session changed.'));
    await assert.rejects(guarded.withCodeReturn('fixture', true, () => assert.fail('A stale exchange started')),
      /session changed/i);
    assert.equal(env.values.has(claimKey), false);
    assert.equal(env.values.get(key), change === 'login' ? JSON.stringify(next) : undefined);
    assert.equal(env.values.get(verifierKey), change === 'login' ? verifier : nextVerifier);
  });
}

for (const change of ['replacement', 'replacement then logout', 'new verifier']) {
  test(`web callback paused at the SDK verifier read rejects a ${change}`, { timeout: 5000 }, async (t) => {
    const env = fixture(t, [[verifierKey, verifier]]);
    const entered = Promise.withResolvers();
    const resume = Promise.withResolvers();
    let sent = 0;
    const auth = env.open(async () => { sent++; return Response.json(pending); });
    const read = auth.storage.getItem.bind(auth.storage);
    auth.storage.getItem = async (name) => {
      const value = await read(name);
      if (name === verifierKey) {
        entered.resolve();
        await resume.promise;
      }
      return value;
    };
    const request = auth.exchange();
    await entered.promise;
    assert.ok(env.values.has(claimKey));
    if (change === 'new verifier') env.values.set(verifierKey, nextVerifier);
    else {
      const arriving = env.open(async () => Response.json(next));
      assert.ifError((await arriving.signInWithPassword(credentials)).error);
      if (change === 'replacement then logout') assert.ok(await forgetLocalSession(env.storage, key, next));
    }
    resume.resolve();
    assert.match((await request).error?.message, /session changed/i);
    assert.equal(sent, 0);
    assert.equal(env.values.has(claimKey), false);
    if (change === 'replacement') assert.equal(JSON.parse(env.values.get(key)).user.id, next.user.id);
    else assert.equal(env.values.has(key), false);
    assert.equal(env.values.get(verifierKey), change === 'replacement' ? verifier
      : change === 'new verifier' ? nextVerifier : undefined);
  });
}

test('a stalled PKCE callback aborts before a late reply can install a recovery session', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const env = fixture(t, [[key, JSON.stringify(original)], [verifierKey, verifier]]);
  const started = Promise.withResolvers();
  const reply = Promise.withResolvers();
  const old = env.open(async (_input, init) => {
    started.resolve(init.signal);
    return reply.promise;
  });
  const request = old.exchange();
  const signal = await started.promise;
  t.mock.timers.tick(20_001);
  assert.equal(signal.aborted, true);
  assert.match((await request).error?.message, /too long/i);
  assert.equal(env.values.has(claimKey), false);
  assert.equal(env.values.has(verifierKey), false);
  const arriving = env.open(async () => Response.json(next));
  assert.ifError((await arriving.signInWithPassword(credentials)).error);
  reply.resolve(Response.json(pending));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(JSON.parse(env.values.get(key)).user.id, next.user.id);
});

test('canceling a stalled password grant releases the same SDK client and discards its late response', async (t) => {
  const env = fixture(t, [[verifierKey, verifier]]);
  const started = Promise.withResolvers();
  const reply = Promise.withResolvers();
  let requests = 0;
  const auth = env.open(async (_url, options) => {
    if (++requests !== 1) return Response.json(next);
    started.resolve(options.signal);
    return reply.promise;
  }, {}, true);
  const accept = [];
  const abandoned = new AbortController();
  const first = auth.withPasswordSignIn({ signal: abandoned.signal, accepted: () => accept.push('first') },
    () => auth.signInWithPassword(credentials));
  const transport = await started.promise;
  abandoned.abort();
  assert.equal(transport.aborted, true);
  const second = new AbortController();
  assert.ifError((await auth.withPasswordSignIn({ signal: second.signal, accepted: () => accept.push('second') },
    () => auth.signInWithPassword(credentials))).error);
  assert.match((await first).error?.message, /canceled/i);
  reply.resolve(Response.json(pending));
  await new Promise(setImmediate);
  assert.deepEqual(accept, ['second']);
  assert.equal(JSON.parse(env.values.get(key)).user.id, next.user.id);
  assert.equal(env.values.get(verifierKey), verifier);
  assert.equal(env.values.has(claimKey), false);
});

test('password sign-in requires the reviewed attempt and an empty slot before sending', async (t) => {
  const env = fixture(t, [[key, JSON.stringify(original)]]);
  const auth = env.open(() => assert.fail('A stale sign-in should never reach the server'), {}, true);
  assert.match((await auth.signInWithPassword(credentials)).error?.message, /session changed/i);
  const attempt = new AbortController();
  assert.match((await auth.withPasswordSignIn({ signal: attempt.signal, accepted: () => assert.fail('Unexpected commit') },
    () => auth.signInWithPassword(credentials))).error?.message, /session changed/i);
  assert.equal(JSON.parse(env.values.get(key)).user.id, original.user.id);
});

for (const kind of ['pkce', 'password']) {
  for (const replacement of ['signed out', 'switched accounts']) {
    test(`a held ${kind} reply cannot commit after the reviewed session ${replacement}`, { timeout: 5000 }, async (t) => {
      const env = fixture(t, [[key, JSON.stringify(original)], [verifierKey, verifier]]);
      const started = Promise.withResolvers();
      const reply = Promise.withResolvers();
      const old = env.open(async (url) => {
        assert.equal(new URL(url).searchParams.get('grant_type'), kind);
        started.resolve();
        return reply.promise;
      });
      const request = kind === 'pkce' ? old.exchange() : old.signInWithPassword(credentials);
      await started.promise;

      assert.ok(await forgetLocalSession(env.storage, key, original));
      if (replacement === 'switched accounts') {
        const arriving = env.open(async () => Response.json(next));
        assert.ifError((await arriving.signInWithPassword(credentials)).error);
        await env.storage.setItem(verifierKey, nextVerifier);
      }
      reply.resolve(Response.json(pending));

      assert.match((await request).error?.message, /Session changed/);
      if (replacement === 'signed out') assert.equal(env.values.size, 0);
      else {
        assert.equal(JSON.parse(env.values.get(key)).user.id, next.user.id);
        assert.equal(env.values.get(verifierKey), nextVerifier);
        assert.ok(!env.values.has(claimKey));
      }
    });
  }
}

test('a held password reply stays retired after another login signs out again', { timeout: 5000 }, async (t) => {
  const env = fixture(t);
  const started = Promise.withResolvers();
  const reply = Promise.withResolvers();
  const leaving = env.open(async () => {
    started.resolve();
    return reply.promise;
  });
  const attempt = leaving.signInWithPassword(credentials);
  await started.promise;
  const arriving = env.open(async () => Response.json(next));
  assert.ifError((await arriving.signInWithPassword(credentials)).error);
  assert.ok(await forgetLocalSession(env.storage, key, next));
  reply.resolve(Response.json(pending));

  assert.match((await attempt).error?.message, /Session changed/);
  assert.equal(env.values.size, 0);
});

for (const action of ['replacement', 'replacement then logout', 'changed scope', 'new verifier']) {
  test(`registration paused during PKCE cannot adopt a ${action}`, { timeout: 5000 }, async (t) => {
    const env = fixture(t);
    let current = true;
    let sent = 0;
    const signup = env.open(async () => { sent++; return Response.json(pending); }, {}, true);
    const started = Promise.withResolvers();
    const resume = Promise.withResolvers();
    const storage = signup.storage;
    const put = storage.setItem.bind(storage);
    storage.setItem = async (name, value) => {
      await put(name, value);
      if (name !== verifierKey) return;
      started.resolve();
      await resume.promise;
    };
    const first = signup.withRegistration(() => current, () => signup.signUp(credentials));
    await started.promise;
    assert.ok(env.values.has(claimKey));
    await assert.rejects(signup.withRegistration(() => true, () => signup.signUp(credentials)), /Session changed/);
    if (action === 'changed scope') current = false;
    else if (action === 'new verifier') env.values.set(verifierKey, nextVerifier);
    else {
      const arriving = env.open(async () => Response.json(next));
      assert.ifError((await arriving.signInWithPassword(credentials)).error);
      if (action === 'replacement then logout') await forgetLocalSession(env.storage, key, next);
    }
    resume.resolve();
    assert.match((await first).error?.message, /Session changed/);
    assert.equal(sent, 0);
    assert.equal(env.values.has(claimKey), false);
    assert.equal(env.values.get(verifierKey), action === 'new verifier' ? nextVerifier : undefined);
    if (action === 'replacement') assert.equal(JSON.parse(env.values.get(key)).user.id, next.user.id);
    else assert.equal(env.values.has(key), false);
  });
}

test('a reset started before registration writes its verifier stays intact', async (t) => {
  const env = fixture(t, [[verifierKey, verifier]]);
  const auth = env.open(() => assert.fail('The older registration must stop'));
  const registering = auth.withRegistration(() => true, () => auth.signUp(credentials));
  env.values.set(verifierKey, nextVerifier);
  assert.match((await registering).error?.message, /Session changed/);
  assert.deepEqual([...env.values], [[verifierKey, nextVerifier]]);
});

test('registration requires its own PKCE step and releases the claim after a setup failure', async (t) => {
  const env = fixture(t, [[verifierKey, nextVerifier]]);
  const auth = env.open(() => assert.fail('No PKCE verifier'), { flowType: 'implicit' });
  assert.match((await auth.signUp(credentials)).error?.message, /Session changed/);
  const missing = await auth.withRegistration(() => true, () => auth.signUp(credentials));
  assert.match(missing.error?.message, /Session changed/);
  await assert.rejects(auth.withRegistration(() => true, async () => {
    await auth.storage.setItem(verifierKey, verifier);
    throw new Error('Setup failed');
  }), /Setup failed/);
  assert.equal(env.values.size, 0);
  const nextAuth = env.open(async () => Response.json(pending));
  assert.ifError((await nextAuth.withRegistration(() => true, () => nextAuth.signUp(credentials))).error);
});

test('an abandoned registration response cannot activate a login or retain its verifier', async (t) => {
  const env = fixture(t);
  let current = true;
  const auth = env.open(async () => {
    current = false;
    return Response.json(pending);
  });
  const result = await auth.withRegistration(() => current, () => auth.signUp(credentials));
  assert.match(result.error?.message, /Session changed/);
  assert.equal(env.values.size, 0);
});

test('registration refuses a nonempty slot before PKCE setup and preserves another request', async (t) => {
  const env = fixture(t, [[key, JSON.stringify(next)], [verifierKey, nextVerifier]]);
  const auth = env.open(() => assert.fail('No registration allowed'), {}, true);
  await assert.rejects(auth.withRegistration(() => true, () => auth.signUp(credentials)), /Session changed/);
  assert.equal(env.values.get(verifierKey), nextVerifier);
  assert.equal(env.values.get(key), JSON.stringify(next));
  assert.equal(env.values.has(claimKey), false);
});

test('immediate registration commits exactly one login and retires the matching verifier', async (t) => {
  const env = fixture(t);
  const auth = env.open(async () => Response.json(pending), {}, true);
  const { data, error } = await auth.withRegistration(() => true, () => auth.signUp(credentials));
  assert.ifError(error);
  assert.equal(data.session.user.id, pending.user.id);
  assert.equal(JSON.parse(env.values.get(key)).user.id, pending.user.id);
  assert.deepEqual([...env.values.keys()], [key]);
});

test('a delayed sign-up session cannot overtake a password sign-in in another tab', { timeout: 5000 }, async (t) => {
  const env = fixture(t);
  const started = Promise.withResolvers();
  const reply = Promise.withResolvers();
  const signup = env.open(async (url) => {
    assert.equal(new URL(url).pathname, '/auth/v1/signup');
    started.resolve();
    return reply.promise;
  });
  const attempt = signup.withRegistration(() => true, () => signup.signUp(credentials));
  await started.promise;
  const arrival = env.open(async () => Response.json(next));
  assert.ifError((await arrival.signInWithPassword(credentials)).error);
  reply.resolve(Response.json(pending));

  assert.match((await attempt).error?.message, /Session changed/);
  assert.equal(JSON.parse(env.values.get(key)).user.id, next.user.id);
  assert.ok(!env.values.has(claimKey));
});

test('an email-confirmed sign-up leaves its verifier for the fresh callback', async (t) => {
  const env = fixture(t);
  const auth = env.open(async (url) => new URL(url).pathname.endsWith('/signup')
    ? Response.json({ id: pending.user.id })
    : Response.json(pending));
  const { data, error } = await auth.withRegistration(() => true, () => auth.signUp(credentials));
  assert.ifError(error);
  assert.equal(data.session, null);
  assert.ok(env.values.has(verifierKey));
  assert.ok(!env.values.has(claimKey));

  assert.ifError((await auth.exchange()).error);
  assert.equal(JSON.parse(env.values.get(key)).user.id, pending.user.id);
  assert.deepEqual([...env.values.keys()], [key]);
});

for (const successful of [true, false]) {
  test(`old PKCE ${successful ? 'success' : 'failure'} preserves a newer verifier in the same client`,
    { timeout: 5000 }, async (t) => {
      const env = fixture(t, [[verifierKey, verifier]]);
      const started = Promise.withResolvers();
      const reply = Promise.withResolvers();
      const callback = env.open(async (url) => {
        if (new URL(url).pathname.endsWith('/recover')) return Response.json({});
        started.resolve();
        return reply.promise;
      });
      const attempt = callback.exchange();
      await started.promise;
      assert.ifError((await callback.resetPasswordForEmail(credentials.email)).error);
      const replacement = env.values.get(verifierKey);
      assert.ok(replacement && replacement !== verifier);
      reply.resolve(successful ? Response.json(pending) :
        Response.json({ message: 'Expired callback' }, { status: 400 }));

      assert.ok((await attempt).error);
      assert.deepEqual([...env.values], [[verifierKey, replacement]]);
    });
}

test('a fresh PKCE recovery saves the session and consumes only its verifier', async (t) => {
  const env = fixture(t, [[verifierKey, verifier]]);
  const auth = env.open(async (url, options) => {
    assert.equal(new URL(url).searchParams.get('grant_type'), 'pkce');
    assert.equal(JSON.parse(options.body).code_verifier, 'accepted-verifier');
    return Response.json(next);
  });

  const { data, error } = await auth.exchange();
  assert.ifError(error);
  assert.equal(data.redirectType, 'recovery');
  assert.equal(JSON.parse(env.values.get(key)).user.id, next.user.id);
  assert.equal(storedPasswordRecovery(env.values.get(key)), true);
  assert.deepEqual([...env.values.keys()], [key]);

  const refreshed = { ...next, access_token: 'renewed', refresh_token: 'renewed-refresh' };
  const distinctLogin = { ...next, access_token: 'replacement-login' };
  const restarted = env.open(async (url) => Response.json(
    new URL(url).searchParams.get('grant_type') === 'refresh_token' ? refreshed : distinctLogin));
  assert.equal((await restarted.getSession()).data.session.access_token, next.access_token);
  assert.ifError((await restarted.refreshSession()).error);
  assert.equal(JSON.parse(env.values.get(key)).access_token, refreshed.access_token);
  assert.equal(storedPasswordRecovery(env.values.get(key)), true);

  assert.ifError((await restarted.signInWithPassword(credentials)).error);
  assert.equal(JSON.parse(env.values.get(key)).access_token, distinctLogin.access_token);
  assert.equal(storedPasswordRecovery(env.values.get(key)), false);
});

test('an in-flight SDK renewal cannot restore completed recovery', async (t) => {
  const env = fixture(t, [[verifierKey, verifier]]);
  const started = Promise.withResolvers();
  const reply = Promise.withResolvers();
  const callback = env.open(async () => Response.json(next));
  assert.ifError((await callback.exchange()).error);

  const refreshing = env.open(async () => {
    started.resolve();
    return reply.promise;
  });
  const renewed = { ...next, access_token: 'renewed', refresh_token: 'renewed-refresh' };
  const refresh = refreshing.refreshSession();
  try {
    await started.promise;
    assert.equal(await completeStoredPasswordRecovery(env.storage, key, next, () => true), true);
  } finally {
    reply.resolve(Response.json(renewed));
  }
  assert.ifError((await refresh).error);
  assert.equal(JSON.parse(env.values.get(key)).access_token, renewed.access_token);
  assert.equal(storedPasswordRecovery(env.values.get(key)), false);
});

test('an unsuccessful PKCE callback cleans up its own verifier and claim', async (t) => {
  const env = fixture(t, [[verifierKey, verifier]]);
  const auth = env.open(async () => Response.json({ message: 'Expired callback' }, { status: 400 }));
  assert.match((await auth.exchange()).error?.message, /Expired callback/);
  assert.equal(env.values.size, 0);
});

for (const replace of [false, true]) {
  test(`browser initialization's second PKCE save ${replace ? 'cannot displace a newer login' : 'keeps a fresh login'}`, async (t) => {
    const env = fixture(t, [[verifierKey, verifier]]);
    const window = {
      location: { href: 'https://fixture.invalid/reset-password?code=fixture' },
      history: {
        replaceState() {
          assert.equal(storedPasswordRecovery(env.values.get(key)), true);
          if (replace) env.values.set(key, JSON.stringify(next));
        },
      },
    };
    for (const [name, value] of Object.entries({ window, document: {} })) {
      const original = Object.getOwnPropertyDescriptor(globalThis, name);
      t.after(() => {
        if (original) Object.defineProperty(globalThis, name, original);
        else delete globalThis[name];
      });
      Object.defineProperty(globalThis, name, { value, configurable: true });
    }
    const callback = env.open(async () => Response.json(pending), { detectSessionInUrl: true });

    const { error } = await callback.withCodeReturn('fixture', false, () => callback.initialize());
    if (replace) assert.match(error?.message, /Session changed/);
    else assert.ifError(error);
    assert.equal(JSON.parse(env.values.get(key)).user.id, replace ? next.user.id : pending.user.id);
    assert.equal(storedPasswordRecovery(env.values.get(key)), !replace);
    assert.deepEqual([...env.values.keys()], [key]);
  });
}
