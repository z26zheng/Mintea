import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import { createElement, Suspense } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import palette from '../apps/mintea/lib/palette.json' with { type: 'json' };
import { checkClientExport } from '../scripts/check-client-export.mjs';
import { writeWebStyles } from './webStylesFixture.mjs';
import { copyPublicVerifier } from './publicIdentityFixture.mjs';
import * as appDestinations from '../apps/mintea/lib/appDestinations.ts';
import * as webRecovery from '../apps/mintea/lib/webSignInRecovery.ts';
import { creditBureaus, creditResources } from '../packages/core/src/domain/creditJournal.ts';

const { workspacePages } = appDestinations;
const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const require = createRequire(import.meta.url);
const metadataInjector = fileURLToPath(new URL('../scripts/inject-web-metadata.mjs', import.meta.url));
const contactEnv = { ...process.env, EXPO_NO_CLIENT_ENV_VARS: '0', EXPO_NO_DOTENV: '0', __EXPO_ENV_LOADED: '' };
// These generated exports model another deployment even on the production runner.
delete contactEnv.VERCEL_ENV;
delete contactEnv.EXPO_PUBLIC_SUPABASE_URL;
delete contactEnv.EXPO_PUBLIC_SUPABASE_ANON_KEY;
delete contactEnv.EXPO_PUBLIC_MINTEA_PUBLISHER_NAME;
delete contactEnv.EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL;
delete contactEnv.EXPO_PUBLIC_MINTEA_SITE_URL;
delete contactEnv.MINTEA_PLAID_IOS_TEAM_ID;
delete contactEnv.EXPO_PUBLIC_MINTEA_PLAID_WEB_OAUTH;

test('web release splitting is opt-in only for production web and the generated startup state works before React', () => {
  const { expo } = JSON.parse(read('apps/mintea/app.json'));
  const router = expo.plugins.find((plugin) => Array.isArray(plugin) && plugin[0] === 'expo-router');
  assert.deepEqual(router[1].asyncRoutes, { web: 'production', default: false });
  const cwd = mkdtempSync(join(tmpdir(), 'mintea-startup-'));
  try {
    mkdirSync(join(cwd, 'dist'));
    const page = join(cwd, 'dist/index.html');
    writeFileSync(page, '<html><head><title>Mintea</title></head><body><div id="root"></div><script src="/entry.js" defer></script></body></html>');
    const decorate = () => execFileSync(process.execPath, ['--experimental-strip-types', metadataInjector], { cwd });
    decorate();
    const first = readFileSync(page, 'utf8');
    decorate();
    assert.equal(readFileSync(page, 'utf8'), first);
    assert.equal((first.match(/id="mintea-opening"/g) ?? []).length, 1);
    assert.match(first, /role="status">Opening Mintea/);
    assert.match(first, /<a href="" referrerpolicy="no-referrer">Reload Mintea/);
    assert.doesNotMatch(first, /http-equiv="refresh"|location\.(?:href|reload)/i);
    const [, script] = first.match(/<script id="mintea-startup-theme">([\s\S]*?)<\/script>/);
    assert.ok(first.indexOf('id="mintea-startup-theme"') < first.indexOf('</head>'));
    assert.equal((first.match(/<script\b[^>]*>/g) ?? []).length, 2);
    for (const [preference, systemDark, dark] of [
      ['dark', false, true], ['light', true, false], ['system', true, true], [null, false, false], [Error(), true, true],
    ]) {
      const changes = [];
      runInNewContext(script, {
        localStorage: { getItem(key) {
          assert.equal(key, 'mintea.theme-preference');
          if (preference instanceof Error) throw preference;
          return preference;
        } },
        matchMedia(query) { assert.equal(query, '(prefers-color-scheme: dark)'); return { matches: systemDark }; },
        document: { documentElement: {
          classList: { toggle: (...args) => changes.push(args) },
          setAttribute: (...args) => changes.push(args),
        } },
      });
      assert.deepEqual(changes, [['dark', dark], ['data-mintea-opening-theme', dark ? 'dark' : 'light']]);
    }
    assert.ok(first.indexOf('id="mintea-opening"') < first.indexOf('id="root"'));
    assert.match(first, /<div id="root"><\/div><script src="\/entry.js" defer>/);
    assert.equal((first.match(/property="og:title"/g) ?? []).length, 1);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test('Expo exports with missing, partial or duplicate page metadata receive one complete, repeatable set', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'mintea-metadata-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, 'dist'));
  const file = join(cwd, 'dist/index.html');
  const png = readFileSync(new URL('../apps/mintea/public/og.png', import.meta.url));
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1200, 630]);
  const title = 'Mintea — Free budgeting and personal finance';
  const description = 'Track net worth, plan a budget, spot recurring bills and set savings goals for free. Explore Mintea with sample data. No bank login needed.';
  const url = 'https://mintea-ai.app/';
  const alt = 'Mintea — Your money, in a minute. A phone showing a sample balance beside a cup of mint tea.';
  const expected = {
    description,
    'application-name': 'Mintea', 'apple-mobile-web-app-title': 'Mintea',
    'og:type': 'website', 'og:site_name': 'Mintea', 'og:title': title, 'og:description': description,
    'og:image': `${url}og.png`, 'og:image:width': '1200', 'og:image:height': '630', 'og:image:alt': alt,
    'twitter:card': 'summary_large_image', 'twitter:title': title, 'twitter:description': description,
    'twitter:image': `${url}og.png`, 'twitter:image:alt': alt,
  };
  const base = '<meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /><link rel="icon" href="/favicon.ico" />';
  const inline = '<script type="application/json">{"example":"<meta name=\'description\' content=\'preserve this example\' /></head>"}</script>';
  const unrelated = '<meta content="preserve name=\'description\' and >" name="theme-color" />';
  const bodyEnd = '<div id="root"></div><script src="/_expo/static/js/web/entry.js" defer></script></body></html>';
  const fixtures = [
    { open: '<head>', close: '</head>', tags: '' },
    { open: '<HEAD data-export="web">', close: '</HEAD>', tags: `
      <title data-expo="1">stale Expo title</title>
      <META content='stale > description' NAME = 'Description'>
      <meta content='stale OG title' property='og:title' />
      <META NAME='APPLICATION-NAME' CONTENT='stale browser app name' />
      <meta property=apple-mobile-web-app-title content=stale>
      <meta name=twitter:card content=stale>
      <link href='https://stale.example.com/' rel='CANONICAL'>
      <meta property='og:url' content='https://stale.example.com/' />
    ` },
    { open: '<head>', close: '</head>', tags: `
      <title>stale\nmultiline title</title><TITLE>stale second title</TITLE>
      <meta name="description" content="stale first description" /><meta property=description content=stale>
      <meta name="application-name" content="stale app name" /><meta name="application-name" content="stale duplicate" />
      <meta name="apple-mobile-web-app-title" content="stale Apple app name" />
      <meta property="og:title" content="stale title" /><meta name="og:title" content="stale duplicate" />
      <meta content="stale secure image" property="og:image:secure_url" />
      <meta content="stale Twitter image" property="twitter:image" />
      <meta name="twitter:description" content="stale Twitter description" />
    ` },
  ];
  for (const { open, close, tags } of fixtures) {
    writeFileSync(file, `<!doctype html><html lang="en">${open}${base}${inline}${unrelated}${tags}${close}<body>${bodyEnd}`);
    execFileSync(process.execPath, ['--experimental-strip-types', metadataInjector], { cwd, env: contactEnv });
    const output = readFileSync(file, 'utf8');
    const head = output.slice(output.indexOf(open), output.lastIndexOf(close));
    assert.doesNotMatch(head, /stale/);
    assert.deepEqual(head.match(/<title>[^<]*<\/title>/gi), [`<title>${title}</title>`]);
    const fields = [...head.matchAll(/<meta (?:name|property)="(description|application-name|apple-mobile-web-app-title|(?:og|twitter):[^"]+)" content="([^"]*)" \/>/g)];
    assert.equal(fields.length, Object.keys(expected).length);
    assert.deepEqual(Object.fromEntries(fields.map(([, key, value]) => [key, value])), expected);
    assert.ok(head.includes(base));
    assert.ok(head.includes(inline));
    assert.ok(head.includes(unrelated));
    assert.ok(head.includes('<script id="mintea-startup-theme">'));
    assert.doesNotMatch(output, /rel="canonical"|id="about"/);
    assert.ok(output.endsWith(bodyEnd));
    execFileSync(process.execPath, ['--experimental-strip-types', metadataInjector], { cwd, env: contactEnv });
    assert.equal(readFileSync(file, 'utf8'), output);
  }
});

