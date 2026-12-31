import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkBuiltWebRevision, checkPublishedWebRevision as checkPublishedRelease, stampWebRelease, webGoogleRequired } from '../scripts/check-client-export.mjs';
import { verifyPublishedWeb } from '../scripts/verify-published-web.mjs';
import { authActionFile, authActionHtml, authActionUrl } from '../scripts/auth-email-action.mjs';
import { actionHeaders, actionResponse, withdrawalDocument, withdrawalResponse } from './support/authActionFixture.mjs';
import { emailWithdrawalPageFile, emailWithdrawalPagePath } from '../supabase/functions/_shared/emailOrigin.ts';
import { optionalEmailWithdrawalHtml } from '../scripts/optional-email-withdrawal-page.mjs';

const revision = 'a'.repeat(40);
const previous = 'b'.repeat(40);
const entryPath = '/_expo/static/js/web/entry.js';
const stylesheetPath = '/_expo/static/css/entry.css';
const reviewedSignIn = webGoogleRequired ? 'mintea-web-google-v1' : 'mintea-email-only-v1';
const entry = Buffer.from('\uFEFFconsole.log("Mintea","' + reviewedSignIn + '");\n');
const css = Buffer.from('.flex-row { flex-direction: row; }\n');
const integrity = `sha256-${createHash('sha256').update(entry).digest('base64')}`;
const cssIntegrity = `sha256-${createHash('sha256').update(css).digest('base64')}`;
const bootstrap = '<script id="mintea-startup-theme">document.title = "Mintea";</script>';
const stylesheetLink = `<link rel="stylesheet" href="${stylesheetPath}">`;
const index = `<!doctype html><html><head>${bootstrap}${stylesheetLink}</head><body><div id="root"></div><script src="${entryPath}" defer></script></body></html>`;
const marker = `data-mintea-revision="${revision}" integrity="${integrity}"`;
const stamped = index.replace(`<script src="${entryPath}"`, `<script ${marker} src="${entryPath}"`);
const origins = ['https://mintea-ai.app', 'https://mintea-seven.vercel.app'];
const withdrawalUrl = origins[0] + emailWithdrawalPagePath;
const landingImages = new Map(['ritual-mint-tea-v1.webp', 'tea-still-v2.webp', 'tea-still-small-v2.webp'].map((file) => {
  const path = `/static/landing/${file}`;
  return [path, readFileSync(new URL(`../apps/mintea/public${path}`, import.meta.url))];
}));
const [heroImage, teaImage] = landingImages.keys();
const publicRoutes = {
  '/': ['home', 'Mintea — Free budgeting and personal finance'],
  '/help': ['help', 'Help · Mintea'],
  '/privacy': ['privacy', 'Privacy policy · Mintea'],
  '/terms': ['terms', 'Connect terms · Mintea'],
  '/delete-account': ['delete-account', 'Delete your Mintea account · Mintea'],
};
const returns = ['/sign-in', '/verify-mfa', '/auth/callback', '/reset-password', '/auth/email-change',
  '/family/accept', '/link/oauth', '/link/ios', '/settings'];
const pages = [...Object.keys(publicRoutes), ...returns, '/security/delete-account'];
const homeReturns = ['/?code=mintea-static-check', '/?error=access_denied', '/?error_code=otp_expired',
  '/?error_description=mintea-static-check',
  '/?access_token=mintea-static-check',
  '/?refresh_token=mintea-static-check',
  '/?provider_token=mintea-static-check',
  '/?provider_refresh_token=mintea-static-check',
];
const attempt = '00000000-0000-4000-8000-000000000000';
const connectReturn = '/settings?section=profile&task=household-plan';
const queryReturns = [
  `/auth/callback?flow=signup&attempt=mail.${attempt}`,
  `/auth/callback?flow=oauth&attempt=${attempt}`,
  `/reset-password?flow=recovery&attempt=mail.${attempt}`,
  `/reset-password?flow=recovery&attempt=signed-in.${attempt}`,
].flatMap((path) => [path, `${path}&code=mintea-static-check`, `${path}&error=access_denied`]).concat([
  '/auth/email-change?code=mintea-static-check',
  '/auth/email-change?error=access_denied',
  '/link/oauth?oauth_state_id=mintea-static-check',
  connectReturn,
]);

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

