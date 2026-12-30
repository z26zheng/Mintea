import { Platform, Pressable, Text, View } from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import {
  accountDisplayBalance,
  formatFullDate,
  formatMoney,
  formatPlaidPhoneNumber,
  type AccountMergeReview,
  type AccountWithInstitution,
  type DuplicateAccountCandidate,
  type TransactionRow,
  type TransferCandidateRow,
} from "@mintea/core";

import { useTheme } from "../lib/theme";
import { accountChoiceLabel, type AccountQualifiers } from "../lib/accountDisambiguation";
import { moveInlineRadio } from "../lib/choiceKeyboard";
import { useInlineFocus } from "../lib/useInlineFocus";
import { Badge, Button, Card, IconBadge, Money } from "./ui";

export function DuplicateAccountsBanner({
  count,
  onPress,
}: {
  count: number;
  onPress: () => void;
}) {
  const { colors } = useTheme();
  const noun = count === 1 ? "match" : "matches";

  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`Review ${count} possible duplicate account ${noun}`}
      className="mx-4 mt-4 rounded-2xl border border-mint-200 dark:border-mint-800 bg-mint-50 dark:bg-mint-950 active:opacity-80"
    >
      <View className="flex-row items-center gap-3 p-4">
        <View className="h-10 w-10 rounded-full bg-mint-100 dark:bg-mint-900 items-center justify-center">
          <Ionicons
            accessible={false} aria-hidden
            name="shield-checkmark-outline"
            size={21}
            color={colors.accent}
          />
        </View>
        <View className="flex-1 min-w-0">
          <Text className="text-base font-semibold text-ink-900 dark:text-ink-50">
            Review {count} possible duplicate {noun}
          </Text>
          <Text className="text-sm text-ink-600 dark:text-ink-300 mt-0.5">
            Prevent double-counted balances and transactions.
          </Text>
        </View>
        <Ionicons name="chevron-forward" size={18} color={colors.textMuted} accessible={false} aria-hidden />
      </View>
    </Pressable>
  );
}

function connectionHealth(account: AccountWithInstitution): string {
  switch (account.institution?.status) {
    case "good":
      return "Connected";
    case "pending_expiration":
      return "Renew soon";
    case "login_required":
      return "Needs login";
    case "error":
      return "Connection error";
    case "revoked":
      return "Disconnected";
    default:
      return "Unknown status";
  }
}

function plaidProfileLabel(account: AccountWithInstitution): string {
  const phone = account.institution?.phoneNumber;
  return phone
    ? `Plaid profile ${formatPlaidPhoneNumber(phone)}`
    : "Plaid profile not recorded";
}

function AccountChoice({
  account,
  selected,
  recommended,
  disabled,
  onPress,
  className = "",
}: {
  account: AccountWithInstitution;
  selected: boolean;
  recommended: boolean;
  disabled: boolean;
  onPress: () => void;
  className?: string;
}) {
  const { colors } = useTheme();
  const displayBalance = accountDisplayBalance(account);

  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="radio"
      accessibilityState={{ checked: selected, disabled }}
      aria-checked={selected}
      accessibilityLabel={[
        `Keep ${account.name} from ${
          account.institution?.name ?? "this connection"
        }`,
        plaidProfileLabel(account),
        connectionHealth(account),
      ].join(", ")}
      className={`min-h-20 rounded-xl border p-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500 ${
        selected
          ? "border-mint-500 bg-mint-50 shadow-sm shadow-mint-950/5 dark:border-mint-500 dark:bg-mint-950"
          : "border-ink-200 bg-white hover:bg-ink-50 active:bg-ink-100 dark:border-ink-700 dark:bg-ink-900 dark:hover:bg-ink-800"
      } ${disabled ? "opacity-60" : ""} ${className}`}
    >
      <View className="flex-row items-start gap-3">
        <View
          className={`mt-0.5 h-5 w-5 rounded-full border-2 items-center justify-center ${
            selected
              ? "border-mint-600 dark:border-mint-400"
              : "border-ink-300 dark:border-ink-600"
          }`}
        >
          {selected ? (
            <View className="h-2.5 w-2.5 rounded-full bg-mint-600 dark:bg-mint-400" />
          ) : null}
        </View>

        <View className="flex-1 min-w-0">
          <View className="flex-row flex-wrap items-start justify-between gap-2">
            <View className="min-w-0 grow basis-36 flex-row items-center gap-2 flex-wrap">
              <Text
                className="text-base font-semibold text-ink-900 dark:text-ink-50 shrink web:[overflow-wrap:anywhere]"
              >
                {account.name}
              </Text>
              {recommended ? <Badge label="Recommended" tone="accent" /> : null}
            </View>
            <View className="max-w-full items-end">
              <Money
                cents={displayBalance.cents}
                currency={account.currency}
                size="sm"
              />
              {displayBalance.isOwed ? (
                <Text className="text-xs text-ink-500 dark:text-ink-400">
                  owed
                </Text>
              ) : null}
            </View>
          </View>
          <Text
            numberOfLines={2}
            className="text-sm text-ink-500 dark:text-ink-400 mt-0.5"
          >
            {account.institution?.name ?? "Linked account"}
            {account.mask ? ` · ••${account.mask}` : ""}
          </Text>
          <Text
            className="text-xs text-ink-600 dark:text-ink-300 mt-1"
          >
            {plaidProfileLabel(account)} · {connectionHealth(account)}
          </Text>
        </View>
      </View>
    </Pressable>
  );
}

