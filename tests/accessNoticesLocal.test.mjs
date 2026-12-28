import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import test from 'node:test';
import { fixtureReplyTo, mailReviewId, withNotificationMailFixture } from './support/notificationMailCapacity.mjs';
import { dispatchAccessNotices } from '../supabase/functions/notification-dispatch/access.ts';
import { dispatchRecipient } from '../supabase/functions/notification-dispatch/delivery.ts';

const local = { skip: process.env.MINTEA_LOCAL_LEDGER_QA !== '1', timeout: 120_000 };
const config = { deliveryMode: 'send', from: 'Mintea <alerts@example.test>', replyTo: fixtureReplyTo, apiKey: 'local-only' };
const env = name => ({
  MINTEA_APP_URL: 'https://mintea.example.com',
  SUPABASE_URL: 'https://mintea-project.example.com',
  MINTEA_OPTIONAL_EMAIL_REVIEW_ID: mailReviewId, MINTEA_ALERT_UNSUBSCRIBE_SECRET: 'ab'.repeat(32),
})[name];
const data = result => {
  assert.ifError(result.error);
  return result.data;
};

// The clock and address changes model recovery without making a real Auth or provider request.
const fixtureSql = `
  create function public.fixture_access_due(p_id uuid) returns void
  language sql security definer set search_path = '' as $$
    update mintea_mail.access_outbox set available_at = clock_timestamp() - interval '1 second' where id = p_id;
  $$;
  create function public.fixture_access_address(p_user uuid, p_email text) returns void
  language sql security definer set search_path = '' as $$
    update auth.users set email = p_email where id = p_user;
  $$;
  create function public.fixture_access_state(p_id uuid) returns jsonb
  language sql stable security definer set search_path = '' as $$
    select jsonb_build_object('state', a.state, 'attempts', a.attempts,
      'provider_id', h.provider_id, 'has_unsubscribe', h.token_digest is not null)
    from mintea_mail.access_outbox a
    left join mintea_mail.handoffs h on h.delivery_id = a.id and h.recipient_id = a.recipient_id and h.version = 1
    where a.id = p_id;
  $$;
  create function public.fixture_access_has_handoff(p_id uuid) returns boolean
  language sql stable security definer set search_path = '' as $$
    select exists (select 1 from mintea_mail.handoffs where delivery_id = p_id);
  $$;
  revoke all on function public.fixture_access_due(uuid), public.fixture_access_address(uuid,text),
    public.fixture_access_state(uuid), public.fixture_access_has_handoff(uuid) from public;
  grant execute on function public.fixture_access_due(uuid), public.fixture_access_address(uuid,text),
    public.fixture_access_state(uuid), public.fixture_access_has_handoff(uuid) to service_role;
`;

const runFixture = (run, signal) => withNotificationMailFixture(run, signal, { serviceAccess: true, app: 'https://mintea.example.com', project: 'https://mintea-project.example.com', fixtureSql });
const authResponse = (id, email) => ({ data: { user: { id, email, email_confirmed_at: new Date().toISOString() } }, error: null });
const result = (counts = {}) => ({ attempted: 0, sent: 0, skipped: 0, held: 0, failed: 0, uncertain: 0, ...counts });

function localProvider(respond = () => Response.json({ id: randomUUID() })) {
  const requests = [];
  const fetcher = async (url, init) => {
    requests.push({ url, key: new Headers(init.headers).get('idempotency-key'), body: init.body });
    return respond(requests.length);
  };
  return { requests, fetcher };
}

