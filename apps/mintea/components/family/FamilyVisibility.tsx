import { useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import Ionicons from '@expo/vector-icons/Ionicons';
import {
  accountDisplayBalance, applyFamilyVisibility, previewFamilyVisibility, reportCurrencyCode,
  type AccountRow, type AccountVisibility, type FamilyVisibilityChoice, type FamilyVisibilityReview, type FamilyVisibilityUpdate, type MinteaClient,
} from '@mintea/core';

import { SceneModal } from '../SceneModal';
import { useTheme } from '../../lib/theme';
import { familySharingOpen } from '../../lib/familyLaunchScope';
import { DialogFocusReturn } from '../DialogFocusReturn';
import { Badge, Button, Card, ErrorNotice, IconBadge, Money } from '../ui';

const detail = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const title = 'text-lg font-semibold tracking-tight text-ink-900 dark:text-ink-50';
const smallTitle = 'text-sm font-semibold text-ink-900 dark:text-ink-50';

function visibilityLabel(value: AccountVisibility) {
  return value === 'family' ? 'Family' : 'Private';
}

function otherMembersLabel(count: number) {
  return count === 1 ? '1 other family member' : `${count.toLocaleString()} other family members`;
}

function canChangeVisibility(next: AccountVisibility) {
  return familySharingOpen || next === 'private';
}

function VisibilityReview({ review, confirming, checking, cancel, confirm }: {
  review: FamilyVisibilityReview;
  confirming: boolean;
  checking: boolean;
  cancel: () => void;
  confirm: () => void;
}) {
  const shares = review.accounts.some((row) => row.nextVisibility === 'family');
  const makesPrivate = review.accounts.some((row) => row.nextVisibility === 'private');
  const affected = otherMembersLabel(review.otherMembers);
  return (
    <SceneModal visible transparent animationType="fade" onRequestClose={() => { if (!confirming) cancel(); }}>
      <View className="flex-1 justify-center bg-black/45 p-3 sm:p-6">
        <View accessibilityViewIsModal role="dialog" accessibilityLabel="Review account visibility" className="max-h-[90%] w-full max-w-[620px] self-center overflow-hidden rounded-[22px] bg-white dark:bg-ink-900">
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerClassName="gap-4 p-4 sm:p-6">
            <View className="flex-row items-start gap-3">
              <IconBadge name="eye-outline" size={42} />
              <View className="min-w-0 flex-1 gap-1">
                <Text accessibilityRole="header" aria-level={2} className={title}>Review account visibility</Text>
                <Text className={detail}>{review.accounts.length} {review.accounts.length === 1 ? 'account' : 'accounts'} changing · {affected}</Text>
              </View>
            </View>
            <View className="gap-2 rounded-xl bg-ink-50 p-3 dark:bg-ink-950">
              {shares ? <Text className={detail}>
                {review.otherMembers ? `${affected} will be able to see newly shared accounts, including their balances and past and future transactions.`
                  : 'You’re the only member today. Anyone who joins later will be able to see these accounts, balances, and past and future transactions.'}
              </Text> : null}
              {makesPrivate ? <Text className={detail}>
                Accounts made Private leave Shared money. {review.otherMembers ? `${affected} will lose access to those accounts and their history. ` : ''}You keep access. Copies already downloaded remain with the people who saved them.
              </Text> : null}
            </View>
            {review.accounts.map((row) => {
              const currency = reportCurrencyCode(row.currency);
              const balance = row.is_asset ? row.balance_cents : Math.abs(row.balance_cents);
              const items = [
                [row.posted_count, 'posted', 'posted'], [row.pending_count, 'pending', 'pending'],
                [row.hidden_count, 'hidden', 'hidden'], [row.split_count, 'split allocation', 'split allocations'],
                [row.balance_count, 'balance snapshot', 'balance snapshots'], [row.rule_count, 'account rule', 'account rules'],
                [row.holding_count, 'manual holding', 'manual holdings'],
              ] as const;
              const hasRecords = items.some(([count]) => count > 0) || row.has_property;
              return (
                <View key={row.account_id} className="gap-2 rounded-2xl border border-ink-200 p-3 dark:border-ink-800 sm:p-4">
                  <View className="flex-row flex-wrap items-start justify-between gap-2">
                    <View className="min-w-[112px] flex-1">
                      <Text className={smallTitle}>{row.name}</Text>
                      <Text className={detail}>{[row.institution_name ?? (row.subtype || row.account_type), row.mask ? `•••• ${row.mask}` : null, currency].filter(Boolean).join(' · ')}</Text>
                    </View>
                    <Badge label={`${visibilityLabel(row.visibility)} → ${visibilityLabel(row.nextVisibility)}`} tone={row.nextVisibility === 'family' ? 'accent' : 'neutral'} />
                  </View>
                  <View className="flex-row flex-wrap items-baseline gap-2">
                    <Text className={detail}>Current {row.is_asset ? 'balance' : row.balance_cents < 0 ? 'amount owed' : 'credit balance'}</Text>
                    {currency && Number.isSafeInteger(balance) ? <Money cents={balance} currency={currency} size="sm" /> : <Text className={smallTitle}>Unavailable</Text>}
                    {row.is_hidden ? <Text className={detail}>· Hidden in Accounts</Text> : null}
                  </View>
                  {hasRecords ? (
                    <View className="gap-1 rounded-lg bg-ink-50 p-2.5 dark:bg-ink-950">
                      <Text className={smallTitle}>Records affected at review time</Text>
                      <Text className={detail}>
                        {`${row.posted_count.toLocaleString()} posted · ${row.pending_count.toLocaleString()} pending · ${row.hidden_count.toLocaleString()} hidden transactions`}
                      </Text>
                      <Text className={detail}>
                        {[...items.slice(3).filter(([count]) => count > 0).map(([count, one, many]) => `${count.toLocaleString()} ${count === 1 ? one : many}`),
                          row.has_property ? 'Property details' : null].filter(Boolean).join(' · ') || 'No balance snapshots or other account records yet.'}
                      </Text>
                    </View>
                  ) : <Text className={detail}>There is no transaction or balance history for this account yet.</Text>}
                </View>
              );
            })}
            <Text className={detail}>Shared balances and activity update with visibility. Report and budget totals may change for family members. This changes access only. Ownership, bank connections, receipt files, and private savings goals stay with their owners.</Text>
          </ScrollView>
          <View className="flex-row flex-wrap items-center justify-end gap-2 border-t border-ink-200 p-3 dark:border-ink-800 sm:px-6">
            <Button label="Back" variant="secondary" onPress={cancel} disabled={confirming} />
            <Button label={shares && makesPrivate ? 'Confirm visibility changes' : shares ? 'Confirm sharing' : 'Confirm private access'}
              onPress={confirm} loading={confirming} disabled={checking} className="max-w-full" />
          </View>
        </View>
      </View>
    </SceneModal>
  );
}

function useVisibilityReview(
  client: MinteaClient,
  householdId: string,
  checking: boolean,
  onApplied: (updated: FamilyVisibilityUpdate[]) => void,
  onFailure?: (error: Error) => void,
) {
  const queryClient = useQueryClient();
  const [review, setReview] = useState<FamilyVisibilityReview | null>(null);
  const inFlight = useRef(false);
  const preview = useMutation({
    meta: { shareChanges: false },
    mutationFn: (choices: FamilyVisibilityChoice[]) => previewFamilyVisibility(client, householdId, choices),
    onSuccess: (next) => {
      if (next.accounts.every((row) => canChangeVisibility(row.nextVisibility))) setReview(next);
      else onFailure?.(new Error('New Family sharing is paused.'));
    },
    onError: onFailure,
    onSettled: () => { inFlight.current = false; },
  });
  const apply = useMutation({
    mutationFn: (current: FamilyVisibilityReview) => applyFamilyVisibility(client, current),
    onSuccess: onApplied,
    onError: onFailure,
    onSettled: async () => {
      setReview(null);
      try {
        await queryClient.invalidateQueries();
      } finally {
        inFlight.current = false;
      }
    },
  });
  const working = preview.isPending || apply.isPending;
  const busy = working || checking || review !== null;
  const error = apply.error?.message ?? preview.error?.message;

  function reset() {
    preview.reset();
    apply.reset();
  }

  function openReview(choices: FamilyVisibilityChoice[]) {
    if (busy || inFlight.current || !choices.length || choices.some(({ visibility }) => !canChangeVisibility(visibility))) return;
    inFlight.current = true;
    reset();
    preview.mutate(choices);
  }

  return {
    preview, busy, error, openReview, reset, working: working || review !== null,
    modal: review ? <VisibilityReview review={review} confirming={apply.isPending} checking={checking}
      cancel={() => setReview(null)} confirm={() => {
        if (working || checking || inFlight.current || review.accounts.some((row) => !canChangeVisibility(row.nextVisibility))) return;
        inFlight.current = true;
        apply.mutate(review);
      }} /> : null,
  };
}

export function AccountVisibilityReview({ client, account, expectedVersion, disabled, onBusy, onApplied, onFailure }: {
  client: MinteaClient;
  account: AccountRow;
  expectedVersion: string;
  disabled: boolean;
  onBusy: (busy: boolean) => void;
  onApplied: (updated: FamilyVisibilityUpdate) => void;
  onFailure: (error: Error) => void;
}) {
  const { preview, busy, working, openReview, modal } = useVisibilityReview(client, account.household_id, disabled,
    (updated) => { if (updated[0]) onApplied(updated[0]); }, onFailure);
  useEffect(() => {
    onBusy(working);
    return () => onBusy(false);
  }, [onBusy, working]);
  const { colors } = useTheme();
  const next: AccountVisibility = account.visibility === 'family' ? 'private' : 'family';
  if (!canChangeVisibility(next)) return <Badge label="Private" tone="neutral" />;
  return (
    <View className="max-w-[49%] items-end">
      <Pressable accessibilityRole="button" accessibilityLabel={next === 'family' ? 'Review sharing' : 'Review privacy'}
        accessibilityState={{ disabled: busy, busy: preview.isPending }} aria-busy={preview.isPending}
        disabled={busy} onPress={() => openReview([{ accountId: account.id, visibility: next, expectedUpdatedAt: expectedVersion }])}
        className="min-h-11 max-w-full flex-row items-center justify-center gap-1.5 rounded-xl bg-ink-50 px-2.5 py-2 hover:bg-ink-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500 disabled:opacity-50 dark:bg-ink-800 dark:hover:bg-ink-700">
        <Ionicons name={next === 'family' ? 'lock-closed-outline' : 'people-outline'} size={16} color={colors.accent} aria-hidden accessible={false} />
        <Text className="min-w-0 shrink text-sm font-semibold text-ink-900 dark:text-ink-50">
          {preview.isPending ? 'Checking…' : visibilityLabel(account.visibility)}
        </Text>
        <Ionicons name="chevron-forward" size={14} color={colors.textMuted} aria-hidden accessible={false} />
      </Pressable>
      {modal}
    </View>
  );
}

export function FamilyVisibility({ client, accounts, householdId, readerId, checking, reviewVisible, onReviewSeparation, onViewAccounts }: {
  client: MinteaClient;
  accounts: AccountRow[];
  householdId: string;
  readerId: string;
  checking: boolean;
  reviewVisible: boolean;
  onReviewSeparation?: () => void;
  onViewAccounts: () => void;
}) {
  const [draft, setDraft] = useState<Record<string, AccountVisibility>>({});
  const [notice, setNotice] = useState<string | null>(null);
  const visibilityHeading = useRef<Text>(null);
  const owned = accounts.filter((row) => row.household_id === householdId && row.owner_user_id === readerId && row.deleted_at === null && !row.merged_into_account_id);
  const privateAccounts = owned.filter((row) => row.visibility === 'private');
  const familyAccounts = owned.filter((row) => row.visibility === 'family');
  const changes = owned.flatMap((account) => {
    const visibility = draft[account.id];
    return visibility && visibility !== account.visibility && canChangeVisibility(visibility) ? [{ accountId: account.id, visibility }] : [];
  });
  const { preview, busy, error, openReview, reset, modal } = useVisibilityReview(client, householdId, checking, (updated) => {
    setDraft({});
    setNotice(`${updated.length} ${updated.length === 1 ? 'account' : 'accounts'} updated.`);
  });

  function reviewAll(list: AccountRow[], visibility: AccountVisibility) {
    if (!canChangeVisibility(visibility)) return;
    const choices = list.map(({ id }) => ({ accountId: id, visibility }));
    setDraft(Object.fromEntries(choices.map((choice) => [choice.accountId, choice.visibility])));
    setNotice(null);
    openReview(choices);
  }

  return (
    <Card className="gap-4 rounded-[22px] p-4 sm:p-5">
      <View className="flex-row items-start gap-3">
        <IconBadge name="lock-closed-outline" size={42} />
        <View className="min-w-0 flex-1">
          <Text ref={visibilityHeading} tabIndex={-1} accessibilityRole="header" aria-level={3} className={title}>Accounts you own</Text>
          <Text className={detail}>{familySharingOpen
            ? 'Private accounts stay with you. Select accounts to review changes before applying them.'
            : familyAccounts.length ? 'New Family sharing is paused. Select a shared account to review making it Private.'
              : 'New Family sharing is paused.'}</Text>
        </View>
      </View>
      {onReviewSeparation ? <Button label="Separation review" variant="ghost" disabled={checking} onPress={onReviewSeparation} className="self-start" /> : null}
      {notice ? <Text accessibilityLiveRegion="polite" aria-live="polite" className="text-sm font-medium text-mint-800 dark:text-mint-300">{notice}</Text> : null}
      {error ? <ErrorNotice message={error} /> : null}
      {owned.length === 0 ? (
        <View className="items-start gap-2 rounded-xl bg-ink-50 p-3 dark:bg-ink-950">
          <Text className={detail}>You can review sharing here after you add an account of your own.</Text>
          <Button label="View Accounts" variant="secondary" onPress={onViewAccounts} />
        </View>
      ) : (
        <>
          <View className="flex-row flex-wrap gap-2">
            {familySharingOpen && privateAccounts.length > 1 ? <Button label="Review sharing private accounts" variant="secondary" disabled={busy} className="max-w-full"
              onPress={() => reviewAll(privateAccounts, 'family')} /> : null}
            {familyAccounts.length > 1 ? <Button label="Review making shared accounts private" variant="ghost" disabled={busy} className="max-w-full"
              onPress={() => reviewAll(familyAccounts, 'private')} /> : null}
          </View>
          <View className="gap-1">
            {owned.map((row) => {
              const next: AccountVisibility = row.visibility === 'private' ? 'family' : 'private';
              const selected = draft[row.id] === next;
              const mayChange = canChangeVisibility(next);
              const balance = accountDisplayBalance(row);
              const currency = reportCurrencyCode(row.currency);
              const rowClass = 'min-h-14 flex-row flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border px-3 py-2.5';
              const contents = <>
                {mayChange ? <View aria-hidden className={`h-5 w-5 items-center justify-center rounded border ${selected ? 'border-mint-700 bg-mint-700 dark:border-mint-500 dark:bg-mint-700' : 'border-ink-400 dark:border-ink-600'}`}>
                  {selected ? <Ionicons name="checkmark" color="white" size={14} /> : null}
                </View> : null}
                <View className="min-w-[105px] flex-1">
                  <Text className={smallTitle}>{row.name}</Text>
                  <Text className="text-xs leading-5 text-ink-600 dark:text-ink-300">{row.subtype || row.type}{row.mask ? ` · •••• ${row.mask}` : ''}{row.is_hidden ? ' · Hidden in Accounts' : ''}</Text>
                </View>
                {currency && Number.isSafeInteger(balance.cents) ? <Money cents={balance.cents} currency={currency} size="sm" /> : null}
                <Badge label={selected ? `${visibilityLabel(row.visibility)} → ${visibilityLabel(next)}` : visibilityLabel(row.visibility)}
                  tone={selected || row.visibility === 'family' ? 'accent' : 'neutral'} />
              </>;
              if (!mayChange) return <View key={row.id} className={`${rowClass} border-transparent`}>{contents}</View>;
              return (
                <Pressable key={row.id} accessibilityRole="checkbox" accessibilityState={{ checked: selected, disabled: busy }} aria-checked={selected}
                  accessibilityLabel={`${row.name}, ${visibilityLabel(row.visibility)}. Select to ${next === 'family' ? 'share' : 'make private'}.`}
                  disabled={busy} onPress={() => {
                    setNotice(null);
                    reset();
                    setDraft((previous) => ({ ...previous, [row.id]: selected ? row.visibility : next }));
                  }}
                  className={`${rowClass} focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500 ${selected
                    ? 'border-mint-400 bg-mint-50 dark:border-mint-700 dark:bg-mint-950' : 'border-transparent hover:bg-ink-50 dark:hover:bg-ink-800'}`}>
                  {contents}
                </Pressable>
              );
            })}
          </View>
          {familySharingOpen || familyAccounts.length > 0 ? <View className="flex-row flex-wrap items-center gap-2">
            <Button label={changes.length ? `Review ${changes.length} ${changes.length === 1 ? 'change' : 'changes'}` : 'Review changes'}
              disabled={busy || !changes.length} loading={preview.isPending} onPress={() => { setNotice(null); openReview(changes); }} />
            {changes.length ? <Button label="Clear selection" variant="ghost" disabled={busy} onPress={() => { setDraft({}); reset(); }} /> : null}
          </View> : null}
        </>
      )}
      {reviewVisible && modal ? <><DialogFocusReturn fallback={visibilityHeading} />{modal}</> : null}
    </Card>
  );
}
