import {
  addBillDays,
  breakdownByCategory,
  buildGroupTypeByCategoryId,
  buildRecurringWorkspace,
  genericPayee,
  isValidIsoDate,
  normalizePayee,
  reportCurrencyCode,
  reportableTransactions,
  type AccountRow,
  type BillEvent,
  type BillOccurrenceRow,
  type BillPlanRow,
  type CardStatementPayment,
  type DateRange,
  type LedgerBillPayment,
  type RecurringBill,
  type ReviewedBillPaymentMatch,
  type ReportPeriodData,
  type TransactionView,
} from '@mintea/core';

export function reviewDates(today: string) {
  return {
    current: { start: addBillDays(today, -6), end: today },
    previous: { start: addBillDays(today, -13), end: addBillDays(today, -7) },
    upcoming: { start: today, end: addBillDays(today, 6) },
  };
}

export function reviewAccounts(accounts: AccountRow[], userId: string, householdId: string) {
  return accounts.filter((account) => account.household_id === householdId && account.deleted_at === null &&
    !account.merged_into_account_id && (account.visibility === 'family' || account.owner_user_id === userId));
}

export function reviewCurrency(accounts: AccountRow[], requested: string | null, preferred: string,
  billScope?: { plans: readonly BillPlanRow[]; userId: string; householdId: string },
) {
  const accountCodes = accounts.flatMap(({ currency }) => reportCurrencyCode(currency) ?? []).sort();
  const unlinkedBillCodes = billScope?.plans.flatMap((plan) =>
    plan.user_id === billScope.userId && plan.household_id === billScope.householdId &&
      plan.state === 'tracked' && !plan.account_id && !plan.card_account_id && !plan.source_payment_id
      ? reportCurrencyCode(plan.currency) ?? [] : [],
  ) ?? [];
  const options = [...new Set([...accountCodes, ...unlinkedBillCodes])].sort();
  const requestedCode = reportCurrencyCode(requested);
  const preferredCode = reportCurrencyCode(preferred);
  const defaults = accountCodes.length ? accountCodes : options;
  const chosen = requestedCode && options.includes(requestedCode) ? requestedCode
    : preferredCode && defaults.includes(preferredCode) ? preferredCode : defaults[0] ?? null;
  return { options, chosen, fallback: requested !== null && requestedCode !== chosen };
}

function inRange(date: string, range: DateRange) {
  return date >= range.start && date <= range.end;
}

function safeInteger(value: bigint): number | null {
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : null;
}

function isLargerAmount(a: TransactionView, b: TransactionView) {
  return Math.abs(b.amount_cents) - Math.abs(a.amount_cents) || b.date.localeCompare(a.date) || a.id.localeCompare(b.id);
}

function exactSpending(row: { amountCents: number; transactions: TransactionView[] } | undefined): bigint {
  if (!row) return 0n;
  if (Number.isSafeInteger(row.amountCents)) return BigInt(row.amountCents);
  return row.transactions.reduce((sum, { amount_cents }) => sum - BigInt(amount_cents), 0n);
}

const magnitude = (cents: bigint) => cents < 0n ? -cents : cents;

export type DuplicateCharge = {
  match: 'merchant' | 'description';
  entries: [TransactionView, TransactionView];
};

const DAY_MS = 86_400_000;

