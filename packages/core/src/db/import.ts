import type { MinteaClient } from './client';
import { CSV_IMPORT_ROW_LIMIT, type ImportPlan, type ParsedRow } from '@mintea/core/domain/csvImport';
import { hasPaymentCardNumber, statementRowHasPaymentCardNumber } from '@mintea/core/domain/paymentCardText';
import type { DateRange } from '../domain/dates';
import type { AccountRow, AccountVisibility, Database, Json } from '../types/database';

type RequestSignal = Parameters<ReturnType<MinteaClient['rpc']>['abortSignal']>[0];

export type CsvImportInput = {
  accountId: string;
  currency: string;
  rows: ParsedRow[];
  bankStatement?: {
    format: 'simplefin' | 'ofx' | 'qfx' | 'camt' | 'apple-card';
    readerId: string;
    requestId: string;
    previousRequestId?: string;
    /** Opaque preview handle for one SimpleFIN account, issued by Mintea. */
    simplefinReviewId?: string | null;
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
  reviewedOverrideEvidence?: Readonly<Record<string, string>>;
  categoryReview?: {
    destination: Pick<AccountRow, 'name' | 'owner_user_id' | 'household_id' | 'visibility' | 'type'>;
    assignments: CsvReviewedCategory[];
  };
};

function readCsvOverrideEvidence(value: unknown, lines: readonly number[]): Readonly<Record<string, string>> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== lines.length) return null;
  const evidence = value as Record<string, unknown>;
  if (!lines.every((line) => {
    const stamp = evidence[String(line)];
    return typeof stamp === 'string' && /^[a-f0-9]{64}$/.test(stamp);
  })) return null;
  return evidence as Record<string, string>;
}

// A missing HTTP reply has a different recovery path from a declined import.
// PostgREST represents a fetch failure with status 0, including on native.
export class ImportConnectionError extends Error {
  readonly httpStatus?: number;

  constructor(httpStatus?: number) {
    super('Mintea couldn’t reach the import service.');
    this.name = 'ImportConnectionError';
    this.httpStatus = httpStatus;
  }
}

type ImportResult = Database['public']['Functions']['import_reviewed_csv_transactions_v3']['Returns'][number];

// The four matchers share the same line partition and all-or-nothing count.
// A partial JSON reply must never turn an uncertain save into a receipt.
function validateImportResult(data: ImportResult, input: CsvImportInput, approval?: CsvImportApproval) {
  const simplefin = input.bankStatement?.format === 'simplefin';
  const invalid = () => simplefin
    ? new Error('Could not confirm the SimpleFIN results. Check Activity before continuing.')
    : new ImportConnectionError();
  const committed = approval && !data.preview_changed;
  if (typeof data.preview_changed !== 'boolean' || (!approval && data.preview_changed) ||
      data.inserted_count !== (committed ? approval.approved.length : 0)) throw invalid();

  const changed = simplefin ? ('changed_posting_lines' in data ? data.changed_posting_lines : null) : [];
  if (!Array.isArray(changed)) throw invalid();
  const remaining = new Set(input.rows.map(({ line }) => line));
  if (remaining.size !== input.rows.length || (committed && (
    !approval.approved.length || new Set(approval.approved).size !== approval.approved.length ||
    approval.approved.some(line => !remaining.has(line))))) throw invalid();
  for (const group of [data.new_lines, data.exact_match_lines, data.possible_match_lines, data.pending_match_lines, changed]) {
    if (!Array.isArray(group)) throw invalid();
    for (const line of group) {
      if (!Number.isSafeInteger(line) || line < 1 || !remaining.delete(line)) throw invalid();
    }
  }
  if (remaining.size) throw invalid();
  const pending = new Set(data.pending_match_lines);
  const deadlines = data.pending_match_deadlines;
  if (!deadlines || typeof deadlines !== 'object' || Array.isArray(deadlines) ||
      Object.entries(deadlines).some(([key, value]) => !pending.has(Number(key)) || String(Number(key)) !== key ||
        typeof value !== 'string' || !Number.isFinite(Date.parse(value)))) throw invalid();
  const changedPostings = new Set<number>(changed);
  if (committed) {
    if (approval.approved.some(line => pending.has(line) || changedPostings.has(line))) throw invalid();
    // A statement with an existing receipt may return its posted lines as
    // exact matches. CSV has no such receipt and must match this approval.
    if (!input.bankStatement) {
      const possible = new Set(data.possible_match_lines);
      if (approval.overrides.some(line => !possible.has(line))) throw invalid();
      const selected = new Set([...data.new_lines, ...approval.overrides]);
      if (selected.size !== approval.approved.length || approval.approved.some(line => !selected.has(line))) throw invalid();
    }
  }
  return changedPostings;
}

