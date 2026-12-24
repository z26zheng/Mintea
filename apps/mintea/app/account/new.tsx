import { formKeyboardDismissMode } from '../../lib/formKeyboard';
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ComponentProps, type RefObject } from 'react';
import { AccessibilityInfo, Keyboard, Platform, Pressable, ScrollView, Text, TextInput, useWindowDimensions, View } from 'react-native';
import { Link, useIsFocused, useLocalSearchParams, type LinkProps } from 'expo-router';
import Ionicons from '@expo/vector-icons/Ionicons';
import { onlineManager, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  accountsQuery, createManualAccount, fetchManualAccountCurrency, formatExactMoney, formatMoney, isManualAccountCurrency,
  manualAccountContribution, manualActivityAccounts, parseManualAccountAmount, profileQuery, type AccountType,
  type AccountVisibility, type CreateManualAccountInput,
} from '@mintea/core';

import { SaveSummary } from '../../components/SaveSummary';
import { ManualCurrencyPicker } from '../../components/ManualCurrencyPicker';
import { RequireAuth } from '../../components/RequireAuth';
import { NewAccountAudience, useNewAccountAudience } from '../../components/family/NewAccountAudience';
import { Button, Card, ErrorNotice, Field, IconBadge, ModalHeader, Screen, SegmentedControl } from '../../components/ui';
import { useAuth } from '../../lib/auth';
import { useBreakpoint } from '../../lib/breakpoints';
import { moveInlineRadio } from '../../lib/choiceKeyboard';
import { useDraftExit } from '../../components/useDraftExit';
import { verifiedOutcomeAccount, type AccountRecordingReceipt } from '../../lib/accountAccess';
import { accountChoiceLabel } from '../../lib/accountDisambiguation';
import { useAccountDisambiguation } from '../../lib/useAccountDisambiguation';
import { useAccountFormReceipt, useTransferAccountSetup } from '../../lib/accountAccessBoundary';
import { focusReturnedControl } from '../../lib/modalRouteFocus';
import { useRememberCreatedAccountFocus, useReplaceRouteModal } from '../../lib/routeModal';
import { useDismiss } from '../../lib/useDismiss';
import { accountTypeColumns, normalizeOpeningBalance } from '../../lib/manualAccountEntry';
import { confirmActivityAccountSetup } from '../../lib/recordedActivityOutcome';
import { useTheme } from '../../lib/theme';

const accountTypes: Array<{
  key: string;
  type: AccountType;
  isAsset: boolean;
  name: string;
  icon: ComponentProps<typeof Ionicons>['name'];
}> = [
  { key: 'cash', type: 'depository', isAsset: true, name: 'Cash or bank', icon: 'wallet-outline' },
  { key: 'investment', type: 'investment', isAsset: true, name: 'Investment', icon: 'trending-up-outline' },
  { key: 'asset', type: 'other', isAsset: true, name: 'Other asset', icon: 'diamond-outline' },
  { key: 'card', type: 'credit', isAsset: false, name: 'Credit card', icon: 'card-outline' },
  { key: 'loan', type: 'loan', isAsset: false, name: 'Loan', icon: 'document-text-outline' },
  { key: 'debt', type: 'other', isAsset: false, name: 'Other debt', icon: 'receipt-outline' },
];
const cash = accountTypes[0]!;
type BalanceDraft = { amount: string; touched: boolean; direction: 'usual' | 'reverse' };
type AccountAttempt = {
  input: CreateManualAccountInput;
  viewer: string;
  transferSetup?: string;
  recordActivity?: { revision: number; sessionScope: object; activityReturn?: string };
  check?: { defaultCurrency?: string };
};
const emptyBalance: BalanceDraft = { amount: '', touched: false, direction: 'usual' };
const rejectedBeforeSave = new Set(['22023', '42501', '40001']);
const subscribeOnline = (listener: () => void) => onlineManager.subscribe(listener);
const readOnline = () => onlineManager.isOnline();

