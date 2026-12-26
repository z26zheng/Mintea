import type { AccountRow, CategoryType, TransactionRow } from '../types/database';

export type ManualPlaidScope = { readerId: string; householdId: string };
export type ManualPlaidEntry = Pick<TransactionRow, 'account_id' | 'household_id' | 'plaid_transaction_id' | 'currency' |
  'date' | 'amount_cents' | 'original_description' | 'category_id' | 'is_pending' | 'is_hidden' | 'deleted_at' | 'parent_id' |
  'has_splits' | 'plaid_split_adjustment' | 'transfer_pair_id' | 'date_overridden' | 'amount_overridden' | 'plaid_category'> & {
  category: { group: { type: CategoryType } | null } | null;
};

export function canCompareManualPlaidAccounts(manual: AccountRow, linked: AccountRow, scope: ManualPlaidScope): boolean {
  return manual.id !== linked.id && [manual, linked].every((account) =>
    account.owner_user_id === scope.readerId && account.household_id === scope.householdId && account.deleted_at === null &&
    !account.merged_into_account_id && !account.is_hidden && account.include_in_net_worth &&
    (account.type === 'depository' || account.type === 'credit') && /^[A-Z]{3}$/.test(account.currency)) &&
    manual.is_manual && !manual.plaid_item_id && !manual.plaid_account_id &&
    !linked.is_manual && !!linked.plaid_item_id && !!linked.plaid_account_id &&
    manual.visibility === linked.visibility && manual.type === linked.type && manual.is_asset === linked.is_asset &&
    manual.currency === linked.currency;
}

const transferDescription = /\b(?:transfer\w*|xfer|payments?|pmt|ach|eft|wires?|zelle|venmo|cash app|autopay|deposits?|withdrawals?|atm|checks?|cheques?)\b/i;
const genericDescription = /^(?:card purchase|debit purchase|purchase|debit card|credit card|debit|pos|charge|transaction)(?:[\s\d*#-]*)$/i;
const dayMs = 86_400_000;

function purchaseEvidence(account: AccountRow, entries: readonly ManualPlaidEntry[]) {
  return entries.flatMap((row) => {
    if (row.account_id !== account.id || row.household_id !== account.household_id || row.currency !== account.currency ||
        (account.is_manual ? row.plaid_transaction_id !== null : !row.plaid_transaction_id) ||
        row.is_pending || row.is_hidden || row.deleted_at !== null || row.parent_id !== null || row.has_splits ||
        row.plaid_split_adjustment || row.transfer_pair_id !== null || row.date_overridden || row.amount_overridden ||
        (row.category_id !== null && row.category?.group?.type !== 'expense') ||
        !Number.isSafeInteger(row.amount_cents) || row.amount_cents >= 0) return [];
    const primary = row.plaid_category && typeof row.plaid_category === 'object' && !Array.isArray(row.plaid_category)
      ? row.plaid_category.primary : undefined;
    if (typeof primary === 'string' && /^(?:TRANSFER|LOAN_PAYMENTS)/i.test(primary)) return [];
    const description = row.original_description?.trim().replace(/\s+/gu, ' ').toLowerCase() ?? '';
    if ((description.match(/\p{L}/gu)?.length ?? 0) < 5 || transferDescription.test(description) || genericDescription.test(description)) return [];
    const instant = Date.parse(row.date);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(row.date) || !Number.isFinite(instant) ||
        new Date(instant).toISOString().slice(0, 10) !== row.date) return [];
    return [{ date: row.date, instant, cents: row.amount_cents, description,
      key: JSON.stringify([row.date, row.amount_cents, description]) }];
  });
}

export type ManualPlaidOverlap = {
  matches: number;
  firstDate: string;
  lastDate: string;
  examples: { date: string; cents: number }[];
};

/** Use complete recent reads for both accounts. A null result is inconclusive. */
export function compareManualPlaidActivity(manual: AccountRow, linked: AccountRow, scope: ManualPlaidScope,
  manualEntries: readonly ManualPlaidEntry[], linkedEntries: readonly ManualPlaidEntry[]): ManualPlaidOverlap | null {
  if (!canCompareManualPlaidAccounts(manual, linked, scope)) return null;
  const manualEvidence = purchaseEvidence(manual, manualEntries).sort((a, b) => a.instant - b.instant);
  const linkedEvidence = purchaseEvidence(linked, linkedEntries).sort((a, b) => a.instant - b.instant);
  if (manualEvidence.length < 3 || linkedEvidence.length < 3) return null;

  const start = Math.max(manualEvidence[0]!.instant, linkedEvidence[0]!.instant);
  const end = Math.min(manualEvidence.at(-1)!.instant, linkedEvidence.at(-1)!.instant);
  const inWindow = ({ instant }: { instant: number }) => instant >= start && instant <= end;
  const manualWindow = manualEvidence.filter(inWindow);
  const linkedWindow = linkedEvidence.filter(inWindow);
  const countKeys = (rows: typeof manualWindow) => {
    const counts = new Map<string, number>();
    for (const { key } of rows) counts.set(key, (counts.get(key) ?? 0) + 1);
    return counts;
  };
  const manualKeys = countKeys(manualWindow);
  const linkedKeys = countKeys(linkedWindow);
  const matches = manualWindow.filter(({ key }) => manualKeys.get(key) === 1 && linkedKeys.get(key) === 1);
  // Repeated purchases or sparse overlap are weak evidence even with exact amounts.
  if (matches.length < 3 || matches.length < Math.max(manualWindow.length, linkedWindow.length) * 0.6 ||
      matches.at(-1)!.instant - matches[0]!.instant < 7 * dayMs || new Set(matches.map(({ date }) => date)).size < 3 ||
      new Set(matches.map(({ cents }) => cents)).size < 3 || new Set(matches.map(({ description }) => description)).size < 3) return null;

  return { matches: matches.length, firstDate: matches[0]!.date, lastDate: matches.at(-1)!.date,
    examples: matches.slice(-3).reverse().map(({ date, cents }) => ({ date, cents })) };
}
