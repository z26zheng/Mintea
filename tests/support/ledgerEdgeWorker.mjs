import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';

export async function withLedgerEdgeWorker({ edge, readers, signal, script, variables, provider, dropRestReply,
  authTransport, dropAuthReply }, run) {
  const auth = new Map(Object.values(readers).map(reader => [`Bearer ${edge.token(reader)}`, reader]));
  const bearer = reader => [...auth].find(([, current]) => current === reader)[0];
  const fixtureErrors = [];
  const proxy = createServer((incoming, outgoing) => {
    const handle = async () => {
      const url = new URL(incoming.url, edge.origin);
      const method = incoming.method;
      const headers = incoming.headers;
      const writeJson = (status, result) => {
        outgoing.writeHead(status, { 'Content-Type': 'application/json' });
        outgoing.end(JSON.stringify(result));
      };
      if (!authTransport && url.pathname === '/auth/v1/user') {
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
      if (url.pathname.startsWith('/fixture/')) return writeJson(200, await provider({ url, method, headers, body }));
      const useAuth = authTransport && url.pathname.startsWith('/auth/v1/');
      assert.ok(useAuth || url.pathname.startsWith('/rest/v1/'), url.pathname);
      const transport = useAuth ? authTransport : edge.transport;
      const result = await transport(edge.origin + incoming.url, { method, headers, body });
      if (await (useAuth ? dropAuthReply : dropRestReply)?.(url.pathname, result, method)) {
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

  const runtime = {
    SUPABASE_URL: `http://127.0.0.1:${proxy.address().port}`, SUPABASE_SERVICE_ROLE_KEY: edge.serviceToken, ...variables,
  };
  const environment = Object.fromEntries(['PATH', 'DENO_DIR', 'HOME']
    .filter((key) => process.env[key] !== undefined).map((key) => [key, process.env[key]]));
  const child = spawn(process.env.MINTEA_LOCAL_DENO ?? 'deno', [
    'run', '--cached-only', '--no-lock', '--node-modules-dir=none', '--allow-net=127.0.0.1',
    '--allow-env', fileURLToPath(script),
  ], { env: { ...environment, ...runtime }, stdio: ['ignore', 'pipe', 'pipe'] });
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
    await run({ address: `http://127.0.0.1:${port}/functions/v1/`, bearer });
    assert.deepEqual(fixtureErrors, []);
  } finally {
    child.kill('SIGTERM');
    proxy.closeAllConnections();
    proxy.close();
    await done;
  }
}
