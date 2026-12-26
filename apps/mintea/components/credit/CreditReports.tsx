import { useRef, useState, type RefObject } from 'react';
import { Pressable, Text, View, type TextInput } from 'react-native';
import {
  creditBureaus, creditReportSite, creditResources, creditReviewDateIssue, formatFullDate,
  type CreditBureau, type CreditJournal, type CreditReviewChange,
} from '@mintea/core';
import { useTheme } from '../../lib/theme';
import { BudgetDialog } from '../budget/BudgetDialog';
import { DateInput } from '../DateInput';
import { DialogFocusReturn } from '../DialogFocusReturn';
import { Button, Card, DecorativeIcon } from '../ui';
import { CreditCheckInCalendar } from './CreditCheckInCalendar';
import { CreditRefreshNotice, detail, emphasis, OfficialLink, ring, Section, type CreditRefresh } from './CreditParts';
import type { CreditManualDraft } from './creditDraft';

type ReviewDraft = { bureau: CreditBureau; original: string | null; date: string | null; revision: number; usesToday?: true | undefined };
type ReviewDialog =
  | { step: 'edit' | 'confirm'; draft: ReviewDraft; refreshed?: boolean }
  | { step: 'check'; draft: ReviewDraft; message: string }
  | { step: 'matched'; draft: ReviewDraft };

function savedDateText(date: string | null) {
  return date ? 'Saved review date: ' + formatFullDate(date) + '.' : 'No review date is saved.';
}

