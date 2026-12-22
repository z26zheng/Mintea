import { decimalKeyboardAmount } from './formKeyboard';

/** Six types form two asset/debt rows on a roomy form. Use the actual card
 * width, since the desktop contribution panel and native insets take space. */
export function accountTypeColumns(width: number, fontScale: number): 1 | 2 | 3 {
  const usable = width / Math.max(1, fontScale);
  return usable >= 392 ? 3 : usable >= 236 ? 2 : 1;
}

/** Normalize native keyboard input while retaining the existing web balance syntax. */
export function normalizeOpeningBalance(value: string, platform = 'web', locale?: string): string {
  const amount = value.trim().replace(/^−/, '-');
  if (platform !== 'web') return decimalKeyboardAmount(amount, platform, locale) ?? '';
  return /^-?\d*,\d{1,2}$/.test(amount) ? amount.replace(',', '.') : amount;
}
