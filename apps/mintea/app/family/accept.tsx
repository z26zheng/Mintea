import { useEffect, useMemo, useState } from 'react';
import { Redirect, useLocalSearchParams, useRouter } from 'expo-router';
import { ScrollView, Text, View } from 'react-native';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  acceptFamilyInvitation,
  migrateFamilyInvitation,
  previewFamilyMigration,
} from '@mintea/core';

import { useAuth, useClient } from '../../lib/auth';
import {
  Button,
  Card,
  ErrorNotice,
  Field,
  IconBadge,
  Loading,
  ModalHeader,
  Screen,
  SegmentedControl,
} from '../../components/ui';

function firstParam(value: string | string[] | undefined): string {
  return Array.isArray(value) ? value[0] ?? '' : value ?? '';
}

function tokenFromInput(value: string): string {
  try {
    return new URL(value).searchParams.get('token') ?? value;
  } catch {
    return value;
  }
}

function AcceptFamilyInvitation() {
  const client = useClient();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { session, isLoading } = useAuth();
  const params = useLocalSearchParams<{ token?: string | string[] }>();
  const [token, setToken] = useState(firstParam(params.token));
  const [error, setError] = useState<string | null>(null);
  const [accountVisibility, setAccountVisibility] = useState<Record<string, 'family' | 'private'>>({});
  const [duplicateDecisions, setDuplicateDecisions] = useState<Record<string, 'distinct' | 'merge'>>({});
  const normalizedToken = useMemo(() => tokenFromInput(token.trim()), [token]);
  const preview = useQuery({
    queryKey: ['family', 'migration-preview', normalizedToken],
    queryFn: () => previewFamilyMigration(client, normalizedToken),
    enabled: Boolean(session && normalizedToken.length >= 16),
    retry: false,
  });

  useEffect(() => {
    if (!preview.data || preview.data.kind !== 'migration') return;
    setAccountVisibility((current) => {
      const next = { ...current };
      for (const account of preview.data.source.accounts) {
        if (!next[account.id]) next[account.id] = 'private';
      }
      return next;
    });
    setDuplicateDecisions((current) => {
      const next = { ...current };
      for (const candidate of preview.data.duplicateCandidates) {
        delete next[`${candidate.sourceAccountId}:${candidate.targetAccountId}`];
      }
      return next;
    });
  }, [preview.data]);

  const accept = useMutation({
    mutationFn: async (): Promise<void> => {
      if (preview.data?.kind === 'migration') {
        await migrateFamilyInvitation(client, {
          token: normalizedToken,
          accountVisibility,
          duplicateDecisions,
        });
        return;
      }
      await acceptFamilyInvitation(client, normalizedToken);
    },
    onSuccess: async () => {
      // The profile's household changed. Do not let cached rows from the
      // bootstrap household flash after the redirect.
      queryClient.clear();
      router.replace('/(tabs)/dashboard');
    },
    onError: (caught) =>
      setError(caught instanceof Error ? caught.message : 'Could not accept the invitation'),
  });

  if (isLoading) return <Loading />;

  if (!session) {
    return (
      <Redirect
        href={{
          pathname: '/(auth)/sign-in',
          params: { invite: token },
        }}
      />
    );
  }

  return (
    <Screen>
      <ModalHeader
        title="Leave and join a family"
        onClose={() => router.replace('/(tabs)/dashboard')}
      />
      <ScrollView contentContainerClassName="flex-grow justify-center p-6" keyboardShouldPersistTaps="handled">
        <View className="w-full max-w-lg self-center">
          <Card className="p-5">
            <IconBadge name="people-outline" size={48} />
            <Text className="mt-5 text-2xl font-bold text-ink-900 dark:text-ink-50">
              Review your invitation
            </Text>
            <Text className="mt-2 text-sm leading-5 text-ink-500 dark:text-ink-400">
              You are signed in as {session.user.email}. Review what will move,
              choose visibility for each account, and then confirm the separation
              and join as one transaction.
            </Text>

            <Field
              label="Invitation token"
              value={token}
              onChangeText={setToken}
              autoCapitalize="none"
              autoCorrect={false}
              placeholder="Paste the invitation token or full link"
              className="mt-5"
            />

            {preview.isFetching ? <Loading label="Preparing your migration preview…" /> : null}
            {preview.isError ? (
              <ErrorNotice message={preview.error instanceof Error ? preview.error.message : 'Could not preview this invitation'} />
            ) : null}

            {preview.data?.kind === 'migration' ? (
              <View className="mt-5 gap-3">
                <Card className="border-mint-200 bg-mint-50 p-4 dark:border-mint-900 dark:bg-mint-950/40">
                  <Text className="text-base font-semibold text-mint-900 dark:text-mint-100">Migration preview</Text>
                  <Text className="mt-1 text-sm leading-5 text-mint-800 dark:text-mint-200">
                    {preview.data.source.accountCount} account{preview.data.source.accountCount === 1 ? '' : 's'}, {preview.data.source.transactionCount} transactions, and {preview.data.source.categoryCount} categories will be moved. Existing shared accounts stay in the inviting family.
                  </Text>
                  {preview.data.conflicts.categoryCount + preview.data.conflicts.ruleCount + preview.data.conflicts.budgetPlanCount > 0 ? (
                    <Text className="mt-2 text-sm font-semibold text-amber-800 dark:text-amber-200">
                      This migration will resolve {preview.data.conflicts.categoryCount} category, {preview.data.conflicts.ruleCount} rule, and {preview.data.conflicts.budgetPlanCount} budget-plan conflict{preview.data.conflicts.categoryCount + preview.data.conflicts.ruleCount + preview.data.conflicts.budgetPlanCount === 1 ? '' : 's'} deterministically; the preview keeps your source data visible while you review the result.
                    </Text>
                  ) : null}
                  {!preview.data.environmentMatch ? <Text className="mt-2 text-sm font-semibold text-negative">The two households use different Plaid environments. Migration is blocked until they match.</Text> : null}
                </Card>
                {preview.data.source.accounts.map((account) => (
                  <Card key={account.id} className="p-4">
                    <View className="flex-row items-start gap-3">
                      <IconBadge name="wallet-outline" size={36} />
                      <View className="min-w-0 flex-1">
                        <Text className="text-base font-semibold text-ink-900 dark:text-ink-50">{account.name}</Text>
                        <Text className="mt-0.5 text-xs text-ink-500 dark:text-ink-400">{account.institution || 'Manual account'}{account.mask ? ` · ••${account.mask}` : ''}</Text>
                      </View>
                    </View>
                    <SegmentedControl
                      options={[{ value: 'private' as const, label: 'Private' }, { value: 'family' as const, label: 'Family' }]}
                      value={accountVisibility[account.id] ?? 'private'}
                      onChange={(value) => setAccountVisibility((current) => ({ ...current, [account.id]: value }))}
                      className="mt-3"
                    />
                  </Card>
                ))}
                {preview.data.duplicateCandidates.map((candidate) => {
                  const key = `${candidate.sourceAccountId}:${candidate.targetAccountId}`;
                  return (
                    <Card key={key} className="border-amber-200 bg-amber-50 p-4 dark:border-amber-900 dark:bg-amber-950/40">
                      <Text className="text-sm font-semibold text-amber-900 dark:text-amber-100">Possible duplicate: {candidate.sourceName} ↔ {candidate.targetName}</Text>
                      <Text className="mt-1 text-xs leading-4 text-amber-800 dark:text-amber-200">{candidate.reason}. Choose whether to keep two accounts or merge the source into the existing account.</Text>
                      <SegmentedControl
                        options={[{ value: 'distinct' as const, label: 'Keep both' }, { value: 'merge' as const, label: 'Merge' }]}
                        value={duplicateDecisions[key] ?? 'distinct'}
                        onChange={(value) => setDuplicateDecisions((current) => ({ ...current, [key]: value }))}
                        className="mt-3"
                      />
                    </Card>
                  );
                })}
              </View>
            ) : null}

            {error ? <ErrorNotice message={error} /> : null}

            <Button
              label={accept.isPending ? 'Joining…' : preview.data?.kind === 'migration' ? 'Move selected data and join' : 'Leave current family and join'}
              onPress={() => {
                setError(null);
                accept.mutate();
              }}
              loading={accept.isPending}
              disabled={!token.trim() || accept.isPending || preview.isFetching || preview.data?.kind === 'migration' && Object.keys(duplicateDecisions).length < (preview.data.duplicateCandidates.length ?? 0) || preview.data?.environmentMatch === false}
              className="mt-5"
            />
          </Card>
        </View>
      </ScrollView>
    </Screen>
  );
}

export default function AcceptFamilyInvitationRoute() {
  return <AcceptFamilyInvitation />;
}
