import { Platform, Pressable, Text, useWindowDimensions, View } from 'react-native';
import {
  formatBudgetAmount, formatFullDate, formatMoney, isCashFlowDate, type AutomatedSavingsProvider,
  type AutomatedSavingsReview, type AutomatedSavingsRule, type AutomatedSavingsSetup, type SavingsContributionCadence,
} from '@mintea/core';

import { accountLabelKey } from '../../lib/accountDisambiguation';
import { moveInlineRadio } from '../../lib/choiceKeyboard';
import { useTheme } from '../../lib/theme';
import { DateInput } from '../DateInput';
import { Button, DecorativeIcon } from '../ui';
import { MoneyField, readPlanMoney } from './fields';

export const TRANSFER_DETAIL = 'min-w-0 text-sm leading-5 text-ink-600 dark:text-ink-300 web:[overflow-wrap:anywhere]';
export const TRANSFER_HEADING = 'min-w-0 text-base font-semibold text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]';

export const FREQUENCY: Record<SavingsContributionCadence, string> = {
  weekly: 'Weekly', biweekly: 'Every two weeks', monthly: 'Monthly',
};

export const SAVINGS_TRANSFER_PROGRAM: Record<AutomatedSavingsProvider, string> = {
  simulator: 'Local simulation', 'dwolla-sandbox': 'Dwolla Sandbox',
};

export type SavingsScheduleDraft = {
  sourceId: string;
  amount: string;
  reserve: string;
  cap: string;
  cadence: SavingsContributionCadence;
  startOn: string;
  endOn: string;
};

const fieldButton = 'min-h-11 rounded-xl border px-3 py-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500';
const optionSurface = (chosen: boolean) => chosen
  ? 'border-mint-600 bg-mint-50 dark:border-mint-400 dark:bg-mint-950'
  : 'border-ink-200 bg-white dark:border-ink-700 dark:bg-ink-900';

function addCalendarDays(date: string, days: number): string {
  const day = new Date(`${date}T12:00:00Z`);
  day.setUTCDate(day.getUTCDate() + days);
  return day.toISOString().slice(0, 10);
}

export function newSavingsSchedule(setup: AutomatedSavingsSetup, previous?: AutomatedSavingsRule | null): SavingsScheduleDraft {
  const tomorrow = addCalendarDays(setup.today, 1);
  const latestFirstDate = addCalendarDays(setup.today, 90);
  const previousNext = previous?.nextOn;
  const startOn = previousNext && isCashFlowDate(previousNext) && previousNext >= tomorrow && previousNext <= latestFirstDate
    ? previousNext : tomorrow;
  const previousEnd = previous?.endOn;
  const endOn = previousEnd && isCashFlowDate(previousEnd) && previousEnd >= startOn && previousEnd <= addCalendarDays(startOn, 365)
    ? previousEnd : addCalendarDays(startOn, 89);
  return {
    sourceId: setup.sources.length === 1 ? setup.sources[0].id : '',
    amount: previous ? formatBudgetAmount(previous.amountCents) : '',
    reserve: previous ? formatBudgetAmount(previous.reserveCents) : '25.00',
    cap: '', cadence: previous?.cadence ?? 'weekly', startOn, endOn,
  };
}

