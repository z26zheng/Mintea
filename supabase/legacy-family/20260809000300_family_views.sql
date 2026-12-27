-- P6.1/P6.4: explicit Family and My financial scopes.
--
-- RLS still decides what the caller is allowed to read. This helper narrows a
-- permitted result set to Family-visible accounts when the user selects
-- Family view; My view retains the caller's Family accounts plus their own
-- Private accounts.

create or replace function public.current_view_account_ids(p_view text default 'my')
returns setof uuid
language sql
stable
security definer
set search_path = public
as $$
  select account.id
    from public.accounts as account
   where account.household_id in (select public.current_household_ids())
     and account.deleted_at is null
     and (
       coalesce(p_view, 'my') = 'my'
       and (
         account.visibility = 'family'
         or account.owner_user_id = (select auth.uid())
       )
       or coalesce(p_view, 'my') = 'family'
       and account.visibility = 'family'
     );
$$;

-- Transfer matching is also a Family/My surface. The original household-only
-- RPC is retained for old clients, but its replacement refuses to use a
-- Private account as either side of a suggestion unless the caller owns it.
create or replace function public.transfer_candidates(
  p_transaction_id uuid
)
returns table (
  id uuid,
  account_id uuid,
  account_name text,
  date date,
  amount_cents bigint,
  currency char(3),
  description text,
  days_apart integer
)
language plpgsql
stable
set search_path = public
as $$
declare
  source_transaction public.transactions%rowtype;
begin
  select transaction.*
    into source_transaction
    from public.transactions transaction
    join public.accounts account on account.id = transaction.account_id
   where transaction.id = p_transaction_id
     and transaction.household_id in (select public.current_household_ids())
     and (account.visibility = 'family' or account.owner_user_id = auth.uid())
     and transaction.deleted_at is null
     and not transaction.is_hidden
     and not transaction.is_pending
     and transaction.parent_id is null
     and not transaction.has_splits
     and transaction.transfer_pair_id is null
     and transaction.amount_cents <> 0
     and account.deleted_at is null;

  if not found then
    return;
  end if;

  return query
  select
    candidate.id,
    candidate.account_id,
    account.name,
    candidate.date,
    candidate.amount_cents,
    candidate.currency,
    candidate.description,
    abs(candidate.date - source_transaction.date)
  from public.transactions candidate
  join public.accounts account on account.id = candidate.account_id
  where candidate.household_id = source_transaction.household_id
    and candidate.id <> source_transaction.id
    and candidate.account_id <> source_transaction.account_id
    and (account.visibility = 'family' or account.owner_user_id = auth.uid())
    and candidate.deleted_at is null
    and not candidate.is_hidden
    and not candidate.is_pending
    and candidate.parent_id is null
    and not candidate.has_splits
    and candidate.transfer_pair_id is null
    and candidate.currency = source_transaction.currency
    and candidate.amount_cents = -source_transaction.amount_cents
    and abs(candidate.date - source_transaction.date) <= 7
    and account.deleted_at is null
  order by
    abs(candidate.date - source_transaction.date),
    candidate.date desc,
    candidate.created_at desc,
    candidate.id
  limit 10;
end;
$$;

create or replace function public.link_transfer_pair(
  p_transaction_id uuid,
  p_counterpart_id uuid
)
returns void
language plpgsql
set search_path = public
as $$
declare
  source_transaction public.transactions%rowtype;
  counterpart public.transactions%rowtype;
  locked_transaction_count integer;
