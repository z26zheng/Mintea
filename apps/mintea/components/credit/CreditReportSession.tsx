import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { formatFullDate } from '@mintea/core';
import { useAuth } from '../../lib/auth';
import { saveReceiptFile } from '../../lib/receiptFile';
import { Button, Card, DecorativeIcon, Field } from '../ui';
import { CreditOptions, detail, emphasis, OfficialLink, ring, Section } from './CreditParts';

type Source = 'TransUnion' | 'Equifax';
type Status = {
  phase: 'off' | 'busy' | 'verification' | 'verified' | 'requested' | 'available' | 'close';
  mode: 'simulator' | 'spinwheel-sandbox' | null;
  bureau?: Source; id?: string; expiresAt?: string; challengeUntil?: string; nextPull?: string;
};
type Report = {
  bureau: Source; model: 'VANTAGE_SCORE_4_0'; score: number | null; asOf: string | null; reportedOn: string;
  inquiries: number | null; bankruptcies: number | null; secured: number | null; unsecured: number | null; factors: string[];
};
type Action = 'status' | 'connect' | 'verify' | 'pull' | 'read' | 'pdf' | 'revoke';
const sources = [{ id: 'TransUnion', name: 'TransUnion' }, { id: 'Equifax', name: 'Equifax' }] as const;
const disclosure = '2026-12-22';

function Summary({ report }: { report: Report }) {
  return (
    <View className="gap-3 rounded-2xl bg-ink-50 p-4 dark:bg-ink-800">
      <Text accessibilityRole="header" aria-level={3} className={emphasis}>{report.bureau} · Test report</Text>
      <Text className={detail}>Report dated {formatFullDate(report.reportedOn)}</Text>
      {report.score && report.asOf ? <View className="gap-0.5">
        <Text className="text-[42px] font-semibold tracking-tight text-ink-900 tabular-nums dark:text-ink-50">{report.score}</Text>
        <Text className={detail}>VantageScore 4.0 · {formatFullDate(report.asOf)}</Text>
      </View> : <Text className={detail}>This report has no score.</Text>}
      {report.factors.map((factor, index) => <Text key={index} className={detail}>• {factor}</Text>)}
      {[['Secured debts', report.secured], ['Unsecured debts', report.unsecured],
        ['Inquiries', report.inquiries], ['Bankruptcies', report.bankruptcies]].map(([label, value]) => (
        <View key={label} className="flex-row flex-wrap justify-between gap-2">
          <Text className={detail}>{label}</Text><Text className={emphasis}>{value ?? 'Unavailable'}</Text>
        </View>
      ))}
      <Text className={detail}>This fictional score stays separate from your personal history.</Text>
    </View>
  );
}

