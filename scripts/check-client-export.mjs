#!/usr/bin/env node
// Use the same client environment as the export. Never print either value.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { assertPublicClient, checkProductionClientTarget, checkStoreSupportContact, isStoreBuild } from './public-client.cjs';
import { escapeHtml } from './web-html.mjs';

export { checkProductionClientTarget };

export function checkClientExport(platform, directory, env) {
  if (!directory || !['web', 'ios', 'android'].includes(platform)) {
    throw new Error('Usage: node scripts/check-client-export.mjs <web|ios|android|production-web|store-web> <export-directory> or production-target or store-contact');
  }
  const url = env.EXPO_PUBLIC_SUPABASE_URL;
  const key = env.EXPO_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) throw new Error('Supply both public client values from the intended build environment.');
  assertPublicClient(env);
  // Check only the entry files this export actually loads. A previous output
  // left next to them must never make a different build pass.
  let files;
  if (platform === 'web') {
    const html = readFileSync(join(directory, 'index.html'), 'utf8');
    files = [...html.matchAll(/<script\b[^>]*\ssrc=["']\/?(_expo\/static\/js\/web\/[\w.+-]+\.js)["']/gi)]
      .map((match) => match[1]);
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
}

function checkWebSupportContact(directory, env) {
  const { publisher, email, href } = checkStoreSupportContact(env);
  const byline = `<p>Published by ${escapeHtml(publisher)}</p>`;
  const mailbox = `<a href="${escapeHtml(href)}">${escapeHtml(email)}</a>`;

  for (const route of ['help', 'privacy', 'delete-account']) {
    let html;
    try {
      html = readFileSync(join(directory, 'static', 'resources', `${route}.html`), 'utf8');
    } catch {
      throw new Error(`The store web export is missing or cannot read the /${route} page.`);
    }
    // Verify the contact users can read with JavaScript off in the final artifact.
    const mainTag = `<main class="mintea-resource" data-mintea-resource="${route}">`;
    const pages = html.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<noscript>([\s\S]*?)<\/noscript>/g);
    const fallback = [...pages].map(([, content]) => content).find((content) => content.includes(mainTag));
    const main = fallback?.split(mainTag)[1]?.split('</main>')[0];
    const contact = main?.match(/<section data-mintea-publisher-contact>([\s\S]*?)<\/section>/)?.[1];
    if (!contact?.includes(byline) || !contact.includes(mailbox)) {
      throw new Error(`The /${route} page in the store web export is missing the configured publisher or support email. Rebuild with the intended public contact.`);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , mode, directory] = process.argv;
  try {
    const productionWeb = mode === 'production-web' || mode === 'store-web';
    if (mode === 'production-target' || productionWeb) checkProductionClientTarget(process.env);
    if (mode === 'production-target') {
      console.log('Verified the production client targets the Supabase deployment project.');
    } else if (mode === 'store-contact') {
      checkStoreSupportContact(process.env);
      console.log('Verified the configured publisher name and support email.');
    } else {
      const platform = productionWeb ? 'web' : mode;
      checkClientExport(platform, directory, process.env);
      if (mode === 'store-web' || (productionWeb && isStoreBuild(process.env))) {
        checkWebSupportContact(directory, process.env);
        console.log('Verified the publisher and support link on Help, Privacy, and Delete account.');
      }
      console.log(`Verified ${platform} export against the intended public client configuration.`);
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
