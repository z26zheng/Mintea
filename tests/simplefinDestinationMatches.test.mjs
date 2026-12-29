import assert from 'node:assert/strict';
import test from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { checkSimplefinImportReceipt, fetchSimplefinDestinationMatches, ImportConnectionError, prepareCsvImport } from '../packages/core/src/db/import.ts';

const id = (number) => 'd1273200-0000-4000-8000-' + String(number).padStart(12, '0');
const [reader, house, destinationId, cardId, bankId, otherHouse, partner] =
  Array.from({ length: 7 }, (_, index) => id(index + 1));
const date = '2026-12-14';
const postingText = 'Fictional SHOP #92';
const destination = {
  name: 'Fictional destination', household_id: house, owner_user_id: reader, visibility: 'private',
  type: 'depository', is_manual: true, plaid_item_id: null, plaid_account_id: null,
};

const input = {
  accountId: destinationId,
  currency: 'CAD',
  bankStatement: { format: 'simplefin', readerId: reader, requestId: id(8), destination },
  rows: [
    { line: 21, date, description: postingText, amountCents: -4317 },
    { line: 3, date, description: 'Other display text', originalDescription: '  fictional SHOP\t#92', amountCents: -4317 },
    { line: 15, date, description: 'Fictional  shop #92 ', amountCents: -4317 },
    { line: 4, date: '2026-12-16', description: postingText, amountCents: 4317 },
  ],
};

test('a SimpleFIN receipt check sends only the household and opaque request ID, and never treats absence as a failed save', async () => {
  const controller = new AbortController();
  const { signal } = controller;
  const requestId = id(19);
  const calls = [];
  let next;
  const client = { rpc(name, args) {
    calls.push({ name, args });
    return { abortSignal: async (observed) => {
      assert.equal(observed, signal);
      return next();
    } };
  } };
  for (const data of [1, 37, 20_000, null]) {
    next = () => ({ data, error: null });
    assert.equal(await checkSimplefinImportReceipt(client, house, requestId, signal), data);
  }
  const failure = { message: 'Could not check the SimpleFIN import.' };
  for (const data of [0, 20_001, -1, 1.5, '2', [1], { count: 1 }, undefined]) {
    next = () => ({ data });
    await assert.rejects(checkSimplefinImportReceipt(client, house, requestId, signal), failure);
  }
  next = () => ({ data: 1, error: { message: 'Private diagnostic' } });
  await assert.rejects(checkSimplefinImportReceipt(client, house, requestId, signal), failure);
  next = () => { throw new Error('Private transport error'); };
  await assert.rejects(checkSimplefinImportReceipt(client, house, requestId, signal), failure);
  next = () => { controller.abort(); return { data: 1 }; };
  await assert.rejects(checkSimplefinImportReceipt(client, house, requestId, signal), failure);
  const before = calls.length;
  await assert.rejects(checkSimplefinImportReceipt(client, house, requestId, signal), failure);
  await assert.rejects(checkSimplefinImportReceipt(client, house, 'a name', new AbortController().signal), failure);
  await assert.rejects(checkSimplefinImportReceipt(client, 'unknown', requestId, new AbortController().signal), failure);
  assert.equal(calls.length, before);
  assert.ok(calls.length > 0);
  for (const call of calls) assert.deepEqual(call, { name: 'check_simplefin_import_receipt',
    args: { p_household_id: house, p_request_id: requestId } });
});

test('the actual Supabase client distinguishes a lost statement response from a paused import', async () => {
  const client = createClient('https://fictional.example.test', 'fixture-only', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: async () => { throw new TypeError('Failed to fetch'); } },
  });
  const approval = { approved: [21], reviewedPossible: [], overrides: [], reviewedPending: [] };
  for (const format of ['simplefin', 'ofx', 'qfx', 'camt', 'apple-card', null]) {
    const request = { ...input, bankStatement: format ? { ...input.bankStatement, format, simplefinReviewId: id(31) } : undefined };
    await assert.rejects(prepareCsvImport(client, request, approval), ImportConnectionError);
  }
});

