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
const publicRoutes = {
  '/': ['home', 'Mintea — Free budgeting and personal finance'],
  '/help': ['help', 'Help · Mintea'],
  '/privacy': ['privacy', 'Privacy policy · Mintea'],
  '/delete-account': ['delete-account', 'Delete your Mintea account · Mintea'],
};
const pages = [...Object.keys(publicRoutes), '/sign-in'];

function pageDocument(path, template = stamped, contact = false) {
  const resource = publicRoutes[path];
  if (!resource) return template;
  const [route, title] = resource;
  const metadata = `<title>${title}</title><link rel="canonical" href="${origins[0] + path}">
    <meta name="application-name" content="Mintea"><meta name="apple-mobile-web-app-title" content="Mintea">
    <meta property="og:site_name" content="Mintea"><meta property="og:title" content="${title}">
    <meta name="twitter:title" content="${title}">`;
  const marker = route === 'home' ? '' : ` data-mintea-resource="${route}"`;
  const assistance = contact ? '<a href="mailto:support@example.test">Support</a>' : '';
  const deletion = route === 'delete-account' ? '<a href="/security/delete-account">Review account deletion</a>' : '';
  const fallback = `<noscript><main class="mintea-resource"${marker}><h1>${title}</h1>${assistance}${deletion}</main></noscript>`;
  return template.replace('</head>', `${metadata}</head>`).replace('<div id="root">', `${fallback}<div id="root">`);
}

function writeExport(t, { contact = false } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'mintea-web-revision-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, entryPath.slice(1));
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, entry);
  const resources = join(directory, 'static', 'resources');
  mkdirSync(resources, { recursive: true });
  writeFileSync(join(directory, 'index.html'), stamped);
  for (const [path, [route]] of Object.entries(publicRoutes)) {
    writeFileSync(join(resources, `${route}.html`), pageDocument(path, stamped, contact));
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
  const verifiedManifest = checkBuiltWebRevision(directory, env);
  assert.equal(verifiedManifest.revision, revision);
  assert.deepEqual(verifiedManifest.pages, Object.fromEntries(pages.map((page) => [page, [[entryPath, integrity]]])));
  assert.deepEqual(Object.keys(verifiedManifest.publicPages), Object.keys(publicRoutes));
  const home = join(directory, 'static/resources/home.html');
  writeFileSync(home, pageDocument('/', stamped.replace(revision, previous)));
  assert.throws(() => checkBuiltWebRevision(directory, env), /static\/resources\/home\.html.*approved revision/);
  writeFileSync(home, pageDocument('/'));
  writeFileSync(join(directory, entryPath.slice(1)), 'console.log("old");');
  assert.throws(() => checkBuiltWebRevision(directory, env), /does not match the built web entry/);
});

test('the build checker can emit a manifest and keeps its original standalone output', (t) => {
  const directory = writeExport(t);
  const checker = new URL('../scripts/check-client-export.mjs', import.meta.url);
  const args = [fileURLToPath(checker), 'built-web-revision', directory];
  const options = { encoding: 'utf8', env: { PATH: process.env.PATH, GITHUB_SHA: revision } };
  assert.match(execFileSync(process.execPath, args, options), /Verified the built web pages/);
  assert.deepEqual(JSON.parse(execFileSync(process.execPath, [...args, '--manifest'], options)),
    checkBuiltWebRevision(directory, options.env));
});

test('the public probe checks the public and SPA pages and downloads each entry once per host', async (t) => {
  const verifiedManifest = checkBuiltWebRevision(writeExport(t), { GITHUB_SHA: revision });
  const pageUrls = origins.flatMap((origin) => pages.map((path) => origin + path));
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
      return html(pageDocument(new URL(url).pathname));
    }
    assert.ok(assetUrls.includes(url));
    assert.equal(options.redirect, 'manual');
    return javascript(entry);
  }, { manifest: verifiedManifest });
  assert.deepEqual(calls.toSorted(), [...pageUrls, ...assetUrls].toSorted());
});

test('an internally consistent deployment for the same revision can still differ from the verified prebuilt entries', async (t) => {
  const verifiedManifest = checkBuiltWebRevision(writeExport(t), { GITHUB_SHA: revision });
  const changedEntry = Buffer.from('console.log("Other configuration");');
  const changedIntegrity = `sha256-${createHash('sha256').update(changedEntry).digest('base64')}`;
  const request = async (url) => {
    const legacyHost = url.startsWith(origins[1] + '/');
    if (url.endsWith(entryPath)) return javascript(legacyHost ? changedEntry : entry);
    return html(pageDocument(new URL(url).pathname, legacyHost ? stamped.replace(integrity, changedIntegrity) : stamped));
  };
  await checkPublishedWebRevision(revision, request);
  await assert.rejects(checkPublishedWebRevision(revision, request, { manifest: verifiedManifest }),
    /mintea-seven\.vercel\.app.*does not match the verified prebuilt entry manifest/);
});

test('the manifest binds each route to its expected entry path and revision', async (t) => {
  const verifiedManifest = checkBuiltWebRevision(writeExport(t), { GITHUB_SHA: revision });
  const differentPath = '/_expo/static/js/web/alternate-entry.js';
  const request = async (url) => {
    if (url.endsWith(entryPath) || url.endsWith(differentPath)) return javascript(entry);
    return html(pageDocument(new URL(url).pathname, url === origins[0] + '/sign-in' ? stamped.replace(entryPath, differentPath) : stamped));
  };
  await checkPublishedWebRevision(revision, request);
  await assert.rejects(checkPublishedWebRevision(revision, request, { manifest: verifiedManifest }),
    /mintea-ai\.app\/sign-in.*does not match the verified prebuilt entry manifest/);
  await assert.rejects(checkPublishedWebRevision(previous, assert.fail, { manifest: verifiedManifest }),
    /manifest must match the approved revision/);
});

