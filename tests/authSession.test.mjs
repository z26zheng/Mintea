import assert from 'node:assert/strict';
import test from 'node:test';

import { createAuthCommandQueue, createAuthSessionBoundary, forgetLocalSession, recoverySessionId } from '../apps/mintea/lib/authSession.ts';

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

test('offline sign-out forgets the old credential and PKCE verifier without removing another session', async () => {
  const key = 'sb-project-auth-token';
  const data = new Map([[key, JSON.stringify(session('first', 'first-token'))], [`${key}-code-verifier`, 'verifier']]);
  const storage = {
    getItem: async (item) => data.get(item) ?? null,
    removeItem: async (item) => { data.delete(item); },
  };
  assert.equal(await forgetLocalSession(storage, key, 'obsolete-token'), false);
  assert.equal(data.size, 2);
  assert.equal(await forgetLocalSession(storage, key, 'first-token'), true);
  assert.equal(data.size, 0);
  data.set(`${key}-code-verifier`, 'orphaned-verifier');
  assert.equal(await forgetLocalSession(storage, key, undefined), true);
  assert.equal(data.size, 0);
});

test('sign-out waits behind a running exchange and a rejected command does not stall the queue', async () => {
  const run = createAuthCommandQueue();
  const exchange = Promise.withResolvers();
  const calls = [];
  const first = assert.rejects(run(async () => {
    calls.push('exchange');
    await exchange.promise;
    throw new Error('expired return');
  }), /expired return/);
  const second = run(async () => { calls.push('sign-out'); });
  await Promise.resolve();
  assert.deepEqual(calls, ['exchange']);
  exchange.resolve();
  await Promise.all([first, second]);
  assert.deepEqual(calls, ['exchange', 'sign-out']);
});