function writeAssets(directory) {
  for (const [path, data] of [[entryPath, entry], [stylesheetPath, css], ...landingImages]) {
    const file = join(directory, path.slice(1));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, data);
  }
}

function writeExport(t, { contact = false } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'mintea-web-revision-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  writeAssets(directory);
  const resources = join(directory, 'static', 'resources');
  mkdirSync(resources, { recursive: true });
  mkdirSync(dirname(join(directory, authActionFile)), { recursive: true });
  writeFileSync(join(directory, authActionFile), authActionHtml());
  mkdirSync(dirname(join(directory, emailWithdrawalPageFile)), { recursive: true });
  writeFileSync(join(directory, emailWithdrawalPageFile), withdrawalDocument());
  writeFileSync(join(directory, 'index.html'), stamped);
  for (const [path, [route]] of Object.entries(publicRoutes)) {
    writeFileSync(join(resources, `${route}.html`), pageDocument(path, stamped, contact));
  }
  return directory;
}

function html(body) {
  return new Response(body, { headers: {
    'content-type': 'text/html', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer',
  } });
}

function javascript(body) {
  return new Response(body, { headers: { 'content-type': 'application/javascript' } });
}

function stylesheet(body = css) {
  return new Response(body, { headers: { 'content-type': 'text/css' } });
}

function webp(body, headers = {}) {
  return new Response(body, { headers: { 'content-type': 'image/webp', ...headers } });
}

// RIFF lengths and padding are correct. These are malformed image frames,
// including a container that has valid VP8X dimensions but no usable pixels.
function invalidLandingImages() {
  function container(...chunks) {
    const body = Buffer.concat(chunks.map(([tag, payload]) => {
      const bytes = Buffer.from(payload);
      const chunk = Buffer.alloc(8 + bytes.length + bytes.length % 2);
      chunk.write(tag, 0, 'latin1');
      chunk.writeUInt32LE(bytes.length, 4);
      bytes.copy(chunk, 8);
      return chunk;
    }));
    const header = Buffer.from('RIFF....WEBP', 'latin1');
    header.writeUInt32LE(4 + body.length, 4);
    return Buffer.concat([header, body]);
  }
  const vp8 = landingImages.get(heroImage).subarray(20);
  const corruptFrame = (start, values) => {
    const frame = Buffer.from(vp8);
    frame.set(values, start);
    return container(['VP8 ', frame]);
  };
  return [
    container(['VP8L', [0x2f]]),
    container(['VP8L', [0x2f, 0, 0, 0, 0]]),
    // Valid dimensions and version, but the lossless bitstream is truncated.
    container(['VP8L', [0x2f, 0, 0, 0, 0, 0]]),
    container(['VP8L', [0x2f, 0, 0, 0, 0x20, 1]]),
    container(['VP8 ', vp8.subarray(0, 11)]),
    corruptFrame(3, [0, 0, 0]),
    corruptFrame(6, [0, 0]),
    corruptFrame(0, [vp8[0] | 1]),
    container(['VP8X', Buffer.alloc(10)], ['VP8 ', vp8]),
    container(['VP8 ', vp8], ['VP8 ', vp8]),
    container(['ANIM', Buffer.alloc(6)], ['VP8 ', vp8]),
  ];
}

