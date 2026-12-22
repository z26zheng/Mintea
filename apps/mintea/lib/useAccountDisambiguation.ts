import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { plaidItemsQuery, type AccountRow, type BankConnection } from '@mintea/core';

import { distinguishAccounts, type AccountQualifiers, type ConnectionLabel } from './accountDisambiguation';
import { useAuth } from './auth';
import { bankConnectionLabelParts } from './bankConnectionLabels';

const empty: AccountQualifiers = new Map();
const noConnections: ReadonlyMap<string, ConnectionLabel> = new Map();

export function useAccountDisambiguation(
  accounts: readonly AccountRow[] | undefined,
  viewerId?: string,
  householdId?: string,
  knownItems?: readonly BankConnection[],
): AccountQualifiers {
  const { client, queryViewer } = useAuth();
  const basicLabels = useMemo(() => {
    if (viewerId !== queryViewer || !viewerId || !householdId || !accounts?.length) return empty;
    return distinguishAccounts(accounts, noConnections, { viewerId, householdId });
  }, [accounts, householdId, queryViewer, viewerId]);
  const needsConnections = Boolean(accounts?.some((account) => account.plaid_item_id && basicLabels.has(account.id)));
  const institutions = useQuery({ ...plaidItemsQuery(client), enabled: needsConnections && knownItems === undefined });
  const items = knownItems ?? institutions.data;
  return useMemo(() => {
    if (!needsConnections || !items?.length || !viewerId || !householdId || !accounts?.length) return basicLabels;
    const visibleItems = (items ?? []).filter((item) => item.household_id === householdId);
    const parts = bankConnectionLabelParts(visibleItems, viewerId);
    const connections = new Map(visibleItems.map((item) => [
      item.id, { name: item.institution_name || 'Bank connection', ...parts.get(item.id), ownerId: item.owner_user_id },
    ]));
    return distinguishAccounts(accounts, connections, { viewerId, householdId });
  }, [accounts, basicLabels, householdId, items, needsConnections, viewerId]);
}
