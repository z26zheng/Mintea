-- Keep monthly dates tied to their chosen day when a short month clips the
-- first due date. Existing plans continue to use their saved anchor date.
alter table public.recurring_bill_plans
  add column month_anchor_day smallint,
  add constraint recurring_bill_month_anchor_valid check (
    month_anchor_day is null or (
      month_anchor_day between 1 and 31 and cadence in ('monthly', 'quarterly', 'annual')
    )
  );

drop index public.recurring_bill_plans_unique_manual;
create unique index recurring_bill_plans_unique_manual
  on public.recurring_bill_plans (user_id, household_id,
    coalesce(account_id, '00000000-0000-0000-0000-000000000000'), lower(btrim(name)), currency,
    amount_cents, cadence, anchor_date, coalesce(month_anchor_day, extract(day from anchor_date)::smallint))
  where source_payment_id is null and card_account_id is null;

-- Older clients can change the cadence without sending the new field.
create function public.clear_unused_bill_month_anchor()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  new.month_anchor_day := null;
  return new;
end;
$$;
revoke all on function public.clear_unused_bill_month_anchor() from public, anon, authenticated;

create trigger clear_unused_bill_month_anchor
before update of cadence on public.recurring_bill_plans
for each row when (
  old.cadence is distinct from new.cadence and new.cadence in ('once', 'weekly', 'biweekly')
) execute function public.clear_unused_bill_month_anchor();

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
     and occurrence.updated_at is not distinct from candidate.occurrence_revision
     and coalesce(occurrence.status, 'expected') = 'expected'
     and coalesce(occurrence.moved_date, candidate.nominal_date) = candidate.due_date
     and (plan.cancellation_effective_date is null or candidate.due_date < plan.cancellation_effective_date)
     and exists (select 1 from public.notification_preferences preference
       where preference.user_id = profile.id and preference.notification_kind = 'bill-due' and preference.in_app_enabled);
$$;
