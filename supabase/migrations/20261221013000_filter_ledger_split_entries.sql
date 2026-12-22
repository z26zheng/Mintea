-- A ledger result is either the original or the matching allocations, never
-- both. Like Reports, allocation filters inherit the original's tags.
create function public.ledger_matches_literal(p_entry public.transactions, p_search text)
returns boolean language sql stable security invoker set search_path = '' as $$
  select strpos(lower(p_entry.description), p_search) > 0
    or strpos(lower(p_entry.original_description), p_search) > 0
    or strpos(lower(p_entry.notes), p_search) > 0
    or exists (
      select 1 from public.merchants merchant
      where merchant.id = p_entry.merchant_id and merchant.household_id = p_entry.household_id
        and strpos(lower(merchant.name), p_search) > 0
    );
$$;

create function public.read_ledger_transaction_page(
  p_limit integer, p_offset integer default 0, p_before_date date default null, p_before_id uuid default null,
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

revoke all on function public.ledger_matches_literal(public.transactions, text),
  public.read_ledger_transaction_page(integer, integer, date, uuid, text, uuid[], uuid[], uuid[], uuid[], uuid,
    boolean, date, date, bigint, bigint, boolean, text, text) from public, anon;
grant execute on function public.ledger_matches_literal(public.transactions, text),
  public.read_ledger_transaction_page(integer, integer, date, uuid, text, uuid[], uuid[], uuid[], uuid[], uuid,
    boolean, date, date, bigint, bigint, boolean, text, text) to authenticated;
