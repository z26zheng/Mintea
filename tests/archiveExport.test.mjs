import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

const archiveUrl = new URL('../apps/mintea/lib/archive.ts', import.meta.url).href;
const loaderUrl = new URL('../apps/mintea/lib/archiveQueries.ts', import.meta.url).href;
const coreUrl = new URL('../packages/core/src/', import.meta.url);
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  if (context.parentURL?.startsWith(coreUrl.href) && specifier.startsWith('.') && !specifier.endsWith('.mjs') && !specifier.endsWith('.ts')) {
    return nextResolve(specifier + '.ts', context);
  }
  if ([loaderUrl, archiveUrl].includes(context.parentURL) && specifier === './exportCancellation') {
    return nextResolve('./exportCancellation.ts', context);
  }
  if (context.parentURL === loaderUrl && specifier === '@mintea/core') {
    const stub = `
      export { verifyExportTransactionRevisions } from '${new URL('db/export.ts', coreUrl).href}';
      export const fetchActivitySavedSearches = async (client, household, signal, includeQuery) => {
        const { data, error } = await client.rpc('list_activity_saved_searches_v2', { p_household_id: household, p_include_query: includeQuery })
          .abortSignal(signal);
        if (error || !data) throw new Error('Could not verify the saved searches.');
        return data.map((row) => ({ id: row.id, name: row.name, revision: row.revision, settings: row.settings, queryText: row.query_text }));
      };
      export const fetchProfile = (client) => client.archiveProfile();
      export const readMfaStatus = async (check) => (await check()).data.status;
      export const readSavedReportView = (record) => record;
    `;
    return { url: `data:text/javascript,${encodeURIComponent(stub)}`, shortCircuit: true };
  }
  if (context.parentURL === loaderUrl && specifier === './archive') return nextResolve('./archive.ts', context);
  return nextResolve(specifier, context);
} });
const { ARCHIVE_FIELDS, archiveInteger, assembleArchive, assertArchiveAccess, readArchivePages } = await import(archiveUrl);
const { prepareArchive, readArchiveAccess, verifyArchiveBeforeSave } = await import(loaderUrl);
hooks.deregister();

const noPlan = { storage: 'current_web_session', currency: 'USD', goals: [], scenario: null, scenarios: [] };
const empty = () => Object.fromEntries(Object.keys(ARCHIVE_FIELDS).map((section) => [section, []]));
const date = '2026-12-21T12:00:00.000Z';
const scope = { familyGoals: [], readerId: 'reader', householdId: 'family', timezone: 'UTC', accounts: [
  { id: 'mine', visibility: 'private', owner_user_id: 'reader', current_balance_cents: '9223372036854775807' },
  { id: 'shared', visibility: 'family', owner_user_id: 'partner', current_balance_cents: '-123', type: 'investment', is_asset: true, is_hidden: false },
] };

test('private business settings stay portable only when all filters can be preserved', () => {
  const rows = empty();
  rows.tags = [{ id: 'rental' }];
  const settings = {
    analysis: 'business', currency: 'USD', grouping: 'category', period: { preset: 'ytd' },
    filters: { accountIds: ['mine'], categoryIds: [], merchantIds: [], tagIds: ['rental'] },
  };
  rows.saved_reports = [
    { id: 'available', name: 'Rental', settings, created_at: date, updated_at: date },
    { id: 'unavailable', name: 'Former rental', created_at: date, updated_at: date,
      settings: { ...settings, filters: { ...settings.filters, tagIds: ['rental', 'private-other'] } } },
  ];
  const archive = assembleArchive(rows, scope, noPlan, date);
  assert.deepEqual(archive.data.saved_reports, [
    { ...rows.saved_reports[0], filters_redacted: false },
    { ...rows.saved_reports[1], settings: null, filters_redacted: true },
  ]);
  assert.doesNotMatch(JSON.stringify(archive), /private-other/);
});

test('money is exact above the JS safe integer limit and rejects already-rounded numeric values', () => {
  assert.equal(archiveInteger('9223372036854775807'), '9223372036854775807');
  assert.equal(archiveInteger(-19), '-19');
  assert.throws(() => archiveInteger(Number.MAX_SAFE_INTEGER + 1), /exactly/);
  assert.throws(() => archiveInteger('1.23'), /exactly/);
});

test('the archive uses an allowlist and redacts unexported references without broadening saved reports silently', () => {
  const rows = empty();
  rows.transactions = [
    { id: 'shared-payment', account_id: 'shared', amount_cents: '-1001', notes: 'User note', transfer_pair_id: 'private-pair', plaid_transaction_id: 'SECRET' },
    { id: 'split-parent', account_id: 'mine', amount_cents: -2500, has_splits: true },
    { id: 'split-child', account_id: 'mine', amount_cents: -1000, parent_id: 'split-parent', split_position: 1 },
  ];
  rows.category_groups = [{ id: 'group' }];
  rows.categories = [{ id: 'category', group_id: 'group' }];
  rows.budget_irregular_targets = [{ id: 'cycle', category_id: 'category', start_month: '2027-03-01',
    due_month: '2027-04-01', due_date: '2027-04-28', target_cents: 30001, opening_cents: 0,
    series_id: 'SECRET-series', repeat_cadence: 'quarterly', cycle_number: 2, initial_schedule: 'SECRET' }];
  rows.tags = [{ id: 'tag' }];
  rows.account_rules = [
    { id: 'keep', account_id: 'mine', tag_id: 'tag', match_currency: 'CAD', flag_for_review: true },
    { id: 'omit', account_id: 'mine', tag_id: 'SECRET' },
  ];
  rows.transaction_tags = [{ transaction_id: 'split-child', tag_id: 'tag' }, { transaction_id: 'private', tag_id: 'tag' }];
  rows.merchants = [{ id: 'owned', account_id: 'mine' }, { id: 'external', account_id: 'partner-private', name: 'SECRET' }];
  rows.saved_reports = [{ id: 'report', name: 'Saved', settings: {
    period: { preset: 'thisMonth', extra: 'SECRET' }, currency: 'USD', grouping: 'category',
    filters: { accountIds: ['mine', 'partner-private'], categoryIds: ['category'], merchantIds: ['owned', 'external'], tagIds: ['tag'], storage_key: 'SECRET' },
  } }];
  rows.investment_holdings = [{ id: 'position', account_id: 'shared' }];
  rows.investment_cash_flows = [{ id: 'flow', account_id: 'shared', flow_date: '2026-12-01', direction: 'deposit',
    currency: 'USD', amount_cents: '9007199254740991', create_request_id: 'SECRET' }];
  rows.investment_holding_prices = [
    { id: 'recorded', holding_id: 'position', price_as_of: '2026-12-02', unit_price_micros: 229700, quantity_micros: null, extra: 'SECRET' },
    { id: 'SECRET', holding_id: 'other-position', price_as_of: '2026-12-01', unit_price_micros: 1 },
  ];
  rows.savings_goals = [{ id: 'goal', saved_cents: 30 }];
  rows.savings_funding = [{ goal_id: 'goal', account_id: 'partner-private', allocated_cents: 30, account_name: 'SECRET' }];
  rows.savings_contributions = [{ id: 'contribution', goal_id: 'goal', amount_cents: 10 }, { id: 'invalid', goal_id: 'partner-goal', amount_cents: 5 }];
  rows.bill_plans = [{ id: 'bill', account_id: 'shared', evidence_ids: ['shared-payment', 'private'], source_payment_id: 'private',
    anchor_date: '2027-02-28', month_anchor_day: 31,
    subscription_price_history: [{ before: '2027-06-30', amount_cents: 1500, internal: 'SECRET' }] }];
  rows.bill_occurrences = [{ bill_id: 'bill', nominal_date: '2026-12-21', ignored_payment_ids: ['private'] }];
  const archive = assembleArchive(rows, scope, noPlan, date);
  assert.equal(archive.version, 2);
  assert.deepEqual(archive.data.budget_irregular_targets, [{ id: 'cycle', category_id: 'category',
    start_month: '2027-03-01', due_month: '2027-04-01', due_date: '2027-04-28', target_cents: '30001', opening_cents: '0',
    series_id: 'repeat_1', repeat_cadence: 'quarterly', cycle_number: 2 }]);
  assert.equal(archive.data.accounts[0].current_balance_cents, '9223372036854775807');
  assert.deepEqual(archive.data.accounts.map(({ ownership }) => ownership), ['reader', 'family_member']);
  assert.equal(archive.data.transactions[0].notes, 'User note');
  assert.equal(archive.data.transactions[0].transfer_pair_id, null);
  assert.equal(archive.data.transactions[2].parent_id, 'split-parent');
  assert.equal(archive.data.transaction_tags.length, 1);
  assert.deepEqual(archive.data.account_rules.map(({ tag_id }) => tag_id), ['tag', null]);
  assert.equal(archive.data.account_rules[0].match_currency, 'CAD');
  assert.equal(archive.data.account_rules[0].flag_for_review, true);
  assert.equal(archive.data.saved_reports[0].filters_redacted, true);
  assert.deepEqual(archive.data.saved_reports[0].settings.filters.accountIds, ['mine']);
  assert.deepEqual(archive.data.investment_holding_prices, [
    { id: 'recorded', holding_id: 'position', price_as_of: '2026-12-02', currency: null, unit_price_micros: '229700', quantity_micros: null },
  ]);
  assert.deepEqual(archive.data.investment_cash_flows, [
    { id: 'flow', account_id: 'shared', flow_date: '2026-12-01', direction: 'deposit', currency: 'USD', amount_cents: '9007199254740991' },
  ]);
  assert.equal(archive.data.savings_funding[0].account_id, null);
  assert.deepEqual(archive.data.savings_contributions.map(({ amount_cents }) => amount_cents), ['10']);
  assert.deepEqual(archive.data.bill_plans[0].evidence_ids, ['shared-payment']);
  assert.equal(archive.data.bill_plans[0].month_anchor_day, 31);
  assert.equal(archive.data.bill_plans[0].source_payment_id, null);
  assert.deepEqual(archive.data.bill_plans[0].subscription_price_history, [{ before: '2027-06-30', amount_cents: '1500' }]);
  assert.deepEqual(archive.data.bill_occurrences[0].ignored_payment_ids, []);
  assert.doesNotMatch(JSON.stringify(archive), /SECRET|partner-private|owner_user_id|plaid_transaction_id|storage_key/);
  rows.transactions.push({ id: 'unknown', account_id: 'changed', amount_cents: 1 });
  assert.throws(() => assembleArchive(rows, scope, noPlan, date), /access changed/i);
  rows.transactions.pop();
  rows.investment_cash_flows.push({ id: 'off-scope', account_id: 'partner-private', amount_cents: 5 });
  assert.throws(() => assembleArchive(rows, scope, noPlan, date), /account access changed/i);
});

