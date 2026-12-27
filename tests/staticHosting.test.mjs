import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import vercel from '../vercel.json' with { type: 'json' };
import project from '../scripts/production-supabase.json' with { type: 'json' };
import { packageCloudflarePages } from '../scripts/package-cloudflare-pages.mjs';
import { writeIosAssociation } from '../scripts/plaid-ios-association.mjs';

const site = 'https://mintea-ai.app';
const env = {
  GITHUB_SHA: 'a'.repeat(40), EXPO_PUBLIC_MINTEA_SITE_URL: site,
  EXPO_PUBLIC_SUPABASE_URL: `https://${project.projectRef}.supabase.co`,
  EXPO_PUBLIC_SUPABASE_ANON_KEY: 'sb_publishable_fake_fixture_key',
};
const entry = '/_expo/static/js/web/entry.js';
const css = '/_expo/static/css/entry.css';
const resourcePages = {
  '/': ['home', 'Mintea — Free budgeting and personal finance'],
  '/help': ['help', 'Help · Mintea'],
  '/privacy': ['privacy', 'Privacy policy · Mintea'],
  '/delete-account': ['delete-account', 'Delete your Mintea account · Mintea'],
};

function fixture(t, { entryPath = entry, deletionLink = true } = {}) {
  const tmp = mkdtempSync(join(tmpdir(), 'mintea-pages-test-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const source = join(tmp, 'production');
  const output = join(tmp, 'pages');
  function write(path, contents) {
    const file = join(source, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, contents);
  }
  const script = `console.log(${JSON.stringify(env.EXPO_PUBLIC_SUPABASE_URL)}, ${JSON.stringify(env.EXPO_PUBLIC_SUPABASE_ANON_KEY)}, "${site}", "mintea-personal-site-v1");`;
  const signature = createHash('sha256').update(script).digest('base64');
  const html = (heading = '', fallback = '') => `<!doctype html><html><head>${heading}<link rel="stylesheet" href="${css}"></head><body>
    ${fallback}<div id="root"></div><script data-mintea-revision="${env.GITHUB_SHA}" integrity="sha256-${signature}" src="${entryPath}"></script></body></html>`;
  write(entry, script);
  write(css, '.flex-row { flex-direction: row; }.items-center {align-items:center}.rounded-full{border-radius:999px}');
  write('/_expo/static/js/web/[id]-fixture.js', 'console.log("lazy route");');
  write('/metadata.json', '{}');
  write('/index.html', html());
  for (const [path, [name, title]] of Object.entries(resourcePages)) {
    const heading = `<title>${title}</title><link rel="canonical" href="${site + path}">` +
      '<meta name="application-name" content="Mintea"><meta name="apple-mobile-web-app-title" content="Mintea">' +
      `<meta property="og:site_name" content="Mintea"><meta property="og:title" content="${title}"><meta name="twitter:title" content="${title}">`;
    const resource = name === 'home' ? '' : ` data-mintea-resource="${name}"`;
    const link = deletionLink && name === 'delete-account' ? '<a href="/security/delete-account">Review account deletion</a>' : '';
    write(`/static/resources/${name}.html`, html(heading,
      `<noscript><main class="mintea-resource"${resource}><h1>${title}</h1>${link}</main></noscript>`));
  }
  for (const image of ['glass-mint-v1.webp', 'tea-still-v1.webp']) {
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
  assert.deepEqual(rewrites.toSorted(), vercel.rewrites.slice(0, 4)
    .map(({ source, destination }) => [source, destination.slice(0, -5), '200']).toSorted());
  assert.equal(readFileSync(join(output, '_headers'), 'utf8'), '/*\n  Cache-Control: no-store\n  Referrer-Policy: no-referrer\n' +
    '  X-Content-Type-Options: nosniff\n/.well-known/apple-app-site-association\n  Content-Type: application/json\n');
  assert.equal(existsSync(join(output, '404.html')), false);
  assert.equal(existsSync(join(output, 'metadata.json')), false);
  assert.equal(existsSync(join(source, '_redirects')), false);

  // Model Pages' extensionless documents and static SPA fallback offline.
  const serve = (path) => {
    const address = new URL(path, site);
    const rewritten = rewrites.find(([from]) => from === address.pathname);
    const asset = rewritten ? `${rewritten[1]}.html` : decodeURIComponent(address.pathname);
    const file = existsSync(join(output, asset)) ? asset : '/index.html';
    return { file, address, body: readFileSync(join(output, file)) };
  };
  for (const [path, [name, title]] of Object.entries(resourcePages)) {
    const { file, body } = serve(path);
    assert.equal(file, `/static/resources/${name}.html`);
    assert.ok(body.includes(`<title>${title}</title>`));
    assert.ok(body.includes(`<link rel="canonical" href="${site + path}">`));
    if (name === 'delete-account') assert.ok(body.includes('href="/security/delete-account"'));
    assert.deepEqual(body, readFileSync(join(source, file)));
  }
  const legacy = serve('/?code=fixture&error=access_denied');
  assert.equal(legacy.file, '/static/resources/home.html');
  assert.equal(legacy.address.search, '?code=fixture&error=access_denied');
  for (const path of ['/accounts', '/security/delete-account', '/verify-mfa', '/sign-in', '/family/accept', '/link/ios',
    '/link/oauth?oauth_state_id=fixture', '/auth/callback?flow=signup&code=fixture',
    '/auth/email-change?code=fixture', '/reset-password?flow=recovery&code=fixture']) {
    const { file, body, address } = serve(path);
    assert.equal(file, '/index.html', path);
    assert.equal(address.pathname + address.search, path);
    assert.deepEqual(body, readFileSync(join(source, 'index.html')));
  }
  for (const path of [entry, css, '/_expo/static/js/web/%5Bid%5D-fixture.js', '/assets/__node_modules/@expo/image@2x.png',
    '/static/pdfjs/6.5.438/wasm/LICENSE_OPENJPEG', '/.well-known/apple-app-site-association']) {
    const { file, body } = serve(path);
    assert.equal(file, decodeURIComponent(path));
    assert.deepEqual(body, readFileSync(join(source, file)));
  }
});

test('rejects source maps, forbidden files, unauthorized bundle credentials and symbolic links', (t) => {
  const { source, output, write } = fixture(t);
  const foreignFixture = `https://${'test'.repeat(5)}.supabase.co`;
  const bad = [
    ['/_expo/static/js/web/entry.js.map', '{}', /source maps/],
    ['/_expo/static/js/web/inline.js', '//# sourceMappingURL=data:application/json;base64,e30=', /source map/],
    ['/_worker.js', 'fixture', /unexpected file/],
    ['/.env', 'SECRET=fixture', /hidden or unexpected path/],
    ['/_expo/static/js/web/unsafe.js', '"sb_secret_fixture_secret"', /credential-shaped value/],
    ['/_expo/static/js/web/unsafe.js', '"sb_publishable_another_fixture_key"', /unexpected Supabase public key/],
    ['/_expo/static/js/web/unsafe.js', JSON.stringify(foreignFixture), /unexpected Supabase project/],
    ['/_expo/static/js/web/unsafe.js', `"eyJhbGciOiJIUzI1NiJ9.${Buffer.from('{"role":"service_role"}').toString('base64url')}.fixture"`, /unexpected Supabase JWT/],
  ];
  for (const [file, contents, error] of bad) {
    write(file, contents);
    assert.throws(() => packageCloudflarePages(source, output, env), error);
    assert.equal(existsSync(output), false);
    rmSync(join(source, file));
  }
  symlinkSync(join(source, 'index.html'), join(source, '_expo/static/js/web/linked.js'));
  assert.throws(() => packageCloudflarePages(source, output, env), /without links/);
  assert.equal(existsSync(output), false);
});

test('requires the pinned client and revision, preserves existing output, and refuses a nested output', (t) => {
  const { source, output } = fixture(t);
  assert.throws(() => packageCloudflarePages(source, output, { ...env, EXPO_PUBLIC_MINTEA_SITE_URL: 'https://wrong.example.com' }), /canonical/);
  assert.throws(() => packageCloudflarePages(source, output, { ...env, EXPO_PUBLIC_SUPABASE_URL: 'https://wrong.example.com' }), /production client URL/);
  assert.throws(() => packageCloudflarePages(source, output, { ...env, GITHUB_SHA: 'b'.repeat(40) }), /approved revision/);
  assert.equal(existsSync(output), false);
  assert.throws(() => packageCloudflarePages(source, join(source, 'pages'), env), /outside the source/);
  mkdirSync(output);
  writeFileSync(join(output, 'sentinel'), 'do not overwrite');
  assert.throws(() => packageCloudflarePages(source, output, env), /Choose a new output/);
  assert.equal(readFileSync(join(output, 'sentinel'), 'utf8'), 'do not overwrite');
});

test('requires root-relative entries and an accessible entry into the deletion review', (t) => {
  const relative = fixture(t, { entryPath: entry.slice(1) });
  assert.throws(() => packageCloudflarePages(relative.source, relative.output, env), /root-relative paths/);
  assert.equal(existsSync(relative.output), false);
  const withoutReview = fixture(t, { deletionLink: false });
  assert.throws(() => packageCloudflarePages(withoutReview.source, withoutReview.output, env), /signed-in review/);
  assert.equal(existsSync(withoutReview.output), false);
});
