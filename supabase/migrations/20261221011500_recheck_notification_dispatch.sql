-- Validate the reviewed occurrence and reporting day even if the inbox request
-- spans midnight or an account, payment, or schedule changes while loading.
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
         and candidate.nominal_date = (plan.anchor_date + make_interval(months => reporting.elapsed_months))::date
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

-- Scan opted-in recipients in stable pages. The dispatcher gets scope from
-- current profiles and membership, never from the scheduler request.
create function public.notification_dispatch_recipients(p_after_user_id uuid, p_limit integer)
returns table (user_id uuid, household_id uuid)
language sql stable security definer set search_path = '' as $$
  select profile.id, profile.household_id
  from public.profiles profile
  join public.household_members member on member.user_id = profile.id and member.household_id = profile.household_id
  where (p_after_user_id is null or profile.id > p_after_user_id)
    and exists (
      select 1 from public.notification_preferences preference
      where preference.user_id = profile.id and preference.email_enabled
        and preference.notification_kind in ('connection-health', 'budget', 'family-membership')
    )
  order by profile.id
  limit least(10, greatest(1, coalesce(p_limit, 10)));
$$;

-- An address, suppression, household, or quiet-hours edit during a claim must
-- take effect before provider handoff. Quiet hours pause the same delivery.
create function public.notification_dispatch_status(
  p_delivery_id uuid, p_recipient_user_id uuid, p_version integer, p_attempt integer, p_email text
)
returns text language sql stable security definer set search_path = '' as $$
  select coalesce((
    select case
      when preference.quiet_hours_start is null and preference.quiet_hours_end is null then 'ready'
      when preference.quiet_hours_start is null or preference.quiet_hours_end is null or zone.name is null then 'quiet'
      when preference.quiet_hours_start < preference.quiet_hours_end then
        case when local.time >= preference.quiet_hours_start and local.time < preference.quiet_hours_end then 'quiet' else 'ready' end
      else case when local.time >= preference.quiet_hours_start or local.time < preference.quiet_hours_end then 'quiet' else 'ready' end
    end
    from public.notification_deliveries delivery
    join public.notifications notice on notice.id = delivery.notification_id
    join public.profiles profile on profile.id = notice.recipient_user_id and profile.household_id = notice.household_id
    join auth.users recipient on recipient.id = profile.id
    join public.notification_preferences preference on preference.user_id = profile.id and preference.notification_kind = notice.notification_kind
    left join pg_catalog.pg_timezone_names zone on zone.name = preference.timezone
    cross join lateral (select (now() at time zone zone.name)::time as time) local
    where delivery.id = p_delivery_id and lower(recipient.email) = p_email
      and public.notification_delivery_is_current(p_delivery_id, p_recipient_user_id, p_version, p_attempt)
      and not exists (select 1 from public.notification_email_suppressions suppression where suppression.email = p_email)
  ), 'suppressed');
$$;

revoke all on function public.notification_dispatch_recipients(uuid, integer),
  public.notification_dispatch_status(uuid, uuid, integer, integer, text) from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.notification_dispatch_recipients(uuid, integer),
      public.notification_dispatch_status(uuid, uuid, integer, integer, text) to service_role;
  end if;
end;
$$;
