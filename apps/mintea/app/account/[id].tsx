import { useCallback, useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Keyboard, Platform, Pressable, ScrollView, Text, type TextInput, View } from 'react-native';
import { Switch } from '../../components/Switch';
import { useIsFocused, useLocalSearchParams, useNavigation, useRoute, useRouter } from 'expo-router';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  accountsWithInstitutionsQuery,
  BALANCE_REFRESH_UNAVAILABLE_DETAIL,
  BALANCE_REFRESH_UNAVAILABLE_LABEL,
  canConfirmManualAccountBalance,
  canReconcileManualAccount,
  formatPlaidPhoneNumber,
  formatMoney,
  hasCardLimit,
  removeReviewedManualAccount,
  type ManualAccountRemovalReview,
  isManualAccountCurrency,
  manualAccountAmountInput,
  manualActivityAccounts,
  needsReconnect,
  PLAID_SETUP_PENDING_DETAIL,
  PLAID_SETUP_PENDING_LABEL,
  profileQuery,
  reviewAccountEdits,
  reviewManualCardLimit,
  disconnectPlaidItem,
  removePlaidAccount,
  type PlaidDisconnectMode,
  saveManualAccount,
  saveManualCardAccount,
  softDeleteAccount,
  updateAccount,
  type AccountRow,
} from '@mintea/core';

import { AccountSummary, AccountShortcut } from '../../components/AccountSummary';
import { ConfirmManualBalance } from '../../components/accounts/ConfirmManualBalance';
import { ManualRemovalDialog } from '../../components/ManualRemovalDialog';
import { normalizeOpeningBalance } from '../../lib/manualAccountEntry';
import { useAuth, useClient } from '../../lib/auth';
import { bankConnectionIntent, bankConnectionsHref } from '../../lib/bankConnectionNavigation';
import { useTheme } from '../../lib/theme';
import {
  Badge,
  Button,
  Card,
  Divider,
  ErrorNotice,
  Field,
  Loading,
  ModalHeader,
  Screen,
  SettingRow,
} from '../../components/ui';
import { RequireAuth } from '../../components/RequireAuth';
import { useDraftExit } from '../../components/useDraftExit';
import type { AccountAccessReceipt } from '../../lib/accountAccess';
import { useAccountAccess, useAccountFormReceipt } from '../../lib/accountAccessBoundary';
import { accountChoiceLabel } from '../../lib/accountDisambiguation';
import { csvImportDestinationIdentity } from '../../lib/csvImportChecklist';
import { useConfirmedAccountQualifiers } from '../../lib/useAccountDisambiguation';
import { useDismiss } from '../../lib/useDismiss';
import { useEvidenceFocus } from '../../lib/useEvidenceFocus';
import { useRememberRemovedAccountFocus, useRouteModal } from '../../lib/routeModal';
import { LinkAccountButton } from '../../components/PlaidLink';
import { DisconnectBank } from '../../components/settings/DisconnectBank';
import { PropertyCard } from '../../components/PropertyCard';
import { AccountVisibilityReview } from '../../components/family/FamilyVisibility';

type DisconnectReview = { itemId: string; expectedLastAccountId?: string };
type AccountDraft = {
  id: string;
  updatedAt: string;
  name: string;
  balance: string;
  currency: string;
  limitCents: number | null;
};
type AccountSwitch = 'is_hidden' | 'include_in_net_worth';
type AccountSwitchChange = {
  accountId: string;
  expectedUpdatedAt: string;
  field: AccountSwitch;
  value: boolean;
};

const switchLabels = {
  is_hidden: 'Hide from Accounts',
  include_in_net_worth: 'Include in net worth',
};

