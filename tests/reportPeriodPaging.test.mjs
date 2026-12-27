import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { reportCurrencySelection } from '../packages/core/src/domain/reports.ts';

const loaderUrl = new URL('../packages/core/src/db/reports.ts', import.meta.url).href;
const budgetUrl = new URL('../packages/core/src/db/budget.ts', import.meta.url).href;
const dependencies = {
  './client': 'export function unwrap(result) { if (result.error) throw result.error; return result.data; }',
  './accounts': 'export async function fetchAccounts(client) { return client.accounts ?? []; }',
  './categories': 'export async function fetchCategories() { return []; } export async function fetchCategoryGroups() { return []; } export async function fetchMerchants() { return []; }',
  './tags': 'export async function fetchTags() { return []; } export async function completeEmbeddedTransactionTags(_client, tags) { return tags; }',
  './transactions': 'export function hydrateTransactions(rows, lookups) { return rows.map(row => ({ ...row, account: lookups.accounts.find(account => account.id === row.account_id) ?? null, merchant: lookups.merchants.find(merchant => merchant.id === row.merchant_id), tags: lookups.tagIdsByTransaction.get(row.id) })); }',
};
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  const stub = context.parentURL === loaderUrl || context.parentURL === budgetUrl ? dependencies[specifier] : undefined;
  if (context.parentURL === loaderUrl && ['../domain/exportPages', '../domain/reports'].includes(specifier)) return nextResolve(specifier + '.ts', context);
  if (context.parentURL === budgetUrl && !stub) return nextResolve(specifier + '.ts', context);
  return stub ? { url: `data:text/javascript,${encodeURIComponent(stub)}`, shortCircuit: true } : nextResolve(specifier, context);
} });
const { fetchReportCurrencies, fetchReportPeriod, REPORT_ROW_LIMIT } = await import(loaderUrl);
const { fetchBudgetSpending } = await import(budgetUrl);
hooks.deregister();

const period = { start: '2026-12-01', end: '2026-12-21' };
const entry = (id, date = '2026-12-20') => ({ id, date, deleted_at: null, amount_cents: -2 });

function database(rows, { maxPage = Infinity, changeAfterFirst, references = {}, accounts = [] } = {}) {
  let calls = 0;
  return {
    accounts,
    from(table) {
      const transactionTable = table === 'transactions';
      const tableRows = transactionTable ? rows : references[table];
      assert.ok(tableRows, table);
      let limit;
      let cursor;
      let start;
      let end;
      let household;
      let afterId;
      let familyOnly;
      let visibleOnly;
      let columns;
      let scopedAccountIds;
      let currency;
      const query = {
        select: (value) => { columns = value; return query; },
        is: () => query,
        abortSignal: (signal) => { assert.equal(signal.aborted, false); return query; },
        gte: (column, value) => { assert.equal(column, 'date'); start = value; return query; },
        lte: (column, value) => { assert.equal(column, 'date'); end = value; return query; },
        eq: (column, value) => {
          if (column === 'scope_account.visibility') {
            assert.match(columns, /scope_account:accounts!transactions_account_id_fkey!inner\(\)/);
            assert.equal(value, 'family');
            familyOnly = true;
          } else if (column === 'scope_account.is_hidden') {
            assert.match(columns, /scope_account:accounts!transactions_account_id_fkey!inner\(\)/);
            assert.equal(value, false);
            visibleOnly = true;
          } else {
            assert.equal(column, 'household_id');
            household = value;
          }
          return query;
        },
        gt: (column, value) => { assert.equal(column, 'id'); afterId = value; return query; },
        in: (column, values) => { assert.equal(column, 'account_id'); scopedAccountIds = values; return query; },
        ilike: (column, value) => { assert.equal(column, 'currency'); currency = value; return query; },
        order: () => query,
        limit: (size) => { limit = size; return query; },
        or: (filter) => {
          const match = /^date\.lt\.(\d{4}-\d{2}-\d{2}),and\(date\.eq\.\1,id\.lt\.([\w-]+)\)$/.exec(filter);
          assert.ok(match, filter);
          cursor = { date: match[1], id: match[2] };
          return query;
        },
        overrideTypes: async () => {
          const candidates = tableRows.filter((row) => (!household || row.household_id === household) && (!afterId || row.id > afterId) &&
            (!familyOnly || accounts.some((account) => account.id === row.account_id && account.visibility === 'family')) &&
            (!visibleOnly || accounts.some((account) => account.id === row.account_id && account.is_hidden === false)) &&
            (!scopedAccountIds || scopedAccountIds.includes(row.account_id)) &&
            (!currency || row.currency?.toUpperCase() === currency) &&
            (!start || row.date >= start) && (!end || row.date <= end) &&
            (!cursor || row.date < cursor.date || (row.date === cursor.date && row.id < cursor.id)));
          const page = candidates.sort(transactionTable ? (a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id)
            : (a, b) => a.id.localeCompare(b.id)).slice(0, Math.min(limit, maxPage));
          if (transactionTable && ++calls === 1) changeAfterFirst?.(rows);
          return { data: page, error: null };
        },
      };
      return query;
    },
  };
}

