#!/usr/bin/env node
// Use the same client environment as the export. Never print either value.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { assertPublicClient } from './public-client.cjs';
import productionSupabase from './production-supabase.json' with { type: 'json' };

export function checkProductionClientTarget(env) {
  const { EXPO_PUBLIC_SUPABASE_URL: url, EXPO_PUBLIC_SUPABASE_ANON_KEY: key } = env;
  if (!url || !key?.trim() || key !== key.trim()) throw new Error('Supply both public client values for production.');

  const target = `https://${productionSupabase.projectRef}.supabase.co`;
  if (url !== target && url !== `${target}/`) {
    throw new Error('The production client URL must be the HTTPS root of the Supabase project targeted for deployment.');
  }
  assertPublicClient(env, productionSupabase.projectRef);
}

export function checkClientExport(platform, directory, env) {
  if (!directory || !['web', 'ios', 'android'].includes(platform)) {
    throw new Error('Usage: node scripts/check-client-export.mjs <web|ios|android|production-web> <export-directory> or production-target');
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

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , mode, directory] = process.argv;
  try {
    if (mode === 'production-target' || mode === 'production-web') checkProductionClientTarget(process.env);
    if (mode === 'production-target') {
      console.log('Verified the production client targets the Supabase deployment project.');
    } else {
      const platform = mode === 'production-web' ? 'web' : mode;
      checkClientExport(platform, directory, process.env);
      console.log(`Verified ${platform} export against the intended public client configuration.`);
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
