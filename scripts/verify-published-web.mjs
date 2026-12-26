#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { checkPublishedWebRevision } from './check-client-export.mjs';

const fullRevision = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const attempts = 3;

function readManifest(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw new Error('Could not read the verified web entry manifest.');
  }
}

export async function verifyPublishedWeb(revision, {
  manifest, check = checkPublishedWebRevision, wait = delay, log = console.log,
} = {}) {
  if (typeof revision !== 'string' || !fullRevision.test(revision)) {
    throw new Error('Supply the approved full Git SHA for the production web release.');
  }
  if (manifest?.revision !== revision) {
    throw new Error('The verified web entry manifest must match the approved revision.');
  }

  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      await check(revision, undefined, { manifest });
      return;
    } catch (error) {
      lastError = error;
    }
    if (attempt < attempts) {
      log('Waiting for both production hosts to serve the approved web revision.');
      await wait(5_000);
    }
  }
  throw new Error(`Production web verification failed after ${attempts} attempts. ${lastError?.message ?? ''}`.trimEnd());
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [, , revision, manifestFile] = process.argv;
    await verifyPublishedWeb(revision, { manifest: readManifest(manifestFile) });
    console.log(`Verified the prebuilt web entries and public page content for ${revision} on both Mintea production hosts.`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
