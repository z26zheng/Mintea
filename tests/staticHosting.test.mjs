import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test, { after } from 'node:test';
import vercel from '../vercel.json' with { type: 'json' };
import { authActionHtml } from '../scripts/auth-email-action.mjs';
import { optionalEmailWithdrawalHtml } from '../scripts/optional-email-withdrawal-page.mjs';
import project from '../scripts/production-supabase.json' with { type: 'json' };
import { writeIosAssociation } from '../scripts/plaid-ios-association.mjs';
import { copyPublicVerifier } from './publicIdentityFixture.mjs';

const site = 'https://mintea-ai.app';
const publisher = 'Mintea Hosting Fixture';
const support = 'hosting-fixture@example.test';
const env = {
  GITHUB_SHA: 'a'.repeat(40), EXPO_PUBLIC_MINTEA_SITE_URL: site, EXPO_PUBLIC_MINTEA_WEB_GOOGLE_SIGN_IN: 'false',
  EXPO_PUBLIC_MINTEA_PUBLISHER_NAME: publisher, EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL: support,
  EXPO_PUBLIC_SUPABASE_URL: `https://${project.projectRef}.supabase.co`,
  EXPO_PUBLIC_SUPABASE_ANON_KEY: 'sb_publishable_fake_fixture_key',
};
const verifierRoot = mkdtempSync(join(tmpdir(), 'mintea-static-hosting-verifier-'));
after(() => rmSync(verifierRoot, { recursive: true, force: true }));
copyPublicVerifier(verifierRoot, env);
for (const name of ['static-hosting.mjs', 'package-cloudflare-pages.mjs', 'package-netlify.mjs']) {
  copyFileSync(new URL('../scripts/' + name, import.meta.url), join(verifierRoot, 'scripts', name));
}
const netlifyScript = realpathSync(join(verifierRoot, 'scripts/package-netlify.mjs'));
const { packageCloudflarePages } = await import(pathToFileURL(join(verifierRoot, 'scripts/package-cloudflare-pages.mjs')).href);
const { packageNetlify } = await import(pathToFileURL(netlifyScript).href);
const entry = '/_expo/static/js/web/entry.js';
const css = '/_expo/static/css/entry.css';
const appRoutes = ['/accounts', '/security/delete-account', '/verify-mfa', '/sign-in', '/family/accept', '/link/ios',
  '/link/oauth?oauth_state_id=fixture', '/settings?section=profile&task=household-plan', '/auth/callback?flow=signup&code=fixture',
  '/auth/email-change?code=fixture', '/reset-password?flow=recovery&code=fixture'];
const assetPaths = [entry, css, '/_expo/static/js/web/%5Bid%5D-fixture.js', '/assets/__node_modules/@expo/image@2x.png',
  '/static/pdfjs/6.5.438/wasm/LICENSE_OPENJPEG', '/.well-known/apple-app-site-association'];
const associationPath = '/.well-known/apple-app-site-association';
const authConfirmationPath = '/auth/confirm';
const authConfirmationAsset = '/static/auth/confirm';
const authConfirmationFile = `${authConfirmationAsset}.html`;
const authConfirmationRequest = `${authConfirmationPath}?flow=signup#fixture`;
const withdrawalPath = '/static/email/withdrawal';
const withdrawalFile = withdrawalPath + '.html';
const withdrawalHtml = optionalEmailWithdrawalHtml({ projectUrl: env.EXPO_PUBLIC_SUPABASE_URL, supportEmail: support });
const confirmationHeaders = [authConfirmationPath, authConfirmationAsset, authConfirmationFile, withdrawalPath, withdrawalFile]
  .map(path => `${path}\n  X-Frame-Options: DENY\n  Content-Security-Policy: frame-ancestors 'none'\n`).join('');
const headersWithAssociation = '/*\n  Cache-Control: no-store\n  Referrer-Policy: no-referrer\n  X-Content-Type-Options: nosniff\n' +
  confirmationHeaders + `${associationPath}\n  Content-Type: application/json\n`;
const resourcePages = {
  '/': ['home', 'Mintea — Free budgeting and personal finance'],
  '/help': ['help', 'Help · Mintea'],
  '/privacy': ['privacy', 'Privacy policy · Mintea'],
  '/terms': ['terms', 'Connect terms · Mintea'],
  '/delete-account': ['delete-account', 'Delete your Mintea account · Mintea'],
};
const publicRewrites = vercel.rewrites.filter(({ destination }) => destination.startsWith('/static/resources/'));

