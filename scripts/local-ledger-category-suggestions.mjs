import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const originalCategoryName = 'Fictional reviewed suggestion category';
const renamedCategory = 'Fictional renamed suggestion category';

// Pause the rename after it has acquired the category row lock. The
// competing Save has to wait on the row, then check its evidence again.
export const categorySuggestionFixtureSql = `
  create trigger qa_pause_reviewed_suggestion_category_rename after update of name on public.categories
    for each row when (old.name = '${originalCategoryName}' and old.name is distinct from new.name)
    execute function public.qa_pause_capture_visibility_change();
`;

function data(result) {
  assert.ifError(result.error);
  return result.data;
}

export async function checkReviewedCategorySuggestions({ client, readers, service, householdId, category,
  readEditor, saveEditor, setGate, waitForLock, signal }) {
  const owner = client(readers.owner);
  const choice = await category(originalCategoryName);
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

  await setGate(true);
  const renaming = service.from('categories').update({ name: renamedCategory }).eq('id', choice.id)
    .select('id, name').single().abortSignal(signal).then((result) => result);
  let saving;
  try {
    await waitForLock('held', 'The fixture category rename did not hold its row');
    saving = saveEditor(owner, snapshot, patchFor(opening)).then(
      (value) => ({ value }),
      (error) => ({ error }),
    );
    await waitForLock('rowBlocked', 'The reviewed suggestion save did not wait for the locked category');
  } finally {
    if (!signal.aborted) await setGate(false);
  }
  assert.deepEqual(data(await renaming), { id: choice.id, name: renamedCategory });
  const rejected = await saving;
  assert.equal(rejected.error?.code, '40001');
  assert.match(rejected.error.message, /category suggestion changed/);
  assert.deepEqual((await readEditor(owner, targetId)).transaction, snapshot.transaction);

  const [updated] = await lookup(owner);
  assert.equal(updated.category_id, opening.category_id);
  assert.equal(updated.category_name, renamedCategory);
  assert.equal(updated.correction_count, opening.correction_count);
  assert.notEqual(updated.review_stamp, opening.review_stamp);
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
  console.log('Passed private category suggestion review, stale Save after a locked category rename, and acceptance and Undo without new correction evidence.');
}
