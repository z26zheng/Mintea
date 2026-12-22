-- The receipt row outlives failed Storage operations, and restricts a hard
-- delete until its object is removed. Soft-deleted transactions can be restored
-- with their receipt; privacy still follows live transaction and account access.
create table public.transaction_receipts (
  id uuid primary key default gen_random_uuid(),
  transaction_id uuid not null references public.transactions(id) on delete restrict,
  household_id uuid not null references public.households(id) on delete restrict,
  owner_user_id uuid not null references auth.users(id) on delete restrict,
  content_type text not null check (content_type in ('image/jpeg', 'image/png', 'application/pdf')),
  size_bytes integer not null check (size_bytes between 1 and 5242880),
  state text not null default 'uploading' check (state in ('uploading', 'available', 'deleting')),
  created_at timestamptz not null default now(),
  unique (transaction_id, owner_user_id)
);

create index transaction_receipts_owner_idx on public.transaction_receipts(owner_user_id);
create index transaction_receipts_household_idx on public.transaction_receipts(household_id);

alter table public.transaction_receipts enable row level security;
revoke all on public.transaction_receipts from public, anon, authenticated;
grant select on public.transaction_receipts to authenticated;

create policy financial_mfa_gate on public.transaction_receipts
  as restrictive for all to authenticated
  using ((select public.financial_mfa_authorized()))
  with check ((select public.financial_mfa_authorized()));

create policy transaction_receipts_owner_read on public.transaction_receipts
  for select to authenticated
  using (
    owner_user_id = (select auth.uid())
    and household_id in (select public.current_household_ids())
    and exists (
      select 1 from public.transactions transaction
      join public.accounts account on account.id = transaction.account_id
      where transaction.id = transaction_receipts.transaction_id
        and transaction.household_id = transaction_receipts.household_id
        and account.household_id = transaction_receipts.household_id
        and transaction.deleted_at is null and account.deleted_at is null
        and account.owner_user_id = (select auth.uid())
    )
  );

-- Supabase Storage finalizes an upload by writing its object metadata in a
-- database transaction. Lock the receipt there as well: cleanup either sees
-- the committed object or prevents the pending upload from committing at all.
create function public.guard_receipt_storage_write()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.bucket_id <> 'transaction-receipts' then return new; end if;
  if current_setting('role', true) in ('anon', 'authenticated') then
    raise exception 'Private receipt storage requires the receipt endpoint.' using errcode = '42501';
  end if;

  perform 1 from public.transaction_receipts receipt
  where receipt.id = new.name::uuid and receipt.state = 'uploading'
  for update;
  if not found then
    raise exception 'Receipt upload has no active reservation.' using errcode = '55000';
  end if;
  return new;
end;
$$;

revoke all on function public.guard_receipt_storage_write() from public, anon, authenticated;

do $$
begin
  -- PGlite migration fixtures can omit Storage. A deployment without a
  -- Storage schema cannot reserve or expose receipts.
  if to_regclass('storage.buckets') is null or to_regclass('storage.objects') is null then return; end if;
  if exists (
    select 1 from pg_class relation where relation.oid in ('storage.buckets'::regclass, 'storage.objects'::regclass)
      and not relation.relrowsecurity
  ) then
    raise exception 'Private receipt storage requires RLS on Storage objects and buckets.';
  end if;

  insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('transaction-receipts', 'transaction-receipts', false, 5242880, array['image/jpeg','image/png','application/pdf']);

  -- Deny SDK direct download and signed URLs, even if a broader Storage policy
  -- is introduced for another bucket. The MFA-checked Edge uses the service role.
  create policy receipt_bucket_service_only on storage.buckets
    as restrictive for all to anon, authenticated
    using (id <> 'transaction-receipts') with check (id <> 'transaction-receipts');
  create policy receipt_objects_service_only on storage.objects
    as restrictive for all to anon, authenticated
    using (bucket_id <> 'transaction-receipts') with check (bucket_id <> 'transaction-receipts');

  create trigger check_active_receipt_upload
    before insert or update of name, bucket_id on storage.objects
    for each row execute function public.guard_receipt_storage_write();
end;
$$;

create function public.visible_receipt_transaction(p_user_id uuid, p_household_id uuid, p_transaction_id uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select 1 from public.transactions transaction
    join public.accounts account on account.id = transaction.account_id
    join public.household_members member on member.household_id = account.household_id
      and member.user_id = p_user_id
    where transaction.id = p_transaction_id and transaction.household_id = p_household_id
      and account.household_id = p_household_id and account.owner_user_id = p_user_id
      and transaction.deleted_at is null and account.deleted_at is null
  );
$$;

