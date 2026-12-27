-- Old PostgREST writers were paused before upgrading a populated project.
-- Fresh installs have no guard. Never remove an unrelated trigger.
do $cutover$
declare
  target record;
begin
  for target in
    select t.tgrelid::regclass as relation from pg_catalog.pg_trigger t
    where t.tgname = 'mintea_hold_legacy_writes'
      and t.tgfoid = to_regprocedure('public.mintea_hold_legacy_writes()')
    order by t.tgrelid
  loop
    execute format('drop trigger mintea_hold_legacy_writes on %s', target.relation);
  end loop;
  drop function if exists public.mintea_hold_legacy_writes();
end
$cutover$;

-- A deployment probe needs no household, user identity or elevated key.
create function public.mintea_release_version()
returns text language sql stable security invoker set search_path = '' as $$
  select '20261221045000'::text
$$;
revoke all on function public.mintea_release_version() from public;
grant execute on function public.mintea_release_version() to anon, authenticated, service_role;
notify pgrst, 'reload schema';
