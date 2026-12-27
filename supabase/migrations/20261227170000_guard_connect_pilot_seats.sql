create schema mintea_connect;
revoke all on schema mintea_connect from public, anon, authenticated, service_role;

-- No household is opted in by a migration. An opted-in but paused household
-- must never fall back to admission using only the existing dispatch budget.
create table mintea_connect.policy (
  household_id uuid primary key,
  enabled boolean not null default false
);
create table mintea_connect.provider_windows (
  household_id uuid not null references mintea_connect.policy(household_id) on delete cascade,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  carried_slots integer not null check (carried_slots >= 0),
  starts integer not null default 0 check (starts between 0 and 2),
  exchanges integer not null default 0 check (exchanges between 0 and 2),
  check (exchanges <= starts),
  -- No passive rollover. An owner records the provider-verified amount
  -- outstanding after this period ends, even if the amount is zero.
  reviewed_carry integer check (reviewed_carry >= 0),
  primary key (household_id, starts_at),
  check (isfinite(starts_at) and isfinite(ends_at)
    and ends_at - starts_at between interval '27 days' and interval '32 days')
);
-- Hold one unit for completion of this exact Link. No Plaid credentials,
-- names or raw session identifiers are persisted here. Remove the mappings
-- as soon as the owner reconciles the expired provider window.
create table mintea_connect.link_starts (
  reservation_id uuid primary key,
  household_id uuid not null,
  starts_at timestamptz not null,
  scope_digest bytea not null check (octet_length(scope_digest) = 32),
  link_digest bytea unique check (octet_length(link_digest) = 32),
  public_digest bytea unique check (octet_length(public_digest) = 32),
  claimed boolean not null default false,
  check (public_digest is null or link_digest is not null),
  check (not claimed or public_digest is not null),
  foreign key (household_id, starts_at) references mintea_connect.provider_windows(household_id, starts_at)
);
create table mintea_connect.retirements (
  household_id uuid not null references mintea_connect.policy(household_id) on delete cascade,
  item_digest bytea not null check (octet_length(item_digest) = 32),
  confirmed boolean not null,
  observed_at timestamptz not null,
  primary key (household_id, item_digest, confirmed)
);
revoke all on all tables in schema mintea_connect from public, anon, authenticated, service_role;
alter table mintea_connect.policy enable row level security;
alter table mintea_connect.provider_windows enable row level security;
alter table mintea_connect.retirements enable row level security;
alter table mintea_connect.link_starts enable row level security;

create function mintea_connect.keep_policy()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    -- Serialize first opt-in with the existing path that still serves
    -- households without a Connect policy.
    perform 1 from mintea_plaid_pilot.policy where singleton for update;
    if new.enabled then
      raise exception 'The Connect pilot must be paused at opt-in' using errcode = '23514';
    end if;
    return new;
  end if;
  if tg_op = 'DELETE' then
    -- Retirement is available only to the database owner after actual
    -- household removal, final review and full provider settlement.
    -- The separate pilot lifetime ledger remains intact.
    if not old.enabled
      and not exists (select 1 from public.households where id = old.household_id)
      and not exists (select 1 from mintea_plaid_pilot.policy where household_id = old.household_id and enabled)
      and not exists (select 1 from mintea_connect.provider_windows w where w.household_id = old.household_id
        and (w.ends_at > clock_timestamp() or w.reviewed_carry is null))
      and (select w.reviewed_carry from mintea_connect.provider_windows w
        where w.household_id = old.household_id order by w.starts_at desc limit 1) = 0
      and not exists (select 1 from mintea_connect.link_starts where household_id = old.household_id)
      and mintea_connect.inventory_slots(old.household_id, clock_timestamp()) = 0 then
      return old;
    end if;
  end if;
  if tg_op <> 'UPDATE' then
    raise exception 'A deleted household and final Connect reconciliation are required' using errcode = '23514';
  end if;
  if new.household_id is distinct from old.household_id then
    raise exception 'The Connect pilot policy cannot change households' using errcode = '23514';
  end if;
  return new;
