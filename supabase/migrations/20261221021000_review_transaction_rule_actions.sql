-- Preserve exact account/description matching while allowing a currency
-- without amount bounds and a separate review-queue action.
alter table public.transaction_rules
  add column flag_for_review boolean not null default false,
  drop constraint transaction_rules_has_action,
  drop constraint transaction_rules_match_range_currency,
  add constraint transaction_rules_has_action check (
    not enabled or merchant_id is not null or category_id is not null or tag_id is not null or flag_for_review
  ),
  add constraint transaction_rules_match_range_currency check (
    match_currency is not null or (match_min_cents is null and match_max_cents is null)
  );

create function public.update_transaction_rule_settings(
  p_rule_id uuid, p_expected_updated_at timestamptz, p_direction text,
  p_min_cents bigint, p_max_cents bigint, p_currency text, p_flag_for_review boolean
)
returns setof public.transaction_rules language plpgsql security definer set search_path = '' as $$
declare
  selected public.transaction_rules%rowtype;
  target_account uuid;
begin
  if not public.financial_mfa_authorized() then
    raise exception 'Verify your authenticator to access Mintea.' using errcode = '42501';
  end if;

  select account.id into target_account
    from public.transaction_rules rule join public.accounts account on account.id = rule.account_id
      and account.household_id = rule.household_id
    where rule.id = p_rule_id and account.id in (select public.current_visible_account_ids())
      and not account.is_hidden and account.deleted_at is null and account.merged_into_account_id is null
    for update of account;
  if not found then raise exception 'This rule is unavailable.' using errcode = 'P0002'; end if;

  select * into selected from public.transaction_rules rule
    where rule.id = p_rule_id and rule.account_id = target_account for update;
  if not found or selected.updated_at is distinct from p_expected_updated_at then
    raise exception 'This rule changed. Refresh before saving.' using errcode = '40001';
  end if;
  if p_direction is null or p_direction not in ('any', 'inflow', 'outflow')
    or p_min_cents not between 0 and 9007199254740991 or p_max_cents not between 0 and 9007199254740991
    or p_min_cents > p_max_cents or p_currency !~ '^[A-Z]{3}$'
    or (p_currency is null and (p_min_cents is not null or p_max_cents is not null))
    or p_flag_for_review is null then
    raise exception 'Choose a valid currency and amount range.' using errcode = '22023';
  end if;
  if not p_flag_for_review and selected.merchant_id is null and selected.category_id is null and selected.tag_id is null then
    raise exception 'Keep at least one rule action or delete the rule.' using errcode = '22023';
  end if;

  return query update public.transaction_rules rule
    set match_direction = p_direction, match_min_cents = p_min_cents, match_max_cents = p_max_cents,
      match_currency = p_currency, flag_for_review = p_flag_for_review
    where rule.id = selected.id returning rule.*;
end;
$$;

-- Older editors assume any bounded amount uses the account currency. A
-- direction-only edit can keep a currency-only condition unnoticed, but an
-- editor must understand foreign-currency bounds before changing them.
create or replace function public.update_transaction_rule_conditions(
  p_rule_id uuid, p_expected_updated_at timestamptz, p_direction text,
  p_min_cents bigint, p_max_cents bigint, p_currency text
)
returns setof public.transaction_rules language plpgsql security definer set search_path = '' as $$
declare
  selected public.transaction_rules%rowtype;
  account_currency text;