test('revalidation fails when sharing, account scope or the reader changes', () => {
  assert.doesNotThrow(() => assertArchiveAccess(scope, { ...scope, accounts: [...scope.accounts].reverse() }));
  assert.throws(() => assertArchiveAccess(scope, { ...scope, accounts: scope.accounts.slice(0, 1) }), /access.*changed/);
  assert.throws(() => assertArchiveAccess(scope, { ...scope, accounts: scope.accounts.map((row) => ({ ...row, visibility: 'private' })) }), /access.*changed/);
  assert.throws(() => assertArchiveAccess(scope, { ...scope, readerId: 'new-reader' }), /access.*changed/);
  assert.throws(() => assertArchiveAccess(scope, { ...scope, accounts: scope.accounts.map((row) => ({ ...row, is_hidden: true })) }), /access.*changed/);
});

test('archive pages continue after a short server page, check composite key order, and stop on cancellation or limits', async () => {
  const signal = new AbortController().signal;
  const seen = [];
  const first = { bill_id: 'bill-a', nominal_date: '2026-12-01' };
  const second = { bill_id: 'bill-a', nominal_date: '2026-12-02' };
  const rows = await readArchivePages({ keys: ['bill_id', 'nominal_date'], signal, onPage: () => {}, load: async (cursor) => {
    seen.push(cursor);
    if (!cursor) return [first];
    return cursor[1] === first.nominal_date ? [second] : [];
  } });
  assert.deepEqual(rows, [first, second]);
  assert.deepEqual(seen, [undefined, ['bill-a', first.nominal_date], ['bill-a', second.nominal_date]]);
  await assert.rejects(readArchivePages({ keys: ['id'], signal, onPage: () => {}, load: async () => [{ id: 'repeat' }] }), /changed/);
  await assert.rejects(readArchivePages({ keys: ['id'], signal, onPage: () => { throw new Error('Limit'); }, load: async () => [{ id: 'one' }] }), /Limit/);
  const aborted = new AbortController();
  aborted.abort();
  await assert.rejects(readArchivePages({ keys: ['id'], signal: aborted.signal, onPage: () => {}, load: async () => assert.fail('loaded after cancellation') }), { name: 'AbortError' });
});

const savingsContributionRows = [
  { id: 'add-1', goal_id: 'goal', amount_cents: 3, created_at: date, reversed_at: null },
  { id: 'add-2', goal_id: 'goal', amount_cents: 4, created_at: date, reversed_at: null },
];

/** Simulate a PostgREST proxy with a one-row response cap and no network access. */
function createStub({ revokeAfterRead = false, familyChange = false, incomplete = false, mfa = 'ready', portableMetadata = false,
  tagAssignments = [], maxPage = 1, historyPage, profileState, accountVersions, ownedId = 'mine', sharedId = 'shared',
  transferReceipts = () => [], savingsRevision = () => 2, contributionPlans = () => [], contributionPlanEntries = () => [],
  contributionActivity = () => savingsContributionRows, contributionActivityError = () => null,
  openLotJournals = () => [], openLotHoldings = () => [], investmentDisposals = () => [], irregularFundingChecks = () => [],
  ownedAccountType = 'depository', accountState = (row) => row, activitySearches = () => [], archivedBalances,
  archivedBills = () => [], archivedBillOccurrences = () => [], billPaymentRows = () => [], billPaymentsError = () => null,
  subscriptionRateRows = () => [],
  ledgerState = (rows) => rows, attributionState = (rows) => rows, catalogState = (_name, rows) => rows,
  deniedCatalogs = new Set() } = {}) {
  let profileReads = 0;
  const requests = [];
  const account = (id, visibility, owner_user_id, household_id = 'family') => ({
    id, visibility, owner_user_id, household_id, deleted_at: null, merged_into_account_id: null,
    current_balance_cents: 9223372036854775807n, currency: 'EUR', plaid_account_id: 'PRIVATE_PROVIDER_ID',
    type: id === ownedId ? ownedAccountType : 'investment', is_asset: true, is_hidden: false, updated_at: date,
  });
  const accountRows = [account(ownedId, 'private', 'reader'), account(sharedId, 'family', 'partner'),
    account('other-private', 'private', 'partner'), account('foreign', 'family', 'reader', 'another')];
  const tables = {
    accounts: () => (revokeAfterRead && profileReads > 1 ? accountRows.filter((row) => row.id !== sharedId) : accountRows).map(
      (row) => accountState({ ...row, updated_at: accountVersions?.(row.id) ?? row.updated_at })),
    account_balances: () => archivedBalances ?? [{ id: 'balance', account_id: sharedId, household_id: 'family', balance_cents: 123n }],
    transactions: () => ledgerState([{ id: 'entry', account_id: sharedId, household_id: 'family', is_hidden: false,
      deleted_at: null, updated_at: date, amount_cents: -12n },
      ...portableMetadata ? [{ id: 'owned-entry', account_id: ownedId, household_id: 'family', deleted_at: null,
        is_hidden: false, updated_at: date, amount_cents: -25n, category_id: 'groceries', category_overridden: true, needs_review: true }] : []]),
    categories: () => catalogState('categories', portableMetadata ? [{ id: 'groceries', group_id: 'everyday', household_id: 'family', name: 'Groceries' }] : []),
    category_groups: () => portableMetadata ? [{ id: 'everyday', household_id: 'family', name: 'Everyday', type: 'expense' }] : [],
    family_transaction_attributions: () => attributionState([
      { account_id: sharedId, household_id: 'family', transaction_id: 'entry', member_user_id: 'SECRET-R', revision: 'SECRET' },
      { account_id: ownedId, household_id: 'family', transaction_id: 'other', member_user_id: 'SECRET-S' },
    ]),
    investment_holdings: () => [{ id: 'visible', account_id: sharedId }, { id: 'other', account_id: 'other-private' }, ...openLotHoldings()],
    investment_open_lot_journals: openLotJournals,
    list_investment_disposals: investmentDisposals,
    investment_holding_prices: () => [
      { id: 'price-1', holding_id: 'visible', unit_price_micros: 1n, quantity_micros: null },
      { id: 'price-2', holding_id: 'visible', unit_price_micros: 9007199254740993n, quantity_micros: 1300000n },
      { id: 'price-3', holding_id: 'other', unit_price_micros: 230000n, quantity_micros: null },
    ],
    investment_cash_flows: () => [
      { id: 'flow-1', account_id: sharedId, flow_date: '2026-12-01', direction: 'deposit', amount_cents: 1001n, currency: 'EUR' },
      { id: 'flow-2', account_id: sharedId, flow_date: '2026-12-02', direction: 'withdrawal', amount_cents: 213n, currency: 'EUR' },
      { id: 'private-flow', account_id: 'other-private', flow_date: '2026-12-01', direction: 'deposit', amount_cents: 431n, currency: 'EUR' },
      { id: 'wrong-account-type', account_id: ownedId, flow_date: '2026-12-01', direction: 'deposit', amount_cents: 12n, currency: 'EUR' },
    ],
    savings_goals: () => [{ id: 'goal', household_id: 'family', owner_user_id: 'reader', saved_cents: 123n, revision: savingsRevision() },
      { id: 'other-goal', household_id: 'family', owner_user_id: 'partner', saved_cents: 999n, revision: 9 }],
    savings_contribution_plans: contributionPlans,
    savings_contribution_plan_entries: contributionPlanEntries,
    recurring_bill_plans: archivedBills,
    recurring_bill_occurrences: archivedBillOccurrences,
    read_reviewed_bill_payment_matches: billPaymentRows,
    read_subscription_rate_reviews: subscriptionRateRows,
    merchants: () => catalogState('merchants', []),
    tags: () => catalogState('tags', [{ id: 'vacation', household_id: 'family', name: 'Vacation' }, ...tagAssignments.map(({ tag_id }) => ({
      id: tag_id, household_id: 'family', name: 'Archived tag',
    }))]),
    transaction_tags: () => tagAssignments.map((row) => ({ ...row, household_id: 'family' })),
    budget_tag_plans: () => [
      { id: 'plan-1', household_id: 'family', owner_user_id: 'reader', tag_id: 'vacation', month: '2026-12-01', cap_cents: 25_000n },
      { id: 'plan-2', household_id: 'family', owner_user_id: 'reader', tag_id: 'outdated-tag', month: '2027-01-01', cap_cents: 20_000n },
      { id: 'partner-plan', household_id: 'family', owner_user_id: 'partner', tag_id: 'vacation', month: '2026-12-01', cap_cents: 90_000n },
      { id: 'other-household-plan', household_id: 'another', owner_user_id: 'reader', tag_id: 'vacation', month: '2026-12-01', cap_cents: 10_000n },
    ],
    budget_irregular_funding_checks: irregularFundingChecks,
    get_savings_goal_funding: () => [],
    list_family_savings_goals: () => [{
      id: 'shared-goal', name: 'Rainy day', target_cents: 30000n, saved_cents: 1214n,
      participants: ['SECRET'], revision: familyChange && profileReads > 1 ? 'revision-2' : 'SECRET-version',
    }],
    list_family_savings_activity: () => [
      { id: 'z-id', amount_cents: 1013n, recorded_on: '2026-12-21', mine: true, contributor: 'SECRET-a' },
      ...incomplete ? [] : [{ id: 'a-id', amount_cents: 201n, recorded_on: '2026-12-20', mine: false, contributor: 'SECRET-b' }],
    ],
    list_savings_contribution_activity: contributionActivity,
    list_savings_contributions: () => savingsContributionRows,
    list_savings_transfer_receipts: transferReceipts,
    read_archive_receipt_metadata: () => portableMetadata ? [
      { id: 'SECRET-receipt-a', transaction_id: 'owned-entry', content_type: 'image/png', size_bytes: 25, description: 'Supply receipt', created_at: date },
      { id: 'SECRET-receipt-b', transaction_id: 'entry', content_type: 'application/pdf', size_bytes: 29, description: 'SECRET other member' },
    ] : [],
    read_plaid_activity_review_page: () => portableMetadata ? [
      { id: 'SECRET-review-a', kind: 'split_currency', state: 'applied', old_amount: 9223372036854775807n,
        bank_amount: -9007199254740993n, old_currency: 'USD', bank_currency: 'CAD', old_date: '2026-12-19', bank_date: '2026-12-20',
        applied_transaction_id: 'owned-entry', created_at: date, item_id: 'SECRET', provider_id: 'SECRET', allocations: [{ description: 'SECRET' }] },
      { id: 'SECRET-review-b', kind: 'transfer_change', state: 'pending', old_amount: 99n, bank_amount: 88n,
        applied_transaction_id: 'entry', item_id: 'SECRET' },
    ] : [],
    notification_preferences: () => portableMetadata ? [
      { user_id: 'reader', notification_kind: 'weekly-review', in_app_enabled: true, email_enabled: false,
        quiet_hours_start: '22:00:00', quiet_hours_end: '06:15:00', timezone: 'Europe/Paris', device_id: 'SECRET' },
      { user_id: 'partner', notification_kind: 'SECRET-other', email_enabled: true },
    ] : [],
  };
  function query(name, args) {
    const filters = [];
    const inclusions = {};
    const order = [];
    let fields = null;
    let signal;
    let limit = maxPage;
    const source = {
      select: (columns) => { fields = columns.split(','); return source; },
      abortSignal: (next) => { signal = next; return source; },
      single: async () => {
        signal?.throwIfAborted?.();
        requests.push({ name, args, fields });
        assert.equal(name, 'read_my_family_sharing_history');
        return historyPage ? historyPage(args) : {
          data: { recording_started_at: date, events: [], next_before_at: null, next_before_id: null },
          error: null,
        };
      },
      eq: (column, value) => { filters.push((row) => row[column] === value); return source; },
      is: (column, value) => source.eq(column, value),
      in: (column, values) => { inclusions[column] = values; filters.push((row) => values.includes(row[column])); return source; },
      gt: (column, value) => { filters.push((row) => row[column] > value); return source; },
      or: (filter) => {
        const keys = /^([\w]+)\.gt\.([\w-]+),and\(\1\.eq\.\2,([\w]+)\.gt\.([\w-]+)\)$/.exec(filter);
        assert.ok(keys, filter);
        const [, first, value, second, tail] = keys;
        filters.push((row) => row[first] > value || (row[first] === value && row[second] > tail));
        return source;
      },
      limit: (count) => { limit = Math.min(count, maxPage); return source; },
      order: (column) => { order.push(column); return source; },
      then(resolve) {
        signal?.throwIfAborted?.();
        requests.push({ name, args, fields, inclusions });
        if (deniedCatalogs.has(name)) return Promise.resolve({ data: null, error: { code: '42501' } }).then(resolve);
        if (name === 'read_reviewed_bill_payment_matches') {
          const error = billPaymentsError();
          if (error) return Promise.resolve({ data: null, error }).then(resolve);
        }
        if (name === 'list_activity_saved_searches_v2') return Promise.resolve({ data: activitySearches(), error: null }).then(resolve);
        if (name === 'list_savings_contribution_activity') {
          const error = contributionActivityError(args);
          if (error) return Promise.resolve({ data: null, error }).then(resolve);
        }
        let rows = tables[name]?.() ?? [];
        if (args?.p_before_id) rows = rows.slice(rows.findIndex((entry) => entry.id === args.p_before_id) + 1);
        if (args?.p_after_id) rows = rows.filter(({ id }) => id > args.p_after_id);
        const key = (row) => order.map((column) => row[column]).join('\0');
        const raw = rows.filter((row) => filters.every((filter) => filter(row))).sort((a, b) => key(a).localeCompare(key(b))).slice(0, limit);
        const data = fields ? raw.map((row) => Object.fromEntries(fields.map((field) => {
          const [alias, actual = alias] = field.split('::')[0].split(':');
          return [alias, field.endsWith('::text') && row[actual] != null ? String(row[actual]) : row[actual] ?? null];
        }))) : raw;
        return Promise.resolve({ data, error: null }).then(resolve);
      },
    };
    return source;
  }
  return {
    requests, from: query, rpc: query,
    archiveProfile: async () => { profileReads += 1; return { id: 'reader', household_id: 'family', timezone: 'UTC', currency: 'EUR', ...profileState?.(profileReads) }; },
    auth: { mfa: { getAuthenticatorAssuranceLevel: async () => ({ data: { status: mfa }, error: null }) } },
  };
}

