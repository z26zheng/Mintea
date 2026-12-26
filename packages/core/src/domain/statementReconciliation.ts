import type { TransactionRow } from '../types/database';

export type StatementBalances = {
  openingCents: number;
  endingCents: number;
};

export type StatementLedgerRow = Pick<TransactionRow,
  'id' | 'updated_at' | 'date' | 'description' | 'currency' | 'is_pending' | 'is_hidden' | 'has_splits' | 'transfer_pair_id'
> & { amount_cents: string };

export type StatementRowFilter = 'all' | 'posted' | 'pending' | 'hidden' | 'transfers' | 'otherCurrency';

/** Card statements express a purchase as an increase in the amount owed. */
export function statementMovementCents(amountCents: string, isAsset: boolean): bigint {
  const amount = BigInt(amountCents);
  return isAsset ? amount : -amount;
}

export function canExcludeStatementDuplicate(row: StatementLedgerRow) {
  return row.is_hidden && !row.is_pending && Boolean(row.updated_at);
}

export function isStatementDuplicateExcluded(row: StatementLedgerRow, exclusions?: ReadonlyMap<string, string>) {
  return canExcludeStatementDuplicate(row) && exclusions?.get(row.id) === row.updated_at;
}

export function statementComparison(rows: StatementLedgerRow[], balances: StatementBalances, currency: string,
  isAsset = true, exclusions?: ReadonlyMap<string, string>) {
  let movementCents = 0n;
  let pendingCount = 0;
  let postedCount = 0;
  const otherCurrencies = new Set<string>();
  for (const row of rows) {
    if (isStatementDuplicateExcluded(row, exclusions)) continue;
    if (row.is_pending) {
      pendingCount++;
    } else {
      postedCount++;
      if (row.currency !== currency) otherCurrencies.add(row.currency);
      else movementCents += statementMovementCents(row.amount_cents, isAsset);
    }
  }
  const expectedEndingCents = BigInt(balances.openingCents) + movementCents;
  return {
    pendingCount,
    postedCount,
    otherCurrencies: [...otherCurrencies].sort(),
    totals: otherCurrencies.size === 0
      ? { movementCents, expectedEndingCents, differenceCents: BigInt(balances.endingCents) - expectedEndingCents }
      : null,
  };
}

export function filterStatementRows(rows: StatementLedgerRow[], filter: StatementRowFilter, search: string, currency: string) {
  const term = search.trim().toLocaleLowerCase();
  return rows.filter((row) => {
    if (term && !row.description.toLocaleLowerCase().includes(term)) return false;
    switch (filter) {
      case 'posted': return !row.is_pending;
      case 'pending': return row.is_pending;
      case 'hidden': return row.is_hidden;
      case 'transfers': return row.transfer_pair_id !== null;
      case 'otherCurrency': return row.currency !== currency;
      case 'all': return true;
    }
  });
}

/** Format exact cents even when the total exceeds JavaScript's safe integer range. */
export function formatStatementCents(cents: bigint, currency: string, showPlus = false) {
  const sign = cents < 0n ? '−' : cents > 0n && showPlus ? '+' : '';
  const magnitude = cents < 0n ? -cents : cents;
  const whole = (magnitude / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const fraction = (magnitude % 100n).toString().padStart(2, '0');
  return `${currency} ${sign}${whole}.${fraction}`;
}
