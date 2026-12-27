-- Inventory only. A departure would need to recheck these dependencies and
-- serialize all old-household writes before changing a membership.
create function public.read_family_separation_review(p_household_id uuid)
returns table (
  active_accounts bigint,
  hidden_accounts bigint,
  removed_accounts bigint,
  merged_accounts bigint,
  family_accounts bigint,
  bank_connections bigint,
  unfinished_bank_work bigint,
  private_goals bigint,
  saved_reports bigint,
  saved_searches bigint,
  bill_schedules bigint,
  tag_plans bigint,
  receipt_records bigint,
  unfinished_receipts bigint,
  transfer_evidence bigint,
  manual_activity_records bigint,
  owned_transfer_entries bigint,
  family_goals bigint,
  published_reports bigint,
  reports_shared_with_me bigint,
  attributed_entries bigint,
  assigned_reviews bigint,
  pending_ledger_work bigint,
  alerts_in_delivery bigint
)
language plpgsql stable security definer set search_path = '' as $$
declare
  reader uuid := auth.uid();
  membership uuid;
  search_count bigint;
begin
  if reader is null or not coalesce(public.financial_mfa_authorized(), false) then
    raise exception 'Verify your sign-in to review Family separation.' using errcode = '42501';
  end if;

  select member.membership_token into membership
  from public.profiles profile
  join public.household_members member on member.user_id = profile.id and member.household_id = profile.household_id
  where profile.id = reader and profile.household_id = p_household_id and member.role in ('owner', 'member')
    and not exists (select 1 from public.account_deletion_requests request where request.user_id = reader
      or (request.household_id = p_household_id and request.outcome = 'household-deleted' and request.database_completed_at is null));
  if not found then
    raise exception 'Could not verify your current Family access.' using errcode = '42501';
  end if;

  -- A deployment may not yet have the optional synced search catalog. Null
  -- means the catalog is unavailable here; it does not attest to zero searches.
  if to_regclass('public.activity_saved_searches') is not null then
    execute 'select count(*) from public.activity_saved_searches where owner_user_id = $1 and household_id = $2'
      into search_count using reader, p_household_id;
  end if;

  return query
  with owned_account_counts as (
    select
      count(*) filter (where account.deleted_at is null and account.merged_into_account_id is null and not account.is_hidden) as active,
      count(*) filter (where account.deleted_at is null and account.merged_into_account_id is null and account.is_hidden) as hidden,
      count(*) filter (where account.deleted_at is not null and account.merged_into_account_id is null) as removed,
      count(*) filter (where account.merged_into_account_id is not null) as merged,
      count(*) filter (where account.deleted_at is null and account.merged_into_account_id is null and account.visibility = 'family') as shared
    from public.accounts account
    where account.owner_user_id = reader and account.household_id = p_household_id
  )
  select
    owned.active, owned.hidden, owned.removed, owned.merged, owned.shared,
    (select count(*) from public.plaid_items item where item.owner_user_id = reader and item.household_id = p_household_id),
    (select count(*) from public.plaid_exchange_requests request where request.owner_user_id = reader and request.household_id = p_household_id
      and request.local_item_id is null and request.closed_at is null
      and (request.provider_access_token is not null or request.lease_expires_at > statement_timestamp()))
      + (select count(*) from public.plaid_disconnect_receipts receipt where receipt.owner_user_id = reader
        and receipt.household_id = p_household_id and receipt.completed_at is null)
      + (select count(*) from public.plaid_activity_reviews review where review.owner_user_id = reader
        and review.household_id = p_household_id and review.applied_at is null and review.obsolete_at is null),
    (select count(*) from public.savings_goals goal where goal.owner_user_id = reader and goal.household_id = p_household_id),
    (select count(*) from public.saved_reports report where report.owner_user_id = reader and report.household_id = p_household_id),
    search_count,
    (select count(*) from public.recurring_bill_plans plan where plan.user_id = reader and plan.household_id = p_household_id),
    (select count(*) from public.budget_tag_plans plan where plan.owner_user_id = reader and plan.household_id = p_household_id),
    (select count(*) from public.transaction_receipts receipt where receipt.owner_user_id = reader and receipt.household_id = p_household_id),
    (select count(*) from public.transaction_receipts receipt where receipt.owner_user_id = reader
      and receipt.household_id = p_household_id and receipt.state <> 'available'),
    (select count(*) from public.savings_goal_transfer_receipts evidence join public.savings_goals goal on goal.id = evidence.goal_id
      where evidence.owner_user_id = reader and goal.owner_user_id = reader and goal.household_id = p_household_id),
    (select count(*) from public.manual_transaction_requests request where request.user_id = reader and request.household_id = p_household_id),
    (select count(*) from public.transactions entry join public.accounts account on account.id = entry.account_id
      and account.household_id = entry.household_id where account.owner_user_id = reader
        and entry.household_id = p_household_id and entry.transfer_pair_id is not null),
    (select count(*) from public.family_savings_goal_members participant join public.family_savings_goals goal on goal.id = participant.goal_id
      where participant.user_id = reader and participant.membership_token = membership and participant.left_at is null
        and goal.household_id = p_household_id and goal.closed_at is null),
    (select count(*) from public.family_report_views report where report.publisher_id = reader and report.household_id = p_household_id),
    (select count(*) from public.family_report_readers grant_row
      join public.family_report_views report on report.id = grant_row.report_id and report.household_id = grant_row.household_id
      where grant_row.user_id = reader and grant_row.household_id = p_household_id and report.publisher_id <> reader),
    (select count(*) from public.family_transaction_attributions attribution
      where attribution.member_user_id = reader and attribution.household_id = p_household_id),
    (select count(*) from public.family_transaction_review_assignments review
      where review.reviewer_user_id = reader and review.household_id = p_household_id),
    (select count(*) from public.transaction_rule_history_reviews review where review.reviewer_id = reader
      and review.household_id = p_household_id and review.applied_count is null and review.expires_at > statement_timestamp())
      + (select count(*) from public.ledger_bulk_undos undo where undo.editor_id = reader
        and undo.household_id = p_household_id and undo.membership_token = membership and undo.result is null)
      + (select count(*) from public.ledger_merchant_undos undo join public.accounts account on account.id = undo.account_id
        where undo.editor_id = reader and account.household_id = p_household_id and undo.restored_count is null),
    (select count(*) from public.notification_deliveries delivery join public.notifications notice on notice.id = delivery.notification_id
      where delivery.recipient_user_id = reader and notice.recipient_user_id = reader
        and notice.household_id = p_household_id and delivery.status = 'sending')
      + (select count(*) from public.native_push_deliveries delivery join public.notifications notice on notice.id = delivery.notification_id
        join public.native_push_devices device on device.id = delivery.device_id
        where notice.recipient_user_id = reader and notice.household_id = p_household_id
          and device.user_id = reader and device.household_id = p_household_id and delivery.status in ('handoff', 'ticketed'))
  from owned_account_counts owned;
end;
$$;

revoke all on function public.read_family_separation_review(uuid) from public, anon, authenticated;
grant execute on function public.read_family_separation_review(uuid) to authenticated;
