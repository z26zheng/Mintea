-- Keep at most one short-lived removal receipt per owner. This records only
-- the exact tombstone and the minimal state needed to reverse its removal.
create table public.manual_transaction_removal_undos (
  owner_id uuid primary key,
  household_id uuid not null,
  membership_token uuid not null,
  request_id uuid not null,
  account_id uuid not null references public.accounts(id) on delete cascade,
  transaction_id uuid not null references public.transactions(id) on delete cascade,
  account_revision timestamptz not null,
  reviewed_revision timestamptz not null,
  transaction_revision timestamptz not null,
  removed_at timestamptz not null,
  was_hidden boolean not null,
  tag_ids uuid[] not null,
  restored_at timestamptz,
  foreign key (household_id, owner_id) references public.household_members(household_id, user_id) on delete cascade
);
alter table public.manual_transaction_removal_undos enable row level security;
revoke all on public.manual_transaction_removal_undos from public, anon, authenticated, service_role;

create index manual_transaction_requests_removal_idx
  on public.manual_transaction_requests (user_id, household_id, transaction_id)
  where transaction_id is not null and counterpart_id is null;

create function public.can_undo_manual_transaction_removal(
  p_account public.accounts, p_entry public.transactions
)
returns boolean language sql stable set search_path = '' as $$
  select p_account.owner_user_id = (select auth.uid())
    and p_account.visibility = 'private' and p_account.is_manual
    and p_account.type not in ('real_estate', 'investment') and not p_account.is_hidden
    and p_account.deleted_at is null and p_account.merged_into_account_id is null and p_account.merged_at is null
    and p_account.plaid_item_id is null and p_account.plaid_account_id is null
    and p_entry.account_id = p_account.id and p_entry.household_id = p_account.household_id
    and p_entry.currency = p_account.currency
    and not p_entry.is_pending and p_entry.parent_id is null and not p_entry.has_splits
    and p_entry.transfer_pair_id is null and not p_entry.plaid_split_adjustment
    and p_entry.plaid_transaction_id is null and p_entry.plaid_pending_removed_at is null and p_entry.plaid_removed_at is null
    and exists (
      select 1 from public.manual_transaction_requests request
      where request.user_id = p_account.owner_user_id and request.household_id = p_account.household_id
        and request.transaction_id = p_entry.id and request.counterpart_id is null
    )
    and not exists (
      select 1 from public.categories category join public.category_groups grp on grp.id = category.group_id
      where category.id = p_entry.category_id and grp.type = 'transfer'
    )
    and not exists (select 1 from public.transactions child where child.parent_id = p_entry.id and child.deleted_at is null)
    and not exists (select 1 from public.transaction_receipts attachment where attachment.transaction_id = p_entry.id)
    and not exists (select 1 from public.family_transaction_attributions attribution where attribution.transaction_id = p_entry.id)
    and not exists (select 1 from public.family_transaction_review_assignments assignment where assignment.transaction_id = p_entry.id);
$$;

create function public.manual_transaction_removal_tags(p_id uuid)
returns uuid[] language sql stable set search_path = '' as $$
  select array(select tag.tag_id from public.transaction_tags tag where tag.transaction_id = p_id order by tag.tag_id);
$$;

create function public.preview_manual_transaction_removal_undo(p_id uuid, p_revision timestamptz)
returns timestamptz language sql stable security definer set search_path = '' as $$
  select account.updated_at
  from public.manual_account_recovery_principal() reader
  join public.transactions entry on entry.id = p_id and entry.household_id = reader.household_id
  join public.accounts account on account.id = entry.account_id and account.household_id = reader.household_id
    and account.owner_user_id = reader.owner_id
  where entry.updated_at = p_revision and entry.deleted_at is null
    and public.can_undo_manual_transaction_removal(account, entry);
$$;

create function public.remove_manual_transaction_with_undo(
  p_id uuid, p_revision timestamptz, p_account_revision timestamptz, p_request_id uuid
)
returns table (status text, expires_at timestamptz)
language plpgsql security definer set search_path = '' as $$
declare
  scope record;
  reader record;
  account public.accounts%rowtype;
  entry public.transactions%rowtype;
  receipt public.manual_transaction_removal_undos%rowtype;
  removed timestamptz;
  original_hidden boolean;
  tags uuid[];
