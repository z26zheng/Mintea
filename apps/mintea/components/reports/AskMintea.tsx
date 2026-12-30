import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentProps } from 'react';
import { AccessibilityInfo, Keyboard, Platform, Pressable, Text, View, type ScrollView, type TextInput } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useQueryClient, type QueryKey } from '@tanstack/react-query';
import {
  breakdownByCategory, breakdownByMerchant, buildGroupTypeByCategoryId, filterReportTransactions,
  formatMoney, formatSignedChange, reportableTransactions,
  type DateRange, type ReportDateSelection, type ReportFilters, type ReportPeriodData,
} from '@mintea/core';

import { useTheme } from '../../lib/theme';
import { useIosDismissalRecovery } from '../../lib/useIosDismissalRecovery';
import { useBreakpoint } from '../../lib/breakpoints';
import { useRouteModal } from '../../lib/routeModal';
import { SpendingTransactions } from '../SpendingTransactions';
import { Button, Field, IconButton } from '../ui';
import { ReportDialog, reportRangeLabel } from './ReportControls';
import {
  answerMinteaQuestion, askEvidenceMatches, askSourceState, makeAskPeriod, MAX_MINTEA_QUESTION_LENGTH, SPENDING_CHANGE_PROMPT, suggestAskQuestions,
  type AskAnswer, type AskEvidence, type PurchasePatternResult, type SpendingDriverGroup,
} from './askMinteaEngine';

type ReportSource = { range: DateRange; data: ReportPeriodData; queryKey: QueryKey };

type AskMinteaProps = {
  period: ReportDateSelection['preset'];
  today: string;
  householdId: string;
  currency: string;
  availableCurrencies: readonly string[];
  filters: ReportFilters;
  visibleIds: ReadonlySet<string>;
  accountLabels?: ReadonlyMap<string, string>;
  current: ReportSource;
  previous: ReportSource | null;
  filterCount: number;
};

const muted = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const actionStyle = 'ios:min-h-[44px] android:min-h-[48px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500';
const askTriggerId = 'reports-ask-mintea';
const explanationTriggerId = 'reports-spending-change';
type OpenEvidence = NonNullable<ComponentProps<typeof SpendingTransactions>['openTransaction']>;

// Reports rechecks account access and reloads its periods before remounting these controls.
const reportsFallback = { delayMs: 2_000, fallback: () => document.getElementById('mintea-content') };

function askPeriod({ range, data }: AskMinteaProps['current'], scope: Pick<AskMinteaProps, 'currency' | 'filters' | 'visibleIds' | 'householdId' | 'accountLabels'>) {
  const types = buildGroupTypeByCategoryId(data.categories, data.groups);
  const matches = filterReportTransactions(data.transactions, types, scope.filters, scope.currency, scope.visibleIds, scope.householdId);
  const groupNames = new Map(data.groups.map(({ id, name }) => [id, name]));
  const categoryGroups = new Map(data.categories.map(({ id, group_id }) => [id, groupNames.get(group_id)]));
  return makeAskPeriod({
    range,
    accountLabels: scope.accountLabels,
    posted: reportableTransactions(matches, types),
    category: breakdownByCategory(matches, types).rows.map((row) => ({ ...row, groupLabel: categoryGroups.get(row.id) })),
    merchant: breakdownByMerchant(matches, types).rows.map((row) => row.id === 'uncategorized'
      ? { ...row, label: 'No merchant listed' } : row),
  });
}

function askContext(props: AskMinteaProps) {
  return {
    preset: props.period, today: props.today, currency: props.currency, availableCurrencies: props.availableCurrencies,
    current: askPeriod(props.current, props), previous: props.previous ? askPeriod(props.previous, props) : null,
  };
}

function askEvidence(props: AskMinteaProps): AskEvidence {
  return { current: props.current.data, previous: props.previous?.data ?? null, today: props.today, accountLabels: props.accountLabels };
}

const percentage = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 2 });

