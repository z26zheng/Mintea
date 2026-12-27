-- Keep classified provider transfers out of subscription payee evidence.
create or replace function public.subscription_rate_payment_is_eligible(
  review public.subscription_rate_reviews, plan public.recurring_bill_plans, payment public.transactions, reporting_day date
)
returns boolean language sql stable set search_path = '' as $$
  select payment.account_id = review.account_id and payment.household_id = review.household_id
    and payment.date between review.first_charge_on - tolerance.days and review.first_charge_on + tolerance.days
    and payment.date <= reporting_day and payment.amount_cents between -1000000000000 and -1
    and upper(btrim(payment.currency)) = review.currency and payment.deleted_at is null
    and not payment.is_pending and not payment.is_hidden and payment.parent_id is null and not payment.has_splits
    and payment.transfer_pair_id is null and not (payment.id = any(plan.evidence_ids))
    and coalesce(payment.plaid_category->>'primary', '') not in ('TRANSFER_IN', 'TRANSFER_OUT')
    and coalesce(payment.plaid_category->>'detailed', '') <> 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT'
    and (payment.category_id is null or exists (
      select 1 from public.categories category join public.category_groups category_group on category_group.id = category.group_id
      where category.id = payment.category_id and category.household_id = plan.household_id
        and category_group.household_id = plan.household_id and category_group.type = 'expense'
    ))
    and exists (
      select 1 from public.reviewed_bill_inference_payee(payment) candidate
      where case when plan.source_payment_id is null and plan.cancellation_payee_key is null
        then candidate.normalized_name = public.recurring_bill_normalized_payee(plan.name)
        else candidate.payee_key = plan.cancellation_payee_key or exists (
          select 1 from public.transactions evidence
          cross join lateral public.reviewed_bill_inference_payee(evidence) original
          where evidence.id = any(plan.evidence_ids) and evidence.account_id = review.account_id
            and evidence.household_id = review.household_id and evidence.date < payment.date
            and upper(btrim(evidence.currency)) = review.currency and evidence.amount_cents < 0
            and evidence.deleted_at is null and not evidence.is_hidden and not evidence.is_pending
            and evidence.parent_id is null and not evidence.has_splits and evidence.transfer_pair_id is null
            and coalesce(evidence.plaid_category->>'primary', '') not in ('TRANSFER_IN', 'TRANSFER_OUT')
            and coalesce(evidence.plaid_category->>'detailed', '') <> 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT'
            and original.payee_key = candidate.payee_key
        ) end
    )
    and not exists (
      select 1 from public.recurring_bill_plans other where other.id <> plan.id and other.user_id = plan.user_id
        and other.household_id = plan.household_id and other.account_id = review.account_id
        and payment.id = any(other.evidence_ids)
    )
    and not exists (
      select 1 from public.current_reviewed_bill_payment_evidence(review.household_id, null) evidence
      where evidence.payment_id = payment.id and evidence.bill_id <> review.bill_id
    )
    and not public.reviewed_bill_payment_other_claim(plan, payment, review.first_charge_on, reporting_day)
  from (select case review.cadence when 'weekly' then 1 when 'biweekly' then 2 when 'monthly' then 4 else 5 end as days) tolerance;
$$;

