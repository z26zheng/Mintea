import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import test from 'node:test';
import { migrationDigest } from '../scripts/release/migration-digest.mjs';
import { notificationEmailGuard, optionalEmailHeldSql, optionalEmailRelease } from '../scripts/release/notification-email.mjs';
import { rows, scenario } from './support/household.mjs';

const migrations = new URL('../supabase/migrations/', import.meta.url);
const versions = readdirSync(migrations).filter(file => file.endsWith('.sql')).map(file => file.split('_')[0]).sort();
const optionalGuard = notificationEmailGuard(migrationDigest);
const passed = (db, expression) => rows(db, `select (${expression}) as ok`).then(([result]) => result.ok);
const guarded = db => passed(db, optionalGuard);
const held = db => passed(db, optionalEmailHeldSql);

async function registerAppliedMigrations(db, before) {
  await db.exec('create schema supabase_migrations; create table supabase_migrations.schema_migrations(version text primary key)');
  await db.query('insert into supabase_migrations.schema_migrations select unnest($1::text[])',
    [versions.filter(version => version < before)]);
}

const movedHandoff = 'mintea_mail.begin_notification_email_handoff(uuid,uuid,uuid,integer,integer,text,text,text)';
const newHandoff = 'public.begin_notification_email_handoff(uuid,uuid,uuid,integer,integer,text,text,text,uuid)';
const authorization = 'public.consent_optional_notification_email(uuid,uuid,text,uuid,text,uuid,text)';
const recipientRelease = '20261229000500';
const changesRelease = '20261229012000';

test('the notification release probe follows the supported upgrade and rejects optional mail schema or function drift', () =>
  scenario(async (db, install) => {
    const first = '20261228063000';
    await registerAppliedMigrations(db, first);
    assert.equal(await guarded(db), true, 'the probe runs before the private email schema exists');
    await install(async path => {
      const [version] = path.split('_');
      await db.query('insert into supabase_migrations.schema_migrations values ($1)', [version]);
      if (version === '20261228084000') {
        assert.equal(await guarded(db), true, 'the 08-series worker still uses its public eight-argument signature');
      }
      if (version === changesRelease) assert.equal(await guarded(db), true, 'the address and feedback changes match');
      if (version === recipientRelease) assert.equal(await guarded(db), true, 'address and send evidence match');
      if (version === optionalEmailRelease) assert.equal(await guarded(db), true, 'the new worker and private legacy handoff both match');
    });

    for (const [reason, drift] of [
      ['migration marker', `delete from supabase_migrations.schema_migrations where version = '${optionalEmailRelease}'`],
      ['feedback and address lock marker', `delete from supabase_migrations.schema_migrations where version = '${changesRelease}'`],
      ['legacy choice ordering', `create or replace function mintea_mail.legacy_email_choice()
         returns trigger language plpgsql security definer set search_path = '' as $$ begin return null; end; $$`],
      ['address lock order', `create or replace function mintea_mail.end_optional_consent()
         returns trigger language plpgsql security definer set search_path = '' as $$ begin return new; end; $$`],
      ['event matching', `create or replace function public.record_notification_email_outcome(
          p_provider_id uuid, p_email text, p_outcome text, p_occurred_at timestamptz, p_reference text
        ) returns text language plpgsql security definer set search_path = '' as $$ begin return 'acknowledged'; end; $$`],
      ['recipient marker', `delete from supabase_migrations.schema_migrations where version = '${recipientRelease}'`],
      ['send event default', 'alter table mintea_mail.handoffs alter column provider_sent_at set default now()'],
      ['extension constraint', 'alter table mintea_mail.handoffs drop constraint mail_withdrawal_extension'],
      ['legacy opt-in', `create function public.consent_optional_notification_email(uuid,uuid,text,uuid,text,uuid)
        returns void language plpgsql as $$ begin return; end; $$`],
      ['private timing helper', 'grant execute on function mintea_mail.pending_acceptance_current(mintea_mail.handoffs,timestamptz) to authenticated'],
      ['disabled consent cascade', 'alter table auth.users disable trigger all'],
      ['disabled receipt checks', 'alter table mintea_mail.handoffs disable trigger all'],
      ['disabled consent checks', 'alter table mintea_mail.optional_consent disable trigger all'],
      ['receipt persistence', 'alter table mintea_mail.handoffs set unlogged'],
      ['receipt role access', 'grant select (token_digest) on mintea_mail.handoffs to authenticated'],
      ['receipt token shape', 'alter table mintea_mail.handoffs drop constraint mail_consent'],
      ['review RLS', 'alter table mintea_mail.optional_sender_review disable row level security'],
      ['review policies', 'create policy review_read on mintea_mail.optional_sender_review for select using (true)'],
      ['review table access', 'grant select on mintea_mail.optional_sender_review to anon'],
      ['review default', 'alter table mintea_mail.optional_sender_review alter column review_id set default gen_random_uuid()'],
      ['review expiry bound', 'alter table mintea_mail.optional_sender_review drop constraint optional_sender_review_check'],
      ['review replacement trigger', 'alter table mintea_mail.optional_sender_review disable trigger optional_sender_review_identity'],
      ['consent ACL', 'grant select (address_binding) on mintea_mail.optional_consent to service_role'],
      ['consent nullability', 'alter table mintea_mail.optional_consent alter column sender_identity drop not null'],
      ['consent proof', 'alter table mintea_mail.optional_consent drop constraint optional_consent_address_binding_check'],
      ['consent erasure constraint', 'alter table mintea_mail.optional_consent drop constraint optional_consent_recipient_id_fkey'],
      ['consent retention index', 'drop index mintea_mail.optional_consent_expiry'],
      ['consent withdrawal trigger', 'alter table public.notification_preferences disable trigger optional_consent_end'],
      ['consent address trigger event', `drop trigger optional_consent_address_change on auth.users;
        create trigger optional_consent_address_change after update on auth.users for each row
          execute function mintea_mail.end_optional_consent()`],
      ['opt-in public execute', `grant execute on function ${authorization} to public`],
      ['opt-in definer', `alter function ${authorization} security invoker`],
      ['opt-in grant option', `grant execute on function ${authorization} to authenticated with grant option`],
      ['offer read role', 'grant execute on function public.read_optional_email_consent_offer() to service_role'],
      ['private review read', 'grant execute on function public.read_optional_email_review() to authenticated'],
      ['new handoff reader access', `grant execute on function ${newHandoff} to authenticated`],
      ['old handoff returns to public', `alter function ${movedHandoff} set schema public`],
      ['old handoff worker access', `grant execute on function ${movedHandoff} to service_role`],
      ['unapproved overload', `create function public.begin_notification_email_handoff(uuid) returns text language sql as $$ select 'ready' $$`],
      ['withdrawal body', `create or replace function public.unsubscribe_notification_email(p_token_digest text)
         returns boolean language plpgsql security definer set search_path = '' as $$ begin return true; end; $$`],
      ['withdrawal lifetime', `create or replace function mintea_mail.optional_withdrawal_until(h mintea_mail.handoffs)
         returns timestamptz language sql immutable set search_path = '' as $$ select h.last_at + interval '45 days'; $$`],
      ['pruning body', `create or replace function mintea_mail.prune_handoffs(moment timestamptz)
         returns integer language plpgsql set search_path = '' as $$ begin return 0; end; $$`],
    ]) {
      await db.exec('begin');
      try {
        await db.exec(drift);
        assert.equal(await guarded(db), false, reason);
      } finally {
        await db.exec('rollback');
      }
    }
    assert.equal(await guarded(db), true);
  }, { deferFrom: '20261228063000' }));

