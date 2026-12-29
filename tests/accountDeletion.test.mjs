import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

import * as accountDeletion from '../supabase/functions/_shared/accountDeletion.ts';
import * as http from '../supabase/functions/_shared/http.ts';

const { isAlreadyDisconnected, isDeletionRevision, runAccountDeletion } = accountDeletion;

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

test('device recovery uses the authenticated reader and cannot be combined with deletion consent', async () => {
  const filename = new URL('../supabase/functions/delete-account/index.ts', import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  });
  const calls = [];
  const preview = { reviewRevision: 'a'.repeat(64), inProgress: false };
  const recovery = { preview, canResumeDevicePlanSaving: true };
  const modules = {
    '../_shared/accountDeletion.ts': accountDeletion,
    '../_shared/http.ts': http,
    '../_shared/plaid.ts': {},
    '../_shared/plaidEnvironment.ts': {},
    '../_shared/receiptStorage.ts': {},
    '../_shared/supabase.ts': {
      requireUser: async (req) => {
        const reader = req.headers.get('Authorization');
        if (reader !== 'Bearer fixture-reader') throw new http.HttpError(401, 'Invalid session');
        return { userId: 'reader', admin: {
          rpc: async (name, args) => {
            calls.push([name, args]);
            return { data: recovery, error: null };
          },
        } };
      },
    },
  };
  let handle;
  new Function('exports', 'require', 'Deno', outputText)({}, (name) => modules[name], {
    serve: (handler) => { handle = handler; },
  });
  const send = (body, token) => handle(new Request('http://localhost/delete-account', {
    method: 'POST', body: JSON.stringify(body), headers: token ? { Authorization: token } : {},
  }));
  assert.equal((await send({ recoverDevicePlanSaving: true })).status, 401);
  for (const conflicting of [{ confirm: true }, { preview: true }]) {
    assert.equal((await send({ recoverDevicePlanSaving: true, ...conflicting }, 'Bearer fixture-reader')).status, 400);
  }
  assert.deepEqual(calls, []);
  const recovered = await send({ recoverDevicePlanSaving: true, userId: 'other-reader' }, 'Bearer fixture-reader');
  assert.equal(recovered.status, 200);
  assert.deepEqual(await recovered.json(), recovery);
  assert.deepEqual(calls, [['recover_native_account_deletion', { p_user_id: 'reader' }]]);
});
