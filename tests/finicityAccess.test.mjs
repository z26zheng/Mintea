import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkFinicityAccess } from '../scripts/check-finicity-access.mjs';

const customer = { id: '1234567', username: 'mock-customer_1', type: 'testing' };
const page = { displaying: 1, moreAvailable: false, found: 1, customers: [customer] };
const token = 'fictional-temporary-token';
const env = {
  MINTEA_FINICITY_ACCESS_QA: '1',
  MINTEA_FINICITY_SANDBOX_APP_KEY: 'fictional-app-key',
  MINTEA_FINICITY_SANDBOX_PARTNER_ID: 'fictional-partner',
  MINTEA_FINICITY_SANDBOX_PARTNER_SECRET: 'fictional-partner-secret',
  MINTEA_FINICITY_TEST_CUSTOMER: customer.id,
  MINTEA_FINICITY_TEST_USERNAME: customer.username,
};

function scripted(...responses) {
  const calls = [];
  return {
    calls,
    request: async (url, init) => {
      const response = responses[calls.length];
      calls.push({ url, ...init });
      if (response instanceof Error) throw response;
      return response instanceof Response ? response : Response.json(response);
    },
  };
}

test('Finicity authenticates once and performs one exact testing customer lookup', async () => {
  const { request, calls } = scripted({ token }, page);
  assert.deepEqual(await checkFinicityAccess(env, request), { status: 'testing_customer_verified' });
  assert.deepEqual(calls.map(({ url, method }) => [method, url]), [
    ['POST', 'https://api.finicity.com/aggregation/v2/partners/authentication'],
    ['GET', 'https://api.finicity.com/aggregation/v1/customers?type=testing&username=mock-customer_1'],
  ]);
  assert.deepEqual(JSON.parse(calls[0].body), {
    partnerId: env.MINTEA_FINICITY_SANDBOX_PARTNER_ID,
    partnerSecret: env.MINTEA_FINICITY_SANDBOX_PARTNER_SECRET,
  });
  assert.deepEqual(calls[0].headers, {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    'Finicity-App-Key': env.MINTEA_FINICITY_SANDBOX_APP_KEY,
  });
  assert.deepEqual(calls[1].headers, {
    Accept: 'application/json',
    'Finicity-App-Key': env.MINTEA_FINICITY_SANDBOX_APP_KEY,
    'Finicity-App-Token': token,
  });
  assert.equal(calls[1].body, undefined);
  assert.ok(calls[0].signal instanceof AbortSignal);
  for (const call of calls) {
    assert.equal(call.signal, calls[0].signal);
    assert.equal(call.redirect, 'error');
    assert.equal(call.cache, 'no-store');
    assert.equal(call.credentials, 'omit');
    assert.equal(call.referrerPolicy, 'no-referrer');
  }

  const withoutFound = scripted({ token }, { ...page, found: undefined });
  assert.deepEqual(await checkFinicityAccess(env, withoutFound.request), { status: 'testing_customer_verified' });
});

test('Finicity makes no request without its access opt-in, credentials and exact fictional identity', async () => {
  const { calls, request } = scripted();
  const invalid = [
    ...Object.keys(env).map(key => ({ [key]: undefined })),
    { MINTEA_FINICITY_ACCESS_QA: 'true' },
    { MINTEA_FINICITY_TEST_CUSTOMER: '000123' },
    { MINTEA_FINICITY_TEST_CUSTOMER: '123/456' },
    { MINTEA_FINICITY_TEST_USERNAME: 'mock&search=all' },
    { MINTEA_FINICITY_TEST_USERNAME: 'mock@example.invalid' },
    { MINTEA_FINICITY_TEST_USERNAME: 'mock' },
    { MINTEA_FINICITY_TEST_USERNAME: 'mock-customer_1\n' },
    { MINTEA_FINICITY_SANDBOX_PARTNER_SECRET: 'fictional-secret\n' },
    { NODE_TLS_REJECT_UNAUTHORIZED: '0' },
  ];
  for (const changes of invalid) {
    assert.deepEqual(await checkFinicityAccess({ ...env, ...changes }, request), { error: 'invalid_configuration' });
  }
  assert.equal(calls.length, 0);
});

test('Finicity stops after rejected, redirected or malformed authentication', async () => {
  const redirected = Response.json({ token });
  Object.defineProperty(redirected, 'redirected', { value: true });
  for (const response of [
    Response.json({ message: 'fictional-credential-detail' }, { status: 401 }),
    Response.json({ token }, { status: 429 }),
    Response.redirect('https://example.invalid/redirect'),
    redirected,
    new Response(JSON.stringify({ token })),
    new Response('{ invalid-json', { headers: { 'content-type': 'application/json' } }),
    { token: `${token}\n` },
    {},
    new Error('fictional-network-detail'),
  ]) {
    const { request, calls } = scripted(response);
    assert.deepEqual(await checkFinicityAccess(env, request), { error: 'sandbox_authentication_failed' });
    assert.equal(calls.length, 1);
  }
});

