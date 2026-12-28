import { HttpError, json, readJson } from '../_shared/http.ts';
import { requireCaller, serviceClient } from '../_shared/supabase.ts';
import { dispatchAccessNotices } from './access.ts';
import { createNotificationDispatchHandler, isScheduler } from './handler.ts';
import { dispatchRecipient } from './delivery.ts';
import { dispatchScheduledOptionalNotices } from './scheduler.ts';

const USER_ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

Deno.serve(createNotificationDispatchHandler(async (req, config) => {
  if (!isScheduler(req)) return json(await dispatchRecipient(await requireCaller(req), config));

  const body = await readJson<{ afterUserId?: string | null }>(req);
  const cursor = body?.afterUserId;
  if (cursor != null && (typeof cursor !== 'string' || !USER_ID.test(cursor))) {
    throw new HttpError(400, 'Invalid dispatch cursor');
  }

  return json(await dispatchScheduledOptionalNotices(serviceClient(), config, cursor ?? null));
}, {
  dispatchAccess: async (_req, config) => json(await dispatchAccessNotices(serviceClient(), config)),
}));
