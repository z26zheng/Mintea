import type { MinteaClient } from './client';
import { hasPaymentCardNumber, rejectPaymentCardText } from '@mintea/core/domain/paymentCardText';
import { unwrap } from './client';
import { completeEmbeddedTransactionTags } from './tags';
import type {
  AccountRow,
  CategoryRow,
  Database,
  FamilyTransactionAttribution,
  FamilyTransactionReviewAssignment,
  MerchantRow,
  TagRow,
  ReviewedTransferCandidateRow,
  TransactionRow,
} from '../types/database';
import type { IsoDate } from '../domain/dates';
import type { Cents } from '../domain/money';
import { transactionChangeExpression } from '../domain/transactionList';
import { isActivityCurrency, type OpenActivitySearch } from '../domain/activitySavedSearch';
export {
  canBulkChangeVisibility, ledgerBulkMessage, ledgerBulkUndo, transactionSelectionIsCurrent,
  normalizeBulkMerchantName, reviewBulkMerchantSelection, type BulkMerchantChoice, type LedgerBulkOperation,
} from '../domain/transactionList';
import type { BulkMerchantChoice, LedgerBulkOperation, LedgerRevision } from '../domain/transactionList';

export type TransactionFilters = {
  /** Activity search for merchant, descriptions or notes. Unavailable on raw split reports. */
  search?: string;
  accountIds?: string[];
  categoryIds?: string[];
  merchantIds?: string[];
  tagIds?: string[];
  /** Restrict the ledger to a member's explicit assignments on Family-visible accounts. */
  familyMemberId?: string;
  /** The authenticated reader's open reviews on Family-visible accounts. */
  assignedReview?: boolean;
  startDate?: IsoDate;
  endDate?: IsoDate;
  /** Bounds on the absolute amount, in cents. */
  minCents?: Cents;
  maxCents?: Cents;
  /** Match the stored transaction currency, independent of the account currency. */
  currency?: string;
  needsReview?: boolean;
  /**
   * Reports need the children, which carry the real categorisation; the list
   * needs the parents, which carry the real amount.
   */
  includeSplitChildren?: boolean;
  /** Hidden transactions are excluded from reports and, by default, the list. */
  includeHidden?: boolean;
  hiddenOnly?: boolean;
  /** Return the reference rows needed to render this page in the ledger. */
  includeRowReferences?: boolean;
  direction?: 'income' | 'expense';
  savedActivitySearch?: OpenActivitySearch & { householdId: string };
};

export const EMPTY_FILTERS: TransactionFilters = {};

export const PAGE_SIZE = 50;
const POSTGREST_ROW_CAP = 1000;

/**
 * Transactions with their reference data attached. Categories, merchants and
 * accounts are small, cached separately, and joined here rather than embedded
 * in every row of every page.
 */
export type TransactionView = TransactionRow & {
  category: CategoryRow | null;
  merchant: MerchantRow | null;
  account: AccountRow | null;
  tags: TagRow[];
};

export function hydrateTransactions(
  transactions: TransactionRow[],
  lookups: {
    categories: CategoryRow[];
    merchants: MerchantRow[];
    accounts: AccountRow[];
    /** All household tags, and which ids each transaction carries. */
    tags?: TagRow[];
    tagIdsByTransaction?: Map<string, string[]>;
  },
): TransactionView[] {
  const categories = new Map(lookups.categories.map((c) => [c.id, c]));
  const merchants = new Map(lookups.merchants.map((m) => [m.id, m]));
  const accounts = new Map(lookups.accounts.map((a) => [a.id, a]));
  const tags = new Map((lookups.tags ?? []).map((t) => [t.id, t]));

  return transactions.map((transaction) => ({
    ...transaction,
    category: transaction.category_id
      ? categories.get(transaction.category_id) ?? null
      : null,
    merchant: transaction.merchant_id
      ? merchants.get(transaction.merchant_id) ?? null
      : null,
    account: accounts.get(transaction.account_id) ?? null,
    // A tag id with no matching row means the tag was deleted between the two
    // requests; drop it rather than rendering a blank chip.
    tags: (lookups.tagIdsByTransaction?.get(transaction.id) ?? []).flatMap(
      (id) => {
        const tag = tags.get(id);
        return tag ? [tag] : [];
      },
    ),
  }));
}

