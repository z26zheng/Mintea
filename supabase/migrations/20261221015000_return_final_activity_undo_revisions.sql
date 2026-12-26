-- Return the final transaction version after restoring Family assignments.
create or replace function public.undo_ledger_bulk_change(p_undo_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  scope record;
  receipt public.ledger_bulk_undos%rowtype;
  undo_input jsonb;
  outcome jsonb;
  affected_ids uuid[];
  requested_reviewers integer;
  restored_reviewers integer;
  final_revisions jsonb;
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
    if restored_reviewers > 0 then
      -- The assignment trigger advances the transaction's version again.
      select jsonb_agg(changed.value || jsonb_build_object('updated_at', entry.updated_at) order by entry.id)
      into final_revisions from jsonb_array_elements(outcome->'changed') changed(value)
      join public.transactions entry on entry.id = (changed.value->>'id')::uuid;
      outcome := jsonb_set(outcome, '{changed}', final_revisions);
    end if;
  end if;

  update public.ledger_bulk_undos undo set result = outcome, restore_rows = '[]'::jsonb
  where undo.id = receipt.id;
  return outcome;
end;
$$;

-- No API role should read or write the private receipt directly. Only
-- authenticated callers can apply or undo through the checked functions.
revoke all on public.ledger_bulk_undos from public, anon, authenticated, service_role;
revoke all on function public.lock_ledger_bulk_scope(), public.lock_ledger_bulk_accounts(uuid, uuid[]),
  public.apply_reversible_ledger_bulk_action(text, jsonb, boolean, uuid), public.undo_ledger_bulk_change(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.apply_reversible_ledger_bulk_action(text, jsonb, boolean, uuid),
  public.undo_ledger_bulk_change(uuid) to authenticated;