function checkPublishedWebRevision(expected, request, options) {
  return checkPublishedRelease(expected, (url, init) => {
    if (url === authActionUrl) return actionResponse();
    if (url === withdrawalUrl) return withdrawalResponse();
    const { origin, pathname } = new URL(url);
    const image = origins.includes(origin) && landingImages.get(pathname);
    return image ? webp(image) : request(url, init);
  }, options);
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
  writeAssets(dist);
  const injector = fileURLToPath(new URL('../scripts/inject-web-metadata.mjs', import.meta.url));
  const indexFile = join(dist, 'index.html');
  const publicClient = {
    EXPO_PUBLIC_SUPABASE_URL: 'https://fixture.example.com',
    EXPO_PUBLIC_SUPABASE_ANON_KEY: 'sb_publishable_fixture',
    EXPO_PUBLIC_MINTEA_SITE_URL: origins[0],
    EXPO_PUBLIC_MINTEA_PUBLISHER_NAME: 'Fictional publisher',
    EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL: 'help@example.test',
  };
  for (const { demo, configured, production } of [
    { demo: false, configured: true, production: true },
    { demo: true, configured: true, production: true },
    { demo: false, configured: true, production: false },
    { demo: false, configured: false, production: false },
  ]) {
    writeFileSync(indexFile, index);
    const env = { PATH: process.env.PATH, EXPO_NO_DOTENV: '1', EXPO_NO_CLIENT_ENV_VARS: demo ? '1' : '0',
      ...(production ? { VERCEL_ENV: 'production', VERCEL_GIT_COMMIT_SHA: revision } : {}),
      ...(configured ? publicClient : {}) };
    execFileSync(process.execPath, ['--experimental-strip-types', injector], { cwd, env, stdio: 'pipe' });
    const hasReleaseStamp = production && !demo;
    if (hasReleaseStamp) checkBuiltWebRevision(dist, env);
    assert.equal(readFileSync(join(dist, emailWithdrawalPageFile), 'utf8'), optionalEmailWithdrawalHtml(hasReleaseStamp
      ? { projectUrl: publicClient.EXPO_PUBLIC_SUPABASE_URL, supportEmail: publicClient.EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL } : {}));
    for (const file of [indexFile, ...['home', 'help', 'privacy', 'terms', 'delete-account'].map((page) =>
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
  assert.deepEqual(verifiedManifest.stylesheets,
    Object.fromEntries(pages.map((page) => [page, [[stylesheetPath, cssIntegrity]]])));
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

test('the public probe checks public and SPA pages and downloads each required asset once per host', async (t) => {
  const verifiedManifest = checkBuiltWebRevision(writeExport(t), { GITHUB_SHA: revision });
  const pageUrls = origins.flatMap((origin) => [...pages, ...homeReturns, ...queryReturns].map((path) => origin + path));
  const assetUrls = origins.flatMap((origin) => [entryPath, stylesheetPath, ...landingImages.keys()].map((path) => origin + path));
  const calls = [];
  await checkPublishedRelease(revision, async (url, options) => {
    calls.push(url);
    assert.equal(options.credentials, 'omit');
    assert.equal(options.cache, 'no-store');
    assert.equal(options.referrerPolicy, 'no-referrer');
    assert.equal(options.headers.Authorization, undefined);
    if (url === authActionUrl) return actionResponse();
    if (url === withdrawalUrl) return withdrawalResponse();
    if (pageUrls.includes(url)) {
      assert.equal(options.redirect, 'error');
      return html(pageDocument(new URL(url).pathname));
    }
    assert.ok(assetUrls.includes(url));
    assert.equal(options.redirect, 'manual');
    const image = landingImages.get(new URL(url).pathname);
    if (image) {
      assert.equal(options.headers.Accept, 'image/webp');
      return webp(image);
    }
    return url.endsWith(stylesheetPath) ? stylesheet() : javascript(entry);
  }, { manifest: verifiedManifest });
  assert.deepEqual(calls.toSorted(), [...pageUrls, ...assetUrls, authActionUrl, withdrawalUrl].toSorted());
});

test('email withdrawal must serve the approved active document directly, with all privacy headers', async (t) => {
  const directory = writeExport(t);
  const file = join(directory, emailWithdrawalPageFile);
  const env = { GITHUB_SHA: revision };
  const manifest = checkBuiltWebRevision(directory, env);
  const verify = respond => checkPublishedRelease(revision, async (url, options) => {
    if (url === authActionUrl) return actionResponse();
    if (url === withdrawalUrl) {
      assert.equal(options.redirect, 'error');
      return respond();
    }
    const path = new URL(url).pathname;
    if (landingImages.has(path)) return webp(landingImages.get(path));
    if (path === entryPath) return javascript(entry);
    if (path === stylesheetPath) return stylesheet();
    return html(pageDocument(path));
  }, { manifest });
  for (const content of [pageDocument('/'), optionalEmailWithdrawalHtml(), withdrawalDocument('wrong@example.test'),
    optionalEmailWithdrawalHtml({ projectUrl: 'https://incorrect.example.com', supportEmail: 'support@mintea-ai.app' }),
    withdrawalDocument() + '<script>extra()</script>']) {
    writeFileSync(file, content);
    assert.throws(() => checkBuiltWebRevision(directory, env), /protected email withdrawal/);
    await assert.rejects(verify(() => new Response(content, { headers: actionHeaders })), /protected email withdrawal/);
  }
  rmSync(file);
  assert.throws(() => checkBuiltWebRevision(directory, env), { code: 'ENOENT' });
  for (const header of Object.keys(actionHeaders)) {
    const headers = new Headers(actionHeaders);
    headers.delete(header);
    await assert.rejects(verify(() => new Response(withdrawalDocument(), { headers })), /withdrawal/);
  }
  await assert.rejects(verify(() => Response.redirect(origins[0])), /withdrawal.*HTTP 200/);
  await assert.rejects(verify(() => new Response(null, { status: 404 })), /withdrawal.*HTTP 200/);
});

test('the standalone confirmation page must match the reviewed bytes before promotion', (t) => {
  const directory = writeExport(t);
  writeFileSync(join(directory, authActionFile), index);
  assert.throws(() => checkBuiltWebRevision(directory, { GITHUB_SHA: revision }), /protected email confirmation/);
});

test('the prebuilt manifest verifies the pinned WebP for each immutable URL', (t) => {
  const directory = writeExport(t);
  const env = { GITHUB_SHA: revision };
  const referenced = ['RitualScene.web.tsx', 'FinalTeaScene.web.tsx'].flatMap((file) => {
    const source = readFileSync(new URL(`../apps/mintea/components/landing/${file}`, import.meta.url), 'utf8');
    return [...source.matchAll(/<(?:img|source)\b[^>]*\bsrc(?:Set)?="(\/static\/landing\/[^"\s]+\.webp)"/g)].map((match) => match[1]);
  });
  assert.deepEqual(referenced, [...landingImages.keys()]);
  assert.deepEqual(checkBuiltWebRevision(directory, env).landingImages, [...landingImages].map(([path, bytes]) =>
    [path, `sha256-${createHash('sha256').update(bytes).digest('base64')}`]));
  const file = join(directory, teaImage.slice(1));
  const rejected = () => assert.throws(() => checkBuiltWebRevision(directory, env), /tea-still-v2\.webp.*static WebP/);
  rmSync(file);
  rejected();
  writeFileSync(file, landingImages.get(teaImage).subarray(0, 20));
  rejected();
  writeFileSync(file, Buffer.alloc(512 * 1024 + 1));
  rejected();
  writeFileSync(file, landingImages.get(heroImage));
  rejected();
  for (const bytes of invalidLandingImages()) {
    writeFileSync(file, bytes);
    rejected();
  }
});

test('promotion rejects stale, redirected, mislabeled, and unbounded landing image responses', async (t) => {
  const manifest = checkBuiltWebRevision(writeExport(t), { GITHUB_SHA: revision });
  const target = origins[1] + teaImage;
  const get = (changed) => async (url) => {
    if (url === authActionUrl) return actionResponse();
    if (url === withdrawalUrl) return withdrawalResponse();
    if (url === target) return changed();
    const path = new URL(url).pathname;
    if (landingImages.has(path)) return webp(landingImages.get(path));
    if (path === entryPath) return javascript(entry);
    if (path === stylesheetPath) return stylesheet();
    return html(pageDocument(path));
  };
  const cases = [
    [() => new Response('Not found', { status: 404 }), /landing image.*HTTP 404/],
    [() => Response.redirect('https://untrusted.example/art.webp'), /landing image.*redirected away/],
    [() => html('<!doctype html><title>Fallback</title>'), /landing image.*fallback HTML/],
    [() => webp('<!doctype html><title>Fallback</title>'), /landing image.*complete static WebP/],
    [() => webp(landingImages.get(teaImage), { 'content-type': 'image/png' }), /landing image.*content type/],
    [() => webp(landingImages.get(heroImage)), /landing image.*does not match the pinned, complete static WebP/],
    [() => webp(landingImages.get(teaImage), { 'content-length': '524289' }), /landing image.*size limit/],
    [() => webp(new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(524289)); } })),
      /landing image.*size limit/],
  ];
  for (const [response, expected] of cases) {
    await assert.rejects(checkPublishedRelease(revision, get(response), { manifest }), expected);
  }
  await checkPublishedRelease(revision, get(() => webp(landingImages.get(teaImage))));
  for (const bytes of invalidLandingImages()) {
    const hash = 'sha256-' + createHash('sha256').update(bytes).digest('base64');
    const forged = { ...manifest, landingImages: manifest.landingImages.with(1, [teaImage, hash]) };
    const fetchImage = get(() => webp(bytes));
    await assert.rejects(checkPublishedRelease(revision, fetchImage),
      /landing image.*complete static WebP/);
    await assert.rejects(checkPublishedRelease(revision, assert.fail, { manifest: forged }),
      /manifest.*required landing images.*pinned SHA-256/);
  }
  await assert.rejects(checkPublishedRelease(revision, get(cases[3][0])), /landing image.*complete static WebP/);
  await assert.rejects(checkPublishedRelease(revision, get(() => webp(landingImages.get(heroImage)))),
    /landing image.*pinned, complete static WebP/);
  await assert.rejects(checkPublishedRelease(revision, assert.fail, { manifest: {
    ...manifest, landingImages: manifest.landingImages.with(0, ['https://untrusted.example/art.webp', manifest.landingImages[0][1]]),
  } }), /manifest must include the required landing images/);
});

test('Vercel routes the Stripe return to the app shell and sets private headers', () => {
  const config = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));
  const { pathname } = new URL(connectReturn, origins[0]);
  const rewrite = config.rewrites.find(({ source }) => new RegExp('^(?:' + source + ')$').test(pathname));
  assert.equal(rewrite?.destination, '/index.html');
  const settings = config.headers.find(({ source }) => source === pathname);
  const headers = Object.fromEntries(settings?.headers.map(({ key, value }) => [key, value]) ?? []);
  assert.equal(headers['Cache-Control'], 'no-store');
  assert.equal(headers['Referrer-Policy'], 'no-referrer');
});

