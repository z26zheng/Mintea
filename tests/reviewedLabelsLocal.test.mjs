import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { withLedgerFixture } from '../scripts/local-ledger-fixture.mjs';
import { updateTag, deleteTag, updateCategoryGroup, captureManualTransaction, fetchTransactionsPage } from './support/reviewedLabels.mjs';
import { fixtureNumber } from './support/statementText.mjs';

function data(reply) {
  assert.equal(reply.error?.code ?? null, null, 'expected a successful local database response');
  return reply.data;
}

test('reviewed labels stay out of URLs and check the current household and old values in one write', {
  skip: process.env.MINTEA_LOCAL_LEDGER_QA !== '1',
}, async () => {
  await withLedgerFixture(async ({ client, service, readers: { owner, member, outsider } }) => {
    const calls = [];
    const checked = reader => client(reader, transport => async (url, init) => {
      const request = new URL(String(url));
      assert.equal(request.search.length, 0, 'label RPC must have no URL filters');
      assert.equal(init?.method, 'POST');
      calls.push(request.pathname);
      return transport(url, init);
    });
    const oldClient = client(owner);
    const db = checked(owner);
    const { household_id } = data(await oldClient.from('profiles').select('household_id').eq('id', owner.id).single());
    const tag = data(await oldClient.from('tags').insert({ household_id, name: 'Sample & tag + café' }).select().single());
    const group = data(await oldClient.from('category_groups')
      .insert({ household_id, name: 'Sample group', type: 'expense' }).select().single());
    const read = async (table, id) => data(await oldClient.from(table).select().eq('id', id).maybeSingle());

    // Only fixture creation needs an administrator. All comparisons and
    // assignment changes use the same signed-in clients as the application.
    const account = data(await service.from('accounts').insert({
      household_id, owner_user_id: owner.id, name: 'Sample account', visibility: 'private',
      type: 'depository', is_manual: true, currency: 'USD', is_asset: true,
    }).select('id').single());
    const { transaction_id: purchaseId } = await captureManualTransaction(oldClient, {
      requestId: randomUUID(), householdId: household_id, accountId: account.id, accountVisibility: 'private',
      currency: 'USD', date: new Date().toISOString().slice(0, 10), kind: 'expense',
      description: 'Sample item', amountCents: 425, tagIds: [tag.id],
    });
    const assignments = async () => data(await oldClient.from('transaction_tags')
      .select('tag_id').eq('transaction_id', purchaseId));
    assert.deepEqual(await assignments(), [{ tag_id: tag.id }]);

    // An unrelated reader with the exact same input sees the same result as a stale reviewer.
    const other = checked(outsider);
    await assert.rejects(updateTag(other, tag, { name: 'Different' }), /tag changed/);
    await assert.rejects(deleteTag(other, tag), /tag changed/);
    await assert.rejects(updateCategoryGroup(other, group.id, { name: 'Different' }, group), /group changed/);
    assert.deepEqual(await read('tags', tag.id), tag);
    assert.deepEqual(await read('category_groups', group.id), group);

    const expected = { p_tag_id: tag.id, p_expected_name: tag.name, p_expected_color: tag.color };
    const groupArgs = { p_group_id: group.id, p_expected_name: group.name, p_expected_type: group.type,
      p_name: 'Revised group', p_type: 'income' };
    const tagArgs = { ...expected, p_name: 'Sample revision', p_color: tag.color };
    for (const [rpc, args] of [['update_reviewed_tag', tagArgs], ['delete_reviewed_tag', expected],
      ['update_reviewed_category_group', groupArgs]]) {
      for (const denied of [client(null), service]) {
        const response = await denied.rpc(rpc, args);
        assert.ok(response.error && !response.data);
        assert.ok([401, 403, 404].includes(response.status));
      }
    }
    assert.deepEqual(data(await db.rpc('update_reviewed_tag', { ...tagArgs, p_expected_name: null })), []);
    assert.equal(data(await db.rpc('delete_reviewed_tag', { ...expected, p_expected_color: null })), false);
    assert.deepEqual(data(await db.rpc('update_reviewed_category_group', { ...groupArgs, p_expected_type: null })), []);
    for (const [rpc, args] of [['update_reviewed_tag', tagArgs], ['update_reviewed_category_group', groupArgs]]) {
      const refused = await db.rpc(rpc, { ...args, p_name: fixtureNumber });
      assert.equal(refused.error?.code, '22023');
      assert.equal(JSON.stringify(refused.error).includes(fixtureNumber), false);
    }

    // Two members start with the same review. A stale rename cannot erase a newer color or vice versa.
    const edits = await Promise.allSettled([
      updateTag(db, tag, { name: 'Sample   revision' }),
      updateTag(checked(member), tag, { color: '#112233' }),
    ]);
    const saved = edits.filter(result => result.status === 'fulfilled');
    const rejected = edits.filter(result => result.status === 'rejected');
    assert.equal(saved.length, 1);
    assert.equal(rejected.length, 1);
    assert.match(rejected[0].reason.message, /tag changed/);
    const current = saved[0].value;
    assert.ok(current.name === 'Sample revision' && current.color === tag.color ||
      current.name === tag.name && current.color === '#112233');
    assert.deepEqual(await read('tags', tag.id), current);
    await assert.rejects(deleteTag(db, tag), /tag changed/);

    const revised = await updateCategoryGroup(db, group.id, { type: 'income' }, group);
    assert.equal(revised.name, group.name);
    assert.equal(revised.type, 'income');
    await assert.rejects(updateCategoryGroup(db, group.id, { name: 'Stale' }, group), /group changed/);
    const fresh = await updateCategoryGroup(db, group.id, { name: 'New group' }, revised);
    await assert.rejects(updateCategoryGroup(db, group.id, { type: 'expense' }, revised), /group changed/);
    assert.deepEqual(await read('category_groups', group.id), fresh);

    // An earlier client can still save. Its update invalidates a pending review.
    const renamed = data(await oldClient.from('tags').update({ name: 'Legacy edit' }).eq('id', tag.id).select().single());
    await assert.rejects(updateTag(db, current, { name: 'Stale edit' }), /tag changed/);
    await assert.rejects(deleteTag(db, { ...renamed, color: '#BCDEFA' }), /tag changed/);
    assert.deepEqual(await assignments(), [{ tag_id: tag.id }]);
    await deleteTag(db, renamed);
    assert.equal(await read('tags', tag.id), null);
    assert.deepEqual(await assignments(), []);
    const retained = await read('transactions', purchaseId);
    assert.equal(retained.amount_cents, -425);
    assert.equal(retained.deleted_at, null);
    await assert.rejects(deleteTag(db, renamed), /tag changed/);
    assert.deepEqual(calls.sort(), [
      ...Array(6).fill('/rest/v1/rpc/delete_reviewed_tag'),
      ...Array(7).fill('/rest/v1/rpc/update_reviewed_category_group'),
      ...Array(6).fill('/rest/v1/rpc/update_reviewed_tag'),
    ]);

    // Search the surviving entry with the real client. Amounts without a
    // currency use the existing Activity RPC and the same household rules.
    const searches = [];
    const search = async (reader, filters) => {
      const viewer = client(reader, transport => async (url, init) => {
        const request = new URL(String(url));
        assert.equal(request.pathname, '/rest/v1/rpc/read_ledger_transaction_page_v3');
        assert.deepEqual([...request.searchParams.keys()].sort(), ['order', 'select']);
        assert.equal(init?.method, 'POST');
        const args = JSON.parse(init.body);
        searches.push([args.p_min_cents, args.p_max_cents, args.p_currency]);
        return transport(url, init);
      });
      const page = await fetchTransactionsPage(viewer, { filters: { accountIds: [account.id], ...filters } });
      return page.transactions.map(row => row.id);
    };
    const exact = { minCents: 425, maxCents: 425, direction: 'expense' };
    assert.deepEqual(await search(owner, exact), [purchaseId]);
    assert.deepEqual(await search(owner, { ...exact, direction: 'income' }), []);
    assert.deepEqual(await search(owner, { maxCents: 424 }), []);
    assert.deepEqual(await search(owner, { minCents: 0, currency: 'USD' }), [purchaseId]);
    assert.deepEqual(await search(owner, { search: 'Sample item' }), [purchaseId]);
    assert.deepEqual(await search(member, exact), []);
    assert.deepEqual(await search(outsider, exact), []);
    assert.deepEqual(searches, [
      [425, 425, null], [425, 425, null], [undefined, 424, null], [0, undefined, 'USD'],
      [undefined, undefined, null], [425, 425, null], [425, 425, null],
    ]);
  }, AbortSignal.timeout(110_000), { serviceAccess: true });
});
