-- Paid Connect shares the provider inventory and the audited service-wide
-- dispatch ceiling with the grandfathered pilot. Billing enrollment selects
-- the lane; a paused or lapsed paid household cannot reenter the pilot.
alter table mintea_connect.link_starts add column paid boolean not null default false;

-- Fund both dispatches for each remaining Link and one for each already
-- reserved Link. All claims and checkout readiness take the global budget lock.
create function mintea_connect.paid_reserved_units(p_checked_at timestamptz)
returns bigint language sql stable set search_path = '' as $$
  select coalesce(sum(2 * greatest(0, 2 - w.carried_slots::bigint - w.starts) + w.starts - w.exchanges), 0)::bigint
  from mintea_connect.provider_windows w join mintea_connect.policy p using (household_id)
  where p.enabled and w.starts_at <= p_checked_at and w.ends_at > p_checked_at and w.reviewed_carry is null
    and mintea_billing.is_managed(w.household_id) is true;
$$;

create function mintea_connect.paid_window_is_funded(
  p_window mintea_connect.provider_windows, p_checked_at timestamptz
) returns boolean language sql stable set search_path = '' as $$
  select p_window.household_id is not null and p_window.starts_at <= p_checked_at
    and p_window.ends_at > p_checked_at and p_window.carried_slots::bigint + p_window.exchanges <= 2
    and mintea_connect.window_evidence_is_consistent(p_window) is true
    and exists (
      select 1 from mintea_plaid_pilot.policy budget
      where budget.singleton and budget.enabled
        and budget.spent = (select count(*) from mintea_plaid_pilot.receipts)
        and budget.lifetime_limit - budget.spent >= mintea_connect.paid_reserved_units(p_checked_at)
    );
$$;

create function mintea_connect.lock_funded_paid_window(p_household_id uuid)
returns mintea_connect.provider_windows language plpgsql set search_path = '' as $$
declare
  checked_at timestamptz;
  allowance mintea_connect.provider_windows%rowtype;
begin
  if mintea_billing.is_managed(p_household_id) is not true then return null; end if;
  perform 1 from mintea_plaid_pilot.policy where singleton and enabled for update;
  if not found then return null; end if;
  perform 1 from mintea_connect.policy p join public.households h on h.id = p.household_id
    where p.household_id = p_household_id and p.enabled and h.plaid_environment = 'production' for update of p;
  if not found then return null; end if;
  checked_at := clock_timestamp();
  select * into strict allowance from mintea_connect.provider_windows w
    where w.household_id = p_household_id and w.starts_at <= checked_at and w.ends_at > checked_at for update;
  if mintea_connect.paid_window_is_funded(allowance, checked_at) is not true then return null; end if;
  return allowance;
exception when no_data_found or too_many_rows then return null;
end;
$$;

-- A carried provider charge is not necessarily usable inventory. Reuse
-- this predicate when reviewing funding and when presenting checkout.
create function mintea_connect.has_paid_checkout_bank(p_household_id uuid, p_checked_at timestamptz)
returns boolean language sql stable set search_path = '' as $$
  select exists (
    select 1 from public.plaid_items i
    join public.profiles profile on profile.id = i.owner_user_id and profile.household_id = i.household_id
    join public.household_members member on member.user_id = i.owner_user_id and member.household_id = i.household_id
    where i.household_id = p_household_id and i.plaid_environment = 'production'
      and i.status = 'good' and not i.setup_pending and i.disconnect_requested_at is null
      and (i.consent_expires_at is null or i.consent_expires_at > p_checked_at + interval '25 seconds')
      and i.error_code is distinct from 'ITEM_NOT_SUPPORTED'
      and i.error_code is distinct from 'INSTITUTION_NO_LONGER_SUPPORTED'
      and i.cached_balance_error_code is null and i.realtime_balance_error_code is null
      and exists (select 1 from public.plaid_item_secrets secret
        where secret.item_id = i.id and nullif(secret.access_token, '') is not null)
      and not exists (select 1 from public.account_deletion_requests deletion where deletion.user_id = i.owner_user_id)
      and exists (select 1 from public.accounts account
        where account.plaid_item_id = i.id and account.household_id = i.household_id and account.owner_user_id = i.owner_user_id
          and account.plaid_account_id is not null and not account.is_manual
          and account.deleted_at is null and account.merged_into_account_id is null)
  );
