import type { MinteaClient } from './client';
import type { ImportPlan, ParsedRow } from '../domain/csvImport';
import type { DateRange } from '../domain/dates';
import type { AccountRow, Json } from '../types/database';

type RequestSignal = Parameters<ReturnType<MinteaClient['rpc']>['abortSignal']>[0];

export type CsvImportInput = {
  accountId: string;
  currency: string;
  rows: ParsedRow[];
  bankStatement?: {
    format: 'simplefin' | 'ofx' | 'qfx' | 'camt';
    readerId: string;
    requestId: string;
    previousRequestId?: string;
    destination: Pick<AccountRow, 'name' | 'owner_user_id' | 'household_id' | 'visibility' | 'type' |
      'is_manual' | 'plaid_item_id' | 'plaid_account_id'>;
  };
};

export type CsvReviewedCategory = {
  line: number;
  categoryId: string;
  name: string;
  updatedAt: string;
  groupId: string;
  groupName: string;
  groupType: 'income' | 'expense';
};

export type CsvImportApproval = {
  approved: number[];
  reviewedPossible: number[];
  reviewedPending: number[];
  overrides: number[];
  categoryReview?: {
    destination: Pick<AccountRow, 'name' | 'owner_user_id' | 'household_id' | 'visibility' | 'type'>;
    assignments: CsvReviewedCategory[];
  };
};

/** Preview and commit both use the account-scoped, atomic database matcher. */
export async function prepareCsvImport(
  client: MinteaClient,
  input: CsvImportInput,
  approval?: CsvImportApproval,
  signal?: RequestSignal,
): Promise<{ plan: ImportPlan; imported: number; changed: boolean; statementSaved?: boolean }> {
  if (signal?.aborted) throw new Error('Import canceled.');
  const args = {
    p_account_id: input.accountId,
    p_currency: input.currency,
    p_rows: input.rows.map((row) => ({
      line: row.line,
      date: row.date,
      description: row.description,
      amount_cents: row.amountCents,
      hidden: row.hidden ?? false,
      ...(row.originalDescription ? { original_description: row.originalDescription } : {}),
    })),
    ...(approval ? {
      p_approved_lines: approval.approved,
      p_reviewed_possible_lines: approval.reviewedPossible,
      p_reviewed_pending_lines: approval.reviewedPending,
      p_override_lines: approval.overrides,
    } : {}),
  };
  const categoryReview = approval?.categoryReview;
  const statement = input.bankStatement;
  if (statement && categoryReview?.assignments.length) throw new Error('Review transaction categories after importing the statement.');
  const request = statement ? client.rpc('import_reviewed_bank_statement', {
    ...args,
    p_format: statement.format,
    p_reader_id: statement.readerId,
    p_request_id: statement.requestId,
    ...(statement.previousRequestId ? { p_previous_request_id: statement.previousRequestId } : {}),
    p_destination: {
      name: statement.destination.name,
      owner_user_id: statement.destination.owner_user_id,
      household_id: statement.destination.household_id,
      visibility: statement.destination.visibility,
      type: statement.destination.type,
      is_manual: statement.destination.is_manual,
      plaid_item_id: statement.destination.plaid_item_id,
      plaid_account_id: statement.destination.plaid_account_id,
    },
  }) : approval && categoryReview?.assignments.length
    ? client.rpc('import_reviewed_csv_transactions_v4', {
      ...args,
      p_approved_lines: approval.approved,
      p_reviewed_possible_lines: approval.reviewedPossible,
      p_reviewed_pending_lines: approval.reviewedPending,
      p_override_lines: approval.overrides,
      p_category_review: {
        destination: {
          name: categoryReview.destination.name,
          owner_user_id: categoryReview.destination.owner_user_id,
          household_id: categoryReview.destination.household_id,
          visibility: categoryReview.destination.visibility,
          type: categoryReview.destination.type,
        },
        assignments: categoryReview.assignments.map((choice) => ({
          line: choice.line, category_id: choice.categoryId, name: choice.name, updated_at: choice.updatedAt,
          group_id: choice.groupId, group_name: choice.groupName, group_type: choice.groupType,
        })),
      },
    })
    : client.rpc('import_reviewed_csv_transactions_v3', args);
  const { data, error } = await (signal ? request.abortSignal(signal) : request).single();
  if (signal?.aborted) throw new Error('Import canceled.');
  if (error) {
    if (statement && ['PGRST202', '42883'].includes(error.code)) {
      throw new Error('Reviewed statement imports are currently unavailable. Your import was not saved.');
    }
    if (categoryReview?.assignments.length && ['PGRST202', '42883'].includes(error.code)) {
      throw new Error('Reviewed categories are currently unavailable. Your import was not saved.');
    }
    throw new Error(error.message);
  }
  const saved = 'statement_saved' in data ? data.statement_saved : undefined;
  if (statement && (typeof saved !== 'boolean' || (approval && !data.preview_changed && !saved))) {
    throw new Error('Could not confirm the statement receipt. Check Activity before continuing.');
  }
  const newLines = new Set(data.new_lines);
  const exactLines = new Set(data.exact_match_lines);
  const possibleLines = new Set(data.possible_match_lines);
  const pendingLines = new Set(data.pending_match_lines);
  const deadlines = data.pending_match_deadlines;
  const pendingMatches = input.rows.filter(({ line }) => pendingLines.has(line)).map((row) => {
    const retryAfter = deadlines && typeof deadlines === 'object' && !Array.isArray(deadlines)
      ? deadlines[String(row.line)] : undefined;
    return typeof retryAfter === 'string' ? { ...row, retryAfter } : row;
  });
  const rows = input.rows.map((row) => ({ ...row, duplicate: exactLines.has(row.line) }));
  return {
    plan: {
      rows,
      toImport: rows.filter((row) => newLines.has(row.line)),
      duplicates: rows.filter((row) => exactLines.has(row.line)),
      possibleMatches: rows.filter((row) => possibleLines.has(row.line)),
      pendingMatches,
    },
    imported: data.inserted_count,
    changed: data.preview_changed,
    ...(statement && typeof saved === 'boolean' ? { statementSaved: saved } : {}),
  };
}

