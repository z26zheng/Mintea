create schema mintea_connect_balance;
revoke all on schema mintea_connect_balance from public, anon, authenticated, service_role;

-- A provider reservation is charged in mintea_plaid_balance. This receipt
-- tracks the separate customer benefit and carries no provider data.
create table mintea_connect_balance.attempts (
  household_id uuid not null references public.households(id) on delete cascade,
  request_id uuid not null,
  user_id uuid references auth.users(id) on delete set null,
  item_id uuid references public.plaid_items(id) on delete set null,
  membership_token uuid not null,
  session_id uuid not null,
  lease_id uuid not null unique default gen_random_uuid(),
  month_start date not null,
  attempt_number integer not null check (attempt_number between 1 and 2),
  started_at timestamptz not null,
  expires_at timestamptz not null check (expires_at > started_at),
  state text not null default 'pending'
    check (state in ('pending','completed','incomplete','failed','unconfirmed','unavailable')),
  observed_at timestamptz,
  primary key (household_id, request_id),
  unique (household_id, month_start, attempt_number),
  check ((state = 'completed') = (observed_at is not null))
);
create unique index connect_balance_one_completed_month
  on mintea_connect_balance.attempts(household_id, month_start) where state = 'completed';
create index connect_balance_live_attempt
  on mintea_connect_balance.attempts(household_id, expires_at) where state in ('pending','unconfirmed');
alter table mintea_connect_balance.attempts enable row level security;
revoke all on mintea_connect_balance.attempts from public, anon, authenticated, service_role;

create function mintea_connect_balance.month_start(p_time timestamptz)
returns date language sql immutable set search_path = '' as $$
  select date_trunc('month', p_time at time zone 'UTC')::date;
$$;

create function mintea_connect_balance.month_end(p_month date)
returns timestamptz language sql immutable set search_path = '' as $$
  select (p_month + interval '1 month') at time zone 'UTC';
$$;

create function mintea_connect_balance.item_is_eligible(p_item public.plaid_items)
returns boolean language sql stable set search_path = '' as $$
  select p_item.status = 'good' and p_item.plaid_environment = 'production'
    and not p_item.setup_pending and p_item.disconnect_requested_at is null
    and p_item.realtime_balance_error_code is null
    and (p_item.consent_expires_at is null or p_item.consent_expires_at > statement_timestamp())
    and exists (select 1 from public.plaid_item_secrets s
      where s.item_id = p_item.id and nullif(s.access_token, '') is not null)
    and exists (select 1 from public.accounts a where a.plaid_item_id = p_item.id
      and a.household_id = p_item.household_id and a.owner_user_id = p_item.owner_user_id
      and a.plaid_account_id is not null and a.deleted_at is null and not a.is_manual);
$$;

create function mintea_connect_balance.receipt(p_attempt mintea_connect_balance.attempts, p_now timestamptz)
returns table (status text, resets_at timestamptz, retry_at timestamptz, observed_at timestamptz)
language sql stable set search_path = '' as $$
  select case when p_attempt.state <> 'pending' then p_attempt.state
      when p_attempt.expires_at > p_now then 'in_progress' else 'unconfirmed' end,
    mintea_connect_balance.month_end(p_attempt.month_start),
    case when p_attempt.state in ('pending','unconfirmed') and p_attempt.expires_at > p_now
      then p_attempt.expires_at end,
    p_attempt.observed_at;
$$;

create function mintea_connect_balance.quota(p_household_id uuid, p_now timestamptz)
returns table (status text, resets_at timestamptz, retry_at timestamptz, attempts_remaining integer)
language plpgsql set search_path = '' as $$
declare
  limits mintea_plaid_balance.policy%rowtype;
  current_month date := mintea_connect_balance.month_start(p_now);
  used boolean;
  paid_through timestamptz;
