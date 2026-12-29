import assert from 'node:assert/strict';
import test from 'node:test';
import { cleanupCreditReports, runCreditCleanupCommand } from '../scripts/credit-cleanup.ts';
import { handleCreditCleanup } from '../supabase/functions/credit-report/cleanup.ts';
import { inspectSpinwheel, loadSpinwheelSandbox, spinwheelConfiguration } from '../supabase/functions/credit-report/configuration.ts';

const local = 'http://127.0.0.1:54351';
const env = (overrides={}) => key => ({
  SUPABASE_URL:local, SUPABASE_SERVICE_ROLE_KEY:'fixture-server', MINTEA_CREDIT_CLEANUP_SECRET:'fixture-credit',
  ...overrides,
})[key];
const response = {
  completed:2, pendingInBatch:1, retention:{purged:4,minimized:5},
  recovery:{open:8,awaitingProviderEvidence:3,retryScheduled:2,owner:'never-show'},
  provider:'not-for-logs',
};

test('Cleanup posts once to the configured worker with independent authorizations and returns only aggregate counts',async()=>{
  const result = await cleanupCreditReports(env(), async (url, options) => {
    assert.equal(url,local+'/functions/v1/credit-report');
    assert.equal(options.method,'POST');
    assert.equal(options.redirect,'error');
    assert.equal(options.headers.Authorization,'Bearer fixture-server');
    assert.equal(options.headers['x-mintea-credit-cleanup-secret'],'fixture-credit');
    assert.equal(options.body,'{}');
    return Response.json(response);
  });
  assert.deepEqual(result,{completed:2,pendingInBatch:1,open:8,awaitingProviderEvidence:3,retryScheduled:2,purged:4,minimized:5});
});
test('Missing credentials, untrusted destinations and partial cleanup receipts fail closed',async()=>{
  let calls=0;
  for (const change of [
    {SUPABASE_URL:'https://project.supabase.co.example.test'},
    {SUPABASE_URL:'https://someone@project.supabase.co'}, {SUPABASE_URL:'http://project.supabase.co'},
    {SUPABASE_URL:'https://project.supabase.co/?proxy'}, {SUPABASE_SERVICE_ROLE_KEY:''},
    {MINTEA_CREDIT_CLEANUP_SECRET:'fixture-server'},
  ]) await assert.rejects(cleanupCreditReports(env(change),async()=>{calls++;return Response.json(response);}));
  assert.equal(calls,0);
  for (const failure of [{recovery:null},{retention:null},{completed:-1},{pendingInBatch:'invalid'}]) {
    await assert.rejects(cleanupCreditReports(env(),async()=>Response.json({...response,...failure})));
  }
  await assert.rejects(cleanupCreditReports(env(),async()=>new Response('private',{status:503})),/could not be confirmed/);
});

test('A read-only check returns only counts and distinguishes clear, outstanding and evidence-required queues', async () => {
  for (const [recovery, exitCode] of [
    [{ open: 0, retryScheduled: 0, awaitingProviderEvidence: 0 }, 0],
    [{ open: 2, retryScheduled: 2, awaitingProviderEvidence: 0 }, 3],
    [{ open: 2, retryScheduled: 1, awaitingProviderEvidence: 1 }, 2],
  ]) {
    let calls = 0;
    const result = await runCreditCleanupCommand(['--check'], env(), async (url, request) => {
      calls++;
      assert.equal(url, local + '/functions/v1/credit-report');
      assert.equal(request.method, 'GET');
      assert.equal(request.body, undefined);
      assert.equal(request.redirect, 'error');
      assert.equal(request.cache, 'no-store');
      assert.equal(request.headers.Authorization, 'Bearer fixture-server');
      assert.equal(request.headers['x-mintea-credit-cleanup-secret'], 'fixture-credit');
      return Response.json({ recovery: { ...recovery, case: 'private-fixture' }, raw: 'private-fixture' });
    });
    assert.equal(calls, 1);
    assert.deepEqual(result, { summary: recovery, exitCode });
  }
  const result = await runCreditCleanupCommand([], env(), async (_url, request) => {
    assert.equal(request.method, 'POST');
    return Response.json({ ...response, recovery: { open: 1, retryScheduled: 1, awaitingProviderEvidence: 0 } });
  });
  assert.equal(result.exitCode, 0, 'the existing mutating pass keeps its exit convention');
});

test('A check rejected by an older worker or invalid count response cannot fall back to mutation', async () => {
  for (const reply of [
    new Response('Use POST', { status: 405 }),
    Response.json({ recovery: { open: 0, retryScheduled: 1, awaitingProviderEvidence: 0 } }),
    Response.json({ recovery: { open: 1, retryScheduled: 1, awaitingProviderEvidence: 2 } }),
    Response.json({ recovery: null }),
  ]) {
    const methods = [];
    await assert.rejects(runCreditCleanupCommand(['--check'], env(), async (_url, request) => {
      methods.push(request.method);
      return reply;
    }), /could not be confirmed|incomplete/);
    assert.deepEqual(methods, ['GET']);
  }
  await assert.rejects(runCreditCleanupCommand(['--check', '--run'], env(), async () => assert.fail('Unexpected request')),
    /Expected --check/);
});

