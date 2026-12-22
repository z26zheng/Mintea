-- Run only between draining the old Edge deployment and upgrading a populated
-- database. The last compatibility migration removes these guards when the
-- reviewed write paths are installed. Reapplying before that upgrade is safe.
do $cutover$
declare
  target record;
begin
  if to_regclass('mintea_deploy.backend') is not null then
    raise exception 'This database already completed the Mintea upgrade';
  end if;
  perform set_config('lock_timeout', '10s', true);
  execute $definition$
    create or replace function public.mintea_hold_upgrade_writes()
    returns trigger language plpgsql set search_path = '' as $guard$
    begin
      -- SET ROLE remains visible inside security-definer RPCs. Migration
      -- sessions and internal Supabase housekeeping do not use these roles.
      if session_user = 'authenticator'
        or current_setting('role', true) in ('anon', 'authenticated', 'service_role')
        or session_user in ('anon', 'authenticated', 'service_role') then
        raise sqlstate 'PT503' using message = 'Mintea is updating. Try again in a few minutes.';
      end if;
      return null;
    end;
    $guard$
  $definition$;
  revoke all on function public.mintea_hold_upgrade_writes() from public, anon, authenticated, service_role;
  for target in
    select c.oid::regclass as relation from pg_catalog.pg_class c
    where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p')
      and not exists (select 1 from pg_catalog.pg_depend d
        where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'e')
    order by c.oid
  loop
    execute format('create or replace trigger mintea_hold_legacy_writes
      before insert or update or delete or truncate on %s for each statement
      execute function public.mintea_hold_upgrade_writes()', target.relation);
  end loop;
end
$cutover$;