$$;

-- Require usable saved service or a funded seat for a new login.
create function mintea_connect.paid_checkout_available(p_household_id uuid)
returns boolean language plpgsql set search_path = '' as $$
declare
  allowance mintea_connect.provider_windows%rowtype := mintea_connect.lock_funded_paid_window(p_household_id);
  available_units bigint;
begin
  if allowance.household_id is null then return false; end if;
  select budget.lifetime_limit - budget.spent into available_units
    from mintea_plaid_pilot.policy budget where budget.singleton;
  return coalesce(mintea_connect.link_dispatch_budget_ms(allowance, available_units, clock_timestamp()) > 0, false)
    or mintea_connect.has_paid_checkout_bank(p_household_id, clock_timestamp());
end;
$$;

create or replace function mintea_plaid_pilot.available_units(
  p_limits mintea_plaid_pilot.policy, p_owner_id uuid, p_household_id uuid
) returns bigint language sql stable set search_path = '' as $$
  select least(p_limits.lifetime_limit - p_limits.spent - mintea_connect.paid_reserved_units(statement_timestamp()),
    p_limits.household_lifetime_limit - (
      select count(*) from mintea_plaid_pilot.receipts where household_id = p_household_id))
  where mintea_billing.is_managed(p_household_id) is false
    and p_limits.enabled is true
    and p_limits.reader_id = p_owner_id and p_limits.household_id = p_household_id
    and p_limits.lifetime_limit is not null and p_limits.household_lifetime_limit is not null
    and p_limits.spent = (select count(*) from mintea_plaid_pilot.receipts);
$$;

create or replace function mintea_connect.keep_start()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' and exists (select 1 from mintea_connect.provider_windows w
      where w.household_id = old.household_id and w.starts_at = old.starts_at and w.reviewed_carry is not null) then
    return old;
  end if;
  if tg_op = 'UPDATE' and (new.reservation_id, new.household_id, new.starts_at, new.scope_digest, new.owner_digest, new.paid)
      is not distinct from (old.reservation_id, old.household_id, old.starts_at, old.scope_digest, old.owner_digest, old.paid)
    and old.settlement_digest is null then
    if new.settlement_digest is not null then
      if old.expires_at + interval '31 minutes' <= clock_timestamp()
        and (new.link_digest, new.public_digest, new.expires_at, new.claimed)
          is not distinct from (old.link_digest, old.public_digest, old.expires_at, old.claimed) then
        return new;
      end if;
    elsif not old.claimed and
      (old.link_digest is null or (old.link_digest = new.link_digest and old.expires_at = new.expires_at))
      and (old.public_digest is null or old.public_digest = new.public_digest) then
      return new;
    end if;
  end if;
  raise exception 'An active Connect reservation cannot be replaced' using errcode = '23514';
end;
$$;

