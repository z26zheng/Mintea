import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkBuiltWebRevision, checkPublishedWebRevision, stampWebRelease } from '../scripts/check-client-export.mjs';
import { verifyPublishedWeb } from '../scripts/verify-published-web.mjs';

const revision = 'a'.repeat(40);
const previous = 'b'.repeat(40);
const entryPath = '/_expo/static/js/web/entry.js';
const entry = Buffer.from('\uFEFFconsole.log("Mintea");\n');
const integrity = `sha256-${createHash('sha256').update(entry).digest('base64')}`;
const bootstrap = '<script id="mintea-startup-theme">document.title = "Mintea";</script>';
const index = `<!doctype html><html><head>${bootstrap}</head><body><div id="root"></div><script src="${entryPath}" defer></script></body></html>`;
const marker = `data-mintea-revision="${revision}" integrity="${integrity}"`;
const stamped = index.replace(`<script src="${entryPath}"`, `<script ${marker} src="${entryPath}"`);
const origins = ['https://mintea-ai.app', 'https://mintea-seven.vercel.app'];

function writeExport(t) {
  const directory = mkdtempSync(join(tmpdir(), 'mintea-web-revision-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, entryPath.slice(1));
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, entry);
  const resources = join(directory, 'static', 'resources');
  mkdirSync(resources, { recursive: true });
  for (const file of ['index.html', ...['home', 'help', 'privacy', 'delete-account'].map((route) => `static/resources/${route}.html`)]) {
    writeFileSync(join(directory, file), stamped);
  }
  return directory;
}

function html(body) {
  return new Response(body, { headers: { 'content-type': 'text/html' } });
}

function javascript(body) {
  return new Response(body, { headers: { 'content-type': 'application/javascript' } });
}

test('production stamps the executing entry and verifies both build environments agree', (t) => {
  const directory = writeExport(t);
  assert.equal(stampWebRelease(index, directory, { VERCEL_GIT_COMMIT_SHA: revision }), stamped);
  assert.equal(stampWebRelease(index, directory, { GITHUB_SHA: revision }), stamped);
  assert.throws(() => stampWebRelease(index, directory, { GITHUB_SHA: 'main' }), /full Git SHA/);
  assert.throws(() => stampWebRelease(index, directory, {
    VERCEL_GIT_COMMIT_SHA: revision, GITHUB_SHA: previous,
  }), /SHAs disagree/);
  assert.throws(() => stampWebRelease(stamped, directory, { GITHUB_SHA: revision }), /already sets script integrity/);
});

test('public page exports bind the production entry and offer account deletion only with a configured client', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'mintea-release-injection-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const dist = join(cwd, 'dist');
  const asset = join(dist, entryPath.slice(1));
  mkdirSync(dirname(asset), { recursive: true });
  writeFileSync(asset, entry);
  const injector = fileURLToPath(new URL('../scripts/inject-web-metadata.mjs', import.meta.url));
  const indexFile = join(dist, 'index.html');
  const publicClient = {
    EXPO_PUBLIC_SUPABASE_URL: 'https://fixture.example.test',
    EXPO_PUBLIC_SUPABASE_ANON_KEY: 'sb_publishable_fixture',
  };
  for (const { demo, configured, production } of [
    { demo: false, configured: true, production: true },
    { demo: true, configured: true, production: true },
    { demo: false, configured: false, production: false },
  ]) {
    writeFileSync(indexFile, index);
    const env = { PATH: process.env.PATH, EXPO_NO_DOTENV: '1', EXPO_NO_CLIENT_ENV_VARS: demo ? '1' : '0',
      ...(production ? { VERCEL_ENV: 'production', VERCEL_GIT_COMMIT_SHA: revision } : {}),
      ...(configured ? publicClient : {}) };
    execFileSync(process.execPath, ['--experimental-strip-types', injector], { cwd, env, stdio: 'pipe' });
    const hasReleaseStamp = production && !demo;
    if (hasReleaseStamp) checkBuiltWebRevision(dist, env);
    for (const file of [indexFile, ...['home', 'help', 'privacy', 'delete-account'].map((page) =>
      join(dist, 'static/resources', page + '.html'))]) {
      const content = readFileSync(file, 'utf8');
      assert.equal(content.includes(marker), hasReleaseStamp);
      assert.equal(content.includes('integrity='), hasReleaseStamp);
    }
    const deletionPage = readFileSync(join(dist, 'static/resources/delete-account.html'), 'utf8');
    const reviewAvailable = configured && !demo;
    assert.equal(deletionPage.includes('href="/security/delete-account"'), reviewAvailable);
    assert.equal(deletionPage.includes('To open the review, use the Mintea app or website where you created your account.'),
      !reviewAvailable);
  }
});

test('prebuilt verification catches a stale resource page or replaced entry after stamping', (t) => {
  const directory = writeExport(t);
  const env = { GITHUB_SHA: revision };
  checkBuiltWebRevision(directory, env);
  const home = join(directory, 'static/resources/home.html');
  writeFileSync(home, stamped.replace(revision, previous));
  assert.throws(() => checkBuiltWebRevision(directory, env), /static\/resources\/home\.html.*approved revision/);
  writeFileSync(home, stamped);
  writeFileSync(join(directory, entryPath.slice(1)), 'console.log("old");');
  assert.throws(() => checkBuiltWebRevision(directory, env), /does not match the built web entry/);
});

