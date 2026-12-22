/**
 * Period reporting for posted activity. Use category type to classify income
 * reversals and expense credits, preserving the sign of each ledger entry.
 */
import type { AccountRow, CategoryRow, CategoryGroupRow } from '../types/database';
import type { TransactionView } from '../db/transactions';

/** List visibility is a display preference. Reporting depends on access and account lifecycle. */
export function inPersonalReportScope(
  account: Pick<AccountRow, 'household_id' | 'visibility' | 'owner_user_id' | 'deleted_at' | 'merged_into_account_id'>,
  householdId?: string,
  userId?: string,
): boolean {
  return Boolean(userId && householdId && account.household_id === householdId &&
    (account.visibility === 'family' || account.owner_user_id === userId) &&
    !account.deleted_at && !account.merged_into_account_id);
}

export type PeriodSummary = {
  /** Monetary fields are NaN when exact cents cannot be represented as a safe integer. */
  /** Net income, reduced by debits in an income category. */
  incomeCents: number;
  /** Net spending, reduced by credits in an expense category. */
  spendingCents: number;
  netCents: number;
  /** Null when net income is zero or negative. */
  savingsRate: number | null;
  countedTransactions: number;
};

export type BreakdownRow = {
  id: string;
  label: string;
  /** Net spending. A negative amount is a net credit. */
  amountCents: number;
  /** Share of rows with positive net spending. */
  share: number;
  transactionCount: number;
  transactions: TransactionView[];
};

export type CategoryBreakdown = {
  totalCents: number;
  rows: BreakdownRow[];
};

export function isTransfer(
  transaction: {
    transfer_pair_id: TransactionView['transfer_pair_id'];
    category: Pick<CategoryRow, 'id'> | null;
    category_id?: TransactionView['category_id'];
  },
  groupTypeByCategoryId: ReadonlyMap<string, string>,
): boolean {
  const categoryId = transaction.category?.id ?? transaction.category_id;
  return Boolean(transaction.transfer_pair_id || (categoryId && groupTypeByCategoryId.get(categoryId) === 'transfer'));
}

export type BudgetTransactionFields = Pick<
  TransactionView,
  'category_id' | 'parent_id' | 'has_splits' | 'transfer_pair_id'
>;

export function isBudgetSpendingTransaction(
  transaction: BudgetTransactionFields,
  groupTypeByCategoryId: ReadonlyMap<string, string>,
): boolean {
  return Boolean(
    transaction.category_id &&
      !transaction.has_splits &&
      !transaction.transfer_pair_id &&
      !['income', 'transfer'].includes(groupTypeByCategoryId.get(transaction.category_id) ?? 'expense'),
  );
}

function isPosted(transaction: TransactionView): boolean {
  return !transaction.is_hidden && !transaction.is_pending && !transaction.deleted_at;
}

type ReportableTransaction = TransactionView & { splitAdjustmentIsIncome?: boolean };

/**
 * Pass the complete loaded period, including hidden and pending parents. A
 * split is represented by its eligible children, each gated by parent status.
 * If a truncated result omitted the parent, the child cannot be verified.
 */
export function reportableTransactions(
  transactions: TransactionView[],
  groupTypeByCategoryId: ReadonlyMap<string, string>,
): ReportableTransaction[] {
  const byId = new Map(transactions.map((transaction) => [transaction.id, transaction]));
  function matchingParent(child: TransactionView) {
    const parent = child.parent_id ? byId.get(child.parent_id) : undefined;
    return parent && !parent.parent_id && parent.household_id === child.household_id &&
      parent.account_id === child.account_id && parent.date === child.date &&
      reportCurrencyCode(parent.currency) === reportCurrencyCode(child.currency) ? parent : undefined;
  }
  const splitParents = new Set(transactions.flatMap((row) => {
    const parent = matchingParent(row);
    return parent ? [parent.id] : [];
  }));
  const eligible = (transaction: TransactionView) =>
    isPosted(transaction) && !isTransfer(transaction, groupTypeByCategoryId);

  return transactions.flatMap((transaction) => {
    if (transaction.has_splits || splitParents.has(transaction.id) || !eligible(transaction)) {
      return [];
    }
    if (!transaction.parent_id) return [transaction];
    const parent = matchingParent(transaction);
    if (!parent || !eligible(parent)) return [];
    if (transaction.plaid_split_adjustment &&
        (!transaction.category_id || transaction.category?.system_key === 'uncategorized')) {
      // The sign of the bank correction is relative to the original entry.
      // Keep the adjustment uncategorized and apply it to the original side of the report.
      const originalWasInflow = parent.amount_cents > transaction.amount_cents;
      const splitAdjustmentIsIncome = isReportIncome(parent, groupTypeByCategoryId, originalWasInflow);
      return [{ ...transaction, splitAdjustmentIsIncome }];
    }
    return [transaction];
  });
}

