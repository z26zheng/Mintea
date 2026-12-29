import type { ObservedBankActivity, ObservedBankSource, ObservedPosting } from '../../../scripts/bank-feed/observed-activity.ts';
import { previewBankFeedFixture } from './runner.ts';

type Store = Pick<Parameters<typeof previewBankFeedFixture>[0], 'open' | 'stage'>;
type FictionalFixtureEvidence = {
  source: ObservedBankSource;
  destinationId: string;
  transactionStart: string;
  transactionThrough: string;
  postingStart: string;
  postingThrough: string;
  previousCheckpoint: string | null;
  nextCheckpoint: string;
  expectedPostings: readonly ObservedPosting[];
};

const sourceFields = ['provider', 'environment', 'ownerId', 'connectionId', 'accountId', 'institutionId', 'currency'] as const;
const postingFields = ['id', 'transactionDate', 'date', 'amountCents', 'currency', 'description', 'posted'] as const;

/** The test supplies independent ground truth. An observed provider page cannot close a fixture window. */
export function replayObservedBankFixture(store: Store, observed: ObservedBankActivity, evidence: FictionalFixtureEvidence) {
  const { source, transactionStart, transactionThrough, postingStart, postingThrough, previousCheckpoint, nextCheckpoint, destinationId } = evidence;
  if (observed.coverage !== 'observed' || !sourceFields.every(field => observed.source[field] === source[field]) ||
      observed.transactionStart !== transactionStart || observed.transactionThrough !== transactionThrough) {
    throw new Error('The observation does not match the fictional source and transaction window.');
  }
  if (observed.pending || observed.shadows || observed.unsupported) {
    throw new Error('The observation contains unresolved fixture activity.');
  }
  const expected = new Map(evidence.expectedPostings.map(row => [row.id, row]));
  if (expected.size === 0 || expected.size !== evidence.expectedPostings.length || observed.postings.length !== expected.size) {
    throw new Error('The observation does not match the independently verified fixture postings.');
  }
  const postings = observed.postings.map(row => {
    const reference = expected.get(row.id);
    if (!reference || !postingFields.every(field => row[field] === reference[field])) {
      throw new Error('The observation does not match the independently verified fixture postings.');
    }
    expected.delete(row.id);
    const { id, date, amountCents, currency, description, posted } = row;
    return { id, date, amountCents, currency, description, posted };
  });
  const { accountId: externalAccountId, currency } = source;
  return previewBankFeedFixture({
    async open(signal) {
      const current = await store.open(signal);
      if (current.externalAccountId !== externalAccountId || current.currency !== currency ||
          current.destinationId !== destinationId || current.checkpoint !== previousCheckpoint) {
        throw new Error('The fictional feed destination or checkpoint changed.');
      }
      return current;
    },
    async page({ pageCursor }) {
      return { externalAccountId, currency, pageCursor, postings, complete: true, checkpoint: nextCheckpoint,
        startDate: postingStart, throughDate: postingThrough };
    },
    stage: store.stage,
  });
}
