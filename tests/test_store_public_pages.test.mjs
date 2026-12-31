import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { copyPublicVerifier } from './publicIdentityFixture.mjs';
import { parseStoreSiteOptions } from '../scripts/check-client-export.mjs';
import { authActionPath } from '../scripts/auth-email-action.mjs';
import { actionResponse, withdrawalResponse } from './support/authActionFixture.mjs';
import { emailWithdrawalPagePath } from '../supabase/functions/_shared/emailOrigin.ts';
import project from '../scripts/production-supabase.json' with { type: 'json' };

const origin = 'https://mintea.example.com';
const officialOrigin = 'https://mintea-ai.app';
const legacyOrigin = 'https://mintea-seven.vercel.app';
const support = 'support@mintea.example.com';
const publisher = 'Mintea Publishing';
const settings = {
  EXPO_PUBLIC_MINTEA_SITE_URL: origin,
  EXPO_PUBLIC_MINTEA_PUBLISHER_NAME: publisher,
  EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL: support,
  EXPO_PUBLIC_SUPABASE_URL: 'https://' + project.projectRef + '.supabase.co',
  EXPO_PUBLIC_SUPABASE_ANON_KEY: 'sb_publishable_syntheticFixture',
};
const officialSettings = { ...settings, EXPO_PUBLIC_MINTEA_SITE_URL: officialOrigin };
// Each synthetic release has its own reviewed identity, outside the source tree.
async function verifierFor(record, webSignIn) {
  const directory = mkdtempSync(join(tmpdir(), 'mintea-delivery-'));
  test.after(() => rmSync(directory, { recursive: true, force: true }));
  const script = copyPublicVerifier(directory, record, webSignIn);
  return (await import(pathToFileURL(script).href)).checkPublishedStorePages;
}
const checkPublishedStorePages = await verifierFor(settings);
const checkOfficialSite = await verifierFor(officialSettings);
const legacySettings = {
  EXPO_PUBLIC_SUPABASE_URL: settings.EXPO_PUBLIC_SUPABASE_URL + '/',
  EXPO_PUBLIC_SUPABASE_ANON_KEY: settings.EXPO_PUBLIC_SUPABASE_ANON_KEY,
  EXPO_PUBLIC_MINTEA_WEB_ORIGIN: legacyOrigin,
};
const deletionReviewPath = '/security/delete-account';
const bankReturn = '/link/ios?oauth_state_id=mintea-static-check';
const attempt = '00000000-0000-4000-8000-000000000000';
const destinations = [
  '/auth/callback?flow=signup&attempt=mail.' + attempt,
  '/auth/callback?flow=oauth&attempt=' + attempt,
  '/reset-password?flow=recovery&attempt=mail.' + attempt,
  '/reset-password?flow=recovery&attempt=signed-in.' + attempt,
  '/auth/email-change',
];
const actionDestinations = [
  '/family/accept',
  '/sign-in',
  '/verify-mfa',
  '/link/oauth?oauth_state_id=mintea-static-check',
  '/settings?section=profile&task=household-plan',
];
const returns = destinations.flatMap((path) => [
  path,
  path + (path.includes('?') ? '&' : '?') + 'code=mintea-static-check',
  path + (path.includes('?') ? '&' : '?') + 'error=access_denied',
]).concat([
  '/?code=mintea-static-check',
  '/?error=access_denied',
  '/?error_code=otp_expired',
  '/?error_description=mintea-static-check',
  '/?access_token=mintea-static-check',
  '/?refresh_token=mintea-static-check',
  '/?provider_token=mintea-static-check',
  '/?provider_refresh_token=mintea-static-check',
  ...actionDestinations,
]);
const pageTitles = {
  '/': 'Mintea — Free budgeting and personal finance',
  '/help': 'Help · Mintea',
  '/privacy': 'Privacy policy · Mintea',
  '/terms': 'Connect terms · Mintea',
  '/delete-account': 'Delete your Mintea account · Mintea',
};
const information = Object.keys(pageTitles);
const routes = [...information, deletionReviewPath, ...returns.map((path) => path.split('?')[0])];
const entryScript = '/_expo/static/js/web/release.js';
const entryStyle = '/_expo/static/css/release.css';
const legacyScript = '/_expo/static/js/web/previous.js';
const legacyStyle = '/_expo/static/css/previous.css';

function markup(path, {
  canonical = origin + path,
  byline = publisher,
  email = support,
  mailbox = 'mailto:' + email,
  shell = false,
  deletionReviewLink = '<a href="/security/delete-account">Open the private review</a>',
  script = entryScript,
  style = entryStyle,
  extraHead = '',
} = {}) {
  const contact = `<a href="${mailbox}">${email}</a>`;
  const fallback = path === '/'
    ? `<main class="mintea-resource"><section id="about"><p data-mintea-publisher-contact>Mintea is operated by ${byline}.</p>${contact}</section></main>`
    : `<main class="mintea-resource" data-mintea-resource="${path.slice(1)}">
        <section data-mintea-publisher-contact><p>Published by ${byline}</p>${contact}</section>
        ${path === '/delete-account' ? deletionReviewLink : ''}</main>`;
  const content = !information.includes(path) ? '' : shell
    ? `<!-- <noscript>${fallback}</noscript> -->` : `<noscript>${fallback}</noscript>`;
  const title = pageTitles[path];
  const metadata = title ? `<title>${title}</title>
    <meta name="application-name" content="Mintea">
    <meta name="apple-mobile-web-app-title" content="Mintea">
    <meta property="og:site_name" content="Mintea">
    <meta property="og:title" content="${title}">
    <meta name="twitter:title" content="${title}">` : '';
  return `<html><head><link rel="canonical" href="${canonical}" />${metadata}
    <link rel="stylesheet" href="${style}" />${extraHead}</head>
    <body>${content}<div id="root"></div><script src="${script}"></script></body></html>`;
}

function html(content, headers = {}) {
  return new Response(content, { headers: {
    'content-type': 'text/html; charset=utf-8', 'cache-control': 'private, no-store',
    'referrer-policy': 'no-referrer', ...headers,
  } });
}

const scriptBody = (values = settings) => 'globalThis.mintea = ' + JSON.stringify({
  ...values, signIn: 'mintea-email-only-v1', mode: values.EXPO_PUBLIC_MINTEA_PUBLISHER_NAME ? 'mintea-publisher-site-v1' : 'mintea-personal-site-v1',
}) + ';';
function asset(path, values = settings) {
  return path.endsWith('.css')
    ? new Response('.flex-row { display: flex }', { headers: { 'content-type': 'text/css; charset=UTF-8' } })
    : new Response(scriptBody(values), { headers: { 'content-type': 'application/javascript' } });
}

