/**
 * Receives Plaid webhooks.
 *
 * This is the one function reachable without a user session (see
 * `verify_jwt = false` in supabase/config.toml), so it authenticates the
 * request itself: Plaid signs every webhook with an ES256 JWT whose
 * `request_body_sha256` claim must match the body we actually received.
 * Without that check anyone could POST here and trigger syncs or flip an
 * Item's status.
 */
import { jwtVerify, decodeProtectedHeader, importJWK, type JWK } from 'npm:jose@5.10.0';
import { corsHeaders, handler, json } from '../_shared/http.ts';
import { plaid } from '../_shared/plaid.ts';
import {
  parsePlaidEnvironment,
  type PlaidEnvironment,
} from '../_shared/plaidEnvironment.ts';
import { serviceClient } from '../_shared/supabase.ts';
import {
  syncCachedBalances,
  syncFailureInfo,
  syncTransactions,
} from '../_shared/sync.ts';

type WebhookBody = {
  webhook_type?: string;
  webhook_code?: string;
  item_id?: string;
  error?: { error_code?: string; error_message?: string } | null;
  consent_expiration_time?: string | null;
};

const MAX_AGE_SECONDS = 5 * 60;

// Keyed by environment as well as key id: the two environments issue different
// keys and a `kid` collision across them would otherwise verify a sandbox
// webhook against a production key, or the reverse.
const keyCache = new Map<string, JWK>();

async function verificationKey(
  keyId: string,
  environment: PlaidEnvironment,
): Promise<JWK> {
  const cacheKey = `${environment}:${keyId}`;
  const cached = keyCache.get(cacheKey);
  if (cached) return cached;

  const response = await plaid<{ key: JWK }>(
    '/webhook_verification_key/get',
    { key_id: keyId },
    environment,
  );

  keyCache.set(cacheKey, response.key);
  return response.key;
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(value),
  );

  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

/** Returns true only if the request genuinely came from Plaid. */
async function isFromPlaid(
  token: string,
  rawBody: string,
  environment: PlaidEnvironment,
): Promise<boolean> {
  try {
    const header = decodeProtectedHeader(token);

    // Plaid signs with ES256. Refusing anything else blocks the classic
    // "alg: none" and HMAC-confusion downgrades.
    if (header.alg !== 'ES256' || !header.kid) return false;

    const key = await importJWK(
      await verificationKey(header.kid, environment),
      'ES256',
    );
    const { payload } = await jwtVerify(token, key, { algorithms: ['ES256'] });

    const issuedAt = payload.iat;
    if (typeof issuedAt !== 'number') return false;
    if (Math.floor(Date.now() / 1000) - issuedAt > MAX_AGE_SECONDS) return false;

    const expected = payload.request_body_sha256;
    if (typeof expected !== 'string') return false;

    const actual = await sha256Hex(rawBody);

    // Constant-time comparison; both are fixed-length hex digests.
    if (expected.length !== actual.length) return false;

    let mismatch = 0;
    for (let i = 0; i < expected.length; i += 1) {
      mismatch |= expected.charCodeAt(i) ^ actual.charCodeAt(i);
    }

    return mismatch === 0;
  } catch {
    console.warn('Webhook verification failed');
    return false;
  }
}

