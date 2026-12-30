import { Link } from 'expo-router';
import { useEffectEvent, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Platform, Pressable, Text, TextInput, useWindowDimensions, View } from 'react-native';
import {
  creditBureaus, creditHistories, creditModels, creditScoreAgeDays, formatFullDate, recheckScoreChange, scoreIssue, type CreditBureau, type CreditJournal,
  type CreditModel, type ScoreChange, type ScoreEntry, type ScoreInput, type ScoreRecheck,
} from '@mintea/core';

import { palette } from '../../lib/theme';
import { useAccountAccess } from '../../lib/accountAccessBoundary';
import { useRememberRouteModal } from '../../lib/routeModal';
import { useInlineFocus } from '../../lib/useInlineFocus';
import { BudgetDialog } from '../budget/BudgetDialog';
import { DateInput } from '../DateInput';
import { DialogFocusReturn } from '../DialogFocusReturn';
import { Button, Card, DecorativeIcon, Field } from '../ui';
import { CreditOptions, CreditRefreshNotice, detail, emphasis, ReportIllustration, ring, ScoreLine, Section, type CreditRefresh } from './CreditParts';
import type { CreditManualDraft, ScoreFields } from './creditDraft';

type Dialog = { action: 'edit'; original: ScoreEntry | null; fields?: ScoreFields | undefined; opener?: RefObject<View | null> }
  | { action: 'remove'; original: ScoreEntry }
  | { action: 'export' } | { action: 'compare'; reader: string; historyKey: string; monitor?: object; revision?: number };
type ScoreRecovery = ScoreRecheck
  | { kind: 'check'; change: ScoreChange; error: string; usesToday?: true | undefined }
  | { kind: 'duplicate'; entry: ScoreEntry; input: ScoreInput; refreshed?: boolean }
  | { kind: 'ready'; focusDraft: true };
type History = ReturnType<typeof creditHistories>[number];
const bureauChoices = creditBureaus.map(id => ({ id, name: id }));
const modelChoices = [
  ...(Object.keys(creditModels) as CreditModel[]).map(id => ({
    id, name: id.startsWith('FICO_') ? creditModels[id] + ' (base)' : creditModels[id],
  })),
  { id: 'other' as const, name: 'Other or unknown' },
];
const modelInstructions = 'Match the exact model shown with your score. For FICO Bankcard, FICO Auto, FICO Score 10 T, or a range other than 300–850, choose Other or unknown.';
const verifyModel = 'Check the score details on your statement or on another device. If the exact model or range is missing, ask the provider that showed you the score.';

