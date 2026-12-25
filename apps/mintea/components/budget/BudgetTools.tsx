import { useId, useRef, useState, type ComponentProps, type Ref } from 'react';
import { Keyboard, Platform, Pressable, Text, View, useWindowDimensions, type LayoutChangeEvent, type TextInput } from 'react-native';
import { formatMoney, isPlanningAmount, parseBudgetAmount, previewBudgetPurchase } from '@mintea/core';

import { decimalFormAmount } from '../../lib/formKeyboard';
import { inlineEscape, useInlineFocus } from '../../lib/useInlineFocus';
import { useTheme } from '../../lib/theme';
import { Button, Card, DecorativeIcon, ErrorNotice, Field } from '../ui';

type Category = { id: string; name: string; group: string };
type BudgetInputs = Parameters<typeof previewBudgetPurchase>[0];

const muted = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const strong = 'text-sm font-semibold text-ink-900 dark:text-ink-100';
const focusRing = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-500';

function roomLabel(cents: number) {
  return cents < 0 ? `${formatMoney(-cents)} over` : `${formatMoney(cents)} left`;
}

function BudgetAction({ label, icon, onPress, expanded, controls, trigger, stacked }: {
  label: string;
  icon: ComponentProps<typeof DecorativeIcon>['name'];
  onPress: () => void;
  expanded?: boolean;
  controls?: string;
  trigger?: Ref<View>;
  stacked: boolean;
}) {
  const { colors } = useTheme();
  return (
    <Pressable ref={trigger} accessibilityRole="button" accessibilityLabel={label}
      accessibilityState={expanded == null ? undefined : { expanded }}
      aria-expanded={expanded} aria-controls={expanded ? controls : undefined} onPress={onPress}
      className={`min-h-12 min-w-0 items-center rounded-2xl px-1.5 py-2 active:bg-mint-100 dark:active:bg-mint-950 ${focusRing} ${stacked
        ? 'flex-row gap-3 px-3' : 'flex-1 justify-center gap-1.5 sm:flex-row sm:gap-2.5'}
        ${expanded ? 'bg-mint-50 dark:bg-mint-950' : 'hover:bg-ink-50 dark:hover:bg-ink-800'}`}>
      <DecorativeIcon name={icon} color={colors.accent} size={19} />
      <Text className={`max-w-full shrink text-sm font-semibold leading-5 text-mint-800 dark:text-mint-200 web:[overflow-wrap:anywhere] ${stacked ? '' : 'text-center'}`}>{label}</Text>
    </Pressable>
  );
}

function Comparison({ label, before, after, over = false }: {
  label: string; before: string; after: string; over?: boolean;
}) {
  return (
    <View className="min-w-0 grow basis-[45%] gap-1 lg:basis-[21%]">
      <Text className={muted}>{label}</Text>
      <Text className={`max-w-full text-base font-semibold tabular-nums web:[overflow-wrap:anywhere] sm:text-xl ${over
        ? 'text-negative dark:text-red-300' : 'text-ink-900 dark:text-ink-50'}`}>{after}</Text>
      <Text className="max-w-full text-xs leading-4 tabular-nums text-ink-600 dark:text-ink-300 web:[overflow-wrap:anywhere]">Was {before}</Text>
    </View>
  );
}