async function accessFixture({ client, readers, service }) {
  const { owner, member } = readers;
  const { household_id: householdId } = data(await service.from('profiles').select('household_id').eq('id', owner.id).single());
  const rpc = (name, args) => service.rpc(name, args).then(data);
  const view = client(owner);
  const changeRole = async (role) => {
    assert.deepEqual(data(await view.rpc('update_family_member_role', { p_user_id: member.id, p_role: role })),
      [{ user_id: member.id, role }]);
    const page = await rpc('access_notice_page');
    assert.deepEqual(page.map(({ recipient_id, household_id, kind, attempts }) => ({ recipient_id, household_id, kind, attempts })),
      [{ recipient_id: member.id, household_id: householdId, kind: 'role', attempts: 0 }]);
    return page[0].id;
  };
  const checks = [];
  let address = member.email;
  const admin = {
    from: service.from.bind(service), rpc: service.rpc.bind(service),
    auth: { admin: { async getUserById(id) {
      checks.push(id);
      return authResponse(id, id === member.id ? address : undefined);
    } } },
  };
  const changeAddress = async email => {
    await rpc('fixture_access_address', { p_user: member.id, p_email: email });
    address = email;
  };
  return {
    householdId, changeRole, checks, admin,
    due: id => rpc('fixture_access_due', { p_id: id }),
    state: id => rpc('fixture_access_state', { p_id: id }),
    hasHandoff: id => rpc('fixture_access_has_handoff', { p_id: id }),
    changeAddress,
    dispatch: (fetcher, options = {}) => dispatchAccessNotices(admin, config, { env, fetcher, ...options }),
    async dispatchAcrossAddressChange(email, fetcher) {
      const getUserById = admin.auth.admin.getUserById;
      admin.auth.admin.getUserById = async id => {
        const response = await getUserById(id);
        await changeAddress(email);
        return response;
      };
      try {
        return await dispatchAccessNotices(admin, config, { env, fetcher });
      } finally {
        admin.auth.admin.getUserById = getUserById;
      }
    },
  };
}

test('competing access schedulers send one private email without consuming the optional allowance', local, async ({ signal }) => {
  await runFixture(async (fixture) => {
    const { client, readers: { owner, member }, service } = fixture;
    const scope = await accessFixture(fixture);
    const { householdId } = scope;
    const id = await scope.changeRole('owner');
    const claim = {
      p_id: id, p_recipient_id: member.id, p_household_id: householdId, p_kind: 'role', p_attempt: 1,
      p_email: member.email, p_payload_digest: createHash('sha256').update('fixture').digest('hex'),
    };
    assert.equal((await client(member).rpc('begin_access_notice_handoff', claim)).error?.code, '42501');
    assert.equal(data(await service.rpc('begin_access_notice_handoff', { ...claim, p_recipient_id: owner.id, p_email: owner.email })), 'skipped');
    assert.deepEqual(await scope.state(id), { state: 'pending', attempts: 0, provider_id: null, has_unsubscribe: false });

    const providerId = randomUUID();
    const access = localProvider(() => Response.json({ id: providerId }));
    const gate = new EventEmitter();
    const bothChecking = once(gate, 'checking', { signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]) });
    const getUserById = scope.admin.auth.admin.getUserById;
    scope.admin.auth.admin.getUserById = async (id) => {
      const response = await getUserById(id);
      if (scope.checks.length >= 2) gate.emit('checking');
      await bothChecking;
      return response;
    };
    const runs = await Promise.all([scope.dispatch(access.fetcher), scope.dispatch(access.fetcher)]);
    scope.admin.auth.admin.getUserById = getUserById;
    assert.deepEqual(runs.sort((a, b) => b.sent - a.sent), [result({ attempted: 1, sent: 1 }), result({ skipped: 1 })]);
    assert.deepEqual(scope.checks, [member.id, member.id]);
    assert.equal(access.requests.length, 1);
    const [send] = access.requests;
    assert.equal(send.url, 'https://api.resend.com/emails');
    assert.equal(send.key, 'access/' + id);
    const body = JSON.parse(send.body);
    assert.equal(body.to, member.email);
    assert.equal(body.subject, 'Mintea security notice');
    assert.equal(Object.keys(body.headers ?? {}).some(key => key.toLowerCase().startsWith('list-unsubscribe')), false);
    for (const content of [body.html, body.text]) {
      assert.match(content, /https:\/\/mintea\.example\.com\/family/);
      assert.doesNotMatch(content, /unsubscribe|notifications\?pane=preferences/i);
      for (const privateValue of [householdId, owner.id, owner.email, member.id, member.email]) {
        assert.equal(content.includes(privateValue), false);
      }
    }
    assert.deepEqual(await scope.state(id), { state: 'sent', attempts: 1, provider_id: providerId, has_unsubscribe: false });

    data(await service.from('notification_preferences').upsert({
      user_id: member.id, notification_kind: 'family-membership', email_enabled: true,
    }));
    const seedOptional = () => service.from('notifications').insert({
      household_id: householdId, recipient_user_id: member.id, notification_key: 'fixture:' + randomUUID(),
      notification_class: 'event', notification_kind: 'family-membership', severity: 'info', icon: 'people',
      title: 'Fixture', message: 'Fixture', action_label: 'Open', href: '/family',
    }).then(data);
    const optional = localProvider();
    const dispatchOptional = () => dispatchRecipient({ admin: scope.admin, userId: member.id, householdId },
      config, { env, fetcher: optional.fetcher });
    await seedOptional();
    assert.equal((await dispatchOptional()).sent, 1);
    assert.equal(JSON.parse(optional.requests[0].body).headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
    await seedOptional();
    assert.equal((await dispatchOptional()).suppressed, 1);
    assert.equal(optional.requests.length, 1);

    await scope.changeRole('member');
    const anotherAccess = localProvider();
    assert.deepEqual(await scope.dispatch(anotherAccess.fetcher), result({ attempted: 1, sent: 1 }));
    assert.equal(anotherAccess.requests.length, 1, 'optional caps cannot block an access notice');
  }, signal);
});

