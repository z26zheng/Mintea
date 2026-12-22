import { forecastDaysBetween, type ForecastEvent } from './cashForecast';
import {
  debtBillNameKey, debtForecastFundingAccounts, debtInstallmentDate, debtPaymentCashIds, isDebtForecastAccount,
  knownDebtPayments, potentialDebtCredits,
  type DebtForecastAccount, type DebtForecastPayment, type DebtForecastPlan,
} from './debtForecast';
import { compareDebtPayoffs, isCashFlowDate, PLAN_CURRENCY, type DebtPayoffStrategy, type PortfolioDebt } from './planning';
import type { BillPlanRow } from '../types/database';
import type { BillEvent } from './recurring';

type ReviewedBill = { id: string; revision: string };
export type PortfolioForecastDebt = PortfolioDebt & { regularBill?: ReviewedBill };

export type PortfolioDebtForecastPlan = Pick<DebtForecastPlan, 'id' | 'fundingAccountId' | 'householdId' | 'userId' | 'firstDate'> & {
  currency: typeof PLAN_CURRENCY;
  strategy: DebtPayoffStrategy;
  monthlyPaymentCents: number;
  debts: PortfolioForecastDebt[];
};

export type CashDebtForecastPlan = DebtForecastPlan | PortfolioDebtForecastPlan;

export function isPortfolioDebtForecast(plan: CashDebtForecastPlan): plan is PortfolioDebtForecastPlan {
  return 'debts' in plan;
}

export function matchPortfolioRegularBill(account: DebtForecastAccount, bills: readonly BillPlanRow[], fundingId: string) {
  const eligible = bills.filter((bill) => bill.household_id === account.household_id && bill.user_id === account.owner_user_id &&
    bill.state === 'tracked' && bill.account_id === fundingId && bill.currency.trim().toUpperCase() === PLAN_CURRENCY);
  const statements = eligible.filter((bill) => bill.card_account_id === account.id);
  if (statements.length) return { kind: 'statement', revisions: statements.map((bill) => [bill.id, bill.updated_at]).sort() } as const;
  const name = debtBillNameKey(account.name);
  const matches = eligible.filter((bill) => !bill.card_account_id && name && debtBillNameKey(bill.name) === name);
  return matches.length === 1 && matches[0]
    ? { kind: 'bill', name: matches[0].name, regularBill: { id: matches[0].id, revision: matches[0].updated_at } } as const
    : { kind: matches.length ? 'ambiguous' : 'none' } as const;
}

export function describePortfolioDebtForecast(plan: PortfolioDebtForecastPlan, today: string) {
  if (plan.currency !== PLAN_CURRENCY || plan.debts.length < 2 || !isCashFlowDate(today) || !isCashFlowDate(plan.firstDate) ||
      plan.firstDate <= today || forecastDaysBetween(today, plan.firstDate) > 89 ||
      (plan.strategy !== 'avalanche' && plan.strategy !== 'snowball')) return null;
  const regularIds = plan.debts.flatMap(({ regularBill }) => regularBill ? [regularBill.id] : []);
  if (new Set(regularIds).size !== regularIds.length) return null;
  const estimate = compareDebtPayoffs(plan.debts, plan.monthlyPaymentCents)?.[plan.strategy];
  if (estimate?.status !== 'paid' || !estimate.payments.length) return null;
  const installments = estimate.payments.map((payment) => {
    const byId = new Map(payment.debts.map((debt) => [debt.id, debt.paymentCents]));
    const debts = plan.debts.map((debt) => {
      const paymentCents = byId.get(debt.id) ?? 0;
      const regularCents = Math.min(paymentCents, debt.minimumCents);
      return { id: debt.id, paymentCents, regularCents, extraCents: paymentCents - regularCents };
    });
    return { date: debtInstallmentDate(plan.firstDate, payment.month - 1), debts,
      extraCents: debts.reduce((total, debt) => total + debt.extraCents, 0) };
  });
  const payoffDate = installments.at(-1)!.date;
  if (!isCashFlowDate(payoffDate) || !installments.some(({ date, extraCents }) => forecastDaysBetween(today, date) <= 89 && extraCents > 0)) return null;
  return { installments, payoffDate, interestCents: estimate.interestCents };
}

type PortfolioPause = 'regular-due' | 'payment-evidence' | 'due-over-model';
type DebtForecastIssue = 'accounts' | 'balance' | 'debt-freshness' | 'first-date' | 'terms' | 'funding';

