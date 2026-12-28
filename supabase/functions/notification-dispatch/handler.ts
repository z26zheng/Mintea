import { timingSafeEqual } from 'node:crypto';
import { approvedDeliverySender, emailConfigFromEnv, type EmailConfig } from '../_shared/email.ts';
import { corsHeaders, handler, HttpError, json } from '../_shared/http.ts';

const encoder = new TextEncoder();
type Dispatch = (request: Request, config: EmailConfig) => Promise<Response>;

export function isScheduler(req: Request, serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')): boolean {
  const authorization = req.headers.get('Authorization');
  if (!serviceKey || !authorization) return false;
  const expected = encoder.encode(`Bearer ${serviceKey}`);
  const provided = encoder.encode(authorization);
  return expected.length === provided.length && timingSafeEqual(expected, provided);
}

export function createNotificationDispatchHandler(
  dispatch: Dispatch,
  {
    enabled = () => Deno.env.get('MINTEA_NOTIFICATION_EMAIL_ENABLED') === 'true',
    accessEnabled = () => Deno.env.get('MINTEA_ACCESS_EMAIL_ENABLED') === 'true',
    authorizeAccess = isScheduler,
    dispatchAccess,
    readConfig = emailConfigFromEnv,
  }: {
    enabled?: () => boolean;
    accessEnabled?: () => boolean;
    authorizeAccess?: (request: Request) => boolean;
    dispatchAccess?: Dispatch;
    readConfig?: () => EmailConfig;
  } = {},
) {
  const route = (run: Dispatch, allow: () => boolean, authorize?: (request: Request) => boolean) =>
    handler(async (request) => {
      if (request.method !== 'POST') throw new HttpError(405, 'Use POST for notification dispatch');
      if (authorize && !authorize(request)) throw new HttpError(401, 'Scheduler authorization required');

      // Check before refreshing conditions, claiming deliveries or reading recipients.
      const config = allow() ? readConfig() : null;
      if (config?.deliveryMode !== 'send' || !approvedDeliverySender(config)) {
        return Response.json({ error: 'Notification email dispatch is paused. Try again after it is enabled.' }, {
          status: 503,
          headers: { ...corsHeaders, 'Cache-Control': 'no-store', 'Retry-After': '60' },
        });
      }
      return run(request, config);
    });

  const optional = route(dispatch, enabled);
  const access = dispatchAccess && route(dispatchAccess, accessEnabled, authorizeAccess);
  return async (request: Request) => {
    const path = new URL(request.url).pathname;
    if (path === '/notification-dispatch' || path === '/functions/v1/notification-dispatch') return optional(request);
    if (access && (path === '/notification-dispatch/access' || path === '/functions/v1/notification-dispatch/access')) {
      return access(request);
    }
    return json({ error: 'Unknown notification dispatch path' }, 404);
  };
}