test('the independent launch hold is closed by default and rejects a current sender approval without exposing its details', () =>
  scenario(async db => {
    await registerAppliedMigrations(db, '99999999999999');
    assert.equal(await held(db), true);
    await db.exec(`
      insert into mintea_mail.optional_sender_review (
        singleton,review_id,sender_identity,sender,reply_to,legal_name,postal_address,
        app_origin,project_origin,evidence_reference,reviewed_at,approved_until
      ) values (
        true,gen_random_uuid(),gen_random_uuid(),'Fictional <fixture@example.test>','help@example.test',
        'Fictional Sender','1 Fixture Lane, Testville','https://accounts.example.com','https://project.example.com',
        'fictional-review',statement_timestamp()-interval '1 hour',statement_timestamp()+interval '1 hour'
      )
    `);
    assert.deepEqual(await rows(db, `select (${optionalEmailHeldSql}) as closed`), [{ closed: false }]);
    assert.equal(await guarded(db), true, 'schema validity is independent of the operational hold');
    await db.exec(`update mintea_mail.optional_sender_review set review_id=gen_random_uuid(),
      reviewed_at=statement_timestamp()+interval '1 hour', approved_until=statement_timestamp()+interval '2 hours'`);
    assert.equal(await held(db), false, 'a scheduled approval cannot open optional mail later');
    await db.exec(`update mintea_mail.optional_sender_review
      set review_id=gen_random_uuid(),reviewed_at=statement_timestamp()-interval '2 hours',
        approved_until=statement_timestamp()-interval '1 hour'`);
    assert.equal(await held(db), true);
  }));
