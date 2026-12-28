import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const workspace = fileURLToPath(new URL('../../', import.meta.url));
const workerFile = join('scripts', 'local-connect-stripe-worker.mjs');

export async function withConnectStripeSnapshot(run) {
  const source = resolve(process.env.MINTEA_LOCAL_CONNECT_STRIPE_SOURCE ?? workspace);
  const snapshot = mkdtempSync(join(tmpdir(), 'mt-stripe-src-'));
  try {
    cpSync(join(source, 'scripts'), join(snapshot, 'scripts'), { recursive: true });
    cpSync(join(workspace, workerFile), join(snapshot, workerFile));
    mkdirSync(join(snapshot, 'apps', 'mintea', 'lib'), { recursive: true });
    for (const path of ['apps/mintea/app.json', 'apps/mintea/lib/publicSupportContact.js', 'apps/mintea/lib/siteUrl.js']) {
      cpSync(join(source, path), join(snapshot, path));
    }
    mkdirSync(join(snapshot, 'supabase', 'functions'), { recursive: true });
    for (const directory of ['migrations', 'legacy-family']) {
      cpSync(join(source, 'supabase', directory), join(snapshot, 'supabase', directory), { recursive: true });
    }
    for (const directory of ['_shared', 'connect-billing', 'connect-billing-webhook']) {
      cpSync(join(source, 'supabase', 'functions', directory), join(snapshot, 'supabase', 'functions', directory), { recursive: true });
    }
    symlinkSync(join(workspace, 'node_modules'), join(snapshot, 'node_modules'), 'dir');
    const { withLedgerFixture } = await import(pathToFileURL(join(snapshot, 'scripts', 'local-ledger-fixture.mjs')).href);
    return await run({ withLedgerFixture, workerPath: join(snapshot, workerFile) });
  } finally {
    rmSync(snapshot, { recursive: true, force: true });
  }
}

export async function withConnectStripeWorker({ edge, readers, signal, workerPath }, run) {
  const tokens = new Map(Object.values(readers).map(reader => [`Bearer ${edge.token(reader)}`, reader]));
  const bearer = reader => [...tokens].find(([, current]) => current === reader)?.[0];
  const proxyErrors = [];
  const proxy = createServer((incoming, outgoing) => {
    const handle = async () => {
      const { pathname } = new URL(incoming.url, edge.origin);
      if (pathname === '/auth/v1/user') {
        const reader = tokens.get(incoming.headers.authorization);
        outgoing.writeHead(reader ? 200 : 401, { 'Content-Type': 'application/json' });
        outgoing.end(JSON.stringify(reader ? {
          id: reader.id, email: reader.email, aud: 'authenticated', role: 'authenticated',
          app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z',
        } : { msg: 'Invalid fictional login' }));
        return;
      }
      assert.ok(pathname.startsWith('/rest/v1/'), pathname);
      const chunks = [];
      for await (const chunk of incoming) chunks.push(chunk);
      const body = chunks.length ? Buffer.concat(chunks) : undefined;
      const response = await edge.transport(edge.origin + incoming.url, {
        method: incoming.method, headers: incoming.headers, body,
      });
      const headers = {};
      for (const key of ['content-type', 'content-range']) {
        const value = response.headers.get(key);
        if (value) headers[key] = value;
      }
      outgoing.writeHead(response.status, headers);
      outgoing.end(Buffer.from(await response.arrayBuffer()));
    };
    void handle().catch(error => {
      proxyErrors.push(error);
      if (!outgoing.headersSent) outgoing.writeHead(500);
      outgoing.end();
    });
  });
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening', { signal });
  const controlKey = randomUUID();
  const env = Object.fromEntries(['PATH', 'DENO_DIR', 'HOME']
    .filter(key => process.env[key] !== undefined).map(key => [key, process.env[key]]));
  const child = spawn(process.env.MINTEA_LOCAL_DENO ?? 'deno', [
    'run', '--cached-only', '--no-lock', '--node-modules-dir=none', '--allow-net=127.0.0.1',
    '--allow-env=SUPABASE_URL,SUPABASE_SERVICE_ROLE_KEY,STRIPE_FIXTURE_CONTROL', workerPath,
  ], {
    env: { ...env, SUPABASE_URL: `http://127.0.0.1:${proxy.address().port}`,
      SUPABASE_SERVICE_ROLE_KEY: edge.serviceToken, STRIPE_FIXTURE_CONTROL: controlKey },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let errors = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { if (errors.length < 6000) errors += chunk; });
  const done = new Promise(resolve => child.once('close', resolve));
  try {
    const port = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('The Stripe fixture worker did not start.')), 10_000);
      const stop = () => {
        clearTimeout(timeout);
        signal.removeEventListener('abort', abort);
      };
      const abort = () => { stop(); reject(signal.reason); };
      signal.addEventListener('abort', abort, { once: true });
      let output = '';
      child.stdout.setEncoding('utf8').on('data', chunk => {
        output = (output + chunk).slice(-256);
        const ready = output.match(/Stripe fixture port (\d+)\r?\n/);
        if (ready) { stop(); resolve(Number(ready[1])); }
      });
      child.once('error', error => { stop(); reject(error); });
      child.once('close', () => { stop(); reject(new Error(`The Stripe fixture worker exited. ${errors}`)); });
    });
    const base = `http://127.0.0.1:${port}`;
    const request = async (path, body, headers) => {
      const response = await fetch(base + path, { method: 'POST', body, headers, signal });
      return { status: response.status, cacheControl: response.headers.get('cache-control'), body: await response.json() };
    };
    const json = { 'Content-Type': 'application/json' };
    return await run({
      action: (reader, body) => request('/billing', JSON.stringify(body), { ...json, Authorization: bearer(reader) }),
      heldAction: (reader, body) => request('/billing-held', JSON.stringify(body), { ...json, Authorization: bearer(reader) }),
      webhook: (raw, signature) => request('/webhook', raw, { ...json, 'Stripe-Signature': signature }),
      async control(body) {
        const response = await request('/fixture', JSON.stringify(body), { ...json, 'X-Fixture-Control': controlKey });
        assert.equal(response.status, 200, JSON.stringify(response.body));
        return response.body;
      },
    });
  } finally {
    child.kill('SIGTERM');
    proxy.closeAllConnections();
    proxy.close();
    await done;
    assert.deepEqual(proxyErrors, []);
  }
}
