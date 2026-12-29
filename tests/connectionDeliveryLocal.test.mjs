import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { enableWeeklyReviewEmail } from './support/alertChoices.mjs';
import { fixtureReplyTo, mailReviewId, withNotificationMailFixture } from './support/notificationMailCapacity.mjs';
import { dispatchRecipient } from '../supabase/functions/notification-dispatch/delivery.ts';

// The worker uses the real PostgREST fixture. Auth and Resend are in-process adapters.
const config = { deliveryMode: 'send', from: 'Mintea <alerts@example.test>', replyTo: fixtureReplyTo, apiKey: 'local-only' };
const env = name => ({
  MINTEA_APP_URL: 'https://accounts.example.com',
  SUPABASE_URL: 'https://mintea.example.com',
  MINTEA_OPTIONAL_EMAIL_REVIEW_ID: mailReviewId, MINTEA_ALERT_UNSUBSCRIBE_SECRET: 'ab'.repeat(32),
})[name];
const reconnect = 'condition:connection-reconnect';
const stale = 'condition:connection-stale';
const hours = count => new Date(Date.now() + count * 3600000).toISOString();
const data = result => {
  assert.ifError(result.error);
  return result.data;
};
const emailKey = ({ id, version }) => `notification/${id}/${version}`;

const fixtureSql = `
  create function public.fixture_age_bank_mail(p_delivery uuid)
  returns void language sql security definer set search_path = '' as $$
    update mintea_mail.handoffs
      set first_at = clock_timestamp() - interval '25 hours', last_at = clock_timestamp() - interval '25 hours'
      where delivery_id = p_delivery and provider_id is not null;
  $$;

  create function public.fixture_end_bank_snooze(p_notification uuid)
  returns void language plpgsql security definer set search_path = '' as $$
  begin
    update public.notification_states s set dismissed_until = clock_timestamp() - interval '1 second'
      from public.notifications n where n.id = p_notification and s.user_id = n.recipient_user_id
        and s.household_id = n.household_id and s.notification_key = n.notification_key
        and s.dismissed_until is not null;
    update public.notification_deliveries set available_at = clock_timestamp() - interval '1 second'
      where notification_id = p_notification and status in ('pending','failed');
    update public.native_push_deliveries set available_at = clock_timestamp() - interval '1 second'
      where notification_id = p_notification and status = 'pending';
  end;
  $$;

  revoke all on function public.fixture_age_bank_mail(uuid), public.fixture_end_bank_snooze(uuid) from public, anon, authenticated;
  grant execute on function public.fixture_age_bank_mail(uuid), public.fixture_end_bank_snooze(uuid) to service_role;
`;