export type TransactionPage = {
  transactions: TransactionRow[];
  /** Offset to pass as `page` for the next request, or null at the end. */
  nextPage: number | null;
  nextCursor: TransactionPageCursor | null;
  merchants: MerchantRow[];
  tagIdsByTransaction: Record<string, string[]>;
};

export type TransactionPageCursor = Pick<TransactionRow, 'date' | 'id'> & {
  activity_recorded_at: string;
  activity_purchase_id: string;
};
type RequestSignal = Parameters<ReturnType<MinteaClient['rpc']>['abortSignal']>[0];
type LedgerPageRow = TransactionRow & {
  activity_recorded_at?: string;
  activity_purchase_id?: string;
  ledger_merchant?: MerchantRow | null;
  transaction_tags?: { tag_id: string }[];
  tag_search?: unknown;
  family_attribution?: unknown;
  review_assignment?: unknown;
};

export async function fetchTransactionsPage(
  client: MinteaClient,
  options: { filters?: TransactionFilters; page?: number; pageSize?: number; after?: TransactionPageCursor; signal?: RequestSignal } = {},
): Promise<TransactionPage> {
  const filters = options.filters ?? EMPTY_FILTERS;
  const page = options.page ?? 0;
  const pageSize = Math.min(options.pageSize ?? PAGE_SIZE, POSTGREST_ROW_CAP);
  const referenceColumns = filters.includeRowReferences ? ['ledger_merchant:merchants(*)', 'transaction_tags(tag_id)'] : [];
  const { after, signal } = options;
  const before = {
    p_before_date: after?.date, p_before_created_at: after?.activity_recorded_at,
    p_before_purchase_id: after?.activity_purchase_id, p_before_id: after?.id,
  };
  const activityColumns = ['*', 'activity_recorded_at', 'activity_purchase_id', ...referenceColumns].join(',');

  if (filters.savedActivitySearch) {
    const { householdId, id, revision } = filters.savedActivitySearch;
    let request = client.rpc('read_saved_activity_transaction_page_v2', {
      p_household_id: householdId, p_id: id, p_revision: revision, p_limit: pageSize, ...before,
    }).select(activityColumns)
      .order('date', { ascending: false }).order('activity_recorded_at', { ascending: false })
      .order('activity_purchase_id', { ascending: false }).order('id', { ascending: false });
    if (signal) request = request.abortSignal(signal);
    return ledgerPage(client, unwrap(await request.overrideTypes<LedgerPageRow[], { merge: false }>()), page, pageSize, signal, true);
  }

  const filteringByTag = (filters.tagIds?.length ?? 0) > 0;
  const filteringByCategory = (filters.categoryIds?.length ?? 0) > 0;
  const searchTerm = filters.search?.trim();
  if (searchTerm && hasPaymentCardNumber(searchTerm)) {
    throw new Error('Search with the last four digits instead of a full payment card number.');
  }
  // Raw reports need both the parent and its allocations. The Activity RPC
  // chooses one representation, and a direct filter would put text in the URL.
  if (searchTerm && filters.includeSplitChildren) {
    throw new Error('Search in Activity. Reports with split rows don’t support text search.');
  }
  if (filters.currency !== undefined && !isActivityCurrency(filters.currency)) throw new Error('Choose a valid Activity currency.');
  const splitAware = !filters.includeSplitChildren && (filters.hiddenOnly || filteringByTag || filteringByCategory ||
    Boolean(filters.merchantIds?.length || searchTerm || filters.currency));
  if (splitAware) {
    const args: Database['public']['Functions']['read_ledger_transaction_page_v3']['Args'] = {
      p_limit: pageSize,
      p_currency: filters.currency ?? null,
      p_offset: after ? 0 : page * pageSize,
      ...before,
      p_search: searchTerm,
      p_account_ids: filters.accountIds,
      p_category_ids: filters.categoryIds,
      p_merchant_ids: filters.merchantIds,
      p_tag_ids: filters.tagIds,
      p_family_member_id: filters.familyMemberId,
      p_assigned_review: filters.assignedReview,
      p_start_date: filters.startDate,
      p_end_date: filters.endDate,
      p_min_cents: filters.minCents === undefined ? undefined : Math.abs(filters.minCents),
      p_max_cents: filters.maxCents === undefined ? undefined : Math.abs(filters.maxCents),
      p_needs_review: filters.needsReview,
      p_visibility: filters.hiddenOnly ? 'hidden' : filters.includeHidden ? 'all' : 'visible',
      p_direction: filters.direction,
    };
    let query = client.rpc('read_ledger_transaction_page_v3', args).select(activityColumns)
      .order('date', { ascending: false }).order('activity_recorded_at', { ascending: false })
      .order('activity_purchase_id', { ascending: false }).order('id', { ascending: false });
    if (signal) query = query.abortSignal(signal);
    const rows = unwrap(await query.overrideTypes<LedgerPageRow[], { merge: false }>());
    return ledgerPage(client, rows, page, pageSize, signal, true);
  }
  const columns = [
    '*',
    ...referenceColumns,
    ...(filteringByTag ? ['tag_search:transaction_tags()'] : []),
    ...(filters.familyMemberId ? ['family_attribution:family_attribution_for_entry!inner()'] : []),
    ...(filters.assignedReview ? ['review_assignment:family_review_assigned_to_me!inner()'] : []),
  ].join(',');

  let query = client
    .from('transactions')
    .select(columns)
    .is('deleted_at', null);

  // Without a split-aware filter, show only whole transactions unless the
  // caller explicitly needs the raw originals and allocations for reporting.
  if (!filters.includeSplitChildren) query = query.is('parent_id', null);

  if (filters.hiddenOnly) {
    query = query.eq('is_hidden', true);
  } else if (!filters.includeHidden) {
    query = query.eq('is_hidden', false);
  }

  if (filters.startDate) query = query.gte('date', filters.startDate);
  if (filters.endDate) query = query.lte('date', filters.endDate);
  if (filters.currency) query = query.ilike('currency', filters.currency);

  if (filters.accountIds?.length) {
    query = query.in('account_id', filters.accountIds);
  }

  if (filteringByCategory) {
    query = query.in('category_id', filters.categoryIds!);
  }

  if (filters.merchantIds?.length) {
    query = query.in('merchant_id', filters.merchantIds);
  }

  if (filters.familyMemberId) {
    query = query.eq('family_attribution.member_user_id', filters.familyMemberId);
  }

  if (filters.needsReview !== undefined) {
    query = query.eq('needs_review', filters.needsReview);
  }

  if (filters.direction === 'income') query = query.gt('amount_cents', 0);
  if (filters.direction === 'expense') query = query.lt('amount_cents', 0);

  // Amount bounds are on magnitude, so "between $20 and $50" catches both a
  // $30 expense and $30 of income.
  if (filters.minCents !== undefined) {
    const min = Math.abs(filters.minCents);
    query = query.or(`amount_cents.gte.${min},amount_cents.lte.${-min}`);
  }

  if (filters.maxCents !== undefined) {
    const max = Math.abs(filters.maxCents);
    query = query.gte('amount_cents', -max).lte('amount_cents', max);
  }

  if (filteringByTag) {
    // Filtering an embedded column alone only trims the embedded array; the
    // `not.is.null` is what promotes the join to an inner one so untagged
    // transactions drop out of the result.
    query = query
      .in('tag_search.tag_id', filters.tagIds!)
      .not('tag_search', 'is', null);
  }

  if (after) {
    // Keep PostgreSQL's timestamp precision when seeking within a day.
    const { date, activity_recorded_at, id } = after;
    query = query.or([
      `date.lt.${date}`,
      `and(date.eq.${date},created_at.lt."${activity_recorded_at}")`,
      `and(date.eq.${date},created_at.eq."${activity_recorded_at}",id.lt.${id})`,
    ].join(','));
  }
  if (signal) query = query.abortSignal(signal);
  const from = after ? 0 : page * pageSize;

  const rows = unwrap(
    await query
      .order('date', { ascending: false })
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .range(from, from + pageSize - 1),
  );

  return ledgerPage(client, rows as unknown as LedgerPageRow[], page, pageSize, signal);
}

