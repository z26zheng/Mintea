alter table public.property_details
  add column rentcast_consent_at timestamptz,
  add constraint property_details_same_household
    foreign key (account_id, household_id) references public.accounts (id, household_id)
    on delete cascade not valid;

alter table public.accounts
  add column property_create_request_id text,
  add column property_create_fingerprint bytea;

create unique index accounts_property_create_request
  on public.accounts (household_id, owner_user_id, property_create_request_id)
  where property_create_request_id is not null;

-- Old RentCast valuations retain their provenance, but require fresh consent
-- before a subsequent automatic refresh sends an address.
drop policy property_details_rw on public.property_details;
create policy property_details_read on public.property_details
  for select to authenticated using (
    account_id in (select public.current_visible_account_ids())
    and exists (select 1 from public.accounts a where a.id = account_id and a.household_id = property_details.household_id)
  );
revoke insert, update, delete on public.property_details from authenticated;

-- A legacy client could create the account and fail before saving its details.
-- Recover its existing manual value without inventing an address or consent.
with recovered as (
  insert into public.property_details (account_id, household_id, address_line, last_valuation_cents)
  select a.id, a.household_id, '', a.current_balance_cents
  from public.accounts a
  where a.type = 'real_estate' and a.is_manual and a.is_asset and a.plaid_item_id is null and a.deleted_at is null
  on conflict (account_id) do nothing
  returning account_id, household_id, last_valuation_cents
)
insert into public.account_balances (household_id, account_id, date, balance_cents)
select p.household_id, p.account_id, (statement_timestamp() at time zone h.timezone)::date, p.last_valuation_cents
from recovered p join public.households h on h.id = p.household_id
where not exists (select 1 from public.account_balances b where b.account_id = p.account_id)
on conflict (account_id, date) do nothing;

create function public.guard_property_account()
returns trigger language plpgsql set search_path = '' as $$
begin
  if current_user <> 'authenticated' then return new; end if;
  if tg_op = 'INSERT' then
    if new.type = 'real_estate' or new.property_create_request_id is not null or new.property_create_fingerprint is not null then
      raise exception 'Create properties from the property editor' using errcode = '42501';
    end if;
    return new;
  end if;
  if new.property_create_request_id is distinct from old.property_create_request_id
     or new.property_create_fingerprint is distinct from old.property_create_fingerprint
     or ((old.type = 'real_estate' or new.type = 'real_estate') and (
       old.type is distinct from new.type or old.current_balance_cents is distinct from new.current_balance_cents
       or old.currency is distinct from new.currency or old.is_asset is distinct from new.is_asset
       or old.is_manual is distinct from new.is_manual or old.plaid_item_id is distinct from new.plaid_item_id
       or old.household_id is distinct from new.household_id or old.owner_user_id is distinct from new.owner_user_id
     )) then
    raise exception 'Change property values from the property editor' using errcode = '42501';
  end if;
  if old.type = 'real_estate' and old.owner_user_id is distinct from auth.uid() and (
      new.visibility is distinct from old.visibility or new.name is distinct from old.name
  ) then
    raise exception 'Only the property owner can change its name or sharing' using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger accounts_protect_property
before insert or update on public.accounts
for each row execute function public.guard_property_account();

create function public.guard_property_snapshot()
returns trigger language plpgsql set search_path = '' as $$
declare
  ids uuid[] := '{}';
begin
  if tg_op <> 'DELETE' then ids := array_append(ids, new.account_id); end if;
  if tg_op <> 'INSERT' then ids := array_append(ids, old.account_id); end if;
  if current_user = 'authenticated' and exists (
    select 1 from public.accounts where id = any(ids) and type = 'real_estate'
  ) then
    raise exception 'Property snapshots are saved with their valuation' using errcode = '42501';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;

create trigger account_balances_protect_property
before insert or update or delete on public.account_balances
for each row execute function public.guard_property_snapshot();

