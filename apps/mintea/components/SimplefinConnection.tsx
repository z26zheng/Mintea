import { useQuery } from '@tanstack/react-query';
import Constants from 'expo-constants';
import { useIsFocused, useNavigation } from 'expo-router';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { AppState, Platform, Pressable, Text, View } from 'react-native';
import { CSV_IMPORT_ROW_LIMIT, formatExactMoney, formatFullDate, profileQuery, type MinteaClient } from '@mintea/core';

import { useAuth } from '../lib/auth';
import { useInlineFocus } from '../lib/useInlineFocus';
import { withQueryDeadline } from '../lib/requestDeadline';
import { useTheme } from '../lib/theme';
import {
  allowsSimplefinActivity, requestSimplefin, SimplefinClientError, simplefinWarningCopy, startsSimplefinActivity,
  type SimplefinAction, type SimplefinPreviewAccount, type SimplefinResult, type SimplefinScope, type SimplefinSnapshot,
} from '../lib/simplefin';
import { PublicResourceLink } from './PublicResources';
import { Button, DecorativeIcon, ErrorNotice, Field } from './ui';

type SimplefinConnectionProps = {
  disabled: boolean;
  managementOnly?: boolean;
  headingRef?: RefObject<Text | null>;
  openOnArrival?: RefObject<boolean>;
  onChoose: (account: SimplefinPreviewAccount, snapshot: SimplefinSnapshot) => boolean;
  onBusyChange?: (busy: boolean) => void;
  destinations: SimplefinDestinations;
  isAccessCurrent: () => boolean;
  onAddDestination?: (opener: unknown, preview?: SimplefinDestinationPreview) => boolean;
};

export type SimplefinDestinationPreview = { account: SimplefinPreviewAccount; snapshot: SimplefinSnapshot; getOpener?: () => View | undefined };
export type SimplefinDestinations = { state: 'loading' | 'refreshing' } | { state: 'unavailable'; retry: () => void } |
  { state: 'ready'; currencies: readonly string[] };

type OpenPanel = { session: object; ownerId: string; controller: AbortController; revision: number };
type ForgetReview = { connectionId: string };

const detail = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const balanceHeading = 'text-base font-semibold text-ink-900 dark:text-ink-50';
const bridge = 'https://bridge.simplefin.org/';
const deadlineCopy: Record<SimplefinAction['action'], string> = {
  status: 'Checking your SimpleFIN connection took too long. Try checking again.',
  claim: 'Could not confirm SimpleFIN setup. Check the connection before using another token.',
  read: 'The SimpleFIN preview took too long. Check the connection before trying again.',
  forget: 'Could not confirm that Mintea forgot the connection. Check the connection before continuing.',
};

const canStartActivity = () => allowsSimplefinActivity(Platform.OS, Constants.expoConfig?.extra?.nativeSimplefin);

export function simplefinAccountLabel(account: SimplefinPreviewAccount, snapshot: SimplefinSnapshot) {
  const { name, currency, transactions } = account;
  const count = transactions.length;
  const label = `${name} · ${currency} · ${count} posted ${count === 1 ? 'transaction' : 'transactions'}`;
  // Keep the same position wherever the account appears in this snapshot.
  const needsPosition = snapshot.accounts.some((other) => other !== account &&
    other.name === name && other.currency === currency && other.transactions.length === count);
  return needsPosition ? `${label} · Account ${snapshot.accounts.indexOf(account) + 1}` : label;
}

function simplefinAccountBalance(account: SimplefinPreviewAccount) {
  return `${formatExactMoney(account.balanceCents, account.currency)} ${account.currency} balance as of ${formatFullDate(account.balanceDate)}`;
}

