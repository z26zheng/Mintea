const receiptMigration = '20261225084000_record_plaid_balance_refresh_coverage.sql';
const coverageMigration = '20261225134000_retain_plaid_balance_coverage_loss.sql';
const itemScope = [['p_item_id', 'uuid'], ['p_household_id', 'uuid']];
const itemArgs = [...itemScope, ['p_started_at', 'timestamptz']];
const realtimeArg = ['p_realtime', 'boolean'];
const accountsArg = ['p_accounts', 'jsonb'];
const savedResult = [['applied', 'boolean'], ['accounts_updated', 'integer']];
const functions = [
  ['begin_plaid_balance_observation', coverageMigration, [...itemScope, realtimeArg], 'timestamptz'],
  ['apply_plaid_balance_observation', coverageMigration, [...itemArgs, realtimeArg, accountsArg], savedResult],
  ['apply_plaid_realtime_balance_observation', receiptMigration, [...itemArgs, accountsArg], [...savedResult, ['accounts_expected', 'integer']]],
  ['finish_plaid_setup', coverageMigration, [...itemScope, ['p_owner_id', 'uuid'], accountsArg,
    ['p_institution_id', 'text'], ['p_institution_name', 'text'], ['p_institution_logo', 'text'], ['p_expected_updated_at', 'timestamptz']], [
    ['accounts_linked', 'integer'], ['accounts_imported', 'integer'], ['setup_pending', 'boolean'], ['institution_name', 'text'],
  ]],
  ['get_visible_bank_connections', coverageMigration, [], [
    ['id', 'uuid'], ['household_id', 'uuid'], ['owner_user_id', 'uuid'],
    ['plaid_institution_id', 'text'], ['institution_name', 'text'], ['institution_logo', 'text'],
    ['plaid_phone_number', 'text'], ['status', 'public.plaid_item_status'], ['error_code', 'text'], ['error_message', 'text'],
    ['last_synced_at', 'timestamptz'], ['last_balance_refreshed_at', 'timestamptz'], ['consent_expires_at', 'timestamptz'],
  ], true],
];

const array = (values) => `array[${values.map((value) => `'${value}'`).join(', ')}]`;

/** Check the balance claims, observation receipts, setup and connection reader without invoking them. */
export function balanceCoverageGuard(migrationDigest) {
  const expectedFunctions = functions.map(([name, migration, inputs, result, reader = false]) => {
    const returnsTable = Array.isArray(result);
    const parameters = returnsTable ? [...inputs, ...result] : inputs;
    const signature = `public.${name}(${inputs.map(([, type]) => type).join(',')})`;
    const names = array(parameters.map(([name]) => name));
    const types = returnsTable ? array(parameters.map(([, type]) => type)) : 'null';
    const modes = returnsTable ? array([...inputs.map(() => 'i'), ...result.map(() => 't')]) : 'null';
    const returnType = returnsTable ? 'record' : result;
    return `('${signature}', ${names}, ${types}::regtype[], ${modes}::pg_catalog."char"[],
        '${returnType}'::regtype, ${returnsTable}, '${migrationDigest(migration, name)}', ${reader})`;
  }).join(',\n      ');

  return `
  exists (select 1 from supabase_migrations.schema_migrations where version = '20261225084000')
  and exists (select 1 from supabase_migrations.schema_migrations where version = '20261225134000')
  and not exists (
    select 1 from (values
      ${expectedFunctions}
    ) as expected(signature, names, types, modes, return_type, returns_table, digest, reader)
    where not exists (
      select 1 from pg_catalog.pg_proc rpc
      join pg_catalog.pg_language lang on lang.oid = rpc.prolang
      where rpc.oid = to_regprocedure(expected.signature)
        and lang.lanname = case when expected.reader then 'sql' else 'plpgsql' end and rpc.prokind = 'f'
        and rpc.prosecdef and rpc.proretset = expected.returns_table and rpc.prorettype = expected.return_type
        and rpc.provolatile = (case when expected.reader then 's' else 'v' end)::pg_catalog."char"
        and rpc.proparallel = 'u' and not rpc.proisstrict and not rpc.proleakproof
        and rpc.proargnames = expected.names and rpc.proallargtypes::regtype[] is not distinct from expected.types
        and rpc.proargmodes is not distinct from expected.modes and rpc.pronargdefaults = 0 and rpc.provariadic = 0
        and rpc.proconfig = array['search_path=""']
        and encode(sha256(convert_to(replace(rpc.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') = expected.digest
        and (expected.reader or has_function_privilege('service_role', rpc.oid, 'EXECUTE'))
        and not has_function_privilege('anon', rpc.oid, 'EXECUTE')
        and has_function_privilege('authenticated', rpc.oid, 'EXECUTE') = expected.reader
        and not exists (
          select 1 from pg_catalog.aclexplode(coalesce(rpc.proacl, pg_catalog.acldefault('f', rpc.proowner))) grant_entry
          where grant_entry.privilege_type = 'EXECUTE' and grant_entry.grantee <> rpc.proowner
            and (grant_entry.is_grantable or (grant_entry.grantee <> 'service_role'::regrole::oid
              and not (expected.reader and grant_entry.grantee = 'authenticated'::regrole::oid)))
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
      and 2 = (
        select count(*) from pg_catalog.pg_attribute claim
        where claim.attrelid = item.oid and claim.attname in ('balance_health_started_at', 'balance_observation_invalid_through')
          and claim.atttypid = 'timestamptz'::regtype and claim.atttypmod = -1
          and claim.attnum > 0 and not claim.attisdropped and not claim.attnotnull and not claim.atthasdef
          and claim.attidentity = '' and claim.attgenerated = ''
          and not has_column_privilege('anon', item.oid, claim.attnum, 'INSERT, UPDATE')
          and not has_column_privilege('authenticated', item.oid, claim.attnum, 'INSERT, UPDATE')
      )
      and not exists (
        select 1 from (values ('cached_balance_error_code'), ('realtime_balance_error_code')) as expected(name)
        where not exists (
          select 1 from pg_catalog.pg_attribute warning
          join pg_catalog.pg_constraint invariant on invariant.conrelid = warning.attrelid
            and invariant.conkey = array[warning.attnum]
          where warning.attrelid = item.oid and warning.attname = expected.name
            and warning.atttypid = 'text'::regtype
            and warning.attnum > 0 and not warning.attisdropped and not warning.attnotnull and not warning.atthasdef
            and warning.attidentity = '' and warning.attgenerated = ''
            and not has_column_privilege('anon', item.oid, warning.attnum, 'INSERT, UPDATE')
            and not has_column_privilege('authenticated', item.oid, warning.attnum, 'INSERT, UPDATE')
            and invariant.contype = 'c' and invariant.convalidated
            and pg_get_expr(invariant.conbin, invariant.conrelid) in (
              format('(%I = ANY (ARRAY[%L::text, %L::text]))', expected.name,
                'ITEM_NOT_SUPPORTED', 'INSTITUTION_NO_LONGER_SUPPORTED'),
              format('(%I = ANY (ARRAY[%L::text, %L::text]))', expected.name,
                'INSTITUTION_NO_LONGER_SUPPORTED', 'ITEM_NOT_SUPPORTED')
            )
        )
      )
  )`;
}
