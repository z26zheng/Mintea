import assert from 'node:assert/strict';
import test from 'node:test';

import {
  normalizeSignInStatus,
  signInStatusCopy,
  revokeCurrentDeviceSession,
} from '../apps/mintea/lib/authFlow.ts';

test('normalizes only supported sign-in status values', () => {
  assert.equal(normalizeSignInStatus('signed-out'), 'signed-out');
  assert.equal(normalizeSignInStatus(['switch-account']), 'switch-account');
  assert.equal(normalizeSignInStatus('unknown'), null);
  assert.equal(normalizeSignInStatus(undefined), null);
});

test('account switching gives the user a clear next step', () => {
  assert.deepEqual(signInStatusCopy('switch-account'), {
    googleLabel: 'Choose a Google account',
    notice: 'You’re signed out. Choose another account to continue.',
    subtitle: 'Use a different Google account or enter another email.',
  });
  assert.equal(signInStatusCopy(null), null);
});

test('revocation targets the exact departing login on this device', async () => {
  let receivedOptions;
  const client = {
    auth: {
      admin: { signOut: async (...options) => {
        receivedOptions = options;
        return { error: null };
      } },
    },
  };

  await revokeCurrentDeviceSession(client, 'old-login');
  assert.deepEqual(receivedOptions, ['old-login', 'local']);
});

test('switching on an email-only device does not direct people to Google', () => {
  const copy = signInStatusCopy('switch-account', false);
  assert.match(copy.subtitle, /another Mintea email and password/);
  assert.doesNotMatch(copy.subtitle + copy.notice, /Google/);
  assert.equal(signInStatusCopy('signed-out', false).notice,
    'You’re signed out of Mintea on this device.');
});

test('a remote revocation failure cannot undo a local exit', async () => {
  let called = false;
  const client = {
    auth: {
      admin: { signOut: async () => {
        called = true;
        throw new Error('Server offline');
      } },
    },
  };

  await revokeCurrentDeviceSession(client, 'departing-login');
  assert.equal(called, true);
});
