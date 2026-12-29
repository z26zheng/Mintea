import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { scenario, rows, owner, member, outsider, home, otherHome } from './support/household.mjs';

const denied = (error) => error.code === '42501';
const changed = (error) => error.code === '40001';
const envelope = 'v1:' + 'a'.repeat(16) + ':' + 'b'.repeat(64);
const empty = { eligible: true, connectionId: null, refreshAfter: null };
const receiptMigration = '20261226130500_check_simplefin_import_receipt.sql';
const stopMigration = '20261227054000_stop_simplefin_activity.sql';
const paused = (error) => error.code === 'PT503';
const setActivity = (db, enabled) => db.query('select mintea_bridge.set_activity_enabled($1)', [enabled]);

test('SimpleFIN operator pause seals outstanding reads and reviews while keeping saved outcomes and cleanup', () =>
  scenario(async (db, installStop) => {
    const [session, connection, destination, savedRequest, unsavedRequest, sibling] = Array.from({ length: 6 }, () => randomUUID());
    const calendar = 'Etc/GMT+12';
    const scope = [owner, home, session, 'aal1'];
    const target = { name: 'Manual checking', owner_user_id: owner, household_id: home, visibility: 'private',
      type: 'depository', is_manual: true, plaid_item_id: null, plaid_account_id: null };
    const line = { line: 2, date: '2026-12-22', amount_cents: -550, description: 'Fixture purchase' };
    const posting = { ...line, posted: Date.parse('2026-12-22T14:00:00Z') / 1000, posting_digest: 'a'.repeat(64) };
    const secondLine = { ...line, amount_cents: -650, description: 'Fixture book' };
    const second = { ...posting, ...secondLine, posting_digest: 'b'.repeat(64) };

    await db.query("insert into auth.sessions values ($1,$2,'aal1'),($3,$4,'aal1')", [session, owner, sibling, member]);
    await db.query("insert into mintea_bridge.connections (owner_id,household_id,connection_id,envelope) values ($1,$2,$3,$4)",
      [owner, home, connection, envelope]);
    await db.query(`insert into accounts (id,household_id,owner_user_id,name,type,is_manual,visibility,currency)
      values ($1,$2,$3,'Manual checking','depository',true,'private','CAD')`, [destination, home, owner]);

    async function asRole(role, work) {
      await db.exec('set role ' + role);
      try { return await work(); } finally { await db.exec('reset role'); }
    }
    const action = (name, id = null, scopeForAction = scope, vault = null) => asRole('service_role', async () => (
      await rows(db, 'select public.simplefin_connection_action($1,$2,$3,$4,$5,$6,$7,null) as result',
        [name, ...scopeForAction, id, vault])
    )[0].result);
    const stage = (row) => asRole('service_role', async () => (
      await rows(db, 'select public.stage_simplefin_posting_reviews($1,$2,$3,$4,$5,$6,$7) as result',
        [...scope, connection, calendar, JSON.stringify([{ currency: 'CAD', source_digest: 'c'.repeat(64), postings: [row] }])])
    )[0].result.reviewIds[0]);
    const request = (review, display, id, approved = [2]) => asRole('authenticated', async () => (
      await rows(db, 'select * from public.import_reviewed_simplefin_statement($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',
        [destination, 'CAD', JSON.stringify([display]), owner, id, JSON.stringify(target), review, approved, [], [], []])
    )[0]);
    const receipt = (id) => asRole('authenticated', async () => (
      await rows(db, 'select public.check_simplefin_import_receipt($1,$2) as count', [home, id])
    )[0].count);
    const count = async () => (await rows(db, 'select count(*)::int as count from transactions where account_id = $1', [destination]))[0].count;
    async function reserve() {
      await db.query('update mintea_bridge.connections set refresh_after = null where connection_id = $1', [connection]);
      return action('read', connection);
    }
    await db.query("select set_config('request.jwt.claim.sub',$1,false), set_config('request.jwt.claims',$2,false)",
      [owner, JSON.stringify({ session_id: session, aal: 'aal1' })]);

    const savedReview = await stage(posting);
    assert.equal((await request(savedReview, line, savedRequest)).inserted_count, 1);
    const legacyReview = await stage(second);
    await installStop();
    assert.deepEqual(await action('status'), { eligible: false, connectionId: connection, refreshAfter: null });
    await assert.rejects(action('read', connection), paused);
    await assert.rejects(stage(second), paused);
    await assert.rejects(request(legacyReview, secondLine, unsavedRequest), paused);
    await assert.rejects(request(legacyReview, secondLine, unsavedRequest, null), paused);
    assert.equal(await receipt(savedRequest), 1);
    assert.equal((await request(savedReview, line, savedRequest)).inserted_count, 1);
    assert.equal(await count(), 1);

    await setActivity(db, true);
    await assert.rejects(request(legacyReview, secondLine, unsavedRequest), changed);
    await assert.rejects(stage(second), changed);
    await reserve();
    const review = await stage(second);
    assert.deepEqual((await request(review, secondLine, unsavedRequest, null)).new_lines, [2]);
    const memberScope = [member, home, sibling, 'aal1'];
    const claim = await action('begin', null, memberScope);
    await setActivity(db, false);
    await assert.rejects(request(review, secondLine, unsavedRequest), paused);
    await assert.rejects(stage(second), paused);
    assert.equal((await action('status', null, memberScope)).claimState, 'pending');
    assert.equal((await action('finish', claim.connectionId, memberScope, envelope)).eligible, false);
    assert.equal((await action('forget', claim.connectionId, memberScope)).connectionId, null);

    await setActivity(db, true);
    await assert.rejects(request(review, secondLine, unsavedRequest), changed);
    await assert.rejects(stage(second), changed, 'a read begun before the pause cannot stage after it');
    await reserve();
    const fresh = await stage(second);
    await setActivity(db, true);
    assert.equal((await request(fresh, secondLine, unsavedRequest)).inserted_count, 1);
    await setActivity(db, false);
    assert.equal(await receipt(unsavedRequest), 1);
    assert.equal((await action('forget', connection)).connectionId, null);
    assert.equal(await receipt(unsavedRequest), 1);
    assert.equal(await count(), 2);
  }, { deferFrom: stopMigration }));

