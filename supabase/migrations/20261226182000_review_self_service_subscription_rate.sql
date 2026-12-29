-- A reader's provider-confirmed rate is separate from scheduling and the ledger.
-- Retain only the request identity so a delayed replay cannot recreate a removed rate.
create table public.subscription_rate_review_requests (
  id uuid not null,
  reader_id uuid not null references auth.users(id) on delete cascade,
  primary key (reader_id, id)
);
alter table public.subscription_rate_review_requests enable row level security;
create policy financial_mfa_gate on public.subscription_rate_review_requests as restrictive for all to authenticated
  using ((select public.financial_mfa_authorized())) with check ((select public.financial_mfa_authorized()));
revoke all on public.subscription_rate_review_requests from public, anon, authenticated, service_role;

create table public.subscription_rate_reviews (
  id uuid primary key,
  bill_id uuid not null unique references public.recurring_bill_plans(id) on delete cascade,
  household_id uuid not null,
  reader_id uuid not null references auth.users(id) on delete cascade,
  membership_token uuid not null,
  account_id uuid not null references public.accounts(id) on delete cascade,
  plan_revision timestamptz not null,
  baseline_cents bigint not null check (baseline_cents between 1 and 1000000000000),
  confirmed_cents bigint not null check (confirmed_cents between 1 and 1000000000000),
  first_charge_on date not null check (first_charge_on between date '1900-01-01' and date '9999-12-31'),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  cadence text not null check (cadence in ('weekly', 'biweekly', 'monthly', 'quarterly', 'annual')),
  comparable boolean not null,
  plan_changed boolean not null default false,
  evidence_invalidated boolean not null default false,
  revision integer not null default 1,
  payment_id uuid unique,
  payment_revision timestamptz,
  foreign key (household_id, reader_id) references public.household_members(household_id, user_id) on delete cascade,
  check ((payment_id is null) = (payment_revision is null))
);

create index subscription_rate_reviews_member_idx on public.subscription_rate_reviews(reader_id, household_id);
create index subscription_rate_reviews_account_idx on public.subscription_rate_reviews(account_id);
alter table public.subscription_rate_reviews enable row level security;
create policy financial_mfa_gate on public.subscription_rate_reviews as restrictive for all to authenticated
  using ((select public.financial_mfa_authorized())) with check ((select public.financial_mfa_authorized()));
revoke all on public.subscription_rate_reviews from public, anon, authenticated, service_role;

-- Due date marks and review flags can advance the plan timestamp without changing the rate terms.
create function public.invalidate_subscription_rate_plan()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if (old.household_id, old.user_id) is distinct from (new.household_id, new.user_id) then
    delete from public.subscription_rate_reviews where bill_id = old.id;
  else
    update public.subscription_rate_reviews set plan_changed = true,
      evidence_invalidated = evidence_invalidated or payment_id is not null,
      payment_id = null, payment_revision = null, revision = revision + 1
      where bill_id = old.id and not plan_changed;
  end if;
  return null;
end;
$$;

create trigger invalidate_subscription_rate_plan
after update on public.recurring_bill_plans for each row
when ((old.household_id, old.user_id, old.account_id, old.name, old.amount_cents, old.currency, old.cadence,
    old.anchor_date, old.month_anchor_day, old.state, old.classification, old.cancellation_effective_date,
    old.cancellation_payee_key, old.subscription_price_history, old.source_payment_id, old.evidence_ids, old.card_account_id)
  is distinct from
  (new.household_id, new.user_id, new.account_id, new.name, new.amount_cents, new.currency, new.cadence,
    new.anchor_date, new.month_anchor_day, new.state, new.classification, new.cancellation_effective_date,
    new.cancellation_payee_key, new.subscription_price_history, new.source_payment_id, new.evidence_ids, new.card_account_id))
execute function public.invalidate_subscription_rate_plan();

create function public.invalidate_subscription_rate_payment()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update public.subscription_rate_reviews set evidence_invalidated = evidence_invalidated or payment_id is not null,
    payment_id = null, payment_revision = null, revision = revision + 1 where account_id = old.id;
  return null;
end;
$$;

