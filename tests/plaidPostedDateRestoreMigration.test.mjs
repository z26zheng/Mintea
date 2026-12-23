import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { asUser, cash, home, member, outsider, owner, rows, scenario } from './support/household.mjs';

const captureMigration = '20261222147000_preserve_plaid_transaction_observations.sql';

function change(fields = {}) {
  return {
    operation: 'added', plaid_account_id: 'fixture-account', plaid_transaction_id: 'fixture-charge',
    pending_transaction_id: null, date: '2026-12-18', authorized_date: '2026-12-17', amount_cents: -1500,
    currency: 'CAD', original_description: 'Fixture purchase', merchant_name: 'Fixture merchant',
    merchant_logo: null, bank_category_id: null, is_pending: false, plaid_category: null, ...fields,
  };
}

async function asRole(db, role, run) {
  await db.exec(`set role ${role}`);
  try { return await run(); } finally { await db.exec('reset role'); }
}

async function bankSync(db, itemId, start, next, changes, removed = [], legacy = false) {
  const rpc = legacy ? 'apply_plaid_transaction_sync' : 'apply_reviewed_plaid_transaction_sync';
  const [result] = await asRole(db, 'service_role', () => rows(db,
    `select * from ${rpc}($1, $2, $3, $4, now(), '[]', $5, $6)`,
    [itemId, home, start, next, JSON.stringify(changes), removed]));
  return result;
}

async function connection(db, name) {
  const [item] = await rows(db, `insert into plaid_items
    (household_id, owner_user_id, plaid_item_id, plaid_environment, plaid_institution_id)
    values ($1, $2, $3, 'sandbox', 'fixture-institution') returning id`, [home, owner, name]);
  const [account] = await rows(db, `insert into accounts
    (household_id, owner_user_id, name, type, currency, mask, is_manual, visibility, plaid_account_id, plaid_item_id)
    values ($1, $2, $3, 'depository', 'CAD', '1234', false, 'private', 'fixture-account', $4) returning id`,
  [home, owner, name, item.id]);
  await rows(db, "insert into plaid_item_secrets (item_id, access_token) values ($1, 'fixture-only')", [item.id]);
  return { itemId: item.id, accountId: account.id };
}

const entry = async (db, providerId = 'fixture-charge') => (await rows(db, `select id, date::text, authorized_date::text,
  updated_at::text as revision, amount_cents, amount_overridden, date_overridden
  from transactions where plaid_transaction_id = $1`, [providerId]))[0];

const observation = async (db, id) => (await rows(db, `select plaid_transaction_id, amount_cents, currency,
  posted_date::text, revision from mintea_bank.transaction_observations where transaction_id = $1`, [id]))[0];

const preview = (db, tx, actor = owner) => asUser(db, actor, () => rows(db, `select transaction_id,
  transaction_revision::text, observation_revision, saved_date::text, bank_date::text, observed_at::text
  from preview_plaid_posted_date_restore($1, $2)`, [tx.id, tx.revision]));

const restore = (db, review, actor = owner) => asUser(db, actor, () => rows(db,
  'select * from restore_plaid_posted_date($1, $2, $3)',
  [review.transaction_id, review.transaction_revision, review.observation_revision]));

const previewAmount = (db, tx, actor = owner) => asUser(db, actor, () => rows(db, `select transaction_id,
  transaction_revision::text, observation_revision, saved_amount_cents, bank_amount_cents, currency
  from preview_plaid_amount_restore($1, $2)`, [tx.id, tx.revision]));

const restoreAmount = (db, review, actor = owner) => asUser(db, actor, () => rows(db,
  'select * from restore_plaid_amount($1, $2, $3)',
  [review.transaction_id, review.transaction_revision, review.observation_revision]));

const edit = (db, tx, patch, expectedTags = null) => asUser(db, owner, () => rows(db,
  'select * from save_transaction_edit($1, $2, $3::jsonb, $4)', [tx.id, tx.revision, JSON.stringify(patch), expectedTags]));

