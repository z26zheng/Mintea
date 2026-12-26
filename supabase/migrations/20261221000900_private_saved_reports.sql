-- Persist a private view configuration, containing filter IDs and display
-- choices. Transactions, account names, and computed totals stay out of it.
create table public.saved_reports (
  id            uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null references auth.users(id) on delete cascade,
  household_id  uuid not null references public.households(id) on delete cascade,
  name          text not null check (char_length(btrim(name)) between 1 and 60),
  settings      jsonb not null check (
    jsonb_typeof(settings) = 'object' and octet_length(settings::text) <= 24000
  ),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

create unique index saved_reports_owner_household_name_idx
  on public.saved_reports (owner_user_id, household_id, lower(btrim(name)));
create index saved_reports_household_idx on public.saved_reports (household_id);

create trigger saved_reports_updated_at
before update on public.saved_reports
for each row execute function public.set_updated_at();

alter table public.saved_reports enable row level security;
create policy saved_reports_owner on public.saved_reports
  for all to authenticated
  using (
    owner_user_id = (select auth.uid())
    and household_id = (
      select p.household_id from public.profiles p where p.id = (select auth.uid())
    )
    and household_id in (select public.current_household_ids())
  )
  with check (
    owner_user_id = (select auth.uid())
    and household_id = (
      select p.household_id from public.profiles p where p.id = (select auth.uid())
    )
    and household_id in (select public.current_household_ids())
  );

revoke all on public.saved_reports from public, anon, authenticated;
grant select, insert, delete on public.saved_reports to authenticated;
grant update (name, settings) on public.saved_reports to authenticated;

-- Family invitation acceptance has already moved the caller and their only
-- membership when it removes the empty signup household. Keep private views.
create function public.move_saved_reports_from_bootstrap_household()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  moving_owner uuid := auth.uid();
  destination uuid;
begin
  select p.household_id into destination
  from public.profiles p
  join public.household_members m on m.household_id = p.household_id and m.user_id = p.id
  where p.id = moving_owner;

  if destination is not null and destination <> old.id
      and not exists (select 1 from public.household_members where household_id = old.id) then
    update public.saved_reports moved
    set household_id = destination,
        name = case when exists (
          select 1 from public.saved_reports existing
          where existing.owner_user_id = moving_owner and existing.household_id = destination
            and lower(btrim(existing.name)) = lower(btrim(moved.name))
        ) then left(moved.name, 46) || ' (' || left(moved.id::text, 8) || ')'
        else moved.name end
    where moved.household_id = old.id and moved.owner_user_id = moving_owner;
  end if;
  return old;
end;
$$;

create trigger households_preserve_saved_reports
before delete on public.households
for each row execute function public.move_saved_reports_from_bootstrap_household();

revoke all on function public.move_saved_reports_from_bootstrap_household() from public, anon, authenticated;
