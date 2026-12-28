#!/usr/bin/env node
// Operator-only. The default inspection does not start an exchange session.
// Even the opt-in check stops before retrieving or opening the session.
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { createDwollaSandboxAccess, sandboxOrigin, sandboxMediaType } from '../supabase/functions/savings-transfer-worker/dwollaAccess.mjs';

const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/;
const partners = new Map([['plaid', 'Plaid'], ['mx', 'MX']]);
const validId = value => typeof value === 'string' && uuid.test(value);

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
  try {
    const headers = await access.sessionHeaders();
    const read = async path => {
      const response = await access.readReply(path, { method: 'GET', headers }, [sandboxMediaType]);
      return response?.status === 200 ? response.body : null;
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
      const session = await access.readReply(profilePath + '/exchange-sessions', {
        method: 'POST',
        headers: { ...headers, 'Content-Type': sandboxMediaType, 'Idempotency-Key': randomUUID() },
        body: JSON.stringify({ _links: { 'exchange-partner': { href: sandboxOrigin + '/exchange-partners/' + row.id } } }),
      }, [sandboxMediaType], [401, 403]);
      if (session?.status === 401 || session?.status === 403) {
        return { error: session.body?.code === 'InvalidScope' ? 'sandbox_open_banking_scope_missing' : 'sandbox_session_denied' };
      }
      const prefix = sandboxOrigin + '/exchange-sessions/';
      if (session?.status === 201 && session.location?.startsWith(prefix) && validId(session.location.slice(prefix.length))) {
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
