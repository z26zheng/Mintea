import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const fixtureSql = `
  create function public.qa_deletion_identity_state(p_id uuid) returns jsonb
  language sql stable security definer set search_path = '' as $$
    select jsonb_build_object(
      'identity', exists (select 1 from auth.users where id = p_id),
      'softDeleted', exists (select 1 from auth.users where id = p_id and deleted_at is not null),
      'sessions', (select count(*) from auth.sessions where user_id = p_id),
      'profile', exists (select 1 from public.profiles where id = p_id),
      'request', exists (select 1 from public.account_deletion_requests where user_id = p_id),
      'completed', exists (select 1 from public.account_deletion_requests
        where user_id = p_id and database_completed_at is not null)
    )
  $$;
  revoke all on function public.qa_deletion_identity_state(uuid) from public, anon, authenticated;
  grant execute on function public.qa_deletion_identity_state(uuid) to service_role;
`;

async function startGoTrue({ databaseUrl, signingKey, spawnAuth }, executable, signal) {
  const socket = createServer();
  let port;
  socket.listen(0, '127.0.0.1');
  try {
    await once(socket, 'listening', { signal });
    port = socket.address().port;
  } finally {
    await new Promise((done) => socket.close(done));
  }
  const upstream = `http://127.0.0.1:${port}`;
  const variables = {
    API_EXTERNAL_URL: upstream,
    GOTRUE_API_HOST: '127.0.0.1', GOTRUE_API_PORT: String(port),
    GOTRUE_DB_DRIVER: 'postgres', GOTRUE_DB_DATABASE_URL: databaseUrl, GOTRUE_DB_NAMESPACE: 'auth',
    GOTRUE_DB_MIGRATIONS_PATH: process.env.MINTEA_LOCAL_DELETION_AUTH_MIGRATIONS ?? join(dirname(executable), 'migrations'),
    GOTRUE_SITE_URL: upstream, GOTRUE_JWT_SECRET: signingKey,
    GOTRUE_JWT_AUD: 'authenticated', GOTRUE_JWT_DEFAULT_GROUP_NAME: 'authenticated', GOTRUE_JWT_ADMIN_ROLES: 'service_role',
    GOTRUE_MAILER_AUTOCONFIRM: 'true', GOTRUE_EXTERNAL_EMAIL_ENABLED: 'true',
    GOTRUE_RATE_LIMIT_SIGN_IN_SIGN_UP: '100',
  };
  const migrations = spawnAuth(executable, ['migrate'], variables);
  const [migrationStatus] = await once(migrations.child, 'close', {
    signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
  });
  assert.equal(migrationStatus, 0, 'GoTrue should initialize its Auth tables on the disposable PostgreSQL socket');
  const auth = spawnAuth(executable, ['serve'], variables);
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    if (auth.stopped || auth.error) throw new Error(`Could not start disposable GoTrue (${auth.error ?? 'exited'}).`);
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(1000)]);
    const health = await fetch(`${upstream}/health`, { signal: bounded, redirect: 'error' }).catch(() => null);
    if (health?.ok) {
      const { version } = await health.json();
      assert.match(version, /^v?2\.200\.0$/);
      console.log(`Disposable GoTrue ${version} is ready.`);
      return async (input, options) => {
        const request = new Request(input, options);
        const url = new URL(request.url);
        assert.equal(url.origin, 'http://127.0.0.1');
        assert.ok(url.pathname.startsWith('/auth/v1/'));
        return fetch(new Request(upstream + url.pathname.slice('/auth/v1'.length) + url.search, request), {
          signal: AbortSignal.any([signal, request.signal, AbortSignal.timeout(8000)]), redirect: 'error',
        });
      };
    }
    await sleep(100, undefined, { signal });
  }
  throw new Error('Disposable GoTrue did not report a healthy Auth API.');
}

const receipt = () => randomBytes(32).toString('hex');
const digest = (value) => createHash('sha256').update(value).digest('hex');

