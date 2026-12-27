/**
 * Money handling. Every amount in Mintea is an integer number of minor units
 * ("cents"), so arithmetic is exact and no float ever touches a balance.
 */

/** An integer number of minor currency units. Never fractional. */
export type Cents = number;

export type FormatMoneyOptions = {
  currency?: string;
  locale?: string;
  /** Drop the decimal part — useful for chart axes and large summaries. */
  hideCents?: boolean;
  /** Explicit decimal places. Overrides `hideCents` when both are given. */
  fractionDigits?: number;
  /** Force a leading `+` on positive values. */
  signDisplay?: 'auto' | 'never' | 'always' | 'exceptZero';
};

const formatterCache = new Map<string, Intl.NumberFormat>();
const fractionFormatterCache = new Map<string, Intl.NumberFormat>();
// Above this amount, spacing between adjacent floating-point dollar values
// can exceed one cent even though the integer cents are still representable.
const EXACT_FRACTION_THRESHOLD = 2 ** 46 * 100;
const explicitPlus = new WeakSet<Intl.NumberFormat>();

// The iOS Hermes formatter can report signDisplay in resolvedOptions and
// still render positives unsigned. Probe the actual output once per instance.
function checkPositiveSign(formatter: Intl.NumberFormat, options: Intl.NumberFormatOptions, locale?: string) {
  if ((options.signDisplay === 'exceptZero' || options.signDisplay === 'always') &&
      formatter.format(1) === new Intl.NumberFormat(locale, { ...options, signDisplay: 'auto' }).format(1)) {
    explicitPlus.add(formatter);
  }
}

function getFormatter(
  locale: string,
  currency: string,
  fractionDigits: number,
  signDisplay: NonNullable<FormatMoneyOptions['signDisplay']>,
): Intl.NumberFormat {
  const key = `${locale}|${currency}|${fractionDigits}|${signDisplay}`;
  let formatter = formatterCache.get(key);

  if (!formatter) {
    const options: Intl.NumberFormatOptions = {
      style: 'currency', currency, minimumFractionDigits: fractionDigits,
      maximumFractionDigits: fractionDigits, signDisplay,
    };
    formatter = new Intl.NumberFormat(locale, options);
    checkPositiveSign(formatter, options, locale);
    formatterCache.set(key, formatter);
  }

  return formatter;
}

/** `-123456` → `-$1,234.56` */
export function formatMoney(
  cents: Cents,
  options: FormatMoneyOptions = {},
): string {
  const {
    currency = 'USD',
    locale = 'en-US',
    hideCents = false,
    fractionDigits = hideCents ? 0 : 2,
    signDisplay = 'auto',
  } = options;

  const formatter = getFormatter(locale, currency, fractionDigits, signDisplay);
  const roundsToZero = Math.abs(cents) < 50 / (10 ** fractionDigits);
  const amount = signDisplay === 'never' ? Math.abs(cents) : signDisplay === 'exceptZero' && roundsToZero ? 0 : cents;
  const prefix = explicitPlus.has(formatter) && (amount > 0 || (signDisplay === 'always' && Object.is(amount, 0))) ? '+' : '';
  if (fractionDigits === 2 && Number.isSafeInteger(amount) && Math.abs(amount) >= EXACT_FRACTION_THRESHOLD) {
    let fractionFormatter = fractionFormatterCache.get(locale);
    if (!fractionFormatter) {
      fractionFormatter = new Intl.NumberFormat(locale, { minimumIntegerDigits: 2, useGrouping: false });
      fractionFormatterCache.set(locale, fractionFormatter);
    }
    const whole = Number(BigInt(amount) / 100n);
    const fraction = fractionFormatter.format(Math.abs(amount % 100));
    // Some native runtimes have neither number formatToParts nor BigInt
    // input support. The last localized pair of zeroes is the fraction.
    const rendered = formatter.format(whole);
    const zeros = fractionFormatter.format(0);
    const offset = rendered.lastIndexOf(zeros);
    if (offset < 0) return 'Amount unavailable';
    return prefix + rendered.slice(0, offset) + fraction + rendered.slice(offset + zeros.length);
  }
  return prefix + formatter.format(amount / 100);
}

/** An en-US ledger or position total can exceed even the safe integer range. */
export function formatExactMoney(cents: number | bigint, currency: string, showSign = false): string {
  if (typeof cents === 'number' && !Number.isSafeInteger(cents)) return 'Amount unavailable';
  const code = currency.trim().toUpperCase();
  const valid = /^[A-Z]{3}$/.test(code);
  if (valid && Number.isSafeInteger(Number(cents))) {
    return formatMoney(Number(cents) || 0, { currency: code, signDisplay: showSign ? 'exceptZero' : 'auto' });
  }
  const value = BigInt(cents);
  const magnitude = value < 0n ? -value : value;
  const sign = value < 0n ? '-' : showSign && value > 0n ? '+' : '';
  const integer = String(magnitude / 100n).replace(/\B(?=(?:\d{3})+(?!\d))/g, ',');
  const digits = `${integer}.${String(magnitude % 100n).padStart(2, '0')}`;
  if (valid) {
    const template = getFormatter('en-US', code, 2, 'auto').format(0);
    if (template.includes('0.00')) return sign + template.replace('0.00', digits);
  }
  return `${sign}${digits} ${code}`.trim();
}