begin
  resets_at := mintea_connect_balance.month_end(current_month);
  paid_through := mintea_billing.coverage_ends_at(p_household_id);
  select * into limits from mintea_plaid_balance.policy b where b.singleton;
  if paid_through is null or not exists (
      select 1 from mintea_connect.policy p where p.household_id = p_household_id and p.enabled
    ) or limits.enabled is not true or limits.household_monthly_limit is null or limits.service_monthly_limit is null then
    status := 'disabled';
    attempts_remaining := 0;
    return next;
    return;
  end if;

  select 2 - count(*)::integer, coalesce(bool_or(a.state = 'completed'), false),
    max(a.expires_at) filter (where a.state in ('pending','unconfirmed') and a.expires_at > p_now)
    into attempts_remaining, used, retry_at
    from mintea_connect_balance.attempts a where a.household_id = p_household_id and a.month_start = current_month;
  if used then
    status := 'used';
    attempts_remaining := 0;
  elsif retry_at is not null then
    status := 'in_progress';
  elsif attempts_remaining = 0 or least(resets_at - interval '30 seconds', paid_through - interval '25 seconds') <= p_now
    or exists (select 1 from mintea_plaid_balance.service_usage u
      where u.month_start = current_month and u.requests >= limits.service_monthly_limit)
    or exists (select 1 from mintea_plaid_balance.household_usage u
      where u.month_start = current_month and u.household_id = p_household_id
        and u.requests >= limits.household_monthly_limit) then
    status := 'unavailable';
  else
    status := 'available';
  end if;
  return next;
end;
$$;

create function mintea_connect_balance.inspect(
  p_user_id uuid, p_household_id uuid, p_membership_token uuid, p_item_id uuid, p_request_id uuid,
  p_expected_resets_at timestamptz
) returns table (status text, resets_at timestamptz, retry_at timestamptz, observed_at timestamptz)
language plpgsql set search_path = '' as $$
declare
  target public.plaid_items%rowtype;
  attempt mintea_connect_balance.attempts%rowtype;
  allowance record;
  checked_at timestamptz := clock_timestamp();
begin
  resets_at := mintea_connect_balance.month_end(mintea_connect_balance.month_start(checked_at));
  select * into target from public.plaid_items i
    where i.id = p_item_id and i.household_id = p_household_id and i.owner_user_id = p_user_id
      and i.disconnect_requested_at is null and i.status <> 'revoked';
  if found and p_request_id is not null then
    select * into attempt from mintea_connect_balance.attempts a
      where a.household_id = p_household_id and a.request_id = p_request_id;
    if found then
      if attempt.user_id = p_user_id and attempt.item_id = target.id and attempt.membership_token = p_membership_token then
        return query select r.* from mintea_connect_balance.receipt(attempt, checked_at) r;
      else
        status := 'unavailable';
        return next;
      end if;
      return;
    end if;
  end if;

  select * into strict allowance from mintea_connect_balance.quota(p_household_id, checked_at);
  if allowance.status = 'disabled' then
    status := 'disabled';
  elsif p_expected_resets_at is not null and p_expected_resets_at is distinct from resets_at then
    status := 'period_changed';
  elsif mintea_connect_balance.item_is_eligible(target) is not true then
    status := 'unavailable';
  elsif allowance.status <> 'available' then
    status := allowance.status;
    retry_at := allowance.retry_at;
  elsif greatest(target.balance_refresh_claimed_at, target.last_balance_refreshed_at) > checked_at - interval '1 hour' then
    status := 'cooldown';
    retry_at := greatest(target.balance_refresh_claimed_at, target.last_balance_refreshed_at) + interval '1 hour';
  elsif target.consent_expires_at - interval '25 seconds' <= checked_at then
    status := 'unavailable';
  else
    status := 'available';
  end if;
  return next;
end;
$$;

create function public.read_connect_balance_quota(p_user_id uuid, p_household_id uuid, p_session_id uuid, p_aal text)
returns table (status text, resets_at timestamptz, retry_at timestamptz, attempts_remaining integer)
language plpgsql security definer set search_path = '' as $$
begin
  perform mintea_billing.current_membership(p_user_id, p_household_id, p_session_id, p_aal);
  return query select r.* from mintea_connect_balance.quota(p_household_id, clock_timestamp()) r;
end;
$$;

create function public.read_connect_balance(
  p_user_id uuid, p_household_id uuid, p_session_id uuid, p_aal text, p_item_id uuid, p_request_id uuid
) returns table (status text, resets_at timestamptz, retry_at timestamptz, observed_at timestamptz)
language plpgsql security definer set search_path = '' as $$
declare member public.household_members%rowtype;
begin
  member := mintea_billing.current_membership(p_user_id, p_household_id, p_session_id, p_aal);
  return query select r.* from mintea_connect_balance.inspect(
    p_user_id, p_household_id, member.membership_token, p_item_id, p_request_id, null) r;
