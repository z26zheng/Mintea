-- Correcting a past balance can change its currency without changing its
-- amount or the account's updated_at. Expire both versions of the removal
-- review when that happens, including when the prior currency was unknown.
create or replace function public.preview_manual_account_removal_base(p_account_id uuid)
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
      point.investment_currency, point.balance_currency) order by point.id) as revision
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

revoke all on function public.preview_manual_account_removal_base(uuid) from public, anon, authenticated;

do $release$
begin
  update mintea_deploy.backend set contract = '20261221054000', revision = null
    where singleton and contract = '20261221053000';
  if not found then
    raise exception 'Could not verify the previous Mintea backend contract';
  end if;
end
$release$;

notify pgrst, 'reload schema';
