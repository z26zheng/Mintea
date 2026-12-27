-- Issue an opaque audience stamp without exposing private counterpart accounts
-- or any identifiers from the membership snapshot used to compute it.
create function public.transaction_edit_audience_stamp(p_transaction_id uuid)
returns text language sql stable security definer set search_path = '' as $$
  select encode(sha256(convert_to(jsonb_build_array(
    viewer.user_id, viewer.household_id, viewer.membership_token, viewer.role,
    entry.id, account.id, account.owner_user_id, account.visibility,
    other.id, other_account.id, other_account.owner_user_id, other_account.visibility,
    case when account.visibility = 'family' or other_account.visibility = 'family' then (
      select jsonb_agg(jsonb_build_array(member.user_id, member.membership_token, member.role) order by member.user_id)
      from public.household_members member where member.household_id = viewer.household_id
    ) end
  )::text, 'UTF8')), 'hex')
  from public.transactions entry
  join public.accounts account on account.id = entry.account_id and account.household_id = entry.household_id
  join public.profiles profile on profile.id = (select auth.uid()) and profile.household_id = entry.household_id
  join public.household_members viewer on viewer.user_id = profile.id and viewer.household_id = profile.household_id
  left join public.transactions other on other.id = entry.transfer_pair_id and other.household_id = entry.household_id
    and other.deleted_at is null and other.account_id in (select public.current_visible_account_ids())
  left join public.accounts other_account on other_account.id = other.account_id and other_account.household_id = other.household_id
  where entry.id = p_transaction_id and entry.deleted_at is null
    and account.id in (select public.current_visible_account_ids())
    and (select public.financial_mfa_authorized());
$$;

-- Keep the legacy read response intact. The reviewed read continues to use
-- the original invoker-security query, including its transaction RLS checks.
create function public.read_reviewed_transaction_edit_snapshot(p_transaction_id uuid)
returns table (transaction jsonb, context jsonb)
language sql stable security invoker set search_path = '' as $$
  select snapshot.transaction, snapshot.context || jsonb_build_object('audience_stamp', audience.stamp)
  from public.read_transaction_edit_snapshot(p_transaction_id) snapshot
  cross join (select public.transaction_edit_audience_stamp(p_transaction_id) as stamp) audience
  where audience.stamp is not null;
$$;

-- Keep the legacy writer available during rollout. New editors must present
-- their reviewed audience and the dependencies of the reviewed snapshot.
create function public.save_reviewed_transaction_edit(
  p_transaction_id uuid,
  p_expected_updated_at timestamptz,
  p_expected_audience_stamp text,
  p_expected_tag_ids uuid[],
  p_patch jsonb,
  p_expected_counterpart_updated_at timestamptz default null,
  p_allow_unlink boolean default false,
  p_is_undo boolean default false
)
returns table (transaction jsonb, context jsonb)
language plpgsql security definer set search_path = '' as $$
declare
  reader record;
  candidate record;
  reviewed record;
  edit record;
  saved record;
  saved_audience text;
  stale constant text := 'The transaction, its related records, or who can see it changed. Review the latest details.';
