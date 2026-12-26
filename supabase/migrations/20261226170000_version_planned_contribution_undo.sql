-- The legacy activity contract never offers Undo for a scheduled occurrence.
create function public.savings_contribution_can_reverse_v2(
  goal public.savings_goals, contribution public.savings_goal_contributions
)
returns boolean language sql stable set search_path = ''
as $$
  select contribution.reviewed_revision is not distinct from goal.revision
    and contribution.reversed_at is null
    and contribution.amount_cents <= goal.saved_cents
    and not exists (select 1 from public.savings_goal_account_links link where link.goal_id = goal.id);
$$;

create or replace function public.savings_contribution_can_reverse(
  goal public.savings_goals, contribution public.savings_goal_contributions
)
returns boolean language sql stable set search_path = ''
as $$
  select public.savings_contribution_can_reverse_v2(goal, contribution)
    and not exists (
      select 1 from public.savings_contribution_plan_entries entry where entry.contribution_id = contribution.id
    );
$$;

create function public.list_savings_contribution_activity_v2(
  p_household_id uuid, p_after_id uuid, p_limit integer, p_goal_id uuid
)
returns table (id uuid, goal_id uuid, amount_cents bigint, created_at timestamptz, reversed_at timestamptz,
  can_reverse boolean, due_on date)
language plpgsql stable security definer set search_path = ''
as $$
declare viewer uuid := auth.uid();
begin
  if viewer is null or not coalesce(public.financial_mfa_authorized(), false)
      or p_household_id is null or p_household_id is distinct from public.current_savings_household_id() then
    raise exception 'Verify your current savings workspace.' using errcode = '42501';
  end if;
  if p_limit is null or p_limit not between 1 and 500 then
    raise exception 'Choose a page size between 1 and 500.' using errcode = '22023';
  end if;

  return query
  select contribution.id, contribution.goal_id, contribution.amount_cents, contribution.created_at,
    contribution.reversed_at, public.savings_contribution_can_reverse_v2(goal, contribution), entry.due_on
  from public.savings_goal_contributions contribution
  join public.savings_goals goal on goal.id = contribution.goal_id
  left join public.savings_contribution_plan_entries entry on entry.contribution_id = contribution.id
  where goal.household_id = p_household_id and goal.owner_user_id = viewer
    and (p_goal_id is null or contribution.goal_id = p_goal_id)
    and (p_after_id is null or contribution.id > p_after_id)
  order by contribution.id
  limit p_limit;
end;
$$;

create function public.reverse_reviewed_savings_contribution_v2(
  p_household_id uuid, p_goal_id uuid, p_revision integer, p_contribution_id uuid, p_amount_cents bigint, p_due_on date
)
returns boolean language plpgsql security definer set search_path = ''
as $$
declare
  goal public.savings_goals := public.lock_savings_contribution_plan_goal(p_household_id, p_goal_id);
  contribution public.savings_goal_contributions;
  reviewed_due_on date;
  stale constant text := 'This contribution changed or can no longer be reversed. Review the current goal.';
begin
  select * into contribution from public.savings_goal_contributions
  where id = p_contribution_id and goal_id = goal.id;

  if not found or contribution.reviewed_revision is null
      or contribution.reviewed_revision is distinct from p_revision
      or contribution.amount_cents is distinct from p_amount_cents then
    raise exception '%', stale using errcode = '40001';
  end if;

  select entry.due_on into reviewed_due_on from public.savings_contribution_plan_entries entry
  where entry.contribution_id = contribution.id;
  if reviewed_due_on is distinct from p_due_on then
    raise exception '%', stale using errcode = '40001';
  end if;

  -- A retry still needs the same due date, including after a reversal commits.
  if contribution.reversed_at is not null then return true; end if;
  if not public.savings_contribution_can_reverse_v2(goal, contribution) then
    raise exception '%', stale using errcode = '40001';
  end if;

  update public.savings_goal_contributions
  set reversed_at = clock_timestamp(), unread = false
  where id = contribution.id;
  update public.savings_goals
  set saved_cents = saved_cents - contribution.amount_cents,
      revision = revision + 1, updated_at = statement_timestamp()
  where id = goal.id;
  return true;
end;
$$;

create or replace function public.reverse_reviewed_savings_contribution(
  p_household_id uuid, p_goal_id uuid, p_revision integer, p_contribution_id uuid, p_amount_cents bigint
)
returns boolean language plpgsql security definer set search_path = ''
as $$
begin
  return public.reverse_reviewed_savings_contribution_v2(
    p_household_id, p_goal_id, p_revision, p_contribution_id, p_amount_cents, null::date
  );
end;
$$;

revoke all on function public.savings_contribution_can_reverse(public.savings_goals, public.savings_goal_contributions),
  public.savings_contribution_can_reverse_v2(public.savings_goals, public.savings_goal_contributions),
  public.list_savings_contribution_activity_v2(uuid, uuid, integer, uuid),
  public.reverse_reviewed_savings_contribution(uuid, uuid, integer, uuid, bigint),
  public.reverse_reviewed_savings_contribution_v2(uuid, uuid, integer, uuid, bigint, date)
  from public, anon, authenticated, service_role;
grant execute on function public.list_savings_contribution_activity_v2(uuid, uuid, integer, uuid),
  public.reverse_reviewed_savings_contribution(uuid, uuid, integer, uuid, bigint),
  public.reverse_reviewed_savings_contribution_v2(uuid, uuid, integer, uuid, bigint, date)
  to authenticated;

do $release$
begin
  update mintea_deploy.backend set contract = '20261226170000', revision = null
    where singleton and contract = '20261226160000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
