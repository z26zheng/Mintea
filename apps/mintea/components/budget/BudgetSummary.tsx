import { useId, useState, type Ref } from 'react';
import { Platform, Pressable, Text, useWindowDimensions, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { formatMoney, type BudgetProgress, type TransactionView, type budgetDailyAllowance, type budgetFlexibleRoom, type budgetHeadline } from '@mintea/core';

import { useTheme } from '../../lib/theme';
import { LeafContours } from '../overview/MonthlyCards';
import { SpendingTransactions } from '../SpendingTransactions';
import { Button, Card } from '../ui';

type Headline = ReturnType<typeof budgetHeadline>;
type Room = ReturnType<typeof budgetFlexibleRoom>;
const muted = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const heroDetail = 'text-sm leading-5 text-mint-100 web:[overflow-wrap:anywhere]';
const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-500';
const control = `min-h-11 ios:min-h-[44px] android:min-h-[48px] max-w-full justify-center rounded-lg px-3 hover:bg-ink-100 dark:hover:bg-ink-800 ${focus}`;
const figure = 'max-w-full text-base font-semibold tabular-nums text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]';

function remainingLabel(cents: number) {
  return cents < 0 ? `${formatMoney(-cents)} short` : cents === 0 ? 'At the limit' : `${formatMoney(cents)} left`;
}

function postedLabel(cents: number, qualifier: string) {
  if (qualifier) return `${qualifier} ${cents < 0 ? 'net credit' : 'net posted'}`;
  return cents < 0 ? 'Net credit' : 'Net posted';
}

// Keep each figure and its meaning together when swiping through the card.
// Buttons and headings stay separate, and the web keeps its selectable text.
function nativeFigure(label: string) {
  return Platform.OS === 'web' ? {} : { accessible: true, accessibilityLabel: label };
}

function AmountLine({ label, value, short = false }: { label: string; value: string; short?: boolean }) {
  return <View {...nativeFigure(`${label}, ${value}`)} className="flex-row flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5">
    <Text className={muted}>{label}</Text>
    <Text className={`text-sm font-semibold tabular-nums ${short ? 'text-negative dark:text-red-300' : 'text-ink-900 dark:text-ink-50'}`}>{value}</Text>
  </View>;
}

function ReserveLines({ bucket, total, credit = 0 }: {
  bucket: 'Fixed' | 'Irregular'; total: number; credit?: number;
}) {
  if (total <= 0) return null;
  return <>
    <AmountLine label={`${bucket} reserves`} value={formatMoney(total - credit)} />
    {credit > 0 ? <AmountLine label={`${bucket} category credits`} value={formatMoney(credit)} /> : null}
  </>;
}

export function BudgetSummary({
  summary, room, cap, limits, unplannedCents, overCount, incomplete, partialActivity, cachedActivity = false, loadingRoom, capLoading, capError,
  future, postedThrough, transactions, onCap, capTrigger, canAdd, onAdd, categoryLimitTrigger, allowance, activityBreakdown, starter = false,
}: {
  summary: Headline; room: Room; cap: BudgetProgress; limits: BudgetProgress; unplannedCents: number; overCount: number;
  incomplete: boolean; partialActivity: boolean; cachedActivity?: boolean; loadingRoom: boolean; capLoading: boolean; capError: boolean;
  future: boolean; postedThrough?: string; transactions: TransactionView[];
  onCap: () => void; capTrigger: Ref<View>; canAdd: boolean; onAdd: () => void;
  categoryLimitTrigger: Ref<View>;
  activityBreakdown?: { uncategorizedCents: number; withoutLimitsCents: number | null };
  allowance: ReturnType<typeof budgetDailyAllowance>; starter?: boolean;
}) {
  const { colors } = useTheme();
  const { width, fontScale } = useWindowDimensions();
  const [summaryWidth, setSummaryWidth] = useState(0);
  const [amountWidth, setAmountWidth] = useState(0);
  const [open, setOpen] = useState<'activity' | 'calculation' | null>(null);
  const activityId = useId();
  const calculationId = useId();
  const hasCap = cap.status !== 'unplanned';
  const capStatus = capError ? 'Unavailable' : capLoading ? 'Loading…' : hasCap ? formatMoney(cap.plannedCents) : 'Not set';
  const planned = limits.status === 'unplanned' ? 'None set' : formatMoney(limits.plannedCents);
  const activityQualifier = partialActivity ? 'Partial' : cachedActivity ? 'Last loaded' : '';
  const verifiedActivity = !partialActivity && !cachedActivity;
  const activityValue = future ? 'Upcoming' : formatMoney(Math.abs(cap.spentCents));
  const activityLabel = future ? 'Posted activity' : postedLabel(cap.spentCents, activityQualifier);
  const activityReading = nativeFigure(`${activityLabel}${starter ? ' USD' : ''}, ${activityValue}${postedThrough && !future ? `, through ${postedThrough}` : ''}`);
  const amount = summary ? Math.abs(summary.remainingCents) : null;
  const formatted = amount === null ? '' : formatMoney(amount);
  // Fit the actual card, including on tablets where the navigation rail
  // consumes some of the screen. Never ellipsize the cents of a balance.
  const scale = Math.max(1, fontScale);
  const available = summaryWidth || Math.max(0, width - 32);
  const readableWidth = available / scale;
  const splitStarter = starter && readableWidth >= 720;
  const pairStarterActions = readableWidth >= 280;
  const compactStarterActions = canAdd && pairStarterActions && available < 320;
  const starterActionPadding = compactStarterActions ? '!px-2' : '!px-3';
  const heroWidth = amountWidth || Math.max(0, available - 32);
  const fontSize = Math.max(16, Math.min(width >= 640 ? 44 : 34,
    Math.floor(heroWidth / (Math.max(1, formatted.length) * 0.6 * scale))));
  const longest = Math.max(activityValue.length, capStatus.length, planned.length);
  const rowLayout = available < (width >= 640 ? 96 : 56) + 3 * Math.max(108, longest * 10.5) * scale;
  const cell = rowLayout ? 'flex-row flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5' : 'min-w-0 flex-1 gap-0.5';
  const deficit = summary !== null && summary.remainingCents < 0;
  const roomStatus = deficit ? 'short' : amount === 0 ? 'left · At the limit' : 'left';
  const daily = verifiedActivity && !future && !incomplete && !loadingRoom && summary && room?.remainingCents != null ? allowance : null;
  const dailyChange = daily && daily.plannedDailyCents !== null ? daily.dailyCents - daily.plannedDailyCents : null;
  const hasReserves = Boolean(room && (room.fixedReserveCents > 0 || room.irregularReserveCents > 0));
  const hasReservedCredits = Boolean(room && (room.fixedReserveCreditCents > 0 || room.irregularReserveCreditCents > 0));
  const explained = activityBreakdown && verifiedActivity && !future && !incomplete && !loadingRoom && !capLoading && !capError && !starter
    ? summary : null;
  const flexibleActivity = explained?.basis === 'flexible' ? activityBreakdown : undefined;
  const uncategorized = flexibleActivity?.uncategorizedCents ?? 0;
  const withoutLimits = flexibleActivity?.withoutLimitsCents;
  const uncategorizedLabel = uncategorized === 0 ? 'uncategorized activity'
    : `${formatMoney(Math.abs(uncategorized))} in net uncategorized ${uncategorized < 0 ? 'credits' : 'spending'}`;
  const capComparison = flexibleActivity ? room?.capRemainingCents : null;
  const reserveNote = hasReserves ? ' after reserves' : '';
  const outsideLimitsExplained = withoutLimits != null && BigInt(withoutLimits) + BigInt(uncategorized) === BigInt(unplannedCents);
  let basis = 'Only categories with monthly limits';
  if (summary?.basis === 'cap') {
    basis = explained
      ? `Your ${formatMoney(summary.limitCents)} monthly cap sets this limit after posted Budget activity${hasReserves ? ' and reserves' : ''}.`
      : 'After spending, credits and reserves';
  } else if (summary?.basis === 'flexible') {
    basis = explained ? `Your ${formatMoney(summary.limitCents)} flexible plan sets this limit.`
      : 'After spending and credits in your flexible budget';
  }
  const toggle = (panel: 'activity' | 'calculation') => setOpen((current) => current === panel ? null : panel);
  const evidenceControl = starter ? `${control} !px-2` : control;
  const postedDate = postedThrough && !future
    ? <Text className="text-xs text-ink-600 dark:text-ink-400">Through {postedThrough}</Text> : null;
  const transactionsControl = transactions.length > 0 ? (
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: open === 'activity' }}
      aria-expanded={open === 'activity'} aria-controls={activityId} onPress={() => toggle('activity')} className={evidenceControl}>
      <Text className="text-sm font-semibold text-mint-800 dark:text-mint-300">
        {open === 'activity' ? 'Hide transactions' : `View transactions (${transactions.length})`}
      </Text>
    </Pressable>
  ) : null;
  const calculationControl = (
    <Pressable accessibilityRole="button" accessibilityLabel="Budget calculation" accessibilityState={{ expanded: open === 'calculation' }}
      aria-expanded={open === 'calculation'} aria-controls={calculationId} onPress={() => toggle('calculation')}
      className={`${evidenceControl} min-w-11 flex-row items-center gap-1.5`}>
      <Text className="min-w-0 shrink text-sm font-semibold text-ink-700 dark:text-ink-200 web:[overflow-wrap:anywhere]">Calculation</Text>
      <Ionicons name={open === 'calculation' ? 'chevron-up' : 'chevron-down'} size={14} color={colors.textMuted} accessible={false} aria-hidden />
    </Pressable>
  );

  return (
    <Card className="overflow-hidden rounded-[22px]">
      <View onLayout={(event) => setSummaryWidth(event.nativeEvent.layout.width)}
        className={`overflow-hidden ${splitStarter ? 'flex-row items-stretch' : ''}`}>
        <View className={`overflow-hidden bg-mint-800 dark:bg-mint-900 ${starter
          ? `justify-center gap-3 ${splitStarter ? 'min-w-0 flex-[1.2] p-6' : compactStarterActions ? 'px-3 py-4' : 'p-4'}`
          : 'flex-row flex-wrap items-start gap-x-8 gap-y-3 px-4 py-3.5 sm:px-6 sm:py-5'}`}>
          <LeafContours />
          {starter ? (
            <>
              <Text accessibilityRole="header" aria-level={2} className="text-2xl font-semibold tracking-tight text-white">
                Start with one limit
              </Text>
              <View className={`items-start ${compactStarterActions ? 'gap-x-1.5 gap-y-2' : 'gap-2'} ${pairStarterActions ? 'flex-row flex-wrap' : ''}`}>
                <Button ref={capTrigger} label="Set monthly cap" className={`border border-mint-200/40 ${starterActionPadding}`} onPress={onCap} />
                {canAdd ? <Pressable ref={categoryLimitTrigger} accessibilityRole="button" accessibilityLabel="Add a category limit" onPress={onAdd}
                  className={`min-h-12 min-w-11 max-w-full justify-center rounded-2xl border border-mint-100/30 ${starterActionPadding} py-2.5 hover:bg-white/10 active:bg-white/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-200`}>
                  <Text className="shrink text-center text-sm font-semibold text-mint-100 web:[overflow-wrap:anywhere]">
                    {splitStarter ? 'Add a category limit' : 'Category limit'}
                  </Text>
                </Pressable> : null}
              </View>
            </>
          ) : (
            <View className="min-w-0 w-full gap-1 sm:w-auto sm:flex-1">
              <Text accessibilityRole="header" aria-level={2} className="text-sm font-semibold text-mint-100">
                {summary?.basis === 'category' ? 'Planned category room' : 'Flexible spending room'}
              </Text>
              {summary && amount !== null ? <>
                <View {...nativeFigure(`${formatted} ${roomStatus}`)} onLayout={(event) => setAmountWidth(event.nativeEvent.layout.width)}
                  className="flex-row flex-wrap items-baseline gap-x-2 gap-y-0.5">
                  <Text style={{ fontSize, lineHeight: Math.ceil(fontSize * 1.22), letterSpacing: -fontSize * 0.035 }}
                    className={`max-w-full font-semibold tabular-nums web:[overflow-wrap:anywhere] ${deficit ? 'text-[#FED0A8]' : 'text-white'}`}>
                    {formatted}
                  </Text>
                  <Text className={`text-base font-semibold ${deficit ? 'text-[#FED0A8]' : 'text-mint-100'}`}>
                    {roomStatus}
                  </Text>
                </View>
                <Text className={heroDetail}>{basis}</Text>
                {flexibleActivity ? <Text className={heroDetail}>
                  {`Includes posted activity in all flexible categories, plus ${uncategorizedLabel}.`}
                </Text> : null}
                {capComparison != null ? <Text className={heroDetail}>
                  {capComparison > 0 ? `${remainingLabel(capComparison)} under the monthly cap${reserveNote}.`
                    : capComparison === 0 ? `At the monthly cap${reserveNote}.`
                      : `The monthly cap is ${remainingLabel(capComparison)}${reserveNote}.`}
                </Text> : null}
              </> : <>
                <Text className="text-2xl font-semibold tracking-tight text-white">
                  {loadingRoom ? 'Checking limits…' : incomplete ? 'Room unavailable' : 'No spending limit yet'}
                </Text>
                {!loadingRoom ? <Text className="text-sm leading-5 text-mint-100">
                  {partialActivity ? 'The posted activity shown below is incomplete.' : cachedActivity ? 'Reconnect to refresh activity and remaining amounts.' : incomplete
                    ? 'Room depends on complete activity, caps, and targets.' : 'Add a monthly cap or a category limit to plan this month.'}
                </Text> : null}
              </>}
            </View>
          )}
          {daily ? (
            <View className="min-w-0 w-full gap-1 border-t border-mint-100/30 pt-3 sm:w-auto sm:flex-1 sm:border-l sm:border-t-0 sm:pl-5 sm:pt-0">
              <Text accessibilityRole="header" aria-level={2} className="text-sm font-semibold text-mint-100">Daily room through month end</Text>
              <Text className="max-w-full text-2xl font-semibold tabular-nums text-white web:[overflow-wrap:anywhere]">
                {formatMoney(daily.dailyCents)} per day
              </Text>
              <Text className="text-sm leading-5 text-mint-100">
                {daily.daysLeft === 1 ? 'Today' : `${daily.daysLeft} days including today`}
                {dailyChange === null ? '' : dailyChange === 0 ? ' · Same as full-month pace'
                  : ` · ${formatMoney(Math.abs(dailyChange))} a day ${dailyChange > 0 ? 'above' : 'below'} full-month pace`}
              </Text>
            </View>
          ) : null}
        </View>

        {starter ? (
          <View className={`justify-center bg-mint-50/50 dark:bg-ink-900 ${splitStarter ? 'min-w-0 flex-1 px-6 py-3' : 'px-4 pb-1 pt-3'}`}>
            <View className="flex-row flex-wrap items-center justify-between gap-x-2 gap-y-1">
              <View {...activityReading} className="min-w-0 max-w-full gap-0.5">
                <Text className={muted}>{activityLabel} · USD</Text>
                <View className={readableWidth >= 320 ? 'flex-row flex-wrap items-baseline gap-x-2 gap-y-0.5' : 'gap-0.5'}>
                  <Text className={`${figure} !text-xl`}>{activityValue}</Text>
                  {postedDate}
                </View>
              </View>
              {calculationControl}
            </View>
            {transactionsControl ? <View className="-ml-2 self-start">{transactionsControl}</View> : null}
          </View>
        ) : <View>
          <View className={`gap-y-2 px-4 pt-3 sm:px-6 ${rowLayout ? '' : 'flex-row gap-x-3 sm:gap-x-6'}`}>
            <View {...activityReading} className={cell}>
              <View className="max-w-full gap-0.5">
                <Text className={muted}>{activityLabel}</Text>
                {rowLayout ? postedDate : null}
              </View>
              <Text className={figure}>{activityValue}</Text>
              {!rowLayout ? postedDate : null}
            </View>
            <View {...nativeFigure(`Monthly cap, ${capStatus}`)} className={cell}>
              <Text className={muted}>Monthly cap</Text>
              <Text className={figure}>{capStatus}</Text>
            </View>
            <View {...nativeFigure(`Category limits, ${planned}`)} className={cell}>
              <Text className={muted}>Category limits</Text>
              <Text className={figure}>{planned}</Text>
            </View>
          </View>

          <View className="flex-row flex-wrap gap-x-1 gap-y-1 px-2 py-2 sm:px-4">
            {transactionsControl}
            <Pressable ref={capTrigger} accessibilityRole="button"
              accessibilityLabel={capError ? 'Retry loading the monthly cap' : `${hasCap ? 'Edit' : 'Set'} monthly cap`}
              accessibilityState={{ disabled: capLoading }} disabled={capLoading} onPress={onCap} className={`${control} disabled:opacity-50`}>
              <Text className="text-sm font-semibold text-mint-800 dark:text-mint-300">{capError ? 'Retry cap' : hasCap ? 'Edit cap' : 'Set cap'}</Text>
            </Pressable>
            {canAdd ? <Pressable ref={categoryLimitTrigger} accessibilityRole="button" accessibilityLabel="Add a category limit" onPress={onAdd} className={control}>
              <Text className="text-sm font-semibold text-mint-800 dark:text-mint-300">Add limit</Text>
            </Pressable> : null}
            {calculationControl}
          </View>
        </View>}
      </View>

      <View nativeID={activityId} className={open === 'activity' ? undefined : 'hidden'}>
        {open === 'activity' && transactions.length > 0 ? <>
          <Text className={`${muted} border-t border-ink-100 px-4 py-2 dark:border-ink-800 sm:px-6`}>
            Posted USD entries in budget categories and uncategorized spending.
          </Text>
          <SpendingTransactions transactions={transactions} showContext currency="USD" />
        </> : null}
      </View>
      <View nativeID={calculationId} className={open === 'calculation' ? 'gap-2 border-t border-ink-100 px-4 py-3 dark:border-ink-800 sm:px-6' : 'hidden'}>
        {open === 'calculation' ? <>
          {starter ? <Text className={muted}>Set a monthly cap or a category limit to see how much is left.</Text> : null}
          {!verifiedActivity ? <Text className={muted}>Remaining amounts need a complete, current activity read.</Text> : null}
          {verifiedActivity && hasCap && !capError && !capLoading && (hasReserves || !room) ? (
            <AmountLine label="Cap room before reserves" value={remainingLabel(cap.remainingCents)} short={cap.remainingCents < 0} />
          ) : null}
          {verifiedActivity && hasCap && !capLoading && !capError && room?.capRemainingCents != null ? <>
            <ReserveLines bucket="Fixed" total={room.fixedReserveCents} credit={room.fixedReserveCreditCents} />
            <ReserveLines bucket="Irregular" total={room.irregularReserveCents} credit={room.irregularReserveCreditCents} />
            {capComparison == null ? <AmountLine label={hasReserves ? 'Cap room after reserves' : 'Cap room'}
              value={remainingLabel(room.capRemainingCents)} short={room.capRemainingCents < 0} /> : null}
            {hasReservedCredits ? <Text className={muted}>
              Credits above this month’s spending stay available in their original categories.
            </Text> : null}
          </> : null}
          {verifiedActivity && room?.planRemainingCents != null ? <>
            <AmountLine label="Flexible category limits" value={formatMoney(room.flexiblePlannedCents ?? 0)} />
            <AmountLine label={room.flexibleSpentCents < 0 ? 'Flexible net credit' : 'Flexible net posted'} value={formatMoney(Math.abs(room.flexibleSpentCents))} />
            {withoutLimits != null && withoutLimits !== 0 ? <AmountLine
              label={`${postedLabel(withoutLimits, '')} in flexible categories without limits`}
              value={formatMoney(Math.abs(withoutLimits))} /> : null}
            <AmountLine label="Room under flexible limits" value={remainingLabel(room.planRemainingCents)} short={room.planRemainingCents < 0} />
          </> : null}
          {daily ? <>
            {daily.plannedDailyCents !== null ? <AmountLine label="Full-month pace before posted activity"
              value={`${formatMoney(daily.plannedDailyCents)} per day`} /> : null}
            <Text className={muted}>Daily room spreads any positive flexible room across the remaining days, including today, and rounds down to the cent. Pending activity counts once it posts and qualifies.</Text>
          </> : null}
          {verifiedActivity && overCount > 0 ? <Text className="text-sm text-negative dark:text-red-300">{overCount} {overCount === 1 ? 'category over its limit' : 'categories over their limits'}</Text> : null}
          {!future && !outsideLimitsExplained && unplannedCents !== 0 ? <AmountLine
            label={`${postedLabel(unplannedCents, activityQualifier)} outside category limits`}
            value={formatMoney(Math.abs(unplannedCents))} /> : null}
        </> : null}
      </View>
    </Card>
  );
}