create function public.reserve_transaction_receipt(
  p_user_id uuid, p_household_id uuid, p_transaction_id uuid, p_content_type text, p_size_bytes integer
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  receipt_id uuid;
begin
  if to_regclass('storage.objects') is null or to_regclass('storage.buckets') is null then
    raise exception 'Private receipt storage is unavailable.' using errcode = '55000';
  end if;
  if not exists (
    select 1 from storage.buckets bucket where bucket.id = 'transaction-receipts' and not bucket.public
  ) then
    raise exception 'Private receipt storage is unavailable.' using errcode = '55000';
  end if;

  perform 1 from public.households household
  where household.id = p_household_id for key share;

  if exists (
    select 1 from public.account_deletion_requests request
    where request.user_id = p_user_id or (
      request.household_id = p_household_id and request.outcome = 'household-deleted'
      and request.database_completed_at is null
    )
  ) then
    raise exception 'Receipts cannot be added while account deletion is in progress.' using errcode = '55000';
  end if;

  perform 1 from public.transactions transaction
  join public.accounts account on account.id = transaction.account_id
  where transaction.id = p_transaction_id and transaction.household_id = p_household_id
    and account.household_id = p_household_id and account.owner_user_id = p_user_id
    and transaction.deleted_at is null and account.deleted_at is null
    and transaction.parent_id is null and not transaction.is_pending
    and public.visible_receipt_transaction(p_user_id, p_household_id, p_transaction_id)
  for share of account, transaction;
  if not found then raise exception 'Transaction not found.' using errcode = 'P0002'; end if;

  insert into public.transaction_receipts (transaction_id, household_id, owner_user_id, content_type, size_bytes)
    values (p_transaction_id, p_household_id, p_user_id, p_content_type, p_size_bytes)
    returning id into receipt_id;
  return receipt_id;
end;
$$;

create function public.activate_transaction_receipt(p_user_id uuid, p_receipt_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.transaction_receipts receipt
  set state = 'available'
  where receipt.id = p_receipt_id and receipt.owner_user_id = p_user_id and receipt.state = 'uploading'
    and public.visible_receipt_transaction(p_user_id, receipt.household_id, receipt.transaction_id)
    and exists (
      select 1 from storage.objects object
      where object.bucket_id = 'transaction-receipts' and object.name = receipt.id::text
    );
  if not found then raise exception 'Receipt upload could not be confirmed.' using errcode = '55000'; end if;
end;
$$;

create function public.read_transaction_receipt(p_user_id uuid, p_household_id uuid, p_receipt_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.transaction_receipts receipt
    where receipt.id = p_receipt_id and receipt.household_id = p_household_id
      and receipt.owner_user_id = p_user_id and receipt.state = 'available'
      and public.visible_receipt_transaction(p_user_id, p_household_id, receipt.transaction_id)
      and not exists (select 1 from public.account_deletion_requests request where request.user_id = p_user_id)
  );
$$;

create function public.mark_transaction_receipt_for_removal(p_user_id uuid, p_receipt_id uuid, p_after_upload_failure boolean default false)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.transaction_receipts receipt set state = 'deleting'
  where receipt.id = p_receipt_id and receipt.owner_user_id = p_user_id
    and case when p_after_upload_failure then receipt.state in ('uploading', 'deleting')
             else public.visible_receipt_transaction(p_user_id, receipt.household_id, receipt.transaction_id)
        end;
  return found;
end;
$$;

create function public.finish_transaction_receipt_removal(p_receipt_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (
    select 1 from storage.objects object
    where object.bucket_id = 'transaction-receipts' and object.name = p_receipt_id::text
  ) then
    raise exception 'Receipt object still exists. Retry removal.' using errcode = '55000';
  end if;
  delete from public.transaction_receipts where id = p_receipt_id and state = 'deleting';
end;
$$;

create function public.guard_receipts_during_household_deletion()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.outcome = 'household-deleted' and exists (
    select 1 from public.transaction_receipts receipt
    where receipt.household_id = new.household_id and receipt.owner_user_id <> new.user_id
  ) then
    raise exception 'Another owner has a private receipt in this household.' using errcode = '55000';
  end if;
  return new;
end;
$$;

revoke all on function public.guard_receipts_during_household_deletion() from public, anon, authenticated;
create trigger protect_other_members_receipts_on_account_deletion
before insert on public.account_deletion_requests
for each row execute function public.guard_receipts_during_household_deletion();

create function public.prepare_receipt_account_cleanup(p_user_id uuid)
returns setof uuid
language sql
security definer
set search_path = ''
as $$
  update public.transaction_receipts receipt
  set state = 'deleting'
  from public.account_deletion_requests request
  where request.user_id = p_user_id and request.database_completed_at is null
    and receipt.owner_user_id = p_user_id
  returning receipt.id;
$$;

revoke all on function public.visible_receipt_transaction(uuid, uuid, uuid),
  public.reserve_transaction_receipt(uuid, uuid, uuid, text, integer),
  public.activate_transaction_receipt(uuid, uuid),
  public.read_transaction_receipt(uuid, uuid, uuid),
  public.mark_transaction_receipt_for_removal(uuid, uuid, boolean),
  public.finish_transaction_receipt_removal(uuid),
  public.prepare_receipt_account_cleanup(uuid) from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.reserve_transaction_receipt(uuid, uuid, uuid, text, integer),
      public.activate_transaction_receipt(uuid, uuid),
      public.read_transaction_receipt(uuid, uuid, uuid),
      public.mark_transaction_receipt_for_removal(uuid, uuid, boolean),
      public.finish_transaction_receipt_removal(uuid),
      public.prepare_receipt_account_cleanup(uuid) to service_role;
  end if;
end;
$$;
