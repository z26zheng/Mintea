import assert from 'node:assert/strict';
import { createSavingsWorkerHandler } from './handler.ts';
import { sandboxMediaType, sandboxOrigin } from './dwollaAccess.mjs';

const accountId = 'a0000000-0000-4000-8000-000000000001';
const runBody = { provider: 'dwolla-sandbox' };
const checkBody = { mode: 'check' };
const token = { access_token: 'fake-sandbox-token', token_type: 'Bearer', expires_in: 3600 };

function root(id: string) {
  return Response.json({ _links: { account: { href: `${sandboxOrigin}/accounts/${id}` } } }, {
    headers: { 'Content-Type': sandboxMediaType },
  });
}

function mock({ env = {}, authorize = true, tokenReply = () => Response.json(token), rootReply = () => root(accountId) } = {}) {
  const settings: Record<string, string> = {
    SUPABASE_SERVICE_ROLE_KEY: 'fixture-service-key',
    MINTEA_SAVINGS_WORKER_SECRET: 'fixture-worker-secret',
    MINTEA_DWOLLA_SANDBOX_ENABLED: 'true',
    MINTEA_DWOLLA_SANDBOX_KEY: 'fixture-sandbox-key',
    MINTEA_DWOLLA_SANDBOX_SECRET: 'fixture-sandbox-secret',
    MINTEA_DWOLLA_SANDBOX_ACCOUNT_ID: accountId.toUpperCase(),
    ...env,
  };
  const calls: string[] = [];
  const worker = createSavingsWorkerHandler({
    env: (name) => settings[name],
    createRpc() {
      calls.push('create database client');
      return (name, args) => {
        calls.push(name);
        assert.deepEqual(args, { p_provider: 'dwolla-sandbox' });
        if (name === 'stage_automated_savings') return Promise.resolve(0);
        if (name === 'claim_automated_savings') return Promise.resolve(null);
        throw new Error('Unexpected database call');
      };
    },
    request(url, init) {
      const call = `${init.method} ${url}`;
      calls.push(call);
      assert.equal(init.redirect, 'error');
      const headers = new Headers(init.headers);
      if (call === `POST ${sandboxOrigin}/token`) {
        assert.equal(headers.get('Authorization'), 'Basic ' + btoa('fixture-sandbox-key:fixture-sandbox-secret'));
        return Promise.resolve(tokenReply());
      }
      if (call === `GET ${sandboxOrigin}/`) {
        assert.equal(headers.get('Authorization'), 'Bearer fake-sandbox-token');
        return Promise.resolve(rootReply());
      }
      throw new Error('Unexpected provider call');
    },
  });
  return {
    calls,
    send: (body: object) => worker(new Request('https://worker.example.test', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer fixture-service-key',
        'x-mintea-savings-worker-secret': authorize ? 'fixture-worker-secret' : 'invalid',
      },
      body: JSON.stringify(body),
    })),
  };
}

const tokenCall = `POST ${sandboxOrigin}/token`;
const rootCall = `GET ${sandboxOrigin}/`;

Deno.test('the authenticated worker check verifies only the configured Sandbox application', async () => {
  const worker = mock();
  const response = await worker.send(checkBody);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { environment: 'sandbox', status: 'verified' });
  assert.deepEqual(worker.calls, [tokenCall, rootCall]);

  const invalid = mock();
  assert.equal((await invalid.send({ ...runBody, ...checkBody })).status, 400);
  assert.equal((await invalid.send({ ...runBody, mode: 'typo' })).status, 400);
  assert.deepEqual(invalid.calls, []);
});

Deno.test('an empty scheduled pass verifies access before refreshing the heartbeat', async () => {
  const worker = mock();
  const response = await worker.send(runBody);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { staged: 0, submitted: 0, reconciled: 0, skipped: 0, uncertain: 0, unsuccessful: 0 });
  assert.deepEqual(worker.calls, [tokenCall, rootCall, 'create database client', 'stage_automated_savings', 'claim_automated_savings']);
});

Deno.test('unauthorized, disabled, or invalid Sandbox access cannot reach the scheduler heartbeat', async () => {
  for (const body of [checkBody, runBody]) {
    const unauthorized = mock({ authorize: false });
    assert.equal((await unauthorized.send(body)).status, 401);
    assert.deepEqual(unauthorized.calls, []);

    const disabled = mock({ env: { MINTEA_DWOLLA_SANDBOX_ENABLED: 'false' } });
    assert.equal((await disabled.send(body)).status, 409);
    assert.deepEqual(disabled.calls, []);

    const invalidPin = mock({ env: { MINTEA_DWOLLA_SANDBOX_ACCOUNT_ID: 'not-an-account-id' } });
    const invalidResponse = await invalidPin.send(body);
    assert.equal(invalidResponse.status, 503);
    assert.deepEqual(await invalidResponse.json(), { error: 'invalid_configuration' });
    assert.deepEqual(invalidPin.calls, []);

    const rejected = mock({ tokenReply: () => new Response('private diagnostic', { status: 401 }) });
    const rejectedResponse = await rejected.send(body);
    assert.equal(rejectedResponse.status, 503);
    assert.deepEqual(await rejectedResponse.json(), { error: 'sandbox_credentials_rejected' });
    assert.deepEqual(rejected.calls, [tokenCall]);

    const malformedRoot = mock({ rootReply: () => Response.json({ _links: {} }) });
    const malformedResponse = await malformedRoot.send(body);
    assert.equal(malformedResponse.status, 503);
    assert.deepEqual(await malformedResponse.json(), { error: 'sandbox_root_failed' });
    assert.deepEqual(malformedRoot.calls, [tokenCall, rootCall]);

    const wrongAccount = mock({ rootReply: () => root('a0000000-0000-4000-8000-000000000002') });
    const mismatchResponse = await wrongAccount.send(body);
    assert.equal(mismatchResponse.status, 503);
    assert.deepEqual(await mismatchResponse.json(), { error: 'sandbox_account_mismatch' });
    assert.deepEqual(wrongAccount.calls, [tokenCall, rootCall]);
  }
});
