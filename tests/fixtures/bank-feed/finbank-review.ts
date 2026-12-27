import { readFinicitySandboxTransactions } from '../../../scripts/bank-feed/finicity-sandbox.ts';
import type { ObservedBankSource, ObservedPosting } from '../../../scripts/bank-feed/observed-activity.ts';

type ReadOptions = Parameters<typeof readFinicitySandboxTransactions>[0];
type Observation = Awaited<ReturnType<typeof readFinicitySandboxTransactions>>;
type Binding = { destinationId: string; destinationName: string; finbankSource?: ObservedBankSource };
type Choice = Readonly<Omit<ObservedPosting, 'id' | 'posted'> & { row: number }>;
type Store<T> = {
  open(): Promise<Binding>;
  stageFinBank(binding: Binding, observation: Observation, selected: readonly number[]): Promise<T>;
};

/** The injected transport and the selector belong to the disposable fixture. */
export async function stageFinBankFixtureReview<T>(store: Store<T>, destinationId: string, options: ReadOptions,
  choose: (review: { destinationId: string; destinationName: string; rows: readonly Choice[] }) => readonly number[]) {
  const request = { ...options };
  request.signal?.throwIfAborted();
  const binding = await store.open();
  const source = binding.finbankSource;
  if (binding.destinationId !== destinationId || source?.provider !== 'finicity' || source.environment !== 'sandbox' ||
      source.currency !== 'USD' || source.ownerId !== request.customerId || source.connectionId !== request.institutionLoginId ||
      source.accountId !== request.accountId || source.institutionId !== request.institutionId) {
    throw new Error('The requested FinBank source or destination does not match the fixture.');
  }

  const observation = await readFinicitySandboxTransactions(request);
  const rows = Object.freeze(observation.postings.map(({ date, transactionDate, amountCents, currency, description }, index) =>
    Object.freeze({ row: index + 1, date, transactionDate, amountCents, currency, description })));
  const selected = choose({ destinationId, destinationName: binding.destinationName, rows });
  request.signal?.throwIfAborted();
  if (!Array.isArray(selected) || selected.length < 1 || new Set(selected).size !== selected.length ||
      [...selected].some(row => !Number.isInteger(row) || row < 1 || row > rows.length)) {
    throw new Error('Choose specific observed FinBank rows.');
  }
  return store.stageFinBank(binding, observation, [...selected]);
}
