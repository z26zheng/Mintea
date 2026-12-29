import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { prepareWorkerProject } from '../scripts/deploy-backend.mjs';
import { startLocalGoTrue } from '../scripts/local-gotrue-fixture.mjs';
import { withLedgerFixture } from '../scripts/local-ledger-fixture.mjs';
import { launchHoldSql } from '../scripts/release/launch-scope.mjs';
import { checkWorkers, clientFunctions, legacyFunctions, origin, readyForDistribution, release } from '../scripts/verify-production-readiness.mjs';
import { withLedgerEdgeWorker } from './support/ledgerEdgeWorker.mjs';

// Load each packaged index unmodified. Literal imports work with Deno's
// offline cache, no general file permissions and only loopback networking.
async function withPackage(fixture, signal, version, run) {
  const directory = mkdtempSync(join(tmpdir(), 'mt-package-'));
  const names = version ? clientFunctions : legacyFunctions;
  try {
    prepareWorkerProject(directory, version, names);
    const workers = readdirSync(join(directory, 'supabase/functions'), { withFileTypes: true })
      .filter(entry => entry.isDirectory() && !entry.name.startsWith('_')).map(entry => entry.name).sort();
    assert.deepEqual(workers, [...names].sort());
    for (const name of names) assert.match(name, /^[a-z][a-z-]+$/);
    const server = join(directory, 'serve.mjs');
    writeFileSync(server, `
      const serve = Deno.serve;
      const routes = new Map();
      let route;
      Object.defineProperty(Deno, 'serve', { value(handler) {
        if (!route || routes.has(route) || typeof handler !== 'function') throw new Error('Invalid handler');
        routes.set(route, handler);
      } });
      ${names.map(name => `route = '/functions/v1/${name}'; await import('./supabase/functions/${name}/index.ts');`).join('\n')}
      if (routes.size !== ${names.length}) throw new Error('Missing packaged worker');
      serve({
        hostname: '127.0.0.1', port: 0, onListen: ({ port }) => console.log('Fixture worker port ' + port),
      }, request => routes.get(new URL(request.url).pathname)?.(request) ?? new Response(null, { status: 404 }));
    `, { flag: 'wx', mode: 0o600 });
    await withLedgerEdgeWorker({
      ...fixture, script: pathToFileURL(server), signal, variables: {},
      provider: () => assert.fail('The distribution check must not use a provider'),
    }, run);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test('maintenance and the exact packaged workers serve the disposable Auth and database release', {
  skip: process.env.MINTEA_LOCAL_PACKAGED_WORKERS !== '1', timeout: 120000,
}, async t => {
  const signal = AbortSignal.any([t.signal, AbortSignal.timeout(110000)]);
  const revision = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  assert.match(revision, /^[a-f0-9]{40}$/);
  const expected = release + '@' + revision;
  const env = { GITHUB_SHA: revision, EXPO_PUBLIC_SUPABASE_URL: origin, EXPO_PUBLIC_SUPABASE_ANON_KEY: 'sb_publishable_fixture' };
  const fixtureSql = `
    create function public.qa_publish_fixture() returns boolean language sql security definer set search_path = '' as $$
      update mintea_deploy.backend set revision = '${revision}'
      where singleton and contract = '${release}' and revision is null and (${launchHoldSql})
      returning true
    $$;
    revoke all on function public.qa_publish_fixture() from public, anon, authenticated;
    grant execute on function public.qa_publish_fixture() to service_role;`;
  await withLedgerFixture(async fixture => {
    const { service, edge, auth } = fixture;
    await withPackage(fixture, signal, null, async ({ address }) => {
      for (const name of legacyFunctions) {
        const preflight = await fetch(address + name, { method: 'OPTIONS', signal });
        assert.equal(preflight.status, 204, name);
        assert.match(preflight.headers.get('x-mintea-release'), /^updating-\d{14}$/);
        const result = await fetch(address + name, { method: 'POST', signal });
        await result.body?.cancel();
        assert.equal(result.status, 503, name);
        assert.equal(result.headers.get('retry-after'), '60');
      }
    });
    await withPackage(fixture, signal, expected, async ({ address }) => {
      const seen = new Set();
      const request = (input, init) => {
        const url = new URL(input);
        assert.equal(url.origin, origin);
        assert.equal(url.search, '');
        if (url.pathname === '/auth/v1/settings') return fetch(auth + '/settings', init);
        if (url.pathname.startsWith('/rest/v1/rpc/')) return edge.transport(edge.origin + url.pathname, init);
        const name = url.pathname.slice('/functions/v1/'.length);
        assert.ok(clientFunctions.includes(name) && url.pathname === '/functions/v1/' + name);
        seen.add(name);
        return fetch(address + name, init);
      };
      assert.equal(await readyForDistribution(env, request), false, 'unpublished');
      assert.equal(seen.size, 0);
      assert.equal(await checkWorkers(clientFunctions, expected, request), true);
      assert.deepEqual(seen, new Set(clientFunctions));
      assert.equal(await checkWorkers(clientFunctions, 'local', request), false);
      const published = await service.rpc('qa_publish_fixture');
      assert.equal(published.error?.code, undefined);
      assert.equal(published.data, true);
      seen.clear();
      assert.equal(await readyForDistribution(env, request), true);
      assert.deepEqual(seen, new Set(clientFunctions));
      console.log(`Verified ${legacyFunctions.length} maintenance handlers and ${seen.size} packaged workers on ${expected}.`);
    });
  }, signal, {
    fixtureSql, serviceAccess: true, edgeAccess: true,
    startAuth: options => startLocalGoTrue(options, resolve(process.env.MINTEA_LOCAL_AUTH_GOTRUE), signal, {
      mail: { GOTRUE_DISABLE_SIGNUP: 'true', GOTRUE_MAILER_AUTOCONFIRM: 'false' },
    }),
  });
});