create trigger invalidate_subscription_rate_payment
after update on public.accounts for each row when (
  (old.visibility, old.owner_user_id, old.household_id, old.is_hidden, old.deleted_at, old.merged_into_account_id, old.type, old.currency)
  is distinct from
  (new.visibility, new.owner_user_id, new.household_id, new.is_hidden, new.deleted_at, new.merged_into_account_id, new.type, new.currency)
) execute function public.invalidate_subscription_rate_payment();

create function public.invalidate_subscription_rate_debit()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update public.subscription_rate_reviews set evidence_invalidated = true,
    payment_id = null, payment_revision = null, revision = revision + 1
    where payment_id = old.id and payment_revision = old.updated_at;
  return null;
end;
$$;

create trigger invalidate_updated_subscription_rate_debit
after update on public.transactions for each row when (old.updated_at is distinct from new.updated_at)
execute function public.invalidate_subscription_rate_debit();
create trigger invalidate_deleted_subscription_rate_debit
after delete on public.transactions for each row execute function public.invalidate_subscription_rate_debit();

create function public.lock_subscription_rate_member(p_household_id uuid)
returns table (user_id uuid, membership_token uuid, timezone text)
language plpgsql set search_path = '' as $$
begin
  perform public.lock_family_bill_member(p_household_id);
  -- Role edits lock membership first, then the household. Fail promptly if one is already in flight.
  return query select viewer.user_id, viewer.membership_token, viewer.timezone
  from public.family_bill_member(p_household_id) viewer
  join public.household_members member on member.household_id = p_household_id
    and member.user_id = viewer.user_id and member.membership_token = viewer.membership_token
  for share of member nowait;
  if not found then raise exception 'Verify your current Bills workspace.' using errcode = '42501'; end if;
end;
$$;

create function public.subscription_rate_plan_is_private(plan public.recurring_bill_plans, funding public.accounts)
returns boolean language sql stable set search_path = '' as $$
  select coalesce(plan.state = 'tracked' and plan.classification = 'subscription' and plan.cadence <> 'once'
    and plan.cancellation_effective_date is null and plan.card_account_id is null
    and funding.id = plan.account_id and funding.household_id = plan.household_id and funding.owner_user_id = plan.user_id
    and funding.visibility = 'private' and not funding.is_hidden and funding.deleted_at is null
    and funding.merged_into_account_id is null and funding.type <> 'real_estate'
    and upper(btrim(funding.currency)) = plan.currency, false);
$$;