create function public.create_property_account(p_household_id uuid, p_request_id text, p_details jsonb)
returns table (account jsonb, property jsonb)
language plpgsql security definer set search_path = '' as $$
declare
  caller_id uuid := auth.uid();
  reporting_today date;
  target public.accounts%rowtype;
  details public.property_details%rowtype;
  request_hash bytea;
  property_name text := nullif(btrim(p_details->>'name'), '');
  street text := nullif(btrim(p_details->>'address_line'), '');
  locality text := nullif(btrim(p_details->>'city'), '');
  region text := upper(btrim(p_details->>'state'));
  postal text := btrim(p_details->>'postal_code');
  account_visibility text := p_details->>'visibility';
  dwelling_type text := p_details->>'property_type';
  beds numeric := (p_details->>'bedrooms')::numeric;
  baths numeric := (p_details->>'bathrooms')::numeric;
  area numeric := (p_details->>'square_footage')::numeric;
  property_value numeric := (p_details->>'value_cents')::numeric;
  purchase_price numeric := (p_details->>'purchase_price_cents')::numeric;
  purchase_day date := (p_details->>'purchase_date')::date;
  estimate jsonb := p_details->'estimate';
  estimate_low numeric := (estimate->>'low_cents')::numeric;
  estimate_high numeric := (estimate->>'high_cents')::numeric;
  monthly boolean := coalesce((p_details->>'monthly')::boolean, false);