async function run({ edge, service, auth, signal, withLedgerEdgeWorker }) {
  let fault;
  let deleteCalls = 0;
  let successfulHardDeletes = 0;
  const authRequest = (path, method, token, body) => auth(`${edge.origin}/auth/v1/${path}`, {
    method,
    headers: { apikey: edge.anonToken, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = async (query) => {
    const result = await query;
    assert.ifError(result.error);
    return result.data;
  };
  const rpc = (name, user) => data(service.rpc(name, { p_user_id: user }));
  const state = (id) => data(service.rpc('qa_deletion_identity_state', { p_id: id }));
  async function signUp(email, password) {
    const response = await authRequest('signup', 'POST', edge.anonToken, { email, password });
    assert.equal(response.status, 200, 'GoTrue should issue a fictional confirmed signup');
    const { access_token: token, user } = await response.json();
    assert.ok(token && user?.id, 'GoTrue should issue a session');
    return { token, id: user.id };
  }
  async function check(token, expected, bearer) {
    const result = await edge.transport(`${edge.origin}/rest/v1/rpc/check_account_deletion_receipt`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) },
      body: JSON.stringify({ p_receipt_token: token }),
    });
    if (bearer) return assert.equal(result.status, 403);
    assert.equal(result.status, 200);
    assert.equal(result.headers.get('cache-control'), 'no-store');
    assert.equal(await result.json(), expected);
  }

  await withLedgerEdgeWorker({
    edge, readers: {}, signal, script: new URL('./local-deletion-receipt-worker.mjs', import.meta.url),
    authTransport: async (url, options) => {
      if (options.method !== 'DELETE') return auth(url, options);
      assert.match(new URL(url).pathname, /^\/auth\/v1\/admin\/users\/[0-9a-f-]{36}$/);
      assert.deepEqual(JSON.parse(options.body.toString()), { should_soft_delete: false });
      deleteCalls += 1;
      if (fault === 'before-delete') {
        return Response.json({ code: 'unexpected_failure', msg: 'Temporary fixture failure before Auth deletion' }, { status: 503 });
      }
      return auth(url, options);
    },
    dropAuthReply: async (_path, response, method) => {
      if (method !== 'DELETE' || fault !== 'after-delete') return false;
      if (response.status === 200) successfulHardDeletes += 1;
      else assert.equal(response.status, 404, 'A repeated HTTP DELETE after Auth removal should find no user');
      await response.arrayBuffer();
      return true;
    },
  }, async ({ address }) => {
    const worker = (token, body) => fetch(`${address}delete-account`, {
      method: 'POST', signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]), redirect: 'error',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const preview = async (token) => {
      const response = await worker(token, { preview: true });
      assert.equal(response.status, 200, 'The genuine session should open deletion review');
      const review = await response.json();
      assert.equal(review.blockedReason, null);
      assert.match(review.reviewRevision, /^[0-9a-f]{64}$/);
      return review;
    };
    const confirm = (session, review, token) => worker(session, {
      confirm: true, reviewRevision: review.reviewRevision, receiptToken: token,
    });
    const email = 'receipt-rehearsal@example.test';
    const password = randomBytes(24).toString('base64url');
    const original = await signUp(email, password);
    const initial = await preview(original.token);
    const { household_id: household } = await data(service.from('profiles').select('household_id').eq('id', original.id).single());
    const account = await data(service.from('accounts').insert({ household_id: household, owner_user_id: original.id,
      name: 'Fictional savings', visibility: 'private', type: 'depository', is_manual: true, is_asset: true,
      currency: 'USD', current_balance_cents: 1200,
    }).select('id').single());
    const firstReceipt = receipt();
    const lostReplyReceipt = receipt();
    assert.equal((await confirm(original.token, initial, firstReceipt)).status, 409);
    assert.equal(deleteCalls, 0);
    assert.equal((await state(original.id)).request, false);
    await check(firstReceipt, false);

    fault = 'before-delete';
    const revised = await preview(original.token);
    assert.notEqual(revised.reviewRevision, initial.reviewRevision);
    assert.equal((await confirm(original.token, revised, firstReceipt)).status, 503);
    assert.equal(deleteCalls, 1);
    const awaitingAuth = await state(original.id);
    assert.deepEqual(awaitingAuth, { identity: true, softDeleted: false, sessions: 1, profile: false, request: true, completed: true });
    assert.deepEqual(await data(service.from('accounts').select('id').eq('id', account.id)), []);
    await check(firstReceipt, false);

    fault = 'after-delete';
    const retry = await preview(original.token);
    assert.equal(retry.inProgress, true);
    assert.equal((await confirm(original.token, retry, lostReplyReceipt)).status, 503);
    assert.equal(successfulHardDeletes, 1, 'Exactly one real Auth hard delete must have committed before the reply was lost');
    const committedDeleteCalls = deleteCalls;
    assert.deepEqual(await state(original.id), { identity: false, softDeleted: false, sessions: 0, profile: false, request: false, completed: false });
    await check(firstReceipt, true);
    await check(lostReplyReceipt, true);
    await check(receipt(), false);
    assert.equal((await confirm(original.token, retry, lostReplyReceipt)).status, 401);
    assert.equal(deleteCalls, committedDeleteCalls);

    const fresh = await signUp(email, randomBytes(24).toString('base64url'));
    assert.notEqual(fresh.id, original.id);
    assert.equal((await confirm(fresh.token, retry, lostReplyReceipt)).status, 409);
    assert.equal(deleteCalls, committedDeleteCalls);
    const freshState = await state(fresh.id);
    assert.equal(freshState.identity && freshState.profile && !freshState.request, true);
    await check(lostReplyReceipt, false, fresh.token);
    await check(lostReplyReceipt, true);

    fault = undefined;
    const freshReceipt = receipt();
    const completed = await confirm(fresh.token, await preview(fresh.token), freshReceipt);
    assert.equal(completed.status, 200);
    // Discard the worker's confirmation body as the browser would on a lost reply.
    await completed.arrayBuffer();
    assert.equal((await state(fresh.id)).identity, false);
    await check(freshReceipt, true);
    await check(lostReplyReceipt, true);

    const soft = await signUp('receipt-soft-delete@example.test', randomBytes(24).toString('base64url'));
    const softReceipt = receipt();
    const softReview = await preview(soft.token);
    assert.deepEqual(await data(service.rpc('prepare_account_deletion_with_receipt', { p_user_id: soft.id,
      p_review_revision: softReview.reviewRevision, p_receipt_digest: digest(softReceipt),
    })), { blockedReason: null, itemIds: [] });
    assert.equal((await rpc('finish_account_deletion', soft.id)).outcome, 'household-deleted');
    const softDelete = await authRequest(`admin/users/${soft.id}`, 'DELETE', edge.serviceToken, { should_soft_delete: true });
    assert.equal(softDelete.status, 200, 'GoTrue should perform a real soft delete');
    const softState = await state(soft.id);
    assert.equal(softState.identity && softState.softDeleted && softState.request && softState.completed, true);
    await check(softReceipt, false);
    console.log('Passed stale review, failed Auth deletion, lost Auth and worker replies, identity and session removal, anonymous receipts, a fresh same-email identity, and a soft delete without a receipt.');
  });
}