test('the public probe verifies the actual entry bytes on both home pages and SPA routes', async () => {
  const pageUrls = origins.flatMap((origin) => [origin + '/', origin + '/sign-in']);
  const assetUrls = origins.map((origin) => origin + entryPath);
  const calls = [];
  await checkPublishedWebRevision(revision, async (url, options) => {
    calls.push(url);
    assert.equal(options.credentials, 'omit');
    assert.equal(options.cache, 'no-store');
    assert.equal(options.referrerPolicy, 'no-referrer');
    assert.equal(options.headers.Authorization, undefined);
    if (pageUrls.includes(url)) {
      assert.equal(options.redirect, 'error');
      return html(stamped);
    }
    assert.ok(assetUrls.includes(url));
    assert.equal(options.redirect, 'manual');
    return javascript(entry);
  });
  assert.deepEqual(new Set(calls), new Set([...pageUrls, ...assetUrls]));
});

test('a stale legacy SPA page or a stale served bundle fails independently', async () => {
  await assert.rejects(checkPublishedWebRevision(revision, async (url) => {
    if (url.endsWith(entryPath)) return javascript(entry);
    if (url === origins[1] + '/sign-in') return html(stamped.replace(revision, previous));
    return html(stamped);
  }), /mintea-seven\.vercel\.app\/sign-in.*approved revision/);

  await assert.rejects(checkPublishedWebRevision(revision, async (url) => {
    return url.endsWith(entryPath) ? javascript('console.log("old");') : html(stamped);
  }), /does not match the entry integrity in the served page/);
});

test('the public probe rejects redirects, foreign entries and nonexecuting revision markers', async () => {
  await assert.rejects(checkPublishedWebRevision('main', assert.fail), /full Git SHA/);
  const redirect = () => Response.redirect('https://untrusted.example/');
  await assert.rejects(checkPublishedWebRevision(revision, async () => redirect()), /HTTP 200 HTML directly/);
  await assert.rejects(checkPublishedWebRevision(revision, async (url) => {
    if (url.endsWith(entryPath)) return redirect();
    return html(stamped);
  }), /redirected away/);
  await assert.rejects(checkPublishedWebRevision(revision, async (url) => {
    assert.ok(origins.some((origin) => url.startsWith(origin + '/')));
    return html(stamped.replace(entryPath, 'https://untrusted.example' + entryPath));
  }), /same-origin Expo asset/);
  const inert = `<template><script ${marker} src="${entryPath}"></script></template>`;
  await assert.rejects(checkPublishedWebRevision(revision, async () => html(index.replace('</body>', inert + '</body>'))),
    /does not declare the approved revision/);
});

test('production alias verification retries a propagation delay and stops once both hosts verify', async () => {
  let probes = 0;
  const waits = [];
  const verified = await verifyPublishedWeb(revision, {
    currentMain: () => revision,
    check: async (expected) => {
      assert.equal(expected, revision);
      if (++probes === 1) throw new Error('The legacy alias still serves the previous revision.');
    },
    wait: async (ms) => { waits.push(ms); }, log: () => {},
  });
  assert.equal(verified, true);
  assert.equal(probes, 2);
  assert.deepEqual(waits, [5_000]);
});

test('production alias verification fails after a bounded number of attempts and reports the last mismatch', async () => {
  const waits = [];
  let probes = 0;
  await assert.rejects(verifyPublishedWeb(revision, {
    currentMain: () => revision,
    check: async () => { throw new Error(`The legacy alias revision mismatched on attempt ${++probes}.`); },
    wait: async (ms) => { waits.push(ms); }, log: () => {},
  }), /failed after 3 attempts.*mismatched on attempt 3/);
  assert.equal(probes, 3);
  assert.deepEqual(waits, [5_000, 5_000]);
});

test('production alias verification reports supersession before probing, during a probe, and during a wait', async () => {
  for (const { revisions, fail, expectedProbes, expectedWaits } of [
    { revisions: [previous], fail: false, expectedProbes: 0, expectedWaits: 0 },
    { revisions: [revision, previous], fail: false, expectedProbes: 1, expectedWaits: 0 },
    { revisions: [revision, previous], fail: true, expectedProbes: 1, expectedWaits: 0 },
    { revisions: [revision, revision, previous], fail: true, expectedProbes: 1, expectedWaits: 1 },
  ]) {
    let probes = 0;
    let waits = 0;
    const verified = await verifyPublishedWeb(revision, {
      currentMain: () => {
        assert.ok(revisions.length);
        return revisions.shift();
      },
      check: async () => {
        probes++;
        if (fail) throw new Error('The alias is being promoted.');
      },
      wait: async () => { waits++; }, log: () => {},
    });
    assert.equal(verified, false);
    assert.equal(probes, expectedProbes);
    assert.equal(waits, expectedWaits);
    assert.deepEqual(revisions, []);
  }
});

test('production alias verification requires a valid approved revision and a reachable Git remote', async () => {
  await assert.rejects(verifyPublishedWeb('main', { currentMain: assert.fail }), /approved full Git SHA/);
  await assert.rejects(verifyPublishedWeb(revision, {
    currentMain: () => { throw new Error('Could not verify the current main revision on origin.'); }, check: assert.fail,
  }), /Could not verify the current main revision/);
});

test('production alias verification is a separate post-deploy step without service credentials', () => {
  const workflow = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
  const deploy = workflow.split('\n  deploy:\n')[1].split('\n  deploy-functions:\n')[0];
  const [publish, verify] = deploy.split('\n      - name: Verify both production web hosts\n');
  assert.match(publish, /persist-credentials: false/);
  assert.match(publish, /deploy --prebuilt --prod/);
  assert.match(verify, /if: success\(\) && steps\.creds\.outputs\.ready == 'true'/);
  assert.match(verify, /timeout-minutes: 2/);
  assert.match(verify, /node scripts\/verify-published-web\.mjs "\$GITHUB_SHA"/);
  assert.doesNotMatch(verify, /\benv:|secrets\.|--token|vercel.*deploy/);
});
