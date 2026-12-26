import type { MinteaClient } from './client';
import type { BillPlanRow, SubscriptionRatePayment } from '../types/database';

type RequestSignal = Parameters<ReturnType<MinteaClient['rpc']>['abortSignal']>[0];

export type SubscriptionRateChange =
  | { action: 'create'; id: string; plan: Pick<BillPlanRow, 'id' | 'updated_at' | 'currency'>;
      confirmedCents: number; firstChargeOn: string; comparable: boolean }
  | { action: 'confirm'; id: string; revision: number; payment: SubscriptionRatePayment }
  | { action: 'remove'; id: string; revision: number };

export async function readSubscriptionRateReviews(client: MinteaClient, householdId: string, signal: RequestSignal) {
  const { data, error } = await client.rpc('read_subscription_rate_reviews', { p_household_id: householdId }).abortSignal(signal);
  if (error) throw error;
  return data;
}

export async function listSubscriptionRateReviewPayments(client: MinteaClient, householdId: string,
  review: { id: string; revision: number }, signal: RequestSignal) {
  const { data, error } = await client.rpc('list_subscription_rate_review_payments', {
    p_household_id: householdId, p_review_id: review.id, p_revision: review.revision,
  }).abortSignal(signal);
  if (error) throw error;
  return data;
}

export async function changeSubscriptionRateReview(client: MinteaClient, householdId: string,
  change: SubscriptionRateChange, signal: RequestSignal) {
  const scope = { p_household_id: householdId, p_review_id: change.id };
  const request = change.action === 'create' ? client.rpc('create_subscription_rate_review', {
    ...scope, p_bill_id: change.plan.id, p_plan_revision: change.plan.updated_at, p_currency: change.plan.currency,
    p_confirmed_cents: change.confirmedCents, p_first_charge_on: change.firstChargeOn, p_comparable: change.comparable,
  }) : change.action === 'confirm' ? client.rpc('confirm_subscription_rate_review_payment', {
    ...scope, p_revision: change.revision, p_payment_id: change.payment.payment_id, p_payment_revision: change.payment.payment_revision,
  }) : client.rpc('remove_subscription_rate_review', { ...scope, p_revision: change.revision });
  const { error } = await request.abortSignal(signal);
  if (error) throw error;
}

export async function finishSubscriptionRateReviewCreate(client: MinteaClient, householdId: string, id: string, signal: RequestSignal) {
  const { error } = await client.rpc('finish_subscription_rate_review_create', {
    p_household_id: householdId, p_review_id: id,
  }).abortSignal(signal);
  if (error) throw error;
}