async function ledgerPage(
  client: MinteaClient, rows: LedgerPageRow[], page: number, pageSize: number, signal?: RequestSignal,
  splitAware = false,
) {
  const merchants: MerchantRow[] = [];
  const tagIdsByTransaction = new Map<string, string[]>();
  const transactions = rows.map(({ activity_recorded_at: _recordedAt, activity_purchase_id: _purchaseId,
    ledger_merchant, transaction_tags, tag_search: _tags,
    family_attribution: _attribution, review_assignment: _assignment, ...transaction }) => {
    if (ledger_merchant) merchants.push(ledger_merchant);
    if (transaction_tags?.length) tagIdsByTransaction.set(transaction.id, transaction_tags.map(({ tag_id }) => tag_id));
    return transaction;
  });
  await completeEmbeddedTransactionTags(client, tagIdsByTransaction, signal);

  let nextCursor: TransactionPageCursor | null = null;
  const last = rows.at(-1);
  if (last && transactions.length === pageSize) {
    const recordedAt = splitAware ? last.activity_recorded_at : last.created_at;
    const purchaseId = splitAware ? last.activity_purchase_id : last.id;
    if (!recordedAt || !purchaseId) throw new Error('Could not verify the Activity page cursor. Refresh and try again.');
    nextCursor = { date: last.date, activity_recorded_at: recordedAt, activity_purchase_id: purchaseId, id: last.id };
  }
  return {
    transactions,
    nextPage: transactions.length < pageSize ? null : page + 1,
    nextCursor,
    merchants,
    tagIdsByTransaction: Object.fromEntries(tagIdsByTransaction),
  };
}

