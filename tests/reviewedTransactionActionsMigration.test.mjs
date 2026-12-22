import assert from 'node:assert/strict';
import test from 'node:test';

import { asUser, card, cash, home, linked, member, outsider, owner, rows, scenario } from './support/household.mjs';

const add = async (db, account, amount, description) => (await rows(db, `
  insert into transactions(household_id,account_id,date,amount_cents,currency,description)
  values ($1,$2,'2026-12-10',$3,'CAD',$4) returning id,updated_at::text
`, [home, account, amount, description]))[0];
const revisions = (db, ids) => rows(db, 'select id,updated_at::text from transactions where id=any($1) order by id', [ids]);
const apply = (db, kind, entry, reviewed, counterpart = null, reader = owner) => asUser(db, reader, () =>
  rows(db, 'select apply_reviewed_transaction_action($1,$2,$3,$4)', [kind, entry, JSON.stringify(reviewed), counterpart]));
const stale = { code: '40001' };

test('reviewed removal rejects changes to any split part and preserves older tombstones', () => scenario(async (db) => {
  const root = await add(db, cash, -7000, 'Grocery purchase');
  await asUser(db, owner, () => rows(db, 'select save_transaction_split_edit($1,$2,$3,$4)', [
    root.id, root.updated_at, '[]', '[{"amount_cents":-3000},{"amount_cents":-4000}]',
  ]));
  const parts = await rows(db, 'select id from transactions where parent_id=$1 order by split_position', [root.id]);
  const affected = [root.id, ...parts.map(({ id }) => id)];
  const preview = await revisions(db, affected);
  await asUser(db, member, () => rows(db, "update transactions set notes='Keep this detail' where id=$1", [parts[1].id]));
  await assert.rejects(apply(db, 'remove', parts[0].id, preview), stale);
  assert.equal((await rows(db, 'select count(*)::int from transactions where id=any($1) and deleted_at is null', [affected]))[0].count, 3);
  assert.equal((await rows(db, 'select notes from transactions where id=$1', [parts[1].id]))[0].notes, 'Keep this detail');

  const [old] = await rows(db, `
    insert into transactions(household_id,account_id,parent_id,date,amount_cents,currency,description,deleted_at)
    values ($1,$2,$3,'2026-12-10',-10,'CAD','Old part','2026-12-11T00:00:00Z') returning id,deleted_at::text
  `, [home, cash, root.id]);
  const refreshed = await revisions(db, affected);
  await assert.rejects(apply(db, 'remove', root.id, refreshed, null, outsider), stale);
  await apply(db, 'remove', parts[0].id, refreshed);
  assert.equal((await rows(db, 'select count(*)::int from transactions where id=any($1) and deleted_at is not null and is_hidden', [affected]))[0].count, 3);
  assert.deepEqual(await rows(db, 'select id,deleted_at::text from transactions where id=$1', [old.id]), [old]);
  await assert.rejects(apply(db, 'remove', root.id, refreshed), stale);
}));

test('a reviewed transfer match or unlink is limited to the exact visible pair', () => scenario(async (db) => {
  const outgoing = await add(db, cash, -1234, 'Payment from checking');
  const original = await add(db, card, 1234, 'Card payment');
  const replacement = await add(db, linked, 1234, 'Alternate payment');
  const suggestions = await asUser(db, owner, () => rows(db, `
    select id,updated_at::text,source_updated_at::text from reviewed_transfer_candidates($1)
  `, [outgoing.id]));
  const candidate = suggestions.find(({ id }) => id === original.id);
  assert.deepEqual(candidate, { ...original, source_updated_at: outgoing.updated_at });
  assert.deepEqual(await asUser(db, member, () => rows(db, 'select id from reviewed_transfer_candidates($1)', [outgoing.id])),
    [{ id: replacement.id }]);
  await asUser(db, owner, () => rows(db, "update transactions set description='Reviewed card payment' where id=$1", [original.id]));
  await assert.rejects(apply(db, 'match', outgoing.id, [outgoing, original], original.id), stale);
  await apply(db, 'match', outgoing.id, await revisions(db, [outgoing.id, original.id]), original.id);

  const oldMatch = await revisions(db, [outgoing.id, original.id]);
  await assert.rejects(apply(db, 'unlink', outgoing.id, oldMatch, null, member), stale);
  await assert.rejects(apply(db, 'remove', outgoing.id, oldMatch, null, member), stale);
  await apply(db, 'unlink', outgoing.id, oldMatch);
  await apply(db, 'match', outgoing.id, await revisions(db, [outgoing.id, replacement.id]), replacement.id);
  await assert.rejects(apply(db, 'unlink', outgoing.id, oldMatch), stale);
  assert.deepEqual(await rows(db, 'select transfer_pair_id from transactions where id=$1', [outgoing.id]),
    [{ transfer_pair_id: replacement.id }]);
  const actualMatch = await revisions(db, [outgoing.id, replacement.id]);
  await db.query("insert into auth.mfa_factors(user_id,status) values ($1,'verified')", [owner]);
  await assert.rejects(apply(db, 'unlink', outgoing.id, actualMatch), stale);
  await apply(db, 'remove', outgoing.id, actualMatch, null, member);
  assert.deepEqual(await rows(db, 'select transfer_pair_id,deleted_at from transactions where id=$1', [replacement.id]),
    [{ transfer_pair_id: null, deleted_at: null }]);
}));

test('a later Family reviewer assignment invalidates an older ledger review selection', () => scenario(async (db) => {
  const entry = await add(db, cash, -3500, 'Awaiting review');
  await db.query('update transactions set needs_review=true where id=$1', [entry.id]);
  const selected = await revisions(db, [entry.id]);
  await asUser(db, owner, async () => {
    const [review] = await rows(db, `select transaction_id,account_id,transaction_updated_at::text,
      account_updated_at::text,revision,roster from get_family_transaction_review_assignment($1)`, [entry.id]);
    await rows(db, 'select set_family_transaction_review_assignment($1,$2,$3,$4,$5,$6,$7)', [
      review.transaction_id, review.account_id, review.transaction_updated_at, review.account_updated_at,
      review.revision, review.roster, member,
    ]);
  });
  const applyReview = (snapshot) => asUser(db, member, async () =>
    (await rows(db, "select apply_ledger_bulk_action('review',$1,false) as result", [JSON.stringify(snapshot)]))[0].result);
  assert.deepEqual(await applyReview(selected), { changed: [], stale: 1, unsupported: 0, unchanged: 0 });
  assert.deepEqual(await rows(db, 'select reviewer_user_id from family_transaction_review_assignments where transaction_id=$1', [entry.id]),
    [{ reviewer_user_id: member }]);
  const applied = await applyReview(await revisions(db, [entry.id]));
  assert.equal(applied.changed.length, 1);
  assert.deepEqual(await rows(db, 'select reviewer_user_id from family_transaction_review_assignments where transaction_id=$1', [entry.id]), []);
}));
