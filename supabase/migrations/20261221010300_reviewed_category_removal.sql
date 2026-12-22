create function public.delete_category_with_reassignment(
  p_category_id uuid,
  p_expected_updated_at timestamptz,
  p_reassign_to uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  source public.categories%rowtype;
  source_type public.category_type;
begin
  if auth.uid() is null or not public.financial_mfa_authorized() then
    raise exception 'Verify your account before deleting a category';
  end if;

  -- The source lock also prevents new foreign-key references until commit.
  select category.* into source
  from public.categories category
  where category.id = p_category_id and category.household_id in (select public.current_household_ids())
  for update;
  if not found or source.is_system or source.updated_at is distinct from p_expected_updated_at then
    raise exception 'This category is unavailable or has changed. Refresh before deleting it.';
  end if;

  select category_group.type into source_type from public.category_groups category_group
  where category_group.id = source.group_id and category_group.household_id = source.household_id
  for share;
  if p_reassign_to is not null then
    perform 1 from public.categories destination
    join public.category_groups destination_group on destination_group.id = destination.group_id
      and destination_group.household_id = destination.household_id
    where destination.id = p_reassign_to and destination.id <> source.id
      and destination.household_id = source.household_id and destination_group.type = source_type
    for share of destination, destination_group;
    if not found then
      raise exception 'Choose another category with the same reporting type.';
    end if;
  end if;

  -- Lock account access during the rewrite. Return a generic failure for any
  -- dependency the caller cannot safely move or that would be removed.
  perform 1 from public.accounts account where exists (
    select 1 from public.transactions transaction
    where transaction.account_id = account.id and transaction.category_id = source.id
  ) order by account.id for share;
  if exists (
    select 1 from public.transactions transaction
    where transaction.category_id = source.id and (
      transaction.household_id <> source.household_id or
      transaction.account_id not in (select public.current_visible_account_ids())
    )
  ) or exists (select 1 from public.transaction_rules where category_id = source.id)
    or exists (select 1 from public.budget_category_plans where category_id = source.id)
    or exists (select 1 from public.budget_irregular_targets where category_id = source.id)
    or exists (select 1 from public.merchants where default_category_id = source.id) then
    raise exception 'This category is still in use. Update its settings and assignments before deleting it.';
  end if;

  update public.transactions set category_id = p_reassign_to, category_overridden = true
  where category_id = source.id and household_id = source.household_id;
  delete from public.categories where id = source.id;
end;
$$;

revoke all on function public.delete_category_with_reassignment(uuid, timestamptz, uuid) from public, anon;
grant execute on function public.delete_category_with_reassignment(uuid, timestamptz, uuid) to authenticated;

create function public.delete_reviewed_category_group(
  p_group_id uuid,
  p_move_to_group_id uuid,
  p_expected_name text,
  p_expected_type public.category_type,
  p_expected_count integer
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  source public.category_groups%rowtype;
  remaining integer;
  moved integer := 0;
begin
  if auth.uid() is null or not public.financial_mfa_authorized() then
    raise exception 'Verify your account before deleting a group';
  end if;
  -- A concurrent category insertion takes a key-share lock on this group.
  select * into source from public.category_groups
  where id = p_group_id and household_id in (select public.current_household_ids())
  for update;
  if not found then raise exception 'Group not found'; end if;

  if exists (select 1 from public.categories where group_id = p_group_id and household_id <> source.household_id) then
    raise exception 'This group has categories that cannot be moved.';
  end if;
  select count(*) into remaining from public.categories where group_id = p_group_id;
  if p_expected_name is not null and (source.name is distinct from p_expected_name
    or source.type is distinct from p_expected_type or remaining is distinct from p_expected_count) then
    raise exception 'This group changed. Refresh before deleting it.';
  end if;
  if remaining > 0 then
    if p_move_to_group_id is null then
      raise exception 'This group still has % categories; choose where they should go', remaining;
    end if;
    if p_move_to_group_id = p_group_id then raise exception 'A group cannot be moved into itself'; end if;

    perform 1 from public.category_groups
    where id = p_move_to_group_id and household_id = source.household_id
    for share;
    if not found then raise exception 'Destination group not found'; end if;

    update public.categories set group_id = p_move_to_group_id
    where group_id = p_group_id;
    get diagnostics moved = row_count;
    if moved <> remaining then raise exception 'This group changed. Refresh before deleting it.'; end if;
  end if;
  delete from public.category_groups where id = p_group_id;
  return moved;
end;
$$;

revoke all on function public.delete_reviewed_category_group(uuid, uuid, text, public.category_type, integer) from public, anon;
grant execute on function public.delete_reviewed_category_group(uuid, uuid, text, public.category_type, integer) to authenticated;

create or replace function public.delete_category_group(p_group_id uuid, p_move_to_group_id uuid default null)
returns integer
language sql
security invoker
set search_path = ''
as $$
  select public.delete_reviewed_category_group(p_group_id, p_move_to_group_id, null, null, null);
$$;

revoke all on function public.delete_category_group(uuid, uuid) from public, anon;