test('Finicity verifies a complete page and the exact testing customer without taking another page', async () => {
  const wrongUrl = Response.json(page);
  Object.defineProperty(wrongUrl, 'url', { value: 'https://api.finicity.com/aggregation/v1/customers' });
  for (const response of [
    null,
    { ...page, customers: [], displaying: 0, found: 0 },
    { ...page, customers: [customer, customer] },
    { ...page, displaying: 2 },
    { ...page, moreAvailable: true },
    { ...page, moreAvailable: 'false' },
    { ...page, moreAvailable: undefined },
    { ...page, found: 2 },
    { ...page, customers: [null] },
    { ...page, customers: [{ ...customer, id: '7654321' }] },
    { ...page, customers: [{ ...customer, id: Number(customer.id) }] },
    { ...page, customers: [{ ...customer, username: customer.username.toUpperCase() }] },
    { ...page, customers: [{ ...customer, type: 'active' }] },
    Response.redirect('https://example.invalid/redirect'),
    wrongUrl,
    new Error('fictional-customer-detail'),
  ]) {
    const { request, calls } = scripted({ token }, response);
    assert.deepEqual(await checkFinicityAccess(env, request), { error: 'testing_customer_unverified' });
    assert.equal(calls.length, 2);
  }
});

test('Finicity proof rejects rounded counts and bounds both replies with one streaming budget', async () => {
  const headers = { 'content-type': 'application/json' };
  for (const field of ['displaying', 'found']) {
    const rounded = new Response(JSON.stringify(page).replace(`"${field}":1`, `"${field}":1.00000000000000001`), { headers });
    const { request } = scripted({ token }, rounded);
    assert.deepEqual(await checkFinicityAccess(env, request), { error: 'testing_customer_unverified' });
  }
  const duplicateType = new Response(JSON.stringify(page).replace('"type":"testing"', '"type":"active","type":"testing"'), { headers });
  assert.deepEqual(await checkFinicityAccess(env, scripted({ token }, duplicateType).request), { error: 'testing_customer_unverified' });
  const declared = new Response(JSON.stringify({ token }), { headers: { ...headers, 'content-length': '65537' } });
  const failedAuth = scripted(declared);
  assert.deepEqual(await checkFinicityAccess(env, failedAuth.request), { error: 'sandbox_authentication_failed' });
  assert.equal(failedAuth.calls.length, 1);

  const first = Response.json({ token, padding: ' '.repeat(40_000) });
  let cancelled = false;
  const second = new Response(new ReadableStream({
    start(stream) { stream.enqueue(new TextEncoder().encode(JSON.stringify({ ...page, padding: ' '.repeat(30_000) }))); },
    cancel() { cancelled = true; },
  }), { headers });
  const { request, calls } = scripted(first, second);
  assert.deepEqual(await checkFinicityAccess(env, request), { error: 'testing_customer_unverified' });
  assert.equal(calls.length, 2);
  assert.equal(cancelled, true);
});

test('Finicity stops after an abort during either request or its body', async t => {
  let deadline;
  const timeout = t.mock.method(AbortSignal, 'timeout', () => deadline.signal);
  for (const abortAt of [1, 2]) {
    for (const abortDuringBody of [false, true]) {
      deadline = new AbortController();
      let calls = 0;
      const result = await checkFinicityAccess(env, async (_url, { signal }) => {
        calls++;
        if (calls !== abortAt) return Response.json({ token });
        if (!abortDuringBody) {
          deadline.abort(new Error('fictional-network-detail'));
          return Response.json({ token });
        }
        const stream = new ReadableStream({
          pull(controller) {
            deadline.abort(new Error('fictional-body-detail'));
            controller.error(signal.reason);
          },
        });
        return new Response(stream, { headers: { 'content-type': 'application/json' } });
      });
      assert.deepEqual(result, { error: 'timeout' });
      assert.equal(calls, abortAt);
    }
  }
  assert.equal(timeout.mock.callCount(), 4);
  assert.deepEqual(timeout.mock.calls[0].arguments, [15_000]);
});

test('Finicity CLI reports only its outcome and rejects arguments', () => {
  const script = fileURLToPath(new URL('../scripts/check-finicity-access.mjs', import.meta.url));
  function cli(mockFetch, args = []) {
    const preload = 'data:text/javascript,' + encodeURIComponent(`globalThis.fetch = ${mockFetch};`);
    return spawnSync(process.execPath, ['--import', preload, script, ...args], { env, encoding: 'utf8' });
  }
  const success = cli(`async (_url, init) => Response.json(init.method === 'POST'
    ? ${JSON.stringify({ token })} : ${JSON.stringify(page)})`);
  assert.equal(success.status, 0);
  assert.equal(success.stderr, '');
  assert.equal(success.stdout, '{"status":"testing_customer_verified"}\n');

  const mockFailure = 'async () => { throw new Error("fictional-credential-detail"); }';
  const failure = cli(mockFailure);
  assert.equal(failure.status, 1);
  assert.equal(failure.stdout, '');
  assert.equal(failure.stderr, '{"error":"sandbox_authentication_failed"}\n');

  const argumentsRejected = cli(mockFailure, ['fictional-secret-argument']);
  assert.equal(argumentsRejected.status, 1);
  assert.equal(argumentsRejected.stdout, '');
  assert.equal(argumentsRejected.stderr, '{"error":"invalid_configuration"}\n');
});