export function getSavingsSchedule(draft: SavingsScheduleDraft, setup: AutomatedSavingsSetup) {
  const nameCounts = new Map<string, number>();
  for (const { name } of setup.sources) {
    const key = accountLabelKey(name);
    nameCounts.set(key, (nameCounts.get(key) ?? 0) + 1);
  }
  const choices = setup.sources.filter(({ name }) => nameCounts.get(accountLabelKey(name)) === 1);
  const hasAmbiguousNames = choices.length !== setup.sources.length;
  const { amount, reserve, cap, sourceId, cadence } = draft;
  const amountCents = readPlanMoney(amount);
  const reserveCents = readPlanMoney(reserve);
  const capCents = readPlanMoney(cap);
  const startOn = draft.startOn.trim();
  const endOn = draft.endOn.trim();
  const minStart = addCalendarDays(setup.today, 1);
  const maxStart = addCalendarDays(setup.today, 90);
  const startValid = isCashFlowDate(startOn) && startOn >= minStart && startOn <= maxStart;
  const endMin = startValid ? startOn : minStart;
  const endLimit = addCalendarDays(endMin, 365);
  const amountValid = amountCents !== null && amountCents >= 1 && amountCents <= 100_000;
  const source = choices.find((choice) => choice.id === sourceId);
  const errors = {
    sourceId: source ? undefined : 'Choose a verified checking account with a distinct name.',
    amount: amountValid ? undefined : 'Enter $0.01 to $1,000.',
    reserve: reserveCents === null || reserveCents < 2_500 || reserveCents > 10_000_000 ? 'Enter $25 to $100,000.' : undefined,
    cap: capCents === null || capCents < 1 || capCents > 1_000_000 ? 'Enter a maximum total of $0.01 to $10,000.'
      : amountValid && capCents < amountCents ? 'The total must cover at least one transfer.' : undefined,
    startOn: startValid ? undefined : 'Choose a first date in the next 90 days.',
    endOn: !isCashFlowDate(endOn) ? 'Enter an end date.'
      : startValid && (endOn < endMin || endOn > endLimit) ? 'Choose an end date within one year of the first transfer.' : undefined,
  };
  return {
    minStart, maxStart, endMin, endLimit, errors, choices, hasAmbiguousNames, source,
    input: Object.values(errors).some(Boolean) || amountCents === null || reserveCents === null || capCents === null
      ? null : { sourceId, amountCents, reserveCents, capCents, cadence, startOn, endOn },
  };
}

