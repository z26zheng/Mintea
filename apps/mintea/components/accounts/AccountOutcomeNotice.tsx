import { useEffect, useRef, type RefObject } from 'react';
import { AccessibilityInfo, Platform, Pressable, Text, View } from 'react-native';
import { Link, useIsFocused } from 'expo-router';
import type { AccountRow } from '@mintea/core';

import { verifiedOutcomeAccount } from '../../lib/accountAccess';
import { useAccountOutcome } from '../../lib/accountAccessBoundary';
import { focusReturnedControl } from '../../lib/modalRouteFocus';
import { useRememberRouteModal } from '../../lib/routeModal';
import { useTheme } from '../../lib/theme';
import { Button, Card, DecorativeIcon, IconButton } from '../ui';

type RecoveryCheck = {
  checking: boolean;
  offline: boolean;
  retry: () => void;
  setup?: { expanded: boolean; toggle: () => void };
};

export function AccountOutcomeNotice({ accounts, viewer, heading, recoveryCheck }: {
  heading: RefObject<Text | null>;
  accounts?: readonly AccountRow[];
  viewer: string | undefined;
  recoveryCheck?: RecoveryCheck;
}) {
  const { outcome, revision, report } = useAccountOutcome();
  const account = verifiedOutcomeAccount(outcome, accounts, viewer, revision);
  const checkingRecovery = outcome?.kind === 'recovery' && !account && recoveryCheck;
  const hasNotice = Boolean(account || checkingRecovery);
  const phase = checkingRecovery ? 'checking' : 'settled';
  const { colors } = useTheme();
  const focused = useIsFocused();
  const message = useRef<Text>(null);
  const remember = useRememberRouteModal();
  const opened = useRef<View>(null);
  const announced = useRef<{ outcome: typeof outcome; phase: typeof phase } | null>(null);
  useEffect(() => {
    if (!outcome) return;
    if (revision > outcome.revision + 1) {
      report(null);
      return;
    }
    if (!hasNotice || !focused || (announced.current?.outcome === outcome && announced.current.phase === phase)) return;
    // Recovery can replace the old modal and its trigger in the same frame.
    // Only move idle focus. Never interrupt a subsequent keyboard action.
    const frame = requestAnimationFrame(() => {
      const node = message.current;
      if (!node) return;
      announced.current = { outcome, phase };
      if (Platform.OS === 'web') focusReturnedControl({ opener: node, fallback: () => null });
      else AccessibilityInfo.sendAccessibilityEvent(node, 'focus');
    });
    return () => cancelAnimationFrame(frame);
  }, [focused, hasNotice, outcome, phase, report, revision]);
  if (checkingRecovery) {
    const { checking, offline, retry, setup } = checkingRecovery;
    return (
      <Card className="mb-4 gap-3 border-mint-200 bg-mint-50 p-4 dark:border-mint-800 dark:bg-mint-950 sm:p-5">
        <View className="gap-1">
          <Text ref={message} tabIndex={-1} accessibilityRole="header" aria-level={2}
            className="text-lg font-semibold text-ink-900 dark:text-ink-50">Account restored privately</Text>
          <Text role="status" accessibilityLiveRegion="polite" className="text-sm leading-5 text-ink-700 dark:text-ink-200">
            {offline ? 'Reconnect to check for the restored account.' : checking ? 'Checking for the restored account…'
              : 'The restored account hasn’t appeared in Accounts yet.'}
          </Text>
        </View>
        <View className="flex-row flex-wrap gap-2">
          <Button label="Check Accounts again" variant="secondary" disabled={offline} onPress={retry} />
          {setup ? <Button label={setup.expanded ? 'Hide account setup' : 'Set up another account'}
            variant="ghost" expanded={setup.expanded} onPress={setup.toggle} /> : null}
        </View>
      </Card>
    );
  }
  if (!outcome || !account) return null;
  const href = { pathname: '/account/[id]', params: { id: account.id } } as const;
  const balanceNote = outcome.kind === 'merge' && outcome.verifiedBalances
    ? ` Kept the verified currency for ${outcome.verifiedBalances.toLocaleString()} matching ${outcome.verifiedBalances === 1 ? 'date' : 'dates'}.` : '';
  const detail = outcome.kind === 'recovery'
    ? `Account restored privately.${account.is_hidden ? ' It remains hidden from your account list.' : ''}`
    : `Accounts merged. Moved ${outcome.moved.toLocaleString()} ${outcome.moved === 1 ? 'transaction' : 'transactions'} and archived ${outcome.archived.toLocaleString()} ${outcome.archived === 1 ? 'overlap' : 'overlaps'}.${balanceNote}${outcome.bank === 'disconnected' ? ' Old bank disconnected.' : outcome.bank === 'pending' ? ' Bank disconnection was unconfirmed at the time of the merge.' : ''}`;
  return (
    <Card className="mb-4 flex-row items-start gap-3 border-mint-200 bg-mint-50 p-3 dark:border-mint-800 dark:bg-mint-950">
      <View className="pt-2"><DecorativeIcon name="checkmark-circle" size={20} color={colors.accent} /></View>
      <View className="min-w-0 flex-1 gap-1 pt-2">
        <Text ref={message} tabIndex={-1} accessibilityLiveRegion="polite" aria-live="polite"
          className="text-sm font-medium leading-5 text-mint-950 dark:text-mint-100">
          {detail}
        </Text>
        <Link href={href} asChild>
          <Pressable ref={opened} accessibilityRole="link" onPress={() => remember(href, opened.current, () => message.current)}
            className="min-h-11 max-w-full flex-row items-center gap-2 self-start rounded-lg px-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-600">
            <Text className="min-w-0 shrink text-sm font-semibold text-mint-800 dark:text-mint-200 web:[overflow-wrap:anywhere]">
              Open {account.name}
            </Text>
            <DecorativeIcon name="arrow-forward" size={16} color={colors.accent} />
          </Pressable>
        </Link>
      </View>
      <IconButton name="close" label="Dismiss account update" onPress={() => {
        report(null);
        if (!heading.current) return;
        if (Platform.OS === 'web') heading.current.focus();
        else AccessibilityInfo.sendAccessibilityEvent(heading.current, 'focus');
      }} />
    </Card>
  );
}
