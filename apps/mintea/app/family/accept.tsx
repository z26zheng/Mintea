import { useRef, useState } from 'react';
import { Redirect, useLocalSearchParams, useRouter } from 'expo-router';
import { Platform, ScrollView, Text, View } from 'react-native';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  acceptReviewedFamilyInvitation, fetchProfile, formatMonthLabel, previewFamilyInvitation,
  type FamilyInvitationReview, type FamilyJoinBlocker,
} from '@mintea/core';

import { isSupabaseConfigured } from '../../lib/supabase';
import { useAuth, useClient } from '../../lib/auth';
import { familyInviteDestination, familyInviteFromFragment, normalizeInviteToken } from '../../lib/authFlow';
import { preparePlanningForFamilyJoin } from '../../lib/usePlanningWorkspace';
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
  bank_connections: 'Your current family has a bank connection or a connection still being set up.',
  transaction_settings: 'Your current family has transaction rules, merchants, or tags.',
  budget_plans: 'Your current family has saved category budgets, monthly caps, or irregular targets.',
  tag_plans: 'Your current family has plans for existing tags.',
  orphan_tag_plans: 'Caps for deleted tags are still saved. For each affected month, open Budget → Tag plans and look for Unavailable tag. If you no longer need the cap, choose Remove plan.',
  family_goals: 'You have an open shared goal. If you want to end sharing, open Plan → Savings → Family goals and choose Stop sharing.',
  bill_plans: 'Your current family has saved bill plans.',
  retained_records: 'Your current family has other records that stay with this family.',
  open_invitations: 'Your current family has outstanding invitations. You can review them in Family → People & access.',
  renamed_household: 'Your current family has a custom name. Only the original signup household can be replaced.',
  custom_categories: 'Your current family’s categories differ from the signup defaults.',
  already_member: 'You already belong to the inviting family.',
  different_environment: 'These families use different bank environments. One uses Plaid Sandbox and the other uses live connections.',
  current_membership: 'Joining requires a signup household where you are the only member and the owner.',
  membership_change: 'A family membership change is in progress. Check the invitation again when it finishes.',
};

function firstParam(value: string | string[] | undefined): string {
  return Array.isArray(value) ? value[0] ?? '' : value ?? '';
}

function tokenFromInput(value: string): string {
  try {
    const url = new URL(value);
    return familyInviteFromFragment(url.hash) ?? url.searchParams.get('token') ?? value;
  } catch {
    return value;
  }
}

