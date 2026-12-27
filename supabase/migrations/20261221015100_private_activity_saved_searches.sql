create table public.activity_saved_searches (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null references auth.users(id) on delete cascade,
  household_id uuid not null references public.households(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 60),
  settings jsonb not null check (jsonb_typeof(settings) = 'object' and octet_length(settings::text) <= 10000),
  revision uuid not null default gen_random_uuid()
);
create unique index activity_saved_search_name_idx
  on public.activity_saved_searches (owner_user_id, household_id, lower(name));
create index activity_saved_search_household_idx on public.activity_saved_searches (household_id);
alter table public.activity_saved_searches enable row level security;
create policy financial_mfa_gate on public.activity_saved_searches as restrictive for all to authenticated
  using ((select public.financial_mfa_authorized())) with check ((select public.financial_mfa_authorized()));
revoke all on public.activity_saved_searches from public, anon, authenticated, service_role;

create function public.activity_saved_search_actor(p_household_id uuid)
returns uuid language plpgsql stable set search_path = '' as $$
declare actor uuid := auth.uid();
begin
  if actor is null or not public.financial_mfa_authorized() or not exists (
    select 1 from public.profiles profile
    join public.household_members member on member.household_id = profile.household_id and member.user_id = profile.id
    where profile.id = actor and profile.household_id = p_household_id
  ) or exists (select 1 from public.account_deletion_requests request where request.user_id = actor)
  then raise exception 'Could not verify your saved search workspace.' using errcode = '42501'; end if;
  return actor;
end;
$$;

create function public.activity_saved_search_ids(p_settings jsonb, p_key text)
returns uuid[] language sql immutable set search_path = '' as $$
  select array(select value::uuid from jsonb_array_elements_text(p_settings->p_key) item(value));
$$;

create function public.activity_saved_search_references_available(p_household_id uuid, p_settings jsonb, p_actor uuid)
returns boolean language sql stable set search_path = '' as $$
  with visible_accounts as (
    select id, owner_user_id, visibility from public.accounts
    where household_id = p_household_id and deleted_at is null and merged_into_account_id is null
      and (owner_user_id = p_actor or visibility = 'family')
  )
  select public.activity_saved_search_ids(p_settings, 'accountIds') <@ array(select id from visible_accounts)
    and public.activity_saved_search_ids(p_settings, 'categoryIds') <@ array(
      select id from public.categories where household_id = p_household_id
    )
    and public.activity_saved_search_ids(p_settings, 'tagIds') <@ array(
      select id from public.tags where household_id = p_household_id
    )
    and public.activity_saved_search_ids(p_settings, 'merchantIds') <@ array(
      select merchant.id from public.merchants merchant join visible_accounts account on account.id = merchant.account_id
      where merchant.household_id = p_household_id and (account.owner_user_id = p_actor
        or exists (
          select 1 from public.transactions entry where entry.account_id = account.id and entry.merchant_id = merchant.id
            and entry.household_id = p_household_id and entry.deleted_at is null
        ) or exists (
          select 1 from public.transaction_rules rule where rule.account_id = account.id and rule.merchant_id = merchant.id
            and rule.household_id = p_household_id
        )
      )
    )
    and (
      (p_settings->>'scope' <> 'assigned' and not (p_settings->>'attributedToMe')::boolean)
      or ((select public.can_use_family_review(p_household_id)) and exists (select 1 from visible_accounts where visibility = 'family'))
    );
$$;

