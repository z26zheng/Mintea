/** Exchange a single-use Plaid token and keep partial account setup recoverable. */
import { handler, json, readJson, HttpError } from '../_shared/http.ts';
import { liveBankSetupOpen } from '../_shared/bankLaunchScope.ts';
import { permitsNewPlaidEnrollment, permitsPaidPlaidEnrollment, PlaidEnrollmentPaused, plaidEnrollmentPausedResponse } from '../_shared/plaidEnrollment.ts';
import { plaidAutomationSignal } from '../_shared/plaidAutomation.ts';
import { householdPlaidEnvironment, loadItemForCaller, requireCaller, requireCallerSession } from '../_shared/supabase.ts';
import { finishPlaidSetup } from '../_shared/plaidSetup.ts';
import { beginOrResumeExchange, PlaidLinkConfirmationPending, PlaidLinkExchangeBusy } from './exchange.ts';
import { scheduleInitialPlaidSync } from './initialSync.ts';
import { recoverSavedAuthorization, recoveryAction } from './recovery.ts';
import { isExchangeStatusRequest, isLinkAvailabilityRequest, readExchangeStatus, readLinkAvailability } from './status.ts';

type Body = { action?: unknown; publicToken?: unknown; phoneNumber?: unknown; initialSync?: unknown };
type Attached = { phase: string; saved_item_id: string | null };

Deno.serve(handler(async (req) => {
  const caller = await requireCaller(req);
  const body = await readJson<Body | null>(req);
  const recovery = recoveryAction(body);
  const continuing = body?.action === 'continue-link';
  const availabilityRequest = isLinkAvailabilityRequest(body);
  const statusRequest = !recovery && !continuing && !availabilityRequest && isExchangeStatusRequest(body);
  if (req.method !== 'POST') throw new HttpError(405, 'Use POST.');

  const session = await requireCallerSession(req, caller);
  const environment = await householdPlaidEnvironment(caller);
  const liveSetupHeld = environment === 'production' && !liveBankSetupOpen;
  if (recovery) {
    if (liveSetupHeld) {
      if (recovery.action === 'finish-saved') return plaidEnrollmentPausedResponse();
      const response = json({ review: null });
      response.headers.set('Cache-Control', 'private, no-store');
      return response;
    }
    return recoverSavedAuthorization(caller.admin, {
      p_owner_id: caller.userId, p_household_id: caller.householdId, p_environment: environment,
      ...session,
    }, recovery, req.signal);
  }
  if (availabilityRequest) {
    const allowPilot = !liveSetupHeld && permitsNewPlaidEnrollment(environment, caller.userId);
    const allowPaid = !liveSetupHeld && permitsPaidPlaidEnrollment(environment);
    const result = environment === 'sandbox'
      ? { availability: 'available', periodEndsAt: null }
      : allowPilot || allowPaid
        ? await readLinkAvailability(caller, session, allowPaid, allowPilot)
        : { availability: 'unavailable', periodEndsAt: null };
    const response = json(result);
    response.headers.set('Cache-Control', 'private, no-store');
    return response;
  }
  if (statusRequest) {
    const status = await readExchangeStatus(caller, environment, session.p_session_id, session.p_aal);
    const response = json({ status });
    response.headers.set('Cache-Control', 'private, no-store');
    return response;
  }
  // A late token or saved retry could otherwise attach a staged grant
  // without contacting Plaid. Keep it in the existing reconciliation flow.
  if (liveSetupHeld) return plaidEnrollmentPausedResponse();

  const { publicToken, phoneNumber } = body ?? {};
  if (typeof publicToken !== 'string' || publicToken.length === 0 || publicToken.length > 1024) {
    throw new HttpError(400, 'Restart Plaid Link to connect this bank.');
  }
  if (phoneNumber !== undefined && (typeof phoneNumber !== 'string' || !/^\+[1-9]\d{7,14}$/.test(phoneNumber))) {
    throw new HttpError(400, 'Enter a valid phone number including its country code.');
  }

  if (continuing && (environment !== 'production' ||
    Object.keys(body ?? {}).some(key => key !== 'action' && key !== 'publicToken' && key !== 'phoneNumber'))) {
    throw new HttpError(400, 'This retry must use the original live bank connection.');
  }
  const scope = {
    p_owner_id: caller.userId, p_household_id: caller.householdId, p_environment: environment,
    ...session,
  };
  let exchange;
  try {
    exchange = await beginOrResumeExchange(caller.admin, scope, publicToken, req.signal, { checkOnce: continuing });
  } catch (error) {
    if (error instanceof PlaidEnrollmentPaused) return plaidEnrollmentPausedResponse();
    if (error instanceof PlaidLinkConfirmationPending || error instanceof PlaidLinkExchangeBusy) {
      const response = json({ code: error.code, error: error.message }, error.status);
      response.headers.set('Cache-Control', 'private, no-store');
      return response;
    }
    throw error;
  }

  const { data: attached, error: attachError } = await caller.admin.rpc('attach_plaid_exchange', {
    ...scope, ...exchange.attempt, p_phone: phoneNumber ?? null,
  }).single<Attached>();
  if (attachError || attached?.phase !== 'saved' || !attached.saved_item_id) {
    throw new HttpError(503, 'Could not finish saving the bank connection. Review Bank connections.');
  }
  const itemId = attached.saved_item_id;
  const saved = { itemId, institutionName: null, accountsLinked: 0 };
  let initialSync: 'scheduled' | 'needs-refresh' | undefined;
  if (!continuing && body?.initialSync === 'background') {
    if (!exchange.stagedNewGrant) initialSync = 'needs-refresh';
    else if (scheduleInitialPlaidSync(caller, itemId, environment)) initialSync = 'scheduled';
  }
  if (continuing || initialSync) {
    const response = json(initialSync ? { ...saved, setupPending: true, initialSync } : saved);
    response.headers.set('Cache-Control', 'private, no-store');
    return response;
  }
  const item = await loadItemForCaller(caller, itemId);
  try {
    const signal = await plaidAutomationSignal(caller.admin, caller.householdId, item);
    if (signal === null) return json({ ...saved, setupPending: true });
    const result = await finishPlaidSetup(caller.admin, {
      id: item.id, ownerId: item.ownerUserId, householdId: caller.householdId,
      accessToken: item.accessToken, plaidEnvironment: item.plaidEnvironment,
    }, signal);
    return json({ itemId, institutionName: result.institution_name, accountsLinked: result.accounts_linked, setupPending: result.setup_pending });
  } catch (failure) {
    if (failure instanceof HttpError && failure.status === 409) throw failure;
    // The Item and its token now belong to the workspace. The next Refresh
    // or same-token retry resumes setup without a second exchange.
    return json({ ...saved, setupPending: true });
  }
}));
