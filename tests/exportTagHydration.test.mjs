import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { createClient } from '@supabase/supabase-js';

const core = new URL('../packages/core/src/', import.meta.url);
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  const extensionless = context.parentURL?.startsWith(core.href) && specifier.startsWith('.') && !specifier.endsWith('.mjs') && !specifier.endsWith('.ts');
  return nextResolve(extensionless ? `${specifier}.ts` : specifier, context);
} });
const { fetchReportPeriod } = await import(new URL('db/reports.ts', core));
const { fetchTransactionsForExport } = await import(new URL('db/export.ts', core));
const { buildBusinessStatement } = await import(new URL('domain/businessStatement.ts', core));
const { collectBudgetTagSpending } = await import(new URL('domain/budgetTagPlans.ts', core));
const { EMPTY_REPORT_FILTERS } = await import(new URL('domain/reports.ts', core));
const { toCsv, transactionExportColumns } = await import(new URL('domain/csv.ts', core));
hooks.deregister();

const uuid = (value) => `66000000-0000-4000-8000-${String(value).padStart(12, '0')}`;
const householdId = uuid(1);
const account = { id: uuid(2), household_id: householdId, name: 'Checking', is_hidden: false, deleted_at: null, currency: 'USD' };
const category = { id: uuid(3), household_id: householdId, name: 'Repairs', group_id: uuid(4) };
const group = { id: uuid(4), household_id: householdId, name: 'Expenses', type: 'expense' };
const entryId = uuid(6);
const tags = Array.from({ length: 1002 }, (_, index) => ({ id: uuid(1000 + index), household_id: householdId, name: `Tag ${index}` }));
const qualifier = tags.at(-1);
const assignments = tags.map(({ id }) => ({ transaction_id: entryId, tag_id: id }));
const date = '2026-12-21';
const range = { start: '2026-12-01', end: '2026-12-31' };
const scope = { householdId, accountIds: new Set([account.id]) };
const transaction = {
  id: entryId, date, account_id: account.id, household_id: householdId, category_id: category.id, currency: 'USD',
  amount_cents: -389, description: 'Repair', is_hidden: false, is_pending: false, has_splits: false,
  deleted_at: null, parent_id: null, transfer_pair_id: null,
  transaction_tags: assignments.slice(0, 1000), ledger_merchant: null,
};

function fixture({ assignmentsRead = assignments, catalog = tags, onAssignmentPage, entry = transaction } = {}) {
  const calls = [];
  const db = createClient('http://localhost', 'test', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (url, options) => {
      const request = new URL(url);
      const table = request.pathname.split('/').at(-1);
      const after = request.searchParams.get('or');
      const afterId = request.searchParams.get('id')?.slice(3);
      const limit = Number(request.searchParams.get('limit')) || 1000;
      calls.push({ table, after, afterId, signal: options.signal });
      if (table === 'transaction_tags') {
        onAssignmentPage?.(after, options.signal);
        const lastTag = after?.match(/tag_id\.gt\.([^\)]+)/)?.[1];
        const values = lastTag ? assignmentsRead.filter(({ tag_id }) => tag_id > lastTag) : assignmentsRead;
        return Response.json(values.slice(0, limit));
      }
      if (table === 'transactions') return Response.json(after || afterId ? [] : [entry]);
      const rows = { categories: [category], category_groups: [group], tags: catalog, merchants: [], accounts: [account] }[table];
      assert.ok(rows, table);
      const values = rows.filter(({ id }) => !afterId || id > afterId).slice(0, limit);
      return Response.json(values, { headers: table === 'accounts' ? { 'content-range': '0-0/1' } : {} });
    } },
  });
  return { db, calls };
}

test('a qualifying tag past the embed limit participates in Business, tag budgets, and CSV output', async () => {
  const reportFixture = fixture();
  const data = await fetchReportPeriod(reportFixture.db, range, true, scope);
  assert.equal(data.transactions[0].tags.length, 1002);
  assert.equal(data.transactions[0].tags.at(-1).id, qualifier.id);
  const statement = buildBusinessStatement({ data, range, ...scope, currency: 'USD',
    filters: { ...EMPTY_REPORT_FILTERS, tagIds: [qualifier.id] } });
  assert.equal(statement.expenseCents, 389);
  assert.equal(collectBudgetTagSpending(data, range, scope).get(qualifier.id).transactions[0].id, entryId);
  assert.equal(reportFixture.calls.filter(({ table }) => table === 'transaction_tags').length, 3);

  const progress = [];
  const exported = await fetchTransactionsForExport(fixture().db, { onProgress: (value) => progress.push(value) });
  assert.equal(exported[0].tags.length, 1002);
  assert.match(toCsv(exported, transactionExportColumns()), new RegExp(qualifier.name));
  assert.deepEqual(progress.at(-1), { loaded: 1, done: true });
});

test('read failures and cancellations never publish a report or CSV with partial tags', async () => {
  const missing = fixture({ assignmentsRead: assignments.slice(1) });
  await assert.rejects(fetchReportPeriod(missing.db, range, true, scope), /Transaction tags changed/);
  await assert.rejects(fetchTransactionsForExport(fixture({ catalog: tags.slice(0, -1) }).db), /tag access changed/);
  await assert.rejects(fetchReportPeriod(fixture({ catalog: tags.slice(0, -1) }).db, range, true, scope), /Transaction tags changed/);

  const report = new AbortController();
  const csv = new AbortController();
  const progress = [];
  const onSecondPage = (controller) => (after, signal) => {
    assert.equal(signal, controller.signal);
    if (after) controller.abort();
  };
  const canceledReport = fixture({ onAssignmentPage: onSecondPage(report) });
  const canceledCsv = fixture({ onAssignmentPage: onSecondPage(csv) });
  await assert.rejects(fetchReportPeriod(canceledReport.db, range, true, { ...scope, signal: report.signal }), { name: 'AbortError' });
  await assert.rejects(fetchTransactionsForExport(canceledCsv.db, {
    signal: csv.signal, onProgress: (value) => progress.push(value),
  }), { name: 'AbortError' });
  assert.deepEqual(progress, [{ loaded: 1, done: false }]);
  assert.equal(canceledCsv.calls.filter(({ table }) => table === 'transaction_tags').length, 2);
});

test('ordinary tag embeds and reports without tags skip the extra assignment query', async () => {
  const small = fixture({ entry: { ...transaction, transaction_tags: assignments.slice(0, 2) } });
  assert.equal((await fetchReportPeriod(small.db, range, true, scope)).transactions[0].tags.length, 2);
  assert.equal((await fetchTransactionsForExport(small.db))[0].tags.length, 2);
  assert.equal(small.calls.filter(({ table }) => table === 'transaction_tags').length, 0);
  const withoutTags = fixture({ entry: { ...transaction, transaction_tags: undefined } });
  assert.equal((await fetchReportPeriod(withoutTags.db, range, false, scope)).transactions[0].tags.length, 0);
  assert.equal(withoutTags.calls.filter(({ table }) => table === 'transaction_tags').length, 0);
});
