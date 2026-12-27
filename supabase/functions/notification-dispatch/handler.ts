import { emailConfigFromEnv, type EmailConfig } from '../_shared/email.ts';
import { corsHeaders, handler, HttpError } from '../_shared/http.ts';

export function createNotificationDispatchHandler(
  dispatch: (request: Request, config: EmailConfig) => Promise<Response>,
  {
    enabled = () => Deno.env.get('MINTEA_NOTIFICATION_EMAIL_ENABLED') === 'true',
    readConfig = emailConfigFromEnv,
  }: {
    enabled?: () => boolean;
    readConfig?: () => EmailConfig;
  } = {},
) {
  return handler(async (request) => {
    if (request.method !== 'POST') throw new HttpError(405, 'Use POST for notification dispatch');

    // Check before refreshing conditions, claiming deliveries or reading recipients.
    const config = enabled() ? readConfig() : null;
    if (config?.deliveryMode !== 'send') {
      return Response.json({ error: 'Notification email dispatch is paused. Try again after it is enabled.' }, {
        status: 503,
        headers: { ...corsHeaders, 'Cache-Control': 'no-store', 'Retry-After': '60' },
      });
    }
    return dispatch(request, config);
  });
}