test('both aliases keep sign-in, bank and billing returns private after promotion', async () => {
  for (const [host, path, missing] of [
    [origins[0], '/auth/callback', 'referrer-policy'], [origins[1], '/reset-password', 'cache-control'],
    [origins[0], '/link/ios', 'cache-control'], [origins[1], '/family/accept', 'referrer-policy'],
    [origins[0], '/settings', 'referrer-policy'],
  ]) {
    await assert.rejects(checkPublishedWebRevision(revision, async (url) => {
      if (url.endsWith(entryPath)) return javascript(entry);
      if (url.endsWith(stylesheetPath)) return stylesheet();
      const response = html(pageDocument(new URL(url).pathname));
      if (url === host + path) response.headers.delete(missing);
      return response;
    }), { message: `The published ${new URL(host).host + path} return page must set Cache-Control no-store and Referrer-Policy no-referrer.` });
  }
});

test('promotion checks privacy, redirects and the built app entry on query-bearing returns', async (t) => {
  const manifest = checkBuiltWebRevision(writeExport(t), { GITHUB_SHA: revision });
  for (const origin of origins) {
    const alternateEntry = '/_expo/static/js/web/alternate-entry.js';
    for (const path of [queryReturns[1], connectReturn]) {
      const serve = (altered) => async (url) => {
        if (url === origin + path) return altered();
        if (url.endsWith(entryPath)) return javascript(entry);
        if (url.endsWith(stylesheetPath)) return stylesheet();
        return html(pageDocument(new URL(url).pathname));
      };
      for (const header of ['cache-control', 'referrer-policy']) {
        await assert.rejects(checkPublishedWebRevision(revision, serve(() => {
          const response = html(stamped);
          response.headers.delete(header);
          return response;
        }), { manifest }), /must set Cache-Control no-store and Referrer-Policy no-referrer/);
      }
      await assert.rejects(checkPublishedWebRevision(revision,
        serve(() => Response.redirect(origin + path.split('?')[0])), { manifest }),
      /must return HTTP 200 HTML directly/);
      await assert.rejects(checkPublishedWebRevision(revision,
        serve(() => html(stamped.replace(entryPath, alternateEntry))), { manifest }),
      /does not match the verified prebuilt entry manifest/);
    }
  }
});

