-- Account edits use updated_at as an optimistic revision, including when an
-- older transaction waits for a lock or two edits arrive in one transaction.
create function public.advance_manual_account_revision()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.updated_at := case when old.is_manual and old.type <> 'real_estate'
    then greatest(clock_timestamp(), old.updated_at + interval '1 microsecond')
    else now() end;
  return new;
end;
$$;
drop trigger accounts_updated_at on public.accounts;
create trigger accounts_updated_at before update on public.accounts
for each row execute function public.advance_manual_account_revision();
revoke all on function public.advance_manual_account_revision() from public, anon, authenticated;

-- Keep the existing account editor and exact no-op retry behavior. The RPC
-- also enforces the MFA gate when invoked outside the PostgREST request hook.
alter function public.save_manual_account(uuid, timestamptz, text, bigint) rename to save_manual_account_internal;
revoke all on function public.save_manual_account_internal(uuid, timestamptz, text, bigint)
  from public, anon, authenticated;

create function public.save_manual_account(
  p_account_id uuid, p_expected_updated_at timestamptz, p_name text default null, p_balance_cents bigint default null
)
returns setof public.accounts
language plpgsql security definer set search_path = '' as $$
begin
  if not coalesce(public.financial_mfa_authorized(), false) then
    raise exception 'Verify your authenticator to edit this account.' using errcode = '42501';
  end if;
  return query select * from public.save_manual_account_internal(p_account_id, p_expected_updated_at, p_name, p_balance_cents);
end;
$$;

-- Take a conflicting lock on the account before publishing new live ledger
-- activity. The FK alone allows a writer to attach to a soft-deleted account.
create function public.guard_live_manual_account_transaction()
returns trigger language plpgsql security invoker set search_path = '' as $$
declare
  target public.accounts%rowtype;
begin
  -- Privileged archival/fixture maintenance can still load historical rows.
  -- User-backed writers, including definer RPCs, keep the account check.
  if (select auth.uid()) is null or new.deleted_at is not null then return new; end if;
  if tg_op = 'UPDATE' and old.account_id = new.account_id and old.household_id = new.household_id
    and old.deleted_at is null then return new; end if;

  select account.* into target from public.accounts account
  where account.id = new.account_id and account.household_id = new.household_id
    and account.is_manual and account.plaid_item_id is null and account.type <> 'real_estate'
  for key share;
  if found and (target.deleted_at is not null or target.merged_into_account_id is not null) then
    raise exception 'This manual account is no longer available for transactions.' using errcode = '40001';
  end if;
  return new;
end;
$$;
create trigger transactions_guard_live_manual_account before insert or update of account_id, household_id, deleted_at
on public.transactions for each row execute function public.guard_live_manual_account_transaction();
revoke all on function public.guard_live_manual_account_transaction() from public, anon, authenticated;

-- Both the old and reviewed RPCs write tombstones. Prevent direct account
-- writes from skipping that ledger work or hard-deleting related records.
create function public.guard_direct_manual_account_removal()
returns trigger language plpgsql set search_path = '' as $$
begin
  if current_user = 'authenticated' and old.is_manual and old.type <> 'real_estate'
    and (tg_op = 'DELETE' or new.deleted_at is distinct from old.deleted_at) then
    raise exception 'Remove a manual account through its account editor.' using errcode = '42501';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;
create trigger accounts_guard_manual_removal before update of deleted_at or delete on public.accounts
for each row execute function public.guard_direct_manual_account_removal();
revoke all on function public.guard_direct_manual_account_removal() from public, anon, authenticated;

