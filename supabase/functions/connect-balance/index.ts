import { connectBalance, type BalanceReceipt } from './action.ts';
import { handler, HttpError } from '../_shared/http.ts';
import { plaid, type PlaidAccount } from '../_shared/plaid.ts';
import { plaidAccountOptions, plaidPermissionDispatch, scopedPlaidAccounts } from '../_shared/plaidAutomation.ts';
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
    load: async (accessToken, dispatchBefore, itemId, leaseId) => {
      const dispatch = await plaidPermissionDispatch(caller.admin, {
        id: itemId, householdId: caller.householdId, plaidEnvironment: 'production',
      }, { kind: 'current', leaseId });
      const { accounts } = await plaid<{ accounts: PlaidAccount[] }>(
        '/accounts/balance/get', { access_token: accessToken, ...plaidAccountOptions(dispatch) },
        'production', dispatch.signal, dispatchBefore,
      );
      return { accounts: scopedPlaidAccounts(accounts, dispatch) };
    },
  });
}));
