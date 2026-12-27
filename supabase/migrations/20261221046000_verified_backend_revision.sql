-- A Vercel Git build may run independently of GitHub Actions. Keep the
-- deployment record out of the exposed API schemas. Only the deployment
-- role can record a revision after checking every client worker region.
create schema mintea_deploy;
revoke all on schema mintea_deploy from public, anon, authenticated;

create table mintea_deploy.backend (
  singleton boolean primary key default true check (singleton),
  contract text not null check (contract ~ '^[0-9]{14}$'),
  revision text check (revision ~ '^([0-9a-f]{40}|[0-9a-f]{64})$')
);
revoke all on table mintea_deploy.backend from public, anon, authenticated;
insert into mintea_deploy.backend (contract) values ('20261221046000');

create or replace function public.mintea_release_version()
returns text language sql stable security definer set search_path = '' as $$
  select pg_catalog.concat_ws('@', contract, revision) from mintea_deploy.backend where singleton
$$;
revoke all on function public.mintea_release_version() from public;
grant execute on function public.mintea_release_version() to anon, authenticated, service_role;

-- Keep the write hold through the legacy transaction and investment
-- compatibility fixes. Discard only the trigger installed by this release.
do $cutover$
declare
  target record;
begin
  for target in
    select t.tgrelid::regclass as relation from pg_catalog.pg_trigger t
    where t.tgname = 'mintea_hold_legacy_writes'
      and t.tgfoid = to_regprocedure('public.mintea_hold_cutover_writes()')
    order by t.tgrelid
  loop
    execute format('drop trigger mintea_hold_legacy_writes on %s', target.relation);
  end loop;
  drop function if exists public.mintea_hold_cutover_writes();
end
$cutover$;
notify pgrst, 'reload schema';