end;
$$;
create trigger connect_keep_policy before insert or update or delete on mintea_connect.policy
  for each row execute function mintea_connect.keep_policy();
create trigger connect_keep_policy_on_truncate before truncate on mintea_connect.policy
  for each statement execute function mintea_connect.keep_policy();

-- Keep scoped evidence when the Item row or its exchange receipt disappears.
create function mintea_connect.record_retired_item()
returns trigger language plpgsql set search_path = '' as $$
begin
  -- There is no pilot retention for households outside this policy. Keep
  -- accounting for participants while paused, including during cleanup.
  if not exists (select 1 from mintea_connect.policy) then return new; end if;
  insert into mintea_connect.retirements (household_id, item_digest, confirmed, observed_at)
  select scope.household_id, new.item_digest, new.provider_confirmed,
    coalesce(min(scope.provider_removed_at), clock_timestamp())
  from (
    select item.household_id, receipt.provider_removed_at from public.plaid_items item
    left join public.plaid_disconnect_receipts receipt on new.provider_confirmed and receipt.item_id = item.id
      and receipt.household_id = item.household_id and receipt.owner_user_id = item.owner_user_id
    where item.plaid_environment = 'production' and sha256(convert_to(item.plaid_item_id, 'UTF8')) = new.item_digest
    union all
    select request.household_id, null::timestamptz from public.plaid_exchange_requests request
    where request.environment = 'production' and sha256(convert_to(request.provider_item_id, 'UTF8')) = new.item_digest
  ) scope
  join mintea_connect.policy participant on participant.household_id = scope.household_id
  group by scope.household_id
  on conflict do nothing;
  return new;
end;
$$;
create trigger connect_record_retired_item after insert or update of provider_confirmed on mintea_plaid_escrow.removed_items
  for each row execute function mintea_connect.record_retired_item();

-- A reconciliation can identify and retire an Item before the previously
-- unidentified exchange row has a provider identity.
create function mintea_connect.record_retired_exchange()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.environment is distinct from 'production' or new.terminal_reason is distinct from 'provider_removed'
    or new.terminal_reason is not distinct from old.terminal_reason then return new; end if;
  if not exists (select 1 from mintea_connect.policy where household_id = new.household_id) then return new; end if;
  insert into mintea_connect.retirements (household_id, item_digest, confirmed, observed_at)
    select new.household_id, removal.item_digest, true, new.closed_at
    from mintea_plaid_escrow.removed_items removal
    where removal.provider_confirmed and removal.item_digest = sha256(convert_to(new.provider_item_id, 'UTF8'))
    on conflict do nothing;
  return new;
end;
$$;
create trigger connect_record_retired_exchange after update of terminal_reason on public.plaid_exchange_requests
  for each row execute function mintea_connect.record_retired_exchange();

create function mintea_connect.keep_retirement()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' and not exists (select 1 from mintea_connect.policy where household_id = old.household_id) then
    return old;
  end if;
  raise exception 'Connect removal evidence cannot be changed' using errcode = '23514';
end;
$$;
create trigger connect_keep_retirement before update or delete on mintea_connect.retirements
  for each row execute function mintea_connect.keep_retirement();
create trigger connect_keep_retirements_on_truncate before truncate on mintea_connect.retirements
  for each statement execute function mintea_connect.keep_retirement();