end;
$$;

create function public.begin_connect_balance(
  p_user_id uuid, p_household_id uuid, p_session_id uuid, p_aal text, p_item_id uuid, p_request_id uuid,
  p_expected_resets_at timestamptz
) returns table (status text, resets_at timestamptz, retry_at timestamptz, observed_at timestamptz,
  lease_id uuid, access_token text, dispatch_window_ms integer)
language plpgsql security definer set search_path = '' as $$
declare
  member public.household_members%rowtype;
  target public.plaid_items%rowtype;
  preview record;
  claim record;
  granted_lease uuid;
  current_month date;
  dispatch_deadline timestamptz;
  expiry timestamptz;
begin
  if p_request_id is null or p_expected_resets_at is null or not isfinite(p_expected_resets_at) then
    raise exception 'A confirmation and period are required' using errcode = '22023';
  end if;
  member := mintea_billing.current_membership(p_user_id, p_household_id, p_session_id, p_aal);
  -- Billing verification takes the same household lock. Keep the existing
  -- provider budget before the Item lock, as all its other callers do.
  perform 1 from mintea_billing.policy p where p.household_id = p_household_id for update;
  perform 1 from mintea_connect.policy p where p.household_id = p_household_id for share;
  perform 1 from mintea_plaid_balance.policy where singleton for update;
  select * into target from public.plaid_items i where i.id = p_item_id and i.household_id = p_household_id
    and i.owner_user_id = p_user_id for update;
  select * into strict preview from mintea_connect_balance.inspect(
    p_user_id, p_household_id, member.membership_token, p_item_id, p_request_id, p_expected_resets_at);
  status := preview.status;
  resets_at := preview.resets_at;
  retry_at := preview.retry_at;
  observed_at := preview.observed_at;
  if status <> 'available' then return next; return; end if;

  select * into strict claim from public.claim_plaid_production_balance(p_item_id, p_household_id);
  if claim.started_at is null then status := 'unavailable'; return next; return; end if;
  current_month := mintea_connect_balance.month_start(claim.started_at);
  dispatch_deadline := least(claim.expires_at,
    mintea_billing.coverage_ends_at(p_household_id) - interval '25 seconds',
    target.consent_expires_at - interval '25 seconds');
  expiry := least(resets_at, claim.expires_at + interval '35 seconds');
  insert into mintea_connect_balance.attempts as a
    (household_id, request_id, user_id, membership_token, session_id, item_id, month_start, attempt_number, started_at, expires_at)
    select p_household_id, p_request_id, p_user_id, member.membership_token, p_session_id, p_item_id,
      current_month, count(*)::integer + 1, claim.started_at, expiry
    from mintea_connect_balance.attempts previous where previous.household_id = p_household_id
      and previous.month_start = current_month
    returning a.lease_id into granted_lease;
  select s.access_token into access_token from public.plaid_item_secrets s where s.item_id = p_item_id for share;
  dispatch_window_ms := floor(extract(epoch from (dispatch_deadline - clock_timestamp())) * 1000)::integer;
  if dispatch_window_ms <= 0 or nullif(access_token, '') is null
    or mintea_billing.coverage_ends_at(p_household_id) is null then
    update mintea_connect_balance.attempts a set state = 'failed' where a.lease_id = granted_lease;
    access_token := null;
    dispatch_window_ms := null;
    status := 'failed';
  else
    status := 'dispatch';
    lease_id := granted_lease;
  end if;
  return next;
end;
$$;

create function public.finish_connect_balance(
  p_user_id uuid, p_household_id uuid, p_session_id uuid, p_aal text, p_item_id uuid, p_request_id uuid,
  p_lease_id uuid, p_outcome text, p_accounts jsonb
) returns table (status text, resets_at timestamptz, retry_at timestamptz, observed_at timestamptz)
language plpgsql security definer set search_path = '' as $$
declare
  member public.household_members%rowtype;
  attempt mintea_connect_balance.attempts%rowtype;
  target public.plaid_items%rowtype;
  result record;
  paid_through timestamptz;
  recorded text := p_outcome;
  recorded_at timestamptz;