begin
  if p_transaction_id is null or p_expected_updated_at is null
    or p_expected_audience_stamp is null or p_expected_audience_stamp !~ '^[0-9a-f]{64}$'
    or p_expected_tag_ids is null or jsonb_typeof(p_patch) is distinct from 'object' or p_patch = '{}'::jsonb
    or p_is_undo is null or p_allow_unlink is null then
    raise exception 'Review the transaction before saving.' using errcode = '22023';
  end if;
  -- An inverse patch cannot recover tag automation suppressions, Family
  -- review assignments, a prior pairing, or catalog entries created by a save.
  if p_is_undo and (p_allow_unlink or p_patch ?| array[
    'tag_ids', 'new_tag_names', 'is_hidden', 'needs_review', 'review_overridden', 'merchant_name', 'rule'
  ]) then
    raise exception 'This transaction change cannot be undone in the editor.' using errcode = '22023';
  end if;

  -- Family audience changes lock the household. Acquire the account locks
  -- before transaction locks, in the same order as the existing editor.
  select * into reader from public.lock_ledger_bulk_scope();
  select entry.account_id, entry.transfer_pair_id, other.account_id as counterpart_account_id
    into candidate
    from public.transactions entry
    left join public.transactions other on other.id = entry.transfer_pair_id and other.household_id = entry.household_id
    where entry.id = p_transaction_id and entry.household_id = reader.household_id and entry.deleted_at is null
      and entry.account_id in (select public.current_visible_account_ids());
  if not found then raise exception '%', stale using errcode = '40001'; end if;

  perform 1 from public.accounts account
    where account.id in (candidate.account_id, candidate.counterpart_account_id) and account.household_id = reader.household_id
    order by account.id for update;
  perform 1 from public.transactions entry
    where entry.id in (p_transaction_id, candidate.transfer_pair_id) and entry.household_id = reader.household_id
    order by entry.id for update;

  select entry.updated_at, entry.account_id, entry.transfer_pair_id, other.account_id as counterpart_account_id
    into reviewed
    from public.transactions entry
    left join public.transactions other on other.id = entry.transfer_pair_id and other.household_id = entry.household_id
    where entry.id = p_transaction_id and entry.household_id = reader.household_id and entry.deleted_at is null
      and entry.account_id in (select public.current_visible_account_ids());
  if not found or reviewed.updated_at is distinct from p_expected_updated_at
    or reviewed.account_id is distinct from candidate.account_id
    or reviewed.transfer_pair_id is distinct from candidate.transfer_pair_id
    or reviewed.counterpart_account_id is distinct from candidate.counterpart_account_id
    or public.transaction_edit_audience_stamp(p_transaction_id) is distinct from p_expected_audience_stamp then
    raise exception '%', stale using errcode = '40001';
  end if;
  select * into edit from public.transaction_editor_context(p_transaction_id);
  if not found or edit.tag_ids is distinct from array(
    select distinct tag from unnest(p_expected_tag_ids) tag order by tag
  ) or edit.counterpart_updated_at is distinct from p_expected_counterpart_updated_at then
    raise exception '%', stale using errcode = '40001';
  end if;

  -- A household merchant from another account can create a local catalog
  -- entry. Undo can only restore an existing merchant on this same account.
  if p_is_undo and p_patch->>'merchant_id' is not null then
    perform 1 from public.merchants merchant
      where merchant.id::text = p_patch->>'merchant_id' and merchant.account_id = reviewed.account_id
        and merchant.household_id = reader.household_id
      for share;
    if not found then raise exception '%', stale using errcode = '40001'; end if;
  end if;

  select * into strict saved from public.save_transaction_edit(p_transaction_id, p_expected_updated_at, p_patch,
    p_expected_tag_ids, p_expected_counterpart_updated_at, p_allow_unlink);
  saved_audience := public.transaction_edit_audience_stamp(p_transaction_id);
  if saved_audience is null then raise exception '%', stale using errcode = '40001'; end if;
  return query select saved.transaction, saved.context || jsonb_build_object('audience_stamp', saved_audience);
end;
$$;

revoke all on function public.transaction_edit_audience_stamp(uuid), public.read_reviewed_transaction_edit_snapshot(uuid),
  public.save_reviewed_transaction_edit(uuid, timestamptz, text, uuid[], jsonb, timestamptz, boolean, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.transaction_edit_audience_stamp(uuid), public.read_reviewed_transaction_edit_snapshot(uuid),
  public.save_reviewed_transaction_edit(uuid, timestamptz, text, uuid[], jsonb, timestamptz, boolean, boolean)
  to authenticated;

do $release$
begin
  update mintea_deploy.backend set contract = '20261224050000', revision = null
    where singleton and contract = '20261224040000';
  if not found then
    raise exception 'Could not verify the previous Mintea backend contract';
  end if;
end
$release$;

notify pgrst, 'reload schema';
