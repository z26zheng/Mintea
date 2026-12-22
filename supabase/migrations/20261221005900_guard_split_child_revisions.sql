-- Ledger editors use updated_at as an optimistic revision. Two changes in
-- one database transaction, or in the same clock tick, must not share it.
create function public.advance_transaction_revision()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.updated_at := greatest(clock_timestamp(), old.updated_at + interval '1 microsecond');
  return new;
end;
$$;

drop trigger transactions_updated_at on public.transactions;
create trigger transactions_updated_at
before update on public.transactions for each row execute function public.advance_transaction_revision();

-- The existing BEFORE tag trigger locks the affected transaction rows.
-- Advance a child's revision only after an assignment actually changes.
create function public.touch_split_child_tag_revision()
returns trigger language plpgsql set search_path = '' as $$
declare
  ids uuid[] := '{}';
begin
  if tg_op = 'UPDATE' and (old.transaction_id, old.tag_id, old.household_id)
    is not distinct from (new.transaction_id, new.tag_id, new.household_id) then
    return null;
  end if;
  if tg_op <> 'INSERT' then ids := array_append(ids, old.transaction_id); end if;
  if tg_op <> 'DELETE' then ids := array_append(ids, new.transaction_id); end if;
  update public.transactions child set updated_at = child.updated_at
  where child.id = any(ids) and child.parent_id is not null and child.deleted_at is null;
  return null;
end;
$$;

create trigger transaction_tags_split_child_revision
after insert or update or delete on public.transaction_tags
for each row execute function public.touch_split_child_tag_revision();

-- Invalidate reviews opened before tag assignments advanced child revisions.
update public.transactions child set updated_at = child.updated_at
where child.parent_id is not null and child.deleted_at is null;

-- All split writes lock the account first and the family of ledger rows in ID
-- order. Re-read the root in its original account and family after the locks.
create function public.lock_transaction_split_root(p_transaction_id uuid)
returns public.transactions language plpgsql security definer set search_path = '' as $$
declare
  original public.transactions%rowtype;
  locked public.transactions%rowtype;
begin
  if auth.uid() is null or not public.financial_mfa_authorized() then
    raise exception 'Verify your authenticator before editing a split.' using errcode = '42501';
  end if;
  select t.* into original from public.transactions t
  where t.id = p_transaction_id and t.deleted_at is null and t.parent_id is null
    and t.account_id in (select public.current_visible_account_ids());
  if not found then raise exception 'Original transaction not found' using errcode = 'P0002'; end if;

  perform 1 from public.accounts a where a.id = original.account_id and a.household_id = original.household_id for update;
  perform 1 from public.transactions t
  where t.account_id = original.account_id and t.household_id = original.household_id
    and (t.id = original.id or t.parent_id = original.id)
  order by t.id for update;

  select t.* into locked from public.transactions t
  join public.accounts a on a.id = t.account_id and a.household_id = t.household_id
  join public.household_members member on member.household_id = t.household_id and member.user_id = (select auth.uid())
  where t.id = original.id and t.account_id = original.account_id and t.household_id = original.household_id
    and t.deleted_at is null and t.parent_id is null
    and a.deleted_at is null and a.merged_into_account_id is null
    and (a.visibility = 'family' or a.owner_user_id = (select auth.uid()))
  for key share of member;
  if not found then raise exception 'Original transaction not found' using errcode = 'P0002'; end if;
  return locked;
end;
$$;

-- Call only after locking and authorizing the original transaction. Keeping
-- an allocation keeps its identity, tags, notes, and all other annotations.
create function public.write_transaction_split_parts(p_parent public.transactions, p_parts jsonb)
returns setof public.transactions language plpgsql set search_path = '' as $$
declare
  part_count integer;
