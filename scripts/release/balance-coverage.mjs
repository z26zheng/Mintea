import { monthlyPropertyConsentGuard, plaidPermissionGuard, privacyDigest } from './privacy-guards.mjs';

const receiptMigration = '20261225084000_record_plaid_balance_refresh_coverage.sql';
const coverageMigration = '20261225134000_retain_plaid_balance_coverage_loss.sql';
const costRelease = '20261227070000';
const costMigration = `${costRelease}_limit_paid_plaid_balances.sql`;
const costApplied = `exists (select 1 from supabase_migrations.schema_migrations where version = '${costRelease}')`;
const cachedCoverageRelease = '20261227110000';
const cachedCoverageMigration = `${cachedCoverageRelease}_record_cached_plaid_balance_coverage.sql`;
const cachedCoverageApplied = `exists (select 1 from supabase_migrations.schema_migrations where version = '${cachedCoverageRelease}')`;
const incompleteCoverageRelease = '20261227200000';
const incompleteCoverageMigration = `${incompleteCoverageRelease}_warn_incomplete_cached_plaid_balances.sql`;
const incompleteCoverageApplied = `exists (select 1 from supabase_migrations.schema_migrations where version = '${incompleteCoverageRelease}')`;
const privatePlaidItemsRelease = '20261227220000';
const privatePlaidItemsApplied = `exists (select 1 from supabase_migrations.schema_migrations where version = '${privatePlaidItemsRelease}')`;
const manualRefreshRelease = '20261227230000';
const manualRefreshMigration = `${manualRefreshRelease}_limit_manual_plaid_refreshes.sql`;
const manualRefreshApplied = `exists (select 1 from supabase_migrations.schema_migrations where version = '${manualRefreshRelease}')`;
const initialHistoryRelease = '20261228033000';
const initialHistoryMigration = `${initialHistoryRelease}_record_plaid_initial_history.sql`;
const initialHistoryApplied = `exists (select 1 from supabase_migrations.schema_migrations where version = '${initialHistoryRelease}')`;
const automationRelease = '20261228060000';
const automationMigration = `${automationRelease}_fence_paid_plaid_automation.sql`;
const automationApplied = `exists (select 1 from supabase_migrations.schema_migrations where version = '${automationRelease}')`;
const guardedWriters = new Set(['apply_plaid_balance_observation', 'finish_plaid_setup',
  'apply_reviewed_plaid_transaction_sync_with_history']);
const costSchema = 'mintea_plaid_balance';
export const propertyEstimateRelease = '20261227100000';
const itemScope = [['p_item_id', 'uuid'], ['p_household_id', 'uuid']];
const itemArgs = [...itemScope, ['p_started_at', 'timestamptz']];
const realtimeArg = ['p_realtime', 'boolean'];
const accountsArg = ['p_accounts', 'jsonb'];
const savedResult = [['applied', 'boolean'], ['accounts_updated', 'integer']];
const connections = [
  ['id', 'uuid'], ['household_id', 'uuid'], ['owner_user_id', 'uuid'],
  ['plaid_institution_id', 'text'], ['institution_name', 'text'], ['institution_logo', 'text'],
  ['plaid_phone_number', 'text'], ['status', 'public.plaid_item_status'], ['error_code', 'text'], ['error_message', 'text'],
  ['last_synced_at', 'timestamptz'], ['last_balance_refreshed_at', 'timestamptz'], ['consent_expires_at', 'timestamptz'],
];
const beginObservation = ['begin_plaid_balance_observation', coverageMigration, [...itemScope, realtimeArg], 'timestamptz'];
const observationFunctions = [
  beginObservation,
  ['apply_plaid_balance_observation', coverageMigration, [...itemArgs, realtimeArg, accountsArg], savedResult],
  ['apply_plaid_realtime_balance_observation', receiptMigration, [...itemArgs, accountsArg], [...savedResult, ['accounts_expected', 'integer']]],
  ['finish_plaid_setup', coverageMigration, [...itemScope, ['p_owner_id', 'uuid'], accountsArg,
    ['p_institution_id', 'text'], ['p_institution_name', 'text'], ['p_institution_logo', 'text'], ['p_expected_updated_at', 'timestamptz']], [
    ['accounts_linked', 'integer'], ['accounts_imported', 'integer'], ['setup_pending', 'boolean'], ['institution_name', 'text'],
  ]],
  ['get_visible_bank_connections', coverageMigration, [], connections, 'reader'],
];
const productionFunctions = [
  ['claim_plaid_production_balance', costMigration, itemScope,
    [['started_at', 'timestamptz'], ['expires_at', 'timestamptz'], ['cached_only', 'boolean']]],
  [...beginObservation, 'owner', costSchema],
];
const cachedReceiptFunction = ['apply_plaid_cached_balance_observation', cachedCoverageMigration, [...itemArgs, accountsArg],
  [...savedResult, ['accounts_expected', 'integer'], ['cached_unsupported', 'boolean']]];

