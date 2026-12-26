import { useCallback, useMemo, useRef, useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useFocusEffect, useRouter } from "expo-router";
import {
  accountsWithInstitutionsQuery,
  findOwnedDuplicateAccountCandidates,
  mergeDuplicateAccounts,
  disconnectPlaidItem,
  previewAccountMerge,
  profileQuery,
  type AccountMergeReview,
  type DuplicateAccountCandidate,
} from "@mintea/core";

import { useAuth } from "../../lib/auth";
import { PendingMergeDisconnects } from "../../components/PendingMergeDisconnects";
import { useRouteModal } from "../../lib/routeModal";
import { useDismiss } from "../../lib/useDismiss";
import { useAccountOutcome } from "../../lib/accountAccessBoundary";
import { AccountOutcomeNotice } from "../../components/accounts/AccountOutcomeNotice";
import { AccountMergeHistory } from "../../components/accounts/AccountMergeHistory";
import { ManualPlaidComparison } from "../../components/accounts/ManualPlaidComparison";
import { DuplicateReviewCard } from "../../components/DataTrust";
import { RequireAuth } from "../../components/RequireAuth";
import {
  Card,
  EmptyState,
  ErrorNotice,
  Loading,
  ModalHeader,
  Screen,
} from "../../components/ui";

type MergeSelection = {
  candidateId: string;
  keepId: string;
};

type MergePreview = MergeSelection & {
  data: AccountMergeReview;
  verifiedBalanceRevision?: string;
};

function accountIds(
  candidate: DuplicateAccountCandidate,
  keepId: string,
): { sourceAccountId: string; destinationAccountId: string } {
  const sourceAccountId =
    candidate.first.id === keepId ? candidate.second.id : candidate.first.id;

  return {
    sourceAccountId,
    destinationAccountId: keepId,
  };
}