test('SimpleFIN checks a live owner, serializes provider requests, and removes access with membership', () =>
  scenario(async (db) => {
    const session = randomUUID();
    const sibling = randomUUID();
    await db.query("insert into auth.sessions values ($1,$2,'aal1'), ($3,$4,'aal1')", [session, owner, sibling, member]);
    async function asRole(role, run) {
      await db.exec('set role ' + role);
      try { return await run(); } finally { await db.exec('reset role'); }
    }
    const call = (action, { actor = owner, family = home, device = session, assurance = 'aal1',
      id = null, vault = null, zone = null, role = 'service_role' } = {}) => asRole(role, async () => (
      await rows(db, 'select public.simplefin_connection_action($1,$2,$3,$4,$5,$6,$7,$8) as answer',
        [action, actor, family, device, assurance, id, vault, zone]))[0].answer);
    for (const role of ['anon', 'authenticated', 'service_role']) {
      await assert.rejects(asRole(role, () => db.exec('select * from mintea_bridge.connections')), denied);
      await assert.rejects(asRole(role, () => setActivity(db, true)), denied);
      if (role !== 'service_role') await assert.rejects(call('status', { role }), denied);
    }
    assert.deepEqual(await call('status'), { ...empty, eligible: false });
    await assert.rejects(call('begin'), paused);
    await setActivity(db, true);
    assert.deepEqual(await call('status'), empty);
    for (const mismatch of [{ device: sibling }, { device: randomUUID() }, { family: otherHome },
      { actor: outsider }, { actor: member }, { assurance: 'aal2' }]) {
      await assert.rejects(call('begin', mismatch), denied);
    }
    const { connectionId: expired } = await call('begin');
    await assert.rejects(call('begin'), changed);
    assert.deepEqual(await call('status'), { ...empty, claimState: 'pending' });
    assert.deepEqual(await call('status', { actor: member, device: sibling }), empty);
    await db.exec("update mintea_bridge.connections set claiming_until = now() - interval '1 second'");
    await assert.rejects(call('finish', { id: expired, vault: envelope }), changed);
    assert.deepEqual(await call('status'), { ...empty, claimState: 'unconfirmed' });
    const { connectionId: id } = await call('begin');
    assert.notEqual(id, expired);
    await assert.rejects(call('finish', { id: expired, vault: envelope }), changed);
    await assert.rejects(call('finish', { id, vault: 'unsealed' }), (error) => error.code === '23514');
    const linked = { ...empty, connectionId: id };
    assert.deepEqual(await call('finish', { id, vault: envelope }), linked);
    await assert.rejects(call('finish', { id, vault: envelope }), changed);
    await assert.rejects(call('begin'), changed);
    assert.deepEqual(await call('status'), linked);
    assert.deepEqual(await call('status', { actor: member, device: sibling }), empty);
    for (const action of ['forget','read']) {
      await assert.rejects(call(action, { actor: member, device: sibling, id }), changed);
    }
    const { calendar, envelope: sealed } = await call('read', { id });
    assert.equal(calendar, 'Etc/GMT+12');
    assert.equal(sealed, envelope);
    await assert.rejects(call('read', { id }), (error) => error.code === '54000');
    const limited = await call('status');
    assert.deepEqual({ ...limited, refreshAfter: null }, linked);
    assert.ok(Number.isFinite(Date.parse(limited.refreshAfter)));
    assert.deepEqual(await call('verify', { id, zone: calendar }), limited);
    await assert.rejects(call('verify', { id, zone: 'UTC' }), changed);
    await db.query("insert into auth.mfa_factors values ($1,'verified')", [owner]);
    await assert.rejects(call('verify', { id, zone: calendar }), denied);
    await db.query("update auth.sessions set aal = 'aal2' where id=$1", [session]);
    await assert.rejects(call('forget', { id }), denied);
    assert.deepEqual(await call('forget', { id, assurance: 'aal2' }), empty);
    await assert.rejects(call('verify', { id, zone: calendar, assurance: 'aal2' }), changed);
    await db.exec('delete from auth.mfa_factors');
    const next = (await call('begin')).connectionId;
    await call('finish', { id: next, vault: envelope });
    await assert.rejects(call('forget', { id }), changed);
    await db.query('delete from auth.sessions where id=$1', [session]);
    await assert.rejects(call('read', { id: next }), denied);
    const count = async () => (await rows(db, 'select count(*)::int as n from mintea_bridge.connections'))[0].n;
    assert.equal(await count(), 1);
    for (const statement of [
      'delete from public.household_members where user_id=$1',
      'delete from public.profiles where id=$1',
    ]) {
      await db.exec('begin');
      try {
        await db.query(statement, [owner]);
        assert.equal(await count(), 0);
      } finally {
        await db.exec('rollback');
      }
    }
    await db.query('update public.profiles set household_id=$2 where id=$1', [owner, otherHome]);
    assert.equal(await count(), 0);
    assert.equal((await rows(db, 'select count(*)::int as n from public.transactions'))[0].n, 0);
  }));

