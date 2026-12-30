import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { hasPaymentCardNumber } from '../supabase/functions/_shared/paymentCardNumber.mjs';
import { asUser, home, owner, rows, scenario } from './support/household.mjs';
import { fixtureNumber, statementTextExamples } from './support/statementText.mjs';

const migration = '20261230020000_minimize_statement_card_numbers.sql';
const previousContract = '20261229012000';
const rejection = 'Remove any full payment card numbers before saving.';
const date = '2026-12-22';
const flaggedMemo = 'Fixture payment ' + fixtureNumber.match(/.{4}/g).join('-');
const safeMemo = 'Fixture payment ending 4242';

// PGlite errors may include query parameters. Keep assertion output to
// the expected response shape and SQLSTATE when running sensitive fixtures.
async function sensitiveRows(db, sql, params, expectBlocked = false) {
  let result;
  try {
    result = await rows(db, sql, params);
  } catch (error) {
    if (expectBlocked && error.code === '22023' && error.message === rejection && !error.detail && !error.hint) return;
    const code = /^[A-Z0-9]{5}$/.test(error.code) ? error.code : 'unknown';
    throw new Error(`Unexpected fixture database result (${code})`);
  }
  assert.equal(expectBlocked, false, 'the save should have failed at the storage boundary');
  return result;
}

