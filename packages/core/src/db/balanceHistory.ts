import { queryOptions } from '@tanstack/react-query';
import { unwrap, type MinteaClient } from './client';
import type { AccountRow } from '../types/database';
import { ensurePageReadActive } from '../domain/exportPages';
import { isValidIsoDate } from '../domain/dates';
import type { BalanceHistoryChange, BalanceSnapshot } from '../domain/balanceHistory';

type RequestSignal = Parameters<ReturnType<MinteaClient['rpc']>['abortSignal']>[0];

export const accountBalanceHistoryKey = ['account-balance-history'] as const;

type ReviewedBalance = Pick<BalanceSnapshot, 'balanceCents' | 'currency'>;

export function currentManualBalanceQuery(client: MinteaClient, viewerId: string, account: AccountRow, date: string) {
  return queryOptions({
    queryKey: [...accountBalanceHistoryKey, 'current', viewerId, account.household_id, account.id, account.updated_at, date],
    enabled: Boolean(date), gcTime: 0, retry: false, refetchOnMount: 'always', refetchOnWindowFocus: 'always',
    queryFn: ({ signal }) => readCurrentManualBalance(client, account, date, signal),
  });
}

export async function readCurrentManualBalance(
  client: MinteaClient, account: Pick<AccountRow, 'id' | 'household_id'>, date: string,
  signal: RequestSignal,
): Promise<ReviewedBalance | null> {
  const result = await client.from('account_balances').select('balance_cents::text,balance_currency')
    .eq('account_id', account.id).eq('household_id', account.household_id).eq('date', date).abortSignal(signal).maybeSingle()
    .overrideTypes<{ balance_cents: string; balance_currency: string | null } | null, { merge: false }>();
  if (result.error) unwrap(result);
  if (!result.data) return null;
  const { balance_cents, balance_currency } = result.data;
  const balanceCents = Number(balance_cents);
  if (typeof balance_cents !== 'string' || !/^-?\d+$/.test(balance_cents) || !Number.isSafeInteger(balanceCents) ||
      (balance_currency !== null && !/^[A-Z]{3}$/.test(balance_currency))) {
    throw new Error('Could not verify today’s recorded balance.');
  }
  return { balanceCents, currency: balance_currency };
}

export async function confirmManualAccountBalance(client: MinteaClient, account: AccountRow, date: string, observation: ReviewedBalance | null) {
  return unwrap(await client.rpc('confirm_manual_account_balance', {
    p_account_id: account.id, p_expected_updated_at: account.updated_at,
    p_balance_cents: account.current_balance_cents, p_currency: account.currency, p_reporting_date: date,
    p_expected_snapshot_cents: observation?.balanceCents ?? null, p_expected_snapshot_currency: observation?.currency ?? null,
  }).single());
}

type BalanceHistoryAccount = Pick<AccountRow, 'id' | 'household_id' | 'updated_at'> & Partial<Pick<AccountRow, 'type' | 'is_manual'>>;