test('access retries retain the original bytes and hold a changed message or destination', local, async ({ signal }) => {
  await runFixture(async (fixture) => {
    const scope = await accessFixture(fixture);
    const receipt = randomUUID();
    const provider = localProvider(attempt => {
      if (attempt === 1) return new Response(null, { status: 503 });
      if (attempt === 2) throw new Error('Fixture lost the provider response after acceptance');
      return Response.json({ id: receipt });
    });
    const id = await scope.changeRole('owner');
    for (const attempts of [1, 2]) {
      assert.deepEqual(await scope.dispatch(provider.fetcher), result({ attempted: 1, failed: 1 }));
      assert.deepEqual(await scope.state(id), { state: 'pending', attempts, provider_id: null, has_unsubscribe: false });
      assert.deepEqual(await scope.dispatch(provider.fetcher), result(), 'respect retry backoff');
      await scope.due(id);
    }
    assert.deepEqual(await scope.dispatch(provider.fetcher), result({ attempted: 1, sent: 1 }));
    assert.deepEqual(await scope.state(id), { state: 'sent', attempts: 3, provider_id: receipt, has_unsubscribe: false });
    assert.equal(provider.requests.length, 3);
    assert.equal(provider.requests[0].key, 'access/' + id);
    assert.deepEqual(provider.requests[1], provider.requests[0]);
    assert.deepEqual(provider.requests[2], provider.requests[0]);

    const lost = localProvider(() => { throw new Error('Fixture lost the provider response'); });
    const changedCopy = await scope.changeRole('member');
    assert.deepEqual(await scope.dispatch(lost.fetcher), result({ attempted: 1, failed: 1 }));
    await scope.due(changedCopy);
    const unexpected = localProvider();
    assert.deepEqual(await scope.dispatch(unexpected.fetcher, {
      env: name => name === 'MINTEA_APP_URL' ? 'https://changed.example.com' : env(name),
    }), result({ held: 1 }));
    assert.deepEqual(await scope.state(changedCopy), { state: 'held', attempts: 1, provider_id: null, has_unsubscribe: false });

    const changedAddress = await scope.changeRole('owner');
    assert.deepEqual(await scope.dispatch(lost.fetcher), result({ attempted: 1, failed: 1 }));
    await scope.changeAddress('updated-member@example.test');
    await scope.due(changedAddress);
    assert.deepEqual(await scope.dispatch(unexpected.fetcher), result({ held: 1 }));
    assert.deepEqual(await scope.state(changedAddress), { state: 'held', attempts: 1, provider_id: null, has_unsubscribe: false });

    const staleAfterHandoff = await scope.changeRole('member');
    assert.deepEqual(await scope.dispatch(lost.fetcher), result({ attempted: 1, failed: 1 }));
    await scope.due(staleAfterHandoff);
    assert.deepEqual(await scope.dispatchAcrossAddressChange('another-member@example.test', unexpected.fetcher), result({ held: 1 }));
    assert.deepEqual(await scope.state(staleAfterHandoff), { state: 'held', attempts: 1, provider_id: null, has_unsubscribe: false });
    assert.equal(await scope.hasHandoff(staleAfterHandoff), true);
    assert.equal(lost.requests.length, 3);
    assert.deepEqual(unexpected.requests, []);
  }, signal);
});

