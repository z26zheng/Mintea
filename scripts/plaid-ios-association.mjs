import { existsSync, readFileSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { configuredPlaidIosLink, PLAID_IOS_CALLBACK_PATH } from './plaid-ios-link.cjs';

const associationPath = '.well-known/apple-app-site-association';

function documentFor(link) {
  const { expo } = JSON.parse(readFileSync(new URL('../apps/mintea/app.json', import.meta.url), 'utf8'));
  const bundle = expo.ios.bundleIdentifier;
  if (!/^[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+$/.test(bundle)) {
    throw new Error('The iOS app needs a valid bundle identifier before publishing its association.');
  }
  // Claim only this bank return. Login links and all other paths stay on web.
  const entry = { appIDs: [link.teamId + '.' + bundle], components: [{ '/': PLAID_IOS_CALLBACK_PATH }] };
  return JSON.stringify({ applinks: { details: [entry] } }) + '\n';
}

export async function writeIosAssociation(directory, env) {
  const file = join(directory, associationPath);
  const link = configuredPlaidIosLink(env);
  if (!link) {
    // A second export may reuse the output of a previous, enabled build.
    await rm(file, { force: true });
    return;
  }
  await mkdir(join(directory, '.well-known'), { recursive: true });
  await writeFile(file, documentFor(link));
}

export function checkIosAssociation(directory, env) {
  const file = join(directory, associationPath);
  const link = configuredPlaidIosLink(env);
  if (link ? !existsSync(file) || readFileSync(file, 'utf8') !== documentFor(link) : existsSync(file)) {
    throw new Error('The website’s Apple association does not match the configured iOS bank return. Rebuild the web export.');
  }
}

// Run after the website is deployed and before enabling the iOS redirect at Plaid.
export async function checkPublishedIosAssociation(env, request = fetch) {
  const link = configuredPlaidIosLink(env);
  if (!link) throw new Error('Set the approved iOS Plaid team and website to check the published association.');
  const response = await request(link.origin + '/' + associationPath, {
    redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(12000),
  });
  const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (response.status !== 200 || type !== 'application/json' || response.redirected) {
    await response.body?.cancel();
    throw new Error('The Apple association must be served directly over HTTPS as application/json with status 200.');
  }
  if (await response.text() !== documentFor(link)) {
    throw new Error('The published Apple association differs from the expected team, app and bank return.');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await checkPublishedIosAssociation(process.env);
    console.log('Verified the Apple association for the configured iOS bank return.');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
