import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import * as sdk from '@supabase/supabase-js';
import ts from 'typescript';
import { guardSessionWrites } from '../apps/mintea/lib/authSession.ts';
import { createMinteaClient } from '../packages/core/src/db/client.ts';

const source = new URL('../apps/mintea/lib/supabase.ts', import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(source, 'utf8'), {
  fileName: source.pathname, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const url = 'https://fixture.example.test';
const key = 'sb_publishable_mintea_fixture';
const sessionKey = 'sb-fixture-auth-token';
const session = {
  user: { id: 'reader' }, access_token: 'fixture-reader', refresh_token: 'fixture-refresh',
  token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600,
};

// Keep the real Supabase SDK, the access-token callback and the primary
// session guard. Intercept only the final fetch, before any native I/O.
async function fixture(t, OS, onRefresh) {
  const calls = [];
  const stored = new Map();
  const send = t.mock.method(globalThis, 'fetch', async (input, init) => {
    const target = new URL(input);
    assert.equal(target.origin, url);
    calls.push({ path: target.pathname, ...init, headers: new Headers(init.headers) });
    if (onRefresh && target.searchParams.get('grant_type') === 'refresh_token') return onRefresh(stored);
    if (target.pathname === '/auth/v1/user') return Response.json(session.user);
    if (target.pathname === '/auth/v1/token') return Response.json(session);
    return Response.json([]);
  });
  const storage = guardSessionWrites({
    getItem: async name => stored.get(name) ?? null,
    setItem: async (name, value) => { stored.set(name, value); },
    setIfCurrent: async (name, value, matches) => {
      if (!matches(stored.get(name))) return false;
      stored.set(name, value);
      return true;
    },
    removeItem: async name => { stored.delete(name); },
  }, sessionKey, () => new sdk.AuthRetryableFetchError('reader changed', 409), send);
  const primary = t.mock.method(storage, 'fetch');
  const modules = {
    'react-native-url-polyfill/auto': {}, 'react-native': { Platform: { OS } },
    'expo-crypto': { randomUUID }, './nativeAuth': { installNativeAuthPrimitives() {} },
    '@supabase/supabase-js': sdk, '@mintea/core': { createMinteaClient },
    './sessionStorage': { sdkSessionStorage: storage, authSessionKey: sessionKey },
  };
  const clients = {};
  new Function('require', 'exports', 'process', outputText)(name => {
    assert.ok(Object.hasOwn(modules, name), name);
    return modules[name];
  }, clients, { env: { EXPO_PUBLIC_SUPABASE_URL: url, EXPO_PUBLIC_SUPABASE_ANON_KEY: key } });
  t.after(() => clients.supabase.auth.dispose());
  await clients.supabase.auth.getSession();
  await clients.supabase.auth.stopAutoRefresh();
  return { clients, calls, primary, stored };
}

for (const switched of [false, true]) {
  test('Android refresh still checks the original session before saving, switched = ' + switched, async t => {
    const replacement = { ...session, user: { id: 'other' }, access_token: 'fixture-other' };
    const updated = { ...session, access_token: 'fixture-rotated' };
    const { clients, stored, primary, calls } = await fixture(t, 'android', values => {
      if (switched) values.set(sessionKey, JSON.stringify(replacement));
      return Response.json(updated);
    });
    stored.set(sessionKey, JSON.stringify(session));
    const result = await clients.supabase.auth.refreshSession();
    assert.equal(Boolean(result.error), switched);
    assert.equal(calls.length, 1);
    assert.equal(primary.mock.callCount(), 1);
    assert.equal(calls[0].credentials, 'omit');
    assert.equal(calls[0].path, '/auth/v1/token');
    assert.deepEqual(JSON.parse(calls[0].body), { refresh_token: session.refresh_token });
    assert.deepEqual(JSON.parse(stored.get(sessionKey)), switched ? replacement : updated);
  });
}

for (const OS of ['android', 'ios', 'web']) {
  test(OS + ' Supabase requests retain explicit credentials and the intended cookie mode', async t => {
    const { clients, calls, primary, stored } = await fixture(t, OS);
    const controller = new AbortController();
    const expected = OS === 'android' ? 'omit' : undefined;
    const token = session.access_token;
    const read = auth => auth.getUser(token);
    assert.equal((await read(clients.supabase.auth)).data.user.id, session.user.id);
    const current = async () => true;
    const login = auth => auth.signInWithPassword({ email: 'test@example.test', password: 'fictional' });
    for (const signal of [controller.signal, undefined]) {
      const result = await clients.withWebOAuthClient(null, login, undefined, signal);
      assert.equal(result.data.session.access_token, token);
      assert.equal(calls.at(-1).signal, signal);
    }
    assert.equal((await clients.withSignInEmailClient(session, current, read)).data.user.id, session.user.id);
    assert.equal(calls.at(-1).redirect, 'error');
    assert.equal(stored.size, 0);
    assert.equal(primary.mock.callCount(), 1);

    let reader = token;
    const data = clients.sessionDataClient(clients.supabase, async () => {
      if (!reader) throw new Error('reader changed');
      return reader;
    });
    assert.equal(data.auth, clients.supabase.auth);
    assert.equal((await data.from('accounts').select('id').abortSignal(controller.signal)).error, null);
    assert.equal(calls.at(-1).signal, controller.signal);
    reader = 'fixture-next';
    const body = { approved: false };
    assert.equal((await data.rpc('fixture_review', body)).error, null);
    assert.deepEqual(JSON.parse(calls.at(-1).body), body);
    assert.equal((await data.functions.invoke('fixture-read', { body })).error, null);
    reader = null;
    await assert.rejects(async () => await data.from('accounts').select('id').retry(false).throwOnError(), /reader changed/);
    assert.deepEqual(calls.map(call => call.path), [
      '/auth/v1/user', '/auth/v1/token', '/auth/v1/token', '/auth/v1/user',
      '/rest/v1/accounts', '/rest/v1/rpc/fixture_review', '/functions/v1/fixture-read',
    ]);
    assert.deepEqual(calls.map(call => call.headers.get('authorization')),
      [token, key, key, token, token, 'fixture-next', 'fixture-next'].map(value => 'Bearer ' + value));
    assert.deepEqual(calls.map(call => call.credentials), calls.map(() => expected));
    for (const call of calls) {
      assert.equal(call.headers.get('apikey'), key);
      assert.equal(call.headers.has('cookie'), false);
    }
    // An unrelated fetch must keep the caller's cookie policy.
    await fetch(url + '/unrelated', { credentials: 'include' });
    assert.equal(calls.at(-1).credentials, 'include');
  });
}
