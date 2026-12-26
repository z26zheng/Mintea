-- Newly reviewed plan contributions use the same journal reversal as reviewed manual contributions.
create or replace function public.savings_contribution_can_reverse(
  goal public.savings_goals, contribution public.savings_goal_contributions
)
returns boolean language sql stable set search_path = ''
as $$
  select contribution.reviewed_revision is not distinct from goal.revision
    and contribution.reversed_at is null
    and contribution.amount_cents <= goal.saved_cents
    and not exists (select 1 from public.savings_goal_account_links link where link.goal_id = goal.id);
$$;

create or replace function public.read_savings_contribution_plan(p_household_id uuid, p_goal_id uuid, p_revision integer)
returns table (
  id uuid, cadence text, amount_cents bigint, first_due_on date, next_due_on date,
  reporting_date date, last_resolved_on date, due_count integer, recorded_count integer, linked boolean
)
language plpgsql stable security definer set search_path = '' as $$
declare
  reporting_today date;
begin
  if auth.uid() is null or not coalesce(public.financial_mfa_authorized(), false)
      or p_household_id is null
      or p_household_id is distinct from public.current_savings_household_id() then
    raise exception 'Verify your current savings workspace.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.savings_goals goal where goal.id = p_goal_id
      and goal.household_id = p_household_id and goal.owner_user_id = auth.uid()
      and goal.revision = p_revision) then
    raise exception 'This goal changed or is unavailable. Review the latest version.' using errcode = '40001';
  end if;
  select (statement_timestamp() at time zone household.timezone)::date into strict reporting_today
    from public.households household where household.id = p_household_id;

  return query
    select plan.id, plan.cadence, plan.amount_cents, plan.first_due_on, plan.next_due_on,
      reporting_today,
      (select max(entry.due_on) from public.savings_contribution_plan_entries entry where entry.goal_id = p_goal_id),
      case
        when plan.next_due_on is null or plan.next_due_on > reporting_today then 0
        when plan.cadence = 'monthly' then
          (extract(year from reporting_today)::integer - extract(year from plan.next_due_on)::integer) * 12
          + extract(month from reporting_today)::integer - extract(month from plan.next_due_on)::integer
          + (reporting_today >= public.savings_contribution_month_date(date_trunc('month', reporting_today)::date, plan.first_due_on))::integer
        else ((reporting_today - plan.next_due_on) / (case when plan.cadence = 'weekly' then 7 else 14 end)) + 1
      end,
      (select count(*)::integer from public.savings_contribution_plan_entries entry
        join public.savings_goal_contributions contribution on contribution.id = entry.contribution_id
        where entry.plan_id = plan.id and contribution.reversed_at is null),
      exists (select 1 from public.savings_goal_account_links link where link.goal_id = p_goal_id)
    from (values (p_goal_id)) as requested(goal_id)
    left join public.savings_contribution_plans plan on plan.goal_id = requested.goal_id;
end;
$$;

create or replace function public.resolve_savings_contribution_plan_occurrence(
  p_household_id uuid, p_goal_id uuid, p_revision integer, p_plan_id uuid,
  p_due_on date, p_amount_cents bigint, p_record boolean
)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  goal public.savings_goals := public.lock_savings_contribution_plan_goal(p_household_id, p_goal_id);
  plan public.savings_contribution_plans%rowtype;
  existing public.savings_contribution_plan_entries%rowtype;
  reporting_today date;
  next_date date;
  addition_id uuid;
begin
  -- The immutable decision identifies an exact retry, including after edits or replacement.
  -- Its journal entry carries the current effect of a record decision.
  select * into existing from public.savings_contribution_plan_entries
    where goal_id = goal.id and due_on = p_due_on;
  if found then
    if existing.plan_id is distinct from p_plan_id or existing.amount_cents is distinct from p_amount_cents
        or (existing.contribution_id is not null) is distinct from p_record then
      raise exception 'This occurrence was already reviewed. Check the updated plan.' using errcode = '40001';
    end if;
    if p_record and exists (
      select 1 from public.savings_goal_contributions contribution
      where contribution.id = existing.contribution_id and contribution.reversed_at is not null
    ) then
      raise exception 'This contribution was reversed.' using errcode = 'MT410';
    end if;
    return p_record;
  end if;
  if goal.revision is distinct from p_revision then
    raise exception 'This goal changed. Review the latest version.' using errcode = '40001';
  end if;
  if exists (select 1 from public.savings_goal_account_links link where link.goal_id = goal.id) then
    raise exception 'Switch to manual tracking to review a due contribution.' using errcode = '22023';
  end if;

  select * into plan from public.savings_contribution_plans where goal_id = goal.id;
  select (statement_timestamp() at time zone household.timezone)::date into strict reporting_today
    from public.households household where household.id = p_household_id;
  if plan.id is null or plan.id is distinct from p_plan_id or p_due_on is null or plan.next_due_on is distinct from p_due_on
      or plan.amount_cents is distinct from p_amount_cents or p_due_on > reporting_today or p_record is null then
    raise exception 'Review the amount and the next due date on the current plan.' using errcode = '40001';
  end if;

  if p_record then
    if p_amount_cents > 10000000000 - goal.saved_cents then
      raise exception 'The contribution exceeds the supported savings amount.' using errcode = '22023';
    end if;
    -- The goal lock keeps the resulting review revision exact.
    insert into public.savings_goal_contributions (goal_id, request_id, amount_cents, reviewed_revision)
      values (goal.id, gen_random_uuid()::text, p_amount_cents, goal.revision + 1) returning id into addition_id;
  end if;
  insert into public.savings_contribution_plan_entries (goal_id, plan_id, due_on, amount_cents, contribution_id)
    values (goal.id, plan.id, p_due_on, p_amount_cents, addition_id);
  next_date := case plan.cadence
    when 'weekly' then p_due_on + 7
    when 'biweekly' then p_due_on + 14
    else public.savings_contribution_month_date((date_trunc('month', p_due_on) + interval '1 month')::date, plan.first_due_on)
  end;
  update public.savings_contribution_plans set next_due_on = case when next_date <= date '9999-12-31' then next_date end
    where goal_id = goal.id;
  update public.savings_goals
    set saved_cents = saved_cents + case when p_record then p_amount_cents else 0 end,
      revision = revision + 1, updated_at = statement_timestamp()
    where id = goal.id;
  return p_record;
end;
$$;

-- Older projects can grant schema-wide routine access to the worker role by default.
-- Scope the two reader functions explicitly and keep the eligibility helper private.
revoke all on function public.savings_contribution_can_reverse(public.savings_goals, public.savings_goal_contributions),
  public.read_savings_contribution_plan(uuid, uuid, integer),
  public.resolve_savings_contribution_plan_occurrence(uuid, uuid, integer, uuid, date, bigint, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.read_savings_contribution_plan(uuid, uuid, integer),
  public.resolve_savings_contribution_plan_occurrence(uuid, uuid, integer, uuid, date, bigint, boolean)
  to authenticated;

do $release$
begin
  update mintea_deploy.backend set contract = '20261226075000', revision = null
    where singleton and contract = '20261226064500';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
