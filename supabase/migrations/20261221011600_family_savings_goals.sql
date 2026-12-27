-- A Family goal is a separate, opt-in record. It never references a private
-- savings goal, bank account, transaction or existing contribution.
create table public.family_savings_goals (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  creator_id uuid not null references auth.users(id) on delete cascade,
  creator_membership_token uuid not null,
  create_request_id uuid not null,
  initial_request_hash text not null,
  name text not null check (char_length(name) between 1 and 40 and name !~ '[[:cntrl:]]'),
  target_cents bigint not null check (target_cents between 1 and 10000000000),
  revision bigint not null default 0,
  closed_at timestamptz,
  unique (household_id, creator_id, creator_membership_token, create_request_id)
);

-- The membership instance is a consent boundary. A later rejoin does not
-- restore this grant or make an earlier journal entry count again.
create table public.family_savings_goal_members (
  goal_id uuid not null references public.family_savings_goals(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  membership_token uuid not null,
  left_at timestamptz,
  primary key (goal_id, user_id, membership_token)
);

create table public.family_savings_goal_contributions (
  id uuid primary key default gen_random_uuid(),
  goal_id uuid not null,
  user_id uuid not null,
  membership_token uuid not null,
  request_id uuid not null,
  amount_cents bigint not null check (amount_cents between 1 and 10000000000),
  recorded_on date not null,
  created_at timestamptz not null default clock_timestamp(),
  removed_at timestamptz,
  foreign key (goal_id, user_id, membership_token)
    references public.family_savings_goal_members(goal_id, user_id, membership_token) on delete cascade,
  unique (goal_id, user_id, membership_token, request_id)
);
create index family_savings_contributions_activity_idx
  on public.family_savings_goal_contributions (goal_id, created_at desc, id desc);

alter table public.family_savings_goals enable row level security;
alter table public.family_savings_goal_members enable row level security;
alter table public.family_savings_goal_contributions enable row level security;

create policy financial_mfa_gate on public.family_savings_goals as restrictive for all to authenticated
  using ((select public.financial_mfa_authorized())) with check ((select public.financial_mfa_authorized()));
create policy financial_mfa_gate on public.family_savings_goal_members as restrictive for all to authenticated
  using ((select public.financial_mfa_authorized())) with check ((select public.financial_mfa_authorized()));
create policy financial_mfa_gate on public.family_savings_goal_contributions as restrictive for all to authenticated
  using ((select public.financial_mfa_authorized())) with check ((select public.financial_mfa_authorized()));

revoke all on public.family_savings_goals, public.family_savings_goal_members,
  public.family_savings_goal_contributions from public, anon, authenticated;

create type public.family_savings_goal_summary as (
  id uuid,
  name text,
  target_cents bigint,
  saved_cents bigint,
  mine boolean,
  participants text[],
  revision text
);

create function public.family_savings_current_membership(p_household_id uuid)
returns uuid language plpgsql stable set search_path = '' as $$
declare
  token uuid;
begin
  if auth.uid() is null or not coalesce(public.financial_mfa_authorized(), false) then
    raise exception 'Verify your account to open Family goals.' using errcode = '42501';
  end if;
  select member.membership_token into token
  from public.household_members member
  join public.profiles profile on profile.id = member.user_id and profile.household_id = member.household_id
  where member.household_id = p_household_id and member.user_id = auth.uid();
  if not found then raise exception 'This Family is unavailable.' using errcode = '42501'; end if;
  return token;
end;
$$;

create function public.family_savings_live_members(p_household_id uuid, p_goal_id uuid)
returns table (user_id uuid, membership_token uuid, label text)
language sql stable set search_path = '' as $$
  select member.user_id, member.membership_token, coalesce(nullif(btrim(profile.display_name), ''), 'Family member')
  from public.family_savings_goal_members invited
  join public.household_members member on member.user_id = invited.user_id
    and member.membership_token = invited.membership_token and member.household_id = p_household_id
  join public.profiles profile on profile.id = member.user_id and profile.household_id = member.household_id
  where invited.goal_id = p_goal_id and invited.left_at is null;
$$;

create function public.visible_family_savings_goals(p_household_id uuid, p_viewer_membership uuid, p_goal_id uuid)
returns setof public.family_savings_goal_summary language sql stable set search_path = '' as $$
  select goal.id, goal.name, goal.target_cents, detail.saved_cents,
    goal.creator_id = auth.uid(), detail.participants, detail.revision
  from public.family_savings_goals goal
  cross join lateral (
    with active as materialized (select * from public.family_savings_live_members(p_household_id, goal.id))
    select
      (select coalesce(sum(entry.amount_cents), 0)::bigint
       from public.family_savings_goal_contributions entry
       join active member on member.user_id = entry.user_id and member.membership_token = entry.membership_token
       where entry.goal_id = goal.id and entry.removed_at is null) as saved_cents,
      array_agg(active.label order by active.label, active.user_id) as participants,
      encode(sha256(convert_to(jsonb_build_array(goal.revision,
        jsonb_agg(active.membership_token order by active.membership_token))::text, 'UTF8')), 'hex') as revision
    from active
    having bool_or(active.user_id = auth.uid() and active.membership_token = p_viewer_membership)
      and bool_or(active.user_id = goal.creator_id and active.membership_token = goal.creator_membership_token)
  ) detail
  where goal.household_id = p_household_id and goal.closed_at is null
    and (p_goal_id is null or goal.id = p_goal_id);
$$;

create function public.list_family_savings_goals(p_household_id uuid)
returns setof public.family_savings_goal_summary language plpgsql stable security definer set search_path = '' as $$
declare
  viewer uuid := public.family_savings_current_membership(p_household_id);
begin
  return query select * from public.visible_family_savings_goals(p_household_id, viewer, null);
end;
$$;

create function public.create_family_savings_goal(
  p_household_id uuid, p_request_id uuid, p_name text, p_target_cents bigint, p_recipients jsonb
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  viewer uuid := public.family_savings_current_membership(p_household_id);
  request_hash text;
  requested integer;
  checked integer;
  existing public.family_savings_goals;
  goal uuid;
begin
  if p_request_id is null or p_name is null or char_length(btrim(p_name)) not between 1 and 40
    or p_name ~ '[[:cntrl:]]' or p_target_cents is null or p_target_cents not between 1 and 10000000000
    or jsonb_typeof(p_recipients) is distinct from 'array' then
    raise exception 'Review a name, target amount and Family recipients.' using errcode = '22023';
  end if;

  requested := jsonb_array_length(p_recipients);
  if requested = 0 or requested <> (
    select count(distinct recipient.user_id)
    from jsonb_to_recordset(p_recipients) recipient(user_id uuid, membership_token uuid)
    where recipient.user_id <> actor and recipient.membership_token is not null
  ) then raise exception 'Choose distinct Family recipients.' using errcode = '22023'; end if;
  select encode(sha256(convert_to(jsonb_build_array(btrim(p_name), p_target_cents, jsonb_agg(
    jsonb_build_array(recipient.user_id, recipient.membership_token) order by recipient.user_id
  ))::text, 'UTF8')), 'hex') into request_hash
  from jsonb_to_recordset(p_recipients) recipient(user_id uuid, membership_token uuid);

  select * into existing from public.family_savings_goals
   where household_id = p_household_id and creator_id = actor
     and creator_membership_token = viewer and create_request_id = p_request_id;
  if found then
    if existing.initial_request_hash is distinct from request_hash then
      raise exception 'This goal was already saved with different details. Open a new review.' using errcode = '40001';
    end if;
    return existing.id;
  end if;

  -- Keep the reviewed memberships and profiles stable until publication.
  perform 1 from (
    select actor as user_id, viewer as membership_token
    union all
    select recipient.user_id, recipient.membership_token
    from jsonb_to_recordset(p_recipients) recipient(user_id uuid, membership_token uuid)
  ) chosen
  join public.household_members member on member.user_id = chosen.user_id
    and member.membership_token = chosen.membership_token and member.household_id = p_household_id
  join public.profiles profile on profile.id = member.user_id and profile.household_id = member.household_id
  order by member.user_id for share of member, profile;
  get diagnostics checked = row_count;
  if checked <> requested + 1 then
    raise exception 'The Family audience changed. Review the latest recipients.' using errcode = '40001';
  end if;

  insert into public.family_savings_goals
    (household_id, creator_id, creator_membership_token, create_request_id, initial_request_hash, name, target_cents)
  values (p_household_id, actor, viewer, p_request_id, request_hash, btrim(p_name), p_target_cents)
  on conflict (household_id, creator_id, creator_membership_token, create_request_id) do nothing returning id into goal;
  if not found then
    select * into existing from public.family_savings_goals
    where household_id = p_household_id and creator_id = actor
      and creator_membership_token = viewer and create_request_id = p_request_id;
    if existing.initial_request_hash is distinct from request_hash then
      raise exception 'This goal was already saved with different details. Open a new review.' using errcode = '40001';
    end if;
    return existing.id;
  end if;

  insert into public.family_savings_goal_members (goal_id, user_id, membership_token)
    select goal, actor, viewer
    union all
    select goal, recipient.user_id, recipient.membership_token
    from jsonb_to_recordset(p_recipients) recipient(user_id uuid, membership_token uuid);
  return goal;
end;
$$;

-- Mutations serialize on the goal. A concurrent departure can neither expose
-- a stale audience nor leave that person's amounts in a freshly reviewed total.
create function public.lock_family_savings_goal(p_household_id uuid, p_goal_id uuid, p_viewer uuid)
returns public.family_savings_goal_summary language plpgsql set search_path = '' as $$
declare
  checked public.family_savings_goal_summary;
begin
  perform 1 from public.family_savings_goals goal
   where goal.id = p_goal_id and goal.household_id = p_household_id and goal.closed_at is null
     and exists (
       select 1 from public.family_savings_goal_members invited where invited.goal_id = goal.id
         and invited.user_id = auth.uid() and invited.membership_token = p_viewer and invited.left_at is null
     );
  if not found then raise exception 'This Family goal is unavailable.' using errcode = '42501'; end if;

  -- Household moves and account deletion lock profiles first. Take those
  -- locks before the goal row so deletion can cascade without a lock cycle.
  perform 1 from public.family_savings_live_members(p_household_id, p_goal_id) active
  join public.profiles profile on profile.id = active.user_id and profile.household_id = p_household_id
  order by profile.id for share of profile;

  perform 1 from public.family_savings_goal_members invited
  join public.household_members member on member.user_id = invited.user_id
    and member.membership_token = invited.membership_token and member.household_id = p_household_id
  where invited.goal_id = p_goal_id and invited.left_at is null
  order by member.user_id for share of member;

  perform 1 from public.family_savings_goals goal where goal.id = p_goal_id
    and goal.household_id = p_household_id and goal.closed_at is null for update;
  if not found then raise exception 'This Family goal is unavailable.' using errcode = '42501'; end if;

  select * into checked from public.visible_family_savings_goals(p_household_id, p_viewer, p_goal_id);
  if not found then raise exception 'This Family goal is unavailable.' using errcode = '42501'; end if;
  return checked;
end;
$$;

create function public.update_family_savings_goal(
  p_household_id uuid, p_goal_id uuid, p_revision text, p_name text, p_target_cents bigint, p_stop_sharing boolean
)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  viewer uuid := public.family_savings_current_membership(p_household_id);
  goal public.family_savings_goal_summary := public.lock_family_savings_goal(p_household_id, p_goal_id, viewer);
begin
  if not goal.mine then raise exception 'Only the goal creator can make this change.' using errcode = '42501'; end if;
  if goal.revision is distinct from p_revision then
    raise exception 'This Family goal changed. Review the latest goal and try again.' using errcode = '40001';
  end if;
  if p_stop_sharing is null then raise exception 'Review the goal change.' using errcode = '22023'; end if;
  if p_stop_sharing then
    update public.family_savings_goals set closed_at = clock_timestamp(), revision = revision + 1 where id = p_goal_id;
  else
    if p_name is null or char_length(btrim(p_name)) not between 1 and 40 or p_name ~ '[[:cntrl:]]'
      or p_target_cents is null or p_target_cents not between 1 and 10000000000 then
      raise exception 'Review a valid name and target amount.' using errcode = '22023';
    end if;
    update public.family_savings_goals set name = btrim(p_name), target_cents = p_target_cents, revision = revision + 1
    where id = p_goal_id;
  end if;
  return true;
end;
$$;

create function public.leave_family_savings_goal(p_household_id uuid, p_goal_id uuid, p_revision text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  viewer uuid := public.family_savings_current_membership(p_household_id);
  goal public.family_savings_goal_summary := public.lock_family_savings_goal(p_household_id, p_goal_id, viewer);
begin
  if goal.mine then raise exception 'The creator can stop sharing the goal.' using errcode = '22023'; end if;
  if goal.revision is distinct from p_revision then
    raise exception 'This Family goal changed. Review the latest goal and try again.' using errcode = '40001';
  end if;
  update public.family_savings_goal_members set left_at = clock_timestamp()
    where goal_id = p_goal_id and user_id = auth.uid() and membership_token = viewer;
  update public.family_savings_goals set revision = revision + 1 where id = p_goal_id;
  return true;
end;
$$;

create function public.record_family_savings_contribution(
  p_household_id uuid, p_goal_id uuid, p_revision text, p_request_id uuid, p_amount_cents bigint
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  viewer uuid := public.family_savings_current_membership(p_household_id);
  goal public.family_savings_goal_summary := public.lock_family_savings_goal(p_household_id, p_goal_id, viewer);
  existing public.family_savings_goal_contributions;
  entry_id uuid;
begin
  if p_request_id is null or p_amount_cents is null or p_amount_cents not between 1 and 10000000000 then
    raise exception 'Enter a positive savings contribution.' using errcode = '22023';
  end if;

  select * into existing from public.family_savings_goal_contributions
  where goal_id = p_goal_id and user_id = auth.uid() and membership_token = viewer and request_id = p_request_id;
  if found then
    if existing.amount_cents is distinct from p_amount_cents then
      raise exception 'This contribution was already saved with a different amount.' using errcode = '40001';
    end if;
    return existing.id;
  end if;

  if goal.revision is distinct from p_revision then
    raise exception 'This Family goal changed. Review the latest goal and try again.' using errcode = '40001';
  end if;
  if goal.saved_cents + p_amount_cents > 10000000000 then
    raise exception 'This contribution would exceed the supported savings total.' using errcode = '22023';
  end if;

  insert into public.family_savings_goal_contributions
    (goal_id, user_id, membership_token, request_id, amount_cents, recorded_on)
  select p_goal_id, auth.uid(), viewer, p_request_id, p_amount_cents, (clock_timestamp() at time zone household.timezone)::date
  from public.households household where household.id = p_household_id
  returning id into entry_id;
  update public.family_savings_goals set revision = revision + 1 where id = p_goal_id;
  return entry_id;
end;
$$;

create function public.remove_family_savings_contribution(
  p_household_id uuid, p_goal_id uuid, p_revision text, p_entry_id uuid
)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  viewer uuid := public.family_savings_current_membership(p_household_id);
  goal public.family_savings_goal_summary := public.lock_family_savings_goal(p_household_id, p_goal_id, viewer);
  removed timestamptz;
begin
  select entry.removed_at into removed from public.family_savings_goal_contributions entry
  where entry.id = p_entry_id and entry.goal_id = p_goal_id and entry.user_id = auth.uid() and entry.membership_token = viewer;
  if not found then raise exception 'You can remove only your own contributions.' using errcode = '42501'; end if;
  if removed is not null then return true; end if;
  if goal.revision is distinct from p_revision then
    raise exception 'This Family goal changed. Review the latest goal and try again.' using errcode = '40001';
  end if;
  update public.family_savings_goal_contributions set removed_at = clock_timestamp() where id = p_entry_id;
  update public.family_savings_goals set revision = revision + 1 where id = p_goal_id;
  return true;
end;
$$;

create function public.list_family_savings_activity(
  p_household_id uuid, p_goal_id uuid, p_revision text, p_before_id uuid
)
returns table (id uuid, amount_cents bigint, recorded_on date, contributor text, mine boolean)
language plpgsql stable security definer set search_path = '' as $$
declare
  viewer uuid := public.family_savings_current_membership(p_household_id);
  before_time timestamptz;
  current_revision text;
begin
  select goal.revision into current_revision from public.visible_family_savings_goals(p_household_id, viewer, p_goal_id) goal;
  if not found or p_goal_id is null then raise exception 'This Family goal is unavailable.' using errcode = '42501'; end if;
  if current_revision is distinct from p_revision then
    raise exception 'This Family goal changed. Refresh its contribution activity.' using errcode = '40001';
  end if;

  if p_before_id is not null then
    select entry.created_at into before_time from public.family_savings_goal_contributions entry
    where entry.goal_id = p_goal_id and entry.id = p_before_id;
    if not found then raise exception 'Refresh the Family goal activity.' using errcode = '40001'; end if;
  end if;

  return query
    select entry.id, entry.amount_cents, entry.recorded_on, member.label, entry.user_id = auth.uid()
    from public.family_savings_goal_contributions entry
    join public.family_savings_live_members(p_household_id, p_goal_id) member
      on member.user_id = entry.user_id and member.membership_token = entry.membership_token
    where entry.goal_id = p_goal_id and entry.removed_at is null
      and (p_before_id is null or (entry.created_at, entry.id) < (before_time, p_before_id))
    order by entry.created_at desc, entry.id desc limit 25;
end;
$$;

revoke all on function public.family_savings_current_membership(uuid),
  public.family_savings_live_members(uuid, uuid), public.visible_family_savings_goals(uuid, uuid, uuid),
  public.lock_family_savings_goal(uuid, uuid, uuid), public.list_family_savings_goals(uuid),
  public.create_family_savings_goal(uuid, uuid, text, bigint, jsonb),
  public.update_family_savings_goal(uuid, uuid, text, text, bigint, boolean),
  public.leave_family_savings_goal(uuid, uuid, text),
  public.record_family_savings_contribution(uuid, uuid, text, uuid, bigint),
  public.remove_family_savings_contribution(uuid, uuid, text, uuid),
  public.list_family_savings_activity(uuid, uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.list_family_savings_goals(uuid),
  public.create_family_savings_goal(uuid, uuid, text, bigint, jsonb),
  public.update_family_savings_goal(uuid, uuid, text, text, bigint, boolean),
  public.leave_family_savings_goal(uuid, uuid, text),
  public.record_family_savings_contribution(uuid, uuid, text, uuid, bigint),
  public.remove_family_savings_contribution(uuid, uuid, text, uuid),
  public.list_family_savings_activity(uuid, uuid, text, uuid) to authenticated;
