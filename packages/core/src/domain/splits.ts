import type { CategoryType, TransactionRow } from '../types/database';

type SplitVersion = Pick<TransactionRow, 'id' | 'updated_at'>;

export function sameSplitRevision(
  reviewed: { parent: SplitVersion; children: SplitVersion[] },
  parent: SplitVersion, children: SplitVersion[],
): boolean {
  if (reviewed.parent.id !== parent.id || reviewed.parent.updated_at !== parent.updated_at
    || reviewed.children.length !== children.length) return false;
  const versions = new Map(children.map(({ id, updated_at }) => [id, updated_at]));
  return reviewed.children.every(({ id, updated_at }) => versions.get(id) === updated_at);
}

/** A decimal input with up to two places, expressed directly in hundredths. */
export function parseSplitHundredths(input: string): number | null {
  const match = /^(-?)(\d*)(?:\.(\d{0,2}))?$/.exec(input.trim());
  if (!match || !(match[2] || match[3])) return null;
  const magnitude = BigInt(match[2] || '0') * 100n + BigInt((match[3] ?? '').padEnd(2, '0'));
  const amount = Number(magnitude) * (match[1] === '-' ? -1 : 1);
  return Number.isSafeInteger(amount) ? amount : null;
}

/** Distribute integer units by largest remainder, breaking ties in row order. */
export function allocateSplitCents(total: number, weights: number[]): number[] {
  if (!Number.isSafeInteger(total) || weights.some((weight) => !Number.isSafeInteger(weight) || weight < 0)) {
    throw new Error('Split amounts and weights must be whole numbers.');
  }
  const weightTotal = weights.reduce((sum, weight) => sum + BigInt(weight), 0n);
  if (weightTotal === 0n) throw new Error('Assign at least one share.');

  const magnitude = BigInt(Math.abs(total));
  const quotas = weights.map((weight, index) => {
    const numerator = magnitude * BigInt(weight);
    return { index, whole: numerator / weightTotal, remainder: numerator % weightTotal };
  });
  const left = Number(magnitude - quotas.reduce((sum, quota) => sum + quota.whole, 0n));
  const byRemainder = [...quotas].sort((a, b) =>
    a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1,
  );
  for (const quota of byRemainder.slice(0, left)) quota.whole += 1n;
  return quotas.map(({ whole }) => whole === 0n ? 0 : Math.sign(total) * Number(whole));
}

export const MAX_RECEIPT_ITEMS = 100;

export function canCalculateReceiptItems(parent: Pick<TransactionRow,
  'amount_cents' | 'parent_id' | 'has_splits' | 'is_pending' | 'is_hidden' | 'deleted_at' | 'transfer_pair_id' | 'plaid_category'
>, categoryType: CategoryType | null): boolean {
  const plaid = parent.plaid_category;
  const providerTransfer = plaid && typeof plaid === 'object' && !Array.isArray(plaid) &&
    (plaid.primary === 'TRANSFER_IN' || plaid.primary === 'TRANSFER_OUT');
  return Number.isSafeInteger(parent.amount_cents) && parent.amount_cents <= -2 &&
    !parent.parent_id && !parent.has_splits && !parent.is_pending && !parent.is_hidden && !parent.deleted_at &&
    !parent.transfer_pair_id && !providerTransfer && (categoryType === null || categoryType === 'expense');
}

/** The decimal key on a phone can be either a period or a comma. */
export function parseReceiptItemAmount(value: string): number | null {
  const cents = parseSplitHundredths(value.replace(',', '.'));
  return cents !== null && cents > 0 ? cents : null;
}

export const MAX_RECEIPT_PASTE_CHARS = 16_000;
export const MAX_RECEIPT_PASTE_LINES = 150;
export type ReceiptPasteExclusion = 'total' | 'tax' | 'discount' | 'payment' | 'adjustment' | 'unclear' | 'currency';
export type ReceiptPasteCandidate = { line: number; name: string; price: string; confirmSymbol: boolean };
export type ReceiptPasteResult = {
  items: ReceiptPasteCandidate[];
  excluded: { line: number; text: string; reason: ReceiptPasteExclusion }[];
  printedTotal: { cents: number; confirmSymbol: boolean } | null;
  overflow: boolean;
};

