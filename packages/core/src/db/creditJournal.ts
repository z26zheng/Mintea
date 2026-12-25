import type { CreditJournal, CreditReviewChange, ScoreChange } from '../domain/creditJournal';
import { creditReviewDateIssue, scoreIssue, validCreditJournal } from '../domain/creditJournal';
import type { MinteaClient } from './client';

type RequestSignal = Parameters<ReturnType<MinteaClient['rpc']>['abortSignal']>[0];

export async function getCreditJournal(client: MinteaClient, viewer: string, signal?: RequestSignal): Promise<CreditJournal> {
  const request = client.rpc('read_credit_journal', { p_viewer: viewer });
  const { data, error } = await (signal ? request.abortSignal(signal) : request);
  if (error || !validCreditJournal(data, viewer)) throw new Error('Reconnect and refresh to see your scores.');
  return data;
}

export type JournalChange = ScoreChange | CreditReviewChange;

export async function changeCreditJournal(client: MinteaClient, journal: CreditJournal, change: JournalChange, signal?: RequestSignal) {
  const p_viewer = journal.userId;
  if (change.action === 'save') {
    const { input, original } = change;
    const errorMessage = scoreIssue(input, journal.today);
    if (errorMessage) throw new Error(errorMessage);
    const request = client.rpc('save_credit_entry', { p_viewer, p_bureau: input.bureau,
      p_model: input.model, p_score: input.score, p_as_of: input.asOf, p_id: original?.id ?? null,
      p_revision: original?.revision ?? null });
    const { error } = await (signal ? request.abortSignal(signal) : request);
    if (error?.code === '54000') throw new Error('You have 600 scores. Export your history and remove an older score to add another.');
    if (error?.code === '23505') throw new Error('That score date is already in this history. Edit the existing entry or choose a different date.');
    if (error) throw new Error('Couldn’t confirm the save. Check your latest history before trying again.');
  } else if (change.action === 'remove') {
    const request = client.rpc('remove_credit_entry', { p_viewer, p_id: change.original.id, p_revision: change.original.revision });
    const { error } = await (signal ? request.abortSignal(signal) : request);
    if (error) throw new Error('Couldn’t confirm removal. Check your latest history before trying again.');
  } else {
    const issue = change.date === null ? null : creditReviewDateIssue(change.date, journal.today);
    if (issue) throw new Error(issue);
    const request = client.rpc('set_credit_review_date', { p_viewer, p_bureau: change.bureau,
      p_reviewed_on: change.date, p_expected_revision: change.expectedRevision });
    const { error } = await (signal ? request.abortSignal(signal) : request);
    if (error) throw new Error('Couldn’t confirm the review date. Check the latest saved date.');
  }
}