begin
  if p_transaction_id = p_counterpart_id then
    raise exception 'Choose two different transactions' using errcode = '22023';
  end if;

  perform 1
    from public.transactions transaction
   where transaction.id in (p_transaction_id, p_counterpart_id)
     and transaction.household_id in (select public.current_household_ids())
     and exists (
       select 1 from public.accounts account
        where account.id = transaction.account_id
          and account.deleted_at is null
          and (account.visibility = 'family' or account.owner_user_id = auth.uid())
     )
   order by transaction.id
   for update;

  get diagnostics locked_transaction_count = row_count;
  if locked_transaction_count <> 2 then
    raise exception 'Transaction not found' using errcode = 'P0002';
  end if;

  select transaction.*
    into source_transaction
    from public.transactions transaction
   where transaction.id = p_transaction_id;
  select transaction.*
    into counterpart
    from public.transactions transaction
   where transaction.id = p_counterpart_id;

  if source_transaction.id is null or counterpart.id is null then
    raise exception 'Transaction not found' using errcode = 'P0002';
  end if;

  if source_transaction.household_id <> counterpart.household_id
     or source_transaction.account_id = counterpart.account_id
     or source_transaction.currency <> counterpart.currency
     or source_transaction.amount_cents <> -counterpart.amount_cents
     or abs(source_transaction.date - counterpart.date) > 7
     or source_transaction.deleted_at is not null
     or counterpart.deleted_at is not null
     or source_transaction.is_hidden
     or counterpart.is_hidden
     or source_transaction.is_pending
     or counterpart.is_pending
     or source_transaction.parent_id is not null
     or counterpart.parent_id is not null
     or source_transaction.has_splits
     or counterpart.has_splits then
    raise exception 'These transactions are not a valid transfer pair'
      using errcode = '22023';
  end if;

  if source_transaction.transfer_pair_id = counterpart.id
     and counterpart.transfer_pair_id = source_transaction.id then
    return;
  end if;
  if source_transaction.transfer_pair_id is not null
     or counterpart.transfer_pair_id is not null then
    raise exception 'One of these transactions is already linked'
      using errcode = '23505';
  end if;

  update public.transactions
     set transfer_pair_id = case
       when id = source_transaction.id then counterpart.id
       else source_transaction.id
     end
   where id in (source_transaction.id, counterpart.id);
end;
$$;

create or replace function public.unlink_transfer_pair(
  p_transaction_id uuid
)
returns void
language plpgsql
set search_path = public
as $$
declare
  source_transaction public.transactions%rowtype;
begin
  select transaction.*
    into source_transaction
    from public.transactions transaction
   where transaction.id = p_transaction_id
     and transaction.household_id in (select public.current_household_ids())
     and exists (
       select 1 from public.accounts account
        where account.id = transaction.account_id
          and account.deleted_at is null
          and (account.visibility = 'family' or account.owner_user_id = auth.uid())
     )
   for update;

  if source_transaction.id is null then
    raise exception 'Transaction not found' using errcode = 'P0002';
  end if;
  if source_transaction.transfer_pair_id is null then
    return;
  end if;

  perform 1
    from public.transactions
   where id = source_transaction.transfer_pair_id
   for update;

  update public.transactions
     set transfer_pair_id = null
   where id in (source_transaction.id, source_transaction.transfer_pair_id)
     and household_id = source_transaction.household_id;
end;
$$;

revoke all on function public.transfer_candidates(uuid) from public;
grant execute on function public.transfer_candidates(uuid) to authenticated;
revoke all on function public.link_transfer_pair(uuid, uuid) from public;
grant execute on function public.link_transfer_pair(uuid, uuid) to authenticated;
revoke all on function public.unlink_transfer_pair(uuid) from public;
grant execute on function public.unlink_transfer_pair(uuid) to authenticated;

revoke all on function public.current_view_account_ids(text) from public;
grant execute on function public.current_view_account_ids(text) to authenticated;

