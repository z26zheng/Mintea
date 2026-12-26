-- Record only removals made through the recovery-aware review. The receipt is
-- private operational state and disappears with the account or membership.
create table public.manual_account_removal_receipts (
  id uuid not null unique default gen_random_uuid(),
  account_id uuid primary key references public.accounts(id) on delete cascade,
  household_id uuid not null,
  owner_id uuid not null,
  membership_token uuid not null,
  removed_at timestamptz not null,
  account_revision timestamptz not null,
  account_was_hidden boolean not null,
  included_in_net_worth boolean not null,
  balance_revision text not null,
  entries jsonb not null,
  foreign key (household_id, owner_id) references public.household_members(household_id, user_id) on delete cascade
);
alter table public.manual_account_removal_receipts enable row level security;
create policy financial_mfa_gate on public.manual_account_removal_receipts as restrictive for all to authenticated
  using ((select public.financial_mfa_authorized())) with check ((select public.financial_mfa_authorized()));
revoke all on public.manual_account_removal_receipts from public, anon, authenticated, service_role;
create index manual_account_removal_receipts_owner_idx
  on public.manual_account_removal_receipts (household_id, owner_id, removed_at desc, id desc);

create function public.manual_account_recovery_principal()
returns table (owner_id uuid, household_id uuid, membership_token uuid)
language sql stable set search_path = '' as $$
  select profile.id, profile.household_id, member.membership_token
  from public.profiles profile join public.household_members member
    on member.household_id = profile.household_id and member.user_id = profile.id
  where profile.id = (select auth.uid()) and member.role in ('owner', 'member')
    and (select public.financial_mfa_authorized())
    and not exists (
      select 1 from public.account_deletion_requests request
      where request.user_id = profile.id
        or (request.household_id = profile.household_id and request.database_completed_at is null)
    );
$$;

-- Keep scheduled activity, old provider history, and separately managed
-- account types on the existing removal path. No related settings are erased
-- to make an account pass these checks.
create function public.can_recover_manual_account(p_account public.accounts)
returns boolean language sql stable set search_path = '' as $$
  select p_account.is_manual and p_account.type not in ('real_estate', 'investment')
    and p_account.plaid_item_id is null and p_account.plaid_account_id is null
    and p_account.merged_into_account_id is null and p_account.merged_at is null
    and not exists (select 1 from public.accounts archived where archived.merged_into_account_id = p_account.id)
    and not exists (select 1 from public.property_details property where property.account_id = p_account.id)
    and not exists (select 1 from public.investment_holdings holding where holding.account_id = p_account.id)
    and not exists (select 1 from public.investment_cash_flows flow where flow.account_id = p_account.id)
    and not exists (select 1 from public.investment_disposals sale where sale.account_id = p_account.id)
    and not exists (select 1 from public.account_alert_rules rule where rule.account_id = p_account.id)
    and not exists (select 1 from public.transaction_rules rule where rule.account_id = p_account.id)
    and not exists (select 1 from public.recurring_bill_plans plan where p_account.id in (plan.account_id, plan.card_account_id))
    and not exists (select 1 from public.savings_goal_account_links link where link.account_id = p_account.id)
    and not exists (select 1 from public.savings_goal_transfer_receipts receipt
                    where p_account.id in (receipt.source_account_id, receipt.savings_account_id))
    and not exists (
      select 1 from public.transactions entry where entry.account_id = p_account.id
        and (entry.household_id <> p_account.household_id or entry.plaid_transaction_id is not null
          or entry.plaid_pending_removed_at is not null or entry.plaid_removed_at is not null)
    );
$$;

create function public.manual_account_recovery_balance_revision(p_account_id uuid)
returns text language sql stable set search_path = '' set timezone = 'UTC' as $$
  select encode(sha256(convert_to(coalesce(jsonb_agg(to_jsonb(point) order by point.id), '[]'::jsonb)::text, 'UTF8')), 'hex')
  from public.account_balances point where point.account_id = p_account_id;
$$;