-- Count distinct possible Items and charged removals within the window.
-- Existing provider confirmations can release carry for a later window
-- even if local disconnect finalization has not deleted the Item.
create function mintea_connect.inventory_slots(p_household_id uuid, p_starts_at timestamptz)
returns bigint language sql stable set search_path = '' as $$
  with known as (
    select sha256(convert_to(item.plaid_item_id, 'UTF8')) as item_digest from public.plaid_items item
      where item.household_id = p_household_id and item.plaid_environment = 'production'
    union
    select sha256(convert_to(request.provider_item_id, 'UTF8')) from public.plaid_exchange_requests request
      where request.household_id = p_household_id and request.environment = 'production'
        and request.provider_item_id is not null
        and (request.closed_at is null or request.local_item_id is not null
          or request.terminal_reason in ('existing_item', 'provider_removed'))
    union
    select evidence.item_digest from mintea_connect.retirements evidence where evidence.household_id = p_household_id
  ), confirmed_before_window as (
    select evidence.item_digest from mintea_connect.retirements evidence
      where evidence.household_id = p_household_id and evidence.confirmed and evidence.observed_at < p_starts_at
    union
    select sha256(convert_to(item.plaid_item_id, 'UTF8')) from public.plaid_items item
      join public.plaid_disconnect_receipts receipt on receipt.item_id = item.id
        and receipt.household_id = item.household_id and receipt.owner_user_id = item.owner_user_id
      where item.household_id = p_household_id and item.plaid_environment = 'production'
        and receipt.provider_removed_at < p_starts_at
    union
    select sha256(convert_to(request.provider_item_id, 'UTF8')) from public.plaid_exchange_requests request
      where request.household_id = p_household_id and request.environment = 'production'
        and request.terminal_reason = 'provider_removed' and request.closed_at < p_starts_at
  )
  select (select count(*) from known where not exists (
    select 1 from confirmed_before_window evidence
    join mintea_plaid_escrow.removed_items removal using (item_digest)
    where evidence.item_digest = known.item_digest and removal.provider_confirmed
  )) + (select count(*) from public.plaid_exchange_requests request
    where request.household_id = p_household_id and request.environment = 'production'
      and request.provider_item_id is null and request.local_item_id is null and request.closed_at is null);
$$;

create function mintea_connect.keep_provider_window()
returns trigger language plpgsql set search_path = '' as $$
declare
  latest_end timestamptz;
  reviewed integer;
begin
  if tg_op = 'INSERT' then
    -- Also update the tuple so a concurrent owner using a repeatable
    -- snapshot must retry instead of committing two initial windows.
    update mintea_connect.policy set enabled = enabled where household_id = new.household_id;
    select w.ends_at, w.reviewed_carry into latest_end, reviewed from mintea_connect.provider_windows w
      where w.household_id = new.household_id order by w.starts_at desc limit 1;
    if new.starts is distinct from 0 or new.exchanges is distinct from 0
      or new.reviewed_carry is not null or new.starts_at > clock_timestamp()
      or (latest_end is not null and new.starts_at <> latest_end) then
      raise exception 'Review the Connect provider window after its verified cutoff' using errcode = '23514';
    end if;
    if latest_end is not null and (reviewed is null or new.carried_slots < reviewed) then
      raise exception 'Reconcile all previous Connect starts and carry before rollover' using errcode = '23514';
    end if;
    if new.carried_slots is null or new.carried_slots < mintea_connect.inventory_slots(new.household_id, new.starts_at) then
      raise exception 'The Connect provider window does not cover recorded carry' using errcode = '23514';
    end if;
  elsif tg_op = 'UPDATE' then
    if old.reviewed_carry is not null
      or (new.household_id, new.starts_at, new.ends_at) is distinct from (old.household_id, old.starts_at, old.ends_at)
      or new.carried_slots is null or new.starts is null or new.exchanges is null
      or new.carried_slots < old.carried_slots or new.starts < old.starts or new.exchanges < old.exchanges then
      raise exception 'Connect provider windows and usage cannot be reset' using errcode = '23514';
    end if;
    if new.reviewed_carry is not null and (
      old.ends_at > clock_timestamp() or new.reviewed_carry < mintea_connect.inventory_slots(old.household_id, old.ends_at)
      or (new.carried_slots, new.starts, new.exchanges) is distinct from (old.carried_slots, old.starts, old.exchanges)
    ) then
      raise exception 'Review provider liabilities only after the Connect cutoff' using errcode = '23514';
    end if;
  elsif tg_op = 'DELETE' and not exists (select 1 from mintea_connect.policy where household_id = old.household_id) then
    return old;
  else
    raise exception 'Connect provider windows cannot be removed' using errcode = '23514';
  end if;
  return new;
