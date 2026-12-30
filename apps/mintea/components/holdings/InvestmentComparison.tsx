import { useEffect, useMemo, useRef, useState } from 'react';
import { Keyboard, Platform, Pressable, Text, View } from 'react-native';
import {
  addBillDays, defaultInvestmentComparisonPeriod, defaultInvestmentReturnPeriod, fetchInvestmentReturnInputs,
  formatFullDate, investmentReturnPeriodInputs, isValidIsoDate, timeWeightedInvestmentReturn,
  type AccountRow, type InvestmentBalanceSnapshot, type MinteaClient,
} from '@mintea/core';
import { withQueryDeadline } from '../../lib/requestDeadline';
import { useTheme } from '../../lib/theme';
import { accountChoiceLabel, type AccountQualifiers } from '../../lib/accountDisambiguation';
import { BudgetDialog } from '../budget/BudgetDialog';
import { DateInput } from '../DateInput';
import { Button, DecorativeIcon, Money } from '../ui';
import { formatReturn, timeWeightedUnavailable } from './InvestmentReturn';

type Period = { start: string; end: string };
type Journal = Awaited<ReturnType<typeof fetchInvestmentReturnInputs>>;
type CheckedAccount = { account: AccountRow; journal?: Journal };

const muted = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const heading = 'text-base font-semibold text-ink-900 dark:text-ink-50';
const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-600 dark:focus-visible:ring-mint-400';

function reviewKeys(checked: CheckedAccount[], period: Period) {
  return JSON.stringify(checked.map(({ journal }) => [Boolean(journal), investmentReturnPeriodInputs(journal, period).key]));
}

function usableBalance(value: InvestmentBalanceSnapshot | undefined, currency: string) {
  return value?.currency === currency && Number.isSafeInteger(value.balanceCents) && value.balanceCents >= 0 ? value : undefined;
}

