-- New observations use one currency attestation. Keep the legacy investment
-- field in sync for existing clients, after stamp_balance_currency runs. A
-- metadata-only update on a legacy reading retains its existing annotation.
create or replace function public.stamp_investment_balance_currency()
returns trigger language plpgsql set search_path = '' as $$
begin
  if not exists (
    select 1 from public.accounts account
    where account.id = new.account_id and account.household_id = new.household_id and account.type = 'investment'
  ) then
    new.investment_currency := null;
  elsif new.balance_currency is not null then
    new.investment_currency := new.balance_currency;
  elsif tg_op = 'UPDATE' and old.balance_currency is null
      and (new.account_id, new.household_id, new.date, new.balance_cents)
        is not distinct from (old.account_id, old.household_id, old.date, old.balance_cents) then
    new.investment_currency := old.investment_currency;
  else
    new.investment_currency := null;
  end if;
  return new;
end;
$$;

drop trigger account_balances_investment_currency on public.account_balances;

create trigger account_balances_sync_investment_currency
before insert or update of account_id, household_id, date, balance_cents, balance_currency, investment_currency
on public.account_balances for each row execute function public.stamp_investment_balance_currency();

-- Account alerts and linked savings use only the latest observation. An
-- unknown denomination or a mismatch cannot verify the current amount.
create or replace function public.current_account_alert_details()
returns table (
  kind text, source_id uuid, account_name text, amount_cents bigint, threshold_cents bigint, currency text, observed_on date
)
language sql stable security invoker set search_path = '' as $$
  with eligible as materialized (
    select account.id, account.household_id, account.name, account.is_asset, account.current_balance_cents,
           account.is_manual, rule.currency, rule.low_balance_cents, rule.large_transaction_cents,
           (now() at time zone household.timezone)::date as today
      from public.account_alert_rules rule
      join public.accounts account on account.id = rule.account_id
      join public.profiles profile on profile.id = rule.user_id and profile.household_id = account.household_id
      join public.households household on household.id = account.household_id
     where rule.user_id = (select auth.uid()) and (select public.financial_mfa_authorized())
  )
  select 'low-balance', account.id, account.name, account.current_balance_cents, account.low_balance_cents,
         account.currency, observation.date
    from eligible account
    left join lateral (
      select balance.date, balance.balance_cents, balance.balance_currency from public.account_balances balance
       where balance.account_id = account.id and balance.household_id = account.household_id
         and balance.date <= account.today
       order by balance.date desc limit 1
    ) observation on true
   where account.is_asset and account.current_balance_cents < account.low_balance_cents
     and (
       (account.is_manual and (observation.balance_currency is null or observation.balance_currency = account.currency))
       or (observation.balance_currency = account.currency
         and observation.date >= account.today - 4 and observation.balance_cents = account.current_balance_cents)
     )
  union all
  (
    select 'large-transaction', tx.id, account.name, tx.amount_cents, account.large_transaction_cents,
           account.currency, tx.date
      from eligible account
      join public.transactions tx on tx.account_id = account.id and tx.household_id = account.household_id
      left join public.categories category on category.id = tx.category_id and category.household_id = tx.household_id
      left join public.category_groups category_group on category_group.id = category.group_id
     where upper(btrim(tx.currency)) = account.currency and tx.amount_cents <= -account.large_transaction_cents
       and tx.date between account.today - 6 and account.today
       and tx.deleted_at is null and tx.parent_id is null and tx.transfer_pair_id is null
       and not tx.is_pending and not tx.is_hidden and category_group.type is distinct from 'transfer'
       and coalesce(tx.plaid_category->>'primary', '') not in ('TRANSFER_IN', 'TRANSFER_OUT')
     order by tx.date desc, tx.id desc
     limit 50
  );
$$;

create or replace function public.get_savings_goal_funding()
returns table (
  goal_id uuid, account_id uuid, account_name text, funding_status text,
  allocated_cents bigint, observed_on date, balance_basis text
)
language sql
stable
security definer
set search_path = ''
as $$
  with visible_funding as (
    select goal.id as goal_id, goal.target_cents, account.id as account_id,
           account.name as account_name, account.current_balance_cents,
           account.available_balance_cents, snapshot.date as observed_on,
           case
             when account.id is null then 'account-unavailable'
             when snapshot.balance_currency is distinct from upper(account.currency::text)
               or snapshot.balance_cents is distinct from account.current_balance_cents
               or (account.plaid_item_id is not null and (
                 item.status is distinct from 'good' or snapshot.date < calendar.today - 4
               )) then 'balance-unavailable'
             else 'available'
           end as funding_status
      from public.savings_goal_account_links link
      join public.savings_goals goal on goal.id = link.goal_id and goal.owner_user_id = link.owner_user_id
      join public.households household on household.id = goal.household_id
      cross join lateral (select (now() at time zone household.timezone)::date as today) calendar
      left join public.accounts account on account.id = link.account_id
        and account.household_id = goal.household_id
        and account.id in (select public.current_visible_account_ids())
        and public.savings_funding_account_is_eligible(account)
      left join public.plaid_items item on item.id = account.plaid_item_id
        and item.household_id = account.household_id
      left join lateral (
        select balance.date, balance.balance_cents, balance.balance_currency
          from public.account_balances balance
         where balance.account_id = account.id and balance.household_id = account.household_id
           and balance.date <= calendar.today
         order by balance.date desc limit 1
      ) snapshot on true
     where (select public.financial_mfa_authorized())
       and goal.owner_user_id = (select auth.uid())
       and goal.household_id = (select public.current_savings_household_id())
  )
  select goal_id, account_id, account_name, funding_status,
         case when funding_status = 'available'
           then least(target_cents, greatest(0, least(current_balance_cents,
             coalesce(available_balance_cents, current_balance_cents)))) end,
         observed_on,
         case when funding_status = 'available'
           then case when available_balance_cents is null then 'recorded' else 'cash-available' end
         end
    from visible_funding;
$$;