export function SavingsScheduleEditor({ setup, draft, setDraft, attempted, busy, disabled, submit }: {
  setup: AutomatedSavingsSetup;
  draft: SavingsScheduleDraft;
  setDraft: (draft: SavingsScheduleDraft) => void;
  attempted: boolean;
  busy: boolean;
  disabled: boolean;
  submit: () => void;
}) {
  const { colors } = useTheme();
  const { width, fontScale } = useWindowDimensions();
  const compact = Math.min(width, 576) / Math.max(1, fontScale) < 460;
  const { errors, input, minStart, maxStart, endMin, endLimit, choices, hasAmbiguousNames, source } = getSavingsSchedule(draft, setup);
  const update = (patch: Partial<SavingsScheduleDraft>) => setDraft({ ...draft, ...patch });
  const editable = !disabled && !busy;

  return (
    <>
      <Text className={TRANSFER_DETAIL}>{SAVINGS_TRANSFER_PROGRAM[setup.provider]} uses test funds and reports outcomes in this goal’s transfer history.</Text>
      <View className="gap-2">
        <Text className={TRANSFER_HEADING}>From checking</Text>
        {hasAmbiguousNames ? <Text className={TRANSFER_DETAIL} accessibilityLiveRegion="polite">
          Some verified checking accounts have the same name. To use one for this schedule, give it a distinct name in Accounts, then reopen this setup.
        </Text> : null}
        {choices.length ? <View accessibilityRole="radiogroup" accessibilityLabel="Checking account" className="gap-1.5"
          {...(Platform.OS === 'web' ? { onKeyDown: moveInlineRadio } : {})}>
          {choices.map(({ id, name }, index) => {
            const selected = draft.sourceId === id;
            return (
              <Pressable key={id} accessibilityRole="radio" accessibilityState={{ checked: selected, disabled: !editable }} aria-checked={selected}
                tabIndex={Platform.OS === 'web' ? (editable && (selected || (!source && index === 0)) ? 0 : -1) : undefined}
                disabled={!editable} onPress={() => update({ sourceId: id })}
                className={`${fieldButton} ${optionSurface(selected)} flex-row items-center gap-2`}>
                <DecorativeIcon name={selected ? 'radio-button-on' : 'radio-button-off'} size={18} color={selected ? colors.accent : colors.textMuted} />
                <Text className={`${TRANSFER_DETAIL} flex-1`}>{name}</Text>
              </Pressable>
            );
          })}
        </View> : null}
        {attempted && errors.sourceId ? <Text role="alert" className="text-sm text-negative">{errors.sourceId}</Text> : null}
      </View>
      <View className="flex-row items-center gap-2 rounded-xl bg-mint-50 px-3 py-2.5 dark:bg-mint-950">
        <DecorativeIcon name="arrow-down-outline" size={18} color={colors.accent} />
        <View className="min-w-0 flex-1">
          <Text className={TRANSFER_DETAIL}>To linked savings</Text>
          <Text className={TRANSFER_HEADING}>{setup.destination}</Text>
        </View>
      </View>
      <View className={compact ? 'gap-3' : 'flex-row flex-wrap gap-3'}>
        <MoneyField label="Amount per transfer" value={draft.amount} onChange={(amount) => update({ amount })}
          editable={editable} error={attempted ? errors.amount : undefined} />
        <MoneyField label="Maximum total" value={draft.cap} onChange={(cap) => update({ cap })}
          editable={editable} error={attempted ? errors.cap : undefined} />
      </View>
      <Text className={TRANSFER_DETAIL}>The maximum total applies to this schedule. Authorized attempts count toward it even if they fail or return.</Text>
      <View className="gap-1.5">
        <MoneyField label="Minimum to keep in checking" value={draft.reserve} onChange={(reserve) => update({ reserve })}
          editable={editable} error={attempted ? errors.reserve : undefined} />
        <Text className={TRANSFER_DETAIL}>A transfer is skipped if the verified available balance would fall below this amount.</Text>
      </View>
      <View className="gap-1.5">
        <Text className={TRANSFER_HEADING}>Frequency</Text>
        <View accessibilityRole="radiogroup" accessibilityLabel="Transfer frequency" className="flex-row flex-wrap gap-2"
          {...(Platform.OS === 'web' ? { onKeyDown: moveInlineRadio } : {})}>
          {(Object.entries(FREQUENCY) as [SavingsContributionCadence, string][]).map(([value, label]) => (
            <Pressable key={value} accessibilityRole="radio" accessibilityState={{ checked: draft.cadence === value, disabled: !editable }}
              aria-checked={draft.cadence === value} tabIndex={Platform.OS === 'web' ? (editable && draft.cadence === value ? 0 : -1) : undefined}
              disabled={!editable} onPress={() => update({ cadence: value })}
              className={`${fieldButton} ${optionSurface(draft.cadence === value)} max-w-full justify-center`}>
              <Text className={TRANSFER_DETAIL}>{label}</Text>
            </Pressable>
          ))}
        </View>
        {draft.cadence === 'monthly' ? <Text className={TRANSFER_DETAIL}>Transfers use the day of the month you choose for the first date. Shorter months use their last day.</Text> : null}
      </View>
      <View className={compact ? 'gap-3' : 'flex-row flex-wrap gap-3'}>
        <View className={compact ? 'min-w-0' : 'min-w-0 basis-[220px] grow shrink'}>
          <DateInput label="First transfer" value={draft.startOn} onChange={(startOn) => update({ startOn })}
            today={setup.today} min={minStart} max={maxStart} editable={editable} error={attempted ? errors.startOn : undefined} />
        </View>
        <View className={compact ? 'min-w-0' : 'min-w-0 basis-[220px] grow shrink'}>
          <DateInput label="End date" value={draft.endOn} onChange={(endOn) => update({ endOn })}
            today={setup.today} min={endMin} max={endLimit}
            editable={editable} error={attempted ? errors.endOn : undefined} />
        </View>
      </View>
      {attempted && !input ? <Text accessibilityRole="alert" className="text-sm text-negative">
        Check the highlighted fields to continue.
      </Text> : null}
      <Button label="Review schedule" className="self-start" onPress={submit} loading={busy} disabled={disabled || !choices.length} />
    </>
  );
}

