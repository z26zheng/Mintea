import type { AccountRow, LedgerBillPayment, TransactionRow } from '@mintea/core';

type Reader = { userId: string; householdId: string };
type LedgerScope = { householdId: string; currency: string; accountIds: ReadonlySet<string> };

export function visiblePlanAccounts(accounts: AccountRow[], { userId, householdId }: Reader) {
  return accounts.filter((account) => account.household_id === householdId &&
    (account.visibility === 'family' || account.owner_user_id === userId) &&
    account.deleted_at === null && !account.merged_into_account_id);
}

export function scopedPlanEntries<Row extends Pick<TransactionRow, 'household_id' | 'currency' | 'account_id'>>(rows: Row[], scope: LedgerScope) {
  return rows.filter((row) => row.household_id === scope.householdId && row.currency.trim().toUpperCase() === scope.currency &&
    scope.accountIds.has(row.account_id));
}

export function scopedBillPayments(payments: LedgerBillPayment[], accountIds: ReadonlySet<string>, currency: string) {
  return payments.filter((payment) => accountIds.has(payment.accountId) && payment.currency.trim().toUpperCase() === currency)
    .map((payment) => payment.currency === currency ? payment : { ...payment, currency });
}