export function CreditReportSession({ viewer }: { viewer: string }) {
  const { client } = useAuth();
  const [status, setStatus] = useState<Status | null>(null);
  const [busy, setBusy] = useState<Action | null>(null);
  const [consent, setConsent] = useState(false);
  const [source, setSource] = useState<Source | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [report, setReport] = useState<Report | null>(null);
  const [now, setNow] = useState(Date.now);
  const inFlight = useRef<AbortController | null>(null);
  const mounted = useRef(false);

  const read = useCallback(async (signal: AbortSignal) => {
    const response = await client.functions.invoke<{ status: Status }>('credit-report', {
      body: { viewer, action: 'status' }, signal,
    });
    if (response.error || !response.data?.status) throw new Error('Unavailable');
    return response.data.status;
  }, [client, viewer]);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; inFlight.current?.abort(); };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    read(controller.signal).then(result => {
      if (!controller.signal.aborted) setStatus(result);
    }).catch(() => {
      if (!controller.signal.aborted) setError('Report session status is unavailable.');
    });
    return () => controller.abort();
  }, [read]);

  useEffect(() => {
    if (!status?.id && !status?.nextPull) return;
    const timer = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(timer);
  }, [status]);
  const expired = !!status?.id && (!status.expiresAt || !(Date.parse(status.expiresAt) > now) ||
    (status.phase === 'verification' && !(Date.parse(status.challengeUntil ?? '') > now)));
  useEffect(() => {
    if (expired) { setReport(null); setCode(''); }
  }, [expired]);

  const perform = async (action: Action) => {
    if (inFlight.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    inFlight.current = controller;
    const current = () => mounted.current && !signal.aborted && controller === inFlight.current;
    const fresh = () => current() && Date.parse(status?.expiresAt ?? '') > Date.now();
    setBusy(action);
    setError('');
    if (action !== 'pdf') setReport(null);
    setCode('');
    setConsent(false);
    try {
      let fetched: Report | null = null;
      if (action !== 'status') {
        if (action === 'connect' && (!source || !consent)) return;
        const body = action === 'connect' ? { bureau: source, disclosure }
          : action === 'verify' ? { id: status?.id, code }
          : action === 'pull' ? { id: status?.id, bureau: status?.bureau, disclosure }
          : { id: status?.id };
        const result = await client.functions.invoke<{ report?: Report; closing?: boolean } | Blob>('credit-report', {
          body: { ...body, viewer, action }, signal,
        });
        if (result.error || !result.data) throw new Error('Session changed');
        if (!current()) return;
        if (action === 'pdf') {
          if (!(result.data instanceof Blob) || !fresh()) throw new Error('Unavailable');
          const check = await read(signal);
          if (!fresh() || check.phase !== 'available' || check.id !== status?.id) throw new Error('Unavailable');
          await saveReceiptFile('mintea-test-credit.pdf', result.data, 'application/pdf', fresh);
          return;
        }
        if (!(result.data instanceof Blob)) fetched = result.data.report ?? null;
      }
      const next = await read(signal);
      if (!current()) return;
      setNow(Date.now());
      setStatus(next);
      if (next.phase === 'available' && next.id === status?.id && fetched && fresh() &&
          fetched.bureau === next.bureau && fetched.model === 'VANTAGE_SCORE_4_0') setReport(fetched);
      if (action === 'revoke') { setExpanded(false); setSource(null); }
    } catch {
      if (!current()) return;
      setReport(null);
      setError(action === 'verify' ? 'Verification failed. Check the code and its expiry.'
        : action === 'revoke' ? 'Cleanup is unconfirmed. Refresh the session and retry if needed.'
        : action === 'connect' ? 'Couldn’t open the test session. Refresh before retrying. Up to three attempts are available per day.'
        : action === 'pdf' ? 'Couldn’t prepare this file. Reopen your report to check access.'
        : 'Couldn’t verify the test report. Refresh to check access.');
      const next = await read(signal).catch(() => null);
      if (current()) setStatus(next);
    } finally {
      if (current()) { setBusy(null); inFlight.current = null; }
    }
  };

  if (status && !status.mode) return null;
  if (!status && !error && !busy) return null;
  const sample = status?.mode === 'simulator';
  const active = status?.id && !expired;
  const waiting = !!status?.nextPull && Date.parse(status.nextPull) > now;
  return (
    <Card className="gap-3 p-4 sm:p-5">
      <Section>{sample ? 'Local report simulation' : 'Credit report testing'}</Section>
      {status ? <Text className={detail}>{sample
        ? 'Only fictional data is used. No text or report request leaves this test server.'
        : 'Spinwheel Sandbox uses a fictional credit file. It cannot check your personal credit.'}</Text> : null}
      {status?.phase === 'off' && !waiting ? (
        expanded ? (
          <>
            <CreditOptions label="Test bureau" current={source} options={sources} disabled={!!busy}
              change={value => { setSource(value); setConsent(false); }} />
            <Text className={detail}>Authorize one test report and a VantageScore 4.0 for 15 minutes. No automatic refresh. Mintea keeps your consent record and deletes the temporary link after provider cleanup.</Text>
            {!sample ? (
              <View className="gap-1.5">
                <Text className={detail}>Spinwheel will send a real verification text to the preapproved test phone. Carrier rates may apply.</Text>
                <Text className={detail}>By continuing, you agree to the Spinwheel End User Agreement. Further, you are providing “written instructions” to Spinwheel Solutions, Inc. that authorizes it to obtain your credit profile from any consumer reporting agency.</Text>
                <OfficialLink label="Spinwheel End User Agreement" url="https://spinwheel.io/legal/end-user-agreement" />
                <OfficialLink label="Consumer rights and support" url="https://spinwheel.io/consumer-support" />
              </View>
            ) : null}
            <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: consent, disabled: !!busy || !source }}
              aria-checked={consent} disabled={!!busy || !source} onPress={() => setConsent(!consent)}
              className={`min-h-12 flex-row items-center gap-2.5 rounded-xl py-2 ${ring}`}>
              <DecorativeIcon name={consent ? 'checkbox' : 'square-outline'} color={consent ? '#0D9B68' : '#738279'} size={24}/>
              <Text className={emphasis + ' min-w-0 flex-1'}>{sample ? 'I want to try a fictional report.' : 'I agree and authorize this one test request.'}</Text>
            </Pressable>
            <Button label={sample ? 'Start simulation' : 'Send verification text'} loading={busy === 'connect'} disabled={!!busy || !consent || !source}
              onPress={() => void perform('connect')} />
            <Button label="Cancel" variant="ghost" disabled={!!busy} onPress={() => { setExpanded(false); setConsent(false); }} />
          </>
        ) : <Button label="Review test access" variant="secondary" disabled={!!busy} onPress={() => setExpanded(true)} />
      ) : null}
      {status?.phase === 'off' && waiting ? <Text className={detail}>One report is available every 24 hours. Next request {new Date(status.nextPull!).toLocaleString()}.</Text> : null}
      {active && status.phase === 'verification' ? (
        <>
          <Text className={detail}>{sample ? 'Use 000000 for this local simulation.' : 'Enter the code from Spinwheel. It expires within five minutes.'}</Text>
          <Field label="Six-digit test code" value={code} onChangeText={setCode} inputMode="numeric" maxLength={6}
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
            <Summary report={report} />
            {!sample ? <>
              <Text className={detail}>A saved PDF includes the full test file. Closing this session won’t remove downloaded copies.</Text>
              <Button label="Save full test report" variant="secondary" loading={busy === 'pdf'} disabled={!!busy} onPress={() => void perform('pdf')} />
            </> : null}
          </>
        ) : <Button variant="secondary" label="Read existing test report" loading={busy === 'read'} disabled={!!busy} onPress={() => void perform('read')} />
      ) : null}
      {expired || status?.phase === 'close' ? <Text className={detail}>Report access is closed. Finish removing the provider connection.</Text> : null}
      {error ? <Text accessibilityRole="alert" className="text-sm text-negative dark:text-red-300">{error}</Text> : null}
      {status?.id ? <Button variant="secondary" label={expired || status.phase === 'close' ? 'Finish cleanup' : 'Revoke and close test access'}
        loading={busy === 'revoke'} disabled={!!busy} onPress={() => void perform('revoke')} /> : null}
      {error || status?.id || busy === 'status' ? <Button variant="ghost" label="Refresh session status" loading={busy === 'status'}
        disabled={!!busy} onPress={() => void perform('status')} /> : null}
    </Card>
  );
}
