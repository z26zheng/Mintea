const dayMs = 86_400_000;
const boundaries = { monthly: [27 * dayMs, 33 * dayMs], annual: [364 * dayMs, 368 * dayMs] };
const sources = new Set(['stripe', 'apple', 'google']);
const invalid = () => new Error('Use valid anonymous paid-term evidence with exact UTC service intervals.');
const own = (value, key) => Object.hasOwn(value, key);
const shape = (value, required, optional = []) =>
  value !== null && typeof value === 'object' && !Array.isArray(value) &&
  required.every(key => own(value, key)) && Object.keys(value).every(key => required.includes(key) || optional.includes(key));

export function serviceMilliseconds(seconds) {
  return Number.isInteger(seconds) ? BigInt(seconds) * 1000n : BigInt(Math.round(seconds * 1000));
}

function secondsFromMilliseconds(milliseconds) {
  const seconds = Number(milliseconds) / 1000;
  if (!Number.isSafeInteger(Number(milliseconds)) || serviceMilliseconds(seconds) !== milliseconds) throw invalid();
  return seconds;
}

function timestamp(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value)) throw invalid();
  const elapsed = Date.parse(value);
  if (!Number.isSafeInteger(elapsed) ||
    new Date(elapsed).toISOString() !== (value.length === 20 ? value.replace('Z', '.000Z') : value)) throw invalid();
  return elapsed;
}

function interval(value) {
  const start = timestamp(value.startsAt);
  const end = timestamp(value.endsAt);
  if (end <= start) throw invalid();
  return { start, end };
}

// Rounding the cumulative allocation at each boundary distributes the
// original charge exactly over a complete term, even across many months.
function cumulativeCents(cents, service, duration) {
  return (2n * cents * service + duration) / (2n * duration);
}

// A paid window ending at midnight covers the instant before midnight.
const coversBefore = ({ start, end }, boundary) => start < boundary && end >= boundary;

export function reconcilePaidTerms(evidence, period, prices) {
  if (!shape(evidence, ['version', 'groups']) || ![1, 2].includes(evidence.version) ||
      !Array.isArray(evidence.groups)) throw invalid();
  const withCoverage = evidence.version === 2;
  const nextMonth = new Date(period + '-01T00:00:00Z');
  const first = nextMonth.getTime();
  const next = nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1);
  const cadences = Object.fromEntries(Object.keys(boundaries).map(cadence => [cadence, {
    households: 0n, grossCents: 0n, terms: new Map(),
  }]));
  const coverage = { openingHouseholds: 0n, closingHouseholds: 0n, starts: 0n };
  let paying = 0n;
  for (const group of evidence.groups) {
    if (!shape(group, ['households', 'terms']) || !Number.isSafeInteger(group.households) || group.households <= 0 ||
      !Array.isArray(group.terms) || !group.terms.length) throw invalid();
    const count = BigInt(group.households);
    const intervals = [];
    const usedCadences = new Set();
    const nominalTerms = new Set();
    for (const term of group.terms) {
      if (!shape(term, ['source', 'cadence', 'chargeCents', 'startsAt', 'endsAt'], ['service']) ||
        !sources.has(term.source) || typeof term.cadence !== 'string' || !own(boundaries, term.cadence) ||
        !Number.isSafeInteger(term.chargeCents) || BigInt(term.chargeCents) !== prices[term.cadence]) throw invalid();
      const nominal = interval(term);
      const durationMs = nominal.end - nominal.start;
      const [minimum, maximum] = boundaries[term.cadence];
      const key = JSON.stringify([term.source, term.cadence, nominal.start, nominal.end]);
      if (durationMs < minimum || durationMs > maximum || nominalTerms.has(key)) throw invalid();
      nominalTerms.add(key);
      const windows = own(term, 'service') ? term.service : [{ startsAt: term.startsAt, endsAt: term.endsAt }];
      if (!Array.isArray(windows) || !windows.length) throw invalid();
      let previousEnd = nominal.start;
      let prior = 0n;
      let earned = 0n;
      let coversOpening = false;
      for (const window of windows) {
        if (!shape(window, ['startsAt', 'endsAt'])) throw invalid();
        const { start, end } = interval(window);
        if (start < previousEnd || end > nominal.end) throw invalid();
        previousEnd = end;
        intervals.push({ start, end });
        coversOpening ||= coversBefore({ start, end }, first);
        prior += BigInt(Math.max(0, Math.min(first, end) - start));
        const left = Math.max(first, start);
        const right = Math.min(next, end);
        if (right > left) earned += BigInt(right - left);
      }
      if (!earned) {
        if (withCoverage && coversOpening) continue;
        throw invalid();
      }
      const duration = BigInt(durationMs);
      const price = prices[term.cadence];
      const cadence = cadences[term.cadence];
      cadence.grossCents += count * (cumulativeCents(price, prior + earned, duration) - cumulativeCents(price, prior, duration));
      cadence.terms.set(duration, (cadence.terms.get(duration) ?? 0n) + count * earned);
      usedCadences.add(term.cadence);
    }
    intervals.sort((a, b) => a.start - b.start);
    if (intervals.some((window, index) => index > 0 && window.start < intervals[index - 1].end)) throw invalid();
    for (const cadence of usedCadences) cadences[cadence].households += count;
    if (usedCadences.size) paying += count;
    if (withCoverage) {
      if (intervals.some(window => coversBefore(window, first))) coverage.openingHouseholds += count;
      if (intervals.some(window => coversBefore(window, next))) coverage.closingHouseholds += count;
      // Adjacent paid windows continue service, even across providers or cadences.
      if (intervals.some(({ start }, index) => start >= first && start < next &&
        start !== intervals[index - 1]?.end)) coverage.starts += count;
    }
  }
  if ([paying, ...Object.values(coverage)].some(count => count > BigInt(Number.MAX_SAFE_INTEGER))) throw invalid();
  return {
    payingHouseholds: Number(paying),
    ...(withCoverage && { paidCoverage: Object.fromEntries(Object.entries(coverage).map(([key, count]) => [key, Number(count)])) }),
    cadences: Object.fromEntries(Object.entries(cadences).map(([name, cadence]) => {
      if (cadence.grossCents > BigInt(Number.MAX_SAFE_INTEGER)) throw invalid();
      return [name, {
        households: Number(cadence.households), grossCents: Number(cadence.grossCents),
        terms: [...cadence.terms].map(([duration, earned]) => ({
          termSeconds: secondsFromMilliseconds(duration), serviceSeconds: secondsFromMilliseconds(earned),
        })),
      }];
    })),
  };
}