test('a confirmed address change during Auth lookup retries before the first access handoff', local, async ({ signal }) => {
  await runFixture(async (fixture) => {
    const { service, readers: { member } } = fixture;
    const scope = await accessFixture(fixture);
    const updated = 'updated-member@example.test';
    const providerId = randomUUID();
    const provider = localProvider(() => Response.json({ id: providerId }));
    const id = await scope.changeRole('owner');

    assert.deepEqual(await scope.dispatchAcrossAddressChange(updated, provider.fetcher), result({ failed: 1 }));
    assert.deepEqual(await scope.state(id), { state: 'pending', attempts: 1, provider_id: null, has_unsubscribe: false });
    assert.equal(await scope.hasHandoff(id), false);
    assert.deepEqual(provider.requests, []);
    assert.deepEqual(await scope.dispatch(provider.fetcher), result(), 'respect Auth retry backoff');
    assert.deepEqual(scope.checks, [member.id]);

    await scope.due(id);
    assert.deepEqual(await scope.dispatch(provider.fetcher), result({ attempted: 1, sent: 1 }));
    assert.deepEqual(await scope.state(id), { state: 'sent', attempts: 2, provider_id: providerId, has_unsubscribe: false });
    assert.equal(provider.requests.length, 1);
    assert.equal(provider.requests[0].key, 'access/' + id);
    assert.equal(JSON.parse(provider.requests[0].body).to, updated);
    assert.equal(data(await service.rpc('finish_access_notice_handoff', {
      p_id: id, p_recipient_id: member.id, p_attempt: 1, p_provider_id: providerId,
    })), false);

    const suppressed = 'suppressed-member@example.test';
    data(await service.from('notification_email_suppressions').insert({ email: suppressed, reason: 'complaint' }));
    const blocked = await scope.changeRole('member');
    assert.deepEqual(await scope.dispatchAcrossAddressChange(suppressed, provider.fetcher), result({ held: 1 }));
    assert.deepEqual(await scope.state(blocked), { state: 'held', attempts: 0, provider_id: null, has_unsubscribe: false });
    assert.equal(await scope.hasHandoff(blocked), false);

    const exhausted = await scope.changeRole('owner');
    for (const attempt of [1, 2, 3, 4, 5]) {
      assert.deepEqual(await scope.dispatchAcrossAddressChange(`member-${attempt}@example.test`, provider.fetcher),
        attempt < 5 ? result({ failed: 1 }) : result({ held: 1 }));
      assert.equal(await scope.hasHandoff(exhausted), false);
      await scope.due(exhausted);
    }
    assert.deepEqual(await scope.state(exhausted), { state: 'held', attempts: 5, provider_id: null, has_unsubscribe: false });
    assert.deepEqual(await scope.dispatch(provider.fetcher), result());
    assert.equal(provider.requests.length, 1);
  }, signal);
});

