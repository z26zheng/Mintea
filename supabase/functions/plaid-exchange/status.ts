import { HttpError } from '../_shared/http.ts';
import type { PlaidEnvironment } from '../_shared/plaidEnvironment.ts';
import type { Caller } from '../_shared/supabase.ts';
import { bankReviewInstant } from './recovery.ts';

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

export function isLinkAvailabilityRequest(body: unknown): boolean {
  if (!body || typeof body !== 'object' || !('action' in body) || body.action !== 'availability-v1') return false;
  if (Array.isArray(body) || !Object.hasOwn(body, 'action') || Object.keys(body).length !== 1) {
    throw new HttpError(400, 'Invalid bank availability request.');
  }
  return true;
}

type LinkAvailability = {
  availability: 'available' | 'unavailable' | 'unknown';
  periodEndsAt: string | null;
};

/** A projection of the current pilot window. The claim remains authoritative.
 * Do not send this request to plaid-link-token. Older workers could treat
 * an unfamiliar action there as an instruction to start a new login. */
export async function readLinkAvailability(
  { admin, userId, householdId }: Caller,
  session: { p_session_id: string; p_aal: string },
  allowPaid = false,
  allowPilot = true,
): Promise<LinkAvailability> {
  const unknown: LinkAvailability = { availability: 'unknown', periodEndsAt: null };
  const scope = { p_owner_id: userId, p_household_id: householdId, ...session };
  const request = allowPaid
    ? admin.rpc('read_plaid_live_availability_v3', { ...scope, p_allow_pilot: allowPilot })
    : admin.rpc('read_plaid_pilot_availability_v1', scope);
  const { data, error } = await request.single<{ availability: unknown; period_ends_at: unknown }>();
  if (error?.code === '42501') throw new HttpError(403, 'Could not verify your current household.');
  if (error || !data || Object.keys(data).length !== 2 ||
      (data.availability !== 'available' && data.availability !== 'unavailable')) return unknown;
  if (data.period_ends_at === null) return { availability: data.availability, periodEndsAt: null };
  let periodEndsAt: string;
  try {
    periodEndsAt = bankReviewInstant(data.period_ends_at);
  } catch {
    return unknown;
  }
  const remaining = Date.parse(periodEndsAt) - Date.now();
  if (remaining <= 0 || remaining > 32 * 86_400_000) return unknown;
  // Time in transit can take an otherwise valid preview inside the cutoff.
  const cutoffMs = (4 * 3600 + 31 * 60 + 30) * 1000;
  return { availability: remaining <= cutoffMs ? 'unavailable' : data.availability, periodEndsAt };
}
