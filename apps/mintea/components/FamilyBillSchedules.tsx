import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { AccessibilityInfo, Platform, Pressable, Text, View } from 'react-native';
import { onlineManager, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  dismissFamilyBillShare, fetchFamilyBillShareOptions, fetchFamilyBillShares, formatFullDate, formatMoney,
  previewFamilyBillShare, profileQuery, publishFamilyBillShare, withdrawFamilyBillShare,
  type FamilyBillSchedule, type FamilyBillShare, type FamilyBillShareReview, type FamilyReportRecipient, type MinteaClient,
} from '@mintea/core';

import { useAuth } from '../lib/auth';
import { useInlineFocus } from '../lib/useInlineFocus';
import { useTheme } from '../lib/theme';
import { DialogFocusReturn } from './DialogFocusReturn';
import { LedgerActionDialog } from './LedgerActionDialog';
import { BILL_CADENCE_LABELS } from './RecurringBills';
import { Button, Card, DecorativeIcon, ErrorNotice, Loading, Money } from './ui';

const detail = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const heading = 'text-sm font-semibold text-ink-900 dark:text-ink-50';
const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500';
const refreshInterval = 20_000;
const maxRecipients = 50;
const subscribeOnline = (notify: () => void) => onlineManager.subscribe(notify);
const readOnline = () => onlineManager.isOnline();

type Step =
  | { kind: 'list' }
  | { kind: 'choose' }
  | { kind: 'audience'; planId: string; attempt: number }
  | { kind: 'confirm'; planId: string; review: FamilyBillShareReview; recipients: FamilyReportRecipient[] }
  | { kind: 'withdraw'; id: string }
  | { kind: 'dismiss'; id: string };
type Change = Extract<Step, { kind: 'confirm' | 'withdraw' | 'dismiss' }>;
const listStep = { kind: 'list' } as const;
const titles = {
  list: 'Family bills', choose: 'Choose a schedule', audience: 'Choose recipients', confirm: 'Review sharing',
  withdraw: 'Stop sharing this schedule?', dismiss: 'Dismiss this shared schedule?',
} satisfies Record<Step['kind'], string>;

function recipientName(recipient: FamilyReportRecipient) {
  return recipient.display_name ?? recipient.email ?? '';
}

export function FamilyBillSchedules({ compact = false, focused, disabled }: { compact?: boolean; focused: boolean; disabled: boolean }) {
  const { client, session } = useAuth();
  const profile = useQuery({ ...profileQuery(client), enabled: Boolean(session) });
  if (!session || !profile.isSuccess || profile.isPaused || profile.data.id !== session.user.id) return null;
  return <FamilyBillSection key={`${session.user.id}:${profile.data.household_id}`} client={client}
    readerId={session.user.id} householdId={profile.data.household_id} compact={compact} focused={focused} disabled={disabled} />;
}

