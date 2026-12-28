import { accountRetentionGuard } from './privacy-guards.mjs';
import { enrollmentApplied, enrollmentGuard, enrollmentMigration } from './enrollment.mjs';

const release = '20261227140000';
const migration = `${release}_limit_new_registrations.sql`;
const privateSchema = 'mintea_registration';

// Check the bootstrap on auth.users and the anonymous status RPC without
// reading or spending the operator's current allowance.
export function registrationBudgetGuard(migrationDigest) {
  const functions = [
    [privateSchema, 'claim', 'boolean', 'plpgsql', 'v', false, false],
    [privateSchema, 'keep_lifetime_usage', 'trigger', 'plpgsql', 'v', false, false],
    ['public', 'handle_new_user', 'trigger', 'plpgsql', 'v', true, false],
    ['public', 'mintea_registration_available', 'boolean', 'sql', 's', true, true],
  ].map(([schema, name, type, language, volatility, definer, readable]) =>
    `('${schema}.${name}()', '${type}'::regtype, '${language}', '${volatility}'::"char",
      ${definer}, ${readable}, ${schema === 'public'
        ? `case when ${enrollmentApplied} then '${migrationDigest(enrollmentMigration, name, schema)}'
            else '${migrationDigest(migration, name, schema)}' end`
        : `'${migrationDigest(migration, name, schema)}'`})`).join(',\n      ');
  const apiRoles = `(values ('anon'::regrole), ('authenticated'::regrole), ('service_role'::regrole)) api(role)`;

  return `
  exists (select 1 from supabase_migrations.schema_migrations where version = '${release}')
  and (${enrollmentGuard(migrationDigest)})
  and (${accountRetentionGuard(migrationDigest)})
  and split_part(public.mintea_release_version(), '@', 1) >= '${release}'
  and exists (
    select 1 from pg_catalog.pg_namespace n where n.nspname = '${privateSchema}'
      and not exists (select 1 from ${apiRoles} where has_schema_privilege(api.role, n.oid, 'USAGE, CREATE'))
      and not exists (select 1 from pg_catalog.aclexplode(n.nspacl) a where a.grantee <> n.nspowner)
  )
  and not exists (
    select 1 from (values
      ${functions}
    ) as expected(signature, return_type, language, volatility, definer, readable, digest)
    where not exists (
      select 1 from pg_catalog.pg_proc p
      join pg_catalog.pg_language l on l.oid = p.prolang
      join pg_catalog.pg_namespace n on n.nspname = '${privateSchema}'
      where p.oid = to_regprocedure(expected.signature) and p.proowner = n.nspowner
        and p.prokind = 'f' and l.lanname = expected.language and p.provolatile = expected.volatility
        and not p.proretset and p.prorettype = expected.return_type and p.prosecdef = expected.definer
        and p.proconfig = array['search_path=""'] and p.proparallel = 'u' and not p.proleakproof
        and encode(sha256(convert_to(replace(p.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') = expected.digest
        and not exists (
          select 1 from ${apiRoles}
          where has_function_privilege(api.role, p.oid, 'EXECUTE') <>
            (expected.readable and api.role <> 'service_role'::regrole)
            or has_function_privilege(api.role, p.oid, 'EXECUTE WITH GRANT OPTION')
        )
        and not exists (
          select 1 from pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
          where a.grantee <> p.proowner and
            (not expected.readable or a.grantee not in ('anon'::regrole, 'authenticated'::regrole) or a.is_grantable)
        )
        and not exists (
          select 1 from pg_catalog.pg_proc other
          where other.pronamespace = p.pronamespace and other.proname = p.proname and other.oid <> p.oid
        )
    )
  )
  and exists (
    select 1 from pg_catalog.pg_class r
    join pg_catalog.pg_namespace n on n.oid = r.relnamespace
    where n.nspname = '${privateSchema}' and r.relname = 'policy' and r.relowner = n.nspowner
      and r.relkind = 'r' and r.relpersistence = 'p' and r.relrowsecurity and not r.relforcerowsecurity
      and not exists (select 1 from pg_catalog.pg_policy p where p.polrelid = r.oid)
      and not exists (
        select 1 from ${apiRoles}
        where has_table_privilege(api.role, r.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
          or has_any_column_privilege(api.role, r.oid, 'SELECT, INSERT, UPDATE, REFERENCES')
      )
      and not exists (select 1 from pg_catalog.aclexplode(r.relacl) a where a.grantee <> r.relowner)
      and 4 = (select count(*) from pg_catalog.pg_attribute a
        where a.attrelid = r.oid and a.attnum > 0 and not a.attisdropped)
      and not exists (
        select 1 from (values
          ('singleton', 'boolean'::regtype, true, 'true'),
          ('activated', 'boolean'::regtype, true, 'false'),
          ('lifetime_limit', 'bigint'::regtype, false, null),
          ('used', 'bigint'::regtype, true, '0')
        ) as expected(name, type, required, initial)
        where not exists (
          select 1 from pg_catalog.pg_attribute a
          left join pg_catalog.pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
          where a.attrelid = r.oid and a.attname = expected.name
            and a.attnum > 0 and not a.attisdropped and a.atttypid = expected.type
            and a.attnotnull = expected.required and a.attidentity = '' and a.attgenerated = ''
            and trim(both '''' from split_part(pg_get_expr(d.adbin, d.adrelid), '::', 1)) is not distinct from expected.initial
            and not exists (select 1 from pg_catalog.aclexplode(a.attacl) acl where acl.grantee <> r.relowner)
        )
      )
      and exists (
        select 1 from pg_catalog.pg_constraint c
        join pg_catalog.pg_attribute a on a.attrelid = r.oid and a.attname = 'singleton'
        where c.conrelid = r.oid and c.contype = 'p' and c.conkey = array[a.attnum] and c.convalidated and not c.condeferrable
      )
      and array(select pg_get_expr(c.conbin, c.conrelid) from pg_catalog.pg_constraint c
        where c.conrelid = r.oid and c.contype = 'c' and c.convalidated order by 1)
        = array(select unnest(array['singleton', '(lifetime_limit >= 0)', '(used >= 0)',
          '((activated AND (lifetime_limit IS NOT NULL)) OR ((NOT activated) AND (lifetime_limit IS NULL) AND (used = 0)))'])
          order by 1)
      and 2 = (select count(*) from pg_catalog.pg_trigger t where t.tgrelid = r.oid and not t.tgisinternal)
  )
  and not exists (
    select 1 from (values
      ('auth.users', 'on_auth_user_created', 'public.handle_new_user()', 5),
      ('${privateSchema}.policy', 'registration_keep_lifetime_usage', '${privateSchema}.keep_lifetime_usage()', 27),
      ('${privateSchema}.policy', 'registration_keep_policy_on_truncate', '${privateSchema}.keep_lifetime_usage()', 34)
    ) as expected(relation, name, routine, type)
    where not exists (
      select 1 from pg_catalog.pg_trigger t where t.tgrelid = to_regclass(expected.relation)
        and t.tgname = expected.name and t.tgfoid = to_regprocedure(expected.routine)
        and t.tgtype = expected.type and t.tgenabled = 'O' and not t.tgisinternal
        and t.tgqual is null and t.tgnargs = 0 and t.tgattr::text = ''
    )
  )`;
}