function AcceptFamilyInvitation({ initialToken }: { initialToken: string }) {
  const client = useClient();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { session, isLoading } = useAuth();
  const [token, setToken] = useState(initialToken);
  const [error, setError] = useState<string | null>(null);
  const [review, setReview] = useState<FamilyInvitationReview | null>(null);
  const reviewedToken = useRef<string | null>(null);
  const submitting = useRef(false);
  const validToken = normalizeInviteToken(tokenFromInput(token.trim()));

  const preview = useMutation({
    mutationFn: () => {
      if (!reviewedToken.current) throw new Error('Enter your invitation link or token.');
      return previewFamilyInvitation(client, reviewedToken.current);
    },
    onSuccess: setReview,
    onError: (caught) => setError(caught.message),
    onSettled: () => { submitting.current = false; },
    gcTime: 0,
    meta: { shareChanges: false },
  });
  const accept = useMutation({
    mutationFn: async () => {
      if (!review || review.status !== 'ready' || !review.revision || !validToken || reviewedToken.current !== validToken) {
        throw new Error('Review the invitation before joining.');
      }
      const profile = await fetchProfile(client);
      if (profile.id !== session?.user.id || profile.household_id !== review.source_household_id) {
        throw new Error('Your current family changed. Review the invitation again.');
      }
      const restorePlanning = await preparePlanningForFamilyJoin(queryClient, profile.id, profile.household_id);
      await acceptReviewedFamilyInvitation(client, validToken, review.revision);
      return restorePlanning;
    },
    onSuccess: (restorePlanning) => {
      queryClient.clear();
      restorePlanning();
      router.replace('/(tabs)/dashboard');
    },
    onError: (caught) => {
      setReview(null);
      setError(caught.message);
    },
    onSettled: () => { submitting.current = false; },
    gcTime: 0,
  });
  const busy = preview.isPending || accept.isPending;

  function inspect() {
    if (!validToken || submitting.current) return;
    submitting.current = true;
    reviewedToken.current = validToken;
    setReview(null);
    setError(null);
    preview.mutate();
  }

  if (isLoading) return <Loading />;

  if (!session) {
    const invite = normalizeInviteToken(initialToken);
    return <Redirect href={familyInviteDestination('/(auth)/sign-in', invite, Platform.OS === 'web')} />;
  }

  return (
    <Screen>
      <ModalHeader
        title="Join a family"
        headingLevel={1}
        onClose={() => { if (!submitting.current) router.replace('/(tabs)/dashboard'); }}
      />
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerClassName="flex-grow justify-center p-4 sm:p-6">
        <View className="w-full max-w-lg self-center">
          <Card className="p-5">
            <IconBadge name="people-outline" size={48} />
            <Text accessibilityRole="header" aria-level={2} className="mt-5 text-2xl font-bold text-ink-900 dark:text-ink-50">
              Review your invitation
            </Text>
            <Text className={`mt-2 ${detail}`}>
              Signed in as {session.user.email}. Check your invitation and current records before joining.
            </Text>

            <Field
              label="Invitation link or token"
              value={token}
              onChangeText={(value) => {
                if (submitting.current) return;
                setToken(value);
                setReview(null);
                setError(null);
                reviewedToken.current = null;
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

            <Button label={preview.isPending ? 'Checking invitation…' : review ? 'Check again' : 'Check invitation'}
              variant={review ? 'ghost' : 'primary'} onPress={inspect} loading={preview.isPending}
              disabled={!validToken || busy} className="mt-4 self-start" />

            {error ? <ErrorNotice message={error} /> : null}

            {review ? (
              <View className="mt-4 gap-4 border-t border-ink-200 pt-4 dark:border-ink-700">
                <Text accessibilityRole="header" aria-level={3} accessibilityLiveRegion="polite" className="text-lg font-semibold text-ink-900 dark:text-ink-50">
                  {review.status === 'joined' ? `You already joined ${review.target_name}` : `Invitation to ${review.target_name}`}
                </Text>
                {review.status === 'joined' ? (
                  <Button label="Go to dashboard" onPress={() => router.replace('/(tabs)/dashboard')} />
                ) : (
                  <>
                    {review.status === 'blocked' ? (
                      <View className="gap-2 rounded-xl bg-amber-50 p-3 dark:bg-amber-950/40">
                        <Text accessibilityRole="header" aria-level={4} className={heading}>Your current family stays in place</Text>
                        {review.blockers.map((blocker) => <Text key={blocker} className={detail}>{blockerMessages[blocker]}</Text>)}
                        {review.orphan_tag_months.length ? (
                          <Text className={detail}>
                            Affected months include {review.orphan_tag_months.map(formatMonthLabel).join(', ')}.
                          </Text>
                        ) : null}
                      </View>
                    ) : (
                      <Text className={detail}>
                        You’ll join as a {review.invitation_role}. The inviting family replaces your signup household.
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
                          if (submitting.current) return;
                          submitting.current = true;
                          setError(null);
                          accept.mutate();
                        }} />
                    ) : null}
                  </>
                )}
              </View>
            ) : null}
          </Card>
        </View>
      </ScrollView>
    </Screen>
  );
}

export default function AcceptFamilyInvitationRoute() {
  return isSupabaseConfigured ? <InvitationGate /> : <Redirect href="/" />;
}

function InvitationGate() {
  const { session, isLoading, isRecoveringPassword, mfaStatus } = useAuth();
  const { token, '#': fragment } = useLocalSearchParams<{ token?: string | string[]; '#'?: string }>();
  const incoming = familyInviteFromFragment(fragment) ?? firstParam(token);
  // A second invitation can reuse the same Expo route. Remount the review
  // before it can be submitted, without putting the invitation in a React key.
  const [source, setSource] = useState({ incoming, revision: 0 });
  if (source.incoming !== incoming) {
    setSource({ incoming, revision: source.revision + 1 });
    return null;
  }
  if (isLoading || mfaStatus === 'checking') return <Loading />;
  if (session && mfaStatus !== 'ready') {
    const invite = normalizeInviteToken(incoming);
    return <Redirect href={familyInviteDestination('/(auth)/verify-mfa', invite, Platform.OS === 'web')} />;
  }
  if (isRecoveringPassword) return <Redirect href="/(auth)/reset-password" />;
  return <AcceptFamilyInvitation key={`${session?.user.id ?? 'guest'}:${source.revision}`} initialToken={incoming} />;
}