test('accepted access feedback suppresses future mail and departure during Auth lookup prevents a handoff', local, async ({ signal }) => {
  await runFixture(async (fixture) => {
    const { client, readers: { member, owner }, service } = fixture;
    const scope = await accessFixture(fixture);
    const recipient = client(member);
    const providerId = randomUUID();
    const provider = localProvider(() => Response.json({ id: providerId }));
    const sent = await scope.changeRole('owner');
    assert.deepEqual(await scope.dispatch(provider.fetcher), result({ attempted: 1, sent: 1 }));
    assert.deepEqual(await scope.state(sent), { state: 'sent', attempts: 1, provider_id: providerId, has_unsubscribe: false });

    // Use the RPC called by the signed provider callback after envelope validation.
    const feedback = (api, email) => api.rpc('record_notification_email_feedback', {
      p_provider_id: providerId, p_email: email, p_reason: 'complaint',
    });
    const suppressions = () => service.from('notification_email_suppressions').select('email,reason').then(data);
    assert.equal((await feedback(recipient, member.email)).error?.code, '42501');
    assert.equal(data(await feedback(service, owner.email)), 'acknowledged');
    assert.deepEqual(await suppressions(), []);
    assert.equal(data(await feedback(service, member.email)), 'acknowledged');
    assert.equal(data(await feedback(service, member.email)), 'acknowledged');
    assert.deepEqual(await suppressions(), [{ email: member.email, reason: 'complaint' }]);
    const suppressed = await scope.changeRole('member');
    assert.deepEqual(await scope.dispatch(provider.fetcher), result({ held: 1 }));
    assert.deepEqual(await scope.state(suppressed), { state: 'held', attempts: 0, provider_id: null, has_unsubscribe: false });
    assert.equal(provider.requests.length, 1);

    data(await service.from('notification_email_suppressions').delete().eq('email', member.email));
    await scope.changeRole('owner');
    const leaving = await scope.changeRole('member');
    const gate = new EventEmitter();
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
    const checking = once(gate, 'checking', { signal: bounded });
    const released = once(gate, 'released', { signal: bounded });
    const getUserById = scope.admin.auth.admin.getUserById;
    scope.admin.auth.admin.getUserById = async (id) => {
      gate.emit('checking');
      await released;
      return getUserById(id);
    };
    const pending = scope.dispatch(provider.fetcher);
    let outcome;
    try {
      await checking;
      const review = data(await recipient.rpc('preview_family_exit', { p_household_id: scope.householdId }).single());
      assert.equal(review.status, 'ready');
      const moved = data(await recipient.rpc('commit_family_exit', {
        p_household_id: scope.householdId, p_revision: review.revision,
      }).single());
      assert.notEqual(moved.household_id, scope.householdId);
    } finally {
      gate.emit('released');
      outcome = await pending;
    }
    assert.deepEqual(outcome, result({ held: 1 }));
    assert.deepEqual(await scope.state(leaving), { state: 'held', attempts: 0, provider_id: null, has_unsubscribe: false });
    assert.deepEqual(data(await recipient.from('notifications').select('id').eq('id', leaving)), []);
    assert.equal(provider.requests.length, 1);
  }, signal);
});