export async function fetchFamilyTransactionAttribution(client: MinteaClient, transactionId: string) {
  const rows = unwrap(await client.rpc('get_family_transaction_attribution', { p_transaction_id: transactionId }));
  return rows[0] ?? null;
}

export async function setFamilyTransactionAttribution(
  client: MinteaClient, reviewed: FamilyTransactionAttribution, memberId: string | null,
): Promise<void> {
  const { error } = await client.rpc('set_family_transaction_attribution', {
    p_transaction_id: reviewed.transaction_id,
    p_account_id: reviewed.account_id,
    p_transaction_updated_at: reviewed.transaction_updated_at,
    p_account_updated_at: reviewed.account_updated_at,
    p_expected_revision: reviewed.revision,
    p_roster: reviewed.roster,
    p_member_user_id: memberId,
  });
  if (error) throw Object.assign(new Error(error.message), { code: error.code });
}

export async function fetchFamilyTransactionReviewAssignment(client: MinteaClient, transactionId: string) {
  const rows = unwrap(await client.rpc('get_family_transaction_review_assignment', { p_transaction_id: transactionId }));
  return rows[0] ?? null;
}

export async function setFamilyTransactionReviewAssignment(
  client: MinteaClient, review: FamilyTransactionReviewAssignment, reviewerId: string | null,
): Promise<void> {
  const { error } = await client.rpc('set_family_transaction_review_assignment', {
    p_transaction_id: review.transaction_id,
    p_account_id: review.account_id,
    p_transaction_updated_at: review.transaction_updated_at,
    p_account_updated_at: review.account_updated_at,
    p_expected_revision: review.revision,
    p_roster: review.roster,
    p_reviewer_user_id: reviewerId,
  });
  if (error) throw Object.assign(new Error(error.message), { code: error.code });
}

