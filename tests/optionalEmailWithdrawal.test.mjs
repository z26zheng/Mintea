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

async function consent(db, { topic = 'family-membership', expected = null, review = mailReviewId, disclosure = 'optional-alerts-v1' } = {}) {
  await asUser(db, owner, () => db.query('select public.consent_optional_notification_email($1,$2,$3,$4,$5,$6)',
    [owner, home, topic, expected, disclosure, review]));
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

    await db.query("update auth.users set email='new@example.test' where id=$1", [owner]);
    const changed = await queue(db);
    assert.equal(await admit(db, changed, digest(), { email: 'new@example.test' }), 'suppressed');
    await db.query("update auth.users set email='owner@example.test' where id=$1", [owner]);
    const restored = await queue(db);
    assert.equal(await admit(db, restored, digest()), 'suppressed');
    assert.ok((await rows(db, 'select ended_at from mintea_mail.optional_consent'))[0].ended_at);

    await asUser(db, owner, () => db.query("select public.set_alert_email_preference($1,$2,'family-membership',false,null)", [owner, home]));
    await consent(db, { expected: (await choices(db))[0].revision });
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
          provider_outcome_at=case when $4 then now()-interval '72 days' end where delivery_id=$1`,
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
