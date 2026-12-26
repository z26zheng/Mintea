import {
  fetchActivitySavedSearches, fetchProfile, readMfaStatus, readSavedReportView, verifyExportTransactionRevisions,
  type Database, type ExportTransactionRevision, type FamilySharingEvent, type FamilySharingHistoryRow, type MinteaClient,
  type SavedActivitySearch, type SavedCashFlowScenario, type SavingsGoal,
} from '@mintea/core';
import { checkExportActive } from './exportCancellation';

import {
  ARCHIVE_FIELDS, ARCHIVE_LIMIT, archiveBillPaymentScope, archiveIds, archiveInteger, assembleArchive, assertArchiveAccess, canArchiveBill,
  canArchiveInvestmentCashFlows, canArchiveOpenLots, isArchiveInteger, projectArchiveAttributions, projectArchiveRows,
  projectArchiveSharingHistory, readArchivePages,
  type ArchiveAccess, type ArchiveLocalPlan, type ArchiveRow, type ArchiveRows, type ArchiveSection,
  type ArchiveSharingHistory, type PortableSharingHistory,
} from './archive';

type Table = keyof Database['public']['Tables'];
type Query = PromiseLike<{ data: ArchiveRow[] | null; error: unknown }> & {
  eq: (column: string, value: string) => Query;
  gt: (column: string, value: string) => Query;
  in: (column: string, values: string[]) => Query;
  is: (column: string, value: null) => Query;
  or: (expression: string) => Query;
  order: (column: string) => Query;
  limit: (count: number) => Query;
};
const PAGE_SIZE = 500;
const ID_BATCH = 60;
const SAVINGS_TRANSFER_ARCHIVE_PAGE_SIZE = 100;
const savingsTransferChanged = 'Could not verify your savings transfer receipts. Prepare the archive again.';
const receiptStatuses = new Set(['verified', 'unlinked', 'account-unavailable', 'transfer-changed']);

function savingsGoalVersions(goals: ArchiveRow[]) {
  return goals.map(({ id, revision }) => {
    if (typeof id !== 'string' || typeof revision !== 'number' || !Number.isSafeInteger(revision)) throw new Error(savingsTransferChanged);
    return { id, revision };
  });
}

type SavingsGoalVersions = ReturnType<typeof savingsGoalVersions>;
type ArchiveSavingsTransferReview = { goals: SavingsGoalVersions; receipts: ArchiveRow[] };
type ArchiveSavingsTransferRow = { id: string; posted_on: string; amount_cents: string; status: string };

function select(fields: readonly string[]) {
  return fields.map((field) => isArchiveInteger(field) ? `${field}::text` : field).join(',');
}

function table(client: MinteaClient, name: Table, fields: readonly string[], signal: AbortSignal) {
  // The PostgREST select uses an explicit allowlist with bigint casts. Its generated types
  // describe uncast table rows, so decode the selected values when assembling the archive.
  return client.from(name).select(select(fields)).abortSignal(signal) as unknown as Query;
}

function after(query: Query, keys: string[], cursor: string[]) {
  if (keys.length === 1) return query.gt(keys[0]!, cursor[0]!);
  const [first, second] = keys;
  return query.or(`${first}.gt.${cursor[0]},and(${first}.eq.${cursor[0]},${second}.gt.${cursor[1]})`);
}

function paged(query: () => Query, signal: AbortSignal, onPage: (count: number) => void, keys = ['id']) {
  return readArchivePages({ signal, onPage, keys, load: async (cursor) => {
    let request = keys.reduce((current, key) => current.order(key), query()).limit(PAGE_SIZE);
    if (cursor) request = after(request, keys, cursor);
    const { data, error } = await request;
    checkExportActive(signal);
    if (error || !data) throw new Error('Could not read all archive records. Check your connection and try again.');
    return data;
  } });
}

export async function readArchiveAccess(client: MinteaClient, readerId: string, signal: AbortSignal): Promise<ArchiveAccess> {
  checkExportActive(signal);
  const [profile, assurance] = await Promise.all([
    fetchProfile(client), readMfaStatus(() => client.auth.mfa.getAuthenticatorAssuranceLevel()),
  ]);
  checkExportActive(signal);
  if (profile.id !== readerId || assurance !== 'ready') throw new Error('Could not verify your current sign-in. Prepare the archive again.');
  let count = 0;
  const countRows = (amount: number) => {
    count += amount;
    if (count > ARCHIVE_LIMIT) throw new Error('There are too many records for an archive. Use the scoped CSV export instead.');
  };
  const [accounts, familyGoals] = await Promise.all([
    paged(() => table(client, 'accounts', [...ARCHIVE_FIELDS.accounts, 'owner_user_id', 'updated_at'], signal)
      .eq('household_id', profile.household_id).is('deleted_at', null).is('merged_into_account_id', null), signal, countRows),
    // A grant to a goal is separate from shared account access. Its revision
    // also changes if a participant leaves or a contribution is removed.
    paged(() => client.rpc('list_family_savings_goals', { p_household_id: profile.household_id })
      .select('id,name,target_cents::text,saved_cents::text,revision').abortSignal(signal) as unknown as Query,
    signal, countRows),
  ]);
  const current = await fetchProfile(client);
  checkExportActive(signal);
  if (current.id !== readerId || current.household_id !== profile.household_id ||
      current.timezone !== profile.timezone || current.currency !== profile.currency) {
    throw new Error('Your sign-in or current household changed. Prepare the archive again.');
  }
  return {
    readerId, householdId: current.household_id, timezone: current.timezone, currency: current.currency, familyGoals,
    accounts: accounts.filter((row) => row.visibility === 'family' || (row.visibility === 'private' && row.owner_user_id === readerId)),
  };
}

