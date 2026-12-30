import { type ComponentProps, type ReactNode, type Ref } from 'react';
import { Pressable, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import Svg, { Path } from 'react-native-svg';
import { accountDisplayBalance, formatMoney, type AccountWithInstitution } from '@mintea/core';
import { useTheme } from '../lib/theme';

const lines = Array.from({ length: 12 }, (_, index) =>
  `M ${index * 9 + 5} 148 C 50 ${62 - index * 3} 171 ${154 - index * 8} 208 -26`);

export function AccountSummary({ account, accountLabel, children }: {
  account: AccountWithInstitution; accountLabel: string; children: ReactNode;
}) {
  const { cents, isOwed } = accountDisplayBalance(account);
  const linked = Boolean(account.plaid_item_id || account.plaid_account_id);
  const label = !account.is_asset && account.current_balance_cents > 0 ? 'Credit balance'
    : isOwed ? linked ? 'Amount owed' : 'Currently owed' : account.type === 'depository' && account.current_balance_cents < 0
      ? 'Overdrawn balance' : linked ? 'Last available balance' : 'Current balance';
  const value = Number.isSafeInteger(cents) ? formatMoney(cents, { currency: account.currency }) : 'Balance unavailable';
  const size = value.length > 16 ? 'text-xl sm:text-3xl' : value.length > 11 ? 'text-2xl sm:text-4xl' : 'text-[32px] sm:text-[40px]';
  return (
    <View className="mb-5 overflow-hidden rounded-[22px] border border-ink-200 bg-white dark:border-ink-800 dark:bg-ink-900">
      <View className="overflow-hidden bg-mint-900 px-5 py-4 dark:bg-mint-950 sm:px-6 sm:py-5">
        <View aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants" pointerEvents="none"
          className="absolute bottom-0 right-0">
          <Svg width={210} height={132} viewBox="0 0 210 132">
            {lines.map((d) => <Path key={d} d={d} fill="none" stroke="#BDE39B" strokeWidth={1.2} opacity={0.14} />)}
          </Svg>
        </View>
        <Text className="text-sm font-medium text-mint-100 web:[overflow-wrap:anywhere] sm:text-base">{accountLabel}</Text>
        <Text className={`my-1 max-w-full font-semibold tabular-nums tracking-tight text-white web:[overflow-wrap:anywhere] ${size}`}>{value}</Text>
        <Text className="text-xs leading-5 text-mint-100 web:[overflow-wrap:anywhere] sm:text-sm">
          {label} · {account.currency}{account.institution?.name ? ` · ${account.institution.name}` : ''}
        </Text>
        {linked && Number.isSafeInteger(cents) ? (
          <Text className="mt-1 text-xs leading-5 text-mint-100 sm:text-sm">Check your bank for its current balance.</Text>
        ) : null}
      </View>
      <View className="flex-row flex-wrap items-stretch justify-center gap-1 p-1.5">{children}</View>
    </View>
  );
}

export function AccountShortcut({ ref, label, title, icon, disabled, onPress }: {
  ref?: Ref<View>;
  label: string;
  title: string;
  icon: ComponentProps<typeof Ionicons>['name'];
  disabled?: boolean;
  onPress: () => void;
}) {
  const { colors } = useTheme();
  return (
    <Pressable ref={ref} accessibilityRole="button" accessibilityLabel={title} accessibilityState={{ disabled }}
      disabled={disabled} onPress={onPress}
      className="min-h-[60px] min-w-[80px] flex-1 items-center justify-center gap-1 rounded-2xl px-1 py-2 hover:bg-mint-50 active:bg-mint-100 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-500 dark:hover:bg-ink-800 dark:active:bg-mint-950 sm:min-h-12 sm:flex-row sm:gap-2">
      <Ionicons name={icon} size={20} color={colors.accent} accessible={false} aria-hidden />
      <Text className="shrink text-center text-xs font-semibold text-ink-800 dark:text-ink-100 sm:text-sm">{label}</Text>
    </Pressable>
  );
}
