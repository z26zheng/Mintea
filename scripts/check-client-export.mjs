#!/usr/bin/env node
// Use the same client environment as the export. Never print either value.
import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readFileSync, readdirSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs, parseEnv } from 'node:util';
import { assertPublicClient, checkProductionClientTarget, checkReleaseIdentity, checkStorePublicConfig, checkStoreSupportContact, isStoreBuild, nativeBillingKey } from './public-client.cjs';
import { createRequire } from 'node:module';
import { landingImagePins, maximumLandingImageBytes } from './landing-webp.mjs';
import { authActionFile, authActionHtml, authActionPath, authActionUrl } from './auth-email-action.mjs';
import { optionalEmailWithdrawalHtml } from './optional-email-withdrawal-page.mjs';
import { emailWithdrawalPageFile, emailWithdrawalPagePath } from '../supabase/functions/_shared/withdrawalPaths.mjs';
import { publicSupportEmail as withdrawalSupport } from '../supabase/functions/_shared/publicSender.mjs';
import project from './production-supabase.json' with { type: 'json' };
import { checkIosAssociation } from './plaid-ios-association.mjs';
import { configuredPlaidIosLink, PLAID_IOS_CALLBACK_PATH } from './plaid-ios-link.cjs';
import appConfig from '../apps/mintea/app.json' with { type: 'json' };
import releaseIdentity from './production-identity.json' with { type: 'json' };
import { validatePublicSupportContact } from '../apps/mintea/lib/publicSupportContact.js';
import {
  canonicalMinteaOrigin, configuredMinteaOrigin, httpsSiteOrigin, legacyMinteaOrigin, publishedMinteaOrigin,
} from '../apps/mintea/lib/siteUrl.js';

export { checkProductionClientTarget };