const simplefinMatchPageSize = 500;
const simplefinMatchLedgerLimit = 10_000;
const simplefinMatchUnavailable = 'Could not check for matching transactions in other accounts. Review the import again.';
const uuidPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

type SimplefinMatchEntry = {
  id: string;
  account_id: string;
  date: string;
  amount_cents: string;
  description: string;
  original_description: string | null;
};

function checkSimplefinMatchAbort(signal?: RequestSignal) {
  if (signal?.aborted) throw Object.assign(new Error('Read canceled.'), { name: 'AbortError' });
}

async function readSimplefinMatchViewer(client: MinteaClient, signal?: RequestSignal) {
  checkSimplefinMatchAbort(signal);
  if (!signal) return client.auth.getUser();
  // The Auth SDK does not accept a signal for getUser. Stop waiting on
  // cancellation and never use its late reply to start a ledger read.
  let cancel!: () => void;
  const canceled = new Promise<null>((resolve) => {
    cancel = () => resolve(null);
    signal.addEventListener('abort', cancel, { once: true });
  });
  try {
    return await Promise.race([client.auth.getUser(), canceled]);
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}

function isSimplefinPostingDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value < '0001-01-01') return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function simplefinMatchKey(date: string, cents: string, description: string, original?: string | null) {
  const text = (original?.trim() || description.trim()).replace(/\s+/g, ' ').toLowerCase();
  return text ? JSON.stringify([date, cents, text]) : null;
}