const trailingReceiptAmount = /(?:^|[\s|])(?:(?<prefix>[A-Z]{0,3}\p{Sc}|[A-Za-z]{3})\s*)?(?<amount>[+−-]?\d[\d.,'’\u00a0\u202f]*)\s*(?<suffix>[A-Z]{0,3}\p{Sc}|[A-Za-z]{3})?$/u;
const receiptTotalLabel = /^(?:grand total|order total|receipt total|total due|amount due|balance due|total payable|total amount|total|montant total|gesamtbetrag|importe total)$/i;

// Apple Vision can return a Cyrillic Te in an otherwise Latin "Tax".
// Fold visual lookalikes only for the small list of metadata labels. Keep
// every price, product name, currency marker and original line untouched.
const receiptLabelLetters: Record<string, string> = {
  '\u0422': 'T', '\u03A4': 'T', '\u0442': 't', '\u03C4': 't',
  '\u0410': 'A', '\u0391': 'A', '\u0430': 'a',
  '\u0425': 'X', '\u03A7': 'X', '\u0445': 'x', '\u03C7': 'x',
  '\u041E': 'O', '\u039F': 'O', '\u043E': 'o', '\u03BF': 'o',
  '\u0421': 'C', '\u0441': 'c', '\u0415': 'E', '\u0395': 'E', '\u0435': 'e',
};
function receiptMetadataLabel(label: string) {
  return label.normalize('NFKC').replace(/[^\x00-\x7F]/gu, (letter) => receiptLabelLetters[letter] ?? letter);
}

function receiptLineKind(label: string): ReceiptPasteExclusion | null {
  if (/\b(?:discounts?|coupons?|rebates?|savings|promo|remise|descuento|rabatt)\b/i.test(label)) return 'discount';
  if (/^(?:total\s+)?(?:sales\s+tax|tax|vat|gst|hst|pst|qst|tva|mwst|iva|ust|btw)\b/i.test(label)) return 'tax';
  if (receiptTotalLabel.test(label) || /^(?:sub[ -]?total|items? total|total\s+\(?(?:before|after|with|without|incl|excl))\b/i.test(label)) return 'total';
  if (/^(?:cash|change|card|credit|debit|visa|mastercard|amex|payment|tender|paid|amount paid|total paid|authorization|balance|receipt|invoice|date|time)\b|^order\s*#/i.test(label)) return 'payment';
  if (/^(?:tip|gratuity|service charge|service fee|rounding|delivery fee|shipping fee)\b/i.test(label)) return 'adjustment';
  return null;
}

function normalizeReceiptPrice(value: string): string | null {
  const price = value.replace(/^−/, '-').replace(/^\+/, '');
  if (/^-?\d+(?:[.,]\d{1,2})?$/.test(price)) return price.replace(',', '.');
  if (/^-?\d{1,3}(?:,\d{3})+\.\d{1,2}$/.test(price)) return price.replaceAll(',', '');
  if (/^-?\d{1,3}(?:\.\d{3})+,\d{1,2}$/.test(price)) return price.replaceAll('.', '').replace(',', '.');
  if (/^-?\d{1,3}(?:['’\u00a0\u202f]\d{3})+[.,]\d{1,2}$/.test(price)) {
    return price.replace(/['’\u00a0\u202f]/g, '').replace(',', '.');
  }
  return null;
}

function receiptCurrencyLabel(currency: string, display: 'name' | 'symbol' | 'narrowSymbol'): string {
  try {
    const formatter = new Intl.NumberFormat('en-US', { style: 'currency', currency, currencyDisplay: display });
    if (typeof formatter.formatToParts === 'function') {
      return formatter.formatToParts(2).find((part) => part.type === 'currency')?.value ?? currency;
    }
    // Hermes on iOS can supply the formatted amount without the parts API.
    return formatter.format(2).replace(/2(?:\.0+)?/, '').trim() || currency;
  } catch {
    return currency;
  }
}

/** Read only clearly delimited trailing prices. Exclusions are evidence, not allocations. */
export function readReceiptPaste(input: string, currency: string): ReceiptPasteResult {
  const result: ReceiptPasteResult = { items: [], excluded: [], printedTotal: null, overflow: false };
  const lines = input.length <= MAX_RECEIPT_PASTE_CHARS ? input.split(/\r\n?|\n/) : [];
  if (!lines.length || lines.length > MAX_RECEIPT_PASTE_LINES) return { ...result, overflow: true };

  const code = currency.toUpperCase();
  const symbol = receiptCurrencyLabel(code, 'symbol');
  const narrowSymbol = receiptCurrencyLabel(code, 'narrowSymbol');
  const codes = new Map<string, boolean>([[code, true]]);
  function isCurrencyCode(marker: string) {
    if (!/^(?:[A-Z]{3}|[a-z]{3})$/.test(marker)) return false;
    const normalized = marker.toUpperCase();
    if (!codes.has(normalized)) codes.set(normalized, receiptCurrencyLabel(normalized, 'name') !== normalized);
    return codes.get(normalized)!;
  }
  function isMatchingSymbol(marker: string) {
    return /\p{Sc}/u.test(marker) && (marker === symbol || marker === narrowSymbol || (marker === 'US$' && code === 'USD'));
  }

  const totals: NonNullable<ReceiptPasteResult['printedTotal']>[] = [];
  for (const [index, raw] of lines.entries()) {
    const line = index + 1;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (trimmed.length > 240) {
      result.excluded.push({ line, text: trimmed, reason: 'unclear' });
      continue;
    }
    const match = trailingReceiptAmount.exec(trimmed);
    const before = match ? trimmed.slice(0, match.index) : trimmed;
    const { prefix = '', amount = '', suffix = '' } = match?.groups ?? {};
    // A capitalized item name such as TEA is a label, even before a price.
    const prefixIsMarker = Boolean(prefix && (/\p{Sc}/u.test(prefix) || isCurrencyCode(prefix)));
    const markers = [prefixIsMarker ? prefix : '', suffix].filter(Boolean);
    let label = [before.trim().replace(/[|:]$/, '').trim(), prefixIsMarker ? '' : prefix].filter(Boolean).join(' ');
    const adjacentCode = /\s([A-Za-z]{3})$/.exec(label)?.[1];
    if (markers.length && adjacentCode && isCurrencyCode(adjacentCode)) {
      markers.push(adjacentCode);
      label = label.slice(0, -(adjacentCode.length + 1)).trimEnd();
    }
    const metadataLabel = receiptMetadataLabel(label);
    const reason = receiptLineKind(metadataLabel);
    const wrongCurrency = markers.some((marker) => marker.toUpperCase() !== code && !isMatchingSymbol(marker));
    const confirmSymbol = markers.some(isMatchingSymbol) && !markers.some((marker) => marker.toUpperCase() === code);
    const normalized = normalizeReceiptPrice(amount);
    const cents = normalized === null ? null : parseReceiptItemAmount(normalized);

    if (reason) {
      result.excluded.push({ line, text: trimmed, reason });
      if (receiptTotalLabel.test(metadataLabel) && cents !== null && !wrongCurrency && (markers.length || /[.,]\d{2}$/.test(amount))) {
        totals.push({ cents, confirmSymbol });
      }
      continue;
    }

    if (wrongCurrency) {
      result.excluded.push({ line, text: trimmed, reason: 'currency' });
      continue;
    }

    const barePrice = /[.,]\d{2}$/.test(amount) || /[|\t]\s*$/.test(before + (match?.[0][0] ?? ''));
    const multiplePricesOrQuantity = /\d+[.,]\d{1,3}(?!\d|(?:ml|kg|lb|oz|g)\b|%)|\s+\d+$|\b(?:qty|unit price)\b|^\d+\s*[×x]|\d\s*[×x]\s|(?:^|\s)[×x]\s*\d+(?:$|\s)|\s@\s/i.test(label);
    if (!label || label.length > 160 || !/\p{L}/u.test(label) || normalized === null || cents === null ||
      (!markers.length && !barePrice) || multiplePricesOrQuantity) {
      result.excluded.push({ line, text: trimmed, reason: 'unclear' });
      continue;
    }
    result.items.push({ line, name: label, price: normalized, confirmSymbol });
  }
  return {
    ...result,
    printedTotal: totals.length === 1 ? totals[0]! : null,
  };
}

type ReceiptItem = { amountCents: number; categoryId: string | null };

/** Spread the difference from the posted purchase total over the entered item prices. */
export function calculateReceiptItemSplit(postedCents: number, items: readonly ReceiptItem[]) {
  if (!Number.isSafeInteger(postedCents) || postedCents > -2 || items.length < 2 || items.length > MAX_RECEIPT_ITEMS ||
    items.some(({ amountCents }) => !Number.isSafeInteger(amountCents) || amountCents <= 0)) return null;

  const subtotal = items.reduce((sum, item) => sum + BigInt(item.amountCents), 0n);
  if (subtotal > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  const adjustmentCents = -postedCents - Number(subtotal);
  const adjustments = allocateSplitCents(adjustmentCents, items.map(({ amountCents }) => amountCents));
  const amountsByCategory = new Map<string | null, number>();
  const allocated = items.map((item, index) => {
    const adjustmentCents = adjustments[index]!;
    const totalCents = item.amountCents + adjustmentCents;
    if (totalCents) amountsByCategory.set(item.categoryId, (amountsByCategory.get(item.categoryId) ?? 0) + totalCents);
    return { ...item, adjustmentCents, totalCents };
  });
  const parts = Array.from(amountsByCategory, ([categoryId, cents]) => ({ categoryId, amountCents: -cents }));
  return { subtotalCents: Number(subtotal), adjustmentCents, allocated, parts };
}