/** Preview and commit both use the account-scoped, atomic database matcher. */
export async function prepareCsvImport(
  client: MinteaClient,
  input: CsvImportInput,
  approval?: CsvImportApproval,
  signal?: RequestSignal,
): Promise<{ plan: ImportPlan; imported: number; changed: boolean; statementSaved?: boolean }> {
  if (signal?.aborted) throw new Error('Import canceled.');
  const statement = input.bankStatement;
  const categoryReview = approval?.categoryReview;
  // Matching and explicit rechecks send all included rows, even when the
  // user approves only a subset. Never rely on how the screen masked them.
  if (input.rows.some(statementRowHasPaymentCardNumber)) {
    throw new Error('Possible full payment card number. Skip the affected rows or remove the number from both descriptions in a copy of the statement.');
  }
  if ((statement && hasPaymentCardNumber(statement.destination.name)) ||
      (categoryReview?.assignments.length && hasPaymentCardNumber(categoryReview.destination.name))) {
    throw new Error('Remove the possible full payment card number from the destination name or choose another account.');
  }
  if (categoryReview?.assignments.some(choice => hasPaymentCardNumber(choice.name) || hasPaymentCardNumber(choice.groupName))) {
    throw new Error('Remove possible full payment card numbers from category and group names or import without those category choices.');
  }
  if (!statement && approval?.overrides.length && !readCsvOverrideEvidence(approval.reviewedOverrideEvidence, approval.overrides)) {
    throw new Error('Preview the CSV again before including possible matches. No import started.');
  }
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
      // Statements keep their format-specific markers and exact receipt payloads.
      ...(!statement && row.transferCandidate ? { transfer_candidate: true } : {}),
      ...(statement?.format === 'apple-card' && row.transactionDate ? { transaction_date: row.transactionDate } : {}),
      ...(statement?.format === 'apple-card' && row.transferCandidate ? { card_payment: true } : {}),
    })),
    ...(approval ? {
      p_approved_lines: approval.approved,
      p_reviewed_possible_lines: approval.reviewedPossible,
      p_reviewed_pending_lines: approval.reviewedPending,
      p_override_lines: approval.overrides,
    } : {}),
  };
  if (statement && categoryReview?.assignments.length) throw new Error('Review transaction categories after importing the statement.');
  const reviewedStatement = statement && {
    ...args,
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
  };
  const simplefin = statement?.format === 'simplefin';
  const reviewId = statement?.simplefinReviewId;
  if (simplefin && (!reviewId || !uuidPattern.test(reviewId))) {
    throw new Error('Refresh the SimpleFIN preview before importing.');
  }
  const request = statement && reviewedStatement
    ? statement.format === 'simplefin'
      ? client.rpc('import_reviewed_simplefin_statement', { ...reviewedStatement, p_simplefin_review_id: reviewId! })
      : client.rpc(statement.format === 'apple-card' ? 'import_reviewed_apple_card' : 'import_reviewed_bank_statement',
        { ...reviewedStatement, p_format: statement.format })
    : client.rpc('import_reviewed_csv_transactions_v5', {
      ...args,
      ...(approval?.reviewedOverrideEvidence ? { p_override_evidence: approval.reviewedOverrideEvidence } : {}),
      ...(categoryReview?.assignments.length ? { p_category_review: {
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
      } } : {}),
    });
  const { data, error, status } = await (signal ? request.abortSignal(signal) : request).single();
  if (signal?.aborted) throw new Error('Import canceled.');
  if (simplefin && error?.code === 'PT503') {
    throw new Error('SimpleFIN imports are paused. Check Activity for earlier saves. When access resumes, refresh your preview.');
  }
  // A timeout can arrive after commit. Gateways can even return HTML with
  // status 200. Preserve the matcher's explicit conflict and limit refusals
  // that PostgREST reports as HTTP 500.
  const refused = status === 500 && ['40001', '54000', '55000'].includes(error?.code ?? '');
  if (status === 0 || status === 408 || status === 413 || status === 429 ||
      (status >= 500 && !refused) || (error && status >= 200 && status < 300) || (!error && status >= 300)) {
    throw new ImportConnectionError(status);
  }
  if (error) {
    if (statement && ['PGRST202', '42883'].includes(error.code)) {
      throw new Error('Reviewed statement imports are currently unavailable. Your import was not saved.');
    }
    if (!statement && ['PGRST202', '42883'].includes(error.code)) {
      throw new Error('Reviewed CSV imports are currently unavailable. Your import was not saved.');
    }
    if (simplefin) {
      if (error.code === '40001') throw new Error('The SimpleFIN preview or destination changed. Refresh your preview and check the account.');
      throw new Error('Could not verify this SimpleFIN review. Check Activity and refresh your preview.');
    }
    // Only explicit matcher refusals contain customer-facing text. A proxy
    // can return an empty body, a diagnostic or markup even on HTTP 4xx.
    if (!['22023', '42501', 'P0002', '40001', '54000', '55000'].includes(error.code) ||
        typeof error.message !== 'string' || !error.message.trim() || /[<>]|&(?:lt|gt);/i.test(error.message)) {
      throw new ImportConnectionError(status);
    }
    throw new Error(error.message);
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new ImportConnectionError();
  const saved = 'statement_saved' in data ? data.statement_saved : undefined;
  const missingReceipt = 'Could not confirm the statement receipt. Check Activity before continuing.';
  if (statement && typeof saved !== 'boolean') throw new Error(missingReceipt);
  const changedPostings = validateImportResult(data, input, approval);
  if (statement && approval && (data.preview_changed ? saved : !saved)) throw new Error(missingReceipt);
  const possibleMatchEvidence = !statement && 'possible_match_evidence' in data
    ? readCsvOverrideEvidence(data.possible_match_evidence, approval && !data.preview_changed ? [] : data.possible_match_lines) : null;
  if (!statement && !possibleMatchEvidence) {
    throw new Error('Could not verify the CSV match evidence. Check Activity and preview the file again.');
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
      ...(simplefin ? { changedPostings: rows.filter((row) => changedPostings.has(row.line)) } : {}),
      possibleMatches: rows.filter((row) => possibleLines.has(row.line)),
      ...(possibleMatchEvidence ? { possibleMatchEvidence } : {}),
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

/** Read only the outcome. A missing receipt cannot rule out an in-flight save. */
export async function checkSimplefinImportReceipt(client: MinteaClient, householdId: string,
  requestId: string, signal: RequestSignal): Promise<number | null> {
  const failure = 'Could not check the SimpleFIN import.';
  if (signal.aborted || !uuidPattern.test(householdId) || !uuidPattern.test(requestId)) throw new Error(failure);
  try {
    const { data, error } = await client.rpc('check_simplefin_import_receipt', {
      p_household_id: householdId, p_request_id: requestId,
    }).abortSignal(signal);
    if (!error && !signal.aborted && (data === null ||
        (typeof data === 'number' && Number.isSafeInteger(data) && data > 0 && data <= CSV_IMPORT_ROW_LIMIT))) return data;
  } catch {
    // Provider, database and network diagnostics can contain private values.
  }
  throw new Error(failure);
}

type SimplefinNearbyMatch = { line: number; ledgerDate: string };
type SimplefinDestinationMatch = { accountId: string; lines: number[]; nearby?: SimplefinNearbyMatch[] };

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

function isPostingDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value < '0001-01-01') return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function adjacentPostingDate(date: string, offset: -1 | 1) {
  const shifted = new Date(Date.parse(date) + offset * 86_400_000).toISOString().slice(0, 10);
  return isPostingDate(shifted) ? shifted : null;
}

function simplefinMatchKey(cents: string, description: string, original?: string | null) {
  // Bridge previews mask long references before reaching the app. Use the
  // same policy on ledger memos for possible matches without exposing digits.
  const text = (original?.trim() || description).replace(/[\p{C}\p{Z}]/gu, ' ').trim()
    .replace(/(?:\p{Nd}[ ./-]*){6,}\p{Nd}/gu, '••••')
    .replace(/\s+/g, ' ').toLowerCase();
  return text ? JSON.stringify([cents, text]) : null;
}

function pairSimplefinOccurrences(input: Map<string, number[]>, counts: Map<string, number>) {
  const lines: number[] = [];
  const nearby: SimplefinNearbyMatch[] = [];
  const remaining = new Map<string, number[]>();
  // Reserve all same-day occurrences before considering nearby dates.
  for (const date of [...input.keys()].sort()) {
    const candidates = input.get(date)!;
    const available = counts.get(date) ?? 0;
    const matched = Math.min(candidates.length, available);
    lines.push(...candidates.slice(0, matched));
    counts.set(date, available - matched);
    if (matched < candidates.length) remaining.set(date, candidates.slice(matched));
  }
  // Consume the earliest eligible ledger date first. Each ledger occurrence
  // can explain only one imported line in this account.
  for (const [date, candidates] of remaining) {
    let offset = 0;
    for (const ledgerDate of [adjacentPostingDate(date, -1), adjacentPostingDate(date, 1)]) {
      if (!ledgerDate) continue;
      const available = counts.get(ledgerDate) ?? 0;
      const matched = Math.min(candidates.length - offset, available);
      for (const line of candidates.slice(offset, offset + matched)) nearby.push({ line, ledgerDate });
      counts.set(ledgerDate, available - matched);
      offset += matched;
    }
  }
  return { lines, nearby };
}

/** Compare posted occurrences in the reader's other bank and card accounts in memory. */
export async function fetchSimplefinDestinationMatches(
  client: MinteaClient, input: CsvImportInput, signal?: RequestSignal,
): Promise<SimplefinDestinationMatch[]> {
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

  const inputLines = new Map<string, Map<string, number[]>>();
  const seenLines = new Set<number>();
  let firstDate = rows[0]!.date;
  let lastDate = firstDate;
  for (const { date, line, amountCents, description, originalDescription } of rows) {
    if (!isPostingDate(date) || !Number.isSafeInteger(line) || line < 1 || seenLines.has(line) ||
        !Number.isSafeInteger(amountCents)) throw new Error(simplefinMatchUnavailable);
    const key = simplefinMatchKey(String(amountCents), description, originalDescription);
    if (!key) throw new Error(simplefinMatchUnavailable);
    seenLines.add(line);
    const dates = inputLines.get(key) ?? new Map<string, number[]>();
    const lines = dates.get(date) ?? [];
    lines.push(line);
    dates.set(date, lines);
    inputLines.set(key, dates);
    if (date < firstDate) firstDate = date;
    if (date > lastDate) lastDate = date;
  }
  for (const dates of inputLines.values()) {
    for (const lines of dates.values()) lines.sort((a, b) => a - b);
  }
  const firstSearchDate = adjacentPostingDate(firstDate, -1) ?? firstDate;
  const lastSearchDate = adjacentPostingDate(lastDate, 1) ?? lastDate;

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

  const accountCounts = new Map<string, Map<string, Map<string, number>>>();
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
        .gte('date', firstSearchDate).lte('date', lastSearchDate).order('id').limit(simplefinMatchPageSize);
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
            !uuidPattern.test(entry.account_id) || entry.account_id === accountId || !isPostingDate(entry.date) ||
            entry.date < firstSearchDate || entry.date > lastSearchDate ||
            typeof entry.amount_cents !== 'string' || !/^-?\d+$/.test(entry.amount_cents) ||
            typeof entry.description !== 'string' || (entry.original_description !== null && typeof entry.original_description !== 'string')) {
          throw new Error(simplefinMatchUnavailable);
        }
        cursor = entry.id;
        const key = simplefinMatchKey(entry.amount_cents, entry.description, entry.original_description);
        if (!key || !inputLines.has(key)) continue;
        const byDescription = accountCounts.get(entry.account_id) ?? new Map<string, Map<string, number>>();
        const counts = byDescription.get(key) ?? new Map<string, number>();
        counts.set(entry.date, (counts.get(entry.date) ?? 0) + 1);
        byDescription.set(key, counts);
        accountCounts.set(entry.account_id, byDescription);
      }
    }
    await verifyScope();
  } catch {
    checkSimplefinMatchAbort(signal);
    // A backend error can include field values or the query. Keep them private.
    throw new Error(simplefinMatchUnavailable);
  }

  const matches: SimplefinDestinationMatch[] = [];
  for (const accountId of [...accountCounts.keys()].sort()) {
    const exactLines: number[] = [];
    const nearby: SimplefinNearbyMatch[] = [];
    for (const [key, counts] of accountCounts.get(accountId)!) {
      const paired = pairSimplefinOccurrences(inputLines.get(key)!, counts);
      exactLines.push(...paired.lines);
      nearby.push(...paired.nearby);
    }
    const lines = [...exactLines, ...nearby.map(({ line }) => line)].sort((a, b) => a - b);
    if (lines.length) matches.push({ accountId, lines, ...(nearby.length ? { nearby: nearby.sort((a, b) => a.line - b.line) } : {}) });
  }
  return matches;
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
  audience_stamp: string;
};