export function buildGroupTypeByCategoryId(
  categories: Array<Pick<CategoryRow, 'id' | 'group_id'>>,
  groups: Array<Pick<CategoryGroupRow, 'id' | 'type'>>,
): Map<string, string> {
  const typeByGroup = new Map(groups.map((group) => [group.id, group.type]));
  return new Map(categories.map((category) => [
    category.id,
    typeByGroup.get(category.group_id) ?? 'expense',
  ]));
}

function isUncategorized(transaction: TransactionView): boolean {
  return !transaction.category || transaction.category.system_key === 'uncategorized';
}

export function isReportIncome(
  transaction: ReportableTransaction,
  groupTypeByCategoryId: ReadonlyMap<string, string>,
  uncategorizedInflow = transaction.amount_cents > 0,
): boolean {
  if (transaction.splitAdjustmentIsIncome !== undefined) return transaction.splitAdjustmentIsIncome;
  const category = transaction.category;
  if (category?.system_key === 'uncategorized') return uncategorizedInflow;
  const categoryId = category?.id ?? transaction.category_id;
  const categoryType = categoryId ? groupTypeByCategoryId.get(categoryId) : undefined;
  return categoryType ? categoryType === 'income' : !category && uncategorizedInflow;
}

type ExactAmount = bigint | null;

function reportInteger(amount: ExactAmount): number {
  const cents = amount === null ? Number.NaN : Number(amount);
  return Number.isSafeInteger(cents) ? cents : Number.NaN;
}

function addReportAmount(existing: ExactAmount, amount: number): ExactAmount {
  return existing !== null && Number.isSafeInteger(amount) ? existing + BigInt(amount) : null;
}

function emptyPeriod(): { income: ExactAmount; spending: ExactAmount; countedTransactions: number } {
  return { income: 0n, spending: 0n, countedTransactions: 0 };
}

function addActivity(
  total: ReturnType<typeof emptyPeriod>,
  transaction: ReportableTransaction,
  groupTypeByCategoryId: ReadonlyMap<string, string>,
): 'income' | 'spending' {
  const income = isReportIncome(transaction, groupTypeByCategoryId);
  if (income) total.income = addReportAmount(total.income, transaction.amount_cents);
  else total.spending = addReportAmount(total.spending, -transaction.amount_cents);
  total.countedTransactions += 1;
  return income ? 'income' : 'spending';
}

function finishPeriod(total: ReturnType<typeof emptyPeriod>): PeriodSummary {
  const incomeCents = reportInteger(total.income);
  const spendingCents = reportInteger(total.spending);
  const netCents = reportInteger(total.income === null || total.spending === null ? null : total.income - total.spending);
  return {
    incomeCents, spendingCents, netCents, countedTransactions: total.countedTransactions,
    savingsRate: incomeCents > 0 && Number.isSafeInteger(netCents) ? netCents / incomeCents : null,
  };
}

export type ReportActivity = { income: TransactionView[]; spending: TransactionView[] };

/** Isolate positive uncategorized entries from the already-classified income side of a report. */
export function summarizeUncategorizedInflows(income: readonly TransactionView[]) {
  const entries: TransactionView[] = [];
  let total: ExactAmount = 0n;
  for (const row of income) {
    if (row.amount_cents > 0 && isUncategorized(row)) {
      entries.push(row);
      total = addReportAmount(total, row.amount_cents);
    }
  }
  entries.sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id));
  return { entries, amountCents: reportInteger(total) };
}

