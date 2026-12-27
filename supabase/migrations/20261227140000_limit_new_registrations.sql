create schema mintea_registration;
revoke all on schema mintea_registration from public, anon, authenticated, service_role;

create table mintea_registration.policy (
  singleton boolean primary key default true check (singleton),
  activated boolean not null default false,
  lifetime_limit bigint check (lifetime_limit >= 0),
  used bigint not null default 0 check (used >= 0),
  check ((activated and lifetime_limit is not null) or
    (not activated and lifetime_limit is null and used = 0))
);
insert into mintea_registration.policy default values;
revoke all on mintea_registration.policy from public, anon, authenticated, service_role;
alter table mintea_registration.policy enable row level security;

create function mintea_registration.keep_lifetime_usage()
returns trigger language plpgsql set search_path = '' as $$
begin
  -- Replacing the singleton with its defaults would reopen registration.
  if tg_op <> 'UPDATE' then
    raise exception 'The registration allowance policy cannot be removed' using errcode = '23514';
  end if;
  if old.activated and (new.activated is not true or new.used < old.used) then
    raise exception 'The registration allowance cannot be reset' using errcode = '23514';
  end if;
  return new;
end;
$$;
create trigger registration_keep_lifetime_usage before update or delete on mintea_registration.policy
  for each row execute function mintea_registration.keep_lifetime_usage();
create trigger registration_keep_policy_on_truncate before truncate on mintea_registration.policy
  for each statement execute function mintea_registration.keep_lifetime_usage();

create function public.mintea_registration_available()
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((
    select (not activated and lifetime_limit is null and used = 0)
      or (activated and used >= 0 and used < lifetime_limit)
    from mintea_registration.policy where singleton
  ), false);
$$;

create function mintea_registration.claim()
returns boolean language plpgsql set search_path = '' as $$
declare
  limits mintea_registration.policy%rowtype;
begin
  -- Auth creation, the initial household, and this debit share one transaction.
  select * into limits from mintea_registration.policy where singleton for update;
  if not found then return false; end if;
  if not limits.activated and limits.lifetime_limit is null and limits.used = 0 then return true; end if;
  if limits.activated and limits.used >= 0 and limits.used < limits.lifetime_limit then
    update mintea_registration.policy set used = used + 1 where singleton;
    return found;
  end if;
  return false;
end;
$$;

create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  new_household uuid;
  selected_zone text := nullif(new.raw_user_meta_data ->> 'timezone', '');
  pending boolean := not public.is_valid_reporting_timezone(selected_zone);
begin
  if not mintea_registration.claim() then
    raise exception 'New accounts are unavailable' using errcode = 'P0001';
  end if;
  if pending then selected_zone := 'UTC'; end if;

  insert into public.households (name, timezone, initial_timezone_pending)
    values ('My Household', selected_zone, pending)
    returning id into new_household;
  insert into public.household_members (household_id, user_id, role)
    values (new_household, new.id, 'owner');
  insert into public.profiles (id, household_id, display_name, timezone)
    values (new.id, new_household,
      coalesce(new.raw_user_meta_data ->> 'display_name', split_part(new.email, '@', 1)), selected_zone);
  perform public.seed_default_categories(new_household);
  return new;
end;
$$;

revoke all on all functions in schema mintea_registration from public, anon, authenticated, service_role;
revoke all on function public.handle_new_user(), public.mintea_registration_available() from public, anon, authenticated, service_role;
grant execute on function public.mintea_registration_available() to anon, authenticated;

do $release$
begin
  update mintea_deploy.backend set contract = '20261227140000', revision = null
    where singleton and contract = '20261227130000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
