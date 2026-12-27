import assert from 'node:assert/strict';
import test from 'node:test';
import { sessionAccess, transitionAssurance, transitionCredential } from '../apps/mintea/lib/assuranceState.ts';

const ready = { userId: 'reader', token: 'prior', status: 'ready' };
const session = { user: { id: 'reader' }, access_token: 'new' };
const checking = { mfaStatus: 'checking', retainingSession: false, queryViewer: null };

test('credential scope follows the confirmed credential across copied session objects', () => {
  const initial = transitionCredential({ session: null, credentialScope: null }, 'INITIAL_SESSION', session);
  const clone = { ...session, user: { ...session.user } };
  const confirmed = transitionCredential(initial, 'SIGNED_IN', clone);
  assert.equal(confirmed.session, clone);
  assert.equal(confirmed.credentialScope, initial.credentialScope);
  assert.notEqual(transitionCredential(initial, 'TOKEN_REFRESHED', { ...session, access_token: 'rotated' }).credentialScope,
    initial.credentialScope);
  assert.notEqual(transitionCredential(initial, 'SIGNED_IN', { ...session, user: { id: 'other' } }).credentialScope,
    initial.credentialScope);
  assert.notEqual(transitionCredential(initial, 'PASSWORD_RECOVERY', clone).credentialScope, initial.credentialScope);
  const signedOut = transitionCredential(initial, 'SIGNED_OUT', null);
  assert.equal(signedOut.credentialScope, null);
  assert.notEqual(transitionCredential(signedOut, 'SIGNED_IN', clone).credentialScope, initial.credentialScope);
});

test('a routine refresh retains this reader’s cache but does not expose content before verification', () => {
  const pending = transitionAssurance(ready, 'TOKEN_REFRESHED', session);
  assert.deepEqual(sessionAccess(session, pending, false), {
    mfaStatus: 'checking', retainingSession: true, queryViewer: ready.userId,
  });
  assert.equal(transitionAssurance(pending, 'SIGNED_IN', session), pending);
  const next = { ...session, access_token: 'another' };
  assert.equal(transitionAssurance(pending, 'TOKEN_REFRESHED', next).status, 'refreshing');
  assert.deepEqual(sessionAccess(session, { ...pending, status: 'ready' }, false), {
    mfaStatus: 'ready', retainingSession: false, queryViewer: ready.userId,
  });
  for (const status of ['required', 'unavailable']) {
    assert.deepEqual(sessionAccess(session, { ...pending, status }, false),
      { mfaStatus: status, retainingSession: false, queryViewer: null });
    assert.equal(transitionAssurance({ ...ready, status }, 'TOKEN_REFRESHED', session), null);
  }
});

test('a fresh login, stale check, different reader and password recovery never inherit financial state', () => {
  const other = { ...session, user: { id: 'other' } };
  const pending = transitionAssurance(ready, 'TOKEN_REFRESHED', session);
  assert.deepEqual(sessionAccess(session, ready, false), checking);
  assert.deepEqual(sessionAccess(other, pending, false), checking);
  assert.deepEqual(sessionAccess(session, pending, true), checking);
  assert.equal(sessionAccess(session, { ...pending, status: 'ready' }, true).queryViewer, null);
  assert.equal(transitionAssurance(ready, 'TOKEN_REFRESHED', other), null);
  assert.equal(transitionAssurance(null, 'TOKEN_REFRESHED', session), null);
  for (const event of ['SIGNED_IN', 'INITIAL_SESSION', 'PASSWORD_RECOVERY', 'SIGNED_OUT']) {
    assert.equal(transitionAssurance(ready, event, session), null);
  }
  assert.deepEqual(sessionAccess(null, ready, false), { ...checking, mfaStatus: 'signed-out' });
});
