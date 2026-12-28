import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { extname, isAbsolute, join } from 'node:path';
import { checkBuiltWebRevision, checkClientExport } from '../../scripts/check-client-export.mjs';
import { canonicalMinteaOrigin } from '../../apps/mintea/lib/siteUrl.js';
import vercel from '../../vercel.json' with { type: 'json' };

export const directory = process.env.MINTEA_PRIVACY_WEB_DIST;
const revision = process.env.MINTEA_PRIVACY_WEB_REVISION;
export const authOrigin = 'https://mintea-privacy-fixture.example.com';
export const publisher = 'Mintea Privacy Fixture';
export const mailbox = 'privacy-fixture@example.test';
const rewrites = vercel.rewrites.map(({ source, destination }) => [new RegExp(`^(?:${source})$`), destination]);
const mime = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json',
  '.ico': 'image/x-icon', '.png': 'image/png', '.webp': 'image/webp', '.svg': 'image/svg+xml',
  '.ttf': 'font/ttf', '.woff': 'font/woff', '.woff2': 'font/woff2', '.glb': 'model/gltf-binary',
};

function webFile(pathname) {
  const rewritten = rewrites.find(([match]) => match.test(pathname))?.[1] ?? pathname;
  const parts = decodeURIComponent(rewritten).split('/').slice(1);
  if (!parts.length || parts.some(part => !/^[a-zA-Z0-9_.@+\[\]-]+$/.test(part) || part === '..' || part === '.')) return null;
  return join(directory, ...parts);
}

export function verifyBrowserExport() {
  assert.ok(isAbsolute(directory), 'Supply an absolute fixture export directory.');
  const environment = {
    EXPO_PUBLIC_SUPABASE_URL: authOrigin,
    EXPO_PUBLIC_SUPABASE_ANON_KEY: 'sb_publishable_privacy_fixture',
    EXPO_PUBLIC_MINTEA_SITE_URL: canonicalMinteaOrigin,
    EXPO_PUBLIC_MINTEA_PUBLISHER_NAME: publisher,
    EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL: mailbox,
    EXPO_PUBLIC_MINTEA_WEB_GOOGLE_SIGN_IN: 'false',
    VERCEL_GIT_COMMIT_SHA: revision,
  };
  checkClientExport('web', directory, environment, { productionWeb: true });
  checkBuiltWebRevision(directory, environment);
}

// The caller filters hosts and methods. Never forward an unhandled
// request to the network, even when an asset is missing.
export async function serveWebFile(route, url) {
  const file = webFile(url.pathname);
  if (!file) return route.fulfill({ status: 404 });
  try {
    const body = await readFile(file);
    return route.fulfill({ status: 200, contentType: mime[extname(file)] ?? 'application/octet-stream', body });
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return route.fulfill({ status: 404 });
  }
}
