// Keep the callable desk and savings RPCs tied to the consent checks in the
// approved migrations. Never invoke either service from a deployment probe.
const desk = '20261225170000_guard_assisted_bill_desk_actions.sql';
const savings = '20261225171000_check_savings_activation_time.sql';
const verification = '20261222110200_verified_savings_sandbox_enrollment.sql';
const intake = '20261222122000_assisted_bill_lifecycle.sql';
const confirmations = '20261225213500_assisted_bill_confirmation_days.sql';
const reportingCalendar = '20260728000400_reporting_timezone.sql';
const assistedBills = '20261222100000_assisted_bills.sql';
const localResolution = 'public.assisted_bill_resolve_local(uuid,integer,uuid,text,date,text)';
const legacyResolution = 'public.assisted_bill_resolve(uuid,integer,uuid,text,date)';
const staffAction = 'public.assisted_bill_staff_case(uuid,integer,uuid,text,jsonb)';
const timeZone = 'public.is_valid_reporting_timezone(text)';
const eventWriter = 'bill_concierge.record_event(bill_concierge.cases,uuid,uuid,text,jsonb)';
const definitions = [
  [confirmations, 'public', 'assisted_bill_resolve_local', 'uuid,integer,uuid,text,date,text',
    'p_case_id,p_revision,p_request_id,p_action,p_confirmation_date,p_time_zone', 'uuid', 'action'],
  [confirmations, 'public', 'assisted_bill_resolve', 'uuid,integer,uuid,text,date',
    'p_case_id,p_revision,p_request_id,p_action,p_confirmation_date', 'uuid', 'action', 'NULL::date'],
  [verification, 'public', 'automated_savings_bindings_ready', 'uuid,uuid,uuid,uuid,text,uuid,uuid,timestamptz',
    'p_household_id,p_user_id,p_source_id,p_destination_id,p_provider,p_source_generation,p_destination_generation,p_now',
    'boolean', 'internal'],
  [intake, 'public', 'assisted_bill_request', 'uuid', 'p_case_id', 'jsonb', 'read'],
  [desk, 'public', 'assisted_bill_staff_shift', 'boolean', 'p_on_duty', 'timestamptz', 'action'],
  [desk, 'public', 'assisted_bill_staff_case', 'uuid,integer,uuid,text,jsonb',
    'p_case_id,p_revision,p_request_id,p_action,p_result', 'uuid', 'action', 'NULL::jsonb'],
  [desk, 'bill_concierge', 'assignment_contact_recorded', 'bill_concierge.cases', 'c', 'boolean', 'internal'],
  [desk, 'bill_concierge', 'staff_view', 'bill_concierge.cases', 'c', 'jsonb', 'internal'],
  [assistedBills, 'bill_concierge', 'record_event', 'bill_concierge.cases,uuid,uuid,text,jsonb',
    'c,actor,request_id,event_action,event_details', 'uuid', 'internal-write'],
  [savings, 'public', 'activate_automated_savings', 'uuid,uuid,uuid,integer,boolean',
    'p_household_id,p_goal_id,p_preview_id,p_terms_version,p_consent', 'jsonb', 'action'],
];