export type CsvPurchaseOverlap = {
  evidence: 'same-date' | 'authorization-date' | 'nearby-bank-posting' | 'card-payment';
  entries: [CsvOverlapEntry, CsvOverlapEntry];
  accountVisibility: AccountVisibility;
};

function isOverlapEntry(value: Json | undefined): value is CsvOverlapEntry {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  return typeof value.id === 'string' && uuidPattern.test(value.id)
    && typeof value.updated_at === 'string' && Number.isFinite(Date.parse(value.updated_at))
    && typeof value.created_at === 'string' && isPostingDate(value.created_at.slice(0, 10)) && Number.isFinite(Date.parse(value.created_at))
    && typeof value.date === 'string' && isPostingDate(value.date) && typeof value.description === 'string'
    && typeof value.currency === 'string' && /^[A-Z]{3}$/.test(value.currency)
    && (value.authorized_date === null || (typeof value.authorized_date === 'string' && isPostingDate(value.authorized_date)))
    && (value.original_description === null || typeof value.original_description === 'string')
    && (value.category === null || typeof value.category === 'string')
    && (value.source === 'bank' || value.source === 'manual' || value.source === 'other')
    && typeof value.amount_cents === 'number' && Number.isSafeInteger(value.amount_cents)
    && typeof value.has_note === 'boolean' && typeof value.tag_count === 'number' && Number.isSafeInteger(value.tag_count)
    && value.tag_count >= 0 && typeof value.audience_stamp === 'string' && /^[a-f0-9]{64}$/.test(value.audience_stamp);
}