test('a stale public route fails even when its app entry declares the approved revision', async (t) => {
  const verifiedManifest = checkBuiltWebRevision(writeExport(t, { contact: true }), { GITHUB_SHA: revision });
  for (const [origin, path, change] of [
    [origins[0], '/help', (page) => page.replace('mailto:support@example.test', 'mailto:old-support@example.test')],
    [origins[1], '/privacy', (page) => page.replace('https://mintea-ai.app/privacy', 'https://mintea-ai.app/old-privacy')],
    [origins[0], '/delete-account', (page) => page.replace('/security/delete-account', '/help')],
  ]) {
    await assert.rejects(checkPublishedWebRevision(revision, async (url) => {
      if (url.endsWith(entryPath)) return javascript(entry);
      const page = pageDocument(new URL(url).pathname, stamped, true);
      return html(url === origin + path ? change(page) : page);
    }, { manifest: verifiedManifest }), {
      message: `The published ${new URL(origin).host + path} page does not match the verified public page content.`,
    });
  }
  await assert.rejects(checkPublishedWebRevision(revision, async (url) => {
    if (url.endsWith(entryPath)) return javascript(entry);
    return html(url === origins[0] + '/help' ? stamped : pageDocument(new URL(url).pathname, stamped, true));
  }, { manifest: verifiedManifest }), /mintea-ai\.app\/help page must have one tab title/);
});

test('a stale legacy SPA page or a stale served bundle fails independently', async () => {
  await assert.rejects(checkPublishedWebRevision(revision, async (url) => {
    if (url.endsWith(entryPath)) return javascript(entry);
    if (url === origins[1] + '/sign-in') return html(stamped.replace(revision, previous));
    return html(pageDocument(new URL(url).pathname));
  }), /mintea-seven\.vercel\.app\/sign-in.*approved revision/);

  await assert.rejects(checkPublishedWebRevision(revision, async (url) => {
    return url.endsWith(entryPath) ? javascript('console.log("old");') : html(pageDocument(new URL(url).pathname));
  }), /does not match the entry integrity in the served page/);
});

test('the public probe rejects redirects, foreign entries and nonexecuting revision markers', async () => {
  await assert.rejects(checkPublishedWebRevision('main', assert.fail), /full Git SHA/);
  const redirect = () => Response.redirect('https://untrusted.example/');
  await assert.rejects(checkPublishedWebRevision(revision, async () => redirect()), /HTTP 200 HTML directly/);
  await assert.rejects(checkPublishedWebRevision(revision, async (url) => {
    if (url.endsWith(entryPath)) return redirect();
    return html(pageDocument(new URL(url).pathname));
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
  const verifiedManifest = { revision };
  let probes = 0;
  const waits = [];
  await verifyPublishedWeb(revision, {
    manifest: verifiedManifest,
    check: async (expected, _request, options) => {
      assert.equal(expected, revision);
      assert.equal(options.manifest, verifiedManifest);
      if (++probes === 1) throw new Error('The legacy alias still serves the previous revision.');
    },
    wait: async (ms) => { waits.push(ms); }, log: () => {},
  });
  assert.equal(probes, 2);
  assert.deepEqual(waits, [5_000]);
});

test('production alias verification fails after a bounded number of attempts and reports the last mismatch', async () => {
  const waits = [];
  let probes = 0;
  await assert.rejects(verifyPublishedWeb(revision, {
    manifest: { revision },
    check: async () => { throw new Error(`The legacy alias revision mismatched on attempt ${++probes}.`); },
    wait: async (ms) => { waits.push(ms); }, log: () => {},
  }), /failed after 3 attempts.*mismatched on attempt 3/);
  assert.equal(probes, 3);
  assert.deepEqual(waits, [5_000, 5_000]);
});

test('production alias verification requires a valid approved revision and its build manifest', async () => {
  await assert.rejects(verifyPublishedWeb('main', { check: assert.fail }), /approved full Git SHA/);
  await assert.rejects(verifyPublishedWeb(revision, { check: assert.fail }), /manifest must match the approved revision/);
  await assert.rejects(verifyPublishedWeb(previous, { manifest: { revision }, check: assert.fail }),
    /manifest must match the approved revision/);
});

test('CI verifies an attempted promotion in a separate step without service credentials', () => {
  const workflow = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
  const deploy = workflow.split('\n  deploy:\n')[1].split('\n  deploy-functions:\n')[0];
  const [publish, verify] = deploy.split('\n      - name: Verify both production web hosts\n');
  assert.match(publish, /persist-credentials: false/);
  assert.match(publish, /built-web-revision .vercel\/output\/static --manifest \\\n\s+> "\$RUNNER_TEMP\/mintea-web-entries\.json"/);
  assert.match(publish, /sh scripts\/check-current-main\.sh\n\s+echo 'attempted=true' >> "\$GITHUB_OUTPUT"\n.*deploy --prebuilt --prod/);
  assert.match(verify, /if: \$\{\{ !cancelled\(\) && steps\.publish-web\.outputs\.attempted == 'true' \}\}/);
  assert.match(verify, /timeout-minutes: 2/);
  assert.match(verify, /node scripts\/verify-published-web\.mjs "\$GITHUB_SHA" "\$RUNNER_TEMP\/mintea-web-entries\.json"/);
  assert.doesNotMatch(verify, /\benv:|secrets\.|--token|vercel.*deploy/);
});
