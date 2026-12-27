// The editor keeps its original signature during a rolling upgrade. Check its
// body as well as the new reader so an old writer cannot accept a stale choice.
const migration = '20261226193000_review_private_purchase_suggestions.sql';
const lockMigration = '20261227001000_reject_busy_category_suggestions.sql';
const lockRelease = '20261227001000';
const lookup = [['p_transaction_id', 'uuid'], ['p_expected_updated_at', 'timestamptz']];
const suggestion = [
  ['category_id', 'uuid'], ['correction_count', 'integer'], ['review_stamp', 'text'],
  ['source', 'text'], ['category_name', 'text'], ['category_updated_at', 'timestamptz'],
];
const edit = [
  ...lookup, ['p_expected_audience_stamp', 'text'], ['p_expected_tag_ids', 'uuid[]'], ['p_patch', 'jsonb'],
  ['p_expected_counterpart_updated_at', 'timestamptz'], ['p_allow_unlink', 'boolean'], ['p_is_undo', 'boolean'],
];
const functions = [
  ['private_purchase_category_suggestion', lookup, [...suggestion, ['evidence_ids', 'uuid[]']], false],
  ['read_reviewed_category_suggestion', lookup, suggestion, true],
  ['save_reviewed_transaction_edit', edit, [['transaction', 'jsonb'], ['context', 'jsonb']], true],
];

export function categorySuggestionGuard(migrationDigest) {
  const lockApplied = `exists (select 1 from supabase_migrations.schema_migrations where version = '${lockRelease}')`;
  const expected = functions.map(([name, inputs, outputs, callable]) => {
    const columns = [...inputs, ...outputs];
    const signature = inputs.map(([, type]) => type).join(',');
    const names = columns.map(([key]) => `'${key}'`).join(',');
    const types = columns.map(([, type]) => `'${type}'::regtype`).join(',');
    const modes = columns.map((_, i) => i < inputs.length ? "'i'" : "'t'").join(',');
    const writer = name === 'save_reviewed_transaction_edit';
    const originalDigest = `'${migrationDigest(migration, name)}'`;
    const digest = writer ? `case when ${lockApplied} then '${migrationDigest(lockMigration, name)}' else ${originalDigest} end` : originalDigest;
    return `('public.${name}(${signature})', array[${names}], array[${types}]::oid[], array[${modes}]::"char"[],
      ${callable}, '${writer ? 'plpgsql' : 'sql'}', '${writer ? 'v' : 's'}', ${writer ? 3 : 0}, ${digest})`;
  }).join(',\n      ');
  return `
  exists (select 1 from supabase_migrations.schema_migrations where version = '20261226193000')
  and (split_part(public.mintea_release_version(), '@', 1) < '${lockRelease}' or ${lockApplied})
  and exists (
    select 1 from pg_catalog.pg_class corrections
    where corrections.oid = to_regclass('public.transaction_category_corrections')
      and corrections.relkind = 'r' and corrections.relrowsecurity and not corrections.relforcerowsecurity
      and not exists (
        select 1 from (values ('anon'), ('authenticated')) reader(role_name)
        where has_any_column_privilege(reader.role_name, corrections.oid, 'SELECT,INSERT,UPDATE,REFERENCES')
          or has_table_privilege(reader.role_name, corrections.oid, 'DELETE,TRUNCATE,TRIGGER')
      )
  )
  and not exists (
    select 1 from (values
      ${expected}
    ) target(signature, names, types, modes, callable, language, volatility, defaults, digest)
    where not exists (
      select 1 from pg_catalog.pg_proc rpc
      join pg_catalog.pg_language lang on lang.oid = rpc.prolang
      join pg_catalog.pg_class corrections on corrections.oid = to_regclass('public.transaction_category_corrections')
      where rpc.oid = to_regprocedure(target.signature) and rpc.prokind = 'f'
        and rpc.proowner = corrections.relowner
        and rpc.proargnames = target.names and rpc.proallargtypes = target.types and rpc.proargmodes = target.modes
        and rpc.provariadic = 0 and rpc.pronargdefaults = target.defaults
        and rpc.proretset and rpc.prorettype = 'record'::regtype and rpc.prosecdef = target.callable
        and not rpc.proisstrict and not rpc.proleakproof and rpc.proparallel = 'u'
        and rpc.proconfig = array['search_path=""'] and lang.lanname = target.language
        and rpc.provolatile::text = target.volatility
        and encode(sha256(convert_to(replace(rpc.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') = target.digest
        and has_function_privilege('authenticated', rpc.oid, 'EXECUTE') = target.callable
        and not has_function_privilege('anon', rpc.oid, 'EXECUTE')
        and not has_function_privilege('service_role', rpc.oid, 'EXECUTE')
        and not exists (
          select 1 from pg_catalog.aclexplode(coalesce(rpc.proacl, pg_catalog.acldefault('f', rpc.proowner))) acl
          where acl.privilege_type = 'EXECUTE' and acl.grantee <> rpc.proowner
            and (acl.is_grantable or not (target.callable and acl.grantee = 'authenticated'::regrole::oid))
        )
        and not exists (
          select 1 from pg_catalog.pg_proc other
          where other.pronamespace = rpc.pronamespace and other.proname = rpc.proname and other.oid <> rpc.oid
        )
    )
  )`;
}