function FamilyBillSection({ client, readerId, householdId, compact, focused, disabled }: {
  client: MinteaClient; readerId: string; householdId: string; compact: boolean; focused: boolean; disabled: boolean;
}) {
  const cache = useQueryClient();
  const { colors } = useTheme();
  const trigger = useRef<View>(null);
  const [opened, setOpened] = useState(false);
  const [epoch, setEpoch] = useState(0);
  const [step, setStep] = useState<Step>(listStep);
  const dialogTitle = useRef<Text>(null);
  const navigation = useInlineFocus<Step['kind']>();
  const [selection, setSelection] = useState<{ revision: string; ids: string[] } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [offline, setOffline] = useState(false);
  const connected = useSyncExternalStore(subscribeOnline, readOnline, readOnline);
  const writing = useRef(false);
  const sharesKey = ['family-bill-shares', readerId, householdId] as const;
  const visible = focused && opened;
  const shareQuery = useQuery({
    queryKey: [...sharesKey, epoch],
    queryFn: ({ signal }) => fetchFamilyBillShares(client, householdId, signal),
    enabled: visible,
    refetchInterval: visible ? refreshInterval : false,
    refetchOnWindowFocus: 'always',
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  const options = useQuery({
    queryKey: ['family-bill-share-options', readerId, householdId, epoch],
    queryFn: ({ signal }) => fetchFamilyBillShareOptions(client, householdId, signal),
    enabled: visible && step.kind === 'choose',
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  const planId = step.kind === 'audience' ? step.planId : null;
  const preview = useQuery({
    queryKey: ['family-bill-share-preview', readerId, householdId, epoch, planId, step.kind === 'audience' ? step.attempt : 0],
    queryFn: ({ signal }) => previewFamilyBillShare(client, householdId, planId!, signal),
    enabled: visible && planId !== null,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  const change = useMutation({
    networkMode: 'always',
    gcTime: 0,
    mutationFn: async (input: Change) => {
      if (input.kind === 'confirm') {
        await publishFamilyBillShare(client, householdId, input.planId, input.review.revision, input.recipients);
      } else if (input.kind === 'withdraw') await withdrawFamilyBillShare(client, householdId, input.id);
      else await dismissFamilyBillShare(client, householdId, input.id);
    },
    onSettled: async (_, error, input) => {
      await cache.invalidateQueries({ queryKey: sharesKey });
      writing.current = false;
      if (error) { navigation.cancel(); return; }
      setStep(listStep);
      setSelection(null);
      setNotice(input.kind === 'confirm' ? 'Schedule shared.' : input.kind === 'withdraw' ? 'Sharing stopped.' : 'Shared schedule dismissed.');
    },
  });
  const busy = change.isPending;

  function clearDecision(next: Step, preserveSelection = false) {
    if (writing.current) return;
    if (opened) navigation.request(next.kind);
    change.reset();
    if (!preserveSelection) setSelection(null);
    setNotice(null);
    setOffline(false);
    setStep(next);
  }

  useEffect(() => {
    if (focused || !opened || busy) return;
    navigation.cancel();
    setOpened(false);
    setStep(listStep);
    setSelection(null);
    setNotice(null);
  }, [busy, focused, opened]);

  function close() {
    if (writing.current) return;
    clearDecision(listStep);
    navigation.cancel();
    setOpened(false);
  }

  function submit(input: Change) {
    if (writing.current || !visible || disabled) return;
    if (!onlineManager.isOnline()) { setOffline(true); return; }
    navigation.request('list');
    writing.current = true;
    setOffline(false);
    change.mutate(input);
  }

  const verified = visible && connected && shareQuery.isSuccess && !shareQuery.isFetching && !shareQuery.isPaused;
  const shareRows = verified ? shareQuery.data : [];
  const received = shareRows.filter((share) => !share.mine);
  const published = shareRows.filter((share) => share.mine);
  const reviewed = visible && connected && preview.isSuccess && !preview.isFetching && !preview.isPaused ? preview.data : null;
  // Back retains decisions only for the same schedule, membership tokens
  // and current audience. A new review starts with the current grants.
  const currentReaders = reviewed?.recipients.filter((recipient) => recipient.already_shared) ?? [];
  const changedReview = Boolean(reviewed && selection && selection.revision !== reviewed.revision);
  const selected = selection && selection.revision === reviewed?.revision
    ? selection.ids : currentReaders.map(({ user_id }) => user_id);
  const changed = currentReaders.length !== selected.length || currentReaders.some(({ user_id }) => !selected.includes(user_id));
  const removed = step.kind === 'confirm'
    ? step.review.recipients.filter((person) => person.already_shared && !step.recipients.some((chosen) => chosen.user_id === person.user_id))
    : [];
  const audience = reviewed?.recipients.filter(({ user_id }) => selected.includes(user_id)) ?? [];
  const selectedShare = step.kind === 'withdraw' || step.kind === 'dismiss'
    ? shareRows.find((share) => share.id === step.id && share.mine === (step.kind === 'withdraw')) : undefined;

  return (
    <View className={compact ? 'min-w-11 flex-1' : 'self-start'}>
      <Button ref={trigger} label="Family bills" variant="secondary" compact={compact} className={compact ? 'flex-1' : undefined} disabled={disabled} onPress={() => {
        clearDecision(listStep);
        setEpoch((previous) => previous + 1);
        setOpened(true);
      }} />
      {opened ? <DialogFocusReturn fallback={trigger} /> : null}
      {opened ? (
        <LedgerActionDialog title={titles[step.kind]} visible={visible} onClose={close} contentKey={step.kind}
          titleRef={(node) => {
            dialogTitle.current = node;
            navigation.target<Text>(step.kind)(node);
          }}
          onShow={() => {
            if (!visible || !dialogTitle.current) return;
            if (Platform.OS === 'web') dialogTitle.current.focus();
            else AccessibilityInfo.sendAccessibilityEvent(dialogTitle.current, 'focus');
          }}>
          {offline ? <ErrorNotice message="Reconnect before updating Family sharing." /> : null}
          {change.isError ? (
            <ErrorNotice message={(change.error as Error & { code?: string }).code === '40001'
              ? 'The schedule or its recipients changed. Review the latest details before sharing.'
              : 'Could not confirm the change. Check Family bills before trying again.'} />
          ) : null}
          {notice ? <Text accessibilityLiveRegion="polite" className={detail}>{notice}</Text> : null}
          {step.kind === 'list' ? (
            <>
              <Text className={detail}>Shared schedules are read-only. They stay separate from your planning totals, calendar exports and reminders.</Text>
              <Button label="Share a bill schedule" className="self-start" disabled={disabled} onPress={() => clearDecision({ kind: 'choose' })} />
              {!connected || shareQuery.isPaused ? <ErrorNotice message="Reconnect to check Family bills." />
                : shareQuery.isError ? <ErrorNotice message="Could not verify Family bills." onRetry={() => shareQuery.refetch()} />
                  : !verified ? <Loading label="Checking current shares" /> : (
                    <>
                      <Text accessibilityRole="header" aria-level={3} className={heading}>Shared with you</Text>
                      {received.length ? received.map((share) => <ShareCard key={share.id} share={share}
                        onRemove={() => clearDecision({ kind: 'dismiss', id: share.id })} />)
                        : <Text className={detail}>No current schedules have been shared with you.</Text>}
                      {published.length ? <>
                        <Text accessibilityRole="header" aria-level={3} className={heading}>Shared by you</Text>
                        {published.map((share) => <ShareCard key={share.id} share={share}
                          onReview={share.plan_id ? () => clearDecision({ kind: 'audience', planId: share.plan_id!, attempt: 0 }) : undefined}
                          onRemove={() => clearDecision({ kind: 'withdraw', id: share.id })} />)}
                      </> : null}
                    </>
                  )}
            </>
          ) : step.kind === 'choose' ? (
            <>
              <Text className={detail}>Choose a tracked manual bill or subscription with a scheduled due date within the next year. Bills linked to an account, card statement or payment, and bills scheduled for cancellation, stay private.</Text>
              {options.isPaused ? <ErrorNotice message="Reconnect to check your schedules." />
                : options.isError ? <ErrorNotice message="Could not check your schedules." onRetry={() => options.refetch()} />
                  : options.isFetching || !options.data ? <Loading label="Checking eligible schedules" />
                    : options.data.length ? options.data.map((bill) => (
                      <Pressable key={bill.id} accessibilityRole="button"
                        accessibilityLabel={`Review sharing for ${bill.name}, ${formatMoney(bill.amount_cents, { currency: bill.currency })} ${bill.currency}, ${BILL_CADENCE_LABELS[bill.cadence]}, next due ${formatFullDate(bill.next_due_on)}`}
                        onPress={() => clearDecision({ kind: 'audience', planId: bill.id, attempt: 0 })}
                        className={`min-h-12 rounded-xl border border-ink-200 p-3 hover:bg-ink-50 dark:border-ink-800 dark:hover:bg-ink-800 ${focus}`}>
                        <ScheduleSummary schedule={bill} />
                      </Pressable>
                    )) : <Text className={detail}>You have no eligible schedules.</Text>}
              <Button label="Back to Family bills" variant="secondary" onPress={() => clearDecision(listStep)} />
            </>
          ) : step.kind === 'audience' ? (
            <>
              {!connected || preview.isPaused ? <ErrorNotice message="Reconnect to verify this schedule and its recipients." />
                : preview.isError ? <ErrorNotice message={preview.error.message} onRetry={() => preview.refetch()} />
                  : !reviewed ? <Loading label="Checking the schedule and current Family recipients" /> : (
                    <>
                      <Card className="p-3"><ScheduleSummary schedule={reviewed} /></Card>
                      {changedReview ? <Text accessibilityRole="alert" className={detail}>The schedule or its readers changed. Check your choices again.</Text> : null}
                      <Text className={detail}>{currentReaders.length
                        ? 'Current readers are selected. Uncheck a name to remove access. To remove everyone, use Stop sharing in Family bills.'
                        : 'Only the people you choose can see this schedule.'}</Text>
                      {reviewed.recipients.length ? reviewed.recipients.map((recipient) => {
                        const checked = selected.includes(recipient.user_id);
                        const full = selected.length >= maxRecipients && !checked;
                        return (
                          <Pressable key={recipient.user_id} accessibilityRole="checkbox" aria-checked={checked}
                            accessibilityState={{ checked, disabled: full }} disabled={full}
                            onPress={() => setSelection((prior) => {
                              const ids = prior?.revision === reviewed.revision ? prior.ids : selected;
                              if (!ids.includes(recipient.user_id) && ids.length >= maxRecipients) return prior;
                              return { revision: reviewed.revision, ids: ids.includes(recipient.user_id)
                                ? ids.filter((id) => id !== recipient.user_id) : [...ids, recipient.user_id] };
                            })}
                            className={`min-h-12 flex-row items-center gap-2 rounded-xl border p-2.5 disabled:opacity-50 dark:border-ink-800 ${focus} ${checked
                              ? 'border-mint-300 bg-mint-50 dark:bg-mint-950' : 'border-ink-200'}`}>
                            <DecorativeIcon name={checked ? 'checkbox' : 'square-outline'} size={20} color={checked ? colors.accent : colors.textMuted} />
                            <View className="min-w-0 flex-1">
                              <Text className={heading}>{recipientName(recipient)}</Text>
                              {recipient.already_shared ? <Text className={detail}>Has access</Text> : null}
                              {recipient.display_name && recipient.email ? <Text className={detail}>{recipient.email}</Text> : null}
                            </View>
                          </Pressable>
                        );
                      }) : <Text className={detail}>There are no current Family members available for sharing.</Text>}
                      {selected.length >= maxRecipients ? <Text className={detail}>You can share with up to 50 people.</Text> : null}
                      <Button label="Review share" disabled={!changed || !audience.length || audience.length !== selected.length}
                        onPress={() => clearDecision({ kind: 'confirm', planId: step.planId, review: reviewed, recipients: audience }, true)} />
                    </>
                  )}
              <Button label="Choose another schedule" variant="secondary" onPress={() => clearDecision({ kind: 'choose' })} />
            </>
          ) : step.kind === 'confirm' ? (
            <>
              <Card className="p-3"><ScheduleSummary schedule={step.review} /></Card>
              <Text accessibilityRole="header" aria-level={3} className={heading}>Share with</Text>
              {step.recipients.map((recipient) => <View key={recipient.user_id}>
                <Text className={heading}>{recipientName(recipient)}</Text>
                {recipient.display_name && recipient.email ? <Text className={detail}>{recipient.email}</Text> : null}
              </View>)}
              {removed.length ? <>
                <Text accessibilityRole="header" aria-level={3} className={heading}>Will lose access</Text>
                {removed.map((person) => <View key={person.user_id}>
                  <Text className={heading}>{recipientName(person)}</Text>
                  {person.display_name && person.email ? <Text className={detail}>{person.email}</Text> : null}
                </View>)}
              </> : null}
              <Text className={detail}>Readers see the bill name, amount, frequency and next due date. The date advances automatically. Editing the bill, marking or moving a date, or changing the household time zone stops sharing.</Text>
              <View className="flex-row flex-wrap gap-2">
                <Button label={change.isError ? 'Review latest details' : 'Change recipients'} variant="secondary" disabled={busy}
                  onPress={() => clearDecision({ kind: 'audience', planId: step.planId, attempt: Date.now() }, !change.isError)} />
                <Button label="Share schedule" disabled={disabled || change.isError} loading={busy} onPress={() => submit(step)} />
              </View>
            </>
          ) : (
            <>
              {selectedShare ? <>
                <ScheduleSummary schedule={selectedShare} />
                <Text className={detail}>{step.kind === 'withdraw'
                  ? 'Recipients lose access. Your private schedule keeps its dates and settings.'
                  : 'This hides the schedule from your Family bills view. The owner and other recipients keep their access.'}</Text>
                <Button label={step.kind === 'withdraw' ? 'Stop sharing' : 'Dismiss schedule'} variant="danger"
                  loading={busy} disabled={disabled || change.isError}
                  onPress={() => submit(step)} />
              </> : <Text accessibilityLiveRegion="polite" className={detail}>
                {shareQuery.isFetching ? 'Checking the shared schedule…' : 'This share is no longer available.'}
              </Text>}
              <Button label="Back to Family bills" variant="secondary" disabled={busy} onPress={() => clearDecision(listStep)} />
            </>
          )}
        </LedgerActionDialog>
      ) : null}
    </View>
  );
}

function ScheduleSummary({ schedule }: { schedule: FamilyBillSchedule & { next_due_on: string | null } }) {
  return (
    <View className="gap-1">
      <View className="flex-row flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <Text className={`min-w-0 shrink ${heading}`}>{schedule.name}</Text>
        <Money cents={schedule.amount_cents} currency={schedule.currency} size="sm" />
      </View>
      <Text className={detail}>{BILL_CADENCE_LABELS[schedule.cadence]} · {schedule.currency}
        {schedule.next_due_on ? ` · Next due ${formatFullDate(schedule.next_due_on)}` : ''}</Text>
    </View>
  );
}

function ShareCard({ share, onReview, onRemove }: { share: FamilyBillShare; onReview?: () => void; onRemove: () => void }) {
  return (
    <Card className="gap-2 p-3">
      <ScheduleSummary schedule={share} />
      <Text className={detail}>{share.mine
        ? share.status === 'needs-review' ? 'Recipients no longer have access. Share the latest schedule to restore access.'
          : share.status === 'no-recipients' ? 'No current recipients.'
            : `Shared with ${share.recipient_count} ${share.recipient_count === 1 ? 'person' : 'people'}.`
        : `Shared by ${share.owner_name ?? 'a Family member'}.`}</Text>
      <View className="flex-row flex-wrap gap-2">
        {onReview ? <Button label="Review sharing" variant="secondary" onPress={onReview} /> : null}
        <Button label={share.mine ? 'Stop sharing' : 'Dismiss'} variant="ghost" onPress={onRemove} />
      </View>
    </Card>
  );
}