/** This RPC pages by descending creation time, not by UUID order. */
async function sharedContributions(client: MinteaClient, access: ArchiveAccess, signal: AbortSignal, addPage: (size: number) => void) {
  const rows: ArchiveRow[] = [];
  const seen = new Set<string>();
  const changed = 'Could not verify the current Family goal activity. Prepare the archive again.';
  for (const goal of access.familyGoals) {
    if (typeof goal.id !== 'string' || typeof goal.revision !== 'string') throw new Error(changed);
    let before: string | null = null;
    let total = 0n;
    for (;;) {
      checkExportActive(signal);
      const { data, error } = await client.rpc('list_family_savings_activity', {
        p_household_id: access.householdId, p_goal_id: goal.id, p_revision: goal.revision, p_before_id: before,
      }).select('id,amount_cents::text,recorded_on,mine').abortSignal(signal);
      checkExportActive(signal);
      if (error || !data) throw new Error(changed);
      if (!data.length) break;
      addPage(data.length);
      for (const row of data) {
        const amount = archiveInteger(row.amount_cents);
        if (!row.id || seen.has(row.id) || !amount || BigInt(amount) <= 0n) throw new Error(changed);
        seen.add(row.id);
        total += BigInt(amount);
        rows.push({ ...row, goal_id: goal.id });
        before = row.id;
      }
    }
    if (total.toString() !== archiveInteger(goal.saved_cents)) throw new Error(changed);
  }
  return rows;
}

const sharingChanged = 'Could not verify your current account sharing history. Prepare the archive again.';
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const timestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.(\d{1,6}))?(?:Z|[+-]\d{2}:\d{2})$/;

function sharingTime(value: string): bigint {
  const match = typeof value === 'string' && timestamp.exec(value);
  const millis = Date.parse(value);
  if (!match || !Number.isFinite(millis)) throw new Error(sharingChanged);
  // PostgreSQL cursor timestamps retain microseconds, including between events
  // that look identical after conversion to a JavaScript Date.
  const remainder = (match[1] ?? '').padEnd(6, '0').slice(3);
  return BigInt(millis) * 1000n + BigInt(remainder);
}

type SharingPosition = { time: bigint; id: string };

function compareSharingPosition(first: SharingPosition, second: SharingPosition) {
  if (first.time !== second.time) return first.time < second.time ? -1 : 1;
  return first.id < second.id ? -1 : first.id > second.id ? 1 : 0;
}

async function readArchiveSharingHistory(
  client: MinteaClient, access: ArchiveAccess, signal: AbortSignal, addPage = (_count: number) => {},
): Promise<ArchiveSharingHistory> {
  const owned = new Map(access.accounts.filter((row) => row.owner_user_id === access.readerId)
    .map((row) => [row.id, row.visibility]));
  const events: FamilySharingEvent[] = [];
  const seen = new Set<string>();
  let cursor: { at: string; id: string } | null = null;
  let previous: SharingPosition | null = null;
  let startedAt: string | null = null;
  for (;;) {
    checkExportActive(signal);
    const response: { data: FamilySharingHistoryRow | null; error: unknown } = await client.rpc('read_my_family_sharing_history', {
      p_household_id: access.householdId,
      ...(cursor ? { p_before_at: cursor.at, p_before_id: cursor.id } : {}),
    }).abortSignal(signal).single();
    checkExportActive(signal);
    const { data, error } = response;
    if (error || !data || !Array.isArray(data.events) || data.events.length > 20) throw new Error(sharingChanged);
    const profile = await fetchProfile(client);
    checkExportActive(signal);
    if (profile.id !== access.readerId || profile.household_id !== access.householdId ||
        profile.timezone !== access.timezone || profile.currency !== access.currency) throw new Error(sharingChanged);

    const recordedFrom = sharingTime(data.recording_started_at);
    if (startedAt !== null && recordedFrom !== sharingTime(startedAt)) throw new Error(sharingChanged);
    startedAt = data.recording_started_at;
    if (seen.size + data.events.length > ARCHIVE_LIMIT) throw new Error(sharingChanged);
    const archivedBefore = events.length;
    for (const event of data.events) {
      if (!event || !uuid.test(event.id) || !uuid.test(event.account_id) || seen.has(event.id)) throw new Error(sharingChanged);
      const position = { time: sharingTime(event.recorded_at), id: event.id };
      if (position.time < recordedFrom || (previous && compareSharingPosition(previous, position) <= 0)) throw new Error(sharingChanged);
      previous = position;
      seen.add(event.id);
      if (!owned.has(event.account_id)) continue;
      if (owned.get(event.account_id) !== event.current_visibility ||
          (event.visibility !== 'family' && event.visibility !== 'private') ||
          !Number.isSafeInteger(event.other_members) || event.other_members < 0 ||
          (event.visibility === 'private' && event.other_members !== 0)) throw new Error(sharingChanged);
      events.push(event);
    }
    addPage(events.length - archivedBefore);

    const { next_before_at: at, next_before_id: id } = data;
    if (at === null && id === null) return { startedAt, events };
    if (!at || !id || !data.events.length || !previous ||
        compareSharingPosition(previous, { time: sharingTime(at), id }) !== 0) throw new Error(sharingChanged);
    cursor = { at, id };
  }
}

function assertSharingAccountVersions(previous: ArchiveAccess, current: ArchiveAccess, history: ArchiveSharingHistory) {
  const before = new Map(previous.accounts.map((row) => [row.id, row.updated_at]));
  const after = new Map(current.accounts.map((row) => [row.id, row.updated_at]));
  for (const accountId of new Set(history.events.map(({ account_id }) => account_id))) {
    const version = before.get(accountId);
    if (typeof version !== 'string' || version !== after.get(accountId)) throw new Error(sharingChanged);
  }
}

async function readArchiveSavingsGoalVersions(client: MinteaClient, access: ArchiveAccess, signal: AbortSignal) {
  return savingsGoalVersions(await paged(() => table(client, 'savings_goals', ['id', 'revision'], signal)
    .eq('household_id', access.householdId).eq('owner_user_id', access.readerId), signal, () => {}));
}

