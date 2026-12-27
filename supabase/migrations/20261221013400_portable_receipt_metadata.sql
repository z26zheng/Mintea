create index transaction_receipts_archive_idx on public.transaction_receipts(owner_user_id, id)
  where state = 'available';

-- The archive includes only the reader's live receipt metadata. The row ID
-- is a paging cursor and is removed by the archive's field allowlist.
create function public.read_archive_receipt_metadata(p_household_id uuid, p_after_id uuid, p_limit integer)
returns table (id uuid, transaction_id uuid, content_type text, size_bytes integer, description text, created_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select receipt.id, receipt.transaction_id, receipt.content_type, receipt.size_bytes, receipt.description, receipt.created_at
  from public.transaction_receipts receipt
  where receipt.owner_user_id = (select auth.uid()) and receipt.household_id = p_household_id
    and (select public.financial_mfa_authorized()) and receipt.state = 'available'
    and (p_after_id is null or receipt.id > p_after_id)
    and public.visible_receipt_transaction(receipt.owner_user_id, receipt.household_id, receipt.transaction_id)
  order by receipt.id limit greatest(1, least(coalesce(p_limit, 100), 500));
$$;

revoke all on function public.read_archive_receipt_metadata(uuid, uuid, integer) from public, anon;
grant execute on function public.read_archive_receipt_metadata(uuid, uuid, integer) to authenticated;
