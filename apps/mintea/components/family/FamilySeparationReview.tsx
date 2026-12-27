import { useId, useRef, useState, type Ref } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import {
  fetchFamilySeparationReview, previewFamilyExit, type FamilyExitBlocker,
  type FamilyExitReview, type FamilySeparationReview as Inventory, type MinteaClient,
} from '@mintea/core';
import { useRouter } from 'expo-router';

import { useTheme } from '../../lib/theme';
import { Button, Card, DecorativeIcon, ErrorNotice } from '../ui';
import { LedgerActionDialog } from '../LedgerActionDialog';

const detail = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const title = 'font-semibold text-ink-900 dark:text-ink-50';
type Count = readonly [label: string, count: number | null];

function InventorySection({ heading, entries, fallback }: {
  heading: string;
  entries: Count[];
  fallback: string;
}) {
  const visible = entries.filter(([, count]) => count !== 0);
  return (
    <View className="gap-1.5 rounded-xl bg-ink-50 p-3 dark:bg-ink-950">
      <Text accessibilityRole="header" aria-level={3} className={`text-base ${title}`}>{heading}</Text>
      {visible.length ? visible.map(([label, count]) => (
        <View key={label} className="flex-row flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
          <Text className={`min-w-[115px] flex-1 ${detail}`}>{label}</Text>
          <Text className={`text-sm tabular-nums ${title}`}>{count === null ? 'Unavailable' : count.toLocaleString()}</Text>
        </View>
      )) : <Text className={detail}>{fallback}</Text>}
    </View>
  );
}

function InventoryDetails({ data, bankReview, onSharing }: { data: Inventory; bankReview: boolean; onSharing: () => void }) {
  const router = useRouter();
  const availableAccounts = data.active_accounts + data.hidden_accounts;
  const hasActivity = Boolean(data.receipt_records || data.manual_activity_records || data.owned_transfer_entries);
  const hasPersonalLinks = Boolean(data.private_goals || data.saved_reports || data.saved_searches || data.bill_schedules
    || data.tag_plans || data.investment_sales || data.irregular_funding_checks || hasActivity);
  return (
    <>
      <InventorySection heading="Accounts and banking" fallback={bankReview
        ? 'Check the outstanding bank work above.' : 'No accounts or bank connections of your own were found.'} entries={[
        ['Active accounts', data.active_accounts], ['Hidden accounts', data.hidden_accounts],
        ['Removed accounts', data.removed_accounts], ['Merged accounts', data.merged_accounts],
        ['Accounts set to Family', data.family_accounts], ['Bank connections', data.bank_connections],
        ['Unfinished bank work', data.unfinished_bank_work],
      ]} />
      {availableAccounts ? (
        <View className="gap-2">
          <Text className={detail}>Making one of your accounts Private removes it and its history from Family view. Other members may still have copies they saved earlier.</Text>
          <View className="flex-row flex-wrap gap-2">
            <Button label="Review account visibility" variant="secondary" onPress={onSharing} />
            <Button label="Open Accounts" variant="ghost" onPress={() => router.push('/(tabs)/accounts')} />
          </View>
        </View>
      ) : null}

      <InventorySection heading="Personal records" fallback="No private plans, reports, searches, or receipt records were found in this Family." entries={[
        ['Private savings goals', data.private_goals], ['Saved reports', data.saved_reports],
        ['Recurring savings plans', data.contribution_plans], ['Reviewed contribution due dates', data.reviewed_contribution_dates],
        ['Saved Activity searches', data.saved_searches], ['Bill schedules', data.bill_schedules],
        ['Private tag plans', data.tag_plans], ['Receipt records', data.receipt_records],
        ['Recorded investment sales', data.investment_sales], ['Irregular budget funding checks', data.irregular_funding_checks],
        ['Savings transfer evidence', data.transfer_evidence], ['Manual activity records', data.manual_activity_records],
        ['Transfer entries on your accounts', data.owned_transfer_entries],
      ]} />
      <Text className={detail}>Device plans are separate. This inventory only checks records stored for this Family.</Text>
      {hasPersonalLinks ? <View className="flex-row flex-wrap gap-2">
        {data.private_goals ? <Button label="Open Savings" variant="ghost" onPress={() => router.push({ pathname: '/(tabs)/plan', params: { section: 'goals' } })} /> : null}
        {data.saved_reports ? <Button label="Open Reports" variant="ghost" onPress={() => router.push('/(tabs)/reports')} /> : null}
        {data.saved_searches ? <Button label="Open Activity searches" variant="ghost" onPress={() => router.push('/(tabs)/transactions')} /> : null}
        {data.bill_schedules ? <Button label="Open Bills" variant="ghost" onPress={() => router.push('/(tabs)/bills')} /> : null}
        {data.tag_plans || data.irregular_funding_checks ? <Button label="Open Budget" variant="ghost" onPress={() => router.push('/(tabs)/budget')} /> : null}
        {data.investment_sales ? <Button label="Open Holdings" variant="ghost" onPress={() => router.push('/holdings')} /> : null}
        {hasActivity ? <Button label="Inspect activity and receipts" variant="ghost" onPress={() => router.push('/(tabs)/transactions')} /> : null}
      </View> : null}

      <InventorySection heading="Shared work and pending items" fallback="No matching shared work or pending items were found for you." entries={[
        ['Open Family goals', data.family_goals], ['Family reports you published', data.published_reports],
        ['Family reports shared with you', data.reports_shared_with_me], ['Activity attributed to you', data.attributed_entries],
        ['Reviews assigned to you', data.assigned_reviews], ['Transaction reviews or undo records', data.pending_ledger_work],
        ['Unfinished receipt work', data.unfinished_receipts], ['Alerts in delivery', data.alerts_in_delivery],
      ]} />
      {data.family_goals || data.published_reports || data.reports_shared_with_me || data.attributed_entries || data.assigned_reviews ? (
        <View className="flex-row flex-wrap gap-2">
          {data.family_goals ? <Button label="Review Family goals" variant="ghost" onPress={() => router.push({ pathname: '/(tabs)/plan', params: { goalLocation: 'family' } })} /> : null}
          {data.published_reports || data.reports_shared_with_me ? <Button label="Review Family reports" variant="ghost" onPress={() => router.push('/(tabs)/reports')} /> : null}
          {data.attributed_entries || data.assigned_reviews ? <Button label="Open Activity" variant="ghost" onPress={() => router.push('/(tabs)/transactions')} /> : null}
        </View>
      ) : null}

      <View className="items-start gap-2 border-t border-ink-200 pt-3 dark:border-ink-800">
        <Text accessibilityRole="header" aria-level={3} className={`text-base ${title}`}>Export what you need</Text>
        <Text className={detail}>To export only one of your accounts, choose that account in the CSV options. The portable archive also includes Family accounts you can access and your recorded sales. Download receipt files separately from Activity.</Text>
        <Button label="Open export options" variant="secondary" onPress={() => router.push('/export')} />
      </View>
    </>
  );
}

