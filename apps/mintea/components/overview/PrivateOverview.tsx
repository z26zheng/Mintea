import { Pressable, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import type { budgetHeadline, PeriodSummary } from '@mintea/core';
import type { OverviewCard } from '../../lib/overviewLayout';
import { palette } from '../../lib/theme';
import { Card, IconBadge } from '../ui';
import { LeafContours } from './MonthlyCards';

type Read<T> = 'checking' | 'unavailable' | T;
type Budget = Pick<NonNullable<ReturnType<typeof budgetHeadline>>, 'basis' | 'remainingCents'> | 'unplanned' | 'irregular';
type Cash = Pick<PeriodSummary, 'countedTransactions' | 'netCents'>;
type Schedule = { tracked: boolean; estimated: boolean };

const unavailable = 'Unavailable';
function budgetStatus(value: Read<Budget>) {
  if (value === 'checking') return 'Checking…';
  if (value === 'unplanned') return 'No limit set';
  if (value === 'irregular') return 'Irregular costs planned';
  if (value === 'unavailable' || !Number.isSafeInteger(value.remainingCents)) return unavailable;
  const labels = {
    flexible: ['Over flexible limits', 'At flexible limits', 'Flexible room left'],
    category: ['Over planned limits', 'At planned limits', 'Room in planned categories'],
    cap: ['Over the cap', 'At the cap', 'Room under the cap'],
  };
  return labels[value.basis][Math.sign(value.remainingCents) + 1];
}

function cashStatus(value: Read<Cash>) {
  if (value === 'checking') return 'Checking…';
  if (value === 'unavailable' || !Number.isSafeInteger(value.netCents)) return unavailable;
  if (!value.countedTransactions) return 'No posted activity';
  return value.netCents > 0 ? 'Net inflow' : value.netCents < 0 ? 'Net outflow' : 'Breaking even';
}

function billStatus(value: Read<Schedule>) {
  if (value === 'checking') return 'Checking…';
  if (value === 'unavailable') return unavailable;
  if (value.estimated) return value.tracked ? 'Scheduled and estimated' : 'Estimated payments';
  return value.tracked ? 'Payments scheduled' : 'No payments expected';
}

/** Deliberately no amounts, ledger rows, user-entered names or drilldowns.
 * The full cards are unmounted while these short summaries are on screen. */
export function PrivateOverview({ visible, month, currency, budget, cash, bills, reveal, width }: {
  visible: readonly OverviewCard[]; month: string; currency: string;
  budget: Read<Budget>; cash: Read<Cash>; bills: Read<Schedule>;
  reveal: () => void; width: number;
}) {
  const summaries = {
    budget: { icon: 'pie-chart-outline', label: `${month} budget`, status: budgetStatus(budget) },
    cash: { icon: 'swap-horizontal-outline', label: `${month} cash flow · ${currency}`, status: cashStatus(cash) },
    bills: { icon: 'calendar-outline', label: 'Bills · Next 30 days', status: billStatus(bills) },
  } as const;
  const shown = visible.filter((card): card is keyof typeof summaries =>
    (card === 'budget' && currency === 'USD') || card === 'cash' || card === 'bills');
  const wide = width >= Math.max(560, shown.length * 258);
  return (
    <>
      <View className={`gap-5 overflow-hidden rounded-[24px] bg-mint-800 p-5 dark:bg-mint-900 sm:p-8 ${width >= 700 ? 'flex-row items-center justify-between' : 'items-start'}`}>
        <LeafContours />
        <View className="min-w-0 max-w-lg shrink gap-2">
          <Ionicons name="eye-off-outline" size={28} color={palette.mint[200]} accessible={false} aria-hidden />
          <Text accessibilityRole="header" aria-level={2} accessibilityLiveRegion="polite" aria-live="polite"
            className="text-[26px] font-display web:font-bold leading-8 tracking-tight text-white sm:text-3xl">Details hidden</Text>
          <Text className="text-base leading-6 text-mint-100">
            Amounts, names and charts are hidden on Overview. Other pages still show your details.
          </Text>
        </View>
        <Pressable accessibilityRole="button" onPress={reveal}
          className="min-h-12 ios:min-h-[44px] android:min-h-[48px] max-w-full items-center justify-center rounded-full bg-mint-200 px-5 py-2.5 hover:bg-mint-100 active:bg-mint-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ink-900">
          <Text className="text-center text-base font-display web:font-bold text-mint-950">Show details</Text>
        </Pressable>
      </View>
      {shown.length ? (
        <Card className={`p-2 sm:p-3 ${wide ? 'flex-row' : ''}`}>
          {shown.map((card, index) => {
            const { icon, label, status } = summaries[card];
            return (
              <View key={card} className={`min-w-0 flex-row items-center gap-3 border-ink-100 px-3 py-4 dark:border-ink-800 sm:px-4 ${wide ? 'flex-1' : ''} ${index ? wide ? 'border-l' : 'border-t' : ''}`}>
                <IconBadge name={icon} />
                <View className="min-w-0 flex-1 gap-1">
                  <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">{label}</Text>
                  <Text className="text-lg font-semibold leading-6 tracking-tight text-ink-900 dark:text-ink-50">{status}</Text>
                </View>
              </View>
            );
          })}
        </Card>
      ) : null}
    </>
  );
}
