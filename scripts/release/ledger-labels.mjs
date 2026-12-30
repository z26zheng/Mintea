import { migrationDigest } from './migration-digest.mjs';

const migration = '20261230030000_review_ledger_labels.sql';
const updateTag = migrationDigest(migration, 'update_reviewed_tag');
const deleteTag = migrationDigest(migration, 'delete_reviewed_tag');
const updateGroup = migrationDigest(migration, 'update_reviewed_category_group');

// The client never retries these RPCs with text in a URL. Check names and
// arguments as PostgREST sees them without issuing a write or reading a label.
export const ledgerLabelGuardSql = `exists (
  select 1 from supabase_migrations.schema_migrations where version = '20261230030000'
) and (
  select count(*) = 2 from pg_catalog.pg_class
   where oid in (to_regclass('public.tags'), to_regclass('public.category_groups')) and relrowsecurity
) and exists (
  select from pg_catalog.pg_roles where rolname = 'authenticated' and not rolbypassrls and not rolsuper
) and not exists (
  select from (values
    ('update_reviewed_tag(uuid,text,text,text,text)', 'public.tags', true,
     array['p_tag_id','p_expected_name','p_expected_color','p_name','p_color'], '${updateTag}'),
    ('delete_reviewed_tag(uuid,text,text)', 'boolean', false,
     array['p_tag_id','p_expected_name','p_expected_color'], '${deleteTag}'),
    ('update_reviewed_category_group(uuid,text,public.category_type,text,public.category_type)', 'public.category_groups', true,
     array['p_group_id','p_expected_name','p_expected_type','p_name','p_type'], '${updateGroup}')
  ) expected(signature, result_type, is_set, names, digest)
  where not exists (
    select from pg_catalog.pg_proc p join pg_catalog.pg_language l on l.oid = p.prolang
    where p.oid = to_regprocedure('public.' || expected.signature)
      and p.proowner = (select nspowner from pg_catalog.pg_namespace where nspname = 'mintea_deploy')
      and l.lanname = 'sql' and p.prokind = 'f' and p.provolatile = 'v' and p.proparallel = 'u'
      and not p.prosecdef and not p.proleakproof and not p.proisstrict
      and p.proconfig = array['search_path=""'] and p.pronargdefaults = 0 and p.provariadic = 0
      and p.proretset = expected.is_set and p.prorettype = to_regtype(expected.result_type)
      and p.proargnames = expected.names and p.proargmodes is null
      and encode(sha256(convert_to(replace(p.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') = expected.digest
      and has_function_privilege('authenticated', p.oid, 'execute')
      and not has_function_privilege('anon', p.oid, 'execute')
      and not has_function_privilege('service_role', p.oid, 'execute')
      and not exists (select from pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
        where a.grantee <> p.proowner and (a.grantee <> 'authenticated'::regrole or a.is_grantable))
      and not exists (select from pg_catalog.pg_proc other where other.pronamespace = p.pronamespace
        and other.proname = p.proname and other.oid <> p.oid)
  )
)`;
