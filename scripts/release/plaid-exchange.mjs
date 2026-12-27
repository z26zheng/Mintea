// Check the applied migration with catalog reads only. In particular, never
// call an operator function or obtain a provider credential during a deploy.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { connectSeatsApplied, connectSeatsGuard, connectSeatsMigration, connectSeatsRelease, linkPreviewApplied, linkPreviewRelease, paidConnectApplied, paidConnectRelease } from './connect-seats.mjs';

const migration = '20261225081000_fence_plaid_exchange_cleanup.sql';
const pilotRelease = '20261227080000';
const pilotMigration = `${pilotRelease}_limit_live_plaid_connections.sql`;
const pilotApplied = `exists (select 1 from supabase_migrations.schema_migrations where version = '${pilotRelease}')`;
const pilotAdmissionRelease = '20261227120000';
const pilotAdmissionMigration = `${pilotAdmissionRelease}_require_plaid_link_headroom.sql`;
const pilotAdmissionApplied = `exists (select 1 from supabase_migrations.schema_migrations where version = '${pilotAdmissionRelease}')`;
const legacyBeginExchange = 'public.begin_plaid_exchange(uuid,uuid,text,text,uuid,text)';
const readExchangeStatus = 'public.read_plaid_exchange_status(uuid,uuid,text,uuid,text)';
const hasOpenExchange = 'mintea_plaid_escrow.has_open_exchange(uuid,uuid,boolean)';
const sql = readFileSync(new URL('../../supabase/migrations/' + migration, import.meta.url), 'utf8')
  .replaceAll('\r\n', '\n');
const service = [
  readExchangeStatus,
  'public.review_saved_plaid_exchange(uuid,uuid,text,uuid,text)',
  'public.finish_saved_plaid_exchange(uuid,uuid,text,uuid,text,text,text)',
  legacyBeginExchange,
  'public.stage_plaid_exchange(uuid,text,uuid,text,text)',
  'public.attach_plaid_exchange(uuid,uuid,text,uuid,text,text,uuid,text)',
  'public.close_plaid_exchange_without_grant(uuid,text,uuid,text)',
  'public.record_plaid_disconnect_provider(uuid,uuid,uuid,uuid)',
  'public.record_account_deletion_disconnect(uuid,uuid)',
];
const privateFunctions = [
  'public.plaid_exchange_scope_is_current(uuid,uuid,text,uuid,text)',
  'public.guard_plaid_item_against_escrow_cleanup()',
  'public.guard_account_deletion_during_plaid_exchange()',
  'public.guard_unresolved_plaid_exchange_parent()',
  'public.preview_account_deletion(uuid)',
  'public.household_join_resource_blockers(uuid,uuid)',
  'mintea_plaid_escrow.item_requires_reconciliation(text)',
  'mintea_plaid_escrow.lock_saved_exchange_candidate(uuid,uuid,text,uuid)',
  'mintea_plaid_escrow.saved_exchange_selector(uuid,timestamptz)',
  hasOpenExchange,
  'mintea_plaid_escrow.bump_review_id()',
  'mintea_plaid_escrow.retire_item(text,boolean)',
  'mintea_plaid_escrow.retire_deleted_item()',
  'mintea_plaid_escrow.review_exchange(uuid)',
  'mintea_plaid_escrow.resolve_reviewed_exchange(uuid,text,text,text,text)',
  'mintea_plaid_escrow.claim_reviewed_cleanup(uuid,text,text,text)',
  'mintea_plaid_escrow.finish_reviewed_cleanup(uuid,text,text,text)',
];
const readers = ['public.preview_family_exit(uuid)'];
const bodies = [...sql.matchAll(/create (?:or replace )?function ([\w.]+)\([\s\S]*?\)\s*returns([\s\S]*?)\bas \$\$([\s\S]*?)\$\$;/gi)];
const signatures = [...service, ...privateFunctions, ...readers];
if (bodies.length !== signatures.length) throw new Error('Update the bank authorization release checks for the changed functions.');
const functions = signatures.map(signature => {
  const matches = bodies.filter(([, name]) => signature.startsWith(name + '('));
  if (matches.length !== 1) throw new Error('Expected one definition for ' + signature);
  const [, , header, body] = matches[0];
  const digest = createHash('sha256').update(body).digest('hex');
  const definer = /security definer/i.test(header);
  const volatility = /\bimmutable\b/i.test(header) ? 'i' : /\bstable\b/i.test(header) ? 's' : 'v';
  const strict = /\bstrict\b/i.test(header);
  return `('${signature}', '${digest}', ${definer}, '${volatility}', ${strict}, ${service.includes(signature)}, ${readers.includes(signature)})`;
}).join(',\n      ');