test('the statement storage guard protects old clients and leaves existing ledger access intact', (context) =>
  scenario(async (db, install) => {
    const bank = randomUUID();
    const wallet = randomUUID();
    const prior = randomUUID();
    const legacyEntry = randomUUID();
    const bankScope = { name: 'Fixture checking', owner_user_id: owner, household_id: home, visibility: 'private',
      type: 'depository', is_manual: true, plaid_item_id: null, plaid_account_id: null };
    const walletScope = { ...bankScope, name: 'Fixture card', type: 'credit' };
    await db.query(`insert into public.accounts(id,household_id,owner_user_id,name,type,currency,visibility,is_manual,is_asset)
      values ($1,$3,$4,$5,'depository','CAD','private',true,true),($2,$3,$4,$6,'credit','USD','private',true,false)`,
    [bank, wallet, home, owner, bankScope.name, walletScope.name]);
    await sensitiveRows(db, `insert into public.accounts(id,household_id,owner_user_id,name,official_name,type,currency,is_manual)
      values ($1,$2,$3,$4,$4,'depository','CAD',true)`, [prior, home, owner, flaggedMemo]);
    await sensitiveRows(db, `insert into public.transactions
      (id,household_id,account_id,date,amount_cents,currency,description,original_description,notes)
      values ($1,$2,$3,$4,-7777,'CAD',$5,$5,$5)`, [legacyEntry, home, bank, date, flaggedMemo]);
    await db.query(`insert into public.manual_transaction_requests(user_id,household_id,request_id,payload_hash,transaction_id)
      values ($1,$2,$3,sha256('legacy'::bytea),$4)`, [owner, home, randomUUID(), legacyEntry]);
    await db.query('update mintea_deploy.backend set revision = $1 where singleton and contract = $2',
      ['a'.repeat(40), previousContract]);
    let statementRelease;
    await install(async path => {
      if (path === migration) [statementRelease] = await rows(db,
        'select contract, revision from mintea_deploy.backend where singleton');
    });

    const asOwner = (run) => asUser(db, owner, run);
    const currentCount = async () => (await rows(db,
      'select count(*)::int as count from public.transactions where account_id in ($1,$2)', [bank, wallet]))[0].count;

    await context.test('shares whole groups, decimal sets, formatting, lengths and ordinary references with the client', async () => {
      const [{ alphabet }] = await rows(db, 'select mintea_statement_guard.decimal_alphabet() as alphabet');
      const zeroes = [...alphabet].filter((_, i) => i % 10 === 0).map(ch => ch.codePointAt(0));
      assert.equal(new Set(zeroes).size, 76);
      const samples = statementTextExamples();
      for (const [index, zero] of zeroes.entries()) {
        const input = [...fixtureNumber].map(ch => String.fromCodePoint(zero + Number(ch))).join('');
        samples.push(['decimal set ' + index, input, true]);
      }
      const results = await sensitiveRows(db, `select mintea_statement_guard.contains_card(input) as result
        from jsonb_array_elements_text($1) with ordinality as sample(input, position) order by position`,
      [JSON.stringify(samples.map(([, input]) => input))]);
      assert.equal(results.length, samples.length);
      for (const [index, [label, input, expected]] of samples.entries()) {
        assert.equal(hasPaymentCardNumber(input), expected, label);
        assert.equal(results[index].result, expected, label);
      }
    });

    await context.test('advances the contract, resets the revision and grants no detector access', async () => {
      assert.deepEqual(statementRelease, { contract: '20261230020000', revision: null });
      for (const role of ['anon', 'authenticated', 'service_role']) {
        const [privileges] = await rows(db, `select has_schema_privilege($1, 'mintea_statement_guard', 'usage') as schema,
          has_function_privilege($1, 'mintea_statement_guard.contains_card(text)', 'execute') as detector`, [role]);
        assert.deepEqual(privileges, { schema: false, detector: false });
      }
    });

    await context.test('allows legacy removal, Undo and correction without rewriting old text', async () => {
      const [{ intact }] = await sensitiveRows(db, `select description = $2 and original_description = $2 and notes = $2 as intact
        from public.transactions where id = $1`, [legacyEntry, flaggedMemo]);
      assert.equal(intact, true);
      const split = [{ amount_cents: -4000, description: 'Fixture part one' },
        { amount_cents: -3777, description: 'Fixture part two' }];
      await asOwner(() => sensitiveRows(db, 'select id from public.replace_transaction_splits($1,$2::jsonb)',
        [legacyEntry, JSON.stringify(split)], true));
      assert.equal(await currentCount(), 1);
      await asOwner(() => db.query('update public.transactions set is_hidden = true, notes = notes where id = $1', [legacyEntry]));
      const [{ revision }] = await rows(db,
        'select updated_at::text as revision from public.transactions where id = $1', [legacyEntry]);
      const undoId = randomUUID();
      await asOwner(async () => {
        const [{ account_revision: accountRevision }] = await rows(db,
          'select public.preview_manual_transaction_removal_undo($1,$2)::text as account_revision', [legacyEntry, revision]);
        const [{ status }] = await rows(db, 'select status from public.remove_manual_transaction_with_undo($1,$2,$3,$4)',
          [legacyEntry, revision, accountRevision, undoId]);
        assert.equal(status, 'removed');
        await db.query('select public.undo_manual_transaction_removal($1,$2)', [legacyEntry, undoId]);
        await db.query('update public.transactions set notes = null where id = $1', [legacyEntry]);
        const [{ current }] = await rows(db,
          'select updated_at::text as current from public.transactions where id = $1', [legacyEntry]);
        const [{ correction }] = await rows(db,
          'select review_revision as correction from public.preview_manual_description_replacement($1,$2)', [legacyEntry, current]);
        await sensitiveRows(db, 'select public.replace_reviewed_manual_description($1,$2,$3,$4)',
          [legacyEntry, correction, flaggedMemo + ' changed', randomUUID()], true);
        await db.query('select public.replace_reviewed_manual_description($1,$2,$3,$4)',
          [legacyEntry, correction, safeMemo, randomUUID()]);
      });
      const [restored] = await rows(db, `select deleted_at is null as live, is_hidden as hidden, description, original_description, notes
        from public.transactions where id = $1`, [legacyEntry]);
      assert.equal(restored.live && restored.hidden && restored.notes === null, true);
      assert.equal(restored.description === safeMemo && restored.original_description === safeMemo, true);
    });

    await context.test('blocks checked transaction text as new inserts or changed fields', async () => {
      for (const column of ['description', 'original_description', 'notes']) {
        const fields = column === 'description' ? 'description' : `description,${column}`;
        const values = column === 'description' ? '$4' : "'Safe entry',$4";
        await asOwner(() => sensitiveRows(db, `insert into public.transactions(household_id,account_id,date,amount_cents,currency,${fields})
          values ($1,$2,$3,-125,'CAD',${values})`, [home, bank, date, flaggedMemo], true));
        await asOwner(() => sensitiveRows(db, `update public.transactions set ${column} = $2 where id = $1`,
          [legacyEntry, flaggedMemo], true));
      }
      await asOwner(() => db.query('update public.transactions set notes = $2 where id = $1',
        [legacyEntry, 'Fixture order ref 12345678901']));
      assert.equal(await currentCount(), 1);
    });

    await context.test('a legacy account can change visibility and correct one label at a time', async () => {
      await db.query('update public.accounts set is_hidden = true, name = name where id = $1', [prior]);
      await db.query('update public.accounts set name = $2 where id = $1', [prior, safeMemo]);
      const [{ passed }] = await sensitiveRows(db, `select is_hidden and name = $2 and official_name = $3 as passed
        from public.accounts where id = $1`, [prior, safeMemo, flaggedMemo]);
      assert.equal(passed, true);
      await db.query('update public.accounts set official_name = null where id = $1', [prior]);
      for (const column of ['name', 'official_name', 'mask', 'subtype']) {
        await sensitiveRows(db, 'update public.accounts set ' + column + ' = $2 where id = $1', [prior, flaggedMemo], true);
      }
      await db.query("update public.accounts set mask = '4242', subtype = 'checking' where id = $1", [prior]);
    });

    const group = randomUUID();
    const categoryId = randomUUID();
    await db.query("insert into public.category_groups(id,household_id,name,type) values ($1,$2,'Fixture group','expense')", [group, home]);
    const [choice] = await rows(db, `insert into public.categories(id,household_id,group_id,name)
      values ($1,$2,$3,'Fixture category') returning id as category_id, name, updated_at::text, group_id,
      'Fixture group' as group_name, 'expense' as group_type`, [categoryId, home, group]);
    await context.test('older writers cannot introduce suspect ledger labels, merchant logos, rules or saved queries', async () => {
      const cases = [
        ['insert into public.accounts (household_id,owner_user_id,name,is_manual) values ($1,$2,$3,true)', home, owner],
        [`insert into public.plaid_items (household_id,owner_user_id,plaid_item_id,plaid_environment,institution_name)
          values ($1,$2,'fixture-bank','sandbox',$3)`, home, owner],
        ['insert into public.merchants (household_id,account_id,name) values ($1,$2,$3)', home, bank],
        [`insert into public.merchants (household_id,account_id,name,logo_url)
          values ($1,$2,'Market','https://example.test/image/' || $3)`, home, bank],
        ['insert into public.tags (household_id,name) values ($1,$2)', home],
        ['update public.categories set name = $2 where id = $1', categoryId],
        ['update public.category_groups set name = $2 where id = $1', group],
        [`insert into public.transaction_rules (household_id,account_id,name,match_description,match_description_normalized,flag_for_review)
          values ($1,$2,'Merchant',$3,'',true)`, home, bank],
        [`insert into public.transaction_rules (household_id,account_id,name,match_description,match_description_normalized,flag_for_review)
          values ($1,$2,$3,'Safe rule','',true)`, home, bank],
        [`insert into public.activity_saved_searches (household_id,owner_user_id,name,settings)
          values ($1,$2,$3,'{"query":"meals"}'::jsonb)`, home, owner],
        [`insert into public.activity_saved_searches (household_id,owner_user_id,name,settings)
          values ($1,$2,'Safe name',jsonb_build_object('query',$3::text))`, home, owner],
      ];
      for (const [index, [sql, ...values]] of cases.entries()) {
        try { await sensitiveRows(db, sql, [...values, flaggedMemo], true); }
        catch { throw new Error('Unexpected label outcome at fixture ' + index); }
      }
      await db.query("insert into public.tags (household_id,name) values ($1,'Groceries 4242')", [home]);
      await db.query(`insert into public.activity_saved_searches (household_id,owner_user_id,name,settings)
        values ($1,$2,'Reviewed purchases',jsonb_build_object('query',$3::text))`, [home, owner, 'Receipt 2026-01-05 4242']);
      await sensitiveRows(db, `update public.activity_saved_searches set settings = jsonb_build_object('query',$1::text)
        where owner_user_id = $2`, [flaggedMemo, owner], true);
    });
    const categoryReview = JSON.stringify({ destination: {
      name: bankScope.name, owner_user_id: owner, household_id: home, visibility: 'private', type: 'depository',
    }, assignments: [{ line: 2, ...choice }] });
    const lines = (amount) => [
      { line: 2, date, amount_cents: -amount, description: 'Safe fixture order' },
      { line: 3, date, amount_cents: -amount - 1, description: safeMemo, original_description: flaggedMemo },
    ];
    const approval = [[2, 3], [], [], []];

    await context.test('rolls back both rows for CSV v3, v4 and v5 and accepts a corrected import', async () => {
      for (const [offset, version, category] of [[0, 3, null], [1, 4, categoryReview], [2, 5, null], [3, 5, categoryReview]]) {
        const args = version === 3 ? [] : version === 4 ? [category] : [category, null];
        const placeholders = ['$1', '$2', '$3::jsonb', '$4::integer[]', '$5::integer[]', '$6::integer[]', '$7::integer[]',
          '$8::jsonb', '$9::jsonb'].slice(0, 7 + args.length).join(',');
        const sql = `select inserted_count from public.import_reviewed_csv_transactions_v${version}(${placeholders})`;
        const pair = lines(1100 + offset * 10);
        const before = await currentCount();
        await asOwner(() => sensitiveRows(db, sql, [bank, 'CAD', JSON.stringify(pair), ...approval, ...args], true));
        assert.equal(await currentCount(), before);
        pair[1].original_description = safeMemo;
        const [{ inserted_count: saved }] = await asOwner(() => sensitiveRows(db, sql,
          [bank, 'CAD', JSON.stringify(pair), ...approval, ...args]));
        assert.equal(saved, 2);
      }
    });

    await context.test('rolls back the OFX, QFX, CAMT and Apple Card receipt with the rejected ledger save', async () => {
      for (const [offset, format] of ['ofx', 'qfx', 'camt', 'apple-card'].entries()) {
        const isWallet = format === 'apple-card';
        const rpc = isWallet ? 'import_reviewed_apple_card' : 'import_reviewed_bank_statement';
        const request = randomUUID();
        const args = [isWallet ? wallet : bank, isWallet ? 'USD' : 'CAD'];
        const tail = [format, owner, request, JSON.stringify(isWallet ? walletScope : bankScope), ...approval];
        const pair = lines(2100 + offset * 10);
        const sql = `select inserted_count from public.${rpc}($1,$2,$3::jsonb,$4,$5,$6,$7::jsonb,
          $8::integer[],$9::integer[],$10::integer[],$11::integer[])`;
        const before = await currentCount();
        await asOwner(() => sensitiveRows(db, sql, [...args, JSON.stringify(pair), ...tail], true));
        assert.equal(await currentCount(), before);
        const [{ count }] = await rows(db, 'select count(*)::int as count from mintea_statement_import.receipts where request_id = $1', [request]);
        assert.equal(count, 0);
        pair[1].original_description = safeMemo;
        const [{ inserted_count: saved }] = await asOwner(() => sensitiveRows(db, sql, [...args, JSON.stringify(pair), ...tail]));
        assert.equal(saved, 2);
      }
    });

    await context.test('keeps the fictional SimpleFIN review and save receipts free of new raw text', async () => {
      const [session, connection, request] = Array.from({ length: 3 }, () => randomUUID());
      const calendar = 'Etc/GMT+12';
      const scope = [owner, home, session, 'aal1'];
      const envelope = 'v1:' + 'a'.repeat(16) + ':' + 'b'.repeat(64);
      const [base] = lines(3100);
      const flagged = { ...base, description: flaggedMemo };
      const corrected = { ...flagged, description: safeMemo };
      await db.query("insert into auth.sessions values ($1,$2,'aal1')", [session, owner]);
      await db.query(`insert into mintea_bridge.connections (owner_id,household_id,connection_id,envelope)
        values ($1,$2,$3,$4)`, [owner, home, connection, envelope]);
      await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ session_id: session, aal: 'aal1' })]);
      await db.query('select mintea_bridge.set_activity_enabled(true)');
      const stage = async (input) => {
        await db.query('update mintea_bridge.connections set refresh_after = null where connection_id = $1', [connection]);
        await db.exec('set role service_role');
        try {
          await db.query("select public.simplefin_connection_action('read',$1,$2,$3,$4,$5,null,null)", [...scope, connection]);
          const posting = { ...input, posted: Date.parse(date + 'T14:00:00Z') / 1000, posting_digest: 'a'.repeat(64) };
          const [{ result }] = await sensitiveRows(db, 'select public.stage_simplefin_posting_reviews($1,$2,$3,$4,$5,$6,$7::jsonb) as result',
            [...scope, connection, calendar, JSON.stringify([{ currency: 'CAD', source_digest: 'c'.repeat(64), postings: [posting] }])]);
          return result.reviewIds[0];
        } finally {
          await db.exec('reset role');
        }
      };
      const save = (review, input, blocked) => asOwner(() => sensitiveRows(db,
        `select inserted_count from public.import_reviewed_simplefin_statement($1,$2,$3::jsonb,$4,$5,$6::jsonb,$7,
          $8::integer[],$9::integer[],$10::integer[],$11::integer[])`,
        [bank, 'CAD', JSON.stringify([input]), owner, request, JSON.stringify(bankScope), review, [2], [], [], []], blocked));
      const review = await stage(flagged);
      const [{ stored }] = await sensitiveRows(db, `select position($2 in to_jsonb(posting)::text) > 0 as stored
        from mintea_bridge.review_postings posting where review_id = $1`, [review, flaggedMemo]);
      assert.equal(stored, false);
      const before = await currentCount();
      await save(review, flagged, true);
      assert.equal(await currentCount(), before);
      const [{ count }] = await rows(db, 'select count(*)::int as count from mintea_bridge.posting_imports where request_id = $1', [request]);
      assert.equal(count, 0);
      const [{ inserted_count: saved }] = await save(await stage(corrected), corrected, false);
      assert.equal(saved, 1);
      await db.query('select mintea_bridge.set_activity_enabled(false)');
    });
  }, { deferFrom: migration, launchHold: true }));
