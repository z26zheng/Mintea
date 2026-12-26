import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { Pressable, Text, View, type TextInput } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  createFamilyReportView, fetchFamilyReportRecipients, fetchFamilyReports, MAX_FAMILY_REPORT_ACCOUNTS,
  publishFamilyReport, withdrawFamilyReport,
  type FamilyReportRecipient, type MinteaClient, type ReportView,
} from '@mintea/core';

import { useTheme } from '../../lib/theme';
import { Button, ErrorNotice, Field, IconButton, Skeleton } from '../ui';
import { reportPeriodLabel, type ReportOptions } from './ReportControls';
import { focusReportControl } from './reportFocus';
import { ReportList } from './ReportList';

const detail = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-500';
const PAGE_SIZE = 8;
type Recipient = Pick<FamilyReportRecipient, 'user_id' | 'membership_token'>;

function FamilyChoices({ label, items, isChecked, selected, busy, toggle }: {
  label: string;
  items: ReportOptions['accountIds'];
  isChecked: (id: string) => boolean;
  selected: number;
  busy: boolean;
  toggle: (id: string) => void;
}) {
  const { colors } = useTheme();
  const [search, setSearch] = useState('');
  const [limit, setLimit] = useState(PAGE_SIZE);
  const searchable = items.length > PAGE_SIZE;
  const term = searchable ? search.trim().toLowerCase() : '';
  const shown = term ? items.filter(({ label: name, sublabel }) =>
    name.toLowerCase().includes(term) || sublabel?.toLowerCase().includes(term)) : items;
  return (
    <View role="group" accessibilityLabel={label} className="min-w-0 gap-2 sm:flex-1">
      <View className="flex-row flex-wrap items-center justify-between gap-x-2">
        <Text accessibilityRole="header" aria-level={4} className="text-sm font-semibold text-ink-900 dark:text-ink-50">{label}</Text>
        <Text className="text-xs text-ink-500 dark:text-ink-400">{selected} selected</Text>
      </View>
      {searchable ? <Field accessibilityLabel={'Find ' + label.toLowerCase()} placeholder={'Find ' + label.toLowerCase()}
        value={search} autoCorrect={false} onChangeText={(value) => { setSearch(value); setLimit(PAGE_SIZE); }} /> : null}
      {shown.slice(0, limit).map(({ id, label: name, sublabel }) => {
        const checked = isChecked(id);
        return (
          <Pressable key={id} accessibilityRole="checkbox" accessibilityState={{ checked, disabled: busy }} aria-checked={checked}
            accessibilityLabel={[name, sublabel].filter(Boolean).join(', ')} disabled={busy} onPress={() => toggle(id)}
            className={`min-h-12 flex-row items-center gap-3 rounded-xl border px-3 py-2 ${focus} ${checked
              ? 'border-mint-300 bg-mint-50 dark:border-mint-700 dark:bg-mint-950/70'
              : 'border-ink-200 bg-white hover:bg-ink-50 dark:border-ink-700 dark:bg-ink-900 dark:hover:bg-ink-800'}`}>
            <View className={`h-5 w-5 items-center justify-center rounded-md border ${checked
              ? 'border-mint-700 bg-mint-700 dark:border-mint-400 dark:bg-mint-400'
              : 'border-ink-400 dark:border-ink-500'}`}>
              {checked ? <Ionicons name="checkmark" size={15} color={colors.surface} accessible={false} /> : null}
            </View>
            <View className="min-w-0 flex-1">
              <Text className="text-sm font-medium text-ink-900 dark:text-ink-100">{name}</Text>
              {sublabel ? <Text className="text-xs leading-4 text-ink-600 dark:text-ink-400">{sublabel}</Text> : null}
            </View>
          </Pressable>
        );
      })}
      {!shown.length ? <Text className={detail}>No matches.</Text> : null}
      {shown.length > limit ? <Button label={'Show more ' + label.toLowerCase()} variant="ghost"
        onPress={() => setLimit((count) => count + PAGE_SIZE)} className="self-start" /> : null}
    </View>
  );
}

