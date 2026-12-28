import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { asUser, home, member, owner, rows, scenario } from './support/household.mjs';

const migration = '20261228078000_hold_legacy_plaid_permissions.sql';
const expiry = '2099-04-23T00:00:00Z';

test('the populated cutover holds only unscoped Production Items and an owner can verify one again', () =>
  scenario(async (db, upgrade) => {
    const query = (sql, args) => rows(db, sql, args);
    const one = async (sql, args) => (await query(sql, args))[0];
    const scope = item => one('select * from mintea_plaid_permissions.scopes where item_id=$1', [item]);
    const itemState = item => one('select * from public.plaid_items where id=$1', [item]);
    const repairLease = item => one('select * from mintea_plaid_refresh.requests where item_id=$1', [item]);
    await query("update public.households set plaid_environment='production' where id=$1", [home]);

    async function bank({ environment = 'production', status = 'good', error = null, pending = false } = {}) {
      const item = randomUUID(), provider = 'fixture-bank-' + item;
      await query(`
        insert into public.plaid_items(id,household_id,owner_user_id,plaid_item_id,plaid_environment,
          status,error_code,setup_pending,consent_expires_at,transactions_cursor,last_synced_at,last_balance_refreshed_at)
        values ($1,$2,$3,$4,$5,$6,$7,$8,$9,'saved-cursor',now(),now())
      `, [item, home, owner, provider, environment, status, error, pending, expiry]);
      await query("insert into public.plaid_item_secrets(item_id,access_token) values ($1,'synthetic-cutover-token')", [item]);
      return { item, provider };
    }

    async function correction(item, applied) {
      const account = randomUUID(), source = randomUUID(), review = randomUUID();
      await query(`
        insert into public.accounts(id,household_id,owner_user_id,plaid_item_id,plaid_account_id,name,currency,current_balance_cents)
        values ($1,$2,$3,$4,$5,'Fictional checking','USD',700)
      `, [account, home, owner, item, 'checking-' + source]);
      await query(`
        insert into public.transactions(id,household_id,account_id,plaid_transaction_id,date,description,amount_cents)
        values ($1,$2,$3,$4,'2026-12-01','Saved transaction',-25)
      `, [source, home, account, 'transaction-' + source]);
      await query(`
        insert into public.plaid_activity_reviews(id,item_id,household_id,account_id,source_id,owner_user_id,kind,provider_id,
          old_amount,old_currency,old_date,bank_amount,bank_currency,bank_date,source_revision,allocation_snapshot,approved_at,applied_at)
        select $1,$2,$3,$4,id,$5,'split_currency',plaid_transaction_id,-25,'USD',date,-40,'CAD',date,updated_at,'[]',
          now(),case when $7 then now() end from public.transactions where id=$6
      `, [review, item, home, account, owner, source, applied]);
      return { account, source, review, plaidAccount: 'checking-' + source };
    }

    const begin = (bank, { reason = 'CONSENT_UPDATED', actor = null, revision = null, lease = null } = {}) =>
      one('select public.begin_plaid_permission_review($1,$2,$3,$4,$5,null,$6,$7,$8) as claim',
        [bank.item, home, bank.provider, 'production', reason, actor, revision, lease]).then(result => result.claim);
    const finish = (bank, claim, accountIds) =>
      one("select public.finish_plaid_permission_review($1,$2,$3,'verified',$4,$5,true,true) as decision",
        [bank.item, home, claim.review_id, expiry, accountIds]).then(result => result.decision);
    const dispatch = (item, kind = 'transactions', claim = null) =>
      one('select public.read_plaid_permission_dispatch($1,$2,$3,$4,null,$5) as decision',
        [item, home, kind, claim, expiry]).then(result => result.decision);
    const visible = item => asUser(db, owner, () => one(
      'select status,error_code from public.get_visible_bank_connections_with_history() where id=$1', [item]));

    const legacy = await bank();
    const setup = await bank({ status: 'error', error: 'INITIAL_SETUP_PENDING', pending: true });
    const login = await bank({ status: 'login_required', error: 'ITEM_LOGIN_REQUIRED' });
    const revoked = await bank();
    await query("update public.plaid_items set status='revoked' where id=$1", [revoked.item]);
    const preScoped = await bank();
    const sandbox = await bank({ environment: 'sandbox' });
    const open = await correction(legacy.item, false);
    const applied = await correction(legacy.item, true);
    const scopedReview = await correction(preScoped.item, false);

    const verified = await begin(preScoped);
    assert.equal(await finish(preScoped, verified, [scopedReview.plaidAccount]), 'active');
    const scopedBefore = await scope(preScoped.item);
    const revokedBefore = await scope(revoked.item);
    const rawBefore = await itemState(legacy.item);
    assert.equal((await dispatch(legacy.item)).account_ids, null);
    assert.ok((await dispatch(legacy.item)).budget_ms > 0);
    const oldLease = randomUUID();
    assert.equal((await one('select * from public.claim_manual_plaid_refresh($1,$2,$3,$4,false)',
      [legacy.item, home, owner, oldLease])).outcome, 'granted');
    const leaseBefore = await repairLease(legacy.item);
    await query("update mintea_deploy.backend set revision=repeat('a',40) where singleton");

    await upgrade(async file => {
      if (file !== migration) return;
      assert.deepEqual(await one('select contract,revision from mintea_deploy.backend where singleton'),
        { contract: '20261228078000', revision: null });
    });
    assert.deepEqual(await itemState(legacy.item), rawBefore, 'stored health and cursor are unchanged');
    assert.deepEqual(await repairLease(legacy.item), leaseBefore, 'preserve the active refresh lease');
    assert.deepEqual(await scope(preScoped.item), scopedBefore);
    assert.deepEqual(await scope(revoked.item), revokedBefore);
    assert.equal(await scope(sandbox.item), undefined);
    assert.ok((await dispatch(sandbox.item)).budget_ms > 0);
    for (const bank of [legacy, setup, login]) {
      const held = await scope(bank.item);
      assert.deepEqual(held.account_ids, []);
      assert.equal(held.transactions_allowed, false);
      assert.equal(held.balances_allowed, false);
      for (const kind of ['transactions', 'balance', 'setup', 'current']) {
        assert.deepEqual(await dispatch(bank.item, kind), { budget_ms: 0 });
      }
    }
    assert.deepEqual(await visible(setup.item), { status: 'error', error_code: 'BANK_PERMISSION_REVIEW' });
    assert.equal((await itemState(setup.item)).error_code, 'INITIAL_SETUP_PENDING');
    assert.deepEqual(await visible(login.item), { status: 'login_required', error_code: 'ITEM_LOGIN_REQUIRED' });
    assert.deepEqual(await one('select * from public.notification_connection_conditions($1,$2,now())', [home, owner]),
      { reconnect: true, critical: true, stale: false });
    assert.ok((await one('select obsolete_at from public.plaid_activity_reviews where id=$1', [open.review])).obsolete_at);
    assert.deepEqual(await one('select obsolete_at,applied_at is not null as applied from public.plaid_activity_reviews where id=$1',
      [applied.review]), { obsolete_at: null, applied: true });
    assert.equal((await one('select obsolete_at from public.plaid_activity_reviews where id=$1', [scopedReview.review])).obsolete_at, null);
    assert.equal((await one('select amount_cents::integer as amount from public.transactions where id=$1', [open.source])).amount, -25);
    assert.equal((await one('select current_balance_cents::integer as balance from public.accounts where id=$1', [open.account])).balance, 700);
    assert.deepEqual(await begin(legacy), { held: true }, 'a signed change cannot read a held account snapshot');
    assert.deepEqual(await dispatch(legacy.item), { budget_ms: 0 });

    assert.equal((await one('select public.finish_manual_plaid_refresh($1,$2,false) as done', [legacy.item, oldLease])).done, true);
    const lease = randomUUID();
    assert.equal((await one('select * from public.claim_manual_plaid_refresh($1,$2,$3,$4,true)',
      [legacy.item, home, owner, lease])).outcome, 'granted');
    // Preserve PostgreSQL's timestamp precision across repair authorization.
    const readRevision = async () => (await one('select updated_at::text as value from public.plaid_items where id=$1', [legacy.item])).value;
    const repair = { reason: 'RECONNECT', actor: owner, revision: await readRevision(), lease };
    assert.equal(await begin(legacy, { ...repair, actor: member }), null);
    assert.equal(await begin(legacy, { ...repair, lease: randomUUID() }), null);
    assert.equal(await begin(legacy, { ...repair, revision: '2020-01-01T00:00:00Z' }), null);
    const interrupted = await begin(legacy, repair);
    assert.deepEqual(await begin(legacy, { reason: 'USER_ACCOUNT_REVOKED' }), { held: true });
    assert.equal(await finish(legacy, interrupted, [open.plaidAccount]), 'superseded');
    const claim = await begin(legacy, { ...repair, revision: await readRevision() });
    assert.equal(claim.access_token, 'synthetic-cutover-token');
    assert.deepEqual(await dispatch(legacy.item), { budget_ms: 0 });
    assert.ok((await dispatch(legacy.item, 'review', claim.review_id)).budget_ms > 0);
    await assert.rejects(finish(legacy, claim, [open.plaidAccount, open.plaidAccount]), /Invalid bank permission scope/);
    assert.equal(await finish(legacy, claim, [open.plaidAccount]), 'active');
    assert.deepEqual((await dispatch(legacy.item)).account_ids, [open.plaidAccount]);
    assert.deepEqual(await visible(legacy.item), { status: 'good', error_code: 'BANK_ACCESS_CHANGED' });
    assert.ok((await one('select obsolete_at from public.plaid_activity_reviews where id=$1', [open.review])).obsolete_at);
  }, { deferFrom: migration }));
