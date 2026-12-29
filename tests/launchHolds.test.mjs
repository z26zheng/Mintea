import assert from 'node:assert/strict';
import test from 'node:test';
import { confirmRevision } from '../scripts/deploy-backend.mjs';
import { publishedLaunchSql } from '../scripts/check-hosted-backend.mjs';
import { launchHoldSql } from '../scripts/release/launch-scope.mjs';
import { release } from '../scripts/verify-production-readiness.mjs';
import { home, owner, rows, scenario } from './support/household.mjs';
import { notificationMailReviewSql } from './support/notificationMailCapacity.mjs';

test('every paused intake blocks publication, including late enablement, without exposing account or delivery information', () =>
  scenario(async db => {
    let publication;
    const revision = 'a'.repeat(40);
    confirmRevision(args => {
      publication = args.at(-1);
      return JSON.stringify([{ revision }]);
    }, { GITHUB_SHA: revision });
    const held = () => rows(db, launchHoldSql);
    const published = () => rows(db, publishedLaunchSql({ GITHUB_SHA: revision }));
    const distribution = async () => {
      await db.exec('set role anon');
      try {
        return (await rows(db, 'select public.mintea_distribution_version() as version'))[0].version;
      } finally {
        await db.exec('reset role');
      }
    };
    assert.equal(await distribution(), null, 'no publication');
    for (const role of ['service_role', 'authenticated']) {
      await db.exec('set role ' + role);
      try {
        await assert.rejects(rows(db, 'select public.mintea_distribution_version()'), { code: '42501' });
      } finally {
        await db.exec('reset role');
      }
    }
    assert.deepEqual(await held(), [{ held: true }]);
    assert.deepEqual(await published(), [{ published_hold: false }], 'not yet published');

    // Disabled and expired settings or records needed for earlier customer
    // service must survive. Publication checks only the active approvals.
    await db.exec(`
      insert into public.native_push_projects (id,enabled) values (gen_random_uuid(),false);
      insert into mintea_billing.policy (household_id) values ('${home}');
      insert into public.automated_savings_programs (household_id,provider,active)
        values ('${home}','dwolla-sandbox',false);
      insert into mintea_credit.testers (user_id,mode,enabled_until)
        values ('${owner}','spinwheel-sandbox',now()-interval '1 day');
    `);
    assert.deepEqual(await held(), [{ held: true }]);
    for (const change of [
      'update mintea_registration.launch set us_email=true',
      'update mintea_registration.launch set ca_outside_quebec_email=true',
      'delete from mintea_registration.launch',
      'update mintea_receipt_budget.policy set privacy_hold=false',
      'update public.native_push_projects set enabled=true',
      'update mintea_billing.policy set checkout_enabled=true',
      'update public.automated_savings_programs set active=true',
      "update mintea_credit.testers set enabled_until=now()+interval '1 day'",
      'update bill_concierge.settings set enabled=true',
      'delete from bill_concierge.settings',
      'select mintea_bridge.set_activity_enabled(true)',
      'delete from mintea_bridge.activity_control',
      'update mintea_property_estimates.policy set enabled=true',
      'delete from mintea_property_estimates.policy',
      `update mintea_plaid_pilot.policy set enabled=true, reader_id='${owner}', household_id='${home}',
        lifetime_limit=1, household_lifetime_limit=1`,
      notificationMailReviewSql(),
    ]) {
      await db.exec('begin');
      try {
        await db.exec(change);
        assert.deepEqual(await held(), [{ held: false }], change);
        assert.deepEqual(await rows(db, publication), [], change);
        assert.deepEqual(await rows(db, 'select revision from mintea_deploy.backend'), [{ revision: null }]);
        // Model drift after an earlier successful publication. The read-only
        // preflight must not accept the marker alone or clear it on failure.
        await db.query('update mintea_deploy.backend set revision = $1', [revision]);
        assert.deepEqual(await published(), [{ published_hold: false }], change);
        assert.equal(await distribution(), null, change);
        assert.deepEqual(await rows(db, 'select public.mintea_release_version() as version'),
          [{ version: release + '@' + revision }], 'operator diagnostic remains available');
        assert.deepEqual(await rows(db, 'select revision from mintea_deploy.backend'), [{ revision }]);
      } finally {
        await db.exec('rollback');
      }
    }
    assert.deepEqual(await rows(db, publication), [{ revision }]);
    await db.exec('begin read only');
    try {
      assert.deepEqual(await published(), [{ published_hold: true }]);
      assert.equal(await distribution(), release + '@' + revision);
      assert.deepEqual(await rows(db, publishedLaunchSql({ GITHUB_SHA: 'b'.repeat(40) })), [{ published_hold: false }]);
    } finally {
      await db.exec('rollback');
    }
  }, { launchHold: true }));

test('a restricted operator cannot mistake hidden enrollment settings for an empty registry', () =>
  scenario(async db => {
    await db.exec(`
      create role fixture_observer;
      update mintea_deploy.backend set revision = repeat('a', 40);
      grant usage on schema mintea_deploy to fixture_observer;
      grant select on mintea_deploy.backend to fixture_observer;
      grant usage on schema mintea_registration, mintea_receipt_budget, mintea_mail, mintea_plaid_pilot,
        mintea_bridge, mintea_property_estimates, bill_concierge, mintea_billing, mintea_credit to fixture_observer;
      grant select on public.native_push_projects, mintea_registration.launch, mintea_receipt_budget.policy,
        mintea_mail.optional_sender_review, mintea_plaid_pilot.policy, mintea_bridge.activity_control,
        mintea_property_estimates.policy, bill_concierge.settings, mintea_billing.policy,
        public.automated_savings_programs, mintea_credit.testers to fixture_observer;
      create policy observe_launch on mintea_registration.launch for select to fixture_observer using (true);
      create policy observe_receipt on mintea_receipt_budget.policy for select to fixture_observer using (true);
      create policy observe_pilot on mintea_plaid_pilot.policy for select to fixture_observer using (true);
      create policy observe_bridge on mintea_bridge.activity_control for select to fixture_observer using (true);
      create policy observe_property on mintea_property_estimates.policy for select to fixture_observer using (true);
      create policy observe_assistance on bill_concierge.settings for select to fixture_observer using (true);
      insert into public.native_push_projects (id,enabled) values (gen_random_uuid(),true);
      set role fixture_observer;
    `);
    try {
      assert.deepEqual(await rows(db, 'select enabled from public.native_push_projects'), []);
      assert.deepEqual(await rows(db, launchHoldSql), [{ held: false }]);
      assert.deepEqual(await rows(db, publishedLaunchSql({ GITHUB_SHA: 'a'.repeat(40) })), [{ published_hold: false }]);
    } finally {
      await db.exec('reset role');
    }
  }, { launchHold: true }));