test('a paused SimpleFIN review explains how to check earlier saves without exposing provider errors', async () => {
  const review = { ...input, bankStatement: { ...input.bankStatement, simplefinReviewId: id(31) } };
  const client = { rpc: () => ({ single: async () => ({
    status: 503, data: null, error: { code: 'PT503', message: 'Private diagnostic' },
  }) }) };
  for (const approval of [undefined, { approved: [2], reviewedPossible: [], overrides: [], reviewedPending: [] }]) {
    await assert.rejects(prepareCsvImport(client, review, approval), {
      message: 'SimpleFIN imports are paused. Check Activity for earlier saves. When access resumes, refresh your preview.',
    });
  }
});

test('a SimpleFIN import requires a private review and separates previously imported and changed postings', async () => {
  const rows = [2, 3, 4, 5, 6].map((line) => ({ line, date, description: postingText, amountCents: -4317 }));
  const simplefin = { ...input, rows, bankStatement: { ...input.bankStatement, simplefinReviewId: id(31) } };
  const reply = {
    new_lines: [2], exact_match_lines: [3], changed_posting_lines: [4], possible_match_lines: [5],
    pending_match_lines: [6], pending_match_deadlines: {}, inserted_count: 0, preview_changed: false, statement_saved: false,
  };
  const calls = [];
  const client = { rpc(name, args) {
    calls.push({ name, args });
    return { single: async () => ({ data: reply, error: null }) };
  } };
  for (const simplefinReviewId of [undefined, null, '', 'provider-identifier', id(31) + 'x']) {
    await assert.rejects(prepareCsvImport(client, { ...simplefin, bankStatement: {
      ...simplefin.bankStatement, simplefinReviewId,
    } }), /SimpleFIN preview/);
  }
  assert.deepEqual(calls, []);
  const { plan } = await prepareCsvImport(client, simplefin);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, 'import_reviewed_simplefin_statement');
  assert.equal(calls[0].args.p_simplefin_review_id, id(31));
  assert.equal('p_format' in calls[0].args, false);
  assert.equal(calls[0].args.p_request_id, simplefin.bankStatement.requestId);
  assert.deepEqual([plan.toImport, plan.duplicates, plan.changedPostings, plan.possibleMatches, plan.pendingMatches]
    .map(group => group.map(row => row.line)), [[2], [3], [4], [5], [6]]);
  const approval = { approved: [2], reviewedPossible: [5], overrides: [], reviewedPending: [6] };
  Object.assign(reply, { inserted_count: 1, statement_saved: true });
  const receipt = await prepareCsvImport(client, simplefin, approval);
  assert.equal(receipt.imported, 1);
  assert.equal(calls[1].args.p_simplefin_review_id, id(31));
  assert.deepEqual(calls[1].args.p_approved_lines, [2]);
  for (const approved of [[4], [6], [900], [2, 2]]) {
    reply.inserted_count = approved.length;
    await assert.rejects(prepareCsvImport(client, simplefin, { ...approval, approved }), /confirm.*SimpleFIN/);
  }
  for (const count of [-1, 0, 2, 0.5, '1', null]) {
    reply.inserted_count = count;
    await assert.rejects(prepareCsvImport(client, simplefin, approval), /confirm.*SimpleFIN/);
  }
  Object.assign(reply, { inserted_count: 0, statement_saved: false });
  for (const changed_posting_lines of [undefined, null, [], [4, 4], [4, 3], [4, 999], ['4']]) {
    reply.changed_posting_lines = changed_posting_lines;
    await assert.rejects(prepareCsvImport(client, simplefin), /confirm.*SimpleFIN/);
  }
});

const linkedCard = {
  id: cardId, household_id: house, owner_user_id: reader, type: 'credit', currency: 'CAD',
  is_hidden: false, deleted_at: null, merged_into_account_id: null, merged_at: null,
  is_manual: false, plaid_account_id: 'fixture-provider-account-id',
};
const manualBank = { ...linkedCard, id: bankId, type: 'depository', is_manual: true, plaid_account_id: null };

function entry(number, account = linkedCard, changes = {}) {
  return {
    id: id(number), account_id: account.id, household_id: house, currency: 'CAD', account, date,
    amount_cents: '-4317', description: 'A display label', original_description: postingText,
    is_pending: false, deleted_at: null, parent_id: null, ...changes,
  };
}

function pageResponse(rows, count) {
  return Response.json(rows, { headers: { 'content-range': rows.length ? `0-${rows.length - 1}/${count}` : `*/${count}` } });
}

