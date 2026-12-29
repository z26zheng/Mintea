import { randomUUID } from 'expo-crypto';
import { useQuery } from '@tanstack/react-query';
import { useLayoutEffect, useRef, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import {
  AssistedBillSubmissionRejected, assistedBillOptions, assistedBillRequestDetail, submitAssistedBill,
  type AssistedBillProvider, type AssistedBillTarget,
} from '@mintea/core';

import { useAuth } from '../lib/auth';
import { withQueryDeadline, withRequestDeadline } from '../lib/requestDeadline';
import { useTheme } from '../lib/theme';
import { BillPrivateRequest } from './BillPrivateRequest';
import { BillProviderDirectory } from './BillProviderDirectory';
import { BudgetDialog } from './budget/BudgetDialog';
import { Button, DecorativeIcon, ErrorNotice, Field, Loading } from './ui';

const detail = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const heading = 'text-base font-semibold text-ink-900 dark:text-ink-50';
const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500';
const unavailable = 'Could not verify concierge availability.';
const intakeClosed = 'New concierge requests are unavailable for this bill.';
const unconfirmed = 'Could not confirm whether your request was sent. Check its status before trying again.';
const checkFailed = 'Could not verify this request. Check again before trying to send it.';
const changed = 'This provider or schedule changed. Review the latest options before continuing.';

type Submission = { caseId: string; providers: [AssistedBillProvider, ...AssistedBillProvider[]] };
type Intake = { id: number; attempts: Map<string, Submission> };
type Scope = { intake: Intake; key: string };
type Action = 'send' | 'check' | 'retry' | 'replace-provider';
type Request = Scope & { action: Action; controller: AbortController };
type Review = Scope & { provider: AssistedBillProvider | null; returnId: string | null; consent: boolean };
type Notice = Scope & { message: string; canRetry?: boolean };
type ViewState = Scope & {
  ready: boolean; canSend: boolean; canRetry: boolean; provider: AssistedBillProvider | null | undefined;
  isCurrentSession: () => boolean; history: (id?: string) => void;
};

// An interrupted submission survives closing the dialog in this login.
// Keep its ID and submitted providers in memory, scoped to the exact bill review.
const intakes = new WeakMap<object, Intake>();
let nextIntakeId = 0;

function intakeFor(sessionScope: object) {
  let intake = intakes.get(sessionScope);
  if (!intake) {
    intake = { id: ++nextIntakeId, attempts: new Map() };
    intakes.set(sessionScope, intake);
  }
  return intake;
}

function sameProvider(provider: AssistedBillProvider | null | undefined, reviewed: AssistedBillProvider) {
  return provider?.id === reviewed.id && provider.name === reviewed.name && provider.market === reviewed.market &&
    provider.url === reviewed.url && provider.channel === reviewed.channel && provider.scope_version === reviewed.scope_version;
}

export function AssistedBillIntake({ target, name, currency, current, close, history, visible = true, backLabel }: {
  target: AssistedBillTarget;
  name: string;
  currency: string;
  current: boolean;
  visible?: boolean;
  backLabel?: string | undefined;
  close: () => void;
  history: (id?: string) => void;
}) {
  const { client, session, sessionScope, queryViewer, mfaStatus, isCurrentSession } = useAuth();
  const { colors } = useTheme();
  const intake = intakeFor(sessionScope);
  const key = JSON.stringify([queryViewer, target.billId, target.revision, target.kind, currency]);
  const ready = visible && mfaStatus === 'ready' && Boolean(session && queryViewer && session.user.id === queryViewer) && isCurrentSession();
  const options = useQuery({
    queryKey: ['assisted-bill-options', queryViewer, target.billId, target.revision, target.kind, intake.id],
    queryFn: ({ signal }) => withQueryDeadline(signal, async (read) => {
      if (!isCurrentSession()) throw new Error(unavailable);
      const result = await assistedBillOptions(client, target, read);
      if (!isCurrentSession()) throw new Error(unavailable);
      return result;
    }, unavailable),
    enabled: ready,
    refetchOnWindowFocus: 'always',
    gcTime: 0,
    retry: false,
  });
  const [review, setReview] = useState<Review>();
  const [search, setSearch] = useState('');
  const [work, setWork] = useState<Request>();
  const [notice, setNotice] = useState<Notice>();
  const providerTrigger = useRef<View>(null);
  const active = useRef<ViewState | null>(null);
  const pending = useRef<Request | null>(null);

  const selection = ready && review?.intake === intake && review.key === key ? review : undefined;
  const selected = selection?.provider;
  const consent = selection?.consent ?? false;
  const returnProvider = selection?.returnId;
  const feedback = ready && notice?.intake === intake && notice.key === key ? notice : undefined;
  const working = ready && work?.intake === intake && work.key === key && work === pending.current ? work.action : undefined;
  const submission = ready ? intake.attempts.get(key) : undefined;
  const cancellation = target.kind === 'cancel';
  const list = ready && !options.isPlaceholderData ? options.data?.providers ?? [] : [];
  const openRequestId = ready && !options.isPlaceholderData ? options.data?.openRequestId : null;
  const reviewingConsent = Boolean(selected && !openRequestId);
  const providerStillCurrent = Boolean(selected && list.some((provider) => sameProvider(provider, selected)));
  const checkingOptions = options.isFetching || options.isPending || options.isPlaceholderData;
  const optionsUnavailable = options.isError || options.isPaused;
  const optionsVerified = options.isSuccess && !checkingOptions && !optionsUnavailable;
  const noProviders = optionsVerified && !openRequestId && !list.length;
  const canConsent = current && providerStillCurrent && optionsVerified && !working;
  const canSend = ready && current && consent && reviewingConsent && providerStillCurrent && optionsVerified;
  const canRetry = Boolean(feedback?.canRetry);
  const submittedProvider = submission?.providers[0];
  const canReplaceProvider = canRetry && Boolean(submittedProvider &&
    !list.some((provider) => sameProvider(provider, submittedProvider)));
  const matching = list.filter((provider) => `${provider.name} ${provider.market}`.toLowerCase().includes(search.trim().toLowerCase()));
  const selfService = (
    <View className="items-start gap-2">
      <Text accessibilityRole="header" aria-level={3} className={heading}>Contact your provider directly</Text>
      <Text className={detail}>{cancellation
        ? 'Open the subscription in the provider or app store account that bills you. Check the notice deadline, any final charges, and the effective date.'
        : 'Open your provider’s official app or website. Find billing or retention support and ask for a written quote for the same service.'}</Text>
      <BillProviderDirectory kind={target.kind} />
      <BillPrivateRequest kind={target.kind} />
    </View>
  );

  useLayoutEffect(() => {
    active.current = { intake, key, ready, canSend, canRetry, provider: selected, isCurrentSession, history };
    return () => { active.current = null; };
  }, [intake, key, ready, canSend, canRetry, selected, isCurrentSession, history]);

  useLayoutEffect(() => {
    setReview(undefined);
    setNotice(undefined);
    setWork(undefined);
    setSearch('');
    return () => {
      pending.current?.controller.abort();
      pending.current = null;
    };
  }, [intake, key, ready]);

  function currentView() {
    const view = active.current;
    return view?.intake === intake && view.key === key && view.ready && view.isCurrentSession() ? view : null;
  }

  function stopWaiting() {
    const request = pending.current;
    pending.current = null;
    request?.controller.abort();
    setWork(undefined);
  }

  function showHistory(id?: string) {
    const view = currentView();
    if (!view) return;
    stopWaiting();
    view.history(id);
  }

  function closeIntake() {
    if (active.current?.intake !== intake || active.current.key !== key) return;
    stopWaiting();
    close();
  }

  async function run(action: Action) {
    const view = currentView();
    if (!view || pending.current) return;
    const previous = intake.attempts.get(key);
    if (action === 'send' ? previous : !previous) return;
    if (action !== 'check') {
      if (!canSend || !view.canSend || !selected || !sameProvider(view.provider, selected)) return;
      if (previous && !view.canRetry) return;
      if (action === 'retry' && !sameProvider(previous?.providers[0], selected)) return;
      if (action === 'replace-provider' && !canReplaceProvider) return;
    }
    const caseId = previous?.caseId ?? randomUUID();
    const request = { intake, key, action, controller: new AbortController() };
    const requestView = () => pending.current === request ? currentView() : null;
    pending.current = request;
    setWork(request);
    setNotice(undefined);
    let writing = false;
    try {
      const result = await withRequestDeadline(async (signal) => {
        if (previous) {
          const saved = await assistedBillRequestDetail(client, caseId, signal);
          if (saved !== null) {
            if (saved.id !== caseId || (saved.bill_id !== target.billId && saved.bill_id !== null) ||
              saved.kind !== target.kind || saved.currency !== currency ||
              !previous.providers.some((provider) => sameProvider(saved.provider, provider))) {
              throw new Error(checkFailed);
            }
            return { status: 'found', id: saved.id } as const;
          }
        }
        if (action === 'check') return { status: 'absent' } as const;
        if (!selected || signal.aborted || !requestView()?.canSend) return { status: 'changed' } as const;
        if (previous) {
          const latest = await assistedBillOptions(client, target, signal);
          if (latest.openRequestId || !latest.providers.some((provider) => sameProvider(provider, selected)) ||
            (action === 'replace-provider' && latest.providers.some((provider) => sameProvider(provider, previous.providers[0])))) {
            return { status: 'changed' } as const;
          }
        }
        if (signal.aborted || !requestView()?.canSend) return { status: 'changed' } as const;
        // Keep the same ID even after a new consent review. The first write
        // that commits owns the ID, and its exact provider can be recovered.
        const dispatched = intake.attempts.get(key)?.providers ?? [];
        intake.attempts.set(key, {
          caseId, providers: [selected, ...dispatched.filter((provider) => !sameProvider(provider, selected))],
        });
        writing = true;
        const id = await submitAssistedBill(client, target, selected, caseId, signal);
        if (id !== caseId) throw new Error(unconfirmed);
        return { status: 'found', id } as const;
      }, action === 'send' ? unconfirmed : checkFailed, undefined, request.controller);
      const activeView = requestView();
      if (!activeView) return;
      if (result.status === 'found') {
        if (writing && !activeView.canSend) return;
        intake.attempts.delete(key);
        activeView.history(result.id);
      } else if (result.status === 'absent') {
        setNotice({ intake, key, canRetry: true, message: 'No request confirmation appeared.' });
        void options.refetch();
      } else {
        setNotice({ intake, key, message: changed });
        void options.refetch();
      }
    } catch (failure) {
      if (!requestView()) return;
      if (action === 'send' && failure instanceof AssistedBillSubmissionRejected) {
        intake.attempts.delete(key);
        void options.refetch();
      }
      const message = failure instanceof AssistedBillSubmissionRejected ? failure.message : writing ? unconfirmed : checkFailed;
      setNotice({ intake, key, message });
    } finally {
      if (pending.current === request) {
        pending.current = null;
        setWork(undefined);
      }
    }
  }

  function choose(provider: AssistedBillProvider | null) {
    const view = currentView();
    const latestProvider = intake.attempts.get(key)?.providers[0];
    if (!view || pending.current || (provider && latestProvider && !sameProvider(provider, latestProvider) &&
      !(canReplaceProvider && view.canRetry))) return;
    setReview({ intake, key, provider, returnId: provider?.id ?? selected?.id ?? null, consent: false });
    if (!submission) setNotice(undefined);
  }

  return (
    <BudgetDialog title={reviewingConsent ? 'Authorize concierge help' : 'Bill help and requests'}
      subtitle={name} close={closeIntake} visible={ready} focusKey={reviewingConsent ? 'authorization' : 'options'} avoidAndroidKeyboard
      focusTarget={!reviewingConsent && returnProvider ? providerTrigger : undefined}>
      {submission && working !== 'send' ? (
        <View className="gap-2">
          {working ? <Loading label={working === 'check' ? 'Checking your private request…' : 'Verifying and retrying your request…'} /> :
            feedback?.canRetry ? (
              <Text accessibilityLiveRegion="polite" aria-live="polite" className={detail}>
                {feedback.message} {!optionsVerified ? 'Check concierge availability before retrying.' : canReplaceProvider ? (list.length ? 'Review an available provider to continue.' :
                  'Use the provider guide while concierge help is unavailable.') : reviewingConsent ?
                  'You can check again or retry the same request.' : 'Review the same provider to retry.'}
              </Text>
            ) : <ErrorNotice message={feedback?.message ?? unconfirmed} />}
          <View className="flex-row flex-wrap gap-2">
            <Button label="Check request status" variant="secondary" disabled={Boolean(working)} onPress={() => void run('check')} />
            <Button label="View my bill requests" variant="ghost" onPress={() => showHistory()} />
          </View>
        </View>
      ) : feedback ? <ErrorNotice message={feedback.message} /> : null}
      {reviewingConsent && selected && selection ? (
        <>
          <View className="gap-2">
            <Text accessibilityRole="header" aria-level={3} className={heading}>{selected.name} · {selected.market}</Text>
            <Text className={detail}>Concierge staff see this provider, your request type and currency ({currency}), a Mintea reference, and the request status. Your schedule name, transactions, account details, and Mintea contact information stay private.</Text>
            <Text className={detail}>This permission lasts up to 14 days. Withdraw it at any time in Bill requests. Staff may contact the provider through its official channel. You verify your account and confirm any changes directly with the provider.</Text>
          </View>
          {!current || (optionsVerified && !noProviders && !providerStillCurrent) ? <ErrorNotice message={changed} /> : null}
          {current && optionsUnavailable ? <ErrorNotice message={unavailable} onRetry={() => void options.refetch()} /> : null}
          {current && noProviders ? <Text accessibilityLiveRegion="polite" aria-live="polite" className={detail}>{intakeClosed}</Text> : null}
          <Pressable accessibilityRole="checkbox" aria-checked={consent} accessibilityState={{ checked: consent, disabled: !canConsent }}
            disabled={!canConsent} className={`min-h-11 flex-row items-center gap-2 rounded-xl border border-ink-200 p-3 dark:border-ink-800 ${focus}`}
            onPress={() => { if (canConsent && currentView() && !pending.current) setReview({ ...selection, consent: !consent }); }}>
            <DecorativeIcon name={consent ? 'checkbox' : 'square-outline'} size={20} color={colors.accent} />
            <Text className="min-w-0 flex-1 text-sm text-ink-900 dark:text-ink-100">
              I manage this account and authorize Mintea concierge to {cancellation ? 'help me cancel' : 'ask for a lower price'} with {selected.name} for this bill.
            </Text>
          </Pressable>
          <View className="flex-row flex-wrap gap-2">
            <Button label="Back to providers" variant="secondary" disabled={Boolean(working)} onPress={() => choose(null)} />
            {!submission || working === 'send' ? (
              <Button label="Send private request" loading={working === 'send'} disabled={!canSend || Boolean(working)}
                onPress={() => void run('send')} />
            ) : working === 'replace-provider' || (canReplaceProvider && !sameProvider(submittedProvider, selected)) ? (
              <Button label="Send with this provider" loading={working === 'replace-provider'} disabled={!canSend || Boolean(working)}
                onPress={() => void run('replace-provider')} />
            ) : (canRetry || working === 'retry') && sameProvider(selected, submission.providers[0]) ? (
              <Button label="Retry same request" loading={working === 'retry'} disabled={!canSend || Boolean(working)}
                onPress={() => void run('retry')} />
            ) : null}
            {working === 'send' || (!submission && feedback) ? (
              <Button label="View my bill requests" variant="ghost" onPress={() => showHistory()} />
            ) : null}
          </View>
          {!current || !providerStillCurrent || optionsUnavailable ? selfService : null}
        </>
      ) : (
        <>
          {ready && current && checkingOptions && !optionsUnavailable ? <Loading label="Checking concierge availability…" /> : null}
          {ready && current && optionsUnavailable ? <ErrorNotice message={unavailable} onRetry={() => void options.refetch()} /> : null}
          {openRequestId ? (
            <View className="items-start gap-2">
              <Text accessibilityLiveRegion="polite" aria-live="polite" className={detail}>This bill already has a private concierge request. Check its status or close it before starting another.</Text>
              <Button label="View existing request" variant="secondary" onPress={() => showHistory(openRequestId)} />
            </View>
          ) : current && noProviders ? (
            <Text accessibilityLiveRegion="polite" aria-live="polite" className={detail}>{intakeClosed}</Text>
          ) : null}
          {!current ? <ErrorNotice message="This schedule changed. Reopen it to check concierge availability." /> : null}
          {selfService}
          {current && !openRequestId && !optionsUnavailable && list.length ? (
            <View className="gap-2 border-t border-ink-100 pt-3 dark:border-ink-800">
              <Text accessibilityRole="header" aria-level={3} className={heading}>Request concierge guidance</Text>
              <Text className={detail}>{cancellation
                ? 'A concierge can look up cancellation steps. You complete the cancellation with the biller.'
                : 'A concierge can ask about prices, fees and terms. Review and accept any quote directly with the biller.'}</Text>
              <Text className={detail}>Use the company and region shown on your provider statement.</Text>
              {list.length > 5 ? <Field label="Find a provider" value={search} onChangeText={setSearch} autoCorrect={false} /> : null}
              {matching.map((provider) => (
                <Button key={provider.id} {...(provider.id === returnProvider ? { ref: providerTrigger } : {})}
                  label={`${provider.name} · ${provider.market}`} variant="secondary"
                  disabled={checkingOptions || Boolean(working ||
                    (submittedProvider && !sameProvider(provider, submittedProvider) && !canReplaceProvider))}
                  onPress={() => choose(provider)} />
              ))}
              {search && !matching.length ? <Text className={detail}>No matching providers. You can use the provider directory above.</Text> : null}
            </View>
          ) : null}
          {ready && !submission ? <Button label="View my bill requests" variant="ghost" className="self-start" onPress={() => showHistory()} /> : null}
        </>
      )}
      {backLabel ? <Button label={backLabel} variant="secondary" className="self-start" onPress={closeIntake} /> : null}
    </BudgetDialog>
  );
}
