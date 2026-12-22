import assert from 'node:assert/strict';
import test from 'node:test';

import { authenticatorErrorMessage, isAuthenticatorCode, readMfaStatus } from '../packages/core/src/domain/mfa.ts';
import { financialSessionAllowed } from '../supabase/functions/_shared/mfaAssurance.ts';

test('the MFA auth guard accepts ordinary sessions, challenges protected ones, and fails closed', async () => {
  const check = (currentLevel, nextLevel) =>
    readMfaStatus(async () => ({ data: { currentLevel, nextLevel }, error: null }));

  assert.equal(await check('aal1', 'aal1'), 'ready');
  assert.equal(await check('aal1', 'aal2'), 'required');
  assert.equal(await check('aal2', 'aal2'), 'ready');
  assert.equal(await check(null, 'aal2'), 'unavailable');
  assert.equal(await check('unknown', 'unknown'), 'unavailable');
  assert.equal(await readMfaStatus(async () => { throw new Error('Network error'); }), 'unavailable');
});

test('authenticator entry validates format and presents a retry message for expired challenges', () => {
  assert.equal(isAuthenticatorCode('123456'), true);
  assert.equal(isAuthenticatorCode('12345'), false);
  assert.equal(isAuthenticatorCode('12a456'), false);
  assert.match(authenticatorErrorMessage('mfa_challenge_expired'), /fresh code/);
});

test('Edge requires matching verified identity and an affirmative database decision', async () => {
  const userId = 'fixture-user';
  const claims = async () => ({
    data: { claims: { sub: userId, aal: 'aal2', session_id: 'fixture-session' } },
    error: null,
  });

  assert.equal(await financialSessionAllowed(userId, claims, async (sessionId, assurance) => {
    assert.equal(sessionId, 'fixture-session');
    assert.equal(assurance, 'aal2');
    return { data: true, error: null };
  }), true);

  assert.equal(await financialSessionAllowed(userId, claims, async () => ({ data: false, error: null })), false);
  assert.equal(await financialSessionAllowed(userId, claims, async () => ({ data: null, error: 'Unavailable' })), false);
  assert.equal(await financialSessionAllowed(userId, async () => ({ data: null, error: 'JWT rejected' }), assert.fail), false);
  assert.equal(await financialSessionAllowed('other-user', claims, assert.fail), false);
});
