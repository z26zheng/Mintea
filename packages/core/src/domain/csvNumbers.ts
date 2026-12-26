import type { CsvAmountFormat } from './csvImport';

export type CsvNumberSample = { raw: string; line: number; field: string };
export type CsvNumberChoice = CsvNumberSample & { point: string; comma: string };

// These files contain bare balances, positions and prices, without currency
// symbols. Validate grouping before normalization, then let the caller enforce
// its precision, sign and range. No rounding or floating point conversion.
export function csvDecimal(raw: string, format: CsvAmountFormat): string | null {
  const text = raw.trim().replace(/^−/, '-');
  if (!text || text.length > 32) return null;
  const comma = format === 'decimal-comma';
  const parts = text.match(comma
    ? /^(-?)([1-9]\d{0,2}(?:\.\d{3})+|\d*)(?:,(\d*))?$/
    : /^(-?)([1-9]\d{0,2}(?:,\d{3})+|\d*)(?:\.(\d*))?$/);
  if (!parts || !(parts[2] || parts[3])) return null;
  const whole = parts[2]!.replaceAll(comma ? '.' : ',', '') || '0';
  const fraction = (parts[3] ?? '').replace(/0+$/, '');
  return parts[1] + whole + (fraction ? '.' + fraction : '');
}

/** One convention per file. A single ambiguous cell must be confirmed even
 * when another column or an inactive zero appears to suggest a convention. */
export function csvNumberFormat(samples: readonly CsvNumberSample[]): {
  choice: CsvNumberChoice | null;
  detected: CsvAmountFormat;
} {
  let choice: CsvNumberChoice | null = null;
  let detected: CsvAmountFormat | null = null;
  for (const sample of samples) {
    const point = csvDecimal(sample.raw, 'decimal-point');
    const comma = csvDecimal(sample.raw, 'decimal-comma');
    if (point === comma) continue;
    if (point !== null && comma !== null) {
      choice = { ...sample, raw: sample.raw.trim(), point, comma };
      break;
    }
    // A second convention will fail the selected parser on its own row.
    detected ??= point !== null ? 'decimal-point' : 'decimal-comma';
  }
  return { choice, detected: detected ?? 'decimal-point' };
}
