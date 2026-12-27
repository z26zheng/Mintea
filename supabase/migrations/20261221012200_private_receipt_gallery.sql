-- Legacy clients still query one row with maybeSingle(). Only the primary
-- slot is visible there. The gallery reads separately through an owner check.
alter table public.transaction_receipts
  add column legacy_primary boolean not null default true,
  add column upload_request_id uuid,
  add column description text check (description is null or (
    length(description) between 1 and 80 and description = btrim(description)
    and description !~ '[[:cntrl:]]'
  )),
  drop constraint transaction_receipts_transaction_id_owner_user_id_key;

create unique index transaction_receipts_legacy_slot
  on public.transaction_receipts(transaction_id, owner_user_id) where legacy_primary;
create unique index transaction_receipts_upload_request
  on public.transaction_receipts(owner_user_id, upload_request_id) where upload_request_id is not null;
create index transaction_receipts_gallery_idx on public.transaction_receipts(transaction_id, owner_user_id, id);

create policy transaction_receipts_legacy_slot on public.transaction_receipts
as restrictive for select to authenticated using (legacy_primary);

alter policy transaction_receipts_owner_read on public.transaction_receipts using (
  owner_user_id = (select auth.uid())
  and household_id in (select public.current_household_ids())
  and exists (
    select 1 from public.transactions entry
    join public.accounts account on account.id = entry.account_id
    join public.profiles profile on profile.id = account.owner_user_id and profile.household_id = account.household_id
    where entry.id = transaction_receipts.transaction_id and profile.id = (select auth.uid())
      and entry.household_id = transaction_receipts.household_id and account.household_id = entry.household_id
      and entry.deleted_at is null and account.deleted_at is null and account.merged_into_account_id is null
  )
);

create or replace function public.visible_receipt_transaction(p_user_id uuid, p_household_id uuid, p_transaction_id uuid)
returns boolean language sql stable set search_path = '' as $$
  select exists (
    select 1 from public.transactions entry
    join public.accounts account on account.id = entry.account_id and account.household_id = entry.household_id
    join public.household_members member on member.household_id = account.household_id and member.user_id = p_user_id
    join public.profiles profile on profile.id = member.user_id and profile.household_id = member.household_id
    where entry.id = p_transaction_id and entry.household_id = p_household_id and account.owner_user_id = p_user_id
      and entry.deleted_at is null and account.deleted_at is null and account.merged_into_account_id is null
      and not exists (
        select 1 from public.account_deletion_requests request
        where request.user_id = p_user_id or (
          request.household_id = p_household_id and request.outcome = 'household-deleted'
          and request.database_completed_at is null
        )
      )
  );
$$;

create function public.list_transaction_receipts(p_transaction_id uuid)
returns table (
  id uuid, transaction_id uuid, household_id uuid, owner_user_id uuid,
  content_type text, size_bytes integer, state text, created_at timestamptz, description text
)
language sql stable security definer set search_path = '' as $$
  select receipt.id, receipt.transaction_id, receipt.household_id, receipt.owner_user_id,
    receipt.content_type, receipt.size_bytes, receipt.state, receipt.created_at, receipt.description
  from public.transaction_receipts receipt
  where receipt.transaction_id = p_transaction_id and receipt.owner_user_id = (select auth.uid())
    and (select public.financial_mfa_authorized())
    and public.visible_receipt_transaction(receipt.owner_user_id, receipt.household_id, receipt.transaction_id);
$$;

create function public.set_transaction_receipt_description(
  p_receipt_id uuid, p_description text, p_expected_description text
)
returns void language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  clean text := nullif(btrim(p_description), '');
  locked_account_id uuid;
