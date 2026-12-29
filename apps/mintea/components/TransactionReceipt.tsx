import { Activity, useCallback, useEffect, useInsertionEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { AccessibilityInfo, ActivityIndicator, AppState, Image, Linking, Platform, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useIsFocused, useNavigation } from 'expo-router';
import { randomUUID } from 'expo-crypto';
import { onlineManager, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  deleteTransactionReceipt, downloadTransactionReceipt, EdgeFunctionResponseError, fetchTransactionReceipts,
  receiptFileName, receiptFileTypes, setReceiptDescription, uploadGalleryReceipt,
  type TransactionReceiptRow,
} from '@mintea/core';

import { useAuth } from '../lib/auth';
import { withQueryDeadline, withRequestDeadline } from '../lib/requestDeadline';
import { ProtectOlderAndroid } from '../lib/deviceLock';
import { useAccountAccess } from '../lib/accountAccessBoundary';
import { focusReturnedControl } from '../lib/modalRouteFocus';
import { receiptUploadsEnabled } from '../lib/receiptAvailability';
import { canCaptureReceipt, pickReceiptFile, prepareReceiptView, saveReceiptFile, type CameraRequestState, type PickedReceiptFile, type ReceiptSource } from '../lib/receiptFile';
import { ReceiptCameraPermissionError } from '../lib/receiptCameraAccess';
import { canReadReceiptImage, receiptTextReader } from '../lib/receiptScan';
import type { ReceiptScanImage, ReceiptScanResult } from '../lib/receiptScanData';
import { useTheme } from '../lib/theme';
import { LedgerActionDialog } from './LedgerActionDialog';
import { PdfReceiptPreview } from './PdfReceiptPreview';
import { ReceiptDialogContent, ReceiptEntryControl } from './ReceiptDialogContent';
import { ReceiptPasteReview, type PastedReceiptItem } from './ReceiptPasteReview';
import { Button, ErrorNotice, Field } from './ui';

const title = 'text-sm font-semibold text-ink-900 dark:text-ink-50';
const detail = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const subscribeOnline = (listener: () => void) => onlineManager.subscribe(listener);
const readOnline = () => onlineManager.isOnline();
// A 5 MiB file takes about 42 seconds on a 1 Mbps uplink before server work.
const receiptUploadDeadlineMs = 60_000;
const receiptUploadUnconfirmed = 'Could not confirm the receipt upload.';
// Keep image descriptions in TalkBack without adding a hardware Tab stop.
const previewAccessibility = Platform.OS === 'android'
  ? { accessible: false, accessibilityRole: 'image', importantForAccessibility: 'yes', screenReaderFocusable: true } as const
  : { accessible: true, accessibilityRole: 'image' } as const;

// The upload endpoint returns both reviewed instructions and SDK or parser errors.
// Only the known instructions can be shown verbatim in a receipt review.
const receiptUploadInstructions = new Set([
  'Transaction not found.',
  'Choose the receipt again.',
  'Choose the receipt again before uploading.',
  'Choose a receipt file.',
  'Choose a JPEG, PNG, or PDF receipt.',
  'Receipt files can be up to 5 MB.',
  'This file does not match the selected receipt format.',
  'This upload is still unfinished. Refresh or remove the unfinished receipt before retrying.',
  'Finish removing this receipt before retrying.',
  'Receipt removal is pending. Try again.',
  'Could not start the receipt upload. Try again.',
  'Receipt status could not be confirmed. Refresh before trying again.',
  'Could not confirm the receipt upload. Refresh before trying again.',
  'Verify your authenticator to access Mintea.',
]);

function receiptUploadFailure(error: unknown, offline: boolean, reviewing: boolean, condition: 'retired' | 'paused' | null) {
  const message = error instanceof Error ? error.message : '';
  const kept = reviewing ? 'Your selected file and item edits are still here.' : 'Your selected file is still here.';
  if (condition === 'retired') return `The upload was cleared. Choose Save receipt to start a new upload. ${kept}`;
  if (condition === 'paused') return `Adding new receipt attachments is paused. You can still open existing receipts. ${kept}`;
  if (receiptUploadInstructions.has(message)) return `${message} ${kept}`;
  if (offline) return `We couldn’t confirm the upload. Reconnect and choose Save receipt again. ${kept}`;
  if (message === 'Failed to send a request to the Edge Function') {
    return `We couldn’t reach Mintea. Check your connection and choose Save receipt again. ${kept}`;
  }
  if (message === 'Invalid or expired session' || message === 'Missing authorization header') {
    return `Your sign-in may have expired. Check your account before trying again. ${kept}`;
  }
  return `We couldn’t confirm the upload. Choose Save receipt to try again. ${kept}`;
}

type StagedReceipt = PickedReceiptFile & { requestId: string; transactionId: string; sessionScope: object };
export type ReceiptScanTarget = {
  key: string;
  currency: string;
  postedCents: number;
  onApply: (items: PastedReceiptItem[]) => void;
};
type ScanScope = {
  transactionId: string;
  sessionScope: object;
  targetKey?: string;
  monitor?: NonNullable<ReturnType<typeof useAccountAccess>>['monitor'];
  accessRevision?: number;
};
type ReceiptUploadAttempt = { kind: 'upload'; selection: StagedReceipt; scope: ScanScope; controller: AbortController };
type ReceiptScanCategoryStatus = { message: string; onRetry?: () => void };
type ScanSession = ScanScope & { ticket: number; preview?: ReceiptPreview };
type LocalWork = { kind: 'choose'; controller: AbortController } | { kind: 'scan' } | ReceiptUploadAttempt;
type DiscardIntent = 'close' | 'receipt' | 'review';
type ReceiptPreview = { kind: 'preview'; receipt: TransactionReceiptRow; file: Blob; scope: ScanScope };
type ReceiptRemoval = { kind: 'remove'; receipt: TransactionReceiptRow; outcome?: 'processing' | 'present' | 'unknown' };
type LoadScanImage = () => Promise<ReceiptScanImage>;
type DetailPanel =
  | { kind: 'description'; receipt: TransactionReceiptRow; description: string }
  | ReceiptRemoval
  | ReceiptPreview;

function isNativePdfPreview(panel: DetailPanel | null): panel is ReceiptPreview {
  return Platform.OS !== 'web' && panel?.kind === 'preview' && panel.receipt.content_type === 'application/pdf';
}

function kb(size: number) {
  return Math.max(1, Math.round(size / 1024)) + ' KB';
}

function receiptLabel(receipt: TransactionReceiptRow) {
  return receipt.description || receiptFileTypes[receipt.content_type].label;
}

function Preview({ receipt, file, onBack, backDisabled, busy, sharing, scanning, onShare, onRead, scanCategoryNotice, pdfIsCurrent }: {
  receipt: TransactionReceiptRow;
  file: Blob;
  onBack: () => void;
  backDisabled: boolean;
  busy: boolean;
  sharing: boolean;
  scanning: boolean;
  onShare: () => void;
  onRead?: ((loadImage: LoadScanImage) => void) | undefined;
  scanCategoryNotice?: ReactNode;
  pdfIsCurrent?: (() => boolean) | undefined;
}) {
  const [view, setView] = useState<{
    imageUri?: string; pdfFile?: Blob; dispose?: () => void; loadScanImage?: LoadScanImage;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    let dispose: (() => void) | undefined;
    setView(null);
    setError(null);
    void prepareReceiptView(file, receipt.content_type).then((preview) => {
      dispose = 'dispose' in preview ? preview.dispose as (() => void) | undefined : undefined;
      if (current) setView(preview);
      else dispose?.();
    }).catch((caught) => {
      if (current) setError(caught instanceof Error ? caught.message : 'Could not open this receipt.');
    });
    return () => { current = false; dispose?.(); };
  }, [file, receipt.content_type]);
  const loadScanImage = !error ? view?.loadScanImage : undefined;
  const showRead = Boolean(loadScanImage && onRead);
  const web = Platform.OS === 'web';
  const pdf = receipt.content_type === 'application/pdf';
  const shareLabel = web ? 'Download' : `${Platform.OS === 'ios' ? 'Save or share' : 'Share'} ${pdf ? 'PDF' : 'receipt'}`;
  return (
    <View className="gap-3">
      <Text accessibilityRole="header" aria-level={3} className={title}>{receiptLabel(receipt)}</Text>
      {error ? <ErrorNotice message={error} /> : view ? (
        view.imageUri ? (
          <Image {...previewAccessibility} accessibilityLabel={`Preview of ${receiptLabel(receipt)}`} source={{ uri: view.imageUri }}
            onError={() => setError('Could not display a preview of this receipt.')}
            resizeMode="contain" style={{ width: '100%', height: 240 }} />
        ) : view.pdfFile ? (
          <PdfReceiptPreview file={view.pdfFile} label={receiptLabel(receipt)} isCurrent={pdfIsCurrent} />
        ) : <Text className={detail}>PDF document · {kb(receipt.size_bytes)}</Text>
      ) : <Text accessibilityLiveRegion="polite" className={detail}>Preparing preview…</Text>}
      {loadScanImage && onRead ? (
        <View className="gap-2">
          <Text className={detail}>Check the prices before adding items to your split. Reading this picture won’t upload it again.</Text>
          <ReceiptEntryControl>
            <Button label="Read item prices on this device" variant="secondary" loading={scanning} disabled={busy}
              onPress={() => onRead(loadScanImage)} />
          </ReceiptEntryControl>
        </View>
      ) : null}
      {loadScanImage ? scanCategoryNotice : null}
      {!web ? <Text className={detail}>
        {pdf ? 'The system share sheet opens with the complete original PDF, including every page.' :
          'The system share sheet opens with the original receipt image.'} Saved or shared copies stay outside Mintea.
      </Text> : null}
      <View className="flex-row flex-wrap gap-2">
        <ReceiptEntryControl first={!showRead}>
          <Button label={shareLabel} accessibilityLabel={!web && pdf ? `${shareLabel}, all pages` : shareLabel}
            variant="secondary" loading={sharing} disabled={busy} onPress={onShare} />
        </ReceiptEntryControl>
      </View>
      {web ? <Text className={detail}>Downloaded copies stay on this device after you sign out.</Text> : null}
      <Button label="Back to receipts" variant="ghost" disabled={backDisabled} onPress={onBack} />
    </View>
  );
}

