import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { readDatabasePages } from '../supabase/functions/_shared/readDatabasePages.ts';

const core = new URL('../packages/core/src/', import.meta.url);
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  if (context.parentURL?.startsWith(core.href) && specifier.startsWith('.') && !specifier.endsWith('.mjs') && !specifier.endsWith('.ts')) {
    return nextResolve(specifier + '.ts', context);
  }
  return nextResolve(specifier, context);
} });
const { fetchTagsForTransactions } = await import(new URL('db/tags.ts', core));
const { fetchTransactionsPage } = await import(new URL('db/transactions.ts', core));
const { fetchActivitySavedSearches, openActivitySavedSearch, saveActivitySavedSearch } =
  await import(new URL('db/activitySavedSearch.ts', core));
const { fetchPlaidActivityReviews } = await import(new URL('plaid/index.ts', core));
hooks.deregister();

const id = (value) => `89000000-0000-4000-8000-${String(value).padStart(12, '0')}`;
const client = (fetch) => createClient('http://localhost', 'test', {
  auth: { persistSession: false, autoRefreshToken: false },
  global: { fetch },
});

test('a short bank review response continues until empty and a later failure never returns a partial review list', async () => {
  const rows = Array.from({ length: 1023 }, (_, index) => ({
    id: id(index), created_at: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
    state: index % 2 === 0 ? 'pending' : 'applied',
  }));
  const calls = [];
  let failLater = false;
  const db = client(async (url, request) => {
    assert.equal(new URL(url).pathname, '/rest/v1/rpc/read_plaid_activity_review_page');
    const { p_after_id, p_limit } = JSON.parse(request.body);
    calls.push(p_after_id);
    if (failLater && p_after_id) return Response.json({ message: 'Second page failed' }, { status: 500 });
    return Response.json(rows.filter(({ id }) => p_after_id === null || id > p_after_id).slice(0, Math.min(p_limit, 67)));
  });
  const result = await fetchPlaidActivityReviews(db);
  assert.deepEqual(result, rows.toReversed());
  assert.equal(calls.at(-1), rows.at(-1).id);
  failLater = true;
  await assert.rejects(fetchPlaidActivityReviews(db), /Second page failed/);
});

test('Edge bank reads continue after short pages and reject a repeated database cursor', async () => {
  const rows = Array.from({ length: 1201 }, (_, index) => ({ id: id(index) }));
  const result = await readDatabasePages(async (cursor, limit) =>
    rows.filter((row) => cursor === null || row.id > cursor).slice(0, Math.min(limit, 318)));
  assert.deepEqual(result, rows);
  await assert.rejects(readDatabasePages(async () => [rows[0]]), /out of order/);
});

test('tag assignments paginate by both keys and keep large ID filters bounded', async () => {
  const txIds = Array.from({ length: 52 }, (_, index) => id(index));
  const rows = txIds.flatMap((transaction_id, index) => Array.from({ length: index === 0 ? 1201 : 1 }, (_, t) => ({
    transaction_id, tag_id: id(10000 + t),
  })));
  const db = client(async (url) => {
    const request = new URL(url);
    const params = request.searchParams;
    if (request.pathname.endsWith('/transactions')) {
      return Response.json([{ id: txIds[0], date: '2026-12-21', transaction_tags: rows.slice(0, 1000) }]);
    }
    const filterIds = params.get('transaction_id').slice(4, -1).split(',');
    assert.ok(filterIds.length <= 50);
    assert.equal(params.get('order'), 'transaction_id.asc,tag_id.asc');
    const after = params.get('or');
    const cursor = after?.match(/transaction_id\.gt\.([^,]+).*tag_id\.gt\.([^\)]+)/)?.slice(1).join('/');
    const result = rows.filter((row) => filterIds.includes(row.transaction_id)
      && (!cursor || `${row.transaction_id}/${row.tag_id}` > cursor));
    return Response.json(result.slice(0, Math.min(1000, Number(params.get('limit')))));
  });
  const result = await fetchTagsForTransactions(db, [...txIds, txIds[0]]);
  assert.equal(result.size, 52);
  assert.equal(result.get(txIds[0]).length, 1201);
  assert.equal(result.get(txIds[0]).at(-1), id(11200));
  assert.deepEqual(result.get(txIds.at(-1)), [id(10000)]);
  const page = await fetchTransactionsPage(db, { filters: { includeRowReferences: true } });
  assert.equal(page.tagIdsByTransaction[txIds[0]].length, 1201);
});