function shellMarkup(script, style) {
  return `<html><head><link rel="stylesheet" href="${style}"></head>
    <body><div id="root"></div><script src="${script}"></script></body></html>`;
}

function officialResponse({ origin: site, pathname, search }) {
  if (site === officialOrigin && pathname === authActionPath && !search) return actionResponse();
  if (site === officialOrigin && pathname === emailWithdrawalPagePath && !search) return withdrawalResponse(support);
  if (site === legacyOrigin) {
    if (pathname === legacyStyle || pathname === legacyScript) return asset(pathname, legacySettings);
    return html(shellMarkup(legacyScript, legacyStyle));
  }
  if (pathname === entryScript || pathname === entryStyle) return asset(pathname, officialSettings);
  if (pathname === '/' && search) return html(shellMarkup(entryScript, entryStyle));
  const headers = pathname === '/' ? { 'cache-control': 'public, max-age=60', 'referrer-policy': '' } : {};
  return html(markup(pathname, { canonical: officialOrigin + pathname }), headers);
}

test('a separately reviewed Google web release requires that client on both sites', async () => {
  const verify = await verifierFor(officialSettings, 'email-and-google');
  const serve = (changedHost, replacement) => async (url) => {
    const parsed = new URL(url);
    if (![entryScript, legacyScript].includes(parsed.pathname)) return officialResponse(parsed);
    const values = parsed.origin === legacyOrigin ? legacySettings : officialSettings;
    const marker = parsed.origin === changedHost ? replacement : 'mintea-web-google-v1';
    return new Response(scriptBody(values).replace('mintea-email-only-v1', marker),
      { headers: { 'content-type': 'application/javascript' } });
  };
  await verify(officialSettings, serve());
  await assert.rejects(checkOfficialSite(officialSettings, serve()), /email-only sign-in/);
  for (const host of [officialOrigin, legacyOrigin]) {
    for (const replacement of ['', 'mintea-email-only-v1', 'mintea-web-google-v1","other":"mintea-email-only-v1']) {
      await assert.rejects(verify(officialSettings, serve(host, replacement)), /email-and-google sign-in/);
    }
  }
});

test('checks the public pages, deletion review shell and app assets on the configured HTTPS origin without authentication', async () => {
  const seen = [];
  const lazyScript = '/_expo/static/js/web/module.js';
  const lazyStyle = '/_expo/static/css/print.css';
  let deadline;
  await checkPublishedStorePages(settings, async (url, options) => {
    const { origin: site, pathname, search, hash } = new URL(url);
    const page = routes.includes(pathname);
    assert.equal(site, origin);
    assert.equal(hash, '');
    assert.equal(pathname + search, [...information, deletionReviewPath, ...returns, entryStyle, lazyScript, entryScript, lazyStyle][seen.length]);
    assert.equal(options.redirect, page ? 'error' : 'manual');
    assert.equal(options.cache, 'no-store');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.referrerPolicy, 'no-referrer');
    assert.equal(options.method ?? 'GET', 'GET');
    assert.deepEqual(options.headers, { Accept: page ? 'text/html' : pathname.endsWith('.css') ? 'text/css' : 'text/javascript, application/javascript' });
    assert.ok(options.signal instanceof AbortSignal);
    deadline ??= options.signal;
    assert.equal(options.signal, deadline);
    seen.push(pathname);
    if (!page) return asset(pathname);
    return html(markup(pathname, {
      script: pathname === '/help' ? '.' + entryScript : entryScript,
      extraHead: `<link href=${origin + lazyScript} rel="modulepreload">
        <link rel="preload" as="script" href="${entryScript}">
        <link rel="stylesheet" media="print" href="${lazyStyle}">
        <link rel="preload" as="style" href="${lazyStyle}">
        <script>const inline = '<script src="https://outside.example.com/ignored.js">';</script>
        <!-- <script src="https://outside.example.com/ignored.js"></script> -->
        <template><template></template><link rel="stylesheet" href="https://outside.example.com/ignored.css"></template>`,
    }));
  });
  assert.deepEqual(seen, [...routes, entryStyle, lazyScript, entryScript, lazyStyle]);
});

test('uses a configured personal publisher, approved alternate origin, and encoded mailbox', async () => {
  const personalOrigin = 'https://family.example.com';
  const personal = {
    ...settings, EXPO_PUBLIC_MINTEA_SITE_URL: personalOrigin + '/',
    EXPO_PUBLIC_MINTEA_WEB_ORIGIN: officialOrigin,
    EXPO_PUBLIC_MINTEA_PUBLISHER_NAME: "Ziyou & Family's Budget",
    EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL: 'support+mintea@family.example.com',
  };
  const checkPersonalSite = await verifierFor({ ...personal, EXPO_PUBLIC_MINTEA_SITE_URL: personalOrigin });
  await checkPersonalSite(personal, async (url) => {
    const { origin: site, pathname } = new URL(url);
    assert.equal(site, personalOrigin);
    if (!routes.includes(pathname)) return asset(pathname, personal);
    return html(markup(pathname, {
      canonical: personalOrigin + pathname,
      byline: 'Ziyou &amp; Family&#39;s Budget',
      email: 'support+mintea@family.example.com',
      mailbox: 'mailto:support%2Bmintea@family.example.com',
    }));
  });
});

test('checks official auth returns on both origins and keeps public pages and the optional bank return on the configured site', async () => {
  const seen = [];
  await checkOfficialSite({
    ...officialSettings,
    EXPO_PUBLIC_MINTEA_SITE_URL: officialOrigin + '/',
    MINTEA_PLAID_IOS_TEAM_ID: 'ABCD123456',
  }, async (url, options) => {
    const page = new URL(url);
    const asset = page.pathname.startsWith('/_expo/');
    assert.equal(page.hash, '');
    assert.equal(options.redirect, asset ? 'manual' : 'error');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.cache, 'no-store');
    assert.equal(options.referrerPolicy, 'no-referrer');
    assert.equal(options.method ?? 'GET', 'GET');
    seen.push(url);
    return officialResponse(page);
  }, { iosBankReturn: true });
  assert.deepEqual(seen.filter((url) => url.startsWith(officialOrigin)),
    [...information, deletionReviewPath, ...returns, bankReturn, entryStyle, entryScript, authActionPath, emailWithdrawalPagePath]
      .map((path) => officialOrigin + path));
  assert.deepEqual(seen.filter((url) => url.startsWith(legacyOrigin)),
    [...returns, legacyStyle, legacyScript].map((path) => legacyOrigin + path));
  assert.equal(seen.length, information.length + 2 * returns.length + 8);
});

