import type { MinteaClient } from './client';
import { unwrap } from './client';
import { isValidIsoDate, type DateRange } from '../domain/dates';
import { ensurePageReadActive, readExportPages } from '../domain/exportPages';
import { isManualAccountCurrency } from '../domain/manualAccounts';
import type { StatementLedgerRow } from '../domain/statementReconciliation';
import type { AccountRow } from '../types/database';

const ACCOUNT_FIELDS = 'id,household_id,owner_user_id,type,is_asset,is_manual,plaid_item_id,plaid_account_id,currency,deleted_at,merged_into_account_id';
const ENTRY_FIELDS = 'id,updated_at,date,description,currency,amount_cents::text,is_pending,is_hidden,has_splits,transfer_pair_id';
const STATEMENT_LIMIT = 10_000;
const PAGE_SIZE = 500;
type StatementAccount = Pick<AccountRow,
  'id' | 'household_id' | 'owner_user_id' | 'type' | 'is_asset' | 'is_manual' | 'plaid_item_id' | 'plaid_account_id' |
  'currency' | 'deleted_at' | 'merged_into_account_id'>;
type EntryRevision = { id: string; updated_at: string };
type RequestSignal = Parameters<ReturnType<MinteaClient['rpc']>['abortSignal']>[0];

export function canReconcileManualAccount(account: StatementAccount, viewerId: string) {
  const supportedType = (account.type === 'depository' && account.is_asset) || (account.type === 'credit' && !account.is_asset);
  return account.owner_user_id === viewerId && supportedType && account.is_manual &&
    !account.plaid_item_id && !account.plaid_account_id && !account.deleted_at && !account.merged_into_account_id &&
    isManualAccountCurrency(account.currency);
}

export function isStatementDate(date: string) {
  return date >= '0001-01-01' && isValidIsoDate(date);
}

export async function readStatementLedger(
  client: MinteaClient, account: StatementAccount, viewerId: string, range: DateRange, signal: RequestSignal,
): Promise<StatementLedgerRow[]> {
  ensurePageReadActive(signal);
  if (!isStatementDate(range.start) || !isStatementDate(range.end) || range.start > range.end) {
    throw new Error('Enter a valid statement date range.');
  }
  if (!canReconcileManualAccount(account, viewerId)) throw new Error('This account is unavailable for reconciliation.');

  async function verifyAccount() {
    const { data, error } = await client.from('accounts').select(ACCOUNT_FIELDS)
      .eq('id', account.id).eq('household_id', account.household_id).eq('owner_user_id', viewerId)
      .abortSignal(signal).maybeSingle();
    ensurePageReadActive(signal);
    if (error) throw new Error('Could not verify this account. Try again.');
    if (!data || !canReconcileManualAccount(data, viewerId) || data.currency !== account.currency ||
        data.type !== account.type || data.is_asset !== account.is_asset) {
      throw new Error('This account changed or is unavailable for reconciliation.');
    }
  }

  function readPages<Row extends EntryRevision>(columns: string) {
    return readExportPages<Row>(async (afterId, size) => {
      let query = client.from('transactions').select(columns)
        .eq('household_id', account.household_id).eq('account_id', account.id)
        .is('deleted_at', null).is('parent_id', null).gte('date', range.start).lte('date', range.end)
        .order('id').limit(size);
      if (afterId) query = query.gt('id', afterId);
      return unwrap(await query.abortSignal(signal).overrideTypes<Row[], { merge: false }>());
    }, undefined, { signal, limit: STATEMENT_LIMIT, pageSize: PAGE_SIZE });
  }

  await verifyAccount();
  const entries = await readPages<StatementLedgerRow & EntryRevision>(ENTRY_FIELDS);
  // A second pass over IDs and revisions detects edits, removals and late inserts
  // across pages. Only the first pass supplies amounts for the displayed comparison.
  const versions = await readPages<EntryRevision>('id,updated_at');
  if (entries.length !== versions.length || entries.some((entry, index) =>
    entry.id !== versions[index]?.id || entry.updated_at !== versions[index]?.updated_at)) {
    throw new Error('The ledger changed while checking this statement. Try again.');
  }
  await verifyAccount();
  if (entries.some((row) => typeof row.amount_cents !== 'string' || !/^-?\d+$/.test(row.amount_cents))) {
    throw new Error('Could not read the exact transaction amounts. Try again.');
  }
  return entries.sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id));
}