function sampleDates(dates: string[], count: number) {
  const more = count - dates.length;
  return dates.map((date) => formatFullDate(date)).join(" · ") +
    (more > 0 ? ` · ${more.toLocaleString()} more` : "");
}

function MergeBalanceChoice({ preview, currency, checked, disabled, change }: {
  preview: AccountMergeReview;
  currency: string;
  checked: boolean;
  disabled: boolean;
  change: (checked: boolean) => void;
}) {
  const { colors } = useTheme();
  const count = preview.verified_balance_matches;
  if (!count) return null;
  const label = `Use verified ${currency} for ${count.toLocaleString()} matching ${count === 1 ? "date" : "dates"}`;
  return (
    <View className="mt-3 gap-1 rounded-2xl border border-mint-200 bg-mint-50 px-3 pb-3 pt-1 dark:border-mint-800 dark:bg-mint-950">
      <Pressable accessibilityRole="checkbox" accessibilityLabel={label} aria-checked={checked}
        accessibilityState={{ checked, disabled }} disabled={disabled} onPress={() => change(!checked)}
        className="min-h-11 flex-row items-center gap-2 rounded-lg py-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-600 dark:focus-visible:ring-mint-300">
        <Ionicons name={checked ? "checkbox" : "square-outline"} size={22} color={colors.accent} accessible={false} aria-hidden />
        <Text className="min-w-0 flex-1 text-sm font-semibold leading-5 text-mint-950 dark:text-mint-100">{label}</Text>
      </Pressable>
      <Text className="text-sm leading-5 text-ink-700 dark:text-ink-200">
        Both connections report the same balance. Only the old connection recorded its currency.
        {" "}{checked ? "Mintea will fill in the missing currency without changing any amounts."
          : "Leave this off to keep that history unverified. Your chart may have gaps."}
      </Text>
      <Text className="mt-1 text-xs leading-5 text-mint-900 dark:text-mint-200">
        {sampleDates(preview.verified_balance_match_dates, count)}
      </Text>
    </View>
  );
}

function ImpactStat({ value, label }: { value: number; label: string }) {
  return (
    <View className="flex-1 min-w-24 rounded-xl bg-ink-50 dark:bg-ink-800 px-3 py-3">
      <Text className="text-xl font-bold tabular-nums text-ink-900 dark:text-ink-50">
        {value}
      </Text>
      <Text className="text-xs text-ink-500 dark:text-ink-400 mt-0.5">
        {label}
      </Text>
    </View>
  );
}

