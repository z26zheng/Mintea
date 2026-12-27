-- Only the kept row's missing denomination can be filled, and only when its
-- amount and date agree with a verified observation on the duplicate account.
create function public.verified_merge_balance_overlaps(p_source_account_id uuid, p_destination_account_id uuid)
returns table (
  source_snapshot_id uuid, kept_snapshot_id uuid, snapshot_date date,
  balance_cents bigint, currency text, eligible boolean
)
language sql stable set search_path = '' as $$
  select original.id, kept.id, original.date, original.balance_cents, original.balance_currency::text,
    original.balance_currency = source.currency and original.balance_cents = kept.balance_cents
      and kept.balance_currency is null
      and (original.investment_currency is null or original.investment_currency = original.balance_currency)
      and (kept.investment_currency is null or kept.investment_currency = original.balance_currency)
  from public.accounts source
  join public.accounts destination on destination.id = p_destination_account_id
    and destination.household_id = source.household_id and destination.owner_user_id = source.owner_user_id
    and destination.currency = source.currency and destination.deleted_at is null and destination.merged_into_account_id is null
  join public.profiles profile on profile.id = source.owner_user_id and profile.household_id = source.household_id
  join public.household_members member on member.user_id = profile.id and member.household_id = profile.household_id
  join public.account_balances original on original.account_id = source.id and original.household_id = source.household_id
  join public.account_balances kept on kept.account_id = destination.id and kept.household_id = destination.household_id
    and kept.date = original.date
  where source.id = p_source_account_id and source.owner_user_id = (select auth.uid())
    and ((source.deleted_at is null and source.merged_into_account_id is null)
      or (source.deleted_at is not null and source.merged_into_account_id = destination.id
        and source.merged_by_user_id = source.owner_user_id))
    and original.balance_currency is not null
    and (original.balance_cents, original.balance_currency) is distinct from (kept.balance_cents, kept.balance_currency);
$$;
revoke all on function public.verified_merge_balance_overlaps(uuid, uuid) from public, anon, authenticated, service_role;

alter function public.review_duplicate_account_merge(uuid, uuid) rename to review_duplicate_account_merge_bank_history;
revoke all on function public.review_duplicate_account_merge_bank_history(uuid, uuid) from public, anon, authenticated, service_role;