test('store submission checks the published withdrawal page against its reviewed support address', async () => {
  await assert.rejects(checkOfficialSite(officialSettings, async url => {
    const target = new URL(url);
    return target.pathname === emailWithdrawalPagePath ? withdrawalResponse('old@example.test') : officialResponse(target);
  }), /protected email withdrawal/);
});

const revision = 'a'.repeat(40);
const previousRevision = 'b'.repeat(40);
const approvedSite = { ...officialSettings, MINTEA_PLAID_IOS_TEAM_ID: 'ABCD123456' };
const approvedWeb = { revision, iosBankReturn: true };
const scriptIntegrity = (source) => 'sha256-' + createHash('sha256').update(source).digest('base64');

test('store diagnostics accept one explicit revision and an optional bank return in either order', () => {
  assert.deepEqual(parseStoreSiteOptions([]), { revision: undefined, iosBankReturn: false });
  assert.deepEqual(parseStoreSiteOptions(['--ios-bank-return']), { revision: undefined, iosBankReturn: true });
  assert.deepEqual(parseStoreSiteOptions(['--revision', revision, '--ios-bank-return']), approvedWeb);
  assert.deepEqual(parseStoreSiteOptions(['--ios-bank-return', '--revision=' + revision]), approvedWeb);
  for (const args of [
    ['--revision', previousRevision, '--revision=' + revision], ['--ios-bank-return', '--ios-bank-return'],
    ['--revision'], ['--revision', '--ios-bank-return'], ['--vercel-env'], [revision], ['--'],
  ]) assert.throws(() => parseStoreSiteOptions(args), /Usage: .*store-site/);
});

async function approvedSiteResponse(url, changePage = (page) => page) {
  const request = new URL(url);
  const response = officialResponse(request);
  if (request.pathname.startsWith('/_expo/')) return response;
  const siteSettings = request.origin === legacyOrigin ? legacySettings : officialSettings;
  const integrity = scriptIntegrity(scriptBody(siteSettings));
  const stamp = `data-mintea-revision="${revision}" integrity="${integrity}"`;
  const page = (await response.text()).replace('<script src=', `<script ${stamp} src=`);
  return html(changePage(page), Object.fromEntries(response.headers));
}

test('checks the active bundle for the approved revision once per host', async () => {
  const assets = [];
  await checkOfficialSite(approvedSite, async (url) => {
    if (url.endsWith('.js')) assets.push(url);
    return approvedSiteResponse(url);
  }, approvedWeb);
  assert.deepEqual(assets, [officialOrigin + entryScript, legacyOrigin + legacyScript]);
});

test('rejects a stale or unstamped page even when it still points to the approved bundle', async () => {
  await assert.rejects(checkOfficialSite(approvedSite, assert.fail, { revision: '' }), /approved full Git SHA/);
  const staleScript = (page) => page.replace(revision, previousRevision);
  for (const [target, change, reason] of [
    [officialOrigin + '/help', staleScript, /\/help page.*approved revision/],
    [officialOrigin + deletionReviewPath, staleScript, /\/security\/delete-account page.*approved revision/],
    [legacyOrigin + returns[4], staleScript, /mintea-seven\.vercel\.app\/auth\/callback page.*approved revision/],
    [officialOrigin + bankReturn, staleScript, /\/link\/ios page.*approved revision/],
    [officialOrigin + '/privacy', (page) => page.replace(/ integrity="[^"]+"/, ''), /\/privacy page.*release entry integrity/],
  ]) {
    await assert.rejects(checkOfficialSite(approvedSite, (url) => {
      assert.ok(!url.includes('/_expo/'), 'Verify the page before fetching assets');
      return approvedSiteResponse(url, url === target ? change : undefined);
    }, approvedWeb), reason);
  }
});

test('rejects conflicting declarations and changed script bytes for an approved revision', async () => {
  const conflict = (page) => page.replace(/integrity="[^"]+"/,
    `integrity="${scriptIntegrity(scriptBody(officialSettings) + '\n')}"`);
  await assert.rejects(checkOfficialSite(approvedSite,
    (url) => approvedSiteResponse(url, url === officialOrigin + '/delete-account' ? conflict : undefined), approvedWeb),
  /\/delete-account page.*conflicting entry integrity/);
  await assert.rejects(checkOfficialSite(approvedSite, (url) => {
    if (url !== legacyOrigin + legacyScript) return approvedSiteResponse(url);
    return new Response(scriptBody(legacySettings) + '\n', { headers: { 'content-type': 'application/javascript' } });
  }, approvedWeb), /mintea-seven\.vercel\.app.*does not match the entry integrity/);
});

test('rejects unusable legacy return pages and assets with only the expected host and path in diagnostics', async () => {
  const legacyShell = shellMarkup(legacyScript, legacyStyle);
  for (const [path, invalid, reason] of [
    ['/?code=mintea-static-check', () => Response.redirect(officialOrigin + '/?code=sensitive-fixture'), /HTTP 200 HTML/],
    ['/?error=access_denied', () => Response.json({ error: 'sensitive-fixture' }), /HTTP 200 HTML/],
    ['/?error_code=otp_expired', () => html(legacyShell, { 'cache-control': 'public, max-age=60' }), /Cache-Control no-store/],
    ['/?error_description=mintea-static-check', () => html(legacyShell, { 'referrer-policy': 'origin' }), /Referrer-Policy no-referrer/],
    ['/?access_token=mintea-static-check', () => html(legacyShell, { 'referrer-policy': 'same-origin' }), /Referrer-Policy no-referrer/],
    ['/?refresh_token=mintea-static-check', () => html(legacyShell, { 'cache-control': 'private' }), /Cache-Control no-store/],
    [returns[0], () => html(legacyShell, { 'content-security-policy': "script-src 'none'; report-uri /sensitive-fixture" }), /Content-Security-Policy/],
    [returns[3], () => html(legacyShell.replace('id="root"', 'id="missing"')), /web app root/],
    [returns[6], () => html(legacyShell.replace('<script ', '<script nomodule ')), /web app script and stylesheet/],
    [returns[9], () => html(legacyShell.replace(legacyScript, officialOrigin + legacyScript)), /same-origin Expo asset/],
    [legacyScript, () => Response.redirect('https://elsewhere.example.com/sensitive-fixture'), /JavaScript reference 1 redirected/],
    [legacyStyle, () => html('<p>sensitive-fixture</p>'), /CSS reference 1 returned fallback HTML/],
  ]) {
    const expectedPage = path.startsWith('/_expo/') ? returns[0].split('?')[0] : path.split('?')[0];
    await assert.rejects(checkOfficialSite(officialSettings, async (url) =>
      url === legacyOrigin + path ? invalid() : officialResponse(new URL(url))),
    (error) => error.message.includes('mintea-seven.vercel.app' + expectedPage) && reason.test(error.message) &&
      !/\?|sensitive-fixture|mintea-ai\.app|elsewhere\.example\.com|previous\.js/.test(error.message));
  }
});

