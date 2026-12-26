import { decimalFormAmount } from './formKeyboard';

/** Six types form two asset/debt rows on a roomy form. Use the actual card
 * width, since the desktop contribution panel and native insets take space. */
export function accountTypeColumns(width: number, fontScale: number): 1 | 2 | 3 {
  const usable = width / Math.max(1, fontScale);
  return usable >= 392 ? 3 : usable >= 236 ? 2 : 1;
}

/** Accept the minus sign used by formatted balances on all keyboards. */
export function normalizeOpeningBalance(value: string, locale?: string): string {
  return decimalFormAmount(value.trim().replace(/^−/, '-'), locale) ?? '';
}
