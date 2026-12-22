-- Keep the original capture fingerprint and transaction ID. A retry of the
-- capture must still return the same entry, even after it changes account.
alter table public.manual_transaction_requests
  add column last_move_review jsonb,
  add column last_move_revision timestamptz;

create function public.manual_transaction_move_account(
  p_account public.accounts, p_owner uuid, p_household uuid, p_currency text
)
returns boolean language sql stable set search_path = '' as $$
  select p_account.owner_user_id = p_owner and p_account.household_id = p_household
    and p_account.visibility = 'private' and p_account.is_manual and not p_account.is_hidden
    and p_account.type not in ('real_estate', 'investment')
    and p_account.deleted_at is null and p_account.merged_into_account_id is null and p_account.merged_at is null
    and p_account.plaid_item_id is null and p_account.plaid_account_id is null
    and p_account.id in (select public.current_visible_account_ids())
    and p_account.currency = p_currency and public.is_manual_account_currency(p_currency);
$$;

-- An evidence writer must see the move before attaching this payment to a
-- plan, or finish attaching it before the move checks for linked activity.
create or replace function public.validate_recurring_bill_evidence()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and new.evidence_ids is not distinct from old.evidence_ids
      and new.account_id is not distinct from old.account_id
      and new.household_id is not distinct from old.household_id then
    return new;
  end if;
  if exists (
    select 1 from unnest(new.evidence_ids) as evidence(id)
    where not exists (
      select 1 from public.transactions entry
      where entry.id = evidence.id and entry.account_id = new.account_id
        and entry.household_id = new.household_id and entry.deleted_at is null
        and entry.amount_cents < 0 and not entry.is_pending and not entry.is_hidden
        and entry.parent_id is null and not entry.has_splits and entry.transfer_pair_id is null
      for key share
    )
  ) then
    raise exception 'A payment is no longer available for this bill' using errcode = '23514';
  end if;
  return new;
end;
$$;

create function public.manual_transaction_move_entry(p_entry public.transactions)
returns boolean language sql stable set search_path = '' as $$
  select p_entry.deleted_at is null and not p_entry.is_pending and not p_entry.is_hidden
    and p_entry.parent_id is null and not p_entry.has_splits and p_entry.transfer_pair_id is null
    and p_entry.plaid_transaction_id is null and p_entry.plaid_pending_removed_at is null
    and p_entry.plaid_removed_at is null and p_entry.plaid_activity_review_id is null
    and not p_entry.plaid_split_adjustment and p_entry.authorized_date is null
    and p_entry.amount_cents between -9007199254740991 and 9007199254740991 and p_entry.amount_cents <> 0
    and not exists (select 1 from public.categories category
      join public.category_groups category_group on category_group.id = category.group_id
      where category.id = p_entry.category_id and category_group.type = 'transfer')
    and not exists (select 1 from public.transactions related where related.deleted_at is null
      and (related.parent_id = p_entry.id or related.transfer_pair_id = p_entry.id))
    and not exists (select 1 from public.family_transaction_attributions related
      where related.transaction_id = p_entry.id)
    and not exists (select 1 from public.family_transaction_review_assignments related
      where related.transaction_id = p_entry.id)
    and not exists (select 1 from public.savings_goal_transfer_receipts related
      where p_entry.id in (related.incoming_id, related.outgoing_id))
    and not exists (select 1 from public.recurring_bill_plans plan
      where plan.household_id = p_entry.household_id
        and (plan.source_payment_id = p_entry.id or p_entry.id = any(plan.evidence_ids)))
    and not exists (select 1 from public.recurring_bill_occurrences occurrence
      join public.recurring_bill_plans plan on plan.id = occurrence.bill_id
      where plan.household_id = p_entry.household_id and p_entry.id = any(occurrence.ignored_payment_ids))
    and not exists (select 1 from public.transaction_receipts receipt
      where receipt.transaction_id = p_entry.id and
        (receipt.household_id <> p_entry.household_id or receipt.owner_user_id <> (select auth.uid())));
$$;

create function public.manual_transaction_move_duplicate(p_entry public.transactions, p_destination uuid)
returns boolean language sql stable set search_path = '' as $$
  select exists (
    select 1 from public.transactions candidate
    where candidate.household_id = p_entry.household_id and candidate.account_id = p_destination
      and candidate.id <> p_entry.id and candidate.deleted_at is null and candidate.parent_id is null
      and candidate.currency = p_entry.currency and candidate.amount_cents = p_entry.amount_cents
      and (candidate.date = p_entry.date or (candidate.plaid_transaction_id is not null
        and (candidate.authorized_date = p_entry.date or abs(candidate.date - p_entry.date) <= 7)))
      and public.normalize_transaction_match(coalesce(nullif(btrim(candidate.original_description), ''), candidate.description))
        = public.normalize_transaction_match(coalesce(nullif(btrim(p_entry.original_description), ''), p_entry.description))
  );
