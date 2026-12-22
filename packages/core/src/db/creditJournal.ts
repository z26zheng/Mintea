import type { CreditBureau, CreditJournal, ScoreEntry, ScoreInput } from '../domain/creditJournal';
import { scoreIssue, validCreditJournal } from '../domain/creditJournal';
import type { MinteaClient } from './client';

export async function getCreditJournal(client: MinteaClient, viewer: string): Promise<CreditJournal> {
  const { data, error } = await client.rpc('read_credit_journal', { p_viewer: viewer });
  if (error || !validCreditJournal(data, viewer)) throw new Error('Reconnect and refresh to see your scores.');
  return data;
}

export type JournalChange =
  | { action: 'save'; input: ScoreInput; original: ScoreEntry | null }
  | { action: 'remove'; original: ScoreEntry }
  | { action: 'review'; bureau: CreditBureau; reviewed: boolean };

export async function changeCreditJournal(client: MinteaClient, journal: CreditJournal, change: JournalChange) {
  const p_viewer = journal.userId;
  if (change.action === 'save') {
    const { input, original } = change;
    const errorMessage = scoreIssue(input, journal.today);
    if (errorMessage) throw new Error(errorMessage);
    const { error } = await client.rpc('save_credit_entry', { p_viewer, p_bureau: input.bureau,
      p_model: input.model, p_score: input.score, p_as_of: input.asOf, p_id: original?.id ?? null,
      p_revision: original?.revision ?? null });
    if (error?.code === '54000') throw new Error('You have 600 scores. Export your history and remove an older score to add another.');
    if (error?.code === '23505') throw new Error('That score date is already in this history. Edit the existing entry or choose a different date.');
    if (error) throw new Error('Couldn’t confirm the save. Refresh your history before trying again.');
  } else if (change.action === 'remove') {
    const { error } = await client.rpc('remove_credit_entry', { p_viewer, p_id: change.original.id, p_revision: change.original.revision });
    if (error) throw new Error('Couldn’t confirm removal. Refresh your history to check.');
  } else {
    const { error } = await client.rpc('set_credit_review', { p_viewer, p_bureau: change.bureau,
      p_expected: journal.reviewed[change.bureau] ?? null, p_reviewed: change.reviewed });
    if (error) throw new Error('Couldn’t update the date. Refresh your report checklist and try again.');
  }
}