export type UncategorizedInflowEvidence = ReturnType<typeof summarizeUncategorizedInflows>;

export function summarizePeriod(
  transactions: TransactionView[],
  groupTypeByCategoryId: ReadonlyMap<string, string>,
): PeriodSummary {
  return summarizeReportPeriod(transactions, groupTypeByCategoryId);
}

/** Compute the summary and its evidence from the same eligible ledger rows. */
export function summarizeReportActivity(
  transactions: TransactionView[],
  groupTypeByCategoryId: ReadonlyMap<string, string>,
) {
  const activity: ReportActivity = { income: [], spending: [] };
  return { summary: summarizeReportPeriod(transactions, groupTypeByCategoryId, activity), activity };
}

function summarizeReportPeriod(
  transactions: TransactionView[],
  groupTypeByCategoryId: ReadonlyMap<string, string>,
  activity?: ReportActivity,
): PeriodSummary {
  const total = emptyPeriod();
  for (const transaction of reportableTransactions(transactions, groupTypeByCategoryId)) {
    const kind = addActivity(total, transaction, groupTypeByCategoryId);
    activity?.[kind].push(transaction);
  }
  return finishPeriod(total);
}

export type ReportSpendingDay = ReturnType<typeof summarizeReportSpending> & { transactions: TransactionView[] };

/** Sum amounts from the already-classified expense and credit entries, in exact cents. */
export function summarizeReportSpending(transactions: readonly TransactionView[]) {
  let charges: ExactAmount = 0n;
  let credits: ExactAmount = 0n;
  for (const { amount_cents } of transactions) {
    if (amount_cents > 0) credits = addReportAmount(credits, amount_cents);
    else charges = addReportAmount(charges, -amount_cents);
  }
  return {
    chargesCents: reportInteger(charges),
    creditsCents: reportInteger(credits),
    netCents: reportInteger(charges === null || credits === null ? null : charges - credits),
  };
}

/** Index the exact rows that contribute to Reports spending, after its view filters. */
export function reportSpendingByDay(
  matches: TransactionView[],
  types: ReadonlyMap<string, string>,
  range: { start: string; end: string },
): ReadonlyMap<string, ReportSpendingDay> {
  const rows = new Map<string, TransactionView[]>();
  for (const row of reportableTransactions(matches, types)) {
    if (row.date < range.start || row.date > range.end || row.amount_cents === 0 || isReportIncome(row, types)) continue;
    const day = rows.get(row.date);
    if (day) day.push(row);
    else rows.set(row.date, [row]);
  }
  return new Map(Array.from(rows, ([date, transactions]) => [
    date, { ...summarizeReportSpending(transactions), transactions },
  ]));
}

const UNCATEGORIZED = { id: 'uncategorized', label: 'Uncategorized' };

function categoryDimension(transaction: TransactionView) {
  const category = transaction.category;
  return category && !isUncategorized(transaction) ? { id: category.id, label: category.name } : UNCATEGORIZED;
}

function groupDimension(categories: CategoryRow[], groups: CategoryGroupRow[]) {
  const groupIdByCategoryId = new Map(categories.map((category) => [category.id, category.group_id]));
  const groupsById = new Map(groups.map((group) => [group.id, group]));
  return (transaction: TransactionView) => {
    if (!transaction.category || isUncategorized(transaction)) return UNCATEGORIZED;
    const groupId = groupIdByCategoryId.get(transaction.category.id);
    const group = groupId ? groupsById.get(groupId) : undefined;
    return group ? { id: group.id, label: group.name } : UNCATEGORIZED;
  };
}

function merchantDimension({ merchant }: TransactionView) {
  return merchant ? { id: merchant.id, label: merchant.name } : UNCATEGORIZED;
}

function accountDimension({ account }: TransactionView) {
  return account ? { id: account.id, label: account.name } : { id: 'uncategorized', label: 'Unknown account' };
}

export function breakdownByCategory(
  transactions: TransactionView[],
  groupTypeByCategoryId: ReadonlyMap<string, string>,
): CategoryBreakdown {
  return breakdownByDimension(transactions, groupTypeByCategoryId, categoryDimension);
}

