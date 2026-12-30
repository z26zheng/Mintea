import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { createClient } from '@supabase/supabase-js';

const core = new URL('../packages/core/src/', import.meta.url);
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  if (context.parentURL?.startsWith(core.href) && specifier.startsWith('.') && !specifier.endsWith('.mjs') && !specifier.endsWith('.ts')) {
    return nextResolve(specifier + '.ts', context);
  }
  return nextResolve(specifier, context);
} });
const { attachInstitutions, fetchPlaidItems } = await import(new URL('db/accounts.ts', core));
hooks.deregister();

const legacyReader = '/rest/v1/rpc/get_visible_bank_connections';
const environmentReader = legacyReader + '_with_environment';
const historyReader = legacyReader + '_with_history';
const connection = { id: 'item', owner_user_id: 'owner', household_id: 'home', status: 'good' };
const account = { plaid_item_id: 'item' };
const includeEnvironment = { includeEnvironment: true };

function fixture(respond) {
  const calls = [];
  const client = createClient('http://localhost.invalid', 'fixture', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (input) => {
      const url = new URL(input);
      calls.push(url.pathname);
      return respond(url);
    } },
  });
  return { client, calls };
}

test('duplicate reads use verified Item environments without changing the normal connection reader', async () => {
  const { client, calls } = fixture((url) => {
    if (url.searchParams.has('id')) return Response.json([]);
    if (url.pathname === environmentReader) return Response.json([{ ...connection, plaid_environment: 'sandbox' }]);
    assert.equal(url.pathname, legacyReader);
    return Response.json([connection]);
  });
  const current = await fetchPlaidItems(client, undefined, includeEnvironment);
  assert.deepEqual(calls, [environmentReader, environmentReader]);
  assert.equal(attachInstitutions([account], current)[0].institution.environment, 'sandbox');
  calls.length = 0;
  const legacy = await fetchPlaidItems(client);
  assert.deepEqual(calls, [legacyReader, legacyReader]);
  assert.equal(attachInstitutions([account], legacy)[0].institution.environment, null);
});

test('older APIs can still list banks but cannot supply an assumed environment', async () => {
  const { client, calls } = fixture((url) => {
    if (url.pathname === environmentReader) {
      return Response.json({ code: 'PGRST202', message: 'Function not found' }, { status: 404 });
    }
    return Response.json(url.searchParams.has('id') ? [] : [connection]);
  });
  const data = await fetchPlaidItems(client, undefined, includeEnvironment);
  assert.deepEqual(calls, [environmentReader, legacyReader, legacyReader]);
  assert.deepEqual(data, [connection]);
  assert.equal(attachInstitutions([account], data)[0].institution.environment, null);
});

test('initial import reads history explicitly and leaves it unknown when the reader is unavailable', async () => {
  const withHistory = { ...connection, initial_history_complete: false };
  const current = fixture((url) => {
    assert.equal(url.pathname, historyReader);
    return Response.json(url.searchParams.has('id') ? [] : [withHistory]);
  });
  const options = { includeInitialHistory: true };
  assert.deepEqual(await fetchPlaidItems(current.client, undefined, options), [withHistory]);
  const older = fixture((url) => url.pathname === historyReader
    ? Response.json({ code: 'PGRST202', message: 'Function not found' }, { status: 404 })
    : Response.json(url.searchParams.has('id') ? [] : [{ ...connection, last_synced_at: '2026-12-20' }]));
  const [saved] = await fetchPlaidItems(older.client, undefined, options);
  assert.equal(saved.initial_history_complete, undefined);
  assert.deepEqual(older.calls, [historyReader, legacyReader, legacyReader]);
});

test('permission failures and partial lists never retry with the older connection projection', async () => {
  for (const partial of [false, true]) {
    const code = partial ? 'PGRST202' : '42501';
    const { client, calls } = fixture((url) => {
      assert.equal(url.pathname, environmentReader);
      if (partial && !url.searchParams.has('id')) {
        return Response.json([{ ...connection, plaid_environment: 'sandbox' }]);
      }
      return Response.json({ code, message: 'Could not read connections' }, { status: partial ? 404 : 403 });
    });
    await assert.rejects(fetchPlaidItems(client, undefined, includeEnvironment), { code });
    assert.deepEqual(calls, partial ? [environmentReader, environmentReader] : [environmentReader]);
  }
});
