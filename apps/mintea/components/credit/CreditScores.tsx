import { useRef, useState, type ReactNode } from 'react';
import { Pressable, Text, TextInput, useWindowDimensions, View } from 'react-native';
import {
  creditBureaus, creditHistories, creditModels, formatFullDate, scoreIssue, type CreditBureau, type CreditJournal,
  type CreditModel, type JournalChange, type ScoreEntry, type ScoreInput,
} from '@mintea/core';

import { BudgetDialog } from '../budget/BudgetDialog';
import { DateInput } from '../DateInput';
import { DialogFocusReturn } from '../DialogFocusReturn';
import { Button, Card, DecorativeIcon, Field } from '../ui';
import { CreditOptions, detail, emphasis, ReportIllustration, ring, ScoreLine, Section } from './CreditParts';

type Dialog = { action: 'edit'; original: ScoreEntry | null } | { action: 'remove'; original: ScoreEntry } | { action: 'export' };
type History = ReturnType<typeof creditHistories>[number];
const bureauChoices = creditBureaus.map(id => ({ id, name: id }));
const modelChoices = (Object.keys(creditModels) as CreditModel[]).map(id => ({ id, name: creditModels[id] }));

function ScoreForm({ journal, original, history, save, busy, close, error }: {
  journal: CreditJournal; original: ScoreEntry | null; history: History | undefined;
  save: (value: ScoreInput) => void; busy: boolean; close: () => void; error: string;
}) {
  const [bureau, setBureau] = useState<CreditBureau | null>(original?.bureau ?? history?.latest.bureau ?? null);
  const [model, setModel] = useState<CreditModel | null>(original?.model ?? history?.latest.model ?? null);
  const [date, setDate] = useState(original?.asOf ?? journal.today);
  const [score, setScore] = useState(original ? String(original.score) : '');
  const value = useRef<TextInput>(null);
  const [issue, setIssue] = useState('');
  const submit = () => {
    if (!bureau || !model) { setIssue('Choose the bureau and model printed with your score.'); return; }
    const input = { bureau, model, asOf: date, score: /^\d{3}$/.test(score) ? Number(score) : NaN };
    const invalid = scoreIssue(input, journal.today);
    if (invalid) { setIssue(invalid); return; }
    if (journal.entries.some(entry => entry.id !== original?.id && entry.bureau === bureau && entry.model === model && entry.asOf === date)) {
      setIssue('That date already has a score for this source. Edit the existing entry or choose a different date.');
      return;
    }
    setIssue('');
    save(input);
  };
  return (
    <BudgetDialog title={original ? 'Edit score' : 'Add a score'} close={close} busy={busy} focusTarget={value}>
      <Text className={detail}>Copy a score you already have from a lender or bureau. Use the model and date shown with it. Only you can see this history.</Text>
      <Field label="Credit score" ref={value} value={score} onChangeText={setScore} editable={!busy} inputMode="numeric"
        placeholder="300–850" maxLength={4} autoComplete="off" keyboardType="number-pad" />
      <CreditOptions label="Credit bureau" options={bureauChoices} current={bureau} disabled={busy} change={setBureau} />
      <CreditOptions label="Scoring model" options={modelChoices} current={model} disabled={busy} change={setModel} />
      <Text className={detail}>If the model is missing, check with the source before adding the score.</Text>
      <DateInput label="Score date" today={journal.today} min="2000-01-01" max={journal.today}
        value={date} onChange={setDate} editable={!busy} />
      {issue || error ? <Text accessibilityRole="alert" className="text-sm text-negative dark:text-red-300">{issue || error}</Text> : null}
      <Button label={original ? 'Save changes' : 'Save score'} onPress={submit} loading={busy} />
      <Button label="Cancel" variant="ghost" onPress={close} disabled={busy} />
    </BudgetDialog>
  );
}

function ScoreHero({ history, open }: { history: History | undefined; open: () => void }) {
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
                <Text className="text-base font-semibold text-mint-100">
                  {delta === 0 ? 'No change' : (delta > 0 ? 'Up ' : 'Down ') + Math.abs(delta) + (Math.abs(delta) === 1 ? ' point' : ' points')}
                </Text>
                <Text className="text-xs text-mint-100">Since {formatFullDate(history.prior.asOf)}</Text>
              </View>
            ) : null}
          </View>
          <Text className="text-sm text-mint-100">Entered by you · {formatFullDate(latest.asOf)}</Text>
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
      <Pressable accessibilityRole="button" onPress={open}
        className="mt-5 min-h-12 max-w-full flex-row items-center justify-center gap-2 self-start rounded-full bg-mint-200 px-5 py-2.5 hover:bg-mint-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white">
        <DecorativeIcon name="add" color="#0C2E24" size={19} />
        <Text className="min-w-0 shrink text-sm font-semibold text-mint-950">Add a score</Text>
      </Pressable>
    </View>
  );
}

