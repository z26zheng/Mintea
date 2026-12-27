-- Plans and occurrence decisions inherit their parent private goal's lifecycle.
-- Only a reviewed "record" decision writes a row in the existing savings journal.
create table public.savings_contribution_plans (
  goal_id uuid primary key references public.savings_goals(id) on delete cascade,
  id uuid not null unique default gen_random_uuid(),
  cadence text not null check (cadence in ('weekly', 'biweekly', 'monthly')),
  amount_cents bigint not null check (amount_cents between 1 and 10000000000),
  first_due_on date not null check (first_due_on between date '0001-01-01' and date '9999-12-31'),
  next_due_on date check (next_due_on between first_due_on and date '9999-12-31')
);

create table public.savings_contribution_plan_entries (
  goal_id uuid not null references public.savings_goals(id) on delete cascade,
  plan_id uuid not null,
  due_on date not null check (due_on between date '0001-01-01' and date '9999-12-31'),
  amount_cents bigint not null check (amount_cents between 1 and 10000000000),
  contribution_id uuid unique references public.savings_goal_contributions(id),
  resolved_at timestamptz not null default statement_timestamp(),
  primary key (goal_id, due_on)
);
create index savings_contribution_plan_entries_plan_idx on public.savings_contribution_plan_entries (plan_id);

alter table public.savings_contribution_plans enable row level security;
alter table public.savings_contribution_plan_entries enable row level security;

create policy savings_contribution_plans_read_owner on public.savings_contribution_plans
  for select to authenticated using (
    (select public.financial_mfa_authorized())
    and exists (select 1 from public.savings_goals goal where goal.id = savings_contribution_plans.goal_id
      and goal.owner_user_id = (select auth.uid())
      and goal.household_id = (select public.current_savings_household_id()))
  );
create policy savings_contribution_plan_entries_read_owner on public.savings_contribution_plan_entries
  for select to authenticated using (
    (select public.financial_mfa_authorized())
    and exists (select 1 from public.savings_goals goal where goal.id = savings_contribution_plan_entries.goal_id
      and goal.owner_user_id = (select auth.uid())
      and goal.household_id = (select public.current_savings_household_id()))
  );
revoke all on public.savings_contribution_plans, public.savings_contribution_plan_entries from public, anon, authenticated;
grant select (goal_id, cadence, amount_cents, first_due_on, next_due_on)
  on public.savings_contribution_plans to authenticated;
grant select (goal_id, due_on, amount_cents, contribution_id, resolved_at)
  on public.savings_contribution_plan_entries to authenticated;

-- Calculate each month from the original day, including the months after a clamp.
create function public.savings_contribution_month_date(p_month date, p_anchor date)
returns date language sql immutable strict set search_path = '' as $$
  select p_month + (least(extract(day from p_anchor)::integer,
    extract(day from (p_month + interval '1 month - 1 day'))::integer) - 1);
$$;

create function public.read_savings_contribution_plan(p_household_id uuid, p_goal_id uuid, p_revision integer)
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
        where entry.plan_id = plan.id and entry.contribution_id is not null),
      exists (select 1 from public.savings_goal_account_links link where link.goal_id = p_goal_id)
    from (values (p_goal_id)) as requested(goal_id)
    left join public.savings_contribution_plans plan on plan.goal_id = requested.goal_id;
end;
$$;

create function public.lock_savings_contribution_plan_goal(p_household_id uuid, p_goal_id uuid)
returns public.savings_goals
language plpgsql security definer set search_path = '' as $$
declare
  viewer uuid := auth.uid();
  goal public.savings_goals%rowtype;
begin
  if viewer is null or p_household_id is null or not coalesce(public.financial_mfa_authorized(), false) then
    raise exception 'Verify your current savings workspace.' using errcode = '42501';
  end if;
  -- Serialize with household changes, membership revocation, contribution, linking, edit and deletion.
  perform 1 from public.profiles profile where profile.id = viewer and profile.household_id = p_household_id for share;
  if not found then raise exception 'Verify your current savings workspace.' using errcode = '42501'; end if;
  perform 1 from public.household_members member where member.user_id = viewer and member.household_id = p_household_id for share;
  if not found then raise exception 'Verify your current savings workspace.' using errcode = '42501'; end if;
  select * into goal from public.savings_goals
    where id = p_goal_id and household_id = p_household_id and owner_user_id = viewer for update;
  if not found then
    raise exception 'This goal changed or is unavailable. Review the latest version.' using errcode = '40001';
  end if;
  return goal;
