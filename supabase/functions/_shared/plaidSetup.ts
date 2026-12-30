import { isAssetAccount, mapAccountType, plaid, PlaidApiError, preparePlaidRequest, toCents, type InstitutionResponse, type PlaidAccount } from './plaid.ts';
import { plaidAccountOptions, PlaidAutomationPaused, plaidPermissionDispatch, scopedPlaidAccounts } from './plaidAutomation.ts';
import type { PlaidEnvironment } from './plaidEnvironment.ts';
import { hasPaymentCardNumber } from './paymentCardNumber.mjs';
import { plaidAccountLabels } from './plaidLabels.ts';
import { HttpError } from './http.ts';
import type { SupabaseClient } from './supabase.ts';
import { currentConnectionFailure, recordItemError } from './sync.ts';

export type LinkedAccounts = {
  accounts_linked: number;
  accounts_imported: number;
  setup_pending: boolean;
  institution_name: string | null;
};

function cents(amount: number | null) {
  if (typeof amount !== 'number') return null;
  const result = toCents(amount);
  return Number.isSafeInteger(result) ? result : null;
}

export async function finishPlaidSetup(
  admin: SupabaseClient,
  item: { id: string; householdId: string; ownerId: string; accessToken: string; plaidEnvironment: PlaidEnvironment },
  signal?: AbortSignal,
): Promise<LinkedAccounts> {
  const { data: current, error } = await admin.from('plaid_items').select('setup_pending,institution_name,updated_at,status,error_code')
    .eq('id', item.id).eq('household_id', item.householdId).eq('owner_user_id', item.ownerId)
    .is('disconnect_requested_at', null).neq('status', 'revoked').maybeSingle();
  if (error || !current) throw new HttpError(409, 'This bank connection is no longer available for setup.');

  const args = {
    p_item_id: item.id, p_household_id: item.householdId, p_owner_id: item.ownerId,
    // Preserve PostgreSQL's full precision, including sub-millisecond changes.
    p_expected_updated_at: current.updated_at,
    p_accounts: [] as Array<Record<string, string | boolean | number | null>>,
    p_institution_id: null as string | null, p_institution_name: null as string | null, p_institution_logo: null as string | null,
  };

  if (current.setup_pending) {
    const readMetadata = async <T>(path: string, body: Record<string, unknown>) => {
      const request = preparePlaidRequest<T>(path, body, item.plaidEnvironment, { timeoutMs: 7_000 });
      return request((await plaidPermissionDispatch(admin, item, { kind: 'setup' }, signal)).signal);
    };
    const startedAt = new Date().toISOString();
    let accounts: PlaidAccount[];
    try {
      const dispatch = await plaidPermissionDispatch(admin, item, { kind: 'setup' }, signal);
      const snapshot = await plaid<{ accounts: PlaidAccount[] }>(
        '/accounts/get', { access_token: item.accessToken, ...plaidAccountOptions(dispatch) }, item.plaidEnvironment,
        dispatch.signal,
      );
      accounts = scopedPlaidAccounts(snapshot.accounts, dispatch);
    } catch (failure) {
      if (failure instanceof PlaidApiError) {
        const eligible = (current.status === 'good' && current.error_code === null) ||
          (current.status === 'error' && ['INITIAL_SETUP_PENDING', 'SETUP_ACCOUNTS_UNSUPPORTED'].includes(current.error_code));
        const saved = eligible && await recordItemError(admin, item, failure, {
          startedAt, ownerId: item.ownerId, revision: current.updated_at, setupPending: true,
        });
        throw currentConnectionFailure(failure, saved);
      }
      throw failure;
    }
    args.p_accounts = accounts.map((account, index) => {
      const asset = isAssetAccount(account.type);
      const amount = cents(account.balances.current);
      return {
        plaid_account_id: account.account_id,
        ...plaidAccountLabels(account),
        type: mapAccountType(account.type),
        currency: account.balances.iso_currency_code ?? account.balances.unofficial_currency_code,
        current_balance_cents: amount === null ? null : asset ? amount : -amount,
        available_balance_cents: cents(account.balances.available),
        limit_cents: cents(account.balances.limit),
        is_asset: asset,
        display_order: index,
      };
    });

    if (!current.institution_name) {
      try {
        const info = await readMetadata<{ item: { institution_id: string | null } }>(
          '/item/get', { access_token: item.accessToken },
        );
        args.p_institution_id = info.item.institution_id;
        if (args.p_institution_id) {
          const institution = await readMetadata<InstitutionResponse>('/institutions/get_by_id', {
            institution_id: args.p_institution_id,
            country_codes: (Deno.env.get('PLAID_COUNTRY_CODES') ?? 'US').split(',').map((x) => x.trim()).filter(Boolean),
            options: { include_optional_metadata: true },
          });
          if (!hasPaymentCardNumber(institution.institution.name)) {
            args.p_institution_name = institution.institution.name;
            args.p_institution_logo = institution.institution.logo;
          }
        }
      } catch (error) {
        if (error instanceof PlaidAutomationPaused) throw error;
        // Optional metadata must not prevent account and snapshot setup.
        console.warn('Bank metadata was unavailable during setup');
      }
    }
  }

  const { data: saved, error: saveError } = await admin.rpc('finish_plaid_setup', args).single<LinkedAccounts>();
  if (saveError?.code === 'MPC01') throw new PlaidAutomationPaused();
  if (saveError?.code === 'MTS02') throw new HttpError(409, 'This bank connection is no longer available for setup.');
  if (saveError?.code === 'MTS03') throw new HttpError(409, 'Bank setup changed. Refresh Accounts to check the current connection.');
  if (saveError || !saved) throw new HttpError(503, 'The bank connection was saved. Refresh Accounts to finish loading balances.');
  return saved;
}
