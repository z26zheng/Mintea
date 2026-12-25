import assert from 'node:assert/strict';
import test from 'node:test';

import {
  isAlreadyDisconnected,
  isDeletionRevision,
  runAccountDeletion,
} from '../supabase/functions/_shared/accountDeletion.ts';

test('deletion confirmation needs the complete revision returned by the review', () => {
  const revision = '0123456789abcdef'.repeat(4);
  assert.equal(isDeletionRevision(revision), true);
  for (const invalid of [null, undefined, true, 42, [revision], {}, revision.toUpperCase(), revision.slice(1),
    revision + '\n', revision.slice(1) + '\n', 'x'.repeat(64)]) assert.equal(isDeletionRevision(invalid), false);
});

test('a blocked deletion stops at preparation and leaves the identity and bank untouched', async () => {
  for (const blockedReason of ['scope-changed', 'shared-owned-history', 'savings-pending', 'credit-session', 'bank-review', 'household-review']) {
    const calls = [];
    const result = await runAccountDeletion({
      prepare: async () => ({ blockedReason }),
      disconnect: async () => calls.push('disconnect'),
      finishDatabase: async () => calls.push('database'),
      deleteIdentity: async () => calls.push('identity'),
    });
    assert.deepEqual(result, { blockedReason });
    assert.deepEqual(calls, []);
  }
});

test('provider failure stops deletion before the database or identity cleanup', async () => {
  const calls = [];
  await assert.rejects(runAccountDeletion({
    prepare: async () => ({ blockedReason: null, itemIds: ['a', 'b'] }),
    disconnect: async (id) => {
      calls.push(id);
      if (id === 'b') throw new Error('Provider did not confirm disconnection');
    },
    finishDatabase: async () => calls.push('database'),
    deleteIdentity: async () => calls.push('identity'),
  }), /Provider did not confirm/);
  assert.deepEqual(calls, ['a', 'b']);
});

test('retrying after database cleanup only removes the remaining identity', async () => {
  const calls = [];
  const result = await runAccountDeletion({
    prepare: async () => ({ blockedReason: null, itemIds: [] }),
    disconnect: async () => calls.push('disconnect'),
    finishDatabase: async () => {
      calls.push('database');
      return { outcome: 'left-household', connectionsRemoved: 2 };
    },
    deleteIdentity: async () => calls.push('identity'),
  });
  assert.deepEqual(calls, ['database', 'identity']);
  assert.deepEqual(result, { deleted: true, outcome: 'left-household', connectionsRemoved: 2 });
});

test('only ITEM_NOT_FOUND verifies an already disconnected provider item', () => {
  assert.equal(isAlreadyDisconnected('ITEM_NOT_FOUND'), true);
  for (const code of [
    'INVALID_ACCESS_TOKEN', 'ITEM_LOGIN_REQUIRED', 'INSTITUTION_DOWN',
    'RATE_LIMIT_EXCEEDED', 'INTERNAL_SERVER_ERROR', 'INVALID_API_KEYS', '', null,
  ]) {
    assert.equal(isAlreadyDisconnected(code), false);
  }
});