export function DuplicateReviewCard({
  candidate,
  keepId,
  onKeepChange,
  preview,
  useVerifiedBalances,
  onVerifiedBalancesChange,
  previewing = false,
  merging = false,
  disabled = false,
  error,
  onPreview,
  onMerge,
  onCancelPreview,
  onBackup,
}: {
  candidate: DuplicateAccountCandidate;
  keepId: string;
  onKeepChange: (id: string) => void;
  preview?: AccountMergeReview | null;
  useVerifiedBalances: boolean;
  onVerifiedBalancesChange: (checked: boolean) => void;
  previewing?: boolean;
  merging?: boolean;
  disabled?: boolean;
  error?: string | null;
  onPreview: () => void;
  onMerge: () => void;
  onCancelPreview: () => void;
  onBackup: () => void;
}) {
  const keep =
    candidate.first.id === keepId ? candidate.first : candidate.second;
  const archive =
    candidate.first.id === keepId ? candidate.second : candidate.first;
  const interactionLocked = disabled || previewing || merging;
  const focus = useInlineFocus<"review" | "preview">();
  const settings = preview ? [
    [preview.source_rules, "transaction rules"], [preview.source_bills, "bill schedules"],
    [preview.source_savings_links, "savings links"], [preview.source_alerts, "account alerts"],
  ] as const : [];
  const retainedSettings = settings.filter(([count]) => count > 0).map(([count, label]) => `${count} ${label}`);

  return (
    <Card className="overflow-hidden">
      <View
        className={`h-1 ${
          candidate.confidence === "high" ? "bg-mint-500" : "bg-amber-500"
        }`}
      />
      <View className="p-4">
        <View className="flex-row items-start gap-3">
          <IconBadge
            name="git-compare-outline"
            size={42}
            tone={candidate.confidence === "high" ? "accent" : "warning"}
          />
          <View className="min-w-0 flex-1">
            <View className="flex-row flex-wrap items-start justify-between gap-2">
              <Text className="min-w-40 flex-1 text-base font-semibold text-ink-900 dark:text-ink-50">
                These may be the same account
              </Text>
              <Badge
                label={
                  candidate.confidence === "high" ? "Strong match" : "Possible"
                }
                tone={candidate.confidence === "high" ? "accent" : "warning"}
              />
            </View>
            <Text className="mt-1 text-sm leading-5 text-ink-500 dark:text-ink-400">
              Choose the connection Mintea should keep syncing.
            </Text>
          </View>
        </View>

        <View className="mt-4 flex-row flex-wrap gap-2">
          {candidate.reasons.slice(1).map((reason) => (
            <View
              key={reason}
              className="rounded-full bg-ink-100 px-2.5 py-1 dark:bg-ink-800"
            >
              <Text className="text-xs text-ink-600 dark:text-ink-300">
                {reason}
              </Text>
            </View>
          ))}
        </View>

        <Text className="mb-2 mt-5 text-xs font-semibold uppercase tracking-wider text-ink-500 dark:text-ink-400">
          Keep this connection
        </Text>
        <View accessibilityRole="radiogroup" accessibilityLabel="Connection to keep" className="gap-2 md:flex-row"
          {...(Platform.OS === "web" ? { onKeyDown: moveInlineRadio } : {})}>
          <AccountChoice
            account={candidate.first}
            selected={candidate.first.id === keepId}
            recommended={candidate.first.id === candidate.recommendedKeepId}
            disabled={interactionLocked}
            onPress={() => onKeepChange(candidate.first.id)}
            className="md:flex-1"
          />
          <AccountChoice
            account={candidate.second}
            selected={candidate.second.id === keepId}
            recommended={candidate.second.id === candidate.recommendedKeepId}
            disabled={interactionLocked}
            onPress={() => onKeepChange(candidate.second.id)}
            className="md:flex-1"
          />
        </View>

        {preview ? (
          <View className="mt-5">
            <Text ref={focus.target<Text>("review")} tabIndex={-1} accessibilityRole="header" aria-level={3}
              className="text-sm font-semibold text-ink-900 dark:text-ink-50">
              What will happen
            </Text>
            <View className="flex-row flex-wrap gap-2 mt-2">
              <ImpactStat
                value={preview.transaction_count_to_move}
                label="transactions moved"
              />
              <ImpactStat
                value={preview.overlapping_transaction_count}
                label="overlapping bank transactions archived"
              />
              <ImpactStat
                value={preview.balance_dates_to_copy}
                label="balance-history days copied"
              />
              {preview.receipts_to_move ? <ImpactStat value={preview.receipts_to_move} label="receipt files kept on matching transactions" /> : null}
              {preview.transfers_to_unlink ? <ImpactStat value={preview.transfers_to_unlink} label="transfer links removed" /> : null}
            </View>

            <MergeBalanceChoice preview={preview} currency={keep.currency} checked={useVerifiedBalances}
              disabled={interactionLocked} change={onVerifiedBalancesChange} />
            <View className="rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900 p-3 mt-3">
              <Text className="text-sm text-amber-900 dark:text-amber-200">
                <Text className="font-semibold">
                  {archive.name} ({plaidProfileLabel(archive)})
                </Text>{" "}
                will stop syncing and leave net worth. This merge can’t be undone.
              </Text>
              {preview.verified_balance_conflicts > 0 ? (
                <View className="mt-2 gap-1">
                  <Text className="text-sm leading-5 text-amber-900 dark:text-amber-200">
                    The amount or currency differs on {preview.verified_balance_conflicts.toLocaleString()} {preview.verified_balance_conflicts === 1 ? "date" : "dates"}.
                    {" "}Mintea will keep the selected connection’s {preview.verified_balance_conflicts === 1 ? "record for that date." : "records for those dates."}
                  </Text>
                  <Text className="text-xs leading-5 text-amber-800 dark:text-amber-300">
                    {sampleDates(preview.verified_balance_conflict_dates, preview.verified_balance_conflicts)}
                  </Text>
                </View>
              ) : null}
              {retainedSettings.length ? <Text className="mt-1.5 text-sm text-amber-900 dark:text-amber-200">
                Records tied to the old account stay there ({retainedSettings.join(", ")}). Save the details before merging if you want to set them up again.
              </Text> : null}
              {preview.transfers_to_unlink ? <Text className="mt-1.5 text-sm text-amber-900 dark:text-amber-200">
                Unlinked entries stay in Activity and may count separately in reports.
              </Text> : null}
              {preview.source_item_will_be_empty ? (
                <Text className="text-xs text-amber-700 dark:text-amber-300 mt-1.5">
                  This is the last active account on the old bank connection.
                  Confirming will disconnect that connection and keep the other one active.
                </Text>
              ) : null}
            </View>

            <Text className="text-sm text-ink-500 dark:text-ink-400 mt-3">
              <Text className="font-semibold text-ink-700 dark:text-ink-200">
                {keep.name} ({plaidProfileLabel(keep)})
              </Text>{" "}
              keeps its identity, current balance, settings, and edited
              transaction details.
            </Text>

            <View className="mt-3 items-start gap-1">
              <Button label="Back up before merging" variant="secondary" onPress={onBackup} disabled={interactionLocked} />
              <Text className="text-xs text-ink-500 dark:text-ink-400">
                The archive saves your account data. Save any receipt files you want separately from Activity.
              </Text>
            </View>

            <View className="flex-col sm:flex-row gap-3 mt-4">
              <Button
                label="Cancel"
                variant="secondary"
                onPress={() => { focus.request("preview"); onCancelPreview(); }}
                disabled={interactionLocked}
                className="w-full sm:flex-1 px-2"
              />
              <Button
                label={preview.source_item_will_be_empty ? "Merge and disconnect" : "Merge accounts"}
                onPress={() => { focus.request("preview"); onMerge(); }}
                loading={merging}
                disabled={disabled}
                className="w-full sm:flex-1 px-2"
              />
            </View>
          </View>
        ) : (
          <Button
            // A rejected confirmation clears the preview before the account
            // refresh finishes. Wait for the retry button to be enabled.
            ref={interactionLocked ? undefined : focus.target<View>("preview")}
            label="Preview merge"
            onPress={() => { focus.request("review"); onPreview(); }}
            loading={previewing}
            disabled={disabled}
            className="mt-5"
          />
        )}

        {error ? (
          <View className="mt-3 rounded-xl bg-red-50 px-3 py-2.5 dark:bg-red-950/40">
            <Text
              ref={interactionLocked ? undefined : focus.target<Text>("review")}
              tabIndex={-1}
              accessibilityLiveRegion="polite"
              className="text-sm text-red-700 dark:text-red-300"
            >
              {error}
            </Text>
          </View>
        ) : null}
      </View>
    </Card>
  );
}

