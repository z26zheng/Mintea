/** Revoke the provider authorization, then atomically apply the local disposition. */
import { handler, json, readJson, HttpError } from '../_shared/http.ts';
import { removePlaidAuthorization, PlaidApiError } from '../_shared/plaid.ts';
import { parsePlaidEnvironment } from '../_shared/plaidEnvironment.ts';
import { requireCaller } from '../_shared/supabase.ts';
import { isAlreadyDisconnected } from '../_shared/accountDeletion.ts';
import { parseDisconnectRequest, type Mode } from './disconnectRequest.ts';

type Outcome = { mode: Mode; accounts_kept: number; accounts_removed: number };
type Claim = Outcome & {
  state: 'completed' | 'busy' | 'different_mode' | 'provider' | 'ready';
  attempt_id: string | null;
  access_token: string | null;
  environment: string | null;
};

const response = (result: Outcome) => json({
  removed: true, mode: result.mode, accountsKept: result.accounts_kept, accountsRemoved: result.accounts_removed,
});

Deno.serve(handler(async (req) => {
  const caller = await requireCaller(req);
  const { itemId, mode, expectedLastAccountId } = parseDisconnectRequest(await readJson(req));

  const scope = { p_item_id: itemId, p_household_id: caller.householdId, p_owner_id: caller.userId };
  const begin = expectedLastAccountId === undefined
    ? caller.admin.rpc('begin_plaid_disconnect', { ...scope, p_mode: mode })
    : caller.admin.rpc('begin_guarded_plaid_disconnect', {
      ...scope, p_mode: mode, p_expected_account_id: expectedLastAccountId,
    });
  const { data: claim, error } = await begin.single<Claim>();
  if (error || !claim) {
    if (error?.code === 'P0002') throw new HttpError(404, 'Connection not found.');
    if (error?.code === 'MPL03') throw new HttpError(409, 'This connection has changed. Reload it before disconnecting.');
    if (error?.code === '55000') throw new HttpError(409, 'The connection needs its credentials or account ownership reviewed before it can be disconnected.');
    throw new HttpError(503, 'Could not start the bank disconnection. Try again.');
  }

  if (claim.state === 'completed') return response(claim);
  if (claim.state === 'busy') throw new HttpError(409, 'The bank is already disconnecting. Try again shortly.');
  if (claim.state === 'different_mode') {
    throw new HttpError(409, claim.mode === 'keep'
      ? 'This connection started disconnecting with Keep accounts. Choose Keep accounts to finish.'
      : 'This connection started disconnecting with Remove accounts from reports. Choose that option to finish.');
  }
  if (!claim.attempt_id) throw new HttpError(503, 'Could not prepare the bank disconnection. Try again.');

  const attempt = { ...scope, p_attempt_id: claim.attempt_id };
  let releaseAttempt = false;
  try {
    if (claim.state === 'provider') {
      if (!claim.access_token) throw new HttpError(409, 'This connection is missing bank credentials.');
      try {
        await removePlaidAuthorization(claim.access_token,
          parsePlaidEnvironment(claim.environment), AbortSignal.timeout(25000));
      } catch (failure) {
        if (!(failure instanceof PlaidApiError && isAlreadyDisconnected(failure.code))) {
          // Release early only after an explicit refusal. An ambiguous response
          // may have reached Plaid and gets the full lease before another call.
          releaseAttempt = failure instanceof PlaidApiError && failure.status >= 400 && failure.status < 500;
          throw new HttpError(502, 'The bank disconnection could not be confirmed. Try the same option again shortly.');
        }
      }

      const confirmed = await caller.admin.rpc('record_plaid_disconnect_provider', attempt);
      if (confirmed.error || confirmed.data !== true) {
        throw new HttpError(503, 'The bank is disconnected. Try the same option again to finish updating Mintea.');
      }
    }

    releaseAttempt = true;
    const result = await caller.admin.rpc('finish_plaid_disconnect', attempt).single<Outcome>();
    if (result.error || !result.data) {
      throw new HttpError(503, 'The bank is disconnected. Try the same option again to finish updating Mintea.');
    }
    releaseAttempt = false;
    return response(result.data);
  } finally {
    if (releaseAttempt) {
      try {
        const released = await caller.admin.rpc('release_plaid_disconnect_attempt', attempt);
        if (released.error) console.warn('Could not release bank disconnection attempt', { code: released.error.code });
      } catch {
        console.warn('Could not release bank disconnection attempt');
      }
    }
  }
}));
