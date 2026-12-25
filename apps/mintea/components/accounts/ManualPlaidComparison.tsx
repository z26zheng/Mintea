import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Text, View, type GestureResponderEvent } from 'react-native';
import { useIsFocused } from 'expo-router';
import { onlineManager } from '@tanstack/react-query';
import {
  canCompareManualPlaidAccounts, compareManualPlaidActivity, fetchProfile,
  formatFullDate, formatMoney, unwrap, type AccountRow, type AccountWithInstitution, type ManualPlaidEntry,
  type ManualPlaidOverlap, type ManualPlaidScope, type MinteaClient,
} from '@mintea/core';

import { AccountPicker } from '../AccountPicker';
import { Button, Card, ErrorNotice } from '../ui';
import { accountChoiceLabel, distinguishAccounts } from '../../lib/accountDisambiguation';
import { useAuth } from '../../lib/auth';
import { useReportingDate } from '../../lib/useReportingDate';
import { withRequestDeadline } from '../../lib/requestDeadline';

const days = 60;
const rowLimit = 500;
const detail = 'text-sm leading-5 text-ink-600 dark:text-ink-300';

async function recentEntries(client: MinteaClient, manual: AccountRow, linked: AccountRow, scope: ManualPlaidScope,
  from: string, through: string, signal: AbortSignal) {
  const result = await client.from('transactions').select(`account_id,household_id,plaid_transaction_id,currency,date,amount_cents,
    original_description,category_id,is_pending,is_hidden,deleted_at,parent_id,has_splits,plaid_split_adjustment,transfer_pair_id,
    date_overridden,amount_overridden,plaid_category,category:categories!transactions_category_id_fkey(group:category_groups(type)),
    owner_account:accounts!transactions_account_id_fkey!inner(owner_user_id,household_id,visibility)`, { count: 'exact' })
    .in('account_id', [manual.id, linked.id]).eq('household_id', scope.householdId).eq('currency', manual.currency)
    .eq('owner_account.owner_user_id', scope.readerId).eq('owner_account.household_id', scope.householdId)
    .eq('owner_account.visibility', manual.visibility).gte('date', from).lte('date', through)
    .is('deleted_at', null).is('parent_id', null).eq('is_hidden', false).eq('is_pending', false)
    .order('date').order('id').limit(2 * rowLimit).abortSignal(signal).overrideTypes<ManualPlaidEntry[], { merge: false }>();
  const rows = unwrap(result);
  if (result.count !== rows.length) return null;
  const manualRows = rows.filter(({ account_id }) => account_id === manual.id);
  const linkedRows = rows.filter(({ account_id }) => account_id === linked.id);
  return manualRows.length + linkedRows.length === rows.length && manualRows.length <= rowLimit && linkedRows.length <= rowLimit
    ? { manualRows, linkedRows } : null;
}

type ComparisonOutcome = { kind: 'result'; overlap: ManualPlaidOverlap | null } | { kind: 'incomplete' | 'connection-changed' | 'error' };
type AccountChoice = 'manual' | 'linked';

