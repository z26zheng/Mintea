import type { MinteaClient } from './client';
import { unwrap } from './client';
import { attachInstitutions, fetchPlaidItems } from './accounts';
import { completeEmbeddedTransactionTags } from './tags';
import { hydrateTransactions, type TransactionView } from './transactions';
import { ensurePageReadActive, readExportPages } from '../domain/exportPages';
import type { AccountWithInstitution } from '../domain/accounts';
import type { DateRange } from '../domain/dates';
import type { TransactionRow } from '../types/database';

export { EXPORT_ROW_LIMIT } from '../domain/exportPages';
export type ExportProgress = { loaded: number; done: boolean };
type RequestSignal = Parameters<ReturnType<MinteaClient['rpc']>['abortSignal']>[0];

/** All visible active records, including pending, hidden, and split allocations. */
export async function fetchTransactionsForExport(
  client: MinteaClient,
  options: {
    accountId?: string | undefined; range?: DateRange | undefined; signal?: RequestSignal;
    onProgress?: (progress: ExportProgress) => void;
  } = {},
): Promise<TransactionView[]> {
  const { signal } = options;
  const entries = await readExportPages(async (cursor, size) => {
    let query = client.from('transactions')
      .select('*, transaction_tags(tag_id)')
      .is('deleted_at', null)
      .order('id')
      .limit(size);
    if (cursor) query = query.gt('id', cursor);
    if (options.accountId) query = query.eq('account_id', options.accountId);
    if (options.range) query = query.gte('date', options.range.start).lte('date', options.range.end);
    if (signal) query = query.abortSignal(signal);
    return unwrap(await query.overrideTypes<Array<TransactionRow & { transaction_tags: { tag_id: string }[] }>, { merge: false }>());
  }, (loaded) => options.onProgress?.({ loaded, done: false }), { signal });

  const embeddedTags = new Map<string, string[]>();
  const rows = entries.map(({ transaction_tags, ...row }) => {
    embeddedTags.set(row.id, transaction_tags.map(({ tag_id }) => tag_id));
    return row;
  }).sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id));

  // These lookups can also exceed PostgREST's per-response cap. Read them all
  // before handing out a file, so a failed lookup never erases labels or tags.
  const [categories, merchants, accounts, tags, tagIdsByTransaction] = await Promise.all([
    readExportPages(async (cursor, size) => {
      let query = client.from('categories').select('*').order('id').limit(size);
      if (cursor) query = query.gt('id', cursor);
      if (signal) query = query.abortSignal(signal);
      return unwrap(await query);
    }, undefined, { signal }),
    readExportPages(async (cursor, size) => {
      let query = client.from('merchants').select('*').order('id').limit(size);
      if (cursor) query = query.gt('id', cursor);
      if (signal) query = query.abortSignal(signal);
      return unwrap(await query);
    }, undefined, { signal }),
    fetchActiveAccountsForExport(client, options.accountId, signal),
    readExportPages(async (cursor, size) => {
      let query = client.from('tags').select('*').order('id').limit(size);
      if (cursor) query = query.gt('id', cursor);
      if (signal) query = query.abortSignal(signal);
      return unwrap(await query);
    }, undefined, { signal }),
    completeEmbeddedTransactionTags(client, embeddedTags, signal),
  ]);
  ensurePageReadActive(signal);
  const visibleAccounts = new Set(accounts.map(({ id }) => id));
  const visibleTags = new Set(tags.map(({ id }) => id));
  if (rows.some((row) => !visibleAccounts.has(row.account_id) ||
    tagIdsByTransaction.get(row.id)?.some((tagId) => !visibleTags.has(tagId)))) {
    throw new Error('Account or tag access changed while preparing the export. Try again.');
  }
  const hydrated = hydrateTransactions(rows, { categories, merchants, accounts, tags, tagIdsByTransaction });
  options.onProgress?.({ loaded: rows.length, done: true });
  return hydrated;
}

/** Export includes active accessible accounts, including accounts hidden from app lists. */
export async function fetchActiveAccountsForExport(client: MinteaClient, accountId?: string, signal?: RequestSignal) {
  ensurePageReadActive(signal);
  if (accountId) {
    let query = client.from('accounts').select('*').is('deleted_at', null).eq('id', accountId);
    if (signal) query = query.abortSignal(signal);
    const { data, error } = await query.maybeSingle();
    ensurePageReadActive(signal);
    if (error) throw new Error(error.message);
    if (!data) throw new Error('This account is no longer available. Choose another account.');
    return [data];
  }
  const accounts = await readExportPages(async (cursor, size) => {
    let query = client.from('accounts').select('*').is('deleted_at', null).order('id').limit(size);
    if (cursor) query = query.gt('id', cursor);
    if (signal) query = query.abortSignal(signal);
    return unwrap(await query);
  }, undefined, { signal });
  return accounts.sort((a, b) => a.display_order - b.display_order || a.name.localeCompare(b.name));
}

/** Accounts with their institutions, including hidden ones. */
export async function fetchAccountsForExport(client: MinteaClient, accountId?: string, signal?: RequestSignal): Promise<AccountWithInstitution[]> {
  const [accounts, items] = await Promise.all([
    fetchActiveAccountsForExport(client, accountId, signal),
    fetchPlaidItems(client, signal),
  ]);
  ensurePageReadActive(signal);
  return attachInstitutions(accounts, items);
}