test('requires private headers on each action page on both Mintea origins', async () => {
  for (const site of [officialOrigin, legacyOrigin]) {
    for (const action of actionDestinations) {
      for (const headers of [{ 'cache-control': 'public, max-age=60' }, { 'referrer-policy': 'origin' }]) {
        await assert.rejects(checkOfficialSite(officialSettings, async (url) => {
          if (url === site + action) return html(shellMarkup(entryScript, entryStyle), headers);
          return officialResponse(new URL(url));
        }), (error) => error.message.includes(new URL(site + action).host + action.split('?')[0]) &&
          /must set Cache-Control no-store and Referrer-Policy no-referrer/.test(error.message) &&
          !/oauth_state_id|mintea-static-check/.test(error.message));
      }
    }
  }
});

test('requires the approved project and public key in each legacy return’s active entry scripts', async () => {
  await assert.rejects(checkOfficialSite(officialSettings, async url => url === legacyOrigin + legacyScript
    ? new Response(scriptBody(legacySettings).replace('mintea-email-only-v1', 'mintea-web-google-v1'),
      { headers: { 'content-type': 'application/javascript' } })
    : officialResponse(new URL(url))), /email-only sign-in/);
  const wrongProject = 'https://different-project.example.com';
  const wrongKey = 'sb_publishable_differentFixture';
  for (const values of [
    {},
    { ...legacySettings, EXPO_PUBLIC_SUPABASE_URL: wrongProject },
    { ...legacySettings, EXPO_PUBLIC_SUPABASE_ANON_KEY: wrongKey },
  ]) {
    await assert.rejects(checkOfficialSite(officialSettings, async (url) =>
      url === legacyOrigin + legacyScript ? asset(legacyScript, values) : officialResponse(new URL(url))),
    { message: 'The published mintea-seven.vercel.app/auth/callback page does not load the expected public Supabase configuration.' });
  }

  const returnPath = '/auth/email-change?code=mintea-static-check';
  const demoScript = '/_expo/static/js/web/demo.js';
  await assert.rejects(checkOfficialSite(officialSettings, async (url) => {
    if (url === legacyOrigin + returnPath) {
      // The correct entry is executed on the other return pages and preloaded here.
      return html(shellMarkup(demoScript, legacyStyle)
        .replace('</head>', '<link rel="preload" as="script" href="' + legacyScript + '"></head>'));
    }
    return url === legacyOrigin + demoScript ? asset(demoScript, {}) : officialResponse(new URL(url));
  }), { message: 'The published mintea-seven.vercel.app/auth/email-change page does not load the expected public Supabase configuration.' });
});

test('checks the iOS bank browser return only on request, even when the team is configured', async () => {
  const env = { ...settings, MINTEA_PLAID_IOS_TEAM_ID: 'ABCD123456' };
  const bankReturns = [];
  const request = async (url, options) => {
    const { origin: site, pathname, search } = new URL(url);
    assert.equal(site, origin);
    if (pathname === '/link/ios') {
      assert.equal(options.redirect, 'error');
      assert.equal(options.credentials, 'omit');
      assert.equal(options.cache, 'no-store');
      assert.equal(options.referrerPolicy, 'no-referrer');
      assert.deepEqual(options.headers, { Accept: 'text/html' });
      bankReturns.push(pathname + search);
      return html(markup(pathname));
    }
    return routes.includes(pathname) ? html(markup(pathname)) : asset(pathname);
  };
  await checkPublishedStorePages(env, request);
  assert.deepEqual(bankReturns, []);
  await checkPublishedStorePages(env, request, { iosBankReturn: true });
  assert.deepEqual(bankReturns, ['/link/ios?oauth_state_id=mintea-static-check']);
  await assert.rejects(checkPublishedStorePages(settings, async () => assert.fail('Unexpected request'), { iosBankReturn: true }),
    /Set the approved iOS Plaid team/);
});

test('rejects a broken or unprotected iOS bank browser return', async () => {
  const env = { ...settings, MINTEA_PLAID_IOS_TEAM_ID: 'ABCD123456' };
  const path = '/link/ios';
  for (const [response, reason] of [
    [() => new Response('sensitive-fixture', { status: 404 }), /HTTP 200 HTML/],
    [() => Response.redirect(origin + '/?oauth_state_id=sensitive-fixture'), /HTTP 200 HTML/],
    [() => html(markup(path), { 'cache-control': 'public, max-age=300' }), /Cache-Control no-store/],
    [() => html(markup(path), { 'referrer-policy': 'origin' }), /Referrer-Policy no-referrer/],
    [() => html(markup(path, { script: '/_expo/static/js/web/older.js' })), /same web client/],
    [() => html(markup(path).replace('id="root"', 'id="missing"')), /web app root/],
  ]) {
    await assert.rejects(checkPublishedStorePages(env, async (url) => {
      const { pathname } = new URL(url);
      return pathname === path ? response() : html(markup(pathname));
    }, { iosBankReturn: true }), (error) => error.message.includes(path) && reason.test(error.message) &&
      !/oauth_state_id|static-check|sensitive-fixture|older\.js/.test(error.message));
  }
});

