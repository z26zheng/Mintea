import { handler, HttpError, json } from '../_shared/http.ts';
import { requireEnv } from '../_shared/plaid.ts';
import {
  constantTimeSecretEqual,
  parseRevenueCatEvent,
  verifyRevenueCatWebhookSignature,
  type RevenueCatWebhookBody,
} from '../_shared/revenuecat.ts';
import { serviceClient } from '../_shared/supabase.ts';

/**
 * RevenueCat calls this function without a Supabase user session. The static
 * Authorization secret is required, and deployments may additionally set the
 * current HMAC signing secret. Nothing is sent to the database until both
 * checks pass.
 */
Deno.serve(
  handler(async (req) => {
    const expectedAuthorization = requireEnv('REVENUECAT_WEBHOOK_AUTH');
    const receivedAuthorization = req.headers.get('Authorization');

    if (
      !receivedAuthorization ||
      !constantTimeSecretEqual(
        receivedAuthorization,
        expectedAuthorization,
      )
    ) {
      throw new HttpError(401, 'Invalid webhook authorization');
    }

    const rawBody = await req.text();
    const signingSecret = Deno.env.get('REVENUECAT_WEBHOOK_SIGNING_SECRET');

    if (
      signingSecret &&
      !(await verifyRevenueCatWebhookSignature(
        rawBody,
        req.headers.get('X-RevenueCat-Webhook-Signature'),
        signingSecret,
      ))
    ) {
      throw new HttpError(401, 'Invalid webhook signature');
    }

    let body: RevenueCatWebhookBody;
    try {
      const parsed = JSON.parse(rawBody) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('body is not an object');
      }
      body = parsed as RevenueCatWebhookBody;
    } catch {
      throw new HttpError(400, 'Expected a JSON body');
    }

    if (!body.event || typeof body.event !== 'object') {
      throw new HttpError(400, 'RevenueCat event is missing');
    }

    const event = parseRevenueCatEvent(body.event);
    if (!event) {
      throw new HttpError(400, 'RevenueCat event is invalid');
    }

    const admin = serviceClient();
    const { data, error } = await admin.rpc('apply_revenuecat_event', {
      p_event_id: event.id,
      p_event_type: event.type,
      p_app_user_id: event.app_user_id,
      p_product_id: event.product_id,
      p_entitlement_ids: event.entitlement_ids,
      p_store: event.store,
      p_environment: event.environment,
      p_provider_customer_id: event.provider_customer_id,
      p_provider_subscription_id: event.provider_subscription_id,
      p_period_type: event.period_type,
      p_period_start: event.period_start,
      p_period_end: event.period_end,
      p_event_at: event.event_at,
      p_cancel_reason: event.cancel_reason,
      p_expiration_reason: event.expiration_reason,
      p_ownership_type: event.ownership_type,
      p_payload: body,
    });

    if (error) {
      // Keep a server-side, non-payload alert when the provider call cannot be
      // applied. The alert write is best-effort so it never changes the
      // provider-facing retry response or exposes database details.
      const { error: alertError } = await admin.rpc('record_subscription_webhook_failure', {
        p_provider: 'revenuecat',
        p_provider_event_id: event.id,
        p_message: 'RevenueCat event could not be applied',
        p_metadata: { event_type: event.type },
      });
      if (alertError) console.error('Could not record subscription webhook alert');
      throw new HttpError(500, 'Could not apply RevenueCat event');
    }

    return json({ received: true, result: data?.[0] ?? null });
  }),
);