create or replace function public.reviewed_bill_payment_evidence(
  plan public.recurring_bill_plans, occurrence public.recurring_bill_occurrences, account public.accounts,
  payment public.transactions, p_nominal_date date, p_membership_token uuid, p_timezone text, p_allow_ignored boolean
)
returns setof public.reviewed_bill_payment_proof language sql stable set search_path = '' set timezone = 'UTC'
as $$
  select plan.id, p_nominal_date, payment.id, payment.date, -payment.amount_cents,
    plan.updated_at, occurrence.updated_at, payment.updated_at,
    encode(sha256(convert_to(jsonb_build_array(plan.id, p_nominal_date, due.date, plan.updated_at,
      occurrence.updated_at, account.id, account.updated_at, payment.id, payment.updated_at,
      p_membership_token, p_timezone, -payment.amount_cents)::text, 'UTF8')), 'hex'),
    payment.description
  from lateral (select public.reviewed_bill_payment_amount(plan, p_nominal_date) as cents) expected
  cross join lateral (select coalesce(occurrence.moved_date, p_nominal_date) as date) due
  cross join lateral (select plan.classification = 'subscription' and plan.source_payment_id is not null as detected) subscription
  cross join lateral (
    -- The original match required an exact amount and an eligible payee.
    -- Keep the same receipt when the price changes or the anchor ages out.
    select subscription.detected and exists (
      select 1 from public.reviewed_bill_payment_matches matched
      where matched.reader_id = plan.user_id and matched.household_id = plan.household_id
        and matched.membership_token = p_membership_token and matched.account_id = account.id
        and matched.bill_id = plan.id and matched.nominal_date = p_nominal_date
        and matched.payment_id = payment.id and matched.payment_revision = payment.updated_at
        and ((matched.retired_at is null and matched.occurrence_revision is not distinct from occurrence.updated_at)
          or p_allow_ignored)
    ) as recorded
  ) confirmation
  where expected.cents is not null and coalesce(occurrence.status, 'expected') = 'expected'
    and (plan.cancellation_effective_date is null
      or greatest(p_nominal_date, due.date) < plan.cancellation_effective_date)
    and account.id = plan.account_id and account.owner_user_id = plan.user_id
    and account.household_id = plan.household_id and account.visibility = 'private'
    and not account.is_hidden and account.deleted_at is null and account.merged_into_account_id is null
    and account.type <> 'real_estate' and upper(btrim(account.currency)) = plan.currency
    and payment.account_id = account.id and payment.household_id = plan.household_id
    and payment.date between due.date - 7 and due.date + 7
    and payment.date <= (statement_timestamp() at time zone p_timezone)::date
    and payment.amount_cents between -1000000000000 and -1 and upper(btrim(payment.currency)) = plan.currency
    and (payment.amount_cents = -expected.cents or confirmation.recorded)
    and payment.deleted_at is null and not payment.is_pending and not payment.is_hidden
    and payment.parent_id is null and payment.transfer_pair_id is null
    and (plan.classification <> 'subscription' or (coalesce(payment.plaid_category->>'primary', '') not in ('TRANSFER_IN', 'TRANSFER_OUT')
      and coalesce(payment.plaid_category->>'detailed', '') <> 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT'))
    and (p_allow_ignored or not (payment.id = any(coalesce(occurrence.ignored_payment_ids, '{}'::uuid[]))))
    and (not subscription.detected or (
      not payment.has_splits
      and (confirmation.recorded or (
        not exists (
          select 1 from public.recurring_bill_plans saved
          where saved.user_id = plan.user_id and saved.household_id = plan.household_id
            and saved.account_id = account.id and saved.currency = plan.currency
            and payment.id = any(saved.evidence_ids)
        )
        and exists (
          select 1 from public.reviewed_bill_inference_payee(payment) renewal
          where renewal.payee_key = plan.cancellation_payee_key or exists (
            select 1
            from (
              select unnest(plan.evidence_ids) as payment_id, null::timestamptz as revision, null::date as due_date
              union all
              -- Check the earlier journal entry directly. Reading its proof
              -- here would recurse through this same function.
              select prior.payment_id, prior.payment_revision, coalesce(mark.moved_date, prior.nominal_date)
              from public.reviewed_bill_payment_matches prior
              left join public.recurring_bill_occurrences mark on mark.bill_id = prior.bill_id
                and mark.nominal_date = prior.nominal_date
              where prior.reader_id = plan.user_id and prior.household_id = plan.household_id
                and prior.membership_token = p_membership_token and prior.account_id = account.id
                and prior.bill_id = plan.id and prior.nominal_date < p_nominal_date
                and prior.retired_at is null and mark.updated_at is not distinct from prior.occurrence_revision
                and coalesce(mark.status, 'expected') = 'expected'
                and not (prior.payment_id = any(coalesce(mark.ignored_payment_ids, '{}'::uuid[])))
                and public.reviewed_bill_payment_amount(plan, prior.nominal_date) is not null
                and (plan.cancellation_effective_date is null
                  or greatest(prior.nominal_date, mark.moved_date) < plan.cancellation_effective_date)
            ) evidence
            join public.transactions observed on observed.id = evidence.payment_id
            cross join lateral public.reviewed_bill_inference_payee(observed) source
            where source.payee_key = renewal.payee_key
              and observed.household_id = plan.household_id and observed.account_id = account.id
              and observed.date between ((statement_timestamp() at time zone p_timezone)::date - interval '37 months')::date
                and (statement_timestamp() at time zone p_timezone)::date
              and upper(btrim(observed.currency)) = plan.currency and observed.amount_cents < 0
              and observed.deleted_at is null and not observed.is_pending and not observed.is_hidden
              and observed.parent_id is null and not observed.has_splits and observed.transfer_pair_id is null
              and coalesce(observed.plaid_category->>'primary', '') not in ('TRANSFER_IN', 'TRANSFER_OUT')
              and coalesce(observed.plaid_category->>'detailed', '') <> 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT'
              and (evidence.revision is null or (
                observed.updated_at = evidence.revision and observed.date < payment.date
                and observed.amount_cents >= -1000000000000
                and observed.date between evidence.due_date - 7 and evidence.due_date + 7
              ))
              and (observed.category_id is null or exists (
                select 1 from public.categories category
                join public.category_groups category_group on category_group.id = category.group_id
                where category.id = observed.category_id and category.household_id = plan.household_id
                  and category_group.household_id = plan.household_id and category_group.type = 'expense'
              ))
          )
        )
      ))
    ))
    and (payment.category_id is null or exists (
      select 1 from public.categories category join public.category_groups category_group on category_group.id = category.group_id
      where category.id = payment.category_id and category.household_id = plan.household_id
        and category_group.household_id = plan.household_id and category_group.type = 'expense'
    ));
$$;

create or replace function public.reviewed_bill_payment_other_claim(
  plan public.recurring_bill_plans, payment public.transactions, p_nominal_date date, p_today date
)
returns boolean language sql stable set search_path = ''
as $$
  with reviewed as materialized (
    select * from public.current_reviewed_bill_payment_evidence(plan.household_id, null)
  )
  select exists (
    select 1 from public.recurring_bill_plans other
    cross join lateral public.reviewed_bill_inference_payee(payment) payee
    cross join lateral (
      select array(
        select other.cancellation_payee_key where other.cancellation_payee_key is not null
        union
        select observed_payee.payee_key
        from public.transactions observed
        cross join lateral public.reviewed_bill_inference_payee(observed) observed_payee
        where observed.id = any(array_append(other.evidence_ids, other.source_payment_id))
          and observed.household_id = other.household_id and observed.account_id = other.account_id
          and observed.date between (p_today - interval '37 months')::date and p_today
          and upper(btrim(observed.currency)) = other.currency and observed.amount_cents < 0
          and observed.deleted_at is null and not observed.is_pending and not observed.is_hidden
          and observed.parent_id is null and not observed.has_splits and observed.transfer_pair_id is null
          and (other.classification <> 'subscription' or (coalesce(observed.plaid_category->>'primary', '') not in ('TRANSFER_IN', 'TRANSFER_OUT')
            and coalesce(observed.plaid_category->>'detailed', '') <> 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT'))
          and (observed.category_id is null or exists (
            select 1 from public.categories category join public.category_groups category_group on category_group.id = category.group_id
            where category.id = observed.category_id and category.household_id = other.household_id
              and category_group.household_id = other.household_id and category_group.type = 'expense'
          ))
          -- Reviewed debits still identify the payee for their own schedule.
          and not exists (select 1 from reviewed where reviewed.payment_id = observed.id and reviewed.bill_id <> other.id)
      ) as keys
    ) linked
    cross join lateral (
      select payment.date + shift.days as nominal_date from generate_series(-7, 7) shift(days)
      union
      select moved.nominal_date from public.recurring_bill_occurrences moved
      where moved.bill_id = other.id and moved.moved_date between payment.date - 7 and payment.date + 7
    ) dates
    left join public.recurring_bill_occurrences mark on mark.bill_id = other.id and mark.nominal_date = dates.nominal_date
    cross join lateral (select public.reviewed_bill_payment_amount(other, dates.nominal_date) as cents) expected
    cross join lateral (select coalesce(mark.moved_date, dates.nominal_date) as date) details
    cross join lateral (
      select case other.cadence when 'once' then 3 when 'weekly' then 1
        when 'biweekly' then 2 when 'monthly' then 4 else 5 end as days
    ) tolerance
    where other.user_id = plan.user_id and other.household_id = plan.household_id
      and other.account_id = payment.account_id and other.currency = plan.currency
      and (other.classification <> 'subscription' or (coalesce(payment.plaid_category->>'primary', '') not in ('TRANSFER_IN', 'TRANSFER_OUT')
        and coalesce(payment.plaid_category->>'detailed', '') <> 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT'))
      and (other.id <> plan.id or (
        dates.nominal_date <> p_nominal_date
        and abs(payment.date - coalesce((
          select selected.moved_date from public.recurring_bill_occurrences selected
          where selected.bill_id = plan.id and selected.nominal_date = p_nominal_date
        ), p_nominal_date)) > tolerance.days
      ))
      and not exists (
        select 1 from reviewed where reviewed.bill_id = other.id and reviewed.nominal_date = dates.nominal_date
      )
      and expected.cents is not null and coalesce(mark.status, 'expected') <> 'skipped'
      and not (payment.id = any(coalesce(mark.ignored_payment_ids, '{}'::uuid[])))
      and (other.cancellation_effective_date is null
        or greatest(dates.nominal_date, details.date) < other.cancellation_effective_date)
      and (
        -- Keep a manual choice from claiming another subscription's exact
        -- renewal, even if only an earlier verified receipt identifies it.
        (other.id <> plan.id and other.classification = 'subscription'
          and other.source_payment_id is not null and payment.amount_cents = -expected.cents
          and exists (
            select 1
            from public.family_bill_member(other.household_id) viewer
            join public.accounts funding on funding.id = other.account_id
            cross join lateral public.reviewed_bill_payment_evidence(
              other, mark, funding, payment, dates.nominal_date, viewer.membership_token, viewer.timezone, false
            ) eligible
            where viewer.user_id = other.user_id
          ))
        or (
          abs(payment.date - details.date) <= tolerance.days
          and (not payment.has_splits or payment.amount_cents = -expected.cents)
          and (
            payment.id = other.source_payment_id or payment.id = any(other.evidence_ids)
            or (case when cardinality(linked.keys) > 0 then payee.payee_key = any(linked.keys)
                 else payee.normalized_name = public.recurring_bill_normalized_payee(other.name) end
              and case
                when other.classification = 'subscription' and other.source_payment_id is null
                  then payment.amount_cents = -expected.cents
                when other.classification = 'subscription'
                  then -payment.amount_cents between other.amount_cents / 2.0 and other.amount_cents * 2
                when cardinality(linked.keys) > 0
                  then abs(payment.amount_cents + expected.cents) <=
                    greatest(least(150, round(expected.cents * 0.2)), round(expected.cents * 0.15))
                else payment.amount_cents = -expected.cents
              end)
          )
        )
      )
  );
$$;

do $release$
begin
  update mintea_deploy.backend set contract = '20261226233000', revision = null
    where singleton and contract = '20261226231500';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
