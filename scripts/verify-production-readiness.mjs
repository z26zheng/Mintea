#!/usr/bin/env node
// A Vercel Git build can finish ahead of GitHub Actions. Promote only when
// both the schema and all Edge endpoints speak this contract.
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { checkProductionClientTarget, webGoogleRequired } from './check-client-export.mjs';
import { metadata } from './release/public-metadata.mjs';
import project from './production-supabase.json' with { type: 'json' };

export const release = '20261230030000';
export const origin = 'https://' + project.projectRef + '.supabase.co';
// Every worker on the original installation needs the one-time drain.
export const legacyFunctions = [
  'address-search', 'delete-account', 'email-welcome', 'notification-dispatch',
  'notification-evaluate', 'plaid-exchange', 'plaid-link-token', 'plaid-remove',
  'plaid-sync', 'plaid-webhook', 'property-value',
];
export const connectFunctions = ['connect-billing', 'connect-billing-webhook', 'connect-balance'];
// Include indirect dependencies. A working dispatch endpoint with a stale
// complaint handler could keep sending to a recipient who opted out.
export const clientFunctions = [
  ...legacyFunctions, 'transaction-receipt', 'credit-report', 'savings-transfer-worker',
  'simplefin-connect', 'native-push-dispatch', 'notification-email-feedback',
  ...connectFunctions,
];

export function releaseRevision(env) {
  const candidate = env.VERCEL_GIT_COMMIT_SHA || env.GITHUB_SHA;
  if (!candidate || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(candidate) ||
      (env.GITHUB_SHA && env.GITHUB_SHA !== candidate)) {
    throw new Error('A matching full Git commit is required to verify this Mintea release.');
  }
  return candidate;
}

async function probe(request, url, options) {
  try {
    return await request(url, { ...options, redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(12000) });
  } catch (error) {
    if (error instanceof TypeError || error.name === 'TimeoutError') return null;
    throw error;
  }
}

async function rejectsUntrustedConnectRequests(name, url, request, region) {
  const headers = { 'content-type': 'application/json', ...(region ? { 'x-region': region } : {}) };
  const requests = name === 'connect-billing-webhook'
    ? [headers, { ...headers, authorization: 'Bearer mintea-release-probe-invalid' }]
    : [headers];
  const statuses = await Promise.all(requests.map(async (requestHeaders) => {
    const response = await probe(request, url, {
      method: 'POST', credentials: 'omit', headers: requestHeaders, body: '{}',
    });
    await response?.body?.cancel().catch(() => {});
    return response?.status;
  }));
  return statuses.every((status) => status === 401);
}

export async function checkWorkers(names, expected, request = fetch, region, { plaidIosLink, plaidAndroidPackage } = {}) {
  const states = await Promise.all(names.map(async (name) => {
    const url = new URL(origin + '/functions/v1/' + name);
    // Match the Supabase Functions client so the public gateway routes the
    // preflight to the region whose worker the deployment is checking.
    if (region) url.searchParams.set('forceFunctionRegion', region);
    const result = await probe(request, url.href, {
      method: 'OPTIONS', ...(region ? { headers: { 'x-region': region } } : {}),
    });
    if (!result) return false;
    await result.body?.cancel().catch(() => {});
    const ready = result.ok && result.headers.get('x-mintea-release') === expected &&
      (!region || result.headers.get('x-sb-edge-region') === region) &&
      (name !== 'plaid-link-token' || (
        (plaidIosLink === undefined || result.headers.get('x-mintea-plaid-ios') === plaidIosLink) &&
        (plaidAndroidPackage === undefined || result.headers.get('x-mintea-plaid-android') === plaidAndroidPackage)
      ));
    if (!ready) return false;
    if (connectFunctions.includes(name)) return rejectsUntrustedConnectRequests(name, url.href, request, region);
    return true;
  }));
  return states.every(Boolean);
}

async function publishedRelease(request, apiKey) {
  const result = await probe(request, origin + '/rest/v1/rpc/mintea_release_version', {
    method: 'GET', headers: { apikey: apiKey }, credentials: 'omit',
  });
  if (!result) return null;
  if (result.status !== 200 || result.redirected) {
    await result.body?.cancel().catch(() => {});
    if ([401, 403].includes(result.status)) throw new Error('The production project rejected the public client configuration.');
    return null;
  }
  // A gateway timeout can also interrupt the response after headers arrived.
  return metadata(result).catch(() => null);
}