test('reports seek past newly arriving activity and count an edited row only once', async () => {
  const rows = [entry('a'), entry('b'), entry('c'), entry('d')];
  rows[3].merchant_id = 'merchant';
  rows[3].ledger_merchant = { id: 'merchant', name: 'Fixture merchant' };
  rows[3].transaction_tags = [{ tag_id: 'tag' }];
  const data = await fetchReportPeriod(database(rows, { maxPage: 2, changeAfterFirst: (ledger) => {
    ledger.push(entry('new', '2026-12-21'));
    ledger[3] = { ...ledger[3], date: '2026-12-19' };
  } }), period, true);
  assert.equal(data.truncated, false);
  assert.deepEqual(data.transactions.map(({ id }) => id), ['d', 'c', 'b', 'a']);
  assert.equal(data.transactions.reduce((sum, row) => sum + row.amount_cents, 0), -8);
  assert.equal(data.transactions[0].merchant.name, 'Fixture merchant');
  assert.deepEqual(data.transactions[0].tags, ['tag']);
});

test('an exact Family subset stays bounded when additional shared or private accounts are visible', async () => {
  const accounts = [
    { id: 'selected', household_id: 'home', visibility: 'family' },
    { id: 'new-family', household_id: 'home', visibility: 'family' },
    { id: 'private', household_id: 'home', visibility: 'private' },
  ];
  const rows = accounts.map(({ id }) => ({ ...entry(id), household_id: 'home', account_id: id }));
  const references = { categories: [], category_groups: [], tags: [] };
  const scope = { householdId: 'home', accountIds: new Set(['selected']), familyOnly: true, exactSubset: true };
  const result = await fetchReportPeriod(database(rows, { accounts, references }), period, true, scope);
  assert.deepEqual(result.transactions.map(({ id }) => id), ['selected']);
  await assert.rejects(fetchReportPeriod(database(rows, { accounts, references }), period, true, { ...scope, accountIds: new Set() }), /no verified accounts/);
  await assert.rejects(fetchReportPeriod(database(rows, { accounts, references, changeAfterFirst: () => {
    accounts[0].deleted_at = '2026-12-21';
  } }), period, true, scope), /accounts.*changed/);
});

test('family-only history checks both the ledger query and the final account visibility', async () => {
  const accounts = [{ id: 'family', household_id: 'home', visibility: 'family' }, { id: 'private', household_id: 'home', visibility: 'private' }];
  const rows = [
    { ...entry('family-purchase'), household_id: 'home', account_id: 'family' },
    { ...entry('private-purchase'), household_id: 'home', account_id: 'private' },
  ];
  const references = { categories: [], category_groups: [] };
  const scope = { householdId: 'home', accountIds: new Set(['family']), familyOnly: true };
  const result = await fetchReportPeriod(database(rows, { accounts, references }), period, false, scope);
  assert.deepEqual(result.transactions.map(({ id }) => id), ['family-purchase']);
  await assert.rejects(fetchReportPeriod(database(rows, {
    accounts, references, changeAfterFirst: () => { accounts[0].visibility = 'private'; },
  }), period, false, scope), /accounts.*changed/);
});

test('business reports check that scoped accounts remain unhidden throughout the read', async () => {
  const accounts = [
    { id: 'visible', household_id: 'home', visibility: 'private', is_hidden: false },
    { id: 'hidden', household_id: 'home', visibility: 'private', is_hidden: true },
  ];
  const rows = accounts.map(({ id }) => ({ ...entry(id), household_id: 'home', account_id: id, currency: 'USD' }));
  const references = { categories: [], category_groups: [], tags: [] };
  const scope = { householdId: 'home', accountIds: new Set(['visible']), visibleOnly: true, exactSubset: true, currency: 'USD' };
  const result = await fetchReportPeriod(database(rows, { accounts, references }), period, true, scope);
  assert.deepEqual(result.transactions.map(({ id }) => id), ['visible']);
  const changed = database(rows, { accounts, references, changeAfterFirst: () => { accounts[0].is_hidden = true; } });
  await assert.rejects(fetchReportPeriod(changed, period, true, scope), /accounts.*changed/);
});

