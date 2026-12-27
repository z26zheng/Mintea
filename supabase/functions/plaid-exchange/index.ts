/** Exchange a single-use Plaid token and keep partial account setup recoverable. */
import { handler, json, readJson, HttpError } from '../_shared/http.ts';
import { PlaidEnrollmentPaused, plaidEnrollmentPausedResponse } from '../_shared/plaidEnrollment.ts';
import { householdPlaidEnvironment, loadItemForCaller, requireCaller } from '../_shared/supabase.ts';
import { finishPlaidSetup } from '../_shared/plaidSetup.ts';
import { beginOrResumeExchange } from './exchange.ts';
import { recoverSavedAuthorization, recoveryAction } from './recovery.ts';
import { isExchangeStatusRequest, readExchangeStatus } from './status.ts';

type Body = { publicToken?: unknown; phoneNumber?: unknown };
type Attached = { phase: string; saved_item_id: string | null };

Deno.serve(handler(async (req) => {
  const caller = await requireCaller(req);
  const body = await readJson<Body | null>(req);
  const recovery = recoveryAction(body);
  const statusRequest = !recovery && isExchangeStatusRequest(body);
  if (req.method !== 'POST') throw new HttpError(405, 'Use POST.');

  const bearer = req.headers.get('Authorization')!.slice(7);
  const { data, error } = await caller.admin.auth.getClaims(bearer);
  const claims = data?.claims;
  if (error || claims?.sub !== caller.userId || !claims.session_id || !claims.aal) {
    throw new HttpError(401, 'Verify your sign-in.');
  }
  if (recovery) {
    return recoverSavedAuthorization(caller.admin, {
      p_owner_id: caller.userId, p_household_id: caller.householdId, p_environment: await householdPlaidEnvironment(caller),
      p_session_id: claims.session_id, p_aal: claims.aal,
    }, recovery, req.signal);
  }
  if (statusRequest) {
    const environment = await householdPlaidEnvironment(caller);
    const status = await readExchangeStatus(caller, environment, claims.session_id, claims.aal);
    const response = json({ status });
    response.headers.set('Cache-Control', 'private, no-store');
    return response;
  }

  const { publicToken, phoneNumber } = body ?? {};
  if (typeof publicToken !== 'string' || publicToken.length === 0 || publicToken.length > 1024) {
    throw new HttpError(400, 'Restart Plaid Link to connect this bank.');
  }
  if (phoneNumber !== undefined && (typeof phoneNumber !== 'string' || !/^\+[1-9]\d{7,14}$/.test(phoneNumber))) {
    throw new HttpError(400, 'Enter a valid phone number including its country code.');
  }

  const environment = await householdPlaidEnvironment(caller);
  const scope = {
    p_owner_id: caller.userId, p_household_id: caller.householdId, p_environment: environment,
    p_session_id: claims.session_id, p_aal: claims.aal,
  };
  let attempt;
  try {
    attempt = await beginOrResumeExchange(caller.admin, scope, publicToken, req.signal);
  } catch (error) {
    if (error instanceof PlaidEnrollmentPaused) return plaidEnrollmentPausedResponse();
    throw error;
  }

  const { data: attached, error: attachError } = await caller.admin.rpc('attach_plaid_exchange', {
    ...scope, ...attempt, p_phone: phoneNumber ?? null,
  }).single<Attached>();
  if (attachError || attached?.phase !== 'saved' || !attached.saved_item_id) {
    throw new HttpError(503, 'Could not finish saving the bank connection. Review Bank connections.');
  }
  const itemId = attached.saved_item_id;
  const item = await loadItemForCaller(caller, itemId);
  try {
    const result = await finishPlaidSetup(caller.admin, {
      id: item.id, ownerId: item.ownerUserId, householdId: caller.householdId,
      accessToken: item.accessToken, plaidEnvironment: item.plaidEnvironment,
    });
    return json({ itemId, institutionName: result.institution_name, accountsLinked: result.accounts_linked, setupPending: result.setup_pending });
  } catch (failure) {
    if (failure instanceof HttpError && failure.status === 409) throw failure;
    // The Item and its token now belong to the workspace. The next Refresh
    // or same-token retry resumes setup without a second exchange.
    return json({ itemId, institutionName: null, accountsLinked: 0, setupPending: true });
  }
}));