// The saved-report session outlives its system dialog during a calendar
// recheck. Keep editable choices and in-flight writes here. The final review
// and withdrawal confirmation belong to the visible dialog and never resume.
export function useFamilyReportDraft(client: MinteaClient, { userId, householdId }: { userId: string; householdId: string }) {
  const queryClient = useQueryClient();
  const queryKey = ['reports', 'family-list', userId, householdId] as const;
  const writing = useRef(false);
  const [review, setReview] = useState(false);
  const [name, setName] = useState('');
  const [accountIds, setAccountIds] = useState<string[]>([]);
  const [recipients, setRecipients] = useState<Recipient[]>([]);
  const [notice, setNotice] = useState<string | null>(null);

  function resetReview() {
    setReview(false);
    setName('');
    setAccountIds([]);
    setRecipients([]);
  }

  function finish() { writing.current = false; }
  const publish = useMutation({
    networkMode: 'always', retry: false, gcTime: 0,
    mutationFn: ({ reviewed, reviewedName, audience }: { reviewed: ReportView; reviewedName: string; audience: Recipient[] }) =>
      publishFamilyReport(client, householdId, reviewedName, reviewed, audience),
    onSuccess: async (_, { audience }) => {
      resetReview();
      setNotice(`View published to ${audience.length} ${audience.length === 1 ? 'recipient' : 'recipients'}.`);
      await queryClient.invalidateQueries({ queryKey });
    },
    onError: async (error: Error & { code?: string }) => {
      if (error.code === '40001') {
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ['reports', 'family-recipients', userId, householdId] }),
          queryClient.invalidateQueries({ queryKey: ['accounts'] }),
        ]);
      }
    },
    onSettled: finish,
  });
  const withdraw = useMutation({
    networkMode: 'always', retry: false, gcTime: 0,
    mutationFn: (id: string) => withdrawFamilyReport(client, householdId, id),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey });
      setNotice('Family view withdrawn.');
    },
    onSettled: finish,
  });
  const busy = publish.isPending || withdraw.isPending;
  function publishReview(view: ReportView) {
    if (busy || writing.current) return;
    writing.current = true;
    publish.mutate({ reviewed: view, reviewedName: name, audience: recipients });
  }
  function withdrawView(id: string, done: () => void) {
    if (busy || writing.current) return;
    writing.current = true;
    withdraw.mutate(id, { onSuccess: done });
  }

  return {
    review, setReview, resetReview, name, setName, accountIds, setAccountIds,
    recipients, setRecipients, notice, setNotice, publish, withdraw, busy, publishReview, withdrawView,
  };
}