begin
  if not public.financial_mfa_authorized() then
    raise exception 'Verify your authenticator to access Mintea.' using errcode = '42501';
  end if;
  select account.currency::text into account_currency
    from public.transaction_rules rule join public.accounts account on account.id = rule.account_id
      and account.household_id = rule.household_id
    where rule.id = p_rule_id and account.id in (select public.current_visible_account_ids())
      and not account.is_hidden and account.deleted_at is null and account.merged_into_account_id is null
    for update of account;
  if not found then raise exception 'This rule is unavailable.' using errcode = 'P0002'; end if;

  select * into selected from public.transaction_rules rule where rule.id = p_rule_id for update;
  if not found or selected.updated_at is distinct from p_expected_updated_at then
    raise exception 'This rule changed. Refresh before saving.' using errcode = '40001';
  end if;
  if selected.match_currency is distinct from account_currency and selected.match_currency is not null and
      (selected.match_min_cents is not null or selected.match_max_cents is not null
       or p_min_cents is not null or p_max_cents is not null) then
    raise exception 'Update Mintea to edit this rule’s currency.' using errcode = '22023';
  end if;
  if ((p_min_cents is not null or p_max_cents is not null) and p_currency is distinct from account_currency)
    or ((p_min_cents is null and p_max_cents is null) and p_currency is not null) then
    raise exception 'Enter a valid amount range in the account currency' using errcode = '22023';
  end if;
  return query select * from public.update_transaction_rule_settings(
    p_rule_id, p_expected_updated_at, p_direction, p_min_cents, p_max_cents,
    case when p_currency is null and selected.match_min_cents is null and selected.match_max_cents is null
      then selected.match_currency else p_currency end, selected.flag_for_review
  );
end;
$$;

create or replace function public.guard_transaction_rule_tag()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.tag_id is not null and not exists (
    select 1 from public.tags tag where tag.id = new.tag_id and tag.household_id = new.household_id
  ) then
    raise exception 'Choose a tag from this household.' using errcode = '22023';
  end if;
  if tg_op = 'UPDATE' and old.tag_id is not null and new.tag_id is null
    and new.category_id is null and new.merchant_id is null and not new.flag_for_review then
    new.enabled := false;
  end if;
  return new;
end;
$$;

create or replace function public.transaction_rule_matches(
  p_rule public.transaction_rules, p_description text, p_amount_cents bigint, p_currency text
)
returns boolean language sql stable set search_path = '' as $$
  select p_rule.enabled and (p_rule.merchant_id is not null or p_rule.category_id is not null
      or p_rule.tag_id is not null or p_rule.flag_for_review)
    and nullif(btrim(p_description), '') is not null
    and p_rule.match_description_normalized = public.normalize_transaction_match(p_description)
    and (p_rule.match_direction = 'any' or (p_rule.match_direction = 'outflow' and p_amount_cents < 0)
      or (p_rule.match_direction = 'inflow' and p_amount_cents > 0))
    and (p_rule.match_currency is null or p_rule.match_currency = btrim(p_currency))
    and (p_rule.match_min_cents is null or abs(p_amount_cents::numeric) >= p_rule.match_min_cents)
    and (p_rule.match_max_cents is null or abs(p_amount_cents::numeric) <= p_rule.match_max_cents)
    and public.transaction_rule_allowed_category(p_rule.category_id);
$$;

revoke all on function public.update_transaction_rule_settings(uuid, timestamptz, text, bigint, bigint, text, boolean) from public, anon;
grant execute on function public.update_transaction_rule_settings(uuid, timestamptz, text, bigint, bigint, text, boolean) to authenticated;