async function bankFixture({ service, client }, reader, status, project, { expiresIn = 48, syncedHoursAgo = 0 } = {}) {
  const api = client(reader);
  const { household_id: householdId } = data(await service.from('profiles')
    .select('household_id').eq('id', reader.id).single());
  const scope = { p_user_id: reader.id, p_household_id: householdId };
  const choice = async enabled => data(await service.from('notification_preferences').upsert({
    user_id: reader.id, notification_kind: 'connection-health', email_enabled: enabled, in_app_enabled: true,
  }, { onConflict: 'user_id,notification_kind' }).select('email_consent_id').single()).email_consent_id;
  const consent = await choice(true);
  data(await api.rpc('set_weekly_review_preference', { p_in_app_enabled: false, p_email_enabled: false }));
  const providerItem = randomUUID();
  const { id: item } = data(await service.from('plaid_items').insert({
    household_id: householdId, owner_user_id: reader.id, plaid_item_id: providerItem, plaid_environment: 'sandbox',
    status, consent_expires_at: hours(expiresIn), last_synced_at: hours(-syncedHoursAgo),
  }).select('id').single());

  const bank = async (key = reconnect) => data(await service.from('notifications').select('id,version,severity,occurred_at')
    .eq('recipient_user_id', reader.id).eq('notification_key', key).single());
  const bankEmail = async notice => data(await service.from('notification_deliveries')
    .select('id,status,attempts,provider_id,notification_version,email_consent_id,idempotency_key')
    .eq('notification_id', notice.id).eq('channel', 'email').single());
  const state = async () => data(await service.from('notification_states').select('read_at,dismissed_until,connection_read_severity')
    .eq('user_id', reader.id).eq('notification_key', reconnect).single());
  const setStatus = async next => data(await service.from('plaid_items').update({ status: next }).eq('id', item));
  const enqueuePush = async () => data(await service.rpc('enqueue_native_push_deliveries', scope));
  const claimPush = async () => data(await service.rpc('begin_native_push_handoff', scope));
  const pushRows = async notice => data(await service.from('native_push_deliveries')
    .select('id,device_id,notification_version,status,attempts').eq('notification_id', notice.id));
  const activate = async () => {
    const id = randomUUID();
    const token = `ExpoPushToken[${id.replaceAll('-', '')}]`;
    assert.equal(data(await api.rpc('reserve_native_push_device', {
      p_id: id, p_installation_id: randomUUID(), p_project_id: project, p_proof: 'ab'.repeat(32),
    })), true);
    assert.equal(data(await api.rpc('activate_native_push_device', { p_id: id, p_token: token })), true);
    return id;
  };
  const refresh = async () => data(await service.rpc('refresh_connection_notifications', scope));
  const sent = [];
  async function dispatch(beforeClaim, { loseReply = false } = {}) {
    const admin = {
      from: service.from.bind(service), rpc: service.rpc.bind(service),
      auth: { admin: { async getUserById(id) {
        assert.equal(id, reader.id);
        // The email page has already returned, so this changes facts before a real claim.
        await beforeClaim?.();
        return { data: { user: { id, email: reader.email, email_confirmed_at: hours(-1) } }, error: null };
      } } },
    };
    return await dispatchRecipient({ admin, userId: reader.id, householdId }, config, {
      env,
      fetcher: async (url, request) => {
        assert.equal(url, 'https://api.resend.com/emails');
        const body = JSON.parse(request.body);
        assert.equal(body.to, reader.email);
        sent.push({ key: new Headers(request.headers).get('idempotency-key'), text: body.text });
        if (loseReply) throw new Error('Fixture lost the provider response');
        return Response.json({ id: randomUUID() });
      },
    });
  }

  async function enableWeekly() {
    const now = new Date();
    const timezone = now.getUTCDay() === 1 && now.getUTCHours() < 9 ? 'Etc/GMT+12' : 'UTC';
    data(await service.from('households').update({ timezone }).eq('id', householdId));
    await enableWeeklyReviewEmail(api, reader.id, householdId);
  }

  const readBankAlert = async severity => data(await api.rpc('mark_connection_notification_read', {
    ...scope, p_key: reconnect, p_severity: severity,
  }));

  async function queueFamily() {
    data(await service.from('notification_preferences').upsert({
      user_id: reader.id, notification_kind: 'family-membership', email_enabled: true,
    }));
    return data(await service.from('notifications').insert({
      household_id: householdId, recipient_user_id: reader.id, notification_key: 'fixture:' + randomUUID(),
      notification_kind: 'family-membership', notification_class: 'event', severity: 'info', icon: 'people',
      title: 'Fixture', message: 'Fixture', action_label: 'Open', href: '/family',
    }).select('id,version').single());
  }

  async function readAndSnooze() {
    const read = await readBankAlert('warning');
    assert.equal(read.connection_read_severity, 'warning');
    assert.ok(read.read_at);
    data(await api.from('notification_states').update({
      read_at: null, dismissed_until: hours(1),
    }).eq('user_id', reader.id).eq('notification_key', reconnect));
    return (await state()).dismissed_until;
  }

  return { bank, bankEmail, refresh, consent, choice, state, setStatus, readAndSnooze,
    activate, claimPush, enqueuePush, pushRows, dispatch, sent, enableWeekly, readBankAlert, item, providerItem,
    householdId, queueFamily };
}

