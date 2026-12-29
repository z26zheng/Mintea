import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { asUser, member, owner, rows, scenario } from './support/household.mjs';

const migration = '20261228085550_review_account_declaration_and_expired_records.sql';
const boundary = '2026-01-04T12:00:00Z';
const prune = (db, kind, limit = 200, review = null, cutoff = boundary) => rows(db,
  'select * from mintea_ephemeral_retention.prune($1,$2,$3,$4)', [kind, cutoff, limit, review]).then(([row]) => row);
const count = ({ eligible_count, applied_count }) => [eligible_count, applied_count];

test('a quiet installation can review and dispose of expired checks and deletion proofs without touching pending or active rows',
  () => scenario(async (db, migrate) => {
    await migrate(async name => {
      if (name === migration) assert.deepEqual(await rows(db, 'select contract, revision from mintea_deploy.backend'),
        [{ contract: '20261228085550', revision: null }]);
    });
    const setup = `
      insert into mintea_registration.pending_signup (digest, market, notice, declared_at)
        select sha256(convert_to(n::text,'UTF8')), 'US', 'fixture',
            '${boundary}'::timestamptz - interval '15 minutes' + n * interval '1 microsecond'
        from generate_series(-2, 1) n;
      insert into mintea_account_deletion.outcome_receipts(token_digest, expires_at, is_confirmed)
        select repeat((n+3)::text,64), '${boundary}'::timestamptz + n * interval '1 microsecond', n <> -1
        from generate_series(-2, 1) n;`;
    await db.query("insert into public.account_deletion_requests (user_id, outcome) values ($1,'left-household')", [member]);
    await db.query(`insert into mintea_account_deletion.outcome_receipts(token_digest, pending_user_id, is_confirmed)
      values (repeat('b',64), $1, false)`, [member]);
    await db.exec(setup);
    for (const role of ['anon', 'authenticated', 'service_role']) {
      await db.exec('set role ' + role);
      try { await assert.rejects(prune(db, 'signup'), { code: '42501' }); }
      finally { await db.exec('reset role'); }
    }
    await db.exec(`create role expiry_fixture;
      grant usage on schema mintea_ephemeral_retention to expiry_fixture;
      grant execute on function mintea_ephemeral_retention.prune(text,timestamptz,integer,text) to expiry_fixture;
      set role expiry_fixture`);
    for (const stmt of ['select * from mintea_account_deletion.outcome_receipts',
      'select * from mintea_registration.pending_signup']) await assert.rejects(db.exec(stmt), { code: '42501' });
    for (const args of [[null], ['other'], ['signup', 0], ['signup', 201], ['deletion', null], ['signup', 1, 'wrong'],
      ['signup', 1, null, 'infinity'], ['deletion', 1, null, null], ['signup', 1, null, '2100-01-01']]) {
      await assert.rejects(prune(db, ...args), { code: '22023' });
    }
    for (const kind of ['signup', 'deletion']) {
      await db.exec('begin read only');
      const first = await prune(db, kind, 2);
      await db.exec('rollback');
      assert.deepEqual(count(first), [2, 0]);
      assert.deepEqual(Object.keys(first).sort(), ['applied_count', 'eligible_count', 'review_digest']);
      assert.match(first.review_digest, /^[0-9a-f]{64}$/);
      for (const args of [[kind, 3], [kind === 'signup' ? 'deletion' : 'signup', 2]]) {
        await assert.rejects(prune(db, ...args, first.review_digest), { code: '40001' });
      }
      await assert.rejects(prune(db, kind, 2, first.review_digest, '2026-01-04T12:01:00Z'), { code: '40001' });
      assert.deepEqual(count(await prune(db, kind, 2, first.review_digest)), [2, 2]);
      await assert.rejects(prune(db, kind, 2, first.review_digest), { code: '40001' });
      const last = await prune(db, kind);
      assert.deepEqual(count(last), [1, 0]);
      assert.deepEqual(count(await prune(db, kind, 200, last.review_digest)), [1, 1]);
      assert.deepEqual(count(await prune(db, kind)), [0, 0]);
    }
    await db.exec('reset role');
    assert.deepEqual(await rows(db, `select count(*)::int as remaining from mintea_registration.pending_signup`), [{ remaining: 1 }]);
    assert.deepEqual(await rows(db, `select pending_user_id from mintea_account_deletion.outcome_receipts order by token_digest`),
      [{ pending_user_id: null }, { pending_user_id: member }]);
    // Simulate older rows reappearing after restore, without any further signup
    // or deletion traffic. Recheck both queues before allowing other work.
    await db.exec(setup.replaceAll('generate_series(-2, 1)', 'generate_series(-2, 0)'));
    for (const kind of ['signup', 'deletion']) {
      const review = await prune(db, kind);
      assert.deepEqual(count(await prune(db, kind, 200, review.review_digest)), [3, 3]);
      assert.deepEqual(count(await prune(db, kind)), [0, 0]);
    }
  }, { deferFrom: migration, launchHold: true }));

test('only the caller can review or withdraw an original signup declaration and enrolled readers must pass MFA',
  () => scenario(async db => {
    const read = async id => asUser(db, id, async () =>
      (await rows(db, 'select public.read_mintea_declaration() as state'))[0].state);
    const withdraw = id => asUser(db, id, () => db.exec('select public.withdraw_mintea_declaration()'));
    assert.equal(await read(owner), 'none');
    await withdraw(owner);
    assert.equal(await read(owner), 'none');
    await db.query(`insert into mintea_registration.declarations (user_id,market,notice,declared_at) values
      ($1,'US','fixture',now()), ($2,'CA-excluding-QC','fixture',now())`, [owner, member]);
    assert.equal(await read(owner), 'US');
    assert.equal(await read(member), 'CA-excluding-QC');
    await db.query("insert into auth.mfa_factors (user_id,status) values ($1,'verified')", [owner]);
    await assert.rejects(read(owner), { code: '42501' });
    await assert.rejects(withdraw(owner), { code: '42501' });
    const id = randomUUID();
    await db.query("insert into auth.sessions (id,user_id,aal) values ($1,$2,'aal2')", [id, owner]);
    await db.query("select set_config('request.jwt.claims', $1,false)", [JSON.stringify({ session_id: id, aal: 'aal2' })]);
    assert.equal(await read(owner), 'US');
    await withdraw(owner);
    const saved = () => rows(db, 'select withdrawn_at::text from mintea_registration.declarations where user_id=$1', [owner]);
    const stamp = await saved();
    assert.ok(stamp[0].withdrawn_at);
    await withdraw(owner);
    assert.deepEqual(await saved(), stamp);
    assert.equal(await read(owner), 'withdrawn');
    assert.equal(await read(member), 'CA-excluding-QC');
    for (const role of ['anon', 'service_role']) {
      await db.exec('set role ' + role);
      try { await assert.rejects(db.exec('select public.read_mintea_declaration()'), { code: '42501' }); }
      finally { await db.exec('reset role'); }
    }
  }, { launchHold: true }));