function ScoreForm({ journal, original, initial, change, save, busy, close, recovery, recoveryText, recoveryKind, focusKey, focusDraft, blocked, finished, today }: {
  journal: CreditJournal; original: ScoreEntry | null;
  initial?: ScoreFields; change: (fields: ScoreFields) => void;
  save: (value: ScoreInput, usesToday?: true) => void; busy: boolean; close: () => void;
  recovery: ReactNode; recoveryText: RefObject<Text | null>; recoveryKind: ScoreRecovery['kind'] | undefined;
  focusKey: string | undefined; focusDraft: boolean; blocked: boolean; finished: boolean; today?: string;
}) {
  const [fields, setFields] = useState<ScoreFields>(initial ?? {
    bureau: original?.bureau ?? null, model: original?.model ?? null, date: original?.asOf ?? '', score: original ? String(original.score) : '',
  });
  const current = useRef(fields);
  const { bureau, model, date, score } = fields;
  const value = useRef<TextInput>(null);
  const [issue, setIssue] = useState('');
  const otherModel = model === 'other';
  const comparing = recoveryKind === 'duplicate';
  const readOnly = busy || recoveryKind === 'check' || comparing || finished;
  const reviewedRecovery = recoveryKind === 'ready' || recoveryKind === 'occupied';
  const canRememberDraft = (reviewedRecovery && !blocked) || (comparing && !finished);
  const rememberRecoveredFields = useEffectEvent(() => change(current.current));
  useLayoutEffect(() => {
    // A failed write clears the saved draft. Keep the manual fields again
    // when a fresh history read allows comparison or editing.
    if (canRememberDraft && !busy) rememberRecoveredFields();
  }, [canRememberDraft, recoveryKind, busy]);

  function edit(update: Partial<ScoreFields>) {
    if (readOnly) return;
    const next = { ...current.current, ...update };
    if (!next.usesToday) delete next.usesToday;
    current.current = next;
    setFields(next);
    if (!recoveryKind || reviewedRecovery) change(next);
  }

  function chooseModel(selection: CreditModel | 'other') {
    if (readOnly) return;
    edit({ model: selection });
    setIssue('');
  }

  const submit = () => {
    if (busy || blocked) return;
    const { bureau, model, date, score, usesToday } = current.current;
    if (model === 'other') return;
    if (!bureau || !model) { setIssue('Choose the bureau and model printed with your score.'); return; }
    if (!date.trim()) { setIssue('Enter the date shown with the score. Choose Today only if the score is dated today.'); return; }
    const input = { bureau, model, asOf: date, score: /^\d{3}$/.test(score) ? Number(score) : NaN };
    const invalid = scoreIssue(input, journal.today);
    if (invalid) { setIssue(invalid); return; }
    setIssue('');
    save(input, usesToday);
  };
  return (
    <BudgetDialog title={comparing ? 'Review saved score' : original ? 'Edit score' : 'Add a score'} close={close} busy={busy}
      focusKey={focusKey} focusTarget={!recoveryKind || focusDraft ? value : recoveryText}>
      {!comparing ? <>
        <Text className={detail}>Copy a score you already have from a lender or bureau. Only you can see this history.</Text>
        <Field label="Credit score" ref={value} value={score} onChangeText={(score) => edit({ score })} editable={!readOnly} inputMode="numeric"
          placeholder="300–850" maxLength={4} autoComplete="off" keyboardType="number-pad" />
        <CreditOptions label="Credit bureau" options={bureauChoices} current={bureau} disabled={readOnly} change={(bureau) => edit({ bureau })} />
        <View>
          <CreditOptions label="Scoring model" options={modelChoices} current={model} disabled={readOnly}
            instructions={modelInstructions} change={chooseModel} />
          <Text accessibilityLiveRegion="polite" aria-live="polite" className={otherModel ? `mt-2 ${detail}` : undefined}>
            {otherModel ? verifyModel : ''}
          </Text>
        </View>
        <DateInput label="Score date" today={today} min="2000-01-01" max={journal.today}
          value={date} onChange={(date) => edit({ date, usesToday: undefined })}
          onChooseToday={(date) => edit({ date, usesToday: true })} editable={!readOnly} />
        {issue ? <Text accessibilityRole="alert" className="text-sm text-negative dark:text-red-300">{issue}</Text> : null}
      </> : null}
      {recovery}
      {!comparing && !finished ? <Button label={original ? 'Save changes' : 'Save score'} onPress={submit}
        loading={busy && recoveryKind !== 'check'} disabled={blocked || busy || otherModel} /> : null}
      <Button label={finished ? 'Done' : 'Cancel'} variant="ghost" onPress={close} disabled={busy} />
    </BudgetDialog>
  );
}

function scoreDetails(entry: ScoreEntry) {
  return `${entry.score} from ${entry.bureau} · ${creditModels[entry.model]} for ${formatFullDate(entry.asOf)}`;
}

function otherScoreForDate(journal: CreditJournal, input: ScoreInput, original: ScoreEntry | null) {
  return journal.entries.find(entry => entry.id !== original?.id && entry.bureau === input.bureau &&
    entry.model === input.model && entry.asOf === input.asOf);
}

function currentRecovery(journal: CreditJournal, saved: ScoreRecovery | null): ScoreRecovery | null {
  if (saved?.kind !== 'duplicate') return saved;
  const entry = otherScoreForDate(journal, saved.input, null);
  if (!entry) return { kind: 'ready', focusDraft: true };
  if (entry.id === saved.entry.id && entry.revision === saved.entry.revision && entry.score === saved.entry.score) return saved;
  return { ...saved, entry, refreshed: true };
}

function ScoreRecoveryNotice({ recovery, removing, textRef, busy, actionsPaused, check, review, editSaved, backToDraft }: {
  recovery: ScoreRecovery; removing: boolean; textRef: RefObject<Text | null>; busy: boolean; actionsPaused: boolean;
  check: () => void; review: (entry: ScoreEntry) => void; editSaved: () => void; backToDraft: () => void;
}) {
  const message = (() => {
    switch (recovery.kind) {
      case 'check': return recovery.error;
      case 'matches': return 'Your credit history already shows the score details you entered.';
      case 'missing': return removing ? 'The score you selected is no longer in your credit history.'
        : 'The score you were editing is no longer in your history. Your draft is still shown above.';
      case 'changed': return `Your history now shows ${scoreDetails(recovery.entry)}. Review this version before ${removing ? 'removing it' : 'saving your draft'}.`;
      case 'occupied': return 'A different score uses this bureau, model and date. Check the date and source on your statement.';
      case 'duplicate': {
        if (recovery.entry.score === recovery.input.score) return 'You already recorded this score for the selected bureau, model and date.';
        return recovery.refreshed ? 'The saved score changed. Review this version before editing.'
          : 'A score already exists for the selected bureau, model and date.';
      }
      case 'ready': return removing ? 'Review the current score before confirming removal.' : 'Review your draft before saving.';
    }
  })();
  return (
    <View className="gap-2 rounded-xl bg-ink-50 p-3 dark:bg-ink-800">
      <Text ref={textRef} tabIndex={-1} accessibilityLiveRegion="polite" aria-live="polite" className={detail}>{message}</Text>
      {recovery.kind === 'check' ? <Button label="Check latest" variant="secondary" loading={busy} onPress={check} /> : null}
      {recovery.kind === 'changed' ? <Button label={removing ? 'Review current score for removal' : 'Keep my score draft'} variant="secondary" disabled={busy}
        onPress={() => review(recovery.entry)} /> : null}
      {recovery.kind === 'duplicate' ? <>
        <Text className={detail}>{`${recovery.entry.bureau} · ${creditModels[recovery.entry.model]} · ${formatFullDate(recovery.entry.asOf)}`}</Text>
        <Text accessibilityLiveRegion="polite" aria-live="polite" className={emphasis}>{`Saved score ${recovery.entry.score}`}</Text>
        <Text className={detail}>{`Entered score ${recovery.input.score}`}</Text>
        {recovery.entry.score !== recovery.input.score ? <Button label="Edit saved score" variant="secondary"
          disabled={actionsPaused} onPress={editSaved} /> : null}
        <Button label="Back to draft" variant="ghost" disabled={busy} onPress={backToDraft} />
      </> : null}
    </View>
  );
}

