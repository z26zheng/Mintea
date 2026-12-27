import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Platform, Text, View } from 'react-native';

import type { ConnectBalanceTarget, ConnectBalanceView } from '../../lib/connectBalanceView';
import { useConnectBalance } from '../../lib/useConnectBalance';
import { inlineEscape, useInlineFocus } from '../../lib/useInlineFocus';
import { Button } from '../ui';

const utcDay = new Intl.DateTimeFormat('en-US', { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' });
const utcTime = new Intl.DateTimeFormat('en-US', {
  year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'UTC', timeZoneName: 'short',
});
const body = 'text-sm leading-5 text-ink-700 dark:text-ink-300 web:[overflow-wrap:anywhere]';
const title = 'text-sm font-semibold text-ink-950 dark:text-ink-50 web:[overflow-wrap:anywhere]';

function formatDate(value: string | undefined, format: Intl.DateTimeFormat) {
  const timestamp = value ? Date.parse(value) : NaN;
  return Number.isFinite(timestamp) ? format.format(timestamp) : null;
}

type Review = { label: string; resetAt: string; scope: object };
type ReviewScope = { label: string; scope: object; mayAct: () => boolean; balance: ConnectBalanceView };

export function ConnectBalanceReview({ label, scope, mayAct, balance }: ReviewScope) {
  const { state, stale, checking, request, checkStatus } = balance;
  const [review, setReview] = useState<Review | null>(null);
  const latest = useRef<ReviewScope | null>(null);
  const openReview = useRef<Review | null>(null);
  const sent = useRef<Review | null>(null);
  const focus = useInlineFocus<'open' | 'review' | 'status'>();
  const descriptionId = useId();
  const resetAt = 'resetAt' in state ? state.resetAt : undefined;
  const reset = formatDate(resetAt, utcDay);
  const observed = state.kind === 'updated' ? formatDate(state.observedAt, utcTime) : null;
  const canReview = state.kind === 'ready' && Boolean(request && resetAt && Date.parse(resetAt) > Date.now()) && !stale && !checking;
  const reviewing = canReview && review && review.resetAt === resetAt && review.label === label && review.scope === scope ? review : null;
  const submitting = state.kind === 'submitting' || (state.kind === 'ready' && sent.current?.scope === scope);

  useLayoutEffect(() => {
    latest.current = { label, scope, mayAct, balance };
    if (sent.current?.scope !== scope || (state.kind !== 'ready' && state.kind !== 'submitting')) sent.current = null;
    return () => { latest.current = null; };
  }, [balance, label, mayAct, scope, state.kind]);

  useLayoutEffect(() => {
    if (review && !reviewing) {
      openReview.current = null;
      setReview(null);
    }
  }, [review, reviewing]);

  function beginReview() {
    if (!canReview || !resetAt || sent.current || !mayAct()) return;
    focus.request('review');
    const selected = { label, resetAt, scope };
    openReview.current = selected;
    setReview(selected);
  }

  function closeReview() {
    if (sent.current) return;
    focus.request('open');
    openReview.current = null;
    setReview(null);
  }

  function confirm(reviewed: Review) {
    const current = latest.current;
    const active = current?.balance.state;
    if (sent.current || openReview.current !== reviewed || !current || current.scope !== reviewed.scope || current.label !== reviewed.label ||
        current.balance.stale || current.balance.checking || !current.balance.request || active?.kind !== 'ready' ||
        active.resetAt !== reviewed.resetAt || !current.mayAct()) return;
    if (Date.parse(reviewed.resetAt) <= Date.now()) {
      closeReview();
      current.balance.checkStatus?.();
      return;
    }
    sent.current = reviewed;
    openReview.current = null;
    focus.request('status');
    setReview(null);
    current.balance.request(reviewed.resetAt, () => {
      const live = latest.current;
      return Boolean(sent.current === reviewed && live?.scope === reviewed.scope && live.label === reviewed.label &&
        !live.balance.stale && Date.parse(reviewed.resetAt) > Date.now() && live.mayAct());
    });
  }

  if (state.kind === 'off' || state.kind === 'loading') return null;
  const alternatives = 'Use Refresh banks for available balances and activity, or check this bank directly for a current amount.';
  const explanation = `1 current balance check remains for your household. Resets ${reset} (UTC). This requests balances from ${label} only. Transactions update separately through Refresh banks. The check is included with Connect.`;
  const status = submitting ? 'Requesting the current balance…'
    : state.kind === 'uncertain' ? 'Couldn’t confirm the balance request. Check its status before trying again.'
    : stale || state.kind === 'unavailable' || (state.kind === 'ready' && !canReview && !checking) ? 'Couldn’t verify your current balance check right now.'
    : state.kind === 'updated' ? 'Current balance updated.'
    : state.kind === 'used' ? 'Your household already used its current balance check this UTC month.'
    : state.kind === 'failed' ? 'This balance request didn’t finish and didn’t use your household’s check.'
    : null;
  const showCheck = checkStatus && !submitting &&
    (stale || state.kind === 'unavailable' || state.kind === 'uncertain' || state.kind === 'failed' || (state.kind === 'ready' && !canReview));

  return (
    <View className="gap-2 rounded-2xl border border-mint-200 bg-mint-50 p-3 dark:border-mint-800 dark:bg-mint-950">
      {reviewing ? (
        <View className="gap-2" {...inlineEscape(closeReview)} onAccessibilityEscape={closeReview}>
          <Text ref={focus.target<Text>('review')} tabIndex={-1} accessibilityRole="header" aria-level={4} className={title}>
            {`Check the current balance at ${label}?`}
          </Text>
          <Text nativeID={descriptionId} className={body}>{explanation}</Text>
          <View className="flex-row flex-wrap gap-2">
            <Button label="Cancel" variant="secondary" onPress={closeReview} />
            <Button label="Use household balance check" describedBy={descriptionId}
              accessibilityHint={Platform.OS === 'web' ? undefined : explanation} onPress={() => confirm(reviewing)} />
          </View>
        </View>
      ) : (
        <>
          <Text ref={focus.target<Text>('status')} tabIndex={-1} accessibilityRole="header" aria-level={4} className={title}>
            Current balance check
          </Text>
          {status ? <Text accessibilityLiveRegion="polite" aria-live="polite" className={body}>{status}</Text> : null}
          {!stale && state.kind === 'updated' && observed ? <Text className={body}>Bank observation {observed}.</Text> : null}
          {!stale && reset && (state.kind === 'used' || state.kind === 'updated') ? <Text className={body}>Resets {reset} (UTC).</Text> : null}
          {!submitting && canReview ? (
            <Button ref={focus.target<View>('open')} label="Review current balance check" variant="secondary"
              onPress={beginReview} className="self-start" />
          ) : null}
          {showCheck ? <Button label="Check balance request status" variant="secondary" loading={checking}
            onPress={() => {
              const current = latest.current;
              if (current && !current.balance.checking && current.mayAct()) current.balance.checkStatus?.();
            }} className="self-start" /> : null}
          {!submitting ? <Text className={body}>{alternatives}</Text> : null}
        </>
      )}
    </View>
  );
}

export function ConnectBankBalance({ target, label, sessionScope, mayAct }: {
  target: ConnectBalanceTarget; label: string; sessionScope: object; mayAct: () => boolean;
}) {
  const { itemId, ownerId, householdId } = target;
  const bank = useMemo(() => ({ itemId, ownerId, householdId }), [itemId, ownerId, householdId]);
  const scope = useMemo(() => ({ bank, sessionScope }), [bank, sessionScope]);
  const balance = useConnectBalance(bank);
  return <ConnectBalanceReview label={label} scope={scope} mayAct={mayAct} balance={balance} />;
}