$$;

create function public.preview_manual_transaction_move(p_id uuid, p_revision timestamptz)
returns table (source_id uuid, source_revision timestamptz, destination_id uuid, destination_revision timestamptz)
language sql stable security definer set search_path = '' as $$
  select source.id, source.updated_at, destination.id, destination.updated_at
  from public.manual_account_recovery_principal() reader
  join public.transactions entry on entry.id = p_id and entry.household_id = reader.household_id
  join public.accounts source on source.id = entry.account_id
  join public.accounts destination on destination.household_id = reader.household_id and destination.id <> source.id
  where entry.updated_at = p_revision
    and public.manual_transaction_move_account(source, reader.owner_id, reader.household_id, entry.currency)
    and public.manual_transaction_move_account(destination, reader.owner_id, reader.household_id, entry.currency)
    and public.manual_transaction_move_entry(entry)
    and not public.manual_transaction_move_duplicate(entry, destination.id)
    and exists (select 1 from public.manual_transaction_requests capture where capture.user_id = reader.owner_id
      and capture.household_id = reader.household_id and capture.transaction_id = entry.id and capture.counterpart_id is null)
  order by destination.name, destination.id;
$$;

create function public.move_manual_transaction(
  p_id uuid, p_revision timestamptz, p_source_id uuid, p_source_revision timestamptz,
  p_destination_id uuid, p_destination_revision timestamptz, p_request_id uuid
)
returns uuid language plpgsql security definer set search_path = '' set timezone = 'UTC' as $$
declare
  scope record;
  reader record;
  source public.accounts%rowtype;
  destination public.accounts%rowtype;
  entry public.transactions%rowtype;
  capture public.manual_transaction_requests%rowtype;
  decision jsonb;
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
  if not found or not coalesce(public.manual_transaction_move_account(source, reader.owner_id, reader.household_id, entry.currency), false)
      or not coalesce(public.manual_transaction_move_account(destination, reader.owner_id, reader.household_id, entry.currency), false) then
    raise exception 'These accounts are no longer available for this move.' using errcode = '40001';
  end if;
  select request.* into capture from public.manual_transaction_requests request
    where request.user_id = reader.owner_id and request.household_id = reader.household_id
      and request.transaction_id = p_id and request.counterpart_id is null
    for update;
  if not found then raise exception 'This transaction is no longer available to move.' using errcode = '40001'; end if;

  decision := jsonb_build_array(p_request_id, reader.membership_token, p_id, p_revision,
    p_source_id, p_source_revision, p_destination_id, p_destination_revision);
  if capture.last_move_review ->> 0 = p_request_id::text then
    if capture.last_move_review = decision and entry.account_id = p_destination_id
        and entry.updated_at = capture.last_move_revision and entry.deleted_at is null then
      return p_id;
    end if;
    raise exception 'This move changed. Reload the transaction before trying again.' using errcode = '40001';
  end if;

  if entry.account_id <> p_source_id or entry.updated_at <> p_revision or source.updated_at <> p_source_revision
      or destination.updated_at <> p_destination_revision or not coalesce(public.manual_transaction_move_entry(entry), false)
      or public.manual_transaction_move_duplicate(entry, p_destination_id) then
    raise exception 'This transaction or the accounts changed. Review the move again.' using errcode = '40001';
  end if;

  -- Scope the existing merchant through the standard account trigger. Tags
  -- and private receipts follow the unchanged transaction, household and owner.
  update public.transactions set account_id = p_destination_id where id = entry.id returning * into entry;
  update public.manual_transaction_requests request set last_move_review = decision, last_move_revision = entry.updated_at
    where request.user_id = capture.user_id and request.household_id = capture.household_id
      and request.request_id = capture.request_id;
  return entry.id;
end;
$$;

revoke all on function public.manual_transaction_move_account(public.accounts, uuid, uuid, text),
  public.manual_transaction_move_entry(public.transactions), public.manual_transaction_move_duplicate(public.transactions, uuid),
  public.preview_manual_transaction_move(uuid, timestamptz),
  public.move_manual_transaction(uuid, timestamptz, uuid, timestamptz, uuid, timestamptz, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.preview_manual_transaction_move(uuid, timestamptz),
  public.move_manual_transaction(uuid, timestamptz, uuid, timestamptz, uuid, timestamptz, uuid)
  to authenticated;
notify pgrst, 'reload schema';
