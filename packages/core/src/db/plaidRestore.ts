import { isValidIsoDate } from '../domain/dates';
import { reportCurrencyCode } from '../domain/reports';
import { sameTransactionTags, type TransactionEditorContext, type TransactionEditorSnapshot } from '../domain/transactionEditor';
import type { TransactionRow } from '../types/database';
import { unwrap, type MinteaClient } from './client';

export type PlaidRestoreField = 'date' | 'amount';
type RequestSignal = Parameters<ReturnType<MinteaClient['rpc']>['abortSignal']>[0];

export type PlaidRestorePreview = {
  transactionId: string;
  transactionRevision: string;
  observationRevision: string;
  observedAt: string;
  baseline: TransactionEditorSnapshot;
} & (
  { field: 'date'; savedDate: string; bankDate: string }
  | { field: 'amount'; savedAmountCents: number; bankAmountCents: number; currency: string }
);

const invalidPreview = 'Could not verify these bank details. Refresh the activity and review them again.';
const uncertainRestore = 'Could not confirm the restored activity. Refresh it before trying again.';

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function uuid(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
}

function isoDate(value: unknown): value is string {
  return typeof value === 'string' && isValidIsoDate(value);
}

function revision(value: unknown): bigint | null {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d):([0-5]\d)(?:\.(\d{1,6}))?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!match?.[1] || !isValidIsoDate(match[1])) return null;
  const [, day, hour, minute, second, fraction = '', zone] = match;
  // PostgreSQL can advance an edit revision by one microsecond.
  const milliseconds = Date.parse(`${day}T${hour}:${minute}:${second}${zone}`);
  return Number.isFinite(milliseconds) ? BigInt(milliseconds) * 1000n + BigInt(fraction.padEnd(6, '0')) : null;
}

function negativeCents(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value < 0;
}

function nullable<T>(value: unknown, matches: (value: unknown) => value is T): value is T | null {
  return value === null || matches(value);
}

function timestamp(value: unknown): value is string {
  return revision(value) !== null;
}

function stringValue(value: unknown): value is string {
  return typeof value === 'string';
}

function validTransaction(value: unknown): value is TransactionRow {
  return record(value) && [value.id, value.account_id, value.household_id].every(uuid)
    && [value.merchant_id, value.category_id, value.parent_id, value.transfer_pair_id].every((id) => nullable(id, uuid))
    && [value.original_description, value.notes, value.plaid_transaction_id].every((entry) => nullable(entry, stringValue))
    && typeof value.description === 'string' && isoDate(value.date) && nullable(value.authorized_date, isoDate)
    && Number.isSafeInteger(value.amount_cents) && reportCurrencyCode(value.currency) !== null
    && timestamp(value.created_at) && timestamp(value.updated_at) && nullable(value.deleted_at, timestamp)
    && [value.is_pending, value.is_hidden, value.needs_review, value.date_overridden, value.amount_overridden,
      value.category_overridden, value.review_overridden, value.merchant_overridden, value.has_splits,
      value.plaid_split_adjustment].every((entry) => typeof entry === 'boolean')
    && Object.hasOwn(value, 'plaid_category')
    && (value.split_position === undefined || value.split_position === null || Number.isSafeInteger(value.split_position));
}

function validContext(value: unknown): value is TransactionEditorContext {
  if (!record(value) || !Array.isArray(value.tag_ids) || !value.tag_ids.every(uuid)
    || new Set(value.tag_ids).size !== value.tag_ids.length || !nullable(value.counterpart_updated_at, timestamp)
    || typeof value.manually_recorded_pair !== 'boolean') return false;
  return value.rule_id === null
    ? value.rule_updated_at === null && value.rule_enabled === false
    : uuid(value.rule_id) && timestamp(value.rule_updated_at) && typeof value.rule_enabled === 'boolean';
}

function validSnapshot(value: unknown): value is TransactionEditorSnapshot {
  return record(value) && validTransaction(value.transaction) && validContext(value.context);
}

function canRestore(field: PlaidRestoreField, entry: TransactionRow) {
  return Boolean(entry.plaid_transaction_id) && !entry.is_pending && !entry.is_hidden && entry.deleted_at === null
    && entry.parent_id === null && entry.transfer_pair_id === null && !entry.has_splits && !entry.plaid_split_adjustment
    && negativeCents(entry.amount_cents)
    && ((field === 'date' && entry.date_overridden) || (field === 'amount' && entry.amount_overridden));
}

function copyBaseline(baseline: TransactionEditorSnapshot): TransactionEditorSnapshot {
  if (!validSnapshot(baseline)) throw new Error(invalidPreview);
  return JSON.parse(JSON.stringify(baseline)) as TransactionEditorSnapshot;
}