export function breakdownByGroup(
  transactions: TransactionView[],
  categories: CategoryRow[],
  groups: CategoryGroupRow[],
): CategoryBreakdown {
  return breakdownByDimension(
    transactions, buildGroupTypeByCategoryId(categories, groups), groupDimension(categories, groups),
  );
}

export function breakdownByMerchant(
  transactions: TransactionView[],
  groupTypeByCategoryId: ReadonlyMap<string, string>,
): CategoryBreakdown {
  return breakdownByDimension(transactions, groupTypeByCategoryId, merchantDimension);
}

export function breakdownByAccount(
  transactions: TransactionView[],
  groupTypeByCategoryId: ReadonlyMap<string, string>,
): CategoryBreakdown {
  return breakdownByDimension(transactions, groupTypeByCategoryId, accountDimension);
}

function breakdownByDimension(
  transactions: TransactionView[],
  groupTypeByCategoryId: ReadonlyMap<string, string>,
  getDimension: (transaction: TransactionView) => { id: string; label: string },
): CategoryBreakdown {
  const totals = new Map<string, Omit<BreakdownRow, 'amountCents' | 'share'> & { cents: ExactAmount }>();
  for (const transaction of reportableTransactions(transactions, groupTypeByCategoryId)) {
    if (isReportIncome(transaction, groupTypeByCategoryId) || transaction.amount_cents === 0) continue;
    const { id, label } = getDimension(transaction);
    const row = totals.get(id) ?? {
      id, label, cents: 0n, transactionCount: 0, transactions: [],
    };
    row.cents = addReportAmount(row.cents, -transaction.amount_cents);
    row.transactionCount += 1;
    row.transactions.push(transaction);
    totals.set(id, row);
  }

  const exactRows = [...totals.values()].sort((a, b) => {
    if (a.cents === b.cents) return a.label.localeCompare(b.label) || a.id.localeCompare(b.id);
    if (a.cents === null) return 1;
    if (b.cents === null) return -1;
    return a.cents > b.cents ? -1 : 1;
  });
  const complete = exactRows.every(({ cents }) => cents !== null);
  const total = complete ? exactRows.reduce((sum, { cents }) => sum + (cents ?? 0n), 0n) : null;
  const positive = complete ? exactRows.reduce((sum, { cents }) => cents !== null && cents > 0n ? sum + cents : sum, 0n) : 0n;
  const rows = exactRows.map(({ cents, ...row }) => ({
    ...row,
    amountCents: reportInteger(cents),
    share: cents !== null && cents > 0n && positive > 0n ? Number(cents) / Number(positive) : 0,
  }));
  return { totalCents: reportInteger(total), rows };
}

export type MonthlyTrendPoint = PeriodSummary & { month: string };

/** Include explicit quiet months so a chart preserves the interval between observations. */
export function monthlyTrend(
  transactions: TransactionView[],
  groupTypeByCategoryId: ReadonlyMap<string, string>,
  monthKeys?: string[],
): MonthlyTrendPoint[] {
  const totals = new Map<string, ReturnType<typeof emptyPeriod>>();
  for (const transaction of reportableTransactions(transactions, groupTypeByCategoryId)) {
    const month = transaction.date.slice(0, 7);
    const total = totals.get(month) ?? emptyPeriod();
    addActivity(total, transaction, groupTypeByCategoryId);
    totals.set(month, total);
  }
  const months = monthKeys ? [...new Set(monthKeys)] : [...totals.keys()].sort();
  return months.map((month) => ({ month, ...finishPeriod(totals.get(month) ?? emptyPeriod()) }));
}

export type PeriodChange = {
  /** Difference in cents; positive means the current period is larger. */
  deltaCents: number;
  /**
   * Proportional change, or null when the previous period was zero — there is
   * no meaningful percentage increase from nothing.
   */
  deltaRatio: number | null;
};

