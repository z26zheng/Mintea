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
const deletionReviewPath = '/security/delete-account';
const maximumPublicAssets = 24;
const publishedAssetTypes = {
  script: { label: 'JavaScript', file: /^\/_expo\/static\/js\/web\/[\w.+-]+\.js$/, accept: 'text/javascript, application/javascript',
    mime: /^(?:text|application)\/(?:java|ecma)script$/ },
  style: { label: 'CSS', file: /^\/_expo\/static\/css\/[\w.+-]+\.css$/, accept: 'text/css', mime: /^text\/css$/ },
};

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

function htmlAttributes(tag) {
  const attributes = new Map();
  for (const [, name, double, single, bare] of tag.matchAll(/\s+([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
    const key = name.toLowerCase();
    if (!attributes.has(key)) attributes.set(key, (double ?? single ?? bare ?? '').trim());
  }
  return attributes;
}

function baselineStylesheet(attributes) {
  if (attributes.get('rel')?.toLowerCase() !== 'stylesheet' || attributes.has('disabled')) return false;
  // Print and conditional links cannot establish the baseline layout.
  const media = attributes.get('media')?.toLowerCase();
  return !media || media.split(',').some((type) => /^(?:all|screen)$/.test(type.trim()));
}

// A successful Metro export can still have raw Tailwind directives and no
// layout utilities. Check the CSS the browser loads, including offline demos.
function webStyleEntries(html) {
  const files = [];
  for (const { tag, closing, attributes } of pageTags(html)) {
    if (tag !== 'link' || closing || !baselineStylesheet(attributes)) continue;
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
  const files = [];
  for (const { tag, closing, attributes } of pageTags(html)) {
    if (tag !== 'script' || closing) continue;
    const file = attributes.get('src')?.match(/^\/?(_expo\/static\/js\/web\/[\w.+-]+\.js)$/)?.[1];
    if (file && !file.includes('..')) files.push(file);
  }
  return files;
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

// Inspect the generated Expo markup without executing it. Read a complete tag
// (including quoted attributes) at a time. Script text, templates, comments
// and disabled-JavaScript content cannot supply normal page tags. Scan the
// contents of a real noscript separately when checking the accessible fallback.
function* pageTags(html, visibleOnly = false) {
  const tags = /<!--[\s\S]*?(?:-->|$)|<(\/?)([a-z][\w:-]*)(?=[\s/>])(?:"[^"]*"|'[^']*'|[^"'>])*>/gi;
  const hidden = [];
  for (let match = tags.exec(html); match; match = tags.exec(html)) {
    const tag = match[2]?.toLowerCase();
    if (!tag) continue;
    const closing = match[1] === '/';
    const raw = match[0];
    const attributes = htmlAttributes(raw);
    let fallback;
    const rawText = /^(?:noscript|script|style|textarea|title|iframe|xmp|noembed|noframes)$/.test(tag);
    if (!closing && rawText) {
      const close = new RegExp('</' + tag + '\\s*>', 'gi');
      close.lastIndex = tags.lastIndex;
      const end = close.exec(html);
      if (end && tag === 'noscript') fallback = html.slice(tags.lastIndex, end.index);
      tags.lastIndex = end ? close.lastIndex : html.length;
    } else if (!closing && tag === 'plaintext') {
      return;
    }
    // Attribute-hidden containers can still load scripts and styles. Exclude
    // their contents only when checking contact and deletion instructions.
    const invisible = visibleOnly && (attributes.has('hidden') || attributes.has('inert') ||
      attributes.get('aria-hidden')?.toLowerCase() === 'true');
    if (closing && hidden.length) {
      if (tag === hidden.at(-1)) hidden.pop();
      continue;
    }
    if (!closing && (tag === 'template' || hidden.length || invisible)) {
      if (!rawText && !/^(?:area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/.test(tag)) {
        hidden.push(tag);
      }
      continue;
    }
    yield { tag, closing, raw, attributes, index: match.index, fallback };
  }
}

function publicFallback(content, route, contact) {
  const home = route === 'home';
  const mainTag = home ? '<main class="mintea-resource">' :
    '<main class="mintea-resource" data-mintea-resource="' + route + '">';
  const publisher = escapeHtml(contact.publisher);
  const byline = home ? '<p data-mintea-publisher-contact>Mintea is operated by ' + publisher + '.</p>'
    : '<p>Published by ' + publisher + '</p>';
  const mailbox = '<a href="' + escapeHtml(contact.href) + '">' + escapeHtml(contact.email) + '</a>';
  let inMain = false, inContact = false, hasPublisher = false, hasEmail = false;
  let complete = false, deletionReview = false;
  for (const { tag, raw, attributes, index, closing } of pageTags(content, true)) {
    if (raw === mainTag) inMain = true;
    if (!inMain) continue;
    if (closing && tag === 'main') return complete ? { deletionReview } : null;
    if (tag === 'section') {
      if (closing && inContact && hasPublisher && hasEmail) complete = true;
      inContact = !closing && (home ? attributes.get('id') === 'about' : attributes.has('data-mintea-publisher-contact'));
      hasPublisher = hasEmail = false;
    }
    if (closing) continue;
    if (inContact && tag === 'p') hasPublisher ||= content.startsWith(byline, index);
    if (tag === 'a') {
      if (inContact) hasEmail ||= content.startsWith(mailbox, index);
      if (raw === `<a href="${deletionReviewPath}">`) {
        deletionReview ||= /^\s*[^<\s][^<]*<\/a>/.test(content.slice(index + raw.length));
      }
    }
  }
}

function checkPublicPage(html, route, { origin, contact }) {
  const path = publicPagePath(route);
  const canonical = [];
  let inHead = false, headClosed = false, fallback;
  for (const { tag, closing, raw, attributes, fallback: content } of pageTags(html, true)) {
    if (tag === 'head' && !headClosed) {
      inHead = !closing;
      headClosed = closing;
    }
    if (inHead && tag === 'link' && !closing && attributes.get('rel')?.toLowerCase().split(/\s+/).includes('canonical')) {
      canonical.push(raw);
    }
    if (headClosed && content && contact && !fallback) fallback = publicFallback(content, route, contact);
  }
  if (canonical.length !== 1 || canonical[0] !== '<link rel="canonical" href="' + origin + path + '" />') {
    throw new Error('The ' + path + ' page has an unexpected canonical URL. Check the intended website.');
  }
  if (contact && !fallback) {
    throw new Error('The ' + path + ' page is missing the configured publisher or support email in its no-JavaScript content.');
  }
  return fallback;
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
      html = readFileSync(join(directory, 'static', 'resources', route + '.html'), 'utf8');
    } catch {
      throw new Error('The web export is missing or cannot read the ' + path + ' page.');
    }
    checkPublicPage(html, route, { origin, contact });
    if (webEntries(html).join('\n') !== files.join('\n') || webStyleEntries(html).join('\n') !== styles.join('\n')) {
      throw new Error('The ' + path + ' page does not load the expected web client.');
    }
  }
}

function publishedAppEntries(html, pageUrl, path) {
  const counts = { script: 0, style: 0 };
  const entries = [];
  let hasScript = false;
  let hasStylesheet = false;
  for (const { tag, closing, attributes } of pageTags(html)) {
    if (closing || !['base', 'link', 'script'].includes(tag)) continue;
    if (tag === 'base' && attributes.has('href')) {
      throw new Error(`The published ${path} page changes the base URL for app assets.`);
    }
    const rel = attributes.get('rel')?.toLowerCase().split(/\s+/) ?? [];
    const preload = rel.includes('preload') ? attributes.get('as')?.toLowerCase() : undefined;
    const type = attributes.get('type')?.toLowerCase();
    let kind;
    let active = false;
    if ((tag === 'script' && attributes.has('src')) || (tag === 'link' && (rel.includes('modulepreload') || preload === 'script'))) {
      kind = 'script';
      active = tag === 'script' && !attributes.has('nomodule') &&
        (!type || type === 'module' || publishedAssetTypes.script.mime.test(type));
      hasScript ||= active;
    } else if (tag === 'link' && (rel.includes('stylesheet') || preload === 'style')) {
      kind = 'style';
      active = baselineStylesheet(attributes) && (!type || publishedAssetTypes.style.mime.test(type));
      hasStylesheet ||= active;
    } else continue;

    const label = `The published ${path} page’s ${publishedAssetTypes[kind].label} reference ${++counts[kind]}`;
    const reference = attributes.get(tag === 'script' ? 'src' : 'href');
    const target = reference && URL.parse(reference, pageUrl);
    if (!target || target.origin !== pageUrl.origin || !publishedAssetTypes[kind].file.test(target.pathname) ||
        ![target.pathname, target.pathname.slice(1), '.' + target.pathname, pageUrl.origin + target.pathname].includes(reference)) {
      throw new Error(`${label} must point to a same-origin Expo asset without credentials, a query, or a fragment.`);
    }
    entries.push({ url: target.href, kind, label, active });
    if (entries.length > maximumPublicAssets * 2) throw new Error(`The published ${path} page references too many app assets.`);
  }
  return { entries, hasScript, hasStylesheet };
}

function publishedRequestOptions(accept, signal, redirect = 'error') {
  return {
    redirect, cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer', headers: { Accept: accept }, signal,
  };
}

function publishedContentType(response) {
  return response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() ?? '';
}

async function readPublishedBody(response, limit, prefixOnly = false) {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let remaining = limit;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.length > remaining && !prefixOnly) throw new Error('Response exceeds the size limit.');
      text += decoder.decode(value.subarray(0, remaining), { stream: true });
      remaining -= value.length;
      if (prefixOnly && remaining <= 0) break;
    }
    return text + decoder.decode();
  } finally {
    void reader.cancel().catch(() => {});
  }
}

async function checkPublishedAsset({ url, kind, label }, request, signal) {
  const asset = publishedAssetTypes[kind];
  let response;
  try {
    // Use a regular GET so we test the response a browser would receive. Keep
    // redirects manual so a failed check never contacts another destination.
    response = await request(url, publishedRequestOptions(asset.accept, signal, 'manual'));
  } catch {
    throw new Error(`${label} could not be reached on the approved website.`);
  }
  let problem;
  const type = publishedContentType(response);
  if (response.redirected || (response.url && response.url !== url) || (response.status >= 300 && response.status < 400)) {
    problem = 'redirected away from its expected URL';
  } else if (response.status !== 200) {
    problem = `returned HTTP ${response.status}`;
  } else if (type === 'text/html' || type === 'application/xhtml+xml') {
    problem = `returned fallback HTML instead of ${asset.label}`;
  } else if (!asset.mime.test(type)) {
    problem = `did not return a ${asset.label} content type`;
  }
  if (problem) {
    void response.body?.cancel().catch(() => {});
    throw new Error(`${label} ${problem}.`);
  }
  let start;
  try {
    start = await readPublishedBody(response, 1024, true);
  } catch {
    throw new Error(`${label} could not be read on the approved website.`);
  }
  // Some static hosts attach the requested extension’s type to fallback HTML.
  if (/^\s*(?:<!--[\s\S]*?-->\s*)*<(?:!doctype\s|\?xml\s|[a-z][\w:-]*(?=[\s/>]))/i.test(start)) {
    throw new Error(`${label} returned fallback HTML instead of ${asset.label}.`);
  }
  if (!start.trim()) throw new Error(`${label} returned an empty response.`);
}

export async function checkPublishedStorePages(env, request = fetch) {
  const config = checkStorePublicConfig(env);
  const signal = AbortSignal.timeout(15_000);
  const pages = await Promise.all([...publicPageRoutes, deletionReviewPath].map(async (route) => {
    const deletionReview = route === deletionReviewPath;
    const path = deletionReview ? deletionReviewPath : publicPagePath(route);
    const pageUrl = new URL(path, config.origin);
    let html;
    try {
      const response = await request(pageUrl.href, publishedRequestOptions('text/html', signal));
      if (response.status !== 200 || response.redirected || (response.url && response.url !== pageUrl.href) || publishedContentType(response) !== 'text/html') {
        void response.body?.cancel().catch(() => {});
        throw new Error('Unexpected page response.');
      }
      html = await readPublishedBody(response, 512 * 1024);
    } catch {
      // The response, redirect destination or network error may contain private data.
      throw new Error('The published ' + path + ' page must return HTTP 200 HTML directly from the approved website.');
    }
    if (!deletionReview) {
      const fallback = checkPublicPage(html, route, config);
      if (route === 'delete-account' && !fallback?.deletionReview) {
        throw new Error('The published /delete-account page is missing the link to the browser deletion review.');
      }
    }
    // The signed-out response only needs the SPA shell. The client guards
    // the review and handles sign-in after loading at this exact address.
    const hasAppRoot = !deletionReview || Array.from(pageTags(html, true)).some(({ tag, closing, attributes }) =>
      tag === 'div' && !closing && attributes.get('id') === 'root');
    return { path, hasAppRoot, ...publishedAppEntries(html, pageUrl, path) };
  }));

  const [home] = pages;
  // A preload alone won't execute the entry point or apply the stylesheet.
  const signature = (entries) => entries.map(({ url, active }) => (active ? '+' : '-') + url).join('\n');
  const homeAssets = signature(home.entries);
  for (const { path, hasAppRoot, entries, hasScript, hasStylesheet } of pages) {
    if (!hasScript || !hasStylesheet || signature(entries) !== homeAssets) {
      throw new Error('The published ' + path + ' page does not load the same web client as Home.');
    }
    if (!hasAppRoot) {
      throw new Error('The published ' + path + ' page is missing the web app root.');
    }
  }
  const assets = new Map();
  for (const entry of home.entries) if (!assets.has(entry.url)) assets.set(entry.url, entry);
  if (assets.size > maximumPublicAssets) throw new Error('The published web client references too many distinct app assets.');
  await Promise.all([...assets.values()].map((entry) => checkPublishedAsset(entry, request, signal)));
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
      console.log('Verified published Home, Help, Privacy, and Delete account pages and their app assets.');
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
