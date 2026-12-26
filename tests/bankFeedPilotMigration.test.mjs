import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { scenario, asUser, rows, owner, member, outsider, home, otherHome, cash } from './support/household.mjs';
import { refreshBankFeedFixture } from './fixtures/bank-feed/runner.ts';

const uuid = (id) => `0117feed-0000-4000-8000-${String(id).padStart(12, '0')}`;
const destination = uuid(1);
const connection = uuid(2);
const session = uuid(3);
const outsiderSession = uuid(4);
const memberSession = uuid(5);
const amount = -1650;
const posted = (id, extra = {}) => ({ id, date: '2024-02-29', amountCents: amount, currency: 'CAD',
  description: 'Fixture purchase', posted: true, ...extra });

test('the private fixture feed fences access and atomically commits replayable posted activity and checkpoints', () => scenario(async (db) => {
  const release = () => rows(db, 'select public.mintea_release_version() as version');
  const beforeRelease = await release();
  assert.deepEqual(await rows(db, "select to_regnamespace('mintea_bank_pilot') as pilot"), [{ pilot: null }]);
  await db.exec(await readFile(new URL('./fixtures/bank-feed/pilot.sql', import.meta.url), 'utf8'));
  assert.deepEqual(await release(), beforeRelease);
  await db.query("update households set plaid_environment = 'sandbox' where id = $1", [home]);
  await db.query("insert into auth.sessions (id, user_id, aal) values ($1,$4,'aal1'),($2,$5,'aal1'),($3,$6,'aal1')",
    [session, outsiderSession, memberSession, owner, outsider, member]);
  const addAccount = (id) => db.query(`insert into accounts (id, household_id, owner_user_id, name, visibility, type, is_manual, is_asset,
    current_balance_cents, currency) values ($1,$2,$3,'Fictional deposit account','private','depository',true,true,9900,'CAD')`, [id, home, owner]);
  await addAccount(destination);
  const bind = (id, account, externalId, provider = 'fixture') => db.query(`insert into mintea_bank_pilot.connections
    (id, provider, environment, owner_id, household_id, membership_token, account_id, external_account_id, currency, consent_expires_at)
    select $1,$6,'sandbox',$2,$3,membership_token,$4,$5,'CAD', clock_timestamp() + interval '1 day'
    from household_members where user_id = $2 and household_id = $3`, [id, owner, home, account, externalId, provider]);
  await assert.rejects(bind(connection, destination, 'fictional-account', 'real-provider'), { code: '23514' });
  await bind(connection, destination, 'fictional-account');

  const scope = [owner, home, session, 'aal1', connection];
  const readSql = 'select public.read_bank_feed_pilot($1,$2,$3,$4,$5) as value';
  const commitSql = 'select public.commit_bank_feed_pilot($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) as value';
  const revokeSql = 'select public.revoke_bank_feed_pilot($1,$2,$3,$4,$5) as value';
  async function service(sql, parameters) {
    await db.exec('set role service_role');
    try { return (await rows(db, sql, parameters))[0].value; } finally { await db.exec('reset role'); }
  }
  const commit = (id, expected, next, postings, complete = true, current = scope, external = 'fictional-account', throughDate = '2024-02-29') =>
    service(commitSql, [...current, uuid(id), external, expected, next, complete, throughDate, JSON.stringify(postings)]);
  const saved = () => rows(db, 'select id, date::text, description, currency, amount_cents::integer from transactions where account_id = $1 order by id', [destination]);
  const checkpoint = () => service(readSql, scope);

  await asUser(db, owner, async () => {
    await assert.rejects(db.query(readSql, scope), { code: '42501' });
    await assert.rejects(db.query(revokeSql, scope), { code: '42501' });
    await assert.rejects(db.query(commitSql, [...scope, uuid(10), 'fictional-account', null, 'first', true, '2024-02-29', '[]']), { code: '42501' });
    await assert.rejects(db.query('select * from mintea_bank_pilot.connections'), { code: '42501' });
  });
  await assert.rejects(service('select * from mintea_bank_pilot.postings', []), { code: '42501' });
  await assert.rejects(service(readSql, [member, home, memberSession, 'aal1', connection]), { code: '42501' });
  await assert.rejects(service(readSql, [outsider, otherHome, outsiderSession, 'aal1', connection]), { code: '42501' });
  await assert.rejects(service(readSql, [owner, home, memberSession, 'aal1', connection]), { code: '42501' });
  await db.query("insert into auth.mfa_factors (user_id, status) values ($1,'verified')", [owner]);
  await assert.rejects(checkpoint(), { code: '42501' });
  await db.query('delete from auth.mfa_factors where user_id = $1', [owner]);

  const { reportingDay, ...initialSource } = await checkpoint();
  assert.match(reportingDay, /^\d{4}-\d{2}-\d{2}$/);
  assert.deepEqual(initialSource, { externalAccountId: 'fictional-account', currency: 'CAD', checkpoint: null });
  await assert.rejects(commit(10, null, 'future', [], true, scope, 'fictional-account', '2099-01-02'), /after the reporting day/);
  await assert.rejects(commit(10, null, 'early', [posted('one')], true, scope, 'fictional-account', '2024-02-28'),
    /posting date, currency or amount/);
  await assert.rejects(commit(10, null, 'first', [posted('one')], false), { code: '22023' });
  await assert.rejects(commit(10, null, 'first', [posted('one', { posted: false })]), { code: '22023' });
  await assert.rejects(commit(10, null, 'first', [posted('one'), posted('two', { currency: 'USD' })]), { code: '22023' });
  await assert.rejects(commit(10, null, 'first', [posted('one')], true, scope, 'other-account'), { code: '40001' });
  assert.deepEqual(await saved(), []);
  assert.equal((await checkpoint()).checkpoint, null);

  await db.query(`insert into transactions (household_id, account_id, date, currency, amount_cents, description)
    values ($1,$2,'2024-02-29','CAD',-345,'Previously imported purchase')`, [home, cash]);
  await assert.rejects(commit(10, null, 'first', [posted('one'), posted('overlap', { amountCents: -345 })]), /may already be in the ledger/);
  await db.query(`insert into transactions (household_id, account_id, date, currency, amount_cents, description, original_description)
    values ($1,$2,'2024-02-28','CAD',-4317,'Owner display edit','Fictional withdrawal 876543210987')`, [home, cash]);
  await assert.rejects(commit(10, null, 'first', [posted('one'), posted('nearby', {
    amountCents: -4317, description: 'Fictional withdrawal 123456789012',
  })]), /may already be in the ledger/);
  const [{ id: pending }] = await rows(db, `insert into transactions
    (household_id, account_id, date, currency, amount_cents, description, original_description, is_pending)
    values ($1,$2,'2024-02-28','CAD',-6211,'Edited authorization','Fictional café',true) returning id`, [home, cash]);
  const postedHold = posted('posted-hold', { amountCents: -6211, description: 'FICTIONAL café' });
  await assert.rejects(commit(10, null, 'first', [posted('one'), postedHold]), /may already be in the ledger/);
  await db.query('update transactions set is_pending = false where id = $1', [pending]);
  await assert.rejects(commit(10, null, 'first', [posted('one'), postedHold]), /may already be in the ledger/);
  assert.deepEqual(await saved(), []);
  assert.equal((await checkpoint()).checkpoint, null);

  const initial = [posted('one'), posted('two')];
  let commits = 0;
  const feed = {
    open: checkpoint,
    page: async ({ checkpoint, pageCursor }) => ({ externalAccountId: 'fictional-account', currency: 'CAD', pageCursor,
      checkpoint: 'first', throughDate: '2024-02-29', complete: true, postings: checkpoint === null ? initial : [] }),
    async commit(batch) {
      commits++;
      const receipt = await service(commitSql, [...scope, batch.id, batch.externalAccountId, batch.expectedCheckpoint,
        batch.nextCheckpoint, batch.complete, batch.throughDate, JSON.stringify(batch.postings)]);
      assert.deepEqual(receipt, { inserted: 2, replayed: false });
      throw new Error('Fixture acknowledgement lost after commit');
    },
  };
  await assert.rejects(refreshBankFeedFixture(feed, uuid(10)), /acknowledgement lost/);
  assert.equal((await checkpoint()).checkpoint, 'first');
  assert.deepEqual(await refreshBankFeedFixture(feed, uuid(10)), { kind: 'unchanged', checkpoint: 'first' });
  assert.equal(commits, 1);
  assert.deepEqual(await commit(10, null, 'first', initial.toReversed()), { inserted: 2, replayed: true });
  await assert.rejects(commit(10, null, 'first', [posted('one')]), /batch changed/);
  await assert.rejects(commit(11, null, 'second', [posted('one')]), /checkpoint changed/);
  await assert.rejects(commit(11, 'first', 'second', [posted('new'), posted('one', { amountCents: -1700 })]), /needs correction review/);
  assert.equal((await checkpoint()).checkpoint, 'first');
  assert.deepEqual((await saved()).map(({ amount_cents }) => amount_cents), [amount, amount]);
  assert.equal((await rows(db, 'select current_balance_cents::integer as cents from accounts where id = $1', [destination]))[0].cents, 9900);

  const imported = await rows(db, 'select external_id, transaction_id from mintea_bank_pilot.postings order by external_id');
  await db.query("update transactions set description = 'Local edit' where id = $1", [imported[0].transaction_id]);
  await db.query('delete from transactions where id = $1', [imported[1].transaction_id]);
  assert.deepEqual(await commit(11, 'first', 'second', [...initial, posted('new', { date: '2024-02-28' })]), { inserted: 1, replayed: false });
  assert.deepEqual((await saved()).map(({ description }) => description).sort(), ['Fixture purchase', 'Local edit']);
  assert.equal((await checkpoint()).checkpoint, 'second');
  await assert.rejects(commit(12, 'second', 'first', []), /checkpoint changed/);

  // A previously leased read cannot finish after the owner revokes the feed.
  assert.equal(await service(revokeSql, scope), true);
  assert.equal(await service(revokeSql, scope), true);
  await assert.rejects(checkpoint(), /consent is unavailable/);
  await assert.rejects(commit(12, 'second', 'third', [posted('late')]), /consent is unavailable/);
  assert.equal((await saved()).length, 2);

  const otherAccount = uuid(6);
  const otherConnection = uuid(7);
  await addAccount(otherAccount);
  await bind(otherConnection, otherAccount, 'second-account');
  const otherScope = [owner, home, session, 'aal1', otherConnection];
  await service(readSql, otherScope);
  await assert.rejects(commit(13, null, 'first', [posted('one', { description: '\u200b\u00a0\u202f' })],
    true, otherScope, 'second-account'), { code: '22023' });
  assert.deepEqual(await commit(13, null, 'first', [posted('one', {
    amountCents: -420, description: 'Transfer from １２３４\u200b\u00a0٥٦٧٨\u202f९०१२',
  })],
    true, otherScope, 'second-account'),
    { inserted: 1, replayed: false });
  assert.deepEqual(await rows(db, 'select description, original_description from transactions where account_id = $1', [otherAccount]),
    [{ description: 'Transfer from ••••', original_description: 'Transfer from ••••' }]);
  assert.deepEqual(await commit(13, null, 'first', [posted('one', { amountCents: -420, description: 'Transfer from ••••' })],
    true, otherScope, 'second-account'), { inserted: 1, replayed: true });
  await asUser(db, owner, async () => {
    await db.query("update accounts set visibility = 'family' where id = $1", [otherAccount]);
    await db.query("update accounts set visibility = 'private' where id = $1", [otherAccount]);
  });
  await assert.rejects(commit(14, 'first', 'second', [posted('late')], true, otherScope, 'second-account'), /consent is unavailable/);
  assert.equal((await rows(db, 'select count(*)::integer from transactions where account_id = $1', [otherAccount]))[0].count, 1);

  const replaceAccount = uuid(8);
  const replaceConnection = uuid(9);
  await addAccount(replaceAccount);
  await bind(replaceConnection, replaceAccount, 'environment-account');
  const replaceScope = [owner, home, session, 'aal1', replaceConnection];
  await service(readSql, replaceScope);
  await db.query("update households set plaid_environment = 'production' where id = $1", [home]);
  await assert.rejects(service(readSql, replaceScope), { code: '42501' });
  assert.ok((await rows(db, 'select revoked_at from mintea_bank_pilot.connections where id = $1', [replaceConnection]))[0].revoked_at);
  assert.equal(await service(revokeSql, replaceScope), true);
  await db.query("update households set plaid_environment = 'sandbox' where id = $1", [home]);
  await assert.rejects(commit(15, null, 'first', [posted('late')], true, replaceScope, 'environment-account'), /consent is unavailable/);
}));
