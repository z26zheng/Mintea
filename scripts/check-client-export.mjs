#!/usr/bin/env node
// Use the same client environment as the export. Never print either value.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseEnv } from 'node:util';
import { assertPublicClient, checkProductionClientTarget, checkStorePublicConfig, checkStoreSupportContact, isStoreBuild } from './public-client.cjs';
import { escapeHtml } from './web-html.mjs';
import { checkIosAssociation } from './plaid-ios-association.mjs';
import { validatePublicSupportContact } from '../apps/mintea/lib/publicSupportContact.js';
import { configuredMinteaOrigin, httpsSiteOrigin, legacyMinteaOrigin } from '../apps/mintea/lib/siteUrl.js';

export { checkProductionClientTarget };

const vercelPublicSettings = [
  'EXPO_PUBLIC_SUPABASE_URL',
  'EXPO_PUBLIC_SUPABASE_ANON_KEY',
  'EXPO_PUBLIC_MINTEA_SITE_URL',
  'EXPO_PUBLIC_MINTEA_WEB_ORIGIN',
  'EXPO_PUBLIC_MINTEA_PUBLISHER_NAME',
  'EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL',
  'EXPO_PUBLIC_MINTEA_WEB_GOOGLE_SIGN_IN',
  'EXPO_PUBLIC_MINTEA_PLAID_WEB_OAUTH',
  'MINTEA_PLAID_IOS_TEAM_ID',
  'MINTEA_STORE_BUILD',
  'EAS_BUILD_PROFILE',
];
const publicPageRoutes = ['home', 'help', 'privacy', 'delete-account'];

function readPulledEnv(env) {
  let pulled;
  try {
    pulled = parseEnv(readFileSync('.vercel/.env.production.local', 'utf8'));
  } catch {
    throw new Error('Cannot read the pulled Vercel production environment. Run vercel pull for production before checking the artifact.');
  }
  // The pulled file can contain credentials and process settings. Keep those
  // out of the verification environment and reject ambiguous build inputs.
  const config = {};
  for (const name of vercelPublicSettings) {
    const fromProcess = env[name];
    const fromVercel = pulled[name];
    if (fromProcess !== undefined && fromVercel !== undefined && fromProcess !== fromVercel) {
      throw new Error(`${name} differs between the process and the pulled Vercel production environment. Align them before rebuilding.`);
    }
    if (fromVercel !== undefined || fromProcess !== undefined) config[name] = fromVercel ?? fromProcess;
  }
  return config;
}

function productionWebConfig(env, storeWeb) {
  const store = storeWeb ? checkStorePublicConfig(env) : null;
  const webOrigin = env.EXPO_PUBLIC_MINTEA_WEB_ORIGIN;
  if (webOrigin && !httpsSiteOrigin(webOrigin)) {
    throw new Error('Set EXPO_PUBLIC_MINTEA_WEB_ORIGIN to an HTTPS DNS origin without a port, path, query or fragment for production web.');
  }
  const publisherName = env.EXPO_PUBLIC_MINTEA_PUBLISHER_NAME;
  const email = env.EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL;
  const contact = store?.contact ?? validatePublicSupportContact({ publisherName, email });
  if ((publisherName || email) && !contact) {
    throw new Error('Set EXPO_PUBLIC_MINTEA_PUBLISHER_NAME and EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL together to a valid public publisher name and support email.');
  }
  return { origin: store?.origin ?? configuredMinteaOrigin(env.EXPO_PUBLIC_MINTEA_SITE_URL) ?? legacyMinteaOrigin, webOrigin, contact };
}