create function public.preview_manual_account_removal_v2(p_account_id uuid)
returns table (
  revision text, account_updated_at timestamptz, posted_count bigint, pending_count bigint, hidden_count bigint,
  linked_transfer_count bigint, balance_point_count bigint, holding_count bigint, own_goal_count bigint, own_bill_count bigint,
  available_receipts bigint, unfinished_receipts bigint, receipt_transactions jsonb,
  retained_sales bigint, affected_transfer_receipts bigint, recovery_window_days integer
)
language sql stable security definer set search_path = '' as $$
  select encode(sha256(convert_to(jsonb_build_array(base.revision, recovery.days)::text, 'UTF8')), 'hex'),
    base.account_updated_at, base.posted_count, base.pending_count, base.hidden_count, base.linked_transfer_count,
    base.balance_point_count, base.holding_count, base.own_goal_count, base.own_bill_count,
    base.available_receipts, base.unfinished_receipts, base.receipt_transactions, base.retained_sales,
    base.affected_transfer_receipts, recovery.days
  from public.preview_manual_account_removal(p_account_id) base
  join public.accounts account on account.id = p_account_id
  join public.manual_account_recovery_principal() reader
    on reader.owner_id = account.owner_user_id and reader.household_id = account.household_id
  cross join lateral (
    select case when public.can_recover_manual_account(account) and base.available_receipts = 0 and base.unfinished_receipts = 0
      and (select count(*) from public.transactions entry where entry.account_id = account.id and entry.deleted_at is null) <= 20000
      then 30 end as days
  ) recovery;
$$;