end;
$$;
create trigger connect_keep_provider_window before insert or update or delete on mintea_connect.provider_windows
  for each row execute function mintea_connect.keep_provider_window();
create trigger connect_keep_windows_on_truncate before truncate on mintea_connect.provider_windows
  for each statement execute function mintea_connect.keep_provider_window();

create function mintea_connect.retire_starts()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.reviewed_carry is not null then
    delete from mintea_connect.link_starts
      where household_id = new.household_id and starts_at = new.starts_at;
  end if;
  return new;
end;
$$;
create trigger connect_retire_starts after update of reviewed_carry on mintea_connect.provider_windows
  for each row execute function mintea_connect.retire_starts();

create function mintea_connect.keep_start()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' and exists (select 1 from mintea_connect.provider_windows w
      where w.household_id = old.household_id and w.starts_at = old.starts_at and w.reviewed_carry is not null) then
    return old;
  end if;
  if tg_op = 'UPDATE' and (new.reservation_id, new.household_id, new.starts_at, new.scope_digest)
      is not distinct from (old.reservation_id, old.household_id, old.starts_at, old.scope_digest)
    and (old.link_digest is null or old.link_digest = new.link_digest)
    and (old.public_digest is null or old.public_digest = new.public_digest)
    and not old.claimed then
    return new;
  end if;
  raise exception 'An active Connect reservation cannot be replaced' using errcode = '23514';
end;
$$;
create trigger connect_keep_start before update or delete on mintea_connect.link_starts
  for each row execute function mintea_connect.keep_start();
create trigger connect_keep_starts_on_truncate before truncate on mintea_connect.link_starts
  for each statement execute function mintea_connect.keep_start();

create function mintea_connect.allow_reservation(
  p_household_id uuid, p_action text, p_timed_worker boolean, p_available_units bigint,
  p_owner_id uuid, p_session_id uuid, p_fingerprint text
)
returns table (admitted boolean, dispatch_budget_ms bigint, reservation_id uuid, awaiting_confirmation boolean)
language plpgsql set search_path = '' as $$
declare
  active boolean;
  allowance mintea_connect.provider_windows%rowtype;
  checked_at timestamptz;
  occupied bigint;
  current_scope bytea;
  reservation uuid;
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
  if allowance.reviewed_carry is not null
    or allowance.exchanges is null or allowance.exchanges not between 0 and 2
    or allowance.starts is null or allowance.starts not between allowance.exchanges and 2
    or allowance.carried_slots is null or allowance.carried_slots < 0
    or not (select count(*) = allowance.starts and count(*) filter (where l.claimed) = allowance.exchanges
      from mintea_connect.link_starts l where l.household_id = p_household_id and l.starts_at = allowance.starts_at) then
    return query select false, null::bigint, null::uuid, false;
    return;
  end if;
  occupied := allowance.carried_slots::bigint + allowance.exchanges;
  if occupied >= 2 or mintea_connect.inventory_slots(p_household_id, allowance.starts_at) > occupied then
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
    -- Keep room to exchange every earlier unclaimed start, in addition
    -- to both dispatches for this login, under both lifetime limits.
    if allowance.carried_slots::bigint + allowance.starts >= 2 or p_available_units is null
      or p_available_units < 2 + allowance.starts - allowance.exchanges then
      return query select false, null::bigint, null::uuid, false;
      return;
    end if;
  elsif p_action = 'exchange' then
    -- The public token alone is not evidence of a reservation. Only a
    -- matching result from the verified webhook can authorize a new lease.
    select l.reservation_id into reservation from mintea_connect.link_starts l
      where l.household_id = p_household_id and l.starts_at = allowance.starts_at
        and l.scope_digest = current_scope and l.public_digest = decode(p_fingerprint, 'hex')
        and not l.claimed for update;
    if not found then
      select exists (select 1 from mintea_connect.link_starts l
        where l.household_id = p_household_id and l.starts_at = allowance.starts_at
          and l.scope_digest = current_scope and l.link_digest is not null and l.public_digest is null)
        into pending;
      return query select false, null::bigint, null::uuid, pending;
      return;
    end if;
  else
    return query select false, null::bigint, null::uuid, false;
    return;
  end if;

  -- Leave 30 seconds for dispatch, four hours for standard Link and
  -- another 30 minutes plus margin for exchanging the public token.
  budget_ms := floor(extract(epoch from (allowance.ends_at - clock_timestamp() - interval '30 seconds'
    - case when p_action = 'link' then interval '4 hours 31 minutes' else interval '0' end)) * 1000);
  if budget_ms <= 0 then return query select false, null::bigint, null::uuid, false; return; end if;
  if p_action = 'exchange' then
    update mintea_connect.link_starts l set claimed = true where l.reservation_id = reservation;
    update mintea_connect.provider_windows set exchanges = exchanges + 1
      where household_id = p_household_id and starts_at = allowance.starts_at;
  else
    reservation := gen_random_uuid();
    insert into mintea_connect.link_starts (reservation_id, household_id, starts_at, scope_digest)
      values (reservation, p_household_id, allowance.starts_at, current_scope);
    update mintea_connect.provider_windows set starts = starts + 1
      where household_id = p_household_id and starts_at = allowance.starts_at;
  end if;
  return query select true, budget_ms, reservation, false;
