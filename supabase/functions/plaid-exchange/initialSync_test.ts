import assert from 'node:assert/strict';

type Route = (request: Request) => Promise<Response>;
let exchange: Route | undefined;
let refresh: Route | undefined;
const originalServe = Object.getOwnPropertyDescriptor(Deno, 'serve')!;
try {
  Object.defineProperty(Deno, 'serve', { value: (handler: Route) => { exchange = handler; } });
  await import('./index.ts');
  Object.defineProperty(Deno, 'serve', { value: (handler: Route) => { refresh = handler; } });
  await import('../plaid-sync/index.ts');
} finally {
  Object.defineProperty(Deno, 'serve', originalServe);
}

const database = 'https://db.example.test';
const owner = '11111111-1111-4111-8111-111111111111';
const household = '22222222-2222-4222-8222-222222222222';
const itemId = '33333333-3333-4333-8333-333333333333';
const attemptId = '44444444-4444-4444-8444-444444444444';
const publicToken = 'synthetic-public-token';
const attached = { itemId, institutionName: null, accountsLinked: 0, setupPending: true };
const optIn = { publicToken, initialSync: 'background' };
const runtime = globalThis as typeof globalThis & { EdgeRuntime?: { waitUntil: (job: Promise<void>) => void } };

async function fixture(run: (worker: ReturnType<typeof workerFixture>) => Promise<void>, options?: Parameters<typeof workerFixture>[0]) {
  const originalFetch = globalThis.fetch;
  const originalEnv = Deno.env.get;
  const originalRuntime = runtime.EdgeRuntime;
  const worker = workerFixture(options);
  try {
    await run(worker);
  } finally {
    worker.releaseAccounts();
    await Promise.all(worker.jobs);
    globalThis.fetch = originalFetch;
    Deno.env.get = originalEnv;
    runtime.EdgeRuntime = originalRuntime;
  }
}

