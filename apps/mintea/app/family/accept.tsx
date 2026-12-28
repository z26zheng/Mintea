import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { Redirect, useIsFocused, useLocalSearchParams, useNavigation, useRouter } from 'expo-router';
import { AccessibilityInfo, Platform, ScrollView, Text, View } from 'react-native';
import { onlineManager, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  acceptReviewedFamilyInvitation, fetchProfile, formatMonthLabel, previewFamilyInvitation,
  type FamilyInvitationReview, type FamilyJoinBlocker,
} from '@mintea/core';

import { isSupabaseConfigured } from '../../lib/supabase';
import { useDismiss } from '../../lib/useDismiss';
import { useAuth, useClient } from '../../lib/auth';
import { useAccountAccess } from '../../lib/accountAccessBoundary';
import { PendingVerification } from '../../components/auth/VerificationExit';
import { FAMILY_SWITCH_RESUME, familyInviteDestination, familyInviteFromLinkParams, familySwitchDestination, normalizeInviteToken, readFamilyInvitationInput } from '../../lib/authFlow';
import { withRequestDeadline } from '../../lib/requestDeadline';
import { SessionSettings } from '../../components/settings/SessionSettings';
import { preparePlanningForFamilyJoin } from '../../lib/usePlanningWorkspace';
import { familyInvitationsOpen } from '../../lib/familyLaunchScope';
import {
  Button,
  Card,
  ErrorNotice,
  Field,
  IconBadge,
  Loading,
  ModalHeader,
  Screen,
} from '../../components/ui';

const detail = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const heading = 'text-sm font-semibold text-ink-900 dark:text-ink-50';
const blockerMessages: Record<FamilyJoinBlocker, string> = {
  financial_activity: 'Your current family has accounts or transaction history, including removed accounts.',
  bank_connections: 'Your current family has a bank connection or a setup to review. Check Bank connections. Contact Mintea support if setup stays unresolved or you can’t find it there.',
  transaction_settings: 'Your current family has transaction rules, merchants, or tags.',
  budget_plans: 'Your current family has saved category budgets, monthly caps, or irregular targets.',
  tag_plans: 'Your current family has plans for existing tags.',
  orphan_tag_plans: 'Caps for deleted tags are still saved. For each affected month, open Budget → Tag plans and look for Unavailable tag. If you no longer need the cap, choose Remove plan.',
  family_goals: 'You have an open shared goal. If you want to end sharing, open Plan → Savings → Family goals and choose Stop sharing.',
  bill_plans: 'Your current family has saved bill plans.',
  retained_records: 'Your current family has other records that stay with this family.',
  open_invitations: 'Your current family has outstanding invitations. You can review them in Family → Invitations.',
  renamed_household: 'Your current family has a custom name. Only the original signup household can be replaced.',
  custom_categories: 'Your current family’s categories differ from the signup defaults.',
  already_member: 'You already belong to the inviting family.',
  different_environment: 'These families use different bank environments. One uses Plaid Sandbox and the other uses live connections.',
  current_membership: 'Joining requires a signup household where you are the only member and the owner.',
  membership_change: 'A family membership change is in progress. Check the invitation again when it finishes.',
};

function invitationToken(input: string) {
  return readFamilyInvitationInput(input, {
    localBrowser: Platform.OS === 'web' && typeof window !== 'undefined' ? window.location.origin : undefined,
    authUrl: process.env.EXPO_PUBLIC_SUPABASE_URL,
    siteUrl: process.env.EXPO_PUBLIC_MINTEA_SITE_URL,
    previewOrigin: process.env.EXPO_PUBLIC_MINTEA_WEB_ORIGIN,
  });
}

type PreviewRequest = { token: string; isCurrent: () => boolean; sameSession: () => boolean; controller: AbortController };
type ConfirmedJoin = { familyName: string; sessionScope: object; sameSession: () => boolean };
type JoinRequest = {
  token: string;
  isCurrent: () => boolean;
  review: FamilyInvitationReview;
  userId: string;
  sameSession: () => boolean;
  sameReview: () => boolean;
};

class JoinUnconfirmed extends Error {
  constructor() {
    super('Couldn’t confirm whether you joined. Choose Check join status before trying again.');
  }
}