function duplicateCharges(entries: TransactionView[], latest: DateRange, currentTypes: ReadonlyMap<string, string>,
  previousTypes: ReadonlyMap<string, string>): DuplicateCharge[] {
  const byCharge = new Map<string, { row: TransactionView; day: number; match: DuplicateCharge['match'] }[]>();
  for (const row of entries) {
    // These are reportable rows from a complete period. Split allocations are
    // parts of a charge and the underlying split parents have been excluded.
    if (row.parent_id || row.amount_cents >= 0 || row.date_overridden || row.amount_overridden || !isValidIsoDate(row.date)) continue;
    const types = inRange(row.date, latest) ? currentTypes : previousTypes;
    if (types.get(row.category_id ?? '') === 'income') continue;

    const merchant = row.merchant;
    if ((row.merchant_id || merchant) && (!merchant || merchant.id !== row.merchant_id || merchant.household_id !== row.household_id ||
      (merchant.account_id !== null && merchant.account_id !== row.account_id))) continue;
    const label = normalizePayee(merchant?.name ?? row.description);
    if (!/\p{L}/u.test(label) || genericPayee(label.replace(/[^\p{L}\p{N}]+/gu, ' '))) continue;
    const match = merchant ? 'merchant' : 'description';
    const key = JSON.stringify([row.account_id, reportCurrencyCode(row.currency), row.amount_cents, match, merchant?.id ?? label]);
    const group = byCharge.get(key) ?? [];
    group.push({ row, day: Date.parse(row.date), match });
    byCharge.set(key, group);
  }

  const pairs: DuplicateCharge[] = [];
  for (const group of byCharge.values()) {
    group.sort((a, b) => a.day - b.day || a.row.id.localeCompare(b.row.id));
    let start = 0;
    for (let end = 1; end <= group.length; end++) {
      // Treat adjacent dates as one run. With three or more debits there is
      // no reliable pair to suggest, even when the latest two are on one day.
      if (end < group.length && group[end].day - group[end - 1].day <= DAY_MS) continue;
      const { row: earlier } = group[start];
      const { row: later, match } = group[end - 1];
      const pair = end - start === 2;
      start = end;
      if (!pair || !inRange(later.date, latest) || earlier.id === later.id) continue;
      if (earlier.plaid_transaction_id && earlier.plaid_transaction_id === later.plaid_transaction_id) continue;
      if (earlier.authorized_date && later.authorized_date && earlier.authorized_date !== later.authorized_date) continue;
      pairs.push({ match, entries: [earlier, later] });
    }
  }
  return pairs.sort((a, b) => b.entries[1].date.localeCompare(a.entries[1].date) || a.entries[1].id.localeCompare(b.entries[1].id));
}

export function weeklyActivity({ report, previousReport, dates, householdId, accounts, currency }: {
  report: ReportPeriodData;
  previousReport: ReportPeriodData | null;
  dates: ReturnType<typeof reviewDates>;
  householdId: string;
  accounts: AccountRow[];
  currency: string;
}) {
  if (report.truncated) return { kind: 'partial' as const };
  const accountIds = new Set(accounts.map(({ id }) => id));
  const groups = buildGroupTypeByCategoryId(report.categories, report.groups);

  function getWeek(period: ReportPeriodData, range: DateRange, types: ReadonlyMap<string, string>) {
    const rows = period.transactions.filter((row) => row.household_id === householdId && accountIds.has(row.account_id) &&
      reportCurrencyCode(row.currency) === currency && inRange(row.date, range));
    // Period hydration rechecks accounts after reading the ledger pages.
    if (rows.some((row) => row.account?.id !== row.account_id || row.account.household_id !== householdId)) return 'access-changed' as const;
    const entries = reportableTransactions(rows, types).filter(({ amount_cents }) => amount_cents !== 0);
    if (entries.some(({ amount_cents }) => !Number.isSafeInteger(amount_cents))) return 'limit' as const;
    let inflow = 0n;
    let outflow = 0n;
    for (const { amount_cents } of entries) {
      if (amount_cents > 0) inflow += BigInt(amount_cents);
      else outflow -= BigInt(amount_cents);
    }
    return {
      inflowCents: safeInteger(inflow), outflowCents: safeInteger(outflow), netCents: safeInteger(inflow - outflow),
      entries, spending: breakdownByCategory(rows, types).rows,
    };
  }

  const current = getWeek(report, dates.current, groups);
  if (typeof current === 'string') return { kind: current } as const;
  const previousTypes = previousReport && !previousReport.truncated
    ? buildGroupTypeByCategoryId(previousReport.categories, previousReport.groups) : null;
  const earlier = previousReport && previousTypes ? getWeek(previousReport, dates.previous, previousTypes) : null;
  if (earlier === 'access-changed') return { kind: earlier } as const;
  const previous = earlier === 'limit' ? null : earlier;
  const compare = Boolean(previous?.entries.length);
  const currentById = new Map(current.spending.map((row) => [row.id, row]));
  const previousById = new Map(previous?.spending.map((row) => [row.id, row]));
  const ids = [...new Set([...currentById.keys(), ...previousById.keys()])];
  const rows = ids.map((id) => {
    const currentRow = currentById.get(id);
    const previousRow = previousById.get(id);
    const currentExact = exactSpending(currentRow);
    const previousExact = exactSpending(previousRow);
    const difference = currentExact - previousExact;
    const order = compare ? difference : currentExact;
    return {
      id, label: currentRow?.label ?? previousRow?.label ?? 'Category',
      currentCents: safeInteger(currentExact), previousCents: safeInteger(previousExact), changeCents: safeInteger(difference),
      decreasing: order < 0n, order,
      currentRows: currentRow?.transactions ?? [], previousRows: previousRow?.transactions ?? [],
    };
  });
  const categories = rows.filter((row) => compare ? row.order !== 0n : row.currentRows.length > 0).sort((a, b) => {
    const left = magnitude(a.order);
    const right = magnitude(b.order);
    return left === right ? a.label.localeCompare(b.label) || a.id.localeCompare(b.id) : left > right ? -1 : 1;
  }).slice(0, 4).map(({ order, ...row }) => row);
  const biggest = [...current.entries].sort(isLargerAmount);
  return {
    kind: 'ready' as const,
    current, previous, compare,
    categories,
    duplicates: previous && previousTypes ? duplicateCharges([...previous.entries, ...current.entries], dates.current, groups, previousTypes) : [],
    incoming: biggest.filter(({ amount_cents }) => amount_cents > 0).slice(0, 3),
    outgoing: biggest.filter(({ amount_cents }) => amount_cents < 0).slice(0, 3),
  };
}

