-- Keep each dated manual price, and record a dated quantity only when entered.
-- The latest quote continues to live on investment_holdings for existing readers.
create table public.investment_holding_prices (
  id                 uuid primary key default gen_random_uuid(),
  holding_id         uuid not null references public.investment_holdings(id) on delete cascade,
  price_as_of        date not null check (isfinite(price_as_of) and price_as_of between '0001-01-01' and '9999-12-31'),
  currency           char(3) not null check (currency ~ '^[A-Z]{3}$'),
  unit_price_micros  bigint not null check (unit_price_micros between 0 and 9007199254740991),
  quantity_micros    bigint check (quantity_micros between 1 and 9007199254740991),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  unique (holding_id, price_as_of),
  check (round(quantity_micros::numeric * unit_price_micros / 10000000000) <= 9007199254740991)
);

-- An existing holding establishes one dated price. Its quantity describes the
-- current position and does not establish what was owned on that price date.
insert into public.investment_holding_prices (holding_id, price_as_of, currency, unit_price_micros)
select id, price_as_of, currency, unit_price_micros from public.investment_holdings;

alter table public.investment_holding_prices enable row level security;
create policy investment_holding_prices_visible_holding on public.investment_holding_prices
  for select to authenticated
  using (exists (
    select 1 from public.investment_holdings h
    where h.id = investment_holding_prices.holding_id
  ));
create policy financial_mfa_gate on public.investment_holding_prices as restrictive for all to authenticated
  using ((select public.financial_mfa_authorized()))
  with check ((select public.financial_mfa_authorized()));

revoke all on public.investment_holding_prices from public, anon, authenticated;
grant select on public.investment_holding_prices to authenticated;

-- Existing holding writes already authorize access to the position and price.
create function public.record_investment_holding_price()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    if new.price_as_of < old.price_as_of then
      raise exception 'Use Price history to record a price dated before the latest price.' using errcode = '22023';
    end if;
    if new.price_as_of = old.price_as_of and new.unit_price_micros = old.unit_price_micros then
      return new;
    end if;
  end if;

  insert into public.investment_holding_prices as quote (holding_id, price_as_of, currency, unit_price_micros)
  values (new.id, new.price_as_of, new.currency, new.unit_price_micros)
  on conflict (holding_id, price_as_of) do update
    set unit_price_micros = excluded.unit_price_micros,
        updated_at = greatest(clock_timestamp(), quote.updated_at + interval '1 microsecond')
    where quote.unit_price_micros is distinct from excluded.unit_price_micros;
  return new;
end;
$$;

revoke all on function public.record_investment_holding_price() from public, anon, authenticated;

create trigger investment_holdings_record_price
after insert or update of price_as_of, unit_price_micros on public.investment_holdings
for each row execute function public.record_investment_holding_price();

create function public.save_investment_holding_price(
  p_holding_id uuid, p_price_as_of date, p_unit_price_micros bigint,
  p_quantity_micros bigint default null, p_expected_updated_at timestamptz default null
)
returns setof public.investment_holding_prices
language plpgsql security definer
set search_path = ''
as $$
declare
  viewer uuid := auth.uid();
  holding record;
  quote public.investment_holding_prices%rowtype;
begin
  if viewer is null or not public.financial_mfa_authorized() then
    raise exception 'Verify your authenticator to update a holding price.' using errcode = '42501';
  end if;

  -- Lock the position first. The regular holding editor uses this same row.
  select h.id, h.price_as_of, h.unit_price_micros, h.currency, household.timezone into holding
  from public.investment_holdings h
  join public.accounts a on a.id = h.account_id
  join public.households household on household.id = a.household_id
  where h.id = p_holding_id and a.owner_user_id = viewer and a.type = 'investment'
    and a.deleted_at is null and not a.is_hidden
    and a.id in (select public.current_visible_account_ids())
  for update of h for share of a;
  if not found then
    raise exception 'The investment holding is unavailable.' using errcode = '42501';
  end if;

  if p_price_as_of is null or not isfinite(p_price_as_of)
    or p_price_as_of < '0001-01-01' or p_price_as_of > '9999-12-31'
    or p_price_as_of > (now() at time zone holding.timezone)::date then
    raise exception 'Use today or an earlier date for the price.' using errcode = '22023';
  end if;

  select * into quote from public.investment_holding_prices
    where holding_id = p_holding_id and price_as_of = p_price_as_of;

  if found then
    -- A retry that requests the already-saved values can safely succeed.
    if quote.unit_price_micros = p_unit_price_micros and quote.quantity_micros is not distinct from p_quantity_micros then
      return next quote;
      return;
    end if;
    if quote.updated_at is distinct from p_expected_updated_at then
      raise exception 'A price already exists or changed for this date. Reopen it from the history.' using errcode = '40001';
    end if;
    update public.investment_holding_prices
       set unit_price_micros = p_unit_price_micros, quantity_micros = p_quantity_micros,
           updated_at = greatest(clock_timestamp(), quote.updated_at + interval '1 microsecond')
     where id = quote.id
    returning * into quote;
  else
    if p_expected_updated_at is not null then
      raise exception 'This price changed. Reload the price history.' using errcode = '40001';
    end if;
    insert into public.investment_holding_prices (holding_id, price_as_of, currency, unit_price_micros, quantity_micros)
    values (holding.id, p_price_as_of, holding.currency, p_unit_price_micros, p_quantity_micros)
    returning * into quote;
  end if;

  -- Historical corrections leave today's holding untouched. Newer prices
  -- update the existing current-price fields in the same transaction.
  if p_price_as_of > holding.price_as_of
    or (p_price_as_of = holding.price_as_of and p_unit_price_micros is distinct from holding.unit_price_micros) then
    update public.investment_holdings
       set price_as_of = p_price_as_of, unit_price_micros = p_unit_price_micros
     where id = holding.id;
  end if;

  return next quote;
end;
$$;

revoke all on function public.save_investment_holding_price(uuid, date, bigint, bigint, timestamptz)
  from public, anon, authenticated;
grant execute on function public.save_investment_holding_price(uuid, date, bigint, bigint, timestamptz)
  to authenticated;
