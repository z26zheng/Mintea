type Checkpoint = string | null;
type PageCursor = string | null;
type Source = {
  revision: string;
  externalAccountId: string;
  currency: string;
  checkpoint: Checkpoint;
  destinationId: string;
  destinationName: string;
  calendar: string;
  reportingDay: string;
};
type Posting = { id: string; date: string; amountCents: number; currency: string; description: string; posted: true };
type Page = {
  externalAccountId: string;
  currency: string;
  pageCursor: PageCursor;
  postings: readonly Posting[];
} & ({ complete: false; nextPageCursor: string } | { complete: true; checkpoint: Checkpoint; startDate: string; throughDate: string });
type Batch = {
  source: Source;
  nextCheckpoint: string;
  startDate: string;
  throughDate: string;
  complete: true;
  postings: readonly Posting[];
};
type Preview = {
  reviewId: string;
  expiresAt: string;
  startDate: string;
  throughDate: string;
  destination: { id: string; name: string; currency: string };
  rows: (Omit<Posting, 'id' | 'posted'> & { status: 'new' | 'already-recorded' })[];
};
type FixtureFeed = {
  open(signal: AbortSignal): Promise<Source>;
  page(request: { checkpoint: Checkpoint; pageCursor: PageCursor; reportingDay: string }, signal: AbortSignal): Promise<Page>;
  stage(batch: Batch, signal: AbortSignal): Promise<Preview>;
};

const identifier = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;
const currencyCode = /^[A-Z]{3}$/;
const dateFormat = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
const maximumPages = 20;
const maximumWindowMs = 31 * 86_400_000;
const maximumPostings = 500;
const maximumResponseBytes = 1_048_576;
const encoder = new TextEncoder();

function validToken(value: unknown): value is string {
  return typeof value === 'string' && identifier.test(value);
}

function validDay(day: unknown): day is string {
  if (typeof day !== 'string' || !dateFormat.test(day) || day < '1900-01-01') return false;
  const parsed = new Date(`${day}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === day;
}

function validPosting(posting: Posting, currency: string) {
  return posting && typeof posting.id === 'string' && identifier.test(posting.id) && posting.posted === true &&
    Number.isSafeInteger(posting.amountCents) && posting.amountCents !== 0 && Math.abs(posting.amountCents) <= 1_000_000_000_000 &&
    posting.currency === currency && validDay(posting.date) && typeof posting.description === 'string' &&
    posting.description.trim().length > 0 && posting.description.length <= 512 && !/[\p{Cc}\p{Cs}]/u.test(posting.description);
}

async function collect(feed: FixtureFeed, signal: AbortSignal) {
  signal.throwIfAborted();
  const source = await feed.open(signal);
  if (!source || !validToken(source.externalAccountId) || !uuid.test(source.revision) || !uuid.test(source.destinationId) ||
      typeof source.destinationName !== 'string' || typeof source.calendar !== 'string' ||
      typeof source.currency !== 'string' || !currencyCode.test(source.currency) || !validDay(source.reportingDay) ||
      (source.checkpoint !== null && !validToken(source.checkpoint))) {
    throw new Error('Could not verify the fixture feed source.');
  }

  const postings: Posting[] = [];
  const seenIds = new Set<string>();
  const seenCursors = new Set<string>();
  let pageCursor: PageCursor = null;
  let responseBytes = 0;
  for (let count = 0; count < maximumPages; count++) {
    signal.throwIfAborted();
    const page = await feed.page({ checkpoint: source.checkpoint, pageCursor, reportingDay: source.reportingDay }, signal);
    signal.throwIfAborted();
    if (!page || page.externalAccountId !== source.externalAccountId || page.currency !== source.currency ||
        page.pageCursor !== pageCursor || typeof page.complete !== 'boolean' || !Array.isArray(page.postings) ||
        postings.length + page.postings.length > maximumPostings) {
      throw new Error('Could not verify a complete fixture feed page.');
    }
    responseBytes += encoder.encode(JSON.stringify(page)).length;
    if (responseBytes > maximumResponseBytes) throw new Error('The fixture feed exceeded the response size limit.');
    for (const posting of page.postings) {
      if (!validPosting(posting, source.currency) || seenIds.has(posting.id)) {
        throw new Error('The fixture feed returned an invalid or repeated posting.');
      }
      seenIds.add(posting.id);
      postings.push({ id: posting.id, date: posting.date, amountCents: posting.amountCents, currency: posting.currency,
        description: posting.description, posted: true });
    }
    if (page.complete) {
      if ('nextPageCursor' in page || (page.checkpoint !== null && !validToken(page.checkpoint)) ||
          !validDay(page.startDate) || !validDay(page.throughDate) || page.throughDate > source.reportingDay ||
          page.startDate > page.throughDate || Date.parse(page.throughDate) - Date.parse(page.startDate) >= maximumWindowMs ||
          postings.some(({ date }) => date < page.startDate || date > page.throughDate)) {
        throw new Error('Could not verify the completed fixture feed checkpoint.');
      }
      if (page.checkpoint === source.checkpoint && !postings.length) return { kind: 'unchanged' as const, checkpoint: page.checkpoint };
      if (page.checkpoint === null || page.checkpoint === source.checkpoint) {
        throw new Error('The fixture feed checkpoint did not advance.');
      }
      const preview = await feed.stage({ source, nextCheckpoint: page.checkpoint,
        startDate: page.startDate, throughDate: page.throughDate, complete: true, postings }, signal);
      signal.throwIfAborted();
      return { kind: 'preview' as const, ...preview };
    }
    if ('checkpoint' in page || 'throughDate' in page || 'startDate' in page ||
        !validToken(page.nextPageCursor) || seenCursors.has(page.nextPageCursor)) {
      throw new Error('Could not verify the fixture feed page cursor.');
    }
    pageCursor = page.nextPageCursor;
    seenCursors.add(pageCursor);
  }
  throw new Error('The fixture feed did not finish within the page limit.');
}

/** The fixture adapter supplies exact posted dates and already-signed integer cents. */
export async function previewBankFeedFixture(feed: FixtureFeed, { signal, timeoutMs = 15_000 }: {
  signal?: AbortSignal; timeoutMs?: number;
} = {}) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60_000) {
    throw new Error('Invalid fixture refresh parameters.');
  }
  signal?.throwIfAborted();
  const controller = new AbortController();
  const request = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  let cancel!: () => void;
  const stopped = new Promise<never>((_, reject) => { cancel = () => reject(request.reason); });
  request.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(() => controller.abort(new Error('The fixture feed refresh timed out.')), timeoutMs);
  try {
    return await Promise.race([stopped, collect(feed, request)]);
  } finally {
    clearTimeout(timer);
    request.removeEventListener('abort', cancel);
  }
}
