import { useMemo } from 'react';
import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { plaidItemsQuery, type AccountRow, type BankConnection, type ProfileRow } from '@mintea/core';

import { distinguishAccounts, type AccountQualifiers, type ConnectionLabel } from './accountDisambiguation';
import { useAuth } from './auth';
import { bankConnectionLabelParts } from './bankConnectionLabels';

const empty: AccountQualifiers = new Map();
const noConnections: ReadonlyMap<string, ConnectionLabel> = new Map();

export type AccountLabelQuery<Data> = Pick<UseQueryResult<Data>,
  'data' | 'isSuccess' | 'isFetchedAfterMount' | 'isFetching' | 'isPaused' | 'isPlaceholderData'>;

function confirmedData<Data>(query: AccountLabelQuery<Data>) {
  return query.isSuccess && query.isFetchedAfterMount && !query.isFetching && !query.isPaused &&
    !query.isPlaceholderData ? query.data : undefined;
}

/** Review screens must not reuse a qualifier after its roster or reader scope changes. */
export function useConfirmedAccountQualifiers(
  accounts: AccountLabelQuery<readonly AccountRow[]>,
  profile: AccountLabelQuery<Pick<ProfileRow, 'id' | 'household_id'>>,
  viewerId?: string,
) {
  const reader = confirmedData(profile);
  const householdId = reader && reader.id === viewerId ? reader.household_id : undefined;
  return useAccountDisambiguation(confirmedData(accounts), viewerId, householdId);
}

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
  const items = knownItems ?? (institutions.isSuccess && !institutions.isPaused && !institutions.isPlaceholderData
    ? institutions.data : undefined);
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
