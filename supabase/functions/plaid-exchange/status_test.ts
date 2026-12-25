import assert from 'node:assert/strict';
import { createClient } from 'npm:@supabase/supabase-js@2.120.1';
import { HttpError } from '../_shared/http.ts';
import { isExchangeStatusRequest, readExchangeStatus } from './status.ts';

const userId = 'cb942cb0-cc40-4623-b99a-499d9d472bec';
const householdId = '9ffef487-56f4-448f-b40e-4a7c35ea1d45';
const now = Date.parse('2026-12-25T05:00:00Z');

function fixture({ pending = 0, uncertain = 0, absentScope = '', missingCount = false, deniedRead = false } = {}) {
  const tables: string[] = [];
  const admin = createClient('https://synthetic.example.test', 'synthetic-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (input, init) => {
      assert.equal(init?.method, 'HEAD');
      assert.equal(new Headers(init?.headers).get('prefer'), 'count=exact');
      const url = new URL(String(input));
      const table = url.pathname.split('/').at(-1)!;
      tables.push(table);
      const query = url.searchParams;
      let count = table === absentScope ? 0 : 1;
      switch (table) {
        case 'plaid_exchange_requests': {
          assert.equal(query.get('select'), 'lease_expires_at');
          assert.equal(query.get('owner_user_id'), `eq.${userId}`);
          assert.equal(query.get('household_id'), `eq.${householdId}`);
          assert.equal(query.get('environment'), 'eq.sandbox');
          assert.equal(query.get('local_item_id'), 'is.null');
          if (query.has('or')) {
            assert.equal(query.get('closed_at'), 'is.null');
            assert.equal(query.get('or'), '(provider_access_token.not.is.null,lease_expires_at.gt.2026-12-25T05:00:00.000Z)');
            count = pending;
          } else {
            assert.equal(query.get('provider_item_id'), 'is.null');
            assert.equal(query.get('lease_expires_at'), 'gte.2026-12-24T05:00:00.000Z');
            count = uncertain;
          }
          if (deniedRead) return Promise.resolve(new Response(null, { status: 403 }));
          if (missingCount) return Promise.resolve(new Response(null));
          break;
        }
        case 'profiles': {
          assert.equal(query.get('id'), `eq.${userId}`);
          assert.equal(query.get('household_id'), `eq.${householdId}`);
          break;
        }
        case 'household_members': {
          assert.equal(query.get('user_id'), `eq.${userId}`);
          assert.equal(query.get('household_id'), `eq.${householdId}`);
          break;
        }
        case 'households': {
          assert.equal(query.get('id'), `eq.${householdId}`);
          assert.equal(query.get('plaid_environment'), 'eq.sandbox');
          break;
        }
        default: throw new Error('Unexpected status query');
      }
      return Promise.resolve(new Response(null, { headers: { 'Content-Range': `*/${count}` } }));
    } },
  });
  return { caller: { admin, userId, householdId }, tables };
}

Deno.test('exchange status accepts only the exact status action and leaves legacy exchange requests in place', () => {
  assert.equal(isExchangeStatusRequest({ action: 'status' }), true);
  assert.equal(isExchangeStatusRequest({ publicToken: 'synthetic', phoneNumber: '+15550100000' }), false);
  assert.equal(isExchangeStatusRequest(null), false);
  for (const input of [{ action: 'resume' }, { action: null }, { action: 'status', publicToken: 'synthetic' },
    { action: 'status', householdId }, { action: 'status', environment: 'production' }]) {
    assert.throws(() => isExchangeStatusRequest(input), (error) => error instanceof HttpError && error.status === 400);
  }
});

Deno.test('exchange status uses only read-only counts and returns one scoped outcome', async () => {
  for (const { pending, uncertain, status } of [
    { pending: 1, uncertain: 2, status: 'pending' },
    { pending: 1, uncertain: 0, status: 'pending' },
    { pending: 0, uncertain: 1, status: 'uncertain' },
    { pending: 0, uncertain: 0, status: 'none' },
  ]) {
    const { caller, tables } = fixture({ pending, uncertain });
    assert.equal(await readExchangeStatus(caller, 'sandbox', now), status);
    assert.deepEqual(tables.slice(0, 2), ['plaid_exchange_requests', 'plaid_exchange_requests']);
    assert.deepEqual(tables.slice(2).sort(), ['household_members', 'households', 'profiles']);
  }
});

Deno.test('exchange status fails closed when a read is unsupported or access changes', async () => {
  for (const options of [{ missingCount: true }, { deniedRead: true }]) {
    const { caller } = fixture(options);
    await assert.rejects(readExchangeStatus(caller, 'sandbox', now), (error) => error instanceof HttpError && error.status === 503);
  }
  for (const absentScope of ['profiles', 'household_members', 'households']) {
    const { caller } = fixture({ pending: 1, absentScope });
    await assert.rejects(readExchangeStatus(caller, 'sandbox', now), (error) => error instanceof HttpError && error.status === 403);
  }
});
