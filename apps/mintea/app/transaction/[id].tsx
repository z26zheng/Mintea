import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from 'react';
import { AccessibilityInfo, BackHandler, Keyboard, Platform, Pressable, ScrollView, Text, View } from 'react-native';
import { Switch } from '../../components/Switch';
import { useFocusEffect, useIsFocused, useLocalSearchParams, useNavigation, usePathname, useRoute, useRouter } from 'expo-router';
import { randomUUID } from 'expo-crypto';
import { usePreventRemove, type NavigationAction, type NavigationProp } from 'expo-router/react-navigation';
import Ionicons from '@expo/vector-icons/Ionicons';
import { onlineManager, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  accountsQuery, applyReviewedTransactionAction, BUDGET_CURRENCY, canCalculateReceiptItems, canUndoTransactionDateEdit, categoriesQuery, categoryTreeQuery, checkManualTransactionMove, editedTransferDisposition,
  fetchManualDescriptionReview, fetchManualTransactionMoveTargets, fetchManualTransferRemovalPreview, fetchPlaidRestorePreview, fetchTransactionCategorySuggestion, fetchTransactionEditorSnapshot, fetchTransactionMerchantOptions, fetchTransactionRemovalPreview, formatFullDate, formatMoney,
  inverseTransactionEdit, isValidIsoDate, manualAccountAmountInput, manualAccountRuleSource,
  moveManualTransaction, parseManualAccountAmount, prepareManualTransactionMove, profileQuery, removeManualTransactionWithUndo, removeReviewedManualTransfer, replaceManualDescription, restorePlaidField, sameTransactionEditorSnapshot, sameTransactionTags,
  saveTransactionEdit, tagsQuery, transactionQuery, transferCandidatesQuery, undoManualTransactionRemoval,
  type AccountRow, type CategoryRow, type ManualDescriptionReview, type PlaidRestoreField, type PlaidRestorePreview, type ReviewedCategorySuggestion, type ReviewedManualTransactionMove, type ReviewedTransactionAction, type TagRow, type TransactionEditPatch, type TransactionEditorSnapshot,
} from '@mintea/core';

import { useAuth } from '../../lib/auth';
import type { TransactionMoveRecovery } from '../../lib/accountAccess';
import { useAccountAccess } from '../../lib/accountAccessBoundary';
import { withQueryDeadline, withRequestDeadline } from '../../lib/requestDeadline';
import { deliverEditedActivity, updateEditedActivityRemoval, type ActivityEditUndo, type EditResult } from '../../lib/editedActivityOutcome';
import type { ActivityScope } from '../../lib/recordedActivityOutcome';
import { canUseReceiptFiles } from '../../lib/receiptFile';
import { receiptTextReader } from '../../lib/receiptScan';
import { BREAKPOINTS, useBreakpoint } from '../../lib/breakpoints';
import { useTheme } from '../../lib/theme';
import { Button, Card, Divider, ErrorNotice, Field, Loading, ModalHeader, Screen, SegmentedControl, SettingRow } from '../../components/ui';
import { BankRestoreSummary } from '../../components/BankRestoreSummary';
import { BillDateInput } from '../../components/BillDateInput';
import { RequireAuth } from '../../components/RequireAuth';
import { accountChoiceLabel } from '../../lib/accountDisambiguation';
import { categoryImpact, categoryImpactContext } from '../../lib/categoryImpact';
import { useAccountDisambiguation } from '../../lib/useAccountDisambiguation';
import { useDismiss } from '../../lib/useDismiss';
import { useEvidenceFocus } from '../../lib/useEvidenceFocus';
import { focusReturnedControl } from '../../lib/modalRouteFocus';
import { useMotionAllowed } from '../../lib/useMotionAllowed';
import { useReplaceRouteModal, useRouteModal } from '../../lib/routeModal';
import { isNativeTabRemoval, nativeTabHandoff, type NativeTabRemoval } from '../../lib/nativeTabIntent';
import { editorBrowserEntry, guardEditorHistory, transactionEditorExit } from '../../lib/transactionEditorExit';
import { guardWebBeforeUnload } from '../../lib/webSignInRecovery';
import { useReportingDate } from '../../lib/useReportingDate';
import { decimalFormAmount, formKeyboardDismissMode } from '../../lib/formKeyboard';
import { CategoryPicker } from '../../components/CategoryPicker';
import { TagPicker } from '../../components/TagPicker';
import { TagList } from '../../components/TagChip';
import { TransferMatchPanel } from '../../components/DataTrust';
import { MerchantPicker, TransactionAutomationCard } from '../../components/SmartTransactions';
import { ManualAccountRuleAction } from '../../components/ManualAccountRuleAction';
import { TransactionSplitEditor, type ReceiptSplitSeed } from '../../components/TransactionSplitEditor';
import { TransactionReceipt } from '../../components/TransactionReceipt';
import { transactionCategoryLabel } from '../../components/transactionPresentation';
import { TransactionAmount } from '../../components/TransactionAmount';
import { TransactionFormHeader } from '../../components/TransactionFormHeader';
import { LedgerActionChoice, LedgerActionDialog } from '../../components/LedgerActionDialog';
import { DialogFocusReturn } from '../../components/DialogFocusReturn';
import { ReceiptEntryControl as DialogEntryControl } from '../../components/ReceiptDialogContent';
import { LeafContours } from '../../components/overview/MonthlyCards';
import { FamilyTransactionAttribution } from '../../components/family/FamilyTransactionAttribution';
import { FamilyReviewAssignment } from '../../components/family/FamilyReviewAssignment';

type Direction = 'out' | 'in';
type EditorSection = 'details' | 'actions';
const SECTIONS: { value: EditorSection; label: string }[] = [
  { value: 'details', label: 'Details' }, { value: 'actions', label: 'Actions' },
];
type EditorDialog = 'bank' | 'receipt' | 'discard' | 'reload' | 'reset' | 'remove' | 'remove-transfer' | 'move' | 'unlink' | 'unlink-match' | 'replace-description';
const DIRECTIONS: { value: Direction; label: string }[] = [
  { value: 'out', label: 'Money out' }, { value: 'in', label: 'Money in / refund' },
];
type Baseline = TransactionEditorSnapshot;
type MoveTarget = ReviewedManualTransactionMove['target'];
type MoveReviewPhase = 'choosing' | 'prepared';

function readableSavedAccount(accounts: readonly AccountRow[] | undefined, transaction: Baseline['transaction'], viewer: string | undefined) {
  if (!viewer || !transaction.household_id || transaction.deleted_at) return undefined;
  return accounts?.find((account) => account.id === transaction.account_id && account.household_id === transaction.household_id &&
    !account.deleted_at && !account.merged_into_account_id && (account.owner_user_id === viewer || account.visibility === 'family'));
}

function moveAccountsMatch(accounts: readonly AccountRow[] | undefined, transaction: Baseline['transaction'],
  target: MoveTarget, viewer: string | undefined) {
  function matches(id: string, revision: string) {
    return accounts?.some((account) => account.id === id && account.updated_at === revision &&
      account.owner_user_id === viewer && account.household_id === transaction.household_id &&
      account.currency === transaction.currency && account.visibility === 'private' && account.is_manual &&
      !account.is_hidden && !account.deleted_at && !account.merged_into_account_id && !account.merged_at &&
      !account.plaid_item_id && !account.plaid_account_id && account.type !== 'real_estate' && account.type !== 'investment');
  }
  return Boolean(viewer && transaction.account_id === target.source_id &&
    matches(target.source_id, target.source_revision) && matches(target.destination_id, target.destination_revision));
}

function matchesMoveTarget(target: MoveTarget, reviewed: MoveTarget, phase: MoveReviewPhase) {
  const generation = reviewed.review_generation;
  if (!Number.isInteger(generation) || generation < 0 || generation >= 2_147_483_647) return false;
  // Preparing consumes one generation. The preview may still show the generation the review used.
  const generationMatches = target.review_generation === generation ||
    (phase === 'prepared' && target.review_generation === generation + 1);
  return generationMatches && target.source_id === reviewed.source_id && target.source_revision === reviewed.source_revision &&
    target.destination_id === reviewed.destination_id && target.destination_revision === reviewed.destination_revision;
}

type Draft = {
  description: string; date: string; amount: string; direction: Direction; notes: string;
  categoryId: string | null; categorySuggestion: CategorySuggestionChoice | null; refund: boolean; merchantId: string | null; merchantName: string;
  tags: string[]; hidden: boolean; needsReview: boolean; automation: boolean; updateRule: boolean;
};
type BankRequest = EditorAccess & {
  field: PlaidRestoreField; baseline: Baseline; accountRevision: string; attempt: string;
};
type BankRestoreRequest = EditorAccess & { preview: PlaidRestorePreview };
type DescriptionReview = {
  baseline: Baseline; accountRevision: string; accessRevision: number; reader: object; attempt: string;
  draft: string; decision?: { review: ManualDescriptionReview; description: string };
};
type DescriptionReplacement = Pick<DescriptionReview, 'reader' | 'accessRevision' | 'attempt'> & {
  decision: NonNullable<DescriptionReview['decision']>;
};
type EditorForm = { baseline: Baseline; draft: Draft };
type EditorAccess = { reader: object; accessRevision: number };
type CategorySuggestionChoice = EditorAccess & { evidence: ReviewedCategorySuggestion; accountRevision: string };
type SavedAccountRoute = EditorAccess & { baseline: Baseline };
type ResetReview = EditorAccess & { form: EditorForm };
type SaveRequest = EditorAccess & { baseline: Baseline; patch: TransactionEditPatch; allowUnlink?: boolean; reverse?: boolean };
type SaveFeedbackFocus = {
  request: SaveRequest;
  origin: View | null;
  outcome?: { kind: 'saved'; snapshot: Baseline } | { kind: 'failed' | 'unconfirmed' };
  cancel: () => void;
};
type DraftReview = EditorAccess & {
  form: EditorForm;
  check: SaveRequest | null;
  decision?: { latest: Baseline; merge: ReturnType<typeof mergeDraft> };
};
type RemovalRequest = { accountRevision: string; revision: string; requestId: string; startedAt: number };
type EditorAction = (ReviewedTransactionAction & { removal?: RemovalRequest; activityScope?: ActivityScope }) |
  { kind: 'remove-transfer'; transferRemoval: { reviewRevision: string; requestId: string }; removal?: never; counterpartId?: never };
type MoveDecision = EditorAccess & { request: ReviewedManualTransactionMove; source: string; destination: string };
type MoveOutcomeNotice = EditorAccess & { snapshot: Baseline; message: string };
type RecoverableRemoval = { status: 'removed'; requestId: string; deadline: number; activityScope?: ActivityScope | undefined };
type RemovalOutcome =
  | RecoverableRemoval
  | { status: 'checking'; action: EditorAction; deadline: number }
  | { status: 'checking-transfer'; action: EditorAction }
  | { status: 'transfer-removed' | 'transfer-unconfirmed' }
  | { status: 'restored' | 'expired' | 'unconfirmed' };
const REMOVAL_UNDO_MS = 10 * 60 * 1000;
const REPLACEMENT_DESCRIPTION_LIMIT = 200;
const CATEGORY_SUGGESTION_CHANGED = 'The category suggestion changed. Choose a category again. Your other edits are still here.';
const DEFINITIVE_SAVE_FAILURES = new Set(['40001', '42501', '22023', 'P0002', '23503', '23505', '23514', 'PGRST202', '42883']);
const subscribeOnline = (listener: () => void) => onlineManager.subscribe(listener);
const subscribeWithoutMoveRecovery = () => () => {};
const readOnline = () => onlineManager.isOnline();

function isDescriptionReviewError(error: unknown) {
  const code = (error as (Error & { code?: string }) | null)?.code;
  return ['40001', '42501', '22023', 'PGRST202', '42883'].includes(code ?? '');
}

function draftFrom({ transaction, context }: Baseline): Draft {
  return {
    description: transaction.description,
    date: transaction.date,
    amount: Number.isSafeInteger(transaction.amount_cents) ? manualAccountAmountInput(Math.abs(transaction.amount_cents), true) : '',
    direction: transaction.amount_cents < 0 ? 'out' : 'in',
    notes: transaction.notes ?? '',
    categoryId: transaction.category_id,
    categorySuggestion: null,
    refund: false,
    merchantId: transaction.merchant_id,
    merchantName: '',
    tags: [...context.tag_ids],
    hidden: transaction.is_hidden,
    needsReview: transaction.needs_review,
    automation: context.rule_enabled,
    updateRule: false,
  };
}

function isProviderTransfer({ plaid_category: category }: Baseline['transaction']) {
  return category && typeof category === 'object' && !Array.isArray(category) &&
    (category.primary === 'TRANSFER_IN' || category.primary === 'TRANSFER_OUT');
}

function canRestoreEditorText(value: string | null, limit: number) {
  // The save RPC trims spaces and stores empty notes as null.
  return value === null || (value.length > 0 && !value.startsWith(' ') && !value.endsWith(' ') && Array.from(value).length <= limit);
}

function isReviewedSuggestionCategory(suggestion: ReviewedCategorySuggestion, category: CategoryRow, householdId: string) {
  return category.id === suggestion.category_id && category.household_id === householdId &&
    category.name === suggestion.category_name && category.updated_at === suggestion.category_updated_at;
}

function sameCategorySuggestion(expected: ReviewedCategorySuggestion, current: ReviewedCategorySuggestion | null | undefined) {
  return current?.source === 'plaid' && current.review_stamp === expected.review_stamp && current.category_id === expected.category_id &&
    current.correction_count === expected.correction_count && current.category_name === expected.category_name &&
    current.category_updated_at === expected.category_updated_at;
}

function reviewDraft({ baseline, draft }: EditorForm, newTags: TagRow[]) {
  const { transaction: current, context: original } = baseline;
  const lockedAmount = Boolean(current.has_splits || current.parent_id || (current.transfer_pair_id && !original.counterpart_updated_at));
  const lockedDate = Boolean(current.parent_id || (current.transfer_pair_id && !original.counterpart_updated_at));
  const keyboardAmount = decimalFormAmount(draft.amount);
  const amountInput = keyboardAmount === null ? null : parseManualAccountAmount(keyboardAmount);
  const amountValid = lockedAmount || (amountInput !== null && amountInput >= 0 && (!original.manually_recorded_pair || amountInput > 0))
    || (!Number.isSafeInteger(current.amount_cents) && draft.amount === '');
  const signedAmount = !lockedAmount && amountInput !== null && amountValid ? amountInput * (draft.direction === 'out' ? -1 : 1) : current.amount_cents;
  const dateValid = isValidIsoDate(draft.date) && (draft.date === current.date || draft.date >= '1900-01-01');
  const canAutomate = Boolean(current.plaid_transaction_id && !current.parent_id && !current.transfer_pair_id && !isProviderTransfer(current) &&
    !current.is_pending && !current.is_hidden && !current.has_splits && !draft.hidden && current.original_description?.trim());
  const labelsChanged = draft.categoryId !== current.category_id || draft.merchantId !== current.merchant_id || Boolean(draft.merchantName);
  const hasAutomationAction = Boolean(draft.categoryId || draft.merchantId || draft.merchantName);
  const patch: TransactionEditPatch = {};
  if (draft.description.trim() !== current.description && draft.description !== current.description) patch.description = draft.description.trim();
  if (draft.notes !== (current.notes ?? '')) patch.notes = draft.notes.trim() || null;
  if (draft.categoryId !== current.category_id) {
    patch.category_id = draft.categoryId;
    if (draft.categorySuggestion) {
      patch.category_suggestion_count = draft.categorySuggestion.evidence.correction_count;
      patch.category_suggestion_stamp = draft.categorySuggestion.evidence.review_stamp;
    }
  }
  if (draft.merchantName) patch.merchant_name = draft.merchantName;
  else if (draft.merchantId !== current.merchant_id) patch.merchant_id = draft.merchantId;
  if (!lockedDate && draft.date !== current.date) patch.date = draft.date;
  if (signedAmount !== current.amount_cents) patch.amount_cents = signedAmount;
  if (draft.hidden !== current.is_hidden) patch.is_hidden = draft.hidden;
  if (draft.needsReview !== current.needs_review) patch.needs_review = draft.needsReview;
  if (!sameTransactionTags(draft.tags, original.tag_ids)) {
    const staged = newTags.filter((tag) => draft.tags.includes(tag.id));
    patch.tag_ids = draft.tags.filter((tagId) => !staged.some((tag) => tag.id === tagId));
    if (staged.length) patch.new_tag_names = staged.map((tag) => tag.name);
  }
  if (canAutomate && (draft.automation !== original.rule_enabled || (draft.automation && draft.updateRule && labelsChanged))) {
    patch.rule = { action: draft.automation ? 'enable' : 'disable', expected_id: original.rule_id, expected_updated_at: original.rule_updated_at };
  }
  const reviewCategory = patch.category_suggestion_count !== undefined && (
    patch.date !== undefined || patch.amount_cents !== undefined || patch.rule !== undefined
    || patch.merchant_id !== undefined || patch.merchant_name !== undefined || patch.is_hidden !== undefined
  );
  const valid = Boolean(draft.description.trim()) && dateValid && amountValid
    && !reviewCategory && (patch.rule?.action !== 'enable' || hasAutomationAction);
  const disposition = editedTransferDisposition(current, original, patch);
  const dirty = Object.keys(patch).length > 0 || !valid;
  const unsaved = Object.keys(patch).length > 0 || (!valid
    && (draft.description !== current.description || draft.amount !== draftFrom(baseline).amount || draft.date !== current.date));
  return { patch, valid, dirty, unsaved, disposition, lockedAmount, lockedDate, amountValid, dateValid,
    signedAmount, canAutomate, labelsChanged, hasAutomationAction, reviewCategory };
}

// Carry draft fields over independently only where the latest revision leaves
// the meaning of the edit intact. The user reviews the result before any write.
function mergeDraft(form: EditorForm, latest: Baseline, newTags: TagRow[]) {
  const { baseline, draft: mine } = form;
  const before = baseline.transaction;
  const saved = latest.transaction;
  const oldDraft = draftFrom(baseline);
  const savedDraft = draftFrom(latest);
  const draft = { ...savedDraft };
  const kept: string[] = [];
  const replaced: string[] = [];
  const changed: string[] = [];
  const { amountValid, signedAmount } = reviewDraft(form, newTags);

  const audienceChanged = baseline.context.audience_stamp !== latest.context.audience_stamp;
  const identityChanged = audienceChanged || before.account_id !== saved.account_id || before.household_id !== saved.household_id ||
    before.currency !== saved.currency || before.plaid_transaction_id !== saved.plaid_transaction_id;
  const structureChanged = before.parent_id !== saved.parent_id || before.has_splits !== saved.has_splits ||
    before.plaid_split_adjustment !== saved.plaid_split_adjustment || before.transfer_pair_id !== saved.transfer_pair_id ||
    baseline.context.counterpart_updated_at !== latest.context.counterpart_updated_at ||
    baseline.context.manually_recorded_pair !== latest.context.manually_recorded_pair;
  const postingChanged = before.is_pending !== saved.is_pending;
  const bankDescriptionChanged = before.original_description !== saved.original_description;
  const movementChanged = before.amount_cents !== saved.amount_cents || before.date !== saved.date ||
    before.amount_overridden !== saved.amount_overridden || before.date_overridden !== saved.date_overridden;
  const visibilityChanged = before.is_hidden !== saved.is_hidden;
  const categoryChanged = before.category_id !== saved.category_id || before.category_overridden !== saved.category_overridden;
  const merchantChanged = before.merchant_id !== saved.merchant_id || before.merchant_overridden !== saved.merchant_overridden;
  const ruleChanged = baseline.context.rule_id !== latest.context.rule_id ||
    baseline.context.rule_enabled !== latest.context.rule_enabled ||
    baseline.context.rule_updated_at !== latest.context.rule_updated_at;
  const transferStatusChanged = Boolean(isProviderTransfer(before)) !== Boolean(isProviderTransfer(saved));
  const financialContextChanged = structureChanged || transferStatusChanged || postingChanged || visibilityChanged ||
    movementChanged || categoryChanged;

  if (audienceChanged) changed.push('Who can see this transaction');
  else if (identityChanged) changed.push('Account or source');
  if (structureChanged || transferStatusChanged) changed.push('Transfer or split details');
  if (postingChanged) changed.push('Posting status');

  function matches(value: Draft, key: keyof Draft) {
    return key === 'tags' ? sameTransactionTags(mine.tags, value.tags) : mine[key] === value[key];
  }

  function copy<Key extends keyof Draft>(key: Key) {
    draft[key] = mine[key];
  }

  function reviewField(label: string, keys: (keyof Draft)[], savedChanged: boolean, contextChanged = false, matchesSaved?: boolean) {
    if (savedChanged) changed.push(label);
    if (keys.every((key) => matches(oldDraft, key))) return;
    if (matchesSaved ?? keys.every((key) => matches(savedDraft, key))) return;
    if (identityChanged || savedChanged || contextChanged) {
      replaced.push(label);
      return;
    }
    kept.push(label);
    keys.forEach(copy);
  }

  reviewField('Description', ['description'], before.description !== saved.description || bankDescriptionChanged, false,
    mine.description.trim() === saved.description);
  reviewField('Memo', ['notes'], before.notes !== saved.notes, false, (mine.notes.trim() || null) === saved.notes);
  reviewField('Amount and date', ['amount', 'direction', 'date'], movementChanged, financialContextChanged,
    amountValid && signedAmount === saved.amount_cents && mine.date === saved.date);
  reviewField('Visibility', ['hidden'], visibilityChanged, financialContextChanged);
  // Refund and suggested-category choices need fresh evidence from the new revision.
  reviewField('Category', ['categoryId', 'categorySuggestion', 'refund'], categoryChanged,
    financialContextChanged || bankDescriptionChanged || merchantChanged || ruleChanged || mine.refund || mine.categorySuggestion !== null);
  reviewField('Merchant', ['merchantId', 'merchantName'], merchantChanged, structureChanged || postingChanged ||
    bankDescriptionChanged || ruleChanged);
  reviewField('Tags', ['tags'], !sameTransactionTags(baseline.context.tag_ids, latest.context.tag_ids));
  reviewField('Needs review', ['needsReview'], before.needs_review !== saved.needs_review ||
    before.review_overridden !== saved.review_overridden, financialContextChanged);
  // Rule decisions depend on both the original bank description and the
  // current merchant and category. Require a fresh choice on a new revision.
  reviewField('Automation', ['automation', 'updateRule'], ruleChanged, true);

  const stagedTags = newTags.filter((tag) => draft.tags.includes(tag.id));
  return { draft, changed, kept, replaced, stagedTags, audienceChanged };
}

function EditorChoice({ label, value, onPress, disabled, buttonRef, children, compact = false }: {
  label: string; value: string; onPress: () => void; disabled?: boolean; buttonRef?: RefObject<View | null>; children?: ReactNode; compact?: boolean;
}) {
  const { colors } = useTheme();
  return (
    <View className="gap-1.5">
      <Text className="text-sm font-medium text-ink-700 dark:text-ink-300">{label}</Text>
      <Pressable ref={buttonRef} accessibilityRole="button" accessibilityLabel={label + ', ' + value}
        disabled={disabled} onPress={onPress}
        className={`flex-row items-center rounded-xl border border-ink-200 bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500 dark:border-ink-700 dark:bg-ink-900 ${compact
          ? 'min-h-[44px] android:min-h-[48px] gap-[6px] px-[8px] py-[6px]' : 'min-h-12 gap-3 px-3 py-2'}`}>
        <View className="min-w-0 flex-1">
          {children ?? <Text className="text-sm font-medium text-ink-900 dark:text-ink-100 web:[overflow-wrap:anywhere]">{value}</Text>}
        </View>
        <Ionicons aria-hidden accessible={false} name="chevron-forward" size={17} color={colors.textMuted} />
      </Pressable>
    </View>
  );
}