test('the direct ledger keeps exact timestamp ties and reaches the next date even if the cursor row disappears', async () => {
  const date = '2026-12-21';
  const time = (micros) => `2026-12-21T09:15:04.${micros}+00:00`;
  let rows = [
    { id: id(2), date, created_at: time('123457') },
    { id: id(5), date, created_at: time('123456') },
    { id: id(4), date, created_at: time('123456') },
    { id: id(6), date, created_at: time('123455') },
    { id: id(3), date: '2026-12-20', created_at: time('999999') },
  ];
  const limits = [];
  const seeks = [];
  const db = client(async (url) => {
    const endpoint = new URL(url);
    assert.equal(endpoint.pathname, '/rest/v1/transactions');
    const params = endpoint.searchParams;
    const limit = Number(params.get('limit'));
    limits.push(limit);
    assert.equal(params.get('order'), 'date.desc,created_at.desc,id.desc');
    const seek = params.get('or');
    seeks.push(seek);
    const after = seek?.match(/date\.lt\.([^,]+).*created_at\.eq\."([^"]+)".*id\.lt\.([\w-]+)/);
    const matching = after ? rows.filter((row) => row.date < after[1] || (row.date === after[1] &&
      (row.created_at < after[2] || (row.created_at === after[2] && row.id < after[3])))) : rows;
    return Response.json(matching.slice(Number(params.get('offset')), Number(params.get('offset')) + limit));
  });
  const first = await fetchTransactionsPage(db, { pageSize: 2 });
  assert.deepEqual(first.nextCursor, { id: id(5), date, activity_recorded_at: time('123456'), activity_purchase_id: id(5) });
  rows = rows.filter((row) => row.id !== first.nextCursor.id);
  const second = await fetchTransactionsPage(db, { pageSize: 2, after: first.nextCursor });
  const third = await fetchTransactionsPage(db, { pageSize: 2, after: second.nextCursor });
  assert.deepEqual(first.transactions.map(({ id }) => id), [id(2), id(5)]);
  assert.deepEqual(second.transactions.map(({ id }) => id), [id(4), id(6)]);
  assert.deepEqual(third.transactions.map(({ id }) => id), [id(3)]);
  assert.equal(third.nextCursor, null);
  assert.equal(seeks[1], `(date.lt.${date},and(date.eq.${date},created_at.lt."${time('123456')}"),and(date.eq.${date},created_at.eq."${time('123456')}",id.lt.${id(5)}))`);
  await fetchTransactionsPage(db, { pageSize: 1500 });
  assert.deepEqual(limits, [2, 2, 2, 1000]);
});

test('Activity search keeps the term in the request body and never in the URL', async () => {
  const term = 'FictionalQuery café, ("A") %_* &tag=1';
  const calls = [];
  const db = client(async (url, request) => {
    const endpoint = new URL(url);
    calls.push({
      path: endpoint.pathname,
      method: request.method,
      inUrl: decodeURIComponent(url).includes('FictionalQuery'),
      inBody: JSON.parse(request.body).p_search === term,
    });
    return Response.json([]);
  });
  await fetchTransactionsPage(db, { filters: { search: `  ${term}  ` } });
  assert.deepEqual(calls, [{
    path: '/rest/v1/rpc/read_ledger_transaction_page_v3', method: 'POST', inUrl: false, inBody: true,
  }]);
});

