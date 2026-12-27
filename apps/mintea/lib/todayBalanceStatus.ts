import type { AccountRow, MinteaClient } from '@mintea/core';

type AccountRevision = Pick<AccountRow, 'id' | 'updated_at' | 'current_balance_cents' | 'currency'>;
type AccountObservation = Pick<AccountRevision, 'id' | 'updated_at'> & {
  account_balances: { balance_cents: string; balance_currency: string | null }[];
};

export function todayBalanceStatusQuery(client: MinteaClient, viewerId: string, householdId: string, today: string,
  accounts: readonly AccountRevision[]) {
  const revisions = accounts.map(({ id, updated_at, current_balance_cents, currency }) => (
    { id, updated_at, current_balance_cents, currency }
  )).sort((a, b) => a.id.localeCompare(b.id));

  return {
    queryKey: ['account-balance-history', 'today-picker', viewerId, householdId, today, revisions] as const,
    enabled: revisions.length > 0,
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: 'always' as const,
    refetchOnReconnect: 'always' as const,
    queryFn: async ({ signal }: { signal: AbortSignal }) => {
      const recorded = new Set<string>();
      for (let offset = 0; offset < revisions.length; offset += 50) {
        const batch = revisions.slice(offset, offset + 50);
        // Keep every account in the response, including those without today's
        // observation. Verify identity and revision before treating a missing row as unrecorded.
        const { data, error } = await client.from('accounts')
          .select('id,updated_at,account_balances!account_balances_account_id_fkey(balance_cents::text,balance_currency)')
          .eq('household_id', householdId).eq('owner_user_id', viewerId).in('id', batch.map(({ id }) => id))
          .eq('account_balances.household_id', householdId).eq('account_balances.date', today)
          .abortSignal(signal).overrideTypes<AccountObservation[], { merge: false }>();
        if (signal.aborted || error || data?.length !== batch.length) throw new Error('Could not check today’s balances.');

        const byId = new Map(data.map((row) => [row.id, row]));
        for (const account of batch) {
          const observed = byId.get(account.id);
          if (observed?.updated_at !== account.updated_at || !Array.isArray(observed.account_balances) ||
              observed.account_balances.length > 1) throw new Error('Could not check today’s balances.');
          const [balance] = observed.account_balances;
          if (!balance) continue;
          const { balance_cents, balance_currency } = balance;
          if (typeof balance_cents !== 'string' || !/^-?\d+$/.test(balance_cents) || !Number.isSafeInteger(Number(balance_cents)) ||
              (balance_currency !== null && (typeof balance_currency !== 'string' || !/^[A-Z]{3}$/.test(balance_currency)))) {
            throw new Error('Could not check today’s balances.');
          }
          if (Number(balance_cents) === account.current_balance_cents && balance_currency === account.currency) recorded.add(account.id);
        }
      }
      return recorded;
    },
  };
}
