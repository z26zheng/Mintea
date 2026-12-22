-- Subscription details extend the same member-private, MFA-gated schedule
-- used by Bills and Cash Forecast. No transaction rows are changed.
alter table public.recurring_bill_plans
  add column classification text not null default 'bill'
    check (classification in ('bill', 'subscription')),
  add column review_renewal boolean not null default false,
  add column reviewed_renewal_date date
    check (reviewed_renewal_date between '1900-01-01' and '9999-12-31'),
  add column cancellation_effective_date date
    check (cancellation_effective_date between '1900-01-01' and '9999-12-31'),
  add column cancellation_payee_key text
    check (length(cancellation_payee_key) between 1 and 2048),
  add constraint recurring_bill_subscription_is_recurring
    check (classification <> 'subscription' or cadence <> 'once'),
  add constraint recurring_bill_subscription_review_scope
    check (classification = 'subscription' or
      (not review_renewal and reviewed_renewal_date is null and cancellation_effective_date is null)),
  add constraint recurring_bill_subscription_review_enabled
    check (review_renewal or reviewed_renewal_date is null),
  add constraint recurring_bill_subscription_cancellation_scope
    check (cancellation_effective_date is null or state = 'tracked'),
  add constraint recurring_bill_cancellation_key_scope
    check (cancellation_payee_key is null or cancellation_effective_date is not null);