const blockerMessages: Record<FamilyExitBlocker, string> = {
  owner: 'Self-service departure is available to non-owner members. Owners need help reviewing ownership and household continuity.',
  continuity: 'The Family needs an owner who will remain. Review the current roles under People.',
  accounts: 'Accounts and related history need a supported move, including hidden, merged or removed accounts. Review them in Accounts or export a copy for your records.',
  banks: 'You have a bank connection or unfinished setup in this Family. Check Bank connections. Contact Mintea support if setup stays unresolved or you can’t find it there.',
  personal_records: 'Private plans or saved views are tied to this Family. Open their sections below to review what needs to move.',
  activity_records: 'Your saved activity, receipts, corrections or historical review records need a supported move. Open Activity and export or review the relevant records.',
  shared_work: 'Family reports, goals, assignments or historical contributions still depend on your membership. Review the shared items below with the Family owner.',
  account_alerts: 'You have account-specific alerts for this Family. Review them in Alerts before checking again.',
  delivery: 'A notification is already being delivered. Check again once that delivery finishes.',
  membership_change: 'Another membership or account change is in progress. Check again after it finishes.',
  unverified: 'Mintea could not verify every record type. Check again before leaving.',
};

export function FamilySeparationReview({ client, readerId, householdId, checking, expanded, onExpandedChange, triggerRef, onTriggerLayout, onSharing, onLeave }: {
  client: MinteaClient;
  readerId: string;
  householdId: string;
  checking: boolean;
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
  triggerRef?: Ref<View>;
  onTriggerLayout?: () => void;
  onSharing: () => void;
  onLeave: (revision: string) => Promise<void>;
}) {
  const id = useId();
  const [confirmation, setConfirmation] = useState<FamilyExitReview | null>(null);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const router = useRouter();
  const { colors } = useTheme();
  const review = useQuery({
    queryKey: ['family', 'separation-review', readerId, householdId],
    queryFn: async ({ signal }) => {
      const [inventory, exit] = await Promise.all([
        fetchFamilySeparationReview(client, householdId, signal),
        previewFamilyExit(client, householdId, signal),
      ]);
      return { inventory, exit };
    },
    enabled: expanded && !checking,
    retry: false,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  const visible = expanded && !checking && !review.isFetching && !review.isError && !review.isPaused && review.data;
  const bankReview = visible ? visible.exit.blockers.includes('banks') : false;

  async function leave() {
    if (!confirmation?.revision || submitting.current || checking) return;
    submitting.current = true;
    setBusy(true);
    setConfirmError(null);
    try {
      await onLeave(confirmation.revision);
    } catch (error) {
      setConfirmError(error instanceof Error ? error.message : 'Could not verify this separation.');
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  function checkAgain() {
    if (submitting.current) return;
    setConfirmation(null);
    setConfirmError(null);
    void review.refetch();
  }

  return (
    <Card className="overflow-hidden">
      <Pressable ref={triggerRef} onLayout={onTriggerLayout} accessibilityRole="button" accessibilityLabel="Separation review"
        accessibilityHint="Review what changes when you leave Family." accessibilityState={{ expanded, disabled: checking }} aria-expanded={expanded}
        aria-controls={expanded ? id : undefined} disabled={checking} onPress={() => onExpandedChange(!expanded)}
        className="min-h-12 flex-row items-center justify-between gap-3 rounded-lg px-4 py-3 hover:bg-ink-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-700 dark:hover:bg-ink-800 dark:focus-visible:ring-mint-300 sm:px-5">
        <View className="min-w-0 flex-1 gap-1">
          <Text className={`text-base ${title}`}>Separation review</Text>
          <Text className={detail}>See what you keep and what access changes if you leave Family.</Text>
        </View>
        <DecorativeIcon name={expanded ? 'chevron-up' : 'chevron-down'} color={colors.textMuted} size={16} />
      </Pressable>
      {expanded ? (
        <View nativeID={id} className="gap-3 border-t border-ink-200 px-4 pb-4 pt-3 dark:border-ink-800 sm:px-5">
          {checking || ((review.isPending || review.isFetching) && !review.isPaused) ? (
            <Text accessibilityLiveRegion="polite" aria-live="polite" className={detail}>Checking your records…</Text>
          ) : review.isPaused ? (
            <Text accessibilityLiveRegion="polite" aria-live="polite" className={detail}>Connect to check your records.</Text>
          ) : review.isError ? <ErrorNotice message="Could not load your separation review." onRetry={() => { void review.refetch(); }} /> : null}
          {visible ? (
            <>
              <View className="items-start gap-2 rounded-xl bg-ink-50 p-3 dark:bg-ink-950">
                <Text accessibilityRole="header" aria-level={3} className={`text-base ${title}`}>
                  {visible.exit.status === 'ready' ? 'You can start a personal workspace' : 'This separation needs more review'}
                </Text>
                {visible.exit.status === 'blocked' ? visible.exit.blockers.map((blocker) => (
                  <Text key={blocker} className={detail}>{blockerMessages[blocker] ?? 'Mintea could not verify this change.'}</Text>
                )) : (
                  <>
                    <Text className={detail}>You keep your Mintea sign-in and plans saved on this device. The Family keeps its shared accounts and history. You lose access to them.</Text>
                    <Button label="Review leaving Family" variant="secondary" onPress={() => {
                      setConfirmError(null);
                      setConfirmation(visible.exit);
                    }} />
                  </>
                )}
                {bankReview ? <View className="flex-row flex-wrap gap-2">
                  <Button label="Open Bank connections" variant="secondary"
                    onPress={() => router.push({ pathname: '/(tabs)/settings', params: { section: 'banks', task: 'connections' } })} />
                  <Button label="Open Mintea support" variant="ghost" onPress={() => router.push('/help')} />
                  <Button label="Check again" variant="ghost" onPress={checkAgain} />
                </View> : null}
              </View>
              <InventoryDetails data={visible.inventory} bankReview={bankReview} onSharing={() => { onExpandedChange(false); onSharing(); }} />
            </>
          ) : null}
        </View>
      ) : null}
      {confirmation ? (
        <LedgerActionDialog title="Leave Family and keep Mintea" headingLevel={2} onClose={() => { if (!submitting.current) setConfirmation(null); }}>
          <Text className={detail}>Your personal workspace starts with Mintea’s default categories, {confirmation.currency}, and the {confirmation.timezone} reporting time zone.</Text>
          {process.env.EXPO_PUBLIC_MINTEA_CONNECT === 'true' ? <Text className={detail}>
            If you pay for Connect, leaving ends this Family’s access. Mintea requests cancellation for web purchases. Manage App Store and Google Play subscriptions in the original store to stop future charges.
          </Text> : null}
          <Text className={detail}>You lose access to this Family’s shared records. Its remaining members receive a notice that a member left.</Text>
          <Text className={detail}>Mintea stops old Family alerts queued for you and revokes this Family’s device registrations. Earlier deliveries and saved copies stay with their recipients.</Text>
          {confirmation.pending_alerts || confirmation.device_registrations ? (
            <Text className={detail}>{confirmation.pending_alerts.toLocaleString()} queued alerts · {confirmation.device_registrations.toLocaleString()} device registrations</Text>
          ) : null}
          {confirmError ? <ErrorNotice message={confirmError} /> : null}
          <View className="flex-row flex-wrap gap-2">
            <Button label="Stay in Family" variant="secondary" disabled={busy} onPress={() => setConfirmation(null)} />
            {confirmError ? <Button label="Check again" variant="ghost" disabled={busy || checking} onPress={checkAgain} /> : null}
            <Button label={confirmError ? 'Retry leaving Family' : 'Confirm leaving Family'} variant="danger"
              onPress={() => void leave()} loading={busy} disabled={checking} />
          </View>
        </LedgerActionDialog>
      ) : null}
    </Card>
  );
}
