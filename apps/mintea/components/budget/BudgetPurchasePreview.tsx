import { useId, useRef, useState } from 'react';
import { Keyboard, Platform, Pressable, Text, View, type TextInput } from 'react-native';
import { formatMoney, parseBudgetAmount, previewBudgetPurchase } from '@mintea/core';

import { decimalKeyboardAmount } from '../../lib/formKeyboard';
import { inlineEscape, useInlineFocus } from '../../lib/useInlineFocus';
import { Button, Card, ErrorNotice, Field } from '../ui';

type Category = { id: string; name: string; group: string };
type BudgetInputs = Parameters<typeof previewBudgetPurchase>[0];

const muted = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const strong = 'text-sm font-semibold text-ink-900 dark:text-ink-100';
const focusRing = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-500';

function roomLabel(cents: number) {
  return cents < 0 ? `${formatMoney(-cents)} over` : `${formatMoney(cents)} left`;
}

function Comparison({ label, before, after }: { label: string; before: string; after: string }) {
  return (
    <View className="gap-1.5 border-t border-ink-200 pt-2 dark:border-ink-700">
      <Text className={strong}>{label}</Text>
      <View className="flex-row flex-wrap gap-x-5 gap-y-1">
        <View className="min-w-[110px] flex-1">
          <Text className={muted}>Before</Text>
          <Text className={strong}>{before}</Text>
        </View>
        <View className="min-w-[110px] flex-1">
          <Text className={muted}>With purchase</Text>
          <Text className={strong}>{after}</Text>
        </View>
      </View>
    </View>
  );
}

