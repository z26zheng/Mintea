create or replace function public.save_savings_contribution_plan(
  p_household_id uuid, p_goal_id uuid, p_revision integer, p_cadence text, p_amount_cents bigint, p_first_due_on date
)
returns void language plpgsql security definer set search_path = '' as $$
declare
  goal public.savings_goals := public.lock_savings_contribution_plan_goal(p_household_id, p_goal_id);
  current_plan public.savings_contribution_plans%rowtype;
  last_due_on date;
  reporting_today date;
begin
  if goal.revision is distinct from p_revision then
    raise exception 'This goal changed. Review the latest version.' using errcode = '40001';
  end if;
  if p_cadence is null and p_amount_cents is null and p_first_due_on is null then
    -- An explicit stop cancels the open schedule. Reviewed decisions and
    -- journal contributions belong to the goal and remain available.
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
    if (current_plan.cadence, current_plan.first_due_on, current_plan.amount_cents)
        is not distinct from (p_cadence, p_first_due_on, p_amount_cents) then
      return;
    end if;
    if current_plan.next_due_on is not null then
      -- Read the current household day after waiting for the goal lock.
      select (clock_timestamp() at time zone household.timezone)::date into strict reporting_today
        from public.households household where household.id = goal.household_id;
      if current_plan.next_due_on <= reporting_today then
        raise exception 'Record or skip the due contributions before changing the plan.' using errcode = '55000';
      end if;
    end if;
    if (current_plan.cadence, current_plan.first_due_on) = (p_cadence, p_first_due_on) then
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

do $release$
begin
  update mintea_deploy.backend set contract = '20261225082000', revision = null
    where singleton and contract = '20261225081500';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
