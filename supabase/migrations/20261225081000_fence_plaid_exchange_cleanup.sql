-- Old workers could obtain a token for removal without leaving evidence. Drain
-- them before applying this migration.
alter table public.plaid_exchange_requests
  add column session_id uuid,
  add column membership_token uuid,
  add column staged_at timestamptz,
  add column legacy_closed_at timestamptz,
  add column review_id uuid not null default gen_random_uuid() unique,
  add column terminal_reason text check (terminal_reason in (
    'not_dispatched', 'provider_rejected', 'operator_no_grant', 'provider_removed', 'existing_item'
  )),
  add column terminal_evidence_digest bytea,
  add column cleanup_evidence_digest bytea,
  add column reconciliation_required boolean not null default false,
  add column cleanup_reserved_at timestamptz,
  add column cleanup_claim_id uuid,
  add column cleanup_lease_expires_at timestamptz,
  add constraint plaid_exchange_receipt_origin check (
    (session_id is null) = (membership_token is null)
    and (staged_at is null or (session_id is not null and provider_item_id is not null))
    and (session_id is null or provider_access_token is null or staged_at is not null)
  ),
  add constraint plaid_exchange_cleanup_reservation check (
    (cleanup_claim_id is null) = (cleanup_lease_expires_at is null)
    and (cleanup_claim_id is null or (cleanup_reserved_at is not null and closed_at is null))
    and (cleanup_reserved_at is null or (provider_item_id is not null and local_item_id is null
      and (closed_at is not null or provider_access_token is not null)))
  );
-- The old attach-conflict path cleared a credential and closed the receipt
-- while retaining its provider Item ID. The same closure could also follow
-- a confirmed removal. Only independent removal evidence for this exact
-- Item, owner, environment and household can distinguish them at cutover.
with prior_items as (
  select id, owner_user_id, household_id, plaid_environment::text as environment, plaid_item_id as provider_item_id
    from public.plaid_items
  union all
  select local_item_id, owner_user_id, household_id, environment, provider_item_id
    from public.plaid_exchange_requests where local_item_id is not null
), confirmed as (
  select item.* from prior_items item
  where exists (select 1 from public.plaid_disconnect_receipts receipt
    where receipt.item_id = item.id and receipt.household_id = item.household_id
      and receipt.owner_user_id = item.owner_user_id and receipt.provider_removed_at is not null)
    or exists (select 1 from public.account_deletion_requests deletion
      where deletion.household_id = item.household_id and item.id = any(deletion.disconnected_item_ids))
)
update public.plaid_exchange_requests pending
set legacy_closed_at = closed_at, closed_at = null, reconciliation_required = true
where pending.local_item_id is null and (pending.closed_at is null or not exists (
  select 1 from confirmed where confirmed.provider_item_id = pending.provider_item_id
    and confirmed.owner_user_id = pending.owner_user_id and confirmed.household_id = pending.household_id
    and confirmed.environment = pending.environment
));

-- Keep a conflicting credential in its own held receipt for reconciliation.
-- Only one receipt can hold an eligible staged credential for an Item.
drop index public.plaid_exchange_staged_item;
create unique index plaid_exchange_staged_item on public.plaid_exchange_requests (environment, provider_item_id)
  where provider_access_token is not null and not reconciliation_required;
create index plaid_exchange_provider_fences on public.plaid_exchange_requests (provider_item_id)
  where provider_item_id is not null;
create index plaid_exchange_open_household on public.plaid_exchange_requests (household_id, owner_user_id)
  where closed_at is null and local_item_id is null;
revoke all on public.plaid_exchange_requests from service_role;

-- A late exchange response must stay fenced even after the original owner's
-- closed receipt has cascaded away. The tombstone needs only the Item digest.
create schema mintea_plaid_escrow;
revoke all on schema mintea_plaid_escrow from public, anon, authenticated, service_role;
create table mintea_plaid_escrow.removed_items (
  item_digest bytea primary key,
  provider_confirmed boolean not null
);
alter table mintea_plaid_escrow.removed_items enable row level security;
revoke all on mintea_plaid_escrow.removed_items from public, anon, authenticated, service_role;

-- Only successful confirmations need durable storage. A discarded response
-- can then be retried without using a member's old review as a new grant.
create table mintea_plaid_escrow.saved_exchange_confirmations (
  owner_user_id uuid not null,
  token_fingerprint text not null,
  selector_digest bytea not null unique check (octet_length(selector_digest) = 32),
  saved_item_id uuid not null,
  saved_receipt_revision uuid not null,
  credential_digest bytea not null check (octet_length(credential_digest) = 32),
  expires_at timestamptz not null,
  primary key (owner_user_id, token_fingerprint),
  foreign key (owner_user_id, token_fingerprint) references public.plaid_exchange_requests(owner_user_id, token_fingerprint)
    on delete cascade
);
alter table mintea_plaid_escrow.saved_exchange_confirmations enable row level security;
revoke all on mintea_plaid_escrow.saved_exchange_confirmations from public, anon, authenticated, service_role;

create function mintea_plaid_escrow.item_requires_reconciliation(p_provider_item_id text)
returns boolean language sql set search_path = '' as $$
  select exists (select 1 from mintea_plaid_escrow.removed_items
    where item_digest = sha256(convert_to(p_provider_item_id, 'UTF8')))
    or exists (select 1 from public.plaid_exchange_requests r where r.provider_item_id = p_provider_item_id
      and (r.cleanup_reserved_at is not null or (r.reconciliation_required and r.closed_at is null)));
$$;
revoke all on function mintea_plaid_escrow.item_requires_reconciliation(text) from public, anon, authenticated, service_role;

-- Replacing these entry points also prevents an older worker from receiving a
-- cleanup token or closing a reservation through the old unfenced protocol.
drop function public.begin_plaid_exchange(uuid, uuid, text, text),
  public.stage_plaid_exchange(uuid, text, uuid, text, text),
  public.attach_plaid_exchange(uuid, uuid, text, uuid, text),
  public.close_plaid_exchange(uuid, text, uuid, boolean);