// Retain the file selection above the browser file-picker portal. A financial
// access recheck can suspend the portal without losing the selection.
export function TransactionReceipt({ transactionId, initiallyAdding = false, canAttach: receiptEligible = true, canEnterReceiptItems = false,
  scanTarget, scanCategoryStatus, onClose }: {
  transactionId: string; initiallyAdding?: boolean; canAttach?: boolean; scanTarget?: ReceiptScanTarget;
  canEnterReceiptItems?: boolean; scanCategoryStatus?: ReceiptScanCategoryStatus; onClose: () => void;
}) {
  const { client, session, sessionScope, isCurrentSession } = useAuth();
  const navigation = useNavigation();
  const focused = useIsFocused();
  const { monitor, revision: accessRevision, status: accessStatus } = useAccountAccess() ?? {};
  const queryClient = useQueryClient();
  const { colors } = useTheme();
  const localWork = useRef<LocalWork | null>(null);
  const heading = useRef<Text>(null);
  const cancelSelection = useRef<View>(null);
  const filePicker = useRef<View>(null);
  const wasChoosing = useRef(false);
  const wasConfirmingDiscard = useRef(false);
  const mounted = useRef(false);
  const fileRequest = useRef<AbortController | null>(null);
  const scanTicket = useRef(0);
  const canAttach = receiptEligible && receiptUploadsEnabled;
  const targetKey = receiptEligible ? scanTarget?.key : undefined;
  const scanScope: ScanScope = { transactionId, sessionScope, targetKey, monitor, accessRevision };
  const latestScanScope = useRef(scanScope);
  latestScanScope.current = scanScope;
  const canAttachReceipt = useRef(canAttach);
  canAttachReceipt.current = canAttach;
  const [choosing, setChoosing] = useState(false);
  const [wantsToAdd, setAdding] = useState(initiallyAdding);
  const adding = canAttach && wantsToAdd;
  const [staged, setPicked] = useState<StagedReceipt | null>(null);
  const picked = staged?.sessionScope === sessionScope && staged.transactionId === transactionId ? staged : null;
  const [scanning, setScanning] = useState(false);
  const [scanReview, setScanReview] = useState<(ScanSession & ReceiptScanResult) | null>(null);
  const [panel, setPanel] = useState<DetailPanel | null>(null);
  const removed = useRef<{ sessionScope: object; transactionId: string; ids: Set<string> } | null>(null);
  const previousPanel = useRef(panel?.kind);
  const [fileError, setFileError] = useState<string | null>(null);
  const [cameraBlock, setCameraBlock] = useState<ScanScope | null>(null);
  const [notice, setNotice] = useState('');
  const [discard, setDiscard] = useState<DiscardIntent | null>(null);

  const key = ['transactions', 'receipts', transactionId] as const;
  const receipts = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => withQueryDeadline(signal,
      (request) => fetchTransactionReceipts(client, transactionId, request), 'Could not check receipts.'),
    refetchOnMount: 'always',
    gcTime: 0,
  });
  const online = useSyncExternalStore(subscribeOnline, readOnline, readOnline);
  const offline = !online || receipts.isPaused;
  const confirmedRemovals = removed.current?.sessionScope === sessionScope && removed.current.transactionId === transactionId
    ? removed.current.ids : undefined;
  const items = (confirmedRemovals ? receipts.data?.filter(({ id }) => !confirmedRemovals.has(id)) : receipts.data) ?? [];
  const active = panel && items.find(({ id }) => id === panel.receipt.id);
  const removalOutcome = panel?.kind === 'remove' && panel.outcome ? (active ? panel.outcome : 'unknown') : undefined;
  const availablePreview = panel?.kind === 'preview' && active?.state === 'available' && receipts.isSuccess && !offline &&
    (!monitor || accessStatus === 'ready') &&
    (!isNativePdfPreview(panel) || (focused && AppState.currentState === 'active')) &&
    panel.scope.sessionScope === sessionScope &&
    panel.scope.transactionId === transactionId && panel.scope.monitor === monitor && panel.scope.accessRevision === accessRevision &&
    active.content_type === panel.receipt.content_type && active.size_bytes === panel.receipt.size_bytes &&
    active.owner_user_id === panel.receipt.owner_user_id && active.household_id === panel.receipt.household_id ? panel : null;
  const latestPreview = useRef(availablePreview);
  latestPreview.current = availablePreview;
  const pdfIsCurrent = useCallback(() => {
    if (!availablePreview || latestPreview.current !== availablePreview || !mounted.current ||
        !navigation.isFocused() || AppState.currentState !== 'active' || !readOnline()) return false;
    const access = availablePreview.scope.monitor?.getSnapshot();
    return !access || (access.status === 'ready' && access.revision === availablePreview.scope.accessRevision);
  }, [availablePreview, navigation]);
  const retirePdf = useCallback(() => {
    if (isNativePdfPreview(latestPreview.current)) latestPreview.current = null;
    if (Platform.OS !== 'web') setPanel((current) => isNativePdfPreview(current) ? null : current);
  }, []);
  const retireFileRequest = useCallback(() => {
    fileRequest.current?.abort();
    fileRequest.current = null;
  }, []);

  const uploadScopeMatches = useCallback((scope: ScanScope) => {
    const latest = latestScanScope.current;
    return canAttachReceipt.current && scope.sessionScope === latest.sessionScope && scope.transactionId === latest.transactionId &&
      scope.monitor === latest.monitor && scope.accessRevision === latest.accessRevision;
  }, []);

  const retireUpload = useCallback(() => {
    const work = localWork.current;
    if (work?.kind !== 'upload') return;
    localWork.current = null;
    work.controller.abort();
  }, []);

  const retireSelection = useCallback(() => {
    const work = localWork.current;
    if (work?.kind !== 'choose') return false;
    localWork.current = null;
    work.controller.abort();
    return true;
  }, []);

  // An Activity can disconnect passive effects during a temporary access check.
  // Cancel the picker when React removes the dialog, without updating its state.
  useInsertionEffect(() => () => { retireSelection(); }, [retireSelection]);

  const retireScan = useCallback(() => {
    scanTicket.current++;
    setScanReview(null);
    // The native read may still finish. Release its UI without canceling a picker.
    if (localWork.current?.kind === 'scan') {
      localWork.current = null;
      setScanning(false);
    }
  }, []);

  const savedScanPreview = targetKey ? availablePreview : null;
  const latestSavedPreview = useRef(savedScanPreview);
  latestSavedPreview.current = savedScanPreview;
  const reviewIsCurrent = Boolean(scanReview && scanIsCurrent(scanReview));
  useEffect(() => {
    mounted.current = true;
    const subscription = Platform.OS !== 'web' ? AppState.addEventListener('change', (state) => {
      if (state === 'active') return;
      retireFileRequest();
      retireScan();
      retirePdf();
    }) : undefined;
    return () => {
      mounted.current = false;
      retireUpload();
      retireFileRequest();
      retireScan();
      retirePdf();
      subscription?.remove();
    };
  }, [retireFileRequest, retirePdf, retireScan, retireUpload]);
  useEffect(() => {
    return monitor?.subscribe(() => {
      const access = monitor.getSnapshot();
      if (access.status === 'ready' && access.revision === accessRevision) return;
      retireUpload();
      retireFileRequest();
      retireScan();
      retirePdf();
    });
  }, [monitor, accessRevision, retireFileRequest, retirePdf, retireScan, retireUpload]);
  useEffect(() => {
    const work = localWork.current;
    if (work?.kind === 'upload' && !uploadScopeMatches(work.scope)) retireUpload();
  }, [transactionId, sessionScope, monitor, accessRevision, canAttach, retireUpload, uploadScopeMatches]);
  useEffect(() => {
    setPicked((current) => current?.sessionScope === sessionScope && current.transactionId === transactionId ? current : null);
  }, [transactionId, sessionScope]);
  useEffect(() => {
    if (isNativePdfPreview(panel) && !availablePreview) retirePdf();
  }, [panel, availablePreview, retirePdf]);
  useEffect(() => {
    if (Platform.OS === 'web' || focused) return;
    retireFileRequest();
    retireScan();
    retirePdf();
  }, [focused, retireFileRequest, retirePdf, retireScan]);
  useEffect(() => {
    retireScan();
  }, [transactionId, sessionScope, targetKey, monitor, accessRevision, accessStatus, retireScan]);
  useEffect(() => {
    // A disappearing preview must stay invalid even if a refetch brings
    // the same receipt back before the native reader finishes.
    if (scanning && panel?.kind === 'preview' && !savedScanPreview) retireScan();
  }, [panel, savedScanPreview, scanning, retireScan]);
  useEffect(() => {
    if (reviewIsCurrent) return;
    if (discard === 'review') setDiscard(null);
    if (!scanReview) return;
    setScanReview(null);
    if (scanReview.transactionId !== transactionId || scanReview.targetKey !== targetKey) {
      setFileError('The transaction changed. Reopen it before reading item prices again.');
    }
  }, [discard, scanReview, reviewIsCurrent, transactionId, targetKey]);
  useEffect(() => {
    // Replacing a panel removes its opener. Do not leave keyboard users on
    // the document body or refocus on every description keystroke.
    const changedPanel = previousPanel.current !== panel?.kind;
    previousPanel.current = panel?.kind;
    const shouldFocus = Boolean(discard) || wasConfirmingDiscard.current || changedPanel;
    wasConfirmingDiscard.current = Boolean(discard);
    if (!shouldFocus) return;
    const frame = requestAnimationFrame(() => {
      if (!heading.current) return;
      if (Platform.OS === 'web') {
        if (!changedPanel || typeof document === 'undefined' || document.activeElement === document.body) heading.current.focus();
      }
      else AccessibilityInfo.sendAccessibilityEvent(heading.current, 'focus');
    });
    return () => cancelAnimationFrame(frame);
  }, [discard, panel?.kind]);

  useEffect(() => {
    const changed = wasChoosing.current !== choosing;
    wasChoosing.current = choosing;
    if (Platform.OS !== 'web' || typeof document === 'undefined' || !changed || !focused) return;
    const frame = requestAnimationFrame(() => {
      if (!mounted.current || !navigation.isFocused() || !isCurrentSession()) return;
      focusReturnedControl({ opener: choosing ? cancelSelection.current : filePicker.current, fallback: () => heading.current }, document);
    });
    return () => cancelAnimationFrame(frame);
  }, [choosing, focused, isCurrentSession, navigation]);

  const canUpload = canAttach && !offline && receipts.isSuccess && !receipts.isFetching;
  const refresh = () => { void queryClient.invalidateQueries({ queryKey: key }); };
  function startFileRequest({ requireOnline = true } = {}) {
    // A second tap can arrive before disabled controls render. Only the
    // newest open or share action may disclose the downloaded file.
    retireFileRequest();
    const request = new AbortController();
    fileRequest.current = request;
    const isCurrent = () => {
      const access = monitor?.getSnapshot();
      return mounted.current && fileRequest.current === request && !request.signal.aborted && navigation.isFocused() &&
        latestScanScope.current.sessionScope === sessionScope && latestScanScope.current.transactionId === transactionId &&
        (!requireOnline || readOnline()) &&
        (Platform.OS === 'web' || AppState.currentState === 'active') &&
        (!access || (access.status === 'ready' && access.revision === accessRevision));
    };
    return { signal: request.signal, isCurrent };
  }
  async function stillOwnsReceiptTransaction(receipt: TransactionReceiptRow, signal: AbortSignal) {
    // The gallery returns an empty list for inaccessible transactions, too.
    // Recheck the live transaction and its account before describing that list.
    const entry = await client.from('transactions').select('account_id').eq('id', receipt.transaction_id)
      .eq('household_id', receipt.household_id).is('deleted_at', null).abortSignal(signal).maybeSingle();
    if (signal.aborted || entry.error || !entry.data) return false;
    const account = await client.from('accounts').select('id').eq('id', entry.data.account_id)
      .eq('owner_user_id', receipt.owner_user_id).eq('household_id', receipt.household_id)
      .is('deleted_at', null).is('merged_into_account_id', null).abortSignal(signal).maybeSingle();
    return !account.error && Boolean(account.data);
  }
  const upload = useMutation({
    gcTime: 0,
    networkMode: 'always',
    retry: false,
    mutationFn: async (attempt: ReceiptUploadAttempt) => {
      if (!uploadIsCurrent(attempt)) throw new Error(receiptUploadUnconfirmed);
      const { selection: { file, contentType, requestId }, scope, controller } = attempt;
      const result = await withRequestDeadline((signal) =>
        uploadGalleryReceipt(client, scope.transactionId, requestId, file, contentType, signal),
      receiptUploadUnconfirmed, receiptUploadDeadlineMs, controller);
      if (!uploadIsCurrent(attempt)) throw new Error(receiptUploadUnconfirmed);
      return result;
    },
    onSuccess: (_result, attempt) => {
      if (!uploadIsCurrent(attempt)) return;
      uploadableFile.current = null;
      setPicked(null);
      setAdding(false);
      setNotice('Receipt added.');
    },
    onSettled: (_result, _error, attempt) => {
      if (uploadIsCurrent(attempt)) refresh();
    },
  });
  const open = useMutation({
    gcTime: 0,
    networkMode: 'always',
    meta: { shareChanges: false },
    mutationFn: async (receipt: TransactionReceiptRow) => {
      const { isCurrent, signal } = startFileRequest();
      if (!isCurrent()) return;
      try {
        const file = await downloadTransactionReceipt(client, receipt.id, signal);
        if (isCurrent()) setPanel({ kind: 'preview', receipt, file, scope: scanScope });
      } catch (caught) {
        if (!isCurrent()) return;
        refresh();
        throw caught;
      }
    },
  });
  const share = useMutation({
    gcTime: 0,
    networkMode: 'always',
    meta: { shareChanges: false },
    mutationFn: async (preview: ReceiptPreview) => {
      // Recheck access before releasing another copy to the device.
      if (latestPreview.current !== preview) return;
      const { receipt } = preview;
      const { isCurrent: isRequestCurrent, signal } = startFileRequest();
      const isCurrent = () => isRequestCurrent() && isCurrentSession() &&
        latestPreview.current === preview;
      if (!isCurrent()) return;
      try {
        const file = await downloadTransactionReceipt(client, receipt.id, signal);
        if (isCurrent()) await saveReceiptFile(receiptFileName(receipt), file, receipt.content_type, isCurrent);
      } catch (caught) {
        if (!isCurrent()) return;
        refresh();
        throw caught;
      }
    },
  });
  const remove = useMutation({
    gcTime: 0,
    networkMode: 'always',
    retry: false,
    mutationFn: async ({ review, checkOnly }: { review: ReceiptRemoval; checkOnly: boolean }) => {
      const { receipt } = review;
      const { signal, isCurrent: requestIsCurrent } = startFileRequest({ requireOnline: false });
      const isCurrent = () => requestIsCurrent() && latestScanScope.current.monitor === monitor &&
        latestScanScope.current.accessRevision === accessRevision;
      if (!readOnline() || !isCurrent() || receipt.transaction_id !== transactionId || receipt.owner_user_id !== session?.user.id) return;

      const sameReview = (current: DetailPanel | null) => current?.kind === 'remove' && current.receipt.id === receipt.id;
      const updateReview = (outcome: ReceiptRemoval['outcome'], latestReceipt = receipt) => {
        setPanel((current) => sameReview(current) ? { kind: 'remove', receipt: latestReceipt, outcome } : current);
      };
      const closeReview = (message: string) => {
        setPanel((current) => sameReview(current) ? null : current);
        setNotice(message);
      };
      const acceptRemoval = () => {
        const ids = confirmedRemovals ?? new Set<string>();
        ids.add(receipt.id);
        removed.current = { sessionScope, transactionId, ids };
        queryClient.setQueryData<TransactionReceiptRow[]>(key, (rows) => rows?.filter(({ id }) => id !== receipt.id));
        closeReview('Receipt removed.');
      };
      if (!checkOnly) {
        updateReview('unknown');
        try {
          const result = await withQueryDeadline(signal,
            (request) => deleteTransactionReceipt(client, receipt.id, request), 'Could not confirm removal.');
          if (!isCurrent()) return;
          if (result.removed === true) {
            acceptRemoval();
            refresh();
            return;
          }
        } catch {
          // A lost response can mean the worker marked or already deleted the receipt.
        }
      }
      if (!isCurrent() || !readOnline()) return;

      try {
        // The write and verification have separate deadlines. Closing this gallery
        // retires both. A late reply must never edit the new reader's cache.
        const fresh = await withQueryDeadline(signal, async (request) => {
          const rows = await fetchTransactionReceipts(client, transactionId, request);
          if (request.aborted || !isCurrent()) return null;
          if (!rows.every((row) => row.transaction_id === transactionId &&
            row.household_id === receipt.household_id && row.owner_user_id === receipt.owner_user_id)) return null;
          if (!rows.length && !await stillOwnsReceiptTransaction(receipt, request)) return null;
          return rows;
        }, 'Could not verify removal.');
        if (!isCurrent()) return;
        if (!fresh) {
          updateReview('unknown');
          return;
        }
        const current = fresh.find(({ id }) => id === receipt.id);
        await queryClient.cancelQueries({ queryKey: key, exact: true });
        if (!isCurrent()) return;
        queryClient.setQueryData(key, fresh);
        if (!current && fresh.length) acceptRemoval();
        else if (!current) closeReview('The refreshed list no longer shows this receipt.');
        else updateReview(current.state === 'deleting' ? 'processing' : 'present', current);
      } catch {
        if (isCurrent()) updateReview('unknown');
      }
    },
  });
  const rename = useMutation({
    networkMode: 'always',
    mutationFn: ({ receipt, description }: { receipt: TransactionReceiptRow; description: string }) =>
      setReceiptDescription(client, receipt, description),
    onSuccess: () => { setPanel(null); setNotice('Receipt description saved.'); },
    onSettled: refresh,
  });

  const currentUpload = upload.variables && uploadScopeMatches(upload.variables.scope) ? upload.variables : null;
  const uploading = Boolean(currentUpload && upload.isPending);
  const dismissalBlocked = choosing || scanning || uploading || remove.isPending || rename.isPending;
  const busy = dismissalBlocked || open.isPending || share.isPending;
  // A button captured before a file was replaced, saved or discarded must
  // never upload that old selection.
  const receiptUploadError = currentUpload?.selection === picked ? upload.error : null;
  const retired = receiptUploadError instanceof EdgeFunctionResponseError && receiptUploadError.status === 409 &&
    receiptUploadError.code === 'receipt_upload_retired';
  const paused = receiptUploadError instanceof EdgeFunctionResponseError && receiptUploadError.status === 503 &&
    receiptUploadError.code === 'receipt_upload_paused';
  const uploadableFile = useRef<{ selection: StagedReceipt; retired: boolean } | null>(null);
  uploadableFile.current = canUpload && adding && !busy && !discard && picked ? { selection: picked, retired } : null;
  const uploadError = receiptUploadError != null
    ? receiptUploadFailure(receiptUploadError, offline, reviewIsCurrent, retired ? 'retired' : paused ? 'paused' : null)
    : null;
  const error = fileError ?? (reviewIsCurrent ? null : uploadError) ?? open.error?.message ?? share.error?.message ?? rename.error?.message;
  const progress = scanning ? 'Reading item prices on this device…' : uploading ? 'Uploading receipt…' :
    open.isPending ? 'Opening receipt…' : share.isPending ? 'Preparing receipt to share…' :
      remove.isPending ? (remove.variables?.checkOnly ? 'Checking removal status…' : 'Removing receipt…')
        : rename.isPending ? 'Saving description…' : notice;

  function clearActionErrors({ keepUpload = false } = {}) {
    setFileError(null);
    setCameraBlock(null);
    setNotice('');
    if (!keepUpload) upload.reset();
    open.reset();
    share.reset();
    remove.reset();
    rename.reset();
  }

  function uploadIsCurrent(attempt: ReceiptUploadAttempt) {
    const access = attempt.scope.monitor?.getSnapshot();
    return localWork.current === attempt && !attempt.controller.signal.aborted && mounted.current &&
      isCurrentSession() && uploadScopeMatches(attempt.scope) &&
      (!access || (access.status === 'ready' && access.revision === attempt.scope.accessRevision));
  }

  function savePickedReceipt(file: StagedReceipt, startFresh: boolean) {
    const access = monitor?.getSnapshot();
    if (file !== uploadableFile.current?.selection || startFresh !== uploadableFile.current.retired ||
        localWork.current || !readOnline() || !mounted.current || !navigation.isFocused() || !isCurrentSession() ||
        !uploadScopeMatches(scanScope) || (access && (access.status !== 'ready' || access.revision !== accessRevision)) ||
        (scanReview && !scanIsCurrent(scanReview))) return;

    const selection = startFresh ? { ...file, requestId: randomUUID() } : file;
    clearActionErrors();
    const work: ReceiptUploadAttempt = { kind: 'upload', selection, scope: scanScope, controller: new AbortController() };
    localWork.current = work;
    if (startFresh) {
      uploadableFile.current = null;
      setPicked(selection);
    }
    void upload.mutateAsync(work).then(() => {
      if (uploadIsCurrent(work)) upload.reset();
    }, () => {}).finally(() => {
      if (localWork.current === work) localWork.current = null;
    });
  }

  async function choose(source: ReceiptSource = 'file') {
    if (!canAttachReceipt.current || localWork.current || busy) return;
    const work: LocalWork = { kind: 'choose', controller: new AbortController() };
    localWork.current = work;
    setChoosing(true);
    clearActionErrors();
    const cameraState = (): CameraRequestState => {
      const access = monitor?.getSnapshot();
      if (!navigation.isFocused() || localWork.current !== work || AppState.currentState === 'background' ||
          !cameraScopeMatches(scanScope) || access?.status === 'unavailable') return 'canceled';
      return mounted.current && AppState.currentState === 'active' && (!access || access.status === 'ready') ? 'ready' : 'waiting';
    };
    try {
      const file = await pickReceiptFile(source, cameraState, work.controller.signal);
      if (file && localWork.current === work && (source !== 'camera' || cameraScopeMatches(scanScope))) {
        setPicked({ ...file, requestId: randomUUID(), transactionId, sessionScope });
      }
    } catch (caught) {
      if (localWork.current === work && (source !== 'camera' || cameraState() === 'ready')) {
        if (caught instanceof ReceiptCameraPermissionError && !caught.canAskAgain) setCameraBlock(scanScope);
        setFileError(caught instanceof Error ? caught.message : 'Could not choose the receipt.');
      }
    } finally {
      if (localWork.current === work) {
        localWork.current = null;
        setChoosing(false);
      }
    }
  }

  function cameraScopeMatches(scope: ScanScope) {
    const latest = latestScanScope.current;
    return canAttachReceipt.current && scope.sessionScope === latest.sessionScope && scope.transactionId === latest.transactionId &&
      scope.targetKey === latest.targetKey &&
      scope.monitor === latest.monitor && scope.accessRevision === latest.accessRevision &&
      (!scope.monitor || scope.monitor.getSnapshot().revision === scope.accessRevision);
  }

  async function openCameraSettings() {
    if (Platform.OS === 'web' || !canCaptureReceipt || !cameraBlock || !cameraScopeMatches(cameraBlock) || busy || localWork.current) return;
    const { isCurrent } = startFileRequest({ requireOnline: false });
    if (!isCurrent()) return;
    try {
      await Linking.openSettings();
    } catch {
      if (isCurrent() && cameraScopeMatches(cameraBlock)) {
        setFileError('Could not open device settings. Open the Settings app to allow camera access, or choose a photo or file.');
      }
    }
  }

  function scanIsCurrent(scan: ScanSession) {
    const latest = latestScanScope.current;
    const access = scan.monitor?.getSnapshot();
    return mounted.current && navigation.isFocused() && AppState.currentState === 'active' && scan.ticket === scanTicket.current &&
      scan.sessionScope === latest.sessionScope &&
      scan.transactionId === latest.transactionId && scan.targetKey === latest.targetKey && scan.monitor === latest.monitor &&
      (!scan.preview || (scan.preview === latestSavedPreview.current && readOnline())) &&
      (!access || (access.status === 'ready' && access.revision === scan.accessRevision && access.revision === latest.accessRevision));
  }

  function cancelLocalWork() {
    if (localWork.current?.kind === 'scan') retireScan();
    else if (retireSelection()) setChoosing(false);
  }

  async function readImage(source: ReceiptScanImage | LoadScanImage, preview?: ReceiptPreview) {
    if (!receiptTextReader.available || !targetKey || busy || localWork.current) return;
    const session = { ...scanScope, ticket: ++scanTicket.current, ...(preview ? { preview } : {}) };
    if (!scanIsCurrent(session)) return;
    const work: LocalWork = { kind: 'scan' };
    localWork.current = work;
    clearActionErrors({ keepUpload: retired || paused });
    setScanning(true);
    try {
      const image = typeof source === 'function' ? await source() : source;
      if (!scanIsCurrent(session)) return;
      if (!canReadReceiptImage(image)) throw new Error('Choose a JPEG or PNG receipt up to 5 MB.');
      const result = await receiptTextReader.read(image, () => scanIsCurrent(session));
      if (result && scanIsCurrent(session)) setScanReview({ ...session, ...result });
    } catch (caught) {
      if (scanIsCurrent(session)) {
        setFileError(caught instanceof Error ? caught.message : 'Could not read item prices.');
      }
    } finally {
      // A retired native read must not release a newer read or picker.
      if (localWork.current === work) {
        localWork.current = null;
        setScanning(false);
      }
    }
  }

  const reviewTarget = reviewIsCurrent ? scanTarget : undefined;

  function closeReceipt() {
    mounted.current = false;
    latestPreview.current = null;
    retireFileRequest();
    open.reset();
    share.reset();
    retireScan();
    setPanel(null);
    onClose();
  }

  function requestClose() {
    if (dismissalBlocked || localWork.current) return;
    if (discard) setDiscard(null);
    else if (reviewTarget) setDiscard('review');
    else if (adding && picked) setDiscard('close');
    else closeReceipt();
  }

  function confirmDiscard() {
    setDiscard(null);
    if (discard === 'review') {
      retireScan();
      return;
    }
    clearActionErrors();
    setPicked(null);
    setAdding(false);
    if (discard === 'close') closeReceipt();
  }

  const dialogTitle = discard === 'review' ? 'Discard receipt review?'
    : discard ? 'Discard selected receipt?'
    : reviewTarget ? 'Review receipt items' : adding ? 'Add a receipt' : 'Receipts';
  const preparation = choosing ? 'Preparing your selection…' : '';

  const status = (
    <>
      {progress ? <Text accessibilityLiveRegion="polite" className={detail}>{progress}</Text> : null}
      {error ? <ErrorNotice message={error} /> : null}
    </>
  );
  const galleryReady = !adding && !offline && !receipts.isPending && !receipts.isError && !panel;
  const selectedImage = picked && receiptTextReader.available && canReadReceiptImage(picked) ? picked : null;
  const canReadSelectedFile = selectedImage && scanTarget;
  const scanCategoryNotice = scanCategoryStatus ? (
    scanCategoryStatus.onRetry ? <ErrorNotice message={scanCategoryStatus.message} onRetry={scanCategoryStatus.onRetry} /> :
      <Text accessibilityLiveRegion="polite" className={detail}>{scanCategoryStatus.message}</Text>
  ) : null;
  const verifyReceiptAccess = !offline && receipts.isError;
  const unsavedScanFile = reviewTarget && !scanReview?.preview ? picked : null;
  const saveReceiptLabel = paused ? 'Try saving again' : 'Save receipt';
  const primaryAction = adding && picked ? (
    <Button label={saveReceiptLabel} loading={uploading} disabled={busy || !canUpload}
      onPress={() => savePickedReceipt(picked, retired)} />
  ) : galleryReady && canAttach ? (
    <Button label="Add a receipt" disabled={busy} onPress={() => { clearActionErrors(); setAdding(true); }} />
  ) : null;

  const content = reviewTarget && scanReview ? (
    <ReceiptPasteReview currency={reviewTarget.currency} postedCents={reviewTarget.postedCents}
      initialScannedText={scanReview.text} sourcePicture={scanReview.picture} existingCount={0} existingSubtotal={0n} incompleteDraft={false}
      attachmentAction={unsavedScanFile ? (
        <View className="gap-2 rounded-xl bg-ink-50 p-3 dark:bg-ink-800">
          <Text className={detail}>{paused
            ? 'You can add these items without an attachment. Adding items clears the selected file.'
            : 'Adding items clears the selected file. To keep it on this purchase, save the receipt first.'}</Text>
          {offline ? <Text className={detail}>{paused ? 'Reconnect to check if uploads have resumed.' : 'Reconnect to save the receipt.'}</Text> : verifyReceiptAccess ? (
            <ErrorNotice message="Could not verify receipt access." onRetry={() => { void receipts.refetch(); }} />
          ) : !canUpload ? <Text accessibilityLiveRegion="polite" className={detail}>Checking receipt access…</Text> : null}
          {uploadError ? <ErrorNotice message={uploadError} /> : null}
          <Button label={saveReceiptLabel} variant="secondary" className="self-start" loading={uploading}
            disabled={busy || !canUpload} onPress={() => savePickedReceipt(unsavedScanFile, retired)} />
        </View>
      ) : null}
      layout={(body, action, phase) => (
        <ReceiptDialogContent key={phase} primaryAction={action}>{body}{status}</ReceiptDialogContent>
      )}
      disabled={busy} onCancel={requestClose} onApply={(items) => {
        if (busy || localWork.current || !scanIsCurrent(scanReview)) return;
        if (unsavedScanFile) {
          setPicked(null);
          setAdding(false);
        }
        retireScan();
        reviewTarget.onApply(items);
      }} />
  ) : choosing ? (
    <ReceiptDialogContent key="preparing">
      <View className="gap-2">
        <View className="min-w-0 flex-row items-center gap-3">
          <ActivityIndicator size="small" color={colors.accent} aria-hidden accessible={false} />
          <Text className={`min-w-0 flex-1 ${title}`}>{preparation}</Text>
        </View>
        <Text className={detail}>Mintea uploads the file only when you choose Save receipt. If this takes too long, cancel and try another file.</Text>
      </View>
      <ReceiptEntryControl>
        <Button ref={cancelSelection} label="Cancel selection" variant="secondary" onPress={cancelLocalWork} />
      </ReceiptEntryControl>
    </ReceiptDialogContent>
  ) : (
    <ReceiptDialogContent key={adding ? (picked ? 'file' : 'choose') : panel?.kind ?? 'gallery'} primaryAction={primaryAction}>
      {scanning ? <ReceiptEntryControl>
        <Button label="Cancel reading" variant="secondary" onPress={cancelLocalWork} />
      </ReceiptEntryControl> : null}
      {offline ? <ErrorNotice message={adding ? (paused
        ? 'Reconnect to check if uploads have resumed.'
        : 'You can choose a receipt now. Reconnect to save it.') : 'Reconnect to check your receipts.'} /> : null}
      {!adding && offline ? (canAttach ? <Button label="Choose a receipt" variant="secondary" disabled={busy}
        onPress={() => { setPanel(null); setAdding(true); }} /> : null) :
        !adding && receipts.isPending ? <Text accessibilityLiveRegion="polite" className={detail}>Checking receipts…</Text> :
        !adding && receipts.isError ? <ErrorNotice message="Could not check receipts." onRetry={() => { void receipts.refetch(); }} /> :
        panel && !active && !removalOutcome ? (
          <>
            <ErrorNotice message="This receipt is no longer available." />
            <Button label="Back to receipts" variant="ghost" onPress={() => setPanel(null)} />
          </>
        ) : panel?.kind === 'preview' ? (
          availablePreview ? (
            <Preview key={panel.receipt.id} receipt={panel.receipt} file={panel.file} busy={busy} backDisabled={dismissalBlocked}
              sharing={share.isPending} scanning={scanning}
              pdfIsCurrent={isNativePdfPreview(panel) ? pdfIsCurrent : undefined}
              onRead={receiptTextReader.available && savedScanPreview ? (loadImage) => { void readImage(loadImage, savedScanPreview); } : undefined}
              scanCategoryNotice={scanCategoryNotice}
              onBack={() => {
                if (dismissalBlocked || localWork.current) return;
                retireFileRequest();
                latestPreview.current = null;
                latestSavedPreview.current = null;
                retirePdf();
                clearActionErrors();
                setPanel(null);
              }}
              onShare={() => {
                if (latestPreview.current !== panel) return;
                if (isNativePdfPreview(panel) && !pdfIsCurrent()) return;
                clearActionErrors();
                share.mutate(panel);
              }} />
          ) : (
            <><ErrorNotice message="This receipt is no longer available to open." />
              <Button label="Back to receipts" variant="ghost" onPress={() => setPanel(null)} /></>
          )
        ) : panel?.kind === 'description' ? (
          <View className="gap-3">
            <ReceiptEntryControl>
              <Field label="Receipt description" value={panel.description} maxLength={80} editable={!busy}
                onChangeText={(description) => setPanel({ ...panel, description })} placeholder="Optional" />
            </ReceiptEntryControl>
            <View className="flex-row flex-wrap gap-2">
              <Button label="Save description" loading={rename.isPending}
                disabled={busy || (panel.description.trim() || null) === panel.receipt.description}
                onPress={() => { clearActionErrors(); rename.mutate(panel); }} />
              <Button label="Cancel" variant="ghost" disabled={busy} onPress={() => { clearActionErrors(); setPanel(null); }} />
            </View>
          </View>
        ) : panel?.kind === 'remove' ? (
          <View className="gap-3">
            {removalOutcome === 'unknown' ? (
              !remove.isPending ? <Text className={detail}>Could not confirm whether this receipt was removed. Check its status before trying again.</Text> : null
            ) : (
              <>
                <Text className={title}>{removalOutcome === 'processing' ? 'Receipt removal is pending.' : `Remove ${receiptLabel(panel.receipt)}?`}</Text>
                <Text className={detail}>{removalOutcome === 'present' ? 'This receipt is still in the refreshed list. You can try again.'
                  : 'Mintea removes the attachment and its description from this transaction. Copies you downloaded or shared can remain.'}</Text>
              </>
            )}
            <View className="flex-row flex-wrap gap-2">
              <ReceiptEntryControl>
                <Button label={remove.isPending && !remove.variables?.checkOnly ? 'Remove receipt'
                  : removalOutcome === 'unknown' ? 'Check removal status'
                    : removalOutcome === 'processing' ? 'Finish removal' : 'Remove receipt'}
                  variant={removalOutcome === 'unknown' ? 'secondary' : 'danger'} loading={remove.isPending} disabled={busy}
                  onPress={() => {
                    if (busy || !readOnline()) return;
                    clearActionErrors();
                    remove.mutate({ review: panel, checkOnly: removalOutcome === 'unknown' });
                  }} />
              </ReceiptEntryControl>
              <Button label="Cancel" variant="ghost" disabled={busy} onPress={() => { clearActionErrors(); setPanel(null); }} />
            </View>
          </View>
        ) : adding ? (
          <View className="gap-3">
            {picked ? (
              <>
                <View className="gap-1 rounded-xl bg-ink-50 p-3 dark:bg-ink-800">
                  <Text className={title} numberOfLines={2}>{picked.name || receiptFileTypes[picked.contentType].label}</Text>
                  <Text className={detail}>{receiptFileTypes[picked.contentType].label} · {kb(picked.file instanceof ArrayBuffer ? picked.file.byteLength : picked.file.size)}</Text>
                </View>
                {canReadSelectedFile ? (
                  <View className="gap-2">
                    <Text className={detail}>{paused
                      ? 'You can still read item prices on this device and review them without attaching the file.'
                      : 'Reading prices is optional. Mintea reads the picture offline and shows you the results to review. To upload the file, choose Save receipt.'}</Text>
                    <ReceiptEntryControl>
                      <Button label="Read item prices on this device" variant="secondary" disabled={busy} loading={scanning}
                        onPress={() => { void readImage(selectedImage); }} />
                    </ReceiptEntryControl>
                  </View>
                ) : null}
                {paused && canEnterReceiptItems ? <Text className={detail}>
                  You can also close Receipts and choose Calculate from receipt under Actions to enter prices by hand.
                </Text> : null}
                {selectedImage ? scanCategoryNotice : null}
                {verifyReceiptAccess ? <ErrorNotice message="Could not verify receipt access." onRetry={() => { void receipts.refetch(); }} /> : null}
                <ReceiptEntryControl first={!canReadSelectedFile && !verifyReceiptAccess}>
                  <Button label="Choose another file" variant="ghost" disabled={busy}
                    onPress={() => { clearActionErrors(); setPicked(null); }} />
                </ReceiptEntryControl>
                {picked.thumbnail ? <Image {...previewAccessibility} accessibilityLabel="Selected receipt preview" source={{ uri: picked.thumbnail }}
                  resizeMode="contain" style={{ height: 172, width: '100%' }} /> : null}
              </>
            ) : (
              <>
                <Text className={detail}>JPEG, PNG, or PDF, up to 5 MB per file.</Text>
                {canCaptureReceipt ? <Button label="Take a photo" disabled={busy} onPress={() => { void choose('camera'); }} /> : null}
                {Platform.OS !== 'web' && canCaptureReceipt && cameraBlock && cameraScopeMatches(cameraBlock) ? (
                  <Button label="Open device settings" variant="secondary" disabled={busy} onPress={() => { void openCameraSettings(); }} />
                ) : null}
                {Platform.OS !== 'web' ? <Button label="Choose a photo" variant="secondary" disabled={busy} onPress={() => { void choose('photos'); }} /> : null}
                <Button ref={filePicker} label="Choose a file" variant="secondary" disabled={busy} onPress={() => { void choose(); }} />
              </>
            )}
            {!scanning ? <Button label={paused ? 'Back to receipts' : 'Cancel'} variant="ghost" disabled={busy} onPress={() => {
              if (picked) setDiscard('receipt');
              else { clearActionErrors(); setAdding(false); }
            }} /> : null}
          </View>
        ) : (
          <View className="gap-3">
            <Text className={detail}>Receipts are private to the account owner. Saved or shared copies are outside Mintea.</Text>
            {!receiptUploadsEnabled ? <Text className={detail}>Adding new receipt attachments is paused.</Text> : null}
            {!receiptUploadsEnabled && canEnterReceiptItems ? <Text className={detail}>
              To enter prices by hand, close Receipts and choose Calculate from receipt under Actions.
            </Text> : null}
            {items.length ? items.map((receipt, index) => {
              const identifier = `receipt ${index + 1} of ${items.length}, ${receiptLabel(receipt)}`;
              const removeLabel = receipt.state === 'available' ? 'Remove' : 'Finish removal';
              return (
                <View key={receipt.id} className="gap-2 rounded-xl border border-ink-200 p-3 dark:border-ink-700">
                  <View className="flex-row items-start gap-3">
                    <Ionicons aria-hidden accessible={false} name={receipt.content_type === 'application/pdf' ? 'document-text-outline' : 'image-outline'} size={22} color={colors.textMuted} />
                    <View className="min-w-0 flex-1 gap-1">
                      <Text className={title}>{receiptLabel(receipt)}</Text>
                      {receipt.state === 'available' ? (
                        <Text className={detail}>{receiptFileTypes[receipt.content_type].label} · {kb(receipt.size_bytes)} · {new Date(receipt.created_at).toLocaleDateString()}</Text>
                      ) : <Text className={detail}>{receipt.state === 'uploading' ? 'Upload unfinished' : 'Removal pending'}</Text>}
                    </View>
                  </View>
                  <View className="flex-row flex-wrap gap-2">
                    {receipt.state === 'available' ? <>
                      <ReceiptEntryControl first={index === 0}>
                        <Button label="Open" accessibilityLabel={`Open ${identifier}`} variant="secondary" disabled={busy} loading={open.isPending && open.variables?.id === receipt.id}
                          onPress={() => { clearActionErrors(); open.mutate(receipt); }} />
                      </ReceiptEntryControl>
                      <Button label="Edit description" accessibilityLabel={`Edit description for ${identifier}`} variant="ghost" disabled={busy} onPress={() => {
                        clearActionErrors(); setPanel({ kind: 'description', receipt, description: receipt.description ?? '' });
                      }} />
                    </> : null}
                    <ReceiptEntryControl first={index === 0 && receipt.state !== 'available'}>
                      <Button label={removeLabel} accessibilityLabel={`${receipt.state === 'available' ? 'Remove' : 'Finish removal of'} ${identifier}`} variant="ghost" disabled={busy}
                        onPress={() => { clearActionErrors(); setPanel({ kind: 'remove', receipt }); }} />
                    </ReceiptEntryControl>
                  </View>
                </View>
              );
            }) : <Text className={detail}>No receipts attached.</Text>}
          </View>
        )}
      {status}
    </ReceiptDialogContent>
  );

  const dialog = (
    <LedgerActionDialog key="private-receipts" form title={dialogTitle} titleRef={heading} onClose={requestClose} dismissOnBackdrop={!adding && !discard}>
      {discard ? (
        <ReceiptDialogContent>
          <Text className={detail}>{discard === 'review'
            ? !unsavedScanFile ? 'Your reviewed prices will be cleared. You can read the saved receipt again.'
              : 'Your reviewed prices will be cleared. You can still save the receipt or read its prices again.'
            : 'The selected file will be cleared from this form.'}</Text>
          <ReceiptEntryControl>
            <Button label={discard === 'review' ? 'Keep reviewing' : 'Keep receipt'} variant="secondary" onPress={() => setDiscard(null)} />
          </ReceiptEntryControl>
          <Button label={discard === 'review' ? 'Discard review' : 'Discard selection'} variant="danger" onPress={confirmDiscard} />
        </ReceiptDialogContent>
      ) : null}
      <Activity mode={discard ? 'hidden' : 'visible'}>
        {content}
        <Text role="status" accessibilityLiveRegion="polite" aria-live="polite" aria-atomic={true} className="sr-only">{preparation}</Text>
      </Activity>
    </LedgerActionDialog>
  );

  // Android's Modal inherits FLAG_SECURE when its window is created. Keep the
  // status dialog separate so it cannot be reused to present the private body.
  return (
    <ProtectOlderAndroid fallback={(retry) => (
      <LedgerActionDialog key="protect-receipts" form title="Receipts" onClose={requestClose}>
        <ReceiptDialogContent>
          {retry ? <ErrorNotice message="Could not protect receipts on this device." onRetry={retry} /> :
            <Text accessibilityLiveRegion="polite" className={detail}>Protecting receipts…</Text>}
        </ReceiptDialogContent>
      </LedgerActionDialog>
    )}>
      {dialog}
    </ProtectOlderAndroid>
  );
}