export function serviceConsentGuard(migrationDigest) {
  const functions = definitions.map(([file, schema, name, args, names, result, kind, defaultValue]) => {
    const callable = kind === 'read' || kind === 'action';
    const mutating = kind === 'action' || kind === 'internal-write';
    const fallback = defaultValue ? `'${defaultValue}'` : 'null';
    return `('${schema}.${name}(${args})', '${names}', '${result}'::regtype, ${callable},
      ${mutating}, ${fallback}, '${migrationDigest(file, name, schema)}')`;
  }).join(',\n      ');
  return `
  exists (select 1 from supabase_migrations.schema_migrations where version = '20261225170000')
  and exists (select 1 from supabase_migrations.schema_migrations where version = '20261225171000')
  and exists (select 1 from supabase_migrations.schema_migrations where version = '20261225213500')
  and exists (
    select 1 from pg_catalog.pg_proc tz
    join pg_catalog.pg_language lang on lang.oid = tz.prolang
    where tz.oid = to_regprocedure('${timeZone}')
      and tz.prokind = 'f' and tz.provolatile = 's' and lang.lanname = 'sql'
      and tz.prorettype = 'boolean'::regtype and not tz.proretset and tz.prosecdef
      and not tz.proisstrict and tz.proconfig = array['search_path=pg_catalog']
      and encode(sha256(convert_to(replace(tz.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') =
        '${migrationDigest(reportingCalendar, 'is_valid_reporting_timezone')}'
  )
  and exists (
    select 1 from pg_catalog.pg_attrdef d
    join pg_catalog.pg_attribute a on a.attrelid = d.adrelid and a.attnum = d.adnum
    where d.adrelid = to_regclass('bill_concierge.events') and a.attname = 'occurred_at'
      and not a.attisdropped and pg_catalog.pg_get_expr(d.adbin, d.adrelid) = 'clock_timestamp()'
  )
  -- Security definer functions invoke their helpers with the caller function's effective privileges.
  and not exists (
    select 1 from (values
      ('${legacyResolution}', '${localResolution}'),
      ('${localResolution}', '${timeZone}'),
      ('${localResolution}', 'bill_concierge.identity()'),
      ('${localResolution}', 'bill_concierge.replayed(bill_concierge.cases,uuid,uuid,text,jsonb)'),
      ('${localResolution}', '${eventWriter}'),
      ('${staffAction}', '${eventWriter}')
    ) as dependencies(caller, helper)
    where not exists (
      select 1 from pg_catalog.pg_proc caller
      join pg_catalog.pg_proc helper on helper.oid = to_regprocedure(dependencies.helper)
      where caller.oid = to_regprocedure(dependencies.caller)
        and has_schema_privilege(caller.proowner, helper.pronamespace, 'USAGE')
        and has_function_privilege(caller.proowner, helper.oid, 'EXECUTE')
    )
  )
  and not exists (
    select 1 from (values
      ${functions}
    ) as expected(signature, names, result_type, callable, mutating, default_value, digest)
    where not exists (
      select 1 from pg_catalog.pg_proc rpc
      join pg_catalog.pg_language lang on lang.oid = rpc.prolang
      where rpc.oid = to_regprocedure(expected.signature) and rpc.prokind = 'f'
        and rpc.proargnames = string_to_array(expected.names, ',') and rpc.proargmodes is null
        and rpc.pronargdefaults = case when expected.default_value is null then 0 else 1 end and rpc.provariadic = 0
        and pg_catalog.pg_get_expr(rpc.proargdefaults, 0) is not distinct from expected.default_value
        and rpc.prorettype = expected.result_type and not rpc.proretset
        and rpc.prosecdef = expected.callable and not rpc.proisstrict and not rpc.proleakproof
        and rpc.proparallel = 'u' and rpc.proconfig = array['search_path=""']
        and lang.lanname = case when expected.callable then 'plpgsql' else 'sql' end
        and rpc.provolatile::text = case when expected.mutating then 'v' else 's' end
        and encode(sha256(convert_to(replace(rpc.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') = expected.digest
        and has_function_privilege('authenticated', rpc.oid, 'EXECUTE') = expected.callable
        and not has_function_privilege('anon', rpc.oid, 'EXECUTE')
        and not has_function_privilege('service_role', rpc.oid, 'EXECUTE')
        and not exists (
          select 1 from pg_catalog.aclexplode(coalesce(rpc.proacl, pg_catalog.acldefault('f', rpc.proowner))) acl
          where acl.privilege_type = 'EXECUTE' and acl.grantee <> rpc.proowner
            and (acl.is_grantable or not (expected.callable and acl.grantee = 'authenticated'::regrole::oid))
        )
        and not exists (
          select 1 from pg_catalog.pg_proc other where other.pronamespace = rpc.pronamespace
            and other.proname = rpc.proname and other.oid <> rpc.oid
        )
    )
  )`;
}
