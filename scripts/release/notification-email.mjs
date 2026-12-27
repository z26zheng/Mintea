// Inspect the deployed authorization boundary without loading a recipient,
// preference, suppression, provider key or unsubscribe token.
const release = '20261228063000';
const migration = `${release}_limit_optional_notification_email.sql`;
const applied = `exists (select 1 from supabase_migrations.schema_migrations where version = '${release}')`;
const oldStatus = '20261221011500_recheck_notification_dispatch.sql';
const functions = [
  ['public', 'begin_notification_email_handoff', 'uuid,uuid,integer,integer,text,text',
    'p_delivery_id,p_recipient_user_id,p_version,p_attempt,p_email,p_token_digest', 'text', true],
  ['public', 'unsubscribe_notification_email', 'text', 'p_token_digest', 'boolean', true],
  ['mintea_mail', 'date_consent', '', '', 'trigger', false],
  ['public', 'notification_dispatch_status', 'uuid,uuid,integer,integer,text',
    'p_delivery_id,p_recipient_user_id,p_version,p_attempt,p_email', 'text', false, oldStatus],
];

export function notificationEmailGuard(migrationDigest) {
  const expected = functions.map(([schema, name, args, names, result, worker, file = migration]) =>
    `('${schema}.${name}(${args})','${names}','${result}'::regtype,${worker},${schema === 'public'},
      '${file === oldStatus ? 'sql' : 'plpgsql'}','${file === oldStatus ? 's' : 'v'}','${migrationDigest(file, name, schema)}')`
  ).join(',\n        ');
  return `
    (split_part(public.mintea_release_version(), '@', 1) < '${release}' or ${applied})
    and (not ${applied} or (
      exists (
        select 1 from pg_catalog.pg_class t
        join pg_catalog.pg_namespace n on n.oid = t.relnamespace
        where t.oid = to_regclass('mintea_mail.handoffs') and t.relkind = 'r' and t.relrowsecurity
          and t.relowner = n.nspowner
          and not exists (select 1 from pg_catalog.pg_policy where polrelid = t.oid)
          and not exists (select 1 from (values ('anon'),('authenticated'),('service_role')) api(role)
            where has_schema_privilege(api.role, n.oid, 'USAGE,CREATE')
              or has_table_privilege(api.role, t.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
              or has_any_column_privilege(api.role, t.oid, 'SELECT,INSERT,UPDATE,REFERENCES'))
          and exists (select 1 from pg_catalog.pg_constraint c
            where c.conrelid = t.oid and c.contype = 'p' and c.convalidated
              and pg_get_constraintdef(c.oid) = 'PRIMARY KEY (recipient_id, delivery_id, version)')
          and exists (select 1 from pg_catalog.pg_constraint c
            where c.conrelid = t.oid and c.contype = 'u' and c.convalidated
              and pg_get_constraintdef(c.oid) = 'UNIQUE (token_digest)')
          and exists (select 1 from pg_catalog.pg_constraint c
            where c.conrelid = t.oid and c.contype = 'f' and c.convalidated
              and c.confrelid = to_regclass('auth.users') and c.confdeltype = 'c' and c.conkey = array[1]::smallint[])
          and not exists (select 1 from (values ('recipient_id','uuid',true), ('delivery_id','uuid',true),
              ('version','integer',true), ('attempt','integer',true), ('first_at','timestamptz',true),
              ('last_at','timestamptz',true), ('token_digest','text',false), ('address_binding','bytea',false))
            field(name,type,required) where not exists (
              select 1 from pg_catalog.pg_attribute a where a.attrelid = t.oid and a.attname = field.name
                and a.atttypid = to_regtype(field.type) and not a.attisdropped and a.attnotnull = field.required
                and not a.atthasdef and a.attnum > 0))
      )
      and exists (select 1 from pg_catalog.pg_attribute a where a.attrelid = to_regclass('public.notification_preferences')
        and a.attname = 'email_enabled_since' and a.atttypid = 'timestamptz'::regtype and not a.attisdropped
        and not a.attnotnull and not a.atthasdef)
      and exists (select 1 from pg_catalog.pg_trigger t where t.tgrelid = to_regclass('public.notification_preferences')
        and t.tgname = 'notification_preferences_date_consent' and t.tgtype = 23 and t.tgenabled in ('O','A')
        and t.tgfoid = to_regprocedure('mintea_mail.date_consent()') and not t.tgisinternal
        and t.tgqual is null and t.tgnargs = 0 and t.tgattr = ''::int2vector)
      and not exists (select 1 from pg_catalog.pg_proc p where p.oid =
        to_regprocedure('public.begin_weekly_review_email_handoff(uuid,uuid,integer,integer,text)')
        and has_function_privilege('service_role', p.oid, 'EXECUTE'))
      and not exists (select 1 from (values
        ${expected}
      ) expected(signature,names,result,worker,definer,language,volatility,digest)
      where not exists (
        select 1 from pg_catalog.pg_proc p join pg_catalog.pg_language lang on lang.oid = p.prolang
        where p.oid = to_regprocedure(expected.signature) and p.prokind = 'f'
          and p.prosecdef = expected.definer and not p.proretset and not p.proisstrict and not p.proleakproof
          and p.proowner = (select relowner from pg_catalog.pg_class where oid = to_regclass('mintea_mail.handoffs'))
          and p.proargnames is not distinct from string_to_array(nullif(expected.names, ''), ',')
          and p.proargmodes is null and p.pronargdefaults = 0 and p.provariadic = 0 and p.proconfig = array['search_path=""']
          and lang.lanname = expected.language and p.provolatile::text = expected.volatility and p.prorettype = expected.result
          and encode(sha256(convert_to(replace(p.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') = expected.digest
          and has_function_privilege('service_role', p.oid, 'EXECUTE') = expected.worker
          and not has_function_privilege('anon', p.oid, 'EXECUTE')
          and not has_function_privilege('authenticated', p.oid, 'EXECUTE')
          and not exists (select 1 from pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) acl
            where acl.grantee <> p.proowner and acl.privilege_type = 'EXECUTE'
              and (acl.is_grantable or not (expected.worker and acl.grantee = 'service_role'::regrole::oid)))
          and not exists (select 1 from pg_catalog.pg_proc other
            where other.pronamespace = p.pronamespace and other.proname = p.proname and other.oid <> p.oid)
      ))
    ))`;
}
