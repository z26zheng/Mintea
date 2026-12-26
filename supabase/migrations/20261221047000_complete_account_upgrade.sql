-- Keep the legacy deployment paused until every reviewed write path is
-- installed. Earlier compatibility milestones must not release this guard.
-- Fresh databases have no guard. Only remove triggers bound to our function.
do $cutover$
declare
  target record;
begin
  perform set_config('lock_timeout', '10s', true);
  update mintea_deploy.backend set contract = '20261221047000', revision = null
    where singleton and contract = '20261221046000';
  if not found then
    raise exception 'Could not verify the previous Mintea backend contract';
  end if;
  for target in
    select t.tgrelid::regclass as relation from pg_catalog.pg_trigger t
    where t.tgname = 'mintea_hold_legacy_writes'
      and t.tgfoid = to_regprocedure('public.mintea_hold_upgrade_writes()')
    order by t.tgrelid
  loop
    execute format('drop trigger mintea_hold_legacy_writes on %s', target.relation);
  end loop;
  drop function if exists public.mintea_hold_upgrade_writes();
end
$cutover$;
notify pgrst, 'reload schema';
