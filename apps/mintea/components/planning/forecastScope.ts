type CashAccount = { id: string; currency: string };
type CashObservation = Pick<CashAccount, 'id'> & {
  date: string | null;
  snapshotRecording?: { date: string; timestamp: number } | null;
};
type LedgerMovement = {
  account_id: string;
  date: string;
  amount_cents: number;
  is_pending: boolean;
  parent_id: string | null;
  deleted_at: string | null;
  created_at?: string | null;
};

export type AccountCashDrafts = Record<string, { currency: string; value: string }>;
type ForecastCashDrafts = {
  calendar: string;
  pooled: Record<string, { accountKey: string; value: string }>;
  accounts: AccountCashDrafts;
  expired: boolean;
};

/** Entered opening cash represents one reporting day, in one reporting zone. */
export function forecastCashDrafts(calendar: string, previous?: ForecastCashDrafts): ForecastCashDrafts {
  if (previous?.calendar === calendar) return previous;
  const expired = previous ? previous.expired || Object.values(previous.pooled).some(({ value }) => value.trim())
    || Object.values(previous.accounts).some(({ value }) => value.trim()) : false;
  return { calendar, pooled: {}, accounts: {}, expired };
}

export function forecastCashAccountKey(accounts: readonly Pick<CashAccount, 'id'>[]) {
  return JSON.stringify(accounts.map(({ id }) => id).sort());
}

export function readPooledCashDraft(drafts: ForecastCashDrafts['pooled'], currency: string, accountKey: string) {
  const draft = drafts[currency];
  return draft?.accountKey === accountKey ? draft.value : '';
}

export function pooledForecastCurrencies(preferred: string, accounts: readonly CashAccount[], extraCurrencies: readonly string[], chosen?: string) {
  const accountCurrencies = [...new Set(accounts.map(({ currency }) => currency))].sort();
  const selection = chosen ?? (accountCurrencies.includes(preferred) ? preferred : accountCurrencies[0] ?? preferred);
  return { selection, options: [...new Set([preferred, selection, ...accountCurrencies, ...extraCurrencies])].sort() };
}

export function forecastScope<T extends CashAccount>(accounts: readonly T[], accountId: string | null, pooledCurrency: string) {
  const account = accounts.find(({ id }) => id === accountId);
  const currency = account?.currency ?? pooledCurrency;
  const currencyAccounts = accounts.filter((item) => item.currency === currency);
  return {
    account,
    currency,
    currencyAccounts,
    scopedAccounts: accountId === null ? currencyAccounts : account ? [account] : [],
  };
}

export function readAccountCashDraft(drafts: AccountCashDrafts, account?: CashAccount) {
  if (!account) return '';
  const draft = drafts[account.id];
  return draft?.currency === account.currency ? draft.value : '';
}

export function retainAccountCashDrafts(drafts: AccountCashDrafts, accounts: readonly CashAccount[]) {
  const currencies = new Map(accounts.map(({ id, currency }) => [id, currency]));
  const retained = Object.entries(drafts).filter(([id, draft]) => currencies.get(id) === draft.currency);
  return retained.length === Object.keys(drafts).length ? drafts : Object.fromEntries(retained);
}

export function retainForecastCashDrafts(drafts: ForecastCashDrafts, accounts: readonly CashAccount[]): ForecastCashDrafts {
  const pooled = Object.fromEntries(Object.entries(drafts.pooled).filter(([currency, { accountKey }]) =>
    accountKey === forecastCashAccountKey(accounts.filter((account) => account.currency === currency))));
  const individual = retainAccountCashDrafts(drafts.accounts, accounts);
  const droppedPool = Object.keys(pooled).length !== Object.keys(drafts.pooled).length;
  if (!droppedPool && individual === drafts.accounts) return drafts;
  const expired = drafts.expired || Object.entries(drafts.pooled).some(([currency, draft]) =>
    Boolean(draft.value.trim()) && !pooled[currency]) ||
    Object.entries(drafts.accounts).some(([id, draft]) => Boolean(draft.value.trim()) && !individual[id]);
  return { ...drafts, pooled: droppedPool ? pooled : drafts.pooled, accounts: individual, expired };
}

type CashBalanceReview = 'later-date' | 'same-day-uncertain' | null;

/** Entry times indicate when Mintea received a movement. They do not prove
 * when it posted at the bank or whether a balance already reflects it. */
