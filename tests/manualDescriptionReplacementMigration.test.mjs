import assert from 'node:assert/strict';
import test from 'node:test';
import { asUser, card, cash, home, linked, member, outsider, owner, rows, scenario } from './support/household.mjs';

const firstRequest = 'ceae0000-0000-4000-8000-000000000001';
const secondRequest = 'ceae0000-0000-4000-8000-000000000002';
const oldDescription = 'Sensitive original fixture';
const replacement = 'Household purchase';
const stale = { code: '40001' };

async function capture(db, request, { user = owner, source = cash, destination = null, tags = [] } = {}) {
  // The shared household fixture starts with Family cash and linked accounts
  // and a private card. This request models the audience the owner reviewed.
  const [result] = await asUser(db, user, () => rows(db, `select transaction_id as entry, counterpart_id as other
    from capture_manual_transaction($1,$2,$3,$4,'CAD','2026-12-20',1234,$5,'Retained memo',null,$6,$7,'family','private')`,
  [home, request, destination ? 'transfer' : 'expense', source, oldDescription, tags, destination]));
  return result;
}

async function revision(db, id) {
  const [entry] = await rows(db, 'select updated_at::text as revision from transactions where id=$1', [id]);
  return entry.revision;
}

async function preview(db, id, user = owner, expectedRevision) {
  const expected = expectedRevision ?? await revision(db, id);
  return asUser(db, user, () => rows(db, 'select * from preview_manual_description_replacement($1,$2)', [id, expected]));
}

function replace(db, id, review, { user = owner, request = firstRequest, description = replacement } = {}) {
  return asUser(db, user, () => rows(db, 'select replace_reviewed_manual_description($1,$2,$3,$4)',
    [id, review.review_revision, description, request]));
}

test('replacement updates both stored descriptions on an owned transfer and preserves capture, accounting, and Family scope', () => scenario(async (db) => {
  const [tag] = await rows(db, "insert into tags (household_id,name) values ($1,'Retained tag') returning id", [home]);
  const originalCapture = () => capture(db, 'sensitive-transfer-capture', { destination: card, tags: [tag.id] });
  const pair = await originalCapture();
  const [outgoing] = await preview(db, pair.entry);
  assert.deepEqual(outgoing, {
    review_revision: outgoing.review_revision, scope: 'transfer', current_visibility: 'shared', counterpart_visibility: 'private',
  });
  assert.match(outgoing.review_revision, /^[0-9a-f]{64}$/);
  const [incoming] = await preview(db, pair.other);
  assert.equal(incoming.current_visibility, 'private');
  assert.equal(incoming.counterpart_visibility, 'shared');
  assert.notEqual(incoming.review_revision, outgoing.review_revision);
  assert.deepEqual(await preview(db, pair.entry, member), []);
  assert.deepEqual(await preview(db, pair.other, outsider), []);
  await assert.rejects(replace(db, pair.entry, outgoing, { user: member }), stale);
  await assert.rejects(replace(db, pair.other, outgoing), stale);

  const movement = () => rows(db, `select to_jsonb(entry) - array['description','original_description','updated_at'] as movement
    from transactions entry where entry.id in ($1,$2) order by entry.id`, [pair.entry, pair.other]);
  const balance = () => rows(db, 'select * from accounts where id in ($1,$2) order by id', [cash, card]);
  const tags = () => rows(db, 'select * from transaction_tags where transaction_id in ($1,$2) order by transaction_id', [pair.entry, pair.other]);
  const familySearch = (search) => asUser(db, member, () => rows(db, `select id
    from read_ledger_transaction_page(p_limit => 100,p_search => $1)`, [search]));
  const familyDetails = () => asUser(db, member, () => rows(db, `select id,description,original_description
    from transactions where id in ($1,$2)`, [pair.entry, pair.other]));
  const before = await Promise.all([movement(), balance(), tags()]);
  const outgoingRevision = await revision(db, pair.entry);
  const incomingRevision = await revision(db, pair.other);
  assert.deepEqual(await familySearch(oldDescription), [{ id: pair.entry }]);
  await replace(db, pair.other, incoming, { description: `\n ${replacement}\t` });
  const revised = [await revision(db, pair.entry), await revision(db, pair.other)];
  assert.notEqual(revised[0], outgoingRevision);
  assert.notEqual(revised[1], incomingRevision);
  await replace(db, pair.other, incoming);
  assert.deepEqual([await revision(db, pair.entry), await revision(db, pair.other)], revised);
  await assert.rejects(replace(db, pair.other, incoming, { description: 'Changed retry' }), stale);
  await assert.rejects(replace(db, pair.entry, outgoing, { request: secondRequest }), stale);

  assert.deepEqual(await familySearch(oldDescription), []);
  assert.deepEqual(await familySearch(replacement), [{ id: pair.entry }]);
  assert.deepEqual(await familyDetails(), [{ id: pair.entry, description: replacement, original_description: replacement }]);
  assert.deepEqual(await rows(db, 'select description,original_description from transactions where id=$1', [pair.other]),
    [{ description: replacement, original_description: replacement }]);
  assert.deepEqual(await Promise.all([movement(), balance(), tags()]), before);
  assert.deepEqual(await originalCapture(), pair);
  assert.deepEqual(await familyDetails(), [{ id: pair.entry, description: replacement, original_description: replacement }]);
  assert.deepEqual(await rows(db, 'select * from manual_transaction_removal_undos'), []);
}));

