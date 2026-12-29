import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';
import { asUser, home, member, owner, rows, scenario } from './support/household.mjs';
import { mailReviewId, notificationMailReviewSql, notificationMailCapacitySql } from './support/notificationMailCapacity.mjs';

const topics = ['budget', 'connection-health', 'family-membership', 'weekly-review'];
const digest = () => createHash('sha256').update(randomUUID()).digest('hex');
const requestOffer = 'select public.read_optional_email_consent_offer() as offer';
const requestReview = 'select public.read_optional_email_review() as review';

async function worker(db, run) {
  await db.exec('set role service_role');
  try { return await run(); } finally { await db.exec('reset role'); }
}

async function signedIn(db) {
  const session = randomUUID();
  await db.query("insert into auth.sessions(id,user_id,aal) values ($1,$2,'aal1')", [session, owner]);
  await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ session_id: session, aal: 'aal1' })]);
  return session;
}

async function choices(db, user = owner) {
  return rows(db, `select notification_kind as topic,email_enabled as enabled, in_app_enabled as in_app,email_choice_version as revision
    from public.notification_preferences where user_id=$1 order by notification_kind`, [user]);
}

async function consent(db, { topic = 'family-membership', expected = null, review = mailReviewId, disclosure = 'optional-alerts-v1', email = 'owner@example.test' } = {}) {
  await asUser(db, owner, () => db.query('select public.consent_optional_notification_email($1,$2,$3,$4,$5,$6,$7)',
    [owner, home, topic, expected, disclosure, review, email]));
}

async function queue(db) {
  const [{ id: notice }] = await rows(db, `insert into public.notifications
    (household_id,recipient_user_id,notification_key,notification_class,notification_kind,severity,icon,title,message,action_label,href)
    values ($1,$2,$3,'event','family-membership','info','people','Fictional notice','Fictional notice','Open','/family') returning id`,
  [home, owner, randomUUID()]);
  const [{ id }] = await rows(db, 'select id from public.notification_deliveries where notification_id=$1', [notice]);
  return id;
}

async function admit(db, id, token, { review = mailReviewId, attempt = 1, email = 'owner@example.test', payload = token } = {}) {
  return worker(db, async () => (await rows(db, 'select public.begin_notification_email_handoff($1,$2,$3,1,$4,$5,$6,$7,$8) as result',
    [id, owner, home, attempt, email, token, payload, review]))[0].result);
}

async function withdraw(db, token) {
  return worker(db, async () => (await rows(db, 'select public.unsubscribe_notification_email($1) as withdrawn', [token]))[0].withdrawn);
}

