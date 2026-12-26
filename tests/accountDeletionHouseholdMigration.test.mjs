import assert from 'node:assert/strict';
import test from 'node:test';

import { asUser, cash, home, member, owner, rows, scenario } from './support/household.mjs';

// The member leaves and the existing owner stays. Exercise the same restricted
// RPCs used by the deletion service, with no provider or Storage requests.
async function deletion(db, operation, ...extra) {
  await db.exec('reset request.jwt.claim.sub; set role service_role');
  try {
    if (operation === 'preview_account_deletion') operation = 'review_account_deletion';
    if (operation === 'prepare_account_deletion') {
      const [{ review }] = await rows(db, 'select public.review_account_deletion($1) as review', [member]);
      operation = 'prepare_reviewed_account_deletion';
      extra = [review.reviewRevision];
    }
    const args = [member, ...extra].map((_, index) => `$${index + 1}`).join(', ');
    const [{ result }] = await rows(db, `select public.${operation}(${args}) as result`, [member, ...extra]);
    return result;
  } finally {
    await db.exec('reset role');
  }
}

async function createFamilyAccount(db, name) {
  return asUser(db, member, async () => {
    const [{ default_currency: currency }] = await rows(db, 'select default_currency from public.households where id = $1', [home]);
    const recipients = await rows(db, 'select membership_token from public.list_family_report_recipients($1)', [home]);
    const requestId = `deletion-test-${name.toLowerCase().replaceAll(' ', '-')}`;
    const [{ id }] = await rows(db, `
      select id from public.create_manual_account_in_currency(
        $1,$2,$3,'depository',true,1500,$4,'family',$4,null,$5
      )
    `, [home, requestId, name, currency, recipients.map(({ membership_token }) => membership_token).sort()]);
    return id;
  });
}

const removeManualAccount = (db, account) => asUser(db, member, async () => {
  const [review] = await rows(db, 'select revision from public.preview_manual_account_removal_v2($1)', [account]);
  await rows(db, 'select public.remove_reviewed_manual_account_v2($1, $2)', [account, review.revision]);
});

const makePrivate = (db, account) => asUser(db, member, async () => {
  const [review] = await rows(db, `
    select audience_key, visibility, updated_at::text
    from public.preview_family_account_visibility($1, $2)
  `, [home, [account]]);
  const changes = [{
    account_id: account, expected_visibility: review.visibility, expected_updated_at: review.updated_at, visibility: 'private',
  }];
  assert.equal((await rows(db, 'select visibility from public.apply_family_account_visibility($1, $2, $3)',
    [home, review.audience_key, JSON.stringify(changes)]))[0].visibility, 'private');
});

const visibleAccount = (db, account) => asUser(db, owner, () =>
  rows(db, 'select id from public.current_visible_account_ids() as id where id = $1', [account]));

test('an active hidden Family account blocks self-service deletion, but its removed account does not', () =>
  scenario(async (db) => {
    const account = await createFamilyAccount(db, 'Family reserve');
    await asUser(db, member, () => rows(db, 'update public.accounts set is_hidden = true where id = $1', [account]));
    assert.deepEqual(await visibleAccount(db, account), [{ id: account }]);
    assert.equal((await deletion(db, 'preview_account_deletion')).blockedReason, 'shared-owned-history');
    assert.deepEqual(await deletion(db, 'prepare_account_deletion'), { blockedReason: 'shared-owned-history' });
    assert.deepEqual(await rows(db, 'select user_id from public.account_deletion_requests'), []);

    await removeManualAccount(db, account);
    assert.deepEqual(await rows(db, 'select visibility, deleted_at is not null as removed from public.accounts where id = $1', [account]),
      [{ visibility: 'family', removed: true }]);
    assert.deepEqual(await visibleAccount(db, account), []);
    const restoreReview = await asUser(db, member, async () => {
      const [{ id }] = await rows(db, 'select id from public.recent_manual_account_removals()');
      return (await rows(db, 'select id, account_revision::text from public.preview_manual_account_recovery($1)', [id]))[0];
    });
    assert.ok(restoreReview, 'the removal was genuinely recoverable before starting deletion');

    const preview = await deletion(db, 'preview_account_deletion');
    assert.equal(preview.blockedReason, null, 'the reviewed removal is outside the current Family audience');
    assert.equal(preview.outcome, 'left-household');
    assert.deepEqual(await deletion(db, 'prepare_account_deletion'), { blockedReason: null, itemIds: [] });
    await asUser(db, member, () => assert.rejects(rows(db, 'select public.restore_reviewed_manual_account($1, $2)',
      [restoreReview.id, restoreReview.account_revision]), { code: '42501' }));
    assert.deepEqual(await deletion(db, 'finish_account_deletion'), { outcome: 'left-household', connectionsRemoved: 0 });
    assert.deepEqual(await rows(db, 'select id from public.accounts where id = $1', [account]), []);
    assert.deepEqual(await rows(db, 'select user_id from public.household_members where household_id = $1', [home]), [{ user_id: owner }]);
  }));