export function reviewCashBalance(
  accounts: readonly CashObservation[], scopedEntries: readonly LedgerMovement[], today: string,
): CashBalanceReview {
  const observations = new Map(accounts.map((account) => [account.id, account]));
  let sameDay = false;
  for (const entry of scopedEntries) {
    const observed = observations.get(entry.account_id);
    if (!observed?.date || entry.date < observed.date || entry.date > today ||
        entry.is_pending || entry.parent_id || entry.deleted_at || entry.amount_cents === 0) continue;
    if (entry.date > observed.date) return 'later-date';

    const recording = observed.snapshotRecording;
    if (recording?.date === observed.date) {
      const enteredAt = Date.parse(entry.created_at ?? '');
      if (!Number.isFinite(enteredAt) || enteredAt > recording.timestamp) sameDay = true;
    } else if ((!recording || recording.date < observed.date) && observed.date === today) {
      sameDay = true;
    }
    // A historical balance recorded after its date represents that day.
    // A later import of activity from that day does not establish a mismatch.
  }
  return sameDay ? 'same-day-uncertain' : null;
}

export function cashBalanceReviewMessage(review: CashBalanceReview): string | null {
  if (review === 'later-date') return 'Posted activity is dated after the latest balance. Update the balance or enter your current cash.';
  if (review === 'same-day-uncertain') {
    return 'Check whether the balance includes posted activity from that day. Enter your current cash, even if the amount matches the recorded balance.';
  }
  return null;
}

export function forecastOverdueBills<T extends { bill: { accountId: string; currency: string } }>(overdue: readonly T[], {
  accountId, availableCashIds, currency,
}: { accountId: string | null; availableCashIds: ReadonlySet<string>; currency: string }) {
  // An unassigned payment could still come from the selected cash account.
  return overdue.filter(({ bill }) => bill.currency.trim().toUpperCase() === currency &&
    (!bill.accountId || (accountId ? bill.accountId === accountId : availableCashIds.has(bill.accountId))));
}

/** The same omissions that limit the forecast must also prevent comparisons
 * that imply every payment, balance and deposit has been accounted for. */
export function forecastLimitations(input: {
  unavailable: boolean;
  balanceReview: CashBalanceReview;
  unverifiedAccounts: number;
  unassignedBills: number;
  excludedBills: number;
  overdue: number;
  possiblePayments: boolean;
  partialStatementPayments?: boolean;
  possibleOverlaps: boolean;
  lateEstimates: boolean;
  missingSpending: boolean;
  missingRegularDebtPayment?: boolean;
  incompleteDebt: boolean;
}) {
  const reasons: string[] = [];
  if (input.unavailable) reasons.push('Some account, bill or transaction data is missing. Refresh the forecast to check again.');
  const balanceMessage = cashBalanceReviewMessage(input.balanceReview);
  if (balanceMessage) reasons.push(balanceMessage);
  if (input.unverifiedAccounts) reasons.push(input.unverifiedAccounts === 1
    ? 'One cash account needs a recent balance to estimate its activity.'
    : `${input.unverifiedAccounts} cash accounts need recent balances to estimate their activity.`);
  if (input.unassignedBills) reasons.push(input.unassignedBills === 1
    ? 'One bill has no payment account. Choose one in Bills to include it here.'
    : `${input.unassignedBills} bills have no payment account. Choose their accounts in Bills to include them here.`);
  if (input.excludedBills) reasons.push(input.excludedBills === 1
    ? 'One tracked bill falls outside the available cash balances. Check its payment account in Bills.'
    : `${input.excludedBills} tracked bills fall outside the available cash balances. Check their payment accounts in Bills.`);
  if (input.overdue) reasons.push(input.overdue === 1
    ? 'One overdue payment is excluded. Review it in Bills.'
    : `${input.overdue} overdue payments are excluded. Review them in Bills.`);
  if (input.possiblePayments) reasons.push('A bill may already be paid. Check the matching entries in Bills.');
  if (input.partialStatementPayments) reasons.push('A posted transfer may cover part of a card payment. The forecast keeps the full planned amount until you review the statement in Bills.');
  if (input.possibleOverlaps) reasons.push('Some estimated payments may overlap. Check for duplicates in Bills.');
  if (input.lateEstimates) reasons.push('A past estimated bill has no confirmed posted match. Review overdue estimates in Bills.');
  if (input.missingRegularDebtPayment) reasons.push('A regular debt payment is missing or only partly verified. Review the payment in Bills.');
  if (input.incompleteDebt) reasons.push('Some extra debt payments could not be included. Review your debt plan.');
  if (input.missingSpending) reasons.push('There’s too little history to estimate everyday spending. Turn it off in Forecast inputs to check scheduled payments alone.');
  return reasons;
}
