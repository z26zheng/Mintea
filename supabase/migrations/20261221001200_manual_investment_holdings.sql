-- Manual positions describe existing investment accounts. They never write a
-- balance snapshot or change the account's contribution to net worth.
create table public.investment_holdings (
  id                 uuid primary key default gen_random_uuid(),
  account_id         uuid not null references public.accounts(id) on delete cascade,
  create_request_id  text not null check (create_request_id ~ '^[a-zA-Z0-9-]{16,96}$'),
  name               text not null check (char_length(btrim(name)) between 1 and 80),
  ticker             text check (ticker ~ '^[A-Z0-9][A-Z0-9.:/-]{0,15}$'),
  asset_class        text not null check (asset_class in ('stock', 'fund', 'bond', 'cash', 'crypto', 'other')),
  currency           char(3) not null check (currency ~ '^[A-Z]{3}$'),
  quantity_micros    bigint not null check (quantity_micros between 1 and 9007199254740991),
  unit_price_micros  bigint not null check (unit_price_micros between 0 and 9007199254740991),
  price_as_of        date not null check (isfinite(price_as_of) and price_as_of between '0001-01-01' and '9999-12-31'),
  cost_basis_cents   bigint check (cost_basis_cents between 0 and 9007199254740991),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  unique (account_id, create_request_id),
  check (round(quantity_micros::numeric * unit_price_micros / 10000000000) <= 9007199254740991)
);

create function public.validate_investment_holding()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  account_currency char(3);
  reporting_timezone text;
begin
  select a.currency, h.timezone
    into account_currency, reporting_timezone
  from public.accounts a
  join public.households h on h.id = a.household_id
  where a.id = new.account_id and a.type = 'investment' and a.deleted_at is null and not a.is_hidden
  for share of a;

  if not found then
    raise exception 'The investment account is unavailable.' using errcode = '22023';
  end if;

  if new.price_as_of > (now() at time zone reporting_timezone)::date then
    raise exception 'Use today or an earlier date for the price.' using errcode = '22023';
  end if;

  if tg_op = 'INSERT' then
    new.currency := upper(account_currency);
  elsif new.account_id is distinct from old.account_id or new.currency is distinct from old.currency then
    raise exception 'The account and original price currency cannot be changed.' using errcode = '22023';
  end if;

  new.name := btrim(new.name);
  new.ticker := nullif(upper(btrim(new.ticker)), '');
  return new;
end;
$$;

create trigger investment_holdings_validate
before insert or update on public.investment_holdings
for each row execute function public.validate_investment_holding();

create trigger investment_holdings_updated_at
before update on public.investment_holdings
for each row execute function public.set_updated_at();

alter table public.investment_holdings enable row level security;

create policy investment_holdings_visible_account on public.investment_holdings
for select to authenticated
using (
  account_id in (select public.current_visible_account_ids())
  and exists (select 1 from public.accounts a where a.id = investment_holdings.account_id and a.type = 'investment' and not a.is_hidden)
);

create policy investment_holdings_owner on public.investment_holdings
for all to authenticated
using (
  account_id in (select public.current_visible_account_ids())
  and exists (
    select 1 from public.accounts a
    where a.id = investment_holdings.account_id and a.type = 'investment' and not a.is_hidden and a.owner_user_id = (select auth.uid())
  )
)
with check (
  account_id in (select public.current_visible_account_ids())
  and exists (
    select 1 from public.accounts a
    where a.id = investment_holdings.account_id and a.type = 'investment' and not a.is_hidden and a.owner_user_id = (select auth.uid())
  )
);

revoke all on public.investment_holdings from public, anon, authenticated;
revoke all on function public.validate_investment_holding() from public, anon;
grant select, delete on public.investment_holdings to authenticated;
grant insert (account_id, create_request_id, name, ticker, asset_class, quantity_micros, unit_price_micros, price_as_of, cost_basis_cents)
  on public.investment_holdings to authenticated;
grant update (name, ticker, asset_class, quantity_micros, unit_price_micros, price_as_of, cost_basis_cents)
  on public.investment_holdings to authenticated;
