-- Keep the legacy suggestion read intact. This internal read also captures
-- the evidence and classification that the reviewed editor must verify.
create function public.private_purchase_category_suggestion(p_transaction_id uuid, p_expected_updated_at timestamptz)
returns table (
  category_id uuid, correction_count integer, review_stamp text, source text,
  category_name text, category_updated_at timestamptz, evidence_ids uuid[]
)
language sql stable set search_path = '' as $$
  with candidate as (
    select entry.*, account.updated_at as account_revision, account.owner_user_id,
      viewer.membership_token, viewer.role as viewer_role,
      public.normalize_transaction_match(entry.original_description) as bank_match
    from public.transactions entry
    join public.accounts account on account.id = entry.account_id and account.household_id = entry.household_id
    join public.profiles profile on profile.id = (select auth.uid()) and profile.household_id = entry.household_id
    join public.household_members viewer on viewer.user_id = profile.id and viewer.household_id = profile.household_id
    where entry.id = p_transaction_id and entry.updated_at = p_expected_updated_at
      and (select public.financial_mfa_authorized())
      and account.owner_user_id = viewer.user_id and account.visibility = 'private'
      and not account.is_hidden and account.deleted_at is null and account.merged_into_account_id is null
      and account.id in (select public.current_visible_account_ids())
      and not exists (select 1 from public.account_deletion_requests request where request.user_id = account.owner_user_id)
      and not entry.category_overridden and (entry.needs_review or entry.category_id is null)
      and entry.date between current_date - 120 and current_date
      and public.is_category_suggestion_purchase(entry)
      and not exists (
        select 1 from public.transaction_rules rule where rule.account_id = account.id
          and rule.household_id = account.household_id and rule.category_id is not null
          and public.transaction_rule_matches(rule, entry.original_description, entry.amount_cents, entry.currency)
      )
  ), consensus as (
    select (array_agg(distinct entry.category_id))[1] as category_id, count(*)::integer as correction_count,
      array_agg(entry.id order by entry.id) as evidence_ids,
      jsonb_agg(jsonb_build_array(entry.id, extract(epoch from recorded.revision)) order by entry.id) as evidence
    from candidate target
    join public.transaction_category_corrections recorded
      on recorded.user_id = target.owner_user_id and recorded.account_id = target.account_id
      and recorded.revision >= statement_timestamp() - interval '120 days'
    join public.transactions entry on entry.id = recorded.transaction_id and entry.updated_at = recorded.revision
      and entry.household_id = target.household_id and entry.account_id = target.account_id
      and entry.merchant_id = target.merchant_id and entry.currency = target.currency and entry.id <> target.id
    where entry.category_overridden and entry.date between current_date - 120 and current_date
      and public.normalize_transaction_match(entry.original_description) = target.bank_match
      and public.is_category_suggestion_purchase(entry)
    having count(distinct entry.date) >= 3 and count(entry.category_id) = count(*) and count(distinct entry.category_id) = 1
      and bool_or(entry.date >= current_date - 45 and recorded.revision >= statement_timestamp() - interval '45 days')
  )
  select category.id, consensus.correction_count, encode(sha256(convert_to(jsonb_build_array(
    'plaid', target.id, extract(epoch from target.updated_at), target.account_id, extract(epoch from target.account_revision),
    target.household_id, target.owner_user_id, target.membership_token, target.viewer_role,
    target.merchant_id, target.bank_match, target.currency, consensus.evidence,
    public.ledger_category_choice(category, bucket), extract(epoch from category.updated_at)
  )::text, 'UTF8')), 'hex'), 'plaid'::text, category.name, category.updated_at, consensus.evidence_ids
  from consensus
  join public.categories category on category.id = consensus.category_id
  join public.category_groups bucket on bucket.id = category.group_id and bucket.household_id = category.household_id
  join candidate target on target.household_id = category.household_id
  where bucket.type = 'expense' and category.id is distinct from target.category_id;
$$;

revoke all on function public.private_purchase_category_suggestion(uuid, timestamptz)
  from public, anon, authenticated, service_role;

create function public.read_reviewed_category_suggestion(p_transaction_id uuid, p_expected_updated_at timestamptz)
returns table (
  category_id uuid, correction_count integer, review_stamp text, source text,
  category_name text, category_updated_at timestamptz
)
language sql stable security definer set search_path = '' as $$
  select suggestion.category_id, suggestion.correction_count, suggestion.review_stamp,
    suggestion.source, suggestion.category_name, suggestion.category_updated_at
  from public.private_purchase_category_suggestion(p_transaction_id, p_expected_updated_at) suggestion;
$$;

revoke all on function public.read_reviewed_category_suggestion(uuid, timestamptz)
  from public, anon, authenticated, service_role;
grant execute on function public.read_reviewed_category_suggestion(uuid, timestamptz) to authenticated;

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

    perform 1 from public.categories category
    join public.category_groups bucket on bucket.id = category.group_id and bucket.household_id = category.household_id
    where category.id = reviewed_suggestion.category_id and category.household_id = reader.household_id
    for share of category, bucket;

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
  update mintea_deploy.backend set contract = '20261226193000', revision = null
    where singleton and contract = '20261226182000';
  if not found then
    raise exception 'Could not verify the previous Mintea backend contract';
  end if;
end
$release$;

notify pgrst, 'reload schema';
