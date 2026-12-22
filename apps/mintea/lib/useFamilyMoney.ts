import { useCallback, useEffect, useState } from 'react';
import { AppState, Platform } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  REPORT_ROW_LIMIT,
  buildGroupTypeByCategoryId,
  fetchActiveAccountsForExport,
  fetchCategories,
  fetchCategoryGroups,
  fetchFamilyWorkspace,
  fetchProfile,
  fetchTransactionsPage,
  hydrateTransactions,
  isReportIncome,
  reportableTransactions,
  type AccountRow,
  type DateRange,
  type MinteaClient,
  type TransactionRow,
} from '@mintea/core';

import { familyAccountScope, familyMovement, scopedFamilyTransactions, sharedAccountKey } from './familyMoney';

const SCOPE_CHECK_INTERVAL = 60_000;
const ACCOUNT_BATCH = 60;
const PAGE_SIZE = 1_000;

export const familyAccessKey = (readerId: string) => ['family', 'access', readerId] as const;

async function verifyReader(client: MinteaClient, readerId: string, householdId: string) {
  const profile = await fetchProfile(client);
  if (profile.id !== readerId || profile.household_id !== householdId) {
    throw new Error('Your family access changed. Refresh to see your current family.');
  }
}

export function useFamilyAccess(client: MinteaClient, readerId: string) {
  const [focused, setFocused] = useState(false);
  const [verified, setVerified] = useState(false);
  const access = useQuery({
    queryKey: familyAccessKey(readerId),
    queryFn: async () => {
      const workspace = await fetchFamilyWorkspace(client);
      const reader = workspace.members.find(({ user_id }) => user_id === readerId);
      if (!reader) throw new Error('Your family membership could not be verified.');
      const accounts = await fetchActiveAccountsForExport(client);
      await verifyReader(client, readerId, workspace.household.id);
      return { workspace, reader, ...familyAccountScope(accounts, workspace.household.id, readerId) };
    },
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchInterval: focused ? SCOPE_CHECK_INTERVAL : false,
    retry: false,
  });
  const { refetch } = access;

  useFocusEffect(useCallback(() => {
    let current = true;
    let generation = 0;
    const hide = () => {
      generation += 1;
      setVerified(false);
    };
    const recheck = () => {
      hide();
      const requested = generation;
      void refetch({ cancelRefetch: false }).then(() => {
        if (current && generation === requested) setVerified(true);
      });
    };
    setFocused(true);
    recheck();
    const state = AppState.addEventListener('change', (next) => {
      if (next === 'active') recheck();
      else hide();
    });
    const visibility = () => {
      if (document.visibilityState === 'visible') recheck();
      else hide();
    };
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      document.addEventListener('visibilitychange', visibility);
      window.addEventListener('focus', recheck);
    }
    return () => {
      current = false;
      setFocused(false);
      setVerified(false);
      state.remove();
      if (Platform.OS === 'web' && typeof window !== 'undefined') {
        document.removeEventListener('visibilitychange', visibility);
        window.removeEventListener('focus', recheck);
      }
    };
  }, [refetch]));

  return { ...access, verified: focused && verified && !access.isPaused };
}

export function useFamilyActivity(
  client: MinteaClient,
  readerId: string,
  householdId: string,
  accounts: AccountRow[],
  range: DateRange,
  enabled: boolean,
) {
  const queryClient = useQueryClient();
  const accountKey = sharedAccountKey(accounts);
  const activity = useQuery({
    queryKey: ['family', 'shared-activity', readerId, householdId, accountKey, range.start, range.end],
    queryFn: async () => {
      const result = await readFamilyActivity(client, accounts, householdId, range);
      try {
        const freshAccounts = await fetchActiveAccountsForExport(client);
        await verifyReader(client, readerId, householdId);
        const freshKey = sharedAccountKey(familyAccountScope(freshAccounts, householdId, readerId).shared);
        if (freshKey !== accountKey) return { kind: 'changed' as const };
        return result;
      } catch {
        return { kind: 'changed' as const };
      }
    },
    enabled: enabled && accounts.length > 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const changed = activity.data?.kind === 'changed';
  useEffect(() => {
    if (changed) void queryClient.invalidateQueries({ queryKey: familyAccessKey(readerId) });
  }, [changed, queryClient, readerId]);
  return activity;
}

async function readFamilyActivity(client: MinteaClient, accounts: AccountRow[], householdId: string, range: DateRange) {
  const rows: TransactionRow[] = [];
  for (let start = 0; start < accounts.length; start += ACCOUNT_BATCH) {
    const accountIds = accounts.slice(start, start + ACCOUNT_BATCH).map(({ id }) => id);
    for (let page = 0; ; page += 1) {
      const result = await fetchTransactionsPage(client, {
        filters: { accountIds, startDate: range.start, endDate: range.end, includeHidden: true, includeSplitChildren: true },
        page,
        pageSize: PAGE_SIZE,
      });
      rows.push(...result.transactions);
      if (rows.length > REPORT_ROW_LIMIT) return { kind: 'limited' as const };
      if (result.nextPage === null) break;
    }
  }
  if (new Set(rows.map(({ id }) => id)).size !== rows.length) {
    throw new Error('Shared activity changed while loading. Refresh to try again.');
  }
  const [categories, groups] = await Promise.all([fetchCategories(client), fetchCategoryGroups(client)]);
  const familyCategories = categories.filter((row) => row.household_id === householdId);
  const types = buildGroupTypeByCategoryId(familyCategories,
    groups.filter((row) => row.household_id === householdId));
  const candidates = scopedFamilyTransactions(hydrateTransactions(rows, { categories: familyCategories, merchants: [], accounts }), accounts, householdId, range);
  const transactions = reportableTransactions(candidates, types)
    .filter(({ amount_cents }) => amount_cents !== 0)
    .sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id))
    .map((row) => familyMovement(row, isReportIncome(row, types)));
  return { kind: 'ready' as const, transactions };
}