export function SavingsScheduleReview({ review, consent, setConsent, busy, disabled, expired, confirm, back }: {
  review: AutomatedSavingsReview;
  consent: boolean;
  setConsent: (checked: boolean) => void;
  busy: boolean;
  disabled: boolean;
  expired: boolean;
  confirm: () => void;
  back: () => void;
}) {
  const { colors } = useTheme();
  const mode = SAVINGS_TRANSFER_PROGRAM[review.provider];

  return (
    <>
      <View className="gap-1 rounded-2xl bg-mint-50 p-4 dark:bg-mint-950">
        <Text className="text-sm font-semibold text-mint-800 dark:text-mint-200">{mode}</Text>
        <Text className="text-2xl font-semibold tracking-tight tabular-nums text-ink-900 dark:text-ink-50">
          {formatMoney(review.amountCents)}
        </Text>
        <Text className={TRANSFER_DETAIL}>{FREQUENCY[review.cadence]} from {review.sourceName} to {review.destinationName}</Text>
      </View>
      <View className="gap-1.5">
        <Text accessibilityRole="header" aria-level={3} className={TRANSFER_HEADING}>First scheduled dates</Text>
        <Text className={TRANSFER_DETAIL}>Ends {formatFullDate(review.endOn)} · {review.timezone}</Text>
        {review.scheduledDates.map((date) => (
          <View key={date} className="flex-row flex-wrap items-center justify-between gap-x-3 border-b border-ink-100 py-1.5 dark:border-ink-800">
            <Text className={TRANSFER_DETAIL}>{formatFullDate(date)}</Text>
            <Text className="font-semibold tabular-nums text-ink-900 dark:text-ink-50">{formatMoney(review.amountCents)}</Text>
          </View>
        ))}
        <Text className={TRANSFER_DETAIL}>
          Up to {review.maxTransfers} {review.maxTransfers === 1 ? 'transfer' : 'transfers'} totaling {formatMoney(review.maxScheduledCents)} on this schedule.
          {' '}Your maximum total is {formatMoney(review.capCents)}.
        </Text>
      </View>
      <View className="gap-2 rounded-2xl bg-ink-50 p-4 dark:bg-ink-950">
        <Text accessibilityRole="header" aria-level={3} className={TRANSFER_HEADING}>Transfer terms</Text>
        <Text className={TRANSFER_DETAIL}>
          {mode} uses test funds. Settlement and returns appear in transfer history. Goal progress uses the linked account’s balance.
        </Text>
        <Text className={TRANSFER_DETAIL}>
          Each attempt requires a current available balance that leaves {formatMoney(review.reserveCents)} in checking.
          {' '}Other activity can change the balance before settlement. Skipped dates expire. Later dates stay scheduled within your end date and cap.
        </Text>
        {review.provider === 'dwolla-sandbox' ? <Text className={TRANSFER_DETAIL}>
          The debit and deposit process separately. Transfers may need review if either step is still being confirmed.
        </Text> : null}
        <Text className={TRANSFER_DETAIL}>
          Pause or revoke future transfers in this goal. An already authorized transfer may still finish.
        </Text>
      </View>
      <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: consent, disabled: busy || disabled || expired }}
        aria-checked={consent} disabled={busy || disabled || expired} onPress={() => setConsent(!consent)}
        className="min-h-11 flex-row items-center gap-2 rounded-xl border border-ink-200 px-3 py-2 focus-visible:ring-2 focus-visible:ring-mint-500 dark:border-ink-700">
        <DecorativeIcon name={consent ? 'checkbox' : 'square-outline'} size={21} color={consent ? colors.accent : colors.textMuted} />
        <Text className={`${TRANSFER_DETAIL} flex-1 font-medium`}>I authorize this recurring test transfer under the terms above.</Text>
      </Pressable>
      <Text accessibilityLiveRegion="polite" className={TRANSFER_DETAIL}>
        {expired ? 'This review expired. Review your schedule again to authorize it.' : 'This review expires after 10 minutes.'}
      </Text>
      <View className="flex-row flex-wrap gap-2">
        {expired ? <Button label="Back to schedule" disabled={busy} onPress={back} /> : (
          <>
            <Button label="Authorize schedule" loading={busy} disabled={disabled || !consent} onPress={confirm} />
            <Button label="Edit schedule" variant="secondary" disabled={busy} onPress={back} />
          </>
        )}
      </View>
    </>
  );
}
