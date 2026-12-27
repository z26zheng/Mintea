-- Serialize tag assignment with full edits, including assignments from the ledger.
create function public.lock_tagged_transaction()
returns trigger language plpgsql set search_path = '' as $$
declare
  ids uuid[] := '{}';
begin
  if tg_op <> 'INSERT' then ids := array_append(ids, old.transaction_id); end if;
  if tg_op <> 'DELETE' then ids := array_append(ids, new.transaction_id); end if;
  perform 1 from public.transactions t where t.id = any(ids) order by t.id for update;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;
create trigger transaction_tags_edit_lock before insert or update or delete on public.transaction_tags
for each row execute function public.lock_tagged_transaction();

-- Deferred integrity checks must be able to verify a pair even when one of its
-- accounts has since become private. The function returns no account data.
alter function public.assert_transfer_pair_integrity() security definer;
alter function public.assert_transfer_pair_integrity() set search_path = pg_catalog, public, pg_temp;
alter function public.complete_transfer_unlink() security definer;
alter function public.complete_transfer_unlink() set search_path = pg_catalog, public, pg_temp;

create function public.transaction_editor_context(p_transaction_id uuid)
returns table (
  tag_ids uuid[], rule_id uuid, rule_updated_at timestamptz, rule_enabled boolean,
  counterpart_updated_at timestamptz, manually_recorded_pair boolean
)
language sql stable security definer set search_path = '' as $$
  select
    coalesce((select array_agg(tag.tag_id order by tag.tag_id) from public.transaction_tags tag
      where tag.transaction_id = t.id and tag.household_id = t.household_id), '{}'::uuid[]),
    r.id, r.updated_at, coalesce(r.enabled, false), paired.updated_at,
    a.owner_user_id = auth.uid() and coalesce(other_account.owner_user_id = auth.uid(), false)
      and not a.is_hidden and not coalesce(other_account.is_hidden, true)
      and exists (select 1 from public.manual_transaction_requests receipt
        where receipt.user_id = auth.uid() and receipt.household_id = t.household_id
          and ((receipt.transaction_id = t.id and receipt.counterpart_id = paired.id)
            or (receipt.counterpart_id = t.id and receipt.transaction_id = paired.id)))
  from public.transactions t
  join public.accounts a on a.id = t.account_id and a.household_id = t.household_id
  left join public.transactions paired on paired.id = t.transfer_pair_id and paired.household_id = t.household_id
    and paired.deleted_at is null and paired.account_id in (select public.current_visible_account_ids())
  left join public.accounts other_account on other_account.id = paired.account_id and other_account.household_id = t.household_id
  left join public.transaction_rules r on r.account_id = t.account_id and r.household_id = t.household_id
    and t.plaid_transaction_id is not null and t.parent_id is null and t.transfer_pair_id is null
    and r.match_description_normalized = public.normalize_transaction_match(coalesce(nullif(btrim(t.original_description), ''), t.description))
  where t.id = p_transaction_id and t.deleted_at is null
    and a.id in (select public.current_visible_account_ids());
$$;

