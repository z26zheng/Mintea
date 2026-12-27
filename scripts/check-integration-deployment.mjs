#!/usr/bin/env node
// A diagnostic, separate from the release gate. Check every worker even
// when the installation predates the public release RPC.
import { pathToFileURL } from 'node:url';
import { checkProductionClientTarget } from './public-client.cjs';
import { clientFunctions, origin, release, releaseRevision } from './verify-production-readiness.mjs';

async function metadata(response) {
  // Read only small JSON replies. Cancel on oversized, broken or unexpected
  // bodies. Nothing returned by a remote server is printed verbatim.
  if (response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') return;
  const chunks = [];
  let size = 0;
  for await (const bytes of response.body) {
    size += bytes.length;
    if (size > 32 * 1024) return;
    chunks.push(bytes);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function inspect(request, path, key, read) {
  let response;
  try {
    response = await request(origin + path, {
      method: key ? 'GET' : 'OPTIONS',
      ...(key ? { headers: { apikey: key } } : {}),
      credentials: 'omit', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(10000),
    });
    if (response.redirected) return 'unavailable';
    if ([401, 403].includes(response.status)) return 'access denied';
    if (response.status === 404) return 'not found';
    if (!response.ok) return 'unavailable';
    if (key && response.status !== 200) return 'invalid response';
    return await read(response);
  } catch {
    return 'unavailable';
  } finally {
    await response?.body?.cancel().catch(() => {});
  }
}

const flag = (value) => typeof value === 'boolean' ? value : null;

function authFlags(settings) {
  return {
    email: flag(settings?.external?.email),
    google: flag(settings?.external?.google),
    apple: flag(settings?.external?.apple),
    phone: flag(settings?.external?.phone),
    anonymous: flag(settings?.external?.anonymous_users),
    signupDisabled: flag(settings?.disable_signup),
    emailAutoconfirm: flag(settings?.mailer_autoconfirm),
  };
}

export async function inspectDeployment(env, request = fetch) {
  checkProductionClientTarget(env);
  const expected = release + '@' + releaseRevision(env);
  const key = env.EXPO_PUBLIC_SUPABASE_ANON_KEY;
  const compare = (value) => {
    if (!value || typeof value !== 'string') return 'no revision';
    return value === expected ? 'matched' : 'different revision';
  };
  const marker = () => inspect(request, '/rest/v1/rpc/mintea_release_version', key,
    async (response) => compare(await metadata(response)));

  const before = await marker();
  const settings = await inspect(request, '/auth/v1/settings', key, metadata);
  const auth = authFlags(settings);
  const workers = {};
  for (const name of clientFunctions) {
    workers[name] = await inspect(request, '/functions/v1/' + name, undefined,
      (response) => compare(response.headers.get('x-mintea-release')));
  }
  const after = await marker();
  const revisionsMatch = [before, after, ...Object.values(workers)].every((value) => value === 'matched');
  const authObserved = Object.values(auth).every((value) => value !== null);
  return { before, after, workers, auth, revisionsMatch, authObserved };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 2) throw new Error();
    const report = await inspectDeployment(process.env);
    console.log(JSON.stringify(report, null, 2));
    console.log('Public metadata only. Verify release gates, sign-in, delivery and provider approvals separately.');
    if (!report.revisionsMatch || !report.authObserved) process.exitCode = 1;
  } catch {
    console.error('Check the production public client settings and full Git revision. No arguments are accepted.');
    process.exitCode = 1;
  }
}