function overlapEvidenceMatches(evidence: CsvPurchaseOverlap['evidence'], first: CsvOverlapEntry, second: CsvOverlapEntry, range: DateRange) {
  if (first.id === second.id || first.currency !== second.currency || first.amount_cents !== second.amount_cents ||
      first.amount_cents === 0 || (first.source === 'bank' && second.source === 'bank')) return false;
  const bank = first.source === 'bank' ? first : second.source === 'bank' ? second : null;
  const other = bank === first ? second : first;
  const positive = first.amount_cents > 0;
  const dates = [first.date, second.date, bank?.authorized_date];
  if (!dates.some((date) => date && date >= range.start && date <= range.end)) return false;
  if (positive && (!bank || [first.date, second.date, first.authorized_date, second.authorized_date]
    .some((date) => date && date < '1900-01-01'))) return false;
  const differences = Math.abs(Date.parse(first.date) - Date.parse(second.date)) / 86_400_000;
  const authorizationMatches = bank?.authorized_date === other.date;
  switch (evidence) {
    case 'same-date': return differences === 0;
    case 'authorization-date': return authorizationMatches;
    case 'nearby-bank-posting': return !!bank && differences <= 7;
    case 'card-payment': return positive && !!bank && (differences <= 1 || authorizationMatches);
  }
}

