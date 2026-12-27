-- Private evidence of purchase costs for units still held. The holding,
-- account balance, prices, and gain calculation remain authoritative.
create table public.investment_open_lot_journals (
  holding_id uuid not null references public.investment_holdings(id) on delete cascade,
  owner_user_id uuid not null references auth.users(id) on delete cascade,
  revision integer not null check (revision > 0),
  reviewed_position jsonb check (jsonb_typeof(reviewed_position) = 'object'),
  lots jsonb not null check (jsonb_typeof(lots) = 'array' and jsonb_array_length(lots) <= 100),
  check ((reviewed_position is null) = (jsonb_array_length(lots) = 0)),
  primary key (holding_id, owner_user_id)
);
create index investment_open_lots_by_owner on public.investment_open_lot_journals (owner_user_id, holding_id);

alter table public.investment_open_lot_journals enable row level security;
create policy investment_open_lots_current_owner on public.investment_open_lot_journals
  for select to authenticated using (
    owner_user_id = (select auth.uid()) and exists (
      select 1 from public.investment_holdings holding
      join public.accounts account on account.id = holding.account_id
      join public.profiles profile on profile.id = (select auth.uid()) and profile.household_id = account.household_id
      join public.household_members member on member.user_id = profile.id and member.household_id = profile.household_id
      where holding.id = investment_open_lot_journals.holding_id and account.owner_user_id = profile.id
        and account.type = 'investment' and not account.is_hidden and account.deleted_at is null
        and account.merged_into_account_id is null
    )
  );
create policy financial_mfa_gate on public.investment_open_lot_journals
  as restrictive for all to authenticated
  using ((select public.financial_mfa_authorized()))
  with check ((select public.financial_mfa_authorized()));

revoke all on public.investment_open_lot_journals from public, anon, authenticated;
grant select on public.investment_open_lot_journals to authenticated;

create function public.save_investment_open_lots(
  p_household_id uuid, p_holding_id uuid, p_expected_holding_updated_at timestamptz,
  p_expected_revision integer, p_lots jsonb
)
returns setof public.investment_open_lot_journals
language plpgsql security definer
set search_path = ''
as $$
declare
  viewer uuid := (select auth.uid());
  position record;
  journal public.investment_open_lot_journals%rowtype;
  reviewed jsonb;
  normalized jsonb;
  lot jsonb;
  purchase_date date;
  lot_ids text[] := '{}';
  total_quantity numeric := 0;
  total_cost numeric := 0;