export function CreditScores({ journal, busy, commit, download, navigation, children }: {
  navigation: { choice: string; limit: number }; children?: ReactNode;
  journal: CreditJournal; busy: boolean; commit: (change: JournalChange) => Promise<void>; download: () => Promise<void>;
}) {
  const histories = creditHistories(journal.entries);
  const [choice, select] = useState(navigation.choice);
  const setChoice = (key: string) => { navigation.choice = key; select(key); };
  const history = histories.find(item => item.key === choice) ?? histories[0];
  const [limit, show] = useState(navigation.limit);
  const setLimit = (count: number) => { navigation.limit = count; show(count); };
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [error, setError] = useState('');
  const heading = useRef<Text>(null);
  const open = (value: Dialog | null) => { setDialog(value); setError(''); };
  const close = () => { if (!busy) open(null); };
  const apply = async (change: JournalChange | null) => {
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
      setError(problem instanceof Error ? problem.message : 'Refresh Credit before trying again.');
    }
  };
  return (
    <View className="gap-4">
      <ScoreHero history={history} open={() => open({ action: 'edit', original: null })} />
      {children}
      {history ? (
        <Card className="gap-3 p-4 sm:p-5">
          <View className="flex-row flex-wrap items-center justify-between gap-2">
            <Text accessibilityRole="header" aria-level={2} ref={heading} tabIndex={-1} className="text-lg font-semibold tracking-tight text-ink-900 dark:text-ink-50">Your scores</Text>
            <Button label="Export" variant="ghost" accessibilityLabel="Export private credit history" onPress={() => open({ action: 'export' })} />
          </View>
          {histories.length > 1 ? <CreditOptions label="Compare the same source" current={history.key}
            options={histories.map(({ key, latest }) => ({ id: key, name: latest.bureau + ' · ' + creditModels[latest.model] }))}
            change={id => { setChoice(id); setLimit(8); }} /> : null}
          {history.rows.slice(0, limit).map(row => {
            const label = row.score + ' on ' + formatFullDate(row.asOf);
            return (
              <View key={row.id} className="min-h-16 flex-row flex-wrap items-center justify-between gap-x-3 gap-y-0.5 border-t border-ink-200 pt-2.5 dark:border-ink-800">
                <View className="min-w-0 max-w-full flex-row flex-wrap items-center gap-x-3 gap-y-1">
                  <Text className="text-xl font-semibold text-ink-900 tabular-nums dark:text-ink-50">{row.score}</Text>
                  <Text className={detail}>{formatFullDate(row.asOf)}</Text>
                </View>
                <View className="flex-row flex-wrap gap-1">
                  {(['edit','remove'] as const).map(action => {
                    const title = action === 'edit' ? 'Edit' : 'Remove';
                    return <Pressable key={action} accessibilityRole="button" accessibilityLabel={title + ' score ' + label}
                      onPress={() => open({ action, original: row })} className={`min-h-11 justify-center rounded-xl px-2 hover:bg-ink-50 dark:hover:bg-ink-800 ${ring}`}>
                      <Text className={emphasis}>{title}</Text>
                    </Pressable>;
                  })}
                </View>
              </View>
            );
          })}
          {history.rows.length > limit ? <Button variant="secondary" label="Show older scores" onPress={() => setLimit(limit + 12)} /> : null}
        </Card>
      ) : (
        <Card className="gap-2 p-4 sm:p-5">
          <Section>Where to find a score</Section>
          <Text className={detail}>Check your bank or credit card statement. Look for the score, date, bureau and model together. Lenders may use a different score.</Text>
          <Text className={detail}>Logging a score here never requests your credit file. Your history stays private even in a shared household.</Text>
          {Object.keys(journal.reviewed).length ? <Button label="Export review dates" variant="secondary" onPress={() => open({ action: 'export' })} /> : null}
        </Card>
      )}
      {dialog ? <DialogFocusReturn fallback={heading} /> : null}
      {dialog?.action === 'edit' ? (
        <ScoreForm journal={journal} original={dialog.original} history={history} busy={busy} close={close} error={error}
          save={input => void apply({ action: 'save', input, original: dialog.original })} />
      ) : dialog ? (
        <BudgetDialog title={dialog.action === 'remove' ? 'Remove this score?' : 'Export a private copy?'} close={close} busy={busy}>
          <Text className={detail}>{dialog.action === 'remove'
            ? `Remove ${dialog.original.score} from ${dialog.original.bureau} · ${creditModels[dialog.original.model]} for ${formatFullDate(dialog.original.asOf)}. This permanently deletes the entry in Mintea.`
            : 'The JSON file includes all your manually entered scores and review dates. Anyone with the file can read it. Save it somewhere private.'}</Text>
          {error ? <Text accessibilityRole="alert" className="text-sm text-negative dark:text-red-300">{error}</Text> : null}
          <Button label={dialog.action === 'remove' ? 'Remove score' : 'Prepare private copy'}
            variant={dialog.action === 'remove' ? 'danger' : 'primary'} loading={busy}
            onPress={() => void apply(dialog.action === 'remove' ? dialog : null)} />
          <Button variant="ghost" label="Cancel" disabled={busy} onPress={close} />
        </BudgetDialog>
      ) : null}
    </View>
  );
}
