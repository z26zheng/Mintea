import type { ReportPeriodData } from '../db/reports';
import type { TransactionView } from '../db/transactions';
import { BUDGET_CURRENCY, budgetMonthRange, shiftBudgetMonth } from './budget';
import type { DateRange } from './dates';
import { buildGroupTypeByCategoryId, reportCurrencyCode, reportSpendingByDay, summarizeReportSpending } from './reports';

export function budgetTagWindows(month: string, today: string) {
  const selected = budgetMonthRange(month);
  const prior = selected.start > '0001-01-01' ? budgetMonthRange(shiftBudgetMonth(selected.start, -1)) : null;
  const inProgress = selected.start <= today && today <= selected.end;
  const comparisonEnd = inProgress && prior ? prior.start.slice(0, 8) + today.slice(-2) : prior?.end;
  return {
    selected,
    current: selected.start <= today ? { start: selected.start, end: inProgress ? today : selected.end } : null,
    previous: prior && prior.start <= today && comparisonEnd ? {
      start: prior.start, end: [comparisonEnd, prior.end, today].sort()[0]!,
    } : null,
  };
}

const emptyTransactions: TransactionView[] = [];

export type BudgetTagSpending = ReturnType<typeof summarizeReportSpending> & { transactions: TransactionView[] };

/** Match each expense allocation once per tag, inheriting tags from its eligible original entry. */
export function collectBudgetTagSpending(data: ReportPeriodData, range: DateRange, scope: {
  householdId: string;
  accountIds: ReadonlySet<string>;
}) {
  if (data.truncated) return null;
  const { householdId, accountIds } = scope;
  const tagIds = new Set(data.tags?.flatMap((tag) => tag.household_id === householdId ? [tag.id] : []));
  const options = new Map<string, TransactionView[]>();
  const rows = data.transactions.filter((row) => row.household_id === householdId && row.date >= range.start && row.date <= range.end &&
    accountIds.has(row.account_id) && row.account?.id === row.account_id && row.account.household_id === householdId &&
    !row.account.deleted_at && !row.account.merged_into_account_id && reportCurrencyCode(row.currency) === BUDGET_CURRENCY);
  const byId = new Map(rows.map((row) => [row.id, row]));
  const types = buildGroupTypeByCategoryId(data.categories, data.groups);
  for (const day of reportSpendingByDay([...byId.values()], types, range).values()) {
    for (const row of day.transactions) {
      const parent = row.parent_id ? byId.get(row.parent_id) : undefined;
      const matched = new Set([...row.tags, ...(parent?.tags ?? [])].map(({ id }) => id));
      for (const id of matched) {
        if (!tagIds.has(id)) continue;
        const transactions = options.get(id) ?? [];
        transactions.push(row);
        options.set(id, transactions);
      }
    }
  }
  return new Map([...tagIds].map((id) => {
    const transactions = options.get(id) ?? emptyTransactions;
    return [id, { ...summarizeReportSpending(transactions), transactions }] as const;
  }));
}
