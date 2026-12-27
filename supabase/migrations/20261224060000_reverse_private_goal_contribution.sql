-- Preserve the original request and journal row after reversing its balance effect.
-- Only a new reviewed manual write can establish the revision needed for reversal.
alter table public.savings_goal_contributions
  add column reviewed_revision integer check (reviewed_revision >= 2),
  add column reversed_at timestamptz,
  add constraint savings_contribution_reversal_requires_review
    check (reversed_at is null or (reviewed_revision is not null and not unread));

create function public.savings_contribution_can_reverse(
  goal public.savings_goals, contribution public.savings_goal_contributions
)
returns boolean language sql stable set search_path = ''
as $$
  select contribution.reviewed_revision is not distinct from goal.revision
    and contribution.reversed_at is null
    and contribution.amount_cents <= goal.saved_cents
    and not exists (select 1 from public.savings_goal_account_links link where link.goal_id = goal.id)
    and not exists (
      select 1 from public.savings_contribution_plan_entries entry where entry.contribution_id = contribution.id
    );
$$;

create function public.list_savings_contribution_activity(
  p_household_id uuid, p_after_id uuid, p_limit integer, p_goal_id uuid
)
returns table (id uuid, goal_id uuid, amount_cents bigint, created_at timestamptz, reversed_at timestamptz, can_reverse boolean)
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
    contribution.reversed_at, public.savings_contribution_can_reverse(goal, contribution)
  from public.savings_goal_contributions contribution
  join public.savings_goals goal on goal.id = contribution.goal_id
  where goal.household_id = p_household_id and goal.owner_user_id = viewer
    and (p_goal_id is null or contribution.goal_id = p_goal_id)
    and (p_after_id is null or contribution.id > p_after_id)
  order by contribution.id
  limit p_limit;
end;
$$;

create function public.reverse_reviewed_savings_contribution(
  p_household_id uuid, p_goal_id uuid, p_revision integer, p_contribution_id uuid, p_amount_cents bigint
)
returns boolean language plpgsql security definer set search_path = ''
as $$
declare
  goal public.savings_goals := public.lock_savings_contribution_plan_goal(p_household_id, p_goal_id);
  contribution public.savings_goal_contributions;
  stale constant text := 'This contribution changed or can no longer be reversed. Review the current goal.';
begin
  select * into contribution from public.savings_goal_contributions
  where id = p_contribution_id and goal_id = goal.id;

  if not found or contribution.reviewed_revision is null
      or contribution.reviewed_revision is distinct from p_revision
      or contribution.amount_cents is distinct from p_amount_cents then
    raise exception '%', stale using errcode = '40001';
  end if;

  -- The original reviewed revision identifies this reversal even after a later goal edit.
  if contribution.reversed_at is not null then return true; end if;
  if not public.savings_contribution_can_reverse(goal, contribution) then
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

create or replace function public.list_savings_contributions(
  p_household_id uuid, p_after_id uuid, p_limit integer, p_goal_id uuid
)
returns table (id uuid, goal_id uuid, amount_cents bigint, created_at timestamptz)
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

  -- Spending and savings summaries need only amounts that still count toward savings.
  return query
  select contribution.id, contribution.goal_id, contribution.amount_cents, contribution.created_at
  from public.savings_goal_contributions contribution
  join public.savings_goals goal on goal.id = contribution.goal_id
  where goal.household_id = p_household_id and goal.owner_user_id = viewer and contribution.reversed_at is null
    and (p_goal_id is null or contribution.goal_id = p_goal_id)
    and (p_after_id is null or contribution.id > p_after_id)
  order by contribution.id
  limit p_limit;
end;
$$;

create or replace function public.record_savings_goal_contribution(
  p_goal_id uuid, p_amount_cents bigint, p_request_id text
)
returns setof public.savings_goals
language plpgsql security definer set search_path = ''
as $$
declare
  viewer uuid := auth.uid();
  saved public.savings_goals;
  existing public.savings_goal_contributions;
  household uuid;
begin
  if viewer is null or not coalesce(public.financial_mfa_authorized(), false) then
    raise exception 'Verify your authenticator to update this goal.' using errcode = '42501';
  end if;

  perform 1 from public.profiles where id = viewer for share;
  household := public.current_savings_household_id();
  perform 1 from public.household_members member where member.user_id = viewer and member.household_id = household for share;
  if not found then raise exception 'This goal is unavailable.' using errcode = '42501'; end if;
  -- The same goal row serializes reviewed writes, plan entries, and reversals.
  select * into saved from public.savings_goals
    where id = p_goal_id and owner_user_id = viewer and household_id = household
    for update;
  if not found then raise exception 'This goal is unavailable.' using errcode = '42501'; end if;

  select * into existing from public.savings_goal_contributions
    where goal_id = saved.id and request_id = p_request_id;
  if found then
    if existing.amount_cents is distinct from p_amount_cents then
      raise exception 'This contribution was already recorded. Review the current balance before adding another.'
        using errcode = '23505';
    end if;
    if existing.reversed_at is not null then
      raise exception 'This contribution was reversed.' using errcode = 'MT410';
    end if;
    return next saved;
    return;
  end if;

  if p_amount_cents is null or p_amount_cents < 1 or p_amount_cents > 10000000000 - saved.saved_cents then
    raise exception 'The contribution exceeds the supported savings amount.' using errcode = '22023';
  end if;

  insert into public.savings_goal_contributions (goal_id, request_id, amount_cents)
  values (saved.id, p_request_id, p_amount_cents);

  update public.savings_goals
    set saved_cents = saved_cents + p_amount_cents, revision = revision + 1, updated_at = now()
  where id = saved.id
  returning * into saved;
  return next saved;
