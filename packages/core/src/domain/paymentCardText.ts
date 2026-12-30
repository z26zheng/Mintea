// The same pure detector runs in the app and in the standalone Edge package.
import { hasPaymentCardNumber, maskPaymentCardLabel } from '../../../../supabase/functions/_shared/paymentCardNumber.mjs';

export { hasPaymentCardNumber, maskPaymentCardLabel };

export function rejectPaymentCardText(...fields: (string | null | undefined)[]): void {
  if (fields.some(field => field != null && hasPaymentCardNumber(field))) {
    throw Object.assign(new Error('Remove any full payment card numbers before saving.'), { code: '22023' });
  }
}

export function statementRowHasPaymentCardNumber(row: {
  description: string;
  originalDescription?: string | null;
}): boolean {
  return hasPaymentCardNumber(row.description) ||
    (row.originalDescription != null && hasPaymentCardNumber(row.originalDescription));
}
