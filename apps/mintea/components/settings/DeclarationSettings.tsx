import { useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { useIsFocused } from 'expo-router';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useAuth } from '../../lib/auth';
import { readSignupDeclaration, withdrawSignupDeclaration } from '../../lib/accountDeclaration';
import { Button, Card, ErrorNotice } from '../ui';
import { SettingsDisclosure, type SettingsPanelProps } from './SettingsLinks';
import { settingsTopics } from './settingsCatalog';

const body = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const topicKey = 'declaration';

function DeclarationReview({ disabled }: { disabled: boolean }) {
  const reader = useAuth();
  const { sessionScope, queryViewer, isCurrentSession } = reader;
  const [review, setReview] = useState<object | null>(null);
  const writing = useRef(false);
  const state = useQuery({
    queryKey: ['signup-declaration', queryViewer],
    queryFn: async ({ signal }) => ({ scope: sessionScope, value: await readSignupDeclaration(reader, signal) }),
    gcTime: 0, structuralSharing: false, staleTime: 0, refetchOnMount: 'always', retry: false,
  });
  const withdraw = useMutation({
    mutationKey: ['settings', 'withdraw-declaration'], retry: false, networkMode: 'always', gcTime: 0,
    meta: { shareChanges: false },
    mutationFn: async () => {
      if (review !== sessionScope) throw new Error('Review your current declaration.');
      await withdrawSignupDeclaration(reader);
    },
    onSettled: () => { writing.current = false; },
  });
  const saved = state.isSuccess && state.isFetchedAfterMount && state.data?.scope === sessionScope ? state.data.value : null;
  const reviewed = review === sessionScope;
  if (reviewed && withdraw.isError) return <ErrorNotice
    message="We couldn’t confirm withdrawal. Check the saved declaration before trying again."
    onRetry={() => { setReview(null); withdraw.reset(); void state.refetch(); }} />;
  if ((reviewed && withdraw.isSuccess) || saved === 'withdrawn') {
    return <Text className={body} accessibilityLiveRegion="polite" aria-live="polite">
      Declaration withdrawn. We keep the original statement and withdrawal date with your account. You can still sign in, export or delete your data. Manage bank connections and email separately.
    </Text>;
  }
  if (state.isPaused || state.isError) return <ErrorNotice message="Couldn’t check your declaration. Reconnect and try again."
    onRetry={() => { setReview(null); void state.refetch(); }} />;
  if (!saved || state.isFetching && !withdraw.isPending) return <Text className={body}>Checking your declaration…</Text>;
  if (saved === 'none') return <Text className={body}>
    There’s no signup declaration on this account. If you’ve moved or need a correction, contact us through Privacy policy.
  </Text>;
  return <>
    <Text className={body}>When you joined, you confirmed you were at least 18 and a legal adult in the region you selected.</Text>
    <Text className="font-semibold text-ink-950 dark:text-ink-50">{saved === 'US' ? 'United States' : 'Canada outside Québec'}</Text>
    <Text className={body}>If you’ve moved or made a mistake, withdraw this declaration without giving us your new address. Use Privacy policy to request a correction.</Text>
    {reviewed ? <>
      <Text className={body} accessibilityLiveRegion="polite" aria-live="polite">
        We’ll mark your statement withdrawn and keep it with the withdrawal date. You can’t undo this here. Your account, bank permissions and email choices stay unchanged.
      </Text>
      <View className="flex-row flex-wrap justify-end gap-2">
        <Button label="Cancel" disabled={withdraw.isPending} variant="ghost" onPress={() => setReview(null)} />
        <Button label="Confirm withdrawal" disabled={disabled || withdraw.isPending} loading={withdraw.isPending}
          onPress={() => {
            if (disabled || writing.current || !reviewed || !isCurrentSession()) return;
            writing.current = true;
            withdraw.mutate();
          }} />
      </View>
    </> : <Button label="Review withdrawal" variant="secondary" disabled={disabled}
      onPress={() => { if (!disabled && isCurrentSession()) setReview(sessionScope); }} />}
  </>;
}

export function DeclarationSettings({ disabled, topic, onTopic, targetRef }: SettingsPanelProps & { disabled: boolean }) {
  const { queryViewer, session, mfaStatus, sessionScope } = useAuth();
  const focused = useIsFocused();
  const expanded = topic === topicKey;
  const [panel, setPanel] = useState({ scope: sessionScope, sequence: 0 });
  // Remount the private review even on a same-account reauthentication.
  if (panel.scope !== sessionScope) {
    setPanel({ scope: sessionScope, sequence: panel.sequence + 1 });
    return null;
  }
  return <Card className="overflow-hidden">
    <SettingsDisclosure {...settingsTopics.declaration} expanded={expanded} disabled={disabled}
      targetRef={expanded ? targetRef : undefined} onToggle={() => onTopic(expanded ? null : topicKey)}>
      {focused && queryViewer && session && mfaStatus === 'ready'
        ? <DeclarationReview key={panel.sequence} disabled={disabled} />
        : <Text className={body}>Verify your sign-in to review your declaration.</Text>}
    </SettingsDisclosure>
  </Card>;
}