test('production public URLs get independent metadata and readable content without JavaScript', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'mintea-public-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const dist = join(cwd, 'dist');
  const entry = '_expo/static/js/web/entry.js';
  const client = {
    EXPO_PUBLIC_SUPABASE_URL: 'https://fixture.supabase.co',
    EXPO_PUBLIC_SUPABASE_ANON_KEY: 'sb_publishable_fixture',
    EXPO_PUBLIC_MINTEA_WEB_ORIGIN: 'https://preview.example.com',
  };
  const env = { ...contactEnv, ...client };
  mkdirSync(join(dist, '_expo/static/js/web'), { recursive: true });
  writeFileSync(join(dist, entry), JSON.stringify([...Object.values(client), 'mintea-personal-site-v1']));
  writeFileSync(join(dist, 'index.html'), `<!doctype html><html lang="en"><head>${writeWebStyles(dist)}</head><body><div id="root"></div><script src="/${entry}" defer></script></body></html>`);
  execFileSync(process.execPath, ['--experimental-strip-types', metadataInjector], { cwd, env });

  const { rewrites } = JSON.parse(read('vercel.json'));
  const homeRoute = rewrites.find(({ source }) => source === '/');
  assert.deepEqual(homeRoute, { source: '/', destination: '/static/resources/home.html' });
  assert.equal(rewrites.at(-1).destination, '/index.html');
  assert.equal(rewrites.at(-2), homeRoute);
  const homePath = join(dist, homeRoute.destination);
  const home = readFileSync(homePath, 'utf8');
  assert.match(home, /<link rel="canonical" href="https:\/\/mintea-ai\.app\/"/);
  assert.match(home, /<meta property="og:url" content="https:\/\/mintea-ai\.app\/"/);
  assert.doesNotMatch(home, /id="about"|Mintea is operated by|mailto:/);
  assert.match(home, /<main class="mintea-resource">[\s\S]+<h1>Mintea<\/h1>/);
  assert.match(home, /Enable JavaScript to sign in or try the demo/);
  for (const page of ['help', 'privacy', 'terms', 'delete-account']) assert.ok(home.includes(`href="/${page}"`));
  for (const [index, [slug, title, heading, expected]] of [
    ['help', 'Help', 'Mintea support', /Forgot your password.*Known issues.*public issues/s],
    ['privacy', 'Privacy policy', 'Privacy policy', /private Supabase storage.*eligible for removal in a cleanup run 30 days after provider cleanup.*No real funds move/s],
    ['terms', 'Connect terms', 'Mintea Connect terms', /Public enrollment is closed.*\$4\.99 per month.*\$49\.99 per year.*Apple Standard End User License Agreement/s],
    ['delete-account', 'Delete your Mintea account', 'Delete your Mintea account', /href="\/security\/delete-account".*type DELETE.*keeps its shared history.*Previously used Google\? on the web or Used Google on the web\? in the iOS or Android app.*Send reset link.*Check account deletion status/s],
  ].entries()) {
    const { source, destination } = rewrites[index];
    assert.equal(source, `/${slug}`);
    assert.equal(destination, `/static/resources/${slug}.html`);
    const html = readFileSync(join(cwd, 'dist', destination), 'utf8');
    assert.ok(html.includes(`<title>${title} · Mintea</title>`));
    assert.ok(html.includes(`<meta property="og:title" content="${title} · Mintea" />`));
    assert.ok(html.includes(`<meta name="twitter:title" content="${title} · Mintea" />`));
    assert.match(html, /<meta name="application-name" content="Mintea" \/>/);
    assert.match(html, /<meta name="apple-mobile-web-app-title" content="Mintea" \/>/);
    assert.ok(html.includes(`<meta property="og:url" content="https://mintea-ai.app/${slug}" />`));
    assert.ok(html.includes(`<link rel="canonical" href="https://mintea-ai.app/${slug}" />`));
    assert.ok(html.includes(`<h1>${heading}</h1>`));
    assert.match(html, expected);
    if (slug === 'privacy') assert.match(html, /Resend.*recipient address.*message.*delivery status.*reminders/i);
    if (slug === 'help') {
      assert.match(html, /<h2>Where can I get a free U\.S\. credit report\?<\/h2>.*<a href="https:\/\/www\.annualcreditreport\.com\/" target="_blank" rel="noopener noreferrer">Open AnnualCreditReport\.com<\/a>/s);
      const protection = html.match(/<h2>How do I dispute a credit report error or freeze my credit\?<\/h2>([\s\S]*?)<\/section>/)?.[1] ?? '';
      assert.match(protection, /You do not need a Mintea account/);
      for (const bureau of creditBureaus) {
        for (const url of Object.values(creditResources[bureau])) {
          assert.ok(protection.includes(`href="${url}" target="_blank" rel="noopener noreferrer"`), url);
        }
      }
    }
    assert.doesNotMatch(html, /<form|mailto:|api\/delete-account|confirm=true/i);
    assert.ok(html.includes(`<div id="root"></div><script src="/${entry}" defer>`));
  }
  checkClientExport('web', dist, env, { productionWeb: true });
  writeFileSync(homePath, home.replace('rel="canonical" href="https://mintea-ai.app', 'rel="canonical" href="https://mintea-seven.vercel.app'));
  assert.throws(() => checkClientExport('web', dist, env, { productionWeb: true }), /unexpected canonical URL/);
});

