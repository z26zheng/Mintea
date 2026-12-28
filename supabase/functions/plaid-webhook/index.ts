/**
 * Receives Plaid webhooks.
 *
 * This is the one function reachable without a user session (see
 * `verify_jwt = false` in supabase/config.toml), so it authenticates the
 * request itself: Plaid signs every webhook with an ES256 JWT whose
 * `request_body_sha256` claim must match the body we actually received.
 * Without that check anyone could POST here and trigger syncs or flip an
 * Item's status or confirm a bank connection.
 */
import type { JWK } from 'npm:jose@5.10.0';
import { handler, json } from '../_shared/http.ts';
import { preparePlaidRequest } from '../_shared/plaid.ts';
import { plaidAutomationSignal } from '../_shared/plaidAutomation.ts';
import { validPlaidExpiry } from '../_shared/plaidConsent.ts';
import { reconcilePlaidPermissions } from '../_shared/plaidPermissions.ts';
import { parsePlaidEnvironment } from '../_shared/plaidEnvironment.ts';
import { serviceClient } from '../_shared/supabase.ts';
import {
  syncCachedBalances,
  syncFailureInfo,
  syncTransactions,
} from '../_shared/sync.ts';
import { handlePlaidLinkWebhook, type LinkWebhookFields } from './linkConfirmation.ts';
import { createPlaidWebhookVerifier, verificationFailure } from './verification.ts';
import { createPlaidKeyLookup } from './verificationKeys.ts';

type WebhookBody = LinkWebhookFields & {
  webhook_type?: string;
  webhook_code?: string;
  item_id?: string;
  account_id?: unknown;
  error?: { error_code?: string; error_message?: string } | null;
  consent_expiration_time?: string | null;
};

const verificationKey = createPlaidKeyLookup(async (keyId, environment) => {
  const { key } = await preparePlaidRequest<{ key: JWK }>(
    '/webhook_verification_key/get', { key_id: keyId }, environment, { timeoutMs: 5_000 },
  )();
  return key;
});
const verifyPlaidWebhook = createPlaidWebhookVerifier(verificationKey);

