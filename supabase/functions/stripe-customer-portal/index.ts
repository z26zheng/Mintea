import { handler, HttpError, json } from '../_shared/http.ts';
import { requireEnv } from '../_shared/plaid.ts';
import { requireCaller } from '../_shared/supabase.ts';
import { stripeRequest } from '../_shared/stripe.ts';

type StripePortalSession = { url: string };

Deno.serve(
  handler(async (req) => {
    const caller = await requireCaller(req);
    const { data: entitlement, error } = await caller.admin
      .from('household_entitlements')
      .select('provider, provider_customer_id')
      .eq('household_id', caller.householdId)
      .single();

    if (error) throw new HttpError(500, error.message);
    if (entitlement?.provider !== 'stripe' || !entitlement.provider_customer_id) {
      throw new HttpError(404, 'No web billing customer exists for this household');
    }

    const params = new URLSearchParams();
    params.set('customer', entitlement.provider_customer_id as string);
    params.set('return_url', requireEnv('STRIPE_CUSTOMER_PORTAL_RETURN_URL'));

    const session = await stripeRequest<StripePortalSession>(
      'billing_portal/sessions',
      params,
    );
    if (!session.url) throw new HttpError(502, 'Stripe returned no portal URL');
    return json({ url: session.url });
  }),
);