function addEvidence(amount: number) {
  return Number.isSafeInteger(amount) && amount > 0 ? BigInt(amount) : null;
}

/** Reconcile a portfolio as a unit. An unresolved installment also invalidates later redirections. */
export function forecastPortfolioDebtExtras({
  plan, accounts, verifiedFundingIds, verifiedDebtIds, bills, includedBillEvents, transactions, today, end,
}: {
  plan: PortfolioDebtForecastPlan;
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
  withheld: { date: string; reason: PortfolioPause; debtName: string }[];
  statementOffsetCents: number;
  paymentOffsetCents: number;
} {
  if (plan.firstDate <= today) return { issue: 'first-date' };
  const model = describePortfolioDebtForecast(plan, today);
  if (!model) return { issue: 'terms' };
  const byId = new Map(accounts.map((account) => [account.id, account]));
  const linked = new Map<string, DebtForecastAccount>();
  for (const debt of plan.debts) {
    const account = byId.get(debt.id);
    if (!account || !isDebtForecastAccount(account, plan.userId, plan.householdId) || account.currency.trim().toUpperCase() !== plan.currency) return { issue: 'accounts' };
    if (-account.current_balance_cents !== debt.balanceCents) return { issue: 'balance' };
    if (!verifiedDebtIds.has(account.id)) return { issue: 'debt-freshness' };
    linked.set(debt.id, account);
  }
  const funding = debtForecastFundingAccounts(accounts, linked.values().next().value!, plan.userId);
  if (!funding.some(({ id }) => id === plan.fundingAccountId) || !verifiedFundingIds.has(plan.fundingAccountId)) return { issue: 'funding' };

  const cashIds = debtPaymentCashIds(accounts, plan);
  const debtById = new Map(plan.debts.map((debt) => [debt.id, debt]));
  const included = new Map(includedBillEvents.map((event) => [event.id, event]));
  const inWindow = model.installments.filter(({ date }) => date <= end);
  // Keep the following installment available when classifying moved dates near the end of the range.
  const matchable = model.installments.slice(0, inWindow.length + 1);
  const dateByMonth = new Map(matchable.map(({ date }) => [date.slice(0, 7), date]));
  const installmentFor = (date: string) => matchable.find((row) => Math.abs(forecastDaysBetween(date, row.date)) <= 4)?.date ??
    dateByMonth.get(date.slice(0, 7));
  const billDate = (event: BillEvent) => installmentFor(event.bill.payments.find(({ id }) => id === event.paymentId)?.date ?? event.date);
  const bookedByDebt = new Map(plan.debts.map(({ id }) => [id,
    knownDebtPayments(transactions, { ...plan, debtAccountId: id }, cashIds, today)]));
  const credits = potentialDebtCredits(transactions, new Set(linked.keys()), plan, today);
  const activeBills = bills.filter(({ bill, status }) => status !== 'skipped' && bill.currency.trim().toUpperCase() === plan.currency &&
    (!bill.plan || (bill.plan.user_id === plan.userId && bill.plan.household_id === plan.householdId)));
  const reviewedBills = new Set(plan.debts.flatMap(({ regularBill }) => regularBill ? [regularBill.id] : []));
  const events: ForecastEvent[] = [];
  const withheld: { date: string; reason: PortfolioPause; debtName: string }[] = [];
  let statementOffsetCents = 0;
  let paymentOffsetCents = 0;

  for (const { date, debts } of inWindow) {
    const monthBills = activeBills.filter((event) => billDate(event) === date || installmentFor(event.nominalDate) === date);
    const monthEvents: ForecastEvent[] = [];
    const claimedEvidence = new Set<string>();
    const settledOwners = new Map<string, string>();
    let monthStatementOffset = 0;
    let monthPaymentOffset = 0;
    let pause: { reason: PortfolioPause; debtName: string } | null = null;
    for (const { id, paymentCents, regularCents } of debts) {
      const debtName = linked.get(id)!.name;
      const regularBill = debtById.get(id)?.regularBill;
      const booked = (bookedByDebt.get(id) ?? []).filter((payment) =>
        installmentFor(payment.date) === date || installmentFor(payment.debtDate) === date);
      const pairedAmounts = new Map(booked.flatMap(({ ids, cents }) => ids.map((receipt) => [receipt, cents] as const)));
      const settledIds = new Set(pairedAmounts.keys());
      let settled = booked.reduce((sum, item) => sum + BigInt(item.cents), 0n);
      let scheduled = 0n;
      if (booked.some((payment) => payment.pending || installmentFor(payment.date) !== installmentFor(payment.debtDate)) ||
          [...settledIds].some((receipt) => settledOwners.has(receipt))) {
        pause = { reason: 'payment-evidence', debtName }; break;
      }
      for (const receipt of settledIds) settledOwners.set(receipt, id);

      for (const event of monthBills) {
        const { bill, nominalDate, status, paymentId, amountCents } = event;
        const linkedStatement = bill.plan?.card_account_id === id;
        const matchedBill = regularBill && bill.id === regularBill.id;
        if (!linkedStatement && !matchedBill) {
          if (reviewedBills.has(bill.id)) continue;
          const name = debtBillNameKey(debtName);
          const candidate = debtBillNameKey(bill.name);
          const paymentLabel = /\b(?:card|mortgage|debt|loan) (?:extra )?payment\b/.test(candidate);
          const couldOverlap = !bill.plan?.card_account_id && bill.accountId === plan.fundingAccountId &&
            (name && ` ${candidate} `.includes(` ${name} `) || paymentLabel && Math.abs(forecastDaysBetween(event.date, date)) <= 4 &&
              [regularCents, paymentCents, paymentCents - regularCents].includes(amountCents));
          if (couldOverlap) { pause = { reason: 'payment-evidence', debtName }; break; }
          continue;
        }
        if (billDate(event) !== date || bill.accountId !== plan.fundingAccountId ||
            (matchedBill && bill.plan?.updated_at !== regularBill.revision)) {
          pause = { reason: 'regular-due', debtName }; break;
        }
        if (event.hasPossibleMatch) { pause = { reason: 'payment-evidence', debtName }; break; }
        const eventId = `bill:${bill.id}:${nominalDate}`;
        const projected = included.get(eventId);
        const observed = paymentId ? bill.payments.find(({ id }) => id === paymentId) : undefined;
        const claim = observed ? `paid:${observed.id}` : eventId;
        if (claimedEvidence.has(claim)) { pause = { reason: 'payment-evidence', debtName }; break; }
        claimedEvidence.add(claim);
        if (observed && isCashFlowDate(observed.date) && observed.date <= today) {
          const cents = addEvidence(observed.amountCents);
          const owner = settledOwners.get(observed.id);
          const pairedAmount = pairedAmounts.get(observed.id);
          if (cents === null || (owner && owner !== id) || (pairedAmount !== undefined && pairedAmount !== observed.amountCents)) {
            pause = { reason: 'payment-evidence', debtName }; break;
          }
          if (!settledIds.has(observed.id)) settled += cents;
          settledIds.add(observed.id);
          settledOwners.set(observed.id, id);
        } else if (status === 'expected' && event.date >= today && event.date <= date &&
            projected?.date === event.date && projected.amountCents === -amountCents) {
          const cents = addEvidence(amountCents);
          if (cents === null) { pause = { reason: 'payment-evidence', debtName }; break; }
          scheduled += cents;
        } else { pause = { reason: 'regular-due', debtName }; break; }
      }
      if (pause) break;
      if (credits.some((row) => row.account_id === id && installmentFor(row.date) === date && (row.is_pending || !settledIds.has(row.id))) ||
          (settled > 0n && scheduled > 0n)) {
        pause = { reason: 'payment-evidence', debtName }; break;
      }
      const covered = settled + scheduled;
      if (covered < BigInt(regularCents)) { pause = { reason: 'regular-due', debtName }; break; }
      if (covered > BigInt(paymentCents)) { pause = { reason: 'due-over-model', debtName }; break; }
      const extra = paymentCents - Number(covered);
      const offset = Number(covered) - regularCents;
      if (settled > 0n) monthPaymentOffset += offset;
      else monthStatementOffset += offset;
      if (extra > 0) monthEvents.push({ id: `portfolio-extra:${plan.id}:${id}:${date}`, date, name: debtName, amountCents: -extra, kind: 'debt-extra' });
    }
    if (pause) { withheld.push({ date, ...pause }); break; }
    events.push(...monthEvents);
    statementOffsetCents += monthStatementOffset;
    paymentOffsetCents += monthPaymentOffset;
  }
  return { events, withheld, statementOffsetCents, paymentOffsetCents };
}