test('a new role notice groups a prior Auth-only retry but preserves a real provider retry', local, async ({ signal }) => {
  await runFixture(async (fixture) => {
    const { client, readers: { member } } = fixture;
    const scope = await accessFixture(fixture);
    const provider = localProvider();
    const oldId = await scope.changeRole('owner');
    const getUserById = scope.admin.auth.admin.getUserById;
    scope.admin.auth.admin.getUserById = async () => ({ data: { user: null }, error: { status: 503 } });
    assert.deepEqual(await scope.dispatch(provider.fetcher), result({ failed: 1 }));
    assert.deepEqual(provider.requests, []);
    assert.deepEqual(await scope.state(oldId), { state: 'pending', attempts: 1, provider_id: null, has_unsubscribe: false });

    scope.admin.auth.admin.getUserById = getUserById;
    const current = await scope.changeRole('member');
    await scope.due(oldId);
    assert.deepEqual(await scope.dispatch(provider.fetcher), result({ attempted: 1, sent: 1 }));
    assert.deepEqual(provider.requests.map(({ key }) => key), ['access/' + current]);
    assert.deepEqual(await scope.state(oldId), { state: 'grouped', attempts: 1, provider_id: null, has_unsubscribe: false });
    const history = data(await client(member).from('notifications').select('id').in('id', [oldId, current]));
    assert.deepEqual(history.map(({ id }) => id).sort(), [oldId, current].sort());

    const ambiguous = await scope.changeRole('owner');
    const uncertainProvider = localProvider(attempt => {
      if (attempt === 1) throw new Error('Fixture lost the provider response');
      return Response.json({ id: randomUUID() });
    });
    assert.deepEqual(await scope.dispatch(uncertainProvider.fetcher), result({ attempted: 1, failed: 1 }));
    const next = await scope.changeRole('member');
    await scope.due(ambiguous);
    assert.deepEqual(await scope.dispatch(uncertainProvider.fetcher), result({ attempted: 2, sent: 2 }));
    const retried = uncertainProvider.requests.filter(({ key }) => key === 'access/' + ambiguous);
    assert.equal(retried.length, 2);
    assert.deepEqual(retried[1], retried[0]);
    assert.equal(uncertainProvider.requests.filter(({ key }) => key === 'access/' + next).length, 1);
  }, signal);
});

function familyRoster(client, owner, householdId) {
  const actor = client(owner);
  return {
    async join(reader) {
      const [{ token }] = data(await actor.rpc('create_family_invitation', { p_email: reader.email }));
      const invited = client(reader);
      const review = data(await invited.rpc('preview_family_invitation', { p_token: token }).single());
      assert.equal(review.status, 'ready');
      assert.deepEqual(data(await invited.rpc('accept_reviewed_family_invitation', {
        p_token: token, p_revision: review.revision,
      }).single()), { household_id: householdId, role: 'member' });
    },
    async leave(reader) {
      const api = client(reader);
      const { status, revision } = data(await api.rpc('preview_family_exit', { p_household_id: householdId }).single());
      assert.equal(status, 'ready');
      assert.notEqual(data(await api.rpc('commit_family_exit', {
        p_household_id: householdId, p_revision: revision,
      }).single()).household_id, householdId);
    },
  };
}

async function familyPushDevice(actor, service, owner, householdId) {
  const project = randomUUID();
  const device = randomUUID();
  const token = 'ExpoPushToken[LocalFamilyRejoin]';
  data(await service.from('native_push_projects').insert({ id: project, enabled: true }));
  assert.equal(data(await actor.rpc('reserve_native_push_device', {
    p_id: device, p_installation_id: randomUUID(), p_project_id: project, p_proof: '46'.repeat(32),
  })), true);
  assert.equal(data(await actor.rpc('activate_native_push_device', { p_id: device, p_token: token })), true);
  const target = { p_user_id: owner.id, p_household_id: householdId };
  return {
    token,
    enqueue: () => service.rpc('enqueue_native_push_deliveries', target).then(data),
    claim: () => service.rpc('begin_native_push_handoff', target).then(data),
    deliveries: () => service.from('native_push_deliveries')
      .select('id,notification_id,status,attempts').eq('device_id', device).then(data),
  };
}

