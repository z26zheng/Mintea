import type { CardStatementInput } from '../db/recurring';
import { formatFullDate, isValidIsoDate } from './dates';
import { parseManualAccountAmount } from './manualAccounts';
import { formatMoney } from './money';
import { addBillMonths } from './recurring';

type StatementDraft = Pick<CardStatementInput, 'cardId' | 'currency' | 'statementDate' | 'dueDate'> & {
  amount: string;
  minimum: string;
  planned: string;
  fundingId: string;
};

export type StatementIssue = {
  field: 'statementDate' | 'dueDate' | 'amount' | 'minimum' | 'planned' | 'fundingId';
  message: string;
};

/** Validate in reading order so the editor can point to the first field to correct. */
export function reviewCardStatement(draft: StatementDraft, today: string, funding: readonly { id: string }[]):
  { issue: StatementIssue } | { input: CardStatementInput } {
  const { cardId, currency, statementDate, dueDate, fundingId } = draft;
  const lastDueDate = addBillMonths(today, 12);
  if (!isValidIsoDate(statementDate) || statementDate < '1900-01-01' || statementDate > today) {
    return { issue: { field: 'statementDate', message: 'Enter a statement date from January 1, 1900 through today.' } };
  }
  if (!isValidIsoDate(dueDate) || dueDate < statementDate || dueDate > lastDueDate) {
    return { issue: { field: 'dueDate', message: `Enter a due date from ${formatFullDate(statementDate)} through ${formatFullDate(lastDueDate)}.` } };
  }

  const statementCents = parseManualAccountAmount(draft.amount);
  const minimumCents = parseManualAccountAmount(draft.minimum);
  const plannedCents = draft.planned.trim() ? parseManualAccountAmount(draft.planned) : null;
  const money = (cents: number) => formatMoney(cents, { currency });
  const maximum = 1_000_000_000_000;
  if (statementCents === null || statementCents <= 0 || statementCents > maximum) {
    return { issue: { field: 'amount', message: statementCents !== null && statementCents > maximum
      ? `Enter a balance up to ${money(maximum)}.` : 'Enter a positive statement balance with up to two decimal places.' } };
  }
  if (minimumCents === null || minimumCents < 0 || minimumCents > statementCents) {
    return { issue: { field: 'minimum', message: `Enter the minimum due from ${money(0)} through ${money(statementCents)}.` } };
  }
  const lower = Math.max(1, minimumCents);
  if (draft.planned.trim() && (plannedCents === null || plannedCents < lower || plannedCents > statementCents)) {
    const range = lower === statementCents ? money(lower) : `${money(lower)} to ${money(statementCents)}`;
    return { issue: { field: 'planned', message: `Enter ${range} or leave blank for the full balance.` } };
  }
  if (!funding.some(({ id }) => id === fundingId)) {
    return { issue: { field: 'fundingId', message: 'Choose a payment account.' } };
  }
  return { input: { cardId, paymentAccountId: fundingId, currency, statementDate, dueDate, statementCents, minimumCents, plannedCents } };
}
