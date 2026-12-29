import { useReportingDate } from '../../lib/useReportingDate';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode, type RefObject } from 'react';
import { AccessibilityInfo, Keyboard, Platform, Pressable, ScrollView, Text, useWindowDimensions, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useFocusEffect, useIsFocused, useLocalSearchParams, useRouter } from 'expo-router';
import { onlineManager, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  accountsQuery,
  ACTIVITY_SETUP_HELP,
  BUDGET_CURRENCY,
  canConfirmManualAccountBalance,
  canReviewManualActivityBalance,
  captureManualTransaction,
  categoryTreeQuery,
  eligibleManualRuleAccount,
  formatExactMoney,
  formatFullDate,
  manualActivityAccounts,
  isValidIsoDate,
  parseManualAccountAmount,
  profileQuery,
  tagsQuery,
  type AccountRow,
  type CategoryRow,
  type ManualCaptureInput,
  type ManualCaptureKind,
} from '@mintea/core';

import { useAuth } from '../../lib/auth';
import { useTransferAccountSetup } from '../../lib/accountAccessBoundary';
import { refreshRecordedActivity } from '../../lib/refreshRecordedActivity';
import { deliverRecordedActivity, recordDuringAccountSetup, recordedActivityBalanceNote } from '../../lib/recordedActivityOutcome';
import { manualRecordingScope, manualRecordingStore } from '../../lib/manualRecording';
import { withRequestDeadline } from '../../lib/requestDeadline';
import { accountChoiceLabel } from '../../lib/accountDisambiguation';
import { categoryImpact, categoryImpactContext } from '../../lib/categoryImpact';
import { receiptUploadsEnabled } from '../../lib/receiptAvailability';
import { canUseReceiptFiles } from '../../lib/receiptFile';
import { BREAKPOINTS } from '../../lib/breakpoints';
import { decimalFormAmount, formKeyboardDismissMode } from '../../lib/formKeyboard';
import { useReplaceRouteModal, useRouteModal } from '../../lib/routeModal';
import { useDismiss } from '../../lib/useDismiss';
import { useMotionAllowed } from '../../lib/useMotionAllowed';
import { useTheme } from '../../lib/theme';
import { useAccountDisambiguation } from '../../lib/useAccountDisambiguation';
import { AccountPicker } from '../../components/AccountPicker';
import { BillDateInput } from '../../components/BillDateInput';
import { CategoryPicker } from '../../components/CategoryPicker';
import { ManualRecordingReview, useManualRecordingCheck } from '../../components/ManualRecordingCheck';
import { RequireAuth } from '../../components/RequireAuth';
import { SaveSummary } from '../../components/SaveSummary';
import { TagList } from '../../components/TagChip';
import { TagPicker } from '../../components/TagPicker';
import { Button, Card, ErrorNotice, Field, ModalHeader, Screen, SegmentedControl } from '../../components/ui';
import { TransactionAmount } from '../../components/TransactionAmount';
import { TransactionFormHeader } from '../../components/TransactionFormHeader';
import { useDraftExit } from '../../components/useDraftExit';
import { LeafContours } from '../../components/overview/MonthlyCards';

type EntryKind = ManualCaptureKind | 'refund';

const MODES: { value: EntryKind; label: string }[] = [
  { value: 'expense', label: 'Expense' },
  { value: 'income', label: 'Income' },
  { value: 'refund', label: 'Refund' },
  { value: 'transfer', label: 'Transfer' },
];
const FOCUS = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-500';

type RecordingRequest = {
  input: ManualCaptureInput; viewerId: string; sessionScope: object; openReceipt: boolean; localScope: string | null; checking?: boolean;
  withoutRecovery?: boolean;
};
class RecordingRecoveryUnavailable extends Error {}
const DEFINITIVE_REJECTIONS = new Set(['22023', '42501', 'P0002', '23503', '23514']);
const RECOVERY_STORAGE_WAIT_MS = 5_000;

function PickerField({
  label, value, icon, detail, error, disabled, onPress, buttonRef, compact = false,
}: {
  label: string;
  value: string;
  icon: ComponentProps<typeof Ionicons>['name'];
  detail?: ReactNode;
  error?: string;
  disabled?: boolean;
  onPress: () => void;
  buttonRef?: RefObject<View | null>;
  compact?: boolean;
}) {
  const { colors } = useTheme();
  return (
    <View className="gap-1.5">
      <Text className="text-sm font-medium text-ink-700 dark:text-ink-200">{label}</Text>
      <Pressable
        ref={buttonRef}
        onPress={onPress}
        disabled={disabled}
        accessibilityRole="button"
        accessibilityLabel={[label, value, typeof detail === 'string' ? detail : null].filter(Boolean).join(', ')}
        accessibilityHint={error}
        accessibilityState={{ disabled }}
        className={`flex-row items-center rounded-xl border disabled:opacity-60 ${FOCUS} ${compact
          ? 'min-h-[44px] android:min-h-[48px] gap-[6px] px-[8px] py-[6px]' : 'min-h-12 gap-2.5 px-3 py-2.5'} ${
          error ? 'border-red-500' : 'border-ink-200 dark:border-ink-700'
        } bg-white hover:bg-ink-50 dark:bg-ink-900 dark:hover:bg-ink-800`}
      >
        <Ionicons aria-hidden accessible={false} name={icon} size={19} color={colors.accent} />
        <View className="min-w-0 flex-1">
          <Text className="text-sm font-semibold text-ink-900 dark:text-ink-100 web:[overflow-wrap:anywhere]">{value}</Text>
          {detail ? (
            typeof detail === 'string'
              ? <Text className="mt-0.5 text-xs leading-4 text-ink-600 dark:text-ink-400 web:[overflow-wrap:anywhere]">{detail}</Text>
              : <View className="mt-1">{detail}</View>
          ) : null}
        </View>
        <Ionicons aria-hidden accessible={false} name="chevron-forward" size={16} color={colors.textMuted} />
      </Pressable>
      {error ? <Text accessibilityLiveRegion="polite" className="text-sm text-red-700 dark:text-red-300">{error}</Text> : null}
    </View>
  );
}

function accountHint(account: AccountRow | undefined) {
  if (!account) return undefined;
  return [
    account.is_manual ? 'Manual' : 'Connected',
    account.visibility === 'family' ? 'Shared with household' : 'Private',
    account.mask ? `••${account.mask}` : null,
    account.currency,
  ]
    .filter(Boolean).join(' · ');
}