test('review, scoped opt-in evidence and a continuous verified address are required for release of optional mail', () =>
  scenario(async db => {
    await signedIn(db);
    await db.exec(notificationMailCapacitySql);
    assert.equal((await worker(db, () => rows(db, requestReview)))[0].review, null);
    assert.equal((await asUser(db, owner, () => rows(db, requestOffer)))[0].offer, null);
    await assert.rejects(consent(db), { code: '40001' });

    await db.exec(notificationMailReviewSql());
    const [{ offer }] = await asUser(db, owner, () => rows(db, requestOffer));
    assert.deepEqual(Object.keys(offer).sort(), ['disclosure','legal_name','postal_address','reply_to','review_id']);
    assert.equal(offer.review_id, mailReviewId);
    await asUser(db, owner, async () => {
      await assert.rejects(rows(db, requestReview), { code: '42501' });
      await assert.rejects(rows(db, 'select * from mintea_mail.optional_consent'), { code: '42501' });
      await assert.rejects(rows(db, 'select public.unsubscribe_notification_email(null)'), { code: '42501' });
    });
    await worker(db, async () => {
      await assert.rejects(rows(db, requestOffer), { code: '42501' });
      await assert.rejects(rows(db, 'select mintea_mail.begin_notification_email_handoff(null,null,null,1,1,null,null,null)'), { code: '42501' });
      await assert.rejects(rows(db, 'select * from mintea_mail.optional_sender_review'), { code: '42501' });
    });
    await assert.rejects(consent(db, { disclosure: 'older-copy' }), { code: '22023' });
    await assert.rejects(consent(db, { review: randomUUID() }), { code: '40001' });

    // An older client can still save/withdraw its preference. No evidence is
    // invented for that choice and no provider attempt survives admission.
    await asUser(db, owner, () => db.query("select public.set_alert_email_preference($1,$2,'family-membership',true,null)", [owner, home]));
    const unreviewed = await queue(db);
    await assert.rejects(admit(db, unreviewed, digest(), { review: randomUUID() }), { code: 'PT429' });
    assert.equal(await admit(db, unreviewed, digest()), 'suppressed');
    assert.deepEqual(await rows(db, 'select delivery_id from mintea_mail.handoffs'), []);
    assert.deepEqual(await rows(db, 'select optional from mintea_mail.send_counts'), []);

    await consent(db, { expected: (await choices(db))[0].revision });
    const [proof] = await rows(db, 'select recipient_id,topic,disclosure,granted_at,ended_at from mintea_mail.optional_consent');
    assert.equal(proof.recipient_id, owner);
    assert.equal(proof.topic, 'family-membership');
    assert.equal(proof.disclosure, 'optional-alerts-v1');
    assert.ok(proof.granted_at);
    assert.equal(proof.ended_at, null);

    const pending = await queue(db);
    const original = (await choices(db))[0];
    await db.query("update auth.users set email='new@example.test' where id=$1", [owner]);
    const changed = await choices(db);
    assert.equal(changed.filter(choice => choice.enabled).length, 0);
    assert.equal((await rows(db, 'select status from public.notification_deliveries where id=$1', [pending]))[0].status, 'suppressed');
    await db.query("update auth.users set email='owner@example.test' where id=$1", [owner]);
    const restored = (await choices(db)).find(choice => choice.topic === original.topic);
    assert.equal(restored.enabled, false);
    assert.notEqual(restored.revision, original.revision);
    assert.ok((await rows(db, 'select ended_at from mintea_mail.optional_consent'))[0].ended_at);

    await consent(db, { expected: restored.revision });
    const current = await queue(db);
    assert.equal(await admit(db, current, digest()), 'ready');
    const restartReview = randomUUID();
    await db.query(`update mintea_mail.optional_sender_review set review_id=$1, reviewed_at=now()-interval '2 days',
      approved_until=now()-interval '1 day'`, [restartReview]);
    assert.equal((await worker(db, () => rows(db, requestReview)))[0].review, null);
    await assert.rejects(consent(db, { topic: 'budget', review: restartReview }), { code: '40001' });
  }));

test('consent cleanup reports another batch even without mail and retains current or recent grants', () =>
  scenario(async db => {
    await db.query(`insert into mintea_mail.optional_consent
        (recipient_id,topic,consent_id,sender_identity,disclosure,granted_at,address_binding,ended_at)
      select $1, 'budget', gen_random_uuid(), gen_random_uuid(), 'optional-alerts-v1',
        now() - interval '100 days', sha256(gen_random_uuid()::text::bytea),
        case when n <= 51 then now() - interval '91 days' when n = 52 then now() - interval '89 days' end
        from generate_series(1,53) n`, [owner]);
    const cleanup = () => worker(db, async () => (await rows(db,
      'select public.prune_notification_email_history() as result'))[0].result);
    assert.deepEqual(await cleanup(), { jobs_removed: 0, receipts_changed: 50 });
    assert.deepEqual(await cleanup(), { jobs_removed: 0, receipts_changed: 1 });
    assert.deepEqual(await cleanup(), { jobs_removed: 0, receipts_changed: 0 });
    assert.deepEqual(await rows(db, `select count(*)::int as remaining, count(ended_at)::int as recent
      from mintea_mail.optional_consent`), [{ remaining: 2, recent: 1 }]);
  }));

