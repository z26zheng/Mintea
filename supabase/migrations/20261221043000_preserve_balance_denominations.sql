-- Older linked balances were stored without the bank's observed currency.
-- Account metadata alone cannot prove what currency that number represented.
alter table public.account_balances
  add column balance_currency char(3) check (balance_currency ~ '^[A-Z]{3}$');

-- Manual history uses the fixed account currency. Never guess a denomination
-- for an existing linked balance or infer it from the next successful sync.
update public.account_balances b set balance_currency = upper(a.currency::text)
from public.accounts a
where a.id = b.account_id and a.household_id = b.household_id
  and a.is_manual and upper(a.currency::text) ~ '^[A-Z]{3}$';

create function public.stamp_balance_currency()
returns trigger language plpgsql set search_path = '' as $$
declare
  account public.accounts%rowtype;
  reporting_day date;
begin
  select * into account from public.accounts a
    where a.id = new.account_id and a.household_id = new.household_id;
  if not found or upper(account.currency::text) !~ '^[A-Z]{3}$' then
    new.balance_currency := null;
  elsif current_user in ('anon', 'authenticated') then
    -- A client cannot certify an observation, including an old client
    -- resending a balance row without information from the provider.
    if tg_op = 'UPDATE' and (old.household_id, old.account_id, old.date, old.balance_cents)
        is not distinct from (new.household_id, new.account_id, new.date, new.balance_cents) then
      new.balance_currency := old.balance_currency;
    else
      new.balance_currency := null;
    end if;
  elsif account.is_manual then
    new.balance_currency := upper(account.currency::text);
  elsif tg_op = 'INSERT' and account.created_at = transaction_timestamp()
      and account.plaid_item_id is not null and account.plaid_account_id is not null
      and account.current_balance_cents = new.balance_cents then
    -- Setup and discovery insert the account and its first observation from
    -- one provider response in the same transaction. A merge of older daily
    -- values does not meet these conditions.
    select (now() at time zone h.timezone)::date into reporting_day
    from public.households h where h.id = new.household_id;
    if new.date = reporting_day then
      new.balance_currency := upper(account.currency::text);
    end if;
  end if;
  return new;
end;
$$;

create trigger account_balances_stamp_currency
before insert or update of account_id, household_id, date, balance_cents, balance_currency
on public.account_balances for each row execute function public.stamp_balance_currency();
revoke all on function public.stamp_balance_currency() from public, anon, authenticated;

-- Only an accepted observation may attest to its currency. A refresh on
-- the same day must do this even if the value in cents stayed unchanged.
create or replace function public.apply_plaid_balance_observation(
  p_item_id uuid, p_household_id uuid, p_started_at timestamptz, p_realtime boolean, p_accounts jsonb
)
returns table (applied boolean, accounts_updated integer)
language plpgsql security definer set search_path = '' as $$
declare
  target public.plaid_items%rowtype;
  snapshot_date date;
  written integer;
begin
  if p_started_at is null or p_started_at > clock_timestamp() + interval '1 second' or p_realtime is null
    or jsonb_typeof(p_accounts) is distinct from 'array' then
    raise exception 'Invalid balance observation' using errcode = '22023';
  end if;

  select * into target from public.plaid_items where id = p_item_id and household_id = p_household_id for update;
  if not found or target.disconnect_requested_at is not null or target.status = 'revoked' then
    return query select false, 0;
    return;
  end if;
  -- A retry must also match the request kind. Older versions could issue
  -- one timestamp for both a cached webhook and a paid refresh.
  if target.last_balance_observation_at = p_started_at then
    if p_realtime <> (target.balance_refresh_claimed_at is not distinct from p_started_at) then
      return query select false, 0;
      return;
    end if;
    return query select true, target.last_balance_observation_count;
    return;
  end if;
  -- A timestamp ahead of the wall clock is valid only for the latest
  -- issued request. A superseded attempt must never overwrite its result.
  if (p_started_at > clock_timestamp() and p_started_at is distinct from target.balance_observation_started_at)
      or target.last_balance_observation_at > p_started_at
      or (p_realtime and target.balance_refresh_claimed_at is distinct from p_started_at)
      or (not p_realtime and (
        target.balance_refresh_claimed_at > p_started_at - interval '1 hour'
        or target.last_balance_refreshed_at > p_started_at - interval '24 hours'
      )) then
    return query select false, 0;
    return;
  end if;

  if exists (
    select 1 from jsonb_to_recordset(p_accounts) a(
      plaid_account_id text, current_cents numeric, available_cents numeric, limit_cents numeric)
    where nullif(btrim(a.plaid_account_id), '') is null
      or a.current_cents <> trunc(a.current_cents) or a.current_cents not between -9007199254740991 and 9007199254740991
      or a.available_cents <> trunc(a.available_cents) or a.available_cents not between -9007199254740991 and 9007199254740991
      or a.limit_cents <> trunc(a.limit_cents) or a.limit_cents not between 0 and 9007199254740991
  ) or exists (
    select 1 from jsonb_to_recordset(p_accounts) a(plaid_account_id text)
    group by a.plaid_account_id having count(*) > 1
  ) then raise exception 'Invalid or duplicate bank account balance' using errcode = '22023'; end if;

  select (p_started_at at time zone h.timezone)::date into snapshot_date from public.households h where h.id = p_household_id;
  with updated as (
    update public.accounts account
      set current_balance_cents = (case when account.is_asset then a.current_cents else -a.current_cents end)::bigint,
          available_balance_cents = a.available_cents::bigint,
          limit_cents = a.limit_cents::bigint
    from jsonb_to_recordset(p_accounts) a(
      plaid_account_id text, currency text, current_cents numeric, available_cents numeric, limit_cents numeric)
    where account.household_id = target.household_id and account.owner_user_id = target.owner_user_id
      and account.plaid_item_id = target.id and account.plaid_account_id = a.plaid_account_id
      and account.deleted_at is null and not account.is_manual
      and a.current_cents is not null
      and upper(a.currency) = upper(account.currency::text)
    returning account.id, account.current_balance_cents, upper(a.currency) as observed_currency
  )
  insert into public.account_balances (household_id, account_id, date, balance_cents, balance_currency)
  select target.household_id, updated.id, snapshot_date, updated.current_balance_cents, updated.observed_currency from updated
  on conflict (account_id, date) do update
    set household_id = excluded.household_id, balance_cents = excluded.balance_cents,
        balance_currency = excluded.balance_currency;
  get diagnostics written = row_count;

  update public.plaid_items set last_balance_observation_at = p_started_at,
    last_balance_observation_count = written,
    last_balance_refreshed_at = case when p_realtime and written > 0 then p_started_at else last_balance_refreshed_at end
  where id = target.id;
  return query select true, written;
