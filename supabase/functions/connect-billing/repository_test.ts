import assert from 'node:assert/strict';
import type { SupabaseClient } from '../_shared/supabase.ts';
import { billingDatabase, unavailable } from './repository.ts';

const scope = { code: '42501', message: 'Could not verify the billing scope' };
function fixture(failures: number, error = scope) {
  const calls: Array<{ name: string; args: unknown; signal: AbortSignal }> = [];
  const client = {
    rpc(name: string, args: unknown) {
      return {
        abortSignal(signal: AbortSignal) {
          calls.push({ name, args, signal });
          const response = calls.length <= failures ? { error, data: null } : { error: null, data: true };
          return Object.assign(Promise.resolve(response), { maybeSingle: () => Promise.resolve(response) });
        },
      };
    },
  } as unknown as SupabaseClient;
  return { db: billingDatabase(client), calls };
}

Deno.test('contended plan reads rerun the same scope and share a single time budget', async () => {
  for (const name of ['read_connect_billing', 'read_connect_billing_owner', 'read_connect_pending_checkout',
    'read_connect_balance_quota', 'connect_sales_funded'] as const) {
    const { db, calls } = fixture(1);
    const args = { p_session_id: 'same-session' };
    const read = name === 'connect_sales_funded' ? db.check(name, args) : db.one(name, args);
    assert.equal(await read, true);
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[0], { name, args, signal: calls[1].signal });
    assert.equal(calls[0].signal, calls[1].signal);
  }
});

Deno.test('a failed membership check stays closed after two retries, other errors fail immediately', async () => {
  for (const [error, expected] of [[scope, 3], [{ ...scope, message: 'permission denied' }, 1],
    [{ ...scope, code: 'P0001' }, 1]] as const) {
    const { db, calls } = fixture(4, error);
    await assert.rejects(db.one('read_connect_billing', {}), unavailable());
    assert.equal(calls.length, expected);
  }
});

Deno.test('billing changes never retry, including an apparent scope conflict', async () => {
  for (const name of ['begin_connect_checkout', 'begin_connect_restore', 'apply_verified_connect_event',
    'reserve_connect_billing_request', 'record_connect_stripe_session'] as const) {
    const { db, calls } = fixture(1);
    const operation = name === 'begin_connect_checkout' || name === 'begin_connect_restore'
      ? db.one(name, {}) : db.check(name, {});
    await assert.rejects(operation, unavailable());
    assert.equal(calls.length, 1);
  }
});
