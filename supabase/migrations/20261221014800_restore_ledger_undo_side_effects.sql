-- The inverse ledger action also runs the tag and Family review triggers.
-- Keep their prior state on the server, alongside the revisions to undo.
create table public.ledger_bulk_undos (
  editor_id uuid primary key references auth.users(id) on delete cascade,
  id uuid not null unique default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  membership_token uuid not null,
  account_ids uuid[] not null,
  inverse_action text not null,
  expected_hidden boolean not null,
  tag_id uuid,
  restore_rows jsonb not null,
  result jsonb
);
alter table public.ledger_bulk_undos enable row level security;
revoke all on public.ledger_bulk_undos from public, anon, authenticated;

create function public.lock_ledger_bulk_scope()
returns table (household_id uuid, membership_token uuid)
language plpgsql set search_path = '' as $$
declare
  editor uuid := auth.uid();
  family uuid;
begin
  if editor is null or not public.financial_mfa_authorized() then
    raise exception 'Verify your authenticator to update transactions.' using errcode = '42501';
  end if;

  select profile.household_id into family
  from public.profiles profile where profile.id = editor for share;
  perform 1 from public.households household where household.id = family for no key update;
  return query
    select member.household_id, member.membership_token from public.household_members member
    where member.user_id = editor and member.household_id = family;
  if not found then
    raise exception 'Your current ledger is unavailable.' using errcode = '42501';
  end if;
end;
$$;

create function public.lock_ledger_bulk_accounts(p_household_id uuid, p_account_ids uuid[])
returns uuid[] language sql set search_path = '' as $$
  select coalesce(array_agg(locked.id), '{}'::uuid[])
  from (
    select account.id from public.accounts account
    where account.household_id = p_household_id and account.id = any(p_account_ids)
      and account.deleted_at is null and account.merged_into_account_id is null
      and (account.visibility = 'family' or account.owner_user_id = (select auth.uid()))
    order by account.id for no key update
  ) locked;
$$;