export function InvestmentComparison({ accounts, qualifiers, client, currency, today, isCurrentSession, close }: {
  qualifiers: AccountQualifiers;
  accounts: AccountRow[]; client: MinteaClient; currency: string; today: string;
  isCurrentSession: () => boolean; close: () => void;
}) {
  const { colors } = useTheme();
  const eligible = accounts.filter(account => account.currency === currency);
  const [selected, select] = useState(() => eligible.length === 2 ? eligible.map(({ id }) => id) : []);
  const [checked, setChecked] = useState<CheckedAccount[] | null>(null);
  const [period, setPeriod] = useState<Period>({ start: '', end: '' });
  const [confirmed, setConfirmed] = useState(false);
  const [showReturns, setShowReturns] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const request = useRef<AbortController | null>(null);
  const resultsHeading = useRef<Text>(null);
  useEffect(() => () => request.current?.abort(), []);

  const validPeriod = isValidIsoDate(period.start) && isValidIsoDate(period.end) && period.start < period.end && period.end < today;
  const rows = useMemo(() => checked?.map(({ account, journal }) => {
    const inputs = investmentReturnPeriodInputs(journal, validPeriod ? period : null);
    const opening = usableBalance(inputs.opening, currency);
    const closing = usableBalance(inputs.closing, currency);
    const result = opening && closing
      ? timeWeightedInvestmentReturn({ ...inputs, opening, closing, today, currency }) : null;
    return { account, journal, opening, closing, flows: inputs.flows, result };
  }) ?? [], [checked, currency, period, today, validPeriod]);
  const available = rows.filter(({ result }) => result?.kind === 'ready').length;

  function toggle(id: string) {
    if (request.current) return;
    select(previous => previous.includes(id) ? previous.filter(item => item !== id) : [...previous, id].slice(0, 2));
    setChecked(null);
    setConfirmed(false);
    setShowReturns(false);
    setNotice('');
  }

  function changeDate(key: keyof Period, value: string) {
    setPeriod(previous => ({ ...previous, [key]: value }));
    setConfirmed(false);
    setShowReturns(false);
    setNotice('');
  }

  async function check(compare = false) {
    if (request.current || !isCurrentSession() || (compare && (!checked || !confirmed || !validPeriod || !available))) return;
    const pair = eligible.filter(({ id }) => selected.includes(id));
    if (pair.length !== 2 || pair[0]!.household_id !== pair[1]!.household_id) return;
    if (Platform.OS !== 'web') Keyboard.dismiss();
    const controller = new AbortController();
    request.current = controller;
    const previousKeys = compare && checked ? reviewKeys(checked, period) : null;
    setBusy(true);
    setShowReturns(false);
    setNotice('');
    try {
      const outcome = await Promise.allSettled(pair.map(account => withQueryDeadline(controller.signal,
        signal => fetchInvestmentReturnInputs(client, account, today, signal), 'Couldn’t verify the investment journal.')));
      if (controller.signal.aborted || !isCurrentSession()) return;
      const latest = pair.map((account, index) => {
        const outcomeForAccount = outcome[index];
        return { account, journal: outcomeForAccount?.status === 'fulfilled' ? outcomeForAccount.value : undefined };
      });
      setChecked(latest);
      if (compare) {
        if (reviewKeys(latest, period) === previousKeys) setShowReturns(true);
        else setNotice('A balance or cash flow changed, or an account could not be verified. Review the updated evidence.');
        setConfirmed(false);
      } else {
        const first = latest[0]?.journal?.snapshots ?? [];
        const second = latest[1]?.journal?.snapshots ?? [];
        const shared = defaultInvestmentComparisonPeriod(first, second, today, currency);
        const suggestion = shared ?? defaultInvestmentReturnPeriod(first, today, currency) ?? defaultInvestmentReturnPeriod(second, today, currency);
        if (!shared && latest.every(({ journal }) => journal)) {
          setNotice('These accounts need two recorded balances on the same dates. Review any missing balances below.');
        }
        if (suggestion) setPeriod(previous => previous.start && previous.end ? previous : suggestion);
        setConfirmed(false);
      }
    } finally {
      if (request.current === controller) {
        request.current = null;
        if (!controller.signal.aborted && isCurrentSession()) setBusy(false);
      }
    }
  }

  return (
    <BudgetDialog title="Compare account returns" subtitle={currency} close={() => { request.current?.abort(); close(); }}
      focusKey={showReturns ? 'results' : undefined} focusTarget={showReturns ? resultsHeading : undefined}>
      <Text className={muted}>Select two investment accounts. The comparison uses the same closing dates and time-weighted return for both.</Text>
      <View role="group" accessibilityLabel="Investment accounts" className="gap-1">
        {eligible.map(account => {
          const chosen = selected.includes(account.id);
          const label = accountChoiceLabel(account, qualifiers);
          const disabled = busy || (!chosen && selected.length === 2);
          return <Pressable key={account.id} accessibilityRole="checkbox" accessibilityState={{ checked: chosen, disabled }} aria-checked={chosen}
            accessibilityLabel={label} disabled={disabled} onPress={() => toggle(account.id)}
            className={`min-h-12 flex-row items-center gap-2 rounded-lg px-2 py-1 ${focus} ${disabled ? 'opacity-60' : ''}`}>
            <DecorativeIcon name={chosen ? 'checkbox' : 'square-outline'} size={19} color={chosen ? colors.accent : colors.textMuted} />
            <Text className={`min-w-0 flex-1 ${heading}`}>{label}</Text>
          </Pressable>;
        })}
      </View>
      <Button label="Check recorded balances" variant="secondary" disabled={selected.length !== 2 || busy}
        loading={busy && !checked} onPress={() => void check()} />
      {busy && checked ? <Text accessibilityLiveRegion="polite" aria-live="polite" className={muted}>Checking recorded balances…</Text> : null}
      {checked ? (
        <>
          {checked.some(({ journal }) => journal) ? (
            <>
              <Text className={muted}>Choose two completed dates. Each account needs a recorded closing balance on both dates and on every cash-flow date in the period.</Text>
              <View className="flex-row flex-wrap gap-3">
                <View className="min-w-0 basis-[220px] grow shrink"><DateInput label="Opening date" value={period.start} today={today}
                  max={addBillDays(today, -1)} editable={!busy} onChange={value => changeDate('start', value)} /></View>
                <View className="min-w-0 basis-[220px] grow shrink"><DateInput label="Closing date" value={period.end} today={today}
                  max={addBillDays(today, -1)} editable={!busy} onChange={value => changeDate('end', value)} /></View>
              </View>
              {!validPeriod && period.start && period.end ? <Text accessibilityRole="alert" className={muted}>
                Choose valid dates before today with the opening date first.
              </Text> : null}
            </>
          ) : null}
          <Text ref={resultsHeading} tabIndex={-1} accessibilityRole="header" aria-level={3} className={heading}>
            {showReturns ? (available === 2 ? 'Account returns' : 'Partial account returns') : 'Recorded evidence'}
          </Text>
          {notice ? <Text accessibilityRole="alert" className={muted}>{notice}</Text> : null}
          {rows.map(({ account, journal, opening, closing, flows, result }) => (
            <View key={account.id} className="gap-1 rounded-xl border border-ink-200 p-3 dark:border-ink-700">
              <Text accessibilityRole="header" aria-level={4} className={heading}>{accountChoiceLabel(account, qualifiers)}</Text>
              {!journal ? <Text className={muted}>Account data couldn’t be verified. Check recorded balances again.</Text>
                : !validPeriod ? <Text className={muted}>Choose dates to review this account’s recorded balances.</Text>
                : !opening || !closing ? <Text className={muted}>This account has no usable {currency} balance on {formatFullDate(!opening ? period.start : period.end)}.</Text>
                : <>
                    <View className="flex-row flex-wrap items-center gap-x-4 gap-y-1">
                      <Text className={muted}>Opening <Money cents={opening.balanceCents} currency={currency} size="sm" /></Text>
                      <Text className={muted}>Closing <Money cents={closing.balanceCents} currency={currency} size="sm" /></Text>
                    </View>
                    <Text className={muted}>{flows.length} recorded {flows.length === 1 ? 'cash flow' : 'cash flows'} in this period</Text>
                    {result?.kind === 'ready' && showReturns ? <Text className={heading}>{formatReturn(result.basisPoints)} time-weighted return</Text>
                      : result && result.kind !== 'ready' ? <Text className={muted}>{timeWeightedUnavailable(result)}</Text> : null}
                  </>}
            </View>
          ))}
          {available > 0 && !showReturns ? (
            <>
              <Text className={muted}>Check the detailed balances and cash-flow journal in Account return before confirming.</Text>
              <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: confirmed, disabled: busy }} aria-checked={confirmed}
                disabled={busy} onPress={() => setConfirmed(!confirmed)}
                className={`min-h-12 flex-row items-center gap-2 rounded-lg px-2 ${focus}`}>
                <DecorativeIcon name={confirmed ? 'checkbox' : 'square-outline'} size={19} color={confirmed ? colors.accent : colors.textMuted} />
                <Text className={`min-w-0 flex-1 ${heading}`}>I verified the end-of-day balances and all external cash flows for the available returns.</Text>
              </Pressable>
              <Button label="Compare returns" disabled={!confirmed || busy} loading={busy && confirmed} onPress={() => void check(true)} />
            </>
          ) : null}
        </>
      ) : null}
    </BudgetDialog>
  );
}
