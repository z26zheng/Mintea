import type { SupabaseClient } from '../_shared/supabase.ts';
import { HttpError } from '../_shared/http.ts';
import { evidenceArguments, type VerifiedEvent } from './verified.ts';
import type { StripeOutcome } from './stripe.ts';

type Args = Record<string, unknown>;
type RecordRead = 'read_connect_billing' | 'read_connect_billing_owner' | 'read_connect_pending_checkout' |
  'begin_connect_checkout' | 'begin_connect_restore' | 'read_connect_balance_quota';
type Control = 'reserve_connect_billing_request' | 'record_connect_stripe_session' |
  'connect_sales_funded' | 'apply_verified_connect_event';
export type BillingDatabase = {
  one<T>(name: RecordRead, args: Args): Promise<T | null>;
  check(name: Control, args: Args): Promise<boolean>;
};

export const unavailable = () => new HttpError(503, 'Could not verify the current plan. Check its status before trying again.');
export function billingDatabase(client: SupabaseClient): BillingDatabase {
  return {
    async one<T>(name: RecordRead, args: Args) {
      const result = await client.rpc(name, args).abortSignal(AbortSignal.timeout(5000)).maybeSingle<T>();
      if (result.error) throw unavailable();
      return result.data;
    },
    async check(name, args) {
      const result = await client.rpc(name, args).abortSignal(AbortSignal.timeout(5000));
      if (result.error || typeof result.data !== 'boolean') throw unavailable();
      return result.data;
    },
  };
}

export async function persistEvent(db: BillingDatabase, event: VerifiedEvent, restoreId?: string) {
  if (!await db.check('apply_verified_connect_event', evidenceArguments(event, restoreId))) throw unavailable();
}

export async function settleStripe(db: BillingDatabase, result: StripeOutcome) {
  if (result.kind === 'event') await persistEvent(db, result.event);
  else if (result.kind === 'expired' && !await db.check('record_connect_stripe_session', {
    p_billing_subject: result.subject, p_checkout_id: result.checkoutId, p_stripe_session: result.sessionId, p_expired: true,
  })) throw unavailable();
}