test('the selected household and verified accounts limit report rows before counting and paging the lookups', async () => {
  const rows = [
    ...Array.from({ length: REPORT_ROW_LIMIT + 1 }, (_, index) => ({ ...entry(`outside-${index}`), household_id: 'other', account_id: 'visible' })),
    { ...entry('unverified'), household_id: 'home', account_id: 'hidden' },
    { ...entry('keep'), household_id: 'home', account_id: 'visible' },
  ];
  const categories = ['a', 'b', 'c'].map((id) => ({ id, household_id: 'home', name: id }));
  const result = await fetchReportPeriod(database(rows, { maxPage: 2, accounts: [{ id: 'visible', household_id: 'home' }], references: {
    categories: [{ id: 'elsewhere', household_id: 'other' }, ...categories], category_groups: [], tags: [],
  } }), period, true, { householdId: 'home', accountIds: new Set(['visible']) });
  assert.equal(result.truncated, false);
  assert.deepEqual(result.transactions.map(({ id }) => id), ['keep']);
  assert.deepEqual(result.categories, categories);
});

test('a changed account scope at the end of pagination cannot publish stale transactions', async () => {
  const row = { ...entry('previously-visible'), household_id: 'home', account_id: 'missing' };
  await assert.rejects(fetchReportPeriod(database([row], { references: { categories: [], category_groups: [], tags: [] } }), period, true, {
    householdId: 'home', accountIds: new Set(['missing']),
  }), /accounts.*changed/);
});

test('personal Budget does not count a row after its account disappears during the period read', async () => {
  const row = { ...entry('previously-visible'), household_id: 'home', account_id: 'removed', currency: 'USD' };
  for (const householdId of ['home', undefined]) {
    const accounts = [{ id: 'removed', household_id: 'home', visibility: 'family' }];
    const client = database([row], {
      accounts, references: { categories: [], category_groups: [], tags: [] },
      changeAfterFirst: () => { accounts.pop(); },
    });
    await assert.rejects(fetchBudgetSpending(client, '2026-12', period.end, 'personal', householdId), /accounts.*changed/);
  }
});

test('reports distinguish exactly the row limit from a partial period with more activity', async () => {
  const rows = Array.from({ length: REPORT_ROW_LIMIT }, (_, i) => entry(String(i).padStart(5, '0')));
  const full = await fetchReportPeriod(database(rows), period);
  const partial = await fetchReportPeriod(database([...rows, entry('older', '2026-12-19')]), period);
  assert.equal(full.truncated, false);
  assert.equal(partial.truncated, true);
  assert.equal(full.transactions.length, REPORT_ROW_LIMIT);
  assert.deepEqual(partial.transactions, full.transactions);
});

test('a fixed-currency report stays complete when activity in another currency exceeds its row cap', async () => {
  const household_id = 'home';
  const account_id = 'family';
  const otherCurrency = Array.from({ length: REPORT_ROW_LIMIT + 1 }, (_, index) => ({
    ...entry(String(index).padStart(5, '0')), household_id, account_id, currency: 'usd',
  }));
  const records = [
    ...otherCurrency,
    { ...entry('legacy-cad', '2026-12-19'), household_id, account_id, currency: 'cAd', amount_cents: -501 },
    { ...entry('credit-cad', '2026-12-18'), household_id, account_id, currency: 'CAD', amount_cents: 25 },
  ];
  const accounts = [{ id: account_id, household_id, visibility: 'family' }];
  const references = { categories: [], category_groups: [], tags: [] };
  const client = database(records, { accounts, references });
  const scope = { householdId: household_id, accountIds: new Set([account_id]), familyOnly: true, exactSubset: true };
  assert.equal((await fetchReportPeriod(client, period, true, scope)).truncated, true);
  const result = await fetchReportPeriod(client, period, true, { ...scope, currency: 'cad' });
  assert.equal(result.truncated, false);
  assert.deepEqual(result.transactions.map(({ amount_cents }) => amount_cents), [-501, 25]);
  await assert.rejects(fetchReportPeriod(client, period, true, { ...scope, currency: 'C_D' }), /three-letter currency/);

  // A USD account can also contain tagged entries in another currency. They
  // must remain selectable even when 20,000 USD rows precede them.
  const signal = new AbortController().signal;
  let lookups = 0;
  client.rpc = (name, args) => {
    lookups++;
    assert.equal(name, 'read_report_currencies');
    assert.deepEqual(args, { p_household_id: household_id, p_account_ids: [account_id], p_start: period.start, p_end: period.end });
    return { abortSignal: (actual) => {
      assert.equal(actual, signal);
      return { data: ['usd', 'CAD', 'cad', 'invalid'], error: null };
    } };
  };
  const discovery = { ...scope, familyOnly: false, currency: 'CAD', discoverCurrencies: true, signal };
  const statement = await fetchReportPeriod(client, period, true, discovery);
  assert.deepEqual(statement.currencies, ['CAD', 'USD']);
  assert.deepEqual(statement.transactions.map(({ amount_cents }) => amount_cents), [-501, 25]);
  const family = await fetchReportPeriod(client, period, true, { ...discovery, familyOnly: true });
  assert.equal(family.currencies, undefined);
  const empty = await fetchReportPeriod(client, period, true, { ...discovery, accountIds: new Set() });
  assert.deepEqual(empty.currencies, []);
  assert.equal(lookups, 1);
  client.rpc = () => ({ abortSignal: () => ({ data: null, error: new Error('Access changed') }) });
  await assert.rejects(fetchReportPeriod(client, period, true, discovery), /Access changed/);
});