function figureText(figure: Extract<AskAnswer, { status: 'answer' }>['figures'][number], currency: string) {
  if (figure.value === null) return 'Unavailable';
  if (figure.unit === 'count') return figure.signed ? formatSignedChange(figure.value, 'decimal') : figure.value.toLocaleString();
  if (figure.unit === 'points') return `${formatSignedChange(figure.value * 100, 'decimal')} pp`;
  return figure.unit === 'percent' ? percentage.format(figure.value) : formatMoney(figure.value, {
    currency, signDisplay: figure.signed || figure.label === 'Change from previous' ? 'exceptZero' : 'auto',
  });
}

function ComparisonEvidence({ evidence, currency, openEvidence }: {
  evidence: Extract<AskAnswer, { status: 'answer' }>['evidence'];
  currency: string;
  openEvidence?: OpenEvidence;
}) {
  return evidence.map(({ label, range, transactions }) => (
    <View key={label} className="border-t border-ink-100 dark:border-ink-800">
      <Text accessibilityRole="header" aria-level={5} className="px-3 py-2 text-sm font-medium text-ink-800 dark:text-ink-200">
        {label} · {reportRangeLabel(range)}
      </Text>
      {transactions.length ? <SpendingTransactions transactions={transactions} openTransaction={openEvidence} showContext currency={currency} />
        : <Text className={`px-3 pb-2 ${muted}`}>No contributing entries.</Text>}
    </View>
  ));
}

function SpendingDriverSection({ title, group, dimension, currency, openEvidence }: {
  title: 'Increases' | 'Decreases';
  group: SpendingDriverGroup;
  dimension: 'category' | 'merchant';
  currency: string;
  openEvidence?: OpenEvidence;
}) {
  const { colors } = useTheme();
  const [expanded, setExpanded] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const { leading, remaining, remainingCents, totalCents } = group;
  const amount = (value: number) => formatMoney(value, { currency, signDisplay: 'exceptZero' });

  function row({ id, label, currentCents, priorCents, differenceCents, evidence }: SpendingDriverGroup['leading'][number]) {
    const open = expanded === id;
    const periodTotals = `First ${formatMoney(currentCents, { currency })} · Comparison ${formatMoney(priorCents, { currency })}`;
    return (
      <View key={id} className="border-t border-ink-100 dark:border-ink-800">
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} aria-expanded={open}
          accessibilityLabel={`${label}, ${amount(differenceCents)} net change, ${periodTotals}`}
          onPress={() => setExpanded(open ? null : id)}
          className={`min-h-12 flex-row items-center gap-2 px-3 py-2 hover:bg-ink-50 dark:hover:bg-ink-800 ${actionStyle}`}>
          <View className="min-w-0 flex-1 gap-0.5">
            <View className="flex-row flex-wrap items-baseline justify-between gap-x-3">
              <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">{label}</Text>
              <Text className="text-sm font-semibold tabular-nums text-ink-900 dark:text-ink-50">{amount(differenceCents)}</Text>
            </View>
            <Text className={muted}>{periodTotals}</Text>
          </View>
          <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={16} color={colors.textMuted} accessible={false} aria-hidden />
        </Pressable>
        {open ? <ComparisonEvidence evidence={evidence} currency={currency} openEvidence={openEvidence} /> : null}
      </View>
    );
  }

  if (!leading.length) return null;
  return (
    <View className="overflow-hidden rounded-xl border border-ink-200 dark:border-ink-800">
      <View className="flex-row flex-wrap items-baseline justify-between gap-x-3 px-3 py-2">
        <Text accessibilityRole="header" aria-level={4} className="text-sm font-semibold text-ink-900 dark:text-ink-50">{title}</Text>
        <Text className="text-sm font-semibold tabular-nums text-ink-900 dark:text-ink-50">{amount(totalCents)}</Text>
      </View>
      {leading.map(row)}
      {remaining.length ? (
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: showAll }} aria-expanded={showAll}
          onPress={() => {
            if (showAll && remaining.some(({ id }) => id === expanded)) setExpanded(null);
            setShowAll(!showAll);
          }}
          className={`min-h-11 justify-center border-t border-ink-100 px-3 py-2 hover:bg-ink-50 dark:border-ink-800 dark:hover:bg-ink-800 ${actionStyle}`}>
          <Text className="text-sm font-semibold text-mint-800 dark:text-mint-200">
            {showAll ? `Show fewer ${title.toLowerCase()}`
              : `Show ${remaining.length.toLocaleString()} more ${dimension === 'merchant'
                ? remaining.length === 1 ? 'merchant' : 'merchants'
                : remaining.length === 1 ? 'category' : 'categories'} · ${amount(remainingCents)}`}
          </Text>
        </Pressable>
      ) : null}
      {showAll ? remaining.map(row) : null}
    </View>
  );
}

