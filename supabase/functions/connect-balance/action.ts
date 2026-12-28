import { HttpError, json, readJson } from '../_shared/http.ts';
import { PlaidApiError, PlaidDispatchWindowClosed, toCents } from '../_shared/plaid.ts';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const utcMonthBoundary = /^\d{4}-(0[1-9]|1[0-2])-01T00:00:00\.000Z$/;
const publicStatuses = new Set([
  'available', 'disabled', 'unavailable', 'used', 'cooldown', 'in_progress',
  'completed', 'incomplete', 'failed', 'unconfirmed', 'period_changed',
]);

type BalanceScope = {
  p_user_id: string;
  p_household_id: string;
  p_session_id: string;
  p_aal: string;
};

type RpcName = 'read_connect_balance' | 'begin_connect_balance' | 'finish_connect_balance';
export type BalanceReceipt = {
  status: string;
  resets_at?: string | null;
  retry_at?: string | null;
  observed_at?: string | null;
  lease_id?: string | null;
  access_token?: string | null;
  dispatch_window_ms?: number | null;
};

type Worker = {
  scope: BalanceScope;
  rpc: (name: RpcName, args: Record<string, unknown>) => Promise<BalanceReceipt>;
  load: (accessToken: string, dispatchBefore: number, itemId: string, leaseId: string) => Promise<unknown>;
};

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

function timestamp(value: string | null | undefined) {
  if (typeof value !== 'string') return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

function response(receipt: BalanceReceipt) {
  if (!publicStatuses.has(receipt.status)) throw new HttpError(503, 'Could not verify the current balance request.');
  const result = json({
    status: receipt.status,
    resetsAt: timestamp(receipt.resets_at),
    retryAt: timestamp(receipt.retry_at),
    observedAt: timestamp(receipt.observed_at),
  });
  result.headers.set('Cache-Control', 'private, no-store');
  return result;
}

function cents(amount: unknown) {
  if (typeof amount !== 'number') return null;
  const value = toCents(amount);
  return Number.isSafeInteger(value) ? value : null;
}

function observations(result: unknown) {
  const accounts = object(result)?.accounts;
  if (!Array.isArray(accounts)) throw new Error('Invalid bank response');
  return accounts.map((value) => {
    const account = object(value);
    const balances = object(account?.balances);
    const id = account?.account_id;
    if (!balances || typeof id !== 'string' || !id.trim()) throw new Error('Invalid bank account observation');
    const currency = balances.iso_currency_code ?? balances.unofficial_currency_code;
    const limit = cents(balances.limit);
    return {
      plaid_account_id: id,
      currency: typeof currency === 'string' ? currency : null,
      current_cents: cents(balances.current),
      available_cents: cents(balances.available),
      limit_cents: limit !== null && limit >= 0 ? limit : null,
    };
  });
}

function confirmedFailure(error: unknown) {
  return error instanceof PlaidDispatchWindowClosed || error instanceof HttpError ||
    (error instanceof PlaidApiError && error.status >= 400 && error.status < 500 && !!error.code);
}

export async function connectBalance(req: Request, { scope, rpc, load }: Worker): Promise<Response> {
  if (req.method !== 'POST') throw new HttpError(405, 'Use POST for current balances.');
  const body = object(await readJson<unknown>(req));
  if (!body || body.householdId !== scope.p_household_id || (body.action !== 'status' && body.action !== 'refresh') ||
    typeof body.itemId !== 'string' || !uuid.test(body.itemId) ||
    (body.requestId !== undefined && (typeof body.requestId !== 'string' || !uuid.test(body.requestId)))) {
    throw new HttpError(400, 'Choose one connected bank.');
  }

  const args = { ...scope, p_item_id: body.itemId, p_request_id: body.requestId ?? null };
  if (body.action === 'status') return response(await rpc('read_connect_balance', args));
  if (body.confirmed !== true || !body.requestId ||
    typeof body.expectedResetsAt !== 'string' || !utcMonthBoundary.test(body.expectedResetsAt)) {
    throw new HttpError(400, 'Confirm one current balance request for the displayed month.');
  }

  const unknown = { status: 'unconfirmed', resets_at: body.expectedResetsAt };
  // The database reports milliseconds remaining when it issues the receipt.
  // Start our monotonic timer before the RPC so transit can only shorten it.
  const requestingAt = performance.now();
  let claim: BalanceReceipt;
  try {
    claim = await rpc('begin_connect_balance', { ...args, p_expected_resets_at: body.expectedResetsAt });
  } catch {
    return response(unknown);
  }
  if (claim.status !== 'dispatch') return response(claim);
  if (typeof claim.lease_id !== 'string' || !uuid.test(claim.lease_id)) return response(unknown);

  let outcome = 'failed';
  let accounts = null;
  const remaining = claim.dispatch_window_ms;
  if (typeof remaining === 'number' && Number.isSafeInteger(remaining) && remaining > 0 && remaining <= 30_000 &&
    typeof claim.access_token === 'string' && claim.access_token && performance.now() < requestingAt + remaining) {
    try {
      accounts = observations(await load(claim.access_token, requestingAt + remaining, body.itemId, claim.lease_id));
      outcome = 'received';
    } catch (error) {
      if (!confirmedFailure(error)) outcome = 'unconfirmed';
    }
  }

  const finish = () => rpc('finish_connect_balance', {
    ...args, p_lease_id: claim.lease_id, p_outcome: outcome, p_accounts: accounts,
  });
  try {
    return response(await finish());
  } catch {
    // Retry only the database receipt with the exact same observations.
    // The bank call above is issued at most once per confirmed request.
    try { return response(await finish()); }
    catch { return response(unknown); }
  }
}
