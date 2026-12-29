// Inspect the private queue and scheduler boundary without reading a single notice.
import { recipientApplied, recipientMigration } from './optional-email.mjs';

const release = '20261228067000';
const migration = release + '_confirm_family_access_changes.sql';
const applied = `exists (select 1 from supabase_migrations.schema_migrations where version = '${release}')`;
const groupingRelease = '20261228068000';
const groupingMigration = groupingRelease + '_coalesce_unsent_family_notices.sql';
const groupingApplied = `exists (select 1 from supabase_migrations.schema_migrations where version = '${groupingRelease}')`;
const addressRelease = '20261228076000';
const addressMigration = addressRelease + '_recheck_family_notice_address.sql';
const addressApplied = `exists (select 1 from supabase_migrations.schema_migrations where version = '${addressRelease}')`;
const capacityRelease = '20261228081000';
const capacityMigration = capacityRelease + '_protect_product_email_capacity.sql';
const capacityApplied = `exists (select 1 from supabase_migrations.schema_migrations where version = '${capacityRelease}')`;
const choiceRelease = '20261228082000';
const choiceMigration = choiceRelease + '_guard_alert_email_choices.sql';
const choiceApplied = `exists (select 1 from supabase_migrations.schema_migrations where version = '${choiceRelease}')`;
const functions = [
  ['mintea_mail', 'queue_access', 'uuid,uuid,uuid,text,text', 'p_household,p_recipient,p_membership,p_kind,p_message', 'void', false],
  ['mintea_mail', 'observe_role_change', '', '', 'trigger', false],
  ['mintea_mail', 'observe_sharing_change', '', '', 'trigger', false],
  ['public', 'queue_family_member_joined_notification', '', '', 'trigger', false],
  ['public', 'access_notice_page', '', '', 'jsonb', true],
  ['public', 'prune_notification_email_history', '', '', 'jsonb', true],
  ['public', 'record_tagged_notification_email_feedback', 'uuid,text,text,text',
    'p_provider_id,p_email,p_reason,p_reference', 'text', true],
  ['public', 'begin_access_notice_handoff', 'uuid,uuid,uuid,text,integer,text,text',
    'p_id,p_recipient_id,p_household_id,p_kind,p_attempt,p_email,p_payload_digest', 'text', true],
  ['public', 'finish_access_notice_handoff', 'uuid,uuid,integer,uuid', 'p_id,p_recipient_id,p_attempt,p_provider_id', 'boolean', true],
];