test('pruning preserves every signed-out withdrawal day, address scope and later choices across retries', () =>
  scenario(async db => {
    const session = await signedIn(db);
    await db.exec(notificationMailCapacitySql + notificationMailReviewSql());
    await db.query("insert into public.notification_preferences (user_id,notification_kind,email_enabled) values ($1,'family-membership',true)", [member]);

    for (const [age, provider, delayed] of [[44, false, false], [45, true, false], [46, false, false],
      [59, true, false], [60, false, false], [74, true, false], [76, true, true], [76, false, false]]) {
      const previous = (await choices(db)).find(choice => choice.topic === 'family-membership');
      await consent(db, { expected: previous?.revision ?? null });
      const issued = await queue(db);
      const token = digest();
      assert.equal(await admit(db, issued, token), 'ready');

      // A later topic and an already open draft have independent histories.
      const earlier = await choices(db);
      const get = name => earlier.find(choice => choice.topic === name)?.revision ?? null;
      if (age === 46) await consent(db, { topic: 'budget', expected: get('budget') });
      if (age === 59) await db.query('delete from auth.sessions where id=$1', [session]);
      const deliveryMark = provider ? randomUUID() : null;
      await db.query(`update mintea_mail.handoffs set first_at=now()-($2+1)*interval '24 hours',
          last_at=now()-$2*interval '24 hours', provider_id=$3,
          provider_outcome=case when $4 then 'delivered' end,
          provider_outcome_at=case when $4 then now()-interval '72 days' end,
          withdrawal_extended_at=case when $4 then now()-interval '72 days' end where delivery_id=$1`,
        [issued, age, deliveryMark, delayed]);
      if (age === 46) {
        const pending = await queue(db);
        assert.equal((await rows(db, 'select status from public.notification_deliveries where id=$1', [pending]))[0].status, 'pending');
      }

      await worker(db, () => db.query('select public.prune_notification_email_history()'));
      assert.equal(await withdraw(db, digest()), false);
      const effective = age <= 75 || delayed;
      assert.equal(await withdraw(db, token), effective, 'withdrawal after pruning at day ' + age);
      const saved = await choices(db);
      assert.equal(saved.find(choice => choice.topic === 'family-membership').enabled, !effective);
      assert.deepEqual(await withdraw(db, token), false);
      assert.deepEqual(await choices(db), saved, 'a replay must not change the preference versions');
      if (age === 46) {
        assert.equal(saved.find(choice => choice.topic === 'budget').enabled, true);
        await assert.rejects(consent(db, { topic: 'connection-health', expected: get('connection-health') }), { code: '40001' });
        assert.equal((await rows(db, "select count(*)::integer as count from public.notification_deliveries where channel='email' and status='pending'"))[0].count, 0);
      }
      if (age === 59) await db.query("insert into auth.sessions (id,user_id,aal) values ($1,$2,'aal1')", [session, owner]);
    }
    assert.equal((await choices(db, member))[0].enabled, true);
  }));