create function public.create_transaction_rule_from_source(
  p_transaction_id uuid, p_source_revision timestamptz, p_tag_id uuid, p_flag_for_review boolean
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  source public.transactions%rowtype;
  new_rule_id uuid;
begin
  if not public.financial_mfa_authorized() then
    raise exception 'Verify your authenticator to access Mintea.' using errcode = '42501';
  end if;
  if p_tag_id is not null then
    new_rule_id := public.create_transaction_rule_tag(p_transaction_id, p_source_revision, p_tag_id);
    if p_flag_for_review then update public.transaction_rules set flag_for_review = true where id = new_rule_id; end if;
    return new_rule_id;
  end if;
  if p_flag_for_review is distinct from true then
    raise exception 'Choose at least one rule action.' using errcode = '22023';
  end if;

  perform 1 from public.accounts account join public.transactions t on t.account_id = account.id
  where t.id = p_transaction_id and account.id in (select public.current_visible_account_ids())
    and t.household_id = account.household_id
  for update of account;
  if not found then raise exception 'This transaction is unavailable.' using errcode = 'P0002'; end if;

  select * into source from public.transactions t where t.id = p_transaction_id for update;
  if source.updated_at is distinct from p_source_revision or not exists (
    select 1 from public.transaction_rule_tag_source(p_transaction_id) eligible where eligible.rule_id is null
  ) then
    raise exception 'The transaction or its rule changed. Refresh before saving.' using errcode = '40001';
  end if;

  insert into public.transaction_rules (household_id, account_id, name, match_description, match_description_normalized, flag_for_review)
  values (source.household_id, source.account_id, 'Flag for review', source.original_description, '', true)
  on conflict (account_id, match_description_normalized) do nothing returning id into new_rule_id;
  if not found then raise exception 'A rule already exists for this match.' using errcode = '40001'; end if;
  return new_rule_id;
end;
$$;
revoke all on function public.create_transaction_rule_from_source(uuid, timestamptz, uuid, boolean) from public, anon;
grant execute on function public.create_transaction_rule_from_source(uuid, timestamptz, uuid, boolean) to authenticated;

create function public.transaction_rule_row_changes(p_rule public.transaction_rules, p_row public.transactions)
returns table (next_merchant_id uuid, next_category_id uuid, added_tag_id uuid, flag_for_review boolean)
language sql stable set search_path = '' as $$
  select case when not p_row.merchant_overridden and p_row.merchant_id is distinct from p_rule.merchant_id
      then p_rule.merchant_id end,
    case when not p_row.category_overridden and p_row.category_id is distinct from p_rule.category_id
      then p_rule.category_id end,
    case when p_rule.tag_id is not null and public.transaction_rule_tag_needed(p_row.id, p_rule.tag_id)
      then p_rule.tag_id end,
    p_rule.flag_for_review and not p_row.needs_review and not p_row.review_overridden;
$$;

create or replace function public.transaction_rule_history_candidates(p_rule public.transaction_rules)
returns setof public.transactions language sql stable set search_path = '' as $$
  select t.* from public.transactions t
  cross join lateral public.transaction_rule_row_changes(p_rule, t) changes
  where t.account_id = p_rule.account_id and t.household_id = p_rule.household_id
    and t.deleted_at is null and t.parent_id is null and not t.has_splits
    and not t.is_hidden and not t.is_pending and not t.amount_overridden and t.transfer_pair_id is null
    and public.transaction_rule_allowed_category(t.category_id)
    and coalesce(t.plaid_category->>'primary', '') not in ('TRANSFER_IN', 'TRANSFER_OUT')
    and public.normalize_transaction_match(coalesce(nullif(btrim(t.original_description), ''), t.description)) = p_rule.match_description_normalized
    and public.transaction_rule_matches(p_rule, coalesce(nullif(btrim(t.original_description), ''), t.description),
      t.amount_cents, t.currency)
    and not exists (select 1 from public.manual_transaction_requests receipt
      where receipt.household_id = t.household_id and (receipt.transaction_id = t.id or receipt.counterpart_id = t.id))
    and (changes.next_merchant_id is not null or changes.next_category_id is not null
      or changes.added_tag_id is not null or changes.flag_for_review);
$$;

create function public.transaction_rule_history_changes(p_rule public.transaction_rules, p_row public.transactions)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object('id', p_row.id, 'revision', extract(epoch from p_row.updated_at),
    'merchant_id', changes.next_merchant_id, 'category_id', changes.next_category_id, 'tag_id', changes.added_tag_id,
    'flag_for_review', changes.flag_for_review,
    'merchant_name', merchant.name, 'category_name', category.name, 'tag_name', tag.name)
  from public.transaction_rule_row_changes(p_rule, p_row) changes
  left join public.merchants merchant on merchant.id = changes.next_merchant_id
    and merchant.household_id = p_rule.household_id and merchant.account_id = p_rule.account_id
  left join public.categories category on category.id = changes.next_category_id and category.household_id = p_rule.household_id
  left join public.tags tag on tag.id = changes.added_tag_id and tag.household_id = p_rule.household_id;
$$;

-- The four-argument function checks the revision shown in the editor. The
-- old entry point can still review rules whose conditions and actions it can show.
create function public.review_transaction_rule_history_v2(
  p_rule_id uuid, p_expected_updated_at timestamptz, p_from date default null, p_through date default null
)
returns table (review_id uuid, account_name text, matched_transaction_count integer, over_limit boolean,
  expires_at timestamptz, samples jsonb)
language plpgsql security definer set search_path = '' as $$
declare
  selected public.transaction_rules%rowtype;
  reviewer uuid := auth.uid();
  account_label text;
  account_currency text;
  versions jsonb;
  examples jsonb;
  count_found integer;
  valid_until timestamptz := statement_timestamp() + interval '10 minutes';
  confirmation uuid;
begin
  if not public.financial_mfa_authorized() then
    raise exception 'Verify your authenticator to access Mintea.' using errcode = '42501';
  end if;
  if (p_from is not null and not isfinite(p_from)) or (p_through is not null and not isfinite(p_through))
    or p_from > p_through then raise exception 'Choose a valid date range' using errcode = '22023'; end if;

  select rule.* into selected from public.transaction_rules rule
  join public.accounts account on account.id = rule.account_id and account.household_id = rule.household_id
  where rule.id = p_rule_id and rule.enabled and rule.account_id in (select public.current_visible_account_ids())
    and not account.is_hidden and account.deleted_at is null and account.merged_into_account_id is null;
  if not found then raise exception 'Rule not found or paused' using errcode = 'P0002'; end if;
  select account.name, account.currency into account_label, account_currency from public.accounts account
    where account.id = selected.account_id;
  if p_expected_updated_at is not null and selected.updated_at is distinct from p_expected_updated_at then
    raise exception 'The rule changed. Reload it before previewing.' using errcode = '40001';
  end if;
  if p_expected_updated_at is null and (selected.flag_for_review or (selected.match_currency is not null and
    (selected.match_currency <> account_currency or (selected.match_min_cents is null and selected.match_max_cents is null)))) then
    raise exception 'Update Mintea to preview this rule’s settings.' using errcode = '22023';
  end if;

  with matching as materialized (
    select t.*, count(*) over () as total, public.transaction_rule_history_changes(selected, t) as actions
    from public.transaction_rule_history_candidates(selected) t
    where (p_from is null or t.date >= p_from) and (p_through is null or t.date <= p_through)
    order by t.date desc, t.id limit 250
  )
  select coalesce(max(t.total), 0)::integer, coalesce(jsonb_agg(t.actions order by t.id), '[]'::jsonb),
    (select coalesce(jsonb_agg(jsonb_build_object(
      'id', sample.id, 'date', sample.date, 'description', sample.description,
      'amount_cents', sample.amount_cents, 'currency', sample.currency,
      'merchant_name', merchant.name, 'category_name', category.name,
      'merchant_to_set', sample.actions->>'merchant_name', 'category_to_set', sample.actions->>'category_name',
      'tag_to_add', sample.actions->>'tag_name', 'flag_for_review', sample.actions->'flag_for_review'
    ) order by sample.date desc, sample.id), '[]'::jsonb)
    from (select * from matching order by date desc, id limit 5) sample
    left join public.merchants merchant on merchant.id = sample.merchant_id and merchant.household_id = sample.household_id
      and merchant.account_id = sample.account_id
    left join public.categories category on category.id = sample.category_id and category.household_id = sample.household_id)
  into count_found, versions, examples from matching t;

  if count_found between 1 and 250 then
    insert into public.transaction_rule_history_reviews as review
      (rule_id, reviewer_id, household_id, from_date, through_date, rule_updated_at, reviewed_rows, expires_at)
    values (selected.id, reviewer, selected.household_id, p_from, p_through, selected.updated_at, versions, valid_until)
    on conflict (rule_id, reviewer_id) do update set id = gen_random_uuid(),
      from_date = excluded.from_date, through_date = excluded.through_date, rule_updated_at = excluded.rule_updated_at,
      reviewed_rows = excluded.reviewed_rows, expires_at = excluded.expires_at, applied_count = null
    returning review.id into confirmation;
  else
    delete from public.transaction_rule_history_reviews prior where prior.rule_id = selected.id and prior.reviewer_id = reviewer;
  end if;
  return query select confirmation, account_label, count_found, count_found > 250,
    case when confirmation is not null then valid_until end, examples;
end;
$$;

create or replace function public.review_transaction_rule_history(
  p_rule_id uuid, p_from date default null, p_through date default null
)
returns table (review_id uuid, account_name text, matched_transaction_count integer, over_limit boolean,
  expires_at timestamptz, samples jsonb)
language sql security definer set search_path = '' as $$
  select * from public.review_transaction_rule_history_v2(p_rule_id, null, p_from, p_through);
$$;

create or replace function public.apply_reviewed_transaction_rule_history(p_rule_id uuid, p_review_id uuid)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  selected public.transaction_rules%rowtype;
  reviewed public.transaction_rule_history_reviews%rowtype;
  target_account uuid;
  target_tag uuid;
  versions jsonb;
  modified integer;
begin
  if not public.financial_mfa_authorized() then
    raise exception 'Verify your authenticator to access Mintea.' using errcode = '42501';
  end if;

  select account.id into target_account from public.transaction_rules rule
    join public.accounts account on account.id = rule.account_id and account.household_id = rule.household_id
    where rule.id = p_rule_id and account.id in (select public.current_visible_account_ids())
      and not account.is_hidden and account.deleted_at is null and account.merged_into_account_id is null
    for update of account;
  if not found then raise exception 'Rule not found' using errcode = 'P0002'; end if;
  select rule.tag_id into target_tag from public.transaction_rules rule where rule.id = p_rule_id;
  if target_tag is not null then
    perform 1 from public.tags tag where tag.id = target_tag for key share;
  end if;
  select rule.* into selected from public.transaction_rules rule
    where rule.id = p_rule_id and rule.account_id = target_account for update;

  select review.* into reviewed from public.transaction_rule_history_reviews review
    where review.id = p_review_id and review.rule_id = p_rule_id
      and review.reviewer_id = auth.uid() and review.household_id = selected.household_id for update;
  if not found then raise exception 'Preview these transactions again before applying the rule.' using errcode = '40001'; end if;
  if reviewed.applied_count is not null then return reviewed.applied_count; end if;
  if selected.tag_id is distinct from target_tag or not selected.enabled or reviewed.expires_at <= clock_timestamp()
    or selected.updated_at is distinct from reviewed.rule_updated_at then
    raise exception 'The rule or review changed. Preview it again.' using errcode = '40001';
  end if;

  perform 1 from public.transactions t where t.id in (
    select (reviewed_item->>'id')::uuid from jsonb_array_elements(reviewed.reviewed_rows) reviewed_item
  ) order by t.id for update;

  with candidate as (
    select t as source, t.id from public.transaction_rule_history_candidates(selected) t
      where (reviewed.from_date is null or t.date >= reviewed.from_date)
        and (reviewed.through_date is null or t.date <= reviewed.through_date)
      order by t.date desc, t.id limit 251
  )
  select coalesce(jsonb_agg(public.transaction_rule_history_changes(selected, t.source) order by t.id), '[]'::jsonb)
    into versions from candidate t;
  if versions is distinct from reviewed.reviewed_rows then
    raise exception 'The matching transactions changed. Preview them again.' using errcode = '40001';
  end if;

  update public.transactions t
    set merchant_id = coalesce(change.merchant_id, t.merchant_id),
      merchant_overridden = t.merchant_overridden or change.merchant_id is not null,
      category_id = coalesce(change.category_id, t.category_id),
      needs_review = t.needs_review or change.flag_for_review
    from jsonb_to_recordset(versions) change(id uuid, merchant_id uuid, category_id uuid, flag_for_review boolean)
    where t.id = change.id and (change.merchant_id is not null or change.category_id is not null or change.flag_for_review);

  insert into public.transaction_tags(household_id, transaction_id, tag_id)
  select selected.household_id, change.id, change.tag_id
    from jsonb_to_recordset(versions) change(id uuid, tag_id uuid) where change.tag_id is not null
  on conflict do nothing;
  modified := jsonb_array_length(versions);
  update public.transaction_rules rule
    set historical_application_count = historical_application_count + modified, last_applied_at = statement_timestamp()
    where rule.id = selected.id;
  update public.transaction_rule_history_reviews review set applied_count = modified where review.id = reviewed.id;
  return modified;
end;
$$;

revoke all on function public.transaction_rule_row_changes(public.transaction_rules, public.transactions),
  public.transaction_rule_history_changes(public.transaction_rules, public.transactions) from public, anon, authenticated;
revoke all on function public.review_transaction_rule_history_v2(uuid, timestamptz, date, date) from public, anon;
grant execute on function public.review_transaction_rule_history_v2(uuid, timestamptz, date, date) to authenticated;

create or replace function public.update_transaction_rule_tag(
  p_rule_id uuid, p_expected_updated_at timestamptz, p_tag_id uuid
)
returns setof public.transaction_rules language plpgsql security definer set search_path = '' as $$
declare
  selected public.transaction_rules%rowtype;
  target_account uuid;
  tag_household uuid;
begin
  if not public.financial_mfa_authorized() then
    raise exception 'Verify your authenticator to access Mintea.' using errcode = '42501';
  end if;
  if p_tag_id is not null then
    select tag.household_id into tag_household from public.tags tag
    where tag.id = p_tag_id and tag.household_id in (select public.current_household_ids()) for key share;
    if not found then raise exception 'This tag is unavailable.' using errcode = '22023'; end if;
  end if;

  select account.id into target_account
  from public.transaction_rules rule join public.accounts account on account.id = rule.account_id
  where rule.id = p_rule_id and account.id in (select public.current_visible_account_ids())
    and not account.is_hidden and account.deleted_at is null and account.merged_into_account_id is null
  for update of account;
  if not found then raise exception 'This rule is unavailable.' using errcode = 'P0002'; end if;

  select * into selected from public.transaction_rules rule
    where rule.id = p_rule_id and rule.account_id = target_account for update;
  if not found or selected.updated_at is distinct from p_expected_updated_at then
    raise exception 'This rule changed. Refresh before saving.' using errcode = '40001';
  end if;
  if p_tag_id is not null and tag_household is distinct from selected.household_id then
    raise exception 'Choose a tag from this household.' using errcode = '22023';
  end if;
  if p_tag_id is null and selected.merchant_id is null and selected.category_id is null and not selected.flag_for_review then
    raise exception 'Choose a tag or delete this rule.' using errcode = '22023';
  end if;

  return query update public.transaction_rules rule set tag_id = p_tag_id where rule.id = selected.id returning rule.*;
end;
$$;

-- New and old transaction editors use the same posted-source and MFA checks.
-- This upsert changes only the legacy merchant and category actions.
create or replace function public.save_transaction_rule(
  p_transaction_id uuid, p_merchant_id uuid, p_category_id uuid, p_apply_to_existing boolean default false
)
returns table (rule_id uuid, matched_transaction_count bigint, updated_transaction_count bigint)
language plpgsql
security definer
set search_path = ''
as $$
declare
  account public.accounts%rowtype;
  preview record;
  merchant_name text;
  category_name text;
begin
  if not public.financial_mfa_authorized() then
    raise exception 'Verify your authenticator to access Mintea.' using errcode = '42501';
  end if;
  if p_merchant_id is null and p_category_id is null then
    raise exception 'Choose a merchant or category before creating a rule' using errcode = '22023';
  end if;

  select candidate.* into account
  from public.accounts candidate
  join public.transactions source on source.account_id = candidate.id
    and source.household_id = candidate.household_id
  where source.id = p_transaction_id and candidate.deleted_at is null
    and not candidate.is_hidden and candidate.merged_into_account_id is null
    and candidate.household_id in (select public.current_household_ids())
    and (candidate.visibility = 'family' or candidate.owner_user_id = auth.uid())
  for update of candidate;

  if not found then
    raise exception 'Transaction not found' using errcode = 'P0002';
  end if;

  perform 1 from public.transactions source
  where source.id = p_transaction_id and source.account_id = account.id
    and source.household_id = account.household_id and source.deleted_at is null
    and not source.is_hidden and not source.is_pending and not source.has_splits
    and source.parent_id is null and source.transfer_pair_id is null
    and public.transaction_rule_allowed_category(source.category_id)
    and coalesce(source.plaid_category->>'primary', '') not in ('TRANSFER_IN', 'TRANSFER_OUT')
  for update;
  if not found then
    raise exception 'Choose a posted transaction eligible for rules.' using errcode = '22023';
  end if;

  select * into preview from public.transaction_rule_preview(p_transaction_id);

  if p_merchant_id is not null then
    select merchant.name into merchant_name from public.merchants merchant
    where merchant.id = p_merchant_id and merchant.account_id = account.id;
    if not found then
      raise exception 'Merchant is unavailable on this account' using errcode = '22023';
    end if;
  end if;
  if p_category_id is not null then
    select category.name into category_name from public.categories category
    where category.id = p_category_id and category.household_id = account.household_id;
    if not found then
      raise exception 'Category does not belong to this household' using errcode = '22023';
    end if;
  end if;

  insert into public.transaction_rules (
    household_id, account_id, name, match_description, match_description_normalized, merchant_id, category_id, enabled
  ) values (
    account.household_id, account.id, concat_ws(' and ', 'Merchant: ' || merchant_name, 'Category: ' || category_name),
    preview.match_description, '', p_merchant_id, p_category_id, true
  )
  on conflict (account_id, match_description_normalized) do update set
    name = excluded.name, match_description = excluded.match_description,
    merchant_id = excluded.merchant_id, category_id = excluded.category_id, enabled = true
  returning id into rule_id;
  matched_transaction_count := preview.matched_transaction_count;
  updated_transaction_count := 0;
  return next;
end;
$$;

create or replace function public.transaction_rule_suggestions()
returns table (account_name text, transaction_id uuid, bank_description text, observed_count integer, merchant_name text)
language sql stable security definer set search_path = '' as $$
  with repeated as (
    select t.account_id, public.normalize_transaction_match(t.original_description) as normalized,
      (array_agg(t.id order by t.date desc, t.id))[1] as transaction_id,
      (array_agg(t.original_description order by t.date desc, t.id))[1] as bank_description,
      (array_agg(m.name order by t.date desc, t.id))[1] as merchant_name,
      count(*)::integer as observed_count, max(t.date) as last_date
    from public.transactions t
    join public.merchants m on m.id = t.merchant_id and m.account_id = t.account_id and m.household_id = t.household_id
    where public.financial_mfa_authorized() and t.account_id in (select public.current_visible_account_ids())
      and t.plaid_transaction_id is not null and t.merchant_overridden and not t.needs_review
      and t.date >= current_date - 120 and coalesce(btrim(t.original_description), '') <> ''
      and t.deleted_at is null and not t.is_pending and not t.is_hidden and not t.has_splits and t.parent_id is null
      and t.transfer_pair_id is null and public.transaction_rule_allowed_category(t.category_id)
      and coalesce(t.plaid_category->>'primary', '') not in ('TRANSFER_IN', 'TRANSFER_OUT')
    group by t.account_id, public.normalize_transaction_match(t.original_description)
    having count(*) >= 2 and count(distinct t.merchant_id) = 1 and count(distinct coalesce(t.category_id::text, '')) = 1
  )
  select account.name, repeated.transaction_id, repeated.bank_description, repeated.observed_count, repeated.merchant_name
  from repeated join public.accounts account on account.id = repeated.account_id
  where not account.is_hidden and account.deleted_at is null and account.merged_into_account_id is null
    and not exists (select 1 from public.transaction_rules rule where rule.account_id = repeated.account_id
    and rule.match_description_normalized = repeated.normalized)
  order by repeated.observed_count desc, repeated.last_date desc, repeated.transaction_id
  limit 6;
$$;
