import { Activity, useEffect, useRef, useState } from 'react';
import { Platform, ScrollView, Text, View, useWindowDimensions } from 'react-native';
import { useRouter } from 'expo-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { commitFamilyExit, fetchProfile } from '@mintea/core';

import { useAuth, useClient } from '../../lib/auth';
import { Button, Card, ErrorNotice, IconBadge, IconButton, Loading, ModalHeader, Screen, SegmentedControl } from '../../components/ui';
import { RequireAuth } from '../../components/RequireAuth';
import { WorkspacePage, useWorkspaceSidebar } from '../../components/WorkspacePage';
import { useRouteModal } from '../../lib/routeModal';
import { useDismiss } from '../../lib/useDismiss';
import { FamilyMoney } from '../../components/family/FamilyMoney';
import { FamilyPeople } from '../../components/family/FamilyPeople';
import { FamilySeparationReview } from '../../components/family/FamilySeparationReview';
import { FamilySharingHistory } from '../../components/family/FamilySharingHistory';
import { FamilyVisibility } from '../../components/family/FamilyVisibility';
import { useFamilyAccess } from '../../lib/useFamilyMoney';
import { useAccountAccess } from '../../lib/accountAccessBoundary';
import { useInlineFocus } from '../../lib/useInlineFocus';
import { preparePlanningForFamilyJoin } from '../../lib/usePlanningWorkspace';

type FamilyPanel = 'money' | 'sharing' | 'people' | 'invitations';
const PANELS: { value: FamilyPanel; label: string }[] = [
  { value: 'money', label: 'Shared money' },
  { value: 'sharing', label: 'Account sharing' },
  { value: 'people', label: 'People' },
  { value: 'invitations', label: 'Invitations' },
];