const options = () => ({ readerId: 'reader', localGoals: [], scenarios: [], signal: new AbortController().signal, onProgress: () => {} });

function verifyReviewedLedger(fixture, { access, archive, savingsTransfers, openLots, activitySearches, ledgerRevisions, billPaymentMatches, subscriptionRates }) {
  return verifyArchiveBeforeSave(fixture, access, archive.data.account_sharing_history,
    savingsTransfers, openLots, activitySearches, options().signal, {
      ledger: { revisions: ledgerRevisions, transactions: archive.data.transactions,
        attributions: archive.data.family_attributions, catalog: archive.data },
      billPayments: { matches: billPaymentMatches, bills: archive.data.bill_plans, transactions: archive.data.transactions },
      subscriptionRates: { rates: subscriptionRates, bills: archive.data.bill_plans, transactions: archive.data.transactions },
    });
}

const billMatchDate = '2026-12-21';
const portableBill = { id: 'utility', household_id: 'family', user_id: 'reader', account_id: 'mine', state: 'tracked',
  classification: 'bill', name: 'Utility', currency: 'EUR', updated_at: date };
const portableMatch = { bill_id: portableBill.id, nominal_date: billMatchDate, payment_id: 'owned-entry', payment_date: billMatchDate,
  amount_cents: 25n, plan_revision: date, occurrence_revision: null, payment_revision: date,
  payment_description: 'PRIVATE MATCH DESCRIPTION', review_token: 'PRIVATE REVIEW TOKEN', id: 'PRIVATE MATCH JOURNAL' };
const billPaymentLedger = (rows) => rows.map((row) => ({ ...row, is_pending: false, date: billMatchDate, currency: 'EUR' }));

test('the private archive preserves only scoped bill and transaction references and rechecks them at save', async () => {
  let matches = [portableMatch, { ...portableMatch, bill_id: 'hidden-bill' }, { ...portableMatch, bill_id: 'other-member-bill' },
    { ...portableMatch, nominal_date: '2026-12-22', payment_id: 'omitted-txn' },
    { ...portableMatch, nominal_date: '2026-12-23', payment_id: 'hidden-payment' },
    { ...portableMatch, bill_id: 'hidden-account-bill', payment_id: 'hidden-account-payment' }];
  const fixture = createStub({ portableMetadata: true,
    archivedBills: () => [portableBill, { ...portableBill, id: 'hidden-bill', state: 'hidden' },
      { ...portableBill, id: 'other-member-bill', user_id: 'partner' },
      { ...portableBill, id: 'hidden-account-bill', account_id: 'shared' }],
    billPaymentRows: () => matches,
    accountState: (row) => row.id === 'shared' ? { ...row, is_hidden: true } : row,
    ledgerState: (rows) => billPaymentLedger([...rows,
      { id: 'hidden-payment', account_id: 'mine', household_id: 'family', is_hidden: true, amount_cents: -25n, updated_at: date, deleted_at: null },
      { id: 'hidden-account-payment', account_id: 'shared', household_id: 'family', is_hidden: false, amount_cents: -25n, updated_at: date, deleted_at: null },
    ]),
  });
  const prepared = await prepareArchive(fixture, options());
  assert.deepEqual(prepared.archive.data.bill_payment_matches, [
    { bill_id: 'utility', nominal_date: billMatchDate, transaction_id: 'owned-entry' },
  ]);
  assert.doesNotMatch(JSON.stringify([prepared.archive, prepared.billPaymentMatches]), /PRIVATE MATCH|PRIVATE REVIEW|omitted-txn|other-member-bill/);
  const reads = fixture.requests.filter(({ name }) => name === 'read_reviewed_bill_payment_matches');
  assert.ok(reads.length > 4, 'check again after paging through the initial match snapshot');
  assert.ok(reads.every(({ fields }) => !fields.includes('*') && !fields.includes('payment_description') && !fields.includes('review_token')));
  await verifyReviewedLedger(fixture, prepared);
  matches = matches.slice(1);
  await assert.rejects(verifyReviewedLedger(fixture, prepared), /verify your bill payment matches/);
});