test('raw split reports reject search locally without silently broadening or replacing the report', async () => {
  const requests = [];
  const db = client(async (url, request) => {
    requests.push({ url: new URL(url), method: request.method });
    return Response.json([]);
  });
  const filters = { includeSplitChildren: true, includeHidden: true, accountIds: [id(15)], startDate: '2026-12-01' };
  await assert.rejects(
    fetchTransactionsPage(db, { filters: { ...filters, search: 'FictionalQuery' } }),
    error => /search in Activity/i.test(error.message) && !error.message.includes('FictionalQuery'),
  );
  assert.equal(requests.length, 0);
  for (const search of [undefined, '  ']) {
    await fetchTransactionsPage(db, { filters: { ...filters, search } });
  }
  assert.equal(requests.length, 2);
  for (const { url, method } of requests) {
    assert.equal(method, 'GET');
    assert.equal(url.pathname, '/rest/v1/transactions');
    assert.equal(url.searchParams.get('account_id'), `in.(${id(15)})`);
    assert.equal(url.searchParams.get('date'), 'gte.2026-12-01');
    assert.equal(url.searchParams.get('parent_id'), null);
    assert.equal(url.searchParams.get('is_hidden'), null);
    assert.equal(url.searchParams.get('select'), '*');
    assert.equal(url.searchParams.has('merchant_search.name'), false);
  }
});

test('the split-aware ledger sends all filters with its cursor and hydrates only direct tags', async () => {
  const date = '2026-12-21';
  const created_at = '2026-12-21T09:15:04.123456+00:00';
  const activity_recorded_at = '2026-12-21T08:41:29.123455+00:00';
  const cursor = { id: id(51), date, activity_recorded_at, activity_purchase_id: id(46) };
  const filters = {
    tagIds: [id(10)], categoryIds: [id(11)], merchantIds: [id(12)], accountIds: [id(13)], familyMemberId: id(14),
    assignedReview: true, needsReview: true, search: '  Literal %_* [text]  ', startDate: date, endDate: date,
    minCents: 21, maxCents: 100, direction: 'expense', includeRowReferences: true,
  };
  const db = client(async (url, request) => {
    const endpoint = new URL(url);
    assert.equal(endpoint.pathname, '/rest/v1/rpc/read_ledger_transaction_page_v3');
    assert.equal(endpoint.searchParams.get('select'), '*,activity_recorded_at,activity_purchase_id,ledger_merchant:merchants(*),transaction_tags(tag_id)');
    assert.equal(endpoint.searchParams.get('order'), 'date.desc,activity_recorded_at.desc,activity_purchase_id.desc,id.desc');
    assert.deepEqual(JSON.parse(request.body), {
      p_limit: 1, p_currency: null, p_offset: 0, p_before_date: date, p_before_created_at: activity_recorded_at,
      p_before_purchase_id: cursor.activity_purchase_id, p_before_id: cursor.id,
      p_search: 'Literal %_* [text]', p_account_ids: [id(13)], p_category_ids: [id(11)], p_merchant_ids: [id(12)],
      p_tag_ids: [id(10)], p_family_member_id: id(14), p_assigned_review: true, p_start_date: date, p_end_date: date,
      p_min_cents: 21, p_max_cents: 100, p_needs_review: true, p_visibility: 'visible', p_direction: 'expense',
    });
    return Response.json([{
      id: id(50), parent_id: id(45), date, created_at, activity_recorded_at, activity_purchase_id: id(45), amount_cents: -30,
      ledger_merchant: { id: id(12), name: 'Merchant' }, transaction_tags: [{ tag_id: id(99) }],
    }]);
  });
  const page = await fetchTransactionsPage(db, { filters, after: cursor, pageSize: 1 });
  assert.deepEqual(page.transactions.map(({ id, parent_id, amount_cents }) => ({ id, parent_id, amount_cents })),
    [{ id: id(50), parent_id: id(45), amount_cents: -30 }]);
  assert.equal(page.transactions[0].created_at, created_at);
  assert.equal(Object.hasOwn(page.transactions[0], 'activity_recorded_at'), false);
  assert.equal(Object.hasOwn(page.transactions[0], 'activity_purchase_id'), false);
  assert.deepEqual(page.tagIdsByTransaction, { [id(50)]: [id(99)] });
  assert.deepEqual(page.nextCursor, { id: id(50), date, activity_recorded_at, activity_purchase_id: id(45) });
});

