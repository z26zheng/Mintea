import { HttpError } from '../_shared/http.ts';
import type { PlaidEnvironment } from '../_shared/plaidEnvironment.ts';
import type { Caller } from '../_shared/supabase.ts';

type ExchangeStatus = 'pending' | 'uncertain' | 'none';
type CountResult = { count: number | null; error: unknown };
const recentAttemptMs = 24 * 60 * 60_000;

export function isExchangeStatusRequest(body: unknown): boolean {
  if (!body || typeof body !== 'object' || !('action' in body)) return false;
  if (body.action !== 'status' || !Object.hasOwn(body, 'action') || Object.keys(body).length !== 1) {
    throw new HttpError(400, 'Invalid bank connection status request.');
  }
  return true;
}

function checkedCount({ count, error }: CountResult): number {
  if (error || count === null || !Number.isSafeInteger(count) || count < 0) {
    throw new HttpError(503, 'Could not check bank connection status. Try again.');
  }
  return count;
}

export async function readExchangeStatus(
  { admin, userId, householdId }: Caller,
  environment: PlaidEnvironment,
  now = Date.now(),
): Promise<ExchangeStatus> {
  const current = new Date(now).toISOString();
  const recent = new Date(now - recentAttemptMs).toISOString();
  const countOptions = { head: true, count: 'exact' } as const;
  const unresolved = () => admin.from('plaid_exchange_requests').select('lease_expires_at', countOptions)
    .eq('owner_user_id', userId).eq('household_id', householdId).eq('environment', environment)
    .is('local_item_id', null);

  const [pending, uncertain] = await Promise.all([
    unresolved().is('closed_at', null).or(`provider_access_token.not.is.null,lease_expires_at.gt.${current}`),
    // A consumed, unrecorded authorization can leave an expired or closed
    // receipt. Report recent evidence without treating it as a live lease.
    unresolved().is('provider_item_id', null).gte('lease_expires_at', recent),
  ]);
  const pendingCount = checkedCount(pending);
  const uncertainCount = checkedCount(uncertain);

  // The service client bypasses RLS. Recheck the original scope after reading
  // receipts so a household or environment change retires the response.
  const scope = await Promise.all([
    admin.from('profiles').select('id', countOptions).eq('id', userId).eq('household_id', householdId),
    admin.from('household_members').select('user_id', countOptions).eq('user_id', userId).eq('household_id', householdId),
    admin.from('households').select('id', countOptions).eq('id', householdId).eq('plaid_environment', environment),
  ]);
  if (scope.map(checkedCount).some((count) => count !== 1)) {
    throw new HttpError(403, 'Could not verify your current household.');
  }

  if (pendingCount > 0) return 'pending';
  // None means no open lease, escrow, or recent ambiguous receipt in this
  // scope. An already-attached Item is visible through Bank connections.
  return uncertainCount > 0 ? 'uncertain' : 'none';
}