create function public.preview_manual_account_removal(p_account_id uuid)
returns table (
  revision text, account_updated_at timestamptz, posted_count bigint, pending_count bigint, hidden_count bigint,
  linked_transfer_count bigint, balance_point_count bigint, holding_count bigint, own_goal_count bigint, own_bill_count bigint
)
language sql stable security definer set search_path = '' set timezone = 'UTC' as $$
  select encode(sha256(convert_to(jsonb_build_array(account.id, account.updated_at,
      ledger.revision, balances.revision, holdings.revision, goals.revision, bills.revision)::text, 'UTF8')), 'hex'),
    account.updated_at, ledger.posted, ledger.pending, ledger.hidden, ledger.linked,
    balances.total, holdings.total, goals.total, bills.total
  from public.accounts account
  join public.profiles profile on profile.id = account.owner_user_id and profile.household_id = account.household_id
  join public.household_members member on member.user_id = profile.id and member.household_id = account.household_id
  cross join lateral (
    -- Count each original once, including hidden activity. All live rows,
    -- including split children, participate in the revision check.
    select count(*) filter (where entry.parent_id is null and not entry.is_pending) as posted,
      count(*) filter (where entry.parent_id is null and entry.is_pending) as pending,
      count(*) filter (where entry.parent_id is null and entry.is_hidden) as hidden,
      count(*) filter (where entry.parent_id is null and entry.transfer_pair_id is not null) as linked,
      jsonb_agg(jsonb_build_array(entry.id, entry.updated_at) order by entry.id) as revision
    from public.transactions entry
    where entry.account_id = account.id and entry.household_id = account.household_id and entry.deleted_at is null
  ) ledger
  cross join lateral (
    select count(*) as total, jsonb_agg(jsonb_build_array(point.id, point.date, point.balance_cents,
      point.investment_currency) order by point.id) as revision
    from public.account_balances point
    where point.account_id = account.id and point.household_id = account.household_id
  ) balances
  cross join lateral (
    select count(*) as total, jsonb_agg(jsonb_build_array(holding.id, holding.updated_at,
      holding.quantity_micros, holding.unit_price_micros) order by holding.id) as revision
    from public.investment_holdings holding where holding.account_id = account.id
  ) holdings
  cross join lateral (
    -- Scope both the count and revision to the caller's own private plans.
    select count(*) as total, jsonb_agg(jsonb_build_array(goal.id, goal.revision) order by goal.id) as revision
    from public.savings_goal_account_links link
    join public.savings_goals goal on goal.id = link.goal_id and goal.owner_user_id = account.owner_user_id
      and goal.household_id = account.household_id
    where link.account_id = account.id and link.owner_user_id = account.owner_user_id
  ) goals
  cross join lateral (
    select count(*) as total, jsonb_agg(jsonb_build_array(bill.id, bill.updated_at, bill.state,
      bill.account_id, bill.card_account_id) order by bill.id) as revision
    from public.recurring_bill_plans bill
    where bill.household_id = account.household_id and bill.user_id = account.owner_user_id
      and (bill.account_id = account.id or bill.card_account_id = account.id) and bill.state <> 'dismissed'
  ) bills
  where account.id = p_account_id and account.owner_user_id = (select auth.uid())
    and (select public.financial_mfa_authorized())
    and account.deleted_at is null and account.merged_into_account_id is null and account.is_manual
    and account.plaid_item_id is null and account.type <> 'real_estate';
$$;

create function public.remove_reviewed_manual_account(p_account_id uuid, p_revision text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  source_household uuid;
  target public.accounts%rowtype;
  current_revision text;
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
  select review.revision into current_revision from public.preview_manual_account_removal(target.id) review;
  if current_revision is distinct from p_revision then
    raise exception 'This account or its history changed. Review the latest impact before removing it.' using errcode = '40001';
  end if;

  removed_at := clock_timestamp();
  update public.accounts set deleted_at = removed_at, is_hidden = true, include_in_net_worth = false
  where id = target.id;
  update public.transactions set deleted_at = removed_at, is_hidden = true
  where account_id = target.id and household_id = target.household_id and deleted_at is null;
end;
$$;

revoke all on function public.save_manual_account(uuid, timestamptz, text, bigint),
  public.preview_manual_account_removal(uuid), public.remove_reviewed_manual_account(uuid, text) from public, anon;
grant execute on function public.save_manual_account(uuid, timestamptz, text, bigint),
  public.preview_manual_account_removal(uuid), public.remove_reviewed_manual_account(uuid, text) to authenticated;