end;
$$;

-- Keep dates even when a value cannot be used. Older clients fail closed
-- on a dated observation with no corresponding amount.
-- Return both endpoints and their publications from the same database snapshot.
-- One JSON value avoids PostgREST row caps. Text preserves exact bigint cents.
create or replace function public.read_historical_currency_balances(
  p_viewer_id uuid, p_household_id uuid, p_start date, p_end date
)
returns jsonb
language plpgsql stable security invoker set search_path = '' as $$
declare
  viewer uuid := auth.uid();
  today date;
begin
  if viewer is null or p_viewer_id is distinct from viewer
      or not coalesce(public.financial_mfa_authorized(), false) then
    raise exception 'Verify your current account access.' using errcode = '42501';
  end if;
  select (statement_timestamp() at time zone profile.timezone)::date into today
  from public.profiles profile
  join public.household_members member on member.user_id = profile.id and member.household_id = profile.household_id
  where profile.id = viewer and profile.household_id = p_household_id;
  if today is null then
    raise exception 'Verify your current account access.' using errcode = '42501';
  end if;
  if p_start is null or p_end is null or not isfinite(p_start) or not isfinite(p_end)
      or p_start < today - 89 or p_start >= p_end or p_end > today then
    raise exception 'Choose two dates within the last 90 calendar days.' using errcode = '22023';
  end if;

  return jsonb_build_object(
    'balances', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'accountId', a.id, 'revision', a.updated_at, 'currency', upper(a.currency::text),
        'startDate', opening.date, 'startCurrency', opening.balance_currency,
        'startCents', case when opening.balance_currency = upper(a.currency::text) then opening.balance_cents::text end,
        'endDate', closing.date, 'endCurrency', closing.balance_currency,
        'endCents', case when closing.balance_currency = upper(a.currency::text) then closing.balance_cents::text end
      ) order by a.id), '[]'::jsonb)
      from public.accounts a
      left join lateral (
        select b.date, b.balance_cents, b.balance_currency from public.account_balances b
        where b.household_id = a.household_id and b.account_id = a.id and b.date <= p_start
        order by b.date desc limit 1
      ) opening on true
      left join lateral (
        select b.date, b.balance_cents, b.balance_currency from public.account_balances b
        where b.household_id = a.household_id and b.account_id = a.id and b.date <= p_end
        order by b.date desc limit 1
      ) closing on true
      where a.household_id = p_household_id and a.id in (select public.current_visible_account_ids())
        and a.deleted_at is null and a.merged_into_account_id is null and a.include_in_net_worth
    ),
    'openingRates', (select coalesce(jsonb_agg(to_jsonb(rate)), '[]'::jsonb) from public.read_reference_rates(p_start) rate),
    'closingRates', (select coalesce(jsonb_agg(to_jsonb(rate)), '[]'::jsonb) from public.read_reference_rates(p_end) rate)
  );
end;
$$;

revoke all on function public.read_historical_currency_balances(uuid, uuid, date, date) from public, anon;
grant execute on function public.read_historical_currency_balances(uuid, uuid, date, date) to authenticated;
notify pgrst, 'reload schema';