end;
$$;

create function public.save_savings_contribution_plan(
  p_household_id uuid, p_goal_id uuid, p_revision integer, p_cadence text, p_amount_cents bigint, p_first_due_on date
)
returns void language plpgsql security definer set search_path = '' as $$
declare
  goal public.savings_goals := public.lock_savings_contribution_plan_goal(p_household_id, p_goal_id);
  current_plan public.savings_contribution_plans%rowtype;
  last_due_on date;
begin
  if goal.revision is distinct from p_revision then
    raise exception 'This goal changed. Review the latest version.' using errcode = '40001';
  end if;
  if p_cadence is null and p_amount_cents is null and p_first_due_on is null then
    delete from public.savings_contribution_plans where goal_id = goal.id;
    if not found then return; end if;
  else
    if p_cadence is null or p_cadence not in ('weekly', 'biweekly', 'monthly')
        or p_amount_cents is null or p_amount_cents not between 1 and 10000000000
        or p_first_due_on is null or p_first_due_on not between date '0001-01-01' and date '9999-12-31' then
      raise exception 'Choose a cadence, a first date and a contribution greater than $0.' using errcode = '22023';
    end if;
    if exists (select 1 from public.savings_goal_account_links link where link.goal_id = goal.id) then
      raise exception 'Switch to manual tracking to set a contribution plan.' using errcode = '22023';
    end if;
    select * into current_plan from public.savings_contribution_plans where goal_id = goal.id;
    if (current_plan.cadence, current_plan.first_due_on) = (p_cadence, p_first_due_on) then
      if current_plan.amount_cents = p_amount_cents then return; end if;
      update public.savings_contribution_plans set amount_cents = p_amount_cents where goal_id = goal.id;
    else
      select max(entry.due_on) into last_due_on from public.savings_contribution_plan_entries entry where entry.goal_id = goal.id;
      if p_first_due_on <= last_due_on then
        raise exception 'Choose a first date after the last reviewed occurrence.' using errcode = '22023';
      end if;
      insert into public.savings_contribution_plans (goal_id, cadence, amount_cents, first_due_on, next_due_on)
        values (goal.id, p_cadence, p_amount_cents, p_first_due_on, p_first_due_on)
        on conflict (goal_id) do update set id = excluded.id, cadence = excluded.cadence,
          amount_cents = excluded.amount_cents, first_due_on = excluded.first_due_on, next_due_on = excluded.next_due_on;
    end if;
  end if;
  update public.savings_goals set revision = revision + 1, updated_at = statement_timestamp() where id = goal.id;
end;
$$;

create function public.resolve_savings_contribution_plan_occurrence(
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
  -- An acknowledged or ambiguous retry returns its original result, even after an
  -- unrelated goal edit or plan replacement. The decision itself is immutable.
  select * into existing from public.savings_contribution_plan_entries
    where goal_id = goal.id and due_on = p_due_on;
  if found then
    if existing.plan_id is distinct from p_plan_id or existing.amount_cents is distinct from p_amount_cents
        or (existing.contribution_id is not null) is distinct from p_record then
      raise exception 'This occurrence was already reviewed. Check the updated plan.' using errcode = '40001';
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
    insert into public.savings_goal_contributions (goal_id, request_id, amount_cents)
      values (goal.id, gen_random_uuid()::text, p_amount_cents) returning id into addition_id;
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

revoke all on function public.savings_contribution_month_date(date, date),
  public.lock_savings_contribution_plan_goal(uuid, uuid),
  public.read_savings_contribution_plan(uuid, uuid, integer),
  public.save_savings_contribution_plan(uuid, uuid, integer, text, bigint, date),
  public.resolve_savings_contribution_plan_occurrence(uuid, uuid, integer, uuid, date, bigint, boolean)
  from public, anon, authenticated;
grant execute on function public.read_savings_contribution_plan(uuid, uuid, integer),
  public.save_savings_contribution_plan(uuid, uuid, integer, text, bigint, date),
  public.resolve_savings_contribution_plan_occurrence(uuid, uuid, integer, uuid, date, bigint, boolean)
  to authenticated;
notify pgrst, 'reload schema';
