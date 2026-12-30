import type { AccountRow, AccountType } from '@mintea/core';
import { maskPaymentCardLabel } from '@mintea/core/domain/paymentCardText';

export const accountTypeLabels: Record<AccountType, string> = {
  depository: 'Cash account',
  investment: 'Investment',
  credit: 'Credit card',
  loan: 'Loan',
  real_estate: 'Property',
  other: 'Other asset',
};

export type AccountQualifiers = ReadonlyMap<string, string>;
export type ConnectionLabel = { name: string; qualifier?: string; privateHint?: boolean; ownerId: string };
export type AccountLabelScope = { viewerId: string; householdId: string };

export function accountChoiceLabel(account: Pick<AccountRow, 'id' | 'name'>, qualifiers?: AccountQualifiers) {
  const qualifier = qualifiers?.get(account.id);
  const name = maskPaymentCardLabel(account.name);
  return qualifier ? `${name.trim()} · ${maskPaymentCardLabel(qualifier)}` : name;
}

type Choice = { id: string; hints: string[] };
export const accountLabelKey = (value: string) => value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('en-US');

function groupChoices<T>(choices: readonly T[], keyFor: (choice: T) => string) {
  const groups = new Map<string, T[]>();
  for (const choice of choices) {
    const key = accountLabelKey(keyFor(choice));
    const group = groups.get(key);
    if (group) group.push(choice);
    else groups.set(key, [choice]);
  }
  return groups;
}

function distinguishGroup(group: readonly Choice[], qualifiers: Map<string, string>, hints: string[] = [], depth = 0) {
  if (group.length === 1) {
    qualifiers.set(group[0]!.id, hints.join(' · ') || 'Account 1');
    return;
  }
  if (depth === group[0]!.hints.length) {
    group.forEach(({ id }, index) => qualifiers.set(id, [...hints, `Account ${index + 1}`].join(' · ')));
    return;
  }
  const buckets = groupChoices(group, (choice) => choice.hints[depth]!);
  for (const candidates of buckets.values()) {
    const hint = candidates[0]!.hints[depth];
    distinguishGroup(candidates, qualifiers, buckets.size > 1 && hint ? [...hints, hint] : hints, depth + 1);
  }
}

function activeAccount(account: AccountRow) {
  return !account.deleted_at && !account.merged_into_account_id;
}

function accountInLabelScope(account: AccountRow, scope: AccountLabelScope) {
  return account.household_id === scope.householdId &&
    (account.owner_user_id === scope.viewerId || account.visibility === 'family');
}

/** Build labels from the authorized household list before search, currency or picker filters. */
export function distinguishAccounts(
  accounts: readonly AccountRow[],
  connections: ReadonlyMap<string, ConnectionLabel>,
  scope: AccountLabelScope,
): AccountQualifiers {
  const visible = accounts.filter((account) => activeAccount(account) && accountInLabelScope(account, scope));
  const qualifiers = new Map<string, string>();
  for (const group of groupChoices(visible, (account) => maskPaymentCardLabel(account.name)).values()) {
    if (group.length < 2) continue;
    const choices = group.map((account): Choice => {
      const item = account.plaid_item_id ? connections.get(account.plaid_item_id) : undefined;
      const verified = item?.ownerId === account.owner_user_id ? item : undefined;
      const bank = verified?.name ?? (account.is_manual ? 'Manual' : account.plaid_item_id ? 'Connected' : '');
      const mask = account.mask?.match(/[0-9]{4}$/)?.[0];
      // Family readers may receive the connection's generic label. Private
      // phone hints require an exact match to both the connection and owner.
      const connection = verified?.privateHint && verified.ownerId !== scope.viewerId
        ? '' : verified?.qualifier ?? '';
      return {
        id: account.id,
        hints: [maskPaymentCardLabel(bank), maskPaymentCardLabel(connection), mask ? `Ending in ${mask}` : '',
          accountTypeLabels[account.type], account.currency.toUpperCase()],
      };
    });
    // Use the stable account key only for label ties. All screens keep their
    // existing list order.
    choices.sort((a, b) => a.id.localeCompare(b.id, 'en-US'));
    distinguishGroup(choices, qualifiers);
  }
  return qualifiers;
}

/** Activity labels use account fields only. Connection phone hints belong in account setup and management. */
export function activityAccountCatalog(accounts: readonly AccountRow[], scope: AccountLabelScope) {
  const active = accounts.filter(activeAccount);
  if (active.some((account) => !accountInLabelScope(account, scope))) return null;
  const qualifiers = distinguishAccounts(active, new Map(), scope);
  return { accounts: active, labels: new Map(active.map((account) => [account.id, accountChoiceLabel(account, qualifiers)])) };
}