end;
$$;
revoke all on all functions in schema mintea_connect from public, anon, authenticated, service_role;

-- The issuing worker records a one-way reference before it releases the
-- token. A lost response never frees the slot or redirects it to another Link.
create function public.register_plaid_pilot_link(
  p_reservation_id uuid, p_link_fingerprint text, p_expires_at timestamptz
) returns boolean language plpgsql security definer set search_path = '' as $$
declare
  issued bytea;
  cutoff timestamptz;
  previous bytea;
begin
  if p_link_fingerprint is null or p_link_fingerprint !~ '^[a-f0-9]{64}$'
    or p_expires_at is null or not isfinite(p_expires_at) then return false; end if;
  issued := decode(p_link_fingerprint, 'hex');
  select w.ends_at, l.link_digest into cutoff, previous from mintea_connect.link_starts l
    join mintea_connect.provider_windows w using (household_id, starts_at)
    join mintea_connect.policy p using (household_id)
    where l.reservation_id = p_reservation_id and p.enabled and not l.claimed
      and w.reviewed_carry is null for update of l;
  if not found or p_expires_at <= clock_timestamp() or p_expires_at > clock_timestamp() + interval '4 hours 30 seconds'
    or p_expires_at > cutoff - interval '30 minutes 30 seconds' then return false; end if;
  if previous is not null then return previous = issued; end if;
  update mintea_connect.link_starts set link_digest = issued where reservation_id = p_reservation_id;
  return found;
exception when unique_violation then return false;
end;
$$;

