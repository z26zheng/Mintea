-- A reviewed match is private evidence for one occurrence. It does not
-- edit the ledger, change the cadence, or create a paid mark.
create table public.reviewed_bill_payment_matches (
  id uuid primary key default gen_random_uuid(),
  reader_id uuid not null references auth.users(id) on delete cascade,
  household_id uuid not null references public.households(id) on delete cascade,
  membership_token uuid not null,
  bill_id uuid not null references public.recurring_bill_plans(id) on delete cascade,
  nominal_date date not null,
  account_id uuid not null,
  payment_id uuid not null,
  payment_revision timestamptz not null,
  occurrence_revision timestamptz,
  retired_at timestamptz
);
create unique index reviewed_bill_payment_one_occurrence
  on public.reviewed_bill_payment_matches (reader_id, bill_id, nominal_date) where retired_at is null;
create unique index reviewed_bill_payment_one_claim
  on public.reviewed_bill_payment_matches (reader_id, payment_id) where retired_at is null;
create index reviewed_bill_payment_account
  on public.reviewed_bill_payment_matches (account_id) where retired_at is null;
create index reviewed_bill_payment_bill
  on public.reviewed_bill_payment_matches (bill_id);
create index reviewed_bill_payment_household
  on public.reviewed_bill_payment_matches (household_id);

create table public.reviewed_bill_payment_requests (
  reader_id uuid not null references auth.users(id) on delete cascade,
  request_id uuid not null,
  match_id uuid not null references public.reviewed_bill_payment_matches(id) on delete cascade,
  payload text not null,
  completed_plan_revision timestamptz not null,
  completed_occurrence_revision timestamptz,
  completed_account_revision timestamptz not null,
  primary key (reader_id, request_id)
);
create index reviewed_bill_payment_request_match on public.reviewed_bill_payment_requests (match_id);

alter table public.reviewed_bill_payment_matches enable row level security;
alter table public.reviewed_bill_payment_requests enable row level security;
revoke all on public.reviewed_bill_payment_matches, public.reviewed_bill_payment_requests
  from public, anon, authenticated, service_role;

-- Keep the common assurance check independent of the RPC-only access model.
-- Neither restrictive policy grants a reader direct access to these journals.
create policy financial_mfa_gate on public.reviewed_bill_payment_matches as restrictive for all to authenticated
  using ((select public.financial_mfa_authorized())) with check ((select public.financial_mfa_authorized()));
create policy financial_mfa_gate on public.reviewed_bill_payment_requests as restrictive for all to authenticated
  using ((select public.financial_mfa_authorized())) with check ((select public.financial_mfa_authorized()));

create type public.reviewed_bill_payment_proof as (
  bill_id uuid, nominal_date date, payment_id uuid, payment_date date, amount_cents bigint,
  plan_revision timestamptz, occurrence_revision timestamptz, payment_revision timestamptz,
  review_token text, payment_description text
);

