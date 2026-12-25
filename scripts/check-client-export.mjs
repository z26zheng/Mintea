#!/usr/bin/env node
// Use the same client environment as the export. Never print either value.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { assertPublicClient, checkProductionClientTarget, checkStorePublicConfig, checkStoreSupportContact, isStoreBuild } from './public-client.cjs';
import { escapeHtml } from './web-html.mjs';
import { checkIosAssociation } from './plaid-ios-association.mjs';
import { configuredMinteaOrigin } from '../apps/mintea/lib/siteUrl.js';

export { checkProductionClientTarget };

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
    throw new Error('Usage: node scripts/check-client-export.mjs <web|web-styles|ios|android|production-web|store-web> <export-directory> or production-target, store-target, or store-contact');
  }
  const url = env.EXPO_PUBLIC_SUPABASE_URL;
  const key = env.EXPO_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) throw new Error('Supply both public client values from the intended build environment.');
  assertPublicClient(env);
  const store = storeWeb ? checkStorePublicConfig(env) : null;
  // Check only the entry files this export actually loads. A previous output
  // left next to them must never make a different build pass.
  let files, styles;
  if (platform === 'web') {
    if (productionWeb || storeWeb) checkIosAssociation(directory, env);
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
  if (platform === 'web' && (storeWeb || (productionWeb && site))) {
    checkWebPages(directory, env, files, styles, entries, store);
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

function checkWebPages(directory, env, files, styles, entries, store) {
  const contact = store?.contact;
  const origin = store?.origin ?? configuredMinteaOrigin(env.EXPO_PUBLIC_MINTEA_SITE_URL);
  if (contact && (!hasWebValue(entries, env.EXPO_PUBLIC_MINTEA_PUBLISHER_NAME) ||
      !hasWebValue(entries, env.EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL))) {
    throw new Error('The running web app is missing the configured publisher or support email. Rebuild the client.');
  }
  for (const route of ['home', 'help', 'privacy', 'delete-account']) {
    const path = route === 'home' ? '/' : '/' + route;
    let html;
    try {
      html = readFileSync(join(directory, 'static', 'resources', route + '.html'), 'utf8').replace(/<!--[\s\S]*?-->/g, '');
    } catch {
      throw new Error('The web export is missing or cannot read the ' + path + ' page.');
    }
    const head = html.match(/<head\b[^>]*>([\s\S]*?)<\/head>/i)?.[1] ?? '';
    const canonical = head.match(/<link\b[^>]*\brel=["']canonical["'][^>]*>/gi) ?? [];
    if (canonical.length !== 1 || canonical[0] !== '<link rel="canonical" href="' + origin + path + '" />') {
      throw new Error('The ' + path + ' page has an unexpected canonical URL. Rebuild with the intended website.');
    }
    if (webEntries(html).join('\n') !== files.join('\n') || webStyleEntries(html).join('\n') !== styles.join('\n')) {
      throw new Error('The ' + path + ' page does not load the expected web client.');
    }
    if (!contact) continue;

    // Inspect the exact visible contact section in the static response. The
    // resource pages and Home use different bylines and different landmarks.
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
      throw new Error('The ' + path + ' page in the store web export is missing the configured publisher or support email. Rebuild with the intended public contact.');
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , mode, directory] = process.argv;
  try {
    const productionWeb = mode === 'production-web' || mode === 'store-web';
    if (mode === 'web-styles' && directory) {
      checkWebStyles(directory);
      console.log('Verified the compiled styles linked from the web export.');
    } else if (mode === 'store-target') {
      checkProductionClientTarget(process.env, { store: true });
      console.log('Verified the production Supabase target, custom site origin, and public publisher contact.');
    } else if (mode === 'production-target') {
      checkProductionClientTarget(process.env);
      console.log('Verified the production client targets the Supabase deployment project.');
    } else if (mode === 'store-contact') {
      checkStoreSupportContact(process.env);
      console.log('Verified the configured publisher name and support email.');
    } else {
      if (productionWeb) checkProductionClientTarget(process.env);
      const platform = productionWeb ? 'web' : mode;
      const storeWeb = mode === 'store-web' || (productionWeb && isStoreBuild(process.env));
      checkClientExport(platform, directory, process.env, { productionWeb, storeWeb });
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
