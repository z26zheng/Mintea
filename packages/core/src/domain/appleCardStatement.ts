const statementHeaders = ['transaction date', 'clearing date', 'description', 'merchant', 'category', 'type', 'amount (usd)'];
const purchaserHeader = 'purchased by';
type TransactionKind = 'purchase' | 'refund' | 'payment';

const transactionKinds = new Map<string, TransactionKind>([
  ['sale', 'purchase'], ['sales', 'purchase'], ['purchase', 'purchase'], ['purchases', 'purchase'],
  ['return', 'refund'], ['returns', 'refund'], ['refund', 'refund'], ['refunds', 'refund'],
  ['credit', 'refund'], ['credits', 'refund'], ['payment', 'payment'], ['payments', 'payment'],
]);

function looksLikeAppleCardStatement(headings: readonly string[]) {
  const header = new Set(headings);
  // Without Purchased By these names also occur on ordinary bank exports.
  // Only recognize the complete, ordered USD layout in that case.
  if (!header.has(purchaserHeader)) {
    return headings.length === statementHeaders.length && statementHeaders.every((name, index) => headings[index] === name);
  }
  // Stop on a damaged export with purchaser evidence before generic mapping
  // can silently change the source's currency or charge convention.
  const matches = statementHeaders.filter((name) => header.has(name)).length;
  const clearingDate = header.has('clearing date');
  const transactionDate = header.has('transaction date');
  return (clearingDate && transactionDate && matches >= 4) ||
    (matches >= 5 && (clearingDate || (transactionDate && header.has('amount (usd)'))));
}

function statementDate(value: string) {
  const text = value.trim();
  const american = /^(\d{1,2})\/(\d{1,2})\/([1-9]\d{3})$/.exec(text);
  const iso = /^([1-9]\d{3})-(\d{2})-(\d{2})$/.exec(text);
  const year = Number(american?.[3] ?? iso?.[1]);
  const month = Number(american?.[1] ?? iso?.[2]);
  const day = Number(american?.[2] ?? iso?.[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return date.toISOString().slice(0, 10);
}

function statementCents(value: string) {
  const match = /^([+−-]?)\$?(\d+|[1-9]\d{0,2}(?:,\d{3})+)(?:\.(\d{1,2}))?$/.exec(value.trim());
  if (!match) return null;
  const [, sign, whole = '', fraction = ''] = match;
  const magnitude = Number(BigInt(whole.replaceAll(',', '')) * 100n + BigInt(fraction.padEnd(2, '0')));
  if (!Number.isSafeInteger(magnitude) || magnitude === 0) return null;
  return sign === '-' || sign === '−' ? -magnitude : magnitude;
}

function recordProblem(record: number, reason: string) {
  return new Error(`Apple Card transaction ${record} ${reason}.`);
}

/** Read a downloaded monthly CSV and normalize posted rows for statement review. */
export function parseAppleCardStatement(grid: readonly (readonly string[])[], limit: number) {
  const header = grid[0]?.map((cell) => cell.trim().toLowerCase().replace(/[ \t]+/g, ' ')) ?? [];
  if (!looksLikeAppleCardStatement(header)) return null;
  const length = statementHeaders.length;
  if ((header.length !== length && !(header.length === length + 1 && header[length] === purchaserHeader)) ||
      !statementHeaders.every((name, index) => header[index] === name)) {
    throw new Error('This Apple Card CSV has unexpected columns. Choose the original USD monthly statement export.');
  }
  if (!Number.isSafeInteger(limit) || limit < 0 || grid.length - 1 > limit) {
    throw new Error('This Apple Card CSV has too many transactions. Choose a shorter export.');
  }
  if (grid.length < 2) throw new Error('There are no transactions in this Apple Card CSV.');

  const rows = [['Date', 'Description', 'Amount', 'Currency']];
  const totals = {
    purchase: { count: 0, cents: 0 },
    refund: { count: 0, cents: 0 },
    payment: { count: 0, cents: 0 },
  };
  const paymentRows: number[] = [];
  const refundRows: number[] = [];
  const transactionDates: string[] = [];
  for (let index = 1; index < grid.length; index++) {
    const row = grid[index];
    if (!row || row.length !== header.length) throw recordProblem(index, 'does not match the statement columns');
    const [rawTransactionDate = '', clearingDate = '', rawDescription = '', , , rawType = '', rawAmount = ''] = row;
    const date = statementDate(clearingDate);
    const transactionDate = statementDate(rawTransactionDate);
    if (!date || !transactionDate) throw recordProblem(index, 'has an invalid transaction or clearing date');
    const description = rawDescription.trim();
    if (!description || /[\0\uFFFD]/.test(description)) throw recordProblem(index, 'has no usable description');

    const kind = transactionKinds.get(rawType.trim().toLowerCase());
    if (!kind) throw recordProblem(index, 'has an unsupported transaction type');
    const sourceCents = statementCents(rawAmount);
    if (sourceCents === null) throw recordProblem(index, 'has an invalid USD amount');
    if ((sourceCents > 0) !== (kind === 'purchase')) {
      throw recordProblem(index, 'has an amount sign that does not match its transaction type');
    }

    const magnitude = Math.abs(sourceCents);
    const total = totals[kind];
    total.count++;
    total.cents += magnitude;
    if (!Number.isSafeInteger(total.cents)) throw recordProblem(index, 'makes a statement total too large');

    if (kind === 'payment') paymentRows.push(index);
    if (kind === 'refund') refundRows.push(index);
    const sign = kind === 'purchase' ? '-' : '';
    const amount = `${sign}${Math.trunc(magnitude / 100)}.${String(magnitude % 100).padStart(2, '0')}`;
    rows.push([date, description, amount, 'USD']);
    transactionDates.push(transactionDate);
  }

  return {
    grid: rows,
    purchases: totals.purchase.count,
    refunds: totals.refund.count,
    payments: totals.payment.count,
    purchaseCents: totals.purchase.cents,
    refundCents: totals.refund.cents,
    paymentCents: totals.payment.cents,
    paymentRows,
    refundRows,
    transactionDates,
  };
}