-- Called only by the service worker for a verified, single-result
-- production SESSION_FINISHED. First binding wins and replay is idempotent.
create function public.confirm_plaid_pilot_link(p_link_fingerprint text, p_public_fingerprint text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  result bytea;
  previous bytea;
  target uuid;
begin
  if p_link_fingerprint is null or p_link_fingerprint !~ '^[a-f0-9]{64}$'
    or p_public_fingerprint is null or p_public_fingerprint !~ '^[a-f0-9]{64}$' then return false; end if;
  result := decode(p_public_fingerprint, 'hex');
  select l.reservation_id, l.public_digest into target, previous from mintea_connect.link_starts l
    join mintea_connect.provider_windows w using (household_id, starts_at)
    where l.link_digest = decode(p_link_fingerprint, 'hex') and w.reviewed_carry is null
      and w.ends_at > clock_timestamp() for update of l;
  if not found then return false; end if;
  if previous is not null then return previous = result; end if;
  update mintea_connect.link_starts set public_digest = result where reservation_id = target;
  return found;
exception when unique_violation then return false;
end;
$$;

create function mintea_plaid_pilot.reserve_with_deadline(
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
  if not found or not limits.enabled
    or limits.reader_id is distinct from p_owner_id or limits.household_id is distinct from p_household_id
    or limits.lifetime_limit is null or limits.household_lifetime_limit is null or limits.spent is null then
    return query select false, null::bigint, null::uuid, false;
    return;
  end if;
  available_units := least(limits.lifetime_limit - limits.spent,
    limits.household_lifetime_limit - (select count(*) from mintea_plaid_pilot.receipts where household_id = p_household_id));
  if available_units < required_units then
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

create or replace function mintea_plaid_pilot.reserve(p_owner_id uuid, p_household_id uuid, p_action text)
returns boolean language plpgsql set search_path = '' as $$
begin
  return (select claim.admitted from mintea_plaid_pilot.reserve_with_deadline(p_owner_id, p_household_id, p_action, false, null, null) claim);
end;
$$;

create function public.claim_plaid_pilot_link_v2(p_owner_id uuid, p_household_id uuid, p_session_id uuid, p_aal text)
returns table (admitted boolean, dispatch_budget_ms bigint, reservation_id uuid)
language plpgsql security definer set search_path = '' as $$
begin
  if not public.plaid_exchange_scope_is_current(p_owner_id, p_household_id, 'production', p_session_id, p_aal) then
    return query select false, null::bigint, null::uuid;
    return;
  end if;
  return query select claim.admitted, claim.dispatch_budget_ms, claim.reservation_id
    from mintea_plaid_pilot.reserve_with_deadline(p_owner_id, p_household_id, 'link', true, p_session_id, null) claim;
end;
$$;

create function mintea_plaid_pilot.begin_exchange_with_deadline(
  p_owner_id uuid, p_household_id uuid, p_fingerprint text, p_environment text, p_session_id uuid, p_aal text,
  p_claim_production boolean, p_timed_worker boolean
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
    select * into strict claim from mintea_plaid_pilot.reserve_with_deadline(p_owner_id, p_household_id, 'exchange',
      p_timed_worker, p_session_id, p_fingerprint);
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

create or replace function mintea_plaid_pilot.begin_exchange(
  p_owner_id uuid, p_household_id uuid, p_fingerprint text, p_environment text, p_session_id uuid, p_aal text,
  p_claim_production boolean
) returns table (phase text, claim_id uuid)
language plpgsql set search_path = '' as $$
begin
  return query select claim.phase, claim.claim_id
    from mintea_plaid_pilot.begin_exchange_with_deadline($1,$2,$3,$4,$5,$6,$7,false) claim;
end;
$$;

create function public.claim_plaid_pilot_exchange_v2(
  p_owner_id uuid, p_household_id uuid, p_fingerprint text, p_environment text, p_session_id uuid, p_aal text
) returns table (phase text, claim_id uuid, dispatch_budget_ms bigint)
language plpgsql security definer set search_path = '' as $$
begin
  if p_environment is distinct from 'production' then return; end if;
  return query select * from mintea_plaid_pilot.begin_exchange_with_deadline($1,$2,$3,$4,$5,$6,true,true);
end;
$$;

revoke all on all functions in schema mintea_plaid_pilot from public, anon, authenticated, service_role;
revoke all on function public.register_plaid_pilot_link(uuid,text,timestamptz),
  public.confirm_plaid_pilot_link(text,text), public.claim_plaid_pilot_link_v2(uuid,uuid,uuid,text),
  public.claim_plaid_pilot_exchange_v2(uuid,uuid,text,text,uuid,text) from public, anon, authenticated, service_role;
grant execute on function public.register_plaid_pilot_link(uuid,text,timestamptz),
  public.confirm_plaid_pilot_link(text,text), public.claim_plaid_pilot_link_v2(uuid,uuid,uuid,text),
  public.claim_plaid_pilot_exchange_v2(uuid,uuid,text,text,uuid,text) to service_role;

do $release$
begin
  update mintea_deploy.backend set contract = '20261227170000', revision = null
    where singleton and contract = '20261227160000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
