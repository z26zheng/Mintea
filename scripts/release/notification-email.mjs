// Inspect the deployed authorization boundary without loading a recipient,
// preference, suppression, provider key or unsubscribe token.
import { legacyHoldMigration, plaidCutoverRelease } from './privacy-guards.mjs';
import { optionalEmailSchemaSql, recipientApplied, recipientMigration, recipientRelease, recipientSchemaSql } from './optional-email.mjs';

export { optionalEmailHeldSql } from './optional-email.mjs';

// Reloading a dumped CHECK can flatten the nested BETWEEN. Only this
// pair of complete definitions preserves every condition on an attempt.
const admittedBounds = '(cardinality(admitted_attempts) >= 1) AND (cardinality(admitted_attempts) <= 5)';
const admittedChecks = [`(${admittedBounds})`, admittedBounds].map(range =>
  `'CHECK ((((admitted_attempts IS NULL) = (address_binding IS NULL)) AND ((admitted_attempts IS NULL) OR (${range} AND (admitted_attempts <@ ARRAY[1, 2, 3, 4, 5]) AND (admitted_attempts[cardinality(admitted_attempts)] = attempt)))))'`).join(',\n                ');

const release = '20261228063000';
const migration = `${release}_limit_optional_notification_email.sql`;
const applied = `exists (select 1 from supabase_migrations.schema_migrations where version = '${release}')`;
const quietRelease = '20261228070000';
const quietMigration = quietRelease + '_set_alert_quiet_hours.sql';
const quietApplied = `exists (select 1 from supabase_migrations.schema_migrations where version = '${quietRelease}')`;
const coordinationRelease = '20261228071000';
const coordinationMigration = coordinationRelease + '_coordinate_alert_delivery.sql';
const coordinationApplied = `exists (select 1 from supabase_migrations.schema_migrations where version = '${coordinationRelease}')`;
const reviewRelease = '20261228075000';
const reviewMigration = reviewRelease + '_acknowledge_weekly_review.sql';
const reviewApplied = `exists (select 1 from supabase_migrations.schema_migrations where version = '${reviewRelease}')`;
const priorityRelease = '20261228077000';
const priorityMigration = priorityRelease + '_recheck_alert_priority.sql';
const priorityApplied = `exists (select 1 from supabase_migrations.schema_migrations where version = '${priorityRelease}')`;
const holdApplied = `exists (select 1 from supabase_migrations.schema_migrations where version = '${plaidCutoverRelease}')`;
const recheckRelease = '20261228079000';
const recheckMigration = recheckRelease + '_recheck_optional_notification_priority.sql';
const recheckApplied = `exists (select 1 from supabase_migrations.schema_migrations where version = '${recheckRelease}')`;
const outcomeRelease = '20261228080000';
const outcomeMigration = outcomeRelease + '_track_notification_delivery_outcomes.sql';
const outcomeApplied = `exists (select 1 from supabase_migrations.schema_migrations where version = '${outcomeRelease}')`;
export const capacityRelease = '20261228081000';
const capacityMigration = capacityRelease + '_protect_product_email_capacity.sql';
const capacityApplied = `exists (select 1 from supabase_migrations.schema_migrations where version = '${capacityRelease}')`;
const choiceRelease = '20261228082000';
const choiceMigration = choiceRelease + '_guard_alert_email_choices.sql';
const choiceApplied = `exists (select 1 from supabase_migrations.schema_migrations where version = '${choiceRelease}')`;
const handoffRelease = '20261228083000';
const handoffMigration = handoffRelease + '_recheck_alert_handoff.sql';
const handoffApplied = `exists (select 1 from supabase_migrations.schema_migrations where version = '${handoffRelease}')`;
const handoffChanges = new Set(['alert_source_at', 'begin_notification_email_handoff', 'reserve_capacity']);
const waitingRelease = '20261228084000';
const waitingMigration = waitingRelease + '_recheck_waiting_alert_priority.sql';
const waitingApplied = `exists (select 1 from supabase_migrations.schema_migrations where version = '${waitingRelease}')`;
export const optionalEmailRelease = '20261228090000';
const withdrawalMigration = optionalEmailRelease + '_control_optional_email_withdrawal.sql';
const withdrawalApplied = `exists (select 1 from supabase_migrations.schema_migrations where version = '${optionalEmailRelease}')`;
const withdrawalChanges = new Set(['prune_handoffs', 'unsubscribe_notification_email']);
const recipientChanges = new Set([...withdrawalChanges, 'optional_withdrawal_until', 'record_notification_email_outcome',
  'consent_optional_notification_email', 'end_optional_consent']);
const mailChangesRelease = '20261229012000';
const mailChangesMigration = mailChangesRelease + '_coordinate_optional_email_changes.sql';
const mailChangesApplied = `exists (select 1 from supabase_migrations.schema_migrations where version = '${mailChangesRelease}')`;
const mailChanges = new Set(['end_optional_consent', 'legacy_email_choice', 'unsubscribe_notification_email',
  'record_notification_email_outcome']);
const replacements = new Map([
  ['assign_consent', [choiceApplied, choiceMigration]],
  ['begin_notification_email_handoff', [choiceApplied, choiceMigration]],
  ['reserve_capacity', [choiceApplied, choiceMigration]],
  ['notification_connection_conditions', [holdApplied, legacyHoldMigration]],
  ['reserve', [recheckApplied, recheckMigration]],
  ['prune_handoffs', [outcomeApplied, outcomeMigration]],
  ['notification_email_page', [capacityApplied, capacityMigration]],
]);
const priorityChanges = new Set(['version_connection_notification', 'reopen_connection_notification',
  'due', 'reserve', 'begin_notification_email_handoff', 'notification_connection_conditions']);
