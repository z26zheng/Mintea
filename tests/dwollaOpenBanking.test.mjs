import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { checkDwollaOpenBanking } from '../scripts/check-dwolla-open-banking.mjs';

const origin = 'https://api-sandbox.dwolla.com';
const hal = 'application/vnd.dwolla.v1.hal+json';
const accountId = 'a0000000-0000-4000-8000-000000000001';
const customerId = 'a0000000-0000-4000-8000-000000000002';
const partnerId = 'a0000000-0000-4000-8000-000000000003';
const sessionId = 'a0000000-0000-4000-8000-000000000004';
const env = {
  MINTEA_DWOLLA_SANDBOX_CHECK: '1',
  MINTEA_DWOLLA_SANDBOX_KEY: 'fictional-key',
  MINTEA_DWOLLA_SANDBOX_SECRET: 'fictional-secret',
  MINTEA_DWOLLA_SANDBOX_ACCOUNT_ID: accountId,
  MINTEA_DWOLLA_SANDBOX_CUSTOMER_ID: customerId,
};
const customerPath = '/customers/' + customerId;
const profile = {
  id: customerId, type: 'personal', firstName: 'verified', status: 'verified',
  _links: { self: { href: origin + customerPath } },
};
const partnerUrl = origin + '/exchange-partners/' + partnerId;
const partner = { id: partnerId, name: 'Plaid', status: 'active', _links: { self: { href: partnerUrl } } };
const sessionPath = '/exchange-sessions/' + sessionId;
const halResponse = (body, status = 200) => Response.json(body, { status, headers: { 'Content-Type': hal + '; charset=utf-8' } });
const session = (location = origin + sessionPath) => new Response(null, { status: 201, headers: { location } });

function service({ customer = halResponse(profile), catalog = [partner], partnerResponse, result } = {}) {
  const calls = [];
  const responses = [
    Response.json({ access_token: 'fictional-bearer', token_type: 'Bearer', expires_in: 2400 }),
    halResponse({ _links: { account: { href: origin + '/accounts/' + accountId } } }),
    customer,
    partnerResponse ?? halResponse({ _embedded: { 'exchange-partners': catalog } }),
    result,
  ];
  const request = async (url, init) => {
    calls.push({ url, init });
    const reply = responses[calls.length - 1];
    if (!reply || reply instanceof Error) throw new Error('Private provider error detail');
    return reply;
  };
  return { calls, request };
}

test('inspection verifies only the pinned Sandbox, fixture and exact partner without starting a session', async () => {
  for (const [provider, name] of [['plaid', 'Plaid'], ['mx', 'MX']]) {
    const { calls, request } = service({ catalog: [{ ...partner, name }] });
    assert.deepEqual(await checkDwollaOpenBanking(['--inspect', provider],
      { ...env, MINTEA_DWOLLA_SANDBOX_ORIGIN: 'https://wrong.example.test' }, request),
    { environment: 'sandbox', partner: provider, customerVerified: true, partnerListed: true, session: 'untested' });
    assert.deepEqual(calls.map(({ url, init }) => [url, init.method]), [
      [origin + '/token', 'POST'], [origin + '/', 'GET'], [origin + customerPath, 'GET'], [origin + '/exchange-partners', 'GET'],
    ]);
    for (const { init } of calls) {
      assert.equal(init.redirect, 'error');
      assert.equal(init.cache, 'no-store');
      assert.equal(init.credentials, 'omit');
      assert.equal(init.referrerPolicy, 'no-referrer');
      assert.ok(init.signal instanceof AbortSignal);
    }
  }
});

test('invalid intent, missing pin, disabled TLS checks or unknown partners stop before opening the network', async () => {
  const { request, calls } = service();
  for (const args of [[], ['--inspect'], ['--request-session'], ['--request-session', 'unrecognized'],
    ['--start', 'mx'], ['--request-session', 'plaid', '--transfer']]) {
    assert.deepEqual(await checkDwollaOpenBanking(args, env, request), { error: 'invalid_configuration' });
  }
  for (const settings of [
    { MINTEA_DWOLLA_SANDBOX_CHECK: undefined }, { MINTEA_DWOLLA_SANDBOX_ACCOUNT_ID: undefined },
    { MINTEA_DWOLLA_SANDBOX_CUSTOMER_ID: accountId }, { MINTEA_DWOLLA_SANDBOX_CUSTOMER_ID: '../secrets' },
    { MINTEA_DWOLLA_SANDBOX_CUSTOMER_ID: undefined }, { NODE_TLS_REJECT_UNAUTHORIZED: '0' },
  ]) assert.deepEqual(await checkDwollaOpenBanking(['--request-session', 'mx'], { ...env, ...settings }, request),
    { error: 'invalid_configuration' });
  assert.equal(calls.length, 0);
});

test('only the documented fictional personal customer on the intended account can reach partner selection', async () => {
  const wrong = service();
  assert.deepEqual(await checkDwollaOpenBanking(['--request-session', 'plaid'],
    { ...env, MINTEA_DWOLLA_SANDBOX_ACCOUNT_ID: partnerId }, wrong.request), { error: 'sandbox_account_mismatch' });
  assert.equal(wrong.calls.length, 2);
  for (const change of [{ id: partnerId }, { firstName: 'Example' }, { status: 'suspended' }, { type: 'business' },
    { _links: { self: { href: 'https://example.test' + customerPath } } }]) {
    const { calls, request } = service({ customer: halResponse({ ...profile, ...change }) });
    assert.deepEqual(await checkDwollaOpenBanking(['--request-session', 'plaid'], env, request),
      { error: 'verified_sandbox_fixture_required' });
    assert.equal(calls.length, 3);
  }
});

