import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const migrations = new URL('../supabase/migrations/', import.meta.url);
const id = (number) => '58460000-0000-4000-8000-' + String(number).padStart(12, '0');
const [owner, partner, outsider, home, otherHome, shared, anotherShared, privateAccount, otherAccount, purchase, firstPart,
  secondPart, privatePurchase, foreignPurchase, movable, sessionId] = Array.from({ length: 16 }, (_, index) => id(index + 1));

const rows = async (db, sql, params) => (await db.query(sql, params)).rows;

async function asUser(db, actor, callback, extra = {}) {
  await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ sub: actor, aal: 'aal1', ...extra })]);
  await db.exec('set role authenticated');
  try {
    return await callback();
  } finally {
    await db.exec('reset role; reset request.jwt.claims');
  }
}

async function fixture(run) {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role;
      create schema auth;
      grant usage on schema auth to anon, authenticated;
      create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb not null default '{}'::jsonb);
      create table auth.mfa_factors (user_id uuid not null, status text not null);
      create table auth.sessions (id uuid primary key, user_id uuid not null, aal text);
      create function auth.uid() returns uuid language sql stable as
      $$ select (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $$;
    `);
    // Rejoin, new sharing and moves between Families are historical events.
    // Complete the upgrade before checking their effects on current readers.
    const files = (await readdir(migrations)).filter(name => name.endsWith('.sql')).sort();
    const cutoff = files.indexOf('20261228085600_hold_new_family_access.sql');
    assert.ok(cutoff > 0);
    for (const file of files.slice(0, cutoff)) {
      let sql = await readFile(new URL(file, migrations), 'utf8');
      if (file === '20260727000100_initial_schema.sql') {
        sql = sql.replace(/create extension if not exists (?:pgcrypto|pg_trgm);\s*/g, '')
          .replace(/create index transactions_description_trgm_idx[\s\S]*?;\s*/g, '');
      }
      await db.exec(sql);
    }
    await db.exec('alter table auth.users disable trigger on_auth_user_created');
    await db.query("insert into auth.users (id,email) values ($1,'homeowner@example.test'),($2,'partner@example.test'),($3,'other@example.test')",
      [owner, partner, outsider]);
    await db.exec('alter table auth.users enable trigger on_auth_user_created');
    await db.query("insert into households (id,name) values ($1,'Test Family'),($2,'Separate Family')", [home, otherHome]);
    await db.query("insert into profiles (id,household_id,display_name) values ($1,$4,'Alex'),($2,$4,'Morgan'),($3,$5,'Sam')",
      [owner, partner, outsider, home, otherHome]);
    await db.query("insert into household_members (user_id,household_id,role) values ($1,$4,'owner'),($2,$4,'member'),($3,$5,'owner')",
      [owner, partner, outsider, home, otherHome]);
    await db.query(`
      insert into accounts (id, household_id, owner_user_id, name, type, visibility, is_manual)
      values ($1,$5,$7,'Shared checking','depository','family',true),
        ($2,$5,$7,'Shared wallet','depository','family',true),
        ($3,$5,$7,'Private checking','depository','private',true),
        ($4,$6,$8,'Other family checking','depository','family',true)
    `, [shared, anotherShared, privateAccount, otherAccount, home, otherHome, owner, outsider]);
    await db.query(`
      insert into transactions (id, household_id, account_id, date, amount_cents, description, parent_id)
      values ($1,$7,$9,'2026-12-10',-500,'Shared grocery',null),
        ($2,$7,$9,'2026-12-10',-200,'Fruit',$1),
        ($3,$7,$9,'2026-12-10',-300,'Packing',$1),
        ($4,$7,$10,'2026-12-10',-100,'Private purchase',null),
        ($5,$8,$11,'2026-12-10',-700,'Other household purchase',null),
        ($6,$7,$9,'2026-12-10',-102,'Shared card',null)
    `, [purchase, firstPart, secondPart, privatePurchase, foreignPurchase, movable, home, otherHome, shared, privateAccount, otherAccount]);
    let upgraded = false;
    await run(db, async () => {
      for (const file of files.slice(cutoff)) await db.exec(await readFile(new URL(file, migrations), 'utf8'));
      upgraded = true;
    });
    assert.ok(upgraded, 'Every attribution case must reach the held release');
  } finally {
    await db.close();
  }
}

// Match PostgREST's exact timestamp strings, including sub-millisecond revisions.
const context = async (db, entry) => (await rows(db,
  'select to_jsonb(context) as value from get_family_transaction_attribution($1) context', [entry],
))[0]?.value;
const save = (db, review, member, entry = review.transaction_id) => db.query(
  'select set_family_transaction_attribution($1,$2,$3,$4,$5,$6,$7)',
  [entry, review.account_id, review.transaction_updated_at, review.account_updated_at, review.revision, review.roster, member],
);
const ledger = (db) => rows(db, 'select to_jsonb(transaction) as entry from transactions transaction order by id');
const forMember = (db, member, children) => rows(db, `
  select entry.id
  from transactions entry
  cross join lateral family_attribution_for_entry(entry) attribution
  where attribution.member_user_id = $1 and (entry.parent_id is not null) = $2
  order by entry.id
`, [member, children]);

test('Family attribution is explicit, belongs to the root, and leaves the ledger, ownership, and split totals intact', () => fixture(async (db, upgrade) => {
  await upgrade();
  const before = await ledger(db);
  await asUser(db, partner, async () => {
    const initial = await context(db, purchase);
    assert.deepEqual(initial.members.map(({ label }) => label).sort(), ['Alex', 'Morgan']);
    assert.equal(initial.member_user_id, null);
    assert.equal(initial.can_edit, true);
    assert.deepEqual(await forMember(db, owner, false), []);
    assert.deepEqual(await forMember(db, partner, false), []);
    await assert.rejects(save(db, initial, outsider), /current Family member/);
    await assert.rejects(save(db, initial, partner, firstPart), /transaction or account changed/);
    await assert.rejects(db.query('update family_transaction_attributions set member_user_id = null'), /permission denied/);
    await save(db, initial, partner);
    const assigned = await context(db, purchase);
    assert.equal(assigned.member_user_id, partner);
    assert.notEqual(assigned.revision, initial.revision);
    assert.deepEqual(await forMember(db, partner, false), [{ id: purchase }]);
    assert.deepEqual(await forMember(db, partner, true), [{ id: firstPart }, { id: secondPart }]);
    assert.deepEqual(await forMember(db, owner, false), []);

    const child = await context(db, firstPart);
    assert.equal(child.transaction_id, purchase);
    assert.equal(child.member_user_id, partner);
    assert.equal(child.can_edit, false);
    await assert.rejects(save(db, initial, partner), /attribution changed/);
    await save(db, assigned, partner);
    assert.equal((await context(db, purchase)).revision, assigned.revision);

    await save(db, assigned, null);
    const cleared = await context(db, purchase);
    assert.equal(cleared.member_user_id, null);
    assert.notEqual(cleared.revision, assigned.revision);
    await assert.rejects(save(db, initial, partner), /attribution changed/);
    assert.deepEqual(await forMember(db, partner, false), []);
    await save(db, cleared, partner);
  });
  assert.deepEqual(await ledger(db), before);
  assert.equal((await rows(db, 'select owner_user_id from accounts where id = $1', [shared]))[0].owner_user_id, owner);
}));

test('private, moved, hidden and removed activity cannot disclose or revive a prior scope', () => fixture(async (db, upgrade) => {
  await asUser(db, owner, async () => {
    const visible = await context(db, purchase);
    assert.equal(await context(db, privatePurchase), undefined);
    assert.equal(await context(db, foreignPurchase), undefined);
    await assert.rejects(save(db, { ...visible, account_id: privateAccount }, owner, privatePurchase), /transaction or account changed/);
    await save(db, visible, partner);
  });

  await asUser(db, outsider, async () => {
    assert.equal(await context(db, purchase), undefined);
    assert.deepEqual(await forMember(db, partner, false), []);
    assert.deepEqual(await rows(db, 'select transaction_id from family_transaction_attributions'), []);
  });

  const prior = await asUser(db, partner, () => context(db, purchase));
  await asUser(db, owner, () => db.query("update accounts set visibility = 'private' where id = $1", [shared]));
  for (const actor of [owner, partner]) {
    await asUser(db, actor, async () => {
      assert.equal(await context(db, purchase), undefined);
      assert.deepEqual(await forMember(db, partner, true), []);
      await assert.rejects(save(db, prior, partner), /transaction or account changed/);
    });
  }
  await asUser(db, owner, () => db.query("update accounts set visibility = 'family' where id = $1", [shared]));
  await asUser(db, partner, async () => {
    assert.equal((await context(db, purchase)).member_user_id, null);
    await save(db, await context(db, movable), partner);
  });

  const beforeMove = await asUser(db, partner, () => context(db, movable));
  await db.query('update transactions set account_id = $2 where id = $1', [movable, anotherShared]);
  await asUser(db, partner, async () => {
    assert.equal((await context(db, movable)).member_user_id, null);
    await assert.rejects(save(db, beforeMove, partner), /transaction or account changed/);
    await save(db, await context(db, movable), partner);
  });
  const privateLeg = id(17);
  await db.query(`insert into transactions (id,household_id,account_id,date,amount_cents,description)
    values ($1,$2,$3,'2026-12-10',102,'Private transfer leg')`, [privateLeg, home, privateAccount]);
  await asUser(db, owner, () => db.query('select link_transfer_pair($1,$2)', [movable, privateLeg]));
  await asUser(db, partner, async () => {
    assert.equal(await context(db, movable), undefined);
    assert.deepEqual(await forMember(db, partner, false), []);
  });
  await asUser(db, owner, async () => {
    assert.equal(await context(db, privateLeg), undefined);
    await db.query('select unlink_transfer_pair($1)', [movable]);
    assert.equal((await context(db, movable)).member_user_id, partner);
  });
  const beforeHide = await asUser(db, partner, () => context(db, movable));
  await db.query('update transactions set is_hidden = true where id = $1', [movable]);
  await asUser(db, partner, async () => {
    assert.equal(await context(db, movable), undefined);
    assert.deepEqual(await forMember(db, partner, false), []);
    await assert.rejects(save(db, beforeHide, null), /transaction or account changed/);
  });
  await db.query('update transactions set is_hidden = false where id = $1', [movable]);
  await asUser(db, partner, async () => {
    assert.equal((await context(db, movable)).member_user_id, partner);
    await db.query('select soft_delete_transaction($1)', [movable]);
    assert.equal(await context(db, movable), undefined);
  });
  assert.deepEqual(await rows(db, 'select transaction_id from family_transaction_attributions'), []);

  const beforeHouseholdMove = await asUser(db, owner, () => context(db, purchase));
  await asUser(db, owner, () => save(db, beforeHouseholdMove, owner));
  await db.query('update accounts set household_id = $2, owner_user_id = $3 where id = $1', [shared, otherHome, outsider]);
  await db.query('update transactions set household_id = $2 where account_id = $1', [shared, otherHome]);
  await upgrade();
  await asUser(db, outsider, async () => {
    const moved = await context(db, purchase);
    assert.equal(moved.member_user_id, null);
    assert.deepEqual(moved.members.map(({ label }) => label), ['Sam']);
    await assert.rejects(save(db, moved, owner), /current Family member/);
  });
  assert.equal(await asUser(db, owner, () => context(db, purchase)), undefined);
}));

test('the current family roster, revisions, role, and MFA gate every edit', () => fixture(async (db, upgrade) => {
  const review = await asUser(db, owner, () => context(db, purchase));
  await db.query("update transactions set notes = 'Concurrent memo' where id = $1", [purchase]);
  await assert.rejects(asUser(db, owner, () => save(db, review, partner)), /transaction or account changed/);

  const fresh = await asUser(db, owner, () => context(db, purchase));
  await asUser(db, owner, () => save(db, fresh, partner));
  const beforeDeparture = await asUser(db, owner, () => context(db, purchase));
  await db.query('delete from household_members where household_id = $1 and user_id = $2', [home, partner]);
  assert.equal(await asUser(db, partner, () => context(db, purchase)), undefined);
  assert.equal((await asUser(db, owner, () => context(db, purchase))).member_user_id, null);

  await db.query("insert into household_members (household_id,user_id,role) values ($1,$2,'member')", [home, partner]);
  await upgrade();
  await assert.rejects(asUser(db, owner, () => save(db, beforeDeparture, partner)), /membership changed/);
  const partnerReview = await asUser(db, partner, () => context(db, purchase));
  await db.query("update household_members set role = 'viewer' where user_id = $1 and household_id = $2", [partner, home]);
  await asUser(db, partner, async () => {
    assert.equal((await context(db, purchase)).can_edit, false);
    await assert.rejects(save(db, partnerReview, owner), /unavailable/);
  });

  const ownerReview = await asUser(db, owner, async () => {
    await save(db, await context(db, purchase), partner);
    return context(db, purchase);
  });
  await db.query("insert into auth.mfa_factors values ($1,'verified')", [owner]);
  await asUser(db, owner, async () => {
    assert.equal(await context(db, purchase), undefined);
    assert.deepEqual(await rows(db, 'select transaction_id from family_transaction_attributions'), []);
    await assert.rejects(save(db, ownerReview, owner), /Verify your authenticator/);
  });
  await db.query("insert into auth.sessions values ($1,$2,'aal2')", [sessionId, owner]);
  await asUser(db, owner, async () => {
    assert.deepEqual(await forMember(db, partner, false), [{ id: purchase }]);
    await save(db, ownerReview, owner);
    assert.deepEqual(await forMember(db, owner, false), [{ id: purchase }]);
    await save(db, await context(db, purchase), partner);
    assert.deepEqual(await forMember(db, partner, false), [{ id: purchase }]);
  }, { aal: 'aal2', session_id: sessionId });

  await db.query("update household_members set role = 'member' where user_id = $1 and household_id = $2", [partner, home]);
  await db.query("insert into account_deletion_requests (user_id,household_id,outcome) values ($1,$2,'left-household')", [partner, home]);
  await asUser(db, partner, async () => {
    await assert.rejects(save(db, await context(db, purchase), null), /unavailable/);
  });
  await asUser(db, owner, async () => {
    await assert.rejects(save(db, await context(db, purchase), partner), /current Family member/);
  }, { aal: 'aal2', session_id: sessionId });
  await db.query('delete from auth.users where id = $1', [partner]);
  await asUser(db, owner, async () => {
    assert.equal((await context(db, purchase)).member_user_id, null);
    assert.deepEqual(await forMember(db, partner, false), []);
  }, { aal: 'aal2', session_id: sessionId });
}));

const reviewContext = async (db, entry) => (await rows(db,
  'select to_jsonb(context) as value from get_family_transaction_review_assignment($1) context', [entry],
))[0]?.value;
const assignReview = (db, review, reviewer, entry = review.transaction_id) => db.query(
  'select set_family_transaction_review_assignment($1,$2,$3,$4,$5,$6,$7)',
  [entry, review.account_id, review.transaction_updated_at, review.account_updated_at, review.revision, review.roster, reviewer],
);
const myReviews = (db) => rows(db, `
  select entry.id from transactions entry
  cross join lateral family_review_assigned_to_me(entry) assignment
  order by entry.id
`);

test('Family review assignment filters by reader and inherits only the original split review', () => fixture(async (db, upgrade) => {
  await upgrade();
  await db.query('update transactions set needs_review = false where parent_id = $1', [purchase]);
  const ledgerExceptReviewRevision = async () => (await ledger(db)).map(({ entry }) =>
    entry.id === purchase ? { ...entry, updated_at: null } : entry);
  const before = await ledgerExceptReviewRevision();
  await asUser(db, owner, async () => {
    const original = await context(db, purchase);
    await save(db, original, owner);
    const initial = await reviewContext(db, purchase);
    assert.deepEqual(initial.members.map(({ label }) => label).sort(), ['Alex', 'Morgan']);
    assert.ok(initial.members.every((member) => !Object.hasOwn(member, 'email')));
    assert.equal(initial.reviewer_user_id, null);
    assert.equal(initial.can_edit, true);
    assert.equal(await reviewContext(db, privatePurchase), undefined);
    await assert.rejects(assignReview(db, initial, outsider), /current Family member/);
    await assert.rejects(assignReview(db, initial, partner, firstPart), /transaction changed/);
    await assert.rejects(db.query('delete from family_transaction_review_assignments'), /permission denied/);
    await assignReview(db, initial, partner);
    assert.deepEqual(await myReviews(db), []);
    assert.equal((await context(db, purchase)).member_user_id, owner);
    assert.equal((await reviewContext(db, firstPart)).can_edit, false);
    assert.equal((await reviewContext(db, firstPart)).reviewer_user_id, partner);
    const assigned = await reviewContext(db, purchase);
    assert.notEqual(assigned.transaction_updated_at, initial.transaction_updated_at);
    await assert.rejects(assignReview(db, initial, partner), { code: '40001' });
    await assert.rejects(assignReview(db, { ...assigned, revision: initial.revision }, partner), /assignment changed/);
    await assignReview(db, assigned, null);
    const cleared = await reviewContext(db, purchase);
    assert.notEqual(cleared.transaction_updated_at, assigned.transaction_updated_at);
    await assert.rejects(assignReview(db, { ...cleared, revision: initial.revision }, partner), /assignment changed/);
    await assignReview(db, await reviewContext(db, purchase), partner);
  });
  await asUser(db, partner, async () => {
    assert.deepEqual(await myReviews(db), [{ id: purchase }, { id: firstPart }, { id: secondPart }]);
  });
  await asUser(db, outsider, async () => {
    assert.equal(await reviewContext(db, purchase), undefined);
    assert.deepEqual(await myReviews(db), []);
    assert.deepEqual(await rows(db, 'select * from family_transaction_review_assignments'), []);
  });
  assert.deepEqual(await ledgerExceptReviewRevision(), before);
}));

test('Family review assignment expires when the review closes or the transaction leaves Family visibility', () => fixture(async (db, upgrade) => {
  const assign = () => asUser(db, owner, async () => assignReview(db, await reviewContext(db, movable), partner));
  const assignmentRows = () => rows(db, 'select transaction_id from family_transaction_review_assignments');
  await assign();
  await db.query('update transactions set needs_review = false where id = $1', [movable]);
  assert.deepEqual(await assignmentRows(), []);
  assert.equal(await asUser(db, partner, () => reviewContext(db, movable)), undefined);
  await db.query('update transactions set needs_review = true where id = $1', [movable]);
  assert.equal(await asUser(db, partner, async () => (await reviewContext(db, movable)).reviewer_user_id), null);

  await assign();
  await db.query('update transactions set is_hidden = true where id = $1', [movable]);
  assert.deepEqual(await assignmentRows(), []);
  await db.query('update transactions set is_hidden = false where id = $1', [movable]);
  await assign();
  await asUser(db, owner, () => db.query("update accounts set visibility = 'private' where id = $1", [shared]));
  assert.deepEqual(await assignmentRows(), []);
  assert.deepEqual(await asUser(db, partner, () => myReviews(db)), []);
  await asUser(db, owner, () => db.query("update accounts set visibility = 'family' where id = $1", [shared]));
  await upgrade();
  assert.equal(await asUser(db, partner, async () => (await reviewContext(db, movable)).reviewer_user_id), null);
  await assign();
  await asUser(db, owner, () => db.query('select soft_delete_transaction($1)', [movable]));
  assert.deepEqual(await assignmentRows(), []);
}));

test('Family review assignment checks revisions, role changes, rejoin, and MFA', () => fixture(async (db, upgrade) => {
  const stale = await asUser(db, owner, () => reviewContext(db, purchase));
  await db.query("update transactions set notes = 'changed' where id = $1", [purchase]);
  await assert.rejects(asUser(db, owner, () => assignReview(db, stale, partner)), /transaction changed/);
  const beforeRole = await asUser(db, owner, async () => {
    const initial = await reviewContext(db, purchase);
    await assignReview(db, initial, partner);
    return reviewContext(db, purchase);
  });

  await db.query("update household_members set role = 'viewer' where household_id = $1 and user_id = $2", [home, partner]);
  assert.deepEqual(await rows(db, 'select * from family_transaction_review_assignments'), []);
  await asUser(db, partner, async () => {
    assert.equal(await reviewContext(db, purchase), undefined);
    assert.deepEqual(await myReviews(db), []);
    await assert.rejects(assignReview(db, beforeRole, owner), /unavailable/);
  });
  await db.query("update household_members set role = 'member' where household_id = $1 and user_id = $2", [home, partner]);
  await assert.rejects(asUser(db, owner, () => assignReview(db, beforeRole, partner)), /membership changed/);
  const beforeLeave = await asUser(db, owner, async () => {
    await assignReview(db, await reviewContext(db, purchase), partner);
    return reviewContext(db, purchase);
  });
  await db.query('delete from household_members where household_id = $1 and user_id = $2', [home, partner]);
  assert.deepEqual(await rows(db, 'select * from family_transaction_review_assignments'), []);
  await db.query("insert into household_members (household_id,user_id,role) values ($1,$2,'member')", [home, partner]);
  await upgrade();
  await assert.rejects(asUser(db, owner, () => assignReview(db, beforeLeave, partner)), /membership changed/);

  const verified = await asUser(db, owner, () => reviewContext(db, purchase));
  await db.query("insert into auth.mfa_factors values ($1,'verified')", [owner]);
  await asUser(db, owner, async () => {
    assert.equal(await reviewContext(db, purchase), undefined);
    assert.deepEqual(await myReviews(db), []);
    await assert.rejects(assignReview(db, verified, owner), /Verify your authenticator/);
  });
  await db.query("insert into auth.sessions values ($1,$2,'aal2')", [sessionId, owner]);
  await asUser(db, owner, async () => {
    await assignReview(db, verified, owner);
    assert.deepEqual((await myReviews(db)).map(({ id }) => id), [purchase, firstPart, secondPart]);
  }, { aal: 'aal2', session_id: sessionId });
}));
