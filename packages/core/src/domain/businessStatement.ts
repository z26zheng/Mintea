import type { ReportPeriodData } from '../db/reports';
import type { TransactionView } from '../db/transactions';
import type { DateRange } from './dates';
import { centsToCsvAmount, toCsv, type CsvColumn } from './csv';
import {
  buildGroupTypeByCategoryId, filterReportTransactions, reportCurrencyCode, reportableTransactions,
  validateReportDateSelection, type ReportFilters,
} from './reports';

type Section = 'income' | 'expense' | 'uncategorized';

export type BusinessActivity = {
  transaction: TransactionView;
  section: Section;
  tags: string[];
};

type ActivityTotals = {
  incomeCents: number;
  expenseCents: number;
  netCents: number;
};

export type BusinessCategory = {
  id: string;
  name: string;
  cents: number;
  transactions: TransactionView[];
};

export type BusinessMonth = ActivityTotals & {
  date: string;
  transactions: TransactionView[];
};

type StatementEntry = Omit<BusinessCategory, 'cents'> & { exactCents: bigint | null };

const bankAdjustmentGroup = { id: 'bank-split-amount-adjustments', name: 'Bank split amount adjustments' };

export type BusinessStatementData = ActivityTotals & {
  activity: BusinessActivity[];
  incomeCategories: BusinessCategory[];
  expenseCategories: BusinessCategory[];
  uncategorized: TransactionView[];
  months: BusinessMonth[];
  tags: string[];
};

function add(total: bigint | null, cents: number): bigint | null {
  return total !== null && Number.isSafeInteger(cents) ? total + BigInt(cents) : null;
}

function safeCents(exact: bigint | null): number {
  const cents = exact === null ? Number.NaN : Number(exact);
  return Number.isSafeInteger(cents) ? cents : Number.NaN;
}

function totals() {
  return { income: 0n as bigint | null, expense: 0n as bigint | null };
}

function summary({ income, expense }: ReturnType<typeof totals>): ActivityTotals {
  return {
    incomeCents: safeCents(income), expenseCents: safeCents(expense),
    netCents: safeCents(income === null || expense === null ? null : income - expense),
  };
}

function monthKeys({ start, end }: DateRange): string[] {
  const ordinal = (date: string) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1;
  const first = ordinal(start);
  const last = ordinal(end);
  return Array.from({ length: last - first + 1 }, (_, offset) => {
    const month = first + offset;
    return `${String(Math.floor(month / 12)).padStart(4, '0')}-${String(month % 12 + 1).padStart(2, '0')}-01`;
  });
}

