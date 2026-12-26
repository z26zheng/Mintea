import { readTellerPostedTransactions } from '../../../scripts/bank-feed/teller.ts';

type ReaderOptions = Parameters<typeof readTellerPostedTransactions>[0];
type Movement = { id: string; date: string; amountCents: number };
type EvidenceOptions = Pick<ReaderOptions, 'accountId' | 'institutionId' | 'enrollmentId' | 'firstDate' | 'throughDate' | 'reportingDay'> & {
  debit: Movement;
  credit: Movement;
  mockTransport: ReaderOptions['transport'];
};
type EvidenceResult =
  | { verified: true; positiveAmount: ReaderOptions['positiveAmount'] }
  | { verified: false; reason: 'invalid_evidence' | 'read_failed' | 'posting_mismatch' | 'direction_unverified' };

/** Compare independently known fictional movements against an injected mock Teller response. */
export async function verifyFictionalTellerEvidence(options: EvidenceOptions): Promise<EvidenceResult> {
  const { debit, credit, mockTransport, ...binding } = options;
  if (debit.id === credit.id || ![debit, credit].every(({ id, amountCents }) =>
    id && Number.isSafeInteger(amountCents) && amountCents > 0)) {
    return { verified: false, reason: 'invalid_evidence' };
  }

  try {
    // Using inflow here preserves the provider's sign for comparison. One row
    // per page requires a continuation before both movements can be observed.
    const { postings } = await readTellerPostedTransactions({
      ...binding, positiveAmount: 'inflow', pageSize: 1, transport: mockTransport,
    });
    const findAmount = ({ id, date }: Movement) => postings.find(posting => posting.id === id && posting.date === date)?.amountCents;
    const debitAmount = findAmount(debit);
    const creditAmount = findAmount(credit);
    if (debitAmount === undefined || creditAmount === undefined ||
        Math.abs(debitAmount) !== debit.amountCents || Math.abs(creditAmount) !== credit.amountCents) {
      return { verified: false, reason: 'posting_mismatch' };
    }
    if (debitAmount < 0 && creditAmount > 0) return { verified: true, positiveAmount: 'inflow' };
    if (debitAmount > 0 && creditAmount < 0) return { verified: true, positiveAmount: 'outflow' };
    return { verified: false, reason: 'direction_unverified' };
  } catch {
    // A mock response or its error can carry arbitrary diagnostic text.
    return { verified: false, reason: 'read_failed' };
  }
}