test('legacy Home return queries on both hosts retain private headers and the verified Home page', async (t) => {
  const manifest = checkBuiltWebRevision(writeExport(t), { GITHUB_SHA: revision });
  for (const origin of origins) {
    for (const path of homeReturns) {
      const key = new URL(path, origin).searchParams.keys().next().value;
      for (const missing of ['cache-control', 'referrer-policy']) {
        await assert.rejects(checkPublishedWebRevision(revision, async (url) => {
          if (url.endsWith(entryPath)) return javascript(entry);
          if (url.endsWith(stylesheetPath)) return stylesheet();
          const response = html(pageDocument(new URL(url).pathname));
          if (url === origin + path) response.headers.delete(missing);
          return response;
        }, { manifest }), { message: `The published ${new URL(origin).host}/ (${key}) return page must set Cache-Control no-store and Referrer-Policy no-referrer.` });
      }
    }
    await assert.rejects(checkPublishedWebRevision(revision, async (url) => {
      if (url.endsWith(entryPath)) return javascript(entry);
      if (url.endsWith(stylesheetPath)) return stylesheet();
      const path = new URL(url).pathname;
      return html(pageDocument(path, stamped, url === origin + homeReturns[0]));
    }, { manifest }), /does not match the verified public page content/);
  }
});

