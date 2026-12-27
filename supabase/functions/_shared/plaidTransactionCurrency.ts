/** Missing transaction currency inherits the linked account's denomination. */
export function plaidTransactionCurrency(
  iso: string | null | undefined,
  unofficial: string | null | undefined,
  accountCurrency: string | null | undefined,
): string | null {
  const currency = (iso ?? unofficial ?? accountCurrency)?.trim().toUpperCase();
  return currency && /^[A-Z]{3}$/.test(currency) ? currency : null;
}