if (process.env.MINTEA_LOCAL_DELETION_GOTRUE_QA !== '1' || !process.env.MINTEA_LOCAL_DELETION_GOTRUE) {
  console.error('Set MINTEA_LOCAL_DELETION_GOTRUE_QA=1 and MINTEA_LOCAL_DELETION_GOTRUE to the local GoTrue binary. See docs/DELETION_RECEIPTS.md.');
  process.exitCode = 1;
} else {
  const stop = new AbortController();
  const interrupt = () => stop.abort();
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);
  try {
    const { withLedgerFixture } = await import('./local-ledger-fixture.mjs');
    const { withLedgerEdgeWorker } = await import('../tests/support/ledgerEdgeWorker.mjs');
    const signal = stop.signal;
    const executable = resolve(process.env.MINTEA_LOCAL_DELETION_GOTRUE);
    await withLedgerFixture((fixture) => run({ ...fixture, signal, withLedgerEdgeWorker }), signal, {
      fixtureSql, serviceAccess: true, edgeAccess: true, startAuth: (options) => startGoTrue(options, executable, signal),
    });
  } catch (error) {
    console.error(stop.signal.aborted ? 'Local GoTrue deletion check interrupted.' : `Local GoTrue deletion check failed. ${error.message}`);
    process.exitCode = 1;
  } finally {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
  }
}