test('archive preparation rejects match drift and older services omit the optional links', async () => {
  let installed = false;
  const fallback = createStub({ archivedBills: () => [portableBill], portableMetadata: true, ledgerState: billPaymentLedger,
    billPaymentsError: () => installed ? null : { code: 'PGRST202' }, billPaymentRows: () => [portableMatch] });
  const prepared = await prepareArchive(fallback, options());
  assert.deepEqual(prepared.archive.data.bill_payment_matches, []);
  await verifyReviewedLedger(fallback, prepared);
  installed = true;
  await assert.rejects(verifyReviewedLedger(fallback, prepared), /verify your bill payment matches/);

  const denied = createStub({ archivedBills: () => [portableBill], portableMetadata: true,
    ledgerState: billPaymentLedger, billPaymentsError: () => ({ code: '42501' }) });
  await assert.rejects(prepareArchive(denied, options()), /verify your bill payment matches/);

  let fresh;
  fresh = createStub({ archivedBills: () => [portableBill], portableMetadata: true, ledgerState: billPaymentLedger,
    billPaymentRows: () => fresh.requests.filter(({ name }) => name === 'read_reviewed_bill_payment_matches').length <= 2
      ? [portableMatch] : [{ ...portableMatch, payment_revision: '2026-12-21T13:00:00.000Z' }],
  });
  await assert.rejects(prepareArchive(fresh, options()), /verify your bill payment matches/);
});

test('the archive includes the original reader’s private subscription rates without payment content or unreadable references', async () => {
  const subscription = { ...portableBill, id: 'subscription', classification: 'subscription', source_payment_id: 'old-anchor' };
  const review = { id: 'internal-review', revision: 2, bill_id: subscription.id, baseline_cents: 50n, confirmed_cents: 25n,
    first_charge_on: billMatchDate, currency: 'EUR', cadence: 'monthly', comparable: true, payment_id: 'owned-entry',
    description: 'PRIVATE PAYMENT CONTENT', membership_token: 'PRIVATE MEMBERSHIP' };
  let reviews = [review, { ...review, id: 'hidden-review', bill_id: 'other-reader', baseline_cents: 999999n },
    { ...review, id: 'shared-review', bill_id: 'shared-subscription', payment_id: 'entry' }];
  const fixture = createStub({ portableMetadata: true, ledgerState: billPaymentLedger,
    archivedBills: () => [subscription, { ...subscription, id: 'other-reader', user_id: 'partner' },
      { ...subscription, id: 'shared-subscription', account_id: 'shared' }], subscriptionRateRows: () => reviews });
  const prepared = await prepareArchive(fixture, options());
  assert.deepEqual(prepared.archive.data.subscription_rate_reviews, [{ bill_id: subscription.id, baseline_cents: '50', confirmed_cents: '25',
    first_charge_on: billMatchDate, currency: 'EUR', cadence: 'monthly', comparable: true, transaction_id: 'owned-entry' }]);
  assert.doesNotMatch(JSON.stringify(prepared.archive.data.subscription_rate_reviews), /internal-review|PRIVATE|other-reader|shared-review/);
  await verifyReviewedLedger(fixture, prepared);
  reviews = [{ ...review, revision: 3, payment_id: 'unavailable-entry' }];
  await assert.rejects(verifyReviewedLedger(fixture, prepared), /verify your saved subscription rates/);
  const withoutPayment = await prepareArchive(fixture, options());
  assert.equal(withoutPayment.archive.data.subscription_rate_reviews[0].transaction_id, null);
});

test('the archive loader pages through scoped data using explicit casts and reader-owned contribution cursors', async () => {
  const fixture = createStub();
  const { archive } = await prepareArchive(fixture, options());
  assert.deepEqual(archive.data.family_attributions, [{ transaction_id: 'entry', attributed_to: 'family_member_1' }]);
  assert.doesNotMatch(JSON.stringify(archive), /SECRET|member_user_id/);
  assert.deepEqual(archive.data.accounts.map(({ id }) => id), ['mine', 'shared']);
  assert.equal(archive.data.accounts[0].current_balance_cents, '9223372036854775807');
  assert.deepEqual(archive.data.investment_holding_prices.map(({ id, unit_price_micros, quantity_micros }) =>
    [id, unit_price_micros, quantity_micros]), [['price-1', '1', null], ['price-2', '9007199254740993', '1300000']]);
  assert.deepEqual(archive.data.investment_cash_flows.map(({ id, amount_cents }) => [id, amount_cents]), [['flow-1', '1001'], ['flow-2', '213']]);
  assert.deepEqual(archive.data.savings_goals.map(({ id }) => id), ['goal']);
  assert.deepEqual(archive.data.budget_tag_plans.map(({ id, tag_id, month, cap_cents, currency }) => [id, tag_id, month, cap_cents, currency]), [
    ['plan-1', 'vacation', '2026-12-01', '25000', 'USD'], ['plan-2', null, '2027-01-01', '20000', 'USD'],
  ]);
  assert.doesNotMatch(JSON.stringify(archive), /partner-plan|other-household-plan|outdated-tag|owner_user_id/);
  assert.deepEqual(archive.data.savings_contributions.map(({ id }) => id), ['add-1', 'add-2']);
  assert.deepEqual(fixture.requests.filter(({ name }) => name === 'list_savings_contribution_activity').map(({ args }) => args.p_after_id), [null, 'add-1', 'add-2']);
  assert.ok(fixture.requests.find(({ name, fields }) => name === 'transactions' && fields.includes('amount_cents::text')));
  assert.doesNotMatch(JSON.stringify(archive), /PRIVATE_PROVIDER_ID|other-private|foreign|other-goal/);
});

test('private archive keeps the original contribution and reversal date without exporting another reader’s records', async () => {
  const reversedAt = '2026-12-22T12:00:00.000Z';
  const fixture = createStub({ contributionActivity: () => [
    { ...savingsContributionRows[0], can_reverse: true },
    { ...savingsContributionRows[1], reversed_at: reversedAt, request_id: 'PRIVATE-REQUEST' },
    { id: 'peer-contribution', goal_id: 'other-goal', amount_cents: 9, created_at: date, reversed_at: reversedAt },
  ] });
  const { archive } = await prepareArchive(fixture, options());
  assert.deepEqual(archive.data.savings_contributions, [
    { ...savingsContributionRows[0], amount_cents: '3' },
    { ...savingsContributionRows[1], amount_cents: '4', reversed_at: reversedAt },
  ]);
  const reads = fixture.requests.filter(({ name }) => name === 'list_savings_contribution_activity');
  assert.deepEqual(reads.map(({ args }) => args.p_after_id), [null, 'add-1', 'add-2', 'peer-contribution']);
  assert.ok(reads.every(({ args, fields }) =>
    args.p_household_id === 'family' && args.p_goal_id === null &&
    fields.join(',') === 'id,goal_id,amount_cents::text,created_at,reversed_at'));
  assert.equal(fixture.requests.some(({ name }) => name === 'list_savings_contributions'), false);
});

test('the savings archive uses the legacy journal only if the activity RPC is missing before paging', async () => {
  const unavailable = [
    { code: 'PGRST202' },
    { code: '42883', message: 'function public.list_savings_contribution_activity(uuid, uuid, integer, uuid) does not exist' },
  ];
  for (const error of unavailable) {
    const fixture = createStub({ contributionActivityError: () => error });
    const { archive } = await prepareArchive(fixture, options());
    assert.deepEqual(archive.data.savings_contributions, savingsContributionRows.map((row) => ({
      ...row, amount_cents: String(row.amount_cents),
    })));
    const reads = fixture.requests.filter(({ name }) => name === 'list_savings_contributions');
    assert.deepEqual(reads.map(({ args }) => args.p_after_id), [null, 'add-1', 'add-2']);
    assert.ok(reads.every(({ fields }) => !fields.includes('reversed_at')));
    assert.equal(fixture.requests.filter(({ name }) => name === 'list_savings_contribution_activity').length, 1);
  }
  for (const contributionActivityError of [
    ({ p_after_id }) => p_after_id ? unavailable[0] : null,
    () => ({ code: '42501' }),
    () => ({ code: '42883', message: 'function unexpected_helper() does not exist' }),
  ]) {
    const fixture = createStub({ contributionActivityError });
    await assert.rejects(prepareArchive(fixture, options()), /Could not verify your savings contribution history/);
    assert.equal(fixture.requests.some(({ name }) => name === 'list_savings_contributions'), false);
  }
});

test('the raw archive keeps each balance denomination and exact signed amount without guessing an unknown currency', async () => {
  const fixture = createStub({ archivedBalances: [
    { id: 'a', account_id: 'shared', household_id: 'family', date: '2026-12-01', balance_cents: 9007199254740993n,
      balance_currency: 'CAD', investment_currency: 'CAD' },
    { id: 'b', account_id: 'shared', household_id: 'family', date: '2026-12-02', balance_cents: -234n, balance_currency: null },
    { id: 'private', account_id: 'other-private', household_id: 'family', date: '2026-12-01', balance_cents: 1n, balance_currency: 'USD' },
  ] });
  const { archive } = await prepareArchive(fixture, options());
  assert.deepEqual(archive.data.balance_history, [
    { id: 'a', account_id: 'shared', date: '2026-12-01', balance_cents: '9007199254740993', balance_currency: 'CAD', investment_currency: 'CAD' },
    { id: 'b', account_id: 'shared', date: '2026-12-02', balance_cents: '-234', balance_currency: null, investment_currency: null },
  ]);
  assert.ok(fixture.requests.some(({ name, fields }) => name === 'account_balances' && fields.includes('balance_currency') && fields.includes('balance_cents::text')));
});

