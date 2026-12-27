import { addBillMonths, type BillEvent } from './recurring';
import { estimateDebtPayoff, isCashFlowDate, isPlanningAmount } from './planning';
import { forecastDaysBetween, shiftForecastDate, type ForecastEvent } from './cashForecast';
import type { AccountRow, TransactionRow } from '../types/database';

export type DebtForecastPlan = {
  id: string;
  debtAccountId: string;
  fundingAccountId: string;
  householdId: string;
  userId: string;
  currency: string;
  firstDate: string;
  balanceCents: number;
  aprBasisPoints: number;
  minimumCents: number;
  extraCents: number;
};

export type DebtForecastAccount = Pick<AccountRow, 'id' | 'household_id' | 'owner_user_id' | 'name' | 'is_hidden' |
  'merged_into_account_id' | 'deleted_at' | 'is_asset' | 'type' | 'currency' | 'current_balance_cents'>;
export type DebtForecastPayment = Pick<TransactionRow, 'id' | 'household_id' | 'account_id' | 'currency' | 'date' |
  'amount_cents' | 'transfer_pair_id' | 'deleted_at' | 'is_hidden' | 'is_pending' | 'parent_id' | 'has_splits'>;
type DebtForecastIssue = 'accounts' | 'balance' | 'debt-freshness' | 'first-date' | 'terms' | 'funding';
type WithheldReason = 'statement' | 'statement-needs-review' | 'posted-payment' | 'overlapping-bill' | 'payment-evidence' | 'due-over-model';

const currencyCode = (currency: string) => currency.trim().toUpperCase();

function isOwnedActiveAccount(account: DebtForecastAccount, userId: string, householdId: string) {
  return account.owner_user_id === userId && account.household_id === householdId &&
    !account.deleted_at && !account.is_hidden && !account.merged_into_account_id;
}

export function isDebtForecastAccount(account: DebtForecastAccount, userId: string, householdId: string) {
  return isOwnedActiveAccount(account, userId, householdId) && !account.is_asset &&
    (account.type === 'credit' || account.type === 'loan') && account.current_balance_cents < 0 &&
    isPlanningAmount(-account.current_balance_cents) && /^[A-Z]{3}$/.test(currencyCode(account.currency));
}

export function debtForecastFundingAccounts(accounts: readonly DebtForecastAccount[], debt: DebtForecastAccount, userId: string) {
  return accounts.filter((account) => isOwnedActiveAccount(account, userId, debt.household_id) && account.is_asset &&
    account.type === 'depository' && account.id !== debt.id && currencyCode(account.currency) === currencyCode(debt.currency));
}

/** Payment reconciliation can use another eligible account's observed debit. */
export function debtPaymentCashIds(accounts: readonly DebtForecastAccount[], scope: Pick<DebtForecastPlan, 'householdId' | 'currency'>) {
  return new Set(accounts.filter((account) => account.household_id === scope.householdId && account.is_asset &&
    account.type === 'depository' && currencyCode(account.currency) === scope.currency && !account.is_hidden &&
    !account.deleted_at && !account.merged_into_account_id).map(({ id }) => id));
}

export function debtInstallmentDate(firstDate: string, offset: number) {
  const monthEnds = shiftForecastDate(firstDate, 1).slice(0, 7) !== firstDate.slice(0, 7);
  return addBillMonths(firstDate, offset, monthEnds ? 31 : Number(firstDate.slice(8)));
}

export function describeDebtForecastPlan(plan: DebtForecastPlan, today: string) {
  if (!isCashFlowDate(today) || !isCashFlowDate(plan.firstDate) || plan.firstDate <= today || !isPlanningAmount(plan.minimumCents) ||
      !isPlanningAmount(plan.extraCents) || plan.extraCents <= 0) return null;
  const estimate = estimateDebtPayoff(plan.balanceCents, plan.aprBasisPoints, plan.minimumCents + plan.extraCents);
  if (estimate?.status !== 'paid' || !estimate.payments.length) return null;
  const payments = estimate.payments.map((row) => ({
    ...row, date: debtInstallmentDate(plan.firstDate, row.month - 1),
    extraCents: Math.max(0, row.paymentCents - plan.minimumCents),
  }));
  const payoff = payments.at(-1)!;
  if (!isCashFlowDate(payoff.date) || !payments.some(({ extraCents }) => extraCents > 0)) return null;
  return { payments, payoffDate: payoff.date, interestCents: estimate.interestCents };
}

