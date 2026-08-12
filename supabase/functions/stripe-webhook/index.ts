import { handler, HttpError, json } from '../_shared/http.ts';
import { requireEnv } from '../_shared/plaid.ts';
import { parseStripeEvent, verifyStripeWebhookSignature } from '../_shared/stripe.ts';
import { serviceClient } from '../_shared/supabase.ts';

/** Stripe calls this function without a Supabase session. */
Deno.serve(
  handler(async (req) => {
    const rawBody = await req.text();
    const signingSecret = requireEnv('STRIPE_WEBHOOK_SIGNING_SECRET');
    if (
      !(await verifyStripeWebhookSignature(
        rawBody,
        req.headers.get('Stripe-Signature'),
        signingSecret,
      ))
    ) {
      throw new HttpError(401, 'Invalid Stripe webhook signature');
    }

    let body: unknown;
    try {
      body = JSON.parse(rawBody) as unknown;
    } catch {
      throw new HttpError(400, 'Expected a JSON body');
    }

    const event = parseStripeEvent(body);
    if (!event) throw new HttpError(400, 'Stripe event is invalid');

    const admin = serviceClient();
    const { data, error } = await admin.rpc('apply_stripe_event', {
      p_event_id: event.id,
      p_event_type: event.type,
      p_app_user_id: event.app_user_id,
      p_provider_customer_id: event.provider_customer_id,
      p_provider_subscription_id: event.provider_subscription_id,
      p_product_id: event.product_id,
      p_stripe_status: event.stripe_status,
      p_period_start: event.period_start,
      p_period_end: event.period_end,
      p_cancel_at_period_end: event.cancel_at_period_end,
      p_event_at: event.event_at,
      p_payload: body,
    });

    if (error) {
      const { error: alertError } = await admin.rpc('record_subscription_webhook_failure', {
        p_provider: 'stripe',
        p_provider_event_id: event.id,
        p_message: 'Stripe event could not be applied',
        p_metadata: { event_type: event.type },
      });
      if (alertError) console.error('Could not record Stripe webhook alert');
      throw new HttpError(500, 'Could not apply Stripe event');
    }

    return json({ received: true, result: data?.[0] ?? null });
  }),
);
