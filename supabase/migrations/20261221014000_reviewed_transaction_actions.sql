-- Keep the existing RPCs for older clients. Current clients submit the exact
-- revisions they reviewed before a removal or transfer change.
create function public.reviewed_transfer_candidates(p_transaction_id uuid)
returns table (
  id uuid, account_id uuid, account_name text, date date, amount_cents bigint,
  currency char(3), description text, days_apart integer,
  updated_at timestamptz, source_updated_at timestamptz
)
language sql stable security invoker set search_path = '' as $$
  select candidate.*, entry.updated_at, source.updated_at
  from public.transfer_candidates(p_transaction_id) candidate
  join public.transactions entry on entry.id = candidate.id
  join public.transactions source on source.id = p_transaction_id
  order by candidate.days_apart, candidate.date desc, entry.created_at desc, candidate.id;
$$;

create function public.apply_reviewed_transaction_action(
  p_action text, p_transaction_id uuid, p_expected_rows jsonb, p_counterpart_id uuid default null
)
returns void language plpgsql security invoker set search_path = '' as $$
declare
  source public.transactions%rowtype;
  counterpart public.transactions%rowtype;
  root_id uuid;
  pair_id uuid;
  account_ids uuid[];
  expected_rows jsonb;
  current_rows jsonb;
  expected_account_count integer;
  locked_account_count integer;
begin
  if p_action is null or p_action not in ('remove', 'match', 'unlink')
    or jsonb_typeof(p_expected_rows) is distinct from 'array'
    or (p_action = 'match') is distinct from (p_counterpart_id is not null) then
    raise exception 'Review the transaction before applying this action.' using errcode = '22023';
  end if;

  select jsonb_agg(to_jsonb(reviewed) order by reviewed.id) into expected_rows
  from jsonb_to_recordset(p_expected_rows) reviewed(id uuid, updated_at timestamptz);
  select entry.* into source from public.transactions entry
  where entry.id = p_transaction_id and entry.deleted_at is null;
  if not found or not coalesce(expected_rows @> jsonb_build_array(jsonb_build_object(
    'id', source.id, 'updated_at', source.updated_at)), false) then
    raise exception 'The transaction changed or is unavailable. Reload it before continuing.' using errcode = '40001';
  end if;

  root_id := coalesce(source.parent_id, source.id);
  pair_id := case when p_action = 'match' then p_counterpart_id else source.transfer_pair_id end;
  account_ids := array[source.account_id];
  expected_account_count := 1;
  if pair_id is not null then
    select entry.* into counterpart from public.transactions entry
    where entry.id = pair_id and entry.household_id = source.household_id and entry.deleted_at is null;
    if not found or counterpart.account_id = source.account_id then
      raise exception 'The matching transaction changed or is unavailable. Reload it before continuing.' using errcode = '40001';
    end if;
    account_ids := array_append(account_ids, counterpart.account_id);
    expected_account_count := 2;
  elsif p_action = 'unlink' then
    raise exception 'The transfer match changed. Reload it before continuing.' using errcode = '40001';
  end if;

  -- Use the same account-first lock order as the transaction and split editors.
  perform 1 from public.accounts account
  where account.id = any(account_ids) and account.household_id = source.household_id
    and account.deleted_at is null and account.merged_into_account_id is null
  order by account.id for update;
  get diagnostics locked_account_count = row_count;
  if locked_account_count <> expected_account_count then
    raise exception 'An account changed or is unavailable. Reload the transaction before continuing.' using errcode = '40001';
  end if;

  perform 1 from public.transactions entry where entry.household_id = source.household_id
    and entry.deleted_at is null and (entry.id in (root_id, pair_id)
      or (p_action = 'remove' and entry.account_id = source.account_id and entry.parent_id = root_id))
  order by entry.id for update;
  select jsonb_agg(jsonb_build_object('id', entry.id, 'updated_at', entry.updated_at) order by entry.id) into current_rows
  from public.transactions entry
  where entry.household_id = source.household_id and entry.deleted_at is null
    and ((entry.id = root_id and entry.account_id = source.account_id)
      or (entry.id = pair_id and entry.account_id = counterpart.account_id)
      or (p_action = 'remove' and entry.account_id = source.account_id and entry.parent_id = root_id));
  if current_rows is null or current_rows is distinct from expected_rows then
    raise exception 'The transaction or related entries changed. Reload and review them again.' using errcode = '40001';
  end if;

  case p_action
    when 'remove' then
      update public.transactions entry set deleted_at = statement_timestamp(), is_hidden = true
      where entry.household_id = source.household_id and entry.account_id = source.account_id
        and entry.deleted_at is null and (entry.id = root_id or entry.parent_id = root_id);
    when 'match' then perform public.link_transfer_pair(p_transaction_id, pair_id);
    when 'unlink' then perform public.unlink_transfer_pair(p_transaction_id);
  end case;
end;
$$;

revoke all on function public.reviewed_transfer_candidates(uuid),
  public.apply_reviewed_transaction_action(text, uuid, jsonb, uuid) from public, anon;
grant execute on function public.reviewed_transfer_candidates(uuid),
  public.apply_reviewed_transaction_action(text, uuid, jsonb, uuid) to authenticated;

-- A later assignment invalidates ledger selections that could otherwise
-- finish the review or hide the entry and silently clear the newer assignment.
create function public.touch_assigned_transaction_revision()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  update public.transactions entry set updated_at = entry.updated_at
  where entry.id = new.transaction_id and entry.account_id = new.account_id
    and entry.household_id = new.household_id and entry.deleted_at is null;
  return null;
end;
$$;

create trigger family_review_transaction_revision
after insert or update of reviewer_user_id on public.family_transaction_review_assignments
for each row execute function public.touch_assigned_transaction_revision();
revoke all on function public.touch_assigned_transaction_revision() from public, anon, authenticated;
