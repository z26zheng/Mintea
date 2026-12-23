import { useEffect, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { useMutation } from '@tanstack/react-query';

import { AuthActionError, useAuth } from '../../lib/auth';
import { Button, Card, ErrorNotice } from '../ui';
import { SettingsDisclosure, type SettingsPanelProps } from './SettingsLinks';
import { settingsTopics } from './settingsCatalog';

const topicKey = 'other-sessions';
const { label, detail, icon } = settingsTopics[topicKey];
const body = 'text-sm leading-5 text-ink-600 dark:text-ink-300 web:[overflow-wrap:anywhere]';

export function OtherSessionsSettings({ topic, onTopic, targetRef, disabled }: SettingsPanelProps & { disabled: boolean }) {
  const { session, sessionScope, mfaStatus, signOutOtherSessions } = useAuth();
  const [reviewedScope, setReviewedScope] = useState<object | null>(null);
  const submitting = useRef(false);
  const exit = useMutation({
    mutationKey: ['auth', topicKey],
    mutationFn: () => signOutOtherSessions(),
    networkMode: 'always', retry: false, gcTime: 0,
    meta: { shareChanges: false },
    onSettled: () => { submitting.current = false; },
  });
  const expanded = topic === topicKey;
  // The disclosure can close through its heading or when another topic opens.
  // A past confirmation says nothing about sessions created since then.
  useEffect(() => {
    if (!expanded) setReviewedScope(null);
  }, [expanded]);
  const complete = reviewedScope === sessionScope && exit.isSuccess;
  const error = reviewedScope === sessionScope && exit.isError ? exit.error : null;
  const unavailable = disabled || !session || mfaStatus !== 'ready';

  function confirm() {
    if (unavailable || !expanded || submitting.current || complete) return;
    submitting.current = true;
    setReviewedScope(sessionScope);
    exit.mutate();
  }

  return (
    <Card className="overflow-hidden">
      <SettingsDisclosure label={label} detail={detail} icon={icon} targetRef={expanded ? targetRef : undefined}
        expanded={expanded} disabled={disabled || exit.isPending} onToggle={() => onTopic(expanded ? null : topicKey)}>
        {(close) => (
          <>
            {session?.user.email ? <Text selectable className={body}>{session.user.email}</Text> : null}
            <Text className={body}>This sign-in and any tabs that share it stay active. Other devices may still open Mintea until their current access expires.</Text>
            {error ? <ErrorNotice message={error instanceof AuthActionError ? error.message
              : 'Couldn’t confirm that other devices signed out. Try again.'} /> : null}
            {complete ? <Text className={body} accessibilityLiveRegion="polite" aria-live="polite">Other devices will need to sign in again.</Text> : null}
            <View className="flex-row flex-wrap justify-end gap-2">
              <Button label={complete ? 'Done' : 'Cancel'} variant="ghost" disabled={exit.isPending} onPress={() => {
                if (submitting.current) return;
                exit.reset();
                setReviewedScope(null);
                close();
              }} />
              {!complete ? <Button label="Confirm sign-out" accessibilityLabel="Confirm sign-out on other devices"
                disabled={unavailable} loading={exit.isPending} onPress={confirm} /> : null}
            </View>
          </>
        )}
      </SettingsDisclosure>
    </Card>
  );
}
