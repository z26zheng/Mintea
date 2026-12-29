import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const dir = new URL('../supabase/migrations/', import.meta.url);
const revisionMigration = '20261221005900_guard_split_child_revisions.sql';
const signupHold = '20261228085500_review_new_account_eligibility.sql';
const id = (n) => `56000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [alice, bob, stranger, household, foreignHousehold, shared, privateAccount, foreignAccount,
  expenseGroup, transferGroup, foreignGroup, food, transfer, foreignCategory, root, privateRoot, malformedChild] =
  Array.from({ length: 17 }, (_, index) => id(index + 1));

const parts = [
  { amount_cents: -5501, category_id: food },
  { amount_cents: -4500, category_id: null },
];

const rows = async (db, sql, args) => (await db.query(sql, args)).rows;
const children = (db, parent = root) => rows(db, `select * from public.transactions where parent_id = $1 order by amount_cents`, [parent]);
const replace = (db, requestedParts, parent = root) => rows(db, `
  select * from public.replace_transaction_splits($1::uuid, $2::jsonb)
`, [parent, JSON.stringify(requestedParts)]);
const snapshot = async (db, parent = root) => ({
  parent,
  version: (await rows(db, 'select updated_at::text as revision from public.transactions where id = $1', [parent]))[0].revision,
  children: await rows(db, 'select id, updated_at::text from public.transactions where parent_id = $1 and deleted_at is null order by split_position', [parent]),
});
const save = (db, { parent, version, children }, requestedParts) => rows(db, `
  select * from public.save_transaction_split_edit($1::uuid, $2::timestamptz, $3::jsonb, $4::jsonb)
`, [parent, version, JSON.stringify(children), JSON.stringify(requestedParts)]);

async function asUser(db, user, run) {
  await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${user}', false)`);
  try {
    return await run();
  } finally {
    await db.exec('reset role');
  }
}