function PurchasePatterns({ result, currency, openEvidence }: {
  result: PurchasePatternResult;
  currency: string;
  openEvidence?: OpenEvidence;
}) {
  const { colors } = useTheme();
  const [expanded, setExpanded] = useState<string | null>(null);
  const money = (cents: number) => formatMoney(cents, { currency });
  if (!result.rows.length) return null;
  return (
    <View className="overflow-hidden rounded-xl border border-ink-200 dark:border-ink-800">
      {result.rows.map(({ id, label, date, current, previous, evidence }, index) => {
        const open = expanded === id;
        const difference = current - previous;
        const detail = result.unit === 'count'
          ? `First ${current.toLocaleString()} · Earlier ${previous.toLocaleString()}`
          : `${money(current)} purchase · Earlier high ${money(previous)}`;
        const change = result.unit === 'count' ? `${Math.abs(difference).toLocaleString()} ${difference > 0 ? 'more' : 'fewer'}`
          : `${money(difference)} above`;
        const announcement = result.unit === 'count'
          ? `${change} ${Math.abs(difference) === 1 ? 'purchase' : 'purchases'}` : `${change} earlier high`;
        const title = date ? `${label} · ${reportRangeLabel({ start: date, end: date })}` : label;
        return (
          <View key={id} className={index ? 'border-t border-ink-100 dark:border-ink-800' : ''}>
            <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} aria-expanded={open}
              accessibilityLabel={`${title}, ${announcement}, ${detail}`}
              onPress={() => setExpanded(open ? null : id)}
              className={`min-h-12 flex-row items-center gap-2 px-3 py-2 hover:bg-ink-50 dark:hover:bg-ink-800 ${actionStyle}`}>
              <View className="min-w-0 flex-1 gap-0.5">
                <View className="flex-row flex-wrap items-baseline justify-between gap-x-3">
                  <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">{title}</Text>
                  <Text className="text-sm font-semibold tabular-nums text-ink-900 dark:text-ink-50">{change}</Text>
                </View>
                <Text className={muted}>{detail}</Text>
              </View>
              <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={16} color={colors.textMuted} accessible={false} aria-hidden />
            </Pressable>
            {open ? <ComparisonEvidence evidence={evidence} currency={currency} openEvidence={openEvidence} /> : null}
          </View>
        );
      })}
    </View>
  );
}