test('static public pages use escaped build-time publisher details and a blank support email', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'mintea-contact-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, 'dist'));
  const warning = 'You need to enable JavaScript to run this app.';
  writeFileSync(join(cwd, 'dist/index.html'), `<html><head></head><body><noscript>${warning}</noscript><div id="root"></div></body></html>`);
  writeFileSync(join(cwd, '.env.production.local'), "EXPO_PUBLIC_MINTEA_PUBLISHER_NAME=Local Fixture\nEXPO_PUBLIC_MINTEA_SUPPORT_EMAIL=local@example.test\n");
  const configured = {
    ...contactEnv,
    EXPO_PUBLIC_SUPABASE_URL: 'https://fixture.example.test',
    EXPO_PUBLIC_SUPABASE_ANON_KEY: 'sb_publishable_fixture',
    EXPO_PUBLIC_MINTEA_SITE_URL: 'https://mintea.example.com/',
    EXPO_PUBLIC_MINTEA_PUBLISHER_NAME: 'Société d\'Essai & Fils "Test"',
    EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL: 'help+mintea@publisher.example.test',
  };
  const pages = [
    ['help', 'Account support'], ['privacy', 'Privacy contact'], ['terms', 'Connect support'],
    ['delete-account', 'Request account deletion by email'],
  ];
  const decorate = (env) => execFileSync(process.execPath, ['--experimental-strip-types', metadataInjector], { cwd, env });
  const resource = (slug) => readFileSync(join(cwd, 'dist', 'static', 'resources', `${slug}.html`), 'utf8');

  decorate(contactEnv);
  assert.doesNotMatch(resource('delete-account'), /href="\/security\/delete-account"/);
  assert.match(resource('delete-account'), /<meta name="description" content="To open the review, use the Mintea app or website/);
  for (const [slug] of pages) assert.match(resource(slug), /Published by Local Fixture.*mailto:local@example\.test/s);

  decorate(configured);
  const home = resource('home');
  assert.match(home, /<noscript>[\s\S]*<section id="about" tabindex="-1" aria-labelledby="about-title">[\s\S]*<h1 id="about-title">About Mintea<\/h1>/);
  assert.match(home, /Mintea is operated by Société d&#39;Essai &amp; Fils &quot;Test&quot;\./);
  assert.match(home, /You can enter balances and transactions yourself\. New accounts and new bank connections are paused\./);
  assert.match(home, /href="\/help">Help center<\/a><a href="\/privacy">Privacy policy<\/a><a href="\/terms">Connect terms<\/a><a href="\/delete-account">Delete your Mintea account<\/a>/);
  const shell = readFileSync(join(cwd, 'dist/index.html'), 'utf8');
  assert.doesNotMatch(shell, /rel="canonical"|og:url|id="about"/);
  assert.ok(shell.includes(warning));
  assert.ok(home.includes('Keep passwords, verification codes and financial details out of email.'));
  for (const slug of ['home', ...pages.map(([route]) => route)]) {
    assert.ok(!resource(slug).includes(warning));
    assert.ok(resource(slug).includes('href="mailto:help%2Bmintea@publisher.example.test"'));
    assert.match(resource(slug), /html, body \{ height: auto; min-height: 100%; overflow: visible;/);
  }
  assert.match(shell, /<meta property="og:image" content="https:\/\/mintea\.example\.com\/og\.png"/);
  for (const [slug, route] of [['home', '/'], ['help', '/help'], ['privacy', '/privacy'], ['terms', '/terms'], ['delete-account', '/delete-account']]) {
    const html = resource(slug);
    assert.ok(html.includes(`<link rel="canonical" href="https://mintea.example.com${route}" />`));
    assert.ok(html.includes(`<meta property="og:url" content="https://mintea.example.com${route}" />`));
  }
  decorate(configured);
  assert.equal(resource('home'), home);
  for (const [slug, heading] of pages) {
    const html = resource(slug);
    assert.ok(html.includes(`<h2>${heading}</h2>`));
    assert.match(html, /Published by Société d&#39;Essai &amp; Fils &quot;Test&quot;/);
    assert.match(html, /href="mailto:help%2Bmintea@publisher\.example\.test">help\+mintea@publisher\.example\.test<\/a>/);
    assert.match(html, /Keep passwords, verification codes and financial details out of email/);
    assert.doesNotMatch(html, /[?&](?:subject|body|bcc)=/i);
    assert.doesNotMatch(html, /id="about"/);
  }
  assert.match(resource('delete-account'), /email this address to request deletion of your Mintea account/);
  assert.match(resource('delete-account'), /name="description".*<h2>Request account deletion by email<\/h2>.*Tell us whether you’re locked out.*<h2>Before you confirm<\/h2>/s);
  for (const route of ['help', 'privacy', 'delete-account']) {
    assert.match(resource(route), /verify your identity.*Wait for instructions before sending any documents.*Never send sign-in or reset links/);
  }
  for (const slug of ['home', ...pages.map(([slug]) => slug)]) {
    assert.match(resource(slug), /Service providers outside Canada.*Privacy and Security Lead.*written policies and practices.*Use a general subject line because email providers can log it.*href="mailto:/s);
  }
  assert.match(resource('privacy'), /ImprovMX keeps delivery logs for seven days.*Messages can stay in mailboxes longer.*Resend for a support reply.*quoted messages/s);
  assert.match(resource('privacy'), /courts or government agencies.*You don’t need an account or any financial details to ask/s);
  assert.match(resource('privacy'), /<p>Policy revision <time datetime="2026-12-30">December 30, 2026<\/time><\/p>/);
  assert.match(resource('privacy'), /30-day window.*fingerprint also covers rows you skipped after preview/s);
  assert.match(resource('delete-account'), /active systems.*even after the 30-day restore window ends/s);
  assert.match(resource('privacy'), /Before a material change.*what is changing, why and when.*notify affected account holders/s);
  assert.match(resource('privacy'), /bank username, password or verification code only in the Plaid or bank sign-in flow.*access token on its server/s);
  const terms = resource('terms');
  assert.match(terms, /<title>Connect terms · Mintea<\/title>/);
  assert.match(terms, /<h1>Mintea Connect terms<\/h1><p>Public enrollment is closed/);
  assert.match(terms, /\$4\.99 per month.*\$49\.99 per year/s);
  assert.match(terms, /one completed current balance check.*up to two attempts/);
  assert.match(terms, /deleting your Mintea account does not cancel an App Store or Google Play subscription/);
  assert.match(terms, /href="https:\/\/www\.apple\.com\/legal\/internet-services\/itunes\/dev\/stdeula\/">Apple Standard End User License Agreement/);
  assert.match(resource('help'), /Mintea Connect is a proposed U\.S\. paid plan.*Public enrollment is closed/);
  const helpFallback = [...resource('help').matchAll(/<noscript>([\s\S]*?)<\/noscript>/g)]
    .find(([, content]) => content.includes('data-mintea-resource="help"'))?.[1] ?? '';
  assert.match(helpFallback, /<h2>How do I manage alert emails and Quiet hours\?<\/h2><p>Open Alerts → Preferences to review.*delivery are paused/);
  assert.match(helpFallback, /New Family invitations and joining are paused/);
  assert.match(helpFallback, /New receipt uploads and scanning are paused/);
  assert.doesNotMatch(helpFallback, /Paste a one-time setup token|Select Read item prices|accept the invitation before/);
  assert.match(resource('privacy'), /Do Not Track signal/);
  assert.match(resource('privacy'), /Supabase checks the previous label.*search by amount.*Service logs can include the URL used for a request\. Earlier versions could put a tag name, group name or amount/s);
  assert.match(helpFallback, /Quiet hours to pause delivery of those four optional emails and matching phone notifications.*personal schedule when you travel/);
  assert.match(resource('privacy'), /Stripe’s hosted checkout.*RevenueCat uses a pseudonymous billing identifier.*does not send bank sign-in credentials/s);
  assert.match(resource('privacy'), /search Activity or Account activity while signed in.*sends your search text to Supabase/);

  for (const overrides of [
    { EXPO_NO_CLIENT_ENV_VARS: '1' },
    { EXPO_PUBLIC_MINTEA_PUBLISHER_NAME: '<img src=x onerror=alert(1)>' },
    { EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL: 'help@example.test?bcc=another@example.test' },
  ]) {
    decorate({ ...configured, ...overrides });
    for (const [slug] of pages) assert.doesNotMatch(resource(slug), /mailto:|Published by|onerror=alert/);
    assert.doesNotMatch(resource('home'), /id="about"|Mintea is operated by/);
    assert.ok(!resource('home').includes(warning));
    if (overrides.EXPO_NO_CLIENT_ENV_VARS) {
      assert.doesNotMatch(resource('home'), /rel="canonical"|mintea\.example\.com|to sign in/);
      assert.match(resource('home'), /try the demo with sample data/);
    }
    assert.match(resource('help'), /Forgot your password.*Known issues/s);
    if (overrides.EXPO_NO_CLIENT_ENV_VARS) {
      assert.doesNotMatch(resource('delete-account'), /href="\/security\/delete-account"/);
      assert.match(resource('delete-account'), /<meta property="og:description" content="To open the review, use the Mintea app or website/);
    } else {
      assert.match(resource('delete-account'), /href="\/security\/delete-account"/);
    }
  }
});

test('store web proof checks the publisher and blank email link on each final public page', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'mintea-store-web-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const dist = join(cwd, 'dist');
  const entry = '_expo/static/js/web/entry.js';
  mkdirSync(join(dist, '_expo/static/js/web'), { recursive: true });
  writeFileSync(join(dist, 'index.html'), `<html><head>${writeWebStyles(dist)}</head><body><div id="root"></div><script src="/${entry}"></script></body></html>`);
  const { projectRef } = JSON.parse(read('scripts/production-supabase.json'));
  const client = {
    EXPO_PUBLIC_SUPABASE_URL: `https://${projectRef}.supabase.co`,
    EXPO_PUBLIC_SUPABASE_ANON_KEY: 'sb_publishable_fixture',
  };
  const env = { ...contactEnv, ...client, EXPO_PUBLIC_MINTEA_PUBLISHER_NAME: 'Société & Fils', EXPO_PUBLIC_MINTEA_WEB_GOOGLE_SIGN_IN: 'false',
    EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL: 'help+mintea@publisher.example.test',
    EXPO_PUBLIC_MINTEA_SITE_URL: 'https://budget.example.com/' };
  const webValues = [...Object.values(client), env.EXPO_PUBLIC_MINTEA_PUBLISHER_NAME,
    env.EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL, env.EXPO_PUBLIC_MINTEA_SITE_URL, 'mintea-publisher-site-v1', 'mintea-email-only-v1'];
  const writeEntry = (values) => writeFileSync(join(dist, entry), JSON.stringify(values));
  writeEntry(webValues);
  delete env.MINTEA_STORE_BUILD;
  delete env.EAS_BUILD_PROFILE;
  execFileSync(process.execPath, ['--experimental-strip-types', metadataInjector], { cwd, env });

  const verifier = copyPublicVerifier(cwd, { ...env, EXPO_PUBLIC_MINTEA_SITE_URL: 'https://budget.example.com' });
  const check = (mode, extraEnv = {}) => spawnSync(process.execPath, ['--no-experimental-strip-types', verifier, mode, dist], {
    encoding: 'utf8', env: { ...env, ...extraEnv },
  });
  const output = check('store-web');
  assert.equal(output.status, 0, output.stderr);
  assert.match(output.stdout, /Verified the publisher and support link/);
  assert.equal(check('production-web').status, 0);
  assert.equal(check('store-web', { EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL: '' }).status, 1);
  assert.equal(check('production-web', { EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL: '' }).status, 1);
  for (const site of ['', 'https://mintea-seven.vercel.app']) {
    const rejected = check('store-web', { EXPO_PUBLIC_MINTEA_SITE_URL: site });
    assert.equal(rejected.status, 1);
    assert.match(rejected.stderr, /approved custom HTTPS site origin/);
  }
  assert.doesNotMatch(output.stdout + output.stderr, /Société|publisher\.example\.test/);
  for (const index of [2, 3, 4]) {
    writeEntry(webValues.map((value, i) => i === index ? value + 'stale' : value));
    const wrongBundle = check('store-web');
    assert.equal(wrongBundle.status, 1);
    assert.doesNotMatch(wrongBundle.stdout + wrongBundle.stderr, /Société|publisher\.example\.test|budget\.example\.com/);
    if (index === 4) assert.equal(check('production-web').status, 1);
  }
  writeEntry(webValues);
  const resource = (route) => join(dist, 'static/resources', `${route}.html`);
  for (const route of ['home', 'help', 'privacy', 'terms', 'delete-account']) {
    const path = route === 'home' ? '/' : '/' + route;
    const file = resource(route);
    const original = readFileSync(file, 'utf8');
    for (const broken of [
      original.replace('Société &amp; Fils', 'Previous Publisher'),
      original.replace('</noscript>', '<section data-mintea-publisher-contact>Previous Publisher</section></noscript>'),
      original.replace('</noscript>', '<p>Published by Previous Publisher</p></noscript>'),
      original.replace('</noscript>', '<a href="mailto:previous@example.test">Old contact</a></noscript>'),
      original.replace('mailto:help%2Bmintea@publisher.example.test', 'mailto:help%2Bmintea@publisher.example.test?subject=Private'),
      original.replace('>help+mintea@publisher.example.test</a>', '>other@example.test</a>'),
      original.replace(/<noscript>[\s\S]*?<\/noscript>/g, '<!--$&-->'),
      original.replace('rel="canonical" href="https://budget.example.com', 'rel="canonical" href="https://stale.example.com'),
      original.replace(/<link rel="canonical"[^>]*>/, '$&$&'),
      original.replace(entry, '_expo/static/js/web/previous.js'),
      original.replace('web-fixture.css', 'unrelated.css'),
      readFileSync(resource(route === 'help' ? 'privacy' : 'help'), 'utf8'),
    ]) {
      writeFileSync(file, broken);
      const rejected = check('production-web');
      assert.equal(rejected.status, 1);
      assert.ok(rejected.stderr.includes(`${path} page`), rejected.stderr);
      assert.doesNotMatch(rejected.stdout + rejected.stderr, /Société|publisher\.example\.test|Previous Publisher/);
    }
    rmSync(file);
    const missing = check('store-web');
    assert.equal(missing.status, 1);
    assert.ok(missing.stderr.includes(`${path} page`), missing.stderr);
    assert.equal(check('production-web').status, 1);
    assert.equal(check('production-web', { EXPO_PUBLIC_MINTEA_PUBLISHER_NAME: '', EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL: '', EXPO_PUBLIC_MINTEA_SITE_URL: '' }).status, 0);
    writeFileSync(file, original);
  }
  assert.equal(check('production-web', { MINTEA_STORE_BUILD: '1' }).status, 0);
});

function loadRecovery(canGoBack = false, { pathname = '/sign-in', segments = ['(auth)', 'sign-in'], configured = true } = {}) {
  const events = [];
  const { outputText } = ts.transpileModule(read('apps/mintea/components/WebRouteRecovery.tsx'), {
    fileName: 'WebRouteRecovery.tsx',
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  const ui = {};
  let opening = { remove() { events.push('removed'); opening = null; } };
  const document = { getElementById(id) { assert.equal(id, 'mintea-opening'); return opening; },
    documentElement: { removeAttribute: (name) => assert.equal(name, 'data-mintea-opening-theme') } };
  const listeners = new Map();
  const storage = new Map();
  const window = {
    location: { pathname, search: '', hash: '', reload() { events.push('reload'); } },
    navigator: { onLine: true },
    localStorage: { getItem: (key) => storage.get(key) ?? null },
    addEventListener: (name, listener) => listeners.set(name, listener),
    removeEventListener: (name) => listeners.delete(name),
  };
  const resolve = (name) => name === 'react' ? { useEffect: (effect) => effect() }
    : name === 'expo-router' ? { useSegments: () => segments, useRouter: () => ({ canGoBack: () => canGoBack, back: () => events.push('back') }) }
      : name === '../lib/appDestinations' ? appDestinations
      : name === '../lib/supabase' ? { isSupabaseConfigured: configured }
      : name === '../lib/webSignInRecovery' ? webRecovery : require(name);
  new Function('require', 'exports', 'document', 'window', outputText)(resolve, ui, document, window);
  const render = (name) => ui.WebRouteRecovery({
    error: { name, message: 'mock-private-value', request: '/private?mock-secret' },
    retry: () => events.push('retry'),
  });
  return { ui, events, render, window, storage, listeners };
}

test('a rejected download has a manual reload, keeps errors private, and never repeats an operation automatically', () => {
  const { events, render } = loadRecovery();
  const screen = render('AsyncRequireError');
  const html = renderToStaticMarkup(screen);
  assert.match(html, /role="alert"/);
  assert.match(html, /Reload Mintea/);
  assert.match(html, /unsaved/);
  assert.doesNotMatch(html, /mock-private|mock-secret|Try again/);
  assert.deepEqual(events, ['removed']);
  const actions = screen.props.children.props.children.at(-1).props.children;
  actions.at(-1).props.onClick();
  assert.deepEqual(events, ['removed', 'reload']);
});

test('a recoverable screen can retry in place and the existing calendar recovery remains in charge of time zones', () => {
  const { ui, events, render } = loadRecovery();
  ui.finishWebStartup();
  const screen = render('TypeError');
  assert.match(renderToStaticMarkup(screen), /Try again/);
  screen.props.children.props.children.at(-1).props.children[0].props.onClick();
  assert.deepEqual(events, ['removed', 'retry']);
  const error = Object.assign(new RangeError('unavailable'), { name: 'ReportingTimeZoneError' });
  assert.throws(() => ui.WebScreenError({ error }), (cause) => cause === error);
  assert.equal(ui.WebScreenError({ error: new Error() }).type, ui.WebRouteRecovery);
  assert.equal(ui.WebScreenError({ error: new Error() }).props.onBack, undefined);
});

test('a protected web route failure with history offers both Go back and a safe Profile link', () => {
  for (const name of ['ChunkLoadError', 'TypeError']) {
    const { ui, events, window } = loadRecovery(true, { pathname: '/account/private-record', segments: ['account', '[id]'] });
    window.location.search = '?account=private-account';
    window.location.hash = '#private-fragment';
    const wrap = ui.WebScreenError({ error: { name, message: 'private-error' }, retry: () => events.push('retry') });
    const screen = wrap.type(wrap.props);
    const html = renderToStaticMarkup(screen);
    assert.match(html, /Go back.*<a href="\/settings\?section=profile&amp;task=identity" referrerPolicy="no-referrer">Open Profile<\/a>.*Reload Mintea/);
    assert.match(html, /Leaving this page or reloading can discard unsaved changes/);
    assert.doesNotMatch(html, /private-/);
    assert.equal(html.includes('Try again'), name === 'TypeError');
    const actions = screen.props.children.props.children.at(-1).props.children;
    actions.find((action) => action?.props.children === 'Go back').props.onClick();
    assert.deepEqual(events, ['removed', 'back']);
  }
});

test('a protected screen failure without history offers a clean Profile destination', () => {
  for (const [pathname, segments, name] of [
    ['/transaction/private-record', ['transaction', '[id]'], 'ChunkLoadError'],
    ['/budget', ['(tabs)', 'budget'], 'TypeError'],
  ]) {
    const { ui, events, window } = loadRecovery(false, { pathname, segments });
    window.location.search = '?account=private-account';
    window.location.hash = '#private-fragment';
    const wrap = ui.WebScreenError({ error: { name }, retry: () => events.push('retry') });
    const html = renderToStaticMarkup(wrap.type(wrap.props));
    assert.match(html, /<a href="\/settings\?section=profile&amp;task=identity" referrerPolicy="no-referrer">Open Profile<\/a>/i);
    assert.match(html, /Leaving this page or reloading can discard unsaved changes/);
    assert.doesNotMatch(html, /private-|Go back/);
    assert.deepEqual(events, ['removed']);
  }
});

test('a root failure, failed Settings route, and interrupted account handoffs offer public routes', () => {
  for (const [pathname, segments, boundary, configured, href, label] of [
    ['/account/private-record', ['account', '[id]'], 'root', true, '/', 'Go to Mintea home'],
    ['/settings', ['(tabs)', 'settings'], 'screen', true, '/', 'Go to Mintea home'],
    ['/account/private-record', ['account', '[id]'], 'screen', false, '/', 'Go to Mintea home'],
    ['/', [], 'root', true, '/help', 'Open Mintea Help'],
    ['/auth/email-change/', ['(auth)', 'auth', 'email-change'], 'root', true, '/help', 'Open Mintea Help'],
    ['/reset-password', ['(auth)', 'reset-password'], 'screen', true, '/help', 'Open Mintea Help'],
    ['/family/accept', ['family', 'accept'], 'screen', true, '/help', 'Open Mintea Help'],
  ]) {
    const { ui, events, window } = loadRecovery(false, { pathname, segments, configured });
    window.location.search = '?code=private-return';
    window.location.hash = '#token=private-return';
    const props = { error: { name: 'ChunkLoadError' }, retry: () => events.push('retry') };
    const wrap = boundary === 'root' ? createElement(ui.WebRouteRecovery, props) : ui.WebScreenError(props);
    const html = renderToStaticMarkup(wrap.type(wrap.props));
    assert.match(html, new RegExp(`<a href="${href}" referrerPolicy="no-referrer">${label}</a>`, 'i'));
    assert.doesNotMatch(html, /private-|Open Profile|Go back/);
    assert.deepEqual(events, ['removed']);
  }
});

test('web recovery with history keeps Profile off failed Settings, public routes, and unconfigured workspaces', () => {
  for (const { pathname, segments, configured } of [
    { pathname: '/settings', segments: ['(tabs)', 'settings'], configured: true },
    { pathname: '/reset-password', segments: ['(auth)', 'reset-password'], configured: true },
    { pathname: '/account/current', segments: ['account', '[id]'], configured: false },
  ]) {
    const { ui } = loadRecovery(true, { pathname, segments, configured });
    const wrap = ui.WebScreenError({ error: { name: 'ChunkLoadError' } });
    const html = renderToStaticMarkup(wrap.type(wrap.props));
    assert.match(html, /Go back.*Reload Mintea/);
    assert.doesNotMatch(html, /Open Profile|Open Mintea Help|Go to Mintea home/);
  }
});

test('only the expected sign-in chunk can reload once after a verified sign-out', () => {
  const { render, window, events } = loadRecovery(true);
  webRecovery.noteWebSignOut('session-key', 'switch-account', () => true, window);
  window.location.search = '?status=switch-account';
  render('ChunkLoadError'); // a link entered from a public route does not qualify
  webRecovery.prepareSignedOutWebLogin();
  window.location.pathname = '/transactions';
  render('ChunkLoadError');
  window.location.pathname = '/sign-in';
  window.location.search = '?status=switch-account&task=stale';
  render('ChunkLoadError');
  window.location.search = '?status=switch-account';
  render('TypeError');
  assert.deepEqual(events, ['removed']);
  render('AsyncRequireError');
  render('AsyncRequireError');
  assert.deepEqual(events, ['removed', 'reload']);
});

test('a retired draft listener allows sign-in recovery before the form unmounts', (t) => {
  const { render, window, events, listeners } = loadRecovery();
  let active = true;
  t.after(webRecovery.guardWebBeforeUnload(window, () => active));
  const warn = listeners.get('beforeunload');
  let prevented = false;
  const event = { preventDefault() { prevented = true; } };
  warn(event);
  assert.equal(prevented, true);

  active = false;
  prevented = false;
  warn(event);
  assert.equal(prevented, false);
  webRecovery.noteWebSignOut('session-key', null, () => true, window);
  webRecovery.prepareSignedOutWebLogin();
  render('ChunkLoadError');
  render('ChunkLoadError');
  assert.deepEqual(events, ['removed', 'reload']);
});

test('offline sign-out, draft guards, replacement credentials and BFCache retain manual recovery', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000 });
  for (const scenario of ['offline', 'draft-at-logout', 'draft-after-logout', 'new-session', 'pkce', 'transition', 'storage-error', 'pagehide', 'expired']) {
    const { render, window, events, storage, listeners } = loadRecovery();
    const release = scenario === 'draft-at-logout' ? webRecovery.guardWebBeforeUnload(window) : null;
    webRecovery.noteWebSignOut('session-key', null, () => scenario !== 'transition', window);
    webRecovery.prepareSignedOutWebLogin();
    release?.(); // the signed-out guard has already unmounted the editor
    const lateRelease = scenario === 'draft-after-logout' ? webRecovery.guardWebBeforeUnload(window) : null;
    if (scenario === 'offline') window.navigator.onLine = false;
    if (scenario === 'new-session') storage.set('session-key', 'replacement');
    if (scenario === 'pkce') storage.set('session-key-code-verifier', 'replacement');
    if (scenario === 'storage-error') window.localStorage.getItem = () => { throw new Error('blocked'); };
    if (scenario === 'pagehide') listeners.get('pagehide')();
    if (scenario === 'expired') t.mock.timers.tick(15_000);
    const screen = render('ChunkLoadError');
    assert.match(renderToStaticMarkup(screen), /Reload Mintea/);
    assert.deepEqual(events, ['removed'], scenario);
    lateRelease?.();
  }
});

function detailScene() {
  const { outputText } = ts.transpileModule(read('apps/mintea/components/WebDetailScene.web.tsx'), {
    fileName: 'WebDetailScene.web.tsx', compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  const ui = {};
  const refs = [];
  const frames = new Map();
  const focusedTargets = [];
  const body = {};
  const doc = { body, activeElement: body, visibilityState: 'visible' };
  const scene = { isConnected: true, ownerDocument: doc, focus: (opts) => focusedTargets.push(opts),
    querySelector: (selector) => selector === 'main#mintea-content' ? doc.content : null };
  let cursor;
  let focused = true;
  let effect;
  const resolve = (name) => {
    if (name === 'react') return {
      useRef: (value) => { const index = cursor++; return refs[index] ??= { current: value }; },
      useLayoutEffect: (fn) => { effect = fn; },
    };
    if (name === 'expo-router') return { useIsFocused: () => focused };
    if (name === '../lib/appDestinations') return { workspacePages };
    if (name === './WebDestinationTitle') return { webDestinationTitle: (route) => route === 'account/new' ? 'Add manual account' : undefined };
    if (name === './webDetailScene.css') return {};
    return require(name);
  };
  new Function('require', 'exports', 'requestAnimationFrame', 'cancelAnimationFrame', outputText)(resolve, ui,
    (fn) => { frames.set(1, fn); return 1; }, (id) => frames.delete(id));
  const pending = new Promise(() => {});
  const LazyAccount = () => { throw pending; };
  const cold = createElement(Suspense, { fallback: null }, createElement(LazyAccount));
  return {
    render(children = cold, route = 'account/new') {
      cursor = 0;
      const view = ui.WebDetailScene({ route, children });
      view.props.ref(scene);
      return renderToStaticMarkup(view);
    },
    setFocused: (value) => { focused = value; },
    mount: () => effect(), doc, frames, focusedTargets,
  };
}

test('a standalone web detail paints a themed canvas and named status before its route loads', () => {
  const { render, setFocused } = detailScene();
  assert.match(render(), /^<main.*aria-label="Add manual account".*role="status".*Add manual account.*Opening page…/);
  const content = '<section>Account form</section>';
  assert.ok(render(createElement('section', null, 'Account form')).includes(`${content}<div class="mintea-detail-loading"`));
  assert.doesNotMatch(render(undefined, 'unrecognized-private-string'), /unrecognized-private-string/);
  const css = read('apps/mintea/components/webDetailScene.css');
  assert.equal(css.match(/\.mintea-detail-scene\s*\{[^}]*background: (#[a-f0-9]{6});/)?.[1].toUpperCase(), palette.ink[50]);
  assert.equal(css.match(/\.dark \.mintea-detail-scene\s*\{[^}]*background: (#[a-f0-9]{6});/)?.[1].toUpperCase(), palette.ink[950]);
  assert.match(css, /\.mintea-detail-loading\s*\{\s*display: none;/);
  assert.match(css, /\.mintea-detail-loading:only-child\s*\{\s*display: grid;/);
  assert.doesNotMatch(css, /animation|transition/);

  setFocused(false);
  assert.match(render(), /inert="" aria-hidden="true"/);
  assert.doesNotMatch(render(), /role="status"/);
});

test('a workspace route keeps the loading canvas and focuses its own main when available', () => {
  for (const name of Object.keys(workspacePages)) {
    const cold = detailScene();
    assert.match(cold.render(undefined, name + '/index'), /^<div class="mintea-detail-scene".*role="status"/);
    cold.mount();
    cold.frames.get(1)();
    assert.deepEqual(cold.focusedTargets, [{ preventScroll: true }]);

    const ready = detailScene();
    const calls = [];
    ready.doc.content = { focus: (options) => calls.push(options) };
    ready.render(createElement('main', { id: 'mintea-content' }), name + '/index');
    ready.mount();
    ready.frames.get(1)();
    assert.deepEqual(calls, [{ preventScroll: true }]);
    assert.deepEqual(ready.focusedTargets, []);
  }
});

test('detail entry focus never displaces a focused control or overrides focus on Back', () => {
  const detail = detailScene();
  detail.render();
  const cancel = detail.mount();
  assert.equal(detail.frames.size, 1);
  cancel();
  assert.equal(detail.frames.size, 0);
  detail.mount();
  detail.frames.get(1)();
  assert.deepEqual(detail.focusedTargets, [{ preventScroll: true }]);
  detail.frames.clear();
  detail.setFocused(false);
  detail.render();
  detail.mount();
  detail.setFocused(true);
  detail.render();
  detail.mount();
  assert.equal(detail.frames.size, 0);

  const withInput = detailScene();
  withInput.doc.activeElement = { closest: () => null };
  withInput.render();
  withInput.mount();
  withInput.frames.get(1)();
  assert.deepEqual(withInput.focusedTargets, []);
});
