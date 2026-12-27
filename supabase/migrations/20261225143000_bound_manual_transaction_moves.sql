-- Keep one pending move per capture. Only the server can issue a request ID
-- for the reviewed transaction, accounts and membership.
alter table public.manual_transaction_requests
  add column pending_move_review jsonb,
  add column pending_move_expires_at timestamptz,
  add constraint manual_transaction_requests_move_authorization_pair
    check ((pending_move_review is null) = (pending_move_expires_at is null));
revoke all on public.manual_transaction_requests from public, anon, authenticated;

create function public.process_manual_transaction_move(
  p_id uuid, p_revision timestamptz, p_source_id uuid, p_source_revision timestamptz,
  p_destination_id uuid, p_destination_revision timestamptz, p_request_id uuid, p_action text
)
returns text language plpgsql security definer set search_path = '' set timezone = 'UTC' as $$
declare
  scope record;
  reader record;
  source public.accounts%rowtype;
  destination public.accounts%rowtype;
  entry public.transactions%rowtype;
  capture public.manual_transaction_requests%rowtype;
  decision jsonb;
  completed boolean;
  accounts_available boolean;
  eligible boolean;
  issued_id uuid;
begin
  if p_action is null or p_action not in ('prepare', 'check', 'move')
      or (p_action = 'prepare') is distinct from (p_request_id is null)
      or p_id is null or p_revision is null or p_source_id is null or p_source_revision is null
      or p_destination_id is null or p_destination_revision is null or p_source_id = p_destination_id then
    raise exception 'Review the transaction and both accounts before moving it.' using errcode = '22023';
  end if;
  select * into scope from public.lock_ledger_bulk_scope();
  select * into reader from public.manual_account_recovery_principal()
    where household_id = scope.household_id and membership_token = scope.membership_token;
  if not found then raise exception 'Your transaction access could not be verified.' using errcode = '42501'; end if;

  -- Keep the existing account, ledger row and capture lock order. The accounts
  -- also prevent a new posting from changing eligibility during the move.
  perform 1 from public.accounts account
    where account.id in (p_source_id, p_destination_id) and account.household_id = reader.household_id
      and account.owner_user_id = reader.owner_id
    order by account.id for update;
  select account.* into source from public.accounts account
    where account.id = p_source_id and account.household_id = reader.household_id and account.owner_user_id = reader.owner_id;
  select account.* into destination from public.accounts account
    where account.id = p_destination_id and account.household_id = reader.household_id and account.owner_user_id = reader.owner_id;
  select ledger.* into entry from public.transactions ledger
    where ledger.id = p_id and ledger.household_id = reader.household_id
      and ledger.account_id in (source.id, destination.id)
    for update;
  select request.* into capture from public.manual_transaction_requests request
    where request.user_id = reader.owner_id and request.household_id = reader.household_id
      and request.transaction_id = p_id and request.counterpart_id is null
    for update;
  if not found then return 'retired'; end if;

  decision := jsonb_build_array(p_request_id, reader.membership_token, p_id, p_revision,
    p_source_id, p_source_revision, p_destination_id, p_destination_revision);
  completed := coalesce(capture.last_move_review = decision, false);
  if p_action = 'check' and completed then return 'moved'; end if;
  if p_action <> 'prepare' and not completed and capture.pending_move_review is distinct from decision then
    return 'retired';
  end if;

  accounts_available := entry.id is not null
    and coalesce(public.manual_transaction_move_account(source, reader.owner_id, reader.household_id, entry.currency), false)
    and coalesce(public.manual_transaction_move_account(destination, reader.owner_id, reader.household_id, entry.currency), false);
  if completed then
    if accounts_available and entry.account_id = p_destination_id
        and entry.updated_at = capture.last_move_revision and entry.deleted_at is null then
      return 'moved';
    end if;
    return 'retired';
  end if;

  eligible := accounts_available and entry.account_id = p_source_id and entry.updated_at = p_revision
    and source.updated_at = p_source_revision and destination.updated_at = p_destination_revision
    and coalesce(public.manual_transaction_move_entry(entry), false)
    and not public.manual_transaction_move_duplicate(entry, p_destination_id);
  if p_action = 'prepare' then
    if eligible is not true then return 'retired'; end if;
    issued_id := gen_random_uuid();
    update public.manual_transaction_requests request set
      pending_move_review = jsonb_set(decision, '{0}', to_jsonb(issued_id)),
      pending_move_expires_at = clock_timestamp() + interval '10 minutes'
    where request.user_id = capture.user_id and request.household_id = capture.household_id
      and request.request_id = capture.request_id;
    return issued_id::text;
  end if;

  if eligible is not true or capture.pending_move_expires_at is null or capture.pending_move_expires_at <= clock_timestamp() then
    -- Only the exact authorization can be retired. Returning a result lets
    -- the retirement commit even when the move itself cannot proceed.
    update public.manual_transaction_requests request set pending_move_review = null, pending_move_expires_at = null
    where request.user_id = capture.user_id and request.household_id = capture.household_id
      and request.request_id = capture.request_id;
    return 'retired';
  end if;
  if p_action = 'check' then return 'unconfirmed'; end if;

  -- Scope the existing merchant through the standard account trigger. Tags
  -- and private receipts follow the unchanged transaction, household and owner.
  update public.transactions set account_id = p_destination_id where id = entry.id returning * into entry;
  update public.manual_transaction_requests request set last_move_review = decision, last_move_revision = entry.updated_at,
    pending_move_review = null, pending_move_expires_at = null
  where request.user_id = capture.user_id and request.household_id = capture.household_id
    and request.request_id = capture.request_id;
  return 'moved';
