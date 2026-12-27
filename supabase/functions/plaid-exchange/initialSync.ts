import { claimManualRefresh } from '../_shared/manualPlaidRefresh.ts';
import { plaidAutomationSignal } from '../_shared/plaidAutomation.ts';
import type { PlaidEnvironment } from '../_shared/plaidEnvironment.ts';
import { finishPlaidSetup } from '../_shared/plaidSetup.ts';
import type { Caller } from '../_shared/supabase.ts';
import { syncTransactions } from '../_shared/sync.ts';

type InitialItem = {
  setup_pending: boolean;
  plaid_item_secrets: { access_token: string } | { access_token: string }[] | null;
};

async function completeInitialSync(caller: Caller, itemId: string, environment: PlaidEnvironment) {
  // Give provider calls a deadline independent of the Link request. The
  // shared reservation outlasts it, including when the worker is interrupted.
  const signal = AbortSignal.timeout(60_000);
  const lock = await claimManualRefresh(caller, itemId, false, signal);
  if (!lock || 'deferral' in lock) return;

  let succeeded = false;
  try {
    const { admin, householdId, userId: ownerId } = caller;
    // A manual refresh or verified webhook may have already loaded history.
    const { data: item, error } = await admin.from('plaid_items')
      .select('setup_pending,plaid_item_secrets(access_token)')
      .eq('id', itemId).eq('household_id', householdId).eq('owner_user_id', ownerId)
      .eq('plaid_environment', environment).neq('status', 'revoked').is('disconnect_requested_at', null)
      .is('transactions_cursor', null).abortSignal(signal).maybeSingle<InitialItem>();
    if (error) throw error;
    const secrets = item?.plaid_item_secrets;
    const secret = Array.isArray(secrets) ? (secrets.length === 1 ? secrets[0] : null) : secrets;
    const accessToken = secret?.access_token;
    if (!item || !accessToken || signal.aborted) return;

    const context = { id: itemId, householdId, accessToken, plaidEnvironment: environment, cursor: null };
    const dispatchSignal = await plaidAutomationSignal(admin, householdId, context, signal);
    if (dispatchSignal === null) return;
    if (item.setup_pending) {
      const setup = await finishPlaidSetup(admin, { ...context, ownerId }, dispatchSignal);
      if (setup.setup_pending || dispatchSignal?.aborted) return;
    }
    const sync = await syncTransactions(admin, context, dispatchSignal);
    succeeded = (sync.applied || sync.superseded) && !sync.historyPending && !sync.reviewRequired;
  } finally {
    await lock.finish(succeeded);
  }
}

export function scheduleInitialPlaidSync(caller: Caller, itemId: string, environment: PlaidEnvironment): boolean {
  const runtime = (globalThis as typeof globalThis & { EdgeRuntime?: { waitUntil?: (job: Promise<void>) => void } }).EdgeRuntime;
  if (typeof runtime?.waitUntil !== 'function') return false;

  // Wait for successful registration before making any provider requests.
  // A runtime that rejects registration leaves the foreground path in charge.
  let registered = false;
  const job = Promise.resolve().then(async () => {
    if (registered) await completeInitialSync(caller, itemId, environment);
  }).catch(() => console.warn('Initial bank sync was deferred'));
  try {
    runtime.waitUntil(job);
    registered = true;
  } catch {
    return false;
  }
  return true;
}
