import { Link } from 'expo-router';
import { useEffectEvent, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Platform, Pressable, Text, TextInput, useWindowDimensions, View } from 'react-native';
import {
  creditBureaus, creditHistories, creditModels, creditScoreAgeDays, formatFullDate, recheckScoreChange, scoreIssue, type CreditBureau, type CreditJournal,
  type CreditModel, type ScoreChange, type ScoreEntry, type ScoreInput, type ScoreRecheck,
} from '@mintea/core';

import { useRememberRouteModal } from '../../lib/routeModal';
import { useInlineFocus } from '../../lib/useInlineFocus';
import { BudgetDialog } from '../budget/BudgetDialog';
import { DateInput } from '../DateInput';
import { DialogFocusReturn } from '../DialogFocusReturn';
import { Button, Card, DecorativeIcon, Field } from '../ui';
import { CreditOptions, CreditRefreshNotice, detail, emphasis, ReportIllustration, ring, ScoreLine, Section, type CreditRefresh } from './CreditParts';
import type { CreditManualDraft, ScoreFields } from './creditDraft';

type Dialog = { action: 'edit'; original: ScoreEntry | null; fields?: ScoreFields } | { action: 'remove'; original: ScoreEntry }
  | { action: 'export' } | { action: 'compare'; reader: string; historyKey: string };
type ScoreRecovery = ScoreRecheck
  | { kind: 'check'; change: ScoreChange; error: string }
  | { kind: 'duplicate'; entry: ScoreEntry; input: ScoreInput; refreshed?: boolean }
  | { kind: 'ready'; focusDraft: true };
type History = ReturnType<typeof creditHistories>[number];
const bureauChoices = creditBureaus.map(id => ({ id, name: id }));
const modelChoices = (Object.keys(creditModels) as CreditModel[]).map(id => ({ id, name: creditModels[id] }));

