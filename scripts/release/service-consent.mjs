// Keep the callable desk and savings RPCs tied to the consent checks in the
// approved migrations. Never invoke either service from a deployment probe.
const publication = '20261226102500_check_assisted_bill_publication.sql';
const playbooks = '20261226061000_enforce_assisted_bill_playbooks.sql';
const desk = '20261225170000_guard_assisted_bill_desk_actions.sql';
const savings = '20261225171000_check_savings_activation_time.sql';
const verification = '20261222110200_verified_savings_sandbox_enrollment.sql';
const intake = '20261222122000_assisted_bill_lifecycle.sql';
const confirmations = '20261225213500_assisted_bill_confirmation_days.sql';
const scheduleReview = '20261226172100_bind_assisted_bill_schedule_review.sql';
const reportingCalendar = '20260728000400_reporting_timezone.sql';
const assistedBills = '20261222100000_assisted_bills.sql';
const localResolution = 'public.assisted_bill_resolve_local(uuid,integer,uuid,text,date,text)';
const legacyResolution = 'public.assisted_bill_resolve(uuid,integer,uuid,text,date)';
const publicationRead = 'public.assisted_bill_staff_published(uuid,integer,uuid,text,jsonb)';
const staffAction = 'public.assisted_bill_staff_case(uuid,integer,uuid,text,jsonb)';
const timeZone = 'public.is_valid_reporting_timezone(text)';
const eventWriter = 'bill_concierge.record_event(bill_concierge.cases,uuid,uuid,text,jsonb)';
const definitions = [
  [scheduleReview, 'bill_concierge', 'owner_view', 'bill_concierge.cases', 'c', 'jsonb', 'internal'],
  [assistedBills, 'bill_concierge', 'current_scope', 'uuid,uuid,uuid,timestamptz,uuid,text',
    'owner_id,household,bill,plan_revision,member_token,requested', 'boolean', 'internal'],
  [publication, 'public', 'assisted_bill_staff_published', 'uuid,integer,uuid,text,jsonb',
    'p_case_id,p_revision,p_request_id,p_action,p_result', 'boolean', 'read'],
  [confirmations, 'public', 'assisted_bill_resolve_local', 'uuid,integer,uuid,text,date,text',
    'p_case_id,p_revision,p_request_id,p_action,p_confirmation_date,p_time_zone', 'uuid', 'action'],
  [confirmations, 'public', 'assisted_bill_resolve', 'uuid,integer,uuid,text,date',
    'p_case_id,p_revision,p_request_id,p_action,p_confirmation_date', 'uuid', 'action', 'NULL::date'],
  [verification, 'public', 'automated_savings_bindings_ready', 'uuid,uuid,uuid,uuid,text,uuid,uuid,timestamptz',
    'p_household_id,p_user_id,p_source_id,p_destination_id,p_provider,p_source_generation,p_destination_generation,p_now',
    'boolean', 'internal'],
  [intake, 'public', 'assisted_bill_request', 'uuid', 'p_case_id', 'jsonb', 'read'],
  [desk, 'public', 'assisted_bill_staff_shift', 'boolean', 'p_on_duty', 'timestamptz', 'action'],
  [playbooks, 'public', 'assisted_bill_options', 'uuid,timestamptz,text',
    'p_bill_id,p_plan_revision,p_kind', 'jsonb', 'read'],
  [playbooks, 'public', 'assisted_bill_submit', 'uuid,uuid,timestamptz,text,jsonb,integer',
    'p_case_id,p_bill_id,p_plan_revision,p_kind,p_provider,p_consent_version', 'uuid', 'action'],
  [playbooks, 'public', 'assisted_bill_staff_prepare_contact', 'uuid,integer,text',
    'p_case_id,p_revision,p_reference', 'jsonb', 'action'],
  [assistedBills, 'bill_concierge', 'provider_view', 'bill_concierge.providers', 'p', 'jsonb', 'immutable'],
  [assistedBills, 'bill_concierge', 'provider_supports', 'bill_concierge.providers,text,text',
    'p,requested,currency', 'boolean', 'immutable'],
  [playbooks, 'bill_concierge', 'provider_scope', 'bill_concierge.providers', 'p', 'jsonb', 'immutable'],
  [playbooks, 'bill_concierge', 'provider_option', 'bill_concierge.providers', 'p', 'jsonb', 'immutable'],
  [playbooks, 'bill_concierge', 'playbook_state', 'bill_concierge.providers,timestamptz', 'p,checked_at', 'text', 'internal'],
  [playbooks, 'bill_concierge', 'revise_provider_scope', '', '', 'trigger', 'operator'],
  [playbooks, 'bill_concierge', 'approve_provider_playbook', 'text,jsonb,date,date',
    'provider_id,approved_scope,reviewed_on,review_through', 'void', 'operator'],
  [playbooks, 'bill_concierge', 'scope_is_current_at', 'bill_concierge.cases,timestamptz', 'c,checked_at', 'boolean', 'internal'],
  [playbooks, 'bill_concierge', 'scope_is_current', 'bill_concierge.cases', 'c', 'boolean', 'internal'],
  [playbooks, 'bill_concierge', 'intake_is_open_at', 'uuid,timestamptz', 'actor,checked_at', 'boolean', 'internal'],
  [playbooks, 'bill_concierge', 'intake_is_open', 'uuid', 'actor', 'boolean', 'internal'],
  [playbooks, 'public', 'assisted_bill_staff_case', 'uuid,integer,uuid,text,jsonb',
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
    const language = callable || kind === 'operator' ? 'plpgsql' : 'sql';
    const volatility = kind === 'immutable' ? 'i' : ['action', 'operator', 'internal-write'].includes(kind) ? 'v' : 's';
    const fallback = defaultValue ? `'${defaultValue}'` : 'null';
    return `('${schema}.${name}(${args})', '${names}', '${result}'::regtype, ${callable},
      '${language}', '${volatility}', ${fallback}, '${migrationDigest(file, name, schema)}')`;
  }).join(',\n      ');
  return `
  exists (select 1 from supabase_migrations.schema_migrations where version = '20261225170000')
  and exists (select 1 from supabase_migrations.schema_migrations where version = '20261225171000')
  and exists (select 1 from supabase_migrations.schema_migrations where version = '20261225213500')
  and exists (select 1 from supabase_migrations.schema_migrations where version = '20261226061000')
  and exists (select 1 from supabase_migrations.schema_migrations where version = '20261226102500')
  and exists (select 1 from supabase_migrations.schema_migrations where version = '20261226172100')
  and exists (
    select 1 from pg_catalog.pg_trigger t
    where t.tgrelid = to_regclass('bill_concierge.providers')
      and t.tgname = 'bill_concierge_revise_provider_scope'
      and t.tgfoid = to_regprocedure('bill_concierge.revise_provider_scope()')
      and t.tgenabled in ('O', 'A') and t.tgtype = 19 and not t.tgisinternal
      and t.tgnargs = 0 and t.tgattr = ''::int2vector and t.tgqual is null
  )
  and not exists (
    select 1 from (values ('anon'), ('authenticated'), ('service_role')) api(name)
    where has_table_privilege(api.name, to_regclass('bill_concierge.providers'), 'INSERT,UPDATE,DELETE,TRUNCATE')
       or has_any_column_privilege(api.name, to_regclass('bill_concierge.providers'), 'INSERT,UPDATE')
  )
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
      ('public.assisted_bill_request(uuid)', 'bill_concierge.owner_view(bill_concierge.cases)'),
      ('public.assisted_bill_history(uuid)', 'bill_concierge.owner_view(bill_concierge.cases)'),
      ('bill_concierge.owner_view(bill_concierge.cases)', 'bill_concierge.current_scope(uuid,uuid,uuid,timestamptz,uuid,text)'),
      ('${localResolution}', '${timeZone}'),
      ('${localResolution}', 'bill_concierge.identity()'),
      ('${localResolution}', 'bill_concierge.replayed(bill_concierge.cases,uuid,uuid,text,jsonb)'),
      ('${localResolution}', '${eventWriter}'),
      ('${staffAction}', '${eventWriter}'),
      ('${publicationRead}', 'bill_concierge.staff_identity()'),
      ('${publicationRead}', 'bill_concierge.is_enabled()'),
      ('${publicationRead}', 'bill_concierge.shift_end_for_request(uuid)'),
      ('${publicationRead}', 'bill_concierge.scope_is_current_at(bill_concierge.cases,timestamptz)'),
      ('${staffAction}', 'bill_concierge.scope_is_current_at(bill_concierge.cases,timestamptz)'),
      ('public.assisted_bill_submit(uuid,uuid,timestamptz,text,jsonb,integer)', 'bill_concierge.intake_is_open_at(uuid,timestamptz)'),
      ('public.assisted_bill_options(uuid,timestamptz,text)', 'bill_concierge.playbook_state(bill_concierge.providers,timestamptz)'),
      ('public.assisted_bill_staff_prepare_contact(uuid,integer,text)', 'bill_concierge.scope_is_current_at(bill_concierge.cases,timestamptz)')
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
    ) as expected(signature, names, result_type, callable, language, volatility, default_value, digest)
    where not exists (
      select 1 from pg_catalog.pg_proc rpc
      join pg_catalog.pg_language lang on lang.oid = rpc.prolang
      where rpc.oid = to_regprocedure(expected.signature) and rpc.prokind = 'f'
        and rpc.proargnames is not distinct from string_to_array(nullif(expected.names, ''), ',') and rpc.proargmodes is null
        and rpc.pronargdefaults = case when expected.default_value is null then 0 else 1 end and rpc.provariadic = 0
        and pg_catalog.pg_get_expr(rpc.proargdefaults, 0) is not distinct from expected.default_value
        and rpc.prorettype = expected.result_type and not rpc.proretset
        and rpc.prosecdef = expected.callable and not rpc.proisstrict and not rpc.proleakproof
        and rpc.proparallel = 'u' and rpc.proconfig = array['search_path=""']
        and lang.lanname = expected.language
        and rpc.provolatile::text = expected.volatility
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