export function comparePeriods(
  currentCents: number,
  previousCents: number,
): PeriodChange {
  const deltaCents = Number.isSafeInteger(currentCents) && Number.isSafeInteger(previousCents)
    ? reportInteger(BigInt(currentCents) - BigInt(previousCents)) : Number.NaN;
  return {
    deltaCents,
    deltaRatio: previousCents === 0 || !Number.isSafeInteger(deltaCents) ? null : deltaCents / Math.abs(previousCents),
  };
}

export type ReportDateSelection =
  | { preset: 'thisMonth' | 'lastMonth' | 'last3' | 'last12' | 'ytd' }
  | { preset: 'custom'; start: string; end: string };

export type ReportGrouping = 'category' | 'group' | 'merchant' | 'account';

export type ReportFilters = {
  accountIds: string[];
  categoryIds: string[];
  merchantIds: string[];
  tagIds: string[];
};

export type ReportView = {
  period: ReportDateSelection;
  filters: ReportFilters;
  grouping: ReportGrouping;
  currency: string;
  analysis?: 'business';
};

export const EMPTY_REPORT_FILTERS: ReportFilters = {
  accountIds: [], categoryIds: [], merchantIds: [], tagIds: [],
};

const DAY_MS = 86_400_000;
const idPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function reportCurrencyCode(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const code = value.trim().toUpperCase();
  return /^[A-Z]{3}$/.test(code) ? code : null;
}

/** Comparison-only currencies may be selected, but never choose the current default. */
export function reportCurrencySelection({ preferred, requested, accounts, current, comparison }: {
  preferred: string; requested: string | null; accounts: string[]; current: string[]; comparison: string[];
}) {
  const accountCodes = [...new Set(accounts)].sort();
  const currentCodes = [...new Set([...accounts, ...current])].sort();
  const currency = requested ?? (currentCodes.includes(preferred) ? preferred : accountCodes[0] ?? currentCodes[0] ?? preferred);
  return { currency, choices: [...new Set([currency, ...currentCodes, ...comparison])].sort() };
}

function validReportDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000-')) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function validateReportDateSelection(period: ReportDateSelection, today: string): string | null {
  if (period.preset !== 'custom') return null;
  if (!validReportDate(period.start) || !validReportDate(period.end)) return 'Enter both dates as YYYY-MM-DD.';
  if (period.start > period.end) return 'The start date must be on or before the end date.';
  if (period.end > today) return 'Choose an end date on or before today.';
  if (Date.parse(period.end) - Date.parse(period.start) > 1827 * DAY_MS) return 'Choose a range of up to five years.';
  return null;
}

function isoDay(value: Date): string {
  return value.toISOString().slice(0, 10);
}

export function reportPeriodBounds(
  period: ReportDateSelection,
  todayIso: string,
): { current: { start: string; end: string }; previous: { start: string; end: string } | null } {
  if (period.preset === 'custom') {
    const first = Date.parse(period.start);
    const last = Date.parse(period.end);
    const previousStart = isoDay(new Date(first - (last - first + DAY_MS)));
    return {
      current: { start: period.start, end: period.end },
      previous: validReportDate(previousStart) ? { start: previousStart, end: isoDay(new Date(first - DAY_MS)) } : null,
    };
  }

  const today = new Date(todayIso + 'T00:00:00Z');
  const year = today.getUTCFullYear();
  const month = today.getUTCMonth();
  const beginning = (offset: number) => isoDay(new Date(Date.UTC(year, month + offset, 1)));
  const lastDay = (offset: number) => new Date(Date.UTC(year, month + offset + 1, 0));
  const fullMonth = (offset: number) => ({ start: beginning(offset), end: isoDay(lastDay(offset)) });
  const comparableEnd = (offset: number) => {
    const end = lastDay(offset);
    end.setUTCDate(Math.min(today.getUTCDate(), end.getUTCDate()));
    return isoDay(end);
  };

  if (period.preset === 'lastMonth') return { current: fullMonth(-1), previous: fullMonth(-2) };
  if (period.preset === 'last3' || period.preset === 'last12') {
    const months = period.preset === 'last3' ? 3 : 12;
    return {
      current: { start: beginning(1 - months), end: todayIso },
      previous: { start: beginning(1 - 2 * months), end: comparableEnd(-months) },
    };
  }
  if (period.preset === 'ytd') return {
    current: { start: beginning(-month), end: todayIso },
    previous: { start: beginning(-12 - month), end: comparableEnd(-12) },
  };
  return {
    current: { start: beginning(0), end: todayIso },
    previous: { start: beginning(-1), end: comparableEnd(-1) },
  };
}

