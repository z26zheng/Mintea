import assert from 'node:assert/strict';
import { runSavingsOperator } from '../../../scripts/automated-savings.ts';

const project = 'https://synthetic.supabase.co';
const sandbox = 'https://api-sandbox.dwolla.com';
const id = (suffix: number) => `00000000-aaaa-4000-8000-${String(suffix).padStart(12, '0')}`;
const customer = id(3);
const applicationAccount = id(12);
const from = id(7);
const to = id(8);
const customerArgs = ['--household', id(1), '--owner', id(2), '--customer', customer, '--attestation', id(4)];
const accountArgs = ['--checking', id(5), '--savings', id(6), '--checking-funding', from, '--savings-funding', to];
const workerRunArgs = ['run', '--provider', 'dwolla-sandbox', '--project-origin', project];
const workerCheckArgs = ['check-worker', '--project-origin', project];
const settings: Record<string, string> = {
  SUPABASE_URL: project,
  SUPABASE_SERVICE_ROLE_KEY: 'local-fixture-key',
  MINTEA_SAVINGS_WORKER_SECRET: 'local-worker-fixture-secret',
  MINTEA_DWOLLA_SANDBOX_KEY: 'sandbox-fixture-key',
  MINTEA_DWOLLA_SANDBOX_SECRET: 'sandbox-fixture-secret',
};

function dependencies({ operatorAttested = true, accountEligible = true, fundsFresh = true, uncertain = 0, unsuccessful = 0,
  accountPin, balanceDenied }: { operatorAttested?: boolean; accountEligible?: boolean; fundsFresh?: boolean; uncertain?: number;
    unsuccessful?: number; accountPin?: string; balanceDenied?: { status: number; code: string } } = {}) {
  const observed = new Array<{ path: string; method: string; body: Record<string, unknown> | null }>();
  const href = (path: string) => ({ href: sandbox + path });
  const bank = (funding: string, bankAccountType: string) => ({
    id: funding, type: 'bank', status: 'verified', removed: false, channels: ['ach'], bankAccountType,
    fingerprint: `synthetic-${bankAccountType}`,
    _links: { customer: href(`/customers/${customer}`), self: href(`/funding-sources/${funding}`) },
  });
  return {
    observed,
    env: (name: string) => name === 'MINTEA_DWOLLA_SANDBOX_ACCOUNT_ID' ? accountPin : settings[name],
    async request(url: string, init: RequestInit) {
      assert.equal(init.redirect, 'error');
      const target = new URL(url);
      const { pathname: path, origin } = target;
      const method = init.method ?? 'GET';
      const body = origin === project && typeof init.body === 'string' ? JSON.parse(init.body) : null;
      observed.push({ path, method, body });
      if (origin === project) {
        const headers = new Headers(init.headers);
        assert.equal(headers.get('Authorization'), 'Bearer ' + settings.SUPABASE_SERVICE_ROLE_KEY);
        if (path === '/rest/v1/rpc/check_automated_savings_customer_attestation') return Response.json(operatorAttested);
        if (path === '/rest/v1/rpc/configure_automated_savings_sandbox_enrollment') return Response.json(accountEligible);
        if (path === '/rest/v1/rpc/record_automated_savings_customer_attestation') return Response.json(true);
        if (path === '/rest/v1/rpc/revoke_automated_savings_sandbox_enrollment') return Response.json(true);
        if (path === '/rest/v1/rpc/automated_savings_review_queue_page') return Response.json({
          snapshot: 'a'.repeat(64), total: 1, next: null,
          rows: [{
            occurrence_id: id(9), due_on: '2026-12-22', status: 'unknown', verified_provider_id: false,
            operator_review_required: true, next_check_at: null, extra: 'omitted',
          }],
        });
        if (path === '/rest/v1/rpc/record_automated_savings_recovery') return Response.json(true);
        if (path === '/functions/v1/savings-transfer-worker') {
          assert.equal(headers.get('x-mintea-savings-worker-secret'), settings.MINTEA_SAVINGS_WORKER_SECRET);
          if (body.mode === 'check') return Response.json({ environment: 'sandbox', status: 'verified', extra: 'omitted' });
          return Response.json({ staged: 0, submitted: 0, reconciled: 1, skipped: 0, uncertain, unsuccessful, extra: 'omitted' });
        }
      }
      assert.equal(origin, sandbox);
      if (path === '/token') return Response.json({ access_token: 'fake', token_type: 'Bearer', expires_in: 3600 });
      assert.equal(method, 'GET');
      if (path === '/') return Response.json({ _links: { account: href(`/accounts/${applicationAccount}`) } },
        { headers: { 'Content-Type': 'application/vnd.dwolla.v1.hal+json' } });
      if (path === `/customers/${customer}`) return Response.json({
        id: customer, type: 'personal', status: 'verified',
        _links: { self: href(path) },
      });
      if (path === `/customers/${customer}/funding-sources`) return Response.json({
        _links: { customer: href(`/customers/${customer}`) },
        _embedded: { 'funding-sources': [{
          id: id(11), type: 'balance', status: 'verified', removed: false,
          _links: { customer: href(`/customers/${customer}`), self: href(`/funding-sources/${id(11)}`) },
        }, bank(from, 'checking'), bank(to, 'savings')] },
      });
      if (path === `/funding-sources/${from}/balance`) {
        if (balanceDenied) return Response.json({ code: balanceDenied.code, message: 'private fixture diagnostic' },
          { status: balanceDenied.status });
        return Response.json({
          _links: { 'funding-source': href(`/funding-sources/${from}`), self: href(path) },
          available: { currency: 'USD', value: '0.00' },
          lastUpdated: new Date(Date.now() - (fundsFresh ? 1000 : 400_000)).toISOString(),
        });
      }
      throw new Error('Unexpected network operation');
    },
  };
}

