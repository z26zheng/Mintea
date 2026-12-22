import type { BillPlanInput, VisibleBill } from '@mintea/core';

/** A detected stream can keep its oldest payment ID after a new charge or a correction. */
export function sameBillEstimate(reviewed: VisibleBill, current: VisibleBill | undefined) {
  return Boolean(current && !reviewed.plan && !current.plan && reviewed.id === current.id &&
    reviewed.name === current.name && reviewed.payeeKey === current.payeeKey &&
    reviewed.accountId === current.accountId && reviewed.accountName === current.accountName &&
    reviewed.currency === current.currency && reviewed.cadence === current.cadence &&
    reviewed.estimatedAmountCents === current.estimatedAmountCents && reviewed.nextDate === current.nextDate &&
    reviewed.monthAnchorDay === current.monthAnchorDay && reviewed.payments.length === current.payments.length &&
    reviewed.payments.every(({ id, date, amountCents }, index) => {
      const payment = current.payments[index];
      return payment?.id === id && payment.date === date && payment.amountCents === amountCents;
    }));
}

/** Users can edit a proposed schedule. Its account, currency and supporting payments stay linked. */
export function reviewedBillSource(input: BillPlanInput, estimate: VisibleBill) {
  return !estimate.plan && estimate.cadence !== 'once' && Boolean(estimate.accountId) &&
    input.account_id === estimate.accountId && input.currency === estimate.currency &&
    input.source_payment_id === estimate.id && input.evidence_ids.includes(estimate.id) &&
    input.evidence_ids.length === estimate.payments.length &&
    input.evidence_ids.every((id, index) => id === estimate.payments[index]?.id);
}