export const plaidExchangeGuard = (migrationDigest) => `
  exists (select 1 from supabase_migrations.schema_migrations where version = '20261225081000')
  and to_regprocedure('public.close_plaid_exchange(uuid,text,uuid,boolean)') is null
  and not exists (
    select 1 from (values
      ${functions}
    ) as expected(signature, digest, definer, volatility, is_strict, worker, reader)
    where not exists (
      select 1 from pg_catalog.pg_proc p where p.oid = to_regprocedure(expected.signature)
        and p.prokind = 'f' and p.prosecdef = expected.definer and p.provolatile::text = expected.volatility
        and p.pronargdefaults = 0 and p.provariadic = 0 and p.proisstrict = expected.is_strict
        and p.proconfig = array['search_path=""']
        and encode(sha256(convert_to(replace(p.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') =
          case
            when expected.signature = '${legacyBeginExchange}' and ${pilotApplied}
              then '${migrationDigest(pilotMigration, 'begin_plaid_exchange')}'
            when expected.signature = '${readExchangeStatus}' and ${connectSeatsApplied}
              then '${migrationDigest(connectSeatsMigration, 'read_plaid_exchange_status', 'public')}'
            when expected.signature = '${hasOpenExchange}' and ${connectSeatsApplied}
              then '${migrationDigest(connectSeatsMigration, 'has_open_exchange', 'mintea_plaid_escrow')}'
            else expected.digest end
        and not has_function_privilege('anon', p.oid, 'EXECUTE')
        and has_function_privilege('authenticated', p.oid, 'EXECUTE') = expected.reader
        and has_function_privilege('service_role', p.oid, 'EXECUTE') = expected.worker
        and not exists (select 1 from pg_catalog.pg_proc other
          where other.pronamespace = p.pronamespace and other.proname = p.proname and other.oid <> p.oid)
    )
  )
  and exists (
    select 1 from pg_catalog.pg_class r where r.oid = to_regclass('public.plaid_exchange_requests')
      and r.relkind = 'r' and r.relrowsecurity
      and not exists (select 1 from (values ('anon'), ('authenticated'), ('service_role')) as role(name)
        where has_table_privilege(role.name, r.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, TRIGGER, REFERENCES')
          or has_any_column_privilege(role.name, r.oid, 'SELECT, INSERT, UPDATE, REFERENCES'))
      and not exists (
        select 1 from (values ('session_id', 'uuid'::regtype), ('membership_token', 'uuid'::regtype),
          ('staged_at', 'timestamptz'::regtype), ('legacy_closed_at', 'timestamptz'::regtype)) as expected(name, type_oid)
        where not exists (select 1 from pg_catalog.pg_attribute a where a.attrelid = r.oid
          and a.attname = expected.name and a.atttypid = expected.type_oid and not a.attisdropped
          and not a.attnotnull and not a.atthasdef)
      )
      and exists (select 1 from pg_catalog.pg_attribute a
        join pg_catalog.pg_constraint c on c.conrelid = a.attrelid and c.conkey = array[a.attnum]
        where a.attrelid = r.oid and a.attname = 'review_id' and a.attnotnull and not a.attisdropped
          and a.atttypid = 'uuid'::regtype and c.contype = 'u' and c.convalidated)
      and exists (select 1 from pg_catalog.pg_constraint c where c.conrelid = r.oid
        and c.conname = 'plaid_exchange_cleanup_reservation' and c.contype = 'c' and c.convalidated)
      and exists (select 1 from pg_catalog.pg_constraint c where c.conrelid = r.oid
        and c.conname = 'plaid_exchange_receipt_origin' and c.contype = 'c' and c.convalidated)
      and exists (select 1 from pg_catalog.pg_index i where i.indrelid = r.oid
        and i.indexrelid = to_regclass('public.plaid_exchange_staged_item') and i.indisunique
        and i.indisvalid and i.indisready and i.indnkeyatts = 2
        and pg_get_indexdef(i.indexrelid, 1, true) = 'environment'
        and pg_get_indexdef(i.indexrelid, 2, true) = 'provider_item_id'
        and regexp_replace(lower(pg_get_expr(i.indpred, i.indrelid)), '[()[:space:]]', '', 'g')
          = 'provider_access_tokenisnotnullandnotreconciliation_required')
  )
  and not exists (
    select 1 from (values ('mintea_plaid_escrow.removed_items'),
      ('mintea_plaid_escrow.saved_exchange_confirmations')) as expected(name)
    where not exists (
      select 1 from pg_catalog.pg_class r where r.oid = to_regclass(expected.name)
        and r.relkind = 'r' and r.relrowsecurity
        and not exists (select 1 from (values ('anon'), ('authenticated'), ('service_role')) as role(name)
          where has_schema_privilege(role.name, r.relnamespace, 'USAGE, CREATE')
            or has_table_privilege(role.name, r.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, TRIGGER, REFERENCES')
            or has_any_column_privilege(role.name, r.oid, 'SELECT, INSERT, UPDATE, REFERENCES'))
    )
  )
  and exists (
    select 1 from pg_catalog.pg_constraint c where c.conrelid = to_regclass('mintea_plaid_escrow.saved_exchange_confirmations')
      and c.confrelid = to_regclass('public.plaid_exchange_requests') and c.contype = 'f'
      and c.confdeltype = 'c' and c.convalidated
      and pg_get_constraintdef(c.oid) like 'FOREIGN KEY (owner_user_id, token_fingerprint) REFERENCES %plaid_exchange_requests(owner_user_id, token_fingerprint) ON DELETE CASCADE'
  )
  and not exists (
    select 1 from (values
      ('auth.users', 'auth_user_wait_for_plaid_exchange', 'public.guard_unresolved_plaid_exchange_parent()', 11),
      ('public.households', 'household_wait_for_plaid_exchange', 'public.guard_unresolved_plaid_exchange_parent()', 11),
      ('public.plaid_items', 'plaid_item_keep_retirement_fence', 'mintea_plaid_escrow.retire_deleted_item()', 11),
      ('public.plaid_items', 'plaid_item_wait_for_escrow_cleanup', 'public.guard_plaid_item_against_escrow_cleanup()', 23),
      ('public.plaid_exchange_requests', 'plaid_exchange_review_changed', 'mintea_plaid_escrow.bump_review_id()', 19),
      ('public.account_deletion_requests', 'account_deletion_wait_for_plaid_exchange', 'public.guard_account_deletion_during_plaid_exchange()', 7)
    ) as expected(rel, name, handler, events) where not exists (
      select 1 from pg_catalog.pg_trigger g where g.tgrelid = to_regclass(expected.rel)
        and g.tgname = expected.name and g.tgfoid = to_regprocedure(expected.handler)
        and g.tgtype = expected.events and not g.tgisinternal and g.tgenabled in ('O', 'A')
        and (g.tgqual is not null) = (g.tgname = 'plaid_exchange_review_changed')
        and (select coalesce(array_agg(a.attname::text order by a.attname::text collate "C"), '{}'::text[])
          from pg_catalog.pg_attribute a where a.attrelid = g.tgrelid and a.attnum = any(g.tgattr))
          = case when g.tgname = 'plaid_item_wait_for_escrow_cleanup'
            then array['plaid_environment','plaid_item_id'] else '{}'::text[] end
    )
  )`;

