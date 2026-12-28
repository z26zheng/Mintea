import type { EmailConfig } from '../_shared/email.ts';
import type { SupabaseClient } from '../_shared/supabase.ts';
import { requestWithin } from './deadline.ts';
import { dispatchRecipient, type DeliveryOptions } from './delivery.ts';

const SCHEDULE_PAGE_SIZE = 5;

export async function dispatchScheduledOptionalNotices(
  admin: SupabaseClient, config: EmailConfig, cursor: string | null, options: DeliveryOptions = {},
) {
  const found = await requestWithin(() => admin.rpc('notification_dispatch_recipients', {
    p_after_user_id: cursor,
    p_limit: SCHEDULE_PAGE_SIZE + 1,
  }), options.requestTimeoutMs);
  const scopes = found?.data;
  if (found?.error || !Array.isArray(scopes) || scopes.length > SCHEDULE_PAGE_SIZE + 1) {
    throw new Error('Could not load notification recipients');
  }

  const page = (scopes as { user_id: string; household_id: string }[]).slice(0, SCHEDULE_PAGE_SIZE);
  const result = { attempted: 0, sent: 0, suppressed: 0, failed: 0, failedRecipients: 0 };
  let uncertain = 0;
  let deferred = 0;
  let rateLimited = 0;
  let retryAfterSeconds = 0;
  const dispatched = await Promise.allSettled(page.map(({ user_id, household_id }) =>
    dispatchRecipient({ admin, userId: user_id, householdId: household_id }, config, options)));
  for (const item of dispatched) {
    if (item.status === 'rejected') {
      result.failedRecipients += 1;
      continue;
    }
    result.attempted += item.value.attempted;
    result.sent += item.value.sent;
    result.suppressed += item.value.suppressed;
    result.failed += item.value.failed;
    uncertain += item.value.uncertain ?? 0;
    deferred += item.value.deferred ?? 0;
    rateLimited += item.value.rateLimited ?? 0;
    retryAfterSeconds = Math.max(retryAfterSeconds, item.value.retryAfterSeconds ?? 0);
  }
  const followingCursor = scopes.length > SCHEDULE_PAGE_SIZE ? page.at(-1)?.user_id : null;
  return {
    ...result,
    ...(uncertain ? { uncertain } : {}),
    ...(deferred ? { deferred } : {}),
    ...(rateLimited ? { rateLimited } : {}),
    ...(retryAfterSeconds ? { retryAfterSeconds } : {}),
    nextCursor: retryAfterSeconds ? cursor : followingCursor,
  };
}
