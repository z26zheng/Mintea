-- The request survives object and receipt deletion, so a delayed retry cannot
-- recreate either. Keep the fingerprint outside legacy table reads.
create table public.receipt_upload_requests (
  owner_user_id uuid not null references auth.users(id) on delete cascade,
  request_id uuid not null,
  receipt_id uuid,
  sha256 text check (sha256 is null or sha256 ~ '^[0-9a-f]{64}$'),
  primary key (owner_user_id, request_id)
);

alter table public.receipt_upload_requests enable row level security;
revoke all on public.receipt_upload_requests from public, anon, authenticated;
create policy financial_mfa_gate on public.receipt_upload_requests as restrictive for all to authenticated
  using ((select public.financial_mfa_authorized()))
  with check ((select public.financial_mfa_authorized()));

-- Previously reserved requests have no reliable fingerprint. Preserve their
-- receipts and require a fresh request if an older upload is retried.
insert into public.receipt_upload_requests(owner_user_id, request_id, receipt_id)
select owner_user_id, upload_request_id, id from public.transaction_receipts where upload_request_id is not null;

create function public.retire_receipt_upload_request()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update public.receipt_upload_requests request set receipt_id = null, sha256 = null
  where request.owner_user_id = old.owner_user_id and request.request_id = old.upload_request_id
    and request.receipt_id = old.id;
  return null;
end;
$$;
revoke all on function public.retire_receipt_upload_request() from public, anon, authenticated;
create trigger transaction_receipts_retire_upload_request after delete on public.transaction_receipts
  for each row when (old.upload_request_id is not null) execute function public.retire_receipt_upload_request();

create function public.reserve_transaction_receipt_upload_v2(
  p_user_id uuid, p_household_id uuid, p_transaction_id uuid, p_content_type text,
  p_size_bytes integer, p_upload_request_id uuid, p_sha256 text
)
returns table (receipt_id uuid, phase text) language plpgsql security definer set search_path = '' as $$
declare
  claimed public.receipt_upload_requests%rowtype;
  reservation record;
begin
  if p_user_id is null or p_upload_request_id is null or p_sha256 is null or p_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'Choose a receipt file before uploading.' using errcode = '22023';
  end if;

  insert into public.receipt_upload_requests(owner_user_id, request_id, sha256)
  values (p_user_id, p_upload_request_id, p_sha256) on conflict do nothing;
  -- The unique insert serializes first use. Do not lock an existing request
  -- while waiting on its receipt row, since deletion clears the fingerprint.
  select request.* into claimed from public.receipt_upload_requests request
  where request.owner_user_id = p_user_id and request.request_id = p_upload_request_id;
  if claimed.sha256 is null then
    raise exception 'This upload request is no longer available.' using errcode = '40001';
  elsif claimed.sha256 <> p_sha256 then
    raise exception 'This upload request belongs to another file.' using errcode = '40001';
  end if;

  select * into reservation from public.reserve_transaction_receipt_upload(
    p_user_id, p_household_id, p_transaction_id, p_content_type, p_size_bytes, p_upload_request_id);
  if claimed.receipt_id is null and reservation.phase = 'reserved' then
    update public.receipt_upload_requests request set receipt_id = reservation.receipt_id
    where request.owner_user_id = p_user_id and request.request_id = p_upload_request_id;
  elsif claimed.receipt_id is distinct from reservation.receipt_id then
    -- A replacement produced by the old reservation RPC rolls back with this
    -- statement if the original receipt was removed while the request waited.
    raise exception 'This upload request is no longer available.' using errcode = '40001';
  end if;
  return query select reservation.receipt_id, reservation.phase;
end;
$$;

revoke all on function public.reserve_transaction_receipt_upload_v2(uuid, uuid, uuid, text, integer, uuid, text)
  from public, anon, authenticated;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.reserve_transaction_receipt_upload_v2(uuid, uuid, uuid, text, integer, uuid, text) to service_role;
  end if;
end;
$$;