test('a Family rejoin retires the unsent departure email and push but keeps other alerts and inbox history', local, async ({ signal }) => {
  await runFixture(async (fixture) => {
    const { client, service, readers: { owner, member, newcomer } } = fixture;
    const actor = client(owner);
    const scope = await accessFixture(fixture);
    const { householdId } = scope;
    const roster = familyRoster(client, owner, householdId);
    const rosterOptIn = () => service.from('notification_preferences').upsert({
      user_id: owner.id, notification_kind: 'family-membership', email_enabled: true,
    }).then(data);
    const departures = () => service.from('notifications')
      .select('id,notification_key,notification_deliveries(id,status,last_error)')
      .eq('recipient_user_id', owner.id).eq('household_id', householdId)
      .like('notification_key', 'event:family-member-left:%').then(data);

    await roster.join(newcomer);
    await rosterOptIn();
    const { enqueue, claim, deliveries } = await familyPushDevice(actor, service, owner, householdId);
    await roster.leave(member);
    assert.equal(await enqueue(), 1);
    const [before] = await departures();
    assert.equal(before.notification_deliveries[0].status, 'pending');
    // Keep one other member's newer departure pending so the rejoin's scope is observable.
    await roster.leave(newcomer);
    const otherDeparture = (await departures()).find(({ id }) => id !== before.id);
    assert.equal(otherDeparture.notification_deliveries[0].status, 'pending');

    const account = data(await service.from('accounts').insert({
      household_id: householdId, owner_user_id: owner.id, name: 'Fictional savings', type: 'depository',
      is_asset: true, is_manual: true, visibility: 'private',
    }).select('id').single());
    const [review] = data(await actor.rpc('preview_family_account_visibility', { p_household_id: householdId, p_account_ids: [account.id] }));
    data(await actor.rpc('apply_family_account_visibility', {
      p_household_id: householdId, p_audience_key: review.audience_key,
      p_changes: [{
        account_id: account.id, expected_visibility: 'private', expected_updated_at: review.updated_at, visibility: 'family',
      }],
    }));
    await roster.join(member);

    const after = await departures();
    assert.equal(after.length, 2);
    assert.equal(await enqueue(), 1, 'only the other member’s departure can be newly queued');
    const [valid] = await claim();
    assert.ok(valid);
    assert.deepEqual(await claim(), [], 'the original departure cannot reach a phone');
    const pushes = await deliveries();
    assert.equal(pushes.find(row => row.id === valid.id)?.notification_id, otherDeparture.id);
    const stopped = pushes.find(row => row.notification_id === before.id);
    assert.equal(stopped?.status, 'suppressed');
    assert.equal(stopped.attempts, 0);
    assert.equal(after.find(({ id }) => id === otherDeparture.id).notification_deliveries[0].status, 'pending');
    assert.deepEqual(data(await actor.from('notifications').select('id').eq('id', before.id)), [{ id: before.id }]);

    const access = localProvider();
    const admin = {
      from: service.from.bind(service), rpc: service.rpc.bind(service),
      auth: { admin: { getUserById: async id => authResponse(id, id === owner.id ? owner.email : undefined) } },
    };
    const page = data(await service.rpc('access_notice_page'));
    assert.deepEqual(page.map(({ recipient_id, kind }) => ({ recipient_id, kind })), [{ recipient_id: owner.id, kind: 'shared-reader' }]);
    assert.deepEqual(await dispatchAccessNotices(admin, config, { env, fetcher: access.fetcher }), result({ attempted: 1, sent: 1 }));
    assert.equal(JSON.parse(access.requests[0].body).to, owner.email);

    const optional = localProvider();
    assert.equal((await dispatchRecipient({ admin, userId: owner.id, householdId }, config, { env, fetcher: optional.fetcher })).sent, 1);
    assert.equal(optional.requests.length, 1);
    const delivered = await departures();
    assert.equal(delivered.find(({ id }) => id === before.id).notification_deliveries[0].status, 'suppressed');
    assert.equal(delivered.find(({ id }) => id === otherDeparture.id).notification_deliveries[0].status, 'sent');
  }, signal);
});

