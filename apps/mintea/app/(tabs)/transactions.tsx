import { ProfileShortcut } from '../../components/AppNavigation';
import { useReportingDate } from '../../lib/useReportingDate';
import { useIosDismissalRecovery } from '../../lib/useIosDismissalRecovery';
import { useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore, type MouseEvent, type Ref } from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  RefreshControl,
  SectionList,
  ScrollView,
  Text,
  TextInput,
  View,
  useWindowDimensions,
  type GestureResponderEvent,
  type View as NativeView,
} from 'react-native';
import { useIsFocused, useLocalSearchParams, useNavigation, useRoute, useRouter } from 'expo-router';
import { randomUUID } from 'expo-crypto';
import { SafeAreaView } from 'react-native-safe-area-context';
import Ionicons from '@expo/vector-icons/Ionicons';
import { hashKey, onlineManager, skipToken, useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  accountGroupKey,
  accountsQuery,
  ACTIVITY_SETUP_HELP,
  manualActivityAccounts,
  ACCOUNT_GROUP_LABELS,
  applyLedgerMerchantChange,
  applyReversibleLedgerBulkAction,
  BUDGET_CURRENCY,
  canBulkChangeVisibility,
  canConfirmManualAccountBalance,
  canReviewManualActivityBalance,
  categoryTreeQuery,
  checkLedgerCategoryUpdate,
  fetchTransaction,
  fetchTransactionEditorSnapshot,
  formatFullDate,
  formatTransactionDate,
  hydrateTransactions,
  isValidActivityDate,
  ledgerBulkMessage,
  merchantsQuery,
  parseManualAccountAmount,
  profileQuery,
  queryKeys,
  readActivitySearchSettings,
  resolveRange,
  reviewBulkMerchantSelection,
  sameTransactionEditorSnapshot,
  saveTransactionEdit,
  tagColor,
  tagsQuery,
  transactionSelectionIsCurrent,
  undoLedgerBulkChange,
  transactionsQuery,
  undoLedgerMerchantChange,
  type AccountRow,
  type BulkMerchantChange,
  type ActivitySearchSettings,
  type DateRange,
  type LedgerBulkOperation,
  type MinteaClient,
  type SavedActivitySearch,
  type TransactionFilters,
  type TransactionPage,
} from '@mintea/core';

import { useAuth } from '../../lib/auth';
import { withRequestDeadline } from '../../lib/requestDeadline';
import { activityAccountCatalog } from '../../lib/accountDisambiguation';
import { categoryImpactContext } from '../../lib/categoryImpact';
import { useAccountAccess } from '../../lib/accountAccessBoundary';
import { decimalFormAmount } from '../../lib/formKeyboard';
import { useRouteModal } from '../../lib/routeModal';
import {
  activityAccountSetups, currentActivityAccountSetup, recordedActivityBalanceNote, recordedActivityKey, sameActivityScope,
  type ActivityFilterState as FilterState, type ActivityScope, type RecordedActivityOutcome,
} from '../../lib/recordedActivityOutcome';
import { deliverEditedActivity, editedActivityKey, isActivityEditTarget, type ActivityEditUndoProblem,
  type EditedActivityOutcome } from '../../lib/editedActivityOutcome';
import { useBreakpoint } from '../../lib/breakpoints';
import { inlineEscape } from '../../lib/useInlineFocus';
import { focusReturnedControl } from '../../lib/modalRouteFocus';
import { useTheme } from '../../lib/theme';
import { useMotionAllowed } from '../../lib/useMotionAllowed';
import { useWebVisualViewport } from '../../lib/useWebVisualViewport';
import { segmentLabel, segmentSurface } from '../../lib/segmentStyles';
import { searchControlFocus } from '../../lib/searchFieldStyles';
import { closedBulkPicker, transitionBulkPicker, type BulkPicker } from '../../lib/bulkPicker';
import { compactPageRow, compactPageTitle, ErrorNotice, Loading, ModalHeader, primaryInsetFocus, primarySurface, primaryText, Skeleton } from '../../components/ui';
import { useWorkspaceActivitySearch } from '../../components/navigation/WorkspaceSearch';
import { SavedMark } from '../../components/SavedMark';
import { TransactionAmount } from '../../components/TransactionAmount';
import { RecentManualRemoval } from '../../components/RecentManualRemoval';
import { ManualRecordingCheck } from '../../components/ManualRecordingCheck';
import { LedgerAmountFilter, LedgerDateFilter, LEDGER_PERIODS, type LedgerPeriod as Period } from '../../components/LedgerFilters';
import {
  activityLayout, clearHandledActivityUndo, displayedAmountParts, formatLedgerBound, formatTransactionAmount, ledgerColumnWidths, ledgerDaySections,
  ledgerFilterAfterLayoutChange, ledgerOfflineMessage, ledgerResultSummary, parseLedgerAmountRange, transactionDisplayName,
  type ActivityUndo, type LedgerAmountRange,
} from '../../components/transactionPresentation';
import { TransactionRow } from '../../components/TransactionRow';
import { CategoryPicker } from '../../components/CategoryPicker';
import { TagPicker } from '../../components/TagPicker';
import { LedgerActionChoice, LedgerActionDialog } from '../../components/LedgerActionDialog';
import { LedgerMerchantReview } from '../../components/LedgerMerchantReview';
import { ActivitySavedSearches } from '../../components/ActivitySavedSearches';
import { ChoiceSheet, FilterChip, MultiSelectSheet, type SelectOption } from '../../components/FilterSheet';
import {
  DesktopChoiceDropdown,
  DesktopMultiSelectDropdown,
  type FilterAnchor,
} from '../../components/DesktopFilterDropdown';

type Direction = 'all' | 'income' | 'expense';
type Scope = 'activity' | 'review' | 'assigned' | 'hidden';
type MultiFilter = 'accounts' | 'merchants' | 'categories' | 'tags';
type FilterName = MultiFilter | 'direction' | 'period' | 'amount';
type Refinement = {
  name: FilterName | 'attributed-to-me';
  label: string;
  title: string;
  clear: () => void;
};
type LinkedFilters = {
  categoryId?: string;
  merchantId?: string;
  accountId?: string;
  startDate?: string;
  endDate?: string;
  review?: string;
  visibility?: string;
  mine?: string;
  fromOverview?: string;
  resetFilters?: string;
  focusSearch?: string;
};
type AccountActivity = { id: string; close: () => void; back: () => void; fromImport?: boolean };
type Selection = { scope: ActivityScope; key: string; pages: TransactionPage[]; ids: Set<string> };
type ResultFocusRequest = { key: string; scope: ActivityScope };
type PagingControl = 'summary' | 'footer';
type PagingJump = { id: string; attempts: number; retry?: ReturnType<typeof setTimeout>; release?: () => void };
type ManualPaging = {
  control: PagingControl;
  scope: ActivityScope;
  key: string;
  pages: readonly TransactionPage[];
  rows: number;
  opener: HTMLElement | null;
  jump?: PagingJump;
};
const pagingJumpAttempts = 10;
const pagingJumpDelay = 100;

function stopPagingFocus(request: ManualPaging | null) {
  if (!request) return;
  if (request.jump?.retry !== undefined) clearTimeout(request.jump.retry);
  request.jump?.release?.();
  request.jump = undefined;
  request.opener = null;
}

type CategoryCheck = { kind: 'check'; action: 'categorize'; requestId: string; skipped: number; scope: ActivityScope };
type Notice = { message: string; error?: boolean; refresh?: boolean; categoryCheck?: CategoryCheck; scope?: ActivityScope };
type BulkRequest = CategoryCheck | { kind: 'apply'; operation: LedgerBulkOperation } | { kind: 'undo'; action: LedgerBulkOperation['action']; undoId: string };
type MerchantRequest = { kind: 'apply'; change: BulkMerchantChange } | { kind: 'undo'; undoId: string };
type ScopedRequest<T> = T & { workspace: string; scope: ActivityScope };
type BulkFocusOrigin = { scope: ActivityScope; replaceFocus: HTMLElement | null };
type BulkFocusTarget = 'actions' | 'receipt' | 'notice' | 'heading' | 'edit' | 'entry-actions' | 'selection-exit';
type AppliedSearch = SavedActivitySearch & { workspace: string; householdId: string; settings: ActivitySearchSettings };
type ConfirmedEntry = { id: string; accountId: string; completedAt?: number };
type SettledResults = { householdId: string; updatedAt: number; rows: readonly { id: string }[] };
type EditUndoRequest = { token: string; receipt: EditedActivityOutcome };
class EditUndoError extends Error {
  constructor(readonly problem: ActivityEditUndoProblem) { super(problem); }
}

const MAX_SELECTION = 100;
const FOCUS = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-500';
const CONTROL_FEEDBACK = 'web:motion-safe:transition-colors web:motion-safe:duration-150 active:bg-ink-100 dark:active:bg-ink-800';
const phoneMinimumTarget = 'ios:min-h-[44px] ios:min-w-[44px] android:min-h-[48px] android:min-w-[48px]';
const SCOPES = [
  { value: 'activity', label: 'Activity' },
  { value: 'review', label: 'Needs review' },
  { value: 'assigned', label: 'Assigned to me' },
  { value: 'hidden', label: 'Hidden' },
] as const;
const DIRECTIONS: { value: Direction; label: string }[] = [
  { value: 'all', label: 'Any type' },
  { value: 'income', label: 'Money in' },
  { value: 'expense', label: 'Money out' },
];
const EDIT_CONFIRMATIONS = {
  updated: 'Transaction updated',
  undone: 'Last transaction edit undone',
  moved: 'Transaction moved',
} as const;
const EDIT_UNDO_PROBLEMS: Record<ActivityEditUndoProblem, string> = {
  retry: 'Couldn’t check the saved transaction. Try Undo again.',
  unavailable: 'Undo is unavailable. Open the transaction to review its latest values.',
  unconfirmed: 'Couldn’t confirm Undo. Open the transaction to check its saved values.',
};
const DEFINITIVE_EDIT_UNDO_FAILURES = new Set(['40001', '42501', '22023', 'P0002', '23503', '23505', '23514', 'PGRST202', '42883']);
const LINK_KEYS = ['accountId', 'merchantId', 'categoryId', 'review', 'visibility', 'startDate', 'endDate', 'mine'] as const;
const FILTER_LABELS: Record<MultiFilter, string> = {
  accounts: 'Accounts',
  merchants: 'Merchants',
  categories: 'Categories',
  tags: 'Tags',
};
const MULTI_FILTERS = ['accounts', 'categories', 'merchants', 'tags'] as const;
const LINKED_MULTI_FILTERS = { accounts: 'accountId', categories: 'categoryId', merchants: 'merchantId', tags: null } as const;
const subscribeOnline = (listener: () => void) => onlineManager.subscribe(listener);
const readOnline = () => onlineManager.isOnline();
const linkedId = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

function validActivityLink(params: LinkedFilters) {
  const { accountId, categoryId, merchantId, startDate, endDate, review, visibility, mine } = params;
  if (![accountId, categoryId, merchantId].every((id) => id === undefined || (typeof id === 'string' && linkedId.test(id)))) {
    return false;
  }
  if (![review, mine].every((value) => value === undefined || value === '0' || value === '1') ||
      (visibility !== undefined && visibility !== 'visible' && visibility !== 'hidden')) return false;
  return (startDate === undefined && endDate === undefined) ||
    (typeof startDate === 'string' && typeof endDate === 'string' &&
      isValidActivityDate(startDate) && isValidActivityDate(endDate) && startDate <= endDate);
}

function linkedState(params: LinkedFilters = {}): FilterState {
  const asIds = (id?: string) => id ? [id.toLowerCase()] : [];
  const customRange = params.startDate && params.endDate
    ? { start: params.startDate, end: params.endDate }
    : null;
  return {
    scope: params.visibility === 'hidden' ? 'hidden' : params.review === '1' ? 'review' : 'activity',
    accounts: asIds(params.accountId),
    merchants: asIds(params.merchantId),
    categories: asIds(params.categoryId),
    tags: [],
    attributedToMe: params.mine === '1' && params.visibility !== 'hidden',
    direction: 'all',
    period: 'all',
    customRange,
    amount: { min: '', max: '' },
  };
}

function searchSettings(state: FilterState, query: string) {
  const amount = parseLedgerAmountRange(state.amount, parseManualAccountAmount);
  if (amount.minInvalid || amount.maxInvalid || amount.reversed) return null;
  return readActivitySearchSettings({
    query: query.trim(), scope: state.scope, accountIds: state.accounts, merchantIds: state.merchants,
    categoryIds: state.categories, tagIds: state.tags, attributedToMe: state.attributedToMe, direction: state.direction,
    period: state.period, startDate: state.customRange?.start ?? null, endDate: state.customRange?.end ?? null,
    minCents: amount.minimum, maxCents: amount.maximum,
    ...(state.amount.currency ? { currency: state.amount.currency } : {}),
  });
}

function savedFilterState(settings: ActivitySearchSettings): FilterState {
  return {
    scope: settings.scope, accounts: settings.accountIds, merchants: settings.merchantIds, categories: settings.categoryIds,
    tags: settings.tagIds, attributedToMe: settings.attributedToMe, direction: settings.direction, period: settings.period,
    customRange: settings.startDate && settings.endDate ? { start: settings.startDate, end: settings.endDate } : null,
    amount: {
      min: settings.minCents === null ? '' : formatLedgerBound(settings.minCents, Platform.OS === 'web'),
      max: settings.maxCents === null ? '' : formatLedgerBound(settings.maxCents, Platform.OS === 'web'),
      ...(settings.currency ? { currency: settings.currency } : {}),
    },
  };
}

function exactAmountFromSearch(value: string) {
  const parts = displayedAmountParts(value);
  if (!parts) return null;
  const { sign, amount, marked, currency } = parts;
  // Activity formats grouped amounts with a decimal point on every device.
  // Without that point, a single comma may belong to the local decimal keyboard.
  const normalized = /^[1-9]\d{0,2}(?:,\d{3})+\.\d{1,2}$/.test(amount)
    ? amount.replaceAll(',', '') : decimalFormAmount(amount);
  const cents = normalized === null ? null : parseManualAccountAmount(normalized);
  if (cents === null || (cents === 0 && sign)) return null;
  const direction: Direction | undefined = sign === '+' ? 'income' : sign ? 'expense' : undefined;
  return { cents, direction, marked, currency };
}

function useActivityReceiptEntry(client: MinteaClient, scope: ActivityScope | null, entry: ConfirmedEntry | null,
  enabled: boolean, results: SettledResults | null) {
  const id = entry?.id ?? '';
  const completedAt = entry?.completedAt;
  const absent = Boolean(entry && completedAt !== undefined && results && results.updatedAt >= completedAt &&
    !results.rows.some((row) => row.id === id));
  // Page membership cannot distinguish an excluded entry from a removal or a
  // move. Read the row independently, including when the ledger is unfiltered.
  const detail = useQuery({
    queryKey: ['transactions', 'activity-confirmation', id, scope?.viewerId, scope?.householdId, scope?.revision, completedAt],
    queryFn: async ({ signal }) => {
      try {
        return await fetchTransaction(client, id, signal);
      } catch (error) {
        // The primary key can match at most one row. A zero-row response is
        // different from a request that failed before it could check the row.
        if ((error as { code?: string })?.code === 'PGRST116') return null;
        throw error;
      }
    },
    // Keep this read active while a detail editor is open so a confirmed
    // edit, removal or Undo can refresh it before returning to the ledger.
    enabled: Boolean(entry && enabled && scope), staleTime: 0, retry: false, refetchOnWindowFocus: 'always',
  });
  const updatedAt = results?.updatedAt ?? 0;
  const older = detail.dataUpdatedAt < updatedAt;
  const refetch = detail.refetch;
  useEffect(() => {
    if (enabled && absent && older) void refetch({ cancelRefetch: false });
    // Recheck once per settled result, even if the recheck fails.
  }, [enabled, absent, older, updatedAt, refetch]);
  const data = detail.isPlaceholderData ? undefined : detail.data;
  const row = data && data.id === id && data.household_id === scope?.householdId && !data.deleted_at ? data : undefined;
  const missing = data === null || Boolean(data?.id === id && !row);
  const outsideFilters = Boolean(absent && results && row && detail.isSuccess && detail.isFetchedAfterMount &&
    !detail.isFetching && !detail.isPaused && !detail.isPlaceholderData && detail.dataUpdatedAt >= results.updatedAt &&
    row.household_id === results.householdId && !row.parent_id && !row.has_splits);
  return { row, missing, outsideFilters };
}

export default function TransactionsRoute({ accountActivity }: { accountActivity?: AccountActivity } = {}) {
  const { sessionScope } = useAuth();
  const [scene, setScene] = useState(() => ({ scope: sessionScope, revision: 0 }));
  if (scene.scope !== sessionScope) {
    setScene({ scope: sessionScope, revision: scene.revision + 1 });
    return null;
  }
  return <Transactions key={accountActivity ? `${scene.revision}:${accountActivity.id}` : scene.revision} accountActivity={accountActivity} />;
}