test('standalone revision checks compare legacy returns with bare Home on the same host', async () => {
  for (const changedHost of origins) {
    for (const changedPath of homeReturns) {
      const serve = (change) => async (url) => {
        if (url.endsWith(entryPath)) return javascript(entry);
        if (url.endsWith(stylesheetPath)) return stylesheet();
        const { origin, pathname } = new URL(url);
        // Host-specific contact text is allowed in a check without a build manifest.
        const contact = (origin === origins[1]) !== (change && url === changedHost + changedPath);
        return html(pageDocument(pathname, stamped, contact));
      };
      await assert.rejects(checkPublishedWebRevision(revision, serve(true)), (error) => {
        assert.match(error.message, /does not match the public Home page/);
        assert.ok(error.message.includes(new URL(changedHost).host));
        assert.doesNotMatch(error.message, /mintea-static-check|access_denied|otp_expired|@/);
        return true;
      });
      if (changedPath === homeReturns[0]) await checkPublishedWebRevision(revision, serve(false));
    }
  }
});

test('each host must keep the reviewed sign-in client on a return even without a supplied manifest', async () => {
  const other = '/_expo/static/js/web/other.js';
  for (const origin of origins) {
    const opposite = webGoogleRequired ? '"mintea-email-only-v1"' : '"mintea-web-google-v1"';
    for (const signature of [opposite, '"mintea-web-google-v1","mintea-email-only-v1"', '"other"']) {
      const alternate = Buffer.from('console.log(' + signature + ');');
      const hash = 'sha256-' + createHash('sha256').update(alternate).digest('base64');
      const otherPage = stamped.replace(entryPath, other).replace(integrity, hash);
      await assert.rejects(checkPublishedWebRevision(revision, async url => {
        if (url.endsWith(entryPath)) return javascript(entry);
        if (url.endsWith(other)) return javascript(alternate);
        if (url.endsWith(stylesheetPath)) return stylesheet();
        if (url === origin + '/sign-in') return html(otherPage);
        return html(pageDocument(new URL(url).pathname));
      }), /active web client must have .* sign-in/);
    }
  }
});

test('an internally consistent deployment for the same revision can still differ from the verified prebuilt entries', async (t) => {
  const verifiedManifest = checkBuiltWebRevision(writeExport(t), { GITHUB_SHA: revision });
  const changedEntry = Buffer.from('console.log("Other configuration","' + reviewedSignIn + '");');
  const changedIntegrity = `sha256-${createHash('sha256').update(changedEntry).digest('base64')}`;
  const request = async (url) => {
    const legacyHost = url.startsWith(origins[1] + '/');
    if (url.endsWith(entryPath)) return javascript(legacyHost ? changedEntry : entry);
    if (url.endsWith(stylesheetPath)) return stylesheet();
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
    if (url.endsWith(stylesheetPath)) return stylesheet();
    return html(pageDocument(new URL(url).pathname, url === origins[0] + '/sign-in' ? stamped.replace(entryPath, differentPath) : stamped));
  };
  await checkPublishedWebRevision(revision, request);
  await assert.rejects(checkPublishedWebRevision(revision, request, { manifest: verifiedManifest }),
    /mintea-ai\.app\/sign-in.*does not match the verified prebuilt entry manifest/);
  await assert.rejects(checkPublishedWebRevision(previous, assert.fail, { manifest: verifiedManifest }),
    /manifest must match the approved revision/);
});

