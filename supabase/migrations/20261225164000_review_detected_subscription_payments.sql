-- Later renewals on private subscriptions tracked from estimates can be reviewed.
-- The original evidence stays associated with the subscription that saved it.
-- The contractual price is the one in effect on the original due date.
-- A moved date changes the search window, never the price boundary.
create or replace function public.reviewed_bill_payment_amount(plan public.recurring_bill_plans, p_nominal_date date)
returns bigint language sql immutable set search_path = ''
as $$
  select case when plan.classification = 'subscription' then coalesce((
    select (price.value ->> 'amount_cents')::bigint
    from jsonb_array_elements(plan.subscription_price_history) with ordinality price(value, position)
    where p_nominal_date < (price.value ->> 'before')::date
    order by price.position limit 1
  ), plan.amount_cents) else plan.amount_cents end
  from lateral (
    select (extract(year from p_nominal_date)::int - extract(year from plan.anchor_date)::int) * 12
      + extract(month from p_nominal_date)::int - extract(month from plan.anchor_date)::int as months
  ) elapsed
  where plan.state = 'tracked' and plan.card_account_id is null
    and p_nominal_date between date '1900-01-01' and date '9999-12-31' and p_nominal_date >= plan.anchor_date
    and case plan.cadence
      when 'once' then p_nominal_date = plan.anchor_date
      when 'weekly' then (p_nominal_date - plan.anchor_date) % 7 = 0
      when 'biweekly' then (p_nominal_date - plan.anchor_date) % 14 = 0
      else elapsed.months % (case plan.cadence when 'monthly' then 1 when 'quarterly' then 3 else 12 end) = 0
        and p_nominal_date = case when plan.month_anchor_day is null or elapsed.months = 0
          then (plan.anchor_date + make_interval(months => elapsed.months))::date
          else least(date_trunc('month', p_nominal_date)::date + (plan.month_anchor_day - 1),
            (date_trunc('month', p_nominal_date) + interval '1 month - 1 day')::date)
        end
    end;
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

create or replace function public.save_reviewed_bill_payment_match(
  p_household_id uuid, p_bill_id uuid, p_nominal_date date, p_plan_revision timestamptz,
  p_occurrence_revision timestamptz, p_payment_id uuid, p_payment_revision timestamptz,
  p_review_token text, p_remove boolean, p_request_id uuid
)
returns table (
  bill_id uuid, nominal_date date, payment_id uuid, payment_date date, amount_cents bigint,
  plan_revision timestamptz, occurrence_revision timestamptz, payment_revision timestamptz,
  review_token text, payment_description text
)
language plpgsql security definer set search_path = '' set timezone = 'UTC'
as $$
declare
  reader uuid := auth.uid();
  membership uuid;
  reporting_timezone text;
  plan public.recurring_bill_plans;
  occurrence public.recurring_bill_occurrences;
  account public.accounts;
  payment public.transactions;
  proof public.reviewed_bill_payment_proof;
  prior public.reviewed_bill_payment_requests;
  match public.reviewed_bill_payment_matches;
  payload_key text;
  ignored uuid[];
  stale constant text := 'This due date or payment changed. Review it again.';
