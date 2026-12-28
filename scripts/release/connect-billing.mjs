export const connectBillingRelease = '20261228010000';
export const connectBillingMigration = `${connectBillingRelease}_connect_billing_boundary.sql`;
const applied = `exists (select 1 from supabase_migrations.schema_migrations where version = '${connectBillingRelease}')`;
const closureRelease = '20261228040000';
const closureMigration = `${closureRelease}_reconcile_connect_departures.sql`;
const closureApplied = `exists (select 1 from supabase_migrations.schema_migrations where version = '${closureRelease}')`;
const storeRetirementsRelease = '20261228062000';
const storeRetirementsMigration = `${storeRetirementsRelease}_confirm_connect_store_retirements.sql`;
const storeRetirementsApplied = `exists (select 1 from supabase_migrations.schema_migrations where version = '${storeRetirementsRelease}')`;
const scope = [['p_user_id', 'uuid'], ['p_household_id', 'uuid'], ['p_session_id', 'uuid'], ['p_aal', 'text']];
const source = ['p_source', 'text'];
const functions = [
  ['read_connect_billing', scope, [
    ['status', 'text'], ['checkout_available', 'boolean'], ['is_billing_owner', 'boolean'],
    ['purchase_source', 'text'], ['cadence', 'text'], ['coverage_ends_at', 'timestamptz'], ['provider_open', 'boolean'],
  ]],
  ['begin_connect_checkout', [...scope, source, ['p_cadence', 'text'], ['p_model', 'text']], [
    ['billing_subject', 'uuid'], ['checkout_id', 'uuid'], ['expires_at', 'timestamptz'],
  ]],
  ['release_connect_checkout', [...scope, ['p_checkout_id', 'uuid']], 'boolean'],
  ['read_connect_billing_owner', [...scope, source], [['billing_subject', 'uuid'], ['source_reference', 'text']]],
  ['read_connect_pending_checkout', scope, [['billing_subject', 'uuid'], ['checkout_id', 'uuid'], ['source', 'text'],
    ['cadence', 'text'], ['expires_at', 'timestamptz'], ['stripe_session', 'text'], ['can_resume', 'boolean']]],
  ['record_connect_stripe_session', [['p_billing_subject', 'uuid'], ['p_checkout_id', 'uuid'],
    ['p_stripe_session', 'text'], ['p_expired', 'boolean']], 'boolean'],
  ['reserve_connect_billing_request', [...scope, ['p_action', 'text']], 'boolean'],
  ['connect_sales_funded', [...scope, ['p_model', 'text']], 'boolean'],
  ['begin_connect_restore', [...scope, source], [['billing_subject', 'uuid'], ['restore_id', 'uuid'], ['expires_at', 'timestamptz']]],
  ['apply_verified_connect_event', [source, ['p_environment', 'text'], ['p_event_id', 'text'], ['p_lineage', 'text'],
    ['p_billing_subject', 'uuid'], ['p_checkout_id', 'uuid'], ['p_restore_id', 'uuid'], ['p_cadence', 'text'],
    ['p_status', 'text'], ['p_purchased_at', 'timestamptz'], ['p_verified_at', 'timestamptz'],
    ['p_paid_through', 'timestamptz'], ['p_grace_through', 'timestamptz'], ['p_provider_closed', 'boolean'], ['p_stripe_term', 'jsonb'],
    ['p_store_period_start', 'timestamptz'], ['p_store_evidence', 'jsonb']], 'boolean'],
  ['resolve_reviewed_store_transition', [['p_checkout', 'uuid'], ['p_cadence', 'text'],
    ['p_boundary', 'timestamptz'], ['p_review_digest', 'text']], 'boolean', 'mintea_billing'],
  ['coverage_ends_at', [['p_household_id', 'uuid']], 'timestamptz', 'mintea_billing'],
  ['bank_automation_ends_at', [['p_household_id', 'uuid'], ['p_item_id', 'uuid']], 'timestamptz', 'mintea_billing'],
  ['is_managed', [['p_household_id', 'uuid']], 'boolean', 'mintea_billing', 's'],
  ['checkout_available', [['p_household_id', 'uuid']], 'boolean', 'mintea_billing'],
  ['opening_is_funded', [['p_household_id', 'uuid']], 'boolean', 'mintea_billing'],
  ['bank_checkout_ready', [['p_household_id', 'uuid']], 'boolean', 'mintea_billing'],
  ['current_membership', scope, 'public.household_members', 'mintea_billing'],
  ['subscription_end', [['p_status', 'text'], ['p_paid_through', 'timestamptz'], ['p_grace_through', 'timestamptz']],
    'timestamptz', 'mintea_billing', 'i'],
  ['keep_subject', [], 'trigger', 'mintea_billing'],
  ['keep_policy', [], 'trigger', 'mintea_billing'],
  ['capture_legacy_automation_items', [], 'trigger', 'mintea_billing'],
  ['keep_budget', [], 'trigger', 'mintea_billing'],
];
const closures = [
  ['queue_departure', [['p_subject', 'uuid'], ['p_token', 'uuid']], 'void', 'mintea_billing'],
  ['observe_departure', [], 'trigger', 'mintea_billing'],
  ['closure_sales_ready', [], 'boolean', 'mintea_billing'],
  ['renewal_review_scope', [], 'text', 'mintea_billing', 's'],
  ['current_sales_review', [], 'text', 'mintea_billing'],
  ['carryable_checkout', [['c', 'mintea_billing.checkouts']], 'boolean', 'mintea_billing', 's'],
  ['renewal_sales_ready', [], 'boolean', 'mintea_billing'],
  ['close_departure', [['p_checkout', 'uuid'], ['p_review_digest', 'text']], 'void', 'mintea_billing'],
  ['resolve_reviewed_checkout', [['p_checkout', 'uuid'], ['p_review_digest', 'text']], 'boolean', 'mintea_billing'],
  ['connect_closure_work', [['p_action', 'text'], ['p_lease', 'uuid']], 'jsonb'],
];
const array = (values, type) => `array[${values.map(value => `'${value}'`).join(',')}]::${type}[]`;

