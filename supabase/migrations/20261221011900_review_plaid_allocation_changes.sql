-- A bank correction must never relabel user allocations or silently undo a
-- transfer link. Keep the Item cursor at the reviewed boundary.
create table public.plaid_activity_reviews (
  id uuid primary key default gen_random_uuid(),
  item_id uuid references public.plaid_items(id) on delete set null,
  household_id uuid not null references public.households(id) on delete cascade,
  account_id uuid not null references public.accounts(id) on delete cascade,
  source_id uuid not null references public.transactions(id) on delete cascade,
  applied_transaction_id uuid references public.transactions(id) on delete set null,
  owner_user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in ('split_currency', 'transfer_change')),
  cursor_at_review text,
  provider_id text not null,
  old_amount bigint not null,
  old_currency text not null,
  old_date date not null,
  bank_amount bigint not null,
  bank_currency text not null,
  bank_date date not null,
  source_revision timestamptz not null,
  allocation_snapshot jsonb not null,
  revision uuid not null default gen_random_uuid(),
  created_at timestamptz not null default now(),
  approved_at timestamptz,
  applied_at timestamptz,
  obsolete_at timestamptz,
  restored_at timestamptz
);
create unique index plaid_activity_reviews_live_idx on public.plaid_activity_reviews(item_id, source_id, kind)
  where applied_at is null and obsolete_at is null;
create index plaid_activity_reviews_owner_idx on public.plaid_activity_reviews(owner_user_id, created_at desc);
alter table public.plaid_activity_reviews enable row level security;
revoke all on public.plaid_activity_reviews from public, anon, authenticated;

alter table public.transactions add column plaid_activity_review_id uuid references public.plaid_activity_reviews(id) on delete set null;
create index transactions_plaid_activity_review_idx on public.transactions(plaid_activity_review_id)
  where plaid_activity_review_id is not null;

create function public.guard_plaid_activity_review_archive()
returns trigger language plpgsql set search_path = '' as $$
begin
  if current_user in ('authenticated', 'anon') then
    if tg_op = 'INSERT' then
      if new.plaid_activity_review_id is not null then
        raise exception 'Bank allocation archives are managed by sync' using errcode = '42501';
      end if;
    elsif new.plaid_activity_review_id is distinct from old.plaid_activity_review_id
      or (old.plaid_activity_review_id is not null and new.deleted_at is distinct from old.deleted_at) then
      raise exception 'Bank allocation archives are managed by sync' using errcode = '42501';
    end if;
  end if;
  -- Legacy provider updates also propagate parent fields directly. An
  -- archived allocation keeps its original denomination and provenance even
  -- after the user creates a new split on the corrected transaction.
  if tg_op = 'UPDATE' and old.plaid_activity_review_id is not null
    and new.plaid_activity_review_id = old.plaid_activity_review_id then
    new.currency := old.currency;
    new.amount_cents := old.amount_cents;
    new.parent_id := old.parent_id;
    new.date := old.date;
    new.authorized_date := old.authorized_date;
    new.date_overridden := old.date_overridden;
    new.is_pending := old.is_pending;
    new.deleted_at := old.deleted_at;
  end if;
  return new;
end;
$$;
create trigger transactions_guard_plaid_activity_review_archive
before insert or update on public.transactions
for each row execute function public.guard_plaid_activity_review_archive();

create or replace function public.sync_split_child_date()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.parent_id is null and (
    new.date is distinct from old.date or new.authorized_date is distinct from old.authorized_date
    or new.currency is distinct from old.currency or new.is_pending is distinct from old.is_pending
    or new.date_overridden is distinct from old.date_overridden
  ) then
    update public.transactions child
       set date = new.date, authorized_date = new.authorized_date, date_overridden = new.date_overridden,
           currency = new.currency, is_pending = new.is_pending
     where child.parent_id = new.id and child.household_id = new.household_id
       and child.account_id = new.account_id and child.plaid_activity_review_id is null;
  end if;
  return null;
end;
$$;