const manualRefreshFunctions = [
  ['claim_manual_plaid_refresh', manualRefreshMigration, [...itemScope, ['p_owner_id', 'uuid'],
    ['p_lease_id', 'uuid'], ['p_reconnect', 'boolean']], [['outcome', 'text'], ['retry_after_seconds', 'integer']]],
  ['finish_manual_plaid_refresh', manualRefreshMigration,
    [['p_item_id', 'uuid'], ['p_lease_id', 'uuid'], ['p_succeeded', 'boolean']], 'boolean'],
];
const initialHistoryFunctions = [
  ['get_visible_bank_connections_with_history', initialHistoryMigration, [],
    [...connections, ['plaid_environment', 'text'], ['initial_history_complete', 'boolean']], 'reader'],
  ['apply_reviewed_plaid_transaction_sync_with_history', initialHistoryMigration, [
    ...itemScope, ['p_start_cursor', 'text'], ['p_next_cursor', 'text'], ['p_started_at', 'timestamptz'],
    accountsArg, ['p_changes', 'jsonb'], ['p_removed', 'text[]'], ['p_initial_history_complete', 'boolean'],
  ], [['applied', 'boolean'], ['added', 'integer'], ['modified', 'integer'],
    ['removed', 'integer'], ['accounts_imported', 'integer'], ['review_required', 'boolean']]],
];

const reviewedWriter = ['apply_reviewed_plaid_transaction_sync', '20261221057000_review_removed_bank_transfers.sql',
  initialHistoryFunctions[1][2].slice(0, -1), initialHistoryFunctions[1][3]];
const automationWriters = [[reviewedWriter[0], automationMigration, ...reviewedWriter.slice(2)]];
const internalAutomationWriters = [
  reviewedWriter,
  ['apply_plaid_balance_observation', incompleteCoverageMigration, ...observationFunctions[1].slice(2)],
  observationFunctions.find(([name]) => name === 'finish_plaid_setup'),
].map(([name, migration, inputs, result]) => [name, migration, inputs, result, 'owner', 'mintea_connect']);

function automationPolicyGuard(migrationDigest) {
  const helpers = [
    ['lock_billing_opt_in_for_automation', '', 'trigger'],
    ['assert_plaid_automation_coverage', 'uuid,uuid', 'void'],
    ['lock_plaid_automation_commit', 'uuid,uuid', 'boolean'],
  ].map(([name, args, result]) =>
    `('mintea_connect.${name}(${args})', '${result}'::regtype, '${migrationDigest(automationMigration, name, 'mintea_connect')}')`).join(',\n      ');
  return `
    not exists (select 1 from (values ${helpers}) expected(signature, result, digest)
      where not exists (select 1 from pg_catalog.pg_proc rpc
        where rpc.oid = to_regprocedure(expected.signature) and rpc.prorettype = expected.result
          and not rpc.prosecdef and rpc.proconfig = array['search_path=""']
          and encode(sha256(convert_to(replace(rpc.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') = expected.digest
          and not exists (select 1 from (values ('anon'), ('authenticated'), ('service_role')) api(role)
            where has_function_privilege(api.role, rpc.oid, 'EXECUTE'))))
    and exists (select 1 from pg_catalog.pg_trigger trigger
      where trigger.tgrelid = to_regclass('mintea_billing.policy')
        and trigger.tgname = 'connect_automation_lock_billing_opt_in'
        and trigger.tgfoid = to_regprocedure('mintea_connect.lock_billing_opt_in_for_automation()')
        and not trigger.tgisinternal and trigger.tgenabled = 'O' and trigger.tgtype = 7
        and trigger.tgqual is null and trigger.tgnargs = 0)`;
}

const array = (values) => `array[${values.map((value) => `'${value}'`).join(', ')}]`;