const readerCalls = new Set(['open_native_push_delivery', 'mark_connection_notification_read', 'acknowledge_weekly_review',
  'set_alert_email_preference', 'set_weekly_review_preference', 'read_optional_email_consent_offer',
  'consent_optional_notification_email']);
const reopen = '20261221005000_keep_notification_delivery_current.sql';
const oldStatus = '20261221011500_recheck_notification_dispatch.sql';
const oldCancel = '20261221001600_private_alert_controls.sql';
const weekly = '20261221012100_private_weekly_review_reminders.sql';
const scope = '20261221013800_channel_alert_eligibility.sql';
const nativePush = '20261221013300_native_push.sql';
const currentArgs = 'uuid,uuid,integer,integer';
const currentNames = 'p_delivery_id,p_recipient_user_id,p_version,p_attempt';
const handoffArgs = 'uuid,uuid,uuid,integer,integer,text,text,text';
const handoffNames = 'p_delivery_id,p_recipient_user_id,p_household_id,p_version,p_attempt,p_email,p_token_digest,p_payload_digest';
const functions = [
  ['mintea_mail', 'pending_acceptance_current', 'mintea_mail.handoffs,timestamptz', 'h,moment', 'boolean', false,
    recipientMigration, ['sql', 'i', false]],
  ['public', 'begin_notification_email_handoff', handoffArgs + ',uuid', handoffNames + ',p_sender_review_id', 'text', true,
    withdrawalMigration, ['plpgsql', 'v', true]],
  ['public', 'read_optional_email_review', '', '', 'jsonb', true, withdrawalMigration, ['sql', 'v', true]],
  ['public', 'read_optional_email_consent_offer', '', '', 'jsonb', false, withdrawalMigration, ['sql', 'v', true]],
  ['public', 'consent_optional_notification_email', 'uuid,uuid,text,uuid,text,uuid',
    'p_user_id,p_household_id,p_kind,p_expected,p_disclosure,p_review_id', 'void', false, withdrawalMigration, ['plpgsql', 'v', true]],
  ['mintea_mail', 'optional_sender_review_identity', '', '', 'trigger', false, withdrawalMigration, ['plpgsql', 'v', false]],
  ['mintea_mail', 'end_optional_consent', '', '', 'trigger', false, withdrawalMigration, ['plpgsql', 'v', true]],
  ['mintea_mail', 'optional_withdrawal_until', 'mintea_mail.handoffs', 'h', 'timestamptz', false,
    withdrawalMigration, ['sql', 'i', false]],
  ['mintea_mail', 'higher_priority_connection_at', 'uuid,uuid,text,text,timestamptz',
    'p_user_id,p_household_id,p_kind,p_severity,p_at', 'boolean', false, waitingMigration],
  ['mintea_mail', 'budget_notification_conditions', 'uuid,uuid,date',
    'p_household_id,p_recipient_user_id,p_reporting_day,key,severity,icon,title,message,action_label,payload,accounts',
    'record', false, handoffMigration],
  ['public', 'refresh_budget_notifications', 'uuid,uuid',
    'p_household_id,p_recipient_user_id,month,upserted,resolved', 'record', true, handoffMigration],
  ['public', 'set_alert_email_preference', 'uuid,uuid,text,boolean,uuid',
    'p_user_id,p_household_id,p_kind,p_enabled,p_expected', 'void', false, choiceMigration],
  ['public', 'set_weekly_review_preference', 'boolean,boolean',
    'p_in_app_enabled,p_email_enabled', 'void', false, choiceMigration],
  ['mintea_mail', 'lock_suppression_address', '', '', 'trigger', false, choiceMigration],
  ['mintea_mail', 'legacy_email_choice', '', '', 'trigger', false, choiceMigration],
  ['mintea_mail', 'quiet_at', 'text,time,time,timestamptz', 'p_zone,p_start,p_end,p_at', 'boolean', false, choiceMigration],
  ['mintea_mail', 'family_event_key', 'boolean,uuid,uuid', 'p_joined,p_reader,p_membership', 'text', false, choiceMigration],
  ['mintea_mail', 'family_event_current', 'public.notifications', 'p_notice', 'boolean', false, choiceMigration],
  ['public', 'queue_family_member_left_notification', '', '', 'trigger', false, choiceMigration],
  ['mintea_mail', 'alert_source_at', 'uuid,integer,uuid,uuid,boolean,timestamptz,boolean',
    'p_notification_id,p_version,p_user_id,p_household_id,p_for_delivery,p_at,p_email', 'text', false, choiceMigration],
  ['public', 'native_push_session_current', 'uuid,uuid,uuid', 'p_user_id,p_household_id,p_session_id', 'boolean', false, nativePush],
  ['public', 'native_push_request_session', '', '', 'uuid', false, nativePush],
  ['public', 'native_push_device_current', 'public.native_push_devices', 'device', 'boolean', false, nativePush],
  ['mintea_mail', 'review_key', 'uuid,uuid,date,text,timestamptz',
    'p_user_id,p_household_id,p_report_day,p_timezone,p_at', 'text', false, reviewMigration],
  ['public', 'acknowledge_weekly_review', 'uuid,uuid,date,text',
    'p_user_id,p_household_id,p_report_day,p_timezone', 'boolean', false, reviewMigration],
  ['mintea_mail', 'push_source_at', 'uuid,integer,uuid,uuid,boolean,timestamptz',
    'p_notification_id,p_version,p_user_id,p_household_id,p_for_delivery,p_at', 'text', false, priorityMigration],
  ['public', 'begin_native_push_handoff', 'uuid,uuid', 'p_user_id,p_household_id,id,token,attempt', 'record', true, priorityMigration],
  ['public', 'native_push_source_status', 'uuid,integer,uuid,uuid,boolean',
    'p_notification_id,p_version,p_user_id,p_household_id,p_for_delivery', 'text', false, priorityMigration],
  ['mintea_mail', 'reader_current', 'uuid,uuid,timestamptz', 'p_user_id,p_household_id,p_at', 'boolean', false, coordinationMigration],
  ['mintea_mail', 'bind_connection_read', '', '', 'trigger', false, coordinationMigration],
  ['public', 'refresh_connection_notifications', 'uuid,uuid', 'p_household_id,p_user_id', 'jsonb', true, coordinationMigration],
  ['public', 'mark_connection_notification_read', 'uuid,uuid,text,text',
    'p_user_id,p_household_id,p_key,p_severity', 'jsonb', false, coordinationMigration],
  ['public', 'notification_connection_conditions', 'uuid,uuid,timestamptz',
    'p_household_id,p_user_id,p_as_of,reconnect,critical,stale', 'record', true, coordinationMigration],
  ['public', 'open_native_push_delivery', 'uuid,uuid', 'p_id,p_device_id', 'text', false, coordinationMigration],
  ['public', 'version_connection_notification', '', '', 'trigger', false, coordinationMigration],
  ['public', 'reopen_connection_notification', '', '', 'trigger', false, reopen],
  ['public', 'notification_email_page', 'uuid,uuid', 'p_recipient_user_id,p_household_id', 'jsonb', true],
  ['public', 'begin_notification_email_handoff', handoffArgs, handoffNames, 'text', true],
  ['public', 'accept_notification_email_handoff', 'uuid,uuid,integer,integer,uuid',
    'p_delivery_id,p_recipient_user_id,p_version,p_attempt,p_provider_id', 'boolean', true],
  ['public', 'unsubscribe_notification_email', 'text', 'p_token_digest', 'boolean', true],
  ['public', 'record_notification_email_feedback', 'uuid,text,text', 'p_provider_id,p_email,p_reason', 'text', true],
  ['public', 'record_notification_email_outcome', 'uuid,text,text,timestamptz,text',
    'p_provider_id,p_email,p_outcome,p_occurred_at,p_reference', 'text', true, outcomeMigration],
  ['public', 'pause_notification_email_provider', 'integer', 'p_seconds', 'boolean', true, capacityMigration],
  ['mintea_mail', 'reserve_capacity', '', '', 'trigger', false, capacityMigration],
  ['mintea_mail', 'check_capacity', 'boolean,boolean', 'p_access,p_reserve', 'void', false, capacityMigration],
  ['mintea_mail', 'assign_consent', '', '', 'trigger', false],
  ['mintea_mail', 'bind_consent', '', '', 'trigger', false],
  ['mintea_mail', 'due', 'uuid,uuid,timestamptz', 'p_recipient_user_id,p_household_id,p_at', 'jsonb', false],
  ['mintea_mail', 'prune_handoffs', 'timestamptz', 'moment', 'integer', false],
  ['mintea_mail', 'reserve', handoffArgs, handoffNames, 'text', false],
  ['public', 'cancel_disabled_alert_email', '', '', 'trigger', false, oldCancel],
  ['public', 'enqueue_notification_email', '', '', 'trigger', false, weekly],
  ['public', 'suppress_handled_weekly_review_email', '', '', 'trigger', false, weekly],
  ['public', 'notification_delivery_is_current', currentArgs, currentNames, 'boolean', true, weekly],
  ['public', 'notification_delivery_scope_is_current', currentArgs, currentNames, 'boolean', false, scope],
  ['public', 'notification_dispatch_recipients', 'uuid,integer',
    'p_after_user_id,p_limit,user_id,household_id', 'record', true, weekly],
  ['public', 'notification_dispatch_status', 'uuid,uuid,integer,integer,text',
    'p_delivery_id,p_recipient_user_id,p_version,p_attempt,p_email', 'text', false, oldStatus],
];