export async function fetchCsvPurchaseOverlaps(client: MinteaClient, accountId: string, range: DateRange, signal?: RequestSignal) {
  const request = client.rpc('read_csv_transaction_overlaps', { p_account_id: accountId, p_start: range.start, p_end: range.end });
  const { data, error } = await (signal ? request.abortSignal(signal) : request);
  if (error) throw error;
  if (!Array.isArray(data)) throw new Error('Could not verify the overlap evidence.');
  const pairs = data.map((row): CsvPurchaseOverlap => {
    const { evidence, entries, account_visibility: accountVisibility } = row ?? {};
    if ((accountVisibility !== 'private' && accountVisibility !== 'family') ||
      (evidence !== 'same-date' && evidence !== 'authorization-date' && evidence !== 'nearby-bank-posting' && evidence !== 'card-payment') ||
      !Array.isArray(entries) || entries.length !== 2 || !isOverlapEntry(entries[0]) || !isOverlapEntry(entries[1]) ||
      !overlapEvidenceMatches(evidence, entries[0], entries[1], range)) {
      throw new Error('Could not verify the overlap evidence.');
    }
    return { evidence, entries: [entries[0], entries[1]], accountVisibility };
  });
  if (pairs.some((pair) => pair.accountVisibility !== pairs[0]?.accountVisibility)) {
    throw new Error('Could not verify the overlap evidence.');
  }
  return { pairs: pairs.slice(0, 50), limited: pairs.length > 50 };
}

export async function hideCsvPurchaseOverlap(
  client: MinteaClient, accountId: string, range: DateRange, keep: CsvOverlapEntry, extra: CsvOverlapEntry, accountVisibility: AccountVisibility,
) {
  if ((accountVisibility !== 'private' && accountVisibility !== 'family') ||
      !isOverlapEntry(extra) || !isOverlapEntry(keep) || extra.source === 'bank' || (extra.amount_cents > 0 && keep.source !== 'bank') ||
      keep.id === extra.id || keep.amount_cents !== extra.amount_cents || keep.currency !== extra.currency) {
    throw new Error('Could not verify the entry to hide. Check the overlap again.');
  }
  const { data, error } = await client.rpc('hide_reviewed_csv_transaction_overlap', {
    p_account_id: accountId, p_start: range.start, p_end: range.end,
    p_keep_id: keep.id, p_keep_updated_at: keep.updated_at, p_extra_id: extra.id, p_extra_updated_at: extra.updated_at,
    p_expected_account_visibility: accountVisibility, p_expected_audience_stamp: extra.audience_stamp,
  });
  if (error) throw error;
  if (typeof data !== 'string' || !uuidPattern.test(data)) throw new Error('Could not verify the overlap update.');
  return data;
}
