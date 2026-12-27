import assert from 'node:assert/strict';

const postingDescription = 'Fictional concurrent CSV posting';

export const csvOverrideFixtureSql = `
  create trigger qa_pause_csv_override_edit after update of date, notes on public.transactions
    for each row when (old.description = '${postingDescription}'
      and (old.date, old.notes) is distinct from (new.date, new.notes))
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
  const reviewedCategory = (destination) => ({ destination, assignments: [{
    line: 2, categoryId: choice.id, name: choice.name, updatedAt: choice.updated_at,
    groupId: group.id, groupName: group.name, groupType: group.type,
  }] });
  const settle = (request) => request.then((value) => ({ value }), (error) => ({ error }));

  async function reviewDuringEdit({ name, edit, review, whileWaiting }) {
    await setGate(true);
    const editing = settle(edit());
    let reviewing;
    try {
      await waitForLock('held', `${name} edit did not hold its uncommitted posting change`);
      reviewing = settle(review());
      await waitForLock('rowBlocked', `${name} review did not wait for the edit's database lock`);
      await whileWaiting?.();
    } finally {
      if (!signal.aborted) await setGate(false);
    }
    const edited = await editing;
    assert.ifError(edited.error);
    const reviewed = await reviewing;
    assert.ifError(reviewed.error);
    return { edited: edited.value, review: reviewed.value };
  }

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
      reviewedOverrideEvidence: { 2: stamp }, ...(categorized ? { categoryReview: reviewedCategory(destination) } : {}) });

    const preview = await prepareCsvImport(owner, input, undefined, signal);
    assert.deepEqual(lines(preview.plan.possibleMatches), [2]);
    assert.deepEqual(lines(preview.plan.toImport), [3]);
    const originalEvidence = preview.plan.possibleMatchEvidence?.[2];
    assert.match(originalEvidence, /^[0-9a-f]{64}$/);
    const opening = await read();
    assert.equal(opening.length, 1);
    const editSnapshot = categorized ? await readEditor(owner, existing.id) : null;

    // The direct edit holds just the posting row. The reviewed editor also
    // holds the account lock. In both cases the date stays one day from the file.
    const edit = categorized
      ? async () => ({ date: (await saveEditor(owner, editSnapshot, { date: after })).transaction.date })
      : async () => data(await owner.from('transactions').update({ date: after }).eq('id', existing.id)
        .select('date').single().abortSignal(signal));
    const { edited, review: rejected } = await reviewDuringEdit({
      name, edit, review: () => prepareCsvImport(secondClient, input, approvalFor(originalEvidence), signal),
    });
    assert.deepEqual(edited, { date: after });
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
  // A notes edit holds only the original posting, leaving its match evidence
  // intact. The second posting changes its amount while the review is blocked.
  // Give the original the lower ID to verify the order of the row locks.
  for (const [index, categorized] of [false, true].entries()) {
    const name = categorized ? 'Categorized CSV new candidate' : 'Plain CSV new candidate';
    const destination = await account(owner, householdId, name, 'private');
    const original = `2dcd5000-f877-4b53-a000-00000000000${index * 2 + 1}`;
    const candidate = `2dcd5000-f877-4b53-a000-00000000000${index * 2 + 2}`;
    const accountPosting = {
      household_id: householdId, account_id: destination.id, currency: 'USD',
      date: before, description: postingDescription, original_description: postingDescription,
    };
    data(await service.from('transactions').insert([
      { ...accountPosting, id: original, amount_cents: cents },
      { ...accountPosting, id: candidate, amount_cents: cents - 1 },
    ]).abortSignal(signal));
    const input = { accountId: destination.id, currency: 'USD', rows: [
      { line: 2, date: fileDate, amountCents: cents, description: postingDescription },
    ] };
    const initial = await prepareCsvImport(owner, input, undefined, signal);
    assert.deepEqual(lines(initial.plan.possibleMatches), [2]);
    const stamp = initial.plan.possibleMatchEvidence[2];
    const approval = { approved: [2], reviewedPossible: [2], reviewedPending: [], overrides: [2],
      reviewedOverrideEvidence: { 2: stamp }, ...(categorized ? { categoryReview: reviewedCategory(destination) } : {}) };
    const { review: outcome } = await reviewDuringEdit({
      name,
      edit: async () => data(await owner.from('transactions').update({ notes: 'Hold the original posting' })
        .eq('id', original).select('id').single().abortSignal(signal)),
      review: () => prepareCsvImport(secondClient, input, approval, signal),
      whileWaiting: async () => {
        const changed = data(await client(readers.owner).from('transactions').update({ amount_cents: cents })
          .eq('id', candidate).select('amount_cents').single().abortSignal(signal));
        assert.equal(changed.amount_cents, cents);
      },
    });
    assert.equal(outcome.changed, true);
    assert.equal(outcome.imported, 0);
    assert.deepEqual(lines(outcome.plan.possibleMatches), [2]);
    assert.notEqual(outcome.plan.possibleMatchEvidence[2], stamp);
    const fresh = await prepareCsvImport(secondClient, input, undefined, signal);
    assert.deepEqual(outcome.plan.possibleMatchEvidence, fresh.plan.possibleMatchEvidence);
    const actual = data(await secondClient.from('transactions').select('id').eq('account_id', destination.id)
      .order('id').abortSignal(signal));
    assert.deepEqual(actual, [{ id: original }, { id: candidate }]);
  }

  for (const kind of ['preview', 'override', 'skip']) {
    const name = `CSV missing match during ${kind}`;
    const destination = await account(owner, householdId, name, 'private');
    const existing = data(await service.from('transactions').insert({
      household_id: householdId, account_id: destination.id, currency: 'USD',
      date: before, amount_cents: cents, description: postingDescription, original_description: postingDescription,
    }).select('id').single().abortSignal(signal));
    const input = { accountId: destination.id, currency: 'USD', rows: [
      { line: 2, date: fileDate, amountCents: cents, description: postingDescription },
      { line: 3, date: fileDate, amountCents: extraCents, description: extraDescription },
    ] };
    const initial = await prepareCsvImport(owner, input, undefined, signal);
    assert.deepEqual(lines(initial.plan.possibleMatches), [2]);
    const approval = kind === 'preview' ? undefined : kind === 'override' ? {
      approved: [2, 3], reviewedPossible: [2], reviewedPending: [], overrides: [2],
      reviewedOverrideEvidence: { 2: initial.plan.possibleMatchEvidence[2] },
    } : { approved: [3], reviewedPossible: [2], reviewedPending: [], overrides: [] };
    const movedDate = '2026-03-17';
    const { edited, review: outcome } = await reviewDuringEdit({
      name,
      edit: async () => data(await owner.from('transactions').update({ date: movedDate })
        .eq('id', existing.id).select('date').single().abortSignal(signal)),
      review: () => prepareCsvImport(secondClient, input, approval, signal),
    });
    assert.deepEqual(edited, { date: movedDate });
    assert.equal(outcome.changed, Boolean(approval));
    assert.equal(outcome.imported, 0);
    assert.deepEqual(lines(outcome.plan.toImport), [2, 3]);
    assert.deepEqual(lines(outcome.plan.possibleMatches), []);
    assert.deepEqual(outcome.plan.possibleMatchEvidence, {});
    const actual = data(await secondClient.from('transactions').select('id,date').eq('account_id', destination.id)
      .abortSignal(signal));
    assert.deepEqual(actual, [{ id: existing.id, date: movedDate }]);
  }
  console.log('Passed concurrent CSV evidence review, new and missing matches, lost replies, and exact retries.');
}