test('The Edge operator accepts only independently authorized GET checks and keeps the pass separate', async () => {
  const credentials = { serviceKey: 'fixture-server', secret: 'fixture-credit' };
  const makeRequest = (method, secret = credentials.secret, serviceKey = credentials.serviceKey) => new Request(local, {
    method, headers: { Authorization: `Bearer ${serviceKey}`, 'x-mintea-credit-cleanup-secret': secret },
  });
  const calls = [];
  const work = {
    readSummary: async () => {
      calls.push('summary');
      return { data: response.recovery, error: null };
    },
    runPass: async () => {
      calls.push('mutating pass');
      return new Response(null, { status: 204 });
    },
  };
  for (const request of [makeRequest('GET', 'incorrect'), makeRequest('GET', credentials.secret, 'incorrect')]) {
    await assert.rejects(handleCreditCleanup(request, credentials, work), { status: 401 });
  }
  await assert.rejects(handleCreditCleanup(makeRequest('GET', credentials.serviceKey),
    { ...credentials, secret: credentials.serviceKey }, work), { status: 401 });
  await assert.rejects(handleCreditCleanup(makeRequest('PUT'), credentials, work), { status: 405 });
  assert.deepEqual(calls, []);
  const status = await handleCreditCleanup(makeRequest('GET'), credentials, work);
  assert.deepEqual(await status.json(), { recovery: { open: 8, awaitingProviderEvidence: 3, retryScheduled: 2 } });
  assert.deepEqual(calls, ['summary']);
  assert.equal((await handleCreditCleanup(makeRequest('POST'), credentials, work)).status, 204);
  assert.deepEqual(calls, ['summary', 'mutating pass']);
});

test('The Edge operator hides invalid inventory and database diagnostics when checking status', async () => {
  const credentials = { serviceKey: 'fixture-server', secret: 'fixture-credit' };
  const request = new Request(local, {
    headers: { Authorization: 'Bearer fixture-server', 'x-mintea-credit-cleanup-secret': 'fixture-credit' },
  });
  for (const result of [
    { data: null, error: new Error('private-fixture') },
    { data: { open: -1, awaitingProviderEvidence: 0, retryScheduled: 0 }, error: null },
  ]) {
    await assert.rejects(handleCreditCleanup(request, credentials, {
      readSummary: async () => result,
      runPass: async () => assert.fail('Unexpected mutating pass'),
    }), { message: 'Could not verify cleanup counts.', status: 503 });
  }
});

const configuredTester = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const testConfig = {
  MINTEA_SPINWHEEL_SANDBOX_ENABLED: 'true',
  MINTEA_SPINWHEEL_SANDBOX_KEY: 'fixture-vendor',
  MINTEA_SPINWHEEL_TEST_PHONE: '+12025550123',
  MINTEA_SPINWHEEL_TESTER_ID: configuredTester,
  SUPABASE_ANON_KEY: 'fixture-anon',
};
const enrolled = { enrolled: true, eligibleHousehold: true, verifiedFactor: true };
const settings = {
  enabled: true, vendorKeyConfigured: true, phoneConfigured: true, testerConfigured: true,
  pdfKeyConfigured: false, ...enrolled,
};
const emptyQueue = { open: 0, retryScheduled: 0, awaitingProviderEvidence: 0 };

test('the release keeps a configured, enrolled Spinwheel case unavailable for new provider work', async () => {
  const configured = spinwheelConfiguration(env(testConfig));
  assert.equal(configured.enabled, false);
  assert.equal(configured.apiKey, 'fixture-vendor', 'the existing withdrawal adapter can still authenticate');
  for (const action of ['status', 'connect', 'verify', 'pull', 'read', 'pdf']) {
    assert.equal(loadSpinwheelSandbox(env(testConfig), configuredTester, action, configuredTester), null);
  }
  assert.equal(typeof loadSpinwheelSandbox(env(testConfig), configuredTester, 'revoke', null), 'function');
  const inspection = await inspectSpinwheel(env(testConfig), async () => ({ data: enrolled, error: null }));
  assert.deepEqual(inspection, { ...settings, enabled: false });
});

test('Spinwheel checks read the configured tester and aggregate counts without starting a provider or cleanup action', async () => {
  let calls = 0;
  const inspect = () => inspectSpinwheel(env(testConfig), async tester => {
    calls++;
    assert.equal(tester, configuredTester);
    return { data: { ...enrolled, raw: 'private' }, error: null };
  }, true);
  const result = await runCreditCleanupCommand(['--check-spinwheel'], env(), async (url, request) => {
    assert.equal(url, local + '/functions/v1/credit-report?check=spinwheel');
    assert.equal(request.method, 'GET');
    assert.equal(request.body, undefined);
    assert.equal(request.cache, 'no-store');
    assert.equal(request.redirect, 'error');
    const response = await handleCreditCleanup(new Request(url, request),
      { serviceKey: 'fixture-server', secret: 'fixture-credit' }, {
        readSummary: async () => ({ data: { ...emptyQueue, cases: ['private'] }, error: null }),
        readSpinwheel: inspect,
        runPass: async () => assert.fail('Unexpected cleanup'),
      });
    const body = await response.json();
    assert.deepEqual(body, { recovery: emptyQueue, spinwheel: settings });
    return Response.json({ ...body, spinwheel: { ...body.spinwheel, raw: 'private' }, raw: 'private' });
  });
  assert.equal(calls, 1);
  assert.deepEqual(result, { summary: { ...emptyQueue, spinwheel: settings }, exitCode: 0 });
});

