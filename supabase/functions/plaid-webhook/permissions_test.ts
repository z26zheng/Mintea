import assert from 'node:assert/strict';
import { createClient } from 'npm:@supabase/supabase-js@2.120.1';
import { validPlaidExpiry } from '../_shared/plaidConsent.ts';
import { reconcilePlaidPermissions } from '../_shared/plaidPermissions.ts';

const connection = { id: 'fixture-item', householdId: 'fictional-household', providerId: 'provider-item',
  plaidEnvironment: 'sandbox' as const };
const grantEnd = '2099-02-01T00:00:00Z';
const healthy = { item_id: connection.providerId, error: null, consent_expiration_time: grantEnd };
const notice = { code: 'CONSENT_UPDATED' } as const;

async function exercise({
  metadata = healthy, snapshot = metadata, accounts = [{ account_id: 'shared' }],
  reason = notice, status = 200, prior = null, paid = true, failFinish = false, revokedRace, cutoverHeld = false,
}: {
  metadata?: unknown; snapshot?: unknown; accounts?: unknown;
  reason?: Parameters<typeof reconcilePlaidPermissions>[2]; status?: number;
  prior?: string | null; paid?: boolean; failFinish?: boolean;
  revokedRace?: 'still-revoked' | 'repaired' | 'uncertain' | 'missing'; cutoverHeld?: boolean;
} = {}) {
  const originalFetch = globalThis.fetch;
  const originalEnv = Deno.env.get;
  const reviewId = crypto.randomUUID();
  const calls: string[] = [];
  const commits: Record<string, unknown>[] = [];
  const client = createClient('https://example.test', 'synthetic-key', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch(input, init) {
      const url = new URL(String(input));
      const path = url.pathname.split('/').at(-1)!;
      const args = JSON.parse(String(init?.body));
      if (path === 'plaid_items') {
        assert.ok(revokedRace);
        assert.equal(init?.method, 'PATCH');
        assert.deepEqual(args, { status: 'revoked' });
        assert.deepEqual(Object.fromEntries(url.searchParams), {
          id: 'eq.' + connection.id, household_id: 'eq.' + connection.householdId,
          plaid_item_id: 'eq.' + connection.providerId, plaid_environment: 'eq.' + connection.plaidEnvironment,
          status: 'eq.revoked', disconnect_requested_at: 'is.null', select: 'id',
        });
        calls.push(path);
        if (revokedRace === 'uncertain') return Promise.resolve(Response.json({ message: 'unavailable' }, { status: 500 }));
        return Promise.resolve(Response.json(revokedRace === 'still-revoked' ? [{ id: connection.id }] : []));
      }
      assert.equal(args.p_item_id, connection.id);
      assert.equal(args.p_household_id, connection.householdId);
      calls.push(path);
      if (path === 'begin_plaid_permission_review') {
        assert.equal(args.p_provider_item_id, connection.providerId);
        assert.equal(args.p_environment, connection.plaidEnvironment);
        assert.equal(args.p_reason, reason.code);
        if (cutoverHeld) return Promise.resolve(Response.json({ held: true }));
        if (revokedRace && (calls.length === 1 || revokedRace === 'missing')) return Promise.resolve(Response.json(null));
        return Promise.resolve(Response.json({ review_id: reviewId, access_token: 'fixture-secret', consent_expires_at: prior }));
      }
      if (path === 'read_plaid_permission_dispatch') {
        assert.equal(args.p_kind, 'review');
        assert.equal(args.p_claim_id, reviewId);
        return Promise.resolve(Response.json({ budget_ms: paid ? null : 0, revision: reviewId, account_ids: null }));
      }
      assert.equal(path, 'finish_plaid_permission_review');
      assert.equal(args.p_review_id, reviewId);
      commits.push(args);
      return Promise.resolve(Response.json(failFinish ? 'changed' : args.p_outcome === 'verified' ? 'active' : args.p_outcome));
    } },
  });
  try {
    Deno.env.get = () => 'fictional';
    globalThis.fetch = (input, init) => {
      const url = new URL(String(input));
      assert.equal(url.origin, 'https://sandbox.plaid.com');
      assert.equal(JSON.parse(String(init?.body)).access_token, 'fixture-secret');
      calls.push(url.pathname);
      if (url.pathname === '/item/get') {
        return Promise.resolve(Response.json(status === 200 ? { item: metadata } : metadata, { status }));
      }
      assert.equal(url.pathname, '/accounts/get');
      return Promise.resolve(Response.json({ item: snapshot, accounts }));
    };
    const outcome = await reconcilePlaidPermissions(client, connection, reason).catch(error => {
      if (error instanceof assert.AssertionError) throw error;
      return 'retry';
    });
    return { outcome, calls, commits };
  } finally {
    globalThis.fetch = originalFetch;
    Deno.env.get = originalEnv;
  }
}

Deno.test('a permission notice fences only a still-revoked Item and retries review if repair already won', async () => {
  const start = 'begin_plaid_permission_review';
  for (const reason of [notice, { code: 'USER_ACCOUNT_REVOKED', accountId: 'one' } as const]) {
    const held = await exercise({ reason, revokedRace: 'still-revoked' });
    assert.deepEqual(held.calls, [start, 'plaid_items']);
    assert.equal(held.outcome, 'superseded');
    const repaired = await exercise({ reason, revokedRace: 'repaired' });
    assert.equal(repaired.outcome, 'active');
    assert.deepEqual(repaired.calls, [start, 'plaid_items', start, '/item/get', 'read_plaid_permission_dispatch',
      '/accounts/get', 'finish_plaid_permission_review']);
    for (const revokedRace of ['uncertain', 'missing'] as const) {
      const retry = await exercise({ reason, revokedRace });
      assert.equal(retry.outcome, 'retry');
      assert.deepEqual(retry.calls, revokedRace === 'missing' ? [start, 'plaid_items', start] : [start, 'plaid_items']);
    }
  }
  const ignored = await exercise({ reason: { code: 'LOGIN_REPAIRED' }, revokedRace: 'still-revoked' });
  assert.deepEqual(ignored.calls, [start]);
  assert.equal(ignored.outcome, 'superseded');
});

