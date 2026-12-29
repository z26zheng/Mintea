-- The lifetime allowance is a budget, independent of who may join. Both
-- markets start closed, even when upgrading a project with unused capacity.
create table mintea_registration.launch (
  singleton boolean primary key default true check (singleton),
  us_email boolean not null default false,
  ca_outside_quebec_email boolean not null default false
);
insert into mintea_registration.launch default values;

-- A preflight contains no email, address, date of birth, device or user ID.
-- Only successful self-declarations can reach this queue. Keep a bounded set
-- of short-lived, single-use handles, never the raw value returned to a client.
create table mintea_registration.pending_signup (
  digest bytea primary key check (octet_length(digest) = 32),
  market text not null check (market in ('US', 'CA-excluding-QC')),
  notice text not null,
  declared_at timestamptz not null
);
create index signup_expiry on mintea_registration.pending_signup (declared_at);

-- A declaration is evidence of the choice at signup only. It cannot grant
-- bank, Family, messaging, payment, or other optional product permissions.
create table mintea_registration.declarations (
  user_id uuid primary key references auth.users(id) on delete cascade,
  market text not null check (market in ('US', 'CA-excluding-QC')),
  notice text not null,
  declared_at timestamptz not null,
  registered_at timestamptz not null default clock_timestamp(),
  withdrawn_at timestamptz
);
alter table mintea_registration.launch enable row level security;
alter table mintea_registration.pending_signup enable row level security;
alter table mintea_registration.declarations enable row level security;
revoke all on all tables in schema mintea_registration from public, anon, authenticated, service_role;

create function mintea_registration.cancel_pending_signups()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  -- Closing and reopening a cohort must never revive an old form.
  delete from mintea_registration.pending_signup;
  return null;
end;
$$;
create trigger invalidate_signup_forms after update or insert or delete or truncate on mintea_registration.launch
  for each statement execute function mintea_registration.cancel_pending_signups();

create function mintea_registration.capacity_available()
returns boolean language sql stable set search_path = '' as $$
  select coalesce((
    select (not activated and lifetime_limit is null and used = 0)
      or (activated and used >= 0 and used < lifetime_limit)
    from mintea_registration.policy where singleton
  ), false);
$$;

-- The old endpoint serves clients that cannot collect an eligibility declaration.
create or replace function public.mintea_registration_available()
returns boolean language sql stable security definer set search_path = '' as $$
  select false;
$$;

create function public.mintea_signup_open()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select from mintea_registration.launch
    where singleton and (us_email or ca_outside_quebec_email))
    and mintea_registration.capacity_available();
$$;

create function public.begin_mintea_signup(p_market text, p_adult boolean, p_notice text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  ticket uuid;
  issued timestamptz;
begin
  if p_adult is not true or p_notice is distinct from 'manual-account-2026-12-28'
      or p_market is null or p_market not in ('US', 'CA-excluding-QC') then
    return null;
  end if;
  perform 1 from mintea_registration.launch
    where singleton and ((p_market = 'US' and us_email)
      or (p_market = 'CA-excluding-QC' and ca_outside_quebec_email)) for update;
  if not found or not mintea_registration.capacity_available() then return null; end if;
  issued := clock_timestamp();
  delete from mintea_registration.pending_signup where declared_at <= issued - interval '15 minutes';
  if (select count(*) from mintea_registration.pending_signup) >= 2048 then return null; end if;
  ticket := gen_random_uuid();
  insert into mintea_registration.pending_signup (digest, market, notice, declared_at)
    values (sha256(convert_to(ticket::text, 'UTF8')), p_market, p_notice, issued);
  return ticket;
end;
$$;

create function mintea_registration.record_signup(p_user auth.users)
returns void language plpgsql set search_path = '' as $$
declare
  issued mintea_registration.pending_signup%rowtype;
  approved mintea_registration.launch%rowtype;
  ticket text := p_user.raw_user_meta_data ->> 'mintea_signup';
begin
  select * into approved from mintea_registration.launch where singleton for share;
  if not found or not (approved.us_email or approved.ca_outside_quebec_email)
      or ticket is null or length(ticket) <> 36 then
    raise exception 'New accounts are unavailable' using errcode = 'P0001';
  end if;
  -- Auth supplies these fields. Never take the provider from user metadata.
  -- No implicit signup through social login, invitations, anonymous or OTP flows.
  if p_user.raw_app_meta_data ->> 'provider' is distinct from 'email'
      or nullif(p_user.encrypted_password, '') is null or nullif(p_user.email, '') is null
      or p_user.invited_at is not null or p_user.is_anonymous is not false
      or p_user.is_sso_user is not false or nullif(p_user.phone, '') is not null then
    raise exception 'New accounts are unavailable' using errcode = 'P0001';
  end if;
  delete from mintea_registration.pending_signup
    where digest = sha256(convert_to(ticket, 'UTF8')) returning * into issued;
  if not found or issued.notice <> 'manual-account-2026-12-28'
      or issued.declared_at <= clock_timestamp() - interval '15 minutes' or issued.declared_at > clock_timestamp()
      or not ((issued.market = 'US' and approved.us_email)
        or (issued.market = 'CA-excluding-QC' and approved.ca_outside_quebec_email)) then
    raise exception 'New accounts are unavailable' using errcode = 'P0001';
  end if;
  insert into mintea_registration.declarations (user_id, market, notice, declared_at)
    values (p_user.id, issued.market, issued.notice, issued.declared_at);
end;
$$;

-- Keep the original transaction boundary. A failed profile, exhausted budget
-- or competing signup rolls back the new Auth row and the declaration together.
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  new_household uuid;
  selected_zone text := nullif(new.raw_user_meta_data ->> 'timezone', '');
  pending boolean := not public.is_valid_reporting_timezone(selected_zone);
begin
  perform mintea_registration.record_signup(new);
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

-- A move or withdrawal never asks for the new address and never removes
-- access to account recovery, exports, support, withdrawal or deletion.
create function public.withdraw_mintea_declaration()
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or not coalesce(public.financial_mfa_authorized(), false) then
    raise exception 'Verify your sign-in to continue.' using errcode = '42501';
  end if;
  update mintea_registration.declarations set withdrawn_at = clock_timestamp()
    where user_id = auth.uid() and withdrawn_at is null;
end;
$$;

revoke all on all functions in schema mintea_registration from public, anon, authenticated, service_role;
revoke all on function public.handle_new_user(), public.mintea_registration_available(),
  public.mintea_signup_open(), public.begin_mintea_signup(text, boolean, text), public.withdraw_mintea_declaration()
  from public, anon, authenticated, service_role;
grant execute on function public.mintea_registration_available(), public.mintea_signup_open() to anon, authenticated;
grant execute on function public.begin_mintea_signup(text, boolean, text) to anon;
grant execute on function public.withdraw_mintea_declaration() to authenticated;

do $release$
begin
  update mintea_deploy.backend set contract = '20261228085500', revision = null
    where singleton and contract = '20261228085000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