function verifyFunctions(functions, migrationDigest) {
  const expectedFunctions = functions.map(([name, migration, inputs, result, access = 'worker', schema = 'public']) => {
    const returnsTable = Array.isArray(result);
    const parameters = returnsTable ? [...inputs, ...result] : inputs;
    const signature = `${schema}.${name}(${inputs.map(([, type]) => type).join(',')})`;
    const names = array(parameters.map(([name]) => name));
    const types = returnsTable ? array(parameters.map(([, type]) => type)) : 'null';
    const modes = returnsTable ? array([...inputs.map(() => 'i'), ...result.map(() => 't')]) : 'null';
    const returnType = returnsTable ? 'record' : result;
    const originalDigest = `'${migrationDigest(migration, name)}'`;
    let digest = originalDigest;
    if (name === 'begin_plaid_balance_observation' && schema === 'public') {
      digest = `case when ${costApplied} then '${migrationDigest(costMigration, name)}' else ${originalDigest} end`;
    } else if (name === 'apply_plaid_balance_observation' || name === 'get_visible_bank_connections') {
      digest = `case when ${incompleteCoverageApplied} then '${migrationDigest(incompleteCoverageMigration, name)}'
        when ${cachedCoverageApplied} then '${migrationDigest(cachedCoverageMigration, name)}' else ${originalDigest} end`;
    }
    if (schema === 'public' && guardedWriters.has(name)) {
      digest = `case when ${automationApplied} then '${migrationDigest(automationMigration, name)}' else ${digest} end`;
    }
    digest = privacyDigest(migrationDigest, schema, name, digest);
    return `('${signature}', ${names}, ${types}::regtype[], ${modes}::pg_catalog."char"[],
        '${returnType}'::regtype, ${returnsTable}, ${digest}, ${access === 'reader'}, ${access === 'worker'})`;
  }).join(',\n      ');

  return `
  not exists (
    select 1 from (values
      ${expectedFunctions}
    ) as expected(signature, names, types, modes, return_type, returns_table, digest, reader, worker)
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
        and (expected.reader or has_function_privilege('service_role', rpc.oid, 'EXECUTE') = expected.worker)
        and not has_function_privilege('anon', rpc.oid, 'EXECUTE')
        and has_function_privilege('authenticated', rpc.oid, 'EXECUTE') = expected.reader
        and not exists (
          select 1 from pg_catalog.aclexplode(coalesce(rpc.proacl, pg_catalog.acldefault('f', rpc.proowner))) grant_entry
          where grant_entry.privilege_type = 'EXECUTE' and grant_entry.grantee <> rpc.proowner
            and (grant_entry.is_grantable or not (
              ((expected.worker or expected.reader) and grant_entry.grantee = 'service_role'::regrole::oid)
              or (expected.reader and grant_entry.grantee = 'authenticated'::regrole::oid)))
        )
        and not exists (select 1 from pg_catalog.pg_proc other
          where other.pronamespace = rpc.pronamespace and other.proname = rpc.proname and other.oid <> rpc.oid)
    )
  )`;
}

