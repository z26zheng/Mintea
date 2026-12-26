import { useState } from 'react';
import { Text, View } from 'react-native';
import { formatFullDate, formatMoney, formatShortDate, type ForecastDay, type summarizeBeforePayday } from '@mintea/core';

import { useInlineFocus } from '../../lib/useInlineFocus';
import { Button, Money } from '../ui';
import { ForecastDayReview, type ForecastEvidenceActions } from './ForecastDayReview';

const DETAIL = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const TITLE = 'text-sm font-semibold text-ink-900 dark:text-ink-50';

export function ForecastBeforePayday({ summary, currency, assumptions, actions }: {
  summary: NonNullable<ReturnType<typeof summarizeBeforePayday>>;
  currency: string;
  assumptions: string;
  actions: ForecastEvidenceActions;
}) {
  const { payday, deposits, depositCents, lowest, firstShortfall, hasPaydayOutflow } = summary;
  const entered = deposits.filter(({ paycheckSource }) => paycheckSource === 'entered').length;
  const paydayLabel = entered === deposits.length
    ? entered === 1 ? 'Entered paycheck' : `${entered} entered paychecks`
    : entered ? 'Entered and estimated paychecks'
      : deposits.length === 1 ? 'Estimated paycheck' : `${deposits.length} estimated paychecks`;
  const [openDate, setOpenDate] = useState<string | null>(null);
  const focus = useInlineFocus<'day'>();
  const detailDay = [payday, lowest, firstShortfall].find((day) => day?.date === openDate);

  function review(day: ForecastDay) {
    if (openDate === day.date) setOpenDate(null);
    else {
      focus.request('day');
      setOpenDate(day.date);
    }
  }

  return (
    <View className="gap-2 rounded-xl border border-ink-200 p-3 dark:border-ink-700">
      <Text accessibilityRole="header" aria-level={3} className={TITLE}>Before payday</Text>
      <View className="flex-row flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <View className="min-w-[140px] flex-1">
          <Text className={DETAIL}>{paydayLabel}</Text>
          <Text className={TITLE}>{formatFullDate(payday.date)}</Text>
        </View>
        <Money cents={depositCents} currency={currency} size="base" className="max-w-full" />
      </View>
      {lowest ? (
        <View className="flex-row flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <View className="min-w-[140px] flex-1">
            <Text className={DETAIL}>Lowest projected closing cash</Text>
            <Text className={TITLE}>{formatFullDate(lowest.date)}</Text>
          </View>
          <Money cents={lowest.balanceCents} currency={currency} size="base" className="max-w-full"
            colorize={lowest.balanceCents < 0 ? 'both' : undefined} />
        </View>
      ) : <Text className={DETAIL}>Today’s closing balance includes the expected pay.</Text>}
      {firstShortfall ? (
        <Text className="text-sm font-medium leading-5 text-negative dark:text-red-300">
          First possible shortfall of {formatMoney(-firstShortfall.balanceCents, { currency })} on {formatFullDate(firstShortfall.date)}.
        </Text>
      ) : null}
      {hasPaydayOutflow ? <Text className={DETAIL}>Payments on payday may clear before the deposit.</Text> : null}
      {assumptions ? <Text className={DETAIL}>{assumptions}</Text> : null}
      <View className="flex-row flex-wrap gap-2">
        {lowest ? <Button label={openDate === lowest.date ? 'Hide balance details' : `Review ${formatShortDate(lowest.date)}`}
          variant="secondary" onPress={() => review(lowest)} /> : null}
        {firstShortfall && firstShortfall.date !== lowest?.date ? (
          <Button label={openDate === firstShortfall.date ? 'Hide shortfall details' : 'Review first shortfall'}
            variant="secondary" onPress={() => review(firstShortfall)} />
        ) : null}
        <Button label={entered ? (openDate === payday.date ? 'Hide payday details' : 'Review payday details')
          : (openDate === payday.date ? 'Hide pay evidence' : 'Review pay evidence')} variant="ghost" onPress={() => review(payday)} />
      </View>
      {detailDay ? (
        <View key={detailDay.date} className="gap-1.5">
          <Text ref={focus.target('day')} tabIndex={-1} accessibilityRole="header" aria-level={4} className={TITLE}>{formatFullDate(detailDay.date)}</Text>
          <ForecastDayReview day={detailDay} currency={currency} actions={actions}
            initialPaycheckId={!entered && detailDay.date === payday.date && deposits.length === 1 ? deposits[0]?.id : undefined} />
        </View>
      ) : null}
    </View>
  );
}