function invitationError(error: unknown): string | undefined {
  const code = error instanceof Error && 'code' in error ? error.code : undefined;
  if (code === '22023') return 'This invitation is unavailable. Use the invited email or ask the sender for a new link.';
  if (code === '42501') return 'Verify your sign-in and check the invitation again.';
  if (code === '40001') return 'Your join review changed. Check the invitation again before joining.';
}

type FamilyHandoff = NonNullable<ReturnType<typeof useAuth>['familySwitch']>;

function AcceptFamilyInvitation({ initialToken, switchReview, pastedHandoff, invalidLink, confirmReplacement }: {
  initialToken: string; switchReview: boolean; pastedHandoff: boolean; invalidLink: boolean;
  confirmReplacement: (invitation: FamilyHandoff) => void;
}) {
  const client = useClient();
  const router = useRouter();
  const navigation = useNavigation();
  const dismiss = useDismiss('/(tabs)/dashboard');
  const focused = useIsFocused();
  const queryClient = useQueryClient();
  const monitor = useAccountAccess()?.monitor;
  const { authTask, isCurrentSession, session, sessionScope, switchFamilyAccount } = useAuth();
  const [token, setToken] = useState(initialToken);
  const [error, setError] = useState<string | null>(null);
  const [review, setReview] = useState<FamilyInvitationReview | null>(null);
  const [confirmedJoin, setConfirmedJoin] = useState<ConfirmedJoin | null>(null);
  const [checkStatus, setCheckStatus] = useState(false);
  const [inputRevision, setInputRevision] = useState(0);
  const [leaving, setLeaving] = useState(false);
  const reviewed = useRef<FamilyInvitationReview | null>(null);
  const pendingPreview = useRef<PreviewRequest | null>(null);
  const submitting = useRef(false);
  const active = useRef<object | null>(focused ? {} : null);
  const latestInputRevision = useRef(0);
  const latestSession = useRef(sessionScope);
  const joinedTitle = useRef<Text>(null);
  const validToken = invitationToken(token);
  const original = normalizeInviteToken(initialToken);
  const pasted = pastedHandoff || validToken !== original;
  const isActiveSession = () => navigation.isFocused() && active.current !== null && latestSession.current === sessionScope;
  const isCurrent = () => isActiveSession() && latestInputRevision.current === inputRevision;
  const joined = focused && confirmedJoin?.sessionScope === sessionScope && confirmedJoin.sameSession() ? confirmedJoin : null;

  useLayoutEffect(() => {
    if (!joined || !joinedTitle.current) return;
    if (Platform.OS === 'web') joinedTitle.current.focus();
    else AccessibilityInfo.sendAccessibilityEvent(joinedTitle.current, 'focus');
  }, [joined]);

  function bindSession(userId: string) {
    const epoch = authTask.getEpoch();
    return () => latestSession.current === sessionScope && authTask.isUser(userId) &&
      authTask.getEpoch() === epoch && isCurrentSession();
  }

  const preview = useMutation({
    mutationFn: (request: PreviewRequest) => {
      if (pendingPreview.current !== request || !request.isCurrent()) throw new Error('Check your invitation and try again.');
      if (!onlineManager.isOnline()) throw new Error('Reconnect to check the invitation.');
      return withRequestDeadline((signal) => previewFamilyInvitation(client, request.token, signal),
        'Couldn’t check the invitation. Check your connection and try again.', 15_000, request.controller);
    },
    onSuccess: (result, request) => {
      if (pendingPreview.current !== request || !request.isCurrent()) return;
      if (result.status === 'joined') {
        setConfirmedJoin({ familyName: result.target_name, sessionScope, sameSession: request.sameSession });
        setCheckStatus(false);
        void monitor?.verifyAfterMembershipChange();
        return;
      }
      reviewed.current = result;
      setReview(result);
      setCheckStatus(false);
    },
    onError: (caught, request) => {
      if (pendingPreview.current !== request || !request.isCurrent()) return;
      setError(!onlineManager.isOnline() ? 'Reconnect to check the invitation.'
        : invitationError(caught) ?? 'Couldn’t check the invitation. Check your connection and try again.');
    },
    onSettled: (_data, _error, request) => {
      if (pendingPreview.current === request) pendingPreview.current = null;
    },
    networkMode: 'always',
    retry: false,
    gcTime: 0,
    meta: { shareChanges: false },
  });
  const resetPreview = preview.reset;
  const retirePreview = useCallback(() => {
    const request = pendingPreview.current;
    if (!request) return;
    pendingPreview.current = null;
    request.controller.abort();
    resetPreview();
  }, [resetPreview]);

  useLayoutEffect(() => {
    active.current = focused ? {} : null;
    latestSession.current = sessionScope;
    return () => {
      active.current = null;
      retirePreview();
    };
  }, [focused, retirePreview, sessionScope]);

  const accept = useMutation({
    mutationFn: async (request: JoinRequest) => {
      const requireCurrentReview = () => {
        if (!request.isCurrent()) throw new Error('Review the invitation before joining.');
      };
      const requireConnection = () => {
        if (!onlineManager.isOnline()) throw new Error('Reconnect, then check the invitation again before joining.');
      };
      const { review: decision, token: invite, userId } = request;
      if (decision.status !== 'ready' || !decision.revision) {
        throw new Error('Review the invitation before joining.');
      }
      requireCurrentReview();
      requireConnection();
      await withRequestDeadline(async (signal) => {
        const profile = await fetchProfile(client, signal).catch(() => null);
        if (signal.aborted) return;
        requireCurrentReview();
        requireConnection();
        if (!profile) throw new Error('Couldn’t verify your current Family. Check the invitation again.');
        if (profile.id !== userId || profile.household_id !== decision.source_household_id) {
          throw new Error('Your current family changed. Review the invitation again.');
        }
        // Convert any device plans still stored under the original household
        // before moving. The access monitor retains the current in-memory plans.
        await preparePlanningForFamilyJoin(queryClient, profile.id, profile.household_id).catch(() => {
          throw new Error('Couldn’t prepare your saved plans. Open Plan to check them, then review the invitation again.');
        });
      }, 'The invitation review took too long. Check the invitation again before joining.');
      requireCurrentReview();
      requireConnection();
      try {
        const revision = decision.revision;
        const result = await withRequestDeadline((signal) => acceptReviewedFamilyInvitation(client, invite, revision, signal),
          'Couldn’t confirm the Family join.');
        if (typeof result?.household_id !== 'string' || !result.household_id || result.household_id === decision.source_household_id ||
            result.role !== decision.invitation_role) {
          throw new JoinUnconfirmed();
        }
      } catch (error) {
        const rejected = invitationError(error);
        if (rejected) throw new Error(rejected);
        throw new JoinUnconfirmed();
      }
    },
    onSuccess: (_, request) => {
      if (request.isCurrent()) {
        setConfirmedJoin({ familyName: request.review.target_name, sessionScope, sameSession: request.sameSession });
      }
      // Membership can change after the reader leaves this route. Verify the
      // originating workspace, preserving its current personal plans.
      if (request.sameSession()) void monitor?.verifyAfterMembershipChange();
      if (request.sameReview()) {
        reviewed.current = null;
        setReview(null);
      }
    },
    onError: (caught, request) => {
      const unconfirmed = caught instanceof JoinUnconfirmed;
      if (unconfirmed && request.sameSession()) void monitor?.verifyAfterReturn();
      if (!request.sameReview()) return;
      reviewed.current = null;
      setReview(null);
      setCheckStatus(unconfirmed);
      setError(caught.message);
    },
    onSettled: () => { submitting.current = false; },
    networkMode: 'always',
    retry: false,
    gcTime: 0,
  });
  const busy = preview.isPending || accept.isPending || leaving;

  function inspect() {
    if (!session || !validToken || !isCurrent() || submitting.current || pendingPreview.current) return;
    const sameSession = bindSession(session.user.id);
    const request = { token: validToken, sameSession, isCurrent: () => isCurrent() && sameSession(), controller: new AbortController() };
    pendingPreview.current = request;
    reviewed.current = null;
    setReview(null);
    setError(null);
    preview.mutate(request);
  }

  function close() {
    if (!isActiveSession() || submitting.current) return;
    active.current = null;
    retirePreview();
    dismiss();
  }

  async function switchAccount() {
    if (!validToken || submitting.current || !isCurrent()) throw new Error('Check your invitation and try again.');
    submitting.current = true;
    // A read may stall after the user confirms. Retire its callbacks before
    // starting the switch so its response can't affect a later review.
    retirePreview();
    reviewed.current = null;
    setReview(null);
    setCheckStatus(false);
    setError(null);
    setLeaving(true);
    try {
      const invitation = { token: validToken, pasted, from: original };
      if (invalidLink) confirmReplacement(invitation);
      await switchFamilyAccount(invitation, isCurrent);
    } finally {
      submitting.current = false;
      setLeaving(false);
    }
  }

  if (!session) return <Loading />;

  if (joined) return (
    <Screen>
      <ModalHeader title="Family joined" headingLevel={1} onClose={close} />
      <ScrollView contentContainerClassName="flex-grow justify-center p-4 sm:p-6">
        <Card className="w-full max-w-lg gap-3 self-center p-5">
          <IconBadge name="people-outline" size={48} />
          <Text ref={joinedTitle} tabIndex={Platform.OS === 'web' ? -1 : undefined} accessibilityRole="header" aria-level={2}
            accessibilityLiveRegion="polite" className="text-2xl font-bold text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">
            You joined {joined.familyName}
          </Text>
          <Text className={detail}>Find your members and shared accounts in Family.</Text>
          <Button label="Go to dashboard" className="self-start" onPress={() => {
            if (isActiveSession() && joined.sameSession()) router.replace('/(tabs)/dashboard');
          }} />
        </Card>
      </ScrollView>
    </Screen>
  );

  return (
    <Screen>
      <ModalHeader
        title="Join a family"
        headingLevel={1}
        onClose={close}
        closeDisabled={accept.isPending || leaving}
      />
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerClassName="flex-grow justify-center p-4 sm:p-6">
        <View className="w-full max-w-lg self-center">
          <Card className="p-5">
            <IconBadge name="people-outline" size={48} />
            <Text accessibilityRole="header" aria-level={2} className="mt-5 text-2xl font-bold text-ink-900 dark:text-ink-50">
              Review your invitation
            </Text>
            <Text className={`mt-2 ${detail}`}>
              {leaving ? 'Switching accounts…' : `Signed in as ${session.user.email}. Check your invitation and current records before joining.`}
            </Text>
            {switchReview && !initialToken ? <Text className={`mt-2 ${detail}`}>Paste your invitation again to review it with this account.</Text> : null}

            <Field
              label="Invitation link or token"
              value={token}
              onChangeText={(value) => {
                if (!isActiveSession() || submitting.current || pendingPreview.current) return;
                latestInputRevision.current += 1;
                setToken(value);
                setInputRevision(latestInputRevision.current);
                setReview(null);
                setCheckStatus(false);
                setError(null);
                reviewed.current = null;
              }}
              editable={!busy}
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="off"
              spellCheck={false}
              placeholder="Paste the invitation token or full link"
              error={token.trim() && !validToken ? 'Paste a valid invitation link or token.' : undefined}
              className="mt-5"
            />

            <View className="mt-4 flex-row flex-wrap items-start gap-3">
              <Button label={preview.isPending ? 'Checking invitation…' : checkStatus ? 'Check join status' : review ? 'Check again' : 'Check invitation'}
                variant={review ? 'ghost' : 'primary'} onPress={inspect} loading={preview.isPending} disabled={!validToken || busy} />
              <SessionSettings key={inputRevision} hasDrafts={false}
                invitationSwitch={{ enabled: Boolean(validToken) && !accept.isPending && !leaving, mayNeedRepaste: Platform.OS === 'web' && pasted,
                  confirm: switchAccount }} />
            </View>

            {error && !leaving ? <ErrorNotice message={error} /> : null}
            {invalidLink && inputRevision === 0 ? <ErrorNotice message="This invitation link is incomplete or invalid. Paste the full invitation or ask the sender for a new link." /> : null}

            {review && !leaving ? (
              <View className="mt-4 gap-4 border-t border-ink-200 pt-4 dark:border-ink-700">
                <Text accessibilityRole="header" aria-level={3} accessibilityLiveRegion="polite" className="text-lg font-semibold text-ink-900 dark:text-ink-50">
                  Invitation to {review.target_name}
                </Text>
                {review.status === 'blocked' ? (
                  <View className="gap-2 rounded-xl bg-amber-50 p-3 dark:bg-amber-950/40">
                    <Text accessibilityRole="header" aria-level={4} className={heading}>Your current family stays in place</Text>
                    {review.blockers.map((blocker) => <Text key={blocker} className={detail}>{blockerMessages[blocker]}</Text>)}
                    {review.blockers.includes('bank_connections') ? <Button label="Open Bank connections" variant="secondary" disabled={busy}
                      onPress={() => router.push({ pathname: '/(tabs)/settings', params: { section: 'banks', task: 'connections' } })} /> : null}
                    {review.blockers.includes('bank_connections') || review.blockers.includes('retained_records') ? (
                      <Button label="Open Mintea support" variant="ghost" disabled={busy} onPress={() => router.push('/help')} />
                    ) : null}
                    {review.orphan_tag_months.length ? (
                      <Text className={detail}>
                        Affected months include {review.orphan_tag_months.map(formatMonthLabel).join(', ')}.
                      </Text>
                    ) : null}
                  </View>
                ) : (
                  <Text className={detail}>
                    You’ll join as a {review.invitation_role}. The inviting family replaces your signup household. Members can see your sign-in email and any display name.
                  </Text>
                )}

                <View className="gap-1">
                  <Text accessibilityRole="header" aria-level={4} className={heading}>
                    {review.status === 'ready' ? 'What stays private when you join' : 'What can move when you’re eligible'}
                  </Text>
                  {review.private_goal_count ? <Text className={detail}>
                    {review.private_goal_count.toLocaleString()} private savings {review.private_goal_count === 1 ? 'goal and its' : 'goals and their'} contribution history.
                  </Text> : null}
                  {review.private_savings_plan_count ? <Text className={detail}>
                    {review.private_savings_plan_count.toLocaleString()} private savings contribution {review.private_savings_plan_count === 1 ? 'plan' : 'plans'}.
                  </Text> : null}
                  {review.private_report_count ? <Text className={detail}>
                    {review.private_report_count.toLocaleString()} private saved {review.private_report_count === 1 ? 'report' : 'reports'}.
                    Review filters that reference your previous family’s categories after joining.
                  </Text> : null}
                  <Text className={detail}>Your notification preferences and personal plans on this device stay with you.</Text>
                  {review.private_search_count ? <Text className={detail}>
                    {review.private_search_count.toLocaleString()} private Activity {review.private_search_count === 1 ? 'search moves' : 'searches move'} with you.
                    {review.searches_with_family_filters ? ` Review filters on ${review.searches_with_family_filters.toLocaleString()} ${review.searches_with_family_filters === 1 ? 'search' : 'searches'} that may refer to your previous Family.` : ''}
                  </Text> : null}
                </View>
                {review.status === 'ready' ? (
                  <Button label={accept.isPending ? 'Joining…' : 'Join family'} loading={accept.isPending} disabled={busy}
                    onPress={() => {
                      if (!validToken || !isCurrent() || submitting.current || pendingPreview.current || reviewed.current !== review) return;
                      const focus = active.current;
                      const userId = session.user.id;
                      const sameSession = bindSession(userId);
                      const sameReview = () => sameSession() && latestInputRevision.current === inputRevision && reviewed.current === review;
                      submitting.current = true;
                      setError(null);
                      accept.mutate({
                        token: validToken, userId, review, sameSession, sameReview,
                        isCurrent: () => isActiveSession() && active.current === focus && sameReview(),
                      });
                    }} />
                ) : null}
              </View>
            ) : null}
          </Card>
        </View>
      </ScrollView>
    </Screen>
  );
}

