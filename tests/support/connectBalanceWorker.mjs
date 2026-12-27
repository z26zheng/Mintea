import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';

const workerPath = fileURLToPath(new URL('../../scripts/local-connect-balance-worker.mjs', import.meta.url));

export async function withConnectBalanceWorker({ edge, readers, provider, signal }, run) {
  const auth = new Map(Object.values(readers).map(reader => [`Bearer ${edge.token(reader)}`, reader]));
  const bearer = reader => [...auth].find(([, current]) => current === reader)[0];
  const fixtureErrors = [];
  const calls = [];
  let lostReplies = 0;
  const proxy = createServer((incoming, outgoing) => {
    const handle = async () => {
      const path = new URL(incoming.url, edge.origin).pathname;
      const method = incoming.method;
      const headers = incoming.headers;
      const writeJson = (status, result) => {
        outgoing.writeHead(status, { 'Content-Type': 'application/json' });
        outgoing.end(JSON.stringify(result));
      };
      if (path === '/auth/v1/user') {
        const reader = auth.get(headers.authorization);
        if (!reader) return writeJson(401, { msg: 'Invalid fictional login' });
        return writeJson(200, {
          id: reader.id, email: reader.email, aud: 'authenticated', role: 'authenticated',
          app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z',
        });
      }

      const chunks = [];
      for await (const chunk of incoming) chunks.push(chunk);
      const body = chunks.length ? Buffer.concat(chunks) : undefined;
      if (path === '/fixture/plaid-balance') {
        assert.equal(method, 'POST');
        calls.push(JSON.parse(body.toString()));
        return writeJson(200, { accounts: provider });
      }
      assert.ok(path.startsWith('/rest/v1/'), path);
      const result = await edge.transport(edge.origin + incoming.url, { method, headers, body });
      if (path === '/rest/v1/rpc/finish_connect_balance') {
        assert.equal(result.ok, true);
        assert.equal((await result.json()).status, 'completed');
        lostReplies++;
        outgoing.destroy();
        return;
      }
      const responseHeaders = {};
      for (const key of ['content-type', 'content-range']) {
        const value = result.headers.get(key);
        if (value) responseHeaders[key] = value;
      }
      outgoing.writeHead(result.status, responseHeaders);
      outgoing.end(Buffer.from(await result.arrayBuffer()));
    };
    void handle().catch(error => {
      fixtureErrors.push(error);
      if (!outgoing.headersSent) outgoing.writeHead(500);
      outgoing.end();
    });
  });
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening', { signal });

  const supabaseUrl = `http://127.0.0.1:${proxy.address().port}`;
  const environment = Object.fromEntries(['PATH', 'DENO_DIR', 'HOME']
    .filter((key) => process.env[key] !== undefined).map((key) => [key, process.env[key]]));
  const child = spawn(process.env.MINTEA_LOCAL_DENO ?? 'deno', [
    'run', '--cached-only', '--no-lock', '--node-modules-dir=none', '--allow-net=127.0.0.1',
    '--allow-env=SUPABASE_URL,SUPABASE_SERVICE_ROLE_KEY,PLAID_CLIENT_ID,PLAID_SECRET_PRODUCTION',
    workerPath,
  ], {
    env: {
      ...environment, SUPABASE_URL: supabaseUrl, SUPABASE_SERVICE_ROLE_KEY: edge.serviceToken,
      PLAID_CLIENT_ID: 'fictional-client', PLAID_SECRET_PRODUCTION: 'fictional-provider-key',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let errors = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { if (errors.length < 12_000) errors += chunk; });
  const done = new Promise(resolve => child.once('close', resolve));
  try {
    const port = await new Promise((resolve, reject) => {
      const deadline = setTimeout(() => reject(new Error('The loopback worker did not start.')), 10_000);
      const stop = () => {
        clearTimeout(deadline);
        signal.removeEventListener('abort', abort);
      };
      const abort = () => { stop(); reject(signal.reason); };
      signal.addEventListener('abort', abort, { once: true });
      let output = '';
      child.stdout.setEncoding('utf8').on('data', chunk => {
        output = (output + chunk).slice(-256);
        const port = output.match(/Fixture worker port (\d+)\r?\n/);
        if (port) { stop(); resolve(Number(port[1])); }
      });
      child.once('error', error => { stop(); reject(error); });
      child.once('close', () => { stop(); reject(new Error(`The loopback worker exited. ${errors}`)); });
    });
    const send = async (reader, body) => {
      const response = await fetch(`http://127.0.0.1:${port}/functions/v1/connect-balance`, {
        method: 'POST', headers: { Authorization: bearer(reader), 'Content-Type': 'application/json' },
        body: JSON.stringify(body), signal,
      });
      const result = await response.json();
      assert.equal(response.status, 200, JSON.stringify(result));
      assert.equal(response.headers.get('cache-control'), 'private, no-store');
      return result;
    };
    await run({ send, calls, lostReplies: () => lostReplies });
    assert.deepEqual(fixtureErrors, []);
  } finally {
    child.kill('SIGTERM');
    proxy.closeAllConnections();
    proxy.close();
    await done;
  }
}