-- Validate the same nominal dates as the reminder and calendar schedules.
-- Manual subscription prices are selected using the nominal date, even when the due date moved.
create function public.reviewed_bill_payment_amount(plan public.recurring_bill_plans, p_nominal_date date)
returns bigint language sql immutable set search_path = ''
as $$
  select case when plan.classification = 'subscription' and plan.source_payment_id is null then coalesce((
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

create function public.reviewed_bill_payment_evidence(
  plan public.recurring_bill_plans, occurrence public.recurring_bill_occurrences, account public.accounts,
  payment public.transactions, p_nominal_date date, p_membership_token uuid, p_timezone text, p_allow_ignored boolean
)
returns setof public.reviewed_bill_payment_proof language sql stable set search_path = '' set timezone = 'UTC'
as $$
  select plan.id, p_nominal_date, payment.id, payment.date, expected.cents,
    plan.updated_at, occurrence.updated_at, payment.updated_at,
    encode(sha256(convert_to(jsonb_build_array(plan.id, p_nominal_date, due.date, plan.updated_at,
      occurrence.updated_at, account.id, account.updated_at, payment.id, payment.updated_at,
      p_membership_token, p_timezone, expected.cents)::text, 'UTF8')), 'hex'),
    payment.description
  from lateral (select public.reviewed_bill_payment_amount(plan, p_nominal_date) as cents) expected
  cross join lateral (select coalesce(occurrence.moved_date, p_nominal_date) as date) due
  where expected.cents is not null and coalesce(occurrence.status, 'expected') = 'expected'
    and (plan.classification = 'bill' or (plan.classification = 'subscription' and plan.source_payment_id is null))
    and (plan.cancellation_effective_date is null
      or greatest(p_nominal_date, due.date) < plan.cancellation_effective_date)
    and account.id = plan.account_id and account.owner_user_id = plan.user_id
    and account.household_id = plan.household_id and account.visibility = 'private'
    and not account.is_hidden and account.deleted_at is null and account.merged_into_account_id is null
    and account.type <> 'real_estate' and upper(btrim(account.currency)) = plan.currency
    and payment.account_id = account.id and payment.household_id = plan.household_id
    and payment.date between due.date - 7 and due.date + 7
    and payment.date <= (statement_timestamp() at time zone p_timezone)::date
    and payment.amount_cents = -expected.cents and upper(btrim(payment.currency)) = plan.currency
    and payment.deleted_at is null and not payment.is_pending and not payment.is_hidden
    and payment.parent_id is null and payment.transfer_pair_id is null
    and (p_allow_ignored or not (payment.id = any(coalesce(occurrence.ignored_payment_ids, '{}'::uuid[]))))
    and (payment.category_id is null or exists (
      select 1 from public.categories category join public.category_groups category_group on category_group.id = category.group_id
      where category.id = payment.category_id and category.household_id = plan.household_id
        and category_group.household_id = plan.household_id and category_group.type = 'expense'
    ));
$$;

create function public.current_reviewed_bill_payment_evidence(
  p_household_id uuid, p_payment_id uuid
)
returns setof public.reviewed_bill_payment_proof language sql stable set search_path = ''
as $$
  select proof.*
  from public.family_bill_member(p_household_id) viewer
  join public.reviewed_bill_payment_matches match on match.reader_id = viewer.user_id
    and match.membership_token = viewer.membership_token and match.household_id = p_household_id
    and match.retired_at is null and (p_payment_id is null or match.payment_id = p_payment_id)
  join public.recurring_bill_plans plan on plan.id = match.bill_id
    and plan.user_id = viewer.user_id and plan.household_id = p_household_id
  join public.accounts account on account.id = match.account_id
  join public.transactions payment on payment.id = match.payment_id and payment.updated_at = match.payment_revision
  left join public.recurring_bill_occurrences occurrence on occurrence.bill_id = plan.id and occurrence.nominal_date = match.nominal_date
  cross join lateral public.reviewed_bill_payment_evidence(
    plan, occurrence, account, payment, match.nominal_date, viewer.membership_token, viewer.timezone, false
  ) proof
  where occurrence.updated_at is not distinct from match.occurrence_revision;
$$;

-- Automatic matching uses a merchant ID when available and excludes descriptions
-- that contain only generic transaction words or numbers.
create function public.reviewed_bill_inference_payee(payment public.transactions)
returns table (payee_key text, normalized_name text)
language sql stable set search_path = ''
as $$
  select coalesce(payment.merchant_id::text, normalized.name), normalized.name
  from (select public.recurring_bill_normalized_payee(coalesce(
    (select nullif(merchant.name, '') from public.merchants merchant
     where merchant.id = payment.merchant_id and merchant.account_id = payment.account_id),
    nullif(btrim(payment.original_description), ''), payment.description
  )) as name) normalized
  where exists (
    select 1 from regexp_split_to_table(normalized.name, '[[:space:]*#./-]+') token(word)
    where token.word <> '' and token.word !~ '^[0-9]+$'
      and token.word <> all(string_to_array(
        'ach atm debit card online mobile pos check cash purchase withdrawal payment transfer loan transaction deposit automatic electronic scheduled bill pay credit bank fee service interest unknown unavailable merchant name recurring',
        ' '
      ))
  );
$$;

-- Automatic matching derives claims from visible data and does not persist them.
-- Keep a reviewed match from taking a payment another schedule already explains.
-- On the same schedule, overlapping automatic windows still require a reader's choice.
create function public.reviewed_bill_payment_other_claim(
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
      and abs(payment.date - details.date) <= tolerance.days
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
  );
$$;

-- Retire a reference permanently if visibility or the reviewed date changes.
-- A new review can replace it, even if the same rows later become eligible again.
create function public.retire_reviewed_bill_payment_matches()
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
          old.cadence, old.anchor_date, old.month_anchor_day, old.classification, old.name, old.source_payment_id)
        is distinct from
        (new.user_id, new.household_id, new.account_id, new.card_account_id, new.currency, new.state,
          new.cadence, new.anchor_date, new.month_anchor_day, new.classification, new.name, new.source_payment_id)
        or (old.cancellation_effective_date is distinct from new.cancellation_effective_date
          and new.cancellation_effective_date <= greatest(match.nominal_date, (
            select occurrence.moved_date from public.recurring_bill_occurrences occurrence
            where occurrence.bill_id = match.bill_id and occurrence.nominal_date = match.nominal_date
          )))
        or public.reviewed_bill_payment_amount(old, match.nominal_date)
          is distinct from public.reviewed_bill_payment_amount(new, match.nominal_date)
      );
  end if;
  return null;