create function public.plaid_review_allocations(p_source public.transactions)
returns jsonb language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', child.id, 'updated_at', child.updated_at, 'amount_cents', child.amount_cents,
    'currency', child.currency, 'description', child.description, 'adjustment', child.plaid_split_adjustment
  ) order by child.id), '[]'::jsonb)
  from public.transactions child
  where child.parent_id = p_source.id and child.household_id = p_source.household_id
    and child.account_id = p_source.account_id and child.plaid_activity_review_id is null
    and (child.deleted_at is null or (
      p_source.plaid_removed_at is not null and child.deleted_at = p_source.plaid_removed_at
      and child.plaid_removed_at = p_source.plaid_removed_at
    ));
$$;

alter function public.apply_plaid_transaction_sync(uuid, uuid, text, text, timestamptz, jsonb, jsonb, text[])
  rename to apply_plaid_transaction_delta_internal;
revoke all on function public.apply_plaid_transaction_delta_internal(uuid, uuid, text, text, timestamptz, jsonb, jsonb, text[])
  from public, anon, authenticated;

-- The existing delta writer remains responsible for imports. This preflight
-- serializes against the same Item and accounts, and disposes of no activity
-- until every safety decision in the delta has been approved.
create function public.apply_reviewed_plaid_transaction_sync(
  p_item_id uuid, p_household_id uuid, p_start_cursor text, p_next_cursor text, p_started_at timestamptz,
  p_accounts jsonb, p_changes jsonb, p_removed text[]
)
returns table (applied boolean, added integer, modified integer, removed integer, accounts_imported integer, review_required boolean)
language plpgsql security definer set search_path = '' as $$
declare
  item public.plaid_items%rowtype;
  account public.accounts%rowtype;
  posted public.transactions%rowtype;
  pending public.transactions%rowtype;
  source public.transactions%rowtype;
  effective public.transactions%rowtype;
  peer public.transactions%rowtype;
  prior public.plaid_activity_reviews%rowtype;
  writer record;
  incoming record;
  review_kind text;
  allocations jsonb;
  chosen uuid[] := '{}';
  archive_at timestamptz;
  blocked boolean := false;
  effective_currency text;
  effective_amount bigint;
  effective_date date;