// One migrated fixture, with different readers and therefore independent frequency allowances.
test('bank alert changes stay current through optional mail and native push handoff', {
  skip: process.env.MINTEA_LOCAL_LEDGER_QA !== '1', timeout: 120_000,
}, async (t) => {
  await withNotificationMailFixture(async fixture => {
    const { readers, service } = fixture;
    const project = randomUUID();
    data(await service.from('native_push_projects').insert({ id: project, enabled: true }));

    await t.test('an earlier warning cannot spend the critical version’s allowance', async () => {
      const view = await bankFixture(fixture, readers.owner, 'good', project);
      await view.activate();
      await view.refresh();
      const warning = await view.bank();
      assert.equal(warning.severity, 'warning');
      assert.equal(await view.enqueuePush(), 1);
      const [oldPush] = await view.pushRows(warning);

      let duringEscalation;
      await view.dispatch(async () => {
        await view.setStatus('login_required');
        duringEscalation = await view.claimPush();
      });
      await view.dispatch();
      const critical = await view.bank();
      assert.equal(critical.version, warning.version + 1);
      assert.equal(critical.severity, 'critical');
      assert.deepEqual(view.sent.map(({ key }) => key), [emailKey(critical)]);
      assert.equal((await view.bankEmail(critical)).status, 'sent');
      assert.deepEqual(duringEscalation, [], 'native push must reject the cached warning version');

      await view.enqueuePush();
      const [fresh] = await view.claimPush();
      const rows = await view.pushRows(critical);
      assert.equal(rows.find(row => row.id === fresh?.id)?.notification_version, critical.version);
      assert.equal(rows.find(row => row.id === oldPush.id)?.attempts, 0);
    });

    await t.test('a recovered critical alert cannot outrank a weekly email', async () => {
      const view = await bankFixture(fixture, readers.member, 'login_required', project);
      await view.activate();
      await view.refresh();
      const critical = await view.bank();
      assert.equal(critical.severity, 'critical');
      assert.equal(await view.enqueuePush(), 1);
      await view.enableWeekly();

      let duringRecovery;
      await view.dispatch(async () => {
        await view.setStatus('good');
        duringRecovery = await view.claimPush();
      });
      await view.dispatch();
      assert.equal((await view.bank()).severity, 'warning', 'recovery still has an advance consent warning');
      assert.equal(view.sent.length, 1);
      assert.match(view.sent[0].text, /Open weekly review/i);
      assert.notEqual(view.sent[0].key, emailKey(critical));
      assert.deepEqual(duringRecovery, [], 'native push must reject the cached critical severity');
    });

    await t.test('escalation during a bank snooze preserves the deadline and resumes current deliveries once', async () => {
      const view = await bankFixture(fixture, readers.newcomer, 'good', project);
      const earlyDevice = await view.activate();
      await view.dispatch();
      const warning = await view.bank();
      const warningEmail = await view.bankEmail(warning);
      assert.equal(warningEmail.status, 'sent');
      assert.equal(warningEmail.email_consent_id, view.consent);
      data(await service.rpc('fixture_age_bank_mail', { p_delivery: warningEmail.id }));

      const snoozedUntil = await view.readAndSnooze();
      await view.setStatus('login_required');
      await view.refresh();
      const critical = await view.bank();
      assert.equal(critical.severity, 'critical');
      assert.equal(critical.version, warning.version + 1);
      assert.ok(Date.parse(critical.occurred_at) > Date.parse(warning.occurred_at));
      assert.equal((await view.state()).dismissed_until, snoozedUntil);
      const heldMail = await view.bankEmail(critical);
      assert.equal(heldMail.notification_version, critical.version);
      assert.equal(heldMail.email_consent_id, view.consent);

      const lateDevice = await view.activate();
      await view.dispatch();
      await view.enqueuePush();
      assert.deepEqual(await view.claimPush(), []);
      assert.deepEqual(view.sent.map(({ key }) => key), [emailKey(warning)]);
      assert.equal((await view.bankEmail(critical)).attempts, 0);

      data(await service.rpc('fixture_end_bank_snooze', { p_notification: critical.id }));
      await view.dispatch();
      await view.enqueuePush();
      const [claimed] = await view.claimPush();
      const rows = await view.pushRows(critical);
      assert.deepEqual(view.sent.map(({ key }) => key), [emailKey(warning), emailKey(critical)]);
      assert.deepEqual(await view.bank(), critical, 'ending a snooze preserves the version and observed time');
      assert.deepEqual(rows.filter(row => row.notification_version === critical.version).map(row => row.device_id), [earlyDevice]);
      assert.equal(rows.find(row => row.id === claimed?.id)?.device_id, earlyDevice);
      assert.ok(!rows.some(row => row.device_id === lateDevice));
      await view.dispatch();
      await view.enqueuePush();
      assert.deepEqual(await view.claimPush(), []);
      assert.equal(view.sent.length, 2);
    });

    await t.test('renewing consent during a snooze cannot backfill the earlier failure', async () => {
      const view = await bankFixture(fixture, readers.outsider, 'good', project);
      await view.refresh();
      const warning = await view.bank();
      await view.readAndSnooze();
      await view.setStatus('login_required');
      await view.refresh();
      const critical = await view.bank();
      assert.equal(critical.version, warning.version + 1);
      assert.equal((await view.bankEmail(critical)).email_consent_id, view.consent);

      assert.equal(await view.choice(false), null);
      const renewed = await view.choice(true);
      assert.ok(renewed && renewed !== view.consent);
      data(await service.rpc('fixture_end_bank_snooze', { p_notification: critical.id }));
      await view.dispatch();
      assert.deepEqual(view.sent, []);
      assert.equal((await view.bankEmail(critical)).status, 'suppressed');
      assert.deepEqual(await view.bank(), critical);

      await view.setStatus('good');
      await view.refresh();
      await view.setStatus('login_required');
      await view.dispatch();
      const next = await view.bank();
      assert.equal(next.version, critical.version + 1);
      assert.equal((await view.bankEmail(next)).email_consent_id, renewed);
      assert.deepEqual(view.sent.map(({ key }) => key), [emailKey(next)], 'a later failure uses the new consent');
    });
  }, t.signal, { serviceAccess: true, fixtureSql });
});

