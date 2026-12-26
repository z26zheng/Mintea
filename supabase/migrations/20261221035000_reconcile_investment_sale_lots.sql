-- The receipt travels with the owner-only sale and survives removal of the
-- holding. The only position-side write is to its private open-lot journal.
alter table public.investment_disposals
  add column lot_reconciliation jsonb check (lot_reconciliation is null or (
    jsonb_typeof(lot_reconciliation) = 'object' and
    lot_reconciliation ->> 'status' in ('applied', 'undone', 'released')
  ));

create function public.guard_applied_investment_sale()
returns trigger language plpgsql set search_path = '' as $$
begin
  if old.lot_reconciliation ->> 'status' = 'applied' and
      (new.account_id, new.currency, new.trade_date, new.security_name, new.ticker,
       new.quantity_micros, new.cost_basis_cents, new.voided_at) is distinct from
      (old.account_id, old.currency, old.trade_date, old.security_name, old.ticker,
       old.quantity_micros, old.cost_basis_cents, old.voided_at) then
    raise exception 'Undo or release the purchase lot reconciliation before changing these sale details.' using errcode = '40001';
  end if;
  return new;
end;
$$;

revoke all on function public.guard_applied_investment_sale() from public, anon, authenticated;
create trigger guard_applied_investment_sale before update on public.investment_disposals
  for each row execute function public.guard_applied_investment_sale();

create function public.reconcile_investment_sale_lots(
  p_household_id uuid, p_account_id uuid, p_account_updated_at timestamptz,
  p_sale_id uuid, p_sale_revision integer, p_action text,
  p_holding_id uuid, p_holding_updated_at timestamptz, p_journal_revision integer, p_allocations jsonb
)
returns setof public.investment_disposals language plpgsql security definer set search_path = '' as $$
declare
  viewer uuid := auth.uid();
  account public.accounts%rowtype;
  holding public.investment_holdings%rowtype;
  sale public.investment_disposals%rowtype;
  journal public.investment_open_lot_journals%rowtype;
  saved_journal public.investment_open_lot_journals%rowtype;
  receipt jsonb;
  request jsonb;
  selection jsonb;
  allocation jsonb;
  lot jsonb;
  evidence jsonb := '[]';
  next_lots jsonb;
  lot_id text;
  ids text[] := '{}';
  sold_quantity bigint;
  sold_cost bigint;
  sold_fees bigint;
  lot_quantity bigint;
  lot_cost bigint;
  lot_fees bigint;
  assigned_quantity numeric := 0;
  assigned_basis numeric := 0;
  open_quantity numeric;
  open_basis numeric;
