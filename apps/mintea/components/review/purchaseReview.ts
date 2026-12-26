import {
  addBillDays,
  buildGroupTypeByCategoryId,
  genericPayee,
  isValidIsoDate,
  normalizePayee,
  reportCurrencyCode,
  type AccountRow,
  type DateRange,
  type LedgerBillPayment,
  type ReportPeriodData,
  type TransactionView,
} from '@mintea/core';

export const PURCHASE_HISTORY_DAYS = 90;
const MIN_PURCHASE_DATES = 4;
const REVIEW_LIMIT = 3;

function scopedAccount(account: AccountRow, userId: string, householdId: string) {
  return account.household_id === householdId && account.owner_user_id === userId &&
    account.visibility === 'private' && !account.is_hidden && !account.deleted_at && !account.merged_into_account_id;
}

function namedMerchant(row: TransactionView) {
  const merchant = row.merchant;
  return merchant && merchant.id === row.merchant_id && merchant.household_id === row.household_id &&
    (merchant.account_id === row.account_id || merchant.account_id === null) &&
    !genericPayee(normalizePayee(merchant.name)) ? merchant : null;
}

function purchaseKey(accountId: string, merchantId: string) {
  return JSON.stringify([accountId, merchantId]);
}

export type PurchaseComparison = {
  entry: TransactionView;
  high: LedgerBillPayment;
  earlierDates: number;
};

/** Reuse Weekly review's existing posted payment history. Pending rows can
 * withhold a current comparison but never provide evidence for one. */
export function purchasesAboveEarlierHigh({
  current, previous, range, accounts, historyAccounts, history, userId, householdId, currency,
}: {
  current: ReportPeriodData;
  previous: ReportPeriodData;
  range: DateRange;
  accounts: AccountRow[];
  historyAccounts: AccountRow[];
  history: LedgerBillPayment[];
  userId: string;
  householdId: string;
  currency: string;
}): PurchaseComparison[] {
  if (current.truncated || previous.truncated) return [];
  const code = reportCurrencyCode(currency);
  if (!code) return [];
  const historyIds = new Set(historyAccounts.filter((account) => scopedAccount(account, userId, householdId)).map(({ id }) => id));
  const accountIds = new Set(accounts.filter((account) => historyIds.has(account.id) && scopedAccount(account, userId, householdId))
    .map(({ id }) => id));
  if (!accountIds.size) return [];

  const rows = [...previous.transactions, ...current.transactions].filter((row) => row.household_id === householdId &&
    accountIds.has(row.account_id) && reportCurrencyCode(row.currency) === code && isValidIsoDate(row.date));
  for (const row of rows) {
    if (row.account?.id !== row.account_id || !scopedAccount(row.account, userId, householdId)) accountIds.delete(row.account_id);
  }
  const splitParents = new Set(rows.flatMap(({ parent_id }) => parent_id ? [parent_id] : []));
  const chargeCounts = new Map<string, number>();
  const sourceCounts = new Map<string, number>();
  const rowCounts = new Map<string, number>();
  const rowsById = new Map(rows.map((row) => [row.id, row]));
  const increment = (counts: Map<string, number>, key: string) => counts.set(key, (counts.get(key) ?? 0) + 1);
  const charge = (key: string, date: string, cents: number) => JSON.stringify([key, date, cents]);
  for (const row of rows) {
    increment(rowCounts, row.id);
    if (row.plaid_transaction_id) increment(sourceCounts, row.plaid_transaction_id);
    const merchant = namedMerchant(row);
    if (merchant && !row.is_hidden && !row.deleted_at && !row.parent_id && row.amount_cents < 0) {
      increment(chargeCounts, charge(purchaseKey(row.account_id, merchant.id), row.date, row.amount_cents));
    }
  }

  const start = addBillDays(range.start, -PURCHASE_HISTORY_DAYS);
  const historyByMerchant = new Map<string, LedgerBillPayment[]>();
  for (const payment of history) {
    const recent = rowsById.get(payment.id);
    if (payment.splitParent || !accountIds.has(payment.accountId) || reportCurrencyCode(payment.currency) !== code ||
      !isValidIsoDate(payment.date) || payment.date < start || payment.date >= range.start ||
      !Number.isSafeInteger(payment.amountCents) || payment.amountCents <= 0 ||
      (recent && (recent.date !== payment.date || recent.is_pending || recent.is_hidden || recent.deleted_at ||
        recent.has_splits || recent.parent_id || splitParents.has(recent.id) || recent.transfer_pair_id ||
        recent.account_id !== payment.accountId || recent.amount_cents !== -payment.amountCents ||
        namedMerchant(recent)?.id !== payment.payee))) continue;
    const key = purchaseKey(payment.accountId, payment.payee);
    const payments = historyByMerchant.get(key);
    if (payments) payments.push(payment);
    else historyByMerchant.set(key, [payment]);
  }
  const baselines = new Map<string, { high: LedgerBillPayment; earlierDates: number }>();
  for (const [key, payments] of historyByMerchant) {
    payments.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
    const latestByAmount = new Map<number, string>();
    const dates = new Set<string>();
    let high = payments[0]!;
    for (const payment of payments) {
      const prior = latestByAmount.get(payment.amountCents);
      if (!prior || prior < addBillDays(payment.date, -1)) dates.add(payment.date);
      latestByAmount.set(payment.amountCents, payment.date);
      if (payment.amountCents > high.amountCents) high = payment;
    }
    if (dates.size >= MIN_PURCHASE_DATES) baselines.set(key, { high, earlierDates: dates.size });
  }

  const categoryTypes = buildGroupTypeByCategoryId(current.categories, current.groups);
  const matches: PurchaseComparison[] = [];
  for (const row of rows) {
    if (row.date < range.start || row.date > range.end || !accountIds.has(row.account_id) ||
      row.is_pending || row.is_hidden || row.deleted_at || row.has_splits || row.parent_id || splitParents.has(row.id) || row.transfer_pair_id ||
      row.amount_overridden || row.date_overridden || !Number.isSafeInteger(row.amount_cents) || row.amount_cents >= 0 ||
      (row.category_id && categoryTypes.get(row.category_id) !== 'expense') || rowCounts.get(row.id) !== 1 ||
      (row.plaid_transaction_id && sourceCounts.get(row.plaid_transaction_id) !== 1)) continue;
    const provider = row.plaid_category;
    if (provider && typeof provider === 'object' && !Array.isArray(provider) &&
      (provider.primary === 'TRANSFER_IN' || provider.primary === 'TRANSFER_OUT' ||
        provider.detailed === 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT')) continue;
    const merchant = namedMerchant(row);
    if (!merchant) continue;
    const key = purchaseKey(row.account_id, merchant.id);
    const baseline = baselines.get(key);
    if (!baseline || BigInt(-row.amount_cents) < 2n * BigInt(baseline.high.amountCents)) continue;
    if ((chargeCounts.get(charge(key, row.date, row.amount_cents)) ?? 0) > 1 ||
      chargeCounts.has(charge(key, addBillDays(row.date, -1), row.amount_cents)) ||
      chargeCounts.has(charge(key, addBillDays(row.date, 1), row.amount_cents))) continue;
    matches.push({ entry: row, ...baseline });
  }
  return matches.sort((a, b) => a.entry.amount_cents - b.entry.amount_cents ||
    b.entry.date.localeCompare(a.entry.date) || a.entry.id.localeCompare(b.entry.id)).slice(0, REVIEW_LIMIT);
}