begin
  if viewer is null or not coalesce(public.financial_mfa_authorized(), false) then
    raise exception 'Verify your authenticator to edit purchase lots.' using errcode = '42501';
  end if;

  -- Take the same holding lock as price and position edits, and stabilize the
  -- account and membership so a visibility change cannot race a lot write.
  select holding.*, household.timezone into position
  from public.investment_holdings holding
  join public.accounts account on account.id = holding.account_id
  join public.profiles profile on profile.id = viewer and profile.household_id = account.household_id
  join public.household_members member on member.user_id = profile.id and member.household_id = profile.household_id
  join public.households household on household.id = account.household_id
  where holding.id = p_holding_id and household.id = p_household_id and account.owner_user_id = viewer
    and account.type = 'investment' and not account.is_hidden and account.deleted_at is null
    and account.merged_into_account_id is null
  for update of holding for share of account, profile, member, household;
  if not found or not coalesce(public.financial_mfa_authorized(), false) then
    raise exception 'The investment holding is unavailable.' using errcode = '42501';
  end if;
  if position.updated_at is distinct from p_expected_holding_updated_at then
    raise exception 'The holding changed. Reopen its purchase lots and review the current position.' using errcode = '40001';
  end if;
  if jsonb_typeof(p_lots) is distinct from 'array' or p_expected_revision is null or p_expected_revision < 0 then
    raise exception 'Review a valid list of purchase lots.' using errcode = '22023';
  end if;
  if jsonb_array_length(p_lots) > 100 then
    raise exception 'A holding can record up to 100 open purchase lots.' using errcode = '22023';
  end if;

  for lot in select value from jsonb_array_elements(p_lots) loop
    if jsonb_typeof(lot) is distinct from 'object' then
      raise exception 'Enter a valid purchase lot.' using errcode = '22023';
    end if;
    if (select count(*) from jsonb_object_keys(lot)) <> 5
      or jsonb_typeof(lot -> 'id') is distinct from 'string'
      or (lot ->> 'id') !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
      or jsonb_typeof(lot -> 'purchased_on') is distinct from 'string'
      or (lot ->> 'purchased_on') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      or jsonb_typeof(lot -> 'quantity_micros') is distinct from 'number'
      or (lot ->> 'quantity_micros') !~ '^[1-9][0-9]{0,15}$'
      or jsonb_typeof(lot -> 'purchase_cost_cents') is distinct from 'number'
      or (lot ->> 'purchase_cost_cents') !~ '^[0-9]{1,16}$'
      or jsonb_typeof(lot -> 'fees_cents') is distinct from 'number'
      or (lot ->> 'fees_cents') !~ '^[0-9]{1,16}$' then
      raise exception 'Enter valid purchase dates, quantities, purchase costs, and fees.' using errcode = '22023';
    end if;
    purchase_date := (lot ->> 'purchased_on')::date;
    if purchase_date > (statement_timestamp() at time zone position.timezone)::date or (lot ->> 'id') = any(lot_ids) then
      raise exception 'Purchase dates must be today or earlier. Each lot must have a distinct ID.' using errcode = '22023';
    end if;
    lot_ids := array_append(lot_ids, lot ->> 'id');
    total_quantity := total_quantity + (lot ->> 'quantity_micros')::numeric;
    total_cost := total_cost + (lot ->> 'purchase_cost_cents')::numeric + (lot ->> 'fees_cents')::numeric;
  end loop;
  if total_quantity > 9007199254740991 or total_cost > 9007199254740991 then
    raise exception 'The combined quantity or cost exceeds the supported range.' using errcode = '22023';
  end if;

  select coalesce(jsonb_agg(value order by value ->> 'purchased_on' desc, value ->> 'id'), '[]'::jsonb)
    into normalized from jsonb_array_elements(p_lots);
  if jsonb_array_length(normalized) > 0 then
    reviewed := jsonb_build_object('name', position.name, 'ticker', position.ticker, 'asset_class', position.asset_class,
      'currency', position.currency, 'quantity_micros', position.quantity_micros, 'cost_basis_cents', position.cost_basis_cents);
  end if;
  select * into journal from public.investment_open_lot_journals
    where holding_id = p_holding_id and owner_user_id = viewer;
  if found and p_expected_revision = journal.revision - 1 and journal.lots = normalized and journal.reviewed_position is not distinct from reviewed then
    return next journal;
    return;
  end if;
  if coalesce(journal.revision, 0) <> p_expected_revision then
    raise exception 'The purchase lots changed. Reload and review the latest lots.' using errcode = '40001';
  end if;

  -- Keep a revision for a cleared journal to prevent stale updates from
  -- recreating removed lots. Empty journals contain no past purchases.
  insert into public.investment_open_lot_journals as saved (holding_id, owner_user_id, revision, reviewed_position, lots)
  values (p_holding_id, viewer, 1, reviewed, normalized)
  on conflict (holding_id, owner_user_id) do update set revision = saved.revision + 1,
    reviewed_position = excluded.reviewed_position, lots = excluded.lots
  where saved.lots is distinct from excluded.lots or saved.reviewed_position is distinct from excluded.reviewed_position
  returning * into journal;
  if not found then
    select * into journal from public.investment_open_lot_journals where holding_id = p_holding_id and owner_user_id = viewer;
  end if;
  return next journal;
end;
$$;

revoke all on function public.save_investment_open_lots(uuid, uuid, timestamptz, integer, jsonb) from public, anon, authenticated;
grant execute on function public.save_investment_open_lots(uuid, uuid, timestamptz, integer, jsonb) to authenticated;

do $$
begin
  if to_regrole('service_role') is not null then
    revoke all on public.investment_open_lot_journals from service_role;
    revoke all on function public.save_investment_open_lots(uuid, uuid, timestamptz, integer, jsonb) from service_role;
  end if;
end;
$$;