const changeFormatters = new Map<'percent' | 'decimal', Intl.NumberFormat>();

/** Two decimal places of precision with no plus or minus on rounded zero. */
export function formatSignedChange(value: number, style: 'percent' | 'decimal'): string {
  let formatter = changeFormatters.get(style);
  if (!formatter) {
    const options: Intl.NumberFormatOptions = { style, signDisplay: 'exceptZero', maximumFractionDigits: 2 };
    formatter = new Intl.NumberFormat(undefined, options);
    checkPositiveSign(formatter, options);
    changeFormatters.set(style, formatter);
  }
  const rounded = Math.abs(value) < (style === 'percent' ? 0.00005 : 0.005) ? 0 : value;
  return (explicitPlus.has(formatter) && rounded > 0 ? '+' : '') + formatter.format(rounded);
}

/**
 * Short form for axis labels and dense summaries: `$1.2K`, `-$3.4M`.
 * Falls back to the full format below $1,000.
 *
 * Built from the plain currency formatter rather than `notation: 'compact'`,
 * because compact notation is not reliably implemented in Hermes on device.
 */
export function formatMoneyCompact(
  cents: Cents,
  options: FormatMoneyOptions = {},
): string {
  const magnitude = Math.abs(cents);

  if (magnitude < 100_000) {
    return formatMoney(cents, { ...options, hideCents: true });
  }

  const units: Array<readonly [number, string]> = [
    [100_000_000_000, 'B'],
    [100_000_000, 'M'],
    [100_000, 'K'],
  ];

  for (const [threshold, suffix] of units) {
    // Promote amounts that would display as 1,000K or 1,000M.
    if (magnitude < threshold - threshold / 2000) continue;
    const digits = magnitude < 10 * threshold ? 1 : 0;
    // Round magnitudes first so positive and negative ties agree.
    const step = threshold / 10 ** digits;
    const rounded = Math.round(magnitude / step) * (digits ? 10 : 100) * Math.sign(cents);

    return `${formatMoney(rounded, {
      ...options,
      fractionDigits: digits,
    })}${suffix}`;
  }

  return formatMoney(cents, options);
}

/**
 * Parses user input into cents without going through a float.
 *
 * Accepts `1234.5`, `$1,234.56`, `-12.34`, `(12.34)` (accounting negative),
 * and bare `.5`. Invalid grouping, excess precision and unsafe cents are rejected.
 */
export function parseMoney(input: string): Cents | null {
  let value = input.trim();
  const accounting = value.startsWith('(') && value.endsWith(')');
  if (accounting) value = value.slice(1, -1).trim();

  // Consume the whole string. Stripping non-digits can turn "1e3" into $13
  // or two pasted amounts into one larger amount.
  const match = /^(?:([+-])?\$?|\$([+-]))(\d+|\d{1,3}(?:,\d{3})+)?(?:\.(\d{0,2}))?$/.exec(value);
  if (!match || !(match[3] || match[4])) return null;
  const sign = match[1] ?? match[2];
  if (accounting && sign) return null;
  const major = (match[3] ?? '0').replaceAll(',', '');
  const minor = (match[4] ?? '').padEnd(2, '0');
  const magnitude = Number(major + minor);
  if (!Number.isSafeInteger(magnitude)) return null;
  return magnitude && (accounting || sign === '-') ? -magnitude : magnitude;
}

/** Sum that stays in integer space. */
export function sumCents(values: Iterable<Cents>): Cents {
  let total = 0;
  for (const value of values) total += value;
  return total;
}

/**
 * Splits an amount into `count` parts that add back up to exactly the original,
 * distributing the remainder one cent at a time. Used when splitting a
 * transaction evenly.
 */
export function divideCents(total: Cents, count: number): Cents[] {
  if (count <= 0) return [];

  const sign = total < 0 ? -1 : 1;
  const magnitude = Math.abs(total);
  const base = Math.floor(magnitude / count);
  const remainder = magnitude - base * count;

  return Array.from({ length: count }, (_, index) =>
    sign * (base + (index < remainder ? 1 : 0)),
  );
}

/** Transactions are negative when money leaves the account. */
export const isExpense = (cents: Cents): boolean => cents < 0;
export const isIncome = (cents: Cents): boolean => cents > 0;

/** Display magnitude — the UI shows "$42.00" with the sign conveyed by colour. */
export const absCents = (cents: Cents): Cents => Math.abs(cents);
