import { withServicePreflight } from '../_shared/servicePreflight.ts';
import { serviceClient } from '../_shared/supabase.ts';
import { createEmailFeedbackHandler } from './handler.ts';

Deno.serve(withServicePreflight(createEmailFeedbackHandler({
  getSigningSecret: () => Deno.env.get('RESEND_NOTIFICATION_WEBHOOK_SECRET'),
  record: async ({ providerId, email, reason }) => {
    const { data, error } = await serviceClient().rpc('record_notification_email_feedback', {
      p_provider_id: providerId,
      p_email: email,
      p_reason: reason,
    });
    if (error || (data !== 'acknowledged' && data !== 'retry')) throw new Error('Email feedback unavailable');
    return data;
  },
  unsubscribe: async (digest) => {
    const { data, error } = await serviceClient().rpc('unsubscribe_notification_email', { p_token_digest: digest });
    if (error || typeof data !== 'boolean') throw new Error('Alert unsubscribe unavailable');
    return data;
  },
})));
