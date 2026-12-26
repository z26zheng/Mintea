import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const originalCategoryName = 'Fictional reviewed suggestion category';
const renamedCategory = 'Fictional renamed suggestion category';

// Pause the rename after it locks its category and group removal after it
// locks its groups, before it updates the categories. Save must return
// while each competing transaction still holds its lock.
export const categorySuggestionFixtureSql = `
  create trigger qa_pause_reviewed_suggestion_category_rename after update of name on public.categories
    for each row when (old.name = '${originalCategoryName}' and old.name is distinct from new.name)
    execute function public.qa_pause_capture_visibility_change();
  create trigger qa_pause_reviewed_suggestion_group_removal before update of group_id on public.categories
    for each statement execute function public.qa_pause_capture_visibility_change();
`;

function data(result) {
  assert.ifError(result.error);
  return result.data;
}

export async function checkReviewedCategorySuggestions({ client, readers, service, householdId, category, createCategoryGroup, deleteCategoryGroup,
  readEditor, saveEditor, setGate, waitForLock, signal }) {
  const owner = client(readers.owner);
  const group = (name) => createCategoryGroup(owner, { householdId, name, type: 'expense' });
  const originalGroup = await group('Fictional source suggestion group');
  const destinationGroup = await group('Fictional destination suggestion group');
  const choice = await category(originalCategoryName, originalGroup.id);
  const item = data(await service.from('plaid_items').insert({
    household_id: householdId, owner_user_id: readers.owner.id, plaid_environment: 'sandbox',
    plaid_item_id: 'fictional-reviewed-suggestion-item', institution_name: 'Fictional suggestion bank',
  }).select('id').single().abortSignal(signal));
  const destination = data(await service.from('accounts').insert({
    household_id: householdId, owner_user_id: readers.owner.id, name: 'Fictional private suggestion credit card',
    currency: 'USD', type: 'credit', is_asset: false, is_manual: false, visibility: 'private',
    plaid_item_id: item.id, plaid_account_id: 'fictional-reviewed-suggestion-card',
  }).select('id').single().abortSignal(signal));
  const merchant = data(await service.from('merchants').insert({
    household_id: householdId, account_id: destination.id, name: 'Fictional statement grocer',
  }).select('id').single().abortSignal(signal));
  const evidenceIds = [randomUUID(), randomUUID(), randomUUID()];
  const targetId = randomUUID();
  const transactionIds = [...evidenceIds, targetId];
  const today = Date.now();
  data(await service.from('transactions').insert(transactionIds.map((id, index) => ({
    id, household_id: householdId, account_id: destination.id, merchant_id: merchant.id,
    date: new Date(today - (transactionIds.length - index) * 86_400_000).toISOString().slice(0, 10),
    currency: 'USD', amount_cents: -4150, description: 'Fictional statement grocer',
    original_description: id === targetId ? '  FICTIONAL  STATEMENT GROCER ' : 'Fictional statement grocer',
    plaid_transaction_id: 'fictional-review-' + id, needs_review: true,
  }))).abortSignal(signal));

  const snapshot = await readEditor(owner, targetId);
  const lookup = (reader) => reader.rpc('read_reviewed_category_suggestion', {
    p_transaction_id: targetId, p_expected_updated_at: snapshot.transaction.updated_at,
  }).abortSignal(signal).then(data);
  const corrections = async () => data(await service.from('transaction_category_corrections')
    .select('transaction_id').in('transaction_id', transactionIds).order('transaction_id').abortSignal(signal))
    .map(({ transaction_id }) => transaction_id);
  assert.deepEqual(await lookup(owner), []);
  for (const id of evidenceIds) {
    await saveEditor(owner, await readEditor(owner, id), { category_id: choice.id });
  }
  assert.deepEqual(await corrections(), [...evidenceIds].sort());

  const [opening] = await lookup(owner);
  assert.equal(opening.category_id, choice.id);
  assert.equal(opening.category_name, originalCategoryName);
  assert.equal(opening.correction_count, 3);
  assert.equal(opening.source, 'plaid');
  assert.match(opening.review_stamp, /^[0-9a-f]{64}$/);
  const patchFor = ({ category_id, correction_count, review_stamp }) => ({
    category_id, category_suggestion_count: correction_count, category_suggestion_stamp: review_stamp,
  });
  for (const reader of [client(readers.member), client(readers.outsider)]) {
    assert.deepEqual(await lookup(reader), []);
    await assert.rejects(saveEditor(reader, snapshot, patchFor(opening)), { code: '40001' });
  }

  const staleSuggestion = { code: '40001', message: /category suggestion changed/ };
  async function changeCatalogWhileSaving(write, review, message) {
    await setGate(true);
    const changing = write().then((value) => ({ value }), (error) => ({ error }));
    try {
      await waitForLock('held', message);
      await assert.rejects(saveEditor(owner, snapshot, patchFor(review)), staleSuggestion);
      assert.deepEqual((await readEditor(owner, targetId)).transaction, snapshot.transaction);
    } finally {
      if (!signal.aborted) await setGate(false);
      await changing;
    }
    const { value, error } = await changing;
    assert.ifError(error);
    return value;
  }
  const renamed = await changeCatalogWhileSaving(async () => data(await service.from('categories')
    .update({ name: renamedCategory }).eq('id', choice.id).select('id, name').single().abortSignal(signal)),
  opening, 'The fixture category rename did not hold its row');
  assert.deepEqual(renamed, { id: choice.id, name: renamedCategory });

  const [beforeGroupRemoval] = await lookup(owner);
  assert.notEqual(beforeGroupRemoval.review_stamp, opening.review_stamp);
  const moved = await changeCatalogWhileSaving(() => deleteCategoryGroup(owner, originalGroup, destinationGroup.id, 1),
    beforeGroupRemoval, 'The reviewed category group removal did not hold its source group');
  assert.equal(moved, 1);
  assert.deepEqual(data(await owner.from('category_groups').select('id').eq('id', originalGroup.id)), []);
  assert.equal(data(await owner.from('categories').select('group_id').eq('id', choice.id).single()).group_id, destinationGroup.id);
  await assert.rejects(saveEditor(owner, snapshot, patchFor(beforeGroupRemoval)), staleSuggestion);

  const [updated] = await lookup(owner);
  assert.equal(updated.category_id, opening.category_id);
  assert.equal(updated.category_name, renamedCategory);
  assert.equal(updated.correction_count, opening.correction_count);
  assert.notEqual(updated.review_stamp, beforeGroupRemoval.review_stamp);
  const applied = await saveEditor(owner, snapshot, patchFor(updated));
  const { updated_at: originalRevision, ...original } = snapshot.transaction;
  const { updated_at: appliedRevision, ...changed } = applied.transaction;
  assert.notEqual(appliedRevision, originalRevision);
  assert.deepEqual(changed, { ...original, category_id: choice.id, category_overridden: true });
  assert.deepEqual(await corrections(), [...evidenceIds].sort());

  const undone = await saveEditor(owner, applied, {
    category_id: original.category_id, category_overridden: original.category_overridden,
  }, true);
  const { updated_at: undoneRevision, ...restored } = undone.transaction;
  assert.notEqual(undoneRevision, appliedRevision);
  assert.deepEqual(restored, original);
  assert.deepEqual(await corrections(), [...evidenceIds].sort());
  console.log('Passed private category suggestions, stale Save during category rename and group removal, and acceptance and Undo without new correction evidence.');
}