export async function fetchTransaction(
  client: MinteaClient,
  id: string,
  signal?: RequestSignal,
): Promise<TransactionRow> {
  let request = client.from('transactions').select('*').eq('id', id).is('deleted_at', null);
  if (signal) request = request.abortSignal(signal);
  return unwrap(await request.single());
}

export async function fetchTransferCandidates(
  client: MinteaClient,
  transactionId: string,
): Promise<ReviewedTransferCandidateRow[]> {
  return unwrap(
    await client.rpc('reviewed_transfer_candidates', {
      p_transaction_id: transactionId,
    }),
  );
}

export type ReviewedTransactionAction = {
  kind: 'remove' | 'match' | 'unlink';
  rows: LedgerRevision[];
  counterpartId?: string;
};

export async function applyReviewedTransactionAction(client: MinteaClient, id: string, action: ReviewedTransactionAction) {
  const { error } = await client.rpc('apply_reviewed_transaction_action', {
    p_action: action.kind, p_transaction_id: id, p_expected_rows: action.rows, p_counterpart_id: action.counterpartId,
  });
  if (error) throw Object.assign(new Error(error.message), { code: error.code });
}

export async function fetchManualTransferRemovalPreview(client: MinteaClient, id: string, signal: RequestSignal) {
  const { data, error } = await client.rpc('preview_manual_transfer_removal', { p_id: id }).abortSignal(signal).maybeSingle();
  if (error) {
    if (['PGRST202', '42883'].includes(error.code)) throw new Error('Removing both entries requires a Mintea update.');
    throw Object.assign(new Error(error.message), { code: error.code });
  }
  return data;
}

export async function removeReviewedManualTransfer(
  client: MinteaClient, id: string, removal: { reviewRevision: string; requestId: string },
) {
  const { error } = await client.rpc('remove_reviewed_manual_transfer', {
    p_id: id, p_review_revision: removal.reviewRevision, p_request_id: removal.requestId,
  });
  if (error) throw Object.assign(new Error(error.message), { code: error.code });
}

export async function removeManualTransactionWithUndo(
  client: MinteaClient, input: { id: string; revision: string; accountRevision: string; requestId: string },
) {
  const rows = unwrap(await client.rpc('remove_manual_transaction_with_undo', {
    p_id: input.id, p_revision: input.revision, p_account_revision: input.accountRevision, p_request_id: input.requestId,
  }));
  const receipt = rows[0];
  if (!receipt) throw new Error('Could not confirm the transaction removal.');
  return receipt;
}

export async function undoManualTransactionRemoval(client: MinteaClient, id: string, requestId: string) {
  const { error } = await client.rpc('undo_manual_transaction_removal', { p_id: id, p_request_id: requestId });
  if (error) throw Object.assign(new Error(error.message), { code: error.code });
}

export async function fetchTransactionRemovalPreview(client: MinteaClient, selected: TransactionRow) {
  const root = selected.parent_id ? await fetchTransaction(client, selected.parent_id) : selected;
  const [children, counterpart] = await Promise.all([
    root.has_splits ? fetchSplits(client, root.id) : [],
    root.transfer_pair_id ? fetchTransaction(client, root.transfer_pair_id) : null,
  ]);
  const group = [root, ...children];
  if (!group.some((entry) => entry.id === selected.id && entry.updated_at === selected.updated_at) ||
    (root.has_splits && !children.length) ||
    (counterpart && counterpart.transfer_pair_id !== root.id)) {
    throw new Error('The transaction or related entries changed. Reload and review them again.');
  }
  let undoAccountRevision: string | null = null;
  if (!children.length && !counterpart && !root.is_pending && !root.plaid_transaction_id) {
    const response = await client.rpc('preview_manual_transaction_removal_undo', { p_id: root.id, p_revision: root.updated_at });
    // An older deployment still supports the reviewed removal without Undo.
    if (!response.error) undoAccountRevision = response.data;
    else if (!['PGRST202', '42883'].includes(response.error.code)) unwrap(response);
  }
  return {
    undoAccountRevision,
    splitParts: children.length,
    linked: counterpart !== null,
    rows: [...group, ...(counterpart ? [counterpart] : [])].map(({ id, updated_at }) => ({ id, updated_at })),
  };
}