test('fresh bank warnings take an eligible optional slot without delaying higher-ranked mail', {
  skip: process.env.MINTEA_LOCAL_LEDGER_QA !== '1', timeout: 120_000,
}, async (t) => {
  await withNotificationMailFixture(async fixture => {
    const { readers, service, client } = fixture;
    const project = randomUUID();
    const healthy = { expiresIn: 28 * 24 };
    const changeItem = (view, fields) => service.from('plaid_items').update(fields).eq('id', view.item).then(data);
    const ageReceipt = async (view, notice) => {
      const email = await view.bankEmail(notice);
      data(await service.rpc('fixture_age_bank_mail', { p_delivery: email.id }));
    };

    await t.test('new reconnect warning wins, but a later snoozed escalation does not', async () => {
      const view = await bankFixture(fixture, readers.owner, 'good', project, healthy);
      const family = await view.queueFamily();
      await view.dispatch(() => changeItem(view, { consent_expires_at: hours(48) }));
      assert.deepEqual(view.sent, []);
      assert.equal((await view.bankEmail(family)).attempts, 0);
      const warning = await view.bank();
      assert.equal(warning.severity, 'warning');
      await view.dispatch();
      assert.deepEqual(view.sent.map(({ key }) => key), [emailKey(warning)]);
      await ageReceipt(view, warning);

      const snoozedUntil = await view.readAndSnooze();
      const nextFamily = await view.queueFamily();
      await view.dispatch(() => view.setStatus('login_required'));
      assert.deepEqual(view.sent.map(({ key }) => key), [emailKey(warning), emailKey(nextFamily)]);
      await view.refresh();
      const critical = await view.bank();
      assert.equal(critical.severity, 'critical');
      assert.equal((await view.state()).dismissed_until, snoozedUntil);
      assert.equal((await view.bankEmail(critical)).attempts, 0);
    });

    await t.test('a newly stale connection wins without a read or dismissal blocking later mail', async () => {
      const reader = readers.member;
      const view = await bankFixture(fixture, reader, 'good', project, healthy);
      const family = await view.queueFamily();
      await view.dispatch(() => changeItem(view, { last_synced_at: hours(-121) }));
      assert.deepEqual(view.sent, []);
      assert.equal((await view.bankEmail(family)).attempts, 0);
      const warning = await view.bank(stale);
      assert.equal(warning.severity, 'warning');
      await view.dispatch();
      assert.deepEqual(view.sent.map(({ key }) => key), [emailKey(warning)]);
      await ageReceipt(view, warning);

      const read = data(await client(reader).rpc('mark_connection_notification_read', {
        p_user_id: reader.id, p_household_id: view.householdId, p_key: stale, p_severity: 'warning',
      }));
      assert.ok(read.read_at);
      const nextFamily = await view.queueFamily();
      await view.dispatch();
      assert.deepEqual(view.sent.map(({ key }) => key), [emailKey(warning), emailKey(nextFamily)]);
      await ageReceipt(view, nextFamily);

      await changeItem(view, { consent_expires_at: hours(48) });
      await view.refresh();
      const dismissed = await view.bank();
      data(await service.from('notification_states').upsert({
        user_id: reader.id, household_id: view.householdId, notification_key: reconnect, dismissed_at: hours(0),
      }));
      await view.dispatch();
      assert.equal((await view.bankEmail(dismissed)).status, 'suppressed');
      const finalFamily = await view.queueFamily();
      await view.dispatch(() => view.setStatus('login_required'));
      assert.deepEqual(view.sent.map(({ key }) => key), [emailKey(warning), emailKey(nextFamily), emailKey(finalFamily)]);
    });

    await t.test('a new noncritical warning does not defer the weekly review', async () => {
      const view = await bankFixture(fixture, readers.newcomer, 'good', project, healthy);
      await view.enableWeekly();
      await view.dispatch(() => changeItem(view, { consent_expires_at: hours(48) }));
      assert.equal(view.sent.length, 1);
      assert.match(view.sent[0].text, /Open weekly review/i);
    });

    await t.test('an exact retry keeps its priority and an unopted bank warning cannot take a slot', async () => {
      const view = await bankFixture(fixture, readers.outsider, 'good', project, healthy);
      const family = await view.queueFamily();
      assert.equal((await view.dispatch(undefined, { loseReply: true })).failed, 1);
      const failed = await view.bankEmail(family);
      assert.equal(failed.status, 'failed');
      data(await service.from('notification_deliveries').update({ available_at: hours(-1) }).eq('id', failed.id));
      await view.dispatch(() => view.setStatus('login_required'));
      assert.equal((await view.bankEmail(family)).status, 'sent');
      assert.deepEqual(view.sent.map(({ key }) => key), [emailKey(family), emailKey(family)]);
      await ageReceipt(view, family);

      await view.setStatus('good');
      await view.choice(false);
      const nextFamily = await view.queueFamily();
      await view.dispatch(() => changeItem(view, { last_synced_at: hours(-121) }));
      assert.equal((await view.bankEmail(nextFamily)).status, 'sent');
      assert.deepEqual(view.sent.map(({ key }) => key), [emailKey(family), emailKey(family), emailKey(nextFamily)]);
    });
  }, t.signal, { serviceAccess: true, fixtureSql });
});

