import type { QueryFunctionContext } from '@tanstack/react-query';
import type { MinteaClient } from './client';
import { unwrap } from './client';
import { fetchAccounts } from './accounts';
import { completeEmbeddedTransactionTags, fetchTags } from './tags';
import {
  fetchCategories,
  fetchCategoryGroups,
  fetchMerchants,
} from './categories';
import {
  hydrateTransactions,
  type TransactionView,
} from './transactions';
import type { CategoryRow, CategoryGroupRow, Database, MerchantRow, TagRow, TransactionRow } from '../types/database';
import type { DateRange } from '../domain/dates';
import { reportCurrencyCode } from '../domain/reports';
import { ensurePageReadActive, readExportPages } from '../domain/exportPages';

/** PostgREST caps a response at 1000 rows regardless of what we ask for. */
const PAGE = 1000;

/**
 * A period is capped so an "all time" report cannot page forever. Far above a
 * normal month or year; the UI says so if a period is ever truncated.
 */
export const REPORT_ROW_LIMIT = 20_000;

export type ReportPeriodData = {
  transactions: TransactionView[];
  categories: CategoryRow[];
  groups: CategoryGroupRow[];
  tags?: TagRow[];
  /** Posted currency codes in this period, independent of the per-currency page cap. */
  currencies?: string[];
  /** True when the period hit the row cap and totals are therefore partial. */
  truncated: boolean;
};

type ReportScope = {
  householdId: string;
  accountIds: ReadonlySet<string>;
  familyOnly?: boolean;
  visibleOnly?: boolean;
  exactSubset?: boolean;
  currency?: string;
  discoverCurrencies?: boolean;
  signal?: QueryFunctionContext['signal'];
};
type ReportReference = 'categories' | 'category_groups' | 'tags';

function reportReferences<Table extends ReportReference>(client: MinteaClient, table: Table, scope: ReportScope) {
  type Row = Database['public']['Tables'][Table]['Row'];
  return readExportPages(async (cursor, size) => {
    let query = client.from<ReportReference, Database['public']['Tables'][ReportReference]>(table)
      .select('*').eq('household_id', scope.householdId).order('id').limit(size);
    if (cursor) query = query.gt('id', cursor);
    if (scope.signal) query = query.abortSignal(scope.signal);
    return unwrap(await query.overrideTypes<Row[], { merge: false }>());
  }, undefined, { signal: scope.signal });
}

export async function fetchReportCurrencies(
  client: MinteaClient,
  range: DateRange,
  scope: Pick<ReportScope, 'householdId' | 'accountIds' | 'signal'>,
) {
  ensurePageReadActive(scope.signal);
  if (!scope.accountIds.size) return [];
  let request = client.rpc('read_report_currencies', {
    p_household_id: scope.householdId,
    p_account_ids: [...scope.accountIds],
    p_start: range.start,
    p_end: range.end,
  });
  if (scope.signal) request = request.abortSignal(scope.signal);
  const codes = unwrap(await request);
  ensurePageReadActive(scope.signal);
  return [...new Set(codes.map(reportCurrencyCode).filter((code): code is string => code !== null))].sort();
}

/**
 * Everything a report needs for one period.
 *
 * Split children are included — they carry the categorisation a breakdown is
 * built from. Include hidden and pending parents so the domain layer can
 * also exclude their children. Consumers should filter via reportableTransactions.
 */