create function public.plaid_exchange_scope_is_current(
  p_owner_id uuid, p_household_id uuid, p_environment text, p_session_id uuid, p_aal text
) returns boolean language plpgsql security definer set search_path = '' as $$
begin
  -- Match deletion's profile-first order and fail quickly if Family or a
  -- deletion operation already holds a parent or child lock.
  perform 1 from auth.users where id = p_owner_id for key share nowait;
  if not found then return false; end if;
  perform 1 from public.profiles where id = p_owner_id and household_id = p_household_id for update nowait;
  if not found then return false; end if;
  perform 1 from public.households where id = p_household_id and plaid_environment::text = p_environment for share nowait;
  if not found then return false; end if;
  perform 1 from public.household_members where user_id = p_owner_id and household_id = p_household_id
    and role in ('owner', 'member') for share nowait;
  if not found then return false; end if;
  perform 1 from auth.sessions s where s.id = p_session_id and s.user_id = p_owner_id
    and p_aal in ('aal1','aal2') and (p_aal <> 'aal2' or s.aal::text = 'aal2')
    and coalesce((to_jsonb(s)->>'not_after')::timestamptz > clock_timestamp(), true)
    for share nowait;
  return found and public.financial_mfa_authorized_for_session(p_owner_id, p_session_id, p_aal) is true
    and not exists (select 1 from public.account_deletion_requests d where d.user_id = p_owner_id
      or (d.household_id = p_household_id and d.outcome = 'household-deleted' and d.database_completed_at is null));
exception when lock_not_available then
  return false;
end;
$$;

create function public.begin_plaid_exchange(
  p_owner_id uuid, p_household_id uuid, p_fingerprint text, p_environment text, p_session_id uuid, p_aal text
) returns table (phase text, claim_id uuid)
language plpgsql security definer set search_path = '' as $$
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

  insert into public.plaid_exchange_requests
    (owner_user_id, token_fingerprint, household_id, environment, session_id, membership_token, attempt_id, lease_expires_at)
  values (p_owner_id, p_fingerprint, p_household_id, p_environment, p_session_id, current_membership, gen_random_uuid(),
    clock_timestamp() + interval '90 seconds') returning * into receipt;
  return query select 'exchange', receipt.attempt_id;
end;
$$;

create function public.stage_plaid_exchange(
  p_owner_id uuid, p_fingerprint text, p_attempt_id uuid, p_provider_item_id text, p_access_token text
) returns boolean language plpgsql security definer set search_path = '' as $$
declare
  receipt public.plaid_exchange_requests%rowtype;
  conflicting boolean;
begin
  if nullif(p_provider_item_id, '') is null or nullif(p_access_token, '') is null then
    raise exception 'Incomplete bank exchange' using errcode = '22023';
  end if;
  -- Only the worker holding the exact prior claim can record a provider
  -- result. Recording is allowed after scope drifts to avoid losing the grant.
  select * into receipt from public.plaid_exchange_requests r where r.owner_user_id = p_owner_id
    and r.token_fingerprint = p_fingerprint and r.attempt_id = p_attempt_id and r.session_id is not null for update;
  if not found or receipt.closed_at is not null then return false; end if;
  if receipt.local_item_id is not null then return receipt.provider_item_id = p_provider_item_id; end if;
  if receipt.provider_access_token is not null then
    return receipt.provider_item_id = p_provider_item_id and receipt.provider_access_token = p_access_token;
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_provider_item_id, 11772));
  conflicting := mintea_plaid_escrow.item_requires_reconciliation(p_provider_item_id)
    or exists (select 1 from public.plaid_exchange_requests r where r.provider_item_id = p_provider_item_id
      and r.closed_at is null and r.provider_access_token is not null);
  update public.plaid_exchange_requests r set provider_item_id = p_provider_item_id,
    provider_access_token = p_access_token, staged_at = clock_timestamp(), reconciliation_required = conflicting
    where r.owner_user_id = p_owner_id and r.token_fingerprint = p_fingerprint;
  return true;
end;
$$;

create function public.attach_plaid_exchange(
  p_owner_id uuid, p_household_id uuid, p_environment text, p_session_id uuid, p_aal text,
  p_fingerprint text, p_attempt_id uuid, p_phone text
) returns table (phase text, saved_item_id uuid)
language plpgsql security definer set search_path = '' as $$
declare
  receipt public.plaid_exchange_requests%rowtype;
  item public.plaid_items%rowtype;
begin
  if not public.plaid_exchange_scope_is_current(p_owner_id, p_household_id, p_environment, p_session_id, p_aal) then
    raise exception 'Could not verify the bank connection scope' using errcode = '42501';
  end if;
  select r.* into receipt from public.plaid_exchange_requests r join public.household_members m
    on m.user_id = r.owner_user_id and m.household_id = r.household_id and m.membership_token = r.membership_token
    where r.owner_user_id = p_owner_id
    and r.token_fingerprint = p_fingerprint and r.attempt_id = p_attempt_id
    and r.household_id = p_household_id and r.environment = p_environment and r.session_id = p_session_id for update of r;
  if not found or receipt.closed_at is not null or receipt.reconciliation_required
    or receipt.cleanup_reserved_at is not null or receipt.provider_item_id is null then
    return query select 'review', null::uuid;
    return;
  end if;

  perform pg_advisory_xact_lock(hashtextextended(receipt.provider_item_id, 11772));
  if mintea_plaid_escrow.item_requires_reconciliation(receipt.provider_item_id) then
    return query select 'review', null::uuid;
    return;
  end if;
  select * into item from public.plaid_items i where i.plaid_item_id = receipt.provider_item_id for update nowait;
  if found then
    if item.owner_user_id <> p_owner_id or item.household_id <> p_household_id
      or item.plaid_environment::text <> p_environment or item.disconnect_requested_at is not null
      or item.status = 'revoked' or (receipt.local_item_id is not null and receipt.local_item_id <> item.id) then
      return query select 'review', null::uuid;
      return;
    end if;
    if receipt.provider_access_token is not null then
      insert into public.plaid_item_secrets (item_id, access_token) values (item.id, receipt.provider_access_token)
      on conflict (item_id) do nothing;
    end if;
    if not exists (select 1 from public.plaid_item_secrets s where s.item_id = item.id
      and (receipt.provider_access_token is null or s.access_token = receipt.provider_access_token)) then
      return query select 'review', null::uuid;
      return;
    end if;
  elsif receipt.local_item_id is not null or receipt.provider_access_token is null then
    return query select 'review', null::uuid;
    return;
  else
    insert into public.plaid_items (household_id, owner_user_id, plaid_item_id, plaid_phone_number, plaid_environment,
      setup_pending, status, error_code)
    values (p_household_id, p_owner_id, receipt.provider_item_id, p_phone, p_environment,
      true, 'error', 'INITIAL_SETUP_PENDING') returning * into item;
    insert into public.plaid_item_secrets (item_id, access_token) values (item.id, receipt.provider_access_token);
  end if;

  update public.plaid_exchange_requests r set local_item_id = item.id, provider_access_token = null
    where r.owner_user_id = p_owner_id and r.token_fingerprint = p_fingerprint;
  return query select 'saved', item.id;