test('currency discovery preserves a prior-only code independently of the personal report row limit', async () => {
  const prior = { start: '2026-11-01', end: '2026-11-21' };
  const householdId = 'home';
  const accountId = 'checking';
  const row = (id, currency, date, amount_cents) => ({ ...entry(id, date), household_id: householdId, account_id: accountId, currency, amount_cents });
  const ledger = [
    ...Array.from({ length: REPORT_ROW_LIMIT + 1 }, (_, index) => row(String(index).padStart(5, '0'), 'USD', '2026-12-20', -200)),
    row('current-eur', 'EUR', '2026-12-18', -109),
    row('prior-cad', 'cAd', '2026-11-18', -501),
  ];
  const client = database(ledger, {
    accounts: [{ id: accountId, household_id: householdId, visibility: 'private', currency: 'USD' }],
    references: { categories: [], category_groups: [], tags: [] },
  });
  client.rpc = (name, { p_household_id, p_account_ids, p_start, p_end }) => {
    assert.equal(name, 'read_report_currencies');
    assert.equal(p_household_id, householdId);
    assert.deepEqual(p_account_ids, [accountId]);
    const currencies = new Set(ledger.filter(({ date }) => p_start <= date && date <= p_end).map(({ currency }) => currency));
    return { data: [...currencies], error: null };
  };
  const scope = { householdId, accountIds: new Set([accountId]) };
  assert.equal((await fetchReportPeriod(client, period, true, scope)).truncated, true);
  const [current, comparison] = await Promise.all([
    fetchReportCurrencies(client, period, scope), fetchReportCurrencies(client, prior, scope),
  ]);
  const selection = { preferred: 'EUR', accounts: ['USD'], current, comparison };
  assert.deepEqual(reportCurrencySelection({ ...selection, requested: null }), { currency: 'EUR', choices: ['CAD', 'EUR', 'USD'] });
  const { currency } = reportCurrencySelection({ ...selection, requested: 'CAD' });
  const currentReport = await fetchReportPeriod(client, period, true, { ...scope, currency });
  const priorReport = await fetchReportPeriod(client, prior, true, { ...scope, currency });
  assert.deepEqual([currentReport.truncated, priorReport.truncated], [false, false]);
  assert.deepEqual(currentReport.transactions, []);
  assert.deepEqual(priorReport.transactions.map(({ amount_cents }) => amount_cents), [-501]);
});

test('a personal account subtotal stays complete when other visible accounts exceed the report cap', async () => {
  const household_id = 'home';
  const accounts = [
    { id: 'family', household_id, visibility: 'family' },
    { id: 'private', household_id, visibility: 'private' },
  ];
  const references = { categories: [], category_groups: [], tags: [] };
  const records = [
    ...Array.from({ length: REPORT_ROW_LIMIT + 1 }, (_, index) => ({
      ...entry(String(index).padStart(5, '0')), household_id, account_id: 'family',
    })),
    { ...entry('private-posted', '2026-12-19'), household_id, account_id: 'private' },
  ];
  const client = database(records, { accounts, references });
  const full = await fetchReportPeriod(client, period, true, { householdId: household_id, accountIds: new Set(['family', 'private']) });
  assert.equal(full.truncated, true);
  const filtered = await fetchReportPeriod(client, period, true, {
    householdId: household_id, accountIds: new Set(['private']), exactSubset: true,
  });
  assert.equal(filtered.truncated, false);
  assert.deepEqual(filtered.transactions.map(({ id }) => id), ['private-posted']);
});