create function public.validate_activity_saved_search(p_settings jsonb)
returns void language plpgsql immutable set search_path = '' as $$
declare filter_key text;
begin
  if jsonb_typeof(p_settings) is distinct from 'object' or octet_length(p_settings::text) > 10000
    or not p_settings ?& array['query','scope','direction','period','attributedToMe','startDate','endDate','minCents','maxCents',
      'accountIds','categoryIds','merchantIds','tagIds']
    or (select count(*) from jsonb_object_keys(p_settings)) <> 13
 then raise exception 'Choose supported Activity filters before saving.' using errcode = '22023'; end if;

  if jsonb_typeof(p_settings->'query') is distinct from 'string' or char_length(p_settings->>'query') > 160
     or (p_settings->>'query') ~ '[[:cntrl:]]'
     or coalesce(p_settings->>'scope','') not in ('activity','review','assigned','hidden')
     or coalesce(p_settings->>'direction','') not in ('all','income','expense')
     or coalesce(p_settings->>'period','') not in ('all','1M','3M','6M','YTD','1Y')
     or jsonb_typeof(p_settings->'attributedToMe') is distinct from 'boolean'
     or (p_settings->>'scope' = 'hidden' and p_settings->'attributedToMe' = 'true'::jsonb)
  then raise exception 'Choose supported text and Activity filters before saving.' using errcode = '22023'; end if;

  foreach filter_key in array array['accountIds','categoryIds','merchantIds','tagIds'] loop
    if jsonb_typeof(p_settings->filter_key) is distinct from 'array' then
      raise exception 'Choose valid account, category, merchant or tag filters.' using errcode = '22023';
    end if;
    if jsonb_array_length(p_settings->filter_key) > 50 or exists (
      select 1 from jsonb_array_elements_text(p_settings->filter_key) item(value)
      where value is null or value !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
    ) then raise exception 'Choose up to 50 accounts, categories, merchants or tags per filter.' using errcode = '22023'; end if;
  end loop;

  if (p_settings->>'startDate' is null) is distinct from (p_settings->>'endDate' is null)
    or (p_settings->>'startDate' is not null and (
      p_settings->>'period' <> 'all' or p_settings->>'startDate' !~ '^\d{4}-\d{2}-\d{2}$'
      or p_settings->>'endDate' !~ '^\d{4}-\d{2}-\d{2}$'
      or not pg_input_is_valid(p_settings->>'startDate', 'date')
      or not pg_input_is_valid(p_settings->>'endDate', 'date')
      or p_settings->>'startDate' > p_settings->>'endDate'
    ))
  then raise exception 'Choose a valid date range.' using errcode = '22023'; end if;

  foreach filter_key in array array['minCents','maxCents'] loop
    if jsonb_typeof(p_settings->filter_key) not in ('null','number') or
      coalesce(p_settings->>filter_key, '0') !~ '^(0|[1-9][0-9]{0,15})$' then
      raise exception 'Enter nonnegative whole cents for the saved amount bounds.' using errcode = '22023';
    end if;
  end loop;
  if (p_settings->>'minCents')::bigint > 9007199254740991 or (p_settings->>'maxCents')::bigint > 9007199254740991
    or (p_settings->>'minCents')::bigint > (p_settings->>'maxCents')::bigint
  then raise exception 'Choose a supported amount range.' using errcode = '22023'; end if;
end;
$$;

create function public.list_activity_saved_searches(p_household_id uuid, p_include_query boolean default false)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare actor uuid := public.activity_saved_search_actor(p_household_id);
begin
  return (select coalesce(jsonb_agg(jsonb_build_object('id', search.id, 'name', search.name, 'revision', search.revision,
    'settings', case when public.activity_saved_search_references_available(p_household_id, search.settings, actor) then search.settings end,
    'query_text', case when p_include_query then search.settings->>'query' end
  ) order by lower(search.name), search.id), '[]'::jsonb)
  from public.activity_saved_searches search where search.household_id = p_household_id and search.owner_user_id = actor);
end;
$$;