function Transactions({ accountActivity }: { accountActivity?: AccountActivity } = {}) {
  const { client, session, sessionScope, isCurrentSession } = useAuth();
  const access = useAccountAccess();
  const focused = useIsFocused();
  const { key: routeKey } = useRoute();
  const consumeActivitySearch = useWorkspaceActivitySearch();
  const navigation = useNavigation<{ setParams(next: Partial<LinkedFilters>): void }>();
  const router = useRouter();
  const openModal = useRouteModal();
  const heading = useRef<Text>(null);
  const controls = useRef<ScrollView>(null);
  const revealFilters = useRef(false);
  const { colors } = useTheme();
  const motionAllowed = useMotionAllowed();
  const { isWide, isCompact } = useBreakpoint();
  const { width, height, fontScale } = useWindowDimensions();
  const workspaceView = useRef<NativeView>(null);
  const ledgerView = useRef<NativeView>(null);
  const ledgerList = useRef<Pick<SectionList, 'scrollToLocation' | 'getScrollResponder'>>(null);
  const summaryPagingControl = useRef<NativeView>(null);
  const footerPagingControl = useRef<NativeView>(null);
  const firstAddedRow = useRef<NativeView>(null);
  const manualPaging = useRef<ManualPaging | null>(null);
  const [resultHeading, setResultHeading] = useState<Text | null>(null);
  const [nativeResultFocus, setNativeResultFocus] = useState<ResultFocusRequest | null>(null);
  const latestNativeResultFocus = useRef<ResultFocusRequest | null>(null);
  const [contentSize, setContentSize] = useState({ width: 0, height: 0 });
  const [resultSize, setResultSize] = useState<{ key: string; date?: number; row?: number }>();
  const webViewport = useWebVisualViewport(Platform.OS === 'web' && isCompact && focused);
  // Mobile web can pan the layout viewport underneath the on-screen keyboard.
  const webKeyboard = webViewport && webViewport.width >= width - 2 && webViewport.height < height - 24;
  const [webKeyboardLayout, setWebKeyboardLayout] = useState<{ height: number; clippedTop: number }>();
  useLayoutEffect(() => {
    if (!webKeyboard) { setWebKeyboardLayout(undefined); return; }
    const top = (workspaceView.current as unknown as HTMLElement | null)?.getBoundingClientRect().top ?? webViewport.top;
    const offset = webViewport.top - top;
    setWebKeyboardLayout({ height: Math.max(0, webViewport.height + offset), clippedTop: Math.max(0, offset) });
  }, [webKeyboard, webViewport]);
  const keyboardLayout = webKeyboard ? webKeyboardLayout : undefined;
  const webHeight = keyboardLayout?.height;
  const workspaceHeight = webHeight === undefined ? contentSize.height : Math.min(contentSize.height || webHeight, webHeight);
  const clippedTop = Math.min(workspaceHeight, keyboardLayout?.clippedTop ?? 0);
  const availableHeight = workspaceHeight - clippedTop;
  const [webTextScale, setWebTextScale] = useState(1);
  const textScale = Math.max(1, fontScale, webTextScale);
  const activityWidth = contentSize.width || (isWide ? 0 : width);
  const layout = activityLayout(activityWidth, textScale);
  // Use horizontal room to keep the first transaction visible above the tab bar.
  const shortLandscape = !accountActivity && isCompact && width >= 600 && height <= 420 &&
    activityWidth / textScale >= 560;
  const phoneToolbar = isCompact && layout.phoneToolbar && !accountActivity;
  const compactEntryActions = isCompact && !accountActivity && activityWidth / textScale < 376;
  const narrowText = compactEntryActions && activityWidth / textScale < 192;
  const compactHeading = narrowText
    ? 'min-w-0 max-w-full grow text-2xl leading-7 font-display web:font-bold tracking-[-1px] text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]'
    : `${compactPageTitle} grow`;
  const compactTarget = compactEntryActions ? 'web:!min-h-[44px] web:!min-w-[44px]' : '';
  const stackSearchControls = layout.stackSearchControls && !phoneToolbar;
  const showEntryLabels = layout.showControlLabels && !shortLandscape;
  const showToolbarLabels = layout.showControlLabels || layout.showCompactControlLabels;
  const showFilterLabel = !narrowText && (compactEntryActions || showToolbarLabels || !stackSearchControls);
  const toolbarControlWidth = stackSearchControls ? 'flex-1 px-1.5' : phoneToolbar ? 'shrink-0 px-1.5' : 'px-2.5';
  const queryClient = useQueryClient();
  const desktopFilters = Platform.OS === 'web' && isWide;
  const online = useSyncExternalStore(subscribeOnline, readOnline, readOnline);

  const rawParams = useLocalSearchParams<LinkedFilters>();
  const workspaceSearchId = !accountActivity && typeof rawParams.focusSearch === 'string' && rawParams.focusSearch.startsWith('workspace-')
    ? rawParams.focusSearch : undefined;
  const linked = useMemo(() =>
    Object.fromEntries(accountActivity ? [] : LINK_KEYS.flatMap((key) =>
      rawParams[key] !== undefined ? [[key, rawParams[key]]] : [],
    )) as LinkedFilters,
    // Expo Router can return a new params object even when its values are unchanged.
    [accountActivity, rawParams.accountId, rawParams.merchantId, rawParams.categoryId, rawParams.review,
      rawParams.visibility, rawParams.startDate, rawParams.endDate, rawParams.mine],
  );
  const linkedKey = JSON.stringify(linked);
  const invalidLink = !validActivityLink(linked);
  const resetFilters = !accountActivity && (rawParams.fromOverview === '1' || rawParams.resetFilters === '1');
  const [lastLink, setLastLink] = useState(linkedKey);
  const editedLink = useRef<string | null>(null);
  const linkPending = resetFilters || (lastLink !== linkedKey && editedLink.current !== linkedKey);

  const [state, setState] = useState(() => linkedState(invalidLink ? undefined : linked));
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const handledSearchFocus = useRef<string | undefined>(undefined);
  const [offeredSearch, setOfferedSearch] = useState<{ text: string; scope: ActivityScope } | null>(null);
  const offeredSearchHeading = useRef<Text>(null);
  const searchField = useRef<TextInput>(null);
  const [editingSearch, setEditingSearch] = useState(false);
  const searchBox = useRef({ refinements: 0, toolbar: 0, inputEnd: 0 });
  const latestSearchInput = useRef('');
  const searchPending = searchInput.trim() !== search;
  const [savedSearchesVisible, setSavedSearchesVisible] = useState(false);
  const [appliedSearch, setAppliedSearch] = useState<AppliedSearch | null>(null);
  const savedSearchTrigger = useRef<NativeView>(null);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [entryActionsOpen, setEntryActionsOpen] = useState(false);
  const entryActionsTrigger = useRef<NativeView>(null);
  const importTrigger = useRef<NativeView>(null);
  const selectionExit = useRef<NativeView>(null);
  const [{ picker, nextPicker }, updatePicker] = useReducer(transitionBulkPicker, closedBulkPicker);
  const [merchantAccountId, setMerchantAccountId] = useState<string | null>(null);
  const pickerRevision = useRef(0);
  const pendingPickerRevision = useRef<number | null>(null);
  const renderedPickerRevision = pickerRevision.current;
  const latestSelection = useRef<Selection | null>(null);
  const [showFilters, setShowFilters] = useState(false);
  const filtersTrigger = useRef<NativeView>(null);
  const [summaryHeight, setSummaryHeight] = useState(0);
  const operationInFlight = useRef(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const latestNotice = useRef<Notice | null>(null);
  const sceneConnected = useRef(false);
  const [undo, setUndo] = useState<ActivityUndo | null>(null);
  const bulkActions = useRef<NativeView>(null);
  const bulkReceipt = useRef<Text>(null);
  const bulkNotice = useRef<Text>(null);
  const editReceiptStatus = useRef<Text>(null);
  const editUndoRead = useRef<AbortController | null>(null);
  const operationFocus = useRef<BulkFocusOrigin | null>(null);
  const [bulkFocus, setBulkFocus] = useState<(BulkFocusOrigin & { target: BulkFocusTarget; pickerRevision: number }) | null>(null);
  const [openSheet, setOpenSheet] = useState<FilterName | null>(null);
  const [anchor, setAnchor] = useState<FilterAnchor | null>(null);
  const lastFilterLayout = useRef(desktopFilters);
  const filterRefs = useRef<Partial<Record<FilterName, NativeView | null>>>({});

  // Activity disconnects the modal before UIKit necessarily reports dismissal.
  // Invalidate callbacks immediately, even when the queued render hasn't run.
  function cancelPickerHandoff(revision: number | null) {
    if (revision === null || revision !== pendingPickerRevision.current) return;
    pendingPickerRevision.current = null;
    pickerRevision.current += 1;
    updatePicker({ type: 'cancel-dismissal' });
  }
  useLayoutEffect(() => {
    sceneConnected.current = true;
    return () => {
      sceneConnected.current = false;
      stopPagingFocus(manualPaging.current);
      manualPaging.current = null;
      editUndoRead.current?.abort();
      cancelPickerHandoff(pendingPickerRevision.current);
    };
  }, []);
  useIosDismissalRecovery(nextPicker ? renderedPickerRevision : null, cancelPickerHandoff);

  function setPicker(next: BulkPicker | null) {
    pendingPickerRevision.current = null;
    pickerRevision.current += 1;
    updatePicker({ type: 'open', picker: next });
  }

  function handoffPicker(next: BulkPicker, accountId?: string | null) {
    if (!activityAccessIsCurrent() || pickerRevision.current !== renderedPickerRevision || nextPicker !== null) return;
    if (accountId !== undefined) setMerchantAccountId(accountId);
    if (Platform.OS !== 'ios') {
      setPicker(next);
      return;
    }
    // Keep the outgoing modal mounted but invisible until UIKit completes dismissal.
    pickerRevision.current += 1;
    pendingPickerRevision.current = pickerRevision.current;
    updatePicker({ type: 'dismiss-first', picker: next });
  }

  function finishPickerHandoff() {
    if (!activityAccessIsCurrent() || !nextPicker || pendingPickerRevision.current !== renderedPickerRevision
      || pickerRevision.current !== renderedPickerRevision) return;
    pendingPickerRevision.current = null;
    if (latestSelection.current && !operationInFlight.current) updatePicker({ type: 'dismissed' });
    else setPicker(null);
  }

  function changeSearch(text: string, immediate = false) {
    latestSearchInput.current = text;
    setSearchInput(text);
    if (immediate) setSearch(text.trim());
  }

  function submitSearch(text: string) {
    changeSearch(text, true);
    if (isCompact && (webKeyboard || (Platform.OS !== 'web' && (cramped || Keyboard.isVisible())))) {
      searchField.current?.blur();
    }
  }

  function showResults() {
    const input = latestSearchInput.current;
    changeSearch(input, true);
    revealFilters.current = false;
    setShowFilters(false);
    searchField.current?.blur();
    if (Platform.OS === 'web') ledgerView.current?.focus();
    else if (activityScope) {
      const submittedSearch = input.trim();
      // The text can still be debouncing. A changed search leaves the saved search.
      const submittedFilters = {
        ...filters,
        search: submittedSearch || undefined,
        savedActivitySearch: submittedSearch === search ? filters.savedActivitySearch : undefined,
      };
      const request = { key: hashKey([linkedKey, queryKeys.transactions(submittedFilters)]), scope: activityScope };
      latestNativeResultFocus.current = request;
      setNativeResultFocus(request);
    }
  }

  function clearSearch() {
    changeSearch('', true);
    searchField.current?.focus();
  }

  function showNotice(next: Notice | null) {
    latestNotice.current = next;
    setNotice(next);
  }

  function clearSearchNotice() {
    // An unconfirmed write can be checked even when its rows leave the results.
    if (!latestNotice.current?.categoryCheck) showNotice(null);
  }

  function resetSearchView(filters?: LinkedFilters, text = '') {
    setState(linkedState(filters));
    changeSearch(text, true);
    setSavedSearchesVisible(false);
    setAppliedSearch(null);
    setSelection(null);
    setPicker(null);
    setOpenSheet(null);
    setAnchor(null);
    setShowFilters(false);
    clearSearchNotice();
  }

  useEffect(() => {
    if (!resetFilters && lastLink === linkedKey) return;
    setLastLink(linkedKey);
    // A returning modal can update the tab's params before the tab has focus.
    if (resetFilters) navigation.setParams({ fromOverview: undefined, resetFilters: undefined });
    if (!resetFilters && editedLink.current === linkedKey) {
      editedLink.current = null;
      return;
    }
    editedLink.current = null;
    if (!workspaceSearchId || resetFilters) resetSearchView(invalidLink ? undefined : linked);
  }, [invalidLink, linked, linkedKey, lastLink, resetFilters, navigation, workspaceSearchId]);

  function forgetLinkedFilters(...keys: (keyof LinkedFilters)[]) {
    const next = { ...linked };
    for (const key of keys) delete next[key];
    const signature = JSON.stringify(next);
    if (signature !== linkedKey) {
      editedLink.current = signature;
      navigation.setParams(Object.fromEntries(keys.map((key) => [key, undefined])));
    }
  }

  useEffect(() => {
    const timer = setTimeout(() => {
      if (latestSearchInput.current === searchInput) setSearch(searchInput.trim());
    }, 250);
    return () => clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    const next = ledgerFilterAfterLayoutChange(openSheet, lastFilterLayout.current, desktopFilters);
    lastFilterLayout.current = desktopFilters;
    if (next !== openSheet) {
      setOpenSheet(next);
      setAnchor(null);
    }
  }, [desktopFilters, openSheet]);

  const accountActivityRead = accountActivity ? { refetchOnMount: 'always' as const } : undefined;
  const accounts = useQuery({ ...accountsQuery(client), ...accountActivityRead });
  const categoryTree = useQuery(categoryTreeQuery(client));
  const latestCategoryTree = useRef(categoryTree);
  latestCategoryTree.current = categoryTree;
  const merchants = useQuery(merchantsQuery(client));
  const tags = useQuery(tagsQuery(client));
  const profile = useQuery({ ...profileQuery(client), ...accountActivityRead });
  const householdDay = useReportingDate(profile.data?.timezone ?? 'UTC');
  const householdId = profile.data?.id === session?.user.id ? profile.data?.household_id : undefined;
  const today = householdId && profile.data?.timezone && profile.isSuccess ? householdDay : undefined;
  const entryOffline = !online || accounts.isPaused || profile.isPaused;
  const currentAccess = accountActivity && access?.managed ? access.monitor.getSnapshot() : null;
  const accountActivityChecked = Boolean(
    accountActivity && isCurrentSession() &&
    currentAccess?.status === 'ready' && currentAccess.revision === access?.revision &&
    profile.isSuccess && profile.isFetchedAfterMount && !profile.isPlaceholderData && !entryOffline &&
    accounts.isSuccess && accounts.isFetchedAfterMount && !accounts.isPlaceholderData,
  );
  const viewerId = session?.user.id;
  const accountActivityCatalog = useMemo(() => accountActivity && accountActivityChecked && accounts.data && viewerId && householdId
    ? activityAccountCatalog(accounts.data, { viewerId, householdId }) : null,
  [accountActivity, accountActivityChecked, accounts.data, viewerId, householdId]);
  const accountActivityLabel = accountActivity ? accountActivityCatalog?.labels.get(accountActivity.id) : undefined;
  const accountActivityReady = !accountActivity || accountActivityLabel !== undefined;
  const entryChecking = linkPending || (access?.managed && access.status === 'checking') ||
    accounts.isPending || accounts.isFetching || accounts.isPlaceholderData ||
    profile.isPending || profile.isFetching || profile.isPlaceholderData;
  const entryAccounts = !entryOffline && !entryChecking && (!access?.managed || access.status === 'ready') &&
    householdId && session && accounts.data && accounts.isSuccess && profile.isSuccess
    ? manualActivityAccounts(accounts.data, householdId, session.user.id) : null;
  const entryBlocked = !entryAccounts || entryAccounts.scopeChanged;
  const setup = accountActivity ? null : entryAccounts?.setup;
  // Import can add a destination even when existing accounts cannot receive
  // transactions. Removed accounts alone are not proof of an empty household.
  const canImport = !accountActivity && (Boolean(entryAccounts?.eligible.length) ||
    Boolean(setup && (setup !== 'empty' || accounts.data?.length === 0)));
  const addLabel = setup === 'hidden' ? 'Review accounts' : setup ? 'Add manual account' : 'Add transaction';
  const filteredAccount = accountActivity?.id ?? (state.accounts.length === 1 ? state.accounts[0] : undefined);
  const filteredAccountId = entryAccounts?.eligible.find(({ id }) => id === filteredAccount)?.id;
  const filteredAccountUnavailable = Boolean(filteredAccount && !filteredAccountId);
  const workspace = session && householdId ? `${session.user.id}:${householdId}` : null;
  const currentWorkspace = useRef(workspace);
  currentWorkspace.current = workspace;
  const currentSessionScope = useRef(sessionScope);
  currentSessionScope.current = sessionScope;
  const [pendingRecordingToken, setPendingRecordingToken] = useState<string | null>(null);
  const [confirmationToken, setConfirmationToken] = useState<string | null>(null);
  const { data: pendingRecording } = useQuery<RecordedActivityOutcome>({
    queryKey: recordedActivityKey(pendingRecordingToken), queryFn: skipToken,
  });
  const { data: previousConfirmation } = useQuery<RecordedActivityOutcome>({
    queryKey: recordedActivityKey(confirmationToken), queryFn: skipToken,
  });
  // An open composer leaves the last confirmation in place until it saves.
  const recordingOutcome = pendingRecording?.entry ? pendingRecording : previousConfirmation;
  const recordingReceiptToken = pendingRecording?.entry ? pendingRecordingToken : confirmationToken;
  const activityScope = session && householdId
    ? { viewerId: session.user.id, householdId, revision: access?.revision ?? 0, sessionScope } : null;
  const currentActivityScope = useRef(activityScope);
  currentActivityScope.current = activityScope;
  // The list can remount while account setup is still on top of it. Apply
  // the handoff when this exact Activity route is visible and access is ready.
  useLayoutEffect(() => {
    const monitor = access?.monitor;
    const scope = currentActivityScope.current;
    if (!focused || !monitor || !scope || access.status !== 'ready') return;
    const pending = activityAccountSetups.get(monitor);
    if (pending?.routeKey !== routeKey) return;
    const setup = currentActivityAccountSetup(monitor, scope);
    activityAccountSetups.delete(monitor);
    if (!setup || setup.linkedKey !== linkedKey || linkPending) return;
    if (setup.scope.revision !== scope.revision) {
      setState(setup.filters);
      changeSearch(setup.searchInput, true);
      const saved = setup.savedSearch;
      if (saved && workspace && householdId) setAppliedSearch({ ...saved, workspace, householdId });
    }
    if (setup.recorded) {
      queryClient.setQueryData<RecordedActivityOutcome>(recordedActivityKey(setup.token), { ...scope, ...setup.recorded });
      setPendingRecordingToken(setup.token);
    }
  }, [access?.monitor, access?.revision, access?.status, focused, householdId, linkPending, linkedKey, queryClient, routeKey, sessionScope, workspace]);
  const scopedRecording = recordingOutcome && activityScope && sameActivityScope(recordingOutcome, activityScope)
    ? recordingOutcome.entry : undefined;
  const [editToken, setEditToken] = useState<string | null>(null);
  // Details can retire either receipt while Activity is covered.
  const [previousEditToken, setPreviousEditToken] = useState<string | null>(null);
  const { data: pendingEdit } = useQuery<EditedActivityOutcome>({ queryKey: editedActivityKey(editToken), queryFn: skipToken });
  const { data: previousEdit } = useQuery<EditedActivityOutcome>({ queryKey: editedActivityKey(previousEditToken), queryFn: skipToken });
  const editOutcome = pendingEdit?.result && pendingEdit.removedBy === undefined ? pendingEdit : previousEdit;
  const editedEntryToken = editOutcome === pendingEdit ? editToken : previousEditToken;
  const exactAmount = exactAmountFromSearch(searchInput);

  function activityAccessIsCurrent() {
    if (currentWorkspace.current !== workspace || currentSessionScope.current !== sessionScope ||
      (accountActivity && (!accountActivityReady || !isCurrentSession()))) return false;
    if (!access?.managed) return true;
    const latest = access.monitor.getSnapshot();
    return latest.status === 'ready' && latest.revision === access.revision;
  }

  function entryAccessIsCurrent() {
    return readOnline() && activityAccessIsCurrent();
  }

  function bulkScopeIsCurrent(scope: ActivityScope) {
    const current = currentActivityScope.current;
    return current !== null && sameActivityScope(scope, current) &&
      (!access?.managed || access.monitor.getSnapshot().revision === scope.revision);
  }

  function captureBulkFocus(dismissedPicker = false): BulkFocusOrigin | null {
    if (!activityScope || !focused || !activityAccessIsCurrent()) return null;
    const doc = Platform.OS === 'web' && typeof document !== 'undefined' ? document : null;
    const active = doc?.activeElement;
    const Element = doc?.defaultView?.HTMLElement;
    const replaceFocus = Element && active instanceof Element && (!dismissedPicker || active.closest('[aria-modal="true"]')) ? active : null;
    return { scope: activityScope, replaceFocus };
  }

  function returnBulkFocus(target: BulkFocusTarget, origin = captureBulkFocus()) {
    if (origin) setBulkFocus({ ...origin, target, pickerRevision: pickerRevision.current });
  }

  function dismissNotice(expected: Notice) {
    if (!sceneConnected.current || latestNotice.current !== expected ||
        (expected.scope && !bulkScopeIsCurrent(expected.scope)) ||
        (expected.categoryCheck && operationInFlight.current)) return false;
    showNotice(null);
    returnBulkFocus('heading');
    return true;
  }

  function dismissBulkPicker() {
    if (pickerRevision.current !== renderedPickerRevision) return;
    setPicker(null);
    returnBulkFocus('actions');
  }

  useLayoutEffect(() => {
    const request = bulkFocus;
    if (!request) return;
    const finish = () => setBulkFocus((current) => current === request ? null : current);
    if (!focused || !activityScope || !sameActivityScope(request.scope, activityScope) || !activityAccessIsCurrent()) {
      finish();
      return;
    }
    let frame: number;
    const deadline = performance.now() + 500;
    const restore = () => {
      if (pickerRevision.current !== request.pickerRevision || !activityAccessIsCurrent()) {
        finish();
        return;
      }
      const node = request.target === 'actions' ? bulkActions.current : request.target === 'receipt' ? bulkReceipt.current
        : request.target === 'notice' ? bulkNotice.current : request.target === 'edit' ? editReceiptStatus.current
          : request.target === 'entry-actions' ? entryActionsTrigger.current ?? searchField.current
            : request.target === 'selection-exit' ? selectionExit.current : heading.current;
      if (Platform.OS === 'web' && typeof document !== 'undefined') {
        const result = focusReturnedControl({ opener: node, fallback: () => heading.current, replaceFocus: request.replaceFocus }, document);
        if (result === 'wait' && performance.now() < deadline) {
          frame = requestAnimationFrame(restore);
          return;
        }
      } else if (Platform.OS !== 'web') {
        const target = node ?? heading.current;
        if (target) AccessibilityInfo.sendAccessibilityEvent(target, 'focus');
      }
      finish();
    };
    frame = requestAnimationFrame(restore);
    return () => { cancelAnimationFrame(frame); finish(); };
  }, [bulkFocus, focused, sessionScope, workspace, access?.revision, access?.status]);

  function applyExactAmount() {
    if (!exactAmount || latestSearchInput.current !== searchInput || !activityAccessIsCurrent()) return;
    const amount = formatLedgerBound(exactAmount.cents, false);
    setState((current) => ({
      ...current,
      amount: { min: amount, max: amount, currency: exactAmount.marked ? exactAmount.currency : current.amount.currency },
      direction: exactAmount.direction ?? current.direction,
    }));
    changeSearch('', true);
    if (Platform.OS === 'web') searchField.current?.focus();
    else searchField.current?.blur();
  }

  function openAddEntry(opener: unknown) {
    if (entryBlocked || !entryAccessIsCurrent()) return;
    const fallback = () => heading.current;
    if (!activityScope || (accountActivity && !filteredAccountId)) return;
    if (setup === 'hidden') {
      router.navigate({ pathname: '/(tabs)/accounts', params: { currency: 'combined', reviewHidden: '1' } });
      return;
    }
    const activityReturn = globalThis.crypto?.randomUUID?.() ?? `entry-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    if (setup) {
      const monitor = access?.monitor;
      if (monitor) {
        const text = latestSearchInput.current;
        activityAccountSetups.set(monitor, {
          token: activityReturn, scope: activityScope, routeKey, linkedKey,
          filters: state, searchInput: text,
          ...(savedAssociation && text.trim() === search ? { savedSearch: savedAssociation } : {}),
        });
      }
      openModal({ pathname: '/account/new', params: { recordActivity: '1', ...(monitor ? { activityReturn } : {}) } }, opener, fallback);
      return;
    }
    const pendingKey = recordedActivityKey(pendingRecordingToken);
    if (pendingRecordingToken && queryClient.getQueryData<RecordedActivityOutcome>(pendingKey)?.entry) {
      if (confirmationToken) queryClient.removeQueries({ queryKey: recordedActivityKey(confirmationToken), exact: true });
      setConfirmationToken(pendingRecordingToken);
    } else if (pendingRecordingToken) {
      queryClient.removeQueries({ queryKey: pendingKey, exact: true });
    }
    queryClient.setQueryData<RecordedActivityOutcome>(recordedActivityKey(activityReturn), activityScope);
    setPendingRecordingToken(activityReturn);
    openModal({ pathname: '/transaction/new', params: {
      activityReturn,
      ...(filteredAccountId ? { accountId: filteredAccountId } : {}),
      ...(filteredAccountUnavailable ? { accountUnavailable: '1' } : {}),
    } }, opener, fallback);
  }

  const accountRows = !entryChecking && (!access?.managed || access.status === 'ready') &&
    accounts.isSuccess && !accounts.isPaused && profile.isSuccess && !profile.isPaused ? accounts.data : undefined;
  const activityAccounts = useMemo(() => accountRows && viewerId && householdId
    ? activityAccountCatalog(accountRows, { viewerId, householdId }) : null, [accountRows, viewerId, householdId]);
  const scopedEdit = editOutcome?.result && editOutcome.removedBy === undefined && activityScope && sameActivityScope(editOutcome, activityScope) ? editOutcome : null;

  const activeUndo = undo && bulkScopeIsCurrent(undo.scope) ? undo : null;
  const latestUndo = useRef(activeUndo);
  latestUndo.current = activeUndo;
  useEffect(() => {
    setUndo((current) => current && bulkScopeIsCurrent(current.scope) ? current : null);
    const prior = latestNotice.current;
    if (!prior?.scope || !bulkScopeIsCurrent(prior.scope)) showNotice(null);
  }, [workspace, sessionScope, access?.revision]);
  const savedAssociation = appliedSearch && appliedSearch.workspace === workspace &&
    JSON.stringify(appliedSearch.settings) === JSON.stringify(searchSettings(state, search)) ? appliedSearch : null;
  useEffect(() => {
    if (appliedSearch && !savedAssociation) setAppliedSearch((current) => current === appliedSearch ? null : current);
  }, [appliedSearch, savedAssociation]);

  const { minimum: minCents, maximum: maxCents } = parseLedgerAmountRange(state.amount, parseManualAccountAmount);
  const waitsForCalendar = !today && !state.customRange && state.period !== 'all';
  const calendarFailed = waitsForCalendar && (profile.isError || profile.isPaused);
  const dateRange = state.customRange ??
    (state.period !== 'all' && today ? resolveRange(state.period, { todayIso: today }) : null);

  const filters: TransactionFilters = {
    includeRowReferences: true,
    ...(search ? { search } : {}),
    ...(state.scope === 'review' ? { needsReview: true } : {}),
    ...(state.scope === 'assigned' ? { assignedReview: true } : {}),
    ...(state.scope === 'hidden' ? { hiddenOnly: true } : {}),
    ...(accountActivity
      ? (accountActivityReady ? { accountIds: [accountActivity.id] } : {})
      : state.accounts.length ? { accountIds: state.accounts } : {}),
    ...(state.categories.length ? { categoryIds: state.categories } : {}),
    ...(state.merchants.length ? { merchantIds: state.merchants } : {}),
    ...(state.tags.length ? { tagIds: state.tags } : {}),
    ...(state.attributedToMe && session ? { familyMemberId: session.user.id } : {}),
    ...(state.direction !== 'all' ? { direction: state.direction } : {}),
    ...(dateRange ? { startDate: dateRange.start, endDate: dateRange.end } : {}),
    ...(minCents !== null ? { minCents } : {}),
    ...(maxCents !== null ? { maxCents } : {}),
    ...(state.amount.currency ? { currency: state.amount.currency } : {}),
    ...(savedAssociation ? { savedActivitySearch: {
      id: savedAssociation.id, revision: savedAssociation.revision, householdId: savedAssociation.householdId,
    } } : {}),
  };

  const query = transactionsQuery(client, filters);
  const resultFocusKey = nativeResultFocus ? hashKey([linkedKey, query.queryKey]) : undefined;
  const activityQueryEnabled = accountActivityReady && !invalidLink && !linkPending && !waitsForCalendar;
  const page = useInfiniteQuery({
    ...query,
    enabled: activityQueryEnabled,
    ...(state.scope === 'assigned' || savedAssociation ? { staleTime: 0, refetchOnWindowFocus: 'always' as const } : {}),
  });
  const pageErrorCode = (page.error as (Error & { code?: string }) | null)?.code;
  const savedSearchNeedsReview = pageErrorCode === '40001' || pageErrorCode === '42501';
  // A transport failure while paging does not invalidate the verified pages.
  const savedSearchFailed = Boolean(!linkPending && !waitsForCalendar && savedAssociation && page.isError &&
    (!page.isFetchNextPageError || pageErrorCode));
  const queryResult = invalidLink || linkPending || waitsForCalendar || savedSearchFailed ? undefined : page.data?.pages;
  const { transactions, overlappingSplits } = useMemo(() => {
    if (!queryResult) return { transactions: [], overlappingSplits: false };
    const byId = new Map<string, TransactionPage['transactions'][number]>();
    const tagMap = new Map<string, string[]>();
    const ledgerMerchants = new Map((merchants.data ?? []).map((merchant) => [merchant.id, merchant]));
    for (const result of queryResult) {
      for (const transaction of result.transactions) {
        if (!byId.has(transaction.id)) byId.set(transaction.id, transaction);
      }
      for (const merchant of result.merchants) ledgerMerchants.set(merchant.id, merchant);
      for (const [id, tagIds] of Object.entries(result.tagIdsByTransaction)) tagMap.set(id, tagIds);
    }
    const entries = [...byId.values()];
    return {
      // Seeing both representations means the split or its visibility changed
      // between pages. Refresh the ledger before presenting either total.
      overlappingSplits: entries.some(({ parent_id }) => parent_id !== null && byId.has(parent_id)),
      transactions: hydrateTransactions(entries, {
        accounts: activityAccounts?.accounts ?? [],
        categories: (categoryTree.data ?? []).flatMap((group) => group.categories),
        merchants: [...ledgerMerchants.values()],
        tags: tags.data ?? [],
        tagIdsByTransaction: tagMap,
      }),
    };
  }, [activityAccounts, categoryTree.data, merchants.data, queryResult, tags.data]);
  const sections = useMemo(() => ledgerDaySections(transactions, page.hasNextPage)
    .map((day) => ({ ...day, key: day.date, totals: overlappingSplits ? [] : day.totals,
      title: today ? formatTransactionDate(day.date, today) : formatFullDate(day.date) })),
  [overlappingSplits, page.hasNextPage, today, transactions]);
  const offlineMessage = ledgerOfflineMessage(online, page.isPaused, transactions.length > 0);
  const offline = offlineMessage !== null;
  const entryMessage = entryOffline
    ? transactions.length ? 'Showing previously loaded transactions. Reconnect to refresh, add or import.' : 'Reconnect to load, add or import transactions.'
    : entryChecking ? 'Checking accounts for adding or importing transactions…'
      : entryBlocked ? 'Couldn’t check accounts for adding or importing transactions.' : null;

  // Pages appended during infinite scroll keep their existing page objects. A
  // replaced page or changed filter drops the selection before an action runs.
  const selectionKey = JSON.stringify([linkedKey, searchInput.trim(), state.amount, filters]);
  const activeSelection = selection && bulkScopeIsCurrent(selection.scope) && transactionSelectionIsCurrent(selection, selectionKey, queryResult)
    ? selection
    : null;
  latestSelection.current = activeSelection;
  const selectedCount = activeSelection?.ids.size ?? 0;
  const selectionMode = activeSelection !== null;
  useEffect(() => {
    if (selection && !activeSelection) {
      setSelection(null);
      setPicker(null);
      if (selection.ids.size && bulkScopeIsCurrent(selection.scope)) {
        if (!latestNotice.current) showNotice({ message: 'The ledger changed. Select the transactions again.' });
        if (picker && !operationInFlight.current) returnBulkFocus('notice', captureBulkFocus(true));
      }
    }
  }, [activeSelection, selection]);

  const mutate = useMutation({
    // A disconnected edit fails now instead of being sent after reconnection.
    networkMode: 'always',
    mutationFn: (request: ScopedRequest<BulkRequest>) => {
      if (!bulkScopeIsCurrent(request.scope) || !activityAccessIsCurrent()) throw new Error('The active ledger changed.');
      if (request.kind === 'undo') return undoLedgerBulkChange(client, request.undoId);
      if (request.kind === 'check') return checkLedgerCategoryUpdate(client, request.requestId);
      return applyReversibleLedgerBulkAction(client, request.operation);
    },
    onMutate: (request) => { if (bulkScopeIsCurrent(request.scope)) showNotice(null); },
    onSuccess: async (result, request) => {
      const undo = request.kind === 'undo';
      const action = request.kind === 'apply' ? request.operation.action : request.action;
      if (bulkScopeIsCurrent(request.scope)) {
        const skipped = request.kind === 'check' ? request.skipped
          : request.kind === 'apply' ? request.operation.categoryReview?.skipped ?? 0 : 0;
        const message = ledgerBulkMessage(action, { ...result, unsupported: result.unsupported + skipped }, undo);
        if (request.kind === 'undo') {
          setUndo((current) => clearHandledActivityUndo(current, request.workspace, request.undoId));
        }
        if (result.undo_id) {
          setUndo({ workspace: request.workspace, scope: request.scope, token: { kind: 'ledger', action, undoId: result.undo_id }, message });
        } else {
          showNotice({ message, scope: request.scope });
        }
        setSelection(null);
        setPicker(null);
        returnBulkFocus(result.undo_id ? 'receipt' : 'notice', operationFocus.current);
      }
      const keys = ['transactions'];
      if (action === 'tag' || action === 'untag') keys.push('tags');
      if (['categorize', 'hide', 'restore'].includes(action)) {
        keys.push('reports', 'budget', 'financial-chart', 'notifications');
      }
      await Promise.all(keys.map((key) => queryClient.invalidateQueries({ queryKey: [key] })));
    },
    onError: (error, request) => {
      if (!bulkScopeIsCurrent(request.scope)) return;
      const undo = request.kind === 'undo';
      if (!undo) setSelection(null);
      const code = (error as Error & { code?: string }).code;
      const action = request.kind === 'apply' ? request.operation.action : request.action;
      const missingTag = undo && (action === 'tag' || action === 'untag') && code === '22023';
      const missingCategory = !undo && action === 'categorize' && code === '22023';
      const staleCategorySelection = !undo && action === 'categorize' && code === '40001';
      const unavailable = undo && (code === '40001' || code === '42501');
      const checkUnavailable = request.kind === 'check' && (code === '40001' || code === '42501');
      const category = request.kind === 'apply' ? request.operation.categoryReview : null;
      const check: CategoryCheck | undefined = missingCategory || staleCategorySelection || code === '42501' ? undefined
        : request.kind === 'check' ? request : category
          ? { kind: 'check', action: 'categorize', requestId: category.requestId, skipped: category.skipped, scope: request.scope }
          : undefined;
      // The most recent ledger receipt may have been replaced by the
      // unconfirmed update. Never offer an older Undo as if it belongs to it.
      if (check) setUndo(null);
      if (request.kind === 'undo' && (missingTag || unavailable)) {
        setUndo((current) => clearHandledActivityUndo(current, request.workspace, request.undoId));
      }
      showNotice({
        scope: request.scope,
        categoryCheck: check,
        message: check ? 'Could not confirm the category change. Check its status without applying it again.'
          : checkUnavailable ? 'No current category change could be confirmed. Refresh and review the transactions.'
          : missingTag ? 'This tag is unavailable. Refresh the ledger.'
          : missingCategory ? 'This category changed or is unavailable. Refresh and select a category again.'
          : staleCategorySelection ? 'The selection changed. Refresh the ledger and review the transactions again.'
          : unavailable ? 'This change can no longer be undone. Refresh the ledger.'
          : undo
          ? 'Could not confirm the undo. You can try again.'
          : 'Could not confirm the update. Refresh the ledger before selecting transactions again.',
        error: true,
        refresh: !undo || missingTag || unavailable,
      });
      returnBulkFocus(undo && !missingTag && !unavailable ? 'receipt' : 'notice', operationFocus.current);
    },
    onSettled: () => {
      operationInFlight.current = false;
      operationFocus.current = null;
    },
  });

  function invalidateMerchantViews() {
    return Promise.all(['transactions', 'merchants', 'reports', 'budget', 'financial-chart', 'notifications', 'transaction-rule-suggestions']
      .map((key) => queryClient.invalidateQueries({ queryKey: [key] })));
  }

  const merchantMutation = useMutation({
    networkMode: 'always',
    mutationFn: async (request: ScopedRequest<MerchantRequest>) => {
      if (!bulkScopeIsCurrent(request.scope) || !activityAccessIsCurrent()) throw new Error('The active ledger changed.');
      return request.kind === 'undo'
        ? { kind: 'undo' as const, restored: await undoLedgerMerchantChange(client, request.undoId) }
        : { kind: 'apply' as const, cleared: request.change.choice.kind === 'clear',
          ...await applyLedgerMerchantChange(client, request.change) };
    },
    onMutate: (request) => { if (bulkScopeIsCurrent(request.scope)) showNotice(null); },
    onSuccess: async (result, request) => {
      if (!bulkScopeIsCurrent(request.scope)) {
        await invalidateMerchantViews();
        return;
      }
      if (result.kind === 'undo' && request.kind === 'undo') {
        setUndo((current) => clearHandledActivityUndo(current, request.workspace, request.undoId));
        showNotice({ scope: request.scope, message: `Restored merchants on ${result.restored} ${result.restored === 1 ? 'transaction' : 'transactions'}.` });
      } else if (result.kind === 'apply') {
        const { changed, unchanged, undo_id } = result;
        const action = result.cleared ? 'Cleared the merchant on' : 'Changed the merchant on';
        const message = [
          changed ? `${action} ${changed} ${changed === 1 ? 'transaction' : 'transactions'}.` : 'No merchants changed.',
          unchanged ? `${unchanged} already matched.` : '',
        ].filter(Boolean).join(' ');
        if (undo_id) setUndo({ workspace: request.workspace, scope: request.scope, token: { kind: 'merchant', undoId: undo_id }, message });
        else showNotice({ message, scope: request.scope });
      }
      setSelection(null);
      returnBulkFocus(result.kind === 'apply' && result.undo_id ? 'receipt' : 'notice', operationFocus.current);
      await invalidateMerchantViews();
    },
    onError: async (error, request) => {
      if (!bulkScopeIsCurrent(request.scope)) {
        await invalidateMerchantViews();
        return;
      }
      const stale = (error as Error & { code?: string }).code === '40001';
      if (request.kind === 'undo') {
        if (stale) setUndo((current) => clearHandledActivityUndo(current, request.workspace, request.undoId));
        showNotice({
          scope: request.scope,
          message: stale ? 'This merchant change can no longer be undone. No transactions were changed by the undo.'
            : 'Could not confirm the undo. Try again to check its result.',
          error: true,
        });
      } else {
        setSelection(null);
        showNotice({ scope: request.scope, message: stale ? 'The selection changed or is unavailable. Select the transactions again.'
          : 'Could not confirm the merchant change. Refresh before selecting transactions again.', error: true, refresh: true });
      }
      returnBulkFocus(request.kind === 'undo' && !stale ? 'receipt' : 'notice', operationFocus.current);
      await invalidateMerchantViews();
    },
    onSettled: () => { operationInFlight.current = false; operationFocus.current = null; },
  });

  function editUndoReceiptIsCurrent({ token, receipt }: EditUndoRequest) {
    return sceneConnected.current && isCurrentSession() && bulkScopeIsCurrent(receipt) &&
      queryClient.getQueryData(editedActivityKey(token)) === receipt;
  }

  function editUndoCanRun(request: EditUndoRequest) {
    const entry = latestReceiptEntries.current.edited;
    return entry?.id === request.receipt.id && entry.accountId === request.receipt.accountId &&
      entryAccessIsCurrent() && editUndoReceiptIsCurrent(request);
  }

  const editUndo = useMutation({
    networkMode: 'always',
    gcTime: 0,
    retry: false,
    meta: { refreshOnError: true },
    mutationFn: async (request: EditUndoRequest) => {
      const { receipt } = request;
      const { id, accountId, householdId, undo } = receipt;
      if (!undo || !editUndoCanRun(request)) throw new EditUndoError('retry');
      const read = new AbortController();
      editUndoRead.current = read;
      let snapshot;
      try {
        snapshot = await withRequestDeadline(async (signal) => {
          if (access?.managed) await access.monitor.verifyAfterReturn();
          if (signal.aborted || !editUndoCanRun(request)) throw new EditUndoError('retry');
          return fetchTransactionEditorSnapshot(client, id, signal);
        }, 'Could not verify this transaction.', 15_000, read);
      } catch (error) {
        const code = (error as { code?: string } | null)?.code;
        throw new EditUndoError(code === 'PGRST116' || code === '42501' ? 'unavailable' : 'retry');
      }
      if (!editUndoCanRun(request)) throw new EditUndoError('retry');
      if (snapshot.transaction.household_id !== householdId || snapshot.transaction.account_id !== accountId ||
          !isActivityEditTarget(snapshot.transaction) ||
          !sameTransactionEditorSnapshot({ transaction: { id, updated_at: undo.updatedAt }, context: undo.context }, snapshot)) {
        throw new EditUndoError('unavailable');
      }
      try {
        // Send the exact scope reviewed on the previous save. A new read
        // never grants permission to restore text to a changed audience.
        return await withRequestDeadline((signal) =>
          saveTransactionEdit(client, snapshot.transaction, undo.context, undo.patch, false, true, signal),
          'Could not confirm Undo.');
      } catch (error) {
        const code = (error as { code?: string } | null)?.code;
        throw new EditUndoError(code && DEFINITIVE_EDIT_UNDO_FAILURES.has(code) ? 'unavailable' : 'unconfirmed');
      }
    },
    onSuccess: async (result, request) => {
      if (editUndoReceiptIsCurrent(request)) {
        deliverEditedActivity(queryClient, request.token, request.receipt, result.transaction, 'undone');
        returnBulkFocus('edit', operationFocus.current);
      }
      void queryClient.invalidateQueries();
    },
    onError: async (error, request) => {
      const problem = error instanceof EditUndoError ? error.problem : 'retry';
      if (editUndoReceiptIsCurrent(request)) {
        queryClient.setQueryData<EditedActivityOutcome>(editedActivityKey(request.token), {
          ...request.receipt, undo: problem === 'retry' ? request.receipt.undo : undefined, undoProblem: problem,
        });
        returnBulkFocus('edit', operationFocus.current);
      }
      if (problem !== 'retry') void queryClient.invalidateQueries();
    },
    onSettled: () => {
      editUndoRead.current = null;
      operationInFlight.current = false;
      operationFocus.current = null;
      editUndo.reset();
    },
  });

  const busy = !workspace || linkPending || offline || mutate.isPending || merchantMutation.isPending || editUndo.isPending || searchPending ||
    (page.isFetching && !page.isFetchingNextPage) || (page.isError && !page.isFetchNextPageError);
  const actionsDisabled = busy || selectedCount === 0;
  const selectionDisabled = !selectionMode && (busy || transactions.length === 0);
  const selectedRows = useMemo(() => activeSelection?.ids.size
    ? transactions.filter(({ id }) => activeSelection.ids.has(id)) : [], [activeSelection, transactions]);
  const categoryRows = selectedRows.filter((row) => !row.has_splits && !row.parent_id && !row.transfer_pair_id);
  const categorySkipped = selectedRows.length - categoryRows.length;
  const categorySummary = categoryRows.length
    ? `${categoryRows.length} eligible. ${categorySkipped ? `${categorySkipped} skipped. ` : ''}Review status stays the same.`
    : 'Select a transaction without splits or a matched transfer.';
  const categorizeImpact = picker === 'category' ? categoryImpactContext(categoryRows, BUDGET_CURRENCY) : undefined;
  const categoryTarget = picker === 'category' && focused && !actionsDisabled && categoryRows.length === 1 && activityAccessIsCurrent()
    ? categoryRows[0] : undefined;
  const selectedSplitCount = selectedRows.filter(({ parent_id }) => parent_id !== null).length;
  const hasSelectedOriginal = selectedRows.length > selectedSplitCount;
  const reviewableRows = selectedRows.filter(({ parent_id, transfer_pair_id }) => parent_id === null && !transfer_pair_id);
  const markReviewedRows = reviewableRows.filter(({ needs_review }) => needs_review);
  const markUnreviewedRows = reviewableRows.filter(({ needs_review }) => !needs_review);
  const inReviewQueue = state.scope === 'review' || state.scope === 'assigned';
  const merchantReview = reviewBulkMerchantSelection(selectedRows);
  const merchantAccounts = (activityAccounts?.accounts ?? []).filter(({ id }) => merchantReview.countsByAccount.has(id));
  // Keep an open review mounted during a catalog refresh, with its label
  // and apply action withheld until the account is verified again.
  const merchantAccount = accounts.data?.find(({ id }) => id === merchantAccountId && merchantReview.countsByAccount.has(id));
  const merchantAccountLabel = merchantAccount && activityAccounts?.labels.get(merchantAccount.id);
  const merchantRows = merchantReview.eligible.filter(({ account_id }) => account_id === merchantAccount?.id);
  const eligibleVisibilityCount = selectedRows.filter(canBulkChangeVisibility).length;
  const selectedTagIds = new Set(selectedRows.flatMap((transaction) => transaction.tags.map((tag) => tag.id)));
  const removableTags = (tags.data ?? []).filter((tag) => selectedTagIds.has(tag.id));
  const scopeHidden = state.scope === 'hidden';

  function runBulk(request: BulkRequest) {
    if (!workspace || !activityScope || offline || !onlineManager.isOnline() || operationInFlight.current
      || !activityAccessIsCurrent()
      || (request.kind === 'check' && (!sceneConnected.current ||
        request !== latestNotice.current?.categoryCheck || !bulkScopeIsCurrent(request.scope)))
      || (request.kind === 'apply' && !request.operation.rows.length)) return false;
    operationInFlight.current = true;
    operationFocus.current = captureBulkFocus();
    setPicker(null);
    mutate.mutate({ ...request, workspace, scope: activityScope });
    return true;
  }
  function runMerchant(request: MerchantRequest) {
    if (!workspace || !activityScope || !activityAccessIsCurrent() || offline || !onlineManager.isOnline() || operationInFlight.current) return;
    operationInFlight.current = true;
    operationFocus.current = captureBulkFocus();
    setPicker(null);
    merchantMutation.mutate({ ...request, workspace, scope: activityScope });
  }
  function runUndo() {
    if (!activeUndo || activeUndo !== latestUndo.current || !bulkScopeIsCurrent(activeUndo.scope)) return;
    const { token } = activeUndo;
    if (token.kind === 'merchant') runMerchant({ kind: 'undo', undoId: token.undoId });
    else runBulk({ kind: 'undo', action: token.action, undoId: token.undoId });
  }
  function selectRows(ids: Set<string>) {
    if (!activityScope || !activityAccessIsCurrent() || !queryResult || busy) return;
    setSelection({ scope: activityScope, key: selectionKey, pages: queryResult, ids });
  }
  function toggleRow(id: string) {
    if (busy) return;
    const next = new Set(activeSelection?.ids);
    if (next.has(id)) next.delete(id);
    else if (next.size < MAX_SELECTION) next.add(id);
    else return;
    selectRows(next);
  }
  function applyAction(action: LedgerBulkOperation['action'], referenceId?: string,
    categoryReview?: LedgerBulkOperation['categoryReview']) {
    if (!activeSelection || actionsDisabled || !hasSelectedOriginal || latestSelection.current !== activeSelection
      || pickerRevision.current !== renderedPickerRevision || nextPicker !== null) return false;
    const rows = action === 'review' ? markReviewedRows : action === 'unreview' ? markUnreviewedRows
      : action === 'categorize' ? categoryRows : selectedRows;
    if (!rows.length) return false;
    return runBulk({
      kind: 'apply',
      operation: {
        action,
        rows: rows.map(({ id, updated_at }) => ({ id, updated_at })),
        expectedHidden: scopeHidden,
        referenceId,
        ...(categoryReview ? { categoryReview } : {}),
      },
    });
  }
  function applyMerchant(change: BulkMerchantChange) {
    if (actionsDisabled || !merchantAccountLabel || !activeSelection ||
      latestSelection.current !== activeSelection || operationInFlight.current ||
      pickerRevision.current !== renderedPickerRevision || change.accountId !== merchantAccount?.id) return;
    const revisions = new Map(merchantRows.map(({ id, updated_at }) => [id, updated_at]));
    if (change.rows.length !== revisions.size) return;
    for (const { id, updated_at } of change.rows) {
      if (revisions.get(id) !== updated_at) return;
      revisions.delete(id);
    }
    runMerchant({ kind: 'apply', change });
  }
  function openMerchantReview() {
    handoffPicker(merchantReview.accountId ? 'merchant' : 'merchant-account', merchantReview.accountId);
  }
  function clearFilters() {
    setState((current) => ({ ...linkedState(), scope: current.scope }));
    setSelection(null);
    setPicker(null);
    forgetLinkedFilters('accountId', 'merchantId', 'categoryId', 'startDate', 'endDate', 'mine');
  }

  function changeScope(scope: Scope) {
    if (state.scope === scope) return;
    setState((current) => ({ ...current, scope, attributedToMe: scope !== 'hidden' && current.attributedToMe }));
    if (scope === 'hidden') forgetLinkedFilters('review', 'visibility', 'mine');
    else forgetLinkedFilters('review', 'visibility');
  }

  function changeMultiFilter(name: MultiFilter, next: string[]) {
    setState((current) => ({ ...current, [name]: next }));
    const linkedParam = LINKED_MULTI_FILTERS[name];
    if (linkedParam) forgetLinkedFilters(linkedParam);
  }

  function changePeriod(period: Period, customRange: DateRange | null) {
    setState((current) => ({ ...current, period, customRange }));
    forgetLinkedFilters('startDate', 'endDate');
  }

  function changeAttribution(attributedToMe: boolean) {
    setState((current) => ({ ...current, attributedToMe }));
    forgetLinkedFilters('mine');
  }

  const options = useMemo<Record<MultiFilter, SelectOption[]>>(() => {
    const accountOptions = activityAccounts?.accounts.map((account) => {
      const label = activityAccounts.labels.get(account.id)!;
      const lastFour = account.mask?.match(/[0-9]{4}$/)?.[0];
      const sublabel = lastFour && !label.includes(`Ending in ${lastFour}`) ? `••${lastFour}` : undefined;
      return { id: account.id, label, sublabel, group: ACCOUNT_GROUP_LABELS[accountGroupKey(account)] };
    }) ?? [];
    const merchantAccountLabels = new Map(accountOptions.map(({ id, label, sublabel }) =>
      [id, sublabel ? `${label} · ${sublabel}` : label]));
    return {
      accounts: accountOptions,
      categories: (categoryTree.data ?? []).flatMap((group) =>
        group.categories.map((category) => ({ id: category.id, label: category.name, group: group.name })),
      ),
      merchants: (merchants.data ?? []).map(({ id, name, account_id }) => ({
        id, label: name, sublabel: account_id ? merchantAccountLabels.get(account_id) : undefined,
      })),
      tags: (tags.data ?? []).map((tag) => ({ id: tag.id, label: tag.name, swatch: tagColor(tag) })),
    };
  }, [activityAccounts, categoryTree.data, merchants.data, tags.data]);
  const catalogs = { accounts, categories: categoryTree, merchants, tags };
  const staleFilters = MULTI_FILTERS.flatMap((name) => {
    const catalog = catalogs[name];
    if ((name === 'accounts' && !activityAccounts) || offline || savedAssociation || !catalog.isSuccess || catalog.isFetching || catalog.isPaused || !state[name].length) return [];
    const available = new Set(options[name].map(({ id }) => id));
    const missing = new Set(state[name].filter((id) => !available.has(id)));
    return missing.size ? [{ name, missing }] : [];
  });

  function removeUnavailableFilters() {
    setState((current) => {
      const next = { ...current };
      for (const { name, missing } of staleFilters) next[name] = current[name].filter((id) => !missing.has(id));
      return next;
    });
    forgetLinkedFilters(...staleFilters.flatMap(({ name, missing }) => {
      const param = LINKED_MULTI_FILTERS[name];
      return param && missing.has(linked[param]?.toLowerCase() ?? '') ? [param] : [];
    }));
  }

  function summarizeSavedSearch(settings: ActivitySearchSettings) {
    const groups = [
      { name: 'accounts', values: settings.accountIds, singular: 'account' },
      { name: 'merchants', values: settings.merchantIds, singular: 'merchant' },
      { name: 'categories', values: settings.categoryIds, singular: 'category' },
      { name: 'tags', values: settings.tagIds, singular: 'tag' },
    ] as const;
    const denomination = settings.currency ? `${settings.currency} ` : '';
    const parts = [settings.scope === 'activity' ? null : SCOPES.find(({ value }) => value === settings.scope)?.label,
      settings.query ? `“${settings.query}”` : null,
      ...groups.flatMap(({ name, values, singular }) => values.length === 0 ? [] : [values.length === 1
        ? options[name].find(({ id }) => id === values[0])?.label ?? `1 ${singular}` : `${values.length} ${name}`]),
      settings.startDate && settings.endDate ? `${settings.startDate} – ${settings.endDate}`
        : settings.period !== 'all' ? LEDGER_PERIODS.find(({ value }) => value === settings.period)?.label : null,
      settings.direction === 'all' ? null : DIRECTIONS.find(({ value }) => value === settings.direction)?.label,
      settings.minCents !== null && settings.minCents === settings.maxCents ? `Exactly ${denomination}${formatLedgerBound(settings.minCents)}`
        : settings.minCents !== null && settings.maxCents !== null ? `${denomination}${formatLedgerBound(settings.minCents)}–${formatLedgerBound(settings.maxCents)}`
        : settings.minCents !== null ? `At least ${denomination}${formatLedgerBound(settings.minCents)}`
          : settings.maxCents !== null ? `At most ${denomination}${formatLedgerBound(settings.maxCents)}` : settings.currency ?? null,
      settings.attributedToMe ? 'Attributed to me' : null,
    ].filter(Boolean);
    return parts.length ? parts.join(' · ') : 'All activity';
  }

  function applySavedSearch(saved: SavedActivitySearch, settings: ActivitySearchSettings) {
    if (!householdId || !workspace || currentWorkspace.current !== workspace) return;
    setAppliedSearch({ ...saved, settings, workspace, householdId });
    setState(savedFilterState(settings));
    changeSearch(settings.query, true);
    setSelection(null);
    setPicker(null);
    setOpenSheet(null);
    setShowFilters(false);
    clearSearchNotice();
    forgetLinkedFilters(...LINK_KEYS);
  }
  const selectedMulti = MULTI_FILTERS.find((name) => name === openSheet);
  const catalog = selectedMulti ? catalogs[selectedMulti] : null;
  const accountCatalogUnavailable = selectedMulti === 'accounts' && !activityAccounts;
  const catalogUnavailable = accountCatalogUnavailable || Boolean(catalog && (catalog.isPending || catalog.isError || catalog.isPaused));
  const selectedMultiProps = selectedMulti && !catalogUnavailable ? {
    title: FILTER_LABELS[selectedMulti],
    options: options[selectedMulti],
    selected: state[selectedMulti],
    onChange: (next: string[]) => changeMultiFilter(selectedMulti, next),
    searchPlaceholder: `Search ${selectedMulti}`,
  } : null;

  function openFilter(filter: FilterName) {
    if (!desktopFilters || filter === 'amount' || filter === 'period') {
      setOpenSheet(filter);
      return;
    }
    const trigger = filterRefs.current[filter];
    trigger?.measureInWindow((x, y, width, height) => {
      if (filterRefs.current[filter] !== trigger || !width || !height) return;
      setAnchor({ x, y, width, height });
      setOpenSheet(filter);
    });
  }
  function closeFilter() {
    setOpenSheet(null);
    setAnchor(null);
    if (Platform.OS === 'web' && typeof window !== 'undefined' && openSheet) {
      const filter = openSheet;
      // Clearing the last value in a picker can remove its opening chip.
      window.requestAnimationFrame(() => focusReturnedControl({
        opener: filterRefs.current[filter],
        fallback: () => filtersTrigger.current,
      }));
    }
  }

  const periodLabel = state.customRange ? `${state.customRange.start} – ${state.customRange.end}`
    : LEDGER_PERIODS.find(({ value }) => value === state.period)!.label;
  const directionLabel = DIRECTIONS.find(({ value }) => value === state.direction)!.label;
  const amountActive = Boolean(state.amount.min || state.amount.max || state.amount.currency);
  const denomination = state.amount.currency ? `${state.amount.currency} ` : '';
  const amountLabel = minCents !== null && minCents === maxCents ? `Exactly ${denomination}${formatLedgerBound(minCents)}`
    : minCents !== null && maxCents !== null ? `${denomination}${formatLedgerBound(minCents)}–${formatLedgerBound(maxCents)}`
    : minCents !== null ? `${denomination}${formatLedgerBound(minCents)}+`
      : maxCents !== null ? `≤ ${denomination}${formatLedgerBound(maxCents)}` : state.amount.currency ?? 'Amount and currency';
  const exactCurrency = exactAmount?.marked ? exactAmount.currency : state.amount.currency;
  const referenceErrors = [categoryTree, merchants, tags].filter((query) => query.isError);
  const selectAllLimit = Math.min(transactions.length, MAX_SELECTION);
  const multiFilters = MULTI_FILTERS.filter((name) => !accountActivity || name !== 'accounts').map((name) => {
    const selected = state[name];
    const title = FILTER_LABELS[name];
    const label = selected.length === 0 ? title
      : selected.length === 1 ? options[name].find(({ id }) => id === selected[0])?.label ?? `${title} (1)`
        : `${title} (${selected.length})`;
    return { name, label, active: selected.length > 0 };
  });
  const refinements: Refinement[] = [
    ...multiFilters.filter(({ active }) => active).map(({ name, label }) => ({
      name, label, title: FILTER_LABELS[name].toLowerCase(), clear: () => changeMultiFilter(name, []),
    })),
    ...(state.period !== 'all' || state.customRange ? [{
      name: 'period' as const, label: periodLabel, title: 'date', clear: () => changePeriod('all', null),
    }] : []),
    ...(state.direction !== 'all' ? [{
      name: 'direction' as const, label: directionLabel, title: 'type', clear: () => setState((current) => ({ ...current, direction: 'all' })),
    }] : []),
    ...(amountActive ? [{
      name: 'amount' as const, label: amountLabel, title: state.amount.currency ? 'amount and currency' : 'amount',
      clear: () => setState((current) => ({ ...current, amount: { min: '', max: '' } })),
    }] : []),
    ...(state.attributedToMe ? [{
      name: 'attributed-to-me' as const, label: 'Attributed to me', title: 'attribution', clear: () => changeAttribution(false),
    }] : []),
  ];
  const filterCount = refinements.length;
  const narrowed = filterCount > 0;
  // A cached result can remain visible while a new observer verifies it. Keep
  // its aggregate out of the summary until that check finishes.
  const unverifiedCache = page.isStale && !page.isFetchedAfterMount;
  const hasResultContext = Boolean(accountActivity || search || narrowed || state.scope !== 'activity');
  const searchConflict = Boolean(hasResultContext || searchInput || appliedSearch || selectionMode || picker || openSheet || savedSearchesVisible || showFilters);
  const searchOffer = focused && offeredSearch && activityScope && sameActivityScope(offeredSearch.scope, activityScope) ? offeredSearch : null;
  useEffect(() => {
    if (offeredSearch && !searchOffer) setOfferedSearch(null);
    const title = searchOffer && offeredSearchHeading.current;
    if (!title || !activityAccessIsCurrent()) return;
    if (Platform.OS === 'web') title.focus();
    else AccessibilityInfo.sendAccessibilityEvent(title, 'focus');
  }, [offeredSearch, searchOffer]);

  useEffect(() => {
    const intent = workspaceSearchId ?? (!accountActivity && rawParams.focusSearch === '1' ? '1' : undefined);
    if (!intent) { handledSearchFocus.current = undefined; return; }
    if (handledSearchFocus.current === intent || !focused || linkPending || !activityScope || !activityAccessIsCurrent()) return;
    handledSearchFocus.current = intent;
    navigation.setParams({ focusSearch: undefined });
    const text = workspaceSearchId ? consumeActivitySearch?.(workspaceSearchId) : undefined;
    if (text && (searchConflict || operationInFlight.current)) {
      setOfferedSearch({ text, scope: activityScope });
      return;
    }
    setOfferedSearch(null);
    if (text) changeSearch(text, true);
    searchField.current?.focus();
  }, [accountActivity, rawParams.focusSearch, workspaceSearchId, focused, linkPending, navigation, consumeActivitySearch, activityScope, searchConflict]);

  function respondToSearchOffer(replace: boolean) {
    if (!searchOffer || !activityAccessIsCurrent() || (replace && operationInFlight.current)) return;
    setOfferedSearch(null);
    if (replace) {
      forgetLinkedFilters(...LINK_KEYS);
      resetSearchView(undefined, searchOffer.text);
    }
    searchField.current?.focus();
  }
  const summarizeResults = Boolean(hasResultContext && !selectionMode && !busy && !overlappingSplits &&
    !notice?.refresh && !page.isPlaceholderData && !unverifiedCache && (page.isSuccess || page.isFetchNextPageError));
  const resultSummary = useMemo(() => summarizeResults && transactions.length ? ledgerResultSummary(transactions) : null,
    [summarizeResults, transactions]);
  const resultsIncomplete = page.hasNextPage || page.isFetchNextPageError;
  const loadingLedger = (linkPending || waitsForCalendar || page.isPending) && !calendarFailed && !offline && !invalidLink;
  const showEmptyImport = compactEntryActions && canImport && !entryBlocked && !hasResultContext &&
    !searchPending && !savedAssociation && !selectionMode && !transactions.length && !!queryResult &&
    !offline && !loadingLedger && page.isSuccess && !page.isError && !page.isFetching && !page.isPlaceholderData &&
    !unverifiedCache && !resultsIncomplete;
  const importPlacement = showEmptyImport ? 'empty' : compactEntryActions ? 'menu' : 'header';
  const availableImport = useRef<typeof importPlacement | null>(null);
  availableImport.current = focused && canImport && !entryBlocked ? importPlacement : null;

  function openImport(opener: unknown) {
    if (entryBlocked || !canImport || availableImport.current !== importPlacement || !sceneConnected.current ||
        !isCurrentSession() || !entryAccessIsCurrent() ||
        (showEmptyImport && latestSearchInput.current.trim() !== search)) return;
    if (compactEntryActions) setEntryActionsOpen(false);
    // The menu closes when its control opens the modal. Keep its trigger as
    // the opener and use the current layout to recover from reflow on return.
    openModal('/import', importPlacement === 'menu' ? entryActionsTrigger.current : opener,
      () => (availableImport.current && availableImport.current !== 'menu' ? importTrigger.current : null) ??
        entryActionsTrigger.current ?? heading.current);
  }

  const updatingLedger = !offline && !invalidLink && (loadingLedger || searchPending ||
    (page.isFetching && !page.isFetchingNextPage));
  const keepSummarySpace = updatingLedger && (searchPending || hasResultContext) && summaryHeight > 0;
  const filteredEmpty = Boolean((narrowed || search) && queryResult && !transactions.length &&
    !offline && !updatingLedger && !page.isFetching && !page.isError && !resultsIncomplete);
  // The controls can scroll independently on a phone. Put the single reset
  // beside an empty result when a collapsed filter is the only restriction.
  const clearInLedger = filteredEmpty && layout.stackSearchControls && !showFilters &&
    narrowed && !search && !staleFilters.length && state.scope === 'activity';
  const settledResults = focused && householdId && hasResultContext && queryResult && !busy && !page.isFetching &&
    page.isSuccess && !resultsIncomplete && !page.isPlaceholderData && !unverifiedCache && !overlappingSplits &&
    !notice?.refresh && !staleFilters.length
    ? { householdId, updatedAt: page.dataUpdatedAt, rows: transactions } : null;
  const verifyReceipts = online && accountActivityReady && (!access?.managed || access.status === 'ready');
  const recordingCorrection = scopedEdit?.id === scopedRecording?.id ? scopedEdit : null;
  useEffect(() => {
    if (!recordingReceiptToken || !activityScope || !scopedRecording || !recordingCorrection ||
        scopedRecording.accountId === recordingCorrection.accountId) return;
    // Remember the verified destination even after the separate edit notice
    // is dismissed or replaced by an edit to a different entry.
    queryClient.setQueryData<RecordedActivityOutcome>(recordedActivityKey(recordingReceiptToken), (current) => {
      if (current?.entry?.id !== recordingCorrection.id || !sameActivityScope(current, activityScope) ||
          (current.completedAt ?? 0) > (recordingCorrection.completedAt ?? 0)) return current;
      return { ...current, entry: { ...current.entry, accountId: recordingCorrection.accountId }, completedAt: recordingCorrection.completedAt };
    });
  }, [activityScope, queryClient, recordingCorrection, recordingReceiptToken, scopedRecording]);
  const recordedReceipt = useActivityReceiptEntry(client, activityScope,
    recordingCorrection ?? (scopedRecording ? { ...scopedRecording, completedAt: recordingOutcome?.completedAt } : null),
    verifyReceipts, settledResults);
  const editedReceipt = useActivityReceiptEntry(client, activityScope, scopedEdit, verifyReceipts, settledResults);
  const recordedAccount = !recordedReceipt.missing ? entryAccounts?.eligible.find(({ id }) =>
    id === (recordedReceipt.row?.account_id ?? recordingCorrection?.accountId ?? scopedRecording?.accountId)) : undefined;
  const recordedEntry = recordedAccount ? scopedRecording : undefined;
  const recordedTransfer = Boolean(recordedEntry?.destinationAccountId &&
    (!recordedReceipt.row || recordedReceipt.row.transfer_pair_id));
  const recordedDestination = recordedTransfer ? entryAccounts?.eligible.find(({ id }) => id === recordedEntry?.destinationAccountId) : undefined;
  const reviewableBalances = [recordedAccount, recordedDestination].filter((account) => canReviewManualActivityBalance(account, session?.user.id));
  const latestBalanceAccounts = useRef<AccountRow[]>([]);
  latestBalanceAccounts.current = focused ? reviewableBalances : [];
  const editedAccountId = editedReceipt.row?.account_id ?? scopedEdit?.accountId;
  const editedEntry = focused && scopedEdit?.result && editedAccountId && !editedReceipt.missing &&
    activityAccounts?.accounts.some(({ id }) => id === editedAccountId) ? { ...scopedEdit, result: scopedEdit.result, accountId: editedAccountId } : null;
  const canUndoEdit = Boolean(scopedEdit?.undo && editedEntry?.accountId === scopedEdit.accountId);
  // Editing a just-recorded transaction should leave one place to reopen
  // it. Keep the original balance shortcuts on the latest confirmation.
  const combinedReceipt = Boolean(editedEntry && recordedEntry?.id === editedEntry.id);
  const editViewLabel = editedEntry?.result === 'moved' ? 'View moved transaction'
    : editedEntry?.result === 'undone' ? (recordedEntry && !combinedReceipt ? 'View restored transaction' : 'View transaction')
    : 'View updated transaction';
  const latestReceiptEntries = useRef<{ recorded?: ConfirmedEntry; edited?: ConfirmedEntry }>({});
  latestReceiptEntries.current = focused ? {
    recorded: !combinedReceipt && recordedEntry && recordedAccount ? { id: recordedEntry.id, accountId: recordedAccount.id } : undefined,
    edited: editedEntry ?? undefined,
  } : {};
  const excludedByFilters = '. Outside your filters.';
  // Give the message its own line on phones. Reserve room for the close
  // target beside the text only, leaving the full row for follow-up actions.
  const compactConfirmation = !layout.showControlLabels;
  const confirmationSurface = `mx-4 mb-2 gap-1 rounded-xl border border-mint-200 bg-mint-50 py-2 pl-3 dark:border-mint-900 dark:bg-mint-950/50 ${compactConfirmation
    ? 'pr-3' : 'flex-row items-center pr-1'}`;
  const confirmationMessage = `min-w-0 flex-row gap-2 ${compactConfirmation ? 'min-h-9 items-start pr-10' : 'basis-[220px] grow shrink items-center'}`;
  const showSavedMark = !layout.stackSearchControls;
  const confirmationActions = `min-w-0 max-w-full flex-row flex-wrap items-center gap-1 ${compactConfirmation ? '' : 'shrink'}`;
  const confirmationClose = `h-11 w-11 shrink-0 items-center justify-center rounded-full hover:bg-mint-100 dark:hover:bg-mint-900 ${FOCUS} ${CONTROL_FEEDBACK} ${compactConfirmation
    ? 'absolute right-0 top-0' : ''}`;
  const balanceNote = recordedAccount && (
    <Text className="text-xs leading-4 text-mint-950 dark:text-mint-100">
      {layout.stackSearchControls && recordedAccount.is_manual && !recordedTransfer
        ? recordedAccount.visibility === 'family' ? 'Shared balance unchanged.' : 'Balance unchanged.'
        : recordedActivityBalanceNote(recordedAccount, recordedTransfer)}
    </Text>
  );
  const balanceActions = reviewableBalances.map((account) => {
    const name = activityAccounts?.labels.get(account.id) ?? account.name;
    const label = recordedTransfer ? (account.id === recordedAccount?.id ? 'Source balance' : 'Destination balance') : 'Review balance';
    return <BulkButton key={account.id} disabled={!focused || editUndo.isPending}
      label={name === account.name ? label : `${label} · ${name}`}
      accessibilityLabel={`Review balance for ${name}`} onPress={(event) => {
        const latest = latestBalanceAccounts.current.find(({ id }) => id === account.id);
        if (operationInFlight.current || !latest || !session || !entryAccessIsCurrent()) return;
        const params = canConfirmManualAccountBalance(latest, session.user.id)
          ? { id: latest.id, focus: 'balance' } : { id: latest.id };
        openModal({ pathname: '/account/[id]', params }, event.currentTarget, () => heading.current);
      }} />;
  });
  const recordedToken = recordedEntry ? recordingReceiptToken : null;
  const updatedToken = editedEntry ? editedEntryToken : null;
  const revealed = useRef<{ recorded?: string; edited?: string }>({});
  useLayoutEffect(() => {
    if (!focused) return;
    const freshSave = recordedToken && revealed.current.recorded !== recordedToken;
    const freshEdit = updatedToken && revealed.current.edited !== updatedToken;
    if (freshSave || freshEdit) controls.current?.scrollTo({ y: 0, animated: false });
    if (recordedToken) revealed.current.recorded = recordedToken;
    if (updatedToken) revealed.current.edited = updatedToken;
  }, [focused, recordedToken, updatedToken]);

  function beginActivityEdit(id: string, accountId: string) {
    if (!activityScope) return;
    const completed = queryClient.getQueryData<EditedActivityOutcome>(editedActivityKey(editToken));
    if (completed?.result && sameActivityScope(completed, activityScope) && (completed.removedBy === undefined || !editedEntry)) {
      if (previousEditToken) queryClient.removeQueries({ queryKey: editedActivityKey(previousEditToken), exact: true });
      setPreviousEditToken(editToken);
    } else if (editToken) queryClient.removeQueries({ queryKey: editedActivityKey(editToken), exact: true });
    const token = globalThis.crypto?.randomUUID?.() ?? `edit-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    queryClient.setQueryData<EditedActivityOutcome>(editedActivityKey(token), { ...activityScope, id, accountId });
    setEditToken(token);
    return token;
  }

  function runEditUndo() {
    if (!canUndoEdit || !editedEntryToken || !scopedEdit || operationInFlight.current) return;
    const request = { token: editedEntryToken, receipt: scopedEdit };
    if (!editUndoCanRun(request)) return;
    operationInFlight.current = true;
    operationFocus.current = captureBulkFocus();
    editUndo.mutate(request);
  }

  function openTransaction(item: TransactionPage['transactions'][number], opener: unknown) {
    // Text changes can arrive before the ledger renders its pending state.
    if (latestSearchInput.current.trim() !== search || !activityAccessIsCurrent() || operationInFlight.current) return;
    const id = inReviewQueue || (scopeHidden && !item.is_hidden) ? item.parent_id ?? item.id : item.id;
    const activityEdit = id === item.id && item.household_id === activityScope?.householdId &&
      activityAccounts?.accounts.some((account) => account.id === item.account_id) && isActivityEditTarget(item)
      ? beginActivityEdit(id, item.account_id) : undefined;
    openModal({ pathname: '/transaction/[id]', params: { id, ...(activityEdit ? { activityEdit } : {}) } }, opener,
      () => (search ? searchField.current : null) ?? heading.current);
  }

  function searchIsFocused() {
    return searchField.current !== null && typeof document !== 'undefined' &&
      document.activeElement === (searchField.current as unknown);
  }

  const keepSearchFocus = Platform.OS === 'web' ? {
    onMouseDown(event: MouseEvent) {
      if (event.button === 0 && searchIsFocused()) event.preventDefault();
    },
  } : {};

  function removeRefinement(clear: () => void) {
    // Return keyboard focus from the disappearing control. A reader still
    // typing in search can continue without moving their caret.
    if (Platform.OS === 'web' && !searchIsFocused()) filtersTrigger.current?.focus();
    clear();
  }

  const canRefresh = Boolean(focused && workspace && activityQueryEnabled && !offline && !searchPending &&
    !selectionMode && !mutate.isPending && !merchantMutation.isPending && !editUndo.isPending &&
    (!savedAssociation || !savedSearchNeedsReview) && (!access?.managed || access.status === 'ready'));
  const refreshDisabled = !canRefresh || page.isFetching;

  function refreshTransactions() {
    if (refreshDisabled || operationInFlight.current || latestSelection.current ||
        latestSearchInput.current.trim() !== search || !entryAccessIsCurrent()) return;
    void page.refetch({ cancelRefetch: false });
  }

  const currentPaging = manualPaging.current && focused && activityScope && !offline && !overlappingSplits &&
    manualPaging.current.key === selectionKey && sameActivityScope(manualPaging.current.scope, activityScope) &&
    // An append must keep the loaded prefix. A replacement can change which row is new.
    manualPaging.current.pages.every((loaded, index) => queryResult?.[index] === loaded) &&
    activityAccessIsCurrent() && isCurrentSession()
    ? manualPaging.current : null;
  const finishedPaging = currentPaging && !page.isPlaceholderData && (page.isSuccess || page.isFetchNextPageError) &&
    (queryResult?.length ?? 0) > currentPaging.pages.length ? currentPaging : null;
  const pagingEnd = finishedPaging && !page.hasNextPage ? finishedPaging.control : null;
  const firstAdded = finishedPaging?.opener ? transactions[finishedPaging.rows] : undefined;

  function loadMoreTransactions(control?: PagingControl) {
    if (offline || latestSearchInput.current.trim() !== search || overlappingSplits || !page.hasNextPage || page.isFetching) return;
    if (control) {
      if (!activityScope || !focused || !isCurrentSession() || !activityAccessIsCurrent()) return;
      const target = control === 'summary' ? summaryPagingControl.current : footerPagingControl.current;
      const node = target as unknown as HTMLElement | null;
      const opener = Platform.OS === 'web' && typeof document !== 'undefined' && node === document.activeElement ? node : null;
      stopPagingFocus(manualPaging.current);
      manualPaging.current = {
        control, scope: activityScope, key: selectionKey, pages: [...(queryResult ?? [])], rows: transactions.length, opener,
      };
    }
    void page.fetchNextPage({ cancelRefetch: false });
  }

  function pagingFocusOpener(request: ManualPaging) {
    const opener = request.opener;
    if (!opener || manualPaging.current !== request || !sceneConnected.current ||
      !isCurrentSession() || !activityAccessIsCurrent() || latestSearchInput.current.trim() !== search ||
      document.visibilityState !== 'visible') return null;
    const active = document.activeElement;
    return !active || active === opener || active === document.body || active === document.documentElement ? opener : null;
  }

  function approximatePagingLocation({ index, averageItemLength }: { index: number; averageItemLength: number }) {
    if (!finishedPaging?.jump || !pagingFocusOpener(finishedPaging) || !Number.isFinite(averageItemLength) || averageItemLength <= 0) return;
    ledgerList.current?.getScrollResponder()?.scrollTo({ y: index * averageItemLength, animated: false });
  }

  useLayoutEffect(() => {
    if (!currentPaging || !sceneConnected.current || !activityAccessIsCurrent() || !isCurrentSession()) {
      stopPagingFocus(manualPaging.current);
      manualPaging.current = null;
      return;
    }
    if (!finishedPaging) return;
    const request = finishedPaging;
    function finish() {
      stopPagingFocus(request);
      if (!pagingEnd && manualPaging.current === request) manualPaging.current = null;
    }
    if (!pagingFocusOpener(request)) { finish(); return; }
    if (request.jump && request.jump.id !== firstAdded?.id) { finish(); return; }
    if (request.jump?.retry !== undefined) return;

    const sectionIndex = firstAdded ? sections.findIndex(({ key }) => key === firstAdded.date) : -1;
    const itemIndex = sections[sectionIndex]?.data.findIndex(({ id }) => id === firstAdded?.id) ?? -1;
    const jump: PagingJump | undefined = firstAdded && sectionIndex >= 0 && itemIndex >= 0
      ? request.jump ?? { id: firstAdded.id, attempts: 0 } : undefined;
    request.jump = jump;
    function focusNewRow() {
      const opener = pagingFocusOpener(request);
      if (!opener) { finish(); return; }
      const row = firstAddedRow.current as unknown as HTMLElement | null;
      const action = row?.querySelector('button, [role="button"], [role="checkbox"]');
      if (action && focusReturnedControl({ opener: action, fallback: () => null, replaceFocus: opener }, document) === 'focused') {
        finish();
        return;
      }
      const list = ledgerList.current;
      // A section can be outside the mounted window. After an estimated jump,
      // give the virtualized list time to measure and mount the target row.
      if (list && jump && jump.attempts < pagingJumpAttempts) {
        if (!jump.release) {
          // A footer can unmount during the scroll. Watch for a later reader
          // interaction even when focus is temporarily on the document body.
          const cancel = () => stopPagingFocus(request);
          const events = ['focusin', 'pointerdown', 'wheel', 'keydown', 'visibilitychange'] as const;
          for (const event of events) document.addEventListener(event, cancel, true);
          jump.release = () => { for (const event of events) document.removeEventListener(event, cancel, true); };
        }
        jump.attempts++;
        jump.retry = setTimeout(() => {
          jump.retry = undefined;
          focusNewRow();
        }, pagingJumpDelay);
        list.scrollToLocation({ sectionIndex, itemIndex, viewPosition: 0.35, animated: false });
        return;
      }
      finish();
      if (!pagingEnd && document.activeElement === opener) return;
      const continuation = request.control === 'summary' ? summaryPagingControl.current : footerPagingControl.current;
      focusReturnedControl({ opener: continuation, fallback: () => ledgerView.current, replaceFocus: opener }, document);
    }
    focusNewRow();
  });

  function pagingControl(control: PagingControl) {
    const atEnd = pagingEnd === control;
    const loading = page.isFetchingNextPage;
    const retry = page.isFetchNextPageError;
    const label = atEnd ? 'All transactions loaded' : retry ? 'Retry loading more transactions'
      : control === 'summary' ? 'Load more matching transactions' : 'Load more transactions';
    return (
      <Pressable ref={control === 'summary' ? summaryPagingControl : footerPagingControl}
        accessibilityRole={atEnd ? 'text' : 'button'} accessibilityLabel={label}
        accessibilityState={{ busy: loading }} aria-busy={loading}
        tabIndex={Platform.OS === 'web' && atEnd ? -1 : undefined}
        onBlur={Platform.OS === 'web' ? (event) => {
          const next = (event as unknown as FocusEvent).relatedTarget;
          const request = manualPaging.current;
          if (request?.control === control && next && next !== document.body && next !== document.documentElement) stopPagingFocus(request);
        } : undefined}
        onPress={atEnd ? undefined : () => loadMoreTransactions(control)}
        className={`min-h-11 justify-center rounded-lg px-2 ${atEnd ? '' : 'hover:bg-mint-100 dark:hover:bg-mint-900'} ${FOCUS}`}>
        <Text accessibilityLiveRegion="polite" aria-live="polite" className="text-xs font-semibold text-mint-800 dark:text-mint-200">
          {atEnd ? label : loading ? 'Loading more…' : retry ? 'Retry load' : control === 'summary' ? 'Load more' : label}
        </Text>
      </Pressable>
    );
  }

  const ledgerColumns = layout.showColumns && !scopeHidden;
  const filterChips = (
    <>
      {multiFilters.map(({ name, label, active }) => (
        <FilterChip
          key={name}
          ref={(node) => { filterRefs.current[name] = node; }}
          testID={`filter-chip-${name}`}
          label={label}
          active={active}
          onPress={() => openFilter(name)}
        />
      ))}
      <FilterChip
        ref={(node) => { filterRefs.current.period = node; }}
        testID="filter-chip-period"
        label={periodLabel}
        active={state.period !== 'all' || state.customRange !== null}
        onPress={() => openFilter('period')}
      />
      <FilterChip
        ref={(node) => { filterRefs.current.direction = node; }}
        testID="filter-chip-direction"
        label={directionLabel}
        active={state.direction !== 'all'}
        onPress={() => openFilter('direction')}
      />
      <FilterChip
        ref={(node) => { filterRefs.current.amount = node; }}
        testID="filter-chip-amount"
        label={amountLabel}
        active={amountActive}
        onPress={() => openFilter('amount')}
      />
      {!scopeHidden && (state.attributedToMe || accounts.data?.some(({ visibility }) => visibility === 'family')) ? (
        <FilterChip showChevron={false} label="Attributed to me" testID="filter-chip-attributed-to-me" active={state.attributedToMe}
          onPress={() => changeAttribution(!state.attributedToMe)} />
      ) : null}
    </>
  );

  const visibleScopes = SCOPES.filter(({ value }) => value !== 'assigned' || state.scope === 'assigned' ||
    accounts.data?.some(({ visibility }) => visibility === 'family'));
  const wrapScopes = layout.wrapFamilyScopes && visibleScopes.length === 4;
  const scopes = (
    <View className={`min-w-0 flex-row gap-0.5 rounded-xl bg-ink-200/60 p-0.5 dark:bg-ink-900 ${wrapScopes ? 'flex-wrap' : 'sm:self-start'}`}>
      {visibleScopes.map(({ value, label }) => (
        <Pressable
          key={value}
          accessibilityRole="button" accessibilityLabel={label}
          accessibilityState={{ selected: state.scope === value }}
          aria-pressed={state.scope === value}
          testID={`transactions-scope-${value}`}
          onPress={() => changeScope(value)}
          className={`min-h-11 items-center justify-center rounded-lg ${phoneMinimumTarget} ${compactTarget} ${wrapScopes
            ? 'basis-[48%] grow px-1'
            : 'flex-1 px-1.5 sm:min-w-[68px] sm:flex-initial sm:px-2.5'} ${segmentSurface(state.scope === value)}`}
        >
          <Text className={`text-center text-xs font-semibold sm:text-sm ${segmentLabel(state.scope === value)}`}>
            {!layout.showFullScopeLabels && value === 'review' ? 'Review'
              : !layout.showFullScopeLabels && value === 'assigned' ? 'Assigned' : label}
          </Text>
        </Pressable>
      ))}
    </View>
  );
  const directionProps = {
    title: 'Type',
    options: DIRECTIONS,
    value: state.direction,
    onChange: (direction: Direction) => setState((value) => ({ ...value, direction })),
  };

  // Account access can change in place. Keep all hooks above the loading and denial states.
  // Keep a complete first entry below its date while the independent controls scroll.
  const firstSection = sections[0];
  const firstRow = firstSection?.data[0];
  const resultSizeKey = JSON.stringify([workspace, firstSection?.key, firstRow?.id, activityWidth, textScale]);
  const measuredResult = resultSize?.key === resultSizeKey ? resultSize : undefined;
  const resultHeight = (measuredResult?.date ?? 20 + 20 * textScale) + (measuredResult?.row ?? 28 + 44 * textScale);
  const controlHeight = Math.max(Platform.OS === 'android' ? 48 : 44, 24 + 22 * textScale);
  const compactHeight = isCompact && availableHeight > 0;
  const cramped = compactHeight && availableHeight < controlHeight + resultHeight;
  const controlsFloor = Math.min(controlHeight, availableHeight / 2);
  const controlsBudget = Math.max(controlsFloor, availableHeight - resultHeight);
  const controlsHeight = compactHeight ? clippedTop + Math.min(availableHeight * 0.78, controlsBudget) : '78%';
  const filterHeight = Math.max(64, Math.min(126, (compactHeight ? availableHeight : height) * 0.22));

  function measureResult(part: 'date' | 'row', height: number) {
    const size = Math.ceil(height);
    if (size <= 0) return;
    setResultSize((current) => {
      if (current?.key !== resultSizeKey) return { key: resultSizeKey, [part]: size };
      return current[part] === size ? current : { ...current, [part]: size };
    });
  }

  useLayoutEffect(() => {
    if (!accountActivityReady || !focused || !editingSearch || showFilters || typeof controlsHeight !== 'number') return;
    const { refinements, toolbar, inputEnd } = searchBox.current;
    const bottom = refinements + toolbar + inputEnd;
    if (inputEnd && bottom > controlsHeight) controls.current?.scrollTo({ y: bottom - controlsHeight, animated: false });
  }, [accountActivityReady, controlsHeight, editingSearch, focused, showFilters]);

  useLayoutEffect(() => {
    const request = nativeResultFocus;
    if (!request || latestNativeResultFocus.current !== request) return;
    const finish = () => {
      if (latestNativeResultFocus.current !== request) return;
      latestNativeResultFocus.current = null;
      setNativeResultFocus(null);
    };
    const accessIsCurrent = () => {
      const scope = currentActivityScope.current;
      return sceneConnected.current && scope !== null && sameActivityScope(request.scope, scope) &&
        isCurrentSession() && activityAccessIsCurrent();
    };
    if (!activityQueryEnabled || !focused || showFilters || request.key !== resultFocusKey ||
        searchInput.trim() !== search || !accessIsCurrent()) {
      finish();
      return;
    }
    // The current section can unmount while a submitted search loads. Use
    // the heading from the committed rows or the settled empty result.
    if (updatingLedger || page.isPlaceholderData) return;
    if (!queryResult || (!firstSection && (offline || page.isError))) {
      finish();
      return;
    }
    if (!resultHeading) return;
    const frame = requestAnimationFrame(() => {
      if (latestNativeResultFocus.current === request && latestSearchInput.current.trim() === search && accessIsCurrent()) {
        AccessibilityInfo.sendAccessibilityEvent(resultHeading, 'focus');
      }
      finish();
    });
    return () => cancelAnimationFrame(frame);
  }, [access?.revision, access?.status, activityQueryEnabled, firstSection, focused, isCurrentSession, nativeResultFocus,
    offline, page.isError, page.isPlaceholderData, queryResult, resultFocusKey, resultHeading, search, searchInput,
    sessionScope, showFilters, updatingLedger, workspace]);

  const accountHeader = accountActivity ? <ModalHeader title="Account activity" titleRef={heading}
    subtitle={accountActivityLabel} backLabel={accountActivity.fromImport ? 'Back to import' : accountActivityReady ? 'Back to account' : undefined}
    onClose={accountActivityReady || accountActivity.fromImport ? accountActivity.back : accountActivity.close} /> : null;
  if (accountActivity && !accountActivityReady) {
    const retry = () => { void Promise.all([accounts.refetch(), profile.refetch()]); };
    return (
      <SafeAreaView edges={['top', 'left', 'right', 'bottom']} className="flex-1 bg-ink-50 dark:bg-ink-950">
        {accountHeader}
        {entryOffline ? <ErrorNotice message="Reconnect to load this account’s activity." />
          : accounts.isError || profile.isError ? <ErrorNotice message="This account’s activity couldn’t load." onRetry={retry} />
            : !accountActivityChecked ? <Loading label="Checking account access…" />
              : <ErrorNotice message="This account is no longer available." />}
      </SafeAreaView>
    );
  }

  function closeEntryActions() {
    setEntryActionsOpen(false);
    returnBulkFocus('entry-actions');
  }

  const showSelectionIcon = compactEntryActions ? !selectionMode : !phoneToolbar || layout.shortPhoneActions || selectionMode;
  const selectionAction = (
    <Pressable key="select" accessibilityRole="button" accessibilityLabel={selectionMode ? 'Exit transaction selection' : 'Select transactions'}
      ref={selectionMode ? selectionExit : undefined}
      accessibilityState={{ selected: selectionMode, disabled: selectionDisabled }}
      aria-pressed={selectionMode} disabled={selectionDisabled}
      onPress={() => {
        if (selectionDisabled) return;
        if (selectionMode) {
          setSelection(null);
          if (compactEntryActions) closeEntryActions();
        } else {
          selectRows(new Set());
          if (compactEntryActions) {
            setEntryActionsOpen(false);
            returnBulkFocus('selection-exit');
          }
        }
      }}
      className={`min-h-11 min-w-11 flex-row items-center justify-center gap-1.5 rounded-xl border disabled:opacity-50 ${toolbarControlWidth} ${phoneMinimumTarget} ${compactTarget} ${FOCUS} ${CONTROL_FEEDBACK} ${selectionMode
        ? 'border-mint-300 bg-mint-100 dark:border-mint-800 dark:bg-mint-950'
        : 'border-ink-200 bg-white hover:bg-ink-100 dark:border-ink-800 dark:bg-ink-900 dark:hover:bg-ink-800'}`}>
      {showSelectionIcon ? (
        <Ionicons name={selectionMode ? 'close-outline' : 'checkbox-outline'} size={18}
          color={selectionMode ? colors.accent : colors.text} accessible={false} aria-hidden />
      ) : null}
      {compactEntryActions || (phoneToolbar ? !layout.shortPhoneActions : showToolbarLabels) ? (
        <Text className="min-w-0 shrink text-center text-sm font-semibold text-ink-800 dark:text-ink-100">
          {selectionMode ? 'Done' : compactEntryActions ? 'Select transactions' : 'Select'}
        </Text>
      ) : null}
    </Pressable>
  );
  const entryAddAction = !accountActivity || filteredAccountId ? (
    <Pressable key="add" onPress={(event) => openAddEntry(event.currentTarget)}
      accessibilityRole="button" accessibilityLabel={addLabel}
      disabled={entryBlocked} accessibilityState={{ disabled: entryBlocked }}
      className={`min-h-11 min-w-11 max-w-full flex-row items-center justify-center gap-1 ${primarySurface} disabled:opacity-60 ${primaryInsetFocus} ${compactEntryActions || phoneToolbar || layout.compactRows ? 'rounded-2xl' : 'rounded-full'} ${compactEntryActions || phoneToolbar
        ? 'flex-1 px-2 py-1' : layout.compactRows ? 'px-2 py-2' : 'px-2.5 py-2'} ${phoneMinimumTarget} ${compactTarget}`}>
      {!layout.compactRows || ((compactEntryActions || phoneToolbar) && !layout.shortPhoneActions) ? (
        <Ionicons name={setup === 'hidden' ? 'eye-outline' : 'add'} size={18} color={colors.onPrimary} accessible={false} aria-hidden />
      ) : null}
      <Text className={`min-w-0 shrink text-center text-sm font-display web:font-bold ${primaryText}`}>{setup === 'hidden' ? addLabel : compactEntryActions && (layout.shortPhoneActions || selectionMode)
        ? setup ? 'Add account' : 'Add' : isCompact || layout.showAddLabel ? addLabel : setup ? 'Account' : 'Add'}</Text>
    </Pressable>
  ) : null;
  const entryControl = `min-h-11 min-w-11 max-w-full flex-row items-center justify-center gap-1.5 rounded-xl border border-ink-200 bg-white px-2.5 py-2 hover:bg-ink-100 disabled:opacity-60 dark:border-ink-800 dark:bg-ink-900 dark:hover:bg-ink-800 ${phoneMinimumTarget} ${compactTarget} ${compactEntryActions ? 'web:!px-[8px] web:!py-[6px]' : ''} ${FOCUS} ${CONTROL_FEEDBACK}`;
  const refreshAction = (
    <Pressable accessibilityRole="button" accessibilityLabel="Refresh transactions"
      disabled={refreshDisabled} accessibilityState={{ disabled: refreshDisabled, busy: page.isRefetching }} aria-busy={page.isRefetching}
      onPress={refreshTransactions} {...keepSearchFocus} className={entryControl}>
      {page.isRefetching && motionAllowed ? <ActivityIndicator color={colors.accent} size={18} />
        : <Ionicons name={page.isRefetching ? 'hourglass-outline' : 'refresh'} size={18}
          color={page.isRefetching ? colors.accent : colors.textMuted} accessible={false} aria-hidden />}
      {compactEntryActions || showEntryLabels ? <Text className="min-w-0 shrink text-sm font-semibold text-ink-800 dark:text-ink-100">
        {page.isRefetching ? 'Refreshing…' : 'Refresh'}
      </Text> : null}
    </Pressable>
  );
  const importAction = !accountActivity && (canImport || entryBlocked) ? (
    <Pressable ref={importTrigger} accessibilityRole="button" accessibilityLabel="Import transactions"
      disabled={entryBlocked} accessibilityState={{ disabled: entryBlocked }}
      onPress={(event) => openImport(event.currentTarget)} className={showEmptyImport
        ? `min-h-11 min-w-11 max-w-full flex-row items-center justify-center gap-2 rounded-xl border border-mint-300 bg-mint-50 px-3 py-2 hover:bg-mint-100 active:bg-mint-200 dark:border-mint-800 dark:bg-mint-950 dark:hover:bg-mint-900 dark:active:bg-mint-800 ${phoneMinimumTarget} ${compactTarget} ${FOCUS}`
        : entryControl}>
      {(compactEntryActions || showEntryLabels) && (!showEmptyImport || !narrowText) ? <Ionicons name="cloud-upload-outline"
        size={18} color={showEmptyImport ? colors.accent : colors.textMuted} accessible={false} aria-hidden /> : null}
      <Text className="min-w-0 shrink text-center text-sm font-semibold text-ink-800 dark:text-ink-100 web:[overflow-wrap:anywhere]">
        {compactEntryActions || showEntryLabels ? 'Import transactions' : 'Import'}
      </Text>
    </Pressable>
  ) : null;

  const header = (
      <ScrollView ref={controls} testID="activity-controls" keyboardShouldPersistTaps="handled" nestedScrollEnabled
        style={{ maxHeight: controlsHeight, flexGrow: 0 }} alwaysBounceVertical={false}>
        <View className={isCompact && !accountActivity ? `${compactPageRow} px-4 ${shortLandscape ? 'py-2' : 'pt-4 pb-2'} ${compactEntryActions ? 'web:!px-[16px] web:!gap-[6px]' : ''}` : `flex-row flex-wrap items-center justify-between gap-y-2 pb-3 pt-3 sm:pt-5 ${layout.compactRows ? 'gap-x-1 px-3' : 'gap-x-3 px-4'}`}>
          {!accountActivity ? (
            <Text ref={heading} tabIndex={-1} accessibilityRole="header" aria-level={1} className={isCompact ? compactHeading : `min-w-0 max-w-full grow font-display web:font-bold tracking-[-0.8px] text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere] ${layout.compactRows ? 'text-xl' : 'text-2xl sm:text-3xl'}`}>
              Transactions
            </Text>
          ) : null}
          {!accountActivity ? <ProfileShortcut placement="header" current="transactions" /> : null}
          <View testID="transaction-entry-actions"
            className={`${isCompact && !shortLandscape ? 'w-full' : 'ml-auto justify-end'} max-w-full flex-row flex-wrap ${compactEntryActions || phoneToolbar ? 'items-stretch gap-1.5 web:!gap-[6px]' : layout.compactRows ? 'items-center gap-1' : 'items-center gap-2'}`}>
            {compactEntryActions || phoneToolbar || shortLandscape ? entryAddAction : null}
            {compactEntryActions ? (
              <Pressable ref={entryActionsTrigger} accessibilityRole="button" accessibilityLabel="Activity actions"
                accessibilityState={{ expanded: entryActionsOpen }} aria-expanded={entryActionsOpen}
                aria-controls={entryActionsOpen ? 'activity-entry-tools' : undefined}
                onPress={() => setEntryActionsOpen((open) => !open)} {...keepSearchFocus}
                {...(entryActionsOpen ? inlineEscape(closeEntryActions) : {})} className={entryControl}>
                <Text className="min-w-0 shrink text-center text-sm font-semibold text-ink-800 dark:text-ink-100">Actions</Text>
                {!layout.shortPhoneActions ? <Ionicons name={entryActionsOpen ? 'chevron-up' : 'chevron-down'} size={14}
                  color={colors.textMuted} accessible={false} aria-hidden /> : null}
              </Pressable>
            ) : refreshAction}
            {!compactEntryActions ? importAction : null}
            {(compactEntryActions ? selectionMode : phoneToolbar) ? selectionAction : null}
            {!compactEntryActions && !phoneToolbar && !shortLandscape ? entryAddAction : null}
          </View>
        </View>
        {compactEntryActions && entryActionsOpen ? (
          <View nativeID="activity-entry-tools" accessibilityLabel="Activity actions" role="group" {...inlineEscape(closeEntryActions)}
            className="mx-4 mb-2 flex-row flex-wrap gap-1.5 rounded-2xl border border-ink-200 bg-ink-100/60 p-1.5 dark:border-ink-800 dark:bg-ink-900 web:!mx-[16px]">
            {refreshAction}
            {showEmptyImport ? null : importAction}
            {!selectionMode ? selectionAction : null}
          </View>
        ) : null}

        {recordedEntry && recordedAccount && !combinedReceipt ? (
          <View className={confirmationSurface}>
            <View className={confirmationMessage}>
              {showSavedMark ? <SavedMark small /> : null}
              <View className="min-w-0 flex-1">
                <Text role="status" accessibilityLiveRegion="polite" className="text-sm font-medium text-mint-950 dark:text-mint-100">
                  {(recordedTransfer ? 'Transfer recorded' : 'Transaction recorded') + (recordedReceipt.outsideFilters ? excludedByFilters : '')}
                </Text>
                {balanceNote}
              </View>
            </View>
            <View className={confirmationActions}>
              <BulkButton primary label={recordedTransfer ? 'View transfer' : 'View transaction'} disabled={false} onPress={(event) => {
                const current = latestReceiptEntries.current.recorded;
                if (!entryAccessIsCurrent() || current?.id !== recordedEntry.id || current.accountId !== recordedAccount.id) return;
                const activityEdit = !recordedTransfer && (!recordedReceipt.row || isActivityEditTarget(recordedReceipt.row))
                  ? beginActivityEdit(recordedEntry.id, recordedAccount.id) : undefined;
                openModal({ pathname: '/transaction/[id]', params: { id: recordedEntry.id, ...(activityEdit ? { activityEdit } : {}) } },
                  event.currentTarget, () => heading.current);
              }} />
              {balanceActions}
            </View>
            <Pressable accessibilityRole="button" accessibilityLabel="Dismiss confirmation"
              className={confirmationClose}
              onPress={() => {
                if (confirmationToken) queryClient.removeQueries({ queryKey: recordedActivityKey(confirmationToken), exact: true });
                setConfirmationToken(null);
                if (pendingRecording?.entry) {
                  queryClient.removeQueries({ queryKey: recordedActivityKey(pendingRecordingToken), exact: true });
                  setPendingRecordingToken(null);
                }
                if (!heading.current) return;
                if (Platform.OS === 'web') heading.current.focus();
                else AccessibilityInfo.sendAccessibilityEvent(heading.current, 'focus');
              }}>
              <Ionicons name="close" size={18} color={colors.accent} accessible={false} aria-hidden />
            </Pressable>
          </View>
        ) : null}

        {editedEntry?.result ? (
          <View className={confirmationSurface}>
            <View className={confirmationMessage}>
              {showSavedMark ? <SavedMark small /> : null}
              <View className="min-w-0 flex-1">
                <Text ref={editReceiptStatus} tabIndex={-1} role="status" accessibilityLiveRegion="polite"
                  className="text-sm font-medium text-mint-950 dark:text-mint-100">
                  {editedEntry.undoProblem ? EDIT_UNDO_PROBLEMS[editedEntry.undoProblem]
                    : EDIT_CONFIRMATIONS[editedEntry.result] + (editedReceipt.outsideFilters ? excludedByFilters : '')}
                </Text>
                {combinedReceipt ? balanceNote : null}
              </View>
            </View>
            <View className={confirmationActions}>
              {canUndoEdit ? <BulkButton outlined label={editUndo.isPending ? 'Undoing…' : 'Undo edit'}
                disabled={!online || mutate.isPending || merchantMutation.isPending || editUndo.isPending} onPress={runEditUndo} /> : null}
              <BulkButton primary label={editViewLabel} disabled={!online || editUndo.isPending} onPress={(event) => {
                const current = latestReceiptEntries.current.edited;
                if (operationInFlight.current || !entryAccessIsCurrent() || queryClient.getQueryData(editedActivityKey(editedEntryToken)) !== scopedEdit ||
                    current?.id !== editedEntry.id || current.accountId !== editedEntry.accountId) return;
                const activityEdit = beginActivityEdit(editedEntry.id, editedEntry.accountId);
                openModal({ pathname: '/transaction/[id]', params: { id: editedEntry.id, ...(activityEdit ? { activityEdit } : {}) } }, event.currentTarget,
                  () => (search ? searchField.current : null) ?? heading.current);
              }} />
              {combinedReceipt ? balanceActions : null}
            </View>
            <Pressable accessibilityRole="button" accessibilityLabel="Dismiss update confirmation"
              disabled={editUndo.isPending} className={confirmationClose}
              onPress={() => {
                if (operationInFlight.current || queryClient.getQueryData(editedActivityKey(editedEntryToken)) !== scopedEdit) return;
                if (editToken) queryClient.removeQueries({ queryKey: editedActivityKey(editToken), exact: true });
                if (previousEditToken) queryClient.removeQueries({ queryKey: editedActivityKey(previousEditToken), exact: true });
                setEditToken(null);
                setPreviousEditToken(null);
                const target = (search ? searchField.current : null) ?? heading.current;
                if (!target) return;
                if (Platform.OS === 'web') target.focus();
                else AccessibilityInfo.sendAccessibilityEvent(target, 'focus');
              }}>
              <Ionicons name="close" size={18} color={colors.accent} accessible={false} aria-hidden />
            </Pressable>
          </View>
        ) : null}

        {entryMessage ? (
          <View className="mx-4 mb-2 flex-row flex-wrap items-center gap-x-2">
            <Text role="status" accessibilityLiveRegion="polite" testID="transaction-entry-status"
              className="min-w-0 flex-1 basis-[180px] text-sm text-ink-600 dark:text-ink-300 web:[overflow-wrap:anywhere]">
              {entryMessage}
            </Text>
            {!entryOffline && !entryChecking ? <BulkButton label="Check accounts again" disabled={false} onPress={() => {
              if (entryAccessIsCurrent()) void Promise.all([accounts.refetch({ cancelRefetch: false }), profile.refetch({ cancelRefetch: false })]);
            }} /> : null}
          </View>
        ) : null}

        {session && householdId && profile.isSuccess && !profile.isPaused ? (
          <>
            {!profile.isPlaceholderData ? <ManualRecordingCheck householdId={householdId} className="mx-4 mb-2" /> : null}
            <RecentManualRemoval client={client} viewerId={session.user.id} householdId={householdId} online={online} heading={heading} activityScope={activityScope}
              accounts={accounts.isSuccess && !accounts.isFetching && !accounts.isPaused && !accounts.isPlaceholderData ? accounts.data : undefined} />
          </>
        ) : null}
        {searchOffer ? (
          <View className="mx-4 mb-2 gap-2 rounded-lg border border-mint-200 bg-mint-50 px-3 py-2 dark:border-mint-900 dark:bg-mint-950/50">
            <Text ref={offeredSearchHeading} tabIndex={Platform.OS === 'web' ? -1 : undefined}
              accessibilityRole="header" aria-level={2} className="text-sm font-medium text-mint-950 dark:text-mint-100">
              Replace your current search and clear its filters?
            </Text>
            <View className="flex-row flex-wrap gap-2">
              <BulkButton label="Start new search" disabled={operationInFlight.current} onPress={() => respondToSearchOffer(true)} />
              <BulkButton label="Keep current search" disabled={false} onPress={() => respondToSearchOffer(false)} />
            </View>
          </View>
        ) : null}
        <View testID="transaction-refinements" onLayout={({ nativeEvent }) => { searchBox.current.refinements = nativeEvent.layout.y; }}
          className={`gap-2 px-4 pb-2 ${compactEntryActions ? 'web:!px-[16px] web:!gap-[6px]' : ''} ${shortLandscape
          ? 'flex-row flex-wrap items-center' : layout.inlineScopes ? 'flex-row items-center gap-4' : ''}`}>
          {scopes}
          <View testID="transaction-search-toolbar"
            onLayout={({ nativeEvent }) => { searchBox.current.toolbar = nativeEvent.layout.y; }}
            className={`min-w-0 gap-2 ${stackSearchControls ? '' : phoneToolbar ? 'flex-row items-stretch' : 'flex-row items-center'} ${shortLandscape
              ? 'max-w-full basis-[260px] grow shrink web:basis-[min(100%,16.25rem)]' : layout.inlineScopes ? 'flex-1' : ''}`}>
            <View testID="transaction-search-field" onLayout={({ nativeEvent: { layout } }) => { searchBox.current.inputEnd = layout.y + layout.height; }}
              className={`min-h-11 min-w-0 flex-row items-center gap-1.5 rounded-xl border border-field-outline bg-white px-2.5 dark:bg-ink-900 ${stackSearchControls ? '' : 'flex-1'} ${compactEntryActions ? 'web:!min-h-[44px] web:!px-[8px] web:!gap-[6px]' : ''}`}>
              <Ionicons aria-hidden name="search-outline" size={18} color={colors.textMuted} accessible={false} />
              <TextInput
                ref={searchField}
                accessibilityLabel="Search transactions"
                {...(Platform.OS === 'android' ? { underlineColorAndroid: 'transparent' } : {})}
                role="searchbox"
                {...(searchInput ? inlineEscape(clearSearch) : {})}
                value={searchInput}
                onChangeText={changeSearch}
                onFocus={() => { setEditingSearch(true); setNativeResultFocus(null); }}
                onBlur={() => setEditingSearch(false)}
                onSubmitEditing={({ nativeEvent }) => submitSearch(nativeEvent.text)}
                returnKeyType="search"
                submitBehavior="submit"
                blurOnSubmit={false}
                autoCorrect={false}
                placeholder={layout.showAddLabel && !shortLandscape ? 'Search transactions' : 'Search'}
                placeholderTextColor={colors.textMuted}
                maxLength={160}
                autoCapitalize="none"
                className={`min-h-11 min-w-0 flex-1 rounded-lg px-1 py-1 text-base text-ink-900 dark:text-ink-50 ios:min-h-[44px] android:min-h-[48px] ${searchControlFocus} ${compactEntryActions ? 'web:!min-h-[44px] web:!py-[4px]' : ''}`}
              />
              {searchInput ? (
                <Pressable
                  onPress={clearSearch}
                  accessibilityRole="button"
                  accessibilityLabel="Clear transaction search"
                  {...keepSearchFocus}
                  className={`h-11 w-11 shrink-0 items-center justify-center rounded-lg ${phoneMinimumTarget} ${compactEntryActions ? 'web:!h-[44px] web:!w-[44px]' : ''} ${searchControlFocus}`}
                >
                  <Ionicons name="close-circle" size={17} color={colors.textMuted} accessible={false} aria-hidden />
                </Pressable>
              ) : null}
            </View>
            <View className="min-w-0 flex-row gap-2">
              <Pressable
                ref={filtersTrigger}
                accessibilityRole="button"
                accessibilityLabel={`Transaction filters${filterCount ? `, ${filterCount} active` : ''}`}
                testID="transaction-filters"
                accessibilityState={{ expanded: showFilters }}
                aria-expanded={showFilters}
                onPress={() => {
                  revealFilters.current = !showFilters;
                  setShowFilters((visible) => !visible);
                }}
                {...keepSearchFocus}
                className={`min-h-11 min-w-11 flex-row items-center justify-center gap-1.5 rounded-xl border ${toolbarControlWidth} ${phoneMinimumTarget} ${compactTarget} ${FOCUS} ${CONTROL_FEEDBACK} ${showFilters || narrowed
                  ? 'border-mint-300 bg-mint-100 dark:border-mint-800 dark:bg-mint-950'
                  : 'border-ink-200 bg-white hover:bg-ink-100 dark:border-ink-800 dark:bg-ink-900 dark:hover:bg-ink-800'}`}
              >
                <Ionicons name="options-outline" size={18} color={showFilters || narrowed ? colors.accent : colors.text} accessible={false} aria-hidden />
                {showFilterLabel ? <Text className="min-w-0 shrink text-center text-sm font-semibold text-ink-800 dark:text-ink-100">Filters</Text> : null}
                {filterCount > 0 && layout.showControlLabels ? <View className="min-w-5 items-center rounded-full bg-mint-800 px-1 py-0.5 dark:bg-mint-300">
                  <Text className="text-xs font-semibold tabular-nums text-white dark:text-ink-950">{filterCount}</Text>
                </View> : null}
              </Pressable>
              {!accountActivity ? <Pressable
                ref={savedSearchTrigger}
                accessibilityRole="button"
                accessibilityLabel="Saved searches"
                accessibilityState={{ disabled: !workspace || offline }}
                disabled={!workspace || offline}
                onPress={() => setSavedSearchesVisible(true)}
                className={`min-h-11 min-w-11 flex-row items-center justify-center gap-1.5 rounded-xl border disabled:opacity-50 ${toolbarControlWidth} ${phoneMinimumTarget} ${compactTarget} ${FOCUS} ${CONTROL_FEEDBACK} ${savedAssociation
                  ? 'border-mint-300 bg-mint-100 dark:border-mint-800 dark:bg-mint-950'
                  : 'border-ink-200 bg-white hover:bg-ink-100 dark:border-ink-800 dark:bg-ink-900 dark:hover:bg-ink-800'}`}
              >
                <Ionicons name={savedAssociation ? 'bookmark' : 'bookmark-outline'} size={18}
                  color={savedAssociation ? colors.accent : colors.text} accessible={false} aria-hidden />
                {showToolbarLabels && !phoneToolbar && !shortLandscape ? <Text className="text-sm font-semibold text-ink-800 dark:text-ink-100">
                  {layout.showControlLabels ? 'Saved searches' : 'Saved'}
                </Text> : null}
              </Pressable> : null}
              {!compactEntryActions && !phoneToolbar ? selectionAction : null}
            </View>
          </View>
        </View>

        {exactAmount && workspace && (!access?.managed || access.status === 'ready') && !invalidLink && !linkPending && !selectionMode ? (
          <View className="mx-4 mb-1 self-start">
            <BulkButton label={['Find exact amount', exactCurrency ?? (exactAmount.marked ? 'Across currencies' : null),
              exactAmount.direction === 'income' ? 'Money in' : exactAmount.direction === 'expense' ? 'Money out' : null]
              .filter(Boolean).join(' · ')}
              disabled={false} onPress={applyExactAmount} />
          </View>
        ) : null}

        {/* Keep the button in the web tab order after the search field loses focus. */}
        {cramped && !showFilters && (Platform.OS === 'web' || editingSearch || searchInput) ? (
          <View className="mx-4 mb-2 self-start">
            <BulkButton label="Show results" disabled={false} onPress={showResults} {...keepSearchFocus} />
          </View>
        ) : null}

        {state.scope === 'review' && !selectionMode && !invalidLink ? (
          <Pressable accessibilityRole="button" accessibilityLabel="Open Weekly review"
            onPress={(event) => openModal('/review', event.currentTarget, () => heading.current)}
            className={`mx-4 mb-1 min-h-11 self-start justify-center rounded-lg px-2 ${FOCUS}`}>
            <Text className="text-sm font-medium text-mint-800 dark:text-mint-200">Open Weekly review</Text>
          </Pressable>
        ) : null}
        {showFilters ? (
          <ScrollView keyboardShouldPersistTaps="handled" className="mx-4 mb-1 grow-0 rounded-xl border border-ink-200/80 bg-white dark:border-ink-800 dark:bg-ink-900"
            onLayout={({ nativeEvent }) => {
              if (!revealFilters.current) return;
              revealFilters.current = false;
              // Show results sits below the panel's border and padding.
              const panelActionHeight = controlHeight + 9;
              const roomAboveAction = typeof controlsHeight === 'number' ? controlsHeight - clippedTop - panelActionHeight : 56;
              const inset = clippedTop + Math.min(56, Math.max(0, roomAboveAction));
              controls.current?.scrollTo({ y: Math.max(0, nativeEvent.layout.y - inset), animated: motionAllowed });
            }}
            style={{ maxHeight: filterHeight }}
            contentContainerClassName="flex-row flex-wrap items-center gap-1.5 p-2" nestedScrollEnabled>
            {isCompact ? <BulkButton label="Show results" disabled={false} onPress={showResults} {...keepSearchFocus} /> : null}
            {narrowed ? <BulkButton label="Clear filters" disabled={false} onPress={() => removeRefinement(clearFilters)} {...keepSearchFocus} /> : null}
            {filterChips}
          </ScrollView>
        ) : null}
        {savedAssociation && !linkPending ? (
          <Text accessibilityLiveRegion="polite" numberOfLines={2}
            className="mx-4 mb-1 text-sm font-medium text-mint-800 dark:text-mint-200">
            Saved search · {savedAssociation.name}
          </Text>
        ) : null}
        {narrowed && !showFilters ? (
          <View className="mb-2 flex-row items-center gap-1.5 pl-4 pr-2">
            <ScrollView horizontal keyboardShouldPersistTaps="handled" className="min-w-0 flex-1"
              contentContainerClassName="flex-row items-center gap-1.5">
              {refinements.map(({ name, label, title, clear }) => (
                <View key={name} className="max-w-[215px] shrink-0 flex-row items-center rounded-xl border border-mint-200 bg-mint-50 dark:border-mint-900 dark:bg-mint-950">
                  {name === 'attributed-to-me' ? (
                    <Text className="min-w-0 shrink pl-2.5 text-xs font-semibold text-mint-900 dark:text-mint-200">{label}</Text>
                  ) : (
                    <Pressable
                      ref={(node) => { filterRefs.current[name] = node; }}
                      testID={`edit-filter-${name}`}
                      accessibilityRole="button"
                      accessibilityLabel={`Edit ${title} filter: ${label}`}
                      onPress={() => openFilter(name)}
                      className={`min-h-11 min-w-0 shrink flex-row items-center gap-1 rounded-l-xl pl-2.5 pr-1 hover:bg-mint-100 dark:hover:bg-mint-900 ${FOCUS}`}>
                      <Text numberOfLines={name === 'accounts' ? 2 : 1} className="min-w-0 shrink text-xs font-semibold text-mint-900 dark:text-mint-200 sm:text-sm">{label}</Text>
                      <Ionicons name="chevron-down" size={12} color={colors.accent} accessible={false} aria-hidden />
                    </Pressable>
                  )}
                  <Pressable testID={`remove-filter-${name}`} onPress={() => removeRefinement(clear)}
                    {...keepSearchFocus}
                    accessibilityRole="button" accessibilityLabel={`Remove ${title} filter: ${label}`}
                    className={`h-11 w-11 shrink-0 items-center justify-center rounded-r-xl hover:bg-mint-100 dark:hover:bg-mint-900 ${FOCUS}`}>
                    <Ionicons name="close" size={16} color={colors.accent} accessible={false} aria-hidden />
                  </Pressable>
                </View>
              ))}
            </ScrollView>
            {clearInLedger ? null : (
              <BulkButton label="Clear filters" disabled={false} onPress={() => removeRefinement(clearFilters)} {...keepSearchFocus} />
            )}
          </View>
        ) : null}
        {activeUndo ? (
          <View className="mx-4 mb-2 flex-row items-center gap-1.5 rounded-xl border border-mint-200 bg-mint-50 pl-3 pr-1 dark:border-mint-900 dark:bg-mint-950/50">
            <Text ref={bulkReceipt} tabIndex={-1} role="status" accessibilityLiveRegion="polite"
              className="min-w-0 flex-1 py-2 text-sm text-mint-900 dark:text-mint-100">{activeUndo.message}</Text>
            <BulkButton label="Undo" disabled={offline || mutate.isPending || merchantMutation.isPending} onPress={runUndo} />
            <Pressable accessibilityRole="button" accessibilityLabel="Dismiss undo for transaction update"
              onPress={() => { setUndo(null); returnBulkFocus('heading'); }} className={`h-11 w-11 items-center justify-center rounded-lg ${FOCUS}`}>
              <Ionicons name="close" size={16} color={colors.textMuted} accessible={false} aria-hidden />
            </Pressable>
          </View>
        ) : null}
        {notice && (!notice.scope || bulkScopeIsCurrent(notice.scope)) && (
          <View
            className={`mx-4 mb-2 flex-row items-center gap-2 rounded-xl border px-3 py-2 ${notice.error
              ? 'border-red-200 bg-red-50 dark:border-red-900 dark:bg-red-950/50'
              : 'border-mint-200 bg-mint-50 dark:border-mint-900 dark:bg-mint-950/50'}`}
          >
            <Text ref={bulkNotice} tabIndex={-1} role={notice.error ? 'alert' : 'status'} accessibilityLiveRegion="polite"
              className={`min-w-0 flex-1 text-sm ${notice.error
              ? 'text-red-800 dark:text-red-100'
              : 'text-mint-900 dark:text-mint-100'}`}>
              {notice.message}
            </Text>
            {notice.categoryCheck && activityScope && sameActivityScope(notice.categoryCheck.scope, activityScope) ? (
              <BulkButton label="Check update" disabled={offline || mutate.isPending || merchantMutation.isPending}
                onPress={() => { if (notice.categoryCheck) runBulk(notice.categoryCheck); }} />
            ) : notice.refresh && !invalidLink && !waitsForCalendar ? (
              <BulkButton label="Refresh" disabled={offline || page.isFetching}
                onPress={() => {
                  if (dismissNotice(notice)) void Promise.all([page.refetch(), tags.refetch(), categoryTree.refetch()]);
                }} />
            ) : null}
            <Pressable
              onPress={() => { dismissNotice(notice); }}
              accessibilityRole="button"
              accessibilityLabel="Dismiss transaction update"
              className={`h-11 w-11 items-center justify-center rounded-lg ${FOCUS}`}
            >
              <Ionicons name="close" size={16} color={colors.textMuted} aria-hidden accessible={false} />
            </Pressable>
          </View>
        )}

        {offlineMessage && !entryOffline ? <ErrorNotice message={offlineMessage} /> : null}
        {!offline && referenceErrors.length ? (
          <ErrorNotice
            message="Some transaction details or filters could not load."
            onRetry={() => void Promise.all(referenceErrors.map((query) => query.refetch()))}
          />
        ) : null}
        {invalidLink ? (
          <View>
            <ErrorNotice message="This Activity link includes an invalid account, filter or date range." />
            <View className="mx-4 self-start">
              <BulkButton label="Clear link filters" disabled={false} onPress={() => {
                setState(linkedState());
                changeSearch('', true);
                setAppliedSearch(null);
                forgetLinkedFilters(...LINK_KEYS);
              }} />
            </View>
          </View>
        ) : calendarFailed ? (
          <ErrorNotice message="Could not load the reporting time zone." onRetry={() => profile.refetch()} />
        ) : savedSearchFailed ? (
          <View className="gap-1">
            <ErrorNotice message={savedSearchNeedsReview ? 'This saved search changed or one of its filters is unavailable.'
              : 'Could not load this saved search.'}
              onRetry={offline || savedSearchNeedsReview || page.isFetching ? undefined : () => { void page.refetch(); }} />
            <View className="mx-4 flex-row flex-wrap gap-1">
              <BulkButton label="Open saved searches" disabled={offline} onPress={() => setSavedSearchesVisible(true)} />
              <BulkButton label="Leave saved search" disabled={false} onPress={() => {
                setAppliedSearch(null);
                changeSearch(searchInput, true);
                setSelection(null);
                setPicker(null);
              }} />
            </View>
          </View>
        ) : !linkPending && !waitsForCalendar && !offline && page.isError && !page.isFetchNextPageError ? (
          <ErrorNotice message="Could not load transactions." onRetry={() => void page.refetch()} />
        ) : overlappingSplits && !offline ? (
          <ErrorNotice message="A split changed while loading transactions. Refresh to see updated totals."
            onRetry={page.isFetching ? undefined : () => void page.refetch()} />
        ) : null}

        {resultSummary ? (
          <View testID="activity-result-summary"
            onLayout={({ nativeEvent }) => setSummaryHeight(nativeEvent.layout.height)}
            className="mx-4 mb-2 flex-row flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-mint-200/80 bg-mint-50 px-2.5 py-1.5 dark:border-mint-900 dark:bg-mint-950/50">
            <Text accessibilityLiveRegion="polite" className="text-xs font-semibold tabular-nums text-mint-900 dark:text-mint-100">
              {resultSummary.count} {resultSummary.count === 1 ? 'match' : 'matches'}{resultsIncomplete ? ' loaded' : ''}
            </Text>
            {resultSummary.totals.map(({ currency, pending, cents }) => (
              <Text key={`${currency}:${pending}`} className="max-w-full text-xs text-ink-600 dark:text-ink-300">
                {pending ? 'Pending net' : 'Posted net'} · {currency ? `${currency} ` : ''}
                <Text className="font-semibold tabular-nums text-ink-900 dark:text-ink-50">
                  {cents === null ? (currency ? 'unavailable' : 'currency unavailable') : formatTransactionAmount(cents, currency)}
                </Text>
              </Text>
            ))}
            {resultsIncomplete || pagingEnd === 'summary' ? pagingControl('summary') : null}
          </View>
        ) : keepSummarySpace ? (
          <View testID="transaction-summary-pending" style={{ minHeight: summaryHeight }} className="mx-4 mb-2 justify-center px-2.5">
            <Text accessibilityLiveRegion="polite" className="text-xs font-medium text-ink-600 dark:text-ink-300">
              {searchPending ? 'Searching transactions…' : 'Updating transactions…'}
            </Text>
          </View>
        ) : null}

      </ScrollView>
  );

  const wideLedgerBorder = 'border-ink-200 dark:border-ink-800';

  return (
    <SafeAreaView edges={accountActivity ? ['top', 'left', 'right', 'bottom'] : ['top', 'left', 'right']} className="flex-1 bg-ink-50 dark:bg-ink-950">
      {accountHeader}
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' && isCompact ? 'padding' : undefined}
        className="min-h-0 flex-1">
      <View ref={workspaceView} testID="activity-workspace" className="w-full max-w-[1272px] min-h-0 flex-1 self-center"
        style={webHeight === undefined ? undefined : { maxHeight: webHeight }}
        onLayout={({ nativeEvent: { layout } }) => setContentSize({ width: layout.width, height: layout.height })}>
        {Platform.OS === 'web' ? <View testID="activity-text-scale" pointerEvents="none" aria-hidden className="absolute h-px w-4 opacity-0"
          onLayout={({ nativeEvent }) => setWebTextScale(nativeEvent.layout.width / 16)} /> : null}
        {/* Keep the ledger scrollable even with a long confirmation or enlarged text. */}
        {header}
        <View ref={ledgerView} testID="transaction-ledger" role={Platform.OS === 'web' ? 'region' : undefined}
          aria-label="Transaction results" tabIndex={Platform.OS === 'web' ? -1 : undefined}
          accessibilityState={{ busy: updatingLedger }} aria-busy={updatingLedger}
          className={`min-h-0 flex-1 overflow-hidden ${isWide && !filteredEmpty ? 'mx-4 mb-3' : ''}`}>
          {ledgerColumns && (transactions.length > 0 || loadingLedger) ? (
            <View className={`flex-row items-center gap-2.5 rounded-t-2xl border bg-white px-4 py-2.5 dark:bg-ink-900 ${wideLedgerBorder}`}>
              <Text className="min-w-0 flex-1 pl-[46px] text-xs font-semibold text-ink-600 dark:text-ink-300">Transaction</Text>
              <Text style={{ width: ledgerColumnWidths.category }} className="text-xs font-semibold text-ink-600 dark:text-ink-300">Category</Text>
              <Text style={{ width: ledgerColumnWidths.account }} className="text-xs font-semibold text-ink-600 dark:text-ink-300">Account</Text>
              <Text style={{ width: ledgerColumnWidths.amount }} className="text-right text-xs font-semibold text-ink-600 dark:text-ink-300">Amount</Text>
            </View>
          ) : null}

          {loadingLedger ? (
            <View accessibilityLabel="Loading transactions" className={`gap-4 border-x border-b bg-white px-4 py-4 dark:bg-ink-900 ${wideLedgerBorder} ${isCompact
              ? 'mx-4 mt-3 rounded-2xl border-t' : ledgerColumns ? 'rounded-b-2xl' : 'rounded-2xl border-t'}`}>
              {[0, 1, 2, 3, 4].map((index) => (
                <View key={index} className="flex-row items-center gap-3 px-2">
                  <Skeleton className="h-9 w-9" rounded="full" />
                  <View className="min-w-0 flex-1 gap-2">
                    <Skeleton className="h-4 max-w-40" />
                    <Skeleton className="h-3 max-w-56" />
                  </View>
                  <Skeleton className="h-4 w-16" />
                </View>
              ))}
            </View>
          ) : queryResult ? (
            <SectionList
              ref={Platform.OS === 'web' ? (list) => { ledgerList.current = list; } : undefined}
              key={JSON.stringify([workspace, query.queryKey])}
              sections={searchPending ? [] : sections}
              extraData={activeSelection}
              keyExtractor={(transaction) => transaction.id}
              keyboardShouldPersistTaps="handled"
              refreshControl={Platform.OS !== 'web' && motionAllowed && canRefresh ? (
                <RefreshControl refreshing={page.isRefetching} onRefresh={refreshTransactions}
                  tintColor={colors.accent} colors={[colors.accent]} />
              ) : undefined}
              // A pinned date must leave room for the complete focused purchase.
              stickySectionHeadersEnabled={!cramped}
              style={{ flex: 1, minHeight: 0 }}
              contentContainerStyle={{ paddingHorizontal: isCompact ? 16 : 0, paddingBottom: 32 }}
              onEndReached={() => {
                if (!page.isFetchNextPageError) loadMoreTransactions();
              }}
              onEndReachedThreshold={0.4}
              onScrollToIndexFailed={Platform.OS === 'web' ? approximatePagingLocation : undefined}
              renderSectionHeader={({ section }) => (
                <View onLayout={isCompact && section.key === firstSection?.key ? ({ nativeEvent }) => measureResult('date', nativeEvent.layout.height) : undefined}
                  className={`flex-row flex-wrap items-baseline justify-between gap-x-3 gap-y-1 ${isCompact
                  ? 'border-x border-transparent bg-ink-50 px-3 pb-2 pt-3 dark:bg-ink-950 sm:px-4'
                  : `border-x border-b bg-ink-100 px-4 py-2 dark:bg-ink-950 ${wideLedgerBorder} ${
                    !ledgerColumns && section.key === sections[0]?.key ? 'rounded-t-2xl border-t' : ''}`}`}>
                  <Text ref={Platform.OS !== 'web' && section.key === firstSection?.key ? setResultHeading : undefined}
                    accessibilityRole="header" aria-level={2} className={`min-w-0 max-w-full font-semibold text-ink-800 dark:text-ink-200 ${isCompact ? 'text-sm' : 'text-xs'}`}>
                    {section.title}
                  </Text>
                  {section.totals.length ? (
                    <View className="ml-auto min-w-0 max-w-full flex-row flex-wrap items-baseline justify-end gap-x-3 gap-y-1">
                      {section.totals.map(({ currency, pending, cents }) => (
                        <View key={`${currency}:${pending}`} className="min-w-0 max-w-full flex-row flex-wrap items-baseline justify-end gap-1">
                          {pending || section.totals.some((total) => total.pending) ? (
                            <Text className="text-xs font-medium text-ink-600 dark:text-ink-300">{pending ? 'Pending' : 'Posted'}</Text>
                          ) : null}
                          {cents === null ? <Text className="text-right text-xs text-ink-600 dark:text-ink-300">{currency || 'Currency'} unavailable</Text>
                            : <TransactionAmount cents={cents} currency={currency} size="sm" accent={false} alignRight />}
                        </View>
                      ))}
                    </View>
                  ) : null}
                </View>
              )}
              renderItem={({ item, index, section }) => (
                <View ref={item.id === firstAdded?.id ? firstAddedRow : undefined}
                  onLayout={isCompact && item.id === firstRow?.id ? ({ nativeEvent }) => measureResult('row', nativeEvent.layout.height) : undefined}
                  className={isCompact
                  ? `overflow-hidden border-x border-t border-ink-200 bg-white dark:border-ink-800 dark:bg-ink-900 ${index === 0 ? 'rounded-t-2xl' : ''} ${section?.data.at(-1)?.id === item.id ? 'rounded-b-2xl border-b' : ''}`
                  : `border-x border-b bg-white dark:bg-ink-900 ${wideLedgerBorder} ${
                    section && section.key === sections.at(-1)?.key && section.data.at(-1)?.id === item.id ? 'overflow-hidden rounded-b-2xl' : ''}`}>
                  <TransactionRow
                    transaction={item}
                    accountLabel={item.household_id === householdId ? activityAccounts?.labels.get(item.account_id) : undefined}
                    reviewOriginal={inReviewQueue && item.parent_id !== null}
                    categoryLoading={categoryTree.isLoading}
                    selectionMode={selectionMode}
                    selected={activeSelection?.ids.has(item.id)}
                    onToggleSelect={() => toggleRow(item.id)}
                    onPress={(event) => openTransaction(item, event.currentTarget)}
                    ledgerColumns={ledgerColumns}
                    compactLedger={layout.compactRows || (scopeHidden && !layout.showAddLabel)}
                    restoring={busy}
                    onRestore={scopeHidden && canBulkChangeVisibility(item) ? () => runBulk({ kind: 'apply', operation: {
                      action: 'restore', expectedHidden: true, rows: [{ id: item.id, updated_at: item.updated_at }],
                    } }) : undefined}
                  />
                </View>
              )}
              ListEmptyComponent={!offline && !page.isError ? searchPending || page.isFetching ? (keepSummarySpace ? null : (
                <Text accessibilityLiveRegion="polite" className="p-6 text-center text-sm text-ink-600 dark:text-ink-300">
                  Searching transactions…
                </Text>
              )) : (
                <View className={clearInLedger ? 'items-center gap-1 px-4 py-2'
                  : filteredEmpty ? 'items-center gap-1 px-4 py-5 sm:py-8'
                    : showEmptyImport ? 'items-center gap-2 px-3 py-5' : 'items-center gap-2 p-6 pt-12'}>
                  {filteredEmpty ? null : <View className="h-11 w-11 items-center justify-center rounded-xl bg-mint-100 dark:bg-mint-950">
                    <Ionicons aria-hidden accessible={false} name={state.scope === 'assigned' ? 'person-circle-outline'
                      : state.scope === 'review' ? 'checkmark-done' : state.scope === 'hidden' ? 'eye-off-outline' : 'receipt-outline'} size={21} color={colors.accent} />
                  </View>}
                  <Text ref={Platform.OS === 'web' ? undefined : setResultHeading} accessibilityRole="header" aria-level={2} className="max-w-full text-center text-lg font-semibold text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">
                    {narrowed || search ? 'No matching transactions'
                      : state.scope === 'assigned' ? 'No reviews assigned to you'
                      : state.scope === 'review' ? 'Nothing to review'
                        : state.scope === 'hidden' ? 'No hidden transactions' : 'No transactions yet'}
                  </Text>
                  {clearInLedger ? (
                    <BulkButton label="Clear filters" disabled={false} onPress={() => removeRefinement(clearFilters)} {...keepSearchFocus} />
                  ) : (
                    <Text className="w-full max-w-72 text-center text-sm leading-5 text-ink-600 dark:text-ink-400 web:[overflow-wrap:anywhere]">
                      {staleFilters.length ? 'Some selected filters are unavailable.'
                        : narrowed && search ? 'Try a different search or clear the filters.'
                        : narrowed ? 'Change a filter or choose Clear filters.'
                        : search ? 'Try a different name or clear your search.'
                        : state.scope === 'assigned' ? 'Open a Family transaction that needs review to assign a reviewer.'
                        : state.scope === 'review' ? 'New transactions marked for review will appear here.'
                          : state.scope === 'hidden' ? 'Transactions you hide will appear here and can be restored.'
                            : accountActivity ? (filteredAccountId ? 'Add a transaction to this account.' : null)
                            : setup === 'empty' && canImport ? 'Add a cash, checking or card account here, or create one during import.'
                              : setup ? ACTIVITY_SETUP_HELP[setup]
                              : entryBlocked ? null : canImport ? 'Import a statement or add a transaction by hand.' : 'Connect an account or add a transaction by hand.'}
                    </Text>
                  )}
                  {showEmptyImport ? (
                    <>
                      <Text className="max-w-full text-center text-xs text-ink-600 dark:text-ink-300 web:[overflow-wrap:anywhere]">
                        CSV, OFX, QFX, QBO and CAMT.053
                      </Text>
                      {importAction}
                    </>
                  ) : null}
                  {state.scope !== 'activity' || search || staleFilters.length ? (
                    <View className="flex-row flex-wrap justify-center gap-2">
                      {state.scope !== 'activity' ? <BulkButton label="View Activity" disabled={false} onPress={() => {
                        if (!activityAccessIsCurrent()) return;
                        changeScope('activity');
                        returnBulkFocus('heading');
                      }} /> : null}
                      {search ? <BulkButton label="Clear search" disabled={false} onPress={clearSearch} /> : null}
                      {staleFilters.length ? <BulkButton label="Remove unavailable filters" disabled={false} onPress={removeUnavailableFilters} /> : null}
                    </View>
                  ) : null}
                </View>
              ) : null}
              ListFooterComponent={offline || overlappingSplits || searchPending ? null : page.isFetchingNextPage && !currentPaging ? (
                <View className="py-5"><ActivityIndicator color={colors.accent} /></View>
              ) : resultsIncomplete || pagingEnd === 'footer' ? (
                <View className="items-center py-3">
                  {page.isFetchNextPageError ? <ErrorNotice message="Could not load more transactions." /> : null}
                  {pagingControl('footer')}
                </View>
              ) : null}
            />
          ) : null}
        </View>
      </View>
      </KeyboardAvoidingView>

      {!accountActivity && householdId && session ? <ActivitySavedSearches
        key={`${session.user.id}:${householdId}`} client={client} userId={session.user.id} householdId={householdId}
        visible={savedSearchesVisible} trigger={savedSearchTrigger} offline={offline}
        draft={searchSettings(state, searchInput)} activeId={savedAssociation?.id} summarize={summarizeSavedSearch}
        onOpen={applySavedSearch} onChange={(id, next) => setAppliedSearch((current) =>
          current?.id === id && current.workspace === workspace
            ? next ? { ...next, workspace, householdId, settings: next.settings ?? current.settings } : null
            : current)}
        onClose={() => setSavedSearchesVisible(false)} /> : null}

      {selectionMode ? (
        <View className="shrink-0 border-t border-ink-200 bg-white dark:border-ink-800 dark:bg-ink-900">
          <View className="w-full max-w-[1272px] flex-row flex-wrap items-center justify-between gap-x-3 gap-y-1 self-center px-4 py-2">
            <View className="flex-row flex-wrap items-center gap-x-1.5">
              <Text accessibilityLiveRegion="polite" className="mr-1 text-sm font-semibold tabular-nums text-ink-900 dark:text-ink-50">
                {selectedCount} selected
              </Text>
              <BulkButton
                label={transactions.length > MAX_SELECTION ? `Select first ${MAX_SELECTION}` : 'Select loaded'}
                disabled={busy || selectAllLimit === 0}
                onPress={() => selectRows(new Set(transactions.slice(0, selectAllLimit).map(({ id }) => id)))}
              />
              {selectedCount ? <BulkButton label="Clear" disabled={busy} onPress={() => selectRows(new Set())} /> : null}
            </View>
            <View className="flex-row flex-wrap items-center gap-1">
              {scopeHidden ? (
                <BulkButton label="Restore" disabled={actionsDisabled || eligibleVisibilityCount === 0}
                  onPress={() => applyAction('restore')} primary />
              ) : (
                <>
                  {layout.showColumns ? <BulkButton label="Mark reviewed" disabled={actionsDisabled || markReviewedRows.length === 0} onPress={() => applyAction('review')} /> : null}
                  <BulkButton ref={bulkActions} label="Actions" disabled={actionsDisabled || !hasSelectedOriginal} onPress={() => setPicker('actions')} primary />
                </>
              )}
            </View>
          </View>
          {scopeHidden && selectedCount > 0 && eligibleVisibilityCount < selectedCount ? (
            <Text className="mx-auto mb-2 max-w-[1272px] px-4 text-xs text-ink-600 dark:text-ink-300">
              Open a pending, split, or matched transfer transaction to review its visibility.
            </Text>
          ) : null}
          {inReviewQueue && selectedCount > 0 ? <Text accessibilityLiveRegion="polite" className="mx-auto mb-2 max-w-[1272px] px-4 text-xs text-ink-600 dark:text-ink-300">
            {`${markReviewedRows.length} can be marked reviewed.`}
            {selectedSplitCount > 0 ? ` ${selectedSplitCount} split ${selectedSplitCount === 1 ? 'allocation' : 'allocations'} will be skipped. Open the original transaction to review a split.` : ''}
          </Text> : !scopeHidden && selectedSplitCount > 0 ? <Text className="mx-auto mb-2 max-w-[1272px] px-4 text-xs text-ink-600 dark:text-ink-300">
            Bulk actions apply to original transactions. Open an allocation to edit it individually.
          </Text> : null}
        </View>
      ) : null}

      {selectionMode && picker === 'actions' ? (
        <LedgerActionDialog title="Update selected transactions" visible={!nextPicker}
          onClose={dismissBulkPicker} onDismiss={finishPickerHandoff}>
          <LedgerActionChoice label="Categorize" detail={categorySummary} disabled={actionsDisabled || !categoryRows.length}
            onPress={() => { if (categoryRows.length && !actionsDisabled) handoffPicker('category'); }} />
          <LedgerActionChoice label="Change merchant" disabled={!merchantAccounts.length || actionsDisabled}
            detail={merchantReview.countsByAccount.size > 1 ? 'Choose one account for this change.'
              : merchantAccounts.length ? 'Review the selected rows before setting or clearing their merchant.'
                : 'Select eligible transactions from a visible account.'}
            onPress={openMerchantReview} />
          <LedgerActionChoice label="Add tag" onPress={() => handoffPicker('tag')} />
          <LedgerActionChoice label="Remove tag" disabled={removableTags.length === 0}
            detail={removableTags.length === 0 ? 'The selected transactions have no tags to remove.' : undefined}
            onPress={() => handoffPicker('untag')} />
          <LedgerActionChoice label="Mark reviewed" disabled={actionsDisabled || markReviewedRows.length === 0}
            detail="Split allocations and matched transfers are skipped."
            onPress={() => applyAction('review')} />
          <LedgerActionChoice label="Mark unreviewed" disabled={actionsDisabled || markUnreviewedRows.length === 0}
            detail="Send transactions back to Needs review. Split allocations and matched transfers are skipped."
            onPress={() => applyAction('unreview')} />
          <LedgerActionChoice label="Hide from reports" disabled={eligibleVisibilityCount === 0}
            detail="Available for posted transactions without splits or matched transfers."
            onPress={() => handoffPicker('hide')} />
        </LedgerActionDialog>
      ) : null}
      {selectionMode && picker === 'merchant-account' ? (
        <LedgerActionDialog title="Choose an account" visible={!nextPicker}
          onClose={dismissBulkPicker} onDismiss={finishPickerHandoff}>
          {merchantAccounts.map(({ id }) => {
            const count = merchantReview.countsByAccount.get(id)!;
            return <LedgerActionChoice key={id} label={activityAccounts!.labels.get(id)!}
              detail={`${count} selected ${count === 1 ? 'transaction' : 'transactions'}`} disabled={actionsDisabled}
              onPress={() => handoffPicker('merchant', id)} />;
          })}
        </LedgerActionDialog>
      ) : null}
      {selectionMode && picker === 'merchant' && merchantAccount ? (
        <LedgerMerchantReview key={merchantAccount.id} client={client}
          account={{ id: merchantAccount.id, label: merchantAccountLabel ?? 'Account unavailable' }}
          rows={merchantRows} skipped={merchantReview.skipped} otherAccounts={merchantReview.eligible.length - merchantRows.length}
          disabled={actionsDisabled || !merchantAccountLabel}
          close={dismissBulkPicker} apply={applyMerchant} />
      ) : null}
      {selectionMode && picker === 'untag' ? (
        <LedgerActionDialog title="Remove a tag" onClose={dismissBulkPicker}>
          {removableTags.map((tag) => (
            <LedgerActionChoice key={tag.id} label={tag.name} onPress={() => applyAction('untag', tag.id)} />
          ))}
        </LedgerActionDialog>
      ) : null}
      {selectionMode && picker === 'hide' ? (
        <LedgerActionDialog title="Hide selected transactions?" onClose={dismissBulkPicker}>
          <Text className="text-sm leading-5 text-ink-700 dark:text-ink-300">
            Hide {eligibleVisibilityCount} transaction{eligibleVisibilityCount === 1 ? '' : 's'} from reports and budgets.
            {' '}You can restore them from Hidden.
          </Text>
          {eligibleVisibilityCount < selectedCount ? (
            <Text className="text-sm leading-5 text-ink-700 dark:text-ink-300">
              Pending transactions, splits, and matched transfers are skipped.
            </Text>
          ) : null}
          <BulkButton label="Confirm hide" disabled={actionsDisabled || eligibleVisibilityCount === 0}
            onPress={() => applyAction('hide')} primary />
          <BulkButton label="Cancel" disabled={false} onPress={dismissBulkPicker} />
        </LedgerActionDialog>
      ) : null}

      <TagPicker
        visible={selectionMode && picker === 'tag'}
        selected={[]}
        onChange={([tagId]) => {
          if (tagId && pickerRevision.current === renderedPickerRevision) applyAction('tag', tagId);
        }}
        onClose={() => { if (picker === 'tag') dismissBulkPicker(); }}
      />
      <CategoryPicker
        visible={selectionMode && picker === 'category'}
        onClose={() => { if (picker === 'category') dismissBulkPicker(); }}
        categoryTree={categoryTree}
        description={categoryTarget && !categorySkipped ? 'Review status stays the same.' : categorySummary}
        targetSummary={categoryTarget ? {
          name: transactionDisplayName(categoryTarget) || 'Transaction',
          amount: formatTransactionAmount(categoryTarget.amount_cents, categoryTarget.currency),
        } : undefined}
        impact={categorizeImpact}
        onSelect={(category) => {
          if (pickerRevision.current !== renderedPickerRevision || !activityAccessIsCurrent() || !categoryRows.length) return false;
          const group = categoryTree.data?.find((entry) => entry.id === category.group_id);
          const current = latestCategoryTree.current;
          if (!group || !group.categories.includes(category) || !current.data?.includes(group)
            || current.isError || current.isFetching || current.isPlaceholderData || current.isPaused) return false;
          if (!applyAction('categorize', category.id, {
            requestId: randomUUID(), skipped: categorySkipped,
            choice: { id: category.id, name: category.name, system_key: category.system_key, exclude_from_budget: category.exclude_from_budget,
              group_id: group.id, group_name: group.name, group_type: group.type },
          })) return false;
        }}
      />

      {selectedMulti && catalogUnavailable ? (
        <LedgerActionDialog title={FILTER_LABELS[selectedMulti]} onClose={closeFilter}>
          {catalog?.isPaused || offline || (accountCatalogUnavailable && entryOffline) ? <ErrorNotice message="Reconnect to load these filters." />
            : accountCatalogUnavailable && !entryChecking ? <ErrorNotice message="Could not verify accounts."
              onRetry={() => { if (entryAccessIsCurrent()) { void accounts.refetch(); void profile.refetch(); } }} />
            : catalog?.isError ? <ErrorNotice message={`Could not load ${selectedMulti}.`}
              onRetry={() => { void catalog.refetch(); }} />
              : <Text accessibilityLiveRegion="polite" className="py-2 text-sm text-ink-600 dark:text-ink-300">Loading filters…</Text>}
        </LedgerActionDialog>
      ) : null}
      {desktopFilters ? (
        <>
          {selectedMultiProps ? (
            <DesktopMultiSelectDropdown key={selectedMulti} visible anchor={anchor} onClose={closeFilter} {...selectedMultiProps} />
          ) : null}
          <DesktopChoiceDropdown visible={openSheet === 'direction'} anchor={anchor} onClose={closeFilter} {...directionProps} />
        </>
      ) : (
        <>
          {selectedMultiProps ? (
            <MultiSelectSheet key={selectedMulti} visible onClose={closeFilter} {...selectedMultiProps} />
          ) : null}
          <ChoiceSheet visible={openSheet === 'direction'} onClose={closeFilter} {...directionProps} />
        </>
      )}
      {openSheet === 'period' ? <LedgerDateFilter period={state.period} range={state.customRange} today={today} close={closeFilter}
        apply={(period, customRange) => {
          changePeriod(period, customRange);
          closeFilter();
        }} /> : null}
      {openSheet === 'amount' ? <LedgerAmountFilter range={state.amount} close={closeFilter}
        apply={(amount) => { setState((current) => ({ ...current, amount })); closeFilter(); }} /> : null}
    </SafeAreaView>
  );
}

function BulkButton({ ref, label, accessibilityLabel, disabled, onPress, onMouseDown, primary = false, outlined = false }: {
  ref?: Ref<NativeView>;
  label: string;
  accessibilityLabel?: string;
  disabled: boolean;
  onPress: (event: GestureResponderEvent) => void;
  onMouseDown?: (event: MouseEvent) => void;
  primary?: boolean;
  outlined?: boolean;
}) {
  return (
    <Pressable
      ref={ref}
      onPress={onPress}
      {...{ onMouseDown }}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled }}
      className={`min-h-11 max-w-full justify-center rounded-2xl px-2.5 disabled:opacity-50 ${phoneMinimumTarget} ${primary ? primaryInsetFocus : FOCUS} ${primary
        ? primarySurface
        : outlined ? 'border border-mint-700 bg-white hover:bg-mint-100 dark:border-mint-400 dark:bg-ink-900 dark:hover:bg-mint-900'
        : 'hover:bg-ink-100 dark:hover:bg-ink-800'}`}
    >
      <Text className={`text-xs font-semibold sm:text-sm ${primary
        ? primaryText
        : 'text-ink-700 dark:text-ink-200'}`}>
        {label}
      </Text>
    </Pressable>
  );
}
