-- Receipts let a retried confirmation return its original result without
-- retaining a second copy of any holdings or replaying deleted positions.
create table public.investment_holding_import_receipts (
  account_id uuid not null references public.accounts(id) on delete cascade,
  request_id uuid not null,
  owner_user_id uuid not null,
  request_fingerprint bytea not null,
  inserted_count integer not null check (inserted_count between 1 and 250),
  primary key (account_id, request_id)
);
alter table public.investment_holding_import_receipts enable row level security;
revoke all on public.investment_holding_import_receipts from public, anon, authenticated;

-- The existing insert/update validator takes a shared account lock. Deletes
-- take the same lock so they cannot change the reviewed set during confirmation.
create function public.lock_account_for_holding_delete()
returns trigger language plpgsql set search_path = '' as $$
begin
  perform 1 from public.accounts where id = old.account_id for share;
  return old;
end;
$$;
revoke all on function public.lock_account_for_holding_delete() from public, anon, authenticated;
create trigger investment_holdings_lock_delete before delete on public.investment_holdings
for each row execute function public.lock_account_for_holding_delete();

create function public.import_investment_holdings(
  p_account_id uuid, p_currency text, p_rows jsonb,
  p_revision text default null, p_request_id uuid default null
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  viewer uuid := auth.uid();
  destination record;
  payload jsonb;
  row_statuses jsonb;
  snapshot jsonb;
  revision text;
  request_fingerprint bytea;
  receipt public.investment_holding_import_receipts%rowtype;
  inserted integer;
begin
  if viewer is null or not coalesce(public.financial_mfa_authorized(), false) then
    raise exception 'Verify your authenticator before importing holdings.' using errcode = '42501';
  end if;
  if (p_revision is null) <> (p_request_id is null) or
    (p_revision is not null and p_revision !~ '^[a-f0-9]{64}$') then
    raise exception 'Review the import before confirming it.' using errcode = '22023';
  end if;

  select account.id, account.currency, account.updated_at, household.timezone into destination
  from public.accounts account
  join public.profiles profile on profile.id = viewer and profile.household_id = account.household_id
  join public.households household on household.id = account.household_id
  where account.id = p_account_id and account.owner_user_id = viewer
    and account.type = 'investment' and not account.is_hidden and account.deleted_at is null
    and account.merged_into_account_id is null
    and account.id in (select public.current_visible_account_ids())
  for update of account for share of profile, household;
  if not found then
    raise exception 'Choose a visible investment account you own.' using errcode = '42501';
  end if;
  if not coalesce(public.financial_mfa_authorized(), false) then
    raise exception 'Verify your authenticator before importing holdings.' using errcode = '42501';
  end if;
  if p_currency is distinct from destination.currency::text then
    raise exception 'The account currency changed. Choose the account and review the CSV again.' using errcode = '22023';
  end if;

  if jsonb_typeof(p_rows) is distinct from 'array' then
    raise exception 'Holding import rows must be a list.' using errcode = '22023';
  end if;
  if jsonb_array_length(p_rows) not between 1 and 250 then
    raise exception 'Import between 1 and 250 holdings at a time.' using errcode = '22023';
  end if;
  if exists (
    select 1 from jsonb_to_recordset(p_rows) as row(
      line integer, name text, ticker text, asset_class text, currency text,
      quantity_micros numeric, unit_price_micros numeric, price_as_of text, cost_basis_cents numeric
    )
    where row.line is null or row.line < 2 or row.name is null
      or char_length(normalize(btrim(regexp_replace(row.name, '\s+', ' ', 'g')), NFC)) not between 1 and 80
      or (nullif(btrim(row.ticker), '') is not null and upper(btrim(row.ticker)) !~ '^[A-Z0-9][A-Z0-9.:/-]{0,15}$')
      or row.asset_class is null or row.asset_class not in ('stock', 'fund', 'bond', 'cash', 'crypto', 'other')
      or row.currency is distinct from p_currency
      or row.quantity_micros is null or row.quantity_micros not between 1 and 9007199254740991
      or row.quantity_micros <> trunc(row.quantity_micros)
      or row.unit_price_micros is null or row.unit_price_micros not between 0 and 9007199254740991
      or row.unit_price_micros <> trunc(row.unit_price_micros)
      or round(row.quantity_micros * row.unit_price_micros / 10000000000) > 9007199254740991
      or row.price_as_of is null or row.price_as_of !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      or (row.cost_basis_cents is not null and (row.cost_basis_cents <> trunc(row.cost_basis_cents)
        or row.cost_basis_cents not between 0 and 9007199254740991))
  ) or (select count(distinct line) from jsonb_to_recordset(p_rows) as row(line integer)) <> jsonb_array_length(p_rows) then
    raise exception 'Check CSV line numbers, currency, names, asset classes and exact quantities and amounts.' using errcode = '22023';
  end if;

  select jsonb_agg(jsonb_build_object(
    'line', row.line, 'name', normalize(btrim(regexp_replace(row.name, '\s+', ' ', 'g')), NFC),
    'ticker', nullif(upper(btrim(row.ticker)), ''), 'asset_class', row.asset_class, 'currency', row.currency,
    'quantity_micros', row.quantity_micros::bigint, 'unit_price_micros', row.unit_price_micros::bigint,
    'price_as_of', row.price_as_of, 'cost_basis_cents', row.cost_basis_cents::bigint
  ) order by row.line) into payload
  from jsonb_to_recordset(p_rows) as row(
    line integer, name text, ticker text, asset_class text, currency text,
    quantity_micros numeric, unit_price_micros numeric, price_as_of text, cost_basis_cents numeric
  );

  if p_request_id is not null then
    request_fingerprint := sha256(convert_to(jsonb_build_array(p_revision, payload)::text, 'UTF8'));
    select * into receipt from public.investment_holding_import_receipts
     where account_id = p_account_id and request_id = p_request_id;
    if found then
      if receipt.owner_user_id is distinct from viewer or receipt.request_fingerprint is distinct from request_fingerprint then
        raise exception 'This import request was already used. Review the current CSV again.' using errcode = '22023';
      end if;
      return jsonb_build_object('rows', '[]'::jsonb, 'revision', p_revision, 'insertedCount', receipt.inserted_count, 'changed', false, 'replayed', true);
    end if;
  end if;

  if exists (
    select 1 from jsonb_to_recordset(payload) as row(price_as_of date)
    where row.price_as_of < '0001-01-01' or row.price_as_of > (now() at time zone destination.timezone)::date
  ) then
    raise exception 'Each imported price needs a date of today or earlier.' using errcode = '22023';
  end if;

  select coalesce(jsonb_agg(to_jsonb(holding) order by holding.id), '[]'::jsonb) into snapshot
  from public.investment_holdings holding where holding.account_id = p_account_id and holding.currency = p_currency;
  revision := encode(sha256(convert_to(jsonb_build_array(
    p_account_id, p_currency, destination.updated_at, destination.timezone, payload, snapshot
  )::text, 'UTF8')), 'hex');

  with incoming as materialized (
    select row.line, row.ticker, lower(row.name) as name_key,
      jsonb_build_array(lower(row.name), row.ticker, row.asset_class, row.quantity_micros,
                       row.unit_price_micros, row.price_as_of, row.cost_basis_cents) as signature
    from jsonb_to_recordset(payload) as row(
      line integer, name text, ticker text, asset_class text, quantity_micros bigint,
      unit_price_micros bigint, price_as_of date, cost_basis_cents bigint
    )
  ), stored as materialized (
    select nullif(upper(btrim(row.ticker)), '') as ticker,
      lower(normalize(btrim(regexp_replace(row.name, '\s+', ' ', 'g')), NFC)) as name_key,
      jsonb_build_array(lower(normalize(btrim(regexp_replace(row.name, '\s+', ' ', 'g')), NFC)), nullif(upper(btrim(row.ticker)), ''), row.asset_class,
                        row.quantity_micros, row.unit_price_micros, row.price_as_of, row.cost_basis_cents) as signature
    from jsonb_to_recordset(snapshot) as row(
      name text, ticker text, asset_class text, quantity_micros bigint, unit_price_micros bigint,
      price_as_of date, cost_basis_cents bigint
    )
  )
  select jsonb_agg(jsonb_build_object('line', candidate.line, 'status', case
    when exists (select 1 from stored where stored.signature = candidate.signature) then 'existing'
    when exists (select 1 from stored where stored.name_key = candidate.name_key or stored.ticker = candidate.ticker) then 'account_match'
    when exists (select 1 from incoming other where other.signature <> candidate.signature
      and (other.name_key = candidate.name_key or other.ticker = candidate.ticker)) then 'file_match'
    when exists (select 1 from incoming other where other.signature = candidate.signature and other.line < candidate.line) then 'repeated'
    else 'ready' end) order by candidate.line) into row_statuses from incoming candidate;

  if p_revision is null or p_revision is distinct from revision then
    return jsonb_build_object('rows', row_statuses, 'revision', revision, 'insertedCount', 0, 'changed', p_revision is not null, 'replayed', false);
  end if;

  insert into public.investment_holdings (
    account_id, create_request_id, name, ticker, asset_class, quantity_micros, unit_price_micros, price_as_of, cost_basis_cents
  )
  select p_account_id, 'csv-' || p_request_id::text || '-' || row.line, row.name, row.ticker, row.asset_class,
    row.quantity_micros, row.unit_price_micros, row.price_as_of, row.cost_basis_cents
  from jsonb_to_recordset(payload) as row(
    line integer, name text, ticker text, asset_class text, quantity_micros bigint,
    unit_price_micros bigint, price_as_of date, cost_basis_cents bigint
  )
  join jsonb_to_recordset(row_statuses) as review(line integer, status text) using (line)
  where review.status = 'ready' order by row.line;
  get diagnostics inserted = row_count;

  if inserted = 0 then
    raise exception 'There are no new holdings in this review.' using errcode = '22023';
  end if;
  insert into public.investment_holding_import_receipts (account_id, request_id, owner_user_id, request_fingerprint, inserted_count)
  values (p_account_id, p_request_id, viewer, request_fingerprint, inserted);
  return jsonb_build_object('rows', row_statuses, 'revision', revision, 'insertedCount', inserted, 'changed', false, 'replayed', false);
end;
$$;

revoke all on function public.import_investment_holdings(uuid, text, jsonb, text, uuid) from public, anon, authenticated;
grant execute on function public.import_investment_holdings(uuid, text, jsonb, text, uuid) to authenticated;