begin
  if reader is null or p_household_id is null or not coalesce(public.financial_mfa_authorized(), false) then
    raise exception 'Verify your current Bills workspace.' using errcode = '42501';
  end if;
  if p_request_id is null or p_remove is null or p_review_token is null or p_review_token !~ '^[a-f0-9]{64}$' then
    raise exception 'Review the payment before saving a match.' using errcode = '22023';
  end if;
  if p_nominal_date is null or p_nominal_date not between date '1900-01-01' and date '9999-12-31' then
    raise exception '%', stale using errcode = '40001';
  end if;
  if not pg_try_advisory_xact_lock_shared(hashtextextended('family exit:' || p_household_id::text, 0)) then
    raise exception '%', stale using errcode = '40001';
  end if;
  -- Serialize explicit claims across this reader's plans, including competing tabs.
  perform pg_advisory_xact_lock(hashtextextended('reviewed bill payment:' || reader::text, 0));
  perform 1 from public.profiles profile where profile.id = reader and profile.household_id = p_household_id for share;
  if not found then raise exception 'Verify your current Bills workspace.' using errcode = '42501'; end if;
  select household.timezone into reporting_timezone
  from public.households household where household.id = p_household_id for share nowait;
  select member.membership_token into membership
  from public.household_members member where member.household_id = p_household_id and member.user_id = reader for share;
  if not found or not exists (select 1 from public.family_bill_member(p_household_id)) then
    raise exception 'Verify your current Bills workspace.' using errcode = '42501';
  end if;

  select bill.* into plan from public.recurring_bill_plans bill
  where bill.id = p_bill_id and bill.household_id = p_household_id and bill.user_id = reader for update;
  if not found then raise exception '%', stale using errcode = '40001'; end if;
  select mark.* into occurrence from public.recurring_bill_occurrences mark
  where mark.bill_id = plan.id and mark.nominal_date = p_nominal_date for update;
  -- An account deletion can wait on the plan, and a ledger operation can hold
  -- its transaction while updating a private reference. Avoid waiting backwards.
  select funding.* into account from public.accounts funding where funding.id = plan.account_id for share nowait;
  select debit.* into payment from public.transactions debit where debit.id = p_payment_id
    and debit.account_id = account.id and debit.household_id = p_household_id for share nowait;
  if payment.category_id is not null then
    perform 1 from public.categories category join public.category_groups category_group on category_group.id = category.group_id
    where category.id = payment.category_id for share of category, category_group nowait;
  end if;

  payload_key := encode(sha256(convert_to(jsonb_build_array(p_household_id, p_bill_id, p_nominal_date, p_plan_revision,
    p_occurrence_revision, p_payment_id, p_payment_revision, p_review_token, p_remove)::text, 'UTF8')), 'hex');
  select request.* into prior from public.reviewed_bill_payment_requests request
  where request.reader_id = reader and request.request_id = p_request_id;
  if found then
    if prior.payload <> payload_key then
      raise exception 'This request was already used. Review the current match.' using errcode = '23505';
    end if;
    select saved.* into match from public.reviewed_bill_payment_matches saved where saved.id = prior.match_id;
    -- A retry can confirm only a match or removal that is still current. Re-read
    -- the evidence under the same privacy checks, including the original membership.
    if match.membership_token is distinct from membership or match.account_id is distinct from account.id
        or match.payment_revision is distinct from payment.updated_at or
        (p_remove and (
          match.retired_at is null or not (payment.id = any(coalesce(occurrence.ignored_payment_ids, '{}'::uuid[])))
          or occurrence.updated_at is distinct from prior.completed_occurrence_revision
          or plan.updated_at is distinct from prior.completed_plan_revision
          or account.updated_at is distinct from prior.completed_account_revision
        )) or (not p_remove and (
          match.retired_at is not null or occurrence.updated_at is distinct from match.occurrence_revision
        )) then
      raise exception '%', stale using errcode = '40001';
    end if;
    select * into proof from public.reviewed_bill_payment_evidence(
      plan, occurrence, account, payment, p_nominal_date, membership, reporting_timezone, p_remove
    );
    if not found then raise exception '%', stale using errcode = '40001'; end if;
    return query select proof.*;
    return;
  end if;

  select * into proof from public.reviewed_bill_payment_evidence(
    plan, occurrence, account, payment, p_nominal_date, membership, reporting_timezone, false
  );
  if not found or proof.plan_revision is distinct from p_plan_revision
      or proof.occurrence_revision is distinct from p_occurrence_revision
      or proof.payment_revision is distinct from p_payment_revision or proof.review_token <> p_review_token then
    raise exception '%', stale using errcode = '40001';
  end if;

  if p_remove then
    select saved.* into match from public.reviewed_bill_payment_matches saved
    where saved.reader_id = reader and saved.household_id = p_household_id and saved.membership_token = membership
      and saved.bill_id = p_bill_id and saved.nominal_date = p_nominal_date and saved.account_id = account.id
      and saved.payment_id = p_payment_id and saved.payment_revision = p_payment_revision
      and saved.occurrence_revision is not distinct from p_occurrence_revision and saved.retired_at is null for update;
    if not found then raise exception '%', stale using errcode = '40001'; end if;

    ignored := array_append(coalesce(occurrence.ignored_payment_ids, '{}'::uuid[]), payment.id);
    if cardinality(ignored) > 20 then
      raise exception 'This due date already ignores 20 payments. Review the current schedule before removing this match.' using errcode = '22023';
    end if;
    update public.reviewed_bill_payment_matches saved set retired_at = clock_timestamp() where saved.id = match.id;
    if not public.save_reviewed_bill_occurrence(plan.id, plan.updated_at, p_nominal_date, occurrence.updated_at,
        'expected', occurrence.moved_date, ignored) then
      raise exception '%', stale using errcode = '40001';
    end if;

    select bill.* into strict plan from public.recurring_bill_plans bill where bill.id = p_bill_id;
    select mark.* into strict occurrence from public.recurring_bill_occurrences mark
    where mark.bill_id = plan.id and mark.nominal_date = p_nominal_date;
    select * into strict proof from public.reviewed_bill_payment_evidence(
      plan, occurrence, account, payment, p_nominal_date, membership, reporting_timezone, true
    );
  else
    -- Leave room to ignore this debit if the reader later removes the match.
    if coalesce(cardinality(occurrence.ignored_payment_ids), 0) >= 20 then
      raise exception 'This due date already ignores 20 payments. Review the current schedule before matching another payment.' using errcode = '22023';
    end if;
    if public.reviewed_bill_payment_other_claim(
      plan, payment, p_nominal_date, (statement_timestamp() at time zone reporting_timezone)::date
    ) or exists (
      select 1 from public.current_reviewed_bill_payment_evidence(p_household_id, null) active
      where active.payment_id = p_payment_id or (active.bill_id = p_bill_id and active.nominal_date = p_nominal_date)
    ) then raise exception 'This due date or payment already has a reviewed match.' using errcode = '23505'; end if;
    -- A second exact charge can post during review. Recheck the same
    -- candidate set after taking the locks, even for an older client or
    -- a caller that previously requested just one result. A replay of a
    -- current receipt and removal of that receipt are handled above.
    if plan.classification = 'subscription' and plan.source_payment_id is not null and
        array(select candidate.payment_id
          from public.list_reviewed_bill_payment_candidates(p_household_id, plan.id, p_nominal_date, 2) candidate)
          is distinct from array[p_payment_id] then
      raise exception '%', stale using errcode = '40001';
    end if;
    -- The visible evidence may have gone stale without a trigger, such as
    -- when a transaction's revision changes. Retire conflicting slots before replacing them.
    update public.reviewed_bill_payment_matches saved set retired_at = clock_timestamp()
    where saved.reader_id = reader and saved.retired_at is null and (
      saved.payment_id = p_payment_id or (saved.bill_id = p_bill_id and saved.nominal_date = p_nominal_date)
    );

    insert into public.reviewed_bill_payment_matches (
      reader_id, household_id, membership_token, bill_id, nominal_date, account_id, payment_id, payment_revision, occurrence_revision
    ) values (
      reader, p_household_id, membership, plan.id, p_nominal_date, account.id, payment.id, payment.updated_at, occurrence.updated_at
    ) returning * into match;
    -- Invalidate in-flight occurrence writes from clients that do not know
    -- about matches. A revision bump alone does not retire other matches.
    update public.recurring_bill_plans bill set updated_at = clock_timestamp()
    where bill.id = plan.id returning * into plan;
    select * into strict proof from public.reviewed_bill_payment_evidence(
      plan, occurrence, account, payment, p_nominal_date, membership, reporting_timezone, false
    );
  end if;

  insert into public.reviewed_bill_payment_requests (reader_id, request_id, match_id, payload,
    completed_plan_revision, completed_occurrence_revision, completed_account_revision)
  values (reader, p_request_id, match.id, payload_key, plan.updated_at, occurrence.updated_at, account.updated_at);
  return query select proof.*;