async function readArchiveSavingsContributions(client: MinteaClient, householdId: string, signal: AbortSignal, onPage: (count: number) => void) {
  const failure = 'Could not verify your savings contribution history. Try again.';
  let legacy = false;
  return readArchivePages({ signal, onPage, keys: ['id'], load: async (cursor) => {
    const args = { p_household_id: householdId, p_after_id: cursor?.[0] ?? null, p_limit: PAGE_SIZE, p_goal_id: null };
    if (!legacy) {
      const { data, error } = await client.rpc('list_savings_contribution_activity', args)
        .select('id,goal_id,amount_cents::text,created_at,reversed_at').abortSignal(signal);
      checkExportActive(signal);
      if (!error && data) return data;
      // A missing RPC on the first page identifies the older archive source.
      // Once paging begins, switching sources could drop reversed entries.
      if (cursor || !(error?.code === 'PGRST202' || (error?.code === '42883' &&
        /^function (?:public\.)?list_savings_contribution_activity\(/.test(error.message)))) throw new Error(failure);
      legacy = true;
    }
    const { data, error } = await client.rpc('list_savings_contributions', args)
      .select('id,goal_id,amount_cents::text,created_at').abortSignal(signal);
    checkExportActive(signal);
    if (error || !data) throw new Error(failure);
    return data.map((row) => ({ ...row, reversed_at: null }));
  } });
}

async function readArchiveSavingsTransferReceipts(
  client: MinteaClient, access: ArchiveAccess, goals: SavingsGoalVersions, signal: AbortSignal,
  addPage = (_count: number) => {},
) {
  const receipts: ArchiveRow[] = [];
  const seen = new Set<string>();
  for (const goal of goals) {
    let beforeDate: string | null = null;
    let beforeId: string | null = null;
    for (;;) {
      checkExportActive(signal);
      const response: { data: ArchiveSavingsTransferRow[] | null; error: unknown } = await client.rpc('list_savings_transfer_receipts', {
        p_household_id: access.householdId, p_goal_id: goal.id, p_revision: goal.revision,
        p_before_date: beforeDate, p_before_id: beforeId, p_limit: SAVINGS_TRANSFER_ARCHIVE_PAGE_SIZE,
      }).select('id,posted_on,amount_cents::text,status').abortSignal(signal);
      checkExportActive(signal);
      const { data, error } = response;
      if (error || !data || data.length > SAVINGS_TRANSFER_ARCHIVE_PAGE_SIZE) throw new Error(savingsTransferChanged);
      if (!data.length) break;
      for (const row of data) {
        if (typeof row.id !== 'string' || !row.id || seen.has(row.id) || typeof row.posted_on !== 'string'
            || !/^\d{4}-\d{2}-\d{2}$/.test(row.posted_on) || !receiptStatuses.has(row.status)
            || typeof row.amount_cents !== 'string' || !/^[1-9]\d*$/.test(row.amount_cents)
            || (beforeDate !== null && beforeId !== null
              && (row.posted_on > beforeDate || (row.posted_on === beforeDate && row.id >= beforeId)))) {
          throw new Error(savingsTransferChanged);
        }
        seen.add(row.id);
        receipts.push({ id: row.id, goal_id: goal.id, posted_on: row.posted_on,
          amount_cents: row.amount_cents, currency: 'USD', status: row.status });
        if (receipts.length > ARCHIVE_LIMIT) throw new Error(savingsTransferChanged);
        beforeDate = row.posted_on;
        beforeId = row.id;
      }
      addPage(data.length);
    }
  }
  return receipts;
}

function assertSavingsGoalVersions(expected: SavingsGoalVersions, actual: SavingsGoalVersions) {
  if (JSON.stringify(expected) !== JSON.stringify(actual)) throw new Error(savingsTransferChanged);
}

const openLotsChanged = 'Could not verify your open purchase lots. Prepare the archive again.';
const investmentDisposalsChanged = 'Could not verify your recorded sales. Prepare the archive again.';

async function readArchiveInvestmentDisposals(
  client: MinteaClient, access: ArchiveAccess, signal: AbortSignal, onPage = (_count: number) => {},
) {
  const sales = await readArchivePages({ signal, keys: ['id'], onPage, load: async (cursor) => {
    const query = client.rpc('list_investment_disposals', {
      p_household_id: access.householdId, p_account_id: null, p_after_id: cursor?.[0] ?? null, p_limit: PAGE_SIZE,
    }).select(select([...ARCHIVE_FIELDS.investment_disposals, 'owner_user_id', 'revision'])).abortSignal(signal);
    // The portable allowlist casts bigint columns to strings in PostgREST.
    const { data, error } = await (query as unknown as Query);
    checkExportActive(signal);
    if (error || !data || data.some((row) => row.owner_user_id !== access.readerId ||
      typeof row.revision !== 'number' || !Number.isSafeInteger(row.revision))) throw new Error(investmentDisposalsChanged);
    return data;
  } });
  return sales;
}

function assertInvestmentDisposals(expected: ArchiveRow[], current: ArchiveRow[]) {
  if (JSON.stringify(expected) !== JSON.stringify(current)) throw new Error(investmentDisposalsChanged);
}

type OpenLotsReview = {
  rows: ArchiveRow[];
  versions: { id: string; revision: number; holdingVersion: string; accountId: string; accountVersion: string }[];
};

async function readArchiveOpenLots(
  client: MinteaClient, access: ArchiveAccess, signal: AbortSignal, addPage = (_count: number) => {}, archiveHoldings?: ArchiveRow[],
): Promise<OpenLotsReview> {
  const eligibleAccounts = new Map(access.accounts.filter((account) => canArchiveOpenLots(account, access.readerId)).map((row) => [row.id, row]));
  if (!eligibleAccounts.size) return { rows: [], versions: [] };
  let loaded = 0;
  const journals = await readArchivePages({ signal, keys: ['holding_id'], onPage: () => {}, load: async (cursor) => {
    let query = table(client, 'investment_open_lot_journals', ['holding_id', 'revision', 'lots'], signal)
      .eq('owner_user_id', access.readerId).order('holding_id').limit(100);
    if (cursor) query = query.gt('holding_id', cursor[0]!);
    const { data, error } = await query;
    checkExportActive(signal);
    if (error || !data) throw new Error(openLotsChanged);
    for (const { lots } of data) {
      if (!Array.isArray(lots) || lots.length > 100) throw new Error(openLotsChanged);
      loaded += Math.max(lots.length, 1);
      if (loaded > ARCHIVE_LIMIT) throw new Error(openLotsChanged);
    }
    return data;
  } });
  const withLots = journals.filter((journal) => Array.isArray(journal.lots) && journal.lots.length > 0);
  const ids = [...archiveIds(withLots, 'holding_id')];
  const holdings = new Map<ArchiveRow['id'], ArchiveRow>();
  for (let start = 0; start < ids.length; start += ID_BATCH) {
    const batch = ids.slice(start, start + ID_BATCH);
    const records = await paged(() => table(client, 'investment_holdings', [...ARCHIVE_FIELDS.investment_holdings, 'updated_at'], signal)
      .in('id', batch), signal, () => {});
    for (const row of records) holdings.set(row.id, row);
  }
  const exportedHoldings = archiveHoldings ? new Map(archiveHoldings.map((row) => [row.id, row])) : null;
  const rows: ArchiveRow[] = [];
  const versions: OpenLotsReview['versions'] = [];
  for (const { holding_id: id, revision, lots } of withLots) {
    const holding = holdings.get(id);
    const accountId = holding?.account_id;
    const account = eligibleAccounts.get(accountId);
    if (typeof id !== 'string' || typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 1 ||
        typeof accountId !== 'string' || typeof account?.updated_at !== 'string' || typeof holding?.updated_at !== 'string' ||
        typeof holding.currency !== 'string' || !/^[A-Z]{3}$/.test(holding.currency) || !Array.isArray(lots) || lots.length > 100) {
      throw new Error(openLotsChanged);
    }
    const exported = exportedHoldings?.get(id);
    if (exportedHoldings && (!exported || JSON.stringify(projectArchiveRows('investment_holdings', [exported])) !==
        JSON.stringify(projectArchiveRows('investment_holdings', [holding])))) throw new Error(openLotsChanged);
    versions.push({ id, revision, holdingVersion: holding.updated_at, accountId, accountVersion: account.updated_at });
    const seen = new Set<string>();
    for (const lot of lots) {
      if (!lot || typeof lot !== 'object' || Array.isArray(lot) || typeof lot.id !== 'string' || !uuid.test(lot.id) || seen.has(lot.id) ||
          typeof lot.purchased_on !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(lot.purchased_on) ||
          typeof lot.quantity_micros !== 'number' || !Number.isSafeInteger(lot.quantity_micros) || lot.quantity_micros <= 0 ||
          typeof lot.purchase_cost_cents !== 'number' || !Number.isSafeInteger(lot.purchase_cost_cents) || lot.purchase_cost_cents < 0 ||
          typeof lot.fees_cents !== 'number' || !Number.isSafeInteger(lot.fees_cents) || lot.fees_cents < 0) throw new Error(openLotsChanged);
      seen.add(lot.id);
      rows.push({ ...lot, holding_id: id, currency: holding.currency });
    }
    addPage(lots.length);
  }
  return { rows: projectArchiveRows('investment_open_lots', rows), versions };
}

function assertOpenLotAccountVersions(review: OpenLotsReview, access: ArchiveAccess) {
  const versions = new Map(access.accounts.map((row) => [row.id, row.updated_at]));
  if (review.versions.some(({ accountId, accountVersion }) => versions.get(accountId) !== accountVersion)) throw new Error(openLotsChanged);
}

async function readArchiveActivitySearches(client: MinteaClient, access: ArchiveAccess, signal: AbortSignal) {
  checkExportActive(signal);
  const searches = await fetchActivitySavedSearches(client, access.householdId, signal, true);
  checkExportActive(signal);
  return searches;
}

function readArchiveIrregularFunding(client: MinteaClient, readerId: string, signal: AbortSignal, onPage = (_count: number) => {}) {
  return paged(() => table(client, 'budget_irregular_funding_checks', [...ARCHIVE_FIELDS.budget_irregular_funding_checks, 'owner_user_id'], signal)
    .eq('owner_user_id', readerId), signal, onPage);
}

function assertArchiveAccountDetails(reviewed: ArchiveAccess, ...checks: ArchiveAccess[]) {
  const reviewedRows = new Map(projectArchiveRows('accounts', reviewed.accounts).map((row) => [row.id, JSON.stringify(row)]));
  for (const check of checks) {
    if (projectArchiveRows('accounts', check.accounts).some((row) => reviewedRows.get(row.id) !== JSON.stringify(row))) {
      throw new Error('Account details changed. Prepare the archive again.');
    }
  }
}

const ledgerChanged = 'Transactions changed or could not be verified. Prepare the archive again.';
const catalogChanged = 'Category, tag or merchant names changed or could not be verified. Prepare the archive again.';
const archiveCatalogSections = ['categories', 'tags', 'merchants'] as const;
type ReviewedArchiveCatalog = Pick<ArchiveRows, typeof archiveCatalogSections[number]>;

function archiveTransactionRevisions(rows: ArchiveRow[], access: ArchiveAccess): ExportTransactionRevision[] {
  return rows.map(({ id, account_id, updated_at, is_hidden }) => {
    if (typeof id !== 'string' || typeof account_id !== 'string' || typeof updated_at !== 'string' || typeof is_hidden !== 'boolean') {
      throw new Error(ledgerChanged);
    }
    return { id, household_id: access.householdId, account_id, updated_at, is_hidden };
  });
}

type ReviewedArchiveLedger = {
  revisions: ExportTransactionRevision[];
  transactions: ArchiveRow[];
  attributions: ReturnType<typeof projectArchiveAttributions>;
  catalog: ReviewedArchiveCatalog;
};

async function verifyArchiveCatalog(client: MinteaClient, access: ArchiveAccess, catalog: ReviewedArchiveCatalog, signal: AbortSignal) {
  const accountIds = archiveIds(access.accounts);
  try {
    await Promise.all(archiveCatalogSections.map(async (section) => {
      const merchant = section === 'merchants';
      const reviewed = new Map<string, ArchiveRow>();
      for (const row of catalog[section]) {
        if (typeof row.id !== 'string' || typeof row.name !== 'string' || reviewed.has(row.id) ||
            (merchant && row.account_id !== null && (typeof row.account_id !== 'string' || !accountIds.has(row.account_id)))) {
          throw new Error(catalogChanged);
        }
        reviewed.set(row.id, row);
      }
      const ids = [...reviewed.keys()];
      const fields = merchant ? ['id', 'name', 'account_id'] : ['id', 'name'];
      for (let offset = 0; offset < ids.length; offset += ID_BATCH) {
        const batch = ids.slice(offset, offset + ID_BATCH);
        const current = await paged(() => table(client, section, fields, signal)
          .eq('household_id', access.householdId).in('id', batch), signal, () => {});
        if (current.length !== batch.length || current.some((row) => {
          const expected = typeof row.id === 'string' && batch.includes(row.id) ? reviewed.get(row.id) : undefined;
          return !expected || row.name !== expected.name || (merchant && row.account_id !== expected.account_id);
        })) throw new Error(catalogChanged);
      }
    }));
  } catch {
    checkExportActive(signal);
    throw new Error(catalogChanged);
  }
}

async function verifyArchiveLedger(client: MinteaClient, access: ArchiveAccess, ledger: ReviewedArchiveLedger, signal: AbortSignal) {
  await verifyExportTransactionRevisions(client, ledger.revisions, signal).catch(() => {
    checkExportActive(signal);
    throw new Error(ledgerChanged);
  });

  // Attributions can be added without changing the transaction revision.
  // Preserve the preparation order for the archive's anonymized labels.
  const ids = [...archiveIds(ledger.transactions)].sort();
  const current: ArchiveRow[] = [];
  for (let offset = 0; offset < ids.length; offset += ID_BATCH) {
    checkExportActive(signal);
    const batch = ids.slice(offset, offset + ID_BATCH);
    const rows = await paged(() => table(client, 'family_transaction_attributions', ARCHIVE_FIELDS.family_attributions, signal)
      .eq('household_id', access.householdId).in('transaction_id', batch), signal, () => {}, ['transaction_id']).catch(() => {
        checkExportActive(signal);
        throw new Error(ledgerChanged);
      });
    current.push(...rows);
  }
  if (JSON.stringify(projectArchiveAttributions(ledger.transactions, current, access)) !== JSON.stringify(ledger.attributions)) {
    throw new Error(ledgerChanged);
  }
  // Catalog labels can change independently of the transaction revision.
  await verifyArchiveCatalog(client, access, ledger.catalog, signal);
}

const billPaymentsChanged = 'Could not verify your bill payment matches. Prepare the archive again.';
const billPaymentFields = [
  'bill_id', 'nominal_date', 'payment_id', 'payment_date', 'amount_cents', 'plan_revision', 'occurrence_revision', 'payment_revision',
] as const;
type ArchiveBillPaymentScope = { bills: ArchiveRow[]; transactions: ArchiveRow[] };
type ReviewedArchiveBillPayments = ArchiveBillPaymentScope & { matches: ArchiveRow[] };

async function readArchiveBillPaymentMatches(client: MinteaClient, access: ArchiveAccess, scope: ArchiveBillPaymentScope,
  signal: AbortSignal,
) {
  if (!scope.bills.length) return [];
  const eligible = archiveBillPaymentScope(access, scope.bills, scope.transactions);
  let loaded = 0;
  const matches = await readArchivePages({ keys: ['bill_id', 'nominal_date'], signal, onPage: (count) => {
    loaded += count;
    if (loaded > ARCHIVE_LIMIT) throw new Error(billPaymentsChanged);
  }, load: async (cursor) => {
    // Billing history carries evidence and review credentials. This handoff
    // reads only its references and verification fields from the owner view.
    let request = client.rpc('read_reviewed_bill_payment_matches', { p_household_id: access.householdId })
      .select(select(billPaymentFields)).order('bill_id').order('nominal_date').limit(PAGE_SIZE).abortSignal(signal) as unknown as Query;
    if (cursor) request = after(request, ['bill_id', 'nominal_date'], cursor);
    const { data, error } = await request;
    checkExportActive(signal);
    const code = error && typeof error === 'object' && 'code' in error ? error.code : null;
    if (!cursor && (code === 'PGRST202' || (code === '42883' && error && typeof error === 'object' && 'message' in error &&
        /^function (?:public\.)?read_reviewed_bill_payment_matches\(/.test(String(error.message))))) return [];
    if (error || !data) throw new Error(billPaymentsChanged);
    return data;
  } });
  const seenPayments = new Set<string>();
  return matches.flatMap((row) => {
    if (!eligible(row.bill_id, row.payment_id)) return [];
    if (typeof row.payment_id !== 'string' || seenPayments.has(row.payment_id) || typeof row.nominal_date !== 'string' ||
        typeof row.payment_date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(row.nominal_date) || !/^\d{4}-\d{2}-\d{2}$/.test(row.payment_date) ||
        typeof row.amount_cents !== 'string' || !/^[1-9]\d*$/.test(row.amount_cents) ||
        typeof row.plan_revision !== 'string' || !timestamp.test(row.plan_revision) ||
        typeof row.payment_revision !== 'string' || !timestamp.test(row.payment_revision) ||
        (row.occurrence_revision !== null && (typeof row.occurrence_revision !== 'string' || !timestamp.test(row.occurrence_revision)))) {
      throw new Error(billPaymentsChanged);
    }
    seenPayments.add(row.payment_id);
    return [Object.fromEntries(billPaymentFields.map((field) => [field, row[field]]))];
  });
}

function assertArchiveBillPaymentBasis(matches: ArchiveRow[], bills: ArchiveRow[], occurrences: ArchiveRow[], transactions: ArchiveRow[]) {
  const billById = new Map(bills.map((bill) => [bill.id, bill]));
  const occurrenceRevisions = new Map(occurrences.map(({ bill_id, nominal_date, updated_at }) => [`${bill_id}/${nominal_date}`, updated_at]));
  const ledger = new Map(transactions.map((row) => [row.id, row]));
  for (const match of matches) {
    const bill = billById.get(match.bill_id);
    const payment = ledger.get(match.payment_id);
    if (bill?.updated_at !== match.plan_revision ||
        (occurrenceRevisions.get(`${match.bill_id}/${match.nominal_date}`) ?? null) !== match.occurrence_revision ||
        !payment || payment.updated_at !== match.payment_revision || payment.date !== match.payment_date ||
        typeof payment.currency !== 'string' || payment.currency.trim().toUpperCase() !== bill?.currency ||
        archiveInteger(payment.amount_cents) !== `-${match.amount_cents}`) throw new Error(billPaymentsChanged);
  }
}

function assertArchiveBillPayments(reviewed: ArchiveRow[], current: ArchiveRow[]) {
  if (JSON.stringify(reviewed) !== JSON.stringify(current)) throw new Error(billPaymentsChanged);
}

const subscriptionRatesChanged = 'Could not verify your saved subscription rates. Prepare the archive again.';
type ReviewedArchiveSubscriptionRates = ArchiveBillPaymentScope & { rates: ArchiveRow[] };

async function readArchiveSubscriptionRates(client: MinteaClient, access: ArchiveAccess, scope: ArchiveBillPaymentScope,
  signal: AbortSignal) {
  const privateAccounts = archiveIds(access.accounts.filter(({ visibility, owner_user_id, is_hidden }) =>
    visibility === 'private' && owner_user_id === access.readerId && is_hidden === false));
  const billIds = archiveIds(scope.bills.filter(({ account_id }) => typeof account_id === 'string' && privateAccounts.has(account_id)));
  if (!billIds.size) return [];
  const hasBillPayment = archiveBillPaymentScope(access, scope.bills, scope.transactions, true);
  const fields = ARCHIVE_FIELDS.subscription_rate_reviews.filter((field) => field !== 'transaction_id');
  let loaded = 0;
  const rates = await readArchivePages({ keys: ['id'], signal, onPage: (count) => {
    loaded += count;
    if (loaded > ARCHIVE_LIMIT) throw new Error(subscriptionRatesChanged);
  }, load: async (cursor) => {
    let request = client.rpc('read_subscription_rate_reviews', { p_household_id: access.householdId })
      .select(select([...fields, 'id', 'revision', 'payment_id'])).order('id').limit(PAGE_SIZE).abortSignal(signal) as unknown as Query;
    if (cursor) request = request.gt('id', cursor[0]!);
    const { data, error } = await request;
    checkExportActive(signal);
    const code = error && typeof error === 'object' && 'code' in error ? error.code : null;
    if (!cursor && (code === 'PGRST202' || (code === '42883' && error && typeof error === 'object' && 'message' in error &&
        /^function (?:public\.)?read_subscription_rate_reviews\(/.test(String(error.message))))) return [];
    if (error || !data) throw new Error(subscriptionRatesChanged);
    return data;
  } });
  return rates.flatMap((row) => typeof row.bill_id === 'string' && billIds.has(row.bill_id) ? [{
    ...projectArchiveRows('subscription_rate_reviews', [{
      ...row, transaction_id: hasBillPayment(row.bill_id, row.payment_id) ? row.payment_id : null,
    }])[0], id: row.id, revision: row.revision,
  }] : []);
}

function assertArchiveSubscriptionRates(reviewed: ArchiveRow[], current: ArchiveRow[]) {
  if (JSON.stringify(reviewed) !== JSON.stringify(current)) throw new Error(subscriptionRatesChanged);
}

export async function verifyArchiveBeforeSave(
  client: MinteaClient, access: ArchiveAccess, sharingHistory: PortableSharingHistory,
  savingsTransfers: ArchiveSavingsTransferReview, openLots: OpenLotsReview, activitySearches: SavedActivitySearch[], signal: AbortSignal,
  options: { investmentDisposals?: ArchiveRow[]; irregularFunding?: ArchiveRow[]; ledger?: ReviewedArchiveLedger;
    billPayments?: ReviewedArchiveBillPayments; subscriptionRates?: ReviewedArchiveSubscriptionRates } = {},
) {
  const before = await readArchiveAccess(client, access.readerId, signal);
  assertArchiveAccess(access, before);
  const versions = await readArchiveSavingsGoalVersions(client, access, signal);
  assertSavingsGoalVersions(savingsTransfers.goals, versions);
  const [current, currentTransfers, currentOpenLots, currentActivitySearches, currentDisposals, currentIrregularFunding] = await Promise.all([
    readArchiveSharingHistory(client, access, signal),
    readArchiveSavingsTransferReceipts(client, access, versions, signal),
    readArchiveOpenLots(client, before, signal),
    readArchiveActivitySearches(client, before, signal),
    options.investmentDisposals ? readArchiveInvestmentDisposals(client, before, signal) : [],
    options.irregularFunding ? readArchiveIrregularFunding(client, access.readerId, signal) : undefined,
  ]);
  assertSavingsGoalVersions(versions, await readArchiveSavingsGoalVersions(client, access, signal));
  if (options.ledger) await verifyArchiveLedger(client, before, options.ledger, signal);
  const after = await readArchiveAccess(client, access.readerId, signal);
  assertArchiveAccess(access, after);
  assertSharingAccountVersions(access, before, current);
  assertSharingAccountVersions(access, after, current);
  assertOpenLotAccountVersions(openLots, after);
  assertArchiveAccountDetails(access, before, after);
  if (JSON.stringify(openLots) !== JSON.stringify(currentOpenLots)) throw new Error(openLotsChanged);
  if (options.investmentDisposals) assertInvestmentDisposals(options.investmentDisposals, currentDisposals);
  if (JSON.stringify(sharingHistory) !== JSON.stringify(projectArchiveSharingHistory(current, access))) throw new Error(sharingChanged);
  if (JSON.stringify(savingsTransfers.receipts) !== JSON.stringify(currentTransfers)) throw new Error(savingsTransferChanged);
  if (JSON.stringify(activitySearches) !== JSON.stringify(currentActivitySearches)) {
    throw new Error('Your saved Activity searches changed. Prepare the archive again.');
  }
  if (options.irregularFunding && JSON.stringify(options.irregularFunding) !== JSON.stringify(currentIrregularFunding)) {
    throw new Error('Your private funding history changed. Prepare the archive again.');
  }
  if (options.billPayments) assertArchiveBillPayments(options.billPayments.matches,
    await readArchiveBillPaymentMatches(client, after, options.billPayments, signal));
  if (options.subscriptionRates) assertArchiveSubscriptionRates(options.subscriptionRates.rates,
    await readArchiveSubscriptionRates(client, after, options.subscriptionRates, signal));
  checkExportActive(signal);
}

export async function prepareArchive(client: MinteaClient, options: {
  readerId: string;
  localGoals: SavingsGoal[];
  storage?: ArchiveLocalPlan['storage'];
  scenarios: readonly SavedCashFlowScenario[];
  signal: AbortSignal;
  onProgress: (count: number) => void;
}) {
  const { readerId, signal } = options;
  const access = await readArchiveAccess(client, readerId, signal);
  const createdAt = new Date().toISOString();
  let total = access.accounts.length + access.familyGoals.length;
  const addPage = (count: number) => {
    total += count;
    if (total > ARCHIVE_LIMIT) throw new Error('This archive exceeds 100,000 records. Use account or date filters in CSV export for smaller downloads.');
    options.onProgress(total);
  };
  addPage(0);

  const household = (section: ArchiveSection, name: Table, keys?: string[]) => paged(() =>
    table(client, name, ARCHIVE_FIELDS[section], signal).eq('household_id', access.householdId), signal, addPage, keys);
  const personal = (section: ArchiveSection, name: Table, readerField = 'owner_user_id') => paged(() =>
    table(client, name, ARCHIVE_FIELDS[section], signal).eq('household_id', access.householdId).eq(readerField, readerId), signal, addPage);
  const related = async (section: ArchiveSection, name: Table, column: string, ids: ReadonlySet<string>,
    restrict: (query: Query) => Query = (query) => query, keys?: string[]) => {
    const values = [...ids];
    const results: ArchiveRow[] = [];
    const fields = section === 'transactions' || section === 'bill_occurrences'
      ? [...ARCHIVE_FIELDS[section], 'updated_at'] : ARCHIVE_FIELDS[section];
    for (let start = 0; start < values.length; start += ID_BATCH) {
      const batch = values.slice(start, start + ID_BATCH);
      const loaded = await paged(() => restrict(table(client, name, fields, signal).in(column, batch)), signal, addPage, keys);
      results.push(...loaded);
    }
    return results;
  };
  const accountIds = archiveIds(access.accounts);
  const accountRecords = (section: ArchiveSection, name: Table, restrict?: (query: Query) => Query) =>
    related(section, name, 'account_id', accountIds, restrict);
  const householdScope = (query: Query) => query.eq('household_id', access.householdId);
  const result = await Promise.all([
    accountRecords('balance_history', 'account_balances', householdScope),
    accountRecords('transactions', 'transactions', (query) => householdScope(query).is('deleted_at', null)),
    household('category_groups', 'category_groups'),
    household('categories', 'categories'),
    household('tags', 'tags'),
    household('merchants', 'merchants'),
    accountRecords('investment_holdings', 'investment_holdings'),
    paged(() => table(client, 'savings_goals', [...ARCHIVE_FIELDS.savings_goals, 'revision'], signal)
      .eq('household_id', access.householdId).eq('owner_user_id', readerId), signal, addPage),
    personal('saved_reports', 'saved_reports'),
    paged(() => table(client, 'recurring_bill_plans', [...ARCHIVE_FIELDS.bill_plans, 'updated_at'], signal)
      .eq('household_id', access.householdId).eq('user_id', readerId), signal, addPage),
    household('budget_category_plans', 'budget_category_plans'),
    household('budget_month_caps', 'budget_month_caps', ['month']),
    personal('budget_tag_plans', 'budget_tag_plans'),
    household('budget_irregular_targets', 'budget_irregular_targets'),
    accountRecords('account_rules', 'transaction_rules', householdScope),
    household('family_attributions', 'family_transaction_attributions', ['transaction_id']),
    related('investment_cash_flows', 'investment_cash_flows', 'account_id', archiveIds(access.accounts.filter(canArchiveInvestmentCashFlows))),
    sharedContributions(client, access, signal, addPage),
    readArchiveSharingHistory(client, access, signal, addPage),
    readArchiveActivitySearches(client, access, signal),
  ]);
  const [balance_history, transactions, category_groups, categories, tags, merchants, investment_holdings,
    savings_goals, reports, bill_plans, budget_category_plans, budget_month_caps, budget_tag_plans, budget_irregular_targets, account_rules, family_attributions,
    investment_cash_flows, family_savings_contributions, sharingHistory, activitySearches] = result;
  addPage(activitySearches.length);
  const transactionIds = archiveIds(transactions);
  const activeAccountIds = archiveIds(access.accounts.filter((row) => row.is_hidden !== true));
  const visibleBills = bill_plans.filter((bill) => canArchiveBill(bill, accountIds, activeAccountIds));
  const billPaymentScope = { bills: visibleBills, transactions };
  const savingsGoalIds = archiveIds(savings_goals);
  const goalsForTransferReview = savingsGoalVersions(savings_goals);
  const [transaction_tags, bill_occurrences, savings_funding, savings_contributions, savings_transfer_receipts, investment_holding_prices, openLots,
    receipts, bank_activity_reviews, notification_preferences, savings_contribution_plans, savings_contribution_plan_entries,
    investment_disposals, irregularFunding, billPaymentMatches, subscriptionRates] = await Promise.all([
    // The join table has no independent id. Sort by its complete primary key.
    paged(() => householdScope(table(client, 'transaction_tags', ARCHIVE_FIELDS.transaction_tags, signal)), signal, addPage, ['transaction_id', 'tag_id']),
    related('bill_occurrences', 'recurring_bill_occurrences', 'bill_id', archiveIds(visibleBills), undefined, ['bill_id', 'nominal_date']),
    savings_goals.length ? paged(() => client.rpc('get_savings_goal_funding', {})
      .select(select(ARCHIVE_FIELDS.savings_funding)).abortSignal(signal) as unknown as Query,
    signal, addPage, ['goal_id']) : [],
    savings_goals.length ? readArchiveSavingsContributions(client, access.householdId, signal, addPage) : [],
    readArchiveSavingsTransferReceipts(client, access, goalsForTransferReview, signal, addPage),
    related('investment_holding_prices', 'investment_holding_prices', 'holding_id', archiveIds(investment_holdings)),
    readArchiveOpenLots(client, access, signal, addPage, investment_holdings),
    readArchivePages({ signal, onPage: addPage, keys: ['id'], load: async (cursor) => {
      const { data, error } = await client.rpc('read_archive_receipt_metadata', {
        p_household_id: access.householdId, p_after_id: cursor?.[0] ?? null, p_limit: PAGE_SIZE,
      }).abortSignal(signal);
      checkExportActive(signal);
      if (error || !data) throw new Error('Could not read your receipt details. Prepare the archive again.');
      return data;
    } }),
    readArchivePages({ signal, onPage: addPage, keys: ['id'], load: async (cursor) => {
      const { data, error } = await client.rpc('read_plaid_activity_review_page', {
        p_after_id: cursor?.[0] ?? null, p_limit: PAGE_SIZE,
      }).select('id,kind,state,old_amount_cents:old_amount::text,old_currency,old_date,bank_amount_cents:bank_amount::text,bank_currency,bank_date,applied_transaction_id,created_at')
        .abortSignal(signal);
      checkExportActive(signal);
      if (error || !data) throw new Error('Could not read your bank correction history. Prepare the archive again.');
      return data;
    } }),
    paged(() => table(client, 'notification_preferences', ARCHIVE_FIELDS.notification_preferences, signal)
      .eq('user_id', readerId), signal, addPage, ['notification_kind']),
    related('savings_contribution_plans', 'savings_contribution_plans', 'goal_id', savingsGoalIds, undefined, ['goal_id']),
    related('savings_contribution_plan_entries', 'savings_contribution_plan_entries', 'goal_id', savingsGoalIds, undefined, ['goal_id', 'due_on']),
    readArchiveInvestmentDisposals(client, access, signal, addPage),
    readArchiveIrregularFunding(client, readerId, signal, addPage),
    readArchiveBillPaymentMatches(client, access, billPaymentScope, signal),
    readArchiveSubscriptionRates(client, access, billPaymentScope, signal),
  ]);
  addPage(billPaymentMatches.length);
  addPage(subscriptionRates.length);
  assertArchiveBillPaymentBasis(billPaymentMatches, visibleBills, bill_occurrences, transactions);
  assertSavingsGoalVersions(goalsForTransferReview, await readArchiveSavingsGoalVersions(client, access, signal));
  assertInvestmentDisposals(investment_disposals, await readArchiveInvestmentDisposals(client, access, signal));
  const current = await readArchiveAccess(client, readerId, signal);
  assertArchiveAccess(access, current);
  assertSharingAccountVersions(access, current, sharingHistory);
  assertOpenLotAccountVersions(openLots, current);
  assertArchiveAccountDetails(access, current);
  assertArchiveBillPayments(billPaymentMatches, await readArchiveBillPaymentMatches(client, current, billPaymentScope, signal));
  assertArchiveSubscriptionRates(subscriptionRates, await readArchiveSubscriptionRates(client, current, billPaymentScope, signal));
  const rows: ArchiveRows = {
    accounts: [], balance_history, transactions, family_attributions,
    family_savings_goals: [], family_savings_contributions,
    transaction_tags: transaction_tags.filter((row) => typeof row.transaction_id === 'string' && transactionIds.has(row.transaction_id)),
    category_groups, categories, tags, merchants, investment_holdings, investment_holding_prices, investment_cash_flows, savings_goals, savings_funding, savings_contributions,
    savings_transfer_receipts, savings_contribution_plans, savings_contribution_plan_entries,
    investment_open_lots: openLots.rows, investment_disposals,
    saved_reports: reports.map((row) => ({ ...row, settings: readSavedReportView(row.settings) })),
    activity_saved_searches: activitySearches.map(({ id, name, queryText, settings }) => ({ id, name, query_text: queryText, settings })),
    bill_plans: visibleBills, bill_occurrences,
    bill_payment_matches: billPaymentMatches.map(({ bill_id, nominal_date, payment_id }) => ({ bill_id, nominal_date, transaction_id: payment_id })),
    subscription_rate_reviews: subscriptionRates,
    budget_category_plans, budget_month_caps, budget_tag_plans, budget_irregular_targets, account_rules,
    budget_irregular_funding_checks: irregularFunding,
    receipts, bank_activity_reviews, notification_preferences,
  };
  const scenarios = options.scenarios.map(({ id, name, assumptions }) => ({
    id, name,
    income_cents: archiveInteger(assumptions.incomeCents), spending_cents: archiveInteger(assumptions.spendingCents),
    income_change_cents: archiveInteger(assumptions.incomeChangeCents), spending_change_cents: archiveInteger(assumptions.spendingChangeCents),
    one_time_cost_cents: archiveInteger(assumptions.oneTimeCostCents), one_time_month: assumptions.oneTimeMonth,
    one_time_date: assumptions.oneTimeDate ?? null, months: assumptions.months,
  }));
  const localPlan: ArchiveLocalPlan = {
    storage: options.storage ?? 'current_web_session', currency: 'USD',
    goals: options.localGoals.map((goal) => ({
      id: goal.id, name: goal.name, target_cents: archiveInteger(goal.targetCents), saved_cents: archiveInteger(goal.savedCents),
      monthly_cents: archiveInteger(goal.monthlyCents), target_date: goal.targetDate,
    })),
    scenario: scenarios[0] ?? null,
    scenarios,
  };
  return {
    access, archive: assembleArchive(rows, access, localPlan, createdAt, sharingHistory),
    ledgerRevisions: archiveTransactionRevisions(transactions, access),
    savingsTransfers: { goals: goalsForTransferReview, receipts: savings_transfer_receipts },
    openLots,
    investmentDisposals: investment_disposals,
    billPaymentMatches,
    subscriptionRates,
    activitySearches,
    irregularFunding,
  };
}