test('an already merged Family source does not block deletion once the surviving account is Private', () =>
  scenario(async (db) => {
    async function linkedAccount(name, itemId, mask) {
      const [{ id }] = await rows(db, `
        insert into public.accounts (household_id, owner_user_id, plaid_item_id, plaid_account_id, name,
          type, visibility, mask, currency, current_balance_cents)
        values ($1,$2,$3,$4,$4,'depository','family',$5,'CAD',0) returning id
      `, [home, member, itemId, name, mask]);
      return id;
    }
    const items = [];
    for (const name of ['Source connection', 'Destination connection']) {
      const [{ id }] = await rows(db, `
        insert into public.plaid_items (household_id, owner_user_id, plaid_item_id, institution_name)
        values ($1,$2,$3,'Synthetic institution') returning id
      `, [home, member, name]);
      items.push(id);
    }
    const [sourceItem, destinationItem] = items;
    const source = await linkedAccount('Source account', sourceItem, '1234');
    const kept = await linkedAccount('Kept account', destinationItem, '1234');
    const unrelated = await linkedAccount('Other source account', sourceItem, '5678');
    await makePrivate(db, unrelated);
    await asUser(db, member, async () => {
      const [{ review }] = await rows(db, 'select public.review_duplicate_account_merge($1, $2) as review', [source, kept]);
      assert.equal(review.source_item_will_be_empty, false);
      await rows(db, 'select * from public.merge_duplicate_accounts($1, $2, $3)', [source, kept, JSON.stringify(review)]);
    });
    assert.deepEqual(await rows(db, `
      select visibility, deleted_at is not null as removed, merged_into_account_id from public.accounts where id = $1
    `, [source]), [{ visibility: 'family', removed: true, merged_into_account_id: kept }]);
    assert.deepEqual(await visibleAccount(db, source), []);
    assert.equal((await deletion(db, 'preview_account_deletion')).blockedReason, 'shared-owned-history',
      'the live Family account still blocks deletion after the merge');

    await makePrivate(db, kept);
    assert.equal((await deletion(db, 'preview_account_deletion')).blockedReason, null,
      'only the inaccessible merged source still carries the Family flag');
    const preparation = await deletion(db, 'prepare_account_deletion');
    assert.deepEqual(preparation, { blockedReason: null, itemIds: [...items].sort() });
    for (const item of preparation.itemIds) await deletion(db, 'record_account_deletion_disconnect', item);
    assert.deepEqual(await deletion(db, 'finish_account_deletion'), { outcome: 'left-household', connectionsRemoved: 2 });
    assert.deepEqual(await rows(db, 'select id from public.accounts where id = any($1)', [[source, kept, unrelated]]), []);
    assert.deepEqual(await rows(db, 'select id from public.plaid_items where id = any($1)', [items]), []);
  }));

