import { formatExactMoney } from '@mintea/core/domain/money';
import type { LedgerBulkOperation, TransactionView } from '@mintea/core';
import type { ActivityScope } from '../lib/recordedActivityOutcome';

/** A saved category ID is evidence of a choice even while its label is unavailable. */
export function transactionCategoryLabel(id: string | null, name?: string | null, loading = false) {
  if (!id) return 'Uncategorized';
  return name?.trim() || (loading ? 'Loading category…' : 'Category unavailable');
}

export function transactionDisplayName(transaction: Pick<TransactionView, 'merchant' | 'description'>): string {
  return transaction.merchant?.name || transaction.description;
}

export function formatTransactionAmount(cents: number | bigint, currency: string, signed = true): string {
  return formatExactMoney(cents, currency, signed);
}

// Recognize the currency marks used by the ledger's en-US formatter.
// A bare $, £, ¥ or ₩ can refer to more than one currency when pasted.
const DISPLAYED_CURRENCIES = new Map([
  ['A$', 'AUD'], ['CA$', 'CAD'], ['CN¥', 'CNY'], ['EC$', 'XCD'], ['HK$', 'HKD'],
  ['MX$', 'MXN'], ['NT$', 'TWD'], ['NZ$', 'NZD'], ['R$', 'BRL'], ['US$', 'USD'],
  ['€', 'EUR'], ['₪', 'ILS'], ['₹', 'INR'], ['₱', 'PHP'], ['₫', 'VND'],
  ['FCFA', 'XAF'], ['F CFA', 'XOF'], ['CFPF', 'XPF'], ['CG.', 'XCG'],
]);

export function displayedAmountParts(value: string) {
  const match = /^([+\-−]?)(?:(\p{Sc}|[A-Za-z]{1,3}\p{Sc}|(?:[A-Za-z]{3}|FCFA|F\sCFA|CFPF|Cg\.)(?=\s))\s*([+\-−]?))?([\d.,]*\d)(?:\s+([A-Za-z]{3}))?$/iu.exec(value.trim());
  if (!match) return null;
  const [, leading, prefix, inner, amount, suffix] = match;
  if ((prefix && suffix) || (leading && inner)) return null;
  const marker = (prefix ?? suffix ?? '').toUpperCase().replace(/\s/g, ' ');
  const currency = DISPLAYED_CURRENCIES.get(marker) ?? (/^[A-Z]{3}$/.test(marker) ? marker : undefined);
  if (marker && !currency && !['$', '£', '¥', '₩'].includes(marker)) return null;
  return { amount: amount!, sign: leading || inner, marked: Boolean(marker), currency };
}

type LedgerAmount = { currency: string; amount_cents: number; is_pending: boolean };
type LedgerEntry = LedgerAmount & { date: string };
type LedgerTotal = { currency: string; pending: boolean; cents: bigint | null };

function addLedgerAmount(totals: Map<string, LedgerTotal>, entry: LedgerAmount) {
  const code = entry.currency.trim().toUpperCase();
  const currency = /^[A-Z]{3}$/.test(code) ? code : '';
  const key = `${currency}:${entry.is_pending}`;
  const total = totals.get(key) ?? { currency, pending: entry.is_pending, cents: 0n };
  total.cents = !currency || total.cents === null || !Number.isSafeInteger(entry.amount_cents)
    ? null : total.cents + BigInt(entry.amount_cents);
  totals.set(key, total);
}

/** Use the unique, consistent ledger entries that actually matched the filters. */
export function ledgerResultSummary(entries: readonly LedgerAmount[]) {
  const totals = new Map<string, LedgerTotal>();
  for (const entry of entries) {
    addLedgerAmount(totals, entry);
  }
  return {
    count: entries.length,
    totals: [...totals.values()].sort((a, b) => Number(a.pending) - Number(b.pending) || a.currency.localeCompare(b.currency)),
  };
}

/** Use the rows that actually matched the ledger filters, including selected split allocations.
 * A page may end in the middle of a day. Never offer a partial amount as its total. */