function workerFixture({
  waitUntil = 'available', slowAccounts = false, historyPending = false, resuming = false,
  attachAvailable = true, claimAvailable = true, itemAvailable = true, sessionAllowed = true, secretRows,
  privateLabels = false,
}: {
  waitUntil?: 'available' | 'absent' | 'throws';
  slowAccounts?: boolean;
  historyPending?: boolean;
  resuming?: boolean;
  attachAvailable?: boolean;
  claimAvailable?: boolean;
  itemAvailable?: boolean;
  secretRows?: number;
  sessionAllowed?: boolean;
  privateLabels?: boolean;
} = {}) {
  assert.ok(exchange && refresh);
  const jobs: Promise<void>[] = [];
  const providerPaths: string[] = [];
  const steps: string[] = [];
  const claims: Record<string, unknown>[] = [];
  const finishes: Record<string, unknown>[] = [];
  const timestamp = new Date().toISOString();
  const jwt = { sub: owner, aal: 'aal1', session_id: 'fixture-login', exp: Math.floor(Date.now() / 1000) + 60 };
  const token = ['eyJhbGciOiJIUzI1NiJ9', btoa(JSON.stringify(jwt)).replace(/=+$/, ''), 'c2ln'].join('.');
  const accounts = Promise.withResolvers<void>();
  const accountsStarted = Promise.withResolvers<void>();
  let activeLease: string | undefined;
  const unexpectedLabel = Array(4).fill(String(42).repeat(2)).join('—');
  const item = {
    id: itemId, plaid_item_id: 'fixture-provider-item', plaid_environment: 'sandbox',
    household_id: household, owner_user_id: owner, disconnect_requested_at: null,
    institution_name: privateLabels ? null : 'Fixture Bank', status: 'error', error_code: 'INITIAL_SETUP_PENDING',
    setup_pending: true, updated_at: timestamp, transactions_cursor: null as string | null,
    plaid_item_secrets: { access_token: 'fixture-item-secret' },
  };
  runtime.EdgeRuntime = waitUntil === 'absent' ? undefined : {
    waitUntil(job) {
      steps.push('waitUntil');
      jobs.push(job);
      if (waitUntil === 'throws') throw new Error('Fixture runtime rejected the job');
    },
  };
  Deno.env.get = (name) => name === 'SUPABASE_URL' ? database : 'synthetic';
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    const path = url.pathname;
    const query = url.searchParams;
    if (url.origin !== database) {
      assert.equal(url.host, 'sandbox.plaid.com');
      providerPaths.push(path);
      steps.push(path);
      if (path === '/item/public_token/exchange') {
        assert.equal(JSON.parse(String(init?.body)).public_token, publicToken);
        return Response.json({ item_id: item.plaid_item_id, access_token: item.plaid_item_secrets.access_token });
      }
      if (path === '/accounts/get') {
        accountsStarted.resolve();
        if (slowAccounts) await accounts.promise;
        assert.equal(init?.signal?.aborted, false);
        return Response.json({ accounts: [{
          account_id: 'fixture-checking', name: 'Checking', official_name: null,
          type: 'depository', subtype: 'checking', mask: '0000',
          ...(privateLabels ? { name: 'Checking ' + unexpectedLabel, official_name: unexpectedLabel, mask: unexpectedLabel } : {}),
          balances: { current: 10, available: 10, limit: null, iso_currency_code: 'USD' },
        }] });
      }
      if (path === '/item/get' && privateLabels) return Response.json({ item: { institution_id: 'fictional-bank' } });
      if (path === '/institutions/get_by_id' && privateLabels) {
        return Response.json({ institution: { name: unexpectedLabel, logo: 'name-withheld' } });
      }
      if (path === '/transactions/sync') {
        assert.equal(item.setup_pending, false);
        assert.equal(JSON.parse(String(init?.body)).cursor, undefined);
        const ready = !historyPending || providerPaths.filter(path => path === '/transactions/sync').length > 1;
        return Response.json({
          added: [], modified: [], removed: [], next_cursor: ready ? 'fixture-cursor' : null, has_more: false,
          transactions_update_status: ready ? 'HISTORICAL_UPDATE_COMPLETE' : 'NOT_READY',
        });
      }
      assert.fail(`Unexpected provider request ${path}`);
    }
    if (path === '/auth/v1/user') return Response.json({ id: owner });
    if (path === '/rest/v1/profiles') return Response.json([{ household_id: household }]);
    if (path === '/rest/v1/households') return Response.json({ plaid_environment: 'sandbox' });
    if (path === '/rest/v1/plaid_item_secrets') return Response.json(item.plaid_item_secrets);
    if (path === '/rest/v1/plaid_items') {
      assert.equal(query.get('id'), `eq.${itemId}`);
      if (query.get('select') === 'setup_pending,plaid_item_secrets(access_token)') {
        assert.equal(query.get('household_id'), `eq.${household}`);
        assert.equal(query.get('owner_user_id'), `eq.${owner}`);
        assert.equal(query.get('plaid_environment'), 'eq.sandbox');
        assert.equal(query.get('status'), 'neq.revoked');
        assert.equal(query.get('disconnect_requested_at'), 'is.null');
        assert.equal(query.get('transactions_cursor'), 'is.null');
        return Response.json(itemAvailable ? [secretRows === undefined ? item :
          { ...item, plaid_item_secrets: Array(secretRows).fill(item.plaid_item_secrets) }] : []);
      }
      const headers = new Headers(init?.headers);
      return Response.json(headers.get('accept') === 'application/vnd.pgrst.object+json' ? item : [item]);
    }
    const rpc = path.split('/').at(-1);
    const args = init?.body ? JSON.parse(String(init.body)) : {};
    switch (rpc) {
      case 'financial_mfa_authorized_for_session':
        return Response.json(sessionAllowed);
      case 'begin_plaid_exchange':
        return Response.json({ phase: resuming ? 'resume' : 'exchange', claim_id: attemptId });
      case 'stage_plaid_exchange':
        steps.push(rpc);
        return Response.json(true);
      case 'attach_plaid_exchange':
        steps.push(rpc);
        assert.deepEqual(Object.keys(args).sort(), [
          'p_aal', 'p_attempt_id', 'p_environment', 'p_fingerprint', 'p_household_id', 'p_owner_id', 'p_phone', 'p_session_id',
        ]);
        resuming = true;
        return Response.json(attachAvailable ? { phase: 'saved', saved_item_id: itemId } : { phase: 'review', saved_item_id: null });
      case 'claim_manual_plaid_refresh':
        steps.push(rpc);
        claims.push(args);
        if (!claimAvailable) return Response.json({ outcome: 'unavailable', retry_after_seconds: null });
        if (activeLease) return Response.json({ outcome: 'in_progress', retry_after_seconds: 420 });
        activeLease = args.p_lease_id;
        return Response.json({ outcome: 'granted', retry_after_seconds: null });
      case 'finish_manual_plaid_refresh':
        assert.equal(args.p_lease_id, activeLease);
        finishes.push(args);
        activeLease = undefined;
        return Response.json(true);
      case 'read_plaid_permission_dispatch':
        assert.equal(args.p_item_id, itemId);
        assert.equal(args.p_household_id, household);
        return Response.json({ budget_ms: null, revision: null, account_ids: null });
      case 'finish_plaid_setup':
        assert.equal(args.p_accounts[0].plaid_account_id, 'fixture-checking');
        if (privateLabels) {
          const record = args.p_accounts[0];
          assert.equal(record.name === 'Checking •••• 4242' && record.official_name === '•••• 4242' && record.mask === null, true);
          assert.equal(record.subtype === 'checking' && record.current_balance_cents === 1000, true);
          assert.equal(args.p_institution_name === null && args.p_institution_logo === null, true);
          assert.equal(JSON.stringify(args).includes(unexpectedLabel), false);
        } else assert.equal(args.p_accounts[0].name === 'Checking' && args.p_accounts[0].mask === '0000', true);
        item.setup_pending = false;
        return Response.json({ setup_pending: false, institution_name: item.institution_name, accounts_linked: 1, accounts_imported: 1 });
      case 'apply_scoped_plaid_transaction_sync':
        assert.equal(args.p_initial_history_complete, true);
        item.transactions_cursor = args.p_next_cursor;
        return Response.json({ applied: true, added: 0, modified: 0, removed: 0, accounts_imported: 0 });
      default:
        assert.fail(`Unexpected fixture request ${path}`);
    }
  };
  const send = (route: Route, body: unknown, signal?: AbortSignal) => route(new Request(database, {
    method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body), signal,
  }));
  return {
    exchange: (body: unknown, signal?: AbortSignal) => send(exchange!, body, signal),
    refresh: () => send(refresh!, { itemId, transactionsOnly: true }),
    jobs, providerPaths, steps, claims, finishes, accountsStarted: accountsStarted.promise,
    releaseAccounts: () => accounts.resolve(),
  };
}