create function public.review_duplicate_account_merge(p_source_account_id uuid, p_destination_account_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  review jsonb;
  counts jsonb;
begin
  review := public.review_duplicate_account_merge_bank_history(p_source_account_id, p_destination_account_id);
  select jsonb_build_object(
    'verified_balance_matches', count(*) filter (where overlap.eligible)::integer,
    'verified_balance_conflicts', count(*) filter (where not overlap.eligible)::integer,
    'verified_balance_match_dates', coalesce(
      (array_agg(overlap.snapshot_date order by overlap.snapshot_date desc) filter (where overlap.eligible))[1:3], '{}'::date[]),
    'verified_balance_conflict_dates', coalesce(
      (array_agg(overlap.snapshot_date order by overlap.snapshot_date desc) filter (where not overlap.eligible))[1:3], '{}'::date[]))
  into counts from public.verified_merge_balance_overlaps(p_source_account_id, p_destination_account_id) overlap;
  return review || counts;
end;
$$;
revoke all on function public.review_duplicate_account_merge(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.review_duplicate_account_merge(uuid, uuid) to authenticated;

-- Selecting this entry point is the owner's consent. The regular reviewed
-- merge never writes a denomination onto an existing overlap.
create function public.merge_duplicate_accounts_with_balances(
  p_source_account_id uuid, p_destination_account_id uuid, p_review jsonb,
  p_disconnect_item_id uuid default null
)
returns table (
  source_transaction_count bigint, overlapping_transaction_count bigint, transaction_count_to_move bigint,
  source_balance_count bigint, balance_dates_to_copy bigint, source_item_will_be_empty boolean
)
language plpgsql security definer set search_path = '' as $$
declare
  active_household uuid;
  source_visibility text;
  destination_visibility text;
  expected_count bigint;
  reviewed_balances jsonb;
  written_count bigint;
  result record;
begin
  if not coalesce(public.financial_mfa_authorized(), false) then
    raise exception 'Verify your authenticator to access Mintea.' using errcode = '42501';
  end if;
  select profile.household_id into active_household
  from public.profiles profile
  join public.household_members member on member.user_id = profile.id and member.household_id = profile.household_id
  where profile.id = (select auth.uid())
  for share of profile for key share of member;
  if not found then
    raise exception 'Your current household is unavailable.' using errcode = '42501';
  end if;
  select source.visibility, destination.visibility into source_visibility, destination_visibility
  from public.accounts source join public.accounts destination on destination.id = p_destination_account_id
    and destination.household_id = source.household_id and destination.owner_user_id = source.owner_user_id
  where source.id = p_source_account_id and source.id <> destination.id
    and source.household_id = active_household and source.owner_user_id = (select auth.uid())
    and source.deleted_at is null and source.merged_into_account_id is null
    and destination.deleted_at is null and destination.merged_into_account_id is null;
  if not found then
    raise exception 'Both active accounts must belong to you in your current household.' using errcode = '42501';
  end if;
  if source_visibility is distinct from destination_visibility then
    raise exception 'Choose accounts with the same sharing setting.' using errcode = '22023';
  end if;
  if jsonb_typeof(p_review->'verified_balance_matches') is distinct from 'number'
    or (p_review->>'verified_balance_matches') !~ '^[1-9][0-9]{0,9}$' then
    raise exception 'Review the verified matching balances before choosing to retain their currency.' using errcode = '22023';
  end if;
  expected_count := (p_review->>'verified_balance_matches')::bigint;

  select coalesce(jsonb_agg(to_jsonb(overlap) order by overlap.kept_snapshot_id), '[]'::jsonb)
  into reviewed_balances from public.verified_merge_balance_overlaps(p_source_account_id, p_destination_account_id) overlap
  where overlap.eligible;
  if jsonb_array_length(reviewed_balances) <> expected_count then
    raise exception 'The matching balances changed. Preview the merge again.' using errcode = '40001';
  end if;

  -- The existing merge verifies the full review (including both sets of raw
  -- balance rows) under its existing account and Plaid Item locks. Those
  -- locks remain held when the retained snapshots are updated below.
  select * into strict result from public.merge_duplicate_accounts(
    p_source_account_id, p_destination_account_id, p_review, p_disconnect_item_id);

  with written as (
    update public.account_balances kept set balance_currency = reviewed.currency
    from jsonb_to_recordset(reviewed_balances) as reviewed(source_snapshot_id uuid, kept_snapshot_id uuid,
      snapshot_date date, balance_cents bigint, currency text)
    join public.verified_merge_balance_overlaps(p_source_account_id, p_destination_account_id) current_overlap
      using (source_snapshot_id, kept_snapshot_id, snapshot_date, balance_cents, currency)
    where current_overlap.eligible and kept.id = reviewed.kept_snapshot_id
      and kept.account_id = p_destination_account_id and kept.household_id = active_household
      and kept.date = reviewed.snapshot_date and kept.balance_cents = reviewed.balance_cents
      and kept.balance_currency is null and (kept.investment_currency is null or kept.investment_currency = reviewed.currency)
    returning kept.balance_currency::text as stamped_currency, reviewed.currency
  )
  select count(*) filter (where stamped_currency = currency) into written_count from written;
  if written_count <> expected_count then
    raise exception 'The matching balances changed. Preview the merge again.' using errcode = '40001';
  end if;

  return query select result.source_transaction_count, result.overlapping_transaction_count, result.transaction_count_to_move,
    result.source_balance_count, result.balance_dates_to_copy, result.source_item_will_be_empty;
end;
$$;
revoke all on function public.merge_duplicate_accounts_with_balances(uuid, uuid, jsonb, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.merge_duplicate_accounts_with_balances(uuid, uuid, jsonb, uuid) to authenticated;

do $release$
begin
  update mintea_deploy.backend set contract = '20261221055000', revision = null where singleton and contract = '20261221054000';
  if not found then
    raise exception 'Could not verify the previous Mintea backend contract';
  end if;
end
$release$;

notify pgrst, 'reload schema';
