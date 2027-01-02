import { formKeyboardDismissMode } from '../../lib/formKeyboard';
import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type ComponentProps, type RefObject } from 'react';
import { AccessibilityInfo, Keyboard, Platform, Pressable, ScrollView, Text, TextInput, useWindowDimensions, View } from 'react-native';
import { Link, useIsFocused, useLocalSearchParams, useNavigation, useRoute, type LinkProps } from 'expo-router';
import Ionicons from '@expo/vector-icons/Ionicons';
import { onlineManager, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  accountsQuery, createManualAccount, fetchManualAccountCurrency, formatExactMoney, formatMoney, isManualAccountCurrency,
  manualAccountContribution, manualActivityAccounts, parseManualAccountAmount, profileQuery, type AccountType,
  type AccountVisibility, type CreateManualAccountInput,
} from '@mintea/core';

import { SaveSummary } from '../SaveSummary';
import { ManualCurrencyPicker } from '../ManualCurrencyPicker';
import { NewAccountAudience, useNewAccountAudience } from '../family/NewAccountAudience';
import { Button, Card, ErrorNotice, Field, IconBadge, ModalHeader, Screen, SegmentedControl } from '../ui';
import { useAuth } from '../../lib/auth';
import { BREAKPOINTS, useBreakpoint } from '../../lib/breakpoints';
import { moveInlineRadio } from '../../lib/choiceKeyboard';
import { useDraftExit } from '../useDraftExit';
import { verifiedOutcomeAccount, type AccountRecordingReceipt, type StatementAccountSuggestion } from '../../lib/accountAccess';
import { accountChoiceLabel } from '../../lib/accountDisambiguation';
import { useAccountDisambiguation } from '../../lib/useAccountDisambiguation';
import { useAccountFormReceipt, useStatementSetup, useTransferAccountSetup } from '../../lib/accountAccessBoundary';
import { focusReturnedControl } from '../../lib/modalRouteFocus';
import { useRememberCreatedAccountFocus, useReplaceRouteModal } from '../../lib/routeModal';
import { useDismiss } from '../../lib/useDismiss';
import { inlineEscape, useInlineFocus } from '../../lib/useInlineFocus';
import { accountTypeColumns, normalizeOpeningBalance } from '../../lib/manualAccountEntry';
import { confirmActivityAccountSetup } from '../../lib/recordedActivityOutcome';
import { useTheme } from '../../lib/theme';
import { sessionStorage } from '../../lib/sessionStorage';
import { withRequestDeadline } from '../../lib/requestDeadline';
import { useAccountSaveFocus } from '../../lib/useAccountSaveFocus';
import { familySharingOpen } from '../../lib/familyLaunchScope';
import {
  createAccountRecoveryStore, findAccountCreation, newAccountCreationAttempt, waitForAccountRecoveryStorage,
  type AccountCreationAttempt,
} from '../../lib/accountCreationRecovery';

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
const bridgeAccountTypes = accountTypes.filter(({ type }) => type === 'depository' || type === 'credit');
type BalanceDraft = { amount: string; touched: boolean; direction: 'usual' | 'reverse' };
type AccountAttempt = {
  input: CreateManualAccountInput;
  viewer: string;
  session: object;
  transferSetup?: string;
  statement?: StatementAccountSuggestion;
  recordActivity?: { revision: number; sessionScope: object; activityReturn?: string };
  recovery: AccountCreationAttempt;
  withoutRecovery: boolean;
  retry: boolean;
};
type AccountSaveCheck = { key: string; session: object; attempt: AccountCreationAttempt; status: 'checking' | 'saved' | 'missing' | 'failed' };
const manualRecovery = createAccountRecoveryStore(sessionStorage, 'manual-account');
class AccountRecoveryUnavailable extends Error {}
class EarlierAccountPending extends Error {}
const emptyBalance: BalanceDraft = { amount: '', touched: false, direction: 'usual' };
const rejectedBeforeSave = new Set(['22023', '42501', '40001']);
const subscribeOnline = (listener: () => void) => onlineManager.subscribe(listener);
const readOnline = () => onlineManager.isOnline();

function matchesManualCreation(account: Awaited<ReturnType<typeof findAccountCreation>>, input: CreateManualAccountInput) {
  return !!account && 'name' in account && account.name === input.name && account.type === input.type &&
    account.subtype === (input.subtype ?? null) && account.is_asset === input.isAsset &&
    account.currency === input.currency && account.visibility === input.visibility &&
    account.current_balance_cents === manualAccountContribution(input.balanceCents, input.isAsset ?? true);
}

export type SimplefinAccountSetup = {
  suggestion: StatementAccountSuggestion;
  isCurrent: () => boolean;
  onClose: () => void;
  onSaving: (read: (signal: AbortSignal) => Promise<string | undefined>) => (() => void) | undefined;
  onSaved: (accountId: string) => void | Promise<void>;
};

