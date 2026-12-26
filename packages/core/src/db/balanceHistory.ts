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

type BalanceHistoryAccount = Pick<AccountRow, 'id' | 'household_id' | 'updated_at'>;

function readBalanceHistoryRow(row: unknown, before?: string): BalanceSnapshot {
  if (!row || typeof row !== 'object') throw new Error('Could not verify a recorded balance.');
  const { date, balance_cents, balance_currency } = row as Record<string, unknown>;
  if (typeof date !== 'string' || !isValidIsoDate(date) || (before && date >= before)) {
    throw new Error('Could not verify the order of your balance history.');
  }
  if (typeof balance_cents !== 'string' || !/^-?\d+$/.test(balance_cents)) {
    throw new Error('Could not verify a recorded balance.');
  }
  if (balance_currency !== null && (typeof balance_currency !== 'string' || !/^[A-Z]{3}$/.test(balance_currency))) {
    throw new Error('Could not verify the currency of a recorded balance.');
  }
  return { date, balanceCents: Number(balance_cents), exactBalanceCents: balance_cents, currency: balance_currency };
}

export async function fetchAccountBalanceHistory(
  client: MinteaClient, account: BalanceHistoryAccount, signal: RequestSignal, investmentCurrency?: string,
): Promise<BalanceSnapshot[]> {
  const snapshots: BalanceSnapshot[] = [];
  // The portfolio trend explicitly opts into its legacy investment annotation.
  // Dated history always uses the actual balance_currency on disk.
  const pageSize = 500;
  let before: string | undefined;
  let rowsRead = 0;
  for (;;) {
    ensurePageReadActive(signal);
    let query = client.from('account_balances').select(investmentCurrency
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
      const snapshot = readBalanceHistoryRow(row, before);
      before = snapshot.date;
      rowsRead++;
      if (investmentCurrency) {
        snapshot.currency ??= row.investment_currency ?? null;
        if (snapshot.currency === investmentCurrency && !Number.isSafeInteger(snapshot.balanceCents)) {
          throw new Error('A recorded investment balance exceeds the exact chart range.');
        }
      }
      snapshots.push(snapshot);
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

export async function verifyBalanceHistoryExport(
  client: MinteaClient, readerId: string, account: BalanceHistoryAccount & Pick<AccountRow, 'is_asset'>, signal: RequestSignal,
): Promise<BalanceSnapshot[]> {
  ensurePageReadActive(signal);
  const result = await client.rpc('verify_balance_history_export', {
    p_reader_id: readerId, p_household_id: account.household_id, p_account_id: account.id,
    p_expected_updated_at: account.updated_at, p_is_asset: account.is_asset,
  }).abortSignal(signal);
  ensurePageReadActive(signal);
  const rows = unwrap(result);
  if (!Array.isArray(rows)) throw new Error('Could not verify the complete balance history.');
  let before: string | undefined;
  return rows.map((row) => {
    const snapshot = readBalanceHistoryRow(row, before);
    before = snapshot.date;
    return snapshot;
  });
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
