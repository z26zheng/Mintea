import { handler, HttpError, json, readJson } from '../_shared/http.ts';
import { requireEnv } from '../_shared/plaid.ts';
import { requireCaller } from '../_shared/supabase.ts';
import { requireStripeSecret, stripeRequest } from '../_shared/stripe.ts';

type Body = {
  plan?: 'monthly' | 'annual';
  idempotencyKey?: string;
};

type StripeCheckoutSession = {
  id: string;
  url: string | null;
  customer: string | null;
};

function priceConfiguration(plan: Body['plan']): {
  identifier: string;
  priceId: string;
} {
  if (plan === 'monthly') {
    return {
      identifier: 'premium_monthly',
      priceId: requireEnv('STRIPE_MONTHLY_PRICE_ID'),
    };
  }
  if (plan === 'annual') {
    return {
      identifier: 'premium_annual',
      priceId: requireEnv('STRIPE_ANNUAL_PRICE_ID'),
    };
  }
  throw new HttpError(400, 'Choose a monthly or annual plan');
}

function safeIdempotencyKey(value: string | undefined): string {
  const key = value?.trim() ?? '';
  if (key.length < 8 || key.length > 200 || /[^a-zA-Z0-9._:-]/.test(key)) {
    throw new HttpError(400, 'A valid checkout idempotency key is required');
  }
  return key;
}

function formValue(params: URLSearchParams, key: string, value: string): void {
  params.set(key, value);
}