function sameValue(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((entry, index) => sameValue(entry, right[index]));
  }
  if (!record(left) || !record(right)) return false;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every((key) => Object.hasOwn(right, key) && sameValue(left[key], right[key]));
}

function parsePreview(field: PlaidRestoreField, row: Record<string, unknown>, baseline: TransactionEditorSnapshot): PlaidRestorePreview {
  const entry = baseline.transaction;
  if (row.transaction_id !== entry.id || row.transaction_revision !== entry.updated_at ||
      !uuid(row.observation_revision) || !timestamp(row.observed_at)) throw new Error(invalidPreview);

  const shared = {
    transactionId: entry.id, transactionRevision: entry.updated_at,
    observationRevision: row.observation_revision, observedAt: row.observed_at, baseline,
  };
  if (field === 'date') {
    if (row.saved_date !== entry.date || !isoDate(row.bank_date) || row.bank_date < '1900-01-01') throw new Error(invalidPreview);
    return { ...shared, field, savedDate: entry.date, bankDate: row.bank_date };
  }
  const currency = reportCurrencyCode(row.currency);
  if (!currency || currency !== row.currency || currency !== reportCurrencyCode(entry.currency) ||
      row.saved_amount_cents !== entry.amount_cents || !negativeCents(row.bank_amount_cents)) throw new Error(invalidPreview);
  return { ...shared, field, savedAmountCents: entry.amount_cents, bankAmountCents: row.bank_amount_cents, currency };
}

export async function fetchPlaidRestorePreview(client: MinteaClient, field: PlaidRestoreField,
  baseline: TransactionEditorSnapshot, signal?: RequestSignal): Promise<PlaidRestorePreview | null> {
  const reviewed = copyBaseline(baseline);
  const entry = reviewed.transaction;
  if (!canRestore(field, entry)) return null;
  const args = { p_transaction_id: entry.id, p_expected_updated_at: entry.updated_at };
  const request = field === 'date' ? client.rpc('preview_plaid_posted_date_restore', args) : client.rpc('preview_plaid_amount_restore', args);
  request.retry(false);
  if (signal) request.abortSignal(signal);
  const rows = unwrap<unknown>(await request);
  if (Array.isArray(rows) && rows.length === 0) return null;
  if (!Array.isArray(rows) || rows.length !== 1 || !record(rows[0])) throw new Error(invalidPreview);
  return parsePreview(field, rows[0], reviewed);
}

export async function restorePlaidField(client: MinteaClient, preview: PlaidRestorePreview): Promise<TransactionEditorSnapshot> {
  const baseline = copyBaseline(preview.baseline);
  const entry = baseline.transaction;
  if (!canRestore(preview.field, entry)) throw new Error(invalidPreview);
  // Recheck a caller-provided preview before sending either revision to the RPC.
  const reviewed = parsePreview(preview.field, {
    transaction_id: preview.transactionId, transaction_revision: preview.transactionRevision,
    observation_revision: preview.observationRevision, observed_at: preview.observedAt,
    ...(preview.field === 'date' ? { saved_date: preview.savedDate, bank_date: preview.bankDate }
      : { saved_amount_cents: preview.savedAmountCents, bank_amount_cents: preview.bankAmountCents, currency: preview.currency }),
  }, baseline);
  const args = {
    p_transaction_id: reviewed.transactionId, p_expected_updated_at: reviewed.transactionRevision,
    p_expected_observation_revision: reviewed.observationRevision,
  };
  const request = reviewed.field === 'date' ? client.rpc('restore_plaid_posted_date', args) : client.rpc('restore_plaid_amount', args);
  const result = await request.retry(false);
  if (result.error) unwrap<unknown>(result);
  const rows: unknown = result.data;
  if (!Array.isArray(rows) || rows.length !== 1 || !validSnapshot(rows[0])) throw new Error(uncertainRestore);
  const saved = rows[0];
  const advanced = revision(saved.transaction.updated_at);
  const expected = revision(entry.updated_at);
  const reviewedResult = {
    ...entry, updated_at: saved.transaction.updated_at,
    ...(reviewed.field === 'date' ? { date: reviewed.bankDate, date_overridden: false }
      : { amount_cents: reviewed.bankAmountCents, amount_overridden: false }),
  };
  const actual: Record<string, unknown> = saved.transaction;
  const matches = Object.entries(reviewedResult).every(([key, value]) => sameValue(value, actual[key]));
  // Automation can change independently of a transaction's revision. The
  // restored value, tags and transfer context still belong to the reviewed row.
  const contextMatches = sameTransactionTags(baseline.context.tag_ids, saved.context.tag_ids)
    && baseline.context.counterpart_updated_at === saved.context.counterpart_updated_at
    && baseline.context.manually_recorded_pair === saved.context.manually_recorded_pair;
  if (advanced === null || expected === null || advanced <= expected || !matches || !contextMatches) throw new Error(uncertainRestore);
  return saved;
}