function Answer({ result, currency, scope, openEvidence, onChoose }: {
  result: AskAnswer; currency: string; scope: DateRange; openEvidence?: OpenEvidence; onChoose?: (question: string) => void;
}) {
  const { colors } = useTheme();
  const [expanded, setExpanded] = useState<number | null>(() => {
    if (result.status !== 'answer' || result.evidence.length !== 1) return null;
    const count = result.evidence[0]!.transactions.length;
    return count > 0 && count <= 3 ? 0 : null;
  });
  const comparison = result.status === 'answer' ? result.comparison : undefined;
  const requestedDates = result.status === 'answer' && result.evidence.length && !comparison
    ? reportRangeLabel(result.requestedRange ?? result.evidence[0]?.range ?? scope) : null;
  const comparisonDates = comparison ? [reportRangeLabel(comparison.current), reportRangeLabel(comparison.prior)] : null;
  const announcementDates = comparisonDates ? `${comparisonDates[0]} compared with ${comparisonDates[1]} in ${currency}` : requestedDates;
  const drivers = result.status === 'answer' ? result.spendingDrivers : undefined;
  const patterns = result.status === 'answer' ? result.purchasePatterns : undefined;
  const gap = result.status === 'answer' ? result.longestGap : undefined;
  const gapDates = gap && reportRangeLabel(gap.range) + (gap.occurrences > 1 ? ` · First of ${gap.occurrences} ties` : '');
  const figures = result.status === 'answer' ? result.figures : [];
  const singleAmount = result.status === 'answer' && !comparison && !result.changes &&
    (figures.length === 1 || figures[1]?.label === 'Expense credits included');
  const primary = drivers ? figures.find(({ label }) => label === 'Net change') : singleAmount ? figures[0] : null;
  const secondary = figures.filter((figure) => figure !== primary);
  useEffect(() => {
    if (Platform.OS !== 'ios') return;
    const figures = result.status === 'answer' ? result.figures.map((figure) => `${figure.label} ${figureText(figure, currency)}`) : [];
    AccessibilityInfo.announceForAccessibilityWithOptions([result.title, announcementDates, ...figures, gapDates, result.note].filter(Boolean).join('. '), { queue: true });
  }, [result, currency, announcementDates, gapDates]);
  return (
    <View className="gap-3">
      <View accessibilityLiveRegion="polite" aria-live="polite" className={`gap-3 rounded-[18px] border p-4 ${result.status === 'answer'
        ? 'border-mint-200 bg-mint-50 dark:border-mint-800 dark:bg-mint-950/60'
        : 'border-ink-200 bg-ink-50 dark:border-ink-700 dark:bg-ink-800'}`}>
        <View className="gap-1">
          <Text accessibilityRole="header" aria-level={3} className="text-lg font-semibold tracking-tight text-ink-900 dark:text-ink-50">{result.title}</Text>
          {requestedDates ? <Text className="text-xs font-medium text-ink-600 dark:text-ink-300">{requestedDates} · {currency}</Text> : null}
          {comparisonDates ? (
            <View className="flex-row flex-wrap gap-x-3 gap-y-1">
              <Text className={muted}>First period {comparisonDates[0]}</Text>
              <Text className={muted}>Comparison {comparisonDates[1]} · {currency}</Text>
            </View>
          ) : null}
        </View>
        {primary ? (
          <View className="gap-0.5">
            <Text className="text-[32px] font-semibold tracking-tight tabular-nums text-mint-900 dark:text-mint-100 web:[overflow-wrap:anywhere]">
              {figureText(primary, currency)}{gapDates ? (primary.value === 1 ? ' day' : ' days') : ''}
            </Text>
            {gapDates ? <Text className="text-sm font-medium text-ink-800 dark:text-ink-200">{gapDates}</Text> :
              !result.title.startsWith(`${primary.label} · `) && primary.label !== result.title && !['Requested dates', 'Selected period', 'Previous period'].includes(primary.label) ?
              <Text className="text-sm font-medium text-ink-800 dark:text-ink-200">{primary.label}</Text> : null}
          </View>
        ) : null}
        {result.status === 'answer' && result.changes?.length ? (
          <View className="gap-2">
            {result.changes.map(({ id, label, currentCents, priorCents, differenceCents }) => (
              <View key={id} className="gap-0.5 border-t border-mint-200 pt-2 dark:border-mint-800">
                <View className="flex-row flex-wrap items-baseline justify-between gap-x-3">
                  <Text className="min-w-0 flex-1 text-sm font-semibold text-ink-900 dark:text-ink-50">{label}</Text>
                  <Text className="text-sm font-semibold tabular-nums text-mint-900 dark:text-mint-100">
                    {formatMoney(differenceCents, { currency, signDisplay: 'exceptZero' })}
                  </Text>
                </View>
                <Text className={muted}>First {formatMoney(currentCents, { currency })} · Comparison {formatMoney(priorCents, { currency })}</Text>
              </View>
            ))}
          </View>
        ) : secondary.length ? (
          <View className="gap-1.5">
            {secondary.map((figure, index) => (
              <View key={index} className="flex-row flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                <Text className="min-w-0 flex-1 text-sm font-medium text-ink-700 dark:text-ink-200">{figure.label}</Text>
                <Text className="text-right text-sm font-semibold tabular-nums text-mint-900 dark:text-mint-100">{figureText(figure, currency)}</Text>
              </View>
            ))}
          </View>
        ) : null}
        {result.status === 'answer' && result.breakdown?.length ? (
          <View className="gap-1 border-t border-mint-200 pt-2 dark:border-mint-800">
            {result.breakdown.map((figure) => (
              <View key={figure.label} className="flex-row flex-wrap items-baseline justify-between gap-x-3">
                <Text className={`min-w-0 shrink ${muted}`}>{figure.label}</Text>
                <Text className="text-sm font-semibold tabular-nums text-ink-900 dark:text-ink-50">{figureText(figure, currency)}</Text>
              </View>
            ))}
          </View>
        ) : null}
        <Text className={muted}>{result.note}</Text>
        {onChoose && result.status === 'unsupported' && result.choices?.length ? (
          <View className="flex-row flex-wrap gap-2">
            {result.choices.map(({ label, question }) => (
              <Button key={question} label={label} variant="secondary" className="max-w-full" onPress={() => onChoose(question)} />
            ))}
          </View>
        ) : null}
      </View>
      {drivers ? (
        <>
          <SpendingDriverSection title="Increases" group={drivers.increases} dimension={drivers.dimension} currency={currency} openEvidence={openEvidence} />
          <SpendingDriverSection title="Decreases" group={drivers.decreases} dimension={drivers.dimension} currency={currency} openEvidence={openEvidence} />
        </>
      ) : null}
      {patterns ? <PurchasePatterns result={patterns} currency={currency} openEvidence={openEvidence} /> : null}
      {result.status === 'answer' && result.evidence.length > 0 ? (
        <View className="gap-1">
          <Text accessibilityRole="header" aria-level={4} className="px-1 text-sm font-semibold text-ink-900 dark:text-ink-50">
            {drivers ? 'All supporting transactions' : 'Supporting transactions'}
          </Text>
          <View className="overflow-hidden rounded-xl border border-ink-200 dark:border-ink-800">
            {result.evidence.map(({ label, range, transactions }, index) => {
              const isOpen = expanded === index;
              const count = transactions.length;
              return (
                <View key={index} className={index ? 'border-t border-ink-100 dark:border-ink-800' : ''}>
                  <Pressable accessibilityRole="button" accessibilityState={{ expanded: isOpen }} aria-expanded={isOpen}
                    accessibilityLabel={`${label}, ${reportRangeLabel(range)}, ${count} posted ${count === 1 ? 'transaction' : 'transactions'}`}
                    onPress={() => setExpanded(isOpen ? null : index)}
                    className={`min-h-12 flex-row items-center gap-2 rounded-xl px-3 py-2 hover:bg-ink-50 dark:hover:bg-ink-800 ${actionStyle}`}>
                    <View className="min-w-0 flex-1">
                      <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">{label}</Text>
                      <Text className="text-xs leading-5 text-ink-600 dark:text-ink-400">
                        {reportRangeLabel(range)} · {count.toLocaleString()} {count === 1 ? 'entry' : 'entries'}
                      </Text>
                    </View>
                    <Ionicons name={isOpen ? 'chevron-up' : 'chevron-down'} size={16} color={colors.textMuted} accessible={false} aria-hidden />
                  </Pressable>
                  {isOpen ? count ? <SpendingTransactions transactions={transactions} openTransaction={openEvidence} showContext currency={currency} />
                    : <Text className={`px-3 pb-3 ${muted}`}>No posted entries in this group.</Text> : null}
                </View>
              );
            })}
          </View>
        </View>
      ) : null}
    </View>
  );
}