test('the address and choice seen on screen must both be current, including absent topics and a restored address', () =>
  scenario(async db => {
    await signedIn(db);
    await db.exec(notificationMailCapacitySql + notificationMailReviewSql());
    const original = 'owner@example.test';
    const next = 'changed@example.test';
    const change = email => db.query('update auth.users set email=$1 where id=$2', [email, owner]);
    const version = async topic => (await choices(db)).find(row => row.topic === topic)?.revision ?? null;
    await asUser(db, owner, () => db.query("select public.set_alert_email_preference($1,$2,'budget',false,null)", [owner, home]));
    await db.query(`update public.notification_preferences set in_app_enabled=false, quiet_hours_start='21:00',
      quiet_hours_end='06:00', timezone='America/New_York' where user_id=$1 and notification_kind='budget'`, [owner]);
    const before = await version('budget');
    assert.ok(before);
    assert.equal(await version('family-membership'), null);
    await change(original);
    assert.equal(await version('budget'), before, 'unrelated updates do not invalidate the open form');
    await change(next);
    const after = await version('budget');
    assert.ok(after && before !== after);
    const inserted = await version('family-membership');
    assert.ok(inserted);
    for (const request of [
      { topic: 'budget', expected: before, email: next },
      { topic: 'budget', expected: after, email: original },
      { topic: 'budget', expected: after, email: null },
      { expected: null, email: next },
      { expected: inserted, email: original },
    ]) await assert.rejects(consent(db, request), { code: '40001' });
    await change(original);
    for (const request of [{ topic: 'budget', expected: before }, { topic: 'budget', expected: after }, {}, { expected: inserted }]) {
      await assert.rejects(consent(db, request), { code: '40001' });
    }
    assert.deepEqual(await rows(db, 'select topic from mintea_mail.optional_consent'), []);
    assert.deepEqual(await rows(db, `select in_app_enabled, quiet_hours_start, quiet_hours_end, timezone
      from public.notification_preferences where user_id=$1 and notification_kind='budget'`, [owner]),
    [{ in_app_enabled: false, quiet_hours_start: '21:00:00', quiet_hours_end: '06:00:00', timezone: 'America/New_York' }]);
    assert.deepEqual(await choices(db, member), []);
    await consent(db, { expected: await version('family-membership'), email: original.toUpperCase() });
    assert.equal(await admit(db, await queue(db), digest()), 'ready');
    await change(next);
    assert.ok((await choices(db)).every(row => !row.enabled));
    await consent(db, { topic: 'weekly-review', expected: await version('weekly-review'), email: next });
    assert.deepEqual((await choices(db)).filter(row => row.enabled).map(row => row.topic), ['weekly-review']);
  }));