export function ManualPlaidComparison({ accounts, scope, timeZone, ready, refresh, openActivity }: {
  accounts: AccountWithInstitution[]; scope: ManualPlaidScope; timeZone: string; ready: boolean;
  refresh: () => void; openActivity: (id: string, opener: GestureResponderEvent['currentTarget']) => void;
}) {
  const { client, sessionScope, isCurrentSession } = useAuth();
  const focused = useIsFocused();
  const today = useReportingDate(timeZone);
  const [expanded, setExpanded] = useState(false);
  const [picker, setPicker] = useState<{ kind: AccountChoice; open: boolean } | null>(null);
  const [manualId, setManualId] = useState<string>();
  const [linkedId, setLinkedId] = useState<string>();
  const [busy, setBusy] = useState(false);
  const linkedAccounts = accounts.filter(({ institution }) => institution?.status === 'good' && !institution.unsupported && !!institution.lastSyncedAt);
  const manualAccounts = accounts.filter((manual) => manual.is_manual && linkedAccounts.some((linked) => canCompareManualPlaidAccounts(manual, linked, scope)));
  const manual = manualAccounts.find(({ id }) => id === manualId);
  const linkedChoices = manual ? linkedAccounts.filter((linked) => canCompareManualPlaidAccounts(manual, linked, scope)) : [];
  const linked = linkedChoices.find(({ id }) => id === linkedId);
  const qualifiers = distinguishAccounts([...manualAccounts, ...linkedChoices], new Map(), { viewerId: scope.readerId, householdId: scope.householdId });
  const pairKey = expanded && manual && linked ? JSON.stringify([manual.id, manual.updated_at, linked.id, linked.updated_at,
    linked.institution?.lastSyncedAt, scope.readerId, scope.householdId, today]) : null;
  const view = useMemo(() => ({ pairKey }), [pairKey, sessionScope, scope.readerId, scope.householdId, timeZone, ready, focused]);
  const [outcome, setOutcome] = useState<{ view: typeof view; result: ComparisonOutcome }>();
  const activeView = useRef<typeof view | null>(null);
  const request = useRef<AbortController | null>(null);
  const reviewedSession = useRef(sessionScope);
  const manualTrigger = useRef<View>(null);
  const linkedTrigger = useRef<View>(null);

  useLayoutEffect(() => {
    activeView.current = ready && focused ? view : null;
    setBusy(false);
    setOutcome(undefined);
    if (reviewedSession.current !== sessionScope) {
      reviewedSession.current = sessionScope;
      setManualId(undefined);
      setLinkedId(undefined);
      setExpanded(false);
      setPicker(null);
    } else if (!ready || !focused) {
      setPicker((current) => current?.open ? { ...current, open: false } : current);
    }
    return () => {
      activeView.current = null;
      request.current?.abort();
      request.current = null;
    };
  }, [view, ready, focused, sessionScope]);

  async function compare() {
    const itemId = linked?.plaid_item_id;
    if (!manual || !linked || !itemId || !pairKey || activeView.current !== view || request.current || !isCurrentSession()) return;
    if (!onlineManager.isOnline()) {
      setOutcome({ view, result: { kind: 'error' } });
      return;
    }
    const controller = new AbortController();
    const current = () => activeView.current === view && request.current === controller && isCurrentSession();
    const selection = { manual, linked, itemId };
    request.current = controller;
    setOutcome(undefined);
    setBusy(true);
    try {
      const result = await withRequestDeadline(async (signal): Promise<ComparisonOutcome> => {
        async function verify() {
          if (signal.aborted || !current()) throw new Error('Account scope changed.');
          const [profile, accountsResult, connectionResult] = await Promise.all([
            fetchProfile(client, signal), client.from('accounts').select('*').in('id', [selection.manual.id, selection.linked.id])
              .eq('owner_user_id', scope.readerId).eq('household_id', scope.householdId)
              .eq('visibility', selection.manual.visibility).is('deleted_at', null).abortSignal(signal),
            client.from('plaid_items').select('last_synced_at,consent_expires_at').eq('id', selection.itemId)
              .eq('owner_user_id', scope.readerId).eq('household_id', scope.householdId)
              .eq('status', 'good').is('setup_pending', false).is('disconnect_requested_at', null).abortSignal(signal),
          ]);
          const currentAccounts = unwrap(accountsResult);
          const manualNow = currentAccounts.find(({ id }) => id === selection.manual.id);
          const linkedNow = currentAccounts.find(({ id }) => id === selection.linked.id);
          if (signal.aborted || !current() || profile.id !== scope.readerId || profile.household_id !== scope.householdId ||
              profile.timezone !== timeZone || !manualNow || !linkedNow || !canCompareManualPlaidAccounts(manualNow, linkedNow, scope) ||
              manualNow.updated_at !== selection.manual.updated_at || linkedNow.updated_at !== selection.linked.updated_at ||
              linkedNow.plaid_item_id !== selection.itemId || linkedNow.plaid_account_id !== selection.linked.plaid_account_id) throw new Error('Account scope changed.');
          const [connection] = unwrap(connectionResult);
          return Boolean(connection && connection.last_synced_at === selection.linked.institution?.lastSyncedAt &&
            (connection.consent_expires_at === null || Date.parse(connection.consent_expires_at) > Date.now()));
        }
        if (!await verify()) return { kind: 'connection-changed' };
        const from = new Date(Date.parse(today) - (days - 1) * 86_400_000).toISOString().slice(0, 10);
        // Read both ledgers together so neither side comes from a different snapshot.
        const rows = await recentEntries(client, manual, linked, scope, from, today, signal);
        if (!await verify()) return { kind: 'connection-changed' };
        return rows
          ? { kind: 'result', overlap: compareManualPlaidActivity(manual, linked, scope, rows.manualRows, rows.linkedRows) }
          : { kind: 'incomplete' };
      }, 'The account comparison timed out.', 15_000, controller);
      if (current()) setOutcome({ view, result });
    } catch {
      if (current()) setOutcome({ view, result: { kind: 'error' } });
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
      }
    }
  }

  if (!manualAccounts.length) return null;
  const result = ready && outcome?.view === view ? outcome.result : undefined;
  const overlap = result?.kind === 'result' ? result.overlap : null;
  const activity = (id: string, event: GestureResponderEvent) => {
    if (activeView.current === view && isCurrentSession()) openActivity(id, event.currentTarget);
  };

  return (
    <Card className="gap-3 p-4">
      <Button label={expanded ? 'Close manual account comparison' : 'Compare a manual and linked account'} variant="secondary" expanded={expanded}
        className="self-start" disabled={!ready || busy} onPress={() => setExpanded(!expanded)} />
      {expanded ? (
        <>
          <Text className={detail}>Compare up to {days} days of posted purchases. Check the account details before changing how their balances are counted.</Text>
          <View className="flex-row flex-wrap gap-2">
            <Button ref={manualTrigger} label={manual ? `Manual: ${accountChoiceLabel(manual, qualifiers)}` : 'Choose manual account'}
              variant="secondary" disabled={!ready || busy} onPress={() => setPicker({ kind: 'manual', open: true })} />
            <Button ref={linkedTrigger} label={linked ? `Linked: ${accountChoiceLabel(linked, qualifiers)}` : 'Choose linked account'}
              variant="secondary" disabled={!ready || busy || !manual} onPress={() => setPicker({ kind: 'linked', open: true })} />
            <Button label="Check for overlapping activity" disabled={!ready || busy || !pairKey} loading={busy} onPress={() => { void compare(); }} />
          </View>
          {result?.kind === 'error' ? <ErrorNotice message="Couldn’t verify both accounts. Refresh your accounts and check again." onRetry={refresh} /> : null}
          {result?.kind === 'connection-changed' ? <ErrorNotice message="The linked account’s bank connection changed or needs attention. Check Bank connections, then refresh your accounts and try again." onRetry={refresh} /> : null}
          {result?.kind === 'incomplete' ? <Text accessibilityLiveRegion="polite" className={detail}>
            Mintea couldn’t read the full comparison window. Open both accounts to compare their activity.
          </Text> : null}
          {result?.kind === 'result' && !overlap ? <Text accessibilityLiveRegion="polite" className={detail}>
            This check found too little matching purchase activity to tell whether these accounts overlap.
          </Text> : null}
          {overlap && manual ? (
            <View className="gap-2">
              <Text accessibilityRole="header" aria-level={2} className="font-semibold text-ink-900 dark:text-ink-100">Possible overlap</Text>
              <Text accessibilityLiveRegion="polite" className={detail}>
                {overlap.matches} posted purchases matched by date, amount and description from {formatFullDate(overlap.firstDate)} through {formatFullDate(overlap.lastDate)}.
              </Text>
              {overlap.examples.map(({ date, cents }, index) => (
                <Text key={`${date}:${cents}:${index}`} className={detail}>{formatFullDate(date)} · {formatMoney(cents, { currency: manual.currency })}</Text>
              ))}
              <Text className={detail}>Open both accounts to verify whether their balances represent the same money.</Text>
            </View>
          ) : null}
          {(result?.kind === 'result' || result?.kind === 'incomplete') && manual && linked ? (
            <View className="flex-row flex-wrap gap-2">
              <Button label="View manual account activity" variant="secondary" onPress={(event) => activity(manual.id, event)} />
              <Button label="View linked account activity" variant="secondary" onPress={(event) => activity(linked.id, event)} />
            </View>
          ) : null}
        </>
      ) : null}
      {picker ? (
        <AccountPicker visible={ready && focused && expanded && picker.open}
          accounts={picker.kind === 'manual' ? manualAccounts : linkedChoices} qualifiers={qualifiers}
          returnFocusRef={picker.kind === 'manual' ? manualTrigger : linkedTrigger}
          selectedId={picker.kind === 'manual' ? manualId : linkedId} subtitle={picker.kind === 'manual' ? 'Choose the manual account' : 'Choose the Plaid account'}
          onClose={() => setPicker((current) => current ? { ...current, open: false } : null)} onSelect={(account) => {
            if (!picker.open || activeView.current !== view || !isCurrentSession()) return;
            if (picker.kind === 'manual' && manualAccounts.some(({ id }) => id === account.id)) {
              setManualId(account.id);
              setLinkedId(undefined);
            } else if (picker.kind === 'linked' && linkedChoices.some(({ id }) => id === account.id)) setLinkedId(account.id);
          }} />
      ) : null}
    </Card>
  );
}
