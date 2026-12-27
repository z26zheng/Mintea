-- Filter the stored transaction denomination before slicing a ledger page.
-- Older clients retain their original RPC signatures and non-currency behavior.

create function public.read_ledger_transaction_page_v2(
  p_limit integer, p_currency text, p_offset integer default 0, p_before_date date default null, p_before_id uuid default null,
  p_search text default null, p_account_ids uuid[] default null, p_category_ids uuid[] default null,
  p_merchant_ids uuid[] default null, p_tag_ids uuid[] default null, p_family_member_id uuid default null,
  p_assigned_review boolean default false, p_start_date date default null, p_end_date date default null,
  p_min_cents bigint default null, p_max_cents bigint default null, p_needs_review boolean default null,
  p_visibility text default 'visible', p_direction text default null
)
returns setof public.transactions language sql stable security invoker set search_path = '' as $$
  with criteria as (
    select nullif(lower(btrim(p_search)), '') as search,
      coalesce(cardinality(p_category_ids), 0) > 0 or coalesce(cardinality(p_merchant_ids), 0) > 0
        or coalesce(cardinality(p_tag_ids), 0) > 0 as allocation_mode
  )
  select entry.*
  from public.transactions entry
  cross join criteria
  left join public.transactions original on original.id = entry.parent_id and original.parent_id is null
    and original.account_id = entry.account_id and original.household_id = entry.household_id
    and original.date = entry.date and upper(btrim(original.currency)) = upper(btrim(entry.currency))
    and original.deleted_at is null
  where (select public.financial_mfa_authorized()) and entry.deleted_at is null
    and (p_currency is null or (p_currency ~ '^[A-Z]{3}$' and upper(btrim(entry.currency)) = p_currency))
    and (entry.parent_id is null or original.id is not null)
    and case when criteria.allocation_mode then
      not entry.has_splits and not exists (
        select 1 from public.transactions child where child.parent_id = entry.id
          and child.account_id = entry.account_id and child.household_id = entry.household_id
          and child.date = entry.date and upper(btrim(child.currency)) = upper(btrim(entry.currency))
          and child.deleted_at is null
      )
      else entry.parent_id is null
        -- A child hidden independently has no original row in this scope.
        or (p_visibility = 'hidden' and entry.is_hidden and not original.is_hidden)
      end
    and case p_visibility
      when 'all' then true
      when 'hidden' then entry.is_hidden or coalesce(original.is_hidden, false)
      when 'visible' then not entry.is_hidden and not coalesce(original.is_hidden, false)
      else false end
    and (p_start_date is null or entry.date >= p_start_date) and (p_end_date is null or entry.date <= p_end_date)
    and ((p_before_date is null and p_before_id is null) or (entry.date, entry.id) < (p_before_date, p_before_id))
    and (coalesce(cardinality(p_account_ids), 0) = 0 or entry.account_id = any(p_account_ids))
    and (coalesce(cardinality(p_category_ids), 0) = 0 or entry.category_id = any(p_category_ids)
      or (entry.category_id is null and exists (
        select 1 from public.categories category where category.id = any(p_category_ids)
          and category.household_id = entry.household_id and category.system_key = 'uncategorized'
      )))
    and (coalesce(cardinality(p_merchant_ids), 0) = 0 or entry.merchant_id = any(p_merchant_ids))
    and (coalesce(cardinality(p_tag_ids), 0) = 0 or exists (
      select 1 from public.transaction_tags tag where tag.transaction_id in (entry.id, original.id)
        and tag.household_id = entry.household_id and tag.tag_id = any(p_tag_ids)
    ))
    and (p_family_member_id is null or (not entry.is_hidden and exists (
      select 1 from public.family_transaction_attributions attribution
      where attribution.transaction_id = coalesce(original.id, entry.id) and attribution.account_id = entry.account_id
        and attribution.household_id = entry.household_id and attribution.member_user_id = p_family_member_id
    )))
    and (not p_assigned_review or (not entry.is_hidden and exists (
      select 1 from public.family_transaction_review_assignments assignment
      where assignment.transaction_id = coalesce(original.id, entry.id) and assignment.account_id = entry.account_id
        and assignment.household_id = entry.household_id and assignment.reviewer_user_id = (select auth.uid())
    )))
    and (p_needs_review is null or coalesce(original.needs_review, entry.needs_review) = p_needs_review)
    and (p_direction is null or (p_direction = 'income' and entry.amount_cents > 0)
      or (p_direction = 'expense' and entry.amount_cents < 0))
    and (p_min_cents is null or entry.amount_cents >= p_min_cents or entry.amount_cents <= -p_min_cents)
    and (p_max_cents is null or entry.amount_cents between -p_max_cents and p_max_cents)
    and (criteria.search is null or public.ledger_matches_literal(entry, criteria.search)
      or (original.id is not null and public.ledger_matches_literal(original, criteria.search))
      or (not criteria.allocation_mode and exists (
        select 1 from public.transactions child where child.parent_id = entry.id
          and child.account_id = entry.account_id and child.household_id = entry.household_id
          and child.date = entry.date and upper(btrim(child.currency)) = upper(btrim(entry.currency))
          and child.deleted_at is null and (p_visibility <> 'visible' or not child.is_hidden)
          and public.ledger_matches_literal(child, criteria.search)
      )))
  order by entry.date desc, entry.id desc
  limit greatest(1, least(p_limit, 1000)) offset greatest(0, p_offset);
