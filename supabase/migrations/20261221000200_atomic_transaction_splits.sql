-- Preserve the editor's row order. Older allocations and generated offsets
-- have no explicit position and sort after the user-entered parts.
alter table public.transactions add column split_position integer check (split_position > 0);

-- Current account visibility is necessary for both ends of a split. A child
-- must also agree with its parent on household and account identity.
create function public.visible_split_parent(p_parent_id uuid, p_household_id uuid, p_account_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.transactions as parent
     where parent.id = p_parent_id and parent.parent_id is null and parent.deleted_at is null
       and parent.household_id = p_household_id and parent.account_id = p_account_id
       and parent.account_id in (select public.current_visible_account_ids())
  );
$$;

revoke all on function public.visible_split_parent(uuid, uuid, uuid) from public;
grant execute on function public.visible_split_parent(uuid, uuid, uuid) to authenticated;

create policy transaction_split_parent_read on public.transactions
  as restrictive for select to authenticated
  using (parent_id is null or public.visible_split_parent(parent_id, household_id, account_id));

-- Writers must replace the allocations together. The restrictive DELETE policy
-- also keeps older clients from deleting children before their insert is refused.
create policy transaction_split_insert on public.transactions
  as restrictive for insert to authenticated
  with check (parent_id is null and not has_splits);

create policy transaction_split_delete on public.transactions
  as restrictive for delete to authenticated
  using (parent_id is null);

create function public.guard_transaction_split_edit()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user <> 'authenticated' then
    return new;
  end if;

  if new.parent_id is distinct from old.parent_id or new.has_splits is distinct from old.has_splits then
    raise exception 'Edit the split from the original transaction' using errcode = '22023';
  end if;

  if old.parent_id is not null then
    if new.amount_cents is distinct from old.amount_cents or new.currency is distinct from old.currency
       or new.household_id is distinct from old.household_id or new.account_id is distinct from old.account_id
       or new.date is distinct from old.date or new.is_pending is distinct from old.is_pending
       or new.transfer_pair_id is distinct from old.transfer_pair_id
       or new.split_position is distinct from old.split_position then
      raise exception 'Edit the split from the original transaction' using errcode = '22023';
    end if;
  elsif old.has_splits and (
    new.amount_cents is distinct from old.amount_cents or new.currency is distinct from old.currency
    or new.household_id is distinct from old.household_id or new.account_id is distinct from old.account_id
  ) then
    raise exception 'Remove the split before changing the transaction amount or account' using errcode = '22023';
  end if;

  if (old.parent_id is not null or old.has_splits) and new.category_id is distinct from old.category_id
     and new.category_id is not null and not exists (
       select 1 from public.categories as category
       join public.category_groups as category_group on category_group.id = category.group_id
       where category.id = new.category_id and category.household_id = old.household_id
         and category_group.household_id = old.household_id and category_group.type <> 'transfer'
     ) then
    raise exception 'Choose a non-transfer category in this household' using errcode = '22023';
  end if;

  return new;
end;
$$;

create trigger transaction_split_structure
before update on public.transactions
for each row execute function public.guard_transaction_split_edit();

-- Keep the split marker scoped to the active children of this parent. Legacy
-- rows that reference a different account or household remain inaccessible.
create or replace function public.sync_parent_has_splits()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  parent_ids uuid[] := '{}';
begin
  if tg_op in ('INSERT', 'UPDATE') and new.parent_id is not null then
    parent_ids := array_append(parent_ids, new.parent_id);
  end if;
  if tg_op in ('DELETE', 'UPDATE') and old.parent_id is not null then
    parent_ids := array_append(parent_ids, old.parent_id);
  end if;
  update public.transactions as parent
     set has_splits = exists (
       select 1 from public.transactions as child
        where child.parent_id = parent.id and child.deleted_at is null
          and child.household_id = parent.household_id and child.account_id = parent.account_id
     )
   where parent.id = any(parent_ids);
  return null;
end;
$$;

revoke all on function public.sync_parent_has_splits() from public;
drop trigger transactions_sync_splits on public.transactions;
create trigger transactions_sync_splits
after insert or update of parent_id, household_id, account_id, deleted_at or delete on public.transactions
for each row execute function public.sync_parent_has_splits();

-- These inherited fields follow changes made to the original row. Child-level
-- hide and categorization remain independent. Reports also check the parent.
create or replace function public.sync_split_child_date()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.parent_id is null and (
    new.date is distinct from old.date or new.authorized_date is distinct from old.authorized_date
    or new.currency is distinct from old.currency or new.is_pending is distinct from old.is_pending
    or new.date_overridden is distinct from old.date_overridden
  ) then
    update public.transactions as child
       set date = new.date, authorized_date = new.authorized_date, date_overridden = new.date_overridden,
           currency = new.currency, is_pending = new.is_pending
     where child.parent_id = new.id and child.household_id = new.household_id
       and child.account_id = new.account_id;
  end if;
  return null;
end;
$$;

