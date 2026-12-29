-- The destination lock may have waited past session expiration or revocation.
-- Keep the connection lock order, and recheck the same reader before returning
-- an existing outcome or calculated preview. The pre-insert check stays intact.
do $reverify$
declare
  definition text := pg_get_functiondef(
    'public.import_reviewed_simplefin_statement(uuid,text,jsonb,uuid,uuid,jsonb,uuid,integer[],integer[],integer[],integer[],uuid)'::regprocedure
  );
  replay text := '  if prior.request_id is not null then';
  preview text := '  if p_approved_lines is null then';
begin
  if array_length(string_to_array(definition, replay), 1) is distinct from 2
    or array_length(string_to_array(definition, preview), 1) is distinct from 2 then
    raise exception 'Could not identify the SimpleFIN replay and preview branches';
  end if;
  definition := replace(definition, replay, replay || $after_lock$
    perform public.simplefin_connection_action('verify', actor, active_home, caller_session, claims->>'aal', prior.connection_id, null, prior.calendar);$after_lock$);
  definition := replace(definition, preview, $before_preview$  if review.expires_at <= clock_timestamp() then raise exception 'Refresh the SimpleFIN preview.' using errcode = '40001'; end if;
  perform public.simplefin_connection_action('verify', actor, active_home, caller_session, claims->>'aal', review.connection_id, null, review.calendar);
$before_preview$ || preview);
  execute definition;
end
$reverify$;

do $release$
begin
  update mintea_deploy.backend set contract = '20261226145500', revision = null
    where singleton and contract = '20261226130500';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