Deno.test('Link returns only after attachment and finishes initialization independently of the request', async () => {
  await fixture(async (worker) => {
    const browser = new AbortController();
    const response = await worker.exchange(optIn, browser.signal);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
    assert.deepEqual(await response.json(), { ...attached, initialSync: 'scheduled' });
    assert.deepEqual(worker.steps.slice(0, 4), [
      '/item/public_token/exchange', 'stage_plaid_exchange', 'attach_plaid_exchange', 'waitUntil',
    ]);
    assert.equal(worker.jobs.length, 1);
    assert.equal(worker.finishes.length, 0);

    browser.abort();
    const replay = await worker.exchange(optIn);
    assert.deepEqual(await replay.json(), { ...attached, initialSync: 'needs-refresh' });
    assert.equal(worker.jobs.length, 1);
    await worker.accountsStarted;
    const concurrentRefresh = await worker.refresh();
    assert.equal(concurrentRefresh.status, 200);
    assert.deepEqual((await concurrentRefresh.json()).refreshDeferrals, [
      { itemId, reason: 'in_progress', retryAfterSeconds: 420 },
    ]);
    assert.deepEqual(worker.providerPaths, ['/item/public_token/exchange', '/accounts/get']);
    worker.releaseAccounts();
    await Promise.all(worker.jobs);
    assert.deepEqual(worker.providerPaths, ['/item/public_token/exchange', '/accounts/get', '/transactions/sync']);
    const { p_lease_id } = worker.claims[0];
    assert.equal(worker.claims.length, 2);
    assert.deepEqual(worker.claims[0], {
      p_item_id: itemId, p_household_id: household, p_owner_id: owner, p_reconnect: false, p_lease_id,
    });
    assert.deepEqual(worker.finishes, [{ p_item_id: itemId, p_lease_id, p_succeeded: true }]);
  }, { slowAccounts: true });
});