export async function linkTransferPair(
  client: MinteaClient,
  input: { transactionId: string; counterpartId: string },
): Promise<void> {
  const { error } = await client.rpc('link_transfer_pair', {
    p_transaction_id: input.transactionId,
    p_counterpart_id: input.counterpartId,
  });

  if (error) throw new Error(error.message);
}

export async function unlinkTransferPair(
  client: MinteaClient,
  transactionId: string,
): Promise<void> {
  const { error } = await client.rpc('unlink_transfer_pair', {
    p_transaction_id: transactionId,
  });

  if (error) throw new Error(error.message);
}

/** Children of a split parent, with generated adjustments after any user allocations. */
export async function fetchSplits(
  client: MinteaClient,
  parentId: string,
): Promise<TransactionRow[]> {
  return unwrap(
    await client
      .from('transactions')
      .select('*')
      .eq('parent_id', parentId)
      .is('deleted_at', null)
      .order('split_position', { ascending: true, nullsFirst: false })
      .order('created_at', { ascending: true })
      .order('id', { ascending: true }),
  );
}

export type TransactionPatch = Partial<
  Pick<
    TransactionRow,
    | 'date'
    | 'amount_cents'
    | 'description'
    | 'category_id'
    | 'merchant_id'
    | 'notes'
    | 'is_hidden'
    | 'needs_review'
  >
>;

export async function updateTransaction(
  client: MinteaClient,
  id: string,
  patch: TransactionPatch,
): Promise<TransactionRow> {
  rejectPaymentCardText(patch.description, patch.notes);
  const durablePatch = {
    ...patch,
    ...('date' in patch ? { date_overridden: true } : {}),
    ...('amount_cents' in patch ? { amount_overridden: true } : {}),
    ...('merchant_id' in patch ? { merchant_overridden: true } : {}),
    ...('category_id' in patch ? { category_overridden: true } : {}),
    ...('needs_review' in patch ? { review_overridden: true } : {}),
  };

  return unwrap(
    await client
      .from('transactions')
      .update(durablePatch)
      .eq('id', id)
      .is('deleted_at', null)
      .select()
      .single(),
  );
}

export async function applyLedgerBulkAction(client: MinteaClient, operation: LedgerBulkOperation) {
  return unwrap(await client.rpc('apply_ledger_bulk_action', {
    p_action: operation.action,
    p_rows: operation.rows,
    p_expected_hidden: operation.expectedHidden,
    p_reference_id: operation.referenceId,
  }));
}

export async function applyReversibleLedgerBulkAction(client: MinteaClient, operation: LedgerBulkOperation) {
  const rows = operation.rows.map(({ id, updated_at }) => ({ id, updated_at }));
  if (operation.action === 'categorize') {
    const reviewed = operation.categoryReview;
    if (!reviewed || reviewed.choice.id !== operation.referenceId) throw new Error('Review this category again.');
    rejectPaymentCardText(reviewed.choice.name, reviewed.choice.group_name);
    return unwrap(await client.rpc('apply_reviewed_ledger_categories', {
      p_rows: rows, p_expected_hidden: operation.expectedHidden,
      p_choice: reviewed.choice, p_request_id: reviewed.requestId,
    }));
  }
  return unwrap(await client.rpc('apply_reversible_ledger_bulk_action', {
    p_action: operation.action,
    p_rows: rows,
    p_expected_hidden: operation.expectedHidden,
    p_reference_id: operation.referenceId,
  }));
}

