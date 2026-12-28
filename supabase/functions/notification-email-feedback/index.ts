import { withServicePreflight } from '../_shared/servicePreflight.ts';
import { serviceClient } from '../_shared/supabase.ts';
import { createEmailFeedbackHandler } from './handler.ts';

Deno.serve(withServicePreflight(createEmailFeedbackHandler({
  getSigningSecret: () => Deno.env.get('RESEND_NOTIFICATION_WEBHOOK_SECRET'),
  getAppUrl: () => Deno.env.get('MINTEA_APP_URL'),
  record: async (feedback) => {
    const client = serviceClient();
    const { providerId, email, reference } = feedback;
    const receipt = {
      p_provider_id: providerId,
      p_email: email,
    };
    let result;
    if ('outcome' in feedback) {
      result = await client.rpc('record_notification_email_outcome', {
        ...receipt, p_outcome: feedback.outcome, p_occurred_at: feedback.occurredAt, p_reference: reference ?? null,
      });
    } else {
      const suppression = { ...receipt, p_reason: feedback.reason };
      result = await (reference === undefined
        ? client.rpc('record_notification_email_feedback', suppression)
        : client.rpc('record_tagged_notification_email_feedback', { ...suppression, p_reference: reference }));
    }
    const { data, error } = result;
    if (error || (data !== 'acknowledged' && data !== 'retry')) throw new Error('Email feedback unavailable');
    return data;
  },
  unsubscribe: async (digest) => {
    const { data, error } = await serviceClient().rpc('unsubscribe_notification_email', { p_token_digest: digest });
    if (error || typeof data !== 'boolean') throw new Error('Alert unsubscribe unavailable');
    return data;
  },
})));
