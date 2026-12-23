import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';

const core = new URL('../packages/core/src/', import.meta.url);
const stale = { code: '40001' };

function loseReply(rpc) {
  let committed = false;
  return {
    get committed() { return committed; },
    adapt: (transport) => async (input, options) => {
      const response = await transport(input, options);
      const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
      if (!committed && url.pathname === `/rest/v1/rpc/${rpc}` && response.ok) {
        await response.arrayBuffer();
        committed = true;
        throw new TypeError('Simulated lost reply after the ledger write committed.');
      }
      return response;
    },
  };
}

async function checkLedger({ client, readers, memberAgain }, signal) {
  const source = (path) => import(new URL(`db/${path}.ts`, core));
  const { createManualAccount, fetchAccounts } = await source('accounts');
  const { captureManualTransaction } = await source('manualCapture');
  const { createCategory, fetchCategoryGroups } = await source('categories');
  const { createFamilyInvitation, previewFamilyInvitation, acceptReviewedFamilyInvitation } = await source('family');
  const { fetchFamilyReportRecipients } = await source('familyReports');
  const { fetchTransaction, applyReversibleLedgerBulkAction, checkLedgerCategoryUpdate, undoLedgerBulkChange } = await source('transactions');
  const { fetchManualDescriptionReview, replaceManualDescription } = await source('transactionEditor');

  const [owner, member, newcomer, outsider] = ['owner', 'member', 'newcomer', 'outsider'].map((name) => client(readers[name]));
  const home = async (who, id) => {
    const result = await who.from('profiles').select('household_id').eq('id', id).single();
    assert.ifError(result.error);
    return result.data.household_id;
  };
  const householdId = await home(owner, readers.owner.id);
  assert.equal(await home(member, readers.member.id), householdId);
  const outsiderHome = await home(outsider, readers.outsider.id);
  assert.notEqual(outsiderHome, householdId);
  const account = async (who, homeId, name, visibility) => {
    const expectedReaders = (await fetchFamilyReportRecipients(who, homeId)).map(({ membership_token }) => membership_token);
    return createManualAccount(who, { name, householdId: homeId, requestId: randomUUID(), type: 'depository', currency: 'USD',
      expectedDefaultCurrency: 'USD', expectedReaders, visibility, balanceCents: 170_000 });
  };
  const shared = await account(owner, householdId, 'Shared fixture checking', 'family');
  const reserve = await account(owner, householdId, 'Private fixture savings', 'private');
  const otherHousehold = await account(outsider, outsiderHome, 'Unrelated fixture checking', 'family');
  const expectAccounts = async (who, label, rows) => {
    // Query the table directly so an RPC's authorization cannot mask broken RLS.
    const result = await who.from('accounts').select('id,household_id').order('id');
    assert.ifError(result.error);
    const expected = rows.map(({ id, household_id }) => ({ id, household_id })).sort((a, b) => a.id.localeCompare(b.id));
    assert.deepEqual(result.data, expected, `${label} can read only permitted accounts in the current household`);
  };
  await expectAccounts(owner, 'Owner', [shared, reserve]);
  await expectAccounts(member, 'Family member', [shared]);
  await expectAccounts(outsider, 'Unrelated household', [otherHousehold]);
  await expectAccounts(newcomer, 'Invited reader before joining', []);
  const group = (await fetchCategoryGroups(owner)).find(({ household_id, type }) => household_id === householdId && type === 'expense');
  assert.ok(group);
  const category = (name) => createCategory(owner, { householdId, groupId: group.id, name });
  const before = await category('Fixture original category');
  const after = await category('Fixture changed category');
  const choice = { id: after.id, name: after.name, system_key: after.system_key, exclude_from_budget: after.exclude_from_budget,
    group_id: group.id, group_name: group.name, group_type: group.type };
  const date = new Date().toISOString().slice(0, 10);
  const expense = (who, accountId, description, categoryId) => captureManualTransaction(who, {
    householdId, requestId: randomUUID(), accountId, kind: 'expense', currency: 'USD', date,
    amountCents: 1234, description, categoryId,
  });
  const { transaction_id: first } = await expense(member, shared.id, 'Fixture original description', before.id);
  const { transaction_id: second } = await expense(owner, shared.id, 'Fixture comparison expense');
  const { transaction_id: hidden } = await expense(owner, reserve.id, 'Fixture private expense');
  const ids = [first, second];
  const read = (entries = ids) => Promise.all(entries.map((id) => fetchTransaction(owner, id)));
  const reviews = (who, entry) => fetchManualDescriptionReview(who, entry, signal);
  const change = (id, review, description) => ({ id, review, description, requestId: randomUUID() });
  const operation = async (entries = ids) => ({ action: 'categorize', expectedHidden: false, referenceId: after.id,
    rows: (await read(entries)).map(({ id, updated_at }) => ({ id, updated_at })),
    categoryReview: { requestId: randomUUID(), skipped: 0, choice } });

  const original = await read();
  const previousReview = await reviews(owner, original[0]);
  assert.equal(previousReview.scope, 'transaction');
  for (const other of [member, outsider]) {
    assert.equal(await reviews(other, original[0]), null);
    await assert.rejects(replaceManualDescription(other, change(first, previousReview, 'Not authorized')), stale);
  }
  await assert.rejects(reviews(client(null), original[0]));
  const invitation = await createFamilyInvitation(owner, readers.newcomer.email);
  const invitationReview = await previewFamilyInvitation(newcomer, invitation.token);
  await acceptReviewedFamilyInvitation(newcomer, invitation.token, invitationReview.revision);
  assert.equal(await home(newcomer, readers.newcomer.id), householdId);
  await expectAccounts(newcomer, 'New Family member', [shared]);
  console.log('Passed direct account reads for owners, Family members and unrelated households, before and after joining.');
  await assert.rejects(replaceManualDescription(owner, change(first, previousReview, 'Stale Family audience')), stale);
  const privateBatch = await operation([first, hidden]);
  await assert.rejects(applyReversibleLedgerBulkAction(member, privateBatch), stale);
  assert.deepEqual(await read(), original);

  const categoryReply = loseReply('apply_reviewed_ledger_categories');
  const attempted = await operation();
  const requestId = attempted.categoryReview.requestId;
  await assert.rejects(applyReversibleLedgerBulkAction(client(readers.member, categoryReply.adapt), attempted));
  assert.equal(categoryReply.committed, true);
  assert.notEqual(readers.member.session, memberAgain.session);
  const recoveredEditor = client(memberAgain);
  const committed = await read();
  assert.ok(committed.every(({ category_id }) => category_id === after.id));
  const receipt = await checkLedgerCategoryUpdate(recoveredEditor, requestId);
  assert.equal(receipt.changed.length, 2);
  assert.ok(receipt.undo_id);
  assert.deepEqual(await read(), committed);
  for (const other of [owner, newcomer, outsider]) {
    await assert.rejects(checkLedgerCategoryUpdate(other, requestId), stale);
    await assert.rejects(undoLedgerBulkChange(other, receipt.undo_id), stale);
  }
  const undone = await undoLedgerBulkChange(recoveredEditor, receipt.undo_id);
  assert.deepEqual(await undoLedgerBulkChange(recoveredEditor, receipt.undo_id), undone);
  const withoutRevision = ({ updated_at, ...entry }) => entry;
  assert.deepEqual((await read()).map(withoutRevision), original.map(withoutRevision));
  console.log('Passed read-only recovery and exact Undo after a lost batch reply, including Family and household isolation.');

  const again = await operation();
  const currentReceipt = await applyReversibleLedgerBulkAction(member, again);
  const classified = await read();
  const replacement = change(first, await reviews(owner, classified[0]), 'Fixture replacement description');
  const descriptionReply = loseReply('replace_reviewed_manual_description');
  await assert.rejects(replaceManualDescription(client(readers.owner, descriptionReply.adapt), replacement));
  assert.equal(descriptionReply.committed, true);
  const written = await read();
  assert.notEqual(written[0].updated_at, classified[0].updated_at);
  assert.deepEqual(written.map(withoutRevision), [{ ...withoutRevision(classified[0]), description: replacement.description,
    original_description: replacement.description }, withoutRevision(classified[1])]);
  await replaceManualDescription(owner, replacement);
  assert.deepEqual(await read(), written);
  await assert.rejects(replaceManualDescription(owner, { ...replacement, description: 'Different retry text' }), stale);
  await assert.rejects(checkLedgerCategoryUpdate(member, again.categoryReview.requestId), stale);
  await assert.rejects(undoLedgerBulkChange(member, currentReceipt.undo_id), stale);
  assert.deepEqual(await read(), written);
  console.log('Passed description replacement after a Family review, exact retry after a lost reply, and invalidation of the earlier category Undo.');

  const transfer = { householdId, requestId: randomUUID(), accountId: shared.id, destinationAccountId: reserve.id,
    kind: 'transfer', currency: 'USD', date, amountCents: 4567, description: 'Fixture original transfer' };
  const captured = await captureManualTransaction(owner, transfer);
  const pairIds = [captured.transaction_id, captured.counterpart_id];
  assert.ok(pairIds[1]);
  const pair = await read(pairIds);
  const pairReview = await reviews(owner, pair[1]);
  assert.equal(pairReview.scope, 'transfer');
  assert.equal(pairReview.current_visibility, 'private');
  assert.equal(pairReview.counterpart_visibility, 'shared');
  assert.equal(await reviews(member, pair[0]), null);
  const changedPair = change(pairIds[1], pairReview, 'Fixture relabeled transfer');
  const balance = async () => (await fetchAccounts(owner)).filter(({ id }) => [shared.id, reserve.id].includes(id))
    .map(({ id, current_balance_cents }) => [id, current_balance_cents]);
  const opening = await balance();
  await replaceManualDescription(owner, changedPair);
  assert.deepEqual((await read(pairIds)).map(withoutRevision), pair.map((entry) => ({ ...withoutRevision(entry),
    description: changedPair.description, original_description: changedPair.description })));
  assert.deepEqual(await balance(), opening);
  assert.deepEqual(await captureManualTransaction(owner, transfer), captured);
  console.log('Passed paired transfer description replacement with the original amounts, balances and capture IDs.');
}

if (process.env.MINTEA_LOCAL_LEDGER_QA !== '1') {
  console.error('Set MINTEA_LOCAL_LEDGER_QA=1 to run the disposable ledger integration check. See CONTRIBUTING.md.');
  process.exitCode = 1;
} else {
  const stop = new AbortController();
  const interrupt = () => stop.abort();
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);
  // The app uses Metro for extensionless TypeScript imports.
  const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
    if (context.parentURL?.startsWith(core.href) && specifier.startsWith('.') && !specifier.endsWith('.ts')) {
      const source = new URL(`${specifier}.ts`, context.parentURL);
      return nextResolve(existsSync(source) ? source.href : new URL(`${specifier}/index.ts`, context.parentURL).href, context);
    }
    return nextResolve(specifier, context);
  } });
  try {
    const { withLedgerFixture } = await import('./local-ledger-fixture.mjs');
    await withLedgerFixture((fixture) => checkLedger(fixture, stop.signal), stop.signal);
  } catch (error) {
    console.error(stop.signal.aborted ? 'Local ledger integration check interrupted.' : `Local ledger integration check failed. ${error.message}`);
    process.exitCode = 1;
  } finally {
    hooks.deregister();
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
  }
}
