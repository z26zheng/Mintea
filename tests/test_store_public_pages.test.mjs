import assert from 'node:assert/strict';
import test from 'node:test';
import { checkPublishedStorePages } from '../scripts/check-client-export.mjs';

const origin = 'https://mintea.example.com';
const support = 'support@mintea.example.com';
const publisher = 'Mintea Publishing';
const settings = {
  EXPO_PUBLIC_MINTEA_SITE_URL: origin,
  EXPO_PUBLIC_MINTEA_PUBLISHER_NAME: publisher,
  EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL: support,
  EXPO_PUBLIC_SUPABASE_ANON_KEY: 'private-fixture-value',
};
const routes = ['/', '/help', '/privacy', '/delete-account'];

function markup(path, {
  canonical = origin + path,
  byline = publisher,
  email = support,
  mailbox = 'mailto:' + email,
  shell = false,
  deletionReviewLink = '<a href="/security/delete-account">Open the private review</a>',
  script = '/_expo/static/js/web/release.js',
} = {}) {
  const contact = `<a href="${mailbox}">${email}</a>`;
  const fallback = path === '/'
    ? `<main class="mintea-resource"><section id="about"><p data-mintea-publisher-contact>Mintea is operated by ${byline}.</p>${contact}</section></main>`
    : `<main class="mintea-resource" data-mintea-resource="${path.slice(1)}">
        <section data-mintea-publisher-contact><p>Published by ${byline}</p>${contact}</section>
        ${path === '/delete-account' ? deletionReviewLink : ''}</main>`;
  const content = shell ? `<!-- <noscript>${fallback}</noscript> -->` : `<noscript>${fallback}</noscript>`;
  return `<html><head><link rel="canonical" href="${canonical}" />
    <link rel="stylesheet" href="/_expo/static/css/release.css" /></head>
    <body>${content}<div id="root"></div><script src="${script}"></script></body></html>`;
}

function html(content) {
  return new Response(content, { headers: { 'content-type': 'text/html; charset=utf-8' } });
}

test('checks all four public pages on the configured HTTPS origin with no authentication', async () => {
  const seen = [];
  await checkPublishedStorePages(settings, async (url, options) => {
    const { origin: site, pathname, search, hash } = new URL(url);
    assert.equal(site, origin);
    assert.equal(search + hash, '');
    assert.equal(options.redirect, 'error');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.referrerPolicy, 'no-referrer');
    assert.deepEqual(options.headers, { Accept: 'text/html' });
    assert.ok(options.signal instanceof AbortSignal);
    seen.push(pathname);
    return html(markup(pathname));
  });
  assert.deepEqual(seen, routes);
});

test('uses a configured personal publisher, approved alternate origin, and encoded mailbox', async () => {
  const personalOrigin = 'https://family.example.com';
  await checkPublishedStorePages({
    EXPO_PUBLIC_MINTEA_SITE_URL: personalOrigin + '/',
    EXPO_PUBLIC_MINTEA_PUBLISHER_NAME: "Ziyou & Family's Budget",
    EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL: 'support+mintea@family.example.com',
  }, async (url) => {
    const { origin: site, pathname } = new URL(url);
    assert.equal(site, personalOrigin);
    return html(markup(pathname, {
      canonical: personalOrigin + pathname,
      byline: 'Ziyou &amp; Family&#39;s Budget',
      email: 'support+mintea@family.example.com',
      mailbox: 'mailto:support%2Bmintea@family.example.com',
    }));
  });
});

test('rejects a missing contact and an unusable website before requests', async () => {
  for (const overrides of [
    { EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL: '' },
    { EXPO_PUBLIC_MINTEA_SITE_URL: 'https://mintea-seven.vercel.app' },
    { EXPO_PUBLIC_MINTEA_SITE_URL: 'https://mintea.example.com/?private=hidden' },
  ]) {
    let requests = 0;
    await assert.rejects(checkPublishedStorePages({ ...settings, ...overrides }, async () => { requests++; }),
      (error) => /EXPO_PUBLIC_MINTEA_/.test(error.message) && !/hidden|private-fixture-value/.test(error.message));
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
    }), (error) => reason.test(error.message) && !/unexpected-private|private-fixture-value|stale\.js/.test(error.message),
    `reject ${path} with ${Object.keys(override).join(', ')}`);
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
      !/unexpected-private-data|external\.example\.com|private-fixture-value/.test(error.message));
  }
});