export function BudgetTools({
  visible, expanded, onExpanded, categories, budget, today, unavailable, onTargets, onSavings, savingsTrigger, onCheckCash, section,
}: {
  visible: boolean;
  expanded: boolean;
  onExpanded: (value: boolean) => void;
  categories: readonly Category[];
  budget: BudgetInputs | null;
  today: string;
  unavailable: string;
  onTargets?: (() => void) | undefined;
  onSavings?: (() => void) | undefined;
  savingsTrigger?: Ref<View>;
  onCheckCash?: (amountCents: number) => void;
  section?: { id: string; heading: Ref<Text>; onLayout: (event: LayoutChangeEvent) => void };
}) {
  const { colors } = useTheme();
  const { width, fontScale } = useWindowDimensions();
  const stacked = width < 320 || fontScale > (width < 900 ? 1.25 : 1.65);
  const compact = width / fontScale < 440;
  const dailyLabel = (cents: number) => compact ? formatMoney(cents) : `${formatMoney(cents)} per day`;
  const [amount, setAmount] = useState('');
  const [categoryId, setCategoryId] = useState<string>();
  const [choosing, setChoosing] = useState(false);
  const [search, setSearch] = useState('');
  const [shown, setShown] = useState(6);
  const [attempts, setAttempts] = useState(0);
  const submitted = attempts > 0;
  const focus = useInlineFocus<'toggle' | 'amount' | 'category' | 'search' | 'result'>();
  const amountInput = useRef<TextInput>(null);
  const searchInput = useRef<TextInput>(null);
  const contentId = useId();
  const chooserId = useId();
  const category = categories.find(({ id }) => id === categoryId);
  const cents = parseBudgetAmount(decimalFormAmount(amount) ?? '');
  const validAmount = cents !== null && cents > 0;
  const result = budget && visible && expanded && submitted && !choosing && category && validAmount
    ? previewBudgetPurchase(budget, today, category.id, cents) : null;
  const match = search.trim().toLocaleLowerCase();
  const options = choosing ? categories.filter(({ name, group }) => `${name} ${group}`.toLocaleLowerCase().includes(match)) : [];

  function close() {
    focus.request('toggle');
    setChoosing(false);
    onExpanded(false);
  }

  function closeChoices() {
    focus.request('category');
    setChoosing(false);
  }

  function compare() {
    if (!budget || choosing) return;
    if (!validAmount) focus.request('amount');
    else {
      if (Platform.OS !== 'web') Keyboard.dismiss();
      focus.request(category ? 'result' : 'category');
    }
    setAttempts((count) => count + 1);
  }

  const showPurchase = visible && (categories.length > 0 || expanded);
  if (!showPurchase && !onTargets && !onSavings) return null;

  const card = (
    <Card className="overflow-hidden rounded-[22px]">
      {section ? <Text ref={section.heading} tabIndex={-1} accessibilityRole="header" aria-level={2}
        className="px-4 pt-3 text-base font-semibold text-ink-900 dark:text-ink-50">Budget tools</Text> : null}
      <View className={`gap-1 p-1.5 ${stacked ? '' : 'flex-row'}`}>
        {showPurchase ? <BudgetAction trigger={focus.target('toggle')} stacked={stacked} expanded={expanded} controls={contentId}
          icon={expanded ? 'close-circle-outline' : 'bag-handle-outline'} label={expanded ? 'Hide purchase preview' : 'Test a purchase'}
          onPress={() => {
            if (expanded) close();
            else {
              if (budget) focus.request('amount');
              onExpanded(true);
            }
          }} /> : null}
        {onTargets ? <BudgetAction label="Upcoming targets" icon="calendar-outline" stacked={stacked} onPress={onTargets} /> : null}
        {onSavings ? <BudgetAction label="Preview savings goals" icon="wallet-outline" stacked={stacked}
          trigger={savingsTrigger} onPress={onSavings} /> : null}
      </View>
      {showPurchase && expanded ? (
        <View nativeID={contentId} {...inlineEscape(close)} className="gap-3 border-t border-ink-100 px-4 py-4 dark:border-ink-800 sm:px-6">
          {budget ? (
            <>
              <Text className={muted}>Preview this month’s budget without adding a transaction. Check cash balances in Plan.</Text>
              <View className={`gap-3 ${stacked ? '' : 'lg:flex-row lg:items-end'}`}>
                <Field ref={focus.target('amount', amountInput)} label="Purchase amount (USD)" value={amount} keyboardType="decimal-pad"
                  placeholder="0.00" inputMode="decimal" className={stacked ? '' : 'min-w-0 lg:flex-1'}
                  returnKeyType="done" submitBehavior="submit" onSubmitEditing={compare}
                  onChangeText={(value) => { setAmount(value); setAttempts(0); }}
                  error={submitted && !validAmount ? 'Enter an amount above zero with up to two decimal places.' : undefined} />
                <View className={`min-w-0 gap-1.5 ${stacked ? '' : 'lg:flex-[1.3]'}`}>
                  <Text className="text-sm font-medium text-ink-600 dark:text-ink-300">Category</Text>
                  <Pressable ref={focus.target('category')} accessibilityRole="button" accessibilityState={{ expanded: choosing }}
                    aria-expanded={choosing} aria-controls={choosing ? chooserId : undefined}
                    accessibilityLabel={category ? `Change category, ${category.name}, ${category.group}` : 'Choose a category'}
                    onPress={() => {
                      if (choosing) closeChoices();
                      else {
                        focus.request('search');
                        setSearch('');
                        setShown(6);
                        setChoosing(true);
                      }
                    }}
                    className={`min-h-12 flex-row items-center justify-between gap-2 rounded-xl border border-ink-300 px-3 py-2 hover:bg-ink-50 dark:border-ink-700 dark:hover:bg-ink-800 ${focusRing}`}>
                    <Text className={`shrink ${strong}`}>{category ? `${category.name} · ${category.group}` : 'Choose a category'}</Text>
                    <DecorativeIcon name={choosing ? 'chevron-up' : 'chevron-down'} size={16} color={colors.textMuted} />
                  </Pressable>
                  {submitted && !category && !choosing ? <Text accessibilityRole="alert" className="text-sm text-negative dark:text-red-300">Choose a budget category.</Text> : null}
                </View>
                <Button label="Compare budget" disabled={choosing} onPress={compare} />
              </View>
              {choosing ? (
                <View nativeID={chooserId} {...inlineEscape(closeChoices)} className="gap-1 rounded-xl border border-ink-200 p-2 dark:border-ink-700">
                  <Field ref={focus.target('search', searchInput)} label="Find a category" value={search} autoCorrect={false}
                    onChangeText={(value) => { setSearch(value); setShown(6); }} />
                  <View className="flex-row flex-wrap">
                    {options.slice(0, shown).map((option) => (
                      <Pressable key={option.id} accessibilityRole="button" accessibilityLabel={`${option.name}, ${option.group}`}
                        accessibilityState={{ selected: option.id === categoryId }}
                        aria-pressed={option.id === categoryId}
                        className={`min-h-12 w-full justify-center rounded-lg px-2 py-2 hover:bg-ink-100 dark:hover:bg-ink-800 sm:w-1/2 lg:w-1/3 ${focusRing}
                          ${option.id === categoryId ? 'bg-mint-50 dark:bg-mint-950' : ''}`}
                        onPress={() => {
                          if (Platform.OS !== 'web') Keyboard.dismiss();
                          focus.request('category');
                          setCategoryId(option.id);
                          setChoosing(false);
                          setAttempts(0);
                        }}>
                        <Text className={strong}>{option.name}</Text>
                        <Text className={muted}>{option.group}</Text>
                      </Pressable>
                    ))}
                  </View>
                  {!options.length ? <Text accessibilityLiveRegion="polite" className={muted}>No budget categories match.</Text> : null}
                  {shown < options.length ? <Button label="Show more categories" variant="ghost" onPress={() => setShown(shown + 6)} /> : null}
                </View>
              ) : null}
              {submitted && !choosing && validAmount && category && !result ? <ErrorNotice message="These amounts exceed the supported budget range." /> : null}
              {result && category ? (
                <View className="gap-3 rounded-2xl bg-ink-50 p-3 dark:bg-ink-800/70 sm:p-4" accessibilityLiveRegion="polite" aria-live="polite">
                  <Text ref={focus.target('result')} tabIndex={-1} accessibilityRole="header" aria-level={2} className={strong}>
                    Budget impact for {category.name}
                  </Text>
                  <View className={`gap-3 ${stacked ? '' : 'flex-row flex-wrap'}`}>
                    {result.before.category.status !== 'unplanned' ? (
                      <Comparison label="Category limit" before={roomLabel(result.before.category.remainingCents)}
                        after={roomLabel(result.after.category.remainingCents)} over={result.after.category.status === 'over'} />
                    ) : null}
                    <Comparison label="Net spending" before={formatMoney(result.before.category.spentCents)}
                      after={formatMoney(result.after.category.spentCents)} />
                    {result.before.roomCents !== null && result.after.roomCents !== null && result.before.daily && result.after.daily ? (
                      <>
                        <Comparison label="Flexible room" before={compact && result.before.roomCents >= 0
                          ? formatMoney(result.before.roomCents) : roomLabel(result.before.roomCents)}
                          after={roomLabel(result.after.roomCents)} over={result.after.roomCents < 0} />
                        <Comparison label="Daily room" before={dailyLabel(result.before.daily.dailyCents)}
                          after={dailyLabel(result.after.daily.dailyCents)} />
                      </>
                    ) : null}
                  </View>
                  {result.before.category.status === 'unplanned' ? <Text className={muted}>This category has no monthly limit.</Text> : null}
                  {!result.after.daily ? <Text className={muted}>Set a monthly cap or flexible category limit to calculate daily room.</Text> : null}
                  {onCheckCash && cents !== null && isPlanningAmount(cents) ? (
                    <Button label="Check cash in Plan" variant="secondary" className="self-start" onPress={() => onCheckCash(cents)} />
                  ) : null}
                </View>
              ) : null}
            </>
          ) : <Text accessibilityLiveRegion="polite" className={muted}>{unavailable}</Text>}
        </View>
      ) : null}
    </Card>
  );
  return <View nativeID={section?.id} onLayout={section?.onLayout}>{card}</View>;
}
