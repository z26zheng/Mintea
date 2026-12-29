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
const accountId = 'a0000000-0000-4000-8000-000000000001';
const differentAccountId = 'a0000000-0000-4000-8000-000000000002';
const account = { href: `${origin}/accounts/${accountId}` };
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

test('matches the optional Sandbox application account pin before reporting verification', async () => {
  const setting = 'MINTEA_DWOLLA_SANDBOX_ACCOUNT_ID';
  for (const expected of [accountId, accountId.toUpperCase(), differentAccountId]) {
    const fixture = scripted(Response.json(token), rootResponse({ account }));
    assert.deepEqual(await checkDwollaSandbox({ ...env, [setting]: expected }, fixture.request),
      expected === differentAccountId ? { error: 'sandbox_account_mismatch' } : verified);
    assert.equal(fixture.calls.length, 2);
  }
  const invalid = scripted();
  for (const expected of ['', ' ', 'not-a-uuid', `${accountId}\n`, account.href, null]) {
    assert.deepEqual(await checkDwollaSandbox({ ...env, [setting]: expected }, invalid.request), { error: 'invalid_configuration' });
  }
  assert.equal(invalid.calls.length, 0);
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

test('rejects followed or wrong-URL token and root replies', async () => {
  for (const stage of ['token', 'root']) {
    const body = stage === 'token' ? token : { _links: { account } };
    const type = stage === 'token' ? 'application/json' : hal;
    const error = stage === 'token' ? 'sandbox_authentication_failed' : 'sandbox_root_failed';
    const followed = Response.json(body, { headers: { 'Content-Type': type } });
    Object.defineProperty(followed, 'redirected', { value: true });
    const wrongUrl = Response.json(body, { headers: { 'Content-Type': type } });
    Object.defineProperty(wrongUrl, 'url', { value: `${origin}/unexpected` });
    for (const response of [followed, wrongUrl]) {
      const fixture = scripted(...(stage === 'token' ? [] : [Response.json(token)]), response);
      assert.deepEqual(await checkDwollaSandbox(env, fixture.request), { error });
      assert.equal(fixture.calls.length, stage === 'token' ? 1 : 2);
    }
  }
});

test('cancels oversized token and root bodies at the declared and streamed limits', async () => {
  const limit = 64 * 1024;
  for (const stage of ['token', 'root']) {
    const body = stage === 'token' ? token : { _links: { account } };
    const json = JSON.stringify(body);
    const type = stage === 'token' ? 'application/json' : hal;
    const error = stage === 'token' ? 'sandbox_authentication_failed' : 'sandbox_root_failed';
    const padded = new TextEncoder().encode(json.padEnd(limit + 1));
    for (const declareLength of [true, false]) {
      let pulls = 0;
      let cancelled = false;
      const chunks = [padded.subarray(0, limit / 2), padded.subarray(limit / 2, limit), padded.subarray(limit)];
      const stream = new ReadableStream({
        pull(controller) {
          const chunk = chunks[pulls++];
          if (chunk) controller.enqueue(chunk);
          else controller.close();
        },
        cancel() { cancelled = true; },
      }, { highWaterMark: 0 });
      const headers = { 'Content-Type': type };
      if (declareLength) headers['Content-Length'] = String(padded.length);
      const fixture = scripted(...(stage === 'token' ? [] : [Response.json(token)]), new Response(stream, { headers }));
      assert.deepEqual(await checkDwollaSandbox(env, fixture.request), { error });
      assert.equal(fixture.calls.length, stage === 'token' ? 1 : 2);
      assert.equal(pulls, declareLength ? 0 : 3);
      assert.equal(cancelled, true);
    }
  }
});

test('the deadline covers stalled token and root headers and bodies', async t => {
  let deadline;
  t.mock.method(AbortSignal, 'timeout', (milliseconds) => {
    assert.equal(milliseconds, 6500);
    deadline = new AbortController();
    return deadline.signal;
  });
  for (const stage of ['token', 'root']) {
    for (const stallBody of [false, true]) {
      let cancelled = false;
      let calls = 0;
      const result = await checkDwollaSandbox(env, (url) => {
        calls++;
        if (stage === 'root' && url.endsWith('/token')) return Promise.resolve(Response.json(token));
        const controller = deadline;
        if (!stallBody) {
          setTimeout(() => controller.abort(), 0);
          return new Promise(() => {});
        }
        return Promise.resolve(new Response(new ReadableStream({
          pull() { setTimeout(() => controller.abort(), 0); },
          cancel() { cancelled = true; },
        }), { headers: { 'Content-Type': stage === 'token' ? 'application/json' : hal } }));
      });
      assert.deepEqual(result, { error: stage === 'token' ? 'sandbox_authentication_failed' : 'sandbox_root_failed' });
      assert.equal(calls, stage === 'token' ? 1 : 2);
      assert.equal(cancelled, stallBody);
    }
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
    [run({ MINTEA_DWOLLA_SANDBOX_ACCOUNT_ID: differentAccountId }), 'sandbox_account_mismatch'],
    [run({ MINTEA_DWOLLA_SANDBOX_ACCOUNT_ID: '' }), 'invalid_configuration'],
    [run({ MINTEA_DWOLLA_SANDBOX_CHECK: '' }), 'invalid_configuration'],
    [run({}, ['unexpected-argument']), 'invalid_configuration'],
  ]) {
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.deepEqual(JSON.parse(result.stderr), { error });
  }
});