function NewTransaction() {
  const { client, queryViewer, session, sessionScope } = useAuth();
  const router = useRouter();
  const openModal = useRouteModal();
  const replaceModal = useReplaceRouteModal();
  const focused = useIsFocused();
  const { handoff, scene, monitor, revision } = useTransferAccountSetup();
  const motionAllowed = useMotionAllowed();
  const scroll = useRef<ScrollView>(null);
  const validationSummary = useRef<Text>(null);
  const dismiss = useDismiss('/(tabs)/transactions');
  const { accountId: linkedAccountId, accountUnavailable, activityReturn, accountSetupReturn, entryKind } = useLocalSearchParams<{
    accountId?: string; accountUnavailable?: string; activityReturn?: string; accountSetupReturn?: string; entryKind?: string | string[];
  }>();
  const queryClient = useQueryClient();
  const { width, fontScale } = useWindowDimensions();
  const [webTextScale, setWebTextScale] = useState(1);
  const insets = useSafeAreaInsets();
  const native = Platform.OS !== 'web';
  const android = Platform.OS === 'android';
  const readableWidth = (width - insets.left - insets.right) / Math.max(1, fontScale, webTextScale);
  const compactForm = readableWidth < 260;
  const wideForm = readableWidth >= BREAKPOINTS.lg;
  const modeColumns = readableWidth < 230 ? 1 : readableWidth < 380 ? 2 : undefined;
  const { colors } = useTheme();

  const profile = useQuery({ ...profileQuery(client), refetchOnMount: 'always' });
  const accounts = useQuery({ ...accountsQuery(client), refetchOnMount: 'always' });
  const tags = useQuery(tagsQuery(client));
  const householdId = profile.data?.household_id;
  const ownerId = profile.data?.id;
  const earlierRecording = useManualRecordingCheck(profile.isSuccess && !profile.isPlaceholderData && ownerId === queryViewer
    ? householdId : undefined);
  const accountQualifiers = useAccountDisambiguation(accounts.data, ownerId, profile.isSuccess && !profile.isPaused ? householdId : undefined);
  const householdDay = useReportingDate(profile.data?.timezone ?? 'UTC');
  const today = ownerId === queryViewer && profile.data?.timezone && profile.isSuccess ? householdDay : '';

  const initialKind = useRef<EntryKind>(
    entryKind === 'income' || entryKind === 'refund' || entryKind === 'transfer' ? entryKind : 'expense',
  ).current;
  const [kind, setKind] = useState(initialKind);
  const initialAccountId = useRef(typeof linkedAccountId === 'string' ? linkedAccountId : null).current;
  const filteredAccountUnavailable = useRef(accountUnavailable === '1').current;
  const [accountId, setAccountId] = useState<string | null>(initialAccountId);
  const suggested = useRef<string | null>(null);
  const suggestedTransfer = useRef<Pick<AccountRow, 'id' | 'currency'> | undefined>(undefined);
  // A connected account can hold a purchase draft even when it cannot be used for transfers.
  const [transferSourceId, setTransferSourceId] = useState<string | null>(null);
  const [transferCurrency, setTransferCurrency] = useState<string | undefined>();
  const [transferSourceChosen, setTransferSourceChosen] = useState(false);
  const [destinationId, setDestinationId] = useState<string | null>(null);
  const [amountDraft, setAmountDraft] = useState<{ value: string; currency?: string; cleared?: boolean }>({ value: '' });
  const amount = amountDraft.value;
  const [description, setDescription] = useState('');
  const [dateOverride, setDateOverride] = useState<string | null>(null);
  const [draftDay, setDraftDay] = useState<string | null>(null);
  const [category, setCategory] = useState<CategoryRow | null>(null);
  const [categoryNotice, setCategoryNotice] = useState<string | null>(null);
  const [tagIds, setTagIds] = useState<string[]>([]);
  const [skipRulesAccount, setSkipRulesAccount] = useState<string | null>(null);
  const [notes, setNotes] = useState('');
  const [showDetails, setShowDetails] = useState(false);
  const [picker, setPicker] = useState<'account' | 'destination' | 'category' | 'tags' | null>(null);
  const categoryTree = useQuery({ ...categoryTreeQuery(client), enabled: picker === 'category' || Boolean(category),
    ...(kind === 'refund' ? { staleTime: 0 } : {}) });
  const [returningFromSetup, setReturningFromSetup] = useState(() => handoff.has(scene));
  const [restoredConflict, setRestoredConflict] = useState(false);
  const [saveFailure, setSaveFailure] = useState<{ attempt: number; reason: 'validation' | 'sharing' } | null>(null);
  const attempted = saveFailure !== null;
  const revealedFailure = useRef(saveFailure);
  useLayoutEffect(() => {
    if (saveFailure === revealedFailure.current) return;
    revealedFailure.current = saveFailure;
    if (!saveFailure || !focused) return;
    if (saveFailure.reason === 'sharing') {
      scroll.current?.scrollTo({ y: 0, animated: motionAllowed });
      return;
    }
    const summary = validationSummary.current;
    if (!summary) return;
    scroll.current?.scrollTo({ y: 0, animated: false });
    if (native) AccessibilityInfo.sendAccessibilityEvent(summary, 'focus');
    else summary.focus();
  }, [focused, motionAllowed, native, saveFailure]);
  const pendingRequest = useRef<RecordingRequest | null>(null);
  const [recordingIssue, setRecordingIssue] = useState<'unconfirmed' | 'check-activity' | null>(null);
  const [connectionMessage, setConnectionMessage] = useState<string | null>(null);
  const saving = useRef(false);
  const completedExit = useRef(false);
  const completedAt = useRef<number | undefined>(undefined);
  const recordedHeading = useRef<Text>(null);
  const fromBalanceTrigger = useRef<View>(null);
  const toBalanceTrigger = useRef<View>(null);
  const balanceReturn = useRef<{ id: string; trigger: RefObject<View | null>; departed: boolean } | null>(null);
  const accountTrigger = useRef<View>(null);
  const destinationTrigger = useRef<View>(null);
  const categoryTrigger = useRef<View>(null);
  const manualAccountTrigger = useRef<View>(null);

  useFocusEffect(useCallback(() => {
    if (!handoff.has(scene)) {
      setReturningFromSetup(false);
      return;
    }
    let active = true;
    void handoff.verifyReturn(scene, monitor).then(() => {
      const scope = monitor.verifiedScope();
      if (!active || !scope || monitor.getSnapshot().revision !== revision) return;
      const draft = handoff.take(scene, queryViewer, revision, scope, sessionScope);
      if (draft) {
        setKind('transfer');
        setAccountId(draft.transactionAccount.id);
        suggested.current = draft.transactionAccount.suggestedId;
        setTransferSourceId(draft.accountId);
        setTransferCurrency(draft.sourceCurrency);
        setTransferSourceChosen(draft.sourceChosen);
        setDestinationId(draft.destinationId);
        setAmountDraft({ value: draft.amount, currency: draft.amountCurrency });
        setDescription(draft.description);
        setDateOverride(draft.date);
        setTagIds(draft.tagIds);
        setNotes(draft.notes);
        setShowDetails(draft.showDetails);
      }
      setReturningFromSetup(false);
    });
    return () => { active = false; };
  }, [handoff, scene, monitor, revision, queryViewer, sessionScope]));

  const date = dateOverride ?? draftDay ?? today;
  const isTransfer = kind === 'transfer';
  const isRefund = kind === 'refund';
  const categoryGroup = categoryTree.data?.find(({ categories }) => categories.some(({ id }) => id === category?.id));
  const currentCategory = categoryGroup?.categories.find(({ id }) => id === category?.id);
  const verifiedCategories = categoryTree.isSuccess && !categoryTree.isPaused && !categoryTree.isPlaceholderData;
  const expenseCategory = verifiedCategories && categoryGroup?.type === 'expense' && currentCategory?.system_key !== 'uncategorized'
    ? currentCategory : undefined;
  const validRefund = !isRefund || Boolean(expenseCategory && !categoryTree.isFetching);
  const entry = accounts.data && !accounts.isPlaceholderData && !profile.isPlaceholderData && householdId && ownerId && ownerId === queryViewer
    ? manualActivityAccounts(accounts.data, householdId, ownerId) : null;
  const eligible = entry?.eligible ?? [];
  const dirty = Boolean(amount || description || notes || tagIds.length || skipRulesAccount || category || kind !== initialKind
    || accountId !== initialAccountId || transferSourceChosen || destinationId !== null || (dateOverride !== null && dateOverride !== today));
  // Keep the displayed date once a draft has begun, including across midnight.
  useEffect(() => {
    if (!dirty) setDraftDay(null);
    else if (today) setDraftDay((current) => current ?? today);
  }, [dirty, today]);
  const ownedManual = eligible.filter((account) =>
    account.owner_user_id === ownerId && account.is_manual && !account.plaid_item_id && !account.plaid_account_id,
  );
  const sourceOptions = isTransfer ? ownedManual : eligible;
  // Account suggestions can follow the list while the form is clean. Hold
  // them once editing starts so a refresh cannot change the draft's account.
  const singleId = !filteredAccountUnavailable && eligible.length === 1 ? eligible[0]?.id ?? null : null;
  const initialTransferSource = initialKind === 'transfer'
    ? ownedManual.find((account) => account.id === (initialAccountId ?? singleId)) : undefined;
  useEffect(() => {
    if (!dirty) {
      suggested.current = singleId;
      suggestedTransfer.current = initialTransferSource && { id: initialTransferSource.id, currency: initialTransferSource.currency };
    }
  }, [dirty, initialTransferSource, singleId]);
  const transactionAccountId = accountId ?? (dirty ? suggested.current : singleId);
  const suggestedTransferSource = dirty ? suggestedTransfer.current : initialTransferSource;
  const transferAccountId = transferSourceId ?? suggestedTransferSource?.id ?? null;
  const expectedTransferCurrency = transferSourceId === null ? suggestedTransferSource?.currency : transferCurrency;
  const selectedId = isTransfer ? transferAccountId : transactionAccountId;
  const transferSource = ownedManual.find((account) =>
    account.id === transferAccountId && (!expectedTransferCurrency || account.currency === expectedTransferCurrency));
  const source = isTransfer ? transferSource : eligible.find((account) => account.id === transactionAccountId);
  // A single-sided entry can also carry a transfer category. The server
  // already excludes that category from rules and rejects a skip flag.
  const skipRulesAccountId = !isTransfer && categoryGroup?.type !== 'transfer' &&
    eligibleManualRuleAccount(source, ownerId) ? source.id : null;
  const skipSavedRules = skipRulesAccountId !== null && skipRulesAccountId === skipRulesAccount;
  const transferDestinations = source ? ownedManual.filter((account) =>
    account.id !== source.id && account.currency === source.currency,
  ) : [];
  const destination = isTransfer ? transferDestinations.find((account) => account.id === destinationId) : undefined;
  const sourceLabel = source ? accountChoiceLabel(source, accountQualifiers) : '';
  const destinationLabel = destination ? accountChoiceLabel(destination, accountQualifiers) : '';
  const accountBalanceNote = !source ? null
    : isTransfer ? 'Recording leaves both account balances unchanged. Update them in Accounts.'
    : source.is_manual ? `Recording leaves ${source.visibility === 'family' ? 'the shared balance' : 'this account’s balance'} unchanged. Update it in Accounts.`
    : 'Your bank updates the balance. If your bank also imports this transaction, it can be counted twice.';

  const wrongAmountCurrency = Boolean(amount && amountDraft.currency && source && amountDraft.currency !== source.currency);
  const editableAmount = wrongAmountCurrency ? '' : amount;
  const keyboardAmount = decimalFormAmount(editableAmount);
  const magnitude = keyboardAmount === null ? null : parseManualAccountAmount(keyboardAmount);
  const validAmount = magnitude !== null && magnitude > 0;
  const validDate = isValidIsoDate(date) && date >= '1900-01-01';
  const validDescription = isTransfer || Boolean(description.trim());
  const selectedTags = (tags.data ?? []).filter(({ id }) => tagIds.includes(id));
  const manualImpact = !isTransfer && !isRefund
    ? categoryImpactContext([{ amount_cents: kind === 'expense' ? -1 : 1, currency: source?.currency }], BUDGET_CURRENCY)
    : undefined;
  const categoryNote = manualImpact && verifiedCategories && categoryGroup && currentCategory
    ? categoryImpact(currentCategory, categoryGroup.type, manualImpact) : null;
  const outsideBudgetCurrency = source && source.currency !== BUDGET_CURRENCY && (kind === 'expense' || isRefund);

  const receiptEligible = Boolean(receiptUploadsEnabled && canUseReceiptFiles && !isTransfer && ownerId && source?.owner_user_id === ownerId);
  const create = useMutation({
    networkMode: 'always',
    gcTime: 0,
    mutationFn: async ({ input, localScope, checking, withoutRecovery }: RecordingRequest) => {
      if (!checking && !withoutRecovery) {
        if (!localScope) throw new RecordingRecoveryUnavailable();
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            manualRecordingStore.remember(localScope, input.requestId),
            new Promise<never>((_, reject) => {
              timer = setTimeout(() => reject(new RecordingRecoveryUnavailable()), RECOVERY_STORAGE_WAIT_MS);
            }),
          ]);
        } catch {
          throw new RecordingRecoveryUnavailable();
        } finally {
          clearTimeout(timer);
        }
      }
      return withRequestDeadline((signal) => captureManualTransaction(client, input, signal),
        'Couldn’t confirm this recording.');
    },
    onSuccess: (_, request) => {
      completedAt.current = Date.now();
      if (request.localScope) void manualRecordingStore.forget(request.localScope, request.input.requestId).catch(() => {});
      setRecordingIssue(null);
      refreshRecordedActivity(queryClient);
    },
    onError: (error, request) => {
      if (error instanceof RecordingRecoveryUnavailable) {
        // Storage may have written the marker before reporting a failure. No
        // capture was sent, so clear just this attempt and release the draft.
        if (request.localScope) void manualRecordingStore.forget(request.localScope, request.input.requestId).catch(() => {});
        pendingRequest.current = null;
        return;
      }
      const code = (error as Error & { code?: string }).code;
      if (code === 'MT409') {
        // An exact replay returns its existing receipt before this check.
        // A visibility conflict therefore means nothing was written, even
        // after a lost reply. Never retry against a new audience on our own.
        if (request.localScope) void manualRecordingStore.forget(request.localScope, request.input.requestId).catch(() => {});
        pendingRequest.current = null;
        setRecordingIssue(null);
        setSaveFailure((failure) => ({ attempt: (failure?.attempt ?? 0) + 1, reason: 'sharing' }));
        const recheck = handoff.rememberRejected(scene, request.viewerId, request.input.householdId, request.sessionScope,
          revision, monitor, {
            kind, category: isTransfer ? null : category, accountId: request.input.accountId,
            transactionAccount: { id: accountId, suggestedId: suggested.current },
            destinationId: request.input.destinationAccountId ?? null, currency: request.input.currency,
            amount, description, date: request.input.date, tagIds: [...tagIds], notes, showDetails,
          });
        void queryClient.invalidateQueries({ queryKey: ['accounts'] });
        return recheck;
      } else if (code === '23505') {
        setRecordingIssue('check-activity');
      } else if (!request.checking && (DEFINITIVE_REJECTIONS.has(code ?? '') ||
          (request.input.skipSavedRules && code === 'PGRST202'))) {
        if (request.localScope) void manualRecordingStore.forget(request.localScope, request.input.requestId).catch(() => {});
        pendingRequest.current = null;
        return;
      } else {
        setRecordingIssue('unconfirmed');
      }
      refreshRecordedActivity(queryClient);
    },
    onSettled: () => { saving.current = false; },
  });
  const recoveryUnavailable = create.error instanceof RecordingRecoveryUnavailable;
  const addReceiptAfterRetry = create.variables?.openReceipt === true && receiptEligible;
  const recording = create.isPending;
  const busy = recording || returningFromSetup || create.isSuccess || recordingIssue !== null;
  const paused = accounts.isPaused || profile.isPaused;
  const queryError = paused || profile.isError || accounts.isError || entry?.scopeChanged ||
    (accounts.isSuccess && profile.isSuccess && !entry);
  const checking = !accounts.isSuccess || !profile.isSuccess || accounts.isFetching || profile.isFetching;
  useLayoutEffect(() => {
    if (checking || queryError || !ownerId || ownerId !== queryViewer || !householdId) return;
    const scope = monitor.verifiedScope();
    if (!scope || monitor.getSnapshot().revision !== revision) return;
    const draft = handoff.takeRejected(scene, ownerId, householdId, sessionScope, revision, scope);
    if (!draft) return;
    const candidates = draft.kind === 'transfer' ? ownedManual : eligible;
    const available = (id: string) => candidates.some((row) => row.id === id && row.owner_user_id === ownerId &&
      row.household_id === householdId && row.currency === draft.currency);
    if (!available(draft.accountId) || (draft.destinationId && !available(draft.destinationId))) return;
    setKind(draft.kind);
    if (draft.kind === 'transfer') {
      setTransferSourceId(draft.accountId);
      setTransferCurrency(draft.currency);
      setAccountId(draft.transactionAccount.id);
      suggested.current = draft.transactionAccount.suggestedId;
    } else {
      setAccountId(draft.accountId);
    }
    setDestinationId(draft.destinationId);
    setAmountDraft({ value: draft.amount, currency: draft.currency });
    setDescription(draft.description);
    setCategory(draft.category);
    setDateOverride(draft.date);
    setTagIds(draft.tagIds);
    setNotes(draft.notes);
    setShowDetails(draft.showDetails);
    setRestoredConflict(true);
  }, [checking, queryError, ownerId, queryViewer, householdId, monitor, revision, handoff, scene,
    sessionScope, eligible, ownedManual]);

  const sharedSource = source?.visibility === 'family';
  const sharedDestination = destination?.visibility === 'family';
  const privateTransferSide = isTransfer && source && destination && sharedSource !== sharedDestination;
  const sharedEntry = sharedSource && sharedDestination
    ? `The outgoing entry in ${sourceLabel} and the incoming entry in ${destinationLabel} are shared.`
    : sharedSource ? `The ${isTransfer ? 'outgoing entry' : 'entry'} in ${sourceLabel} is shared.`
      : sharedDestination ? `The incoming entry in ${destinationLabel} is shared.` : null;
  // Use the current account rows after setup, including the visibility the new
  // account was actually saved with. Avoid describing an unverified audience.
  const recordingAudience = !checking && !queryError && !returningFromSetup && sharedEntry
    ? `${sharedEntry} Family members with access can see the account, amount, date${isTransfer ? '' : ', category'}, and any description, memo, or tags you add.${
      privateTransferSide ? ' The private account’s name and balance stay private unless you include them in the description, memo, or tags.' : ''
    }`
    : undefined;
  const needsTransferSetup = !checking && !queryError && isTransfer &&
    (source ? transferDestinations.length === 0 : new Set(ownedManual.map(({ currency }) => currency)).size === ownedManual.length);
  const sourceUnavailable = !source && !queryError && !checking && (selectedId || filteredAccountUnavailable) &&
    (isTransfer || sourceOptions.length);
  const unavailableSourceMessage = isTransfer
    ? 'This account changed or is unavailable. Choose an account to continue.'
    : 'This account is no longer available. Choose another.';
  const sourceError = sourceUnavailable ? unavailableSourceMessage : !source ? 'Choose an account.' : undefined;
  const destinationUnavailable = source && !destination && destinationId && !checking && !queryError;
  const destinationError = isTransfer && !destination
    ? destinationUnavailable ? 'This destination changed or is unavailable. Choose another.' : 'Choose a destination account.'
    : undefined;
  const refundError = !validRefund ? 'Choose an available expense category for the original purchase.' : undefined;
  const amountError = !validAmount ? 'Enter a positive amount with up to two decimal places.' : undefined;
  const dateError = !validDate ? 'Enter a calendar date in 1900 or later.' : undefined;
  const descriptionError = !validDescription ? 'Enter a description.' : undefined;
  const validationMessage = refundError ?? sourceError ?? destinationError ?? amountError ?? dateError ?? descriptionError;
  const setup = !checking && !queryError ? entry?.setup : null;
  const recordDisabled = returningFromSetup || !!queryError || checking || sourceOptions.length === 0 ||
    (isTransfer && (!source || !destination)) || earlierRecording.blocksEntry;
  const exit = useDraftExit({
    dirty: !create.isSuccess && dirty,
    busy: recording || returningFromSetup || picker !== null,
    dismiss,
    onSave: !recordDisabled && !picker && !busy ? submit : undefined,
    onEscape: create.isSuccess ? closeSaved : undefined,
    pendingSave: recordingIssue ? { title: 'Close this entry?', leaveLabel: 'Close entry' } : undefined,
    message: recordingIssue
      ? 'This transaction may already be recorded. Closing the form won’t undo it. Check Transactions before entering it again.'
      : 'Your unsaved activity will be cleared.',
  });
  const accountEditorBlocked = busy || Boolean(picker || exit.confirmation);
  const completed = create.variables;
  const savedInput = create.isSuccess && completed && !queryError && !profile.isPlaceholderData && !accounts.isPlaceholderData &&
    completed.sessionScope === sessionScope && completed.viewerId === queryViewer && completed.viewerId === ownerId &&
    completed.input.householdId === householdId ? completed.input : undefined;
  const savedFrom = savedInput && eligible.find(({ id }) => id === savedInput.accountId);
  const savedTo = savedInput?.destinationAccountId ? eligible.find(({ id }) => id === savedInput.destinationAccountId) : undefined;
  const recorded = savedFrom && (savedInput?.kind !== 'transfer' || savedTo) ? create.data?.transaction_id : undefined;
  const addReceipt = receiptUploadsEnabled && completed?.openReceipt;
  const balanceActionsReady = Boolean(recorded && !checking && monitor.verifiedScope() && monitor.getSnapshot().revision === revision);
  const latestBalanceAccounts = useRef<AccountRow[]>([]);
  latestBalanceAccounts.current = balanceActionsReady
    ? [savedFrom, savedTo].filter((account) => canReviewManualActivityBalance(account, completed?.viewerId)) : [];

  useEffect(() => {
    if (!recorded || !completed || !focused || completedExit.current || balanceReturn.current ||
        !monitor.verifiedScope() || monitor.getSnapshot().revision !== revision) return;
    const scope = { viewerId: completed.viewerId, householdId: completed.input.householdId, revision, sessionScope };
    const entry = { id: recorded, accountId: completed.input.accountId,
      ...(completed.input.destinationAccountId ? { destinationAccountId: completed.input.destinationAccountId } : {}) };
    // Preserve the saved entry in Activity when the receipt editor covers the list.
    const delivered = typeof activityReturn === 'string' && router.canGoBack() &&
      deliverRecordedActivity(queryClient, activityReturn, scope, entry, completedAt.current);
    if (!delivered && typeof accountSetupReturn === 'string') {
      recordDuringAccountSetup(monitor, accountSetupReturn, scope, entry, completedAt.current);
    }
    if (addReceipt) {
      completedExit.current = true;
      replaceModal({ pathname: '/transaction/[id]', params: { id: recorded, focus: 'add-receipt' } });
    } else if (delivered) {
      completedExit.current = true;
      dismiss();
    } else if (recordedHeading.current) {
      if (Platform.OS === 'web') recordedHeading.current.focus();
      else AccessibilityInfo.sendAccessibilityEvent(recordedHeading.current, 'focus');
    }
  }, [accountSetupReturn, activityReturn, addReceipt, completed, dismiss, focused, monitor, queryClient, recorded, revision, router, sessionScope]);

  useEffect(() => {
    const returningBalance = balanceReturn.current;
    if (!returningBalance) return;
    if (!focused) {
      returningBalance.departed = true;
      return;
    }
    if (!returningBalance.departed || checking) return;
    balanceReturn.current = null;
    const trigger = latestBalanceAccounts.current.some(({ id }) => id === returningBalance.id) ? returningBalance.trigger.current : null;
    const target = trigger ?? recordedHeading.current;
    if (native && target) AccessibilityInfo.sendAccessibilityEvent(target, 'focus');
  }, [checking, focused, native]);

  function closeSaved() {
    if (!focused || completedExit.current) return;
    completedExit.current = true;
    dismiss();
  }

  function viewRecorded() {
    if (!recorded || !focused || completedExit.current || !monitor.verifiedScope() || monitor.getSnapshot().revision !== revision) return;
    completedExit.current = true;
    replaceModal({ pathname: '/transaction/[id]', params: { id: recorded } });
  }

  function reviewBalanceAction(account: AccountRow | undefined, label: string, trigger: RefObject<View | null>) {
    const viewerId = completed?.viewerId;
    if (!viewerId || !canReviewManualActivityBalance(account, viewerId)) return null;
    return <Button ref={trigger} label={label} variant="ghost" disabled={!balanceActionsReady}
      accessibilityLabel={`Review balance for ${accountChoiceLabel(account, accountQualifiers)}`} onPress={(event) => {
        const latest = latestBalanceAccounts.current.find(({ id }) => id === account.id);
        if (!latest || !focused || completedExit.current || balanceReturn.current ||
          !onlineManager.isOnline() || !monitor.verifiedScope() || monitor.getSnapshot().revision !== revision) return;
        balanceReturn.current = { id: account.id, trigger, departed: false };
        const params = canConfirmManualAccountBalance(latest, viewerId)
          ? { id: latest.id, focus: 'balance' } : { id: latest.id };
        openModal({ pathname: '/account/[id]', params }, event.currentTarget, () => recordedHeading.current);
      }} />;
  }

  function changeAmountCurrency(currency: string | undefined) {
    if (!currency) return;
    setAmountDraft((draft) => {
      if (!draft.value || draft.currency === currency) return draft;
      return draft.currency ? { value: '', cleared: true } : { ...draft, currency };
    });
  }

  function changeKind(next: EntryKind) {
    if (saving.current || pendingRequest.current || accountEditorBlocked || kind === next) return;
    setSaveFailure(null);
    setKind(next);
    setCategoryNotice(null);
    if (category && next !== 'transfer') {
      const applies = next === 'refund' ? Boolean(expenseCategory)
        : verifiedCategories && categoryGroup?.type === next;
      if (!applies) {
        setCategory(null);
        setCategoryNotice(`${category.name} was cleared after changing the entry type.`);
      }
    }
    if (next === 'transfer') {
      setSkipRulesAccount(null);
      if (transferSourceId !== null) {
        // A missing source must be reviewed before its currency can affect a draft.
        changeAmountCurrency(transferSource?.currency);
        return;
      }
      const selectedSource = ownedManual.find((account) => account.id === source?.id);
      if (selectedSource) {
        if (selectedSource.id !== suggestedTransferSource?.id || selectedSource.currency !== suggestedTransferSource.currency) {
          setTransferSourceId(selectedSource.id);
          setTransferCurrency(selectedSource.currency);
        }
        changeAmountCurrency(selectedSource.currency);
      }
    } else if (isTransfer) {
      changeAmountCurrency(eligible.find((account) => account.id === transactionAccountId)?.currency);
    }
  }

  function send(request: RecordingRequest) {
    saving.current = true;
    setConnectionMessage(null);
    Keyboard.dismiss();
    create.mutate(request);
  }

  function submit(openReceipt = false, withoutRecovery = false) {
    if (saving.current || pendingRequest.current || create.isSuccess || picker || exit.confirmation || recordDisabled ||
        (openReceipt && !receiptEligible) || (withoutRecovery && !recoveryUnavailable)) return;
    if (isTransfer && (!monitor.verifiedScope() || monitor.getSnapshot().revision !== revision)) return;
    setRestoredConflict(false);
    if (!householdId || !ownerId || !source || !validAmount || !validDate || !validDescription || !validRefund || (isTransfer && !destination)) {
      setSaveFailure((failure) => ({ attempt: (failure?.attempt ?? 0) + 1, reason: 'validation' }));
      return;
    }
    if (!onlineManager.isOnline()) {
      setConnectionMessage('Reconnect before recording this transaction.');
      return;
    }
    create.reset();
    setDateOverride(date);
    const request: RecordingRequest = {
      viewerId: ownerId,
      sessionScope,
      openReceipt,
      localScope: withoutRecovery ? null : manualRecordingScope(session, queryViewer, householdId),
      ...(withoutRecovery ? { withoutRecovery: true } : {}),
      input: {
        requestId: globalThis.crypto?.randomUUID?.() ?? `capture-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        householdId,
        kind: isRefund ? 'income' : kind,
        accountId: source.id,
        accountVisibility: source.visibility,
        destinationAccountId: destination?.id,
        destinationVisibility: destination?.visibility,
        currency: source.currency,
        amountCents: magnitude,
        date,
        description,
        notes: notes.trim() || undefined,
        categoryId: isTransfer ? undefined : isRefund ? expenseCategory?.id : category?.id,
        tagIds: [...tagIds],
        ...(skipSavedRules ? { skipSavedRules: true } : {}),
      },
    };
    // Until the response is conclusive, keep the exact submitted input and
    // replay that request rather than recording another entry.
    pendingRequest.current = request;
    send(request);
  }

  function checkRecording() {
    const request = pendingRequest.current;
    if (!request || !focused || saving.current || create.isSuccess || picker || exit.confirmation || recordingIssue !== 'unconfirmed') return;
    if (!onlineManager.isOnline() || profile.isPaused) {
      setConnectionMessage('Reconnect to check whether this transaction was recorded.');
      return;
    }
    if (!profile.isSuccess || profile.isFetching || profile.isError) {
      setConnectionMessage('Verify your household before retrying this recording.');
      return;
    }
    if (sessionScope !== request.sessionScope || queryViewer !== request.viewerId || ownerId !== request.viewerId ||
        householdId !== request.input.householdId) {
      setConnectionMessage('Return to the original household to check this recording.');
      return;
    }
    send({ ...request, checking: true });
  }

  function openPicker(next: NonNullable<typeof picker>) {
    if (saving.current || pendingRequest.current || create.isSuccess || picker || exit.confirmation) return;
    if (native) Keyboard.dismiss();
    if (next === 'category' && isRefund && category) void categoryTree.refetch({ cancelRefetch: false });
    setPicker(next);
  }

  function addManualAccount() {
    if (!focused || saving.current || accountEditorBlocked) return;
    const scope = monitor.verifiedScope();
    if (isTransfer && (!scope || monitor.getSnapshot().revision !== revision || checking || queryError ||
        !ownerId || ownerId !== queryViewer || !householdId)) return;
    if (native) Keyboard.dismiss();
    if (isTransfer && scope && ownerId && householdId) {
      const transferSetup = handoff.begin(scene, ownerId, householdId, revision, scope, {
        accountId: selectedId, destinationId, sourceCurrency: expectedTransferCurrency, amountCurrency: amountDraft.currency,
        sourceChosen: transferSourceChosen,
        transactionAccount: { id: accountId, suggestedId: suggested.current },
        amount, description, date, tagIds: [...tagIds], notes, showDetails,
      }, sessionScope, source?.currency);
      setReturningFromSetup(true);
      openModal({ pathname: '/account/new', params: { transferSetup } }, manualAccountTrigger.current, () => accountTrigger.current);
    } else {
      openModal('/account/new', manualAccountTrigger.current, () => accountTrigger.current);
    }
  }

  const errorNotice = queryError ? (
    <ErrorNotice message={paused ? 'Reconnect to verify your accounts and reporting settings.'
      : 'Could not verify your accounts and reporting settings.'}
      onRetry={() => void Promise.all([accounts.refetch(), profile.refetch()])} />
  ) : null;
  const earlierRecordingNotice = <ManualRecordingReview review={earlierRecording} forEntry onStartDifferent={() => {
    requestAnimationFrame(() => {
      const target = accountTrigger.current ?? manualAccountTrigger.current;
      if (!target) return;
      if (native) AccessibilityInfo.sendAccessibilityEvent(target, 'focus');
      else target.focus();
    });
  }} />;
  const categoryField = (
    <View className="gap-1">
      <PickerField label={isRefund ? 'Original expense category (required)' : 'Category (optional)'}
        compact={compactForm}
        value={category?.name ?? (isRefund ? 'Choose a category' : 'Uncategorized')}
        icon="pricetag-outline" onPress={() => openPicker('category')}
        error={attempted || (category && !categoryTree.isFetching) ? refundError : undefined}
        disabled={busy} buttonRef={categoryTrigger} />
      {category ? <View className="self-start">
        <Button label="Clear category" variant="ghost" disabled={busy} onPress={() => setCategory(null)} />
      </View> : null}
    </View>
  );
  const previewDescription = isTransfer ? 'Records two linked entries and keeps the transfer out of cash flow.'
    : isRefund ? expenseCategory ? `Money returned reduces ${expenseCategory.name} spending in Reports.`
      : 'Choose the original expense category so the money returned reduces that spending in Reports.'
      : categoryNote ?? (outsideBudgetCurrency ? 'The entry appears in Activity. Its category determines how it counts in Reports.'
        : 'The entry appears in Activity. Its category determines how it counts in Reports and Budget.');
  const previewCurrencyNote = outsideBudgetCurrency
    ? ` The monthly budget counts only ${BUDGET_CURRENCY} activity, so this ${isRefund ? 'refund' : 'expense'} won’t change it.` : '';
  const preview = (
    <View className="min-w-0 gap-2 overflow-hidden rounded-[22px] bg-[#0A4937] px-5 py-4 dark:bg-[#104734] sm:px-6 sm:py-5">
      <LeafContours />
      <Text accessibilityRole="header" aria-level={2} className="text-base font-semibold text-white">
        {isTransfer ? 'Matched transfer' : isRefund ? 'Refund preview' : kind === 'income' ? 'Money in' : 'Money out'}
      </Text>
      {validAmount && source ? (
        isTransfer ? (
          <View className="gap-2">
            <PreviewLeg name={sourceLabel} currency={source.currency} amountCents={-magnitude} compact={compactForm} />
            {destination ? <PreviewLeg name={destinationLabel} currency={source.currency} amountCents={magnitude} compact={compactForm} />
              : <Text className="text-sm text-mint-100">Choose a destination to complete the pair.</Text>}
          </View>
        ) : (
          <TransactionAmount cents={kind === 'expense' ? -magnitude : magnitude}
            currency={source.currency} size="hero" onGreen />
        )
      ) : null}
      <Text accessibilityLiveRegion={isRefund || manualImpact ? 'polite' : undefined} className="text-sm leading-5 text-mint-100 web:[overflow-wrap:anywhere]">
        {previewDescription + previewCurrencyNote}
      </Text>
    </View>
  );
  const form = create.isSuccess ? (
    <>
      <ModalHeader title={recorded ? (isTransfer ? 'Transfer recorded' : 'Transaction recorded') : 'Activity'}
        titleRef={recordedHeading} onClose={closeSaved} />
      <ScrollView contentContainerClassName="mx-auto w-full max-w-xl gap-3 px-4 pt-6 pb-16 sm:px-6">
        {recorded && !addReceipt && savedInput && savedFrom ? (
          <SaveSummary
            label={savedTo ? 'Transfer' : savedInput.kind === 'expense' ? 'Expense' : isRefund ? 'Refund' : 'Income'}
            amount={formatExactMoney(savedInput.kind === 'expense' ? -savedInput.amountCents : savedInput.amountCents,
              savedInput.currency, !savedTo)}
            title={savedInput.description.trim() || 'Between accounts'}
            details={savedTo ? [
              ['From', accountChoiceLabel(savedFrom, accountQualifiers)],
              ['To', accountChoiceLabel(savedTo, accountQualifiers)],
              ['Date', formatFullDate(savedInput.date)],
            ] : [
              ['Account', accountChoiceLabel(savedFrom, accountQualifiers)],
              ['Date', formatFullDate(savedInput.date)],
            ]}
            note={recordedActivityBalanceNote(savedFrom, Boolean(savedTo))}
          >
            {canReviewManualActivityBalance(savedFrom, completed?.viewerId) || canReviewManualActivityBalance(savedTo, completed?.viewerId) ? (
              <View className="flex-row flex-wrap gap-1">
                {reviewBalanceAction(savedFrom, savedTo ? 'Review source balance' : 'Review balance', fromBalanceTrigger)}
                {reviewBalanceAction(savedTo, 'Review destination balance', toBalanceTrigger)}
              </View>
            ) : null}
          </SaveSummary>
        ) : null}
        <Button label="Done" onPress={closeSaved} />
        {recorded && !addReceipt ? (
          <Button label={isTransfer ? 'View transfer' : 'View transaction'} variant="secondary" onPress={viewRecorded} />
        ) : null}
      </ScrollView>
    </>
  ) : !dirty && !busy && !picker && !exit.confirmation && (queryError || !eligible.length) ? (
    <>
      <ModalHeader title="Add activity" onClose={exit.close} />
      <ScrollView contentContainerClassName="mx-auto w-full max-w-xl gap-4 px-4 py-6 sm:px-6">
        {earlierRecordingNotice}
        {errorNotice ?? (setup ? (
          <Card className="gap-4 p-5 sm:p-6">
            <Ionicons aria-hidden name="wallet-outline" size={26} color={colors.accent} accessible={false} />
            <Text accessibilityRole="header" aria-level={2} className="text-xl font-semibold text-ink-900 dark:text-ink-50">
              Choose where to record activity
            </Text>
            <Text className="text-base leading-6 text-ink-700 dark:text-ink-300">{ACTIVITY_SETUP_HELP[setup]}</Text>
            <Button ref={manualAccountTrigger} label="Add manual account" onPress={addManualAccount} />
            {setup === 'hidden' ? <Button label="Review accounts" variant="secondary"
              onPress={() => router.replace('/(tabs)/accounts')} /> : null}
          </Card>
        ) : <Text accessibilityLiveRegion="polite" className="text-sm text-ink-600 dark:text-ink-400">Checking accounts…</Text>)}
      </ScrollView>
    </>
  ) : (
    <>
      <TransactionFormHeader title="Add activity" label={recording ? 'Recording…' : 'Record'} busy={recording}
        disabled={recordDisabled} locked={Boolean(returningFromSetup || picker || exit.confirmation || create.isSuccess || recordingIssue)}
        onClose={() => { if (!saving.current) exit.close(); }} onSave={() => submit()} shortcutEnabled={false} />
      {exit.confirmation}
      <ScrollView ref={scroll} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}
        automaticallyAdjustKeyboardInsets={Platform.OS === 'ios'} keyboardDismissMode={formKeyboardDismissMode(Platform.OS)}
        contentContainerStyle={native && !android ? { paddingBottom: Math.max(56, insets.bottom + 24) } : undefined}
        contentContainerClassName={`pb-14 ${compactForm ? 'gap-[12px] px-[16px] pt-[12px]' : 'gap-4 px-4 py-5 sm:px-6'}`}>
        {saveFailure?.reason === 'validation' && !busy && validationMessage ? (
          <View className="rounded-xl border border-red-200 bg-red-50 p-3 dark:border-red-900 dark:bg-red-950/40">
            <Text key={saveFailure.attempt} ref={validationSummary} accessible accessibilityRole="header" aria-level={2}
              tabIndex={native ? undefined : -1} className={`text-sm font-semibold leading-5 text-red-700 dark:text-red-300 web:[overflow-wrap:anywhere] ${FOCUS}`}>
              {validationMessage}
            </Text>
          </View>
        ) : null}
        {errorNotice}
        {!busy && !pendingRequest.current ? earlierRecordingNotice : null}
        {returningFromSetup ? <Text accessibilityLiveRegion="polite" className="text-sm text-ink-600 dark:text-ink-300">
          Checking the new account…
        </Text> : null}
        {connectionMessage ? <ErrorNotice message={connectionMessage} /> : null}
        {recordingIssue === 'unconfirmed' ? (
          <View className="gap-2">
            <ErrorNotice message={create.variables?.input.skipSavedRules && (create.error as { code?: string } | null)?.code === 'PGRST202'
              ? 'This server can’t confirm the earlier recording with rules skipped. Check Transactions before entering it again. Retry keeps the original details.'
              : 'Couldn’t confirm this recording. Retrying uses the original details and avoids a duplicate.'} />
            <View className="flex-row flex-wrap gap-2">
              <Button label="Retry recording" onPress={checkRecording} loading={recording} />
              <Button label="Close" variant="secondary" disabled={recording} onPress={exit.close} />
            </View>
          </View>
        ) : recordingIssue === 'check-activity' ? (
          <View className="gap-2">
            <ErrorNotice message="Check Transactions before recording this entry again." />
            <Button label="Close" variant="secondary" className="self-start" onPress={exit.close} />
          </View>
        ) : recoveryUnavailable ? (
          <View className="gap-2">
            <ErrorNotice message="Nothing was sent. Mintea couldn’t save the recovery key on this device." />
            <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
              If you record without recovery and the confirmation is interrupted, check Transactions before entering it again.
            </Text>
            <View className="flex-row flex-wrap gap-2">
              <Button label="Try recording again" disabled={recordDisabled || busy} onPress={() => submit(addReceiptAfterRetry)} />
              <Button label="Record without recovery" variant="secondary" disabled={recordDisabled || busy}
                onPress={() => submit(addReceiptAfterRetry, true)} />
            </View>
          </View>
        ) : restoredConflict || (create.error as { code?: string } | null)?.code === 'MT409' ? (
          <ErrorNotice message={checking || queryError
            ? 'Account sharing changed. Check the accounts again before recording.'
            : recordingAudience
              ? `Nothing was recorded. Account sharing changed. ${recordingAudience}`
              : 'Nothing was recorded. Account sharing changed. Review the selected accounts before trying again.'} />
        ) : create.error ? (
          <ErrorNotice message={create.variables?.input.skipSavedRules && (create.error as { code?: string }).code === 'PGRST202'
            ? 'Nothing was recorded. This server cannot skip saved rules yet. Turn off the option to record with rules, or try again later.'
            : create.error.message} />
        ) : null}
        <SegmentedControl options={MODES} value={kind} columns={modeColumns} compact={compactForm} onChange={changeKind} disabled={busy} />
        {categoryNotice ? <Text role="status" accessibilityLiveRegion="polite" className="text-sm text-ink-600 dark:text-ink-300 web:[overflow-wrap:anywhere]">
          {categoryNotice}
        </Text> : null}
        {isRefund && !wideForm ? preview : null}
        <View className={wideForm ? 'flex-row items-start gap-4' : 'gap-4'}>
          <Card className={compactForm ? 'gap-[12px] p-[12px]' : `gap-4 p-4 ${wideForm ? 'min-w-0 flex-[1.25]' : ''}`}>
            {isRefund ? categoryField : null}
            <View className="gap-1.5">
              <PickerField
                label={isTransfer ? 'From account' : 'Account'}
                compact={compactForm}
                value={sourceLabel || (accounts.isPending || profile.isPending ? 'Loading accounts…' : 'Choose an account')}
                icon={isTransfer ? 'arrow-up-circle-outline' : 'wallet-outline'}
                detail={accountHint(source)}
                error={sourceUnavailable || attempted ? sourceError : undefined}
                onPress={() => openPicker('account')}
                disabled={busy || sourceOptions.length === 0}
                buttonRef={accountTrigger}
              />
              {accountBalanceNote ? (
                <Text accessibilityLiveRegion="polite" aria-live="polite" className="text-xs leading-4 text-ink-600 dark:text-ink-400">
                  {accountBalanceNote}
                </Text>
              ) : null}
            </View>

            {isTransfer ? (
              <PickerField
                label="To account"
                compact={compactForm}
                value={destinationLabel || 'Choose a destination'}
                icon="arrow-down-circle-outline"
                detail={accountHint(destination)}
                error={destinationUnavailable || attempted ? destinationError : undefined}
                onPress={() => openPicker('destination')}
                disabled={busy || transferDestinations.length === 0}
                buttonRef={destinationTrigger}
              />
            ) : null}

            {needsTransferSetup || setup ? (
              <View className="gap-2 rounded-xl bg-ink-50 p-3 dark:bg-ink-950">
                <Text className="text-sm leading-5 text-ink-700 dark:text-ink-300">
                  {setup ? ACTIVITY_SETUP_HELP[setup] : source
                    ? `Add another manual account in ${source.currency} to use as the destination.`
                    : 'A transfer needs two manual accounts you own in the same currency.'}
                </Text>
                <View className="self-start">
                  <Button ref={manualAccountTrigger} label="Add manual account" variant="secondary"
                    onPress={addManualAccount} disabled={accountEditorBlocked} />
                </View>
              </View>
            ) : isTransfer && ownedManual.length > 0 && !checking && !queryError ? (
              <Button ref={manualAccountTrigger} label="Add manual account" variant="ghost" className="self-start"
                onPress={addManualAccount} disabled={accountEditorBlocked} />
            ) : null}

            <Field
              label={source ? `Amount (${source.currency})` : 'Amount'}
              compact={compactForm}
              accessibilityLabel={source ? `Amount in ${source.currency}` : 'Amount'}
              value={editableAmount}
              onChangeText={(value) => setAmountDraft({ value, currency: value ? source?.currency ?? amountDraft.currency : undefined })}
              editable={!busy}
              placeholder="0.00"
              inputMode="decimal"
              keyboardType="decimal-pad"
              maxLength={24}
              error={attempted ? amountError : undefined}
            />
            {source && (amountDraft.cleared || wrongAmountCurrency) ? (
              <Text accessibilityLiveRegion="polite" aria-live="polite" className="text-sm text-ink-600 dark:text-ink-300">
                Enter a new amount in {source.currency}.
              </Text>
            ) : null}

            <View className="gap-1">
              <BillDateInput label="Transaction date" value={date} today={today} min="1900-01-01" editable={!busy} compact={compactForm} onChange={(value) => {
                if (!saving.current) setDateOverride(value);
              }} error={attempted ? dateError : undefined} />
              {today && date !== today ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Use today’s reporting date"
                  disabled={busy}
                  onPress={() => { setDraftDay(today); setDateOverride(null); }}
                  className={`min-h-11 justify-center self-start rounded-lg px-2 ${FOCUS}`}
                >
                  <Text className="text-sm font-semibold text-mint-700 dark:text-mint-300">Use today</Text>
                </Pressable>
              ) : null}
            </View>

            <Field
              label={isTransfer ? 'Description (optional)' : 'Description'}
              compact={compactForm}
              accessibilityLabel="Transaction description"
              value={description}
              onChangeText={setDescription}
              editable={!busy}
              maxLength={200}
              placeholder={isTransfer ? 'Transfer' : isRefund ? 'Returned item' : kind === 'income' ? 'Paycheck' : 'Coffee'}
              description={recordingAudience}
              error={attempted ? descriptionError : undefined}
            />

            {!checking && !queryError && skipRulesAccountId ? (
              <View className="gap-1">
                <Text className="text-xs leading-5 text-ink-600 dark:text-ink-400">Matching rules can fill in missing details when you save.</Text>
                <Pressable accessibilityRole="checkbox" accessibilityLabel="Skip saved rules for this entry"
                  aria-checked={skipSavedRules}
                  accessibilityState={{ checked: skipSavedRules, disabled: busy }} disabled={busy}
                  onPress={() => setSkipRulesAccount(skipSavedRules ? null : skipRulesAccountId)}
                  className={`min-h-11 self-start flex-row items-center gap-2 rounded-lg px-2 ${FOCUS}`}>
                  <Ionicons name={skipSavedRules ? 'checkbox-outline' : 'square-outline'} size={18}
                    color={colors.accent} accessible={false} aria-hidden />
                  <Text className="shrink text-sm font-medium text-ink-800 dark:text-ink-200">Skip saved rules for this entry</Text>
                </Pressable>
              </View>
            ) : null}

            {!isTransfer && !isRefund ? categoryField : null}

            <Pressable
              accessibilityRole="button"
              aria-expanded={showDetails}
              accessibilityState={{ expanded: showDetails, disabled: busy }}
              disabled={busy}
              onPress={() => setShowDetails(!showDetails)}
              className={`min-h-[44px] android:min-h-[48px] max-w-full flex-row items-center gap-[8px] self-start rounded-lg px-[8px] ${FOCUS}`}
            >
              <Ionicons aria-hidden accessible={false} name={showDetails ? 'remove-circle-outline' : 'add-circle-outline'} size={19} color={colors.accent} />
              <Text className="min-w-0 shrink text-sm font-semibold text-mint-800 dark:text-mint-200 web:[overflow-wrap:anywhere]">
                {showDetails ? 'Hide tags and memo' : 'Add tags or memo'}
              </Text>
            </Pressable>

            {showDetails ? (
              <View className="gap-4">
                <PickerField
                  label="Tags (optional)"
                  compact={compactForm}
                  value={tagIds.length ? `${tagIds.length} selected` : 'Choose tags'}
                  icon="bookmark-outline"
                  detail={selectedTags.length ? <TagList tags={selectedTags} max={5} /> : undefined}
                  onPress={() => openPicker('tags')}
                  disabled={busy}
                />
                <Field label="Memo (optional)" accessibilityLabel="Transaction memo" value={notes} onChangeText={setNotes} compact={compactForm}
                  editable={!busy} placeholder="Add a note" multiline maxLength={2000} />
              </View>
            ) : null}
          </Card>

          <View className={wideForm ? 'min-w-0 flex-1 gap-3' : 'gap-3'}>
            {!isRefund || wideForm ? preview : null}
            {receiptEligible ? <Button label="Record and add receipt" variant="secondary"
              className={android ? 'focus-visible:ring-inset' : undefined}
              onPress={() => submit(true)} disabled={recordDisabled || busy} /> : null}
          </View>
        </View>
        {!busy && !pendingRequest.current && !earlierRecording.marker && !earlierRecording.loading && !earlierRecording.loadFailed ? (
          <Pressable accessibilityRole="button" accessibilityLabel="Review recent Activity"
            accessibilityHint="Check for a previous recording before entering it again."
            disabled={accountEditorBlocked} onPress={() => {
              if (!focused || saving.current || accountEditorBlocked) return;
              exit.confirmExit(() => router.dismissTo({ pathname: '/(tabs)/transactions', params: { resetFilters: '1' } }));
            }} className={`min-h-11 justify-center self-start rounded-lg px-2 ${FOCUS}`}>
            <Text className="text-sm text-ink-600 dark:text-ink-300">
              Re-entering a transaction? <Text className="font-semibold text-mint-800 underline dark:text-mint-200">Review recent Activity</Text>
            </Text>
          </Pressable>
        ) : null}
      </ScrollView>

      <AccountPicker
        visible={picker === 'account' || picker === 'destination'}
        accounts={picker === 'destination' ? transferDestinations : sourceOptions}
        qualifiers={accountQualifiers}
        selectedId={picker === 'destination' ? destination?.id ?? null : source?.id ?? null}
        subtitle={isTransfer ? (picker === 'destination'
          ? 'Choose the account money went to' : 'Choose the account money came from') : undefined}
        onClose={() => setPicker(null)}
        onSelect={(account) => {
          if (picker === 'destination') setDestinationId(account.id);
          else {
            changeAmountCurrency(account.currency);
            if (isTransfer) {
              if (initialKind === 'transfer' && account.id === source?.id && account.currency === source.currency) return;
              const differsFromSuggestion = account.id !== suggestedTransferSource?.id ||
                account.currency !== suggestedTransferSource.currency;
              setTransferCurrency(differsFromSuggestion ? account.currency : undefined);
              setTransferSourceId(differsFromSuggestion ? account.id : null);
              setTransferSourceChosen(differsFromSuggestion);
              if (account.id !== source?.id) setDestinationId(null);
            } else {
              if (account.id !== source?.id) setSkipRulesAccount(null);
              setAccountId(account.id);
            }
          }
        }}
        returnFocusRef={picker === 'destination' ? destinationTrigger : accountTrigger}
      />
      <CategoryPicker visible={picker === 'category'} onClose={() => setPicker(null)} expenseOnly={isRefund}
        categoryTree={categoryTree} impact={manualImpact}
        title={isRefund ? 'Choose the original expense category' : undefined}
        description={isRefund ? 'Apply the refund to the category used for the original purchase.' : undefined}
        selectedId={category?.id} onSelect={(choice) => {
          if (picker !== 'category' || busy) return false;
          if (isRefund && (!verifiedCategories || categoryTree.isFetching || !categoryTree.data?.some(({ type, categories }) =>
            type === 'expense' && categories.some(({ id, system_key }) => id === choice.id && system_key !== 'uncategorized')))) return false;
          setCategory(choice);
          setCategoryNotice(null);
        }} returnFocusRef={categoryTrigger} />
      <TagPicker visible={focused && picker === 'tags'} selected={tagIds}
        onChange={setTagIds} onClose={() => setPicker(null)} />
    </>
  );

  // Android reveals focused controls within the viewport. Reserve the navigation inset outside it.
  return (
    <Screen maxWidth="5xl">
      <View className="flex-1" style={native ? {
        paddingLeft: insets.left,
        ...(android ? { paddingBottom: insets.bottom } : {}),
      } : undefined}>
        {!native ? (
          <View pointerEvents="none" aria-hidden className="absolute h-px w-4 opacity-0"
            onLayout={({ nativeEvent }) => setWebTextScale(nativeEvent.layout.width / 16)} />
        ) : null}
        {form}
      </View>
    </Screen>
  );
}

function PreviewLeg({ name, currency, amountCents, compact }: { name: string; currency: string; amountCents: number; compact: boolean }) {
  return (
    <View className={`rounded-lg bg-ink-50 dark:bg-ink-950 ${compact ? 'gap-[4px] p-[8px]' : 'flex-row items-center justify-between gap-2 px-3 py-2'}`}>
      <Text numberOfLines={compact ? undefined : 2} className={`min-w-0 text-sm text-ink-800 dark:text-ink-200 web:[overflow-wrap:anywhere] ${compact ? '' : 'flex-1'}`}>{name}</Text>
      <TransactionAmount cents={amountCents} currency={currency} size="sm" accent={false} />
    </View>
  );
}

export default function NewTransactionRoute() {
  const { sessionScope } = useAuth();
  const [scene, setScene] = useState(() => ({ scope: sessionScope, revision: 0 }));
  if (scene.scope !== sessionScope) {
    setScene({ scope: sessionScope, revision: scene.revision + 1 });
    return null;
  }
  return <RequireAuth><NewTransaction key={scene.revision} /></RequireAuth>;
}