end;
$$;

create function mintea_plaid_escrow.lock_saved_exchange_candidate(
  p_owner_id uuid, p_household_id uuid, p_environment text, p_session_id uuid
) returns public.plaid_exchange_requests language plpgsql set search_path = '' as $$
declare
  receipt public.plaid_exchange_requests%rowtype;
begin
  -- The caller has locked the verified profile and its membership. Another
  -- open attempt belonging to this reader makes an unlabeled grant ambiguous.
  select r.* into receipt from public.plaid_exchange_requests r join public.household_members m
    on m.user_id = r.owner_user_id and m.household_id = r.household_id and m.membership_token = r.membership_token
    where r.owner_user_id = p_owner_id and r.household_id = p_household_id and r.environment = p_environment
      and r.session_id = p_session_id and r.closed_at is null and r.local_item_id is null
      and not r.reconciliation_required and r.cleanup_reserved_at is null and r.staged_at is not null
      and nullif(btrim(r.provider_item_id), '') is not null and nullif(btrim(r.provider_access_token), '') is not null
      and not exists (select 1 from public.plaid_exchange_requests other where other.owner_user_id = p_owner_id
        and other.closed_at is null and other.local_item_id is null and other.token_fingerprint <> r.token_fingerprint)
    for update of r nowait;
  if not found or receipt.lease_expires_at > clock_timestamp() or receipt.staged_at > clock_timestamp()
    or receipt.staged_at + interval '24 hours' <= clock_timestamp() then return null; end if;

  if not pg_try_advisory_xact_lock(hashtextextended(receipt.provider_item_id, 11772)) then return null; end if;
  if mintea_plaid_escrow.item_requires_reconciliation(receipt.provider_item_id)
    or exists (select 1 from public.plaid_items i where i.plaid_item_id = receipt.provider_item_id)
    or exists (select 1 from public.plaid_exchange_requests other where other.provider_item_id = receipt.provider_item_id
      and other.closed_at is null and other.local_item_id is null
      and (other.owner_user_id, other.token_fingerprint) <> (receipt.owner_user_id, receipt.token_fingerprint)) then
    return null;
  end if;
  return receipt;
exception when lock_not_available then
  return null;
end;
$$;

create function mintea_plaid_escrow.saved_exchange_selector(p_revision uuid, p_bucket timestamptz)
returns text language sql immutable strict set search_path = '' as $$
  select encode(sha256(convert_to('mintea:saved-plaid-exchange:v1:' || p_revision::text || ':'
    || extract(epoch from p_bucket)::bigint::text, 'UTF8')), 'hex');
$$;

create function public.review_saved_plaid_exchange(
  p_owner_id uuid, p_household_id uuid, p_environment text, p_session_id uuid, p_aal text
) returns table (selector text, staged_at timestamptz, expires_at timestamptz)
language plpgsql security definer set search_path = '' as $$
declare
  receipt public.plaid_exchange_requests%rowtype;
  moment timestamptz;
  bucket timestamptz;
begin
  if not public.plaid_exchange_scope_is_current(p_owner_id, p_household_id, p_environment, p_session_id, p_aal) then return; end if;
  receipt := mintea_plaid_escrow.lock_saved_exchange_candidate(p_owner_id, p_household_id, p_environment, p_session_id);
  if receipt.review_id is null then return; end if;

  moment := clock_timestamp();
  bucket := date_bin(interval '5 minutes', moment, '2000-01-01 00:00:00+00'::timestamptz);
  expires_at := least(bucket + interval '10 minutes', receipt.staged_at + interval '24 hours');
  if expires_at <= moment then return; end if;
  selector := mintea_plaid_escrow.saved_exchange_selector(receipt.review_id, bucket);
  staged_at := receipt.staged_at;
  return next;
end;
$$;

create function public.finish_saved_plaid_exchange(
  p_owner_id uuid, p_household_id uuid, p_environment text, p_session_id uuid, p_aal text,
  p_selector text, p_phone text
) returns table (phase text, saved_item_id uuid)
language plpgsql security definer set search_path = '' as $$
declare
  receipt public.plaid_exchange_requests%rowtype;
  confirmed mintea_plaid_escrow.saved_exchange_confirmations%rowtype;
  selector_hash bytea;
  moment timestamptz;
  bucket timestamptz;
  review_expires_at timestamptz;
  result_item uuid;
begin
  phase := 'review';
  saved_item_id := null;
  if p_selector is null or p_selector !~ '^[a-f0-9]{64}$'
    or (p_phone is not null and p_phone !~ '^\+[1-9][0-9]{6,14}$')
    or not public.plaid_exchange_scope_is_current(p_owner_id, p_household_id, p_environment, p_session_id, p_aal) then
    return next;
    return;
  end if;
  selector_hash := sha256(convert_to(p_selector, 'UTF8'));

  -- Retrying the exact completed operation cannot create a second Item or
  -- claim an Item whose receipt, scope, or credential has since changed.
  select c.* into confirmed from mintea_plaid_escrow.saved_exchange_confirmations c
    join public.plaid_exchange_requests r on r.owner_user_id = c.owner_user_id and r.token_fingerprint = c.token_fingerprint
    join public.household_members m on m.user_id = r.owner_user_id and m.household_id = r.household_id
      and m.membership_token = r.membership_token
    where c.owner_user_id = p_owner_id and c.selector_digest = selector_hash and r.review_id = c.saved_receipt_revision
      and r.household_id = p_household_id and r.environment = p_environment and r.session_id = p_session_id
      and r.closed_at is null and r.local_item_id = c.saved_item_id
    for update of r nowait;
  if found then
    select * into strict receipt from public.plaid_exchange_requests r where r.owner_user_id = confirmed.owner_user_id
      and r.token_fingerprint = confirmed.token_fingerprint;
    if not pg_try_advisory_xact_lock(hashtextextended(receipt.provider_item_id, 11772)) then
      return next;
      return;
    end if;
    if confirmed.expires_at > clock_timestamp()
      and not mintea_plaid_escrow.item_requires_reconciliation(receipt.provider_item_id) then
      select i.id into result_item from public.plaid_items i join public.plaid_item_secrets secret on secret.item_id = i.id
        where i.id = confirmed.saved_item_id and i.plaid_item_id = receipt.provider_item_id
          and i.owner_user_id = p_owner_id and i.household_id = p_household_id and i.plaid_environment::text = p_environment
          and i.disconnect_requested_at is null and i.status <> 'revoked'
          and sha256(convert_to(secret.access_token, 'UTF8')) = confirmed.credential_digest
        for update of i nowait for share of secret nowait;
      if found then
        phase := 'saved';
        saved_item_id := result_item;
      end if;
    end if;
    return next;
    return;
  end if;

  receipt := mintea_plaid_escrow.lock_saved_exchange_candidate(p_owner_id, p_household_id, p_environment, p_session_id);
  if receipt.review_id is null then
    return next;
    return;
  end if;
  moment := clock_timestamp();
  bucket := date_bin(interval '5 minutes', moment, '2000-01-01 00:00:00+00'::timestamptz);
  if p_selector <> mintea_plaid_escrow.saved_exchange_selector(receipt.review_id, bucket) then
    bucket := bucket - interval '5 minutes';
  end if;
  review_expires_at := least(bucket + interval '10 minutes', receipt.staged_at + interval '24 hours');
  -- The bucket must have been able to issue a review for this staged receipt.
  if p_selector <> mintea_plaid_escrow.saved_exchange_selector(receipt.review_id, bucket)
    or review_expires_at <= moment or greatest(receipt.staged_at, receipt.lease_expires_at) >= bucket + interval '5 minutes' then
    return next;
    return;
  end if;

  select attached.saved_item_id into result_item from public.attach_plaid_exchange(p_owner_id, p_household_id,
    p_environment, p_session_id, p_aal, receipt.token_fingerprint, receipt.attempt_id, p_phone) attached
    where attached.phase = 'saved';
  if found then
    insert into mintea_plaid_escrow.saved_exchange_confirmations
      (owner_user_id, token_fingerprint, selector_digest, saved_item_id, saved_receipt_revision, credential_digest, expires_at)
    select r.owner_user_id, r.token_fingerprint, selector_hash, result_item, r.review_id,
      sha256(convert_to(receipt.provider_access_token, 'UTF8')), review_expires_at
      from public.plaid_exchange_requests r where r.owner_user_id = p_owner_id and r.token_fingerprint = receipt.token_fingerprint;
    phase := 'saved';
    saved_item_id := result_item;
  end if;
  return next;
