-- Keep the existing reversible actions and their receipts intact. The
-- older, nonreversible categorize RPC also marks entries reviewed. The
-- reversible category action only edits classification.
alter function public.undo_ledger_bulk_change(uuid)
  rename to undo_ledger_bulk_change_base;
revoke all on function public.undo_ledger_bulk_change_base(uuid) from public, anon, authenticated, service_role;

-- Carry the exact labels and budget treatment the picker explained. Category
-- groups have no updated_at. A current category ID alone is insufficient.
create function public.ledger_category_choice(category public.categories, category_group public.category_groups)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object('id', category.id, 'name', category.name,
    'system_key', category.system_key, 'exclude_from_budget', category.exclude_from_budget,
    'group_id', category_group.id, 'group_name', category_group.name, 'group_type', category_group.type);
$$;
revoke all on function public.ledger_category_choice(public.categories, public.category_groups)
  from public, anon, authenticated, service_role;

create function public.apply_reviewed_ledger_categories(
  p_rows jsonb, p_expected_hidden boolean, p_choice jsonb, p_request_id uuid
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  p_reference_id uuid := (p_choice->>'id')::uuid;
  scope record;
  requested integer;
  current_count integer;
  eligible_count integer;
  scoped_accounts uuid[];
  changed jsonb;
  undo_rows jsonb;
  undo_accounts uuid[];
  undo_id uuid;
  outcome jsonb;
begin
  if p_request_id is null or p_reference_id is null or p_expected_hidden is null
    or jsonb_typeof(p_rows) is distinct from 'array' then
    raise exception 'Select transactions to categorize.' using errcode = '22023';
  end if;
  requested := jsonb_array_length(p_rows);
  if requested not between 1 and 100 or requested <> (
    select count(distinct input.id) from jsonb_to_recordset(p_rows) input(id uuid, updated_at timestamptz)
    where input.updated_at is not null
  ) then raise exception 'Choose between 1 and 100 distinct transactions.' using errcode = '22023'; end if;

  select * into scope from public.lock_ledger_bulk_scope();
  perform 1 from public.categories category
  join public.category_groups category_group on category_group.id = category.group_id and category_group.household_id = scope.household_id
  where category.id = p_reference_id and category.household_id = scope.household_id
    and public.ledger_category_choice(category, category_group) = p_choice
  for share of category, category_group nowait;
  if not found then raise exception 'This category is unavailable. Refresh and try again.' using errcode = '22023'; end if;

  scoped_accounts := public.lock_ledger_bulk_accounts(scope.household_id, array(
    select distinct entry.account_id from public.transactions entry
    join jsonb_to_recordset(p_rows) input(id uuid) on input.id = entry.id
    where entry.household_id = scope.household_id and entry.deleted_at is null
  ));
  perform 1 from public.transactions entry
  join jsonb_to_recordset(p_rows) input(id uuid, updated_at timestamptz) on input.id = entry.id
  where entry.household_id = scope.household_id and entry.account_id = any(scoped_accounts)
    and entry.deleted_at is null and entry.updated_at = input.updated_at
    -- Selected allocations can inherit Hidden status from their parent.
    and (entry.is_hidden = p_expected_hidden or entry.parent_id is not null)
  order by entry.id for update of entry;
  get diagnostics current_count = row_count;
  if current_count <> requested then
    raise exception 'The selection changed or is unavailable. Review the transactions again.' using errcode = '40001';
  end if;

  -- Keep the previous classification meaningful when Undo is offered.
  perform 1 from public.categories category
  join public.category_groups category_group on category_group.id = category.group_id and category_group.household_id = scope.household_id
  where category.household_id = scope.household_id and category.id in (
    select entry.category_id from public.transactions entry
    join jsonb_to_recordset(p_rows) input(id uuid) on input.id = entry.id
    where entry.household_id = scope.household_id and entry.account_id = any(scoped_accounts)
  ) order by category.id for share of category, category_group nowait;

  with reviewed as materialized (
    select entry.id, entry.account_id, entry.category_id, entry.category_overridden,
      case when category.id is not null then public.ledger_category_choice(category, category_group) end as prior_choice,
      entry.parent_id is null and not entry.has_splits and entry.transfer_pair_id is null as eligible
    from public.transactions entry
    join jsonb_to_recordset(p_rows) input(id uuid) on input.id = entry.id
    left join public.categories category on category.id = entry.category_id and category.household_id = scope.household_id
    left join public.category_groups category_group on category_group.id = category.group_id and category_group.household_id = scope.household_id
    where entry.household_id = scope.household_id and entry.account_id = any(scoped_accounts)
  ), applied as (
    update public.transactions entry
    set category_id = p_reference_id, category_overridden = true
    from reviewed prior
    where entry.id = prior.id and prior.eligible and prior.category_id is distinct from p_reference_id
    returning entry.id, entry.updated_at, prior.account_id, prior.category_id, prior.category_overridden, prior.prior_choice
  )
  select (select count(*) from reviewed where eligible),
    coalesce(jsonb_agg(jsonb_build_object('id', applied.id, 'updated_at', applied.updated_at) order by applied.id), '[]'::jsonb),
    jsonb_agg(to_jsonb(applied) order by applied.id), array_agg(distinct applied.account_id)
  into eligible_count, changed, undo_rows, undo_accounts
  from applied;

  outcome := jsonb_build_object('changed', changed, 'stale', 0,
    'unsupported', requested - eligible_count, 'unchanged', eligible_count - jsonb_array_length(changed));
  if undo_rows is null then return outcome; end if;

  -- Store confirmation with the current Undo. A later action replaces the
  -- entire receipt, including the request ID. Checking never writes again.
  undo_rows := jsonb_build_object('request_id', p_request_id, 'rows', undo_rows,
    'unchanged', outcome->'unchanged', 'unsupported', outcome->'unsupported',
    'account_visibility', (
      select jsonb_object_agg(account.id, account.visibility)
      from public.accounts account where account.id = any(undo_accounts)
    ));
  insert into public.ledger_bulk_undos as receipt
    (editor_id, household_id, membership_token, account_ids, inverse_action, expected_hidden, tag_id, restore_rows)
  values (auth.uid(), scope.household_id, scope.membership_token, undo_accounts, 'categorize', p_expected_hidden, null, undo_rows)
  on conflict (editor_id) do update set id = gen_random_uuid(), household_id = excluded.household_id,
    membership_token = excluded.membership_token, account_ids = excluded.account_ids, inverse_action = excluded.inverse_action,
    expected_hidden = excluded.expected_hidden, tag_id = excluded.tag_id, restore_rows = excluded.restore_rows, result = null
  returning receipt.id into undo_id;
  return outcome || jsonb_build_object('undo_id', undo_id);
end;
$$;

create function public.check_ledger_category_update(p_request_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  scope record;
  receipt public.ledger_bulk_undos%rowtype;
  changed jsonb;
  unavailable constant text := 'No current category update could be confirmed. Refresh the ledger.';
begin
  select * into scope from public.lock_ledger_bulk_scope();
  select undo.* into receipt from public.ledger_bulk_undos undo
  where undo.editor_id = auth.uid() and undo.household_id = scope.household_id
    and undo.membership_token = scope.membership_token and undo.inverse_action = 'categorize'
    and undo.result is null and undo.restore_rows->>'request_id' = p_request_id::text
  for share of undo;
  if not found then raise exception '%', unavailable using errcode = '40001'; end if;
  if not receipt.account_ids <@ public.lock_ledger_bulk_accounts(scope.household_id, receipt.account_ids) then
    raise exception '%', unavailable using errcode = '40001';
  end if;
  if receipt.restore_rows->'account_visibility' is distinct from (
    select jsonb_object_agg(account.id, account.visibility)
    from public.accounts account where account.id = any(receipt.account_ids)
  ) then raise exception '%', unavailable using errcode = '40001'; end if;
  if exists (
    select 1 from jsonb_to_recordset(receipt.restore_rows->'rows') saved(category_id uuid, prior_choice jsonb)
    left join public.categories category on category.id = saved.category_id and category.household_id = scope.household_id
    left join public.category_groups category_group on category_group.id = category.group_id and category_group.household_id = scope.household_id
    where saved.category_id is not null and (category_group.id is null
      or public.ledger_category_choice(category, category_group) is distinct from saved.prior_choice)
  ) then raise exception '%', unavailable using errcode = '40001'; end if;
  select jsonb_agg(jsonb_build_object('id', entry.id, 'updated_at', entry.updated_at) order by entry.id)
  into changed from public.transactions entry
  join jsonb_to_recordset(receipt.restore_rows->'rows') saved(id uuid, account_id uuid, updated_at timestamptz)
    on entry.id = saved.id and entry.account_id = saved.account_id and entry.updated_at = saved.updated_at
  where entry.household_id = scope.household_id and entry.account_id = any(receipt.account_ids)
    and entry.deleted_at is null and entry.is_hidden = receipt.expected_hidden
    and entry.parent_id is null and not entry.has_splits and entry.transfer_pair_id is null;
  if changed is null or jsonb_array_length(changed) <> jsonb_array_length(receipt.restore_rows->'rows') then
    raise exception '%', unavailable using errcode = '40001';
  end if;
  return jsonb_build_object('changed', changed, 'stale', 0, 'undo_id', receipt.id,
    'unsupported', receipt.restore_rows->'unsupported', 'unchanged', receipt.restore_rows->'unchanged');
end;
$$;

create function public.undo_ledger_bulk_change(p_undo_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  scope record;
  receipt public.ledger_bulk_undos%rowtype;
  requested integer;
  current_count integer;
  category_ids uuid[];
  changed jsonb;
  outcome jsonb;
  stale constant text := 'A transaction or category changed or is unavailable. This category change cannot be undone.';
begin
  if not exists (
    select 1 from public.ledger_bulk_undos undo
    where undo.id = p_undo_id and undo.editor_id = auth.uid() and undo.inverse_action = 'categorize'
  ) then
    return public.undo_ledger_bulk_change_base(p_undo_id);
  end if;

  select * into scope from public.lock_ledger_bulk_scope();
  select undo.* into receipt from public.ledger_bulk_undos undo
  where undo.id = p_undo_id and undo.editor_id = auth.uid() and undo.household_id = scope.household_id
    and undo.membership_token = scope.membership_token and undo.inverse_action = 'categorize'
  for update of undo;
  if not found then raise exception '%', stale using errcode = '40001'; end if;
  if not receipt.account_ids <@ public.lock_ledger_bulk_accounts(scope.household_id, receipt.account_ids) then
    raise exception '%', stale using errcode = '40001';
  end if;
  if receipt.restore_rows->'account_visibility' is distinct from (
    select jsonb_object_agg(account.id, account.visibility)
    from public.accounts account where account.id = any(receipt.account_ids)
  ) then raise exception '%', stale using errcode = '40001'; end if;
  if receipt.result is not null then return receipt.result; end if;

  receipt.restore_rows := receipt.restore_rows->'rows';
  category_ids := array(
    select distinct saved.category_id from jsonb_to_recordset(receipt.restore_rows) saved(category_id uuid)
    where saved.category_id is not null
  );
  -- Category deletion can already hold a category lock while waiting on
  -- these accounts. Release our locks on contention and let the caller retry.
  perform 1 from public.categories category
  join public.category_groups category_group on category_group.id = category.group_id and category_group.household_id = scope.household_id
  where category.id = any(category_ids) and category.household_id = scope.household_id
    and exists (select 1 from jsonb_to_recordset(receipt.restore_rows) saved(category_id uuid, prior_choice jsonb)
      where saved.category_id = category.id and saved.prior_choice = public.ledger_category_choice(category, category_group))
  order by category.id for share of category, category_group nowait;
  get diagnostics current_count = row_count;
  if current_count <> cardinality(category_ids) then raise exception '%', stale using errcode = '40001'; end if;

  requested := jsonb_array_length(receipt.restore_rows);
  perform 1 from public.transactions entry
  join jsonb_to_recordset(receipt.restore_rows) saved(id uuid, account_id uuid, updated_at timestamptz)
    on entry.id = saved.id and entry.account_id = saved.account_id
  where entry.household_id = scope.household_id and entry.account_id = any(receipt.account_ids)
    and entry.deleted_at is null and entry.updated_at = saved.updated_at and entry.is_hidden = receipt.expected_hidden
    and entry.parent_id is null and not entry.has_splits and entry.transfer_pair_id is null
  order by entry.id for update of entry;
  get diagnostics current_count = row_count;
  if requested = 0 or current_count <> requested then raise exception '%', stale using errcode = '40001'; end if;

  with restored as (
    update public.transactions entry
    set category_id = saved.category_id, category_overridden = saved.category_overridden
    from jsonb_to_recordset(receipt.restore_rows) saved(id uuid, account_id uuid, updated_at timestamptz,
      category_id uuid, category_overridden boolean)
    where entry.id = saved.id and entry.account_id = saved.account_id and entry.household_id = scope.household_id
      and entry.updated_at = saved.updated_at
    returning entry.id, entry.updated_at
  )
  select coalesce(jsonb_agg(to_jsonb(restored) order by restored.id), '[]'::jsonb) into changed from restored;
  if jsonb_array_length(changed) <> requested then raise exception '%', stale using errcode = '40001'; end if;

  outcome := jsonb_build_object('changed', changed, 'stale', 0, 'unsupported', 0, 'unchanged', 0);
  -- Keep the visibility check available when replaying a completed Undo.
  update public.ledger_bulk_undos undo
  set result = outcome, restore_rows = jsonb_build_object('account_visibility', undo.restore_rows->'account_visibility')
  where undo.id = receipt.id;
  return outcome;
end;
$$;

revoke all on function public.apply_reviewed_ledger_categories(jsonb, boolean, jsonb, uuid),
  public.check_ledger_category_update(uuid),
  public.undo_ledger_bulk_change(uuid) from public, anon, authenticated, service_role;
grant execute on function public.apply_reviewed_ledger_categories(jsonb, boolean, jsonb, uuid),
  public.check_ledger_category_update(uuid),
  public.undo_ledger_bulk_change(uuid) to authenticated;

do $release$
declare rpc text;
begin
  foreach rpc in array array['public.apply_reviewed_ledger_categories(jsonb,boolean,jsonb,uuid)',
    'public.check_ledger_category_update(uuid)',
    'public.undo_ledger_bulk_change(uuid)']
  loop
    if not has_function_privilege('authenticated', rpc, 'EXECUTE') or has_function_privilege('anon', rpc, 'EXECUTE')
      or has_function_privilege('service_role', rpc, 'EXECUTE') then
      raise exception 'Could not verify category Undo permissions for %', rpc;
    end if;
  end loop;
  foreach rpc in array array['public.ledger_category_choice(public.categories,public.category_groups)',
    'public.undo_ledger_bulk_change_base(uuid)']
  loop
    if has_function_privilege('authenticated', rpc, 'EXECUTE') or has_function_privilege('anon', rpc, 'EXECUTE')
      or has_function_privilege('service_role', rpc, 'EXECUTE') then
      raise exception 'Could not verify private ledger Undo permissions for %', rpc;
    end if;
  end loop;
  update mintea_deploy.backend set contract = '20261223022000', revision = null
    where singleton and contract = '20261223013000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
