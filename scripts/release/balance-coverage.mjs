const migration = '20261225084000_record_plaid_balance_refresh_coverage.sql';
const itemArgs = [['p_item_id', 'uuid'], ['p_household_id', 'uuid'], ['p_started_at', 'timestamptz']];
const accountsArg = ['p_accounts', 'jsonb'];
const savedResult = [['applied', 'boolean'], ['accounts_updated', 'integer']];
const functions = [
  ['apply_plaid_balance_observation', [...itemArgs, ['p_realtime', 'boolean'], accountsArg], savedResult],
  ['apply_plaid_realtime_balance_observation', [...itemArgs, accountsArg], [...savedResult, ['accounts_expected', 'integer']]],
];

const array = (values) => `array[${values.map((value) => `'${value}'`).join(', ')}]`;

/** Check the paid receipt and both write entry points without invoking them. */
export function balanceCoverageGuard(migrationDigest) {
  const expectedFunctions = functions.map(([name, inputs, outputs]) => {
    const parameters = [...inputs, ...outputs];
    const signature = `public.${name}(${inputs.map(([, type]) => type).join(',')})`;
    const names = array(parameters.map(([name]) => name));
    const types = array(parameters.map(([, type]) => type));
    const modes = array([...inputs.map(() => 'i'), ...outputs.map(() => 't')]);
    return `('${signature}', ${names}, ${types}::regtype[], ${modes}::pg_catalog."char"[], '${migrationDigest(migration, name)}')`;
  }).join(',\n      ');

  return `
  exists (select 1 from supabase_migrations.schema_migrations where version = '20261225084000')
  and not exists (
    select 1 from (values
      ${expectedFunctions}
    ) as expected(signature, names, types, modes, digest)
    where not exists (
      select 1 from pg_catalog.pg_proc rpc
      join pg_catalog.pg_language lang on lang.oid = rpc.prolang
      where rpc.oid = to_regprocedure(expected.signature)
        and lang.lanname = 'plpgsql' and rpc.prokind = 'f'
        and rpc.prosecdef and rpc.proretset and rpc.prorettype = 'record'::regtype
        and rpc.provolatile = 'v' and rpc.proparallel = 'u' and not rpc.proisstrict and not rpc.proleakproof
        and rpc.proargnames = expected.names and rpc.proallargtypes::regtype[] = expected.types
        and rpc.proargmodes = expected.modes and rpc.pronargdefaults = 0 and rpc.provariadic = 0
        and rpc.proconfig = array['search_path=""']
        and encode(sha256(convert_to(replace(rpc.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') = expected.digest
        and has_function_privilege('service_role', rpc.oid, 'EXECUTE')
        and not has_function_privilege('anon', rpc.oid, 'EXECUTE')
        and not has_function_privilege('authenticated', rpc.oid, 'EXECUTE')
        and not exists (
          select 1 from pg_catalog.aclexplode(coalesce(rpc.proacl, pg_catalog.acldefault('f', rpc.proowner))) grant_entry
          where grant_entry.privilege_type = 'EXECUTE' and grant_entry.grantee <> rpc.proowner
            and (grant_entry.grantee <> 'service_role'::regrole::oid or grant_entry.is_grantable)
        )
        and not exists (select 1 from pg_catalog.pg_proc other
          where other.pronamespace = rpc.pronamespace and other.proname = rpc.proname and other.oid <> rpc.oid)
    )
  )
  and exists (
    select 1 from pg_catalog.pg_class item
    join pg_catalog.pg_attribute coverage on coverage.attrelid = item.oid
    where item.oid = to_regclass('public.plaid_items')
      and item.relkind = 'r' and item.relpersistence = 'p' and item.relrowsecurity and not item.relforcerowsecurity
      and coverage.attname = 'last_balance_observation_expected_count' and coverage.atttypid = 'integer'::regtype
      and coverage.attnum > 0 and not coverage.attisdropped and not coverage.attnotnull and not coverage.atthasdef
      and coverage.attidentity = '' and coverage.attgenerated = ''
      and not has_column_privilege('anon', item.oid, coverage.attnum, 'INSERT, UPDATE')
      and not has_column_privilege('authenticated', item.oid, coverage.attnum, 'INSERT, UPDATE')
      and exists (
        select 1 from pg_catalog.pg_constraint invariant
        where invariant.conrelid = item.oid and invariant.contype = 'c' and invariant.convalidated
          and regexp_replace(pg_get_expr(invariant.conbin, invariant.conrelid), '[()[:space:]]', '', 'g')
            = 'last_balance_observation_expected_count>=last_balance_observation_count'
      )
  )`;
}