/** Persist only validated view settings. Unknown or damaged filters fail closed. */
export function readSavedReportView(value: unknown): ReportView | null {
  if (!value || typeof value !== 'object') return null;
  const input = value as Partial<ReportView>;
  const currency = reportCurrencyCode(input.currency);
  const period = input.period;
  const grouping = input.grouping;
  const candidateFilters = input.filters;
  if (!currency || !grouping || !['category', 'group', 'merchant', 'account'].includes(grouping) ||
      !period || !['thisMonth', 'lastMonth', 'last3', 'last12', 'ytd', 'custom'].includes(period.preset) ||
      !candidateFilters || typeof candidateFilters !== 'object' ||
      (input.analysis !== undefined && input.analysis !== 'business')) return null;
  if (period.preset === 'custom' && validateReportDateSelection(period, '9999-12-31')) return null;

  const filters = { ...EMPTY_REPORT_FILTERS };
  for (const key of Object.keys(filters) as Array<keyof ReportFilters>) {
    const ids = candidateFilters[key];
    if (!Array.isArray(ids) || !ids.every((id: unknown) => typeof id === 'string' &&
        (idPattern.test(id) || (key === 'categoryIds' && id === 'uncategorized')))) return null;
    filters[key] = [...new Set(ids)];
  }
  const selection: ReportDateSelection = period.preset === 'custom'
    ? { preset: period.preset, start: period.start, end: period.end }
    : { preset: period.preset };
  if (input.analysis === 'business') {
    if (!filters.tagIds.length || grouping !== 'category') return null;
    return { period: selection, grouping, currency, filters, analysis: 'business' };
  }
  return { period: selection, grouping, currency, filters };
}

export const MAX_FAMILY_REPORT_ACCOUNTS = 50;
export const FAMILY_REPORT_REFRESH_MS = 30_000;
export const FAMILY_REPORT_VERIFICATION_MS = 45_000;

export function familyReportVerificationIsCurrent(checkedAt: number, visitStartedAt: number, now: number): boolean {
  return checkedAt > 0 && checkedAt >= visitStartedAt && now >= checkedAt && now - checkedAt < FAMILY_REPORT_VERIFICATION_MS;
}

/** Family copies always have an explicit account filter and household-only filters. */
export function readFamilyReportView(value: unknown): ReportView | null {
  const view = readSavedReportView(value);
  if (!view || view.analysis === 'business' || view.grouping === 'merchant' || view.filters.merchantIds.length ||
    !view.filters.accountIds.length || view.filters.accountIds.length > MAX_FAMILY_REPORT_ACCOUNTS ||
    view.filters.categoryIds.length > 100 || view.filters.tagIds.length > 100) return null;
  return view;
}

export function createFamilyReportView(view: ReportView, accountIds: string[], familyAccountIds: ReadonlySet<string>): ReportView | null {
  const selected = new Set(view.filters.accountIds);
  if (accountIds.some((id) => !familyAccountIds.has(id) || (selected.size > 0 && !selected.has(id)))) return null;
  return readFamilyReportView({ ...view, filters: { ...view.filters, accountIds } });
}

/**
 * Filter actuals against the current account scope first. Preserve the split
 * parent rows needed by downstream summaries and inherit their tags only.
 */