begin
  if p_id is null or p_revision is null or p_account_revision is null or p_request_id is null then
    raise exception 'Review the transaction before removing it.' using errcode = '22023';
  end if;
  select * into scope from public.lock_ledger_bulk_scope();
  select * into reader from public.manual_account_recovery_principal()
    where household_id = scope.household_id and membership_token = scope.membership_token;
  if not found then raise exception 'Your transaction access could not be verified.' using errcode = '42501'; end if;

  select undo.* into receipt from public.manual_transaction_removal_undos undo
    where undo.owner_id = reader.owner_id and undo.household_id = reader.household_id
      and undo.membership_token = reader.membership_token and undo.request_id = p_request_id;
  if found then
    if receipt.transaction_id <> p_id or receipt.account_revision <> p_account_revision
        or receipt.reviewed_revision <> p_revision or receipt.removed_at + interval '10 minutes' <= clock_timestamp() then
      raise exception 'This removal review is no longer current.' using errcode = '40001';
    end if;
    return query select case when receipt.restored_at is null then 'removed' else 'restored' end,
      receipt.removed_at + interval '10 minutes';
    return;
  end if;

  select candidate.* into account from public.accounts candidate
    where candidate.id = (select source.account_id from public.transactions source
      where source.id = p_id and source.household_id = reader.household_id)
      and candidate.owner_user_id = reader.owner_id and candidate.household_id = reader.household_id
    for update;
  if not found then raise exception 'This transaction is unavailable.' using errcode = '42501'; end if;
  select candidate.* into entry from public.transactions candidate
    where candidate.id = p_id and candidate.account_id = account.id and candidate.household_id = reader.household_id
    for update;
  if not found or entry.deleted_at is not null or entry.updated_at is distinct from p_revision
      or account.updated_at is distinct from p_account_revision
      or not coalesce(public.can_undo_manual_transaction_removal(account, entry), false) then
    raise exception 'The transaction changed. Review it again before removing it.' using errcode = '40001';
  end if;

  tags := public.manual_transaction_removal_tags(entry.id);
  original_hidden := entry.is_hidden;
  removed := clock_timestamp();
  update public.transactions target set deleted_at = removed, is_hidden = true where target.id = entry.id
    returning target.* into strict entry;

  insert into public.manual_transaction_removal_undos
    (owner_id, household_id, membership_token, request_id, account_id, transaction_id,
     account_revision, reviewed_revision, transaction_revision, removed_at, was_hidden, tag_ids, restored_at)
  values (reader.owner_id, reader.household_id, reader.membership_token, p_request_id,
    account.id, entry.id, account.updated_at, p_revision, entry.updated_at, removed, original_hidden, tags, null)
  on conflict (owner_id) do update set household_id = excluded.household_id,
    membership_token = excluded.membership_token, request_id = excluded.request_id,
    account_id = excluded.account_id, transaction_id = excluded.transaction_id,
    account_revision = excluded.account_revision, reviewed_revision = excluded.reviewed_revision,
    transaction_revision = excluded.transaction_revision, removed_at = excluded.removed_at, was_hidden = excluded.was_hidden, tag_ids = excluded.tag_ids, restored_at = null;

  return query select 'removed'::text, removed + interval '10 minutes';
end;
$$;

create function public.undo_manual_transaction_removal(p_id uuid, p_request_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  scope record;
  reader record;
  receipt public.manual_transaction_removal_undos%rowtype;
  account public.accounts%rowtype;
  entry public.transactions%rowtype;
begin
  select * into scope from public.lock_ledger_bulk_scope();
  select * into reader from public.manual_account_recovery_principal()
    where household_id = scope.household_id and membership_token = scope.membership_token;
  if not found then raise exception 'Your transaction access could not be verified.' using errcode = '42501'; end if;

  select undo.* into receipt from public.manual_transaction_removal_undos undo
    where undo.owner_id = reader.owner_id and undo.household_id = reader.household_id
      and undo.membership_token = reader.membership_token and undo.request_id = p_request_id and undo.transaction_id = p_id;
  if not found or receipt.removed_at + interval '10 minutes' <= clock_timestamp() then
    raise exception 'Undo for this removal is no longer available.' using errcode = '40001';
  end if;
  select candidate.* into account from public.accounts candidate
    where candidate.id = receipt.account_id and candidate.owner_user_id = reader.owner_id
      and candidate.household_id = reader.household_id for update;
  select candidate.* into entry from public.transactions candidate
    where candidate.id = receipt.transaction_id and candidate.account_id = account.id
      and candidate.household_id = reader.household_id for update;
  if not found or account.updated_at is distinct from receipt.account_revision
      or receipt.removed_at + interval '10 minutes' <= clock_timestamp()
      or not coalesce(public.can_undo_manual_transaction_removal(account, entry), false) then
    raise exception 'The records changed. Undo for this removal is no longer available.' using errcode = '40001';
  end if;
  if receipt.restored_at is not null and entry.deleted_at is null then return; end if;
  if receipt.restored_at is not null or entry.deleted_at is distinct from receipt.removed_at
      or entry.updated_at is distinct from receipt.transaction_revision or not entry.is_hidden
      or public.manual_transaction_removal_tags(entry.id) is distinct from receipt.tag_ids then
    raise exception 'The records changed. Undo for this removal is no longer available.' using errcode = '40001';
  end if;

  update public.transactions target set deleted_at = null, is_hidden = receipt.was_hidden where target.id = entry.id;
  update public.manual_transaction_removal_undos undo set restored_at = clock_timestamp()
    where undo.owner_id = receipt.owner_id and undo.request_id = receipt.request_id;
end;
$$;

revoke all on function public.can_undo_manual_transaction_removal(public.accounts, public.transactions),
  public.manual_transaction_removal_tags(uuid), public.preview_manual_transaction_removal_undo(uuid, timestamptz),
  public.remove_manual_transaction_with_undo(uuid, timestamptz, timestamptz, uuid),
  public.undo_manual_transaction_removal(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.preview_manual_transaction_removal_undo(uuid, timestamptz),
  public.remove_manual_transaction_with_undo(uuid, timestamptz, timestamptz, uuid),
  public.undo_manual_transaction_removal(uuid, uuid) to authenticated;
notify pgrst, 'reload schema';