Deno.serve(
  handler(async (req) => {
    const token = req.headers.get('plaid-verification');
    const unauthorized = () => json({ error: 'Invalid signature' }, 401);
    if (!token) return unauthorized();

    const rawBody = await req.arrayBuffer();
    // The body is parsed *before* the signature is checked, which reverses the
    // usual order. Link confirmations use the production verifier. Item events
    // need the stored Item to select the environment-specific verification key.
    //
    // Nothing is trusted in the meantime. The unverified `item_id` only selects
    // which key the signature is checked against — a forged webhook naming a
    // sandbox Item is still checked against sandbox's key and still fails.
    // Nothing is written until verification passes.
    //
    // The one thing this does expose is whether a given `item_id` is tracked
    // here: unknown ids answer 200 while known ids with a bad signature answer
    // 401. Plaid item ids are opaque and high-entropy, so probing them is not a
    // practical attack, and the 200 is required to stop Plaid retrying forever.
    let body: WebhookBody;

    try {
      body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(rawBody)) as WebhookBody;
    } catch {
      return unauthorized();
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return unauthorized();

    if (body.webhook_type === 'LINK') {
      return await handlePlaidLinkWebhook(body, rawBody, token, verifyPlaidWebhook, (fingerprints) =>
        serviceClient().rpc('confirm_plaid_pilot_link', fingerprints));
    }
    if (typeof body.item_id !== 'string' || !body.item_id || body.item_id.length > 512) return json({ ignored: true });

    const admin = serviceClient();
    const { data: item, error: itemError } = await admin
      .from('plaid_items')
      .select(
        'id, household_id, status, transactions_cursor, last_balance_refreshed_at, plaid_environment, disconnect_requested_at, setup_pending, consent_expires_at, updated_at',
      )
      .eq('plaid_item_id', body.item_id)
      .maybeSingle();

    if (itemError) return json({ error: 'Connection lookup temporarily unavailable' }, 503);

    if (!item) {
      // An Item we no longer track — acknowledge so Plaid stops retrying.
      return json({ ignored: true });
    }

    const plaidEnvironment = parsePlaidEnvironment(item.plaid_environment);

    const rejected = verificationFailure(await verifyPlaidWebhook(token, rawBody, plaidEnvironment));
    if (rejected) return rejected;
    if (body.environment !== undefined && body.environment !== plaidEnvironment) return unauthorized();
    if (item.disconnect_requested_at) return json({ ignored: true });

    const code = body.webhook_code;
    if (item.status === 'revoked' && body.webhook_type !== 'ITEM') return json({ ignored: true });
    if (item.setup_pending && body.webhook_type !== 'ITEM') return json({ ignored: true });

    if (body.webhook_type === 'ITEM') {
      if (code === 'LOGIN_REPAIRED' && item.status !== 'login_required') return json({ ignored: true });
      if (code === 'USER_ACCOUNT_REVOKED' || code === 'CONSENT_UPDATED' || code === 'LOGIN_REPAIRED') {
        try {
          const result = await reconcilePlaidPermissions(admin, {
            id: item.id, householdId: item.household_id, providerId: body.item_id, plaidEnvironment,
          }, code === 'USER_ACCOUNT_REVOKED' ? { code, accountId: body.account_id } : { code });
          if (result === 'superseded') return json({ ignored: true });
          return json({ handled: code, ...(result === 'active' ? {} : { refreshPaused: true }) });
        } catch {
          // Never include provider data or database errors in a webhook reply.
          return json({ error: 'Bank permission review temporarily unavailable' }, 503);
        }
      }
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
            : null;

      if (status) {
        // An expiry warning is not evidence of a sign-in repair. In
        // particular, expiry reminders must not clear a newer login error.
        if ((status === 'pending_expiration' && !['good', 'pending_expiration'].includes(item.status)) ||
            (status === 'error' && item.status === 'login_required')) {
          return json({ ignored: true });
        }
        // A delayed health event can warn sooner, never renew a deadline.
        const expiry = body.consent_expiration_time;
        const shorten = status === 'pending_expiration' && validPlaidExpiry(expiry) &&
          (!item.consent_expires_at || Date.parse(expiry) < Date.parse(item.consent_expires_at));
        let update = admin
          .from('plaid_items')
          .update({
            status,
            error_code: revoked ? 'USER_PERMISSION_REVOKED'
              : errorCode && /^[A-Z0-9_]{1,60}$/.test(errorCode) ? errorCode : null,
            error_message: null,
            // Access changed. Keep the paid cooldown and existing warnings,
            // but do not let an earlier provider result overwrite this state.
            balance_health_started_at: null,
            ...(shorten ? { consent_expires_at: expiry } : {}),
          })
          .eq('id', item.id)
          .eq('household_id', item.household_id)
          .is('disconnect_requested_at', null);
        // A second full withdrawal must invalidate even an in-flight repair
        // of an already revoked Item. Health events cannot reverse withdrawal.
        if (!revoked) update = update.neq('status', 'revoked').eq('updated_at', item.updated_at);
        const { error: updateError } = await update;
        if (updateError) return json({ error: 'Connection health update temporarily unavailable' }, 503);
      } else {
        return json({ ignored: true });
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

    let dispatchSignal: AbortSignal | null | undefined;
    try {
      dispatchSignal = await plaidAutomationSignal(admin, item.household_id, { id: item.id, plaidEnvironment });
    } catch {
      return json({ error: 'Bank refresh temporarily unavailable' }, 503);
    }
    if (dispatchSignal === null) return json({ handled: code, refreshPaused: true });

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
      result = await syncTransactions(admin, syncContext, dispatchSignal);
    } catch (error) {
      const issue = syncFailureInfo(error);
      if (issue.code === 'MPC01') return json({ handled: code, refreshPaused: true });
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
      accountsUpdated = await syncCachedBalances(admin, syncContext, new Date(), dispatchSignal);
    } catch (error) {
      const issue = syncFailureInfo(error);
      if (issue.code === 'MPC01') return json({ handled: code, ...result, accountsUpdated, refreshPaused: true });
      console.warn('Could not sync cached balances after webhook', issue);
    }

    return json({ handled: code, ...result, accountsUpdated });
  }),
);
