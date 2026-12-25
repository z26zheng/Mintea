import type { Ref } from 'react';
import { Text, View, type GestureResponderEvent } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import {
  accountDisplayBalance,
  accountSubtitle,
  formatCardUsage,
  hasCardLimit,
  needsReconnect,
  type AccountWithInstitution,
} from '@mintea/core';

import { useTheme } from '../lib/theme';
import { Badge, Money, Row } from './ui';

const marks = {
  depository: { icon: 'wallet-outline', surface: 'bg-mint-50 dark:bg-mint-950', light: '#006342', dark: '#76E6AF' },
  credit: { icon: 'card-outline', surface: 'bg-[#FCEDED] dark:bg-[#40282B]', light: '#A24648', dark: '#F5B4B5' },
  investment: { icon: 'trending-up-outline', surface: 'bg-[#F2EEFF] dark:bg-[#332E48]', light: '#614C9D', dark: '#C8B6FF' },
  real_estate: { icon: 'home-outline', surface: 'bg-[#FCF0DF] dark:bg-[#392D22]', light: '#9F5510', dark: '#FAD49B' },
  loan: { icon: 'document-text-outline', surface: 'bg-[#F6EBF9] dark:bg-[#3B2843]', light: '#88469C', dark: '#EAB0FF' },
  other: { icon: 'layers-outline', surface: 'bg-[#E6F2FC] dark:bg-[#193044]', light: '#256294', dark: '#98D4FF' },
} as const;

const detail = 'text-xs leading-4 text-ink-600 dark:text-ink-400 sm:text-sm';

export function AccountRow({
  account,
  label = account.name,
  ref,
  onPress,
  subtitle: subtitleOverride,
}: {
  account: AccountWithInstitution;
  label?: string;
  ref?: Ref<View>;
  onPress?: (event: GestureResponderEvent) => void;
  /** Replaces the institution line — a property shows its address instead. */
  subtitle?: string;
}) {
  const { isDark } = useTheme();
  const { cents, isOwed } = accountDisplayBalance(account);
  const usage = account.type === 'credit' && !account.is_asset && hasCardLimit(account) && Number.isSafeInteger(cents)
    ? `${formatCardUsage(isOwed ? BigInt(cents) : 0n, BigInt(account.limit_cents))} used`
    : null;
  const connectionNotice = account.institution?.unsupported ? 'Unsupported' : needsReconnect(account) ? 'Needs attention' : null;
  const mark = marks[account.type] ?? marks.other;
  const subtitle = [
    subtitleOverride ?? accountSubtitle(account),
    usage,
    account.visibility === 'family' ? 'Family' : 'Private',
  ].filter(Boolean).join(' · ');

  return (
    <Row ref={ref} onPress={onPress} className="sm:py-3.5">
      <View aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants" className={`h-9 w-9 shrink-0 items-center justify-center rounded-xl sm:h-10 sm:w-10 ${mark.surface}`}>
        <Ionicons name={mark.icon} size={20} color={isDark ? mark.dark : mark.light} accessible={false} />
      </View>

      <View className="min-w-0 flex-1 gap-1">
        <View className="flex-row flex-wrap items-start justify-between gap-x-2 gap-y-1">
          <Text className="min-w-[96px] flex-1 text-sm font-semibold leading-5 sm:min-w-[112px] text-ink-900 dark:text-ink-50 sm:text-base">
            {label}
          </Text>
          <Money cents={cents} currency={account.currency} size="sm" className="max-w-full leading-5 sm:text-base" />
        </View>
        <View className="flex-row items-start justify-between gap-2">
          <Text className={`min-w-0 flex-1 ${detail}`}>{subtitle}</Text>
          {!account.is_asset && cents > 0 ? <Text className={detail}>{isOwed ? 'Owed' : 'Credit'}</Text> : null}
        </View>
        {connectionNotice || account.is_hidden || !account.include_in_net_worth ? <View className="flex-row flex-wrap items-center gap-x-2 gap-y-1">
          {connectionNotice ? <Badge label={connectionNotice} tone="warning" /> : null}
          {account.is_hidden ? <Badge label="Hidden" /> : null}
          {!account.include_in_net_worth ? <Badge label="Excluded from net worth" /> : null}
        </View> : null}
      </View>
    </Row>
  );
}
