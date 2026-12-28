import assert from 'node:assert/strict';
import test from 'node:test';
import { asUser, card, cash, home, linked, member, otherHome, outsider, owner, rows, scenario } from './support/household.mjs';
import { notificationMailCapacitySql } from './support/notificationMailCapacity.mjs';

const migration = '20261228067000_confirm_family_access_changes.sql';

const notices = (db, kind) => rows(db, `
  select id, recipient_user_id, notification_key, notification_class, title, message, href, payload
  from public.notifications where household_id = $1 and notification_kind = $2 order by id
`, [home, kind]);
const inbox = (db, user, kind) => asUser(db, user, () => notices(db, kind));
const accessOutbox = (db) => rows(db, `
  select id, recipient_id, membership_token, kind, state, attempts
  from mintea_mail.access_outbox where household_id = $1 order by created_at, id
`, [home]);
const optionalDeliveries = (db) => rows(db, `
  select n.notification_kind, d.recipient_user_id
  from public.notification_deliveries d join public.notifications n on n.id = d.notification_id
  where n.household_id = $1 order by d.recipient_user_id
`, [home]);

function assertGenericNotice(notice, prefix, ...privateValues) {
  assert.equal(notice.notification_class, 'event');
  assert.equal(notice.href, '/family');
  assert.deepEqual(notice.payload, {});
  assert.ok(notice.notification_key.startsWith(`event:${prefix}:`));
  const content = [notice.title, notice.message, notice.notification_key, notice.href].join(' ');
  for (const value of privateValues) assert.ok(!content.includes(value));
}

test('a committed Family role change reaches only the target and preserves an uncertain provider handoff', () => scenario(async (db, upgrade) => {
  const [actor, target] = await rows(db, `
    select membership_token from public.household_members where household_id = $1 order by user_id
  `, [home]);
  const change = (from, to, user = owner) => asUser(db, user, () => rows(db, `
    select * from public.update_reviewed_family_member_role($1,$2,$3,$4,$5,$6)
  `, [home, actor.membership_token, member, target.membership_token, from, to]));

  await change('member', 'owner');
  await change('owner', 'member');
  await upgrade();
  assert.deepEqual(await notices(db, 'family-access'), []);
  assert.deepEqual(await accessOutbox(db), []);

  await asUser(db, member, () => db.query(`
    insert into public.notification_preferences (user_id, notification_kind, in_app_enabled, email_enabled)
    values ($1,'family-access',false,false)
  `, [member]));
  await assert.rejects(change('member', 'owner', member), { code: '42501' });
  await change('member', 'member');
  assert.deepEqual(await accessOutbox(db), []);

  await db.exec('begin');
  try {
    await change('member', 'owner');
    assert.equal((await accessOutbox(db)).length, 1);
    assert.equal((await notices(db, 'family-access')).length, 1);
  } finally {
    await db.exec('rollback');
  }
  assert.deepEqual(await accessOutbox(db), []);
  assert.deepEqual(await notices(db, 'family-access'), []);

  assert.deepEqual(await change('member', 'owner'), [{ user_id: member, role: 'owner' }]);
  const [first] = await accessOutbox(db);
  assert.deepEqual(first, {
    id: first.id, recipient_id: member, membership_token: target.membership_token,
    kind: 'role', state: 'pending', attempts: 0,
  });
  await assert.rejects(change('member', 'owner'), { code: '40001' });
  await change('owner', 'owner');
  assert.deepEqual(await accessOutbox(db), [first]);

  await change('owner', 'member');
  const [grouped, attempted] = await accessOutbox(db);
  assert.deepEqual(grouped, { ...first, state: 'grouped' });
  assert.equal(attempted.state, 'pending');
  // A real provider retry has a durable handoff even if its reply was lost.
  await db.exec(notificationMailCapacitySql);
  assert.deepEqual(await rows(db, `
    select public.begin_access_notice_handoff($1,$2,$3,'role',1,'member@example.test',repeat('a',64)) as state
  `, [attempted.id, member, home]), [{ state: 'ready' }]);
  assert.deepEqual(await rows(db, `
    select public.finish_access_notice_handoff($1,$2,1,null) as recorded
  `, [attempted.id, member]), [{ recorded: true }]);
  await change('member', 'owner');
  const jobs = await accessOutbox(db);
  assert.deepEqual(jobs.slice(0, 2), [grouped, { ...attempted, attempts: 1 }]);
  assert.equal(jobs.length, 3);
  assert.equal(jobs[2].state, 'pending');
  assert.equal(jobs[2].attempts, 0);

  const received = await inbox(db, member, 'family-access');
  assert.deepEqual(received.map(({ id }) => id), jobs.map(({ id }) => id).sort());
  for (const notice of received) {
    assert.equal(notice.recipient_user_id, member);
    assertGenericNotice(notice, 'family-access', owner, member, 'owner@example.test', 'member@example.test');
  }
  assert.match(received.find(({ id }) => id === first.id).message, /changed to Owner/);
  assert.match(received.find(({ id }) => id === attempted.id).message, /changed to Member/);
  assert.deepEqual(await inbox(db, owner, 'family-access'), []);
  assert.deepEqual(await inbox(db, outsider, 'family-access'), []);
  assert.deepEqual(await optionalDeliveries(db), []);

  for (const role of ['anon', 'authenticated', 'service_role']) {
    const [privileges] = await rows(db, `
      select has_table_privilege($1,'mintea_mail.access_outbox','SELECT, INSERT, UPDATE, DELETE') as outbox,
             has_function_privilege($1,'mintea_mail.queue_access(uuid,uuid,uuid,text,text)','EXECUTE') as queue,
             has_function_privilege($1,'public.access_notice_page()','EXECUTE') as page
    `, [role]);
    assert.deepEqual(privileges, { outbox: false, queue: false, page: role === 'service_role' });
  }
  await asUser(db, member, async () => {
    await assert.rejects(db.query('select * from mintea_mail.access_outbox'), { code: '42501' });
    await assert.rejects(db.query('select public.access_notice_page()'), { code: '42501' });
  });
}, { deferFrom: migration }));

