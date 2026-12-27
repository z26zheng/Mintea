-- Retiring an account also closes its normal bank review and posting paths.
-- Check the source after the normal review has verified ownership and scope.
alter function public.review_duplicate_account_merge(uuid, uuid) rename to review_duplicate_account_merge_base;
revoke all on function public.review_duplicate_account_merge_base(uuid, uuid) from public, anon, authenticated;

create function public.review_duplicate_account_merge(p_source_account_id uuid, p_destination_account_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  review jsonb;
begin
  review := public.review_duplicate_account_merge_base(p_source_account_id, p_destination_account_id);

  if exists (
    select 1 from public.plaid_activity_reviews bank_review
    where bank_review.account_id = p_source_account_id and bank_review.obsolete_at is null
      and (bank_review.applied_at is null or (
        bank_review.kind = 'split_currency' and bank_review.restored_at is null
        and exists (
          select 1 from public.transactions allocation
          where allocation.plaid_activity_review_id = bank_review.id
            and allocation.account_id = bank_review.account_id and allocation.household_id = bank_review.household_id
            and allocation.deleted_at is not null
        )
      ))
  ) then
    raise exception 'Keep the account with a bank correction or archived allocations, or finish its bank activity review before merging.'
      using errcode = '22023';
  end if;

  if exists (
    select 1 from public.transactions pending
    where pending.account_id = p_source_account_id and pending.parent_id is null
      and pending.is_pending and pending.plaid_transaction_id is not null
      and pending.deleted_at = pending.plaid_pending_removed_at
      and pending.plaid_pending_removed_at + interval '168 hours' > statement_timestamp()
  ) then
    raise exception 'The old account is still waiting for a bank posting. Preview the merge again after it posts or the seven-day wait ends.'
      using errcode = '22023';
  end if;

  return review;
end;
$$;

revoke all on function public.review_duplicate_account_merge(uuid, uuid) from public, anon;
grant execute on function public.review_duplicate_account_merge(uuid, uuid) to authenticated;
