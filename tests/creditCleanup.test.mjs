import assert from 'node:assert/strict';
import test from 'node:test';
import { cleanupCreditReports, runCreditCleanupCommand } from '../scripts/credit-cleanup.ts';
import { handleCreditCleanup } from '../supabase/functions/credit-report/cleanup.ts';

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
