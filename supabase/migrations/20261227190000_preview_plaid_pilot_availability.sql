-- Share the capacity checks between the timed reservation and its read-only preview.
create function mintea_plaid_pilot.available_units(
  p_limits mintea_plaid_pilot.policy, p_owner_id uuid, p_household_id uuid
) returns bigint language sql stable set search_path = '' as $$
  select least(p_limits.lifetime_limit - p_limits.spent,
    p_limits.household_lifetime_limit - (
      select count(*) from mintea_plaid_pilot.receipts where household_id = p_household_id))
  where p_limits.enabled is true
    and p_limits.reader_id = p_owner_id and p_limits.household_id = p_household_id
    and p_limits.lifetime_limit is not null and p_limits.household_lifetime_limit is not null
    and p_limits.spent is not null;
$$;

create function mintea_connect.window_evidence_is_consistent(p_window mintea_connect.provider_windows)
returns boolean language sql stable set search_path = '' as $$
  select p_window.reviewed_carry is null
    and p_window.exchanges between 0 and 2
    and p_window.starts between p_window.exchanges and 2
    and p_window.carried_slots >= 0
    and (select count(*) = p_window.starts and count(*) filter (where l.claimed) = p_window.exchanges
      from mintea_connect.link_starts l
      where l.household_id = p_window.household_id and l.starts_at = p_window.starts_at)
    and mintea_connect.inventory_slots(p_window.household_id, p_window.starts_at)
      <= p_window.carried_slots::bigint + p_window.exchanges;
$$;

create function mintea_connect.link_dispatch_budget_ms(
  p_window mintea_connect.provider_windows, p_available_units bigint, p_checked_at timestamptz
) returns bigint language sql stable set search_path = '' as $$
  -- Keep both dispatches for this login and an exchange for each pending start.
  -- Allow four hours for Link, 31 minutes for the public token and margin,
  -- and 30 seconds for dispatch before the provider period ends.
  select floor(extract(epoch from (p_window.ends_at - p_checked_at
    - interval '30 seconds' - interval '4 hours 31 minutes')) * 1000)::bigint
  where p_window.carried_slots::bigint + p_window.starts < 2
    and p_available_units >= 2 + p_window.starts - p_window.exchanges;
$$;

create or replace function mintea_connect.allow_reservation(
  p_household_id uuid, p_action text, p_timed_worker boolean, p_available_units bigint,
  p_owner_id uuid, p_session_id uuid, p_fingerprint text
)
returns table (admitted boolean, dispatch_budget_ms bigint, reservation_id uuid, awaiting_confirmation boolean)
language plpgsql set search_path = '' as $$
declare
  active boolean;
  allowance mintea_connect.provider_windows%rowtype;
  checked_at timestamptz;
  current_scope bytea;
  reservation uuid;
  exchange_cutoff timestamptz;
  pending boolean;
  budget_ms bigint;
begin
  select policy.enabled into active from mintea_connect.policy policy
    where policy.household_id = p_household_id for update;
  if not found then return query select true, null::bigint, null::uuid, false; return; end if;
  -- Earlier workers cannot enforce a dispatch cutoff or bind a signed
  -- Link result, even if they can still recover an existing receipt.
  if active is not true or p_timed_worker is not true then
    return query select false, null::bigint, null::uuid, false;
    return;
  end if;

  checked_at := clock_timestamp();
  begin
    select * into strict allowance from mintea_connect.provider_windows w
      where w.household_id = p_household_id and checked_at >= w.starts_at and checked_at < w.ends_at
      for update;
  exception when no_data_found or too_many_rows then
    return query select false, null::bigint, null::uuid, false;
    return;
  end;
  if mintea_connect.window_evidence_is_consistent(allowance) is not true
    or allowance.carried_slots::bigint + allowance.exchanges >= 2 then
    return query select false, null::bigint, null::uuid, false;
    return;
  end if;
  -- Both entry points already locked and verified the current session.
  -- Include the membership so leaving and rejoining cannot revive a start.
  select sha256(convert_to(p_owner_id::text || p_session_id::text || m.membership_token::text, 'UTF8'))
    into current_scope from public.household_members m
    where m.user_id = p_owner_id and m.household_id = p_household_id;
  if current_scope is null then
    return query select false, null::bigint, null::uuid, false;
    return;
  end if;
  if p_action = 'link' then
    budget_ms := mintea_connect.link_dispatch_budget_ms(allowance, p_available_units, clock_timestamp());
  elsif p_action = 'exchange' then
    -- The public token alone is not evidence of a reservation. Only a
    -- matching result from the verified webhook can authorize a new lease.
    select l.reservation_id, l.expires_at + interval '30 minutes' into reservation, exchange_cutoff
      from mintea_connect.link_starts l
      where l.household_id = p_household_id and l.starts_at = allowance.starts_at
        and l.scope_digest = current_scope and l.public_digest = decode(p_fingerprint, 'hex')
        and not l.claimed and l.settlement_digest is null for update;
    if not found then
      select exists (select 1 from mintea_connect.link_starts l
        where l.household_id = p_household_id and l.starts_at = allowance.starts_at
          and l.scope_digest = current_scope and l.link_digest is not null and l.public_digest is null
          and l.settlement_digest is null and l.expires_at + interval '30 minutes' > clock_timestamp())
        into pending;
      return query select false, null::bigint, null::uuid, pending;
      return;
    end if;
  else
    return query select false, null::bigint, null::uuid, false;
    return;
  end if;

  if p_action = 'exchange' then
    budget_ms := floor(extract(epoch from (least(allowance.ends_at, exchange_cutoff)
      - clock_timestamp() - interval '30 seconds')) * 1000);
  end if;
  if budget_ms is null or budget_ms <= 0 then
    return query select false, null::bigint, null::uuid, false;
    return;
  end if;
  if p_action = 'exchange' then
    update mintea_connect.link_starts l set claimed = true where l.reservation_id = reservation;
    update mintea_connect.provider_windows set exchanges = exchanges + 1
      where household_id = p_household_id and starts_at = allowance.starts_at;
  else
    reservation := gen_random_uuid();
    insert into mintea_connect.link_starts (reservation_id, household_id, starts_at, scope_digest, owner_digest)
      values (reservation, p_household_id, allowance.starts_at, current_scope,
        sha256(convert_to(p_owner_id::text || p_household_id::text, 'UTF8')));
    update mintea_connect.provider_windows set starts = starts + 1
      where household_id = p_household_id and starts_at = allowance.starts_at;
  end if;
  return query select true, budget_ms, reservation, false;
