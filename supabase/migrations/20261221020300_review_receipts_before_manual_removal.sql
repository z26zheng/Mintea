-- A transaction receipt remains private and downloadable only while its
-- transaction is reachable. Review and resolve those files before removal.
alter function public.preview_manual_account_removal(uuid) rename to preview_manual_account_removal_base;
revoke all on function public.preview_manual_account_removal_base(uuid) from public, anon, authenticated;

create function public.preview_manual_account_removal(p_account_id uuid)
returns table (
  revision text, account_updated_at timestamptz, posted_count bigint, pending_count bigint, hidden_count bigint,
  linked_transfer_count bigint, balance_point_count bigint, holding_count bigint, own_goal_count bigint, own_bill_count bigint,
  available_receipts bigint, unfinished_receipts bigint, receipt_transactions jsonb,
  retained_sales bigint, affected_transfer_receipts bigint
)
language sql stable security definer set search_path = '' set timezone = 'UTC' as $$
  select encode(sha256(convert_to(jsonb_build_array(base.revision, receipts.versions, sales.versions, evidence.versions)::text, 'UTF8')), 'hex'),
    base.account_updated_at, base.posted_count, base.pending_count, base.hidden_count, base.linked_transfer_count,
    base.balance_point_count, base.holding_count, base.own_goal_count, base.own_bill_count,
    receipts.available, receipts.unfinished, receipts.entries, sales.total, evidence.total
  from public.preview_manual_account_removal_base(p_account_id) base
  join public.accounts account on account.id = p_account_id and account.owner_user_id = auth.uid()
  cross join lateral (
    with live_receipts as (
      select receipt.id, receipt.state, entry.id as transaction_id, entry.date as posted_on, entry.description
      from public.transaction_receipts receipt
      join public.transactions entry on entry.id = receipt.transaction_id and entry.household_id = receipt.household_id
      where entry.account_id = account.id and entry.household_id = account.household_id
        and entry.deleted_at is null and receipt.owner_user_id = account.owner_user_id
    ), recent_transactions as (
      select transaction_id, posted_on, description, count(*) as receipt_count
      from live_receipts group by transaction_id, posted_on, description order by posted_on desc, transaction_id desc limit 50
    )
    select count(*) filter (where live.state = 'available') as available,
      count(*) filter (where live.state <> 'available') as unfinished,
      jsonb_agg(jsonb_build_array(live.id, live.state, live.transaction_id) order by live.id) as versions,
      (select coalesce(jsonb_agg(to_jsonb(entry) order by entry.posted_on desc, entry.transaction_id desc), '[]'::jsonb)
        from recent_transactions entry) as entries
    from live_receipts live
  ) receipts
  cross join lateral (
    select count(*) as total, jsonb_agg(jsonb_build_array(sale.id, sale.revision) order by sale.id) as versions
    from public.investment_disposals sale where sale.account_id = account.id and sale.owner_user_id = account.owner_user_id
  ) sales
  cross join lateral (
    select count(*) as total, jsonb_agg(item.id order by item.id) as versions
    from public.savings_goal_transfer_receipts item
    join public.savings_goals goal on goal.id = item.goal_id and goal.owner_user_id = item.owner_user_id
    where item.owner_user_id = account.owner_user_id and goal.household_id = account.household_id
      and (item.savings_account_id = account.id or item.source_account_id = account.id)
  ) evidence;
$$;
revoke all on function public.preview_manual_account_removal(uuid) from public, anon, authenticated;
grant execute on function public.preview_manual_account_removal(uuid) to authenticated;

create or replace function public.remove_reviewed_manual_account(p_account_id uuid, p_revision text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  source_household uuid;
  target public.accounts%rowtype;
  review record;
  removed_at timestamptz;
begin
  if not coalesce(public.financial_mfa_authorized(), false) then
    raise exception 'Verify your authenticator to remove this account.' using errcode = '42501';
  end if;
  if p_revision is null or p_revision !~ '^[a-f0-9]{64}$' then
    raise exception 'Review the account before removing it.' using errcode = '22023';
  end if;

  select profile.household_id into source_household from public.profiles profile
  join public.household_members member on member.user_id = profile.id and member.household_id = profile.household_id
  where profile.id = caller for share of profile for key share of member;
  select account.* into target from public.accounts account
  where account.id = p_account_id and account.owner_user_id = caller and account.household_id = source_household
    and account.is_manual and account.plaid_item_id is null and account.type <> 'real_estate'
    and account.merged_into_account_id is null
  for update;
  if not found then raise exception 'This manual account is unavailable.' using errcode = '42501'; end if;
  if target.deleted_at is not null then return; end if;

  -- Existing edits may already hold ledger row locks. Lock the removal and
  -- both legs of transfers in the same order, then read the affected set again.
  perform 1 from public.transactions entry
  where entry.household_id = target.household_id and entry.deleted_at is null
    and (entry.account_id = target.id or entry.id in (
      select source.transfer_pair_id from public.transactions source
      where source.account_id = target.id and source.household_id = target.household_id and source.deleted_at is null
    ))
  order by entry.id for update;
  -- Fence receipt activation and cleanup while checking the latest impact.
  perform 1 from public.transaction_receipts receipt
  join public.transactions entry on entry.id = receipt.transaction_id and entry.household_id = receipt.household_id
  where entry.account_id = target.id and entry.household_id = target.household_id
    and entry.deleted_at is null and receipt.owner_user_id = caller
  order by receipt.id for update of receipt;

  select * into review from public.preview_manual_account_removal(target.id);
  if review.revision is distinct from p_revision then
    raise exception 'This account or its history changed. Review the latest impact before removing it.' using errcode = '40001';
  end if;

  if review.available_receipts > 0 or review.unfinished_receipts > 0 then
    raise exception 'Download the receipt files you want to keep and remove the attachments before removing this account.'
      using errcode = '55000';
  end if;

  removed_at := clock_timestamp();
  update public.accounts set deleted_at = removed_at, is_hidden = true, include_in_net_worth = false
  where id = target.id;
  update public.transactions set deleted_at = removed_at, is_hidden = true
  where account_id = target.id and household_id = target.household_id and deleted_at is null;
end;
$$;
notify pgrst, 'reload schema';
