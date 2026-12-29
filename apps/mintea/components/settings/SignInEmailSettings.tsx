import { useEffect, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { useMutation } from '@tanstack/react-query';

import { AuthActionError, useAuth } from '../../lib/auth';
import { validateAuthEmail } from '../../lib/authFlow';
import type { SignInEmailStatus } from '../../lib/signInEmailChange';
import { useInlineFocus } from '../../lib/useInlineFocus';
import { Button, ErrorNotice, Field } from '../ui';
import type { SetSignInEmailDraft, SignInEmailDraft } from './settingsDrafts';
import { settingsAuthMailKey } from './settingsMutations';

type Props = {
  disabled: boolean;
  draft?: SignInEmailDraft;
  onDraft: SetSignInEmailDraft;
};
const body = 'text-sm leading-5 text-ink-600 dark:text-ink-300 web:[overflow-wrap:anywhere]';

export function SignInEmailSettings(props: Props) {
  const { session, sessionScope, canChangeSignInEmail, retainingSession } = useAuth();
  const [panel, setPanel] = useState(() => ({ scope: sessionScope, revision: 0, eligible: canChangeSignInEmail }));
  if (panel.scope !== sessionScope) {
    setPanel({ scope: sessionScope, revision: panel.revision + 1, eligible: canChangeSignInEmail });
    return null;
  }
  const eligible = retainingSession ? panel.eligible : canChangeSignInEmail;
  if (eligible !== panel.eligible) setPanel({ ...panel, eligible });

  return (
    <>
      {session?.user.email ? <Text selectable className="text-base font-semibold text-ink-950 dark:text-ink-50 web:[overflow-wrap:anywhere]">
        {session.user.email}
      </Text> : null}
      <Text className={body}>Family members can see your sign-in email in People, even if you set a display name.</Text>
      {eligible ? <ChangeEmail key={panel.revision} {...props} /> : !retainingSession ? (
        <Text className={body}>
          Email changes aren’t available here. When available, this feature requires a Mintea account that signs in only with email.
        </Text>
      ) : null}
    </>
  );
}

function ChangeEmail({ disabled: settingsBusy, draft, onDraft }: Props) {
  const { sessionScope, retainingSession, checkSignInEmail, requestSignInEmailChange } = useAuth();
  const disabled = settingsBusy || retainingSession;
  const [status, setStatus] = useState<SignInEmailStatus | null>(null);
  const [checking, setChecking] = useState(true);
  const [checkError, setCheckError] = useState(false);
  const [revision, setRevision] = useState(0);
  const [editing, setEditing] = useState(() => Boolean(draft && draft.sessionScope === sessionScope));
  const focus = useInlineFocus<'change-email'>();
  const submitted = useRef<{ draft: SignInEmailDraft; reviewed: SignInEmailStatus; origin: Element | null } | null>(null);
  const scopedDraft = draft?.sessionScope === sessionScope ? draft : undefined;
  const email = scopedDraft?.value ?? '';
  const validation = email.trim() ? validateAuthEmail(email) : undefined;

  useEffect(() => {
    if (retainingSession) return;
    let active = true;
    setChecking(true);
    setCheckError(false);
    void checkSignInEmail().then((result) => {
      if (active) setStatus(result);
    }).catch(() => {
      if (active) {
        setCheckError(true);
        setStatus(null);
      }
    }).finally(() => {
      if (active) setChecking(false);
    });
    return () => { active = false; };
  }, [checkSignInEmail, retainingSession, revision]);

  const request = useMutation({
    mutationKey: settingsAuthMailKey,
    networkMode: 'always',
    retry: false,
    gcTime: 0,
    meta: { shareChanges: false },
    mutationFn: async () => {
      const attempt = submitted.current;
      if (!attempt) return;
      const next = await requestSignInEmailChange(attempt.draft.value, attempt.reviewed);
      focus.request('change-email', attempt.origin);
      setStatus(next);
      setEditing(false);
      onDraft(undefined, attempt.draft);
    },
    onSettled: () => { submitted.current = null; },
  });
  const checkUnavailable = disabled || checking || request.isPending;
  const changeUnavailable = checkUnavailable || !status;

  function send() {
    if (disabled || checking || submitted.current || !status || !scopedDraft || validateAuthEmail(email)) return;
    submitted.current = { draft: scopedDraft, reviewed: status, origin: focus.captureOrigin() };
    request.mutate();
  }

  return (
    <>
      <Text className={body}>
        Confirm from both inboxes. Keep using your current address until both confirmations are complete.
      </Text>
      <Text className={body}>
        Once your address changes, all four optional alert email topics turn off. They stay off if you change back.
        Review them in Alerts → Preferences.
      </Text>
      {status?.pendingEmail ? (
        <View className="gap-1 rounded-2xl bg-mint-50 p-3 dark:bg-mint-950">
          <Text accessibilityLiveRegion="polite" aria-live="polite" selectable
            className="text-sm font-semibold leading-5 text-mint-900 dark:text-mint-200 web:[overflow-wrap:anywhere]">
            Awaiting confirmation for {status.pendingEmail}
          </Text>
          {editing ? <Text className={body}>Sending new emails replaces the pending request.</Text> : null}
        </View>
      ) : !checking && status && revision > 0 ? (
        <Text accessibilityLiveRegion="polite" aria-live="polite" className={body}>No email change is pending.</Text>
      ) : null}
      {checkError ? <ErrorNotice message="Couldn’t check your sign-in email. Check email status to try again." /> : null}
      {request.isError ? <ErrorNotice message={request.error instanceof AuthActionError ? request.error.message
        : 'Couldn’t send confirmation emails. Check both inboxes before trying again.'} /> : null}
      {editing ? (
        <Field label="New email address" value={email} error={validation} autoFocus
          onChangeText={(value) => { if (!disabled && !submitted.current) onDraft(value ? { value, sessionScope } : undefined); }}
          autoComplete="email" keyboardType="email-address" autoCapitalize="none" autoCorrect={false} spellCheck={false}
          maxLength={254} editable={!disabled && !request.isPending} />
      ) : null}
      <View className="flex-row flex-wrap gap-2">
        {editing ? <>
          <Button label={email ? 'Discard address' : 'Cancel'} variant="ghost" disabled={disabled || request.isPending} onPress={() => {
            if (disabled || submitted.current) return;
            focus.request('change-email');
            setEditing(false);
            if (scopedDraft) onDraft(undefined, scopedDraft);
            request.reset();
          }} />
          <Button label="Send confirmation emails" loading={request.isPending}
            disabled={disabled || checking || !status || !email.trim() || Boolean(validation)} onPress={send} />
        </> : (
          <Button ref={changeUnavailable ? undefined : focus.target('change-email')}
            label={status?.pendingEmail ? 'Request another change' : 'Change sign-in email'} variant="secondary"
            disabled={changeUnavailable} onPress={() => { request.reset(); setEditing(true); }} />
        )}
        <Button label="Check email status" variant="ghost" loading={checking} disabled={checkUnavailable}
          onPress={() => {
            if (checkUnavailable || submitted.current) return;
            request.reset();
            setRevision((current) => current + 1);
          }} />
      </View>
    </>
  );
}