exception when lock_not_available then
  return query select 'review', null::uuid;
end;
$$;

-- Status is advisory, but its scope and both outcomes must come from one
-- snapshot. An expired unknown receipt may become staged between two reads.
create function public.read_plaid_exchange_status(
  p_owner_id uuid, p_household_id uuid, p_environment text, p_session_id uuid, p_aal text
) returns text language plpgsql stable security definer set search_path = '' as $$
declare
  outcome text;
begin
  select (
    select case
      when bool_or(r.closed_at is null and (r.provider_item_id is not null or r.lease_expires_at > statement_timestamp()))
        then 'pending'
      when bool_or(r.closed_at is null) then 'uncertain'
      else 'none'
    end
    from public.plaid_exchange_requests r where r.owner_user_id = p.id and r.household_id = h.id
      and r.environment = h.plaid_environment::text and r.local_item_id is null
  ) into outcome from public.profiles p
  join public.households h on h.id = p.household_id
  join public.household_members m on m.user_id = p.id and m.household_id = h.id
  join auth.sessions s on s.id = p_session_id and s.user_id = p.id
  where p.id = p_owner_id and h.id = p_household_id and h.plaid_environment::text = p_environment
    and p_aal in ('aal1', 'aal2') and (p_aal <> 'aal2' or s.aal::text = 'aal2')
    and coalesce((to_jsonb(s)->>'not_after')::timestamptz > statement_timestamp(), true)
    and public.financial_mfa_authorized_for_session(p_owner_id, p_session_id, p_aal) is true;
  if not found then raise exception 'Could not verify the bank connection scope' using errcode = '42501'; end if;
  return outcome;
end;
$$;

create function public.close_plaid_exchange_without_grant(
  p_owner_id uuid, p_fingerprint text, p_attempt_id uuid, p_reason text
) returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if p_reason is null or p_reason not in ('not_dispatched', 'provider_rejected') then
    raise exception 'Invalid exchange evidence' using errcode = '22023';
  end if;
  update public.plaid_exchange_requests r set closed_at = clock_timestamp(), terminal_reason = p_reason
    where r.owner_user_id = p_owner_id and r.token_fingerprint = p_fingerprint and r.attempt_id = p_attempt_id
      and r.session_id is not null and not r.reconciliation_required and r.cleanup_reserved_at is null
      and r.closed_at is null and r.local_item_id is null and r.provider_item_id is null;
  return found;
end;
$$;

create function mintea_plaid_escrow.has_open_exchange(p_owner_id uuid, p_household_id uuid, p_whole_household boolean)
returns boolean language sql set search_path = '' as $$
  select exists (select 1 from public.plaid_exchange_requests r where r.closed_at is null and r.local_item_id is null
    and (p_household_id is null or r.household_id = p_household_id)
    and case when p_whole_household then p_household_id is not null else r.owner_user_id = p_owner_id end);
$$;

-- Deletion and Family previews use the same escrow predicate as the final guards.
-- A reader sees bank guidance only for their own pending grant.
create or replace function public.preview_account_deletion(p_user_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'outcome', coalesce(request.outcome, scope.outcome),
    'blockedReason', coalesce(
      case when request.database_completed_at is null then
        coalesce(scope.blocked_reason, public.account_deletion_service_blocker(p_user_id)) end,
      case
        when mintea_plaid_escrow.has_open_exchange(p_user_id, null, false) then 'bank-review'
        when request.database_completed_at is null
          and coalesce(request.outcome, scope.outcome) = 'household-deleted'
          and mintea_plaid_escrow.has_open_exchange(p_user_id, coalesce(request.household_id, scope.household_id), true)
          then 'household-review'
      end),
    'ownedAccounts', scope.private_accounts,
    'connections', cardinality(scope.item_ids),
    'inProgress', request.user_id is not null
  )
  from public.account_deletion_scope(p_user_id) scope
  left join public.account_deletion_requests request on request.user_id = p_user_id
$$;