export function FamilyReports({ client, scope, view, accounts, categories, tags, open, draft, back, canPublish }: {
  back: Ref<() => boolean>;
  client: MinteaClient;
  scope: { userId: string; householdId: string };
  view: ReportView;
  accounts: ReportOptions['accountIds'];
  categories: ReportOptions['categoryIds'];
  tags: ReportOptions['tagIds'];
  open: (id: string) => void;
  draft: ReturnType<typeof useFamilyReportDraft>;
  canPublish: boolean;
}) {
  const {
    review, setReview, resetReview, name, setName, accountIds, setAccountIds,
    recipients, setRecipients, notice, setNotice, publish, withdraw, busy, publishReview, withdrawView,
  } = draft;
  const queryKey = ['reports', 'family-list', scope.userId, scope.householdId] as const;
  const reports = useQuery({ queryKey, queryFn: ({ signal }) => fetchFamilyReports(client, scope.householdId, undefined, signal),
    retry: false, gcTime: 0, refetchOnMount: 'always', refetchOnWindowFocus: 'always' });
  const members = useQuery({ queryKey: ['reports', 'family-recipients', scope.userId, scope.householdId],
    queryFn: ({ signal }) => fetchFamilyReportRecipients(client, scope.householdId, signal),
    retry: false, gcTime: 0, refetchOnMount: 'always', refetchOnWindowFocus: 'always' });

  const [confirming, setConfirming] = useState(false);
  const reviewTitle = useRef<Text>(null);
  const nameInput = useRef<TextInput>(null);
  const shareAction = useRef<View>(null);
  const status = useRef<Text>(null);
  const withdrawalCancel = useRef<View>(null);
  const withdrawActions = useRef(new Map<string, View>());
  const [removing, setRemoving] = useState<string | null>(null);
  const [attempted, setAttempted] = useState(false);
  const [selectionNotice, setSelectionNotice] = useState<string | null>(null);
  useEffect(() => {
    if (review) return focusReportControl(reviewTitle);
    if (removing) return focusReportControl(withdrawalCancel);
    if (notice) return focusReportControl(status);
  }, [review, confirming, notice, removing]);
  const selectedInReport = new Set(view.filters.accountIds);
  const eligible = accounts.filter(({ id }) => !selectedInReport.size || selectedInReport.has(id));
  const availableAccounts = new Set(eligible.map(({ id }) => id));
  const copy = createFamilyReportView(view, accountIds, availableAccounts);
  const availableRecipients = members.data ?? [];
  const recipientOptions = availableRecipients.map(({ user_id, display_name, email }) => ({
    id: user_id, label: display_name?.trim() || email || 'Family member',
    sublabel: display_name?.trim() && email ? email : undefined,
  }));
  const activeTokens = new Map(availableRecipients.map(({ user_id, membership_token }) => [user_id, membership_token]));
  const currentAccounts = accountIds.filter((id) => availableAccounts.has(id));
  const currentRecipients = recipients.filter(({ user_id, membership_token }) => activeTokens.get(user_id) === membership_token);
  const accountChanged = currentAccounts.length !== accountIds.length;
  const recipientChanged = currentRecipients.length !== recipients.length;
  const selectedCategories = view.filters.categoryIds.map((id) => categories.find((category) => category.id === id)?.label);
  const selectedTags = view.filters.tagIds.map((id) => tags.find((tag) => tag.id === id)?.label);
  const blocked = !canPublish ? 'Verify the current report and reopen Saved reports to share its settings.'
    : members.isPaused ? 'Connect to check Family membership.'
    : members.isError ? 'Couldn’t verify your Family recipients.'
    : members.isPending || members.isFetching ? 'Checking Family membership…'
      : !availableRecipients.length ? 'Add another Family member to publish a report.'
        : view.filters.merchantIds.length || view.grouping === 'merchant' ? 'Choose another grouping and clear merchant filters to share this view.'
          : !eligible.length ? selectedInReport.size ? 'The report’s selected accounts aren’t shared with Family.'
            : 'Share an account with Family from Accounts first.'
            : selectedCategories.some((label) => !label) || selectedTags.some((label) => !label) ? 'Review the unavailable filters before sharing.' : null;
  const invalid = blocked ?? (accountChanged || recipientChanged ? 'The available accounts or recipients changed. Review your selections.'
    : !accountIds.length && !recipients.length ? 'Choose at least one account and one recipient.'
      : !accountIds.length ? 'Choose at least one account.'
        : !recipients.length ? 'Choose at least one recipient.'
          : !name.trim() ? 'Enter a name for this view.'
            : !copy ? 'Review the selected accounts and filters.' : null);

  useEffect(() => {
    if (!review || invalid) setConfirming(false);
    if (!review) {
      setAttempted(false);
      setSelectionNotice(null);
    }
  }, [review, invalid]);

  function toggleAccount(id: string) {
    if (busy) return;
    setSelectionNotice(null);
    publish.reset();
    if (accountIds.includes(id)) setAccountIds((ids) => ids.filter((selected) => selected !== id));
    else if (accountIds.length >= MAX_FAMILY_REPORT_ACCOUNTS) setSelectionNotice(`Choose up to ${MAX_FAMILY_REPORT_ACCOUNTS} accounts.`);
    else setAccountIds((ids) => [...ids, id]);
  }

  function toggleRecipient(id: string) {
    if (busy) return;
    publish.reset();
    const token = activeTokens.get(id);
    if (!token) return;
    setRecipients((previous) => {
      const selected = previous.find(({ user_id }) => user_id === id);
      const others = previous.filter(({ user_id }) => user_id !== id);
      return selected?.membership_token === token ? others : [...others, { user_id: id, membership_token: token }];
    });
  }

  function stepBack() {
    if (busy) return true;
    if (removing) {
      const action = withdrawActions.current.get(removing);
      setRemoving(null);
      withdraw.reset();
      if (action) focusReportControl({ current: action });
      return true;
    }
    if (!review) return false;
    publish.reset();
    if (confirming) setConfirming(false);
    else {
      resetReview();
      focusReportControl(shareAction);
    }
    return true;
  }

  useImperativeHandle(back, () => stepBack);

  function submit() {
    if (busy) return;
    setAttempted(true);
    if (invalid || !copy) {
      if (!name.trim() && !confirming && accountIds.length && recipients.length) nameInput.current?.focus();
      return;
    }
    if (!confirming) setConfirming(true);
    else publishReview(copy);
  }

  return (
    <View className="gap-4">
      {review ? (
        <View className="gap-4 rounded-2xl border border-ink-200 bg-ink-50/70 p-3.5 dark:border-ink-700 dark:bg-ink-950/50 sm:p-4">
          <View className="gap-1">
            <Text ref={reviewTitle} tabIndex={-1} accessibilityRole="header" aria-level={3} className="text-base font-semibold text-ink-900 dark:text-ink-50">
              {confirming ? 'Review who can open this report' : 'Share a Family view'}
            </Text>
            <Text className={detail}>{reportPeriodLabel(view.period)} · {view.currency} · Grouped by {view.grouping}</Text>
            {selectedCategories.length ? <Text className={detail}>Categories · {selectedCategories.join(', ')}</Text> : null}
            {selectedTags.length ? <Text className={detail}>Tags · {selectedTags.join(', ')}</Text> : null}
          </View>
          {confirming && !invalid ? (
            <View className="gap-3 rounded-xl border border-ink-200 bg-white p-4 dark:border-ink-700 dark:bg-ink-900">
              <Text className="text-base font-semibold text-ink-900 dark:text-ink-50">{name.trim()}</Text>
              <View className="gap-1">
                <Text className="text-xs font-semibold text-ink-500 dark:text-ink-400">Shared accounts</Text>
                {eligible.filter(({ id }) => accountIds.includes(id)).map(({ id, label, sublabel }) =>
                  <Text key={id} className={detail}>{[label, sublabel].filter(Boolean).join(' · ')}</Text>)}
              </View>
              <View className="gap-1">
                <Text className="text-xs font-semibold text-ink-500 dark:text-ink-400">Visible to</Text>
                {recipientOptions.filter(({ id }) => recipients.some((entry) => entry.user_id === id)).map(({ id, label, sublabel }) =>
                  <Text key={id} className={detail}>{[label, sublabel].filter(Boolean).join(' · ')}</Text>)}
              </View>
            </View>
          ) : null}
          {!blocked && !confirming ? (
            <View className="gap-4 sm:flex-row sm:items-start">
              <FamilyChoices label="Accounts" items={eligible} selected={currentAccounts.length} busy={busy}
                isChecked={(id) => accountIds.includes(id)} toggle={toggleAccount} />
              <FamilyChoices label="Recipients" items={recipientOptions} selected={currentRecipients.length} busy={busy}
                isChecked={(id) => recipients.some(({ user_id, membership_token }) => user_id === id && activeTokens.get(id) === membership_token)}
                toggle={toggleRecipient} />
            </View>
          ) : null}
          {!blocked && !confirming ? <Field ref={nameInput} label="View name" value={name} maxLength={60} editable={!busy} placeholder="Household spending"
            onChangeText={(value) => { setName(value); publish.reset(); }} returnKeyType="done" onSubmitEditing={submit} /> : null}
          {!blocked && !confirming && (accountChanged || recipientChanged) ? (
            <Button label="Remove unavailable selections" variant="ghost" disabled={busy} className="self-start" onPress={() => {
              setAccountIds(currentAccounts);
              setRecipients(currentRecipients);
              publish.reset();
            }} />
          ) : null}
          <Text accessibilityLiveRegion="polite" className={attempted && invalid ? 'text-sm text-negative dark:text-red-300' : detail}>
            {selectionNotice ?? invalid ?? (confirming
              ? 'The report updates as activity changes. You can withdraw it from Saved reports at any time.'
              : 'Review the shared accounts and recipients before publishing.')}
          </Text>
          {publish.error ? <ErrorNotice message={publish.error.message} /> : null}
          <View className="flex-row flex-wrap gap-2">
            <Button label={confirming ? 'Publish Family view' : 'Review sharing'} variant={invalid ? 'secondary' : 'primary'}
              disabled={busy || !!blocked || (confirming && !!invalid)} loading={publish.isPending} onPress={submit} />
            <Button label={confirming ? 'Edit sharing' : 'Cancel'} variant="ghost" disabled={busy} onPress={stepBack} />
            {members.isError ? <Button label="Retry recipients" variant="ghost" disabled={busy} onPress={() => { void members.refetch(); }} /> : null}
          </View>
        </View>
      ) : view.analysis === 'business' ? (
        <Text className={detail}>Business and rental statements are saved under Personal.</Text>
      ) : (
        <View className="gap-2">
          <Button ref={shareAction} label="Share current view" variant="secondary" className="self-start" disabled={busy || !!removing || !canPublish}
            onPress={() => { setNotice(null); setReview(true); }} />
          {blocked ? <Text className={detail}>{blocked}</Text> : null}
        </View>
      )}
      {notice ? <Text ref={status} tabIndex={-1} accessibilityLiveRegion="polite" className="text-sm text-mint-700 dark:text-mint-300">{notice}</Text> : null}

      {!review ? <>
        <Text accessibilityRole="header" aria-level={3} className="text-sm font-semibold text-ink-900 dark:text-ink-50">Shared views</Text>
        {reports.isPaused ? <ErrorNotice message="Connect to check shared views." />
          : reports.isPending ? <Skeleton className="h-20" rounded="2xl" />
          : reports.isError ? <ErrorNotice message="Family reports couldn’t load." onRetry={() => { void reports.refetch(); }} />
            : reports.data.length ? <ReportList items={reports.data}>{(report) => (
              <View key={report.id} className="gap-2 border-b border-ink-100 pb-2 dark:border-ink-800">
                <View className="flex-row items-center gap-3">
                  <Pressable accessibilityRole="button" accessibilityLabel={`Open Family report ${report.name}`}
                    disabled={!report.view || busy} onPress={() => open(report.id)}
                    className={`min-h-11 min-w-0 flex-1 justify-center rounded-lg px-1 hover:bg-ink-50 dark:hover:bg-ink-800 ${focus}`}>
                    <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">{report.name}</Text>
                    <Text className={detail}>{report.view ? `${reportPeriodLabel(report.view.period)} · ${report.view.currency}` : 'An account or filter is unavailable'}</Text>
                  </Pressable>
                  {report.mine ? <IconButton ref={(node) => {
                    if (node) withdrawActions.current.set(report.id, node);
                    else withdrawActions.current.delete(report.id);
                  }} name="trash-outline" label={`Withdraw ${report.name}`} disabled={busy}
                    onPress={() => { setNotice(null); withdraw.reset(); setRemoving(report.id); }} /> : null}
                </View>
                {removing === report.id ? (
                  <View className="gap-2 rounded-xl bg-ink-50 p-2.5 dark:bg-ink-800">
                    <Text className={detail}>Withdraw access to this view?</Text>
                    <View className="flex-row flex-wrap gap-2">
                      <Button label="Withdraw view" variant="danger" loading={withdraw.isPending} disabled={busy} onPress={() => withdrawView(report.id, () => setRemoving(null))} />
                      <Button ref={withdrawalCancel} label="Cancel" variant="ghost" disabled={busy} onPress={stepBack} />
                    </View>
                    {withdraw.error ? <ErrorNotice message={withdraw.error.message} /> : null}
                  </View>
                ) : null}
              </View>
            )}</ReportList> : <Text className={detail}>No shared views yet.</Text>}
      </> : null}
    </View>
  );
}
