-- Earlier clients choose their own IDs. Only let them recover an exact
-- receipt. All new writes require a server-issued review and the v2 RPC.
create or replace function public.move_manual_transaction(
  p_id uuid, p_revision timestamptz, p_source_id uuid, p_source_revision timestamptz,
  p_destination_id uuid, p_destination_revision timestamptz, p_request_id uuid
)
returns uuid language plpgsql security definer set search_path = '' as $$
begin
  if public.process_manual_transaction_move(p_id, p_revision, p_source_id, p_source_revision,
    p_destination_id, p_destination_revision, p_request_id, 'check') = 'moved' then
    return p_id;
  end if;

  -- The error also rolls back any tentative retirement made by the check.
  -- Older editors recognize 22023 as a request that must not be retried.
  raise exception 'Update Mintea or reload this page before moving a transaction. Review both accounts again.'
    using errcode = '22023';
end;
$$;

create function public.move_manual_transaction_v2(
  p_id uuid, p_revision timestamptz, p_source_id uuid, p_source_revision timestamptz,
  p_destination_id uuid, p_destination_revision timestamptz, p_request_id uuid
)
returns uuid language plpgsql security definer set search_path = '' as $$
begin
  if public.process_manual_transaction_move(p_id, p_revision, p_source_id, p_source_revision,
    p_destination_id, p_destination_revision, p_request_id, 'move') = 'moved' then
    return p_id;
  end if;
  -- A stale authorization must be retired even when the entry cannot move.
  return null;
end;
$$;

revoke all on function
  public.move_manual_transaction(uuid, timestamptz, uuid, timestamptz, uuid, timestamptz, uuid),
  public.move_manual_transaction_v2(uuid, timestamptz, uuid, timestamptz, uuid, timestamptz, uuid)
  from public, anon, authenticated, service_role;
grant execute on function
  public.move_manual_transaction(uuid, timestamptz, uuid, timestamptz, uuid, timestamptz, uuid),
  public.move_manual_transaction_v2(uuid, timestamptz, uuid, timestamptz, uuid, timestamptz, uuid)
  to authenticated;

do $release$
begin
  update mintea_deploy.backend set revision = null
    where singleton and contract = '20261225141500';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