begin
  if jsonb_typeof(p_parts) is distinct from 'array' then
    raise exception 'Splits must be a list of parts' using errcode = '22023';
  end if;
  part_count := jsonb_array_length(p_parts);
  if part_count = 1 or part_count > 100 then
    raise exception 'Choose between 2 and 100 parts to split this transaction' using errcode = '22023';
  end if;

  if part_count > 0 then
    if p_parent.transfer_pair_id is not null or exists (
      select 1 from public.categories category
      join public.category_groups category_group on category_group.id = category.group_id
      where category.id = p_parent.category_id and category.household_id = p_parent.household_id
        and category_group.type = 'transfer'
    ) then
      raise exception 'Transfers cannot be split' using errcode = '22023';
    end if;
    if p_parent.currency !~ '^[A-Z]{3}$' then
      raise exception 'The original transaction has an invalid currency' using errcode = '22023';
    end if;

    if exists (
      select 1 from jsonb_array_elements(p_parts) element(part)
      where jsonb_typeof(element.part) is distinct from 'object'
        or jsonb_typeof(element.part->'amount_cents') is distinct from 'number'
        or coalesce(jsonb_typeof(element.part->'id'), 'null') not in ('null', 'string')
        or coalesce(jsonb_typeof(element.part->'category_id'), 'null') not in ('null', 'string')
        or coalesce(jsonb_typeof(element.part->'description'), 'null') not in ('null', 'string')
    ) then
      raise exception 'Each split needs a whole-cent amount and a valid category' using errcode = '22023';
    end if;
    if exists (
      select 1 from jsonb_to_recordset(p_parts) part(id uuid, amount_cents numeric, category_id uuid)
      where part.amount_cents <> trunc(part.amount_cents) or part.amount_cents = 0
        or part.amount_cents not between -9223372036854775808 and 9223372036854775807
        or (part.category_id is not null and not exists (
          select 1 from public.categories category
          join public.category_groups category_group on category_group.id = category.group_id
          where category.id = part.category_id and category.household_id = p_parent.household_id
            and category_group.household_id = p_parent.household_id and category_group.type <> 'transfer'
        ))
    ) then
      raise exception 'Each split needs a nonzero whole-cent amount and a valid non-transfer category' using errcode = '22023';
    end if;
    if (select sum(amount_cents) from jsonb_to_recordset(p_parts) part(amount_cents numeric)) <> p_parent.amount_cents then
      raise exception 'Splits must add up to the original transaction amount' using errcode = '22023';
    end if;
    if exists (
      select 1 from jsonb_to_recordset(p_parts) part(id uuid)
      where part.id is not null and not exists (
        select 1 from public.transactions child
        where child.id = part.id and child.parent_id = p_parent.id and child.deleted_at is null
          and child.account_id = p_parent.account_id and child.household_id = p_parent.household_id
      )
    ) or exists (
      select 1 from jsonb_to_recordset(p_parts) part(id uuid) where part.id is not null
      group by part.id having count(*) > 1
    ) then
      raise exception 'Choose existing parts from this split only' using errcode = '22023';
    end if;
  end if;

  update public.transactions child
  set amount_cents = part.amount_cents,
      category_overridden = child.category_overridden or child.category_id is distinct from part.category_id,
      category_id = part.category_id,
      description = coalesce(nullif(btrim(part.description), ''), child.description),
      split_position = item.position,
      plaid_split_adjustment = child.plaid_split_adjustment and (
        (child.amount_cents, child.category_id, child.description) is not distinct from
        (part.amount_cents, part.category_id, coalesce(nullif(btrim(part.description), ''), child.description))
      )
  from jsonb_array_elements(p_parts) with ordinality item(value, position)
  cross join lateral jsonb_to_record(item.value) part(id uuid, amount_cents bigint, category_id uuid, description text)
  where child.id = part.id and child.parent_id = p_parent.id and child.deleted_at is null
    and child.account_id = p_parent.account_id and child.household_id = p_parent.household_id
    and (child.amount_cents, child.category_id, child.description, child.split_position)
      is distinct from (part.amount_cents, part.category_id, coalesce(nullif(btrim(part.description), ''), child.description), item.position);

  delete from public.transactions child
  where child.parent_id = p_parent.id and child.deleted_at is null
    and child.account_id = p_parent.account_id and child.household_id = p_parent.household_id
    and not exists (select 1 from jsonb_to_recordset(p_parts) part(id uuid) where part.id = child.id);

  insert into public.transactions (
    household_id, account_id, parent_id, date, authorized_date, amount_cents, currency, description,
    original_description, category_id, merchant_id, is_pending, needs_review, date_overridden, split_position
  )
  select p_parent.household_id, p_parent.account_id, p_parent.id, p_parent.date, p_parent.authorized_date,
    part.amount_cents, p_parent.currency, coalesce(nullif(btrim(part.description), ''), p_parent.description),
    p_parent.original_description, part.category_id, p_parent.merchant_id, p_parent.is_pending, false,
    p_parent.date_overridden, item.position
  from jsonb_array_elements(p_parts) with ordinality item(value, position)
  cross join lateral jsonb_to_record(item.value) part(id uuid, amount_cents bigint, category_id uuid, description text)
  where part.id is null order by item.position;

  return query select child.* from public.transactions child
  where child.parent_id = p_parent.id and child.deleted_at is null
    and child.account_id = p_parent.account_id and child.household_id = p_parent.household_id
  order by child.split_position, child.id;
end;
$$;

create or replace function public.save_transaction_split_edit(
  p_transaction_id uuid, p_expected_updated_at timestamptz, p_expected_children jsonb, p_parts jsonb
)
returns setof public.transactions
language plpgsql security definer set search_path = '' as $$
declare
  parent public.transactions%rowtype;
  current_versions jsonb;
begin
  parent := public.lock_transaction_split_root(p_transaction_id);
  if parent.updated_at is distinct from p_expected_updated_at then
    raise exception 'The original transaction changed. Reload it before editing the split.' using errcode = '40001';
  end if;
  if jsonb_typeof(p_expected_children) is distinct from 'array' then
    raise exception 'Reload the split before editing.' using errcode = '22023';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'updated_at', t.updated_at) order by t.id), '[]')
  into current_versions from public.transactions t
  where t.parent_id = parent.id and t.deleted_at is null
    and t.account_id = parent.account_id and t.household_id = parent.household_id;
  if current_versions is distinct from (
    select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'updated_at', c.updated_at) order by c.id), '[]')
    from jsonb_to_recordset(p_expected_children) c(id uuid, updated_at timestamptz)
  ) then
    raise exception 'The split changed while you were editing. Reload it before saving.' using errcode = '40001';
  end if;
  return query select * from public.write_transaction_split_parts(parent, p_parts);
end;
$$;

-- The older endpoint has no reviewed revisions. It can create a new split
-- but cannot overwrite or remove existing parts and their annotations.
create or replace function public.replace_transaction_splits(p_transaction_id uuid, p_parts jsonb)
returns setof public.transactions
language plpgsql security definer set search_path = '' as $$
declare
  parent public.transactions%rowtype;
begin
  parent := public.lock_transaction_split_root(p_transaction_id);
  if exists (
    select 1 from public.transactions child
    where child.parent_id = parent.id and child.deleted_at is null
      and child.account_id = parent.account_id and child.household_id = parent.household_id
  ) then
    raise exception 'Reopen this split in the current app before changing or removing it.' using errcode = '40001';
  end if;
  return query select * from public.write_transaction_split_parts(parent, p_parts);
end;
$$;

revoke all on function public.advance_transaction_revision(), public.touch_split_child_tag_revision(),
  public.lock_transaction_split_root(uuid), public.write_transaction_split_parts(public.transactions, jsonb)
  from public, anon, authenticated;
