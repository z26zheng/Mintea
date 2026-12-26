-- Record only owner-initiated access changes from this installation onward.
-- Account titles and membership identities are deliberately kept out of history.
create table public.family_account_visibility_recording (
  singleton boolean primary key default true check (singleton),
  started_at timestamptz not null default clock_timestamp()
);

create table public.family_account_visibility_history (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.accounts on delete cascade,
  owner_user_id uuid not null references auth.users on delete cascade,
  household_id uuid not null references public.households on delete cascade,
  recorded_at timestamptz not null default clock_timestamp(),
  visibility text not null check (visibility in ('family', 'private')),
  other_members integer not null check (other_members >= 0 and (visibility = 'family' or other_members = 0))
);

create index family_account_visibility_history_scope_idx
  on public.family_account_visibility_history (owner_user_id, household_id, recorded_at desc, id desc);
create index family_account_visibility_history_account_idx
  on public.family_account_visibility_history (account_id);

alter table public.family_account_visibility_recording enable row level security;
alter table public.family_account_visibility_history enable row level security;

create policy financial_mfa_gate on public.family_account_visibility_recording as restrictive for all to authenticated
  using ((select public.financial_mfa_authorized())) with check ((select public.financial_mfa_authorized()));
create policy financial_mfa_gate on public.family_account_visibility_history as restrictive for all to authenticated
  using ((select public.financial_mfa_authorized())) with check ((select public.financial_mfa_authorized()));

revoke all on public.family_account_visibility_recording, public.family_account_visibility_history
  from public, anon, authenticated;

create function public.record_family_account_visibility()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  audience_size integer := 0;
begin
  if tg_op = 'UPDATE' then
    -- A new owner, household, or later restoration must never inherit the old history.
    if new.owner_user_id is distinct from old.owner_user_id or new.household_id is distinct from old.household_id
      or new.deleted_at is not null or new.merged_into_account_id is not null then
      delete from public.family_account_visibility_history event where event.account_id = old.id;
      return new;
    end if;
    if new.visibility is not distinct from old.visibility then return new; end if;
  elsif new.visibility <> 'family' or new.deleted_at is not null or new.merged_into_account_id is not null then
    return new;
  end if;

  if new.owner_user_id is distinct from auth.uid() or not exists (
    select 1 from public.profiles profile
    join public.household_members member on member.user_id = profile.id and member.household_id = profile.household_id
    where profile.id = new.owner_user_id and profile.household_id = new.household_id
  ) then return new; end if;

  -- The existing account write guard holds the household key-share lock for
  -- new accounts and visibility writes. The join and deletion paths take the
  -- conflicting household lock before editing the roster.
  if new.visibility = 'family' then
    select count(*)::integer into audience_size from public.household_members member
    where member.household_id = new.household_id and member.user_id <> new.owner_user_id;
  end if;

  insert into public.family_account_visibility_history (account_id, owner_user_id, household_id, visibility, other_members)
  values (new.id, new.owner_user_id, new.household_id, new.visibility, audience_size);
  return new;
end;
$$;
revoke all on function public.record_family_account_visibility() from public, anon, authenticated;

create trigger accounts_record_family_visibility
after insert or update of visibility, household_id, owner_user_id, deleted_at, merged_into_account_id on public.accounts
for each row execute function public.record_family_account_visibility();

-- Install the trigger before capturing the cutoff so concurrent account writes
-- that precede installation are never represented as recorded history.
insert into public.family_account_visibility_recording default values;

create function public.read_my_family_sharing_history(
  p_household_id uuid, p_before_at timestamptz default null, p_before_id uuid default null
)
returns table (
  recording_started_at timestamptz, events jsonb, next_before_at timestamptz, next_before_id uuid
)
language plpgsql stable security definer set search_path = '' as $$
declare
  reader uuid := auth.uid();
begin
  if reader is null or not coalesce(public.financial_mfa_authorized(), false) or not exists (
    select 1 from public.profiles profile
    join public.household_members member on member.user_id = profile.id and member.household_id = profile.household_id
    where profile.id = reader and profile.household_id = p_household_id
  ) then
    raise exception 'Your current family access could not be verified.' using errcode = '42501';
  end if;
  if (p_before_at is null) <> (p_before_id is null) then
    raise exception 'Invalid sharing history cursor.' using errcode = '22023';
  end if;

  return query
  with candidates as materialized (
    select event.id, event.account_id, event.recorded_at, event.visibility, event.other_members,
           account.visibility as current_visibility
    from public.family_account_visibility_history event
    join public.accounts account on account.id = event.account_id
      and account.owner_user_id = reader and account.household_id = p_household_id
      and account.deleted_at is null and account.merged_into_account_id is null
    where event.owner_user_id = reader and event.household_id = p_household_id
      and (p_before_id is null or (event.recorded_at, event.id) < (p_before_at, p_before_id))
    order by event.recorded_at desc, event.id desc
    limit 21
  ), page as materialized (
    select * from candidates order by recorded_at desc, id desc limit 20
  ), next_page as (
    select page.recorded_at, page.id from page
    where (select count(*) from candidates) > 20
    order by page.recorded_at, page.id limit 1
  )
  select recording.started_at,
    (select coalesce(jsonb_agg(to_jsonb(page) order by page.recorded_at desc, page.id desc), '[]'::jsonb) from page),
    next_page.recorded_at, next_page.id
  from public.family_account_visibility_recording recording left join next_page on true;
end;
$$;

revoke all on function public.read_my_family_sharing_history(uuid, timestamptz, uuid) from public, anon, authenticated;
grant execute on function public.read_my_family_sharing_history(uuid, timestamptz, uuid) to authenticated;