test('lost acceptance, mismatched feedback, out-of-order corrections and retries preserve one bounded withdrawal window', () =>
  scenario(async db => {
    await signedIn(db);
    await db.exec(notificationMailCapacitySql + notificationMailReviewSql());
    const age = (id, days) => db.query(`update mintea_mail.handoffs
      set first_at=first_at-$2*interval '24 hours', last_at=last_at-$2*interval '24 hours',
          provider_sent_at=provider_sent_at-$2*interval '24 hours',
          withdrawal_extended_at=withdrawal_extended_at-$2*interval '24 hours',
          provider_outcome_at=provider_outcome_at-$2*interval '24 hours'
      where delivery_id=$1`, [id, days]);
    const inspect = async id => (await rows(db, `select feedback_reference as tag, provider_id, provider_outcome,
      provider_sent_at, withdrawal_extended_at, mintea_mail.optional_withdrawal_until(h) as deadline,
      token_digest is not null as usable from mintea_mail.handoffs h where delivery_id=$1`, [id]))[0];
    const prune = () => worker(db, () => db.query('select public.prune_notification_email_history()'));
    const issue = async () => {
      const previous = (await choices(db)).find(row => row.topic === 'family-membership');
      await consent(db, { expected: previous?.revision ?? null });
      const id = await queue(db);
      const token = digest();
      assert.equal(await admit(db, id, token), 'ready');
      return { id, token, provider: randomUUID(), tag: (await inspect(id)).tag };
    };
    const outcome = async ({ provider, tag }, type, at, email = 'owner@example.test') =>
      worker(db, () => rows(db, 'select public.record_notification_email_outcome($1,$2,$3,$4,$5)', [provider, email, type, at, tag]));
    const first = await issue();
    await age(first.id, 46);
    await prune();
    const time = days => new Date(Date.now() - days * 86400_000);
    const sent = time(8), delivered = time(6);
    const initial = await inspect(first.id);
    for (const request of [
      [first, 'sent', sent, 'other@example.test'],
      [{ ...first, tag: digest() }, 'delivered', delivered],
      [{ ...first, tag: null }, 'sent', sent],
      [first, 'sent', time(49)],
      [first, 'sent', time(-1)],
    ]) {
      await outcome(...request);
      assert.deepEqual(await inspect(first.id), initial);
    }
    await outcome(first, 'sent', sent);
    const reported = await inspect(first.id);
    assert.equal(reported.provider_id, first.provider);
    assert.equal(reported.provider_outcome, null, 'provider reported send is separate from inbox delivery');
    assert.equal(reported.provider_sent_at.valueOf(), sent.valueOf());
    await outcome({ ...first, provider: randomUUID() }, 'delivered', delivered);
    assert.deepEqual(await inspect(first.id), reported);
    await outcome(first, 'delivered', delivered);
    const received = await inspect(first.id);
    assert.equal(received.provider_outcome, 'delivered');
    assert.equal(received.deadline.valueOf(), delivered.valueOf() + 75 * 86400_000);
    await outcome(first, 'failed', time(4));
    await outcome(first, 'sent', sent);
    await outcome(first, 'delivered', delivered);
    await outcome(first, 'delayed', time(7));
    const corrected = await inspect(first.id);
    assert.equal(corrected.provider_outcome, 'failed');
    assert.equal(corrected.deadline.valueOf(), received.deadline.valueOf());
    await age(first.id, 54);
    await prune();
    assert.equal(await withdraw(db, first.token), true);
    const consumed = await inspect(first.id);
    assert.ok(!consumed || (!consumed.usable && !consumed.provider_sent_at && !consumed.withdrawal_extended_at));
    // A day-60 delay keeps the live receipt past day 90. A report of a
    // day-100 event received on day 102 extends to day 175, never day 177.
    for (const event of ['sent', 'delivered']) {
      const link = await issue();
      await age(link.id, 60);
      await outcome(link, 'delayed', time(0));
      await age(link.id, 42);
      await prune();
      const afterDelay = await inspect(link.id);
      assert.ok(afterDelay.usable);
      const occurred = time(2);
      await outcome({ ...link, provider: randomUUID() }, event, occurred);
      assert.deepEqual(await inspect(link.id), afterDelay, 'a mismatched event cannot extend the deadline');
      await outcome(link, event, occurred);
      const afterEvent = await inspect(link.id);
      assert.equal(afterEvent.deadline.valueOf(), occurred.valueOf() + 75 * 86400_000);
      await age(link.id, 58);
      await prune();
      assert.equal(await withdraw(db, link.token), true);
      await outcome(link, event, time(0));
      assert.equal(await withdraw(db, link.token), false, 'feedback never revives a used link');
    }
    const next = await issue();
    await age(next.id, 46);
    await prune();
    const complaint = target => worker(db, () => db.query(`select public.record_tagged_notification_email_feedback(
      $1, 'owner@example.test','complaint',$2)`, [target.provider, target.tag]));
    await complaint({ ...next, tag: digest() });
    assert.deepEqual(await rows(db, 'select reason from public.notification_email_suppressions'), []);
    await complaint(next);
    await complaint(next);
    assert.deepEqual(await rows(db, 'select reason from public.notification_email_suppressions'), [{ reason: 'complaint' }]);
    assert.equal(await withdraw(db, first.token), false);
    assert.equal((await choices(db)).find(row => row.topic === 'family-membership').enabled, true);
    assert.equal(await withdraw(db, next.token), true);
  }));

test('an expired but unpruned link cannot gain time from later send or delivery reports', () =>
  scenario(async db => {
    await signedIn(db);
    await db.exec(notificationMailCapacitySql + notificationMailReviewSql());
    await consent(db);
    const id = await queue(db);
    const token = digest();
    const provider = randomUUID();
    assert.equal(await admit(db, id, token), 'ready');
    const [{ tag }] = await rows(db, `update mintea_mail.handoffs set first_at=now()-interval '76 days',
      last_at=now()-interval '76 days', provider_id=$2 where delivery_id=$1 returning feedback_reference as tag`, [id, provider]);
    for (const event of ['sent','delivered','delayed']) {
      await worker(db, () => db.query(`select public.record_notification_email_outcome(
        $1,'owner@example.test',$2,now(),$3)`, [provider,event,tag]));
      assert.equal(await withdraw(db, token), false);
    }
    assert.equal((await choices(db))[0].enabled, true);
    await worker(db, () => db.query('select public.prune_notification_email_history()'));
    assert.deepEqual(await rows(db, `select token_digest,provider_sent_at,withdrawal_extended_at
      from mintea_mail.handoffs where delivery_id=$1`, [id]),
    [{ token_digest: null, provider_sent_at: null, withdrawal_extended_at: null }]);
  }));
