#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { checkPublishedWebRevision } from './check-client-export.mjs';

const mainRef = 'refs/heads/main';
const fullRevision = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const attempts = 3;

function readCurrentMain() {
  try {
    const ref = execFileSync('git', ['ls-remote', '--exit-code', 'origin', mainRef], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 5_000,
    }).trimEnd();
    const [revision] = ref.split('\t');
    if (fullRevision.test(revision) && ref === `${revision}\t${mainRef}`) return revision;
  } catch {
    // Keep raw Git output out of the release log.
  }
  throw new Error('Could not verify the current main revision on origin.');
}

export async function verifyPublishedWeb(revision, {
  currentMain = readCurrentMain, check = checkPublishedWebRevision, wait = delay, log = console.log,
} = {}) {
  if (typeof revision !== 'string' || !fullRevision.test(revision)) {
    throw new Error('Supply the approved full Git SHA for the production web release.');
  }

  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    if (await currentMain() !== revision) return false;
    try {
      await check(revision);
      lastError = null;
    } catch (error) {
      lastError = error;
    }
    if (await currentMain() !== revision) return false;
    if (lastError === null) return true;
    if (attempt < attempts) {
      log('Waiting for both production hosts to serve the approved web revision.');
      await wait(5_000);
    }
  }
  throw new Error(`Production web verification failed after ${attempts} attempts. ${lastError?.message ?? ''}`.trimEnd());
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const revision = process.argv[2];
    if (await verifyPublishedWeb(revision)) {
      console.log(`Verified web revision ${revision} and its entry integrity on both Mintea production hosts.`);
    } else {
      console.log('::notice title=Production web verification superseded::Main advanced. Check the production web release for the current main revision.');
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