function AskPanel({ props, checking, canSubmit, question, setQuestion, close, visible, onDismiss, openEvidence, compact, attempt }: {
  props: AskMinteaProps;
  checking: boolean;
  canSubmit: () => boolean;
  question: string;
  setQuestion: (value: string) => void;
  close: () => void;
  visible: boolean;
  onDismiss: () => void;
  attempt: number;
  openEvidence?: OpenEvidence;
  compact: boolean;
}) {
  const [response, setResponse] = useState<{ answer: AskAnswer; evidence: AskEvidence; revision: number; question: string } | null>(null);
  const revision = useRef(0);
  const scrolledRevision = useRef(0);
  const answerY = useRef<number | null>(null);
  const scroll = useRef<ScrollView>(null);
  const input = useRef<TextInput>(null);
  const answerView = useRef<View>(null);
  const native = Platform.OS !== 'web';
  const evidence = askEvidence(props);
  const context = useMemo(() => visible && !checking ? askContext(props)
    : null, [visible, checking, props.period, props.today, props.currency, props.availableCurrencies, props.filters,
    props.householdId, props.visibleIds, props.accountLabels, props.current.range, props.current.data, props.previous?.range, props.previous?.data]);
  const answer = visible && response && askEvidenceMatches(checking ? 'checking' : 'current', response.evidence, evidence) ? response.answer : null;
  const lastQuestion = answer ? response?.question : undefined;
  const suggestions = useMemo(() => context ? suggestAskQuestions(context, lastQuestion) : [], [context, lastQuestion]);

  useEffect(() => {
    if (!native || !visible || !answer) return;
    const subscription = Keyboard.addListener('keyboardDidHide', () => {
      if (answerY.current !== null) scroll.current?.scrollTo({ y: answerY.current, animated: false });
    });
    return () => subscription.remove();
  }, [native, visible, answer]);

  function submit(value: string) {
    if (!context || !value.trim() || !canSubmit()) return;
    answerY.current = null;
    if (native) Keyboard.dismiss();
    else if (compact) input.current?.blur();
    setQuestion(value);
    revision.current += 1;
    setResponse({ answer: answerMinteaQuestion(value, context), evidence, revision: revision.current, question: value });
  }

  return (
    <ReportDialog key={attempt} title="Ask Mintea" close={close} visible={visible} onDismiss={onDismiss} scrollRef={scroll}>
      <View className="gap-1 border-b border-ink-100 pb-3 dark:border-ink-800">
        <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">
          {reportRangeLabel(props.current.range)} · {props.currency}{props.filterCount
            ? ` · ${props.filterCount} ${props.filterCount === 1 ? 'filter' : 'filters'} active` : ''}
        </Text>
        <Text className={muted}>Uses the dates and filters loaded in Reports. Questions stay on this device.</Text>
      </View>
      <Field ref={input} label="Your question" placeholder={compact ? 'Money in?' : 'How much money came in?'} value={question}
        onChangeText={(next) => { setQuestion(next); setResponse(null); }}
        onSubmitEditing={({ nativeEvent }) => submit(native ? nativeEvent.text : question)}
        maxLength={MAX_MINTEA_QUESTION_LENGTH} returnKeyType="search" autoFocus={!native && !compact} autoComplete="off" autoCorrect={false} spellCheck={false}
        {...(native ? { submitBehavior: 'submit', importantForAutofill: 'no', textContentType: 'none' } : {})}
        accessory={compact ? <IconButton name="arrow-up" label="Ask question" tone="accent" className="h-12 w-12"
          onPress={() => submit(question)} disabled={checking || !question.trim()} /> :
          <Button label="Ask" className="min-h-12" onPress={() => submit(question)} disabled={checking || !question.trim()} />} />
      {checking ? <Text accessibilityLiveRegion="polite" className={muted}>Checking report access…</Text> : answer ? (
        <View key={response?.revision} ref={answerView} onLayout={({ nativeEvent }) => {
          if (!response || scrolledRevision.current === response.revision) return;
          scrolledRevision.current = response.revision;
          if (native) {
            answerY.current = Math.max(0, nativeEvent.layout.y - 8);
            scroll.current?.scrollTo({ y: answerY.current, animated: false });
          } else {
            const comparisonDetail = answer.status === 'answer' && (answer.spendingDrivers || answer.purchasePatterns);
            (answerView.current as { scrollIntoView?: (options: { block: 'nearest' | 'start' }) => void } | null)
              ?.scrollIntoView?.({ block: comparisonDetail ? 'start' : 'nearest' });
          }
        }}>
          <Answer result={answer} currency={props.currency} scope={props.current.range} openEvidence={openEvidence} onChoose={submit} />
        </View>
      ) : null}
      {suggestions.length ? (
        <View className="gap-2">
          <Text accessibilityRole="header" aria-level={3} className="text-sm font-semibold text-ink-900 dark:text-ink-50">{answer?.status === 'answer' ? 'Ask next' : 'Try a question'}</Text>
          <View className="flex-row flex-wrap gap-2">
            {(answer?.status === 'answer' ? suggestions.slice(0, 3) : suggestions).map(({ label, question: prompt }) => (
              <Pressable key={prompt} accessibilityRole="button" accessibilityLabel={`${label}${/[.?!]$/.test(label) ? '' : '.'} ${prompt}`} onPress={() => submit(prompt)}
                className={`${compact ? 'min-h-12 w-full' : 'min-h-11 max-w-full'} justify-center rounded-xl border border-ink-200 bg-ink-50 px-3 py-2 active:bg-mint-50 hover:bg-mint-50 dark:border-ink-700 dark:bg-ink-800 dark:active:bg-ink-700 dark:hover:bg-ink-700 ${actionStyle}`}>
                <Text className="text-sm font-medium text-ink-800 dark:text-ink-100">{label}</Text>
              </Pressable>
            ))}
          </View>
        </View>
      ) : null}
    </ReportDialog>
  );
}

