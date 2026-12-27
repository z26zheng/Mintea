import { HttpError } from '../_shared/http.ts';
import { PlaidApiError, PlaidDispatchWindowClosed, preparePlaidRequest } from '../_shared/plaid.ts';
import { permitsNewPlaidEnrollment, permitsPaidPlaidEnrollment, plaidDispatchBefore, PlaidEnrollmentPaused } from '../_shared/plaidEnrollment.ts';
import type { PlaidEnvironment } from '../_shared/plaidEnvironment.ts';
import type { SupabaseClient } from '../_shared/supabase.ts';
import { persistExchangedGrant, type ProviderGrant } from './persist.ts';

type Claim = { phase: string; claim_id: string | null };
export class PlaidLinkConfirmationPending extends HttpError {
  readonly code = 'PLAID_LINK_CONFIRMATION_PENDING';

  constructor() {
    super(409, 'Still waiting for Plaid to confirm this connection. Retry from Bank connections.');
  }
}

export class PlaidLinkExchangeBusy extends HttpError {
  readonly code = 'PLAID_LINK_EXCHANGE_BUSY';

  constructor() {
    super(409, 'This bank is already being linked. Check Bank connections before retrying.');
  }
}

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
    (error.type === 'INVALID_INPUT' || error.type === 'INVALID_REQUEST') && error.hasRequestId &&
    error.code !== null && requestRejections.has(error.code) &&
    !error.hasGrantFields;
}

export async function beginOrResumeExchange(
  admin: SupabaseClient, scope: ExchangeScope, publicToken: string, signal: AbortSignal,
  {
    checkOnce = false,
    prepare = preparePlaidRequest<ProviderGrant>,
    permitsEnrollment = permitsNewPlaidEnrollment,
    permitsPaidEnrollment = permitsPaidPlaidEnrollment,
    waitForConfirmation = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)),
  } = {},
) {
  const prepareDispatch = () => prepare('/item/public_token/exchange', { public_token: publicToken }, scope.p_environment);
  let dispatch: ReturnType<typeof prepare> | undefined;
  // Keep the Sandbox preflight. For production, resolve the exact receipt
  // before checking new enrollment access or reading provider credentials.
  if (scope.p_environment === 'sandbox') {
    try {
      dispatch = prepareDispatch();
    } catch {
      throw new HttpError(503, 'The bank service is unavailable. Try again later.');
    }
  }
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(publicToken));
  const fingerprint = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
  const stopped = () => new HttpError(409, 'This bank connection attempt was cancelled.');
  if (signal.aborted) throw stopped();

  const args = { ...scope, p_fingerprint: fingerprint };
  const { data: initial, error: claimError } = await admin.rpc('begin_plaid_exchange', args).single<Claim>();
  if (claimError || !initial) throw new HttpError(409, 'Could not start linking this bank in your current household.');
  let claim = initial;
  let dispatchBefore: number | undefined;
  if (scope.p_environment === 'production' && initial.phase === 'fresh') {
    // The client and signed Link completion can arrive in either order.
    // Only recheck an explicit pending result with no lease. A lost RPC
    // response might already have spent the last unit and must not loop.
    const delays = [250, 500, 1000, 2000, 3000];
    for (let index = 0; ; index++) {
      if (signal.aborted) throw stopped();
      const allowPilot = permitsEnrollment(scope.p_environment, scope.p_owner_id);
      const allowPaid = permitsPaidEnrollment(scope.p_environment);
      if (!allowPilot && !allowPaid) throw new PlaidEnrollmentPaused();
      const claimStartedAt = performance.now();
      const request = allowPaid
        ? admin.rpc('claim_plaid_live_exchange_v3', { ...args, p_allow_pilot: allowPilot })
        : admin.rpc('claim_plaid_pilot_exchange_v2', args);
      const { data: reserved, error } = await request.single<Claim & { dispatch_budget_ms: number | null }>();
      if (error || !reserved || reserved.phase === 'paused') throw new PlaidEnrollmentPaused();
      if (reserved.phase === 'pending') {
        if (signal.aborted) throw stopped();
        if (reserved.claim_id !== null || reserved.dispatch_budget_ms !== null) {
          throw new HttpError(409, 'Could not verify this bank connection. Review Bank connections.');
        }
        if (checkOnce || index >= delays.length) throw new PlaidLinkConfirmationPending();
        await waitForConfirmation(delays[index]);
        continue;
      }
      claim = reserved;
      // Every new live attempt has a 90-second lease, even without a
      // Connect policy. Reject stale worker/database combinations that
      // omit the lease limit or return only a far-future provider cutoff.
      const budget = reserved.dispatch_budget_ms;
      dispatchBefore = budget === null || budget > 60_000 ? claimStartedAt : plaidDispatchBefore(budget, claimStartedAt);
      break;
    }
  }
  if (claim.phase === 'busy') throw new PlaidLinkExchangeBusy();
  if (!claim.claim_id || (claim.phase !== 'exchange' && claim.phase !== 'resume')) {
    throw new HttpError(409, 'Review Bank connections before trying to link this bank again.');
  }

  const attempt = { p_fingerprint: fingerprint, p_attempt_id: claim.claim_id };
  if (claim.phase === 'resume') return { attempt, stagedNewGrant: false };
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
  if (scope.p_environment === 'production' && initial.phase === 'exchange') {
    // An older database can grant an unbudgeted production lease. Close it
    // without dispatching, even when the Edge pilot setting is enabled.
    await close('not_dispatched');
    throw new PlaidEnrollmentPaused();
  }
  if (dispatchBefore !== undefined && performance.now() >= dispatchBefore) {
    await close('not_dispatched');
    throw new PlaidEnrollmentPaused();
  }
  if (!dispatch) {
    try {
      dispatch = prepareDispatch();
    } catch {
      await close('not_dispatched');
      throw new HttpError(503, 'The bank service is unavailable. Check Bank connections before trying again.');
    }
  }

  let exchanged: ProviderGrant;
  try {
    exchanged = await dispatch(AbortSignal.timeout(25_000), dispatchBefore);
  } catch (error) {
    if (dispatchBefore !== undefined && error instanceof PlaidDispatchWindowClosed) {
      await close('not_dispatched');
      throw new PlaidEnrollmentPaused();
    }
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
  return { attempt, stagedNewGrant: true };
}
