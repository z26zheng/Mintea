import { useEffect, useId, useInsertionEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type Ref, type RefObject } from 'react';
import { AccessibilityInfo, AppState, Keyboard, Platform, Pressable, type ScrollView, Text, useWindowDimensions, View } from 'react-native';
import { useIsFocused, useLocalSearchParams, useNavigation, useRoute, useRouter, type Href } from 'expo-router';
import type { NavigationProp, ParamListBase } from 'expo-router/react-navigation';
import { randomUUID } from 'expo-crypto';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  accountsQuery, ACTIVITY_SETUP_HELP, buildImportRows, categoryTreeQuery, centsToCsvAmount, CSV_IMPORT_ROW_LIMIT, csvCategorySuggestions,
  csvAmountHeaderCurrency, csvCurrencySymbolsMatch, csvSourceAccountLabel, csvSourceAccounts, defaultCsvSourceAccount, detectColumns,
  canConfirmManualAccountBalance, checkSimplefinImportReceipt, fetchAccounts, fetchActiveAccountsForExport, fetchProfile, fetchSimplefinDestinationMatches, importColumnProblem, isMinteaTransactionExport, parseTransactionCsvForReview, prepareCsvImport,
  hasPaymentCardNumber, isManualAccountCurrency, isValidIsoDate, manualActivityAccounts, maskCsvAccountText, parseAppleCardStatement, parseCamtStatement, parseCsvAmount, parseOfxStatement, profileQuery, reportCurrencyCode,
  ImportConnectionError, statementRowHasPaymentCardNumber, suggestedCsvAmountSign, sumImportAmounts, validateReportDateSelection,
  type AccountRow, type AmountSign, type ColumnMapping, type CsvAmountFormat, type CsvImportApproval, type CsvImportInput,
  type CsvSourceAccount, type CsvSourceField, type DateOrder, type ImportPlan,
  type MinteaClient,
  type ParsedRow, type RowProblem,
} from '@mintea/core';

import { AccountPicker } from '../../components/AccountPicker';
import { ManualAccountForm } from '../../components/accounts/ManualAccountForm';
import { FamilyInvitationFirst } from '../../components/family/FamilyInvitationFirst';
import { CsvColumnMapping } from '../../components/CsvColumnMapping';
import { CsvImportCategories } from '../../components/CsvImportCategories';
import { CsvImportChecklist } from '../../components/CsvImportChecklist';
import { CsvPurchaseOverlaps } from '../../components/CsvPurchaseOverlaps';
import { CsvSourceAccountPicker } from '../../components/CsvSourceAccountPicker';
import { PersonalCheckInCalendar } from '../../components/PersonalCheckInCalendar';
import { RequireAuth } from '../../components/RequireAuth';
import { WalletActivityReview } from '../../components/WalletActivityReview';
import {
  SimplefinConnection, SimplefinStatementActions, simplefinAccountLabel, type SimplefinDestinationPreview, type SimplefinDestinations,
} from '../../components/SimplefinConnection';
import type { SimplefinPreviewAccount, SimplefinSnapshot } from '../../lib/simplefin';
import { Button, Card, ErrorNotice, IconBadge, ModalHeader, Screen, SegmentedControl } from '../../components/ui';
import { useDraftExit } from '../../components/useDraftExit';
import type { StatementAccountSuggestion, StatementDestinationSuggestion } from '../../lib/accountAccess';
import { useStatementSetup } from '../../lib/accountAccessBoundary';
import { accountChoiceLabel, distinguishAccounts } from '../../lib/accountDisambiguation';
import { useAuth } from '../../lib/auth';
import { csvCategoryApproval, reviewedCsvCategories, toggleCsvCategory, type CategoryChoices } from '../../lib/csvCategoryReview';
import {
  acceptsSimplefinStatement, csvImportDestinationIdentity, csvImportOutcome, csvMappingUnfinished,
  type AppleCardReview, type CsvImportDestination, type CsvImportOutcome, type CsvSourceProgress, type CsvStatementFormat, type StatementSource,
} from '../../lib/csvImportChecklist';
import { useRouteModal } from '../../lib/routeModal';
import { focusReturnedControl } from '../../lib/modalRouteFocus';
import { withQueryDeadline, withRequestDeadline } from '../../lib/requestDeadline';
import { useDismiss } from '../../lib/useDismiss';
import { useInlineFocus } from '../../lib/useInlineFocus';
import { useIosDismissalRecovery } from '../../lib/useIosDismissalRecovery';
import { useAccountDisambiguation } from '../../lib/useAccountDisambiguation';
import { useReportingDate } from '../../lib/useReportingDate';
import { canPickCsvFiles, pickStatementFile, type PickedStatementFile } from '../../lib/pickCsvFile';

type StatementFile = Omit<StatementSource, 'name' | 'revision'>;
type HeaderReview = { file: StatementFile; name: string; line: number; attempt: string };
type StatementPick = {
  attempt: string;
  opener: Element | null;
  sessionScope: object;
  routeKey: string;
  monitor: ReturnType<typeof useStatementSetup>['monitor'];
  revision: number;
  scope: string | undefined;
};
type StatementSelection = {
  request: StatementPick;
  result: { file: PickedStatementFile | null } | { error: unknown };
};

const dateOrders: Array<{ value: DateOrder; label: string }> = [
  { value: 'mdy', label: 'Month first' },
  { value: 'dmy', label: 'Day first' },
  { value: 'iso', label: 'Year first' },
];
const amountSigns: Array<{ value: AmountSign; label: string }> = [
  { value: 'positive-inflow', label: 'Deposits positive' },
  { value: 'positive-outflow', label: 'Withdrawals positive' },
];
const amountFormats: Array<{ value: CsvAmountFormat; label: string }> = [
  { value: 'decimal-point', label: 'Period (1.23)' },
  { value: 'decimal-comma', label: 'Comma (1,23)' },
];
const formatGroupGap = 16;
const noRocketConfirmations: ReadonlySet<number> = new Set();
const detailText = 'max-w-full text-sm leading-5 text-ink-600 dark:text-ink-300 web:[overflow-wrap:anywhere]';
const fileMatchDetails = 'the destination account and currency, plus each included row’s dates, amount, descriptions (including original statement text), and any hidden, transfer or card payment flags';
const fileMatchNotice = `Descriptions can reveal medical care or donations. Leave out private rows before Preview. Preview sends ${fileMatchDetails} to Mintea’s server for matching. Only transactions you approve are added to Activity.`;
const fileCheckNotice = `This check sends every row from your preview to Mintea’s server again for matching. It adds no transactions. Mintea receives ${fileMatchDetails}.`;
const csvTransferReview = 'For a single transfer entry, choose a transfer category in Activity. To link both entries, open either one and choose Match transfer in Actions when a match is available.';
const sourceFieldLabels: Record<CsvSourceField, string> = {
  category: 'Categories', note: 'Notes', tag: 'Tags', reportExclusion: 'Report exclusions',
};

// A long disclosure can take more than one screen at large type. Keep the
// space above the reader's button when the alert gives way to a shorter
// status. Only the height survives, never a previous message or action.
function NativeRecoverySummary({ children, warning }: { children: ReactNode; warning: boolean }) {
  const [minHeight, setMinHeight] = useState(0);
  return (
    <View className={warning ? 'gap-2' : 'justify-between gap-2'} style={{ minHeight }} onLayout={({ nativeEvent }) => {
      const { height } = nativeEvent.layout;
      if (Number.isFinite(height) && height > minHeight) setMinHeight(previous => Math.max(previous, height));
    }}>
      {children}
    </View>
  );
}

function SectionHeading({ title, detail, level = 2, headingRef }: {
  title: string; detail?: string; level?: 2 | 3; headingRef?: Ref<Text> | undefined;
}) {
  return (
    <View className="min-w-0 max-w-full">
      <Text ref={headingRef} tabIndex={headingRef ? -1 : undefined} accessibilityRole="header" aria-level={level}
        className="text-base font-semibold tracking-tight text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">
        {title}
      </Text>
      {detail ? <Text className={`mt-1 ${detailText}`}>{detail}</Text> : null}
    </View>
  );
}

type DestinationSuggestion = Pick<StatementDestinationSuggestion, 'accountId' | 'destinationIdentity' | 'revision' | 'sessionScope'> & {
  repeat?: true;
};
type DescriptionChoice = 'skip-rows' | 'full-text';
type DescriptionReview = { key: string; value?: DescriptionChoice; omitCardRows?: boolean };
type ImportReview = { plan: ImportPlan; key: string; input: CsvImportInput; verification?: string | undefined; verifyInActivity?: boolean };
type ImportScope = { key: string; destination: CsvImportDestination; sourceKey?: string; sourceName?: string;
  skipped: number; appleSkipped?: number; statementCheckIn: boolean; reviewManualBalance: boolean };
type ImportRequest = { input: CsvImportInput; scope: ImportScope; approval?: CsvImportApproval; simplefinMatches?: string;
  attempt: string; controller: AbortController; recovery?: 'check' | 'preview' };
type SimplefinMatches = Awaited<ReturnType<typeof fetchSimplefinDestinationMatches>>;
type SimplefinMatchInput = Pick<CsvImportInput, 'accountId' | 'currency' | 'rows'>;
type SimplefinMatchAccount = SimplefinMatches[number] & { label: string };
const simplefinMatchQuery = 'simplefin-destination-matches';
const simplefinMatchError = 'Could not check for matches in your other accounts.';
const checkImportMessage = 'Mintea couldn’t confirm the import. The rows may already be in Activity.';
const paymentCardRowReason = 'Possible full payment card number';
const paymentCardDestinationMessage = 'This destination’s name appears to contain a full payment card number. Rename it without the number or choose a different destination before previewing.';

function maskStatementCardNumber(value: string) {
  return hasPaymentCardNumber(value) ? paymentCardRowReason : value;
}

function statementDisplayText(value: string, sourceNumber?: string) {
  return maskCsvAccountText(maskStatementCardNumber(value), sourceNumber);
}

function statementLineSummary(lines: ReadonlySet<number>) {
  const first = [...lines].slice(0, 6).join(', ');
  return `${lines.size === 1 ? 'Line' : 'Lines'} ${first}${lines.size > 6 ? ` and ${(lines.size - 6).toLocaleString()} more` : ''}`;
}

function fileMatchCount(matches: number, selected: number) {
  if (selected === 1) return matches
    ? 'Your selected row now has an exact match in this account.' : 'No exact match was found for your selected row.';
  return `${matches.toLocaleString()} of ${selected.toLocaleString()} selected rows now ${matches === 1 ? 'has' : 'have'} an exact match in this account.`;
}

// A concurrent edit and a repeated request after a lost reply can look identical.
// Report matches without attributing the entries to this save.
function changedCsvMatches(plan: ImportPlan, approval: CsvImportApproval) {
  const selected = new Set(approval.approved);
  const matches = plan.duplicates.filter(({ line }) => selected.has(line)).length;
  if (!matches) return;
  const check = approval.categoryReview ? 'Check the entries and categories in Activity.' : 'Check the entries in Activity.';
  const remaining = plan.toImport.length > 0 || plan.possibleMatches.length > 0;
  return `${fileMatchCount(matches, selected.size)} ${check} If an entry is missing, look under Hidden.` +
    (remaining ? ' Review the remaining rows and any category choices before importing.' : '');
}

function importFailureMessage(error: Error, approval: boolean, pending: boolean) {
  // Destination reads can also fail before the matcher receives any rows.
  // Some older clients surface their fetch exception as a plain message.
  const unavailable = error instanceof ImportConnectionError ||
    /^(?:(?:TypeError|FetchError|NetworkError):\s*)?(?:failed to fetch|fetch failed|load failed|network request failed|networkerror when attempting to fetch resource|the internet connection appears to be offline)\b/i.test(error.message);
  if (unavailable) {
    if (pending && approval) return checkImportMessage;
    if (error instanceof ImportConnectionError && error.httpStatus === 413) {
      return pending ? 'Mintea couldn’t check for imported rows. The statement is too large. Check Activity before importing again.'
        : 'The statement is too large. Try a smaller file or a shorter date range.';
    }
    if (error instanceof ImportConnectionError && error.httpStatus === 429) {
      return pending ? 'Mintea couldn’t check for imported rows. Wait a moment before checking again.'
        : 'Too many preview requests. Wait a moment and try again.';
    }
    if (pending) return 'Mintea couldn’t check for imported rows. Check your connection and account access, then try again.';
    if (approval) return 'Mintea couldn’t check the destination account. No import started. Check your connection and account access, then retry the preview.';
    return 'Mintea couldn’t load the preview. Check your connection and account access, then try again.';
  }
  if (error.name === 'RequestDeadlineError' && pending) {
    return approval ? checkImportMessage
      : 'The check took too long. Check for imported rows again before retrying the import.';
  }
  return error.message;
}

type StatementRequest = {
  key: string;
  input: CsvImportInput & { bankStatement: NonNullable<CsvImportInput['bankStatement']> };
  saved: boolean;
  submitted: boolean;
};
type AppleCardSelection = { key: string; excluded: ReadonlySet<number> };
type PostedImport = {
  count: number; categorized: number; transferHints: number; currency: string;
  totals: ReturnType<typeof sumImportAmounts> | null; scope: ImportScope; outcome: CsvImportOutcome;
  reportPeriod: { start: string; end: string } | null;
};
type SourceChange = { group: CsvSourceAccount; attempt: string; phase: 'closing-picker' | 'request' | 'confirming' };
type BridgePreview = {
  account: SimplefinPreviewAccount;
  snapshot: SimplefinSnapshot;
  submittedSourcePositions: ReadonlyMap<string, ReadonlySet<number>>;
  createdDestinationId?: string;
};
type BridgeAccountEditor = SimplefinDestinationPreview & { suggestion: StatementAccountSuggestion };
const simplefinColumns = ['Date', 'Description', 'Amount', 'Currency'];

function simplefinStatement(account: SimplefinPreviewAccount, revision: number): StatementSource {
  const grid = [simplefinColumns, ...account.transactions.map(({ date, description, amountCents }) =>
    [date, description, centsToCsvAmount(amountCents), account.currency])];
  return {
    name: 'SimpleFIN', revision, grid, delimiter: ',',
    lines: grid.map((_, index) => index + 1),
    bankStatement: { format: 'simplefin', currency: account.currency, accountType: 'unspecified' },
  };
}

function watchSimplefinVisibility(navigation: Pick<NavigationProp<ParamListBase>, 'addListener'>, retire: () => void) {
  const stopRouteBlur = navigation.addListener('blur', retire);
  if (Platform.OS === 'web') {
    if (typeof document === 'undefined') return stopRouteBlur;
    const hide = () => { if (document.visibilityState !== 'visible') retire(); };
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('blur', retire);
    window.addEventListener('pagehide', retire);
    hide();
    return () => {
      stopRouteBlur();
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('blur', retire);
      window.removeEventListener('pagehide', retire);
    };
  }
  const listener = AppState.addEventListener('change', (state) => { if (state !== 'active') retire(); });
  if (AppState.currentState && AppState.currentState !== 'active') retire();
  return () => { stopRouteBlur(); listener.remove(); };
}

function csvMatchesSuggestedCurrency(grid: string[][], columns: ColumnMapping, currencyColumn: number | undefined,
  accountScope: ReturnType<typeof csvSourceAccounts>, sourceAccount: CsvSourceAccount | undefined, destinationCurrency: string) {
  if (accountScope && (!sourceAccount || sourceAccount.ambiguous)) return false;
  const [header, ...rows] = grid;
  if (!header) return false;
  const currency = destinationCurrency.trim().toUpperCase();
  const agrees = ({ labels, symbols }: ReturnType<typeof csvAmountHeaderCurrency>) =>
    labels.every((label) => label === currency) && csvCurrencySymbolsMatch(symbols, currency);
  const amountColumns = (columns.amount === undefined ? [columns.debit, columns.credit] : [columns.amount])
    .flatMap((index) => index === undefined ? [] : [{ index, headingAgrees: agrees(csvAmountHeaderCurrency(header[index] ?? '')) }]);

  return rows.every((cells) => {
    if (cells.length !== header.length || (accountScope && accountScope.sourceValue(cells) !== sourceAccount?.value)) return true;
    const explicitCurrency = currencyColumn === undefined ? '' : cells[currencyColumn]?.trim().toUpperCase();
    if (explicitCurrency && explicitCurrency !== currency) return false;
    return amountColumns.every(({ index, headingAgrees }) => {
      const amount = cells[index]?.trim();
      // Empty and zero debit or credit cells do not use the currency of that column.
      return !amount || (headingAgrees && agrees(csvAmountHeaderCurrency(amount))) ||
        parseCsvAmount(amount, 'decimal-point') === 0 || parseCsvAmount(amount, 'decimal-comma') === 0;
    });
  });
}

function sameStatementDestination(account: AccountRow, selection: AccountRow) {
  return csvImportDestinationIdentity(account) === csvImportDestinationIdentity(selection) &&
    account.name === selection.name && account.is_manual === selection.is_manual &&
    account.plaid_item_id === selection.plaid_item_id && account.plaid_account_id === selection.plaid_account_id;
}

function isAppleCardImport(input: CsvImportInput) {
  return input.bankStatement?.format === 'apple-card';
}

function reviewSimplefinMatches(matches: SimplefinMatches, accounts: readonly AccountRow[] | undefined,
  householdId: string, readerId: string, input: SimplefinMatchInput, sourceNumber?: string) {
  if (!accounts) return null;
  if (!matches.length) return { accounts: [], signature: '[]' };
  // Qualify the displayed names so accounts with the same masked ending can still be distinguished.
  const names = accounts.map((account) => ({ account, display: { ...account, name: maskCsvAccountText(account.name, sourceNumber) } }));
  const qualifiers = distinguishAccounts(names.map(({ display }) => display), new Map(), { viewerId: readerId, householdId });
  const accountsById = new Map(names.map((entry) => [entry.account.id, entry]));
  const allowedDates = new Map(input.rows.map(({ line, date }) => [line, date]));
  const matchedAccounts = new Set<string>();
  const reviewed = [];
  for (const { accountId, lines, nearby = [] } of [...matches].sort((a, b) => a.accountId.localeCompare(b.accountId))) {
    const entry = accountsById.get(accountId);
    if (!entry) return null;
    const { account, display } = entry;
    const matchedLines = new Set(lines);
    if (matchedAccounts.has(accountId) || !lines.length || matchedLines.size !== lines.length ||
        lines.some((line) => !allowedDates.has(line)) ||
        accountId === input.accountId || account.household_id !== householdId ||
        account.owner_user_id !== readerId || account.currency !== input.currency ||
        (account.type !== 'depository' && account.type !== 'credit') || account.is_hidden || account.deleted_at ||
        account.merged_into_account_id || account.merged_at) return null;
    const nearbyLines = new Set<number>();
    for (const { line, ledgerDate } of nearby) {
      const date = allowedDates.get(line);
      if (!date || !matchedLines.has(line) || nearbyLines.has(line) || !isValidIsoDate(ledgerDate) ||
          Math.abs(Date.parse(ledgerDate) - Date.parse(date)) !== 86_400_000) return null;
      nearbyLines.add(line);
    }
    matchedAccounts.add(accountId);
    reviewed.push({
      account, label: accountChoiceLabel(display, qualifiers), lines: [...lines].sort((a, b) => a - b),
      nearby: [...nearby].sort((a, b) => a.line - b.line),
    });
  }
  return {
    accounts: reviewed.map(({ account, label, lines, nearby }) => ({ accountId: account.id, label, lines, nearby })),
    signature: JSON.stringify(reviewed.map(({ account, label, lines, nearby }) =>
      [account.id, account.name, label, account.visibility, account.type, lines, nearby])),
  };
}

function Import() {
  const { client, session, sessionScope } = useAuth();
  const { source } = useLocalSearchParams<{ source?: string | string[] }>();
  const openSimplefinOnArrival = useRef(source === 'simplefin');
  const profile = useQuery({ ...profileQuery(client), enabled: !!session });
  const today = useReportingDate(profile.data?.timezone ?? 'UTC');
  const readerId = session?.user.id;
  const householdId = profile.data?.id === readerId ? profile.data?.household_id : undefined;
  const profileUnavailable = profile.isError || profile.isPaused;
  const dismiss = useDismiss('/(tabs)/settings');
  const [scene, setScene] = useState(() => ({ scope: sessionScope, revision: 0, cleared: false }));
  const { receipt, revision, scope } = useStatementSetup();
  const route = useRoute();
  const committedHousehold = profile.isPlaceholderData ? undefined : householdId;
  useLayoutEffect(() => {
    // This receipt outlives the workflow and can survive an access-revision remount.
    // An unknown household during verification does not end same-reader recovery.
    receipt.retireSimplefinPostingOutsideScope(readerId, committedHousehold, sessionScope, route.key, scope);
  }, [receipt, readerId, committedHousehold, sessionScope, route.key, scope]);
  const checkingDestination = useSyncExternalStore(receipt.subscribe,
    () => receipt.checkingSimplefin(readerId, householdId, sessionScope, route.key, revision), () => false);
  if (scene.scope !== sessionScope) {
    openSimplefinOnArrival.current = false;
    setScene({ scope: sessionScope, revision: scene.revision + 1, cleared: false });
    return null;
  }
  if (!readerId || !householdId || checkingDestination) return (
    <Screen scroll maxWidth="5xl" header={<ModalHeader title="Import transactions" onClose={dismiss} />}>
      <View className="px-4 py-5 md:px-7">
        {profileUnavailable ? <ErrorNotice message="Could not verify your household for this import." onRetry={() => profile.refetch()} />
          : <Text className={detailText}>{checkingDestination ? 'Checking the new account…' : 'Checking your household…'}</Text>}
      </View>
    </Screen>
  );
  return <ImportWorkflow key={JSON.stringify([readerId, householdId, route.key, scene.revision])} client={client} readerId={readerId}
    householdId={householdId} sessionScope={sessionScope}
    walletZone={profile.isSuccess && !profileUnavailable && !profile.isPlaceholderData ? profile.data?.timezone : undefined}
    openSimplefinOnArrival={openSimplefinOnArrival}
    cleared={scene.cleared} retirePreview={(interrupted) => setScene((current) => current === scene
      ? { scope: sessionScope, revision: scene.revision + 1, cleared: interrupted } : current)}
    profileUnavailable={profileUnavailable} retryProfile={() => profile.refetch()} today={today} />;
}