end;
$$;

create trigger retire_bill_matches_for_account
after update on public.accounts for each row when (
  (old.visibility, old.owner_user_id, old.household_id, old.is_hidden, old.deleted_at, old.merged_into_account_id, old.type, old.currency)
  is distinct from
  (new.visibility, new.owner_user_id, new.household_id, new.is_hidden, new.deleted_at, new.merged_into_account_id, new.type, new.currency)
) execute function public.retire_reviewed_bill_payment_matches();
create trigger retire_bill_matches_for_account_deletion
after delete on public.accounts for each row execute function public.retire_reviewed_bill_payment_matches();

create trigger retire_bill_matches_for_occurrence
after insert or update or delete on public.recurring_bill_occurrences
for each row execute function public.retire_reviewed_bill_payment_matches();

create trigger retire_bill_matches_for_plan
after update on public.recurring_bill_plans for each row when (
  (old.user_id, old.household_id, old.account_id, old.card_account_id, old.currency, old.state, old.cadence,
    old.anchor_date, old.month_anchor_day, old.classification, old.name, old.cancellation_effective_date,
    old.source_payment_id, old.amount_cents, old.subscription_price_history)
  is distinct from
  (new.user_id, new.household_id, new.account_id, new.card_account_id, new.currency, new.state, new.cadence,
    new.anchor_date, new.month_anchor_day, new.classification, new.name, new.cancellation_effective_date,
    new.source_payment_id, new.amount_cents, new.subscription_price_history)
) execute function public.retire_reviewed_bill_payment_matches();

create function public.guard_reviewed_bill_payment_occurrence()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  previous_bill uuid := case when tg_op <> 'INSERT' then old.bill_id end;
  previous_date date := case when tg_op <> 'INSERT' then old.nominal_date end;
  next_bill uuid := case when tg_op <> 'DELETE' then new.bill_id end;
  next_date date := case when tg_op <> 'DELETE' then new.nominal_date end;
  scope record;
begin
  -- Legacy direct writers reach this trigger too. Take the same plan lock
  -- without waiting if they already hold a conflicting occurrence lock.
  for scope in select plan.household_id from public.recurring_bill_plans plan
    where plan.id in (previous_bill, next_bill) and plan.user_id = (select auth.uid()) order by plan.id for no key update nowait
  loop
    if exists (
      select 1 from public.current_reviewed_bill_payment_evidence(scope.household_id, null) active
      where (active.bill_id, active.nominal_date) in ((previous_bill, previous_date), (next_bill, next_date))
    ) then raise exception 'Remove the reviewed payment match before changing this due date.' using errcode = '40001'; end if;
  end loop;
  if tg_op = 'DELETE' then return old; end if;
  return new;
exception when lock_not_available then
  raise exception 'This due date changed. Review it again.' using errcode = '40001';
end;
$$;

create trigger guard_reviewed_bill_payment_occurrence
before insert or update or delete on public.recurring_bill_occurrences
for each row execute function public.guard_reviewed_bill_payment_occurrence();

