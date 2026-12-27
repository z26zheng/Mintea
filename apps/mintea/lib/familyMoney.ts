import { formatExactMoney } from '@mintea/core/domain/money';
import type { AccountRow, DateRange, TransactionView } from '@mintea/core';

function isActiveInFamily(account: AccountRow, householdId: string) {
  return account.household_id === householdId && account.deleted_at === null && account.merged_into_account_id === null;
}

function isSharedInFamily(account: AccountRow, householdId: string) {
  return isActiveInFamily(account, householdId) && account.visibility === 'family';
}

export function familyAccountScope(accounts: AccountRow[], householdId: string, readerId: string) {
  const active = accounts.filter((account) => isActiveInFamily(account, householdId));
  return {
    shared: active.filter((account) => account.visibility === 'family'),
    owned: active.filter((account) => account.owner_user_id === readerId),
  };
}

export function sharedAccountKey(accounts: AccountRow[]) {
  return accounts.map(({ id }) => id).sort().join(',');
}

export type FamilyMovement = Pick<TransactionView, 'id' | 'account_id' | 'date' | 'currency' | 'amount_cents' | 'description' | 'parent_id'> & {
  categoryName: string | null;
  adjustment: 'spendingCredit' | 'incomeReversal' | null;
};

export function familyMovement(row: TransactionView, isReportIncome: boolean): FamilyMovement {
  const { id, account_id, date, currency, amount_cents, description, parent_id, category } = row;
  const spendingCredit = amount_cents > 0 && !isReportIncome;
  const incomeReversal = amount_cents < 0 && isReportIncome;
  return {
    id, account_id, date, currency, amount_cents, description, parent_id,
    categoryName: category?.name ?? null,
    adjustment: spendingCredit ? 'spendingCredit' : incomeReversal ? 'incomeReversal' : null,
  };
}

/** Keep both sides of a split inside the same shared account and currency. */
export function scopedFamilyTransactions(rows: TransactionView[], accounts: AccountRow[], householdId: string, range: DateRange) {
  const allowed = new Set(accounts.filter((account) => isSharedInFamily(account, householdId)).map(({ id }) => id));
  const byId = new Map(rows.filter((row) => row.household_id === householdId && allowed.has(row.account_id) &&
    row.date >= range.start && row.date <= range.end).map((row) => [row.id, row]));
  return [...byId.values()].filter((row) => {
    if (!row.parent_id) return true;
    const parent = byId.get(row.parent_id);
    return parent?.account_id === row.account_id && parent.currency === row.currency;
  });
}

function sumCents(amounts: number[]): number | null {
  let total = 0n;
  for (const cents of amounts) {
    if (!Number.isSafeInteger(cents)) return null;
    total += BigInt(cents);
  }
  return total > BigInt(Number.MAX_SAFE_INTEGER) || total < BigInt(Number.MIN_SAFE_INTEGER) ? null : Number(total);
}

export function familyCurrency(value: string): string | null {
  const normalized = value.trim().toUpperCase();
  return /^[A-Z]{3}$/.test(normalized) ? normalized : null;
}

export function formatFamilyAmount(cents: number, currency: string): string {
  return Number.isSafeInteger(cents) ? formatExactMoney(cents, currency) : 'Unavailable';
}

export function familyMoneyForCurrency(accounts: AccountRow[], activity: FamilyMovement[], householdId: string, currency: string) {
  const shared = accounts.filter((account) => isSharedInFamily(account, householdId));
  const allowed = new Set(shared.map(({ id }) => id));
  const balances = shared.filter((account) => familyCurrency(account.currency) === currency);
  const rows = activity.filter((row) => familyCurrency(row.currency) === currency && allowed.has(row.account_id));
  const movements = rows.filter(({ amount_cents }) => amount_cents !== 0);
  const incoming = rows.filter(({ amount_cents }) => amount_cents > 0);
  const outgoing = rows.filter(({ amount_cents }) => amount_cents < 0);
  const validAmounts = rows.every(({ amount_cents }) => Number.isSafeInteger(amount_cents));
  return {
    balances,
    balanceCents: sumCents(balances.map(({ current_balance_cents }) => current_balance_cents)),
    movements,
    incoming,
    outgoing,
    spendingCreditsCents: sumCents(incoming.filter(({ adjustment }) => adjustment === 'spendingCredit').map(({ amount_cents }) => amount_cents)),
    incomeReversalsCents: sumCents(outgoing.filter(({ adjustment }) => adjustment === 'incomeReversal').map(({ amount_cents }) => -amount_cents)),
    inCents: validAmounts ? sumCents(incoming.map(({ amount_cents }) => amount_cents)) : null,
    outCents: validAmounts ? sumCents(outgoing.map(({ amount_cents }) => -amount_cents)) : null,
    netCents: validAmounts ? sumCents(rows.map(({ amount_cents }) => amount_cents)) : null,
  };
}