export function filterReportTransactions(
  rows: TransactionView[],
  groupTypes: ReadonlyMap<string, string>,
  filters: ReportFilters,
  currency: string,
  visibleAccountIds: ReadonlySet<string>,
  householdId?: string,
): TransactionView[] {
  const visible = rows.filter((row) => (!householdId || row.household_id === householdId) &&
    reportCurrencyCode(row.currency) === currency && visibleAccountIds.has(row.account_id));
  const byId = new Map(visible.map((row) => [row.id, row]));
  const accountIds = new Set(filters.accountIds);
  const categoryIds = new Set(filters.categoryIds);
  const merchantIds = new Set(filters.merchantIds);
  const tagIds = new Set(filters.tagIds);
  const matching = new Set<string>();

  for (const row of reportableTransactions(visible, groupTypes)) {
    const categoryId = isUncategorized(row) ? 'uncategorized' : row.category_id;
    if (accountIds.size && !accountIds.has(row.account_id)) continue;
    if (categoryIds.size && (!categoryId || !categoryIds.has(categoryId))) continue;
    if (merchantIds.size && (!row.merchant_id || !merchantIds.has(row.merchant_id))) continue;
    const parent = row.parent_id ? byId.get(row.parent_id) : undefined;
    if (tagIds.size && !(row.tags ?? []).some((tag) => tagIds.has(tag.id)) &&
        !parent?.tags?.some((tag) => tagIds.has(tag.id))) continue;
    matching.add(row.id);
    if (row.parent_id) matching.add(row.parent_id);
  }

  return visible.filter((row) => matching.has(row.id));
}

export function reportActivityTrend(
  transactions: TransactionView[],
  groupTypeByCategoryId: ReadonlyMap<string, string>,
  range: { start: string; end: string },
) {
  const start = Date.parse(range.start);
  const end = Date.parse(range.end);
  const daily = end - start < 45 * DAY_MS;
  const totals = new Map<string, ReturnType<typeof emptyPeriod>>();
  const activity = new Map<string, ReportActivity>();
  for (const row of reportableTransactions(transactions, groupTypeByCategoryId)) {
    if (row.date < range.start || row.date > range.end) continue;
    const date = daily ? row.date : row.date.slice(0, 7) + '-01';
    const total = totals.get(date) ?? emptyPeriod();
    const kind = addActivity(total, row, groupTypeByCategoryId);
    const entries = activity.get(date) ?? { income: [], spending: [] };
    entries[kind].push(row);
    activity.set(date, entries);
    totals.set(date, total);
  }
  const points = [];
  if (daily) {
    for (let date = start; date <= end; date += DAY_MS) {
      const day = isoDay(new Date(date));
      points.push({ date: day, ...finishPeriod(totals.get(day) ?? emptyPeriod()) });
    }
  } else {
    const cursor = new Date(range.start.slice(0, 7) + '-01T00:00:00Z');
    while (cursor.getTime() <= end) {
      const date = isoDay(cursor);
      points.push({ date, ...finishPeriod(totals.get(date) ?? emptyPeriod()) });
      cursor.setUTCMonth(cursor.getUTCMonth() + 1);
    }
  }
  return { granularity: daily ? 'daily' as const : 'monthly' as const, points, activity };
}

export function reportTrendPointRange(date: string, granularity: 'daily' | 'monthly', range: { start: string; end: string }) {
  if (granularity === 'daily') return { start: date, end: date };
  const endOfMonth = new Date(`${date}T00:00:00Z`);
  endOfMonth.setUTCMonth(endOfMonth.getUTCMonth() + 1, 0);
  const last = isoDay(endOfMonth);
  return { start: date < range.start ? range.start : date, end: last > range.end ? range.end : last };
}


export type ReportFlowKind = 'income' | 'expense' | 'expense-credit' | 'income-reversal' |
  'other-income' | 'other-expense' | 'surplus' | 'deficit';

export type ReportFlowLane = {
  id: string;
  label: string;
  kind: ReportFlowKind;
  amountCents: number;
  transactions: TransactionView[];
  /** The number of dimensions represented by an aggregated lane. */
  groupedCount?: number;
};

export type ReportCashFlow = {
  inflows: ReportFlowLane[];
  outflows: ReportFlowLane[];
  grossInCents: number;
  grossOutCents: number;
  incomeCents: number;
  spendingCents: number;
  netCents: number;
  volumeCents: number;
};

const FLOW_VISIBLE_DIMENSIONS = 4;

function flowTransactionsNewestFirst(rows: TransactionView[]) {
  return rows.sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id));
}