function fixture(entries = [], options = {}) {
  const queries = [];
  let scopeReads = 0;
  const client = createClient('https://mock.example.test', 'fixture-key', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: async (url, init) => {
      const { pathname, searchParams } = new URL(url);
      const request = { pathname, params: searchParams, init };
      queries.push(request);
      if (pathname === '/rest/v1/profiles') {
        return Response.json(options.profile?.(++scopeReads) ?? [{ household_id: house }]);
      }
      if (pathname === '/rest/v1/accounts') {
        return Response.json(options.destination ?? [{ id: destinationId }]);
      }
      const after = searchParams.get('id')?.slice(3);
      const [firstDate, lastDate] = searchParams.getAll('date').map(filter => filter.slice(4));
      const eligible = entries.filter((row) =>
        row.household_id === house && row.currency === 'CAD' && row.account_id !== destinationId &&
        row.account.household_id === house && row.account.owner_user_id === reader && row.account.currency === 'CAD' &&
        ['depository', 'credit'].includes(row.account.type) && !row.account.is_hidden && !row.account.deleted_at &&
        !row.account.merged_into_account_id && !row.account.merged_at &&
        !row.is_pending && !row.deleted_at && !row.parent_id && row.date >= firstDate && row.date <= lastDate);
      const page = eligible.filter((row) => !after || row.id > after).sort((a, b) => a.id.localeCompare(b.id)).slice(0, 2)
        .map(({ id, account_id, date, amount_cents, description, original_description }) =>
          ({ id, account_id, date, amount_cents, description, original_description }));
      return options.page?.(request, page, eligible.length) ?? pageResponse(page, eligible.length);
    } },
  });
  client.auth.getUser = options.getUser ?? (async () => ({ data: { user: { id: options.viewer ?? reader } }, error: null }));
  return { client, queries };
}

test('checks only scoped bank and card postings and pairs exact occurrences independently in each account', async () => {
  const archived = '2026-12-19T00:00:00Z';
  const { client, queries } = fixture([
    entry(101, manualBank, { date: '2026-12-16', amount_cents: '4317', description: postingText, original_description: null }),
    entry(112, linkedCard, { original_description: ' fictional   Shop #92 ' }),
    entry(102, manualBank, { date: '2026-12-15', authorized_date: date }),
    entry(103, manualBank, { original_description: 'Fictional SHOP 92' }),
    entry(109, linkedCard, { is_pending: true }),
    entry(104, manualBank, { is_hidden: true }),
    entry(110, linkedCard, { deleted_at: archived }),
    entry(111, linkedCard, { parent_id: id(112) }),
    entry(105, manualBank, { amount_cents: '4317' }),
    entry(106, manualBank, { amount_cents: '-4318' }),
    entry(107, linkedCard, { currency: 'USD' }),
    entry(108, linkedCard, { household_id: otherHouse }),
    entry(113, linkedCard, { description: postingText, original_description: 'Fictional other location' }),
    entry(114, linkedCard, { original_description: '' , description: 'Fictional shop #92' }),
    entry(115, { ...manualBank, id: destinationId }),
    entry(116, { ...linkedCard, id: id(116), owner_user_id: partner, visibility: 'family' }),
    entry(117, { ...linkedCard, id: id(117), household_id: otherHouse }),
    entry(118, { ...linkedCard, id: id(118), currency: 'USD' }),
    entry(119, { ...linkedCard, id: id(119), type: 'investment' }),
    entry(120, { ...linkedCard, id: id(120), is_hidden: true }),
    entry(121, { ...linkedCard, id: id(121), deleted_at: archived }),
    entry(122, { ...linkedCard, id: id(122), merged_into_account_id: cardId }),
    entry(123, { ...linkedCard, id: id(123), merged_at: archived }),
  ]);
  assert.deepEqual(await fetchSimplefinDestinationMatches(client, input), [
    { accountId: cardId, lines: [3, 15] },
    { accountId: bankId, lines: [3, 4, 15], nearby: [{ line: 15, ledgerDate: '2026-12-15' }] },
  ]);

  const ledger = queries.filter(({ pathname }) => pathname === '/rest/v1/transactions');
  assert.deepEqual(ledger.map(({ params }) => params.get('id')), [null, `gt.${id(102)}`, `gt.${id(104)}`,
    `gt.${id(106)}`, `gt.${id(113)}`, `gt.${id(114)}`]);
  assert.deepEqual(queries.filter(({ pathname }) => pathname === '/rest/v1/profiles').map(({ params }) =>
    Object.fromEntries(params)), Array.from({ length: 2 }, () => ({
    select: 'household_id', id: `eq.${reader}`, household_id: `eq.${house}`,
  })));
  const expectedFilters = {
    select: 'id,account_id,date,amount_cents::text,description,original_description,account:accounts!transactions_account_id_fkey!inner()',
    household_id: `eq.${house}`, currency: 'eq.CAD', account_id: `neq.${destinationId}`,
    'account.household_id': `eq.${house}`, 'account.owner_user_id': `eq.${reader}`, 'account.currency': 'eq.CAD',
    'account.type': 'in.(depository,credit)', 'account.is_hidden': 'eq.false', 'account.deleted_at': 'is.null',
    'account.merged_into_account_id': 'is.null', 'account.merged_at': 'is.null',
    is_pending: 'eq.false', deleted_at: 'is.null', parent_id: 'is.null',
    order: 'id.asc', limit: '500',
  };
  for (const { params, init } of ledger) {
    assert.equal(init.method, 'GET');
    assert.equal(init.body, undefined);
    assert.deepEqual(params.getAll('date'), ['gte.2026-12-13', 'lte.2026-12-17']);
    const { id: cursor, date: range, ...filters } = Object.fromEntries(params);
    assert.deepEqual(filters, expectedFilters);
  }
  for (const { params } of queries) {
    assert.doesNotMatch(decodeURIComponent(params.toString()), /fictional|4317|provider-account|plaid_transaction_id/i);
    assert.ok(!params.toString().includes(otherHouse));
  }
});