create or replace function public.household_join_resource_blockers(p_household_id uuid, p_owner_id uuid)
returns text[] language sql stable set search_path = '' as $$
  select array_remove(array[
    case when exists (select 1 from public.accounts where household_id = p_household_id)
           or exists (select 1 from public.transactions where household_id = p_household_id)
           or exists (select 1 from public.manual_transaction_requests where household_id = p_household_id)
      then 'financial_activity' end,
    case when exists (select 1 from public.plaid_items where household_id = p_household_id)
           or mintea_plaid_escrow.has_open_exchange(p_owner_id, p_household_id, false)
      then 'bank_connections' end,
    case when exists (select 1 from public.transaction_rules where household_id = p_household_id)
           or exists (select 1 from public.merchants where household_id = p_household_id)
           or exists (select 1 from public.tags where household_id = p_household_id)
      then 'transaction_settings' end,
    case when exists (select 1 from public.budget_category_plans where household_id = p_household_id)
           or exists (select 1 from public.budget_month_caps where household_id = p_household_id)
           or exists (select 1 from public.budget_irregular_targets where household_id = p_household_id)
      then 'budget_plans' end,
    case when exists (select 1 from public.budget_tag_plans where household_id = p_household_id
          and owner_user_id = p_owner_id and tag_id is not null)
      then 'tag_plans' end,
    case when exists (select 1 from public.budget_tag_plans where household_id = p_household_id
          and owner_user_id = p_owner_id and tag_id is null)
      then 'orphan_tag_plans' end,
    case when exists (
      select 1 from public.family_savings_goals goal
      where goal.household_id = p_household_id and goal.creator_id = p_owner_id and goal.closed_at is null
        and exists (
          select 1 from public.family_savings_live_members(p_household_id, goal.id) member
          where member.user_id = p_owner_id and member.membership_token = goal.creator_membership_token
        )
    ) then 'family_goals' end,
    case when exists (select 1 from public.recurring_bill_plans where household_id = p_household_id and user_id = p_owner_id)
      then 'bill_plans' end,
    case when exists (select 1 from public.savings_goals where household_id = p_household_id and owner_user_id <> p_owner_id)
           or exists (select 1 from public.saved_reports where household_id = p_household_id and owner_user_id <> p_owner_id)
           or exists (select 1 from public.activity_saved_searches where household_id = p_household_id and owner_user_id <> p_owner_id)
           or exists (select 1 from public.budget_tag_plans where household_id = p_household_id and owner_user_id <> p_owner_id)
           or exists (select 1 from public.recurring_bill_plans where household_id = p_household_id and user_id <> p_owner_id)
           or (not mintea_plaid_escrow.has_open_exchange(p_owner_id, p_household_id, false)
               and mintea_plaid_escrow.has_open_exchange(p_owner_id, p_household_id, true))
      then 'retained_records' end,
    case when exists (select 1 from public.family_invitations where household_id = p_household_id
            and accepted_at is null and revoked_at is null and expires_at > now())
      then 'open_invitations' end,
    case when exists (select 1 from public.households where id = p_household_id and name <> 'My Household')
      then 'renamed_household' end,
    case when public.household_category_configuration(p_household_id) is distinct from (
      select configuration from public.family_bootstrap_category_configuration
    ) then 'custom_categories' end
  ], null);
$$;

create or replace function public.preview_family_exit(p_household_id uuid)
returns table (
  status text, revision text, blockers text[],
  currency text, timezone text, pending_alerts bigint, device_registrations bigint
)
language plpgsql stable security definer set search_path = '' as $$
declare
  reader uuid := auth.uid();
  family public.households%rowtype;
  membership public.household_members%rowtype;
  inventory record;
  roster jsonb;
begin
  select * into strict inventory from public.read_family_separation_review(p_household_id);
  select * into strict family from public.households where id = p_household_id;
  select * into strict membership from public.household_members member
    where member.household_id = p_household_id and member.user_id = reader;

  if (select count(*) from public.household_members member where member.user_id = reader) <> 1 then
    raise exception 'Could not verify a single current Family membership.' using errcode = '42501';
  end if;

  blockers := array_remove(array[
    case when membership.role <> 'member' then 'owner' end,
    case when not exists (select 1 from public.household_members member where member.household_id = p_household_id
      and member.user_id <> reader and member.role = 'owner') then 'continuity' end,
    case when greatest(inventory.active_accounts, inventory.hidden_accounts, inventory.removed_accounts, inventory.merged_accounts,
      inventory.owned_transfer_entries, inventory.investment_sales) > 0 then 'accounts' end,
    case when greatest(inventory.bank_connections, inventory.unfinished_bank_work) > 0
      or mintea_plaid_escrow.has_open_exchange(reader, p_household_id, false)
      then 'banks' end,
    case when inventory.saved_searches is null or inventory.irregular_funding_checks is null
      then 'unverified' end,
    case when greatest(inventory.private_goals, inventory.saved_reports, inventory.saved_searches, inventory.bill_schedules,
      inventory.tag_plans, inventory.irregular_funding_checks, inventory.contribution_plans, inventory.reviewed_contribution_dates) > 0
      then 'personal_records' end,
    case when greatest(inventory.receipt_records, inventory.transfer_evidence, inventory.manual_activity_records,
      inventory.pending_ledger_work) > 0
      or exists (select 1 from public.family_account_visibility_history history
        where history.owner_user_id = reader and history.household_id = p_household_id)
      or exists (select 1 from public.investment_disposals sale join public.accounts account on account.id = sale.account_id
        where sale.owner_user_id = reader and account.household_id = p_household_id)
      or exists (select 1 from public.investment_holding_import_receipts receipt join public.accounts account on account.id = receipt.account_id
        where receipt.owner_user_id = reader and account.household_id = p_household_id)
      or exists (select 1 from public.investment_open_lot_journals journal
        join public.investment_holdings holding on holding.id = journal.holding_id
        join public.accounts account on account.id = holding.account_id
        where journal.owner_user_id = reader and account.household_id = p_household_id)
      or exists (select 1 from public.transaction_category_corrections correction
        join public.accounts account on account.id = correction.account_id
        where correction.user_id = reader and account.household_id = p_household_id)
      or exists (select 1 from public.ledger_bulk_undos undo where undo.editor_id = reader and undo.household_id = p_household_id)
      or exists (select 1 from public.ledger_merchant_undos undo
        join public.accounts account on account.id = undo.account_id
        where undo.editor_id = reader and account.household_id = p_household_id)
      or exists (select 1 from public.transaction_rule_history_reviews review where review.reviewer_id = reader
        and review.household_id = p_household_id)
      then 'activity_records' end,
    case when greatest(inventory.family_goals, inventory.published_reports, inventory.reports_shared_with_me,
      inventory.attributed_entries, inventory.assigned_reviews) > 0
      or exists (select 1 from public.family_savings_goals goal where goal.creator_id = reader and goal.household_id = p_household_id)
      or exists (select 1 from public.family_savings_goal_members participant join public.family_savings_goals goal on goal.id = participant.goal_id
        where participant.user_id = reader and goal.household_id = p_household_id)
      then 'shared_work' end,
    case when exists (select 1 from public.account_alert_rules rule join public.accounts account on account.id = rule.account_id
      where rule.user_id = reader and account.household_id = p_household_id) then 'account_alerts' end,
    case when inventory.alerts_in_delivery > 0 then 'delivery' end,
    case when exists (select 1 from public.account_deletion_requests request
      where request.household_id = p_household_id and request.database_completed_at is null) then 'membership_change' end
  ], null);

  select count(*) into pending_alerts from public.notification_deliveries delivery
    join public.notifications notice on notice.id = delivery.notification_id
    where notice.household_id = p_household_id and notice.recipient_user_id = reader and delivery.status in ('pending', 'failed');
  select count(*) + pending_alerts into pending_alerts from public.native_push_deliveries delivery
    join public.native_push_devices device on device.id = delivery.device_id
    where device.household_id = p_household_id and device.user_id = reader and delivery.status = 'pending';
  select count(*) into device_registrations from public.native_push_devices
    where household_id = p_household_id and user_id = reader and revoked_at is null;
  select jsonb_agg(jsonb_build_array(member.user_id, member.role, member.membership_token) order by member.user_id)
    into roster from public.household_members member where member.household_id = p_household_id;
  status := case when cardinality(blockers) = 0 then 'ready' else 'blocked' end;
  revision := case when status = 'ready' then encode(sha256(convert_to(jsonb_build_array(
    reader, membership.membership_token, family.id, family.default_currency, family.timezone,
    family.plaid_environment, roster, pending_alerts, device_registrations
  )::text, 'UTF8')), 'hex') end;
  currency := family.default_currency;
  timezone := family.timezone;
  return next;
