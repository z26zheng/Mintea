-- The existing capture RPC writes this default with its retry receipt. Old
-- receipts have no session binding and retain their existing replay behavior.
alter table public.manual_transaction_requests
  add column capture_session_id uuid;
alter table public.manual_transaction_requests alter column capture_session_id set default
  (nullif(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'session_id', '')::uuid);

-- Only a positive result confirms a commit. Missing, expired and currently
-- unreadable records all produce the same empty result.
create function public.check_manual_recording(p_household_id uuid, p_request_id text)
returns table (transaction_id uuid)
language sql stable security definer set search_path = '' as $$
  select entry.id
  from public.manual_account_recovery_principal() reader
  join public.manual_transaction_requests receipt on receipt.user_id = reader.owner_id
    and receipt.household_id = reader.household_id and receipt.request_id = p_request_id
  join auth.sessions session on session.id = receipt.capture_session_id and session.user_id = reader.owner_id
    and session.id = nullif(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'session_id', '')::uuid
    and coalesce((to_jsonb(session) ->> 'not_after')::timestamptz > statement_timestamp(), true)
  join public.transactions entry on entry.id = receipt.transaction_id and entry.household_id = reader.household_id
    and entry.deleted_at is null and entry.account_id in (select public.current_visible_account_ids())
  where reader.household_id = p_household_id and receipt.created_at > statement_timestamp() - interval '24 hours'
    and (receipt.counterpart_id is null or exists (
      select 1 from public.transactions counterpart
      where counterpart.id = receipt.counterpart_id and counterpart.household_id = reader.household_id
        and counterpart.deleted_at is null and counterpart.account_id in (select public.current_visible_account_ids())
    ));
$$;

revoke all on function public.check_manual_recording(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.check_manual_recording(uuid, text) to authenticated;

notify pgrst, 'reload schema';