Deno.test('an exact staged receipt attaches without automatic setup or a fresh exchange', async () => {
  await fixture(async (worker) => {
    const response = await worker.exchange(optIn);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ...attached, initialSync: 'needs-refresh' });
    assert.deepEqual(worker.steps, ['attach_plaid_exchange']);
  }, { resuming: true });
});

Deno.test('setup retains amounts and provider keys while withholding unexpected card numbers in labels', async () => {
  await fixture(async (worker) => {
    const response = await worker.exchange({ publicToken });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.institutionName === null && result.accountsLinked === 1 && result.setupPending === false, true);
    assert.deepEqual(worker.providerPaths, ['/item/public_token/exchange', '/accounts/get', '/item/get', '/institutions/get_by_id']);
  }, { privateLabels: true });
});

Deno.test('legacy requests and unavailable background registration keep the foreground response', async () => {
  for (const waitUntil of ['available', 'absent', 'throws'] as const) {
    await fixture(async (worker) => {
      const response = await worker.exchange(waitUntil === 'available' ? { publicToken } : optIn);
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { itemId, institutionName: 'Fixture Bank', accountsLinked: 1, setupPending: false });
      await Promise.all(worker.jobs);
      assert.equal(worker.claims.length, 0);
      assert.deepEqual(worker.providerPaths, ['/item/public_token/exchange', '/accounts/get']);
    }, { waitUntil });
  }
});

Deno.test('failed authentication and attachment never register initialization', async () => {
  for (const [options, status] of [[{ sessionAllowed: false }, 403], [{ attachAvailable: false }, 503]] as const) {
    await fixture(async (worker) => {
      assert.equal((await worker.exchange(optIn)).status, status);
      assert.equal(worker.jobs.length, 0);
      assert.deepEqual(worker.providerPaths, status === 403 ? [] : ['/item/public_token/exchange']);
    }, options);
  }
});

Deno.test('an unavailable reservation or Item prevents background provider access', async () => {
  for (const options of [{ claimAvailable: false }, { itemAvailable: false }]) {
    await fixture(async (worker) => {
      const response = await worker.exchange(optIn);
      assert.deepEqual(await response.json(), { ...attached, initialSync: 'scheduled' });
      await Promise.all(worker.jobs);
      assert.deepEqual(worker.providerPaths, ['/item/public_token/exchange']);
      assert.equal(worker.finishes.length, options.claimAvailable === false ? 0 : 1);
    }, options);
  }
});

Deno.test('pending initial history releases the lease and stays recoverable through manual Refresh', async () => {
  await fixture(async (worker) => {
    assert.equal((await worker.exchange(optIn)).status, 200);
    await Promise.all(worker.jobs);
    assert.equal(worker.finishes[0].p_succeeded, false);
    const refreshed = await worker.refresh();
    assert.equal(refreshed.status, 200);
    assert.equal((await refreshed.json()).transactionsSynced, 1);
    assert.deepEqual(worker.providerPaths, [
      '/item/public_token/exchange', '/accounts/get', '/transactions/sync', '/transactions/sync',
    ]);
    assert.notEqual(worker.claims[0].p_lease_id, worker.claims[1].p_lease_id);
    assert.equal(worker.finishes[1].p_succeeded, true);
  }, { historyPending: true });
});

Deno.test('the first import accepts a single related row and rejects missing or ambiguous credentials', async () => {
  for (const secretRows of [0, 1, 2]) {
    await fixture(async (worker) => {
      assert.equal((await worker.exchange(optIn)).status, 200);
      await Promise.all(worker.jobs);
      assert.equal(worker.finishes[0].p_succeeded, secretRows === 1);
      assert.deepEqual(worker.providerPaths, secretRows === 1
        ? ['/item/public_token/exchange', '/accounts/get', '/transactions/sync']
        : ['/item/public_token/exchange']);
    }, { secretRows });
  }
});
