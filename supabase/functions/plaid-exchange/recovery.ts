import { HttpError, json } from '../_shared/http.ts';
import type { SupabaseClient } from '../_shared/supabase.ts';
import type { ExchangeScope } from './exchange.ts';

type RecoveryAction = { action: 'review-saved' } | { action: 'finish-saved'; selector: string };
const selectorPattern = /^[a-f0-9]{64}$/;
const itemPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const unavailable = () => new HttpError(503, 'Could not verify the bank authorization. Check Bank connections again.');

export function recoveryAction(input: unknown): RecoveryAction | null {
  if (!input || typeof input !== 'object' || !('action' in input) ||
    (input.action !== 'review-saved' && input.action !== 'finish-saved')) return null;
  if (!Array.isArray(input) && Object.hasOwn(input, 'action')) {
    const keys = Object.keys(input).length;
    if (input.action === 'review-saved' && keys === 1) return { action: 'review-saved' };
    if (input.action === 'finish-saved' && keys === 2 && 'selector' in input && Object.hasOwn(input, 'selector') &&
      typeof input.selector === 'string' && selectorPattern.test(input.selector)) {
      return { action: 'finish-saved', selector: input.selector };
    }
  }
  throw new HttpError(400, 'Invalid saved bank authorization request.');
}

export function bankReviewInstant(value: unknown): string {
  // PostgREST renders timestamptz in the database session's time zone.
  // Validate the calendar fields before applying that offset. Date.parse
  // alone normalizes impossible days and 24:00 into the following day.
  if (typeof value !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00))$/.test(value)) throw unavailable();
  const wallTime = value.slice(0, 19);
  const local = Date.parse(wallTime + 'Z');
  if (!Number.isFinite(local) || new Date(local).toISOString().slice(0, 19) !== wallTime) throw unavailable();
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) throw unavailable();
  return new Date(ms).toISOString();
}

function privateResult(data: unknown) {
  const result = json(data);
  result.headers.set('Cache-Control', 'private, no-store');
  return result;
}

/** Recovery is confined to the original session. No Plaid call or initial sync
 * is dispatched until the user separately chooses Refresh in Bank connections. */
export async function recoverSavedAuthorization(
  admin: SupabaseClient, scope: ExchangeScope, request: RecoveryAction, signal: AbortSignal,
) {
  if (signal.aborted) throw new HttpError(409, 'This bank connection review was cancelled.');
  if (request.action === 'review-saved') {
    const { data, error } = await admin.rpc('review_saved_plaid_exchange', scope).abortSignal(signal);
    if (error || !Array.isArray(data) || data.length > 1) throw unavailable();
    if (data.length === 0) return privateResult({ review: null });
    const row = data[0];
    if (!row || typeof row.selector !== 'string' || !selectorPattern.test(row.selector)) throw unavailable();
    const stagedAt = bankReviewInstant(row.staged_at);
    const expiresAt = bankReviewInstant(row.expires_at);
    const now = Date.now();
    if (Date.parse(stagedAt) > now + 30_000 || Date.parse(expiresAt) > now + 630_000 ||
        Date.parse(expiresAt) <= Date.parse(stagedAt) || Date.parse(expiresAt) - Date.parse(stagedAt) > 86_400_000) {
      throw unavailable();
    }
    if (Date.parse(expiresAt) <= now) return privateResult({ review: null });
    return privateResult({ review: { selector: row.selector, stagedAt, expiresAt } });
  }

  // Never accept a phone number, a grant, scope fields or a local Item from
  // this request. A retry can name only the exact review originally shown.
  const { data, error } = await admin.rpc('finish_saved_plaid_exchange', {
    ...scope, p_selector: request.selector, p_phone: null,
  });
  if (error || !Array.isArray(data) || data.length !== 1) throw unavailable();
  const row = data[0];
  if (row?.phase === 'review') {
    throw new HttpError(409, 'Check your saved connections and review the authorization again.');
  }
  if (row?.phase !== 'saved' || typeof row.saved_item_id !== 'string' || !itemPattern.test(row.saved_item_id)) {
    throw unavailable();
  }
  return privateResult({ itemId: row.saved_item_id });
}