$$;

-- Leave the previous invoker untouched. An old caller with an explicit
-- EXECUTE grant need not have permission to call the authenticated v2 API.

-- Optional currency extends the saved definition without rewriting existing rows.

alter function public.validate_activity_saved_search(jsonb) rename to validate_activity_saved_search_base;

create function public.validate_activity_saved_search(p_settings jsonb)
returns void language plpgsql immutable set search_path = '' as $$
begin
  if jsonb_typeof(p_settings) is distinct from 'object' or octet_length(p_settings::text) > 10000 then
    raise exception 'Choose supported Activity filters before saving.' using errcode = '22023';
  end if;
  if p_settings ? 'currency' and (
    jsonb_typeof(p_settings->'currency') not in ('null', 'string')
    or (p_settings->>'currency') !~ '^[A-Z]{3}$'
  ) then raise exception 'Choose a valid Activity currency.' using errcode = '22023'; end if;
  perform public.validate_activity_saved_search_base(p_settings - 'currency');
end;
$$;

create function public.list_activity_saved_searches_for_client(
  p_household_id uuid, p_include_query boolean, p_currency_supported boolean
)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare actor uuid := public.activity_saved_search_actor(p_household_id);
begin
  return (select coalesce(jsonb_agg(jsonb_build_object('id', search.id, 'name', search.name, 'revision', search.revision,
    'settings', case when (p_currency_supported or not (search.settings ? 'currency'))
      and public.activity_saved_search_references_available(p_household_id, search.settings, actor) then search.settings end,
    'query_text', case when p_include_query then search.settings->>'query' end
  ) order by lower(search.name), search.id), '[]'::jsonb)
  from public.activity_saved_searches search where search.household_id = p_household_id and search.owner_user_id = actor);
end;
$$;

create or replace function public.list_activity_saved_searches(p_household_id uuid, p_include_query boolean default false)
returns jsonb language sql stable security definer set search_path = '' as $$
  select public.list_activity_saved_searches_for_client(p_household_id, p_include_query, false);
$$;

create function public.list_activity_saved_searches_v2(p_household_id uuid, p_include_query boolean default false)
returns jsonb language sql stable security definer set search_path = '' as $$
  select public.list_activity_saved_searches_for_client(p_household_id, p_include_query, true);
$$;

create function public.open_activity_saved_search_v2(p_household_id uuid, p_id uuid, p_revision uuid)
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

create or replace function public.open_activity_saved_search(p_household_id uuid, p_id uuid, p_revision uuid)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare definition jsonb := public.open_activity_saved_search_v2(p_household_id, p_id, p_revision);
begin
  if definition ? 'currency' then
    raise exception 'Update Mintea to open this currency-filtered search.' using errcode = '0A000';
  end if;
  return definition;
end;
$$;

