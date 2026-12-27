import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

const moduleUrl = new URL('../packages/core/src/db/familyReports.ts', import.meta.url).href;
const stubs = {
  './client': 'export function unwrap(result) { return result.data; }',
  './reports': 'export function fetchReportPeriod(client, range, includeTags, scope) { return client.readPeriod(range, includeTags, scope); }',
};
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  if (context.parentURL !== moduleUrl) return nextResolve(specifier, context);
  const stub = stubs[specifier];
  return stub ? { url: `data:text/javascript,${encodeURIComponent(stub)}`, shortCircuit: true } : nextResolve(specifier + '.ts', context);
} });
const { fetchFamilyReportPeriod } = await import(moduleUrl);
hooks.deregister();

const account = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1';
const view = { grouping: 'category', period: { preset: 'thisMonth' }, currency: 'USD',
  filters: { accountIds: [account], categoryIds: [], tagIds: [], merchantIds: [] } };
const period = { start: '2026-12-01', end: '2026-12-21' };

function fixture(verifications) {
  let checks = 0;
  let ledgerReads = 0;
  return {
    get counts() { return { checks, ledgerReads }; },
    rpc(name, args) {
      assert.equal(name, 'list_family_report_views');
      assert.deepEqual(args, { p_household_id: 'family', p_report_id: 'report' });
      const settings = verifications[checks++];
      return Promise.resolve({ data: settings ? [{ id: 'report', name: 'Published', mine: false, settings }] : [] });
    },
    async readPeriod(range, includeTags, scope) {
      ledgerReads++;
      assert.deepEqual(range, period);
      assert.equal(includeTags, true);
      assert.deepEqual(scope, { householdId: 'family', accountIds: new Set([account]), familyOnly: true, exactSubset: true, currency: 'USD', signal: undefined });
      return { transactions: [{ id: 'posted' }] };
    },
  };
}

test('Family activity reads recheck the publication both before and after reading only its selected account IDs', async () => {
  const client = fixture([view, view]);
  const data = await fetchFamilyReportPeriod(client, 'family', 'report', view, period);
  assert.deepEqual(data.transactions, [{ id: 'posted' }]);
  assert.deepEqual(client.counts, { checks: 2, ledgerReads: 1 });
  const withdrawn = fixture([null]);
  await assert.rejects(fetchFamilyReportPeriod(withdrawn, 'family', 'report', view, period), /no longer available/);
  assert.deepEqual(withdrawn.counts, { checks: 1, ledgerReads: 0 });
  const revokedDuringRead = fixture([view, null]);
  await assert.rejects(fetchFamilyReportPeriod(revokedDuringRead, 'family', 'report', view, period), /no longer available/);
  assert.deepEqual(revokedDuringRead.counts, { checks: 2, ledgerReads: 1 });
});