exception when lock_not_available then
  raise exception '%', stale using errcode = '40001';
end;
$$;

create or replace function public.retire_reviewed_bill_payment_matches()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if tg_table_name = 'accounts' then
    update public.reviewed_bill_payment_matches match set retired_at = clock_timestamp()
      where match.account_id = old.id and match.retired_at is null;
  elsif tg_table_name = 'recurring_bill_occurrences' then
    if tg_op <> 'INSERT' then
      update public.reviewed_bill_payment_matches match set retired_at = clock_timestamp()
        where match.bill_id = old.bill_id and match.nominal_date = old.nominal_date and match.retired_at is null;
    end if;
    if tg_op <> 'DELETE' then
      update public.reviewed_bill_payment_matches match set retired_at = clock_timestamp()
        where match.bill_id = new.bill_id and match.nominal_date = new.nominal_date and match.retired_at is null;
    end if;
  else
    update public.reviewed_bill_payment_matches match set retired_at = clock_timestamp()
      where match.bill_id = old.id and match.retired_at is null and (
        (old.user_id, old.household_id, old.account_id, old.card_account_id, old.currency, old.state,
          old.cadence, old.anchor_date, old.month_anchor_day, old.classification, old.source_payment_id)
        is distinct from
        (new.user_id, new.household_id, new.account_id, new.card_account_id, new.currency, new.state,
          new.cadence, new.anchor_date, new.month_anchor_day, new.classification, new.source_payment_id)
        or case
          when new.classification <> 'subscription' then old.name is distinct from new.name
          when new.source_payment_id is null then public.recurring_bill_normalized_payee(old.name)
            is distinct from public.recurring_bill_normalized_payee(new.name)
          else false
        end
        or (old.cancellation_effective_date is distinct from new.cancellation_effective_date
          and new.cancellation_effective_date <= greatest(match.nominal_date, (
            select occurrence.moved_date from public.recurring_bill_occurrences occurrence
            where occurrence.bill_id = match.bill_id and occurrence.nominal_date = match.nominal_date
          )))
        or (not (new.classification = 'subscription' and new.source_payment_id is not null)
          and public.reviewed_bill_payment_amount(old, match.nominal_date)
            is distinct from public.reviewed_bill_payment_amount(new, match.nominal_date))
      );
  end if;
  return null;