test('JSON archives retain all of one transaction’s tags across capped join pages', async () => {
  const tagAssignments = Array.from({ length: 1205 }, (_, index) => ({
    transaction_id: 'entry', tag_id: `tag-${String(index).padStart(4, '0')}`,
  }));
  const outside = { transaction_id: 'outside', tag_id: 'unarchived-tag' };
  const fixture = createStub({ maxPage: 350, tagAssignments: [...tagAssignments, outside] });
  const { archive } = await prepareArchive(fixture, options());
  assert.deepEqual(archive.data.transaction_tags, tagAssignments);
  assert.equal(fixture.requests.filter(({ name }) => name === 'transaction_tags').length, 5);
});

test('JSON archive v2 includes own receipt, correction and preference metadata without internal identifiers', async () => {
  const fixture = createStub({ portableMetadata: true });
  const { archive, access } = await prepareArchive(fixture, options());
  assert.equal(archive.version, 2);
  assert.deepEqual(archive.data.receipts, [{ transaction_id: 'owned-entry', content_type: 'image/png',
    size_bytes: 25, description: 'Supply receipt', created_at: date }]);
  const [review, otherReview] = archive.data.bank_activity_reviews;
  assert.deepEqual(review, { kind: 'split_currency', state: 'applied', old_amount_cents: '9223372036854775807',
    old_currency: 'USD', old_date: '2026-12-19', bank_amount_cents: '-9007199254740993', bank_currency: 'CAD',
    bank_date: '2026-12-20', applied_transaction_id: 'owned-entry', created_at: date });
  assert.equal(otherReview.applied_transaction_id, null);
  assert.deepEqual(archive.data.preferences, { preferred_currency: 'EUR', notifications: [{ notification_kind: 'weekly-review',
    in_app_enabled: true, email_enabled: false, quiet_hours_start: '22:00:00', quiet_hours_end: '06:15:00', timezone: 'Europe/Paris' }] });
  const categorized = archive.data.transactions.find(({ id }) => id === 'owned-entry');
  assert.equal(categorized.category_id, 'groceries');
  assert.equal(categorized.category_overridden, true);
  assert.equal(categorized.needs_review, true);
  assert.deepEqual(archive.data.categories.map(({ id, group_id, name }) => [id, group_id, name]), [['groceries', 'everyday', 'Groceries']]);
  assert.deepEqual(archive.data.category_groups.map(({ id, type }) => [id, type]), [['everyday', 'expense']]);
  assert.doesNotMatch(JSON.stringify(archive), /SECRET|provider_id|device_id|item_id|request_id/);
  assert.throws(() => assertArchiveAccess(access, { ...access, currency: 'CAD' }), /preferences/);
  assert.throws(() => assertArchiveAccess(access, { ...access, timezone: 'America/Toronto' }), /preferences/);
});

test('the loader yields no preview if final account scope changes or MFA cannot be verified', async () => {
  await assert.rejects(prepareArchive(createStub({ revokeAfterRead: true }), options()), /access.*changed/);
  await assert.rejects(readArchiveAccess(createStub({ mfa: 'required' }), 'reader', options().signal), /verify your current sign-in/);
});

test('mobile archives distinguish device and session-only plans from browser plans', async () => {
  for (const storage of ['secure_device_storage', 'current_app_session']) {
    const { archive } = await prepareArchive(createStub(), { ...options(), storage });
    assert.equal(archive.data.local_plan.storage, storage);
  }
});

test('a native signal can stop the archive during a page read without returning partial rows', async () => {
  const signal = { aborted: false };
  const client = createStub();
  const access = await readArchiveAccess(client, 'reader', signal);
  assert.equal(access.accounts.length, 2);
  await assert.rejects(readArchivePages({
    keys: ['id'], signal, onPage: () => assert.fail('published a page after cancellation'),
    load: async () => { signal.aborted = true; return [{ id: 'late' }]; },
  }), { name: 'AbortError' });
});

test('JSON archives round-trip the full scenario catalog and keep the original default field', async () => {
  const baseline = { incomeCents: 420_001, spendingCents: 260_002, incomeChangeCents: -15_003, spendingChangeCents: 230, oneTimeCostCents: 500_010, oneTimeMonth: 2, months: 3 };
  const scenarios = [
    { id: 'legacy-scenario', name: 'Saved scenario', assumptions: baseline },
    { id: 'change', name: 'Move to a new city', assumptions: { ...baseline, oneTimeDate: '2027-05-01', months: 6 } },
  ];
  const { archive } = await prepareArchive(createStub(), { ...options(), scenarios });
  const plan = JSON.parse(JSON.stringify(archive)).data.local_plan;
  assert.deepEqual(plan.scenarios.map(({ id, name, one_time_date, income_change_cents, one_time_cost_cents, months }) =>
    [id, name, one_time_date, income_change_cents, one_time_cost_cents, months]), [
    ['legacy-scenario', 'Saved scenario', null, '-15003', '500010', 3],
    ['change', 'Move to a new city', '2027-05-01', '-15003', '500010', 6],
  ]);
  assert.deepEqual(plan.scenario, plan.scenarios[0]);
});

test('archive groups shared attribution without exporting members, child duplicates or stale links', () => {
  const rows = empty();
  const members = ['reader', 'SECRET-B', 'SECRET-D', 'SECRET-B', null, 'SECRET-other', 'SECRET-other', 'SECRET-other', 'SECRET-other'];
  rows.transactions = members.map((_, index) => ({
    id: 'entry-' + index, account_id: index === 5 ? 'mine' : 'shared', is_hidden: index === 6,
    parent_id: index === 7 ? 'entry-1' : null, transfer_pair_id: index === 8 ? 'pair' : null,
  }));
  rows.family_attributions = members.map((user, index) => ({
    transaction_id: 'entry-' + index, account_id: index === 5 ? 'mine' : 'shared', member_user_id: user, roster: 'SECRET',
  }));
  rows.family_attributions.push({ transaction_id: 'entry-4', account_id: 'wrong', member_user_id: 'SECRET-E' });
  const archive = assembleArchive(rows, scope, noPlan, date);
  assert.deepEqual(archive.data.family_attributions, [
    { transaction_id: 'entry-0', attributed_to: 'reader' },
    { transaction_id: 'entry-1', attributed_to: 'family_member_1' },
    { transaction_id: 'entry-2', attributed_to: 'family_member_2' },
    { transaction_id: 'entry-3', attributed_to: 'family_member_1' },
  ]);
  assert.doesNotMatch(JSON.stringify(archive), /SECRET|roster|member_user_id/);
});

test('a statement and its occurrence are archived only when both accounts are active', () => {
  const rows = empty();
  rows.bill_plans = [
    { id: 'statement', card_account_id: 'shared', account_id: 'mine', statement_amount_cents: 1200, statement_minimum_cents: 100 },
    { id: 'ordinary', account_id: 'shared' },
  ];
  rows.bill_occurrences = [{ bill_id: 'statement' }];
  const visible = assembleArchive(rows, scope, noPlan, date).data;
  assert.equal(visible.bill_plans[0].statement_amount_cents, '1200');
  assert.equal(visible.bill_occurrences.length, 1);
  const changed = { ...scope, accounts: [scope.accounts[0], { ...scope.accounts[1], is_hidden: true }] };
  assert.throws(() => assertArchiveAccess(scope, changed), /Account access/);
  const hidden = assembleArchive(rows, changed, noPlan, date).data;
  assert.deepEqual(hidden.bill_plans.map(({ id }) => id), ['ordinary']);
  assert.equal(hidden.bill_occurrences.length, 0);
  assert.equal(hidden.accounts.length, 2);
});

test('transfers export only reciprocal links between two readable transactions', () => {
  const rows = empty();
  rows.transactions = [
    { id: 'debit', account_id: 'mine', amount_cents: -3199, transfer_pair_id: 'credit' },
    { id: 'credit', account_id: 'shared', amount_cents: 3199, transfer_pair_id: 'debit' },
    { id: 'orphan', account_id: 'shared', amount_cents: 3199, transfer_pair_id: 'missing' },
    { id: 'other', account_id: 'shared', amount_cents: -3199, transfer_pair_id: 'missing' },
    { id: 'stale', account_id: 'shared', amount_cents: 3199, transfer_pair_id: 'orphan' },
    { id: 'self', account_id: 'mine', amount_cents: 3199, transfer_pair_id: 'self' },
  ];
  const pairs = () => assembleArchive(rows, scope, noPlan, date).data.transactions.map((row) => row.transfer_pair_id);
  assert.deepEqual(pairs(), ['credit', 'debit', null, null, null, null]);
  rows.transactions.shift();
  assert.deepEqual(pairs(), [null, null, null, null, null]);
});

