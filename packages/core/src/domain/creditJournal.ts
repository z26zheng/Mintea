export const creditBureaus = ['Equifax', 'Experian', 'TransUnion'] as const;
export type CreditBureau = (typeof creditBureaus)[number];
export const creditModels = {
  VANTAGE_SCORE_3_0: 'VantageScore 3.0',
  VANTAGE_SCORE_4_0: 'VantageScore 4.0',
  FICO_SCORE_8: 'FICO Score 8',
  FICO_SCORE_9: 'FICO Score 9',
  FICO_SCORE_10: 'FICO Score 10',
} as const;
export type CreditModel = keyof typeof creditModels;
export type ScoreInput = { bureau: CreditBureau; model: CreditModel; asOf: string; score: number };
export type ScoreEntry = ScoreInput & { id: string; revision: number };
export type ScoreChange = { action: 'save'; input: ScoreInput; original: ScoreEntry | null }
  | { action: 'remove'; original: ScoreEntry };
export type CreditReviewChange = { action: 'review'; bureau: CreditBureau; date: string | null; expectedRevision: number };
export type CreditJournal = {
  userId: string; today: string; entries: ScoreEntry[]; reviewed: Partial<Record<CreditBureau, string>>;
  reviewRevisions: Partial<Record<CreditBureau, number>>;
};

export const creditScoreGuideSite = 'https://www.consumerfinance.gov/ask-cfpb/where-can-i-get-my-credit-scores-en-316/';
export const creditReportSite = 'https://www.annualcreditreport.com/';
export const creditResources = {
  Equifax: {
    freeze: 'https://www.equifax.com/personal/credit-report-services/credit-freeze/',
    dispute: 'https://www.equifax.com/personal/credit-report-services/credit-dispute/',
    fraud: 'https://www.equifax.com/personal/credit-report-services/credit-fraud-alerts/',
  },
  Experian: {
    freeze: 'https://www.experian.com/help/credit-freeze/',
    dispute: 'https://www.experian.com/help/dispute-credit/',
    fraud: 'https://www.experian.com/help/fraud-alert/',
  },
  TransUnion: {
    freeze: 'https://www.transunion.com/credit-freeze',
    dispute: 'https://www.transunion.com/credit-disputes/dispute-your-credit',
    fraud: 'https://www.transunion.com/fraud-alerts',
  },
} as const;

export const creditProtectionDirectory = creditBureaus.map((bureau) => {
  const { dispute, freeze, fraud } = creditResources[bureau];
  return {
    bureau,
    links: [
      { url: dispute, label: 'Dispute an error' },
      { url: freeze, label: 'Freeze or unfreeze' },
      { url: fraud, label: 'Fraud alert' },
    ],
  };
});

function calendarDay(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(value)) return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}

export function creditScoreAgeDays(asOf: string, today: string) {
  if (!calendarDay(asOf) || !calendarDay(today) || asOf > today) return null;
  return (Date.parse(today) - Date.parse(asOf)) / 86_400_000;
}

function dateInRange(date: string, today: string) {
  return calendarDay(date) && date >= '2000-01-01' && calendarDay(today) && date <= today;
}

export function creditReviewDateIssue(date: string, today: string) {
  return dateInRange(date, today) ? null : 'Choose a review date from January 1, 2000 through today.';
}

export function scoreIssue(input: ScoreInput, today: string) {
  if (!creditBureaus.includes(input.bureau) || !Object.hasOwn(creditModels, input.model)) return 'Choose the exact bureau and scoring model on your statement.';
  if (!Number.isInteger(input.score) || input.score < 300 || input.score > 850) return 'Enter a whole number from 300 to 850.';
  if (!dateInRange(input.asOf, today)) {
    return 'Choose the date on your statement, from January 1, 2000 through today.';
  }
  return null;
}