test('amount-only search sends the account, magnitude, direction and cursor in the Activity body', async () => {
  const date = '2026-12-21';
  const created_at = '2026-12-21T09:15:04.123456+00:00';
  const requests = [];
  const db = client(async (url, request) => {
    const endpoint = new URL(url);
    requests.push({ method: request.method, path: endpoint.pathname,
      keys: [...endpoint.searchParams.keys()].sort(), args: request.body && JSON.parse(request.body) });
    return Response.json([{ id: id(25), date, created_at, currency: 'CAD', amount_cents: -600,
      activity_recorded_at: created_at, activity_purchase_id: id(25) }]);
  });
  const page = await fetchTransactionsPage(db, { pageSize: 1, after: { id: id(26), date, activity_recorded_at: created_at, activity_purchase_id: id(26) },
    filters: { accountIds: [id(13)], direction: 'expense', minCents: 600, maxCents: 600 } });
  assert.deepEqual(requests, [{
    method: 'POST', path: '/rest/v1/rpc/read_ledger_transaction_page_v3', keys: ['order', 'select'],
    args: { p_limit: 1, p_offset: 0, p_currency: null, p_before_date: date, p_before_created_at: created_at,
      p_before_purchase_id: id(26), p_before_id: id(26), p_account_ids: [id(13)], p_direction: 'expense',
      p_visibility: 'visible', p_min_cents: 600, p_max_cents: 600 },
  }]);
  assert.equal(page.transactions[0].currency, 'CAD');
  assert.deepEqual(page.nextCursor, { id: id(25), date, activity_recorded_at: created_at, activity_purchase_id: id(25) });
});

test('single amount bounds include zero, respect magnitude and cannot become raw report filters', async () => {
  for (const [key, field] of [['minCents', 'p_min_cents'], ['maxCents', 'p_max_cents']]) {
    for (const value of [0, -39217, 39217]) {
      const requests = [];
      const db = client(async (url, request) => {
        const endpoint = new URL(url);
        requests.push({ method: request.method, path: endpoint.pathname, queryKeys: [...endpoint.searchParams.keys()].sort(),
          bound: request.body && JSON.parse(request.body)[field] });
        return Response.json([]);
      });
      const filters = { [key]: value };
      await assert.rejects(fetchTransactionsPage(db, { filters: { ...filters, includeSplitChildren: true } }),
        error => /search in Activity/i.test(error.message) && !error.message.includes(String(value)));
      assert.equal(requests.length, 0);
      await fetchTransactionsPage(db, { filters });
      assert.deepEqual(requests, [{ method: 'POST', path: '/rest/v1/rpc/read_ledger_transaction_page_v3',
        queryKeys: ['order', 'select'], bound: Math.abs(value) }]);
    }
  }
});

test('invalid amount bounds cannot turn into an unfiltered Activity request', async () => {
  let sent = 0;
  const db = client(async () => { sent++; return Response.json([]); });
  for (const key of ['minCents', 'maxCents']) {
    for (const value of [NaN, Infinity, 1.5, null, Number.MAX_SAFE_INTEGER + 1]) {
      await assert.rejects(fetchTransactionsPage(db, { filters: { [key]: value } }), /valid amount/);
    }
  }
  assert.equal(sent, 0);
});

