-- Preserve explicit user choices separately from the assigned values. NULL is
-- a valid category choice, and Needs review can be deliberately turned on.
alter table public.transactions
  add column category_overridden boolean not null default false,
  add column review_overridden boolean not null default false;

-- Protect assignments on existing pending entries that may already have been
-- edited. Their previous schema cannot distinguish a cleared category from an
-- absent provider category or a review choice from its default.
update public.transactions
set category_overridden = true, review_overridden = true
where plaid_transaction_id is not null and is_pending and updated_at > created_at
  and (deleted_at is null or deleted_at = plaid_pending_removed_at);

create or replace function public.save_transaction_edit(
  p_transaction_id uuid,
  p_expected_updated_at timestamptz,
  p_patch jsonb,
  p_expected_tag_ids uuid[] default null,
  p_expected_counterpart_updated_at timestamptz default null,
  p_allow_unlink boolean default false
)
returns table (transaction jsonb, context jsonb)
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  source public.transactions%rowtype;
  result public.transactions%rowtype;
  counterpart public.transactions%rowtype;
  current_rule public.transaction_rules%rowtype;
  edit record;
  scoped_merchant uuid;
  category_kind text;
  new_tags uuid[];
  tag_count integer;
  new_tag_name text;
  new_tag_id uuid;
  next_amount bigint;
  next_date date;
  next_description text;
  financial_change boolean;
  pair_change boolean;
  keep_manual_pair boolean;
  rule_change text := p_patch->'rule'->>'action';