test('a Family rejoin during email lookup retires the old join and departure, and delivers the current join once', local, async ({ signal }) => {
  await runFixture(async (fixture) => {
    const { client, service, readers: { owner, member, newcomer } } = fixture;
    const actor = client(owner);
    const { householdId } = await accessFixture(fixture);
    const roster = familyRoster(client, owner, householdId);
    const push = await familyPushDevice(actor, service, owner, householdId);
    data(await service.from('notification_preferences').upsert([owner, member].map(({ id }) => ({
      user_id: id, notification_kind: 'family-membership', in_app_enabled: true, email_enabled: true,
    }))));
    const alerts = (api, reader) => api.from('notifications')
      .select('id,notification_key,version,notification_deliveries(status)')
      .eq('recipient_user_id', reader.id).eq('household_id', householdId)
      .like('notification_key', 'event:family-member-%').order('id').then(data);

    await roster.join(newcomer);
    const before = await alerts(service, owner);
    assert.equal(before.length, 1);
    const [original] = before;
    assert.match(original.notification_key, /^event:family-member-joined:/);
    assert.deepEqual(original.notification_deliveries, [{ status: 'pending' }]);
    assert.equal(await push.enqueue(), 1);

    const gate = new EventEmitter();
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
    const checking = once(gate, 'checking', { signal: bounded });
    const released = once(gate, 'released', { signal: bounded });
    const provider = localProvider();
    const getUserById = async id => {
      assert.equal(id, owner.id);
      return authResponse(id, owner.email);
    };
    const admin = {
      from: service.from.bind(service), rpc: service.rpc.bind(service),
      auth: { admin: { async getUserById(id) {
        gate.emit('checking');
        await released;
        return getUserById(id);
      } } },
    };
    const dispatch = () => dispatchRecipient({ admin, userId: owner.id, householdId }, config, { env, fetcher: provider.fetcher });
    const pending = dispatch();
    try {
      await checking;
      await roster.leave(newcomer);
      await roster.join(newcomer);
    } finally {
      gate.emit('released');
      const previous = await pending;
      assert.equal(previous.sent, 0);
      assert.deepEqual(provider.requests, []);
    }

    const history = await alerts(service, owner);
    assert.equal(history.length, 3);
    const departure = history.find(row => row.notification_key.startsWith('event:family-member-left:'));
    const current = history.find(row => row.id !== original.id && row.notification_key.startsWith('event:family-member-joined:'));
    assert.ok(departure && current);
    assert.deepEqual(history.find(row => row.id === original.id).notification_deliveries, [{ status: 'suppressed' }]);
    assert.deepEqual(departure.notification_deliveries, [{ status: 'suppressed' }]);
    assert.deepEqual(current.notification_deliveries, [{ status: 'pending' }]);
    const inbox = data(await actor.from('notifications').select('id').eq('household_id', householdId)
      .in('id', history.map(({ id }) => id)));
    assert.deepEqual(inbox.map(({ id }) => id).sort(), history.map(({ id }) => id).sort());

    assert.equal(await push.enqueue(), 1);
    const [claim] = await push.claim();
    assert.equal(claim?.token, push.token);
    assert.deepEqual(await push.claim(), []);
    const pushes = await push.deliveries();
    assert.equal(pushes.find(row => row.id === claim.id)?.notification_id, current.id);
    const oldPush = pushes.find(row => row.notification_id === original.id);
    assert.deepEqual([oldPush?.status, oldPush?.attempts], ['suppressed', 0]);

    const otherRecipient = await alerts(service, member);
    assert.equal(otherRecipient.filter(row => row.notification_deliveries[0]?.status === 'pending').length, 1);
    admin.auth.admin.getUserById = getUserById;
    assert.equal((await dispatch()).sent, 1);
    assert.equal((await dispatch()).sent, 0);
    assert.deepEqual(provider.requests.map(({ key, body }) => [key, JSON.parse(body).to]), [
      [`notification/${current.id}/${current.version}`, owner.email],
    ]);
    assert.deepEqual(await alerts(service, member), otherRecipient);
  }, signal);
});