export default function AcceptFamilyInvitationRoute() {
  if (!isSupabaseConfigured) return <Redirect href="/" />;
  return familyInvitationsOpen ? <InvitationGate /> : <FamilyInvitationsPaused />;
}

function FamilyInvitationsPaused() {
  const { session, isRecoveringPassword, authTask } = useAuth();
  const router = useRouter();
  const dismiss = useDismiss(session ? '/(tabs)/dashboard' : '/');
  if (isRecoveringPassword) return <Redirect href="/(auth)/reset-password" />;
  return (
    <Screen>
      <ModalHeader title="Family invitations" headingLevel={1} onClose={dismiss} />
      <ScrollView contentContainerClassName="flex-grow justify-center p-4 sm:p-6">
        <Card className="w-full max-w-lg gap-3 self-center p-5">
          <Text className={detail}>Family invitations are paused. Current members can still open Family.</Text>
          <Button label={session ? 'Open Family' : 'Sign in'} onPress={() => {
            if (!session) authTask.requestFamilyPeopleReview();
            router.replace({ pathname: '/family', params: { task: 'people' } });
          }} />
        </Card>
      </ScrollView>
    </Screen>
  );
}

function EnterInvitationLink({ invalidLink }: { invalidLink: boolean }) {
  const router = useRouter();
  const dismiss = useDismiss('/');
  const [input, setInput] = useState('');
  const token = invitationToken(input);
  const continueWithLink = () => {
    if (token) router.replace(familyInviteDestination('/family/accept', token, Platform.OS === 'web'));
  };
  return (
    <Screen>
      <ModalHeader title="Join a family" headingLevel={1} onClose={dismiss} />
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerClassName="flex-grow justify-center p-4 sm:p-6">
        <Card className="w-full max-w-lg gap-3 self-center p-5">
          {invalidLink ? <ErrorNotice message="This invitation link is incomplete or invalid." /> : null}
          <Text className={detail}>Paste the full invitation link or token here. If it’s missing, ask the sender for a new link.</Text>
          <Field label="Invitation link or token" value={input} onChangeText={setInput}
            autoCapitalize="none" autoCorrect={false} autoComplete="off" spellCheck={false}
            onSubmitEditing={continueWithLink}
            error={input.trim() && !token ? 'Paste a valid invitation link or token.' : undefined} />
          <Button label="Continue with invitation" onPress={continueWithLink} disabled={!token} />
        </Card>
      </ScrollView>
    </Screen>
  );
}

