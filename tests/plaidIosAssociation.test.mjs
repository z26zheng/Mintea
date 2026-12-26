import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkClientExport } from '../scripts/check-client-export.mjs';
import { writeWebStyles } from './webStylesFixture.mjs';
import { checkPublishedIosAssociation } from '../scripts/plaid-ios-association.mjs';
import { plaidIosCallbackPath } from '../apps/mintea/lib/plaidWebCallback.ts';

const file = '/.well-known/apple-app-site-association';
const origin = 'https://bank.example.com';
const teamId = 'AB12CD34EF';
const site = {
  EXPO_PUBLIC_MINTEA_SITE_URL: origin,
  EXPO_PUBLIC_SUPABASE_URL: 'https://provider.example.com',
  EXPO_PUBLIC_SUPABASE_ANON_KEY: 'sb_publishable_fixture-bank',
};
const enabled = { ...site, MINTEA_PLAID_IOS_TEAM_ID: teamId };
const entry = { appIDs: [teamId + '.com.mintea.app'], components: [{ '/': '/link/ios' }] };
const expected = JSON.stringify({ applinks: { details: [entry] } }) + '\n';

test('postexport produces one exact association only for an opted-in website and removes stale output', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'mintea-ios-association-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const dist = join(cwd, 'dist');
  const output = join(dist, file);
  const scripts = '_expo/static/js/web';
  mkdirSync(join(dist, scripts), { recursive: true });
  writeFileSync(join(dist, 'index.html'),
    '<html><head>' + writeWebStyles(dist) + '</head><body><div id="root"></div><script src="/_expo/static/js/web/entry.js"></script></body></html>');
  writeFileSync(join(dist, scripts, 'entry.js'), JSON.stringify(Object.values(site)));
  const injector = fileURLToPath(new URL('../scripts/inject-web-metadata.mjs', import.meta.url));
  const build = (env) => execFileSync(process.execPath, ['--experimental-strip-types', injector], {
    cwd, env: { EXPO_NO_DOTENV: '1', ...env },
  });
  const check = (env) => checkClientExport('web', dist, env, { productionWeb: true });

  build(site);
  assert.ok(!existsSync(output));
  assert.doesNotThrow(() => check(site));
  assert.throws(() => check(enabled), /Apple association/);
  build(enabled);
  assert.equal(readFileSync(output, 'utf8'), expected);
  assert.equal(plaidIosCallbackPath, entry.components[0]['/']);
  assert.doesNotThrow(() => check(enabled));
  assert.throws(() => check(site), /Apple association/);
  assert.throws(() => check({ ...enabled, MINTEA_PLAID_IOS_TEAM_ID: 'ZY98XW76TS' }), /Apple association/);
  for (const wrong of [expected.replace('/link/ios', '/*'), expected.replace('com.mintea.app', 'com.mintea.app.widget'),
    '<html>Home</html>', expected.replace('appIDs', 'paths')]) {
    writeFileSync(output, wrong);
    assert.throws(() => check(enabled), /Apple association/);
  }
  build(site);
  assert.ok(!existsSync(output));
  build(enabled);
  build({ ...enabled, EXPO_NO_CLIENT_ENV_VARS: 'true' });
  assert.ok(!existsSync(output));
});

test('Vercel serves the association as JSON directly, outside the app rewrite', () => {
  const config = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));
  assert.deepEqual([...config.rewrites, ...(config.redirects ?? [])].filter((rule) =>
    new RegExp('^' + rule.source + '$').test(file)), []);
  assert.equal(config.headers.find((rule) => rule.source === file).headers.find(
    ({ key }) => key === 'Content-Type').value, 'application/json');
});

test('the public association check rejects redirects, SPA responses and an unexpected app or path', async () => {
  const serve = (body, contentType = 'application/json; charset=utf-8', status = 200) => (url, init) => {
    assert.equal(url, origin + file);
    assert.equal(init.redirect, 'error');
    assert.equal(init.cache, 'no-store');
    assert.ok(init.signal instanceof AbortSignal);
    return new Response(body, { status, headers: { 'Content-Type': contentType } });
  };
  await checkPublishedIosAssociation(enabled, serve(expected));
  await assert.rejects(checkPublishedIosAssociation(site, () => assert.fail('No website approved')), /Set the approved/);
  for (const request of [serve(expected, 'text/html'), serve(expected, undefined, 302),
    serve(expected, undefined, 404), serve('<html>Home</html>'), serve(expected.replace(teamId, 'ZY98XW76TS')),
    serve(expected.replace('/link/ios', '/link/oauth'))]) {
    await assert.rejects(checkPublishedIosAssociation(enabled, request), /Apple association/);
  }
});