async function withDatabase(run, { deferRevisionMigration = false } = {}) {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth;
      grant usage on schema auth to anon, authenticated;
      create table auth.mfa_factors (user_id uuid not null, status text not null);
      create table auth.sessions (id uuid primary key, user_id uuid not null, aal text);
      create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb not null default '{}'::jsonb);
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
      $$;
    `);
    const files = (await readdir(dir)).filter((file) => file.endsWith('.sql')).sort();
    const seedBefore = deferRevisionMigration ? revisionMigration : signupHold;
    for (const file of files.filter((path) => path < seedBefore)) {
      let migration = await readFile(new URL(file, dir), 'utf8');
      if (file === '20260727000100_initial_schema.sql') {
        migration = migration.replace(/create extension if not exists (?:pgcrypto|pg_trgm);\s*/g, '')
          .replace(/create index transactions_description_trgm_idx[\s\S]*?;\s*/g, '');
      }
      await db.exec(migration);
    }
    await db.exec(`
      alter table auth.users disable trigger on_auth_user_created;
      insert into auth.users (id, email) values
        ('${alice}', 'alice@example.test'), ('${bob}', 'bob@example.test'), ('${stranger}', 'stranger@example.test');
      alter table auth.users enable trigger on_auth_user_created;
      insert into public.households (id, name) values ('${household}', 'Shared family'), ('${foreignHousehold}', 'Other family');
      insert into public.household_members (household_id, user_id, role) values
        ('${household}', '${alice}', 'owner'), ('${household}', '${bob}', 'member'), ('${foreignHousehold}', '${stranger}', 'owner');
      insert into public.accounts (id, household_id, name, owner_user_id, visibility, currency) values
        ('${shared}', '${household}', 'Shared CAD', '${alice}', 'family', 'CAD'),
        ('${privateAccount}', '${household}', 'Private', '${alice}', 'private', 'CAD'),
        ('${foreignAccount}', '${foreignHousehold}', 'Outside', '${stranger}', 'private', 'CAD');
      insert into public.category_groups (id, household_id, name, type) values
        ('${expenseGroup}', '${household}', 'Expenses', 'expense'), ('${transferGroup}', '${household}', 'Transfers', 'transfer'),
        ('${foreignGroup}', '${foreignHousehold}', 'Other expenses', 'expense');
      insert into public.categories (id, household_id, group_id, name) values
        ('${food}', '${household}', '${expenseGroup}', 'Food'), ('${transfer}', '${household}', '${transferGroup}', 'Transfer'),
        ('${foreignCategory}', '${foreignHousehold}', '${foreignGroup}', 'Other food');
      insert into public.transactions (id, household_id, account_id, description, date, amount_cents, currency, is_pending) values
        ('${root}', '${household}', '${shared}', 'Original', '2026-12-20', -10001, 'CAD', true),
        ('${privateRoot}', '${household}', '${privateAccount}', 'Private', '2026-12-20', -10001, 'CAD', false);
      insert into public.transactions (id, household_id, account_id, description, date, amount_cents, currency, parent_id) values
        ('${malformedChild}', '${household}', '${shared}', 'Legacy misattributed child', '2026-12-20', -10001, 'CAD', '${privateRoot}');
    `);
    const remaining = files.filter((file) => deferRevisionMigration ? file > seedBefore : file >= seedBefore);
    const finishUpgrade = async () => {
      await db.exec('reset request.jwt.claim.sub');
      for (const file of remaining) await db.exec(await readFile(new URL(file, dir), 'utf8'));
    };
    if (!deferRevisionMigration) await finishUpgrade();
    await run(db, finishUpgrade);
  } finally {
    await db.close();
  }
}

test('valid shared splits inherit metadata and rejected replacements leave children intact', async () => {
  await withDatabase(async (db) => {
    await asUser(db, bob, () => replace(db, parts));
    const before = await children(db);
    assert.deepEqual(before.map((part) => [part.amount_cents, part.currency, part.is_pending, part.account_id, part.split_position]),
      [[-5501, 'CAD', true, shared, 1], [-4500, 'CAD', true, shared, 2]]);
    for (const badParts of [
      [parts[0]],
      [{ ...parts[0], amount_cents: -5500 }, parts[1]],
      [{ ...parts[0], amount_cents: -5501.5 }, parts[1]],
      [{ ...parts[0], amount_cents: '-5501' }, parts[1]],
      [{ ...parts[0], category_id: foreignCategory }, parts[1]],
      [{ ...parts[0], category_id: transfer }, parts[1]],
      [{ ...parts[0], category_id: 'invalid' }, parts[1]],
    ]) {
      await asUser(db, bob, async () => assert.rejects(save(db, await snapshot(db), badParts), /parts|whole.cent|add up|invalid input/i));
      assert.deepEqual(await children(db), before);
    }
    // A pending split becomes posted with the original, and an edited parent date follows.
    await asUser(db, alice, () => db.exec(`update public.transactions set is_pending = false, date = '2026-12-21' where id = '${root}'`));
    assert.ok((await children(db)).every((part) => !part.is_pending && part.date.toISOString().startsWith('2026-12-21')));
    await asUser(db, bob, async () => save(db, await snapshot(db), [{ amount_cents: -11001 }, { amount_cents: 1000 }]));
    assert.deepEqual((await children(db)).map((part) => part.amount_cents), [-11001, 1000]);
    await asUser(db, bob, async () => save(db, await snapshot(db), []));
    assert.deepEqual(await children(db), []);
    assert.equal((await rows(db, `select has_splits from public.transactions where id = '${root}'`))[0].has_splits, false);
  });
});

test('a second tab adding, changing or deleting a child tag invalidates a reviewed replacement and removal', async () => {
  await withDatabase(async (db) => {
    const [tag, another] = [id(18), id(19)];
    await db.query("insert into public.tags(id,household_id,name) values ($1,$3,'Test first tag'),($2,$3,'Test other tag')",
      [tag, another, household]);
    await asUser(db, bob, async () => save(db, await snapshot(db), parts));
    const emptyTags = await asUser(db, bob, () => snapshot(db));
    const childId = emptyTags.children[0].id;
    const siblingId = emptyTags.children[1].id;
    const proposed = parts.map((part, index) => ({ ...part, id: emptyTags.children[index].id }));

    await asUser(db, alice, () => db.query('select set_transaction_tags($1,$2)', [childId, [tag]]));
    const tagged = await snapshot(db);
    assert.notEqual(tagged.children[0].updated_at, emptyTags.children[0].updated_at);
    assert.equal(tagged.children[1].updated_at, emptyTags.children[1].updated_at);
    await asUser(db, bob, async () => {
      await assert.rejects(save(db, emptyTags, proposed), /split changed while you were editing/i);
      await assert.rejects(save(db, emptyTags, []), /split changed while you were editing/i);
      await assert.rejects(replace(db, proposed), /reopen this split/i);
      await assert.rejects(replace(db, []), /reopen this split/i);
    });
    assert.deepEqual(await rows(db, 'select tag_id from public.transaction_tags where transaction_id = $1', [childId]), [{ tag_id: tag }]);
    assert.deepEqual((await snapshot(db)).children, tagged.children);

    await asUser(db, alice, () => db.query('select bulk_tag_transactions($1,$2,true)', [tag, [childId]]));
    assert.deepEqual((await snapshot(db)).children, tagged.children);
    await asUser(db, alice, () => db.query('update public.transaction_tags set tag_id = $2 where transaction_id = $1', [childId, another]));
    const changedTag = await snapshot(db);
    await asUser(db, bob, () => assert.rejects(save(db, tagged, []), /split changed while you were editing/i));
    await asUser(db, alice, () => db.query('delete from public.tags where id = $1', [another]));
    await asUser(db, bob, () => assert.rejects(save(db, changedTag, []), /split changed while you were editing/i));
    assert.deepEqual(await rows(db, 'select tag_id from public.transaction_tags where transaction_id = $1', [childId]), []);
    assert.deepEqual((await snapshot(db)).children.map(({ id }) => id), [childId, siblingId]);

    await asUser(db, bob, async () => save(db, await snapshot(db), []));
    assert.deepEqual(await children(db), []);

    // A household tag can be removed by a member who cannot see the private
    // account carrying it. The cascade still invalidates the owner's review.
    await asUser(db, alice, async () => save(db, await snapshot(db, privateRoot), parts));
    const privateParts = await snapshot(db, privateRoot);
    await asUser(db, alice, () => db.query('select set_transaction_tags($1,$2)', [privateParts.children[0].id, [tag]]));
    const privateReview = await snapshot(db, privateRoot);
    await asUser(db, bob, () => db.query('delete from public.tags where id = $1', [tag]));
    await asUser(db, alice, () => assert.rejects(save(db, privateReview, []), /split changed while you were editing/i));
  });
});

test('stale memo and category edits survive, and a fresh edit preserves retained part identities and annotations', async () => {
  await withDatabase(async (db) => {
    const tag = id(18);
    await db.query("insert into public.tags(id,household_id,name) values ($1,$2,'Keep this tag')", [tag, household]);
    await asUser(db, bob, async () => save(db, await snapshot(db), parts));
    const reviewed = await snapshot(db);
    const childId = reviewed.children[0].id;
    await asUser(db, alice, async () => {
      await db.query(`
        update public.transactions set description = 'Shared category edit', notes = 'Saved in another tab', category_id = null,
          needs_review = true, is_hidden = true, category_overridden = true, review_overridden = true where id = $1
      `, [childId]);
      await db.query('select set_transaction_tags($1,$2)', [childId, [tag]]);
    });

    const choices = [{ ...parts[0], amount_cents: -6001, id: childId }, { ...parts[1], amount_cents: -4000, id: reviewed.children[1].id }];
    await asUser(db, bob, async () => {
      await assert.rejects(save(db, reviewed, choices), /split changed while you were editing/i);
      await assert.rejects(save(db, reviewed, []), /split changed while you were editing/i);
      const fresh = await snapshot(db);
      const updated = await save(db, fresh, choices.toReversed());
      assert.deepEqual(updated.map(({ id }) => id), [reviewed.children[1].id, childId]);
      const retained = updated[1];
      assert.equal(retained.split_position, 2);
      assert.equal(retained.amount_cents, -6001);
      assert.equal(retained.category_id, food);
      assert.equal(retained.description, 'Shared category edit');
      assert.equal(retained.notes, 'Saved in another tab');
      assert.equal(retained.category_overridden, true);
      assert.equal(retained.review_overridden, true);
      assert.equal(retained.needs_review, true);
      assert.equal(retained.is_hidden, true);
      assert.deepEqual(await rows(db, 'select tag_id from public.transaction_tags where transaction_id = $1', [childId]), [{ tag_id: tag }]);
    });
  });
});

test('posting, removal, account visibility and MFA each invalidate a previous split review', async () => {
  await withDatabase(async (db) => {
    await asUser(db, bob, async () => save(db, await snapshot(db), parts));
    const pending = await snapshot(db);
    await db.query('update public.transactions set is_pending = false where id = $1', [root]);
    await asUser(db, bob, () => assert.rejects(save(db, pending, []), /original transaction changed/i));
    assert.ok((await children(db)).every(({ is_pending }) => !is_pending));
    const posted = await snapshot(db);

    await db.query("insert into auth.mfa_factors values ($1, 'verified')", [bob]);
    await asUser(db, bob, async () => {
      await assert.rejects(save(db, posted, []), /verify your authenticator/i);
      await assert.rejects(replace(db, []), /verify your authenticator/i);
    });
    await db.query('delete from auth.mfa_factors where user_id = $1', [bob]);

    await asUser(db, alice, () => db.query("update public.accounts set visibility = 'private' where id = $1", [shared]));
    await asUser(db, bob, () => assert.rejects(save(db, posted, []), /original transaction not found/i));
    await asUser(db, stranger, () => assert.rejects(save(db, posted, []), /original transaction not found/i));
    await asUser(db, alice, () => assert.rejects(db.query("update public.accounts set visibility = 'family' where id = $1", [shared]),
      { code: '42501', message: /sharing is paused/i }));

    await asUser(db, alice, () => db.query('select soft_delete_transaction($1)', [root]));
    await asUser(db, alice, () => assert.rejects(save(db, posted, []), /original transaction not found/i));
    assert.ok((await children(db)).every(({ deleted_at }) => deleted_at !== null));
  });
});

test('a split edit cannot restore or delete an already removed child', async () => {
  await withDatabase(async (db) => {
    await asUser(db, bob, async () => save(db, await snapshot(db), parts));
    const originalReview = await snapshot(db);
    const removed = originalReview.children[0].id;
    await db.query("update public.transactions set deleted_at = now(), notes = 'Archived part' where id = $1", [removed]);
    await asUser(db, bob, () => assert.rejects(save(db, originalReview, []), /transaction changed|split changed/i));
    await asUser(db, bob, async () => {
      const current = await snapshot(db);
      assert.equal(current.children.length, 1);
      await assert.rejects(save(db, current, [{ ...parts[0], id: removed }, parts[1]]), /existing parts/i);
      await save(db, current, []);
    });
    const retained = await children(db);
    assert.equal(retained.length, 1);
    assert.equal(retained[0].id, removed);
    assert.ok(retained[0].deleted_at);
    assert.equal(retained[0].notes, 'Archived part');
    assert.equal((await rows(db, 'select has_splits from public.transactions where id = $1', [root]))[0].has_splits, false);
  });
});

test('migration invalidates a review made before an unversioned tag edit', async () => {
  await withDatabase(async (db, finishUpgrade) => {
    await asUser(db, bob, () => replace(db, parts));
    const stale = await asUser(db, bob, () => snapshot(db));
    const child = stale.children[0].id;
    const tag = id(18);
    await db.query("insert into public.tags(id,household_id,name) values ($1,$2,'Tag created before upgrade')", [tag, household]);
    await asUser(db, alice, () => db.query('select set_transaction_tags($1,$2)', [child, [tag]]));
    assert.deepEqual(await snapshot(db), stale);

    await db.exec('reset request.jwt.claim.sub');
    await db.exec(await readFile(new URL(revisionMigration, dir), 'utf8'));
    await asUser(db, bob, async () => {
      await assert.rejects(save(db, stale, []), /split changed while you were editing/i);
      assert.deepEqual(await rows(db, 'select tag_id from public.transaction_tags where transaction_id = $1', [child]), [{ tag_id: tag }]);
      await save(db, await snapshot(db), []);
    });
    await finishUpgrade();
    assert.deepEqual(await children(db), []);
  }, { deferRevisionMigration: true });
});

test('split writes enforce ownership scope, root state, and the atomic API', async () => {
  await withDatabase(async (db) => {
    await asUser(db, bob, async () => {
      await assert.rejects(replace(db, parts, privateRoot), /original transaction not found/i);
      const mismatched = await rows(db, `select id from public.transactions where id = '${malformedChild}'`);
      assert.deepEqual(mismatched, []);
    });
    await asUser(db, stranger, () => assert.rejects(replace(db, parts), /original transaction not found/i));
    await asUser(db, alice, async () => {
      await db.exec(`update public.transactions set category_id = '${transfer}' where id = '${root}'`);
      await assert.rejects(replace(db, parts), /transfers cannot be split/i);
      await db.exec(`update public.transactions set category_id = null where id = '${root}'`);
      await replace(db, parts);
      const [child] = await children(db);
      await assert.rejects(replace(db, parts, child.id), /original transaction not found/i);
      await assert.rejects(db.exec(`update public.transactions set amount_cents = -3 where id = '${child.id}'`), /edit the split/i);
      await assert.rejects(db.exec(`update public.transactions set amount_cents = -3 where id = '${root}'`), /remove the split/i);
      await assert.rejects(db.exec(`delete from public.transactions where parent_id = '${root}'`), /update or reopen Mintea/i);
      assert.equal((await children(db)).length, 2);
      await assert.rejects(db.exec(`insert into public.transactions (household_id, account_id, description, date, amount_cents, parent_id)
        values ('${household}', '${shared}', 'Direct child', '2026-12-20', -3, '${root}')`), /row-level security/i);
    });
  });
});