end;
$$;

create or replace function public.record_reviewed_savings_contribution(
  p_household_id uuid, p_goal_id uuid, p_revision integer, p_amount_cents bigint, p_request_id text
)
returns setof public.savings_goals
language plpgsql security definer set search_path = ''
as $$
declare
  goal public.savings_goals := public.lock_savings_contribution_plan_goal(p_household_id, p_goal_id);
  already_recorded boolean;
begin
  if p_request_id is null or p_request_id !~ '^[a-zA-Z0-9-]{16,96}$' then
    raise exception 'Provide a valid contribution request.' using errcode = '22023';
  end if;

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

  select * into strict goal
    from public.record_savings_goal_contribution(goal.id, p_amount_cents, p_request_id);
  if not already_recorded then
    update public.savings_goal_contributions contribution
      set unread = true, reviewed_revision = goal.revision
    where contribution.goal_id = goal.id and contribution.request_id = p_request_id;
  end if;
  return next goal;
end;
$$;

create or replace function public.check_savings_contribution(
  p_household_id uuid, p_goal_id uuid, p_request_id text, p_amount_cents bigint
)
returns uuid language plpgsql stable security definer set search_path = ''
as $$
declare
  viewer uuid := auth.uid();
  receipt_id uuid;
  reversal timestamptz;
begin
  if viewer is null or not coalesce(public.financial_mfa_authorized(), false)
      or p_household_id is null or p_household_id is distinct from public.current_savings_household_id() then
    raise exception 'Verify your current savings workspace.' using errcode = '42501';
  end if;

  select contribution.id, contribution.reversed_at into receipt_id, reversal
  from public.savings_goal_contributions contribution
  join public.savings_goals goal on goal.id = contribution.goal_id
  where goal.id = p_goal_id and goal.household_id = p_household_id and goal.owner_user_id = viewer
    and contribution.request_id = p_request_id and contribution.amount_cents = p_amount_cents;
  if reversal is not null then raise exception 'This contribution was reversed.' using errcode = 'MT410'; end if;
  return receipt_id;
end;
$$;

create or replace function public.acknowledge_savings_contribution(
  p_household_id uuid, p_goal_id uuid, p_contribution_id uuid
)
returns boolean language plpgsql security definer set search_path = ''
as $$
declare goal public.savings_goals := public.lock_savings_contribution_plan_goal(p_household_id, p_goal_id);
begin
  update public.savings_goal_contributions contribution set unread = false
  where contribution.goal_id = goal.id and contribution.id = p_contribution_id
    and contribution.unread and contribution.reversed_at is null;
  if found then return true; end if;

  -- A delayed acknowledgement cannot confirm a reversed entry or clear a newer receipt.
  return exists (
    select 1 from public.savings_goal_contributions contribution
    where contribution.goal_id = goal.id and contribution.id = p_contribution_id and contribution.reversed_at is null
  );
end;
$$;

revoke all on function public.savings_contribution_can_reverse(public.savings_goals, public.savings_goal_contributions)
  from public, anon, authenticated, service_role;

revoke all on function public.list_savings_contribution_activity(uuid, uuid, integer, uuid),
  public.reverse_reviewed_savings_contribution(uuid, uuid, integer, uuid, bigint),
  public.list_savings_contributions(uuid, uuid, integer, uuid), public.check_savings_contribution(uuid, uuid, text, bigint),
  public.record_savings_goal_contribution(uuid, bigint, text), public.record_reviewed_savings_contribution(uuid, uuid, integer, bigint, text),
  public.acknowledge_savings_contribution(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.list_savings_contribution_activity(uuid, uuid, integer, uuid),
  public.reverse_reviewed_savings_contribution(uuid, uuid, integer, uuid, bigint),
  public.list_savings_contributions(uuid, uuid, integer, uuid), public.check_savings_contribution(uuid, uuid, text, bigint),
  public.record_savings_goal_contribution(uuid, bigint, text), public.record_reviewed_savings_contribution(uuid, uuid, integer, bigint, text),
  public.acknowledge_savings_contribution(uuid, uuid, uuid)
  to authenticated;

do $release$
declare rpc text;
begin
  foreach rpc in array array[
    'public.list_savings_contribution_activity(uuid,uuid,integer,uuid)',
    'public.reverse_reviewed_savings_contribution(uuid,uuid,integer,uuid,bigint)'
  ] loop
    if not has_function_privilege('authenticated', rpc, 'EXECUTE') or has_function_privilege('anon', rpc, 'EXECUTE')
        or has_function_privilege('service_role', rpc, 'EXECUTE') then
      raise exception 'Could not verify savings contribution reversal permissions for %', rpc;
    end if;
  end loop;

  update mintea_deploy.backend set contract = '20261224060000', revision = null
    where singleton and contract = '20261224050000';
  if not found then
    raise exception 'Could not verify the previous Mintea backend contract';
  end if;
end
$release$;

notify pgrst, 'reload schema';
