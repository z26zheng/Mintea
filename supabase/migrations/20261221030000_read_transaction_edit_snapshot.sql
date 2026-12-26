-- Read the transaction and all of its edit preconditions from one snapshot.
-- RLS continues to apply to the row, and the existing context function masks
-- a counterpart that the reader cannot access.
create function public.read_transaction_edit_snapshot(p_transaction_id uuid)
returns table (transaction jsonb, context jsonb)
language sql stable security invoker set search_path = '' as $$
  select to_jsonb(entry), to_jsonb(edit)
  from public.transactions entry
  cross join lateral public.transaction_editor_context(entry.id) edit
  where entry.id = p_transaction_id and entry.deleted_at is null
    and (select public.financial_mfa_authorized());
$$;

revoke all on function public.read_transaction_edit_snapshot(uuid) from public, anon, authenticated, service_role;
grant execute on function public.read_transaction_edit_snapshot(uuid) to authenticated;
notify pgrst, 'reload schema';