test('reviewed bulk sharing emits one private in-app event per affected peer and ignores replays', () => scenario(async (db) => {
  const peer = '03db0000-0000-4000-8000-000000000010';
  await db.query("insert into auth.users (id,email) values ($1,'second-peer@example.test')", [peer]);
  await db.query('insert into public.profiles (id,household_id) values ($1,$2)', [peer, home]);
  await db.query("insert into public.household_members (user_id,household_id,role) values ($1,$2,'member')", [peer, home]);
  const preview = await asUser(db, owner, () => rows(db, `
    select account_id, visibility, updated_at::text, audience_key
    from public.preview_family_account_visibility($1,$2)
  `, [home, [cash, card]]));
  const changes = preview.map(({ account_id, visibility, updated_at }) => ({
    account_id, expected_visibility: visibility, expected_updated_at: updated_at,
    visibility: visibility === 'private' ? 'family' : 'private',
  }));
  const apply = (request) => asUser(db, owner, () => rows(db, `
    select account_id, visibility from public.apply_family_account_visibility($1,$2,$3::jsonb) order by account_id
  `, [home, preview[0].audience_key, JSON.stringify(request)]));
  const stale = [{ ...changes[0], expected_updated_at: '2020-01-01T00:00:00Z' }, changes[1]];
  await assert.rejects(apply(stale), { code: '40001' });
  assert.deepEqual(await notices(db, 'family-sharing'), []);
  const jobsBefore = await accessOutbox(db);
  const deliveriesBefore = await optionalDeliveries(db);

  assert.deepEqual(await apply(changes), [
    { account_id: cash, visibility: 'private' }, { account_id: card, visibility: 'family' },
  ]);
  const events = await notices(db, 'family-sharing');
  assert.deepEqual(events.map(({ recipient_user_id }) => recipient_user_id).sort(), [member, peer]);
  for (const notice of events) {
    assertGenericNotice(notice, 'family-sharing', owner, cash, card, 'Cash', 'Card', 'owner@example.test');
  }
  assert.deepEqual(await inbox(db, member, 'family-sharing'), events.filter(n => n.recipient_user_id === member));
  assert.deepEqual(await inbox(db, peer, 'family-sharing'), events.filter(n => n.recipient_user_id === peer));
  assert.deepEqual(await inbox(db, owner, 'family-sharing'), []);
  assert.deepEqual(await inbox(db, outsider, 'family-sharing'), []);

  await asUser(db, member, () => db.query(`
    insert into public.notification_preferences (user_id, notification_kind, in_app_enabled)
    values ($1,'family-sharing',false)
  `, [member]));
  assert.deepEqual(await inbox(db, member, 'family-sharing'), []);
  await assert.rejects(apply(changes), { code: '40001' });
  await db.query('update public.accounts set visibility = visibility where id = any($1::uuid[])', [[cash, card]]);
  assert.deepEqual(await notices(db, 'family-sharing'), events);
  assert.deepEqual(await accessOutbox(db), jobsBefore);
  assert.deepEqual(await optionalDeliveries(db), deliveriesBefore);
}));

