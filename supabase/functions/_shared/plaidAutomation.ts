import { HttpError } from './http.ts';
import type { PlaidEnvironment } from './plaidEnvironment.ts';
import type { SupabaseClient } from './supabase.ts';

/** A null signal pauses provider work. Keep the supplied deadline for Sandbox
 * and unmanaged Items. Clip managed work to its current authorized period. */
export async function plaidAutomationSignal(
  admin: SupabaseClient,
  householdId: string,
  item: { id: string; plaidEnvironment: PlaidEnvironment },
  signal?: AbortSignal,
): Promise<AbortSignal | null | undefined> {
  if (item.plaidEnvironment !== 'production') return signal;
  const startedAt = performance.now();
  const timeout = AbortSignal.timeout(3000);
  const { data: budget, error } = await admin.rpc('read_plaid_automation_budget_v1', {
    p_item_id: item.id, p_household_id: householdId,
  }).abortSignal(signal ? AbortSignal.any([signal, timeout]) : timeout);
  if (error || timeout.aborted) throw new HttpError(503, 'Could not verify bank refresh availability.');
  if (budget === null) return signal;
  if (typeof budget !== 'number' || !Number.isSafeInteger(budget) || budget < 0 || budget > 395_000) {
    throw new HttpError(503, 'Could not verify bank refresh availability.');
  }
  const remaining = Math.floor(budget - (performance.now() - startedAt));
  if (remaining <= 0) return null;
  const cutoff = AbortSignal.timeout(remaining);
  return signal ? AbortSignal.any([signal, cutoff]) : cutoff;
}


export class PlaidAutomationPaused extends Error {
  constructor() {
    super('Bank refresh is paused.');
  }
}

/** Recheck at the dispatch site. A previous stage's signal only limits time. */
export async function plaidAutomationDispatchSignal(
  admin: SupabaseClient,
  item: { id: string; householdId: string; plaidEnvironment: PlaidEnvironment },
  signal?: AbortSignal,
): Promise<AbortSignal | undefined> {
  signal?.throwIfAborted();
  const dispatch = await plaidAutomationSignal(admin, item.householdId, item, signal);
  if (dispatch === null) throw new PlaidAutomationPaused();
  return dispatch;
}