begin
  if viewer is null or not coalesce(public.financial_mfa_authorized(), false) then
    raise exception 'Verify your authenticator to reconcile purchase lots.' using errcode = '42501';
  end if;
  perform 1 from public.profiles where id = viewer and household_id = p_household_id for share;
  if not found then raise exception 'Verify your current investment workspace.' using errcode = '42501'; end if;
  perform 1 from public.household_members where user_id = viewer and household_id = p_household_id for share;
  if not found then raise exception 'Verify your current investment workspace.' using errcode = '42501'; end if;

  select a.* into account from public.accounts a
    where a.id = p_account_id and a.household_id = p_household_id and a.owner_user_id = viewer
      and a.type = 'investment' and a.is_asset and not a.is_hidden
      and a.deleted_at is null and a.merged_into_account_id is null
    for share;
  if not found or not coalesce(public.financial_mfa_authorized(), false) then
    raise exception 'This investment account is unavailable.' using errcode = '42501';
  end if;
  if p_action is null or p_action not in ('apply', 'undo', 'release') or p_sale_revision is null or p_sale_revision < 1 then
    raise exception 'Choose a valid sale review.' using errcode = '22023';
  end if;
  if p_action <> 'release' then
    select h.* into holding from public.investment_holdings h
      where h.id = p_holding_id and h.account_id = account.id for update;
    if not found then raise exception 'The holding is unavailable for this sale.' using errcode = '42501'; end if;
  end if;
  select d.* into sale from public.investment_disposals d
    where d.id = p_sale_id and d.owner_user_id = viewer and d.account_id = account.id for update;
  if not found or sale.voided_at is not null then
    raise exception 'This recorded sale is unavailable.' using errcode = '42501';
  end if;

  if p_action = 'apply' then
    if jsonb_typeof(p_allocations) is distinct from 'array' or jsonb_array_length(p_allocations) not between 1 and 100 then
      raise exception 'Select one or more purchase lots from the statement.' using errcode = '22023';
    end if;
    select jsonb_agg(value order by value ->> 'lot_id') into selection from jsonb_array_elements(p_allocations);
  end if;
  request := jsonb_build_object('holding_updated_at', p_holding_updated_at, 'journal_revision', p_journal_revision,
    'account_updated_at', p_account_updated_at, 'selection', selection);
  receipt := sale.lot_reconciliation;
  if sale.revision - 1 = p_sale_revision and (
    (p_action = 'apply' and receipt ->> 'status' = 'applied' and receipt ->> 'holding_id' = p_holding_id::text and receipt -> 'request' = request)
    or (p_action = 'undo' and receipt ->> 'status' = 'undone' and receipt ->> 'holding_id' = p_holding_id::text
      and receipt -> 'resolution_request' = request)
    or (p_action = 'release' and receipt ->> 'status' = 'released' and receipt -> 'resolution_request' = request)
  ) then
    return next sale;
    return;
  end if;
  if sale.revision <> p_sale_revision or account.updated_at is distinct from p_account_updated_at then
    raise exception 'The account or sale changed. Review the current record.' using errcode = '40001';
  end if;

  if p_action = 'release' then
    if receipt ->> 'status' is distinct from 'applied' then
      raise exception 'There is no applied reconciliation to release.' using errcode = '40001';
    end if;
    receipt := receipt || jsonb_build_object('status', 'released', 'closed_at', statement_timestamp(), 'resolution_request', request);
  else
    if holding.updated_at is distinct from p_holding_updated_at then
      raise exception 'The holding changed. Review its current purchase lots.' using errcode = '40001';
    end if;
    select j.* into journal from public.investment_open_lot_journals j
      where j.holding_id = holding.id and j.owner_user_id = viewer;
    if not found or journal.revision is distinct from p_journal_revision then
      raise exception 'The purchase lots changed. Review the current journal.' using errcode = '40001';
    end if;
    next_lots := journal.lots;

    if p_action = 'undo' then
      if receipt ->> 'status' is distinct from 'applied' or receipt ->> 'holding_id' is distinct from holding.id::text
          or (receipt ->> 'applied_journal_revision')::integer is distinct from journal.revision then
        raise exception 'The purchase lots changed after this reconciliation. Review them separately and release the link.' using errcode = '40001';
      end if;
      for allocation in select value from jsonb_array_elements(receipt -> 'allocations') loop
        select coalesce(jsonb_agg(value), '[]'::jsonb) into next_lots
          from jsonb_array_elements(next_lots) where value ->> 'id' <> allocation ->> 'lot_id';
        next_lots := next_lots || jsonb_build_array(jsonb_build_object(
          'id', allocation ->> 'lot_id', 'purchased_on', allocation ->> 'purchased_on',
          'quantity_micros', (allocation ->> 'original_quantity_micros')::bigint,
          'purchase_cost_cents', (allocation ->> 'original_purchase_cost_cents')::bigint,
          'fees_cents', (allocation ->> 'original_fees_cents')::bigint));
      end loop;
      receipt := receipt || jsonb_build_object('status', 'undone', 'closed_at', statement_timestamp(), 'resolution_request', request);
    else
      if receipt ->> 'status' in ('applied', 'released') then
        raise exception 'The lot changes for this sale have already been applied.' using errcode = '40001';
      end if;
      if sale.currency is distinct from holding.currency or not (
        case when sale.ticker is not null and holding.ticker is not null
          then lower(btrim(sale.ticker)) = lower(btrim(holding.ticker))
          else lower(regexp_replace(btrim(sale.security_name), '\s+', ' ', 'g')) =
            lower(regexp_replace(btrim(holding.name), '\s+', ' ', 'g')) end
      ) then
        raise exception 'Choose the same security and currency as the recorded sale.' using errcode = '22023';
      end if;

      for allocation in select value from jsonb_array_elements(selection) loop
        if jsonb_typeof(allocation) is distinct from 'object' then
          raise exception 'Enter a valid lot allocation.' using errcode = '22023';
        end if;
        if (select count(*) from jsonb_object_keys(allocation)) <> 4
            or jsonb_typeof(allocation -> 'lot_id') is distinct from 'string'
            or jsonb_typeof(allocation -> 'quantity_micros') is distinct from 'number'
            or jsonb_typeof(allocation -> 'purchase_cost_cents') is distinct from 'number'
            or jsonb_typeof(allocation -> 'fees_cents') is distinct from 'number'
            or (allocation ->> 'quantity_micros') !~ '^[1-9][0-9]{0,15}$'
            or (allocation ->> 'purchase_cost_cents') !~ '^[0-9]{1,16}$'
            or (allocation ->> 'fees_cents') !~ '^[0-9]{1,16}$' then
          raise exception 'Enter exact quantities, purchase costs and fees.' using errcode = '22023';
        end if;
        lot_id := allocation ->> 'lot_id';
        select value into lot from jsonb_array_elements(journal.lots) where value ->> 'id' = lot_id;
        if not found or lot_id = any(ids) or (lot ->> 'purchased_on')::date > sale.trade_date then
          raise exception 'Choose distinct open purchases dated on or before the sale.' using errcode = '22023';
        end if;
        ids := array_append(ids, lot_id);
        sold_quantity := (allocation ->> 'quantity_micros')::bigint;
        sold_cost := (allocation ->> 'purchase_cost_cents')::bigint;
        sold_fees := (allocation ->> 'fees_cents')::bigint;
        lot_quantity := (lot ->> 'quantity_micros')::bigint;
        lot_cost := (lot ->> 'purchase_cost_cents')::bigint;
        lot_fees := (lot ->> 'fees_cents')::bigint;
        if sold_quantity > lot_quantity or sold_cost > lot_cost or sold_fees > lot_fees or
            (sold_quantity = lot_quantity and (sold_cost <> lot_cost or sold_fees <> lot_fees)) then
          raise exception 'The allocation exceeds the purchase or leaves basis in a fully sold lot.' using errcode = '22023';
        end if;

        assigned_quantity := assigned_quantity + sold_quantity;
        assigned_basis := assigned_basis + sold_cost + sold_fees;
        evidence := evidence || jsonb_build_array(jsonb_build_object(
          'lot_id', lot_id, 'purchased_on', lot ->> 'purchased_on',
          'original_quantity_micros', lot_quantity::text, 'sold_quantity_micros', sold_quantity::text,
          'original_purchase_cost_cents', lot_cost::text, 'sold_purchase_cost_cents', sold_cost::text,
          'original_fees_cents', lot_fees::text, 'sold_fees_cents', sold_fees::text));
        select coalesce(jsonb_agg(value), '[]'::jsonb) into next_lots
          from jsonb_array_elements(next_lots) where value ->> 'id' <> lot_id;
        if sold_quantity < lot_quantity then
          next_lots := next_lots || jsonb_build_array(lot || jsonb_build_object(
            'quantity_micros', lot_quantity - sold_quantity,
            'purchase_cost_cents', lot_cost - sold_cost, 'fees_cents', lot_fees - sold_fees));
        end if;
      end loop;
      if assigned_quantity <> sale.quantity_micros or
          (sale.cost_basis_cents is not null and assigned_basis <> sale.cost_basis_cents) then
        raise exception 'The allocations must match the recorded quantity and known statement basis.' using errcode = '22023';
      end if;
      select sum((value ->> 'quantity_micros')::numeric),
        sum((value ->> 'purchase_cost_cents')::numeric + (value ->> 'fees_cents')::numeric)
        into open_quantity, open_basis from jsonb_array_elements(journal.lots);
      receipt := jsonb_build_object(
        'holding_id', holding.id, 'holding_name', holding.name, 'holding_ticker', holding.ticker,
        'trade_date', sale.trade_date, 'security_name', sale.security_name, 'ticker', sale.ticker, 'currency', sale.currency,
        'quantity_micros', assigned_quantity::text, 'statement_basis_cents', sale.cost_basis_cents::text, 'selected_basis_cents', assigned_basis::text,
        'open_quantity_before_micros', open_quantity::text, 'open_quantity_after_micros', (open_quantity - assigned_quantity)::text,
        'open_basis_before_cents', open_basis::text, 'open_basis_after_cents', (open_basis - assigned_basis)::text,
        'status', 'applied', 'applied_at', statement_timestamp(), 'closed_at', null,
        'allocations', evidence, 'request', request);
    end if;

    -- Use the journal's existing validation, lock, and version protocol.
    select result.* into strict saved_journal from public.save_investment_open_lots(
      p_household_id, holding.id, holding.updated_at, journal.revision, next_lots) result;
    if p_action = 'apply' then
      receipt := receipt || jsonb_build_object('applied_journal_revision', saved_journal.revision);
    end if;
  end if;

  update public.investment_disposals d
    set lot_reconciliation = receipt, revision = d.revision + 1, updated_at = statement_timestamp()
    where d.id = p_sale_id returning * into sale;
  return next sale;
end;
$$;

revoke all on function public.reconcile_investment_sale_lots(uuid, uuid, timestamptz, uuid, integer, text, uuid, timestamptz, integer, jsonb)
  from public, anon, authenticated;
grant execute on function public.reconcile_investment_sale_lots(uuid, uuid, timestamptz, uuid, integer, text, uuid, timestamptz, integer, jsonb)
  to authenticated;
do $$
begin
  if to_regrole('service_role') is not null then
    revoke all on function public.reconcile_investment_sale_lots(uuid, uuid, timestamptz, uuid, integer, text, uuid, timestamptz, integer, jsonb)
      from service_role;
  end if;
end;
$$;
notify pgrst, 'reload schema';
