-- A savings goal belongs to one signed-in person in their current household.
-- The contribution journal makes retried additions idempotent.
create table public.savings_goals (
  id                uuid primary key default gen_random_uuid(),
  owner_user_id     uuid not null references auth.users(id) on delete cascade,
  household_id      uuid not null references public.households(id) on delete cascade,
  create_request_id text not null check (create_request_id ~ '^[a-zA-Z0-9-]{16,96}$'),
  name              text not null check (char_length(btrim(name)) between 1 and 40),
  target_cents      bigint not null check (target_cents between 1 and 10000000000),
  saved_cents       bigint not null check (saved_cents between 0 and 10000000000),
  monthly_cents     bigint not null check (monthly_cents between 0 and 10000000000),
  target_date       date check (target_date is null or isfinite(target_date)),
  revision          integer not null default 1 check (revision >= 1),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  unique (owner_user_id, household_id, create_request_id)
);

create index savings_goals_household_idx on public.savings_goals (household_id);

create table public.savings_goal_contributions (
  goal_id       uuid not null references public.savings_goals(id) on delete cascade,
  request_id    text not null check (request_id ~ '^[a-zA-Z0-9-]{16,96}$'),
  amount_cents  bigint not null check (amount_cents between 1 and 10000000000),
  created_at    timestamptz not null default now(),
  primary key (goal_id, request_id)
);

alter table public.savings_goals enable row level security;
alter table public.savings_goal_contributions enable row level security;

create function public.current_savings_household_id()
returns uuid
language sql
stable
set search_path = ''
as $$
  select p.household_id
  from public.profiles p
  join public.household_members m
    on m.household_id = p.household_id and m.user_id = p.id
  where p.id = (select auth.uid());
$$;

create policy savings_goals_read_owner on public.savings_goals
  for select to authenticated
  using (
    owner_user_id = (select auth.uid())
    and household_id = (select public.current_savings_household_id())
  );

revoke all on public.savings_goals from public, anon, authenticated;
revoke all on public.savings_goal_contributions from public, anon, authenticated;
grant select on public.savings_goals to authenticated;

create function public.save_savings_goal(
  p_goal_id uuid,
  p_revision integer,
  p_request_id text,
  p_name text,
  p_target_cents bigint,
  p_saved_cents bigint,
  p_monthly_cents bigint,
  p_target_date date
)
returns setof public.savings_goals
language plpgsql
security definer
set search_path = ''
as $$
declare
  savings_owner uuid := auth.uid();
  savings_household uuid;
  saved public.savings_goals%rowtype;
begin
  -- Family invitation acceptance locks this same profile while changing households.
  perform 1 from public.profiles where id = savings_owner for share;
  savings_household := public.current_savings_household_id();
  if savings_owner is null or savings_household is null then
    raise exception 'Your savings workspace is unavailable.' using errcode = '42501';
  end if;

  if p_goal_id is null and p_revision is null then
    insert into public.savings_goals (
      owner_user_id, household_id, create_request_id, name,
      target_cents, saved_cents, monthly_cents, target_date
    ) values (
      savings_owner, savings_household, p_request_id, btrim(p_name),
      p_target_cents, p_saved_cents, p_monthly_cents, p_target_date
    )
    on conflict (owner_user_id, household_id, create_request_id) do nothing
    returning * into saved;

    if not found then
      select * into saved
      from public.savings_goals
      where owner_user_id = savings_owner
        and household_id = savings_household
        and create_request_id = p_request_id;

      if not found or saved.name is distinct from btrim(p_name)
          or saved.target_cents is distinct from p_target_cents
          or saved.saved_cents is distinct from p_saved_cents
          or saved.monthly_cents is distinct from p_monthly_cents
          or saved.target_date is distinct from p_target_date then
        raise exception 'This goal was already created. Review the synced goals before retrying.'
          using errcode = '23505';
      end if;
    end if;
  else
    update public.savings_goals
      set name = btrim(p_name),
          target_cents = p_target_cents,
          saved_cents = p_saved_cents,
          monthly_cents = p_monthly_cents,
          target_date = p_target_date,
          revision = revision + 1,
          updated_at = now()
    where id = p_goal_id
      and owner_user_id = savings_owner
      and household_id = savings_household
      and revision = p_revision
    returning * into saved;

    if not found then
      raise exception 'This goal changed or is unavailable. Review the latest version.'
        using errcode = '40001';
    end if;
  end if;

  return next saved;