begin
  select candidate.* into item from public.plaid_items candidate
    where candidate.id = p_item_id and candidate.household_id = p_household_id for update;
  if not found then raise exception 'The connection no longer exists' using errcode = 'MTS02'; end if;
  if item.disconnect_requested_at is not null then
    raise exception 'This connection is disconnecting' using errcode = 'MTS02';
  end if;
  if item.transactions_cursor is distinct from p_start_cursor then
    return query select false, 0, 0, 0, 0, false;
    return;
  end if;
  if item.setup_pending then raise exception 'Bank setup is still pending' using errcode = 'MPL02'; end if;
  if item.status = 'revoked' then
    raise exception 'The bank revoked access during sync' using errcode = 'MTS01';
  end if;

  -- The posted form contains the full provider record. When both forms are
  -- in this delta, examining the intermediate pending record would demand
  -- approval for an update that never needs to reach the ledger.
  select coalesce(jsonb_agg(entry.change order by entry.position), '[]') into p_changes
  from jsonb_array_elements(p_changes) with ordinality entry(change, position)
  where not (coalesce((entry.change->>'is_pending')::boolean, false) and exists (
    select 1 from jsonb_array_elements(p_changes) posted_change(change)
    where posted_change.change->>'pending_transaction_id' = entry.change->>'plaid_transaction_id'
      and posted_change.change->>'plaid_account_id' = entry.change->>'plaid_account_id'
      and not (posted_change.change->>'is_pending')::boolean
  ));

  perform 1 from public.accounts a
    where a.plaid_item_id = item.id and a.household_id = item.household_id
      and a.deleted_at is null and a.merged_into_account_id is null
      and a.plaid_account_id in (select change.plaid_account_id from jsonb_to_recordset(p_changes) change(plaid_account_id text))
    order by a.id for update;

  for incoming in select * from jsonb_to_recordset(p_changes) as change(
    plaid_account_id text, plaid_transaction_id text, pending_transaction_id text,
    amount_cents bigint, currency text, date date, is_pending boolean, operation text
  ) loop
    select a.* into account from public.accounts a where a.plaid_item_id = item.id
      and a.household_id = item.household_id and a.plaid_account_id = incoming.plaid_account_id
      and a.deleted_at is null and a.merged_into_account_id is null;
    if not found then continue; end if;
    if account.owner_user_id <> item.owner_user_id then
      raise exception 'Bank account ownership changed' using errcode = 'MTS02';
    end if;

    select t.* into posted from public.transactions t where t.account_id = account.id and t.household_id = account.household_id
      and t.plaid_transaction_id = incoming.plaid_transaction_id for update;
    select t.* into pending from public.transactions t where t.account_id = account.id and t.household_id = account.household_id
      and t.plaid_transaction_id = incoming.pending_transaction_id and t.is_pending and not incoming.is_pending for update;
    effective := posted;
    if posted.id is null then effective := pending; end if;
    if effective.id is null or (effective.deleted_at is not null
       and effective.deleted_at is distinct from effective.plaid_pending_removed_at
       and effective.deleted_at is distinct from effective.plaid_removed_at) then continue; end if;
    if incoming.operation = 'added' and posted.id is not null and pending.id is null
       and not (posted.is_pending and not incoming.is_pending)
       and posted.plaid_pending_removed_at is null and posted.plaid_removed_at is null then continue; end if;

    effective_currency := case when effective.amount_overridden then upper(btrim(effective.currency)) else upper(btrim(incoming.currency)) end;
    effective_amount := case when effective.amount_overridden then effective.amount_cents else incoming.amount_cents end;
    effective_date := case when effective.date_overridden then effective.date else incoming.date end;

    source := effective;
    if posted.id is not null and pending.id is not null and posted.id <> pending.id
      and not posted.has_splits and posted.deleted_at is null and posted.transfer_pair_id is null
      and pending.has_splits then source := pending; end if;
    if not source.has_splits and source.plaid_removed_at is null and effective.transfer_pair_id is null then
      continue;
    end if;
    allocations := '[]'::jsonb;
    if source.has_splits or source.plaid_removed_at is not null then
      perform 1 from public.transactions child
        where child.parent_id = source.id and child.account_id = source.account_id and child.household_id = source.household_id
        order by child.id for update;
      allocations := public.plaid_review_allocations(source);
    end if;
    review_kind := null;
    if exists (select 1 from jsonb_array_elements(allocations) child where upper(btrim(child->>'currency')) <> effective_currency) then
      review_kind := 'split_currency';
    elsif effective.transfer_pair_id is not null and (
      effective.amount_cents <> effective_amount or upper(btrim(effective.currency)) <> effective_currency
      or effective.date <> effective_date or effective.is_pending is distinct from incoming.is_pending
    ) then
      -- The normal ledger trigger discards a link on these changes. Include
      -- the counterpart revision in the approval, but disclose none of it.
      select t.* into peer from public.transactions t where t.id = effective.transfer_pair_id;
      review_kind := 'transfer_change';
      allocations := jsonb_build_object('peer', peer.id, 'revision', peer.updated_at);
    end if;
    if review_kind is null then continue; end if;

    select r.* into prior from public.plaid_activity_reviews r
      where r.item_id = item.id and r.source_id = source.id and r.kind = review_kind
        and r.applied_at is null and r.obsolete_at is null for update;
    if prior.id is null then
      insert into public.plaid_activity_reviews(item_id, household_id, account_id, source_id, owner_user_id, kind,
        cursor_at_review, provider_id, old_amount, old_currency, old_date, bank_amount, bank_currency, bank_date,
        source_revision, allocation_snapshot)
      values (item.id, item.household_id, account.id, source.id, item.owner_user_id, review_kind,
        p_start_cursor, incoming.plaid_transaction_id, source.amount_cents, source.currency, source.date,
        incoming.amount_cents, upper(btrim(incoming.currency)), incoming.date, source.updated_at, allocations)
      returning * into prior;
    elsif (prior.cursor_at_review, prior.provider_id, prior.bank_amount, prior.bank_currency, prior.bank_date,
           prior.source_revision, prior.allocation_snapshot) is distinct from
          (p_start_cursor, incoming.plaid_transaction_id, incoming.amount_cents, upper(btrim(incoming.currency)), incoming.date,
           source.updated_at, allocations) then
      update public.plaid_activity_reviews r set
        cursor_at_review = p_start_cursor, provider_id = incoming.plaid_transaction_id, old_amount = source.amount_cents,
        old_currency = source.currency, old_date = source.date, bank_amount = incoming.amount_cents,
        bank_currency = upper(btrim(incoming.currency)), bank_date = incoming.date, source_revision = source.updated_at,
        allocation_snapshot = allocations, approved_at = null, revision = gen_random_uuid()
      where r.id = prior.id returning * into prior;
    end if;
    chosen := array_append(chosen, prior.id);
    blocked := blocked or prior.approved_at is null;
  end loop;

  update public.plaid_activity_reviews r set obsolete_at = clock_timestamp()
    where r.item_id = item.id and r.applied_at is null and r.obsolete_at is null and not (r.id = any(chosen));
  if blocked then
    return query select false, 0, 0, 0, 0, true;
    return;
  end if;

  archive_at := clock_timestamp();
  update public.transactions child
     set deleted_at = archive_at, plaid_removed_at = null, plaid_activity_review_id = r.id,
         plaid_split_adjustment = false
    from public.plaid_activity_reviews r
   where r.id = any(chosen) and r.kind = 'split_currency' and child.parent_id = r.source_id
     and child.account_id = r.account_id and child.household_id = r.household_id
     and child.id in (select (part->>'id')::uuid from jsonb_array_elements(r.allocation_snapshot) part);
  update public.transactions t set transfer_pair_id = null
    from public.plaid_activity_reviews r where r.id = any(chosen) and r.kind = 'transfer_change'
      and t.id = r.source_id and t.account_id = r.account_id and t.household_id = r.household_id;

  select * into writer from public.apply_plaid_transaction_delta_internal(
    p_item_id, p_household_id, p_start_cursor, p_next_cursor, p_started_at, p_accounts, p_changes, p_removed);
  if not writer.applied and cardinality(chosen) > 0 then
    raise exception 'Bank activity changed before applying the review' using errcode = '40001';
  end if;

  update public.plaid_activity_reviews r set applied_at = archive_at, revision = gen_random_uuid(),
    applied_transaction_id = t.id
    from public.transactions t where r.id = any(chosen) and t.account_id = r.account_id
      and t.household_id = r.household_id and t.plaid_transaction_id = r.provider_id;
  update public.transactions t set needs_review = true
    from public.plaid_activity_reviews r where r.id = any(chosen) and r.applied_transaction_id = t.id
      and t.deleted_at is null and not t.needs_review;

  return query select writer.applied, writer.added, writer.modified, writer.removed, writer.accounts_imported, false;