function NewAccount({ currentSessionScope }: { currentSessionScope: RefObject<object> }) {
  const { client, session, sessionScope } = useAuth();
  const replaceModal = useReplaceRouteModal();
  const rememberCreatedAccountFocus = useRememberCreatedAccountFocus();
  const { transferSetup, recordActivity, activityReturn } = useLocalSearchParams<{
    transferSetup?: string; recordActivity?: string; activityReturn?: string;
  }>();
  const { handoff, monitor, revision } = useTransferAccountSetup();
  const focused = useIsFocused();
  const { colors } = useTheme();
  const dismiss = useDismiss('/(tabs)/accounts');
  const queryClient = useQueryClient();
  const { isLarge } = useBreakpoint();
  const { width, fontScale } = useWindowDimensions();
  const online = useSyncExternalStore(subscribeOnline, readOnline, readOnline);
  // Match the Activity label on the bottom bar and rail, and Transactions on the full sidebar.
  const activityLabel = width < 1060 ? 'Open Activity' : 'Open Transactions';
  const [typeWidth, setTypeWidth] = useState(0);
  const columns = accountTypeColumns(typeWidth, fontScale);
  const profile = useQuery(profileQuery(client));
  const householdId = profile.data?.id === session?.user.id ? profile.data?.household_id : undefined;
  const defaultCurrency = useQuery({
    queryKey: ['manual-account-currency', householdId],
    queryFn: () => fetchManualAccountCurrency(client, householdId!),
    enabled: Boolean(householdId) && !profile.isError && !profile.isPaused,
  });
  const [selectedCurrency, setSelectedCurrency] = useState<string | null>(null);
  const destinationCurrency = typeof transferSetup === 'string' && session && householdId
    ? handoff.destinationCurrency(transferSetup, session.user.id, householdId, sessionScope) : undefined;
  const initialCurrency = destinationCurrency ?? defaultCurrency.data;
  const currency = selectedCurrency ?? initialCurrency;
  const canUseCurrency = Boolean(currency && isManualAccountCurrency(currency));
  const [kind, setKind] = useState(cash);
  const [name, setName] = useState('');
  const [balanceDrafts, setBalanceDrafts] = useState<Partial<Record<string, BalanceDraft>>>({});
  const { amount: balance, touched: balanceTouched, direction } = (currency ? balanceDrafts[currency] : undefined) ?? emptyBalance;
  const otherBalanceEntered = Object.entries(balanceDrafts).some(([code, draft]) => code !== currency && draft?.amount.trim());
  const hasBalanceDraft = Object.values(balanceDrafts).some((draft) => draft?.amount.trim() || draft?.direction === 'reverse');
  const [visibility, setVisibility] = useState<AccountVisibility>('private');
  const audience = useNewAccountAudience(client, profile.data, visibility);
  const [nameTouched, setNameTouched] = useState(false);
  const attempt = useRef<AccountAttempt | null>(null);
  const [saveIssue, setSaveIssue] = useState<'unconfirmed' | 'check-accounts' | null>(null);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const saving = useRef(false);
  const { completed, finish, recording: savedRecording, take } = useAccountFormReceipt('new');
  const recording = savedRecording && savedRecording.viewer === session?.user.id &&
    savedRecording.sessionScope === sessionScope ? savedRecording : null;
  function receiptAccessIsCurrent(receipt: AccountRecordingReceipt) {
    const current = monitor.getSnapshot();
    return currentSessionScope.current === receipt.sessionScope && current.status === 'ready' &&
      current.revision === revision && revision >= receipt.revision && revision <= receipt.revision + 1 && Boolean(monitor.verifiedScope());
  }
  const mayVerifyReceipt = recording && focused && receiptAccessIsCurrent(recording);
  const profileMatchesReceipt = !profile.data || (profile.data.id === recording?.viewer && profile.data.household_id === recording?.householdId);
  const recordingHousehold = Boolean(recording && householdId === recording.householdId);
  const verifiedProfile = recordingHousehold && profile.isSuccess && !profile.isFetching && !profile.isPaused && !profile.isPlaceholderData;
  const accounts = useQuery({ ...accountsQuery(client), enabled: Boolean(mayVerifyReceipt && online && verifiedProfile) });
  const [retryingReceipt, setRetryingReceipt] = useState(false);
  const [receiptReadFailed, setReceiptReadFailed] = useState(false);
  const retryInFlight = useRef(false);
  const retryFocus = useRef<{ receipt: AccountRecordingReceipt; opener: HTMLElement | null } | null>(null);
  const receiptPaused = !online || profile.isPaused || (verifiedProfile && accounts.isPaused);
  const checkingSavedAccount = mayVerifyReceipt && profileMatchesReceipt && !receiptPaused && (retryingReceipt ||
    profile.isPending || profile.isFetching || (verifiedProfile && (accounts.isPending || accounts.isFetching)));
  const canVerifyAccount = mayVerifyReceipt && verifiedProfile && !receiptPaused && !retryingReceipt && !receiptReadFailed &&
    accounts.isSuccess && !accounts.isFetching && !accounts.isPlaceholderData;
  const verifiedAccount = canVerifyAccount ? verifiedOutcomeAccount(recording, accounts.data, session?.user.id, revision) : undefined;
  const accountQualifiers = useAccountDisambiguation(canVerifyAccount ? accounts.data : undefined, session?.user.id, householdId);
  const savedAccount = verifiedAccount?.is_manual && manualActivityAccounts([verifiedAccount], verifiedAccount.household_id, verifiedAccount.owner_user_id)
    .eligible.length ? verifiedAccount : undefined;
  const recordAccountId = savedAccount?.id;
  const latestRecordAccount = useRef(recordAccountId);
  latestRecordAccount.current = recordAccountId;
  const latestReceipt = useRef<AccountRecordingReceipt | null>(null);
  useLayoutEffect(() => {
    latestReceipt.current = profileMatchesReceipt && mayVerifyReceipt ? recording : null;
    return () => { latestReceipt.current = null; };
  }, [mayVerifyReceipt, profileMatchesReceipt, recording]);
  const successHeading = useRef<Text>(null);
  const recordButton = useRef<View>(null);
  const retryButton = useRef<View>(null);
  const nameInput = useRef<TextInput>(null);
  const balanceInput = useRef<TextInput>(null);
  const visibilityChoice = useRef<View>(null);
  const magnitude = parseManualAccountAmount(normalizeOpeningBalance(balance));
  const balanceValid = magnitude !== null && magnitude >= 0;
  const enteredCents = balanceValid && magnitude ? (direction === 'reverse' ? -magnitude : magnitude) : 0;
  const contribution = manualAccountContribution(enteredCents, kind.isAsset);
  const setupError = profile.isError || defaultCurrency.isError || (profile.isSuccess && !householdId);
  const setupPaused = profile.isPaused || defaultCurrency.isPaused;
  const householdReady = Boolean(householdId && defaultCurrency.data) && !setupError && !setupPaused;
  const canSave = householdReady && canUseCurrency && Boolean(name.trim()) && balanceValid &&
    (visibility === 'private' || audience.expectedReaders !== undefined);

  const create = useMutation({
    mutationFn: async ({ input, viewer, check }: AccountAttempt) => {
      if (!check) return createManualAccount(client, input);
      const receipt = await client.from('accounts').select('id')
        .eq('household_id', input.householdId).eq('owner_user_id', viewer)
        .filter('manual_create_request_id', 'eq', input.requestId).maybeSingle();
      if (receipt.error) throw new Error('Couldn’t check whether the account was added.');
      if (receipt.data) return receipt.data;
      if (!check.defaultCurrency) throw new Error('Check your household currency before retrying the account save.');
      return createManualAccount(client, { ...input, expectedDefaultCurrency: check.defaultCurrency });
    },
    networkMode: 'always',
    gcTime: 0,
    onSuccess: (account, request) => {
      if (request.transferSetup && currentSessionScope.current === sessionScope) {
        handoff.confirm(request.transferSetup, request.viewer, request.input.householdId, account.id);
      }
      attempt.current = null;
      setSaveIssue(null);
      const receipt = request.recordActivity ? { viewer: request.viewer, householdId: request.input.householdId,
        accountId: account.id, ...request.recordActivity } : undefined;
      let returningToActivity = false;
      if (receipt && currentSessionScope.current === receipt.sessionScope) {
        rememberCreatedAccountFocus(receipt);
        if (receipt.activityReturn) returningToActivity = confirmActivityAccountSetup(monitor, receipt.activityReturn, {
          viewerId: receipt.viewer, householdId: receipt.householdId, revision: receipt.revision, sessionScope: receipt.sessionScope,
        }, receipt.accountId);
      }
      finish(receipt);
      const refreshing = queryClient.invalidateQueries();
      // Settle the access check before letting the Activity continuation open
      // a draft. A later cache rotation would otherwise remount that draft.
      if (returningToActivity && monitor.getSnapshot().revision === receipt?.revision) return monitor.verifyAfterReturn();
      if (!request.recordActivity) return refreshing;
    },
    onError: (error: Error & { code?: string }, { input, check }) => {
      // Only a rejection of the original request rules out a save. A retry
      // can fail a new currency or sharing check before seeing that receipt.
      if (error.code === '23505') setSaveIssue('check-accounts');
      else if (error.code && rejectedBeforeSave.has(error.code)) {
        if (!check) attempt.current = null;
        else if (error.code === '22023') {
          setSaveIssue('unconfirmed');
          void defaultCurrency.refetch();
        } else setSaveIssue('check-accounts');
      } else setSaveIssue('unconfirmed');
      if (error.code === '40001' && input.visibility === 'family') void audience.refresh();
    },
    onSettled: () => { saving.current = false; },
  });
  const inputsLocked = create.isPending || Boolean(saveIssue) || completed;
  const exit = useDraftExit({
    dirty: !completed && Boolean(name.trim() || hasBalanceDraft || kind !== cash ||
      visibility !== 'private' || (selectedCurrency && selectedCurrency !== initialCurrency)),
    busy: create.isPending, dismiss, onSave: householdReady && !inputsLocked ? save : undefined,
    onEscape: recording ? closeSaved : undefined,
    message: saveIssue ? 'Check Accounts before adding this account again.' : 'The new account and its opening balance haven’t been saved.',
  });
  useEffect(() => {
    if (completed && !recording && focused && !create.isPending && take()) dismiss();
  }, [completed, recording, create.isPending, focused, dismiss, take]);
  useEffect(() => {
    if (!recording || !focused || !successHeading.current) return;
    if (Platform.OS === 'web') successHeading.current.focus();
    else AccessibilityInfo.sendAccessibilityEvent(successHeading.current, 'focus');
  }, [focused, recording]);
  useEffect(() => {
    const intent = retryFocus.current;
    if (!intent || retryingReceipt || checkingSavedAccount) return;
    retryFocus.current = null;
    if (latestReceipt.current !== intent.receipt || !receiptAccessIsCurrent(intent.receipt)) return;
    const frame = requestAnimationFrame(() => {
      if (latestReceipt.current !== intent.receipt || !receiptAccessIsCurrent(intent.receipt)) return;
      const target = latestRecordAccount.current ? recordButton.current : retryButton.current;
      if (Platform.OS === 'web' && typeof document !== 'undefined') {
        focusReturnedControl({ opener: target, fallback: () => successHeading.current, replaceFocus: intent.opener }, document);
      } else if (Platform.OS !== 'web') {
        const control = target ?? successHeading.current;
        if (control) AccessibilityInfo.sendAccessibilityEvent(control, 'focus');
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [checkingSavedAccount, retryingReceipt, recording, revision]);

  function closeSaved() {
    if (focused && !create.isPending && take()) {
      latestReceipt.current = null;
      dismiss();
    }
  }

  function openRecording() {
    if (!recording || latestReceipt.current !== recording || !recordAccountId || latestRecordAccount.current !== recordAccountId ||
        !focused || create.isPending || !readOnline() || !receiptAccessIsCurrent(recording) || !take()) return;
    latestReceipt.current = null;
    replaceModal({ pathname: '/transaction/new', params: {
      accountId: recordAccountId, ...(typeof activityReturn === 'string' ? { accountSetupReturn: activityReturn } : {}),
    } });
  }

  const openActivity: NonNullable<LinkProps['onPress']> = (event) => {
    if (event.defaultPrevented) return;
    if (!recording || !focused || latestReceipt.current !== recording || create.isPending || !readOnline() || !receiptAccessIsCurrent(recording)) {
      event.preventDefault();
      return;
    }
    // Leave the receipt in this tab when another tab opens Activity.
    if ('button' in event && (event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey ||
        (event.currentTarget.target && event.currentTarget.target !== '_self'))) return;
    if (take()) latestReceipt.current = null;
    else event.preventDefault();
  };

  async function retryReceiptVerification() {
    if (!recording || latestReceipt.current !== recording || !readOnline() || retryInFlight.current ||
        !receiptAccessIsCurrent(recording)) return;
    const doc = Platform.OS === 'web' && typeof document !== 'undefined' ? document : null;
    const active = doc?.activeElement;
    const Element = doc?.defaultView?.HTMLElement;
    retryFocus.current = { receipt: recording, opener: Element && active instanceof Element ? active : null };
    retryInFlight.current = true;
    setRetryingReceipt(true);
    setReceiptReadFailed(false);
    const stillCurrent = () => latestReceipt.current === recording && receiptAccessIsCurrent(recording) && readOnline();
    try {
      const latestProfile = await profile.refetch({ cancelRefetch: false });
      if (!stillCurrent()) return;
      if (!latestProfile.isSuccess || latestProfile.isPaused || latestProfile.isPlaceholderData) {
        setReceiptReadFailed(true);
        return;
      }
      if (latestProfile.data?.id !== recording.viewer || latestProfile.data.household_id !== recording.householdId) return;
      const latestAccounts = await accounts.refetch({ cancelRefetch: false });
      if (stillCurrent() && (!latestAccounts.isSuccess || latestAccounts.isPaused || latestAccounts.isPlaceholderData)) setReceiptReadFailed(true);
    } catch {
      if (stillCurrent()) setReceiptReadFailed(true);
    } finally {
      retryInFlight.current = false;
      setRetryingReceipt(false);
    }
  }

  function updateBalance(change: Partial<BalanceDraft>) {
    if (!currency || attempt.current || completed) return;
    // A household preference change must not reassign an amount or direction to another currency.
    if (change.amount?.trim() || change.direction) setSelectedCurrency(currency);
    setBalanceDrafts((drafts) => ({
      ...drafts,
      [currency]: { ...(drafts[currency] ?? emptyBalance), ...change },
    }));
  }

  function changeKind(option: typeof kind) {
    if (option.key === kind.key || attempt.current || completed) return;
    setKind(option);
    if (option.isAsset === kind.isAsset) return;
    // An overdraft and a credit describe different balances when switching between assets and debts.
    setBalanceDrafts((drafts) => Object.fromEntries(Object.entries(drafts).map(([code, draft]) =>
      [code, draft && { ...draft, direction: 'usual' as const }])));
  }

  function reviewVisibility() {
    if (attempt.current || completed) return;
    updateBalance({ touched: true });
    if (!balanceValid) {
      balanceInput.current?.focus();
      return;
    }
    const choice = visibilityChoice.current;
    if (!choice) return;
    if (Platform.OS === 'web') choice.focus();
    else {
      Keyboard.dismiss();
      AccessibilityInfo.sendAccessibilityEvent(choice, 'focus');
    }
  }

  function send(next: AccountAttempt) {
    saving.current = true;
    setConnectionError(null);
    Keyboard.dismiss();
    create.mutate(next);
  }

  function save() {
    if (attempt.current || saving.current || completed || !householdReady || !canUseCurrency) return;
    updateBalance({ touched: true });
    setNameTouched(true);
    if (!name.trim()) {
      nameInput.current?.focus();
      return;
    }
    if (!balanceValid) {
      balanceInput.current?.focus();
      return;
    }
    const viewer = session?.user.id;
    if (!canSave || !householdId || !currency || !viewer) return;
    if (!onlineManager.isOnline()) {
      setConnectionError('Reconnect before adding the account.');
      return;
    }
    const next: AccountAttempt = {
      viewer,
      ...(typeof transferSetup === 'string' && transferSetup ? { transferSetup }
        : recordActivity === '1' ? { recordActivity: { revision, sessionScope,
          ...(typeof activityReturn === 'string' ? { activityReturn } : {}) } } : {}),
      input: {
        householdId,
        requestId: `account-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`,
        name,
        type: kind.type,
        isAsset: kind.isAsset,
        balanceCents: enteredCents,
        currency,
        expectedDefaultCurrency: defaultCurrency.data,
        visibility,
        ...(audience.expectedReaders ? { expectedReaders: [...audience.expectedReaders] } : {}),
      },
    };
    attempt.current = next;
    send(next);
  }

  function checkSave() {
    const original = attempt.current;
    if (!original || saving.current || completed || !focused || saveIssue !== 'unconfirmed') return;
    if (!onlineManager.isOnline() || profile.isPaused) {
      setConnectionError('Reconnect to check whether the account was added.');
      return;
    }
    if (session?.user.id !== original.viewer || !profile.isSuccess || profile.isFetching || profile.isError ||
      householdId !== original.input.householdId) {
      setConnectionError('Verify the original household before checking this account.');
      return;
    }
    send({ ...original, check: { defaultCurrency: householdReady && !defaultCurrency.isFetching ? defaultCurrency.data : undefined } });
  }

  function reloadSetup() {
    if (create.isPending) return;
    if (profile.isPaused || profile.isError || !householdId) void profile.refetch();
    else void defaultCurrency.refetch();
  }

  const usualLabel = kind.isAsset ? 'Balance held' : 'Amount owed';
  const reverseLabel = kind.isAsset ? 'Overdrawn balance' : 'Credit balance';
  const canOpenActivity = Boolean(mayVerifyReceipt && profileMatchesReceipt && online);
  const canRetryReceipt = canOpenActivity && !receiptPaused && !checkingSavedAccount && !savedAccount && !verifiedAccount;
  const verificationMessage = receiptPaused ? 'Reconnect to verify this account and record activity.'
    : !profileMatchesReceipt || !mayVerifyReceipt ? 'Verify access to the household where you added this account.'
      : verifiedAccount ? 'Activity recording is unavailable for this account.'
        : 'We couldn’t verify the saved account for recording activity.';

  if (recording) return (
    <Screen maxWidth="5xl">
      <ModalHeader title="Account added" titleRef={successHeading} onClose={closeSaved} closeDisabled={create.isPending} />
      <ScrollView contentContainerClassName="mx-auto w-full max-w-xl gap-3 px-4 pt-6 pb-16 sm:px-6">
        {savedAccount || checkingSavedAccount ? (
          <SaveSummary label="Net worth contribution"
            title={savedAccount ? accountChoiceLabel(savedAccount, accountQualifiers) : 'Checking account…'}
            amount={savedAccount ? formatExactMoney(savedAccount.current_balance_cents, savedAccount.currency) : undefined}
            details={[
              ['Account type', savedAccount && (accountTypes.find((option) => option.type === savedAccount.type &&
                option.isAsset === savedAccount.is_asset)?.name ?? 'Manual account')],
              ['Visibility', savedAccount && (savedAccount.visibility === 'family' ? 'Shared with family' : 'Private')],
            ]} />
        ) : null}
        {recordAccountId || checkingSavedAccount ? (
          <Button ref={recordButton} label="Record activity" onPress={openRecording} disabled={!recordAccountId || create.isPending} />
        ) : (
          <Text role="status" accessibilityLiveRegion="polite" className="text-sm text-ink-600 dark:text-ink-300">
            {verificationMessage}
          </Text>
        )}
        {canRetryReceipt || retryingReceipt ? (
          <Button ref={retryButton} label="Retry account verification" onPress={() => void retryReceiptVerification()}
            loading={retryingReceipt} disabled={create.isPending} />
        ) : null}
        {canOpenActivity && !recordAccountId && !checkingSavedAccount ? (
          <Link href="/(tabs)/transactions" dismissTo asChild>
            <Pressable accessibilityRole="link" accessibilityLabel={activityLabel} onPress={openActivity}
              className="min-h-11 items-center justify-center rounded-xl px-4 py-2 hover:bg-ink-100 dark:hover:bg-ink-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500">
              <Text className="text-center text-sm font-semibold text-mint-800 dark:text-mint-300">{activityLabel}</Text>
            </Pressable>
          </Link>
        ) : null}
        <Button label="Done" variant="secondary" onPress={closeSaved} disabled={create.isPending} />
      </ScrollView>
    </Screen>
  );

  return (
    <Screen maxWidth="5xl">
      <ModalHeader title="Add manual account" closeDisabled={create.isPending}
        onClose={() => { if (!saving.current) exit.close(); }} />
      {exit.confirmation}
      <ScrollView contentContainerClassName="gap-3 p-4 pb-16" keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets={Platform.OS === 'ios'}
        keyboardDismissMode={formKeyboardDismissMode(Platform.OS)}>
        {setupError || setupPaused ? (
          <ErrorNotice message={setupPaused ? 'Reconnect to check your household currency.' : 'Could not load your household currency.'}
            onRetry={reloadSetup} />
        ) : null}
        {currency && !canUseCurrency ? <ErrorNotice message={`${currency} isn’t supported for manual balances. Choose an account currency with two decimal places.`} /> : null}
        <View className={`gap-4 ${isLarge ? 'flex-row items-start' : ''}`}>
          <Card className={`gap-5 p-5 ${isLarge ? 'min-w-0 flex-1' : ''}`}>
            <Field ref={nameInput} label="Account name" value={name} onChangeText={setName} onBlur={() => setNameTouched(true)}
              editable={!inputsLocked} placeholder="Emergency fund" returnKeyType="next" submitBehavior="submit"
              onSubmitEditing={() => { setNameTouched(true); if (name.trim()) balanceInput.current?.focus(); }}
              error={nameTouched && !name.trim() ? 'Enter an account name.' : undefined} />
            <View>
              <Text className="mb-2 text-sm font-medium text-ink-700 dark:text-ink-300">Account type</Text>
              <View accessibilityRole="radiogroup" accessibilityLabel="Account type"
                onLayout={(event) => setTypeWidth(event.nativeEvent.layout.width)}
                {...(Platform.OS === 'web' ? { onKeyDown: moveInlineRadio } : {})} className="flex-row flex-wrap gap-2">
                {accountTypes.map((option) => {
                  const selected = option.key === kind.key;
                  return (
                    <Pressable key={option.key} accessibilityRole="radio" accessibilityLabel={option.name}
                      tabIndex={Platform.OS === 'web' ? (selected && !inputsLocked ? 0 : -1) : undefined} aria-checked={selected} accessibilityState={{ checked: selected, disabled: inputsLocked }}
                      disabled={inputsLocked} onPress={() => changeKind(option)}
                      style={{ flexBasis: columns === 3 ? '30%' : columns === 2 ? '45%' : '100%' }}
                      className={`min-w-0 grow gap-2 rounded-xl border p-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-600 ${columns === 1 ? 'min-h-12 flex-row items-center' : 'min-h-20 justify-center'} ${selected ? 'border-mint-700 bg-mint-50 dark:border-mint-300 dark:bg-mint-950' : 'border-ink-200 bg-ink-50 dark:border-ink-800 dark:bg-ink-950'}`}>
                      <Ionicons name={option.icon} size={20} color={colors.accent} accessible={false} aria-hidden />
                      <Text className="min-w-0 shrink text-sm font-semibold text-ink-900 dark:text-ink-50">{option.name}</Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
            {defaultCurrency.data && currency ? (
              <View className="gap-2">
                <ManualCurrencyPicker value={currency} household={defaultCurrency.data}
                  disabled={inputsLocked} onSelect={(code) => { if (!attempt.current && code !== currency) setSelectedCurrency(code); }} />
                {destinationCurrency ? <Text accessibilityLiveRegion="polite" className="text-xs text-ink-600 dark:text-ink-300">
                  {currency === destinationCurrency ? `Use ${destinationCurrency} to match the transfer source.`
                    : `An account in ${currency} can’t receive this transfer. Choose ${destinationCurrency} to match the source.`}
                </Text> : null}
              </View>
            ) : null}
            <View className="gap-2">
              <Text className="text-sm font-medium text-ink-700 dark:text-ink-300">Opening balance</Text>
              <SegmentedControl options={[{ label: usualLabel, value: 'usual' }, { label: reverseLabel, value: 'reverse' }]}
                value={direction} disabled={inputsLocked || !canUseCurrency}
                onChange={(value) => { if (!saving.current && !completed && canUseCurrency && direction !== value) updateBalance({ direction: value }); }} />
              <Field ref={balanceInput} label={`${direction === 'reverse' ? reverseLabel : usualLabel}${currency ? ` (${currency})` : ''}`}
                value={balance} onChangeText={(amount) => updateBalance({ amount })} onBlur={() => updateBalance({ touched: true })} placeholder="0.00"
                returnKeyType="next" submitBehavior="submit" onSubmitEditing={reviewVisibility}
                inputMode="decimal" keyboardType="decimal-pad" editable={!inputsLocked && canUseCurrency}
                error={balanceTouched && !balanceValid ? 'Enter 0 or a positive amount with up to two decimal places.' : undefined}
                description={canUseCurrency ? !balance.trim() && otherBalanceEntered
                  ? 'Amounts entered in other currencies are kept in this draft.' : 'Enter 0 if you’re starting with an empty account.' : undefined} />
              <Text className="text-xs leading-5 text-ink-600 dark:text-ink-300">
                {canUseCurrency ? 'Balance history starts today.' : !setupError && !setupPaused && !currency ? 'Loading household currency…' : null}
              </Text>
            </View>
            <View className="gap-2">
              <Text className="text-sm font-medium text-ink-700 dark:text-ink-300">Who can see this account?</Text>
              <SegmentedControl selectedRef={visibilityChoice} options={[{ value: 'private', label: 'Only me' }, { value: 'family', label: 'Family' }]}
                value={visibility} disabled={inputsLocked} onChange={(value) => { if (!attempt.current && !completed) setVisibility(value); }} />
              {visibility === 'family' ? <NewAccountAudience audience={audience} busy={inputsLocked} records="this account and its transactions" /> : (
                <Text className="text-xs leading-5 text-ink-600 dark:text-ink-300">Only you can see this account and its transactions.</Text>
              )}
            </View>
          </Card>
          <View className={`gap-4 ${isLarge ? 'w-[296px]' : ''}`}>
            <Card className="gap-3 border-mint-200 bg-mint-50 p-5 dark:border-mint-900 dark:bg-mint-950">
              <IconBadge name={kind.icon} size={42} />
              <View>
                <Text className="text-sm font-semibold text-mint-900 dark:text-mint-100">Net worth contribution</Text>
                <Text accessibilityLiveRegion="polite" aria-live="polite" className="mt-1 max-w-full text-3xl font-semibold tabular-nums tracking-tight web:[overflow-wrap:anywhere] text-ink-950 dark:text-ink-50">
                  {balanceValid && currency && canUseCurrency ? formatMoney(contribution, { currency }) : '—'}
                </Text>
              </View>
            </Card>
            {connectionError ? <ErrorNotice message={connectionError} /> : null}
            {saveIssue === 'unconfirmed' ? (
              <>
                <ErrorNotice message="Couldn’t confirm the save. Checking can retry with the original account details." />
                <Button label="Check account save" onPress={checkSave} loading={create.isPending} />
              </>
            ) : saveIssue === 'check-accounts' ? (
              <>
                <ErrorNotice message="Check Accounts before adding this account again." />
                <Button label="Close" variant="secondary" onPress={exit.close} />
              </>
            ) : create.isError ? <ErrorNotice message={create.error.message}
              onRetry={create.error.code === '22023' ? reloadSetup : undefined} /> : null}
            {!saveIssue ? <Button label={create.isPending ? 'Adding account…' : 'Add account'} onPress={save}
              loading={create.isPending} disabled={!householdReady || !canUseCurrency || inputsLocked ||
                (visibility === 'family' && !audience.expectedReaders)} /> : null}
            <Pressable accessibilityRole="button" accessibilityState={{ disabled: inputsLocked }}
              onPress={() => { if (!attempt.current && !completed) replaceModal('/account/new-property'); }} disabled={inputsLocked}
              className="min-h-11 justify-center rounded-xl px-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-600">
              <Text className="text-sm font-semibold text-mint-800 dark:text-mint-300">Add a property instead</Text>
            </Pressable>
          </View>
        </View>
      </ScrollView>
    </Screen>
  );
}

export default function NewAccountRoute() {
  const { sessionScope } = useAuth();
  const currentSessionScope = useRef(sessionScope);
  currentSessionScope.current = sessionScope;
  const [scene, setScene] = useState(() => ({ scope: sessionScope, revision: 0 }));
  if (scene.scope !== sessionScope) {
    setScene({ scope: sessionScope, revision: scene.revision + 1 });
    return null;
  }
  return <RequireAuth><NewAccount key={scene.revision} currentSessionScope={currentSessionScope} /></RequireAuth>;
}