Deno.test('operator attestation checks a previously verified customer and requires explicit same-owner confirmation', async () => {
  const network = dependencies();
  await assert.rejects(runSavingsOperator(['attest', ...customerArgs], network), /confirm-same-owner/);
  assert.equal(network.observed.length, 0);

  await runSavingsOperator(['attest', ...customerArgs, '--confirm-same-owner'], network);
  assert.deepEqual(network.observed.map(({ path }) => path), [
    '/token', '/', `/customers/${customer}`, '/rest/v1/rpc/record_automated_savings_customer_attestation',
  ]);
  assert.equal(network.observed[3].body?.p_same_legal_owner_confirmed, true);
  assert.equal(network.observed[3].body?.p_attestation_reference, id(4));
});

Deno.test('Operator review shows opaque recovery state and recording an outcome requires explicit provider evidence', async () => {
  const network = dependencies();
  const review = await runSavingsOperator(['review'], network);
  assert.equal(review.exitCode, 0);
  assert.deepEqual(JSON.parse(review.output), [{
    occurrence: id(9), scheduledOn: '2026-12-22', status: 'unknown',
    providerIdVerified: false, requiresReview: true, nextCheck: null,
  }]);
  const recovery = ['resolve', '--occurrence', id(9), '--evidence', id(10), '--resolution', 'no-transfer'];
  await assert.rejects(runSavingsOperator(recovery, network), /confirm-provider-evidence/);
  await runSavingsOperator([...recovery, '--confirm-provider-evidence'], network);
  assert.deepEqual(network.observed, [
    {
      path: '/rest/v1/rpc/automated_savings_review_queue_page', method: 'POST',
      body: { p_after_id: null, p_snapshot: null },
    },
    {
      path: '/rest/v1/rpc/record_automated_savings_recovery', method: 'POST',
      body: { p_occurrence_id: id(9), p_evidence_id: id(10), p_resolution: 'no-transfer', p_provider_evidence_confirmed: true },
    },
  ]);
});