function groupOverflowLanes(rows: ReportFlowLane[], kind: 'income' | 'expense') {
  const ordered = rows.sort((a, b) => b.amountCents - a.amountCents ||
    a.label.localeCompare(b.label) || a.id.localeCompare(b.id));
  const visible = ordered.slice(0, FLOW_VISIBLE_DIMENSIONS);
  const rest = ordered.slice(FLOW_VISIBLE_DIMENSIONS);
  if (!rest.length) return visible;
  visible.push({
    id: `other-${kind}`,
    label: kind === 'income' ? 'Other income' : 'Other expenses',
    kind: kind === 'income' ? 'other-income' : 'other-expense',
    amountCents: rest.reduce((sum, lane) => sum + lane.amountCents, 0),
    transactions: flowTransactionsNewestFirst(rest.flatMap(({ transactions }) => transactions)),
    groupedCount: rest.length,
  });
  return visible;
}

/**
 * Reconcile the report's gross activity through a single period pool. The
 * balancing lane is an arithmetic surplus or deficit, never a transaction.
 */
export function buildReportCashFlow(
  transactions: TransactionView[],
  categories: CategoryRow[],
  groups: CategoryGroupRow[],
  grouping: ReportGrouping,
): ReportCashFlow | null {
  const types = buildGroupTypeByCategoryId(categories, groups);
  const dimension = grouping === 'group' ? groupDimension(categories, groups)
    : grouping === 'merchant' ? merchantDimension
      : grouping === 'account' ? accountDimension : categoryDimension;
  const lanes = new Map<string, { id: string; label: string; kind: ReportFlowKind; cents: bigint; transactions: TransactionView[] }>();
  let grossIn = 0n;
  let grossOut = 0n;
  let income = 0n;
  let spending = 0n;

  for (const row of reportableTransactions(transactions, types)) {
    if (!Number.isSafeInteger(row.amount_cents)) return null;
    if (row.amount_cents === 0) continue;
    const signed = BigInt(row.amount_cents);
    const incoming = signed > 0n;
    const incomeCategory = isReportIncome(row, types);
    const amount = incoming ? signed : -signed;
    if (incoming) grossIn += amount;
    else grossOut += amount;
    if (incomeCategory) income += signed;
    else spending -= signed;

    const kind = incomeCategory
      ? incoming ? 'income' : 'income-reversal'
      : incoming ? 'expense-credit' : 'expense';
    const point = kind === 'income-reversal' ? { id: kind, label: 'Income reversals' }
      : kind === 'expense-credit' ? { id: kind, label: 'Expense credits' }
        : dimension(row);
    const id = `${kind}:${point.id}`;
    const lane = lanes.get(id) ?? { id, label: point.label, kind, cents: 0n, transactions: [] };
    lane.cents += amount;
    lane.transactions.push(row);
    lanes.set(id, lane);
  }

  const net = grossIn - grossOut;
  const volume = grossIn > grossOut ? grossIn : grossOut;
  if (volume > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  const items = [...lanes.values()].map(({ id, label, kind, cents, transactions: rows }) => ({
    id, label, kind, amountCents: Number(cents), transactions: flowTransactionsNewestFirst(rows),
  }));
  const inflows = groupOverflowLanes(items.filter(({ kind }) => kind === 'income'), 'income');
  const outflows = groupOverflowLanes(items.filter(({ kind }) => kind === 'expense'), 'expense');
  const credits = items.find(({ kind }) => kind === 'expense-credit');
  const reversals = items.find(({ kind }) => kind === 'income-reversal');
  if (credits) inflows.push(credits);
  if (reversals) outflows.push(reversals);
  if (net > 0n) outflows.push({ id: 'surplus', label: 'Cash flow surplus', kind: 'surplus', amountCents: Number(net), transactions: [] });
  if (net < 0n) inflows.push({ id: 'deficit', label: 'Cash flow deficit', kind: 'deficit', amountCents: Number(-net), transactions: [] });

  return {
    inflows, outflows,
    grossInCents: Number(grossIn), grossOutCents: Number(grossOut),
    incomeCents: Number(income), spendingCents: Number(spending), netCents: Number(net), volumeCents: Number(volume),
  };
}
