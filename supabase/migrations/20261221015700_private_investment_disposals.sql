-- Statement-backed sale records are independent of positions and their lots.
-- A frozen account name and currency keep a sale legible after a rename or currency change.
create table public.investment_disposals (
  id uuid primary key,
  account_id uuid not null references public.accounts(id) on delete cascade,
  owner_user_id uuid not null references auth.users(id) on delete cascade,
  account_name text not null,
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  trade_date date not null check (trade_date between date '0001-01-01' and date '9999-12-31'),
  security_name text not null check (char_length(btrim(security_name)) between 1 and 80),
  ticker text check (ticker ~ '^[A-Z0-9][A-Z0-9.:/-]{0,15}$'),
  quantity_micros bigint not null check (quantity_micros between 1 and 9007199254740991),
  gross_proceeds_cents bigint not null check (gross_proceeds_cents between 0 and 9007199254740991),
  selling_fees_cents bigint not null check (selling_fees_cents between 0 and 9007199254740991),
  cost_basis_cents bigint check (cost_basis_cents between 0 and 9007199254740991),
  revision integer not null default 1 check (revision > 0),
  voided_at timestamptz,
  created_at timestamptz not null default statement_timestamp(),
  updated_at timestamptz not null default statement_timestamp()
);
create index investment_disposals_owner_page on public.investment_disposals (owner_user_id, id);
create index investment_disposals_account on public.investment_disposals (account_id);

alter table public.investment_disposals enable row level security;
create policy financial_mfa_gate on public.investment_disposals as restrictive for all to authenticated
  using ((select public.financial_mfa_authorized())) with check ((select public.financial_mfa_authorized()));
-- The reviewed RPCs are the only client entry points, including for the archive.
revoke all on public.investment_disposals from public, anon, authenticated;

create function public.list_investment_disposals(p_household_id uuid, p_account_id uuid, p_after_id uuid, p_limit integer)
returns setof public.investment_disposals language plpgsql stable security definer set search_path = '' as $$
declare
  viewer uuid := auth.uid();
begin
  if viewer is null or not coalesce(public.financial_mfa_authorized(), false)
      or p_household_id is null or not exists (
        select 1 from public.profiles profile
        join public.household_members member on member.user_id = profile.id and member.household_id = profile.household_id
        where profile.id = viewer and profile.household_id = p_household_id
      ) then
    raise exception 'Verify your current investment workspace.' using errcode = '42501';
  end if;
  if p_limit is null or p_limit not between 1 and 500 then
    raise exception 'Choose a page size between 1 and 500.' using errcode = '22023';
  end if;

  return query select disposal.*
    from public.investment_disposals disposal
    join public.accounts account on account.id = disposal.account_id
    where disposal.owner_user_id = viewer and account.owner_user_id = viewer and account.household_id = p_household_id
      and (p_account_id is null or disposal.account_id = p_account_id)
      and (p_after_id is null or disposal.id > p_after_id)
    order by disposal.id limit p_limit;
end;
$$;

create function public.save_investment_disposal(
  p_household_id uuid, p_account_id uuid, p_account_updated_at timestamptz,
  p_id uuid, p_revision integer, p_currency text, p_trade_date date, p_security_name text, p_ticker text,
  p_quantity_micros bigint, p_gross_proceeds_cents bigint, p_selling_fees_cents bigint, p_cost_basis_cents bigint,
  p_void boolean
)
returns setof public.investment_disposals language plpgsql security definer set search_path = '' as $$
declare
  viewer uuid := auth.uid();
  target public.accounts%rowtype;
  saved public.investment_disposals%rowtype;
  reporting_today date;
  clean_name text := btrim(p_security_name);
  clean_ticker text := nullif(upper(btrim(p_ticker)), '');