test('an accepted invitation sends access notices only to peers with active shared accounts', () => scenario(async (db, upgrade) => {
  await db.query("update public.households set name = 'My Household' where id = $1", [otherHome]);
  await db.query('select public.seed_default_categories($1)', [otherHome]);
  await db.query(`
    insert into public.accounts (household_id, owner_user_id, name, type, visibility, deleted_at, is_manual, is_asset)
    values ($1,$2,'Private savings','depository','private',null,true,true),
           ($1,$2,'Retired shared savings','depository','family',now(),true,true)
  `, [home, member]);
  await upgrade();
  // Use the same login-bound opt-in that a Family reader sees in Settings.
  // A direct authenticated insert can disable email but cannot grant consent.
  const prefs = async (user, household) => {
    await db.query("insert into auth.sessions (id,user_id,aal) values ($1,$1,'aal1')", [user]);
    await asUser(db, user, async () => {
      await db.query("select set_config('request.jwt.claims', $1, false)", [
        JSON.stringify({ session_id: user, aal: 'aal1' }),
      ]);
      try {
        await db.query("select public.set_alert_email_preference($1,$2,'family-membership',true,null)", [user, household]);
        await db.query(`
          insert into public.notification_preferences (user_id, notification_kind, in_app_enabled, email_enabled)
          values ($1,'family-access',false,false)
        `, [user]);
      } finally {
        await db.query("select set_config('request.jwt.claims','{}',false)");
      }
    });
  };
  await prefs(owner, home);
  await prefs(member, home);
  await prefs(outsider, otherHome);
  const optionalBefore = await notices(db, 'family-membership');
  const [invite] = await asUser(db, owner, () => rows(db, `
    select id, token from public.create_family_invitation($1)
  `, ['outside@example.test']));
  const [review] = await asUser(db, outsider, () => rows(db, `
    select status, blockers, revision from public.preview_family_invitation($1)
  `, [invite.token]));
  assert.equal(review.status, 'ready');
  assert.deepEqual(review.blockers, []);
  const accept = () => asUser(db, outsider, () => rows(db, `
    select * from public.accept_reviewed_family_invitation($1,$2)
  `, [invite.token, review.revision]));

  await db.exec('begin');
  try {
    await accept();
    assert.equal((await accessOutbox(db)).length, 1);
  } finally {
    await db.exec('rollback');
  }
  assert.deepEqual(await accessOutbox(db), []);
  assert.deepEqual(await notices(db, 'family-membership'), optionalBefore);
  assert.deepEqual(await rows(db, 'select household_id from public.profiles where id = $1', [outsider]),
    [{ household_id: otherHome }]);
  assert.deepEqual(await rows(db, 'select accepted_at from public.family_invitations where id = $1', [invite.id]),
    [{ accepted_at: null }]);

  assert.deepEqual(await accept(), [{ household_id: home, role: 'member' }]);
  const essential = await inbox(db, owner, 'family-access');
  assert.equal(essential.length, 1);
  const optional = (await notices(db, 'family-membership')).filter(n => !optionalBefore.some(old => old.id === n.id));
  assert.deepEqual(optional.map(({ recipient_user_id }) => recipient_user_id), [member]);
  for (const [notice, prefix] of [[essential[0], 'family-access'], [optional[0], 'family-member-joined']]) {
    assertGenericNotice(notice, prefix, outsider, invite.token, 'outside@example.test', cash, linked, 'Cash', 'Linked');
  }
  const [membership] = await rows(db, 'select membership_token from public.household_members where user_id = $1', [owner]);
  const jobs = await accessOutbox(db);
  assert.deepEqual(jobs, [{ id: essential[0].id, recipient_id: owner, membership_token: membership.membership_token,
    kind: 'shared-reader', state: 'pending', attempts: 0 }]);
  assert.deepEqual(await inbox(db, member, 'family-access'), []);
  assert.deepEqual(await inbox(db, outsider, 'family-access'), []);
  assert.deepEqual(await inbox(db, outsider, 'family-membership'), []);
  assert.deepEqual(await optionalDeliveries(db), [{ notification_kind: 'family-membership', recipient_user_id: member }]);
  assert.deepEqual(await accept(), [{ household_id: home, role: 'member' }]);
  assert.deepEqual(await accessOutbox(db), jobs);
  assert.equal((await notices(db, 'family-membership')).length, optionalBefore.length + 1);
}, { deferFrom: migration }));
