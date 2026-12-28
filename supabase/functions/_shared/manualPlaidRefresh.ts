import type { Caller } from './supabase.ts';

export type RefreshDeferral = {
  itemId: string;
  reason: 'in_progress' | 'recent' | 'retry_later';
  retryAfterSeconds: number;
};

async function finish(caller: Caller, itemId: string, leaseId: string, succeeded: boolean) {
  try {
    const { error } = await caller.admin.rpc('finish_manual_plaid_refresh', {
      p_item_id: itemId, p_lease_id: leaseId, p_succeeded: succeeded,
    }).abortSignal(AbortSignal.timeout(3000));
    if (error) console.warn('Could not finish the bank refresh reservation');
  } catch {
    console.warn('Could not finish the bank refresh reservation');
  }
}

export async function claimManualRefresh(
  caller: Caller,
  itemId: string,
  reconnect: boolean,
  signal: AbortSignal,
): Promise<{ leaseId: string; finish: (succeeded: boolean) => Promise<void> } | { deferral: RefreshDeferral } | null> {
  if (signal.aborted) return null;
  const leaseId = crypto.randomUUID();
  const settle = (succeeded: boolean) => finish(caller, itemId, leaseId, succeeded);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(3000)]);
  try {
    const { data: claim, error } = await caller.admin.rpc('claim_manual_plaid_refresh', {
      p_item_id: itemId, p_household_id: caller.householdId, p_owner_id: caller.userId,
      p_lease_id: leaseId, p_reconnect: reconnect,
    }).abortSignal(deadline).single<{ outcome: string; retry_after_seconds: number | null }>();
    if (!deadline.aborted && !error && claim) {
      if (claim.outcome === 'granted' && claim.retry_after_seconds === null) return { leaseId, finish: settle };
      if (claim.outcome === 'unavailable' && claim.retry_after_seconds === null) return null;
      const reason = claim.outcome;
      const seconds = claim.retry_after_seconds;
      if ((reason === 'in_progress' || reason === 'recent' || reason === 'retry_later') &&
          typeof seconds === 'number' && Number.isSafeInteger(seconds) && seconds > 0 && seconds <= 420) {
        return { deferral: { itemId, reason, retryAfterSeconds: seconds } };
      }
    }
  } catch {
    // A failed read can conceal a committed claim. Only this token may close it.
  }
  await settle(false);
  return null;
}
