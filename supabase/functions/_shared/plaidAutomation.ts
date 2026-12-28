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

type Item = { id: string; householdId: string; plaidEnvironment: PlaidEnvironment };
type Action = { kind: 'transactions' | 'setup' }
  | { kind: 'balance'; observedAt: string }
  | { kind: 'current'; leaseId: string }
  | { kind: 'review'; reviewId: string; expiresAt: string | null };

export type PlaidDispatch = {
  signal: AbortSignal | undefined;
  revision: string | null;
  accountIds: string[] | null;
};

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

/** Verify the server's current scope at each dispatch, including Sandbox.
 * A null account list is the original unrestricted Item. An empty list never
 * grants a provider request. The deadline includes the RPC's round trip. */
export async function plaidPermissionDispatch(
  admin: SupabaseClient, item: Item, action: Action, signal?: AbortSignal,
): Promise<PlaidDispatch> {
  checkPlaidAutomationDeadline(signal);
  signal?.throwIfAborted();
  const startedAt = performance.now();
  const timeout = AbortSignal.timeout(3000);
  const { data, error } = await admin.rpc('read_plaid_permission_dispatch', {
    p_item_id: item.id, p_household_id: item.householdId, p_kind: action.kind,
    p_claim_id: action.kind === 'review' ? action.reviewId : action.kind === 'current' ? action.leaseId : null,
    p_observation_at: action.kind === 'balance' ? action.observedAt : null,
    p_expires_at: action.kind === 'review' ? action.expiresAt : null,
  }).abortSignal(signal ? AbortSignal.any([signal, timeout]) : timeout);
  checkPlaidAutomationDeadline(signal);
  signal?.throwIfAborted();
  const unavailable = () => new HttpError(503, 'Could not verify bank refresh availability.');
  if (error || timeout.aborted || !data) throw unavailable();
  const { budget_ms: budget, revision, account_ids: ids } = data;
  if (budget === 0) throw new PlaidAutomationPaused();
  if ((revision !== null && (typeof revision !== 'string' || !uuid.test(revision))) ||
      (action.kind === 'review' ? revision !== action.reviewId || ids !== null :
        (revision === null) !== (ids === null)) ||
      (ids !== null && (!Array.isArray(ids) || !ids.length || ids.length > 1000 ||
        ids.some(id => typeof id !== 'string' || id.length > 512 || !id || id.trim() !== id) ||
        new Set(ids).size !== ids.length))) throw unavailable();
  const dispatch = { signal, revision, accountIds: ids };
  if (budget === null) return dispatch;
  if (typeof budget !== 'number' || !Number.isSafeInteger(budget) || budget < 0 || budget > maximumBudgetMs) {
    throw unavailable();
  }
  const expiresAt = startedAt + budget;
  const remaining = Math.floor(expiresAt - performance.now());
  if (remaining <= 0) {
    if (budget < maximumBudgetMs) throw new PlaidAutomationPaused();
    throw new HttpError(503, 'Could not verify bank refresh availability.');
  }
  const prior = signal && automationDeadlines.get(signal);
  if (prior && prior.expiresAt <= expiresAt) return dispatch;
  const controller = new AbortController();
  // The RPC caps the budget even when coverage extends beyond this worker.
  const abort = () => controller.abort(budget < maximumBudgetMs ? new PlaidAutomationPaused() : undefined);
  AbortSignal.timeout(remaining).addEventListener('abort', abort, { once: true, signal: controller.signal });
  dispatch.signal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  automationDeadlines.set(dispatch.signal, { expiresAt, abort });
  return dispatch;
}

export async function plaidAutomationSignal(
  admin: SupabaseClient, householdId: string, item: Omit<Item, 'householdId'>, signal?: AbortSignal,
): Promise<AbortSignal | null | undefined> {
  try {
    return (await plaidPermissionDispatch(admin, { ...item, householdId }, { kind: 'transactions' }, signal)).signal;
  } catch (error) {
    if (error instanceof PlaidAutomationPaused) return null;
    throw error;
  }
}

/** Ask for only the allowed accounts when the provider endpoint supports it.
 * Never send an empty list, which some providers interpret as every account. */
export function plaidAccountOptions(scope: PlaidDispatch) {
  return scope.accountIds ? { options: { account_ids: scope.accountIds } } : {};
}

export function scopedPlaidAccounts<T extends { account_id: string }>(rows: T[], scope: PlaidDispatch) {
  if (!scope.accountIds) return rows;
  const granted = new Set(scope.accountIds);
  return rows.filter(row => granted.has(row.account_id));
}