test('rejects unsafe or malformed app references before requesting any app asset', async () => {
  for (const [extraHead, reason] of [
    [`<script src="https://external.example.com${entryScript}"></script>`, /JavaScript reference.*same-origin Expo asset/],
    [`<script src="https://secret-user:private-value@mintea.example.com${entryScript}"></script>`, /JavaScript reference.*same-origin Expo asset/],
    [`<script src="//mintea.example.com${entryScript}"></script>`, /JavaScript reference.*same-origin Expo asset/],
    [`<script src="https://[invalid-host${entryScript}"></script>`, /JavaScript reference.*same-origin Expo asset/],
    [`<script src="${entryScript}?private=private-value"></script>`, /JavaScript reference.*same-origin Expo asset/],
    [`<script src="${entryScript}#private-value"></script>`, /JavaScript reference.*same-origin Expo asset/],
    [`<script src="/_expo/static/js/web/private-value/../release.js"></script>`, /JavaScript reference.*same-origin Expo asset/],
    [`<script src="/_expo/static/js/web/%2E/release.js"></script>`, /JavaScript reference.*same-origin Expo asset/],
    ['<link rel="stylesheet">', /CSS reference.*same-origin Expo asset/],
    [`<link rel="stylesheet" href="${entryScript}">`, /CSS reference.*same-origin Expo asset/],
    ['<base href="https://external.example.com/private-value">', /changes the base URL/],
  ]) {
    const seen = [];
    await assert.rejects(checkPublishedStorePages(settings, async (url) => {
      const { pathname } = new URL(url);
      seen.push(pathname);
      return html(markup(pathname, { extraHead: pathname === '/help' ? extraHead : '' }));
    }), (error) => /published \/help/.test(error.message) && reason.test(error.message) &&
      !/external\.example\.com|private-value|secret-user|invalid-host/.test(error.message));
    assert.deepEqual(seen, routes);
  }
});

test('a whitespace-only media list still applies the published stylesheet to every screen', async () => {
  await checkPublishedStorePages(settings, async (url) => {
    const path = new URL(url).pathname;
    if (!routes.includes(path)) return asset(path);
    const page = markup(path);
    return html(path === '/help' ? page.replace('rel="stylesheet"', 'rel="stylesheet" media=" \t\n"') : page);
  });
});

test('a preload or non-executing reference cannot stand in for an active script or stylesheet', async () => {
  for (const [from, to] of [
    ['<script src=', '<script type="application/json" src='],
    ['<script src=', '<script nomodule src='],

    ['<script src=', '<script language="python" src='],

    ['<script src=', '<script type="text/plain" language="javascript" src='],
    ['rel="stylesheet"', 'rel="preload" as="style"'],
    ['rel="stylesheet"', 'rel="stylesheet" type="text/plain"'],
    ['rel="stylesheet"', 'rel="stylesheet" media="print"'],
    ['rel="stylesheet"', 'rel="stylesheet" disabled'],

    ['rel="stylesheet"', 'rel="alternate stylesheet" title="Optional stylesheet"'],
  ]) {
    await assert.rejects(checkPublishedStorePages(settings, async (url) => {
      const { pathname } = new URL(url);
      assert.ok(routes.includes(pathname));
      const page = markup(pathname, {
        extraHead: '<script type="module" src="/_expo/static/js/web/runtime.js"></script>' +
          '<link rel="stylesheet" href="/_expo/static/css/runtime.css">',
      });
      return html(pathname === '/privacy' ? page.replace(from, to) : page);
    }), /privacy page does not load the same web client/);
  }
});

test('reports missing assets, fallback HTML, content type mismatches and redirects without exposing response details', async () => {
  for (const [path, invalid, reason] of [
    [entryScript, () => new Response('private-value', { status: 404 }), /JavaScript reference 1 returned HTTP 404/],
    [entryStyle, () => new Response('private-value', { status: 404 }), /CSS reference 1 returned HTTP 404/],
    [entryStyle, () => html('<html>private-value</html>'), /CSS reference 1 returned fallback HTML/],
    [entryScript, () => new Response('\ufeff<!-- private-value --><!DOCTYPE html><html>…</html>', {
      headers: { 'content-type': 'text/javascript' },
    }), /JavaScript reference 1 returned fallback HTML/],
    [entryStyle, () => new Response('<h1>private-value</h1>', { headers: { 'content-type': 'text/css' } }), /CSS reference 1 returned fallback HTML/],
    [entryStyle, () => new Response('private-value', { headers: { 'content-type': 'application/private-value' } }), /CSS reference 1.*content type/],
    [entryScript, () => Response.redirect(origin + '/help?private=private-value'), /JavaScript reference 1 redirected/],
    [entryStyle, () => Response.redirect('https://external.example.com/private-value'), /CSS reference 1 redirected/],
    [entryStyle, () => { throw new Error('private-value'); }, /CSS reference 1 could not be reached/],
  ]) {
    const seen = [];
    await assert.rejects(checkPublishedStorePages(settings, async (url, options) => {
      const { pathname } = new URL(url);
      seen.push(pathname);
      if (routes.includes(pathname)) return html(markup(pathname));
      assert.equal(options.redirect, 'manual');
      return pathname === path ? invalid() : asset(pathname);
    }), (error) => reason.test(error.message) && !/private-value|external\.example\.com/.test(error.message));
    assert.deepEqual(seen, [...routes, entryStyle, entryScript]);
  }
});

test('caps the distinct assets to probe and reads only the start of a preload', async () => {
  const extraHead = Array.from({ length: 25 }, (_, index) => `<link rel="modulepreload" href="/_expo/static/js/web/chunk-${index}.js">`).join('');
  const seen = [];
  await assert.rejects(checkPublishedStorePages(settings, async (url) => {
    const { pathname } = new URL(url);
    seen.push(pathname);
    return html(markup(pathname, { extraHead }));
  }), /too many distinct app assets/);
  assert.deepEqual(seen, routes);

  let cancelled = false;
  const script = new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode('const asset = ' + '1'.repeat(2048))); },
    cancel() { cancelled = true; },
  });
  await checkPublishedStorePages(settings, async (url) => {
    const { pathname } = new URL(url);
    const preload = '/_expo/static/js/web/preload.js';
    if (routes.includes(pathname)) return html(markup(pathname, { extraHead: '<link rel="modulepreload" href="' + preload + '">' }));
    return pathname === preload ? new Response(script, { headers: { 'content-type': 'text/javascript' } }) : asset(pathname);
  });
  assert.ok(cancelled);
});

test('each sign-in and recovery return needs private headers and the same working shell', async () => {
  for (const path of returns) {
    for (const [response, reason] of [
      [() => new Response('sensitive-fixture', { status: 404 }), /HTTP 200 HTML/],
      [() => Response.redirect('https://redirect.example.com/sensitive-fixture'), /HTTP 200 HTML/],
      [() => html(markup(path), { 'cache-control': 'private, no-cache' }), /no-store/],
      [() => html(markup(path), { 'cache-control': 'no-store-extra' }), /no-store/],
      [() => html(markup(path), { 'cache-control': 'public, private="a, no-store, b"' }), /no-store/],
      [() => html(markup(path), { 'referrer-policy': 'no-referrer-when-downgrade' }), /no-referrer/],
      [() => html(markup(path, { script: '/_expo/static/js/web/older.js' })), /same web client/],
      [() => html(markup(path).replace('id="root"', 'id="missing"')), /web app root/],
    ]) {
      await assert.rejects(checkPublishedStorePages(settings, async (url) => {
        const { pathname, search } = new URL(url);
        if (pathname + search === path) return response();
        return routes.includes(pathname) ? html(markup(pathname)) : asset(pathname);
      }), (error) => error.message.includes(path.split('?')[0]) && reason.test(error.message) &&
        !/sensitive-fixture|redirect\.example\.com|attempt=|00000000|older\.js|code=|error=|mintea-static-check/.test(error.message));
    }
  }
});

