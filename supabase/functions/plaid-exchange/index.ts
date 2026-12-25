/** Exchange a single-use Plaid token and keep partial account setup recoverable. */
import { handler, json, readJson, HttpError } from '../_shared/http.ts';
import { plaid, PlaidApiError } from '../_shared/plaid.ts';
import { parsePlaidEnvironment } from '../_shared/plaidEnvironment.ts';
import { householdPlaidEnvironment, loadItemForCaller, requireCaller } from '../_shared/supabase.ts';
import { isAlreadyDisconnected } from '../_shared/accountDeletion.ts';
import { finishPlaidSetup } from '../_shared/plaidSetup.ts';
import { isExchangeStatusRequest, readExchangeStatus } from './status.ts';

type Body = { publicToken?: unknown; phoneNumber?: unknown };
type Claim = { phase: string; claim_id: string | null; saved_item_id: string | null; stored_environment: string };
type Attached = { phase: string; saved_item_id: string | null; cleanup_token: string | null; stored_environment: string };
type Exchange = { access_token: string; item_id: string };

async function fingerprint(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function revoke(accessToken: string, environment: ReturnType<typeof parsePlaidEnvironment>): Promise<boolean> {
  try {
    await plaid('/item/remove', { access_token: accessToken }, environment, AbortSignal.timeout(20000));
    return true;
  } catch (error) {
    return error instanceof PlaidApiError && isAlreadyDisconnected(error.code);
  }
}

Deno.serve(handler(async (req) => {
  const caller = await requireCaller(req);
  const body = await readJson<Body | null>(req);
  if (isExchangeStatusRequest(body)) {
    if (req.method !== 'POST') throw new HttpError(405, 'Use POST.');
    const environment = await householdPlaidEnvironment(caller);
    const status = await readExchangeStatus(caller, environment);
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
  const request = { p_owner_id: caller.userId, p_fingerprint: await fingerprint(publicToken) };
  const { data: claim, error: claimError } = await caller.admin.rpc('begin_plaid_exchange', {
    ...request, p_household_id: caller.householdId, p_environment: environment,
  }).single<Claim>();
  if (claimError || !claim) throw new HttpError(409, 'Could not start linking this bank in your current household.');
  if (claim.phase === 'busy') throw new HttpError(409, 'This bank is already being linked. Try again shortly.');
  if (!claim.claim_id || claim.phase === 'closed') throw new HttpError(409, 'This Link session has ended. Restart Plaid Link.');

  const attempt = { ...request, p_attempt_id: claim.claim_id };
  if (claim.phase === 'exchange') {
    let exchanged: Exchange;
    try {
      exchanged = await plaid<Exchange>('/item/public_token/exchange', { public_token: publicToken },
        environment, AbortSignal.timeout(25000));
    } catch (error) {
      if (error instanceof PlaidApiError && error.status >= 400 && error.status < 500) {
        await caller.admin.rpc('close_plaid_exchange', { ...attempt, p_provider_confirmed: false });
        throw new HttpError(409, 'Plaid could not link the bank. Restart Plaid Link.');
      }
      throw new HttpError(503, 'Plaid did not confirm the connection. Try again shortly.');
    }

    const stage = () => caller.admin.rpc('stage_plaid_exchange', {
      ...attempt, p_provider_item_id: exchanged.item_id, p_access_token: exchanged.access_token,
    });
    let recorded = await stage();
    if (recorded.error && recorded.error.code !== '23505') recorded = await stage();
    if (recorded.error || recorded.data !== true) {
      // Revoke an unstored authorization only when we can establish that no
      // existing Item owns it. A duplicate escrow could already be in use.
      const existing = await caller.admin.from('plaid_items').select('id')
        .eq('plaid_item_id', exchanged.item_id).maybeSingle();
      if (!existing.error && !existing.data && recorded.error?.code !== '23505') {
        if (await revoke(exchanged.access_token, environment)) {
          await caller.admin.rpc('close_plaid_exchange', { ...attempt, p_provider_confirmed: true });
        } else {
          // Retain a cleanup record if revocation failed and storage recovered.
          await stage();
        }
      }
      throw new HttpError(503, 'Could not save the bank authorization. Try again from Accounts.');
    }
  }

  let itemId = claim.saved_item_id;
  if (!itemId) {
    const { data: attached, error: attachError } = await caller.admin.rpc('attach_plaid_exchange', {
      ...attempt, p_household_id: caller.householdId, p_phone: phoneNumber ?? null,
    }).single<Attached>();
    if (attachError || !attached) throw new HttpError(503, 'The bank authorization is saved. Retry this Link session to finish setup.');
    if (attached.phase === 'cleanup' && attached.cleanup_token) {
      if (await revoke(attached.cleanup_token, parsePlaidEnvironment(attached.stored_environment))) {
        await caller.admin.rpc('close_plaid_exchange', { ...attempt, p_provider_confirmed: true });
      }
      throw new HttpError(409, 'Your household changed while linking. Try again from your current household.');
    }
    if (attached.phase === 'conflict') throw new HttpError(409, 'That connection is already in use.');
    itemId = attached.saved_item_id;
  }
  if (!itemId) throw new HttpError(503, 'Could not finish saving the bank connection.');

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