end;
$$;

-- Retain the amount edit boundary for detected plans so older ledger rows
-- remain visible without proposing a change back to a previous price.
create or replace function public.record_manual_subscription_price()
returns trigger language plpgsql security invoker set search_path = '' as $$
declare
  effective_from date;
begin
  if tg_op = 'INSERT' then
    new.subscription_price_history := '[]';
    return new;
  end if;

  if new.classification <> 'subscription' or new.card_account_id is not null
    or (new.user_id, new.household_id, new.currency, new.cadence, new.anchor_date,
        coalesce(new.month_anchor_day, extract(day from new.anchor_date)::smallint), new.classification,
        new.source_payment_id, new.card_account_id)
    is distinct from
       (old.user_id, old.household_id, old.currency, old.cadence, old.anchor_date,
        coalesce(old.month_anchor_day, extract(day from old.anchor_date)::smallint), old.classification,
        old.source_payment_id, old.card_account_id) then
    new.subscription_price_history := '[]';
    return new;
  end if;

  -- The account-deletion trigger can detach the schedule and rename it to
  -- avoid a collision. The price history contains dates and amounts only.
  if new.source_payment_id is null and old.account_id is not null and new.account_id is null and new.state = 'hidden'
    and new.cancellation_payee_key is null and new.amount_cents = old.amount_cents
    and current_user not in ('anon', 'authenticated', 'service_role') and pg_trigger_depth() > 1 then
    if exists (
      select 1 from public.accounts account
      join public.account_deletion_requests request
        on request.household_id = account.household_id and request.user_id = account.owner_user_id
      where account.id = old.account_id and account.household_id = old.household_id
        and account.owner_user_id <> old.user_id
        and request.outcome = 'left-household' and request.database_completed_at is null
    ) then
      new.subscription_price_history := old.subscription_price_history;
      return new;
    end if;
  end if;

  -- An unlinked schedule can carry earlier prices only when the system has
  -- detached it. Retain those prices on restore and reset them on relink.
  if new.account_id is distinct from old.account_id
    or (new.source_payment_id is null and
      public.recurring_bill_normalized_payee(new.name) <> public.recurring_bill_normalized_payee(old.name))
    or (new.account_id is null and old.subscription_price_history = '[]'::jsonb) then
    new.subscription_price_history := '[]';
    return new;
  end if;

  -- The manual review RPC can supply a nominal boundary from its validated charge.
  -- Clients can edit the amount directly but cannot write price history.
  if new.source_payment_id is null and current_user not in ('anon', 'authenticated', 'service_role') then
    effective_from := (new.subscription_price_history ->> 'reviewed_effective_from')::date;
  end if;
  new.subscription_price_history := old.subscription_price_history;
  if new.amount_cents = old.amount_cents then return new; end if;
  if effective_from is null then
    select (statement_timestamp() at time zone household.timezone)::date
      into effective_from from public.households household where household.id = old.household_id;
  end if;

  if effective_from > coalesce((old.subscription_price_history -> -1 ->> 'before')::date,
      case when new.source_payment_id is null then old.anchor_date else date '1900-01-01' end) then
    new.subscription_price_history := old.subscription_price_history ||
      jsonb_build_array(jsonb_build_object('before', effective_from, 'amount_cents', old.amount_cents));
  end if;
  return new;
end;
$$;

-- These are internal proof and trigger functions. Keep the same access
-- even on installations with additional default function privileges.
revoke all on function
  public.reviewed_bill_payment_amount(public.recurring_bill_plans, date),
  public.reviewed_bill_payment_other_claim(public.recurring_bill_plans, public.transactions, date, date),
  public.reviewed_bill_payment_evidence(public.recurring_bill_plans, public.recurring_bill_occurrences,
    public.accounts, public.transactions, date, uuid, text, boolean),
  public.retire_reviewed_bill_payment_matches(),
  public.record_manual_subscription_price()
  from public, anon, authenticated, service_role;

do $release$
begin
  update mintea_deploy.backend set contract = '20261225164000', revision = null
    where singleton and contract = '20261225161000';
  if not found then
    raise exception 'Could not verify the previous Mintea backend contract';
  end if;
end
$release$;