begin
  if not public.financial_mfa_authorized() then
    raise exception 'Verify your authenticator to access Mintea.' using errcode = '42501';
  end if;
  if jsonb_typeof(p_patch) is distinct from 'object' or p_expected_updated_at is null then
    raise exception 'Open a fresh transaction before saving' using errcode = '22023';
  end if;
  if exists (select 1 from jsonb_object_keys(p_patch) field where field not in (
      'description','notes','category_id','merchant_id','merchant_name','date','amount_cents','tag_ids',
      'is_hidden','needs_review','rule','date_overridden','amount_overridden','merchant_overridden','new_tag_names',
      'category_overridden','review_overridden'
  )) then
    raise exception 'The transaction contains an unsupported change' using errcode = '22023';
  end if;

  if (p_patch ? 'category_overridden' and (not p_patch ? 'category_id'
      or jsonb_typeof(p_patch->'category_overridden') is distinct from 'boolean'))
    or (p_patch ? 'review_overridden' and (not p_patch ? 'needs_review'
      or jsonb_typeof(p_patch->'review_overridden') is distinct from 'boolean')) then
    raise exception 'Restore the category or review value with its previous edit state.' using errcode = '22023';
  end if;

  select t.* into source from public.transactions t
  join public.accounts a on a.id = t.account_id and a.household_id = t.household_id
  where t.id = p_transaction_id and t.deleted_at is null and a.id in (select public.current_visible_account_ids());
  if not found then raise exception 'Transaction not found' using errcode = 'P0002'; end if;

  select t.* into counterpart from public.transactions t where t.id = source.transfer_pair_id
    and t.household_id = source.household_id and t.account_id in (select public.current_visible_account_ids());
  -- Account first, matching the Plaid/rule writers. Lock both legs in one order.
  perform 1 from public.accounts a where a.id in (source.account_id, counterpart.account_id) order by a.id for update;
  perform 1 from public.transactions t where t.id in (p_transaction_id, counterpart.id) order by t.id for update;
  select t.* into source from public.transactions t where t.id = p_transaction_id and t.deleted_at is null
    and t.account_id in (select public.current_visible_account_ids());
  if not found or source.updated_at is distinct from p_expected_updated_at then
    raise exception 'This transaction changed while you were editing. Reload it before saving.' using errcode = '40001';
  end if;
  select * into edit from public.transaction_editor_context(p_transaction_id);
  if p_patch ? 'tag_ids' and (p_expected_tag_ids is null or edit.tag_ids is distinct from
    array(select distinct tag from unnest(p_expected_tag_ids) tag order by tag)) then
    raise exception 'Tags changed while you were editing. Reload the transaction.' using errcode = '40001';
  end if;
  if p_patch ? 'tag_ids' then
    if jsonb_typeof(p_patch->'tag_ids') is distinct from 'array' then
      raise exception 'Choose valid tags' using errcode = '22023';
    end if;
    select array_agg(distinct tag::uuid order by tag::uuid), count(*) into new_tags, tag_count
      from jsonb_array_elements_text(p_patch->'tag_ids') tag;
    if tag_count > 100 or array_position(new_tags, null) is not null then
      raise exception 'Choose up to 100 valid tags' using errcode = '22023';
    end if;
  end if;
  if p_patch ? 'new_tag_names' then
    if not p_patch ? 'tag_ids' or jsonb_typeof(p_patch->'new_tag_names') is distinct from 'array' then
      raise exception 'Choose valid tags' using errcode = '22023';
    end if;
    if tag_count + jsonb_array_length(p_patch->'new_tag_names') > 100 or exists (
      select 1 from jsonb_array_elements(p_patch->'new_tag_names') new_tag
      where jsonb_typeof(new_tag) is distinct from 'string'
    ) then
      raise exception 'Choose up to 100 valid tags' using errcode = '22023';
    end if;
    for new_tag_name in
      select distinct public.normalize_tag_name(name) from jsonb_array_elements_text(p_patch->'new_tag_names') name order by 1
    loop
      insert into public.tags (household_id, name) values (source.household_id, new_tag_name)
      on conflict (household_id, lower(name)) do nothing returning id into new_tag_id;
      if not found then
        select t.id into new_tag_id from public.tags t where t.household_id = source.household_id
          and lower(t.name) = lower(new_tag_name);
      end if;
      new_tags := array_append(new_tags, new_tag_id);
    end loop;
    new_tags := array(select distinct tag from unnest(new_tags) tag order by tag);
  end if;

  next_description := case when p_patch ? 'description' then nullif(btrim(p_patch->>'description'), '') else source.description end;
  if next_description is null or (p_patch ? 'description' and char_length(next_description) > 500)
    or (p_patch ? 'notes' and char_length(p_patch->>'notes') > 4000)
    or char_length(p_patch->>'merchant_name') > 120 then
    raise exception 'Check the description, notes, and merchant name' using errcode = '22023';
  end if;
  if p_patch ? 'amount_cents' and (
    jsonb_typeof(p_patch->'amount_cents') is distinct from 'number'
    or (p_patch->>'amount_cents') !~ '^-?[0-9]+$'
    or (p_patch->>'amount_cents')::numeric not between -9007199254740991 and 9007199254740991
  ) then
    raise exception 'Enter an exact whole-cent amount' using errcode = '22023';
  end if;
  next_amount := coalesce((p_patch->>'amount_cents')::bigint, source.amount_cents);
  if p_patch ? 'date' and (coalesce(p_patch->>'date', '') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    or (p_patch->>'date')::date not between date '1900-01-01' and date '9999-12-31') then
    raise exception 'Enter a valid calendar date' using errcode = '22023';
  end if;
  next_date := coalesce((p_patch->>'date')::date, source.date);
  financial_change := next_date is distinct from source.date or next_amount is distinct from source.amount_cents;

  if next_amount is distinct from source.amount_cents and (source.parent_id is not null or source.has_splits) then
    raise exception 'Remove the split before changing its total' using errcode = '22023';
  end if;
  if source.parent_id is not null and next_date is distinct from source.date then
    raise exception 'Change the date on the original transaction' using errcode = '22023';
  end if;
  if p_patch ? 'category_id' and p_patch->>'category_id' is not null then
    select g.type into category_kind from public.categories c
    join public.category_groups g on g.id = c.group_id and g.household_id = c.household_id
    where c.id = (p_patch->>'category_id')::uuid and c.household_id = source.household_id;
    if not found or ((source.has_splits or source.parent_id is not null) and category_kind = 'transfer') then
      raise exception 'Choose a category available for this transaction' using errcode = '22023';
    end if;
  end if;

  pair_change := source.transfer_pair_id is not null and (financial_change
    or coalesce((p_patch->>'is_hidden')::boolean, source.is_hidden) is distinct from source.is_hidden);
  keep_manual_pair := pair_change and financial_change and edit.manually_recorded_pair
    and not coalesce((p_patch->>'is_hidden')::boolean, source.is_hidden);
  if pair_change then
    if counterpart.id is null or edit.counterpart_updated_at is distinct from p_expected_counterpart_updated_at then
      raise exception 'The matching transfer changed or is unavailable. Reload the transaction.' using errcode = '40001';
    end if;
    if keep_manual_pair and (next_amount = 0 or (next_amount > 0) <> (source.amount_cents > 0)) then
      raise exception 'A matched transfer must keep its direction and a positive amount' using errcode = '22023';
    end if;
    if not keep_manual_pair and not coalesce(p_allow_unlink, false) then
      raise exception 'Confirm unlinking this transfer before saving the change' using errcode = '22023';
    end if;
    update public.transactions set transfer_pair_id = null where id in (source.id, counterpart.id);
  end if;

  if p_patch ? 'rule' then
    if source.parent_id is not null or source.transfer_pair_id is not null or source.plaid_transaction_id is null
       or nullif(btrim(source.original_description), '') is null
       or rule_change is null or rule_change not in ('enable','disable') then
      raise exception 'This transaction cannot change an automation rule' using errcode = '22023';
    end if;
    select r.* into current_rule from public.transaction_rules r where r.id = edit.rule_id for update;
    if current_rule.id is distinct from (p_patch->'rule'->>'expected_id')::uuid
      or current_rule.updated_at is distinct from (p_patch->'rule'->>'expected_updated_at')::timestamptz then
      raise exception 'The automation rule changed. Reload the transaction.' using errcode = '40001';
    end if;
  end if;

  scoped_merchant := source.merchant_id;
  if p_patch ? 'merchant_id' or p_patch ? 'merchant_name' then
    scoped_merchant := null;
    if nullif(btrim(p_patch->>'merchant_name'), '') is not null or p_patch->>'merchant_id' is not null then
      select m.id into scoped_merchant from public.merchant_for_transaction(
        source.id, p_patch->>'merchant_name', (p_patch->>'merchant_id')::uuid
      ) m;
    end if;
  end if;

  update public.transactions t set
    description = next_description,
    notes = case when p_patch ? 'notes' then nullif(btrim(p_patch->>'notes'), '') else source.notes end,
    category_id = case when p_patch ? 'category_id' then (p_patch->>'category_id')::uuid else source.category_id end,
    category_overridden = coalesce((p_patch->>'category_overridden')::boolean,
      source.category_overridden or p_patch ? 'category_id'),
    merchant_id = scoped_merchant,
    amount_cents = next_amount,
    date = next_date,
    date_overridden = coalesce((p_patch->>'date_overridden')::boolean,
      source.date_overridden or (source.plaid_transaction_id is not null and next_date <> source.date)),
    amount_overridden = coalesce((p_patch->>'amount_overridden')::boolean,
      source.amount_overridden or (source.plaid_transaction_id is not null and next_amount <> source.amount_cents)),
    merchant_overridden = coalesce((p_patch->>'merchant_overridden')::boolean,
      source.merchant_overridden or p_patch ? 'merchant_id' or p_patch ? 'merchant_name'),
    needs_review = coalesce((p_patch->>'needs_review')::boolean, source.needs_review),
    review_overridden = coalesce((p_patch->>'review_overridden')::boolean,
      source.review_overridden or p_patch ? 'needs_review'),
    is_hidden = coalesce((p_patch->>'is_hidden')::boolean, source.is_hidden)
  where t.id = source.id returning t.* into result;

  if keep_manual_pair then
    update public.transactions t
      set amount_cents = -next_amount, date = case when next_date <> source.date then next_date else t.date end
      where t.id = counterpart.id;
    perform public.link_transfer_pair(source.id, counterpart.id);
  end if;
  if p_patch ? 'tag_ids' then perform public.set_transaction_tags(source.id, coalesce(new_tags, '{}'::uuid[])); end if;
  if rule_change = 'enable' then
    perform public.save_transaction_rule(source.id, result.merchant_id, result.category_id, false);
  elsif rule_change = 'disable' and current_rule.id is not null then
    update public.transaction_rules r set enabled = false where r.id = current_rule.id;
  end if;

  return query select to_jsonb(t), to_jsonb(e) from public.transactions t
    cross join lateral public.transaction_editor_context(t.id) e where t.id = source.id;
