import assert from 'node:assert/strict';

const postingDescription = 'Fictional concurrent CSV posting';

export const csvOverrideFixtureSql = `
  create trigger qa_pause_csv_override_edit after update of date on public.transactions
    for each row when (old.description = '${postingDescription}' and old.date is distinct from new.date)
    execute function public.qa_pause_capture_visibility_change();
`;

function data(result) {
  assert.ifError(result.error);
  return result.data;
}

export async function checkCsvOverrides({ client, readers, service, householdId, account, category, group, prepareCsvImport,
  readEditor, saveEditor, setGate, waitForLock, loseReply, signal }) {
  const owner = client(readers.owner);
  const secondClient = client(readers.owner);
  const choice = await category('Fixture CSV reviewed category');
  const before = '2026-03-20';
  const fileDate = '2026-03-21';
  const after = '2026-03-22';
  const cents = -2475;
  const extraCents = -3510;
  const extraDescription = 'Fictional additional CSV row';
  const lines = (rows) => rows.map(({ line }) => line);

  for (const categorized of [false, true]) {
    const name = categorized ? 'Categorized CSV override' : 'Plain CSV override';
    const destination = await account(owner, householdId, name, 'private');
    const existing = data(await service.from('transactions').insert({
      household_id: householdId, account_id: destination.id, date: before, amount_cents: cents,
      description: postingDescription, original_description: postingDescription, currency: 'USD',
    }).select('id').single().abortSignal(signal));
    const input = { accountId: destination.id, currency: 'USD', rows: [
      { line: 2, date: fileDate, amountCents: cents, description: postingDescription },
      { line: 3, date: fileDate, amountCents: extraCents, description: extraDescription },
    ] };
    const read = async () => data(await secondClient.from('transactions')
      .select('id,date,amount_cents,description,category_id,category_overridden').eq('account_id', destination.id)
      .is('deleted_at', null).order('date').order('amount_cents').abortSignal(signal));
    const approvalFor = (stamp) => ({ approved: [2, 3], reviewedPossible: [2], reviewedPending: [], overrides: [2],
      reviewedOverrideEvidence: { 2: stamp }, ...(categorized ? { categoryReview: { destination, assignments: [{
        line: 2, categoryId: choice.id, name: choice.name, updatedAt: choice.updated_at,
        groupId: group.id, groupName: group.name, groupType: group.type,
      }] } } : {}) });

    const preview = await prepareCsvImport(owner, input, undefined, signal);
    assert.deepEqual(lines(preview.plan.possibleMatches), [2]);
    assert.deepEqual(lines(preview.plan.toImport), [3]);
    const originalEvidence = preview.plan.possibleMatchEvidence?.[2];
    assert.match(originalEvidence, /^[0-9a-f]{64}$/);
    const opening = await read();
    assert.equal(opening.length, 1);
    const editSnapshot = categorized ? await readEditor(owner, existing.id) : null;

    await setGate(true);
    // The direct edit holds just the posting row. The reviewed editor also
    // holds the account lock. In both cases the date stays one day from the file.
    const edit = categorized
      ? async () => ({ date: (await saveEditor(owner, editSnapshot, { date: after })).transaction.date })
      : async () => data(await service.from('transactions').update({ date: after }).eq('id', existing.id)
        .select('date').single().abortSignal(signal));
    const editing = edit().then((value) => ({ value }), (error) => ({ error }));
    let saving;
    try {
      await waitForLock('held', `${name} edit did not hold its uncommitted posting change`);
      saving = prepareCsvImport(secondClient, input, approvalFor(originalEvidence), signal)
        .then((value) => ({ value }), (error) => ({ error }));
      await waitForLock('rowBlocked', `${name} save did not wait for the edit's database lock`);
    } finally {
      if (!signal.aborted) await setGate(false);
    }
    const edited = await editing;
    assert.ifError(edited.error);
    assert.deepEqual(edited.value, { date: after });
    const outcome = await saving;
    assert.ifError(outcome.error);
    const rejected = outcome.value;
    assert.equal(rejected.changed, true);
    assert.equal(rejected.imported, 0);
    assert.deepEqual(lines(rejected.plan.possibleMatches), [2]);
    assert.deepEqual(lines(rejected.plan.toImport), [3]);
    assert.deepEqual(await read(), [{ ...opening[0], date: after }]);

    const refreshed = await prepareCsvImport(secondClient, input, undefined, signal);
    const changedEvidence = refreshed.plan.possibleMatchEvidence?.[2];
    assert.match(changedEvidence, /^[0-9a-f]{64}$/);
    assert.notEqual(changedEvidence, originalEvidence);
    assert.deepEqual(rejected.plan.possibleMatchEvidence, refreshed.plan.possibleMatchEvidence);
    const approval = approvalFor(changedEvidence);
    const lost = loseReply('import_reviewed_csv_transactions_v5');
    await assert.rejects(prepareCsvImport(client(readers.owner, lost.adapt), input, approval, signal));
    assert.equal(lost.committed, true);
    const written = await read();
    assert.equal(written.length, 3);
    assert.deepEqual(written[2], { ...opening[0], date: after });
    assert.deepEqual(written.slice(0, 2).map(({ id, ...entry }) => entry), [
      { date: fileDate, amount_cents: extraCents, description: extraDescription, category_id: null, category_overridden: false },
      { date: fileDate, amount_cents: cents, description: postingDescription,
        category_id: categorized ? choice.id : null, category_overridden: categorized },
    ]);
    const checked = await prepareCsvImport(secondClient, input, undefined, signal);
    assert.equal(checked.imported, 0);
    assert.deepEqual(lines(checked.plan.duplicates), [2, 3]);
    assert.deepEqual(await read(), written);
    const retry = await prepareCsvImport(secondClient, input, approval, signal);
    assert.equal(retry.changed, true);
    assert.equal(retry.imported, 0);
    assert.deepEqual(lines(retry.plan.duplicates), [2, 3]);
    assert.deepEqual(await read(), written);
  }
  console.log('Passed plain and categorized CSV override rejection after observed lock waits, lost replies, read-only recovery, and exact retries.');
}
