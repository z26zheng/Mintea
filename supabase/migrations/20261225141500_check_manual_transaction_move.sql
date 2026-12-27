-- A move whose reviewed evidence no longer matches can be retired under the
-- same locks as the write. Keep that receipt until the transaction is purged.
create table public.retired_manual_transaction_moves (
  transaction_id uuid not null references public.transactions(id) on delete cascade,
  request_id uuid not null,
  primary key (transaction_id, request_id)
);
alter table public.retired_manual_transaction_moves enable row level security;
create policy financial_mfa_gate on public.retired_manual_transaction_moves as restrictive for all to authenticated
  using ((select public.financial_mfa_authorized())) with check ((select public.financial_mfa_authorized()));
revoke all on public.retired_manual_transaction_moves from public, anon, authenticated, service_role;

create function public.settle_manual_transaction_move(
  p_id uuid, p_revision timestamptz, p_source_id uuid, p_source_revision timestamptz,
  p_destination_id uuid, p_destination_revision timestamptz, p_request_id uuid, p_check_only boolean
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
  accounts_available boolean;
begin
  if p_id is null or p_revision is null or p_source_id is null or p_source_revision is null
      or p_destination_id is null or p_destination_revision is null or p_source_id = p_destination_id or p_request_id is null then
    raise exception 'Review the transaction and both accounts before moving it.' using errcode = '22023';
  end if;
  select * into scope from public.lock_ledger_bulk_scope();
  select * into reader from public.manual_account_recovery_principal()
    where household_id = scope.household_id and membership_token = scope.membership_token;
  if not found then raise exception 'Your transaction access could not be verified.' using errcode = '42501'; end if;

  -- Lock the two accounts in the same order as manual capture. FOR UPDATE
  -- also conflicts with the account guard on concurrent new ledger rows.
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
  if not found then raise exception 'This transaction is no longer available to move.' using errcode = '40001'; end if;

  decision := jsonb_build_array(p_request_id, reader.membership_token, p_id, p_revision,
    p_source_id, p_source_revision, p_destination_id, p_destination_revision);
  if exists (
    select 1 from public.retired_manual_transaction_moves retired
    where retired.transaction_id = p_id and retired.request_id = p_request_id
  ) then
    if p_check_only then return 'retired'; end if;
    raise exception 'This move was retired. Review the move again.' using errcode = '40001';
  end if;

  if p_check_only and capture.last_move_review = decision then
    return 'moved';
  end if;

  accounts_available := entry.id is not null
    and coalesce(public.manual_transaction_move_account(source, reader.owner_id, reader.household_id, entry.currency), false)
    and coalesce(public.manual_transaction_move_account(destination, reader.owner_id, reader.household_id, entry.currency), false);
  if not p_check_only and not accounts_available then
    raise exception 'These accounts are no longer available for this move.' using errcode = '40001';
  end if;
  if capture.last_move_review ->> 0 = p_request_id::text then
    if capture.last_move_review = decision and entry.account_id = p_destination_id
        and entry.updated_at = capture.last_move_revision and entry.deleted_at is null then
      return 'moved';
    end if;
    raise exception 'This move changed. Reload the transaction before trying again.' using errcode = '40001';
  end if;

  if not accounts_available or entry.account_id is distinct from p_source_id or entry.updated_at is distinct from p_revision
      or source.updated_at is distinct from p_source_revision or destination.updated_at is distinct from p_destination_revision
      or not coalesce(public.manual_transaction_move_entry(entry), false)
      or public.manual_transaction_move_duplicate(entry, p_destination_id) then
    if p_check_only then
      -- A request with stale evidence cannot be reviewed again under this ID.
      -- A late copy of the original must see the retirement under these locks.
      insert into public.retired_manual_transaction_moves (transaction_id, request_id) values (p_id, p_request_id);
      return 'retired';
    end if;
    raise exception 'This transaction or the accounts changed. Review the move again.' using errcode = '40001';
  end if;

  if p_check_only then return 'unconfirmed'; end if;

  -- Scope the existing merchant through the standard account trigger. Tags
  -- and private receipts follow the unchanged transaction, household and owner.
  update public.transactions set account_id = p_destination_id where id = entry.id returning * into entry;
  update public.manual_transaction_requests request set last_move_review = decision, last_move_revision = entry.updated_at
    where request.user_id = capture.user_id and request.household_id = capture.household_id
      and request.request_id = capture.request_id;
  return 'moved';
end;
$$;

create or replace function public.move_manual_transaction(
  p_id uuid, p_revision timestamptz, p_source_id uuid, p_source_revision timestamptz,
  p_destination_id uuid, p_destination_revision timestamptz, p_request_id uuid
)
returns uuid language plpgsql security definer set search_path = '' as $$
begin
  perform public.settle_manual_transaction_move(p_id, p_revision, p_source_id, p_source_revision,
    p_destination_id, p_destination_revision, p_request_id, false);
  return p_id;
end;
$$;

create function public.check_manual_transaction_move(
  p_id uuid, p_revision timestamptz, p_source_id uuid, p_source_revision timestamptz,
  p_destination_id uuid, p_destination_revision timestamptz, p_request_id uuid
)
returns text language sql security definer set search_path = '' as $$
  select public.settle_manual_transaction_move(p_id, p_revision, p_source_id, p_source_revision,
    p_destination_id, p_destination_revision, p_request_id, true);
$$;

revoke all on function
  public.settle_manual_transaction_move(uuid, timestamptz, uuid, timestamptz, uuid, timestamptz, uuid, boolean),
  public.check_manual_transaction_move(uuid, timestamptz, uuid, timestamptz, uuid, timestamptz, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.check_manual_transaction_move(uuid, timestamptz, uuid, timestamptz, uuid, timestamptz, uuid)
  to authenticated;

do $release$
begin
  update mintea_deploy.backend set contract = '20261225141500', revision = null
    where singleton and contract = '20261225134000';
  if not found then
    raise exception 'Could not verify the previous Mintea backend contract';
  end if;
end
$release$;
notify pgrst, 'reload schema';