export function weeklyBills({ dates, userId, householdId, accounts, currency, plans, overrides, statementPayments, reviewedPaymentMatches, paymentRevisions, detected, ledger }: {
  dates: ReturnType<typeof reviewDates>;
  userId: string;
  householdId: string;
  accounts: AccountRow[];
  currency: string;
  plans: BillPlanRow[];
  overrides: BillOccurrenceRow[];
  statementPayments?: CardStatementPayment[];
  reviewedPaymentMatches?: ReviewedBillPaymentMatch[] | undefined;
  paymentRevisions?: ReadonlyMap<string, string> | undefined;
  detected: RecurringBill[];
  ledger: LedgerBillPayment[];
}) {
  const ids = new Set(accounts.map(({ id }) => id));
  const scoped = plans.filter((plan) => plan.user_id === userId && plan.household_id === householdId &&
    reportCurrencyCode(plan.currency) === currency && (!plan.account_id || ids.has(plan.account_id)),
  ).map((plan) => ({ ...plan, currency }));
  const planIds = new Set(scoped.map(({ id }) => id));
  const workspace = buildRecurringWorkspace({
    today: dates.current.end,
    plans: scoped,
    overrides: overrides.filter(({ bill_id }) => planIds.has(bill_id)),
    statementPayments,
    reviewedPaymentMatches,
    paymentRevisions,
    accounts,
    detected: detected.filter((bill) => ids.has(bill.accountId) && reportCurrencyCode(bill.currency) === currency).map((bill) => ({ ...bill, currency })),
    ledger: ledger.filter((payment) => ids.has(payment.accountId) && reportCurrencyCode(payment.currency) === currency),
  });
  const events: BillEvent[] = workspace.upcoming.filter((event) => inRange(event.date, dates.upcoming) && event.status === 'expected');
  if (events.some(({ amountCents }) => !Number.isSafeInteger(amountCents) || amountCents <= 0)) return null;
  const trackedCents = safeInteger(events.reduce((sum, event) => event.bill.plan && !event.hasPossibleMatch ? sum + BigInt(event.amountCents) : sum, 0n));
  const possibleCents = safeInteger(events.reduce((sum, event) => event.bill.plan && event.hasPossibleMatch ? sum + BigInt(event.amountCents) : sum, 0n));
  const estimatedCents = safeInteger(events.reduce((sum, event) => !event.bill.plan ? sum + BigInt(event.amountCents) : sum, 0n));
  if (trackedCents === null || estimatedCents === null || possibleCents === null) return null;
  return { events, trackedCents, estimatedCents, possibleCents };
}
