-- Prices describe the schedule. A payment is matched again against the
-- visible ledger and its current occurrence marks on every read.
alter table public.recurring_bill_plans
  add column subscription_price_history jsonb not null default '[]'
    check (jsonb_typeof(subscription_price_history) = 'array');

create function public.recurring_bill_normalized_payee(p_name text)
returns text language sql immutable set search_path = '' as $$
  select lower(btrim(regexp_replace(normalize(p_name, NFKC), '[[:space:]]+', ' ', 'g')));
$$;

create function public.record_manual_subscription_price()
returns trigger language plpgsql security invoker set search_path = '' as $$
declare
  effective_from date;
begin
  if tg_op = 'INSERT' then
    new.subscription_price_history := '[]';
    return new;
  end if;

  if new.classification <> 'subscription' or new.source_payment_id is not null or new.account_id is null
    or new.card_account_id is not null
    or (new.user_id, new.household_id, new.account_id, new.currency, new.cadence, new.anchor_date,
        coalesce(new.month_anchor_day, extract(day from new.anchor_date)::smallint), new.classification,
        new.source_payment_id, new.card_account_id, public.recurring_bill_normalized_payee(new.name))
    is distinct from
       (old.user_id, old.household_id, old.account_id, old.currency, old.cadence, old.anchor_date,
        coalesce(old.month_anchor_day, extract(day from old.anchor_date)::smallint), old.classification,
        old.source_payment_id, old.card_account_id, public.recurring_bill_normalized_payee(old.name)) then
    new.subscription_price_history := '[]';
    return new;
  end if;

  -- The reviewed RPC can supply a nominal boundary from its validated charge.
  -- Clients can edit the amount directly but cannot write price history.
  if current_user not in ('anon', 'authenticated', 'service_role') then
    effective_from := (new.subscription_price_history ->> 'reviewed_effective_from')::date;
  end if;
  new.subscription_price_history := old.subscription_price_history;
  if new.amount_cents = old.amount_cents then return new; end if;
  if effective_from is null then
    select (statement_timestamp() at time zone household.timezone)::date
      into effective_from from public.households household where household.id = old.household_id;
  end if;

  if effective_from > coalesce((old.subscription_price_history -> -1 ->> 'before')::date, old.anchor_date) then
    new.subscription_price_history := old.subscription_price_history ||
      jsonb_build_array(jsonb_build_object('before', effective_from, 'amount_cents', old.amount_cents));
  end if;
  return new;
end;
$$;

create trigger record_manual_subscription_price
before insert or update on public.recurring_bill_plans
for each row execute function public.record_manual_subscription_price();

create function public.adopt_manual_subscription_price(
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

revoke all on function public.recurring_bill_normalized_payee(text) from public, anon;
grant execute on function public.recurring_bill_normalized_payee(text) to authenticated, service_role;
revoke all on function public.record_manual_subscription_price() from public, anon, authenticated;
revoke all on function public.adopt_manual_subscription_price(uuid, uuid, timestamptz, date, date, date, uuid, date, bigint)
  from public, anon, service_role;
grant execute on function public.adopt_manual_subscription_price(uuid, uuid, timestamptz, date, date, date, uuid, date, bigint)
  to authenticated;