Deno.serve(
  handler(async (req) => {
    const caller = await requireCaller(req);
    const body = await readJson<Body>(req);
    const { identifier, priceId } = priceConfiguration(body.plan);
    const idempotencyKey = safeIdempotencyKey(body.idempotencyKey);
    requireStripeSecret();
    const successUrl = requireEnv('STRIPE_CHECKOUT_SUCCESS_URL');
    const cancelUrl = requireEnv('STRIPE_CHECKOUT_CANCEL_URL');

    const { data: existing, error: existingError } = await caller.admin
      .from('subscription_checkout_sessions')
      .select('stripe_session_id, stripe_customer_id, status, checkout_url')
      .eq('household_id', caller.householdId)
      .eq('idempotency_key', idempotencyKey)
      .maybeSingle();
    if (existingError) throw new HttpError(500, existingError.message);
    if (existing?.checkout_url && ['open', 'completed'].includes(existing.status as string)) {
      return json({
        sessionId: existing.stripe_session_id,
        url: existing.checkout_url,
        reused: true,
      });
    }
    if (existing?.status === 'creating') {
      throw new HttpError(409, 'That checkout is already being created; retry shortly');
    }

    const { data: plan, error: planError } = await caller.admin
      .from('subscription_plans')
      .select('id')
      .eq('identifier', identifier)
      .eq('is_active', true)
      .single();
    if (planError || !plan) throw new HttpError(500, 'Subscription plan is not configured');

    const { data: entitlement, error: entitlementError } = await caller.admin
      .from('household_entitlements')
      .select('provider, provider_customer_id, source, status')
      .eq('household_id', caller.householdId)
      .single();
    if (entitlementError) throw new HttpError(500, entitlementError.message);
    if (
      entitlement?.provider === 'stripe' &&
      ['trialing', 'active', 'cancelling', 'past_due'].includes(entitlement.status as string)
    ) {
      throw new HttpError(
        409,
        'This household already has web billing; use the Stripe billing portal to change or cancel it',
      );
    }

    let reserveError: { message?: string } | null = null;
    if (existing?.status === 'failed' || existing?.status === 'expired') {
      const { error } = await caller.admin
        .from('subscription_checkout_sessions')
        .update({
          user_id: caller.userId,
          plan_id: plan.id,
          stripe_price_id: priceId,
          status: 'creating',
          failure_code: null,
        })
        .eq('household_id', caller.householdId)
        .eq('idempotency_key', idempotencyKey);
      reserveError = error;
    } else if (!existing) {
      const { error } = await caller.admin
        .from('subscription_checkout_sessions')
        .insert({
          household_id: caller.householdId,
          user_id: caller.userId,
          plan_id: plan.id,
          stripe_price_id: priceId,
          idempotency_key: idempotencyKey,
        });
      reserveError = error;
    }
    if (reserveError) {
      const { data: raced } = await caller.admin
        .from('subscription_checkout_sessions')
        .select('stripe_session_id, checkout_url, status')
        .eq('household_id', caller.householdId)
        .eq('idempotency_key', idempotencyKey)
        .maybeSingle();
      if (raced?.checkout_url && ['open', 'completed'].includes(raced.status as string)) {
        return json({
          sessionId: raced.stripe_session_id,
          url: raced.checkout_url,
          reused: true,
        });
      }
      throw new HttpError(409, 'That checkout is already being created; retry shortly');
    }

    // Non-secret price IDs are copied into the server-side mapping before the
    // first Stripe event arrives. The client never chooses the mapping.
    const { error: mappingError } = await caller.admin.rpc(
      'configure_stripe_price_mapping',
      { p_plan_identifier: identifier, p_price_id: priceId },
    );
    if (mappingError) {
      await caller.admin
        .from('subscription_checkout_sessions')
        .update({ status: 'failed', failure_code: 'price_mapping' })
        .eq('household_id', caller.householdId)
        .eq('idempotency_key', idempotencyKey);
      throw new HttpError(500, 'Could not configure the Stripe price mapping');
    }

    const params = new URLSearchParams();
    formValue(params, 'mode', 'subscription');
    formValue(params, 'line_items[0][price]', priceId);
    formValue(params, 'line_items[0][quantity]', '1');
    formValue(params, 'success_url', successUrl);
    formValue(params, 'cancel_url', cancelUrl);
    formValue(params, 'automatic_tax[enabled]', 'true');
    formValue(params, 'allow_promotion_codes', 'true');
    formValue(params, 'client_reference_id', caller.userId);
    formValue(params, 'metadata[household_id]', caller.householdId);
    formValue(params, 'metadata[mintea_user_id]', caller.userId);
    formValue(params, 'metadata[plan_identifier]', identifier);
    formValue(params, 'metadata[price_id]', priceId);
    formValue(params, 'subscription_data[metadata][household_id]', caller.householdId);
    formValue(params, 'subscription_data[metadata][mintea_user_id]', caller.userId);
    formValue(params, 'subscription_data[metadata][plan_identifier]', identifier);
    formValue(params, 'subscription_data[metadata][price_id]', priceId);

    if (
      entitlement?.provider === 'stripe' &&
      entitlement.provider_customer_id
    ) {
      formValue(params, 'customer', entitlement.provider_customer_id as string);
    } else {
      formValue(params, 'customer_creation', 'always');
    }

    try {
      const session = await stripeRequest<StripeCheckoutSession>(
        'checkout/sessions',
        params,
        `mintea-checkout-${caller.householdId}-${idempotencyKey}`,
      );
      if (!session.url) throw new HttpError(502, 'Stripe returned no checkout URL');

      const { error: updateError } = await caller.admin
        .from('subscription_checkout_sessions')
        .update({
          stripe_session_id: session.id,
          stripe_customer_id: session.customer,
          status: 'open',
          checkout_url: session.url,
        })
        .eq('household_id', caller.householdId)
        .eq('idempotency_key', idempotencyKey);
      if (updateError) throw new HttpError(500, updateError.message);

      return json({ sessionId: session.id, url: session.url, reused: false });
    } catch (error) {
      await caller.admin
        .from('subscription_checkout_sessions')
        .update({
          status: 'failed',
          failure_code: error instanceof HttpError ? String(error.status) : 'stripe_request',
        })
        .eq('household_id', caller.householdId)
        .eq('idempotency_key', idempotencyKey);
      throw error;
    }
  }),
);