test('saved Activity paging always uses the authorized definition and never falls back on a stale search', async () => {
  const savedActivitySearch = { householdId: id(15), id: id(16), revision: id(17) };
  const cursor = { id: id(91), date: '2026-12-21', activity_recorded_at: '2026-12-21T09:15:04.123456+00:00', activity_purchase_id: id(85) };
  const requests = [];
  const db = client(async (url, request) => {
    const endpoint = new URL(url);
    requests.push(endpoint.pathname);
    assert.equal(endpoint.pathname, '/rest/v1/rpc/read_saved_activity_transaction_page_v2');
    assert.equal(endpoint.searchParams.get('select'), '*,activity_recorded_at,activity_purchase_id,ledger_merchant:merchants(*),transaction_tags(tag_id)');
    assert.equal(endpoint.searchParams.get('order'), 'date.desc,activity_recorded_at.desc,activity_purchase_id.desc,id.desc');
    assert.deepEqual(JSON.parse(request.body), {
      p_household_id: savedActivitySearch.householdId, p_id: savedActivitySearch.id, p_revision: savedActivitySearch.revision,
      p_limit: 1, p_before_date: cursor.date, p_before_created_at: cursor.activity_recorded_at,
      p_before_purchase_id: cursor.activity_purchase_id, p_before_id: cursor.id,
    });
    return Response.json({ code: '40001', message: 'This saved search changed or a filter is unavailable.' }, { status: 409 });
  });
  await assert.rejects(fetchTransactionsPage(db, { after: cursor, pageSize: 1, filters: {
    savedActivitySearch, search: 'Unreviewed draft text', currency: 'USD', accountIds: [], includeRowReferences: true,
  } }), { code: '40001' });
  assert.equal(requests.length, 1);
});

test('a transaction currency goes to the versioned ledger RPC with the amount, scope and page cursor', async () => {
  const date = '2026-12-21';
  const created_at = '2026-12-21T09:15:04.123456+00:00';
  const filters = { currency: 'CAD', minCents: 600, maxCents: 600, includeRowReferences: true,
    hiddenOnly: true, categoryIds: [id(17)], accountIds: [id(18)] };
  const calls = [];
  const db = client(async (url, request) => {
    const endpoint = new URL(url);
    assert.equal(endpoint.pathname, '/rest/v1/rpc/read_ledger_transaction_page_v3');
    assert.equal(endpoint.searchParams.get('currency'), null, 'the RPC must filter before paginating');
    const args = JSON.parse(request.body);
    calls.push(args);
    return Response.json([{ id: id(args.p_before_id ? 1 : 2), date, created_at,
      activity_recorded_at: created_at, activity_purchase_id: id(args.p_before_id ? 1 : 2), currency: 'CAD', amount_cents: -600 }]);
  });
  const first = await fetchTransactionsPage(db, { filters, pageSize: 1 });
  const next = await fetchTransactionsPage(db, { filters, pageSize: 1, after: first.nextCursor });
  assert.deepEqual(first.nextCursor, { id: id(2), date, activity_recorded_at: created_at, activity_purchase_id: id(2) });
  assert.deepEqual(next.transactions.map((row) => row.id), [id(1)]);
  const expected = { p_limit: 1, p_offset: 0, p_currency: 'CAD', p_min_cents: 600, p_max_cents: 600,
    p_visibility: 'hidden', p_category_ids: [id(17)], p_account_ids: [id(18)] };
  assert.deepEqual(calls, [expected, { ...expected, p_before_date: date, p_before_created_at: created_at, p_before_purchase_id: id(2), p_before_id: id(2) }]);
  await assert.rejects(fetchTransactionsPage(db, { filters: { currency: 'CA%' } }), /valid Activity currency/);
  assert.equal(calls.length, 2);
});

test('a failed tag continuation does not accept the ledger page or advance its cursor', async () => {
  const date = '2026-12-21';
  const created_at = '2026-12-21T09:15:04.123456+00:00';
  const transaction_id = id(32);
  const tags = Array.from({ length: 1001 }, (_, index) => ({ transaction_id, tag_id: id(index + 300) }));
  const reads = [];
  let tagsAvailable = false;
  const db = client(async (url, request) => {
    const endpoint = new URL(url);
    if (endpoint.pathname === '/rest/v1/rpc/read_ledger_transaction_page_v3') {
      reads.push(JSON.parse(request.body));
      return Response.json([{ id: transaction_id, date, created_at, activity_recorded_at: created_at, activity_purchase_id: transaction_id, transaction_tags: tags.slice(0, 1000) }]);
    }
    assert.equal(endpoint.pathname, '/rest/v1/transaction_tags');
    if (!tagsAvailable) return Response.json({ code: '57014', message: 'Tags could not be loaded.' }, { status: 400 });
    const cursor = endpoint.searchParams.get('or')?.match(/tag_id\.gt\.([^\)]+)/)?.[1];
    return Response.json(tags.filter(({ tag_id }) => !cursor || tag_id > cursor).slice(0, 1000));
  });
  const options = { filters: { search: 'coffee', includeRowReferences: true }, pageSize: 1,
    after: { id: id(33), date, activity_recorded_at: created_at, activity_purchase_id: id(33) } };
  await assert.rejects(fetchTransactionsPage(db, options), { code: '57014' });
  tagsAvailable = true;
  const page = await fetchTransactionsPage(db, options);
  assert.deepEqual(reads, [reads[0], reads[0]]);
  assert.deepEqual(page.nextCursor, { id: transaction_id, date, activity_recorded_at: created_at, activity_purchase_id: transaction_id });
  assert.deepEqual(page.tagIdsByTransaction[transaction_id], tags.map(({ tag_id }) => tag_id));
});