export function notificationEmailGuard(migrationDigest) {
  const expected = functions.map(([schema, name, args, names, result, worker, file = migration, declaration]) => {
    const first = file === recipientMigration ? 'recipient' : file === withdrawalMigration ? 'withdrawal' : file === waitingMigration ? 'waiting'
      : file === handoffMigration ? 'handoff'
      : file === choiceMigration ? 'choice' : file === capacityMigration ? 'capacity' : file === outcomeMigration ? 'outcome'
      : file === reviewMigration || file === nativePush ? 'review' : file === priorityMigration ? 'priority'
      : file === coordinationMigration || file === reopen ? 'coordination' : 'initial';
    const original = `'${migrationDigest(file, name, schema)}'`;
    const prior = first !== 'withdrawal' && priorityChanges.has(name)
      ? `case when ${priorityApplied} then '${migrationDigest(priorityMigration, name, schema)}' else ${original} end`
      : original;
    const replacement = first === 'withdrawal' ? undefined : replacements.get(name);
    const existing = replacement
      ? `case when ${replacement[0]} then '${migrationDigest(replacement[1], name, schema)}' else ${prior} end`
      : prior;
    const byChoice = ['reserve', 'push_source_at'].includes(name)
      ? `case when ${choiceApplied} then '${migrationDigest(choiceMigration, name, schema)}' else ${existing} end`
      : existing;
    const byHandoff = first !== 'withdrawal' && handoffChanges.has(name)
      ? `case when ${handoffApplied} then '${migrationDigest(handoffMigration, name, schema)}' else ${byChoice} end`
      : byChoice;
    const byWaiting = ['reserve', 'reserve_capacity'].includes(name)
      ? `case when ${waitingApplied} then '${migrationDigest(waitingMigration, name, schema)}' else ${byHandoff} end`
      : byHandoff;
    const byWithdrawal = withdrawalChanges.has(name)
      ? `case when ${withdrawalApplied} then '${migrationDigest(withdrawalMigration, name, schema)}' else ${byWaiting} end`
      : byWaiting;
    const byRecipient = recipientChanges.has(name)
      ? `case when ${recipientApplied} then '${migrationDigest(recipientMigration, name, schema)}' else ${byWithdrawal} end`
      : byWithdrawal;
    const digest = mailChanges.has(name)
      ? `case when ${mailChangesApplied} then '${migrationDigest(mailChangesMigration, name, schema)}' else ${byRecipient} end`
      : byRecipient;
    const definer = name === 'legacy_email_choice'
      || (schema === 'public' && file !== nativePush && name !== 'native_push_source_status');
    const stable = file === nativePush || file === oldStatus || file === scope || (file === weekly && result !== 'trigger')
      || ['due', 'reader_current', 'review_key', 'native_push_source_status', 'push_source_at', 'alert_source_at',
        'family_event_key', 'family_event_current', 'higher_priority_connection_at'].includes(name)
      || (result === 'record' && !['begin_native_push_handoff', 'refresh_budget_notifications'].includes(name));
    const [language, volatility, securityDefiner] = declaration ?? [
      stable && name !== 'quiet_at' ? 'sql' : 'plpgsql', stable || name === 'quiet_at' ? 's' : 'v', definer,
    ];
    const oldHandoff = name === 'begin_notification_email_handoff' && args === handoffArgs;
    const signature = `'${schema}.${name}(${args})'`;
    const optIn = name === 'consent_optional_notification_email';
    const parameterNames = optIn
      ? `case when ${recipientApplied} then '${names},p_expected_email' else '${names}' end`
      : `'${names}'`;
    const currentSignature = optIn
      ? `case when ${recipientApplied} then '${schema}.${name}(${args},text)' else ${signature} end`
      : oldHandoff
      ? `case when ${withdrawalApplied} then 'mintea_mail.${name}(${args})' else ${signature} end`
      : signature;
    const currentWorker = oldHandoff ? `(not ${withdrawalApplied})` : worker;
    const withdrawalRoutine = first === 'withdrawal' || first === 'recipient' || oldHandoff || recipientChanges.has(name);
    return `(${currentSignature},${parameterNames},'${result}'::regtype,${currentWorker},
      ${securityDefiner},${readerCalls.has(name)},'${first}','${language}','${volatility}',${digest},${withdrawalRoutine})`;
  }).join(',\n        ');
  return `
    (split_part(public.mintea_release_version(), '@', 1) < '${release}' or ${applied})
    and (split_part(public.mintea_release_version(), '@', 1) < '${quietRelease}' or ${quietApplied})
    and (split_part(public.mintea_release_version(), '@', 1) < '${coordinationRelease}' or ${coordinationApplied})
    and (split_part(public.mintea_release_version(), '@', 1) < '${reviewRelease}' or ${reviewApplied})
    and (split_part(public.mintea_release_version(), '@', 1) < '${priorityRelease}' or ${priorityApplied})
    and (split_part(public.mintea_release_version(), '@', 1) < '${plaidCutoverRelease}' or ${holdApplied})
    and (split_part(public.mintea_release_version(), '@', 1) < '${recheckRelease}' or ${recheckApplied})
    and (split_part(public.mintea_release_version(), '@', 1) < '${outcomeRelease}' or ${outcomeApplied})
    and (split_part(public.mintea_release_version(), '@', 1) < '${capacityRelease}' or ${capacityApplied})
    and (split_part(public.mintea_release_version(), '@', 1) < '${choiceRelease}' or ${choiceApplied})
    and (split_part(public.mintea_release_version(), '@', 1) < '${handoffRelease}' or ${handoffApplied})
    and (split_part(public.mintea_release_version(), '@', 1) < '${waitingRelease}' or ${waitingApplied})
    and (split_part(public.mintea_release_version(), '@', 1) < '${optionalEmailRelease}' or ${withdrawalApplied})
    and (split_part(public.mintea_release_version(), '@', 1) < '${recipientRelease}' or ${recipientApplied})
    and (split_part(public.mintea_release_version(), '@', 1) < '${mailChangesRelease}' or ${mailChangesApplied})
    and (not ${mailChangesApplied} or ${recipientApplied})
    and (not ${recipientApplied} or (${withdrawalApplied} and (${recipientSchemaSql})))
    and (not ${withdrawalApplied} or (${waitingApplied} and (${optionalEmailSchemaSql})))
    and (not ${waitingApplied} or ${handoffApplied})
    and (not ${handoffApplied} or ${choiceApplied})
    and (not ${choiceApplied} or (${capacityApplied}
      and exists (select 1 from pg_catalog.pg_attribute a where a.attrelid = to_regclass('public.notification_preferences')
        and a.attname = 'email_choice_version' and a.atttypid = 'uuid'::regtype
        and not a.attisdropped and not a.attnotnull and not a.atthasdef)
      and not has_table_privilege('authenticated','public.notification_preferences','DELETE,TRUNCATE')
      and not has_table_privilege('anon','public.notification_preferences','DELETE,TRUNCATE')
      and exists (select 1 from pg_catalog.pg_trigger t
        where t.tgrelid = to_regclass('public.household_members') and t.tgname = 'household_members_notification_left'
          and t.tgenabled in ('O','A') and not t.tgisinternal and t.tgnargs = 0
          and t.tgfoid = to_regprocedure('public.queue_family_member_left_notification()')
          and t.tgtype = 9 and t.tgattr = ''::int2vector and t.tgqual is null
          and t.tgoldtable is null and t.tgnewtable is null)
      and not exists (select 1 from (values
        ('mail_legacy_email_lock', 'BEFORE'), ('mail_legacy_email_versions', 'AFTER')
      ) stage(name,timing) where not exists (
        select 1 from pg_catalog.pg_trigger t
          where t.tgrelid = to_regclass('public.notification_preferences') and t.tgname = stage.name
            and t.tgenabled in ('O','A') and not t.tgisinternal and t.tgnargs = 0
            and t.tgfoid = to_regprocedure('mintea_mail.legacy_email_choice()')
            and split_part(pg_get_triggerdef(t.oid),' EXECUTE FUNCTION ',1) =
              ('CREATE TRIGGER ' || stage.name || ' ' || stage.timing ||
                $trigger$ UPDATE OF email_enabled ON public.notification_preferences FOR EACH STATEMENT WHEN ((CURRENT_USER = 'authenticated'::name))$trigger$)))
      and exists (select 1 from pg_catalog.pg_trigger t
        where t.tgrelid = to_regclass('public.notification_email_suppressions')
          and t.tgname = 'mail_lock_suppression_address' and t.tgenabled in ('O','A') and not t.tgisinternal
          and t.tgfoid = to_regprocedure('mintea_mail.lock_suppression_address()') and t.tgnargs = 0 and t.tgqual is null
          and t.tgtype = 23 and t.tgattr::text = '1')
    ))
    and (not ${capacityApplied} or (${outcomeApplied}
      and exists (select 1 from pg_catalog.pg_trigger t
        where t.tgrelid = to_regclass('mintea_mail.handoffs')
          and t.tgname = 'mail_reserve_capacity' and t.tgenabled in ('O','A') and not t.tgisinternal
          and t.tgfoid = to_regprocedure('mintea_mail.reserve_capacity()') and t.tgnargs = 0 and t.tgqual is null
          and split_part(pg_get_triggerdef(t.oid),' EXECUTE FUNCTION ',1) =
            $trigger$CREATE TRIGGER mail_reserve_capacity BEFORE INSERT OR UPDATE OF admitted_attempts ON mintea_mail.handoffs FOR EACH ROW$trigger$)
      and not exists (select 1 from (values
        ('mintea_mail.send_capacity','PRIMARY KEY (singleton)'),
        ('mintea_mail.send_counts','PRIMARY KEY (bucket)')
      ) tables(name,pk) where not exists (
        select 1 from pg_catalog.pg_class t join pg_catalog.pg_namespace n on n.oid = t.relnamespace
        where t.oid = to_regclass(tables.name) and t.relkind = 'r' and t.relpersistence = 'p'
          and t.relrowsecurity and not t.relforcerowsecurity and t.relowner = n.nspowner
          and not exists (select 1 from pg_catalog.pg_policy where polrelid = t.oid)
          and not exists (select 1 from pg_catalog.pg_trigger where tgrelid = t.oid and not tgisinternal)
          and exists (select 1 from pg_catalog.pg_constraint c where c.conrelid = t.oid and c.contype = 'p'
            and c.convalidated and not c.condeferrable and pg_get_constraintdef(c.oid) = tables.pk)
          and not exists (select 1 from (values ('anon'),('authenticated'),('service_role')) api(role)
            where has_table_privilege(api.role,t.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
              or has_any_column_privilege(api.role,t.oid,'SELECT,INSERT,UPDATE,REFERENCES'))))
      and not exists (select 1 from (values
        ('send_capacity','singleton','boolean','CHECK (singleton)'),
        ('send_capacity','approved_until','timestamptz','CHECK (isfinite(approved_until))'),
        ('send_capacity','product_per_second','integer','CHECK (((product_per_second >= 0) AND (product_per_second <= 100)))'),
        ('send_capacity','product_24h','integer','CHECK ((product_24h >= 0))'),
        ('send_capacity','product_31d','integer','CHECK ((product_31d >= product_24h))'),
        ('send_capacity','optional_24h','integer','CHECK (((optional_24h >= 0) AND (optional_24h <= GREATEST(0, (product_24h - 1)))))'),
        ('send_capacity','optional_31d','integer','CHECK (((optional_31d >= optional_24h) AND (optional_31d <= GREATEST(0, (product_31d - 1)))))'),
        ('send_capacity','paused_until','timestamptz','CHECK (isfinite(paused_until))'),
        ('send_capacity','recent','timestamptz[]','CHECK ((cardinality(recent) <= 100))'),
        ('send_counts','bucket','timestamptz','CHECK (isfinite(bucket))'),
        ('send_counts','product','bigint','CHECK ((product >= 0))'),
        ('send_counts','optional','bigint','CHECK (((optional >= 0) AND (optional <= product)))')
      ) field(relation,name,type,definition) where not exists (
        select 1 from pg_catalog.pg_attribute a where a.attrelid = to_regclass('mintea_mail.' || field.relation)
          and a.attname = field.name and a.atttypid = to_regtype(field.type) and a.attnotnull
          and not a.attisdropped and not a.atthasdef and a.attnum > 0
          and exists (select 1 from pg_catalog.pg_constraint c where c.conrelid = a.attrelid
            and c.contype = 'c' and c.convalidated and pg_get_constraintdef(c.oid) = field.definition)))
    ))
    and (not ${outcomeApplied} or (${recheckApplied}
      and exists (select 1 from pg_catalog.pg_constraint c
        where c.conrelid = to_regclass('mintea_mail.handoffs') and c.contype = 'c' and c.convalidated
          and c.conname = 'mail_provider_outcome' and not c.condeferrable
          and pg_get_constraintdef(c.oid) =
            $mail_check$CHECK ((((provider_outcome IS NULL) AND (provider_outcome_at IS NULL)) OR ((provider_id IS NOT NULL) AND (provider_outcome IS NOT NULL) AND (provider_outcome = ANY (ARRAY['delivered'::text, 'delayed'::text, 'failed'::text, 'suppressed'::text])) AND (provider_outcome_at IS NOT NULL) AND isfinite(provider_outcome_at))))$mail_check$)
      and not exists (select 1 from (values ('provider_outcome','text'), ('provider_outcome_at','timestamptz'))
        field(name,type) where not exists (
          select 1 from pg_catalog.pg_attribute a where a.attrelid = to_regclass('mintea_mail.handoffs')
            and a.attname = field.name and a.atttypid = to_regtype(field.type) and not a.attisdropped
            and not a.attnotnull and not a.atthasdef and a.attnum > 0))
    ))
    and (not ${recheckApplied} or ${holdApplied})
    and (not ${holdApplied} or ${priorityApplied})
    and (not ${priorityApplied} or ${reviewApplied})
    and (not ${reviewApplied} or ${coordinationApplied})
    and (not ${coordinationApplied} or (${quietApplied}
      and exists (
        select 1 from pg_catalog.pg_attribute a join pg_catalog.pg_class t on t.oid = a.attrelid
        where t.oid = to_regclass('public.native_push_deliveries') and t.relrowsecurity
          and a.attname = 'weekly_opened_at' and a.atttypid = 'timestamptz'::regtype
          and not a.attisdropped and not a.attnotnull and not a.atthasdef
          and not exists (select 1 from (values ('anon'),('authenticated')) api(role)
            where has_any_column_privilege(api.role, t.oid, 'SELECT,INSERT,UPDATE,REFERENCES'))
      )
      and exists (select 1 from pg_catalog.pg_attribute a where a.attrelid = to_regclass('public.notification_states')
        and a.attname = 'connection_read_severity' and a.atttypid = 'text'::regtype and not a.attisdropped
        and not a.attnotnull and not a.atthasdef)
      and exists (select 1 from pg_catalog.pg_trigger t where t.tgrelid = to_regclass('public.notification_states')
        and t.tgname = 'notification_states_bind_connection_read' and t.tgenabled in ('O','A')
        and not t.tgisinternal and t.tgnargs = 0 and t.tgfoid = to_regprocedure('mintea_mail.bind_connection_read()')
        and split_part(pg_get_triggerdef(t.oid),' EXECUTE FUNCTION ',1) =
          $trigger$CREATE TRIGGER notification_states_bind_connection_read BEFORE INSERT OR UPDATE ON public.notification_states FOR EACH ROW WHEN ((new.connection_read_severity IS NOT NULL))$trigger$)
      and not exists (select 1 from (values
        ('notifications_version_connection_condition','public.version_connection_notification()',
          $trigger$CREATE TRIGGER notifications_version_connection_condition BEFORE UPDATE ON public.notifications FOR EACH ROW WHEN (((old.notification_kind = 'connection-health'::text) AND (new.notification_kind = 'connection-health'::text)))$trigger$),
        ('notifications_reopen_connection_condition','public.reopen_connection_notification()',
          $trigger$CREATE TRIGGER notifications_reopen_connection_condition AFTER UPDATE ON public.notifications FOR EACH ROW WHEN (((old.notification_kind = 'connection-health'::text) AND (new.resolved_at IS NULL) AND (new.version > old.version)))$trigger$)
      ) expected(name,fn,event) where not exists (
        select 1 from pg_catalog.pg_trigger t where t.tgrelid = to_regclass('public.notifications')
          and t.tgname = expected.name and t.tgfoid = to_regprocedure(expected.fn)
          and t.tgenabled in ('O','A') and not t.tgisinternal and t.tgnargs = 0
          and split_part(pg_get_triggerdef(t.oid),' EXECUTE FUNCTION ',1) = expected.event))
    ))
    and (not ${quietApplied} or (${applied} and exists (
      select 1 from pg_catalog.pg_proc p join pg_catalog.pg_language lang on lang.oid = p.prolang
      where p.oid = to_regprocedure('public.set_alert_quiet_hours(uuid,uuid,text,text,text,jsonb)')
        and p.prokind = 'f' and lang.lanname = 'plpgsql' and p.provolatile = 'v' and p.prosecdef
        and p.proowner = (select relowner from pg_catalog.pg_class where oid = to_regclass('mintea_mail.handoffs'))
        and p.proargnames = array['p_user_id','p_household_id','p_timezone','p_start','p_end','p_expected']
        and p.prorettype = 'void'::regtype and not p.proretset and not p.proisstrict and not p.proleakproof
        and p.proargmodes is null and p.proallargtypes is null and p.pronargdefaults = 0 and p.provariadic = 0
        and p.proparallel = 'u' and p.proconfig = array['search_path=""']
        and encode(sha256(convert_to(replace(p.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') =
          '${migrationDigest(quietMigration, 'set_alert_quiet_hours')}'
        and has_function_privilege('authenticated', p.oid, 'EXECUTE')
        and not has_function_privilege('anon', p.oid, 'EXECUTE')
        and not has_function_privilege('service_role', p.oid, 'EXECUTE')
        and not exists (select 1 from pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) acl
          where acl.grantee <> p.proowner and acl.privilege_type = 'EXECUTE'
            and (acl.is_grantable or acl.grantee <> 'authenticated'::regrole::oid))
        and not exists (select 1 from pg_catalog.pg_proc other
          where other.pronamespace = p.pronamespace and other.proname = p.proname and other.oid <> p.oid)
    )))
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
            where c.conrelid = t.oid and c.contype = 'c' and c.conname = 'mail_admitted'
              and c.convalidated and not c.condeferrable and pg_get_constraintdef(c.oid) in (
                ${admittedChecks}))
          and not exists (select 1 from (values
            ('UNIQUE (token_digest)'), ('UNIQUE (provider_id)'), ('UNIQUE (feedback_reference)'),
            ('CHECK ((((feedback_reference IS NULL) = (address_binding IS NULL)) AND ((feedback_reference IS NULL) OR (feedback_reference = encode(sha256(convert_to((((''mintea-mail:v1:''::text || (delivery_id)::text) || '':''::text) || (version)::text), ''UTF8''::name)), ''hex''::text)))))'),
            ('CHECK ((version > 0))'), ('CHECK ((attempt >= 0))'), ('CHECK ((last_at >= first_at))'),
            ('CHECK ((octet_length(address_binding) = 32))'),
            ('CHECK ((payload_digest ~ ''^[a-f0-9]{64}$''::text))'),
            ('CHECK ((token_digest ~ ''^[a-f0-9]{64}$''::text))'),
            ('CHECK (((token_digest IS NULL) = (consents IS NULL)))'),
            ('CHECK (((NOT access_notice) OR (token_digest IS NULL)))'),
            ('CHECK ((((address_binding IS NULL) = ((payload_digest IS NULL) AND (provider_id IS NULL))) AND ((token_digest IS NULL) OR (payload_digest IS NOT NULL))))')
          ) expected(definition) where not exists (
            select 1 from pg_catalog.pg_constraint c where c.conrelid = t.oid and c.contype in ('c','u')
              and c.convalidated and not c.condeferrable and pg_get_constraintdef(c.oid) = expected.definition))
          and exists (select 1 from pg_catalog.pg_constraint c
            where c.conrelid = t.oid and c.contype = 'f' and c.convalidated
              and c.confrelid = to_regclass('auth.users') and c.confdeltype = 'c' and c.conkey = array[1]::smallint[])
          and exists (select 1 from pg_catalog.pg_attribute a join pg_catalog.pg_attrdef d
            on d.adrelid = a.attrelid and d.adnum = a.attnum
            where a.attrelid = t.oid and a.attname = 'access_notice' and a.atttypid = 'boolean'::regtype
              and a.attnotnull and not a.attisdropped and pg_get_expr(d.adbin, d.adrelid) = 'false')
          and not exists (select 1 from (values ('recipient_id','uuid',true), ('delivery_id','uuid',true),
              ('version','integer',true), ('attempt','integer',true), ('first_at','timestamptz',true),
              ('last_at','timestamptz',true), ('token_digest','text',false), ('address_binding','bytea',false),
              ('feedback_reference','text',false), ('admitted_attempts','integer[]',false),
              ('payload_digest','text',false), ('consents','jsonb',false), ('provider_id','uuid',false),
              ('bounced_at','timestamptz',false), ('complained_at','timestamptz',false))
            field(name,type,required) where not exists (
              select 1 from pg_catalog.pg_attribute a where a.attrelid = t.oid and a.attname = field.name
                and a.atttypid = to_regtype(field.type) and not a.attisdropped and a.attnotnull = field.required
                and not a.atthasdef and a.attnum > 0))
      )
      and exists (select 1 from pg_catalog.pg_attribute a join pg_catalog.pg_attrdef d
        on d.adrelid = a.attrelid and d.adnum = a.attnum
        where a.attrelid = to_regclass('public.notification_preferences') and a.attname = 'email_enabled'
          and a.atttypid = 'boolean'::regtype and a.attnotnull and not a.attisdropped
          and a.attgenerated = '' and pg_get_expr(d.adbin,d.adrelid) = 'false')
      and not exists (select 1 from (values ('public.notification_preferences'), ('public.notification_deliveries'))
        expected(relation) where not exists (select 1 from pg_catalog.pg_attribute a
          where a.attrelid = to_regclass(expected.relation) and a.attname = 'email_consent_id'
            and a.atttypid = 'uuid'::regtype and not a.attisdropped and not a.attnotnull and not a.atthasdef))
      and not exists (select 1 from (values
        ('public.notifications','notifications_enqueue_email',5,'public.enqueue_notification_email()',''),
        ('public.notification_preferences','notification_preferences_assign_consent',23,'mintea_mail.assign_consent()',''),
        ('public.notification_deliveries','notification_deliveries_bind_consent',23,'mintea_mail.bind_consent()',''),
        ('public.notification_preferences','notification_preferences_cancel_email',25,'public.cancel_disabled_alert_email()','3 2 1')
      ) expected(relation,name,kind,fn,columns) where not exists (
        select 1 from pg_catalog.pg_trigger t where t.tgrelid = to_regclass(expected.relation)
          and t.tgname = expected.name and t.tgtype = expected.kind and t.tgenabled in ('O','A')
          and t.tgfoid = to_regprocedure(expected.fn) and not t.tgisinternal
          and t.tgqual is null and t.tgnargs = 0 and t.tgattr::text = expected.columns))
      and exists (select 1 from pg_catalog.pg_trigger t
        where t.tgrelid = to_regclass('public.notification_states')
          and t.tgname = 'notification_states_suppress_weekly_review_email'
          and t.tgenabled in ('O','A') and not t.tgisinternal and t.tgnargs = 0
          and t.tgfoid = to_regprocedure('public.suppress_handled_weekly_review_email()')
          -- The function above is checked by OID. Its printed schema varies
          -- with search_path, while the event, columns and predicate must match.
          and split_part(pg_get_triggerdef(t.oid),' EXECUTE FUNCTION ',1) =
            $trigger$CREATE TRIGGER notification_states_suppress_weekly_review_email AFTER INSERT OR UPDATE OF read_at, dismissed_at, dismissed_until ON public.notification_states FOR EACH ROW WHEN (((new.notification_key ~~ 'weekly-review:%'::text) AND ((new.read_at IS NOT NULL) OR (new.dismissed_at IS NOT NULL) OR (new.dismissed_until IS NOT NULL))))$trigger$)
      and not exists (select 1 from pg_catalog.pg_proc p where p.oid =
        to_regprocedure('public.begin_weekly_review_email_handoff(uuid,uuid,integer,integer,text)')
        and has_function_privilege('service_role', p.oid, 'EXECUTE'))
      and not exists (select 1 from (values
        ${expected}
      ) expected(signature,names,result,worker,definer,reader,first_stage,language,volatility,digest,withdrawal_routine)
      where case expected.first_stage
        when 'recipient' then ${recipientApplied}
        when 'withdrawal' then ${withdrawalApplied}
        when 'waiting' then ${waitingApplied}
        when 'handoff' then ${handoffApplied}
        when 'choice' then ${choiceApplied}
        when 'capacity' then ${capacityApplied}
        when 'outcome' then ${outcomeApplied}
        when 'priority' then ${priorityApplied}
        when 'review' then ${reviewApplied}
        when 'coordination' then ${coordinationApplied}
        else true end and not exists (
        select 1 from pg_catalog.pg_proc p join pg_catalog.pg_language lang on lang.oid = p.prolang
        where p.oid = to_regprocedure(expected.signature) and p.prokind = 'f'
          and p.prosecdef = expected.definer and not p.proisstrict and not p.proleakproof
          and p.proowner = (select relowner from pg_catalog.pg_class where oid = to_regclass('mintea_mail.handoffs'))
          and p.proargnames is not distinct from string_to_array(nullif(expected.names, ''), ',')
          and case when expected.first_stage = 'handoff' and expected.worker then
            p.proretset and p.proargmodes = '{i,i,t,t,t}'::"char"[] and p.proallargtypes = array[
              'uuid'::regtype::oid,'uuid'::regtype::oid,'date'::regtype::oid,'integer'::regtype::oid,'integer'::regtype::oid]
            when expected.first_stage = 'handoff' then
            p.proretset and p.proargmodes = '{i,i,i,t,t,t,t,t,t,t,t}'::"char"[] and p.proallargtypes = array[
              'uuid'::regtype::oid,'uuid'::regtype::oid,'date'::regtype::oid,
              'text'::regtype::oid,'text'::regtype::oid,'text'::regtype::oid,'text'::regtype::oid,
              'text'::regtype::oid,'text'::regtype::oid,'jsonb'::regtype::oid,'uuid[]'::regtype::oid]
            when expected.first_stage = 'priority' and expected.result = 'record'::regtype then
            p.proretset and p.proargmodes = '{i,i,t,t,t}'::"char"[] and p.proallargtypes = array[
              'uuid'::regtype::oid,'uuid'::regtype::oid,'uuid'::regtype::oid,'text'::regtype::oid,'integer'::regtype::oid]
            when expected.first_stage = 'coordination' and expected.result = 'record'::regtype then
            p.proretset and p.proargmodes = '{i,i,i,t,t,t}'::"char"[] and p.proallargtypes = array[
              'uuid'::regtype::oid,'uuid'::regtype::oid,'timestamptz'::regtype::oid,'boolean'::regtype::oid,
              'boolean'::regtype::oid,'boolean'::regtype::oid]
            when expected.result = 'record'::regtype then
            p.proretset and p.proargmodes = '{i,i,t,t}'::"char"[] and p.proallargtypes = array[
              'uuid'::regtype::oid,'integer'::regtype::oid,'uuid'::regtype::oid,'uuid'::regtype::oid]
            else not p.proretset and p.proargmodes is null and p.proallargtypes is null end
          and p.pronargdefaults = 0 and p.provariadic = 0 and p.proconfig = case when expected.first_stage = 'capacity'
            then array['search_path=""','lock_timeout=1s'] else array['search_path=""'] end
          and (not expected.withdrawal_routine or not ${withdrawalApplied} or (p.proparallel = 'u' and p.prosupport = 0))
          and lang.lanname = expected.language and p.provolatile::text = expected.volatility and p.prorettype = expected.result
          and encode(sha256(convert_to(replace(p.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') = expected.digest
          and has_function_privilege('service_role', p.oid, 'EXECUTE') = expected.worker
          and not has_function_privilege('anon', p.oid, 'EXECUTE')
          and has_function_privilege('authenticated', p.oid, 'EXECUTE') = expected.reader
          and not exists (select 1 from pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) acl
            where acl.grantee <> p.proowner and acl.privilege_type = 'EXECUTE'
              and (acl.is_grantable or not ((expected.worker and acl.grantee = 'service_role'::regrole::oid)
                or (expected.reader and acl.grantee = 'authenticated'::regrole::oid))))
          and not exists (select 1 from pg_catalog.pg_proc other
            where other.pronamespace = p.pronamespace and other.proname = p.proname and other.oid <> p.oid)
      ))
    ))`;
}
