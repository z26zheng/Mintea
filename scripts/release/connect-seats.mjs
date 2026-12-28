import { privacyDigest } from './privacy-guards.mjs';

export const connectSeatsRelease = '20261227170000';
export const connectSeatsMigration = `${connectSeatsRelease}_guard_connect_pilot_seats.sql`;
export const connectSeatsApplied = `exists (select 1 from supabase_migrations.schema_migrations where version = '${connectSeatsRelease}')`;
export const linkPreviewRelease = '20261227190000';
const linkPreviewMigration = `${linkPreviewRelease}_preview_plaid_pilot_availability.sql`;
export const linkPreviewApplied = `exists (select 1 from supabase_migrations.schema_migrations where version = '${linkPreviewRelease}')`;
export const paidConnectRelease = '20261228020000';
const paidConnectMigration = `${paidConnectRelease}_guard_paid_plaid_connect.sql`;
export const paidConnectApplied = `exists (select 1 from supabase_migrations.schema_migrations where version = '${paidConnectRelease}')`;

// Verify the installed guard without reading household policy or spending a slot.
export function connectSeatsGuard(migrationDigest) {
  const schema = 'mintea_connect';
  const apiRoles = `(values ('anon'::regrole), ('authenticated'::regrole), ('service_role'::regrole)) api(role)`;
  // PostgREST dispatches by input name. Workers decode named table columns.
  // Neither the regprocedure identity nor a function-body digest covers those.
  const scope = ['p_owner_id', 'p_household_id', 'p_session_id', 'p_aal'];
  const exchangeScope = ['p_owner_id', 'p_household_id', 'p_fingerprint', 'p_environment', 'p_session_id', 'p_aal'];
  const linkResult = { admitted: 'boolean', dispatch_budget_ms: 'bigint', reservation_id: 'uuid' };
  const exchangeResult = { phase: 'text', claim_id: 'uuid', dispatch_budget_ms: 'bigint' };
  const availabilityResult = { availability: 'text', period_ends_at: 'timestamptz' };
  const rpc = {
    register_plaid_pilot_link: { args: ['p_reservation_id', 'p_link_fingerprint', 'p_expires_at', ...scope] },
    confirm_plaid_pilot_link: { args: ['p_link_fingerprint', 'p_public_fingerprint'] },
    claim_plaid_pilot_link_v2: { args: scope, columns: linkResult },
    claim_plaid_pilot_exchange_v2: { args: exchangeScope, columns: exchangeResult },
    read_plaid_pilot_availability_v1: { args: scope, columns: availabilityResult },
    claim_plaid_live_link_v3: { args: [...scope, 'p_allow_pilot'], columns: linkResult },
    claim_plaid_live_exchange_v3: { args: [...exchangeScope, 'p_allow_pilot'], columns: exchangeResult },
    read_plaid_live_availability_v3: { args: [...scope, 'p_allow_pilot'], columns: availabilityResult },
    read_plaid_automation_budget_v1: { args: ['p_item_id', 'p_household_id'] },
  };
  function metadata(namespace, name, inputs) {
    if (namespace !== 'public') return 'null::text[], null::regtype[], null::pg_catalog."char"[]';
    const { args, columns } = rpc[name];
    const array = (values, type) => "array['" + values.join("', '") + "']::" + type + '[]';
    if (!columns) return array(args, 'text') + ', null::regtype[], null::pg_catalog."char"[]';
    const names = [...args, ...Object.keys(columns)];
    const types = [...inputs.split(','), ...Object.values(columns)];
    const modes = names.map((_, index) => index < args.length ? 'i' : 't');
    return [array(names, 'text'), array(types, 'regtype'), array(modes, 'pg_catalog."char"')].join(', ');
  }
  const functions = [
    [schema, 'keep_policy', '', 'trigger', 'plpgsql', 'v'],
    [schema, 'keep_provider_window', '', 'trigger', 'plpgsql', 'v'],
    [schema, 'inventory_slots', 'uuid,timestamptz', 'bigint', 'sql', 's'],
    [schema, 'keep_start', '', 'trigger', 'plpgsql', 'v'],
    [schema, 'retire_starts', '', 'trigger', 'plpgsql', 'v'],
    [schema, 'open_link_status', 'uuid,uuid,boolean,timestamptz', 'text', 'sql', 's'],
    [schema, 'settle_incomplete_link', 'uuid,text,text', 'boolean', 'plpgsql', 'v'],
    [schema, 'allow_reservation', 'uuid,text,boolean,bigint,uuid,uuid,text', 'record', 'plpgsql', 'v'],
    [schema, 'record_retired_item', '', 'trigger', 'plpgsql', 'v'],
    [schema, 'record_retired_exchange', '', 'trigger', 'plpgsql', 'v'],
    [schema, 'keep_retirement', '', 'trigger', 'plpgsql', 'v'],
    ['mintea_plaid_pilot', 'reserve_with_deadline', 'uuid,uuid,text,boolean,uuid,text', 'record', 'plpgsql', 'v'],
    ['mintea_plaid_pilot', 'begin_exchange_with_deadline', 'uuid,uuid,text,text,uuid,text,boolean,boolean', 'record', 'plpgsql', 'v'],
    ['public', 'register_plaid_pilot_link', 'uuid,text,timestamptz,uuid,uuid,uuid,text', 'boolean', 'plpgsql', 'v'],
    ['public', 'confirm_plaid_pilot_link', 'text,text', 'boolean', 'plpgsql', 'v'],
    ['public', 'claim_plaid_pilot_link_v2', 'uuid,uuid,uuid,text', 'record', 'plpgsql', 'v'],
    ['public', 'claim_plaid_pilot_exchange_v2', 'uuid,uuid,text,text,uuid,text', 'record', 'plpgsql', 'v'],
    ['mintea_plaid_pilot', 'available_units', 'mintea_plaid_pilot.policy,uuid,uuid', 'bigint', 'sql', 's', linkPreviewRelease],
    [schema, 'window_evidence_is_consistent', 'mintea_connect.provider_windows', 'boolean', 'sql', 's', linkPreviewRelease],
    [schema, 'link_dispatch_budget_ms', 'mintea_connect.provider_windows,bigint,timestamptz', 'bigint', 'sql', 's', linkPreviewRelease],
    ['public', 'read_plaid_pilot_availability_v1', 'uuid,uuid,uuid,text', 'record', 'plpgsql', 's', linkPreviewRelease],
    [schema, 'paid_reserved_units', 'timestamptz', 'bigint', 'sql', 's', paidConnectRelease],
    [schema, 'paid_window_is_funded', 'mintea_connect.provider_windows,timestamptz', 'boolean', 'sql', 's', paidConnectRelease],
    [schema, 'lock_funded_paid_window', 'uuid', 'mintea_connect.provider_windows', 'plpgsql', 'v', paidConnectRelease],
    [schema, 'has_paid_checkout_bank', 'uuid,timestamptz', 'boolean', 'sql', 's', paidConnectRelease],
    [schema, 'paid_checkout_available', 'uuid', 'boolean', 'plpgsql', 'v', paidConnectRelease],
    [schema, 'allow_window_reservation', 'uuid,text,boolean,bigint,uuid,uuid,text,boolean,timestamptz', 'record', 'plpgsql', 'v', paidConnectRelease],
    [schema, 'reserve_paid', 'uuid,uuid,text,uuid,text', 'record', 'plpgsql', 'v', paidConnectRelease],
    [schema, 'begin_live_exchange', 'uuid,uuid,text,text,uuid,text,boolean,boolean,boolean', 'record', 'plpgsql', 'v', paidConnectRelease],
    [schema, 'read_live_availability', 'uuid,uuid,uuid,text,boolean', 'record', 'plpgsql', 's', paidConnectRelease],
    ['public', 'claim_plaid_live_link_v3', 'uuid,uuid,uuid,text,boolean', 'record', 'plpgsql', 'v', paidConnectRelease],
    ['public', 'claim_plaid_live_exchange_v3', 'uuid,uuid,text,text,uuid,text,boolean', 'record', 'plpgsql', 'v', paidConnectRelease],
    ['public', 'read_plaid_live_availability_v3', 'uuid,uuid,uuid,text,boolean', 'record', 'plpgsql', 's', paidConnectRelease],
    ['public', 'read_plaid_automation_budget_v1', 'uuid,uuid', 'bigint', 'plpgsql', 's', paidConnectRelease],
  ].map(([namespace, name, inputs, type, language, volatility, introduced = connectSeatsRelease]) => {
    const original = introduced === paidConnectRelease ? paidConnectMigration
      : introduced === linkPreviewRelease ? linkPreviewMigration : connectSeatsMigration;
    const originalDigest = `'${migrationDigest(original, name, namespace)}'`;
    const previous = ['allow_reservation', 'reserve_with_deadline'].includes(name)
      ? `case when ${linkPreviewApplied} then '${migrationDigest(linkPreviewMigration, name, namespace)}' else ${originalDigest} end`
      : originalDigest;
    const digest = ['keep_start', 'allow_reservation', 'available_units', 'begin_exchange_with_deadline',
      'register_plaid_pilot_link', 'read_plaid_pilot_availability_v1'].includes(name)
      ? `case when ${paidConnectApplied} then '${migrationDigest(paidConnectMigration, name, namespace)}' else ${previous} end`
      : previous;
    const applies = introduced === paidConnectRelease ? paidConnectApplied
      : introduced === linkPreviewRelease ? linkPreviewApplied : 'true';
    return `('${namespace}.${name}(${inputs})', to_regtype('${type}'), '${language}', '${volatility}', ${namespace === 'public'},
      ${applies}, ${privacyDigest(migrationDigest, namespace, name, digest)}, ${metadata(namespace, name, inputs)})`;
  }).join(',\n      ');

  return `
    exists (
      select 1 from pg_catalog.pg_namespace n where n.nspname = '${schema}'
        and n.nspowner = (select nspowner from pg_catalog.pg_namespace where nspname = 'mintea_plaid_pilot')
        and not exists (select 1 from ${apiRoles} where has_schema_privilege(api.role, n.oid, 'USAGE, CREATE'))
        and not exists (select 1 from pg_catalog.aclexplode(n.nspacl) a where a.grantee <> n.nspowner)
    )
    and not exists (
      select 1 from (values
        ${functions}
      ) as expected(signature, return_type, language, volatility, worker, applies, digest, arg_names, arg_types, arg_modes)
      where expected.applies and not exists (
        select 1 from pg_catalog.pg_proc p
        join pg_catalog.pg_language l on l.oid = p.prolang
        join pg_catalog.pg_namespace n on n.nspname = '${schema}'
        where p.oid = to_regprocedure(expected.signature) and p.proowner = n.nspowner
          and p.prokind = 'f' and l.lanname = expected.language and p.provolatile::text = expected.volatility
          and p.prosecdef = expected.worker and p.proretset = (expected.return_type = 'record'::regtype)
          and p.prorettype = expected.return_type
          and not p.proleakproof and p.proparallel = 'u' and p.proconfig = array['search_path=""']
          and (not expected.worker or (
            p.proargnames = expected.arg_names
            and p.proallargtypes::regtype[] is not distinct from expected.arg_types
            and p.proargmodes is not distinct from expected.arg_modes
            and p.pronargdefaults = 0 and p.provariadic = 0 and not p.proisstrict))
          and encode(sha256(convert_to(replace(p.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') = expected.digest
          and not exists (select 1 from ${apiRoles}
            where has_function_privilege(api.role, p.oid, 'EXECUTE') <> (expected.worker and api.role = 'service_role'::regrole)
              or has_function_privilege(api.role, p.oid, 'EXECUTE WITH GRANT OPTION'))
          and not exists (
            select 1 from pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
            where a.grantee <> p.proowner and (not expected.worker or a.grantee <> 'service_role'::regrole or a.is_grantable)
          )
          and not exists (select 1 from pg_catalog.pg_proc other
            where other.pronamespace = p.pronamespace and other.proname = p.proname and other.oid <> p.oid)
      )
    )
    and not exists (
      select 1 from (values
        ('policy', 2, array['household_id']),
        ('provider_windows', 7, array['household_id', 'starts_at']),
        ('link_starts', case when ${paidConnectApplied} then 11 else 10 end, array['reservation_id']),
        ('retirements', 4, array['household_id', 'item_digest', 'confirmed'])
      ) as expected(name, columns, key)
      where not exists (
        select 1 from pg_catalog.pg_class r join pg_catalog.pg_namespace n on n.oid = r.relnamespace
        where n.nspname = '${schema}' and r.relname = expected.name and r.relowner = n.nspowner
          and r.relkind = 'r' and r.relpersistence = 'p' and r.relrowsecurity and not r.relforcerowsecurity
          and not exists (select 1 from pg_catalog.pg_policy p where p.polrelid = r.oid)
          and not exists (select 1 from pg_catalog.aclexplode(r.relacl) a where a.grantee <> r.relowner)
          and not exists (
            select 1 from ${apiRoles}
            where has_table_privilege(api.role, r.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
              or has_any_column_privilege(api.role, r.oid, 'SELECT, INSERT, UPDATE, REFERENCES')
          )
          and not exists (select 1 from pg_catalog.pg_inherits i where r.oid in (i.inhrelid, i.inhparent))
          and expected.columns = (select count(*) from pg_catalog.pg_attribute a
            where a.attrelid = r.oid and a.attnum > 0 and not a.attisdropped)
          and exists (
            select 1 from pg_catalog.pg_constraint c where c.conrelid = r.oid
              and c.contype = 'p' and c.convalidated and not c.condeferrable
              and array(select a.attname::text from unnest(c.conkey) with ordinality as k(attnum, position)
                join pg_catalog.pg_attribute a on a.attrelid = r.oid and a.attnum = k.attnum
                order by k.position) = expected.key
          )
          and (case when r.relname = 'provider_windows' then 3 else 2 end) =
            (select count(*) from pg_catalog.pg_trigger t where t.tgrelid = r.oid and not t.tgisinternal)
      )
    )
    and not exists (
      select 1 from (values
        ('policy', 'household_id', 'uuid'::regtype, null),
        ('policy', 'enabled', 'boolean'::regtype, 'false'),
        ('provider_windows', 'household_id', 'uuid'::regtype, null),
        ('provider_windows', 'starts_at', 'timestamptz'::regtype, null),
        ('provider_windows', 'ends_at', 'timestamptz'::regtype, null),
        ('provider_windows', 'carried_slots', 'integer'::regtype, null),
        ('provider_windows', 'starts', 'integer'::regtype, '0'),
        ('provider_windows', 'exchanges', 'integer'::regtype, '0'),
        ('provider_windows', 'reviewed_carry', 'integer'::regtype, null),
        ('link_starts', 'reservation_id', 'uuid'::regtype, null),
        ('link_starts', 'household_id', 'uuid'::regtype, null),
        ('link_starts', 'starts_at', 'timestamptz'::regtype, null),
        ('link_starts', 'owner_digest', 'bytea'::regtype, null),
        ('link_starts', 'scope_digest', 'bytea'::regtype, null),
        ('link_starts', 'link_digest', 'bytea'::regtype, null),
        ('link_starts', 'public_digest', 'bytea'::regtype, null),
        ('link_starts', 'expires_at', 'timestamptz'::regtype, null),
        ('link_starts', 'settlement_digest', 'bytea'::regtype, null),
        ('link_starts', 'claimed', 'boolean'::regtype, 'false'),
        ('link_starts', 'paid', 'boolean'::regtype, 'false'),
        ('retirements', 'household_id', 'uuid'::regtype, null),
        ('retirements', 'item_digest', 'bytea'::regtype, null),
        ('retirements', 'confirmed', 'boolean'::regtype, null),
        ('retirements', 'observed_at', 'timestamptz'::regtype, null)
      ) as expected(relation, name, type, initial)
      where (expected.name <> 'paid' or ${paidConnectApplied}) and not exists (
        select 1 from pg_catalog.pg_attribute a
        left join pg_catalog.pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
        where a.attrelid = to_regclass('${schema}.' || expected.relation) and a.attname = expected.name
          and a.attnum > 0 and not a.attisdropped and a.atttypid = expected.type and a.atttypmod = -1
          and a.attnotnull = (expected.name not in ('reviewed_carry', 'link_digest', 'public_digest', 'expires_at', 'settlement_digest'))
          and a.attgenerated = '' and a.attidentity = ''
          and pg_get_expr(d.adbin, d.adrelid) is not distinct from expected.initial
      )
    )
    and not exists (
      select 1 from (values
        ('provider_windows', '(carried_slots >= 0)'),
        ('provider_windows', '((starts >= 0) AND (starts <= 2))'),
        ('provider_windows', '(exchanges <= starts)'),
        ('provider_windows', '((exchanges >= 0) AND (exchanges <= 2))'),
        ('provider_windows', '(isfinite(starts_at) AND isfinite(ends_at) AND (((ends_at - starts_at) >= ''27 days''::interval) AND ((ends_at - starts_at) <= ''32 days''::interval)))'),
        ('provider_windows', '(reviewed_carry >= 0)'),
        ('link_starts', '(octet_length(owner_digest) = 32)'),
        ('link_starts', '(octet_length(scope_digest) = 32)'),
        ('link_starts', '(octet_length(link_digest) = 32)'),
        ('link_starts', '(octet_length(public_digest) = 32)'),
        ('link_starts', 'isfinite(expires_at)'),
        ('link_starts', '(octet_length(settlement_digest) = 32)'),
        ('link_starts', '((link_digest IS NULL) = (expires_at IS NULL))'),
        ('link_starts', '((settlement_digest IS NULL) OR (link_digest IS NOT NULL))'),
        ('link_starts', '((public_digest IS NULL) OR (link_digest IS NOT NULL))'),
        ('link_starts', '((NOT claimed) OR (public_digest IS NOT NULL))'),
        ('retirements', '(octet_length(item_digest) = 32)')
      ) as expected(relation, expression)
      where not exists (select 1 from pg_catalog.pg_constraint c
        where c.conrelid = to_regclass('${schema}.' || expected.relation) and c.contype = 'c' and c.convalidated
          and pg_get_expr(c.conbin, c.conrelid) = expected.expression)
    )
    and not exists (
      select 1 from (values
        ('provider_windows', 'policy', 'c', array['household_id']),
        ('retirements', 'policy', 'c', array['household_id']),
        ('link_starts', 'provider_windows', 'a', array['household_id','starts_at'])
      ) expected(name, parent, on_delete, cols)
      where not exists (select 1 from pg_catalog.pg_constraint c
        where c.conrelid = to_regclass('${schema}.' || expected.name)
          and c.confrelid = to_regclass('${schema}.' || expected.parent)
          and c.contype = 'f' and c.convalidated and not c.condeferrable
          and c.confdeltype::text = expected.on_delete and c.confupdtype = 'a' and c.confmatchtype = 's'
          and expected.cols = array(select a.attname::text from unnest(c.conkey) with ordinality k(i, pos)
            join pg_catalog.pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.i order by k.pos)
          and expected.cols = array(select a.attname::text from unnest(c.confkey) with ordinality k(i, pos)
            join pg_catalog.pg_attribute a on a.attrelid = c.confrelid and a.attnum = k.i order by k.pos))
    )
    and not exists (
      select 1 from (values ('link_digest'), ('public_digest')) expected(name)
      where not exists (select 1 from pg_catalog.pg_constraint c
        join pg_catalog.pg_index i on i.indexrelid = c.conindid
        join pg_catalog.pg_attribute a on a.attrelid = c.conrelid and a.attname = expected.name
        where c.conrelid = to_regclass('${schema}.link_starts') and c.contype = 'u'
          and c.convalidated and not c.condeferrable and c.conkey = array[a.attnum]
          and i.indisunique and i.indisvalid and i.indisready and not i.indnullsnotdistinct)
    )
    and not exists (
      select 1 from (values
        ('${schema}.policy', 'connect_keep_policy', 'keep_policy', 31, ''),
        ('${schema}.policy', 'connect_keep_policy_on_truncate', 'keep_policy', 34, ''),
        ('${schema}.provider_windows', 'connect_keep_provider_window', 'keep_provider_window', 31, ''),
        ('${schema}.provider_windows', 'connect_keep_windows_on_truncate', 'keep_provider_window', 34, ''),
        ('${schema}.provider_windows', 'connect_retire_starts', 'retire_starts', 17, 'reviewed_carry'),
        ('${schema}.link_starts', 'connect_keep_start', 'keep_start', 27, ''),
        ('${schema}.link_starts', 'connect_keep_starts_on_truncate', 'keep_start', 34, ''),
        ('${schema}.retirements', 'connect_keep_retirement', 'keep_retirement', 27, ''),
        ('${schema}.retirements', 'connect_keep_retirements_on_truncate', 'keep_retirement', 34, ''),
        ('mintea_plaid_escrow.removed_items', 'connect_record_retired_item', 'record_retired_item', 21, 'provider_confirmed'),
        ('public.plaid_exchange_requests', 'connect_record_retired_exchange', 'record_retired_exchange', 17, 'terminal_reason')
      ) as expected(relation, name, routine, type, column_name)
      where not exists (
        select 1 from pg_catalog.pg_trigger t
        where t.tgrelid = to_regclass(expected.relation)
          and t.tgname = expected.name and t.tgfoid = to_regprocedure('${schema}.' || expected.routine || '()')
          and t.tgtype = expected.type and t.tgenabled = 'O' and not t.tgisinternal
          and t.tgqual is null and t.tgnargs = 0
          and t.tgattr::text = coalesce((select a.attnum::text from pg_catalog.pg_attribute a
            where a.attrelid = t.tgrelid and a.attname = expected.column_name), '')
          and t.tgconstraint = 0 and not t.tgdeferrable and not t.tginitdeferred
          and t.tgoldtable is null and t.tgnewtable is null
      )
    )`;
}
