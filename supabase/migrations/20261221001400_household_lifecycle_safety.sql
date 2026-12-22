-- A bootstrap household can be discarded only if the signup category tree is
-- intact and it has no resources that the invitation flow does not move.
create function public.household_category_configuration(p_household_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_array(
    category_group.name, category_group.type, category_group.display_order, category_group.is_system,
    (select coalesce(jsonb_agg(jsonb_build_array(
      category.name, category.icon, category.color, category.display_order, category.is_system,
      category.system_key, category.exclude_from_budget, category.rollover_enabled
    ) order by category.display_order, category.name, category.id), '[]'::jsonb)
    from public.categories category where category.group_id = category_group.id)
  ) order by category_group.display_order, category_group.name, category_group.id), '[]'::jsonb)
  from public.category_groups category_group where category_group.household_id = p_household_id;
$$;

create table public.family_bootstrap_category_configuration (
  singleton boolean primary key default true check (singleton),
  configuration jsonb not null
);

do $$
declare
  bootstrap uuid;
begin
  insert into public.households (name) values ('Signup template') returning id into bootstrap;
  perform public.seed_default_categories(bootstrap);
  insert into public.family_bootstrap_category_configuration (configuration)
    values (public.household_category_configuration(bootstrap));
  delete from public.households where id = bootstrap;
end;
$$;

alter table public.family_bootstrap_category_configuration enable row level security;
revoke all on public.family_bootstrap_category_configuration from public, anon, authenticated;

