import { HttpError } from './http.ts';
import { plaid, PlaidApiError, type PlaidEnvironment } from './plaid.ts';
import { PlaidAutomationPaused, plaidPermissionDispatch } from './plaidAutomation.ts';
import { readPlaidConsent, readPlaidItemErrorCode, validPlaidExpiry } from './plaidConsent.ts';
import type { SupabaseClient } from './supabase.ts';

type PermissionReason = { code: 'USER_ACCOUNT_REVOKED'; accountId?: unknown } | { code: 'CONSENT_UPDATED' | 'LOGIN_REPAIRED' }
  | { code: 'RECONNECT'; ownerId: string; expectedRevision: string; leaseId: string };
type Item = { id: string; householdId: string; providerId: string; plaidEnvironment: PlaidEnvironment };
type Grant = NonNullable<Parameters<typeof readPlaidConsent>[0]> & {
  consented_products?: unknown; consented_data_scopes?: unknown;
};
type Result = 'active' | 'expired' | 'revoked' | 'deferred' | 'restricted' | 'superseded';
const unavailable = () => new HttpError(503, 'Bank permission review temporarily unavailable.');
const revocation = (code: string | null) =>
  code === 'USER_PERMISSION_REVOKED' || code === 'ITEM_NOT_FOUND';
const accountId = (id: unknown): id is string =>
  typeof id === 'string' && id.length > 0 && id.length <= 512 && id.trim() === id && !/[\u0000-\u001f\u007f]/.test(id);

function grants(value: unknown) {
  // Some institutions do not report granular scopes. Do not treat the
  // available_products or billed_products list as a consent decision.
  if (value === null || value === undefined) return null;
  if (!Array.isArray(value) || value.some(entry => typeof entry !== 'string' || !entry.trim())) throw unavailable();
  return new Set<string>(value);
}

function currentGrant(item: Grant | undefined, providerId: string) {
  const error = readPlaidItemErrorCode(item, providerId);
  if (error) throw new PlaidApiError(200, { error_code: error });
  const consent = readPlaidConsent(item, providerId);
  if (!item || !consent || (item.consent_expiration_time != null && !validPlaidExpiry(item.consent_expiration_time))) {
    throw unavailable();
  }
  const products = grants(item.consented_products);
  const scopes = grants(item.consented_data_scopes);
  return {
    expiry: consent.consent_expires_at,
    transactions: (!products || products.has('transactions')) && (!scopes || scopes.has('account_transactions')),
    balances: !scopes || scopes.has('account_balances'),
  };
}

/** Reconcile a verified notice or an owner-initiated repair. Never infer
 * order from a webhook's signing time. Only current Plaid responses for this
 * Item can close the claim, and only an explicit repair can add back accounts. */