test('only committed Plaid observations can restore one verified private posted date', () => scenario(async (db, upgrade) => {
  const [item] = await rows(db, `insert into plaid_items (household_id, owner_user_id, plaid_item_id, plaid_environment)
    values ($1, $2, 'fixture-item', 'sandbox') returning id`, [home, owner]);
  const [account] = await rows(db, `insert into accounts
    (household_id, owner_user_id, name, type, currency, is_manual, visibility, plaid_account_id, plaid_item_id)
    values ($1, $2, 'Fixture account', 'depository', 'CAD', false, 'private', 'fixture-account', $3) returning id`,
  [home, owner, item.id]);

  // Use the old service RPC for the first two calls to cover its unchanged
  // wrapper as well as the current service entry point.
  const sync = (...args) => bankSync(db, item.id, ...args);

  assert.equal((await sync(null, 'legacy', [change()], [], true)).applied, true);
  await edit(db, await entry(db), { date: '2026-12-23', amount_cents: -1600, notes: 'Keep my note' });
  const legacy = await entry(db);
  await upgrade();
  assert.deepEqual(await entry(db), legacy);
  assert.equal(await observation(db, legacy.id), undefined);
  assert.deepEqual(await preview(db, legacy), []);

  const replay = await sync('legacy', 'replay', [change({ date: '2026-11-01', amount_cents: -2000 })], [], true);
  assert.equal(replay.modified, 0);
  assert.deepEqual(await entry(db), legacy);
  assert.equal(await observation(db, legacy.id), undefined);

  const bankChange = change({ operation: 'modified', date: '2026-12-20', amount_cents: -1800 });
  assert.equal((await sync('legacy', 'superseded', [bankChange])).applied, false);
  assert.equal(await observation(db, legacy.id), undefined);
  assert.equal((await sync('replay', 'observed', [bankChange])).modified, 1);
  const current = await entry(db);
  assert.equal(current.date, '2026-12-23');
  assert.equal(current.amount_cents, -1600);
  assert.equal(current.authorized_date, '2026-12-17');
  const observed = await observation(db, current.id);
  assert.deepEqual({ ...observed, revision: null }, {
    plaid_transaction_id: 'fixture-charge', amount_cents: -1800, currency: 'CAD', posted_date: '2026-12-20', revision: null,
  });

  const [firstReview] = await preview(db, current);
  assert.equal(firstReview.saved_date, current.date);
  assert.equal(firstReview.bank_date, observed.posted_date);
  assert.equal(firstReview.observation_revision, observed.revision);
  assert.equal(firstReview.transaction_revision, current.revision);
  for (const actor of [member, outsider]) {
    assert.deepEqual(await preview(db, current, actor), []);
    await assert.rejects(restore(db, firstReview, actor), { code: '40001' });
  }
  for (const role of ['anon', 'service_role']) {
    await assert.rejects(asRole(db, role, () => rows(db, 'select * from preview_plaid_posted_date_restore($1, $2)',
      [current.id, current.revision])), { code: '42501' });
  }
  await assert.rejects(asUser(db, owner, () => rows(db, 'select * from mintea_bank.transaction_observations')), { code: '42501' });

  const [plan] = await rows(db, `insert into recurring_bill_plans
    (household_id, user_id, account_id, name, amount_cents, currency, cadence, anchor_date, source_payment_id, evidence_ids)
    values ($1, $2, $3, 'Fixture bill', 1600, 'CAD', 'monthly', '2026-12-23', $4, array[$4::uuid]) returning id`,
  [home, owner, account.id, current.id]);
  assert.deepEqual(await preview(db, current), []);
  await assert.rejects(restore(db, firstReview), { code: '40001' });
  assert.deepEqual(await entry(db), current);
  await rows(db, 'delete from recurring_bill_plans where id = $1', [plan.id]);

  await sync('observed', 'updated-bank', [{ ...bankChange, date: '2026-12-21' }]);
  const latest = await entry(db);
  const [latestReview] = await preview(db, latest);
  await assert.rejects(restore(db, firstReview), { code: '40001' });
  await assert.rejects(restore(db, { ...latestReview, observation_revision: firstReview.observation_revision }), { code: '40001' });
  assert.equal(latestReview.bank_date, '2026-12-21');

  const session = randomUUID();
  await rows(db, "insert into auth.mfa_factors (user_id, status) values ($1, 'verified')", [owner]);
  await rows(db, "select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ session_id: session, aal: 'aal1' })]);
  assert.deepEqual(await preview(db, latest), []);
  await assert.rejects(restore(db, latestReview), { code: '42501' });
  await rows(db, "insert into auth.sessions (id, user_id, aal) values ($1, $2, 'aal2')", [session, owner]);
  await rows(db, "select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ session_id: session, aal: 'aal2' })]);

  await edit(db, latest, { notes: 'My newer note' });
  await assert.rejects(restore(db, latestReview), { code: '40001' });
  const ready = await entry(db);
  const [review] = await preview(db, ready);
  const [before] = await asUser(db, owner, () => rows(db, 'select * from read_transaction_edit_snapshot($1)', [ready.id]));
  const [after] = await restore(db, review);
  assert.notEqual(after.transaction.updated_at, before.transaction.updated_at);
  assert.deepEqual(after.transaction, { ...before.transaction, date: '2026-12-21', date_overridden: false,
    updated_at: after.transaction.updated_at });
  assert.deepEqual(after.context, before.context);
  assert.deepEqual(await preview(db, await entry(db)), []);
  await assert.rejects(restore(db, review), { code: '40001' });

  await sync('updated-bank', 'following-bank', [{ ...bankChange, date: '2026-12-22' }]);
  assert.equal((await entry(db)).date, '2026-12-22');
  assert.equal((await entry(db)).amount_cents, -1600);
  await sync('following-bank', 'removed', [], ['fixture-charge']);
  assert.deepEqual(await preview(db, await entry(db)), []);
  await sync('removed', 'reposted', [change({ date: '2026-12-25' })]);
  assert.equal((await entry(db)).id, ready.id);
  assert.equal((await observation(db, ready.id)).posted_date, '2026-12-25');

  await sync('reposted', 'pending', [change({ plaid_transaction_id: 'fixture-pending', is_pending: true })]);
  const pending = await entry(db, 'fixture-pending');
  assert.equal(await observation(db, pending.id), undefined);
  await edit(db, pending, { date: '2026-12-28' });
  await sync('pending', 'posted', [change({ plaid_transaction_id: 'fixture-posted', pending_transaction_id: 'fixture-pending',
    date: '2026-12-24', amount_cents: -2000 })], ['fixture-pending']);
  const posted = await entry(db, 'fixture-posted');
  assert.equal(posted.id, pending.id);
  assert.equal(posted.date, '2026-12-28');
  const postedObservation = await observation(db, posted.id);
  assert.equal(postedObservation.plaid_transaction_id, 'fixture-posted');
  assert.equal(postedObservation.posted_date, '2026-12-24');
  assert.equal(postedObservation.amount_cents, -2000);
  assert.equal((await preview(db, posted))[0].bank_date, '2026-12-24');

  // A legacy writer can retain an overridden effective date even when a
  // modification lacks a usable provider date. It must retire old evidence.
  const modifyPosted = change({ operation: 'modified', plaid_transaction_id: 'fixture-posted', amount_cents: -2000 });
  await sync('posted', 'incomplete', [{ ...modifyPosted, date: null }]);
  const incomplete = await entry(db, 'fixture-posted');
  assert.equal(incomplete.date, posted.date);
  assert.equal((await observation(db, posted.id)).posted_date, null);
  assert.deepEqual(await preview(db, incomplete), []);
  await sync('incomplete', 'recovered-observation', [{ ...modifyPosted, date: '2026-12-26' }]);
  const recoveredObservation = await observation(db, posted.id);
  assert.equal(recoveredObservation.posted_date, '2026-12-26');

  const [peer] = await rows(db, `insert into transactions (household_id, account_id, description, date, amount_cents, currency)
    values ($1, $2, 'Fixture transfer peer', '2026-12-28', 2000, 'CAD') returning id`, [home, cash]);
  await asUser(db, owner, () => rows(db, 'select link_transfer_pair($1, $2)', [posted.id, peer.id]));
  assert.deepEqual(await preview(db, await entry(db, 'fixture-posted')), []);
  const blocked = await sync('recovered-observation', 'blocked-removal', [], ['fixture-posted']);
  assert.equal(blocked.applied, false);
  assert.equal(blocked.review_required, true);
  assert.deepEqual(await observation(db, posted.id), recoveredObservation);
  await asUser(db, owner, () => rows(db, 'select unlink_transfer_pair($1)', [posted.id]));
  assert.deepEqual(await preview(db, await entry(db, 'fixture-posted')), []);
}, { deferFrom: captureMigration }));

test('posted collisions retain the posted identity and old observations cannot cross a merge or disconnect', () => scenario(async (db) => {
  const source = await connection(db, 'fixture-old-connection');
  const kept = await connection(db, 'fixture-kept-connection');
  await bankSync(db, source.itemId, null, 'initial', [change(),
    change({ plaid_transaction_id: 'fixture-pending-collision', is_pending: true }),
    change({ plaid_transaction_id: 'fixture-hard-delete' })]);

  const disposable = await entry(db, 'fixture-hard-delete');
  assert.ok(await observation(db, disposable.id));
  await rows(db, 'delete from transactions where id = $1', [disposable.id]);
  assert.equal(await observation(db, disposable.id), undefined);

  const posted = await entry(db);
  const pending = await entry(db, 'fixture-pending-collision');
  await edit(db, posted, { date: '2026-12-20', amount_cents: -1700 });
  await edit(db, pending, { date: '2026-12-22', amount_cents: -1900 });
  const replacement = change({ pending_transaction_id: 'fixture-pending-collision', date: '2026-12-19', amount_cents: -1800 });
  const applied = await bankSync(db, source.itemId, 'initial', 'posted-collision', [replacement], ['fixture-pending-collision']);
  assert.equal(applied.modified, 1);
  const reconciled = await entry(db);
  assert.equal(reconciled.id, posted.id);
  assert.equal(reconciled.date, '2026-12-20');
  assert.equal(reconciled.amount_cents, -1700);
  assert.equal(await observation(db, pending.id), undefined);
  const [archived] = await rows(db, 'select deleted_at is not null as deleted from transactions where id = $1', [pending.id]);
  assert.equal(archived.deleted, true);
  const [sourceReview] = await preview(db, reconciled);
  assert.equal(sourceReview.bank_date, '2026-12-19');

  const [mergeReview] = await asUser(db, owner, () => rows(db, 'select review_duplicate_account_merge($1, $2) as review',
    [source.accountId, kept.accountId]));
  await asUser(db, owner, () => rows(db, 'select * from merge_duplicate_accounts($1, $2, $3::jsonb, $4)',
    [source.accountId, kept.accountId, JSON.stringify(mergeReview.review), source.itemId]));
  const [moved] = await rows(db, 'select account_id from transactions where id = $1', [reconciled.id]);
  assert.equal(moved.account_id, kept.accountId);
  assert.deepEqual(await preview(db, await entry(db)), []);
  await assert.rejects(restore(db, sourceReview), { code: '40001' });

  // A fresh provider modification can establish provenance for the new Item.
  await bankSync(db, kept.itemId, null, 'kept', [{ ...replacement, operation: 'modified', pending_transaction_id: null, date: '2026-12-21' }]);
  const keptEntry = await entry(db);
  const [keptReview] = await preview(db, keptEntry);
  assert.equal(keptReview.bank_date, '2026-12-21');
  assert.notEqual(keptReview.observation_revision, sourceReview.observation_revision);

  const [disconnect] = await asRole(db, 'service_role', () => rows(db, "select * from begin_plaid_disconnect($1, $2, $3, 'keep')",
    [kept.itemId, home, owner]));
  assert.deepEqual(await preview(db, await entry(db)), []);
  await assert.rejects(restore(db, keptReview), { code: '40001' });
  assert.equal((await observation(db, keptEntry.id)).revision, keptReview.observation_revision);
  await asRole(db, 'service_role', () => rows(db, 'select record_plaid_disconnect_provider($1, $2, $3, $4)',
    [kept.itemId, home, owner, disconnect.attempt_id]));
  await asRole(db, 'service_role', () => rows(db, 'select * from finish_plaid_disconnect($1, $2, $3, $4)',
    [kept.itemId, home, owner, disconnect.attempt_id]));
  assert.deepEqual(await entry(db), keptEntry);
  assert.deepEqual(await preview(db, keptEntry), []);
  assert.equal(await observation(db, keptEntry.id), undefined);
}));

test('amount restore uses one observed outflow while preserving the date, tags, and editor context', () => scenario(async (db) => {
  const { itemId, accountId } = await connection(db, 'fixture-amount-connection');
  const ineligible = [
    { provider: 'local-credit', bank: -1500, saved: 1600 },
    { provider: 'bank-credit', bank: 1500, saved: -1600 },
    { provider: 'both-credits', bank: 1500, saved: 1600 },
    { provider: 'bank-zero', bank: 0, saved: -1600 },
    { provider: 'local-zero', bank: -1500, saved: 0 },
    { provider: 'unsafe-cents', bank: -9007199254740992, saved: -1600 },
    { provider: 'currency-changes', bank: -1500, saved: -1600 },
  ];
  await bankSync(db, itemId, null, 'initial', [change(), ...ineligible.map(({ provider, bank }) =>
    change({ plaid_transaction_id: provider, amount_cents: bank }))]);
  assert.deepEqual(await previewAmount(db, await entry(db)), []);
  for (const { provider, saved } of ineligible) {
    await edit(db, await entry(db, provider), { amount_cents: saved });
  }

  const [tag] = await rows(db, "insert into tags(household_id, name) values ($1, 'Fixture tag') returning id", [home]);
  await edit(db, await entry(db), { amount_cents: -1600, date: '2026-12-23', notes: 'Keep my note', tag_ids: [tag.id] }, []);
  const modified = await entry(db);
  const [firstReview] = await previewAmount(db, modified);
  assert.equal(firstReview.saved_amount_cents, -1600);
  assert.equal(firstReview.bank_amount_cents, -1500);
  assert.equal(firstReview.currency, 'CAD');
  assert.deepEqual(await previewAmount(db, modified, member), []);
  await assert.rejects(restoreAmount(db, firstReview, outsider), { code: '40001' });
  await assert.rejects(asRole(db, 'service_role', () => rows(db, 'select * from restore_plaid_amount($1, $2, $3)',
    [modified.id, modified.revision, firstReview.observation_revision])), { code: '42501' });

  const changeAmount = change({ operation: 'modified', amount_cents: -1800 });
  await bankSync(db, itemId, 'initial', 'new-values', [changeAmount,
    { ...changeAmount, plaid_transaction_id: 'currency-changes', currency: 'USD' }]);
  for (const { provider } of ineligible) {
    assert.deepEqual(await previewAmount(db, await entry(db, provider)), [], provider);
  }
  await assert.rejects(restoreAmount(db, firstReview), { code: '40001' });

  const ready = await entry(db);
  const [review] = await previewAmount(db, ready);
  assert.equal(review.bank_amount_cents, -1800);
  await assert.rejects(restoreAmount(db, { ...review, observation_revision: firstReview.observation_revision }), { code: '40001' });
  const [dateReview] = await preview(db, ready);
  assert.equal(dateReview.saved_date, '2026-12-23');

  const [bill] = await rows(db, `insert into recurring_bill_plans
    (household_id, user_id, account_id, name, amount_cents, currency, cadence, anchor_date, source_payment_id, evidence_ids)
    values ($1, $2, $3, 'Fixture bill', 1600, 'CAD', 'monthly', '2026-12-23', $4, array[$4::uuid]) returning id`,
  [home, owner, accountId, ready.id]);
  assert.deepEqual(await previewAmount(db, ready), []);
  await assert.rejects(restoreAmount(db, review), { code: '40001' });
  await rows(db, 'delete from recurring_bill_plans where id = $1', [bill.id]);

  const [before] = await asUser(db, owner, () => rows(db, 'select * from read_transaction_edit_snapshot($1)', [ready.id]));
  const [after] = await restoreAmount(db, review);
  assert.notEqual(after.transaction.updated_at, before.transaction.updated_at);
  assert.deepEqual(after.transaction, { ...before.transaction, amount_cents: -1800, amount_overridden: false,
    updated_at: after.transaction.updated_at });
  assert.deepEqual(after.context, before.context);
  assert.deepEqual(after.context.tag_ids, [tag.id]);
  assert.deepEqual(await previewAmount(db, await entry(db)), []);
  await assert.rejects(restore(db, dateReview), { code: '40001' });
  assert.equal((await preview(db, await entry(db)))[0].bank_date, dateReview.bank_date);

  await bankSync(db, itemId, 'new-values', 'after-restore', [{ ...changeAmount, date: '2026-12-19', amount_cents: -2000 }]);
  const synced = await entry(db);
  assert.equal(synced.amount_cents, -2000);
  assert.equal(synced.date, '2026-12-23');
  assert.equal(synced.date_overridden, true);
}));