create function public.household_has_unmovable_resources(p_household_id uuid, p_owner_id uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select
    exists (select 1 from public.accounts where household_id = p_household_id)
    or exists (select 1 from public.plaid_items where household_id = p_household_id)
    or exists (select 1 from public.transactions where household_id = p_household_id)
    or exists (select 1 from public.transaction_rules where household_id = p_household_id)
    or exists (select 1 from public.merchants where household_id = p_household_id)
    or exists (select 1 from public.tags where household_id = p_household_id)
    or exists (select 1 from public.budget_category_plans where household_id = p_household_id)
    or exists (select 1 from public.budget_month_caps where household_id = p_household_id)
    -- Existing delete hooks move the joining owner's private goals and views.
    or exists (select 1 from public.savings_goals where household_id = p_household_id and owner_user_id <> p_owner_id)
    or exists (select 1 from public.recurring_bill_plans where household_id = p_household_id)
    or exists (select 1 from public.saved_reports where household_id = p_household_id and owner_user_id <> p_owner_id)
    or exists (select 1 from public.manual_transaction_requests where household_id = p_household_id)
    or exists (
      select 1 from public.family_invitations where household_id = p_household_id
        and accepted_at is null and revoked_at is null and expires_at > now()
    )
    or exists (select 1 from public.households where id = p_household_id and name <> 'My Household')
    or public.household_category_configuration(p_household_id) is distinct from (
      select configuration from public.family_bootstrap_category_configuration
    );
$$;

revoke all on function public.household_category_configuration(uuid),
  public.household_has_unmovable_resources(uuid, uuid) from public, anon, authenticated;

-- The Edge function must revoke connections outside SQL. This record keeps the
-- original deletion scope and acknowledged revocations across retries, even
-- after the household and profile are gone and only Auth cleanup remains.
create table public.account_deletion_requests (
  user_id uuid primary key references auth.users(id) on delete cascade,
  household_id uuid,
  outcome text not null check (outcome in ('household-deleted', 'left-household')),
  disconnected_item_ids uuid[] not null default '{}',
  database_completed_at timestamptz
);

create unique index account_deletion_active_household_idx
  on public.account_deletion_requests(household_id)
  where database_completed_at is null;

alter table public.account_deletion_requests enable row level security;
revoke all on public.account_deletion_requests from public, anon, authenticated;

-- Membership, new connections, and ownership/visibility changes must not
-- invalidate a prepared deletion while the provider calls run.
create function public.guard_prepared_account_deletion()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_table_name = 'household_members' then
    perform 1 from public.households household
    where household.id = new.household_id for update;

    if exists (
      select 1 from public.account_deletion_requests request
      where request.user_id = new.user_id or (
        request.household_id = new.household_id and request.database_completed_at is null
      )
    ) then
      raise exception 'A family membership change is already in progress. Try again shortly.' using errcode = '55000';
    end if;

    if tg_op = 'UPDATE' and old.role = 'owner' and new.role <> 'owner' and not exists (
      select 1 from public.household_members member
      where member.household_id = new.household_id and member.user_id <> new.user_id and member.role = 'owner'
    ) then
      raise exception 'A family must always have an owner' using errcode = '23514';
    end if;
  else
    perform 1 from public.households household
    where household.id = new.household_id for key share;

    if exists (
      select 1 from public.account_deletion_requests request
      where request.user_id = new.owner_user_id or (
        request.household_id = new.household_id and request.outcome = 'household-deleted'
        and request.database_completed_at is null
      )
    ) then
      raise exception 'Account deletion is in progress. Finish it before changing owned accounts or connections.'
        using errcode = '55000';
    end if;
  end if;
  return new;
end;
$$;

create trigger household_members_guard_prepared_deletion
before insert or update of role, household_id on public.household_members
for each row execute function public.guard_prepared_account_deletion();

create trigger accounts_verify_deletion_state
before insert or update of owner_user_id, household_id, visibility on public.accounts
for each row execute function public.guard_prepared_account_deletion();

create trigger plaid_items_verify_deletion_state
before insert or update of owner_user_id, household_id on public.plaid_items
for each row execute function public.guard_prepared_account_deletion();

revoke all on function public.guard_prepared_account_deletion() from public, anon, authenticated;

create or replace function public.accept_family_invitation(p_token text)
returns table (household_id uuid, role text)
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $$
declare
  caller uuid := auth.uid();
  invitation public.family_invitations;
  current_household uuid;
  source_member_role text;
  caller_email text;
  source_member_count integer;
  active_membership_count integer;
  source_environment text;
  target_environment text;
begin
  if caller is null then
    raise exception 'You must be signed in to accept an invitation' using errcode = '28000';
  end if;

  if btrim(coalesce(p_token, '')) = '' then
    raise exception 'Invitation link is missing its token' using errcode = '22023';
  end if;

  select auth_user.email
    into caller_email
    from auth.users as auth_user
   where auth_user.id = caller;

  if caller_email is null then
    raise exception 'Signed-in user has no email address' using errcode = '28000';
  end if;

  select *
    into invitation
    from public.family_invitations
   where token_hash = encode(sha256(convert_to(btrim(p_token), 'utf8')), 'hex')
   for update;

  if not found then
    raise exception 'Invitation is invalid or expired' using errcode = '22023';
  end if;

  if invitation.accepted_at is not null then
    if invitation.accepted_by = caller
       and exists (
         select 1
           from public.household_members as member
          where member.household_id = invitation.household_id
            and member.user_id = caller
       ) then
      select count(*)::integer
        into active_membership_count
        from public.household_members as member
       where member.user_id = caller;

      if active_membership_count <> 1 then
        raise exception 'Your account must belong to exactly one family'
          using errcode = '55000';
      end if;

      return query select invitation.household_id, invitation.role;
      return;
    end if;
    raise exception 'Invitation has already been accepted' using errcode = '22023';
  end if;

  if invitation.revoked_at is not null or invitation.expires_at <= now() then
    raise exception 'Invitation is invalid or expired' using errcode = '22023';
  end if;

  if lower(caller_email) <> lower(invitation.email) then
    raise exception 'This invitation was sent to a different email address' using errcode = '42501';
  end if;

  select profile.household_id
    into current_household
    from public.profiles as profile
   where profile.id = caller
   for update;

  if current_household is null then
    raise exception 'Your Mintea profile is not ready yet' using errcode = 'P0002';
  end if;

  -- Lock the caller's current membership rows before checking the invariant.
  -- The profile lock above serializes normal joins for this user; this lock
  -- also makes the membership check explicit for any future membership path.
  perform 1
    from public.household_members as member
   where member.user_id = caller
   order by member.household_id
   for update;

  select count(*)::integer
    into active_membership_count
    from public.household_members as member
   where member.user_id = caller;

  if active_membership_count <> 1 then
    raise exception 'Your account must belong to exactly one family'
      using errcode = '55000';
  end if;

  if current_household = invitation.household_id then
    raise exception 'You are already in this family' using errcode = '23505';
  end if;

  -- Lock both households before checking resources or membership. FK
  -- inserts into the source either finish before this check or cannot commit
  -- after its deletion. Lock existing category rows against in-place edits.
  perform 1 from public.households household
   where household.id in (current_household, invitation.household_id)
   order by household.id for update;

  if exists (
    select 1 from public.account_deletion_requests request
    where request.household_id in (current_household, invitation.household_id)
      and request.database_completed_at is null
  ) then
    raise exception 'A family membership change is already in progress. Try again shortly.'
      using errcode = '55000';
  end if;

  perform 1 from public.category_groups category_group
   where category_group.household_id = current_household
   order by category_group.id for update;

  perform 1 from public.categories category
   where category.household_id = current_household
   order by category.id for update;

  select household.plaid_environment
    into source_environment
    from public.households as household
   where household.id = current_household;

  select household.plaid_environment
    into target_environment
    from public.households as household
   where household.id = invitation.household_id;

  if source_environment is distinct from target_environment then
    raise exception 'These families use different Plaid environments and cannot be joined'
      using errcode = '22023';
  end if;

  select count(*)::integer
    into source_member_count
    from public.household_members as member
   where member.household_id = current_household;

  select member.role
    into source_member_role
    from public.household_members as member
   where member.household_id = current_household
     and member.user_id = caller;

  if source_member_count <> 1 or source_member_role is distinct from 'owner'
      or public.household_has_unmovable_resources(current_household, caller) then
    raise exception 'Your current household contains saved data or other members. Joining is available for an empty signup household.'
      using errcode = '55000';
  end if;

  -- Move the membership in the safe order. During this transaction the caller
  -- may briefly have no membership, but never has two memberships. A failure
  -- rolls the deletion back with the rest of the operation.
  delete from public.household_members as member
   where member.household_id = current_household
     and member.user_id = caller;

  if not found then
    raise exception 'Your current family membership was not found'
      using errcode = 'P0002';
  end if;

  insert into public.household_members (household_id, user_id, role)
  values (invitation.household_id, caller, invitation.role);

  update public.profiles
     set household_id = invitation.household_id,
         updated_at = now()
   where id = caller;

  select count(*)::integer
    into active_membership_count
    from public.household_members as member
   where member.user_id = caller;

  if active_membership_count <> 1 then
    raise exception 'Family join did not leave exactly one active membership'
      using errcode = '55000';
  end if;

  -- The signup trigger created this household only as a bootstrap container.
  -- Once the profile and membership move, its default categories and row are
  -- safe to remove without touching the target family.
  delete from public.households as household where household.id = current_household;

  update public.family_invitations as accepted_invitation
     set accepted_at = now(), accepted_by = caller
   where accepted_invitation.id = invitation.id;

  return query select invitation.household_id, invitation.role;
end;
$$;

revoke all on function public.accept_family_invitation(text) from public;
grant execute on function public.accept_family_invitation(text) to authenticated;


create function public.account_deletion_scope(p_user_id uuid)
returns table (
  household_id uuid, outcome text, blocked_reason text, private_accounts integer, item_ids uuid[]
)
language plpgsql
stable
set search_path = ''
as $$
declare
  related_households uuid[];
  other_members integer;
begin
  select profile.household_id into household_id from public.profiles profile where profile.id = p_user_id;

  -- A previous implementation could remove the profile and membership before
  -- Auth rejected deletion. Recover only when the remaining rows point to one
  -- household, and apply the same shared-history rules.
  select array(select related.id from (
    select member.household_id as id from public.household_members member where member.user_id = p_user_id
    union select account.household_id from public.accounts account where account.owner_user_id = p_user_id
    union select item.household_id from public.plaid_items item where item.owner_user_id = p_user_id
  ) related) into related_households;

  if household_id is null and cardinality(related_households) = 1 then
    household_id := related_households[1];
  end if;

  private_accounts := 0;
  item_ids := '{}';
  if cardinality(related_households) > 1 or exists (
    select 1 from unnest(related_households) related where related is distinct from household_id
  ) then
    blocked_reason := 'inconsistent-ownership';
    return next;
    return;
  end if;

  select count(*) into other_members
  from public.household_members member
  where member.household_id = account_deletion_scope.household_id and member.user_id <> p_user_id;

  outcome := case when other_members = 0 then 'household-deleted' else 'left-household' end;

  if exists (
    select 1 from public.account_deletion_requests request
    where request.household_id = account_deletion_scope.household_id and request.user_id <> p_user_id
      and request.database_completed_at is null
  ) then
    blocked_reason := 'another-deletion';
  elsif other_members = 0 and (
    exists (select 1 from public.accounts a where a.household_id = account_deletion_scope.household_id and a.owner_user_id <> p_user_id)
    or exists (select 1 from public.plaid_items i where i.household_id = account_deletion_scope.household_id and i.owner_user_id <> p_user_id)
    or exists (select 1 from public.savings_goals g where g.household_id = account_deletion_scope.household_id and g.owner_user_id <> p_user_id)
    or exists (select 1 from public.recurring_bill_plans b where b.household_id = account_deletion_scope.household_id and b.user_id <> p_user_id)
    or exists (select 1 from public.saved_reports r where r.household_id = account_deletion_scope.household_id and r.owner_user_id <> p_user_id)
    or exists (select 1 from public.profiles p where p.household_id = account_deletion_scope.household_id and p.id <> p_user_id)
  ) then
    blocked_reason := 'inconsistent-ownership';
  elsif other_members > 0 and not exists (
    select 1 from public.household_members member
    where member.household_id = account_deletion_scope.household_id
      and member.user_id <> p_user_id and member.role = 'owner'
  ) then
    blocked_reason := 'last-owner';
  elsif other_members > 0 and exists (
    select 1 from public.accounts account
    where account.household_id = account_deletion_scope.household_id and account.visibility = 'family'
      and (account.owner_user_id = p_user_id or exists (
        select 1 from public.plaid_items item
        where item.id = account.plaid_item_id and item.owner_user_id = p_user_id
      ))
  ) then
    blocked_reason := 'shared-owned-history';
  end if;

  select count(*) into private_accounts
  from public.accounts account
  where account.household_id = account_deletion_scope.household_id
    and (account.owner_user_id = p_user_id or other_members = 0);

  select array(select item.id
    from public.plaid_items item
    where item.household_id = account_deletion_scope.household_id
      and (item.owner_user_id = p_user_id or other_members = 0)
    order by item.id) into item_ids;

  return next;
end;
$$;

create function public.preview_account_deletion(p_user_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'outcome', coalesce(request.outcome, scope.outcome),
    'blockedReason', case when request.database_completed_at is null then scope.blocked_reason end,
    'ownedAccounts', scope.private_accounts,
    'connections', cardinality(scope.item_ids),
    'inProgress', request.user_id is not null
  )
  from public.account_deletion_scope(p_user_id) scope
  left join public.account_deletion_requests request on request.user_id = p_user_id;
$$;

create function public.prepare_account_deletion(p_user_id uuid)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  scope record;
  request public.account_deletion_requests%rowtype;
begin
  perform 1 from auth.users where id = p_user_id for key share;
  if not found then raise exception 'User not found' using errcode = 'P0002'; end if;

  perform 1 from public.profiles where id = p_user_id for update;
  select * into request from public.account_deletion_requests where user_id = p_user_id;
  if request.database_completed_at is not null then
    return jsonb_build_object('itemIds', '[]'::jsonb, 'blockedReason', null);
  end if;

  select * into scope from public.account_deletion_scope(p_user_id);
  perform 1 from public.households where id = scope.household_id for update;
  select * into scope from public.account_deletion_scope(p_user_id);
  if scope.blocked_reason is not null then
    return jsonb_build_object('blockedReason', scope.blocked_reason);
  end if;

  if request.user_id is null then
    insert into public.account_deletion_requests (user_id, household_id, outcome)
    values (p_user_id, scope.household_id, scope.outcome)
    returning * into request;
  elsif request.household_id is distinct from scope.household_id or request.outcome <> scope.outcome then
    return jsonb_build_object('blockedReason', 'inconsistent-ownership');
  end if;

  return jsonb_build_object(
    'blockedReason', null,
    'itemIds', array(select item from unnest(scope.item_ids) item
                     where item <> all(request.disconnected_item_ids))
  );
end;
$$;

create function public.record_account_deletion_disconnect(p_user_id uuid, p_item_id uuid)
returns void
language sql
set search_path = ''
as $$
  update public.account_deletion_requests request
  set disconnected_item_ids = array_append(request.disconnected_item_ids, p_item_id)
  from public.account_deletion_scope(p_user_id) scope
  where request.user_id = p_user_id and request.database_completed_at is null
    and p_item_id = any(scope.item_ids)
    and p_item_id <> all(request.disconnected_item_ids);
$$;

create function public.finish_account_deletion(p_user_id uuid)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  scope record;
  request public.account_deletion_requests%rowtype;
begin
  perform 1 from auth.users where id = p_user_id for key share;
  perform 1 from public.profiles where id = p_user_id for update;
  select * into request from public.account_deletion_requests where user_id = p_user_id for update;
  if not found then raise exception 'Deletion has not been confirmed' using errcode = '55000'; end if;

  if request.database_completed_at is null then
    perform 1 from public.households where id = request.household_id for update;
    select * into scope from public.account_deletion_scope(p_user_id);
    if scope.blocked_reason is not null or scope.household_id is distinct from request.household_id
        or scope.outcome <> request.outcome then
      raise exception 'Household membership or owned accounts changed. Review deletion again.' using errcode = '55000';
    end if;
    if not scope.item_ids <@ request.disconnected_item_ids then
      raise exception 'Bank connections still need to be disconnected. Retry deletion.' using errcode = '55000';
    end if;

    if request.outcome = 'household-deleted' then
      delete from public.households where id = request.household_id;
    else
      delete from public.accounts
      where owner_user_id = p_user_id and household_id = request.household_id;
      delete from public.plaid_items
      where owner_user_id = p_user_id and household_id = request.household_id;
      delete from public.savings_goals
      where owner_user_id = p_user_id and household_id = request.household_id;
      delete from public.recurring_bill_plans
      where user_id = p_user_id and household_id = request.household_id;
      delete from public.saved_reports
      where owner_user_id = p_user_id and household_id = request.household_id;
      delete from public.manual_transaction_requests
      where user_id = p_user_id and household_id = request.household_id;
      delete from public.household_members
      where user_id = p_user_id and household_id = request.household_id;
      delete from public.profiles where id = p_user_id and household_id = request.household_id;
    end if;

    update public.account_deletion_requests set database_completed_at = now() where user_id = p_user_id;
  end if;

  return jsonb_build_object(
    'outcome', request.outcome,
    'connectionsRemoved', cardinality(request.disconnected_item_ids)
  );
end;
$$;

-- These RPCs run under the service role after the Edge function validates the
-- caller's session. Give the service role only the functions it calls.
alter function public.preview_account_deletion(uuid) security definer;
alter function public.prepare_account_deletion(uuid) security definer;
alter function public.record_account_deletion_disconnect(uuid, uuid) security definer;
alter function public.finish_account_deletion(uuid) security definer;

revoke all on function public.account_deletion_scope(uuid), public.preview_account_deletion(uuid),
  public.prepare_account_deletion(uuid), public.record_account_deletion_disconnect(uuid, uuid),
  public.finish_account_deletion(uuid) from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.preview_account_deletion(uuid), public.prepare_account_deletion(uuid),
      public.record_account_deletion_disconnect(uuid, uuid), public.finish_account_deletion(uuid)
      to service_role;
  end if;
end;
$$;