function scoreDateLabel(asOf: string, today: string) {
  const date = formatFullDate(asOf);
  const age = creditScoreAgeDays(asOf, today);
  if (age === null) return date;
  if (age === 0) return `${date} · today`;
  return `${date} · ${age} ${age === 1 ? 'day' : 'days'} old`;
}

function datedScore(entry: ScoreEntry) {
  return `${entry.score} on ${formatFullDate(entry.asOf)}`;
}

function scoreChangeLabel(delta: number) {
  if (delta === 0) return 'No change';
  const points = Math.abs(delta);
  return `${delta > 0 ? 'Up' : 'Down'} ${points} ${points === 1 ? 'point' : 'points'}`;
}

type ScorePair = readonly [string, string];
type ComparisonStep = { kind: 'result'; pair: ScorePair }
  | { kind: 'choose'; pair: ScorePair; anchorId: string; page: number }
  | { kind: 'unavailable' };

function latestComparison(history: History): ComparisonStep {
  return history.prior ? { kind: 'result', pair: [history.prior.id, history.latest.id] } : { kind: 'unavailable' };
}

function ScoreComparison({ history, refreshNeeded, close }: { history: History; refreshNeeded: CreditRefresh | null; close: () => void }) {
  const [step, setStep] = useState(() => latestComparison(history));
  const { width, fontScale } = useWindowDimensions();
  const pageSize = width / Math.max(1, fontScale) <= 320 ? 6 : 8;
  const focus = useRef<Text>(null);
  const latest = history.latest;
  const first = step.kind === 'unavailable' ? undefined : history.rows.find(({ id }) => id === step.pair[0]);
  const second = step.kind === 'unavailable' ? undefined : history.rows.find(({ id }) => id === step.pair[1]);
  const [earlier, later] = first && second && first.asOf > second.asOf ? [second, first] : [first, second];
  const validPair = !!earlier && !!later && earlier.asOf !== later.asOf;
  const anchor = step.kind === 'choose' && validPair ? history.rows.find(({ id }) => id === step.anchorId) : undefined;
  const options = anchor ? history.rows.filter(({ id }) => id !== anchor.id) : [];
  const pages = Math.max(1, Math.ceil(options.length / pageSize));
  const page = step.kind === 'choose' ? Math.min(step.page, pages - 1) : 0;
  const needsRefresh = !!refreshNeeded;
  const result = !needsRefresh && !anchor && validPair ? {
    change: scoreChangeLabel(later.score - earlier.score),
    rows: [{ label: 'Earlier', entry: earlier }, { label: later.id === latest.id ? 'Latest' : 'Later', entry: later }],
  } : null;
  let summary: string;
  let focusKey: string;
  if (refreshNeeded) {
    summary = refreshNeeded.pending ? 'Checking saved scores…' : 'Check your latest scores before comparing dates.';
    focusKey = 'refresh';
  } else if (anchor) {
    summary = `Choose a date to compare with ${datedScore(anchor)}.${pages > 1 ? `\nPage ${page + 1} of ${pages}` : ''}`;
    focusKey = `choose:${anchor.id}:${page}`;
  } else if (result) {
    summary = [result.change, ...result.rows.map(({ label, entry }) => `${label} saved score ${datedScore(entry)}`)].join('\n');
    focusKey = `result:${result.rows.map(({ entry }) => entry.id).join(':')}`;
  } else {
    summary = history.prior ? 'Choose a new comparison of your saved scores.' : 'Add another score from this bureau and model to compare.';
    focusKey = 'unavailable';
  }

  useLayoutEffect(() => {
    if (step.kind !== 'unavailable' && (needsRefresh || !validPair)) setStep({ kind: 'unavailable' });
  }, [step.kind, needsRefresh, validPair]);

  function chooseDate(keep: ScoreEntry, replace: ScoreEntry) {
    const index = history.rows.filter(({ id }) => id !== keep.id).findIndex(({ id }) => id === replace.id);
    setStep({ kind: 'choose', pair: [keep.id, replace.id], anchorId: keep.id, page: Math.floor(index / pageSize) });
  }

  return (
    <BudgetDialog title="Compare saved scores" subtitle={`${latest.bureau} · ${creditModels[latest.model]}`} close={close}
      focusKey={focusKey} focusTarget={focus}
      footer={<Button label="Done" variant="ghost" onPress={close} />}>
      {result ? (
        <View className="gap-3">
          <Text ref={focus} tabIndex={-1} accessibilityRole="header" aria-level={3} accessibilityLabel={summary}
            accessibilityLiveRegion="polite" aria-live="polite" aria-atomic={true}
            className={`rounded-sm text-2xl font-semibold leading-8 tracking-tight text-ink-950 dark:text-ink-50 ${ring}`}>{result.change}</Text>
          <View aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
            className="rounded-2xl bg-ink-50 px-3 dark:bg-ink-800">
            {result.rows.map(({ label, entry }, index) => (
              <View key={entry.id} className={`flex-row flex-wrap items-center justify-between gap-x-3 gap-y-1 py-3 ${index ? 'border-t border-ink-200 dark:border-ink-700' : ''}`}>
                <View className="min-w-0 max-w-full grow basis-[152px]">
                  <Text className={emphasis}>{label}</Text>
                  <Text className={detail}>{formatFullDate(entry.asOf)}</Text>
                </View>
                <Text className="max-w-full text-2xl font-semibold leading-8 tracking-tight text-ink-950 tabular-nums dark:text-ink-50">{entry.score}</Text>
              </View>
            ))}
          </View>
        </View>
      ) : (
        <Text ref={focus} tabIndex={-1} accessibilityLiveRegion="polite" aria-live="polite" aria-atomic={true}
          className={`rounded-sm text-base leading-6 text-ink-900 dark:text-ink-50 ${ring}`}>{summary}</Text>
      )}
      {refreshNeeded ? (
        !refreshNeeded.pending ? <Button label="Check latest" variant="secondary" onPress={refreshNeeded.retry} /> : null
      ) : step.kind === 'choose' && anchor ? (
        <View className="gap-2">
          <Button label="Back to comparison" variant="ghost" onPress={() => setStep({ kind: 'result', pair: step.pair })} />
          {options.slice(page * pageSize, (page + 1) * pageSize).map((row) => (
            <Button key={row.id} label={datedScore(row)} accessibilityLabel={`Compare with ${datedScore(row)}`} variant="secondary"
              onPress={() => setStep({ kind: 'result', pair: [anchor.id, row.id] })} />
          ))}
          {pages > 1 ? (
            <View className="flex-row flex-wrap items-center justify-between gap-2">
              <Button label="Newer scores" variant="ghost" disabled={page === 0} onPress={() => setStep({ ...step, page: page - 1 })} />
              <Button label="Older scores" variant="ghost" disabled={page + 1 === pages} onPress={() => setStep({ ...step, page: page + 1 })} />
            </View>
          ) : null}
        </View>
      ) : validPair ? (
        history.rows.length > 2 ? <View className="gap-2">
          <Button label="Change earlier date" variant="secondary" onPress={() => chooseDate(later, earlier)} />
          <Button label="Change later date" variant="secondary" onPress={() => chooseDate(earlier, later)} />
        </View> : null
      ) : history.prior ? (
        <Button label="Compare latest scores" variant="secondary" onPress={() => setStep(latestComparison(history))} />
      ) : null}
    </BudgetDialog>
  );
}