async function permissionFixture(fixture, reader, project, syncedHoursAgo) {
  const { service, client } = fixture;
  const view = await bankFixture(fixture, reader, 'good', project, { expiresIn: 28 * 24, syncedHoursAgo });
  data(await service.from('accounts').insert([
    { plaid_account_id: 'still-shared', name: 'Fictional shared checking', visibility: 'family' },
    { plaid_account_id: 'withdrawn', name: 'Fictional private savings', visibility: 'private' },
  ].map(account => ({
    ...account, household_id: view.householdId, owner_user_id: reader.id, plaid_item_id: view.item, currency: 'USD',
  }))));
  const begin = async () => data(await service.rpc('begin_plaid_permission_review', {
    p_item_id: view.item, p_household_id: view.householdId, p_provider_item_id: view.providerItem,
    p_environment: 'sandbox', p_reason: 'USER_ACCOUNT_REVOKED', p_revoked_account_id: 'withdrawn',
    p_owner_id: null, p_expected_updated_at: null, p_lease_id: null,
  }));
  const finish = async (claim, outcome) => data(await service.rpc('finish_plaid_permission_review', {
    p_item_id: view.item, p_household_id: view.householdId, p_review_id: claim.review_id,
    p_outcome: outcome, p_expires_at: null, p_account_ids: ['still-shared', 'withdrawn'],
    p_transactions_allowed: true, p_balances_allowed: true,
  }));
  const health = async () => data(await client(reader).rpc('get_visible_bank_connections_with_history'))
    .find(row => row.id === view.item);
  const conditions = async () => data(await service.rpc('notification_connection_conditions', {
    p_household_id: view.householdId, p_user_id: reader.id, p_as_of: hours(0),
  }).single());
  return { view, begin, finish, health, conditions };
}