function fixture(t, { entryPath = entry, deletionLink = true } = {}) {
  const tmp = mkdtempSync(join(tmpdir(), 'mintea-static-hosting-test-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const source = join(tmp, 'production');
  const output = join(tmp, 'publish');
  function write(path, contents) {
    const file = join(source, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, contents);
  }
  const script = `console.log(${JSON.stringify(Object.values(env))}, "mintea-publisher-site-v1", "mintea-email-only-v1");`;
  const signature = createHash('sha256').update(script).digest('base64');
  const html = (heading = '', fallback = '') => `<!doctype html><html><head>${heading}<link rel="stylesheet" href="${css}"></head><body>
    ${fallback}<div id="root"></div><script data-mintea-revision="${env.GITHUB_SHA}" integrity="sha256-${signature}" src="${entryPath}"></script></body></html>`;
  write(entry, script);
  write(css, '.flex-row { flex-direction: row; }.items-center {align-items:center}.rounded-full{border-radius:999px}');
  write('/_expo/static/js/web/[id]-fixture.js', 'console.log("lazy route");');
  write('/metadata.json', '{}');
  write('/index.html', html());
  write(authConfirmationFile, authActionHtml());
  write(withdrawalFile, withdrawalHtml);
  for (const [path, [name, title]] of Object.entries(resourcePages)) {
    const heading = `<title>${title}</title><link rel="canonical" href="${site + path}">` +
      '<meta name="application-name" content="Mintea"><meta name="apple-mobile-web-app-title" content="Mintea">' +
      `<meta property="og:site_name" content="Mintea"><meta property="og:title" content="${title}"><meta name="twitter:title" content="${title}">`;
    const resource = name === 'home' ? '' : ` data-mintea-resource="${name}"`;
    const link = deletionLink && name === 'delete-account' ? '<a href="/security/delete-account">Review account deletion</a>' : '';
    const byline = name === 'home'
      ? `<section id="about"><p data-mintea-publisher-contact>Mintea is operated by ${publisher}.</p>`
      : `<section data-mintea-publisher-contact><p>Published by ${publisher}</p>`;
    const contact = `${byline}<a href="mailto:${support}">${support}</a></section>`;
    write(`/static/resources/${name}.html`, html(heading,
      `<noscript><main class="mintea-resource"${resource}><h1>${title}</h1>${contact}${link}</main></noscript>`));
  }
  for (const image of ['ritual-mint-tea-v1.webp', 'tea-still-v2.webp', 'tea-still-small-v2.webp']) {
    const path = `/static/landing/${image}`;
    write(path, readFileSync(new URL(`../apps/mintea/public${path}`, import.meta.url)));
  }
  write('/static/pdfjs/6.5.438/wasm/LICENSE_OPENJPEG', 'Fixture license');
  write('/assets/__node_modules/@expo/image@2x.png', 'Static binary fixture');
  return { source, output, write };
}

test('the Pages package preserves the public documents, Expo assets, and private SPA returns', async (t) => {
  const { source, output } = fixture(t);
  const appEnv = { ...env, MINTEA_PLAID_IOS_TEAM_ID: 'ABCDEFGHIJ' };
  await writeIosAssociation(source, appEnv);
  assert.deepEqual(packageCloudflarePages(source, output, appEnv), { revision: env.GITHUB_SHA });

  const rewrites = readFileSync(join(output, '_redirects'), 'utf8').trim().split('\n').map((line) => line.split(' '));
  assert.deepEqual(rewrites.toSorted(), [
    ...publicRewrites.map(({ source, destination }) => [source, destination.slice(0, -5), '200']),
    [authConfirmationPath, authConfirmationAsset, '200'],
  ].toSorted());
  assert.equal(readFileSync(join(output, '_headers'), 'utf8'), headersWithAssociation);
  assert.equal(existsSync(join(output, '404.html')), false);
  assert.equal(existsSync(join(output, 'metadata.json')), false);
  assert.equal(existsSync(join(source, '_redirects')), false);

  // Model Pages' extensionless documents and static SPA fallback offline.
  const serve = (path) => {
    const address = new URL(path, site);
    const rewritten = rewrites.find(([from]) => from === address.pathname);
    const asset = rewritten ? `${rewritten[1]}.html` : decodeURIComponent(address.pathname);
    const file = existsSync(join(output, asset)) ? asset : existsSync(join(output, asset + '.html')) ? asset + '.html' : '/index.html';
    return { file, address, body: readFileSync(join(output, file)) };
  };
  for (const [path, [name, title]] of Object.entries(resourcePages)) {
    const { file, body } = serve(path);
    assert.equal(file, `/static/resources/${name}.html`);
    assert.ok(body.includes(`<title>${title}</title>`));
    assert.ok(body.includes(`<link rel="canonical" href="${site + path}">`));
    if (name === 'delete-account') assert.ok(body.includes('href="/security/delete-account"'));
    if (name === 'help') assert.ok(body.includes(`href="mailto:${support}"`));
    assert.deepEqual(body, readFileSync(join(source, file)));
  }
  const legacy = serve('/?code=fixture&error=access_denied');
  assert.equal(legacy.file, '/static/resources/home.html');
  assert.equal(legacy.address.search, '?code=fixture&error=access_denied');
  const confirmation = serve(authConfirmationRequest);
  assert.equal(confirmation.file, authConfirmationFile);
  assert.equal(confirmation.address.href, site + authConfirmationRequest);
  assert.ok(confirmation.body.equals(Buffer.from(authActionHtml())), 'Pages serves the exact confirmation document');
  const withdrawal = serve(withdrawalPath + '#token=fixture');
  assert.equal(withdrawal.file, withdrawalFile);
  assert.ok(withdrawal.body.equals(Buffer.from(withdrawalHtml)));
  for (const path of appRoutes) {
    const { file, body, address } = serve(path);
    assert.equal(file, '/index.html', path);
    assert.equal(address.pathname + address.search, path);
    assert.deepEqual(body, readFileSync(join(source, 'index.html')));
  }
  for (const path of assetPaths) {
    const { file, body } = serve(path);
    assert.equal(file, decodeURIComponent(path));
    assert.deepEqual(body, readFileSync(join(source, file)));
  }
});

test('the Netlify command produces internal rewrites, asset shadowing, and a private SPA fallback', async (t) => {
  const { source, output } = fixture(t);
  const appEnv = { ...env, MINTEA_PLAID_IOS_TEAM_ID: 'ABCDEFGHIJ' };
  await writeIosAssociation(source, appEnv);
  const result = spawnSync(process.execPath, [netlifyScript, source, output], { env: appEnv, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, new RegExp(`Verified the offline Netlify package for revision ${env.GITHUB_SHA}`));
  assert.equal(readFileSync(join(output, '_headers'), 'utf8'), headersWithAssociation);
  assert.equal(existsSync(join(output, 'metadata.json')), false);
  assert.equal(existsSync(join(source, '_redirects')), false);
  assert.equal(existsSync(join(source, '404.html')), false);

  const rewrites = readFileSync(join(output, '_redirects'), 'utf8').trim().split('\n').map((line) => line.split(' '));
  const publicCount = Object.keys(resourcePages).length;
  assert.deepEqual(rewrites.slice(0, publicCount).toSorted(), publicRewrites
    .map(({ source, destination }) => [source, destination, '200!']).toSorted());
  assert.deepEqual(rewrites.slice(publicCount, publicCount + 5), [
    [authConfirmationPath, authConfirmationFile, '200!'],
    [withdrawalPath, withdrawalFile, '200!'],
    ['/security/delete-account', '/index.html', '200'], ['/auth/*', '/index.html', '200'], ['/link/*', '/index.html', '200'],
  ]);
  assert.deepEqual(rewrites.at(-1), ['/*', '/index.html', '200']);
  for (const [, target, status] of rewrites) {
    assert.match(target, /^\/(?:[^/:?*]+\/)*[^/:?*]+\.html$/);
    assert.ok(statSync(join(output, target)).isFile());
    assert.match(status, /^(200!?|404)$/);
  }

  // Model first-match rules and Netlify's non-forced file shadowing offline.
  const serve = (path) => {
    const address = new URL(path, site);
    const asset = address.pathname === '/' ? '/index.html' : decodeURIComponent(address.pathname);
    const existing = existsSync(join(output, asset)) && statSync(join(output, asset)).isFile();
    const [, target, status] = rewrites.find(([route]) => route === address.pathname ||
      (route.endsWith('/*') && address.pathname.startsWith(route.slice(0, -1))));
    const shadowed = existing && !status.endsWith('!');
    const file = shadowed ? asset : target;
    return { file, address, status: shadowed ? 200 : parseInt(status, 10), body: readFileSync(join(output, file)) };
  };
  for (const [path, [name, title]] of Object.entries(resourcePages)) {
    const { file, body, status } = serve(path);
    assert.equal(status, 200);
    assert.equal(file, `/static/resources/${name}.html`);
    assert.ok(body.includes(`<title>${title}</title>`));
    assert.ok(body.includes(`<link rel="canonical" href="${site + path}">`));
    if (name === 'delete-account') assert.ok(body.includes('href="/security/delete-account"'));
    assert.deepEqual(body, readFileSync(join(source, file)));
  }
  const legacy = serve('/?code=fixture&next=https://foreign.example/');
  assert.equal(legacy.file, '/static/resources/home.html');
  assert.equal(legacy.address.search, '?code=fixture&next=https://foreign.example/');
  assert.equal(legacy.address.origin, site);
  const confirmation = serve(authConfirmationRequest);
  assert.equal(confirmation.status, 200);
  assert.equal(confirmation.file, authConfirmationFile);
  assert.equal(confirmation.address.href, site + authConfirmationRequest);
  assert.ok(confirmation.body.equals(Buffer.from(authActionHtml())), 'Netlify serves the exact confirmation document');
  const withdrawal = serve(withdrawalPath + '#token=fixture');
  assert.equal(withdrawal.status, 200);
  assert.equal(withdrawal.file, withdrawalFile);
  assert.ok(withdrawal.body.equals(Buffer.from(withdrawalHtml)));
  for (const path of appRoutes) {
    const { file, body, address, status } = serve(path);
    assert.equal(file, '/index.html', path);
    assert.equal(status, 200, path);
    assert.equal(address.pathname + address.search, path);
    assert.deepEqual(body, readFileSync(join(source, 'index.html')));
  }
  for (const path of assetPaths) {
    const { file, body, status } = serve(path);
    assert.equal(file, decodeURIComponent(path));
    assert.equal(status, 200);
    assert.deepEqual(body, readFileSync(join(source, file)));
  }
  for (const path of ['/_expo/static/js/web/missing.js', '/static/pdfjs/missing.wasm', '/assets/missing.png',
    '/.well-known/missing', '/favicon.ico', '/og.png']) {
    const { file, status } = serve(path);
    assert.equal(status, 404, path);
    assert.equal(file, '/404.html', path);
  }
});

test('the landing illustration can include Three.js shader functions in the packaged client', (t) => {
  for (const packageExport of [packageCloudflarePages, packageNetlify]) {
    const { source, output, write } = fixture(t);
    const file = '/_expo/static/js/web/illustration.js';
    const shader = 'const shader = "void RE_IndirectDiffuse_Physical() {}";';
    write(file, shader);
    packageExport(source, output, env);
    assert.equal(readFileSync(join(output, file), 'utf8'), shader);
  }
});

test('both hosting packages require the standalone email confirmation document', (t) => {
  const { source, output } = fixture(t);
  rmSync(join(source, authConfirmationFile));
  for (const packageExport of [packageCloudflarePages, packageNetlify]) {
    assert.throws(() => packageExport(source, output, env), /missing the standalone email confirmation page/);
    assert.equal(existsSync(output), false);
  }
});

test('rejects source maps, forbidden files, unauthorized bundle credentials and symbolic links', (t) => {
  const { source, output, write } = fixture(t);
  const foreignFixture = `https://${'test'.repeat(5)}.supabase.co`;
  const bad = [
    ['/_expo/static/js/web/entry.js.map', '{}', /source maps/],
    ['/_expo/static/js/web/inline.js', '//# sourceMappingURL=data:application/json;base64,e30=', /source map/],
    ['/_worker.js', 'fixture', /unexpected file/],
    ['/_redirects', '/* https://foreign.example/:splat 302', /unexpected file/],
    ['/_headers', '/*\n  Referrer-Policy: unsafe-url', /unexpected file/],
    ['/404.html', '<h1>Unexpected 404 page</h1>', /unexpected file/],
    ['/netlify.toml', '[build]', /unexpected file/],
    ['/netlify/functions/finance.mjs', 'export default () => null;', /unexpected file/],
    ['/forms/card.html', '<form>Unapproved upload</form>', /unexpected file/],
    ['/.env', 'SECRET=fixture', /hidden or unexpected path/],
    ['/_expo/static/js/web/unsafe.js', '"sb_secret_fixture_secret"', /credential-shaped value/],
    ['/_expo/static/js/web/unsafe.js', '"re_' + 'fixture-MIXed_'.repeat(2) + '"', /credential-shaped value/],
    ['/_expo/static/js/web/unsafe.js', '"sb_publishable_another_fixture_key"', /unexpected Supabase public key/],
    ['/_expo/static/js/web/unsafe.js', JSON.stringify(foreignFixture), /unexpected Supabase project/],
    ['/_expo/static/js/web/unsafe.js', `"eyJhbGciOiJIUzI1NiJ9.${Buffer.from('{"role":"service_role"}').toString('base64url')}.fixture"`, /unexpected Supabase JWT/],
  ];
  for (const [file, contents, error] of bad) {
    write(file, contents);
    for (const packageExport of [packageCloudflarePages, packageNetlify]) {
      assert.throws(() => packageExport(source, output, env), error);
      assert.equal(existsSync(output), false);
    }
    rmSync(join(source, file));
  }
  symlinkSync(join(source, 'index.html'), join(source, '_expo/static/js/web/linked.js'));
  for (const packageExport of [packageCloudflarePages, packageNetlify]) {
    assert.throws(() => packageExport(source, output, env), /without links/);
    assert.equal(existsSync(output), false);
  }
});

test('requires the pinned client and revision, preserves existing output, and refuses a nested output', (t) => {
  const { source, output } = fixture(t);
  for (const packageExport of [packageCloudflarePages, packageNetlify]) {
    assert.throws(() => packageExport(source, output, { ...env, EXPO_PUBLIC_MINTEA_SITE_URL: 'https://wrong.example.com' }), /canonical/);
    assert.throws(() => packageExport(source, output, { ...env, EXPO_PUBLIC_SUPABASE_URL: 'https://wrong.example.com' }), /production client URL/);
    assert.throws(() => packageExport(source, output, { ...env, EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL: '' }), /valid public publisher name and support email/);
    assert.throws(() => packageExport(source, output, { ...env, GITHUB_SHA: 'b'.repeat(40) }), /approved revision/);
    assert.equal(existsSync(output), false);
    assert.throws(() => packageExport(source, join(source, 'publish'), env), /outside the source/);
  }
  mkdirSync(output);
  writeFileSync(join(output, 'sentinel'), 'do not overwrite');
  for (const packageExport of [packageCloudflarePages, packageNetlify]) {
    assert.throws(() => packageExport(source, output, env), /Choose a new output/);
    assert.equal(readFileSync(join(output, 'sentinel'), 'utf8'), 'do not overwrite');
  }
});

test('requires root-relative entries, internal navigation, and a link into the deletion review', (t) => {
  const relative = fixture(t, { entryPath: entry.slice(1) });
  const withoutReview = fixture(t, { deletionLink: false });
  const refresh = fixture(t);
  const homePath = 'static/resources/home.html';
  refresh.write(homePath, readFileSync(join(refresh.source, homePath), 'utf8')
    .replace('<head>', '<head><meta http-equiv="refresh" content="0;url=https://foreign.example/">'));
  for (const packageExport of [packageCloudflarePages, packageNetlify]) {
    assert.throws(() => packageExport(relative.source, relative.output, env), /root-relative paths/);
    assert.equal(existsSync(relative.output), false);
    assert.throws(() => packageExport(withoutReview.source, withoutReview.output, env), /browser deletion review/);
    assert.equal(existsSync(withoutReview.output), false);
    assert.throws(() => packageExport(refresh.source, refresh.output, env), /preserve the requested browser address/);
    assert.equal(existsSync(refresh.output), false);
  }
});