create function public.list_reviewed_bill_payment_candidates(
  p_household_id uuid, p_bill_id uuid, p_nominal_date date, p_limit integer
)
returns table (
  bill_id uuid, nominal_date date, payment_id uuid, payment_date date, amount_cents bigint,
  plan_revision timestamptz, occurrence_revision timestamptz, payment_revision timestamptz,
  review_token text, payment_description text
)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if p_limit is null or p_limit not between 1 and 25 then
    raise exception 'Choose a page size between 1 and 25.' using errcode = '22023';
  end if;
  if p_nominal_date is null or p_nominal_date not between date '1900-01-01' and date '9999-12-31' then return; end if;

  return query
  with active as materialized (
    select * from public.current_reviewed_bill_payment_evidence(p_household_id, null)
  )
  select proof.*
  from public.family_bill_member(p_household_id) viewer
  join public.recurring_bill_plans plan on plan.id = p_bill_id
    and plan.user_id = viewer.user_id and plan.household_id = p_household_id
  join public.accounts account on account.id = plan.account_id
  left join public.recurring_bill_occurrences occurrence on occurrence.bill_id = plan.id and occurrence.nominal_date = p_nominal_date
  join public.transactions payment on payment.account_id = account.id and payment.household_id = p_household_id
    and payment.date between coalesce(occurrence.moved_date, p_nominal_date) - 7 and coalesce(occurrence.moved_date, p_nominal_date) + 7
  cross join lateral public.reviewed_bill_payment_evidence(
    plan, occurrence, account, payment, p_nominal_date, viewer.membership_token, viewer.timezone, false
  ) proof
  where p_nominal_date between date '1900-01-01' and date '9999-12-31'
    and coalesce(cardinality(occurrence.ignored_payment_ids), 0) < 20
    and not public.reviewed_bill_payment_other_claim(
      plan, payment, p_nominal_date, (statement_timestamp() at time zone viewer.timezone)::date
    )
    and not exists (select 1 from active claim where claim.payment_id = payment.id
      or (claim.bill_id = plan.id and claim.nominal_date = p_nominal_date))
  order by abs(payment.date - coalesce(occurrence.moved_date, p_nominal_date)), payment.date desc, payment.id
  limit p_limit;
end;
$$;

create function public.read_reviewed_bill_payment_matches(p_household_id uuid)
returns table (
  bill_id uuid, nominal_date date, payment_id uuid, payment_date date, amount_cents bigint,
  plan_revision timestamptz, occurrence_revision timestamptz, payment_revision timestamptz,
  review_token text, payment_description text
)
language sql stable security definer set search_path = ''
as $$
  select * from public.current_reviewed_bill_payment_evidence(p_household_id, null)
  order by bill_id, nominal_date;
$$;

