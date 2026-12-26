-- Older writers and scheduled contributions do not create unread receipts.
alter table public.savings_goal_contributions
  add column unread boolean not null default false;

create unique index savings_one_unread_contribution_per_goal
  on public.savings_goal_contributions (goal_id) where unread;

create function public.record_reviewed_savings_contribution(
  p_household_id uuid, p_goal_id uuid, p_revision integer, p_amount_cents bigint, p_request_id text
)
returns setof public.savings_goals
language plpgsql
security definer
set search_path = ''
as $$
declare
  goal public.savings_goals := public.lock_savings_contribution_plan_goal(p_household_id, p_goal_id);
  already_recorded boolean;
begin
  if p_request_id is null or p_request_id !~ '^[a-zA-Z0-9-]{16,96}$' then
    raise exception 'Provide a valid contribution request.' using errcode = '22023';
  end if;

  -- The goal lock also serializes legacy and scheduled writes and receipt acknowledgements.
  select exists (
    select 1 from public.savings_goal_contributions contribution
    where contribution.goal_id = goal.id and contribution.request_id = p_request_id
  ) into already_recorded;
  if not already_recorded then
    if p_revision is distinct from goal.revision then
      raise exception 'This goal changed. Review the latest version.' using errcode = '40001';
    end if;
    if exists (
      select 1 from public.savings_goal_contributions contribution
      where contribution.goal_id = goal.id and contribution.unread
    ) then
      raise exception 'Review the recorded contribution before adding another.' using errcode = '55000';
    end if;
  end if;

  -- Reuse the existing amount check, idempotency rules, and manual tracking guard.
  select * into strict goal
  from public.record_savings_goal_contribution(goal.id, p_amount_cents, p_request_id);
  if not already_recorded then
    update public.savings_goal_contributions contribution set unread = true
    where contribution.goal_id = goal.id and contribution.request_id = p_request_id;
  end if;
  return next goal;
end;
$$;

create function public.list_unread_savings_contributions(p_household_id uuid)
returns table (id uuid, goal_id uuid, amount_cents bigint, created_at timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare viewer uuid := auth.uid();
begin
  if viewer is null or not coalesce(public.financial_mfa_authorized(), false)
      or p_household_id is null or p_household_id is distinct from public.current_savings_household_id() then
    raise exception 'Verify your current savings workspace.' using errcode = '42501';
  end if;

  return query
  select contribution.id, contribution.goal_id, contribution.amount_cents, contribution.created_at
  from public.savings_goal_contributions contribution
    join public.savings_goals goal on goal.id = contribution.goal_id
  where goal.household_id = p_household_id and goal.owner_user_id = viewer and contribution.unread
  order by contribution.created_at, contribution.id;
end;
$$;

create function public.acknowledge_savings_contribution(
  p_household_id uuid, p_goal_id uuid, p_contribution_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare goal public.savings_goals := public.lock_savings_contribution_plan_goal(p_household_id, p_goal_id);
begin
  update public.savings_goal_contributions contribution set unread = false
  where contribution.goal_id = goal.id and contribution.id = p_contribution_id and contribution.unread;
  if found then return true; end if;

  -- A lost acknowledgement response can be retried without clearing a newer receipt.
  return exists (
    select 1 from public.savings_goal_contributions contribution
    where contribution.goal_id = goal.id and contribution.id = p_contribution_id
  );
end;
$$;

revoke all on function public.record_reviewed_savings_contribution(uuid, uuid, integer, bigint, text),
  public.list_unread_savings_contributions(uuid), public.acknowledge_savings_contribution(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.record_reviewed_savings_contribution(uuid, uuid, integer, bigint, text),
  public.list_unread_savings_contributions(uuid), public.acknowledge_savings_contribution(uuid, uuid, uuid)
  to authenticated;

do $release$
declare rpc text;
begin
  foreach rpc in array array[
    'public.record_reviewed_savings_contribution(uuid,uuid,integer,bigint,text)',
    'public.list_unread_savings_contributions(uuid)',
    'public.acknowledge_savings_contribution(uuid,uuid,uuid)'
  ] loop
    if not has_function_privilege('authenticated', rpc, 'EXECUTE') or has_function_privilege('anon', rpc, 'EXECUTE')
      or has_function_privilege('service_role', rpc, 'EXECUTE') then
      raise exception 'Could not verify reviewed savings contribution permissions for %', rpc;
    end if;
  end loop;
  update mintea_deploy.backend set contract = '20261224020000', revision = null
    where singleton and contract = '20261223033000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