begin
  if actor is null or not public.financial_mfa_authorized() then
    raise exception 'Verify your account to edit a receipt.' using errcode = '42501';
  end if;
  if length(clean) > 80 or clean ~ '[[:cntrl:]]' then
    raise exception 'Use a receipt description of up to 80 characters on one line.' using errcode = '22023';
  end if;
  select account.id into locked_account_id from public.transaction_receipts receipt
  join public.transactions entry on entry.id = receipt.transaction_id
  join public.accounts account on account.id = entry.account_id
  where receipt.id = p_receipt_id and receipt.owner_user_id = actor
    and public.visible_receipt_transaction(actor, receipt.household_id, receipt.transaction_id)
  for share of account;
  perform 1 from public.transactions entry
  join public.transaction_receipts receipt on receipt.transaction_id = entry.id
  where receipt.id = p_receipt_id and entry.account_id = locked_account_id
  for share of entry;
  if not found then raise exception 'This receipt is unavailable.' using errcode = 'P0002'; end if;

  update public.transaction_receipts receipt set description = clean
  where receipt.id = p_receipt_id and receipt.owner_user_id = actor and receipt.state = 'available'
    and receipt.description is not distinct from p_expected_description
    and public.visible_receipt_transaction(actor, receipt.household_id, receipt.transaction_id);
  if not found then raise exception 'This receipt changed. Refresh before editing it.' using errcode = '40001'; end if;
end;
$$;

-- A single request owns the object write. A retry can recover an object that
-- Storage committed even if the original Edge response was lost.
create function public.reserve_transaction_receipt_upload(
  p_user_id uuid, p_household_id uuid, p_transaction_id uuid, p_content_type text,
  p_size_bytes integer, p_upload_request_id uuid
)
returns table (receipt_id uuid, phase text) language plpgsql security definer set search_path = '' as $$
declare
  prior public.transaction_receipts%rowtype;
  locked_account_id uuid;
  reserved_id uuid;
begin
  if p_upload_request_id is null then
    raise exception 'Choose a receipt file before uploading.' using errcode = '22023';
  end if;
  if to_regclass('storage.objects') is null or to_regclass('storage.buckets') is null then
    raise exception 'Private receipt storage is unavailable.' using errcode = '55000';
  end if;
  if not exists (select 1 from storage.buckets bucket where bucket.id = 'transaction-receipts' and not bucket.public) then
    raise exception 'Private receipt storage is unavailable.' using errcode = '55000';
  end if;

  perform 1 from public.households h where h.id = p_household_id for key share;
  select account.id into locked_account_id from public.transactions entry
  join public.accounts account on account.id = entry.account_id and account.household_id = entry.household_id
  where entry.id = p_transaction_id and entry.household_id = p_household_id
  for share of account;
  perform 1 from public.transactions entry
  where entry.id = p_transaction_id and entry.account_id = locked_account_id
    and entry.parent_id is null and not entry.is_pending
    and public.visible_receipt_transaction(p_user_id, p_household_id, p_transaction_id)
  for no key update of entry;
  if not found then raise exception 'Transaction not found.' using errcode = 'P0002'; end if;

  select receipt.* into prior from public.transaction_receipts receipt
  where receipt.owner_user_id = p_user_id and receipt.upload_request_id = p_upload_request_id for update;
  if found then
    if (prior.transaction_id, prior.household_id, prior.content_type, prior.size_bytes)
      is distinct from (p_transaction_id, p_household_id, p_content_type, p_size_bytes) then
      raise exception 'This upload request is already in use.' using errcode = '40001';
    end if;
    if prior.state = 'uploading' and exists (
      select 1 from storage.objects object where object.bucket_id = 'transaction-receipts' and object.name = prior.id::text
    ) then
      perform public.activate_transaction_receipt(p_user_id, prior.id);
      prior.state := 'available';
    end if;
    return query select prior.id, prior.state;
    return;
  end if;

  insert into public.transaction_receipts(
    transaction_id, household_id, owner_user_id, content_type, size_bytes, upload_request_id, legacy_primary
  ) values (p_transaction_id, p_household_id, p_user_id, p_content_type, p_size_bytes, p_upload_request_id,
    not exists (select 1 from public.transaction_receipts receipt
      where receipt.transaction_id = p_transaction_id and receipt.owner_user_id = p_user_id and receipt.legacy_primary)
  ) returning id into reserved_id;
  return query select reserved_id, 'reserved'::text;
