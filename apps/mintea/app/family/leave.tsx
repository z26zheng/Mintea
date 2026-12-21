import { useMemo, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  familyWorkspaceQuery,
  leaveFamily,
  previewFamilyDeparture,
  removeFamilyMember,
} from '@mintea/core';

import { useClient } from '../../lib/auth';
import {
  Badge,
  Button,
  Card,
  ErrorNotice,
  IconBadge,
  Loading,
  ModalHeader,
  Screen,
  SegmentedControl,
} from '../../components/ui';
import { RequireAuth } from '../../components/RequireAuth';

type AccountAction = 'take' | string;

function FamilyDeparture() {
  const client = useClient();
  const router = useRouter();
  const queryClient = useQueryClient();
  const params = useLocalSearchParams<{ member?: string | string[] }>();
  const memberId = Array.isArray(params.member) ? params.member[0] : params.member;
  const [decisions, setDecisions] = useState<Record<string, AccountAction>>({});
  const [error, setError] = useState<string | null>(null);
  const family = useQuery(familyWorkspaceQuery(client));
  const preview = useQuery({
    queryKey: ['family', 'departure', memberId ?? 'self'],
    queryFn: () => previewFamilyDeparture(client, memberId),
  });

  const members = useMemo(
    () => (family.data?.members ?? []).filter((member) => member.user_id !== (memberId ?? preview.data?.userId)),
    [family.data?.members, memberId, preview.data?.userId],
  );

  const finish = useMutation({
    mutationFn: () =>
      memberId
        ? removeFamilyMember(client, memberId, decisions)
        : leaveFamily(client, decisions),
    onSuccess: async () => {
      await queryClient.invalidateQueries();
      router.replace('/(tabs)/dashboard');
    },
    onError: (caught) =>
      setError(caught instanceof Error ? caught.message : 'Could not complete the separation'),
  });

  if (family.isPending || preview.isPending) return <Loading label="Preparing separation…" />;
  if (family.isError || preview.isError || !preview.data) {
    return <ErrorNotice message={(family.error ?? preview.error)?.message ?? 'Could not prepare separation'} />;
  }

  const data = preview.data;
  const subject = memberId
    ? family.data?.members.find((member) => member.user_id === memberId)?.email ?? 'this member'
    : 'your family';

  return (
    <Screen maxWidth="3xl">
      <ModalHeader
        title={memberId ? 'Remove family member' : 'Leave family'}
        subtitle="Choose where each account stewarded by this person should go."
        onClose={() => router.back()}
      />
      <ScrollView contentContainerClassName="gap-5 p-4 pb-16">
        {error ? <ErrorNotice message={error} /> : null}
        <Card className="border-amber-200 bg-amber-50 p-4 dark:border-amber-900 dark:bg-amber-950/40">
          <Text className="text-base font-semibold text-amber-900 dark:text-amber-100">
            Separating {subject}
          </Text>
          <Text className="mt-1 text-sm leading-5 text-amber-800 dark:text-amber-200">
            Private accounts stay with their owner. Family-visible accounts can be taken to the new household or transferred to another family member. The move runs as one transaction, so there is no partial family state.
          </Text>
        </Card>
        {!data.canLeave ? (
          <ErrorNotice message="The last family owner cannot leave. Make another member an owner first." />
        ) : null}
        <View className="gap-3">
          {data.accounts.map((account) => {
            const selected = decisions[account.id] ?? 'take';
            const transferOptions = members.filter((member) => member.role !== 'viewer');
            return (
              <Card key={account.id} className="p-4">
                <View className="flex-row items-start gap-3">
                  <IconBadge name="wallet-outline" size={36} />
                  <View className="min-w-0 flex-1">
                    <Text className="text-base font-semibold text-ink-900 dark:text-ink-50">{account.name}</Text>
                    <Text className="mt-0.5 text-xs text-ink-500 dark:text-ink-400">
                      {account.institution || 'Manual account'}{account.mask ? ` · ••${account.mask}` : ''}
                    </Text>
                  </View>
                  <Badge label={account.visibility === 'family' ? 'Family' : 'Private'} tone={account.visibility === 'family' ? 'accent' : 'neutral'} />
                </View>
                <View className="mt-4">
                  <SegmentedControl
                    options={[
                      { value: 'take', label: 'Take it' },
                      ...(account.canTransfer && transferOptions.length > 0
                        ? [{ value: `transfer:${transferOptions[0].user_id}`, label: 'Transfer' }]
                        : []),
                    ]}
                    value={selected}
                    onChange={(value) => setDecisions((current) => ({ ...current, [account.id]: value }))}
                  />
                </View>
                {selected.startsWith('transfer:') ? (
                  <View className="mt-3 flex-row flex-wrap gap-2">
                    {transferOptions.map((member) => (
                      <Button
                        key={member.user_id}
                        label={member.display_name || member.email}
                        variant={selected === `transfer:${member.user_id}` ? 'primary' : 'secondary'}
                        onPress={() => setDecisions((current) => ({ ...current, [account.id]: `transfer:${member.user_id}` }))}
                        className="px-3"
                      />
                    ))}
                  </View>
                ) : null}
              </Card>
            );
          })}
          {data.accounts.length === 0 ? (
            <Card className="p-4"><Text className="text-sm text-ink-500 dark:text-ink-400">There are no accounts to move. This separation only changes membership.</Text></Card>
          ) : null}
        </View>
        <Button
          label={finish.isPending ? 'Completing…' : memberId ? 'Remove member and separate records' : 'Leave family and create my household'}
          onPress={() => {
            setError(null);
            finish.mutate();
          }}
          loading={finish.isPending}
          disabled={!data.canLeave || finish.isPending}
        />
      </ScrollView>
    </Screen>
  );
}

export default function FamilyDepartureRoute() {
  return <RequireAuth><FamilyDeparture /></RequireAuth>;
}
