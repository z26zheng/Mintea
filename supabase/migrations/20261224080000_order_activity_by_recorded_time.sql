-- Page older clients by date and ID through the existing RPCs. The new
-- reads use the recorded time and purchase ID before the row ID.

create function public.read_ledger_transaction_page_v3(
  p_limit integer, p_currency text, p_offset integer default 0, p_before_date date default null,
  p_before_created_at timestamptz default null, p_before_purchase_id uuid default null,
  p_before_id uuid default null,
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
    and (num_nonnulls(p_before_date, p_before_created_at, p_before_purchase_id, p_before_id) = 0
      or (num_nonnulls(p_before_date, p_before_created_at, p_before_purchase_id, p_before_id) = 4
        and (entry.date, entry.created_at, coalesce(original.id, entry.id), entry.id)
          < (p_before_date, p_before_created_at, p_before_purchase_id, p_before_id)))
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
  order by entry.date desc, entry.created_at desc, coalesce(original.id, entry.id) desc, entry.id desc
  limit greatest(1, least(p_limit, 1000)) offset greatest(0, p_offset);
$$;

create function public.read_saved_activity_transaction_page_v2(
  p_household_id uuid, p_id uuid, p_revision uuid, p_limit integer,
  p_before_date date default null, p_before_created_at timestamptz default null, p_before_purchase_id uuid default null,
  p_before_id uuid default null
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
  return query select entry.* from public.read_ledger_transaction_page_v3(
    p_limit => p_limit, p_currency => definition->>'currency',
    p_before_date => p_before_date, p_before_created_at => p_before_created_at,
    p_before_purchase_id => p_before_purchase_id, p_before_id => p_before_id,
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

revoke all on function
  public.read_ledger_transaction_page_v3(integer, text, integer, date, timestamptz, uuid, uuid, text, uuid[], uuid[], uuid[], uuid[], uuid,
    boolean, date, date, bigint, bigint, boolean, text, text),
  public.read_saved_activity_transaction_page_v2(uuid, uuid, uuid, integer, date, timestamptz, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function
  public.read_ledger_transaction_page_v3(integer, text, integer, date, timestamptz, uuid, uuid, text, uuid[], uuid[], uuid[], uuid[], uuid,
    boolean, date, date, bigint, bigint, boolean, text, text),
  public.read_saved_activity_transaction_page_v2(uuid, uuid, uuid, integer, date, timestamptz, uuid, uuid)
  to authenticated;

do $release$
begin
  update mintea_deploy.backend set contract = '20261224080000', revision = null
    where singleton and contract = '20261224070000';
  if not found then
    raise exception 'Could not verify the previous Mintea backend contract';
  end if;
end
$release$;

notify pgrst, 'reload schema';