test('deleting a formerly shared account preserves the surviving reader’s manual bill without its bank link', () =>
  scenario(async (db) => {
    const account = await createFamilyAccount(db, 'Former Family checking');
    const [{ id: payment }] = await asUser(db, member, () => rows(db, `
      insert into public.transactions (household_id, account_id, date, description, amount_cents, currency)
      select $1, id, '2026-01-15', 'Synthetic payment', -1900, currency from public.accounts where id = $2
      returning id
    `, [home, account]));
    const plan = await asUser(db, owner, async () => {
      // Manually entered terms. The account is a matching preference, not the
      // source of the name, amount, or date.
      const [saved] = await rows(db, `
        insert into public.recurring_bill_plans (household_id, user_id, account_id, name, amount_cents, currency, cadence, anchor_date)
        select $1, $2, id, 'My internet schedule', 2600, currency, 'monthly', '2026-01-15'
        from public.accounts where id = $3
        returning id, currency, updated_at::text
      `, [home, owner, account]);
      const [{ marked }] = await rows(db, `
        select public.save_reviewed_bill_occurrence($1, $2, '2026-01-15', null, 'paid', '2026-01-17', $3) as marked
      `, [saved.id, saved.updated_at, [payment]]);
      assert.equal(marked, true);
      return saved;
    });
    const bill = () => asUser(db, owner, () => rows(db, `
      select id, account_id, card_account_id, name, amount_cents, currency, cadence, anchor_date::text,
        source_payment_id, evidence_ids from public.recurring_bill_plans where id = $1
    `, [plan.id]));
    assert.equal((await bill())[0].account_id, account);
    await makePrivate(db, account);
    await removeManualAccount(db, account);
    assert.deepEqual(await bill(), [], 'the original link must not expose the withdrawn account');
    assert.deepEqual(await rows(db, 'select user_id from public.recurring_bill_plans where id = $1', [plan.id]), [{ user_id: owner }]);

    assert.deepEqual(await deletion(db, 'prepare_account_deletion'), { blockedReason: null, itemIds: [] });
    assert.deepEqual(await deletion(db, 'finish_account_deletion'), { outcome: 'left-household', connectionsRemoved: 0 });
    assert.deepEqual(await rows(db, 'select user_id from public.recurring_bill_plans where id = $1', [plan.id]),
      [{ user_id: owner }], 'the surviving reader’s bill must not cascade with the deleted account');
    assert.deepEqual(await bill(), [{
      id: plan.id, account_id: null, card_account_id: null, name: 'My internet schedule', amount_cents: 2600,
      currency: plan.currency, cadence: 'monthly', anchor_date: '2026-01-15', source_payment_id: null, evidence_ids: [],
    }], 'deletion must preserve the surviving reader’s own manually entered terms');
    assert.deepEqual(await asUser(db, owner, () => rows(db, `
      select nominal_date::text, moved_date::text, status, ignored_payment_ids
      from public.recurring_bill_occurrences where bill_id = $1
    `, [plan.id])), [{ nominal_date: '2026-01-15', moved_date: '2026-01-17', status: 'paid', ignored_payment_ids: [] }]);
    assert.deepEqual(await visibleAccount(db, account), []);
    assert.deepEqual(await rows(db, 'select id from public.transactions where id = $1', [payment]), []);
  }));

test('another reader’s cancelled subscription survives a name collision without old payment data', () =>
  scenario(async (db) => {
    const account = await createFamilyAccount(db, 'Old checking');
    const originalName = 's'.repeat(120);
    const [{ currency }] = await rows(db, 'select currency from public.accounts where id=$1', [account]);
    const createPlan = async (link, name, amount) => asUser(db, owner, () => rows(db, `
      insert into public.recurring_bill_plans
        (household_id,user_id,account_id,name,amount_cents,currency,cadence,anchor_date,classification,
          cancellation_effective_date, cancellation_payee_key)
      values ($1,$2,$3,$4,$5,$6,'monthly','2026-01-03','subscription','2026-03-14',$7)
      returning id`, [home, owner, link, name, amount, currency, link ? 'retired-payee' : null]));
    const [{ id: existing }] = await createPlan(null, originalName, 1999);
    const [{ id: linked }] = await createPlan(account, originalName, 1799);
    const [{ subscription_price_history: priceHistory }] = await asUser(db, owner, () => rows(db, `
      update public.recurring_bill_plans set amount_cents = 1999 where id = $1
      returning subscription_price_history`, [linked]));
    assert.equal(priceHistory.length, 1);
    assert.equal(priceHistory[0].amount_cents, 1799);
    await makePrivate(db, account);
    assert.deepEqual(await deletion(db, 'prepare_account_deletion'), { blockedReason: null, itemIds: [] });
    const result = { outcome: 'left-household', connectionsRemoved: 0 };
    assert.deepEqual(await deletion(db, 'finish_account_deletion'), result);
    assert.deepEqual(await deletion(db, 'finish_account_deletion'), result, 'a resumed request must not duplicate a plan');
    await asUser(db, owner, async () => {
      const schedules = await rows(db, `
        select id, name, state, account_id, cancellation_effective_date::text, cancellation_payee_key, subscription_price_history
        from public.recurring_bill_plans order by state`);
      assert.equal(schedules.length, 2);
      assert.deepEqual(schedules[1], { id: existing, name: originalName, state: 'tracked',
        account_id: null, cancellation_effective_date: '2026-03-14', cancellation_payee_key: null, subscription_price_history: [] });
      assert.equal(schedules[0].id, linked);
      assert.equal(schedules[0].state, 'hidden');
      assert.equal(schedules[0].account_id, null);
      assert.equal(schedules[0].cancellation_payee_key, null);
      assert.deepEqual(schedules[0].subscription_price_history, priceHistory);
      assert.equal(schedules[0].name.length, 120);
      assert.match(schedules[0].name, / · Unlinked 1$/);
      assert.deepEqual(await rows(db, `
        update public.recurring_bill_plans set state = 'tracked', subscription_price_history = '[]' where id = $1
        returning cancellation_effective_date::text, subscription_price_history`, [linked]),
      [{ cancellation_effective_date: '2026-03-14', subscription_price_history: priceHistory }]);
      assert.deepEqual(await rows(db, `
        update public.recurring_bill_plans set account_id = $2, subscription_price_history = $3 where id = $1
        returning subscription_price_history`, [linked, cash, JSON.stringify(priceHistory)]),
      [{ subscription_price_history: [] }], 'linking a different account must reset the retained price history');
    });
  }));