end;
$$;

-- The ledger submits the exact rows and revisions the person selected. The
-- function runs with caller RLS and checks live visibility and eligibility
-- before any action. Returning changed revisions permits a safe scalar undo.
create or replace function public.apply_ledger_bulk_action(
  p_action text,
  p_rows jsonb,
  p_expected_hidden boolean,
  p_reference_id uuid default null
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  requested integer;
  current_count integer;
  eligible uuid[];
  changed jsonb;
  reference_household uuid;
begin
  if p_action is null or p_action not in (
    'review', 'unreview', 'hide', 'restore', 'categorize', 'tag', 'untag'
  ) or p_expected_hidden is null then
    raise exception 'Unknown transaction action.' using errcode = '22023';
  end if;
  if jsonb_typeof(p_rows) is distinct from 'array' then
    raise exception 'Choose transactions first.' using errcode = '22023';
  end if;
  requested := jsonb_array_length(p_rows);
  if requested not between 1 and 100 or requested <> (
    select count(distinct input.id)
    from jsonb_to_recordset(p_rows) input(id uuid, updated_at timestamptz)
    where input.updated_at is not null
  ) then
    raise exception 'Choose between 1 and 100 distinct transactions.' using errcode = '22023';
  end if;

  if p_action in ('tag', 'untag') then
    select tag.household_id into reference_household from public.tags tag where tag.id = p_reference_id;
    if not found then raise exception 'This tag is unavailable. Refresh and try again.' using errcode = '22023'; end if;
  elsif p_action = 'categorize' then
    select category.household_id into reference_household
    from public.categories category
    where category.id = p_reference_id;
    if not found then raise exception 'This category is unavailable. Refresh and try again.' using errcode = '22023'; end if;
  end if;

  -- Hold row locks for validation and writing. A fresh statement after any
  -- lock wait checks the version and current scope again through normal RLS.
  perform 1 from public.transactions transaction
  join jsonb_to_recordset(p_rows) input(id uuid, updated_at timestamptz) on input.id = transaction.id
  where transaction.deleted_at is null
  order by transaction.id for update of transaction;

  select count(*), coalesce(array_agg(current_row.id) filter (where current_row.supported), '{}')
  into current_count, eligible
  from (
    select transaction.id, transaction.parent_id is null
      -- Even a review-only UPDATE runs the transfer integrity check, whose
      -- counterpart may be on a private account the caller cannot read.
      and (p_action in ('tag', 'untag') or transaction.transfer_pair_id is null)
      and (
        p_action not in ('hide', 'restore', 'categorize')
        or (not transaction.has_splits and (p_action = 'categorize' or not transaction.is_pending))
      ) as supported
    from public.transactions transaction
    join jsonb_to_recordset(p_rows) input(id uuid, updated_at timestamptz) on input.id = transaction.id
    where transaction.deleted_at is null and transaction.updated_at = input.updated_at
      and transaction.is_hidden = p_expected_hidden
      and (reference_household is null or transaction.household_id = reference_household)
  ) current_row;

  if p_action = 'tag' then
    with applied as (
      insert into public.transaction_tags (household_id, transaction_id, tag_id)
      select reference_household, id, p_reference_id from unnest(eligible) id
      on conflict (transaction_id, tag_id) do nothing
      returning transaction_id
    )
    select jsonb_agg(jsonb_build_object('id', transaction.id, 'updated_at', transaction.updated_at))
    into changed from applied join public.transactions transaction on transaction.id = applied.transaction_id;
  elsif p_action = 'untag' then
    with applied as (
      delete from public.transaction_tags assignment
      where assignment.transaction_id = any(eligible) and assignment.tag_id = p_reference_id
      returning transaction_id
    )
    select jsonb_agg(jsonb_build_object('id', transaction.id, 'updated_at', transaction.updated_at))
    into changed from applied join public.transactions transaction on transaction.id = applied.transaction_id;
  else
    with prior as materialized (
      select transaction.id, transaction.review_overridden,
        coalesce(input.restore_review_overridden, input.previous_review_overridden) as restore_review_overridden
      from public.transactions transaction
      -- Older clients pass each changed row back as-is for undo.
      join jsonb_to_recordset(p_rows) input(id uuid, restore_review_overridden boolean, previous_review_overridden boolean)
        on input.id = transaction.id
      where transaction.id = any(eligible)
    ), applied as (
      update public.transactions transaction
      set needs_review = case
            when p_action in ('review', 'categorize') then false
            when p_action = 'unreview' then true
            else transaction.needs_review end,
          review_overridden = case
            when p_action in ('review', 'unreview') then coalesce(prior.restore_review_overridden, true)
            when p_action = 'categorize' then true
            else transaction.review_overridden end,
          is_hidden = case
            when p_action = 'hide' then true
            when p_action = 'restore' then false
            else transaction.is_hidden end,
          category_id = case when p_action = 'categorize' then p_reference_id else transaction.category_id end,
          category_overridden = p_action = 'categorize' or transaction.category_overridden
      from prior
      where transaction.id = prior.id
        and (
          (p_action = 'review' and transaction.needs_review)
          or (p_action = 'unreview' and not transaction.needs_review)
          or (p_action = 'hide' and not transaction.is_hidden)
          or (p_action = 'restore' and transaction.is_hidden)
          or (p_action = 'categorize' and (
            transaction.category_id is distinct from p_reference_id or transaction.needs_review
          ))
        )
      returning transaction.id, transaction.updated_at,
        case when p_action in ('review', 'unreview') then prior.review_overridden end as previous_review_overridden
    )
    select jsonb_agg(jsonb_strip_nulls(to_jsonb(applied))) into changed from applied;
  end if;

  return jsonb_build_object(
    'changed', coalesce(changed, '[]'::jsonb),
    'stale', requested - current_count,
    'unsupported', current_count - cardinality(eligible),
    'unchanged', cardinality(eligible) - coalesce(jsonb_array_length(changed), 0)
  );
end;
$$;

create or replace function public.transaction_rule_history_candidates(p_rule public.transaction_rules)
returns setof public.transactions language sql stable set search_path = '' as $$
  select t.* from public.transactions t
  where t.account_id = p_rule.account_id and t.household_id = p_rule.household_id
    and t.deleted_at is null and t.parent_id is null and not t.has_splits
    and not t.is_hidden and not t.is_pending and t.transfer_pair_id is null
    and public.transaction_rule_allowed_category(t.category_id)
    and coalesce(t.plaid_category->>'primary', '') not in ('TRANSFER_IN', 'TRANSFER_OUT')
    and public.normalize_transaction_match(coalesce(nullif(btrim(t.original_description), ''), t.description)) = p_rule.match_description_normalized
    and public.transaction_rule_matches(p_rule, coalesce(nullif(btrim(t.original_description), ''), t.description),
      t.amount_cents, t.currency)
    and not exists (select 1 from public.manual_transaction_requests receipt
      where receipt.household_id = t.household_id and (receipt.transaction_id = t.id or receipt.counterpart_id = t.id))
    and ((p_rule.merchant_id is not null and t.merchant_id is distinct from p_rule.merchant_id)
      or (p_rule.category_id is not null and not t.category_overridden
        and t.category_id is distinct from p_rule.category_id));
$$;

create or replace function public.apply_reviewed_transaction_rule_history(p_rule_id uuid, p_review_id uuid)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  selected public.transaction_rules%rowtype;
  reviewer uuid := auth.uid();
  reviewed public.transaction_rule_history_reviews%rowtype;
  target_account uuid;
  ids uuid[];
  versions jsonb;
  modified integer;
begin
  if not public.financial_mfa_authorized() then
    raise exception 'Verify your authenticator to access Mintea.' using errcode = '42501';
  end if;

  select account.id into target_account from public.transaction_rules rule
    join public.accounts account on account.id = rule.account_id and account.household_id = rule.household_id
    where rule.id = p_rule_id and account.id in (select public.current_visible_account_ids()) for update of account;
  if not found then raise exception 'Rule not found' using errcode = 'P0002'; end if;
  select rule.* into selected from public.transaction_rules rule
    where rule.id = p_rule_id and rule.account_id = target_account for update;

  select review.* into reviewed from public.transaction_rule_history_reviews review
    where review.id = p_review_id and review.rule_id = p_rule_id
      and review.reviewer_id = reviewer and review.household_id = selected.household_id for update;
  if not found then raise exception 'Preview these transactions again before applying the rule.' using errcode = '40001'; end if;
  if reviewed.applied_count is not null then return reviewed.applied_count; end if;
  if not selected.enabled or reviewed.expires_at <= clock_timestamp() or selected.updated_at is distinct from reviewed.rule_updated_at then
    raise exception 'The rule or review changed. Preview it again.' using errcode = '40001';
  end if;

  perform 1 from public.transactions t where t.id in (
    select (reviewed_item->>0)::uuid from jsonb_array_elements(reviewed.reviewed_rows) reviewed_item
  ) order by t.id for update;

  with candidate as (
    select * from public.transaction_rule_history_candidates(selected) t
      where (reviewed.from_date is null or t.date >= reviewed.from_date)
        and (reviewed.through_date is null or t.date <= reviewed.through_date)
      order by t.date desc, t.id limit 251
  )
  select coalesce(jsonb_agg(jsonb_build_array(t.id, extract(epoch from t.updated_at)) order by t.id), '[]'::jsonb), array_agg(t.id)
  into versions, ids from candidate t;
  if versions is distinct from reviewed.reviewed_rows then
    raise exception 'The matching transactions changed. Preview them again.' using errcode = '40001';
  end if;

  update public.transactions t set merchant_id = coalesce(selected.merchant_id, t.merchant_id),
    merchant_overridden = selected.merchant_id is not null or t.merchant_overridden,
    category_id = case when not t.category_overridden then coalesce(selected.category_id, t.category_id)
      else t.category_id end
    where t.id = any(ids);
  get diagnostics modified = row_count;
  update public.transaction_rules rule
    set historical_application_count = historical_application_count + modified, last_applied_at = statement_timestamp()
    where rule.id = selected.id;
  update public.transaction_rule_history_reviews review set applied_count = modified where review.id = reviewed.id;
  return modified;
end;
$$;