export async function reconcilePlaidPermissions(
  admin: SupabaseClient, item: Item, reason: PermissionReason, signal?: AbortSignal,
): Promise<Result> {
  const scope = { p_item_id: item.id, p_household_id: item.householdId };
  const revokedId = reason.code === 'USER_ACCOUNT_REVOKED' ? reason.accountId : null;
  const repair = reason.code === 'RECONNECT';
  const begin = async () => {
    const { data, error } = await admin.rpc('begin_plaid_permission_review', {
      ...scope, p_provider_item_id: item.providerId, p_environment: item.plaidEnvironment,
      p_reason: reason.code, p_revoked_account_id: accountId(revokedId) ? revokedId : null,
      p_owner_id: repair ? reason.ownerId : null, p_expected_updated_at: repair ? reason.expectedRevision : null,
      p_lease_id: repair ? reason.leaseId : null,
    }).abortSignal(AbortSignal.timeout(3000));
    if (error) throw unavailable();
    return data;
  };
  let claim = await begin();
  if (claim === null && (reason.code === 'USER_ACCOUNT_REVOKED' || reason.code === 'CONSENT_UPDATED')) {
    // A fully withdrawn Item rejects ordinary claims, but its owner may
    // already be repairing it. Reassert only an existing withdrawal under
    // the Item lock so the withdrawal trigger retires that older snapshot.
    const { data: held, error } = await admin.from('plaid_items').update({ status: 'revoked' })
      .eq('id', item.id).eq('household_id', item.householdId).eq('plaid_item_id', item.providerId)
      .eq('plaid_environment', item.plaidEnvironment).eq('status', 'revoked').is('disconnect_requested_at', null)
      .select('id').abortSignal(AbortSignal.timeout(3000)).maybeSingle();
    if (error || (held !== null && held?.id !== item.id)) throw unavailable();
    if (held) return 'superseded';
    // A repair may have completed first. Reconcile its active scope rather
    // than revoking the whole bank or acknowledging an unhandled change.
    claim = await begin();
    if (claim === null) throw unavailable();
  }
  if (claim === null || (!repair && claim.held === true)) return 'superseded';
  // Malformed identity evidence must not bypass the durable pause above.
  if (typeof claim.review_id !== 'string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(claim.review_id) ||
      typeof claim.access_token !== 'string' || !claim.access_token.trim() || (revokedId != null && !accountId(revokedId))) {
    throw unavailable();
  }

  let expiry: string | null = null;
  const finish = async (outcome: 'verified' | 'revoked' | 'expired' | 'deferred' | 'restricted',
    ids: string[] | null = null, transactions = false, balances = false): Promise<Result> => {
    const { data, error } = await admin.rpc('finish_plaid_permission_review', {
      ...scope, p_review_id: claim.review_id, p_outcome: outcome, p_expires_at: expiry,
      p_account_ids: ids, p_transactions_allowed: transactions, p_balances_allowed: balances,
    }).abortSignal(AbortSignal.timeout(3000));
    if (error || !['active', 'expired', 'revoked', 'deferred', 'restricted', 'superseded'].includes(data)) throw unavailable();
    return data;
  };

  const deadline = AbortSignal.timeout(10_000);
  const request = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const args = { access_token: claim.access_token };
  try {
    const metadata = await plaid<{ item: Grant }>('/item/get', args, item.plaidEnvironment, request);
    const grant = currentGrant(metadata.item, item.providerId);
    // A time change must be explicit, including a provider-declared null.
    if (grant.expiry === undefined && (repair || reason.code === 'CONSENT_UPDATED')) throw unavailable();
    expiry = grant.expiry ?? null;
    const prior = claim.consent_expires_at;
    if (prior != null && !validPlaidExpiry(prior)) throw unavailable();
    if (!repair && prior && (!expiry || (reason.code !== 'CONSENT_UPDATED' && Date.parse(prior) < Date.parse(expiry)))) {
      expiry = prior;
    }
    if (expiry && Date.parse(expiry) <= Date.now()) return await finish('expired');
    // Mintea Links request Transactions. If that product is withdrawn, an
    // account snapshot cannot independently grant access to its data.
    if (!grant.transactions) return await finish('restricted');
    const dispatch = await plaidPermissionDispatch(admin, item, {
      kind: 'review', reviewId: claim.review_id, expiresAt: expiry,
    }, request);
    const snapshot = await plaid<{ item: Grant; accounts: Array<{ account_id: unknown }> }>(
      '/accounts/get', args, item.plaidEnvironment, dispatch.signal,
    );
    const confirmed = currentGrant(snapshot.item, item.providerId);
    if (confirmed.expiry !== undefined && confirmed.expiry !== grant.expiry &&
        (confirmed.expiry == null || grant.expiry == null || Date.parse(confirmed.expiry) !== Date.parse(grant.expiry))) {
      throw unavailable();
    }
    if (!confirmed.transactions) return await finish('restricted');
    if (!Array.isArray(snapshot.accounts) || snapshot.accounts.length > 1000) throw unavailable();
    const ids = snapshot.accounts.map(account => {
      if (!accountId(account?.account_id)) throw unavailable();
      return account.account_id;
    });
    if (new Set(ids).size !== ids.length) throw unavailable();
    return await finish('verified', ids, true, grant.balances && confirmed.balances);
  } catch (failure) {
    if (failure instanceof PlaidApiError && (failure.status === 200 || (failure.status >= 400 && failure.status < 500))) {
      if (revocation(failure.code)) return await finish('revoked');
      // An endpoint denial may only affect a product. It cannot confirm
      // withdrawal of the entire Item or a successful provider removal.
      if (failure.code === 'ACCESS_NOT_GRANTED') return await finish('restricted');
    }
    if (reason.code === 'LOGIN_REPAIRED' && failure instanceof PlaidApiError && failure.code === 'ITEM_LOGIN_REQUIRED') {
      // The signed event was delivered after another failed login. The
      // stronger status and its existing deadline remain authoritative.
      return 'deferred';
    }
    if (failure instanceof PlaidAutomationPaused) return await finish('deferred');
    // An interrupted read or a mismatched provider response leaves the
    // durable pause in place. A later delivery or repair gets a new claim.
    throw failure;
  }
}