export async function fetchAccountBalanceHistory(
  client: MinteaClient, account: BalanceHistoryAccount, signal: RequestSignal, investmentCurrency?: string,
): Promise<BalanceSnapshot[]> {
  const snapshots: BalanceSnapshot[] = [];
  // A portfolio trend may use its legacy investment annotation. The
  // editable history must compare the actual balance_currency on disk.
  const investment = Boolean(investmentCurrency) || (account.type === 'investment' && !account.is_manual);
  const pageSize = 500;
  let before: string | undefined;
  let rowsRead = 0;
  for (;;) {
    ensurePageReadActive(signal);
    let query = client.from('account_balances').select(investment
      ? 'date, balance_cents::text, balance_currency, investment_currency' : 'date, balance_cents::text, balance_currency')
      .eq('account_id', account.id).eq('household_id', account.household_id)
      .order('date', { ascending: false }).limit(pageSize);
    if (before) query = query.lt('date', before);
    const response = await query.abortSignal(signal)
      .overrideTypes<{ date: string; balance_cents: string; investment_currency?: string | null; balance_currency?: string | null }[], { merge: false }>();
    ensurePageReadActive(signal);
    const page = unwrap(response);
    // A gateway may cap the response below pageSize. Only an empty
    // page establishes that an earlier comparison really is missing.
    if (!page.length) break;
    for (const row of page) {
      if (!isValidIsoDate(row.date) || (before && row.date >= before)) throw new Error('Could not verify the order of your balance history.');
      before = row.date;
      rowsRead++;
      if (typeof row.balance_cents !== 'string' || !/^-?\d+$/.test(row.balance_cents)) {
        throw new Error('Could not verify a recorded balance.');
      }
      const balanceCents = Number(row.balance_cents);
      const observedCurrency = row.balance_currency;
      if (observedCurrency !== null && (typeof observedCurrency !== 'string' || !/^[A-Z]{3}$/.test(observedCurrency))) {
        throw new Error('Could not verify the currency of a recorded balance.');
      }
      const currency = observedCurrency ?? (investment ? row.investment_currency ?? null : null);
      if (currency === investmentCurrency && !Number.isSafeInteger(balanceCents)) {
        throw new Error('A recorded investment balance exceeds the exact chart range.');
      }
      snapshots.push({ date: row.date, balanceCents, exactBalanceCents: row.balance_cents, currency });
    }
  }

  // RLS returns an empty page if sharing ends while pages are in flight.
  // Require a current account and an independently counted history before
  // accepting that response as the end of the reader’s timeline.
  let accountCheck = client.from('accounts')
    .select('id,account_balances!account_balances_account_id_fkey(count)')
    .eq('id', account.id).eq('household_id', account.household_id).eq('updated_at', account.updated_at)
    .is('deleted_at', null).is('merged_into_account_id', null);
  if (investmentCurrency) accountCheck = accountCheck.eq('type', 'investment').eq('is_asset', true)
    .eq('currency', investmentCurrency).eq('is_hidden', false);
  const check = await accountCheck.abortSignal(signal)
    .maybeSingle()
    .overrideTypes<{ id: string; account_balances: { count: number }[] } | null, { merge: false }>();
  ensurePageReadActive(signal);
  if (check.error || check.data?.id !== account.id ||
      check.data.account_balances[0]?.count !== rowsRead) {
    throw new Error('This account or its history changed. Refresh before comparing balances.');
  }
  return snapshots;
}

export function accountBalanceHistoryQuery(
  client: MinteaClient,
  viewerId: string,
  account: BalanceHistoryAccount,
  investmentCurrency?: string,
) {
  return queryOptions({
    queryKey: [...accountBalanceHistoryKey, viewerId, account.household_id, account.id, account.updated_at,
      ...(investmentCurrency ? ['investment', investmentCurrency] : [])],
    refetchOnMount: 'always',
    gcTime: 0, retry: false,
    queryFn: ({ signal }) => fetchAccountBalanceHistory(client, account, signal, investmentCurrency),
  });
}

export async function saveManualBalanceHistory(
  client: MinteaClient,
  account: Pick<AccountRow, 'id' | 'currency'>,
  changes: readonly BalanceHistoryChange[],
) {
  if (changes.some((change) => change.currency !== account.currency ||
    (change.expectedBalanceCents !== null && !Number.isSafeInteger(change.expectedBalanceCents)))) {
    throw new Error('Check the account currency and the saved amounts before importing.');
  }
  return unwrap(await client.rpc('save_manual_balance_history', {
    p_account_id: account.id,
    p_currency: account.currency,
    p_entries: changes.map((change) => ({
      date: change.date,
      balance_cents: change.balanceCents,
      expected_balance_cents: change.expectedBalanceCents,
      expected_currency: change.expectedCurrency,
    })),
  }).single());
}
