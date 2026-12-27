import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const core = new URL('../packages/core/src/', import.meta.url);

export async function checkManualAccountRules({ client, readers, householdId, account, expense, category, group, date, loseReply, signal }) {
  const { unwrap } = await import(new URL('db/client.ts', core));
  const { prepareCsvImport } = await import(new URL('db/import.ts', core));
  const { captureManualTransaction, checkManualRecording } = await import(new URL('db/manualCapture.ts', core));
  const { createTag } = await import(new URL('db/tags.ts', core));
  const { fetchTransactionEditorSnapshot } = await import(new URL('db/transactionEditor.ts', core));
  const { createManualAccountRule, fetchTransactionRules, setTransactionRuleEnabled, updateTransactionRuleSettings } =
    await import(new URL('db/transactionRules.ts', core));
  const { buildImportRows, detectColumns, parseTransactionCsvFile } = await import(new URL('domain/csvImport.ts', core));
  const { manualAccountRuleSource } = await import(new URL('domain/manualAccountRule.ts', core));
  const { parseOfxStatement } = await import(new URL('domain/ofxStatement.ts', core));

  const owner = client(readers.owner);
  const destination = await account(owner, householdId, 'Private rule checking fixture', 'private');
  const ruleCategory = await category('Rule fixture books');
  const explicitCategory = await category('Rule fixture gifts');
  const tag = await createTag(owner, { householdId, name: 'Rule fixture receipt' });
  const payee = 'Fictional Fox Bookshop';
  const capture = (categoryId) => expense(owner, destination, payee, categoryId).then(({ transaction_id }) => transaction_id);
  const snapshot = (id) => fetchTransactionEditorSnapshot(owner, id, signal);
  const expectClassification = async (id, categoryId, tagIds) => {
    const { transaction, context } = await snapshot(id);
    assert.equal(transaction.category_id, categoryId);
    assert.deepEqual(context.tag_ids, tagIds);
  };

  const earlier = await capture();
  await expectClassification(earlier, null, []);
  const sourceId = await capture(ruleCategory.id);
  const review = manualAccountRuleSource((await snapshot(sourceId)).transaction, destination, readers.owner.id, group.type);
  assert.ok(review);
  const actions = { merchantId: null, categoryId: ruleCategory.id, tagId: tag.id, flagForReview: true };
  const lost = loseReply('create_manual_account_rule');
  await assert.rejects(createManualAccountRule(client(readers.owner, lost.adapt), review, actions, signal));
  assert.equal(lost.committed, true);

  const rules = async (reader) => (await fetchTransactionRules(reader, signal)).filter(({ account_id }) => account_id === destination.id);
  const [rule] = await rules(owner);
  assert.ok(rule);
  assert.equal(rule.manual_account_only, true);
  assert.equal(rule.enabled, true);
  assert.equal(rule.match_description, payee);
  assert.equal(rule.match_direction, 'outflow');
  assert.equal(rule.match_currency, 'USD');
  assert.equal(rule.category_id, ruleCategory.id);
  assert.equal(rule.tag_id, tag.id);
  const settings = { direction: 'outflow', minimum: null, maximum: null, currency: 'CAD', flagForReview: false };
  await assert.rejects(updateTransactionRuleSettings(owner, rule, settings), /manual account currency/i);
  assert.equal((await rules(owner))[0].updated_at, rule.updated_at);
  await assert.rejects(createManualAccountRule(owner, review, actions, signal), /rule already exists/i);
  assert.deepEqual((await rules(owner)).map(({ id }) => id), [rule.id]);
  for (const reader of [readers.member, readers.outsider]) assert.deepEqual(await rules(client(reader)), []);

  await expectClassification(await capture(), ruleCategory.id, [tag.id]);
  await expectClassification(await capture(explicitCategory.id), explicitCategory.id, [tag.id]);

  const skipped = {
    householdId, requestId: randomUUID(), kind: 'expense', accountId: destination.id, accountVisibility: 'private',
    currency: 'USD', date, amountCents: 2357, description: payee, notes: 'Fictional exception', skipSavedRules: true,
  };
  const lostCapture = loseReply('capture_manual_transaction');
  await assert.rejects(captureManualTransaction(client(readers.owner, lostCapture.adapt), skipped, signal));
  assert.equal(lostCapture.committed, true);
  const { transaction_id: skippedId } = await captureManualTransaction(owner, skipped, signal);
  assert.equal(await checkManualRecording(owner, householdId, skipped.requestId, signal), skippedId);
  await assert.rejects(captureManualTransaction(owner, { ...skipped, skipSavedRules: false }, signal), { code: '23505' });
  const skippedRows = unwrap(await owner.from('transactions').select('id')
    .eq('account_id', destination.id).eq('amount_cents', -2357).abortSignal(signal));
  assert.deepEqual(skippedRows, [{ id: skippedId }]);
  await expectClassification(skippedId, null, []);
  const skippedEntry = (await snapshot(skippedId)).transaction;
  assert.equal(skippedEntry.notes, skipped.notes);
  assert.equal(skippedEntry.needs_review, false);
  const nextMatch = await capture();
  await expectClassification(nextMatch, ruleCategory.id, [tag.id]);
  assert.equal((await snapshot(nextMatch)).transaction.needs_review, true);

  const qfx = `<?xml version="1.0" encoding="UTF-8"?>
<?OFX OFXHEADER="200" VERSION="203" SECURITY="NONE"?>
<OFX><BANKMSGSRSV1><STMTTRNRS><STATUS><CODE>0</CODE></STATUS><STMTRS>
  <CURDEF>USD</CURDEF><BANKACCTFROM><ACCTID>fixture-rule-checking</ACCTID><ACCTTYPE>CHECKING</ACCTTYPE></BANKACCTFROM>
  <BANKTRANLIST><STMTTRN><TRNTYPE>DEBIT</TRNTYPE><DTPOSTED>${date.replaceAll('-', '')}</DTPOSTED>
    <TRNAMT>-17.89</TRNAMT><FITID>fixture-rule-purchase</FITID><NAME>${payee}</NAME>
  </STMTTRN></BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;
  const parse = ({ grid, lines, currency = 'USD' }) => {
    const { rows, problems } = buildImportRows(grid, detectColumns(grid[0]), {
      lines, currency, dateOrder: 'iso', amountSign: 'positive-inflow', amountFormat: 'decimal-point',
    });
    assert.deepEqual(problems, []);
    assert.equal(rows.length, 1);
    return { accountId: destination.id, currency, rows };
  };
  const importRowIds = (amountCents) => owner.from('transactions').select('id').eq('account_id', destination.id)
    .eq('amount_cents', amountCents).abortSignal(signal).then(unwrap).then((rows) => rows.map(({ id }) => id));
  const approve = (line) => ({ approved: [line], reviewedPossible: [], reviewedPending: [], overrides: [] });
  const statement = {
    ...parse(parseOfxStatement(qfx, 100)),
    bankStatement: { format: 'qfx', readerId: readers.owner.id, requestId: randomUUID(), destination },
  };
  const [statementRow] = statement.rows;
  const preview = await prepareCsvImport(owner, statement, undefined, signal);
  assert.equal(preview.statementSaved, false);
  assert.equal(preview.imported, 0);
  assert.deepEqual(preview.plan.toImport.map(({ line }) => line), [statementRow.line]);
  assert.deepEqual(await importRowIds(statementRow.amountCents), []);
  const saved = await prepareCsvImport(owner, statement, approve(statementRow.line), signal);
  assert.equal(saved.statementSaved, true);
  assert.equal(saved.imported, 1);
  const statementIds = await importRowIds(statementRow.amountCents);
  assert.equal(statementIds.length, 1);
  await expectClassification(statementIds[0], ruleCategory.id, [tag.id]);

  // The reviewed CSV flow accepts explicit categories before the file is saved.
  const csv = parse(parseTransactionCsvFile(`Date,Description,Amount\n${date},${payee},-27.91`));
  const [csvRow] = csv.rows;
  const categorized = await prepareCsvImport(owner, csv, {
    ...approve(csvRow.line),
    categoryReview: { destination, assignments: [{ line: csvRow.line, categoryId: explicitCategory.id,
      name: explicitCategory.name, updatedAt: explicitCategory.updated_at, groupId: group.id, groupName: group.name, groupType: group.type }] },
  }, signal);
  assert.equal(categorized.imported, 1);
  const csvIds = await importRowIds(csvRow.amountCents);
  assert.equal(csvIds.length, 1);
  await expectClassification(csvIds[0], explicitCategory.id, [tag.id]);
  await expectClassification(earlier, null, []);
  await expectClassification(sourceId, ruleCategory.id, []);

  const paused = await setTransactionRuleEnabled(owner, rule.id, false, rule.updated_at);
  assert.equal(paused.enabled, false);
  await expectClassification(await capture(), null, []);
  console.log('Passed private manual rules, capture exceptions and retries, future capture and QFX, reviewed categories, pause and reader isolation.');
}
