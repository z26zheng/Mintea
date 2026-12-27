import { useRef, useState } from 'react';
import { Platform, Pressable, Text, View } from 'react-native';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  createManualAccountRule, queryKeys, readManualAccountRule,
  type ManualAccountRuleSource, type TagRow,
} from '@mintea/core';

import { useAuth } from '../lib/auth';
import { moveInlineRadio } from '../lib/choiceKeyboard';
import { withRequestDeadline } from '../lib/requestDeadline';
import { useRouteModal } from '../lib/routeModal';
import { DialogFocusReturn } from './DialogFocusReturn';
import { LedgerActionDialog } from './LedgerActionDialog';
import { Switch } from './Switch';
import { Button, Divider, ErrorNotice, Field, SettingRow } from './ui';

type Review = { key: string; reader: object; source: ManualAccountRuleSource; accountName: string; merchant?: string; category?: string };
type Actions = Parameters<typeof createManualAccountRule>[2];
const detail = 'text-sm leading-5 text-ink-600 dark:text-ink-300';

function saveError(error: Error) {
  const { code } = error as Error & { code?: string };
  if (code === '23505') return 'A rule already exists for this description and account. Open Transaction rules to manage it.';
  if (code === '40001' || code === '42501' || code === '22023') return 'The transaction or its access changed. Reopen it to review the latest details.';
  return 'Could not confirm the rule. Check Transaction rules before trying again.';
}

export function ManualAccountRuleAction({ source, accountName, accountRevision, merchant, category, tags, disabled, hasUnsavedEdits, canContinue }: {
  source: ManualAccountRuleSource; accountName: string; accountRevision: string; merchant?: string; category?: string;
  tags: TagRow[]; disabled: boolean; hasUnsavedEdits: boolean; canContinue: () => boolean;
}) {
  const { client, sessionScope, isCurrentSession } = useAuth();
  const openModal = useRouteModal();
  const cache = useQueryClient();
  const rules = useQuery({
    queryKey: [...queryKeys.transactionRules, source.transactionId, source.revision, accountRevision],
    queryFn: ({ signal }) => readManualAccountRule(client, source, signal),
    refetchOnMount: 'always',
  });
  const trigger = useRef<View>(null);
  const inFlight = useRef(false);
  const [review, setReview] = useState<Review | null>(null);
  const [saved, setSaved] = useState<{ id: string; key: string; reader: object } | null>(null);
  const key = JSON.stringify([source, accountName, accountRevision, merchant, category]);
  const savedId = saved?.reader === sessionScope && saved.key === key ? saved.id : undefined;
  const rulesReady = rules.isSuccess && !rules.isPaused && !rules.isFetching && !rules.isPlaceholderData;
  const existing = rulesReady ? rules.data : null;
  const latest = useRef({ key, reader: sessionScope, canContinue, disabled, rulesReady });
  latest.current = { key, reader: sessionScope, canContinue, disabled, rulesReady };
  const confirmed = savedId && (!rulesReady || existing?.id === savedId) ? savedId : undefined;
  const validReview = Boolean(review && review.key === key && review.reader === sessionScope && !disabled);

  const save = useMutation({
    networkMode: 'always', retry: false, gcTime: 0,
    mutationFn: ({ review, actions }: { review: Review; actions: Actions }) => withRequestDeadline(
      (signal) => createManualAccountRule(client, review.source, actions, signal), 'Could not confirm the rule.', 15_000),
    onSuccess: (id, request) => {
      if (!isCurrentSession() || latest.current.reader !== request.review.reader || latest.current.key !== request.review.key) return;
      setSaved({ id, key: request.review.key, reader: request.review.reader });
      setReview(null);
    },
    onSettled: (_id, _error, request) => {
      inFlight.current = false;
      if (isCurrentSession() && latest.current.reader === request.review.reader) {
        void cache.invalidateQueries({ queryKey: queryKeys.transactionRules });
      }
    },
  });

  function open() {
    if (disabled || !rulesReady || inFlight.current || !isCurrentSession() || !canContinue()) return;
    save.reset();
    setReview({ key, reader: sessionScope, source, accountName, ...(merchant ? { merchant } : {}), ...(category ? { category } : {}) });
  }

  function submit(actions: Actions) {
    const current = latest.current;
    if (!review || inFlight.current || save.isError || current.key !== review.key || current.reader !== review.reader ||
        current.disabled || !current.rulesReady || existing || !isCurrentSession() || !current.canContinue()) return;
    inFlight.current = true;
    save.mutate({ review, actions });
  }

  function close() {
    if (!inFlight.current) setReview(null);
  }

  function viewRules(ruleId?: string) {
    if (!isCurrentSession() || inFlight.current || !canContinue()) return;
    openModal(ruleId ? { pathname: '/rules', params: { ruleId } } : '/rules',
      trigger.current, () => trigger.current);
  }

  return (
    <View className="gap-2">
      {confirmed ? <Text accessibilityLiveRegion="polite" className="text-sm font-medium text-mint-800 dark:text-mint-200">Rule saved.</Text> : null}
      <View className="self-start">
        {confirmed || existing ? <Button ref={trigger} label="Manage saved rule" variant="secondary" disabled={disabled}
          onPress={() => viewRules(confirmed ?? existing?.id)} />
          : <Button ref={trigger} label="Set up a rule" variant="secondary" disabled={disabled || !rulesReady} onPress={open} />}
      </View>
      {hasUnsavedEdits ? <Text className={detail}>Save or reset your edits to continue.</Text> : null}
      {existing?.manual_account_only === false ? <Text className={detail}>
        An earlier rule uses this description. Remove it in Transaction rules before setting up a rule for manual entries and file imports.
      </Text> : null}
      {rules.isError ? <ErrorNotice message="Could not load rules for this account." onRetry={() => { void rules.refetch(); }} /> : null}
      {review ? <LedgerActionDialog title="Review new rule" onClose={close} dismissOnBackdrop={!save.isPending}>
        <DialogFocusReturn fallback={trigger} />
        {!validReview ? <ErrorNotice message="The transaction or its access changed. Reopen it to review the latest details." /> : (
          <ManualAccountRuleReview review={review} tags={tags} busy={save.isPending} disabled={!rulesReady || Boolean(existing) || save.isError}
            error={save.error ? saveError(save.error) : undefined} onClose={close} onSave={submit} />
        )}
        {(existing || save.isError) && validReview ? <Button label="Open Transaction rules" variant="secondary"
          disabled={save.isPending} onPress={() => { close(); viewRules(existing?.id); }} /> : null}
      </LedgerActionDialog> : null}
    </View>
  );
}

