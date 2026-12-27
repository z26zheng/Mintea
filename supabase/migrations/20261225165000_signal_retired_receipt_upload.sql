-- Only a tombstone proves that retrying with a fresh upload request is safe.
-- Legacy reservations can lack a fingerprint while still owning a receipt.
create or replace function public.reserve_transaction_receipt_upload_v2(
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
  if not found then
    raise exception 'This upload request could not be verified.' using errcode = '55000';
  elsif claimed.sha256 is null and claimed.receipt_id is null then
    raise exception 'This upload request is no longer available.' using errcode = 'MTR01';
  elsif claimed.sha256 is null then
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

do $release$
begin
  update mintea_deploy.backend set contract = '20261225165000', revision = null
    where singleton and contract = '20261225164000';
  if not found then
    raise exception 'Could not verify the previous Mintea backend contract';
  end if;
end
$release$;