Deno.serve(
  handler(async (req) => {
    const token = req.headers.get('plaid-verification');
    const rawBody = await req.text();

    const unauthorized = () =>
      new Response(JSON.stringify({ error: 'Invalid signature' }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });

    if (!token) return unauthorized();

    // The body is parsed *before* the signature is checked, which reverses the
    // usual order and is safe here for a specific reason: the verification key
    // endpoint is environment-specific, so the Item has to be resolved first to
    // know which environment's key to check against.
    //
    // Nothing is trusted in the meantime. The unverified `item_id` only selects
    // which key the signature is checked against — a forged webhook naming a
    // sandbox Item is still checked against sandbox's key and still fails, and
    // no state is read or written until verification passes.
    //
    // The one thing this does expose is whether a given `item_id` is tracked
    // here: unknown ids answer 200 while known ids with a bad signature answer
    // 401. Plaid item ids are opaque and high-entropy, so probing them is not a
    // practical attack, and the 200 is required to stop Plaid retrying forever.
    let body: WebhookBody;

    try {
      body = JSON.parse(rawBody) as WebhookBody;
    } catch {
      return unauthorized();
    }

    const admin = serviceClient();

    if (!body.item_id) return json({ ignored: true });

    const { data: item, error: itemError } = await admin
      .from('plaid_items')
      .select(
        'id, household_id, status, transactions_cursor, last_balance_refreshed_at, plaid_environment, disconnect_requested_at, setup_pending',
      )
      .eq('plaid_item_id', body.item_id)
      .maybeSingle();

    if (itemError) return json({ error: 'Connection lookup temporarily unavailable' }, 503);

    if (!item) {
      // An Item we no longer track — acknowledge so Plaid stops retrying.
      return json({ ignored: true });
    }

    const plaidEnvironment = parsePlaidEnvironment(item.plaid_environment);

    if (!(await isFromPlaid(token, rawBody, plaidEnvironment))) {
      return unauthorized();
    }
    if (item.disconnect_requested_at) return json({ ignored: true });

    const code = body.webhook_code;
    if (item.status === 'revoked' && body.webhook_type !== 'ITEM') return json({ ignored: true });
    if (item.setup_pending && body.webhook_type !== 'ITEM') return json({ ignored: true });

    if (body.webhook_type === 'ITEM') {
      const errorCode = body.error?.error_code;
      const revoked = code === 'USER_PERMISSION_REVOKED' || (code === 'ERROR' &&
        (errorCode === 'USER_PERMISSION_REVOKED' || errorCode === 'ACCESS_NOT_GRANTED' || errorCode === 'ITEM_NOT_FOUND'));
      const status = revoked ? 'revoked' :
        code === 'ERROR'
          ? errorCode === 'ITEM_LOGIN_REQUIRED'
            ? 'login_required'
            : 'error'
          : (code === 'PENDING_EXPIRATION' || code === 'PENDING_DISCONNECT')
            ? 'pending_expiration'
            : code === 'LOGIN_REPAIRED'
              ? 'good'
              : null;

      if (status) {
        const { error: updateError } = await admin
          .from('plaid_items')
          .update({
            status,
            error_code: errorCode && /^[A-Z0-9_]{1,60}$/.test(errorCode) ? errorCode : null,
            error_message: null,
            // Access changed. Keep the paid cooldown and existing warnings,
            // but do not let an earlier provider result overwrite this state.
            balance_health_started_at: null,
            ...(body.consent_expiration_time || code === 'LOGIN_REPAIRED'
              ? { consent_expires_at: body.consent_expiration_time ?? null }
              : {}),
          })
          .eq('id', item.id)
          .eq('household_id', item.household_id)
          // Webhooks may arrive out of order. A revoked Item can only
          // recover when a reconnect verifies the same Item with Plaid.
          .neq('status', 'revoked')
          .is('disconnect_requested_at', null);
        if (updateError) return json({ error: 'Connection health update temporarily unavailable' }, 503);
      }

      return json({ handled: code });
    }

    const shouldSync =
      body.webhook_type === 'TRANSACTIONS' &&
      (code === 'SYNC_UPDATES_AVAILABLE' ||
        code === 'INITIAL_UPDATE' ||
        code === 'HISTORICAL_UPDATE' ||
        code === 'DEFAULT_UPDATE');

    if (!shouldSync) return json({ ignored: true, code });

    const { data: secret, error: secretError } = await admin
      .from('plaid_item_secrets')
      .select('access_token')
      .eq('item_id', item.id)
      .maybeSingle();

    if (secretError || !secret) {
      const live = await admin.from('plaid_items').select('disconnect_requested_at').eq('id', item.id).maybeSingle();
      if (!live.error && (!live.data || live.data.disconnect_requested_at)) return json({ ignored: true });
      return json({ error: 'Connection temporarily unavailable' }, 503);
    }

    const syncContext = {
      id: item.id as string,
      householdId: item.household_id as string,
      accessToken: secret.access_token as string,
      cursor: item.transactions_cursor as string | null,
      lastBalanceRefreshedAt:
        item.last_balance_refreshed_at as string | null,
      plaidEnvironment,
    };

    let result;
    try {
      result = await syncTransactions(admin, syncContext);
    } catch (error) {
      const issue = syncFailureInfo(error);
      if (issue.code === 'MTS02' || issue.code === 'MPL02') return json({ ignored: true });
      console.warn('Plaid transaction webhook will retry', issue);
      return json({ error: 'Transaction sync temporarily unavailable' }, 503);
    }

    // Best effort only. `/accounts/get` uses Plaid's free cached balances, so
    // transaction webhooks continue producing daily net-worth snapshots
    // without ever invoking the billable real-time Balance endpoint.
    if (result.reviewRequired) return json({ handled: code, reviewRequired: true });

    let accountsUpdated = 0;
    try {
      accountsUpdated = await syncCachedBalances(admin, syncContext);
    } catch (error) {
      console.warn('Could not sync cached balances after webhook', syncFailureInfo(error));
    }

    return json({ handled: code, ...result, accountsUpdated });
  }),
);