/** Compare posted occurrences in the reader's other bank and card accounts in memory. */
export async function fetchSimplefinDestinationMatches(
  client: MinteaClient, input: CsvImportInput, signal?: RequestSignal,
): Promise<{ accountId: string; lines: number[] }[]> {
  checkSimplefinMatchAbort(signal);
  const { accountId, bankStatement, currency, rows } = input;
  if (bankStatement?.format !== 'simplefin' || !rows.length) return [];
  const { readerId, destination } = bankStatement;
  const { household_id: householdId } = destination;
  const bankTypes = ['depository', 'credit'] as const;
  if (![accountId, readerId, householdId].every((value) => uuidPattern.test(value)) || !/^[A-Z]{3}$/.test(currency) ||
      destination.owner_user_id !== readerId || !bankTypes.some((type) => type === destination.type) ||
      !destination.is_manual || destination.plaid_item_id !== null || destination.plaid_account_id !== null) {
    throw new Error(simplefinMatchUnavailable);
  }

  const inputLines = new Map<string, number[]>();
  const seenLines = new Set<number>();
  let firstDate = rows[0]!.date;
  let lastDate = firstDate;
  for (const { date, line, amountCents, description, originalDescription } of rows) {
    if (!isSimplefinPostingDate(date) || !Number.isSafeInteger(line) || line < 1 || seenLines.has(line) ||
        !Number.isSafeInteger(amountCents)) throw new Error(simplefinMatchUnavailable);
    const key = simplefinMatchKey(date, String(amountCents), description, originalDescription);
    if (!key) throw new Error(simplefinMatchUnavailable);
    seenLines.add(line);
    const lines = inputLines.get(key) ?? [];
    lines.push(line);
    inputLines.set(key, lines);
    if (date < firstDate) firstDate = date;
    if (date > lastDate) lastDate = date;
  }
  for (const lines of inputLines.values()) lines.sort((a, b) => a - b);

  async function verifyScope() {
    const profile = client.from('profiles').select('household_id').eq('id', readerId).eq('household_id', householdId);
    const account = client.from('accounts').select('id')
      .eq('id', accountId).eq('household_id', householdId).eq('owner_user_id', readerId)
      .eq('currency', currency).eq('type', destination.type).eq('is_manual', true).eq('is_hidden', false)
      .is('deleted_at', null).is('merged_into_account_id', null).is('merged_at', null)
      .is('plaid_item_id', null).is('plaid_account_id', null);
    const [activeProfile, currentDestination] = await Promise.all([
      (signal ? profile.abortSignal(signal) : profile).maybeSingle(),
      (signal ? account.abortSignal(signal) : account).maybeSingle(),
    ]);
    checkSimplefinMatchAbort(signal);
    if (activeProfile.error || activeProfile.data?.household_id !== householdId ||
        currentDestination.error || currentDestination.data?.id !== accountId) throw new Error(simplefinMatchUnavailable);
  }

  const accountCounts = new Map<string, Map<string, number>>();
  try {
    // A caller-supplied reader ID cannot establish ownership of a Family account.
    const viewer = await readSimplefinMatchViewer(client, signal);
    checkSimplefinMatchAbort(signal);
    if (!viewer || viewer.error || viewer.data.user?.id !== readerId) throw new Error(simplefinMatchUnavailable);
    await verifyScope();

    let cursor: string | undefined;
    let readCount = 0;
    let expectedCount: number | null = null;
    for (;;) {
      checkSimplefinMatchAbort(signal);
      // Apply the ownership and live-account constraints to every RLS-scoped page.
      // Query parameters contain only ledger scope and the validated posting-day span.
      let query = client.from('transactions')
        .select('id,account_id,date,amount_cents::text,description,original_description,account:accounts!transactions_account_id_fkey!inner()',
          cursor ? undefined : { count: 'exact' })
        .eq('household_id', householdId).eq('currency', currency).neq('account_id', accountId)
        .eq('account.household_id', householdId).eq('account.owner_user_id', readerId).eq('account.currency', currency)
        .in('account.type', bankTypes).eq('account.is_hidden', false)
        .is('account.deleted_at', null).is('account.merged_into_account_id', null).is('account.merged_at', null)
        .eq('is_pending', false).is('deleted_at', null).is('parent_id', null)
        .gte('date', firstDate).lte('date', lastDate).order('id').limit(simplefinMatchPageSize);
      if (cursor) query = query.gt('id', cursor);
      const { data, error, count } = await (signal ? query.abortSignal(signal) : query)
        .overrideTypes<SimplefinMatchEntry[], { merge: false }>();
      checkSimplefinMatchAbort(signal);
      if (error || !Array.isArray(data) || data.length > simplefinMatchPageSize) throw new Error(simplefinMatchUnavailable);
      if (!cursor) {
        if (count === null || !Number.isSafeInteger(count) || count < 0 || count > simplefinMatchLedgerLimit) {
          throw new Error(simplefinMatchUnavailable);
        }
        expectedCount = count;
      }
      readCount += data.length;
      if (expectedCount === null || readCount > expectedCount) throw new Error(simplefinMatchUnavailable);
      if (!data.length) {
        if (readCount !== expectedCount) throw new Error(simplefinMatchUnavailable);
        break;
      }
      for (const entry of data) {
        if (!entry || !uuidPattern.test(entry.id) || (cursor && entry.id <= cursor) ||
            !uuidPattern.test(entry.account_id) || entry.account_id === accountId || !isSimplefinPostingDate(entry.date) ||
            entry.date < firstDate || entry.date > lastDate ||
            typeof entry.amount_cents !== 'string' || !/^-?\d+$/.test(entry.amount_cents) ||
            typeof entry.description !== 'string' || (entry.original_description !== null && typeof entry.original_description !== 'string')) {
          throw new Error(simplefinMatchUnavailable);
        }
        cursor = entry.id;
        const key = simplefinMatchKey(entry.date, entry.amount_cents, entry.description, entry.original_description);
        if (!key || !inputLines.has(key)) continue;
        const counts = accountCounts.get(entry.account_id) ?? new Map<string, number>();
        counts.set(key, (counts.get(key) ?? 0) + 1);
        accountCounts.set(entry.account_id, counts);
      }
    }
    await verifyScope();
  } catch {
    checkSimplefinMatchAbort(signal);
    // A backend error can include field values or the query. Keep them private.
    throw new Error(simplefinMatchUnavailable);
  }

  return [...accountCounts.keys()].sort().map((accountId) => {
    const lines = [...accountCounts.get(accountId)!].flatMap(([key, count]) => inputLines.get(key)!.slice(0, count));
    return { accountId, lines: lines.sort((a, b) => a - b) };
  });
}