begin
  if p_outcome is null or p_outcome not in ('received','failed','unconfirmed')
    or (p_outcome = 'received' and jsonb_typeof(p_accounts) is distinct from 'array')
    or (p_outcome <> 'received' and p_accounts is not null) then
    raise exception 'Invalid balance outcome' using errcode = '22023';
  end if;
  member := mintea_billing.current_membership(p_user_id, p_household_id, p_session_id, p_aal);
  perform 1 from mintea_billing.policy p where p.household_id = p_household_id for update;
  perform 1 from mintea_connect.policy p where p.household_id = p_household_id for share;
  select * into target from public.plaid_items i where i.id = p_item_id and i.household_id = p_household_id
    and i.owner_user_id = p_user_id for update;
  select * into attempt from mintea_connect_balance.attempts a where a.lease_id = p_lease_id
    and a.household_id = p_household_id and a.request_id = p_request_id and a.item_id = target.id
    and a.user_id = p_user_id and a.membership_token = member.membership_token and a.session_id = p_session_id
    for update;
  if not found then
    return query select 'unavailable'::text, mintea_connect_balance.month_end(
      mintea_connect_balance.month_start(clock_timestamp())), null::timestamptz, null::timestamptz;
    return;
  end if;
  if attempt.state <> 'pending' or attempt.expires_at <= clock_timestamp() then
    return query select r.* from mintea_connect_balance.receipt(attempt, clock_timestamp()) r;
    return;
  end if;

  paid_through := mintea_billing.coverage_ends_at(p_household_id);
  if recorded = 'received' then
    if paid_through is null or mintea_connect_balance.item_is_eligible(target) is not true
      or target.consent_expires_at <= clock_timestamp()
      or attempt.month_start <> mintea_connect_balance.month_start(clock_timestamp())
      or not exists (select 1 from mintea_connect.policy p where p.household_id = p_household_id and p.enabled)
      or exists (select 1 from mintea_connect_balance.attempts a where a.household_id = p_household_id
        and a.month_start = attempt.month_start and a.state = 'completed') then
      recorded := 'unavailable';
    else
      -- Keep the ledger write and the customer receipt in the same transaction.
      begin
        select * into strict result from public.apply_plaid_realtime_balance_observation(
          p_item_id, p_household_id, attempt.started_at, p_accounts);
        if clock_timestamp() >= least(attempt.expires_at, paid_through, target.consent_expires_at) then
          raise exception 'Balance observation expired before completion' using errcode = 'MBL01';
        end if;
        if not result.applied then
          recorded := 'unconfirmed';
        elsif result.accounts_updated > 0 and result.accounts_updated = result.accounts_expected then
          recorded := 'completed';
          recorded_at := attempt.started_at;
        else
          recorded := 'incomplete';
        end if;
      exception when sqlstate 'MBL01' or invalid_parameter_value then
        recorded := 'unconfirmed';
      end;
    end if;
  end if;
  update mintea_connect_balance.attempts a set state = recorded, observed_at = recorded_at
    where a.lease_id = p_lease_id returning * into attempt;
  return query select r.* from mintea_connect_balance.receipt(attempt, clock_timestamp()) r;
end;
$$;

revoke all on all functions in schema mintea_connect_balance from public, anon, authenticated, service_role;
revoke all on function public.read_connect_balance_quota(uuid,uuid,uuid,text),
  public.read_connect_balance(uuid,uuid,uuid,text,uuid,uuid),
  public.begin_connect_balance(uuid,uuid,uuid,text,uuid,uuid,timestamptz),
  public.finish_connect_balance(uuid,uuid,uuid,text,uuid,uuid,uuid,text,jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.read_connect_balance_quota(uuid,uuid,uuid,text),
  public.read_connect_balance(uuid,uuid,uuid,text,uuid,uuid),
  public.begin_connect_balance(uuid,uuid,uuid,text,uuid,uuid,timestamptz),
  public.finish_connect_balance(uuid,uuid,uuid,text,uuid,uuid,uuid,text,jsonb) to service_role;

do $release$
begin
  update mintea_deploy.backend set contract = '20261228030000', revision = null
    where singleton and contract = '20261228020000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