export function SimplefinStatementActions({ snapshot, account, destinations, disabled, onChange, onAddDestination, onClear }: {
  snapshot: SimplefinSnapshot; account: SimplefinPreviewAccount; destinations: SimplefinDestinations; disabled: boolean;
  onChange: (account: SimplefinPreviewAccount) => void;
  onAddDestination: (preview: SimplefinDestinationPreview) => void;
  onClear: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const alternativesControl = useRef<View>(null);
  const addControls = useRef(new Map<SimplefinPreviewAccount, View>());
  if (!canStartActivity()) return <Button label="Clear SimpleFIN preview" variant="ghost" disabled={disabled} onPress={onClear} />;
  const alternatives = snapshot.accounts.filter((candidate) => candidate !== account && candidate.reviewId &&
    candidate.transactions.length > 0 && candidate.transactions.length <= CSV_IMPORT_ROW_LIMIT);
  return (
    <View className="gap-2">
      <Text className={detail}>{simplefinAccountBalance(account)}</Text>
      <Text className={detail}>Import adds reviewed transactions only. Your account balance stays unchanged.</Text>
      {snapshot.warnings.includes('unsupported_currency') ? <Text className={detail}>{simplefinWarningCopy.unsupported_currency}</Text> : null}
      {snapshot.warnings.some((warning) => warning !== 'unsupported_currency') ?
        <Text className={detail}>SimpleFIN reported a problem. Some transactions or accounts may be missing.</Text> : null}
      {alternatives.length ? <Button ref={alternativesControl} label={expanded ? 'Hide other accounts' : 'Review another SimpleFIN account'}
        variant="secondary" disabled={disabled} onPress={() => { if (canStartActivity()) setExpanded(!expanded); }} /> : null}
      {expanded && destinations.state === 'ready' ? alternatives.map((candidate) => {
        const label = simplefinAccountLabel(candidate, snapshot);
        const balance = simplefinAccountBalance(candidate);
        return (
          <View key={snapshot.accounts.indexOf(candidate)} className="gap-2 rounded-lg border border-ink-200 p-3 dark:border-ink-700">
            <Text className={balanceHeading}>{label}</Text>
            <Text className={detail}>{balance}</Text>
            {destinations.currencies.includes(candidate.currency)
              ? <Button label="Review this account" accessibilityLabel={`Review ${label}. ${balance}`} variant="secondary"
                disabled={disabled} onPress={() => { if (canStartActivity()) onChange(candidate); }} />
              : <Button label={`Add a ${candidate.currency} manual account`} variant="secondary" disabled={disabled}
                accessibilityLabel={`Add a ${candidate.currency} manual account for ${label}. ${balance}`}
                ref={(node) => {
                  if (node) addControls.current.set(candidate, node);
                  else addControls.current.delete(candidate);
                }}
                onPress={() => {
                  if (canStartActivity()) onAddDestination({ account: candidate, snapshot,
                    getOpener: () => addControls.current.get(candidate) ?? alternativesControl.current ?? undefined });
                }} />}
          </View>
        );
      }) : null}
      {expanded && destinations.state === 'unavailable' ? <ErrorNotice message="Could not verify destination accounts."
        onRetry={disabled ? undefined : destinations.retry} /> : null}
      {expanded && (destinations.state === 'loading' || destinations.state === 'refreshing') ?
        <Text accessibilityLiveRegion="polite" className={detail}>Checking destination accounts…</Text> : null}
      <Button label="Clear SimpleFIN preview" variant="ghost" disabled={disabled} onPress={onClear} />
    </View>
  );
}

export function SimplefinConnection({ disabled, managementOnly = false, headingRef, onChoose, onBusyChange, destinations, isAccessCurrent, onAddDestination, openOnArrival }: SimplefinConnectionProps) {
  const { client, session, sessionScope, queryViewer, mfaStatus, isSigningOut, retainingSession, isCurrentSession } = useAuth();
  const focused = useIsFocused();
  const navigation = useNavigation();
  const focus = useInlineFocus<'heading' | 'trigger'>();
  const cancelFocus = focus.cancel;
  const activityAllowed = !managementOnly && canStartActivity();
  const ownerId = session?.user.id;
  const ready = Boolean(ownerId && ownerId === queryViewer && mfaStatus === 'ready' && !isSigningOut && !retainingSession);
  const [panel, setPanel] = useState<OpenPanel | null>(null);
  const opened = useRef<OpenPanel | null>(null);
  const revision = useRef(0);
  const bound = useRef<{ panel: OpenPanel; householdId: string } | null>(null);
  const visible = panel && panel.session === sessionScope && panel.ownerId === ownerId && ready && focused &&
    !panel.controller.signal.aborted && isAccessCurrent();
  const profile = useQuery({ ...profileQuery(client), enabled: Boolean(visible), retry: false });
  const householdId = profile.isSuccess && !profile.isPlaceholderData && profile.data?.id === ownerId
    ? profile.data?.household_id : undefined;
  const householdChanged = bound.current?.panel === panel && bound.current.householdId !== householdId;
  const latest = useRef({ ready, ownerId, sessionScope, householdId, isCurrentSession, isAccessCurrent });
  latest.current = { ready, ownerId, sessionScope, householdId, isCurrentSession, isAccessCurrent };

  const close = useCallback(() => {
    cancelFocus();
    opened.current?.controller.abort();
    opened.current = null;
    bound.current = null;
    setPanel(null);
  }, [cancelFocus]);

  useEffect(() => {
    if (panel && (!visible || householdChanged)) close();
    else if (panel && householdId) bound.current = { panel, householdId };
  }, [close, householdChanged, householdId, panel, visible]);

  useLayoutEffect(() => {
    if (!panel) return;
    const unsubscribe = navigation.addListener('blur', close);
    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      const hide = () => { if (document.visibilityState !== 'visible') close(); };
      document.addEventListener('visibilitychange', hide);
      window.addEventListener('blur', close);
      window.addEventListener('pagehide', close);
      hide();
      return () => {
        unsubscribe();
        document.removeEventListener('visibilitychange', hide);
        window.removeEventListener('blur', close);
        window.removeEventListener('pagehide', close);
      };
    }
    const subscription = AppState.addEventListener('change', (state) => { if (state !== 'active') close(); });
    if (AppState.currentState && AppState.currentState !== 'active') close();
    return () => { unsubscribe(); subscription.remove(); };
  }, [close, navigation, panel]);

  useLayoutEffect(() => () => opened.current?.controller.abort(), []);

  function open() {
    if (disabled || !ready || !ownerId || !focused || !navigation.isFocused() || !isCurrentSession() ||
        !latest.current.isAccessCurrent() || opened.current) return;
    if (Platform.OS === 'web' && typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
    if (Platform.OS !== 'web' && AppState.currentState && AppState.currentState !== 'active') return;
    if (openOnArrival) openOnArrival.current = false;
    focus.request('heading');
    const next = { session: sessionScope, ownerId, controller: new AbortController(), revision: ++revision.current };
    opened.current = next;
    setPanel(next);
  }

  useEffect(() => {
    // Import can arrive before financial access is ready. Once accepted, the
    // panel checks status. Setup and preview each have their own control.
    if (openOnArrival?.current) open();
  });

  function isPanelCurrent() {
    const current = latest.current;
    return Boolean(visible && opened.current === panel && !panel.controller.signal.aborted &&
      current.ready && current.ownerId === ownerId && current.sessionScope === sessionScope &&
      current.householdId === householdId && navigation.isFocused() && current.isCurrentSession() && current.isAccessCurrent() &&
      (Platform.OS === 'web' ? typeof document === 'undefined' || document.visibilityState === 'visible'
        : !AppState.currentState || AppState.currentState === 'active'));
  }

  const focusHeading = focus.target('heading');
  return (
    <View className="gap-2 border-t border-ink-200 pt-4 dark:border-ink-800">
      <Text ref={(node) => { if (headingRef) headingRef.current = node; focusHeading(node); }} tabIndex={-1} accessibilityRole="header" aria-level={3} className={balanceHeading}>SimpleFIN Bridge</Text>
      {managementOnly ? <Text className={detail}>Check or forget saved SimpleFIN access here. Your Plaid connection stays under review.</Text>
        : activityAllowed || !visible ? <Text className={detail}>{activityAllowed ? 'For existing subscribers to this separate paid service. File imports are free.'
        : 'Check or forget existing access. File imports are free.'}</Text> : null}
      {!visible || householdChanged ? <Button ref={focus.target('trigger')} label={activityAllowed ? 'Open SimpleFIN' : 'Manage SimpleFIN connection'}
        variant="secondary" disabled={disabled || !ready || !focused} onPress={open} />
        : <>
          {householdId && ownerId ? <ConnectionPanel key={panel.revision}
            client={client} scope={{ ownerId, householdId }} signal={panel.controller.signal}
            managementOnly={managementOnly}
            isCurrent={isPanelCurrent} disabled={disabled} onBusyChange={onBusyChange}
            destinations={destinations}
            onAddDestination={onAddDestination && ((opener, preview) => {
              if (managementOnly || disabled || !canStartActivity() || !isPanelCurrent() || !onAddDestination(opener, preview)) return false;
              return true;
            })}
            onChoose={(account, snapshot) => {
              if (managementOnly || disabled || !canStartActivity() || !isPanelCurrent() || !onChoose(account, snapshot)) return false;
              close();
              return true;
            }} />
            : profile.isError || profile.isPaused
              ? <ErrorNotice message="Could not verify your household." onRetry={disabled ? undefined : () => { void profile.refetch(); }} />
              : <Text accessibilityLiveRegion="polite" className={detail}>Checking your household…</Text>}
          <Button label="Close SimpleFIN" variant="ghost" onPress={() => { close(); focus.request('trigger'); }} />
        </>}
    </View>
  );
}

function ConnectionPanel({ client, scope, signal, isCurrent, disabled, managementOnly, onBusyChange, onChoose, destinations, onAddDestination }:
  Omit<SimplefinConnectionProps, 'headingRef' | 'isAccessCurrent' | 'openOnArrival'> & {
  client: MinteaClient;
  scope: SimplefinScope;
  signal: AbortSignal;
  isCurrent: () => boolean;
}) {
  const { colors } = useTheme();
  const [result, setResult] = useState<SimplefinResult | null>(null);
  const [revocationConfirmedFor, setRevocationConfirmedFor] = useState<SimplefinResult | null>(null);
  const [token, setToken] = useState('');
  const [notice, setNotice] = useState<{ message: string; error?: boolean; action?: SimplefinAction['action'] } | null>(null);
  const [forgetReview, setForgetReview] = useState<ForgetReview | null>(null);
  const [busy, setBusy] = useState<SimplefinAction['action'] | null>(null);
  const [clock, setClock] = useState(Date.now);
  const working = useRef(false);
  const addDestination = useRef<View>(null);
  const previewOpeners = useRef(new WeakMap<SimplefinPreviewAccount, View>());
  const activeActivity = useRef<AbortController | null>(null);
  const activeForget = useRef<ForgetReview | null>(null);
  const current = useRef({ isCurrent, disabled, onBusyChange, result, destinations, revocationConfirmedFor, token });
  current.current = { isCurrent, disabled, onBusyChange, result, destinations, revocationConfirmedFor, token };
  const destinationsReady = destinations.state === 'ready';
  const destinationCurrencies = destinationsReady ? destinations.currencies : [];
  const activityAllowed = !managementOnly && canStartActivity();
  const activityAccess = useRef({ allowed: activityAllowed });
  if (activityAccess.current.allowed !== activityAllowed) activityAccess.current = { allowed: activityAllowed };
  const activityView = activityAccess.current;
  const canStartCurrentActivity = () => activityAccess.current === activityView && activityView.allowed && canStartActivity();

  useEffect(() => {
    if (activityAllowed && destinations.state === 'ready') return;
    setToken('');
    if (!activityAllowed) {
      setRevocationConfirmedFor(null);
      activeActivity.current?.abort();
      setNotice((previous) => previous?.action && startsSimplefinActivity(previous.action) ? null : previous);
    }
    // A same-session background refresh temporarily hides the preview.
    // Dropping it here could cost the reader another hourly Bridge request.
    if (activityAllowed && destinations.state === 'refreshing') return;
    setResult((previous) => previous?.snapshot ? { ...previous, snapshot: null } : previous);
  }, [activityAllowed, destinations.state]);

  function canAct() {
    return !working.current && !current.current.disabled && !signal.aborted && current.current.isCurrent();
  }

  function showForgetReview(review: ForgetReview | null) {
    activeForget.current = review;
    setForgetReview(review);
  }

  function canUseSnapshot(snapshot: SimplefinSnapshot) {
    return canStartCurrentActivity() && canAct() && !activeForget.current &&
      current.current.destinations.state === 'ready' && snapshot === current.current.result?.snapshot;
  }

  async function run(request: SimplefinAction) {
    const startsActivity = startsSimplefinActivity(request.action);
    if (!canAct() || (startsActivity && !canStartCurrentActivity())) return;
    const { result: verified, destinations: latestDestinations } = current.current;
    if ((request.action === 'read' || request.action === 'forget') &&
        request.connectionId !== verified?.connectionId) return;
    if (request.action !== 'forget' && activeForget.current) return;
    if (startsActivity && (!verified?.enabled || latestDestinations.state !== 'ready')) return;
    if (request.action === 'claim' && (verified !== result || request.setupToken !== current.current.token ||
        verified?.connectionId || verified?.claimState === 'pending' ||
        (verified?.claimState === 'unconfirmed' && current.current.revocationConfirmedFor !== verified))) return;
    if (request.action === 'read' && verified?.refreshAfter && Date.parse(verified.refreshAfter) > Date.now()) return;
    const controller = startsActivity ? new AbortController() : null;
    const abort = () => controller?.abort();
    if (controller) {
      activeActivity.current = controller;
      signal.addEventListener('abort', abort, { once: true });
    }
    working.current = true;
    setBusy(request.action);
    current.current.onBusyChange?.(true);
    setNotice(null);
    if (request.action === 'claim') setToken('');
    if (request.action !== 'status') setResult((previous) => previous?.snapshot ? { ...previous, snapshot: null } : previous);
    showForgetReview(null);
    try {
      const answer = await withQueryDeadline(controller?.signal ?? signal,
        (requestSignal) => requestSimplefin(client, scope, request, requestSignal, canStartCurrentActivity()), deadlineCopy[request.action]);
      if (!signal.aborted && current.current.isCurrent()) {
        const liveDestinations = current.current.destinations;
        const keepPreview = canStartCurrentActivity() &&
          (liveDestinations.state === 'ready' || liveDestinations.state === 'refreshing');
        setResult(answer.snapshot && !keepPreview
          ? { ...answer, snapshot: null } : answer);
        setClock(Date.now());
        if (request.action === 'forget') {
          setNotice({ message: 'Mintea forgot the connection. Revoke Mintea’s access in SimpleFIN to stop the token there.' });
        }
      }
    } catch (error) {
      if (!signal.aborted && current.current.isCurrent()) {
        if (request.action === 'forget') {
          setResult(null);
          setNotice({ error: true, message: deadlineCopy.forget });
        } else if (startsActivity && (!canStartCurrentActivity() || controller?.signal.aborted)) {
          setResult(null);
          setNotice({ error: true, message: 'Check the connection to verify the result of your last request.' });
        } else {
          const failure = error instanceof SimplefinClientError ? error :
            new SimplefinClientError(deadlineCopy[request.action], request.action !== 'status');
          if (failure.checkStatus) setResult(null);
          setNotice({ error: true, action: request.action, message: failure.message });
        }
      }
    } finally {
      if (controller) {
        signal.removeEventListener('abort', abort);
        if (activeActivity.current === controller) activeActivity.current = null;
      }
      if (working.current) {
        working.current = false;
        current.current.onBusyChange?.(false);
      }
      if (!signal.aborted) setBusy(null);
    }
  }

  useEffect(() => {
    // Let a development-only effect cleanup run before making the first status request.
    let watching = true;
    queueMicrotask(() => { if (watching) void run({ action: 'status' }); });
    return () => {
      watching = false;
      if (working.current) {
        working.current = false;
        current.current.onBusyChange?.(false);
      }
    };
  }, [signal]);

  const refreshTime = result?.refreshAfter ? Date.parse(result.refreshAfter) : 0;
  const waiting = activityAllowed && refreshTime > clock;
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setClock(Date.now()), Math.min(2_147_483_647, Math.max(1, refreshTime - Date.now())));
    return () => clearTimeout(timer);
  }, [refreshTime, waiting, clock]);

  const stopped = disabled || busy !== null;
  const connectionId = result?.connectionId;
  const pendingClaim = result?.claimState === 'pending';
  const unconfirmedClaim = result?.claimState === 'unconfirmed';
  const revocationConfirmed = unconfirmedClaim && revocationConfirmedFor === result;
  const showSetup = activityAllowed && result?.enabled && destinationsReady && !connectionId && !pendingClaim;
  const snapshot = activityAllowed && destinationsReady ? result?.snapshot : null;
  const showMissingDestinationHelp = Boolean(onAddDestination && snapshot?.accounts.some((account) =>
    account.transactions.length > 0 && account.transactions.length <= CSV_IMPORT_ROW_LIMIT &&
    !destinationCurrencies.includes(account.currency)));
  const visibleNotice = notice?.action && startsSimplefinActivity(notice.action) && !activityAllowed ? null : notice;
  const showDestinationSetup = activityAllowed && result?.enabled && destinationsReady &&
    !snapshot && !forgetReview && result.claimState !== 'pending';
  return (
    <View className="gap-3">
      {visibleNotice ? visibleNotice.error ? <ErrorNotice message={visibleNotice.message} /> :
        <Text accessibilityLiveRegion="polite" className={detail}>{visibleNotice.message}</Text> : null}
      {pendingClaim || unconfirmedClaim ? <Text accessibilityLiveRegion="polite" className={detail}>
        {pendingClaim ? 'Setup may still be finishing. Wait a minute, then check the connection. Don’t submit the token again.'
          : 'Mintea couldn’t confirm setup. Sign in to SimpleFIN Bridge and revoke any Mintea access from this attempt.'}
      </Text> : null}
      {unconfirmedClaim && Platform.OS === 'web' ? <PublicResourceLink href={bridge} label="Manage access in SimpleFIN" /> : null}
      {!result || pendingClaim ? <Button label="Check connection" variant="secondary" onPress={() => void run({ action: 'status' })}
        disabled={stopped} loading={busy === 'status'} /> : null}
      {result && !result.enabled ? <Text className={detail}>SimpleFIN is currently unavailable in this workspace. You can still import a statement file.</Text> : null}
      {result && !activityAllowed && !result.claimState && !visibleNotice && !busy ? (
        <Text accessibilityLiveRegion="polite" className={detail}>{connectionId
          ? 'You have a saved SimpleFIN connection in this household.'
          : 'You have no saved SimpleFIN connection in this household.'}</Text>
      ) : null}
      {result?.enabled && !activityAllowed && !managementOnly ? <Text className={detail}>
        If you already subscribe to SimpleFIN Bridge, sign in to the same Mintea account in a browser.
        In Import, choose Open SimpleFIN to connect or preview transactions.
      </Text> : null}
      {result && !activityAllowed && !managementOnly ? <Text className={detail}>Use a statement file to import transactions on this device.</Text> : null}
      {activityAllowed && result?.enabled && !destinationsReady ? (
        destinations.state === 'unavailable' ? <ErrorNotice message="Could not verify destination accounts."
          onRetry={stopped ? undefined : destinations.retry} />
          : <Text accessibilityLiveRegion="polite" className={detail}>Checking destination accounts…</Text>
      ) : null}
      {showDestinationSetup ? <View className="gap-2">
        <Text className={detail}>{destinationCurrencies.length
          ? `Your eligible manual accounts use ${[...new Set(destinationCurrencies)].sort().join(', ')}. You can add a matching account from the preview.`
          : 'Preview your transactions first, then add a matching manual bank or card account. Use a statement file to import into a linked account.'}
        </Text>
        {onAddDestination ? <Button ref={addDestination} label="Add manual destination account" variant="secondary" disabled={stopped}
          onPress={() => {
            if (canStartCurrentActivity() && canAct() && !activeForget.current && current.current.result?.enabled &&
                current.current.destinations.state === 'ready' && !current.current.result.snapshot &&
                current.current.result.claimState !== 'pending') onAddDestination(addDestination.current);
          }} /> : null}
      </View> : null}
      {showSetup && unconfirmedClaim ? <Pressable accessibilityRole="checkbox" aria-checked={revocationConfirmed}
        accessibilityState={{ checked: revocationConfirmed, disabled: stopped }} disabled={stopped}
        className="min-h-11 flex-row items-center gap-2 rounded-xl border border-ink-200 px-3 py-2 focus-visible:ring-2 focus-visible:ring-mint-500 dark:border-ink-700"
        onPress={() => {
          if (!canAct() || !canStartCurrentActivity() || result !== current.current.result ||
              current.current.destinations.state !== 'ready') return;
          setRevocationConfirmedFor(revocationConfirmed ? null : result);
          setToken('');
        }}>
        <DecorativeIcon name={revocationConfirmed ? 'checkbox' : 'square-outline'} size={21} color={revocationConfirmed ? colors.accent : colors.textMuted} />
        <Text className={`${detail} flex-1`}>I checked SimpleFIN and revoked any Mintea access from this attempt.</Text>
      </Pressable> : null}
      {showSetup && (!unconfirmedClaim || revocationConfirmed) ? <>
        {!unconfirmedClaim && Platform.OS === 'web' ? <PublicResourceLink href={bridge} label="Manage an existing SimpleFIN account" /> : null}
        {unconfirmedClaim ? <Text className={detail}>Create a new one-time setup token in SimpleFIN for this connection.</Text> : null}
        <Text className={detail}>Mintea saves encrypted read-only access until you disconnect. Only you can request a preview. No transfers or automatic imports.</Text>
        <Field label="One-time SimpleFIN setup token" value={token} onChangeText={(value) => {
          const latest = current.current;
          if (canStartCurrentActivity() && canAct() && latest.result === result && latest.destinations.state === 'ready' &&
              (!unconfirmedClaim || latest.revocationConfirmedFor === result)) setToken(value);
        }} secureTextEntry
          autoComplete="off" textContentType="none" autoCapitalize="none" autoCorrect={false}
          maxLength={2048} editable={!stopped} />
        <Button label="Connect SimpleFIN" variant="secondary" disabled={stopped || !token.trim()}
          loading={busy === 'claim'} onPress={() => void run({ action: 'claim', setupToken: token })} />
      </> : null}
      {connectionId ? <>
        {activityAllowed && result.enabled && destinationsReady ? <View className="gap-2">
          <Text className={detail}>{snapshot
            ? 'Review all accounts from this preview before leaving Import. Balances stay unchanged.'
            : 'Preview 30 days of posted transactions. Each attempt uses the hourly refresh, even if interrupted. You can still import files.'}</Text>
          {!waiting || !snapshot ? <Button label={snapshot ? 'Refresh preview' : 'Preview transactions'} variant="secondary"
            disabled={stopped || waiting || Boolean(forgetReview)} loading={busy === 'read'}
            onPress={() => void run({ action: 'read', connectionId })} /> : null}
          {waiting ? <Text className={detail}>Refresh available {new Date(refreshTime).toLocaleString()}.</Text> : null}
        </View> : null}
        {forgetReview ? <View className="gap-2 rounded-lg border border-ink-200 p-3 dark:border-ink-700">
          <Text accessibilityRole="header" aria-level={4} className={balanceHeading}>Forget this connection?</Text>
          <Text className={detail}>Mintea will remove its saved access. Revoke the token in SimpleFIN to stop access at the provider.</Text>
          {Platform.OS === 'web' ? <PublicResourceLink href={bridge} label="Manage access in SimpleFIN" /> : null}
          <View className="flex-row flex-wrap gap-2">
            <Button label="Keep connection" variant="secondary" disabled={stopped}
              onPress={() => { if (activeForget.current === forgetReview) showForgetReview(null); }} />
            <Button label="Forget connection" variant="danger" disabled={stopped}
              onPress={() => {
                if (activeForget.current === forgetReview) void run({ action: 'forget', connectionId: forgetReview.connectionId });
              }} />
          </View>
        </View> : <Button label="Forget SimpleFIN connection" variant="ghost" disabled={stopped}
          loading={busy === 'forget'} onPress={() => {
            if (!canAct() || activeForget.current || current.current.result?.connectionId !== connectionId) return;
            showForgetReview({ connectionId });
          }} />}
      </> : null}
      {snapshot ? <View className="gap-2" accessibilityLiveRegion="polite">
        {snapshot.warnings.map((warning) => <Text key={warning} className={detail}>{simplefinWarningCopy[warning]}</Text>)}
        {snapshot.skippedPendingCount > 0 ? <Text className={detail}>
          Skipped {snapshot.skippedPendingCount} pending {snapshot.skippedPendingCount === 1 ? 'transaction' : 'transactions'}.
        </Text> : null}
        {snapshot.accounts.length === 0 ? <Text className={detail}>{snapshot.warnings.includes('unsupported_currency')
          ? 'This preview has no accounts in currencies Mintea can import.' : 'SimpleFIN returned no accounts for this preview.'}</Text> : null}
        {showMissingDestinationHelp ? <Text className={detail}>
          Add a matching account here, then review the transactions in this preview.
        </Text> : null}
        {snapshot.accounts.map((account, index) => {
          const label = simplefinAccountLabel(account, snapshot);
          const balance = simplefinAccountBalance(account);
          const hasMatchingCurrency = destinationCurrencies.includes(account.currency);
          return (
            <View key={index} className="gap-2 rounded-lg border border-ink-200 p-3 dark:border-ink-700">
              <Text className={balanceHeading}>{label}</Text>
              <Text className={detail}>{balance}</Text>
              {account.availableBalanceCents !== null && account.availableBalanceCents !== account.balanceCents ? <Text className={detail}>
                {formatExactMoney(account.availableBalanceCents, account.currency)} available on that date
              </Text> : null}
              {account.transactions.length > CSV_IMPORT_ROW_LIMIT
                ? <Text className={detail}>This account has too many transactions for one preview. Import a statement file for a shorter date range.</Text>
                : <View className="gap-2">
                  {hasMatchingCurrency
                    ? <Button label="Review this account" accessibilityLabel={`Review ${label}. ${balance}`} variant="secondary"
                      disabled={stopped || !!forgetReview || !account.transactions.length}
                      onPress={() => {
                        const liveDestinations = current.current.destinations;
                        if (canUseSnapshot(snapshot) && liveDestinations.state === 'ready' &&
                            liveDestinations.currencies.includes(account.currency)) onChoose(account, snapshot);
                      }} />
                    : <Text className={detail}>No eligible manual bank or card account in {account.currency}.</Text>}
                  {onAddDestination && account.transactions.length > 0 ? <Button label={`Add a ${account.currency} manual account`}
                    ref={(node) => {
                      if (node) previewOpeners.current.set(account, node);
                      else previewOpeners.current.delete(account);
                    }} accessibilityLabel={`Add a ${account.currency} manual account for ${label}. ${balance}`}
                    accessibilityHint="Opens account setup in Import."
                    variant="secondary" disabled={stopped || !!forgetReview}
                    onPress={(event) => {
                      if (canUseSnapshot(snapshot)) {
                        onAddDestination(event.currentTarget, { account, snapshot,
                          getOpener: () => previewOpeners.current.get(account) });
                      }
                    }} /> : null}
                </View>}
            </View>
          );
        })}
        <Button label="Clear preview" variant="ghost" disabled={stopped || !!forgetReview}
          onPress={() => {
            if (canUseSnapshot(snapshot)) setResult((previous) => previous && { ...previous, snapshot: null });
          }} />
      </View> : null}
    </View>
  );
}
