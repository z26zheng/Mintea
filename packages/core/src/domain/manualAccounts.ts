import type { AccountRow } from '../types/database';

// Match is_manual_account_currency in the account migration. The money
// formatter and entry fields represent two decimal minor units.
const TWO_DECIMAL_CURRENCIES = new Set(
  'AED AMD ANG AOA ARS AUD AWG AZN BAM BBD BDT BGN BMD BND BOB BRL BSD BTN BWP BYN BZD CAD CDF CHF CNY CRC CUC CUP CVE CZK DKK DOP DZD EGP ERN ETB EUR FJD FKP GBP GEL GHS GIP GMD GTQ GYD HKD HNL HRK HTG ILS INR JMD KES KGS KHR KYD KZT LKR LRD LSL MAD MDL MKD MNT MOP MRU MUR MVR MWK MXN MYR MZN NAD NGN NIO NOK NPR NZD PAB PEN PGK PHP PLN QAR RON RSD RUB SAR SBD SCR SDG SEK SGD SHP SLE SRD SSP STN SVC SZL THB TJS TMT TOP TRY TTD TWD TZS UAH USD UYU UZS VES WST XCD XCG ZAR ZMW ZWG ZWL'.split(' '),
);

export const MANUAL_ACCOUNT_CURRENCIES = Object.freeze([...TWO_DECIMAL_CURRENCIES]);

export function isManualAccountCurrency(currency: string): boolean {
  return TWO_DECIMAL_CURRENCIES.has(currency);
}

export function canReviewManualActivityBalance(account: AccountRow | undefined, viewerId: string | undefined): account is AccountRow {
  return Boolean(account && account.owner_user_id === viewerId && account.is_manual && !account.plaid_item_id &&
    !account.plaid_account_id && account.type !== 'real_estate' && Number.isSafeInteger(account.current_balance_cents) &&
    isManualAccountCurrency(account.currency));
}

export function canConfirmManualAccountBalance(account: AccountRow, viewerId: string): boolean {
  const supportedType = (account.type === 'depository' && account.is_asset) || (account.type === 'credit' && !account.is_asset);
  return account.owner_user_id === viewerId && account.is_manual && supportedType &&
    !account.plaid_item_id && !account.plaid_account_id && !account.is_hidden && !account.deleted_at && !account.merged_into_account_id &&
    Number.isSafeInteger(account.current_balance_cents) && isManualAccountCurrency(account.currency);
}

type ActivitySetup = 'empty' | 'property' | 'hidden' | 'currency';

export const ACTIVITY_SETUP_HELP: Record<ActivitySetup, string> = {
  empty: 'Add a cash, checking or card account to start recording transactions.',
  property: 'Properties track value over time. Add a cash, checking or card account for transactions.',
  hidden: 'In Accounts, choose Hidden to review hidden accounts. Unhide one you own or add an account for transactions.',
  currency: 'Transaction entry supports currencies with two decimal places. Add an account in a supported currency.',
};

/** Match the manual capture contract. A connected or shared account can
 * receive purchases and deposits. Transfers have stricter ownership rules.
 * A stale household or private account is never evidence of an empty setup. */
export function manualActivityAccounts(accounts: readonly AccountRow[], householdId: string, viewerId: string) {
  const active = accounts.filter((row) => !row.deleted_at && !row.merged_into_account_id);
  if (!householdId || !viewerId || active.some((row) => row.household_id !== householdId ||
      (row.owner_user_id !== viewerId && row.visibility !== 'family'))) {
    return { eligible: [], setup: null, scopeChanged: true };
  }
  const ledgers = active.filter((row) => row.type !== 'real_estate');
  const supported = ledgers.filter((row) => isManualAccountCurrency(row.currency));
  const eligible = supported.filter((row) => !row.is_hidden);
  const setup: ActivitySetup | null = eligible.length ? null
    : supported.length ? 'hidden' : ledgers.length ? 'currency' : active.length ? 'property' : 'empty';
  return { eligible, setup, scopeChanged: false };
}

/** An entered balance has at most two decimals and may be negative for credit or overdraft. */
export function parseManualAccountAmount(value: string): number | null {
  const match = /^(-?)(\d+|\d{1,3}(?:,\d{3})+)?(?:\.(\d{0,2}))?$/.exec(value.trim());
  if (!match || !(match[2] || match[3])) return null;
  const whole = BigInt((match[2] ?? '0').replaceAll(',', ''));
  const cents = Number(whole * 100n + BigInt((match[3] ?? '').padEnd(2, '0')));
  if (!Number.isSafeInteger(cents)) return null;
  return match[1] === '-' && cents !== 0 ? -cents : cents;
}

/** Positive inputs mean an asset balance or what the borrower owes. */
export function manualAccountContribution(enteredCents: number, isAsset: boolean): number {
  if (!Number.isSafeInteger(enteredCents)) throw new Error('Enter a valid whole-cent balance.');
  return isAsset || enteredCents === 0 ? enteredCents : -enteredCents;
}

/** Convert signed ledger contribution back to the account editor's text. */
export function manualAccountAmountInput(contribution: number, isAsset: boolean): string {
  const entered = manualAccountContribution(contribution, isAsset);
  const absolute = BigInt(Math.abs(entered));
  return `${entered < 0 ? '-' : ''}${absolute / 100n}.${String(absolute % 100n).padStart(2, '0')}`;
}

/** Send only changed fields. A blank or invalid edit is still a draft, even
 * when there's no valid amount to put into a write request. */
export function reviewAccountEdits(original: { name: string; balance: string }, name: string, balance: string) {
  const trimmed = name.trim();
  const nameChanged = trimmed !== original.name.trim();
  const entered = balance === original.balance ? null : parseManualAccountAmount(balance);
  const invalidBalance = balance !== original.balance && entered === null;
  const balanceChanged = entered !== null && entered !== parseManualAccountAmount(original.balance);
  return {
    dirty: nameChanged || invalidBalance || balanceChanged,
    invalidBalance,
    invalidName: !trimmed,
    changes: {
      ...(nameChanged && trimmed ? { name: trimmed } : {}),
      ...(balanceChanged ? { balanceCents: entered } : {}),
    },
  };
}

/** A blank limit clears the saved value. An invalid nonblank draft stays dirty. */
export function reviewManualCardLimit(original: number | null, entered: string, normalized: string) {
  const blank = !entered.trim();
  const cents = blank ? null : parseManualAccountAmount(normalized);
  const invalid = !blank && (cents === null || cents <= 0);
  const changed = !invalid && cents !== original;
  return { dirty: invalid || changed, invalid, limitCents: changed ? cents : undefined };
}