end;
$$;

-- The Storage API deletes bytes first. Deletion resumes in bounded batches
-- and proves those exact owner-scoped objects are gone before freeing rows.
create function public.prepare_gallery_account_cleanup(p_user_id uuid)
returns setof uuid language sql security definer set search_path = '' as $$
  with batch as (
    select receipt.id
    from public.transaction_receipts receipt
    join public.account_deletion_requests request on request.user_id = receipt.owner_user_id
    where request.user_id = p_user_id and request.database_completed_at is null
    order by receipt.id limit 50 for update of receipt
  )
  update public.transaction_receipts receipt set state = 'deleting'
  from batch where receipt.id = batch.id returning receipt.id;
$$;

create function public.finish_gallery_account_cleanup(p_user_id uuid, p_receipt_ids uuid[])
returns void language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(cardinality(p_receipt_ids), 0) not between 1 and 50 then
    raise exception 'Choose a valid receipt cleanup batch.' using errcode = '22023';
  end if;
  if not exists (select 1 from public.account_deletion_requests r where r.user_id = p_user_id and r.database_completed_at is null) then
    raise exception 'Receipt account cleanup is no longer active.' using errcode = '55000';
  end if;
  if exists (
    select 1 from public.transaction_receipts receipt
    join storage.objects object on object.bucket_id = 'transaction-receipts' and object.name = receipt.id::text
    where receipt.owner_user_id = p_user_id and receipt.id = any(p_receipt_ids)
  ) then
    raise exception 'A private receipt object still exists. Retry removal.' using errcode = '55000';
  end if;
  delete from public.transaction_receipts where id = any(p_receipt_ids) and owner_user_id = p_user_id and state = 'deleting';
end;
$$;

revoke all on function public.list_transaction_receipts(uuid), public.set_transaction_receipt_description(uuid, text, text)
  from public, anon;
grant execute on function public.list_transaction_receipts(uuid), public.set_transaction_receipt_description(uuid, text, text)
  to authenticated;
revoke all on function public.reserve_transaction_receipt_upload(uuid, uuid, uuid, text, integer, uuid),
  public.prepare_gallery_account_cleanup(uuid), public.finish_gallery_account_cleanup(uuid, uuid[]) from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.reserve_transaction_receipt_upload(uuid, uuid, uuid, text, integer, uuid),
      public.prepare_gallery_account_cleanup(uuid), public.finish_gallery_account_cleanup(uuid, uuid[]) to service_role;
  end if;
end;
$$;

create or replace function public.merge_duplicate_accounts(
  p_source_account_id uuid, p_destination_account_id uuid,
  p_review jsonb default null, p_disconnect_item_id uuid default null
)
returns table (
  source_transaction_count bigint, overlapping_transaction_count bigint, transaction_count_to_move bigint,
  source_balance_count bigint, balance_dates_to_copy bigint, source_item_will_be_empty boolean
)
language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  source public.accounts%rowtype;
  destination public.accounts%rowtype;
  current_source uuid;
  current_destination uuid;
  impact record;
  result record;
  pair record;
  chosen_category_ids uuid[] := '{}';
  inherited_category_ids uuid[] := '{}';
  chosen_merchant_ids uuid[] := '{}';
  inherited_merchant_ids uuid[] := '{}';
  chosen_review_ids uuid[] := '{}';
  forced_review_ids uuid[] := '{}';