function ImportWorkflow({ client, readerId, householdId, sessionScope, today, profileUnavailable, walletZone, retryProfile, cleared, retirePreview, openSimplefinOnArrival }: {
  client: MinteaClient; readerId: string; householdId: string; sessionScope: object;
  today: string; profileUnavailable: boolean; retryProfile: () => void;
  walletZone: string | undefined;
  openSimplefinOnArrival: RefObject<boolean>;
  cleared: boolean; retirePreview: (interrupted: boolean) => void;
}) {
  const router = useRouter();
  const navigation = useNavigation();
  const { key: routeKey } = useRoute();
  const { isCurrentSession } = useAuth();
  const openModal = useRouteModal();
  const dismiss = useDismiss('/(tabs)/settings');
  const queryClient = useQueryClient();
  const accountQuery = accountsQuery(client);
  const accounts = useQuery({ ...accountQuery, refetchOnMount: 'always', refetchOnWindowFocus: 'always' });
  const accountQualifiers = useAccountDisambiguation(accounts.data, readerId, profileUnavailable ? undefined : householdId);
  const focused = useIsFocused();
  const { receipt, revision, scope, monitor, statementDestination } = useStatementSetup();
  // A new account rotates the entire financial cache and remounts this form.
  // Read only the source setup from this route. Rebuild all posting decisions.
  const savedSetup = receipt.statementAfterSetup(readerId, householdId, revision, scope);
  const resumed = savedSetup?.sessionScope === sessionScope ? savedSetup : undefined;
  const resumedBridge = isCurrentSession() && focused && !profileUnavailable
    ? receipt.simplefinAfterSetup(readerId, householdId, sessionScope, routeKey, monitor) : undefined;
  const [resumeFocus, setResumeFocus] = useState(Boolean(resumed || resumedBridge));
  const [source, setSource] = useState<StatementSource | null>(() =>
    resumedBridge ? simplefinStatement(resumedBridge.account, 1) : resumed?.source ?? null);
  useLayoutEffect(() => {
    if (resumedBridge) receipt.clearSimplefin(resumedBridge);
  }, [receipt, resumedBridge]);
  useLayoutEffect(() => {
    if (source) openSimplefinOnArrival.current = false;
  }, [source, openSimplefinOnArrival]);
  const [bridge, setBridge] = useState<BridgePreview | null>(() => resumedBridge ? {
    account: resumedBridge.account, snapshot: resumedBridge.snapshot,
    createdDestinationId: resumedBridge.accountId, submittedSourcePositions: resumedBridge.submittedSourcePositions ?? new Map(),
  } : null);
  const liveBridge = useRef<SimplefinSnapshot | null>(bridge?.snapshot ?? null);
  const [bridgeEditor, setBridgeEditor] = useState<BridgeAccountEditor | null>(null);
  const activeBridgeEditor = useRef<BridgeAccountEditor | null>(null);
  const simplefinHeading = useRef<Text>(null);
  const bridgeEditorReturn = useRef<{ getOpener?: SimplefinDestinationPreview['getOpener'] } | null>(null);
  const currentSessionScope = useRef(sessionScope);
  currentSessionScope.current = sessionScope;
  const coveredBridge = useRef(false);
  const [bridgeBusy, setBridgeBusy] = useState(false);
  const [accountChoice, setAccountChoice] = useState<AccountRow | null>(null);
  const [accountSuggestion, setAccountSuggestion] = useState<DestinationSuggestion>();
  useEffect(() => {
    if (!focused || profileUnavailable || !scope || !isCurrentSession()) return;
    const stack = navigation.getState();
    if (!stack || stack.routes[stack.index]?.key !== routeKey) return;
    const suggestion = statementDestination.take(stack.routes[stack.index - 1]?.key, readerId, householdId, revision, sessionScope);
    if (suggestion) setAccountSuggestion(suggestion);
  }, [focused, profileUnavailable, scope, isCurrentSession, navigation, routeKey, statementDestination, readerId, householdId, revision, sessionScope]);
  const [pickingAccount, setPickingAccount] = useState(false);
  const [pickingSource, setPickingSource] = useState(false);
  const [sourceChange, setSourceChange] = useState<SourceChange | null>(null);
  const pendingSourceChange = useRef<SourceChange | null>(null);
  const [sourceValue, setSourceValue] = useState<string | undefined>(resumed?.sourceValue);
  const [confirmedSingleAccount, setConfirmedSingleAccount] = useState(resumed?.confirmedSingleAccount ?? false);
  const [fileSelection, setFileSelection] = useState<'picking' | StatementSelection | null>(null);
  const choosingFile = fileSelection === 'picking';
  const [headerReview, setHeaderReview] = useState<HeaderReview | null>(null);
  const pendingHeader = useRef<HeaderReview | null>(null);
  const headerDiscardReturn = useRef<HeaderReview | null>(null);
  const [formats, setFormats] = useState<ReadonlyMap<string | undefined, CsvStatementFormat>>(() => new Map(resumed?.formats));
  const [columns, setColumns] = useState<ColumnMapping>(() =>
    resumedBridge ? detectColumns(simplefinColumns) : resumed?.columns ?? {});
  const [showColumns, setShowColumns] = useState(resumed?.showColumns ?? false);
  const [review, setReview] = useState<ImportReview | null>(null);
  const previewNoticeId = useId();
  const [numberChoice, setNumberChoice] = useState<DescriptionReview | null>(null);
  const [appleSelection, setAppleSelection] = useState<AppleCardSelection | null>(null);
  const [rocketReview, setRocketReview] = useState<{ key: string; confirmed: ReadonlySet<number> }>();
  const currentReview = useRef<string | null>(null);
  const [overrides, setOverrides] = useState<number[]>([]);
  const [choices, setChoices] = useState<CategoryChoices>(() => new Map());
  const pendingPosting = () => receipt.pendingSimplefinPosting(readerId, householdId, sessionScope, routeKey);
  const postingId = !source && !profileUnavailable && focused ? pendingPosting() : null;
  const [warning, setWarning] = useState<{ message: string; controller: AbortController | null } | null>(cleared ? {
    message: pendingPosting() ? 'Your SimpleFIN preview was cleared for privacy.'
      : 'Your SimpleFIN preview was cleared for privacy. If you submitted an import, check Activity before trying again.',
    controller: null,
  } : null);
  const error = warning?.message;
  // A file picker warning can coexist with an earlier receipt. Only a
  // response from this mutation owns its shortcut and generic announcement.
  function setError(message: string | null, controller: AbortController | null = null) {
    setWarning(message ? { message, controller } : null);
  }
  const [done, setDone] = useState<PostedImport | null>(null);
  const [mappings, setMappings] = useState<ReadonlyMap<string, CsvSourceProgress>>(() => {
    const restored = new Map(resumed?.mappings);
    // Keep completed receipts. Rows in an old preview are no longer ready to post.
    for (const [key, { destination, outcome }] of restored) {
      if (outcome?.pending && !outcome.imported) restored.set(key, { destination });
    }
    return restored;
  });
  const [acknowledgedOverlap, setAcknowledgedOverlap] = useState<string | null>(null);
  const [confirmedSimplefinMatches, setConfirmedSimplefinMatches] = useState<string | null>(null);
  const liveSimplefinReview = useRef<{ key: string; confirmed: boolean } | null>(null);
  const [reviewRevision, setReviewRevision] = useState(0);
  const activeRequest = useRef<'import' | StatementPick | null>(null);
  // As in the receipt picker, a temporary Activity cover disconnects layout
  // effects. Only a real unmount should retire the outstanding file request.
  useInsertionEffect(() => () => {
    if (activeRequest.current !== 'import') activeRequest.current = null;
  }, []);
  const importController = useRef<AbortController | null>(null);
  // Reuse the exact request for a lost reply. A confirmed receipt becomes
  // the predecessor for the remaining rows in this statement review.
  const statementRequest = useRef<StatementRequest | null>(null);
  // Keep only line numbers from an unconfirmed submission. A later match
  // proves that an entry exists, not which request created it.
  const unconfirmed = useRef<{ key: string; lines: Set<number> } | null>(null);
  const interruptedRequest = useRef(false);
  useLayoutEffect(() => {
    // Activity can disconnect effects while keeping a statement draft mounted.
    // A provider preview instead starts over when the cover lifts.
    if (coveredBridge.current) {
      coveredBridge.current = false;
      receipt.clearStatement();
      retirePreview(true);
      return;
    }
    if (interruptedRequest.current) {
      interruptedRequest.current = false;
      // An Activity can disconnect effects without unmounting this review.
      // Keep the statement request for a read-only check after the cover lifts.
      setReview(null);
      setOverrides([]);
      setChoices(new Map());
      setReviewRevision((revision) => revision + 1);
      setError(unconfirmed.current
        ? checkImportMessage
        : 'The review was interrupted. Preview it again.');
    }
    return () => {
      if (liveBridge.current || activeBridgeEditor.current) {
        coveredBridge.current = true;
        liveBridge.current = null;
        activeBridgeEditor.current = null;
        void queryClient.cancelQueries({ queryKey: [simplefinMatchQuery, routeKey] });
        statementRequest.current = null;
        currentReview.current = null;
      }
      const controller = importController.current;
      if (!controller) return;
      interruptedRequest.current = !coveredBridge.current;
      currentReview.current = null;
      importController.current = null;
      activeRequest.current = null;
      controller.abort();
    };
  }, []);
  const fileRevision = useRef(source?.revision ?? 0);
  const manualAccountTrigger = useRef<View>(null);
  const destinationTrigger = useRef<View>(null);
  const filePicker = useRef<View>(null);
  const receiptHeading = useRef<Text>(null);
  const balanceTrigger = useRef<View>(null);
  const reviewHeading = useRef<Text>(null);
  const comparisonMessage = useRef<Text>(null);
  const importErrorRegion = useRef<View>(null);
  const importErrorMessage = useRef<Text>(null);
  const formScroll = useRef<ScrollView>(null);
  const formContent = useRef<View>(null);
  const formOffset = useRef(0);
  const [screenReader, setScreenReader] = useState<boolean | null>(null);
  const revealRequest = useRef<{ controller: AbortController; explicit: boolean } | null>(null);
  const resultShortcut = useRef<{ controller: AbortController; jump: () => void } | null>(null);
  const pendingAnnouncement = useRef<AbortController | null>(null);
  function cancelReveal() { revealRequest.current = null; }
  function cancelResponseFeedback() {
    cancelReveal();
    pendingAnnouncement.current = null;
  }
  useLayoutEffect(() => {
    if (Platform.OS === 'web') return;
    // The reader can change while an Activity cover disconnects effects.
    setScreenReader(null);
    let current = true;
    let changed = false;
    const subscription = AccessibilityInfo.addEventListener('screenReaderChanged', (enabled) => {
      changed = true;
      cancelReveal();
      setScreenReader(enabled);
    });
    // Never override a newer system event with a delayed initial response.
    // When detection fails, leave the reader in control of any jump.
    void AccessibilityInfo.isScreenReaderEnabled().catch(() => true).then((enabled) => {
      if (current && !changed) setScreenReader(enabled);
    });
    return () => { current = false; subscription.remove(); };
  }, []);
  const activityTrigger = useRef<View>(null);
  const accountVisit = useRef<{ action: 'balance' | 'activity'; away: boolean } | null>(null);
  const verifiedAccess = useSyncExternalStore(monitor.subscribe, () => {
    const snapshot = monitor.getSnapshot();
    return snapshot.status === 'ready' && snapshot.revision === revision;
  }, () => false);
  const focus = useInlineFocus<'response' | 'destination' | 'file' | 'picker' | 'header' | 'rocket-review'>();
  const pickerFocus = focus.target('picker', Platform.OS === 'web' ? filePicker : undefined);
  useEffect(() => {
    if (!focused) return;
    statementDestination.accountCreation.clear(routeKey);
    void receipt.settleStatement(monitor);
    if (!resumeFocus) return;
    setResumeFocus(false);
    // The returning web scene may already have focused its own main landmark.
    // Leave a reader who has moved to another control alone.
    if (Platform.OS !== 'web' || typeof document === 'undefined' || document.activeElement === document.body ||
        document.activeElement?.matches('main,[inert] *,[aria-hidden="true"] *')) focus.request('destination');
  }, [focused, receipt, monitor, resumeFocus, routeKey, statementDestination]);
  const { width, fontScale } = useWindowDimensions();
  const [headingWidth, setHeadingWidth] = useState(0);
  const [webTextScale, setWebTextScale] = useState(1);
  const [formatGroupWidth, setFormatGroupWidth] = useState(0);
  const [descriptionOptionsWidth, setDescriptionOptionsWidth] = useState(0);
  const textScale = Math.max(1, fontScale, webTextScale);
  const compact = width / textScale < 360;
  const sidePadding = compact ? 'px-[12px]' : 'px-4 md:px-7';
  const panelPadding = compact ? 'p-[12px]' : 'p-5';
  // Both cards share a column size. Measure the whole row, so adding the
  // decorative badge cannot shrink the measurement and toggle it back off.
  const showHeadingIcons = headingWidth / textScale >= 260;

  const destinations = useMemo(() => {
    const result = manualActivityAccounts(accounts.data ?? [], householdId, readerId);
    result.eligible.sort((a, b) => Number(b.is_manual) - Number(a.is_manual) || a.name.localeCompare(b.name));
    return result;
  }, [accounts.data, householdId, readerId]);
  const bridgeDestinations = destinations.eligible.filter((account) => acceptsSimplefinStatement(account, readerId));
  const bridgeCurrencies = bridgeDestinations.map(({ currency }) => currency);
  const bridgeDestinationState: SimplefinDestinations = accounts.isError || accounts.isPaused || destinations.scopeChanged
    ? { state: 'unavailable', retry: () => { void accounts.refetch(); } }
    : !accounts.isSuccess || accounts.isPlaceholderData ? { state: 'loading' }
      : accounts.isFetching ? { state: 'refreshing' }
        : { state: 'ready', currencies: bridgeCurrencies };
  const latestBridgeDestinations = useRef(bridgeDestinationState);
  latestBridgeDestinations.current = bridgeDestinationState;
  function bridgeAccessIsCurrent() {
    const access = monitor.getSnapshot();
    return !profileUnavailable && navigation.isFocused() && isCurrentSession() &&
      access.status === 'ready' && access.revision === revision;
  }
  const receiptRead = useRef<AbortController | null>(null);
  const [postingResult, setPostingResult] = useState<{
    id: string; value: 'checking' | 'unavailable' | number | null;
  } | null>(null);
  const postingStatus = postingId && postingResult?.id === postingId ? postingResult.value : undefined;
  const currentPosting = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!postingId) return;
    currentPosting.current = postingId;
    const reset = () => {
      const pending = receiptRead.current;
      receiptRead.current = null;
      pending?.abort();
      setPostingResult(null);
    };
    const stop = watchSimplefinVisibility(navigation, reset);
    const unsubscribe = monitor.subscribe(() => {
      const access = monitor.getSnapshot();
      if (access.status !== 'ready' || access.revision !== revision) reset();
    });
    return () => {
      currentPosting.current = null;
      stop();
      unsubscribe();
      reset();
    };
  }, [postingId, monitor, navigation, revision]);
  async function checkPosting() {
    if (!postingId || receiptRead.current || currentPosting.current !== postingId ||
        pendingPosting() !== postingId || !bridgeAccessIsCurrent()) return;
    const controller = new AbortController();
    receiptRead.current = controller;
    setPostingResult({ id: postingId, value: 'checking' });
    const result = await withRequestDeadline(
      (signal) => checkSimplefinImportReceipt(client, householdId, postingId, signal),
      'Could not check this import.', 15_000, controller,
    ).catch(() => 'unavailable' as const);
    if (receiptRead.current !== controller) return;
    receiptRead.current = null;
    if (currentPosting.current !== postingId || pendingPosting() !== postingId || !bridgeAccessIsCurrent()) {
      setPostingResult(null);
      return;
    }
    setPostingResult({ id: postingId, value: result });
    if (typeof result === 'number') void queryClient.invalidateQueries();
  }
  function bridgeIsCurrent(snapshot: SimplefinSnapshot) {
    return liveBridge.current === snapshot && bridgeAccessIsCurrent();
  }
  function clearBridge(interrupted: boolean) {
    if (!liveBridge.current) return;
    liveBridge.current = null;
    void queryClient.cancelQueries({ queryKey: [simplefinMatchQuery, routeKey] });
    currentReview.current = null;
    importController.current?.abort();
    importController.current = null;
    statementRequest.current = null;
    receipt.clearStatement();
    retirePreview(interrupted);
  }
  // A downloaded bank preview may not survive a change of reader, a hidden
  // tab or a trip to another app. Retire the entire form so the grid, any
  // review dialogs and pending mutation callbacks go away together.
  useLayoutEffect(() => {
    if (!bridge || liveBridge.current !== bridge.snapshot) return;
    const retire = () => clearBridge(true);
    if (!focused || !bridgeAccessIsCurrent() || destinations.scopeChanged) {
      retire();
      return;
    }
    return watchSimplefinVisibility(navigation, retire);
  }, [bridge, destinations.scopeChanged, focused, profileUnavailable, receipt, retirePreview]);

  function bridgeEditorIsCurrent(editor: BridgeAccountEditor) {
    const destinationState = latestBridgeDestinations.current.state;
    return activeBridgeEditor.current === editor && bridgeAccessIsCurrent() &&
      (destinationState === 'ready' || destinationState === 'refreshing') && currentSessionScope.current === editor.suggestion.sessionScope &&
      (Platform.OS === 'web' ? typeof document === 'undefined' || document.visibilityState === 'visible'
        : !AppState.currentState || AppState.currentState === 'active');
  }

  useLayoutEffect(() => {
    if (!bridgeEditor || activeBridgeEditor.current !== bridgeEditor) return;
    const retire = () => {
      if (activeBridgeEditor.current !== bridgeEditor) return;
      activeBridgeEditor.current = null;
      retirePreview(true);
    };
    if (!focused || !bridgeEditorIsCurrent(bridgeEditor) || destinations.scopeChanged) { retire(); return; }
    return watchSimplefinVisibility(navigation, retire);
  }, [bridgeEditor, bridgeDestinationState.state, focused, profileUnavailable, revision, retirePreview]);

  useLayoutEffect(() => {
    const returning = bridgeEditorReturn.current;
    if (bridgeEditor || !returning) return;
    bridgeEditorReturn.current = null;
    const frame = requestAnimationFrame(() => {
      if (activeBridgeEditor.current || !bridgeAccessIsCurrent()) return;
      const opener = returning.getOpener?.();
      if (Platform.OS === 'web') {
        focusReturnedControl({ opener, fallback: () => simplefinHeading.current });
      } else if (!AppState.currentState || AppState.currentState === 'active') {
        const target = opener ?? simplefinHeading.current;
        if (target) AccessibilityInfo.sendAccessibilityEvent(target, 'focus');
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [bridgeEditor, focused, profileUnavailable, revision]);

  const bankStatement = source?.bankStatement;
  const fileStatement = bankStatement?.format === 'simplefin' ? undefined : bankStatement;
  const appleCard = bankStatement?.format === 'apple-card' ? bankStatement : undefined;
  const transferProblems = useMemo(() => source?.transferLines?.map((line) => ({
    line, reason: 'The bank marked this row as a transfer. It stays out of the import.',
  })) ?? [], [source?.transferLines]);
  const transfersOnly = transferProblems.length > 0 && source?.grid.length === 1;
  const statementAccountType = fileStatement?.accountType === 'credit-card' ? 'credit' : 'depository';
  const bankAccountLabel = bridge ? 'manual bank account or card' : bankStatement?.accountType === 'credit-card' ? 'credit card' : 'bank account';
  const importable = bridge ? bridgeDestinations.filter(({ currency }) => currency === bridge.account.currency) : destinations.eligible;
  const destinationAccounts = fileStatement ? importable.filter(({ type, currency, owner_user_id }) =>
    currency === fileStatement.currency && type === statementAccountType && (!appleCard || owner_user_id === readerId)) : importable;
  const createdDestinationId = bridgeDestinationState.state === 'ready' && accounts.isFetchedAfterMount
    ? bridge?.createdDestinationId : undefined;
  const currentDestination = destinationAccounts.find(({ id }) => id === (accountChoice?.id ?? createdDestinationId));
  const selected = bankStatement && currentDestination && accountChoice && !sameStatementDestination(currentDestination, accountChoice)
    ? undefined : currentDestination;
  const destinationHasCardNumber = !!selected && hasPaymentCardNumber(selected.name);
  const selectedLabel = selected ? accountChoiceLabel(selected, accountQualifiers) : '';
  const offerBalanceReview = !!selected && bankStatement?.format !== 'simplefin' && canConfirmManualAccountBalance(selected, readerId);
  const currency = selected?.currency;
  const destinationSetupHelp = fileStatement && !destinationAccounts.length
    ? `Add a manual ${bankAccountLabel} in ${fileStatement.currency}, or choose another file.`
    : destinations.setup === 'empty' ? 'You can choose a file first. Add an account here, then select it to preview your transactions.'
      : destinations.setup ? ACTIVITY_SETUP_HELP[destinations.setup] : null;
  const confirmedSource = confirmedSingleAccount && (!bankStatement || !!selected);
  const canChooseDestination = accounts.isSuccess && !accounts.isPaused && !accounts.isPlaceholderData &&
    !destinations.scopeChanged && !profileUnavailable;
  const liveDestinationAccounts = useRef<AccountRow[]>([]);
  useLayoutEffect(() => {
    liveDestinationAccounts.current = canChooseDestination ? destinationAccounts : [];
    return () => { liveDestinationAccounts.current = []; };
  }, [canChooseDestination, destinationAccounts]);
  useLayoutEffect(() => {
    // Consume the new-account suggestion once. A background refresh must
    // pause a reviewed import without losing the verified destination.
    if (!createdDestinationId || !canChooseDestination) return;
    if (!accountChoice && selected) setAccountChoice(selected);
    setBridge((current) => current?.createdDestinationId === createdDestinationId
      ? { ...current, createdDestinationId: undefined } : current);
  }, [createdDestinationId, canChooseDestination, accountChoice, selected]);
  useLayoutEffect(() => {
    if (!bankStatement || !accountChoice || selected || !canChooseDestination || accounts.isFetching) return;
    // Clear the selection so a later account update cannot restore its confirmation.
    setAccountChoice(null);
    setConfirmedSingleAccount(false);
  }, [bankStatement, accountChoice, selected, canChooseDestination, accounts.isFetching]);
  const header = source?.grid[0];
  const detected = useMemo(() => detectColumns(header ?? []), [header]);
  const sourceAccounts = useMemo(() => source ? csvSourceAccounts(source.grid, columns) : null, [source, columns]);
  const soleSource = defaultCsvSourceAccount(sourceAccounts);
  const resolvedSourceValue = sourceValue ?? soleSource;
  const { dateOrder, amountSign, amountFormat } = formats.get(resolvedSourceValue) ?? {};
  const selectedSource = sourceAccounts?.groups.find(({ value }) => value === resolvedSourceValue);
  const multiSource = (sourceAccounts?.groups.length ?? 0) > 1;
  const rocketMissingDetails = Boolean(sourceAccounts?.missingAccountDetails);
  const rocketNoVerifiedSource = rocketMissingDetails && !sourceAccounts?.groups.some(({ ambiguous }) => !ambiguous);
  const unassignedGuidance = rocketNoVerifiedSource
    ? 'Choose an original bank statement for one account. You can also re-export from Rocket Money with the account details filled in.'
    : rocketMissingDetails
      ? 'Complete rows are still available. Choose a source and destination and check the statement format to review eligible rows. Use the original bank statement if the source is still unclear.'
      : undefined;
  const sourceLabel = selectedSource ? csvSourceAccountLabel(selectedSource) : undefined;
  const sourceName = sourceLabel && selectedSource && sourceAccounts &&
    sourceAccounts.groups.some((group) => group !== selectedSource && csvSourceAccountLabel(group) === sourceLabel)
    ? `${sourceLabel} · Source ${sourceAccounts.groups.indexOf(selectedSource) + 1}` : sourceLabel;
  const sourceNumber = selectedSource?.accountNumber;
  const sourceConfirmed = sourceAccounts ? Boolean(selectedSource && !selectedSource.ambiguous) : confirmedSource;
  const columnError = source ? importColumnProblem(columns, header) : null;
  const suggestedDestination = accountSuggestion && scope && focused && !bridge && !selected && !profileUnavailable &&
    (!accountSuggestion.repeat || !multiSource) &&
    accountSuggestion.revision === revision && accountSuggestion.sessionScope === sessionScope &&
    accounts.isSuccess && accounts.isFetchedAfterMount && !accounts.isFetching && !accounts.isPaused && !accounts.isPlaceholderData
    ? destinationAccounts.find((account) => account.id === accountSuggestion.accountId &&
      (accountSuggestion.repeat || account.owner_user_id === readerId) &&
      csvImportDestinationIdentity(account) === accountSuggestion.destinationIdentity) : undefined;
  const suggestedAccount = useMemo(() => {
    if (!suggestedDestination || !source || bankStatement) return suggestedDestination;
    if (columnError) return undefined;
    const matches = csvMatchesSuggestedCurrency(source.grid, columns, detected.currency ?? columns.currency,
      sourceAccounts, selectedSource, suggestedDestination.currency);
    return matches ? suggestedDestination : undefined;
  }, [suggestedDestination, source, bankStatement, columnError, columns, detected.currency, sourceAccounts, selectedSource]);
  const liveSuggestedAccount = useRef<AccountRow | undefined>(undefined);
  useLayoutEffect(() => {
    liveSuggestedAccount.current = suggestedAccount;
    return () => { liveSuggestedAccount.current = undefined; };
  }, [suggestedAccount]);
  const fromMintea = header ? isMinteaTransactionExport(header) : false;
  const formatGroups = fromMintea ? 2 : 3;
  const formatColumnWidth = (formatGroupWidth - formatGroupGap * (formatGroups - 1)) / formatGroups / textScale;
  const inlineFormat = formatColumnWidth >= 215;
  const formatWidth = inlineFormat ? formatColumnWidth : formatGroupWidth / textScale;
  const formatGroupClass = inlineFormat ? 'min-w-0 flex-1 gap-2' : 'min-w-0 gap-2';
  const suggestedSign = header && !fromMintea ? suggestedCsvAmountSign(header, columns) : undefined;
  const selectedAmountSign = bankStatement ? 'positive-inflow' : amountSign ?? suggestedSign?.sign;
  const needsSign = columns.amount !== undefined && !fromMintea &&
    (!selectedAmountSign || (selectedAmountSign === 'direction-column' && columns.direction === undefined));
  const destinationIdentity = selected ? csvImportDestinationIdentity(selected) : undefined;
  const appleSelectionKey = appleCard && selected
    ? JSON.stringify([source?.revision, readerId, householdId, revision, destinationIdentity, selected.name, selected.is_manual,
      selected.plaid_item_id, selected.plaid_account_id])
    : null;
  const appleExcluded = appleSelection?.key === appleSelectionKey ? appleSelection.excluded : undefined;
  const previousAppleSelectionKey = useRef(appleSelectionKey);
  useLayoutEffect(() => {
    if (previousAppleSelectionKey.current && previousAppleSelectionKey.current !== appleSelectionKey) setConfirmedSingleAccount(false);
    previousAppleSelectionKey.current = appleSelectionKey;
  }, [appleSelectionKey]);
  function appleSelectionLocked() {
    const statement = statementRequest.current;
    return !!statement?.submitted && isAppleCardImport(statement.input);
  }
  const appleLocked = appleSelectionLocked();
  useEffect(() => {
    if (appleSelection && appleSelection.key !== appleSelectionKey) setAppleSelection(null);
  }, [appleSelection, appleSelectionKey]);
  const reportingYear = Number(today.slice(0, 4));
  const rocketReviewKey = rocketMissingDetails && !bankStatement && selected && sourceConfirmed && canChooseDestination
    ? JSON.stringify([source?.revision, readerId, householdId, revision, destinationIdentity, selected.name,
      selected.is_manual, selected.plaid_item_id, selected.plaid_account_id, resolvedSourceValue, columns,
      dateOrder, selectedAmountSign, amountFormat, reportingYear])
    : undefined;
  const activeRocketReview = rocketReview?.key === rocketReviewKey ? rocketReview : undefined;
  const confirmedRocketLines = rocketReviewKey ? activeRocketReview?.confirmed ?? noRocketConfirmations : undefined;
  useEffect(() => {
    if (rocketReview && rocketReview.key !== rocketReviewKey) setRocketReview(undefined);
  }, [rocketReview, rocketReviewKey]);
  const setupKey = JSON.stringify([source?.revision, readerId, householdId, revision, destinationIdentity, selected?.name,
    selected?.is_manual, selected?.plaid_item_id, selected?.plaid_account_id, resolvedSourceValue, confirmedSingleAccount,
    columns, dateOrder, selectedAmountSign, amountFormat, reportingYear, appleSelectionKey,
    appleExcluded && [...appleExcluded].sort((a, b) => a - b),
    confirmedRocketLines?.size ? [...confirmedRocketLines].sort((a, b) => a - b) : undefined]);
  const descriptionReview = numberChoice?.key === setupKey ? numberChoice : null;
  const descriptionChoice = descriptionReview?.value;
  const omitCardRows = descriptionReview?.omitCardRows === true;
  const reviewKey = JSON.stringify([setupKey, descriptionChoice, omitCardRows]);
  const reviewAttempt = `${reviewRevision}:${reviewKey}`;
  useLayoutEffect(() => {
    currentReview.current = reviewAttempt;
    return () => { currentReview.current = null; };
  }, [reviewAttempt]);
  useEffect(() => {
    if (numberChoice && numberChoice.key !== setupKey) setNumberChoice(null);
  }, [numberChoice, setupKey]);
  const activeReview = review?.key === reviewKey ? review : null;
  const plan = activeReview?.plan ?? null;
  const pendingImportCheck = unconfirmed.current?.key === reviewKey;
  const recheckingFile = !bridge && pendingImportCheck && !plan;
  const approvedRows = useMemo(() => {
    if (!plan) return [];
    const chosen = new Set(overrides);
    return [...plan.toImport, ...plan.possibleMatches.filter(({ line }) => chosen.has(line))]
      .sort((a, b) => a.line - b.line);
  }, [plan, overrides]);
  const parseOptions = useMemo(() => ({
    lines: source?.lines,
    requireSourceAccount: true, sourceAccountValue: resolvedSourceValue,
    dateOrder: bankStatement ? 'iso' as const : dateOrder, amountSign: selectedAmountSign,
    amountFormat: bankStatement ? 'decimal-point' as const : amountFormat,
    currency, reportingYear, confirmedRocketLines,
  }), [source?.lines, resolvedSourceValue, dateOrder, selectedAmountSign, amountFormat, bankStatement, currency, reportingYear, confirmedRocketLines]);
  const statement = useMemo(() => {
    if (!source || columnError || (!sourceConfirmed && !appleSelectionKey)) return null;
    const parsed = buildImportRows(source.grid, columns, parseOptions);
    if (transferProblems.length) return { ...parsed,
      problems: [...parsed.problems, ...transferProblems].sort((a, b) => a.line - b.line) };
    if (!appleCard) return parsed;
    return { ...parsed, rows: parsed.rows.map((row) => ({
      ...row, transactionDate: appleCard.transactionDates.get(row.line),
      ...(appleCard.paymentLines.has(row.line) ? { transferCandidate: true } : {}),
    })) };
  }, [source, columnError, sourceConfirmed, columns, parseOptions, appleCard, appleSelectionKey, transferProblems]);
  const limitExceeded = (statement?.rows.length ?? 0) > CSV_IMPORT_ROW_LIMIT;
  const selectedStatement = useMemo(() => {
    if (!statement || !appleExcluded?.size) return statement;
    const rows = statement.rows.filter(({ line }) => !appleExcluded.has(line));
    return {
      ...statement,
      rows,
      problems: [...statement.problems, ...statement.rows.filter(({ line }) => appleExcluded.has(line))
        .map(({ line }) => ({ line, reason: 'Skipped by choice before matching' }))].sort((a, b) => a.line - b.line),
    };
  }, [statement, appleExcluded]);
  const paymentCardLines = useMemo(() => new Set(selectedStatement?.rows
    .filter(statementRowHasPaymentCardNumber).map(({ line }) => line)), [selectedStatement]);
  // The duplicate check also receives original bank descriptions. Never send a
  // masked reference without an explicit choice. Rows with a probable card
  // number have a separate omission and are never eligible for full text.
  const numberLines = useMemo(() => {
    const lines = new Set<number>();
    if (selectedStatement && !limitExceeded) {
      for (const { line, description, originalDescription } of selectedStatement.rows) {
        if (!paymentCardLines.has(line) && (maskCsvAccountText(description, sourceNumber) !== description ||
          (originalDescription && maskCsvAccountText(originalDescription, sourceNumber) !== originalDescription))) lines.add(line);
      }
    }
    return lines;
  }, [limitExceeded, paymentCardLines, sourceNumber, selectedStatement]);
  const parsed = useMemo(() => {
    if (!sourceConfirmed || !selectedStatement) return null;
    const skippedReferences = descriptionChoice === 'skip-rows' ? [...numberLines] : [];
    if (!paymentCardLines.size && !skippedReferences.length) return selectedStatement;
    const excluded = new Set([...paymentCardLines, ...skippedReferences]);
    return {
      ...selectedStatement,
      rows: selectedStatement.rows.filter(({ line }) => !excluded.has(line)),
      problems: [...selectedStatement.problems,
        ...[...paymentCardLines].map((line) => ({ line, reason: paymentCardRowReason })),
        ...skippedReferences.map((line) => ({ line, reason: 'Skipped by choice · number in description' }))]
        .sort((a, b) => a.line - b.line),
    };
  }, [descriptionChoice, numberLines, paymentCardLines, selectedStatement, sourceConfirmed]);
  const formatConfirmed = parsed && !parsed.dateOrderAssumed && !parsed.amountFormatAssumed && !needsSign;
  const rocketCandidates = formatConfirmed ? parsed.recoverableUnassignedRows : undefined;
  const unassignedCount = parsed?.sourceScope?.unassigned ?? sourceAccounts?.unassigned ?? 0;
  const categoryLabels = parsed?.sourceReview?.categoryByLine;
  const checkCategories = !!plan && !!categoryLabels && approvedRows.some(({ line }) => categoryLabels.has(line));
  const tree = useQuery({ ...categoryTreeQuery(client), enabled: checkCategories && !profileUnavailable,
    staleTime: 0, refetchOnWindowFocus: 'always' });
  const suggestions = useMemo(() => {
    if (!checkCategories || !categoryLabels || !tree.data) return [];
    return csvCategorySuggestions({
      categoryByLine: categoryLabels, householdId, approvedRows, groups: tree.data,
      categories: tree.data.flatMap((group) => group.categories),
    }).filter(({ source, category, group }) => ![source, category.name, group.name].some(hasPaymentCardNumber));
  }, [approvedRows, categoryLabels, checkCategories, householdId, tree.data]);
  const kept = useMemo(() => reviewedCsvCategories(choices, suggestions), [choices, suggestions]);
  const categoriesUnavailable = tree.isError || tree.isPaused || profileUnavailable;
  const checkingCategories = checkCategories && !categoriesUnavailable && (tree.isFetching || tree.isPending);
  const categoryCheckBlocked = !kept || checkingCategories || (choices.size > 0 && categoriesUnavailable);
  const sourceReview = useMemo(() => {
    if (!parsed || (!formatConfirmed && parsed.rows.length > 0)) return null;
    const counts: Record<CsvSourceField, number> = { category: 0, note: 0, tag: 0, reportExclusion: 0 };
    const rows = plan ? approvedRows : parsed.rows;
    for (const { line } of rows) {
      for (const field of parsed.sourceReview?.fieldsByLine.get(line) ?? []) {
        if (field !== 'category' || !kept?.byLine.has(line)) counts[field]++;
      }
    }
    const fields = (Object.keys(sourceFieldLabels) as CsvSourceField[]).filter((field) => counts[field] > 0);
    const allocations = parsed.sourceReview?.skippedAllocations ?? 0;
    const transfers = !!appleCard && rows.some((row) => row.transferCandidate);
    return fields.length || allocations || transfers ? { counts, fields, allocations, transfers } : null;
  }, [appleCard, approvedRows, formatConfirmed, kept, parsed, plan]);
  const overlappingSources = !selected ? [] : bridge
    ? [...(bridge.submittedSourcePositions.get(selected.id) ?? [])].filter((position) => position !== bridge.snapshot.accounts.indexOf(bridge.account))
    : [...mappings].flatMap(([sourceKey, progress]) =>
      sourceKey !== resolvedSourceValue && progress.destination.id === selected.id ? [sourceKey] : []);
  const overlapKey = overlappingSources.length ? JSON.stringify([setupKey, overlappingSources.sort()]) : null;
  const appleReviewChanged = appleLocked && statementRequest.current?.key !== reviewKey;
  const canPreview = !appleReviewChanged && (!bridge || !!bridge.account.reviewId) && !profileUnavailable && accounts.isSuccess && !accounts.isFetching && !accounts.isPaused && !!selected && !!parsed?.rows.length &&
    formatConfirmed && !limitExceeded && !destinationHasCardNumber && (!paymentCardLines.size || omitCardRows) &&
    (!numberLines.size || !!descriptionChoice) && (!overlapKey || overlapKey === acknowledgedOverlap);
  const previewHelp = !selected ? 'Choose a destination account to preview this file.'
    : overlapKey && overlapKey !== acknowledgedOverlap ? 'Confirm that the sources belong in the same destination account.'
    : parsed?.dateOrderAssumed ? 'Choose the date order in Statement format.'
    : needsSign ? 'Choose how the file marks money in and out under Amount signs.'
    : parsed?.amountFormatAssumed ? 'Choose a decimal separator in Statement format.'
    : paymentCardLines.size && !omitCardRows ? 'Skip the affected rows or choose a corrected statement to preview.'
    : numberLines.size && !descriptionChoice ? 'Choose how to handle numbers in descriptions before previewing.'
    : (omitCardRows || descriptionChoice === 'skip-rows') && !parsed?.rows.length ? 'No rows left to preview. Choose another file or review the descriptions.'
    : null;
  let statementNextStep: string | undefined;
  if (source && !bridge && !plan && !pendingImportCheck && !profileUnavailable && !transfersOnly && !rocketNoVerifiedSource) {
    if (multiSource && !sourceConfirmed) {
      statementNextStep = 'Choose a source account from this file to continue.';
    } else if (!selected && canChooseDestination) {
      statementNextStep = destinationSetupHelp ? 'Add an account under Destination account to continue.'
        : 'Choose where these transactions belong under Destination account.';
    } else if (columnError) {
      statementNextStep = 'Match the required columns under Statement format.';
    } else if (selected && !sourceConfirmed) {
      statementNextStep = appleCard ? 'Review and confirm the Apple Card statement.' : sourceAccounts
        ? 'Choose the source account for these transactions.'
        : 'Confirm this file under Source account to continue.';
    } else if (canPreview) {
      statementNextStep = rocketCandidates?.length && !activeRocketReview
        ? 'Review eligible unassigned rows, or preview the complete rows.'
        : 'Select Preview import to check for existing matches.';
    } else if (selected && (parsed?.dateOrderAssumed || needsSign || parsed?.amountFormatAssumed)) {
      statementNextStep = 'Finish checking the date and amount settings under Statement format.';
    }
  }
  const currentMapping = resolvedSourceValue === undefined ? undefined : mappings.get(resolvedSourceValue);
  const previousDestination = currentMapping?.destination;
  const reusableDestination = previousDestination && !selected ? destinationAccounts.find((account) =>
    csvImportDestinationIdentity(account) === previousDestination.identity) : undefined;

  useEffect(() => {
    if (review && review.key !== reviewKey) {
      setReview(null);
      setOverrides([]);
      setChoices(new Map());
    }
  }, [review, reviewKey]);
  useEffect(() => {
    if (!accounts.isSuccess || accounts.isFetching || accounts.isPaused) return;
    const identities = new Set(importable.map(csvImportDestinationIdentity));
    setDone((current) => current && !identities.has(current.scope.destination.identity) ? null : current);
    setMappings((current) => {
      const invalid = [...current].filter(([, progress]) => progress.outcome && !identities.has(progress.destination.identity));
      if (!invalid.length) return current;
      const next = new Map(current);
      for (const [key, { destination }] of invalid) next.set(key, { destination });
      return next;
    });
  }, [accounts.isSuccess, accounts.isFetching, accounts.isPaused, importable]);

  const simplefinMatchInput = bridge && activeReview && approvedRows.length
    ? { ...activeReview.input, rows: approvedRows } : null;
  const simplefinMatchKey = [simplefinMatchQuery, routeKey, revision, reviewRevision, simplefinMatchInput?.bankStatement?.requestId,
    simplefinMatchInput?.rows.map(({ line }) => line)] as const;
  const matchAccountsReady = canChooseDestination && accounts.isFetchedAfterMount && !accounts.isFetching;
  const simplefinScopeReady = Boolean(bridge && bridgeIsCurrent(bridge.snapshot));
  const simplefinMatchRead = useQuery({
    queryKey: simplefinMatchKey,
    enabled: Boolean(simplefinMatchInput && matchAccountsReady && simplefinScopeReady),
    queryFn: ({ signal }) => withQueryDeadline(signal, (request) => {
      if (!simplefinMatchInput || !bridge || !bridgeIsCurrent(bridge.snapshot) || currentReview.current !== reviewAttempt) {
        return Promise.reject(new Error(simplefinMatchError));
      }
      return fetchSimplefinDestinationMatches(client, simplefinMatchInput, request);
    }, simplefinMatchError),
    networkMode: 'always',
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
  });
  const simplefinMatches = simplefinMatchInput && simplefinScopeReady && matchAccountsReady && simplefinMatchRead.isSuccess &&
    !simplefinMatchRead.isFetching && !simplefinMatchRead.isPaused && !simplefinMatchRead.isPlaceholderData
    ? reviewSimplefinMatches(simplefinMatchRead.data, accounts.data, householdId, readerId, simplefinMatchInput, sourceNumber) : null;
  const simplefinReviewKey = simplefinMatches ? JSON.stringify([simplefinMatchKey, simplefinMatches.signature]) : null;
  const simplefinConfirmed = Boolean(simplefinMatches && (!simplefinMatches.accounts.length ||
    confirmedSimplefinMatches === simplefinReviewKey));
  const simplefinMatchUnavailable = accounts.isError || accounts.isPaused || simplefinMatchRead.isError || simplefinMatchRead.isPaused ||
    (matchAccountsReady && simplefinMatchRead.isSuccess && !simplefinMatchRead.isFetching && !simplefinMatches);
  useLayoutEffect(() => {
    liveSimplefinReview.current = simplefinReviewKey ? { key: simplefinReviewKey, confirmed: simplefinConfirmed } : null;
    return () => { liveSimplefinReview.current = null; };
  }, [simplefinReviewKey, simplefinConfirmed]);
  useEffect(() => {
    if (confirmedSimplefinMatches && confirmedSimplefinMatches !== simplefinReviewKey) setConfirmedSimplefinMatches(null);
  }, [confirmedSimplefinMatches, simplefinReviewKey]);

  function currentSimplefinMatches(matches: SimplefinMatches, input: SimplefinMatchInput) {
    const current = queryClient.getQueryState<AccountRow[]>(accountQuery.queryKey);
    return current?.status === 'success' && current.fetchStatus === 'idle'
      ? reviewSimplefinMatches(matches, current.data, householdId, readerId, input, sourceNumber) : null;
  }

  const run = useMutation({
    // An offline review must not become a queued write when the connection returns.
    networkMode: 'always',
    retry: false,
    mutationFn: async ({ input, approval, simplefinMatches: reviewedMatches, scope, attempt, controller }: ImportRequest) => {
      if (input.rows.some(statementRowHasPaymentCardNumber)) {
        throw new Error('This review contains a possible full payment card number. Skip the affected rows or choose a corrected statement.');
      }
      const [reader, [destination]] = await withRequestDeadline((signal) => Promise.all([
        fetchProfile(client, signal), fetchActiveAccountsForExport(client, input.accountId, signal),
      ]).catch((error: unknown) => {
        // These reads can throw raw gateway responses without a status.
        // Keep the two local sign-in and destination messages.
        if (error instanceof Error && (error.message === 'Not signed in' ||
            error.message === 'This account is no longer available. Choose another account.')) throw error;
        throw new ImportConnectionError();
      }), 'The destination check took too long. No import started.', 15_000, controller);
      if (controller.signal.aborted || !isCurrentSession() || currentReview.current !== attempt ||
          reader.id !== readerId || reader.household_id !== householdId || !destination ||
          !manualActivityAccounts([destination], householdId, readerId).eligible.length ||
          (bridge && (!bridgeIsCurrent(bridge.snapshot) || !acceptsSimplefinStatement(destination, readerId, bridge.account.currency))) ||
          destination.name !== scope.destination.name || csvImportDestinationIdentity(destination) !== scope.destination.identity) {
        throw new Error('The destination or your household access changed. Choose the account and review the import again.');
      }
      if (approval) {
        if (input.bankStatement?.format === 'simplefin') {
          const approved = new Set(approval.approved);
          const matchInput = { ...input, rows: input.rows.filter(({ line }) => approved.has(line)) };
          const bridgeReviewIsCurrent = () => bridge && bridgeIsCurrent(bridge.snapshot) && currentReview.current === attempt &&
            !controller.signal.aborted && importController.current === controller;
          const { matches, freshAccounts } = await withRequestDeadline(async (signal) => {
            const matches = await fetchSimplefinDestinationMatches(client, matchInput, signal);
            // Other accounts can affect a match label even when their transactions did not match.
            const freshAccounts = matches.length && bridgeReviewIsCurrent() ? await fetchAccounts(client, signal) : undefined;
            return { matches, freshAccounts };
          },
            simplefinMatchError, 15_000, controller)
            .catch(() => { throw new Error(`${simplefinMatchError} No import started.`); });
          if (!bridgeReviewIsCurrent()) {
            throw new Error('The import review changed. No import started.');
          }
          const currentMatches = currentSimplefinMatches(matches, matchInput);
          const freshMatches = freshAccounts
            ? reviewSimplefinMatches(matches, freshAccounts, householdId, readerId, matchInput, sourceNumber) : currentMatches;
          if (freshAccounts && freshMatches?.signature !== currentMatches?.signature) void accounts.refetch();
          if (!currentMatches || !freshMatches) throw new Error(`${simplefinMatchError} No import started.`);
          if (currentMatches.signature !== reviewedMatches || freshMatches.signature !== reviewedMatches) {
            throw new Error('The matches in your other accounts changed. No import started.');
          }
        }
        unconfirmed.current = { key: scope.key, lines: new Set(approval.approved) };
        if (bridge) {
          // Keep the pairing once the approval can reach the ledger, even if its reply is lost.
          const position = bridge.snapshot.accounts.indexOf(bridge.account);
          setBridge((current) => {
            if (!current || current.snapshot !== bridge.snapshot) return current;
            const previous = current.submittedSourcePositions.get(destination.id);
            if (previous?.has(position)) return current;
            const submittedSourcePositions = new Map(current.submittedSourcePositions).set(destination.id, new Set(previous).add(position));
            return { ...current, submittedSourcePositions };
          });
        }
      }
      if (approval && input.bankStatement?.format === 'simplefin') {
        receipt.rememberSimplefinPosting(readerId, householdId, sessionScope, routeKey, input.bankStatement.requestId);
      }
      return withRequestDeadline((signal) => prepareCsvImport(client, input, approval, signal), approval
        ? 'Mintea couldn’t confirm the import. The rows may already be in Activity.'
        : 'The preview took too long. Your file and settings are still here.', 15_000, controller);
    },
    onSuccess: (result, { input, scope, approval, controller, attempt }) => {
      if (importController.current !== controller) return;
      if (bridge && !bridgeIsCurrent(bridge.snapshot)) { clearBridge(true); return; }
      if (isAppleCardImport(input) && (!isCurrentSession() || currentReview.current !== attempt)) return;
      if (input.bankStatement?.format === 'simplefin' && (approval || result.statementSaved) &&
          pendingPosting() === input.bankStatement.requestId) {
        receipt.clearSimplefinPosting(input.bankStatement.requestId);
      }
      const checked = unconfirmed.current?.key === scope.key ? unconfirmed.current.lines : null;
      unconfirmed.current = null;
      setChoices(new Map());
      const statement = statementRequest.current;
      if (statement?.input === input && (result.statementSaved || (approval && !result.changed))) statement.saved = true;
      if (result.changed) {
        recordMapping(scope.sourceKey, scope.destination, csvImportOutcome(result.plan, scope.skipped));
        const verifyInActivity = !!approval && !input.bankStatement && result.imported === 0;
        const verification = verifyInActivity ? changedCsvMatches(result.plan, approval) : undefined;
        setReview({ plan: result.plan, key: scope.key, input, verification, verifyInActivity });
        setOverrides([]);
        setReviewRevision((revision) => revision + 1);
        if (!verification) setError(verifyInActivity
          ? 'The ledger changed since your preview. Check account activity, then review the updated rows and any category choices.'
          : 'The ledger changed since your preview. Review the updated rows and any category choices before importing again.', controller);
        void queryClient.invalidateQueries();
      } else if (approval) {
        receipt.clearStatement();
        const lines = new Set(approval.approved);
        const outcome = csvImportOutcome(result.plan, scope.skipped, { approval, imported: result.imported });
        recordMapping(scope.sourceKey, scope.destination, outcome);
        const postedRows = result.imported === lines.size ? input.rows.filter(({ line }) => lines.has(line)) : null;
        const totals = postedRows ? sumImportAmounts(postedRows) : null;
        const transferHints = input.bankStatement ? 0 : postedRows?.filter((row) => row.transferCandidate && !row.hidden).length ?? 0;
        const reportDates = postedRows?.filter(({ hidden }) => !hidden).map(({ date }) => date).sort();
        const start = reportDates?.at(0);
        const end = reportDates?.at(-1);
        setDone({ count: result.imported, categorized: totals ? approval.categoryReview?.assignments.length ?? 0 : 0,
          transferHints, currency: input.currency, scope, totals, outcome, reportPeriod: start && end ? { start, end } : null });
        setReview(null);
        void queryClient.invalidateQueries();
      } else {
        recordMapping(scope.sourceKey, scope.destination, csvImportOutcome(result.plan, scope.skipped));
        setDone(null);
        setOverrides([]);
        let verification: string | undefined;
        let verifyInActivity = false;
        if (checked?.size) {
          const matches = result.plan.duplicates.filter(({ line }) => checked.has(line)).length;
          const count = bridge
            ? checked.size === 1
              ? matches ? 'Your selected row was already imported.' : 'No matching import was confirmed for your selected row.'
              : `${matches.toLocaleString()} of ${checked.size.toLocaleString()} selected rows were already imported.`
            : fileMatchCount(matches, checked.size);
          verification = count + ' This check added no transactions.' +
            (matches < checked.size ? ' Check Activity before importing again.' : '');
          verifyInActivity = !bridge && matches < checked.size;
        }
        setReview({ plan: result.plan, key: scope.key, input, verification, verifyInActivity });
        setReviewRevision((revision) => revision + 1);
      }
    },
    onError: (caught, { approval, scope, controller, input, attempt }) => {
      if (importController.current !== controller) return;
      if (bridge && !bridgeIsCurrent(bridge.snapshot)) { clearBridge(true); return; }
      if (isAppleCardImport(input) && (!isCurrentSession() || currentReview.current !== attempt)) return;
      recordMapping(scope.sourceKey, scope.destination);
      setError(importFailureMessage(caught, Boolean(approval), unconfirmed.current?.key === scope.key), controller);
      if (approval) {
        // The server may already have committed. Retire even a previously
        // captured submit handler and ask the matcher before offering Save.
        currentReview.current = null;
        setReviewRevision((revision) => revision + 1);
        setReview(null);
        setOverrides([]);
        setChoices(new Map());
        void queryClient.invalidateQueries({ refetchType: 'none' });
      }
    },
    onSettled: (_result, _error, request) => {
      if (request && importController.current !== request.controller) return;
      importController.current = null;
      activeRequest.current = null;
    },
    gcTime: 0,
  });
  const busy = choosingFile || run.isPending || bridgeBusy;
  const columnRoles = Object.keys({ ...detected, ...columns }) as Array<keyof ColumnMapping>;
  const columnsEdited = columnRoles.some((role) => columns[role] !== detected[role]);
  const mappingEdited = columnsEdited || confirmedSingleAccount ||
    ((!multiSource || !currentMapping) && (!!accountChoice || formats.has(resolvedSourceValue)));
  const hasReviewChoices = !done && Boolean(appleExcluded?.size || confirmedRocketLines?.size || omitCardRows || descriptionChoice ||
    (plan && (overrides.length || choices.size)));
  const reviewEditable = !!plan && (plan.toImport.length > 0 || plan.possibleMatches.length > 0);
  const exactCsvReview = !bankStatement && !!activeReview?.verification && !reviewEditable && !plan?.pendingMatches.length;
  // A receipt only completes the current source. Ignore untouched sources and
  // previews whose remaining rows were already matched or deferred by the bank.
  const otherDraftCount = sourceAccounts && multiSource ? sourceAccounts.groups.filter(({ value, ambiguous }) => {
    if (ambiguous || value === resolvedSourceValue) return false;
    const progress = mappings.get(value);
    return progress ? csvMappingUnfinished(progress) : formats.has(value);
  }).length : 0;
  const currentMappingUnfinished = multiSource && currentMapping && csvMappingUnfinished(currentMapping);
  const importUncertain = !bridge && unconfirmed.current !== null;
  const ownDraft = !done && (importUncertain || hasReviewChoices || (plan ? reviewEditable : mappingEdited || currentMappingUnfinished));
  const otherDraftNotice = otherDraftCount === 1
    ? 'Another source in this file has unfinished mapping work.'
    : `${otherDraftCount.toLocaleString()} other sources in this file have unfinished mapping work.`;
  // A confirmed commit may still be refreshing queries when its receipt appears.
  const refreshingAfterCommit = !!done && run.variables?.approval !== undefined;
  const exitBusy = choosingFile || pickingAccount || pickingSource || (run.isPending && !refreshingAfterCommit);
  const exit = useDraftExit({
    enabled: !bridgeEditor,
    ...(headerReview && { onEscape: () => finishHeaderReview(headerReview, false) }),
    dirty: !!source && (ownDraft || otherDraftCount > 0),
    busy: exitBusy,
    dismiss,
    message: sourceChange ? 'Switching sources clears your row, category, and description choices for this review.'
      : importUncertain ? 'Mintea couldn’t confirm the import. Check Activity before importing this file again.'
        : otherDraftCount ? `${otherDraftNotice} Discarding clears your unfinished CSV mapping and review choices. Imported transactions stay in Activity.`
          : bankStatement ? 'Your statement and review choices for this import will be cleared.'
            : 'Your CSV mapping and review choices for this import will be lost.',
  });
  const confirmingDiscard = Boolean(exit.confirmation);
  useEffect(() => {
    const returning = headerDiscardReturn.current;
    if (!returning || confirmingDiscard) return;
    const frame = requestAnimationFrame(() => {
      if (headerDiscardReturn.current !== returning) return;
      headerDiscardReturn.current = null;
      if (currentReview.current === returning.attempt && isCurrentSession() && navigation.isFocused()) {
        focusReturnedControl({ opener: filePicker.current, fallback: () => null });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [confirmingDiscard, isCurrentSession, navigation]);
  const accountEditorBlocked = Boolean(bridgeEditor) || exitBusy || bridgeBusy || profileUnavailable || Boolean(exit.confirmation) || appleLocked;

  function stageSourceChange(change: SourceChange | null) {
    pendingSourceChange.current = change;
    setSourceChange(change);
  }

  function closeSourcePicker() {
    setPickingSource(false);
    if (pendingSourceChange.current?.phase === 'closing-picker') stageSourceChange(null);
  }

  useIosDismissalRecovery(sourceChange?.phase === 'closing-picker' ? sourceChange : null, (change) => {
    if (pendingSourceChange.current === change) closeSourcePicker();
  });

  useLayoutEffect(() => {
    if (sourceChange !== pendingSourceChange.current || !sourceChange) return;
    if (sourceChange.phase === 'confirming' && !exit.confirmation) stageSourceChange(null);
    if (sourceChange.phase !== 'request') return;
    if (!focused || activeRequest.current || currentReview.current !== sourceChange.attempt) {
      stageSourceChange(null);
      return;
    }
    exit.confirmReset(() => {
      if (!activeRequest.current && currentReview.current === sourceChange.attempt) applySource(sourceChange.group);
    });
    stageSourceChange({ ...sourceChange, phase: 'confirming' });
  }, [exit.confirmation, exit.confirmReset, focused, sourceChange]);

  function addManualAccount(opener: unknown = manualAccountTrigger.current, preview?: SimplefinDestinationPreview) {
    if (activeRequest.current || accountEditorBlocked || appleSelectionLocked() || !navigation.isFocused() || !isCurrentSession()) return false;
    const access = monitor.getSnapshot();
    if (!scope || access.status !== 'ready' || access.revision !== revision) return false;
    if (activeBridgeEditor.current) return false;
    if (preview) {
      const { account, snapshot, getOpener } = preview;
      if (!snapshot.accounts.includes(account) || !isManualAccountCurrency(account.currency) || !account.reviewId ||
          !account.transactions.length || account.transactions.length > CSV_IMPORT_ROW_LIMIT) return false;
      function canOpenEditor() {
        const latest = latestBridgeDestinations.current;
        return !activeRequest.current && !activeBridgeEditor.current && !pendingSourceChange.current && bridgeAccessIsCurrent() &&
          currentReview.current === reviewAttempt && latest.state === 'ready' && (bridge
            ? liveBridge.current === snapshot && !latest.currencies.includes(account.currency)
            : !source && !liveBridge.current);
      }
      if (!canOpenEditor()) return false;
      function openEditor() {
        if (!canOpenEditor()) return;
        const editor = { account, snapshot, getOpener, suggestion: {
          currency: account.currency, originatingRoute: routeKey, viewer: readerId, householdId, revision, sessionScope,
        } };
        activeBridgeEditor.current = editor;
        setBridgeEditor(editor);
      }
      if (bridge) exit.confirmReset(openEditor);
      else openEditor();
      return true;
    }
    if (bridge) return false;
    receipt.rememberStatement(readerId, householdId, revision, scope, source ? {
      source, columns, showColumns, sourceValue, confirmedSingleAccount, formats, mappings, sessionScope,
    } : null);
    const destinationCurrency = fileStatement?.currency;
    if (destinationCurrency) {
      statementDestination.accountCreation.remember({
        ...(fileStatement ? { type: statementAccountType } : {}),
        currency: destinationCurrency, originatingRoute: routeKey, viewer: readerId, householdId, revision, sessionScope,
      });
    } else {
      statementDestination.accountCreation.clear(routeKey);
    }
    if (Platform.OS !== 'web') Keyboard.dismiss();
    // Keep the editor restricted even if the private one-shot hint expires
    // before the account route mounts. The route carries only the origin flag.
    openModal(destinationCurrency ? { pathname: '/account/new', params: { fromStatement: '1' } } : '/account/new',
      opener, () => destinationTrigger.current ?? manualAccountTrigger.current);
    return true;
  }

  function recordMapping(sourceKey: string | undefined, destination: CsvImportDestination, outcome?: CsvImportOutcome) {
    if (sourceKey !== undefined) setMappings((current) => new Map(current).set(sourceKey, { destination, outcome }));
  }

  function invalidateCurrentOutcome() {
    if (previousDestination) recordMapping(resolvedSourceValue, previousDestination);
  }

  function selectDestination(choice: AccountRow, focusHeading = false) {
    if (activeRequest.current || appleSelectionLocked() || currentReview.current !== reviewAttempt || !isCurrentSession()) return;
    const account = liveDestinationAccounts.current.find((candidate) => candidate.id === choice.id);
    if (!account || !sameStatementDestination(account, choice)) return;
    setAccountSuggestion(undefined);
    const destination = { id: account.id, name: account.name, currency: account.currency, identity: csvImportDestinationIdentity(account) };
    if (account.id === selected?.id && (!previousDestination || previousDestination.identity === destination.identity)) return;
    statementRequest.current = null;
    setAppleSelection(null);
    if (previousDestination?.identity !== destination.identity) recordMapping(resolvedSourceValue, destination);
    setAccountChoice(account);
    if (bankStatement) setConfirmedSingleAccount(false);
    resetPreview();
    if (focusHeading) focus.request('destination');
  }

  function resetPreview() {
    currentReview.current = null;
    cancelResponseFeedback();
    unconfirmed.current = null;
    setConfirmedSimplefinMatches(null);
    setNumberChoice(null);
    focus.cancel();
    run.reset();
    setReview(null);
    setOverrides([]);
    setChoices(new Map());
    setError(null);
    setDone(null);
    setReviewRevision((revision) => revision + 1);
  }

  function updateAppleSelection(excluded: Set<number>) {
    if (!appleSelectionKey || !canChooseDestination || accounts.isFetching || appleSelectionLocked() ||
        activeRequest.current || currentReview.current !== reviewAttempt || !navigation.isFocused() || !isCurrentSession()) return;
    statementRequest.current = null;
    setAppleSelection(excluded.size ? { key: appleSelectionKey, excluded } : null);
    setConfirmedSingleAccount(false);
    resetPreview();
  }

  function applySource(group: CsvSourceAccount) {
    if (multiSource || resolvedSourceValue !== undefined) setAccountChoice(null);
    setSourceValue(group.value);
    resetPreview();
    // Changing source removes the picker opener from the receipt or preview.
    if (multiSource) focus.request('destination');
  }

  function selectSource(group: CsvSourceAccount, fromPicker = false) {
    if (activeRequest.current || pendingSourceChange.current || exit.confirmation || currentReview.current !== reviewAttempt) return;
    if (group.ambiguous || group.value === resolvedSourceValue) {
      if (fromPicker) closeSourcePicker();
      return;
    }
    if (hasReviewChoices) {
      // UIKit must release the picker before the discard dialog opens.
      const closingPicker = fromPicker && Platform.OS === 'ios';
      if (fromPicker && !closingPicker) closeSourcePicker();
      stageSourceChange({ group, attempt: reviewAttempt, phase: closingPicker ? 'closing-picker' : 'request' });
      return;
    }
    if (fromPicker) closeSourcePicker();
    applySource(group);
  }

  function changeColumns(mapping: ColumnMapping) {
    const roles = Object.keys({ ...columns, ...mapping }) as Array<keyof ColumnMapping>;
    const changed = roles.filter((role) => columns[role] !== mapping[role]);
    if (activeRequest.current || !changed.length) return;
    if (mapping.sourceAccount !== columns.sourceAccount) {
      setSourceValue(undefined);
      setConfirmedSingleAccount(false);
      setAccountChoice(null);
      setMappings(new Map());
    } else {
      setMappings((current) => new Map([...current].map(([key, { destination }]) => [key, { destination }])));
    }
    setColumns(mapping);
    // Keep explicit choices for columns that still describe the same data.
    // A new source mapping invalidates the keys themselves.
    if (changed.includes('sourceAccount')) {
      setFormats(new Map());
    } else {
      const dates = changed.includes('date');
      const amounts = changed.some((role) => role === 'amount' || role === 'debit' || role === 'credit');
      const signs = amounts || changed.includes('direction');
      if (dates || signs) setFormats((current) => {
        const next = new Map<string | undefined, CsvStatementFormat>();
        for (const [key, format] of current) {
          const kept = { ...format };
          if (dates) delete kept.dateOrder;
          if (amounts) delete kept.amountFormat;
          if (signs) delete kept.amountSign;
          if (Object.keys(kept).length) next.set(key, kept);
        }
        return next;
      });
    }
    resetPreview();
  }

  function changeFormat(change: CsvStatementFormat) {
    if (activeRequest.current) return;
    const updated = { ...formats.get(resolvedSourceValue), ...change };
    if (change.amountSign !== undefined && change.amountSign === suggestedSign?.sign) delete updated.amountSign;
    // When returning from an override, verify whether auto-detection would
    // already choose this value. An explicit answer to ambiguity stays a draft.
    const checkDate = change.dateOrder !== undefined && dateOrder !== undefined;
    const checkAmount = change.amountFormat !== undefined && amountFormat !== undefined;
    if (source && (checkDate || checkAmount)) {
      const automatic = buildImportRows(source.grid, columns, {
        ...parseOptions, dateOrder: checkDate ? undefined : dateOrder, amountFormat: checkAmount ? undefined : amountFormat,
      });
      if (checkDate && !automatic.dateOrderAssumed && automatic.dateOrder === change.dateOrder) delete updated.dateOrder;
      if (checkAmount && !automatic.amountFormatAssumed && automatic.amountFormat === change.amountFormat) delete updated.amountFormat;
    }
    setFormats((current) => {
      const next = new Map(current);
      if (Object.keys(updated).length) next.set(resolvedSourceValue, updated);
      else next.delete(resolvedSourceValue);
      return next;
    });
    invalidateCurrentOutcome();
    resetPreview();
  }

  function anotherSource() {
    setPickingSource(true);
  }

  function chooseBridgeAccount(account: SimplefinPreviewAccount, snapshot: SimplefinSnapshot) {
    if (!focused || busy || activeRequest.current || activeBridgeEditor.current || pendingSourceChange.current || !bridgeAccessIsCurrent() ||
        (bridge && liveBridge.current !== snapshot) ||
        currentReview.current !== reviewAttempt || !snapshot.accounts.includes(account) ||
        latestBridgeDestinations.current.state !== 'ready') return false;
    if (!account.reviewId || !latestBridgeDestinations.current.currencies.includes(account.currency) || !account.transactions.length ||
        account.transactions.length > CSV_IMPORT_ROW_LIMIT) {
      setError('Choose an account with posted transactions and a matching manual bank or card account. For longer histories, import statement files.');
      return false;
    }
    const opener = focus.captureOrigin();
    exit.confirmReset(() => {
      const latestDestinations = latestBridgeDestinations.current;
      if (activeRequest.current || !bridgeAccessIsCurrent() || currentReview.current !== reviewAttempt ||
          (bridge && liveBridge.current !== snapshot) || latestDestinations.state !== 'ready' ||
          !latestDestinations.currencies.includes(account.currency)) return;
      applyBridgeAccount(account, snapshot);
      focus.request('file', opener);
    });
    return true;
  }

  function applyBridgeAccount(account: SimplefinPreviewAccount, snapshot: SimplefinSnapshot, createdDestinationId?: string) {
    receipt.clearStatement();
    statementRequest.current = null;
    liveBridge.current = snapshot;
    setBridge((current) => ({ account, snapshot, createdDestinationId,
      submittedSourcePositions: current?.snapshot === snapshot ? current.submittedSourcePositions : new Map(),
    }));
    setSource(simplefinStatement(account, ++fileRevision.current));
    setColumns(detectColumns(simplefinColumns));
    setShowColumns(false);
    setAccountChoice(null);
    setSourceValue(undefined);
    setConfirmedSingleAccount(false);
    setMappings(new Map());
    setAcknowledgedOverlap(null);
    setFormats(new Map());
    resetPreview();
  }

  function closeBridgeEditor(editor: BridgeAccountEditor) {
    if (!bridgeEditorIsCurrent(editor)) return;
    activeBridgeEditor.current = null;
    bridgeEditorReturn.current = { getOpener: editor.getOpener };
    setBridgeEditor(null);
  }

  // A periodic access check can replace the account screen before the
  // create response arrives. Keep the preview hidden until the original
  // save receipt verifies the only new account in the household.
  function watchBridgeSave(editor: BridgeAccountEditor, accountId: string,
    readReceipt?: (signal: AbortSignal) => Promise<string | undefined>) {
    if (!bridgeEditorIsCurrent(editor)) return;
    const controller = new AbortController();
    const continuation = { ...editor.suggestion, accountId, account: editor.account, snapshot: editor.snapshot,
      submittedSourcePositions: bridge?.submittedSourcePositions, release };
    const clear = () => receipt.clearSimplefin(continuation);
    let reading = false;
    let stopVisibilityWatch: (() => void) | undefined;
    const expiry = setTimeout(clear, 15_000);
    const stopAccessWatch = monitor.subscribe(() => {
      const latest = monitor.getSnapshot();
      if (latest.status !== 'ready' || !isCurrentSession()) return clear();
      if (latest.revision === revision) return;
      if (continuation.accountId) {
        if (!monitor.verifiedAccountAdded(continuation)) clear();
        return;
      }
      if (!readReceipt || !monitor.possibleOwnAccountAddition(continuation)) return clear();
      if (reading) return;
      reading = true;
      void readReceipt(controller.signal).then((id) => {
        if (controller.signal.aborted) return;
        if (!id || !isCurrentSession() || !navigation.isFocused() || !monitor.verifiedScope() ||
            !monitor.verifiedAccountAdded({ ...continuation, accountId: id })) return clear();
        receipt.confirmSimplefin(continuation, id);
      }, clear);
    });
    function release() {
      controller.abort();
      clearTimeout(expiry);
      stopVisibilityWatch?.();
      stopAccessWatch();
    }
    receipt.rememberSimplefin(continuation);
    stopVisibilityWatch = watchSimplefinVisibility(navigation, clear);
    if (controller.signal.aborted) stopVisibilityWatch();
    return {
      continuation, clear, signal: controller.signal,
      finish: () => { if (!reading) clear(); },
    };
  }

  async function continueAfterBridgeSave(editor: BridgeAccountEditor, accountId: string) {
    const watch = watchBridgeSave(editor, accountId);
    if (!watch) return;
    const { continuation, clear, signal } = watch;
    try {
      await monitor.verifyAfterReturn();
      if (!bridgeEditorIsCurrent(editor)) return;
      activeBridgeEditor.current = null;
      setBridgeEditor(null);
      if (signal.aborted) {
        retirePreview(true);
        return;
      }
      applyBridgeAccount(editor.account, editor.snapshot, accountId);
      focus.request('destination');
      void queryClient.invalidateQueries();
    } finally {
      // A verified rotation can publish before React mounts the replacement
      // screen. Let that screen consume the handoff, or retire it on blur.
      if (!monitor.verifiedScope() || !monitor.verifiedAccountAdded(continuation)) clear();
    }
  }

  function applyFile(file: StatementFile, name: string, attempt: string, opener: Element | null) {
    exit.confirmReset(() => {
      headerDiscardReturn.current = null;
      if (currentReview.current !== attempt || !isCurrentSession()) return;
      const matched = detectColumns(file.grid[0]!);
      receipt.clearStatement();
      statementRequest.current = null;
      setAppleSelection(null);
      fileRevision.current += 1;
      setSource({ name, revision: fileRevision.current, ...file });
      setColumns(matched);
      setShowColumns(!!importColumnProblem(matched, file.grid[0]));
      if (source) setAccountChoice(null);
      const previous = done?.scope.destination;
      if (previous) {
        setAccountSuggestion({
          accountId: previous.id, destinationIdentity: previous.identity, sessionScope, revision, repeat: true,
        });
      } else {
        setAccountSuggestion((current) => current?.repeat ? undefined : current);
      }
      setSourceValue(undefined);
      setConfirmedSingleAccount(false);
      setMappings(new Map());
      setAcknowledgedOverlap(null);
      setFormats(new Map());
      resetPreview();
      focus.request('file', opener);
    });
  }

  function finishHeaderReview(candidate: HeaderReview, useHeader: boolean) {
    if (pendingHeader.current !== candidate) return;
    pendingHeader.current = null;
    setHeaderReview(null);
    if (!useHeader || profileUnavailable || currentReview.current !== candidate.attempt ||
        !isCurrentSession() || !navigation.isFocused()) {
      focus.request('picker');
      return;
    }
    // The header button unmounts before the discard dialog can capture it.
    if (Platform.OS === 'web') headerDiscardReturn.current = candidate;
    applyFile(candidate.file, candidate.name, candidate.attempt, focus.captureOrigin());
  }

  const fileAccessBlocked = Platform.OS !== 'web' && (!verifiedAccess || !scope || profileUnavailable || destinations.scopeChanged);

  async function chooseFile() {
    if (pendingHeader.current || activeRequest.current || pendingSourceChange.current || activeBridgeEditor.current || bridgeBusy || bridge ||
        currentReview.current !== reviewAttempt || !isCurrentSession()) return;
    if (Platform.OS !== 'web' && (fileAccessBlocked || !bridgeAccessIsCurrent() || AppState.currentState !== 'active')) return;
    cancelResponseFeedback();
    openSimplefinOnArrival.current = false;
    const request = { attempt: reviewAttempt, opener: focus.captureOrigin(), sessionScope, routeKey, monitor, revision, scope };
    activeRequest.current = request;
    setFileSelection('picking');
    let result: StatementSelection['result'];
    try {
      result = { file: await pickStatementFile() };
    } catch (error) {
      result = { error };
    }
    if (activeRequest.current !== request) return;
    // Android can deliver the picker result before the app resumes. React
    // Activity disconnects the review's layout effect while access is checked.
    // Keep only this screen's result until its visible commit restores the guard.
    if (Platform.OS !== 'web' && (currentReview.current === null || AppState.currentState !== 'active' ||
        monitor.getSnapshot().status !== 'ready')) {
      setFileSelection({ request, result });
      return;
    }
    finishFileSelection({ request, result });
  }

  useLayoutEffect(() => {
    if (Platform.OS === 'web' || !fileSelection || !verifiedAccess) return;
    const request = activeRequest.current;
    if (!request || request === 'import' || monitor.getSnapshot().status !== 'ready') return;
    if (fileAccessBlocked || !isCurrentPick(request)) {
      activeRequest.current = null;
      setFileSelection(null);
      return;
    }
    if (fileSelection === 'picking') return;
    if (AppState.currentState === 'active') {
      finishFileSelection(fileSelection);
      return;
    }
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active' && monitor.getSnapshot().status === 'ready') finishFileSelection(fileSelection);
    });
    return () => subscription.remove();
  });

  function isCurrentPick(request: StatementPick) {
    if (currentReview.current !== request.attempt || !isCurrentSession()) return false;
    if (Platform.OS === 'web') return true;
    return navigation.isFocused() &&
      request.sessionScope === sessionScope && request.routeKey === routeKey && request.monitor === monitor &&
      request.revision === revision && request.revision === monitor.getSnapshot().revision &&
      request.scope === monitor.verifiedScope();
  }

  function finishFileSelection({ request, result }: StatementSelection) {
    if (activeRequest.current !== request) return;
    const { attempt, opener } = request;
    try {
      if (!isCurrentPick(request)) return;
      if ('error' in result) throw result.error;
      const picked = result.file;
      if (!picked) {
        focus.request('picker', opener);
        return;
      }
      let file: StatementFile;
      let headerLine: number | undefined;
      if (picked.format) {
        const parseStatement = picked.format === 'camt' ? parseCamtStatement : parseOfxStatement;
        const statement = parseStatement(picked.text, CSV_IMPORT_ROW_LIMIT);
        const { grid, lines, currency, accountType } = statement;
        if (!isManualAccountCurrency(currency)) throw new Error('This statement uses an unsupported currency. Import requires two decimal places.');
        const transferLines = 'transferLines' in statement ? statement.transferLines : undefined;
        file = { grid, lines, delimiter: ',', bankStatement: { format: picked.format, currency, accountType },
          ...(transferLines?.length ? { transferLines } : {}) };
      } else {
        const csv = parseTransactionCsvForReview(picked.text);
        headerLine = csv.headerLine;
        const card = parseAppleCardStatement(csv.grid, CSV_IMPORT_ROW_LIMIT);
        if (card) {
          // Keep only the normalized columns. The optional Purchased By field
          // and all other unused columns stay out of the review and request.
          const { grid, paymentRows, refundRows, transactionDates, ...totals } = card;
          const linesFor = (rows: number[]) => new Set(rows.map((row) => csv.lines[row]!));
          file = {
            grid, lines: csv.lines, delimiter: csv.delimiter,
            bankStatement: {
              ...totals, format: 'apple-card', currency: 'USD', accountType: 'credit-card',
              paymentLines: linesFor(paymentRows), refundLines: linesFor(refundRows),
              transactionDates: new Map(transactionDates.map((date, index) => [csv.lines[index + 1]!, date])),
            },
          };
        } else file = csv;
      }
      if (file.grid.length < 2 && !file.transferLines?.length) throw new Error('The file needs a header and at least one transaction.');
      const name = file.bankStatement?.format === 'apple-card' ? 'Apple Card' : picked.name;
      if (headerLine) {
        // The candidate retains the normalized table only. Do not replace a
        // previous file, mapping or confirmed import until the reader agrees.
        const candidate = { file, name, line: headerLine, attempt };
        pendingHeader.current = candidate;
        setHeaderReview(candidate);
        focus.request('header', opener);
      } else applyFile(file, name, attempt, opener);
    } catch (caught) {
      if (currentReview.current !== attempt || !isCurrentSession()) return;
      const reason = caught instanceof Error ? caught.message : 'Could not open the statement file.';
      const message = reason.startsWith('A CAMT.053 entry has no usable transaction description.')
        ? `${reason} For a description that contains a full card number, remove the number in a copy and choose the corrected file.`
        : reason;
      if (source && !done) {
        if (importUncertain) {
          const nextStep = pendingImportCheck ? 'Check for imported rows' : 'Check Activity';
          setError(`${message} The previous file is still selected. ${nextStep} before trying again.`);
        } else {
          // A failed replacement must never leave the old file one tap from posting.
          if (plan) invalidateCurrentOutcome();
          resetPreview();
          setError(`${message} The previous file is still selected. Preview it again or choose another file.`);
        }
      } else {
        setError(message);
      }
      focus.request('response', opener);
    } finally {
      activeRequest.current = null;
      setFileSelection(null);
    }
  }

  function submit(commit: boolean, recovery?: ImportRequest['recovery']) {
    if (pendingHeader.current || activeRequest.current || pendingSourceChange.current || currentReview.current !== reviewAttempt || !selected || !parsed || !canPreview ||
        (appleSelectionLocked() && statementRequest.current?.key !== reviewKey) ||
        (bridge && !bridgeIsCurrent(bridge.snapshot)) ||
        (commit && (!activeReview || !approvedRows.length || categoryCheckBlocked))) return;
    if (commit && bridge) {
      const live = liveSimplefinReview.current;
      if (!live || live.key !== simplefinReviewKey || !live.confirmed || !simplefinMatches || !simplefinMatchInput) return;
      const check = queryClient.getQueryState<SimplefinMatches>(simplefinMatchKey);
      if (check?.status !== 'success' || check.fetchStatus !== 'idle' || !check.data ||
          currentSimplefinMatches(check.data, simplefinMatchInput)?.signature !== simplefinMatches.signature) return;
    }
    let input: CsvImportInput = commit && activeReview ? activeReview.input
      : { accountId: selected.id, currency: selected.currency, rows: parsed.rows };
    if (bankStatement) {
      let statement = statementRequest.current?.key === reviewKey ? statementRequest.current : null;
      if (!statement || statement.saved) {
        const previous = statement?.input;
        const { name, owner_user_id, household_id, visibility, type, is_manual, plaid_item_id, plaid_account_id } = selected;
        try {
          statement = {
            key: reviewKey,
            saved: false,
            submitted: statement?.submitted ?? false,
            input: {
              ...(previous ?? input),
              bankStatement: {
                // QuickBooks Web Connect uses the existing OFX receipt format.
                format: bankStatement.format === 'qbo' ? 'ofx' : bankStatement.format, readerId, requestId: randomUUID(),
                ...(bankStatement.format === 'simplefin' && bridge ? { simplefinReviewId: bridge.account.reviewId } : {}),
                ...(previous ? { previousRequestId: previous.bankStatement.requestId } : {}),
                destination: previous?.bankStatement.destination ?? {
                  name, owner_user_id, household_id, visibility, type, is_manual, plaid_item_id, plaid_account_id,
                },
              },
            },
          };
          statementRequest.current = statement;
        } catch {
          setError('Could not start this statement review. Reopen Mintea and try again.');
          focus.request('response');
          return;
        }
      }
      input = statement.input;
      if (commit && isAppleCardImport(input)) statement.submitted = true;
    }
    if (Platform.OS !== 'web') Keyboard.dismiss();
    activeRequest.current = 'import';
    const controller = new AbortController();
    if (Platform.OS === 'web' || bridge) focus.request('response');
    else {
      focus.cancel();
      revealRequest.current = { controller, explicit: false };
      pendingAnnouncement.current = controller;
    }
    setError(null);
    importController.current = controller;
    const chosenOverrides = new Set(overrides);
    run.mutate({
      controller, attempt: reviewAttempt, ...(recovery ? { recovery } : {}),
      input,
      scope: { key: reviewKey, destination: { id: selected.id, name: selected.name, currency: selected.currency,
        identity: csvImportDestinationIdentity(selected) }, sourceKey: resolvedSourceValue,
        sourceName, skipped: parsed.problems.length - (appleExcluded?.size ?? 0),
        reviewManualBalance: offerBalanceReview,
        // An account column identifies rows, but cannot distinguish bank CSVs from aggregator exports.
        statementCheckIn: input.bankStatement?.format !== 'simplefin' && !fromMintea && !sourceAccounts &&
          (selected.type === 'depository' || selected.type === 'credit'),
        ...(appleExcluded?.size ? { appleSkipped: appleExcluded.size } : {}) },
      ...(commit && bridge && simplefinMatches ? { simplefinMatches: simplefinMatches.signature } : {}),
      ...(commit && plan && kept ? { approval: {
        approved: approvedRows.map(({ line }) => line),
        reviewedPossible: plan.possibleMatches.map(({ line }) => line).sort((a, b) => a - b),
        reviewedPending: plan.pendingMatches.map(({ line }) => line).sort((a, b) => a - b),
        overrides,
        ...(plan.possibleMatchEvidence && overrides.length ? {
          reviewedOverrideEvidence: Object.fromEntries(Object.entries(plan.possibleMatchEvidence)
            .filter(([line]) => chosenOverrides.has(Number(line)))),
        } : {}),
        ...csvCategoryApproval(selected, kept.assignments),
      } } : {}),
    });
  }

  const bridgeLabel = bridge ? simplefinAccountLabel(bridge.account, bridge.snapshot) : undefined;
  const reviewSourceName = bridgeLabel ?? sourceName;
  const bridgeActions = bridge ? (
    <SimplefinStatementActions key={source?.revision} snapshot={bridge.snapshot} account={bridge.account}
      destinations={bridgeDestinationState} disabled={busy || accountEditorBlocked}
      onChange={(next) => chooseBridgeAccount(next, bridge.snapshot)}
      onAddDestination={(preview) => addManualAccount(undefined, preview)}
      onClear={() => {
        if (liveBridge.current !== bridge.snapshot) return;
        exit.confirmReset(() => { if (liveBridge.current === bridge.snapshot) clearBridge(false); });
      }} />
  ) : null;
  function openImportReview(href: Href) {
    function isCurrent() {
      const access = monitor.getSnapshot();
      return !profileUnavailable && currentReview.current === reviewAttempt && navigation.isFocused() && isCurrentSession() &&
        access.status === 'ready' && access.revision === revision;
    }
    if (!exitBusy && isCurrent()) exit.confirmExit(() => {
      if (isCurrent()) router.dismissTo(href);
    });
  }

  const excludedTransfers = transferProblems.length;
  const transferNotice = excludedTransfers ? (
    <View className="gap-2 rounded-xl bg-ink-50 p-3 dark:bg-ink-950" accessibilityLiveRegion="polite" aria-live="polite">
      <Text className={detailText}>
        {`${excludedTransfers.toLocaleString()} ${excludedTransfers === 1 ? 'bank-marked transfer is' : 'bank-marked transfers are'} excluded.${transfersOnly ? ' This file has no other transactions to preview.' : ''}`}
      </Text>
      <Text className={detailText}>
        Check both accounts in Activity. If neither entry is already recorded and both are manual accounts you own in the same currency,
        use Add activity and choose Transfer.
      </Text>
      <Button label="Review activity" variant="secondary" className="self-start" disabled={exitBusy || profileUnavailable} onPress={() => {
        if (!activeRequest.current) openImportReview({ pathname: '/(tabs)/transactions', params: { resetFilters: '1' } });
      }} />
    </View>
  ) : null;
  const reportPeriod = done?.reportPeriod;
  const reportCurrency = reportCurrencyCode(done?.currency);
  const receiptReport = !bridge && reportCurrency && reportPeriod &&
    !validateReportDateSelection({ preset: 'custom', ...reportPeriod }, today)
    ? { currency: reportCurrency, reportStart: reportPeriod.start, reportEnd: reportPeriod.end } : null;
  const otherSkipped = Math.max(0, (done?.outcome.skipped ?? 0) - excludedTransfers);
  const canPlanNextImport = done?.scope.statementCheckIn && done.totals && done.count > 0 &&
    !(done.outcome.possible || done.outcome.pendingBank || done.outcome.changedPostings || done.outcome.skipped || done.scope.appleSkipped);
  const remainingSources = done && multiSource && sourceAccounts ? sourceAccounts.groups.filter(({ value, ambiguous }) => {
    if (ambiguous || value === done.scope.sourceKey) return false;
    const progress = mappings.get(value);
    return !progress || csvMappingUnfinished(progress);
  }).length : 0;
  const prioritizeNextAccount = remainingSources > 0 && Boolean(done?.totals);
  const chooseAnotherAccount = done && multiSource ? (
    <Button label="Choose another account from this file" variant={prioritizeNextAccount ? 'primary' : 'secondary'}
      onPress={anotherSource} disabled={busy} />
  ) : null;

  function receiptBalanceDestination(rows: AccountRow[] | undefined) {
    if (!done?.count || !done.totals || !done.scope.reviewManualBalance) return;
    const { destination } = done.scope;
    return rows?.find((account) => account.id === destination.id &&
      csvImportDestinationIdentity(account) === destination.identity && canConfirmManualAccountBalance(account, readerId));
  }

  const balanceDestination = canChooseDestination ? receiptBalanceDestination(accounts.data) : undefined;
  // SimpleFIN retires its live preview when the route blurs. Only a file
  // review can safely keep its mapping and row choices under Activity.
  const showRecoveryActivity = !bridge && (pendingImportCheck || activeReview?.verifyInActivity);
  const activityDestination = !bridge && !done && canChooseDestination && selected &&
    (pendingImportCheck || (activeReview?.input.accountId === selected.id && (showRecoveryActivity || plan?.possibleMatches.length)))
    ? selected : undefined;
  const accountActionDisabled = !focused || !scope || !verifiedAccess || busy || exitBusy || confirmingDiscard || accounts.isFetching;
  function openImportAccount(action: 'balance' | 'activity', opener: unknown) {
    const destination = action === 'balance' ? balanceDestination : activityDestination;
    if (!destination || accountActionDisabled || accountVisit.current || activeRequest.current ||
        currentReview.current !== reviewAttempt || !navigation.isFocused() || !isCurrentSession()) return;
    const access = monitor.getSnapshot();
    if (access.status !== 'ready' || access.revision !== revision) return;
    const current = queryClient.getQueryState<AccountRow[]>(accountQuery.queryKey);
    if (current?.status !== 'success' || current.fetchStatus !== 'idle') return;
    if (action === 'balance') {
      const latest = receiptBalanceDestination(current.data);
      if (!latest) return;
      accountVisit.current = { action, away: false };
      openModal({ pathname: '/account/[id]', params: { id: latest.id, focus: 'balance' } },
        opener, () => receiptHeading.current);
    } else {
      const latest = manualActivityAccounts(current.data ?? [], householdId, readerId).eligible
        .find((account) => sameStatementDestination(account, destination));
      if (!latest) return;
      accountVisit.current = { action, away: false };
      openModal({ pathname: '/account/activity/[id]', params: { id: latest.id } },
        opener, () => reviewHeading.current ?? importErrorRegion.current);
    }
  }
  const activityAction = activityDestination ? (
    <Button ref={activityTrigger} label="Check account activity" variant="secondary" className="self-start"
      accessibilityLabel={`Check activity in ${selectedLabel}`} accessibilityHint="Go back to keep reviewing this file."
      disabled={accountActionDisabled} onPress={(event) => openImportAccount('activity', event.currentTarget)} />
  ) : null;
  const matchNotice = recheckingFile ? fileCheckNotice : fileMatchNotice;
  const previewNotice = bridge ? null : <Text nativeID={previewNoticeId} className={detailText}>{matchNotice}</Text>;
  const previewAccessibility = bridge ? {} : Platform.OS === 'web'
    ? { describedBy: previewNoticeId } : { accessibilityHint: matchNotice };
  const showPreviewRetry = error && canPreview && !busy && !plan && !done &&
    (pendingImportCheck || (run.isError && run.variables?.scope.key === reviewKey));
  const showReceiptPreview = done && (!done.totals || done.outcome.possible > 0 || done.outcome.pendingBank > 0);

  // A mutation can settle before React commits its result. Don't use the
  // earlier preview or a response from another file, account or screen.
  const nativeFile = Platform.OS !== 'web' && !bridge;
  const currentRun = nativeFile && run.variables?.scope.key === reviewKey ? run.variables : null;
  const resultWarning = !!currentRun && warning?.controller === currentRun.controller;
  const resultController = currentRun && focused && !fileAccessBlocked && !busy && !exit.confirmation &&
    (resultWarning || done?.scope === currentRun.scope ||
      (activeReview && reviewAttempt !== currentRun.attempt)) ? currentRun.controller : null;
  // Until detection completes, a reader may already be on the recovery
  // button. Keep its explicit navigation available and defer any auto-jump.
  const manualNavigation = screenReader !== false;
  const showResult = resultController && manualNavigation ? {
    label: 'Show result',
    onPress: () => {
      const shortcut = resultShortcut.current;
      if (shortcut?.controller === resultController) shortcut.jump();
    },
  } : null;

  // Keep the focused recovery button in the same place, including while the
  // check is pending. Once it succeeds the button only navigates to the result.
  const readerRetry = manualNavigation && !fileAccessBlocked && currentRun?.recovery;
  const retryPending = !!readerRetry && run.isPending;
  const retryResult = readerRetry && !error && showResult;
  const showRetryControl = showPreviewRetry || retryPending || retryResult;
  const checkingRows = retryPending ? readerRetry === 'check' : pendingImportCheck;
  const recoveryLabel = retryResult
    ? activeReview?.verification ? 'Show comparison' : 'Show preview'
    : checkingRows ? 'Check for imported rows' : 'Retry preview';

  const warningDetails = error ? (
    <>
      <ErrorNotice message={statementDisplayText(error, sourceNumber)} messageRef={importErrorMessage}
        liveRegion={resultWarning ? 'none' : 'polite'} />
      {pendingImportCheck ? activityAction : null}
      {showPreviewRetry ? previewNotice : null}
    </>
  ) : null;

  // VoiceOver and TalkBack can move without a scroll or input focus event.
  // Announce only availability. Let the reader decide whether to move.
  useLayoutEffect(() => {
    if (!nativeFile || !focused || fileAccessBlocked || exit.confirmation) return cancelResponseFeedback();
    if (run.variables && run.variables.scope.key !== reviewKey) return cancelResponseFeedback();
    if (!resultController) return;
    const message = resultWarning ? importErrorMessage : done ? receiptHeading
      : activeReview?.verification ? comparisonMessage : reviewHeading;
    const anchor = resultWarning ? importErrorRegion : message;
    const target = anchor.current;
    const text = message.current;
    if (!target || !text) return;
    const content = formContent.current;
    let active = true;
    const canReveal = () => active && !activeRequest.current && anchor.current === target && message.current === text &&
      currentReview.current === reviewAttempt && bridgeAccessIsCurrent() && AppState.currentState === 'active';
    const jump = (explicit = true) => {
      if (!canReveal()) return;
      const request = { controller: resultController, explicit };
      revealRequest.current = request;
      const reveal = (top?: number) => {
        if (!active || revealRequest.current !== request) return;
        // Retire the notice only when the matching measurement completes.
        // A reader enabled before then cancels motion and still hears it.
        cancelResponseFeedback();
        if (!canReveal() || formContent.current !== content) return;
        if (top !== undefined && Number.isFinite(top)) formScroll.current?.scrollTo({ y: Math.max(0, top - 12), animated: false });
        AccessibilityInfo.sendAccessibilityEvent(text, 'focus');
      };
      if (content) target.measureLayout(content, (_, top) => reveal(top), () => reveal());
      else reveal();
    };
    if (manualNavigation) resultShortcut.current = { controller: resultController, jump };
    // Moving within the form cancels motion. Losing access also cancels speech.
    if (pendingAnnouncement.current === resultController) {
      if (!canReveal()) cancelResponseFeedback();
      else if (screenReader) {
        pendingAnnouncement.current = null;
        AccessibilityInfo.announceForAccessibility('Import result available. Use Show result in the header to go to it.');
      }
    }
    const pending = revealRequest.current;
    if (pending?.controller === resultController) {
      if (!canReveal()) cancelResponseFeedback();
      else if (pending.explicit || screenReader === false) jump(pending.explicit);
      else if (screenReader) cancelReveal();
    }
    return () => { active = false; resultShortcut.current = null; };
  });

  useLayoutEffect(() => {
    // Account verification can hide this route until after the user goes
    // back, so we might never render with focused=false.
    const markAway = () => {
      cancelResponseFeedback();
      if (accountVisit.current) accountVisit.current.away = true;
    };
    const stop = navigation.addListener('blur', markAway);
    const visibility = Platform.OS === 'web' ? undefined : AppState.addEventListener('change', (state) => {
      if (state !== 'active') cancelResponseFeedback();
    });
    const shade = Platform.OS === 'android' ? AppState.addEventListener('blur', cancelResponseFeedback) : undefined;
    return () => {
      cancelResponseFeedback();
      shade?.remove();
      visibility?.remove();
      stop();
      if (!navigation.isFocused()) markAway();
    };
  }, [navigation]);

  useEffect(() => {
    const visit = accountVisit.current;
    if (!visit) return;
    if (!focused) {
      visit.away = true;
      return;
    }
    if (!visit.away || accounts.isFetching || !scope || !verifiedAccess ||
        !isCurrentSession() || !navigation.isFocused()) return;
    // A check can start after render and before this effect. Keep the
    // return pending until the live scope agrees with the rendered one.
    const access = monitor.getSnapshot();
    if (access.status !== 'ready' || access.revision !== revision) return;
    accountVisit.current = null;
    if (Platform.OS === 'web') return;
    const target = visit.action === 'balance'
      ? (balanceDestination && balanceTrigger.current) ?? receiptHeading.current
      : (activityDestination && activityTrigger.current) ?? reviewHeading.current ?? importErrorMessage.current;
    if (target) AccessibilityInfo.sendAccessibilityEvent(target, 'focus');
  }, [accounts.isFetching, activityDestination, balanceDestination, focused, isCurrentSession, monitor, navigation, revision, scope, verifiedAccess]);

  if (headerReview) {
    const { line, file } = headerReview;
    const rows = file.grid.length - 1;
    const cancel = () => finishHeaderReview(headerReview, false);
    return (
      <Screen scroll="form" maxWidth="5xl" header={<ModalHeader title="Import transactions" onClose={cancel} closeDisabled={!!exit.confirmation} />}>
        <View className={`pb-8 pt-5 ${sidePadding}`}>
          <Card className={`gap-4 ${panelPadding}`}>
            <IconBadge name="document-text-outline" size={38} />
            <SectionHeading title="Check the header row" headingRef={focus.target('header')}
              detail={`Mintea found column names on line ${line}. Check your file before skipping the earlier ${line === 2 ? 'line' : 'lines'}.`} />
            <View className="gap-1 rounded-xl bg-ink-50 p-4 dark:bg-ink-950">
              <Text className="text-base font-semibold text-ink-900 dark:text-ink-50">
                {file.bankStatement?.format === 'apple-card' ? 'Apple Card' : 'Date, description and amount columns'}
              </Text>
              <Text className={detailText}>{`${rows.toLocaleString()} ${rows === 1 ? 'row' : 'rows'} to review · First transaction on line ${file.lines[1]}`}</Text>
            </View>
            <Text className={detailText}>Only continue if the earlier lines contain statement details and no transactions. Nothing has been imported.</Text>
            {profileUnavailable ? <ErrorNotice message="Could not verify your household for this import." onRetry={retryProfile} /> : null}
            <Button label={`Use line ${line} as the header`} disabled={!!exit.confirmation || profileUnavailable || headerReview.attempt !== reviewAttempt}
              onPress={() => finishHeaderReview(headerReview, true)} />
            <Button label="Cancel file selection" variant="secondary" disabled={!!exit.confirmation} onPress={cancel} />
          </Card>
        </View>
        {exit.confirmation}
      </Screen>
    );
  }

  const importScreen = (
    <Screen scroll="form" maxWidth="5xl" className={bridgeEditor ? 'hidden' : undefined}
      nativeFormScroll={!nativeFile ? undefined : {
        ref: formScroll, innerViewRef: formContent as RefObject<View>,
        scrollEventThrottle: 16,
        onScroll: ({ nativeEvent: { contentOffset } }) => {
          if (contentOffset.y !== formOffset.current) cancelReveal();
          formOffset.current = contentOffset.y;
        },
        onScrollBeginDrag: cancelReveal, onScrollToTop: cancelReveal, onTouchStart: cancelReveal, onFocus: cancelReveal,
      }}
      header={<ModalHeader title="Import transactions" onClose={exit.close} closeDisabled={exitBusy}
        {...(showResult ? { action: showResult } : {})} />}>
      {Platform.OS === 'web' ? (
        <View aria-hidden pointerEvents="none" className="absolute h-px w-4 opacity-0"
          onLayout={({ nativeEvent }) => setWebTextScale(nativeEvent.layout.width / 16)} />
      ) : null}
      {profileUnavailable ? (
        <View className={`pt-5 ${sidePadding}`}>
          <ErrorNotice message="Could not verify your household for this import." onRetry={retryProfile} />
        </View>
      ) : null}
      {canPickCsvFiles ? (
        <View className={`gap-4 pb-8 pt-5 ${sidePadding}`}>
          {error || showRetryControl ? <View ref={error ? focus.target('response', importErrorRegion, 'heading') : undefined}
            collapsable={false} tabIndex={-1} className="gap-2">
            {nativeFile && manualNavigation && showRetryControl ? (
              <NativeRecoverySummary key={JSON.stringify([width, fontScale, reviewKey])} warning={!!error}>
                {warningDetails ?? (retryPending ? (
                  <>
                    {previewNotice}
                    <Text className={detailText}>{checkingRows ? 'Checking for matches…' : 'Loading the preview…'}</Text>
                  </>
                ) : (
                  <>
                    <Text className={detailText}>{`Mintea received ${fileMatchDetails} for matching.`}</Text>
                    <Text className={detailText}>
                      {activeReview?.verification
                        ? 'Comparison ready. Viewing it won’t send the rows again.'
                        : 'Preview ready. Viewing it won’t send the rows again.'}
                    </Text>
                  </>
                ))}
              </NativeRecoverySummary>
            ) : warningDetails}
            {showRetryControl ? <Button label={recoveryLabel} variant="secondary" className="self-start" loading={retryPending}
              {...(showPreviewRetry ? previewAccessibility : {})}
              onPress={retryResult ? retryResult.onPress : () => submit(false, checkingRows ? 'check' : 'preview')} /> : null}
          </View> : null}
          {postingId ? (
            <Card className="gap-3 p-4">
              <View accessibilityLiveRegion="polite">
                <SectionHeading title={typeof postingStatus === 'number'
                  ? `SimpleFIN saved ${postingStatus.toLocaleString()} ${postingStatus === 1 ? 'transaction' : 'transactions'}`
                  : 'Check your last SimpleFIN import'}
                  detail={typeof postingStatus === 'number' ? 'The original import was saved. This check added no transactions.'
                    : postingStatus === 'checking' ? 'Checking the saved receipt…'
                    : postingStatus === null ? 'No receipt confirmed yet. The import may still finish. Check Activity before trying again.'
                    : postingStatus === 'unavailable' ? 'Couldn’t check the receipt. Check Activity before importing again.'
                    : 'See if Mintea saved your last submission. This check won’t import anything or contact your bank.'} />
              </View>
              <Button label={typeof postingStatus === 'number' ? 'Check receipt again' : 'Check import receipt'}
                loading={postingStatus === 'checking'} disabled={postingStatus === 'checking' || busy}
                variant="secondary" className="self-start" onPress={checkPosting} />
            </Card>
          ) : null}
          {multiSource && sourceAccounts ? (
            <CsvImportChecklist key={source?.revision} groups={sourceAccounts.groups} mappings={mappings} headingRef={focus.target('file')}
              qualifiers={accountQualifiers}
              accounts={accounts.isSuccess && !accounts.isPaused ? importable : []} unassigned={unassignedCount}
              unassignedGuidance={unassignedGuidance}
              selected={resolvedSourceValue} onSelect={selectSource} busy={busy} />
          ) : null}
          {done ? (
            <Card className={`gap-4 ${panelPadding}`}>
              <IconBadge name="checkmark-outline" size={42} />
              <View accessibilityLiveRegion={nativeFile ? 'none' : 'polite'}>
                <SectionHeading headingRef={error ? receiptHeading : focus.target('response', receiptHeading, 'heading')} title={`Imported ${done.count.toLocaleString()} ${done.count === 1 ? 'transaction' : 'transactions'}`}
                  detail={`${done.scope.sourceName ? `${done.scope.sourceName} imported into` : 'Imported into'} ${accountChoiceLabel(done.scope.destination, accountQualifiers)}. New transactions are marked for review.`} />
              </View>
              {done.totals ? <ImportTotals currency={done.currency} amounts={done.totals} /> :
                <ErrorNotice message="The import did not confirm all reviewed rows. Preview this source again to see what remains." />}
              <Text className={detailText}>{balanceDestination
                ? 'The import left your account balance unchanged. Check the current amount with your bank or card issuer before updating it.'
                : 'The import left your account balance unchanged.'}</Text>
              {appleCard?.payments ? (
                <Text className={detailText}>Imported card payments count as transfers. If the withdrawal appears in Activity, link it to the payment to keep both sides out of spending and income.</Text>
              ) : null}
              {done.transferHints > 0 ? (
                <Text className={detailText}>
                  {`Your file marked ${done.transferHints.toLocaleString()} ${done.transferHints === 1 ? 'imported entry as a transfer' : 'imported entries as transfers'}. Reports treat ${done.transferHints === 1 ? 'it' : 'them'} as income or spending. ${csvTransferReview}`}
                </Text>
              ) : null}
              {done.categorized ? (
                <Text className={detailText}>
                  Kept categories on {done.categorized.toLocaleString()} {done.categorized === 1 ? 'transaction' : 'transactions'}.
                </Text>
              ) : null}
              {bridge && done.outcome.exact ? <Text className={detailText}>
                {`${done.outcome.exact.toLocaleString()} previously imported ${done.outcome.exact === 1 ? 'transaction was' : 'transactions were'} left alone.`}
              </Text> : null}
              {done.outcome.changedPostings ? <Text className={detailText}>
                {`${done.outcome.changedPostings.toLocaleString()} changed ${done.outcome.changedPostings === 1 ? 'transaction was' : 'transactions were'} left out. Compare the bank’s details with Activity.`}
              </Text> : null}
              {done.outcome.pendingBank ? (
                <Text className={detailText}>
                  {done.outcome.pendingBank.toLocaleString()} {done.outcome.pendingBank === 1 ? 'row is' : 'rows are'} deferred
                  until the bank activity posts or the waiting period shown in the preview has passed.
                </Text>
              ) : null}
              {done.outcome.possible || otherSkipped ? <Text className={detailText}>
                {done.outcome.possible ? `${done.outcome.possible.toLocaleString()} possible ${done.outcome.possible === 1 ? 'match' : 'matches'} still excluded. ` : ''}
                {otherSkipped ? `${otherSkipped.toLocaleString()} unreadable or ineligible ${otherSkipped === 1 ? 'row' : 'rows'} skipped.` : ''}
              </Text> : null}
              {transferNotice}
              {done.scope.appleSkipped ? <Text className={detailText}>
                {`${done.scope.appleSkipped.toLocaleString()} ${done.scope.appleSkipped === 1 ? 'row' : 'rows'} skipped before matching.`}
              </Text> : null}
              {remainingSources > otherDraftCount ? <Text className={detailText}>
                {`${remainingSources.toLocaleString()} more ${remainingSources === 1 ? 'account' : 'accounts'} in this file to review.`}
              </Text> : otherDraftCount > 0 ? <Text className={detailText}>{otherDraftNotice}</Text> : null}
              {showReceiptPreview ? previewNotice : null}
              <View className="flex-row flex-wrap gap-2">
                {prioritizeNextAccount ? chooseAnotherAccount : null}
                <Button label="Done" variant={prioritizeNextAccount ? 'secondary' : 'primary'} onPress={exit.close} disabled={exitBusy} />
                {balanceDestination ? (
                  <Button ref={balanceTrigger} label="Update balance" variant="secondary" disabled={accountActionDisabled}
                    accessibilityLabel={`Update balance for ${accountChoiceLabel(balanceDestination, accountQualifiers)}`}
                    onPress={(event) => openImportAccount('balance', event.currentTarget)} />
                ) : null}
                {done.count > 0 ? (
                  <Button label="Review account in Activity" variant="secondary" disabled={exitBusy} onPress={() => exit.confirmExit(() => router.dismissTo({
                    pathname: '/(tabs)/transactions', params: { accountId: done.scope.destination.id, review: '1', resetFilters: '1' },
                  }))} />
                ) : null}
                {receiptReport ? (
                  <Button label="View period in Reports" variant="secondary" disabled={exitBusy || !verifiedAccess || confirmingDiscard}
                    onPress={() => openImportReview({ pathname: '/(tabs)/reports', params: receiptReport })} />
                ) : null}
                {showReceiptPreview ? <Button label="Preview again" variant="secondary" {...previewAccessibility}
                  onPress={() => submit(false)} loading={run.isPending} disabled={!canPreview || busy} /> : null}
                {!prioritizeNextAccount ? chooseAnotherAccount : null}
                {bridgeActions ?? <Button ref={pickerFocus} label="Import another file" variant="secondary" onPress={chooseFile} loading={choosingFile} disabled={busy || exitBusy || fileAccessBlocked} />}
              </View>
              {canPlanNextImport ? (
                <PersonalCheckInCalendar purpose="statement" viewer={readerId} sessionScope={sessionScope}
                  disabled={exitBusy || profileUnavailable || confirmingDiscard}
                  isCurrentSession={() => isCurrentSession() && !activeRequest.current && currentReview.current === reviewAttempt} />
              ) : null}
            </Card>
          ) : (
            <>
              <View className="gap-4 lg:flex-row lg:items-start">
                <Card className={`min-w-0 gap-4 lg:flex-1 ${panelPadding}`}>
                  <View className="flex-row items-start gap-3"
                    onLayout={({ nativeEvent }) => setHeadingWidth(nativeEvent.layout.width)}>
                    {showHeadingIcons ? <IconBadge name={bridge ? 'link-outline' : 'document-text-outline'} size={38} /> : null}
                    <View className="min-w-0 flex-1">
                      <SectionHeading title={bridge ? 'SimpleFIN preview' : 'Statement file'} headingRef={multiSource ? undefined : focus.target('file')}
                        detail={bridgeLabel ?? (appleCard ? 'Apple Card · USD credit card' : bankStatement ? `${bankStatement.format === 'camt' ? 'CAMT.053' : bankStatement.format.toUpperCase()} · ${bankStatement.currency} ${bankAccountLabel}`
                          : source ? statementDisplayText(source.name, sourceNumber)
                            : 'Look for Download or Export transactions in your bank’s app or website. Use CSV (including Apple Card, Monarch Money or Rocket Money), OFX, QFX, QuickBooks Web Connect (.qbo) or CAMT.053.')} />
                    </View>
                  </View>
                  {statementNextStep ? (
                    <Text role="status" accessibilityLiveRegion="polite" className={detailText}>{statementNextStep}</Text>
                  ) : null}
                  {transferNotice}
                  {transfersOnly ? <ImportPreview key={source?.revision} rows={[]} skipped={transferProblems} plan={null}
                    approvedRows={[]} overrides={[]} currency={fileStatement?.currency} bankStatement simplefin={false}
                    busy={busy} /> : null}
                  {bridgeActions ?? <Button ref={pickerFocus} label={source ? 'Choose another file' : 'Choose statement file'} variant={source ? 'secondary' : 'primary'} onPress={chooseFile} loading={choosingFile} disabled={run.isPending || bridgeBusy || fileAccessBlocked} />}
                  {!source ? <Text className={detailText}>If your bank only offers PDFs, record transactions by hand in Activity. Add a manual account if you need one.</Text> : null}
                  {!source ? <SimplefinConnection disabled={!!bridgeEditor || exitBusy || profileUnavailable || !!exit.confirmation}
                    headingRef={simplefinHeading} openOnArrival={openSimplefinOnArrival}
                    destinations={bridgeDestinationState}
                    isAccessCurrent={bridgeAccessIsCurrent}
                    onAddDestination={accountEditorBlocked && !bridgeEditor ? undefined : (opener, preview) =>
                      bridgeAccessIsCurrent() && addManualAccount(opener, preview)}
                    onBusyChange={setBridgeBusy} onChoose={chooseBridgeAccount} /> : null}
                </Card>
                {!transfersOnly ? <Card className={`min-w-0 gap-4 lg:flex-1 ${panelPadding}`}>
                  <View className="flex-row items-start gap-3">
                    {showHeadingIcons ? <IconBadge name="wallet-outline" size={38} /> : null}
                    <View className="min-w-0 flex-1">
                      <SectionHeading title="Destination account" headingRef={focus.target('destination')}
                        detail={selected ? `${selectedLabel} · ${selected.currency}` : appleCard ? 'Choose a USD credit card you own.'
                          : fileStatement ? `Choose a ${fileStatement.currency} ${bankAccountLabel}.`
                          : 'Choose the account and currency for this statement.'} />
                    </View>
                  </View>
                  {destinationHasCardNumber ? (
                    <ErrorNotice message={paymentCardDestinationMessage} />
                  ) : null}
                  {bridge && selected?.visibility === 'family' ? (
                    <Text className={detailText}>Family members with account access will see the transactions you import.</Text>
                  ) : null}
                  {source && !bridge && !appleCard && selected && !selected.is_manual &&
                    !accounts.isError && !accounts.isPaused && !destinations.scopeChanged ? (
                    <Text className={detailText}>{selected.owner_user_id === readerId
                      ? 'If this account still gets bank updates, refresh it before importing. If the bank adds a second copy later, choose Review overlaps.'
                      : 'If this account still gets bank updates, ask the owner to refresh it before importing. Check for duplicates after the next sync.'}</Text>
                  ) : null}
                  {accounts.isPaused ? (
                    <Text className={detailText}>Connect to verify the destination account before previewing.</Text>
                  ) : accounts.isError || destinations.scopeChanged ? (
                    <Button label="Try loading accounts again" variant="secondary" onPress={() => accounts.refetch()} />
                  ) : accounts.isPending || (!destinationAccounts.length && accounts.isFetching) ? (
                    <Text className={detailText}>Loading accounts…</Text>
                  ) : bridge && !importable.length ? (
                    <Text className={detailText}>No matching manual account is available. Clear this preview to import a statement into an existing linked account.</Text>
                  ) : destinationSetupHelp ? (
                    <>
                      <Text className={detailText}>{destinationSetupHelp}</Text>
                      {destinations.setup === 'empty' && !bridge ? (
                        <FamilyInvitationFirst householdId={householdId} disabled={accountEditorBlocked}
                          fallback={() => manualAccountTrigger.current ?? filePicker.current}
                          canOpen={() => !activeRequest.current && currentReview.current === reviewAttempt} />
                      ) : null}
                      <Button ref={manualAccountTrigger} label="Add manual account" variant="secondary"
                        onPress={() => addManualAccount()} disabled={accountEditorBlocked} />
                    </>
                  ) : (
                    <View className="flex-row flex-wrap items-center gap-2">
                      <Button ref={destinationTrigger} label={selected ? 'Change account' : 'Choose account'} variant="secondary"
                        onPress={() => { if (!appleSelectionLocked()) setPickingAccount(true); }} disabled={busy || appleLocked} />
                      {importable.length > 0 && !bridge ? (
                        <Button ref={manualAccountTrigger} label="Add manual account" variant="ghost"
                          onPress={() => addManualAccount()} disabled={accountEditorBlocked} />
                      ) : null}
                    </View>
                  )}
                  {reusableDestination ? <Button label={`Use previous destination: ${accountChoiceLabel(reusableDestination, accountQualifiers)}`} variant="ghost"
                    disabled={busy || accounts.isFetching} onPress={() => selectDestination(reusableDestination, true)} /> : null}
                  {suggestedAccount ? (
                    <Button label={`Use ${accountChoiceLabel(suggestedAccount, accountQualifiers)}${accountSuggestion?.repeat ? ' again' : ''}`}
                      variant="secondary" disabled={busy}
                      onPress={() => {
                        const current = monitor.getSnapshot();
                        if (!busy && navigation.isFocused() && isCurrentSession() && current.status === 'ready' &&
                            current.revision === revision && currentReview.current === reviewAttempt &&
                            liveSuggestedAccount.current === suggestedAccount) selectDestination(suggestedAccount, true);
                      }} />
                  ) : null}
                  {overlapKey ? (
                    <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: acknowledgedOverlap === overlapKey, disabled: busy }}
                      aria-checked={acknowledgedOverlap === overlapKey}
                      disabled={busy} className="min-h-11 flex-row items-center gap-2 self-start rounded-lg p-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500"
                      onPress={() => {
                        if (busy || activeRequest.current || !isCurrentSession() || currentReview.current !== reviewAttempt) return;
                        setAcknowledgedOverlap(acknowledgedOverlap === overlapKey ? null : overlapKey);
                        resetPreview();
                      }}>
                      <Text aria-hidden className="text-lg font-semibold text-mint-700 dark:text-mint-300">{acknowledgedOverlap === overlapKey ? '☑' : '☐'}</Text>
                      <Text className="min-w-0 shrink text-sm font-semibold text-ink-900 dark:text-ink-50">
                        I confirm this source and another listed source belong in the same destination account.
                      </Text>
                    </Pressable>
                  ) : null}
                </Card> : null}
              </View>

              {Platform.OS === 'ios' && walletZone && !source && !headerReview && !postingId && !bridgeEditor &&
              focused && bridgeAccessIsCurrent() ? (
                <WalletActivityReview scope={JSON.stringify([readerId, householdId, routeKey, revision])}
                  timeZone={walletZone} isAccessCurrent={bridgeAccessIsCurrent}
                  disabled={busy || exitBusy || !!exit.confirmation} />
              ) : null}
              {source && !multiSource && !transfersOnly ? (
                <Card className={`gap-3 ${panelPadding}`}>
                  <SectionHeading title={appleCard ? 'Apple Card statement' : 'Source account'} detail={appleCard
                    ? 'Check the totals for the whole file. Mintea posts on the clearing date, checks both dates for matches, and leaves out the Purchased By column.'
                    : bankStatement?.format === 'camt' ? `This statement lists one ${bankStatement.currency} bank account. Choose the account where these transactions originally posted.`
                    : bankStatement ? `This statement lists one ${bankAccountLabel} in ${bankStatement.currency}. Check that it belongs to the destination you chose.` : sourceAccounts
                    ? soleSource !== undefined ? 'All rows identify the same source account.'
                      : sourceAccounts.groups.length === 0 ? undefined
                        : `Choose which rows to use from ${maskCsvAccountText(header?.[sourceAccounts.column]?.trim() ?? '', sourceNumber)
                          || `column ${sourceAccounts.column + 1}`}.`
                    : 'Map a source account column if this CSV contains more than one account.'} />
                  {appleCard ? (
                    <>
                      <AppleCardTotals statement={appleCard} />
                      {appleCard.refunds ? <Text className={detailText}>Refunds and credits reduce spending. In Activity, you can change the category to match the original purchase.</Text> : null}
                      {selected && !selected.is_manual ? (
                        <Text className={detailText}>If this card still gets bank updates, refresh it before importing. A later sync can add a second copy of a purchase, refund or payment.</Text>
                      ) : null}
                      {selected ? <Text className={detailText}>{selected.visibility === 'family'
                        ? 'Family members with access to this card will see the transactions you import.'
                        : 'Only you can see transactions in this private account.'}</Text> : null}
                      {appleReviewChanged ? <ErrorNotice message="The original review changed. Check Activity before choosing the file again." /> : null}
                      {selected && appleSelectionKey && statement?.rows.length ? (
                        <AppleCardRows key={appleSelectionKey} rows={statement.rows} statement={appleCard} excluded={appleExcluded}
                          linked={!selected.is_manual} locked={appleLocked} disabled={busy || !canChooseDestination || accounts.isFetching}
                          onToggle={(line) => {
                            const next = new Set(appleExcluded);
                            if (next.has(line)) next.delete(line);
                            else next.add(line);
                            updateAppleSelection(next);
                          }} />
                      ) : null}
                    </>
                  ) : null}
                  {unassignedCount > 0 ? (
                    <Text className={detailText}>
                      {`${unassignedCount.toLocaleString()} ${unassignedCount === 1 ? 'line is' : 'lines are'} excluded because the source account is unclear.${unassignedGuidance ? ` ${unassignedGuidance}` : ''}`}
                    </Text>
                  ) : null}
                  {rocketNoVerifiedSource ? <Button label="Choose original bank statement" variant="secondary"
                    disabled={busy || exitBusy} onPress={chooseFile} /> : null}
                  {sourceAccounts ? sourceAccounts.groups.length === 0 ? (
                    <ErrorNotice message={unassignedGuidance ? 'No rows identify a verified source account.'
                      : 'This column has no readable account values. Check the column mapping.'} />
                  ) : sourceAccounts.groups.every(({ ambiguous }) => ambiguous) ? (
                    <ErrorNotice message="This source value combines different accounts. Edit the column mapping or split the CSV by account." />
                  ) : (
                    <View className="flex-row flex-wrap items-center justify-between gap-2">
                      {selectedSource ? <Text className={detailText}>
                        {sourceName} · {selectedSource.count.toLocaleString()} {selectedSource.count === 1 ? 'row' : 'rows'}
                      </Text> : null}
                      {soleSource === undefined ? <Button label={selectedSource ? 'Change source account' : 'Choose source account'} variant="secondary"
                        disabled={busy} onPress={() => setPickingSource(true)} /> : null}
                    </View>
                  ) : (
                    <Pressable accessibilityRole="checkbox" aria-checked={confirmedSource}
                      accessibilityState={{ checked: confirmedSource, disabled: busy || appleLocked || (!!bankStatement && !selected) }}
                      disabled={busy || appleLocked || (!!bankStatement && !selected)}
                      className="min-h-11 flex-row items-center gap-2 self-start rounded-lg p-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500"
                      onPress={() => {
                        if (bankStatement && (!selected || activeRequest.current || appleSelectionLocked() ||
                            currentReview.current !== reviewAttempt || !isCurrentSession())) return;
                        setConfirmedSingleAccount(!confirmedSource);
                        resetPreview();
                      }}>
                      <Text aria-hidden className="text-lg font-semibold text-mint-700 dark:text-mint-300">{confirmedSource ? '☑' : '☐'}</Text>
                      <Text className="min-w-0 shrink text-sm font-semibold text-ink-900 dark:text-ink-50">
                        {appleCard ? selected && !selected.is_manual
                          ? 'I checked the card, selected rows and who can see them'
                          : 'I checked the totals, card and who can see these transactions'
                          : bankStatement ? 'This statement belongs to my selected destination' : 'This file contains transactions for one account'}
                      </Text>
                    </Pressable>
                  )}
                </Card>
              ) : null}

              {source && header && !bankStatement ? (
                <Card className={`gap-4 ${panelPadding}`}>
                  <View className="flex-row flex-wrap items-start justify-between gap-2">
                    <SectionHeading title="Statement format" detail={
                      columnError && header.length < 3
                        ? 'The first row needs columns for date, description and amount. Export a single table with its column names first. Keep currency and pending status in the table.'
                        : columnError ? 'Match the file’s columns to the fields Mintea needs.'
                        : source.delimiter !== ',' ? `Detected ${source.delimiter === ';' ? 'semicolon' : 'tab'} separation. Check the date and amount formats.`
                          : 'Check how the statement records dates and amounts.'
                    } />
                    <Button label={showColumns ? 'Done editing columns' : 'Edit column mapping'} variant="ghost" disabled={busy}
                      onPress={() => setShowColumns(!showColumns)} />
                  </View>
                  <View className={showColumns ? '' : 'hidden'}>
                    <CsvColumnMapping key={source.revision} header={header.map(maskStatementCardNumber)}
                      sample={(source.grid[1] ?? []).map(maskStatementCardNumber)}
                      columns={columns} disabled={busy} lockedCurrency={detected.currency !== undefined}
                      protectedAccountColumn={detected.accountId} detectedSourceAccount={detected.sourceAccount}
                      directionAvailable={!fromMintea}
                      onChange={changeColumns} />
                  </View>
                  {columnError ? <ErrorNotice message={columnError} /> : null}
                  {parsed && !parsed.fileProblem ? (
                    <View onLayout={({ nativeEvent }) => setFormatGroupWidth(nativeEvent.layout.width)}
                      className={inlineFormat ? 'flex-row' : 'gap-4'} style={inlineFormat ? { gap: formatGroupGap } : undefined}>
                      <View className={formatGroupClass}>
                        <SectionHeading title="Date order" level={3} detail={parsed.dateOrderAssumed
                          ? 'Choose the order in your statement. 03/04 can mean March 4 or April 3.'
                          : undefined} />
                        <SegmentedControl columns={formatWidth < 205 ? 1 : undefined} options={dateOrders} value={parsed.dateOrderAssumed ? '' : dateOrder ?? parsed.dateOrder ?? ''}
                          disabled={busy} onChange={(value) => {
                            if (value && (parsed.dateOrderAssumed || value !== parsed.dateOrder)) changeFormat({ dateOrder: value });
                          }} />
                      </View>
                      <View className={formatGroupClass}>
                        <SectionHeading title="Amount signs" level={3} detail={suggestedSign && !amountSign
                          ? `Using ${suggestedSign.source}’s format. Check the purchase and refund amounts before importing.`
                          : selectedAmountSign === 'direction-column'
                            ? 'The direction column determines money in or out. The amount supplies the magnitude.'
                            : needsSign ? 'Choose how the file indicates money in and out.' : undefined} />
                        {columns.amount !== undefined && !fromMintea ? (
                          <SegmentedControl columns={formatWidth < (columns.direction === undefined ? 215 : 355) ? 1 : undefined}
                            options={columns.direction === undefined ? amountSigns : [
                            ...amountSigns, { value: 'direction-column', label: 'Use direction column' },
                          ]} value={selectedAmountSign ?? ''} disabled={busy} onChange={(value) => {
                            if (value && value !== selectedAmountSign) changeFormat({ amountSign: value });
                          }} />
                        ) : (
                          <Text className={detailText}>{fromMintea && columns.amount !== undefined
                            ? 'Deposits are positive and withdrawals are negative.'
                            : 'Debit is money out. Credit is money in.'}</Text>
                        )}
                      </View>
                      {!fromMintea ? (
                        <View className={formatGroupClass}>
                          <SectionHeading title="Decimal separator" level={3} detail={parsed.amountFormatAssumed
                            ? 'Choose the format used in this account’s amounts.' : undefined} />
                          <SegmentedControl columns={formatWidth < 215 ? 1 : undefined} options={amountFormats} value={parsed.amountFormatAssumed ? '' : parsed.amountFormat ?? ''}
                            disabled={busy} onChange={(value) => {
                              if (value && (parsed.amountFormatAssumed || value !== parsed.amountFormat)) changeFormat({ amountFormat: value });
                            }} />
                        </View>
                      ) : null}
                    </View>
                  ) : null}
                </Card>
              ) : null}

              {parsed?.fileProblem ? <ErrorNotice message={statementDisplayText(parsed.fileProblem, sourceNumber)} /> : null}
              {!bankStatement && parsed?.declaredCurrency && currency && parsed.declaredCurrency !== currency.trim().toUpperCase() ? (
                <ErrorNotice message={`The amount header is labelled ${parsed.declaredCurrency}. Choose a ${parsed.declaredCurrency} destination account.`} />
              ) : null}
              {parsed && !parsed.fileProblem ? (
                <Card className={`gap-4 ${panelPadding}`}>
                  <SectionHeading title="Review the import" headingRef={plan && !error && !busy ? focus.target('response', reviewHeading, 'heading') : undefined}
                    detail={plan && selected
                    ? `${reviewSourceName ? `${reviewSourceName} → ` : 'Destination: '}${selectedLabel} · ${selected.currency}.`
                    : bridge ? 'Preview checks your selected account for existing matches before you import.'
                      : 'Mintea reads the file on this device.'} />
                  {activeReview?.verification ? (
                    <Text ref={comparisonMessage} accessibilityLiveRegion={nativeFile ? 'none' : 'polite'} aria-live={nativeFile ? 'off' : 'polite'}
                      className="rounded-xl bg-mint-50 p-3 text-sm font-medium leading-5 text-mint-950 dark:bg-mint-950 dark:text-mint-100">
                      {activeReview.verification}
                    </Text>
                  ) : null}
                  {!pendingImportCheck && activeReview?.verifyInActivity ? activityAction : null}
                  {plan && !exactCsvReview && selected?.is_manual ? (
                    <Text className={detailText}>{offerBalanceReview
                      ? 'Your balance stays unchanged. After importing, choose Update balance to record the current amount separately.'
                      : 'Importing transactions won’t change your balance. Update it separately in Accounts.'}</Text>
                  ) : null}
                  {plan && !exactCsvReview && bankStatement?.format !== 'simplefin' && selected?.is_manual &&
                    selected.visibility === 'private' && selected.owner_user_id === readerId &&
                    !selected.plaid_item_id && !selected.plaid_account_id &&
                    (selected.type === 'depository' || selected.type === 'credit') ? (
                    <Text className={detailText}>{bankStatement
                      ? 'Saved rules can fill in missing details on new transactions.'
                      : 'Saved rules can fill in missing details on new transactions. Categories you choose here take priority.'}</Text>
                  ) : null}
                  {!exactCsvReview && selected?.visibility === 'family' ? (
                    <Text className={detailText}>Family members with access to this account can see the new transactions and their categories.</Text>
                  ) : null}
                  {parsed.sourceScope ? (
                    <Text className={detailText}>
                      {parsed.sourceScope.selected.toLocaleString()} {parsed.sourceScope.selected === 1 ? 'row' : 'rows'} for this source.
                      {parsed.sourceScope.otherAccounts ? ` ${parsed.sourceScope.otherAccounts.toLocaleString()} from other accounts excluded.` : ''}
                      {parsed.sourceScope.unassigned ? ` ${parsed.sourceScope.unassigned.toLocaleString()} ${parsed.sourceScope.unassigned === 1 ? 'row' : 'rows'} with no identifiable account excluded.` : ''}
                    </Text>
                  ) : null}
                  {rocketReviewKey && rocketCandidates?.length && currency && sourceName ? (
                    activeRocketReview ? <RocketUnassignedReview key={rocketReviewKey} rows={rocketCandidates}
                      sourceName={sourceName} sourceNumber={sourceNumber} destination={selectedLabel} currency={currency}
                      headingRef={focus.target('rocket-review')}
                      confirmed={activeRocketReview.confirmed}
                      disabled={busy || accounts.isFetching || unconfirmed.current?.key === reviewKey}
                      onConfirm={(line) => {
                        if (activeRequest.current || !canChooseDestination || accounts.isFetching ||
                            !navigation.isFocused() || !isCurrentSession() || currentReview.current !== reviewAttempt ||
                            unconfirmed.current?.key === reviewKey ||
                            !rocketCandidates.some((row) => row.line === line && !statementRowHasPaymentCardNumber(row))) return;
                        const confirmed = new Set(activeRocketReview.confirmed);
                        if (confirmed.has(line)) confirmed.delete(line);
                        else confirmed.add(line);
                        setRocketReview({ key: rocketReviewKey, confirmed });
                        invalidateCurrentOutcome();
                        resetPreview();
                      }} />
                    : <Button label="Review unassigned rows" variant="secondary" disabled={busy || accounts.isFetching}
                      onPress={() => {
                        focus.request('rocket-review');
                        setRocketReview({ key: rocketReviewKey, confirmed: noRocketConfirmations });
                      }} />
                  ) : null}
                  {limitExceeded ? <ErrorNotice message={`This account has more than ${CSV_IMPORT_ROW_LIMIT.toLocaleString()} readable records. Split its rows into smaller files.`} /> : null}
                  {selected && formatConfirmed && paymentCardLines.size > 0 ? (
                    <View className="gap-2 rounded-2xl bg-ink-50 p-3 dark:bg-ink-950">
                      <SectionHeading title="Possible full payment card numbers" level={3} />
                      <Text accessibilityLiveRegion="polite" aria-live="polite" className={detailText}>
                        {`${statementLineSummary(paymentCardLines)}. ${omitCardRows
                          ? 'These rows will stay out of Preview, Import, and Check.'
                          : 'Skip these rows to keep them out of matching and import.'}`}
                      </Text>
                      {!omitCardRows ? <Button label="Skip rows with possible card numbers" variant="secondary"
                        disabled={busy || appleLocked || !canChooseDestination} onPress={() => {
                          if (busy || activeRequest.current || pendingSourceChange.current || exit.confirmation ||
                              !canChooseDestination || !navigation.isFocused() || !isCurrentSession() ||
                              currentReview.current !== reviewAttempt) return;
                          if (appleSelectionKey) {
                            updateAppleSelection(new Set([...(appleExcluded ?? []), ...paymentCardLines]));
                            return;
                          }
                          invalidateCurrentOutcome();
                          resetPreview();
                          setNumberChoice({ key: setupKey, omitCardRows: true });
                        }} /> : null}
                      <Text className={detailText}>{bridge
                        ? 'To include the transactions, choose a statement file with the numbers removed from both descriptions.'
                        : 'To include the transactions, remove the numbers from both the displayed and original descriptions in a copy of the file, then choose the corrected file.'}
                      </Text>
                      {!bridge && canPickCsvFiles ? <Button label="Choose corrected file" variant="ghost"
                        disabled={busy || exitBusy || fileAccessBlocked || !!exit.confirmation} onPress={chooseFile} /> : null}
                    </View>
                  ) : null}
                  {selected && formatConfirmed && (!paymentCardLines.size || omitCardRows) && numberLines.size > 0 ? (
                    <View className="gap-2 rounded-2xl bg-ink-50 p-3 dark:bg-ink-950">
                      <Text accessibilityRole="header" aria-level={3} className="text-sm font-semibold text-ink-900 dark:text-ink-50">
                        Numbers in descriptions
                      </Text>
                      <Text className={detailText}>
                        {statementLineSummary(numberLines)}
                      </Text>
                      <Text className={detailText}>
                        These rows may contain account or reference numbers, including in the bank’s original description. This screen hides most digits.
                      </Text>
                      <View onLayout={({ nativeEvent }) => setDescriptionOptionsWidth(nativeEvent.layout.width)}>
                        <SegmentedControl<DescriptionChoice | ''> columns={descriptionOptionsWidth / textScale < 275 ? 1 : undefined}
                          options={[{ value: 'skip-rows', label: 'Skip flagged rows' }, { value: 'full-text', label: 'Keep full text' }]}
                          value={descriptionChoice ?? ''} disabled={busy || appleLocked} onChange={(value) => {
                            if (!value || value === descriptionChoice || appleSelectionLocked() || activeRequest.current ||
                                currentReview.current !== reviewAttempt) return;
                            if (appleSelectionKey && value === 'skip-rows') {
                              updateAppleSelection(new Set([...(appleExcluded ?? []), ...numberLines]));
                              return;
                            }
                            invalidateCurrentOutcome();
                            resetPreview();
                            setNumberChoice({ key: setupKey, value, omitCardRows });
                          }} />
                      </View>
                      <Text accessibilityLiveRegion="polite" aria-live="polite" className={detailText}>
                        {descriptionChoice === 'skip-rows'
                          ? bankStatement ? 'Preview and import will leave these rows out.'
                            : 'Preview and import will leave these rows out. You can edit the CSV and try again.'
                          : 'If you keep the full descriptions, Preview sends them to Mintea to check for matches. Anyone with account access can see the numbers after import.'}
                      </Text>
                    </View>
                  ) : null}
                  {formatConfirmed || (parsed.rows.length === 0 && parsed.problems.length > 0) ? (
                    <ImportPreview key={`preview-${reviewRevision}`} rows={parsed.rows} skipped={parsed.problems}
                      unassigned={parsed.unassignedProblems} plan={plan} sourceNumber={sourceNumber} bankStatement={!!bankStatement} simplefin={!!bridge} appleCard={appleCard}
                      nearbyCsv={!!selected && !bankStatement && selected.is_manual && selected.owner_user_id === readerId &&
                        !selected.plaid_item_id && !selected.plaid_account_id}
                      activityAction={showRecoveryActivity ? undefined : activityAction}
                      approvedRows={approvedRows} overrides={overrides} currency={currency} busy={busy} categories={kept?.byLine}
                      onOverride={(line) => {
                        if (appleSelectionKey && (activeRequest.current || currentReview.current !== reviewAttempt ||
                            !isCurrentSession() || !plan?.possibleMatches.some((row) => row.line === line))) return;
                        if (bridge) {
                          if (activeRequest.current || currentReview.current !== reviewAttempt || !bridgeIsCurrent(bridge.snapshot) ||
                              !plan?.possibleMatches.some((row) => row.line === line)) return;
                          liveSimplefinReview.current = null;
                          setConfirmedSimplefinMatches(null);
                        }
                        setOverrides((current) => current.includes(line) ? current.filter((value) => value !== line) : [...current, line]);
                      }} />
                  ) : null}
                  {plan && (checkCategories || choices.size > 0) ? (
                    <CsvImportCategories key={`categories-${reviewRevision}`} choices={choices} suggestions={suggestions} sourceNumber={sourceNumber}
                      selectedCount={kept?.byLine.size ?? 0} stale={!kept} unavailable={categoriesUnavailable}
                      loading={checkingCategories} busy={busy} onRetry={() => tree.refetch()}
                      onClear={() => setChoices(new Map())}
                      onToggle={(choice) => setChoices((current) => toggleCsvCategory(current, choice))} />
                  ) : null}
                  {sourceReview ? (
                    <View accessibilityLiveRegion="polite" aria-live="polite" className="gap-2 rounded-xl bg-ink-50 p-3 dark:bg-ink-950">
                      <Text accessibilityRole="header" aria-level={3} className="text-sm font-semibold text-ink-900 dark:text-ink-100">
                        {appleCard ? 'Card payments' : plan || !categoryLabels ? 'What stays in the CSV' : 'Details in your CSV'}
                      </Text>
                      {sourceReview.fields.length ? (
                        <View className="flex-row flex-wrap gap-x-4 gap-y-1">
                          {sourceReview.fields.map((field) => (
                            <Text key={field} className={`max-w-full ${detailText}`}>
                              {`${sourceFieldLabels[field]} · ${sourceReview.counts[field].toLocaleString()} ${sourceReview.counts[field] === 1 ? 'row' : 'rows'}`}
                            </Text>
                          ))}
                        </View>
                      ) : null}
                      {!plan && categoryLabels ? (
                        <Text className={detailText}>Preview to find matching categories. Notes and tags stay in the CSV.</Text>
                      ) : sourceReview.fields.some((field) => field !== 'reportExclusion') ? (
                        <Text className={detailText}>Keep the CSV for reference when adding these details in Activity.</Text>
                      ) : null}
                      {sourceReview.counts.reportExclusion ? (
                        <Text className={detailText}>To exclude an imported entry from Mintea reports, hide it in Activity.</Text>
                      ) : null}
                      {sourceReview.allocations ? (
                        <Text className={detailText}>
                          {`${sourceReview.allocations.toLocaleString()} split ${sourceReview.allocations === 1 ? 'allocation stays' : 'allocations stay'} in the CSV. You can recreate splits from the original charges in Activity.`}
                        </Text>
                      ) : null}
                      {sourceReview.transfers ? (
                        <Text className={detailText}>Card payments count as transfers and stay out of income. You can link each payment to its bank withdrawal in Activity when both appear.</Text>
                      ) : null}
                    </View>
                  ) : null}
                  {simplefinMatchInput && simplefinScopeReady ? !simplefinMatches ? (
                    simplefinMatchUnavailable ? (
                      <ErrorNotice message={simplefinMatchError} onRetry={canPreview && !busy ? () => {
                        submit(false);
                        void accounts.refetch();
                      } : undefined} />
                    ) : (
                      <Text className={detailText} accessibilityLiveRegion="polite" aria-live="polite">
                        Checking for matches in your other accounts…
                      </Text>
                    )
                  ) : simplefinMatches.accounts.length ? (
                    <View className="min-w-0 gap-2 rounded-xl bg-amber-50 p-3 dark:bg-amber-950">
                      <View className="min-w-0 gap-1" accessibilityLiveRegion="polite" aria-live="polite">
                        <SectionHeading title="Possible matches in your other accounts" level={3}
                          detail="These selected transactions may already be in Mintea. After reviewing the matches, you can change the destination or confirm that you want to import the selected rows here." />
                      </View>
                      <SimplefinMatchDetails key={simplefinReviewKey} accounts={simplefinMatches.accounts} rows={simplefinMatchInput.rows}
                        currency={simplefinMatchInput.currency} sourceNumber={sourceNumber} />
                      <Pressable accessibilityRole="checkbox" accessibilityLabel="Continue with this destination despite possible matches"
                        accessibilityState={{ checked: simplefinConfirmed, disabled: busy }} aria-checked={simplefinConfirmed}
                        disabled={busy} className="min-h-11 min-w-0 flex-row items-center gap-2 rounded-lg p-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500"
                        onPress={() => {
                          if (!bridge || !bridgeIsCurrent(bridge.snapshot) || !simplefinReviewKey || activeRequest.current ||
                              currentReview.current !== reviewAttempt || liveSimplefinReview.current?.key !== simplefinReviewKey) return;
                          liveSimplefinReview.current = null;
                          setConfirmedSimplefinMatches((current) => current === simplefinReviewKey ? null : simplefinReviewKey);
                        }}>
                        <Text aria-hidden className="text-lg font-semibold text-mint-700 dark:text-mint-300">{simplefinConfirmed ? '☑' : '☐'}</Text>
                        <Text className="min-w-0 shrink text-sm font-semibold text-ink-900 dark:text-ink-50">
                          Continue with this destination despite possible matches
                        </Text>
                      </Pressable>
                    </View>
                  ) : null : null}
                  {plan ? (
                    approvedRows.length ? (
                      <Button label={`Import ${approvedRows.length.toLocaleString()} ${approvedRows.length === 1 ? 'transaction' : 'transactions'}`}
                        onPress={() => submit(true)} loading={run.isPending && run.variables?.approval !== undefined}
                        disabled={!canPreview || busy || categoryCheckBlocked || (!!bridge && !simplefinConfirmed)} />
                    ) : (
                      <View className="gap-2">
                        {!exactCsvReview && (plan.possibleMatches.length > 0 || plan.pendingMatches.length === 0) ? (
                          <Text accessibilityLiveRegion="polite" className="text-sm font-semibold text-mint-800 dark:text-mint-300">
                            {plan.possibleMatches.length ? 'No transactions selected. Review possible matches to include a row.'
                              : plan.changedPostings?.length ? 'No new transactions to import. Review the bank’s changes below.'
                                : bridge ? 'All readable transactions were already imported.'
                                  : 'All readable transactions already have an exact match in this account.'}
                          </Text>
                        ) : null}
                        {multiSource ? <Button label="Choose another source" variant="secondary" disabled={busy} onPress={anotherSource} /> : null}
                      </View>
                    )
                  ) : retryPending || (recheckingFile && showPreviewRetry) ? null : (
                    <>
                      {previewHelp ? (
                        <Text accessibilityLiveRegion="polite" aria-live="polite" className={detailText}>{previewHelp}</Text>
                      ) : null}
                      {!bridge && !appleCard ? <Text className={detailText}>
                        To leave out individual rows, use a narrower export or remove those rows from a copy of your CSV.
                      </Text> : null}
                      {showPreviewRetry ? null : previewNotice}
                      <Button label={recheckingFile ? 'Check for imported rows' : 'Preview import'} {...previewAccessibility} onPress={() => submit(false)}
                        loading={run.isPending && run.variables?.approval === undefined} disabled={!canPreview || busy} />
                    </>
                  )}
                  {plan && plan.pendingMatches.length > 0 ? <>
                    {previewNotice}
                    <Button label="Preview again" variant="secondary" {...previewAccessibility}
                      onPress={() => submit(false)} loading={run.isPending && run.variables?.approval === undefined}
                      disabled={!canPreview || busy} />
                  </> : null}
                </Card>
              ) : null}
            </>
          )}
        </View>
      ) : (
        <View className="px-5 py-8"><SectionHeading title="Open Mintea on the web" detail="The web app reads CSV, OFX, QFX, QuickBooks Web Connect (.qbo) and CAMT.053 statements." /></View>
      )}
      <View className={`pb-8 ${sidePadding}`}>
        {accounts.isError ? <ErrorNotice message="Could not verify accounts for overlap review." onRetry={() => accounts.refetch()} /> : null}
        {importable.length > 0 ? <CsvPurchaseOverlaps client={client} readerId={readerId} householdId={householdId} today={today}
          qualifiers={accountQualifiers}
          accounts={accounts.isSuccess && !accounts.isPaused ? importable : []}
          suggestedAccountId={selected?.id} disabled={busy || profileUnavailable || !accounts.isSuccess || accounts.isPaused}
          openTransaction={(id) => router.push({ pathname: '/transaction/[id]', params: { id } })} /> : null}
      </View>
      {canPickCsvFiles ? <AccountPicker
        visible={pickingAccount}
        accounts={destinationAccounts}
        qualifiers={accountQualifiers}
        selectedId={selected?.id ?? null}
        subtitle="Where this statement’s transactions should post"
        returnFocusRef={destinationTrigger}
        onClose={() => setPickingAccount(false)}
        onSelect={selectDestination}
      /> : null}
      {pickingSource && sourceAccounts ? <CsvSourceAccountPicker groups={sourceAccounts.groups} selected={resolvedSourceValue}
        visible={sourceChange?.phase !== 'closing-picker'} onSelect={(group) => selectSource(group, true)} onClose={closeSourcePicker}
        onDismiss={() => {
          if (sourceChange?.phase !== 'closing-picker' || pendingSourceChange.current !== sourceChange) return;
          setPickingSource(false);
          stageSourceChange({ ...sourceChange, phase: 'request' });
        }} /> : null}
      {exit.confirmation}
    </Screen>
  );

  return (
    <>
      {importScreen}
      {bridgeEditor ? <ManualAccountForm currentSessionScope={currentSessionScope} simplefin={{
        suggestion: bridgeEditor.suggestion,
        isCurrent: () => bridgeEditorIsCurrent(bridgeEditor),
        onClose: () => closeBridgeEditor(bridgeEditor),
        onSaving: (read) => watchBridgeSave(bridgeEditor, '', read)?.finish,
        onSaved: (accountId) => continueAfterBridgeSave(bridgeEditor, accountId),
      }} /> : null}
    </>
  );
}

function AppleCardTotals({ statement }: { statement: AppleCardReview }) {
  return (
    <View className="flex-row flex-wrap gap-3 rounded-xl bg-ink-50 p-4 dark:bg-ink-950">
      {([
        ['Purchases', statement.purchases, -statement.purchaseCents],
        ['Refunds and credits', statement.refunds, statement.refundCents],
        ['Payments', statement.payments, statement.paymentCents],
      ] as const).map(([label, count, cents]) => (
        <View key={label} className="min-w-[118px] max-w-full grow gap-1">
          <Text className="text-xs font-medium text-ink-600 dark:text-ink-300">{label} · {count.toLocaleString()}</Text>
          <Text className="text-base font-semibold tabular-nums text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">
            USD {cents > 0 ? '+' : ''}{centsToCsvAmount(cents)}
          </Text>
        </View>
      ))}
    </View>
  );
}

function AppleCardRows({ rows, statement, excluded, linked, locked, disabled, onToggle }: {
  rows: ParsedRow[];
  statement: AppleCardReview;
  excluded?: ReadonlySet<number>;
  linked: boolean;
  locked: boolean;
  disabled: boolean;
  onToggle: (line: number) => void;
}) {
  const [page, setPage] = useState(0);
  const start = page * PAGE_SIZE;
  const skipped = rows.filter(({ line }) => excluded?.has(line));
  const kept = rows.filter(({ line }) => !excluded?.has(line));
  return (
    <View className="gap-2 rounded-xl border border-ink-200 p-3 dark:border-ink-800">
      <SectionHeading title="Choose rows to preview" level={3} detail={locked
        ? 'This statement’s receipt uses the selected rows. Check Activity before starting another import with a different selection.'
        : linked ? 'Uncheck any transactions the bank may still send. Skipped rows stay out of the match check and import.'
          : 'Uncheck any transactions you want to skip. Preview checks the rows you keep.'} />
      <View accessibilityLiveRegion="polite" aria-live="polite" className="flex-row flex-wrap gap-x-5 gap-y-2">
        {([['Kept', kept], ['Skipped', skipped]] as const).map(([label, group]) => {
          const { inflow, outflow } = sumImportAmounts(group);
          return (
            <View key={label} className="max-w-full">
              <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">
                {`${label} · ${group.length.toLocaleString()} ${group.length === 1 ? 'row' : 'rows'}`}
              </Text>
              <Text className={`${detailText} tabular-nums`}>{`USD ${centsToCsvAmount(inflow)} in · USD ${centsToCsvAmount(outflow)} out`}</Text>
            </View>
          );
        })}
      </View>
      {kept.length === 0 ? <Text className={detailText}>Keep at least one row to preview this statement.</Text> : null}
      {rows.slice(start, start + PAGE_SIZE).map((row) => {
        const checked = !excluded?.has(row.line);
        const lineLabel = `Keep Apple Card line ${row.line} for preview.`;
        const rowDisabled = locked || disabled;
        const rowClassName = 'min-h-11 flex-row items-start gap-2 rounded-lg px-2 py-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500';
        if (statementRowHasPaymentCardNumber(row)) return (
          <Pressable key={row.line} accessibilityRole="checkbox" aria-checked={checked}
            accessibilityLabel={`${lineLabel} ${paymentCardRowReason}. Skip this row to preview.`}
            accessibilityState={{ checked, disabled: rowDisabled }} disabled={rowDisabled}
            onPress={() => onToggle(row.line)} className={rowClassName}>
            <Text aria-hidden className="text-lg font-semibold text-mint-700 dark:text-mint-300">{checked ? '☑' : '☐'}</Text>
            <Text className={detailText}>{`Line ${row.line.toLocaleString()} · ${paymentCardRowReason}${checked ? '' : ' · Skipped'}`}</Text>
          </Pressable>
        );
        const kind = statement.paymentLines.has(row.line) ? 'Card payment' : statement.refundLines.has(row.line) ? 'Refund or credit' : 'Purchase';
        const description = maskCsvAccountText(row.description);
        const dates = `Cleared ${row.date}${row.transactionDate && row.transactionDate !== row.date ? ` · Transaction date ${row.transactionDate}` : ''}`;
        const amount = `${row.amountCents > 0 ? '+' : ''}${centsToCsvAmount(row.amountCents)} USD`;
        return (
          <Pressable key={row.line} accessibilityRole="checkbox" aria-checked={checked}
            accessibilityLabel={`${lineLabel} ${description}. ${kind}. ${dates}. ${amount}.`}
            accessibilityState={{ checked, disabled: rowDisabled }} disabled={rowDisabled}
            onPress={() => onToggle(row.line)}
            className={rowClassName}>
            <Text aria-hidden className="text-lg font-semibold text-mint-700 dark:text-mint-300">{checked ? '☑' : '☐'}</Text>
            <View className="min-w-0 flex-1 flex-row flex-wrap items-baseline justify-between gap-x-2">
              <View className="min-w-0 max-w-full grow basis-[100px]">
                <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">
                  {description}
                </Text>
                <Text className={detailText}>
                  {`Line ${row.line.toLocaleString()} · ${kind} · ${dates}${checked ? '' : ' · Skipped'}`}
                </Text>
              </View>
              <Text className="max-w-full text-sm font-semibold tabular-nums text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">
                {amount}
              </Text>
            </View>
          </Pressable>
        );
      })}
      {rows.length > PAGE_SIZE ? (
        <View className="flex-row flex-wrap items-center justify-between gap-2">
          <Text accessibilityLiveRegion="polite" className={detailText}>{(start + 1).toLocaleString()}–{Math.min(start + PAGE_SIZE, rows.length).toLocaleString()} of {rows.length.toLocaleString()} rows</Text>
          <View className="flex-row flex-wrap gap-1">
            <Button label="Previous statement rows" variant="ghost" onPress={() => setPage((index) => index - 1)} disabled={page === 0} />
            <Button label="Next statement rows" variant="ghost" onPress={() => setPage((index) => index + 1)} disabled={start + PAGE_SIZE >= rows.length} />
          </View>
        </View>
      ) : null}
    </View>
  );
}

function ImportTotals({ currency, amounts }: { currency: string; amounts: ReturnType<typeof sumImportAmounts> }) {
  return (
    <View className="flex-row flex-wrap gap-3 rounded-xl bg-mint-50 p-4 dark:bg-mint-950">
      {([
        ['Money in', amounts.inflow], ['Money out', amounts.outflow], ['Net', amounts.net],
      ] as const).map(([label, amount]) => (
        <View key={label} className="min-w-[110px] max-w-full grow gap-1">
          <Text className="text-xs font-medium text-mint-800 dark:text-mint-200">{label}</Text>
          <Text className="text-sm font-semibold tabular-nums text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">{currency} {centsToCsvAmount(amount)}</Text>
        </View>
      ))}
    </View>
  );
}

type ReviewTab = 'included' | 'duplicates' | 'changed' | 'possible' | 'pending' | 'skipped' | 'unassigned';
const PAGE_SIZE = 8;

function RocketUnassignedReview({ rows, sourceName, sourceNumber, destination, currency, headingRef, confirmed, disabled, onConfirm }: {
  rows: readonly ParsedRow[]; sourceName: string; sourceNumber: string | undefined; destination: string; currency: string;
  headingRef: Ref<Text>; confirmed: ReadonlySet<number>; disabled: boolean; onConfirm: (line: number) => void;
}) {
  const [page, setPage] = useState(0);
  const start = page * PAGE_SIZE;
  return (
    <View className="gap-2 rounded-xl border border-ink-200 p-3 dark:border-ink-800">
      <SectionHeading title="Verify unassigned rows" level={3} headingRef={headingRef} detail={
        `Find each transaction on the original statement for ${sourceName}. Confirm a row only if you verified it belongs there. Confirmed rows go through import preview for ${destination}.`
      } />
      {rows.slice(start, start + PAGE_SIZE).map((row) => {
        if (statementRowHasPaymentCardNumber(row)) return (
          <Text key={row.line} className={detailText}>
            {`Line ${row.line.toLocaleString()} · ${paymentCardRowReason}. Use a corrected file to include this row.`}
          </Text>
        );
        const label = `Line ${row.line} · ${row.date} · ${currency} ${centsToCsvAmount(row.amountCents)}`;
        const description = maskCsvAccountText(row.description, sourceNumber);
        const checked = confirmed.has(row.line);
        return (
          <Pressable key={row.line} accessibilityRole="checkbox" aria-checked={checked}
            accessibilityState={{ checked, disabled }} disabled={disabled}
            accessibilityLabel={`Confirm line ${row.line}. ${description}. ${row.date}. ${currency} ${centsToCsvAmount(row.amountCents)}.`}
            className="min-h-11 gap-1 rounded-lg px-2 py-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500"
            onPress={() => onConfirm(row.line)}>
            <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">{checked ? '☑' : '☐'} {description}</Text>
            <Text className={detailText}>{label}</Text>
          </Pressable>
        );
      })}
      {rows.length > PAGE_SIZE ? (
        <View className="flex-row flex-wrap gap-1">
          <Button label="Previous unassigned rows" variant="ghost" disabled={page === 0} onPress={() => setPage(page - 1)} />
          <Button label="Next unassigned rows" variant="ghost" disabled={start + PAGE_SIZE >= rows.length} onPress={() => setPage(page + 1)} />
        </View>
      ) : null}
    </View>
  );
}

function SimplefinMatchPages({ page, count, label, onPageChange }: {
  page: number; count: number; label: 'matching rows' | 'matching accounts'; onPageChange: (page: number) => void;
}) {
  if (count <= PAGE_SIZE) return null;
  const start = page * PAGE_SIZE;
  const end = Math.min(start + PAGE_SIZE, count);
  const first = (start + 1).toLocaleString();
  const range = end === start + 1 ? first : `${first}–${end.toLocaleString()}`;
  return (
    <View className="flex-row flex-wrap items-center justify-between gap-1">
      <Text accessibilityLiveRegion="polite" aria-live="polite" className={detailText}>
        {`${range} of ${count.toLocaleString()} ${label}`}
      </Text>
      <View className="flex-row flex-wrap gap-1">
        <Button label="Previous" accessibilityLabel={`Previous ${label}`} variant="ghost"
          disabled={page === 0} onPress={() => onPageChange(page - 1)} />
        <Button label="Next" accessibilityLabel={`Next ${label}`} variant="ghost"
          disabled={end === count} onPress={() => onPageChange(page + 1)} />
      </View>
    </View>
  );
}

function SimplefinMatchDetails({ accounts, rows, currency, sourceNumber }: {
  accounts: SimplefinMatchAccount[]; rows: ParsedRow[]; currency: string; sourceNumber?: string;
}) {
  const [accountPage, setAccountPage] = useState(0);
  const [open, setOpen] = useState<{ accountId: string; rowPage: number } | null>(null);
  const rowsByLine = useMemo(() => new Map(rows.map((row) => [row.line, row])), [rows]);
  const start = accountPage * PAGE_SIZE;
  return (
    <View className="min-w-0 gap-1">
      {accounts.slice(start, start + PAGE_SIZE).map(({ accountId, label, lines, nearby }) => {
        const expanded = open?.accountId === accountId;
        const summary = `${label} · ${lines.length.toLocaleString()} ${lines.length === 1 ? 'match' : 'matches'}`;
        const action = expanded ? 'Hide matching rows' : 'Review matching rows';
        const firstLine = expanded ? open.rowPage * PAGE_SIZE : 0;
        const nearbyDates = expanded ? new Map<number, string>(nearby?.map(({ line, ledgerDate }) => [line, ledgerDate])) : null;
        return (
          <View key={accountId} className="min-w-0 border-b border-amber-200 dark:border-amber-800">
            <Pressable accessibilityRole="button" accessibilityLabel={`${action} for ${summary}`}
              accessibilityState={{ expanded }} aria-expanded={expanded}
              className="min-h-11 min-w-0 gap-0.5 rounded-lg px-2 py-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500"
              onPress={() => setOpen(expanded ? null : { accountId, rowPage: 0 })}>
              <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">{summary}</Text>
              <Text className={detailText}>{action}</Text>
            </Pressable>
            {expanded ? (
              <View className="min-w-0 gap-1 px-2 pb-2">
                {lines.slice(firstLine, firstLine + PAGE_SIZE).map((line) => {
                  const row = rowsByLine.get(line)!;
                  const amount = `${currency} ${row.amountCents > 0 ? '+' : ''}${centsToCsvAmount(row.amountCents)}`;
                  const ledgerDate = nearbyDates?.get(line);
                  return (
                    <View key={line} className="min-w-0 flex-row flex-wrap justify-between gap-x-3 gap-y-1 border-t border-amber-200 py-2 dark:border-amber-800">
                      <View className="min-w-0 max-w-full grow basis-[116px]">
                        <Text className="text-sm font-medium text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">
                          {maskCsvAccountText(row.description, sourceNumber)}
                        </Text>
                        <Text className={detailText}>{`Line ${line.toLocaleString()} · ${ledgerDate ? 'SimpleFIN date ' : ''}${row.date}`}</Text>
                        {ledgerDate ? <Text className={detailText}>{`Other account date ${ledgerDate}`}</Text> : null}
                      </View>
                      <Text className="max-w-full text-sm font-semibold tabular-nums text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">
                        {amount}
                      </Text>
                    </View>
                  );
                })}
                <SimplefinMatchPages page={open.rowPage} count={lines.length} label="matching rows"
                  onPageChange={(rowPage) => setOpen({ accountId, rowPage })} />
              </View>
            ) : null}
          </View>
        );
      })}
      <SimplefinMatchPages page={accountPage} count={accounts.length} label="matching accounts"
        onPageChange={(page) => { setOpen(null); setAccountPage(page); }} />
    </View>
  );
}

function ImportPreview({
  rows, skipped, unassigned = [], plan, approvedRows, overrides, currency, busy, onOverride, categories, sourceNumber, bankStatement,
  simplefin, appleCard, nearbyCsv, activityAction,
}: {
  bankStatement: boolean;
  simplefin: boolean;
  nearbyCsv?: boolean;
  activityAction?: ReactNode;
  appleCard?: AppleCardReview | undefined;
  rows: ParsedRow[]; skipped: RowProblem[]; unassigned?: RowProblem[]; plan: ImportPlan | null; approvedRows: ParsedRow[];
  overrides: number[]; currency: string | undefined; busy: boolean; onOverride?: (line: number) => void;
  categories?: ReadonlyMap<number, string> | undefined;
  sourceNumber?: string;
}) {
  const [current, setCurrent] = useState<ReviewTab>(() => {
    if (plan?.toImport.length) return 'included';
    if (plan?.changedPostings?.length) return 'changed';
    if (plan?.pendingMatches.length) return 'pending';
    if (plan?.possibleMatches.length) return 'possible';
    if (plan) return 'duplicates';
    return rows.length ? 'included' : 'skipped';
  });
  const [page, setPage] = useState(0);
  const included = plan ? approvedRows : rows;
  const includedTransferHints = !!plan && !bankStatement && included.some((row) => row.transferCandidate && !row.hidden);
  const duplicates = plan?.duplicates ?? [];
  const changed = plan?.changedPostings ?? [];
  const possible = plan?.possibleMatches ?? [];
  const pending = plan?.pendingMatches ?? [];
  const selected = new Set(overrides);
  const tabs = [
    { id: 'included', label: plan ? 'Will post' : 'Readable', count: included.length },
    ...(plan ? [
      { id: 'duplicates', label: simplefin ? 'Already imported' : 'Exact matches', count: duplicates.length },
      ...(changed.length ? [{ id: 'changed', label: 'Changed by bank', count: changed.length }] as const : []),
      { id: 'possible', label: 'Possible matches', count: possible.length },
      ...(pending.length ? [{ id: 'pending', label: 'Awaiting bank posting', count: pending.length }] as const : []),
    ] as const : []),
    { id: 'skipped', label: 'Skipped', count: skipped.length },
    ...(unassigned.length ? [{ id: 'unassigned', label: 'Unassigned', count: unassigned.length }] as const : []),
  ] as const;
  const list = { included, duplicates, changed, possible, pending, skipped, unassigned }[current];
  const emptyMessage = {
    included: 'No transactions in this view.',
    duplicates: simplefin ? 'No previous imports.' : 'No exact matches.',
    changed: 'No bank changes.',
    possible: 'No possible matches.',
    pending: 'No rows awaiting bank posting.',
    skipped: 'No skipped rows.',
    unassigned: 'Every row has an identified source account.',
  }[current];
  const start = page * PAGE_SIZE;
  return (
    <>
      {currency && included.length ? <ImportTotals currency={currency} amounts={sumImportAmounts(included)} /> : null}
      {includedTransferHints ? (
        <Text accessibilityLiveRegion="polite" aria-live="polite" className={detailText}>
          Your file marked some included entries as transfers. Reports will treat them as income or spending. {csvTransferReview}
        </Text>
      ) : null}
      <View className="flex-row flex-wrap gap-2">
        {tabs.map(({ id, label, count }) => (
          <Pressable key={id} onPress={() => { setCurrent(id); setPage(0); }} accessibilityRole="button"
            aria-pressed={id === current}
            accessibilityState={{ selected: id === current }}
            accessibilityLabel={`${label}, ${count.toLocaleString()} ${count === 1 ? 'record' : 'records'}`}
            className={`min-w-[88px] grow gap-0.5 rounded-xl border p-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500 ${id === current
              ? 'border-mint-600 bg-mint-50 dark:border-mint-700 dark:bg-mint-950'
              : 'border-ink-200 hover:bg-ink-50 dark:border-ink-800 dark:hover:bg-ink-800'}`}>
            <Text className="text-xl font-semibold tabular-nums text-ink-900 dark:text-ink-50">{count.toLocaleString()}</Text>
            <Text className="text-xs font-medium text-ink-700 dark:text-ink-300">{label}</Text>
          </Pressable>
        ))}
      </View>
      {changed.length ? (
        <Text className={detailText}>The bank changed details for a previous import. Check Activity before editing it. Mintea won’t add another copy or change your records.</Text>
      ) : null}
      {current === 'duplicates' && simplefin && duplicates.length ? (
        <Text className={detailText}>These transactions were imported before. They can be in another account, edited or deleted. Mintea won’t import them again.</Text>
      ) : null}
      {pending.length > 0 ? (
        <Text className={detailText}>{simplefin
          ? 'These rows may match a pending transaction in another account you own. Preview again after the bank posts the hold or after the retry date shown.'
          : 'These rows may match pending bank activity. Preview again after the bank posts the hold or after the retry date shown for a removed hold.'}</Text>
      ) : null}
      {current === 'possible' && possible.length ? (
        <View className="gap-2">
          <Text className={detailText}>{bankStatement
            ? 'The same amount appears on this date, a nearby posting date or the bank’s purchase date. Even identical purchases can be separate. Include a row only after checking Activity.'
            : nearbyCsv
              ? 'The same amount appears on the posting date or the bank’s purchase date, or one day earlier or later with a matching memo or payee. Include a row only if it’s a separate transaction.'
              : 'A posted entry matches the amount and either the posting date or the bank’s purchase date. Include a row only if you’ve checked that it represents a separate transaction.'}</Text>
          {activityAction}
        </View>
      ) : null}
      {list.length ? (
        <View>
          {list.slice(start, start + PAGE_SIZE).map((row) => (
            <View key={row.line} className="flex-row flex-wrap items-start justify-between gap-2 border-b border-ink-200 py-2.5 dark:border-ink-800">
              {'reason' in row ? (
                <View className="max-w-full gap-1">
                  <Text className="text-sm font-medium text-ink-900 dark:text-ink-50">Line {row.line.toLocaleString()}</Text>
                  <Text className={detailText}>{statementDisplayText(row.reason, sourceNumber)}</Text>
                </View>
              ) : (
                <>
                  <View className="min-w-0 max-w-full grow basis-[116px]">
                    <Text className="text-sm font-medium text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">
                      {statementDisplayText(row.description, sourceNumber)}
                    </Text>
                    <Text className="text-xs leading-5 text-ink-600 dark:text-ink-300 web:[overflow-wrap:anywhere]">
                      {row.date} · Line {row.line.toLocaleString()}{row.hidden ? ' · Hidden' : ''}
                      {appleCard && row.transactionDate && row.transactionDate !== row.date ? ` · Transaction date ${row.transactionDate}` : ''}
                      {appleCard ? appleCard.paymentLines.has(row.line) ? ' · Card payment'
                        : appleCard.refundLines.has(row.line) ? ' · Refund or credit' : ' · Purchase'
                        : row.transferCandidate ? ' · Source marked as transfer' : ''}
                      {current === 'included' && selected.has(row.line) ? ' · Included after review' : ''}
                      {categories?.has(row.line) ? ` · ${maskCsvAccountText(categories.get(row.line)!, sourceNumber)}` : ''}
                    </Text>
                    {'retryAfter' in row && typeof row.retryAfter === 'string' ? (
                      <Text className={detailText}>
                        If still removed, preview again after {new Date(row.retryAfter).toLocaleString(undefined, {
                          dateStyle: 'medium', timeStyle: 'short',
                        })}.
                      </Text>
                    ) : null}
                  </View>
                  <Text className="max-w-full text-sm font-semibold tabular-nums text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">
                    {currency ? `${currency} ` : ''}{centsToCsvAmount(row.amountCents)}
                  </Text>
                  {current === 'possible' ? (
                    <Pressable accessibilityRole="checkbox" aria-checked={selected.has(row.line)}
                      accessibilityState={{ checked: selected.has(row.line), disabled: busy }} disabled={busy}
                      accessibilityLabel={`Include possible match on line ${row.line}`}
                      className="min-h-11 w-full justify-center rounded-lg px-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500"
                      onPress={() => onOverride?.(row.line)}>
                      <Text className="text-sm font-semibold text-mint-800 dark:text-mint-300">
                        {selected.has(row.line) ? '✓ Included · Undo' : 'Include as a separate transaction'}
                      </Text>
                    </Pressable>
                  ) : null}
                </>
              )}
            </View>
          ))}
        </View>
      ) : (
        <Text className={detailText}>{emptyMessage}</Text>
      )}
      {list.length > PAGE_SIZE ? (
        <View className="flex-row flex-wrap items-center justify-between gap-2">
          <Text accessibilityLiveRegion="polite" className={detailText}>{(start + 1).toLocaleString()}–{Math.min(start + PAGE_SIZE, list.length).toLocaleString()} of {list.length.toLocaleString()}</Text>
          <View className="flex-row flex-wrap gap-1">
            <Button label="Previous" variant="ghost" onPress={() => setPage((index) => index - 1)} disabled={page === 0} />
            <Button label="Next" variant="ghost" onPress={() => setPage((index) => index + 1)} disabled={start + PAGE_SIZE >= list.length} />
          </View>
        </View>
      ) : null}
    </>
  );
}

export default function ImportRoute() {
  return <RequireAuth><Import /></RequireAuth>;
}