function AccountDetail({ id, reviewBalance }: { id: string; reviewBalance: boolean }) {
  const client = useClient();
  const router = useRouter();
  const navigation = useNavigation();
  const openModal = useRouteModal();
  const rememberRemovedAccountFocus = useRememberRemovedAccountFocus();
  const { session, sessionScope, isCurrentSession } = useAuth();
  const { key: routeKey } = useRoute();
  const access = useAccountAccess();
  const dismiss = useDismiss('/(tabs)/accounts');
  const queryClient = useQueryClient();
  const { colors } = useTheme();
  const focused = useIsFocused();
  const { completed: done, finish, take } = useAccountFormReceipt(id);
  function finishWrite() {
    finish();
    return queryClient.invalidateQueries();
  }
  const saving = useRef(false);
  const toggling = useRef(false);
  const removing = useRef(false);
  const nameInput = useRef<TextInput>(null);
  const balanceInput = useRef<TextInput>(null);
  const limitInput = useRef<TextInput>(null);
  const removeButton = useRef<View>(null);
  const scroll = useRef<ScrollView>(null);
  const [propertyState, setPropertyState] = useState({ editing: false, dirty: false, busy: false });
  const [refreshing, setRefreshing] = useState(false);

  const accountQuery = accountsWithInstitutionsQuery(client);
  const accounts = useQuery({ ...accountQuery, refetchOnMount: 'always' });
  const profile = useQuery({ ...profileQuery(client), refetchOnMount: 'always' });
  const accountQualifiers = useConfirmedAccountQualifiers(accounts, profile, session?.user.id);
  const account = accounts.data?.find((candidate) => candidate.id === id);
  const loadingAccount = !accounts.isPaused &&
    (reviewBalance ? !accounts.isFetchedAfterMount && !accounts.isError : accounts.isPending);
  const recordActivityButton = useRef<View>(null);
  const activityButton = useRef<View>(null);
  const statementsButton = useRef<View>(null);
  const importButton = useRef<View>(null);
  const historyButton = useRef<View>(null);
  const reconcileButton = useRef<View>(null);
  const holdingsButton = useRef<View>(null);
  const heading = useRef<Text>(null);
  const nativeTarget = useCallback((route: string) => {
    if (route === 'activity') return activityButton.current ?? undefined;
    if (route === 'history') return historyButton.current ?? undefined;
    if (route === 'reconcile') return reconcileButton.current ?? undefined;
    if (route === 'statement') return statementsButton.current ?? undefined;
    if (route === 'import') return importButton.current ?? undefined;
  }, []);
  const { remember } = useEvidenceFocus(
    `${session?.user.id ?? ''}:${profile.data?.household_id ?? ''}:${id}`,
    !done && !accounts.isPending, heading, nativeTarget,
  );

  function openAccountEvidence(route: 'history' | 'reconcile' | 'statement', opener: View | null) {
    if (Platform.OS !== 'web') remember(route);
    openModal({ pathname: `/account/${route}`, params: { id } }, opener, () => heading.current);
  }

  const [name, setName] = useState('');
  const [balance, setBalance] = useState('');
  const [limit, setLimit] = useState('');
  const [draft, setDraft] = useState<AccountDraft | null>(null);
  const [reloadNeeded, setReloadNeeded] = useState(false);
  const [visibilityBusy, setVisibilityBusy] = useState(false);
  const [confirmationBusy, setConfirmationBusy] = useState(false);
  const [balanceSaved, setBalanceSaved] = useState(false);
  const [destructiveAction, setDestructiveAction] = useState<
    'account' | DisconnectReview | null
  >(null);
  const disconnectReview = destructiveAction === 'account' ? null : destructiveAction;
  const [error, setError] = useState<string | null>(null);

  const linkedAccounts =
    account?.plaid_item_id
      ? (accounts.data ?? []).filter(
          (candidate) => candidate.plaid_item_id === account.plaid_item_id,
        )
      : [];

  function loadDraft(next: AccountRow) {
    const initial = Number.isSafeInteger(next.current_balance_cents)
      ? manualAccountAmountInput(next.current_balance_cents, next.is_asset) : '';
    const limitCents = hasCardLimit(next) ? next.limit_cents : null;
    setDraft({ id: next.id, updatedAt: next.updated_at, name: next.name, balance: initial, currency: next.currency, limitCents });
    setName(next.name);
    setBalance(initial);
    setLimit(limitCents === null ? '' : manualAccountAmountInput(limitCents, true));
    setReloadNeeded(false);
  }

  const ownsAccount = Boolean(account && account.owner_user_id === session?.user.id);
  const canEditLimit = Boolean(account && ownsAccount && account.is_manual && account.type === 'credit' && !account.is_asset &&
    !account.plaid_item_id && !account.plaid_account_id && !account.deleted_at && !account.merged_into_account_id &&
    isManualAccountCurrency(account.currency));
  const limitEdit = canEditLimit && draft?.id === id ?
    reviewManualCardLimit(draft.limitCents, limit, normalizeOpeningBalance(limit)) : null;
  const edits = draft && draft.id === id ? reviewAccountEdits(draft, name, normalizeOpeningBalance(balance)) : null;
  const editing = Boolean(edits?.dirty || limitEdit?.dirty);
  // Keep a changed draft tied to its original revision. An untouched form
  // should follow the current account after a refresh, import or value edit.
  useEffect(() => {
    if (account && (draft?.id !== account.id ||
        (!editing && !destructiveAction && account.updated_at !== draft.updatedAt))) {
      loadDraft(account);
    }
  }, [account, draft, editing, destructiveAction]);

  async function reloadDraft() {
    if (refreshing) return;
    setRefreshing(true);
    const result = await accounts.refetch();
    setRefreshing(false);
    if (result.isError) {
      setError('Could not reload this account. Try again.');
      return;
    }
    const refreshed = result.data?.find((entry) => entry.id === id);
    if (refreshed) {
      loadDraft(refreshed);
      toggle.reset();
      setError(null);
    }
  }

  const save = useMutation({
    networkMode: 'always',
    mutationFn: async () => {
      if (!account || !draft || draft.id !== account.id) throw new Error('Account not found');
      if (!edits || edits.invalidName) throw new Error('Account name is required.');
      if (edits.invalidBalance) throw new Error('Enter a valid balance.');
      if (limitEdit?.invalid) throw new Error('Enter a positive credit limit or leave it empty.');
      if (account.is_manual && account.type !== 'real_estate') {
        const reviewed = { id: account.id, updated_at: draft.updatedAt, currency: draft.currency, is_asset: account.is_asset };
        if (limitEdit?.limitCents !== undefined) {
          await saveManualCardAccount(client, reviewed, { ...edits.changes, limitCents: limitEdit.limitCents });
        } else if (edits.dirty) await saveManualAccount(client, reviewed, edits.changes);
        return;
      }

      if (edits.changes.name !== undefined) {
        if (account.type === 'real_estate' && account.owner_user_id !== session?.user.id) {
          throw new Error('Only the owner can rename a property.');
        }
        await updateAccount(client, account.id, { name: edits.changes.name }, draft.updatedAt);
      }
    },
    onSuccess: finishWrite,
    onError: (caught: Error & { code?: string }) => {
      saving.current = false;
      setReloadNeeded(caught.code === '40001' || caught.message.includes('changed while you were editing'));
      setError(caught.message);
      scroll.current?.scrollTo({ y: 0, animated: false });
    },
  });

  const toggle = useMutation({
    networkMode: 'always',
    mutationFn: ({ accountId, expectedUpdatedAt, field, value }: AccountSwitchChange) =>
      updateAccount(client, accountId, { [field]: value }, expectedUpdatedAt),
    onMutate: () => setError(null),
    onSuccess: (updated, change) => {
      // Track our own write before the refreshed query arrives.
      setDraft((current) => current?.id === updated.id && current.updatedAt === change.expectedUpdatedAt
        ? { ...current, updatedAt: updated.updated_at } : current);
      return queryClient.invalidateQueries();
    },
    onError: (caught: Error & { code?: string }) => {
      setReloadNeeded(caught.code === '40001' || caught.message.includes('changed while you were editing'));
    },
    onSettled: () => { toggling.current = false; },
  });

  const switchChange = toggle.variables?.accountId === account?.id ? toggle.variables : undefined;
  // A refresh can return an account that has changed again since our write.
  const switchSaved = Boolean(switchChange && toggle.isSuccess && account && toggle.data?.id === account.id &&
    toggle.data.updated_at === account.updated_at && toggle.data[switchChange.field] === switchChange.value &&
    account[switchChange.field] === switchChange.value && !editing && !propertyState.editing);
  const resetToggle = toggle.reset;
  useEffect(() => {
    if (toggle.isSuccess && !switchSaved) resetToggle();
  }, [toggle.isSuccess, switchSaved, resetToggle]);

  const removeAccount = useMutation({
    networkMode: 'always',
    mutationFn: async ({ review }: { review: ManualAccountRemovalReview | null; focusReceipt?: AccountAccessReceipt }) => {
      if (!account || account.owner_user_id !== session?.user.id) throw new Error('Only the account owner can remove it.');

      if (account.plaid_item_id) {
        const { outcome } = await removePlaidAccount(client, account.id, account.plaid_item_id);
        if (outcome === 'requires-disconnect') {
          return { outcome, review: { itemId: account.plaid_item_id, expectedLastAccountId: account.id } };
        }
        return { outcome };
      }
      if (account.is_manual && account.type !== 'real_estate') {
        if (!review || review.account_updated_at !== account.updated_at) throw new Error('Review the latest account first.');
        await removeReviewedManualAccount(client, account.id, review);
      } else {
        if (review) throw new Error('This account changed. Review its current details.');
        await softDeleteAccount(client, account.id);
      }
      return { outcome: 'removed' as const };
    },
    onSuccess: async (result, { focusReceipt }) => {
      if (result.outcome === 'removed') {
        if (focusReceipt) rememberRemovedAccountFocus(focusReceipt);
        const refreshing = finishWrite();
        if (focusReceipt) void access?.monitor.verifyAfterReturn();
        return refreshing;
      }
      await queryClient.invalidateQueries();
      setDestructiveAction(result.review);
    },
    onSettled: () => { removing.current = false; },
  });

  const disconnectInstitution = useMutation({
    networkMode: 'always',
    mutationFn: async ({ mode, review }: { mode: PlaidDisconnectMode; review: DisconnectReview }) => {
      if (!account || account.owner_user_id !== session?.user.id) {
        throw new Error('Only the connection owner can disconnect it.');
      }
      // A completed disconnect can detach the account before its receipt is retried.
      if ((account.plaid_item_id && account.plaid_item_id !== review.itemId) ||
          (review.expectedLastAccountId && account.id !== review.expectedLastAccountId)) {
        throw new Error('This connection has changed. Reload it before disconnecting.');
      }
      return disconnectPlaidItem(client, review.itemId, mode, { expectedLastAccountId: review.expectedLastAccountId });
    },
    onSuccess: finishWrite,
    onError: () => queryClient.invalidateQueries(),
  });

  const manualRemoval = Boolean(account?.is_manual && !account.plaid_item_id && account.type !== 'real_estate');
  const otherAccountWork = refreshing || save.isPending || toggle.isPending || removeAccount.isPending ||
    disconnectInstitution.isPending || propertyState.busy || confirmationBusy;
  const working = otherAccountWork || visibilityBusy;
  const stale = Boolean(editing && account && draft?.updatedAt !== account.updated_at);
  const accountBlocked = reloadNeeded || stale || done;
  const accountBusy = working || accountBlocked;
  const settingsBusy = accountBusy || destructiveAction !== null || propertyState.editing;
  const canRename = account?.type !== 'real_estate' || ownsAccount;
  const canEditBalance = Boolean(account?.is_manual && account.type !== 'real_estate' &&
    Number.isSafeInteger(account.current_balance_cents) && isManualAccountCurrency(account.currency));
  const canConfirmBalance = canEditBalance && account && session && canConfirmManualAccountBalance(account, session.user.id);
  const balanceReviewBlocked = reviewBalance && (accounts.isFetching || accounts.isError || accounts.isPaused);
  const parsedBalance = edits?.changes.balanceCents;
  const invalidBalance = edits?.invalidBalance ?? false;
  const canSave = !reviewBalance && canRename && !settingsBusy && editing && !invalidBalance && !limitEdit?.invalid && Boolean(name.trim());

  function submit() {
    if (settingsBusy || saving.current || toggling.current || removing.current) return;
    if (!name.trim()) { nameInput.current?.focus(); return; }
    if (invalidBalance) { balanceInput.current?.focus(); return; }
    if (limitEdit?.invalid) { limitInput.current?.focus(); return; }
    if (!canSave) return;
    saving.current = true;
    Keyboard.dismiss();
    setError(null);
    save.mutate();
  }

  function changeSwitch(field: AccountSwitch, value: boolean) {
    if (settingsBusy || editing || saving.current || toggling.current || removing.current ||
        !account || draft?.id !== account.id || account[field] === value) return;
    toggling.current = true;
    toggle.mutate({ accountId: account.id, expectedUpdatedAt: draft.updatedAt, field, value });
  }

  function remove(review: ManualAccountRemovalReview | null) {
    if (accountBusy || saving.current || toggling.current || removing.current || editing || !ownsAccount ||
        destructiveAction !== 'account' || Boolean(review) !== manualRemoval) return;
    removing.current = true;
    const focusReceipt = Platform.OS === 'web' && review && access?.managed && access.status === 'ready' &&
      accounts.data?.length === 1 && session && account ? {
        accountId: account.id, viewer: session.user.id, householdId: account.household_id, revision: access.revision, sessionScope,
      } : undefined;
    removeAccount.mutate({ review, focusReceipt });
  }

  function startDisconnectReview() {
    if (!account?.plaid_item_id) return;
    setDestructiveAction({
      itemId: account.plaid_item_id,
      expectedLastAccountId: linkedAccounts.length === 1 ? account.id : undefined,
    });
  }

  function cancelRemoval() {
    if (working || removing.current) return;
    disconnectInstitution.reset();
    removeAccount.reset();
    setDestructiveAction(null);
    if (Platform.OS === 'web') requestAnimationFrame(() => removeButton.current?.focus());
  }

  const exit = useDraftExit({
    dirty: Boolean(account && !done && !(reviewBalance && balanceSaved) && (editing || propertyState.dirty)),
    busy: working,
    dismiss,
    onEscape: destructiveAction ? cancelRemoval : undefined,
    onSave: reviewBalance || settingsBusy ? undefined : submit,
    message: reviewBalance ? 'Your balance change hasn’t been saved.'
      : propertyState.editing ? 'Your unsaved property changes will be cleared.'
      : 'Your account edits haven’t been saved.',
  });

  useEffect(() => {
    if (done && focused && !working && take()) dismiss();
  }, [done, focused, working, dismiss, take]);

  const announcedBalanceReview = useRef(false);
  useEffect(() => {
    if (!reviewBalance || loadingAccount || !focused || done || announcedBalanceReview.current) return;
    const frame = requestAnimationFrame(() => {
      if (!heading.current || announcedBalanceReview.current) return;
      announcedBalanceReview.current = true;
      if (Platform.OS !== 'web') AccessibilityInfo.sendAccessibilityEvent(heading.current, 'focus');
      else if (document.activeElement === document.body || document.activeElement === document.documentElement) heading.current.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [reviewBalance, loadingAccount, focused, done]);

  if (done) return <Loading />;
  if (loadingAccount || !account || (reviewBalance && !canConfirmBalance)) {
    return (
      <Screen>
        <ModalHeader title={reviewBalance ? 'Update balance' : 'Account details'} titleRef={heading} onClose={exit.close} closeDisabled={working} />
        {loadingAccount ? <Loading label="Loading account details…" />
          : accounts.isError ? <ErrorNotice message="The account couldn’t load." onRetry={() => void accounts.refetch()} />
            : accounts.isPaused ? <ErrorNotice message={reviewBalance ? 'Reconnect to review this balance.' : 'Reconnect to load this account.'} />
              : <ErrorNotice message={account ? 'Balance confirmation is unavailable for this account.' : 'This account is no longer available.'} />}
      </Screen>
    );
  }

  const accountLabel = accountChoiceLabel(account, accountQualifiers);
  const accountError = error || stale ? (
    <ErrorNotice message={stale ? 'This account changed while you were editing. Reload to see the latest details.' : error!}
      onRetry={(reloadNeeded || stale) && !working ? () => exit.confirmReset(() => { void reloadDraft(); }) : undefined} />
  ) : null;
  if (reviewBalance && session) {
    return (
      <Screen>
        <ModalHeader title="Update balance" titleRef={heading} onClose={exit.close} closeDisabled={working} />
        {exit.confirmation}
        <ScrollView contentContainerClassName="p-4 pb-16 sm:p-6" keyboardShouldPersistTaps="handled"
          automaticallyAdjustKeyboardInsets={Platform.OS === 'ios'}>
          <Card className="gap-3 p-4 sm:max-w-[480px]">
            <Text accessibilityRole="header" aria-level={2} className="text-lg font-semibold text-ink-900 dark:text-ink-50">{accountLabel}</Text>
            {!balanceSaved && !confirmationBusy ? accountError : null}
            {accounts.isError ? <ErrorNotice message="The latest balance couldn’t load." onRetry={() => void accounts.refetch()} />
              : accounts.isPaused ? <ErrorNotice message="Reconnect to review this balance." /> : null}
            <ConfirmManualBalance key={account.id} account={account} client={client} viewerId={session.user.id} reader={sessionScope}
              disabled={settingsBusy || balanceReviewBlocked || draft?.updatedAt !== account.updated_at}
              edit={{ value: balance, changedCents: parsedBalance, invalid: invalidBalance, onChange: setBalance,
                onSaved: () => setBalanceSaved(true) }}
              onBusy={setConfirmationBusy} refreshAccount={accounts.refetch} onDone={exit.close} />
          </Card>
        </ScrollView>
      </Screen>
    );
  }

  const unsupported = account.institution?.unsupported;
  const balanceRefreshUnsupported = account.institution?.balanceRefreshUnsupported;
  const setupPending = ownsAccount && account.institution?.setupPending;
  const liveBank = account.institution?.environment !== 'sandbox';
  const broken = needsReconnect(account);
  const reviewNotice = setupPending ? {
    label: PLAID_SETUP_PENDING_LABEL,
    detail: liveBank ? 'Finishing live bank setup is paused. Review the connection in Bank settings.' : PLAID_SETUP_PENDING_DETAIL,
  }
    : balanceRefreshUnsupported ? { label: BALANCE_REFRESH_UNAVAILABLE_LABEL, detail: BALANCE_REFRESH_UNAVAILABLE_DETAIL } : null;
  const reviewConnectionId = (reviewNotice || (broken && liveBank)) && ownsAccount && profile.isSuccess &&
    !profile.isPaused && !profile.isPlaceholderData && profile.data.id === session?.user.id &&
    profile.data.household_id === account.household_id ? account.plaid_item_id : null;
  const shortcutsLocked = settingsBusy || editing;
  const canRecordActivity = session && manualActivityAccounts([account], account.household_id, session.user.id).eligible.length > 0;
  const canImportStatement = ownsAccount && canRecordActivity;
  const supportedStatementAccount = account.type === 'depository' || account.type === 'credit';
  const canImportManualStatement = canImportStatement && account.is_manual && supportedStatementAccount;
  const canSuggestStatementDestination = access?.managed && profile.isSuccess && !profile.isPaused && !profile.isPlaceholderData &&
    profile.data.id === session?.user.id && profile.data.household_id === account.household_id;
  const canImportAfterReconnect = canImportStatement && supportedStatementAccount && !account.is_manual &&
    account.plaid_item_id && canSuggestStatementDestination && access.status === 'ready' &&
    accounts.isSuccess && accounts.isFetchedAfterMount && !accounts.isFetching && !accounts.isPaused && !accounts.isPlaceholderData;
  const openStatementImport = (opener: unknown, requireDestination = false) => {
    if (!focused || !navigation.isFocused() || shortcutsLocked || saving.current || toggling.current || removing.current ||
        !session || !isCurrentSession()) return;
    const verified = canSuggestStatementDestination ? access?.monitor.getSnapshot() : undefined;
    const current = verified?.status === 'ready' && verified.revision === access?.revision ? verified : undefined;
    const destinationIdentity = csvImportDestinationIdentity(account);
    if (requireDestination) {
      const latest = queryClient.getQueryData(accountQuery.queryKey)?.find((entry) => entry.id === account.id);
      if (!canImportAfterReconnect || !current || !latest || latest.is_hidden || latest.is_manual ||
          latest.plaid_item_id !== account.plaid_item_id ||
          csvImportDestinationIdentity(latest) !== destinationIdentity) return;
    }
    if (access && current) {
      access.statementDestination.remember({
        accountId: account.id, householdId: account.household_id, viewer: session.user.id,
        sessionScope, revision: current.revision, originatingRoute: routeKey,
        destinationIdentity,
      });
    }
    if (canImportManualStatement && Platform.OS !== 'web') remember('import');
    openModal('/import', opener, () => importButton.current ?? heading.current);
  };
  const switchFailed = Boolean(switchChange && toggle.isError);
  // Disabling a focused HTML checkbox blurs it. Keep both web switches in the
  // tab order during their own write and conflict recovery. changeSwitch still
  // rejects edits while the settings are locked.
  const isWeb = Platform.OS === 'web';
  const retainSwitchFocus = isWeb && (toggle.isPending || (switchFailed && reloadNeeded));
  const switchesDisabled = shortcutsLocked && !retainSwitchFocus;
  let switchNotice = 'These two switches save automatically.';
  if (switchChange) {
    if (toggle.isPending) switchNotice = `Saving “${switchLabels[switchChange.field]}”…`;
    else if (switchFailed) switchNotice = `Couldn’t save “${switchLabels[switchChange.field]}”. ${toggle.error?.message || 'Try the switch again.'}`;
    else if (switchSaved) switchNotice = switchChange.field === 'is_hidden'
      ? (switchChange.value ? 'Account hidden from Accounts.' : 'Account shown in Accounts.')
      : (switchChange.value ? 'Included in net worth.' : 'Excluded from net worth.');
  }
  const balanceEditor = canEditBalance ? (
    <View className="min-w-0 gap-1.5 sm:flex-1">
      <Field
        ref={balanceInput} returnKeyType={canEditLimit ? 'next' : 'done'} submitBehavior="submit"
        onSubmitEditing={() => {
          if (canEditLimit && !invalidBalance) limitInput.current?.focus();
          else submit();
        }}
        label={account.is_asset ? `Current balance (${account.currency})` : `Amount owed or credit (${account.currency})`}
        value={balance}
        maxLength={26}
        onChangeText={setBalance}
        editable={!settingsBusy}
        keyboardType="numbers-and-punctuation"
        error={invalidBalance ? 'Enter a number with up to two decimal places.' : undefined}
      />
      <Text className="text-xs leading-5 text-ink-600 dark:text-ink-300">
        {account.is_asset ? 'Use a minus sign for an overdraft.'
          : 'Enter a positive amount owed or a negative credit.'}
      </Text>
      {canConfirmBalance && session ? (
        <ConfirmManualBalance key={account.id} account={account} client={client} viewerId={session.user.id} reader={sessionScope}
          disabled={settingsBusy || editing || accounts.isFetching || accounts.isError || accounts.isPaused || draft?.updatedAt !== account.updated_at}
          onBusy={setConfirmationBusy} refreshAccount={accounts.refetch} onDone={exit.close} />
      ) : null}
    </View>
  ) : account.is_manual && account.type !== 'real_estate' ? (
    <Text className="mb-5 text-sm text-ink-600 dark:text-ink-300">
      This balance can’t be edited with Mintea’s two-decimal entry.
    </Text>
  ) : null;

  return (
    <Screen>
      <ModalHeader
        title={canRename ? 'Edit account' : 'Account'}
        titleRef={heading}
        closeDisabled={working}
        onClose={exit.close}
        action={canRename ? {
          label: save.isPending ? 'Saving…' : 'Save',
          onPress: submit,
          disabled: !canSave,
        } : undefined}
      />
      {exit.confirmation}

      <ScrollView ref={scroll} contentContainerClassName="p-4 pb-16 sm:p-6" keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets={Platform.OS === 'ios'}>
        {accountError}
        <AccountSummary account={account} accountLabel={accountLabel}>
          <AccountShortcut ref={activityButton} label="Activity" title="View account activity" icon="swap-horizontal-outline"
            disabled={shortcutsLocked} onPress={() => {
              if (!focused || shortcutsLocked) return;
              if (Platform.OS !== 'web') remember('activity');
              openModal({ pathname: '/account/activity/[id]', params: { id: account.id } },
                activityButton.current, () => activityButton.current ?? heading.current);
            }} />
          {canRecordActivity ? (
            <AccountShortcut ref={recordActivityButton} label="Record activity" title="Record activity" icon="add-circle-outline"
              disabled={shortcutsLocked} onPress={() => {
                if (!focused || shortcutsLocked || saving.current || toggling.current || removing.current) return;
                openModal({ pathname: '/transaction/new', params: { accountId: account.id } }, recordActivityButton.current, () => heading.current);
              }} />
          ) : null}
          <AccountShortcut ref={historyButton} label="History" title="Balance history" icon="stats-chart-outline" disabled={shortcutsLocked}
            onPress={() => openAccountEvidence('history', historyButton.current)} />
          {session && canReconcileManualAccount(account, session.user.id) ? (
            <AccountShortcut ref={reconcileButton} label="Reconcile" title="Reconcile statement" icon="checkbox-outline" disabled={shortcutsLocked}
              onPress={() => openAccountEvidence('reconcile', reconcileButton.current)} />
          ) : null}
          {account.type === 'credit' && !account.is_asset && !account.is_hidden &&
            !account.deleted_at && !account.merged_into_account_id ? (
              <AccountShortcut ref={statementsButton} label="Statements" title="Card statements" icon="document-text-outline" disabled={shortcutsLocked}
                onPress={() => openAccountEvidence('statement', statementsButton.current)} />
            ) : null}
          {canImportManualStatement ? (
            <AccountShortcut ref={importButton} label="Import statements" title="Import statements" icon="download-outline"
              disabled={shortcutsLocked} onPress={() => openStatementImport(importButton.current)} />
          ) : null}
          {account.type === 'investment' && !account.is_hidden ? (
            <AccountShortcut ref={holdingsButton} label="Holdings" title="Investment holdings" icon="pie-chart-outline" disabled={shortcutsLocked}
              onPress={() => openModal({ pathname: '/holdings', params: { accountId: id, currency: account.currency } }, holdingsButton.current, () => heading.current)} />
          ) : null}
        </AccountSummary>

        {unsupported || reviewNotice || broken ? (
          <Card className="p-4 mb-4 border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40">
            <Text className="text-sm font-semibold text-amber-800 dark:text-amber-200">
              {reviewNotice?.label ?? 'This connection needs attention'}
            </Text>
            <Text className="text-sm text-amber-700 dark:text-amber-300 mt-1 mb-3">
              {reviewNotice?.detail ?? (unsupported ? 'Your bank no longer supports syncing through this connection.'
                : broken && ownsAccount && liveBank ? 'Reconnecting live banks is paused. You can still import a statement.'
                : account.institution?.errorMessage ?? (ownsAccount
                  ? 'Your bank needs you to sign in again before we can sync.' : 'Some updates from this bank may be unavailable.'))}
            </Text>
            {unsupported && canImportStatement && !canImportManualStatement ? (
              <View className="gap-2">
                <Text className="text-sm text-amber-700 dark:text-amber-300">
                  Choose the matching existing account and review the transactions before importing.
                </Text>
                <Button label="Import statements" variant="secondary" disabled={shortcutsLocked}
                  onPress={(event) => openStatementImport(event.currentTarget)} />
              </View>
            ) : null}
            {broken && account.plaid_item_id && ownsAccount && !liveBank ? (
              <LinkAccountButton
                label="Reconnect"
                itemId={account.plaid_item_id}
                variant="secondary"
                onImportStatement={canImportAfterReconnect && !shortcutsLocked
                  ? (opener) => openStatementImport(opener, true) : undefined}
                onLinked={() => queryClient.invalidateQueries()}
              />
            ) : null}
            {broken && liveBank && canImportAfterReconnect ? (
              <Button label="Import statements" variant="secondary" disabled={shortcutsLocked}
                onPress={(event) => openStatementImport(event.currentTarget, true)} />
            ) : null}
            {reviewConnectionId ? (
              <Button label="Review bank connection" variant="secondary" disabled={shortcutsLocked} onPress={() => {
                if (!focused || shortcutsLocked || !session || !isCurrentSession()) return;
                bankConnectionIntent.remember({ userId: session.user.id, householdId: account.household_id }, reviewConnectionId);
                router.navigate(bankConnectionsHref);
              }} />
            ) : null}
            {!ownsAccount ? (
              <Text className="text-xs text-amber-700 dark:text-amber-300">
                Only the connection owner can manage it.
              </Text>
            ) : null}
          </Card>
        ) : null}

        {account.type === 'real_estate' ? (
          <PropertyCard account={account} disabled={accountBusy || editing || destructiveAction !== null} onState={setPropertyState} confirmReset={exit.confirmReset} />
        ) : null}

        <View className="gap-4 sm:flex-row sm:items-start">
          <Field
            ref={nameInput}
            label="Name"
            maxLength={180}
            returnKeyType={canEditBalance || canEditLimit ? 'next' : 'done'}
            submitBehavior="submit"
            onSubmitEditing={() => {
              if (canEditBalance && name.trim()) balanceInput.current?.focus();
              else if (canEditLimit && name.trim()) limitInput.current?.focus();
              else submit();
            }}
            value={name}
            editable={!settingsBusy && canRename}
            error={editing && !name.trim() ? 'Enter an account name.' : undefined}
            onChangeText={setName}
            className="min-w-0 sm:flex-1"
          />

          {balanceEditor}
        </View>
        {canEditLimit ? (
          <Field ref={limitInput} label={`Credit limit (${account.currency})`} value={limit} onChangeText={setLimit}
            description="Optional. Leave blank to clear the limit." editable={!settingsBusy}
            keyboardType="decimal-pad" returnKeyType="done" submitBehavior="submit" onSubmitEditing={submit} maxLength={26}
            error={limitEdit?.invalid ? 'Enter a positive amount with up to two decimal places.' : undefined}
            className="mt-4 max-w-[480px]" />
        ) : null}
        {editing && !settingsBusy && draft ? (
          <View className="mt-3 flex-row flex-wrap items-center justify-between gap-x-3 rounded-2xl bg-mint-50 px-3 py-1.5 dark:bg-mint-950">
            <Text className="min-w-[140px] flex-1 text-sm leading-5 text-mint-900 dark:text-mint-100">
              {parsedBalance !== undefined
                ? `Saving updates today’s balance to ${formatMoney(Math.abs(parsedBalance), { currency: account.currency })}${account.is_asset ? (parsedBalance < 0 ? ' overdrawn' : '') : parsedBalance < 0 ? ' in credit' : ' owed'}.`
                : 'Save or reset your edits before continuing.'}
            </Text>
            <Button label="Reset" variant="ghost" onPress={() => exit.confirmReset(() => { loadDraft(account); setError(null); })} />
          </View>
        ) : null}
        <Text accessibilityRole="header" aria-level={2} className="mb-2 mt-5 text-base font-semibold text-ink-900 dark:text-ink-50">Visibility</Text>
        <Card className="overflow-hidden">
          {account.institution && ownsAccount ? (
            <>
              <SettingRow
                label="Plaid phone number"
                description="Your private label for this connection."
                right={
                  <Text
                    numberOfLines={1}
                    className="max-w-[45%] text-right text-sm text-ink-500 dark:text-ink-400"
                  >
                    {account.institution.phoneNumber
                      ? formatPlaidPhoneNumber(
                          account.institution.phoneNumber,
                        )
                      : 'Not recorded'}
                  </Text>
                }
              />
              <Divider />
            </>
          ) : null}
          <SettingRow
            label="Family visibility"
            description={
              ownsAccount
                ? (account.visibility === 'family' ? 'Visible to your Family.' : 'Only you can see it.')
                : 'Only the account owner can change this privacy choice.'
            }
            right={
              ownsAccount && draft ? (
                <AccountVisibilityReview key={account.id} client={client} account={account} expectedVersion={draft.updatedAt}
                  disabled={otherAccountWork || accountBlocked || editing || propertyState.editing ||
                    destructiveAction !== null || accounts.isError || draft.id !== account.id} onBusy={setVisibilityBusy}
                  onApplied={(updated) => {
                    resetToggle();
                    setError(null);
                    setDraft((current) => current?.id === updated.account_id ? { ...current, updatedAt: updated.updated_at } : current);
                  }}
                  onFailure={(caught) => {
                    setReloadNeeded(/^(This account changed|An account changed)/.test(caught.message));
                    setError(caught.message);
                  }} />
              ) : (
                <Badge
                  label={account.visibility === 'family' ? 'Family' : 'Private'}
                  tone={account.visibility === 'family' ? 'accent' : 'neutral'}
                />
              )
            }
          />
          <Divider />
          <View role={isWeb ? 'group' : undefined}
            accessibilityLabel={isWeb ? 'Automatically saved account settings' : undefined}
            aria-disabled={retainSwitchFocus || undefined}
            aria-busy={retainSwitchFocus ? toggle.isPending || refreshing : undefined}>
            <SettingRow
              label={switchLabels.is_hidden}
              description={`${account.visibility === 'family' ? 'For everyone. ' : ''}Hide in lists, Bills${account.type === 'investment' ? ', Holdings' : ''} and forecasts. Reports keep the activity. Use Show hidden to find it.`}
              right={
                <Switch
                  accessibilityLabel="Hide account from Accounts"
                  disabled={switchesDisabled}
                  value={account.is_hidden}
                  onValueChange={(value) => changeSwitch('is_hidden', value)}
                  trackColor={{ true: colors.accent }}
                />
              }
            />
            <Divider />
            <SettingRow
              label={switchLabels.include_in_net_worth}
              description={account.visibility === 'family'
                ? 'Counts for your Family even when hidden.'
                : 'Counts this balance even when the account is hidden.'}
              right={
                <Switch
                  accessibilityLabel="Include account in net worth"
                  disabled={switchesDisabled}
                  value={account.include_in_net_worth}
                  onValueChange={(value) => changeSwitch('include_in_net_worth', value)}
                  trackColor={{ true: colors.accent }}
                />
              }
            />
          </View>
          <View className="gap-1 px-4 pb-3">
            <Text accessibilityLiveRegion="polite" aria-live="polite" aria-atomic={true}
              className={`text-xs leading-5 ${switchFailed ? 'text-red-700 dark:text-red-300'
                : switchSaved ? 'text-mint-800 dark:text-mint-300' : 'text-ink-600 dark:text-ink-300'}`}>
              {switchNotice}
            </Text>
            {switchFailed && reloadNeeded && !working ? (
              <Button label="Reload account" variant="ghost" className="self-start"
                onPress={() => exit.confirmReset(() => { void reloadDraft(); })} />
            ) : null}
          </View>
        </Card>

        {ownsAccount ? <View className="mt-6">
          {disconnectReview ? (
            <Card className="gap-3 p-4">
              <DisconnectBank key={disconnectReview.itemId} busy={accountBusy} submitting={disconnectInstitution.isPending}
                lastAccount={Boolean(disconnectReview.expectedLastAccountId)}
                lastAccountLabel={disconnectReview.expectedLastAccountId === account.id ? accountLabel : undefined}
                onCancel={cancelRemoval}
                onConfirm={(mode) => { setError(null); disconnectInstitution.mutate({ mode, review: disconnectReview }); }} />
              {disconnectInstitution.isError ? <ErrorNotice message={disconnectInstitution.error.message} /> : null}
            </Card>
          ) : destructiveAction === 'account' && !manualRemoval ? (
            <Card className="gap-3 border-red-300 p-4 dark:border-red-900">
              <Text accessibilityRole="header" aria-level={2} className="text-base font-semibold text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">
                Remove {accountLabel}?
              </Text>
              <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
                This account and its activity will disappear from lists, reports and exports for everyone who can see it.
                {account.plaid_item_id ? ' Other accounts on this bank connection will keep syncing.' : ''}
              </Text>
              {removeAccount.isError ? <ErrorNotice message={removeAccount.error.message} /> : null}
              <View className="flex-row flex-wrap justify-end gap-2">
                <Button label="Export first" variant="ghost" disabled={accountBusy} onPress={() => router.push('/export')} />
                <Button label="Cancel" disabled={working} variant="secondary" onPress={cancelRemoval} />
                <Button label="Remove" variant="danger" loading={removeAccount.isPending} disabled={accountBusy}
                  onPress={() => remove(null)} />
              </View>
            </Card>
          ) : (
            <View className="gap-3">
              {linkedAccounts.length !== 1 ? (
                <Pressable ref={removeButton} accessibilityRole="button" accessibilityLabel="Remove account"
                  disabled={shortcutsLocked} accessibilityState={{ disabled: shortcutsLocked }}
                  onPress={() => setDestructiveAction('account')}
                  className="min-h-11 flex-row items-center gap-2 self-center rounded-xl px-3 py-2 hover:bg-red-50 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 dark:hover:bg-red-950">
                  <Ionicons name="trash-outline" size={17} color={colors.negative} aria-hidden accessible={false} />
                  <Text className="text-sm font-medium text-negative dark:text-red-300">Remove account</Text>
                </Pressable>
              ) : null}
              {account.plaid_item_id ? (
                <Button label="Disconnect bank" variant="secondary" disabled={shortcutsLocked}
                  onPress={startDisconnectReview} />
              ) : null}
            </View>
          )}
        </View> : null}
      </ScrollView>
      {ownsAccount && manualRemoval && destructiveAction === 'account' ? (
        <ManualRemovalDialog key={account.id} account={account} accountLabel={accountLabel} busy={removeAccount.isPending}
          failure={removeAccount.error} onRemove={remove} onCancel={cancelRemoval}
          onExport={() => {
            setDestructiveAction(null);
            removeAccount.reset();
            openModal('/export', removeButton.current, () => heading.current);
          }}
          onOpenReceipts={(transactionId) => {
            setDestructiveAction(null);
            removeAccount.reset();
            openModal({ pathname: '/transaction/[id]', params: { id: transactionId, focus: 'receipt' } },
              removeButton.current, () => heading.current);
          }}
          onReload={async () => {
            removeAccount.reset();
            const latest = await accounts.refetch({ throwOnError: true });
            const row = latest.data?.find((candidate) => candidate.id === id);
            if (row) loadDraft(row);
          }} />
      ) : null}
    </Screen>
  );
}

export default function AccountDetailRoute() {
  const { id, focus } = useLocalSearchParams<{ id: string; focus?: string }>();
  const reviewBalance = focus === 'balance';
  return (
    <RequireAuth>
      <AccountDetail key={reviewBalance ? `${id}:balance` : id} id={id} reviewBalance={reviewBalance} />
    </RequireAuth>
  );
}
