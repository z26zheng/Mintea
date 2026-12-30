import { useId, useState } from 'react';
import { Platform, Pressable, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import Ionicons from '@expo/vector-icons/Ionicons';
import type { PlaidDisconnectMode } from '@mintea/core';

import { moveInlineRadio } from '../../lib/choiceKeyboard';
import { useTheme } from '../../lib/theme';
import { usePlaidExchangeReview } from '../../lib/usePlaidConnect';
import { BankAvailability } from '../BankAvailability';
import { Button } from '../ui';

const options = [
  {
    mode: 'keep',
    title: 'Keep accounts',
    detail: 'Keep balances, history and sharing settings. Manual balance edits require a supported currency. Other balances keep their last saved value. Pending charges stay pending.',
  },
  {
    mode: 'remove',
    title: 'Remove accounts from reports',
    detail: 'Archive accounts and their activity for everyone. They will disappear from lists, reports and future exports. This can’t be undone in Mintea.',
  },
] as const;

export function DisconnectBank({
  busy, submitting, onCancel, onConfirm, lastAccount, lastAccountLabel, connectionLabel, headingLevel = 2,
}: {
  busy: boolean;
  submitting: boolean;
  onCancel: () => void;
  onConfirm: (mode: PlaidDisconnectMode) => void;
  lastAccount?: boolean;
  lastAccountLabel?: string;
  connectionLabel?: string;
  headingLevel?: 2 | 4;
}) {
  const descriptionId = useId();
  const web = Platform.OS === 'web';
  const [mode, setMode] = useState<PlaidDisconnectMode>('keep');
  const router = useRouter();
  const { colors } = useTheme();
  const { checkAvailability } = usePlaidExchangeReview();
  return (
    <View className="gap-3">
      <View className="gap-1">
        <Text accessibilityRole="header" aria-level={headingLevel} className="text-lg font-semibold tracking-tight text-ink-900 dark:text-ink-50">
          {connectionLabel ? `Disconnect ${connectionLabel}?` : 'Disconnect this bank?'}
        </Text>
        <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300 web:[overflow-wrap:anywhere]">
          {lastAccount
            ? `${lastAccountLabel ?? 'This'} is the last account on this connection. Disconnecting stops bank updates.`
            : 'All accounts on this connection will stop syncing, including any hidden accounts.'}
          {' '}Your accounts at the bank stay open. This login may still count toward a household connection limit.
        </Text>
        {checkAvailability ? <BankAvailability check={checkAvailability} automatic disabled={submitting} /> : null}
      </View>
      <View accessibilityRole="radiogroup" accessibilityLabel="What to do with these accounts" className="gap-2"
        {...(web ? { onKeyDown: moveInlineRadio } : {})}>
        {options.map((option) => {
          const selected = mode === option.mode;
          const detailId = `${descriptionId}-${option.mode}`;
          return (
            <Pressable key={option.mode} accessibilityRole="radio" disabled={busy}
              accessibilityLabel={option.title} accessibilityHint={option.detail}
              aria-describedby={web ? detailId : undefined} tabIndex={web ? (selected && !busy ? 0 : -1) : undefined}
              accessibilityState={{ checked: selected, disabled: busy }} aria-checked={selected}
              onPress={() => setMode(option.mode)}
              className={`flex-row items-start gap-3 rounded-2xl border p-3 focus-visible:ring-2 focus-visible:ring-mint-600 ${selected
                ? 'border-mint-600 bg-mint-50 dark:border-mint-400 dark:bg-mint-950'
                : 'border-ink-200 hover:bg-ink-50 dark:border-ink-700 dark:hover:bg-ink-800'}`}>
              <Ionicons name={selected ? 'radio-button-on' : 'radio-button-off'} accessible={false} aria-hidden
                color={selected ? colors.accent : colors.textMuted} size={20} />
              <View className="min-w-0 flex-1 gap-1">
                <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">{option.title}</Text>
                <Text nativeID={web ? detailId : undefined} className="text-sm leading-5 text-ink-600 dark:text-ink-300">{option.detail}</Text>
              </View>
            </Pressable>
          );
        })}
      </View>
      <View className="flex-row flex-wrap items-center justify-end gap-2">
        <Button label="Export first" variant="ghost" disabled={busy} onPress={() => router.push('/export')} />
        <Button label="Cancel" variant="secondary" disabled={busy} onPress={onCancel} />
        <Button label={mode === 'keep' ? 'Disconnect and keep' : 'Disconnect and archive'}
          variant={mode === 'keep' ? 'primary' : 'danger'} disabled={busy} loading={submitting} onPress={() => onConfirm(mode)} />
      </View>
    </View>
  );
}