/** Build a statement only for the explicitly selected, still-readable tags. */
export function buildBusinessStatement({ data, filters, currency, accountIds, householdId, range }: {
  data: ReportPeriodData;
  filters: ReportFilters;
  currency: string;
  accountIds: ReadonlySet<string>;
  householdId: string;
  range: DateRange;
}): BusinessStatementData | null {
  const selectedTags = new Set(filters.tagIds);
  const tagNames = new Map(data.tags?.filter((tag) => tag.household_id === householdId && selectedTags.has(tag.id))
    .map(({ id, name }) => [id, name]));
  const code = reportCurrencyCode(currency);
  if (data.truncated || !code || !selectedTags.size || tagNames.size !== selectedTags.size ||
      filters.accountIds.some((id) => !accountIds.has(id)) ||
      validateReportDateSelection({ preset: 'custom', ...range }, '9999-12-31')) return null;

  const groups = new Set(data.groups.filter((group) => group.household_id === householdId).map(({ id }) => id));
  const categories = data.categories.filter((category) => category.household_id === householdId && groups.has(category.group_id));
  const types = buildGroupTypeByCategoryId(categories, data.groups);
  const rows = data.transactions.filter((row) => row.household_id === householdId && row.date >= range.start && row.date <= range.end &&
    row.account?.id === row.account_id && row.account.household_id === householdId &&
    !row.account.deleted_at && !row.account.merged_into_account_id);
  const matches = filterReportTransactions(rows, types, filters, code, accountIds, householdId);
  const byId = new Map(matches.map((row) => [row.id, row]));
  const activity: BusinessActivity[] = [];
  const incomeCategories = new Map<string, StatementEntry>();
  const expenseCategories = new Map<string, StatementEntry>();
  const uncategorized: TransactionView[] = [];
  const total = totals();
  const months = new Map(monthKeys(range).map((date) => [date, { ...totals(), transactions: [] as TransactionView[] }]));

  for (const transaction of reportableTransactions([...byId.values()], types)) {
    const parent = transaction.parent_id ? byId.get(transaction.parent_id) : undefined;
    const matchingTags = new Set([...transaction.tags, ...(parent?.tags ?? [])].map(({ id }) => id));
    const tags = [...matchingTags].flatMap((id) => tagNames.has(id) ? [tagNames.get(id)!] : []).sort();
    const category = transaction.category;
    const type = category && category.system_key !== 'uncategorized' ? types.get(category.id) : undefined;
    const categorySection = type === 'income' || type === 'expense' ? type : undefined;
    const adjustmentSection = transaction.splitAdjustmentIsIncome === undefined ? 'uncategorized'
      : transaction.splitAdjustmentIsIncome ? 'income' : 'expense';
    const section = categorySection ?? adjustmentSection;
    const month = months.get(transaction.date.slice(0, 7) + '-01')!;
    activity.push({ transaction, section, tags });
    month.transactions.push(transaction);

    if (section === 'uncategorized') {
      uncategorized.push(transaction);
      continue;
    }

    const cents = section === 'income' ? transaction.amount_cents : -transaction.amount_cents;
    total[section] = add(total[section], cents);
    month[section] = add(month[section], cents);
    const breakdown = section === 'income' ? incomeCategories : expenseCategories;
    const { id, name } = categorySection && category ? category : bankAdjustmentGroup;
    const entry = breakdown.get(id) ?? { id, name, exactCents: 0n, transactions: [] };
    entry.exactCents = add(entry.exactCents, cents);
    entry.transactions.push(transaction);
    breakdown.set(entry.id, entry);
  }

  function categoryRows(values: Map<string, StatementEntry>): BusinessCategory[] {
    return [...values.values()].map(({ exactCents, ...row }) => ({ ...row, cents: safeCents(exactCents) }))
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  }

  return {
    ...summary(total), activity, uncategorized,
    incomeCategories: categoryRows(incomeCategories), expenseCategories: categoryRows(expenseCategories),
    months: [...months].map(([date, month]) => ({ date, ...summary(month), transactions: month.transactions })),
    tags: [...tagNames.values()].sort(),
  };
}

const csvColumns: CsvColumn<BusinessActivity>[] = [
  { header: 'Date', value: ({ transaction }) => transaction.date },
  { header: 'Description', value: ({ transaction }) => transaction.merchant?.name ?? transaction.description },
  { header: 'Account', value: ({ transaction }) => transaction.account?.name },
  { header: 'Category', value: ({ transaction }) => transaction.category?.name ?? 'Uncategorized' },
  { header: 'Matched tags', value: ({ tags }) => tags.join(' | ') },
  { header: 'Currency', value: ({ transaction }) => reportCurrencyCode(transaction.currency) },
  { header: 'Split allocation', value: ({ transaction }) => transaction.parent_id ? 'Yes' : 'No' },
  { header: 'Income', value: ({ section, transaction }) => section === 'income' ? centsToCsvAmount(transaction.amount_cents) : null },
  { header: 'Expenses', value: ({ section, transaction }) => section === 'expense' ? centsToCsvAmount(-transaction.amount_cents) : null },
  { header: 'Uncategorized activity', value: ({ section, transaction }) => section === 'uncategorized' ? centsToCsvAmount(transaction.amount_cents) : null },
  { header: 'Bank split amount adjustment', value: ({ transaction }) => transaction.plaid_split_adjustment ? 'Yes' : null },
];

export function businessStatementCsv(statement: BusinessStatementData): string {
  return toCsv(statement.activity, csvColumns);
}