test('explicit resource blocks fail without leaking policy values or return parameters', async () => {
  const probe = (policy) => checkPublishedStorePages(settings, async (url) => {
    const { pathname, searchParams } = new URL(url);
    if (!routes.includes(pathname)) return asset(pathname);
    return html(markup(pathname), searchParams.has('code') ? { 'content-security-policy': policy } : {});
  });
  for (const policy of [
    "script-src 'none'", "default-src 'none'; script-src 'self'", "default-src 'self'; STYLE-src-elem 'none'",
    "style-src 'self'; script-src", "default-src 'self', sandbox allow-forms",
    "script-src-elem 'none'; script-src 'self'; report-uri /sensitive-fixture",
  ]) {
    await assert.rejects(probe(policy), (error) => /Content-Security-Policy/.test(error.message) &&
      !/sensitive-fixture|attempt=|code=|mintea-static-check/.test(error.message));
  }
  await probe("default-src 'none'; style-src 'self'; script-src-elem 'self'; sandbox allow-scripts");
  await probe("script-src 'self'; script-src 'none'");
});

test('missing or mismatched public backend settings fail before a site request', async () => {
  for (const override of [
    { EXPO_PUBLIC_SUPABASE_URL: 'https://another.example.com' },
    { EXPO_PUBLIC_SUPABASE_ANON_KEY: '' },
    { EXPO_PUBLIC_SUPABASE_ANON_KEY: 'invalidFixture' },
  ]) {
    let contacts = 0;
    await assert.rejects(checkPublishedStorePages({ ...settings, ...override }, async () => { contacts++; }),
      (error) => !/another\.example\.com|invalidFixture|syntheticFixture/.test(error.message));
    assert.equal(contacts, 0);
  }
});

test('the active entry must carry the correct project, public key, website and contact', async () => {
  const preload = '/_expo/static/js/web/unused.js';
  const verify = (source) => checkPublishedStorePages(settings, async (url) => {
    const { pathname } = new URL(url);
    if (routes.includes(pathname)) return html(markup(pathname, {
      extraHead: '<link rel="modulepreload" href="' + preload + '">' +
        '<link rel="preload" as="script" href="' + entryScript + '">',
    }));
    // The unexecuted preload has a complete configuration in every case.
    if (pathname !== entryScript) return asset(pathname);
    return new Response(source, { headers: { 'content-type': 'text/javascript' } });
  });
  for (const [source, reason] of [
    ['globalThis.mintea = {};', /public Supabase/],
    [scriptBody().replace('mintea-publisher-site-v1', ''), /personal or publisher site/],
    [scriptBody().replace('mintea-email-only-v1', ''), /email-only sign-in/],
    [scriptBody().replace('mintea-email-only-v1', 'mintea-web-google-v1'), /email-only sign-in/],
    [scriptBody() + '"mintea-web-google-v1"', /email-only sign-in/],
    [scriptBody().replace('mintea-publisher-site-v1', 'mintea-personal-site-v1'), /personal or publisher site/],
    [scriptBody() + '"mintea-personal-site-v1"', /personal or publisher site/],
    [scriptBody({ ...settings, EXPO_PUBLIC_SUPABASE_URL: settings.EXPO_PUBLIC_SUPABASE_URL + '.example.org' }), /public Supabase/],
    [scriptBody({ ...settings, EXPO_PUBLIC_SUPABASE_ANON_KEY: settings.EXPO_PUBLIC_SUPABASE_ANON_KEY + 'invalid' }), /public Supabase/],
    [scriptBody({ ...settings, EXPO_PUBLIC_MINTEA_SITE_URL: undefined }), /site, publisher/],
    [scriptBody({ ...settings, EXPO_PUBLIC_MINTEA_PUBLISHER_NAME: 'stale publisher' }), /site, publisher/],
    [scriptBody({ ...settings, EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL: 'support@wrong.example.com' }), /site, publisher/],
  ]) {
    await assert.rejects(verify(source), (error) => reason.test(error.message) &&
      !/syntheticFixture|wrong\.example\.com|example\.org|stale publisher/.test(error.message));
  }
  const complete = 'let initialized = true;\n'.repeat(100) + scriptBody({
    ...settings, EXPO_PUBLIC_SUPABASE_URL: settings.EXPO_PUBLIC_SUPABASE_URL + '/',
  });
  await verify(new ReadableStream({
    start(controller) {
      const bytes = new TextEncoder().encode(complete);
      const middle = complete.indexOf('syntheticFixture') + 3;
      controller.enqueue(bytes.slice(0, middle));
      controller.enqueue(bytes.slice(middle));
      controller.close();
    },
  }));
});

test('aborts an oversized executed bundle even when the server omits its length', async () => {
  let cancelled = false;
  const script = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(scriptBody()));
      controller.enqueue(new Uint8Array(24 * 1024 * 1024));
    },
    cancel() { cancelled = true; },
  });
  await assert.rejects(checkPublishedStorePages(settings, async (url) => {
    const { pathname } = new URL(url);
    if (routes.includes(pathname)) return html(markup(pathname));
    return pathname === entryScript ? new Response(script, { headers: { 'content-type': 'text/javascript' } }) : asset(pathname);
  }), /JavaScript reference.*could not be read/);
  assert.ok(cancelled);
});

test('an unreviewed site, publisher or address stops the release before any request', async () => {
  for (const overrides of [
    { EXPO_PUBLIC_MINTEA_SITE_URL: 'https://unreviewed.example.com' },
    { EXPO_PUBLIC_MINTEA_SITE_URL: officialOrigin.toUpperCase() },
    { EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL: 'unreviewed@example.com' },
    { EXPO_PUBLIC_MINTEA_PUBLISHER_NAME: 'Unreviewed publisher' },
  ]) {
    let requests = 0;
    await assert.rejects(checkOfficialSite({ ...officialSettings, ...overrides }, async () => { requests++; }),
      (error) => /approved Mintea release identity/.test(error.message) && !/unreviewed/i.test(error.message));
    assert.equal(requests, 0);
  }
});