test('shared savings export uses the reviewed goal revision on every page, exact totals and no member metadata', async () => {
  const api = createStub();
  const { archive, access } = await prepareArchive(api, options());
  assert.deepEqual(archive.data.family_savings_goals, [
    { id: 'shared-goal', name: 'Rainy day', currency: 'USD', target_cents: '30000', saved_cents: '1214' },
  ]);
  assert.deepEqual(archive.data.family_savings_contributions, [
    { id: 'z-id', goal_id: 'shared-goal', amount_cents: '1013', recorded_on: '2026-12-21', mine: true },
    { id: 'a-id', goal_id: 'shared-goal', amount_cents: '201', recorded_on: '2026-12-20', mine: false },
  ]);
  assert.doesNotMatch(JSON.stringify(archive), /SECRET|participants|contributor|revision/);
  const calls = api.requests.filter(({ name }) => name === 'list_family_savings_activity');
  assert.deepEqual(calls.map(({ args }) => args.p_before_id), [null, 'z-id', 'a-id']);
  assert.ok(calls.every(({ args }) => args.p_revision === 'SECRET-version' && args.p_goal_id === 'shared-goal'));
  assert.throws(() => assertArchiveAccess(access, { ...access, familyGoals: [] }), /Family goal/);
  await assert.rejects(prepareArchive(createStub({ familyChange: true }), options()), /Family goal/);
  await assert.rejects(prepareArchive(createStub({ incomplete: true }), options()), /Family goal/);
});

const historyAccount = 'abc10000-0000-4000-8000-000000000001';
const historySharedAccount = 'abc10000-0000-4000-8000-000000000002';
const historyGoneAccount = 'abc10000-0000-4000-8000-000000000003';
const historyEvent = (serial, account_id = historyAccount, props = {}) => ({
  id: `abc20000-0000-4000-8000-${String(serial).padStart(12, '0')}`,
  account_id,
  recorded_at: `2026-12-21T12:00:01.123${String(serial).padStart(3, '0')}+00:00`,
  visibility: 'family', other_members: 2, current_visibility: 'private',
  member_user_id: 'SECRET-member', account_name: 'SECRET-old-name',
  ...props,
});
const historyResult = (events, next = null) => ({
  data: {
    recording_started_at: date, events, next_before_at: next?.recorded_at ?? null, next_before_id: next?.id ?? null,
  },
  error: null,
});

test('sharing history follows exact cursor precision and links only owned, available accounts via v2 aliases', async () => {
  const first = historyEvent(4);
  const anotherOwner = historyEvent(3, historySharedAccount);
  const gone = historyEvent(2, historyGoneAccount);
  const last = historyEvent(1, historyAccount, { visibility: 'private', other_members: 0 });
  const fixture = createStub({ ownedId: historyAccount, sharedId: historySharedAccount, historyPage: (args) => {
    assert.equal(args.p_household_id, 'family');
    return !args.p_before_id ? historyResult([first, anotherOwner], anotherOwner)
      : historyResult([gone, last]);
  } });
  const { access, archive, savingsTransfers, openLots, activitySearches } = await prepareArchive(fixture, options());
  assert.equal(archive.version, 2);
  assert.deepEqual(archive.data.accounts.map(({ id, archive_ref }) => [id, archive_ref]), [
    [historyAccount, 'account_1'], [historySharedAccount, undefined],
  ]);
  assert.deepEqual(archive.data.account_sharing_history, { recording_started_at: date, changes: [
    { account_ref: 'account_1', recorded_at: first.recorded_at, visibility: 'family', other_members: 2 },
    { account_ref: 'account_1', recorded_at: last.recorded_at, visibility: 'private', other_members: 0 },
  ] });
  assert.doesNotMatch(JSON.stringify(archive.data.account_sharing_history), /abc10000|abc20000|SECRET|current_visibility/);
  assert.deepEqual(fixture.requests.filter(({ name }) => name === 'read_my_family_sharing_history').map(({ args }) => args), [
    { p_household_id: 'family' },
    { p_household_id: 'family', p_before_at: anotherOwner.recorded_at, p_before_id: anotherOwner.id },
  ]);
  await verifyArchiveBeforeSave(fixture, access, archive.data.account_sharing_history, savingsTransfers, openLots, activitySearches, options().signal);
});

test('archive rejects repeat, malformed, and stale sharing pages and account versions', async () => {
  const item = historyEvent(1);
  const base = { ownedId: historyAccount };
  await assert.rejects(prepareArchive(createStub({
    ...base, historyPage: () => historyResult([item], item),
  }), options()), /verify your current account sharing history/);
  await assert.rejects(prepareArchive(createStub({
    ...base, historyPage: () => historyResult([{ ...item, current_visibility: 'family' }]),
  }), options()), /verify your current account sharing history/);
  await assert.rejects(prepareArchive(createStub({
    ...base, historyPage: () => ({
      data: { ...historyResult([item]).data, next_before_at: item.recorded_at }, error: null,
    }),
  }), options()), /verify your current account sharing history/);
  let version = date;
  await assert.rejects(prepareArchive(createStub({ ...base,
    accountVersions: () => version,
    historyPage: () => {
      version = '2026-12-21T12:01:00.000Z';
      return historyResult([item]);
    },
  }), options()), /verify your current account sharing history/);
});

test('archive withholds sharing history on changed reader or revoked RPC access', async () => {
  const first = historyEvent(2);
  const last = historyEvent(1);
  const base = { ownedId: historyAccount };
  let reader = 'reader';
  await assert.rejects(prepareArchive(createStub({
    ...base, profileState: () => ({ id: reader }),
    historyPage: (args) => {
      if (args.p_before_id) reader = 'someone-else';
      return args.p_before_id ? historyResult([last]) : historyResult([first], first);
    },
  }), options()), /verify your current account sharing history/);
  await assert.rejects(prepareArchive(createStub({
    ...base, historyPage: (args) => args.p_before_id
      ? { data: null, error: { code: '42501' } } : historyResult([first], first),
  }), options()), /verify your current account sharing history/);
});

test('saving a reviewed archive checks both updated versions and disappeared history against the preview', async () => {
  let currentHistory = [historyEvent(1)];
  let version = date;
  const fixture = createStub({
    ownedId: historyAccount,
    accountVersions: (id) => id === historyAccount ? version : date,
    historyPage: () => historyResult(currentHistory),
  });
  const { access, archive, savingsTransfers, openLots, activitySearches } = await prepareArchive(fixture, options());
  currentHistory = [];
  await assert.rejects(verifyArchiveBeforeSave(fixture, access, archive.data.account_sharing_history, savingsTransfers, openLots, activitySearches, options().signal),
    /verify your current account sharing history/);
  currentHistory = [historyEvent(1)];
  version = '2026-12-21T12:01:00.000Z';
  await assert.rejects(verifyArchiveBeforeSave(fixture, access, archive.data.account_sharing_history, savingsTransfers, openLots, activitySearches, options().signal),
    /verify your current account sharing history/);
});

test('private transfer receipts in archive v2 keep dated evidence without ledger and account identifiers', async () => {
  const source = [
    { id: 'receipt-z', amount_cents: 9_007_199_254_740_993n, posted_on: '2026-12-21', status: 'verified',
      incoming_id: 'SECRET-incoming', outgoing_id: 'SECRET-outgoing', source_name: 'SECRET source' },
    { id: 'receipt-a', amount_cents: 789n, posted_on: '2026-12-21', status: 'unlinked', source_account_id: 'SECRET-account' },
  ];
  let revision = 2;
  let current = source;
  const fixture = createStub({ transferReceipts: () => current, savingsRevision: () => revision });
  const { access, archive, savingsTransfers, openLots, activitySearches } = await prepareArchive(fixture, options());
  assert.equal(archive.version, 2);
  assert.deepEqual(archive.data.savings_transfer_receipts, [
    { id: 'receipt-z', goal_id: 'goal', amount_cents: '9007199254740993', posted_on: '2026-12-21', currency: 'USD', status: 'verified' },
    { id: 'receipt-a', goal_id: 'goal', amount_cents: '789', posted_on: '2026-12-21', currency: 'USD', status: 'unlinked' },
  ]);
  assert.doesNotMatch(JSON.stringify(archive.data.savings_transfer_receipts), /SECRET/);
  assert.deepEqual(fixture.requests.filter(({ name }) => name === 'list_savings_transfer_receipts').map(({ args }) =>
    [args.p_household_id, args.p_goal_id, args.p_revision, args.p_before_date, args.p_before_id]), [
    ['family', 'goal', 2, null, null], ['family', 'goal', 2, '2026-12-21', 'receipt-z'],
    ['family', 'goal', 2, '2026-12-21', 'receipt-a'],
  ]);
  await verifyArchiveBeforeSave(fixture, access, archive.data.account_sharing_history, savingsTransfers, openLots, activitySearches, options().signal);
  current = [{ ...source[0], status: 'transfer-changed' }, source[1]];
  await assert.rejects(verifyArchiveBeforeSave(fixture, access, archive.data.account_sharing_history, savingsTransfers, openLots, activitySearches, options().signal),
    /verify your savings transfer receipts/);
  current = source;
  revision += 1;
  await assert.rejects(verifyArchiveBeforeSave(fixture, access, archive.data.account_sharing_history, savingsTransfers, openLots, activitySearches, options().signal),
    /verify your savings transfer receipts/);
});

