import assert from 'node:assert/strict';
import { createClient } from 'npm:@supabase/supabase-js@2.120.1';
import { HttpError } from '../_shared/http.ts';
import { isExchangeStatusRequest, readExchangeStatus } from './status.ts';

const userId = 'cb942cb0-cc40-4623-b99a-499d9d472bec';
const householdId = '9ffef487-56f4-448f-b40e-4a7c35ea1d45';
const sessionId = '91d8662a-9f80-4dca-b7a3-372235aa2d2d';

function fixture(reply: unknown, status = 200) {
  const requests: string[] = [];
  const admin = createClient('https://synthetic.example.test', 'synthetic-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (input, init) => {
      const url = new URL(String(input));
      requests.push(url.pathname);
      assert.equal(init?.method, 'POST');
      assert.equal(url.search, '');
      assert.deepEqual(JSON.parse(String(init?.body)), {
        p_owner_id: userId,
        p_household_id: householdId,
        p_environment: 'sandbox',
        p_session_id: sessionId,
        p_aal: 'aal2',
      });
      return Promise.resolve(Response.json(reply, { status }));
    } },
  });
  return { read: () => readExchangeStatus({ admin, userId, householdId }, 'sandbox', sessionId, 'aal2'), requests };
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

Deno.test('exchange status uses a single scoped snapshot RPC', async () => {
  for (const outcome of ['pending', 'uncertain', 'none']) {
    const { read, requests } = fixture(outcome);
    assert.equal(await read(), outcome);
    assert.deepEqual(requests, ['/rest/v1/rpc/read_plaid_exchange_status']);
  }
});

Deno.test('exchange status fails closed when the scoped snapshot is unavailable or access changes', async () => {
  for (const reply of [null, 'unknown', { status: 'none' }, ['none']]) {
    await assert.rejects(fixture(reply).read(), (error) => error instanceof HttpError && error.status === 503);
  }
  await assert.rejects(fixture({ code: 'PGRST202' }, 404).read(), (error) => error instanceof HttpError && error.status === 503);
  await assert.rejects(fixture({ code: '42501', message: 'private SQL details' }, 403).read(),
    (error) => error instanceof HttpError && error.status === 403 && !error.message.includes('private SQL details'));
});
