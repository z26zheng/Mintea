import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Platform, Pressable, Text, TextInput, View } from 'react-native';
import { useFocusEffect, useIsFocused, useRouter } from 'expo-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  budgetProgress, fetchBudgetTagActivity, fetchBudgetTagPlans, fetchTags, formatBudgetAmount, formatMoney, formatShortDate,
  parseBudgetAmount, queryKeys, removeBudgetTagPlan, saveBudgetTagPlan, type BudgetTagPlanRow, type BudgetTagSpending,
  type DateRange, type MinteaClient, type TagRow,
} from '@mintea/core';

import { decimalKeyboardAmount } from '../../lib/formKeyboard';
import { focusReturnedControl } from '../../lib/modalRouteFocus';
import { SpendingTransactions } from '../SpendingTransactions';
import { Button, ErrorNotice, Field, Money, Skeleton } from '../ui';
import { useHouseholdCalendarReady, useRequireHouseholdCalendar } from '../../lib/householdCalendar';
import { BudgetDialog } from './BudgetDialog';
import { budgetMonthLabel } from './BudgetMonthNavigation';
import { useReportBudgetDraft, type BudgetDraftChange } from './useBudgetDialogHandoff';

const muted = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const heading = 'text-base font-semibold text-ink-900 dark:text-ink-50';
const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-500';

type Period = NonNullable<Awaited<ReturnType<typeof fetchBudgetTagActivity>>['current']>;

function TagEvidence({ title, range, activity }: { title: string; range: DateRange; activity: BudgetTagSpending }) {
  const [expanded, setExpanded] = useState(false);
  const entriesId = useId();
  const count = activity.transactions.length;
  return (
    <View className="overflow-hidden rounded-xl border border-ink-100 dark:border-ink-800">
      <View className="flex-row flex-wrap items-start justify-between gap-2 px-3 pt-3">
        <Text accessibilityRole="header" aria-level={4} className={heading}>{title}</Text>
        <Text className={muted}>{formatShortDate(range.start)} – {formatShortDate(range.end)}</Text>
      </View>
      <View className="flex-row flex-wrap gap-3 px-3 py-2">
        {([
          ['Charges', activity.chargesCents], ['Credits', activity.creditsCents], ['Net posted', activity.netCents],
        ] as const).map(([label, cents]) => (
          <View key={label} className="min-w-[82px] flex-1 gap-1">
            <Text className="text-xs text-ink-600 dark:text-ink-300">{label}</Text>
            <Money cents={cents} size="sm" />
          </View>
        ))}
      </View>
      {count ? <>
        <Pressable accessibilityRole="button" accessibilityState={{ expanded }} aria-expanded={expanded} aria-controls={entriesId}
          accessibilityLabel={`${expanded ? 'Hide' : 'View'} ${count.toLocaleString()} ${title.toLowerCase()} ${count === 1 ? 'entry' : 'entries'}`}
          onPress={() => setExpanded((open) => !open)}
          className={`min-h-11 justify-center px-3 hover:bg-ink-50 dark:hover:bg-ink-800 ${focus}`}>
          <Text className="text-sm font-semibold text-mint-700 dark:text-mint-300">
            {expanded ? 'Hide' : 'View'} {count.toLocaleString()} posted {count === 1 ? 'entry' : 'entries'}
          </Text>
        </Pressable>
        <View nativeID={entriesId}>{expanded ? <SpendingTransactions transactions={activity.transactions} showContext currency="USD" /> : null}</View>
      </> : <Text className={`${muted} px-3 pb-3`}>No matching posted activity.</Text>}
    </View>
  );
}