create or replace function public.net_worth_series(
  p_start date,
  p_end date,
  p_view text
)
returns table (
  day               date,
  assets_cents      bigint,
  liabilities_cents bigint,
  net_cents         bigint
)
language sql
stable
set search_path = public
as $$
  with acct as (
    select a.id, a.is_asset
      from public.accounts as a
     where a.id in (select public.current_view_account_ids(p_view))
       and a.include_in_net_worth
  ),
  bounds as (
    select min(ab.date) as first_snapshot
      from public.account_balances as ab
      join acct on acct.id = ab.account_id
  ),
  days as (
    select generate_series(
      greatest(p_start, bounds.first_snapshot),
      p_end,
      interval '1 day'
    )::date as d
      from bounds
     where bounds.first_snapshot is not null
       and greatest(p_start, bounds.first_snapshot) <= p_end
  )
  select
    days.d,
    coalesce(sum(balance.balance_cents) filter (where acct.is_asset), 0)::bigint,
    coalesce(sum(balance.balance_cents) filter (where not acct.is_asset), 0)::bigint,
    coalesce(sum(balance.balance_cents), 0)::bigint
  from days
  cross join acct
  left join lateral (
    select ab.balance_cents
      from public.account_balances as ab
     where ab.account_id = acct.id
       and ab.date <= days.d
     order by ab.date desc
     limit 1
  ) as balance on true
  group by days.d
  order by days.d;
$$;

revoke all on function public.net_worth_series(date, date, text) from public;
grant execute on function public.net_worth_series(date, date, text) to authenticated;

create or replace function public.financial_chart_series(
  p_start date,
  p_end date,
  p_view text
)
returns table (
  day                date,
  assets_cents       bigint,
  liabilities_cents  bigint,
  cash_cents         bigint,
  net_cents          bigint,
  cash_flow_cents    bigint
)
language sql
stable
set search_path = public
as $$
  with acct as (
    select a.id, a.type, a.is_asset
      from public.accounts as a
     where a.id in (select public.current_view_account_ids(p_view))
       and a.include_in_net_worth
  ),
  balance_bounds as (
    select min(ab.date) as first_snapshot
      from public.account_balances as ab
      join acct on acct.id = ab.account_id
  ),
  days as (
    select generate_series(p_start, p_end, interval '1 day')::date as d
     where p_start <= p_end
  ),
  balances as (
    select
      days.d,
      coalesce(sum(balance.balance_cents) filter (where acct.is_asset), 0)::bigint as assets_cents,
      coalesce(sum(balance.balance_cents) filter (where not acct.is_asset), 0)::bigint as liabilities_cents,
      coalesce(sum(balance.balance_cents) filter (where acct.type = 'depository' and acct.is_asset), 0)::bigint as cash_cents,
      coalesce(sum(balance.balance_cents), 0)::bigint as net_cents
    from days
    cross join balance_bounds
    cross join acct
    left join lateral (
      select ab.balance_cents
        from public.account_balances as ab
       where ab.account_id = acct.id
         and ab.date <= days.d
       order by ab.date desc
       limit 1
    ) as balance on true
    where balance_bounds.first_snapshot is not null
      and days.d >= balance_bounds.first_snapshot
    group by days.d
  ),
  cash_flow as (
    select
      transaction.date as d,
      sum(transaction.amount_cents)::bigint as cash_flow_cents
    from public.transactions as transaction
    join acct on acct.id = transaction.account_id
    left join public.categories as category on category.id = transaction.category_id
    left join public.category_groups as group_row on group_row.id = category.group_id
    where transaction.date between p_start and p_end
      and not transaction.is_hidden
      and not transaction.is_pending
      and not transaction.has_splits
      and transaction.transfer_pair_id is null
      and group_row.type is distinct from 'transfer'
    group by transaction.date
  )
  select
    days.d,
    balances.assets_cents,
    balances.liabilities_cents,
    balances.cash_cents,
    balances.net_cents,
    coalesce(cash_flow.cash_flow_cents, 0)::bigint
  from days
  left join balances on balances.d = days.d
  left join cash_flow on cash_flow.d = days.d
  order by days.d;
$$;

revoke all on function public.financial_chart_series(date, date, text) from public;
grant execute on function public.financial_chart_series(date, date, text) to authenticated;
