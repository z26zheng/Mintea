import { HttpError } from '../_shared/http.ts';
import type { PlaidEnvironment } from '../_shared/plaidEnvironment.ts';
import type { Caller } from '../_shared/supabase.ts';

type ExchangeStatus = 'pending' | 'uncertain' | 'none';

export function isExchangeStatusRequest(body: unknown): boolean {
  if (!body || typeof body !== 'object' || !('action' in body)) return false;
  if (body.action !== 'status' || !Object.hasOwn(body, 'action') || Object.keys(body).length !== 1) {
    throw new HttpError(400, 'Invalid bank connection status request.');
  }
  return true;
}

export async function readExchangeStatus(
  { admin, userId, householdId }: Caller,
  environment: PlaidEnvironment,
  sessionId: string,
  assurance: string,
): Promise<ExchangeStatus> {
  const { data, error } = await admin.rpc('read_plaid_exchange_status', {
    p_owner_id: userId,
    p_household_id: householdId,
    p_environment: environment,
    p_session_id: sessionId,
    p_aal: assurance,
  });
  if (error?.code === '42501') throw new HttpError(403, 'Could not verify your current household.');
  if (error || (data !== 'pending' && data !== 'uncertain' && data !== 'none')) {
    throw new HttpError(503, 'Could not check bank connection status. Try again.');
  }
  return data;
}