test('replacement rejects stale transaction, visibility, roster, and owner reviews while live account hiding remains eligible', () => scenario(async (db) => {
  const pair = await capture(db, 'mutable-transfer-capture', { destination: card });
  const [initial] = await preview(db, pair.entry);
  const selectedRevision = await revision(db, pair.entry);
  await db.query("update transactions set notes='Edited memo' where id=$1", [pair.other]);
  await assert.rejects(replace(db, pair.entry, initial), stale);
  const [beforeVisibility] = await preview(db, pair.entry);
  await asUser(db, owner, () => db.query("update accounts set visibility='family' where id=$1", [card]));
  await assert.rejects(replace(db, pair.entry, beforeVisibility), stale);
  const [beforeAudience] = await preview(db, pair.entry);
  assert.equal(beforeAudience.counterpart_visibility, 'shared');
  await db.query('update household_members set membership_token=gen_random_uuid() where user_id=$1 and household_id=$2', [member, home]);
  await assert.rejects(replace(db, pair.entry, beforeAudience), stale);
  const [beforeHide] = await preview(db, pair.entry);
  await db.query('update accounts set is_hidden=true where id=$1', [card]);
  await assert.rejects(replace(db, pair.entry, beforeHide), stale);
  const [hiddenReview] = await preview(db, pair.other);
  assert.equal(hiddenReview.scope, 'transfer');
  await replace(db, pair.other, hiddenReview);
  assert.deepEqual(await preview(db, pair.entry, owner, selectedRevision), []);
  await db.query('update accounts set is_hidden=false where id=$1', [card]);
  await assert.rejects(replace(db, pair.other, hiddenReview), stale);
  const [beforeOwner] = await preview(db, pair.entry);
  await db.exec('reset request.jwt.claim.sub');
  await db.query('update accounts set owner_user_id=$1 where id=$2', [member, card]);
  await assert.rejects(replace(db, pair.entry, beforeOwner, { request: secondRequest }), stale);
  assert.deepEqual(await preview(db, pair.other, member), []);
  assert.deepEqual(await preview(db, pair.entry), []);
}));

test('an ordinary replacement follows account ownership and rejects stale editor Undo, bank, import, split, and unlinked rows', () => scenario(async (db) => {
  const { entry } = await capture(db, 'member-capture-in-linked-account', { source: linked, user: member });
  assert.deepEqual(await preview(db, entry, member), []);
  const updateDescription = (expected, description) => asUser(db, owner, () => rows(db,
    'select transaction from save_transaction_edit($1,$2,$3)', [entry, expected, JSON.stringify({ description })]));
  await updateDescription(await revision(db, entry), replacement);
  const [review] = await preview(db, entry);
  assert.equal(review.scope, 'transaction');
  assert.equal(review.counterpart_visibility, null);
  const editorUndoRevision = await revision(db, entry);
  await assert.rejects(replace(db, entry, review, { description: '\t  \n' }), { code: '22023' });
  await assert.rejects(replace(db, entry, review, { description: '🙂'.repeat(201) }), { code: '22023' });
  await replace(db, entry, review);
  await assert.rejects(updateDescription(editorUndoRevision, oldDescription), stale);
  const [current] = await rows(db, 'select description,original_description from transactions where id=$1', [entry]);
  assert.deepEqual(current, { description: replacement, original_description: replacement });

  await updateDescription(await revision(db, entry), 'Sensitive text from a later edit');
  await updateDescription(await revision(db, entry), replacement);
  const sameTextUndoRevision = await revision(db, entry);
  const [sameTextReview] = await preview(db, entry);
  await replace(db, entry, sameTextReview, { request: secondRequest });
  await assert.rejects(updateDescription(sameTextUndoRevision, 'Sensitive text from a later edit'), stale);

  await db.query('update transactions set is_hidden=true where id=$1', [entry]);
  assert.equal((await preview(db, entry))[0].scope, 'transaction');
  await db.exec('reset request.jwt.claim.sub');
  await db.query('update accounts set owner_user_id=$1 where id=$2', [member, linked]);
  assert.deepEqual(await preview(db, entry), []);
  const [transferred] = await preview(db, entry, member);
  assert.equal(transferred.scope, 'transaction');
  await replace(db, entry, transferred, { user: member });

  const unsupported = await rows(db, `insert into transactions
    (household_id,account_id,date,amount_cents,currency,description,original_description,plaid_transaction_id)
    values ($1,$2,'2026-12-20',-50,'CAD','CSV row','CSV row',null),
      ($1,$2,'2026-12-21',-75,'CAD','Bank row','Bank row','plaid-example-fixture') returning id`, [home, cash]);
  for (const { id } of unsupported) {
    assert.deepEqual(await preview(db, id), []);
    await assert.rejects(replace(db, id, review), stale);
  }

  const split = (await capture(db, 'ordinary-capture-to-split')).entry;
  await asUser(db, owner, () => rows(db, 'select * from replace_transaction_splits($1,$2)',
    [split, JSON.stringify([{ amount_cents: -600, category_id: null }, { amount_cents: -634, category_id: null }])]));
  assert.deepEqual(await preview(db, split), []);
  for (const { id } of await rows(db, 'select id from transactions where parent_id=$1', [split])) {
    assert.deepEqual(await preview(db, id), []);
  }

  const pair = await capture(db, 'ordinary-capture-unlink', { destination: card });
  await asUser(db, owner, () => rows(db, 'select unlink_transfer_pair($1)', [pair.entry]));
  assert.deepEqual(await preview(db, pair.entry), []);
  assert.deepEqual(await preview(db, pair.other), []);
}));