test('rejects a missing contact and an unusable website before requests', async () => {
  for (const overrides of [
    { EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL: '' },
    { EXPO_PUBLIC_MINTEA_SITE_URL: 'https://mintea-seven.vercel.app' },
    { EXPO_PUBLIC_MINTEA_SITE_URL: 'https://mintea.example.com/?private=hidden' },
  ]) {
    let requests = 0;
    await assert.rejects(checkPublishedStorePages({ ...settings, ...overrides }, async () => { requests++; }),
      (error) => /EXPO_PUBLIC_MINTEA_/.test(error.message) && !/hidden|syntheticFixture/.test(error.message));
    assert.equal(requests, 0);
  }
});

test('rejects stale shells, incorrect publisher contact, canonical URLs, and stale linked files', async () => {
  for (const [path, override, reason] of [
    ['/help', { shell: true }, /\/help.*no-JavaScript/],
    ['/help', { byline: 'unexpected-private-publisher' }, /\/help.*publisher/],
    ['/privacy', { mailbox: 'mailto:unexpected-private-address@mintea.example.com' }, /\/privacy.*support email/],
    ['/privacy', { canonical: 'https://unexpected-private-origin.example.com/privacy' }, /\/privacy.*canonical/],
    ['/delete-account', { canonical: origin + '/help' }, /\/delete-account.*canonical/],
    ['/delete-account', { deletionReviewLink: '<a href="/download">Get the app</a>' }, /\/delete-account.*browser deletion review/],
    ['/help', { script: '/_expo/static/js/web/stale.js' }, /\/help.*same web client/],
  ]) {
    await assert.rejects(checkPublishedStorePages(settings, async (url) => {
      const { pathname } = new URL(url);
      return html(markup(pathname, pathname === path ? override : {}));
    }), (error) => reason.test(error.message) && !/unexpected-private|syntheticFixture|stale\.js/.test(error.message),
    `reject ${path} with ${Object.keys(override).join(', ')}`);
  }
});

test('rejects missing, conflicting, duplicated, or stale public titles and app names', async () => {
  const cases = [
    ['/', /<title>[^<]*<\/title>/, 'tab title', '<title>unexpected-private-title</title>'],
    ['/help', /<meta property="og:title"[^>]*>/, 'og:title', '<meta property="og:title" content="Privacy policy · Mintea">'],
    ['/privacy', /<meta name="twitter:title"[^>]*>/, 'twitter:title', '<meta name="twitter:title" content="unexpected-private-title">'],
    ['/delete-account', /<meta property="og:site_name"[^>]*>/, 'og:site_name', '<meta property="og:site_name" content="Mintea Publishing">'],
    ['/', /<meta name="application-name"[^>]*>/, 'application-name', '<meta name="application-name" content="unexpected-private-title">'],
    ['/help', /<meta name="apple-mobile-web-app-title"[^>]*>/, 'apple-mobile-web-app-title',
      '<meta name="apple-mobile-web-app-title" content="unexpected-private-title">'],
  ];
  for (const [path, search, field, stale] of cases) {
    const original = markup(path);
    for (const replacement of ['', '$&$&', stale, '<template>$&</template>']) {
      await assert.rejects(checkPublishedStorePages(settings, async (url) => {
        const pathname = new URL(url).pathname;
        return html(pathname === path ? original.replace(search, replacement) : markup(pathname));
      }), (error) => error.message.startsWith(`The ${path} page`) && error.message.includes(field) &&
        !error.message.includes('unexpected-private-title'));
    }
  }
  await assert.rejects(checkPublishedStorePages(settings, async (url) => {
    const pathname = new URL(url).pathname;
    const page = markup(pathname);
    return html(pathname === '/help' ? page.replace('</head>', '<meta name="og:title" content="Old title"></head>') : page);
  }), /\/help.*og:title/);
});

test('rejects a deletion review URL that does not serve the signed-out Mintea client', async () => {
  for (const [response, reason] of [
    [() => new Response('unavailable', { status: 404 }), /must return HTTP 200 HTML/],
    [() => new Response('sign-in required', { status: 401 }), /must return HTTP 200 HTML/],
    [() => Response.redirect(origin + '/sign-in'), /must return HTTP 200 HTML/],
    [() => Response.redirect('https://outside.example.com/private-route'), /must return HTTP 200 HTML/],
    [() => Response.json({ error: 'unavailable' }), /must return HTTP 200 HTML/],
    [() => html('<div id="root"></div>'), /does not load the same web client/],
    [() => html(markup(deletionReviewPath, { script: '/_expo/static/js/web/stale.js' })), /does not load the same web client/],
    [() => html(markup(deletionReviewPath).replace('<div id="root"></div>', '<template><div id="root"></div></template>')), /app root/],
  ]) {
    await assert.rejects(checkPublishedStorePages(settings, async (url) => {
      const { pathname } = new URL(url);
      if (pathname === deletionReviewPath) return response();
      return routes.includes(pathname) ? html(markup(pathname)) : asset(pathname);
    }), (error) => error.message.includes(deletionReviewPath) && reason.test(error.message) &&
      !/outside\.example\.com|private-route|stale\.js/.test(error.message));
  }
});

test('the public pages and deletion review have one reachable Expo mount point with scripts enabled', async () => {
  const verify = (target, root) => checkPublishedStorePages(settings, async (url) => {
    const path = new URL(url).pathname;
    if (!routes.includes(path)) return asset(path);
    const page = markup(path);
    return html(path === target ? page.replace('<div id="root"></div>', root) : page);
  });
  for (const path of routes) {
    const mount = '<div id="root"></div>';
    for (const invalid of [
      '', '<div hidden id="root"></div>' + mount,
      '<svg id="root"></svg>' + mount,
      '<span id="root"></span>' + mount,
      '<template id="root"></template>' + mount,
      '<div hidden>' + mount + '</div>',
      '<svg><foreignObject>' + mount + '</foreignObject></svg>',
      '<div style="min-height:100vh;display:none" id="root"></div>',
      '<details>' + mount + '</details>',
      '<div inert>' + mount + '</div>',
      '<object data="/logo.svg">' + mount + '</object>',
      '<datalist>' + mount + '</datalist>',
      '<canvas>' + mount + '</canvas>',
      '<progress>' + mount + '</progress>',
      '<meter>' + mount + '</meter>',
    ]) {
      await assert.rejects(verify(path, invalid), (error) => error.message.includes(path) && /web app root/.test(error.message));
    }
    await verify(path, '<template>' + mount + '</template><noscript>' + mount + '</noscript>' + mount);
    await verify(path, '<div id="root" style="min-height: 100vh;"></div>');
  }
});

