import assert from 'node:assert/strict';
import { withLedgerEdgeWorker } from './ledgerEdgeWorker.mjs';

export async function withConnectBalanceWorker({ provider, signal, ...fixture }, run) {
  const calls = [];
  let lostReplies = 0;
  await withLedgerEdgeWorker({
    ...fixture,
    signal,
    script: new URL('../../scripts/local-connect-balance-worker.mjs', import.meta.url),
    variables: { PLAID_CLIENT_ID: 'fictional-client', PLAID_SECRET_PRODUCTION: 'fictional-provider-key' },
    provider: ({ url, method, body }) => {
      assert.equal(url.pathname, '/fixture/plaid-balance');
      assert.equal(method, 'POST');
      calls.push(JSON.parse(body.toString()));
      return { accounts: provider };
    },
    dropRestReply: async (path, result) => {
      if (path !== '/rest/v1/rpc/finish_connect_balance') return false;
      assert.equal(result.ok, true);
      assert.equal((await result.json()).status, 'completed');
      lostReplies++;
      return true;
    },
  }, async ({ address, bearer }) => {
    const send = async (reader, body) => {
      const response = await fetch(address + 'connect-balance', {
        method: 'POST', headers: { Authorization: bearer(reader), 'Content-Type': 'application/json' },
        body: JSON.stringify(body), signal,
      });
      const result = await response.json();
      assert.equal(response.status, 200, JSON.stringify(result));
      assert.equal(response.headers.get('cache-control'), 'private, no-store');
      return result;
    };
    await run({ send, calls, lostReplies: () => lostReplies });
  });
}