test('archive v2 includes only owner purchase lots and rechecks lots, holding, and account versions before save', async () => {
  const bought = { id: 'deadbeef-cafe-4bad-8dad-abcdabcdabcd', purchased_on: '2026-09-01', quantity_micros: 1000001,
    purchase_cost_cents: Number.MAX_SAFE_INTEGER - 3, fees_cents: 1, private_field: 'SECRET' };
  let active = true;
  let hidden = false;
  let revision = 2;
  let accountVersion = date;
  let holdingVersion = date;
  const fixture = createStub({ ownedAccountType: 'investment', accountVersions: () => accountVersion,
    accountState: (row) => row.id === 'mine' && hidden ? { ...row, is_hidden: true } : row,
    openLotHoldings: () => [{ id: 'owned-position', account_id: 'mine', currency: 'EUR', updated_at: holdingVersion }],
    openLotJournals: () => [
      { holding_id: 'owned-position', owner_user_id: 'reader', revision, lots: active ? [bought] : [] },
      { holding_id: 'visible', owner_user_id: 'partner', revision: 2, lots: [{ ...bought, purchase_cost_cents: 3 }] },
    ],
  });
  const { access, archive, savingsTransfers, openLots, activitySearches } = await prepareArchive(fixture, options());
  assert.deepEqual(archive.data.investment_open_lots, [{ id: bought.id, holding_id: 'owned-position', purchased_on: bought.purchased_on,
    quantity_micros: '1000001', purchase_cost_cents: String(bought.purchase_cost_cents), fees_cents: '1', currency: 'EUR' }]);
  const check = () => verifyArchiveBeforeSave(fixture, access, archive.data.account_sharing_history, savingsTransfers, openLots, activitySearches, options().signal);
  await check();
  revision += 1;
  await assert.rejects(check(), /verify your open purchase lots/);
  revision -= 1;
  active = false;
  await assert.rejects(check(), /verify your open purchase lots/);
  active = true;
  holdingVersion = '2026-12-21T12:01:00.000Z';
  await assert.rejects(check(), /verify your open purchase lots/);
  holdingVersion = date;
  accountVersion = '2026-12-21T12:01:00.000Z';
  await assert.rejects(check(), /verify your open purchase lots/);
  accountVersion = date;
  hidden = true;
  await assert.rejects(check(), /Account access.*changed/);
});

test('archive v2 exports authored search text and withholds incomplete definitions, then rechecks revisions', async () => {
  const base = { query: 'Personal text', accountIds: ['mine'], categoryIds: [], merchantIds: [], tagIds: ['vacation'],
    scope: 'review', direction: 'expense', period: '1M', attributedToMe: false,
    startDate: null, endDate: null, minCents: 501, maxCents: null };
  const source = [
    { id: 'search-a', name: 'Work expenses', settings: { ...base, currency: 'CAD', extra: 'SECRET-field' },
      revision: 'SECRET-version', query_text: 'Personal text', owner_user_id: 'SECRET-owner' },
    { id: 'search-b', name: 'Unavailable tag', settings: { ...base, tagIds: ['SECRET-stale-id'] },
      revision: 'SECRET-version', query_text: 'Other saved text' },
    { id: 'search-c', name: 'Previously shared', settings: null, revision: 'SECRET-version', query_text: 'Former text' },
    { id: 'search-d', name: 'Unknown currency', settings: { ...base, currency: 'Invalid' }, revision: 'SECRET-version', query_text: 'Currency text' },
  ];
  let current = source;
  const fixture = createStub({ activitySearches: () => current });
  const { archive, access, savingsTransfers, openLots, activitySearches } = await prepareArchive(fixture, options());
  assert.equal(archive.version, 2);
  assert.deepEqual(archive.data.activity_saved_searches, [
    { id: 'search-a', name: 'Work expenses', query_text: 'Personal text', filters_redacted: false,
      settings: { accountIds: ['mine'], categoryIds: [], merchantIds: [], tagIds: ['vacation'], scope: 'review', direction: 'expense',
        period: '1M', attributed_to_me: false, start_date: null, end_date: null, min_cents: '501', max_cents: null, currency: 'CAD' } },
    { id: 'search-b', name: 'Unavailable tag', query_text: 'Other saved text', settings: null, filters_redacted: true },
    { id: 'search-c', name: 'Previously shared', query_text: 'Former text', settings: null, filters_redacted: true },
    { id: 'search-d', name: 'Unknown currency', query_text: 'Currency text', settings: null, filters_redacted: true },
  ]);
  assert.doesNotMatch(JSON.stringify(archive.data.activity_saved_searches), /SECRET|owner_user_id|revision/);
  const verify = () => verifyArchiveBeforeSave(fixture, access, archive.data.account_sharing_history,
    savingsTransfers, openLots, activitySearches, options().signal);
  await verify();
  current = [{ ...source[0], revision: 'new-revision' }, ...source.slice(1)];
  await assert.rejects(verify(), /saved Activity searches changed/);
  current = [{ ...source[0], settings: null }, ...source.slice(1)];
  await assert.rejects(verify(), /saved Activity searches changed/);
  current = source.slice(1);
  await assert.rejects(verify(), /saved Activity searches changed/);
});

test('archive v2 includes only owned recurring savings decisions and reconciles the linked journal entry', async () => {
  const plan = { goal_id: 'goal', cadence: 'monthly', amount_cents: 3n, first_due_on: '2026-10-31',
    next_due_on: '2026-12-31', id: 'SECRET-plan' };
  const recorded = {
    goal_id: 'goal', due_on: '2026-10-31', amount_cents: 3n, contribution_id: 'add-1', resolved_at: date, plan_id: 'SECRET-plan',
  };
  const skipped = { ...recorded, due_on: '2026-11-30', contribution_id: null };
  let entries = [recorded, skipped, { ...recorded, goal_id: 'other-goal' }];
  let revision = 2;
  const fixture = createStub({
    maxPage: 1,
    contributionPlans: () => [plan, { ...plan, goal_id: 'other-goal', cadence: 'weekly' }],
    contributionPlanEntries: () => entries,
    savingsRevision: () => revision,
  });
  const { access, archive, savingsTransfers, openLots, activitySearches } = await prepareArchive(fixture, options());
  const { id, ...portablePlan } = plan;
  const { plan_id, ...portableRecord } = recorded;
  assert.deepEqual(archive.data.savings_contribution_plans, [{ ...portablePlan, amount_cents: '3' }]);
  assert.deepEqual(archive.data.savings_contribution_plan_entries, [
    { ...portableRecord, amount_cents: '3', decision: 'recorded' },
    { ...portableRecord, amount_cents: '3', due_on: skipped.due_on, contribution_id: null, decision: 'skipped' },
  ]);
  assert.doesNotMatch(JSON.stringify(archive.data), /SECRET-plan|other-goal/);

  revision += 1;
  await assert.rejects(verifyArchiveBeforeSave(fixture, access, archive.data.account_sharing_history, savingsTransfers, openLots, activitySearches, options().signal),
    /verify your savings transfer receipts/);
  entries = [{ ...recorded, contribution_id: 'other-goal-addition' }];
  await assert.rejects(prepareArchive(fixture, options()), /verify your contribution plan history/);
});

test('recorded sales archive includes owned sale records with exact amounts and protects the reviewed snapshot', async () => {
  const receipt = {
    holding_id: 'removed-position', holding_name: 'Example holding', holding_ticker: 'EXM',
    trade_date: '2026-07-17', security_name: 'Example fund', ticker: 'EXM', currency: 'USD',
    quantity_micros: '1000001', statement_basis_cents: '3000', selected_basis_cents: '3000',
    open_quantity_before_micros: '3000007', open_quantity_after_micros: '2000006',
    open_basis_before_cents: '9007199254740991', open_basis_after_cents: '9007199254737991',
    status: 'released', applied_at: date, closed_at: date,
    allocations: [{ lot_id: 'test-lot', purchased_on: '2026-01-12', original_quantity_micros: '3000007',
      sold_quantity_micros: '1000001', original_purchase_cost_cents: '9007199254740990', sold_purchase_cost_cents: '2999',
      original_fees_cents: '1', sold_fees_cents: '1' }],
  };
  const active = { id: 'disposal-a', account_id: 'mine', owner_user_id: 'reader', account_name: 'Brokerage', currency: 'USD',
    trade_date: '2026-07-17', security_name: 'Example fund', ticker: 'EXM', quantity_micros: 1000001n,
    gross_proceeds_cents: 9007199254740991n, selling_fees_cents: 25n, cost_basis_cents: 3000n,
    revision: 1, created_at: date, updated_at: date, voided_at: null,
    lot_reconciliation: { ...receipt, applied_journal_revision: 2, request: { holding_updated_at: date } } };
  const inactive = { ...active, id: 'disposal-b', account_id: 'removed-account', account_name: 'Old brokerage',
    currency: 'EUR', cost_basis_cents: null, voided_at: date, lot_reconciliation: null };
  let source = [active, inactive];
  const fixture = createStub({ investmentDisposals: () => source, maxPage: 1 });
  const prepared = await prepareArchive(fixture, options());
  const { access, archive, savingsTransfers, openLots, activitySearches, investmentDisposals } = prepared;
  const { owner_user_id, revision, ...portable } = active;
  const expected = { ...portable, quantity_micros: '1000001', gross_proceeds_cents: '9007199254740991',
    selling_fees_cents: '25', cost_basis_cents: '3000', lot_reconciliation: { ...receipt, holding_id: null } };
  assert.deepEqual(archive.data.investment_disposals, [
    expected, { ...expected, id: 'disposal-b', account_id: null, account_name: 'Old brokerage',
      currency: 'EUR', cost_basis_cents: null, voided_at: date, lot_reconciliation: null },
  ]);
  assert.doesNotMatch(JSON.stringify(archive.data.investment_disposals), /revision|owner_user_id|removed-account|removed-position|request/);
  assert.deepEqual(fixture.requests.filter(({ name }) => name === 'list_investment_disposals').slice(0, 3)
    .map(({ args }) => [args.p_household_id, args.p_account_id, args.p_after_id]), [
    ['family', null, null], ['family', null, 'disposal-a'], ['family', null, 'disposal-b'],
  ]);
  const recheck = () => verifyArchiveBeforeSave(fixture, access, archive.data.account_sharing_history,
    savingsTransfers, openLots, activitySearches, options().signal, { investmentDisposals });
  await recheck();
  source = [{ ...active, lot_reconciliation: { ...active.lot_reconciliation, status: 'applied' } }, inactive];
  await assert.rejects(recheck(), /verify your recorded sales/);
  source = [{ ...active, revision: 2 }, inactive];
  await assert.rejects(recheck(), /verify your recorded sales/);
  source = [{ ...active, owner_user_id: 'someone-else' }];
  await assert.rejects(prepareArchive(fixture, options()), /verify your recorded sales/);
});