function ManualAccountRuleReview({ review, tags, busy, disabled, error, onClose, onSave }: {
  review: Review; tags: TagRow[]; busy: boolean; disabled: boolean; error?: string;
  onClose: () => void; onSave: (actions: Actions) => void;
}) {
  const { source } = review;
  const [merchant, setMerchant] = useState(false);
  const [category, setCategory] = useState(false);
  const [tagId, setTag] = useState<string | null>(null);
  const [flagForReview, setFlag] = useState(false);
  const [search, setSearch] = useState('');
  const locked = busy || disabled;
  const missingLabels = [!source.categoryId && 'category', !source.merchantId && 'merchant'].filter(Boolean).join(' or ');
  const choices = tags.filter((tag) => tag.household_id === source.householdId);
  const tagAvailable = tagId === null || choices.some(({ id }) => id === tagId);
  const options = [{ id: null, name: 'No tag' }, ...choices.filter(({ name }) => name.toLowerCase().includes(search.trim().toLowerCase()))];
  const tabStop = options.some(({ id }) => id === tagId) ? tagId : null;
  const actions = { merchantId: merchant ? source.merchantId : null, categoryId: category ? source.categoryId : null, tagId, flagForReview };
  const hasAction = Boolean(actions.merchantId || actions.categoryId || actions.tagId || flagForReview);

  return (
    <View className="gap-3">
      <View className="gap-1 rounded-xl bg-ink-50 p-3 dark:bg-ink-800">
        <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50" selectable>{source.description}</Text>
        <Text className={detail}>
          {review.accountName} · {source.currency} · {source.direction === 'outflow' ? 'Money out' : 'Money in'}
        </Text>
      </View>
      <Text className={detail}>Matches future manual entries and supported statement imports in this account. The description must match exactly, ignoring case and extra spaces. Existing transactions keep their saved details.</Text>
      {missingLabels ? <Text className={detail}>
        To fill in a {missingLabels} on future matches, choose it under Organize, save the transaction, and reopen Set up a rule.
      </Text> : null}
      <View className="gap-1">
        {review.merchant ? <SettingRow label={`Set merchant to ${review.merchant}`} description="Fills in a missing merchant."
          right={<Switch accessibilityLabel={`Set merchant to ${review.merchant}`} disabled={locked} value={merchant} onValueChange={setMerchant} />} /> : null}
        {review.merchant && review.category ? <Divider /> : null}
        {review.category ? <SettingRow label={`Set category to ${review.category}`} description="Fills in a missing category."
          right={<Switch accessibilityLabel={`Set category to ${review.category}`} disabled={locked} value={category} onValueChange={setCategory} />} /> : null}
        {review.category || review.merchant ? <Divider /> : null}
        <SettingRow label="Flag for review" description="Adds matching entries to your review queue."
          right={<Switch accessibilityLabel="Flag for review" disabled={locked} value={flagForReview} onValueChange={setFlag} />} />
      </View>
      {choices.length > 0 || tagId !== null ? (
        <View className="gap-2">
          <Text className="text-sm font-medium text-ink-900 dark:text-ink-50">Tag to add</Text>
          {choices.length > 8 ? <Field label="Find a tag" value={search} onChangeText={setSearch} editable={!locked} /> : null}
          <View accessibilityRole="radiogroup" accessibilityLabel="Tag to add"
            {...(Platform.OS === 'web' ? { onKeyDown: moveInlineRadio } : {})} className="flex-row flex-wrap gap-2">
            {options.map(({ id, name }) => (
              <Pressable key={id ?? 'none'} accessibilityRole="radio" accessibilityLabel={name} accessibilityState={{ checked: tagId === id, disabled: locked }}
                aria-checked={tagId === id} tabIndex={Platform.OS === 'web' ? (!locked && id === tabStop ? 0 : -1) : undefined}
                disabled={locked} onPress={() => setTag(id)}
                className={`min-h-11 max-w-full justify-center rounded-xl border px-3 py-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-600 ${tagId === id ? 'border-mint-600 bg-mint-50 dark:bg-mint-950' : 'border-ink-300 dark:border-ink-700'}`}>
                <Text className="text-sm text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">{name}</Text>
              </Pressable>
            ))}
          </View>
          {options.length === 1 && search.trim() ? <Text className={detail}>No tags match your search.</Text> : null}
          {!tagAvailable ? <ErrorNotice message="The selected tag is unavailable. Choose a tag again or select No tag." /> : null}
        </View>
      ) : null}
      {error ? <ErrorNotice message={error} /> : null}
      <View className="flex-row flex-wrap gap-2">
        <Button label="Cancel" variant="secondary" disabled={busy} onPress={onClose} />
        <Button label="Create rule" loading={busy} disabled={locked || !tagAvailable || !hasAction}
          onPress={() => { if (!locked && tagAvailable && hasAction) onSave(actions); }} />
      </View>
    </View>
  );
}