function InvitationGate() {
  const { session, sessionScope, familySwitch, resumedInvite, authTask, isLoading, isRecoveringPassword, mfaStatus } = useAuth();
  const { token, '#': fragment, resume } = useLocalSearchParams<{ token?: string | string[]; '#'?: string | string[]; resume?: string }>();
  const hasLink = token !== undefined || fragment !== undefined;
  const from = familyInviteFromLinkParams(token, fragment);
  const invalidLink = hasLink && !from;
  const switchReview = !hasLink && resume === FAMILY_SWITCH_RESUME;
  const incoming = from ?? (switchReview ? normalizeInviteToken(familySwitch?.token) : null) ?? '';
  // A second invitation can reuse the same Expo route. Remount the review
  // before it can be submitted, without putting the invitation in a React key.
  const invalidSource = invalidLink ? JSON.stringify([token, fragment, resume]) : null;
  const [source, setSource] = useState({
    incoming, invalidSource, sessionScope, revision: 0, replacement: null as FamilyHandoff | null,
  });
  const newLink = source.incoming !== incoming || source.invalidSource !== invalidSource;
  if (newLink || source.sessionScope !== sessionScope) {
    setSource({
      incoming, invalidSource, sessionScope, revision: source.revision + 1,
      replacement: newLink || session ? null : source.replacement,
    });
    return null;
  }
  if (isLoading) return <Loading />;
  // Only a successful local sign-out publishes this exact in-memory object.
  // A different malformed link must never inherit another route's invitation.
  if (!session && invalidLink && source.replacement && familySwitch === source.replacement) {
    return <Redirect href={familySwitchDestination('/(auth)/sign-in')} />;
  }
  const switching = switchReview || (familySwitch && familySwitch.from === from);
  if ((invalidLink && mfaStatus !== 'ready') || (!session && (invalidLink || (!incoming && !switching)))) {
    return <EnterInvitationLink invalidLink={invalidLink} />;
  }
  if (mfaStatus === 'checking') {
    const invite = normalizeInviteToken(incoming);
    return <PendingVerification invite={invite} switchInvite={invite} reviewFamily={switchReview} />;
  }
  if (!session) {
    if (resumedInvite && resumedInvite === incoming && authTask.signInStatus() === 'switch-account') {
      return <Redirect href={{ pathname: '/(auth)/sign-in', params: { resume: 'family', status: 'switch-account' } }} />;
    }
    return <Redirect href={switching ? familySwitchDestination('/(auth)/sign-in')
      : familyInviteDestination('/(auth)/sign-in', normalizeInviteToken(incoming), Platform.OS === 'web')} />;
  }
  if (mfaStatus !== 'ready') {
    const invite = normalizeInviteToken(incoming);
    return <Redirect href={switchReview ? familySwitchDestination('/(auth)/verify-mfa')
      : familyInviteDestination('/(auth)/verify-mfa', invite, Platform.OS === 'web')} />;
  }
  if (isRecoveringPassword) return <Redirect href="/(auth)/reset-password" />;
  return <AcceptFamilyInvitation key={`${session.user.id}:${source.revision}`} initialToken={incoming} switchReview={switchReview} invalidLink={invalidLink}
    confirmReplacement={(replacement) => setSource({ ...source, replacement })}
    pastedHandoff={Boolean(switchReview && familySwitch?.pasted && incoming === familySwitch.token)} />;
}
