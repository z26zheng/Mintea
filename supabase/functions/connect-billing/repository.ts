import type { SupabaseClient } from '../_shared/supabase.ts';
import { HttpError } from '../_shared/http.ts';
import { evidenceArguments, type VerifiedEvent } from './verified.ts';
import type { StripeOutcome } from './stripe.ts';

type Args = Record<string, unknown>;
type RecordRead = 'read_connect_billing' | 'read_connect_billing_owner' | 'read_connect_pending_checkout' |
  'begin_connect_checkout' | 'begin_connect_restore' | 'read_connect_balance_quota';
type Control = 'reserve_connect_billing_request' | 'record_connect_stripe_session' |
  'connect_sales_funded' | 'connect_store_retirements_confirmed' | 'apply_verified_connect_event';
export type BillingDatabase = {
  one<T>(name: RecordRead, args: Args): Promise<T | null>;
  check(name: Control, args: Args): Promise<boolean>;
};

export const unavailable = () => new HttpError(503, 'Could not verify the current plan. Check its status before trying again.');
// The NOWAIT scope guard returns the same 42501 for a busy profile and a
// revoked session. Re-run the full authorization on a fresh read. Only the
// initial scope failure qualifies, before even the idempotent subject insert.
// Never replay a reservation, checkout, restore, provider request or event.
const statusReads = new Set<RecordRead | Control>([
  'read_connect_billing', 'read_connect_billing_owner', 'read_connect_pending_checkout',
  'read_connect_balance_quota', 'connect_sales_funded',
]);
async function withScopeRetry<T extends { error: { code: string; message: string } | null }>(
  name: RecordRead | Control, read: (signal: AbortSignal) => PromiseLike<T>,
): Promise<T> {
  const signal = AbortSignal.timeout(5000);
  const delays = [35, 100];
  for (let attempt = 0;; attempt++) {
    const result = await read(signal);
    if (result.error?.code !== '42501' || result.error.message !== 'Could not verify the billing scope' ||
        !statusReads.has(name) || attempt >= delays.length || signal.aborted) return result;
    await new Promise(resolve => setTimeout(resolve, delays[attempt] + Math.floor(Math.random() * 25)));
    if (signal.aborted) return result;
  }
}

export function billingDatabase(client: SupabaseClient): BillingDatabase {
  return {
    async one<T>(name: RecordRead, args: Args) {
      const result = await withScopeRetry(name, signal => client.rpc(name, args).abortSignal(signal).maybeSingle<T>());
      if (result.error) throw unavailable();
      return result.data;
    },
    async check(name, args) {
      const result = await withScopeRetry(name, signal => client.rpc(name, args).abortSignal(signal));
      if (result.error || typeof result.data !== 'boolean') throw unavailable();
      return result.data;
    },
  };
}

export async function persistEvent(db: BillingDatabase, event: VerifiedEvent, restoreId?: string) {
  const evidence = evidenceArguments(event, restoreId);
  if (event.checkRetiredLineages) {
    if (event.source === 'stripe' || !event.storeTerm || (event.status !== 'lapsed' && event.status !== 'refunded')) {
      throw unavailable();
    }
    evidence.p_provider_closed = await db.check('connect_store_retirements_confirmed', {
      p_billing_subject: event.subject, p_source: event.source, p_app: event.storeTerm.app,
      p_lineage: event.lineage, p_predecessors: event.checkRetiredLineages,
    });
  }
  if (!await db.check('apply_verified_connect_event', evidence)) throw unavailable();
}

export async function settleStripe(db: BillingDatabase, result: StripeOutcome) {
  if (result.kind === 'event') await persistEvent(db, result.event);
  else if (result.kind === 'expired' && !await db.check('record_connect_stripe_session', {
    p_billing_subject: result.subject, p_checkout_id: result.checkoutId, p_stripe_session: result.sessionId, p_expired: true,
  })) throw unavailable();
}