export function accessNoticeGuard(migrationDigest) {
  const expected = functions.map(([schema, name, args, names, result, worker]) => {
    const original = `'${migrationDigest(migration, name, schema)}'`;
    const previous = name === 'queue_access' || name === 'queue_family_member_joined_notification'
      ? `case when ${groupingApplied} then '${migrationDigest(groupingMigration, name, schema)}' else ${original} end`
      : name === 'begin_access_notice_handoff'
        ? `case when ${addressApplied} then '${migrationDigest(addressMigration, name, schema)}' else ${original} end`
        : name === 'prune_notification_email_history' || name === 'access_notice_page'
          ? `case when ${capacityApplied} then '${migrationDigest(capacityMigration, name, schema)}' else ${original} end`
          : original;
    const digest = name === 'record_tagged_notification_email_feedback'
      ? `case when ${recipientApplied} then '${migrationDigest(recipientMigration, name, schema)}' else ${previous} end`
      : name === 'queue_family_member_joined_notification'
      ? `case when ${choiceApplied} then '${migrationDigest(choiceMigration, name, schema)}' else ${previous} end`
      : previous;
    return `('${schema}.${name}(${args})','${names}','${result}'::regtype,${worker},${name !== 'queue_access'},${digest})`;
  }).join(',\n        ');
  return `
    (split_part(public.mintea_release_version(), '@', 1) < '${release}' or ${applied})
    and (split_part(public.mintea_release_version(), '@', 1) < '${groupingRelease}' or ${groupingApplied})
    and (split_part(public.mintea_release_version(), '@', 1) < '${addressRelease}' or ${addressApplied})
    and (not ${addressApplied} or ${groupingApplied})
    and (not ${groupingApplied} or ${applied})
    and (not ${applied} or (
      exists (
        select 1 from pg_catalog.pg_class t join pg_catalog.pg_namespace n on n.oid = t.relnamespace
        where t.oid = to_regclass('mintea_mail.access_outbox') and t.relkind = 'r' and t.relrowsecurity
          and t.relowner = n.nspowner and not exists (select 1 from pg_catalog.pg_policy where polrelid = t.oid)
          and not exists (select 1 from (values ('anon'),('authenticated'),('service_role')) api(role)
            where has_schema_privilege(api.role, n.oid, 'USAGE,CREATE')
              or has_table_privilege(api.role, t.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
              or has_any_column_privilege(api.role, t.oid, 'SELECT,INSERT,UPDATE,REFERENCES'))
          and (select count(*) from pg_catalog.pg_attribute a
            where a.attrelid = t.oid and a.attnum > 0 and not a.attisdropped) = 9
          and not exists (select 1 from (values ('id','uuid',null), ('recipient_id','uuid',null),
              ('household_id','uuid',null), ('membership_token','uuid',null), ('kind','text',null),
              ('state','text','''pending''::text'), ('attempts','integer','0'),
              ('created_at','timestamptz','clock_timestamp()'), ('available_at','timestamptz','clock_timestamp()'))
            field(name,type,initial) where not exists (
              select 1 from pg_catalog.pg_attribute a left join pg_catalog.pg_attrdef d
                on d.adrelid = a.attrelid and d.adnum = a.attnum
              where a.attrelid = t.oid and a.attname = field.name and a.attnum > 0 and not a.attisdropped
                and a.atttypid = to_regtype(field.type) and a.attnotnull
                and pg_get_expr(d.adbin, d.adrelid) is not distinct from field.initial))
          and not exists (select 1 from (values ('PRIMARY KEY (id)'),
            ('CHECK (((attempts >= 0) AND (attempts <= 5)))'),
            ('CHECK ((kind = ANY (ARRAY[''role''::text, ''shared-reader''::text])))'),
            ('CHECK ((state = ANY (ARRAY[''pending''::text, ''sending''::text, ''sent''::text, ''held''::text, ''grouped''::text])))')
          ) expected(definition) where not exists (
            select 1 from pg_catalog.pg_constraint c where c.conrelid = t.oid and c.contype in ('p','c')
              and c.convalidated and not c.condeferrable and pg_get_constraintdef(c.oid) = expected.definition))
          and not exists (select 1 from (values ('id','public.notifications'),('recipient_id','auth.users'),
            ('household_id','public.households')) fk(field,relation) where not exists (
              select 1 from pg_catalog.pg_constraint c
              join pg_catalog.pg_attribute src on src.attrelid = t.oid and src.attnum = c.conkey[1]
              join pg_catalog.pg_attribute dest on dest.attrelid = c.confrelid and dest.attnum = c.confkey[1]
              where c.conrelid = t.oid and c.contype = 'f' and c.confdeltype = 'c' and c.convalidated
                and c.confrelid = to_regclass(fk.relation) and cardinality(c.conkey) = 1
                and src.attname = fk.field and dest.attname = 'id'))
      )
      and exists (select 1 from pg_catalog.pg_policy policy
        where policy.polrelid = to_regclass('public.notifications')
          and policy.polname = 'notifications_current_in_app_preferences'
          and not policy.polpermissive and policy.polcmd = 'r'
          and policy.polroles = array['authenticated'::regrole::oid]
          and replace(regexp_replace(pg_get_expr(policy.polqual,policy.polrelid), '[[:space:]]+', ' ', 'g'),
            'FROM public.notification_preferences ', 'FROM notification_preferences ') =
            $policy$((notification_kind = 'family-access'::text) OR ((notification_kind <> ALL (ARRAY['connection-health'::text, 'bill-due'::text, 'low-balance'::text, 'large-transaction'::text])) AND COALESCE(( SELECT preference.in_app_enabled FROM notification_preferences preference WHERE ((preference.user_id = ( SELECT auth.uid() AS uid)) AND (preference.notification_kind = notifications.notification_kind))), true)))$policy$)
      and not exists (select 1 from (values
        ('public.household_members','household_members_notification_joined',5,'public.queue_family_member_joined_notification()',null,null),
        ('public.household_members','mintea_family_role_notice',17,'mintea_mail.observe_role_change()',null,null),
        ('public.accounts','mintea_family_sharing_notice',16,'mintea_mail.observe_sharing_change()','old_accounts','new_accounts')
      ) expected(relation,name,kind,fn,old_name,new_name) where not exists (
        select 1 from pg_catalog.pg_trigger t where t.tgrelid = to_regclass(expected.relation)
          and t.tgname = expected.name and t.tgtype = expected.kind and t.tgenabled in ('O','A')
          and t.tgfoid = to_regprocedure(expected.fn) and not t.tgisinternal and t.tgattr = ''::int2vector
          and t.tgqual is null and t.tgnargs = 0 and t.tgoldtable::text is not distinct from expected.old_name
          and t.tgnewtable::text is not distinct from expected.new_name))
      and not exists (select 1 from (values
        ${expected}
      ) expected(signature,names,result,worker,definer,digest)
      where not exists (
        select 1 from pg_catalog.pg_proc p join pg_catalog.pg_language lang on lang.oid = p.prolang
        where p.oid = to_regprocedure(expected.signature) and p.prokind = 'f'
          and p.prosecdef = expected.definer and not p.proretset and not p.proisstrict and not p.proleakproof
          and p.proowner = (select relowner from pg_catalog.pg_class where oid = to_regclass('mintea_mail.access_outbox'))
          and p.proargnames is not distinct from string_to_array(nullif(expected.names, ''), ',')
          and p.proargmodes is null and p.pronargdefaults = 0 and p.provariadic = 0 and p.proconfig = array['search_path=""']
          and lang.lanname = 'plpgsql' and p.provolatile = 'v' and p.prorettype = expected.result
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