begin
  if viewer is null or not coalesce(public.financial_mfa_authorized(), false) then
    raise exception 'Verify your current investment workspace.' using errcode = '42501';
  end if;
  perform 1 from public.profiles where id = viewer and household_id = p_household_id for share;
  if not found then raise exception 'Verify your current investment workspace.' using errcode = '42501'; end if;
  perform 1 from public.household_members where user_id = viewer and household_id = p_household_id for share;
  if not found then raise exception 'Verify your current investment workspace.' using errcode = '42501'; end if;

  select * into target from public.accounts account
    where account.id = p_account_id and account.household_id = p_household_id and account.owner_user_id = viewer
      and account.type = 'investment' and account.is_asset and not account.is_hidden
      and account.deleted_at is null and account.merged_into_account_id is null
    for update;
  if not found then raise exception 'This investment account is unavailable.' using errcode = '42501'; end if;
  if p_id is null or p_revision is null or p_revision < 0 or p_void is null then
    raise exception 'Review the sale before confirming.' using errcode = '22023';
  end if;

  select * into saved from public.investment_disposals
    where id = p_id and account_id = p_account_id and owner_user_id = viewer;

  -- Retry only the exact reviewed change. A voided sale cannot be recreated.
  if saved.id is not null and saved.revision - 1 = p_revision then
    if (p_void and saved.voided_at is not null) or (
      not p_void and saved.voided_at is null and
      (saved.currency, saved.trade_date, saved.security_name, saved.ticker, saved.quantity_micros,
       saved.gross_proceeds_cents, saved.selling_fees_cents, saved.cost_basis_cents) is not distinct from
      (p_currency, p_trade_date, clean_name, clean_ticker, p_quantity_micros,
       p_gross_proceeds_cents, p_selling_fees_cents, p_cost_basis_cents)
    ) then
      return next saved;
      return;
    end if;
  end if;
  if coalesce(saved.revision, 0) <> p_revision or saved.voided_at is not null or (p_void and saved.id is null) then
    raise exception 'This sale changed. Reopen the current record before saving.' using errcode = '40001';
  end if;
  if target.updated_at is distinct from p_account_updated_at then
    raise exception 'This account changed. Review the current account before saving.' using errcode = '40001';
  end if;

  if p_void then
    update public.investment_disposals set voided_at = statement_timestamp(),
      revision = revision + 1, updated_at = statement_timestamp() where id = p_id returning * into saved;
  else
    select (statement_timestamp() at time zone household.timezone)::date into strict reporting_today
      from public.households household where household.id = p_household_id;
    if p_currency is distinct from coalesce(saved.currency, target.currency::text)
        or p_trade_date is null or p_trade_date not between date '0001-01-01' and reporting_today
        or clean_name is null or char_length(clean_name) not between 1 and 80
        or (clean_ticker is not null and clean_ticker !~ '^[A-Z0-9][A-Z0-9.:/-]{0,15}$')
        or p_quantity_micros is null or p_quantity_micros not between 1 and 9007199254740991
        or p_gross_proceeds_cents is null or p_gross_proceeds_cents not between 0 and 9007199254740991
        or p_selling_fees_cents is null or p_selling_fees_cents not between 0 and 9007199254740991
        or (p_cost_basis_cents is not null and p_cost_basis_cents not between 0 and 9007199254740991) then
      raise exception 'Check the statement date, currency, security, quantity and amounts.' using errcode = '22023';
    end if;
    if saved.id is null then
      insert into public.investment_disposals (
        id, account_id, owner_user_id, account_name, currency, trade_date, security_name, ticker,
        quantity_micros, gross_proceeds_cents, selling_fees_cents, cost_basis_cents
      ) values (
        p_id, p_account_id, viewer, target.name, p_currency, p_trade_date, clean_name, clean_ticker,
        p_quantity_micros, p_gross_proceeds_cents, p_selling_fees_cents, p_cost_basis_cents
      ) on conflict (id) do nothing returning * into saved;
      if not found then raise exception 'This review has already been used. Start a new review.' using errcode = '40001'; end if;
    else
      update public.investment_disposals set
        trade_date = p_trade_date, security_name = clean_name, ticker = clean_ticker, quantity_micros = p_quantity_micros,
        gross_proceeds_cents = p_gross_proceeds_cents, selling_fees_cents = p_selling_fees_cents, cost_basis_cents = p_cost_basis_cents,
        revision = revision + 1, updated_at = statement_timestamp()
        where id = p_id returning * into saved;
    end if;
  end if;
  return next saved;
end;
$$;

revoke all on function public.list_investment_disposals(uuid, uuid, uuid, integer),
  public.save_investment_disposal(uuid, uuid, timestamptz, uuid, integer, text, date, text, text, bigint, bigint, bigint, bigint, boolean)
  from public, anon, authenticated;
grant execute on function public.list_investment_disposals(uuid, uuid, uuid, integer),
  public.save_investment_disposal(uuid, uuid, timestamptz, uuid, integer, text, date, text, text, bigint, bigint, bigint, bigint, boolean)
  to authenticated;

do $$
begin
  if to_regrole('service_role') is not null then
    revoke all on public.investment_disposals from service_role;
    revoke all on function public.list_investment_disposals(uuid, uuid, uuid, integer),
      public.save_investment_disposal(uuid, uuid, timestamptz, uuid, integer, text, date, text, text, bigint, bigint, bigint, bigint, boolean)
      from service_role;
  end if;
end;
$$;
notify pgrst, 'reload schema';