create function mintea_connect.allow_window_reservation(
  p_household_id uuid, p_action text, p_timed_worker boolean, p_available_units bigint,
  p_owner_id uuid, p_session_id uuid, p_fingerprint text, p_paid boolean, p_coverage_end timestamptz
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
  if not found then return query select not p_paid, null::bigint, null::uuid, false; return; end if;
  -- Earlier workers cannot enforce a dispatch cutoff or bind a signed
  -- Link result, even if they can still recover an existing receipt.
  if active is not true or p_timed_worker is not true
    or (p_paid and p_coverage_end is null) then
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
    if p_paid and budget_ms is not null then
      budget_ms := least(budget_ms,
        floor(extract(epoch from (p_coverage_end - clock_timestamp() - interval '4 hours 31 minutes 30 seconds')) * 1000)::bigint);
    end if;
  elsif p_action = 'exchange' then
    -- The public token alone is not evidence of a reservation. Only a
    -- matching result from the verified webhook can authorize a new lease.
    select l.reservation_id, l.expires_at + interval '30 minutes' into reservation, exchange_cutoff
      from mintea_connect.link_starts l
      where l.household_id = p_household_id and l.starts_at = allowance.starts_at
        and l.scope_digest = current_scope and l.paid = p_paid and l.public_digest = decode(p_fingerprint, 'hex')
        and not l.claimed and l.settlement_digest is null for update;
    if not found then
      select exists (select 1 from mintea_connect.link_starts l
        where l.household_id = p_household_id and l.starts_at = allowance.starts_at
          and l.scope_digest = current_scope and l.paid = p_paid and l.link_digest is not null and l.public_digest is null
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
    budget_ms := floor(extract(epoch from (least(allowance.ends_at, exchange_cutoff, p_coverage_end)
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
    insert into mintea_connect.link_starts (reservation_id, household_id, starts_at, scope_digest, owner_digest, paid)
      values (reservation, p_household_id, allowance.starts_at, current_scope,
        sha256(convert_to(p_owner_id::text || p_household_id::text, 'UTF8')), p_paid);
    update mintea_connect.provider_windows set starts = starts + 1
      where household_id = p_household_id and starts_at = allowance.starts_at;
  end if;
  return query select true, budget_ms, reservation, false;
end;
$$;

create or replace function mintea_connect.allow_reservation(
  p_household_id uuid, p_action text, p_timed_worker boolean, p_available_units bigint,
  p_owner_id uuid, p_session_id uuid, p_fingerprint text
) returns table (admitted boolean, dispatch_budget_ms bigint, reservation_id uuid, awaiting_confirmation boolean)
language plpgsql set search_path = '' as $$
begin
  return query select * from mintea_connect.allow_window_reservation($1,$2,$3,$4,$5,$6,$7,false,null);
end;
$$;

create function mintea_connect.reserve_paid(
  p_owner_id uuid, p_household_id uuid, p_action text, p_session_id uuid, p_fingerprint text
) returns table (admitted boolean, dispatch_budget_ms bigint, reservation_id uuid, awaiting_confirmation boolean)
language plpgsql set search_path = '' as $$
declare
  allowance mintea_connect.provider_windows%rowtype := mintea_connect.lock_funded_paid_window(p_household_id);
  coverage_end timestamptz;
  available_units bigint;
  claim record;
begin
  if allowance.household_id is null then
    return query select false, null::bigint, null::uuid, false;
    return;
  end if;
  coverage_end := mintea_billing.coverage_ends_at(p_household_id);
  if coverage_end is null or coverage_end <= clock_timestamp() + interval '30 seconds' then
    return query select false, null::bigint, null::uuid, false;
    return;
  end if;
  select budget.lifetime_limit - budget.spent into available_units
    from mintea_plaid_pilot.policy budget where budget.singleton;
  select * into strict claim from mintea_connect.allow_window_reservation(
    p_household_id, p_action, true, available_units, p_owner_id, p_session_id, p_fingerprint, true, coverage_end);
  if claim.admitted then
    update mintea_plaid_pilot.policy set spent = spent + 1 where singleton;
    insert into mintea_plaid_pilot.receipts (household_id, action) values (p_household_id, p_action);
  end if;
  return query select claim.admitted, claim.dispatch_budget_ms, claim.reservation_id, claim.awaiting_confirmation;
end;
$$;

create or replace function public.register_plaid_pilot_link(
  p_reservation_id uuid, p_link_fingerprint text, p_expires_at timestamptz,
  p_owner_id uuid, p_household_id uuid, p_session_id uuid, p_aal text
) returns boolean language plpgsql security definer set search_path = '' as $$
declare
  issued bytea;
  cutoff timestamptz;
  previous bytea;
  paid_start boolean;
  coverage_end timestamptz;
begin
  if p_link_fingerprint is null or p_link_fingerprint !~ '^[a-f0-9]{64}$'
    or p_expires_at is null or not isfinite(p_expires_at) then return false; end if;
  -- The provider call ran after admission. Take the deletion and membership
  -- locks again before releasing anything to the user. An unregistered
  -- start cannot be handed to a deleted or changed reader.
  if not public.plaid_exchange_scope_is_current(p_owner_id, p_household_id, 'production', p_session_id, p_aal) then
    return false;
  end if;
  issued := decode(p_link_fingerprint, 'hex');
  select w.ends_at, l.link_digest, l.paid into cutoff, previous, paid_start from mintea_connect.link_starts l
    join mintea_connect.provider_windows w using (household_id, starts_at)
    join mintea_connect.policy p using (household_id)
    join public.household_members m on m.household_id = l.household_id and m.user_id = p_owner_id
    where l.reservation_id = p_reservation_id and p.enabled and not l.claimed
      and l.household_id = p_household_id and l.settlement_digest is null
      and l.owner_digest = sha256(convert_to(p_owner_id::text || p_household_id::text, 'UTF8'))
      and l.scope_digest = sha256(convert_to(p_owner_id::text || p_session_id::text || m.membership_token::text, 'UTF8'))
      and w.reviewed_carry is null for update of w, l;
  if not found or p_expires_at <= clock_timestamp() or p_expires_at > clock_timestamp() + interval '4 hours 30 seconds'
    or p_expires_at > cutoff - interval '30 minutes 30 seconds' then return false; end if;
  if paid_start is distinct from mintea_billing.is_managed(p_household_id) then return false; end if;
  if paid_start then
    coverage_end := mintea_billing.coverage_ends_at(p_household_id);
    if coverage_end is null or p_expires_at > coverage_end - interval '30 minutes 30 seconds' then return false; end if;
  end if;
  if previous is not null then return previous = issued; end if;
  update mintea_connect.link_starts set link_digest = issued, expires_at = p_expires_at where reservation_id = p_reservation_id;
  return found;
exception when unique_violation then return false;
end;
$$;

create function mintea_connect.begin_live_exchange(
  p_owner_id uuid, p_household_id uuid, p_fingerprint text, p_environment text, p_session_id uuid, p_aal text,
  p_claim_production boolean, p_timed_worker boolean, p_paid boolean
) returns table (phase text, claim_id uuid, dispatch_budget_ms bigint)
language plpgsql set search_path = '' as $$
declare
  receipt public.plaid_exchange_requests%rowtype;
  current_membership uuid;
  claim record;
begin
  if p_fingerprint is null or p_fingerprint !~ '^[a-f0-9]{64}$' then
    raise exception 'Invalid Link attempt' using errcode = '22023';
  end if;
  if not public.plaid_exchange_scope_is_current(p_owner_id, p_household_id, p_environment, p_session_id, p_aal) then
    raise exception 'Could not verify the bank connection scope' using errcode = '42501';
  end if;
  select m.membership_token into strict current_membership from public.household_members m
    where m.user_id = p_owner_id and m.household_id = p_household_id;

  select * into receipt from public.plaid_exchange_requests r where r.owner_user_id = p_owner_id
    and r.token_fingerprint = p_fingerprint for update;
  if found then
    if receipt.household_id <> p_household_id or receipt.environment <> p_environment
      or receipt.session_id is distinct from p_session_id or receipt.membership_token is distinct from current_membership
      or receipt.closed_at is not null
      or receipt.reconciliation_required or receipt.cleanup_reserved_at is not null then
      return query select 'review', null::uuid, null::bigint;
    elsif receipt.local_item_id is not null or receipt.provider_access_token is not null then
      return query select 'resume', receipt.attempt_id, null::bigint;
    elsif receipt.lease_expires_at > clock_timestamp() then
      return query select 'busy', null::uuid, null::bigint;
    else
      -- A lost exchange reply may have consumed the public token. Keep its
      -- receipt and never issue the same exchange again after a timeout.
      return query select 'review', null::uuid, null::bigint;
    end if;
    return;
  end if;

  if p_environment = 'production' then
    if not p_claim_production then
      -- Legacy workers can resume a saved grant but cannot dispatch new work.
      return query select 'fresh', null::uuid, null::bigint;
      return;
    end if;
    if p_paid then
      select * into strict claim from mintea_connect.reserve_paid(p_owner_id, p_household_id, 'exchange',
        p_session_id, p_fingerprint);
    else
      select * into strict claim from mintea_plaid_pilot.reserve_with_deadline(p_owner_id, p_household_id, 'exchange',
        p_timed_worker, p_session_id, p_fingerprint);
    end if;
    if claim.awaiting_confirmation then
      return query select 'pending', null::uuid, null::bigint;
      return;
    end if;
    if not claim.admitted then
      return query select 'paused', null::uuid, null::bigint;
      return;
    end if;
  else
    select null::bigint as dispatch_budget_ms into claim;
  end if;

  -- Fresh Production leases and the budget debit commit together.
  insert into public.plaid_exchange_requests
    (owner_user_id, token_fingerprint, household_id, environment, session_id, membership_token, attempt_id, lease_expires_at)
  values (p_owner_id, p_fingerprint, p_household_id, p_environment, p_session_id, current_membership, gen_random_uuid(),
    clock_timestamp() + interval '90 seconds') returning * into receipt;
  -- A response can arrive after the operator has reconciled an expired
  -- lease. Even without a Connect window, never dispatch a fresh exchange
  -- that lacks the transport timeout plus five seconds for staging. LEAST
  -- ignores the null provider cutoff for ordinary pilot households.
  return query select 'exchange', receipt.attempt_id,
    case when p_environment = 'production' and p_timed_worker then
      least(claim.dispatch_budget_ms,
        floor(extract(epoch from (receipt.lease_expires_at - clock_timestamp() - interval '30 seconds')) * 1000)::bigint)
    else null::bigint end;
end;
$$;

create or replace function mintea_plaid_pilot.begin_exchange_with_deadline(
  p_owner_id uuid, p_household_id uuid, p_fingerprint text, p_environment text, p_session_id uuid, p_aal text,
  p_claim_production boolean, p_timed_worker boolean
) returns table (phase text, claim_id uuid, dispatch_budget_ms bigint)
language plpgsql set search_path = '' as $$
begin
  return query select * from mintea_connect.begin_live_exchange($1,$2,$3,$4,$5,$6,$7,$8,false);
end;
$$;

-- Only workers explicitly configured for paid Connect call these entry points.
-- The database selects the lane from the current household's billing policy.
create function public.claim_plaid_live_link_v3(
  p_owner_id uuid, p_household_id uuid, p_session_id uuid, p_aal text, p_allow_pilot boolean
) returns table (admitted boolean, dispatch_budget_ms bigint, reservation_id uuid)
language plpgsql security definer set search_path = '' as $$
begin
  if not public.plaid_exchange_scope_is_current(p_owner_id, p_household_id, 'production', p_session_id, p_aal) then
    return query select false, null::bigint, null::uuid;
    return;
  end if;
  if mintea_billing.is_managed(p_household_id) is true then
    return query select claim.admitted, claim.dispatch_budget_ms, claim.reservation_id
      from mintea_connect.reserve_paid(p_owner_id, p_household_id, 'link', p_session_id, null) claim;
  elsif p_allow_pilot is true then
    return query select * from public.claim_plaid_pilot_link_v2($1,$2,$3,$4);
  else
    return query select false, null::bigint, null::uuid;
  end if;
end;
$$;

create function public.claim_plaid_live_exchange_v3(
  p_owner_id uuid, p_household_id uuid, p_fingerprint text, p_environment text, p_session_id uuid, p_aal text,
  p_allow_pilot boolean
) returns table (phase text, claim_id uuid, dispatch_budget_ms bigint)
language plpgsql security definer set search_path = '' as $$
begin
  if p_environment is distinct from 'production' then return; end if;
  if mintea_billing.is_managed(p_household_id) is true then
    return query select * from mintea_connect.begin_live_exchange($1,$2,$3,$4,$5,$6,true,true,true);
  elsif p_allow_pilot is true then
    return query select * from public.claim_plaid_pilot_exchange_v2($1,$2,$3,$4,$5,$6);
  else
    return query select 'paused', null::uuid, null::bigint;
  end if;
end;
$$;

create function mintea_connect.read_live_availability(
  p_owner_id uuid, p_household_id uuid, p_session_id uuid, p_aal text, p_paid boolean
) returns table (availability text, period_ends_at timestamptz)
language plpgsql stable set search_path = '' as $$
declare
  checked_at constant timestamptz := statement_timestamp();
  available_units bigint;
  active boolean;
  coverage_end timestamptz;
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

  if p_paid then
    coverage_end := mintea_billing.coverage_ends_at(p_household_id);
    if coverage_end is null then return next; return; end if;
    select limits.lifetime_limit - limits.spent into available_units
      from mintea_plaid_pilot.policy limits where singleton and limits.enabled;
  else
    select mintea_plaid_pilot.available_units(limits, p_owner_id, p_household_id)
      into available_units from mintea_plaid_pilot.policy limits where singleton;
  end if;
  if available_units is null then
    return next;
    return;
  end if;

  select policy.enabled into active from mintea_connect.policy policy
    where policy.household_id = p_household_id;
  if not found then
    -- The existing lifetime-only pilot has no provider period to show.
    if not p_paid and available_units >= 2 then availability := 'available'; end if;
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
    elsif not p_paid or mintea_connect.paid_window_is_funded(allowance, checked_at) is true then
      period_ends_at := allowance.ends_at;
      if mintea_connect.link_dispatch_budget_ms(allowance, available_units, checked_at) > 0
        and (not p_paid or coverage_end > checked_at + interval '4 hours 31 minutes 30 seconds') then
        availability := 'available';
      end if;
    end if;
  end if;
  return next;
end;
$$;

create or replace function public.read_plaid_pilot_availability_v1(
  p_owner_id uuid, p_household_id uuid, p_session_id uuid, p_aal text
) returns table (availability text, period_ends_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
  return query select * from mintea_connect.read_live_availability($1,$2,$3,$4,false);
end;
$$;

create function public.read_plaid_live_availability_v3(
  p_owner_id uuid, p_household_id uuid, p_session_id uuid, p_aal text, p_allow_pilot boolean
) returns table (availability text, period_ends_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
  if mintea_billing.is_managed(p_household_id) is true then
    return query select * from mintea_connect.read_live_availability($1,$2,$3,$4,true);
  elsif p_allow_pilot is true then
    return query select * from public.read_plaid_pilot_availability_v1($1,$2,$3,$4);
  else
    return query select 'unavailable', null::timestamptz;
  end if;
end;
$$;

-- Read only the relative dispatch budget for one current Item. NULL keeps
-- old production and sandbox behavior, and zero pauses provider refresh.
create function public.read_plaid_automation_budget_v1(p_item_id uuid, p_household_id uuid)
returns bigint language plpgsql stable security definer set search_path = '' as $$
declare
  item_environment public.plaid_items.plaid_environment%type;
  consent_end timestamptz;
  coverage_end timestamptz;
begin
  select i.plaid_environment, i.consent_expires_at into item_environment, consent_end from public.plaid_items i
    where i.id = p_item_id and i.household_id = p_household_id
      and i.disconnect_requested_at is null and i.status <> 'revoked';
  if not found then return 0; end if;
  if item_environment <> 'production' or mintea_billing.is_managed(p_household_id) is false then return null; end if;
  if not exists (select 1 from mintea_connect.policy p where p.household_id = p_household_id and p.enabled) then
    return 0;
  end if;
  coverage_end := mintea_billing.bank_automation_ends_at(p_household_id, p_item_id);
  if coverage_end is null then return 0; end if;
  -- Plaid does not always supply a consent deadline. Honor known dates
  -- without changing explicit repair or grandfathered and Sandbox work.
  coverage_end := least(coverage_end, consent_end);
  -- The relative budget discloses no purchase identifier, amount or record.
  return least(395000, greatest(0, floor(extract(epoch from (coverage_end - statement_timestamp())) * 1000)))::bigint;
end;
$$;

revoke all on function mintea_connect.paid_reserved_units(timestamptz),
  mintea_connect.paid_window_is_funded(mintea_connect.provider_windows,timestamptz),
  mintea_connect.lock_funded_paid_window(uuid),
  mintea_connect.paid_checkout_available(uuid),
  mintea_connect.has_paid_checkout_bank(uuid,timestamptz),
  mintea_connect.allow_window_reservation(uuid,text,boolean,bigint,uuid,uuid,text,boolean,timestamptz),
  mintea_connect.reserve_paid(uuid,uuid,text,uuid,text),
  mintea_connect.begin_live_exchange(uuid,uuid,text,text,uuid,text,boolean,boolean,boolean),
  mintea_connect.read_live_availability(uuid,uuid,uuid,text,boolean),
  public.claim_plaid_live_link_v3(uuid,uuid,uuid,text,boolean),
  public.claim_plaid_live_exchange_v3(uuid,uuid,text,text,uuid,text,boolean),
  public.read_plaid_live_availability_v3(uuid,uuid,uuid,text,boolean),
  public.read_plaid_automation_budget_v1(uuid,uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.claim_plaid_live_link_v3(uuid,uuid,uuid,text,boolean),
  public.claim_plaid_live_exchange_v3(uuid,uuid,text,text,uuid,text,boolean),
  public.read_plaid_live_availability_v3(uuid,uuid,uuid,text,boolean),
  public.read_plaid_automation_budget_v1(uuid,uuid)
  to service_role;

do $release$
begin
  update mintea_deploy.backend set contract = '20261228020000', revision = null
    where singleton and contract = '20261228010000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
