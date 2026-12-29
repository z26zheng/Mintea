create schema mintea_plaid_pilot;
revoke all on schema mintea_plaid_pilot from public, anon, authenticated, service_role;

create table mintea_plaid_pilot.policy (
  singleton boolean primary key default true check (singleton),
  enabled boolean not null default false,
  reader_id uuid,
  household_id uuid,
  lifetime_limit integer check (lifetime_limit > 0),
  household_lifetime_limit integer check (household_lifetime_limit > 0),
  spent integer not null default 0 check (spent >= 0),
  check (household_lifetime_limit <= lifetime_limit),
  check (not enabled or (reader_id is not null and household_id is not null
    and lifetime_limit is not null and household_lifetime_limit is not null))
);
insert into mintea_plaid_pilot.policy default values;

-- These receipts outlive account deletion and Item removal. Keep only the
-- household and kind of outbound work, with no token or provider identifiers.
create table mintea_plaid_pilot.receipts (
  id bigint generated always as identity primary key,
  household_id uuid not null,
  action text not null check (action in ('link', 'exchange'))
);
create index plaid_pilot_receipts_household on mintea_plaid_pilot.receipts (household_id);
revoke all on all tables in schema mintea_plaid_pilot from public, anon, authenticated, service_role;
revoke all on all sequences in schema mintea_plaid_pilot from public, anon, authenticated, service_role;
alter table mintea_plaid_pilot.policy enable row level security;
alter table mintea_plaid_pilot.receipts enable row level security;

create function mintea_plaid_pilot.reserve(p_owner_id uuid, p_household_id uuid, p_action text)
returns boolean language plpgsql set search_path = '' as $$
declare
  limits mintea_plaid_pilot.policy%rowtype;
begin
  -- Both routes and all households serialize on the same lifetime counter.
  select * into limits from mintea_plaid_pilot.policy where singleton for update;
  if not found or not limits.enabled
    or limits.reader_id is distinct from p_owner_id or limits.household_id is distinct from p_household_id
    or limits.spent >= limits.lifetime_limit
    or (select count(*) from mintea_plaid_pilot.receipts where household_id = p_household_id) >= limits.household_lifetime_limit then
    return false;
  end if;

  update mintea_plaid_pilot.policy set spent = spent + 1 where singleton;
  insert into mintea_plaid_pilot.receipts (household_id, action) values (p_household_id, p_action);
  return true;
end;
$$;

create function public.claim_plaid_pilot_link(p_owner_id uuid, p_household_id uuid, p_session_id uuid, p_aal text)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if not public.plaid_exchange_scope_is_current(p_owner_id, p_household_id, 'production', p_session_id, p_aal) then
    return false;
  end if;
  return mintea_plaid_pilot.reserve(p_owner_id, p_household_id, 'link');
end;
$$;

create function mintea_plaid_pilot.begin_exchange(
  p_owner_id uuid, p_household_id uuid, p_fingerprint text, p_environment text, p_session_id uuid, p_aal text,
  p_claim_production boolean
) returns table (phase text, claim_id uuid)
language plpgsql set search_path = '' as $$
declare
  receipt public.plaid_exchange_requests%rowtype;
  current_membership uuid;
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
      return query select 'review', null::uuid;
    elsif receipt.local_item_id is not null or receipt.provider_access_token is not null then
      return query select 'resume', receipt.attempt_id;
    elsif receipt.lease_expires_at > clock_timestamp() then
      return query select 'busy', null::uuid;
    else
      -- A lost exchange reply may have consumed the public token. Keep its
      -- receipt and never issue the same exchange again after a timeout.
      return query select 'review', null::uuid;
    end if;
    return;
  end if;

  if p_environment = 'production' then
    if not p_claim_production then
      -- Legacy workers can resume a saved grant but cannot dispatch new work.
      return query select 'fresh', null::uuid;
      return;
    end if;
    if not mintea_plaid_pilot.reserve(p_owner_id, p_household_id, 'exchange') then
      return query select 'paused', null::uuid;
      return;
    end if;
  end if;

  -- Fresh Production leases and the budget debit commit together.
  insert into public.plaid_exchange_requests
    (owner_user_id, token_fingerprint, household_id, environment, session_id, membership_token, attempt_id, lease_expires_at)
  values (p_owner_id, p_fingerprint, p_household_id, p_environment, p_session_id, current_membership, gen_random_uuid(),
    clock_timestamp() + interval '90 seconds') returning * into receipt;
  return query select 'exchange', receipt.attempt_id;
end;
$$;

create or replace function public.begin_plaid_exchange(
  p_owner_id uuid, p_household_id uuid, p_fingerprint text, p_environment text, p_session_id uuid, p_aal text
) returns table (phase text, claim_id uuid)
language sql security definer set search_path = '' as $$
  select * from mintea_plaid_pilot.begin_exchange($1, $2, $3, $4, $5, $6, false);
$$;

create function public.claim_plaid_pilot_exchange(
  p_owner_id uuid, p_household_id uuid, p_fingerprint text, p_environment text, p_session_id uuid, p_aal text
) returns table (phase text, claim_id uuid)
language plpgsql security definer set search_path = '' as $$
begin
  if p_environment is distinct from 'production' then return; end if;
  return query select * from mintea_plaid_pilot.begin_exchange($1, $2, $3, $4, $5, $6, true);
end;
$$;

revoke all on all functions in schema mintea_plaid_pilot from public, anon, authenticated, service_role;
revoke all on function public.begin_plaid_exchange(uuid, uuid, text, text, uuid, text),
  public.claim_plaid_pilot_link(uuid, uuid, uuid, text),
  public.claim_plaid_pilot_exchange(uuid, uuid, text, text, uuid, text) from public, anon, authenticated;
grant execute on function public.begin_plaid_exchange(uuid, uuid, text, text, uuid, text),
  public.claim_plaid_pilot_link(uuid, uuid, uuid, text),
  public.claim_plaid_pilot_exchange(uuid, uuid, text, text, uuid, text) to service_role;

do $release$
begin
  update mintea_deploy.backend set contract = '20261227080000', revision = null
    where singleton and contract = '20261227070000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
