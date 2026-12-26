-- External flows describe money moving across one investment account boundary.
-- Journal writes never create ledger transactions, balances or position prices.
alter table public.account_balances add column investment_currency char(3)
  check (investment_currency ~ '^[A-Z]{3}$');

-- Existing manual balances have always used the account's immutable currency.
-- Linked historical values have no independent currency provenance.
update public.account_balances b set investment_currency = upper(a.currency)
from public.accounts a where a.id = b.account_id and a.household_id = b.household_id
  and a.type = 'investment' and a.is_manual and upper(a.currency) ~ '^[A-Z]{3}$';

create function public.stamp_investment_balance_currency()
returns trigger language plpgsql set search_path = '' as $$
declare
  account_currency text;
  manual boolean;
  observed_day date;
begin
  select upper(a.currency), a.is_manual, (now() at time zone h.timezone)::date
    into account_currency, manual, observed_day
  from public.accounts a join public.households h on h.id = a.household_id
  where a.id = new.account_id and a.household_id = new.household_id and a.type = 'investment';
  if tg_op = 'UPDATE' and (new.account_id, new.household_id, new.date, new.balance_cents)
      is not distinct from (old.account_id, old.household_id, old.date, old.balance_cents) then
    new.investment_currency := old.investment_currency;
  elsif account_currency ~ '^[A-Z]{3}$' and (manual or new.date = observed_day) then
    new.investment_currency := account_currency;
  else
    new.investment_currency := null;
  end if;
  return new;
end;
$$;
create trigger account_balances_investment_currency
before insert or update of account_id, household_id, date, balance_cents, investment_currency on public.account_balances
for each row execute function public.stamp_investment_balance_currency();
revoke all on function public.stamp_investment_balance_currency() from public, anon, authenticated;

create table public.investment_cash_flows (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.accounts(id) on delete cascade,
  create_request_id text not null check (create_request_id ~ '^[a-zA-Z0-9-]{16,96}$'),
  flow_date date not null check (flow_date between '0001-01-01' and '9999-12-31'),
  direction text not null check (direction in ('deposit', 'withdrawal')),
  currency char(3) not null check (currency ~ '^[A-Z]{3}$'),
  amount_cents bigint not null check (amount_cents between 1 and 9007199254740991),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (account_id, create_request_id),
  unique (account_id, flow_date, direction)
);

create function public.validate_investment_cash_flow()
returns trigger language plpgsql set search_path = '' as $$
declare
  account_currency text;
  reporting_timezone text;
begin
  select upper(a.currency), h.timezone into account_currency, reporting_timezone
  from public.accounts a join public.households h on h.id = a.household_id
  where a.id = new.account_id and a.type = 'investment' and a.is_asset and not a.is_hidden
    and a.deleted_at is null and a.merged_into_account_id is null
    and a.owner_user_id = (select auth.uid())
    and a.household_id in (select public.current_household_ids())
  for share of a;
  if not found then raise exception 'The investment account is unavailable.' using errcode = '42501'; end if;
  if new.flow_date > (now() at time zone reporting_timezone)::date then
    raise exception 'Enter today or an earlier date for the cash flow.' using errcode = '22023';
  end if;
  if tg_op = 'UPDATE' and (new.account_id, new.currency, new.create_request_id) is distinct from (old.account_id, old.currency, old.create_request_id) then
    raise exception 'A cash flow keeps its original account and currency.' using errcode = '22023';
  end if;
  if tg_op = 'INSERT' and new.currency is distinct from account_currency then
    raise exception 'The account currency changed. Reopen its cash-flow journal.' using errcode = '40001';
  end if;
  return new;
end;
$$;

create trigger investment_cash_flows_validate before insert or update on public.investment_cash_flows
for each row execute function public.validate_investment_cash_flow();
create trigger investment_cash_flows_updated_at before update on public.investment_cash_flows
for each row execute function public.set_updated_at();

alter table public.investment_cash_flows enable row level security;
create policy investment_cash_flows_visible on public.investment_cash_flows for select to authenticated using (
  account_id in (select public.current_visible_account_ids()) and exists (
    select 1 from public.accounts a where a.id = investment_cash_flows.account_id and a.type = 'investment'
      and a.is_asset and not a.is_hidden and a.merged_into_account_id is null
  )
);
create policy investment_cash_flows_owned on public.investment_cash_flows for all to authenticated using (
  account_id in (select public.current_visible_account_ids()) and exists (
    select 1 from public.accounts a where a.id = investment_cash_flows.account_id and a.type = 'investment' and a.is_asset
      and not a.is_hidden and a.merged_into_account_id is null and a.owner_user_id = (select auth.uid())
  )
) with check (
  account_id in (select public.current_visible_account_ids()) and exists (
    select 1 from public.accounts a where a.id = investment_cash_flows.account_id and a.type = 'investment' and a.is_asset
      and not a.is_hidden and a.merged_into_account_id is null and a.owner_user_id = (select auth.uid())
  )
);
create policy financial_mfa_gate on public.investment_cash_flows as restrictive for all to authenticated
using ((select public.financial_mfa_authorized())) with check ((select public.financial_mfa_authorized()));
revoke all on public.investment_cash_flows from public, anon, authenticated;
revoke all on function public.validate_investment_cash_flow() from public, anon, authenticated;
grant select, delete on public.investment_cash_flows to authenticated;
grant insert (account_id, create_request_id, flow_date, direction, currency, amount_cents) on public.investment_cash_flows to authenticated;
grant update (flow_date, direction, amount_cents) on public.investment_cash_flows to authenticated;
