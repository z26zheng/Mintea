import type {
  AccountRow,
  AccountType,
  BankConnection,
  PlaidItemStatus,
} from '../types/database';
import type { Cents } from './money';

/**
 * An account joined to the Plaid Item it came from. Institution name, logo and
 * connection health live on the Item, not the account, so the list query pulls
 * them across.
 */
export type AccountWithInstitution = AccountRow & {
  institution: {
    id: string | null;
    environment?: BankConnection['plaid_environment'];
    name: string | null;
    logo: string | null;
    phoneNumber: string | null;
    status: PlaidItemStatus;
    unsupported?: boolean;
    balanceRefreshUnsupported?: boolean;
    setupPending?: boolean;
    errorMessage: string | null;
    lastSyncedAt: string | null;
  } | null;
};

/**
 * How accounts are bucketed in the UI. Plaid's `type` is close but doesn't
 * distinguish a house (asset) from a mortgage (liability) inside "other".
 */
export type AccountGroupKey =
  | 'cash'
  | 'credit'
  | 'investments'
  | 'realEstate'
  | 'loans'
  | 'otherAssets'
  | 'otherLiabilities';

export const ACCOUNT_GROUP_ORDER: AccountGroupKey[] = [
  'cash',
  'credit',
  'investments',
  'realEstate',
  'loans',
  'otherAssets',
  'otherLiabilities',
];

export const ACCOUNT_GROUP_LABELS: Record<AccountGroupKey, string> = {
  cash: 'Cash',
  credit: 'Credit Cards',
  investments: 'Investments',
  realEstate: 'Real Estate',
  loans: 'Loans',
  otherAssets: 'Other Assets',
  otherLiabilities: 'Other Liabilities',
};

export function accountGroupKey(account: AccountRow): AccountGroupKey {
  switch (account.type) {
    case 'depository':
      return 'cash';
    case 'credit':
      return 'credit';
    case 'investment':
      return 'investments';
    case 'loan':
      return 'loans';
    case 'real_estate':
      // Defensive: a property is an asset by construction, but respect the
      // flag rather than mis-grouping a row someone edited by hand.
      return account.is_asset ? 'realEstate' : 'otherLiabilities';
    case 'other':
      return account.is_asset ? 'otherAssets' : 'otherLiabilities';
  }
}

/** Whether a Plaid account type represents something you own or something you owe. */
export const isAssetType = (type: AccountType): boolean =>
  type !== 'credit' && type !== 'loan';

export type AccountGroup<T extends AccountRow = AccountRow> = {
  key: AccountGroupKey;
  label: string;
  accounts: T[];
  /** A signed subtotal, or null if no exact cent value can be displayed. */
  totalCents: Cents | null;
};

function sumBalances(accounts: AccountRow[]): bigint | null {
  let total = 0n;
  for (const account of accounts) {
    if (!Number.isSafeInteger(account.current_balance_cents)) return null;
    total += BigInt(account.current_balance_cents);
  }
  return total;
}

function usableCents(value: bigint | null): number | null {
  if (value === null) return null;
  const cents = Number(value);
  return Number.isSafeInteger(cents) ? cents : null;
}

export function groupAccounts<T extends AccountRow>(
  accounts: T[],
): AccountGroup<T>[] {
  const buckets = new Map<AccountGroupKey, T[]>();

  for (const account of accounts) {
    const key = accountGroupKey(account);
    const bucket = buckets.get(key);
    if (bucket) bucket.push(account);
    else buckets.set(key, [account]);
  }

  return ACCOUNT_GROUP_ORDER.flatMap((key) => {
    const bucket = buckets.get(key);
    if (!bucket || bucket.length === 0) return [];

    const sorted = [...bucket].sort(
      (a, b) => a.display_order - b.display_order || a.name.localeCompare(b.name),
    );

    return [
      {
        key,
        label: ACCOUNT_GROUP_LABELS[key],
        accounts: sorted,
        totalCents: usableCents(sumBalances(sorted)),
      },
    ];
  });
}

/** Search within an already authorized list. Include only fields shown to the reader. */
export function matchesAccountSearch(account: AccountWithInstitution, query: string, propertyAddress?: string): boolean {
  const terms = query.trim().toLocaleLowerCase('en-US').split(/\s+/).filter(Boolean);
  if (!terms.length) return true;
  const haystack = [
    account.name, accountSubtitle(account), ACCOUNT_GROUP_LABELS[accountGroupKey(account)], propertyAddress, account.currency,
    account.visibility === 'family' ? 'Family' : 'Private',
  ].filter(Boolean).join(' ').toLocaleLowerCase('en-US');
  return terms.every((term) => haystack.includes(term));
}

