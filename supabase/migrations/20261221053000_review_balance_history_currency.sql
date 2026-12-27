-- A kept bank account can have historical balances with unknown or different
-- denominations. Confirm the original amount and its recorded currency before
-- recording a manual balance for that date in the account currency.
create or replace function public.save_manual_balance_history(
  p_account_id uuid,
  p_currency text,
  p_entries jsonb
)
returns table (added integer, corrected integer)
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller_id uuid := auth.uid();
  target public.accounts%rowtype;
  reporting_today date;
  latest_date date;
  latest_changed_date date;
  new_count integer;
  corrected_count integer;
begin
  if not coalesce(public.financial_mfa_authorized(), false) then
    raise exception 'Verify your authenticator to edit balance history' using errcode = '42501';
  end if;
  select account.* into target
    from public.accounts account
    join public.profiles profile on profile.id = caller_id and profile.household_id = account.household_id
    join public.household_members member on member.user_id = caller_id and member.household_id = account.household_id
   where account.id = p_account_id and account.owner_user_id = caller_id
     and account.deleted_at is null and not account.is_hidden and account.merged_into_account_id is null
     and account.is_manual and account.plaid_item_id is null and account.plaid_account_id is null
     and account.type <> 'real_estate'
   for update of account for share of profile for key share of member;
  if not found then
    raise exception 'Only the owner of a manual account can edit its balance history' using errcode = '42501';
  end if;

  select (statement_timestamp() at time zone household.timezone)::date into reporting_today
    from public.households household where household.id = target.household_id;
  if p_currency is distinct from target.currency::text or not public.is_manual_account_currency(p_currency) then
    raise exception 'Use the account currency for all balance snapshots' using errcode = '22023';
  end if;
  if jsonb_typeof(p_entries) is distinct from 'array' then
    raise exception 'Provide a list of balance snapshots' using errcode = '22023';
  end if;
  if jsonb_array_length(p_entries) not between 1 and 500 then
    raise exception 'Save between 1 and 500 balance snapshots at a time' using errcode = '22023';
  end if;

  if exists (
    select 1 from jsonb_array_elements(p_entries) as raw(entry)
     where jsonb_typeof(raw.entry) is distinct from 'object'
        or jsonb_typeof(raw.entry->'date') is distinct from 'string'
        or (raw.entry->>'date') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
        or jsonb_typeof(raw.entry->'balance_cents') is distinct from 'number'
        or coalesce(jsonb_typeof(raw.entry->'expected_balance_cents'), '') not in ('number', 'null')
  ) then
    raise exception 'Each snapshot needs an ISO date and an exact whole-cent balance' using errcode = '22023';
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_entries) as raw(entry)
     where raw.entry ? 'expected_currency'
       and jsonb_typeof(raw.entry->'expected_currency') <> 'null'
       and (jsonb_typeof(raw.entry->'expected_currency') <> 'string' or (raw.entry->>'expected_currency') !~ '^[A-Z]{3}$')
  ) then
    raise exception 'The reviewed currency must be a currency code or null' using errcode = '22023';
  end if;

  if exists (
    select 1 from jsonb_to_recordset(p_entries) as entry(date date, balance_cents numeric, expected_balance_cents numeric)
     where entry.date < date '1900-01-01' or entry.date >= reporting_today
        or entry.balance_cents not between -9007199254740991 and 9007199254740991
        or trunc(entry.balance_cents) <> entry.balance_cents
        or (entry.expected_balance_cents is not null and (
          trunc(entry.expected_balance_cents) <> entry.expected_balance_cents
          or entry.expected_balance_cents not between -9007199254740991 and 9007199254740991
        ))
  ) then
    raise exception 'Use exact cent amounts and dates before today in your household time zone' using errcode = '22023';
  end if;
  if exists (
    select 1 from jsonb_to_recordset(p_entries) as entry(date date)
    group by entry.date having count(*) > 1
  ) then
    raise exception 'Include one balance snapshot per date' using errcode = '22023';
  end if;

  -- The account lock serializes app writes, including competing inserts. Lock
  -- the matching snapshots too so their reviewed values cannot change in place.
  perform 1 from public.account_balances snapshot
    join jsonb_to_recordset(p_entries) as entry(date date) on entry.date = snapshot.date
   where snapshot.account_id = target.id
   order by snapshot.date
   for update of snapshot;

  if exists (
    select 1 from jsonb_array_elements(p_entries) as raw(entry)
    cross join lateral jsonb_to_record(raw.entry) as entry(date date, balance_cents numeric, expected_balance_cents numeric, expected_currency text)
    left join public.account_balances snapshot on snapshot.account_id = target.id and snapshot.date = entry.date
    where (snapshot.id is not null and snapshot.household_id is distinct from target.household_id)
       -- An exact, already-certified result is a successful retry. Legacy
       -- payloads can otherwise expect only a missing or already-certified row.
       or ((snapshot.balance_cents, snapshot.balance_currency::text) is distinct from (entry.balance_cents, p_currency)
           and (snapshot.balance_cents, snapshot.balance_currency::text) is distinct from (
             entry.expected_balance_cents,
             case when raw.entry ? 'expected_currency' then entry.expected_currency
                  when snapshot.id is not null then p_currency end
           ))
  ) then
    raise exception 'Balance history changed. Reload the history and review your changes before saving.' using errcode = '40001';
  end if;

  select max(snapshot.date) into latest_date from public.account_balances snapshot
   where snapshot.account_id = target.id and snapshot.household_id = target.household_id
     and snapshot.date <= reporting_today;

  select count(*) filter (where snapshot.id is null)::integer,
         count(*) filter (where snapshot.id is not null)::integer,
         max(entry.date)
    into new_count, corrected_count, latest_changed_date
    from jsonb_to_recordset(p_entries) as entry(date date, balance_cents numeric)
    left join public.account_balances snapshot on snapshot.account_id = target.id and snapshot.date = entry.date
   where (snapshot.balance_cents, snapshot.balance_currency::text) is distinct from (entry.balance_cents, p_currency);

  insert into public.account_balances (household_id, account_id, date, balance_cents, balance_currency)
  select target.household_id, target.id, entry.date, entry.balance_cents::bigint, p_currency
    from jsonb_to_recordset(p_entries) as entry(date date, balance_cents numeric)
  on conflict (account_id, date) do update
    set balance_cents = excluded.balance_cents, balance_currency = excluded.balance_currency
    where (account_balances.balance_cents, account_balances.balance_currency) is distinct from
          (excluded.balance_cents, excluded.balance_currency);

  -- Keep today's chart value tied to the current account balance when a past
  -- edit would otherwise become the newest known balance.
  if latest_changed_date is not null and (latest_date is null or latest_changed_date >= latest_date) then
    insert into public.account_balances (household_id, account_id, date, balance_cents)
    values (target.household_id, target.id, reporting_today, target.current_balance_cents)
    on conflict (account_id, date) do nothing;
  end if;

  return query select new_count, corrected_count;
end;
$$;

do $release$
begin
  update mintea_deploy.backend set contract = '20261221053000', revision = null
    where singleton and contract = '20261221052000';
  if not found then
    raise exception 'Could not verify the previous Mintea backend contract';
  end if;
end
$release$;

notify pgrst, 'reload schema';
