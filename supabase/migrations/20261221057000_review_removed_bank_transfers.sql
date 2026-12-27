-- A provider removal invalidates a matching transfer just like a correction.
-- The same reviewed delta path covers legacy and current sync callers.
alter table public.plaid_activity_reviews
  drop constraint plaid_activity_reviews_kind_check,
  add constraint plaid_activity_reviews_kind_check check (kind in ('split_currency', 'transfer_change', 'transfer_removal')),
  add column repost_revisions jsonb;

create index plaid_activity_reviews_transfer_repost_idx
  on public.plaid_activity_reviews(item_id, account_id, provider_id)
  where repost_revisions is not null;

create or replace function public.apply_reviewed_plaid_transaction_sync(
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
  review_source public.transactions%rowtype;
  effective public.transactions%rowtype;
  review_peer public.transactions%rowtype;
  prior public.plaid_activity_reviews%rowtype;
  writer record;
  incoming record;
  review_kind text;
  allocations jsonb;
  chosen uuid[] := '{}';
  affected_accounts uuid[];
  affected_legs uuid[];
  reposts uuid[];
  unlink_removals uuid[];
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
  -- approval for an update that never needs to reach the ledger. Removals are
  -- terminal when both operations describe the same provider record.
  select coalesce(jsonb_agg(entry.change order by entry.position), '[]') into p_changes
  from jsonb_array_elements(p_changes) with ordinality entry(change, position)
  where ((entry.change->>'plaid_transaction_id') = any(p_removed)) is not true
    and not (coalesce((entry.change->>'is_pending')::boolean, false) and exists (
      select 1 from jsonb_array_elements(p_changes) posted_change(change)
      where posted_change.change->>'pending_transaction_id' = entry.change->>'plaid_transaction_id'
        and posted_change.change->>'plaid_account_id' = entry.change->>'plaid_account_id'
        and not (posted_change.change->>'is_pending')::boolean
    ));

  -- Lock both accounts before either transfer row. Two Items can report a
  -- change to opposite sides of the same transfer during concurrent refreshes.
  with changed_ids as materialized (
    select * from jsonb_to_recordset(p_changes) change(plaid_account_id text, plaid_transaction_id text)
  ), changed_accounts as materialized (
    select a.id, a.plaid_account_id from public.accounts a
    where a.plaid_item_id = item.id and a.household_id = item.household_id
      and (exists (
        select 1 from changed_ids change where change.plaid_account_id = a.plaid_account_id
      ) or exists (
        select 1 from public.transactions t where t.account_id = a.id and t.household_id = a.household_id
          and t.deleted_at is null and t.plaid_transaction_id = any(p_removed)
      ))
  ), related_legs as materialized (
    select unnest(array[source.id, source.transfer_pair_id]) as id
    from changed_accounts a
    join public.transactions source on source.account_id = a.id and source.household_id = item.household_id
    where source.transfer_pair_id is not null and (source.plaid_transaction_id = any(p_removed) or exists (
      select 1 from changed_ids change
      where change.plaid_account_id = a.plaid_account_id and change.plaid_transaction_id = source.plaid_transaction_id
    ))
    union
    select unnest(array[review.source_id, (review.allocation_snapshot->>'peer')::uuid])
    from public.plaid_activity_reviews review
    join changed_accounts a on a.id = review.account_id
    where review.item_id = item.id and review.repost_revisions is not null and exists (
      select 1 from changed_ids change
      where change.plaid_account_id = a.plaid_account_id and change.plaid_transaction_id = review.provider_id
    )
  )
  select array(
    select id from changed_accounts union
    select leg.account_id from related_legs related
    join public.transactions leg on leg.id = related.id and leg.household_id = item.household_id
  ), array(select id from related_legs where id is not null)
  into affected_accounts, affected_legs;

  perform 1 from public.accounts a where a.id = any(affected_accounts) order by a.id for update;
  -- Lock the rows in the same order used by ledger edits and legacy pairing.
  perform 1 from public.transactions t where t.id = any(affected_legs) order by t.id for update;

  for incoming in
    select change.* from jsonb_to_recordset(p_changes) as change(
      plaid_account_id text, plaid_transaction_id text, pending_transaction_id text,
      amount_cents bigint, currency text, date date, is_pending boolean, operation text
    )
    union all
    select a.plaid_account_id, t.plaid_transaction_id, null, t.amount_cents, t.currency, t.date, false, 'removed'
    from public.transactions t
    join public.accounts a on a.id = t.account_id and a.household_id = t.household_id
    where a.plaid_item_id = item.id and a.household_id = item.household_id
      and a.deleted_at is null and a.merged_into_account_id is null
      and t.deleted_at is null and t.transfer_pair_id is not null and t.plaid_transaction_id = any(p_removed)
  loop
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

    if effective.transfer_pair_id is not null and not (effective.transfer_pair_id = any(affected_legs)) then
      raise exception 'The bank transfer changed during refresh. Retry the refresh.' using errcode = '40001';
    end if;

    effective_currency := case when effective.amount_overridden then upper(btrim(effective.currency)) else upper(btrim(incoming.currency)) end;
    effective_amount := case when effective.amount_overridden then effective.amount_cents else incoming.amount_cents end;
    effective_date := case when effective.date_overridden then effective.date else incoming.date end;

    review_source := effective;
    if posted.id is not null and pending.id is not null and posted.id <> pending.id
      and not posted.has_splits and posted.deleted_at is null and posted.transfer_pair_id is null
      and pending.has_splits then review_source := pending; end if;
    if not review_source.has_splits and review_source.plaid_removed_at is null and effective.transfer_pair_id is null then
      continue;
    end if;
    allocations := '[]'::jsonb;
    if review_source.has_splits or review_source.plaid_removed_at is not null then
      perform 1 from public.transactions child
        where child.parent_id = review_source.id and child.account_id = review_source.account_id and child.household_id = review_source.household_id
        order by child.id for update;
      allocations := public.plaid_review_allocations(review_source);
    end if;
    review_kind := null;
    if incoming.operation = 'removed' and effective.transfer_pair_id is not null then
      select t.* into review_peer from public.transactions t where t.id = effective.transfer_pair_id for update;
      review_kind := 'transfer_removal';
      allocations := jsonb_build_object('peer', review_peer.id, 'revision', review_peer.updated_at);
    elsif exists (select 1 from jsonb_array_elements(allocations) child where upper(btrim(child->>'currency')) <> effective_currency) then
      review_kind := 'split_currency';
    elsif effective.transfer_pair_id is not null and (
      effective.amount_cents <> effective_amount or upper(btrim(effective.currency)) <> effective_currency
      or effective.date <> effective_date or effective.is_pending is distinct from incoming.is_pending
    ) then
      -- The normal ledger trigger discards a link on these changes. Include
      -- the counterpart revision in the approval, but disclose none of it.
      select t.* into review_peer from public.transactions t where t.id = effective.transfer_pair_id;
      review_kind := 'transfer_change';
      allocations := jsonb_build_object('peer', review_peer.id, 'revision', review_peer.updated_at);
    end if;
    if review_kind is null then continue; end if;

    select r.* into prior from public.plaid_activity_reviews r
      where r.item_id = item.id and r.source_id = review_source.id and r.kind = review_kind
        and r.applied_at is null and r.obsolete_at is null for update;
    if prior.id is null then
      insert into public.plaid_activity_reviews(item_id, household_id, account_id, source_id, owner_user_id, kind,
        cursor_at_review, provider_id, old_amount, old_currency, old_date, bank_amount, bank_currency, bank_date,
        source_revision, allocation_snapshot)
      values (item.id, item.household_id, account.id, review_source.id, item.owner_user_id, review_kind,
        p_start_cursor, incoming.plaid_transaction_id, review_source.amount_cents, review_source.currency, review_source.date,
        incoming.amount_cents, upper(btrim(incoming.currency)), incoming.date, review_source.updated_at, allocations)
      returning * into prior;
    elsif (prior.cursor_at_review, prior.provider_id, prior.bank_amount, prior.bank_currency, prior.bank_date,
           prior.source_revision, prior.allocation_snapshot) is distinct from
          (p_start_cursor, incoming.plaid_transaction_id, incoming.amount_cents, upper(btrim(incoming.currency)), incoming.date,
           review_source.updated_at, allocations) then
      update public.plaid_activity_reviews r set
        cursor_at_review = p_start_cursor, provider_id = incoming.plaid_transaction_id, old_amount = review_source.amount_cents,
        old_currency = review_source.currency, old_date = review_source.date, bank_amount = incoming.amount_cents,
        bank_currency = upper(btrim(incoming.currency)), bank_date = incoming.date, source_revision = review_source.updated_at,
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

  -- A later posting must be the same bank record and both sides must still
  -- reflect the reviewed removal. Keep ambiguous replacements in Activity.
  select coalesce(array_agg(distinct review.id), '{}') into reposts
  from jsonb_to_recordset(p_changes) repost(
    plaid_account_id text, plaid_transaction_id text, pending_transaction_id text,
    amount_cents bigint, currency text, date date, is_pending boolean
  )
  join public.plaid_activity_reviews review on review.item_id = item.id
    and review.provider_id = repost.plaid_transaction_id and review.repost_revisions is not null
  join public.accounts a on a.id = review.account_id and a.plaid_item_id = item.id
    and a.plaid_account_id = repost.plaid_account_id and a.household_id = item.household_id
  join public.transactions source on source.id = review.source_id
    and source.account_id = a.id and source.household_id = a.household_id
  join public.transactions peer on peer.id = (review.allocation_snapshot->>'peer')::uuid
    and peer.household_id = source.household_id and peer.account_id <> a.id
  join public.accounts peer_account on peer_account.id = peer.account_id and peer_account.household_id = a.household_id
  join public.profiles profile on profile.id = item.owner_user_id and profile.household_id = item.household_id
  join public.household_members member on member.user_id = profile.id and member.household_id = profile.household_id
  where a.owner_user_id = item.owner_user_id and peer_account.owner_user_id = item.owner_user_id
    and a.deleted_at is null and peer_account.deleted_at is null and not a.is_hidden and not peer_account.is_hidden
    and a.merged_into_account_id is null and peer_account.merged_into_account_id is null
    and source.updated_at = (review.repost_revisions->>'source')::timestamptz
    and peer.updated_at = (review.repost_revisions->>'peer')::timestamptz
    and source.plaid_removed_at is not null and source.deleted_at = source.plaid_removed_at
    and peer.deleted_at is null and not peer.is_pending and not peer.is_hidden and not peer.has_splits
    and source.transfer_pair_id is null and peer.transfer_pair_id is null and peer.parent_id is null
    and repost.pending_transaction_id is null and not repost.is_pending
    and repost.amount_cents = review.old_amount and upper(btrim(repost.currency)) = review.old_currency
    and repost.date = review.old_date
    and (peer.plaid_transaction_id = any(p_removed)) is not true
    and not exists (
      select 1 from jsonb_to_recordset(p_changes) change(plaid_account_id text, plaid_transaction_id text, pending_transaction_id text)
      where peer_account.plaid_item_id = item.id and change.plaid_account_id = peer_account.plaid_account_id
        and peer.plaid_transaction_id in (change.plaid_transaction_id, change.pending_transaction_id)
    );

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
  select coalesce(array_agg(leg), '{}') into unlink_removals
  from public.plaid_activity_reviews r
  cross join lateral unnest(array[r.source_id, (r.allocation_snapshot->>'peer')::uuid]) leg
  where r.id = any(chosen) and r.kind = 'transfer_removal';
  update public.transactions t set transfer_pair_id = null where t.id = any(unlink_removals) and t.transfer_pair_id is not null;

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

  update public.plaid_activity_reviews r set repost_revisions = jsonb_build_object('source', source.updated_at)
  from public.transactions source
  where r.id = any(chosen) and r.kind = 'transfer_removal' and source.id = r.source_id
    and source.plaid_removed_at is not null and source.deleted_at = source.plaid_removed_at;

  -- Flag the surviving leg for review. A live peer that received any other
  -- bank change in this delta needs a person to match it again later.
  with survivors as materialized (
    select peer.id, peer.needs_review
    from public.plaid_activity_reviews r
    join public.transactions peer on peer.id = (r.allocation_snapshot->>'peer')::uuid and peer.household_id = r.household_id
    where r.id = any(chosen) and r.kind = 'transfer_removal' and peer.deleted_at is null and peer.transfer_pair_id is null
  ), flagged as (
    update public.transactions peer set needs_review = true from survivors
    where peer.id = survivors.id
    returning peer.id, peer.updated_at, survivors.needs_review as was_needs_review
  )
  update public.plaid_activity_reviews r set repost_revisions = jsonb_build_object(
    'source', source.updated_at, 'peer', flagged.updated_at, 'peer_needs_review', flagged.was_needs_review)
  from flagged
  join public.transactions peer on peer.id = flagged.id
  join public.accounts peer_account on peer_account.id = peer.account_id and peer_account.household_id = peer.household_id,
    public.transactions source
  where r.id = any(chosen) and r.kind = 'transfer_removal'
    and flagged.id = (r.allocation_snapshot->>'peer')::uuid and source.id = r.source_id
    and source.plaid_removed_at is not null and source.deleted_at = source.plaid_removed_at
    and peer_account.owner_user_id = item.owner_user_id
    and not exists (
      select 1 from jsonb_to_recordset(p_changes) change(plaid_account_id text, plaid_transaction_id text, pending_transaction_id text)
      where peer_account.plaid_item_id = item.id and change.plaid_account_id = peer_account.plaid_account_id
        and peer.plaid_transaction_id in (change.plaid_transaction_id, change.pending_transaction_id)
    );

  -- The writer may have received a replacement rather than an unchanged
  -- repost. Verify the actual result before restoring the two links.
  for incoming in
    select r.id, source.id as source_id, peer.id as peer_id, (r.repost_revisions->>'peer_needs_review')::boolean as needs_review
    from public.plaid_activity_reviews r
    join public.transactions source on source.id = r.source_id and source.account_id = r.account_id
      and source.household_id = r.household_id and source.plaid_transaction_id = r.provider_id
    join public.transactions peer on peer.id = (r.allocation_snapshot->>'peer')::uuid and peer.household_id = r.household_id
    where r.id = any(reposts)
      and source.deleted_at is null and source.transfer_pair_id is null and source.parent_id is null
      and not source.is_pending and not source.is_hidden and not source.has_splits
      and source.amount_cents = r.old_amount and source.currency = r.old_currency and source.date = r.old_date
      and peer.deleted_at is null and peer.transfer_pair_id is null and peer.parent_id is null
      and not peer.is_pending and not peer.is_hidden and not peer.has_splits
      and peer.updated_at = (r.repost_revisions->>'peer')::timestamptz
      and source.amount_cents <> 0 and source.amount_cents = -peer.amount_cents and source.currency = peer.currency
      and abs(source.date - peer.date) <= 7
  loop
    update public.transactions set transfer_pair_id = case when id = incoming.source_id then incoming.peer_id else incoming.source_id end,
      needs_review = case when id = incoming.peer_id then incoming.needs_review else needs_review end
    where id in (incoming.source_id, incoming.peer_id);
    update public.plaid_activity_reviews set restored_at = clock_timestamp(), revision = gen_random_uuid()
    where id = incoming.id;
  end loop;

  update public.transactions source set needs_review = true
  from public.plaid_activity_reviews r
  where r.item_id = item.id and r.repost_revisions is not null and r.restored_at is null
    and source.id = r.source_id and source.account_id = r.account_id and source.household_id = r.household_id
    and source.deleted_at is null and source.transfer_pair_id is null and not source.needs_review;
  update public.plaid_activity_reviews r set repost_revisions = null
  from public.transactions source
  where r.item_id = item.id and r.repost_revisions is not null
    and source.id = r.source_id and source.account_id = r.account_id and source.household_id = r.household_id
    and (source.deleted_at is null or source.plaid_removed_at is null);

  return query select writer.applied, writer.added, writer.modified, writer.removed, writer.accounts_imported, false;
end;
$$;

do $release$
begin
  update mintea_deploy.backend set contract = '20261221057000', revision = null
    where singleton and contract = '20261221056000';
  if not found then
    raise exception 'Could not verify the previous Mintea backend contract';
  end if;
end
$release$;

notify pgrst, 'reload schema';