Deno.test('a held legacy Item acknowledges a permission notice without reading Plaid or reasserting full withdrawal', async () => {
  for (const reason of [notice, { code: 'USER_ACCOUNT_REVOKED', accountId: 'one' } as const,
    { code: 'LOGIN_REPAIRED' } as const]) {
    const result = await exercise({ reason, cutoverHeld: true });
    assert.equal(result.outcome, 'superseded');
    assert.deepEqual(result.calls, ['begin_plaid_permission_review']);
    assert.deepEqual(result.commits, []);
  }
});

Deno.test('consent confirmation uses exact Item, timezone and calendar evidence and rejects malformed snapshots', async () => {
  for (const value of [undefined, '123', '2030-02-30T00:00:00Z', '2029-02-01T00:00:00', 'tomorrow', [], 4]) {
    assert.equal(validPlaidExpiry(value), false);
    const result = await exercise({ metadata: { ...healthy, consent_expiration_time: value } });
    assert.equal(result.outcome, 'retry');
    assert.deepEqual(result.calls, ['begin_plaid_permission_review', '/item/get']);
  }
  for (const options of [
    { metadata: { ...healthy, item_id: 'wrong-item', error: { error_code: 'ITEM_NOT_FOUND' } } },
    { snapshot: { ...healthy, item_id: 'wrong-item' } },
    { snapshot: { ...healthy, consent_expiration_time: '2099-10-10T00:00:00Z' } },
    { metadata: { ...healthy, consented_products: 'transactions' } },
    { accounts: [{ account_id: 'x' }, { account_id: 'x' }] },
    { accounts: [{ account_id: '' }] }, { accounts: [null] }, { accounts: {} },
    { reason: { code: 'USER_ACCOUNT_REVOKED', accountId: ['wrong'] } as const },
  ]) {
    const result = await exercise(options);
    assert.equal(result.outcome, 'retry');
    assert.equal(result.calls[0], 'begin_plaid_permission_review');
    assert.deepEqual(result.commits, []);
  }
  assert.equal((await exercise({ failFinish: true })).outcome, 'retry');
});

Deno.test('a scoped change records identifiers and permissions only, with no bank payload or new balance grant', async () => {
  const result = await exercise({
    metadata: { ...healthy, consented_products: ['transactions'], consented_data_scopes: ['account_transactions'] },
    accounts: [{ account_id: 'a', name: 'Not persisted', balances: { current: 45678 } }],
  });
  assert.equal(result.outcome, 'active');
  assert.deepEqual(result.calls, ['begin_plaid_permission_review', '/item/get', 'read_plaid_permission_dispatch',
    '/accounts/get', 'finish_plaid_permission_review']);
  assert.equal(result.commits.length, 1);
  assert.deepEqual(result.commits[0], {
    p_item_id: connection.id, p_household_id: connection.householdId, p_review_id: result.commits[0].p_review_id,
    p_outcome: 'verified', p_expires_at: grantEnd, p_account_ids: ['a'], p_transactions_allowed: true, p_balances_allowed: false,
  });
});

Deno.test('expired, withdrawn and nontransaction grants never fetch account data', async () => {
  for (const [metadata, expected] of [
    [{ ...healthy, consent_expiration_time: '2020-01-01T00:00:00+00:00' }, 'expired'],
    [{ ...healthy, error: { error_code: 'USER_PERMISSION_REVOKED' } }, 'revoked'],
    [{ ...healthy, error: { error_code: 'ACCESS_NOT_GRANTED' } }, 'restricted'],
    [{ ...healthy, consented_products: [], available_products: ['transactions'] }, 'restricted'],
    [{ ...healthy, consented_data_scopes: ['account_balances'] }, 'restricted'],
  ] as const) {
    const result = await exercise({ metadata });
    assert.equal(result.outcome, expected);
    assert.deepEqual(result.calls, ['begin_plaid_permission_review', '/item/get', 'finish_plaid_permission_review']);
    assert.equal(result.commits[0].p_account_ids, null);
  }
  const denial = { error_code: 'ITEM_NOT_FOUND', error_message: 'private provider message' };
  assert.equal((await exercise({ metadata: denial, status: 400 })).outcome, 'revoked');
  assert.equal((await exercise({ metadata: denial, status: 503 })).outcome, 'retry');
  const unpaid = await exercise({ paid: false });
  assert.equal(unpaid.outcome, 'deferred');
  assert.ok(!unpaid.calls.includes('/accounts/get'));
});

Deno.test('unrelated notices never extend or erase an existing deadline', async () => {
  const known = '2097-01-01T00:00:00+00:00';
  for (const reason of [{ code: 'USER_ACCOUNT_REVOKED' }, { code: 'LOGIN_REPAIRED' }] as const) {
    for (const expiry of [null, grantEnd]) {
      const result = await exercise({ reason, metadata: { ...healthy, consent_expiration_time: expiry }, prior: known });
      assert.equal(result.outcome, 'active');
      assert.equal(result.commits[0].p_expires_at, known);
    }
  }
});
