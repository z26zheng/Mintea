import { useEffect, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { useMutation } from '@tanstack/react-query';
import { useIsFocused } from 'expo-router';

import { AuthActionError, useAuth } from '../../lib/auth';
import { useInlineFocus } from '../../lib/useInlineFocus';
import { Button, Card, ErrorNotice } from '../ui';
import { SettingsDisclosure, type SettingsPanelProps } from './SettingsLinks';
import { settingsTopics } from './settingsCatalog';

const topicKey = 'other-sessions';
const { label, detail, icon } = settingsTopics[topicKey];
const body = 'text-sm leading-5 text-ink-600 dark:text-ink-300 web:[overflow-wrap:anywhere]';

export function OtherSessionsSettings({ topic, onTopic, targetRef, disabled }: SettingsPanelProps & { disabled: boolean }) {
  const { session, sessionScope, mfaStatus, signOutOtherSessions } = useAuth();
  const [reviewedScope, setReviewedScope] = useState<object | null>(null);
  const focused = useIsFocused();
  const focus = useInlineFocus<'result'>();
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
    if (!expanded || !focused || reviewedScope !== sessionScope) {
      focus.cancel();
      setReviewedScope(null);
    }
  }, [expanded, focused, reviewedScope, sessionScope]);
  const complete = reviewedScope === sessionScope && exit.isSuccess;
  const error = reviewedScope === sessionScope && exit.isError ? exit.error : null;
  const unavailable = disabled || !session || mfaStatus !== 'ready';
  const email = session?.user.email?.trim();

  function confirm() {
    if (unavailable || !focused || !expanded || submitting.current || complete) return;
    submitting.current = true;
    focus.request('result');
    setReviewedScope(sessionScope);
    exit.mutate();
  }

  return (
    <Card className="overflow-hidden">
      <SettingsDisclosure label={label} detail={detail} icon={icon} targetRef={expanded ? targetRef : undefined}
        expanded={expanded} disabled={disabled || exit.isPending} onToggle={() => onTopic(expanded ? null : topicKey)}>
        {(close) => (
          <>
            {session ? <Text selectable={Boolean(email)} className={body}>{email || 'Current Mintea account'}</Text> : null}
            <Text className={body}>This sign-in and any tabs that share it stay active. Other devices may still open Mintea until their current access expires.</Text>
            {error ? <ErrorNotice message={error instanceof AuthActionError ? error.message
              : 'Couldn’t confirm that other devices signed out. Try again.'} /> : null}
            {complete ? (
              <Text className={body} accessibilityLiveRegion="polite" aria-live="polite">
                Other devices will need to sign in again. You’re still signed in here.
              </Text>
            ) : null}
            <View className="flex-row flex-wrap justify-end gap-2">
              <Button ref={complete && focused ? focus.target('result') : undefined}
                label={complete ? 'Done' : 'Cancel'} variant="ghost" disabled={exit.isPending} onPress={() => {
                if (submitting.current) return;
                exit.reset();
                setReviewedScope(null);
                close();
              }} />
              {complete ? (
                <Button label="Sign out here too" accessibilityHint="Opens the sign-out and account switch options for this sign-in."
                  disabled={unavailable} onPress={() => {
                    if (unavailable || !focused || !expanded || submitting.current) return;
                    exit.reset();
                    setReviewedScope(null);
                    onTopic('session');
                  }} />
              ) : <Button ref={error && focused ? focus.target('result') : undefined}
                label="Confirm sign-out" accessibilityLabel="Confirm sign-out on other devices"
                disabled={unavailable} loading={exit.isPending} onPress={confirm} />}
            </View>
          </>
        )}
      </SettingsDisclosure>
    </Card>
  );
}