export async function fetchReportPeriod(
  client: MinteaClient,
  range: DateRange,
  includeTagReferences = false,
  scope?: ReportScope,
): Promise<ReportPeriodData> {
  ensurePageReadActive(scope?.signal);
  if (scope?.familyOnly && scope.exactSubset && !scope.accountIds.size) throw new Error('This Family report has no verified accounts.');
  const currency = scope?.currency === undefined ? null : reportCurrencyCode(scope.currency);
  if (scope?.currency !== undefined && currency === null) throw new Error('Reports require a three-letter currency code.');
  const rows: TransactionRow[] = [];
  let truncated = false;
  const tagIdsByTransaction = new Map<string, string[]>();
  const periodMerchants = new Map<string, MerchantRow>();

  type PageRow = TransactionRow & { ledger_merchant?: MerchantRow | null; transaction_tags?: Array<{ tag_id: string }> };
  const seen = new Set<string>();
  const references = includeTagReferences ? '*,ledger_merchant:merchants(*),transaction_tags(tag_id)' : '*';
  const columns = scope?.familyOnly || scope?.visibleOnly ? `${references},scope_account:accounts!transactions_account_id_fkey!inner()` : references;
  let cursor: Pick<TransactionRow, 'date' | 'id'> | undefined;
  while (!scope || scope.accountIds.size > 0) {
    ensurePageReadActive(scope?.signal);
    let request = client.from('transactions').select(columns)
      .is('deleted_at', null).gte('date', range.start).lte('date', range.end)
      .order('date', { ascending: false }).order('id', { ascending: false })
      .limit(PAGE);
    if (scope) request = request.eq('household_id', scope.householdId);
    if (scope?.familyOnly) request = request.eq('scope_account.visibility', 'family');
    if (scope?.visibleOnly) request = request.eq('scope_account.is_hidden', false);
    // The account set is also checked on every page. Avoid building a URL
    // with hundreds of IDs for large, locally filtered personal views.
    if (scope?.exactSubset && (scope.familyOnly || scope.accountIds.size <= 50)) request = request.in('account_id', [...scope.accountIds]);
    if (currency) request = request.ilike('currency', currency);
    if (cursor) request = request.or(`date.lt.${cursor.date},and(date.eq.${cursor.date},id.lt.${cursor.id})`);
    if (scope?.signal) request = request.abortSignal(scope.signal);
    const response = await request.overrideTypes<PageRow[], { merge: false }>();
    ensurePageReadActive(scope?.signal);
    const page = unwrap(response);
    if (!page.length) break;

    // Keep newest activity first. Inserts cannot shift the cursor as they can
    // with offsets. A changed posted date can still move a row across a page.
    for (const { ledger_merchant, transaction_tags, ...row } of page) {
      if (scope && (row.household_id !== scope.householdId || !scope.accountIds.has(row.account_id))) continue;
      if (currency && reportCurrencyCode(row.currency) !== currency) continue;
      if (seen.has(row.id)) continue;
      if (rows.length === REPORT_ROW_LIMIT) {
        truncated = true;
        break;
      }
      seen.add(row.id);
      rows.push(row);
      if (transaction_tags?.length) tagIdsByTransaction.set(row.id, transaction_tags.map(({ tag_id }) => tag_id));
      if (ledger_merchant && (!scope || ledger_merchant.household_id === scope.householdId)) {
        periodMerchants.set(ledger_merchant.id, ledger_merchant);
      }
    }
    if (truncated) break;
    const last = page.at(-1)!;
    if (cursor && (last.date > cursor.date || (last.date === cursor.date && last.id >= cursor.id))) {
      throw new Error('Could not read a complete report. Try refreshing.');
    }
    cursor = last;
  }

  const [categories, groups, merchants, accounts, tags, completeTagIds, currencies] = await Promise.all([
    scope ? reportReferences(client, 'categories', scope) : fetchCategories(client),
    scope ? reportReferences(client, 'category_groups', scope) : fetchCategoryGroups(client),
    includeTagReferences ? [...periodMerchants.values()] : fetchMerchants(client),
    fetchAccounts(client, scope?.signal),
    includeTagReferences ? scope ? reportReferences(client, 'tags', scope) : fetchTags(client) : [],
    completeEmbeddedTransactionTags(client, tagIdsByTransaction, scope?.signal),
    scope?.discoverCurrencies && !scope.familyOnly ? fetchReportCurrencies(client, range, scope) : undefined,
  ]);
  ensurePageReadActive(scope?.signal);
  const checkedAccounts = scope ? accounts.filter((account) => account.household_id === scope.householdId &&
    !account.deleted_at && !account.merged_into_account_id && (!scope.familyOnly || account.visibility === 'family') &&
    (!scope.visibleOnly || !account.is_hidden) &&
    (!scope.exactSubset || scope.accountIds.has(account.id))) : accounts;
  if (scope && (checkedAccounts.length !== scope.accountIds.size || checkedAccounts.some(({ id }) => !scope.accountIds.has(id)))) {
    throw new Error('The accounts in this report changed. Refresh to check access again.');
  }
  if (scope && includeTagReferences) {
    const visibleTagIds = new Set(tags.map(({ id }) => id));
    if ([...completeTagIds.values()].some((ids) => ids.some((id) => !visibleTagIds.has(id)))) {
      throw new Error('Transaction tags changed while preparing this report. Refresh and try again.');
    }
  }

  return {
    transactions: hydrateTransactions(rows, {
      categories,
      merchants: scope ? merchants.filter((merchant) => merchant.household_id === scope.householdId) : merchants,
      accounts: checkedAccounts,
      tags,
      tagIdsByTransaction: completeTagIds,
    }),
    categories,
    groups,
    tags,
    currencies,
    truncated,
  };
}
