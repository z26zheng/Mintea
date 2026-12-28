import { privacyDigest } from './privacy-guards.mjs';

const release = '20261228030000';
export { release as connectBalanceRelease };
const migration = `${release}_connect_current_balance.sql`;
const applied = `exists (select 1 from supabase_migrations.schema_migrations where version = '${release}')`;
const scope = [['p_user_id', 'uuid'], ['p_household_id', 'uuid'], ['p_session_id', 'uuid'], ['p_aal', 'text']];
const request = [['p_item_id', 'uuid'], ['p_request_id', 'uuid']];
const status = [['status', 'text'], ['resets_at', 'timestamptz'], ['retry_at', 'timestamptz']];
const receipt = [...status, ['observed_at', 'timestamptz']];
const quota = [...status, ['attempts_remaining', 'integer']];
const privateTable = 'mintea_connect_balance.attempts';
const functions = [
  ['read_connect_balance_quota', scope, quota],
  ['read_connect_balance', [...scope, ...request], receipt],
  ['begin_connect_balance', [...scope, ...request, ['p_expected_resets_at', 'timestamptz']],
    [...receipt, ['lease_id', 'uuid'], ['access_token', 'text'], ['dispatch_window_ms', 'integer']]],
  ['finish_connect_balance', [...scope, ...request, ['p_lease_id', 'uuid'], ['p_outcome', 'text'], ['p_accounts', 'jsonb']], receipt],
  ['month_start', [['p_time', 'timestamptz']], 'date', 'i'],
  ['month_end', [['p_month', 'date']], 'timestamptz', 'i'],
  ['item_is_eligible', [['p_item', 'public.plaid_items']], 'boolean', 's'],
  ['receipt', [['p_attempt', privateTable], ['p_now', 'timestamptz']], receipt, 's'],
  ['quota', [['p_household_id', 'uuid'], ['p_now', 'timestamptz']], quota, 'v'],
  ['inspect', [['p_user_id', 'uuid'], ['p_household_id', 'uuid'], ['p_membership_token', 'uuid'],
    ...request, ['p_expected_resets_at', 'timestamptz']], receipt, 'v'],
];
const strings = fields => fields.map(field => `'${field}'`).join(',');

export function connectBalanceGuard(migrationDigest) {
  const signatures = functions.map(([name, inputs, result, volatility]) => {
    const schema = volatility ? 'mintea_connect_balance' : 'public';
    const outputs = Array.isArray(result) ? result : [];
    const signature = `${schema}.${name}(${inputs.map(([, type]) => type).join(',')})`;
    const fields = [...inputs, ...outputs];
    const names = `array[${strings(fields.map(([field]) => field))}]::text[]`;
    const types = outputs.length ? `array[${fields.map(([, type]) => `to_regtype('${type}')`).join(',')}]::regtype[]` : 'null::regtype[]';
    const modes = outputs.length ? `array[${strings(fields.map((_, index) => index < inputs.length ? 'i' : 't'))}]::"char"[]` : 'null::"char"[]';
    const digest = privacyDigest(migrationDigest, schema, name, `'${migrationDigest(migration, name, schema)}'`);
    return `('${signature}', to_regtype('${outputs.length ? 'record' : result}'), ${!volatility},
      ${outputs.length > 0}, '${volatility ?? 'v'}', ${digest}, ${names}, ${types}, ${modes})`;
  }).join(',\n      ');
  return `
    (split_part(public.mintea_release_version(), '@', 1) < '${release}' or ${applied})
    and (not ${applied} or (
      exists (select 1 from pg_namespace n join pg_class r on r.relnamespace = n.oid
        where n.nspname = 'mintea_connect_balance' and r.relname = 'attempts' and r.relkind = 'r'
          and r.relrowsecurity and r.relowner = n.nspowner
          and not exists (select 1 from pg_policy p where p.polrelid = r.oid)
          and not exists (select 1 from (values ('anon'), ('authenticated'), ('service_role')) client(role)
            where has_schema_privilege(client.role, n.oid, 'USAGE,CREATE')
              or has_table_privilege(client.role, r.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
              or has_any_column_privilege(client.role, r.oid, 'SELECT,INSERT,UPDATE,REFERENCES'))
          and exists (select 1 from pg_index i where i.indrelid = r.oid
            and i.indexrelid = to_regclass('mintea_connect_balance.connect_balance_one_completed_month')
            and i.indisunique and i.indisvalid and i.indisready and i.indislive and i.indimmediate
            and i.indnkeyatts = 2 and i.indnatts = 2 and i.indexprs is null
            and pg_get_indexdef(i.indexrelid, 1, true) = 'household_id'
            and pg_get_indexdef(i.indexrelid, 2, true) = 'month_start'
            and pg_get_expr(i.indpred, r.oid) = '(state = ''completed''::text)')
          and exists (select 1 from pg_constraint c where c.conrelid = r.oid and c.contype = 'u'
            and pg_get_constraintdef(c.oid) = 'UNIQUE (household_id, month_start, attempt_number)')
          and exists (select 1 from pg_constraint c where c.conrelid = r.oid and c.contype = 'c' and c.convalidated
            and pg_get_constraintdef(c.oid) = 'CHECK (((attempt_number >= 1) AND (attempt_number <= 2)))')
      )
      and not exists (select 1 from (values ${signatures})
        expected(signature, return_type, worker, returns_table, volatility, digest, names, types, modes)
        where not exists (select 1 from pg_proc p
          where p.oid = to_regprocedure(expected.signature) and p.prokind = 'f'
            and p.proowner = (select n.nspowner from pg_namespace n where n.nspname = 'mintea_connect_balance')
            and p.prorettype = expected.return_type and p.proretset = expected.returns_table
            and p.provolatile::text = expected.volatility and p.prosecdef = expected.worker
            and p.proconfig = array['search_path=""'] and p.pronargdefaults = 0 and p.provariadic = 0 and not p.proisstrict
            and p.proargnames is not distinct from expected.names and p.proallargtypes::regtype[] is not distinct from expected.types
            and p.proargmodes is not distinct from expected.modes
            and encode(sha256(convert_to(replace(p.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') = expected.digest
            and not exists (select 1 from (values ('anon'), ('authenticated'), ('service_role')) client(role)
              where has_function_privilege(client.role, p.oid, 'EXECUTE') <> (expected.worker and client.role = 'service_role')
                or has_function_privilege(client.role, p.oid, 'EXECUTE WITH GRANT OPTION'))))
    ))
  `;
}