create function public.subscription_rate_payment_is_eligible(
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

create function public.subscription_rate_debit_has_current_claim(
  review public.subscription_rate_reviews, payment public.transactions, reporting_day date
)
returns boolean language sql stable set search_path = '' as $$
  select exists (
    select 1 from public.subscription_rate_reviews other
    join public.recurring_bill_plans plan on plan.id = other.bill_id and plan.account_id = review.account_id
      and plan.user_id = review.reader_id and plan.household_id = review.household_id
    join public.accounts funding on funding.id = review.account_id and public.subscription_rate_plan_is_private(plan, funding)
    where other.id <> review.id and other.household_id = review.household_id and other.reader_id = review.reader_id
      and other.account_id = review.account_id and other.membership_token = review.membership_token and not other.plan_changed
      and other.payment_id = payment.id and other.payment_revision = payment.updated_at
      and public.subscription_rate_payment_is_eligible(other, plan, payment, reporting_day)
  );
$$;

create function public.subscription_rate_payment_has_duplicate(
  review public.subscription_rate_reviews, plan public.recurring_bill_plans, payment public.transactions, reporting_day date
)
returns boolean language sql stable set search_path = '' as $$
  select exists (
    select 1 from public.transactions other
    where other.id <> payment.id and other.account_id = payment.account_id and other.household_id = payment.household_id
      and other.date = payment.date and other.amount_cents = payment.amount_cents
      and left(other.description, 240) is not distinct from left(payment.description, 240)
      and public.subscription_rate_payment_is_eligible(review, plan, other, reporting_day)
      and not public.subscription_rate_debit_has_current_claim(review, other, reporting_day)
  );
$$;

create function public.read_subscription_rate_reviews(p_household_id uuid)
returns table (
  id uuid, bill_id uuid, plan_revision timestamptz, baseline_cents bigint, confirmed_cents bigint, first_charge_on date,
  currency text, cadence text, comparable boolean, revision integer, current boolean, evidence_needs_review boolean,
  payment_id uuid, payment_date date, payment_cents bigint, payment_revision timestamptz
)
language sql stable security definer set search_path = '' as $$
  select review.id, review.bill_id, case when verified.current then plan.updated_at else review.plan_revision end,
    review.baseline_cents, review.confirmed_cents, review.first_charge_on,
    review.currency, review.cadence, review.comparable, review.revision, verified.current,
    review.evidence_invalidated or (review.payment_id is not null and evidence.id is null),
    evidence.id, evidence.date, -evidence.amount_cents, evidence.updated_at
  from public.family_bill_member(p_household_id) viewer
  join public.subscription_rate_reviews review on review.household_id = p_household_id and review.reader_id = viewer.user_id
  join public.recurring_bill_plans plan on plan.id = review.bill_id and plan.user_id = viewer.user_id and plan.household_id = p_household_id
  left join public.accounts funding on funding.id = plan.account_id
  cross join lateral (select review.membership_token = viewer.membership_token and not review.plan_changed
    and public.subscription_rate_plan_is_private(plan, funding) as current,
    (statement_timestamp() at time zone viewer.timezone)::date as reporting_day) verified
  left join public.transactions evidence on verified.current and evidence.id = review.payment_id
    and evidence.updated_at = review.payment_revision
    and public.subscription_rate_payment_is_eligible(review, plan, evidence, verified.reporting_day)
    and not public.subscription_rate_payment_has_duplicate(review, plan, evidence, verified.reporting_day)
  order by review.id;
$$;

create function public.list_subscription_rate_review_payments(p_household_id uuid, p_review_id uuid, p_revision integer)
returns table (payment_id uuid, payment_revision timestamptz, payment_date date, payment_cents bigint, description text)
language sql stable security definer set search_path = '' as $$
  select payment.id, payment.updated_at, payment.date, -payment.amount_cents, left(payment.description, 240)
  from public.family_bill_member(p_household_id) viewer
  join public.subscription_rate_reviews review on review.id = p_review_id and review.revision = p_revision
    and review.household_id = p_household_id and review.reader_id = viewer.user_id and review.membership_token = viewer.membership_token
    and not review.plan_changed
  join public.recurring_bill_plans plan on plan.id = review.bill_id and plan.user_id = viewer.user_id
    and plan.household_id = p_household_id
  join public.accounts funding on funding.id = review.account_id and public.subscription_rate_plan_is_private(plan, funding)
  join public.transactions payment on payment.account_id = review.account_id and payment.household_id = review.household_id
    and payment.date between review.first_charge_on - 5 and review.first_charge_on + 5
    and public.subscription_rate_payment_is_eligible(review, plan, payment, (statement_timestamp() at time zone viewer.timezone)::date)
    and not public.subscription_rate_debit_has_current_claim(review, payment, (statement_timestamp() at time zone viewer.timezone)::date)
  order by payment.date, payment.id limit 26;
$$;

create function public.create_subscription_rate_review(
  p_household_id uuid, p_bill_id uuid, p_plan_revision timestamptz, p_currency text, p_review_id uuid,
  p_confirmed_cents bigint, p_first_charge_on date, p_comparable boolean
)
returns void language plpgsql security definer set search_path = '' as $$
declare
  viewer record;
  plan public.recurring_bill_plans;
  funding public.accounts;
  reporting_day date;
begin
  select * into viewer from public.lock_subscription_rate_member(p_household_id);
  reporting_day := (statement_timestamp() at time zone viewer.timezone)::date;
  select bill.* into plan from public.recurring_bill_plans bill
    where bill.id = p_bill_id and bill.user_id = viewer.user_id and bill.household_id = p_household_id for update;
  select account.* into funding from public.accounts account where account.id = plan.account_id for share nowait;
  if not public.subscription_rate_plan_is_private(plan, funding) or plan.updated_at is distinct from p_plan_revision
    or plan.currency is distinct from p_currency then
    raise exception 'This subscription changed. Review its current schedule.' using errcode = '40001';
  end if;
  if p_review_id is null or p_confirmed_cents is null or p_confirmed_cents not between 1 and 1000000000000
    or p_first_charge_on is null or p_first_charge_on not between greatest(plan.anchor_date, reporting_day - 7) and reporting_day + 366
    or p_comparable is null then
    raise exception 'Check the confirmed rate and first billing date.' using errcode = '22023';
  end if;
  if exists (select 1 from public.subscription_rate_reviews review where review.bill_id = plan.id) then
    raise exception 'A rate review already exists for this subscription.' using errcode = '40001';
  end if;
  insert into public.subscription_rate_review_requests (id, reader_id) values (p_review_id, viewer.user_id);
  insert into public.subscription_rate_reviews (id, bill_id, household_id, reader_id, membership_token, account_id,
    plan_revision, baseline_cents, confirmed_cents, first_charge_on, currency, cadence, comparable)
  values (p_review_id, plan.id, p_household_id, viewer.user_id, viewer.membership_token, funding.id,
    plan.updated_at, plan.amount_cents, p_confirmed_cents, p_first_charge_on, plan.currency, plan.cadence, p_comparable);
end;
$$;

create function public.confirm_subscription_rate_review_payment(
  p_household_id uuid, p_review_id uuid, p_revision integer, p_payment_id uuid, p_payment_revision timestamptz
)
returns void language plpgsql security definer set search_path = '' as $$
declare
  viewer record;
  review public.subscription_rate_reviews;
  plan public.recurring_bill_plans;
  funding public.accounts;
  payment public.transactions;
  reporting_day date;
  stale constant text := 'The saved rate or payment changed. Check again before confirming.';
begin
  select * into viewer from public.family_bill_member(p_household_id);
  if not found then raise exception 'Verify your current Bills workspace.' using errcode = '42501'; end if;
  -- Serialize with ordinary explicit payment reviews by the same reader.
  perform pg_advisory_xact_lock(hashtextextended('reviewed bill payment:' || viewer.user_id::text, 0));
  select * into viewer from public.lock_subscription_rate_member(p_household_id);
  reporting_day := (statement_timestamp() at time zone viewer.timezone)::date;
  select saved.* into review from public.subscription_rate_reviews saved
    where saved.id = p_review_id and saved.household_id = p_household_id and saved.reader_id = viewer.user_id
      and saved.membership_token = viewer.membership_token and saved.revision = p_revision and not saved.plan_changed;
  if not found then raise exception '%', stale using errcode = '40001'; end if;
  select bill.* into plan from public.recurring_bill_plans bill where bill.id = review.bill_id
    and bill.user_id = viewer.user_id and bill.household_id = p_household_id for share;
  select account.* into funding from public.accounts account where account.id = review.account_id for share nowait;
  select debit.* into payment from public.transactions debit where debit.id = p_payment_id and debit.account_id = review.account_id
    and debit.household_id = review.household_id for share nowait;
  if payment.category_id is not null then
    perform 1 from public.categories category join public.category_groups category_group on category_group.id = category.group_id
      where category.id = payment.category_id for share of category, category_group nowait;
  end if;
  if not public.subscription_rate_plan_is_private(plan, funding) or payment.id is null
    or payment.updated_at is distinct from p_payment_revision
    or not coalesce(public.subscription_rate_payment_is_eligible(review, plan, payment, reporting_day), false)
    or public.subscription_rate_debit_has_current_claim(review, payment, reporting_day) then
    raise exception '%', stale using errcode = '40001';
  end if;
  if public.subscription_rate_payment_has_duplicate(review, plan, payment, reporting_day) then
    raise exception 'More than one eligible charge has the same date, amount and description.' using errcode = '40001';
  end if;
  -- Catalog or matching changes can stale a claim without touching its payment revision.
  -- Reclaim only from this reader's same private account, never from another account or member.
  update public.subscription_rate_reviews other set evidence_invalidated = true,
    payment_id = null, payment_revision = null, revision = revision + 1
    where other.id <> review.id and other.household_id = review.household_id and other.reader_id = review.reader_id
      and other.account_id = review.account_id and other.payment_id = payment.id;
  update public.subscription_rate_reviews set payment_id = payment.id, payment_revision = payment.updated_at,
    evidence_invalidated = false, revision = revision + 1 where id = review.id and revision = p_revision and not plan_changed;
  if not found then raise exception '%', stale using errcode = '40001'; end if;
end;
$$;

create function public.remove_subscription_rate_review(p_household_id uuid, p_review_id uuid, p_revision integer)
returns void language plpgsql security definer set search_path = '' as $$
declare
  viewer record;
begin
  select * into viewer from public.lock_subscription_rate_member(p_household_id);
  -- A reader can always remove their own record, even when its payment, schedule or account is no longer readable.
  delete from public.subscription_rate_reviews review
    where review.id = p_review_id and review.household_id = p_household_id and review.reader_id = viewer.user_id
      and review.revision = p_revision;
  if not found then raise exception 'The saved rate changed. Check again before removing it.' using errcode = '40001'; end if;
end;
$$;

create function public.finish_subscription_rate_review_create(p_household_id uuid, p_review_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  -- The same household lock orders this status check after a running create.
  -- Reserve any missing request ID so a later arrival cannot recreate the review.
  insert into public.subscription_rate_review_requests (id, reader_id)
    select p_review_id, viewer.user_id from public.lock_subscription_rate_member(p_household_id) viewer
    on conflict (reader_id, id) do nothing;
end;
$$;

revoke all on function public.invalidate_subscription_rate_plan(), public.invalidate_subscription_rate_payment(),
  public.invalidate_subscription_rate_debit(), public.lock_subscription_rate_member(uuid),
  public.subscription_rate_plan_is_private(public.recurring_bill_plans, public.accounts),
  public.subscription_rate_debit_has_current_claim(public.subscription_rate_reviews, public.transactions, date),
  public.subscription_rate_payment_is_eligible(public.subscription_rate_reviews, public.recurring_bill_plans, public.transactions, date),
  public.subscription_rate_payment_has_duplicate(public.subscription_rate_reviews, public.recurring_bill_plans, public.transactions, date)
  from public, anon, authenticated, service_role;
revoke all on function public.read_subscription_rate_reviews(uuid), public.list_subscription_rate_review_payments(uuid, uuid, integer),
  public.create_subscription_rate_review(uuid, uuid, timestamptz, text, uuid, bigint, date, boolean),
  public.confirm_subscription_rate_review_payment(uuid, uuid, integer, uuid, timestamptz),
  public.remove_subscription_rate_review(uuid, uuid, integer), public.finish_subscription_rate_review_create(uuid, uuid)
  from public, anon, service_role;
grant execute on function public.read_subscription_rate_reviews(uuid), public.list_subscription_rate_review_payments(uuid, uuid, integer),
  public.create_subscription_rate_review(uuid, uuid, timestamptz, text, uuid, bigint, date, boolean),
  public.confirm_subscription_rate_review_payment(uuid, uuid, integer, uuid, timestamptz),
  public.remove_subscription_rate_review(uuid, uuid, integer), public.finish_subscription_rate_review_create(uuid, uuid) to authenticated;

do $release$
begin
  update mintea_deploy.backend set contract = '20261226182000', revision = null
    where singleton and contract = '20261226173000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';

-- Require the same transfer exclusions when adopting an inferred subscription price.
create or replace function public.adopt_manual_subscription_price(
  p_household_id uuid, p_bill_id uuid, p_plan_revision timestamptz, p_nominal_date date,
  p_due_date date, p_reporting_date date, p_payment_id uuid, p_payment_date date, p_amount_cents bigint
)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  bill public.recurring_bill_plans%rowtype;
  mark public.recurring_bill_occurrences%rowtype;
  reporting_day date;
  elapsed_months integer;
  due_month date;
begin
  if not (select public.financial_mfa_authorized()) then return false; end if;
  select (statement_timestamp() at time zone household.timezone)::date into reporting_day
    from public.households household join public.profiles profile on profile.household_id = household.id
    join public.household_members member on member.household_id = household.id and member.user_id = profile.id
    where household.id = p_household_id and profile.id = (select auth.uid())
    for share of household, profile, member;
  if not found or reporting_day is distinct from p_reporting_date then return false; end if;

  select plan.* into bill from public.recurring_bill_plans plan
    join public.accounts account on account.id = plan.account_id and account.household_id = plan.household_id
    where plan.id = p_bill_id and plan.household_id = p_household_id and plan.user_id = (select auth.uid())
      and plan.updated_at = p_plan_revision and plan.state = 'tracked'
      and plan.classification = 'subscription' and plan.source_payment_id is null and plan.card_account_id is null
      and account.id in (select public.current_visible_account_ids())
      and account.deleted_at is null and not account.is_hidden and account.merged_into_account_id is null
    for update of plan for share of account;
  if not found or p_nominal_date is null or p_due_date is null or p_payment_date is null or p_amount_cents is null
    or p_nominal_date not between '1900-01-01' and '9999-12-31'
    or p_due_date not between '1900-01-01' and '9999-12-31'
    or p_payment_date not between '1900-01-01' and '9999-12-31'
    or p_nominal_date < coalesce((bill.subscription_price_history -> -1 ->> 'before')::date, bill.anchor_date)
    or p_amount_cents not between 1 and 1000000000000 or p_amount_cents = bill.amount_cents
    or p_payment_date > reporting_day then return false; end if;

  due_month := date_trunc('month', p_nominal_date)::date;
  elapsed_months := (extract(year from p_nominal_date)::int - extract(year from bill.anchor_date)::int) * 12
    + extract(month from p_nominal_date)::int - extract(month from bill.anchor_date)::int;
  if not (case bill.cadence
    when 'weekly' then (p_nominal_date - bill.anchor_date) % 7 = 0
    when 'biweekly' then (p_nominal_date - bill.anchor_date) % 14 = 0
    else elapsed_months % (case bill.cadence when 'monthly' then 1 when 'quarterly' then 3 else 12 end) = 0
      and p_nominal_date = case when bill.month_anchor_day is null or elapsed_months = 0
        then (bill.anchor_date + make_interval(months => elapsed_months))::date
        else least(due_month + (bill.month_anchor_day - 1), (due_month + interval '1 month - 1 day')::date)
      end
  end) then return false; end if;

  select * into mark from public.recurring_bill_occurrences
    where bill_id = bill.id and nominal_date = p_nominal_date;
  if coalesce(mark.status, 'expected') <> 'expected' or p_payment_id = any(mark.ignored_payment_ids)
    or coalesce(mark.moved_date, p_nominal_date) <> p_due_date
    or (bill.cancellation_effective_date is not null and p_due_date >= bill.cancellation_effective_date)
    or abs(p_payment_date - p_due_date) >
      (case bill.cadence when 'weekly' then 1 when 'biweekly' then 2 when 'monthly' then 4 else 5 end)
  then return false; end if;

  perform 1 from public.transactions payment
    left join public.merchants merchant on merchant.id = payment.merchant_id and merchant.account_id = bill.account_id
    cross join lateral (select public.recurring_bill_normalized_payee(
      coalesce(merchant.name, nullif(btrim(payment.original_description), ''), payment.description)
    ) as name) payee
    where payment.id = p_payment_id and payment.household_id = bill.household_id and payment.account_id = bill.account_id
      and payment.date = p_payment_date and payment.amount_cents = -p_amount_cents and payment.currency = bill.currency
      and payment.deleted_at is null and not payment.is_pending and not payment.is_hidden
      and payment.parent_id is null and not payment.has_splits and payment.transfer_pair_id is null
      and coalesce(payment.plaid_category->>'primary', '') not in ('TRANSFER_IN', 'TRANSFER_OUT')
      and coalesce(payment.plaid_category->>'detailed', '') <> 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT'
      and (payment.category_id is null or exists (
        select 1 from public.categories category join public.category_groups category_group on category_group.id = category.group_id
        where category.id = payment.category_id and category.household_id = bill.household_id and category_group.type = 'expense'
      ))
      and case when bill.cancellation_payee_key is null then payee.name = public.recurring_bill_normalized_payee(bill.name)
        else coalesce(payment.merchant_id::text, payee.name) = bill.cancellation_payee_key end
    for share of payment;
  if not found then return false; end if;

  update public.recurring_bill_plans set amount_cents = p_amount_cents,
    subscription_price_history = jsonb_build_object('reviewed_effective_from', p_nominal_date)
    where id = bill.id;
  return true;
end;
$$;