export const vercelPublicSettings = [
  'EXPO_PUBLIC_SUPABASE_URL',
  'EXPO_PUBLIC_SUPABASE_ANON_KEY',
  'EXPO_PUBLIC_MINTEA_SITE_URL',
  'EXPO_PUBLIC_MINTEA_WEB_ORIGIN',
  'EXPO_PUBLIC_MINTEA_PUBLISHER_NAME',
  'EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL',
  'EXPO_PUBLIC_MINTEA_WEB_GOOGLE_SIGN_IN',
  'EXPO_PUBLIC_MINTEA_PLAID_WEB_OAUTH',
  'EXPO_PUBLIC_MINTEA_CONNECT',
  'MINTEA_PLAID_IOS_TEAM_ID',
  'MINTEA_STORE_BUILD',
  'EAS_BUILD_PROFILE',
];
// Match the published titles from inject-web-metadata.mjs. Keep the pre-install
// target checks independent of the Expo app and its TypeScript dependencies.
const publicPageTitles = {
  home: 'Mintea — Free budgeting and personal finance',
  help: 'Help · Mintea',
  privacy: 'Privacy policy · Mintea',
  terms: 'Connect terms · Mintea',
  'delete-account': 'Delete your Mintea account · Mintea',
};
const publicPageRoutes = Object.keys(publicPageTitles);
const deletionReviewPath = '/security/delete-account';
const connectReturnPath = '/settings';
const connectReturn = connectReturnPath + '?section=profile&task=household-plan';
const officialStoreOrigin = releaseIdentity.origin;
// This selection changes only through a reviewed revision. Build inputs,
// including the Vercel production environment, must agree with that revision.
if (!['email-only', 'email-and-google'].includes(releaseIdentity.webSignIn)) {
  throw new Error('Check the approved website sign-in policy in production-identity.json.');
}
export const webGoogleRequired = releaseIdentity.webSignIn === 'email-and-google';
// The promotion job has no copy of the Vercel environment. Verify the
// standalone document independently against the approved public destination.
const withdrawalProject = `https://${project.projectRef}.supabase.co`;
// Probe the client destination and both shapes of a provider return.
// All parameters are constants without a real session or verifier. Never
// execute the resulting page or send a request to an identity provider.
const testAttempt = '00000000-0000-4000-8000-000000000000';
const authDestinations = [
  '/auth/callback?flow=signup&attempt=mail.' + testAttempt,
  '/auth/callback?flow=oauth&attempt=' + testAttempt,
  '/reset-password?flow=recovery&attempt=mail.' + testAttempt,
  '/reset-password?flow=recovery&attempt=signed-in.' + testAttempt,
  '/auth/email-change',
];
const legacyHomeReturns = [
  '/?code=mintea-static-check',
  '/?error=access_denied',
  '/?error_code=otp_expired',
  '/?error_description=mintea-static-check',
  '/?access_token=mintea-static-check',
  '/?refresh_token=mintea-static-check',
  '/?provider_token=mintea-static-check',
  '/?provider_refresh_token=mintea-static-check',
];
const publishedReturns = authDestinations.flatMap((path) => {
  const joiner = path.includes('?') ? '&' : '?';
  return [path, path + joiner + 'code=mintea-static-check', path + joiner + 'error=access_denied'];
}).concat([
  ...legacyHomeReturns,
  '/family/accept',
  '/sign-in',
  '/verify-mfa',
  '/link/oauth?oauth_state_id=mintea-static-check',
  connectReturn,
]);
const maximumEntryBytes = 24 * 1024 * 1024;
const maximumPublicAssets = 24;
// The hero image and both sizes of the closing scene must work without motion.
const requiredLandingImages = Object.entries(landingImagePins);
const releaseAttribute = 'data-mintea-revision';
const fullRevision = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const entryIntegrity = /^sha256-[a-zA-Z0-9+/]{43}=$/;
const storeSiteUsage = 'store-site [--revision <full-git-sha>] [--ios-bank-return]';
const publishedRevisionPages = [
  ...publicPageRoutes.map((route) => ({ path: publicPagePath(route), route, file: `static/resources/${route}.html` })),
  ...['/sign-in', '/verify-mfa', '/auth/callback', '/reset-password', '/auth/email-change',
    '/family/accept', '/link/oauth', PLAID_IOS_CALLBACK_PATH, connectReturnPath]
    .map((path) => ({ path, file: 'index.html', privateReturn: true })),
  { path: deletionReviewPath, file: 'index.html' },
];
// Bare paths are already covered by the manifest. Probe the submitted and
// returned query variants too, using the same built document for each path.
const promotionPages = [
  ...publishedRevisionPages,
  ...publishedReturns.filter((path) => path.includes('?')).map((path) => ({
    path, route: path.startsWith('/?') ? 'home' : undefined, privateReturn: true,
  })),
];
const publishedAssetTypes = {
  script: { label: 'JavaScript', file: /^\/_expo\/static\/js\/web\/[\w.+-]+\.js$/, accept: 'text/javascript, application/javascript',
    mime: /^(?:(?:text|application)\/(?:x-)?(?:java|ecma)script|text\/(?:javascript1\.[0-5]|jscript|livescript))$/ },
  style: { label: 'CSS', file: /^\/_expo\/static\/css\/[\w.+-]+\.css$/, accept: 'text/css', mime: /^text\/css$/ },
  landingImage: { label: 'WebP image', accept: 'image/webp', mime: /^image\/webp$/ },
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

// Verify the public byline against the same independent record as the signed
// apps. Read repository identity from the runner, never from the pulled file.
function checkProductionWebsite(env, runner) {
  const repository = 'z26zheng/mintea';
  const projectHost = runner.VERCEL_PROJECT_PRODUCTION_URL?.toLowerCase();
  // A separate Vercel project can deploy this public repository unchanged.
  // The production hostname identifies that project when available, while
  // the official GitHub promotion always checks the repository independently.
  const linkedProject = projectHost
    ? [officialStoreOrigin, legacyMinteaOrigin].includes('https://' + projectHost)
    : [runner.VERCEL_GIT_REPO_OWNER, runner.VERCEL_GIT_REPO_SLUG].join('/').toLowerCase() === repository;
  const officialDeployment = runner.VERCEL_ENV === 'production' &&
    (runner.GITHUB_REPOSITORY?.toLowerCase() === repository || linkedProject);
  const origin = env.EXPO_PUBLIC_MINTEA_SITE_URL?.replace(/\/$/, '');
  if (!officialDeployment && configuredMinteaOrigin(env.EXPO_PUBLIC_MINTEA_SITE_URL) !== officialStoreOrigin) return;
  if (origin !== officialStoreOrigin) {
    throw new Error('Set EXPO_PUBLIC_MINTEA_SITE_URL to the approved Mintea domain before publishing this site.');
  }
  if (env.MINTEA_STORE_BUILD && !['0', '1'].includes(env.MINTEA_STORE_BUILD)) {
    throw new Error('Use 1 for MINTEA_STORE_BUILD on a store release, or 0 for a personal site.');
  }
  // Account security mail sends signed-out readers to Help on this site.
  if (!validatePublicSupportContact({
    publisherName: env.EXPO_PUBLIC_MINTEA_PUBLISHER_NAME,
    email: env.EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL,
  })) {
    throw new Error('The canonical Mintea site requires a valid public publisher name and support email. Set EXPO_PUBLIC_MINTEA_PUBLISHER_NAME and EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL.');
  }
  const identity = checkReleaseIdentity(env);
  requireApprovedWebSignIn(env);
  return identity;
}

function requireApprovedWebSignIn(env) {
  if (webGoogleRequired) {
    if (env.EXPO_PUBLIC_MINTEA_WEB_GOOGLE_SIGN_IN !== 'true') {
      throw new Error('Set EXPO_PUBLIC_MINTEA_WEB_GOOGLE_SIGN_IN to true for the approved Google web release.');
    }
    const origin = env.EXPO_PUBLIC_MINTEA_WEB_ORIGIN;
    if (origin && ![canonicalMinteaOrigin, legacyMinteaOrigin].includes(httpsSiteOrigin(origin))) {
      throw new Error('Use an approved Mintea origin for the Google web release.');
    }
  } else if (env.EXPO_PUBLIC_MINTEA_WEB_GOOGLE_SIGN_IN !== 'false') {
    throw new Error('Verify recovery for existing Google accounts before setting EXPO_PUBLIC_MINTEA_WEB_GOOGLE_SIGN_IN to false for this release.');
  }
}

function checkApprovedWebEntry(entries) {
  const google = hasWebValue(entries, 'mintea-web-google-v1');
  const emailOnly = hasWebValue(entries, 'mintea-email-only-v1');
  if (google === emailOnly || google !== webGoogleRequired) {
    throw new Error('The active web client must have ' + releaseIdentity.webSignIn + ' sign-in for this release. Rebuild and verify returning access.');
  }
}

function productionWebConfig(env, storeWeb) {
  const store = storeWeb ? checkReleaseIdentity(env) : null;
  if (store) requireApprovedWebSignIn(env);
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
  return { origin: store?.origin ?? publishedMinteaOrigin(env.EXPO_PUBLIC_MINTEA_SITE_URL ?? ''), webOrigin, contact };
}

export function checkProductionWebSettings(env) {
  const storeWeb = isStoreBuild(env);
  checkProductionClientTarget(env);
  if (!storeWeb) checkProductionWebsite(env, env);
  productionWebConfig(env, storeWeb);
}

function baselineStylesheet(attributes) {
  const rel = linkRelations(attributes);
  if (!rel.includes('stylesheet') || rel.includes('alternate') || attributes.has('disabled')) return false;
  const type = attributes.get('type')?.trim().toLowerCase();
  if (type && !publishedAssetTypes.style.mime.test(type)) return false;
  // Print and conditional links cannot establish the baseline layout.
  const media = attributes.get('media')?.trim().toLowerCase();
  return !media || media.split(',').some((type) => /^(?:all|screen)$/.test(type.trim()));
}

function linkRelations(attributes) {
  return attributes.get('rel')?.toLowerCase().split(/[\t\n\f\r ]+/) ?? [];
}

function executableScript(attributes) {
  // With no type attribute, HTML uses text/<language> for nonempty legacy
  // language values. An explicit type (including the empty string) wins.
  const language = attributes.get('language');
  const explicit = attributes.get('type');
  const type = explicit === undefined ? (language ? 'text/' + language.toLowerCase() : 'text/javascript')
    : explicit === '' ? 'text/javascript' : explicit.trim().toLowerCase();
  return !attributes.has('nomodule') && (type === 'module' || publishedAssetTypes.script.mime.test(type));
}

// A successful Metro export can still have raw Tailwind directives and no
// layout utilities. Check the CSS the browser loads, including offline demos.
function webStyleEntries(html) {
  const files = [];
  for (const { tag, attributes } of htmlElements(parsePage(html))) {
    if (tag !== 'link' || !baselineStylesheet(attributes)) continue;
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
    throw new Error(`Usage: node scripts/check-client-export.mjs <web|web-styles|demo-web|ios|android|production-web|built-web-revision|store-web> <export-directory> [--vercel-env], production-web-revision <full-git-sha>, production-target, store-target, store-contact, or ${storeSiteUsage}`);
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
  if (platform !== 'web') {
    const billingKey = nativeBillingKey(env, platform);
    if (billingKey && !entries.some(entry => entry.includes(billingKey))) {
      throw new Error(`The ${platform} export is missing the configured RevenueCat public app key.`);
    }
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
  for (const { tag, attributes } of htmlElements(parsePage(html))) {
    if (tag !== 'script' || !executableScript(attributes)) continue;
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

// The deploy job checks its target before installing project dependencies.
// Load the parser only for web artifacts and the public store-site check.
const require = createRequire(import.meta.url);
function parsePage(html, scriptingEnabled = true, sourceCodeLocationInfo = false) {
  return require('parse5').parse(html, { scriptingEnabled, sourceCodeLocationInfo });
}

// These elements hide descendants or render them as fallback content in
// supported browsers. Canvas fallback is visible with scripting disabled.
const fallbackContainers = new Set(['audio', 'video', 'object', 'datalist', 'meter', 'progress', 'select']);

function unavailableMarkup(tag, attributes, mount = false) {
  const style = attributes.get('style');
  // The public resource copy is unstyled. A viewport minimum on the Expo
  // container is harmless. Other inline rules would require CSS evaluation.
  const sizedMount = mount && /^min-height\s*:\s*100vh\s*;?$/i.test(style?.trim() ?? '');
  return fallbackContainers.has(tag) || attributes.has('hidden') || attributes.has('inert') ||
    (style !== undefined && !sizedMount) || attributes.has('popover') ||
    attributes.get('aria-hidden')?.trim().toLowerCase() === 'true' ||
    ((tag === 'dialog' || tag === 'details') && !attributes.has('open'));
}

const htmlNamespace = 'http://www.w3.org/1999/xhtml';

function hasUsableAppRoot(document) {
  // Expo uses getElementById. A hidden or foreign element with the same ID
  // can intercept the mount even if another, visible div follows it.
  // Template contents live in a separate fragment outside childNodes.
  const stack = [document];
  let mount;
  while (stack.length) {
    const node = stack.pop();
    if (node.attrs?.some(({ name, value, namespace }) => !namespace && name === 'id' && value === 'root')) {
      if (mount || node.tagName !== 'div') return false;
      mount = node;
    }
    for (const child of node.childNodes ?? []) stack.push(child);
  }
  if (!mount) return false;
  for (let node = mount; node?.tagName; node = node.parentNode) {
    if (node.namespaceURI !== htmlNamespace || node.tagName === 'canvas' || unavailableMarkup(node.tagName,
      new Map(node.attrs.map(({ name, value }) => [name, value])), node === mount)) return false;
  }
  return true;
}

function* htmlElements(root, visibleOnly = false) {
  const stack = [...root.childNodes].reverse();
  while (stack.length) {
    const node = stack.pop();
    if (!node.tagName) continue;
    const html = node.namespaceURI === htmlNamespace;
    const tag = node.tagName;
    const attributes = new Map(node.attrs.map(({ name, value }) => [name, value]));
    // The generated instructions are plain HTML with a style block. Exclude
    // foreign subtrees (including nested foreignObject HTML), media fallback
    // and containers whose visibility would require CSS or user interaction.
    if (html && tag === 'template') continue;
    if (visibleOnly && (!html || unavailableMarkup(tag, attributes))) continue;
    if (html) yield { node, tag, attributes };
    for (let i = node.childNodes.length - 1; i >= 0; i--) stack.push(node.childNodes[i]);
  }
}

function exactText(node) {
  const [child] = node.childNodes;
  return node.childNodes.length === 1 && child.nodeName === '#text' ? child.value : '';
}

function publicFallback(fallback, route, contact) {
  const home = route === 'home';
  const byline = home ? 'Mintea is operated by ' + contact.publisher + '.' : 'Published by ' + contact.publisher;
  for (const { node: main, tag, attributes } of htmlElements(fallback, true)) {
    if (tag !== 'main' || attributes.get('class') !== 'mintea-resource' ||
        attributes.get('data-mintea-resource') !== (home ? undefined : route)) continue;
    let complete = false, deletionReview = false;
    for (const element of htmlElements(main, true)) {
      if (element.tag === 'a' && element.attributes.get('href') === deletionReviewPath &&
          !element.attributes.has('download') && exactText(element.node).trim()) {
        deletionReview = true;
      }
      if (element.tag !== 'section' || !(home ? element.attributes.get('id') === 'about' :
          element.attributes.has('data-mintea-publisher-contact'))) continue;
      let hasPublisher = false, hasEmail = false;
      for (const child of htmlElements(element.node, true)) {
        if (child.tag === 'p' && (!home || child.attributes.has('data-mintea-publisher-contact'))) {
          hasPublisher ||= exactText(child.node) === byline;
        }
        if (child.tag === 'a' && child.attributes.get('href') === contact.href) {
          hasEmail ||= exactText(child.node) === contact.email;
        }
      }
      complete ||= hasPublisher && hasEmail;
    }
    if (complete) return { deletionReview };
  }
}

function checkPublicPageMetadata(document, path, title) {
  const html = document.childNodes.find((node) => node.tagName === 'html');
  const head = html.childNodes.find((node) => node.tagName === 'head');
  const titles = head.childNodes.filter((node) => node.tagName === 'title');
  if (titles.length !== 1 || exactText(titles[0]) !== title) {
    throw new Error(`The ${path} page must have one tab title matching the Mintea public page.`);
  }
  const meta = head.childNodes.filter((node) => node.tagName === 'meta')
    .map((node) => new Map(node.attrs.map(({ name, value }) => [name, value])));
  const marker = (entry, attr) => entry.get(attr)?.trim().toLowerCase();
  for (const [attr, key, expected] of [
    ['name', 'application-name', appConfig.expo.name],
    ['name', 'apple-mobile-web-app-title', appConfig.expo.name],
    ['property', 'og:site_name', appConfig.expo.name],
    ['property', 'og:title', title],
    ['name', 'twitter:title', title],
  ]) {
    const matches = meta.filter((entry) => marker(entry, 'property') === key || marker(entry, 'name') === key);
    if (matches.length !== 1 || marker(matches[0], attr) !== key || matches[0].get('content') !== expected) {
      throw new Error(`The ${path} page must have one ${key} value matching the Mintea public page.`);
    }
  }
}

function checkPublicPage(html, route, { origin, contact }) {
  const path = publicPagePath(route);
  // With scripting disabled the browser parses body noscript as markup.
  // The separate script-enabled parse below sees that fallback as text.
  const document = parsePage(html, false);
  const canonical = [];
  let fallback;
  let markers = 0;
  let mailLinks = 0;
  let bylines = 0;
  for (const { node, tag, attributes } of htmlElements(document, true)) {
    if (attributes.has('data-mintea-publisher-contact')) markers++;
    if (tag === 'a' && /^mailto:/i.test(attributes.get('href')?.trim() ?? '')) mailLinks++;
    if (tag === 'p' && /^(?:Published by |Mintea is operated by )/.test(exactText(node).trim())) bylines++;
    if (tag === 'link' && node.parentNode.tagName === 'head' && linkRelations(attributes).includes('canonical')) {
      canonical.push(attributes.get('href'));
    }
    if (tag === 'noscript' && node.parentNode.tagName !== 'head' && contact && !fallback) {
      fallback = publicFallback(node, route, contact);
    }
  }
  if (canonical.length !== 1 || canonical[0] !== origin + path) {
    throw new Error('The ' + path + ' page has an unexpected canonical URL. Check the intended website.');
  }
  if (contact && (!fallback || markers !== 1 || mailLinks !== 1 || bylines !== 1)) {
    throw new Error('The ' + path + ' page must have exactly one configured publisher and support email in its no-JavaScript content.');
  }
  if (!contact && (markers || mailLinks || bylines)) {
    throw new Error('The ' + path + ' page still contains a publisher or support contact. Rebuild the personal site.');
  }
  if (contact && route === 'delete-account' && (!fallback.deletionReview ||
      [...htmlElements(document)].some(({ tag, attributes }) => tag === 'base' && attributes.has('href')))) {
    throw new Error(`The ${path} page is missing a direct link to the browser deletion review.`);
  }
  checkPublicPageMetadata(document, path, publicPageTitles[route]);
}

function checkSiteMode(entries, expectPublisher) {
  const personal = hasWebValue(entries, 'mintea-personal-site-v1');
  const publisher = hasWebValue(entries, 'mintea-publisher-site-v1');
  if (personal === publisher || publisher !== expectPublisher) {
    throw new Error('The web client does not match the intended personal or publisher site. Rebuild the client.');
  }
}

function checkWebPages(directory, env, files, styles, entries, { origin, contact }) {
  if (origin === officialStoreOrigin) {
    checkSiteMode(entries, Boolean(contact));
    if (contact && httpsSiteOrigin(env.EXPO_PUBLIC_SUPABASE_URL) === withdrawalProject) {
      requireApprovedWebSignIn(env);
      checkApprovedWebEntry(entries);
    }
  }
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

function publishedAppEntries(document, pageUrl, page) {
  const counts = { script: 0, style: 0 };
  const entries = [];
  let hasScript = false;
  let hasStylesheet = false;
  for (const { node, tag, attributes } of htmlElements(document)) {
    if (!['base', 'link', 'script'].includes(tag)) continue;
    if (tag === 'base' && attributes.has('href')) {
      throw new Error(`The published ${page} page changes the base URL for app assets.`);
    }
    const rel = linkRelations(attributes);
    const preload = rel.includes('preload') ? attributes.get('as')?.toLowerCase() : undefined;
    let kind;
    let active = false;
    if ((tag === 'script' && attributes.has('src')) || (tag === 'link' && (rel.includes('modulepreload') || preload === 'script'))) {
      kind = 'script';
      active = tag === 'script' && executableScript(attributes);
      hasScript ||= active;
    } else if (tag === 'link' && (rel.includes('stylesheet') || preload === 'style')) {
      kind = 'style';
      active = baselineStylesheet(attributes);
      hasStylesheet ||= active;
    } else continue;

    const label = `The published ${page} page’s ${publishedAssetTypes[kind].label} reference ${++counts[kind]}`;
    const reference = attributes.get(tag === 'script' ? 'src' : 'href');
    const target = reference && URL.parse(reference, pageUrl);
    if (!target || target.origin !== pageUrl.origin || !publishedAssetTypes[kind].file.test(target.pathname) ||
        ![target.pathname, target.pathname.slice(1), '.' + target.pathname, pageUrl.origin + target.pathname].includes(reference)) {
      throw new Error(`${label} must point to a same-origin Expo asset without credentials, a query, or a fragment.`);
    }
    entries.push({ url: target.href, kind, label, active, attributes, startTag: node.sourceCodeLocation?.startTag });
    if (entries.length > maximumPublicAssets * 2) throw new Error(`The published ${page} page references too many app assets.`);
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

async function readPublishedBody(response, limit, prefixOnly = false, budget, hash) {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let remaining = limit;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      // Count bytes after transport decompression. Share a ceiling among
      // active assets of the same type, including parallel and chunked responses.
      if (budget) {
        if (value.byteLength > budget.remaining) throw new Error('App assets exceed the combined size limit.');
        budget.remaining -= value.byteLength;
      }
      if (value.length > remaining && !prefixOnly) throw new Error('Response exceeds the size limit.');
      hash?.update(value);
      text += decoder.decode(value.subarray(0, remaining), { stream: true });
      remaining -= value.length;
      if (prefixOnly && remaining <= 0) break;
    }
    return text + decoder.decode();
  } finally {
    void reader.cancel().catch(() => {});
  }
}

async function readPublishedLandingImage(response) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Missing image response body.');
  try {
    const declared = response.headers.get('content-length');
    if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > maximumLandingImageBytes)) {
      throw new Error('Image exceeds the size limit.');
    }
    const bytes = Buffer.allocUnsafe(maximumLandingImageBytes);
    let length = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return bytes.subarray(0, length);
      if (value.byteLength > bytes.length - length) throw new Error('Image exceeds the size limit.');
      bytes.set(value, length);
      length += value.byteLength;
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
}

async function checkPublishedAsset({ url, kind, label, active, integrity }, request, signal, budget) {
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
  if (kind === 'landingImage') {
    let bytes;
    try {
      bytes = await readPublishedLandingImage(response);
    } catch {
      throw new Error(`${label} could not be read within the landing image size limit.`);
    }
    if (assetIntegrity(bytes) !== integrity) {
      throw new Error(`${label} does not match the pinned, complete static WebP image.`);
    }
    return;
  }
  const executed = kind === 'script' && active;
  const hash = integrity ? createHash('sha256') : undefined;
  let source;
  try {
    source = executed || hash ? await readPublishedBody(response, maximumEntryBytes, false, budget, hash)
      : await readPublishedBody(response, 1024, true);
  } catch {
    throw new Error(`${label} could not be read on the approved website.`);
  }
  // Some static hosts attach the requested extension’s type to fallback HTML.
  if (/^\s*(?:<!--[\s\S]*?-->\s*)*<(?:!doctype\s|\?xml\s|[a-z][\w:-]*(?=[\s/>]))/i.test(source)) {
    throw new Error(`${label} returned fallback HTML instead of ${asset.label}.`);
  }
  if (!source.trim()) throw new Error(`${label} returned an empty response.`);
  if (hash && integrity !== 'sha256-' + hash.digest('base64')) {
    if (kind === 'style') throw new Error(`${label} does not match the verified prebuilt stylesheet.`);
    throw new Error(`${label} does not match the entry integrity in the served page.`);
  }
  return executed ? source : undefined;
}

function requireFullWebRevision(revision) {
  if (typeof revision !== 'string' || !fullRevision.test(revision)) {
    throw new Error('Supply the approved full Git SHA for the production web release.');
  }
  return revision;
}

function webBuildRevision(env) {
  const revision = requireFullWebRevision(env.VERCEL_GIT_COMMIT_SHA || env.GITHUB_SHA);
  if (env.GITHUB_SHA && env.GITHUB_SHA !== revision) {
    throw new Error('The Vercel and GitHub SHAs disagree. Rebuild the approved revision.');
  }
  return revision;
}

function activeWebRevisionAssets(html, pageUrl, page, withLocations = false) {
  const document = parsePage(html, true, withLocations);
  const { entries } = publishedAppEntries(document, pageUrl, page);
  const scripts = entries.filter(({ kind, active }) => kind === 'script' && active);
  if (!scripts.length || scripts.length > maximumPublicAssets || !hasUsableAppRoot(document)) {
    throw new Error(`The ${page} page must have a usable app root and a linked Expo web entry.`);
  }
  const styles = entries.filter(({ kind, active }) => kind === 'style' && active);
  return { scripts, styles };
}

function builtWebAssetIntegrity(directory, { url }) {
  const file = new URL(url).pathname.slice(1);
  return assetIntegrity(readFileSync(join(directory, file)));
}

function assetIntegrity(bytes) {
  return 'sha256-' + createHash('sha256').update(bytes).digest('base64');
}

function builtLandingImageIntegrity(directory, path, expectedIntegrity) {
  let fd;
  try {
    fd = openSync(join(directory, path.slice(1)), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = fstatSync(fd);
    if (!info.isFile() || info.size > maximumLandingImageBytes) throw new Error('Image exceeds the size limit.');
    const buffer = Buffer.allocUnsafe(info.size + 1);
    let length = 0;
    while (length < buffer.length) {
      const read = readSync(fd, buffer, length, buffer.length - length, null);
      if (!read) break;
      length += read;
    }
    const integrity = assetIntegrity(buffer.subarray(0, length));
    if (length !== info.size || integrity !== expectedIntegrity) throw new Error('Unexpected image bytes.');
    return integrity;
  } catch {
    throw new Error(`The built landing image ${path} must match the pinned, complete static WebP within the size limit.`);
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

// Put the revision and browser-enforced integrity on the executing script.
// The generated public pages inherit these tags from the same Expo index.
export function stampWebRelease(html, directory, env) {
  const revision = webBuildRevision(env);
  const { scripts } = activeWebRevisionAssets(html, new URL(canonicalMinteaOrigin), 'production index', true);
  for (const entry of scripts.toSorted((left, right) => right.startTag?.startOffset - left.startTag?.startOffset)) {
    if (!entry.startTag || entry.attributes.has(releaseAttribute) || entry.attributes.has('integrity')) {
      throw new Error('The production index already sets script integrity or revision. Rebuild the Expo export.');
    }
    const offset = entry.startTag.startOffset + '<script'.length;
    const integrity = builtWebAssetIntegrity(directory, entry);
    html = html.slice(0, offset) + ` ${releaseAttribute}="${revision}" integrity="${integrity}"` + html.slice(offset);
  }
  return html;
}

function checkWebEntryRevision(entry, revision) {
  const { attributes, label } = entry;
  if (attributes.get(releaseAttribute) !== revision) {
    throw new Error(`${label} does not declare the approved revision ${revision}. Confirm the production alias targets that build.`);
  }
  const integrity = attributes.get('integrity') ?? '';
  if (!entryIntegrity.test(integrity)) throw new Error(`${label} is missing its release entry integrity.`);
  return { ...entry, integrity };
}

function checkedWebRevisionAssets(html, pageUrl, page, revision) {
  const { scripts, styles } = activeWebRevisionAssets(html, pageUrl, page);
  if (!styles.length) throw new Error(`The ${page} page must link a baseline Expo stylesheet.`);
  return { scripts: scripts.map((entry) => checkWebEntryRevision(entry, revision)), styles };
}

function webEntryManifest(entries) {
  return entries.map(({ url, integrity }) => [new URL(url).pathname, integrity]);
}

function publicPageFingerprint(html, route, page) {
  const document = parsePage(html, false);
  checkPublicPageMetadata(document, page, publicPageTitles[route]);
  const metadata = [];
  const fallbacks = [];
  for (const { node, tag, attributes } of htmlElements(document, true)) {
    if (node.parentNode.tagName === 'head' && (tag === 'title' || tag === 'meta' ||
        (tag === 'link' && linkRelations(attributes).includes('canonical')))) metadata.push(node);
    if (tag === 'noscript' && [...htmlElements(node, true)].some((element) =>
      element.tag === 'main' && element.attributes.get('class') === 'mintea-resource' &&
      element.attributes.get('data-mintea-resource') === (route === 'home' ? undefined : route))) fallbacks.push(node);
  }
  if (fallbacks.length !== 1) throw new Error(`The ${page} page must have one public no-JavaScript fallback.`);
  // The build determines the text, links and optional publisher contact. Hash
  // the parsed markup so verification never needs to publish those settings.
  const { serializeOuter } = require('parse5');
  return createHash('sha256').update(JSON.stringify([...metadata, ...fallbacks].map((node) => serializeOuter(node)))).digest('hex');
}

// Match emitted values, not references to environment variables or public
// service names. Expo can retain those references in an unconfigured bundle.
const demoProviderSettings = [
  /\bsb_(?:publishable|secret)_[A-Za-z0-9_-]{8,}/,
  /https?:\/\/[a-z0-9]{20}\.supabase\.co\b/i,
  /\b(?:access|link|public)-(?:sandbox|development|production)-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/i,
  /\b[0-9][\w-]*\.apps\.googleusercontent\.com\b/,
  /\bAIza[A-Za-z0-9_-]{35}\b/,
  /\b(?:appl|goog)_[A-Za-z0-9_-]+/,
  /\b(?:nativeSimplefin|iosGoogleAndApple|androidGoogle)["']?\s*:\s*(?:true|!0)(?=[\s,}])/,
  /\b(?:nativePushProjectId|plaidIosLink)["']?\s*:\s*["'][^"']+/,
];
const demoPrivateDestinations = new Set([
  '/dashboard', '/accounts', '/import', '/settings', '/forgot-password',
  ...publishedRevisionPages.filter(({ privateReturn }) => privateReturn).map(({ path }) => path),
  deletionReviewPath,
]);

function hasDemoProviderSettings(source) {
  if (demoProviderSettings.some((pattern) => pattern.test(source))) return true;
  // Supabase's legacy credentials and user sessions are JWTs. Inspect the
  // role to avoid treating arbitrary dotted asset names as credentials.
  for (const [, payload] of source.matchAll(/\beyJ[A-Za-z0-9_-]+\.(eyJ[A-Za-z0-9_-]+)\.[A-Za-z0-9_-]+/g)) {
    try {
      const { role } = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
      if (['anon', 'authenticated', 'service_role'].includes(role)) return true;
    } catch { /* Not a Supabase JWT. */ }
  }
  return false;
}

export function checkDemoWebFiles(directory) {
  // Include lazy chunks and unused public files. They can still be downloaded
  // even when the entry's router never renders them.
  for (const entry of readdirSync(directory, { recursive: true, withFileTypes: true })) {
    if (entry.isSymbolicLink()) throw new Error('The demo export must not contain symbolic links.');
    if (entry.isDirectory()) continue;
    if (!entry.isFile()) throw new Error('The demo export must contain only regular files and directories.');
    if (!/\.(?:html|css|[cm]?js|json|map)$/i.test(entry.name)) continue;
    const source = readFileSync(join(entry.parentPath, entry.name), 'utf8');
    if (hasDemoProviderSettings(source)) {
      throw new Error('The demo export contains a provider credential or enabled native configuration.');
    }
  }
  checkIosAssociation(directory, {});
}

export function checkDemoWebExport(directory, config = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'))) {
  checkDemoWebFiles(directory);
  const confirmation = config.rewrites?.find(({ source, has, missing }) =>
    !has && !missing && new RegExp('^(?:' + source + ')$').test(authActionPath));
  if (confirmation?.destination !== '/' + authActionFile ||
      readFileSync(join(directory, authActionFile), 'utf8') !== authActionHtml({ preview: true })) {
    throw new Error('The demo must serve an inert confirmation page.');
  }
  const withdrawal = config.rewrites?.find(({ source, has, missing }) =>
    !has && !missing && new RegExp('^(?:' + source + ')$').test(emailWithdrawalPagePath));
  if (withdrawal?.destination !== '/' + emailWithdrawalPageFile ||
      readFileSync(join(directory, emailWithdrawalPageFile), 'utf8') !== optionalEmailWithdrawalHtml()) {
    throw new Error('The demo must serve an inert email withdrawal page.');
  }
  const pages = [
    { path: '/preview', file: 'index.html' },
    ...publishedRevisionPages.filter(({ route }) => route),
  ];
  const demoOrigin = 'https://demo.invalid';
  let mainScripts;
  for (const { path, route, file } of pages) {
    const rewrite = config.rewrites?.find(({ source, has, missing }) => !has && !missing && new RegExp('^(?:' + source + ')$').test(path));
    if (rewrite?.destination !== '/' + file) throw new Error('The ' + path + ' demo route does not serve the expected export file.');
    const html = readFileSync(join(directory, file), 'utf8');
    const { scripts } = activeWebRevisionAssets(html, new URL(path, demoOrigin), path);
    checkWebStyles(directory, html);
    const names = scripts.map(({ url }) => new URL(url).pathname.slice(1));
    if (!mainScripts) {
      mainScripts = names;
      if (names.some((name) => !readFileSync(join(directory, name), 'utf8').trim())) {
        throw new Error('The demo entry must contain executable JavaScript.');
      }
    } else if (names.length !== mainScripts.length || names.some((name, index) => name !== mainScripts[index])) {
      throw new Error('The ' + path + ' page does not load the demo entry.');
    }

    const document = parsePage(html, false);
    const elements = [...htmlElements(document, true)];
    const modes = elements.filter(({ tag, attributes }) => tag === 'meta' && attributes.get('name') === 'mintea-build-mode');
    if (modes.length !== 1 || modes[0].attributes.get('content') !== 'demo' || elements.some(({ tag, attributes }) =>
      tag === 'base' ||
      (tag === 'meta' && attributes.get('http-equiv')?.trim().toLowerCase() === 'refresh') ||
      (tag === 'link' && linkRelations(attributes).includes('canonical')) ||
      (tag === 'a' && demoPrivateDestinations.has(URL.parse(attributes.get('href') ?? '', demoOrigin)?.pathname)))) {
      throw new Error('The ' + path + ' page does not declare a public-only demo shell.');
    }
    if (route) publicPageFingerprint(html, route, path);
  }
}

export function checkBuiltWebRevision(directory, env) {
  const revision = webBuildRevision(env);
  const pages = {};
  const stylesheets = {};
  const publicPages = {};
  for (const { path, route, file } of publishedRevisionPages) {
    const html = readFileSync(join(directory, file), 'utf8');
    const { scripts, styles } = checkedWebRevisionAssets(html, new URL(canonicalMinteaOrigin), file, revision);
    for (const entry of scripts) {
      if (entry.integrity !== builtWebAssetIntegrity(directory, entry)) {
        throw new Error(`${entry.label} does not match the built web entry. Rebuild before deploying.`);
      }
    }
    pages[path] = webEntryManifest(scripts);
    stylesheets[path] = webEntryManifest(styles.map((entry) => ({
      ...entry, integrity: builtWebAssetIntegrity(directory, entry),
    })));
    if (route) publicPages[path] = publicPageFingerprint(html, route, file);
  }
  const landingImages = requiredLandingImages.map(([path, integrity]) =>
    [path, builtLandingImageIntegrity(directory, path, integrity)]);
  const confirmation = readFileSync(join(directory, authActionFile), { encoding: 'utf8', flag: constants.O_RDONLY | constants.O_NOFOLLOW });
  if (confirmation !== authActionHtml()) throw new Error('Rebuild the protected email confirmation page before publishing.');
  const withdrawal = readFileSync(join(directory, emailWithdrawalPageFile), { encoding: 'utf8', flag: constants.O_RDONLY | constants.O_NOFOLLOW });
  const projectUrl = httpsSiteOrigin(env.EXPO_PUBLIC_SUPABASE_URL ?? withdrawalProject);
  const supportEmail = env.EXPO_PUBLIC_MINTEA_SITE_URL || env.EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL
    ? productionWebConfig(env, false).contact?.email : withdrawalSupport;
  if (!projectUrl || withdrawal !== optionalEmailWithdrawalHtml({ projectUrl, supportEmail })) {
    throw new Error('Rebuild the protected email withdrawal page with the correct destination and support contact.');
  }
  return { revision, pages, stylesheets, publicPages, landingImages };
}

export async function checkPublishedWebRevision(revision, request = fetch, { manifest } = {}) {
  requireFullWebRevision(revision);
  if (manifest !== undefined && manifest?.revision !== revision) {
    throw new Error('The verified web entry manifest must match the approved revision.');
  }
  const expectedImages = manifest?.landingImages;
  if (manifest && (!Array.isArray(expectedImages) || expectedImages.length !== requiredLandingImages.length ||
      requiredLandingImages.some(([path, integrity], index) => {
        const entry = expectedImages[index];
        return !Array.isArray(entry) || entry.length !== 2 || entry[0] !== path || entry[1] !== integrity;
      }))) throw new Error('The verified web manifest must include the required landing images with their pinned SHA-256 digests.');
  const signal = AbortSignal.timeout(20_000);
  await Promise.all([canonicalMinteaOrigin, legacyMinteaOrigin].map(async (origin) => {
    const homePages = new Map();
    const byPage = await Promise.all(promotionPages.map(async ({ path, route, privateReturn }) => {
      const pageUrl = new URL(path, origin);
      const pageKey = pageUrl.pathname;
      const queryKeys = [...pageUrl.searchParams.keys()];
      const page = pageUrl.host + pageKey + (queryKeys.length ? ` (${queryKeys.join(', ')})` : '');
      const { html, headers } = await readPublishedPage(pageUrl, page, request, signal);
      if (privateReturn && !privateReturnHeaders(headers)) {
        throw new Error(`The published ${page} return page must set Cache-Control no-store and Referrer-Policy no-referrer.`);
      }
      const { scripts, styles } = checkedWebRevisionAssets(html, pageUrl, page, revision);
      if (manifest && JSON.stringify(webEntryManifest(scripts)) !== JSON.stringify(manifest.pages?.[pageKey])) {
        throw new Error(`The published ${page} page does not match the verified prebuilt entry manifest.`);
      }
      if (route) {
        const fingerprint = publicPageFingerprint(html, route, page);
        if (!manifest && route === 'home') homePages.set(path, fingerprint);
        if (manifest && fingerprint !== manifest.publicPages?.[pageKey]) {
          throw new Error(`The published ${page} page does not match the verified public page content.`);
        }
      }
      if (!manifest) return [...scripts, ...styles];
      const expectedStyles = manifest.stylesheets?.[pageKey];
      const stylesheetMismatch = `The published ${page} page does not match the verified prebuilt stylesheet manifest.`;
      if (!Array.isArray(expectedStyles) || expectedStyles.length !== styles.length) throw new Error(stylesheetMismatch);
      const verifiedStyles = styles.map((entry, index) => {
        const expected = expectedStyles[index];
        if (!Array.isArray(expected) || expected[0] !== new URL(entry.url).pathname ||
            typeof expected[1] !== 'string' || !entryIntegrity.test(expected[1])) {
          throw new Error(stylesheetMismatch);
        }
        return { ...entry, integrity: expected[1] };
      });
      return [...scripts, ...verifiedStyles];
    }));
    if (!manifest) {
      const home = homePages.get('/');
      for (const path of legacyHomeReturns) {
        if (!home || homePages.get(path) !== home) {
          const url = new URL(path, origin);
          const key = url.searchParams.keys().next().value;
          throw new Error(`The published ${url.host}/ (${key}) return does not match the public Home page.`);
        }
      }
    }
    const entries = distinctPublishedAssets(byPage.flat(), new URL(origin).host + ' web client');
    const budgets = { script: { remaining: maximumEntryBytes }, style: { remaining: maximumEntryBytes } };
    const landingImages = requiredLandingImages.map(([path, integrity]) => ({
      url: new URL(path, origin).href, kind: 'landingImage',
      label: `The published ${new URL(origin).host} landing image ${path}`, integrity,
    }));
    const sources = await Promise.all([
      ...entries.map((entry) => checkPublishedAsset(entry, request, signal, budgets[entry.kind])),
      ...landingImages.map((entry) => checkPublishedAsset(entry, request, signal)),
    ]);
    // Check each return page separately. A valid Home script cannot satisfy
    // a second page that executes a different build on the same host.
    const scripts = new Map(entries.map((entry, index) => [entry.url, sources[index]]));
    const checked = new Set();
    for (const assets of byPage) {
      const urls = assets.filter(entry => entry.kind === 'script').map(entry => entry.url);
      const signature = JSON.stringify(urls);
      if (!checked.has(signature)) checkApprovedWebEntry(urls.map(url => scripts.get(url)));
      checked.add(signature);
    }
  }));
  await checkPublishedEmailPages(request, signal, withdrawalSupport);
}

// The isolated document cannot use the Expo entry or inject analytics. The
// exact HTML includes the inline code and its matching script/style CSP pins.
export async function checkPublishedAuthAction(request = fetch, signal = AbortSignal.timeout(10_000)) {
  await checkProtectedEmailPage(authActionUrl, authActionPath, 'confirmation', authActionHtml(), request, signal);
}

async function checkPublishedEmailPages(request, signal, supportEmail) {
  await checkPublishedAuthAction(request, signal);
  await checkProtectedEmailPage(canonicalMinteaOrigin + emailWithdrawalPagePath, emailWithdrawalPagePath,
    'withdrawal', optionalEmailWithdrawalHtml({ projectUrl: withdrawalProject, supportEmail }), request, signal);
}

async function checkProtectedEmailPage(url, path, operation, expected, request, signal) {
  const { html, headers } = await readPublishedPage(new URL(url), path, request, signal);
  signal.throwIfAborted();
  if (html !== expected || !privateReturnHeaders(headers) ||
      headers.get('x-content-type-options')?.toLowerCase() !== 'nosniff' ||
      headers.get('x-frame-options')?.toUpperCase() !== 'DENY' ||
      !/^frame-ancestors\s+'none';?$/i.test(headers.get('content-security-policy') ?? '')) {
    throw new Error(`The protected email ${operation} page or its privacy headers do not match the approved build.`);
  }
}

function privateReturnHeaders(headers) {
  // A field name in a quoted directive such as private="a, no-store, b"
  // cannot prevent a cache from storing the response.
  const cache = headers.get('cache-control')?.replace(/"(?:[^"\\]|\\.)*"/g, '""') ?? '';
  return /(?:^|,)\s*no-store\s*(?:,|$)/i.test(cache) &&
    headers.get('referrer-policy')?.trim().toLowerCase() === 'no-referrer';
}

// This static check catches explicit blocks on all scripts or styles.
// Testing host policies, nonces and hashes still needs a real browser.
function blocksAppAssets(headers) {
  const policies = headers.get('content-security-policy')?.toLowerCase().split(',') ?? [];
  return policies.some((policy) => {
    const rules = new Map();
    for (const rule of policy.split(';')) {
      const [name, ...sources] = rule.trim().split(/\s+/);
      if (!rules.has(name)) rules.set(name, sources);
    }
    if (rules.has('sandbox') && !rules.get('sandbox').includes('allow-scripts')) return true;
    return ['script', 'style'].some((kind) => {
      const effective = rules.get(kind + '-src-elem') ?? rules.get(kind + '-src') ?? rules.get('default-src');
      return effective?.every((value) => value === "'none'");
    });
  });
}

async function readPublishedPage(pageUrl, page, request, signal) {
  let html;
  let headers;
  try {
    const response = await request(pageUrl.href, publishedRequestOptions('text/html', signal));
    if (response.status !== 200 || response.redirected || (response.url && response.url !== pageUrl.href) ||
        publishedContentType(response) !== 'text/html') {
      void response.body?.cancel().catch(() => {});
      throw new Error('Unexpected page response.');
    }
    headers = response.headers;
    html = await readPublishedBody(response, 512 * 1024);
  } catch {
    // The response, redirect destination or network error may contain private data.
    throw new Error(`The published ${page} page must return HTTP 200 HTML directly from the approved website.`);
  }
  if (blocksAppAssets(headers)) {
    throw new Error(`The published ${page} page blocks app scripts or styles in its Content-Security-Policy.`);
  }
  return { html, headers };
}

function hasWebOrigin(entries, origin) {
  return hasWebValue(entries, origin) || hasWebValue(entries, origin + '/');
}

function hasPublishedSupabase(env, scripts) {
  const backend = new URL(env.EXPO_PUBLIC_SUPABASE_URL).origin;
  return scripts.some((entry) => hasWebOrigin([entry], backend) && hasWebValue([entry], env.EXPO_PUBLIC_SUPABASE_ANON_KEY));
}

function verifyPublishedClient(env, scripts) {
  const website = configuredMinteaOrigin(env.EXPO_PUBLIC_MINTEA_SITE_URL);
  if (!hasPublishedSupabase(env, scripts)) {
    throw new Error('The published web entry does not contain the expected public Supabase configuration.');
  }
  if ((!hasWebValue(scripts, env.EXPO_PUBLIC_MINTEA_SITE_URL) && !hasWebOrigin(scripts, website)) ||
      !hasWebValue(scripts, env.EXPO_PUBLIC_MINTEA_PUBLISHER_NAME) ||
      !hasWebValue(scripts, env.EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL)) {
    throw new Error('The published web entry is missing the configured site, publisher or support email.');
  }
  checkSiteMode(scripts, true);
  checkApprovedWebEntry(scripts);
}

function distinctPublishedAssets(entries, label) {
  const assets = new Map();
  for (const entry of entries) {
    const existing = assets.get(entry.url);
    if (existing?.active && entry.active && existing.integrity !== entry.integrity) {
      throw new Error(`${entry.label} declares conflicting entry integrity for the same asset.`);
    }
    // A link preload may occur before the tag that executes the same URL.
    if (!existing || (entry.active && !existing.active)) assets.set(entry.url, entry);
  }
  if (assets.size > maximumPublicAssets) throw new Error(`The published ${label} references too many distinct app assets.`);
  return [...assets.values()];
}

export function parseStoreSiteOptions(args) {
  let parsed;
  try {
    parsed = parseArgs({
      args, tokens: true, options: { 'ios-bank-return': { type: 'boolean' }, revision: { type: 'string' } },
    });
  } catch {
    throw new Error(`Usage: node scripts/check-client-export.mjs ${storeSiteUsage}`);
  }
  // A repeated revision must not silently override the approved one.
  if (parsed.tokens.length !== Object.keys(parsed.values).length) {
    throw new Error(`Pass each option once. Usage: node scripts/check-client-export.mjs ${storeSiteUsage}`);
  }
  return { iosBankReturn: parsed.values['ios-bank-return'] ?? false, revision: parsed.values.revision };
}

export async function checkPublishedStorePages(env, request = fetch, { iosBankReturn = false, revision } = {}) {
  if (revision !== undefined) requireFullWebRevision(revision);
  const config = checkStorePublicConfig(env);
  checkProductionClientTarget(env, { store: true });
  if (iosBankReturn && !configuredPlaidIosLink(env)) {
    throw new Error('Set the approved iOS Plaid team and website to check the iOS bank return.');
  }
  const signal = AbortSignal.timeout(15_000);
  const privateReturns = [...publishedReturns];
  if (iosBankReturn) privateReturns.push(PLAID_IOS_CALLBACK_PATH + '?oauth_state_id=mintea-static-check');
  const checkLegacy = config.origin === canonicalMinteaOrigin;
  const routes = [...publicPageRoutes, deletionReviewPath, ...privateReturns].map((route) => [config.origin, route]);
  if (checkLegacy) routes.push(...publishedReturns.map((route) => [legacyMinteaOrigin, route]));
  const pages = await Promise.all(routes.map(async ([origin, route]) => {
    const information = publicPageRoutes.includes(route);
    const privateReturn = privateReturns.includes(route);
    const pageUrl = new URL(information ? publicPagePath(route) : route, origin);
    const page = checkLegacy && privateReturn ? pageUrl.host + pageUrl.pathname : pageUrl.pathname;
    const { html, headers } = await readPublishedPage(pageUrl, page, request, signal);
    if (privateReturn && !privateReturnHeaders(headers)) {
      throw new Error(`The published ${page} return page must set Cache-Control no-store and Referrer-Policy no-referrer.`);
    }
    if (information) checkPublicPage(html, route, config);
    const document = parsePage(html);
    const { entries, hasScript, hasStylesheet } = publishedAppEntries(document, pageUrl, page);
    const checkedEntries = revision === undefined ? entries : entries.map((entry) =>
      entry.kind === 'script' && entry.active ? checkWebEntryRevision(entry, revision) : entry);
    return { origin, page, hasAppRoot: hasUsableAppRoot(document), entries: checkedEntries, hasScript, hasStylesheet };
  }));

  const [home] = pages;
  // A preload alone won't execute the entry point or apply the stylesheet.
  const signature = (entries) => entries.map(({ url, active }) => (active ? '+' : '-') + url).join('\n');
  const homeAssets = signature(home.entries);
  for (const { origin, page, hasAppRoot, entries, hasScript, hasStylesheet } of pages) {
    if (origin === config.origin && (!hasScript || !hasStylesheet || signature(entries) !== homeAssets)) {
      throw new Error(`The published ${page} page does not load the same web client as Home.`);
    }
    if (!hasScript || !hasStylesheet) {
      throw new Error(`The published ${page} return page must load a web app script and stylesheet.`);
    }
    if (!hasAppRoot) {
      throw new Error(`The published ${page} page must have one usable web app root.`);
    }
  }
  const assets = distinctPublishedAssets(
    pages.filter(({ origin }) => origin === config.origin).flatMap(({ entries }) => entries),
    'web client',
  );
  const legacyAssets = distinctPublishedAssets(
    pages.filter(({ origin }) => origin === legacyMinteaOrigin).flatMap(({ entries }) => entries),
    new URL(legacyMinteaOrigin).host + ' web client',
  );
  const readAssets = async (entries) => {
    const budget = { remaining: maximumEntryBytes };
    return new Map(await Promise.all(entries.map(async (entry) => [
      entry.url, await checkPublishedAsset(entry, request, signal, budget),
    ])));
  };
  const [sources, legacySources] = await Promise.all([readAssets(assets), readAssets(legacyAssets)]);
  verifyPublishedClient(env, [...sources.values()].filter((source) => source !== undefined));
  const legacyClientScripts = new Set();
  for (const [url, source] of legacySources) {
    if (source !== undefined && hasPublishedSupabase(env, [source])) legacyClientScripts.add(url);
  }
  for (const { origin, page, entries } of pages) {
    if (origin !== legacyMinteaOrigin) continue;
    if (!entries.some(({ kind, active, url }) => kind === 'script' && active && legacyClientScripts.has(url))) {
      throw new Error(`The published ${page} page does not load the expected public Supabase configuration.`);
    }
    checkApprovedWebEntry(entries.filter(({ kind, active }) => kind === 'script' && active)
      .map(({ url }) => legacySources.get(url)));
  }
  if (checkLegacy) await checkPublishedEmailPages(request, signal, config.contact.email);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , mode, ...args] = process.argv;
  const [directory, option, ...extra] = args;
  try {
    const pulledEnv = mode === 'production-web' && option === '--vercel-env';
    const outputManifest = mode === 'built-web-revision' && option === '--manifest';
    if (mode !== 'store-site' && option !== undefined && (extra.length || (!pulledEnv && !outputManifest))) {
      throw new Error('Pass --vercel-env after the production-web export directory or --manifest after the built-web-revision export directory.');
    }
    const env = pulledEnv ? readPulledEnv(process.env) : process.env;
    const productionWeb = mode === 'production-web' || mode === 'store-web';
    if (mode === 'web-styles' && directory) {
      checkWebStyles(directory);
      console.log('Verified the compiled styles linked from the web export.');
    } else if (mode === 'demo-web' && directory) {
      checkDemoWebExport(directory);
      console.log('Verified the offline demo artifact and public routes.');
    } else if (mode === 'built-web-revision' && directory) {
      const manifest = checkBuiltWebRevision(directory, env);
      if (outputManifest) console.log(JSON.stringify(manifest));
      else console.log('Verified the built web pages and their entry integrity against the release revision.');
    } else if (mode === 'production-web-revision') {
      await checkPublishedWebRevision(directory);
      console.log(`Verified web revision ${directory} and its entry integrity on both Mintea production hosts.`);
    } else if (mode === 'store-target') {
      checkProductionClientTarget(env, { store: true });
      console.log('Verified the production Supabase target, custom site origin, and public publisher contact.');
    } else if (mode === 'production-target') {
      checkProductionClientTarget(env);
      console.log('Verified the production client targets the Supabase deployment project.');
    } else if (mode === 'store-contact') {
      checkStoreSupportContact(env);
      console.log('Publisher and support email formats are valid. Run store-target to verify the approved identity.');
    } else if (mode === 'store-site') {
      const { iosBankReturn, revision } = parseStoreSiteOptions(args);
      await checkPublishedStorePages(env, fetch, { iosBankReturn, revision });
      console.log('Verified public page titles, app names and sharing metadata, deletion review, sign-in and recovery returns, privacy headers and the published client settings.');
      if (revision !== undefined) console.log('Verified the approved web revision and entry integrity on every checked page.');
      if (iosBankReturn) console.log('Verified the iOS bank browser return.');
    } else {
      if (productionWeb) checkProductionClientTarget(env);
      const platform = productionWeb ? 'web' : mode;
      const storeWeb = mode === 'store-web' || (productionWeb && isStoreBuild(env));
      if (productionWeb && !storeWeb) checkProductionWebsite(env, process.env);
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