test('the personal archive preserves exact funding checks for removed targets and rechecks ownership before saving', async () => {
  let appended = false;
  const check = {
    id: 'own-first', owner_user_id: 'reader', household_id: 'former-household', target_id: 'removed-target',
    target_label: 'Home insurance', target_cents: 9007199254740991n, target_due_on: '2027-02-12',
    balance_cents: 9007199254740990n, position: 1, previous_entry_id: null, kind: 'check',
    recorded_on: '2026-12-21', created_at: date, request_id: 'SECRET-request',
  };
  const fixture = createStub({ irregularFundingChecks: () => [
    check, { ...check, id: 'other-check', owner_user_id: 'partner', household_id: 'family', target_label: 'SECRET other member' },
    ...appended ? [{ ...check, id: 'own-second', previous_entry_id: 'own-first', position: 2, kind: 'correction', balance_cents: 0n }] : [],
  ] });
  const prepared = await prepareArchive(fixture, options());
  assert.deepEqual(prepared.archive.data.budget_irregular_funding_checks, [{
    id: 'own-first', target_id: 'removed-target', target_label: 'Home insurance', target_cents: '9007199254740991',
    target_due_on: '2027-02-12', balance_cents: '9007199254740990', position: 1, previous_entry_id: null,
    kind: 'check', recorded_on: '2026-12-21', created_at: date,
  }]);
  const verify = () => verifyArchiveBeforeSave(fixture, prepared.access, prepared.archive.data.account_sharing_history,
    prepared.savingsTransfers, prepared.openLots, prepared.activitySearches, options().signal, { irregularFunding: prepared.irregularFunding });
  await verify();
  appended = true;
  await assert.rejects(verify(), /private funding history changed/);
});


test('account archives keep exact credit limits on visible accounts outside balance history', async () => {
  const stub = createStub({
    accountState: (row) => ({ ...row, type: 'credit', is_manual: true, is_asset: false,
      limit_cents: row.id === 'mine' ? 9007199254740991n : 50_075n }),
  });
  const { archive } = await prepareArchive(stub, options());
  assert.deepEqual(archive.data.accounts.map(({ id, limit_cents }) => ({ id, limit_cents })), [
    { id: 'mine', limit_cents: '9007199254740991' }, { id: 'shared', limit_cents: '50075' },
  ]);
  assert.ok(archive.data.balance_history.every((row) => !Object.hasOwn(row, 'limit_cents')));
});

test('archive preparation rejects an account edit between reading its current balance and balance history', async () => {
  const history = { id: 'balance', account_id: 'mine', household_id: 'family', balance_cents: 100n };
  const fixture = createStub({
    accountState: (row) => row.id === 'mine' ? { ...row, current_balance_cents: history.balance_cents } : row,
    profileState: (reads) => {
      if (reads === 2) history.balance_cents = 200n;
    },
    archivedBalances: [history],
  });
  await assert.rejects(prepareArchive(fixture, options()), /account details changed/i);
  const { archive } = await prepareArchive(fixture, options());
  assert.equal(archive.data.accounts.find(({ id }) => id === 'mine').current_balance_cents, '200');
  assert.equal(archive.data.balance_history[0].balance_cents, '200');
});

test('saving a reviewed archive requires ordinary account details to match the preview', async () => {
  let limit = 100n;
  let version = date;
  const fixture = createStub({
    accountState: (row) => row.id === 'mine' ? { ...row, type: 'credit', limit_cents: limit } : row,
    accountVersions: () => version,
  });
  const { access, archive, savingsTransfers, openLots, activitySearches } = await prepareArchive(fixture, options());
  const verify = () => verifyArchiveBeforeSave(fixture, access, archive.data.account_sharing_history,
    savingsTransfers, openLots, activitySearches, options().signal);
  version = '2026-12-21T12:01:00.000Z';
  await verify();
  limit = 200n;
  await assert.rejects(verify(), /account details changed/i);
});

test('saving an archive rejects edited shared transactions, missing rows and withdrawn Family attributions', async () => {
  let mode = 'current';
  const fixture = createStub({
    ledgerState: (rows) => mode === 'deleted' ? rows.map((row) => ({ ...row, deleted_at: date }))
      : mode === 'edited' ? rows.map((row) => ({ ...row, updated_at: '2026-12-21T12:01:00.000Z', notes: 'Updated note' }))
        : rows,
    attributionState: (rows) => mode === 'withdrawn' ? [] : rows,
  });
  const prepared = await prepareArchive(fixture, options());
  const { archive, ledgerRevisions } = prepared;
  assert.equal(ledgerRevisions[0].updated_at, date);
  assert.equal(archive.data.transactions[0].updated_at, undefined);
  const check = () => verifyReviewedLedger(fixture, prepared);
  await check();
  for (mode of ['edited', 'deleted', 'withdrawn']) {
    await assert.rejects(check(), /Transactions changed.*Prepare the archive again/);
  }
});

test('saving an archive checks previously unattributed transactions across ID batches', async () => {
  const entries = Array.from({ length: 65 }, (_, index) => ({
    id: `payment-${String(index).padStart(2, '0')}`, account_id: 'shared', household_id: 'family',
    is_hidden: false, deleted_at: null, updated_at: date, amount_cents: -12n,
  }));
  const attribution = (id) => ({ transaction_id: id, account_id: 'shared', household_id: 'family', member_user_id: 'partner' });
  let attributions = [attribution(entries[3].id), attribution(entries[64].id)];
  const fixture = createStub({ ledgerState: () => entries, attributionState: () => attributions });
  const prepared = await prepareArchive(fixture, options());
  const verify = () => verifyReviewedLedger(fixture, prepared);
  await verify();
  attributions = [...attributions, attribution('outside-this-archive')];
  await verify();
  attributions = [...attributions, attribution(entries[62].id)];
  await assert.rejects(verify(), /Transactions changed.*Prepare the archive again/);
});

test('saving an archive rejects renamed or deleted category, tag and merchant labels without a ledger revision', async () => {
  let section;
  let deleted = false;
  const fixture = createStub({
    portableMetadata: true,
    tagAssignments: [{ transaction_id: 'owned-entry', tag_id: 'tea' }],
    ledgerState: (rows) => rows.map((row) => row.id === 'owned-entry' ? { ...row, merchant_id: 'shop' } : row),
    catalogState(name, defaults) {
      const records = name === 'merchants' ? [{ id: 'shop', household_id: 'family', account_id: 'mine', name: 'Tea shop' }] : defaults;
      if (name !== section) return records;
      return deleted ? [] : records.map((row) => ({ ...row, name: 'Renamed ' + row.name }));
    },
  });
  const prepared = await prepareArchive(fixture, options());
  const entry = prepared.archive.data.transactions.find(({ id }) => id === 'owned-entry');
  assert.deepEqual([entry.category_id, entry.merchant_id], ['groceries', 'shop']);
  assert.deepEqual(prepared.archive.data.transaction_tags, [{ transaction_id: 'owned-entry', tag_id: 'tea' }]);
  const verify = () => verifyReviewedLedger(fixture, prepared);
  const changed = /Category, tag or merchant names changed.*Prepare the archive again/;
  await verify();
  for (section of ['categories', 'tags', 'merchants']) {
    deleted = false;
    await assert.rejects(verify(), changed);
    deleted = true;
    await assert.rejects(verify(), changed);
  }
  section = undefined;
  await verify();
});

test('catalog verification checks only reviewed merchants and stops on lost catalog access or a moved merchant', async () => {
  const deniedCatalogs = new Set();
  let merchants = [
    { id: 'shared-shop', household_id: 'family', account_id: 'shared', name: 'Shared shop' },
    { id: 'owned-shop', household_id: 'family', account_id: 'mine', name: 'Tea shop' },
    { id: 'private-shop', household_id: 'family', account_id: 'other-private', name: 'Partner store' },
    { id: 'foreign-shop', household_id: 'another', account_id: 'mine', name: 'Unrelated store' },
  ];
  const fixture = createStub({ deniedCatalogs, catalogState: (name, defaults) => name === 'merchants' ? merchants : defaults });
  const prepared = await prepareArchive(fixture, options());
  assert.deepEqual(prepared.archive.data.merchants.map(({ id }) => id), ['owned-shop', 'shared-shop']);
  const verify = () => verifyReviewedLedger(fixture, prepared);
  const changed = /merchant names changed.*Prepare the archive again/;
  merchants = merchants.map((row) => row.id === 'private-shop' || row.id === 'foreign-shop' ? { ...row, name: 'Changed elsewhere' } : row);
  const checkedFrom = fixture.requests.length;
  await verify();
  const merchantReads = fixture.requests.slice(checkedFrom).filter(({ name }) => name === 'merchants');
  assert.ok(merchantReads.length > 1, 'the small row cap exercises paging');
  assert.deepEqual([...new Set(merchantReads.flatMap(({ inclusions }) => inclusions.id))], ['owned-shop', 'shared-shop']);

  deniedCatalogs.add('merchants');
  await assert.rejects(verify(), changed);
  deniedCatalogs.clear();
  const visible = merchants;
  merchants = visible.filter(({ id }) => id !== 'shared-shop');
  await assert.rejects(verify(), changed);
  merchants = visible.map((row) => row.id === 'shared-shop' ? { ...row, account_id: 'other-private' } : row);
  await assert.rejects(verify(), changed);
});
