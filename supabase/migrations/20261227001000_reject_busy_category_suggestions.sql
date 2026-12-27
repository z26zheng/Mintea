create or replace function public.save_reviewed_transaction_edit(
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
  reviewed_suggestion record;
  suggestion_stale constant text := 'The category suggestion changed. Reload the transaction to review it again.';
  stale constant text := 'The transaction, its related records, or who can see it changed. Review the latest details.';
begin
  if p_transaction_id is null or p_expected_updated_at is null
    or p_expected_audience_stamp is null or p_expected_audience_stamp !~ '^[0-9a-f]{64}$'
    or p_expected_tag_ids is null or jsonb_typeof(p_patch) is distinct from 'object' or p_patch = '{}'::jsonb
    or p_is_undo is null or p_allow_unlink is null then
    raise exception 'Review the transaction before saving.' using errcode = '22023';
  end if;
  if p_patch ? 'category_suggestion_stamp' and (
    p_is_undo
    or jsonb_typeof(p_patch->'category_suggestion_stamp') is distinct from 'string'
    or p_patch->>'category_suggestion_stamp' !~ '^[0-9a-f]{64}$'
    or jsonb_typeof(p_patch->'category_suggestion_count') is distinct from 'number'
    or jsonb_typeof(p_patch->'category_id') is distinct from 'string'
  ) then
    raise exception 'Review the category suggestion before saving.' using errcode = '22023';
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

  if p_patch ? 'category_suggestion_stamp' then
    -- The account lock serializes editor corrections and rule writes. Lock
    -- the current evidence and category as well so direct ledger edits and
    -- category changes cannot invalidate the review between Check and Save.
    select * into reviewed_suggestion
    from public.private_purchase_category_suggestion(p_transaction_id, p_expected_updated_at) suggestion
    where suggestion.review_stamp = p_patch->>'category_suggestion_stamp'
      and suggestion.category_id::text = p_patch->>'category_id'
      and to_jsonb(suggestion.correction_count) = p_patch->'category_suggestion_count';
    if not found then raise exception '%', suggestion_stale using errcode = '40001'; end if;

    -- Group removal locks its source group before it moves categories. Do
    -- not wait on either row while holding the editor's transaction locks.
    begin
      perform 1 from public.categories category
      join public.category_groups bucket on bucket.id = category.group_id and bucket.household_id = category.household_id
      where category.id = reviewed_suggestion.category_id and category.household_id = reader.household_id
      for share of category, bucket nowait;
      if not found then raise exception '%', suggestion_stale using errcode = '40001'; end if;
    exception when lock_not_available then
      raise exception '%', suggestion_stale using errcode = '40001';
    end;

    perform 1 from public.transactions evidence
    join public.transaction_category_corrections recorded on recorded.transaction_id = evidence.id
    where evidence.id = any(reviewed_suggestion.evidence_ids) and evidence.account_id = reviewed.account_id
      and recorded.user_id = auth.uid()
    order by evidence.id for share of evidence, recorded;

    if not exists (
      select 1 from public.private_purchase_category_suggestion(p_transaction_id, p_expected_updated_at) suggestion
      where suggestion.review_stamp = reviewed_suggestion.review_stamp
    ) then
      raise exception '%', suggestion_stale using errcode = '40001';
    end if;

    -- Keep the legacy marker for the final eligibility check and to prevent
    -- an accepted suggestion from becoming a new manual correction.
    p_patch := p_patch - 'category_suggestion_stamp';
  elsif p_is_undo and p_patch ? 'category_id' and not p_patch ?| array['category_overridden', 'category_suggestion_count'] then
    -- The underlying editor defaults a patched category to an override.
    -- Make that existing value explicit to suppress learning from Undo.
    p_patch := p_patch || jsonb_build_object('category_overridden', true);
  end if;

  select * into strict saved from public.save_transaction_edit(p_transaction_id, p_expected_updated_at, p_patch,
    p_expected_tag_ids, p_expected_counterpart_updated_at, p_allow_unlink);
  saved_audience := public.transaction_edit_audience_stamp(p_transaction_id);
  if saved_audience is null then raise exception '%', stale using errcode = '40001'; end if;
  return query select saved.transaction, saved.context || jsonb_build_object('audience_stamp', saved_audience);
end;
$$;

do $release$
begin
  update mintea_deploy.backend set contract = '20261227001000', revision = null
    where singleton and contract = '20261226233000';
  if not found then
    raise exception 'Could not verify the previous Mintea backend contract';
  end if;
end
$release$;

notify pgrst, 'reload schema';