export type CsvOverlapEntry = {
  id: string;
  updated_at: string;
  created_at: string;
  date: string;
  authorized_date: string | null;
  description: string;
  original_description: string | null;
  category: string | null;
  source: 'bank' | 'manual' | 'other';
  amount_cents: number;
  currency: string;
  has_note: boolean;
  tag_count: number;
};

export type CsvPurchaseOverlap = {
  evidence: 'same-date' | 'authorization-date' | 'nearby-bank-posting';
  entries: [CsvOverlapEntry, CsvOverlapEntry];
};

function isOverlapEntry(value: Json | undefined): value is CsvOverlapEntry {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  return typeof value.id === 'string' && typeof value.updated_at === 'string' && typeof value.created_at === 'string'
    && typeof value.date === 'string' && typeof value.description === 'string' && typeof value.currency === 'string'
    && (value.authorized_date === null || typeof value.authorized_date === 'string')
    && (value.original_description === null || typeof value.original_description === 'string')
    && (value.category === null || typeof value.category === 'string')
    && (value.source === 'bank' || value.source === 'manual' || value.source === 'other')
    && typeof value.amount_cents === 'number' && Number.isSafeInteger(value.amount_cents)
    && typeof value.has_note === 'boolean' && typeof value.tag_count === 'number' && Number.isSafeInteger(value.tag_count);
}

export async function fetchCsvPurchaseOverlaps(client: MinteaClient, accountId: string, range: DateRange, signal?: RequestSignal) {
  const request = client.rpc('read_csv_purchase_overlaps', { p_account_id: accountId, p_start: range.start, p_end: range.end });
  const { data, error } = await (signal ? request.abortSignal(signal) : request);
  if (error) throw error;
  const pairs = data.map(({ evidence, entries }): CsvPurchaseOverlap => {
    if ((evidence !== 'same-date' && evidence !== 'authorization-date' && evidence !== 'nearby-bank-posting') ||
      !Array.isArray(entries) || entries.length !== 2 || !isOverlapEntry(entries[0]) || !isOverlapEntry(entries[1])) {
      throw new Error('Could not verify the overlap evidence.');
    }
    return { evidence, entries: [entries[0], entries[1]] };
  });
  return { pairs: pairs.slice(0, 50), limited: pairs.length > 50 };
}

export async function hideCsvPurchaseOverlap(
  client: MinteaClient, accountId: string, range: DateRange, keep: CsvOverlapEntry, extra: CsvOverlapEntry,
) {
  const { data, error } = await client.rpc('hide_reviewed_csv_purchase_overlap', {
    p_account_id: accountId, p_start: range.start, p_end: range.end,
    p_keep_id: keep.id, p_keep_updated_at: keep.updated_at, p_extra_id: extra.id, p_extra_updated_at: extra.updated_at,
  });
  if (error) throw error;
  return data;
}
