import type {
  AccountRow, BillEvent, BillOccurrenceRow, BillPlanRow, CardStatementPayment, LedgerBillPayment, RecurringBill, ReviewedBillPaymentMatch,
} from '@mintea/core';
import { checkExportActive } from './exportCancellation';

type BillScope = { userId: string; householdId: string };
type Access = BillScope & { timezone: string; today: string; accounts: AccountRow[] };
type Tracking = { plans: BillPlanRow[]; overrides: BillOccurrenceRow[]; statementPayments?: CardStatementPayment[];
  reviewedPaymentMatches?: ReviewedBillPaymentMatch[] | undefined };
type History = { bills: RecurringBill[]; payments: LedgerBillPayment[]; paymentRevisions?: ReadonlyMap<string, string> };
type CalendarInputs = {
  scope: BillScope;
  readAccess: () => Promise<Access>;
  readTracking: () => Promise<Tracking>;
  readHistory: (today: string, accounts: AccountRow[]) => Promise<History>;
  reminders: (today: string, accounts: AccountRow[], tracking: Tracking, history: History) => BillEvent[];
  signal: AbortSignal;
};

const changed = 'Bill schedules, payment matches, or account access changed. Try preparing the calendar again.';

function accessSnapshot(access: Access, expected: BillScope) {
  if (access.userId !== expected.userId || access.householdId !== expected.householdId
      || access.accounts.some((account) => account.household_id !== expected.householdId)) {
    throw new Error('Your account or household changed. Reopen Bills and try again.');
  }
  const accounts = access.accounts.map((account) => [
    account.id, account.owner_user_id, account.visibility,
    account.is_hidden, account.deleted_at, account.merged_into_account_id, account.type, account.is_asset, account.currency,
  ] as const).sort(([first], [second]) => first.localeCompare(second));
  return JSON.stringify([access.userId, access.householdId, access.timezone, access.today, accounts]);
}

function trackingSnapshot({ plans, overrides, statementPayments = [], reviewedPaymentMatches }: Tracking) {
  return JSON.stringify([
    plans.map(({ id, updated_at }) => [id, updated_at]).sort(),
    overrides.map(({ bill_id, nominal_date, updated_at }) => [bill_id, nominal_date, updated_at]).sort(),
    statementPayments.map(({ bill_id, payment_id, payment_date }) => [bill_id, payment_id, payment_date]).sort(),
    reviewedPaymentMatches?.map(({ bill_id, nominal_date, payment_id, payment_revision }) => [bill_id, nominal_date, payment_id, payment_revision]).sort(),
  ]);
}

function reminderSnapshot(events: BillEvent[]) {
  return JSON.stringify(events.map(({ bill, nominalDate, date }) => [bill.id, bill.name, nominalDate, date]).sort());
}

export async function verifyBillCalendar(inputs: CalendarInputs) {
  const { scope, readAccess, readTracking, readHistory, reminders, signal } = inputs;
  checkExportActive(signal);
  const before = await readAccess();
  const access = accessSnapshot(before, scope);
  const visible = before.accounts.filter((account) => !account.is_hidden && !account.deleted_at && !account.merged_into_account_id);
  const visibleIds = new Set(visible.map(({ id }) => id));

  async function readReminders() {
    checkExportActive(signal);
    const tracking = await readTracking();
    if (tracking.plans.some((plan) => plan.user_id !== scope.userId || plan.household_id !== scope.householdId)) {
      throw new Error(changed);
    }
    const plans = tracking.plans.filter(({ account_id, card_account_id }) =>
      (!account_id || visibleIds.has(account_id)) && (!card_account_id || visibleIds.has(card_account_id)));
    const linkedIds = new Set(plans.filter(({ state, card_account_id }) => state === 'tracked' && !card_account_id).map(({ account_id }) => account_id));
    const linked = visible.filter(({ id }) => linkedIds.has(id));
    const history = linked.length ? await readHistory(before.today, linked) : { bills: [], payments: [] };
    const excluded = tracking.plans.filter(({ state, account_id, card_account_id }) => state === 'tracked' &&
      ((account_id && !visibleIds.has(account_id)) || (card_account_id && !visibleIds.has(card_account_id)))).length;
    return {
      events: reminders(before.today, visible, { ...tracking, plans }, history),
      tracking: trackingSnapshot(tracking),
      excluded,
    };
  }

  const first = await readReminders();
  const latest = await readReminders();
  // Catch an edit that committed while the last payment check was in flight.
  const [after, tracking] = await Promise.all([readAccess(), readTracking()]);
  checkExportActive(signal);
  if (access !== accessSnapshot(after, scope) || first.tracking !== latest.tracking
      || latest.tracking !== trackingSnapshot(tracking)
      || reminderSnapshot(first.events) !== reminderSnapshot(latest.events)) throw new Error(changed);

  return { today: after.today, events: latest.events, excluded: latest.excluded };
}
