create function public.get_reviewable_family_members(p_household_id uuid)
returns table (user_id uuid, email text, display_name text, role text, joined_at timestamptz, membership_token uuid)
language sql
stable
security definer
set search_path = ''
as $$
  select member.user_id, account.email, profile.display_name, member.role, member.created_at, member.membership_token
  from public.household_members member
  join public.profiles profile on profile.id = member.user_id and profile.household_id = member.household_id
  join auth.users account on account.id = member.user_id
  where member.household_id = p_household_id
    and (select public.financial_mfa_authorized())
    and exists (
      select 1 from public.profiles reader
      join public.household_members membership on membership.user_id = reader.id
        and membership.household_id = reader.household_id
      where reader.id = (select auth.uid()) and reader.household_id = p_household_id
    )
  order by (member.role = 'owner') desc, member.created_at, member.user_id;
$$;

create function public.update_reviewed_family_member_role(
  p_household_id uuid,
  p_actor_membership_token uuid,
  p_user_id uuid,
  p_target_membership_token uuid,
  p_expected_role text,
  p_role text
)
returns table (user_id uuid, role text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  current_household uuid;
  locked_member public.household_members%rowtype;
  actor_membership public.household_members%rowtype;
  target_membership public.household_members%rowtype;
begin
  if actor is null or not coalesce(public.financial_mfa_authorized(), false) then
    raise exception 'Verify your sign-in to manage Family roles.' using errcode = '42501';
  end if;
  if p_role is null or p_role not in ('owner', 'member') then
    raise exception 'Family members can only be owners or members' using errcode = '22023';
  end if;
  if p_household_id is null or p_user_id is null or p_actor_membership_token is null
      or p_target_membership_token is null or p_expected_role is null
      or p_expected_role not in ('owner', 'member', 'viewer') then
    raise exception 'Review the Family role change again.' using errcode = '22023';
  end if;

  select profile.household_id into current_household
  from public.profiles profile where profile.id = actor for update nowait;
  if current_household is distinct from p_household_id then
    raise exception 'Your Family changed. Refresh and review the role change again.' using errcode = '42501';
  end if;

  -- Both owners lock the same rows in the same order when they try to
  -- demote one another. Waiting here reads any role change that committed.
  for locked_member in
    select member.* from public.household_members member
    where member.household_id = p_household_id and member.user_id in (actor, p_user_id)
    order by member.user_id for update
  loop
    if locked_member.user_id = actor then actor_membership := locked_member; end if;
    if locked_member.user_id = p_user_id then target_membership := locked_member; end if;
  end loop;

  -- Join, exit and deletion also lock memberships before the household.
  -- Return a retryable error if another workflow already holds the household.
  perform 1 from public.households household where household.id = p_household_id for update nowait;
  if not found or auth.uid() is distinct from actor or not coalesce(public.financial_mfa_authorized(), false)
      or actor_membership.membership_token is distinct from p_actor_membership_token
      or actor_membership.role is distinct from 'owner' then
    raise exception 'Only current Family owners can manage roles. Refresh and review the role change again.'
      using errcode = '42501';
  end if;
  if target_membership.membership_token is distinct from p_target_membership_token
      or target_membership.role is distinct from p_expected_role then
    raise exception 'This Family membership or role changed. Refresh and review the role change again.'
      using errcode = '40001';
  end if;
  if target_membership.role = 'owner' and p_role = 'member' and not exists (
    select 1 from public.household_members member
    where member.household_id = p_household_id and member.user_id <> p_user_id and member.role = 'owner'
  ) then
    raise exception 'A family must always have an owner' using errcode = '23514';
  end if;

  -- Avoid firing role-change triggers for a no-op.
  if target_membership.role <> p_role then
    update public.household_members member set role = p_role
    where member.household_id = p_household_id and member.user_id = p_user_id
    returning member.* into strict target_membership;
  end if;
  return query select target_membership.user_id, target_membership.role;
exception when lock_not_available then
  raise exception 'Family activity is still being updated. Try again shortly.' using errcode = '40001';
end;
$$;

-- Older clients send only a user and new role. Capture their baseline in one
-- statement and use the same locked authority check for the write.
create or replace function public.update_family_member_role(p_user_id uuid, p_role text)
returns table (user_id uuid, role text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_household uuid;
  actor_token uuid;
  target_token uuid;
  target_role text;
begin
  if not coalesce(public.financial_mfa_authorized(), false) then
    raise exception 'Verify your sign-in to manage Family roles.' using errcode = '42501';
  end if;
  if p_role is null or p_role not in ('owner', 'member') then
    raise exception 'Family members can only be owners or members' using errcode = '22023';
  end if;

  select profile.household_id, actor.membership_token, target.membership_token, target.role
    into current_household, actor_token, target_token, target_role
  from public.profiles profile
  join public.household_members actor on actor.household_id = profile.household_id and actor.user_id = profile.id
  left join public.household_members target on target.household_id = actor.household_id and target.user_id = p_user_id
  where profile.id = auth.uid() and actor.role = 'owner';

  if actor_token is null then
    raise exception 'Only family owners can manage roles' using errcode = '42501';
  end if;
  if target_token is null then
    raise exception 'Family member not found' using errcode = 'P0002';
  end if;
  return query select result.user_id, result.role from public.update_reviewed_family_member_role(
    current_household, actor_token, p_user_id, target_token, target_role, p_role
  ) result;
end;
$$;

revoke all on function public.get_reviewable_family_members(uuid),
  public.update_reviewed_family_member_role(uuid, uuid, uuid, uuid, text, text),
  public.update_family_member_role(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.get_reviewable_family_members(uuid),
  public.update_reviewed_family_member_role(uuid, uuid, uuid, uuid, text, text),
  public.update_family_member_role(uuid, text) to authenticated;

-- A role edit now owns both membership rows and the household before its
-- UPDATE. A rate write must not wait on that household before discovering the
-- contested membership. Check the caller's own locks first, then repeat the
-- normal Bills authorization under the household and exit locks.
create or replace function public.lock_subscription_rate_member(p_household_id uuid)
returns table (user_id uuid, membership_token uuid, timezone text)
language plpgsql set search_path = '' as $$
begin
  perform 1 from public.profiles profile
  join public.household_members member on member.household_id = profile.household_id and member.user_id = profile.id
  where profile.id = (select auth.uid()) and profile.household_id = p_household_id
    and (select public.financial_mfa_authorized())
  for share of profile, member nowait;
  if not found then raise exception 'Verify your current Bills workspace.' using errcode = '42501'; end if;

  perform public.lock_family_bill_member(p_household_id);
  return query select viewer.user_id, viewer.membership_token, viewer.timezone
    from public.family_bill_member(p_household_id) viewer;
  if not found then raise exception 'Verify your current Bills workspace.' using errcode = '42501'; end if;
end;
$$;

do $release$
begin
  update mintea_deploy.backend set contract = '20261228066000', revision = null
    where singleton and contract = '20261228065000';
  if not found then
    raise exception 'Could not verify the previous Mintea backend contract';
  end if;
end
$release$;

notify pgrst, 'reload schema';