test('a reader unlinking a subscription cannot keep or supply linked price history', () =>
  scenario(async (db) => {
    const account = await createFamilyAccount(db, 'Subscription checking');
    await asUser(db, owner, async () => {
      const [{ id }] = await rows(db, `
        insert into public.recurring_bill_plans
          (household_id, user_id, account_id, name, amount_cents, currency, cadence, anchor_date, classification)
        select $1, $2, id, 'Manual subscription', 1799, currency, 'monthly', '2026-01-03', 'subscription'
        from public.accounts where id = $3 returning id`, [home, owner, account]);
      const [{ subscription_price_history: history }] = await rows(db, `
        update public.recurring_bill_plans set amount_cents = 1999 where id = $1 returning subscription_price_history`, [id]);
      assert.equal(history.length, 1);
      assert.deepEqual(await rows(db, `
        update public.recurring_bill_plans set state = 'hidden', account_id = null, subscription_price_history = $2
        where id = $1 returning subscription_price_history`, [id, JSON.stringify(history)]),
      [{ subscription_price_history: [] }]);
      assert.deepEqual(await rows(db, `
        update public.recurring_bill_plans set state = 'tracked', subscription_price_history = $2
        where id = $1 returning subscription_price_history`, [id, JSON.stringify(history)]),
      [{ subscription_price_history: [] }]);
    });
  }));

test('a source payment cannot turn into an independent bill after the bank access ends', () =>
  scenario(async (db) => {
    const account = await createFamilyAccount(db, 'Source checking');
    const [{ id: payment }] = await asUser(db, member, () => rows(db, `
      insert into public.transactions (household_id, account_id, date, description, amount_cents, currency)
      select $1, id, '2026-02-01', 'Private source', -2000, currency from public.accounts where id=$2
      returning id`, [home, account]));
    const [{ id: source }] = await asUser(db, owner, () => rows(db, `
      insert into public.recurring_bill_plans
        (household_id,user_id,account_id,name,amount_cents,currency,cadence,anchor_date,source_payment_id,evidence_ids)
      select $1,$2,account_id,description,-amount_cents,currency,'monthly',date,id,array[id]
      from public.transactions where id=$3 returning id`, [home, owner, payment]));
    await removeManualAccount(db, account);
    assert.deepEqual(await deletion(db, 'prepare_account_deletion'), { blockedReason: null, itemIds: [] });
    assert.deepEqual(await deletion(db, 'finish_account_deletion'), { outcome: 'left-household', connectionsRemoved: 0 });
    assert.deepEqual(await rows(db, 'select id from public.recurring_bill_plans where id=$1', [source]), []);
  }));

test('a malformed cross-owner merge cannot silently bring back an inaccessible account', () =>
  scenario(async (db) => {
    const target = await createFamilyAccount(db, 'Personal checking');
    await makePrivate(db, target);
    await rows(db, "update public.accounts set merged_into_account_id=$1 where owner_user_id=$2 and name='Cash'", [target, owner]);
    assert.equal((await deletion(db, 'preview_account_deletion')).blockedReason, 'inconsistent-ownership');
    assert.deepEqual(await deletion(db, 'prepare_account_deletion'), { blockedReason: 'inconsistent-ownership' });
  }));
