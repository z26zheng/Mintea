import { handler, HttpError } from '../_shared/http.ts';
import { requireCaller, requireCallerSession } from '../_shared/supabase.ts';
import { billingAction } from './actions.ts';
import { billingDatabase, unavailable } from './repository.ts';
import { storeVerifier } from './revenuecat.ts';
import { stripeAdapter } from './stripe.ts';

Deno.serve(handler(async req => {
  const caller = await requireCaller(req);
  const session = await requireCallerSession(req, caller);
  const get = (key: string) => Deno.env.get(key);
  try {
    return await billingAction(req, {
      scope: { p_user_id: caller.userId, p_household_id: caller.householdId, ...session },
      db: billingDatabase(caller.admin), get, stripe: stripeAdapter(get), stores: storeVerifier(get),
    });
  } catch (failure) {
    if (failure instanceof HttpError) throw failure;
    throw unavailable();
  }
}));
