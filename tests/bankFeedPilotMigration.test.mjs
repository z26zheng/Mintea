import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { asFixtureService, fixtureFeedSql, fixtureFeedStore, fixtureFeedValue } from './fixtures/bank-feed/database.mjs';
import { asUser, cash, home, member, otherHome, outsider, owner, rows, scenario } from './support/household.mjs';

const uuid = (value) => `0117feed-0000-4000-8000-${String(value).padStart(12, '0')}`;
const destination = uuid(1);
const connection = uuid(2);
const session = uuid(3);
const outsiderSession = uuid(4);
const memberSession = uuid(5);
const anotherSession = uuid(6);
const scope = [owner, home, session, 'aal1', connection];
const sameOwner = [owner, home, anotherSession, 'aal1', connection];
const amount = -1650;
const posted = (id, extra = {}) => ({
  id, date: '2024-02-29', amountCents: amount, currency: 'CAD', description: 'Fixture purchase', posted: true, ...extra,
});

async function provision(db, provider = 'fixture') {
  await db.query(`insert into mintea_bank_pilot.connections
    (id, provider, environment, owner_id, household_id, membership_token, account_id, external_account_id, currency, consent_expires_at)
    select $1,$5,'sandbox',$2,$3,membership_token,$4,'fictional-account','CAD',clock_timestamp() + interval '1 day'
    from household_members where user_id = $2 and household_id = $3`, [connection, owner, home, destination, provider]);
}

async function install(db) {
  const release = () => rows(db, 'select public.mintea_release_version() as version');
  const beforeRelease = await release();
  assert.deepEqual(await rows(db, "select to_regnamespace('mintea_bank_pilot') as pilot"), [{ pilot: null }]);
  await db.exec(await readFile(new URL('./fixtures/bank-feed/pilot.sql', import.meta.url), 'utf8'));
  assert.deepEqual(await release(), beforeRelease);
  await db.query("update households set plaid_environment = 'sandbox' where id = $1", [home]);
  await db.query("insert into auth.sessions (id, user_id, aal) values ($1,$5,'aal1'),($2,$6,'aal1'),($3,$7,'aal1'),($4,$5,'aal1')",
    [session, outsiderSession, memberSession, anotherSession, owner, outsider, member]);
  await db.query(`insert into accounts (id, household_id, owner_user_id, name, visibility, type, is_manual, is_asset,
    current_balance_cents, currency) values ($1,$2,$3,'Fictional deposit account','private','depository',true,true,9900,'CAD')`,
  [destination, home, owner]);
  await assert.rejects(provision(db, 'real-provider'), { code: '23514' });
  await provision(db);
}

const batch = (source, nextCheckpoint, postings, extra = {}) => ({
  source, nextCheckpoint, complete: true, startDate: '2024-02-01', throughDate: '2024-02-29', postings, ...extra,
});

const saved = (db) => rows(db, 'select description, amount_cents::integer from transactions where account_id = $1 order by description', [destination]);

