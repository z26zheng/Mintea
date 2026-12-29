-- Re-read the ledger after concurrent edits, before matching an approved import.
do $serialize$
declare
  definition text := pg_get_functiondef(
    'public.import_reviewed_simplefin_statement(uuid,text,jsonb,uuid,uuid,jsonb,uuid,integer[],integer[],integer[],integer[],uuid)'::regprocedure
  );
  matcher text := '  select result.pending_match_lines, result.pending_match_deadlines into pending, deadlines';
  ledger_lock text := $ledger_lock$  if p_approved_lines is not null and jsonb_array_length(unknown_rows) > 0 then
    -- The destination account lock guards inserts, moves and manual restores.
    -- Existing roots can change amount or move into the date window. Lock them
    -- in ledger ID order before either matcher takes a fresh snapshot.
    perform 1 from public.transactions tx
      where tx.account_id = destination.id and tx.household_id = active_home
        and tx.parent_id is null and tx.deleted_at is null
      order by tx.id for share of tx;
    if review.expires_at <= clock_timestamp() then raise exception 'Refresh the SimpleFIN preview.' using errcode = '40001'; end if;
    perform public.simplefin_connection_action('verify', actor, active_home, caller_session, claims->>'aal', review.connection_id, null, review.calendar);
  end if;

$ledger_lock$;
begin
  if array_length(string_to_array(definition, matcher), 1) is distinct from 2 then
    raise exception 'Could not identify the SimpleFIN ledger match';
  end if;
  execute replace(definition, matcher, ledger_lock || matcher);
end
$serialize$;

do $release$
begin
  update mintea_deploy.backend set contract = '20261226160000', revision = null
    where singleton and contract = '20261226145500';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
