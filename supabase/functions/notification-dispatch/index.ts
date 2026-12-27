import { timingSafeEqual } from 'node:crypto';
import { HttpError, json, readJson } from '../_shared/http.ts';
import { requireCaller, serviceClient } from '../_shared/supabase.ts';
import { createNotificationDispatchHandler } from './handler.ts';
import { dispatchRecipient } from './delivery.ts';

const SCHEDULE_PAGE_SIZE = 5;
const USER_ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const encoder = new TextEncoder();

function isScheduler(req: Request): boolean {
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const authorization = req.headers.get('Authorization');
  if (!serviceKey || !authorization) return false;
  const expected = encoder.encode(`Bearer ${serviceKey}`);
  const provided = encoder.encode(authorization);
  return expected.length === provided.length && timingSafeEqual(expected, provided);
}

Deno.serve(createNotificationDispatchHandler(async (req, config) => {
  if (!isScheduler(req)) return json(await dispatchRecipient(await requireCaller(req), config));

  const body = await readJson<{ afterUserId?: string }>(req);
  const cursor = body?.afterUserId;
  if (cursor !== undefined && (typeof cursor !== 'string' || !USER_ID.test(cursor))) {
    throw new HttpError(400, 'Invalid dispatch cursor');
  }

  const admin = serviceClient();
  const { data: scopes, error } = await admin.rpc('notification_dispatch_recipients', {
    p_after_user_id: cursor ?? null,
    p_limit: SCHEDULE_PAGE_SIZE + 1,
  });
  if (error || !scopes) throw new Error('Could not load notification recipients');

  const page = (scopes as { user_id: string; household_id: string }[]).slice(0, SCHEDULE_PAGE_SIZE);
  const result = { attempted: 0, sent: 0, suppressed: 0, failed: 0, failedRecipients: 0 };
  const dispatched = await Promise.allSettled(page.map(({ user_id, household_id }) =>
    dispatchRecipient({ admin, userId: user_id, householdId: household_id }, config)));
  for (const item of dispatched) {
    if (item.status === 'rejected') {
      result.failedRecipients += 1;
      continue;
    }
    result.attempted += item.value.attempted;
    result.sent += item.value.sent;
    result.suppressed += item.value.suppressed;
    result.failed += item.value.failed;
  }
  return json({
    ...result,
    nextCursor: scopes.length > SCHEDULE_PAGE_SIZE ? page.at(-1)?.user_id : null,
  });
}));