test('Plaid permission changes agree across the bank Inbox, mail and push', {
  skip: process.env.MINTEA_LOCAL_LEDGER_QA !== '1', timeout: 120_000,
}, async (t) => {
  await withNotificationMailFixture(async fixture => {
    const { readers, service } = fixture;
    const project = randomUUID();
    data(await service.from('native_push_projects').insert({ id: project, enabled: true }));

    await t.test('an unconfirmed permission review needs critical attention before the consent deadline', async () => {
      const { view, begin, finish, health, conditions } = await permissionFixture(fixture, readers.owner, project, 0);
      await view.activate();
      assert.deepEqual(await conditions(), { reconnect: false, critical: false, stale: false });
      const claim = await begin();
      assert.ok(claim?.review_id);
      assert.equal(await finish(claim, 'deferred'), 'deferred');
      assert.equal((await health()).error_code, 'BANK_PERMISSION_REVIEW');
      assert.deepEqual(await conditions(), { reconnect: true, critical: true, stale: false });

      await view.dispatch();
      const critical = await view.bank();
      assert.equal(critical.severity, 'critical');
      assert.deepEqual(view.sent.map(({ key }) => key), [emailKey(critical)]);
      assert.equal(await view.enqueuePush(), 1);
      assert.equal((await view.claimPush()).length, 1);
      assert.equal((await view.readBankAlert('critical')).connection_read_severity, 'critical');
    });

    await t.test('a verified partial withdrawal produces a warning instead of a second stale alert', async () => {
      const { view, begin, finish, health, conditions } = await permissionFixture(fixture, readers.member, project, 6 * 24);
      await view.activate();
      assert.deepEqual(await conditions(), { reconnect: false, critical: false, stale: true });
      const claim = await begin();
      assert.ok(claim?.review_id);
      assert.equal(await finish(claim, 'verified'), 'active');
      assert.equal((await health()).error_code, 'BANK_ACCESS_CHANGED');
      assert.deepEqual(await conditions(), { reconnect: true, critical: false, stale: false });

      await view.dispatch();
      const warning = await view.bank();
      assert.equal(warning.severity, 'warning');
      assert.deepEqual(view.sent.map(({ key }) => key), [emailKey(warning)]);
      assert.equal(await view.enqueuePush(), 1);
      assert.equal((await view.claimPush()).length, 1);
      assert.equal((await view.readBankAlert('warning')).connection_read_severity, 'warning');
    });
  }, t.signal, { serviceAccess: true });
});
