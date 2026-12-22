import type { AccountRow, PeriodSummary, ProfileRow, TransactionRow } from '@mintea/core';

type Read = { unavailable: boolean; pending: boolean; count?: number; paused?: boolean };

type SourceAccount = Pick<AccountRow, 'id' | 'household_id' | 'owner_user_id' | 'visibility' | 'deleted_at' | 'merged_into_account_id'>;
type SourceEntry = Pick<TransactionRow, 'account_id' | 'household_id' | 'parent_id' | 'is_hidden' | 'deleted_at' | 'needs_review'>;

/** These reads finish independently. Do not combine a previous reader’s
 * profile with a newly verified account list, even for the empty state. */
export function overviewAccountsMatch(
  viewer: string | null, profile: Pick<ProfileRow, 'id' | 'household_id'>, accounts: readonly SourceAccount[],
) {
  return Boolean(viewer && viewer === profile.id && profile.household_id) &&
    accounts.every((account) => account.household_id === profile.household_id &&
      !account.deleted_at && !account.merged_into_account_id &&
      (account.visibility === 'family' || account.owner_user_id === viewer));
}

/** An account can be archived while a cached ledger page is still present.
 * Withholding the card avoids both a private count and a false empty state. */
export function overviewPageMatches(
  household: string, accountIds: ReadonlySet<string>, entries: readonly SourceEntry[], reviewOnly = false,
) {
  return entries.every((row) => row.household_id === household && accountIds.has(row.account_id) &&
    !row.parent_id && !row.deleted_at && !row.is_hidden && (!reviewOnly || row.needs_review));
}

export function unavailableRead(read: { isError: boolean; isPaused: boolean }) {
  return read.isError || read.isPaused;
}

/** A failed or unfinished read can never establish that onboarding is safe. */
export function overviewState(read: Read) {
  if (read.count !== undefined && read.count > 0) return 'ready';
  if (read.unavailable || read.paused) return 'failed';
  if (read.pending || read.count === undefined) return 'loading';
  return 'welcome';
}

export function accountCurrencies(accounts: Pick<AccountRow, 'currency'>[]) {
  return [...new Set(accounts.map(({ currency }) => currency.trim().toUpperCase()))]
    .filter((code) => /^[A-Z]{3}$/.test(code))
    .sort((a, b) => a === 'USD' ? -1 : b === 'USD' ? 1 : a.localeCompare(b));
}

export function activeCurrency(currencies: string[], chosen: string | null, preferred: string) {
  const chosenCode = typeof chosen === 'string' ? chosen.trim().toUpperCase() : null;
  const preferredCode = preferred.trim().toUpperCase();
  if (chosenCode && currencies.includes(chosenCode)) return chosenCode;
  return currencies.includes(preferredCode) ? preferredCode : currencies[0] ?? 'USD';
}

export function cashFlowBars({ incomeCents, spendingCents }: Pick<PeriodSummary, 'incomeCents' | 'spendingCents'>) {
  const largest = Math.max(Math.abs(incomeCents), Math.abs(spendingCents), 1);
  const supported = Number.isSafeInteger(incomeCents) && Number.isSafeInteger(spendingCents);
  return [
    { kind: 'income', label: incomeCents < 0 ? 'Net income reversals' : 'Income', amount: incomeCents },
    { kind: 'spending', label: spendingCents < 0 ? 'Net expense credits' : 'Spending', amount: spendingCents },
  ].map((item) => ({ ...item, width: supported ? 100 * Math.abs(item.amount) / largest : null }));
}