/** A lost response can be checked without sending the edit a second time. */
export async function checkLedgerCategoryUpdate(client: MinteaClient, requestId: string) {
  return unwrap(await client.rpc('check_ledger_category_update', { p_request_id: requestId }));
}

export async function undoLedgerBulkChange(client: MinteaClient, undoId: string) {
  return unwrap(await client.rpc('undo_ledger_bulk_change', { p_undo_id: undoId }));
}

export type BulkMerchantChange = { accountId: string; rows: LedgerRevision[]; choice: BulkMerchantChoice };

export async function applyLedgerMerchantChange(client: MinteaClient, { accountId, rows, choice }: BulkMerchantChange) {
  if (choice.kind === 'name') rejectPaymentCardText(choice.name);
  return unwrap(await client.rpc('apply_ledger_merchant_change', {
    p_account_id: accountId,
    p_rows: rows,
    p_clear: choice.kind === 'clear',
    ...(choice.kind === 'existing' ? { p_merchant_id: choice.id } : {}),
    ...(choice.kind === 'name' ? { p_merchant_name: choice.name } : {}),
  }));
}

export async function undoLedgerMerchantChange(client: MinteaClient, undoId: string) {
  return unwrap(await client.rpc('undo_ledger_merchant_change', { p_undo_id: undoId }));
}

export async function bulkUpdateTransactions(
  client: MinteaClient,
  ids: string[],
  patch: TransactionPatch,
  options: { expectedHidden?: boolean } = {},
): Promise<number> {
  if (ids.length === 0 || Object.keys(patch).length === 0) return 0;

  rejectPaymentCardText(patch.description, patch.notes);
  const durablePatch = {
    ...patch,
    ...('date' in patch ? { date_overridden: true } : {}),
    ...('amount_cents' in patch ? { amount_overridden: true } : {}),
    ...('merchant_id' in patch ? { merchant_overridden: true } : {}),
    ...('category_id' in patch ? { category_overridden: true } : {}),
    ...('needs_review' in patch ? { review_overridden: true } : {}),
  };

  let query = client
    .from('transactions')
    .update(durablePatch, { count: 'exact' })
    .in('id', ids)
    .is('deleted_at', null);

  if (options.expectedHidden !== undefined) {
    query = query.eq('is_hidden', options.expectedHidden);
  }
  const changed = transactionChangeExpression(patch);
  if (changed) query = query.or(changed);
  const { data, count, error } = await query.select('id');
  if (error) throw new Error(error.message);
  return count ?? data?.length ?? 0;
}

export async function createManualTransaction(
  client: MinteaClient,
  input: {
    householdId: string;
    accountId: string;
    date: IsoDate;
    amountCents: Cents;
    description: string;
    categoryId?: string | null;
    merchantId?: string | null;
    notes?: string | null;
  },
): Promise<TransactionRow> {
  rejectPaymentCardText(input.description, input.notes);
  const account = unwrap(
    await client
      .from('accounts')
      .select('currency')
      .eq('id', input.accountId)
      .eq('household_id', input.householdId)
      .is('deleted_at', null)
      .single(),
  );
  return unwrap(
    await client
      .from('transactions')
      .insert({
        household_id: input.householdId,
        account_id: input.accountId,
        date: input.date,
        amount_cents: input.amountCents,
        currency: account.currency,
        description: input.description,
        original_description: input.description,
        category_id: input.categoryId ?? null,
        merchant_id: input.merchantId ?? null,
        notes: input.notes ?? null,
        // A transaction the user typed in is reviewed by definition.
        needs_review: false,
      })
      .select()
      .single(),
  );
}

export async function deleteTransaction(
  client: MinteaClient,
  id: string,
): Promise<void> {
  const { error } = await client.rpc('soft_delete_transaction', {
    p_transaction_id: id,
  });
  if (error) throw new Error(error.message);
}

export { removeSplits, saveTransactionSplitEdit, splitTransaction, type SplitPart } from './transactionSplits';