// A successful Metro export can still have raw Tailwind directives and no
// layout utilities. Check the CSS the browser loads, including offline demos.
function webStyleEntries(html) {
  const markup = html.replace(/<!--[\s\S]*?-->|<(script|style|noscript|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
  const files = [];
  for (const [tag] of markup.matchAll(/<link(?=[\s/>])(?:"[^"]*"|'[^']*'|[^"'>])*>/gi)) {
    const attributes = new Map();
    for (const [, name, double, single, bare] of tag.matchAll(/\s+([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
      const key = name.toLowerCase();
      if (!attributes.has(key)) attributes.set(key, (double ?? single ?? bare ?? '').trim());
    }
    if (attributes.get('rel')?.toLowerCase() !== 'stylesheet' || attributes.has('disabled')) continue;
    // Baseline utilities must work on phones and desktops in either theme.
    // Print and conditional links cannot establish that guarantee.
    const media = attributes.get('media')?.toLowerCase();
    if (media && !media.split(',').some((type) => /^(?:all|screen)$/.test(type.trim()))) continue;
    const file = attributes.get('href')?.match(/^\/?(_expo\/static\/css\/[\w.+-]+\.css)$/)?.[1];
    if (file && !file.includes('..')) files.push(file);
  }
  return files;
}

export function checkWebStyles(directory, html = readFileSync(join(directory, 'index.html'), 'utf8')) {
  const files = webStyleEntries(html);
  let css;
  try {
    css = files.map((file) => readFileSync(join(directory, file), 'utf8')).join('\n').replace(/\/\*[\s\S]*?\*\//g, '');
  } catch {
    throw new Error('The web export is missing a linked stylesheet.');
  }
  if (/@tailwind\b/i.test(css) || !/\.flex-row\s*\{[^}]*\bflex-direction:\s*row\b/.test(css) ||
      !/\.items-center\s*\{[^}]*\balign-items:\s*center\b/.test(css) ||
      !/\.rounded-full\s*\{[^}]*\bborder-radius:/.test(css)) {
    throw new Error('The web export is missing compiled Mintea styles. Rebuild with a fresh Metro cache.');
  }
  return files;
}

export function checkClientExport(platform, directory, env, { productionWeb = false, storeWeb = false } = {}) {
  if (!directory || !['web', 'ios', 'android'].includes(platform)) {
    throw new Error('Usage: node scripts/check-client-export.mjs <web|web-styles|ios|android|production-web|store-web> <export-directory> [--vercel-env] or production-target, store-target, store-contact, or store-site');
  }
  const url = env.EXPO_PUBLIC_SUPABASE_URL;
  const key = env.EXPO_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) throw new Error('Supply both public client values from the intended build environment.');
  assertPublicClient(env);
  const webConfig = platform === 'web' && (productionWeb || storeWeb) ? productionWebConfig(env, storeWeb) : null;
  // Check only the entry files this export actually loads. A previous output
  // left next to them must never make a different build pass.
  let files, styles;
  if (platform === 'web') {
    if (webConfig) checkIosAssociation(directory, env);
    const html = readFileSync(join(directory, 'index.html'), 'utf8');
    files = webEntries(html);
    styles = checkWebStyles(directory, html);
  } else {
    const metadata = JSON.parse(readFileSync(join(directory, 'metadata.json'), 'utf8'));
    const file = metadata.fileMetadata?.[platform]?.bundle;
    files = typeof file === 'string' && file.startsWith(`_expo/static/js/${platform}/`) &&
      /^[\w.+-]+\.(?:hbc|js)$/.test(file.slice(file.lastIndexOf('/') + 1)) &&
      !file.includes('..') ? [file] : [];
  }
  if (!files.length) throw new Error(`No ${platform} entry file was found.`);
  const entries = files.map((file) => readFileSync(join(directory, file)));
  if (!entries.some((entry) => entry.includes(url) && entry.includes(key))) {
    throw new Error(`The ${platform} export does not contain the expected public client configuration. Check the environment and rebuild.`);
  }
  const site = env.EXPO_PUBLIC_MINTEA_SITE_URL;
  if (site && !(platform === 'web' ? hasWebValue(entries, site) : entries.some((entry) => entry.includes(site)))) {
    throw new Error('The client is missing the configured Mintea website. Rebuild with the intended public origin.');
  }
  if (webConfig?.webOrigin && !hasWebValue(entries, webConfig.webOrigin)) {
    throw new Error('The client is missing the configured web return origin. Rebuild with the intended public origin.');
  }
  if (webConfig && (site || webConfig.webOrigin || webConfig.contact)) {
    checkWebPages(directory, env, files, styles, entries, webConfig);
  }
}

function webEntries(html) {
  return [...html.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<script\b[^>]*\ssrc=["']\/?(_expo\/static\/js\/web\/[\w.+-]+\.js)["']/gi)]
    .map((match) => match[1]);
}

// Check a complete string literal, not a prefix of an unrelated hostname or
// mailbox. Metro emits inline environment values using either quote style.
function hasWebValue(entries, expected) {
  const double = JSON.stringify(expected);
  const single = "'" + double.slice(1, -1).replace(/\\"/g, '"').replace(/'/g, "\\'") + "'";
  return entries.some((entry) => entry.includes(double) || entry.includes(single));
}

function publicPagePath(route) {
  return route === 'home' ? '/' : '/' + route;
}

function checkPublicPage(html, route, { origin, contact }) {
  const path = publicPagePath(route);
  const head = html.match(/<head\b[^>]*>([\s\S]*?)<\/head>/i)?.[1] ?? '';
  const canonical = head.match(/<link\b[^>]*\brel=["']canonical["'][^>]*>/gi) ?? [];
  if (canonical.length !== 1 || canonical[0] !== '<link rel="canonical" href="' + origin + path + '" />') {
    throw new Error('The ' + path + ' page has an unexpected canonical URL. Check the intended website.');
  }
  if (!contact) return;

  // Home and the resource pages use different landmarks and contact bylines.
  const home = route === 'home';
  const mainTag = home ? '<main class="mintea-resource">' :
    '<main class="mintea-resource" data-mintea-resource="' + route + '">';
  const pages = html.matchAll(/<noscript>([\s\S]*?)<\/noscript>/g);
  const fallback = [...pages].map(([, content]) => content).find((content) => content.includes(mainTag));
  const main = fallback?.split(mainTag)[1]?.split('</main>')[0];
  const section = home
    ? main?.match(/<section id="about"[^>]*>([\s\S]*?)<\/section>/)?.[1]
    : main?.match(/<section data-mintea-publisher-contact>([\s\S]*?)<\/section>/)?.[1];
  const publisher = escapeHtml(contact.publisher);
  const byline = home ? '<p data-mintea-publisher-contact>Mintea is operated by ' + publisher + '.</p>'
    : '<p>Published by ' + publisher + '</p>';
  const mailbox = '<a href="' + escapeHtml(contact.href) + '">' + escapeHtml(contact.email) + '</a>';
  if (!section?.includes(byline) || !section.includes(mailbox)) {
    throw new Error('The ' + path + ' page is missing the configured publisher or support email in its no-JavaScript content.');
  }
  return main;
}

function checkWebPages(directory, env, files, styles, entries, { origin, contact }) {
  if (contact && (!hasWebValue(entries, env.EXPO_PUBLIC_MINTEA_PUBLISHER_NAME) ||
      !hasWebValue(entries, env.EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL))) {
    throw new Error('The running web app is missing the configured publisher or support email. Rebuild the client.');
  }
  for (const route of publicPageRoutes) {
    const path = publicPagePath(route);
    let html;
    try {
      html = readFileSync(join(directory, 'static', 'resources', route + '.html'), 'utf8').replace(/<!--[\s\S]*?-->/g, '');
    } catch {
      throw new Error('The web export is missing or cannot read the ' + path + ' page.');
    }
    checkPublicPage(html, route, { origin, contact });
    if (webEntries(html).join('\n') !== files.join('\n') || webStyleEntries(html).join('\n') !== styles.join('\n')) {
      throw new Error('The ' + path + ' page does not load the expected web client.');
    }
  }
}

export async function checkPublishedStorePages(env, request = fetch) {
  const config = checkStorePublicConfig(env);
  const pages = await Promise.all(publicPageRoutes.map(async (route) => {
    const path = publicPagePath(route);
    const url = config.origin + path;
    let html;
    try {
      const response = await request(url, {
        redirect: 'error', cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer',
        headers: { Accept: 'text/html' }, signal: AbortSignal.timeout(10_000),
      });
      const type = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
      if (response.status !== 200 || response.redirected || (response.url && response.url !== url) || type !== 'text/html') {
        await response.body?.cancel();
        throw new Error('Unexpected page response.');
      }
      html = (await response.text()).replace(/<!--[\s\S]*?-->/g, '');
    } catch {
      // The response, redirect destination or network error may contain private data.
      throw new Error('The published ' + path + ' page must return HTTP 200 HTML directly from the approved website.');
    }
    const fallback = checkPublicPage(html, route, config);
    if (route === 'delete-account' && !/<a href="\/security\/delete-account">[^<]+<\/a>/.test(fallback ?? '')) {
      throw new Error('The published /delete-account page is missing the link to the browser deletion review.');
    }
    return { path, files: webEntries(html), styles: webStyleEntries(html) };
  }));

  const [home] = pages;
  for (const { path, files, styles } of pages) {
    if (!files.length || !styles.length || files.join('\n') !== home.files.join('\n') || styles.join('\n') !== home.styles.join('\n')) {
      throw new Error('The published ' + path + ' page does not load the same web client as Home.');
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , mode, directory, option, ...extra] = process.argv;
  try {
    if (option !== undefined && (mode !== 'production-web' || option !== '--vercel-env' || extra.length)) {
      throw new Error('Pass --vercel-env only after production-web and its export directory.');
    }
    const env = option === '--vercel-env' ? readPulledEnv(process.env) : process.env;
    const productionWeb = mode === 'production-web' || mode === 'store-web';
    if (mode === 'web-styles' && directory) {
      checkWebStyles(directory);
      console.log('Verified the compiled styles linked from the web export.');
    } else if (mode === 'store-target') {
      checkProductionClientTarget(env, { store: true });
      console.log('Verified the production Supabase target, custom site origin, and public publisher contact.');
    } else if (mode === 'production-target') {
      checkProductionClientTarget(env);
      console.log('Verified the production client targets the Supabase deployment project.');
    } else if (mode === 'store-contact') {
      checkStoreSupportContact(env);
      console.log('Verified the configured publisher name and support email.');
    } else if (mode === 'store-site' && directory === undefined) {
      await checkPublishedStorePages(env);
      console.log('Verified published Home, Help, Privacy, and Delete account pages.');
    } else {
      if (productionWeb) checkProductionClientTarget(env);
      const platform = productionWeb ? 'web' : mode;
      const storeWeb = mode === 'store-web' || (productionWeb && isStoreBuild(env));
      checkClientExport(platform, directory, env, { productionWeb, storeWeb });
      if (storeWeb) {
        console.log('Verified the publisher and support link on Home, Help, Privacy, and Delete account.');
      }
      console.log(`Verified ${platform} export against the intended public client configuration.`);
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