/** An institution subtotal includes all listed balances with their original signs. */
export function groupAccountsByInstitution(accounts: AccountWithInstitution[]) {
  const buckets = new Map<string, { key: string; label: string; accounts: AccountWithInstitution[] }>();
  for (const account of accounts) {
    const name = account.institution?.name?.trim();
    const label = name || (account.is_manual ? 'Manual accounts' : 'Other accounts');
    const key = name ? `institution:${account.institution?.id || name.toLocaleLowerCase('en-US')}` : label;
    const group = buckets.get(key) ?? { key, label, accounts: [] };
    group.accounts.push(account);
    buckets.set(key, group);
  }
  return [...buckets.values()].sort((a, b) => a.label.localeCompare(b.label))
    .map((group) => ({ ...group, totalCents: usableCents(sumBalances(group.accounts)) }));
}

// A bank and an account type can each span multiple currencies. Do this
// partition before subtotaling to avoid interpreting EUR cents as USD cents.
export function groupAccountsByCurrency(
  accounts: AccountWithInstitution[], currencies: readonly string[], byBank: boolean,
) {
  const sections = new Map<string, AccountWithInstitution[]>();
  for (const account of accounts) {
    const code = account.currency.trim().toUpperCase();
    const rows = sections.get(code) ?? [];
    rows.push(account);
    sections.set(code, rows);
  }
  return [...new Set(currencies)].flatMap((currency) => {
    const source = sections.get(currency) ?? [];
    return (byBank ? groupAccountsByInstitution(source) : groupAccounts(source)).map((group) => ({
      ...group, currency, key: `${currency}:${group.key}`,
    }));
  });
}

export type NetWorthSummary = {
  assetsCents: Cents | null;
  liabilitiesCents: Cents | null;
  netCents: Cents | null;
};

/**
 * Live net worth from current balances. Hidden accounts still count — only
 * `include_in_net_worth` and soft-deletion remove an account from the total.
 */
export function summarizeNetWorth(accounts: AccountRow[]): NetWorthSummary {
  const included = accounts.filter((a) => a.deleted_at === null && a.include_in_net_worth);
  const assets = sumBalances(included.filter((a) => a.is_asset));
  const liabilities = sumBalances(included.filter((a) => !a.is_asset));
  // A net amount can be exact even when an individual subtotal is too
  // large for the chart. Add the signed amounts before the conversion.
  return {
    assetsCents: usableCents(assets),
    liabilitiesCents: usableCents(liabilities),
    netCents: assets === null || liabilities === null ? null : usableCents(assets + liabilities),
  };
}

/**
 * What to show on an account row. Liabilities are stored negative so net worth
 * is a plain sum, but a credit card should read "$412.50" owed rather than
 * "-$412.50".
 */
export function accountDisplayBalance(account: AccountRow): {
  cents: Cents;
  isOwed: boolean;
} {
  return {
    cents: account.is_asset
      ? account.current_balance_cents
      : Math.abs(account.current_balance_cents),
    isOwed: !account.is_asset && account.current_balance_cents < 0,
  };
}

/** Percentage of a credit line used, or `null` when there's no limit on file. */
export function creditUtilization(account: AccountRow): number | null {
  if (account.type !== 'credit' || !account.limit_cents || account.limit_cents < 0) return null;

  // Overpayments are credit. A balance above the limit can exceed 100%.
  return Math.max(0, -account.current_balance_cents) / account.limit_cents;
}

export const accountSubtitle = (account: AccountWithInstitution): string => {
  const parts: string[] = [];

  if (account.institution?.name) {
    parts.push(account.institution.name);
  } else if (account.is_manual) {
    parts.push('Manual');
  }

  if (account.mask) parts.push(`••${account.mask}`);

  return parts.join(' · ');
};

/** True when the connection is broken and the user needs to re-authenticate. */
export const needsReconnect = (account: AccountWithInstitution): boolean =>
  !account.institution?.unsupported && !account.institution?.balanceRefreshUnsupported && !account.institution?.setupPending &&
  (account.institution?.status === 'login_required' ||
    account.institution?.status === 'error' ||
    account.institution?.status === 'revoked');