test('Spinwheel inspection cannot be downgraded to cleanup and rejects missing, contradictory or untyped flags', async () => {
  const path = local + '/?check=spinwheel';
  const headers = { Authorization: 'Bearer fixture-server', 'x-mintea-credit-cleanup-secret': 'fixture-credit' };
  const credentials = { serviceKey: 'fixture-server', secret: 'fixture-credit' };
  const noAccess = () => assert.fail('No work should run');
  for (const request of [
    new Request(path, { method: 'POST', headers }),
    new Request(path + '&check=other', { headers }),
    new Request(path, { headers: { ...headers, Authorization: 'Bearer other' } }),
    new Request(path, { headers: { ...headers, 'x-mintea-credit-cleanup-secret': 'other' } }),
  ]) {
    await assert.rejects(handleCreditCleanup(request, credentials,
      { readSummary: noAccess, runPass: noAccess, readSpinwheel: noAccess }),
      e => e.status === 400 || e.status === 401);
  }
  for (const spinwheel of [undefined, null, {}, { ...settings, vendorKeyConfigured: 'private' },
    { ...settings, enrolled: false }, { ...settings, testerConfigured: false }, { ...settings, eligibleHousehold: false }]) {
    await assert.rejects(handleCreditCleanup(new Request(path, { headers }), credentials, {
      readSummary: async () => ({ data: emptyQueue, error: null }),
      readSpinwheel: async () => spinwheel, runPass: noAccess,
    }), { status: 503 });
    const methods = [];
    await assert.rejects(runCreditCleanupCommand(['--check-spinwheel'], env(), async (_, request) => {
      methods.push(request.method);
      return Response.json({ recovery: emptyQueue, spinwheel });
    }), /incomplete/);
    assert.deepEqual(methods, ['GET']);
  }
  await assert.rejects(runCreditCleanupCommand(['--check-spinwheel', configuredTester], env(), noAccess), /Expected/);
});

test('Spinwheel diagnostics distinguish incomplete configuration from queued cleanup and optional PDF access', async () => {
  for (const [check, recovery, exitCode] of [
    [{ ...settings, enabled: false }, emptyQueue, 4],
    [{ ...settings, phoneConfigured: false }, emptyQueue, 4],
    [{ ...settings, vendorKeyConfigured: false }, emptyQueue, 4],
    [{ ...settings, verifiedFactor: false }, emptyQueue, 4],
    [{ ...settings, verifiedFactor: false }, { ...emptyQueue, open: 1 }, 3],
    [{ ...settings, enabled: false }, { ...emptyQueue, open: 1, awaitingProviderEvidence: 1 }, 2],
    [{ ...settings, pdfKeyConfigured: true }, emptyQueue, 0],
  ]) {
    const result = await runCreditCleanupCommand(['--check-spinwheel'], env(),
      async () => Response.json({ recovery, spinwheel: check }));
    assert.equal(result.exitCode, exitCode);
  }
  const invalid = env({ ...testConfig, MINTEA_SPINWHEEL_TESTER_ID: 'bad', MINTEA_SPINWHEEL_TEST_PHONE: '+11025550123' });
  const diagnostic = await inspectSpinwheel(invalid, async tester => {
    assert.equal(tester, null);
    return { data: { enrolled: false, eligibleHousehold: false, verifiedFactor: false }, error: null };
  }, true);
  assert.deepEqual(diagnostic, { ...settings, testerConfigured: false, phoneConfigured: false,
    enrolled: false, eligibleHousehold: false, verifiedFactor: false });
  assert.equal(await inspectSpinwheel(env(testConfig), async () => ({ data: enrolled, error: new Error('private') })), null);
  for (const value of ['fixture-server', 'fixture-credit', 'fixture-anon', 'has space', '']) {
    assert.equal(spinwheelConfiguration(env({ ...testConfig, MINTEA_SPINWHEEL_SANDBOX_KEY: value })).apiKey, undefined);
  }
  const reused = spinwheelConfiguration(env({ ...testConfig,
    MINTEA_CREDIT_REVIEW_SECRET: '01'.repeat(32), MINTEA_SPINWHEEL_SANDBOX_KEY: '01'.repeat(32) }));
  assert.equal(reused.apiKey, undefined);
  assert.equal(reused.reviewKey, undefined);
  const revoke = spinwheelConfiguration(env({ ...testConfig, MINTEA_SPINWHEEL_SANDBOX_ENABLED: 'false' }));
  assert.equal(revoke.enabled, false);
  assert.equal(revoke.apiKey, 'fixture-vendor', 'the configured key stays available for withdrawal');
});