end;
$$;

create or replace function mintea_plaid_pilot.reserve_with_deadline(
  p_owner_id uuid, p_household_id uuid, p_action text, p_timed_worker boolean,
  p_session_id uuid, p_fingerprint text
)
returns table (admitted boolean, dispatch_budget_ms bigint, reservation_id uuid, awaiting_confirmation boolean)
language plpgsql set search_path = '' as $$
declare
  limits mintea_plaid_pilot.policy%rowtype;
  required_units integer := case when p_action = 'link' then 2 else 1 end;
  available_units bigint;
  claim record;
begin
  select * into limits from mintea_plaid_pilot.policy where singleton for update;
  available_units := mintea_plaid_pilot.available_units(limits, p_owner_id, p_household_id);
  if available_units is null or available_units < required_units then
    return query select false, null::bigint, null::uuid, false;
    return;
  end if;
  select * into strict claim from mintea_connect.allow_reservation(p_household_id, p_action, p_timed_worker,
    available_units, p_owner_id, p_session_id, p_fingerprint);
  if claim.admitted then
    update mintea_plaid_pilot.policy set spent = spent + 1 where singleton;
    insert into mintea_plaid_pilot.receipts (household_id, action) values (p_household_id, p_action);
  end if;
  return query select claim.admitted, claim.dispatch_budget_ms, claim.reservation_id, claim.awaiting_confirmation;
end;
$$;

-- The worker supplies the verified reader, household and current session.
-- All inputs are checked against one snapshot, with no reservation or lock.
create function public.read_plaid_pilot_availability_v1(
  p_owner_id uuid, p_household_id uuid, p_session_id uuid, p_aal text
) returns table (availability text, period_ends_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
declare
  checked_at constant timestamptz := statement_timestamp();
  available_units bigint;
  active boolean;
  allowance mintea_connect.provider_windows%rowtype;
begin
  availability := 'unavailable';
  period_ends_at := null;

  if not exists (
    select 1 from auth.users u
    join public.profiles p on p.id = u.id
    join public.households h on h.id = p.household_id
    join public.household_members m on m.user_id = u.id and m.household_id = h.id
    join auth.sessions s on s.id = p_session_id and s.user_id = u.id
    where u.id = p_owner_id and h.id = p_household_id and h.plaid_environment = 'production'
      and m.role in ('owner', 'member') and m.membership_token is not null
      and p_aal in ('aal1', 'aal2') and (p_aal <> 'aal2' or s.aal::text = 'aal2')
      and coalesce((to_jsonb(s)->>'not_after')::timestamptz > checked_at, true)
      and public.financial_mfa_authorized_for_session(p_owner_id, p_session_id, p_aal) is true
      and not exists (select 1 from public.account_deletion_requests d where d.user_id = u.id
        or (d.household_id = h.id and d.outcome = 'household-deleted' and d.database_completed_at is null))
  ) then
    return next;
    return;
  end if;

  select mintea_plaid_pilot.available_units(limits, p_owner_id, p_household_id)
    into available_units from mintea_plaid_pilot.policy limits where singleton;
  if available_units is null then
    return next;
    return;
  end if;

  select policy.enabled into active from mintea_connect.policy policy
    where policy.household_id = p_household_id;
  if not found then
    -- The existing lifetime-only pilot has no provider period to show.
    if available_units >= 2 then availability := 'available'; end if;
  elsif active is true then
    begin
      select * into strict allowance from mintea_connect.provider_windows w
        where w.household_id = p_household_id and checked_at >= w.starts_at and checked_at < w.ends_at;
    exception
      when no_data_found then
        return next;
        return;
      when too_many_rows then
        availability := 'unknown';
        return next;
        return;
    end;
    if mintea_connect.window_evidence_is_consistent(allowance) is not true then
      availability := 'unknown';
    else
      period_ends_at := allowance.ends_at;
      if mintea_connect.link_dispatch_budget_ms(allowance, available_units, checked_at) > 0 then
        availability := 'available';
      end if;
    end if;
  end if;
  return next;
end;
$$;

revoke all on function mintea_plaid_pilot.available_units(mintea_plaid_pilot.policy, uuid, uuid),
  mintea_connect.window_evidence_is_consistent(mintea_connect.provider_windows),
  mintea_connect.link_dispatch_budget_ms(mintea_connect.provider_windows, bigint, timestamptz),
  public.read_plaid_pilot_availability_v1(uuid, uuid, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.read_plaid_pilot_availability_v1(uuid, uuid, uuid, text) to service_role;

do $release$
begin
  update mintea_deploy.backend set contract = '20261227190000', revision = null
    where singleton and contract = '20261227180000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