function ScoreForm({ journal, original, initial, change, save, busy, close, recovery, recoveryText, recoveryKind, focusKey, focusDraft, blocked, finished, today }: {
  journal: CreditJournal; original: ScoreEntry | null;
  initial?: ScoreFields; change: (fields: ScoreFields) => void;
  save: (value: ScoreInput) => void; busy: boolean; close: () => void;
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
    current.current = next;
    setFields(next);
    if (!recoveryKind || reviewedRecovery) change(next);
  }
  const submit = () => {
    if (busy || blocked) return;
    if (!bureau || !model) { setIssue('Choose the bureau and model printed with your score.'); return; }
    if (!date.trim()) { setIssue('Enter the date shown with the score. Choose Today only if the score is dated today.'); return; }
    const input = { bureau, model, asOf: date, score: /^\d{3}$/.test(score) ? Number(score) : NaN };
    const invalid = scoreIssue(input, journal.today);
    if (invalid) { setIssue(invalid); return; }
    setIssue('');
    save(input);
  };
  return (
    <BudgetDialog title={comparing ? 'Review saved score' : original ? 'Edit score' : 'Add a score'} close={close} busy={busy}
      focusKey={focusKey} focusTarget={!recoveryKind || focusDraft ? value : recoveryText}>
      {!comparing ? <>
        <Text className={detail}>Copy a score you already have from a lender or bureau. Use the model and date shown with it. Only you can see this history.</Text>
        <Field label="Credit score" ref={value} value={score} onChangeText={(score) => edit({ score })} editable={!readOnly} inputMode="numeric"
          placeholder="300–850" maxLength={4} autoComplete="off" keyboardType="number-pad" />
        <CreditOptions label="Credit bureau" options={bureauChoices} current={bureau} disabled={readOnly} change={(bureau) => edit({ bureau })} />
        <CreditOptions label="Scoring model" options={modelChoices} current={model} disabled={readOnly} change={(model) => edit({ model })} />
        <Text className={detail}>If the model is missing, check with the source before adding the score.</Text>
        <DateInput label="Score date" today={today} min="2000-01-01" max={journal.today}
          value={date} onChange={(date) => edit({ date })} editable={!readOnly} />
        {issue ? <Text accessibilityRole="alert" className="text-sm text-negative dark:text-red-300">{issue}</Text> : null}
      </> : null}
      {recovery}
      {!comparing && !finished ? <Button label={original ? 'Save changes' : 'Save score'} onPress={submit}
        loading={busy && recoveryKind !== 'check'} disabled={blocked || busy} /> : null}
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

const comparisonPageSize = 8;

function ScoreComparison({ history, refreshNeeded, close }: { history: History; refreshNeeded: CreditRefresh | null; close: () => void }) {
  const [page, setPage] = useState(0);
  const [step, setStep] = useState<{ kind: 'choose' | 'unavailable' } | { kind: 'result'; earlierId: string }>({ kind: 'choose' });
  const focus = useRef<Text>(null);
  const latest = history.latest;
  const earlierRows = history.rows.slice(1);
  const earlier = step.kind === 'result' ? earlierRows.find(({ id }) => id === step.earlierId) : undefined;
  const unavailable = step.kind === 'unavailable' || (step.kind === 'result' && !earlier);
  const pages = Math.max(1, Math.ceil(earlierRows.length / comparisonPageSize));
  const pageIndex = Math.min(page, pages - 1);
  const start = pageIndex * comparisonPageSize;
  const latestLabel = `Latest saved score ${datedScore(latest)}`;
  let summary: string;
  if (earlier) {
    summary = `${scoreChangeLabel(latest.score - earlier.score)}\nEarlier saved score ${datedScore(earlier)}\n${latestLabel}`;
  } else if (unavailable) {
    summary = `That score is no longer an earlier entry in this history.\n${latestLabel}`;
  } else if (earlierRows.length) {
    summary = `Choose an earlier score.\n${latestLabel}${pages > 1 ? `\nPage ${pageIndex + 1} of ${pages}` : ''}`;
  } else {
    summary = `Add another score from this bureau and model to compare.\n${latestLabel}`;
  }

  useLayoutEffect(() => {
    if (step.kind === 'result' && !earlier) setStep({ kind: 'unavailable' });
    if (page !== pageIndex) setPage(pageIndex);
  }, [step, earlier, page, pageIndex]);

  return (
    <BudgetDialog title="Compare saved scores" subtitle={`${latest.bureau} · ${creditModels[latest.model]}`} close={close}
      focusKey={earlier ? 'result' : unavailable ? 'unavailable' : `choose:${pageIndex}`} focusTarget={focus}
      footer={<Button label="Done" variant="ghost" onPress={close} />}>
      {refreshNeeded ? <Text className={detail}>Showing your last checked scores.</Text> : null}
      <Text ref={focus} tabIndex={-1} accessibilityLiveRegion="polite" aria-live="polite" aria-atomic={true}
        className={`rounded-sm text-base leading-6 text-ink-900 dark:text-ink-50 ${ring}`}>{summary}</Text>
      {step.kind === 'choose' && earlierRows.length > 0 ? (
        <View className="gap-2">
          {earlierRows.slice(start, start + comparisonPageSize).map((row) => (
            <Button key={row.id} label={datedScore(row)} accessibilityLabel={`Compare with ${datedScore(row)}`} variant="secondary"
              onPress={() => setStep({ kind: 'result', earlierId: row.id })} />
          ))}
          {pages > 1 ? (
            <View className="flex-row flex-wrap items-center justify-between gap-2">
              <Button label="Newer scores" variant="ghost" disabled={pageIndex === 0} onPress={() => setPage(pageIndex - 1)} />
              <Button label="Older scores" variant="ghost" disabled={pageIndex + 1 === pages} onPress={() => setPage(pageIndex + 1)} />
            </View>
          ) : null}
        </View>
      ) : earlierRows.length > 0 ? (
        <Button label="Choose another score" variant="secondary" onPress={() => setStep({ kind: 'choose' })} />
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

function ScoreHero({ history, today, open, disabled }: { history: History | undefined; today: string; open: () => void; disabled: boolean }) {
  const { width, fontScale } = useWindowDimensions();
  const latest = history?.latest;
  const delta = history?.delta;
  const first = history?.rows[history.rows.length - 1];
  return (
    <View className="overflow-hidden rounded-[26px] bg-mint-950 p-5 sm:p-6">
      <View className="flex-row items-center justify-between gap-2">
        <Text accessibilityRole="header" aria-level={2} className="min-w-0 shrink text-base font-semibold tracking-tight text-mint-50">
          {latest ? latest.bureau + ' · ' + creditModels[latest.model] : 'Score history'}
        </Text>
        <DecorativeIcon name="lock-closed-outline" size={18} color="#BAF7D7" />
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
            <Text className="text-3xl font-semibold tracking-tight text-white sm:text-4xl">Track your credit</Text>
            <Text className="max-w-sm text-sm leading-5 text-mint-100">Add a score from a statement and follow it over time. Mintea keeps a separate history for each bureau and model.</Text>
          </View>
          {width / Math.max(1, fontScale) >= 550 ? <ReportIllustration /> : null}
        </View>
      )}
      <View className="mt-4 flex-row flex-wrap items-center gap-x-3 gap-y-2">
        {Platform.OS !== 'web' ? <Text className="w-full text-sm leading-5 text-mint-100">
          Have the score, bureau, model and date ready. Switching apps clears unsaved score entries.
        </Text> : null}
        <Pressable accessibilityRole="button" accessibilityLabel="Add a score" accessibilityState={{ disabled }} onPress={open} disabled={disabled}
          className="min-h-[48px] max-w-full flex-row items-center justify-center gap-2 rounded-full bg-mint-200 px-5 py-2.5 hover:bg-mint-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white disabled:opacity-60">
          <DecorativeIcon name="add" color="#0C2E24" size={19} />
          <Text className="min-w-0 shrink text-sm font-semibold text-mint-950">Add a score</Text>
        </Pressable>
      </View>
    </View>
  );
}

export function CreditScores({ journal, busy, commit, download, checkLatest, navigation, refreshNeeded, restored, rememberDraft }: {
  navigation: { choice: string; limit: number }; refreshNeeded: CreditRefresh | null;
  journal: CreditJournal; busy: boolean; commit: (change: ScoreChange) => Promise<void>; download: () => Promise<void>;
  checkLatest: () => Promise<CreditJournal | null>;
  restored?: Extract<CreditManualDraft, { kind: 'score' }>;
  rememberDraft?: (draft: CreditManualDraft | null) => void;
}) {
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
  const [recovery, setRecovery] = useState<ScoreRecovery | null>(null);
  const heading = useRef<Text>(null);
  const compareTrigger = useRef<View>(null);
  const recoveryText = useRef<Text>(null);
  const working = useRef(false);
  const duplicateMatches = recovery?.kind === 'duplicate' && recovery.entry.score === recovery.input.score;
  const recoveryFocusKey = recovery?.kind === 'duplicate'
    ? `duplicate:${recovery.entry.id}:${recovery.entry.revision}` : recovery?.kind;
  const finished = recovery?.kind === 'matches' || recovery?.kind === 'missing' || duplicateMatches;
  const blocked = finished || recovery?.kind === 'check' || recovery?.kind === 'changed' || recovery?.kind === 'duplicate';
  const actionsPaused = busy || !!refreshNeeded;
  const comparing = dialog?.action === 'compare';
  const comparisonHistory = comparing && dialog.reader === journal.userId && dialog.historyKey === history?.key ? history : undefined;
  const comparisonCurrent = !!comparisonHistory;
  useLayoutEffect(() => {
    if (comparing && !comparisonCurrent) setDialog(null);
  }, [comparing, comparisonCurrent]);
  const open = (value: Dialog | null) => { rememberDraft?.(null); setDialog(value); setError(''); setRecovery(null); };
  const close = () => { if (!busy) open(null); };
  const apply = async (change: ScoreChange | null) => {
    if (blocked || actionsPaused || working.current) return;
    if (change?.action === 'save') {
      const entry = otherScoreForDate(journal, change.input, change.original);
      if (entry) {
        setRecovery({ kind: 'duplicate', entry, input: change.input });
        return;
      }
    }
    rememberDraft?.(null);
    working.current = true;
    setError('');
    try {
      if (change) await commit(change);
      else await download();
      if (change?.action === 'save') {
        setChoice(change.input.bureau + '/' + change.input.model);
        setLimit(8);
      }
      open(null);
    } catch (problem) {
      const message = problem instanceof Error ? problem.message : 'Check your latest credit history.';
      if (change) setRecovery({ kind: 'check', change, error: message });
      else setError(message);
    } finally {
      working.current = false;
    }
  };

  async function check() {
    if (recovery?.kind !== 'check' || busy || working.current) return;
    const { change } = recovery;
    working.current = true;
    try {
      const latest = await checkLatest();
      if (!latest) return;
      const result = recheckScoreChange(latest, change);
      if (result.kind === 'occupied' && change.action === 'save') {
        const entry = otherScoreForDate(latest, change.input, change.original);
        if (entry) {
          setRecovery({ kind: 'duplicate', entry, input: change.input });
          return;
        }
      }
      setRecovery(result);
    } catch (problem) {
      setRecovery({ kind: 'check', change, error: problem instanceof Error ? problem.message : 'Couldn’t check the latest credit history.' });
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
    if (dialog?.action !== 'edit' || recovery?.kind !== 'duplicate' || actionsPaused || working.current || duplicateMatches) return;
    const latest = otherScoreForDate(journal, recovery.input, dialog.original);
    if (!latest) {
      setRecovery({ kind: 'ready' });
      return;
    }
    if (latest.id !== recovery.entry.id || latest.revision !== recovery.entry.revision) {
      // Keep the draft and show the new details for a separate review.
      setRecovery({ ...recovery, entry: latest, refreshed: true });
      return;
    }
    setDialog({ ...dialog, original: latest });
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
      <ScoreHero history={history} today={journal.today} disabled={actionsPaused} open={() => open({ action: 'edit', original: null })} />
      {histories.length > 1 && history ? (
        <Card className="gap-3 p-4 sm:p-5">
          <Text className={detail}>Scores can differ by bureau or model, even on the same date. Point changes use scores from the same history.</Text>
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
            <Text accessibilityRole="header" aria-level={2} ref={heading} tabIndex={-1} className="text-lg font-semibold tracking-tight text-ink-900 dark:text-ink-50">Your scores</Text>
            <View className="min-w-0 max-w-full flex-row flex-wrap gap-1">
              {history.prior ? <Button ref={compareTrigger} label="Compare scores" variant="secondary" disabled={busy}
                onPress={() => setDialog({ action: 'compare', reader: journal.userId, historyKey: history.key })} /> : null}
              <Button label="Export" variant="ghost" accessibilityLabel="Export private credit history" disabled={actionsPaused} onPress={() => open({ action: 'export' })} />
            </View>
          </View>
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
      {dialog && !comparing ? <DialogFocusReturn fallback={heading} /> : null}
      {dialog?.action === 'edit' ? (
        <ScoreForm journal={journal} original={dialog.original} initial={dialog.fields} busy={busy} close={close} today={refreshNeeded ? undefined : journal.today}
          change={(fields) => rememberDraft?.({ kind: 'score', fields, original: dialog.original && {
            id: dialog.original.id, revision: dialog.original.revision,
          } })}
          recovery={recoveryNotice} recoveryText={recoveryText} recoveryKind={recovery?.kind} focusKey={recoveryFocusKey}
          focusDraft={recovery?.kind === 'ready' && 'focusDraft' in recovery} blocked={blocked || !!refreshNeeded} finished={finished}
          save={input => void apply({ action: 'save', input, original: dialog.original })} />
      ) : dialog && dialog.action !== 'compare' ? (
        <BudgetDialog title={dialog.action === 'remove' ? finished ? 'Score removal status' : 'Remove this score?' : 'Export a private copy?'} close={close} busy={busy}
          focusKey={recovery?.kind} focusTarget={recovery ? recoveryText : undefined}>
          {!finished ? <Text className={detail}>{dialog.action === 'remove'
            ? `Remove ${scoreDetails(dialog.original)}. This permanently deletes the entry in Mintea.`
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