test('a server without chronological RPCs cannot replace a page with a legacy cursor or broaden a saved search', async () => {
  const after = { id: id(91), date: '2026-12-21', activity_recorded_at: '2026-12-21T09:15:04.123456+00:00', activity_purchase_id: id(85) };
  const calls = [];
  const db = client(async (url, request) => {
    const endpoint = new URL(url);
    calls.push(endpoint.pathname);
    const cursor = JSON.parse(request.body);
    assert.equal(cursor.p_before_created_at, after.activity_recorded_at);
    assert.equal(cursor.p_before_purchase_id, after.activity_purchase_id);
    return Response.json({ code: 'PGRST202', message: 'This function is missing from the schema cache.' }, { status: 404 });
  });
  await assert.rejects(fetchTransactionsPage(db, { after, filters: { search: 'coffee' } }), { code: 'PGRST202' });
  await assert.rejects(fetchTransactionsPage(db, { after, filters: {
    savedActivitySearch: { householdId: id(15), id: id(16), revision: id(17) },
  } }), { code: 'PGRST202' });
  assert.deepEqual(calls, ['/rest/v1/rpc/read_ledger_transaction_page_v3', '/rest/v1/rpc/read_saved_activity_transaction_page_v2']);
});

test('saved Activity RPCs round-trip currency and explicitly clear it when saving a broader search', async () => {
  const household = id(21);
  const saved = { id: id(22), name: 'Canadian charge', revision: id(23) };
  const settings = { query: '', scope: 'activity', direction: 'expense', period: 'all', attributedToMe: false,
    startDate: null, endDate: null, minCents: 600, maxCents: 600, currency: 'CAD',
    accountIds: [], categoryIds: [], merchantIds: [], tagIds: [] };
  const calls = [];
  const db = client(async (url, request) => {
    const name = new URL(url).pathname.split('/').at(-1);
    const body = JSON.parse(request.body);
    calls.push({ name, body });
    if (name === 'list_activity_saved_searches_v2') return Response.json([{ ...saved, settings, query_text: '' }]);
    if (name === 'open_activity_saved_search_v2') return Response.json(settings);
    return Response.json(id(24));
  });
  assert.deepEqual(await fetchActivitySavedSearches(db, household, undefined, true), [{ ...saved, settings, queryText: '' }]);
  assert.deepEqual(await openActivitySavedSearch(db, household, saved), settings);
  const { currency, ...unscoped } = settings;
  await saveActivitySavedSearch(db, household, saved.name, unscoped, saved);
  await saveActivitySavedSearch(db, household, 'Renamed', null, saved);
  assert.deepEqual(calls, [
    { name: 'list_activity_saved_searches_v2', body: { p_household_id: household, p_include_query: true } },
    { name: 'open_activity_saved_search_v2', body: { p_household_id: household, p_id: saved.id, p_revision: saved.revision } },
    { name: 'save_activity_saved_search', body: {
      p_household_id: household, p_name: saved.name, p_id: saved.id, p_revision: saved.revision, p_settings: { ...unscoped, currency: null },
    } },
    { name: 'save_activity_saved_search', body: { p_household_id: household, p_name: 'Renamed', p_id: saved.id, p_revision: saved.revision, p_settings: null } },
  ]);
});
