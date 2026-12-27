import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkDwollaSandbox } from '../scripts/check-dwolla-sandbox.mjs';

const env = {
  MINTEA_DWOLLA_SANDBOX_CHECK: '1',
  MINTEA_DWOLLA_SANDBOX_KEY: 'fictional-key',
  MINTEA_DWOLLA_SANDBOX_SECRET: 'fictional-secret',
};
const origin = 'https://api-sandbox.dwolla.com';
const hal = 'application/vnd.dwolla.v1.hal+json';
const token = { access_token: 'fictional-bearer', token_type: 'Bearer', expires_in: 3599 };
const account = { href: `${origin}/accounts/a0000000-0000-4000-8000-000000000001` };
const verified = { environment: 'sandbox', status: 'verified' };

function rootResponse(links) {
  return Response.json({ _links: links }, { headers: { 'Content-Type': `${hal}; charset=utf-8` } });
}

function scripted(...responses) {
  const calls = [];
  return {
    calls,
    request: async (url, init) => {
      calls.push({ url, init });
      const response = responses[calls.length - 1];
      if (response instanceof Error) throw response;
      return response;
    },
  };
}

test('authenticates against the fixed Sandbox host and reads only the API root', async () => {
  const links = { account, customers: { href: `${origin}/customers` }, unrelated: { href: 'https://example.test/' } };
  const { calls, request } = scripted(Response.json(token), rootResponse(links));
  assert.deepEqual(await checkDwollaSandbox({ ...env, MINTEA_DWOLLA_SANDBOX_ORIGIN: 'https://example.test' }, request), verified);
  assert.deepEqual(calls.map(({ url, init }) => [url, init.method]), [
    [`${origin}/token`, 'POST'], [`${origin}/`, 'GET'],
  ]);
  const [exchange, read] = calls.map(call => call.init);
  assert.deepEqual(exchange.headers, {
    Accept: 'application/json',
    Authorization: 'Basic ' + Buffer.from('fictional-key:fictional-secret').toString('base64'),
    'Content-Type': 'application/x-www-form-urlencoded',
  });
  assert.equal(exchange.body, 'grant_type=client_credentials');
  assert.deepEqual(read.headers, { Accept: hal, Authorization: 'Bearer fictional-bearer' });
  assert.equal(read.body, undefined);
  for (const { init } of calls) {
    assert.equal(init.redirect, 'error');
    assert.equal(init.cache, 'no-store');
    assert.equal(init.credentials, 'omit');
    assert.equal(init.referrerPolicy, 'no-referrer');
    assert.equal(init.signal.aborted, false);
  }
});

test('requires deliberate opt-in, TLS verification, and usable credentials before requesting a token', async () => {
  const { calls, request } = scripted();
  for (const change of [
    { MINTEA_DWOLLA_SANDBOX_CHECK: undefined },
    { NODE_TLS_REJECT_UNAUTHORIZED: '0' },
    { MINTEA_DWOLLA_SANDBOX_KEY: 'fictional:key' },
    { MINTEA_DWOLLA_SANDBOX_SECRET: 'fictional-secret\n' },
    { MINTEA_DWOLLA_SANDBOX_SECRET: '' },
  ]) {
    assert.deepEqual(await checkDwollaSandbox({ ...env, ...change }, request), { error: 'invalid_configuration' });
  }
  assert.equal(calls.length, 0);
});

test('stops after auth failures without exposing provider diagnostics', async () => {
  for (const [response, error] of [
    [new Response('fictional diagnostic', { status: 401 }), 'sandbox_credentials_rejected'],
    [Response.redirect('https://example.test/collect', 307), 'sandbox_authentication_failed'],
    [new Response('fictional diagnostic', { status: 429 }), 'sandbox_authentication_failed'],
    [new Response('fictional incomplete JSON', { headers: { 'Content-Type': 'application/json' } }), 'sandbox_authentication_failed'],
    [Response.json({ ...token, token_type: 'Unknown' }), 'sandbox_authentication_failed'],
    [Response.json({ ...token, expires_in: 0 }), 'sandbox_authentication_failed'],
    [Response.json({ ...token, access_token: 'fictional-bearer\r\n' }), 'sandbox_authentication_failed'],
    [new Error('fictional transport diagnostic'), 'sandbox_authentication_failed'],
  ]) {
    const { calls, request } = scripted(response);
    assert.deepEqual(await checkDwollaSandbox(env, request), { error });
    assert.equal(calls.length, 1);
  }
});

test('rejects malformed, redirected, and foreign root responses without opening their links', async () => {
  for (const response of [
    Response.redirect('https://example.test/collect'),
    new Response('fictional diagnostic', { status: 403 }),
    rootResponse({}),
    rootResponse({ account: { href: 'https://example.test/accounts/a0000000-0000-4000-8000-000000000001' } }),
    rootResponse({ account: { href: `${account.href}?q=fictional` } }),
    Response.json({ _links: { account } }),
    new Response('fictional incomplete JSON', { headers: { 'Content-Type': hal } }),
    new Error('fictional transport diagnostic'),
  ]) {
    const { calls, request } = scripted(Response.json(token), response);
    assert.deepEqual(await checkDwollaSandbox(env, request), { error: 'sandbox_root_failed' });
    assert.equal(calls.length, 2);
  }
});

test('the CLI accepts environment settings only and prints fixed success or failure output', () => {
  const command = fileURLToPath(new URL('../scripts/check-dwolla-sandbox.mjs', import.meta.url));
  // Override fetch even on an unexpected request so the subprocess stays offline.
  const preload = `globalThis.fetch = async (url, init) => {
    if (process.env.FICTIONAL_FAILURE === '1') throw new Error(process.env.MINTEA_DWOLLA_SANDBOX_SECRET);
    if (url === '${origin}/token' && init.method === 'POST') return Response.json(${JSON.stringify(token)});
    if (url === '${origin}/' && init.method === 'GET') {
      return Response.json({ _links: { account: ${JSON.stringify(account)} } }, { headers: { 'Content-Type': '${hal}' } });
    }
    throw new Error('unexpected request');
  };`;
  function run(overrides = {}, args = []) {
    return spawnSync(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(preload), command, ...args], {
      env: { ...env, ...overrides }, encoding: 'utf8', timeout: 5000,
    });
  }
  const success = run();
  assert.equal(success.status, 0);
  assert.equal(success.stderr, '');
  assert.deepEqual(JSON.parse(success.stdout), verified);
  for (const [result, error] of [
    [run({ FICTIONAL_FAILURE: '1' }), 'sandbox_authentication_failed'],
    [run({ MINTEA_DWOLLA_SANDBOX_CHECK: '' }), 'invalid_configuration'],
    [run({}, ['unexpected-argument']), 'invalid_configuration'],
  ]) {
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.deepEqual(JSON.parse(result.stderr), { error });
  }
});