create function public.save_transaction_edit(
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
  if jsonb_typeof(p_patch) is distinct from 'object' or p_expected_updated_at is null then
    raise exception 'Open a fresh transaction before saving' using errcode = '22023';
  end if;
  if exists (select 1 from jsonb_object_keys(p_patch) field where field not in (
      'description','notes','category_id','merchant_id','merchant_name','date','amount_cents','tag_ids',
      'is_hidden','needs_review','rule','date_overridden','amount_overridden','merchant_overridden','new_tag_names'
  )) then
    raise exception 'The transaction contains an unsupported change' using errcode = '22023';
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

revoke all on function public.transaction_editor_context(uuid) from public, anon;
grant execute on function public.transaction_editor_context(uuid) to authenticated;
revoke all on function public.save_transaction_edit(uuid, timestamptz, jsonb, uuid[], timestamptz, boolean) from public, anon;
grant execute on function public.save_transaction_edit(uuid, timestamptz, jsonb, uuid[], timestamptz, boolean) to authenticated;

-- Keep the split editor independent from the metadata form, but compare the
-- actual family at save time and keep each retained part's annotations.
create function public.save_transaction_split_edit(
  p_transaction_id uuid, p_expected_updated_at timestamptz, p_expected_children jsonb, p_parts jsonb
)
returns setof public.transactions
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  parent public.transactions%rowtype;
  updated_part public.transactions%rowtype;
  prior_part jsonb;
  family jsonb;
  current_versions jsonb;
  prior_tags uuid[];
begin
  select t.* into parent from public.transactions t
  where t.id = p_transaction_id and t.deleted_at is null and t.parent_id is null
    and t.account_id in (select public.current_visible_account_ids());
  if not found then raise exception 'Original transaction not found' using errcode = 'P0002'; end if;
  perform 1 from public.accounts a where a.id = parent.account_id and a.household_id = parent.household_id for update;
  perform 1 from public.transactions t where t.id = parent.id
    or (t.parent_id = parent.id and t.account_id = parent.account_id and t.household_id = parent.household_id)
    order by t.id for update;
  select t.* into parent from public.transactions t where t.id = p_transaction_id and t.deleted_at is null
    and t.account_id in (select public.current_visible_account_ids());
  if not found or parent.updated_at is distinct from p_expected_updated_at then
    raise exception 'The original transaction changed. Reload it before editing the split.' using errcode = '40001';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'updated_at', t.updated_at) order by t.id), '[]'),
    coalesce(jsonb_object_agg(t.id::text, to_jsonb(t) || jsonb_build_object('tags',
      (select coalesce(jsonb_agg(tag.tag_id), '[]') from public.transaction_tags tag where tag.transaction_id = t.id))), '{}')
    into current_versions, family
  from public.transactions t where t.parent_id = parent.id and t.deleted_at is null
    and t.account_id = parent.account_id and t.household_id = parent.household_id;
  if current_versions is distinct from (
    select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'updated_at', c.updated_at) order by c.id), '[]')
    from jsonb_to_recordset(p_expected_children) c(id uuid, updated_at timestamptz)
  ) then
    raise exception 'The split changed while you were editing. Reload it before saving.' using errcode = '40001';
  end if;
  if jsonb_typeof(p_parts) is distinct from 'array' or jsonb_array_length(p_parts) > 100 then
    raise exception 'Choose up to 100 split parts' using errcode = '22023';
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_parts) part
    where part->>'id' is not null and not family ? (part->>'id')
  ) or exists (
    select 1 from jsonb_array_elements(p_parts) part where part->>'id' is not null
    group by part->>'id' having count(*) > 1
  ) then raise exception 'Choose existing parts from this split only' using errcode = '22023'; end if;

  for updated_part in select * from public.replace_transaction_splits(parent.id, p_parts) loop
    prior_part := family->(p_parts->(updated_part.split_position - 1)->>'id');
    if prior_part is not null then
      update public.transactions t set notes = prior_part->>'notes',
        merchant_id = (prior_part->>'merchant_id')::uuid,
        merchant_overridden = (prior_part->>'merchant_overridden')::boolean,
        needs_review = (prior_part->>'needs_review')::boolean,
        is_hidden = (prior_part->>'is_hidden')::boolean
      where t.id = updated_part.id returning t.* into updated_part;
      select array_agg(tag::uuid) into prior_tags from jsonb_array_elements_text(prior_part->'tags') tag;
      if prior_tags is not null then perform public.set_transaction_tags(updated_part.id, prior_tags); end if;
    end if;
    return next updated_part;
  end loop;
end;
$$;

revoke all on function public.save_transaction_split_edit(uuid, timestamptz, jsonb, jsonb) from public, anon;
grant execute on function public.save_transaction_split_edit(uuid, timestamptz, jsonb, jsonb) to authenticated;