const unavailable = /Could not check for matching transactions in other accounts/;

test('compares masked Bridge references and preserves occurrence counts without matching different short references', async () => {
  const masked = 'Cedar Utility AUTOPAY ••••';
  const ref = '١٢٣-٤٥٦-٧٨٩';
  const rows = [
    { line: 15, date, amountCents: -4317, description: masked },
    { line: 3, date, amountCents: -4317, description: masked },
    { line: 21, date, amountCents: -4317, description: masked },
    { line: 5, date, amountCents: -4317, description: 'Cedar Utility AUTOPAY 123456' },
    { line: 6, date, amountCents: -4317, description: 'Cedar Utility AUTOPAY 4821' },
    { line: 7, date, amountCents: -4317, description: 'Cedar Utility AUTOPAY 6821' },
    { line: 8, date: '2026-12-16', amountCents: -4317, description: 'Different transaction' },
  ];
  const { client, queries } = fixture([
    entry(101, linkedCard, { original_description: 'Cedar Utility\u200BAUTOPAY 12345678' }),
    entry(102, linkedCard, { original_description: `CEDAR UTILITY AUTOPAY ${ref}` }),
    entry(103, linkedCard, { original_description: 'Cedar Utility AUTOPAY 123457' }),
    entry(104, linkedCard, { original_description: 'Cedar Utility AUTOPAY 4821' }),
    entry(105, manualBank, { description: masked, original_description: 'A different payee 12345678' }),
    entry(106, manualBank, { description: 'Cedar Utility AUTOPAY 98765432', original_description: null }),
    entry(107, manualBank, { original_description: 'Cedar Utility AUTOPAY 5821' }),
    entry(108, manualBank, { original_description: 'Cedar Utility AUTOPAY 98765432', amount_cents: '4317' }),
    entry(109, manualBank, { original_description: 'Cedar Utility AUTOPAY 98765432', date: '2026-12-15' }),
  ]);
  assert.deepEqual(await fetchSimplefinDestinationMatches(client, { ...input, rows }), [
    { accountId: cardId, lines: [3, 6, 15] },
    { accountId: bankId, lines: [3, 15], nearby: [{ line: 15, ledgerDate: '2026-12-15' }] },
  ]);
  for (const { params, init } of queries) {
    assert.equal(init.body, undefined);
    assert.doesNotMatch(decodeURIComponent(params.toString()), /Cedar|12345678|98765432|١٢٣|4821|6821|••••/i);
  }
});