/** Check the balance claims, observation receipts, setup and connection reader without invoking them. */
export function balanceCoverageGuard(migrationDigest) {
  return `
  exists (select 1 from supabase_migrations.schema_migrations where version = '20261225084000')
  and ${plaidPermissionGuard(migrationDigest)}
  and exists (select 1 from supabase_migrations.schema_migrations where version = '20261225134000')
  and (split_part(public.mintea_release_version(), '@', 1) < '${costRelease}' or ${costApplied})
  and (split_part(public.mintea_release_version(), '@', 1) < '${cachedCoverageRelease}' or ${cachedCoverageApplied})
  and (split_part(public.mintea_release_version(), '@', 1) < '${incompleteCoverageRelease}' or ${incompleteCoverageApplied})
  and (split_part(public.mintea_release_version(), '@', 1) < '${privatePlaidItemsRelease}' or ${privatePlaidItemsApplied})
  and (split_part(public.mintea_release_version(), '@', 1) < '${manualRefreshRelease}' or ${manualRefreshApplied})
  and (split_part(public.mintea_release_version(), '@', 1) < '${initialHistoryRelease}' or ${initialHistoryApplied})
  and (split_part(public.mintea_release_version(), '@', 1) < '${automationRelease}' or ${automationApplied})
  and (not ${automationApplied} or (
    ${verifyFunctions([...automationWriters, ...internalAutomationWriters], migrationDigest)}
    and ${automationPolicyGuard(migrationDigest)}
  ))
  and (not ${initialHistoryApplied} or ${verifyFunctions(initialHistoryFunctions, migrationDigest)})
  and (not ${manualRefreshApplied} or (
    ${verifyFunctions(manualRefreshFunctions, migrationDigest)} and ${manualRefreshTableGuard}
  ))
  and ${verifyFunctions(observationFunctions, migrationDigest)}
  and (not ${cachedCoverageApplied} or ${verifyFunctions([cachedReceiptFunction], migrationDigest)})
  and exists (
    select 1 from pg_catalog.pg_class item
    join pg_catalog.pg_attribute coverage on coverage.attrelid = item.oid
    where item.oid = to_regclass('public.plaid_items')
      and item.relkind = 'r' and item.relpersistence = 'p' and item.relrowsecurity and not item.relforcerowsecurity
      and (not ${privatePlaidItemsApplied} or not has_any_column_privilege('anon', item.oid, 'SELECT'))
      and coverage.attname = 'last_balance_observation_expected_count' and coverage.atttypid = 'integer'::regtype
      and coverage.attnum > 0 and not coverage.attisdropped and not coverage.attnotnull and not coverage.atthasdef
      and coverage.attidentity = '' and coverage.attgenerated = ''
      and (split_part(public.mintea_release_version(), '@', 1) < '${automationRelease}' or ${automationApplied})
  and (not ${automationApplied} or (
    ${verifyFunctions([...automationWriters, ...internalAutomationWriters], migrationDigest)}
    and ${automationPolicyGuard(migrationDigest)}
  ))
  and (not ${initialHistoryApplied} or exists (
        select 1 from pg_catalog.pg_attribute history
        join pg_catalog.pg_attrdef initial on initial.adrelid = history.attrelid and initial.adnum = history.attnum
        where history.attrelid = item.oid and history.attname = 'initial_history_complete'
          and history.atttypid = 'boolean'::regtype and history.attnum > 0 and not history.attisdropped and history.attnotnull
          and history.attidentity = '' and history.attgenerated = ''
          and pg_get_expr(initial.adbin, initial.adrelid) = 'false'
          and not has_column_privilege('anon', item.oid, history.attnum, 'SELECT, INSERT, UPDATE')
          and not has_column_privilege('authenticated', item.oid, history.attnum, 'INSERT, UPDATE')
      ))
      and (not ${incompleteCoverageApplied} or exists (
        select 1 from pg_catalog.pg_attribute advisory
        join pg_catalog.pg_attrdef initial on initial.adrelid = advisory.attrelid and initial.adnum = advisory.attnum
        where advisory.attrelid = item.oid and advisory.attname = 'cached_balance_incomplete'
          and advisory.atttypid = 'boolean'::regtype and advisory.attnum > 0
          and not advisory.attisdropped and advisory.attnotnull
          and advisory.attidentity = '' and advisory.attgenerated = ''
          and pg_get_expr(initial.adbin, initial.adrelid) = 'false'
          and not has_column_privilege('anon', item.oid, advisory.attnum, 'SELECT, INSERT, UPDATE')
          and not has_column_privilege('authenticated', item.oid, advisory.attnum, 'INSERT, UPDATE')
      ))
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

const manualRefreshTableGuard = `exists (
  select 1 from pg_catalog.pg_class requests
  join pg_catalog.pg_attribute item on item.attrelid = requests.oid and item.attname = 'item_id'
  where requests.oid = to_regclass('mintea_plaid_refresh.requests')
    and requests.relkind = 'r' and requests.relpersistence = 'p' and requests.relrowsecurity and not requests.relforcerowsecurity
    and not exists (select 1 from pg_catalog.pg_policy policy where policy.polrelid = requests.oid)
    and not exists (select 1 from pg_catalog.pg_trigger trigger where trigger.tgrelid = requests.oid and not trigger.tgisinternal)
    and not exists (
      select 1 from (values ('anon'), ('authenticated'), ('service_role')) as api(role)
      where has_schema_privilege(api.role, requests.relnamespace, 'USAGE, CREATE')
        or has_table_privilege(api.role, requests.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
        or has_any_column_privilege(api.role, requests.oid, 'SELECT, INSERT, UPDATE, REFERENCES')
    )
    and exists (
      select 1 from pg_catalog.pg_constraint key where key.conrelid = requests.oid and key.contype = 'p'
        and key.convalidated and not key.condeferrable and key.conkey = array[item.attnum]
    )
    and exists (
      select 1 from pg_catalog.pg_constraint reference
      join pg_catalog.pg_attribute target on target.attrelid = reference.confrelid and target.attname = 'id'
      where reference.conrelid = requests.oid and reference.confrelid = 'public.plaid_items'::regclass
        and reference.contype = 'f' and reference.convalidated and not reference.condeferrable and reference.confdeltype = 'c'
        and reference.conkey = array[item.attnum] and reference.confkey = array[target.attnum]
    )
    and not exists (
      select 1 from (values ('item_id', 'uuid'::regtype, true), ('lease_id', 'uuid'::regtype, false),
        ('expires_at', 'timestamptz'::regtype, true), ('reconnect', 'boolean'::regtype, true),
        ('succeeded', 'boolean'::regtype, false)) as expected(name, type, required)
      where not exists (
        select 1 from pg_catalog.pg_attribute field where field.attrelid = requests.oid and field.attname = expected.name
          and field.atttypid = expected.type and field.attnum > 0 and not field.attisdropped
          and field.attnotnull = expected.required and not field.atthasdef and field.attidentity = '' and field.attgenerated = ''
      )
    )
    and exists (
      select 1 from pg_catalog.pg_constraint invariant
      where invariant.conrelid = requests.oid and invariant.contype = 'c' and invariant.convalidated
        and regexp_replace(pg_get_expr(invariant.conbin, invariant.conrelid), '[()[:space:]]', '', 'g')
          = 'lease_idISNULL=succeededISNOTNULL'
    )
)`;

/** Keep operators' policy and counters private; verify the paid reservation path without using it. */
export function plaidBalanceCostGuard(migrationDigest) {
  return `
  ${costApplied}
  and split_part(public.mintea_release_version(), '@', 1) >= '${costRelease}'
  and ${verifyFunctions(productionFunctions, migrationDigest)}
  and ${monthlyUsageGuard(costSchema)}`;
}

export function propertyEstimateGuard(migrationDigest) {
  const functions = [
    ['claim_rentcast_estimate', propertyEstimateRelease + '_limit_property_estimates.sql', [
      ['p_owner_id', 'uuid'], ['p_household_id', 'uuid'], ['p_session_id', 'uuid'], ['p_aal', 'text'],
      ['p_mode', 'text'], ['p_account_id', 'uuid'], ['p_expected_updated_at', 'timestamptz'],
    ], [['status', 'text'], ['expires_at', 'timestamptz']]],
  ];
  return `
  exists (select 1 from supabase_migrations.schema_migrations where version = '${propertyEstimateRelease}')
  and split_part(public.mintea_release_version(), '@', 1) >= '${propertyEstimateRelease}'
  and ${verifyFunctions(functions, migrationDigest)}
  and ${monthlyUsageGuard('mintea_property_estimates')}
  and ${monthlyPropertyConsentGuard(migrationDigest)}
  and exists (
    select 1 from pg_catalog.pg_class requests
    join pg_catalog.pg_attribute account on account.attrelid = requests.oid and account.attname = 'account_id'
    join pg_catalog.pg_attribute expiry on expiry.attrelid = requests.oid and expiry.attname = 'expires_at'
    where requests.oid = to_regclass('mintea_property_estimates.active_property_requests')
      and requests.relkind = 'r' and requests.relpersistence = 'p' and requests.relrowsecurity and not requests.relforcerowsecurity
      and account.atttypid = 'uuid'::regtype and account.attnotnull and not account.attisdropped
      and expiry.atttypid = 'timestamptz'::regtype and expiry.attnotnull and not expiry.attisdropped
      and expiry.attgenerated = ''
      and exists (select 1 from pg_catalog.pg_constraint key where key.conrelid = requests.oid and key.convalidated
        and key.contype = 'p' and not key.condeferrable and key.conkey = array[account.attnum])
      and exists (select 1 from pg_catalog.pg_constraint reference
        join pg_catalog.pg_attribute target on target.attrelid = reference.confrelid and target.attname = 'id'
        where reference.conrelid = requests.oid and reference.convalidated and reference.contype = 'f'
          and reference.confrelid = 'public.accounts'::regclass and reference.confdeltype = 'c'
          and reference.conkey = array[account.attnum] and reference.confkey = array[target.attnum])
      and not exists (select 1 from pg_catalog.pg_policy policy where policy.polrelid = requests.oid)
      and not exists (select 1 from pg_catalog.pg_trigger trigger where trigger.tgrelid = requests.oid and not trigger.tgisinternal)
      and not exists (
        select 1 from (values ('anon'), ('authenticated'), ('service_role')) api(role)
        where has_table_privilege(api.role, requests.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
          or has_any_column_privilege(api.role, requests.oid, 'SELECT, INSERT, UPDATE, REFERENCES')
      )
  )`;
}

// Provider counters stay separate. Verify their common catalog shape without
// reading any household data, policy settings, or current usage.
function monthlyUsageGuard(costSchema) {
  return `exists (
    select 1 from pg_catalog.pg_namespace private_schema
    where private_schema.nspname = '${costSchema}'
      and not exists (
        select 1 from (values ('anon'), ('authenticated'), ('service_role')) api(role)
        where has_schema_privilege(api.role, private_schema.oid, 'USAGE, CREATE')
      )
  )
  and 3 = (
    select count(*) from (values
      ('${costSchema}.policy', array['singleton'], array['singleton', 'household_monthly_limit>0',
        'service_monthly_limit>0', 'household_monthly_limit<=service_monthly_limit']),
      ('${costSchema}.service_usage', array['month_start'], array['requests>0']),
      ('${costSchema}.household_usage', array['month_start', 'household_id'], array['requests>0'])
    ) as expected(relation, key_columns, checks)
    join pg_catalog.pg_class relation on relation.oid = to_regclass(expected.relation)
    where relation.relkind = 'r' and relation.relpersistence = 'p' and relation.relrowsecurity and not relation.relforcerowsecurity
      and exists (
        select 1 from pg_catalog.pg_constraint key
        where key.conrelid = relation.oid and key.contype = 'p' and key.convalidated and not key.condeferrable
          and array(
            select column_attribute.attname::text
            from unnest(key.conkey) with ordinality columns(attnum, position)
            join pg_catalog.pg_attribute column_attribute on column_attribute.attrelid = relation.oid
              and column_attribute.attnum = columns.attnum and not column_attribute.attisdropped
            order by columns.position
          ) = expected.key_columns
      )
      and not exists (select 1 from pg_catalog.pg_policy policy where policy.polrelid = relation.oid)
      and not exists (select 1 from pg_catalog.pg_trigger trigger where trigger.tgrelid = relation.oid and not trigger.tgisinternal)
      and not exists (
        select 1 from unnest(expected.checks) required(expression)
        where not exists (
          select 1 from pg_catalog.pg_constraint invariant
          where invariant.conrelid = relation.oid and invariant.contype = 'c' and invariant.convalidated
            and regexp_replace(pg_get_expr(invariant.conbin, invariant.conrelid), '[()[:space:]]', '', 'g') = required.expression
        )
      )
      and not exists (
        select 1 from (values ('anon'), ('authenticated'), ('service_role')) api(role)
        where has_table_privilege(api.role, relation.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
          or has_any_column_privilege(api.role, relation.oid, 'SELECT, INSERT, UPDATE, REFERENCES')
      )
  )
  and not exists (
    select 1 from (values
      ('${costSchema}.policy', 'singleton', 'boolean'::regtype, true),
      ('${costSchema}.policy', 'household_monthly_limit', 'integer'::regtype, false),
      ('${costSchema}.policy', 'service_monthly_limit', 'integer'::regtype, false),
      ('${costSchema}.service_usage', 'month_start', 'date'::regtype, true),
      ('${costSchema}.service_usage', 'requests', 'integer'::regtype, true),
      ('${costSchema}.household_usage', 'month_start', 'date'::regtype, true),
      ('${costSchema}.household_usage', 'household_id', 'uuid'::regtype, true),
      ('${costSchema}.household_usage', 'requests', 'integer'::regtype, true)
    ) as expected(relation, name, type, required)
    where not exists (
      select 1 from pg_catalog.pg_attribute attribute
      where attribute.attrelid = to_regclass(expected.relation) and attribute.attname = expected.name
        and attribute.attnum > 0 and not attribute.attisdropped and attribute.atttypid = expected.type
        and attribute.attnotnull = expected.required and attribute.attgenerated = '' and attribute.attidentity = ''
    )
  )
  and exists (
    select 1 from pg_catalog.pg_attribute enabled
    join pg_catalog.pg_attrdef initial on initial.adrelid = enabled.attrelid and initial.adnum = enabled.attnum
    where enabled.attrelid = to_regclass('${costSchema}.policy') and enabled.attname = 'enabled'
      and enabled.atttypid = 'boolean'::regtype and enabled.attnotnull and not enabled.attisdropped
      and pg_get_expr(initial.adbin, initial.adrelid) = 'false'
  )`;
}