end;
$$;

-- Managed projects can apply default grants to existing public functions.
revoke all on function public.household_join_resource_blockers(uuid,uuid), public.preview_account_deletion(uuid)
  from public, anon, authenticated, service_role;
revoke all on function public.preview_family_exit(uuid) from public, anon, service_role;
grant execute on function public.preview_family_exit(uuid) to authenticated;

create function mintea_plaid_escrow.bump_review_id()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.review_id := gen_random_uuid();
  return new;
end;
$$;
create trigger plaid_exchange_review_changed before update on public.plaid_exchange_requests
for each row when (old is distinct from new) execute function mintea_plaid_escrow.bump_review_id();

-- Every terminal removal serializes on the same provider Item key as stage
-- and attach. A CASCADE can hold parent/Item locks already, so fail promptly
-- on contention to let the existing callers retry in their normal flow.
create function mintea_plaid_escrow.retire_item(p_provider_item_id text, p_confirmed boolean)
returns void language plpgsql set search_path = '' as $$
begin
  if not pg_try_advisory_xact_lock(hashtextextended(p_provider_item_id, 11772)) then
    raise exception 'Bank connection changed' using errcode = '40001';
  end if;
  insert into mintea_plaid_escrow.removed_items as removed values (sha256(convert_to(p_provider_item_id, 'UTF8')), p_confirmed)
  on conflict (item_digest) do update set provider_confirmed = removed.provider_confirmed or excluded.provider_confirmed;
end;
$$;

create or replace function public.record_plaid_disconnect_provider(
  p_item_id uuid, p_household_id uuid, p_owner_id uuid, p_attempt_id uuid
) returns boolean language plpgsql security definer set search_path = '' as $$
declare
  provider_item text;
begin
  select i.plaid_item_id into provider_item from public.plaid_items i
    where i.id = p_item_id and i.household_id = p_household_id and i.owner_user_id = p_owner_id;
  if not found then return false; end if;
  update public.plaid_disconnect_receipts r set provider_removed_at = coalesce(r.provider_removed_at, clock_timestamp())
    where r.item_id = p_item_id and r.household_id = p_household_id and r.owner_user_id = p_owner_id
      and r.attempt_id = p_attempt_id and r.completed_at is null;
  if not found then return false; end if;
  perform mintea_plaid_escrow.retire_item(provider_item, true);
  return true;
end;
$$;

