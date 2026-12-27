import type { MinteaClient } from './client';
import { unwrap } from './client';
import { attachInstitutions, fetchPlaidItems } from './accounts';
import { completeEmbeddedTransactionTags, fetchTagsForTransactions } from './tags';
import { hydrateTransactions, type TransactionView } from './transactions';
import { ensurePageReadActive, readExportPages } from '../domain/exportPages';
import type { AccountWithInstitution } from '../domain/accounts';
import type { DateRange } from '../domain/dates';
import type { TransactionRow } from '../types/database';

export { EXPORT_ROW_LIMIT } from '../domain/exportPages';
export type ExportProgress = { loaded: number; done: boolean };
type RequestSignal = Parameters<ReturnType<MinteaClient['rpc']>['abortSignal']>[0];
export type ExportTransactionRevision = Pick<TransactionRow, 'id' | 'household_id' | 'account_id' | 'updated_at' | 'is_hidden'>;
const revisionBatchSize = 100;
const revisionConcurrency = 4;

async function verifyBatches<Row>(
  rows: readonly Row[], verify: (batch: readonly Row[]) => Promise<void>, signal?: RequestSignal,
) {
  for (let offset = 0; offset < rows.length; offset += revisionBatchSize * revisionConcurrency) {
    ensurePageReadActive(signal);
    await Promise.all(Array.from({ length: revisionConcurrency }, (_, index) => {
      const start = offset + index * revisionBatchSize;
      const batch = rows.slice(start, start + revisionBatchSize);
      return batch.length ? verify(batch) : undefined;
    }));
  }
  ensurePageReadActive(signal);
}

/** Keep only the metadata needed to verify a prepared ledger, outside the file. */
export function exportTransactionRevisions(rows: readonly ExportTransactionRevision[]): ExportTransactionRevision[] {
  return rows.map(({ id, household_id, account_id, updated_at, is_hidden }) => ({ id, household_id, account_id, updated_at, is_hidden }));
}

export async function verifyExportTransactionRevisions(
  client: MinteaClient, reviewed: readonly ExportTransactionRevision[], signal?: RequestSignal,
) {
  const changed = 'Transactions changed or could not be verified. Prepare the export again.';
  if (new Set(reviewed.map(({ id }) => id)).size !== reviewed.length ||
    reviewed.some(({ id, household_id, account_id, updated_at, is_hidden }) =>
    !id || !household_id || !account_id || !updated_at || typeof is_hidden !== 'boolean')) throw new Error(changed);

  async function verifyBatch(batch: readonly ExportTransactionRevision[]) {
    // RLS is applied to every read. A removed, moved or newly inaccessible
    // row must fail verification even when its account is still available.
    const remaining = new Map(batch.map((row) => [row.id, row]));
    while (remaining.size) {
      ensurePageReadActive(signal);
      let query = client.from('transactions').select('id,household_id,account_id,updated_at,is_hidden,deleted_at')
        .in('id', [...remaining.keys()]).is('deleted_at', null).limit(remaining.size);
      if (signal) query = query.abortSignal(signal);
      const rows = unwrap(await query);
      if (!rows.length) throw new Error(changed);
      for (const row of rows) {
        const version = remaining.get(row.id);
        if (!version || row.deleted_at !== null || version.account_id !== row.account_id ||
          version.household_id !== row.household_id || version.updated_at !== row.updated_at ||
          version.is_hidden !== row.is_hidden) throw new Error(changed);
        remaining.delete(row.id);
      }
    }
  }

  try {
    await verifyBatches(reviewed, verifyBatch, signal);
  } catch {
    ensurePageReadActive(signal);
    throw new Error(changed);
  }
}

const referencesChanged = 'Transaction names or tags changed or could not be verified. Prepare the export again.';

/** Reference names and tag assignments may change without updating the transaction. */
export function exportTransactionReferences(rows: readonly TransactionView[]) {
  const categories = new Map<string, string>();
  const merchants = new Map<string, string>();
  const tags = new Map<string, string>();
  const assignments = new Map<string, string[]>();
  for (const row of rows) {
    if ((row.category_id && row.category?.id !== row.category_id) || (row.merchant_id && row.merchant?.id !== row.merchant_id)) {
      throw new Error(referencesChanged);
    }
    if (row.category) categories.set(row.category.id, row.category.name);
    if (row.merchant) merchants.set(row.merchant.id, row.merchant.name);
    for (const tag of row.tags) tags.set(tag.id, tag.name);
    assignments.set(row.id, row.tags.map(({ id }) => id).sort());
  }
  return { categories, merchants, tags, assignments };
}

export async function verifyExportTransactionReferences(
  client: MinteaClient, reviewed: ReturnType<typeof exportTransactionReferences>, signal?: RequestSignal,
) {
  const options = { signal };
  const verifyNames = (table: 'categories' | 'merchants' | 'tags', names: ReadonlyMap<string, string>) =>
    verifyBatches([...names.keys()], async (ids) => {
      const current = await readExportPages(async (cursor, size) => {
        let query = client.from(table).select('id,name').in('id', ids).order('id').limit(size);
        if (cursor) query = query.gt('id', cursor);
        if (signal) query = query.abortSignal(signal);
        return unwrap(await query);
      }, undefined, options);
      const currentNames = new Map(current.map(({ id, name }) => [id, name]));
      if (ids.some((id) => currentNames.get(id) !== names.get(id))) throw new Error(referencesChanged);
    }, signal);
  try {
    await Promise.all([
      verifyNames('categories', reviewed.categories),
      verifyNames('merchants', reviewed.merchants),
      verifyNames('tags', reviewed.tags),
      verifyBatches([...reviewed.assignments], async (batch) => {
        const current = await fetchTagsForTransactions(client, batch.map(([id]) => id), signal);
        for (const [id, expected] of batch) {
          const tags = (current.get(id) ?? []).sort();
          if (tags.length !== expected.length || tags.some((tag, index) => tag !== expected[index])) throw new Error(referencesChanged);
        }
      }, signal),
    ]);
  } catch {
    ensurePageReadActive(signal);
    throw new Error(referencesChanged);
  }
}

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
