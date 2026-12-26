-- Publish the client with Undo only after the reviewed RPCs are present.
do $release$
begin
  if to_regprocedure('public.preview_manual_transaction_removal_undo(uuid,timestamptz)') is null
    or to_regprocedure('public.remove_manual_transaction_with_undo(uuid,timestamptz,timestamptz,uuid)') is null
    or to_regprocedure('public.undo_manual_transaction_removal(uuid,uuid)') is null then
    raise exception 'Manual transaction removal review is unavailable';
  end if;

  update mintea_deploy.backend set contract = '20261222132000', revision = null
    where singleton and contract = '20261222130000';
  if not found then
    raise exception 'Could not verify the previous Mintea backend contract';
  end if;
end
$release$;

notify pgrst, 'reload schema';
