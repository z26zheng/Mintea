import assert from 'node:assert/strict';
import { connectBalance } from './action.ts';
import { PlaidApiError } from '../_shared/plaid.ts';

const scope = {
  p_user_id: crypto.randomUUID(),
  p_household_id: crypto.randomUUID(),
  p_session_id: crypto.randomUUID(),
  p_aal: 'aal2',
};
const itemId = crypto.randomUUID();
const requestId = crypto.randomUUID();
const leaseId = crypto.randomUUID();
const expectedResetsAt = '2027-01-01T00:00:00.000Z';
const refresh = { householdId: scope.p_household_id, action: 'refresh', itemId, requestId, confirmed: true, expectedResetsAt };
const request = (body: unknown) => new Request('http://localhost', { method: 'POST', body: JSON.stringify(body) });
const grant = {
  status: 'dispatch', resets_at: expectedResetsAt, lease_id: leaseId,
  access_token: 'fixture-provider-secret', dispatch_window_ms: 20_000,
};

Deno.test('status is read-only and does not expose an internal field', async () => {
  const calls: string[] = [];
  const result = await connectBalance(request({ action: 'status', itemId, householdId: scope.p_household_id }), {
    scope,
    rpc: (name, args) => {
      calls.push(name);
      assert.deepEqual(args, { ...scope, p_item_id: itemId, p_request_id: null });
      return Promise.resolve({ ...grant, status: 'available', account: 'fixture-account' });
    },
    load: () => { throw new Error('Status must never contact the bank'); },
  });
  assert.deepEqual(calls, ['read_connect_balance']);
  assert.equal(result.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(await result.json(), { status: 'available', resetsAt: expectedResetsAt, retryAt: null, observedAt: null });
});

Deno.test('explicit single-bank confirmation and the canonical UTC boundary are required', async () => {
  const worker = {
    scope, rpc: () => { throw new Error('No RPC expected'); }, load: () => { throw new Error('No provider expected'); },
  };
  for (const body of [
    { ...refresh, householdId: crypto.randomUUID() },
    { ...refresh, householdId: undefined },
    { ...refresh, itemId: [itemId] },
    { ...refresh, confirmed: 'true' },
    { ...refresh, expectedResetsAt: '2027-01-02T00:00:00.000Z' },
    { ...refresh, expectedResetsAt: '2027-01-01T00:00:00+00:00' },
    { ...refresh, requestId: null },
  ]) {
    await assert.rejects(connectBalance(request(body), worker), /Choose one connected bank|Confirm one current balance request/);
  }
});

Deno.test('a lost commit reply reuses the observation without redispatch and replay uses the receipt', async () => {
  const calls: string[] = [];
  const settlements: Record<string, unknown>[] = [];
  let providerCalls = 0;
  const completed = { status: 'completed', resets_at: expectedResetsAt, observed_at: '2026-12-20T10:00:00+00:00' };
  const result = await connectBalance(request(refresh), {
    scope,
    rpc: (name, args) => {
      calls.push(name);
      if (name === 'begin_connect_balance') {
        assert.equal(args.p_expected_resets_at, expectedResetsAt);
        return Promise.resolve(grant);
      }
      settlements.push(args);
      if (settlements.length === 1) return Promise.reject(new Error('Lost reply'));
      return Promise.resolve(completed);
    },
    load: (token, deadline) => {
      providerCalls++;
      assert.equal(token, grant.access_token);
      assert.ok(deadline > performance.now());
      return Promise.resolve({ accounts: [{ account_id: 'fixture-account', balances: {
        current: 113.49, available: 53.99, limit: -50, iso_currency_code: 'USD',
      } }] });
    },
  });
  assert.equal(providerCalls, 1);
  assert.deepEqual(calls, ['begin_connect_balance', 'finish_connect_balance', 'finish_connect_balance']);
  assert.deepEqual(settlements[0], settlements[1]);
  assert.deepEqual(settlements[0].p_accounts, [{
    plaid_account_id: 'fixture-account', currency: 'USD', current_cents: 11349, available_cents: 5399, limit_cents: null,
  }]);
  const body = { status: 'completed', resetsAt: expectedResetsAt, retryAt: null, observedAt: '2026-12-20T10:00:00.000Z' };
  assert.deepEqual(await result.json(), body);
  const replay = await connectBalance(request(refresh), {
    scope,
    rpc: (name) => { assert.equal(name, 'begin_connect_balance'); return Promise.resolve(completed); },
    load: () => { throw new Error('Replay must never contact the bank'); },
  });
  assert.deepEqual(await replay.json(), body);
});

Deno.test('a closed dispatch window and a period change stay local', async () => {
  const begin = ['dispatch', 'period_changed'];
  for (const status of begin) {
    let calls = 0;
    const result = await connectBalance(request(refresh), {
      scope,
      rpc: (name, args) => {
        calls++;
        if (name === 'begin_connect_balance') return Promise.resolve({ ...grant, status, dispatch_window_ms: 0 });
        assert.equal(args.p_outcome, 'failed');
        assert.equal(args.p_accounts, null);
        return Promise.resolve({ status: 'failed', resets_at: expectedResetsAt });
      },
      load: () => { throw new Error('An expired window must never be used'); },
    });
    assert.equal(calls, status === 'dispatch' ? 2 : 1);
    assert.equal((await result.json()).status, status === 'dispatch' ? 'failed' : 'period_changed');
  }
});

Deno.test('provider rejection and ambiguous results do not retry the bank', async () => {
  for (const [failure, outcome] of [
    [new PlaidApiError(400, { error_code: 'ITEM_LOGIN_REQUIRED' }), 'failed'],
    [new Error('Lost provider response'), 'unconfirmed'],
  ] as const) {
    let providerCalls = 0;
    const result = await connectBalance(request(refresh), {
      scope,
      rpc: (name, args) => {
        if (name === 'begin_connect_balance') return Promise.resolve(grant);
        assert.equal(args.p_outcome, outcome);
        assert.equal(args.p_accounts, null);
        return Promise.resolve({ status: outcome, resets_at: expectedResetsAt });
      },
      load: () => { providerCalls++; return Promise.reject(failure); },
    });
    assert.equal(providerCalls, 1);
    assert.equal((await result.json()).status, outcome);
  }
});
