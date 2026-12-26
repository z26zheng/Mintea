-- An irregular plan can be the only thing in a signup household. Keep it
-- intact if someone accepts an invite, including during an in-flight Link.
create or replace function public.household_has_unmovable_resources(p_household_id uuid, p_owner_id uuid)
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
    or exists (select 1 from public.budget_irregular_targets where household_id = p_household_id)
    or exists (select 1 from public.plaid_exchange_requests
      where household_id = p_household_id and local_item_id is null and closed_at is null
        and (provider_access_token is not null or lease_expires_at > clock_timestamp()))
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

-- An explicit UTC choice looks exactly like a missing time zone in older
-- rows. Leave all existing choices alone. Only a new signup without valid
-- timezone metadata gets a single opportunity to adopt the device zone.
alter table public.households add column initial_timezone_pending boolean not null default false;

create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  new_household uuid;
  selected_zone text := nullif(new.raw_user_meta_data ->> 'timezone', '');
  pending boolean := not public.is_valid_reporting_timezone(selected_zone);
begin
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

-- Applies to explicit settings changes (including choosing UTC) and managed
-- changes. The update of the column itself counts as a deliberate choice.
create function public.resolve_initial_timezone()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.initial_timezone_pending := false;
  return new;
end;
$$;
revoke all on function public.resolve_initial_timezone() from public, anon, authenticated;
create trigger resolve_initial_timezone before update of timezone on public.households
  for each row execute function public.resolve_initial_timezone();

create function public.initialize_reporting_timezone(p_timezone text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  target uuid;
begin
  if caller is null or not public.financial_mfa_authorized() then
    raise exception 'Verify your sign-in.' using errcode = '42501';
  end if;
  if not public.is_valid_reporting_timezone(p_timezone) then
    raise exception 'Invalid reporting time zone.' using errcode = '22023';
  end if;

  select profile.household_id into target
    from public.profiles profile join public.households household on household.id = profile.household_id
    where profile.id = caller and household.initial_timezone_pending
    for update of profile;
  if not found then return false; end if;

  -- Serialize with explicit changes and the household invitation flow. Never
  -- infer that a family is new from the accounts one member happens to see.
  perform 1 from public.households
    where id = target and timezone = 'UTC' and initial_timezone_pending for update;
  if not found then return false; end if;

  if not exists (select 1 from public.household_members
      where user_id = caller and household_id = target and role = 'owner')
    or exists (select 1 from public.household_members where household_id = target and user_id <> caller)
    or public.household_has_unmovable_resources(target, caller)
    or exists (select 1 from public.savings_goals where household_id = target)
    or exists (select 1 from public.saved_reports where household_id = target)
  then
    update public.households set initial_timezone_pending = false where id = target;
    return false;
  end if;

  update public.households set timezone = p_timezone where id = target;
  update public.profiles set timezone = p_timezone where id = caller and household_id = target;
  return p_timezone <> 'UTC';
end;
$$;
revoke all on function public.initialize_reporting_timezone(text) from public, anon;
grant execute on function public.initialize_reporting_timezone(text) to authenticated;