end;
$$;

create function public.record_savings_goal_contribution(
  p_goal_id uuid,
  p_amount_cents bigint,
  p_request_id text
)
returns setof public.savings_goals
language plpgsql
security definer
set search_path = ''
as $$
declare
  saved public.savings_goals%rowtype;
  existing_amount bigint;
begin
  perform 1 from public.profiles where id = (select auth.uid()) for share;
  -- Lock the goal so concurrent contributions and edits use a consistent balance.
  select * into saved
  from public.savings_goals
  where id = p_goal_id
    and owner_user_id = (select auth.uid())
    and household_id = (select public.current_savings_household_id())
  for update;
  if not found then
    raise exception 'This goal is unavailable.' using errcode = '42501';
  end if;

  select amount_cents into existing_amount
  from public.savings_goal_contributions
  where goal_id = p_goal_id and request_id = p_request_id;
  if found then
    if existing_amount is distinct from p_amount_cents then
      raise exception 'This contribution was already recorded. Review the current balance before adding another.'
        using errcode = '23505';
    end if;

    return next saved;
    return;
  end if;

  if p_amount_cents is null or p_amount_cents < 1
      or p_amount_cents > 10000000000 - saved.saved_cents then
    raise exception 'The contribution exceeds the supported savings amount.'
      using errcode = '22023';
  end if;

  insert into public.savings_goal_contributions (goal_id, request_id, amount_cents)
  values (p_goal_id, p_request_id, p_amount_cents);

  update public.savings_goals
    set saved_cents = saved_cents + p_amount_cents,
        revision = revision + 1,
        updated_at = now()
  where id = p_goal_id
  returning * into saved;

  return next saved;
end;
$$;

create function public.delete_savings_goal(p_goal_id uuid, p_revision integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform 1 from public.profiles where id = (select auth.uid()) for share;
  delete from public.savings_goals
  where id = p_goal_id
    and owner_user_id = (select auth.uid())
    and household_id = (select public.current_savings_household_id())
    and revision = p_revision;

  if not found then
    raise exception 'This goal changed or is unavailable. Review the latest version.'
      using errcode = '40001';
  end if;
end;
$$;

-- Accepting a family invitation moves the caller's profile and only membership
-- before deleting the abandoned signup household. Preserve that caller's
-- private goals across the move. Ordinary account deletion still cascades.
create function public.move_savings_goals_from_bootstrap_household()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  moving_owner uuid := auth.uid();
  destination uuid := public.current_savings_household_id();
begin
  if moving_owner is not null and destination is not null and destination <> old.id
      and not exists (select 1 from public.household_members where household_id = old.id) then
    update public.savings_goals
      set household_id = destination, revision = revision + 1, updated_at = now()
    where household_id = old.id and owner_user_id = moving_owner;
  end if;
  return old;
end;
$$;

create trigger households_preserve_private_savings_goals
before delete on public.households
for each row execute function public.move_savings_goals_from_bootstrap_household();

revoke all on function public.move_savings_goals_from_bootstrap_household() from public, anon, authenticated;
revoke all on function public.current_savings_household_id() from public, anon;
revoke all on function public.save_savings_goal(uuid, integer, text, text, bigint, bigint, bigint, date) from public, anon;
revoke all on function public.record_savings_goal_contribution(uuid, bigint, text) from public, anon;
revoke all on function public.delete_savings_goal(uuid, integer) from public, anon;
grant execute on function public.current_savings_household_id() to authenticated;
grant execute on function public.save_savings_goal(uuid, integer, text, text, bigint, bigint, bigint, date) to authenticated;
grant execute on function public.record_savings_goal_contribution(uuid, bigint, text) to authenticated;
grant execute on function public.delete_savings_goal(uuid, integer) to authenticated;