Deno.test('enrollment proves owner and account eligibility before Sandbox metadata and can check without recording', async () => {
  const network = dependencies();
  const verified = await runSavingsOperator(['enroll', ...customerArgs, ...accountArgs, '--check'], network);
  assert.deepEqual(verified, { output: 'Sandbox enrollment verified.', exitCode: 0 });
  assert.deepEqual(network.observed.filter(({ body }) => body).map(({ path, body }) => [path, body?.p_record]), [
    ['/rest/v1/rpc/check_automated_savings_customer_attestation', undefined],
    ['/rest/v1/rpc/configure_automated_savings_sandbox_enrollment', false],
  ]);

  const recording = dependencies();
  const recorded = await runSavingsOperator(['enroll', ...customerArgs, ...accountArgs], recording);
  assert.match(recorded.output, /^Sandbox accounts enrolled/);
  assert.equal(recorded.exitCode, 0);
  assert.equal(recording.observed.at(-1)?.body?.p_record, true);
  assert.equal(recording.observed.at(-1)?.body?.p_checking_funding_reference, from);
  assert.equal(recording.observed.at(-1)?.body?.p_savings_funding_reference, to);
  assert.ok(!recording.observed.some(({ path }) => path === '/transfers'));
});

Deno.test('attestation and enrollment verify the pinned Sandbox application before customer or funding calls', async () => {
  for (const [withLocalChecks, argv] of [
    [false, ['attest', ...customerArgs, '--confirm-same-owner']],
    [true, ['enroll', ...customerArgs, ...accountArgs, '--check']],
  ] as const) {
    const local = withLocalChecks ? ['/rest/v1/rpc/check_automated_savings_customer_attestation',
      '/rest/v1/rpc/configure_automated_savings_sandbox_enrollment'] : [];
    const matching = dependencies({ accountPin: applicationAccount.toUpperCase() });
    assert.equal((await runSavingsOperator([...argv], matching)).exitCode, 0);
    assert.deepEqual(matching.observed.slice(0, local.length + 3).map(({ path }) => path),
      [...local, '/token', '/', `/customers/${customer}`]);
    assert.equal(matching.observed.filter(({ path }) => path === '/token').length, 1);

    const mismatch = dependencies({ accountPin: id(99) });
    await assert.rejects(runSavingsOperator([...argv], mismatch), /different application account/);
    assert.deepEqual(mismatch.observed.map(({ path }) => path), [...local, '/token', '/']);

    for (const accountPin of ['', 'not-an-account']) {
      const malformed = dependencies({ accountPin });
      await assert.rejects(runSavingsOperator([...argv], malformed), /optional application account UUID/);
      assert.deepEqual(malformed.observed.map(({ path }) => path), local);
    }
  }
});

Deno.test('a missing attestation, incompatible local accounts or stale Sandbox balance prevents enrollment', async () => {
  const argv = ['enroll', ...customerArgs, ...accountArgs];
  const notAttested = dependencies({ operatorAttested: false });
  await assert.rejects(runSavingsOperator(argv, notAttested), /current same-owner attestation/);
  assert.equal(notAttested.observed.length, 1);
  const notEligible = dependencies({ accountEligible: false });
  await assert.rejects(runSavingsOperator(argv, notEligible), /existing Mintea accounts/);
  assert.equal(notEligible.observed.length, 2);
  const stale = dependencies({ fundsFresh: false });
  await assert.rejects(runSavingsOperator(argv, stale), /checking availability/);
  assert.ok(!stale.observed.some(({ body }) => body?.p_record === true));
});

Deno.test('an explicit Bank Balance Check scope denial gives an actionable message and records no enrollment', async () => {
  const argv = ['enroll', ...customerArgs, ...accountArgs];
  for (const [status, code, message] of [
    [401, 'InvalidScope', /Bank Balance Check permission/],
    [403, 'InvalidScope', /Bank Balance Check permission/],
    [401, 'InvalidAccessToken', /checking availability/],
    [503, 'InvalidScope', /checking availability/],
  ] as const) {
    const network = dependencies({ balanceDenied: { status, code } });
    await assert.rejects(runSavingsOperator(argv, network), (error: Error) => {
      assert.match(error.message, message);
      assert.doesNotMatch(error.message, /private fixture diagnostic/);
      return true;
    });
    assert.equal(network.observed.at(-1)?.path, `/funding-sources/${from}/balance`);
    assert.ok(!network.observed.some(({ body }) => body?.p_record === true));
  }
});

