import type { PlaidAccount } from './plaid.ts';
import { hasPaymentCardNumber, maskPaymentCardLabel } from './paymentCardNumber.mjs';

/** Setup and later discovery use stable provider IDs. Only change display
 * fields. Never treat an unexpected full number as a safe bank suffix. */
export function plaidAccountLabels(account: Pick<PlaidAccount, 'name' | 'official_name' | 'mask' | 'subtype'>) {
  return {
    name: maskPaymentCardLabel(account.name),
    official_name: account.official_name === null ? null : maskPaymentCardLabel(account.official_name),
    mask: account.mask && hasPaymentCardNumber(account.mask) ? null : account.mask,
    subtype: account.subtype && hasPaymentCardNumber(account.subtype) ? null : account.subtype,
  };
}
