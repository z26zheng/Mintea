import type { SubscriptionRateReview } from '@mintea/core';

export function observedSubscriptionRateSavings(review: SubscriptionRateReview, currentPlanRevision: string | undefined) {
  if (!review.current || review.plan_revision !== currentPlanRevision || !review.comparable || review.evidence_needs_review ||
      !review.payment_id || !review.payment_date || review.payment_cents !== review.confirmed_cents ||
      !Number.isSafeInteger(review.baseline_cents) || !Number.isSafeInteger(review.confirmed_cents) ||
      review.confirmed_cents <= 0 || review.baseline_cents <= review.confirmed_cents) return null;
  return review.baseline_cents - review.confirmed_cents;
}
