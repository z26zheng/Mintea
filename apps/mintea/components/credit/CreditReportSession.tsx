import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AccessibilityInfo, AppState, Platform, Pressable, Text, TextInput, View } from 'react-native';
import { useNavigation } from 'expo-router';
import { formatFullDate } from '@mintea/core';
import { useAccountAccess } from '../../lib/accountAccessBoundary';
import { useAuth } from '../../lib/auth';
import {
  accessDeadline, creditOperations, progressMessage, sameReport, sameReportRequest,
  type CreditSource, type CreditStatus, type ReportProgress,
} from '../../lib/creditAccess';
import { useDeviceLock } from '../../lib/deviceLock';
import { deviceLockCoversSession } from '../../lib/deviceLockState';
import { watchBrowserFileHandoff } from '../../lib/fileHandoff';
import { saveReceiptFile } from '../../lib/receiptFile';
import { withRequestDeadline } from '../../lib/requestDeadline';
import { useTheme } from '../../lib/theme';
import { Button, Card, DecorativeIcon, Field } from '../ui';
import { CreditOptions, detail, emphasis, OfficialLink, ring, Section } from './CreditParts';

type Report = {
  bureau: CreditSource; model: 'VANTAGE_SCORE_4_0'; score: number | null; asOf: string | null; reportedOn: string;
  fileDateKind?: 'created' | 'updated';
  fileRevision?: string;
  inquiries: number | null; bankruptcies: number | null; secured: number | null; unsecured: number | null; factors: string[];
};
type Action = 'status' | 'connect' | 'verify' | 'pull' | 'read' | 'pdf' | 'revoke';
type ReviewedTest = { mode: NonNullable<CreditStatus['mode']>; bureau: CreditSource };
type PdfOutcome = 'handed-off' | 'cancelled' | 'review-required' | 'failed' | 'unverified';
const sources = [{ id: 'TransUnion', name: 'TransUnion' }, { id: 'Equifax', name: 'Equifax' }] as const;
const disclosure = '2026-12-22';
const serverPhases: readonly CreditStatus['phase'][] = ['off', 'busy', 'verification', 'verified', 'requested', 'available', 'close'];
// Spinwheel checks the profile on both sides of the PDF download within 24 seconds.
const pdfDownloadTimeoutMs = 30_000;
const pdfHandoffTimeoutMs = 12_000;
const pdfActionTimeoutMs = pdfDownloadTimeoutMs + pdfHandoffTimeoutMs + 3_000;

function Summary({ report, sample }: { report: Report; sample: boolean }) {
  const fileDateLabel = sample ? 'Sample date' : report.fileDateKind === 'created' ? 'Provider file created'
    : report.fileDateKind === 'updated' ? 'Provider file updated' : 'Provider file timestamp';
  return (
    <View className="gap-3 rounded-2xl bg-ink-50 p-4 dark:bg-ink-800">
      <Text accessibilityRole="header" aria-level={3} className={emphasis}>{report.bureau} · Test report</Text>
      <Text className={detail}>{`${fileDateLabel} ${formatFullDate(report.reportedOn)}`}</Text>
      {!sample ? <Text className={detail}>Spinwheel made this file available under your existing test request. The file may contain older credit information.</Text> : null}
      {report.score && report.asOf ? <View className="gap-0.5">
        <Text className="text-[42px] font-semibold tracking-tight text-ink-900 tabular-nums dark:text-ink-50">{report.score}</Text>
        <Text className={detail}>{`VantageScore 4.0 · Score as of ${formatFullDate(report.asOf)}`}</Text>
      </View> : <Text className={detail}>A dated VantageScore 4.0 is unavailable for this file.</Text>}
      {report.factors.map((factor, index) => <Text key={index} className={detail}>• {factor}</Text>)}
      {[['Secured debts', report.secured], ['Unsecured debts', report.unsecured],
        ['Inquiries', report.inquiries], ['Bankruptcies', report.bankruptcies]].map(([label, value]) => (
        <View key={label} className="flex-row flex-wrap justify-between gap-2">
          <Text className={detail}>{label}</Text><Text className={emphasis}>{value ?? 'Unavailable'}</Text>
        </View>
      ))}
      <Text className={detail}>This fictional report stays separate from your personal history.</Text>
    </View>
  );
}

