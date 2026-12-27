-- Publish correction controls only when both the move and the post-dismissal
-- Undo review are present on the target.
do $release$
begin
  if to_regprocedure('public.preview_manual_transaction_move(uuid,timestamptz)') is null
    or to_regprocedure('public.move_manual_transaction(uuid,timestamptz,uuid,timestamptz,uuid,timestamptz,uuid)') is null
    or to_regprocedure('public.recent_manual_transaction_removal(uuid)') is null then
    raise exception 'The transaction correction functions are unavailable';
  end if;
  update mintea_deploy.backend set contract = '20261222140000', revision = null
    where singleton and contract = '20261222133000';
  if not found then
    raise exception 'Could not verify the previous Mintea backend contract';
  end if;
end
$release$;

notify pgrst, 'reload schema';