create or replace function public.record_account_deletion_disconnect(p_user_id uuid, p_item_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  provider_item text;
begin
  select i.plaid_item_id into provider_item from public.plaid_items i where i.id = p_item_id;
  if not found then return; end if;
  update public.account_deletion_requests request set disconnected_item_ids = array_append(request.disconnected_item_ids, p_item_id)
    from public.account_deletion_scope(p_user_id) scope
    where request.user_id = p_user_id and request.database_completed_at is null
      and p_item_id = any(scope.item_ids) and p_item_id <> all(request.disconnected_item_ids);
  if found then perform mintea_plaid_escrow.retire_item(provider_item, true); end if;
end;
$$;

-- Some confirmed operations predate this migration. Preserve every provider
-- identity still available from the Item or its formerly attached receipt.
insert into mintea_plaid_escrow.removed_items
select sha256(convert_to(history.provider_item_id, 'UTF8')), true from (
  select i.plaid_item_id as provider_item_id from public.plaid_items i
    join public.plaid_disconnect_receipts d on d.item_id = i.id where d.provider_removed_at is not null
  union
  select r.provider_item_id from public.plaid_exchange_requests r
    join public.plaid_disconnect_receipts d on d.item_id = r.local_item_id where d.provider_removed_at is not null
  union
  select i.plaid_item_id from public.plaid_items i
    join public.account_deletion_requests d on i.id = any(d.disconnected_item_ids)
  union
  select r.provider_item_id from public.plaid_exchange_requests r
    join public.account_deletion_requests d on r.local_item_id = any(d.disconnected_item_ids)
) history where history.provider_item_id is not null
on conflict do nothing;

create function mintea_plaid_escrow.retire_deleted_item()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  -- A local or cascading delete is a fence, never evidence Plaid removed it.
  perform mintea_plaid_escrow.retire_item(old.plaid_item_id, false);
  return old;
end;
$$;
create trigger plaid_item_keep_retirement_fence before delete on public.plaid_items
for each row execute function mintea_plaid_escrow.retire_deleted_item();

create function mintea_plaid_escrow.review_exchange(p_owner_id uuid)
returns table (review_id uuid, environment text, state text, lease_expires_at timestamptz, provider_item_known boolean, item_protected boolean)
language sql set search_path = '' as $$
  select r.review_id, r.environment,
    case when exists (select 1 from mintea_plaid_escrow.removed_items removed
      where removed.item_digest = sha256(convert_to(r.provider_item_id, 'UTF8')) and removed.provider_confirmed) then 'provider_removed'
      when r.cleanup_reserved_at is not null then 'cleanup_reserved'
      when r.reconciliation_required then 'held'
      when r.provider_access_token is not null then 'staged'
      when r.lease_expires_at > clock_timestamp() then 'exchange_live'
      else 'unknown' end,
    coalesce(r.cleanup_lease_expires_at, r.lease_expires_at), r.provider_item_id is not null,
    exists (select 1 from public.plaid_items i where i.plaid_item_id = r.provider_item_id)
  from public.plaid_exchange_requests r where r.owner_user_id = p_owner_id and r.closed_at is null and r.local_item_id is null
  order by r.lease_expires_at, r.review_id;
$$;

create function mintea_plaid_escrow.resolve_reviewed_exchange(
  p_review_id uuid, p_resolution text, p_environment text, p_provider_item_id text, p_evidence_reference text
) returns boolean language plpgsql set search_path = '' as $$
declare
  receipt public.plaid_exchange_requests%rowtype;
begin
  if p_resolution is null or p_resolution not in ('operator_no_grant','provider_removed','existing_item')
    or p_evidence_reference is null or p_evidence_reference !~ '^[A-Za-z0-9._-]{6,96}$' then
    raise exception 'An exact reconciliation outcome and evidence reference are required' using errcode = '22023';
  end if;
  select * into receipt from public.plaid_exchange_requests r where r.review_id = p_review_id and r.environment = p_environment
    and r.closed_at is null and r.local_item_id is null for update;
  if not found or receipt.lease_expires_at > clock_timestamp() or receipt.cleanup_lease_expires_at > clock_timestamp() then
    return false;
  end if;
  if p_resolution = 'operator_no_grant' then
    if p_provider_item_id is not null or receipt.provider_item_id is not null then return false; end if;
  else
    if p_provider_item_id is null or length(p_provider_item_id) not between 1 and 256
      or (receipt.provider_item_id is not null and receipt.provider_item_id <> p_provider_item_id) then return false; end if;
    perform pg_advisory_xact_lock(hashtextextended(p_provider_item_id, 11772));
    if p_resolution = 'existing_item' then
      -- Only a proven duplicate can discard its separate stored secret.
      if receipt.cleanup_reserved_at is not null or receipt.provider_access_token is null
        or exists (select 1 from mintea_plaid_escrow.removed_items r
          where r.item_digest = sha256(convert_to(p_provider_item_id, 'UTF8')))
        or not exists (select 1 from public.plaid_items i join public.plaid_item_secrets secret on secret.item_id = i.id
          where i.plaid_item_id = p_provider_item_id and i.owner_user_id = receipt.owner_user_id
          and i.household_id = receipt.household_id and i.plaid_environment::text = p_environment
          and i.disconnect_requested_at is null and i.status <> 'revoked' and secret.access_token = receipt.provider_access_token)
        then return false; end if;
    else
      if exists (select 1 from public.plaid_items i where i.plaid_item_id = p_provider_item_id) and not exists (
        select 1 from mintea_plaid_escrow.removed_items r where r.item_digest = sha256(convert_to(p_provider_item_id, 'UTF8'))
          and r.provider_confirmed) then return false; end if;
      perform mintea_plaid_escrow.retire_item(p_provider_item_id, true);
    end if;
  end if;
  update public.plaid_exchange_requests r set closed_at = clock_timestamp(), terminal_reason = p_resolution,
    terminal_evidence_digest = sha256(convert_to(p_evidence_reference, 'UTF8')), provider_access_token = null,
    provider_item_id = coalesce(r.provider_item_id, p_provider_item_id), cleanup_claim_id = null, cleanup_lease_expires_at = null
    where r.review_id = p_review_id;
  return found;
end;
$$;

create function mintea_plaid_escrow.claim_reviewed_cleanup(
  p_review_id uuid, p_environment text, p_provider_item_id text, p_evidence_reference text
) returns table (claim_id uuid, access_token text)
language plpgsql set search_path = '' as $$
declare
  receipt public.plaid_exchange_requests%rowtype;
begin
  if p_evidence_reference is null or p_evidence_reference !~ '^[A-Za-z0-9._-]{6,96}$' then
    raise exception 'A verified removal evidence reference is required' using errcode = '22023';
  end if;
  select * into receipt from public.plaid_exchange_requests r where r.review_id = p_review_id
    and r.environment = p_environment and r.provider_item_id = p_provider_item_id
    and r.closed_at is null and r.local_item_id is null and r.provider_access_token is not null for update;
  if not found or receipt.lease_expires_at > clock_timestamp() or receipt.cleanup_lease_expires_at > clock_timestamp() then
    return;
  end if;
  -- Protect an attachable grant while its original scope survives. Current MFA
  -- assurance can change, so it is not a reason to release a cleanup token.
  -- Attachment and removal serialize on the locked receipt and Item.
  if not receipt.reconciliation_required and receipt.cleanup_reserved_at is null and exists (
    select 1 from public.profiles p join public.household_members m on m.user_id = p.id and m.household_id = p.household_id
    join public.households h on h.id = p.household_id
    join auth.sessions s on s.id = receipt.session_id and s.user_id = p.id
    where p.id = receipt.owner_user_id and p.household_id = receipt.household_id
      and h.plaid_environment::text = p_environment and m.membership_token = receipt.membership_token
      and m.role in ('owner', 'member')
      and coalesce((to_jsonb(s)->>'not_after')::timestamptz > clock_timestamp(), true)) then return; end if;

  perform pg_advisory_xact_lock(hashtextextended(p_provider_item_id, 11772));
  if exists (select 1 from public.plaid_items i where i.plaid_item_id = p_provider_item_id)
    or exists (select 1 from mintea_plaid_escrow.removed_items r
      where r.item_digest = sha256(convert_to(p_provider_item_id, 'UTF8')) and r.provider_confirmed)
    or exists (select 1 from public.plaid_exchange_requests r where r.provider_item_id = p_provider_item_id
      and r.review_id <> p_review_id and r.closed_at is null and r.provider_access_token is not null
      and (r.environment <> p_environment or r.owner_user_id <> receipt.owner_user_id or r.household_id <> receipt.household_id
        or r.provider_access_token <> receipt.provider_access_token or r.cleanup_reserved_at is not null)) then return; end if;

  update public.plaid_exchange_requests r set cleanup_reserved_at = coalesce(r.cleanup_reserved_at, clock_timestamp()),
    cleanup_claim_id = gen_random_uuid(), cleanup_lease_expires_at = clock_timestamp() + interval '90 seconds',
    cleanup_evidence_digest = sha256(convert_to(p_evidence_reference, 'UTF8')) where r.review_id = p_review_id
    returning r.cleanup_claim_id, r.provider_access_token into claim_id, access_token;
  return next;
end;
$$;

create unique index plaid_exchange_cleanup_claim on public.plaid_exchange_requests (cleanup_claim_id)
  where cleanup_claim_id is not null;

create function mintea_plaid_escrow.finish_reviewed_cleanup(
  p_claim_id uuid, p_environment text, p_provider_item_id text, p_evidence_reference text
) returns boolean language plpgsql set search_path = '' as $$

declare
  receipt public.plaid_exchange_requests%rowtype;
begin
  if p_evidence_reference is null or p_evidence_reference !~ '^[A-Za-z0-9._-]{6,96}$' then
    raise exception 'A provider removal confirmation is required' using errcode = '22023';
  end if;
  select * into receipt from public.plaid_exchange_requests r where r.cleanup_claim_id = p_claim_id
    and r.environment = p_environment and r.provider_item_id = p_provider_item_id
    and r.closed_at is null and r.cleanup_reserved_at is not null for update;
  if not found then return false; end if;
  perform mintea_plaid_escrow.retire_item(p_provider_item_id, true);
  update public.plaid_exchange_requests r set closed_at = clock_timestamp(), terminal_reason = 'provider_removed',
    terminal_evidence_digest = sha256(convert_to(p_evidence_reference, 'UTF8')), provider_access_token = null,
    cleanup_claim_id = null, cleanup_lease_expires_at = null where r.cleanup_claim_id = p_claim_id;
  return found;
end;
$$;

create function public.guard_plaid_item_against_escrow_cleanup()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and new.plaid_item_id is distinct from old.plaid_item_id then
    raise exception 'The provider Item identity cannot change' using errcode = '55000';
  end if;
  if not pg_try_advisory_xact_lock(hashtextextended(new.plaid_item_id, 11772)) then
    raise exception 'Bank connection changed' using errcode = '40001';
  end if;
  if mintea_plaid_escrow.item_requires_reconciliation(new.plaid_item_id) then
    raise exception 'Bank connection requires reconciliation' using errcode = '55000';
  end if;
  return new;
end;
$$;
create trigger plaid_item_wait_for_escrow_cleanup before insert or update of plaid_item_id, plaid_environment on public.plaid_items
for each row execute function public.guard_plaid_item_against_escrow_cleanup();

create or replace function public.guard_account_deletion_during_plaid_exchange()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if mintea_plaid_escrow.has_open_exchange(new.user_id, null, false)
    or (new.outcome = 'household-deleted' and mintea_plaid_escrow.has_open_exchange(null, new.household_id, true)) then
    raise exception 'A bank connection is still being set up. Review it before deleting this account.' using errcode = '55000';
  end if;
  return new;
end;
$$;

-- A direct Auth deletion must not cascade away an unresolved receipt. A
-- bootstrap Family join must not discard the only household for its review.
create function public.guard_unresolved_plaid_exchange_parent()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if (case when tg_table_schema = 'auth' then mintea_plaid_escrow.has_open_exchange(old.id, null, false)
    else mintea_plaid_escrow.has_open_exchange(null, old.id, true) end) then
    raise exception 'A bank connection still requires review' using errcode = '55000';
  end if;
  return old;
end;
$$;
create trigger auth_user_wait_for_plaid_exchange before delete on auth.users
for each row execute function public.guard_unresolved_plaid_exchange_parent();
create trigger household_wait_for_plaid_exchange before delete on public.households
for each row execute function public.guard_unresolved_plaid_exchange_parent();

revoke all on function public.plaid_exchange_scope_is_current(uuid, uuid, text, uuid, text),
  public.guard_plaid_item_against_escrow_cleanup(), public.guard_unresolved_plaid_exchange_parent(),
  public.guard_account_deletion_during_plaid_exchange()
from public, anon, authenticated, service_role;
revoke all on function public.begin_plaid_exchange(uuid, uuid, text, text, uuid, text),
  public.stage_plaid_exchange(uuid, text, uuid, text, text),
  public.attach_plaid_exchange(uuid, uuid, text, uuid, text, text, uuid, text),
  public.review_saved_plaid_exchange(uuid, uuid, text, uuid, text),
  public.finish_saved_plaid_exchange(uuid, uuid, text, uuid, text, text, text),
  public.read_plaid_exchange_status(uuid, uuid, text, uuid, text),
  public.close_plaid_exchange_without_grant(uuid, text, uuid, text)
from public, anon, authenticated;
grant execute on function public.begin_plaid_exchange(uuid, uuid, text, text, uuid, text),
  public.stage_plaid_exchange(uuid, text, uuid, text, text),
  public.attach_plaid_exchange(uuid, uuid, text, uuid, text, text, uuid, text),
  public.review_saved_plaid_exchange(uuid, uuid, text, uuid, text),
  public.finish_saved_plaid_exchange(uuid, uuid, text, uuid, text, text, text),
  public.read_plaid_exchange_status(uuid, uuid, text, uuid, text),
  public.close_plaid_exchange_without_grant(uuid, text, uuid, text)
to service_role;

revoke all on all functions in schema mintea_plaid_escrow from public, anon, authenticated, service_role;

do $release$
declare
  rpc text;
begin
  foreach rpc in array array[
    'public.begin_plaid_exchange(uuid,uuid,text,text,uuid,text)',
    'public.stage_plaid_exchange(uuid,text,uuid,text,text)',
    'public.attach_plaid_exchange(uuid,uuid,text,uuid,text,text,uuid,text)',
    'public.review_saved_plaid_exchange(uuid,uuid,text,uuid,text)',
    'public.finish_saved_plaid_exchange(uuid,uuid,text,uuid,text,text,text)',
    'public.read_plaid_exchange_status(uuid,uuid,text,uuid,text)',
    'public.close_plaid_exchange_without_grant(uuid,text,uuid,text)',
    'public.record_plaid_disconnect_provider(uuid,uuid,uuid,uuid)',
    'public.record_account_deletion_disconnect(uuid,uuid)'
  ] loop
    if has_function_privilege('anon', rpc, 'EXECUTE')
      or has_function_privilege('authenticated', rpc, 'EXECUTE')
      or not has_function_privilege('service_role', rpc, 'EXECUTE') then
      raise exception 'Could not verify Plaid escrow function permissions for %', rpc;
    end if;
  end loop;
  update mintea_deploy.backend set contract = '20261225081000', revision = null
    where singleton and contract = '20261225080000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
