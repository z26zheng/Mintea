import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { AuthClient } from '@supabase/supabase-js';
import ts from 'typescript';

const session = { access_token: 'fixture-access', refresh_token: 'fixture-refresh', token_type: 'bearer',
  expires_at: Math.floor(Date.now() / 1000) + 3_600, expires_in: 3_600, user: { id: 'reader' } };
const factor = 'ee716d7d-678b-4fba-a765-08afac240703';
const url = 'https://fixture.example.test';
const root = url + '/auth/v1';
const source = new URL('../apps/mintea/lib/supabase.ts', import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(source, 'utf8'), {
  fileName: source.pathname, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});

function mfaClient(send, Client = AuthClient) {
  const storage = new Proxy({}, { get: (_target, key) => {
    if (key === 'fetch') return undefined;
    assert.fail('The isolated client must not read or change shared SDK storage.');
  } });
  const modules = {
    'react-native-url-polyfill/auto': {}, 'react-native': { Platform: { OS: 'web' } }, 'expo-crypto': { randomUUID },
    '@supabase/supabase-js': { AuthClient: Client }, '@mintea/core': { createMinteaClient: () => ({}) },
    './sessionStorage': { sdkSessionStorage: storage, authSessionKey: 'fixture' }, './nativeAuth': {},
  };
  const exports = {};
  new Function('require', 'exports', 'process', 'globalThis', outputText)((name) => {
    assert.ok(Object.hasOwn(modules, name), name);
    return modules[name];
  }, exports, { env: { EXPO_PUBLIC_SUPABASE_URL: url, EXPO_PUBLIC_SUPABASE_ANON_KEY: 'fixture-public' } }, { fetch: send });
  return exports.withSignInMfaClient;
}

test('the Supabase MFA client performs only the intended challenge and verification with the starting token', async () => {
  const visits = [];
  const controller = new AbortController();
  const request = mfaClient(async (target, init) => {
    assert.equal(init.signal, controller.signal);
    assert.equal(init.redirect, 'error');
    assert.equal(init.credentials, 'omit');
    assert.equal(init.method, 'POST');
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer ' + session.access_token);
    visits.push(String(target));
    if (visits.length === 1) return Response.json({ id: 'challenge' });
    assert.deepEqual(JSON.parse(init.body), { code: '123456', challenge_id: 'challenge' });
    return Response.json({ ...session, access_token: 'fixture-updated' });
  });
  const result = await request(session, factor, controller.signal, async () => true,
    (auth) => auth.mfa.challengeAndVerify({ factorId: factor, code: '123456' }));
  assert.equal(result.error, null);
  assert.equal(result.data.access_token, 'fixture-updated');
  assert.deepEqual(visits, [root + '/factors/' + factor + '/challenge', root + '/factors/' + factor + '/verify']);
});

test('a replacement between requests prevents verification and an expired token cannot trigger a live refresh', async () => {
  for (const expired of [false, true]) {
    const visits = [];
    const request = mfaClient(async (target) => {
      visits.push(String(target));
      return Response.json({ id: 'challenge' });
    });
    const original = expired ? { ...session, expires_at: 1 } : session;
    const gate = new AbortController();
    const result = await request(original, factor, gate.signal, async () => !visits.length, async (auth) => {
      return auth.mfa.challengeAndVerify({ factorId: factor, code: '123456' });
    });
    assert.ok(result.error);
    assert.deepEqual(visits, expired ? [] : [root + '/factors/' + factor + '/challenge']);
  }
});

test('only the original factor endpoint and bearer can reach the local transport', async () => {
  let sends = 0;
  class InspectClient {
    constructor(options) { this.options = options; }
    async dispose() {}
  }
  const request = mfaClient(async () => { sends++; }, InspectClient);
  const target = root + '/factors/' + factor + '/challenge';
  for (const [path, method, token] of [
    [target, 'POST', 'replacement'], [target, 'GET', session.access_token], [target + '?extra=1', 'POST', session.access_token],
    [target.replace(factor, randomUUID()), 'POST', session.access_token], [root + '/token', 'POST', session.access_token],
    [target.replace('fixture.example.test', 'other.example.test'), 'POST', session.access_token],
  ]) {
    await assert.rejects(request(session, factor, new AbortController().signal, async () => true, (auth) =>
      auth.options.fetch(path, { method, headers: { Authorization: 'Bearer ' + token } })), /session changed/);
  }
  await assert.rejects(request(session, '../user', new AbortController().signal, async () => true, () => {}), /unavailable/);
  assert.equal(sends, 0);
});

test('settings enrollment and removal each authorize one specific request with the original reader', async () => {
  const methods = [];
  const request = mfaClient(async (target, init) => {
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer ' + session.access_token);
    assert.equal(init.credentials, 'omit');
    assert.equal(init.redirect, 'error');
    methods.push([init.method, target]);
    if (init.method === 'POST') {
      assert.deepEqual(JSON.parse(init.body), { friendly_name: 'Personal', factor_type: 'totp', issuer: 'Mintea' });
      return Response.json({ id: factor, type: 'totp', totp: { qr_code: '<svg />' } });
    }
    return Response.json({ id: factor });
  });
  const signal = new AbortController().signal;
  const enroll = { kind: 'enroll', name: 'Personal' };
  const begin = (name) => (auth) => auth.mfa.enroll({ factorType: 'totp', friendlyName: name, issuer: 'Mintea' });
  const remove = { kind: 'remove', id: factor };
  const discard = (id) => (auth) => auth.mfa.unenroll({ factorId: id });
  assert.ok((await request(session, enroll, signal, async () => true, begin('Different'))).error);
  assert.ok((await request(session, remove, signal, async () => true, discard(randomUUID()))).error);
  assert.ok((await request(session, remove, signal, async () => false, discard(factor))).error);
  assert.ok((await request(session, enroll, signal, async () => false, begin('Personal'))).error);
  assert.deepEqual(methods, []);
  assert.equal((await request(session, enroll, signal, async () => true, begin('Personal'))).data.id, factor);
  assert.equal((await request(session, remove, signal, async () => true, discard(factor))).data.id, factor);
  assert.deepEqual(methods, [['POST', root + '/factors'], ['DELETE', root + '/factors/' + factor]]);
});