end;
$$;

create function public.prepare_manual_transaction_move(
  p_id uuid, p_revision timestamptz, p_source_id uuid, p_source_revision timestamptz,
  p_destination_id uuid, p_destination_revision timestamptz
)
returns uuid language plpgsql security definer set search_path = '' as $$
begin
  return nullif(public.process_manual_transaction_move(p_id, p_revision, p_source_id, p_source_revision,
    p_destination_id, p_destination_revision, null, 'prepare'), 'retired')::uuid;
end;
$$;

create or replace function public.move_manual_transaction(
  p_id uuid, p_revision timestamptz, p_source_id uuid, p_source_revision timestamptz,
  p_destination_id uuid, p_destination_revision timestamptz, p_request_id uuid
)
returns uuid language plpgsql security definer set search_path = '' as $$
begin
  if public.process_manual_transaction_move(p_id, p_revision, p_source_id, p_source_revision,
    p_destination_id, p_destination_revision, p_request_id, 'move') = 'moved' then
    return p_id;
  end if;
  return null;
end;
$$;

create or replace function public.check_manual_transaction_move(
  p_id uuid, p_revision timestamptz, p_source_id uuid, p_source_revision timestamptz,
  p_destination_id uuid, p_destination_revision timestamptz, p_request_id uuid
)
returns text language sql security definer set search_path = '' as $$
  select public.process_manual_transaction_move(p_id, p_revision, p_source_id, p_source_revision,
    p_destination_id, p_destination_revision, p_request_id, 'check');
$$;

revoke all on function
  public.process_manual_transaction_move(uuid, timestamptz, uuid, timestamptz, uuid, timestamptz, uuid, text),
  public.prepare_manual_transaction_move(uuid, timestamptz, uuid, timestamptz, uuid, timestamptz),
  public.move_manual_transaction(uuid, timestamptz, uuid, timestamptz, uuid, timestamptz, uuid),
  public.check_manual_transaction_move(uuid, timestamptz, uuid, timestamptz, uuid, timestamptz, uuid)
  from public, anon, authenticated, service_role;
grant execute on function
  public.prepare_manual_transaction_move(uuid, timestamptz, uuid, timestamptz, uuid, timestamptz),
  public.move_manual_transaction(uuid, timestamptz, uuid, timestamptz, uuid, timestamptz, uuid),
  public.check_manual_transaction_move(uuid, timestamptz, uuid, timestamptz, uuid, timestamptz, uuid)
  to authenticated;

-- Unissued IDs now fail closed, including requests retired before this patch.
-- The completed receipt on the capture row is kept for exact replay.
drop function public.settle_manual_transaction_move(uuid, timestamptz, uuid, timestamptz, uuid, timestamptz, uuid, boolean);
drop table public.retired_manual_transaction_moves;

do $release$
begin
  update mintea_deploy.backend set revision = null
    where singleton and contract = '20261225141500';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