function FamilyScreen({ readerId }: { readerId: string }) {
  const router = useRouter();
  const openModal = useRouteModal();
  const heading = useRef<Text>(null);
  const client = useClient();
  const queryClient = useQueryClient();
  const scopeMonitor = useAccountAccess()?.monitor;
  const leave = useMutation({
    mutationFn: ({ householdId, revision }: { householdId: string; revision: string }) =>
      commitFamilyExit(client, householdId, revision),
    retry: false,
    gcTime: 0,
  });
  const dismiss = useDismiss('/(tabs)/settings');
  const sidebar = useWorkspaceSidebar();
  const accountAccess = useFamilyAccess(client, readerId);
  const { width, fontScale } = useWindowDimensions();
  const [panel, setPanel] = useState<FamilyPanel>('money');
  const [taskWidth, setTaskWidth] = useState(0);
  const [visitedAccess, setVisitedAccess] = useState(false);
  const [expandedReviewFor, setExpandedReviewFor] = useState<string | null>(null);
  const scroll = useRef<ScrollView>(null);
  useEffect(() => { scroll.current?.scrollTo({ y: 0, animated: false }); }, [panel]);
  const focus = useInlineFocus<FamilyPanel | 'separation'>();
  const verified = accountAccess.verified && !accountAccess.isError ? accountAccess.data : undefined;
  const [previousAccess, setPreviousAccess] = useState<typeof verified>(undefined);
  if (verified && verified !== previousAccess) setPreviousAccess(verified);
  // The invite link exists only in the editor's memory. Keep that editor
  // mounted while checks or cache eviction temporarily remove the live data.
  const access = verified ?? previousAccess;
  const checking = !verified || accountAccess.isFetching;
  const sharing = panel === 'sharing';
  const people = panel === 'people' || panel === 'invitations';
  const solo = access?.workspace.members.length === 1;
  const householdId = access?.workspace.household.id;
  const taskSpace = (taskWidth || width - 32) / Math.max(1, fontScale);
  const columns = taskSpace >= 500 ? undefined : taskSpace >= 250 ? 2 : 1;

  function selectPanel(next: FamilyPanel, target?: FamilyPanel | 'separation') {
    if (target) focus.request(target);
    else focus.cancel();
    if (next === panel) return;
    if (next !== 'money') setVisitedAccess(true);
    setPanel(next);
    void accountAccess.refetch({ cancelRefetch: false });
  }

  function openAccountSharing() {
    selectPanel('sharing', 'sharing');
  }

  async function finishFamilyExit(householdId: string, revision: string) {
    const restorePlanning = await preparePlanningForFamilyJoin(queryClient, readerId, householdId);
    try {
      await leave.mutateAsync({ householdId, revision });
    } catch (error) {
      // The response can be lost after commit. A retry with the reviewed
      // revision reads the durable receipt instead of opening another home.
      const current = await fetchProfile(client).catch(() => null);
      if (!current || current.id !== readerId || current.household_id === householdId) throw error;
      await leave.mutateAsync({ householdId, revision });
    }

    scopeMonitor?.pause();
    await queryClient.cancelQueries();
    queryClient.clear();
    restorePlanning();
    void client.auth.refreshSession().catch(() => null);
    await scopeMonitor?.activate();
    router.replace('/(tabs)/dashboard');
  }

  function openSeparationReview() {
    if (!householdId || solo || checking) return;
    setExpandedReviewFor(householdId);
    selectPanel('people', 'separation');
  }

  return (
    <Screen maxWidth={sidebar ? 'workspace' : '5xl'}>
      {!sidebar ? <ModalHeader title="Family" headingLevel={1} onClose={dismiss} /> : null}
      {accountAccess.isPaused ? <ErrorNotice message="Connect to verify your family access." />
        : accountAccess.isError ? <ErrorNotice message="Could not verify your family access." onRetry={() => { void accountAccess.refetch(); }} />
          : !verified ? <Loading label="Checking family access…" /> : null}
      {access ? (
        <Activity key={access.workspace.household.id} mode={verified ? 'visible' : 'hidden'}>
          <ScrollView ref={scroll} className="flex-1" contentContainerClassName={sidebar
            ? 'gap-5 px-7 pb-16 pt-9 lg:px-9' : 'gap-3 px-4 pt-4 pb-16 sm:gap-4 sm:px-6 sm:pt-6'}
            keyboardShouldPersistTaps="handled">
            <View className="flex-row flex-wrap items-center justify-between gap-3">
              <View className="min-w-[145px] flex-1">
                <Text ref={heading} tabIndex={Platform.OS === 'web' ? -1 : undefined}
                  accessibilityRole="header" aria-level={sidebar ? 1 : 2}
                  className={sidebar ? 'text-[36px] font-semibold leading-[44px] tracking-[-1.25px] text-ink-900 dark:text-ink-50'
                    : 'text-2xl font-semibold tracking-tight text-ink-900 dark:text-ink-50 sm:text-3xl web:[overflow-wrap:anywhere]'}>
                  {sidebar ? 'Family' : access.workspace.household.name}
                </Text>
                <Text className="mt-1 text-sm leading-5 text-ink-600 dark:text-ink-300 web:[overflow-wrap:anywhere]">
                  {sidebar ? `${access.workspace.household.name} · ` : ''}{access.reader.role === 'owner' ? 'Owner' : 'Member'} · {access.workspace.members.length} {access.workspace.members.length === 1 ? 'person' : 'people'}
                </Text>
              </View>
              <View className="flex-row flex-wrap items-center gap-2">
                <Button label="Join a family" variant="secondary" onPress={(event) =>
                  openModal('/family/accept', event.currentTarget, () => heading.current)} />
                <IconButton name="refresh-outline" label="Refresh family" disabled={accountAccess.isFetching} onPress={() => {
                  void accountAccess.refetch();
                }} />
              </View>
            </View>
            <View role="group" accessibilityLabel="Family sections" className="w-full max-w-[640px]"
              onLayout={(event) => setTaskWidth(event.nativeEvent.layout.width)}>
              <SegmentedControl options={PANELS} value={panel} columns={columns} selectedRef={focus.target<View>(panel)}
                onChange={(next) => selectPanel(next)} />
            </View>
            {panel === 'money' && solo ? (
              <Card className="items-start gap-4 rounded-[22px] p-5 sm:p-6">
                <IconBadge name="people-outline" size={46} />
                <View className="gap-1">
                  <Text accessibilityRole="header" aria-level={3} className="text-lg font-semibold text-ink-900 dark:text-ink-50">Set up family sharing</Text>
                  <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">Private accounts stay with you. People who join can see Family accounts and their history.</Text>
                </View>
                <View className="flex-row flex-wrap gap-2">
                  <Button label="Choose account access" disabled={checking} onPress={openAccountSharing} />
                  {access.reader.role === 'owner' ? <Button label="Invite someone" variant="secondary" disabled={checking}
                    onPress={() => selectPanel('invitations', 'invitations')} /> : null}
                </View>
              </Card>
            ) : null}
            {panel === 'money' && (!solo || access.shared.length > 0) ? (
              <FamilyMoney key={access.workspace.household.id} client={client} readerId={readerId} workspace={access.workspace}
                accounts={access.shared} accessPending={checking} onManage={openAccountSharing}
                onMyActivity={() => router.dismissTo({ pathname: '/(tabs)/transactions', params: { mine: '1', resetFilters: '1' } })} />
            ) : null}
            {visitedAccess ? (
              <>
                <Activity mode={sharing ? 'visible' : 'hidden'}>
                  <View className="gap-3">
                    <FamilyVisibility client={client} accounts={access.owned} householdId={access.workspace.household.id}
                      readerId={readerId} checking={checking || !sharing} reviewVisible={Boolean(verified) && sharing}
                      onReviewSeparation={solo ? undefined : openSeparationReview} onViewAccounts={() => router.push('/(tabs)/accounts')} />
                    {access.owned.length ? <FamilySharingHistory client={client} accounts={access.owned} householdId={access.workspace.household.id}
                      readerId={readerId} timeZone={access.workspace.household.timezone} checking={checking || !sharing} /> : null}
                  </View>
                </Activity>
                <Activity mode={people ? 'visible' : 'hidden'}>
                  <FamilyPeople key={access.reader.role} workspace={access.workspace} readerId={readerId}
                    checking={checking || !people} section={panel === 'invitations' ? 'invitations' : 'people'}
                    afterMembers={solo ? null : (
                      <FamilySeparationReview client={client} readerId={readerId} householdId={access.workspace.household.id}
                        checking={checking || panel !== 'people'} expanded={expandedReviewFor === householdId}
                        onExpandedChange={(expanded) => setExpandedReviewFor(expanded ? access.workspace.household.id : null)}
                        triggerRef={checking || panel !== 'people' ? undefined : focus.target<View>('separation')}
                        onSharing={openAccountSharing} onLeave={(revision) => finishFamilyExit(access.workspace.household.id, revision)} />
                    )} />
                </Activity>
              </>
            ) : null}
          </ScrollView>
        </Activity>
      ) : null}
    </Screen>
  );
}

function SignedInFamily() {
  const { session } = useAuth();
  return session ? <FamilyScreen key={session.user.id} readerId={session.user.id} /> : null;
}

export default function FamilyRoute() {
  return <RequireAuth><WorkspacePage route="family"><SignedInFamily /></WorkspacePage></RequireAuth>;
}