create or replace function public.save_activity_saved_search(
  p_household_id uuid, p_name text, p_settings jsonb, p_id uuid default null, p_revision uuid default null
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  new_revision uuid;
  clean_name text := btrim(p_name);
  currency_supported boolean := coalesce(p_settings ? 'currency', false);
  definition jsonb := case when p_settings->'currency' = 'null'::jsonb then p_settings - 'currency' else p_settings end;
begin
  perform 1 from public.profiles profile where profile.id = actor for no key update;
  perform public.activity_saved_search_actor(p_household_id);
  if coalesce(char_length(clean_name),0) not between 1 and 60 or clean_name ~ '[[:cntrl:]]'
    or (p_id is null) is distinct from (p_revision is null) then
    raise exception 'Enter a saved search name of up to 60 characters.' using errcode = '22023';
  end if;
  if p_settings is not null then
    perform public.validate_activity_saved_search(p_settings);
    if not public.activity_saved_search_references_available(p_household_id, definition, actor) then
      raise exception 'One or more filters are unavailable. Review your filters before saving.' using errcode = '40001';
    end if;
  end if;
  if p_id is null then
    if p_settings is null then raise exception 'Choose the filters to save.' using errcode = '22023'; end if;
    if (select count(*) from public.activity_saved_searches search where search.owner_user_id = actor) >= 20 then
      raise exception 'You can keep up to 20 saved searches. Remove one to save another.' using errcode = '54000';
    end if;
    insert into public.activity_saved_searches (owner_user_id, household_id, name, settings)
      values (actor, p_household_id, clean_name, definition) returning revision into new_revision;
  else
    update public.activity_saved_searches search
    set name = clean_name, settings = coalesce(definition, search.settings), revision = gen_random_uuid()
    where search.id = p_id and search.household_id = p_household_id and search.owner_user_id = actor and search.revision = p_revision
      and (p_settings is null or currency_supported or not (search.settings ? 'currency'))
    returning search.revision into new_revision;
    if not found and p_settings is not null and not currency_supported and exists (
      select 1 from public.activity_saved_searches search
      where search.id = p_id and search.household_id = p_household_id and search.owner_user_id = actor
        and search.revision = p_revision and search.settings ? 'currency'
    ) then raise exception 'Update Mintea to change the filters in this search.' using errcode = '0A000'; end if;
    if not found then raise exception 'This saved search changed. Reopen it before making changes.' using errcode = '40001'; end if;
  end if;
  return new_revision;
exception when unique_violation then
  raise exception 'A saved search already uses this name.' using errcode = '23505';
end;
$$;

create or replace function public.read_saved_activity_transaction_page(
  p_household_id uuid, p_id uuid, p_revision uuid, p_limit integer,
  p_before_date date default null, p_before_id uuid default null
)
returns setof public.transactions language plpgsql stable security invoker set search_path = '' as $$
declare
  definition jsonb := public.open_activity_saved_search_v2(p_household_id, p_id, p_revision);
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
  return query select entry.* from public.read_ledger_transaction_page_v2(
    p_limit => p_limit, p_currency => definition->>'currency', p_before_date => p_before_date, p_before_id => p_before_id,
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

revoke all on function public.validate_activity_saved_search(jsonb),
  public.list_activity_saved_searches_for_client(uuid, boolean, boolean),
  public.list_activity_saved_searches_v2(uuid, boolean),
  public.open_activity_saved_search_v2(uuid, uuid, uuid),
  public.read_ledger_transaction_page_v2(integer, text, integer, date, uuid, text, uuid[], uuid[], uuid[], uuid[], uuid,
    boolean, date, date, bigint, bigint, boolean, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.list_activity_saved_searches_v2(uuid, boolean),
  public.open_activity_saved_search_v2(uuid, uuid, uuid),
  public.read_ledger_transaction_page_v2(integer, text, integer, date, uuid, text, uuid[], uuid[], uuid[], uuid[], uuid,
    boolean, date, date, bigint, bigint, boolean, text, text)
  to authenticated;

do $release$
declare rpc text;
begin
  foreach rpc in array array[
    'public.list_activity_saved_searches_v2(uuid,boolean)',
    'public.open_activity_saved_search_v2(uuid,uuid,uuid)',
    'public.read_ledger_transaction_page_v2(integer,text,integer,date,uuid,text,uuid[],uuid[],uuid[],uuid[],uuid,boolean,date,date,bigint,bigint,boolean,text,text)'
  ] loop
    if not has_function_privilege('authenticated', rpc, 'EXECUTE') or has_function_privilege('anon', rpc, 'EXECUTE')
      or has_function_privilege('service_role', rpc, 'EXECUTE') then
      raise exception 'Could not verify Activity currency permissions for %', rpc;
    end if;
  end loop;
  update mintea_deploy.backend set contract = '20261223013000', revision = null
    where singleton and contract = '20261222161000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