begin
  if not public.financial_mfa_authorized() then
    raise exception 'Verify your authenticator to access Mintea.' using errcode = '42501';
  end if;
  select a.plaid_item_id into current_source from public.accounts a
    where a.id = p_source_account_id and a.owner_user_id = caller and a.deleted_at is null
      and a.household_id in (select public.current_household_ids());
  select a.plaid_item_id into current_destination from public.accounts a
    where a.id = p_destination_account_id and a.owner_user_id = caller and a.deleted_at is null
      and a.household_id in (select public.current_household_ids());
  if current_source is null or current_destination is null then
    raise exception 'Both linked accounts must belong to you.' using errcode = '42501';
  end if;
  -- Match disconnect, sync and receipt writer lock order.
  perform pg_advisory_xact_lock(hashtextextended(current_source::text, 11769));
  perform 1 from public.plaid_items i where i.id in (current_source,current_destination)
    and i.owner_user_id = caller order by i.id for update;
  perform 1 from public.accounts a where a.id in (p_source_account_id,p_destination_account_id)
    and a.owner_user_id = caller order by a.id for update;
  select * into source from public.accounts where id = p_source_account_id;
  select * into destination from public.accounts where id = p_destination_account_id;
  if source.plaid_item_id is distinct from current_source or destination.plaid_item_id is distinct from current_destination then
    raise exception 'A bank connection changed. Preview the merge again.' using errcode = '40001';
  end if;
  perform 1 from public.transactions t where t.account_id in (source.id,destination.id)
    and t.deleted_at is null order by t.id for update;
  perform 1 from public.transaction_receipts r join public.transactions t on t.id = r.transaction_id
    where t.account_id in (source.id,destination.id) and t.deleted_at is null
    order by r.id for update of r;
  select * into impact from public.account_merge_preview(source.id, destination.id);
  if p_review is not null and p_review is distinct from to_jsonb(impact) then
    raise exception 'The accounts changed. Preview the merge again.' using errcode = '40001';
  end if;
  if impact.source_item_will_be_empty then
    if p_review is null or p_disconnect_item_id is distinct from current_source then
      raise exception 'Confirm disconnection of the last account in the merge preview.' using errcode = 'MPL01';
    end if;
    if not exists (select 1 from public.plaid_item_secrets s where s.item_id = current_source and nullif(s.access_token, '') is not null) then
      raise exception 'Reconnect the source bank before merging its last account.' using errcode = '55000';
    end if;
  elsif p_disconnect_item_id is not null then
    raise exception 'The source bank now has another account. Preview the merge again.' using errcode = '40001';
  end if;

  -- Never mutate an invisible transfer or a row from another household.
  if exists (select 1 from public.transactions t
    left join public.transactions counterpart on counterpart.id = t.transfer_pair_id
    where t.account_id in (source.id,destination.id) and (
      t.household_id <> source.household_id or (t.transfer_pair_id is not null and (
        counterpart.household_id is distinct from source.household_id or
        counterpart.account_id not in (select public.current_visible_account_ids())
      ))
    )) or exists (select 1 from public.transactions counterpart join public.transactions t on t.id = counterpart.transfer_pair_id
      where t.account_id = source.id and (counterpart.household_id <> source.household_id
        or counterpart.account_id not in (select public.current_visible_account_ids()))) then
    raise exception 'Review the transfer links before merging these accounts.' using errcode = '42501';
  end if;

  -- Use the same one-to-one ordering as the original mover. A receipt ID
  -- names its Storage object, so moving metadata never copies private bytes.
  for pair in
    with ranked as (
      select t.*, regexp_replace(lower(coalesce(t.original_description, t.description)), '[^a-z0-9]+', '', 'g') as normalized,
        row_number() over (partition by t.account_id, t.date, t.amount_cents, t.currency, t.is_pending,
          regexp_replace(lower(coalesce(t.original_description, t.description)), '[^a-z0-9]+', '', 'g')
          order by t.created_at, t.id) as ordinal
      from public.transactions t where t.account_id in (source.id, destination.id)
        and t.parent_id is null and t.deleted_at is null
    )
    select a.id as losing, b.id as kept, a.has_splits, b.category_overridden, b.category_id,
      b.review_overridden, b.needs_review, a.category_overridden as source_category_override,
      a.review_overridden as source_review_override, a.needs_review as source_review,
      b.merchant_overridden, b.merchant_id, a.merchant_overridden as source_merchant_override,
      a.normalized, coalesce(a.original_description,a.description) as source_text,
      coalesce(b.original_description,b.description) as destination_text
    from ranked a join ranked b using (date,amount_cents,currency,is_pending,normalized,ordinal)
    where a.account_id = source.id and b.account_id = destination.id
  loop
    if pair.has_splits then
      raise exception 'Keep the account with the split payment or reconcile its split before merging.' using errcode = '22023';
    end if;
    if pair.normalized = '' and pair.source_text is distinct from pair.destination_text then
      raise exception 'Some transactions could not be matched safely. Review their descriptions.' using errcode = '22023';
    end if;
    if exists (select 1 from public.transaction_receipts where transaction_id = pair.losing) then
      if exists (select 1 from public.transaction_receipts r where r.transaction_id in (pair.losing,pair.kept)
        and (r.state <> 'available' or r.owner_user_id <> caller or r.household_id <> source.household_id)) then
        raise exception 'Review receipts on overlapping transactions first. Both receipts are still safe.' using errcode = '22023';
      end if;
      -- Retain the kept transaction's legacy slot when both had one.
      -- Additional receipts keep their IDs and remain available in the gallery.
      update public.transaction_receipts moved set transaction_id = pair.kept,
        legacy_primary = moved.legacy_primary and not exists (
          select 1 from public.transaction_receipts kept where kept.transaction_id = pair.kept
            and kept.owner_user_id = moved.owner_user_id and kept.legacy_primary
        )
      where moved.transaction_id = pair.losing;
    end if;
    -- The destination wins explicit choices, including a deliberately empty category.
    if pair.category_overridden and pair.category_id is null then
      chosen_category_ids := array_append(chosen_category_ids, pair.kept);
    elsif pair.category_id is null and pair.source_category_override then
      inherited_category_ids := array_append(inherited_category_ids, pair.kept);
    end if;
    if pair.merchant_overridden and pair.merchant_id is null then
      chosen_merchant_ids := array_append(chosen_merchant_ids, pair.kept);
    elsif pair.merchant_id is null and pair.source_merchant_override then
      inherited_merchant_ids := array_append(inherited_merchant_ids, pair.kept);
    end if;
    if pair.review_overridden or pair.source_review_override then
      chosen_review_ids := array_append(chosen_review_ids, pair.kept);
      if (case when pair.review_overridden then pair.needs_review else pair.source_review end) then
        forced_review_ids := array_append(forced_review_ids, pair.kept);
      end if;
    end if;
  end loop;

  select * into result from public.move_verified_duplicate_data(source.id, destination.id);
  update public.transactions set category_id = null where id = any(chosen_category_ids);
  update public.transactions set category_overridden = true where id = any(inherited_category_ids);
  update public.transactions set merchant_id = null where id = any(chosen_merchant_ids);
  update public.transactions set merchant_overridden = true where id = any(inherited_merchant_ids);
  update public.transactions set review_overridden = true, needs_review = (id = any(forced_review_ids))
    where id = any(chosen_review_ids);
  if impact.source_item_will_be_empty then
    insert into public.plaid_disconnect_receipts(item_id,household_id,owner_user_id,mode,merged_account_id)
      values (current_source,source.household_id,caller,'remove',source.id);
    update public.plaid_items set disconnect_requested_at = clock_timestamp() where id = current_source;
  end if;
  return query select result.source_transaction_count, result.overlapping_transaction_count,
    result.transaction_count_to_move, result.source_balance_count, result.balance_dates_to_copy,
    result.source_item_will_be_empty;
end;
$$;
