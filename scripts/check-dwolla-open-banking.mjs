#!/usr/bin/env node
// Operator-only. The default inspection does not start an exchange session.
// Even the opt-in check stops before retrieving or opening the session.
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { createDwollaSandboxAccess, sandboxOrigin, sandboxMediaType } from '../supabase/functions/savings-transfer-worker/dwollaAccess.mjs';

const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/;
const partners = new Map([['plaid', 'Plaid'], ['mx', 'MX']]);
const maximumBytes = 64 * 1024;
const timeout = 6500;
const validId = value => typeof value === 'string' && uuid.test(value);

async function readHal(response, signal) {
  const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (type !== sandboxMediaType || !response.body || Number(response.headers.get('content-length')) > maximumBytes) {
    void response.body?.cancel().catch(() => {});
    return null;
  }
  const reader = response.body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  const pieces = [];
  let size = 0;
  try {
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      size += value.byteLength;
      if (size > maximumBytes) return null;
      pieces.push(value);
    }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(pieces)));
  } finally {
    signal.removeEventListener('abort', cancel);
    cancel();
    reader.releaseLock();
  }
}

export async function checkDwollaOpenBanking(args, env, request = fetch) {
  const [action, provider] = args;
  const partner = partners.get(provider);
  const { MINTEA_DWOLLA_SANDBOX_ACCOUNT_ID: account,
    MINTEA_DWOLLA_SANDBOX_CUSTOMER_ID: customer,
    MINTEA_DWOLLA_SANDBOX_KEY: key, MINTEA_DWOLLA_SANDBOX_SECRET: secret } = env;
  if (args.length !== 2 || !['--inspect', '--request-session'].includes(action) || !partner ||
      env.MINTEA_DWOLLA_SANDBOX_CHECK !== '1' || env.NODE_TLS_REJECT_UNAUTHORIZED === '0' ||
      !validId(account) || !validId(customer) || account === customer) return { error: 'invalid_configuration' };

  const access = createDwollaSandboxAccess({ key, secret, request });
  const permission = await access.verifyAccess(account);
  if ('error' in permission) return permission;
  const profilePath = '/customers/' + customer;
  const failure = { error: 'sandbox_inspection_failed' };
  // Return only fixed findings. Never include IDs, profile details or URLs.
  async function call(path, body) {
    const signal = AbortSignal.timeout(timeout);
    const headers = await access.sessionHeaders();
    const response = await access.send(path, body ? {
      method: 'POST',
      headers: { ...headers, 'Content-Type': sandboxMediaType, 'Idempotency-Key': randomUUID() },
      body: JSON.stringify(body),
    } : { method: 'GET', headers }, signal);
    if (signal.aborted || response.redirected || (response.url && response.url !== sandboxOrigin + path)) {
      void response.body?.cancel().catch(() => {});
      throw new Error('Unexpected endpoint');
    }
    return { response, signal };
  }
  try {
    const read = async path => {
      const { response, signal } = await call(path);
      if (response.status === 200) return readHal(response, signal);
      void response.body?.cancel().catch(() => {});
      return null;
    };
    const profile = await read(profilePath);
    if (!profile) return failure;
    // Dwolla's Sandbox creates a simulated verified identity by accepting
    // "verified" as its first name. No real KYC or customer data belongs here.
    if (profile?.id !== customer || profile._links?.self?.href !== sandboxOrigin + profilePath ||
        profile.type !== 'personal' || profile.status !== 'verified' ||
        typeof profile.firstName !== 'string' || profile.firstName.toLowerCase() !== 'verified') {
      return { error: 'verified_sandbox_fixture_required' };
    }
    const catalog = await read('/exchange-partners');
    const entries = catalog?._embedded?.['exchange-partners'];
    if (!Array.isArray(entries) || (catalog._links && Object.hasOwn(catalog._links, 'next'))) return failure;
    const listed = entries.filter(row => row?.name === partner);
    const [row] = listed;
    if (listed.length !== 1 || row.status !== 'active' || !validId(row.id) ||
        row._links?.self?.href !== sandboxOrigin + '/exchange-partners/' + row.id) {
      return { error: 'sandbox_partner_unavailable' };
    }
    const result = { environment: 'sandbox', partner: provider, customerVerified: true, partnerListed: true };
    if (action === '--inspect') return { ...result, session: 'untested' };

    try {
      const { response: session, signal } = await call(profilePath + '/exchange-sessions', {
        _links: { 'exchange-partner': { href: sandboxOrigin + '/exchange-partners/' + row.id } },
      });
      if (session.status === 401 || session.status === 403) {
        const issue = await readHal(session, signal);
        return { error: issue?.code === 'InvalidScope' ? 'sandbox_open_banking_scope_missing' : 'sandbox_session_denied' };
      }
      void session.body?.cancel().catch(() => {});
      const location = session.headers.get('location');
      const prefix = sandboxOrigin + '/exchange-sessions/';
      if (session.status === 201 && location?.startsWith(prefix) && validId(location.slice(prefix.length))) {
        return { ...result, session: 'created' };
      }
    } catch {
      // A session could already exist even when we lost its response.
    }
    return { error: 'sandbox_session_unconfirmed' };
  } catch {
    return failure;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await checkDwollaOpenBanking(process.argv.slice(2), process.env)
    .catch(() => ({ error: 'sandbox_inspection_failed' }));
  if ('error' in result) {
    console.error(JSON.stringify(result));
    process.exitCode = 1;
  } else console.log(JSON.stringify(result));
}
