import { queryOptions } from '@tanstack/react-query';

import type { AccountRow } from '../types/database';
import type { CardBalanceObservation, CardUsageConnection } from '../domain/cardUsage';
import { unwrap, type MinteaClient } from './client';

type CardRevision = Pick<AccountRow, 'id' | 'updated_at' | 'plaid_item_id'>;
type ObservedAccount = Pick<CardRevision, 'id' | 'updated_at'> & {
  account_balances: { date: string; balance_cents: string; balance_currency: string | null }[];
};

export const cardUsageBalancesKey = ['accounts', 'card-usage'] as const;

export function cardUsageBalancesQuery(
  client: MinteaClient, scope: { readerId: string; householdId: string }, cards: readonly CardRevision[], today: string,
) {
  const revisions = cards.map(({ id, updated_at, plaid_item_id }) => ({ id, updated_at, plaid_item_id })).sort((a, b) => a.id.localeCompare(b.id));
  return queryOptions({
    queryKey: [...cardUsageBalancesKey, scope.readerId, scope.householdId, today, revisions],
    enabled: revisions.length > 0,
    retry: false,
    staleTime: 0,
    gcTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: 'always',
    refetchOnReconnect: 'always',
    queryFn: async ({ signal }) => {
      const observations: CardBalanceObservation[] = [];
      const connections = new Map<string, CardUsageConnection>();
      for (let offset = 0; offset < revisions.length; offset += 50) {
        const batch = revisions.slice(offset, offset + 50);
        const response = await client.from('accounts')
          .select('id,updated_at,account_balances!account_balances_account_id_fkey(date,balance_cents::text,balance_currency)', { count: 'exact' })
          .in('id', batch.map(({ id }) => id)).eq('household_id', scope.householdId)
          .eq('type', 'credit').eq('is_asset', false).eq('is_hidden', false)
          .is('deleted_at', null).is('merged_into_account_id', null)
          .order('date', { referencedTable: 'account_balances', ascending: false })
          .limit(1, { referencedTable: 'account_balances' }).abortSignal(signal)
          .overrideTypes<ObservedAccount[], { merge: false }>();
        const rows = unwrap(response);
        const byId = new Map(rows.map((row) => [row.id, row]));
        if (response.count !== batch.length || rows.length !== batch.length ||
            batch.some(({ id, updated_at }) => byId.get(id)?.updated_at !== updated_at)) {
          throw new Error('Your cards changed while loading. Refresh Accounts and check again.');
        }
        const connectionIds = [...new Set(batch.flatMap(({ plaid_item_id }) =>
          plaid_item_id && !connections.has(plaid_item_id) ? [plaid_item_id] : []))];
        if (connectionIds.length) {
          const related = unwrap(await client.rpc('get_visible_bank_connections', {})
            .select('id,household_id,owner_user_id,status,consent_expires_at')
            .in('id', connectionIds).eq('household_id', scope.householdId).abortSignal(signal));
          for (const item of related) connections.set(item.id, item);
        }
        for (const row of rows) {
          const latest = row.account_balances[0];
          if (latest) observations.push({
            accountId: row.id, date: latest.date, balanceCents: latest.balance_cents, currency: latest.balance_currency,
          });
        }
      }
      return { observations, connections: [...connections.values()] };
    },
  });
}