test('only the fixture service can stage previews, and an exact current review is required to confirm', () => scenario(async (db) => {
  await install(db);
  const store = fixtureFeedStore(db, scope);
  const initialSource = await store.open();
  assert.match(initialSource.reportingDay, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(initialSource.externalAccountId, 'fictional-account');
  assert.equal(initialSource.currency, 'CAD');
  assert.equal(initialSource.checkpoint, null);

  await asUser(db, owner, async () => {
    const token = uuid(10);
    await assert.rejects(db.query(fixtureFeedSql.open, scope), { code: '42501' });
    await assert.rejects(db.query(fixtureFeedSql.revoke, scope), { code: '42501' });
    await assert.rejects(db.query(fixtureFeedSql.stage, [...scope, JSON.stringify(initialSource), 'first', true,
      '2024-02-01', '2024-02-29', '[]']), { code: '42501' });
    await assert.rejects(db.query(fixtureFeedSql.confirm, [...scope, token]), { code: '42501' });
    await assert.rejects(db.query(fixtureFeedSql.check, [...scope, token]), { code: '42501' });
    await assert.rejects(db.query('select * from mintea_bank_pilot.reviews'), { code: '42501' });
  });
  await assert.rejects(asFixtureService(db, () => db.query('select * from mintea_bank_pilot.postings')), { code: '42501' });
  await assert.rejects(asFixtureService(db, () => db.query('update mintea_bank_pilot.reviews set postings = null')), { code: '42501' });
  assert.deepEqual(await rows(db, "select to_regproc('public.commit_bank_feed_pilot') as legacy"), [{ legacy: null }]);

  const family = fixtureFeedStore(db, [member, home, memberSession, 'aal1', connection]);
  const outside = fixtureFeedStore(db, [outsider, otherHome, outsiderSession, 'aal1', connection]);
  const wrongSession = fixtureFeedStore(db, [owner, home, memberSession, 'aal1', connection]);
  for (const other of [family, outside, wrongSession]) await assert.rejects(other.open(), { code: '42501' });
  await db.query("insert into auth.mfa_factors (user_id, status) values ($1,'verified')", [owner]);
  await assert.rejects(store.open(), { code: '42501' });
  await db.query('delete from auth.mfa_factors where user_id = $1', [owner]);

  const stage = (next, postings, extra) => store.stage(batch(initialSource, next, postings, extra));
  await assert.rejects(stage('future', [], { startDate: '2099-01-01', throughDate: '2099-01-02' }), /after the reporting day/);
  await assert.rejects(stage('early', [posted('one')], { throughDate: '2024-02-28' }), /posting date, currency or amount/);
  await assert.rejects(stage('first', [posted('one')], { complete: false }), { code: '22023' });
  await assert.rejects(stage('first', [posted('one', { posted: false })]), { code: '22023' });
  await assert.rejects(stage('first', [posted('one'), posted('one')]), { code: '22023' });
  await assert.rejects(stage('first', [posted('one'), posted('two', { currency: 'USD' })]), { code: '22023' });
  await assert.rejects(stage('first', [posted('one')], { source: { ...initialSource, externalAccountId: 'other-account' } }), { code: '40001' });
  await assert.rejects(stage('first', [posted('one', { description: '\u200b\u00a0\u202f' })]), { code: '22023' });

  const first = await stage('first', [posted('one')]);
  assert.equal(await store.check(first.reviewId), null);
  assert.equal((await store.open()).checkpoint, null);
  assert.deepEqual(await saved(db), []);
  const second = await stage('first', [posted('one', {
    description: 'Transfer 42 from １２３４\u200b\u00a0٥٦٧٨\u202f९०१२ ref １２３４－５６７８－９０１２',
  })]);
  assert.notEqual(second.reviewId, first.reviewId);
  assert.deepEqual(second.rows, [{
    date: '2024-02-29', amountCents: amount, currency: 'CAD', description: 'Transfer 42 from •••• ref ••••', status: 'new',
  }]);
  assert.deepEqual(second.destination, { id: destination, name: 'Fictional deposit account', currency: 'CAD' });
  await assert.rejects(store.confirm(first.reviewId), { code: '40001' });
  await assert.rejects(fixtureFeedStore(db, sameOwner).confirm(second.reviewId), { code: '40001' });
  await assert.rejects(store.confirm(uuid(99)), { code: '40001' });
  await db.query("update mintea_bank_pilot.reviews set expires_at = clock_timestamp() - interval '1 second'");
  await assert.rejects(store.confirm(second.reviewId), { code: '40001' });

  const staleName = await stage('first', [posted('one')]);
  await db.query("update accounts set name = 'Renamed deposit account' where id = $1", [destination]);
  await assert.rejects(store.confirm(staleName.reviewId), { code: '40001' });
  await assert.rejects(stage('first', [posted('one')]), /source or destination changed/);
  const staleCalendar = await store.stage(batch(await store.open(), 'first', [posted('one')]));
  await db.query("update households set timezone = 'Pacific/Honolulu' where id = $1", [home]);
  await assert.rejects(store.confirm(staleCalendar.reviewId), { code: '40001' });

  const staleConsent = await store.stage(batch(await store.open(), 'first', [posted('one')]));
  await db.query("update mintea_bank_pilot.connections set consent_expires_at = clock_timestamp() + interval '2 days'");
  await assert.rejects(store.confirm(staleConsent.reviewId), { code: '40001' });
  const staleVisibility = await store.stage(batch(await store.open(), 'first', [posted('one')]));
  await asUser(db, owner, async () => {
    await db.query("update accounts set visibility = 'family' where id = $1", [destination]);
    await db.query("update accounts set visibility = 'private' where id = $1", [destination]);
  });
  await assert.rejects(store.confirm(staleVisibility.reviewId), /consent is unavailable/);
  assert.deepEqual(await saved(db), []);
}));

test('a changed tip or a recently removed hold pauses the batch before preview and confirmation', () => scenario(async (db) => {
  await install(db);
  const store = fixtureFeedStore(db, scope);
  const initial = await store.open();
  const stage = (options = {}) => store.stage(batch(initial, 'after-settlement', [
    posted('unrelated', { amountCents: -91, description: 'Bus' }),
    posted('settled', { amountCents: -1200, description: 'FOOD cart 123456789', ...options }),
  ]));
  const before = await stage();
  const [hold] = await rows(db, `insert into transactions
    (household_id, account_id, date, authorized_date, currency, amount_cents, description,
     original_description, is_pending, plaid_transaction_id)
    values ($1,$2,'2024-02-29','2024-02-28','CAD',-1000,'User edit',
      'Food cart 987654321',true,'pending-food-cart') returning id`, [home, cash]);

  const deferred = /may already be in the ledger/;
  await assert.rejects(stage(), deferred);
  await assert.rejects(store.confirm(before.reviewId), deferred);
  await assert.rejects(stage({ date: '2024-02-28' }), deferred);
  await assert.rejects(stage({ date: '2024-02-21', amountCents: -1000 }), deferred);
  assert.equal((await store.open()).checkpoint, null);
  assert.equal(await store.check(before.reviewId), null);
  assert.deepEqual(await saved(db), []);

  // Identical merchant names alone do not tie a refund or a separate date to the hold.
  await stage({ amountCents: 1200 });
  await stage({ date: '2024-02-20', amountCents: -1000 });
  await stage({ description: 'Unrelated payee' });
  await db.query('update transactions set deleted_at = statement_timestamp() where id = $1', [hold.id]);
  const afterUserDelete = await stage();
  await db.query(`update transactions set deleted_at = statement_timestamp() - interval '167 hours',
    plaid_pending_removed_at = statement_timestamp() - interval '167 hours' where id = $1`, [hold.id]);
  await assert.rejects(stage(), deferred);
  await assert.rejects(stage({ amountCents: -1000, description: 'Changed bank label' }), deferred);
  await assert.rejects(store.confirm(afterUserDelete.reviewId), deferred);
  assert.equal((await store.open()).checkpoint, null);
  assert.equal(await store.check(afterUserDelete.reviewId), null);
  assert.deepEqual(await saved(db), []);

  await db.query('update transactions set deleted_at = statement_timestamp() where id = $1', [hold.id]);
  await stage(); // A later user deletion has a different timestamp.
  await db.query(`update transactions set deleted_at = statement_timestamp() - interval '168 hours',
    plaid_pending_removed_at = statement_timestamp() - interval '168 hours' where id = $1`, [hold.id]);
  const reviewed = await stage();
  assert.equal((await store.confirm(reviewed.reviewId)).inserted, 2);
  assert.equal((await store.open()).checkpoint, 'after-settlement');
  assert.equal((await saved(db)).length, 2);
}));

test('confirmation rechecks overlaps and confirms once, while receipt verification remains read-only', () => scenario(async (db) => {
  await install(db);
  const store = fixtureFeedStore(db, scope);
  const secondLogin = fixtureFeedStore(db, sameOwner);
  const initial = await store.open();
  const stageFirst = (postings) => store.stage(batch(initial, 'first', postings));

  const blocked = await stageFirst([posted('one'), posted('two')]);
  const [match] = await rows(db, `insert into transactions (household_id, account_id, date, currency, amount_cents, description)
    values ($1,$2,'2024-02-29','CAD',$3,'Previously imported purchase') returning id`, [home, cash, amount]);
  await assert.rejects(store.confirm(blocked.reviewId), /may already be in the ledger/);
  await assert.rejects(stageFirst([posted('one')]), /may already be in the ledger/);
  await db.query('delete from transactions where id = $1', [match.id]);

  const [pending] = await rows(db, `insert into transactions
    (household_id, account_id, date, currency, amount_cents, description, original_description, is_pending)
    values ($1,$2,'2024-02-28','CAD',-6211,'Edited authorization','Fictional café 876543210987',true) returning id`, [home, cash]);
  const postedHold = posted('posted-hold', { amountCents: -6211, description: 'FICTIONAL café 123456789012' });
  await assert.rejects(stageFirst([posted('one'), postedHold]), /may already be in the ledger/);
  await db.query('update transactions set is_pending = false where id = $1', [pending.id]);
  await assert.rejects(stageFirst([postedHold]), /may already be in the ledger/);
  assert.deepEqual(await saved(db), []);
  assert.equal(await store.check(blocked.reviewId), null);

  const original = [posted('one'), posted('two')];
  const { reviewId } = await stageFirst(original);
  assert.equal(await store.check(reviewId), null);
  const results = await asFixtureService(db, () => Promise.all([
    fixtureFeedValue(db, fixtureFeedSql.confirm, [...scope, reviewId]),
    fixtureFeedValue(db, fixtureFeedSql.confirm, [...scope, reviewId]),
  ]));
  assert.deepEqual(results.map(({ replayed }) => replayed).sort(), [false, true]);
  assert.ok(results.every(({ inserted }) => inserted === 2));
  assert.equal((await store.open()).checkpoint, 'first');
  assert.equal((await saved(db)).length, 2);
  await assert.rejects(secondLogin.confirm(reviewId), { code: '40001' });

  const next = await store.open();
  await assert.rejects(store.stage(batch(initial, 'second', [posted('latest')])), /source or destination changed/);
  await assert.rejects(store.stage(batch(next, 'second', [posted('latest'), posted('one', { amountCents: -1700 })])),
    /needs correction review/);
  assert.equal((await saved(db)).length, 2);
  assert.equal((await store.open()).checkpoint, 'first');

  const imported = await rows(db, 'select external_id, transaction_id from mintea_bank_pilot.postings order by external_id');
  await db.query("update transactions set description = 'Local edit' where id = $1", [imported[0].transaction_id]);
  await db.query('delete from transactions where id = $1', [imported[1].transaction_id]);
  const approval = await store.stage(batch(next, 'second', [...original, posted('late', { date: '2024-02-28' })]));
  assert.deepEqual(approval.rows.map(({ status }) => status), ['already-recorded', 'already-recorded', 'new']);
  await assert.rejects(async () => {
    assert.deepEqual(await store.confirm(approval.reviewId), { inserted: 1, replayed: false });
    throw new Error('Fixture acknowledgement lost after confirmation');
  }, /acknowledgement lost/);
  assert.deepEqual(await saved(db), [
    { description: 'Fixture purchase', amount_cents: amount }, { description: 'Local edit', amount_cents: amount },
  ]);
  assert.equal((await store.open()).checkpoint, 'second');
  assert.equal((await rows(db, 'select current_balance_cents::integer as cents from accounts where id = $1', [destination]))[0].cents, 9900);

  const abandoned = await store.stage(batch(await store.open(), 'third', []));
  await db.query("update mintea_bank_pilot.connections set consent_expires_at = clock_timestamp() - interval '1 second'");
  await assert.rejects(store.confirm(abandoned.reviewId), /consent is unavailable/);
  assert.deepEqual(await secondLogin.check(approval.reviewId), { inserted: 1 });
  assert.equal(await secondLogin.check(abandoned.reviewId), null);

  assert.equal(await store.revoke(), true);
  assert.equal(await store.revoke(), true);
  await assert.rejects(store.open(), /consent is unavailable/);
  await assert.rejects(store.confirm(reviewId), /consent is unavailable/);
  await db.transaction(async (transaction) => {
    await transaction.exec('set transaction read only');
    await transaction.exec('set local role service_role');
    assert.deepEqual(await fixtureFeedValue(transaction, fixtureFeedSql.check, [...sameOwner, reviewId]), { inserted: 2 });
  });
  assert.equal(await fixtureFeedStore(db, [member, home, memberSession, 'aal1', connection]).check(reviewId), null);
  assert.equal(await fixtureFeedStore(db, [outsider, otherHome, outsiderSession, 'aal1', connection]).check(reviewId), null);
  assert.equal(await fixtureFeedStore(db, [...scope.slice(0, 4), uuid(99)]).check(reviewId), null);
  await db.query('delete from auth.sessions where id = $1', [anotherSession]);
  await assert.rejects(secondLogin.check(reviewId), { code: '42501' });
  await db.query('update household_members set membership_token = gen_random_uuid() where household_id = $1 and user_id = $2', [home, owner]);
  assert.equal(await store.check(reviewId), null);
  assert.equal((await rows(db, 'select checkpoint from mintea_bank_pilot.connections'))[0].checkpoint, 'second');
  assert.equal((await saved(db)).length, 2);
}));

test('Friday holds defer a matching Monday settlement while posted entries keep their shorter window', () => scenario(async (db) => {
  await install(db);
  const store = fixtureFeedStore(db, scope);
  const source = await store.open();
  const stage = () => store.stage(batch(source, 'after-weekend', [
    posted('monday-settlement', { date: '2024-02-26', description: 'Fixture cafe' }),
  ]));
  const deferred = /may already be in the ledger/;
  const before = await stage();
  const [hold] = await rows(db, `insert into transactions
    (household_id, account_id, date, currency, amount_cents, description, is_pending, plaid_transaction_id)
    values ($1,$2,'2024-02-23','CAD',$3,'Fixture cafe',true,'pending-weekend-cafe') returning id`, [home, cash, amount]);

  await assert.rejects(stage(), deferred);
  await assert.rejects(store.confirm(before.reviewId), deferred);

  // Either bank date is sufficient, including the seven-day boundary.
  await db.query("update transactions set date = '2024-02-16', authorized_date = '2024-02-23' where id = $1", [hold.id]);
  await assert.rejects(stage(), deferred);
  await db.query("update transactions set authorized_date = '2024-02-19' where id = $1", [hold.id]);
  await assert.rejects(stage(), deferred);
  await db.query("update transactions set authorized_date = '2024-02-18' where id = $1", [hold.id]);
  const outsidePendingWindow = await stage();
  assert.equal(outsidePendingWindow.rows[0].status, 'new');

  await db.query(`update transactions set authorized_date = '2024-02-23', deleted_at = statement_timestamp() - interval '167 hours',
    plaid_pending_removed_at = statement_timestamp() - interval '167 hours' where id = $1`, [hold.id]);
  await assert.rejects(stage(), deferred);
  await assert.rejects(store.confirm(outsidePendingWindow.reviewId), deferred);
  await db.query("update transactions set date = '2024-02-23', authorized_date = null where id = $1", [hold.id]);
  await assert.rejects(stage(), deferred);

  await db.query('update transactions set deleted_at = null, plaid_pending_removed_at = null, is_pending = false where id = $1', [hold.id]);
  const outsidePostedWindow = await stage();
  assert.equal(outsidePostedWindow.rows[0].status, 'new');
  await db.query("update transactions set date = '2024-02-25' where id = $1", [hold.id]);
  await assert.rejects(stage(), deferred);
  await assert.rejects(store.confirm(outsidePostedWindow.reviewId), deferred);
  assert.equal((await store.open()).checkpoint, null);
  assert.deepEqual(await saved(db), []);
}));