function TagPlanCard({ plan, tag, current, previous, previousPlan, loading, activityError, onEdit, onRemove }: {
  plan: BudgetTagPlanRow;
  tag: TagRow | undefined;
  current?: Period | null;
  previous?: Period | null;
  previousPlan?: BudgetTagPlanRow;
  loading: boolean;
  activityError: boolean;
  onEdit: () => void;
  onRemove: () => void;
}) {
  const [reviewing, setReviewing] = useState(false);
  const detailId = useId();
  const spent = tag ? current?.byTag?.get(tag.id) : undefined;
  const prior = tag ? previous?.byTag?.get(tag.id) : undefined;
  const comparable = spent && prior ? spent.netCents - prior.netCents : Number.NaN;
  const progress = spent && Number.isSafeInteger(plan.cap_cents - spent.netCents) ? budgetProgress(plan.cap_cents, spent.netCents) : null;
  return (
    <View className="gap-3 rounded-xl border border-ink-200 px-3 py-3 dark:border-ink-800 sm:px-4">
      <View className="flex-row flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <View className="min-w-[120px] flex-1 gap-0.5">
          <Text accessibilityRole="header" aria-level={3} className={heading}>{tag?.name ?? 'Unavailable tag'}</Text>
          <Text className={muted}>{formatMoney(plan.cap_cents)} cap</Text>
        </View>
        {tag ? <Pressable accessibilityRole="button" accessibilityLabel={`Edit ${tag.name} cap`} onPress={onEdit}
          className={`min-h-12 justify-center rounded-xl border border-ink-200 px-3 hover:bg-ink-50 dark:border-ink-700 dark:hover:bg-ink-800 ${focus}`}>
          <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">Edit cap</Text>
        </Pressable>
          : <Button label="Remove plan" variant="secondary" onPress={onRemove} />}
      </View>
      {tag ? <>
        {loading ? <Text className={muted}>Checking tagged activity…</Text> : null}
        {!loading && !activityError && !current ? <Text className={muted}>This month hasn’t started.</Text> : null}
        {!loading && current && !spent ? <Text className={muted}>Complete activity is unavailable for this tag.</Text> : null}
        {spent && progress ? <>
          <View className="flex-row flex-wrap justify-between gap-2">
            <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">{spent.netCents < 0 ? 'Net credit' : 'Net posted'}</Text>
            <Money cents={Math.abs(spent.netCents)} size="sm" />
          </View>
          <View accessibilityRole="progressbar" accessibilityLabel={`${tag.name} share of cap used`}
            accessibilityValue={{ min: 0, max: 100, now: Math.min(100, Math.round((progress.spentShare ?? 0) * 100)) }}
            className="h-2 overflow-hidden rounded-full bg-ink-100 dark:bg-ink-800">
            <View className={`h-full rounded-full ${progress.status === 'over' ? 'bg-red-500' : 'bg-mint-600 dark:bg-mint-400'}`}
              style={{ width: `${Math.min(1, progress.spentShare ?? 0) * 100}%` }} />
          </View>
          <Text className={muted}>{progress.status === 'at' ? 'At the cap' : `${formatMoney(Math.abs(progress.remainingCents))} ${progress.status === 'over' ? 'over cap' : 'left in cap'}`}</Text>
        </> : spent ? <Text className={muted}>Remaining cap is outside the supported range.</Text> : null}
        {previous && Number.isSafeInteger(comparable) ? (
          <Text className={muted}>{comparable === 0 ? 'Same net spending as' : `${formatMoney(Math.abs(comparable))} ${comparable > 0 ? 'more' : 'less'} net spending than`} {formatShortDate(previous.range.start)} – {formatShortDate(previous.range.end)}.</Text>
        ) : null}
        {spent || prior ? <Pressable accessibilityRole="button" accessibilityState={{ expanded: reviewing }} aria-expanded={reviewing} aria-controls={detailId}
          accessibilityLabel={`${reviewing ? 'Hide' : 'Review'} ${tag.name} spending`} onPress={() => setReviewing((open) => !open)}
          className={`min-h-11 self-start justify-center rounded-lg px-2 hover:bg-ink-50 dark:hover:bg-ink-800 ${focus}`}>
          <Text className="text-sm font-semibold text-mint-700 dark:text-mint-300">{reviewing ? 'Hide spending details' : 'Review spending'}</Text>
        </Pressable> : null}
        <View nativeID={detailId} className={reviewing ? 'gap-3' : 'hidden'}>{reviewing ? <>
          {current && spent ? <TagEvidence title="Selected month" range={current.range} activity={spent} /> : null}
          {previous && prior ? <TagEvidence title={previousPlan ? `Previous month · ${formatMoney(previousPlan.cap_cents)} cap` : 'Previous month'}
            range={previous.range} activity={prior} /> : previous ? <Text className={muted}>Previous-period activity is unavailable.</Text> : null}
        </> : null}</View>
      </> : <Text className={muted}>This month’s cap is saved. Tagged activity is unavailable.</Text>}
    </View>
  );
}

