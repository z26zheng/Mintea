import assert from 'node:assert/strict';
import test from 'node:test';
import { cleanupCreditReports } from '../scripts/credit-cleanup.ts';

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
