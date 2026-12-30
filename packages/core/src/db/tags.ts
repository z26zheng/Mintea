import type { MinteaClient } from './client';
import { rejectPaymentCardText } from '@mintea/core/domain/paymentCardText';
import { unwrap } from './client';
import type { TagRow } from '../types/database';
import { attachTagUsage, sortTagsForDisplay, type TagWithUsage } from '../domain/tags';
import { EXPORT_PAGE_SIZE, ensurePageReadActive, readExportPages } from '../domain/exportPages';

type RequestSignal = Parameters<ReturnType<MinteaClient['rpc']>['abortSignal']>[0];

export async function fetchTags(client: MinteaClient): Promise<TagRow[]> {
  const rows = await readExportPages(async (cursor, size) => {
    let query = client.from('tags').select('*').order('id').limit(size);
    if (cursor) query = query.gt('id', cursor);
    return unwrap(await query);
  });
  return rows.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

/**
 * Tags plus how many live transactions carry each one.
 *
 * Counts cover readable, live transactions and exclude split children.
 */
export async function fetchTagsWithUsage(
  client: MinteaClient,
): Promise<TagWithUsage[]> {
  const [tags, counts] = await Promise.all([
    fetchTags(client),
    readExportPages(async (cursor, size) => {
      let query = client.rpc('tag_usage_counts').order('tag_id').limit(size);
      if (cursor) query = query.gt('tag_id', cursor);
      return unwrap(await query).map((row) => ({ ...row, id: row.tag_id }));
    }),
  ]);

  const counted = new Set(counts.map(({ tag_id }) => tag_id));
  if (tags.some(({ id }) => !counted.has(id))) throw new Error('Tags changed while loading. Refresh and try again.');
  return sortTagsForDisplay(attachTagUsage(tags, counts));
}

export async function createTag(
  client: MinteaClient,
  input: { householdId: string; name: string; color?: string },
  signal?: RequestSignal,
): Promise<TagRow> {
  rejectPaymentCardText(input.name);
  let request = client.from('tags').insert({
    household_id: input.householdId,
    name: input.name,
    ...(input.color ? { color: input.color } : {}),
  }).select();
  if (signal) request = request.abortSignal(signal);
  return unwrap(await request.single());
}

type ReviewedTag = Pick<TagRow, 'id' | 'name' | 'color'>;

function reviewedTag(tag: ReviewedTag) {
  if (!tag?.id || typeof tag.name !== 'string' || typeof tag.color !== 'string') {
    throw new Error('This tag changed. Refresh and reopen it before continuing.');
  }
  return { p_tag_id: tag.id, p_expected_name: tag.name, p_expected_color: tag.color };
}

export async function updateTag(
  client: MinteaClient,
  tag: ReviewedTag,
  patch: Partial<Pick<TagRow, 'name' | 'color'>>,
): Promise<TagRow> {
  rejectPaymentCardText(patch.name);
  // URL filters can outlive the request in access logs. Compare the reviewed
  // values inside the same database write, including for color-only edits.
  const { data, error } = await client.rpc('update_reviewed_tag', {
    ...reviewedTag(tag),
    p_name: patch.name ?? tag.name, p_color: patch.color ?? tag.color,
  }).maybeSingle();
  if (error) throw new Error(error.message);
  if (data?.id !== tag.id) throw new Error('This tag changed. Refresh and reopen it before saving.');
  return data;
}

/**
 * Deletes a tag. `transaction_tags` cascades, so the assignments go with it
 * while the transactions themselves are untouched.
 */
export async function deleteTag(
  client: MinteaClient,
  tag: ReviewedTag,
): Promise<void> {
  const { data, error } = await client.rpc('delete_reviewed_tag', reviewedTag(tag));
  if (error) throw new Error(error.message);
  if (data !== true) throw new Error('This tag changed. Refresh before deleting it.');
}

export async function fetchTransactionTagIds(
  client: MinteaClient,
  transactionId: string,
): Promise<string[]> {
  return (await fetchTagsForTransactions(client, [transactionId])).get(transactionId) ?? [];
}

/**
 * Replaces a transaction's tags in one call.
 *
 * Routed through a SQL function so the delete and insert are atomic — the
 * previous two-request version could leave a transaction with no tags if the
 * insert failed.
 */
export async function setTransactionTags(
  client: MinteaClient,
  transactionId: string,
  tagIds: string[],
): Promise<void> {
  const { error } = await client.rpc('set_transaction_tags', {
    p_transaction_id: transactionId,
    p_tag_ids: tagIds,
  });

  if (error) throw new Error(error.message);
}

/**
 * Adds or removes one tag across a selection.
 *
 * Returns how many transactions actually changed, which is not always the
 * size of the selection — already-tagged and removed rows are skipped.
 */
export async function bulkTagTransactions(
  client: MinteaClient,
  input: { tagId: string; transactionIds: string[]; attach: boolean },
): Promise<number> {
  const { data, error } = await client.rpc('bulk_tag_transactions', {
    p_tag_id: input.tagId,
    p_transaction_ids: input.transactionIds,
    p_attach: input.attach,
  });

  if (error) throw new Error(error.message);

  return data ?? 0;
}

/**
 * Tag assignments for a page of transactions, so the list can show them
 * without a request per row.
 */
export async function fetchTagsForTransactions(
  client: MinteaClient,
  transactionIds: string[],
  signal?: RequestSignal,
): Promise<Map<string, string[]>> {
  ensurePageReadActive(signal);
  const uniqueIds = [...new Set(transactionIds)];
  const byTransaction = new Map<string, string[]>();
  // Keep the request URL bounded even when the caller supplies several pages.
  const batchSize = 50;
  for (let index = 0; index < uniqueIds.length; index += batchSize) {
    const ids = uniqueIds.slice(index, index + batchSize);
    const rows = await readExportPages(async (cursor, size) => {
      let query = client.from('transaction_tags').select('transaction_id,tag_id').in('transaction_id', ids)
        .order('transaction_id').order('tag_id').limit(size);
      if (cursor) {
        const [lastTransaction, lastTag] = cursor.split('/');
        query = query.or(`transaction_id.gt.${lastTransaction},and(transaction_id.eq.${lastTransaction},tag_id.gt.${lastTag})`);
      }
      if (signal) query = query.abortSignal(signal);
      return unwrap(await query).map((row) => ({ ...row, id: `${row.transaction_id}/${row.tag_id}` }));
    }, undefined, { signal });
    for (const row of rows) {
      const bucket = byTransaction.get(row.transaction_id);
      if (bucket) bucket.push(row.tag_id);
      else byTransaction.set(row.transaction_id, [row.tag_id]);
    }
  }
  return byTransaction;
}

/** PostgREST also caps each embedded tag array. Fetch only saturated entries. */
export async function completeEmbeddedTransactionTags(
  client: MinteaClient,
  embedded: Map<string, string[]>,
  signal?: RequestSignal,
): Promise<Map<string, string[]>> {
  const saturated = [...embedded].filter(([, tags]) => tags.length >= EXPORT_PAGE_SIZE);
  const complete = await fetchTagsForTransactions(client, saturated.map(([id]) => id), signal);
  for (const [id, known] of saturated) {
    const reread = complete.get(id) ?? [];
    const verified = new Set(reread);
    if (known.some((tagId) => !verified.has(tagId))) throw new Error('Transaction tags changed while loading. Refresh and try again.');
    embedded.set(id, reread);
  }
  return embedded;
}
