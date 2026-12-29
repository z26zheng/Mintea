const release = '20261227150000';
const migration = `${release}_limit_receipt_storage.sql`;
const privateSchema = 'mintea_receipt_budget';

// Verify the installation without reading or changing the operator's allowance.
export function receiptBudgetGuard(migrationDigest) {
  const functions = [
    ['charge_reservation', true],
    ['keep_reservation_size', false],
    ['keep_lifetime_usage', false],
  ].map(([name, definer]) =>
    `('${privateSchema}.${name}()', ${definer}, '${migrationDigest(migration, name, privateSchema)}')`).join(',\n      ');
  const apiRoles = `(values ('anon'::regrole), ('authenticated'::regrole), ('service_role'::regrole)) api(role)`;

  return `
  exists (select 1 from supabase_migrations.schema_migrations where version = '${release}')
  and split_part(public.mintea_release_version(), '@', 1) >= '${release}'
  and exists (
    select 1 from pg_catalog.pg_namespace n where n.nspname = '${privateSchema}'
      and not exists (select 1 from ${apiRoles} where has_schema_privilege(api.role, n.oid, 'USAGE, CREATE'))
      and not exists (select 1 from pg_catalog.aclexplode(n.nspacl) a where a.grantee <> n.nspowner)
  )
  and not exists (
    select 1 from (values
      ${functions}
    ) as expected(signature, definer, digest)
    where not exists (
      select 1 from pg_catalog.pg_proc p
      join pg_catalog.pg_language l on l.oid = p.prolang
      join pg_catalog.pg_namespace n on n.nspname = '${privateSchema}'
      where p.oid = to_regprocedure(expected.signature) and p.proowner = n.nspowner
        and p.prokind = 'f' and l.lanname = 'plpgsql' and p.provolatile = 'v'
        and not p.proretset and p.prorettype = 'trigger'::regtype and p.prosecdef = expected.definer
        and p.proconfig = array['search_path=""'] and p.proparallel = 'u' and not p.proleakproof
        and encode(sha256(convert_to(replace(p.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') = expected.digest
        and not exists (
          select 1 from ${apiRoles}
          where has_function_privilege(api.role, p.oid, 'EXECUTE')
        )
        and not exists (
          select 1 from pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
          where a.grantee <> p.proowner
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
          ('lifetime_limit_bytes', 'bigint'::regtype, false, null),
          ('used_bytes', 'bigint'::regtype, true, '0')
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
        where c.conrelid = r.oid and c.contype = 'c' order by 1)
        = array(select unnest(array['singleton', '(lifetime_limit_bytes >= 0)', '(used_bytes >= 0)',
          '((activated AND (lifetime_limit_bytes IS NOT NULL)) OR ((NOT activated) AND (lifetime_limit_bytes IS NULL) AND (used_bytes = 0)))'])
          order by 1)
      and not exists (select 1 from pg_catalog.pg_inherits i where r.oid in (i.inhrelid, i.inhparent))
      and not exists (select 1 from pg_catalog.pg_constraint c
        where c.conrelid = r.oid and c.contype = 'c' and not c.convalidated)
      and 2 = (select count(*) from pg_catalog.pg_trigger t where t.tgrelid = r.oid and not t.tgisinternal)
  )
  and not exists (
    select 1 from (values
      ('public.transaction_receipts', 'receipt_budget_charge_reservation', '${privateSchema}.charge_reservation()', 5, 1),
      ('public.transaction_receipts', 'receipt_budget_keep_reservation_size', '${privateSchema}.keep_reservation_size()', 17, 1),
      ('${privateSchema}.policy', 'receipt_budget_keep_lifetime_usage', '${privateSchema}.keep_lifetime_usage()', 27, 2),
      ('${privateSchema}.policy', 'receipt_budget_keep_policy_on_truncate', '${privateSchema}.keep_lifetime_usage()', 34, 2)
    ) as expected(relation, name, routine, type, trigger_count)
    where not exists (
      select 1 from pg_catalog.pg_trigger t where t.tgrelid = to_regclass(expected.relation)
        and t.tgname = expected.name and t.tgfoid = to_regprocedure(expected.routine)
        and t.tgtype = expected.type and t.tgenabled = 'O' and not t.tgisinternal
        and t.tgqual is null and t.tgnargs = 0 and t.tgattr::text = ''
        and t.tgconstraint = 0 and not t.tgdeferrable and not t.tginitdeferred
        and t.tgoldtable is null and t.tgnewtable is null
    ) or expected.trigger_count <> (
      select count(*) from pg_catalog.pg_trigger t where t.tgfoid = to_regprocedure(expected.routine)
    )
  )`;
}