export function CreditReports({ journal, commit, checkLatest, busy, navigation, heading, refreshNeeded, restored, rememberDraft }: {
  navigation: { expanded: CreditBureau | null };
  journal: CreditJournal | null; commit: (change: CreditReviewChange, usesToday?: true) => Promise<void>;
  checkLatest: () => Promise<CreditJournal | null>; busy: boolean;
  heading?: RefObject<Text | null>; refreshNeeded: CreditRefresh | null;
  restored?: Extract<CreditManualDraft, { kind: 'review' }>;
  rememberDraft?: (draft: CreditManualDraft | null) => void;
}) {
  const resumed = restored && journal && (journal.reviewRevisions[restored.bureau] ?? 0) === restored.revision ? restored : null;
  const [expanded, setExpanded] = useState(navigation.expanded);
  const [dialog, setDialog] = useState<ReviewDialog | null>(resumed && journal ? { step: 'edit', draft: {
    bureau: resumed.bureau, date: resumed.date, revision: resumed.revision, original: journal.reviewed[resumed.bureau] ?? null,
    usesToday: resumed.usesToday,
  } } : null);
  const dateActions = useRef<Record<CreditBureau, RefObject<View | null>>>({
    Equifax: { current: null }, Experian: { current: null }, TransUnion: { current: null },
  });
  const reviewDate = useRef<TextInput>(null);
  const status = useRef<Text>(null);
  const working = useRef(false);
  const issue = dialog?.draft.date != null && journal ? creditReviewDateIssue(dialog.draft.date, journal.today) : null;

  function openEditor(bureau: CreditBureau, clear = false) {
    if (!journal || busy || refreshNeeded || working.current) return;
    rememberDraft?.(null);
    const original = journal.reviewed[bureau] ?? null;
    setDialog({ step: clear ? 'confirm' : 'edit', draft: {
      bureau, original, revision: journal.reviewRevisions[bureau] ?? 0,
      date: clear ? null : original ?? journal.today, usesToday: !clear && original === null ? true : undefined,
    } });
  }

  function selectDate(date: string, usesToday?: true) {
    if (dialog?.step !== 'edit') return;
    const { bureau, revision, original } = dialog.draft;
    if (date !== original) rememberDraft?.({ kind: 'review', bureau, revision, date, ...(usesToday ? { usesToday } : {}) });
    else rememberDraft?.(null);
    setDialog({ step: 'edit', draft: { ...dialog.draft, date, usesToday } });
  }

  async function apply() {
    if (dialog?.step !== 'confirm' || issue || busy || refreshNeeded || working.current) return;
    rememberDraft?.(null);
    const { draft } = dialog;
    working.current = true;
    try {
      await commit({ action: 'review', bureau: draft.bureau, date: draft.date, expectedRevision: draft.revision }, draft.usesToday);
      setDialog(null);
    } catch (error) {
      setDialog({ step: 'check', draft, message: error instanceof Error ? error.message : 'Check the latest saved date.' });
    } finally {
      working.current = false;
    }
  }

  async function check() {
    if (dialog?.step !== 'check' || busy || working.current) return;
    const { draft } = dialog;
    working.current = true;
    try {
      const latest = await checkLatest();
      if (!latest) return;
      const original = latest.reviewed[draft.bureau] ?? null;
      if (original === draft.date) {
        setDialog({ step: 'matched', draft });
      } else {
        setDialog({ step: 'confirm', refreshed: true, draft: {
          ...draft, original, revision: latest.reviewRevisions[draft.bureau] ?? 0,
          usesToday: draft.date === latest.today ? draft.usesToday : undefined,
        } });
      }
    } catch (error) {
      setDialog({ step: 'check', draft, message: error instanceof Error ? error.message : 'Couldn’t check the latest saved date.' });
    } finally {
      working.current = false;
    }
  }

  const { colors } = useTheme();
  return (
    <Card className="gap-4 p-4 sm:p-5">
      <View className="gap-1.5">
        <Section ref={heading}>Free U.S. reports</Section>
        <Text className={detail}>Check all three reports free each week at AnnualCreditReport.com. The reports show your credit history. Scores are separate.</Text>
      </View>
      <OfficialLink url={creditReportSite} primary label="Get free reports" name="Get free reports at AnnualCreditReport.com" />
      <Text className={detail}>Check names, accounts, late payments and inquiries. Keep identity details on the official site. Mintea only records a review date when you choose to.</Text>
      <View>
        <Text className={`${detail} mb-2`}>Expand a bureau for dispute, freeze and fraud alert links.</Text>
        {creditBureaus.map(bureau => {
          const links = creditResources[bureau];
          const open = expanded === bureau;
          const reviewed = journal?.reviewed[bureau];
          const reviewSummary = reviewed ? 'Reviewed ' + (reviewed === journal?.today ? 'today' : formatFullDate(reviewed)) : null;
          return (
            <View key={bureau} className="border-t border-ink-200 dark:border-ink-800">
              <View className="flex-row flex-wrap items-center gap-x-2 py-1">
                <Pressable accessibilityRole="button" accessibilityLabel={bureau + ' resources' + (reviewSummary ? ', ' + reviewSummary : '')}
                  accessibilityState={{ expanded: open }} aria-expanded={open}
                  onPress={() => { navigation.expanded = open ? null : bureau; setExpanded(navigation.expanded); }}
                  className={`min-h-12 min-w-0 flex-row grow basis-28 items-center gap-2 rounded-xl px-2 py-2 hover:bg-ink-50 dark:hover:bg-ink-800 ${ring}`}>
                  <View className="min-w-0 flex-1 gap-0.5">
                    <Text className={emphasis}>{bureau}</Text>
                    {reviewSummary ? <Text className="text-xs text-ink-600 dark:text-ink-300">{reviewSummary}</Text> : null}
                  </View>
                  <DecorativeIcon name={open ? 'chevron-up' : 'chevron-down'} size={17} color={colors.textMuted} />
                </Pressable>
                {journal ? <Button ref={dateActions.current[bureau]} variant="ghost" className="!px-2"
                  label={reviewed ? 'Edit review date' : 'Add review date'}
                  accessibilityLabel={(reviewed ? 'Edit ' : 'Add ') + bureau + ' review date'}
                  disabled={busy || !!refreshNeeded} onPress={() => openEditor(bureau)} /> : null}
              </View>
              {open ? (
                <View className="gap-2 pb-4">
                  <View className="flex-row flex-wrap gap-x-1">
                    <OfficialLink url={links.dispute} name={bureau + ' dispute process'} label="Dispute an error" />
                    <OfficialLink url={links.freeze} name={bureau + ' freeze options'} label="Freeze or unfreeze" />
                    <OfficialLink url={links.fraud} name={bureau + ' fraud alerts'} label="Fraud alert" />
                  </View>
                  {reviewed ? <Button variant="ghost" label="Clear review date" accessibilityLabel={'Clear ' + bureau + ' review date'}
                    disabled={busy || !!refreshNeeded} onPress={() => openEditor(bureau, true)} /> : null}
                </View>
              ) : null}
            </View>
          );
        })}
      </View>

      {journal && !dialog ? <CreditCheckInCalendar viewer={journal.userId} today={journal.today} paused={busy || !!refreshNeeded} /> : null}
      <View className="gap-1 rounded-2xl bg-ink-50 p-3.5 dark:bg-ink-800">
        <Text className={emphasis}>See something unfamiliar?</Text>
        <Text className={detail}>Contact the company and dispute errors with each bureau that lists them. A freeze is free and must be placed separately at each bureau.</Text>
        <OfficialLink url="https://www.identitytheft.gov/" label="Make an identity theft recovery plan" />
      </View>
      {dialog && journal ? (
        <>
          <DialogFocusReturn fallback={dateActions.current[dialog.draft.bureau]} section={heading} />
          <BudgetDialog title={dialog.step === 'edit' ? 'Review date' : dialog.step === 'confirm' ?
            (dialog.draft.date === null ? 'Confirm clear' : 'Confirm review date') : 'Latest review date'}
            subtitle={dialog.draft.bureau} busy={busy} close={() => {
              if (!working.current) { rememberDraft?.(null); setDialog(null); }
            }}
            focusKey={dialog.step} focusTarget={dialog.step === 'edit' ? reviewDate
              : dialog.step === 'check' || dialog.step === 'matched' ? status : undefined}
            footer={dialog.step === 'edit' ? (
              <Button label="Review date change" disabled={!!issue || busy || !dialog.draft.date || dialog.draft.date === dialog.draft.original}
                onPress={() => setDialog({ step: 'confirm', draft: dialog.draft })} />
            ) : dialog.step === 'confirm' ? (
              <View className="flex-row flex-wrap gap-1">
                <Button label={dialog.draft.date === null ? 'Clear date' : 'Save date'} loading={busy} disabled={!!issue || !!refreshNeeded}
                  variant={dialog.draft.date === null ? 'danger' : 'primary'} onPress={() => void apply()} />
                {dialog.draft.date !== null ? <Button label="Edit date" variant="ghost" disabled={busy}
                  onPress={() => setDialog({ step: 'edit', draft: dialog.draft })} /> : null}
              </View>
            ) : dialog.step === 'check' ? <Button label="Check latest" loading={busy} onPress={() => void check()} /> :
              <Button label="Done" onPress={() => setDialog(null)} />}>
            {dialog.step === 'edit' ? (
              <DateInput ref={reviewDate} label="Report review date" today={refreshNeeded ? undefined : journal.today} min="2000-01-01" max={journal.today}
                value={dialog.draft.date ?? ''} editable={!busy} error={dialog.draft.date ? issue ?? undefined : undefined}
                onChange={selectDate} onChooseToday={date => selectDate(date, true)} />
            ) : dialog.step === 'confirm' ? (
              <View className="gap-2">
                {dialog.refreshed ? <Text className={detail}>Review the current date before confirming again.</Text> : null}
                <Text className={detail}>{savedDateText(dialog.draft.original)}</Text>
                <Text className={emphasis}>{dialog.draft.date === null ? 'Clear this saved date?' :
                  'Save ' + formatFullDate(dialog.draft.date) + ' as your review date?'}</Text>
                {issue ? <Text accessibilityRole="alert" className={detail}>{issue}</Text> : null}
              </View>
            ) : (
              <Text ref={status} tabIndex={-1} accessibilityLiveRegion="polite" aria-live="polite" className={detail}>
                {dialog.step === 'check' ? dialog.message : savedDateText(dialog.draft.date)}
              </Text>
            )}
            {refreshNeeded && (dialog.step === 'edit' || dialog.step === 'confirm') ? <CreditRefreshNotice {...refreshNeeded} /> : null}
          </BudgetDialog>
        </>
      ) : null}
    </Card>
  );
}