const scoreHelp = { pathname: '/help', params: { topic: 'credit-score' } } as const;

export function CreditScoreHelp({ target }: { target: RefObject<View | null> }) {
  const remember = useRememberRouteModal();
  return (
    <Link href={scoreHelp} asChild>
      <Pressable ref={target} accessibilityRole="link" accessibilityLabel="How to find your score"
        onPress={event => remember(scoreHelp, event.currentTarget, () => target.current)}
        className={`min-h-[48px] min-w-0 max-w-full justify-center rounded-xl px-2 py-2 hover:bg-ink-100 dark:hover:bg-ink-800 ${ring}`}>
        <Text className="text-sm font-semibold leading-5 text-mint-800 underline dark:text-mint-300 web:[overflow-wrap:anywhere]">
          How to find your score
        </Text>
      </Pressable>
    </Link>
  );
}

function ScoreHero({ history, today, add, addOther, addRef, otherRef, disabled }: {
  history: History | undefined; today: string; add: () => void; addOther: () => void;
  addRef: RefObject<View | null>; otherRef: RefObject<View | null>; disabled: boolean;
}) {
  const { width, fontScale } = useWindowDimensions();
  const latest = history?.latest;
  const delta = history?.delta;
  const first = history?.rows[history.rows.length - 1];
  const source = latest ? `${latest.bureau} · ${creditModels[latest.model]}` : null;
  const addLabel = source ? 'Add another score' : 'Add a score';
  const action = 'min-h-[48px] min-w-[48px] max-w-full flex-row items-center justify-center gap-2 rounded-full px-5 py-2.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white disabled:opacity-60';
  return (
    <View className="overflow-hidden rounded-[26px] bg-mint-950 p-5 sm:p-6">
      <View className="flex-row items-center justify-between gap-2">
        <Text accessibilityRole="header" aria-level={2} className="min-w-0 shrink text-base font-display web:font-bold tracking-tight text-mint-50">
          {source ?? 'Score history'}
        </Text>
        <DecorativeIcon name="lock-closed-outline" size={18} color={palette.mint[200]} />
      </View>
      {latest && history ? (
        <View className="mt-4 gap-3">
          <View className="flex-row flex-wrap items-end gap-x-4 gap-y-2">
            <Text className="max-w-full text-[58px] font-semibold leading-[64px] tracking-[-2px] text-white tabular-nums">{latest.score}</Text>
            {history.prior && delta != null ? (
              <View className="mb-1 max-w-full shrink gap-1">
                <Text className="text-base font-semibold text-mint-100">{scoreChangeLabel(delta)}</Text>
                <Text className="text-xs text-mint-100">{`From ${datedScore(history.prior)}`}</Text>
              </View>
            ) : null}
          </View>
          <Text className="text-sm text-mint-100">{`Entered by you · Score dated ${scoreDateLabel(latest.asOf, today)}`}</Text>
          {history.prior && first ? (
            <View className="gap-1.5" accessible accessibilityRole="image"
              accessibilityLabel={`Trend across ${history.rows.length} scores, from ${first.score} on ${formatFullDate(first.asOf)} to ${latest.score} on ${formatFullDate(latest.asOf)}.`}>
              <ScoreLine key={history.key} rows={history.rows} />
              <View className="ml-9 flex-row flex-wrap justify-between gap-x-2">
                <Text className="text-xs text-mint-100">{formatFullDate(first.asOf)}</Text>
                <Text className="text-xs text-mint-100">{formatFullDate(latest.asOf)}</Text>
              </View>
            </View>
          ) : <Text className="text-sm leading-5 text-mint-100">Add another score from this bureau and model to see the change.</Text>}
        </View>
      ) : (
        <View className="mt-4 flex-row items-center gap-1">
          <View className="min-w-0 flex-1 gap-2">
            <Text className="text-3xl font-display web:font-bold tracking-tight text-white sm:text-4xl">Track your credit</Text>
            <Text className="max-w-sm text-sm leading-5 text-mint-100">Add a score from a statement and follow it over time. Mintea keeps a separate history for each bureau and model.</Text>
          </View>
          {width / Math.max(1, fontScale) >= 550 ? <ReportIllustration /> : null}
        </View>
      )}
      <View className="mt-4 flex-row flex-wrap items-center gap-x-3 gap-y-2">
        {Platform.OS !== 'web' ? <Text className="w-full text-sm leading-5 text-mint-100">
          Have the score, bureau, model and date ready. Switching apps clears unsaved score entries.
        </Text> : null}
        <Pressable ref={addRef} accessibilityRole="button" accessibilityLabel={source ? `${addLabel} for ${source}` : addLabel}
          accessibilityState={{ disabled }} onPress={add} disabled={disabled}
          className={`${action} bg-mint-200 hover:bg-mint-100`}>
          <DecorativeIcon name="add" color={palette.mint[950]} size={19} />
          <Text className="min-w-0 shrink text-sm font-display web:font-bold text-mint-950 web:[overflow-wrap:anywhere]">{addLabel}</Text>
        </Pressable>
        {source ? (
          <Pressable ref={otherRef} accessibilityRole="button" accessibilityLabel="Add for another bureau or model"
            accessibilityState={{ disabled }} onPress={addOther} disabled={disabled}
            className={`${action} border border-mint-700 hover:bg-mint-900`}>
            <Text className="min-w-0 shrink text-sm font-semibold text-mint-100 web:[overflow-wrap:anywhere]">Add for another bureau or model</Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

export function CreditScores({ journal, busy, commit, download, checkLatest, navigation, refreshNeeded, restored, rememberDraft }: {
  navigation: { choice: string; limit: number }; refreshNeeded: CreditRefresh | null;
  journal: CreditJournal; busy: boolean; commit: (change: ScoreChange, usesToday?: true) => Promise<void>; download: () => Promise<void>;
  checkLatest: () => Promise<CreditJournal | null>;
  restored?: Extract<CreditManualDraft, { kind: 'score' }>;
  rememberDraft?: (draft: CreditManualDraft | null) => void;
}) {
  const access = useAccountAccess();
  const comparisonAccess = access?.managed ? access : null;
  const histories = creditHistories(journal.entries);
  const [choice, select] = useState(navigation.choice);
  const pageFocus = useInlineFocus();
  const setChoice = (key: string) => {
    pageFocus.cancel();
    navigation.choice = key;
    select(key);
  };
  const history = histories.find(item => item.key === choice) ?? histories[0];
  const [limit, show] = useState(navigation.limit);
  const setLimit = (count: number) => { navigation.limit = count; show(count); };
  const restoredOriginal = restored?.original;
  const original = restoredOriginal ? journal.entries.find(({ id, revision }) =>
    id === restoredOriginal.id && revision === restoredOriginal.revision) : null;
  const [dialog, setDialog] = useState<Dialog | null>(restored && original !== undefined
    ? { action: 'edit', original, fields: restored.fields } : null);
  const [error, setError] = useState('');
  const [savedRecovery, setRecovery] = useState<ScoreRecovery | null>(null);
  const recovery = currentRecovery(journal, savedRecovery);
  const shownRecovery = useRef<ScoreRecovery | null>(null);
  useLayoutEffect(() => {
    // Never let a press queued against the previous comparison select a
    // replacement score or discard a draft that no longer matches.
    shownRecovery.current = recovery;
    if (savedRecovery !== recovery) setRecovery(recovery);
  }, [recovery, savedRecovery]);
  const heading = useRef<Text>(null);
  const addTrigger = useRef<View>(null);
  const otherSourceTrigger = useRef<View>(null);
  const compareTrigger = useRef<View>(null);
  const recoveryText = useRef<Text>(null);
  const working = useRef(false);
  const duplicateMatches = recovery?.kind === 'duplicate' && recovery.entry.score === recovery.input.score;
  const recoveryFocusKey = recovery?.kind === 'duplicate'
    ? `duplicate:${recovery.entry.id}:${recovery.entry.revision}` : recovery?.kind;
  const finished = recovery?.kind === 'matches' || recovery?.kind === 'missing' || duplicateMatches;
  const blocked = finished || recovery?.kind === 'check' || recovery?.kind === 'changed' || recovery?.kind === 'duplicate';
  const actionsPaused = busy || !!refreshNeeded;
  const comparisonAccessReady = !access || comparisonAccess?.status === 'ready';
  const canCompare = !actionsPaused && comparisonAccessReady;
  const comparing = dialog?.action === 'compare';
  const comparisonHistory = comparing && comparisonAccessReady && dialog.reader === journal.userId &&
    dialog.historyKey === history?.key && dialog.monitor === comparisonAccess?.monitor &&
    dialog.revision === comparisonAccess?.revision ? history : undefined;
  const comparisonCurrent = !!comparisonHistory;
  useLayoutEffect(() => {
    if (comparing && !comparisonCurrent) setDialog(null);
  }, [comparing, comparisonCurrent]);
  const open = (value: Dialog | null) => { rememberDraft?.(null); setDialog(value); setError(''); setRecovery(null); };
  const close = () => { if (!busy && shownRecovery.current === recovery) open(null); };
  function addScore(source?: Pick<ScoreInput, 'bureau' | 'model'>, opener = addTrigger) {
    if (actionsPaused || working.current) return;
    const fields = source ? { bureau: source.bureau, model: source.model, score: '', date: '' } : undefined;
    open({ action: 'edit', original: null, fields, opener });
  }

  function openComparison() {
    if (!history?.prior || !canCompare) return;
    const current = comparisonAccess?.monitor.getSnapshot();
    if (current && (current.status !== 'ready' || current.revision !== comparisonAccess?.revision)) return;
    setDialog({ action: 'compare', reader: journal.userId, historyKey: history.key,
      monitor: comparisonAccess?.monitor, revision: comparisonAccess?.revision });
  }

  const apply = async (change: ScoreChange | null, usesToday?: true) => {
    if (blocked || actionsPaused || working.current) return;
    if (change?.action === 'save' && !usesToday) {
      const entry = otherScoreForDate(journal, change.input, change.original);
      if (entry) {
        setRecovery(change.original ? { kind: 'occupied' } : { kind: 'duplicate', entry, input: change.input });
        return;
      }
    }
    rememberDraft?.(null);
    working.current = true;
    setError('');
    try {
      if (change) await commit(change, usesToday);
      else await download();
      if (change?.action === 'save') {
        setChoice(change.input.bureau + '/' + change.input.model);
        setLimit(8);
      }
      open(null);
    } catch (problem) {
      const message = problem instanceof Error ? problem.message : 'Check your latest credit history.';
      if (change) setRecovery({ kind: 'check', change, error: message, usesToday });
      else setError(message);
    } finally {
      working.current = false;
    }
  };

  async function check() {
    if (recovery?.kind !== 'check' || busy || working.current) return;
    const { change, usesToday } = recovery;
    working.current = true;
    try {
      const latest = await checkLatest();
      if (!latest) return;
      const result = recheckScoreChange(latest, change);
      if (result.kind === 'ready' && usesToday && change.action === 'save' && latest.today !== change.input.asOf) {
        setRecovery({ kind: 'ready', focusDraft: true });
        return;
      }
      if ((result.kind === 'occupied' || result.kind === 'matches') && change.action === 'save' && !change.original) {
        const entry = otherScoreForDate(latest, change.input, null);
        if (entry) {
          setRecovery({ kind: 'duplicate', entry, input: change.input });
          return;
        }
      }
      setRecovery(result);
    } catch (problem) {
      setRecovery({ kind: 'check', change, usesToday,
        error: problem instanceof Error ? problem.message : 'Couldn’t check the latest credit history.' });
    } finally {
      working.current = false;
    }
  }

  function review(entry: ScoreEntry) {
    if ((dialog?.action !== 'edit' && dialog?.action !== 'remove') || dialog.original?.id !== entry.id || recovery?.kind !== 'changed' || busy) return;
    setDialog({ ...dialog, original: entry });
    setRecovery({ kind: 'ready' });
  }

  function editSavedScore() {
    if (dialog?.action !== 'edit' || dialog.original || recovery?.kind !== 'duplicate' || shownRecovery.current !== recovery ||
      actionsPaused || working.current || duplicateMatches) return;
    setDialog({ ...dialog, original: recovery.entry });
    setRecovery({ kind: 'ready' });
  }

  const recoveryNotice = <>
    {recovery ? <ScoreRecoveryNotice recovery={recovery} removing={dialog?.action === 'remove'}
      textRef={recoveryText} busy={busy} actionsPaused={actionsPaused} check={() => void check()} review={review}
      editSaved={editSavedScore} backToDraft={() => setRecovery({ kind: 'ready', focusDraft: true })} /> : null}
    {refreshNeeded && recovery?.kind !== 'check' && !finished ? <CreditRefreshNotice {...refreshNeeded} /> : null}
  </>;
  return (
    <View className="gap-4">
      <ScoreHero history={history} today={journal.today} disabled={actionsPaused}
        addRef={addTrigger} otherRef={otherSourceTrigger}
        add={() => addScore(history?.latest)} addOther={() => addScore(undefined, otherSourceTrigger)} />
      {histories.length > 1 && history ? (
        <Card className="gap-3 p-4 sm:p-5">
          <CreditOptions label="Score history by bureau and model" current={history.key}
            options={histories.map(({ key, latest }) => ({
              id: key, name: latest.bureau + ' · ' + creditModels[latest.model],
              description: `Latest score ${latest.score} · ${scoreDateLabel(latest.asOf, journal.today)}`,
            }))}
            change={id => { setChoice(id); setLimit(8); }} />
        </Card>
      ) : null}
      {history ? (
        <Card className="gap-3 p-4 sm:p-5">
          <View className="flex-row flex-wrap items-center justify-between gap-2">
            <Text accessibilityRole="header" aria-level={2} ref={heading} tabIndex={-1} className="text-lg font-display web:font-bold tracking-tight text-ink-900 dark:text-ink-50">Your scores</Text>
            <View className="min-w-0 max-w-full flex-row flex-wrap gap-1">
              {history.prior ? <Button ref={compareTrigger} label="Compare scores" variant="secondary" disabled={!canCompare}
                onPress={openComparison} /> : null}
              <Button label="Export" variant="ghost" accessibilityLabel="Export private credit history" disabled={actionsPaused} onPress={() => open({ action: 'export' })} />
            </View>
          </View>
          <Text className={detail}>Scores with the same bureau and model share one history, even when they come from different lenders.</Text>
          {history.rows.slice(0, limit).map((row, index) => {
            const label = datedScore(row);
            const prior = history.rows[index + 1];
            const change = prior ? `${scoreChangeLabel(row.score - prior.score)} from ${datedScore(prior)}`
              : history.rows.length > 1 ? 'Earliest saved score' : null;
            return (
              <View key={row.id} className="min-h-16 flex-row flex-wrap items-center justify-between gap-x-3 gap-y-0.5 border-t border-ink-200 pt-2.5 dark:border-ink-800">
                <View className="min-w-0 max-w-full grow basis-40 gap-0.5">
                  <View className="flex-row flex-wrap items-center gap-x-3 gap-y-1">
                    <Text ref={pageFocus.target(row.id)} tabIndex={-1} accessibilityLabel={`Score ${label}${change ? `, ${change}` : ''}`}
                      className={`rounded-sm text-xl font-semibold text-ink-900 tabular-nums dark:text-ink-50 ${ring}`}>{row.score}</Text>
                    <Text className={detail}>{formatFullDate(row.asOf)}</Text>
                  </View>
                  {change ? <Text className={detail}>{change}</Text> : null}
                </View>
                <View className="flex-row flex-wrap gap-1">
                  {(['edit','remove'] as const).map(action => {
                    const title = action === 'edit' ? 'Edit' : 'Remove';
                    return <Pressable key={action} accessibilityRole="button" accessibilityLabel={title + ' score ' + label}
                      accessibilityState={{ disabled: actionsPaused }} disabled={actionsPaused} onPress={() => open({ action, original: row })}
                      className={`min-h-11 justify-center rounded-xl px-2 hover:bg-ink-50 dark:hover:bg-ink-800 disabled:opacity-60 ${ring}`}>
                      <Text className={emphasis}>{title}</Text>
                    </Pressable>;
                  })}
                </View>
              </View>
            );
          })}
          {history.rows.length > limit ? <Button variant="secondary" label="Show older scores" onPress={() => {
            pageFocus.request(history.rows[limit]!.id);
            setLimit(limit + 12);
          }} /> : null}
        </Card>
      ) : (
        <Card className="gap-2 p-4 sm:p-5">
          <Section ref={heading}>What to record</Section>
          <Text className={detail}>Check your bank or credit card statement. Look for the score, date, bureau and model together. Lenders may use a different score.</Text>
          <Text className={detail}>Logging a score here never requests your credit file. Your history stays private even in a shared household.</Text>
          {Object.keys(journal.reviewed).length ? <Button label="Export review dates" variant="secondary" disabled={actionsPaused} onPress={() => open({ action: 'export' })} /> : null}
        </Card>
      )}
      {comparisonHistory ? (
        <>
          <DialogFocusReturn fallback={compareTrigger} section={heading} />
          <ScoreComparison history={comparisonHistory} refreshNeeded={refreshNeeded} close={() => setDialog(null)} />
        </>
      ) : null}
      {dialog && !comparing ? <DialogFocusReturn fallback={dialog.action === 'edit' ? dialog.opener ?? heading : heading} section={heading} /> : null}
      {dialog?.action === 'edit' ? (
        <ScoreForm journal={journal} original={dialog.original} initial={dialog.fields} busy={busy} close={close} today={refreshNeeded ? undefined : journal.today}
          change={(fields) => rememberDraft?.({ kind: 'score', fields, original: dialog.original && {
            id: dialog.original.id, revision: dialog.original.revision,
          } })}
          recovery={recoveryNotice} recoveryText={recoveryText} recoveryKind={recovery?.kind} focusKey={recoveryFocusKey}
          focusDraft={recovery?.kind === 'ready' && 'focusDraft' in recovery} blocked={blocked || !!refreshNeeded} finished={finished}
          save={(input, usesToday) => void apply({ action: 'save', input, original: dialog.original }, usesToday)} />
      ) : dialog && dialog.action !== 'compare' ? (
        <BudgetDialog title={dialog.action === 'remove' ? finished ? 'Score removal status' : 'Remove this score?' : 'Export a private copy?'} close={close} busy={busy}
          focusKey={recovery?.kind} focusTarget={recovery ? recoveryText : undefined}>
          {!finished ? <Text className={detail}>{dialog.action === 'remove'
            ? `Remove ${scoreDetails(dialog.original)} from your Credit center. You can’t undo this. Copies you exported can remain where you saved or shared them.`
            : 'The JSON file includes all your manually entered scores and review dates. Anyone with the file can read it. Save it somewhere private.'}</Text> : null}
          {error ? <Text accessibilityRole="alert" className="text-sm text-negative dark:text-red-300">{error}</Text> : null}
          {recoveryNotice}
          {!finished ? <Button label={dialog.action === 'remove' ? 'Remove score' : 'Prepare private copy'}
            variant={dialog.action === 'remove' ? 'danger' : 'primary'} loading={busy && recovery?.kind !== 'check'} disabled={blocked || actionsPaused}
            onPress={() => void apply(dialog.action === 'remove' ? dialog : null)} /> : null}
          <Button variant="ghost" label={finished ? 'Done' : 'Cancel'} disabled={busy} onPress={close} />
        </BudgetDialog>
      ) : null}
    </View>
  );
}
