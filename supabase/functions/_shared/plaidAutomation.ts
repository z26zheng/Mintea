import { HttpError } from './http.ts';
import type { PlaidEnvironment } from './plaidEnvironment.ts';
import type { SupabaseClient } from './supabase.ts';

const maximumBudgetMs = 395_000;
const automationDeadlines = new WeakMap<AbortSignal, { expiresAt: number; abort: () => void }>();

export class PlaidAutomationPaused extends Error {
  constructor() {
    super('Bank refresh is paused.');
  }
}

/** Check the clock before dispatch even when the timer callback has not run. */
export function checkPlaidAutomationDeadline(signal?: AbortSignal) {
  if (!signal) return;
  const deadline = automationDeadlines.get(signal);
  if (!signal.aborted && deadline && performance.now() >= deadline.expiresAt) deadline.abort();
  if (signal.reason instanceof PlaidAutomationPaused) throw signal.reason;
}

/** A null signal pauses provider work. Keep the supplied deadline for Sandbox
 * and unmanaged Items. Clip managed work to its current authorized period. */
export async function plaidAutomationSignal(
  admin: SupabaseClient,
  householdId: string,
  item: { id: string; plaidEnvironment: PlaidEnvironment },
  signal?: AbortSignal,
): Promise<AbortSignal | null | undefined> {
  if (item.plaidEnvironment !== 'production') return signal;
  checkPlaidAutomationDeadline(signal);
  signal?.throwIfAborted();
  const startedAt = performance.now();
  const timeout = AbortSignal.timeout(3000);
  const { data: budget, error } = await admin.rpc('read_plaid_automation_budget_v1', {
    p_item_id: item.id, p_household_id: householdId,
  }).abortSignal(signal ? AbortSignal.any([signal, timeout]) : timeout);
  checkPlaidAutomationDeadline(signal);
  signal?.throwIfAborted();
  if (error || timeout.aborted) throw new HttpError(503, 'Could not verify bank refresh availability.');
  if (budget === null) return signal;
  if (typeof budget !== 'number' || !Number.isSafeInteger(budget) || budget < 0 || budget > maximumBudgetMs) {
    throw new HttpError(503, 'Could not verify bank refresh availability.');
  }
  const expiresAt = startedAt + budget;
  const remaining = Math.floor(expiresAt - performance.now());
  if (remaining <= 0) {
    if (budget < maximumBudgetMs) return null;
    throw new HttpError(503, 'Could not verify bank refresh availability.');
  }
  const prior = signal && automationDeadlines.get(signal);
  if (prior && prior.expiresAt <= expiresAt) return signal;
  const controller = new AbortController();
  // The RPC caps the budget even when coverage extends beyond this worker.
  const abort = () => controller.abort(budget < maximumBudgetMs ? new PlaidAutomationPaused() : undefined);
  AbortSignal.timeout(remaining).addEventListener('abort', abort, { once: true, signal: controller.signal });
  const dispatch = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  automationDeadlines.set(dispatch, { expiresAt, abort });
  return dispatch;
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
