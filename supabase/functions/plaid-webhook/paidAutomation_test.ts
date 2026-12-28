import assert from 'node:assert/strict';
import { exportJWK, generateKeyPair, SignJWT } from 'npm:jose@5.10.0';
import { sha256Hex } from './verification.ts';

type Route = (request: Request) => Promise<Response>;
let route: Route | undefined;
const originalServe = Object.getOwnPropertyDescriptor(Deno, 'serve')!;
try {
  Object.defineProperty(Deno, 'serve', { value: (handler: Route) => { route = handler; } });
  await import('./index.ts');
} finally {
  Object.defineProperty(Deno, 'serve', originalServe);
}

Deno.test('signed transaction notifications respect paid coverage while signed Item health still updates', async () => {
  assert.ok(route);
  const database = 'https://db.example.test';
  const transactions = { webhook_type: 'TRANSACTIONS', webhook_code: 'SYNC_UPDATES_AVAILABLE', item_id: 'fixture-provider-item' };
  const { publicKey, privateKey } = await generateKeyPair('ES256');
  const key = { ...await exportJWK(publicKey), kid: 'fixture-automation-key', expired_at: null };
  const originalFetch = globalThis.fetch;
  const originalEnv = Deno.env.get;
  const paths: string[] = [];
  const row = {
    id: 'fixture-item', household_id: 'fixture-household', plaid_environment: 'production',
    status: 'good', setup_pending: false, disconnect_requested_at: null, transactions_cursor: 'saved-cursor',
    last_balance_refreshed_at: new Date().toISOString(), updated_at: new Date().toISOString(),
  };
  let budget = 0;
  let pauseFollowingPage = false;
  let stallProvider = false;
  let delaySecretRead = false;
  try {
    Deno.env.get = (name) => name === 'SUPABASE_URL' ? database : 'synthetic';
    globalThis.fetch = (input, init) => {
      const url = new URL(String(input));
      const path = url.pathname.split('/').at(-1)!;
      paths.push(init?.method === 'PATCH' ? `update:${path}` : path);
      switch (path) {
        case 'plaid_items':
          return Promise.resolve(init?.method === 'PATCH' ? new Response(null, { status: 204 }) : Response.json([row]));
        case 'get':
          assert.equal(url.host, 'production.plaid.com');
          assert.equal(url.pathname, '/webhook_verification_key/get');
          return Promise.resolve(Response.json({ key }));
        case 'read_plaid_permission_dispatch':
          assert.deepEqual(JSON.parse(String(init?.body)), { p_item_id: row.id, p_household_id: row.household_id,
            p_kind: 'transactions', p_claim_id: null, p_observation_at: null, p_expires_at: null });
          return Promise.resolve(Response.json({ budget_ms: budget, revision: null, account_ids: null }));
        case 'plaid_item_secrets':
          return new Promise((resolve) => {
            const respond = () => resolve(Response.json([{ access_token: 'fixture-provider-secret' }]));
            if (delaySecretRead) setTimeout(respond, 150);
            else respond();
          });
        case 'sync':
          assert.equal(url.pathname, '/transactions/sync');
          if (stallProvider) return new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
          });
          if (pauseFollowingPage) budget = 0;
          return Promise.resolve(Response.json({ added: [], modified: [], removed: [], next_cursor: 'later-cursor',
            has_more: pauseFollowingPage }));
        case 'apply_scoped_plaid_transaction_sync':
          return Promise.resolve(Response.json({ applied: true, added: 0, modified: 0, removed: 0, accounts_imported: 0 }));
        default:
          assert.fail(`Unexpected fixture request ${url.pathname}`);
      }
    };
    const send = async (event: typeof transactions, signature?: string) => {
      const body = JSON.stringify(event);
      const token = signature ?? await new SignJWT({ request_body_sha256: await sha256Hex(body) })
        .setProtectedHeader({ alg: 'ES256', kid: key.kid }).setIssuedAt().sign(privateKey);
      return route!(new Request(database, { method: 'POST', headers: { 'plaid-verification': token }, body }));
    };

    assert.equal((await send(transactions, 'invalid')).status, 401);
    assert.deepEqual(paths.splice(0), ['plaid_items']);

    const paused = await send(transactions);
    assert.equal(paused.status, 200);
    assert.deepEqual(await paused.json(), { handled: transactions.webhook_code, refreshPaused: true });
    assert.deepEqual(paths.splice(0), ['plaid_items', 'get', 'read_plaid_permission_dispatch']);

    const pending = await send({ ...transactions, webhook_type: 'ITEM', webhook_code: 'PENDING_DISCONNECT' });
    assert.equal(pending.status, 200);
    assert.deepEqual(paths.splice(0), ['plaid_items', 'update:plaid_items']);

    budget = 10_000;
    const active = await send(transactions);
    assert.equal(active.status, 200);
    assert.equal((await active.json()).applied, true);
    assert.deepEqual(paths.splice(0), ['plaid_items', 'read_plaid_permission_dispatch', 'plaid_item_secrets', 'plaid_items',
      'read_plaid_permission_dispatch', 'sync', 'apply_scoped_plaid_transaction_sync']);

    pauseFollowingPage = true;
    const interrupted = await send(transactions);
    assert.equal(interrupted.status, 200);
    assert.deepEqual(await interrupted.json(), { handled: transactions.webhook_code, refreshPaused: true });
    assert.deepEqual(paths.splice(0), ['plaid_items', 'read_plaid_permission_dispatch', 'plaid_item_secrets', 'plaid_items',
      'read_plaid_permission_dispatch', 'sync', 'read_plaid_permission_dispatch']);

    budget = 100;
    pauseFollowingPage = false;
    stallProvider = true;
    const inFlightExpiry = await send(transactions);
    assert.equal(inFlightExpiry.status, 200);
    assert.deepEqual(await inFlightExpiry.json(), { handled: transactions.webhook_code, refreshPaused: true });
    assert.deepEqual(paths.splice(0), ['plaid_items', 'read_plaid_permission_dispatch', 'plaid_item_secrets', 'plaid_items',
      'read_plaid_permission_dispatch', 'sync']);

    stallProvider = false;
    delaySecretRead = true;
    const beforeDispatchExpiry = await send(transactions);
    assert.equal(beforeDispatchExpiry.status, 200);
    assert.deepEqual(await beforeDispatchExpiry.json(), { handled: transactions.webhook_code, refreshPaused: true });
    assert.deepEqual(paths, ['plaid_items', 'read_plaid_permission_dispatch', 'plaid_item_secrets', 'plaid_items']);
  } finally {
    globalThis.fetch = originalFetch;
    Deno.env.get = originalEnv;
  }
});