export function TransferMatchPanel<Candidate extends TransferCandidateRow>({
  transaction,
  pairedTransaction,
  pairedAccountName,
  accountQualifiers,
  candidates,
  loading = false,
  error,
  matchingId,
  unlinking = false,
  disabled = false,
  onMatch,
  onUnlink,
  onOpenPair,
}: {
  transaction: TransactionRow;
  pairedTransaction?: TransactionRow | null;
  pairedAccountName?: string | null;
  accountQualifiers?: AccountQualifiers;
  candidates: Candidate[];
  loading?: boolean;
  error?: string | null;
  matchingId?: string | null;
  unlinking?: boolean;
  disabled?: boolean;
  onMatch: (candidate: Candidate) => void;
  onUnlink: () => void;
  onOpenPair?: () => void;
}) {
  if (!transaction.transfer_pair_id && !error && candidates.length === 0) {
    return null;
  }

  return (
    <Card className="overflow-hidden mb-5">
      <View className="p-4">
        <View className="flex-row items-start justify-between gap-3">
          <View className="flex-1">
            <Text accessibilityRole="header" aria-level={2} className="text-base font-semibold text-ink-900 dark:text-ink-50">
              {transaction.transfer_pair_id
                ? "Linked transfer"
                : "Possible transfer"}
            </Text>
            <Text className="text-sm text-ink-500 dark:text-ink-400 mt-1">
              {transaction.transfer_pair_id
                ? "Both sides are counted once and excluded from cash flow."
                : "Match the other side to avoid counting this as income or spending."}
            </Text>
          </View>
          <Badge
            label={transaction.transfer_pair_id ? "Matched" : "Suggested"}
            tone="accent"
          />
        </View>

        {transaction.transfer_pair_id ? (
          <View className="mt-3">
            <View className="rounded-xl bg-ink-50 dark:bg-ink-800 p-3">
              {pairedTransaction ? (
                <View className="flex-row items-center gap-3">
                  <View className="flex-1 min-w-0">
                    <Text
                      numberOfLines={1}
                      className="text-sm font-semibold text-ink-900 dark:text-ink-50"
                    >
                      {pairedTransaction.description}
                    </Text>
                    <Text className="text-xs text-ink-500 dark:text-ink-400 mt-0.5">
                      {pairedAccountName ?? "Another account"} ·{" "}
                      {formatFullDate(pairedTransaction.date)}
                    </Text>
                  </View>
                  <Text className="text-sm font-semibold tabular-nums text-ink-900 dark:text-ink-50">
                    {formatMoney(pairedTransaction.amount_cents, {
                      currency: pairedTransaction.currency,
                    })}
                  </Text>
                </View>
              ) : (
                <Text className="text-sm text-ink-500 dark:text-ink-400">
                  {loading
                    ? "Loading the other side…"
                    : "Both transactions must be available to change this match."}
                </Text>
              )}
            </View>

            <View className="mt-3 flex-row flex-wrap gap-2">
              {onOpenPair ? <Button label="View other entry" variant="secondary" onPress={onOpenPair} disabled={disabled} /> : null}
              <Button label="Unlink transfer" variant="secondary" onPress={onUnlink} loading={unlinking} disabled={disabled} />
            </View>
          </View>
        ) : loading ? (
          <Text className="text-sm text-ink-500 dark:text-ink-400 mt-3">
            Looking for an exact opposite amount…
          </Text>
        ) : (
          <View className="gap-2 mt-3">
            {candidates.map((candidate) => {
              const accountName = accountChoiceLabel({ id: candidate.account_id, name: candidate.account_name }, accountQualifiers);
              const disambiguated = accountQualifiers?.has(candidate.account_id);
              return (
                <View
                  key={candidate.id}
                  className="rounded-xl bg-ink-50 dark:bg-ink-800 p-3"
                >
                  <View className="flex-row items-center gap-3">
                    <View className="flex-1 min-w-0">
                      <Text
                        numberOfLines={1}
                        className="text-sm font-semibold text-ink-900 dark:text-ink-50"
                      >
                        {candidate.description}
                      </Text>
                      <Text
                        numberOfLines={disambiguated ? undefined : 1}
                        className="text-xs text-ink-500 dark:text-ink-400 mt-0.5"
                      >
                        {accountName} ·{" "}
                        {formatFullDate(candidate.date)}
                        {candidate.days_apart === 0
                          ? " · same day"
                          : ` · ${candidate.days_apart} ${
                              candidate.days_apart === 1 ? "day" : "days"
                            } apart`}
                      </Text>
                    </View>
                    <Text className="text-sm font-semibold tabular-nums text-ink-900 dark:text-ink-50">
                      {formatMoney(candidate.amount_cents, {
                        currency: candidate.currency,
                      })}
                    </Text>
                  </View>
                  <Button
                    label="Match transfer"
                    accessibilityLabel={disambiguated ? `Match transfer with ${accountName}` : undefined}
                    variant="secondary"
                    onPress={() => onMatch(candidate)}
                    loading={matchingId === candidate.id}
                    disabled={disabled || Boolean(matchingId && matchingId !== candidate.id)}
                    className="mt-3"
                  />
                </View>
              );
            })}
          </View>
        )}

        {error ? (
          <Text
            accessibilityLiveRegion="polite"
            className="text-sm text-red-700 dark:text-red-300 mt-3"
          >
            {error}
          </Text>
        ) : null}
      </View>
    </Card>
  );
}