create function public.apply_reversible_ledger_bulk_action(
  p_action text, p_rows jsonb, p_expected_hidden boolean, p_reference_id uuid default null
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  editor uuid := auth.uid();
  scope record;
  requested integer;
  scoped_accounts uuid[];
  scoped_rows jsonb;
  inverse_action text;
  prior_state jsonb;
  result jsonb;
  undo_rows jsonb;
  undo_accounts uuid[];
  undo_id uuid;
begin
  inverse_action := case p_action
    when 'tag' then 'untag'
    when 'untag' then 'tag'
    when 'review' then 'unreview'
    when 'unreview' then 'review'
    when 'hide' then 'restore'
    when 'restore' then 'hide'
  end;
  if inverse_action is null or p_expected_hidden is null
    or (p_action in ('tag', 'untag')) is distinct from (p_reference_id is not null)
    or jsonb_typeof(p_rows) is distinct from 'array'
  then raise exception 'Select transactions and an action to apply.' using errcode = '22023'; end if;

  requested := jsonb_array_length(p_rows);
  if requested not between 1 and 100 or requested <> (
    select count(distinct input.id) from jsonb_to_recordset(p_rows) input(id uuid, updated_at timestamptz)
    where input.updated_at is not null
  ) then raise exception 'Choose between 1 and 100 distinct transactions.' using errcode = '22023'; end if;

  select * into scope from public.lock_ledger_bulk_scope();
  if p_reference_id is not null then
    perform 1 from public.tags tag where tag.id = p_reference_id and tag.household_id = scope.household_id for key share;
    if not found then raise exception 'This tag is unavailable. Refresh and try again.' using errcode = '22023'; end if;
  end if;

  scoped_accounts := public.lock_ledger_bulk_accounts(scope.household_id, array(
    select distinct entry.account_id from public.transactions entry
    join jsonb_to_recordset(p_rows) input(id uuid) on input.id = entry.id
    where entry.household_id = scope.household_id and entry.deleted_at is null
  ));

  -- Restrict the legacy writer's inputs explicitly here because this wrapper
  -- runs with elevated privileges. Do not forward client-supplied restore data.
  perform 1 from public.transactions entry
  join jsonb_to_recordset(p_rows) input(id uuid) on input.id = entry.id
  where entry.household_id = scope.household_id and entry.account_id = any(scoped_accounts) and entry.deleted_at is null
  order by entry.id for update of entry;

  select jsonb_agg(jsonb_build_object('id', entry.id, 'updated_at', input.updated_at)),
         jsonb_agg(jsonb_build_object('id', entry.id, 'account_id', entry.account_id,
           'reviewer_id', member.user_id, 'reviewer_membership', member.membership_token,
           'tag_was_suppressed', exists (
             select 1 from public.transaction_rule_tag_removals suppression
             where suppression.transaction_id = entry.id and suppression.tag_id = p_reference_id
           )))
    into scoped_rows, prior_state
  from jsonb_to_recordset(p_rows) input(id uuid, updated_at timestamptz)
  join public.transactions entry on entry.id = input.id
  left join public.family_transaction_review_assignments assignment on p_action in ('hide', 'review')
    and assignment.transaction_id = entry.id and assignment.account_id = entry.account_id
    and assignment.household_id = entry.household_id
  left join public.household_members member on member.user_id = assignment.reviewer_user_id
    and member.household_id = entry.household_id
  where entry.household_id = scope.household_id and entry.account_id = any(scoped_accounts) and entry.deleted_at is null;

  if scoped_rows is null then
    return jsonb_build_object('changed', '[]'::jsonb, 'stale', requested, 'unsupported', 0, 'unchanged', 0);
  end if;
  result := public.apply_ledger_bulk_action(p_action, scoped_rows, p_expected_hidden, p_reference_id);
  result := jsonb_set(result, '{stale}', to_jsonb((result->>'stale')::integer + requested - jsonb_array_length(scoped_rows)));

  select jsonb_agg(prior.value || jsonb_build_object(
      'updated_at', changed.value->'updated_at', 'restore_review_overridden', changed.value->'previous_review_overridden')),
    array_agg(distinct (prior.value->>'account_id')::uuid)
  into undo_rows, undo_accounts
  from jsonb_array_elements(prior_state) prior(value)
  join jsonb_array_elements(result->'changed') changed(value) on changed.value->'id' = prior.value->'id';
  if undo_rows is null then return result; end if;

  insert into public.ledger_bulk_undos as receipt
    (editor_id, household_id, membership_token, account_ids, inverse_action, expected_hidden, tag_id, restore_rows)
    values (editor, scope.household_id, scope.membership_token, undo_accounts, inverse_action,
      case p_action when 'hide' then true when 'restore' then false else p_expected_hidden end, p_reference_id, undo_rows)
  on conflict (editor_id) do update set id = gen_random_uuid(), household_id = excluded.household_id,
    membership_token = excluded.membership_token, account_ids = excluded.account_ids, inverse_action = excluded.inverse_action,
    expected_hidden = excluded.expected_hidden, tag_id = excluded.tag_id, restore_rows = excluded.restore_rows, result = null
  returning receipt.id into undo_id;
  return result || jsonb_build_object('undo_id', undo_id);
end;
$$;

create function public.undo_ledger_bulk_change(p_undo_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  scope record;
  receipt public.ledger_bulk_undos%rowtype;
  undo_input jsonb;
  outcome jsonb;
  affected_ids uuid[];
  requested_reviewers integer;
  restored_reviewers integer;
begin
  select * into scope from public.lock_ledger_bulk_scope();
  select undo.* into receipt from public.ledger_bulk_undos undo
  where undo.id = p_undo_id and undo.editor_id = auth.uid() and undo.household_id = scope.household_id
    and undo.membership_token = scope.membership_token
  for update of undo;
  if not found then raise exception 'This change can no longer be undone.' using errcode = '40001'; end if;

  if receipt.tag_id is not null then
    perform 1 from public.tags tag where tag.id = receipt.tag_id and tag.household_id = scope.household_id for key share;
    if not found then raise exception 'This tag is unavailable. Refresh and try again.' using errcode = '22023'; end if;
  end if;
  if not receipt.account_ids <@ public.lock_ledger_bulk_accounts(scope.household_id, receipt.account_ids) then
    raise exception 'An account is no longer available. This change cannot be undone.' using errcode = '40001';
  end if;
  if receipt.result is not null then return receipt.result; end if;

  perform 1 from public.transactions entry
  join jsonb_to_recordset(receipt.restore_rows) saved(id uuid, account_id uuid)
    on entry.id = saved.id and entry.account_id = saved.account_id
  where entry.household_id = scope.household_id and entry.deleted_at is null
  order by entry.id for update of entry;

  select coalesce(jsonb_agg(to_jsonb(saved)), '[]'::jsonb) into undo_input
  from jsonb_to_recordset(receipt.restore_rows) saved(id uuid, account_id uuid, updated_at timestamptz, restore_review_overridden boolean)
  join public.transactions entry on entry.id = saved.id and entry.account_id = saved.account_id
  where entry.household_id = scope.household_id and entry.deleted_at is null;
  if jsonb_array_length(undo_input) = 0 then
    raise exception 'The transactions are no longer available. This change cannot be undone.' using errcode = '40001';
  end if;

  outcome := public.apply_ledger_bulk_action(receipt.inverse_action, undo_input, receipt.expected_hidden, receipt.tag_id);
  outcome := jsonb_set(outcome, '{stale}', to_jsonb((outcome->>'stale')::integer
    + jsonb_array_length(receipt.restore_rows) - jsonb_array_length(undo_input)));
  affected_ids := array(select changed.id from jsonb_to_recordset(outcome->'changed') changed(id uuid));

  -- The normal inverse changes the assignment and runs its suppression
  -- trigger. Restore only the affected rows' suppression for this one tag.
  if receipt.tag_id is not null then
    delete from public.transaction_rule_tag_removals suppression
    using jsonb_to_recordset(receipt.restore_rows) saved(id uuid, tag_was_suppressed boolean)
    where suppression.transaction_id = saved.id and saved.id = any(affected_ids)
      and suppression.tag_id = receipt.tag_id and not saved.tag_was_suppressed;
    insert into public.transaction_rule_tag_removals (transaction_id, tag_id)
    select saved.id, receipt.tag_id from jsonb_to_recordset(receipt.restore_rows) saved(id uuid, tag_was_suppressed boolean)
    where saved.id = any(affected_ids) and saved.tag_was_suppressed
    on conflict do nothing;
  end if;

  select count(*) into requested_reviewers from jsonb_to_recordset(receipt.restore_rows) saved(id uuid, reviewer_id uuid)
  where saved.id = any(affected_ids) and saved.reviewer_id is not null;
  if requested_reviewers > 0 then
    insert into public.family_transaction_review_assignments (transaction_id, account_id, household_id, reviewer_user_id)
    select entry.id, entry.account_id, entry.household_id, member.user_id
    from jsonb_to_recordset(receipt.restore_rows) saved(id uuid, reviewer_id uuid, reviewer_membership uuid)
    join public.transactions entry on entry.id = saved.id
    join public.accounts account on account.id = entry.account_id and account.household_id = entry.household_id
    join public.household_members member on member.user_id = saved.reviewer_id
      and member.household_id = entry.household_id and member.membership_token = saved.reviewer_membership
    join public.profiles profile on profile.id = member.user_id and profile.household_id = member.household_id
    where saved.id = any(affected_ids) and entry.household_id = scope.household_id
      and (select public.can_use_family_review(scope.household_id))
      and entry.needs_review and not entry.is_hidden and entry.deleted_at is null
      and entry.parent_id is null and entry.transfer_pair_id is null
      and account.visibility = 'family' and account.deleted_at is null and account.merged_into_account_id is null
      and member.role in ('owner', 'member')
      and not exists (select 1 from public.account_deletion_requests request where request.user_id = member.user_id)
    on conflict (transaction_id) do nothing;
    get diagnostics restored_reviewers = row_count;
    outcome := outcome || jsonb_build_object('unavailable_reviewers', requested_reviewers - restored_reviewers);
  end if;

  update public.ledger_bulk_undos undo set result = outcome, restore_rows = '[]'::jsonb
  where undo.id = receipt.id;
  return outcome;
end;
$$;

revoke all on function public.lock_ledger_bulk_scope(), public.lock_ledger_bulk_accounts(uuid, uuid[]),
  public.apply_reversible_ledger_bulk_action(text, jsonb, boolean, uuid), public.undo_ledger_bulk_change(uuid)
  from public, anon, authenticated;
grant execute on function public.apply_reversible_ledger_bulk_action(text, jsonb, boolean, uuid),
  public.undo_ledger_bulk_change(uuid) to authenticated;
