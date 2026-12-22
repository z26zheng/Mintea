import { handler, json } from '../_shared/http.ts';
import { refreshNotificationConditions } from '../_shared/notificationEvaluation.ts';
import { requireCaller } from '../_shared/supabase.ts';

Deno.serve(
  handler(async (req) => {
    const caller = await requireCaller(req);
    return json(await refreshNotificationConditions(caller));
  }),
);