export function ledgerDaySections<T extends LedgerEntry>(entries: readonly T[], hasNextPage: boolean) {
  const days: { date: string; data: T[]; totals: LedgerTotal[] }[] = [];
  let totals = new Map<string, LedgerTotal>();
  for (const entry of entries) {
    let day = days.at(-1);
    if (!day || day.date !== entry.date) {
      if (day) day.totals = [...totals.values()];
      totals = new Map();
      day = { date: entry.date, data: [], totals: [] };
      days.push(day);
    }
    day.data.push(entry);
    addLedgerAmount(totals, entry);
  }
  const last = days.at(-1);
  if (last && !hasNextPage) last.totals = [...totals.values()];
  for (const day of days) {
    day.totals.sort((a, b) => a.currency.localeCompare(b.currency) || Number(a.pending) - Number(b.pending));
  }
  return days;
}

export type LedgerAmountRange = { min: string; max: string; currency?: string };

export function parseLedgerAmountRange({ min, max }: LedgerAmountRange, parseAmount: (input: string) => number | null) {
  const minimum = parseAmount(min);
  const maximum = parseAmount(max);
  const invalid = (input: string, value: number | null) => Boolean(input.trim()) && (value === null || value < 0 || input.trim().startsWith('-'));
  const minInvalid = invalid(min, minimum);
  const maxInvalid = invalid(max, maximum);
  const reversed = !minInvalid && !maxInvalid && minimum !== null && maximum !== null && minimum > maximum;
  return { minimum, maximum, minInvalid, maxInvalid, reversed };
}

export function formatLedgerBound(cents: number, grouped = true): string {
  const amount = BigInt(cents);
  const whole = amount / 100n;
  const remainder = amount % 100n;
  const integer = grouped ? Number(whole).toLocaleString('en-US') : String(whole);
  return remainder === 0n ? integer : `${integer}.${String(remainder).padStart(2, '0')}`;
}

/** Anchored filters need a new trigger position after the layout changes. */
export function ledgerFilterAfterLayoutChange<Filter extends string>(
  open: Filter | null, previousDesktop: boolean, desktop: boolean,
): Filter | null {
  return previousDesktop === desktop || open === 'period' || open === 'amount' ? open : null;
}

export function ledgerOfflineMessage(online: boolean, paused: boolean, hasRows: boolean): string | null {
  if (online && !paused) return null;
  return hasRows ? 'Showing previously loaded transactions. Reconnect to refresh or make changes.'
    : 'Reconnect to load transactions.';
}

/** Use the space left inside the navigation shell and account for larger text. */
export function activityLayout(contentWidth: number, fontScale: number) {
  const scale = Math.max(1, fontScale);
  const readableWidth = contentWidth / scale;
  const stackSearchControls = readableWidth < 480;
  return {
    // Keep a usable search field beside two controls even with large text.
    phoneToolbar: contentWidth >= 280 && contentWidth < 480 && scale <= 2.5,
    shortPhoneActions: readableWidth < 320,
    labelPhoneFilters: readableWidth >= 300,
    showControlLabels: readableWidth >= 660,
    stackSearchControls,
    showCompactControlLabels: stackSearchControls && readableWidth >= 320,
    showAddLabel: readableWidth >= 480,
    showFullScopeLabels: readableWidth >= 420,
    wrapFamilyScopes: readableWidth < 320,
    // Leave a full category icon on standard phones. Narrow layouts and
    // large accessibility text need that space for the merchant and amount.
    compactRows: readableWidth < 368,
    showColumns: readableWidth >= 820,
    inlineScopes: readableWidth >= 1100,
  };
}

export const ledgerColumnWidths = {
  category: '18%',
  account: '18%',
  amount: '20%',
} as const;

export type ActivityUndoToken =
  | { kind: 'ledger'; action: LedgerBulkOperation['action']; undoId: string }
  | { kind: 'merchant'; undoId: string };

export type ActivityUndo = { workspace: string; scope: ActivityScope; token: ActivityUndoToken; message: string };

/** A server response consumes only the Undo it attempted. */
export function clearHandledActivityUndo(current: ActivityUndo | null, workspace: string, undoId: string) {
  return current?.workspace === workspace && current.token.undoId === undoId ? null : current;
}
