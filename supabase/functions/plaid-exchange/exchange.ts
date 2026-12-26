import { HttpError } from '../_shared/http.ts';
import { PlaidApiError, preparePlaidRequest } from '../_shared/plaid.ts';
import type { PlaidEnvironment } from '../_shared/plaidEnvironment.ts';
import type { SupabaseClient } from '../_shared/supabase.ts';
import { persistExchangedGrant, type ProviderGrant } from './persist.ts';

type Claim = { phase: string; claim_id: string | null };
export type ExchangeScope = {
  p_owner_id: string;
  p_household_id: string;
  p_environment: PlaidEnvironment;
  p_session_id: string;
  p_aal: string;
};

const requestRejections = new Set(['INVALID_API_KEYS', 'INVALID_FIELD', 'MISSING_FIELDS', 'UNKNOWN_FIELDS']);

function providerRejectedBeforeExchange(error: unknown): boolean {
  // An invalid public token can also mean an earlier call consumed it.
  // Only the provider's explicit client authentication or input validation
  // errors with a provider request ID establish that no grant was issued.
  return error instanceof PlaidApiError && [400, 401, 403].includes(error.status) &&
    (error.body.error_type === 'INVALID_INPUT' || error.body.error_type === 'INVALID_REQUEST') &&
    typeof error.body.request_id === 'string' && /^[A-Za-z0-9_-]{1,96}$/.test(error.body.request_id) &&
    error.code !== null && requestRejections.has(error.code) &&
    !Object.hasOwn(error.body, 'access_token') && !Object.hasOwn(error.body, 'item_id');
}

export async function beginOrResumeExchange(
  admin: SupabaseClient, scope: ExchangeScope, publicToken: string, signal: AbortSignal,
  prepare = preparePlaidRequest<ProviderGrant>,
) {
  let dispatch: ReturnType<typeof prepare>;
  try {
    dispatch = prepare('/item/public_token/exchange', { public_token: publicToken }, scope.p_environment);
  } catch {
    throw new HttpError(503, 'The bank service is unavailable. Try again later.');
  }
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(publicToken));
  const fingerprint = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
  const stopped = () => new HttpError(409, 'This bank connection attempt was cancelled.');
  if (signal.aborted) throw stopped();

  const { data: claim, error: claimError } = await admin.rpc('begin_plaid_exchange', {
    ...scope, p_fingerprint: fingerprint,
  }).single<Claim>();
  if (claimError || !claim) throw new HttpError(409, 'Could not start linking this bank in your current household.');
  if (claim.phase === 'busy') throw new HttpError(409, 'This bank is already being linked. Try again shortly.');
  if (!claim.claim_id || (claim.phase !== 'exchange' && claim.phase !== 'resume')) {
    throw new HttpError(409, 'Review Bank connections before trying to link this bank again.');
  }

  const attempt = { p_fingerprint: fingerprint, p_attempt_id: claim.claim_id };
  if (claim.phase === 'resume') return attempt;
  const close = async (reason: 'not_dispatched' | 'provider_rejected') => {
    const { data, error } = await admin.rpc('close_plaid_exchange_without_grant', {
      p_owner_id: scope.p_owner_id, ...attempt, p_reason: reason,
    });
    if (error || data !== true) throw new HttpError(503, 'Could not confirm the bank connection status. Review Bank connections.');
  };
  if (signal.aborted) {
    await close('not_dispatched');
    throw stopped();
  }

  let exchanged: ProviderGrant;
  try {
    exchanged = await dispatch(AbortSignal.timeout(25_000));
  } catch (error) {
    if (providerRejectedBeforeExchange(error)) {
      await close('provider_rejected');
      throw new HttpError(409, 'Plaid could not link the bank. Restart Plaid Link.');
    }
    throw new HttpError(503, 'Plaid did not confirm the connection. Review Bank connections.');
  }
  if (!exchanged || typeof exchanged.item_id !== 'string' || !exchanged.item_id ||
      typeof exchanged.access_token !== 'string' || !exchanged.access_token ||
      !await persistExchangedGrant(admin, scope.p_owner_id, attempt, exchanged)) {
    throw new HttpError(503, 'Could not save the bank authorization. Review Bank connections.');
  }
  return attempt;
}