test('reserves exact dates first and spends nearby posted occurrences only once across the year boundary', async () => {
  const rows = [[11, '2026-12-31'], [3, '2027-01-01'], [8, '2027-01-01'], [5, '2027-01-03']]
    .map(([line, date]) => ({ line, date, description: postingText, amountCents: -4317 }));
  const { client, queries } = fixture([
    entry(101, linkedCard, { date: '2026-12-30' }),
    entry(102, linkedCard, { date: '2027-01-01' }),
    entry(103, linkedCard, { date: '2027-01-02' }),
    entry(104, linkedCard, { date: '2027-01-05' }),
    entry(105, manualBank, { date: '2027-01-01' }),
  ]);
  assert.deepEqual(await fetchSimplefinDestinationMatches(client, { ...input, rows }), [
    { accountId: cardId, lines: [3, 8, 11], nearby: [
      { line: 8, ledgerDate: '2027-01-02' }, { line: 11, ledgerDate: '2026-12-30' },
    ] },
    { accountId: bankId, lines: [3] },
  ]);
  for (const { params } of queries.filter(({ pathname }) => pathname === '/rest/v1/transactions')) {
    assert.deepEqual(params.getAll('date'), ['gte.2026-12-30', 'lte.2027-01-04']);
  }
});

test('skips other import formats and rejects an unverified reader, profile or destination before a ledger read', async () => {
  const unused = fixture([], { getUser: () => assert.fail('Auth should not run for a non-SimpleFIN file') });
  for (const format of ['camt', 'ofx', 'qfx']) {
    assert.deepEqual(await fetchSimplefinDestinationMatches(unused.client, {
      ...input, bankStatement: { ...input.bankStatement, format },
    }), []);
  }
  assert.deepEqual(await fetchSimplefinDestinationMatches(unused.client, { ...input, rows: [] }), []);
  assert.deepEqual(await fetchSimplefinDestinationMatches(unused.client, { ...input, bankStatement: undefined }), []);
  assert.deepEqual(unused.queries, []);
  for (const options of [{ viewer: partner }, { profile: () => [] }, { destination: [] }]) {
    const { client, queries } = fixture([], options);
    await assert.rejects(fetchSimplefinDestinationMatches(client, input), unavailable);
    assert.ok(queries.every(({ pathname }) => pathname !== '/rest/v1/transactions'));
  }
});

test('fails closed on an incomplete, over-limit, unreadable or reordered result', async () => {
  for (const page of [
    (_request, rows) => pageResponse(rows, 10_001),
    ({ params }, rows) => params.has('id') ? pageResponse([], 2) : pageResponse(rows, 3),
    ({ params }, rows) => params.has('id') ? Response.json({ message: 'fictional private detail' }, { status: 500 }) : pageResponse(rows, 2),
    (_request, rows) => pageResponse(rows.toReversed(), 2),
    (_request, rows) => pageResponse(rows.map((row) => ({ ...row, amount_cents: -4317 })), 2),
  ]) {
    const { client } = fixture([entry(101), entry(102)], { page });
    await assert.rejects(fetchSimplefinDestinationMatches(client, input),
      (error) => unavailable.test(error.message) && !/fictional|4317/i.test(error.message));
  }
  const { client } = fixture([entry(101)], { profile: (read) => read === 1 ? [{ household_id: house }] : [] });
  await assert.rejects(fetchSimplefinDestinationMatches(client, input), unavailable);
  assert.deepEqual(await fetchSimplefinDestinationMatches(fixture().client, input), []);
});

test('aborting stops pagination and retires an outstanding identity check', async () => {
  const controller = new AbortController();
  const { client, queries } = fixture([entry(100)], {
    page: ({ init }, rows, count) => {
      assert.equal(init.signal, controller.signal);
      controller.abort();
      return pageResponse(rows, count);
    },
  });
  await assert.rejects(fetchSimplefinDestinationMatches(client, input, controller.signal), { name: 'AbortError' });
  assert.equal(queries.filter(({ pathname }) => pathname === '/rest/v1/transactions').length, 1);

  const identity = fixture([], { getUser: () => new Promise(() => {}) });
  const authController = new AbortController();
  const pending = fetchSimplefinDestinationMatches(identity.client, input, authController.signal);
  authController.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  await assert.rejects(fetchSimplefinDestinationMatches(identity.client, input, authController.signal), { name: 'AbortError' });
  assert.deepEqual(identity.queries, []);
});