test('SimpleFIN posts each verified source identity once while preserving edits, deletions, and reviewed ambiguity', () =>
  scenario(async (db, installReceiptCheck) => {
    const [session, secondSession, memberSession, connection, firstDestination, secondDestination] =
      Array.from({ length: 6 }, () => randomUUID());
    await db.query("insert into auth.sessions values ($1,$4,'aal1'),($2,$4,'aal1'),($3,$5,'aal1')",
      [session, secondSession, memberSession, owner, member]);
    await db.query(`insert into mintea_bridge.connections(owner_id,household_id,connection_id,envelope,refresh_after)
      values ($1,$2,$3,$4,now() + interval '1 hour')`, [owner, home, connection, envelope]);
    await db.query(`insert into accounts(id,household_id,owner_user_id,name,type,is_manual,visibility,currency)
      values ($1,$3,$4,'First manual account','depository',true,'private','CAD'),
        ($2,$3,$4,'Second manual account','depository',true,'private','CAD')`, [firstDestination, secondDestination, home, owner]);
    const destination = (id) => ({ name: id === firstDestination ? 'First manual account' : 'Second manual account',
      owner_user_id: owner, household_id: home, visibility: 'private', type: 'depository', is_manual: true,
      plaid_item_id: null, plaid_account_id: null });
    const digest = (n) => String(n).padStart(64, '0');
    const first = { posting_digest: digest(1), date: '2026-12-22', amount_cents: -850, description: 'Coffee' };
    const second = { ...first, posting_digest: digest(2) };
    const third = { ...first, posting_digest: digest(3) };
    const display = (postings) => postings.map(({ date, amount_cents, description }, index) =>
      ({ date, amount_cents, description, line: index + 2 }));

    async function asRole(role, work, { actor = owner, device = session, assurance = 'aal1' } = {}) {
      await db.query(`select set_config('request.jwt.claim.sub',$1,false), set_config('request.jwt.claims',$2,false)`,
        [actor, JSON.stringify({ session_id: device, aal: assurance })]);
      await db.exec('set role ' + role);
      try { return await work(); } finally { await db.exec('reset role'); }
    }
    const stage = async (rowsToStage, role = 'service_role', zone = 'Etc/GMT+12') => {
      await db.query('update mintea_bridge.connections set refresh_after = null where connection_id = $1', [connection]);
      await asRole('service_role', () => db.query('select public.simplefin_connection_action($1,$2,$3,$4,$5,$6,null,null)',
        ['read', owner, home, session, 'aal1', connection]));
      return asRole(role, async () => {
        // Fixture dates use UTC minus twelve hours. 01:00 UTC the following
        // day is still the original local date when the owner first imports it.
        const postings = rowsToStage.map(row => ({ posted: Date.parse(row.date) / 1000 + 25 * 3600, ...row }));
        const [{ status }] = await rows(db, 'select public.stage_simplefin_posting_reviews($1,$2,$3,$4,$5,$6,$7) as status',
          [owner, home, session, 'aal1', connection, zone, JSON.stringify([{ currency: 'CAD', source_digest: digest(20), postings }])]);
        return status.reviewIds[0];
      });
    };
    const request = (review, postings, options = {}) => asRole(options.role ?? 'authenticated', async () => {
      const target = options.target ?? firstDestination;
      return (await rows(db, `select * from public.import_reviewed_simplefin_statement($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [target, 'CAD', JSON.stringify(options.display ?? display(postings)), options.actor ?? owner, options.id ?? randomUUID(),
          JSON.stringify(destination(target)), review, options.approved ?? null, options.possible ?? null,
          options.overrides ?? null, options.approved ? [] : null, options.previous ?? null]))[0];
    }, options);
    const checkReceipt = (id, options = {}) => asRole(options.role ?? 'authenticated', async () => (
      await rows(db, 'select public.check_simplefin_import_receipt($1,$2) as count', [options.family ?? home, id])
    )[0].count, options);

    await assert.rejects(stage([first], 'authenticated'), denied);
    for (const posted of [undefined, 0, '1797987600', Date.parse('2026-12-26') / 1000]) {
      await assert.rejects(stage([{ ...first, posted }]), (error) => error.code === '22023');
    }
    const firstReview = await stage([first]);
    assert.deepEqual((await rows(db, `select column_name from information_schema.columns
      where table_schema = 'mintea_bridge' and table_name = 'review_postings' order by ordinal_position`))
      .map(({ column_name }) => column_name), ['review_id', 'line', 'posting_digest', 'fact_digest', 'display_digest']);
    await assert.rejects(request(firstReview, [first], { device: secondSession }), changed);
    await assert.rejects(request(firstReview, [first], { actor: member }), changed);
    await assert.rejects(request(firstReview, [first], { role: 'service_role' }), denied);
    await assert.rejects(request(firstReview, [first], { display: [{ ...display([first])[0], amount_cents: -800 }] }), changed);

    const approval = { id: randomUUID(), approved: [2], possible: [], overrides: [] };
    assert.deepEqual((await request(firstReview, [first])).new_lines, [2]);
    assert.equal((await request(firstReview, [first], approval)).inserted_count, 1);
    await installReceiptCheck(async (path) => {
      if (path === stopMigration) await setActivity(db, true);
    });
    assert.equal(await checkReceipt(approval.id), null, 'an older receipt has no verified visibility stamp');
    const utcDisplay = { ...first, posted: Date.parse('2026-12-23T01:00:00Z') / 1000, date: '2026-12-23' };
    await db.query("update households set timezone = 'UTC' where id=$1", [home]);
    const utcReview = await stage([utcDisplay], 'service_role', 'UTC');
    const timezoneOnly = await request(utcReview, [utcDisplay]);
    assert.deepEqual(timezoneOnly.exact_match_lines, [2], 'a new reporting day is not a provider correction');
    assert.deepEqual(timezoneOnly.changed_posting_lines, []);
    await assert.rejects(request(utcReview, [first]), changed, 'a receipt does not authorize a different display date');
    const bankChange = { ...utcDisplay, posted: utcDisplay.posted + 3600 };
    const bankReview = await stage([bankChange], 'service_role', 'UTC');
    assert.deepEqual((await request(bankReview, [bankChange])).changed_posting_lines, [2],
      'a revised provider time is flagged even within the same local day');
    await db.query("update households set timezone = 'Etc/GMT+12' where id=$1", [home]);
    const rekeyed = await stage([second]);
    assert.deepEqual((await request(rekeyed, [second])).possible_match_lines, [2], 'an absent old identity still supplies fuzzy evidence');
    const nextReview = await stage([first, second]);
    assert.equal((await request(firstReview, [first], approval)).inserted_count, 1, 'accepted receipt survived the retired review');
    await assert.rejects(request(firstReview, [first], { ...approval, target: secondDestination }), changed);
    const next = await request(nextReview, [first, second]);
    assert.deepEqual(next.exact_match_lines, [2]);
    assert.deepEqual(next.new_lines, [3]);
    assert.deepEqual(next.possible_match_lines, []);
    const newApproval = { id: randomUUID(), approved: [3], possible: [], overrides: [] };
    assert.equal(await checkReceipt(newApproval.id), null);
    assert.equal((await request(nextReview, [first, second], newApproval)).inserted_count, 1);
    assert.equal(await checkReceipt(newApproval.id), 1);
    assert.equal(await checkReceipt(newApproval.id, { family: otherHome }), null);
    assert.equal(await checkReceipt(newApproval.id, { device: secondSession }), null);
    assert.equal(await checkReceipt(newApproval.id, { actor: member, device: memberSession }), null);
    assert.equal(await checkReceipt(null), null);
    await assert.rejects(checkReceipt(newApproval.id, { role: 'anon' }), denied);
    await assert.rejects(checkReceipt(newApproval.id, { role: 'service_role' }), denied);
    const differentDestination = await request(nextReview, [first, second], { target: secondDestination });
    assert.deepEqual(differentDestination.exact_match_lines, [2, 3]);
    assert.deepEqual(differentDestination.new_lines, []);

    await db.query(`update transactions set amount_cents = -800, date = date '2026-12-24'
      where id in (select transaction_id from mintea_bridge.posting_receipts where posting_digest = decode($1,'hex'))`, [first.posting_digest]);
    await db.query(`delete from transactions
      where id in (select transaction_id from mintea_bridge.posting_receipts where posting_digest = decode($1,'hex'))`, [second.posting_digest]);
    const unchanged = await stage([first, second]);
    assert.deepEqual((await request(unchanged, [first, second])).exact_match_lines, [2, 3]);
    assert.equal(await checkReceipt(newApproval.id), 1, 'a removed ledger row does not undo the committed outcome');

    await db.query(`insert into transactions (household_id,account_id,date,amount_cents,currency,description)
      values ($1,$2,'2026-12-22',-850,'CAD','Coffee')`, [home, firstDestination]);
    const updatedFirst = { ...first, amount_cents: -900 };
    const updated = await stage([updatedFirst, second, third]);
    const preview = await request(updated, [updatedFirst, second, third]);
    assert.deepEqual(preview.changed_posting_lines, [2]);
    assert.deepEqual(preview.exact_match_lines, [3]);
    assert.deepEqual(preview.possible_match_lines, [4], 'known rows cannot use the separate untracked fuzzy candidate');
    assert.equal((await request(updated, [updatedFirst, second, third], { approved: [2], possible: [4], overrides: [2] })).preview_changed, true);
    await db.query("update mintea_bridge.posting_reviews set expires_at = now() - interval '1 minute' where id=$1", [updated]);
    await assert.rejects(request(updated, [updatedFirst, second, third]), changed);
    assert.deepEqual(await rows(db, `select amount_cents::integer as cents from transactions where account_id=$1 order by amount_cents`,
      [firstDestination]), [{ cents: -850 }, { cents: -800 }]);

    const before = { ...first, posting_digest: digest(4), date: '2026-12-21' };
    const same = { ...first, posting_digest: digest(5) };
    const after = { ...first, posting_digest: digest(6), date: '2026-12-23' };
    const target = { target: secondDestination };
    const previewAtSecondDestination = async (postings) => request(await stage(postings), postings, target);
    const addLedgerCoffee = (description, { date = '2026-12-22', id = randomUUID() } = {}) => db.query(`insert into transactions
      (id,household_id,account_id,date,amount_cents,currency,description)
      values ($1,$2,$3,$4,-850,'CAD',$5)`, [id, home, secondDestination, date, description]);
    await addLedgerCoffee('Coffee', { id: '0017feed-0000-4000-8000-000000000001' });
    const sameDay = await previewAtSecondDestination([after, same, before]);
    assert.deepEqual(sameDay.possible_match_lines, [3], 'the same-day occurrence takes priority');
    assert.deepEqual(sameDay.new_lines, [2, 4]);
    const bakery = { ...same, description: 'Bakery' };
    const competing = await previewAtSecondDestination([bakery, after]);
    assert.deepEqual(competing.possible_match_lines, [3], 'the adjacent Coffee is stronger than an unrelated charge for the same amount');
    assert.deepEqual(competing.new_lines, [2]);
    assert.deepEqual((await previewAtSecondDestination([after, bakery])).possible_match_lines, [2],
      'the stronger payee match does not depend on incoming order');
    assert.deepEqual((await previewAtSecondDestination([bakery])).possible_match_lines, [2],
      'the amount on the same day is still evidence when there is no better payee match');
    const adjacent = await previewAtSecondDestination([after, before]);
    assert.deepEqual(adjacent.possible_match_lines, [3], 'the earliest adjacent date takes priority');
    assert.deepEqual(adjacent.new_lines, [2]);

    await db.query(`update transactions set description='Cafe Patio', original_description='Coffee' where account_id=$1`,
      [secondDestination]);
    const renamedAfter = { ...after, description: 'Cafe Patio' };
    const renamedBefore = { ...before, description: 'Cafe Patio' };
    const sameOriginal = { ...same, description: 'Coffee!' };
    assert.deepEqual((await previewAtSecondDestination([after, sameOriginal])).possible_match_lines, [3],
      'punctuation on the original payee keeps same-day priority after a local rename');
    assert.deepEqual((await previewAtSecondDestination([renamedAfter, before])).possible_match_lines, [3],
      'the original payee can claim a renamed ledger row');
    assert.deepEqual((await previewAtSecondDestination([after, renamedBefore])).possible_match_lines, [3],
      'the current payee can claim the same row only once');

    await addLedgerCoffee('Coffee', { id: '0017feed-0000-4000-8000-000000000002' });
    assert.deepEqual((await previewAtSecondDestination([renamedAfter, before])).possible_match_lines, [2, 3],
      'Coffee can move to the plain ledger row so the later payee can match the renamed row');
    const repeatBefore = { ...before, posting_digest: digest(7) };
    const bakeryRepeat = { ...bakery, posting_digest: digest(8) };
    const withSpare = await previewAtSecondDestination([bakery, renamedAfter, bakeryRepeat]);
    assert.deepEqual(withSpare.possible_match_lines, [2, 3], 'one adjacent payee and one remaining same-day occurrence');
    assert.deepEqual(withSpare.new_lines, [4]);
    const multiple = await previewAtSecondDestination([renamedAfter, before, repeatBefore]);
    assert.deepEqual(multiple.possible_match_lines, [3, 4], 'two ledger occurrences can explain exactly two incoming rows');
    assert.deepEqual(multiple.new_lines, [2]);

    await db.query(`delete from transactions where account_id=$1 and description='Coffee'`, [secondDestination]);
    await addLedgerCoffee('Coffee', { date: '2026-12-20' });
    assert.deepEqual((await previewAtSecondDestination([after, before])).possible_match_lines, [2, 3],
      'the earliest eligible ledger date leaves the later ledger row for the next incoming date');

    await db.query('delete from mintea_bridge.connections where connection_id = $1', [connection]);
    assert.equal(await checkReceipt(newApproval.id), 1, 'a confirmed count survives forgetting Bridge access');
    await db.query("update accounts set name = 'Renamed manual account' where id = $1", [firstDestination]);
    assert.equal(await checkReceipt(newApproval.id), 1);
    await db.query("update accounts set visibility = 'family' where id = $1", [firstDestination]);
    assert.equal(await checkReceipt(newApproval.id), null);
    await db.query("update accounts set visibility = 'private', is_hidden = true where id = $1", [firstDestination]);
    assert.equal(await checkReceipt(newApproval.id), null);
    await db.query("update accounts set is_hidden = false where id = $1", [firstDestination]);
    assert.equal(await checkReceipt(newApproval.id), 1);

    await db.exec('alter table auth.sessions add column not_after timestamptz');
    await db.query("update auth.sessions set not_after = clock_timestamp() - interval '1 second' where id = $1", [session]);
    assert.equal(await checkReceipt(newApproval.id), null);
    await db.query("update auth.sessions set not_after = null, aal = 'aal2' where id = $1", [session]);
    await db.query("insert into auth.mfa_factors values ($1,'verified')", [owner]);
    assert.equal(await checkReceipt(newApproval.id), null);
    assert.equal(await checkReceipt(newApproval.id, { assurance: 'aal2' }), 1);

    await db.query('update accounts set deleted_at = clock_timestamp() where id = $1', [firstDestination]);
    assert.equal(await checkReceipt(newApproval.id, { assurance: 'aal2' }), null);
    await db.query('update accounts set deleted_at = null where id = $1', [firstDestination]);
    assert.equal(await checkReceipt(newApproval.id, { assurance: 'aal2' }), 1);
    await db.query('update household_members set membership_token = gen_random_uuid() where household_id = $1 and user_id = $2', [home, owner]);
    assert.equal(await checkReceipt(newApproval.id, { assurance: 'aal2' }), null);
  }, { deferFrom: receiptMigration }));

test('SimpleFIN defers matching holds on the reader’s linked cards and rechecks settlement before saving', () =>
  scenario(async (db) => {
    const [session, connection, destination, linkedAccount, otherCard, checking, item, otherItem] =
      Array.from({ length: 8 }, () => randomUUID());
    await db.query("insert into auth.sessions values ($1,$2,'aal1')", [session, owner]);
    await db.query(`insert into mintea_bridge.connections(owner_id,household_id,connection_id,envelope)
      values ($1,$2,$3,$4)`, [owner, home, connection, envelope]);
    await setActivity(db, true);
    await db.query(`insert into plaid_items(id,household_id,owner_user_id,plaid_item_id,plaid_institution_id)
      values ($1,$3,$4,'our-item','fixture-bank'),($2,$3,$5,'other-item','fixture-bank')`,
    [item, otherItem, home, owner, member]);
    await db.query(`insert into accounts(id,household_id,owner_user_id,name,type,is_manual,visibility,currency,plaid_item_id,plaid_account_id)
      values ($1,$4,$5,'Manual card','credit',true,'private','CAD',null,null),
        ($2,$4,$5,'Linked card','credit',false,'private','CAD',$7,'linked-card'),
        ($3,$4,$6,'Member card','credit',false,'private','CAD',$8,'member-card'),
        ($9,$4,$5,'Linked checking','depository',false,'private','CAD',$7,'linked-checking')`,
    [destination, linkedAccount, otherCard, home, owner, member, item, otherItem, checking]);
    const date = '2026-12-22';
    const batch = [
      { line: 2, date, amount_cents: -4317, description: 'Corner store ••••' },
      { line: 3, date, amount_cents: -4317, description: 'Bakery' },
      { line: 4, date, amount_cents: -4200, description: 'Dinner' },
      { line: 5, date, amount_cents: -6000, description: 'Hardware' },
      { line: 6, date, amount_cents: -2200, description: 'Newsstand' },
      { line: 7, date, amount_cents: -500, description: 'Pharmacy' },
      { line: 8, date, amount_cents: -9000, description: 'Dinner' },
      { line: 9, date, amount_cents: -1500, description: 'Bookshop' },
    ];
    const legacyBatch = [
      { line: 10, date, amount_cents: -1010, description: 'Fixture studio' },
      { line: 11, date, amount_cents: -1110, description: 'Fixture grocer' },
      { line: 12, date, amount_cents: -1210, description: 'Fixture cafe' },
      { line: 13, date, amount_cents: -1310, description: 'Fixture theatre' },
      { line: 14, date, amount_cents: -1410, description: 'Fixture clinic' },
    ];
    const postedBatch = [
      { line: 15, date, amount_cents: -1510, description: 'Fixture bookstore' },
      { line: 16, date, amount_cents: -1610, description: 'Fixture stationer' },
      { line: 17, date, amount_cents: -1710, description: 'Fixture transit' },
    ];
    const destinationFacts = { name: 'Manual card', owner_user_id: owner, household_id: home,
      visibility: 'private', type: 'credit', is_manual: true, plaid_item_id: null, plaid_account_id: null };
    await db.query(`select set_config('request.jwt.claim.sub',$1,false), set_config('request.jwt.claims',$2,false)`,
      [owner, JSON.stringify({ session_id: session, aal: 'aal1' })]);
    async function asRole(role, work) {
      await db.exec('set role ' + role);
      try { return await work(); } finally { await db.exec('reset role'); }
    }
    const review = await asRole('service_role', async () => {
      await db.query('select public.simplefin_connection_action($1,$2,$3,$4,$5,$6,null,null)',
        ['read', owner, home, session, 'aal1', connection]);
      const postings = [...batch, ...legacyBatch, ...postedBatch].map((row) => ({ ...row, posted: Date.parse(row.date) / 1000 + 25 * 3600,
        posting_digest: String(row.line).padStart(64, '0') }));
      const [{ status }] = await rows(db, 'select public.stage_simplefin_posting_reviews($1,$2,$3,$4,$5,$6,$7) as status',
        [owner, home, session, 'aal1', connection, 'Etc/GMT+12',
          JSON.stringify([{ currency: 'CAD', source_digest: 'a'.repeat(64), postings }])]);
      return status.reviewIds[0];
    });
    const request = (approved = null, pending = null, possible = null,
      { id = randomUUID(), display = batch, overrides = approved ? [] : null } = {}) => asRole('authenticated', async () => (
      await rows(db, 'select * from public.import_reviewed_simplefin_statement($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',
        [destination, 'CAD', JSON.stringify(display), owner, id, JSON.stringify(destinationFacts), review,
          approved, possible, overrides, pending]))[0]);
    await db.query(`insert into transactions (household_id,account_id,date,amount_cents,currency,description)
      values ($1,$2,$3,-1500,'CAD','Unrelated market')`, [home, destination, date]);
    assert.deepEqual((await request()).new_lines, [2, 3, 4, 5, 6, 7, 8]);
    const pendingCorner = {
      operation: 'added', plaid_transaction_id: 'corner-hold', plaid_account_id: 'linked-card',
      date: '2026-12-20', authorized_date: '2026-12-21', amount_cents: -4317, currency: 'CAD',
      original_description: 'CORNER STORE 123456789', merchant_name: 'Corner Store', is_pending: true,
    };
    await db.query('select * from public.apply_plaid_transaction_sync($1,$2,null,$3,now(),$4,$5,$6)',
      [item, home, 'holds-cursor', '[]', JSON.stringify([pendingCorner]), []]);
    const [{ id: cornerHold }] = await rows(db, 'select id from transactions where account_id=$1 and plaid_transaction_id=$2',
      [linkedAccount, pendingCorner.plaid_transaction_id]);
    await db.query(`insert into transactions
      (household_id,account_id,date,authorized_date,amount_cents,currency,description,is_pending,plaid_transaction_id,deleted_at,plaid_pending_removed_at)
      values ($1,$2,$4::date - 1,$4::date - 1,-3500,'CAD','Dinner',true,'dinner-hold',null,null),
        ($1,$2,$4,$4,-6000,'CAD','Hardware',true,'removed-hold',now() - interval '1 day',now() - interval '1 day'),
        ($1,$2,$4,$4,-2200,'CAD','Newsstand',true,'expired-hold',now() - interval '8 days',now() - interval '8 days'),
        ($1,$3,$4,$4,-500,'CAD','Pharmacy',true,'member-hold',null,null),
        ($1,$5,$4,$4,-4317,'CAD','Bakery',true,'checking-hold',null,null)`, [home, linkedAccount, otherCard, date, checking]);
    const settlementReview = { id: randomUUID() };
    const heldPreview = await request(null, null, null, settlementReview);
    assert.deepEqual(heldPreview.pending_match_lines, [2, 4, 5]);
    assert.deepEqual(heldPreview.new_lines, [3, 6, 7, 8]);
    assert.equal(heldPreview.inserted_count, 0);
    const stale = await request([2, 3, 4, 5, 6, 7, 8], [], [9]);
    assert.equal(stale.preview_changed, true);
    assert.equal(stale.inserted_count, 0);
    assert.deepEqual(stale.pending_match_lines, [2, 4, 5]);
    assert.deepEqual(stale.new_lines, [3, 6, 7, 8],
      'unrelated payees, expired holds, another member’s holds and large amounts remain importable');
    assert.deepEqual(Object.keys(stale.pending_match_deadlines), ['5']);
    await db.query(`update transactions set date = '2026-12-10', date_overridden = true,
      amount_cents = -4318, amount_overridden = true where id = $1`, [cornerHold]);
    await db.query(`update transactions set amount_cents = -6001, amount_overridden = true
      where account_id = $1 and plaid_transaction_id = 'removed-hold'`, [linkedAccount]);
    const edited = await request();
    assert.deepEqual(edited.pending_match_lines, [2, 4, 5]);
    assert.deepEqual(edited.new_lines, [3, 6, 7, 8]);
    const invalidApproval = await request([2, 3, 6, 7, 8], [4, 5], [9]);
    assert.equal(invalidApproval.preview_changed, true);
    assert.equal(invalidApproval.inserted_count, 0);
    await db.query('select * from public.apply_plaid_transaction_sync($1,$2,$3,$4,now(),$5,$6,$7)',
      [item, home, 'holds-cursor', 'replay-cursor', '[]', JSON.stringify([{ ...pendingCorner, amount_cents: -9000 }]), []]);
    assert.deepEqual((await request()).pending_match_lines, [2, 4, 5], 'a repeated add cannot replace bank hold evidence');
    assert.deepEqual(await rows(db, 'select amount_cents::int, date::text from transactions where id=$1', [cornerHold]),
      [{ amount_cents: -4318, date: '2026-12-10' }]);

    // A zero authorization supersedes the old amount without changing the
    // reader's ledger override or allowing an old replay to restore the hold.
    await db.query('select * from public.apply_plaid_transaction_sync($1,$2,$3,$4,now(),$5,$6,$7)',
      [item, home, 'replay-cursor', 'zero-cursor', '[]', JSON.stringify([{ ...pendingCorner, operation: 'modified', amount_cents: 0 }]), []]);
    assert.deepEqual((await request()).pending_match_lines, [4, 5]);
    assert.deepEqual(await rows(db, 'select amount_cents::int, date::text from transactions where id=$1', [cornerHold]),
      [{ amount_cents: -4318, date: '2026-12-10' }]);
    await db.query('select * from public.apply_plaid_transaction_sync($1,$2,$3,$4,now(),$5,$6,$7)',
      [item, home, 'zero-cursor', 'nonzero-cursor', '[]', JSON.stringify([{ ...pendingCorner, operation: 'modified' }]), []]);
    assert.deepEqual((await request()).pending_match_lines, [2, 4, 5]);

    // Holds written before the observation migration may have an edited date
    // and amount. Only the original authorization day is usable here.
    await db.query(`insert into transactions (household_id,account_id,date,authorized_date,amount_cents,currency,
      description,is_pending,plaid_transaction_id,date_overridden,amount_overridden)
      values ($1,$2,$3,null,-1010,'CAD','Fixture studio',true,'legacy-both-no-day',true,true),
        ($1,$2,$3,null,-1110,'CAD','Fixture grocer',true,'legacy-date-no-day',true,false),
        ($1,$2,$3::date - 15,$3,-1199,'CAD','Fixture cafe',true,'legacy-both-known-day',true,true),
        ($1,$2,$3::date - 15,$3::date - 1,-1310,'CAD','Fixture theatre',true,'legacy-date-known-day',true,false),
        ($1,$2,$3,$3::date - 2,-1410,'CAD','Fixture clinic',true,'legacy-both-other-day',true,true)`, [home, linkedAccount, date]);
    const legacy = await request(null, null, null, { display: legacyBatch });
    assert.deepEqual(legacy.pending_match_lines, [12, 13]);
    assert.deepEqual(legacy.new_lines, [10, 11, 14]);

    await db.query(`insert into transactions (household_id,account_id,date,amount_cents,currency,
      description,is_pending,plaid_transaction_id,amount_overridden)
      values ($1,$2,$4,-1510,'CAD','Fixture bookstore',false,'posted-edited-no-facts',true),
        ($1,$2,$4,-1610,'CAD','Fixture stationer',false,'posted-original',false),
        ($1,$3,$4,-1710,'CAD','Fixture transit',false,'posted-from-checking',false)`, [home, linkedAccount, checking, date]);
    const posted = await request(null, null, null, { display: postedBatch });
    assert.deepEqual(posted.new_lines, [15], 'an edited amount without a bank observation cannot establish a match');
    assert.deepEqual(posted.possible_match_lines, [16, 17], 'settled comparisons still include original amounts and other account types');

    await db.query('select * from public.apply_plaid_transaction_sync($1,$2,$3,$4,now(),$5,$6,$7)',
      [item, home, 'nonzero-cursor', 'settled-cursor', '[]', JSON.stringify([{
        operation: 'added', plaid_transaction_id: 'corner-posting', pending_transaction_id: 'corner-hold',
        plaid_account_id: 'linked-card', date: '2026-12-24', authorized_date: '2026-12-20', amount_cents: -4317,
        currency: 'CAD', original_description: 'CORNER STORE 123456789', merchant_name: 'Corner Store', is_pending: false,
      }]), []]);
    const afterSettlement = await request([3, 6, 7, 8], [2, 4, 5], [9], settlementReview);
    assert.equal(afterSettlement.preview_changed, true);
    assert.equal(afterSettlement.inserted_count, 0);
    assert.deepEqual(afterSettlement.possible_match_lines, [2, 9]);
    assert.deepEqual(afterSettlement.pending_match_lines, [4, 5]);
    assert.deepEqual(await rows(db, 'select transaction_id from mintea_bank.pending_transaction_observations where transaction_id=$1',
      [cornerHold]), []);
    for (const role of ['anon', 'authenticated', 'service_role']) {
      await assert.rejects(asRole(role, () => db.exec('select * from mintea_bank.pending_transaction_observations')), denied);
    }
    const approved = await request([2, 3, 6, 7, 8], [4, 5], [2, 9], { ...settlementReview, overrides: [2] });
    assert.equal(approved.preview_changed, false);
    assert.equal(approved.inserted_count, 5, 'approving a changed preview uses the evidence returned on the same request');
    assert.deepEqual(await rows(db, `select id,account_id,is_pending,date::text,amount_cents::int
      from transactions where plaid_transaction_id=$1`, ['corner-posting']),
    [{ id: cornerHold, account_id: linkedAccount, is_pending: false, date: '2026-12-10', amount_cents: -4318 }]);
    assert.deepEqual(await rows(db, 'select description from transactions where account_id=$1 order by description', [destination]),
      [{ description: 'Bakery' }, { description: 'Corner store ••••' }, { description: 'Dinner' }, { description: 'Newsstand' }, { description: 'Pharmacy' },
        { description: 'Unrelated market' }]);

    const race = { id: randomUUID(), display: batch.slice(-1), overrides: [9] };
    assert.deepEqual((await request(null, null, null, race)).possible_match_lines, [9]);
    await db.query('select * from public.apply_plaid_transaction_sync($1,$2,$3,$4,now(),$5,$6,$7)',
      [item, home, 'settled-cursor', 'bookshop-cursor', '[]', JSON.stringify([{
        operation: 'added', plaid_transaction_id: 'bookshop-posting', plaid_account_id: 'linked-card',
        date, authorized_date: date, amount_cents: -1500, currency: 'CAD',
        original_description: 'Bookshop', merchant_name: 'Bookshop', is_pending: false,
      }]), []]);
    for (let attempt = 0; attempt < 2; attempt++) {
      await assert.rejects(request([9], [], [9], race), /Linked account matches changed/);
    }
    assert.deepEqual(await rows(db, 'select id from transactions where account_id=$1 and description=$2',
      [destination, 'Bookshop']), []);
    assert.deepEqual((await request(null, null, null, race)).possible_match_lines, [9]);
    await assert.rejects(asRole('authenticated', () => db.exec('select * from mintea_bridge.linked_overlap_previews')), denied);
    assert.equal((await request([9], [], [9], race)).inserted_count, 1, 'a fresh preview permits an explicit override');
  }));
