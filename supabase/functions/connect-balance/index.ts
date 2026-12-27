import { connectBalance, type BalanceReceipt } from './action.ts';
import { handler, HttpError } from '../_shared/http.ts';
import { plaid } from '../_shared/plaid.ts';
import { requireCaller, requireCallerSession } from '../_shared/supabase.ts';

Deno.serve(handler(async (req) => {
  const caller = await requireCaller(req);
  const session = await requireCallerSession(req, caller);
  return await connectBalance(req, {
    scope: { ...session, p_user_id: caller.userId, p_household_id: caller.householdId },
    rpc: async (name, args) => {
      const { data, error } = await caller.admin.rpc(name, args).abortSignal(AbortSignal.timeout(4500)).single<BalanceReceipt>();
      if (error || !data) throw new HttpError(503, 'Could not verify the current balance request.');
      return data;
    },
    load: (accessToken, dispatchBefore) => plaid(
      '/accounts/balance/get', { access_token: accessToken }, 'production', undefined, dispatchBefore,
    ),
  });
}));