function TransactionDetail({ id, focus, activityEdit }: { id: string; focus?: string; activityEdit?: string }) {
  const { client, session, sessionScope, isCurrentSession } = useAuth();
  const access = useAccountAccess();
  const moveRecoveryStore = access?.transactionMoveRecovery;
  const dismiss = useDismiss('/(tabs)/transactions');
  const router = useRouter();
  const replaceModal = useReplaceRouteModal();
  const openModal = useRouteModal();
  const navigation = useNavigation<NavigationProp<{ 'transaction/[id]': { focus?: string } }>>();
  const focused = useIsFocused();
  const online = useSyncExternalStore(subscribeOnline, readOnline, readOnline);
  const pathname = usePathname();
  const route = useRoute();
  const queryClient = useQueryClient();
  const { colors } = useTheme();
  const { width, fontScale } = useBreakpoint();
  const insets = useSafeAreaInsets();
  const [webTextScale, setWebTextScale] = useState(1);
  const readableWidth = (width - insets.left - insets.right) / Math.max(1, fontScale, webTextScale);
  const isLarge = readableWidth >= BREAKPOINTS.lg;
  const compactForm = readableWidth < 260;
  const sectionColumns = readableWidth < 135 ? 1 : 2;
  const native = Platform.OS !== 'web';
  const android = Platform.OS === 'android';
  const scroll = useRef<ScrollView>(null);
  const motionAllowed = useMotionAllowed();
  const latestMotionAllowed = useRef(motionAllowed);
  useLayoutEffect(() => { latestMotionAllowed.current = motionAllowed; }, [motionAllowed]);
  const scrollContent = useRef<View>(null);
  const splitEditor = useRef<View>(null);
  const splitHeading = useRef<Text>(null);
  const receiptItemsHeading = useRef<Text>(null);
  const accountTrigger = useRef<View>(null);
  const accountContext = useRef<Text>(null);
  const accountRoute = useRef<SavedAccountRoute | null>(null);
  const pendingAccountRead = useRef<(() => void) | null>(null);
  const [checkingSavedAccount, setCheckingSavedAccount] = useState(false);
  const nativeAccountTrigger = useCallback(() => accountRoute.current ? accountTrigger.current ?? undefined : undefined, []);
  const splitReveal = useRef<'split' | 'receipt' | null>(focus === 'split' ? 'split' : null);
  const splitParentTrigger = useRef<View>(null);
  const categoryTrigger = useRef<View>(null);
  const refundTrigger = useRef<View>(null);
  const receiptsTrigger = useRef<View>(null);
  const originalReceiptsTrigger = useRef<View>(null);
  const bankReturnTarget = useRef<Text>(null);
  const saveTrigger = useRef<View>(null);
  const undoTrigger = useRef<View>(null);
  const saveFeedbackFocus = useRef<SaveFeedbackFocus | null>(null);
  const bankAmountTrigger = useRef<View>(null);
  const bankDateTrigger = useRef<View>(null);
  const descriptionTrigger = useRef<View>(null);
  const descriptionHeading = useRef<Text>(null);
  const editorReader = useRef(sessionScope);
  editorReader.current = sessionScope;
  const wrongChargeHelpTrigger = useRef<View>(null);
  const pendingOperation = useRef(false);
  const reloadingRef = useRef(false);
  const removedExit = useRef(false);
  const blockedAction = useRef<NavigationAction | null>(null);
  const deferredRemoval = useRef<NativeTabRemoval | null>(null);
  const blockedTraversal = useRef<number | null>(null);
  const confirmedTraversal = useRef<number | null>(null);
  const resetReview = useRef<ResetReview | null>(null);
  const liveDraftReview = useRef<DraftReview | null>(null);
  const pendingDraftRead = useRef<AbortController | null>(null);
  const reviewTrigger = useRef<View>(null);
  const tagSerial = useRef(0);
  const editorKey = ['transactions', 'editor', session?.user.id, id] as const;

  function currentMoveRecovery() {
    const check = moveRecoveryStore?.read(id) ?? null;
    if (!check || !isCurrentSession() || editorReader.current !== check.reader ||
        (access?.managed && access.monitor.lastVerifiedHousehold() !== check.householdId)) return null;
    const householdId = queryClient.getQueryData<Baseline>(editorKey)?.transaction.household_id;
    return householdId && householdId !== check.householdId ? null : check;
  }
  const moveCheck = useSyncExternalStore(moveRecoveryStore?.subscribe ?? subscribeWithoutMoveRecovery, currentMoveRecovery, currentMoveRecovery);
  const [moveOutcomeNotice, setMoveOutcomeNotice] = useState<MoveOutcomeNotice | null>(null);
  const editorSnapshotRead = useRef<{ check: TransactionMoveRecovery | null; accessRevision: number; signal: AbortSignal } | null>(null);
  const moveOutcomeRead = useRef<{ check: TransactionMoveRecovery; accessRevision: number; pending: Promise<void> | null } | null>(null);
  const transaction = useQuery({
    queryKey: editorKey,
    queryFn: async ({ signal }) => {
      // A read already in flight when a move finishes cannot verify its result.
      const check = currentMoveRecovery();
      const accessRevision = access?.revision ?? 0;
      editorSnapshotRead.current = { check, accessRevision, signal };
      const latest = await withQueryDeadline(signal,
        (request) => fetchTransactionEditorSnapshot(client, id, request), 'Could not check this transaction.');
      // A new revision can be an unrelated edit. Only the move receipt or a
      // retirement can authorize a fresh read to release the account lock.
      if (check && (check.status === 'confirmed' || check.status === 'recovered' || check.status === 'retired') &&
          !signal.aborted && currentMoveRecovery() === check &&
          editorScopeIsCurrent({ reader: check.reader, accessRevision }) &&
          latest.transaction.id === check.request.id && latest.transaction.household_id === check.householdId &&
          (check.status === 'retired' || latest.transaction.updated_at !== check.request.revision)) {
        const { source_id: source, destination_id: destination } = check.request.target;
        const moveAccess = { reader: check.reader, accessRevision };
        // A background observer can refresh its cache, but the editor that
        // can show the outcome must be the one to consume this receipt.
        if (check.status !== 'confirmed' && !editorAccessIsCurrent(moveAccess)) return latest;
        if (!moveRecoveryStore?.replace(id, check, null)) return latest;
        if (check.status !== 'confirmed') {
          const message = check.status === 'retired' ? 'This move didn’t go through.'
            : latest.transaction.account_id === destination ? 'Transaction moved.'
              : 'The move completed. Review the current account.';
          setMoveOutcomeNotice({ ...moveAccess, snapshot: latest, message });
        }
        if (latest.transaction.account_id !== source) {
          if (check.status === 'recovered' && latest.transaction.account_id === destination) {
            reportActivityEdit(latest.transaction, 'moved', source);
          }
          // The current cache may have been replaced during verification even
          // if its access revision matches. Keep this editor read in flight.
          void queryClient.invalidateQueries({ queryKey: ['transactions'], predicate: ({ queryKey }) =>
            typeof queryKey[1] === 'object' && queryKey[1] !== null });
        }
      }
      return latest;
    },
    staleTime: 0,
    retry: false,
    refetchOnMount: 'always',
    refetchOnWindowFocus: 'always',
  });
  const candidate = transaction.data?.transaction;
  const categoryQuery = categoriesQuery(client);
  const categories = useQuery(categoryQuery);
  const tags = useQuery(tagsQuery(client));
  const merchants = useQuery({
    queryKey: ['transactions', 'merchant-options', session?.user.id, id, candidate?.account_id],
    queryFn: () => fetchTransactionMerchantOptions(client, id),
    enabled: Boolean(candidate),
    retry: false,
  });
  const accountQuery = accountsQuery(client);
  const accounts = useQuery({
    ...accountQuery,
    ...(moveCheck ? { refetchOnMount: 'always', refetchOnWindowFocus: 'always' } as const : {}),
  });
  const profile = useQuery(profileQuery(client));
  const accountQualifiers = useAccountDisambiguation(accounts.data, session?.user.id,
    profile.isSuccess && !profile.isPaused && profile.data?.id === session?.user.id ? profile.data?.household_id : undefined);
  const reportingDate = useReportingDate(profile.data?.timezone ?? 'UTC');
  const pairedId = candidate?.transfer_pair_id ?? '';
  const paired = useQuery({ ...transactionQuery(client, pairedId), enabled: Boolean(pairedId) });
  const candidates = useQuery({
    ...transferCandidatesQuery(client, id, candidate?.updated_at),
    enabled: Boolean(candidate && !pairedId && !candidate.is_pending && !candidate.is_hidden &&
      !candidate.has_splits && !candidate.parent_id && candidate.amount_cents),
  });

  const [form, setForm] = useState<EditorForm | null>(null);
  const latestForm = useRef(form);
  latestForm.current = form;
  const [draftReview, setDraftReview] = useState<DraftReview | null>(null);
  const [newTags, setNewTags] = useState<TagRow[]>([]);
  const [picker, setPicker] = useState<'category' | 'refund' | 'tags' | 'merchant' | null>(null);
  const [section, setSection] = useState<EditorSection>(focus === 'split' ? 'actions' : 'details');
  const reviewingRefund = picker === 'refund' || Boolean(form?.draft.refund);
  const categoryTree = useQuery({ ...categoryTreeQuery(client), enabled: receiptTextReader.available || reviewingRefund ||
    (section === 'details' && (picker === 'category' || Boolean(form?.draft.categoryId))),
    ...(reviewingRefund ? { staleTime: 0 } : {}) });
  const [dialog, setDialog] = useState<EditorDialog | null>(null);
  const [bankRequest, setBankRequest] = useState<BankRequest | null>(null);
  const [bankProblem, setBankProblem] = useState<(EditorAccess & { message: string }) | null>(null);
  const bankIssue = bankProblem && editorScopeIsCurrent(bankProblem) ? bankProblem : null;
  const [descriptionReview, setDescriptionReview] = useState<DescriptionReview | null>(null);
  const [descriptionIssue, setDescriptionIssue] = useState<string | null>(null);
  const liveDescriptionReview = useRef<DescriptionReview | null>(null);
  const [moveDecision, setMoveDecision] = useState<MoveDecision | null>(null);
  const [preparingMove, setPreparingMove] = useState(false);
  const [movePreparationError, setMovePreparationError] = useState<'stale' | 'failed' | null>(null);
  const pendingMoveReview = useRef<AbortController | null>(null);
  const liveMoveReview = useRef<MoveDecision | 'choosing' | null>(null);
  const [addReceiptOnOpen, setAddReceiptOnOpen] = useState(false);
  const [receiptSeed, setReceiptSeed] = useState<ReceiptSplitSeed>();
  const clearReceiptSeed = useCallback(() => setReceiptSeed(undefined), []);
  const [removalAttempt, setRemovalAttempt] = useState(0);
  const [removalOutcome, setRemovalOutcome] = useState<RemovalOutcome | null>(null);
  const [undoError, setUndoError] = useState<string | null>(null);
  const outcomeHeading = useRef<Text>(null);
  const [unlinkReview, setUnlinkReview] = useState<ReviewedTransactionAction | null>(null);
  const openedReceipt = useRef(false);
  const [invalidAttempts, setInvalidAttempts] = useState(0);
  const attempted = invalidAttempts > 0;
  const revealedAttempt = useRef(0);
  useLayoutEffect(() => {
    if (invalidAttempts === revealedAttempt.current) return;
    revealedAttempt.current = invalidAttempts;
    if (attempted) scroll.current?.scrollTo({ y: 0, animated: latestMotionAllowed.current });
  }, [attempted, invalidAttempts]);
  const [status, setStatus] = useState<string | null>(null);
  const [undo, setUndo] = useState<SaveRequest | null>(null);
  const [splitOpen, setSplitOpen] = useState(false);
  const [reloading, setReloading] = useState(false);
  const [{ attempt: discardAttempt, closing: leaving }, setDiscardTransition] = useState({ attempt: 0, closing: false });
  const closingDiscard = useRef<number | null>(null);
  const [reloadError, setReloadError] = useState(false);
  const [unconfirmedSave, setUnconfirmedSave] = useState<SaveRequest | null>(null);
  const uncheckedSave = useRef<SaveRequest | null>(null);
  const rejectedSave = useRef<(EditorAccess & { suggestion: boolean }) | null>(null);
  const [updateBlocked, setUpdateBlocked] = useState<string | null>(null);
  const removal = useQuery({
    queryKey: ['transaction-removal-preview', session?.user.id, id, form?.baseline.transaction.updated_at, removalAttempt],
    queryFn: () => fetchTransactionRemovalPreview(client, form!.baseline.transaction),
    enabled: dialog === 'remove' && Boolean(form),
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
  });
  const transferRemoval = useQuery({
    queryKey: ['transfer-removal-preview', session?.user.id, id, removalAttempt],
    queryFn: ({ signal }) => fetchManualTransferRemovalPreview(client, id, signal),
    enabled: dialog === 'remove-transfer',
    retry: false,
    staleTime: 0,
    gcTime: 0,
  });
  const movePreviewKey = ['transaction-move-preview', session?.user.id, id, form?.baseline.transaction.updated_at] as const;
  const moveTargets = useQuery({
    queryKey: movePreviewKey,
    queryFn: ({ signal }) => withQueryDeadline(signal,
      (request) => fetchManualTransactionMoveTargets(client, form!.baseline.transaction, request), 'Could not check eligible accounts.'),
    enabled: dialog === 'move' && Boolean(form),
    // A destination can change without touching the transaction revision.
    // Reopening the chooser must recheck the same key.
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });

  function updateDraftReview(request: DraftReview | null) {
    liveDraftReview.current = request;
    setDraftReview(request);
  }

  function initialize(baseline: Baseline, draft = draftFrom(baseline), stagedTags: TagRow[] = []) {
    resetReview.current = null;
    updateDraftReview(null);
    rejectedSave.current = null;
    setForm({ baseline, draft });
    setNewTags(stagedTags);
    setInvalidAttempts(0);
    setDialog(null);
    setBankRequest(null);
    setDescriptionReview(null);
    setMoveDecision(null);
    setReloadError(false);
  }

  const ownsReceiptAccount = Boolean(canUseReceiptFiles && candidate &&
    accounts.data?.some((account) => account.id === candidate.account_id && account.owner_user_id === session?.user.id));
  const receiptParentId = ownsReceiptAccount ? candidate?.parent_id : undefined;
  const canManageReceipts = ownsReceiptAccount && !receiptParentId;
  const receiptEligible = Boolean(canManageReceipts && candidate && !candidate.is_pending);
  const receiptScopeReady = transaction.isSuccess && accounts.isSuccess && !transaction.isPaused && !accounts.isPaused;
  const receiptRequested = focus === 'receipt' || focus === 'add-receipt';
  const splitRequested = focus === 'split';

  useEffect(() => {
    if (!focus) openedReceipt.current = false;
    if (!focused || !form || !receiptScopeReady || !receiptRequested ||
      openedReceipt.current || dialog || picker || splitOpen) return;
    openedReceipt.current = true;
    if (focus === 'receipt' ? canManageReceipts : receiptEligible) {
      setAddReceiptOnOpen(focus === 'add-receipt');
      setDialog('receipt');
    } else if (receiptParentId) {
      setStatus('Receipts for this split are on the original transaction.');
    } else {
      setStatus('Receipt attachment is unavailable for this transaction.');
    }
    navigation.setParams({ focus: undefined });
  }, [canManageReceipts, dialog, focus, focused, form, navigation, picker, receiptEligible, receiptParentId, receiptRequested, receiptScopeReady, splitOpen]);

  useEffect(() => {
    if (!focused || !splitRequested || !form || !transaction.isSuccess || transaction.isPaused || transaction.isFetching) return;
    if (form.baseline.transaction.parent_id || !form.baseline.transaction.has_splits) {
      splitReveal.current = null;
      setSection('details');
      setStatus('This transaction no longer has a split to edit.');
    }
    navigation.setParams({ focus: undefined });
  }, [focused, form, navigation, splitRequested, transaction.isFetching, transaction.isPaused, transaction.isSuccess]);

  function change(patch: Partial<Draft>) {
    if (uncheckedSave.current || pendingOperation.current || reloadingRef.current || liveDraftReview.current || splitOpen) return;
    pendingAccountRead.current?.();
    setForm((current) => current ? { ...current, draft: { ...current.draft, ...patch } } : null);
  }

  function refreshReviewBaseline() {
    if (navigation.isFocused()) void transaction.refetch({ cancelRefetch: false });
  }

  function canCommit(baseline: Baseline) {
    if (uncheckedSave.current || hasUncheckedAccountMove() || pendingOperation.current || reloadingRef.current ||
        liveDraftReview.current || splitOpen || !navigation.isFocused()) return false;
    if (rejectedSave.current && editorScopeIsCurrent(rejectedSave.current)) return false;
    if (!onlineManager.isOnline() || transaction.isPaused) {
      setUpdateBlocked('Reconnect before updating this transaction.');
      return false;
    }
    if (!baseline.context.audience_stamp || transaction.isError || !sameTransactionEditorSnapshot(baseline, queryClient.getQueryData(editorKey))) {
      setUpdateBlocked('The transaction changed. Review the latest details before saving.');
      return false;
    }
    setUpdateBlocked(null);
    return true;
  }

  function usableSnapshot(record: Awaited<ReturnType<typeof transaction.refetch>>) {
    if (record.isError || record.isPaused || record.isFetching || record.isPlaceholderData) return;
    return record.data;
  }

  async function reload(resetAction = true, stillCurrent = () => true) {
    if (reloadingRef.current || !stillCurrent()) return;
    const check = uncheckedSave.current;
    if (check && !editorAccessIsCurrent(check)) {
      setReloadError(true);
      return;
    }
    if (!onlineManager.isOnline()) {
      setReloadError(true);
      setUpdateBlocked('Reconnect to reload this transaction.');
      return;
    }
    reloadingRef.current = true;
    setReloading(true);
    setReloadError(false);
    try {
      const latest = usableSnapshot(await transaction.refetch());
      if (!stillCurrent() || (check && (!editorAccessIsCurrent(check) || uncheckedSave.current !== check))) return;
      if (!latest) {
        setReloadError(true);
        return;
      }
      if (check) {
        uncheckedSave.current = null;
        setUnconfirmedSave(null);
        if (sameTransactionEditorSnapshot(check.baseline, latest)) {
          setStatus('The saved transaction is unchanged. Review your edits before trying again.');
          setUpdateBlocked(null);
          save.reset();
          return latest.transaction;
        }
      }
      initialize(latest);
      setBankProblem(null);
      setDescriptionIssue(null);
      setStatus(check ? 'Latest saved values loaded. Review them before editing again.' : null);
      setUpdateBlocked(null);
      setUndo(null);
      save.reset();
      if (resetAction) action.reset();
      return latest.transaction;
    } catch {
      if (stillCurrent()) setReloadError(true);
    } finally {
      reloadingRef.current = false;
      setReloading(false);
    }
  }

  async function publishSnapshot(result: Baseline, request: EditorAccess) {
    if (!editorAccessIsCurrent(request)) return false;
    const recordKey = transactionQuery(client, id).queryKey;
    await Promise.all([queryClient.cancelQueries({ queryKey: editorKey, exact: true }),
      queryClient.cancelQueries({ queryKey: recordKey, exact: true })]);
    if (!editorAccessIsCurrent(request)) return false;
    queryClient.setQueryData(recordKey, result.transaction);
    queryClient.setQueryData(editorKey, result);
    initialize(result);
    return true;
  }

  function reportActivityEdit(entry: Baseline['transaction'], result: EditResult, sourceAccountId?: string, undo?: ActivityEditUndo) {
    const currentAccess = access?.monitor.getSnapshot();
    if (activityEdit && session && (!access?.managed ||
        (currentAccess?.status === 'ready' && currentAccess.revision === access.revision))) {
      deliverEditedActivity(queryClient, activityEdit, { viewerId: session.user.id, householdId: entry.household_id,
        revision: access?.revision ?? 0, sessionScope }, entry, result, sourceAccountId, undo);
    }
  }

  const save = useMutation({
    networkMode: 'always',
    retry: false,
    meta: { refreshOnError: true },
    mutationFn: (input: SaveRequest) => withRequestDeadline(
      (signal) => saveTransactionEdit(client, input.baseline.transaction, input.baseline.context, input.patch,
        input.allowUnlink, input.reverse, signal), 'Could not confirm this save.'),
    onSuccess: async (result, request) => {
      if (!(await publishSnapshot(result, request)) || !editorAccessIsCurrent(request)) {
        if (saveFeedbackFocus.current?.request === request) saveFeedbackFocus.current.cancel();
        await queryClient.invalidateQueries();
        return;
      }
      setStatus(request.reverse ? 'Previous transaction values restored.' : 'Transaction saved.');
      const { baseline, patch } = request;
      const previous = baseline.transaction;
      // Some saves also change automation, tag suppression, Family assignments, or the catalog.
      const changesRelatedState = patch.rule !== undefined || patch.tag_ids !== undefined || patch.new_tag_names !== undefined ||
        patch.is_hidden !== undefined || patch.needs_review !== undefined || patch.merchant_name !== undefined ||
        (patch.merchant_id !== undefined && patch.merchant_id !== result.transaction.merchant_id);
      const canRestoreValues = (patch.description === undefined || canRestoreEditorText(previous.description, 500)) &&
        (patch.notes === undefined || canRestoreEditorText(previous.notes, 4000)) &&
        (patch.amount_cents === undefined || Number.isSafeInteger(previous.amount_cents)) &&
        (patch.date === undefined || (isValidIsoDate(previous.date) && previous.date >= '1900-01-01'));
      const canReverse = !request.reverse && !request.allowUnlink && !changesRelatedState && canRestoreValues &&
        canUndoTransactionDateEdit(previous, baseline.context, patch, paired.data);
      const undoRequest: SaveRequest | null = canReverse ? {
        baseline: result,
        patch: inverseTransactionEdit(previous, baseline.context.tag_ids, patch),
        reader: request.reader, accessRevision: request.accessRevision,
        reverse: true,
      } : null;
      setUndo(undoRequest);
      const activityUndo = undoRequest ? { updatedAt: result.transaction.updated_at, context: result.context, patch: undoRequest.patch } : undefined;
      reportActivityEdit(result.transaction, request.reverse ? 'undone' : 'updated', undefined, activityUndo);
      const feedback = saveFeedbackFocus.current;
      if (feedback?.request === request) {
        feedback.outcome = { kind: 'saved', snapshot: result };
        if (native) scroll.current?.scrollTo({ y: 0, animated: latestMotionAllowed.current });
      }
      // A slow background refresh must not keep the editor or Close disabled
      // after a confirmed write. The reviewed snapshot is already in cache.
      void queryClient.invalidateQueries();
    },
    onError: (error, request) => {
      const code = (error as { code?: string } | null)?.code ?? '';
      const feedback = saveFeedbackFocus.current;
      if (!editorScopeIsCurrent(request)) {
        if (feedback?.request === request) feedback.cancel();
        return;
      }
      const failedSuggestion = request.patch.category_suggestion_stamp !== undefined && ['40001', '22023', 'PGRST202', '42883'].includes(code);
      if (code === '40001' || failedSuggestion) rejectedSave.current = {
        reader: request.reader, accessRevision: request.accessRevision,
        suggestion: failedSuggestion,
      };
      if (DEFINITIVE_SAVE_FAILURES.has(code)) {
        if (feedback?.request === request) feedback.outcome = { kind: 'failed' };
        return;
      }
      if (feedback?.request === request) feedback.outcome = { kind: 'unconfirmed' };
      uncheckedSave.current = request;
      setUnconfirmedSave(request);
      void queryClient.invalidateQueries();
    },
    onSettled: () => { pendingOperation.current = false; },
  });

  function saveWithFeedback(request: SaveRequest, origin: View | null) {
    saveFeedbackFocus.current?.cancel();
    const doc = native ? null : document;
    const interrupts = ['keydown', 'pointerdown', 'wheel', 'visibilitychange'] as const;
    const intent: SaveFeedbackFocus = { request, origin, cancel };
    function cancel() {
      if (saveFeedbackFocus.current === intent) saveFeedbackFocus.current = null;
      for (const event of interrupts) doc?.removeEventListener(event, cancel, true);
      doc?.removeEventListener('focusin', focusMoved, true);
    }
    function focusMoved(event: FocusEvent) {
      if (event.target !== (origin as unknown as HTMLElement | null) && event.target !== doc?.body &&
          event.target !== doc?.documentElement && event.target !== doc) cancel();
    }
    for (const event of interrupts) doc?.addEventListener(event, cancel, true);
    doc?.addEventListener('focusin', focusMoved, true);
    saveFeedbackFocus.current = intent;
    pendingOperation.current = true;
    if (!request.reverse) {
      setDialog(null);
      setStatus(null);
      if (native) Keyboard.dismiss();
    }
    save.mutate(request);
  }

  const restore = useMutation({
    networkMode: 'always',
    gcTime: 0,
    retry: false,
    meta: { refreshOnError: true },
    mutationFn: ({ preview }: BankRestoreRequest) => restorePlaidField(client, preview),
    onSuccess: async (result, request) => {
      if (await publishSnapshot(result, request) && editorAccessIsCurrent(request)) {
        save.reset();
        setStatus(`Bank ${request.preview.field} restored. Future bank updates will apply to this ${request.preview.field}.`);
        reportActivityEdit(result.transaction, 'updated');
        scroll.current?.scrollTo({ y: 0, animated: latestMotionAllowed.current });
      } else {
        requireBankReload(request, 'Bank details were restored. Reload the purchase to see its saved values.');
      }
      await queryClient.invalidateQueries();
    },
    onError: (error, request) => {
      // A transport failure can follow a committed write. Never submit the
      // reviewed revision again or edit this copy before reading it back.
      const stale = error && typeof error === 'object' && 'code' in error && error.code === '40001';
      requireBankReload(request, stale ? 'The purchase or bank details changed. Reload and review them again.'
        : 'We couldn’t confirm the update. Reload to check the saved purchase before making changes.');
      // Closing this screen must not leave the old purchase in the ledger,
      // monthly totals, or an inactive editor. Keep the explicit reload gate.
      void queryClient.invalidateQueries();
    },
    onSettled: () => { pendingOperation.current = false; },
  });

  function requireBankReload({ reader, accessRevision }: EditorAccess, message: string) {
    if (!editorScopeIsCurrent({ reader, accessRevision })) return;
    setDialog(null);
    setBankRequest(null);
    setBankProblem({ reader, accessRevision, message });
  }

  function editorScopeIsCurrent(review: EditorAccess) {
    return editorReader.current === review.reader &&
      (!access?.managed || access.monitor.getSnapshot().revision === review.accessRevision);
  }

  function editorAccessIsCurrent(review: EditorAccess) {
    return editorScopeIsCurrent(review) && navigation.isFocused() &&
      (!access?.managed || access.monitor.getSnapshot().status === 'ready');
  }

  const replaceDescription = useMutation({
    networkMode: 'always',
    gcTime: 0,
    retry: false,
    mutationFn: (input: DescriptionReplacement) =>
      replaceManualDescription(client, { id, ...input.decision, requestId: input.attempt }),
    onSuccess: async (_, input) => {
      if (liveDescriptionReview.current?.attempt === input.attempt && editorAccessIsCurrent(input)) {
        // Keep the old description out of the editor until its replacement is read back.
        setDescriptionIssue('Description replaced. Reload to view the saved transaction.');
        setDescriptionReview(null);
        setDialog(null);
        const entry = await reload(false, () => editorAccessIsCurrent(input));
        if (entry && editorAccessIsCurrent(input)) {
          setStatus(input.decision.review.scope === 'transfer' ? 'Descriptions replaced on both transfer entries.' : 'Description replaced.');
          reportActivityEdit(entry, 'updated');
          scroll.current?.scrollTo({ y: 0, animated: latestMotionAllowed.current });
        }
      }
      await queryClient.invalidateQueries();
    },
    onError: (error) => {
      if (!isDescriptionReviewError(error)) void queryClient.invalidateQueries();
    },
    onSettled: (_, error) => {
      pendingOperation.current = false;
      if (!error) replaceDescription.reset();
    },
  });

  const action = useMutation({
    networkMode: 'always',
    gcTime: 0,
    mutationFn: async (input: EditorAction) => {
      if (input.kind === 'remove-transfer') return removeReviewedManualTransfer(client, id, input.transferRemoval);
      if (input.removal) return removeManualTransactionWithUndo(client, { id, ...input.removal });
      return applyReviewedTransactionAction(client, id, input);
    },
    onSuccess: async (result, input) => {
      if (input.kind === 'remove' && input.activityScope) {
        const requestId = input.removal?.requestId;
        updateEditedActivityRemoval(queryClient, input.activityScope, id, requestId && result?.status === 'restored'
          ? { kind: 'restored', requestId } : { kind: 'removed', requestId: requestId ?? null });
      }
      if (input.kind === 'remove-transfer') {
        setUndoError(null);
        setRemovalOutcome({ status: 'transfer-removed' });
      } else if (input.removal && result) {
        setUndoError(null);
        const deadline = Math.min(Date.parse(result.expires_at), input.removal.startedAt + REMOVAL_UNDO_MS);
        setRemovalOutcome(result.status === 'restored' ? { status: 'restored' }
          : Number.isFinite(deadline) && deadline > Date.now()
            ? { status: 'removed', requestId: input.removal.requestId, deadline, activityScope: input.activityScope }
            : { status: 'expired' });
        setForm(null);
        setNewTags([]);
        clearReceiptSeed();
      } else if (input.kind !== 'remove') {
        await reload(false);
        setStatus(input.kind === 'unlink' ? 'Transfer unlinked.' : 'Transfer matched.');
      }
      await queryClient.invalidateQueries();
    },
    onError: async (error, input) => {
      const code = (error as (Error & { code?: string }) | null)?.code;
      if (input.kind === 'remove-transfer') {
        if (!['40001', '42501', '22023', 'PGRST202', '42883'].includes(code ?? '')) {
          setRemovalOutcome({ status: 'checking-transfer', action: input });
          await queryClient.invalidateQueries();
        } else {
          setRemovalOutcome((current) => current?.status === 'checking-transfer' ? { status: 'transfer-unconfirmed' } : current);
        }
      } else if (input.removal && !['40001', '42501', '22023'].includes(code ?? '')) {
        const deadline = input.removal.startedAt + REMOVAL_UNDO_MS;
        setRemovalOutcome(deadline > Date.now() ? { status: 'checking', action: input, deadline } : { status: 'unconfirmed' });
      } else if (input.removal) {
        setRemovalOutcome((current) => current?.status === 'checking' ? { status: 'unconfirmed' } : current);
      } else if (input.kind === 'remove' && !DEFINITIVE_SAVE_FAILURES.has(code ?? '') && isCurrentSession() &&
          input.activityScope && editorScopeIsCurrent({ reader: input.activityScope.sessionScope, accessRevision: input.activityScope.revision })) {
        setRemovalOutcome({ status: 'unconfirmed' });
        await queryClient.invalidateQueries();
      } else if (code === '40001' && input.kind === 'match') {
        await candidates.refetch();
      }
    },
    onSettled: () => { pendingOperation.current = false; },
  });

  const move = useMutation({
    networkMode: 'always',
    gcTime: 0,
    mutationFn: ({ request }: TransactionMoveRecovery) => withRequestDeadline(
      (signal) => moveManualTransaction(client, request, signal), 'Could not confirm the move.'),
    onSuccess: async (movedId, attempt) => {
      if (!moveRecoveryStore?.replace(id, attempt, { ...attempt, status: 'confirmed' })) return;
      if (!isCurrentSession() || !editorAccessIsCurrent(attempt)) {
        if (isCurrentSession()) await queryClient.invalidateQueries();
        return;
      }
      setDialog(null);
      setMoveDecision(null);
      setUndo(null);
      const entry = await reload(false, () => isCurrentSession() && editorScopeIsCurrent(attempt));
      if (!isCurrentSession() || !editorScopeIsCurrent(attempt)) return;
      const { request } = attempt;
      if (entry && entry.id === movedId && entry.account_id === request.target.destination_id) {
        reportActivityEdit(entry, 'moved', request.target.source_id);
      }
      setStatus('Transaction moved.');
      await queryClient.invalidateQueries();
    },
    onError: (error, attempt) => {
      const code = (error as (Error & { code?: string }) | null)?.code;
      // A retry can fail before the original transport reaches the server.
      // Its failure doesn't settle the original request, even on a server rejection.
      const unconfirmed = attempt.retrying || !DEFINITIVE_SAVE_FAILURES.has(code ?? '');
      if (moveRecoveryStore?.replace(id, attempt, unconfirmed ? { ...attempt, status: 'unconfirmed' } : null) &&
          unconfirmed && isCurrentSession() && editorScopeIsCurrent(attempt)) {
        void accounts.refetch({ cancelRefetch: false });
      }
    },
    onSettled: () => { pendingOperation.current = false; },
  });

  const undoRemoval = useMutation({
    networkMode: 'always',
    gcTime: 0,
    mutationFn: ({ requestId }: RecoverableRemoval) => undoManualTransactionRemoval(client, id, requestId),
    onSuccess: async (_, { activityScope, requestId }) => {
      if (activityScope) updateEditedActivityRemoval(queryClient, activityScope, id, { kind: 'restored', requestId });
      setUndoError(null);
      setRemovalOutcome({ status: 'restored' });
      await queryClient.invalidateQueries();
    },
    onError: (error) => {
      if ('code' in error && (error.code === '40001' || error.code === '42501')) {
        setUndoError(null);
        setRemovalOutcome({ status: 'expired' });
      } else if (removalOutcome?.status === 'removed' && Date.now() < removalOutcome.deadline) {
        setUndoError('Could not confirm Undo. Try again to check whether the transaction was restored.');
      }
    },
    onSettled: () => { pendingOperation.current = false; },
  });

  function confirmUndo() {
    if (removalOutcome?.status !== 'removed' || pendingOperation.current || !navigation.isFocused()) return;
    if (Date.now() >= removalOutcome.deadline) {
      setUndoError(null);
      setRemovalOutcome({ status: 'expired' });
      return;
    }
    if (!onlineManager.isOnline()) {
      setUndoError('Reconnect to undo this removal.');
      return;
    }
    pendingOperation.current = true;
    setUndoError(null);
    undoRemoval.mutate(removalOutcome);
  }

  function checkRemoval() {
    if ((removalOutcome?.status !== 'checking' && removalOutcome?.status !== 'checking-transfer') ||
        pendingOperation.current || !navigation.isFocused()) return;
    if (removalOutcome.status === 'checking' && Date.now() >= removalOutcome.deadline) {
      setRemovalOutcome({ status: 'unconfirmed' });
      return;
    }
    if (!onlineManager.isOnline()) {
      setUndoError('Reconnect to check the removal.');
      return;
    }
    pendingOperation.current = true;
    setUndoError(null);
    action.mutate(removalOutcome.action);
  }

  function mutateAction(input: EditorAction) {
    if (!form || !canCommit(form.baseline)) return;
    pendingOperation.current = true;
    setStatus(null);
    action.mutate(input);
  }

  const review = form ? reviewDraft(form, newTags) : null;
  const baseline = form?.baseline.transaction;
  const staleSnapshot = Boolean(form && transaction.data && !sameTransactionEditorSnapshot(form.baseline, transaction.data));
  const refundAccount = accounts.data?.find((account) => account.id === baseline?.account_id);
  const refundAvailable = Boolean(focused && session && baseline && !staleSnapshot && transaction.isSuccess && !transaction.isPaused &&
    !baseline.is_pending && !baseline.is_hidden && !baseline.deleted_at && !baseline.has_splits && !baseline.parent_id &&
    !baseline.transfer_pair_id && !baseline.plaid_split_adjustment && !isProviderTransfer(baseline) &&
    Number.isSafeInteger(baseline.amount_cents) && baseline.amount_cents > 0 &&
    accounts.isSuccess && !accounts.isPaused && !accounts.isPlaceholderData &&
    refundAccount?.owner_user_id === session.user.id && refundAccount.household_id === baseline.household_id && refundAccount.visibility === 'private' &&
    !refundAccount.is_hidden && !refundAccount.deleted_at && !refundAccount.merged_into_account_id &&
    (baseline.category_id === null || (categories.isSuccess && !categories.isPaused && !categories.isPlaceholderData &&
      categories.data?.some(({ id, system_key }) => id === baseline.category_id && system_key === 'uncategorized'))));
  useEffect(() => {
    if (picker === 'refund' && !refundAvailable) setPicker(null);
  }, [picker, refundAvailable]);
  useEffect(() => {
    if (!focused || !transaction.isSuccess || transaction.isPaused || transaction.isFetching
      || uncheckedSave.current || pendingOperation.current || reloadingRef.current || dialog || picker || splitOpen) return;
    if (!form && !transaction.isFetchedAfterMount) return;
    if (form && (!staleSnapshot || review?.unsaved)) return;
    // A success notice from an earlier revision can describe the opposite
    // change after another reader or tab corrects this transaction.
    if (form) setStatus(null);
    initialize(transaction.data);
    setUndo(null);
    setUpdateBlocked(null);
  }, [dialog, focused, form, picker, review?.unsaved, splitOpen, staleSnapshot,
    transaction.data, transaction.isFetchedAfterMount, transaction.isFetching, transaction.isPaused, transaction.isSuccess]);
  const suggestionAccount = accounts.data?.find((account) => account.id === candidate?.account_id);
  const suggestionAccountRevision = suggestionAccount?.updated_at;
  const suggestionAccess = { reader: sessionScope, accessRevision: access?.revision ?? 0 };
  const acceptedCategory = form?.draft.categorySuggestion;
  const canReadSuggestion = Boolean(online && focused && session && isCurrentSession() && editorAccessIsCurrent(suggestionAccess) &&
    baseline && candidate && !staleSnapshot && transaction.isSuccess && !transaction.isFetching && !transaction.isPaused && !transaction.isPlaceholderData
    && candidate.plaid_transaction_id && candidate.merchant_id && candidate.original_description?.trim()
    && candidate.amount_cents < 0 && !candidate.is_pending && !candidate.is_hidden && !candidate.deleted_at && !candidate.parent_id
    && !candidate.has_splits && !candidate.transfer_pair_id && !candidate.plaid_split_adjustment && !isProviderTransfer(candidate) && !candidate.category_overridden
    && (candidate.needs_review || !candidate.category_id) && accounts.isSuccess && !accounts.isFetching && !accounts.isPaused && !accounts.isPlaceholderData
    && suggestionAccount?.owner_user_id === session.user.id && suggestionAccount.household_id === candidate.household_id
    && suggestionAccount.visibility === 'private' && !suggestionAccount.is_hidden && !suggestionAccount.deleted_at && !suggestionAccount.merged_into_account_id
    && !splitOpen && (!review?.dirty || acceptedCategory));
  const suggestionKey = ['transactions', 'category-suggestion', session?.user.id, id, candidate?.household_id, baseline?.updated_at,
    suggestionAccountRevision, suggestionAccess.accessRevision, form?.baseline.context.audience_stamp] as const;
  const categorySuggestion = useQuery({
    queryKey: suggestionKey,
    queryFn: ({ signal }) => withQueryDeadline(signal, (request) => fetchTransactionCategorySuggestion(client, baseline!, request),
      'Could not check the category suggestion.'),
    enabled: canReadSuggestion,
    retry: false,
    staleTime: 0,
    gcTime: 0,
    refetchOnMount: 'always',
    refetchOnReconnect: 'always',
    refetchOnWindowFocus: 'always',
  });
  const suggestionData = categorySuggestion.data;
  const suggestion = canReadSuggestion && suggestionData?.source === 'plaid' && categorySuggestion.isSuccess &&
    !categorySuggestion.isFetching && !categorySuggestion.isPaused && !categorySuggestion.isPlaceholderData &&
    categories.isSuccess && !categories.isFetching && !categories.isPaused && !categories.isPlaceholderData &&
    categories.data?.some((entry) => isReviewedSuggestionCategory(suggestionData, entry, baseline!.household_id)) ? suggestionData : undefined;
  const suggestionNeedsReview = Boolean(acceptedCategory && (!editorAccessIsCurrent(acceptedCategory) ||
    acceptedCategory.accountRevision !== suggestionAccountRevision || !sameCategorySuggestion(acceptedCategory.evidence, suggestion)));
  const checkingSuggestion = suggestionNeedsReview && online && (transaction.isFetching || accounts.isFetching || categories.isFetching ||
    categorySuggestion.isFetching || (canReadSuggestion && categorySuggestion.isPending));
  const pending = save.isPending || action.isPending || undoRemoval.isPending || move.isPending || restore.isPending || replaceDescription.isPending || reloading || moveCheck?.status === 'checking';
  useEffect(() => {
    if (!form || !focused || !online || !suggestionNeedsReview || checkingSuggestion || pending || pendingOperation.current ||
        uncheckedSave.current || rejectedSave.current || liveDraftReview.current) return;
    setForm((current) => current === form ? { ...form, draft: { ...form.draft,
      categoryId: form.baseline.transaction.category_id, categorySuggestion: null } } : current);
    setStatus(CATEGORY_SUGGESTION_CHANGED);
  }, [form, focused, online, suggestionNeedsReview, checkingSuggestion, pending]);

  function suggestionIsCurrent(choice: CategorySuggestionChoice, reviewedForm: EditorForm) {
    function settledData<T>(key: readonly unknown[]) {
      const query = queryClient.getQueryState<T>(key);
      return query?.status === 'success' && query.fetchStatus === 'idle' && !query.isInvalidated ? query.data : undefined;
    }
    if (!isCurrentSession() || !editorAccessIsCurrent(choice) || !onlineManager.isOnline() || latestForm.current !== reviewedForm ||
        !sameCategorySuggestion(choice.evidence, suggestion) ||
        !sameTransactionEditorSnapshot(reviewedForm.baseline, settledData<Baseline>(editorKey))) return false;
    const account = settledData<AccountRow[]>(accountQuery.queryKey)?.find(({ id }) => id === reviewedForm.baseline.transaction.account_id);
    return account?.updated_at === choice.accountRevision && account.owner_user_id === session?.user.id && account.visibility === 'private' &&
      !account.is_hidden && !account.deleted_at && !account.merged_into_account_id && account.household_id === reviewedForm.baseline.transaction.household_id &&
      sameCategorySuggestion(choice.evidence, settledData<ReviewedCategorySuggestion | null>(suggestionKey)) &&
      Boolean(settledData<CategoryRow[]>(categoryQuery.queryKey)?.some((entry) =>
        isReviewedSuggestionCategory(choice.evidence, entry, reviewedForm.baseline.transaction.household_id)));
  }
  const loadError = transaction.isError;
  const busy = pending || (splitOpen && !loadError);
  const restoreAccount = accounts.data?.find((entry) => entry.id === baseline?.account_id);
  const restoreGroup = baseline?.category_id && categoryTree.data?.find((group) =>
    group.categories.some(({ id }) => id === baseline.category_id));
  const eligiblePurchase = Boolean(session && baseline && baseline.plaid_transaction_id && !baseline.is_pending &&
    !baseline.is_hidden && !baseline.deleted_at && !baseline.has_splits && !baseline.parent_id &&
    !baseline.transfer_pair_id && !baseline.plaid_split_adjustment && !isProviderTransfer(baseline) &&
    Number.isSafeInteger(baseline.amount_cents) && baseline.amount_cents < 0 &&
    (baseline.amount_overridden || baseline.date_overridden) &&
    accounts.isSuccess && !accounts.isPaused && !accounts.isPlaceholderData &&
    restoreAccount?.owner_user_id === session.user.id && restoreAccount.household_id === baseline.household_id &&
    restoreAccount.visibility === 'private' && !restoreAccount.is_manual && !restoreAccount.is_hidden &&
    !restoreAccount.deleted_at && !restoreAccount.merged_into_account_id && !restoreAccount.merged_at &&
    restoreAccount.plaid_item_id && restoreAccount.plaid_account_id &&
    (!baseline.category_id || (categoryTree.isSuccess && !categoryTree.isPaused && !categoryTree.isPlaceholderData &&
      restoreGroup && restoreGroup.type !== 'transfer')));
  const checkRestoreCategory = Boolean(baseline?.category_id);
  const bankReadsPaused = transaction.isPaused || accounts.isPaused || (checkRestoreCategory && categoryTree.isPaused);
  const bankReadsFailed = accounts.isError || (checkRestoreCategory && categoryTree.isError);
  const restoreReady = !bankReadsPaused && !bankReadsFailed && eligiblePurchase && focused && !staleSnapshot && transaction.isSuccess && !transaction.isPaused &&
    !transaction.isFetching && !accounts.isFetching && (!baseline?.category_id || !categoryTree.isFetching) &&
    !review?.dirty && !splitOpen && !picker && !bankIssue;
  const bankRequestIsCurrent = bankRequest !== null && editorScopeIsCurrent(bankRequest);
  const reviewingBank = dialog === 'bank' && bankRequest && editorAccessIsCurrent(bankRequest) &&
    restoreReady && bankRequest.baseline === form?.baseline && bankRequest.accountRevision === restoreAccount?.updated_at;
  const bankPreview = useQuery({
    queryKey: ['bank-restore-preview', session?.user.id, id, bankRequest?.field, bankRequest?.attempt],
    queryFn: ({ signal }) => fetchPlaidRestorePreview(client, bankRequest!.field, bankRequest!.baseline, signal),
    enabled: Boolean(reviewingBank && !pending),
    // Freeze one review. The write checks both revisions. Reopening starts
    // a new read, never an automatic replacement of a visible bank value.
    staleTime: 'static',
    gcTime: 0,
    retry: false,
  });
  const reviewedBank = reviewingBank && !pending && bankPreview.isSuccess && !bankPreview.isFetching &&
    !bankPreview.isPaused && !bankPreview.isPlaceholderData && bankPreview.data?.field === bankRequest?.field
    ? bankPreview.data : null;
  const descriptionAccount = accounts.data?.find((entry) => entry.id === baseline?.account_id);
  const offerDescriptionReplacement = Boolean(session && baseline && !baseline.plaid_transaction_id && !baseline.authorized_date && !baseline.is_pending &&
    !baseline.deleted_at && !baseline.parent_id && !baseline.has_splits && !baseline.plaid_split_adjustment &&
    (!baseline.transfer_pair_id || form?.baseline.context.manually_recorded_pair) &&
    accounts.isSuccess && !accounts.isPaused && !accounts.isPlaceholderData &&
    descriptionAccount?.owner_user_id === session.user.id && descriptionAccount.household_id === baseline.household_id &&
    !descriptionAccount.deleted_at && !descriptionAccount.merged_into_account_id && !descriptionAccount.merged_at);
  const descriptionReady = offerDescriptionReplacement && online && focused && !review?.dirty && !staleSnapshot &&
    transaction.isSuccess && !transaction.isPaused && !transaction.isFetching && !accounts.isFetching;
  const descriptionOpen = dialog === 'replace-description' && descriptionReview && !loadError && editorAccessIsCurrent(descriptionReview);
  const descriptionCurrent = descriptionOpen && descriptionReady && descriptionReview?.baseline === form?.baseline &&
    descriptionReview.accountRevision === descriptionAccount?.updated_at;
  const descriptionPreview = useQuery({
    queryKey: ['manual-description-review', session?.user.id, id, descriptionReview?.attempt],
    queryFn: ({ signal }) => fetchManualDescriptionReview(client, descriptionReview!.baseline.transaction, signal),
    enabled: Boolean(descriptionCurrent && !descriptionReview?.decision && !pending),
    staleTime: 'static',
    gcTime: 0,
    retry: false,
  });
  const descriptionScope = descriptionCurrent && descriptionPreview.isSuccess && !descriptionPreview.isFetching &&
    !descriptionPreview.isPaused && !descriptionPreview.isPlaceholderData ? descriptionPreview.data : null;
  const descriptionNeedsReview = isDescriptionReviewError(replaceDescription.error);
  const descriptionUnconfirmed = Boolean(replaceDescription.error && !descriptionNeedsReview);
  useLayoutEffect(() => {
    liveDescriptionReview.current = descriptionOpen ? descriptionReview : null;
    return () => { liveDescriptionReview.current = null; };
  }, [descriptionOpen, descriptionReview]);
  useEffect(() => {
    if (dialog === 'replace-description' && !descriptionOpen) {
      setDescriptionReview(null);
      setDialog(null);
      replaceDescription.reset();
    }
  }, [descriptionOpen, dialog]);
  const isConfirmingDescription = Boolean(descriptionOpen && descriptionReview?.decision);
  const descriptionIsVisible = Boolean(descriptionOpen);
  useLayoutEffect(() => {
    if (!descriptionIsVisible) return;
    const frame = requestAnimationFrame(() => {
      const heading = descriptionHeading.current;
      if (!heading) return;
      if (Platform.OS === 'web') heading.focus();
      else AccessibilityInfo.sendAccessibilityEvent(heading, 'focus');
    });
    return () => cancelAnimationFrame(frame);
  }, [descriptionIsVisible, isConfirmingDescription]);
  const latestBankReview = useRef<PlaidRestorePreview | null>(null);
  useLayoutEffect(() => {
    latestBankReview.current = reviewedBank;
    return () => { latestBankReview.current = null; };
  }, [reviewedBank]);
  useEffect(() => {
    if (dialog === 'bank' && !pending && !pendingOperation.current && (!focused || !bankRequestIsCurrent || loadError)) {
      setBankRequest(null);
      setDialog(null);
    }
  }, [bankRequestIsCurrent, dialog, focused, loadError, pending]);
  const receiptCategory = categories.data?.find(({ id }) => id === candidate?.category_id);
  const receiptCategoryGroup = categoryTree.data?.find((group) => group.id === receiptCategory?.group_id);
  const canEnterReceiptItems = receiptEligible && suggestionAccount && session && candidate &&
    accounts.isSuccess && transaction.isSuccess &&
    suggestionAccount.household_id === candidate.household_id && !suggestionAccount.deleted_at &&
    !pending && review && !review.dirty && !staleSnapshot &&
    canCalculateReceiptItems(candidate, receiptCategoryGroup?.type ?? null);
  const canScanReceipt = receiptTextReader.available && canEnterReceiptItems;
  const receiptCategoriesReady = categories.isSuccess && categoryTree.isSuccess &&
    !categories.isPlaceholderData && !categoryTree.isPlaceholderData && (!candidate?.category_id || receiptCategoryGroup);
  const receiptScanScope = canScanReceipt && receiptCategoriesReady
    ? JSON.stringify([session.user.id, suggestionAccount.household_id, suggestionAccount.id, suggestionAccount.visibility,
      suggestionAccount.updated_at, candidate.id, candidate.updated_at, candidate.currency])
    : undefined;
  const scanCategoryStatus = canScanReceipt && focused && !splitOpen && !receiptCategoriesReady
    ? categories.isPaused || categoryTree.isPaused
      ? { message: 'Reconnect to check categories before reading item prices.' }
      : categories.isFetching || categoryTree.isFetching
        ? { message: 'Checking categories for receipt items…' }
        : {
          message: 'Could not check categories for receipt items.',
          onRetry: () => {
            if (!readOnline() || !editorAccessIsCurrent({ reader: sessionScope, accessRevision: access?.revision ?? 0 })) return;
            void categories.refetch({ cancelRefetch: false });
            void categoryTree.refetch({ cancelRefetch: false });
          },
        }
    : undefined;
  useEffect(() => {
    if (receiptSeed && receiptSeed.scope !== receiptScanScope) {
      if (splitReveal.current === 'receipt') splitReveal.current = null;
      clearReceiptSeed();
    }
  }, [clearReceiptSeed, receiptScanScope, receiptSeed]);
  useEffect(() => { if (loadError) setSplitOpen(false); }, [loadError]);
  const completeDiscardTransition = useCallback((attempt: number) => {
    if (closingDiscard.current !== attempt) return false;
    closingDiscard.current = null;
    setDiscardTransition({ attempt: attempt + 1, closing: false });
    return true;
  }, []);
  useLayoutEffect(() => {
    if (!leaving) return;
    // A suspended scene detaches the native window. Retire its discard attempt
    // before any delayed dismissal and offer the decision again on return.
    const recovery = setTimeout(() => completeDiscardTransition(discardAttempt), 1_000);
    return () => { clearTimeout(recovery); completeDiscardTransition(discardAttempt); };
  }, [completeDiscardTransition, discardAttempt, leaving]);
  const closeAfterRemoval = action.isSuccess && action.variables?.kind === 'remove' && !action.variables.removal;
  const removeSucceeded = closeAfterRemoval || removalOutcome !== null;
  const resetAction = action.reset;
  useEffect(() => {
    if (removalOutcome && !action.isPending) resetAction();
  }, [action.isPending, removalOutcome, resetAction]);
  useEffect(() => {
    if (removalOutcome?.status !== 'removed' && removalOutcome?.status !== 'checking') return;
    const timer = setTimeout(() => {
      setUndoError(null);
      setRemovalOutcome((current) => current === removalOutcome
        ? { status: current.status === 'removed' ? 'expired' : 'unconfirmed' } : current);
    }, Math.max(0, removalOutcome.deadline - Date.now()));
    return () => clearTimeout(timer);
  }, [removalOutcome]);
  const removalStatus = removalOutcome?.status;
  useEffect(() => {
    if (!focused || (!removalStatus && !bankIssue && !descriptionIssue)) return;
    const frame = requestAnimationFrame(() => {
      if (!outcomeHeading.current) return;
      if (Platform.OS === 'web') outcomeHeading.current.focus();
      else AccessibilityInfo.sendAccessibilityEvent(outcomeHeading.current, 'focus');
    });
    return () => cancelAnimationFrame(frame);
  }, [bankIssue, descriptionIssue, focused, removalStatus]);
  const resetOpen = dialog === 'reset';
  const resetRequest = resetOpen ? resetReview.current : null;
  const draftReviewOpen = dialog === 'reload';
  const latestReview = draftReviewOpen ? draftReview : null;
  const currentReview = latestReview && editorAccessIsCurrent(latestReview) ? latestReview.decision : null;
  const reviewedLatest = currentReview?.latest;
  const latestReviewStale = Boolean(reviewedLatest && (!transaction.isSuccess || transaction.isPaused ||
    transaction.isPlaceholderData || !sameTransactionEditorSnapshot(reviewedLatest, transaction.data)));
  const confirmationOpen = dialog === 'discard' || draftReviewOpen || resetOpen;
  const activeDialog = confirmationOpen || (!loadError && (dialog !== 'receipt' || canManageReceipts)) ? dialog : null;
  useLayoutEffect(() => {
    const unsubscribe = navigation.addListener('blur', () => saveFeedbackFocus.current?.cancel());
    return () => { unsubscribe(); saveFeedbackFocus.current?.cancel(); };
  }, [access?.revision, id, navigation, sessionScope]);
  useLayoutEffect(() => {
    const intent = saveFeedbackFocus.current;
    if (!intent) return;
    const { request, origin, outcome } = intent;
    const current = () => saveFeedbackFocus.current === intent && isCurrentSession() && editorAccessIsCurrent(request) &&
      request.baseline.transaction.id === id;
    if (!focused || !current() || dialog || picker || splitOpen || leaving) { intent.cancel(); return; }
    if (!outcome || pending || pendingOperation.current) return;
    const frame = requestAnimationFrame(() => {
      if (!current()) { intent.cancel(); return; }
      let target: Text | View | null = null;
      if (outcome.kind === 'saved') {
        if (status && !loadError && !transaction.isPaused && !transaction.isPlaceholderData && !staleSnapshot && !review?.dirty &&
            sameTransactionEditorSnapshot(outcome.snapshot, queryClient.getQueryData(editorKey))) target = bankReturnTarget.current;
      } else if (outcome.kind === 'unconfirmed') {
        if (unconfirmedSave === request) target = outcomeHeading.current;
      } else {
        target = reviewTrigger.current ?? origin;
      }
      intent.cancel();
      if (!target) return;
      if (native) AccessibilityInfo.sendAccessibilityEvent(target, 'focus');
      else focusReturnedControl({ opener: target, fallback: () => null, replaceFocus: origin as unknown as HTMLElement | null }, document);
    });
    return () => cancelAnimationFrame(frame);
  }, [dialog, focused, id, isCurrentSession, leaving, loadError, native, pending, picker, review?.dirty, save.error,
    splitOpen, staleSnapshot, status, transaction.isPaused, transaction.isPlaceholderData, unconfirmedSave]);
  const blocksExit = busy || leaving || Boolean(!loadError && picker) || Boolean(activeDialog && activeDialog !== 'discard');
  const exit = transactionEditorExit({ unsaved: review?.unsaved ?? false, blocked: blocksExit });
  const guarded = (removalOutcome !== null && pending) || (!removeSucceeded && exit !== 'leave');
  const warnBeforeUnload = (removalOutcome !== null && pending) || (!removeSucceeded && (review?.unsaved || busy));
  const savedAccount = baseline && transaction.isSuccess && !transaction.isPlaceholderData && !staleSnapshot &&
    accounts.isSuccess && !accounts.isPlaceholderData ? readableSavedAccount(accounts.data, baseline, session?.user.id) : undefined;
  const accountAccess = { reader: sessionScope, accessRevision: access?.revision ?? 0 };
  const waitingOnAccountMove = hasUncheckedAccountMove();
  const moveOutcomeMessage = moveOutcomeNotice && !waitingOnAccountMove && !staleSnapshot &&
    transaction.isSuccess && !transaction.isPaused && !transaction.isPlaceholderData &&
    candidate?.account_id === moveOutcomeNotice.snapshot.transaction.account_id &&
    candidate?.household_id === moveOutcomeNotice.snapshot.transaction.household_id &&
    sameTransactionEditorSnapshot(moveOutcomeNotice.snapshot, transaction.data) &&
    isCurrentSession() && editorAccessIsCurrent(moveOutcomeNotice) ? moveOutcomeNotice.message : null;
  useLayoutEffect(() => {
    liveMoveReview.current = activeDialog === 'move' && focused ? moveDecision ?? 'choosing' : null;
    return () => {
      liveMoveReview.current = null;
      pendingMoveReview.current?.abort();
    };
  }, [activeDialog, focused, moveDecision, sessionScope, accountAccess.accessRevision, id]);
  const checkingAccountRoute = transaction.isFetching || accounts.isFetching;
  const eligibleAccountRoute = form && savedAccount && online && !transaction.isPaused && !accounts.isPaused && !waitingOnAccountMove &&
    !activeDialog && exit === 'leave' && !removeSucceeded && !unconfirmedSave && !bankIssue && !descriptionIssue &&
    editorAccessIsCurrent(accountAccess) ? { ...accountAccess, baseline: form.baseline } : null;
  const accountRouteReady = !checkingSavedAccount && !checkingAccountRoute ? eligibleAccountRoute : null;
  useLayoutEffect(() => {
    accountRoute.current = eligibleAccountRoute;
    return () => { accountRoute.current = null; };
  }, [eligibleAccountRoute]);
  useLayoutEffect(() => () => { pendingAccountRead.current?.(); }, [accountAccess.accessRevision, id, sessionScope]);
  const { idFor: accountControlId, remember: rememberAccountReturn, restoreAfterUpdate: restoreAccountFocus } = useEvidenceFocus(
    `${session?.user.id ?? ''}:${baseline?.household_id ?? ''}:${id}:${accountAccess.accessRevision}`,
    Boolean((form || loadError) && editorAccessIsCurrent(accountAccess) && !checkingSavedAccount && (!online || !checkingAccountRoute)),
    accountContext, nativeAccountTrigger,
  );

  function hasUncheckedAccountMove() {
    return currentMoveRecovery() !== null;
  }

  function readCheckedMove(check: TransactionMoveRecovery, retry = false) {
    const { accessRevision } = accountAccess;
    if (currentMoveRecovery() !== check || !editorAccessIsCurrent(accountAccess) || !readOnline()) return;
    const existing = moveOutcomeRead.current;
    if (existing?.check === check && existing.accessRevision === accessRevision && (existing.pending || !retry)) {
      return existing.pending;
    }

    const read = { check, accessRevision, pending: null as Promise<void> | null };
    moveOutcomeRead.current = read;
    const stillCurrent = () => moveOutcomeRead.current === read && isCurrentSession() &&
      editorAccessIsCurrent(accountAccess) && readOnline();
    read.pending = (async () => {
      const active = editorSnapshotRead.current;
      if (active?.check !== check || active.accessRevision !== accessRevision || active.signal.aborted) {
        // Even an initial read with no cached transaction may predate the checked result.
        await queryClient.cancelQueries({ queryKey: editorKey, exact: true });
      }
      if (!stillCurrent() || currentMoveRecovery() !== check) return;
      await Promise.all([transaction.refetch({ cancelRefetch: false }), accounts.refetch({ cancelRefetch: false })]);
      if (stillCurrent() && !currentMoveRecovery()) setDialog((open) => open === 'move' ? null : open);
    })().finally(() => { read.pending = null; });
    return read.pending;
  }

  async function checkMovedAccount(checkOutcome = false) {
    const check = currentMoveRecovery();
    if (!check || check.status === 'sending' || check.status === 'checking' || !editorAccessIsCurrent(accountAccess) ||
        !readOnline() || pendingOperation.current || reloadingRef.current || transaction.isFetching ||
        queryClient.getQueryState(editorKey)?.fetchStatus === 'fetching') return;

    if (check.status === 'recovered' || check.status === 'retired') return readCheckedMove(check, checkOutcome);
    const verifyOutcome = checkOutcome && check.status === 'unconfirmed';
    if (verifyOutcome) {
      const checking = { ...check, status: 'checking' } as const;
      if (!moveRecoveryStore?.replace(id, check, checking)) return;
      let outcome;
      try {
        outcome = await withRequestDeadline((signal) => checkManualTransactionMove(client, check.request, signal),
          'Could not check the move.');
      } catch {
        // Restore a distinct snapshot so a pending read cannot settle the
        // request. Keep the original request ID available for another check.
        moveRecoveryStore.replace(id, checking, { ...check });
        return;
      }
      // A recovered write still needs the Activity refresh normally performed
      // by the mutation's success handler. A retirement can keep the old row.
      const status = outcome === 'retired' ? 'retired' : outcome === 'moved' ? 'recovered' : 'unconfirmed';
      const checked = { ...check, status } as const;
      if (!moveRecoveryStore.replace(id, checking, checked)) return;
      if (checked.status !== 'unconfirmed') return readCheckedMove(checked);
    }
    if (!isCurrentSession() || !editorAccessIsCurrent(accountAccess)) return;
    if (verifyOutcome) {
      // A refresh that started during the outcome check cannot settle the
      // recorded result. Cancel that read even if the query has no cached data.
      await queryClient.cancelQueries({ queryKey: editorKey, exact: true });
      if (!isCurrentSession() || !editorAccessIsCurrent(accountAccess)) return;
    }
    // Refresh account labels and availability alongside the transaction before
    // re-enabling an action that depends on both reads.
    await Promise.all([transaction.refetch({ cancelRefetch: false }), checkOutcome && accounts.refetch()]);
    if (!currentMoveRecovery() && isCurrentSession() && editorAccessIsCurrent(accountAccess)) {
      setDialog((open) => open === 'move' ? null : open);
    }
  }

  const moveAccessReady = focused && isCurrentSession() && editorAccessIsCurrent(accountAccess);
  useLayoutEffect(() => () => { moveOutcomeRead.current = null; },
    [accountAccess.accessRevision, id, moveAccessReady, online, sessionScope]);
  useEffect(() => {
    if (moveAccessReady && online && (moveCheck?.status === 'recovered' || moveCheck?.status === 'retired')) {
      // A result can arrive after verification or while another editor is focused.
      void readCheckedMove(moveCheck);
    }
  }, [accountAccess.accessRevision, moveAccessReady, moveCheck, online, transaction.refetch]);

  const reviewedAccountsReady = moveCheck && moveAccessReady && accounts.isSuccess && accounts.isFetchedAfterMount &&
    !accounts.isPaused && !accounts.isPlaceholderData && transaction.isSuccess && !transaction.isPlaceholderData &&
    baseline && baseline.household_id === moveCheck.householdId && !staleSnapshot &&
    moveAccountsMatch(accounts.data, baseline, moveCheck.request.target, session?.user.id);
  const retryMoveReady = moveCheck?.status === 'unconfirmed' && reviewedAccountsReady &&
    online && !pending && !transaction.isPaused && !transaction.isFetching && !accounts.isFetching &&
    !review?.dirty && baseline.updated_at === moveCheck.request.revision;

  function retryMove(check: TransactionMoveRecovery) {
    if (currentMoveRecovery() !== check || !retryMoveReady || !editorAccessIsCurrent(accountAccess) || !readOnline() ||
        pendingOperation.current || reloadingRef.current || splitOpen || liveDraftReview.current || uncheckedSave.current ||
        !form || latestForm.current !== form) return;

    const entry = queryClient.getQueryState<Baseline>(editorKey);
    const accountRows = queryClient.getQueryState(accountQuery.queryKey);
    if (entry?.status !== 'success' || entry.fetchStatus !== 'idle' || accountRows?.status !== 'success' ||
        accountRows.fetchStatus !== 'idle' || !sameTransactionEditorSnapshot(form.baseline, entry.data) ||
        !moveAccountsMatch(queryClient.getQueryData(accountQuery.queryKey), form.baseline.transaction, check.request.target,
          session?.user.id)) return;

    sendMove({ ...check, ...accountAccess, status: 'sending', retrying: true }, check);
  }

  function sendMove(attempt: TransactionMoveRecovery, previous: TransactionMoveRecovery | null) {
    if (!isCurrentSession() || !editorAccessIsCurrent(attempt) || !moveRecoveryStore?.replace(id, previous, attempt)) return;
    pendingOperation.current = true;
    setStatus(null);
    setMoveOutcomeNotice(null);
    move.mutate(attempt);
  }

  function closeMove() {
    if (pendingOperation.current) return;
    liveMoveReview.current = null;
    pendingMoveReview.current?.abort();
    setDialog(null);
    if (hasUncheckedAccountMove()) void checkMovedAccount();
  }

  function canFollowSavedAccount(route: SavedAccountRoute) {
    const current = accountRoute.current;
    return !!current && current.baseline === route.baseline && current.reader === route.reader && current.accessRevision === route.accessRevision &&
      isCurrentSession() && editorAccessIsCurrent(route) && readOnline() && !pendingOperation.current && !reloadingRef.current &&
      !uncheckedSave.current && !hasUncheckedAccountMove();
  }

  function verifiedSavedAccount(snapshot: Baseline) {
    const editorState = queryClient.getQueryState<Baseline>(editorKey);
    const accountState = queryClient.getQueryState(accountQuery.queryKey);
    const saved = editorState?.data;
    if (!saved || editorState?.status !== 'success' || editorState.fetchStatus !== 'idle' || accountState?.status !== 'success' ||
        accountState.fetchStatus !== 'idle' || !sameTransactionEditorSnapshot(snapshot, saved) ||
        saved.transaction.account_id !== snapshot.transaction.account_id || saved.transaction.household_id !== snapshot.transaction.household_id) return;
    return readableSavedAccount(queryClient.getQueryData(accountQuery.queryKey), snapshot.transaction, session?.user.id);
  }

  async function openSavedAccount({ currentTarget: opener }: { currentTarget: unknown }) {
    // A captured press can finish after an unrelated render. It still belongs
    // to the same verified transaction and scope, and only starts one check.
    const route = accountRouteReady;
    if (!route || pendingAccountRead.current || !canFollowSavedAccount(route) || !verifiedSavedAccount(route.baseline)) return;
    const read = new AbortController();
    let canceled = false;
    const cancel = () => { canceled = true; read.abort(); };
    pendingAccountRead.current = cancel;
    setCheckingSavedAccount(true);
    const unsubscribe = navigation.addListener('blur', cancel);
    const currentScope = () => isCurrentSession() && editorAccessIsCurrent(route);
    try {
      // The reviewed snapshot also verifies account visibility on the server.
      // Start a new read even if the cached snapshot was idle and readable.
      const result = await withRequestDeadline(() => transaction.refetch({ cancelRefetch: true }),
        'Could not verify this account.', 15_000, read);
      if (!currentScope()) return;
      const latest = result.isSuccess ? usableSnapshot(result) : undefined;
      if (!latest) {
        setStatus('Could not verify this account. Try again.');
        restoreAccountFocus('saved-account');
        return;
      }
      if (!sameTransactionEditorSnapshot(route.baseline, latest) || latest.transaction.account_id !== route.baseline.transaction.account_id ||
          latest.transaction.household_id !== route.baseline.transaction.household_id) {
        // The editor uses the refreshed query and preserves any unsaved draft.
        restoreAccountFocus('saved-account');
        return;
      }
      if (!canFollowSavedAccount(route)) return;
      const account = verifiedSavedAccount(latest);
      if (!account) {
        setStatus('Could not verify this account. Try again.');
        restoreAccountFocus('saved-account');
        return;
      }
      accountRoute.current = null;
      // Back can finish well before the transaction and accounts have refreshed.
      rememberAccountReturn('saved-account', undefined, currentScope);
      openModal({ pathname: '/account/[id]', params: { id: account.id } }, opener, () => {
        if (!currentScope()) return null;
        if (readOnline() && (queryClient.getQueryState(editorKey)?.fetchStatus === 'fetching' ||
            queryClient.getQueryState(accountQuery.queryKey)?.fetchStatus === 'fetching')) return null;
        return accountRoute.current ? accountTrigger.current ?? accountContext.current : accountContext.current;
      });
    } catch {
      if (!canceled && canFollowSavedAccount(route)) {
        setStatus('Could not verify this account. Try again.');
        restoreAccountFocus('saved-account');
      }
    } finally {
      unsubscribe();
      if (pendingAccountRead.current === cancel) {
        pendingAccountRead.current = null;
        setCheckingSavedAccount(false);
      }
    }
  }

  useFocusEffect(useCallback(() => {
    if (!guarded || Platform.OS !== 'web') return;
    const release = guardEditorHistory(window, editorBrowserEntry, (distance) => {
      if (pendingOperation.current || (reloadingRef.current && !pendingDraftRead.current) ||
          blockedAction.current || blockedTraversal.current !== null) return;
      if (resetOpen || draftReviewOpen) {
        keepEditing();
        return;
      }
      if (exit !== 'confirm') return;
      blockedTraversal.current = distance;
      setDialog('discard');
    }, () => window.location.pathname === pathname);
    const releaseUnload = warnBeforeUnload ? guardWebBeforeUnload(window) : undefined;
    return () => {
      releaseUnload?.();
      release?.();
    };
  }, [guarded, exit, warnBeforeUnload, focus, pathname, resetOpen, draftReviewOpen]));

  useEffect(() => {
    if (Platform.OS !== 'web' || !focused || guarded || confirmedTraversal.current === null) return;
    const distance = confirmedTraversal.current;
    confirmedTraversal.current = null;
    window.history.go(distance);
  }, [focused, guarded]);

  useFocusEffect(useCallback(() => {
    if (Platform.OS !== 'android' || !guarded) return;
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      if (navigation.canGoBack()) return false;
      if (exit === 'confirm') dismiss();
      return true;
    });
    return () => back.remove();
  }, [dismiss, exit, guarded, navigation]));

  const offerDiscard = useCallback((action: NavigationAction) => {
    blockedAction.current = action;
    if (Platform.OS !== 'web') Keyboard.dismiss();
    setDialog('discard');
  }, []);

  usePreventRemove(guarded, ({ data }) => {
    const action = data.action;
    const hasDecision = blockedAction.current !== null || blockedTraversal.current !== null;
    const canDiscard = exit === 'confirm' && !pendingOperation.current && !reloadingRef.current;
    if (!isNativeTabRemoval(action)) {
      if (canDiscard && !hasDecision) offerDiscard(action);
    } else if (nativeTabHandoff.isCurrent(action)) {
      if (hasDecision) nativeTabHandoff.resolve(action, false);
      else if (canDiscard) offerDiscard(action);
      else deferredRemoval.current = action;
    }
  });

  useEffect(() => {
    if (Platform.OS !== 'web' && focused) return nativeTabHandoff.connectGuard(route.key);
  }, [focused, route.key]);

  useEffect(() => {
    const action = deferredRemoval.current;
    if (!focused || exit === 'stay' || !action || pendingOperation.current || reloadingRef.current) return;
    deferredRemoval.current = null;
    if (!nativeTabHandoff.isCurrent(action)) return;
    if (exit === 'confirm') offerDiscard(action);
    else nativeTabHandoff.resolve(action, true);
  }, [exit, focused, offerDiscard]);

  useEffect(() => {
    if (!closeAfterRemoval || !focused || removedExit.current) return;
    removedExit.current = true;
    dismiss();
  }, [closeAfterRemoval, focused, dismiss]);

  function keepEditing() {
    if (leaving || (reloadingRef.current && !pendingDraftRead.current)) return;
    // This only cancels a read. An uncertain write still requires a check.
    const read = pendingDraftRead.current;
    if (read) {
      pendingDraftRead.current = null;
      reloadingRef.current = false;
      setReloading(false);
      read.abort();
      void queryClient.cancelQueries({ queryKey: editorKey, exact: true });
    }
    resetReview.current = null;
    updateDraftReview(null);
    const intended = blockedAction.current;
    if (intended && isNativeTabRemoval(intended)) nativeTabHandoff.resolve(intended, false);
    blockedAction.current = null;
    blockedTraversal.current = null;
    setDialog(null);
  }

  function finishDiscard() {
    const intended = blockedAction.current;
    if (!intended || !navigation.isFocused()) return;
    blockedAction.current = null;
    setDialog(null);
    // Replay the original action, which React Navigation marks as already
    // checked for this route. Other routes still receive their own guards.
    if (isNativeTabRemoval(intended)) nativeTabHandoff.resolve(intended, true);
    else navigation.dispatch(intended);
  }

  function discardChanges() {
    if (pendingOperation.current || reloadingRef.current || busy || closingDiscard.current !== null) return;
    if (Platform.OS === 'web' && blockedTraversal.current !== null && form) {
      confirmedTraversal.current = blockedTraversal.current;
      blockedTraversal.current = null;
      // Reset only after confirmation. The clean render detaches both exit
      // guards before the browser traverses the original history entries.
      initialize(form.baseline);
      return;
    }
    if (!blockedAction.current) return;
    if (Platform.OS === 'ios') {
      closingDiscard.current = discardAttempt;
      setDiscardTransition({ attempt: discardAttempt, closing: true });
    } else finishDiscard();
  }

  function finishDraftReview(request: DraftReview, latest: Baseline, merge?: ReturnType<typeof mergeDraft>) {
    if (!draftReviewIsCurrent(request)) return;
    if (request.check) {
      uncheckedSave.current = null;
      setUnconfirmedSave(null);
    }
    if (merge) {
      initialize(latest, merge.draft, merge.stagedTags);
      setUndo(null);
      setStatus(merge.kept.length ? 'Review your remaining edits before saving.' :
        'Latest saved values loaded. Review them before editing again.');
    } else {
      // A category suggestion depends on other purchases. Its evidence
      // can change even when this transaction's own revision is unchanged.
      const staleSuggestion = rejectedSave.current?.suggestion && request.form.draft.categorySuggestion !== null;
      updateDraftReview(null);
      rejectedSave.current = null;
      setDialog(null);
      if (staleSuggestion) {
        setForm({ baseline: latest, draft: { ...request.form.draft,
          categoryId: latest.transaction.category_id, categorySuggestion: null } });
        setStatus(CATEGORY_SUGGESTION_CHANGED);
      } else {
        setStatus('The saved transaction is unchanged. Review your edits before trying again.');
      }
    }
    setReloadError(false);
    setUpdateBlocked(null);
    save.reset();
    action.reset();
  }

  function draftReviewIsCurrent(request: DraftReview) {
    return liveDraftReview.current === request && request.form === form && request.check === uncheckedSave.current &&
      editorAccessIsCurrent(request);
  }

  async function readDraftReview(request: DraftReview) {
    if (!draftReviewIsCurrent(request) || pendingOperation.current || reloadingRef.current) return;
    const pending = { ...request, decision: undefined };
    updateDraftReview(pending);
    setReloadError(false);
    if (!onlineManager.isOnline()) {
      setReloadError(true);
      return;
    }
    const read = new AbortController();
    pendingDraftRead.current = read;
    reloadingRef.current = true;
    setReloading(true);
    try {
      const latest = usableSnapshot(await withRequestDeadline(() => transaction.refetch(),
        'Could not check this transaction.', 15_000, read));
      if (!draftReviewIsCurrent(pending)) return;
      if (!latest || latest.transaction.id !== pending.form.baseline.transaction.id || latest.transaction.deleted_at) {
        setReloadError(true);
        return;
      }
      if (sameTransactionEditorSnapshot(pending.form.baseline, latest)) {
        finishDraftReview(pending, latest);
        return;
      }
      updateDraftReview({ ...pending, decision: { latest, merge: mergeDraft(pending.form, latest, newTags) } });
    } catch {
      if (draftReviewIsCurrent(pending)) {
        if (read.signal.aborted) void queryClient.cancelQueries({ queryKey: editorKey, exact: true });
        setReloadError(true);
      }
    } finally {
      if (pendingDraftRead.current === read) {
        pendingDraftRead.current = null;
        reloadingRef.current = false;
        setReloading(false);
      }
    }
  }

  function acceptDraftReview(request: DraftReview) {
    if (!draftReviewIsCurrent(request) || pendingOperation.current || reloadingRef.current || !request.decision) return;
    const { latest, merge } = request.decision;
    if (!onlineManager.isOnline() || !transaction.isSuccess || transaction.isFetching || transaction.isPaused ||
        transaction.isPlaceholderData || !sameTransactionEditorSnapshot(latest, queryClient.getQueryData(editorKey))) {
      setReloadError(true);
      return;
    }
    finishDraftReview(request, latest, merge);
  }

  function requestReload() {
    if (pendingOperation.current || reloadingRef.current || liveDraftReview.current || busy) return;
    if ((!review?.unsaved && !uncheckedSave.current) || !form || uncheckedSave.current?.reverse) {
      void reload();
      return;
    }
    const request = { form, check: uncheckedSave.current, reader: sessionScope, accessRevision: access?.revision ?? 0 };
    if (!editorAccessIsCurrent(request) || (request.check && !editorAccessIsCurrent(request.check))) return;
    if (native) Keyboard.dismiss();
    updateDraftReview(request);
    setDialog('reload');
    void readDraftReview(request);
  }

  function requestReset() {
    if (!form || !review?.unsaved || resetReview.current || uncheckedSave.current || busy || pendingOperation.current || reloadingRef.current) return;
    const request = { form, reader: sessionScope, accessRevision: access?.revision ?? 0 };
    if (!editorAccessIsCurrent(request)) return;
    resetReview.current = request;
    setReloadError(false);
    if (native) Keyboard.dismiss();
    setDialog('reset');
  }

  async function resetForm(request: ResetReview) {
    if (resetReview.current !== request || request.form !== form || !editorAccessIsCurrent(request) ||
        uncheckedSave.current || busy || pendingOperation.current || reloadingRef.current) return;
    const saved = queryClient.getQueryData<Baseline>(editorKey);
    if (!saved || !transaction.isSuccess || transaction.isPaused || transaction.isFetching || transaction.isPlaceholderData ||
        !sameTransactionEditorSnapshot(request.form.baseline, saved)) {
      const refreshed = await reload(true, () => resetReview.current === request && editorAccessIsCurrent(request));
      if (!refreshed || !editorAccessIsCurrent(request)) return;
    } else {
      initialize(saved);
      save.reset();
      setUpdateBlocked(null);
    }
    setStatus('Unsaved edits discarded.');
  }

  const confirmation = draftReviewOpen ? (
    <LedgerActionDialog title="Review latest transaction" onClose={keepEditing}>
      <DialogFocusReturn fallback={reviewTrigger} section={bankReturnTarget} />
      {reloading ? <Loading label="Checking the saved transaction" /> : null}
      {!reloading && latestReviewStale ? <ErrorNotice message="The saved transaction changed again. Check the latest values." />
        : !reloading && reloadError ? <ErrorNotice message={online ? 'Could not check the latest transaction. Your edits are still here.' :
          'Reconnect to check the saved transaction. Your edits are still here.'} /> : null}
      {!reloading && !reloadError && !latestReviewStale && currentReview && reviewedLatest ? (
        <>
          <Text className="text-sm font-medium text-ink-900 dark:text-ink-100" numberOfLines={3}>
            {reviewedLatest.transaction.description}
          </Text>
          <Text className="text-sm text-ink-700 dark:text-ink-200">
            {formatMoney(reviewedLatest.transaction.amount_cents, { currency: reviewedLatest.transaction.currency })}
            {' · '}{formatFullDate(reviewedLatest.transaction.date)}
          </Text>
          {currentReview.merge.changed.includes('Memo') ? <Text className="text-sm text-ink-700 dark:text-ink-200" numberOfLines={3}>
            {reviewedLatest.transaction.notes || 'No saved memo'}
          </Text> : null}
          <Text className="text-sm text-ink-700 dark:text-ink-200">
            {currentReview.merge.changed.length ? `Changed in the saved transaction · ${currentReview.merge.changed.join(', ')}` :
              'A newer version of this transaction is saved.'}
          </Text>
          {currentReview.merge.audienceChanged ? <Text className="text-sm font-medium text-ink-900 dark:text-ink-100">
            Account access changed. Check who can see this transaction before entering your edits again.
          </Text> : null}
          {currentReview.merge.kept.length ? <Text className="text-sm text-ink-700 dark:text-ink-200">
            {`Keep your edits to ${currentReview.merge.kept.join(', ')}.`}
          </Text> : null}
          {currentReview.merge.replaced.length ? <Text className="text-sm text-ink-700 dark:text-ink-200">
            {`Use saved values for ${currentReview.merge.replaced.join(', ')}. Re-enter your edits to these fields if needed.`}
          </Text> : null}
          <Button label={currentReview.merge.kept.length ? 'Use latest and keep edits' : 'Use latest saved values'}
            disabled={transaction.isFetching || !latestReview || !editorAccessIsCurrent(latestReview)}
            onPress={() => { if (latestReview) acceptDraftReview(latestReview); }} />
        </>
      ) : null}
      {!reloading && (reloadError || latestReviewStale) && latestReview && editorAccessIsCurrent(latestReview) ?
        <Button label="Check again" onPress={() => void readDraftReview(latestReview)} /> : null}
      <Button label={reloading ? 'Stop checking' : 'Keep draft as is'} variant="secondary" onPress={keepEditing} />
    </LedgerActionDialog>
  ) : confirmationOpen ? (
    <LedgerActionDialog key={discardAttempt} title={resetOpen ? 'Reset transaction form?'
      : unconfirmedSave ? 'Close without checking?' : 'Discard changes?'}
      visible={!leaving} onClose={keepEditing} onDismiss={() => {
        if (leaving && completeDiscardTransition(discardAttempt)) finishDiscard();
      }}>
      <DialogFocusReturn fallback={resetOpen ? bankReturnTarget : undefined} />
      <Text className="text-sm text-ink-600 dark:text-ink-400">
        {resetOpen ? 'Discard your unsaved edits and show the saved values. The transaction will stay open.'
          : unconfirmedSave ? 'Closing clears this draft. If the save reached Mintea, the saved changes will stay.'
            : 'Confirm to discard your unsaved edits.'}
      </Text>
      {resetOpen && reloadError ? <ErrorNotice message="Could not reload the latest transaction. Your edits are still here." /> : null}
      <Button label="Keep editing" variant="secondary" disabled={pending || leaving} onPress={keepEditing} />
      {resetOpen ? <Button label="Discard edits and reset" variant="danger" loading={reloading}
        disabled={pending || !resetRequest || !editorAccessIsCurrent(resetRequest)} onPress={() => { if (resetRequest) void resetForm(resetRequest); }} />
        : <Button label={unconfirmedSave ? 'Close transaction' : 'Discard changes'} variant="danger" disabled={pending || leaving} onPress={discardChanges} />}
    </LedgerActionDialog>
  ) : null;

  const retrySource = moveCheck && reviewedAccountsReady
    ? accounts.data?.find(({ id }) => id === moveCheck.request.target.source_id) : undefined;
  const retryDestination = moveCheck && reviewedAccountsReady
    ? accounts.data?.find(({ id }) => id === moveCheck.request.target.destination_id) : undefined;
  const moveRecovery = moveCheck ? (
    <View role="group" accessibilityLabel="Transaction move" className="min-w-0 gap-3 rounded-2xl border border-ink-200 bg-white p-4 dark:border-ink-700 dark:bg-ink-900">
      <Text accessibilityLiveRegion="polite" aria-live="polite"
        className="text-base font-semibold leading-6 text-ink-950 dark:text-ink-50">
        {moveCheck.status === 'unconfirmed' ? 'We couldn’t confirm the move.'
          : moveCheck.status === 'sending' ? 'Waiting for the move to finish…'
          : moveCheck.status === 'checking' ? 'Checking the saved transaction…'
          : moveCheck.status === 'retired' ? 'This move didn’t go through.'
          : 'Move confirmed.'}
      </Text>
      {retrySource && retryDestination ? (
        <View className="min-w-0 gap-1">
          <Text className="text-sm leading-5 text-ink-700 dark:text-ink-300 web:[overflow-wrap:anywhere]">From {accountChoiceLabel(retrySource, accountQualifiers)}</Text>
          <Text className="text-sm leading-5 text-ink-700 dark:text-ink-300 web:[overflow-wrap:anywhere]">To {accountChoiceLabel(retryDestination, accountQualifiers)}</Text>
        </View>
      ) : null}
      {moveCheck.status !== 'sending' && moveCheck.status !== 'checking' ? (
        <Text className="text-sm leading-5 text-ink-700 dark:text-ink-300">
          {!online ? 'Reconnect to check which account has this transaction.'
            : retryMoveReady ? 'Check where the transaction is saved before you retry. Retrying won’t create a duplicate.'
            : 'Check which account has this transaction before making changes.'}
        </Text>
      ) : null}
      <View className="flex-row flex-wrap gap-2">
        <Button label="Check saved transaction" variant="primary" className="grow" disabled={!online || pending || moveCheck.status === 'sending'}
          loading={transaction.isFetching || moveCheck.status === 'checking'} onPress={() => checkMovedAccount(true)} />
        {moveCheck.status === 'unconfirmed' ? <Button label="Retry move" variant="secondary" className="grow" loading={move.isPending}
          disabled={!retryMoveReady} onPress={() => retryMove(moveCheck)} /> : null}
      </View>
    </View>
  ) : null;
  const unableToOpen = (
    <>
      <ModalHeader title="Transaction" titleRef={accountContext} onClose={() => {
        if (!busy && !pendingOperation.current && !reloadingRef.current) dismiss();
      }} />
      <ErrorNotice message={review?.unsaved ? 'Could not verify this transaction. Your edits are still here.'
        : receiptRequested ? 'Could not open the transaction to check its receipts.'
        : splitRequested ? 'Could not open the original transaction to edit its split.' : 'This transaction could not be opened.'}
        onRetry={busy ? undefined : review?.unsaved ? refreshReviewBaseline : requestReload} />
      {moveRecovery}
      {reloadError && !confirmationOpen ? <ErrorNotice message="Could not reload the latest transaction." /> : null}
    </>
  );
  if (removalOutcome) {
    const title = {
      restored: 'Transaction restored',
      removed: undoRemoval.isPending ? 'Checking Undo…' : undoRemoval.isError ? 'Undo unconfirmed' : 'Transaction removed',
      expired: 'Undo unavailable',
      checking: 'Removal unconfirmed',
      unconfirmed: 'Removal unconfirmed',
      'checking-transfer': 'Transfer removal unconfirmed',
      'transfer-removed': 'Transfer removed',
      'transfer-unconfirmed': 'Transfer removal unconfirmed',
    }[removalOutcome.status];
    const message = {
      restored: 'The original transaction is back in your ledger.',
      removed: 'You can undo the removal here or from Recently removed in Transactions.',
      expired: 'Return to Activity to check whether the transaction is in your ledger.',
      checking: 'Check whether the removal went through.',
      unconfirmed: 'Return to Activity to check whether the transaction is still there.',
      'checking-transfer': 'Check whether both entries were removed.',
      'transfer-removed': 'Both entries were removed from Activity.',
      'transfer-unconfirmed': 'Review the accounts’ activity to check whether the transfer is still there.',
    }[removalOutcome.status];
    return (
      <Screen maxWidth="5xl">
        <ModalHeader title={title} titleRef={outcomeHeading}
          closeDisabled={busy} onClose={dismiss} />
        <View className="gap-3 p-4 sm:p-6">
          <Text className="text-base text-ink-700 dark:text-ink-200" accessibilityLiveRegion="polite">
            {message}
          </Text>
          {undoError ? <ErrorNotice message={undoError} /> : null}
          <View className="flex-row flex-wrap gap-2">
            {removalOutcome.status === 'removed' ? <Button label="Undo removal" loading={undoRemoval.isPending} disabled={busy} onPress={confirmUndo} /> : null}
            {removalOutcome.status === 'checking' || removalOutcome.status === 'checking-transfer'
              ? <Button label="Check removal" loading={action.isPending} disabled={busy} onPress={checkRemoval} /> : null}
            <Button label="Done" variant="secondary" disabled={busy} onPress={dismiss} />
          </View>
        </View>
      </Screen>
    );
  }
  const reloadIssue = unconfirmedSave ? 'We couldn’t confirm this save. Check the saved transaction before editing again.' : bankIssue?.message ?? descriptionIssue;
  if (reloadIssue) return (
    <Screen maxWidth="5xl">
      <ModalHeader title={bankIssue ? 'Check this purchase' : 'Check this transaction'} titleRef={outcomeHeading} onClose={dismiss} closeDisabled={reloading} />
      <View className="gap-3 p-4 sm:p-6">
        <ErrorNotice message={reloadIssue} />
        {!draftReviewOpen && reloadError ? <ErrorNotice message="Could not reload the transaction. Check your connection and try again." /> : null}
        {unconfirmedSave ? <Button ref={reviewTrigger} label="Check saved transaction" loading={reloading} onPress={requestReload} />
          : bankIssue ? <Button label="Reload transaction" loading={reloading}
            onPress={() => { void reload(true, () => editorAccessIsCurrent(bankIssue)); }} />
          : <Button label="Reload transaction" loading={reloading} onPress={requestReload} />}
      </View>
      {confirmation}
    </Screen>
  );
  if (!form || !review || removeSucceeded) {
    if (loadError && !removeSucceeded) return <Screen maxWidth="5xl">{unableToOpen}</Screen>;
    if (!removeSucceeded && transaction.isPaused) return (
      <Screen maxWidth="5xl">
        <ModalHeader title="Transaction" onClose={dismiss} />
        <ErrorNotice message="Reconnect to open this transaction." />
      </Screen>
    );
    if (removeSucceeded) return <Loading label="Closing transaction" />;
    return <Screen maxWidth="5xl">
      <ModalHeader title="Transaction" onClose={dismiss} />
      <Loading label="Opening transaction" />
    </Screen>;
  }

  const { patch, valid, dirty, disposition, lockedAmount, lockedDate, amountValid, dateValid,
    signedAmount, canAutomate, labelsChanged, hasAutomationAction, reviewCategory } = review;
  const current = form.baseline.transaction;
  const original = form.baseline.context;
  const draft = form.draft;
  const record = current;
  const bankImport = Boolean(current.plaid_transaction_id && !current.parent_id && !current.plaid_split_adjustment);
  const savedBankOverrides = [
    current.amount_overridden ? 'Amount' : null,
    current.date_overridden ? 'Date' : null,
    current.merchant_overridden ? 'Merchant' : null,
    current.category_overridden ? 'Category' : null,
  ].filter(Boolean);
  const bankDescription = current.original_description !== draft.description ? current.original_description : null;
  const bankHelpDisabled = blocksExit || Boolean(activeDialog) || !focused;
  const pairedRecord = paired.data?.id === record.transfer_pair_id ? paired.data : undefined;
  const categoryById = new Map((categories.data ?? []).map((entry) => [entry.id, entry]));
  const visibleCategoryId = suggestionNeedsReview ? current.category_id : draft.categoryId;
  const unclassifiedTransferHint = record.source_transfer && !record.transfer_pair_id && !record.is_hidden &&
    !record.is_pending && !record.deleted_at && !record.has_splits && !record.parent_id && !staleSnapshot &&
    (!record.category_id || categoryById.get(record.category_id)?.system_key === 'uncategorized');
  const editingCategoryImpact = !record.transfer_pair_id && !record.has_splits
    ? categoryImpactContext([{ amount_cents: signedAmount, currency: record.currency }], BUDGET_CURRENCY) : undefined;
  const reviewedGroup = categoryTree.isSuccess && !categoryTree.isPaused && !categoryTree.isPlaceholderData
    ? categoryTree.data?.find(({ categories }) => categories.some(({ id }) => id === visibleCategoryId)) : undefined;
  const reviewedCategory = reviewedGroup?.categories.find(({ id }) => id === visibleCategoryId);
  const categoryNote = editingCategoryImpact && !draft.refund && reviewedGroup && reviewedCategory
    ? categoryImpact(reviewedCategory, reviewedGroup.type, editingCategoryImpact) : null;
  const refundCategories = reviewingRefund ? categoryTree.data?.flatMap(({ type, categories }) =>
    type === 'expense' ? categories.filter(({ system_key }) => system_key !== 'uncategorized') : []) : undefined;
  const refundCategory = draft.refund ? refundCategories?.find(({ id }) => id === draft.categoryId) : undefined;
  const refundAmount = refundAvailable || draft.refund ? formatMoney(current.amount_cents, { currency: current.currency }) : '';
  const refundDetailsMatch = amountValid && signedAmount === current.amount_cents && draft.date === current.date && !draft.hidden;
  const canChooseRefund = refundAvailable && refundDetailsMatch && !busy &&
    (draft.refund || draft.categoryId === current.category_id);
  const refundNeedsReview = draft.refund && (!refundAvailable || !refundDetailsMatch || !refundCategory ||
    !categoryTree.isSuccess || categoryTree.isPaused || categoryTree.isPlaceholderData || categoryTree.isFetching);
  const allTags = [...(tags.data ?? []), ...newTags];
  const selectedTags = allTags.filter((tag) => draft.tags.includes(tag.id));
  const tagLabel = draft.tags.length !== selectedTags.length
    ? tags.isLoading ? 'Loading tags…' : 'Some tags are unavailable'
    : selectedTags.length ? selectedTags.map((tag) => tag.name).join(', ') : 'Add tags';
  const merchantLabel = draft.merchantName || merchants.data?.find((merchant) => merchant.id === draft.merchantId)?.name
    || (draft.merchantId ? 'Saved merchant' : 'No merchant');
  // A specialized bank restore can return a legacy context. Its refetch
  // must verify the account audience before another edit or an Undo.
  const stale = !form.baseline.context.audience_stamp ||
    Boolean(rejectedSave.current && editorScopeIsCurrent(rejectedSave.current));
  const staleAction = (action.error as (Error & { code?: string }) | null)?.code === '40001';

  function submit(allowUnlink = false) {
    if (pendingOperation.current || reloadingRef.current || splitOpen || refundNeedsReview) return;
    if (!dirty || !valid || !form || disposition === 'unavailable') {
      if (!dateValid || !amountValid || !draft.description.trim() || reviewCategory) setSection('details');
      setInvalidAttempts((attempts) => attempts + 1);
      return;
    }
    if (acceptedCategory && !suggestionIsCurrent(acceptedCategory, form)) return;
    if (!canCommit(form.baseline)) return;
    if (disposition === 'confirm-unlink' && !allowUnlink) {
      setDialog('unlink');
      return;
    }
    saveWithFeedback({ baseline: form.baseline, patch, allowUnlink, reader: sessionScope, accessRevision: access?.revision ?? 0 }, saveTrigger.current);
  }

  const account = accounts.data?.find((entry) => entry.id === record.account_id);
  const accountName = account ? accountChoiceLabel(account, accountQualifiers) : undefined;
  const ruleCategoryGroup = record.category_id && categoryTree.isSuccess && !categoryTree.isPaused && !categoryTree.isPlaceholderData
    ? categoryTree.data?.find(({ categories }) => categories.some(({ id }) => id === record.category_id)) : undefined;
  const manualRule = isProviderTransfer(record) ? null : manualAccountRuleSource(record, account, session?.user.id, ruleCategoryGroup?.type);
  const manualRuleReady = profile.isSuccess && !profile.isPaused && !profile.isFetching && !profile.isPlaceholderData &&
    profile.data?.id === session?.user.id && profile.data?.household_id === record.household_id &&
    accounts.isSuccess && !accounts.isPaused && !accounts.isFetching && !accounts.isPlaceholderData &&
    transaction.isSuccess && !transaction.isPaused && !transaction.isFetching && !transaction.isPlaceholderData &&
    (!record.category_id || !categoryTree.isFetching) && focused && online && !busy && !dirty && !stale && !staleSnapshot && !activeDialog && !picker;
  function canReviewManualRule() {
    if (!form || !account || !manualRuleReady || !isCurrentSession() || !editorAccessIsCurrent(accountAccess) || latestForm.current !== form) return false;
    const verified = queryClient.getQueryState<AccountRow[]>(accountQuery.queryKey);
    return verified?.status === 'success' && verified.fetchStatus === 'idle' && !verified.isInvalidated &&
      Boolean(verified.data?.some((candidate) => candidate.id === account.id && candidate.updated_at === account.updated_at)) &&
      canCommit(form.baseline);
  }
  // The allocation read already requires a visible parent in the same account.
  // The original editor independently checks its own snapshot and split revisions.
  const splitParentId = session && account && account.household_id === record.household_id && !account.deleted_at &&
    !account.merged_into_account_id && (account.owner_user_id === session.user.id || account.visibility === 'family')
    ? record.parent_id : null;
  const canOpenSplitParent = !blocksExit && !staleSnapshot && online && transaction.isSuccess && !transaction.isPaused &&
    !transaction.isFetching && !transaction.isPlaceholderData && accounts.isSuccess && !accounts.isFetching &&
    !accounts.isPaused && !accounts.isPlaceholderData;
  function openDescriptionReview() {
    if (!descriptionReady || !descriptionAccount || !form || dialog || !canCommit(form.baseline)) return;
    const request = { baseline: form.baseline, accountRevision: descriptionAccount.updated_at, accessRevision: access?.revision ?? 0,
      reader: sessionScope, attempt: randomUUID(), draft: '' };
    if (!editorAccessIsCurrent(request)) return;
    replaceDescription.reset();
    setDescriptionReview(request);
    setDialog('replace-description');
  }
  function closeDescriptionReview() {
    if (pendingOperation.current || liveDescriptionReview.current !== descriptionReview) return;
    if (descriptionUnconfirmed) setDescriptionIssue('We couldn’t confirm the replacement. Reload to see the saved description.');
    liveDescriptionReview.current = null;
    replaceDescription.reset();
    setDescriptionReview(null);
    setDialog(null);
  }
  function changeReplacementDescription(text: string) {
    if (!descriptionReview || liveDescriptionReview.current !== descriptionReview || !editorAccessIsCurrent(descriptionReview) ||
        descriptionReview.decision || pendingOperation.current) return;
    setDescriptionReview({ ...descriptionReview, draft: text });
  }
  const replacementLength = Array.from(descriptionReview?.draft.trim() ?? '').length;
  const replacementValid = replacementLength > 0 && replacementLength <= REPLACEMENT_DESCRIPTION_LIMIT;
  function reviewReplacement() {
    if (!descriptionReview || liveDescriptionReview.current !== descriptionReview || !editorAccessIsCurrent(descriptionReview) ||
        !descriptionScope || !replacementValid || !form || !canCommit(form.baseline)) return;
    Keyboard.dismiss();
    liveDescriptionReview.current = null;
    setDescriptionReview({ ...descriptionReview, decision: { review: descriptionScope, description: descriptionReview.draft.trim() } });
  }
  function confirmDescriptionReplacement() {
    if (!descriptionReview?.decision || liveDescriptionReview.current !== descriptionReview || !editorAccessIsCurrent(descriptionReview) ||
        pendingOperation.current || descriptionNeedsReview || !onlineManager.isOnline()) return;
    if (!descriptionUnconfirmed && (!descriptionCurrent || !form || !canCommit(form.baseline))) return;
    pendingOperation.current = true;
    setUndo(null);
    setStatus(null);
    const { reader, accessRevision, attempt, decision } = descriptionReview;
    replaceDescription.mutate({ reader, accessRevision, attempt, decision });
  }
  const replacementScope = descriptionReview?.decision?.review ?? descriptionScope;
  const currentLeg = current.amount_cents < 0 ? 'Money out' : 'Money in';
  const otherLeg = current.amount_cents < 0 ? 'Money in' : 'Money out';
  const visibilityLabel = (visibility: 'private' | 'shared') => visibility === 'shared' ? 'Shared with Family' : 'Private account';
  function compareWithBank(field: PlaidRestoreField) {
    if (bankHelpDisabled || !restoreReady || !form || !restoreAccount || !canCommit(form.baseline)) return;
    if (!(field === 'amount' ? current.amount_overridden : current.date_overridden)) return;
    const request = { reader: sessionScope, accessRevision: access?.revision ?? 0 };
    if (!editorAccessIsCurrent(request)) return;
    Keyboard.dismiss();
    setBankRequest({ ...request, field, baseline: form.baseline, accountRevision: restoreAccount.updated_at, attempt: randomUUID() });
    setDialog('bank');
  }
  function cancelBankReview() {
    if (pendingOperation.current) return;
    latestBankReview.current = null;
    setBankRequest(null);
    setDialog(null);
  }
  function confirmBankReview() {
    if (!bankRequest || !editorAccessIsCurrent(bankRequest) || !reviewedBank || latestBankReview.current !== reviewedBank ||
        !form || !canCommit(form.baseline)) return;
    latestBankReview.current = null;
    pendingOperation.current = true;
    setUndo(null);
    setStatus(null);
    restore.mutate({ reader: bankRequest.reader, accessRevision: bankRequest.accessRevision, preview: reviewedBank });
  }
  const mayMove = account?.is_manual && account.visibility === 'private' && account.owner_user_id === session?.user.id
    && !account.is_hidden && account.type !== 'real_estate' && account.type !== 'investment'
    && !current.is_pending && !current.is_hidden && !current.plaid_transaction_id
    && !current.parent_id && !current.has_splits && !current.transfer_pair_id;
  const moveReviewReady = moveTargets.isSuccess && !moveTargets.isPaused && !moveTargets.isFetching && !moveTargets.isPlaceholderData &&
    accounts.isSuccess && !accounts.isPaused && !accounts.isFetching && !accounts.isPlaceholderData;
  const availableMoveTargets = moveReviewReady
    ? (moveTargets.data ?? []).flatMap((target) => {
      const destination = accounts.data?.find((entry) => entry.id === target.destination_id);
      return destination && moveAccountsMatch(accounts.data, current, target, session?.user.id)
        ? [{ target, label: accountChoiceLabel(destination, accountQualifiers) }] : [];
    }) : [];
  const moveReadFailed = moveTargets.isError || accounts.isError;
  const moveListChanged = moveReviewReady && availableMoveTargets.length !== moveTargets.data.length;
  function moveSelectionStatus(target: MoveTarget, phase: MoveReviewPhase) {
    const preview = queryClient.getQueryState<MoveTarget[]>(movePreviewKey);
    const accountRows = queryClient.getQueryState<AccountRow[]>(accountQuery.queryKey);
    if (preview?.status !== 'success' || preview.fetchStatus !== 'idle' ||
        accountRows?.status !== 'success' || accountRows.fetchStatus !== 'idle') return 'unavailable';
    return preview.data?.some((choice) => matchesMoveTarget(choice, target, phase)) &&
      moveAccountsMatch(accountRows.data, current, target, session?.user.id) ? 'ready' : 'stale';
  }

  async function prepareMove(target: MoveTarget, label: string) {
    if (liveMoveReview.current !== 'choosing' || pendingMoveReview.current || !form || latestForm.current !== form ||
        !accountName || !moveReviewReady || staleSnapshot || dirty || !isCurrentSession() ||
        !editorAccessIsCurrent(accountAccess) || moveSelectionStatus(target, 'choosing') !== 'ready' || !canCommit(form.baseline)) return;
    const controller = new AbortController();
    pendingMoveReview.current = controller;
    setPreparingMove(true);
    setMovePreparationError(null);
    const unsubscribe = navigation.addListener('blur', () => controller.abort());
    const stillChoosing = () => pendingMoveReview.current === controller && liveMoveReview.current === 'choosing' &&
      isCurrentSession() && editorAccessIsCurrent(accountAccess) && !hasUncheckedAccountMove();
    try {
      // Only an explicit choice may replace an earlier authorization. Never
      // issue one during preview, a background refresh or an uncertain retry.
      const request = await withRequestDeadline(
        (signal) => prepareManualTransactionMove(client, { id, revision: current.updated_at, target }, signal),
        'Could not check this move.', 15_000, controller);
      if (!stillChoosing()) return;
      const selection = moveSelectionStatus(request.target, 'prepared');
      if (latestForm.current !== form || !canCommit(form.baseline) || selection === 'stale') {
        setMovePreparationError('stale');
        return;
      }
      // Keep the issued authorization while the account or preview read settles.
      // Confirmation checks both reads again before sending the move.
      const decision = { ...accountAccess, source: accountName, destination: label, request };
      liveMoveReview.current = decision;
      setMoveDecision(decision);
    } catch (error) {
      if (stillChoosing()) {
        const code = (error as { code?: string } | null)?.code;
        setMovePreparationError(['40001', '42501', '22023'].includes(code ?? '') ? 'stale' : 'failed');
      }
    } finally {
      unsubscribe();
      if (pendingMoveReview.current === controller) {
        pendingMoveReview.current = null;
        setPreparingMove(false);
      }
    }
  }
  function refreshMoveOptions() {
    if (pendingOperation.current || reloadingRef.current || !navigation.isFocused()) return;
    setMovePreparationError(null);
    void accounts.refetch();
    void moveTargets.refetch();
  }
  function recheckMove() {
    refreshMoveOptions();
    requestReload();
  }
  const moveErrorCode = (move.error as (Error & { code?: string }) | null)?.code;
  const moveNeedsReview = Boolean(staleSnapshot || (moveDecision && !editorScopeIsCurrent(moveDecision)) ||
    ['40001', '42501', '22023'].includes(moveErrorCode ?? '') ||
    (moveDecision && moveReviewReady && (moveDecision.source !== accountName ||
      !availableMoveTargets.some(({ target, label }) => label === moveDecision.destination
        && matchesMoveTarget(target, moveDecision.request.target, 'prepared')))));
  const pairedAccount = accounts.data?.find((entry) => entry.id === pairedRecord?.account_id);
  const pairMatchesBaseline = original.manually_recorded_pair && original.counterpart_updated_at && !staleSnapshot &&
    transaction.isSuccess && !transaction.isPaused && !transaction.isFetching &&
    paired.isSuccess && !paired.isPaused && !paired.isFetching && !paired.isPlaceholderData &&
    pairedRecord?.updated_at === original.counterpart_updated_at && pairedRecord.transfer_pair_id === current.id &&
    pairedRecord.household_id === current.household_id && pairedRecord.currency === current.currency &&
    Number.isSafeInteger(current.amount_cents) && current.amount_cents !== 0 && pairedRecord.amount_cents === -current.amount_cents;
  const transferAccounts = pairMatchesBaseline && session && account && pairedAccount && account.id !== pairedAccount.id &&
    profile.isSuccess && !profile.isPaused && !profile.isPlaceholderData &&
    profile.data?.id === session.user.id && profile.data.household_id === current.household_id &&
    accounts.isSuccess && !accounts.isPaused && !accounts.isFetching && !accounts.isPlaceholderData &&
    [account, pairedAccount].every((entry) => entry.owner_user_id === session.user.id &&
      entry.household_id === current.household_id && !entry.is_hidden && !entry.deleted_at && !entry.merged_into_account_id)
    ? (current.amount_cents < 0 ? [account, pairedAccount] : [pairedAccount, account])
      .map((entry) => accountChoiceLabel(entry, accountQualifiers))
    : null;
  const offerTransferRemoval = original.manually_recorded_pair && account && pairedAccount &&
    [account, pairedAccount].every((entry) => entry.is_manual && entry.type !== 'real_estate' &&
      !entry.plaid_item_id && !entry.plaid_account_id && !entry.merged_at);
  const viewAccountLabel = current.transfer_pair_id && current.amount_cents !== 0
    ? current.amount_cents < 0 ? 'View sending account' : 'View receiving account'
    : 'View account';
  const transferPreview = transferRemoval.data;
  const outgoing = current.amount_cents < 0 ? current : pairedRecord;
  const incoming = current.amount_cents < 0 ? pairedRecord : current;
  const [sourceAccount, destinationAccount] = current.amount_cents < 0 ? [account, pairedAccount] : [pairedAccount, account];
  const reviewedTransfer = transferAccounts && outgoing && incoming && sourceAccount && destinationAccount &&
    transferRemoval.isSuccess && !transferRemoval.isPaused && !transferRemoval.isFetching && transferPreview &&
    transferPreview.source_id === outgoing.id && transferPreview.source_revision === outgoing.updated_at &&
    transferPreview.source_account_id === sourceAccount.id && transferPreview.source_account_revision === sourceAccount.updated_at &&
    transferPreview.destination_id === incoming.id && transferPreview.destination_revision === incoming.updated_at &&
    transferPreview.destination_account_id === destinationAccount.id &&
    transferPreview.destination_account_revision === destinationAccount.updated_at ? transferPreview : null;
  function refreshTransferReview() {
    if (busy || dirty || pendingOperation.current || !navigation.isFocused()) return;
    setDialog(null);
    void Promise.all([reload(), accounts.refetch(), paired.refetch()]);
  }
  const reviewedRemoval = !staleSnapshot && !staleAction && removal.isSuccess && !removal.isPaused && !removal.isFetching
    ? removal.data : undefined;
  const correctionSummary = dialog === 'move' || dialog === 'remove' ? (
    <View className="gap-1 rounded-xl bg-ink-50 px-3 py-3 dark:bg-ink-800">
      {dialog === 'remove' && current.parent_id ? <Text className="text-xs text-ink-600 dark:text-ink-300">Selected allocation</Text> : null}
      <Text className="text-base font-semibold text-ink-950 dark:text-ink-50 web:[overflow-wrap:anywhere]">{current.description}</Text>
      <View className="flex-row flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <TransactionAmount cents={current.amount_cents} currency={current.currency} size="lg" />
        <Text className="text-sm text-ink-600 dark:text-ink-300">{formatFullDate(current.date)}</Text>
      </View>
      {dialog === 'remove' && accountName ? (
        <Text className="text-sm text-ink-700 dark:text-ink-200 web:[overflow-wrap:anywhere]">{accountName}</Text>
      ) : null}
    </View>
  ) : null;

  function revealSplitEditor() {
    const reveal = splitReveal.current;
    const headingRef = reveal === 'receipt' ? receiptItemsHeading : splitHeading;
    const heading = headingRef.current;
    if (!reveal || !heading) return;
    // React Native Web exposes the content through this getter.
    const content = Platform.OS === 'web' ? scroll.current?.getInnerViewNode() as View | undefined : scrollContent.current;
    const target = splitEditor.current;
    if (!content || !target) return;
    splitReveal.current = null;
    target.measureLayout(content, (_x, y) => {
      if (splitEditor.current === target && headingRef.current === heading && navigation.isFocused()) {
        scroll.current?.scrollTo({ y, animated: latestMotionAllowed.current });
        // WebKit's automatic focus scroll can cancel the editor reveal.
        if (Platform.OS === 'web') (heading as unknown as HTMLElement).focus({ preventScroll: true });
        else AccessibilityInfo.sendAccessibilityEvent(heading, 'focus');
      }
    });
  }

  const detailsCardClass = compactForm ? 'gap-[12px] p-[12px]' : `gap-4 p-4 ${isLarge ? 'min-w-0 flex-1' : ''}`;
  const receiptButtonSpacing = '!px-[12px] !py-[6px] web:!min-h-[44px]';
  const editor = (
    <>
      <TransactionFormHeader title="Edit transaction" subtitle={record.is_pending ? 'Pending activity' : 'Posted activity'}
        label={save.isPending ? 'Saving…' : reloading ? 'Reloading…' : 'Save'} disabled={!dirty || staleSnapshot || stale || refundNeedsReview || suggestionNeedsReview || waitingOnAccountMove}
        busy={pending} locked={splitOpen} onClose={() => { if (!busy && !pendingOperation.current && !reloadingRef.current) dismiss(); }}
        onSave={() => submit()} saveRef={saveTrigger} shortcutEnabled={!picker && !activeDialog && !splitOpen} />
      <ScrollView ref={scroll} innerViewRef={scrollContent as RefObject<View>} keyboardShouldPersistTaps="handled"
        onTouchStart={native ? () => saveFeedbackFocus.current?.cancel() : undefined}
        automaticallyAdjustKeyboardInsets={Platform.OS === 'ios'}
        keyboardDismissMode={formKeyboardDismissMode(Platform.OS)}
        contentContainerStyle={Platform.OS === 'ios' ? { paddingBottom: Math.max(64, insets.bottom + 24) } : undefined}
        contentContainerClassName={`pb-16 ${compactForm ? 'gap-[12px] px-[16px] pt-[12px]' : 'gap-4 px-4 py-5 sm:px-6'}`}>
        {attempted && !valid ? <Text accessibilityRole="alert" className="text-sm text-red-700 dark:text-red-300">
          {patch.rule?.action === 'enable' && !hasAutomationAction ? 'Choose a merchant or category to enable automation.' : 'Review the highlighted fields before saving.'}
        </Text> : null}
        {disposition === 'unavailable' && dirty ? <ErrorNotice message="The linked transaction must be available to save this change." /> : null}
        {dialog !== 'move' ? moveRecovery : null}
        {dialog !== 'move' && moveOutcomeMessage ? (
          <Text role="status" accessibilityLiveRegion="polite" aria-live="polite"
            className="px-1 text-sm font-medium text-ink-800 dark:text-ink-200">
            {moveOutcomeMessage}
          </Text>
        ) : null}
        <View className={`min-w-0 gap-1 overflow-hidden rounded-[22px] bg-[#0A4937] dark:bg-[#104734] ${compactForm
          ? 'px-[16px] py-[12px]' : 'px-5 py-4 sm:px-6 sm:py-5'}`}>
          <LeafContours />
          <Text ref={accountContext} tabIndex={native ? undefined : -1} numberOfLines={compactForm ? undefined : 2}
            className="text-sm font-medium text-mint-100 web:[overflow-wrap:anywhere]">
            {transferAccounts ? '' : `${accountName ?? 'Transaction'} · `}{formatFullDate(dateValid ? draft.date : current.date)}
          </Text>
          <TransactionAmount cents={signedAmount} currency={current.currency} size="hero" onGreen />
          {transferAccounts ? (
            <>
              <Text className="text-sm font-medium text-mint-100 web:[overflow-wrap:anywhere]">From {transferAccounts[0]}</Text>
              <Text className="text-sm font-medium text-mint-100 web:[overflow-wrap:anywhere]">To {transferAccounts[1]}</Text>
            </>
          ) : current.transfer_pair_id ? <Text className="text-sm font-medium text-mint-100">Linked transfer</Text> : null}
          {savedAccount ? (
            <Pressable ref={accountTrigger} nativeID={accountControlId('saved-account')} accessibilityRole="button"
              accessibilityLabel={`${viewAccountLabel}, ${accountName ?? savedAccount.name}`}
              accessibilityState={{ disabled: !accountRouteReady, busy: checkingSavedAccount }} disabled={!accountRouteReady}
              onPress={openSavedAccount}
              className="min-h-[44px] android:min-h-[48px] max-w-full self-start flex-row items-center gap-[6px] rounded-full bg-white/10 px-[14px] py-[5px] hover:bg-white/20 active:bg-white/25 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-200">
              <Text className="min-w-0 shrink text-sm font-semibold text-white web:!leading-[1.25] web:[overflow-wrap:anywhere]">
                {checkingSavedAccount ? 'Checking account…' : viewAccountLabel}
              </Text>
              <Ionicons aria-hidden accessible={false} name="chevron-forward" size={16} color="white" />
            </Pressable>
          ) : null}
        </View>

        {account?.visibility === 'family' && session && record.needs_review && !record.parent_id &&
            !record.is_hidden && !record.transfer_pair_id ? (
          <FamilyReviewAssignment key={record.id} client={client} transactionId={record.id}
            readerId={session.user.id} disabled={busy || dirty || staleSnapshot} onChanged={refreshReviewBaseline} />
        ) : null}
        <View className={`flex-row flex-wrap items-center justify-between ${compactForm ? 'gap-[8px]' : 'gap-2'}`}>
          <SegmentedControl options={SECTIONS} value={section} compact={compactForm} columns={compactForm ? sectionColumns : undefined}
            onChange={(next) => {
              if (next === 'details') splitReveal.current = null;
              setSection(next);
            }} disabled={splitOpen} className={compactForm ? 'w-full min-w-0'
              : splitParentId ? 'w-full sm:w-auto sm:min-w-[176px]' : 'min-w-[176px] max-w-full'} />
          <View className={splitParentId
            ? `w-full min-w-0 max-w-full flex-row flex-wrap ${compactForm ? 'gap-[8px]' : 'gap-2 sm:w-auto'}`
            : 'min-w-0 max-w-full flex-row flex-wrap gap-2'}>
            {splitParentId ? <Button ref={splitParentTrigger} label="Open split editor" variant="secondary" disabled={!canOpenSplitParent}
              className={compactForm ? `w-full ${receiptButtonSpacing}` : 'basis-[11rem] grow sm:basis-auto sm:grow-0'}
              onPress={(event) => {
                if (!canOpenSplitParent || !readOnline() || pendingOperation.current || reloadingRef.current ||
                    !editorAccessIsCurrent({ reader: sessionScope, accessRevision: access?.revision ?? 0 }) ||
                    !sameTransactionEditorSnapshot(form.baseline, queryClient.getQueryData(editorKey))) return;
                openModal({ pathname: '/transaction/[id]', params: { id: splitParentId, focus: 'split' } },
                  event.currentTarget, () => splitParentTrigger.current);
              }} /> : null}
            {canManageReceipts ? <Button ref={receiptsTrigger} label="Receipts" variant="secondary"
              className={compactForm ? receiptButtonSpacing : undefined}
              disabled={busy} onPress={() => { setAddReceiptOnOpen(false); setDialog('receipt'); }} /> : receiptParentId ? (
                <Button ref={originalReceiptsTrigger} label="View receipts" accessibilityLabel="View receipts on original transaction"
                  variant="secondary" className={compactForm ? `w-full ${receiptButtonSpacing}` : 'basis-[8.5rem] grow sm:basis-auto sm:grow-0'}
                  disabled={busy || !receiptScopeReady || staleSnapshot}
                  onPress={(event) => {
                    if (pendingOperation.current || reloadingRef.current || !navigation.isFocused()) return;
                    openModal({ pathname: '/transaction/[id]', params: { id: receiptParentId, focus: 'receipt' } },
                      event.currentTarget, () => originalReceiptsTrigger.current);
                  }} />
              ) : null}
            {review.unsaved ? <Button label="Reset form" variant="ghost" disabled={busy} onPress={requestReset} /> : null}
          </View>
        </View>
        {receiptRequested && accounts.isPaused ? <ErrorNotice message="Reconnect to check receipt access." />
          : receiptRequested && accounts.isError ? (
            <ErrorNotice message="Could not check receipt access." onRetry={() => { void accounts.refetch(); }} />
          ) : null}
        {status ? <Text ref={bankReturnTarget} tabIndex={-1} accessibilityLiveRegion="polite" className="text-sm font-medium text-mint-800 dark:text-mint-300">{status}</Text> : null}
        {staleSnapshot || stale ? <View className="items-start gap-2">
          <ErrorNotice message="The transaction or its related records changed. Review the latest details to continue." />
          <Button ref={reviewTrigger} label="Review latest changes" variant="secondary" disabled={busy} onPress={requestReload} />
        </View> : null}
        {updateBlocked && !staleSnapshot && !stale ? <ErrorNotice message={updateBlocked} /> : null}
        {save.error && (save.error as Error & { code?: string }).code !== '40001' ? <ErrorNotice message={save.error.message} /> : null}
        {categories.isError ? <ErrorNotice message="Could not load category names." onRetry={() => void categories.refetch()} /> : null}
        {tags.isError ? <ErrorNotice message="Could not load tag names." onRetry={() => void tags.refetch()} /> : null}
        {action.error && dialog !== 'remove' && dialog !== 'unlink-match' ? (
          <ErrorNotice message={action.error.message} onRetry={staleAction && !busy ? requestReload : undefined} />
        ) : null}
        {undo && !dirty && !staleSnapshot && !stale ? <View className="self-start"><Button ref={undoTrigger} label="Undo last save" variant="secondary" disabled={busy}
          onPress={() => { if (canCommit(undo.baseline)) saveWithFeedback(undo, undoTrigger.current); }} /></View> : null}
        {section === 'details' && (canChooseRefund || draft.refund) ? (
          <Card className="items-start gap-2 p-4">
            <Text accessibilityLiveRegion="polite" className="text-sm leading-5 text-ink-700 dark:text-ink-200">
              {draft.refund ? refundNeedsReview
                ? !refundDetailsMatch ? 'Cancel the refund category before changing the amount, date, or visibility.'
                  : 'Review the refund category before saving.'
                : `Save to apply ${refundAmount} as a credit to ${refundCategory?.name} spending on ${formatFullDate(current.date)}.`
                : 'Returned money reduces spending in the original purchase category.'}
            </Text>
            <View className="flex-row flex-wrap gap-2">
              <Button ref={refundTrigger} label={draft.refund ? 'Change refund category' : 'Categorize as refund'} variant="secondary"
                disabled={!canChooseRefund} onPress={() => {
                  if (!canChooseRefund) return;
                  if (reviewingRefund || receiptTextReader.available) void categoryTree.refetch({ cancelRefetch: false });
                  setPicker('refund');
                }} />
              {draft.refund ? <Button label="Cancel refund" variant="ghost" disabled={busy} onPress={() => {
                change({ categoryId: current.category_id, categorySuggestion: null, refund: false });
                requestAnimationFrame(() => {
                  const target = refundTrigger.current ?? categoryTrigger.current;
                  if (!target || !navigation.isFocused()) return;
                  if (Platform.OS === 'web') target.focus();
                  else AccessibilityInfo.sendAccessibilityEvent(target, 'focus');
                });
              }} /> : null}
            </View>
          </Card>
        ) : null}

        {section === 'details' ? (
          <View className={isLarge ? 'flex-row items-start gap-4' : 'gap-4'}>
            <Card className={detailsCardClass}>
              <Text accessibilityRole="header" aria-level={2} className="text-base font-semibold text-ink-900 dark:text-ink-50">Details</Text>
              <Field label="Description" value={draft.description} compact={compactForm} onChangeText={(value) => change({ description: value })}
                editable={!busy} maxLength={500} error={attempted && !draft.description.trim() ? 'Enter a description.' : undefined} />
              {bankImport ? (
                <View className="gap-2 rounded-xl bg-ink-50 p-3 dark:bg-ink-950">
                  <Text ref={status ? undefined : bankReturnTarget} tabIndex={-1} accessibilityRole="header" aria-level={3} className="text-sm font-semibold text-ink-900 dark:text-ink-100">Bank import</Text>
                  {savedBankOverrides.length ? (
                    <Text className="text-sm text-ink-700 dark:text-ink-300">
                      Saved values kept during bank sync · {savedBankOverrides.join(', ')}
                    </Text>
                  ) : null}
                  {bankDescription ? (
                    <Text className="text-sm text-ink-700 dark:text-ink-300 web:[overflow-wrap:anywhere]">Bank description · {bankDescription}</Text>
                  ) : null}
                  {eligiblePurchase ? (
                    <>
                      {dirty ? <Text className="text-sm text-ink-600 dark:text-ink-300">Save or reset your edits to compare bank values.</Text> : null}
                      <View className="flex-row flex-wrap gap-2">
                        {current.amount_overridden ? <Button ref={bankAmountTrigger} label="Review bank amount" variant="secondary"
                          disabled={bankHelpDisabled || !restoreReady} onPress={() => compareWithBank('amount')} /> : null}
                        {current.date_overridden ? <Button ref={bankDateTrigger} label="Review bank date" variant="secondary"
                          disabled={bankHelpDisabled || !restoreReady} onPress={() => compareWithBank('date')} /> : null}
                      </View>
                    </>
                  ) : null}
                  <View className="flex-row flex-wrap gap-1">
                    {bankDescription ? (
                      <Button label="Use bank description" variant="ghost" disabled={busy}
                        onPress={() => change({ description: bankDescription })} />
                    ) : null}
                    <Button ref={wrongChargeHelpTrigger} label="Help with a wrong charge" variant="ghost" disabled={bankHelpDisabled}
                      onPress={(event) => {
                        if (bankHelpDisabled || pendingOperation.current || reloadingRef.current || !navigation.isFocused()) return;
                        openModal({ pathname: '/help', params: { topic: 'wrong-charge' } },
                          event.currentTarget, () => wrongChargeHelpTrigger.current);
                      }} />
                  </View>
                </View>
              ) : null}
              {!lockedAmount ? (
                <>
                  {original.manually_recorded_pair ? null : <SegmentedControl options={DIRECTIONS} value={draft.direction}
                    columns={compactForm ? 1 : undefined} compact={compactForm}
                    onChange={(direction) => change({ direction })} />}
                  <Field label={'Amount (' + current.currency + ')'} value={draft.amount} compact={compactForm} onChangeText={(value) => change({ amount: value })}
                    editable={!busy} inputMode="decimal" keyboardType="decimal-pad" maxLength={24}
                    error={!amountValid && (attempted || draft.amount.length > 0) ? 'Enter a positive amount with up to two decimal places.' : undefined} />
                </>
              ) : (
                <Text className="text-sm text-ink-600 dark:text-ink-400">
                  {current.parent_id ? 'The split editor controls this allocation.' : current.has_splits
                    ? 'Remove the split before changing the original amount.' : 'The matching transaction must be visible to edit either amount.'}
                </Text>
              )}
              {lockedDate ? (
                <Text className="text-sm text-ink-600 dark:text-ink-400">
                  {current.parent_id ? 'This date comes from the original transaction.' : 'The matching transaction must be visible to change the date.'}
                </Text>
              ) : <BillDateInput label="Transaction date" value={draft.date} compact={compactForm} onChange={(date) => change({ date })}
                  today={profile.data ? reportingDate : undefined} min={current.date >= '1900-01-01' ? '1900-01-01' : undefined}
                  editable={!busy}
                  error={!dateValid && (attempted || draft.date.length >= 10) ? 'Enter a valid calendar date.' : undefined} />}
              {original.manually_recorded_pair ? <Text className="text-sm text-ink-600 dark:text-ink-400">Amount and date changes apply to both sides of this manual transfer.</Text> : null}
              {!lockedAmount && current.plaid_transaction_id ? <Text className="text-xs text-ink-600 dark:text-ink-400">Amount and date edits apply to activity and reports in Mintea.</Text> : null}
              <Field label="Memo" value={draft.notes} compact={compactForm} onChangeText={(value) => change({ notes: value })}
                editable={!busy} maxLength={4000} placeholder="Add a note" multiline />
            </Card>

            <Card className={detailsCardClass}>
              <Text accessibilityRole="header" aria-level={2} className="text-base font-semibold text-ink-900 dark:text-ink-50">Organize</Text>
              <EditorChoice label="Merchant" value={merchantLabel} compact={compactForm} onPress={() => setPicker('merchant')} disabled={busy} />
              {draft.merchantId || draft.merchantName ? (
                <View className="flex-row flex-wrap gap-1">
                  <Button label="Clear merchant" variant="ghost" disabled={busy}
                    onPress={() => change({ merchantId: null, merchantName: '' })} />
                  {record.merchant_id && !dirty ? <Button label="View merchant activity" variant="ghost" disabled={busy || staleSnapshot}
                    onPress={() => {
                      if (!record.merchant_id || pendingOperation.current) return;
                      router.dismissTo({ pathname: '/(tabs)/transactions', params: {
                        accountId: record.account_id, merchantId: record.merchant_id, resetFilters: '1',
                        ...(record.is_hidden ? { visibility: 'hidden' } : {}),
                      } });
                    }} /> : null}
                </View>
              ) : null}
              <EditorChoice label="Category" value={transactionCategoryLabel(visibleCategoryId, categoryById.get(visibleCategoryId ?? '')?.name, categories.isLoading)}
                compact={compactForm} onPress={() => setPicker('category')} buttonRef={categoryTrigger} disabled={busy} />
              {unclassifiedTransferHint ? (
                <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
                  The import marked this entry as a transfer. Reports count it as income or spending. If it is a transfer, choose a transfer category for this entry, or use Match transfer in Actions when a match is available.
                </Text>
              ) : null}
              {categoryNote ? <Text accessibilityLiveRegion="polite" className="text-sm leading-5 text-ink-600 dark:text-ink-300">{categoryNote}</Text> : null}
              {suggestion && suggestionAccountRevision && !dirty ? (
                <View className="gap-1 rounded-xl bg-ink-50 px-3 py-2 dark:bg-ink-800">
                  <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">Suggested category · {suggestion.category_name}</Text>
                  <Text className="text-sm text-ink-600 dark:text-ink-400">
                    You chose this category for {suggestion.correction_count} matching purchases on this account in the past 120 days.
                  </Text>
                  <View className="self-start">
                    <Button label="Use suggested category" variant="secondary" disabled={busy}
                      onPress={() => {
                        const choice = { ...suggestionAccess, evidence: suggestion, accountRevision: suggestionAccountRevision };
                        if (!suggestionIsCurrent(choice, form)) return;
                        const origin = native ? null : document.activeElement as HTMLElement | null;
                        change({ categoryId: suggestion.category_id, categorySuggestion: choice });
                        requestAnimationFrame(() => {
                          const target = categoryTrigger.current;
                          if (!target || !isCurrentSession() || !editorAccessIsCurrent(choice) ||
                              latestForm.current?.draft.categorySuggestion !== choice) return;
                          if (native) AccessibilityInfo.sendAccessibilityEvent(target, 'focus');
                          else focusReturnedControl({ opener: target, fallback: () => null, replaceFocus: origin }, document);
                        });
                      }} />
                  </View>
                </View>
              ) : null}
              {suggestionNeedsReview && !pending ? <Text accessibilityLiveRegion="polite" className="text-sm text-ink-600 dark:text-ink-400">
                {checkingSuggestion ? 'Checking the suggested category…' : CATEGORY_SUGGESTION_CHANGED}
              </Text> : null}
              {reviewCategory ? <ErrorNotice message="Choose the category again after changing the transaction details." /> : null}
              {visibleCategoryId ? <View className="self-start"><Button label="Clear category" variant="ghost" disabled={busy}
                onPress={() => change({ categoryId: null, categorySuggestion: null, refund: false })} /></View> : null}
              <EditorChoice label="Tags" value={tagLabel} compact={compactForm}
                onPress={() => setPicker('tags')} disabled={busy}>
                {selectedTags.length && selectedTags.length === draft.tags.length ? <TagList tags={selectedTags} size="base" /> : null}
              </EditorChoice>
              {manualRule && account && accountName ? <ManualAccountRuleAction key={`${record.id}:${record.updated_at}`}
                source={manualRule} accountName={accountName} accountRevision={account.updated_at}
                merchant={merchants.isSuccess && !merchants.isPaused && !merchants.isFetching && !merchants.isPlaceholderData
                  ? merchants.data?.find(({ id }) => id === record.merchant_id)?.name : undefined}
                category={ruleCategoryGroup?.categories.find(({ id }) => id === record.category_id)?.name}
                tags={tags.isSuccess && !tags.isPaused && !tags.isFetching && !tags.isPlaceholderData ? tags.data ?? [] : []}
                disabled={!manualRuleReady} hasUnsavedEdits={review.unsaved} canContinue={canReviewManualRule} /> : null}
              {account?.visibility === 'family' && session && !record.is_hidden && !record.transfer_pair_id ? (
                <FamilyTransactionAttribution key={record.id} client={client} transactionId={record.id} readerId={session.user.id}
                  direction={record.amount_cents < 0 ? 'out' : record.amount_cents > 0 ? 'in' : null} disabled={busy || dirty || staleSnapshot} />
              ) : null}
            </Card>
          </View>
        ) : (
          <View className={isLarge ? 'flex-row items-start gap-4' : 'gap-4'}>
            <View className={isLarge ? 'min-w-0 flex-1 gap-4' : 'gap-4'}>
              <Card className="overflow-hidden">
                <SettingRow label="Needs review" description="Keep this transaction in your review queue."
                  right={<Switch accessibilityLabel="Needs review" value={draft.needsReview} disabled={busy}
                    onValueChange={(needsReview) => change({ needsReview })} trackColor={{ true: colors.accent }} />} />
                <Divider />
                <SettingRow label="Hide from reports" description="Exclude this activity from totals, cash flow, and budgets."
                  right={<Switch accessibilityLabel="Hide from reports" value={draft.hidden}
                    disabled={busy || Boolean(current.transfer_pair_id && !original.counterpart_updated_at)}
                    onValueChange={(hidden) => change({ hidden })} trackColor={{ true: colors.accent }} />} />
              </Card>
              {dirty ? <Text className="text-xs text-ink-600 dark:text-ink-400">Save or reset your edits to use these actions.</Text> : null}
              <View className="flex-row flex-wrap gap-2 self-start">
                {offerDescriptionReplacement ? <Button ref={descriptionTrigger} label="Replace stored description" variant="secondary"
                  disabled={busy || dirty || !descriptionReady} onPress={openDescriptionReview} /> : null}
                {mayMove ? <Button label="Move to another account" variant="secondary" disabled={busy || dirty || staleSnapshot || waitingOnAccountMove}
                  onPress={() => {
                    if (hasUncheckedAccountMove()) return;
                    move.reset();
                    setMoveDecision(null);
                    setMovePreparationError(null);
                    setUpdateBlocked(null);
                    void accounts.refetch();
                    setDialog('move');
                  }} /> : null}
                <Button label={offerTransferRemoval ? 'Remove transfer' : record.parent_id ? 'Remove original transaction' : 'Remove transaction'} variant="danger"
                  disabled={busy || dirty || staleSnapshot || (original.manually_recorded_pair && !transferAccounts)} onPress={() => {
                  action.reset();
                  setUpdateBlocked(null);
                  setRemovalAttempt((previous) => previous + 1);
                  setDialog(offerTransferRemoval ? 'remove-transfer' : 'remove');
                }} />
              </View>
            </View>
            <View className={isLarge ? 'min-w-0 flex-1' : ''}>
              {canAutomate && !account?.is_hidden ? <>
                <TransactionAutomationCard matchDescription={current.original_description ?? current.description}
                  accountName={accountName}
                  enabled={draft.automation} existingRule={Boolean(original.rule_id)} loading={busy}
                  hasAction={hasAutomationAction || (original.rule_enabled && !draft.updateRule)}
                  onToggle={(automation) => change({ automation })} />
                <View className="mb-4 self-start">
                  <Button label={original.rule_id ? 'Manage saved rule' : 'Set up a rule'} variant="secondary" disabled={busy || dirty} onPress={() =>
                    router.push({ pathname: '/rules', params: { tagSource: current.id } })} />
                </View>
                {draft.automation && original.rule_enabled && labelsChanged ? (
                  <Card className="mb-4">
                    <SettingRow label="Update the saved rule" description="Apply these merchant and category choices to future exact matches."
                      right={<Switch accessibilityLabel="Update the saved automation rule" value={draft.updateRule} disabled={busy}
                        onValueChange={(updateRule) => change({ updateRule })} />} />
                  </Card>
                ) : null}
              </> : null}

              <TransferMatchPanel transaction={record} pairedTransaction={pairedRecord}
                pairedAccountName={pairedAccount ? accountChoiceLabel(pairedAccount, accountQualifiers) : undefined}
                accountQualifiers={accountQualifiers}
                candidates={candidates.data?.filter((entry) => entry.source_updated_at === record.updated_at) ?? []}
                loading={pairedId ? paired.isFetching : candidates.isFetching}
                error={candidates.error?.message ?? (paired.isError ? 'The linked transaction is unavailable.' : null)}
                disabled={busy || dirty || staleSnapshot || Boolean(pairedId &&
                  (!pairedRecord || pairedRecord.updated_at !== original.counterpart_updated_at || paired.isFetching || paired.isError))}
                matchingId={action.isPending ? action.variables?.counterpartId : null}
                unlinking={action.isPending && action.variables?.kind === 'unlink'}
                onOpenPair={pairedRecord ? () => {
                  if (dirty || busy || staleSnapshot || !navigation.isFocused() || pendingOperation.current ||
                      pairedRecord.updated_at !== original.counterpart_updated_at || pairedRecord.transfer_pair_id !== current.id) return;
                  replaceModal({ pathname: '/transaction/[id]', params: { id: pairedRecord.id } });
                } : undefined}
                onMatch={(entry) => mutateAction({
                  kind: 'match',
                  counterpartId: entry.id,
                  rows: [{ id: record.id, updated_at: entry.source_updated_at }, { id: entry.id, updated_at: entry.updated_at }],
                })}
                onUnlink={() => {
                  if (!pairedRecord || pairedRecord.updated_at !== original.counterpart_updated_at) return;
                  action.reset();
                  setUnlinkReview({ kind: 'unlink', rows: [
                    { id: record.id, updated_at: record.updated_at },
                    { id: pairedRecord.id, updated_at: pairedRecord.updated_at },
                  ] });
                  setDialog('unlink-match');
                }} />

              {record.parent_id === null ? <View ref={splitEditor} collapsable={false} onLayout={revealSplitEditor}>
                <TransactionSplitEditor parent={candidate ?? record} categoryById={categoryById}
                  headingRef={splitHeading} receiptHeadingRef={receiptItemsHeading} onHeadingLayout={revealSplitEditor}
                  onOpenReceipt={() => { splitReveal.current = 'receipt'; }}
                  receiptVisibility={account?.visibility} disabled={pending || dirty || staleSnapshot || waitingOnAccountMove}
                  receiptScanScope={receiptScanScope} receiptSeed={receiptSeed} onReceiptSeedConsumed={clearReceiptSeed}
                  onChanged={() => void reload()} onActiveChange={setSplitOpen} />
              </View> : null}
            </View>
          </View>
        )}
      </ScrollView>

      {activeDialog === 'receipt' ? (
        <>
          <DialogFocusReturn fallback={receiptsTrigger} />
          <TransactionReceipt key={record.id} transactionId={record.id} initiallyAdding={addReceiptOnOpen}
            canAttach={receiptEligible}
            canEnterReceiptItems={Boolean(canEnterReceiptItems && receiptCategoriesReady && focused && !splitOpen)}
            scanCategoryStatus={scanCategoryStatus}
            scanTarget={receiptScanScope && focused && !splitOpen ? {
              key: receiptScanScope, currency: record.currency, postedCents: record.amount_cents,
              onApply: (items) => {
                if (pendingOperation.current || reloadingRef.current || !navigation.isFocused()) return;
                splitReveal.current = 'receipt';
                setReceiptSeed({ scope: receiptScanScope, items });
                setSection('actions');
                setAddReceiptOnOpen(false);
                setDialog(null);
              },
            } : undefined}
            onClose={() => {
              setAddReceiptOnOpen(false);
              setDialog(null);
              if (native) requestAnimationFrame(() => {
                const trigger = receiptsTrigger.current;
                if (trigger && navigation.isFocused()) AccessibilityInfo.sendAccessibilityEvent(trigger, 'focus');
              });
            }} />
        </>
      ) : null}
      {dialog === 'bank' && bankRequest && focused && bankRequestIsCurrent ? (
        <LedgerActionDialog form title={bankRequest.field === 'date' ? 'Review bank date' : 'Review bank amount'}
          onClose={cancelBankReview} dismissOnBackdrop={!pending}>
          <DialogFocusReturn fallback={bankRequest.field === 'amount' ? bankAmountTrigger : bankDateTrigger} section={bankReturnTarget} />
          <ScrollView className="min-h-0 shrink" keyboardShouldPersistTaps="handled" contentContainerClassName="gap-2 p-4">
            {restore.isPending ? <Loading label="Restoring bank details…" />
              : bankReadsPaused || bankPreview.isPaused ? <ErrorNotice message="Reconnect to review bank details." />
              : bankReadsFailed ? <ErrorNotice message="Could not check this account or category." onRetry={() => {
                if (accounts.isError) void accounts.refetch();
                if (checkRestoreCategory && categoryTree.isError) void categoryTree.refetch();
              }} />
              : staleSnapshot || !eligiblePurchase || dirty || bankRequest.accountRevision !== restoreAccount?.updated_at
                ? <ErrorNotice message="The transaction or account changed. Close this review and check the latest details." />
                : bankPreview.isError ? <ErrorNotice message="Could not verify the latest bank details."
                    onRetry={reviewingBank ? () => void bankPreview.refetch() : undefined} />
                : !reviewingBank || bankPreview.isFetching || bankPreview.isPending
                  ? <Loading label="Checking the latest bank details…" />
                  : reviewedBank && accountName ? (
                    <>
                      <BankRestoreSummary preview={reviewedBank} accountName={accountName} />
                      {updateBlocked ? <ErrorNotice message={updateBlocked} /> : null}
                      <Button label={reviewedBank.field === 'date' ? 'Restore bank date' : 'Restore bank amount'}
                        onPress={confirmBankReview} />
                    </>
                  ) : (
                    <Text accessibilityLiveRegion="polite" className="text-sm leading-5 text-ink-700 dark:text-ink-300">
                      No verified bank {bankRequest.field} is available for this purchase. Your saved value is unchanged.
                    </Text>
                  )}
            <Button label="Cancel" variant="secondary" disabled={pending} onPress={cancelBankReview} />
          </ScrollView>
        </LedgerActionDialog>
      ) : null}
      {descriptionOpen && descriptionReview ? (
        <LedgerActionDialog form title={isConfirmingDescription ? 'Confirm description replacement' : 'Replace stored description'}
          titleRef={descriptionHeading} onClose={closeDescriptionReview} dismissOnBackdrop={!pending}>
          <DialogFocusReturn fallback={descriptionTrigger} section={bankReturnTarget} />
          <ScrollView key={isConfirmingDescription ? 'confirm' : 'entry'} className="min-h-0 shrink"
            keyboardShouldPersistTaps="handled" keyboardDismissMode={formKeyboardDismissMode(Platform.OS)} contentContainerClassName="gap-3 p-4">
            {replaceDescription.isPending ? <Loading label="Replacing description…" />
              : descriptionUnconfirmed ? (
                <>
                  <ErrorNotice message="We couldn’t confirm the replacement. Check its result before trying a different description." />
                  {!online || transaction.isPaused ? <Text className="text-sm text-ink-700 dark:text-ink-300">Reconnect to check the replacement.</Text> : null}
                  <DialogEntryControl><Button label="Check replacement" disabled={!online || transaction.isPaused} onPress={confirmDescriptionReplacement} /></DialogEntryControl>
                </>
              ) : !online || transaction.isPaused || accounts.isPaused || descriptionPreview.isPaused ? (
                <ErrorNotice message="Reconnect to review the stored description." />
              ) : transaction.isFetching || accounts.isFetching || descriptionPreview.isFetching || descriptionPreview.isPending && descriptionCurrent ? (
                <Loading label="Checking which descriptions can be replaced…" />
              ) : descriptionNeedsReview || !descriptionCurrent ? (
                <ErrorNotice message="The transaction or account changed. Reload it and review the replacement again." onRetry={() => {
                  closeDescriptionReview();
                  requestReload();
                }} />
              ) : descriptionPreview.isError ? (
                <ErrorNotice message="Could not verify which descriptions can be replaced." onRetry={() => void descriptionPreview.refetch()} />
              ) : replacementScope ? (
                <>
                  <Text className="text-sm leading-5 text-ink-700 dark:text-ink-300">
                    Regular edits change the displayed description and keep the original. This replaces both stored versions{replacementScope.scope === 'transfer' ? ' on both sides of the transfer.' : ' for this transaction.'}
                  </Text>
                  <View className="gap-1 rounded-xl bg-ink-50 p-3 dark:bg-ink-800">
                    {replacementScope.scope === 'transfer' && replacementScope.counterpart_visibility ? (
                      <>
                        <Text className="text-sm text-ink-700 dark:text-ink-300">{currentLeg} · {visibilityLabel(replacementScope.current_visibility)}</Text>
                        <Text className="text-sm text-ink-700 dark:text-ink-300">{otherLeg} · {visibilityLabel(replacementScope.counterpart_visibility)}</Text>
                      </>
                    ) : <Text className="text-sm text-ink-700 dark:text-ink-300">{visibilityLabel(replacementScope.current_visibility)}</Text>}
                  </View>
                  <Text className="text-sm leading-5 text-ink-600 dark:text-ink-400">
                    Mintea offers no Undo for this change. Notes, receipts, other fields, and previously downloaded copies may still contain the old text. Historical backups can also retain it.
                  </Text>
                  {descriptionReview.decision ? (
                    <>
                      <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">Replacement description</Text>
                      <Text className="text-sm text-ink-700 dark:text-ink-300 web:[overflow-wrap:anywhere]">{descriptionReview.decision.description}</Text>
                      <DialogEntryControl><Button label="Replace description" variant="danger" disabled={busy} onPress={confirmDescriptionReplacement} /></DialogEntryControl>
                      <Button label="Edit replacement" variant="secondary" disabled={busy} onPress={() => {
                        if (liveDescriptionReview.current === descriptionReview && editorAccessIsCurrent(descriptionReview)) {
                          liveDescriptionReview.current = null;
                          setDescriptionReview({ ...descriptionReview, decision: undefined });
                        }
                      }} />
                    </>
                  ) : (
                    <>
                      <DialogEntryControl><Field label="Replacement description" value={descriptionReview.draft} onChangeText={changeReplacementDescription}
                        maxLength={REPLACEMENT_DESCRIPTION_LIMIT * 2} returnKeyType="next" submitBehavior="submit" onSubmitEditing={reviewReplacement}
                        error={replacementLength > REPLACEMENT_DESCRIPTION_LIMIT ? `Use ${REPLACEMENT_DESCRIPTION_LIMIT} characters or fewer.` : undefined} /></DialogEntryControl>
                      <Button label="Review replacement" disabled={!replacementValid || busy} onPress={reviewReplacement} />
                    </>
                  )}
                </>
              ) : (
                <ErrorNotice message="Replacement is available for eligible manually recorded entries you own. Split entries and imported entries are ineligible. For a transfer, you must own both accounts and both entries must still be linked." />
              )}
            {updateBlocked ? <ErrorNotice message={updateBlocked} /> : null}
            <Button label={descriptionUnconfirmed ? 'Close review' : 'Cancel'} variant="ghost" disabled={pending} onPress={closeDescriptionReview} />
          </ScrollView>
        </LedgerActionDialog>
      ) : null}
      {dialog === 'unlink' ? (
        <LedgerActionDialog title="Unlink the matching transfer?" onClose={() => setDialog(null)}>
          <DialogFocusReturn />
          <Text className="text-sm text-ink-600 dark:text-ink-400">This edit separates the entries. You can match them again if the amounts and dates still qualify.</Text>
          {staleSnapshot ? <ErrorNotice message="The transaction changed. Close this review to check the latest details." /> : null}
          {updateBlocked && !staleSnapshot ? <ErrorNotice message={updateBlocked} /> : null}
          <Button label="Save and unlink" disabled={staleSnapshot} onPress={() => submit(true)} />
          <Button label="Keep match" variant="ghost" onPress={() => setDialog(null)} />
        </LedgerActionDialog>
      ) : null}
      {dialog === 'move' ? (
        <LedgerActionDialog title={moveCheck ? 'Check this move' : moveDecision ? 'Move this transaction?' : 'Choose where to move this transaction'}
          contentKey={moveCheck ? 'recovery' : moveDecision ? 'review' : 'accounts'} onClose={closeMove}>
          <DialogFocusReturn />
          {correctionSummary}
          {moveRecovery ?? (moveDecision ? (
            <>
              <Text className="text-sm text-ink-700 dark:text-ink-300">From {moveDecision.source}</Text>
              <Text className="text-sm text-ink-700 dark:text-ink-300">To {moveDecision.destination}</Text>
              <Text className="text-sm text-ink-600 dark:text-ink-400">Tags and receipts move with this transaction. Account balances stay the same.</Text>
              {!moveNeedsReview ? <Text className="text-xs text-ink-600 dark:text-ink-400">This review expires 10 minutes after you choose an account.</Text> : null}
              {moveNeedsReview ? <ErrorNotice message="The review expired or the details changed. Review the move again."
                onRetry={recheckMove} /> : moveTargets.isPaused || accounts.isPaused
                ? <ErrorNotice message="Reconnect to confirm this move." />
                : moveReadFailed ? <ErrorNotice message="Could not check eligible accounts." onRetry={refreshMoveOptions} />
                : !moveReviewReady ? <Loading label="Checking account details…" />
                : move.error ? <ErrorNotice message="Could not confirm the move. Try again to check its result." /> : null}
              {updateBlocked && !moveNeedsReview ? <ErrorNotice message={updateBlocked} /> : null}
              <Button label={move.error && !moveNeedsReview ? 'Retry move' : 'Move transaction'} loading={move.isPending}
                disabled={dirty || moveNeedsReview || !moveReviewReady} onPress={() => {
                  if (liveMoveReview.current !== moveDecision || !isCurrentSession() || !editorAccessIsCurrent(moveDecision) ||
                      moveNeedsReview || dirty || !moveReviewReady || !form || latestForm.current !== form ||
                      moveSelectionStatus(moveDecision.request.target, 'prepared') !== 'ready' || !canCommit(form.baseline)) return;
                  sendMove({ request: moveDecision.request, reader: sessionScope, accessRevision: access?.revision ?? 0,
                    householdId: current.household_id, status: 'sending', retrying: false }, null);
                }} />
              <Button label="Choose another account" variant="secondary" disabled={busy} onPress={() => {
                if (liveMoveReview.current !== moveDecision || hasUncheckedAccountMove() || pendingOperation.current) return;
                liveMoveReview.current = null;
                move.reset();
                setMoveDecision(null);
                refreshMoveOptions();
              }} />
            </>
          ) : (
            <>
              {accountName ? <Text className="text-sm text-ink-700 dark:text-ink-300">From {accountName}</Text> : null}
              {preparingMove ? <Loading label="Checking this move…" />
                : movePreparationError === 'stale' ? <ErrorNotice message="The transaction or accounts changed. Review the move again." onRetry={recheckMove} />
                : movePreparationError === 'failed' ? <ErrorNotice message="Could not check this move. Refresh the accounts and try again." onRetry={refreshMoveOptions} />
                : moveTargets.isPaused || accounts.isPaused ? <ErrorNotice message="Reconnect to check where this transaction can move." />
                : moveReadFailed ? <ErrorNotice message="Could not check eligible accounts." onRetry={refreshMoveOptions} />
                : !moveReviewReady ? <Loading label="Checking eligible accounts…" />
                : staleSnapshot ? <ErrorNotice message="This transaction changed. Review it again." onRetry={recheckMove} />
                : moveListChanged ? <ErrorNotice message="The account list changed. Refresh the choices." onRetry={refreshMoveOptions} />
                : availableMoveTargets.length === 0 ? <Text className="text-sm text-ink-600 dark:text-ink-400">
                  No eligible destination is available. Moves require a private manual account in the same currency without a matching entry.
                </Text> : availableMoveTargets.map(({ target, label }) => (
                  <LedgerActionChoice key={target.destination_id} label={label} disabled={busy || staleSnapshot || dirty}
                    onPress={() => prepareMove(target, label)} />
                ))}
            </>
          ))}
          <Button label={moveCheck ? 'Close move review' : 'Cancel move'} variant="ghost" disabled={busy} onPress={closeMove} />
        </LedgerActionDialog>
      ) : null}
      {dialog === 'remove-transfer' ? (
        <LedgerActionDialog title="Remove both transfer entries?" onClose={() => { if (!pendingOperation.current) setDialog(null); }}>
          <DialogFocusReturn />
          {transferAccounts ? <View className="gap-1 rounded-xl bg-ink-50 px-3 py-3 dark:bg-ink-800">
            <Text className="font-semibold text-ink-900 dark:text-ink-100">{current.description}</Text>
            <Text className="text-sm text-ink-700 dark:text-ink-300">
              {formatMoney(Math.abs(current.amount_cents), { currency: current.currency })} · {formatFullDate(current.date)}
            </Text>
            <Text className="text-sm text-ink-700 dark:text-ink-300">From {transferAccounts[0]}</Text>
            <Text className="text-sm text-ink-700 dark:text-ink-300">To {transferAccounts[1]}</Text>
          </View> : null}
          <Text className="text-sm text-ink-600 dark:text-ink-400">
            Both entries will disappear from Activity and statement comparisons. Account balances are recorded separately. You can’t undo this removal. Mintea keeps a record of both entries.
            {account?.visibility === 'family' || pairedAccount?.visibility === 'family'
              ? ' This affects everyone who can see either account.' : ''}
            {account?.type === 'credit' || pairedAccount?.type === 'credit'
              ? ' A card statement matched to this payment may show it as due again.' : ''}
          </Text>
          {transferRemoval.isPaused ? <ErrorNotice message="Reconnect to review both transfer entries." />
            : transferRemoval.isError ? <ErrorNotice message={transferRemoval.error.message} onRetry={() => void transferRemoval.refetch()} />
              : transferRemoval.isFetching || transferRemoval.isPending ? <Loading label="Checking both transfer entries…" />
                : !reviewedTransfer ? <ErrorNotice message="This transfer changed or is unavailable. Review the latest details."
                  onRetry={refreshTransferReview} /> : reviewedTransfer.blocked_reason ? (
                  <ErrorNotice message={reviewedTransfer.blocked_reason === 'receipt'
                    ? 'A transfer entry has a receipt. Remove the attachment from that entry before removing the transfer.'
                    : 'This transfer is used by other activity. Review that link before removing the transfer.'} />
                ) : null}
          {updateBlocked ? <ErrorNotice message={updateBlocked} /> : null}
          {action.error ? <ErrorNotice message={action.error.message} onRetry={staleAction ? refreshTransferReview : undefined} /> : null}
          <Button label="Remove transfer" variant="danger" loading={action.isPending}
            disabled={busy || dirty || !reviewedTransfer || Boolean(reviewedTransfer.blocked_reason) || Boolean(action.error)} onPress={() => {
              if (busy || dirty || !reviewedTransfer || reviewedTransfer.blocked_reason || action.error) return;
              mutateAction({ kind: 'remove-transfer', transferRemoval: {
                reviewRevision: reviewedTransfer.review_revision, requestId: randomUUID(),
              } });
            }} />
          <Button label="Cancel removal" variant="ghost" disabled={busy} onPress={() => setDialog(null)} />
        </LedgerActionDialog>
      ) : null}
      {dialog === 'remove' ? (
        <LedgerActionDialog title={record.parent_id ? 'Remove the original transaction?' : 'Remove this transaction?'} onClose={() => { if (!pendingOperation.current) setDialog(null); }}>
          <DialogFocusReturn />
          {correctionSummary}
          {staleSnapshot ? <ErrorNotice message="This transaction changed. Review it again before removing it." onRetry={requestReload} /> : null}
          <Text className="text-sm text-ink-600 dark:text-ink-400">
            {reviewedRemoval?.splitParts
              ? `This removes the original transaction and its ${reviewedRemoval.splitParts} split parts from lists and reports.`
              : record.parent_id ? 'This removes the original transaction and all of its split parts from lists and reports.'
                : 'This transaction will disappear from lists and reports.'}
            {' Transaction details can remain stored in Mintea after removal.'}
            {account?.visibility === 'family' ? ' This affects everyone who can see this account.' : ''}
            {reviewedRemoval?.linked ? ' Its matching transaction will stay in the ledger and become unlinked.' : ''}
          </Text>
          {reviewedRemoval ? <Text accessibilityLiveRegion="polite" className="text-sm font-medium text-ink-800 dark:text-ink-200">
            {reviewedRemoval.undoAccountRevision
              ? 'You can undo your most recent removal for up to 10 minutes, including from Transactions.'
              : 'You can’t undo this removal.'}
          </Text> : null}
          {(removal.isPending || removal.isFetching) && !removal.isPaused ? <Text role="status" accessibilityLiveRegion="polite" className="text-sm text-ink-600 dark:text-ink-400">Checking related entries…</Text> : null}
          {removal.isError ? <ErrorNotice message="Could not review the transaction and its related entries." onRetry={requestReload} /> : null}
          {removal.isPaused ? <ErrorNotice message="Reconnect to review the transaction before removing it." /> : null}
          {updateBlocked ? <ErrorNotice message={updateBlocked} /> : null}
          {action.error ? <ErrorNotice message={action.error.message} onRetry={staleAction ? requestReload : undefined} /> : null}
          <Button label={record.parent_id ? 'Remove original transaction' : 'Remove transaction'} variant="danger" loading={action.isPending}
            disabled={busy || dirty || !reviewedRemoval} onPress={() => {
              if (busy || dirty || !reviewedRemoval) return;
              const { rows, undoAccountRevision } = reviewedRemoval;
              const activityScope = session ? { viewerId: session.user.id, householdId: current.household_id,
                revision: access?.revision ?? 0, sessionScope } : null;
              mutateAction({ kind: 'remove', rows, ...(activityScope ? { activityScope } : {}), ...(undoAccountRevision ? { removal: {
                accountRevision: undoAccountRevision, revision: current.updated_at, requestId: randomUUID(), startedAt: Date.now(),
              } } : {}) });
            }} />
          <Button label="Cancel removal" variant="ghost" disabled={busy} onPress={() => setDialog(null)} />
        </LedgerActionDialog>
      ) : null}
      {dialog === 'unlink-match' ? (
        <LedgerActionDialog title="Unlink this transfer?" onClose={() => { if (!pendingOperation.current) setDialog(null); }}>
          <DialogFocusReturn />
          <Text className="text-sm text-ink-600 dark:text-ink-400">
            Both transactions stay in the ledger. You can match them again if the amounts and dates still qualify.
          </Text>
          {action.error ? <ErrorNotice message={action.error.message} onRetry={staleAction ? requestReload : undefined} /> : null}
          {updateBlocked ? <ErrorNotice message={updateBlocked} /> : null}
          <Button label="Unlink transfer" loading={action.isPending} disabled={staleSnapshot || staleAction || !unlinkReview}
            onPress={() => { if (unlinkReview) mutateAction(unlinkReview); }} />
          <Button label="Keep match" variant="ghost" disabled={busy} onPress={() => setDialog(null)} />
        </LedgerActionDialog>
      ) : null}

      <TagPicker visible={picker === 'tags'} selected={draft.tags} onChange={(selected) => change({ tags: selected })}
        onClose={() => setPicker(null)} draftTags={newTags} onStageTag={(name) => {
          const tag = { id: 'draft-tag-' + tagSerial.current++, household_id: current.household_id, name,
            color: '#74808E', created_at: current.updated_at };
          setNewTags((list) => [...list, tag]);
          return tag.id;
        }} />
      <CategoryPicker visible={picker === 'category'} onClose={() => setPicker(null)} impact={editingCategoryImpact} categoryTree={categoryTree}
        selectedId={visibleCategoryId ?? undefined} onSelect={(entry) => change({ categoryId: entry.id, categorySuggestion: null, refund: false })} returnFocusRef={categoryTrigger} />
      <CategoryPicker visible={picker === 'refund' && refundAvailable} onClose={() => setPicker(null)}
        title="Choose a refund category" description={`Apply the ${refundAmount} credit to the original purchase category.`}
        expenseOnly categoryTree={categoryTree} selectedId={draft.categoryId ?? undefined} returnFocusRef={refundTrigger}
        onSelect={(entry) => {
          if (picker !== 'refund' || !canChooseRefund || !categoryTree.isSuccess || categoryTree.isFetching ||
            categoryTree.isPaused || categoryTree.isPlaceholderData ||
            !refundCategories?.some(({ id }) => id === entry.id)) return false;
          change({ categoryId: entry.id, categorySuggestion: null, refund: true });
        }} />
      <MerchantPicker visible={picker === 'merchant'} merchants={merchants.data ?? []} selectedId={draft.merchantId}
        selectedName={draft.merchantName} loading={!merchants.isSuccess && (merchants.isPending || merchants.isFetching)}
        error={merchants.isPaused ? 'Reconnect to check available merchants.'
          : merchants.isError && !merchants.isFetching ? 'Could not load available merchants.' : undefined}
        onRetry={merchants.isPaused ? undefined : () => { void merchants.refetch(); }}
        onClose={() => setPicker(null)}
        onSelect={(choice) => change({ merchantId: choice.id, merchantName: choice.id ? '' : choice.name })} />
    </>
  );

  // Android scrolls keyboard focus into the viewport. Reserve the navigation inset outside it.
  return (
    <Screen maxWidth="5xl">
      <View className="flex-1" style={native ? {
        paddingLeft: insets.left,
        ...(android ? { paddingBottom: insets.bottom } : {}),
      } : undefined}>
        {loadError ? unableToOpen : editor}
      </View>
      {!native ? (
        <View pointerEvents="none" aria-hidden className="absolute h-px w-4 opacity-0"
          onLayout={({ nativeEvent }) => setWebTextScale(nativeEvent.layout.width / 16)} />
      ) : null}
      {confirmation}
    </Screen>
  );
}

export default function TransactionDetailRoute() {
  const { id, focus, activityEdit } = useLocalSearchParams<{ id: string; focus?: string; activityEdit?: string }>();
  const { session, sessionScope } = useAuth();
  const [scene, setScene] = useState(() => ({ scope: sessionScope, revision: 0 }));
  if (scene.scope !== sessionScope) {
    setScene({ scope: sessionScope, revision: scene.revision + 1 });
    return null;
  }
  return <RequireAuth><TransactionDetail id={id} focus={focus} activityEdit={typeof activityEdit === 'string' ? activityEdit : undefined}
    key={`${session?.user.id}:${scene.revision}:${id}`} /></RequireAuth>;
}