type AskPresentation = { attempt: number; closing?: { action: (() => boolean) | undefined } };

function AskEntry({ checking, canSubmit, ...props }: AskMinteaProps & { checking: boolean; canSubmit: () => boolean }) {
  const { colors } = useTheme();
  const openModal = useRouteModal();
  const { width } = useBreakpoint();
  const compact = width < 460;
  const [panel, setPanel] = useState<AskPresentation | null>(null);
  const [question, setQuestion] = useState('');
  const trigger = useRef<View>(null);
  const presented = useRef<AskPresentation | null>(null);
  const afterDismiss = useRef<number | null>(null);
  const native = Platform.OS !== 'web';
  const open = panel !== null && !panel.closing;

  function cancelPresentation(current: AskPresentation | null) {
    if (!current?.closing || presented.current !== current) return;
    // Preserve the answer when a detached window could not finish opening evidence.
    present(current.closing.action ? { attempt: current.attempt + 1 } : null);
    if (!current.closing.action) setQuestion('');
  }

  useLayoutEffect(() => () => {
    if (afterDismiss.current !== null) {
      cancelAnimationFrame(afterDismiss.current);
      afterDismiss.current = null;
    }
    cancelPresentation(presented.current);
  }, []);
  useIosDismissalRecovery(panel?.closing ? panel : null, cancelPresentation);

  function present(next: AskPresentation | null) {
    presented.current = next;
    setPanel(next);
  }

  function restoreTrigger(action?: () => boolean) {
    if (action?.()) return;
    const target = trigger.current;
    if (!target) return;
    if (native) AccessibilityInfo.sendAccessibilityEvent(target, 'focus');
    else (target as { focus?: () => void }).focus?.();
  }

  function close(action?: () => boolean) {
    const current = presented.current;
    if (!current || current.closing) return;
    if (native) Keyboard.dismiss();
    if (Platform.OS === 'ios') {
      present({ ...current, closing: { action } });
    } else {
      present(null);
      setQuestion('');
      afterDismiss.current = requestAnimationFrame(() => {
        afterDismiss.current = null;
        if (!presented.current) restoreTrigger(action);
      });
    }
  }

  function finishDismissal(closing: AskPresentation) {
    if (!closing.closing || presented.current !== closing) return;
    present(null);
    setQuestion('');
    restoreTrigger(closing.closing.action);
  }

  const openEvidence: OpenEvidence = (id, _evidenceKey, opener) => {
    if (!canSubmit()) return;
    const openTransaction = () => openModal(
      { pathname: '/transaction/[id]', params: { id } }, opener, () => document.getElementById(askTriggerId), reportsFallback,
    );
    if (!native) {
      openTransaction();
      return;
    }
    close(() => {
      if (!canSubmit()) return false;
      openTransaction();
      return true;
    });
  };
  return (
    <>
      <Pressable ref={trigger} nativeID={askTriggerId} accessibilityRole="button" accessibilityLabel="Ask Mintea" accessibilityState={{ expanded: open }} aria-expanded={open}
        className={`${native ? 'min-h-12 max-w-full active:bg-mint-100 dark:active:bg-mint-900' : 'min-h-11'} flex-row items-center justify-center rounded-full border border-mint-200 bg-mint-50 ${compact ? 'gap-1.5 px-3' : 'gap-2 px-3.5'} hover:bg-mint-100 dark:border-mint-800 dark:bg-mint-950 dark:hover:bg-mint-900 ${actionStyle}`}
        onPress={() => { if (!presented.current) present({ attempt: 0 }); }}>
        <Ionicons name="sparkles-outline" accessible={false} aria-hidden size={16} color={colors.accent} />
        <Text className={`text-sm font-semibold text-mint-900 dark:text-mint-100 ${native ? 'shrink' : ''}`}>{compact ? 'Ask' : 'Ask Mintea'}</Text>
      </Pressable>
      {panel ? <AskPanel props={props} checking={checking} canSubmit={canSubmit} question={question} setQuestion={setQuestion}
        attempt={panel.attempt} visible={open} close={() => close()} onDismiss={() => finishDismissal(panel)}
        openEvidence={openEvidence} compact={compact} /> : null}
    </>
  );
}