test('a listed partner must be active, unique and bound to the exact Sandbox endpoint', async () => {
  for (const catalog of [[], [partner, partner], [{ ...partner, status: 'inactive' }], [{ ...partner, name: 'MX' }],
    [{ ...partner, _links: { self: { href: partnerUrl + '?unexpected=1' } } }], [{ ...partner, id: customerId }]]) {
    const { calls, request } = service({ catalog });
    assert.deepEqual(await checkDwollaOpenBanking(['--request-session', 'plaid'], env, request),
      { error: 'sandbox_partner_unavailable' });
    assert.equal(calls.length, 4);
  }
});

test('opt-in creates just one session, never retrieves it and never exposes any returned identifier', async () => {
  const { request, calls } = service({ result: session() });
  assert.deepEqual(await checkDwollaOpenBanking(['--request-session', 'plaid'], env, request),
    { environment: 'sandbox', partner: 'plaid', customerVerified: true, partnerListed: true, session: 'created' });
  assert.equal(calls.length, 5);
  const { url, init } = calls.at(-1);
  assert.equal(url, origin + customerPath + '/exchange-sessions');
  assert.equal(init.method, 'POST');
  assert.equal(init.headers['Content-Type'], hal);
  assert.match(init.headers['Idempotency-Key'], /^[a-f0-9-]{36}$/);
  assert.deepEqual(JSON.parse(init.body), { _links: { 'exchange-partner': { href: partnerUrl } } });
});

test('a denied scope differs from a lost reply and no outcome retries a session automatically', async () => {
  const missing = 'sandbox_open_banking_scope_missing';
  const unknown = 'sandbox_session_unconfirmed';
  for (const [result, error] of [
    [halResponse({ code: 'InvalidScope', message: 'private' }, 401), missing],
    [halResponse({ code: 'InvalidScope' }, 403), missing],
    [halResponse({ code: 'InvalidAccessToken' }, 401), 'sandbox_session_denied'],
    [session('https://example.test' + sessionPath), unknown],
    [session(origin + sessionPath + '?private'), unknown],
    [session(origin + '/transfers/' + sessionId), unknown],
    [new Response(null, { status: 201 }), unknown],
    [Response.redirect('https://example.test/'), unknown],
    [new Error('private'), unknown],
  ]) {
    const { calls, request } = service({ result });
    assert.deepEqual(await checkDwollaOpenBanking(['--request-session', 'plaid'], env, request), { error });
    assert.equal(calls.length, 5);
  }
});

test('the exchange session deadline covers interrupted headers and denial bodies without another POST', async (t) => {
  let deadline;
  t.mock.method(AbortSignal, 'timeout', (milliseconds) => {
    assert.equal(milliseconds, 6500);
    deadline = new AbortController();
    return deadline.signal;
  });
  for (const stallBody of [false, true]) {
    const { request } = service();
    let posts = 0;
    let cancelled = false;
    const interrupted = (url, init) => {
      if (url !== origin + customerPath + '/exchange-sessions') return request(url, init);
      const controller = deadline;
      posts += 1;
      if (!stallBody) {
        setTimeout(() => controller.abort(), 0);
        return new Promise(() => {});
      }
      return Promise.resolve(new Response(new ReadableStream({
        pull() { setTimeout(() => controller.abort(), 0); },
        cancel() { cancelled = true; },
      }), { status: 401, headers: { 'Content-Type': hal } }));
    };
    assert.deepEqual(await checkDwollaOpenBanking(['--request-session', 'plaid'], env, interrupted),
      { error: 'sandbox_session_unconfirmed' });
    assert.equal(posts, 1);
    assert.equal(cancelled, stallBody);
  }
});

test('invalid content, oversized bodies, redirected reads and partial catalogs block session creation', async () => {
  const wrongUrl = halResponse(profile);
  Object.defineProperty(wrongUrl, 'url', { value: origin + '/unexpected' });
  for (const change of [
    { customer: wrongUrl },
    { customer: Response.redirect('https://example.test/') },
    { customer: Response.json(profile) },
    { customer: halResponse({ privateMessage: 'temporary outage' }, 503) },
    { customer: halResponse({ ...profile, info: 'x'.repeat(64 * 1024) }) },
    { customer: new Response('{', { headers: { 'content-type': hal } }) },
    { partnerResponse: halResponse({ _links: { next: {} }, _embedded: { 'exchange-partners': [partner] } }) },
  ]) {
    const { calls, request } = service(change);
    const result = await checkDwollaOpenBanking(['--request-session', 'plaid'], env, request);
    assert.deepEqual(result, { error: 'sandbox_inspection_failed' });
    assert.ok(calls.length < 5);
  }
});

test('CLI fails with a fixed message without echoing private settings or arguments', () => {
  const result = spawnSync(process.execPath, ['scripts/check-dwolla-open-banking.mjs', '--inspect', 'private-choice'],
    { env: { ...env }, encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.deepEqual(JSON.parse(result.stderr), { error: 'invalid_configuration' });
});