begin
  select (statement_timestamp() at time zone h.timezone)::date into reporting_today
  from public.households h
  join public.profiles p on p.household_id = h.id and p.id = caller_id
  join public.household_members m on m.household_id = h.id and m.user_id = caller_id
  where h.id = p_household_id
  for share of h, p for key share of m;
  if not found then raise exception 'Could not verify this household' using errcode = '42501'; end if;

  if p_request_id is null or p_request_id !~ '^[A-Za-z0-9-]{16,96}$'
      or property_name is null or char_length(property_name) > 100
      or street is null or char_length(street) > 180 or locality is null or char_length(locality) > 100
      or region is null or not region = any(string_to_array(
        'AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY AS GU MP PR VI', ' '
      ))
      or postal is null or postal !~ '^[0-9]{5}(-[0-9]{4})?$'
      or account_visibility is null or account_visibility not in ('private','family')
      or p_details->>'currency' is distinct from 'USD' then
    raise exception 'Enter a property name and a complete US address, with values in USD' using errcode = '22023';
  end if;
  if property_value is null or property_value not between 1 and 9007199254740991 or trunc(property_value) <> property_value
      or purchase_price not between 0 and 9007199254740991 or trunc(purchase_price) <> purchase_price
      or purchase_day not between date '1900-01-01' and reporting_today
      or (purchase_day is not null and (p_details->>'purchase_date') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$')
      or dwelling_type not in ('Single Family','Condo','Townhouse','Multi-Family','Manufactured','Apartment','Land')
      or beds not between 0 and 999.9 or trunc(beds, 1) <> beds
      or baths not between 0 and 999.9 or trunc(baths, 1) <> baths
      or area not between 1 and 2147483647 or trunc(area) <> area then
    raise exception 'Check the property value, purchase date, and optional property details' using errcode = '22023';
  end if;

  if jsonb_typeof(estimate) = 'null' then estimate := null; end if;
  if (monthly and estimate is null)
      or (estimate is not null and (
        jsonb_typeof(estimate) <> 'object' or property_value is distinct from (estimate->>'price_cents')::numeric
        or estimate_low < 0 or estimate_low > property_value or trunc(estimate_low) <> estimate_low
        or estimate_high < property_value or estimate_high > 9007199254740991 or trunc(estimate_high) <> estimate_high
      )) then
    raise exception 'Use a current RentCast estimate to enable monthly valuations' using errcode = '22023';
  end if;

  request_hash := sha256(convert_to(p_details::text, 'UTF8'));
  insert into public.accounts (household_id, owner_user_id, name, type, subtype, currency,
    current_balance_cents, is_asset, is_manual, visibility, property_create_request_id, property_create_fingerprint)
  values (p_household_id, caller_id, property_name, 'real_estate', dwelling_type, 'USD',
    property_value::bigint, true, true, account_visibility, p_request_id, request_hash)
  on conflict (household_id, owner_user_id, property_create_request_id) where property_create_request_id is not null do nothing
  returning * into target;

  if not found then
    select * into target from public.accounts a where a.household_id = p_household_id
      and a.owner_user_id = caller_id and a.property_create_request_id = p_request_id;
    if target.deleted_at is not null or target.property_create_fingerprint is distinct from request_hash then
      raise exception 'This form already created a property. Check Accounts before saving again.' using errcode = '23505';
    end if;
    select * into details from public.property_details p where p.account_id = target.id and p.household_id = target.household_id;
    return query select to_jsonb(target), to_jsonb(details);
    return;
  end if;

  insert into public.property_details (
    account_id, household_id, address_line, city, state, postal_code, property_type, bedrooms, bathrooms,
    square_footage, purchase_price_cents, purchase_date, valuation_source, last_valuation_cents,
    last_valuation_low_cents, last_valuation_high_cents, last_valued_at, rentcast_consent_at
  ) values (
    target.id, p_household_id, street, locality, region, postal, dwelling_type, beds, baths,
    area::integer, purchase_price::bigint, purchase_day, case when estimate is null then 'manual' else 'rentcast' end,
    property_value::bigint, estimate_low::bigint, estimate_high::bigint, statement_timestamp(),
    case when monthly then statement_timestamp() end
  ) returning * into details;

  if purchase_price is not null and purchase_day < reporting_today then
    insert into public.account_balances (household_id, account_id, date, balance_cents)
    values (p_household_id, target.id, purchase_day, purchase_price::bigint);
    insert into public.account_balances (household_id, account_id, date, balance_cents)
    select p_household_id, target.id, month::date,
      round(case when purchase_price = 0 then property_value * fraction
        else purchase_price * power(property_value / purchase_price, fraction) end)::bigint
    from generate_series(
      date_trunc('month', purchase_day::timestamp) + interval '1 month',
      reporting_today::timestamp, interval '1 month'
    ) monthly_point(month)
    cross join lateral (values ((month::date - purchase_day)::numeric / (reporting_today - purchase_day))) point(fraction)
    where month::date < reporting_today;
  end if;
  insert into public.account_balances (household_id, account_id, date, balance_cents)
  values (p_household_id, target.id, reporting_today, property_value::bigint);

  return query select to_jsonb(target), to_jsonb(details);
end;
$$;

-- Lock account and check the owner for every edit, including writes by the
-- valuation function after a provider response.
create function public.lock_owned_property(p_household_id uuid, p_account_id uuid, p_owner_id uuid)
returns public.accounts language plpgsql set search_path = '' as $$
declare
  target public.accounts%rowtype;
begin
  select a.* into target from public.accounts a
  join public.profiles p on p.id = p_owner_id and p.household_id = a.household_id
  join public.household_members m on m.user_id = p_owner_id and m.household_id = a.household_id
  where a.id = p_account_id and a.household_id = p_household_id and a.owner_user_id = p_owner_id
    and a.type = 'real_estate' and a.is_manual and a.is_asset and a.plaid_item_id is null and a.deleted_at is null
  for update of a for share of p for key share of m;
  if not found then raise exception 'Only the property owner can change its valuation' using errcode = '42501'; end if;
  return target;
end;
$$;

create function public.record_property_valuation(
  p_household_id uuid, p_account_id uuid, p_owner_id uuid, p_expected_updated_at timestamptz,
  p_value_cents bigint, p_source text, p_low_cents bigint, p_high_cents bigint,
  p_monthly boolean, p_bulk boolean
)
returns void language plpgsql set search_path = '' as $$
declare
  target public.accounts%rowtype;
  details public.property_details%rowtype;
  reporting_today date;
begin
  target := public.lock_owned_property(p_household_id, p_account_id, p_owner_id);
  select * into details from public.property_details p
   where p.account_id = target.id and p.household_id = target.household_id for update;
  if not found then raise exception 'Property details are unavailable' using errcode = 'P0002'; end if;

  if p_value_cents is null or p_value_cents not between 0 and 9007199254740991
      or not public.is_manual_account_currency(target.currency)
      or (p_source = 'rentcast' and (target.currency <> 'USD' or p_value_cents = 0))
      or p_low_cents < 0 or p_low_cents > p_value_cents
      or p_high_cents < p_value_cents or p_high_cents > 9007199254740991 then
    raise exception 'Enter a valid valuation in the account currency' using errcode = '22023';
  end if;

  if (p_expected_updated_at is not null and details.updated_at is distinct from p_expected_updated_at)
      or (p_bulk and details.rentcast_consent_at is null) then
    raise exception 'The property changed while you were editing. Reload it before saving.' using errcode = '40001';
  end if;

  update public.property_details
    set valuation_source = p_source, last_valuation_cents = p_value_cents,
        last_valuation_low_cents = p_low_cents, last_valuation_high_cents = p_high_cents,
        last_valued_at = statement_timestamp(), valuation_error = null,
        rentcast_consent_at = case when p_monthly then coalesce(rentcast_consent_at, statement_timestamp()) end
  where account_id = target.id and household_id = target.household_id;

  update public.accounts set current_balance_cents = p_value_cents where id = target.id;

  select (statement_timestamp() at time zone h.timezone)::date into reporting_today
    from public.households h where h.id = target.household_id;
  insert into public.account_balances (household_id, account_id, date, balance_cents)
  values (target.household_id, target.id, reporting_today, p_value_cents)
  on conflict (account_id, date) do update set balance_cents = excluded.balance_cents;
end;
$$;

create function public.save_manual_property_value(
  p_household_id uuid, p_account_id uuid, p_value_cents bigint, p_expected_updated_at timestamptz default null
)
returns void language sql security definer set search_path = '' as $$
  select public.record_property_valuation(p_household_id, p_account_id, auth.uid(), p_expected_updated_at,
    p_value_cents, 'manual', null, null, false, false);
$$;

create function public.save_rentcast_property_value(
  p_household_id uuid, p_account_id uuid, p_owner_id uuid, p_expected_updated_at timestamptz,
  p_value_cents bigint, p_low_cents bigint, p_high_cents bigint, p_monthly boolean, p_bulk boolean
)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_expected_updated_at is null or p_monthly is null or p_bulk is null then
    raise exception 'The valuation is missing its review details' using errcode = '22023';
  end if;
  perform public.record_property_valuation(p_household_id, p_account_id, p_owner_id, p_expected_updated_at,
    p_value_cents, 'rentcast', p_low_cents, p_high_cents, p_monthly, p_bulk);
end;
$$;

create function public.disable_property_auto_valuation(p_household_id uuid, p_account_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.lock_owned_property(p_household_id, p_account_id, auth.uid());
  update public.property_details set rentcast_consent_at = null
   where account_id = p_account_id and household_id = p_household_id and rentcast_consent_at is not null;
end;
$$;

revoke all on function public.lock_owned_property(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public.record_property_valuation(uuid, uuid, uuid, timestamptz, bigint, text, bigint, bigint, boolean, boolean) from public, anon, authenticated;
revoke all on function public.save_rentcast_property_value(uuid, uuid, uuid, timestamptz, bigint, bigint, bigint, boolean, boolean) from public, anon, authenticated;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.save_rentcast_property_value(uuid, uuid, uuid, timestamptz, bigint, bigint, bigint, boolean, boolean) to service_role;
  end if;
end;
$$;
revoke all on function public.create_property_account(uuid, text, jsonb) from public, anon;
revoke all on function public.save_manual_property_value(uuid, uuid, bigint, timestamptz) from public, anon;
revoke all on function public.disable_property_auto_valuation(uuid, uuid) from public, anon;
grant execute on function public.create_property_account(uuid, text, jsonb) to authenticated;
grant execute on function public.save_manual_property_value(uuid, uuid, bigint, timestamptz) to authenticated;
grant execute on function public.disable_property_auto_valuation(uuid, uuid) to authenticated;