export function connectBillingGuard(migrationDigest) {
  const expected = [...functions, ...closures].map(([name, inputs, result, schema = 'public', volatility = 'v']) => {
    const outputs = Array.isArray(result) ? result : [];
    const params = [...inputs, ...outputs];
    const signature = `${schema}.${name}(${inputs.map(([, type]) => type).join(',')})`;
    const later = closures.some(([key]) => key === name);
    return `('${signature}', '${outputs.length ? 'record' : result}'::regtype, ${schema === 'public'},
      ${schema === 'public' || name === 'observe_departure'}, ${later}, ${outputs.length > 0}, '${volatility}',
      ${name === 'apply_verified_connect_event' ? 3 : 0},
      '${migrationDigest(later ? closureMigration : connectBillingMigration, name, schema)}',
      ${inputs.length ? array(params.map(([key]) => key), 'text') : 'null::text[]'},
      ${outputs.length ? array(params.map(([, type]) => type), 'regtype') : 'null::regtype[]'},
      ${outputs.length ? array(params.map((_, index) => index < inputs.length ? 'i' : 't'), 'pg_catalog."char"') :
        'null::pg_catalog."char"[]'})`;
  }).join(',\n      ');
  return `
    (split_part(public.mintea_release_version(), '@', 1) < '${connectBillingRelease}' or ${applied})
    and (split_part(public.mintea_release_version(), '@', 1) < '${closureRelease}' or ${closureApplied})
    and (split_part(public.mintea_release_version(), '@', 1) < '${storeRetirementsRelease}' or ${storeRetirementsApplied})
    and (not ${storeRetirementsApplied} or exists (
      select 1 from pg_catalog.pg_proc p
        join pg_catalog.pg_language l on l.oid = p.prolang
      where p.oid = to_regprocedure('public.connect_store_retirements_confirmed(uuid,text,text,text,text[])')
        and p.prokind = 'f' and l.lanname = 'sql' and p.provolatile = 's'
        and p.proowner = (select n.nspowner from pg_catalog.pg_namespace n where n.nspname = 'mintea_billing')
        and p.prorettype = 'boolean'::regtype and not p.proretset and p.prosecdef
        and p.proconfig = array['search_path=""'] and p.pronargdefaults = 0 and p.provariadic = 0
        and p.proargmodes is null and not p.proisstrict and not p.proleakproof
        and p.proargnames = array['p_billing_subject','p_source','p_app','p_lineage','p_predecessors']
        and encode(sha256(convert_to(replace(p.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex')
          = '${migrationDigest(storeRetirementsMigration, 'connect_store_retirements_confirmed')}'
        and has_function_privilege('service_role', p.oid, 'EXECUTE')
        and not has_function_privilege('anon', p.oid, 'EXECUTE')
        and not has_function_privilege('authenticated', p.oid, 'EXECUTE')
        and not exists (select 1 from pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) acl
          where acl.grantee <> p.proowner and acl.privilege_type = 'EXECUTE'
            and (acl.is_grantable or acl.grantee <> 'service_role'::regrole::oid))
        and not exists (select 1 from pg_catalog.pg_proc other
          where other.pronamespace = p.pronamespace and other.proname = p.proname and other.oid <> p.oid)
    ))
    and (not ${applied} or (
      exists (
        select 1 from pg_catalog.pg_namespace n where n.nspname = 'mintea_billing'
          and not exists (select 1 from (values ('anon'), ('authenticated'), ('service_role')) client(role)
            where has_schema_privilege(client.role, n.oid, 'USAGE,CREATE'))
          and not exists (select 1 from (values ('policy'), ('legacy_automation_items'), ('budget'), ('opening_windows'), ('pacing'), ('subjects'), ('checkouts'),
            ('restores'), ('subscriptions'), ('retired_store_lineages'), ('events'), ('departures'), ('monitor')) expected(name)
              where (expected.name not in ('departures','monitor') or ${closureApplied}) and not exists (
              select 1 from pg_catalog.pg_class r where r.relnamespace = n.oid and r.relname = expected.name
                and r.relkind = 'r' and r.relrowsecurity and r.relowner = n.nspowner
                and not exists (select 1 from pg_catalog.pg_policy p where p.polrelid = r.oid)
                and not exists (select 1 from (values ('anon'), ('authenticated'), ('service_role')) client(role)
                  where has_table_privilege(client.role, r.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
                    or has_any_column_privilege(client.role, r.oid, 'SELECT,INSERT,UPDATE,REFERENCES'))))
      )
      and exists (select 1 from pg_catalog.pg_attribute field
        where field.attrelid = to_regclass('mintea_billing.policy') and field.attname = 'legacy_automation_through'
          and field.atttypid = 'timestamptz'::regtype and field.attnum > 0 and not field.attisdropped)
      and exists (select 1 from pg_catalog.pg_attribute field
        where field.attrelid = to_regclass('mintea_billing.subscriptions') and field.attname = 'stripe_payment_term'
          and field.atttypid = 'jsonb'::regtype and field.attnum > 0 and not field.attisdropped)
      and exists (select 1 from pg_catalog.pg_attribute field
        where field.attrelid = to_regclass('mintea_billing.subscriptions') and field.attname = 'store_period_end'
          and field.atttypid = 'timestamptz'::regtype and field.attnum > 0 and not field.attisdropped)
      and not exists (select 1 from (values ('store_app', 'text'), ('store_transaction', 'text'),
          ('store_signal', 'text'), ('store_signal_transaction', 'text'), ('store_next_cadence', 'text'),
          ('store_transition_review', 'jsonb'),
          ('store_period_start', 'timestamptz'), ('store_signal_at', 'timestamptz'), ('store_service_end', 'timestamptz'))
        field(name, type) where not exists (select 1 from pg_catalog.pg_attribute column_info
          where column_info.attrelid = to_regclass('mintea_billing.subscriptions') and column_info.attname = field.name
            and column_info.atttypid = to_regtype(field.type) and column_info.attnum > 0 and not column_info.attisdropped))
      and to_regprocedure('public.begin_connect_checkout(uuid,uuid,uuid,text,text,text)') is null
      and not exists (select 1 from (values ${expected})
        expected(signature, return_type, worker, definer, later, returns_table, volatility, defaults, digest, names, types, modes)
        where (not expected.later or ${closureApplied}) and not exists (select 1 from pg_catalog.pg_proc p
          where p.oid = to_regprocedure(expected.signature) and p.prokind = 'f'
            and p.proowner = (select n.nspowner from pg_catalog.pg_namespace n where n.nspname = 'mintea_billing')
            and p.prorettype = expected.return_type and p.proretset = expected.returns_table
            and p.provolatile::text = expected.volatility and p.prosecdef = expected.definer
            and p.proconfig = array['search_path=""'] and p.pronargdefaults = expected.defaults
            and (expected.defaults = 0 or pg_get_expr(p.proargdefaults, 0) = 'NULL::jsonb, NULL::timestamp with time zone, NULL::jsonb') and p.provariadic = 0 and not p.proisstrict
            and p.proargnames is not distinct from expected.names and p.proallargtypes::regtype[] is not distinct from expected.types
            and p.proargmodes is not distinct from expected.modes
            and encode(sha256(convert_to(replace(p.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') = expected.digest
            and not exists (select 1 from (values ('anon'), ('authenticated'), ('service_role')) client(role)
              where has_function_privilege(client.role, p.oid, 'EXECUTE') <> (expected.worker and client.role = 'service_role')
                or has_function_privilege(client.role, p.oid, 'EXECUTE WITH GRANT OPTION'))))
      and not exists (select 1 from (values
          ('mintea_billing.subjects', 'connect_before_billing_detach', 'mintea_billing.observe_departure()', 19),
          ('public.household_members', 'connect_before_family_departure', 'mintea_billing.observe_departure()', 27),
          ('mintea_billing.subjects', 'connect_keep_billing_subject', 'mintea_billing.keep_subject()', 19),
          ('mintea_billing.policy', 'connect_keep_billing_policy', 'mintea_billing.keep_policy()', 31),
          ('mintea_billing.policy', 'connect_keep_billing_policy_on_truncate', 'mintea_billing.keep_policy()', 34),
          ('mintea_billing.policy', 'connect_capture_legacy_automation', 'mintea_billing.capture_legacy_automation_items()', 5),
          ('mintea_billing.budget', 'connect_keep_billing_budget', 'mintea_billing.keep_budget()', 27),
          ('mintea_billing.budget', 'connect_keep_billing_budget_on_truncate', 'mintea_billing.keep_budget()', 34)
        ) expected(relation, name, handler, trigger_type)
        where (expected.name not like 'connect_before_%' or ${closureApplied}) and not exists (
          select 1 from pg_catalog.pg_trigger t where t.tgrelid = to_regclass(expected.relation)
            and t.tgname = expected.name and t.tgfoid = to_regprocedure(expected.handler)
            and t.tgtype = expected.trigger_type and t.tgenabled in ('O','A')
            and not t.tgisinternal and t.tgqual is null and t.tgnargs = 0 and t.tgattr = ''::int2vector
            and t.tgconstraint = 0 and not t.tgdeferrable and not t.tginitdeferred
            and t.tgoldtable is null and t.tgnewtable is null
      ))
    ))
  `;
}