export function ManualAccountForm({ currentSessionScope, simplefin }: {
  currentSessionScope: RefObject<object>; simplefin?: SimplefinAccountSetup;
}) {
  const { client, session, sessionScope, queryViewer, isCurrentSession } = useAuth();
  const replaceModal = useReplaceRouteModal();
  const rememberCreatedAccountFocus = useRememberCreatedAccountFocus();
  const params = useLocalSearchParams<{
    transferSetup?: string; recordActivity?: string; activityReturn?: string; fromStatement?: string | string[];
  }>();
  const { transferSetup, recordActivity, activityReturn, fromStatement } = simplefin ? {} : params;
  const { handoff, monitor, revision } = useTransferAccountSetup();
  const { receipt: sceneReceipt, statementDestination, scope: statementAccess } = useStatementSetup();
  const statementCreation = Boolean(simplefin || fromStatement === '1' ||
    (Array.isArray(fromStatement) && fromStatement.includes('1')) || sceneReceipt.hasStatementAccountOrigin());
  const navigation = useNavigation();
  const { key: routeKey } = useRoute();
  const focused = useIsFocused();
  const { colors } = useTheme();
  const dismissRoute = useDismiss('/(tabs)/accounts');
  const dismiss = simplefin?.onClose ?? dismissRoute;
  const queryClient = useQueryClient();
  const { isLarge } = useBreakpoint();
  const { width, fontScale } = useWindowDimensions();
  const online = useSyncExternalStore(subscribeOnline, readOnline, readOnline);
  // Match the Activity label on the bottom bar and rail, and Transactions on the full sidebar.
  const activityLabel = width < 1060 ? 'Open Activity' : 'Open Transactions';
  const [typeWidth, setTypeWidth] = useState(0);
  const [balanceWidth, setBalanceWidth] = useState(0);
  const [webTextScale, setWebTextScale] = useState(1);
  const textScale = Math.max(1, fontScale, webTextScale);
  // Both controls share this column, even when account details are collapsed.
  // Leave room for the longest word in each half at the current text size.
  const choiceWidth = (balanceWidth || width - 64) / textScale;
  const columns = accountTypeColumns(typeWidth, textScale);
  const firstAccountSetup = recordActivity === '1' && !transferSetup && !statementCreation;
  const compactFirstSetup = firstAccountSetup && width / textScale < BREAKPOINTS.md;
  const sideBySide = isLarge && width / textScale >= BREAKPOINTS.md;
  const profile = useQuery(profileQuery(client));
  const householdId = profile.data?.id === session?.user.id ? profile.data?.household_id : undefined;
  const creationScope = householdId && queryViewer && queryViewer === session?.user.id && profile.isSuccess && !profile.isPaused &&
    !profile.isPlaceholderData ? { viewerId: queryViewer, householdId } : null;
  const creationKey = creationScope && `${creationScope.viewerId}.${creationScope.householdId}`;
  const recoveryKey = ['pending-manual-account-creation', creationKey] as const;
  const recovery = useQuery({
    queryKey: recoveryKey,
    queryFn: () => waitForAccountRecoveryStorage(manualRecovery.read(creationScope!)),
    enabled: Boolean(creationScope && focused), networkMode: 'always', retry: false, refetchOnMount: 'always', gcTime: 0,
  });
  const [saveCheck, setSaveCheck] = useState<AccountSaveCheck | null>(null);
  const [forgetting, setForgetting] = useState(false);
  const forgetInFlight = useRef(false);
  const checkRequest = useRef<AbortController | null>(null);
  const liveCreation = useRef<{ key: string } | null>(null);
  useLayoutEffect(() => {
    liveCreation.current = creationKey && focused ? { key: creationKey } : null;
    return () => {
      liveCreation.current = null;
      checkRequest.current?.abort();
      checkRequest.current = null;
    };
  }, [creationKey, focused, sessionScope, revision]);
  const defaultCurrency = useQuery({
    queryKey: ['manual-account-currency', householdId],
    queryFn: () => fetchManualAccountCurrency(client, householdId!),
    enabled: Boolean(householdId) && !profile.isError && !profile.isPaused,
  });
  const [selectedCurrency, setSelectedCurrency] = useState<string | null>(null);
  const [selectedKind, setSelectedKind] = useState<typeof cash | null>(null);
  const [statementSuggestion, setStatementSuggestion] = useState<StatementAccountSuggestion | null | undefined>(simplefin?.suggestion);
  const [reviewDetails, setReviewDetails] = useState(false);
  const detailsId = useId();
  const detailsFocus = useInlineFocus<'details' | 'save'>();
  const creationViewer = creationScope?.viewerId;
  useLayoutEffect(() => {
    if (!statementCreation || simplefin) return;
    // This receipt outlives the revision-keyed editor. Keep the origin,
    // without retaining the suggestion once the editor is unmounted.
    sceneReceipt.markStatementAccountOrigin();
    if (statementSuggestion !== undefined || !focused || !creationViewer || !householdId ||
        monitor.getSnapshot().revision !== revision || !monitor.verifiedScope()) return;
    const stack = navigation.getState();
    if (!stack || stack.routes[stack.index]?.key !== routeKey) return;
    const suggestion = transferSetup || recordActivity === '1' ? undefined : statementDestination.accountCreation.take(
      stack.routes[stack.index - 1]?.key, creationViewer, householdId, revision, sessionScope);
    setStatementSuggestion((current) => current === undefined ? suggestion ?? null : current);
  }, [statementCreation, simplefin, sceneReceipt, statementSuggestion, focused, creationViewer, householdId, transferSetup, recordActivity,
    monitor, revision, navigation, routeKey, statementDestination, sessionScope]);
  const statement = statementSuggestion && statementSuggestion.viewer === creationViewer && statementSuggestion.householdId === householdId &&
    statementSuggestion.revision === revision && statementSuggestion.sessionScope === sessionScope ? statementSuggestion : undefined;
  const destinationCurrency = typeof transferSetup === 'string' && session && householdId
    ? handoff.destinationCurrency(transferSetup, session.user.id, householdId, sessionScope) : undefined;
  const initialCurrency = statement?.currency ?? destinationCurrency ?? defaultCurrency.data;
  const currency = selectedCurrency ?? initialCurrency;
  const canUseCurrency = Boolean(currency && isManualAccountCurrency(currency));
  const initialKind = accountTypes.find((option) => option.type === statement?.type) ?? cash;
  const kind = selectedKind ?? initialKind;
  const bridgeDestination = Boolean(statement && !statement.type);
  const needsDestinationType = bridgeDestination && !selectedKind;
  const balanceReady = canUseCurrency && !needsDestinationType;
  const statementMismatch = Boolean(statement && (currency !== statement.currency || (statement.type && kind.type !== statement.type)));
  const summarizeDetails = Boolean(statement?.type) || compactFirstSetup;
  // Adding an account before selecting a statement supplies no suggestion.
  // Keep all six choices open, but reserve the same space for their labels.
  const compactForm = Boolean(statement) || compactFirstSetup || width / textScale < 360;
  const tightTypes = columns === 1 && typeWidth / textScale < 180;
  const detailSelection = statement
    ? `${currency} ${kind.type === 'depository' ? 'bank account' : kind.name.toLowerCase()}`
    : [kind.name, currency].filter(Boolean).join(' · ');
  const liveStatement = useRef<{ suggestion: StatementAccountSuggestion; matches: boolean } | null>(null);
  liveStatement.current = statementSuggestion ? { suggestion: statementSuggestion, matches: Boolean(statement && !statementMismatch && !needsDestinationType) } : null;
  function statementIsCurrent(suggestion: StatementAccountSuggestion | undefined) {
    return Boolean((!simplefin || simplefin.isCurrent()) && suggestion && liveStatement.current?.suggestion === suggestion && isCurrentSession() &&
      currentSessionScope.current === suggestion.sessionScope && liveCreation.current?.key === `${suggestion.viewer}.${suggestion.householdId}` &&
      monitor.getSnapshot().revision === suggestion.revision && Boolean(monitor.verifiedScope()));
  }
  const [name, setName] = useState('');
  const [balanceDrafts, setBalanceDrafts] = useState<Partial<Record<string, BalanceDraft>>>({});
  const { amount: balance, touched: balanceTouched, direction } = (currency ? balanceDrafts[currency] : undefined) ?? emptyBalance;
  const otherBalanceEntered = Object.entries(balanceDrafts).some(([code, draft]) => code !== currency && draft?.amount.trim());
  const hasBalanceDraft = Object.values(balanceDrafts).some((draft) => draft?.amount.trim() || draft?.direction === 'reverse');
  const [visibilityChoiceDraft, setVisibility] = useState<AccountVisibility>('private');
  const visibility = familySharingOpen ? visibilityChoiceDraft : 'private';
  const audience = useNewAccountAudience(client, profile.data, visibility);
  const [nameTouched, setNameTouched] = useState(false);
  const attempt = useRef<AccountAttempt | null>(null);
  const [saveIssue, setSaveIssue] = useState(false);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const saving = useRef(false);
  const finishSetupWatch = useRef<(() => void) | undefined>(undefined);
  const { completed, finish, recording: savedRecording, take, beginCreation, takeCreation } = useAccountFormReceipt('new');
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
  const setupHeading = useRef<Text>(null);
  const inlineSetup = Boolean(simplefin);
  useEffect(() => {
    if (!inlineSetup || !focused || !setupHeading.current) return;
    if (Platform.OS === 'web') setupHeading.current.focus();
    else AccessibilityInfo.sendAccessibilityEvent(setupHeading.current, 'focus');
  }, [inlineSetup, focused]);
  const recordButton = useRef<View>(null);
  const retryButton = useRef<View>(null);
  const nameInput = useRef<TextInput>(null);
  const balanceInput = useRef<TextInput>(null);
  const typeChoice = useRef<View>(null);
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

  function resumeRecording(receipt: AccountRecordingReceipt, token?: string) {
    if (currentSessionScope.current !== receipt.sessionScope) return false;
    rememberCreatedAccountFocus(receipt);
    return Boolean(token && confirmActivityAccountSetup(monitor, token, {
      viewerId: receipt.viewer, householdId: receipt.householdId, revision: receipt.revision, sessionScope: receipt.sessionScope,
    }, receipt.accountId));
  }

  function completeAccount(accountId: string, request: AccountAttempt) {
    const scope = { viewerId: request.viewer, householdId: request.input.householdId };
    if (currentSessionScope.current !== request.session) return;
    if (liveCreation.current?.key !== `${scope.viewerId}.${scope.householdId}` ||
        (request.statement && !statementIsCurrent(request.statement))) {
      // The account can already be visible to the access monitor when the
      // response arrives. Only that exact addition can finish the old scene.
      if (!request.statement || !isCurrentSession() || !monitor.verifiedScope() || !monitor.verifiedAccountAdded({
        accountId, viewer: request.viewer, householdId: request.input.householdId,
        revision: request.statement.revision, sessionScope: request.session,
      })) return;
    }
    void waitForAccountRecoveryStorage(manualRecovery.forget(scope, request.recovery)).catch(() => {});
    if (request.transferSetup && currentSessionScope.current === sessionScope) {
      handoff.confirm(request.transferSetup, request.viewer, request.input.householdId, accountId);
    }
    attempt.current = null;
    setSaveIssue(false);
    if (simplefin) {
      if (simplefin.isCurrent()) return simplefin.onSaved(accountId);
      return;
    }
    const receipt = request.recordActivity ? { viewer: request.viewer, householdId: request.input.householdId,
      accountId, ...request.recordActivity } : undefined;
    const returningToActivity = receipt && resumeRecording(receipt, receipt.activityReturn);
    finish(receipt);
    const refreshing = withRequestDeadline(() => queryClient.invalidateQueries(), 'Could not refresh Accounts.', 5_000).catch(() => {});
    // Settle the access check before letting the Activity continuation open
    // a draft. A later cache rotation would otherwise remount that draft.
    if (returningToActivity && monitor.getSnapshot().revision === receipt?.revision) return monitor.verifyAfterReturn();
    if (!request.recordActivity) return refreshing;
  }

  const create = useMutation({
    // Statement and SimpleFIN setup retain their own exact-addition checks.
    onMutate: statementCreation ? undefined : beginCreation,
    mutationFn: async ({ input, viewer, session, recovery, withoutRecovery, statement }: AccountAttempt) => {
      if (!withoutRecovery) {
        let reserved;
        try { reserved = await waitForAccountRecoveryStorage(manualRecovery.reserve({ viewerId: viewer, householdId: input.householdId }, recovery)); }
        catch { throw new AccountRecoveryUnavailable(); }
        if (!reserved) throw new EarlierAccountPending();
      }
      if (statement && !statementIsCurrent(statement)) {
        throw Object.assign(new Error('Account access changed. Return to the statement to try again.'), { code: '42501' });
      }
      if (currentSessionScope.current !== session || liveCreation.current?.key !== `${viewer}.${input.householdId}`) {
        throw new Error('The account form changed before saving. Check the earlier save before trying again.');
      }
      // The access monitor can see a committed account before this request
      // returns. Only the original request and all reviewed fields may
      // identify it for the replacement Import screen.
      finishSetupWatch.current = simplefin?.onSaving(async (signal) => {
        if (!isCurrentSession() || currentSessionScope.current !== session) return;
        const scope = { viewerId: viewer, householdId: input.householdId };
        const row = await findAccountCreation(client, 'manual-account', scope, recovery, signal);
        if (signal.aborted || !isCurrentSession() || currentSessionScope.current !== session ||
            !row || !matchesManualCreation(row, input)) return;
        void waitForAccountRecoveryStorage(manualRecovery.forget(scope, recovery)).catch(() => {});
        return row.id;
      });
      return withRequestDeadline((signal) => createManualAccount(client, input, signal), 'Could not confirm the account save.');
    },
    networkMode: 'always',
    gcTime: 0,
    onSuccess: (account, request, defer) => {
      if (!liveCreation.current && defer && !request.statement && !simplefin) {
        if (currentSessionScope.current !== request.session) return;
        return defer(account, { viewerId: request.viewer, householdId: request.input.householdId }, request.recovery,
          { transferSetup: request.transferSetup, recordActivity: request.recordActivity });
      }
      return completeAccount(account.id, request);
    },
    onError: (error: Error & { code?: string }, request: AccountAttempt) => {
      const { input } = request;
      if (error instanceof AccountRecoveryUnavailable || error instanceof EarlierAccountPending) {
        attempt.current = null;
        if (error instanceof EarlierAccountPending) void recovery.refetch();
        return;
      }
      // An exact retry can fail before finding a prior receipt. Only a
      // definitive rejection of the first submission can retire the key.
      if (!request.retry && error.code && rejectedBeforeSave.has(error.code)) {
        attempt.current = null;
        void waitForAccountRecoveryStorage(manualRecovery.forget({ viewerId: request.viewer, householdId: input.householdId }, request.recovery)).catch(() => {});
      } else {
        setSaveIssue(true);
        setSaveCheck(null);
      }
      if (error.code === '40001' && input.visibility === 'family') void audience.refresh();
    },
    onSettled: () => {
      finishSetupWatch.current?.();
      finishSetupWatch.current = undefined;
      saving.current = false;
    },
  });
  const review = saveCheck && saveCheck.key === creationKey && saveCheck.session === sessionScope ? saveCheck : null;
  const original = attempt.current?.viewer === creationScope?.viewerId && attempt.current?.input.householdId === creationScope?.householdId
    ? attempt.current : null;
  const earlier = (saveIssue ? original?.recovery : undefined) ?? (creationScope ? recovery.data : undefined) ?? review?.attempt;
  const checkStatus = review && review.attempt.requestId === earlier?.requestId &&
    (review.status !== 'checking' || checkRequest.current) ? review.status : undefined;
  const earlierAttempt = create.error instanceof EarlierAccountPending;
  const saveFocus = useAccountSaveFocus(focused, earlier && !completed && !create.isPending && checkStatus !== 'checking'
    ? checkStatus ?? 'unconfirmed' : undefined);
  const conflicted = create.error?.code === '23505' && create.variables?.recovery.requestId === earlier?.requestId;
  const inactiveConflict = checkStatus === 'missing' && conflicted;
  const storageUnavailable = recovery.isError || create.error instanceof AccountRecoveryUnavailable;
  const waitsForRecovery = !earlier && recovery.isPending && !storageUnavailable;
  const needsCheck = Boolean(earlier && checkStatus !== 'missing');
  // React reconnects layout effects after revealing a hidden screen. Render
  // from the verified scope now, and keep live refs for event and async guards.
  const statementUnavailable = statementCreation && (!statement || !focused || !statementAccess);
  const saveBlocked = !creationScope || statementUnavailable || statementMismatch || needsDestinationType ||
    waitsForRecovery || needsCheck || forgetting || inactiveConflict || (earlierAttempt && !earlier);
  const inputsLocked = create.isPending || Boolean(saveIssue) || completed;
  const exit = useDraftExit({
    dirty: !completed && Boolean(name.trim() || hasBalanceDraft || kind !== initialKind ||
      visibility !== 'private' || (selectedCurrency && selectedCurrency !== initialCurrency)),
    busy: create.isPending, dismiss, onSave: householdReady && !inputsLocked && !saveBlocked && !storageUnavailable ? save : undefined,
    onEscape: recording ? closeSaved : undefined,
    pendingSave: earlier && !completed && checkStatus !== 'saved' ? { title: 'Close this account form?', leaveLabel: 'Close form' } : undefined,
    message: earlier && !completed && checkStatus !== 'saved'
      ? 'The account may already have been added. Reopen this form or check Accounts before entering it again.'
      : 'The new account and its opening balance haven’t been saved.',
  });
  useEffect(() => {
    if (!completed || !focused || create.isPending) return;
    const created = takeCreation();
    if (created) {
      const { scope, accountId, transferSetup, activityReturn } = created;
      void waitForAccountRecoveryStorage(manualRecovery.forget(scope, created.attempt)).catch(() => {});
      if (transferSetup) handoff.confirm(transferSetup, scope.viewerId, scope.householdId, accountId);
      const returning = recording && resumeRecording(recording, activityReturn);
      void withRequestDeadline(() => queryClient.invalidateQueries(), 'Could not refresh Accounts.', 5_000).catch(() => {});
      if (returning && monitor.getSnapshot().revision === recording?.revision) {
        setRetryingReceipt(true);
        void monitor.verifyAfterReturn().finally(() => setRetryingReceipt(false));
      }
    }
    if (!recording && take()) dismiss();
  }, [completed, recording, create.isPending, focused, dismiss, take, takeCreation, handoff, monitor, queryClient, resumeRecording]);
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
    if (!currency || needsDestinationType || attempt.current || completed) return;
    // A household preference change must not reassign an amount or direction to another currency.
    if (change.amount?.trim() || change.direction) setSelectedCurrency(currency);
    setBalanceDrafts((drafts) => ({
      ...drafts,
      [currency]: { ...(drafts[currency] ?? emptyBalance), ...change },
    }));
  }

  function changeKind(option: typeof kind) {
    if ((option.key === kind.key && !needsDestinationType) || attempt.current || completed) return;
    if (liveStatement.current && !statementIsCurrent(statement)) return;
    setSelectedKind(option);
    if (statement?.type || option.isAsset === kind.isAsset) return;
    // An overdraft and a credit describe different balances when switching between assets and debts.
    setBalanceDrafts((drafts) => Object.fromEntries(Object.entries(drafts).map(([code, draft]) =>
      [code, draft && { ...draft, direction: 'usual' as const }])));
  }

  function closeDetails() {
    detailsFocus.request('details');
    setReviewDetails(false);
  }

  function restoreStatementDetails() {
    if (inputsLocked || attempt.current || !statementIsCurrent(statement)) return;
    detailsFocus.request('save');
    if (!bridgeDestination) setSelectedKind(null);
    setSelectedCurrency(null);
    setReviewDetails(false);
  }

  function focusChoice(choice: View | null) {
    if (!choice) return;
    if (Platform.OS === 'web') choice.focus();
    else {
      Keyboard.dismiss();
      AccessibilityInfo.sendAccessibilityEvent(choice, 'focus');
    }
  }

  function reviewVisibility() {
    if (attempt.current || completed) return;
    updateBalance({ touched: true });
    if (!balanceValid) {
      balanceInput.current?.focus();
      return;
    }
    focusChoice(visibilityChoice.current);
  }

  function send(next: AccountAttempt) {
    saving.current = true;
    saveFocus.request();
    setConnectionError(null);
    Keyboard.dismiss();
    create.mutate(next);
  }

  function save(withoutRecovery = false) {
    if (attempt.current || saving.current || completed || !focused || !liveCreation.current || liveCreation.current.key !== creationKey ||
        currentSessionScope.current !== sessionScope || !creationScope || !householdReady ||
        !canUseCurrency || saveBlocked || withoutRecovery !== storageUnavailable || (withoutRecovery && earlierAttempt) ||
        ((statementCreation || sceneReceipt.hasStatementAccountOrigin()) &&
          (!liveStatement.current?.matches || !statementIsCurrent(statement)))) return;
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
    if (!canSave || !currency) return;
    if (!onlineManager.isOnline()) {
      setConnectionError('Reconnect before adding the account.');
      return;
    }
    const previous = create.variables;
    const reserved = withoutRecovery && previous?.viewer === creationScope.viewerId && previous.input.householdId === creationScope.householdId
      ? previous.recovery : undefined;
    const marker = newAccountCreationAttempt(earlier?.requestId ?? reserved?.requestId ??
      globalThis.crypto?.randomUUID?.() ?? `account-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    const next: AccountAttempt = {
      viewer: creationScope.viewerId,
      session: sessionScope,
      recovery: marker,
      withoutRecovery,
      retry: Boolean(earlier),
      ...(statement ? { statement } : {}),
      ...(typeof transferSetup === 'string' && transferSetup ? { transferSetup }
        : recordActivity === '1' ? { recordActivity: { revision, sessionScope,
          ...(typeof activityReturn === 'string' ? { activityReturn } : {}) } } : {}),
      input: {
        householdId: creationScope.householdId,
        requestId: marker.requestId,
        name: name.trim(),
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

  async function checkSave() {
    const reviewedScope = liveCreation.current;
    if (!creationScope || !earlier || !reviewedScope || reviewedScope.key !== creationKey || checkRequest.current || saving.current || forgetInFlight.current ||
        completed || checkStatus === 'saved') return;
    if (!onlineManager.isOnline() || profile.isPaused) {
      setConnectionError('Reconnect to check whether the account was added.');
      return;
    }
    const verifiedAccess = () => {
      const state = monitor.getSnapshot();
      return currentSessionScope.current === sessionScope && state.revision === revision && state.status === 'ready' && Boolean(monitor.verifiedScope());
    };
    if (!verifiedAccess()) {
      setConnectionError('Verify the original household before checking this account.');
      return;
    }
    setConnectionError(null);
    const controller = new AbortController();
    checkRequest.current = controller;
    const current = () => liveCreation.current === reviewedScope && checkRequest.current === controller && verifiedAccess();
    const review = { key: reviewedScope.key, session: sessionScope, attempt: earlier };
    saveFocus.request();
    setSaveCheck({ ...review, status: 'checking' });
    try {
      const account = await findAccountCreation(client, 'manual-account', creationScope, earlier, controller.signal);
      if (!current()) return;
      if (account) {
        setSaveCheck({ ...review, status: 'saved' });
        // A competing write can claim the key with another draft after an absent check.
        // Only a matching receipt can continue the current form's Activity or transfer task.
        if (!conflicted && original?.recovery.requestId === earlier.requestId && matchesManualCreation(account, original.input)) {
          await completeAccount(account.id, original);
        }
      } else {
        setSaveCheck({ ...review, status: 'missing' });
        attempt.current = null;
        setSaveIssue(false);
        if (!conflicted) create.reset();
      }
    } catch {
      if (current()) setSaveCheck({ ...review, status: 'failed' });
    } finally {
      if (checkRequest.current === controller) checkRequest.current = null;
    }
  }

  function finishRecoveredAccount() {
    if (!creationScope || !earlier || !liveCreation.current || liveCreation.current.key !== creationKey ||
        currentSessionScope.current !== sessionScope || checkStatus !== 'saved' || completed) return;
    void waitForAccountRecoveryStorage(manualRecovery.forget(creationScope, earlier)).catch(() => {});
    if (simplefin) dismiss();
    else finish();
    void queryClient.invalidateQueries();
  }

  async function startDifferentAccount() {
    const reviewedScope = liveCreation.current;
    if (!creationScope || !earlier || !reviewedScope || reviewedScope.key !== creationKey || forgetInFlight.current || !inactiveConflict) return;
    forgetInFlight.current = true;
    setForgetting(true);
    try {
      await waitForAccountRecoveryStorage(manualRecovery.forget(creationScope, earlier));
      const remaining = await waitForAccountRecoveryStorage(manualRecovery.read(creationScope));
      if (liveCreation.current !== reviewedScope) return;
      queryClient.setQueryData(recoveryKey, remaining);
      setSaveCheck(null);
      create.reset();
      setConnectionError(null);
    } catch {
      if (liveCreation.current === reviewedScope) setConnectionError('Could not clear the earlier account request. Try again or close this form.');
    } finally {
      forgetInFlight.current = false;
      setForgetting(false);
    }
  }

  async function reloadRecovery() {
    if (!creationScope || saving.current || recovery.isFetching) return;
    const latest = await recovery.refetch();
    if (latest.isSuccess) create.reset();
  }

  function reloadSetup() {
    if (create.isPending) return;
    if (profile.isPaused || profile.isError || !householdId) void profile.refetch();
    else void defaultCurrency.refetch();
  }

  const usualLabel = kind.isAsset ? 'Balance held' : 'Amount owed';
  const reverseLabel = kind.isAsset ? 'Overdrawn balance' : 'Credit balance';
  const balanceHint = statement
    ? 'Enter today’s balance, even if it’s 0. Importing transactions won’t change it.'
    : compactFirstSetup && !kind.isAsset && direction === 'usual'
    ? 'Enter the amount you owe as a positive number, or 0 if you owe nothing.'
    : 'Enter 0 if you’re starting with an empty account.';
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

  const setupNotice = setupError || setupPaused ? (
    <ErrorNotice message={setupPaused ? 'Reconnect to check your household currency.' : 'Could not load your household currency.'}
      onRetry={reloadSetup} />
  ) : null;
  if (statementCreation && (completed || !statement)) return (
    <Screen maxWidth="5xl">
      <ModalHeader title="Add account from statement" closeDisabled={create.isPending || completed} onClose={exit.close} />
      {exit.confirmation}
      {completed || (!setupNotice && (statementSuggestion === undefined || profile.isPending)) ? (
        <Text role="status" accessibilityLiveRegion="polite" className="px-4 py-3 text-sm text-ink-600 dark:text-ink-300">
          {completed ? 'Returning to Import…' : 'Checking statement setup…'}
        </Text>
      ) : setupNotice ?? <ErrorNotice message="Account access changed. Return to the statement to try again." />}
    </Screen>
  );

  const formInputsLocked = inputsLocked || statementUnavailable;
  const accountDetails = (
    <>
      <View>
        <Text className="mb-2 text-sm font-medium text-ink-700 dark:text-ink-300">Account type</Text>
        <View accessibilityRole="radiogroup" accessibilityLabel="Account type"
          onLayout={(event) => setTypeWidth(event.nativeEvent.layout.width)}
          {...(Platform.OS === 'web' ? { onKeyDown: moveInlineRadio } : {})} className="flex-row flex-wrap gap-2">
          {(bridgeDestination ? bridgeAccountTypes : accountTypes).map((option) => {
            const selected = option.key === kind.key && !needsDestinationType;
            const tabbable = selected || (needsDestinationType && option === cash);
            return (
              <Pressable key={option.key} ref={firstAccountSetup && tabbable ? typeChoice : undefined}
                accessibilityRole="radio" accessibilityLabel={option.name}
                tabIndex={Platform.OS === 'web' ? (tabbable && !formInputsLocked ? 0 : -1) : undefined} aria-checked={selected} accessibilityState={{ checked: selected, disabled: formInputsLocked }}
                disabled={formInputsLocked} onPress={() => changeKind(option)}
                style={{ flexBasis: columns === 3 ? '30%' : columns === 2 ? '45%' : '100%' }}
                className={`min-w-0 grow rounded-xl border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-600
                  ${tightTypes ? 'gap-[8px] p-[10px]' : 'gap-2 p-3'} ${columns === 1 ? 'min-h-12 flex-row items-center' : 'min-h-20 justify-center'} ${selected ? 'border-mint-700 bg-mint-50 dark:border-mint-300 dark:bg-mint-950' : 'border-ink-200 bg-ink-50 dark:border-ink-800 dark:bg-ink-950'}`}>
                {!tightTypes ? <Ionicons name={option.icon} size={20} color={colors.accent} accessible={false} aria-hidden /> : null}
                <Text className="min-w-0 shrink text-sm font-semibold text-ink-900 dark:text-ink-50">{option.name}</Text>
              </Pressable>
            );
          })}
        </View>
      </View>
      {simplefin && currency ? (
        <Text className="text-sm text-ink-600 dark:text-ink-300">Currency from SimpleFIN: {currency}</Text>
      ) : defaultCurrency.data && currency ? (
        <View className="gap-2">
          <ManualCurrencyPicker value={currency} household={defaultCurrency.data}
            disabled={formInputsLocked} onSelect={(code) => {
              if (attempt.current || code === currency || (liveStatement.current && !statementIsCurrent(statement))) return;
              setSelectedCurrency(code);
            }} />
          {destinationCurrency ? <Text accessibilityLiveRegion="polite" className="text-xs text-ink-600 dark:text-ink-300">
            {currency === destinationCurrency ? `Use ${destinationCurrency} to match the transfer source.`
              : `An account in ${currency} can’t receive this transfer. Choose ${destinationCurrency} to match the source.`}
          </Text> : null}
        </View>
      ) : null}
    </>
  );
  const nameField = <Field ref={nameInput} label="Account name" value={name} onChangeText={setName} onBlur={() => setNameTouched(true)}
    compact={compactForm} editable={!formInputsLocked}
    placeholder={choiceWidth < 156 ? 'My account'
      : statement ? kind.type === 'credit' ? 'Travel card' : 'Checking account' : 'Emergency fund'}
    returnKeyType="next" submitBehavior="submit"
    onSubmitEditing={() => {
      setNameTouched(true);
      if (!name.trim() || formInputsLocked) return;
      if (firstAccountSetup && (!summarizeDetails || reviewDetails)) focusChoice(typeChoice.current);
      else balanceInput.current?.focus();
    }}
    error={nameTouched && !name.trim() ? 'Enter an account name.' : undefined} />;
  return (
    <Screen maxWidth="5xl">
      <ModalHeader titleRef={simplefin ? setupHeading : undefined} title={bridgeDestination ? 'Add SimpleFIN destination' : statement ? 'Add account from statement' : 'Add manual account'}
        closeDisabled={create.isPending}
        onClose={() => { if (!saving.current) exit.close(); }} />
      {exit.confirmation}
      <ScrollView ref={saveFocus.scroll} contentContainerClassName={compactForm ? 'gap-[12px] p-[12px] pb-16 sm:p-4' : 'gap-3 p-4 pb-16'} keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets={Platform.OS === 'ios'}
        keyboardDismissMode={formKeyboardDismissMode(Platform.OS)}>
        {setupNotice}
        {currency && !canUseCurrency ? <ErrorNotice message={`${currency} isn’t supported for manual balances. Choose an account currency with two decimal places.`} /> : null}
        {creationScope && waitsForRecovery ? <Text accessibilityLiveRegion="polite" className="text-sm text-ink-600 dark:text-ink-300">
          Checking for an earlier account save…
        </Text> : null}
        {earlier && !completed ? <Card className="items-start gap-2 p-4">
          <Text ref={saveFocus.message} tabIndex={-1} accessibilityLiveRegion="polite" className="text-sm leading-5 text-ink-700 dark:text-ink-200">
            {checkStatus === 'saved' ? 'An account from the earlier request was already added.'
              : inactiveConflict ? 'The earlier request can’t be reused. No active account was found for it.'
                : checkStatus === 'missing' ? 'No active account was found for this attempt. Adding uses the same request to avoid adding it twice.'
                : checkStatus === 'failed' ? 'Could not check the earlier account save. Try checking again.'
                  : 'This account may already be saved. Check before adding it again.'}
          </Text>
          {checkStatus === 'saved' ? <Button label="Done" onPress={finishRecoveredAccount} />
            : <Button label="Check account save" variant="secondary" disabled={create.isPending || forgetting || checkStatus === 'checking'}
              loading={checkStatus === 'checking'} onPress={() => void checkSave()} />}
          {inactiveConflict ? <Button label="Start a different account" variant="ghost" loading={forgetting}
            onPress={() => void startDifferentAccount()} /> : null}
        </Card> : null}
        <View className={`gap-4 ${sideBySide ? 'flex-row items-start' : ''}`}>
          <Card className={`${compactForm ? 'gap-[14px] p-[14px] sm:p-5' : 'gap-5 p-5'} ${sideBySide ? 'min-w-0 flex-1' : ''}`}>
            {Platform.OS === 'web' ? (
              <View pointerEvents="none" aria-hidden className="absolute h-px w-4 opacity-0"
                onLayout={({ nativeEvent }) => setWebTextScale(nativeEvent.layout.width / 16)} />
            ) : null}
            {!statement ? nameField : null}
            {summarizeDetails ? (
              <Pressable ref={detailsFocus.target('details')} accessibilityRole="button"
                accessibilityLabel={`Review type and currency, ${detailSelection}`} accessibilityState={{ expanded: reviewDetails, disabled: formInputsLocked }}
                aria-expanded={reviewDetails} aria-controls={reviewDetails ? detailsId : undefined} disabled={formInputsLocked}
                onPress={() => {
                  if (formInputsLocked || attempt.current || !focused || !isCurrentSession() || (statement && !statementIsCurrent(statement))) return;
                  if (reviewDetails) closeDetails();
                  else setReviewDetails(true);
                }}
                className="min-h-[56px] flex-row items-center gap-[10px] rounded-2xl border border-mint-200 bg-mint-50 px-[10px] py-[8px] hover:bg-mint-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-600 dark:border-mint-900 dark:bg-mint-950 dark:hover:bg-mint-900">
                <View className="h-[36px] w-[36px] shrink-0 items-center justify-center rounded-xl bg-white dark:bg-mint-900">
                  <Ionicons name={statement && kind.type === 'depository' ? 'business-outline' : kind.icon} size={20} color={colors.accent} accessible={false} aria-hidden />
                </View>
                <View className="min-w-0 flex-1 gap-[2px]">
                  <Text className="text-base font-semibold text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">{detailSelection}</Text>
                  <Text className="text-sm text-mint-800 dark:text-mint-200 web:[overflow-wrap:anywhere]">Review type and currency</Text>
                </View>
                <Ionicons name={reviewDetails ? 'chevron-up' : 'chevron-down'} size={16} color={colors.accent} accessible={false} aria-hidden />
              </Pressable>
            ) : null}
            {!summarizeDetails || reviewDetails ? (
              <View nativeID={summarizeDetails ? detailsId : undefined} {...(summarizeDetails ? inlineEscape(closeDetails) : {})}
                className="gap-5">
                {accountDetails}
              </View>
            ) : null}
            {statement ? nameField : null}
            <View className="gap-2" onLayout={({ nativeEvent }) => setBalanceWidth(nativeEvent.layout.width)}>
              <Text className="text-sm font-medium text-ink-700 dark:text-ink-300">{statement ? 'Current balance' : 'Opening balance'}</Text>
              <SegmentedControl options={[{ label: usualLabel, value: 'usual' }, { label: reverseLabel, value: 'reverse' }]}
                columns={choiceWidth < (kind.isAsset ? 204 : 168) ? 1 : undefined}
                value={direction} compact={compactForm} disabled={formInputsLocked || !balanceReady}
                onChange={(value) => { if (!saving.current && !completed && balanceReady && direction !== value) updateBalance({ direction: value }); }} />
              <Field ref={balanceInput} label={`${direction === 'reverse' ? reverseLabel : usualLabel}${currency ? ` (${currency})` : ''}`}
                value={balance} onChangeText={(amount) => updateBalance({ amount })} onBlur={() => updateBalance({ touched: true })}
                placeholder={choiceWidth < 156 ? 'Amount' : 'Enter amount'}
                returnKeyType="next" submitBehavior="submit" onSubmitEditing={reviewVisibility}
                inputMode="decimal" keyboardType="decimal-pad" compact={compactForm} editable={!formInputsLocked && balanceReady}
                error={balanceTouched && !balanceValid ? 'Enter 0 or a positive amount with up to two decimal places.' : undefined}
                description={canUseCurrency ? !balance.trim() && otherBalanceEntered
                  ? 'Amounts entered in other currencies are kept in this draft.' : balanceHint : undefined} />
              {!statement ? <Text className="text-xs leading-5 text-ink-600 dark:text-ink-300">
                {canUseCurrency ? 'Balance history starts today.' : !setupError && !setupPaused && !currency ? 'Loading household currency…' : null}
              </Text> : null}
            </View>
            <View ref={familySharingOpen ? undefined : visibilityChoice}
              tabIndex={!familySharingOpen && Platform.OS === 'web' ? -1 : undefined} className="gap-2">
              <Text className="text-sm font-medium text-ink-700 dark:text-ink-300">Who can see this account?</Text>
              {familySharingOpen ? <SegmentedControl selectedRef={visibilityChoice} options={[{ value: 'private', label: 'Only me' }, { value: 'family', label: 'Family' }]}
                columns={choiceWidth < 136 ? 1 : undefined}
                value={visibility} compact={compactForm} disabled={formInputsLocked} onChange={(value) => { if (!attempt.current && !completed) setVisibility(value); }} /> : null}
              {visibility === 'family' ? <NewAccountAudience audience={audience} busy={inputsLocked} records="this account and its transactions" /> : (
                <Text className="text-xs leading-5 text-ink-600 dark:text-ink-300">Only you can see this account and its transactions.</Text>
              )}
            </View>
          </Card>
          <View className={`gap-4 ${sideBySide ? 'w-[296px]' : ''}`}>
            <Card className={`border-mint-200 bg-mint-50 dark:border-mint-900 dark:bg-mint-950 ${compactForm ? 'p-[14px]' : 'gap-3 p-5'}`}>
              {!compactForm ? <IconBadge name={kind.icon} size={42} /> : null}
              <View>
                <Text className="text-sm font-semibold text-mint-900 dark:text-mint-100">Net worth contribution</Text>
                <Text accessibilityLiveRegion="polite" aria-live="polite" className={`mt-1 max-w-full font-semibold tabular-nums tracking-tight web:[overflow-wrap:anywhere] text-ink-950 dark:text-ink-50 ${compactForm ? 'text-xl' : 'text-3xl'}`}>
                  {balanceValid && currency && canUseCurrency ? formatMoney(contribution, { currency }) : '—'}
                </Text>
              </View>
            </Card>
            {connectionError ? <ErrorNotice message={connectionError} /> : null}
            {create.error && !saveIssue && !storageUnavailable && !earlierAttempt ? <ErrorNotice message={create.error.message}
              onRetry={create.error.code === '22023' ? reloadSetup : undefined} /> : null}
            {statement && statementMismatch ? (
              <View className="items-start gap-[6px] rounded-xl border border-amber-200 bg-amber-50 p-[12px] dark:border-amber-900 dark:bg-amber-950">
                <Text accessibilityLiveRegion="polite" aria-live="polite" className="text-sm text-amber-950 dark:text-amber-200">
                  {bridgeDestination ? `This SimpleFIN destination requires ${statement.currency}.`
                    : `This statement requires a ${statement.type === 'credit' ? 'credit card' : 'bank account'} in ${statement.currency}.`}
                </Text>
                <Button label={bridgeDestination ? 'Use preview currency' : 'Use statement details'} variant="secondary" disabled={formInputsLocked} onPress={restoreStatementDetails}
                  className="!px-[12px] !py-[6px] web:!min-h-[44px]" />
              </View>
            ) : null}
            {creationScope && (storageUnavailable || (earlierAttempt && !earlier)) ? <View className="items-start gap-2">
              <ErrorNotice message={earlierAttempt ? 'Check the earlier account save before adding another.'
                : 'This device couldn’t keep an account recovery key. An interrupted save may need to be checked in Accounts.'}
                onRetry={() => void reloadRecovery()} />
              {storageUnavailable && !earlierAttempt ? <Button ref={statement ? detailsFocus.target('save') : undefined} label="Add without recovery" variant="secondary"
                onPress={() => save(true)} disabled={inputsLocked || saveBlocked || !householdReady || !canUseCurrency ||
                  (visibility === 'family' && !audience.expectedReaders)} /> : null}
            </View> : null}
            {!saveIssue && !storageUnavailable ? <Button ref={statement ? detailsFocus.target('save') : undefined}
              label={create.isPending ? 'Adding account…' : 'Add account'} onPress={() => save()}
              className={statement ? '!px-[12px] !py-[6px] web:!min-h-[44px]' : undefined}
              loading={create.isPending} disabled={!householdReady || !canUseCurrency || inputsLocked || saveBlocked ||
                (visibility === 'family' && !audience.expectedReaders)} /> : null}
            {!statement ? <Pressable accessibilityRole="button" accessibilityState={{ disabled: inputsLocked }}
              onPress={() => { if (!attempt.current && !completed) replaceModal('/account/new-property'); }} disabled={inputsLocked}
              className="min-h-11 justify-center rounded-xl px-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-600">
              <Text className="text-sm font-semibold text-mint-800 dark:text-mint-300">Add a property instead</Text>
            </Pressable> : null}
          </View>
        </View>
      </ScrollView>
    </Screen>
  );
}
