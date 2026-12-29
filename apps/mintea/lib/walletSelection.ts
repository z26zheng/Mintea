export const MAX_WALLET_SELECTION = 100;

export type WalletRow = {
  label: string;
  cents: number;
  direction: 'debit' | 'credit';
  postingDay: string;
  transactionDay: string;
};

type WalletSelectionStatus = 'cancelled' | 'unavailable' | 'too_many' | 'mixed_accounts' | 'failed';

export type WalletSelection = { status: WalletSelectionStatus } | {
  status: 'selected';
  rows: WalletRow[];
  pending: number;
  unsupported: number;
  debitCents: bigint;
  creditCents: bigint;
};

function hasFields(value: unknown, fields: readonly string[]): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) &&
    Object.keys(value).length === fields.length && fields.every((field) => Object.hasOwn(value, field));
}

function isCalendarDay(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return false;
  const day = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === value;
}

function isExcludedCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= MAX_WALLET_SELECTION;
}

function isLabel(value: unknown): value is string {
  // Native limits the Unicode scalar count while preserving grapheme boundaries.
  return typeof value === 'string' && value.length > 0 && value.length <= 160 && value.trim() === value &&
    !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value) && Array.from(value).length <= 80;
}

function readRow(value: unknown, today: string): WalletRow | null {
  if (!hasFields(value, ['label', 'cents', 'direction', 'postingDay', 'transactionDay'])) return null;
  const { label, cents, direction, postingDay, transactionDay } = value;
  if (!isLabel(label) || typeof cents !== 'number' || !Number.isSafeInteger(cents) || cents <= 0 ||
      (direction !== 'debit' && direction !== 'credit') || !isCalendarDay(postingDay) || !isCalendarDay(transactionDay) ||
      postingDay > today || transactionDay > today) return null;
  return { label, cents, direction, postingDay, transactionDay };
}

function compareDaysDescending(left: string, right: string): number {
  return left === right ? 0 : left > right ? -1 : 1;
}

/** Validates the minimized native response against today's day in the requested zone. */
export function normalizeWalletSelection(value: unknown, today: string): WalletSelection {
  const failed = { status: 'failed' } as const;
  if (hasFields(value, ['status'])) {
    const { status } = value;
    if (status === 'cancelled' || status === 'unavailable' || status === 'too_many' || status === 'mixed_accounts') {
      return { status };
    }
    return failed;
  }
  if (!hasFields(value, ['status', 'rows', 'pending', 'unsupported']) || value.status !== 'selected' || !isCalendarDay(today)) return failed;
  const { rows: rawRows, pending, unsupported } = value;
  if (!Array.isArray(rawRows) || !isExcludedCount(pending) || !isExcludedCount(unsupported)) return failed;
  const total = rawRows.length + pending + unsupported;
  if (total === 0 || total > MAX_WALLET_SELECTION) return failed;

  const rows: WalletRow[] = [];
  let debitCents = 0n;
  let creditCents = 0n;
  for (const rawRow of rawRows) {
    const row = readRow(rawRow, today);
    if (!row) return failed;
    rows.push(row);
    if (row.direction === 'debit') debitCents += BigInt(row.cents);
    else creditCents += BigInt(row.cents);
  }
  rows.sort((left, right) => compareDaysDescending(left.postingDay, right.postingDay) ||
    compareDaysDescending(left.transactionDay, right.transactionDay));
  return { status: 'selected', rows, pending, unsupported, debitCents, creditCents };
}
