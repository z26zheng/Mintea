import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { withLedgerFixture } from '../scripts/local-ledger-fixture.mjs';
import { prepareCsvImport } from '../packages/core/src/db/import.ts';

// Disposable service only. Check for a receipt, never return its contents.
const fixtureSql = `
  create function public.fixture_has_statement_receipt(request uuid) returns boolean
    language sql stable security definer set search_path = '' as $$
      select exists (select from mintea_statement_import.receipts where request_id = request)
    $$;
  revoke all on function public.fixture_has_statement_receipt(uuid) from public, anon, authenticated;
  grant execute on function public.fixture_has_statement_receipt(uuid) to service_role;
`;
function data(reply) {
  assert.equal(reply.error == null, true, 'expected a successful fixture response');
  return reply.data;
}
function denied(reply) {
  assert.equal(reply.status, 400);
  assert.equal(reply.error?.code === '22023' &&
    reply.error.message === 'Remove any full payment card numbers before saving.' &&
    !reply.error.details && !reply.error.hint && !reply.data, true, 'expected a generic refusal');
}

test('old and current clients preserve isolated receipts, ledger totals and Undo across a refused statement', {
  skip: process.env.MINTEA_LOCAL_STATEMENT_TEXT !== '1',
}, async () => {
  await withLedgerFixture(async ({ client, service, readers: { owner, member, outsider } }) => {
    let sent = 0;
    const db = client(owner, transport => (...params) => { sent++; return transport(...params); });
    const { household_id } = data(await db.from('profiles').select('household_id').eq('id', owner.id).single());
    const accountId = randomUUID();
    const destination = { name: 'Local fixture', household_id, owner_user_id: owner.id, visibility: 'private',
      type: 'depository', is_manual: true, plaid_item_id: null, plaid_account_id: null };
    data(await service.from('accounts').insert({ id: accountId, ...destination, currency: 'USD', is_asset: true }));
    const requestId = randomUUID();
    const hasReceipt = async () => data(await service.rpc('fixture_has_statement_receipt', { request: requestId }));
    const entries = async (viewer = db) => data(await viewer.from('transactions')
      .select('id,amount_cents,updated_at').eq('account_id', accountId).is('deleted_at', null).order('amount_cents'));
    const date = '2026-12-18';
    const fixtureText = Array(4).fill(String(42).repeat(2)).join('—');
    const rows = [
      { line: 2, date, description: 'Tea', amountCents: -425 },
      { line: 3, date, description: 'Lunch', originalDescription: fixtureText, amountCents: -1875 },
    ];
    const input = { accountId, rows, currency: 'USD',
      bankStatement: { format: 'ofx', readerId: owner.id, requestId, destination } };
    const approval = { approved: [2, 3], reviewedPossible: [], reviewedPending: [], overrides: [] };
    const before = sent;
    for (const action of [undefined, approval, undefined]) {
      await assert.rejects(prepareCsvImport(db, input, action), /Possible full payment card number/);
    }
    assert.equal(sent, before, 'the current client must refuse before transport');

    // An older client can get as far as the API. It cannot persist a
    // single entry or claim a receipt for a partially accepted statement.
    const oldRows = rows.map(row => ({ line: row.line, date, description: row.description,
      original_description: row.originalDescription, amount_cents: row.amountCents }));
    const base = { p_account_id: accountId, p_currency: 'USD', p_rows: oldRows, p_approved_lines: [2, 3],
      p_reviewed_possible_lines: [], p_reviewed_pending_lines: [], p_override_lines: [] };
    denied(await db.rpc('import_reviewed_csv_transactions_v3', base).single());
    denied(await db.rpc('import_reviewed_bank_statement', { ...base, p_reader_id: owner.id, p_request_id: requestId,
      p_format: 'ofx', p_destination: destination }).single());
    assert.equal((await entries()).length, 0);
    assert.equal(await hasReceipt(), false);

    rows[1].originalDescription = 'Restaurant ending 8765';
    assert.equal((await prepareCsvImport(db, input)).imported, 0);
    assert.equal((await prepareCsvImport(db, input, approval)).imported, 2);
    assert.equal(await hasReceipt(), true);
    assert.equal((await prepareCsvImport(db, input)).imported, 0);
    const saved = await entries();
    assert.deepEqual(saved.map(row => row.amount_cents), [-1875, -425]);
    denied(await db.from('transactions').update({ notes: fixtureText }).eq('id', saved[0].id));
    assert.deepEqual(await entries(), saved);
    for (const reader of [member, outsider]) assert.equal((await entries(client(reader))).length, 0);

    const expense = data(await db.rpc('capture_manual_transaction', {
      p_household_id: household_id, p_request_id: randomUUID(), p_kind: 'expense', p_account_id: accountId,
      p_expected_account_visibility: 'private', p_currency: 'USD', p_date: date, p_amount_cents: 105,
      p_description: 'Local correction',
    }).single());
    const txn = (await entries()).find(row => row.id === expense.transaction_id);
    assert.ok(txn);
    const revision = { p_id: txn.id, p_revision: txn.updated_at };
    const accountRevision = data(await db.rpc('preview_manual_transaction_removal_undo', revision));
    const undoId = randomUUID();
    const removal = data(await db.rpc('remove_manual_transaction_with_undo',
      { ...revision, p_account_revision: accountRevision, p_request_id: undoId }).single());
    assert.equal(removal.status, 'removed');
    assert.deepEqual(await entries(), saved);
    data(await db.rpc('undo_manual_transaction_removal', { p_id: txn.id, p_request_id: undoId }));
    assert.deepEqual((await entries()).map(row => row.amount_cents), [-1875, -425, -105]);
    for (const reader of [member, outsider]) assert.equal((await entries(client(reader))).length, 0);
  }, AbortSignal.timeout(90_000), { fixtureSql, serviceAccess: true });
});