test('promotion rejects missing or changed stylesheet links on either host', async (t) => {
  const directory = writeExport(t);
  const env = { GITHUB_SHA: revision };
  const verifiedManifest = checkBuiltWebRevision(directory, env);
  const legacyHelp = origins[1] + '/help';
  const withoutStylesheet = stamped.replace(stylesheetLink, '');
  const withOtherStylesheet = stamped.replace(stylesheetPath, '/_expo/static/css/old.css');
  const withForeignStylesheet = stamped.replace(stylesheetPath, 'https://untrusted.example' + stylesheetPath);
  writeFileSync(join(directory, 'static/resources/help.html'), pageDocument('/help', withoutStylesheet));
  assert.throws(() => checkBuiltWebRevision(directory, env), /must link a baseline Expo stylesheet/);

  for (const [destination, changed, expected] of [
    [legacyHelp, withoutStylesheet, /mintea-seven\.vercel\.app\/help.*must link a baseline Expo stylesheet/],
    [origins[0] + '/', withOtherStylesheet, /mintea-ai\.app\/.*does not match the verified prebuilt stylesheet manifest/],
    [legacyHelp, withForeignStylesheet, /mintea-seven\.vercel\.app\/help.*CSS reference.*same-origin Expo asset/],
  ]) {
    await assert.rejects(checkPublishedWebRevision(revision, async (url) => {
      if (url.endsWith(entryPath)) return javascript(entry);
      if (url.endsWith(stylesheetPath)) return stylesheet();
      return html(pageDocument(new URL(url).pathname, url === destination ? changed : stamped));
    }, { manifest: verifiedManifest }), expected);
  }
});

test('promotion checks that both hosts serve the actual stylesheet bytes', async (t) => {
  const verifiedManifest = checkBuiltWebRevision(writeExport(t), { GITHUB_SHA: revision });
  for (const [response, expected] of [
    [() => new Response('Not found', { status: 404 }), /mintea-seven\.vercel\.app.*CSS reference.*returned HTTP 404/],
    [() => stylesheet('<!doctype html><title>Fallback</title>'), /returned fallback HTML instead of CSS/],
    [() => stylesheet('.flex-row { flex-direction: column; }'), /does not match the verified prebuilt stylesheet/],
  ]) {
    await assert.rejects(checkPublishedWebRevision(revision, async (url) => {
      if (url.endsWith(entryPath)) return javascript(entry);
      if (url.endsWith(stylesheetPath)) return url.startsWith(origins[1]) ? response() : stylesheet();
      return html(pageDocument(new URL(url).pathname));
    }, { manifest: verifiedManifest }), expected);
  }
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
      if (url.endsWith(stylesheetPath)) return stylesheet();
      const page = pageDocument(new URL(url).pathname, stamped, true);
      return html(url === origin + path ? change(page) : page);
    }, { manifest: verifiedManifest }), {
      message: `The published ${new URL(origin).host + path} page does not match the verified public page content.`,
    });
  }
  await assert.rejects(checkPublishedWebRevision(revision, async (url) => {
    if (url.endsWith(entryPath)) return javascript(entry);
    if (url.endsWith(stylesheetPath)) return stylesheet();
    return html(url === origins[0] + '/help' ? stamped : pageDocument(new URL(url).pathname, stamped, true));
  }, { manifest: verifiedManifest }), /mintea-ai\.app\/help page must have one tab title/);
});

test('a stale legacy SPA page or a stale served bundle fails independently', async () => {
  await assert.rejects(checkPublishedWebRevision(revision, async (url) => {
    if (url.endsWith(entryPath)) return javascript(entry);
    if (url.endsWith(stylesheetPath)) return stylesheet();
    if (url === origins[1] + '/sign-in') return html(stamped.replace(revision, previous));
    return html(pageDocument(new URL(url).pathname));
  }), /mintea-seven\.vercel\.app\/sign-in.*approved revision/);

  await assert.rejects(checkPublishedWebRevision(revision, async (url) => {
    if (url.endsWith(stylesheetPath)) return stylesheet();
    return url.endsWith(entryPath) ? javascript('console.log("old");') : html(pageDocument(new URL(url).pathname));
  }), /does not match the entry integrity in the served page/);
});

test('the public probe rejects redirects, foreign entries and nonexecuting revision markers', async () => {
  await assert.rejects(checkPublishedWebRevision('main', assert.fail), /full Git SHA/);
  const redirect = () => Response.redirect('https://untrusted.example/');
  await assert.rejects(checkPublishedWebRevision(revision, async () => redirect()), /HTTP 200 HTML directly/);
  await assert.rejects(checkPublishedWebRevision(revision, async (url) => {
    if (url.endsWith(entryPath)) return redirect();
    if (url.endsWith(stylesheetPath)) return stylesheet();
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