test('inert markup and quoted strings cannot supply canonical metadata, public contact or a deletion review', async () => {
  const cases = [
    [/<link rel="canonical"[^>]*>/, /canonical/],
    [/<noscript>[\s\S]*?<\/noscript>/, /no-JavaScript/],
    [/<section data-mintea-publisher-contact>[\s\S]*?<\/section>/, /no-JavaScript/],
    [/<p>Published by [^<]*<\/p>/, /no-JavaScript/],
    [/<a href="mailto:[^<]*<\/a>/, /no-JavaScript/],
    [/<a href="\/security\/delete-account">[^<]*<\/a>/, /browser deletion review/],
  ];
  for (const [target, reason] of cases) {
    for (const wrapper of [
      '<template><template></template>$&</template>',
      '<script>const example = `$&`;</script>',
      '<style>/* $& */</style>',
      '<textarea>$&</textarea>',
      '<!-- $& -->',
      '<div data-example=\'$&\'></div>',
      '<div hidden>$&</div>',
      '<div style="display: none">$&</div>',
      '<div style="visibility: hidden !important">$&</div>',
      '<div popover>$&</div>',
      '<dialog>$&</dialog>',
      '<details>$&</details>',
      '<audio>$&</audio>',
      '<video>$&</video>',
      '<object data="/logo.svg">$&</object>',
      '<datalist>$&</datalist>',
      '<progress>$&</progress>',
      '<meter>$&</meter>',
      '<svg style="display:none"><foreignObject>$&</foreignObject></svg>',
      '<svg visibility="hidden"><foreignObject>$&</foreignObject></svg>',
    ]) {
      await assert.rejects(checkPublishedStorePages(settings, async (url) => {
        const { pathname } = new URL(url);
        assert.ok(routes.includes(pathname));
        const body = markup(pathname);
        return html(pathname === '/delete-account' ? body.replace(target, wrapper) : body);
      }), (error) => error.message.includes('/delete-account') && reason.test(error.message),
      'ignore ' + target + ' inside ' + wrapper);
    }
  }
});

test('canvas fallback may contain public instructions when scripting is disabled', async () => {
  await checkPublishedStorePages(settings, async (url) => {
    const { pathname } = new URL(url);
    if (!routes.includes(pathname)) return asset(pathname);
    return html(markup(pathname).replace(/<noscript>[\s\S]*?<\/noscript>/, '<canvas>$&</canvas>'));
  });
});

test('inert copies before the real metadata and fallback do not interfere with a valid page', async () => {
  await checkPublishedStorePages(settings, async (url) => {
    const { pathname } = new URL(url);
    if (!routes.includes(pathname)) return asset(pathname);
    const page = markup(pathname, { extraHead: '<template><link rel="canonical" href="https://example.com" />' +
      '<title>Ignored title</title><meta property="og:title" content="Ignored title"></template>' });
    return html(page.replace('<body>', '<body><noscript><style>body { height: auto }</style></noscript>' +
      '<script>const example = \'<noscript><main class="mintea-resource"></main></noscript>\';</script>'));
  });
});

test('a stylesheet relation is a token regardless of casing, surrounding whitespace or other tokens', async () => {
  for (const rel of [' stylesheet ', '\nStyleSheet\t', 'preload\tstylesheet', 'stylesheet stylesheet']) {
    await checkPublishedStorePages(settings, async (url) => {
      const { pathname } = new URL(url);
      if (!routes.includes(pathname)) return asset(pathname);
      const page = markup(pathname);
      return html(pathname === '/privacy' ? page.replace('rel="stylesheet"', 'rel="' + rel + '"') : page);
    });
  }
});

test('foreign script and stylesheet references cannot replace active HTML entries', async () => {
  for (const namespace of ['svg', 'math']) {
    for (const target of [/<script src="[^"]+"><\/script>/, /<link rel="stylesheet"[^>]+>/]) {
      await assert.rejects(checkPublishedStorePages(settings, async (url) => {
        const { pathname } = new URL(url);
        assert.ok(routes.includes(pathname));
        const original = markup(pathname);
        const entry = original.match(target)[0];
        const foreign = '<' + namespace + '>' + entry + '</' + namespace + '>';
        return html(original.replace(entry, '').replace('</body>', foreign + '</body>'));
      }), /does not load the same web client/);
    }
  }
});

test('recognizes HTML JavaScript types on entry elements and asset responses', async () => {
  const types = [
    'application/ecmascript', 'application/javascript', 'application/x-ecmascript', 'application/x-javascript',
    'text/ecmascript', 'text/javascript', 'text/javascript1.0', 'text/javascript1.1', 'text/javascript1.2',
    'text/javascript1.3', 'text/javascript1.4', 'text/javascript1.5', 'text/jscript', 'text/livescript',
    'text/x-ecmascript', 'text/x-javascript',
  ];
  for (const type of types) {
    await checkPublishedStorePages(settings, async (url) => {
      const { pathname } = new URL(url);
      if (pathname === entryScript) {
        return new Response(scriptBody(), { headers: { 'content-type': type + '; charset=utf-8' } });
      }
      if (!routes.includes(pathname)) return asset(pathname);
      const page = markup(pathname);
      return html(pathname === '/help' ? page.replace('<script src=', '<script type="' + type.toUpperCase() + '" src=') : page);
    });
  }
});

test('legacy script language is used only when the entry omits type', async () => {
  for (const attrs of ['language="JAVASCRIPT"', 'language="javascript1.5"', 'language=""', 'type="" language="python"', 'type="module" language="python"']) {
    await checkPublishedStorePages(settings, async (url) => {
      const { pathname } = new URL(url);
      if (!routes.includes(pathname)) return asset(pathname);
      const page = markup(pathname);
      return html(pathname === '/help' ? page.replace('<script src=', '<script ' + attrs + ' src=') : page);
    });
  }
});

test('rejects redirects, non-HTML responses, and request failures without echoing private details', async () => {
  for (const invalid of [
    () => Response.redirect(origin + '/privacy?private=unexpected-private-data'),
    () => Response.redirect('https://external.example.com/?private=unexpected-private-data'),
    () => Response.json({ details: 'unexpected-private-data' }),
    () => { throw new Error('unexpected-private-data'); },
  ]) {
    await assert.rejects(checkPublishedStorePages(settings, async (url) => {
      const { pathname } = new URL(url);
      return pathname === '/help' ? invalid() : html(markup(pathname));
    }), (error) => /published \/help page must return HTTP 200 HTML directly/.test(error.message) &&
      !/unexpected-private-data|external\.example\.com|syntheticFixture/.test(error.message));
  }
});