function SpendingChangeExplanation({ checking, canSubmit, ...props }: AskMinteaProps & { checking: boolean; canSubmit: () => boolean }) {
  const { colors } = useTheme();
  const openModal = useRouteModal();
  const detailsId = useId();
  const [response, setResponse] = useState<{ answer: AskAnswer; evidence: AskEvidence } | null>(null);
  const evidence = askEvidence(props);
  const answer = response && askEvidenceMatches(checking ? 'checking' : 'current', response.evidence, evidence) ? response.answer : null;
  const expanded = answer !== null;

  function toggle() {
    if (expanded) setResponse(null);
    else if (canSubmit()) setResponse({ answer: answerMinteaQuestion(SPENDING_CHANGE_PROMPT, askContext(props)), evidence });
  }

  const openEvidence: OpenEvidence = (id, _evidenceKey, opener) => {
    if (!canSubmit()) return;
    openModal({ pathname: '/transaction/[id]', params: { id } }, opener,
      () => document.getElementById(explanationTriggerId), reportsFallback);
  };

  return (
    <View className="border-t border-ink-100 px-4 py-1 dark:border-ink-800 sm:px-5">
      <Pressable nativeID={explanationTriggerId} accessibilityRole="button" accessibilityLabel="Explain spending change"
        accessibilityState={{ expanded, disabled: checking }} aria-expanded={expanded} aria-controls={expanded ? detailsId : undefined}
        disabled={checking} onPress={toggle}
        className={`min-h-12 flex-row items-center justify-between gap-2 rounded-lg px-1 py-2 hover:bg-ink-50 dark:hover:bg-ink-800 ${actionStyle}`}>
        <Text className="min-w-0 flex-1 text-sm font-semibold text-mint-800 dark:text-mint-300">Explain spending change</Text>
        <Ionicons name={expanded ? 'chevron-up' : 'chevron-down'} size={14} color={colors.textMuted} accessible={false} aria-hidden />
      </Pressable>
      {answer ? (
        <View nativeID={detailsId} className="pb-3 pt-1">
          <Answer result={answer} currency={props.currency} scope={props.current.range} openEvidence={openEvidence} />
        </View>
      ) : null}
    </View>
  );
}

export function AskMintea({ accessSources, entry, ...props }: AskMinteaProps & {
  accessSources: readonly { queryKey: QueryKey; data: unknown }[];
  entry?: 'spending-change';
}) {
  const client = useQueryClient();
  const subscribe = useCallback((update: () => void) => client.getQueryCache().subscribe(update), [client]);
  const readState = () => {
    const reportSources = props.previous ? [props.current, props.previous] : [props.current];
    const sources = [...accessSources, ...reportSources];
    const state = askSourceState(sources.map(({ queryKey }) => client.getQueryState(queryKey)));
    if (state !== 'current') return state;
    // Hide evidence if a query updates before Reports renders the new snapshot.
    return sources.every(({ data, queryKey }) => client.getQueryData(queryKey) === data) ? 'current' : 'checking';
  };
  const state = useSyncExternalStore(subscribe, readState, () => 'unavailable' as const);
  if (state === 'unavailable') return null;
  const canSubmit = () => readState() === 'current';
  if (entry === 'spending-change') {
    return props.previous ? <SpendingChangeExplanation {...props} checking={state === 'checking'} canSubmit={canSubmit} /> : null;
  }
  return <AskEntry {...props} checking={state === 'checking'} canSubmit={canSubmit} />;
}