end;
$$;

-- The older server RPC signature receives the same safe behavior during
-- rollout. The current Edge Function additionally receives review_required.
create function public.apply_plaid_transaction_sync(
  p_item_id uuid, p_household_id uuid, p_start_cursor text, p_next_cursor text, p_started_at timestamptz,
  p_accounts jsonb, p_changes jsonb, p_removed text[]
)
returns table (applied boolean, added integer, modified integer, removed integer, accounts_imported integer)
language sql security definer set search_path = '' as $$
  select result.applied, result.added, result.modified, result.removed, result.accounts_imported
  from public.apply_reviewed_plaid_transaction_sync(
    p_item_id, p_household_id, p_start_cursor, p_next_cursor, p_started_at, p_accounts, p_changes, p_removed
  ) result;
$$;

-- Only the current connection owner can inspect a review or the saved
-- allocations. An interrupted read never exposes provider or peer IDs.
create function public.read_plaid_activity_reviews()
returns table (
  id uuid, item_id uuid, account_name text, description text, kind text, revision uuid, state text,
  old_amount bigint, old_currency text, old_date date, bank_amount bigint, bank_currency text, bank_date date,
  allocations jsonb, applied_transaction_id uuid, can_restore boolean
)
language sql stable security definer set search_path = '' as $$
  select r.id, r.item_id, account.name, source.description, r.kind, r.revision,
    case when r.restored_at is not null then 'restored'
      when r.applied_at is not null then 'applied' when r.approved_at is not null then 'approved' else 'pending' end,
    r.old_amount, r.old_currency, r.old_date, r.bank_amount, r.bank_currency, r.bank_date,
    case when r.kind = 'split_currency' then (
      select coalesce(jsonb_agg(jsonb_build_object('description', part->>'description',
        'amount_cents', part->'amount_cents', 'currency', part->>'currency') order by part->>'id'), '[]')
      from jsonb_array_elements(r.allocation_snapshot) part
    ) else '[]'::jsonb end,
    case when active.deleted_at is null then active.id else null end,
    coalesce(r.kind = 'split_currency' and r.applied_at is not null and r.restored_at is null
      and active.id is not null and active.deleted_at is null and not active.has_splits and active.transfer_pair_id is null
      and public.transaction_rule_allowed_category(active.category_id)
      and coalesce(active.plaid_category->>'primary', '') not in ('TRANSFER_IN', 'TRANSFER_OUT')
      and (select count(*) >= 2 and sum(t.amount_cents) = active.amount_cents and bool_and(t.currency = active.currency)
           from public.transactions t where t.plaid_activity_review_id = r.id and t.account_id = r.account_id
             and t.household_id = r.household_id and t.deleted_at is not null), false)
  from public.plaid_activity_reviews r
  join public.accounts account on account.id = r.account_id and account.household_id = r.household_id
    and account.owner_user_id = r.owner_user_id
  join public.profiles profile on profile.id = r.owner_user_id and profile.household_id = r.household_id
  join public.household_members member on member.user_id = profile.id and member.household_id = profile.household_id
  join public.transactions source on source.id = r.source_id and source.account_id = account.id
  left join public.transactions active on active.id = r.applied_transaction_id and active.account_id = account.id
  where r.owner_user_id = (select auth.uid()) and (select public.financial_mfa_authorized())
    and account.deleted_at is null and account.merged_into_account_id is null and r.obsolete_at is null
    and (r.applied_at is not null or exists (
      select 1 from public.plaid_items item where item.id = r.item_id and item.id = account.plaid_item_id
        and item.owner_user_id = r.owner_user_id and item.disconnect_requested_at is null
    ))
  order by (r.applied_at is not null), r.created_at desc, r.id;