revoke all on function public.sync_split_child_date() from public;
drop trigger transactions_sync_split_date on public.transactions;
create trigger transactions_sync_split_date
after update of date, authorized_date, currency, is_pending, date_overridden on public.transactions
for each row execute function public.sync_split_child_date();

-- Newly split rows always inherit the original currency and pending state.
-- Apply the same rule to historical allocations without rewriting user amounts.
update public.transactions as child
   set currency = parent.currency, is_pending = parent.is_pending
  from public.transactions as parent
 where child.parent_id = parent.id and parent.parent_id is null
   and child.household_id = parent.household_id and child.account_id = parent.account_id
   and (child.currency is distinct from parent.currency or child.is_pending is distinct from parent.is_pending);

create function public.replace_transaction_splits(p_transaction_id uuid, p_parts jsonb)
returns setof public.transactions
language plpgsql
security definer
set search_path = ''
as $$
declare
  parent public.transactions%rowtype;
  part_count integer;
begin
  select transaction.* into parent
    from public.transactions as transaction
    join public.accounts as account on account.id = transaction.account_id
     and account.household_id = transaction.household_id
    join public.household_members as member on member.household_id = transaction.household_id
     and member.user_id = (select auth.uid())
   where transaction.id = p_transaction_id and transaction.deleted_at is null
     and account.deleted_at is null
     and (account.visibility = 'family' or account.owner_user_id = (select auth.uid()))
   for update of transaction for share of account for key share of member;

  if not found or parent.parent_id is not null then
    raise exception 'Original transaction not found' using errcode = 'P0002';
  end if;

  if jsonb_typeof(p_parts) is distinct from 'array' then
    raise exception 'Splits must be a list of parts' using errcode = '22023';
  end if;
  part_count := jsonb_array_length(p_parts);
  if part_count = 1 then
    raise exception 'Add at least two parts to split this transaction' using errcode = '22023';
  end if;

  if part_count > 0 then
    if parent.transfer_pair_id is not null or exists (
      select 1 from public.categories as category
      join public.category_groups as category_group on category_group.id = category.group_id
      where category.id = parent.category_id and category.household_id = parent.household_id
        and category_group.type = 'transfer'
    ) then
      raise exception 'Transfers cannot be split' using errcode = '22023';
    end if;
    if parent.currency !~ '^[A-Z]{3}$' then
      raise exception 'The original transaction has an invalid currency' using errcode = '22023';
    end if;

    if exists (
      select 1 from jsonb_array_elements(p_parts) as element(part)
       where jsonb_typeof(element.part) is distinct from 'object'
         or jsonb_typeof(element.part->'amount_cents') is distinct from 'number'
         or coalesce(jsonb_typeof(element.part->'category_id'), 'null') not in ('null', 'string')
         or coalesce(jsonb_typeof(element.part->'description'), 'null') not in ('null', 'string')
    ) then
      raise exception 'Each split needs a whole-cent amount and a valid category' using errcode = '22023';
    end if;
    if exists (
      select 1 from jsonb_to_recordset(p_parts) as part(amount_cents numeric, category_id uuid)
       where part.amount_cents <> trunc(part.amount_cents) or part.amount_cents = 0
         or part.amount_cents not between -9223372036854775808 and 9223372036854775807
         or (part.category_id is not null and not exists (
           select 1 from public.categories as category
           join public.category_groups as category_group on category_group.id = category.group_id
           where category.id = part.category_id and category.household_id = parent.household_id
             and category_group.household_id = parent.household_id and category_group.type <> 'transfer'
         ))
    ) then
      raise exception 'Each split needs a nonzero whole-cent amount and a valid non-transfer category' using errcode = '22023';
    end if;
    if (select sum(amount_cents) from jsonb_to_recordset(p_parts) as part(amount_cents numeric))
       <> parent.amount_cents then
      raise exception 'Splits must add up to the original transaction amount' using errcode = '22023';
    end if;
  end if;

  delete from public.transactions as child
   where child.parent_id = parent.id and child.household_id = parent.household_id
     and child.account_id = parent.account_id;

  return query
    insert into public.transactions (
      household_id, account_id, parent_id, date, authorized_date, amount_cents, currency, description,
      original_description, category_id, merchant_id, is_pending, needs_review, date_overridden, split_position
    )
    select parent.household_id, parent.account_id, parent.id, parent.date, parent.authorized_date,
           part.amount_cents::bigint, parent.currency, coalesce(nullif(btrim(part.description), ''), parent.description),
           parent.original_description, part.category_id, parent.merchant_id, parent.is_pending, false,
           parent.date_overridden, item.position::integer
      from jsonb_array_elements(p_parts) with ordinality as item(value, position)
      cross join lateral jsonb_to_record(item.value) as part(amount_cents numeric, category_id uuid, description text)
     order by item.position
    returning *;
end;
$$;

revoke all on function public.replace_transaction_splits(uuid, jsonb) from public, anon;
grant execute on function public.replace_transaction_splits(uuid, jsonb) to authenticated;