const pilotSchema = 'mintea_plaid_pilot';
const pilotRoles = `(values ('anon'), ('authenticated'), ('service_role')) api(role)`;
const exchangeInputs = 'uuid,uuid,text,text,uuid,text';
const exchangeArgNames = "'p_owner_id', 'p_household_id', 'p_fingerprint', 'p_environment', 'p_session_id', 'p_aal'";
const exchangeResultNames = "'phase', 'claim_id'";

// Read the installed contract without opening a Link session, reserving a
// request or reading the operator's policy and usage records.
export function plaidPilotGuard(migrationDigest) {
  const functions = [
    [pilotSchema, 'reserve', 'uuid,uuid,text', "'p_owner_id', 'p_household_id', 'p_action'", 'plpgsql', false],
    [pilotSchema, 'begin_exchange', `${exchangeInputs},boolean`, `${exchangeArgNames}, 'p_claim_production'`, 'plpgsql', true],
    ['public', 'begin_plaid_exchange', exchangeInputs, exchangeArgNames, 'sql', true],
    ['public', 'claim_plaid_pilot_link', 'uuid,uuid,uuid,text', "'p_owner_id', 'p_household_id', 'p_session_id', 'p_aal'", 'plpgsql', false],
    ['public', 'claim_plaid_pilot_exchange', exchangeInputs, exchangeArgNames, 'plpgsql', true],
  ].map(([schema, name, inputs, argNames, language, returnsTable]) => {
    const names = returnsTable ? `${argNames}, ${exchangeResultNames}` : argNames;
    const types = returnsTable ? `string_to_array('${inputs},text,uuid', ',')::regtype[]` : 'null::regtype[]';
    const modes = returnsTable ? `array_fill('i'::pg_catalog."char", array[${inputs.split(',').length}]) || array['t', 't']::pg_catalog."char"[]` : 'null::pg_catalog."char"[]';
    const originalDigest = `'${migrationDigest(pilotMigration, name, schema)}'`;
    const digest = name === 'reserve'
      ? `case when ${connectSeatsApplied} then '${migrationDigest(connectSeatsMigration, name, schema)}'
        when ${pilotAdmissionApplied} then '${migrationDigest(pilotAdmissionMigration, name, schema)}' else ${originalDigest} end`
      : name === 'begin_exchange'
        ? `case when ${connectSeatsApplied} then '${migrationDigest(connectSeatsMigration, name, schema)}' else ${originalDigest} end`
        : originalDigest;
    return `('${schema}.${name}(${inputs})', array[${names}], ${types}, ${modes}, '${language}',
      '${returnsTable ? 'record' : 'boolean'}'::regtype, ${returnsTable}, ${schema === 'public'},
      ${digest})`;
  }).join(',\n      ');

  return `
  ${pilotApplied}
  and split_part(public.mintea_release_version(), '@', 1) >= '${pilotRelease}'
  and (${pilotAdmissionApplied}) = (split_part(public.mintea_release_version(), '@', 1) >= '${pilotAdmissionRelease}')
  and (${connectSeatsApplied}) = (split_part(public.mintea_release_version(), '@', 1) >= '${connectSeatsRelease}')
  and (${linkPreviewApplied}) = (split_part(public.mintea_release_version(), '@', 1) >= '${linkPreviewRelease}')
  and (${paidConnectApplied}) = (split_part(public.mintea_release_version(), '@', 1) >= '${paidConnectRelease}')
  and (not (${connectSeatsApplied}) or (${connectSeatsGuard(migrationDigest)}))
  and exists (
    select 1 from pg_catalog.pg_namespace n where n.nspname = '${pilotSchema}'
      and not exists (select 1 from ${pilotRoles} where has_schema_privilege(api.role, n.oid, 'USAGE, CREATE'))
      and not exists (select 1 from pg_catalog.aclexplode(n.nspacl) a where a.grantee <> n.nspowner)
  )
  and not exists (
    select 1 from (values
      ${functions}
    ) as expected(signature, names, types, modes, language, return_type, returns_table, worker, digest)
    where not exists (
      select 1 from pg_catalog.pg_proc p
      join pg_catalog.pg_language lang on lang.oid = p.prolang
      join pg_catalog.pg_namespace n on n.nspname = '${pilotSchema}'
      where p.oid = to_regprocedure(expected.signature) and p.proowner = n.nspowner
        and p.prokind = 'f' and lang.lanname = expected.language and p.prosecdef = expected.worker
        and p.prorettype = expected.return_type and p.proretset = expected.returns_table
        and p.proargnames = expected.names and p.proallargtypes::regtype[] is not distinct from expected.types
        and p.proargmodes is not distinct from expected.modes and p.pronargdefaults = 0 and p.provariadic = 0
        and p.provolatile = 'v' and p.proparallel = 'u' and not p.proisstrict and not p.proleakproof
        and p.proconfig = array['search_path=""']
        and encode(sha256(convert_to(replace(p.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') = expected.digest
        and not has_function_privilege('anon', p.oid, 'EXECUTE')
        and not has_function_privilege('authenticated', p.oid, 'EXECUTE')
        and has_function_privilege('service_role', p.oid, 'EXECUTE') = expected.worker
        and not has_function_privilege('service_role', p.oid, 'EXECUTE WITH GRANT OPTION')
        and not exists (
          select 1 from pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
          where a.grantee <> p.proowner
            and (not expected.worker or a.grantee <> 'service_role'::regrole or a.is_grantable)
        )
        and not exists (select 1 from pg_catalog.pg_proc other
          where other.pronamespace = p.pronamespace and other.proname = p.proname and other.oid <> p.oid)
    )
  )
  and 2 = (
    select count(*) from (values
      ('policy', 'singleton', 7, array['singleton', '(lifetime_limit > 0)', '(household_lifetime_limit > 0)',
        '(spent >= 0)', '(household_lifetime_limit <= lifetime_limit)',
        '((NOT enabled) OR ((reader_id IS NOT NULL) AND (household_id IS NOT NULL) AND (lifetime_limit IS NOT NULL) AND (household_lifetime_limit IS NOT NULL)))']),
      ('receipts', 'id', 3, array['(action = ANY (ARRAY[''link''::text, ''exchange''::text]))'])
    ) as expected(name, key_column, column_count, checks)
    join pg_catalog.pg_namespace n on n.nspname = '${pilotSchema}'
    join pg_catalog.pg_class r on r.relnamespace = n.oid and r.relname = expected.name
    join pg_catalog.pg_attribute key_column on key_column.attrelid = r.oid and key_column.attname = expected.key_column
    where r.relkind = 'r' and r.relpersistence = 'p' and r.relowner = n.nspowner
      and r.relrowsecurity and not r.relforcerowsecurity
      and expected.column_count = (select count(*) from pg_catalog.pg_attribute a
        where a.attrelid = r.oid and a.attnum > 0 and not a.attisdropped)
      and exists (select 1 from pg_catalog.pg_constraint c where c.conrelid = r.oid
        and c.contype = 'p' and c.conkey = array[key_column.attnum] and c.convalidated and not c.condeferrable)
      and array(select pg_get_expr(c.conbin, c.conrelid) from pg_catalog.pg_constraint c
        where c.conrelid = r.oid and c.contype = 'c' order by 1) = array(select unnest(expected.checks) order by 1)
      and not exists (select 1 from pg_catalog.pg_constraint c where c.conrelid = r.oid
        and (c.contype not in ('c', 'p', 'n') or not c.convalidated))
      and not exists (select 1 from pg_catalog.pg_policy p where p.polrelid = r.oid)
      and not exists (select 1 from pg_catalog.pg_trigger t where t.tgrelid = r.oid)
      and not exists (select 1 from ${pilotRoles}
        where has_table_privilege(api.role, r.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
          or has_any_column_privilege(api.role, r.oid, 'SELECT, INSERT, UPDATE, REFERENCES'))
      and not exists (select 1 from pg_catalog.aclexplode(r.relacl) a where a.grantee <> r.relowner)
      and not exists (select 1 from pg_catalog.pg_attribute column_attribute
        cross join lateral pg_catalog.aclexplode(column_attribute.attacl) a
        where column_attribute.attrelid = r.oid and a.grantee <> r.relowner)
  )
  and not exists (
    select 1 from (values
      ('policy', 'singleton', 'boolean'::regtype, true, 'true'),
      ('policy', 'enabled', 'boolean'::regtype, true, 'false'),
      ('policy', 'reader_id', 'uuid'::regtype, false, null),
      ('policy', 'household_id', 'uuid'::regtype, false, null),
      ('policy', 'lifetime_limit', 'integer'::regtype, false, null),
      ('policy', 'household_lifetime_limit', 'integer'::regtype, false, null),
      ('policy', 'spent', 'integer'::regtype, true, '0'),
      ('receipts', 'id', 'bigint'::regtype, true, null),
      ('receipts', 'household_id', 'uuid'::regtype, true, null),
      ('receipts', 'action', 'text'::regtype, true, null)
    ) as expected(relation, name, type_oid, required, initial)
    where not exists (
      select 1 from pg_catalog.pg_attribute a
      left join pg_catalog.pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
      where a.attrelid = to_regclass('${pilotSchema}.' || expected.relation) and a.attname = expected.name
        and a.attnum > 0 and not a.attisdropped and a.atttypid = expected.type_oid and a.atttypmod = -1
        and a.attnotnull = expected.required and a.attgenerated = ''
        and a.attidentity = (case when expected.relation = 'receipts' and expected.name = 'id'
          then 'a' else '' end)::pg_catalog."char"
        and pg_get_expr(d.adbin, d.adrelid) is not distinct from expected.initial
    )
  )
  and exists (
    select 1 from pg_catalog.pg_class s
    join pg_catalog.pg_depend d on d.classid = 'pg_catalog.pg_class'::regclass and d.objid = s.oid and d.objsubid = 0
    join pg_catalog.pg_class r on r.oid = d.refobjid
    join pg_catalog.pg_attribute id on id.attrelid = r.oid and id.attnum = d.refobjsubid and id.attname = 'id'
    where s.oid = to_regclass('${pilotSchema}.receipts_id_seq') and s.relkind = 'S' and s.relpersistence = 'p'
      and d.refclassid = 'pg_catalog.pg_class'::regclass and d.deptype = 'i'
      and r.oid = to_regclass('${pilotSchema}.receipts') and s.relowner = r.relowner
      and not exists (select 1 from ${pilotRoles} where has_sequence_privilege(api.role, s.oid, 'USAGE, SELECT, UPDATE'))
      and not exists (select 1 from pg_catalog.aclexplode(s.relacl) a where a.grantee <> s.relowner)
  )
  and exists (
    select 1 from pg_catalog.pg_index i where i.indexrelid = to_regclass('${pilotSchema}.plaid_pilot_receipts_household')
      and i.indrelid = to_regclass('${pilotSchema}.receipts') and i.indisvalid and i.indisready
      and not i.indisunique and i.indpred is null and i.indnatts = 1
      and pg_get_indexdef(i.indexrelid, 1, true) = 'household_id'
  )`;
}