export function debtBillNameKey(value: string) {
  return value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function aroundPayment(occurrence: string, date: string) {
  return Math.abs(forecastDaysBetween(date, occurrence)) <= 4;
}

export function knownDebtPayments(rows: readonly DebtForecastPayment[],
  plan: Pick<DebtForecastPlan, 'householdId' | 'currency' | 'debtAccountId'>,
  fundingIds: ReadonlySet<string>, today: string) {
  const available = rows.filter((row) => row.household_id === plan.householdId && currencyCode(row.currency) === plan.currency &&
    isCashFlowDate(row.date) && row.date <= today && !row.deleted_at && !row.is_hidden && !row.parent_id && !row.has_splits && row.transfer_pair_id);
  const byId = new Map(available.map((row) => [row.id, row]));
  return [...byId.values()].flatMap((row) => {
    if (!fundingIds.has(row.account_id) || row.amount_cents >= 0 || !Number.isSafeInteger(row.amount_cents)) return [];
    const other = byId.get(row.transfer_pair_id!);
    return other?.account_id === plan.debtAccountId && other.transfer_pair_id === row.id && other.amount_cents === -row.amount_cents
      ? [{ date: row.date, debtDate: other.date, ids: [row.id, other.id], cents: -row.amount_cents,
        pending: row.is_pending || other.is_pending }] : [];
  });
}

export function potentialDebtCredits(rows: readonly DebtForecastPayment[], debtIds: ReadonlySet<string>,
  scope: Pick<DebtForecastPlan, 'householdId' | 'currency'>, today: string,
) {
  return rows.filter((row) => debtIds.has(row.account_id) && row.household_id === scope.householdId &&
    currencyCode(row.currency) === scope.currency && row.amount_cents > 0 && !row.is_hidden && !row.deleted_at &&
    !row.has_splits && !row.parent_id && isCashFlowDate(row.date) && row.date <= today);
}

function excessAlreadyCovered(cents: bigint, minimum: number, extra: number) {
  const excess = cents - BigInt(minimum);
  return excess <= 0n ? 0 : excess >= BigInt(extra) ? extra : Number(excess);
}

export function forecastDebtExtras({
  plan, accounts, verifiedFundingIds, verifiedDebtIds, bills, includedBillEvents, transactions, today, end,
}: {
  plan: DebtForecastPlan;
  accounts: readonly DebtForecastAccount[];
  verifiedFundingIds: ReadonlySet<string>;
  verifiedDebtIds: ReadonlySet<string>;
  bills: readonly BillEvent[];
  includedBillEvents: readonly ForecastEvent[];
  transactions: readonly DebtForecastPayment[];
  today: string;
  end: string;
}): { issue: DebtForecastIssue } | {
  events: ForecastEvent[];
  withheld: { date: string; reason: WithheldReason }[];
  missingRegularPayments: { date: string; missingCents: number }[];
  statementOffsetCents: number;
  paymentOffsetCents: number;
} {
  const debt = accounts.find(({ id }) => id === plan.debtAccountId);
  if (!debt || !isDebtForecastAccount(debt, plan.userId, plan.householdId) || currencyCode(debt.currency) !== plan.currency ||
      !debtForecastFundingAccounts(accounts, debt, plan.userId).some(({ id }) => id === plan.fundingAccountId)) return { issue: 'accounts' };
  if (-debt.current_balance_cents !== plan.balanceCents) return { issue: 'balance' };
  if (!verifiedFundingIds.has(plan.fundingAccountId)) return { issue: 'funding' };
  if (plan.firstDate <= today) return { issue: 'first-date' };
  if (!verifiedDebtIds.has(debt.id)) return { issue: 'debt-freshness' };
  const model = describeDebtForecastPlan(plan, today);
  if (!model) return { issue: 'terms' };

  const installmentFor = (date: string) => model.payments.find((payment) => aroundPayment(date, payment.date)) ??
    model.payments.find((payment) => payment.date.slice(0, 7) === date.slice(0, 7));
  const credits = potentialDebtCredits(transactions, new Set([debt.id]), plan, today);
  const bookedByPayment = new Map<string, ReturnType<typeof knownDebtPayments>>();
  const uncertainPayments = new Set<string>();
  for (const booked of knownDebtPayments(transactions, plan, debtPaymentCashIds(accounts, plan), today)) {
    const installment = installmentFor(booked.date);
    const debtInstallment = installmentFor(booked.debtDate);
    if (booked.pending || installment?.date !== debtInstallment?.date) {
      if (installment) uncertainPayments.add(installment.date);
      if (debtInstallment) uncertainPayments.add(debtInstallment.date);
      continue;
    }
    if (!installment) continue;
    const matches = bookedByPayment.get(installment.date) ?? [];
    matches.push(booked);
    bookedByPayment.set(installment.date, matches);
  }
  const includedBills = new Map(includedBillEvents.map((event) => [event.id, event]));
  const statementsByPayment = new Map<string, BillEvent[]>();
  for (const statement of bills) {
    const { bill, date, status, paymentId } = statement;
    if (bill.plan?.card_account_id !== debt.id || currencyCode(bill.currency) !== plan.currency || status === 'skipped') continue;
    const effectiveDate = bill.payments.find(({ id }) => id === paymentId)?.date ?? date;
    const payment = installmentFor(effectiveDate);
    if (!payment) continue;
    const statements = statementsByPayment.get(payment.date) ?? [];
    statements.push(statement);
    statementsByPayment.set(payment.date, statements);
  }
  const events: ForecastEvent[] = [];
  const withheld: { date: string; reason: WithheldReason }[] = [];
  const missingRegularPayments: { date: string; missingCents: number }[] = [];
  let statementOffsetCents = 0;
  let paymentOffsetCents = 0;
  const debtName = debtBillNameKey(debt.name);
  const paymentName = debt.type === 'credit' ? /\b(?:credit )?card (?:extra )?payment\b/ : /\b(?:loan|mortgage|debt) (?:extra )?payment\b/;
  for (const payment of model.payments) {
    const { date, extraCents } = payment;
    if (date > end) break;
    const regularCents = payment.paymentCents - extraCents;
    const regular = { date, missingCents: regularCents };
    if (regularCents > 0) missingRegularPayments.push(regular);
    const withhold = (reason: WithheldReason) => { if (extraCents > 0) withheld.push({ date, reason }); };
    if (uncertainPayments.has(date)) {
      withhold('posted-payment');
      continue;
    }
    const month = date.slice(0, 7);
    const statements = statementsByPayment.get(date) ?? [];
    if (statements.some(({ hasPossibleMatch }) => hasPossibleMatch)) {
      withhold('statement-needs-review');
      continue;
    }
    const booked = bookedByPayment.get(date) ?? [];
    const paidAmounts = new Map(booked.flatMap(({ ids, cents }) => ids.map((id) => [id, cents] as const)));
    let settledCents = booked.reduce((sum, { cents }) => sum + BigInt(cents), 0n);
    let plannedCents = 0n;
    let unresolvedCents = 0n;
    let uncertainStatement = false;
    let conflictingPayment = false;
    const viewedStatements = new Set<string>();
    for (const statement of statements) {
      const { bill, status, amountCents, nominalDate, paymentId } = statement;
      const key = `bill:${bill.id}:${nominalDate}`;
      if (viewedStatements.has(key)) continue;
      viewedStatements.add(key);
      if (paymentId) {
        const paid = bill.payments.find(({ id }) => id === paymentId);
        if (paid && isCashFlowDate(paid.date) && paid.date <= today && Number.isSafeInteger(paid.amountCents) && paid.amountCents > 0) {
          const recordedAmount = paidAmounts.get(paymentId);
          if (recordedAmount !== undefined && recordedAmount !== paid.amountCents) {
            conflictingPayment = true;
            break;
          }
          if (recordedAmount === undefined) settledCents += BigInt(paid.amountCents);
          paidAmounts.set(paymentId, paid.amountCents);
          continue;
        }
      }
      if (status !== 'expected' || statement.date < today || !Number.isSafeInteger(amountCents) || amountCents <= 0) {
        uncertainStatement = true;
        continue;
      }
      const included = includedBills.get(key);
      if (included?.date === statement.date && included.amountCents === -amountCents && statement.date <= date) plannedCents += BigInt(amountCents);
      else unresolvedCents += BigInt(amountCents);
    }
    if (conflictingPayment ||
        credits.some((credit) => installmentFor(credit.date)?.date === date && (credit.is_pending || !paidAmounts.has(credit.id)))) {
      withhold('payment-evidence');
      continue;
    }
    if (uncertainStatement) {
      withhold('statement');
      continue;
    }
    if (regularCents > 0) {
      const scheduledRegular = bills.reduce((covered, event) => {
        const { bill, nominalDate, date: due, status, amountCents } = event;
        if (!debtName || bill.plan?.state !== 'tracked' || bill.plan.card_account_id ||
            bill.accountId !== plan.fundingAccountId || currencyCode(bill.currency) !== plan.currency ||
            status !== 'expected' || event.hasPossibleMatch || due < today || due > date ||
            installmentFor(due)?.date !== date ||
            ![debtName, `${debtName} payment`].includes(debtBillNameKey(bill.name))) return covered;
        const expected = includedBills.get(`bill:${bill.id}:${nominalDate}`);
        return expected?.date === due && expected.amountCents === -amountCents && Number.isSafeInteger(amountCents)
          ? Math.max(covered, amountCents) : covered;
      }, 0);
      // The schedule and ledger may describe the same payment. Use the
      // strongest verified amount rather than adding overlapping evidence.
      const covered = Math.max(Number(settledCents), Number(plannedCents), scheduledRegular);
      regular.missingCents = Math.max(0, regularCents - covered);
    }
    if (extraCents === 0) continue;
    if (settledCents > BigInt(payment.paymentCents) || plannedCents > BigInt(payment.paymentCents)) {
      // Later amortization was calculated from the reviewed installment.
      withheld.push({ date, reason: 'due-over-model' });
      break;
    }
    const paidExtra = excessAlreadyCovered(settledCents, plan.minimumCents, extraCents);
    const plannedExtra = excessAlreadyCovered(plannedCents, plan.minimumCents, extraCents);
    const coveredExtra = Math.max(paidExtra, plannedExtra);
    // A booked transfer can be a partial payment or the same payment as a
    // still-expected statement. Pause when the interpretation changes the extra.
    const couldChangeExtra = (overlap: bigint) => excessAlreadyCovered(overlap, plan.minimumCents, extraCents) > coveredExtra;
    if ((settledCents > 0n && plannedCents > 0n && couldChangeExtra(settledCents + plannedCents)) ||
        (unresolvedCents > 0n && couldChangeExtra(plannedCents + unresolvedCents))) {
      withheld.push({ date, reason: 'statement-needs-review' });
      continue;
    }
    const overlappingBill = bills.some(({ bill, date: due, nominalDate, status, amountCents }) => {
      if (bill.plan?.card_account_id || status === 'skipped' || currencyCode(bill.currency) !== plan.currency ||
          (bill.accountId && bill.accountId !== plan.fundingAccountId) ||
          (status === 'expected' && !includedBills.has(`bill:${bill.id}:${nominalDate}`))) return false;
      const billName = debtBillNameKey(bill.name);
      if (debtName && (billName === debtName || ` ${billName} `.includes(` ${debtName} `)) &&
          (due.startsWith(month) || aroundPayment(due, date))) {
        // A regular minimum still belongs to the unchanged forecast.
        return status !== 'expected' || amountCents > plan.minimumCents;
      }
      return Boolean(bill.plan && paymentName.test(billName) && aroundPayment(due, date) &&
        (amountCents === extraCents || amountCents === payment.paymentCents));
    });
    if (overlappingBill) {
      withheld.push({ date, reason: 'overlapping-bill' });
      continue;
    }
    const added = extraCents - coveredExtra;
    paymentOffsetCents += paidExtra;
    statementOffsetCents += coveredExtra - paidExtra;
    if (!added) {
      withheld.push({ date, reason: paidExtra === extraCents ? 'posted-payment' : 'statement' });
      continue;
    }
    events.push({ id: `debt-extra:${plan.id}:${date}`, date, name: debt.name, amountCents: -added, kind: 'debt-extra' });
  }
  return { events, withheld, missingRegularPayments: missingRegularPayments.filter(({ missingCents }) => missingCents > 0),
    statementOffsetCents, paymentOffsetCents };
}
