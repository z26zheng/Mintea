-- A refreshed next due date cannot distinguish a deposit, a skip and a reversal.
-- Check the original decision and the journal under the refreshed goal revision.
create function public.check_savings_contribution_plan_occurrence(
  p_reader_id uuid, p_household_id uuid, p_goal_id uuid, p_revision integer,
  p_plan_id uuid, p_due_on date, p_amount_cents bigint
)
returns text language plpgsql stable security definer set search_path = ''
as $$
declare
  viewer uuid := auth.uid();
  decision public.savings_contribution_plan_entries%rowtype;
  undone boolean;
begin
  if viewer is null or viewer is distinct from p_reader_id
      or not coalesce(public.financial_mfa_authorized(), false)
      or p_household_id is null or p_household_id is distinct from public.current_savings_household_id() then
    raise exception 'Verify your current savings workspace.' using errcode = '42501';
  end if;
  if p_plan_id is null or p_due_on is null or p_due_on not between date '0001-01-01' and date '9999-12-31'
      or p_amount_cents is null or p_amount_cents not between 1 and 10000000000 then
    raise exception 'Review a planned date and amount.' using errcode = '22023';
  end if;
  if not exists (
    select from public.savings_goals goal
    where goal.id = p_goal_id and goal.household_id = p_household_id and goal.owner_user_id = viewer
      and goal.revision = p_revision
  ) then
    raise exception 'Review the latest goal before checking this date.' using errcode = '40001';
  end if;

  select * into decision from public.savings_contribution_plan_entries
    where goal_id = p_goal_id and due_on = p_due_on;
  if not found then
    if exists (select from public.savings_contribution_plans plan
        where plan.goal_id = p_goal_id and plan.id = p_plan_id and plan.next_due_on = p_due_on
          and plan.amount_cents = p_amount_cents) then
      return 'open';
    end if;
    return 'changed';
  end if;
  if decision.plan_id is distinct from p_plan_id or decision.amount_cents is distinct from p_amount_cents then
    return 'changed';
  end if;
  if decision.contribution_id is null then return 'skipped'; end if;

  select entry.reversed_at is not null into undone from public.savings_goal_contributions entry
    where entry.id = decision.contribution_id and entry.goal_id = p_goal_id and entry.amount_cents = p_amount_cents;
  if not found then
    raise exception 'Could not verify the contribution journal.' using errcode = '40001';
  end if;
  return case when undone then 'reversed' else 'recorded' end;
end;
$$;

revoke all on function public.check_savings_contribution_plan_occurrence(uuid,uuid,uuid,integer,uuid,date,bigint)
  from public, anon, authenticated, service_role;
grant execute on function public.check_savings_contribution_plan_occurrence(uuid,uuid,uuid,integer,uuid,date,bigint)
  to authenticated;

do $release$
begin
  update mintea_deploy.backend set contract = '20261226173000', revision = null
    where singleton and contract = '20261226172100';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
