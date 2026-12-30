import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { createClient } from '@supabase/supabase-js';

const coreSource = new URL('../packages/core/src/', import.meta.url).href;
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  const coreImport = context.parentURL?.startsWith(coreSource) && specifier.startsWith('.') && !specifier.endsWith('.mjs') && !specifier.endsWith('.ts');
  return nextResolve(coreImport ? `${specifier}.ts` : specifier, context);
} });
const { fetchCategories, fetchCategoryGroups, fetchTransactionMerchantOptions } = await import('../packages/core/src/db/categories.ts');
const { createTag, fetchTagsWithUsage } = await import('../packages/core/src/db/tags.ts');
const { fetchSavedReports } = await import('../packages/core/src/db/savedReports.ts');
const { fetchFamilyReports } = await import('../packages/core/src/db/familyReports.ts');
const { fetchTransactionRules } = await import('../packages/core/src/db/transactionRules.ts');
hooks.deregister();

const COUNT = 1002;
const catalog = Array.from({ length: COUNT }, (_, index) => ({
  id: String(index).padStart(4, '0'),
  name: `Name ${index}`,
  display_order: COUNT - index,
}));
const usage = catalog.map(({ id }, index) => ({ tag_id: id, transaction_count: index === COUNT - 1 ? 5 : 0 }));

function pagedQuery(rows) {
  let key;
  let cursor;
  let limit;
  return {
    select() { return this; },
    eq(column, value) { assert.equal(column, 'household_id'); assert.equal(value, 'home'); return this; },
    order(column) { key = column; return this; },
    gt(column, after) { assert.equal(column, key); cursor = after; return this; },
    limit(size) { limit = size; return this; },
    then(resolve) {
      assert.ok(key && limit);
      return Promise.resolve({ data: rows.filter((row) => !cursor || row[key] > cursor).slice(0, Math.min(300, limit)) }).then(resolve);
    },
  };
}

const client = {
  from: () => pagedQuery(catalog),
  rpc: (name) => pagedQuery(name === 'tag_usage_counts' ? usage : catalog),
};

test('reference catalogs continue after short pages and include rows beyond 1,000', async () => {
  for (const load of [fetchCategories, fetchCategoryGroups]) {
    const rows = await load(client);
    assert.equal(rows.length, COUNT);
    assert.equal(rows[0].id, catalog.at(-1).id);
  }
  assert.equal((await fetchTransactionMerchantOptions(client, 'transaction')).length, COUNT);
  const tags = await fetchTagsWithUsage(client);
  assert.equal(tags.length, COUNT);
  assert.equal(tags[0].id, catalog.at(-1).id);
  assert.equal(tags[0].transactionCount, 5);
});

test('a new tag passes its deadline through the Supabase insert and returns the selected row', async () => {
  const controller = new AbortController();
  const row = { id: 'tag-id', household_id: 'fictional-home', name: 'Books', color: 'teal' };
  const calls = [];
  const client = createClient('https://local.example.test', 'synthetic-key', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: async (url, opts) => {
      calls.push({ route: new URL(url).pathname, method: opts.method, body: JSON.parse(opts.body), signal: opts.signal });
      return Response.json(row);
    } },
  });
  for (const signal of [controller.signal, undefined]) {
    const created = await createTag(client, { householdId: row.household_id, name: row.name }, signal);
    assert.deepEqual(created, row);
    const request = calls.at(-1);
    assert.equal(request.route, '/rest/v1/tags');
    assert.equal(request.method, 'POST');
    assert.deepEqual(request.body, { household_id: row.household_id, name: row.name });
    if (signal) {
      assert.ok(request.signal);
      controller.abort();
      assert.equal(request.signal.aborted, true);
    }
  }
  assert.equal(calls.length, 2);
});

test('a tag usage mismatch does not display an unknown count as zero', async () => {
  const stale = { ...client, rpc: () => pagedQuery(usage.slice(0, -1)) };
  await assert.rejects(fetchTagsWithUsage(stale), /Tags changed while loading/);
});

test('personal and Family report selectors can find views beyond the first server page', async () => {
  for (const read of [fetchFamilyReports, fetchSavedReports]) {
    const reports = await read(client, 'home');
    assert.equal(reports.length, COUNT);
    assert.ok(reports.some(({ id }) => id === catalog.at(-1).id));
    assert.equal(reports[0].name, 'Name 0');
  }
});

test('a source transaction can find its existing rule past the gateway cap', async () => {
  const rows = catalog.map((row, index) => ({ ...row, created_at: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString() }));
  const rules = await fetchTransactionRules({ from: () => pagedQuery(rows) });
  assert.equal(rules.length, COUNT);
  assert.deepEqual(rules.find(({ id }) => id === catalog.at(-1).id), rows.at(-1));
  assert.equal(rules[0].id, catalog.at(-1).id);
});