create function public.open_activity_saved_search(p_household_id uuid, p_id uuid, p_revision uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  actor uuid := public.activity_saved_search_actor(p_household_id);
  definition jsonb;
begin
  select search.settings into definition from public.activity_saved_searches search
  where search.id = p_id and search.household_id = p_household_id
    and search.owner_user_id = actor and search.revision = p_revision;
  if not found or not public.activity_saved_search_references_available(p_household_id, definition, actor) then
    raise exception 'This saved search changed or a filter is unavailable. Review saved searches again.' using errcode = '40001';
  end if;
  return definition;
end;
$$;

create function public.save_activity_saved_search(
  p_household_id uuid, p_name text, p_settings jsonb, p_id uuid default null, p_revision uuid default null
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  new_revision uuid;
  clean_name text := btrim(p_name);
begin
  perform 1 from public.profiles profile where profile.id = actor for no key update;
  perform public.activity_saved_search_actor(p_household_id);
  if coalesce(char_length(clean_name),0) not between 1 and 60 or clean_name ~ '[[:cntrl:]]'
    or (p_id is null) is distinct from (p_revision is null) then
    raise exception 'Enter a saved search name of up to 60 characters.' using errcode = '22023';
  end if;
  if p_settings is not null then
    perform public.validate_activity_saved_search(p_settings);
    if not public.activity_saved_search_references_available(p_household_id, p_settings, actor) then
      raise exception 'One or more filters are unavailable. Review your filters before saving.' using errcode = '40001';
    end if;
  end if;
  if p_id is null then
    if p_settings is null then raise exception 'Choose the filters to save.' using errcode = '22023'; end if;
    if (select count(*) from public.activity_saved_searches search where search.owner_user_id = actor) >= 20 then
      raise exception 'You can keep up to 20 saved searches. Remove one to save another.' using errcode = '54000';
    end if;
    insert into public.activity_saved_searches (owner_user_id, household_id, name, settings)
      values (actor, p_household_id, clean_name, p_settings) returning revision into new_revision;
  else
    update public.activity_saved_searches search
    set name = clean_name, settings = coalesce(p_settings, search.settings), revision = gen_random_uuid()
    where search.id = p_id and search.household_id = p_household_id and search.owner_user_id = actor and search.revision = p_revision
    returning search.revision into new_revision;
    if not found then raise exception 'This saved search changed. Reopen it before making changes.' using errcode = '40001'; end if;
  end if;
  return new_revision;
exception when unique_violation then
  raise exception 'A saved search already uses this name.' using errcode = '23505';
end;
$$;

create function public.remove_activity_saved_search(p_household_id uuid, p_id uuid, p_revision uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare actor uuid := auth.uid();
begin
  perform 1 from public.profiles profile where profile.id = actor for no key update;
  perform public.activity_saved_search_actor(p_household_id);
  delete from public.activity_saved_searches search
  where search.id = p_id and search.household_id = p_household_id and search.owner_user_id = actor
    and search.revision = p_revision;
  if not found then raise exception 'This saved search changed. Reopen it before removing it.' using errcode = '40001'; end if;
end;
$$;

-- Each page must pass the same check as Open. The caller's normal ledger
-- RLS remains in force, while periods use the current household calendar.
create function public.read_saved_activity_transaction_page(
  p_household_id uuid, p_id uuid, p_revision uuid, p_limit integer,
  p_before_date date default null, p_before_id uuid default null
)
returns setof public.transactions language plpgsql stable security invoker set search_path = '' as $$
declare
  definition jsonb := public.open_activity_saved_search(p_household_id, p_id, p_revision);
  scope text := definition->>'scope';
  starting date := (definition->>'startDate')::date;
  ending date := (definition->>'endDate')::date;
  account_ids uuid[] := public.activity_saved_search_ids(definition, 'accountIds');
begin
  if cardinality(account_ids) = 0 then
    account_ids := array(select account.id from public.accounts account where account.household_id = p_household_id
      and account.deleted_at is null and account.merged_into_account_id is null);
    if cardinality(account_ids) = 0 then return; end if;
  end if;
  if definition->>'period' <> 'all' then
    select (statement_timestamp() at time zone household.timezone)::date into ending
    from public.households household where household.id = p_household_id;
    starting := case definition->>'period'
      when '1M' then (ending - interval '1 month')::date
      when '3M' then (ending - interval '3 months')::date
      when '6M' then (ending - interval '6 months')::date
      when '1Y' then (ending - interval '1 year')::date
      when 'YTD' then date_trunc('year', ending::timestamp)::date
    end;
    if starting is null then raise exception 'Could not verify the saved date range.' using errcode = '40001'; end if;
  end if;
  return query select entry.* from public.read_ledger_transaction_page(
    p_limit => p_limit, p_before_date => p_before_date, p_before_id => p_before_id,
    p_search => definition->>'query',
    p_account_ids => account_ids,
    p_category_ids => public.activity_saved_search_ids(definition, 'categoryIds'),
    p_merchant_ids => public.activity_saved_search_ids(definition, 'merchantIds'),
    p_tag_ids => public.activity_saved_search_ids(definition, 'tagIds'),
    p_family_member_id => case when (definition->>'attributedToMe')::boolean then auth.uid() end,
    p_assigned_review => scope = 'assigned', p_needs_review => case when scope = 'review' then true end,
    p_visibility => case when scope = 'hidden' then 'hidden' else 'visible' end,
    p_direction => nullif(definition->>'direction','all'),
    p_start_date => starting, p_end_date => ending,
    p_min_cents => (definition->>'minCents')::bigint, p_max_cents => (definition->>'maxCents')::bigint
  ) entry where entry.household_id = p_household_id;
end;
$$;

create function public.move_activity_searches_from_bootstrap_household()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  moving_owner uuid := auth.uid();
  destination uuid;
  search_row record;
  new_name text;
begin
  select profile.household_id into destination
  from public.profiles profile
  join public.household_members member on member.household_id = profile.household_id and member.user_id = profile.id
  where profile.id = moving_owner;
  if destination is null or destination = old.id
    or exists (select 1 from public.household_members member where member.household_id = old.id)
  then return old; end if;

  for search_row in select id, name from public.activity_saved_searches
    where household_id = old.id and owner_user_id = moving_owner order by id
  loop
    new_name := search_row.name;
    while exists (select 1 from public.activity_saved_searches search
      where search.household_id = destination and search.owner_user_id = moving_owner and lower(search.name) = lower(new_name))
    loop
      new_name := left(search_row.name, 21) || ' (' || gen_random_uuid()::text || ')';
    end loop;
    -- Keep every original filter. Missing references make the search
    -- unavailable in the destination until the owner deliberately replaces it.
    update public.activity_saved_searches set household_id = destination, name = new_name, revision = gen_random_uuid()
    where id = search_row.id and household_id = old.id and owner_user_id = moving_owner;
  end loop;
  return old;
end;
$$;

create trigger households_preserve_activity_saved_searches
before delete on public.households for each row execute function public.move_activity_searches_from_bootstrap_household();

-- Refuse a bootstrap join if someone else still owns a search in that household.
create or replace function public.household_join_resource_blockers(p_household_id uuid, p_owner_id uuid)
returns text[] language sql stable set search_path = '' as $$
  select array_remove(array[
    case when exists (select 1 from public.accounts where household_id = p_household_id)
           or exists (select 1 from public.transactions where household_id = p_household_id)
           or exists (select 1 from public.manual_transaction_requests where household_id = p_household_id)
      then 'financial_activity' end,
    case when exists (select 1 from public.plaid_items where household_id = p_household_id)
           or exists (select 1 from public.plaid_exchange_requests where household_id = p_household_id
             and local_item_id is null and closed_at is null
             and (provider_access_token is not null or lease_expires_at > clock_timestamp()))
      then 'bank_connections' end,
    case when exists (select 1 from public.transaction_rules where household_id = p_household_id)
           or exists (select 1 from public.merchants where household_id = p_household_id)
           or exists (select 1 from public.tags where household_id = p_household_id)
      then 'transaction_settings' end,
    case when exists (select 1 from public.budget_category_plans where household_id = p_household_id)
           or exists (select 1 from public.budget_month_caps where household_id = p_household_id)
           or exists (select 1 from public.budget_irregular_targets where household_id = p_household_id)
      then 'budget_plans' end,
    case when exists (select 1 from public.budget_tag_plans where household_id = p_household_id
          and owner_user_id = p_owner_id and tag_id is not null)
      then 'tag_plans' end,
    case when exists (select 1 from public.budget_tag_plans where household_id = p_household_id
          and owner_user_id = p_owner_id and tag_id is null)
      then 'orphan_tag_plans' end,
    case when exists (
      select 1 from public.family_savings_goals goal
      where goal.household_id = p_household_id and goal.creator_id = p_owner_id and goal.closed_at is null
        and exists (
          select 1 from public.family_savings_live_members(p_household_id, goal.id) member
          where member.user_id = p_owner_id and member.membership_token = goal.creator_membership_token
        )
    ) then 'family_goals' end,
    case when exists (select 1 from public.recurring_bill_plans where household_id = p_household_id and user_id = p_owner_id)
      then 'bill_plans' end,
    case when exists (select 1 from public.savings_goals where household_id = p_household_id and owner_user_id <> p_owner_id)
           or exists (select 1 from public.saved_reports where household_id = p_household_id and owner_user_id <> p_owner_id)
           or exists (select 1 from public.activity_saved_searches where household_id = p_household_id and owner_user_id <> p_owner_id)
           or exists (select 1 from public.budget_tag_plans where household_id = p_household_id and owner_user_id <> p_owner_id)
           or exists (select 1 from public.recurring_bill_plans where household_id = p_household_id and user_id <> p_owner_id)
      then 'retained_records' end,
    case when exists (select 1 from public.family_invitations where household_id = p_household_id
            and accepted_at is null and revoked_at is null and expires_at > now())
      then 'open_invitations' end,
    case when exists (select 1 from public.households where id = p_household_id and name <> 'My Household')
      then 'renamed_household' end,
    case when public.household_category_configuration(p_household_id) is distinct from (
      select configuration from public.family_bootstrap_category_configuration
    ) then 'custom_categories' end
  ], null);
$$;

revoke all on function public.activity_saved_search_actor(uuid),
  public.activity_saved_search_ids(jsonb, text),
  public.activity_saved_search_references_available(uuid, jsonb, uuid),
  public.validate_activity_saved_search(jsonb),
  public.move_activity_searches_from_bootstrap_household(),
  public.list_activity_saved_searches(uuid, boolean), public.open_activity_saved_search(uuid, uuid, uuid),
  public.save_activity_saved_search(uuid, text, jsonb, uuid, uuid), public.remove_activity_saved_search(uuid, uuid, uuid),
  public.read_saved_activity_transaction_page(uuid, uuid, uuid, integer, date, uuid)
  from public, anon, authenticated, service_role;
-- UUID extraction is a pure parser used by the RLS-preserving page function.
grant execute on function public.activity_saved_search_ids(jsonb, text),
  public.list_activity_saved_searches(uuid, boolean), public.open_activity_saved_search(uuid, uuid, uuid),
  public.save_activity_saved_search(uuid, text, jsonb, uuid, uuid), public.remove_activity_saved_search(uuid, uuid, uuid),
  public.read_saved_activity_transaction_page(uuid, uuid, uuid, integer, date, uuid) to authenticated;