create function public.remove_reviewed_manual_account_v2(p_account_id uuid, p_revision text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  scope record;
  reader record;
  target public.accounts%rowtype;
  archived public.accounts%rowtype;
  review record;
  original_revision text;
  prior_entries jsonb;
  archived_entries jsonb;
begin
  select * into scope from public.lock_ledger_bulk_scope();
  select * into reader from public.manual_account_recovery_principal()
    where household_id = scope.household_id and membership_token = scope.membership_token;
  if not found then raise exception 'Your account access could not be verified.' using errcode = '42501'; end if;
  select account.* into target from public.accounts account
    where account.id = p_account_id and account.household_id = reader.household_id and account.owner_user_id = reader.owner_id
      and account.is_manual and account.plaid_item_id is null and account.type <> 'real_estate'
      and account.merged_into_account_id is null
    for update;
  if not found then raise exception 'This manual account is unavailable.' using errcode = '42501'; end if;
  if target.deleted_at is not null then return; end if;

  -- Use the legacy removal's account, transaction and counterpart lock order.
  perform 1 from public.transactions entry
    where entry.household_id = target.household_id and entry.deleted_at is null
      and (entry.account_id = target.id or entry.id in (
        select source.transfer_pair_id from public.transactions source
        where source.account_id = target.id and source.household_id = target.household_id and source.deleted_at is null
      ))
    order by entry.id for update;
  perform 1 from public.account_balances point where point.account_id = target.id order by point.id for update;
  select base.revision into original_revision from public.preview_manual_account_removal(target.id) base;
  select * into review from public.preview_manual_account_removal_v2(target.id);
  if review.revision is null or review.revision is distinct from p_revision
    or review.revision is distinct from encode(sha256(convert_to(
      jsonb_build_array(original_revision, review.recovery_window_days)::text, 'UTF8')), 'hex') then
    raise exception 'The account or its history changed. Review the latest impact before removing it.' using errcode = '40001';
  end if;

  if review.recovery_window_days is not null then
    select coalesce(jsonb_agg(jsonb_build_object('id', entry.id, 'was_hidden', entry.is_hidden) order by entry.id), '[]'::jsonb)
      into prior_entries from public.transactions entry
      where entry.account_id = target.id and entry.household_id = target.household_id and entry.deleted_at is null;
  end if;
  perform public.remove_reviewed_manual_account(target.id, original_revision);
  if prior_entries is null then return; end if;

  -- Preserve the existing tombstone, including its former Family scope.
  -- Household deletion checks use that scope until recovery is confirmed.
  select account.* into strict archived from public.accounts account where account.id = target.id;
  select coalesce(jsonb_agg(jsonb_build_object('id', entry.id, 'was_hidden', prior.was_hidden, 'revision', entry.updated_at)
    order by entry.id), '[]'::jsonb) into archived_entries
  from jsonb_to_recordset(prior_entries) prior(id uuid, was_hidden boolean)
  join public.transactions entry on entry.id = prior.id and entry.account_id = archived.id
    and entry.household_id = archived.household_id and entry.deleted_at = archived.deleted_at and entry.is_hidden;
  if jsonb_array_length(prior_entries) <> jsonb_array_length(archived_entries) then
    raise exception 'The account history changed during removal.' using errcode = '40001';
  end if;
  insert into public.manual_account_removal_receipts
    (account_id, household_id, owner_id, membership_token, removed_at, account_revision,
     account_was_hidden, included_in_net_worth, balance_revision, entries)
  values (archived.id, archived.household_id, reader.owner_id, reader.membership_token, archived.deleted_at, archived.updated_at,
    target.is_hidden, target.include_in_net_worth, public.manual_account_recovery_balance_revision(archived.id), archived_entries);
end;
$$;

create function public.recent_manual_account_removals(p_before_at timestamptz default null, p_before_id uuid default null)
returns table (id uuid, name text, currency text, removed_at timestamptz, expires_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select receipt.id, account.name, account.currency::text, receipt.removed_at, receipt.removed_at + interval '720 hours'
  from public.manual_account_recovery_principal() reader
  join public.manual_account_removal_receipts receipt
    on receipt.owner_id = reader.owner_id and receipt.household_id = reader.household_id and receipt.membership_token = reader.membership_token
  join public.accounts account on account.id = receipt.account_id and account.household_id = receipt.household_id
    and account.owner_user_id = receipt.owner_id and account.deleted_at = receipt.removed_at
    and account.updated_at = receipt.account_revision
  where receipt.removed_at + interval '720 hours' > statement_timestamp()
    and ((p_before_at is null and p_before_id is null) or (receipt.removed_at, receipt.id) < (p_before_at, p_before_id))
  order by receipt.removed_at desc, receipt.id desc
  limit 21;
$$;

-- Check every archived row exactly, including hidden and split children.
-- Rows deleted before the reviewed removal have no matching receipt entry.
create function public.manual_account_recovery_is_current(
  p_account public.accounts, p_receipt public.manual_account_removal_receipts
)
returns boolean language sql stable set search_path = '' as $$
  select p_account.id = p_receipt.account_id and p_account.owner_user_id = p_receipt.owner_id
    and p_account.household_id = p_receipt.household_id and p_account.deleted_at = p_receipt.removed_at
    and p_account.updated_at = p_receipt.account_revision
    and p_account.is_hidden and not p_account.include_in_net_worth and public.can_recover_manual_account(p_account)
    and p_receipt.balance_revision = public.manual_account_recovery_balance_revision(p_account.id)
    and not exists (
      select 1 from jsonb_to_recordset(p_receipt.entries) saved(id uuid, revision timestamptz)
      left join public.transactions entry on entry.id = saved.id and entry.account_id = p_account.id
        and entry.household_id = p_account.household_id and entry.updated_at = saved.revision
        and entry.deleted_at = p_receipt.removed_at and entry.is_hidden and entry.transfer_pair_id is null
      where entry.id is null
    )
    and (select count(*) from public.transactions entry
         where entry.account_id = p_account.id and entry.household_id = p_account.household_id
           and entry.deleted_at = p_receipt.removed_at) = jsonb_array_length(p_receipt.entries)
    and not exists (select 1 from public.transactions entry where entry.account_id = p_account.id and entry.deleted_at is null)
    and not exists (
      select 1 from jsonb_to_recordset(p_receipt.entries) saved(id uuid)
      join public.transactions child on child.id = saved.id and child.parent_id is not null
      where not exists (
        select 1 from public.transactions root where root.id = child.parent_id and root.account_id = p_account.id
          and root.household_id = p_account.household_id and root.deleted_at = p_receipt.removed_at and root.parent_id is null
      )
    )
    and not exists (select 1 from public.transaction_receipts attachment join public.transactions entry
                    on entry.id = attachment.transaction_id where entry.account_id = p_account.id
                    and entry.deleted_at = p_receipt.removed_at);
$$;

create function public.preview_manual_account_recovery(p_id uuid)
returns table (
  id uuid, name text, currency text, removed_at timestamptz, expires_at timestamptz, account_revision timestamptz,
  posted_count bigint, pending_count bigint, hidden_count bigint, split_count bigint, balance_point_count bigint,
  account_was_hidden boolean, included_in_net_worth boolean
)
language sql stable security definer set search_path = '' as $$
  select receipt.id, account.name, account.currency::text, receipt.removed_at, receipt.removed_at + interval '720 hours',
    receipt.account_revision, ledger.posted, ledger.pending, ledger.hidden, ledger.splits,
    (select count(*) from public.account_balances point where point.account_id = account.id),
    receipt.account_was_hidden, receipt.included_in_net_worth
  from public.manual_account_recovery_principal() reader
  join public.manual_account_removal_receipts receipt
    on receipt.owner_id = reader.owner_id and receipt.household_id = reader.household_id and receipt.membership_token = reader.membership_token
  join public.accounts account on account.id = receipt.account_id
  cross join lateral (
    select count(*) filter (where not entry.is_pending) as posted, count(*) filter (where entry.is_pending) as pending,
      count(*) filter (where saved.was_hidden) as hidden, count(*) filter (where exists (
        select 1 from public.transactions child where child.parent_id = entry.id and child.account_id = account.id
          and child.household_id = account.household_id and child.deleted_at = receipt.removed_at
      )) as splits
    from jsonb_to_recordset(receipt.entries) saved(id uuid, was_hidden boolean)
    join public.transactions entry on entry.id = saved.id and entry.parent_id is null
  ) ledger
  where receipt.id = p_id and receipt.removed_at + interval '720 hours' > statement_timestamp()
    and public.manual_account_recovery_is_current(account, receipt);
$$;

create function public.restore_reviewed_manual_account(p_id uuid, p_account_revision timestamptz)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  scope record;
  reader record;
  target public.accounts%rowtype;
  receipt public.manual_account_removal_receipts%rowtype;
  written integer;
begin
  select * into scope from public.lock_ledger_bulk_scope();
  select * into reader from public.manual_account_recovery_principal()
    where household_id = scope.household_id and membership_token = scope.membership_token;
  if not found then raise exception 'Your account access could not be verified.' using errcode = '42501'; end if;
  select item.* into receipt from public.manual_account_removal_receipts item
    where item.id = p_id and item.owner_id = reader.owner_id and item.household_id = reader.household_id
      and item.membership_token = reader.membership_token;
  if not found then raise exception 'This removal is unavailable for recovery.' using errcode = '42501'; end if;
  select account.* into target from public.accounts account
    where account.id = receipt.account_id and account.household_id = reader.household_id and account.owner_user_id = reader.owner_id
    for update;
  if not found then raise exception 'This removal is unavailable for recovery.' using errcode = '42501'; end if;
  perform 1 from public.transactions entry where entry.account_id = target.id and entry.household_id = target.household_id
    and entry.deleted_at = receipt.removed_at order by entry.id for update;
  perform 1 from public.account_balances point where point.account_id = target.id order by point.id for update;
  if p_account_revision is distinct from receipt.account_revision
    or receipt.removed_at + interval '720 hours' <= clock_timestamp()
    or not coalesce(public.manual_account_recovery_is_current(target, receipt), false)
    or not exists (select 1 from public.manual_account_removal_receipts item where item.id = receipt.id)
  then raise exception 'This recovery expired or its records changed. Review the account again.' using errcode = '40001'; end if;

  update public.accounts set deleted_at = null, visibility = 'private', is_hidden = receipt.account_was_hidden,
    include_in_net_worth = receipt.included_in_net_worth where id = target.id;
  update public.transactions entry set deleted_at = null, is_hidden = saved.was_hidden
    from jsonb_to_recordset(receipt.entries) saved(id uuid, revision timestamptz, was_hidden boolean)
    where entry.id = saved.id and entry.account_id = target.id and entry.household_id = target.household_id
      and entry.deleted_at = receipt.removed_at and entry.updated_at = saved.revision and entry.transfer_pair_id is null;
  get diagnostics written = row_count;
  if written <> jsonb_array_length(receipt.entries) then
    raise exception 'The account history changed during recovery.' using errcode = '40001';
  end if;
  delete from public.manual_account_removal_receipts where id = receipt.id;
  return target.id;
end;
$$;

revoke all on function public.manual_account_recovery_principal(), public.can_recover_manual_account(public.accounts),
  public.manual_account_recovery_balance_revision(uuid),
  public.manual_account_recovery_is_current(public.accounts, public.manual_account_removal_receipts)
  from public, anon, authenticated, service_role;
revoke all on function public.preview_manual_account_removal_v2(uuid), public.remove_reviewed_manual_account_v2(uuid, text),
  public.recent_manual_account_removals(timestamptz, uuid), public.preview_manual_account_recovery(uuid),
  public.restore_reviewed_manual_account(uuid, timestamptz) from public, anon, authenticated, service_role;
grant execute on function public.preview_manual_account_removal_v2(uuid), public.remove_reviewed_manual_account_v2(uuid, text),
  public.recent_manual_account_removals(timestamptz, uuid), public.preview_manual_account_recovery(uuid),
  public.restore_reviewed_manual_account(uuid, timestamptz) to authenticated;
notify pgrst, 'reload schema';