create function public.save_reviewed_bill_payment_match(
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

revoke all on function public.reviewed_bill_payment_amount(public.recurring_bill_plans, date),
  public.reviewed_bill_payment_evidence(public.recurring_bill_plans, public.recurring_bill_occurrences, public.accounts, public.transactions, date, uuid, text, boolean),
  public.reviewed_bill_inference_payee(public.transactions),
  public.reviewed_bill_payment_other_claim(public.recurring_bill_plans, public.transactions, date, date),
  public.retire_reviewed_bill_payment_matches(), public.guard_reviewed_bill_payment_occurrence(),
  public.current_reviewed_bill_payment_evidence(uuid, uuid)
  from public, anon, authenticated, service_role;
revoke all on type public.reviewed_bill_payment_proof from public, anon, authenticated, service_role;

revoke all on function public.list_reviewed_bill_payment_candidates(uuid, uuid, date, integer),
  public.read_reviewed_bill_payment_matches(uuid),
  public.save_reviewed_bill_payment_match(uuid, uuid, date, timestamptz, timestamptz, uuid, timestamptz, text, boolean, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.list_reviewed_bill_payment_candidates(uuid, uuid, date, integer),
  public.read_reviewed_bill_payment_matches(uuid),
  public.save_reviewed_bill_payment_match(uuid, uuid, date, timestamptz, timestamptz, uuid, timestamptz, text, boolean, uuid)
  to authenticated;

-- A reminder prepared before a reviewed match must not survive final verification.
create or replace function public.confirm_bill_reminder_candidates(p_candidates jsonb)
returns table (plan_id uuid, nominal_date date, due_date date)
language sql stable security invoker set search_path = '' as $$
  with proposed as materialized (
    select * from jsonb_to_recordset(p_candidates) candidate(
      plan_id uuid, nominal_date date, due_date date, plan_revision timestamptz, occurrence_revision timestamptz, reporting_date date
    )
  ), statement_households as (
    select distinct plan.household_id
    from proposed candidate join public.recurring_bill_plans plan on plan.id = candidate.plan_id
    where plan.card_account_id is not null
  ), settled as materialized (
    select payment.bill_id from statement_households household
    cross join lateral public.read_card_statement_payment_matches(household.household_id) payment
  )
  select distinct candidate.plan_id, candidate.nominal_date, candidate.due_date
    from proposed candidate
    join public.recurring_bill_plans plan on plan.id = candidate.plan_id
    join public.profiles profile on profile.id = plan.user_id and profile.household_id = plan.household_id
    join public.households household on household.id = plan.household_id
    cross join lateral (select (now() at time zone household.timezone)::date as today,
      date_trunc('month', candidate.nominal_date)::date as due_month,
      extract(year from age(date_trunc('month', candidate.nominal_date), date_trunc('month', plan.anchor_date)))::integer * 12 +
      extract(month from age(date_trunc('month', candidate.nominal_date), date_trunc('month', plan.anchor_date)))::integer as elapsed_months
    ) reporting
    left join public.recurring_bill_occurrences occurrence on occurrence.bill_id = plan.id
      and occurrence.nominal_date = candidate.nominal_date
   where profile.id = (select auth.uid()) and (select public.financial_mfa_authorized())
     and plan.updated_at = candidate.plan_revision and plan.state = 'tracked'
     and (candidate.reporting_date is null or candidate.reporting_date = reporting.today)
     and candidate.due_date between reporting.today and reporting.today + 3
     and candidate.nominal_date >= plan.anchor_date
     and case plan.cadence
       when 'once' then candidate.nominal_date = plan.anchor_date
       when 'weekly' then (candidate.nominal_date - plan.anchor_date) % 7 = 0
       when 'biweekly' then (candidate.nominal_date - plan.anchor_date) % 14 = 0
       else reporting.elapsed_months % (case plan.cadence when 'monthly' then 1 when 'quarterly' then 3 else 12 end) = 0
         and candidate.nominal_date = case
           when plan.month_anchor_day is null or reporting.elapsed_months = 0
             then (plan.anchor_date + make_interval(months => reporting.elapsed_months))::date
           else least(reporting.due_month + (plan.month_anchor_day - 1),
             (reporting.due_month + interval '1 month - 1 day')::date)
           end
       end
     and (plan.account_id is null or exists (
       select 1 from public.accounts account
       where account.id = plan.account_id and account.household_id = plan.household_id
         and account.deleted_at is null and not account.is_hidden and account.merged_into_account_id is null
     ))
     and (plan.card_account_id is null or (
       candidate.nominal_date = plan.anchor_date and not exists (select 1 from settled where bill_id = plan.id)
     ))
     and not exists (
       select 1 from public.read_reviewed_bill_payment_matches(plan.household_id) reviewed
       where reviewed.bill_id = plan.id and reviewed.nominal_date = candidate.nominal_date
     )
     and occurrence.updated_at is not distinct from candidate.occurrence_revision
     and coalesce(occurrence.status, 'expected') = 'expected'
     and coalesce(occurrence.moved_date, candidate.nominal_date) = candidate.due_date
     and (plan.cancellation_effective_date is null
       or greatest(candidate.nominal_date, candidate.due_date) < plan.cancellation_effective_date)
     and exists (select 1 from public.notification_preferences preference
       where preference.user_id = profile.id and preference.notification_kind = 'bill-due' and preference.in_app_enabled);
$$;

revoke all on function public.confirm_bill_reminder_candidates(jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.confirm_bill_reminder_candidates(jsonb) to authenticated;

do $release$
declare rpc text;
begin
  foreach rpc in array array[
    'public.list_reviewed_bill_payment_candidates(uuid,uuid,date,integer)',
    'public.read_reviewed_bill_payment_matches(uuid)',
    'public.save_reviewed_bill_payment_match(uuid,uuid,date,timestamptz,timestamptz,uuid,timestamptz,text,boolean,uuid)',
    'public.confirm_bill_reminder_candidates(jsonb)'
  ] loop
    if not has_function_privilege('authenticated', rpc, 'EXECUTE') or has_function_privilege('anon', rpc, 'EXECUTE')
        or has_function_privilege('service_role', rpc, 'EXECUTE') then
      raise exception 'Could not verify reviewed bill payment permissions for %', rpc;
    end if;
  end loop;
  update mintea_deploy.backend set contract = '20261224070000', revision = null
  where singleton and contract = '20261224060000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;

notify pgrst, 'reload schema';