export function BudgetPurchasePreview({
  visible, expanded, onExpanded, categories, budget, today, unavailable,
}: {
  visible: boolean;
  expanded: boolean;
  onExpanded: (value: boolean) => void;
  categories: readonly Category[];
  budget: BudgetInputs | null;
  today: string;
  unavailable: string;
}) {
  const [amount, setAmount] = useState('');
  const [categoryId, setCategoryId] = useState<string>();
  const [choosing, setChoosing] = useState(false);
  const [search, setSearch] = useState('');
  const [shown, setShown] = useState(6);
  const [submitted, setSubmitted] = useState(false);
  const focus = useInlineFocus<'toggle' | 'amount' | 'category' | 'search' | 'result'>();
  const amountInput = useRef<TextInput>(null);
  const searchInput = useRef<TextInput>(null);
  const contentId = useId();
  const chooserId = useId();
  const category = categories.find(({ id }) => id === categoryId);
  const cents = parseBudgetAmount(decimalKeyboardAmount(amount, Platform.OS) ?? '');
  const validAmount = cents !== null && cents > 0;
  const result = budget && submitted && category && validAmount
    ? previewBudgetPurchase(budget, today, category.id, cents) : null;
  const match = search.trim().toLocaleLowerCase();
  const options = choosing ? categories.filter(({ name, group }) => `${name} ${group}`.toLocaleLowerCase().includes(match)) : [];

  function close() {
    focus.request('toggle');
    onExpanded(false);
  }

  function compare() {
    if (!budget) return;
    if (!validAmount) focus.request('amount');
    else if (!category) focus.request('category');
    else {
      if (Platform.OS !== 'web') Keyboard.dismiss();
      focus.request('result');
    }
    setSubmitted(true);
  }

  if (!visible || (!categories.length && !expanded)) return null;

  return (
    <Card className="overflow-hidden rounded-[22px]">
      <Pressable ref={focus.target('toggle')} accessibilityRole="button" accessibilityState={{ expanded }}
        aria-expanded={expanded} aria-controls={expanded ? contentId : undefined}
        onPress={() => {
          if (expanded) close();
          else {
            if (budget) focus.request('amount');
            onExpanded(true);
          }
        }}
        className={`min-h-12 justify-center px-4 py-2 sm:px-6 ${focusRing}`}>
        <Text className="text-sm font-semibold text-mint-800 dark:text-mint-300">
          {expanded ? 'Hide purchase preview' : 'Test a purchase'}
        </Text>
      </Pressable>
      {expanded ? (
        <View nativeID={contentId} {...inlineEscape(close)} className="gap-3 border-t border-ink-100 px-4 py-4 dark:border-ink-800 sm:px-6">
          {budget ? (
            <>
              <Text className={muted}>Compare this month’s budget before and after adding a new USD expense. For cash balances, use Cash flow in Plan.</Text>
              <Field ref={focus.target('amount', amountInput)} label="Purchase amount (USD)" value={amount} keyboardType="decimal-pad"
                returnKeyType="done" submitBehavior="submit" onSubmitEditing={compare}
                onChangeText={(value) => { setAmount(value); setSubmitted(false); }}
                error={submitted && !validAmount ? 'Enter an amount above zero with up to two decimal places.' : undefined} />
              <View className="gap-2">
                <Pressable ref={focus.target('category')} accessibilityRole="button" accessibilityState={{ expanded: choosing }}
                  aria-expanded={choosing} aria-controls={choosing ? chooserId : undefined}
                  accessibilityLabel={category ? `Change category, ${category.name}, ${category.group}` : 'Choose a category'}
                  onPress={() => {
                    if (!choosing) focus.request('search');
                    setChoosing(!choosing);
                  }}
                  className={`min-h-12 justify-center rounded-xl border border-ink-300 px-3 py-2 dark:border-ink-700 ${focusRing}`}>
                  <Text className={strong}>{category ? `Category · ${category.name}` : 'Choose a category'}</Text>
                  {category ? <Text className={muted}>{category.group}</Text> : null}
                </Pressable>
                {submitted && !category ? <Text accessibilityRole="alert" className="text-sm text-negative dark:text-red-300">Choose a budget category.</Text> : null}
                {choosing ? (
                  <View nativeID={chooserId} className="gap-1 rounded-xl border border-ink-200 p-2 dark:border-ink-700">
                    <Field ref={focus.target('search', searchInput)} label="Find a category" value={search} autoCorrect={false}
                      onChangeText={(value) => { setSearch(value); setShown(6); }} />
                    {options.slice(0, shown).map((option) => (
                      <Pressable key={option.id} accessibilityRole="button" accessibilityLabel={`${option.name}, ${option.group}`}
                        accessibilityState={{ selected: option.id === categoryId }}
                        className={`min-h-12 justify-center rounded-lg px-2 hover:bg-ink-100 dark:hover:bg-ink-800 ${focusRing}`}
                        onPress={() => {
                          if (Platform.OS !== 'web') Keyboard.dismiss();
                          focus.request('category');
                          setCategoryId(option.id);
                          setChoosing(false);
                          setSubmitted(false);
                        }}>
                        <Text className={strong}>{option.name}</Text>
                        <Text className={muted}>{option.group}</Text>
                      </Pressable>
                    ))}
                    {!options.length ? <Text accessibilityLiveRegion="polite" className={muted}>No budget categories match.</Text> : null}
                    {shown < options.length ? <Button label="Show more categories" variant="ghost" onPress={() => setShown(shown + 6)} /> : null}
                  </View>
                ) : null}
              </View>
              <Button label="Compare budget" variant="secondary" className="self-start" onPress={compare} />
              {submitted && validAmount && category && !result ? <ErrorNotice message="These amounts exceed the supported budget range." /> : null}
              {result && category ? (
                <View className="gap-3 rounded-xl bg-ink-50 p-3 dark:bg-ink-800/70" accessibilityLiveRegion="polite" aria-live="polite">
                  <Text ref={focus.target('result')} tabIndex={-1} accessibilityRole="header" aria-level={3} className={strong}>
                    Budget impact for {category.name}
                  </Text>
                  <Comparison label="Net category spending" before={formatMoney(result.before.category.spentCents)}
                    after={formatMoney(result.after.category.spentCents)} />
                  {result.before.category.status !== 'unplanned' ? (
                    <Comparison label="Category limit room" before={roomLabel(result.before.category.remainingCents)}
                      after={roomLabel(result.after.category.remainingCents)} />
                  ) : <Text className={muted}>This category has no monthly limit.</Text>}
                  {result.before.roomCents !== null && result.after.roomCents !== null && result.before.daily && result.after.daily ? (
                    <>
                      <Comparison label="Flexible room this month" before={roomLabel(result.before.roomCents)} after={roomLabel(result.after.roomCents)} />
                      <Comparison label="Daily flexible room through month end" before={`${formatMoney(result.before.daily.dailyCents)} per day`}
                        after={`${formatMoney(result.after.daily.dailyCents)} per day`} />
                    </>
                  ) : <Text className={muted}>Set a monthly cap or flexible category limit to calculate daily room.</Text>}
                </View>
              ) : null}
            </>
          ) : <Text accessibilityLiveRegion="polite" className={muted}>{unavailable}</Text>}
        </View>
      ) : null}
    </Card>
  );
}