function DuplicateAccounts() {
  const { client, session } = useAuth();
  const router = useRouter();
  const openModal = useRouteModal();
  const dismiss = useDismiss("/(tabs)/accounts");
  const queryClient = useQueryClient();
  const { revision, report } = useAccountOutcome();
  const heading = useRef<Text>(null);
  const accounts = useQuery(accountsWithInstitutionsQuery(client));
  const profile = useQuery(profileQuery(client));
  const readerId = session?.user.id;
  const householdId = profile.isSuccess && !profile.isPaused && !profile.isPlaceholderData && profile.data?.id === readerId
    ? profile.data?.household_id : undefined;
  const [keepByCandidate, setKeepByCandidate] = useState<
    Record<string, string>
  >({});
  const [preview, setPreview] = useState<MergePreview | null>(null);
  const refreshAccounts = accounts.refetch;
  useFocusEffect(useCallback(() => {
    void refreshAccounts({ cancelRefetch: false });
  }, [refreshAccounts]));

  const candidates = useMemo(
    () => findOwnedDuplicateAccountCandidates(accounts.data ?? [], session?.user.id),
    [accounts.data, session?.user.id],
  );

  const previewMerge = useMutation({
    networkMode: "always",
    meta: { shareChanges: false },
    mutationFn: async ({
      candidate,
      keepId,
    }: {
      candidate: DuplicateAccountCandidate;
      keepId: string;
    }) => {
      const data = await previewAccountMerge(
        client,
        accountIds(candidate, keepId),
      );
      return { candidateId: candidate.id, keepId, data };
    },
    onSuccess: (result) => setPreview(result),
  });

  const merge = useMutation({
    networkMode: "always",
    mutationFn: async ({
      candidate,
      keepId,
    }: {
      candidate: DuplicateAccountCandidate;
      keepId: string;
    }) => {
      if (preview?.candidateId !== candidate.id || preview.keepId !== keepId) {
        throw new Error("Preview this merge again.");
      }
      const source = candidate.first.id === keepId ? candidate.second : candidate.first;
      const disconnectItemId = preview.data.source_item_will_be_empty ? source.plaid_item_id : null;
      const result = await mergeDuplicateAccounts(client, {
        ...accountIds(candidate, keepId), review: preview.data,
        verifiedBalanceRevision: preview.verifiedBalanceRevision,
        ...(disconnectItemId ? { disconnectItemId } : {}),
      });
      const verifiedBalances = preview.verifiedBalanceRevision ? preview.data.verified_balance_matches : 0;
      if (disconnectItemId) {
        try {
          await disconnectPlaidItem(client, disconnectItemId, "remove");
        } catch {
          return { ...result, verifiedBalances, pending: true };
        }
      }
      return { ...result, verifiedBalances, pending: false };
    },
    onError: async () => {
      setPreview(null);
      // A lost response can mean the ledger committed before we got the result.
      await queryClient.invalidateQueries();
    },
    onSuccess: async (result, { candidate, keepId }) => {
      setPreview(null);
      const kept = candidate.first.id === keepId ? candidate.first : candidate.second;
      report({
        kind: "merge",
        viewer: kept.owner_user_id,
        householdId: kept.household_id,
        accountId: keepId,
        revision,
        moved: result.transaction_count_to_move,
        archived: result.overlapping_transaction_count,
        verifiedBalances: result.verifiedBalances,
        bank: result.pending ? "pending" : result.source_item_will_be_empty ? "disconnected" : null,
      });
      await queryClient.invalidateQueries();
    },
  });

  if (accounts.isPending && !accounts.isPaused) {
    return (
      <Screen maxWidth="5xl">
        <ModalHeader
          titleRef={heading}
          title="Duplicate accounts"
          subtitle="Prevent balances and activity from being counted twice"
          onClose={() => dismiss()}
        />
        <Loading label="Checking account data…" />
      </Screen>
    );
  }

  if (accounts.isError || accounts.isPaused) {
    return (
      <Screen maxWidth="5xl">
        <ModalHeader
          titleRef={heading}
          title="Duplicate accounts"
          subtitle="Prevent balances and activity from being counted twice"
          onClose={() => dismiss()}
        />
        <ErrorNotice
          message={accounts.error?.message ?? "Reconnect to check your accounts."}
          onRetry={() => accounts.refetch()}
        />
      </Screen>
    );
  }

  return (
    <Screen maxWidth="5xl">
      <ModalHeader
        titleRef={heading}
        title="Duplicate accounts"
        subtitle="Prevent balances and activity from being counted twice"
        onClose={() => dismiss()}
      />
      <ScrollView
        contentContainerClassName="p-4 pb-16"
        showsVerticalScrollIndicator={false}
      >
        <PendingMergeDisconnects />
        <AccountOutcomeNotice heading={heading} accounts={accounts.data} viewer={session?.user.id} />
        {readerId && householdId ? (
          <AccountMergeHistory key={`${readerId}:${householdId}`}
            client={client} viewer={readerId} householdId={householdId}
            openAccount={(id) => router.push({ pathname: "/account/[id]", params: { id } })} />
        ) : null}

        <View className="gap-4">
          {readerId && householdId && profile.data && accounts.data ? (
            <ManualPlaidComparison key={`${readerId}:${householdId}`} accounts={accounts.data}
              scope={{ readerId, householdId }} timeZone={profile.data.timezone}
              ready={!accounts.isFetching && !accounts.isPlaceholderData && !profile.isFetching}
              refresh={() => { void accounts.refetch(); void profile.refetch(); }}
              openActivity={(id, opener) =>
                openModal({ pathname: "/account/activity/[id]", params: { id } }, opener, () => heading.current)} />
          ) : null}
          {candidates.length > 0 ? (
            <Text accessibilityRole="header" aria-level={2} className="px-1 text-lg font-semibold text-ink-900 dark:text-ink-50">
              {candidates.length} possible {candidates.length === 1 ? "match" : "matches"}
            </Text>
          ) : null}
          {candidates.length === 0 ? (
            <Card className="overflow-hidden">
              <EmptyState
                icon="checkmark-circle-outline"
                title="No likely linked duplicates"
                message="Your active linked accounts do not share the strong identity signals Mintea requires before suggesting a merge."
              />
            </Card>
          ) : (
            <View className="gap-4">
              {candidates.map((candidate) => {
                const keepId =
                  keepByCandidate[candidate.id] ??
                  candidate.recommendedKeepId;
                const isPreviewing =
                  previewMerge.isPending &&
                  previewMerge.variables?.candidate.id === candidate.id;
                const isMerging =
                  merge.isPending &&
                  merge.variables?.candidate.id === candidate.id;
                const candidatePreview =
                  preview?.candidateId === candidate.id &&
                  preview.keepId === keepId
                    ? preview.data
                    : null;
                const error =
                  (previewMerge.isError &&
                    previewMerge.variables?.candidate.id === candidate.id) ||
                  (merge.isError &&
                    merge.variables?.candidate.id === candidate.id)
                    ? (
                        (merge.isError
                          ? merge.error
                          : previewMerge.error) as Error
                      ).message
                    : null;

                return (
                  <DuplicateReviewCard
                    key={candidate.id}
                    candidate={candidate}
                    keepId={keepId}
                    preview={candidatePreview}
                    useVerifiedBalances={!!candidatePreview && preview?.verifiedBalanceRevision === candidatePreview.revision}
                    onVerifiedBalancesChange={(useVerified) => {
                      if (!candidatePreview?.verified_balance_matches || previewMerge.isPending || merge.isPending) return;
                      setPreview((current) => current?.data === candidatePreview
                        ? { ...current, verifiedBalanceRevision: useVerified ? candidatePreview.revision : undefined }
                        : current);
                    }}
                    previewing={isPreviewing}
                    merging={isMerging}
                    disabled={previewMerge.isPending || merge.isPending}
                    error={error}
                    onKeepChange={(id) => {
                      setKeepByCandidate((current) => ({
                        ...current,
                        [candidate.id]: id,
                      }));
                      if (preview?.candidateId === candidate.id) {
                        setPreview(null);
                      }
                      previewMerge.reset();
                      merge.reset();
                    }}
                    onPreview={() => {
                      report(null);
                      previewMerge.reset();
                      merge.reset();
                      previewMerge.mutate({ candidate, keepId });
                    }}
                    onCancelPreview={() => {
                      setPreview(null);
                      previewMerge.reset();
                      merge.reset();
                    }}
                    onBackup={() => {
                      setPreview(null);
                      router.push("/export/archive");
                    }}
                    onMerge={() => {
                      report(null);
                      merge.reset();
                      merge.mutate({ candidate, keepId });
                    }}
                  />
                );
              })}
            </View>
          )}
        </View>
      </ScrollView>
    </Screen>
  );
}

export default function DuplicateAccountsRoute() {
  return (
    <RequireAuth>
      <DuplicateAccounts />
    </RequireAuth>
  );
}
