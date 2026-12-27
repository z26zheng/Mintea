import type { IsoDate } from '../domain/dates';
import type { MinteaClient } from './client';

/** Both the account FK and the composite household FK reference accounts.
 * PostgREST needs a relationship hint even for a filter-only inner embed. */
export async function firstBalanceDate(
  client: MinteaClient, selectedCurrency: string,
): Promise<IsoDate | null> {
  const { data, error } = await client
    .from('account_balances')
    .select('date, accounts!account_balances_account_id_fkey!inner()')
    .ilike('accounts.currency', selectedCurrency)
    .eq('accounts.include_in_net_worth', true)
    .is('accounts.deleted_at', null)
    .order('date', { ascending: true })
    .limit(1)
    .maybeSingle()
    .overrideTypes<{ date: IsoDate }, { merge: false }>();

  if (error) throw new Error(error.message);
  return data?.date ?? null;
}