$$;

create function public.set_plaid_activity_review_approval(p_review_id uuid, p_expected_revision uuid, p_approve boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare
  review public.plaid_activity_reviews%rowtype;
  source public.transactions%rowtype;
  item public.plaid_items%rowtype;
  allocations jsonb;
begin
  if auth.uid() is null or not public.financial_mfa_authorized() or p_approve is null then
    raise exception 'Verify your account before reviewing a bank update.' using errcode = '42501';
  end if;
  select r.* into review from public.plaid_activity_reviews r where r.id = p_review_id and r.owner_user_id = auth.uid();
  if not found then raise exception 'This bank update is unavailable.' using errcode = 'P0002'; end if;
  select i.* into item from public.plaid_items i where i.id = review.item_id
    and i.household_id = review.household_id and i.owner_user_id = auth.uid()
    and i.disconnect_requested_at is null and i.status <> 'revoked' for update;
  if not found then raise exception 'This connection is unavailable.' using errcode = 'P0002'; end if;
  perform 1 from public.accounts account
    join public.profiles profile on profile.id = account.owner_user_id and profile.household_id = account.household_id
    join public.household_members member on member.user_id = profile.id and member.household_id = profile.household_id
    where account.id = review.account_id and account.plaid_item_id = item.id
      and account.owner_user_id = auth.uid() and account.deleted_at is null and account.merged_into_account_id is null
    for update of account;
  if not found then raise exception 'This account is unavailable.' using errcode = 'P0002'; end if;
  select t.* into source from public.transactions t where t.id = review.source_id and t.account_id = review.account_id for update;
  perform 1 from public.transactions t where t.parent_id = source.id and t.account_id = source.account_id order by t.id for update;
  if review.kind = 'split_currency' then
    allocations := public.plaid_review_allocations(source);
  else
    select jsonb_build_object('peer', peer.id, 'revision', peer.updated_at) into allocations
    from public.transactions peer where peer.id = source.transfer_pair_id;
  end if;
  if p_approve and (source.updated_at is distinct from review.source_revision or
      allocations is distinct from review.allocation_snapshot or item.transactions_cursor is distinct from review.cursor_at_review) then
    raise exception 'The saved activity changed. Refresh this bank and reopen the review.' using errcode = '40001';
  end if;
  update public.plaid_activity_reviews r set approved_at = case when p_approve then clock_timestamp() end, revision = gen_random_uuid()
  where r.id = review.id and r.revision = p_expected_revision and r.applied_at is null and r.obsolete_at is null;
  if not found then raise exception 'This bank update changed. Reload it before saving.' using errcode = '40001'; end if;
end;
$$;

create function public.restore_plaid_activity_allocations(p_review_id uuid, p_expected_revision uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  review public.plaid_activity_reviews%rowtype;
  parent public.transactions%rowtype;
  valid boolean;
begin
  if auth.uid() is null or not public.financial_mfa_authorized() then
    raise exception 'Verify your account before restoring allocations.' using errcode = '42501';
  end if;
  select r.* into review from public.plaid_activity_reviews r where r.id = p_review_id and r.owner_user_id = auth.uid()
    and r.kind = 'split_currency' and r.applied_at is not null and r.restored_at is null;
  if not found then raise exception 'These allocations are unavailable.' using errcode = 'P0002'; end if;
  perform 1 from public.accounts a
    join public.profiles profile on profile.id = a.owner_user_id and profile.household_id = a.household_id
    join public.household_members member on member.user_id = profile.id and member.household_id = profile.household_id
  where a.id = review.account_id and a.household_id = review.household_id and a.owner_user_id = auth.uid()
    and a.merged_into_account_id is null and a.deleted_at is null for update of a;
  if not found then raise exception 'This account is unavailable.' using errcode = 'P0002'; end if;

  parent := public.lock_transaction_split_root(review.applied_transaction_id);
  perform 1 from public.transactions child
    where child.plaid_activity_review_id = review.id and child.account_id = parent.account_id order by child.id for update;
  select count(*) >= 2 and sum(child.amount_cents) = parent.amount_cents and bool_and(child.currency = parent.currency)
    into valid from public.transactions child
  where child.plaid_activity_review_id = review.id and child.account_id = parent.account_id
    and child.household_id = parent.household_id and child.deleted_at is not null;
  if not coalesce(valid, false) or parent.has_splits or parent.transfer_pair_id is not null
    or not public.transaction_rule_allowed_category(parent.category_id)
    or coalesce(parent.plaid_category->>'primary', '') in ('TRANSFER_IN', 'TRANSFER_OUT')
  then
    raise exception 'These allocations no longer match the current amount and currency.' using errcode = '40001';
  end if;
  update public.plaid_activity_reviews r set restored_at = clock_timestamp(), revision = gen_random_uuid()
    where r.id = review.id and r.revision = p_expected_revision and r.restored_at is null;
  if not found then raise exception 'These allocations changed. Reload them before restoring.' using errcode = '40001'; end if;
  update public.transactions child
    set plaid_activity_review_id = null, deleted_at = null, parent_id = parent.id,
      date = parent.date, authorized_date = parent.authorized_date, is_pending = parent.is_pending,
      date_overridden = parent.date_overridden
    where child.plaid_activity_review_id = review.id and child.account_id = parent.account_id
      and child.household_id = parent.household_id and child.deleted_at is not null;
end;
$$;

revoke all on function public.guard_plaid_activity_review_archive(), public.plaid_review_allocations(public.transactions),
  public.apply_reviewed_plaid_transaction_sync(uuid, uuid, text, text, timestamptz, jsonb, jsonb, text[]),
  public.apply_plaid_transaction_sync(uuid, uuid, text, text, timestamptz, jsonb, jsonb, text[])
  from public, anon, authenticated;

revoke all on function public.read_plaid_activity_reviews(),
  public.set_plaid_activity_review_approval(uuid, uuid, boolean), public.restore_plaid_activity_allocations(uuid, uuid)
  from public, anon;
grant execute on function public.read_plaid_activity_reviews(),
  public.set_plaid_activity_review_approval(uuid, uuid, boolean), public.restore_plaid_activity_allocations(uuid, uuid)
  to authenticated;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    revoke execute on function public.apply_plaid_transaction_delta_internal(uuid, uuid, text, text, timestamptz, jsonb, jsonb, text[]) from service_role;
    grant execute on function public.apply_reviewed_plaid_transaction_sync(uuid, uuid, text, text, timestamptz, jsonb, jsonb, text[]),
      public.apply_plaid_transaction_sync(uuid, uuid, text, text, timestamptz, jsonb, jsonb, text[]) to service_role;
  end if;
end;
$$;