async function publicValue(request, apiKey, path) {
  const result = await probe(request, origin + path, {
    method: 'GET', headers: { apikey: apiKey }, credentials: 'omit',
  });
  if (!result) return null;
  try {
    if (result.status !== 200 || result.redirected) return null;
    return await metadata(result);
  } catch {
    return null;
  } finally {
    await result.body?.cancel().catch(() => {});
  }
}

const flag = value => typeof value === 'boolean' ? value : null;
function approvedProviders(auth, external) {
  if (!webGoogleRequired) return auth.email === true;
  if (auth.email !== true || auth.google !== true || auth.apple !== false || auth.phone !== false) return false;
  return Object.entries(external).every(([name, enabled]) =>
    enabled === (name === 'email' || name === 'google'));
}

async function readAuth(request, apiKey) {
  const settings = await publicValue(request, apiKey, '/auth/v1/settings');
  const auth = {
    email: flag(settings?.external?.email),
    google: flag(settings?.external?.google),
    apple: flag(settings?.external?.apple),
    phone: flag(settings?.external?.phone),
    anonymous: flag(settings?.external?.anonymous_users),
    signupDisabled: flag(settings?.disable_signup),
    emailAutoconfirm: flag(settings?.mailer_autoconfirm),
  };
  // Closing registration doesn't establish continued access. Use the same
  // bounded settings response for both decisions and expose no extra fields.
  return { auth, providersReady: approvedProviders(auth, settings?.external) };
}

const held = auth => auth.signupDisabled === true && auth.anonymous === false &&
  auth.emailAutoconfirm === false && auth.email === true;

// The original database may have neither registration RPC. Its upstream
// Auth settings must already protect existing readers before any cutover.
export async function upstreamSignupHeld(request, apiKey) {
  const { auth, providersReady } = await readAuth(request, apiKey);
  return held(auth) && providersReady;
}

// Read all three flags for the release gate and operator diagnostic, even
// without a publication marker. Never initiate a signup or sign-in request.
export async function inspectPublicSignup(request, apiKey) {
  const { auth, providersReady } = await readAuth(request, apiKey);
  const signup = {
    currentOpen: flag(await publicValue(request, apiKey, '/rest/v1/rpc/mintea_signup_open')),
    legacyOpen: flag(await publicValue(request, apiKey, '/rest/v1/rpc/mintea_registration_available')),
  };
  const signupHeld = held(auth) && signup.currentOpen === false && signup.legacyOpen === false;
  return { auth, signup, signupHeld, providersReady };
}

export async function publicSignupHeld(request, apiKey) {
  const { signupHeld, providersReady } = await inspectPublicSignup(request, apiKey);
  return signupHeld && providersReady;
}

export async function readyForDistribution(env, request = fetch, plaidCallbacks = {}) {
  checkProductionClientTarget(env);
  const expected = release + '@' + releaseRevision(env);
  const currentRelease = () => publishedRelease(request, env.EXPO_PUBLIC_SUPABASE_ANON_KEY);
  // The database advertises the exact revision only after a successful
  // regional check. Recheck it after the local probes in case a rollout began.
  return await currentRelease() === expected &&
    await checkWorkers(clientFunctions, expected, request, undefined, plaidCallbacks) &&
    await publicSignupHeld(request, env.EXPO_PUBLIC_SUPABASE_ANON_KEY) &&
    await currentRelease() === expected &&
    // The final snapshot must match the same revision with every private
    // launch switch still closed, even when a public allowance is exhausted.
    await publicValue(request, env.EXPO_PUBLIC_SUPABASE_ANON_KEY, '/rest/v1/rpc/mintea_distribution_version') === expected;
}

// Preserve the existing programmatic entry. The store verifier imports the
// new name so a checkout predating this check cannot satisfy it.
export { readyForDistribution as ready };

export async function waitForRelease(check, attempts, wait = delay, now = Date.now) {
  const deadline = now() + 35 * 60 * 1000;
  for (let attempt = 0; attempt < attempts && now() < deadline; attempt++) {
    if (await check() && now() < deadline) return;
    const remaining = deadline - now();
    if (remaining > 0 && attempt + 1 < attempts) await wait(Math.min(15000, remaining));
  }
  throw new Error('The required Mintea backend version is unavailable. Check the backend deployment before retrying.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log('Checking the deployed schema and Edge Functions before publishing Mintea.');
    await waitForRelease(() => readyForDistribution(process.env), 141);
    console.log('The matching Mintea backend is available.');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