Deno.test('the operator can revoke enrollment without provider calls and run exactly one authorized worker tick', async () => {
  const revocation = dependencies();
  await runSavingsOperator(['revoke', ...customerArgs], revocation);
  assert.deepEqual(revocation.observed.map(({ path }) => path), ['/rest/v1/rpc/revoke_automated_savings_sandbox_enrollment']);

  const tick = dependencies();
  const result = await runSavingsOperator(workerRunArgs, tick);
  assert.equal(result.exitCode, 0);
  assert.deepEqual(JSON.parse(result.output),
    { staged: 0, submitted: 0, reconciled: 1, skipped: 0, uncertain: 0, unsuccessful: 0 });
  assert.deepEqual(tick.observed, [{
    path: '/functions/v1/savings-transfer-worker', method: 'POST', body: { provider: 'dwolla-sandbox' },
  }]);

  const blocked = dependencies();
  await assert.rejects(runSavingsOperator(['run', '--provider', 'simulator'], blocked), /isolated local/);
  await assert.rejects(runSavingsOperator(['run', '--provider', 'production'], blocked), /Usage/);
  await assert.rejects(runSavingsOperator(['run', '--provider', 'dwolla-sandbox'], {
    ...blocked, env: (name) => name === 'SUPABASE_URL' ? 'https://synthetic.supabase.co.evil.example' : settings[name],
  }), /HTTPS Supabase project origin/);
  assert.deepEqual(blocked.observed, []);
});

Deno.test('hosted worker commands require a matching independently pinned origin before sending credentials', async () => {
  const network = dependencies();
  for (const args of [workerCheckArgs, workerRunArgs]) {
    await assert.rejects(runSavingsOperator(args.slice(0, -2), network), /--project-origin/);
    await assert.rejects(runSavingsOperator(args, {
      ...network, env: (name) => name === 'SUPABASE_URL' ? 'https://wrong-project.supabase.co' : settings[name],
    }), /matches SUPABASE_URL/);
  }
  assert.deepEqual(network.observed, []);
});

Deno.test('the operator can verify deployed access with a request that older workers reject', async () => {
  const network = dependencies();
  const result = await runSavingsOperator(workerCheckArgs, network);
  assert.equal(result.exitCode, 0);
  assert.deepEqual(JSON.parse(result.output), { environment: 'sandbox', status: 'verified' });
  assert.deepEqual(network.observed, [{
    path: '/functions/v1/savings-transfer-worker', method: 'POST', body: { mode: 'check' },
  }]);
  await assert.rejects(runSavingsOperator(workerCheckArgs, {
    ...network, request: () => Promise.resolve(Response.json({ error: 'fictional diagnostic' }, { status: 400 })),
  }), /^Error: The worker did not verify Dwolla Sandbox access\./);
});

Deno.test('a worker invocation refuses matching credentials before sending a request', async () => {
  const network = dependencies();
  await assert.rejects(runSavingsOperator(workerRunArgs, {
    ...network,
    env: (name) => name === 'MINTEA_SAVINGS_WORKER_SECRET' ? settings.SUPABASE_SERVICE_ROLE_KEY : settings[name],
  }), /separate service credentials/);
  assert.deepEqual(network.observed, []);
});

Deno.test('the scheduler reports uncertain and unsuccessful outcomes without issuing another tick', async () => {
  for (const [uncertain, unsuccessful, exitCode] of [[1, 0, 2], [0, 1, 3], [1, 1, 2]]) {
    const network = dependencies({ uncertain, unsuccessful });
    const result = await runSavingsOperator(workerRunArgs, network);
    assert.equal(result.exitCode, exitCode);
    assert.deepEqual(JSON.parse(result.output), { staged: 0, submitted: 0, reconciled: 1, skipped: 0, uncertain, unsuccessful });
    assert.deepEqual(network.observed, [{
      path: '/functions/v1/savings-transfer-worker', method: 'POST', body: { provider: 'dwolla-sandbox' },
    }]);
  }
});