export function validCreditJournal(raw: unknown, owner: string): raw is CreditJournal {
  const value = raw as CreditJournal | null;
  if (!value || !owner || value.userId !== owner || !calendarDay(value.today) || !Array.isArray(value.entries) ||
    value.entries.length > 600 || !value.reviewed || typeof value.reviewed !== 'object' || Array.isArray(value.reviewed) ||
    !value.reviewRevisions || typeof value.reviewRevisions !== 'object' || Array.isArray(value.reviewRevisions)) return false;
  const ids = new Set<string>();
  const identities = new Set<string>();
  for (const row of value.entries) {
    if (!row || typeof row.id !== 'string' || !row.id || ids.has(row.id) || !Number.isSafeInteger(row.revision) ||
      row.revision < 1 || scoreIssue(row, '9999-12-31')) return false;
    // The reporting zone can move back a day after a move. Keep the entry
    // visible and require an in-range date for every subsequent edit.
    ids.add(row.id);
    const identity = [row.bureau,row.model,row.asOf].join('/');
    if (identities.has(identity)) return false;
    identities.add(identity);
  }
  return Object.entries(value.reviewRevisions).every(([key, revision]) =>
    creditBureaus.some(b => b === key) && Number.isInteger(revision) && revision > 0 && revision <= 2_147_483_647) &&
    Object.entries(value.reviewed).every(([key, date]) =>
      creditBureaus.some(b => b === key) && dateInRange(date, '9999-12-31') && Object.hasOwn(value.reviewRevisions, key));
}

export type ScoreRecheck = { kind: 'ready' | 'missing' | 'matches' | 'occupied' }
  | { kind: 'changed'; entry: ScoreEntry };

export function recheckScoreChange(journal: CreditJournal, change: ScoreChange): ScoreRecheck {
  const { original } = change;
  const current = original && journal.entries.find(({ id }) => id === original.id);
  if (original && !current) return { kind: 'missing' };
  const sameSource = (a: ScoreInput, b: ScoreInput) => a.bureau === b.bureau && a.model === b.model && a.asOf === b.asOf;
  if (change.action === 'save' && current && sameSource(current, change.input) && current.score === change.input.score) {
    return { kind: 'matches' };
  }
  if (current && current.revision !== original?.revision) return { kind: 'changed', entry: current };
  if (change.action === 'save') {
    const other = journal.entries.find((entry) => entry.id !== original?.id && sameSource(entry, change.input));
    if (other) return { kind: !original && other.score === change.input.score ? 'matches' : 'occupied' };
  }
  return { kind: 'ready' };
}

/** Two different bureaus or score models are independent histories. */
export function creditHistories(entries: readonly ScoreEntry[]) {
  const bySource = new Map<string, ScoreEntry[]>();
  for (const row of [...entries].sort((a, b) => b.asOf.localeCompare(a.asOf) || a.bureau.localeCompare(b.bureau) ||
    a.model.localeCompare(b.model))) {
    const key = row.bureau + '/' + row.model;
    const group = bySource.get(key);
    if (group) group.push(row);
    else bySource.set(key, [row]);
  }
  return [...bySource].map(([key, rows]) => {
    const latest = rows[0]!;
    const prior = rows[1] ?? null;
    return { key, latest, prior, rows, delta: prior ? latest.score - prior.score : null };
  });
}

/** Time and score are both linear. Only recorded observations are drawn. */
export function scorePlot(series: readonly ScoreEntry[]) {
  const rows = [...series].sort((a,b) => a.asOf.localeCompare(b.asOf));
  const start = rows[0];
  if (!start || rows.some(row => row.bureau !== start.bureau || row.model !== start.model ||
    scoreIssue(row,'9999-12-31'))) return [];
  const first = Date.parse(start.asOf);
  const span = Date.parse(rows[rows.length-1]!.asOf) - first;
  return rows.map(row => ({
    x: span ? (Date.parse(row.asOf) - first) / span : 1,
    y: (850 - row.score) / 550,
  }));
}

export function creditJournalExport(journal: CreditJournal) {
  return JSON.stringify({
    format: 'mintea-personal-credit-v1', reviewed: journal.reviewed,
    manualScores: journal.entries.map(({ bureau, model, score, asOf }) => ({ bureau, model: creditModels[model], score, asOf })),
  }, null, 2);
}