type Editor = { plan: BudgetTagPlanRow | null; tagId: string | null; cap: string; step: 'tag' | 'cap' | 'remove' };

export function BudgetTagPlans({ client, householdId, userId, month, today, onDraftChange }: {
  client: MinteaClient; householdId: string; userId: string; month: string; today: string;
  onDraftChange?: BudgetDraftChange;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const focused = useIsFocused();
  const requireCalendar = useRequireHouseholdCalendar();
  const calendarReady = useHouseholdCalendarReady();
  const scope = { householdId, userId };
  const planKey = ['budget', 'tag-plans', userId, householdId, month] as const;
  const plans = useQuery({ queryKey: planKey, queryFn: ({ signal }) => fetchBudgetTagPlans(client, scope, month, signal),
    enabled: calendarReady && focused, refetchOnWindowFocus: 'always', retry: false });
  const tags = useQuery({ queryKey: [...queryKeys.tags, 'budget', userId, householdId], queryFn: () => fetchTags(client),
    enabled: calendarReady && focused, refetchOnWindowFocus: 'always', retry: false });
  const currentPlans = plans.data?.filter((plan) => plan.month === month) ?? [];
  const activityEnabled = currentPlans.some(({ tag_id }) => tag_id !== null);
  const activity = useQuery({ queryKey: [...queryKeys.budgetSpending(month), 'tags', userId, householdId, today],
    queryFn: ({ signal }) => fetchBudgetTagActivity(client, scope, month, today, signal), enabled: calendarReady && focused && activityEnabled,
    refetchOnWindowFocus: 'always', retry: false });
  const recheckPlans = plans.refetch;
  const recheckTags = tags.refetch;
  useFocusEffect(useCallback(() => {
    if (!calendarReady) return;
    void recheckPlans({ cancelRefetch: false });
    void recheckTags({ cancelRefetch: false });
  }, [calendarReady, recheckPlans, recheckTags]));

  const [editor, setEditor] = useState<Editor | null>(null);
  useReportBudgetDraft('tag-plan', !!editor, onDraftChange);
  const [search, setSearch] = useState('');
  const [limit, setLimit] = useState(12);
  const [firstNewTag, setFirstNewTag] = useState<string>();
  const [inputError, setInputError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const panelHeading = useRef<Text>(null);
  const searchInput = useRef<TextInput>(null);
  const newlyVisibleTag = useRef<View>(null);
  const capInput = useRef<TextInput>(null);
  const removeIntro = useRef<Text>(null);
  const searchId = useId();
  const capId = useId();
  const removeId = useId();
  const opener = useRef<{ control: Element | null; route: string } | null>(null);
  const writing = useRef(false);
  const catalog = new Map(tags.data?.filter((tag) => tag.household_id === householdId).map((tag) => [tag.id, tag]));
  const usedTags = new Set(currentPlans.map(({ tag_id }) => tag_id));
  const available = [...catalog.values()].filter(({ id }) => !usedTags.has(id));
  const matches = available.filter(({ name }) => name.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()));
  const previousByTag = new Map(plans.data?.filter((plan) => plan.month !== month).map((plan) => [plan.tag_id, plan]));
  const save = useMutation({
    mutationFn: (input: NonNullable<Editor>) => {
      requireCalendar();
      if (input.step === 'remove' && input.plan) return removeBudgetTagPlan(client, householdId, input.plan);
      const capCents = parseBudgetAmount(decimalKeyboardAmount(input.cap, Platform.OS) ?? '');
      if (!input.tagId || !catalog.has(input.tagId) || capCents === null) throw new Error('Choose a current tag and enter an amount in USD.');
      return saveBudgetTagPlan(client, { householdId, tagId: input.tagId, month, capCents, expected: input.plan }).then(() => undefined);
    },
    networkMode: 'always', retry: false, meta: { shareChanges: false },
    onSuccess: async (_, input) => {
      await queryClient.invalidateQueries({ queryKey: ['budget', 'tag-plans', userId, householdId] });
      const savedTag = input.tagId ? catalog.get(input.tagId)?.name : undefined;
      setNotice(input.step === 'remove' ? `${savedTag ?? 'Tag'} plan removed for ${budgetMonthLabel(month)}.`
        : `${savedTag ?? 'Tag'} cap saved for ${budgetMonthLabel(month)}.`);
      setEditor(null);
    },
    onSettled: () => { writing.current = false; },
  });

  useEffect(() => {
    if (editor || Platform.OS !== 'web' || !opener.current) return;
    const returnTo = opener.current;
    let retry: number | undefined;
    const restore = () => document.location.href === returnTo.route
      ? focusReturnedControl({ opener: returnTo.control, fallback: () => panelHeading.current }) : 'skip';
    const frame = requestAnimationFrame(() => {
      if (restore() === 'wait') retry = requestAnimationFrame(restore);
      if (opener.current === returnTo) opener.current = null;
    });
    return () => {
      cancelAnimationFrame(frame);
      if (retry !== undefined) cancelAnimationFrame(retry);
    };
  }, [editor]);

  function open(plan: BudgetTagPlanRow | null, removing = false) {
    if (Platform.OS === 'web') opener.current = { control: document.activeElement, route: document.location.href };
    save.reset();
    setNotice(undefined);
    setInputError(undefined);
    setSearch('');
    setLimit(12);
    setFirstNewTag(undefined);
    setEditor({ plan, tagId: plan?.tag_id ?? null, cap: plan ? formatBudgetAmount(plan.cap_cents) : '',
      step: removing ? 'remove' : plan ? 'cap' : 'tag' });
  }

  function confirm() {
    if (!editor || editor.step === 'tag' || save.isPending || writing.current) return;
    if (editor.step === 'cap' && parseBudgetAmount(decimalKeyboardAmount(editor.cap, Platform.OS) ?? '') === null) {
      setInputError('Enter a non-negative USD cap, such as 150.00.');
      capInput.current?.focus();
      return;
    }
    setInputError(undefined);
    writing.current = true;
    save.mutate(editor);
  }

  const ready = plans.isSuccess && tags.isSuccess;
  const busy = save.isPending;
  const visiblePlans = ready && !plans.isPaused && !tags.isPaused;
  const tag = editor?.tagId ? catalog.get(editor.tagId) : undefined;
  const priorCap = editor?.tagId ? previousByTag.get(editor.tagId)?.cap_cents : undefined;
  const monthLabel = budgetMonthLabel(month);
  return (
    <View className="gap-3 border-t border-ink-100 p-4 dark:border-ink-800 sm:p-5">
      <View className="flex-row flex-wrap items-start justify-between gap-3">
        <View className="min-w-[150px] flex-1 gap-1">
          <Text ref={panelHeading} tabIndex={-1} accessibilityRole="header" aria-level={2} className={heading}>Tag plans · {monthLabel}</Text>
          <Text className={muted}>Track posted spending and refunds against a private USD cap. A purchase can appear in more than one tag plan. The regular budget counts it once.</Text>
        </View>
        {visiblePlans && currentPlans.length > 0 && available.length > 0 ? <Button label="Add tag plan" variant="secondary" onPress={() => open(null)} /> : null}
      </View>
      {notice ? <Text role="status" accessibilityLiveRegion="polite" className="text-sm font-medium text-mint-800 dark:text-mint-200">{notice}</Text> : null}
      {plans.isError || tags.isError ? <ErrorNotice message="Could not load tag plans and tags."
        onRetry={() => { void Promise.all([plans.refetch(), tags.refetch()]); }} /> : null}
      {plans.isPaused || tags.isPaused ? <ErrorNotice message="Connect to verify your tag plans." /> : null}
      {!ready && !plans.isError && !tags.isError && !plans.isPaused && !tags.isPaused ? <Skeleton className="h-24" rounded="xl" /> : null}
      {visiblePlans ? (
        <>
          {activity.isError || activity.isPaused ? <ErrorNotice message="Tagged activity couldn’t be verified." onRetry={() => { void activity.refetch(); }} /> : null}
          {currentPlans.length ? [...currentPlans].sort((a, b) => (catalog.get(a.tag_id ?? '')?.name ?? '').localeCompare(catalog.get(b.tag_id ?? '')?.name ?? '')).map((plan) => (
            <TagPlanCard key={plan.id} plan={plan} tag={catalog.get(plan.tag_id ?? '')}
              current={activity.isSuccess && !activity.isPaused ? activity.data.current : undefined}
              previous={activity.isSuccess && !activity.isPaused ? activity.data.previous : undefined}
              previousPlan={previousByTag.get(plan.tag_id)} loading={activityEnabled && activity.isPending}
              activityError={activity.isError || activity.isPaused} onEdit={() => open(plan)} onRemove={() => open(plan, true)} />
          )) : (
            <View className="items-start gap-2 rounded-xl bg-ink-50 p-3 dark:bg-ink-950">
              <Text className={heading}>{catalog.size ? 'No plans this month' : 'Create a tag to get started'}</Text>
              <Text className={muted}>{catalog.size ? 'Choose an existing tag, such as Vacation, and set its cap for this month.'
                : 'Create a tag, then apply it to the transactions you want to track.'}</Text>
              {catalog.size ? <Button label="Add tag plan" variant="secondary" onPress={() => open(null)} /> : null}
            </View>
          )}
          {!catalog.size ? <Button label="Manage tags" variant="secondary" className="self-start" onPress={() => router.push('/tags')} /> : null}
          {catalog.size > 0 && !available.length ? <Text className={muted}>Every current tag already has a cap this month.</Text> : null}
        </>
      ) : null}
      {editor ? (
        <BudgetDialog headingLevel={2} title={editor.step === 'tag' ? 'Choose a tag' : editor.step === 'remove' ? 'Remove tag plan?' : `${editor.plan ? 'Edit' : 'Set'} ${tag?.name ?? 'tag'} cap`}
          subtitle={monthLabel} busy={busy} close={() => setEditor(null)}
          focusTarget={editor.step === 'tag' ? firstNewTag ? newlyVisibleTag : searchInput : editor.step === 'remove' ? removeIntro : capInput}
          focusTargetId={editor.step === 'tag' ? firstNewTag ? `${searchId}-${firstNewTag}` : searchId : editor.step === 'remove' ? removeId : capId}>
          {editor.step === 'tag' ? (
            <View className="gap-2">
              <Field ref={searchInput} nativeID={searchId} label="Find a tag" placeholder="Tag name" value={search}
                onChangeText={(value) => { setSearch(value); setLimit(12); setFirstNewTag(undefined); }} autoCorrect={false} returnKeyType="search" />
              {matches.slice(0, limit).map(({ id, name }) => (
                <Pressable key={id} nativeID={`${searchId}-${id}`} ref={id === firstNewTag ? newlyVisibleTag : undefined}
                  accessibilityRole="button" accessibilityLabel={`Set a cap for ${name}`}
                  onPress={() => {
                    save.reset(); setInputError(undefined);
                    setEditor({ ...editor, step: 'cap', tagId: id, cap: id === editor.tagId ? editor.cap : '' });
                  }} className={`min-h-12 justify-center rounded-xl border border-ink-200 px-3 hover:bg-ink-50 dark:border-ink-700 dark:hover:bg-ink-800 ${focus}`}>
                  <Text className={heading}>{name}</Text>
                </Pressable>
              ))}
              {!matches.length ? <Text accessibilityLiveRegion="polite" className={muted}>{available.length ? 'No available tags match your search.' : 'Every current tag already has a cap this month.'}</Text> : null}
              {matches.length > limit ? <Button label="Show more tags" variant="ghost" className="self-start" onPress={() => {
                setFirstNewTag(matches[limit]?.id); setLimit(limit + 12);
              }} /> : null}
            </View>
          ) : (
            <>
              {editor.step === 'remove' ? (
                <Text ref={removeIntro} nativeID={removeId} tabIndex={-1} className={muted}>
                  {tag ? `Remove the ${tag.name} cap for ${monthLabel}.` : `Remove this cap for ${monthLabel}.`} Tagged transactions stay in your activity.
                </Text>
              ) : (
                <>
                  <Field ref={capInput} nativeID={capId} label="Monthly cap (USD)" value={editor.cap} placeholder="0.00"
                    keyboardType="decimal-pad" returnKeyType="done" editable={!busy && !!tag} error={inputError}
                    {...(Platform.OS === 'web' ? { blurOnSubmit: false } : { submitBehavior: 'submit' as const })}
                    onChangeText={(cap) => { setInputError(undefined); setEditor({ ...editor, cap }); }} onSubmitEditing={confirm} />
                  {!tag ? <ErrorNotice message="This tag is unavailable. Choose another tag or close the editor." /> : null}
                  {!editor.plan && priorCap !== undefined ? <Button label={`Use previous cap of ${formatMoney(priorCap)}`} variant="ghost"
                    onPress={() => { setInputError(undefined); setEditor({ ...editor, cap: formatBudgetAmount(priorCap) }); capInput.current?.focus(); }}
                    disabled={busy} className="self-start" /> : null}
                </>
              )}
              {save.error ? <ErrorNotice message={save.error.message} /> : null}
              <View className="flex-row flex-wrap gap-2">
                <Button label={editor.step === 'remove' ? 'Remove plan' : 'Save cap'} variant={editor.step === 'remove' ? 'danger' : 'primary'}
                  disabled={editor.step === 'cap' && !tag} onPress={confirm} loading={busy} />
                {editor.step === 'remove' ? <Button label="Keep plan" variant="ghost" disabled={busy}
                  onPress={() => { save.reset(); if (tag) setEditor({ ...editor, step: 'cap' }); else setEditor(null); }} />
                  : editor.plan ? <Button label="Remove plan" variant="ghost" disabled={busy}
                    onPress={() => { save.reset(); setInputError(undefined); setEditor({ ...editor, step: 'remove' }); }} />
                    : <Button label="Change tag" variant="ghost" disabled={busy} onPress={() => {
                      save.reset(); setSearch(''); setLimit(12); setFirstNewTag(undefined); setInputError(undefined); setEditor({ ...editor, step: 'tag' });
                    }} />}
                {save.error ? <Button label="Reload plans" variant="secondary" onPress={() => {
                  setEditor(null); void Promise.all([plans.refetch(), tags.refetch()]);
                }} /> : null}
              </View>
            </>
          )}
        </BudgetDialog>
      ) : null}
    </View>
  );
}