export function CreditReportSession({ viewer, reveal }: { viewer: string; reveal: (element: Text | null) => void }) {
  const { colors } = useTheme();
  const { client, isCurrentSession } = useAuth();
  const { monitor, status: accountStatus } = useAccountAccess() ?? {};
  const device = useDeviceLock();
  const navigation = useNavigation();
  const [status, setStatus] = useState<CreditStatus | null>(null);
  const [busy, setBusy] = useState<Action | null>(null);
  const [reviewedTest, setReviewedTest] = useState<ReviewedTest | null>(null);
  const [source, setSource] = useState<CreditSource | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [report, setReport] = useState<Report | null>(null);
  const [now, setNow] = useState(Date.now);
  const [operations] = useState(creditOperations);
  const withdrawnRequest = useRef<string | null>(null);
  const checkPendingPdf = useRef<(() => boolean) | null>(null);
  const heading = useRef<Text>(null);
  const codeInput = useRef<TextInput>(null);
  const [focus, setFocus] = useState(0);
  const moveFocus = () => setFocus(count => count + 1);
  const testMode = status?.phase === 'off' ? status.mode : null;
  const consent = reviewedTest && reviewedTest.mode === testMode && reviewedTest.bureau === source ? reviewedTest : null;
  const revision = report?.fileRevision;
  const fileRevision = typeof revision === 'string' && revision.length === 67 && /^r1\.[a-f0-9]{64}$/.test(revision)
    ? revision : null;

  // No private response or verification code survives a route or visibility change.
  useLayoutEffect(() => () => operations.cancel(), [operations]);
  useLayoutEffect(() => { checkPendingPdf.current?.(); });
  useLayoutEffect(() => {
    if (!focus) return;
    const frame = requestAnimationFrame(() => {
      const target = codeInput.current ?? heading.current;
      if (!target) return;
      if (Platform.OS === 'web') {
        const node = target as unknown as HTMLElement;
        const active = document.activeElement;
        // Someone who moved away while the request ran should keep their place.
        if (document.visibilityState !== 'visible' || (active && active !== document.body &&
            active !== document.documentElement && !active.closest('[aria-disabled="true"]'))) return;
        node.focus({ preventScroll: true });
        if (document.activeElement === node) node.scrollIntoView({ block: 'start', behavior: 'instant' });
      } else {
        if (codeInput.current) codeInput.current.focus();
        AccessibilityInfo.sendAccessibilityEvent(target, 'focus');
        reveal(heading.current);
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [focus, reveal]);

  const read = useCallback(async (signal: AbortSignal) => {
    const response = await client.functions.invoke<{ status: CreditStatus }>('credit-report', {
      body: { viewer, action: 'status' }, signal,
    });
    const next = response.data?.status;
    if (response.error || !next || !serverPhases.includes(next.phase) ||
      (next.mode !== null && next.mode !== 'simulator' && next.mode !== 'spinwheel-sandbox') ||
      (next.phase === 'off' ? !!next.id : next.mode === null || typeof next.id !== 'string' || !next.id)) {
      throw new Error('Unavailable');
    }
    return next.id && next.id === withdrawnRequest.current ? { ...next, phase: 'close' as const } : next;
  }, [client, viewer]);

  const lostAccess = useCallback(() => {
    setReport(null);
    setCode('');
    setReviewedTest(null);
    setNotice('');
    // Keep the verified test context for a status retry, even if a lost
    // connection response has not given us an ID yet.
    setStatus(previous => previous?.mode
      ? { ...previous, phase: previous.phase === 'close' ? 'close' : 'unknown' }
      : null);
    setError('Couldn’t check temporary report access. Refresh the session to try again.');
  }, []);

  useEffect(() => {
    const request = operations.start();
    if (!request) return;
    const timeout = setTimeout(() => {
      if (request.current()) { request.cancel(); lostAccess(); }
    }, 12000);
    read(request.signal).then(result => {
      if (request.current()) setStatus(result);
    }).catch(() => {
      if (request.current()) lostAccess();
    }).finally(() => { clearTimeout(timeout); request.finish(); });
    return () => { clearTimeout(timeout); request.cancel(); };
  }, [read, operations, lostAccess]);

  const deadline = status?.id ? accessDeadline(status) : Date.parse(status?.nextPull ?? '');
  const expired = !!status?.id && deadline <= now;
  useEffect(() => {
    if (!Number.isFinite(deadline) || deadline <= now) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.max(1, Math.min(60000, deadline - Date.now())));
    return () => clearTimeout(timer);
  }, [deadline, now]);
  useEffect(() => {
    if (expired) { setReport(null); setCode(''); setNotice(''); }
  }, [expired]);

  // Check the grant, never request another report. Only a visible report
  // needs polling. A failed check hides it until the user reads it again.
  useEffect(() => {
    if (!report || !status || expired || busy) return;
    let request: ReturnType<typeof operations.start>;
    let timeout: ReturnType<typeof setTimeout>;
    const check = async () => {
      const next = operations.start('background');
      if (!next) return;
      request = next;
      timeout = setTimeout(() => {
        if (next.current()) { next.cancel(); lostAccess(); }
      }, 8000);
      try {
        const grant = await read(next.signal);
        if (!next.current()) return;
        if (!sameReport(status, grant, Date.now())) setReport(null);
        setStatus(grant);
        setNow(Date.now());
      } catch {
        if (next.current()) lostAccess();
      } finally {
        clearTimeout(timeout);
        next.finish();
      }
    };
    const timer = setTimeout(() => void check(), 12000);
    return () => { clearTimeout(timer); clearTimeout(timeout); request?.cancel(); };
  }, [report, status, expired, busy, operations, read, lostAccess]);

  async function downloadPdf(grant: CreditStatus, fileRevision: string, requestSignal: AbortSignal): Promise<PdfOutcome> {
    if (!monitor || !grant.id || grant.phase !== 'available' || grant.mode !== 'spinwheel-sandbox') return 'cancelled';
    const { revision } = monitor.getSnapshot();
    const resume = device?.getSnapshot().nativeResumeGeneration;
    const controller = new AbortController();
    const { signal } = controller;
    const browser = Platform.OS === 'web';
    let verifying = false;
    let verified: CreditStatus | null = null;
    const retire = () => controller.abort();
    const isCurrent = () => {
      if (signal.aborted) return false;
      const account = monitor.getSnapshot();
      const lock = device?.getSnapshot();
      const foreground = browser ? document.visibilityState === 'visible' : AppState.currentState === 'active';
      if (requestSignal.aborted || !foreground || !navigation.isFocused() || !isCurrentSession() ||
          account.status !== 'ready' || account.revision !== revision || accessDeadline(grant) <= Date.now() ||
          (verified && accessDeadline(verified) <= Date.now()) || (lock &&
            (lock.appState !== 'active' || lock.nativeResumeGeneration !== resume || deviceLockCoversSession(lock, viewer)))) retire();
      return !signal.aborted;
    };
    if (!isCurrent()) return 'cancelled';

    checkPendingPdf.current = isCurrent;
    requestSignal.addEventListener('abort', retire, { once: true });
    const stopBlur = navigation.addListener('blur', retire);
    const stopAccount = monitor.subscribe(isCurrent);
    const stopBrowser = browser ? watchBrowserFileHandoff(controller) : undefined;
    if (browser) window.addEventListener('pagehide', retire);
    const native = browser ? undefined : AppState.addEventListener('change', (state) => {
      if (state !== 'active') retire();
    });
    let watching = true;
    const stopWatching = () => {
      if (!watching) return;
      watching = false;
      if (checkPendingPdf.current === isCurrent) checkPendingPdf.current = null;
      requestSignal.removeEventListener('abort', retire);
      signal.removeEventListener('abort', stopWatching);
      stopBlur();
      stopAccount();
      stopBrowser?.();
      if (browser) window.removeEventListener('pagehide', retire);
      native?.remove();
    };
    signal.addEventListener('abort', stopWatching, { once: true });

    const downloadController = new AbortController();
    const cancelDownload = () => downloadController.abort();
    signal.addEventListener('abort', cancelDownload, { once: true });
    try {
      if (!isCurrent()) return 'cancelled';
      const { data, error } = await withRequestDeadline((downloadSignal) =>
        client.functions.invoke<Blob | { pdfState: 'review-required' }>('credit-report', {
          body: { viewer, action: 'pdf', id: grant.id, fileRevision }, signal: downloadSignal,
        }), 'Couldn’t prepare this file.', pdfDownloadTimeoutMs, downloadController);
      if (!isCurrent()) return 'cancelled';
      if (error || !data) return 'failed';
      if (!(data instanceof Blob)) return data.pdfState === 'review-required' ? 'review-required' : 'failed';
      const handedOff = await saveReceiptFile('mintea-test-credit.pdf', data, 'application/pdf', isCurrent, async (verifySignal) => {
        if (verifySignal.aborted || !isCurrent()) return;
        verifying = true;
        const latest = await read(verifySignal);
        if (verifySignal.aborted || !isCurrent()) return;
        if (!sameReport(grant, latest, Date.now())) throw new Error('Unavailable');
        verified = latest;
      }, { signal, timeoutMs: pdfHandoffTimeoutMs, onHandoff: stopWatching });
      return handedOff ? 'handed-off' : 'cancelled';
    } catch {
      if (signal.aborted) return 'cancelled';
      return verifying && !verified ? 'unverified' : 'failed';
    } finally {
      signal.removeEventListener('abort', cancelDownload);
      stopWatching();
    }
  }

  const perform = async (action: Action) => {
    if (!isCurrentSession()) return;
    const connectionReview = action === 'connect' ? consent : null;
    if (action === 'connect' && !connectionReview) return;
    if (action === 'pdf' && (!status || !fileRevision)) return;
    if (action === 'revoke' && !status?.id) return;
    const request = operations.start(action === 'revoke' ? 'withdraw' : 'action');
    if (!request) return;
    const { signal } = request;
    const current = () => request.current() && isCurrentSession();
    let removalConfirmed = false;
    const confirmRemoval = (next: CreditStatus) => {
      if (action !== 'revoke' && !(action === 'status' && status?.phase === 'close' && status.id)) return false;
      setExpanded(false);
      setSource(null);
      if (!removalConfirmed && next.phase !== 'off') return false;
      setNotice(next.id && next.id !== status?.id
        ? 'The previous test connection was removed.'
        : 'Report access revoked and the temporary connection removed.');
      return true;
    };
    const timeout = setTimeout(() => {
      if (!current()) return;
      request.cancel();
      lostAccess();
      setBusy(null);
      moveFocus();
    }, action === 'pdf' ? pdfActionTimeoutMs : 35_000);
    setBusy(action);
    setError('');
    setNotice('');
    setReport(null);
    setCode('');
    setReviewedTest(null);
    try {
      let fetched = action === 'status' ? report : null;
      let progress: ReportProgress | undefined;
      let pdfOutcome: PdfOutcome | undefined;
      if (action === 'pdf') {
        if (!status || !fileRevision) return;
        pdfOutcome = await downloadPdf(status, fileRevision, signal);
        if (pdfOutcome === 'cancelled' || !current()) return;
        if (pdfOutcome === 'handed-off' || pdfOutcome === 'failed') fetched = report;
      } else if (action !== 'status') {
        const body = connectionReview ? { bureau: connectionReview.bureau, disclosure, reviewedMode: connectionReview.mode }
          : action === 'verify' ? { id: status?.id, code }
          : action === 'pull' ? { id: status?.id, bureau: status?.bureau, disclosure }
          : { id: status?.id };
        const result = await client.functions.invoke<{
          report?: Report; reportState?: ReportProgress; closing?: boolean; done?: boolean;
        }>('credit-report', {
          body: { ...body, viewer, action }, signal,
        });
        if (result.error || !result.data) throw new Error('Session changed');
        if (!current()) return;
        // The server records withdrawal before returning a pending cleanup
        // result. Retain that state until a status check confirms removal.
        if (action === 'revoke' && status?.id && (result.data.closing === true || result.data.done === true)) {
          withdrawnRequest.current = status.id;
          setStatus({ ...status, phase: 'close' });
          setNow(Date.now());
          if (result.data.closing === true) return;
          removalConfirmed = true;
        }
        fetched = result.data.report ?? null;
        progress = result.data.reportState;
      }
      const next = await read(signal);
      if (!current()) return;
      const checkedAt = Date.now();
      setNow(checkedAt);
      setStatus(next);
      const available = sameReport(status, next, checkedAt);
      const reviewed = fetched && available && fetched.bureau === next.bureau && fetched.model === 'VANTAGE_SCORE_4_0';
      if (reviewed) setReport(fetched);
      if (pdfOutcome === 'review-required' && available) {
        setError('This test file must be reviewed again. Read the existing test report before saving a PDF.');
      } else if (pdfOutcome === 'failed' || pdfOutcome === 'unverified') {
        setError(reviewed
          ? 'Couldn’t prepare this file. You can try saving the PDF again.'
          : 'Couldn’t prepare this file. Reopen your report to check access.');
      }
      // An authoritative pending or unavailable observation can retire the
      // saved view. Keep the message scoped to this report request.
      if (progress && sameReportRequest(status, next, checkedAt)) setNotice(progressMessage(progress));
      confirmRemoval(next);
    } catch {
      if (!current()) return;
      if (action === 'status' && !status) { lostAccess(); return; }
      const next = await read(signal).catch(() => null);
      if (!current()) return;
      if (!next) { lostAccess(); return; }
      const checkedAt = Date.now();
      setStatus(next);
      setNow(checkedAt);
      if (confirmRemoval(next)) return;
      if (action === 'revoke' && next.phase === 'close') return;
      if ((action === 'pull' || action === 'read') && sameReportRequest(status, next, checkedAt)) {
        if (action === 'pull') setNotice('Your test report was already requested. Read the existing test report to check its result.');
        else setError('Couldn’t read this test report. Try reading the existing test report again.');
        return;
      }
      if (connectionReview && next.mode !== connectionReview.mode) {
        setExpanded(false);
        setSource(null);
        setError('Test access changed. Review the current test before continuing.');
        return;
      }
      setError(action === 'verify' ? 'Verification failed. Check the code and its expiry.'
        : action === 'revoke' ? 'Cleanup is unconfirmed. Refresh the session and retry if needed.'
        : action === 'connect' ? 'Couldn’t open the test session. Refresh before retrying. Up to three attempts are available per day.'
        : action === 'pdf' ? 'Couldn’t prepare this file. Reopen your report to check access.'
        : 'Couldn’t verify the test report. Refresh to check access.');
    } finally {
      clearTimeout(timeout);
      if (request.current()) {
        request.finish();
        if (isCurrentSession()) { setBusy(null); moveFocus(); }
      }
    }
  };

  if (!status?.mode && !notice) {
    if (!error && busy !== 'status') return null;
    return (
      <View className="items-start gap-2">
        {error ? <Text accessibilityRole="alert" className={detail}>Optional test reports are unavailable right now.</Text> : null}
        <Button variant="ghost" label="Retry test report access" loading={busy === 'status'}
          disabled={!!busy} onPress={() => void perform('status')} />
      </View>
    );
  }
  const sample = status?.mode === 'simulator';
  const active = status?.id && !expired;
  const waiting = !!status?.nextPull && Date.parse(status.nextPull) > now;
  return (
    <Card className="gap-3 p-4 sm:p-5">
      <Section ref={heading}>{sample ? 'Local report simulation' : 'Credit report testing'}</Section>
      {status?.mode ? <Text className={detail}>{sample
        ? 'Only fictional data is used. No text or report request leaves this test server.'
        : 'Spinwheel Sandbox uses a fictional credit file. It cannot check your personal credit.'}</Text> : null}
      {status?.mode && status.phase === 'off' && !waiting ? (
        expanded ? (
          <>
            <CreditOptions label="Test bureau" current={source} options={sources} disabled={!!busy}
              change={value => { setSource(value); setReviewedTest(null); }} />
            <Text className={detail}>Authorize one fictional report from the selected bureau for up to 15 minutes. The report may include a VantageScore 4.0. You request it yourself. Once the temporary connection is removed, the consent receipt is eligible for removal after 30 days.</Text>
            {!sample ? (
              <View className="gap-1.5">
                <Text className={detail}>Mintea requests only the selected fictional bureau file in this test. Spinwheel will send a real verification text to the preapproved test phone. Carrier rates may apply.</Text>
                <Text accessibilityRole="header" aria-level={3} className={emphasis}>Spinwheel’s standard authorization</Text>
                <Text className={detail}>By continuing, you agree to the Spinwheel End User Agreement. Further, you are providing “written instructions” to Spinwheel Solutions, Inc. that authorizes it to obtain your credit profile from any consumer reporting agency.</Text>
                <OfficialLink label="Spinwheel End User Agreement" url="https://spinwheel.io/legal/end-user-agreement" />
                <OfficialLink label="Consumer rights and support" url="https://spinwheel.io/consumer-support" />
              </View>
            ) : null}
            <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: !!consent, disabled: !!busy || !source }}
              aria-checked={!!consent} disabled={!!busy || !source}
              onPress={() => setReviewedTest(!consent && testMode && source ? { mode: testMode, bureau: source } : null)}
              className={`min-h-12 flex-row items-center gap-2.5 rounded-xl py-2 ${ring}`}>
              <DecorativeIcon name={consent ? 'checkbox' : 'square-outline'} color={consent ? colors.accent : colors.textMuted} size={24}/>
              <Text className={emphasis + ' min-w-0 flex-1'}>{sample ? 'I want to try a fictional report.' : 'I agree and authorize this one test request.'}</Text>
            </Pressable>
            <Button label={sample ? 'Start simulation' : 'Send verification text'} loading={busy === 'connect'} disabled={!!busy || !consent || !source}
              onPress={() => void perform('connect')} />
            <Button label="Cancel" variant="ghost" disabled={!!busy} onPress={() => { setExpanded(false); setReviewedTest(null); setSource(null); moveFocus(); }} />
          </>
        ) : <Button label="Review test access" variant="secondary" disabled={!!busy} onPress={() => { setExpanded(true); setNotice(''); moveFocus(); }} />
      ) : null}
      {status?.mode && status.phase === 'off' && waiting ? <Text className={detail}>Test requests are limited to one every 24 hours. You can try again {new Date(status.nextPull!).toLocaleString()}.</Text> : null}
      {active && status.phase === 'verification' ? (
        <>
          <Text className={detail}>{sample ? 'Use 000000 for this local simulation.' : 'Enter the code from Spinwheel. It expires within five minutes.'}</Text>
          <Field ref={codeInput} label="Six-digit test code" value={code} onChangeText={setCode} inputMode="numeric" maxLength={6}
            autoComplete="one-time-code" secureTextEntry editable={!busy} />
          <Button label="Verify code" loading={busy === 'verify'} disabled={!!busy || !/^\d{6}$/.test(code)}
            onPress={() => void perform('verify')} />
        </>
      ) : null}
      {active && status.phase === 'verified' ? (
        <Button label={'Request one ' + status.bureau + ' test report'} loading={busy === 'pull'} disabled={!!busy} onPress={() => void perform('pull')} />
      ) : null}
      {active && status.phase === 'busy' ? <Text className={detail}>A request is in progress. Refresh to check its status.</Text> : null}
      {active && (status.phase === 'requested' || status.phase === 'available') ? (
        report ? (
          <>
            <Summary report={report} sample={sample} />
            {!sample && fileRevision ? <>
              <Text className={detail}>Spinwheel supplies the latest PDF for this test user. Check the bureau and date in the file. Any saved copy remains after this session closes.</Text>
              <Button label="Save available test PDF" variant="secondary" loading={busy === 'pdf'}
                disabled={!!busy || accountStatus !== 'ready'} onPress={() => void perform('pdf')} />
            </> : !sample ? <Text className={detail}>PDF download is unavailable for this test report.</Text> : null}
            {!sample && (!fileRevision || error) ? (
              <Button variant="secondary" label="Read existing test report" disabled={!!busy} onPress={() => void perform('read')} />
            ) : null}
          </>
        ) : <Button variant="secondary" label="Read existing test report" loading={busy === 'read'} disabled={!!busy} onPress={() => void perform('read')} />
      ) : null}
      {notice ? <Text role="status" accessibilityLiveRegion="polite" className={detail}>{notice}</Text> : null}
      {expired || status?.phase === 'close' ? (
        <Text role="status" accessibilityLiveRegion="polite" className={detail}>
          Report access is unavailable. Provider cleanup is still pending. Cleanup must finish before you can delete your account.
          Check the session status, retry cleanup, or contact support if it stays pending.
        </Text>
      ) : null}
      {error ? <Text accessibilityRole="alert" className="text-sm text-negative dark:text-red-300">{error}</Text> : null}
      {status?.id ? <Button variant="secondary" label={expired || status.phase === 'close' ? 'Finish cleanup' : 'Revoke and close test access'}
        loading={busy === 'revoke'} disabled={busy === 'revoke'} onPress={() => void perform('revoke')} /> : null}
      {error || status?.id || busy === 'status' ? <Button variant="ghost" label="Refresh session status" loading={busy === 'status'}
        disabled={!!busy} onPress={() => void perform('status')} /> : null}
    </Card>
  );
}
