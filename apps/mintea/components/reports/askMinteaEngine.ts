import type { DateRange, ReportDateSelection, TransactionView } from '@mintea/core';
import { askComparisonSuffix, askDateSuffix, completedAskRange, coversAskDates, hasOtherAskDates, type AskDateSuffix } from './askMinteaDates';

export const MAX_MINTEA_QUESTION_LENGTH = 180;
export const SPENDING_CHANGE_PROMPT = 'Explain my spending change';
const INITIAL_SPENDING_DRIVERS = 3;
const PATTERN_LIMIT = 5;
const MIN_COMPARISON_PURCHASES = 3;
const DAY_MS = 86_400_000;
const SPENDING_RATE_PROMPT = 'How much do I spend on average per day?';
const SPENDING_BY_DAY_PROMPT = 'Where does most of my money go on weekends vs weekdays?';
const NO_PURCHASE_DAYS_PROMPT = 'How many no-spend days did I have?';

const patternPrompts = {
  'more-often': 'Which merchants did I buy from more often?',
  'less-often': 'Which merchants did I buy from less often?',
  'larger-purchases': 'Which purchases were larger than usual?',
};
type PurchasePattern = keyof typeof patternPrompts;

type Dimension = 'category' | 'merchant';
type ExpenseEntity = { dimension: Dimension | 'either'; name: string; exact?: boolean };
type SpendingRate = 'day' | 'week';
type PurchaseDayView = 'with-purchases' | 'without-purchases' | 'longest-gap';
type Metric = 'spending' | 'income' | 'cashFlow' | 'savingsRate' | 'credits' | 'inflow' | 'outflow';

export type AskExpenseGroup = {
  id: string;
  label: string;
  groupLabel?: string;
  transactions: TransactionView[];
};

export type AskPeriod = {
  range: DateRange;
  accountLabels?: ReadonlyMap<string, string>;
  posted: TransactionView[];
  income: TransactionView[];
  expenses: TransactionView[];
  category: AskExpenseGroup[];
  merchant: AskExpenseGroup[];
};

export type AskContext = {
  preset: ReportDateSelection['preset'];
  today?: string;
  currency: string;
  availableCurrencies: readonly string[];
  current: AskPeriod;
  previous: AskPeriod | null;
};

type AskQuestion = (
  | { kind: 'metric'; metric: Metric; entity?: ExpenseEntity; period: 'current' | 'previous' | 'compare' }
  | { kind: 'spending-rate'; interval: SpendingRate; entity?: ExpenseEntity; includeOverall: boolean; period: 'current' | 'previous' }
  | { kind: 'spending-by-day'; period: 'current' | 'previous' }
  | { kind: 'purchase-days'; view: PurchaseDayView; period: 'current' | 'previous' }
  | { kind: 'rank'; dimension: Dimension; period: 'current' | 'previous'; limit: number }
  | { kind: 'expense-entries'; period: 'current' | 'previous'; limit: number; purchasesOnly: boolean }
  | { kind: 'movement'; period: 'current' | 'previous' }
  | { kind: 'change-rank'; dimension: Dimension; direction: 'increase' | 'decrease'; period: 'compare'; limit: number }
  | { kind: 'spending-drivers'; entity?: ExpenseEntity; period: 'compare' }
  | { kind: 'purchase-pattern'; pattern: PurchasePattern; entity?: ExpenseEntity; period: 'compare' }
  | { kind: 'overview'; compare: boolean }
  | { kind: 'currency' }
) & { account?: string; range?: DateRange; comparisonRange?: DateRange; comparisonBasis?: 'previous' | 'calendar-month' | 'elapsed-month' | 'explicit' };

type AnswerFigure = { label: string; unit: 'currency' | 'percent' | 'points' | 'count'; value: number | null; signed?: boolean };
type AnswerEvidence = { label: string; range: DateRange; transactions: TransactionView[] };
type AnswerChoice = { label: string; question: string };
type RankedChange = { id: string; label: string; currentCents: number; priorCents: number; differenceCents: number };
type ComparisonDates = { current: DateRange; prior: DateRange };
type SpendingDriver = RankedChange & { evidence: [AnswerEvidence, AnswerEvidence] };
export type SpendingDriverGroup = {
  totalCents: number;
  leading: SpendingDriver[];
  remaining: SpendingDriver[];
  remainingCents: number;
};

type PurchasePatternRow = {
  id: string;
  label: string;
  date?: string;
  current: number;
  previous: number;
  evidence: [AnswerEvidence, AnswerEvidence];
};
export type PurchasePatternResult = { unit: 'count' | 'currency'; rows: PurchasePatternRow[] };

export type AskAnswer =
  | { status: 'answer'; title: string; note: string; requestedRange?: DateRange;
      comparison?: ComparisonDates; changes?: RankedChange[]; breakdown?: AnswerFigure[];
      spendingDrivers?: { dimension: Dimension; increases: SpendingDriverGroup; decreases: SpendingDriverGroup };
      purchasePatterns?: PurchasePatternResult;
      longestGap?: { range: DateRange; occurrences: number };
      figures: AnswerFigure[]; evidence: AnswerEvidence[] }
  | { status: 'unsupported'; title: string; note: string; choices?: AnswerChoice[] };

type ParseResult = { question: AskQuestion } | { error: AskAnswer };
type ExpenseQuery = Extract<AskQuestion, { kind: 'metric' | 'spending-rate' | 'spending-drivers' | 'purchase-pattern' }>;

const unsupported = (title: string, note: string, choices?: AnswerChoice[]): AskAnswer => ({ status: 'unsupported', title, note, choices });

const currentReport = () => unsupported(
  'Those dates aren’t fully loaded',
  'Choose the complete dates in Reports, then ask again.',
);
const clearerDates = () => unsupported('Use a clearer date or range',
  'Try “on 2026-12-10”, “from December 10 to December 11”, “last week” for Monday–Sunday, or “last 7 days” including today.');

function dateIssue(issue: Extract<AskDateSuffix, { range: null }>['issue']): AskAnswer {
  switch (issue) {
    case 'ambiguous-year': return unsupported('Include the year', 'Use a year for each date, especially when the range crosses a year boundary.');
    case 'unverified-year': return unsupported('The year couldn’t be verified', 'Include the year, or select a complete range in Reports that contains those dates once.');
    case 'invalid': return unsupported('Check the dates', 'Use calendar dates such as 2026-12-10, with the earlier date first.');
    case 'future': return unsupported('Choose dates through today', 'Ask can answer for posted activity through today in your household time zone.');
    case 'missing-today': return unsupported('The report date is unavailable', 'Refresh Reports and try your date question again.');
    case 'unsupported': return clearerDates();
  }
}
const unknownQuestion = () => unsupported(
  'I couldn’t match that question',
  'Try asking about average daily spending, income, or which merchants you bought from more often.',
);

function normalize(value: string) {
  return value.normalize('NFKD').replace(/\p{Diacritic}/gu, '').toLowerCase()
    .replace(/[’‘]/g, "'").replace(/[“”]/g, '"').replace(/[‐‑–—]/g, '-').replace(/\s+/g, ' ').trim();
}

const PERIODS: Record<string, ReportDateSelection['preset'] | undefined> = {
  'this month': 'thisMonth',
  'last month': 'lastMonth',
  'last 3 months': 'last3',
  'last three months': 'last3',
  'last 12 months': 'last12',
  'last twelve months': 'last12',
  'year to date': 'ytd',
  'this year': 'ytd',
};
const entityRequest = /^(how much did i (?:spend|pay)|what did i spend|(?:my )?(?:net )?spending|(?:show |total )?refunds|expense credits|did i spend (?:more|less)|compare (?:my )?(?:spending|refunds)) (at|on|for|from) (.+)$/;

function entityDimension(relation: string): Dimension | 'either' {
  return relation === 'at' || relation === 'from' ? 'merchant' : relation === 'on' ? 'category' : 'either';
}
const averageSpending = /^(?:what (?:is|was) )?(?:my )?average (daily|weekly) (?:net )?(?:spend(?:ing)?|expenses)(?: (on|at|for) (.+))?$/;
const rateWording = /^(?:on average,? )?how much (?:do|did) i spend (.+)$/;
const rateFirst = /^(?:on average )?(?:per|a|each) (day|week)(?: on average)?(?:,? (including )?(on|at|for) (.+))?$/;
const subjectFirst = /^(on|at|for) (.+?) (?:on average )?(?:per|a|each) (day|week)(?: on average)?$/;
const spendingByDay = /^(?:where (?:does most of my money go|did most of my money go|(?:did|do) i spend the most)|what (?:do|did) i spend the most on|(?:show|compare) (?:my )?(?:net )?spending|how much (?:do|did) i spend) (?:on )?(?:weekends (?:vs\.?|versus|compared (?:with|to)|and) (?:on )?weekdays|weekdays (?:vs\.?|versus|compared (?:with|to)|and) (?:on )?weekends)$/;

function purchaseDaysRequest(question: string): PurchaseDayView | undefined {
  if (/^how many days did i (?:spend(?: money)?|make (?:a purchase|purchases))$/.test(question) ||
      /^how many (?:spending days|days with (?:recorded )?purchases)(?: did i have)?$/.test(question)) return 'with-purchases';
  if (/^how many (?:no[- ]spend days|days (?:without spending|with no (?:recorded )?purchases))(?: did i have)?$/.test(question) ||
      /^how many days did i (?:not spend(?: (?:any )?money)?|go without spending(?: (?:any )?money)?)$/.test(question)) return 'without-purchases';
  if (/^(?:(?:what (?:was|is)|how long (?:was|is)|show me) )?(?:my |the )?longest (?:no[- ]spend streak|(?:streak|stretch) without spending(?: money)?)$/.test(question) ||
      /^what was the longest i went without spending(?: money)?$/.test(question)) return 'longest-gap';
}

function spendingRateRequest(question: string): { interval: SpendingRate; entity?: ExpenseEntity; includeOverall: boolean } | null {
  const average = averageSpending.exec(question);
  const tail = rateWording.exec(question)?.[1];
  const rate = tail ? rateFirst.exec(tail) : null;
  const subject = tail && !rate ? subjectFirst.exec(tail) : null;
  const interval = average ? average[1] === 'daily' ? 'day' : 'week' : rate?.[1] ?? subject?.[3];
  if (interval !== 'day' && interval !== 'week') return null;
  const relation = average?.[2] ?? rate?.[3] ?? subject?.[1];
  const name = average?.[3] ?? rate?.[4] ?? subject?.[2];
  const entity = relation && name ? { dimension: entityDimension(relation), name } : undefined;
  return { interval, entity, includeOverall: Boolean(rate?.[2]) };
}

const rankCounts = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const expenseEntriesRequest = new RegExp(`^(?:(?:show(?: me)?|list|what (?:was|were|is|are)) )?(?:my |the )?(?:(\\d{1,2}|${rankCounts.join('|')}) )?(?:top|biggest|largest) (?:(\\d{1,2}|${rankCounts.join('|')}) )?(?:purchases?|expenses?|expense entr(?:y|ies)|charges?)$`);
const rankRequest = new RegExp(`^(?:(?:show |list |what (?:are|were) )?(?:my |the )?(?:top|largest) (?:(\\d{1,2}|${rankCounts.join('|')}) )?(?:spending )?(categories|category|merchants?)|(?:show )?(?:my )?spending by (category|merchant)|which (categories|merchants) (?:had the most spending|did i spend the most (?:on|at)))$`);
const changeRankRequest = /^(?:which|what) (merchants|categories) (?:(?:(?:had|saw) (?:the )?(?:biggest|largest) (increases?|decreases?)(?: in (?:net )?spending)?)|(increased|decreased)(?: (?:in )?(?:net )?spending)? (?:the )?most|did i spend (more|less) (?:on|at))$/;
const topChangesRequest = new RegExp(`^(?:show |list )?(?:top|biggest|largest) (?:(\\d{1,2}|${rankCounts.join('|')}) )?(merchant|category) (?:spending )?(increases|decreases)$`);
const spendingDriverRequests = [
  /^why did (?:my |the )?(?:net )?(?:spending|expenses) (?:change|go up|go down|increase|decrease|rise|fall|drop)$/,
  /^why did i spend (?:more|less)$/,
  /^what (?:changed(?: in)?|drove|caused changes? in) (?:my |the )?(?:net )?(?:spending|expenses)$/,
  /^(?:what (?:caused|drove|explains)|explain|(?:which|what) categories (?:explain|drove|account for)) (?:the )?(?:change|difference) in (?:my |the )?(?:net )?spending$/,
  /^(?:(?:which|what) categories (?:explain|drove|account for) (?:my |the )?(?:spending )?(?:change|difference)|explain (?:my |the )?(?:net )?spending change)$/,
];
const spendingChange = '(?:change|go up|go down|increase|decrease|rise|fall|drop)';
const namedSpendingChanges = [
  /^why did i spend (?:more|less) (at|on|for|from) (.+)$/,
  /^(?:explain|what drove) (?:the )?(?:change|difference) in (?:my |the )?(?:net )?spending (at|on|for|from) (.+)$/,
  new RegExp(`^(?:why|how(?: much)?) did (?:my |the )?(?:net )?(?:spending|expenses) (at|on|for|from) (.+) ${spendingChange}$`),
];
const categorySpendingChange = new RegExp(`^(?:why|how(?: much)?) did (?:my |the )?(.+?) (?:net )?(?:spending|expenses) ${spendingChange}$`);

function spendingChangeEntity(question: string) {
  for (const request of namedSpendingChanges) {
    const match = request.exec(question);
    if (match) return { dimension: entityDimension(match[1]!), name: match[2]! };
  }
  const category = categorySpendingChange.exec(question);
  if (category) return { dimension: 'category' as const, name: category[1]! };
}

const frequencyRequest = /^(?:(?:where|which merchants?) did i (?:shop(?: at)?|buy(?: from)?) (more|less) (?:often|frequently)|which merchants? (?:had|saw) (more|fewer) (?:purchases|charges))$/;
const namedFrequencyRequests = [
  /^did i (?:shop|buy|order) (?:at|from) (.+) (more|less) (?:often|frequently)$/,
  /^did i (?:shop|buy|order) (more|less) (?:often|frequently) (?:at|from) (.+)$/,
];
const largerPurchaseRequest = /^(?:(?:which|what) (?:purchases|charges) (?:were|are) (?:unusually large|larger(?: than (?:usual|before))?)|(?:(?:show(?: me)?|list|any|did i have any|were there any) )?(?:unusually large|larger than usual) (?:purchases|charges))$/;

function namedFrequency(question: string) {
  const merchantFirst = namedFrequencyRequests[0]!.exec(question);
  const directionFirst = merchantFirst ? null : namedFrequencyRequests[1]!.exec(question);
  const name = merchantFirst?.[1] ?? directionFirst?.[2];
  const direction = merchantFirst?.[2] ?? directionFirst?.[1];
  if (name) return { dimension: 'merchant' as const, name, pattern: direction === 'more' ? 'more-often' as const : 'less-often' as const };
}

function purchasePattern(question: string): PurchasePattern | undefined {
  const frequency = frequencyRequest.exec(question);
  if (frequency) return (frequency[1] ?? frequency[2]) === 'more' ? 'more-often' : 'less-often';
  if (largerPurchaseRequest.test(question)) return 'larger-purchases';
}

const supportedCurrency = new Set(Intl.supportedValuesOf?.('currency') ?? ['USD', 'CAD', 'EUR', 'GBP', 'AUD', 'JPY', 'CHF', 'INR', 'CNY', 'NZD']);
const labels: Record<Metric, string> = {
  spending: 'Net spending', income: 'Net income', cashFlow: 'Net cash flow', savingsRate: 'Savings rate', credits: 'Expense credits',
  inflow: 'Money in', outflow: 'Money out',
};

type AskSource = { status: string; fetchStatus: string; isInvalidated: boolean } | undefined;

export type AskEvidence = { current: unknown; previous: unknown; today?: string; accountLabels?: ReadonlyMap<string, string> };

export function isCurrentAskSource(state: AskSource) {
  return state?.status === 'success' && state.fetchStatus === 'idle' && !state.isInvalidated;
}

/** Keep a draft while a previously successful source is rechecked. Never
 * display an answer until all sources are current. An invalidated, missing,
 * errored or paused query discards the panel and all its local data. */
export function askSourceState(sources: readonly AskSource[]): 'current' | 'checking' | 'unavailable' {
  if (!sources.length) return 'unavailable';
  let loading = false;
  for (const source of sources) {
    if (isCurrentAskSource(source)) continue;
    if (source?.status !== 'success' || source.isInvalidated || source.fetchStatus !== 'fetching') return 'unavailable';
    loading = true;
  }
  return loading ? 'checking' : 'current';
}

/** Both evidence snapshots must still be the ones the report passed to Ask. */
export function askEvidenceMatches(state: ReturnType<typeof askSourceState>, expected: AskEvidence, latest: AskEvidence) {
  return state === 'current' && expected.current === latest.current && expected.previous === latest.previous && expected.today === latest.today &&
    expected.accountLabels === latest.accountLabels;
}

function identifyMetric(value: string): Metric | undefined {
  if (/^(?:(?:my|total) )?(?:net )?(?:spending|expenses|expense|spend|spent|spending total)$/.test(value)) return 'spending';
  if (/^(?:(?:my|total) )?(?:net )?(?:income|earnings|pay|earned)$/.test(value)) return 'income';
  if (/^(?:my )?(?:net )?(?:cash ?flow|cash surplus|balance of income and spending|savings|saved|surplus|deficit)$/.test(value)) return 'cashFlow';
  if (/^(?:my )?(?:savings rate|saving rate|percent of income saved|percentage of income (?:i )?saved)$/.test(value)) return 'savingsRate';
  if (/^(?:(?:my|total) )?(?:refunds?|expense credits|refunds and credits)$/.test(value)) return 'credits';
  if (/^(?:gross )?(?:money in|cash in|cash inflows?|inflows?)$/.test(value)) return 'inflow';
  if (/^(?:gross )?(?:money out|cash out|cash outflows?|outflows?)$/.test(value)) return 'outflow';
  return undefined;
}

function entityNameIsLiteral(question: string, periods: AskPeriod[]) {
  const direct = entityRequest.exec(question);
  const named = direct ? { dimension: entityDimension(direct[2]!), name: direct[3]! } : spendingRateRequest(question)?.entity ?? spendingChangeEntity(question) ?? namedFrequency(question);
  if (!named) return false;
  const dimensions: Dimension[] = named.dimension === 'either' ? ['category', 'merchant'] : [named.dimension];
  return periods.some((period) => dimensions.some((kind) => period[kind].some(({ label }) => normalize(label) === named.name)));
}

function withoutQuotedNames(question: string) {
  return question.replace(/"[^"]*"|(?:^|\s)'[^']*'(?=\s|$)/g, (label) => '\u0000'.repeat(label.length));
}

function accountSuffix(question: string) {
  const match = /\s+(?:in|on|from|through|using) (?:my )?account (.+)$/.exec(withoutQuotedNames(question));
  if (!match) return null;
  const name = question.slice(-match[1]!.length).trim().replace(/^["']|["']$/g, '');
  return { start: match.index, name, repeated: /\s+(?:in|on|from|through|using) (?:my )?account\s/.test(match[1]!) };
}

function verifiedAccounts(periods: readonly AskPeriod[]) {
  const accounts = new Map<string, { id: string; label: string; names: Set<string> }>();
  for (const period of periods) {
    const seen = new Set<string>();
    for (const { account, account_id, household_id } of period.posted) {
      if (!account?.name || account.id !== account_id || account.household_id !== household_id || seen.has(account_id)) continue;
      seen.add(account_id);
      const label = period.accountLabels?.get(account.id) ?? account.name;
      const item = accounts.get(account.id) ?? { id: account.id, label, names: new Set<string>() };
      item.names.add(normalize(account.name));
      item.names.add(normalize(label));
      accounts.set(account.id, item);
    }
  }
  return [...accounts.values()];
}

function accountNameIsLiteral(question: string, periods: AskPeriod[]) {
  const subject = accountSuffix(question);
  return Boolean(subject && verifiedAccounts(periods).some(({ names }) => names.has(normalize(subject.name))));
}

function parseExpenseEntity({ dimension, name: rawName }: ExpenseEntity, periods: AskPeriod[], accountNamed: boolean) {
  const quoted = /^(?:"[^"]*"|'[^']*')$/.test(rawName);
  const name = quoted ? rawName.slice(1, -1).trim() : rawName;
  const accountPhrase = /^my (?:.+ )?(?:account|card|checking|savings)$/.test(name);
  if (!quoted && !accountNamed && (accountPhrase || verifiedAccounts(periods).some(({ names }) => names.has(name.replace(/^my /, ''))))) {
    return { error: unsupported('Do you mean an account?', 'Use “in account” followed by its full name, or put the merchant or category name in quotes.') };
  }
  return { entity: { dimension, name, exact: quoted } };
}

function rankLimit(value: string | undefined) {
  return value ? (/^\d/.test(value) ? Number(value) : rankCounts.indexOf(value) + 1) : 5;
}

const longerRanking = () => unsupported('Choose a shorter ranking', 'Ask for between 1 and 10 categories or merchants.');
const ambiguousName = () => unsupported('Is that part of the name?', 'Put the full merchant, category, or account name in quotes. Add any date or currency outside the quotes.');

function currencyQualifier(question: string, scope: AskContext, periods: AskPeriod[]): { question: string } | { error: AskAnswer } {
  const match = /\s+(?:in|using)( currency)?\s+([a-z]{3})$/.exec(question);
  const code = match?.[2]?.toUpperCase();
  if (!match || !code) return { question };
  const available = scope.availableCurrencies.includes(code);
  if (!match[1] && code !== scope.currency && !supportedCurrency.has(code) && !available) return { question };
  if (entityNameIsLiteral(question, periods) || accountNameIsLiteral(question, periods)) return { error: ambiguousName() };
  if (code !== scope.currency) return {
    error: unsupported('Choose a currency in Reports', available
      ? `This report is in ${scope.currency}. Select ${code} in Reports to ask about that currency.`
      : `This report is in ${scope.currency}. ${code} isn’t available for the loaded accounts and dates.`),
  };
  return { question: question.slice(0, match.index) };
}

export function parseMinteaQuestion(raw: string, scope: AskContext): ParseResult {
  if (raw.length > MAX_MINTEA_QUESTION_LENGTH) {
    return { error: unsupported('Ask a shorter question', 'Use one question about the current report, up to 180 characters.') };
  }
  let question = normalize(raw).replace(/[?.!]+$/g, '').trim();
  if (!question) return { error: unsupported('Ask about this report', 'Enter a question or choose one of the suggested questions.') };
  if (/\b(?:should i|can i afford|what should|recommend|advice|will i|forecast|predict|invest in|buy or sell)\b/.test(withoutQuotedNames(question))) {
    return { error: unsupported('Reporting questions only', 'Ask about recorded activity, such as how much you spent or how income changed.') };
  }
  if (/^(?:what currency (?:is this(?: report)?(?: in)?|is used|am i viewing)|(?:show )?report currency)$/.test(question)) {
    return { question: { kind: 'currency' } };
  }

  const periods = scope.previous ? [scope.current, scope.previous] : [scope.current];
  const initialCurrency = currencyQualifier(question, scope, periods);
  if ('error' in initialCurrency) return { error: initialCurrency.error };
  question = initialCurrency.question;
  if (/\b(?:convert|exchange rate|all currencies|across currencies|in dollars|in euros|in pounds)\b/.test(withoutQuotedNames(question))) {
    return { error: unsupported('Use one report currency', 'Ask about the currency selected in Reports. Amounts are kept in their original report currency.') };
  }

  let comparing = /^(?:compare\b|did i (?:spend|earn|save) (?:more|less)\b)/.test(question) || /\bhow does\b.*\bcompare$/.test(question);
  if (/^how much (?:more|less)(?: money)? did i (?:spend|pay|earn|save)\b/.test(question)) {
    comparing = true;
    question = question.replace(/^how much (?:more|less)(?: money)? did i /, 'how much did i ');
  }
  let previous = false;
  const windows = periods.map(({ range }) => range);
  const comparison = askComparisonSuffix(question, scope.today, windows);
  let comparisonRange: DateRange | undefined;
  let comparisonBasis: AskQuestion['comparisonBasis'];
  const nameIsLiteral = () => entityNameIsLiteral(question, periods) || accountNameIsLiteral(question, periods);
  if (comparison) {
    if (nameIsLiteral()) return { error: ambiguousName() };
    if ('issue' in comparison) return { error: dateIssue(comparison.issue) };
    if ('range' in comparison) comparisonRange = comparison.range;
    comparisonBasis = comparison.basis;
    comparing = true;
    question = question.slice(0, comparison.startAt);
  }
  if (/\s+(?:in |for |during )?(?:the )?(?:previous|comparison) period$/.test(question)) {
    if (nameIsLiteral()) return { error: ambiguousName() };
    previous = true;
    question = question.replace(/\s+(?:in |for |during )?(?:the )?(?:previous|comparison) period$/, '');
  }

  const date = askDateSuffix(question, scope.today, windows);
  const suffix = Object.keys(PERIODS).find((phrase) => question.endsWith(` ${phrase}`));
  if ((date || suffix) && nameIsLiteral()) return { error: ambiguousName() };
  let range: DateRange | undefined;
  if (date?.range) {
    range = date.range;
    question = question.slice(0, date.startAt);
  } else if (date && date.issue !== 'missing-today') return { error: dateIssue(date.issue) };
  else if (suffix) {
    if (scope.preset !== PERIODS[suffix]) return { error: currentReport() };
    question = question.slice(0, -(suffix.length + 1)).replace(/\s+(?:in|for|during)$/, '');
  } else if (date) return { error: dateIssue(date.issue) };
  const selectedDates = /\s+(?:in |for |during )?(?:(?:this|the current) (?:report|period)|selected dates)$/.exec(question);
  if (selectedDates) {
    if (nameIsLiteral()) return { error: ambiguousName() };
    question = question.slice(0, selectedDates.index);
  }
  const datedCurrency = currencyQualifier(question, scope, periods);
  if ('error' in datedCurrency) return { error: datedCurrency.error };
  question = datedCurrency.question;
  const account = accountSuffix(question);
  if (account) {
    if (entityNameIsLiteral(question, periods)) return { error: ambiguousName() };
    if (!account.name || account.repeated) return { error: unsupported('Choose one account', 'Use the full name of one account in the report.') };
    if (hasOtherAskDates(question, true)) return { error: nameIsLiteral() ? ambiguousName() : clearerDates() };
    question = question.slice(0, account.start);
    const currencyBeforeAccount = currencyQualifier(question, scope, periods);
    if ('error' in currencyBeforeAccount) return { error: currencyBeforeAccount.error };
    question = currencyBeforeAccount.question;
  }
  const allSpendingDrivers = spendingDriverRequests.some((request) => request.test(question));
  const namedSpendingDrivers = allSpendingDrivers ? undefined : spendingChangeEntity(question);
  const requestedFrequency = namedFrequency(question);
  const rate = spendingRateRequest(question);
  if (hasOtherAskDates(question, entityRequest.test(question) || Boolean(namedSpendingDrivers || requestedFrequency || rate?.entity)) ||
      (range && askDateSuffix(question, scope.today, windows))) return { error: clearerDates() };

  const purchaseDays = purchaseDaysRequest(question);
  if (purchaseDays) {
    if (comparing || (previous && range)) {
      return { error: unsupported('Use one period', 'Ask about recorded purchase days within one report period.') };
    }
    return { question: { kind: 'purchase-days', view: purchaseDays, period: previous ? 'previous' : 'current', range, account: account?.name } };
  }

  if (rate || spendingByDay.test(question)) {
    if (comparisonBasis || (rate && comparing) || (previous && range)) {
      return { error: unsupported('Use one period', 'Ask about averages or weekdays and weekends within one report period.') };
    }
    const details = { period: previous ? 'previous' as const : 'current' as const, range, account: account?.name };
    if (!rate) return { question: { kind: 'spending-by-day', ...details } };
    const named = rate.entity ? parseExpenseEntity(rate.entity, periods, Boolean(account)) : null;
    if (named?.error) return { error: named.error };
    return { question: { kind: 'spending-rate', ...details, interval: rate.interval,
      entity: named?.entity, includeOverall: rate.includeOverall } };
  }

  const spendingDrivers = allSpendingDrivers || Boolean(namedSpendingDrivers);
  if (!spendingDrivers && /^(?:why|what caused|what explains|what drove)\b/.test(question)) {
    return { error: unsupported('Ask about the recorded change', 'Try “Explain my spending change” or “How did my net cash flow change?”') };
  }
  comparing ||= spendingDrivers;
  const change = /^(?:(?:how(?: much)?|by how much) did (?:my |the )?(.+) change|what changed in (?:my |the )?(.+))$/.exec(question);
  if (change) {
    comparing = true;
    question = (change[1] ?? change[2])!;
  }
  const greatestChange = changeRankRequest.exec(question);
  const topChanges = topChangesRequest.exec(question);
  const pattern = requestedFrequency?.pattern ?? purchasePattern(question);
  comparing ||= Boolean(greatestChange || topChanges || pattern);
  if (((spendingDrivers || pattern) && previous) || (range && (previous || comparing && !comparisonRange &&
      (range.start !== scope.current.range.start || range.end !== scope.current.range.end)))) {
    return { error: unsupported('Name both comparison periods',
      'Specify dates for both periods, or ask to compare the selected and previous report periods.') };
  }
  const scopeDetails = { range, comparisonRange, comparisonBasis, account: account?.name };
  if (spendingDrivers) {
    const named = namedSpendingDrivers ? parseExpenseEntity(namedSpendingDrivers, periods, Boolean(account)) : null;
    if (named?.error) return { error: named.error };
    return { question: { kind: 'spending-drivers', period: 'compare', ...(named ? { entity: named.entity } : {}), ...scopeDetails } };
  }
  if (pattern) {
    const named = requestedFrequency ? parseExpenseEntity(requestedFrequency, periods, Boolean(account)) : null;
    if (named?.error) return { error: named.error };
    return { question: { kind: 'purchase-pattern', pattern, period: 'compare', ...(named ? { entity: named.entity } : {}), ...scopeDetails } };
  }

  const period = comparing ? 'compare' : previous ? 'previous' : 'current';
  if (/^(?:(?:compare|show) (?:my |the )?(?:totals|periods|report|income and spending)|(?:show )?(?:my |the )?(?:summary|report totals)|how am i doing)$/.test(question)) {
    return previous ? { error: unknownQuestion() } : { question: { kind: 'overview', compare: comparing, ...scopeDetails } };
  }
  if (greatestChange || topChanges) {
    const limit = rankLimit(topChanges?.[1]);
    if (limit < 1 || limit > 10) return { error: longerRanking() };
    const dimension = (greatestChange?.[1] ?? topChanges?.[2])?.startsWith('categor') ? 'category' : 'merchant';
    const change = greatestChange?.[2] ?? greatestChange?.[3] ?? greatestChange?.[4] ?? topChanges?.[3];
    const direction = change === 'less' || change?.startsWith('decreas') ? 'decrease' : 'increase';
    return { question: { kind: 'change-rank', period: 'compare', limit, dimension, direction, ...scopeDetails } };
  }

  if (/^(?:(?:show|compare) )?(?:money in and out|cash inflows and outflows|how much money came in and (?:went )?out)$/.test(question)) {
    return period === 'compare' ? { error: unsupported('Compare one flow at a time', 'Ask how money in or money out changed between the periods.') }
      : { question: { kind: 'movement', period, ...scopeDetails } };
  }
  const expenseEntries = expenseEntriesRequest.exec(question);
  if (expenseEntries) {
    if (period === 'compare' || (expenseEntries[1] && expenseEntries[2])) return { error: unknownQuestion() };
    const count = expenseEntries[1] ?? expenseEntries[2];
    const limit = count ? rankLimit(count) : /(?:purchase|expense|entry|charge)$/.test(question) ? 1 : 5;
    if (limit < 1 || limit > 10) return { error: unsupported('Choose a shorter ranking', 'Ask for between 1 and 10 expense entries.') };
    const purchasesOnly = /(?:purchases?|charges?)$/.test(question);
    return { question: { kind: 'expense-entries', period, limit, purchasesOnly, ...scopeDetails } };
  }

  const rank = rankRequest.exec(question);
  if (rank) {
    if (period === 'compare') return { error: unknownQuestion() };
    const limit = rankLimit(rank[1]);
    if (limit < 1 || limit > 10) return { error: longerRanking() };
    const dimension = (rank[2] ?? rank[3] ?? rank[4])!.startsWith('categor') ? 'category' : 'merchant';
    return { question: { kind: 'rank', dimension, limit, period, ...scopeDetails } };
  }

  const merchantOrCategory = entityRequest.exec(question);
  if (merchantOrCategory) {
    const [, intent, relation, name] = merchantOrCategory;
    const named = parseExpenseEntity({ dimension: entityDimension(relation!), name: name! }, periods, Boolean(account));
    if (named.error) return { error: named.error };
    const metric = /refunds|expense credits/.test(intent!) ? 'credits' : 'spending';
    return { question: { kind: 'metric', metric, entity: named.entity, period, ...scopeDetails } };
  }

  const direct = new Map<string, Metric>([
    ['how much did i spend', 'spending'], ['what did i spend', 'spending'], ['did i spend more', 'spending'],
    ['did i spend less', 'spending'], ['how much did i pay', 'spending'],
    ['how much did i earn', 'income'], ['did i earn more', 'income'], ['how much income did i have', 'income'],
    ['did i earn less', 'income'],
    ['how much did i save', 'cashFlow'], ['did i save more', 'cashFlow'], ['how much money did i have left', 'cashFlow'],
    ['did i save less', 'cashFlow'],
    ['how much did i get in refunds', 'credits'], ['how much was refunded', 'credits'],
    ['how much money came in', 'inflow'], ['how much came in', 'inflow'],
    ['how much money went out', 'outflow'], ['how much went out', 'outflow'],
  ]);
  const metric = direct.get(question) ?? identifyMetric(question
    .replace(/^(?:what (?:was|is)|show(?: me)?|tell me|compare)\s+/, '')
    .replace(/^how does (.+) compare$/, '$1')
    .replace(/^(?:my|the) /, ''));
  if (/^(?:how much did i transfer|show (?:my )?transfers|(?:what (?:is|was) )?(?:my |the )?(?:account |checking |savings )?balance)\b/.test(question)) {
    return { error: unsupported('Use Activity or Accounts', 'Activity shows transfers. Accounts shows current balances. Ask uses posted income, expenses, and credits in this report.') };
  }
  return metric ? { question: { kind: 'metric', metric, period, ...scopeDetails } } : { error: unknownQuestion() };
}

function groups(data: AskPeriod, dimension: Dimension) {
  return data[dimension];
}

/** Use the same category breakdown to partition posted contributing rows exactly. */
export function makeAskPeriod(input: Pick<AskPeriod, 'range' | 'accountLabels' | 'posted' | 'category' | 'merchant'>): AskPeriod {
  const expenses = new Set(input.category.flatMap((row) => row.transactions.map(({ id }) => id)));
  const posted = input.posted.filter(({ amount_cents }) => amount_cents !== 0);
  return {
    ...input, posted,
    income: posted.filter(({ id }) => !expenses.has(id)),
    expenses: posted.filter(({ id }) => expenses.has(id)),
  };
}

function filterAskPeriod(period: AskPeriod, include: (transaction: TransactionView) => boolean, range = period.range): AskPeriod {
  const filterGroups = (groups: AskExpenseGroup[]) => groups.flatMap((group) => {
    const transactions = group.transactions.filter(include);
    return transactions.length ? [{ ...group, transactions }] : [];
  });
  // The posted rows have already passed split-parent checks in the full report.
  return {
    ...period, range, posted: period.posted.filter(include), income: period.income.filter(include), expenses: period.expenses.filter(include),
    category: filterGroups(period.category), merchant: filterGroups(period.merchant),
  };
}

function askPeriodWithin(period: AskPeriod, range: DateRange) {
  return filterAskPeriod(period, ({ date }) => range.start <= date && date <= range.end, range);
}

function containsDates(period: AskPeriod, range: DateRange) {
  return coversAskDates(period.range, range);
}

const categoryWordForms = new Map([
  ['restaurant', 'restaurants'], ['restaurants', 'restaurant'], ['grocery', 'groceries'], ['groceries', 'grocery'],
]);

function resolveEntity(context: AskContext, query: ExpenseQuery, periods: AskPeriod[], range: DateRange, comparison?: ComparisonDates) {
  const requested = query.entity!;
  const dimensions: Dimension[] = requested.dimension === 'either' ? ['category', 'merchant'] : [requested.dimension];
  const unique = new Map<string, { id: string; label: string; dimension: Dimension; aliases: Set<string> }>();
  for (const period of periods) {
    for (const dimension of dimensions) {
      for (const row of groups(period, dimension)) {
        if (query.kind === 'purchase-pattern' && row.id === 'uncategorized') continue;
        const key = `${dimension}:${row.id}`;
        const entry = unique.get(key) ?? { id: row.id, label: row.label, dimension, aliases: new Set<string>() };
        entry.aliases.add(row.label);
        unique.set(key, entry);
      }
    }
  }
  // Keep stable IDs across renames within the complete report windows used for matching.
  for (const period of [context.previous, context.current]) {
    if (!period) continue;
    for (const dimension of dimensions) {
      for (const { id, label } of groups(period, dimension)) {
        const entry = unique.get(`${dimension}:${id}`);
        if (entry) { entry.label = label; entry.aliases.add(label); }
      }
    }
  }
  const phrase = normalize(requested.name);
  const all = [...unique.values()];
  const exact = all.filter(({ aliases }) => [...aliases].some((label) => normalize(label) === phrase));
  const scopedCategory = query.kind === 'spending-drivers' && requested.dimension === 'category';
  const alternate = scopedCategory && !requested.exact ? categoryWordForms.get(phrase) : undefined;
  const words = (text: string) => normalize(text).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const fragment = words(phrase);
  const matches = alternate ? all.filter(({ aliases }) => [...aliases].some((label) => [phrase, alternate].includes(normalize(label))))
    : scopedCategory || exact.length || requested.exact || fragment.length < 3 ? exact
      : all.filter(({ aliases }) => [...aliases].some((label) => ` ${words(label)} `.includes(` ${fragment} `)));
  if (matches.length === 1) return { entry: matches[0]! };
  if (!matches.length) {
    return { error: unsupported('No matching name in this report', `Use a merchant or category from the selected dates, filters, and ${context.currency} activity.`) };
  }
  const choices = [...new Set(matches.map(({ label, dimension }) => `${label} (${dimension})`))].slice(0, 4);
  const actions = matches.flatMap((entry) => {
    if (entry.label.includes('"') || all.some((other) => other !== entry && other.dimension === entry.dimension &&
      [...other.aliases].some((label) => normalize(label) === normalize(entry.label)))) return [];
    const specific = { ...query, entity: { dimension: entry.dimension, name: entry.label, exact: true } };
    const relation = entry.dimension === 'category' ? 'on' : 'at';
    const scopedAccount = promptAccount(query.account);
    if (scopedAccount === null) return [];
    const question = comparison ? comparativePrompt(specific, comparison)
      : query.kind === 'metric' ? `${query.metric === 'credits' ? 'Refunds' : 'Spending'} ${relation} "${entry.label}"${scopedAccount} from ${range.start} to ${range.end}`
        : query.kind === 'spending-rate' ? `How much did I spend per ${query.interval}${query.includeOverall ? ', including' : ''} ${relation} "${entry.label}"${scopedAccount} from ${range.start} to ${range.end}` : null;
    return question && question.length <= MAX_MINTEA_QUESTION_LENGTH
      ? [{ label: `${entry.label} (${entry.dimension})`, question }] : [];
  }).slice(0, 4);
  return { error: unsupported('Which one did you mean?', choices.length > 1
    ? `Try a more specific name. Matching entries include ${choices.join(', ')}.`
    : 'Several entries share that name. Narrow the report filters, then try again.', actions) };
}

function measure(period: AskPeriod, metric: Metric, entity?: { id: string; dimension: Dimension }) {
  const entityRows = entity ? period[entity.dimension].find(({ id }) => id === entity.id)?.transactions ?? [] : null;
  if (metric === 'credits') {
    const transactions = (entityRows ?? period.expenses).filter(({ amount_cents }) => amount_cents > 0);
    return { value: sumSigned(transactions), transactions };
  }
  if (metric === 'spending') return entityRows
    ? { value: sumSigned(entityRows, -1), transactions: entityRows }
    : { value: sumSigned(period.expenses, -1), transactions: period.expenses };
  if (metric === 'income') return { value: sumSigned(period.income), transactions: period.income };
  if (metric === 'inflow' || metric === 'outflow') {
    const sign = metric === 'inflow' ? 1 : -1;
    const transactions = period.posted.filter(({ amount_cents }) => metric === 'inflow' ? amount_cents > 0 : amount_cents < 0);
    return { value: sumSigned(transactions, sign), transactions };
  }
  const net = sumSigned(period.posted);
  if (metric === 'savingsRate') {
    const income = sumSigned(period.income);
    const value = !Number.isSafeInteger(net) || !Number.isSafeInteger(income) ? Number.NaN : income > 0 ? net / income : null;
    return { value, transactions: period.posted };
  }
  return { value: net, transactions: period.posted };
}

function netCredits(transactions: readonly TransactionView[]) {
  return sumSigned(transactions.filter(({ amount_cents }) => amount_cents > 0));
}

function sumSignedExact(transactions: readonly TransactionView[]) {
  let sum = 0n;
  for (const { amount_cents } of transactions) {
    if (!Number.isSafeInteger(amount_cents)) return null;
    sum += BigInt(amount_cents);
  }
  return sum;
}

function sumSigned(transactions: readonly TransactionView[], sign: 1 | -1 = 1) {
  const exact = sumSignedExact(transactions);
  const cents = exact === null ? Number.NaN : Number(exact * BigInt(sign));
  return Number.isSafeInteger(cents) ? cents : Number.NaN;
}

function roundedSpendingRate(net: bigint, days: number, interval: SpendingRate): number | null {
  const divisor = BigInt(days);
  const magnitude = (net < 0n ? -net : net) * (interval === 'week' ? 7n : 1n);
  // Round the exact fraction once, with half cents rounded away from zero.
  const cents = Number((magnitude + divisor / 2n) / divisor * (net < 0n ? -1n : 1n));
  return Number.isSafeInteger(cents) ? cents : null;
}

function isWeekend(timestamp: number) {
  const day = new Date(timestamp).getUTCDay();
  return day === 0 || day === 6;
}

function calendarCounts(range: DateRange) {
  const total = duration(range) / DAY_MS + 1;
  let weekend = Math.floor(total / 7) * 2;
  const start = Date.parse(range.start);
  for (let day = 0; day < total % 7; day++) if (isWeekend(start + day * DAY_MS)) weekend++;
  return { total, weekend, weekday: total - weekend };
}

function spendingRateAnswer(main: AskPeriod, query: Extract<AskQuestion, { kind: 'spending-rate' }>, context: AskContext,
  nameSource: AskPeriod, partialDay: string,
): AskAnswer {
  const resolved = query.entity ? resolveEntity(context, query, [nameSource], main.range) : null;
  if (resolved?.error) return resolved.error;
  const entity = resolved?.entry;
  const days = calendarCounts(main.range).total;
  const rateLabel = `per ${query.interval}`;
  const label = entity && !query.includeOverall ? `Average net spending ${rateLabel} · ${entity.label}` : `Average net spending ${rateLabel}`;
  const selectedRows = entity ? main[entity.dimension].find(({ id }) => id === entity.id)?.transactions ?? [] : main.expenses;
  const entries = entity && query.includeOverall ? [
    { label: `All spending ${rateLabel}`, transactions: main.expenses },
    { label: `${entity.label} ${rateLabel}`, transactions: selectedRows },
  ] : [{ label, transactions: selectedRows }];
  const figures = entries.map(({ label, transactions }): AnswerFigure => {
    const signed = sumSignedExact(transactions);
    return { label, unit: 'currency', value: signed === null ? null : roundedSpendingRate(-signed, days, query.interval) };
  });
  if (figures.some(({ value }) => value === null)) return unsupportedRange();
  const basis = query.interval === 'week' ? ' The weekly amount is seven days at that rate.' : '';
  return {
    status: 'answer', title: label, requestedRange: main.range, figures,
    note: `Net spending after credits and refunds across ${days} completed ${days === 1 ? 'day' : 'days'}, including days with no spending.${basis}${partialDay}`,
    evidence: entries.map(({ label, transactions }) => ({ label, range: main.range, transactions })),
  };
}

function spendingByDayAnswer(main: AskPeriod, partialDay: string): AskAnswer {
  const days = calendarCounts(main.range);
  if (!days.weekend || !days.weekday) return unsupported('Choose dates with weekdays and weekends',
    'A weekday and weekend comparison needs at least one completed day of each kind.');
  const figures: AnswerFigure[] = [];
  const evidence: AnswerEvidence[] = [];
  const emptyGroups: string[] = [];
  for (const kind of ['weekend', 'weekday'] as const) {
    const label = kind === 'weekend' ? 'Weekends' : 'Weekdays';
    const subset = filterAskPeriod(main, ({ date }) => isWeekend(Date.parse(date)) === (kind === 'weekend'));
    const signed = sumSignedExact(subset.expenses);
    const rate = signed === null ? null : roundedSpendingRate(-signed, days[kind], 'day');
    if (rate === null) return unsupportedRange();
    figures.push({ label: `${label} · net spending per day`, unit: 'currency', value: rate });
    evidence.push({ label: `${label} · all expenses and credits`, range: main.range, transactions: subset.expenses });
    let leading: { group: AskExpenseGroup; cents: bigint } | undefined;
    let tied = false;
    for (const group of subset.category) {
      const signed = sumSignedExact(group.transactions);
      if (signed === null) return unsupportedRange();
      if (signed >= 0n) continue;
      const cents = -signed;
      if (!leading || cents > leading.cents) {
        leading = { group, cents };
        tied = false;
      } else if (cents === leading.cents) {
        tied = true;
        if (group.label.localeCompare(leading.group.label) < 0) leading = { group, cents };
      }
    }
    if (leading) {
      const leader = `${label} · ${leading.group.label}${tied ? ' (tied for largest)' : ''}`;
      const rate = roundedSpendingRate(leading.cents, days[kind], 'day');
      if (rate === null) return unsupportedRange();
      figures.push({ label: `${leader} per day`, unit: 'currency', value: rate });
      evidence.push({ label: leader, range: main.range, transactions: leading.group.transactions });
    } else emptyGroups.push(`${label} had no category with positive net spending.`);
  }
  const absent = emptyGroups.length ? ` ${emptyGroups.join(' ')}` : '';
  const dayCount = `${days.weekend} weekend ${days.weekend === 1 ? 'day' : 'days'} and ${days.weekday} ${days.weekday === 1 ? 'weekday' : 'weekdays'}`;
  return {
    status: 'answer', title: 'Weekend and weekday spending', requestedRange: main.range, figures, evidence,
    note: `Compared per completed day after credits and refunds. Includes ${dayCount}, even with no spending. Shows the largest category in each group.${absent}${partialDay}`,
  };
}

function isPurchaseDebit({ amount_cents, plaid_split_adjustment }: TransactionView) {
  // A bank adjustment reconciles an existing split, even when it reduces a refund.
  return amount_cents < 0 && !plaid_split_adjustment;
}

function purchaseDayDataStatus(period: AskPeriod, range: DateRange) {
  const inRange = ({ date }: TransactionView) => range.start <= date && date <= range.end;
  if (period.expenses.some((row) => inRange(row) && !row.plaid_split_adjustment && !Number.isSafeInteger(row.amount_cents))) return 'unreadable';
  let adjustments = false;
  for (const row of period.posted) {
    if (!inRange(row)) continue;
    if (row.plaid_split_adjustment) adjustments = true;
    else if (Number.isSafeInteger(row.amount_cents)) return 'ready';
  }
  return adjustments ? 'adjustments' : 'empty';
}

function longestPurchaseGap(range: DateRange, purchaseDates: ReadonlySet<string>) {
  const afterEnd = Date.parse(range.end) + DAY_MS;
  const sortedDays = [...purchaseDates].sort().map((date) => Date.parse(date));
  let start = Date.parse(range.start);
  let longest = { start, end: start, length: 0, ties: 0 };
  for (const nextPurchase of [...sortedDays, afterEnd]) {
    const length = (nextPurchase - start) / DAY_MS;
    if (length > longest.length) longest = { start, end: nextPurchase - DAY_MS, length, ties: 1 };
    else if (length > 0 && length === longest.length) longest.ties++;
    start = nextPurchase + DAY_MS;
  }
  return longest;
}

function purchaseDaysAnswer(main: AskPeriod, view: PurchaseDayView, partialDay: string): AskAnswer {
  const dataStatus = purchaseDayDataStatus(main, main.range);
  if (dataStatus === 'unreadable') return unsupportedRange();
  if (dataStatus === 'adjustments') return unsupported('Only bank adjustments match',
    'Change the filters to include the original purchases or refunds before counting days.');
  if (dataStatus === 'empty') return unsupported('No posted activity in these dates',
    'Choose completed dates with posted activity under the current report filters.');

  const transactions = main.expenses.filter(isPurchaseDebit);
  const purchaseDates = new Set(transactions.map(({ date }) => date));
  const total = duration(main.range) / DAY_MS + 1;
  const withPurchases = { label: 'Days with recorded purchases', unit: 'count' as const, value: purchaseDates.size };
  const withoutPurchases = { label: 'Days with no recorded purchases', unit: 'count' as const, value: total - purchaseDates.size };
  const totalDays = { label: 'Completed days', unit: 'count' as const, value: total };
  const gap = view === 'longest-gap' ? longestPurchaseGap(main.range, purchaseDates) : null;
  const primary: AnswerFigure = gap ? { label: 'Consecutive days', unit: 'count', value: gap.length }
    : view === 'with-purchases' ? withPurchases : withoutPurchases;
  const title = gap ? 'Longest stretch without recorded purchases' : primary.label;
  const active = { ...withPurchases, label: 'Days with purchases' };
  const quiet = { ...withoutPurchases, label: 'Days without purchases' };
  const breakdown = gap ? [active, quiet, totalDays] : [view === 'with-purchases' ? quiet : active, totalDays];
  const longestGap = gap?.length ? {
    range: { start: new Date(gap.start).toISOString().slice(0, 10), end: new Date(gap.end).toISOString().slice(0, 10) },
    occurrences: gap.ties,
  } : undefined;
  const explanation = gap?.length === 0 ? 'Every completed day had a recorded purchase.'
    : 'Each day with a posted purchase counts once, even after a refund.';
  const corrections = main.expenses.some((row) => row.plaid_split_adjustment) ? ' Bank adjustments are excluded.' : '';
  return {
    status: 'answer', title, requestedRange: main.range, figures: [primary], breakdown, longestGap,
    note: `${explanation}${corrections} Cash spending may be missing.${partialDay ? ' Today and future dates are excluded.' : ''}`,
    evidence: [{ label: 'Posted expense debits', range: main.range, transactions }],
  };
}

function exactFigure(value: number | null, unit: AnswerFigure['unit']) {
  return value === null || (unit === 'currency' ? Number.isSafeInteger(value) : Number.isFinite(value));
}

function centsDifference(current: number, prior: number) {
  if (!Number.isSafeInteger(current) || !Number.isSafeInteger(prior)) return Number.NaN;
  const difference = Number(BigInt(current) - BigInt(prior));
  return Number.isSafeInteger(difference) ? difference : Number.NaN;
}

type ChangeRank = Extract<AskQuestion, { kind: 'change-rank' }>;

function groupChanges(dimension: Dimension, main: AskPeriod, prior: AskPeriod, includeUnnamed = false) {
  const currentGroups = new Map(main[dimension].map((row) => [row.id, row]));
  const priorGroups = new Map(prior[dimension].map((row) => [row.id, row]));
  const named = (id: string) => includeUnnamed || dimension !== 'merchant' || id !== 'uncategorized';
  const changed = [...new Set([...currentGroups.keys(), ...priorGroups.keys()])].filter(named).map((id) => {
    const current = currentGroups.get(id);
    const earlier = priorGroups.get(id);
    const currentCents = sumSigned(current?.transactions ?? [], -1);
    const priorCents = sumSigned(earlier?.transactions ?? [], -1);
    return { id, label: (current ?? earlier)!.label, currentCents, priorCents, differenceCents: centsDifference(currentCents, priorCents) };
  });
  return { changed, currentGroups, priorGroups, named };
}

function rankChanges(query: ChangeRank, main: AskPeriod, prior: AskPeriod, mainLabel: string, priorLabel: string): AskAnswer {
  const { changed, currentGroups, priorGroups, named } = groupChanges(query.dimension, main, prior);
  if (changed.some(({ differenceCents }) => !Number.isSafeInteger(differenceCents))) return unsupportedRange();
  const sign = query.direction === 'increase' ? 1 : -1;
  const ranking = changed
    .filter(({ differenceCents }) => differenceCents * sign > 0)
    .sort((a, b) => (b.differenceCents - a.differenceCents) * sign || a.label.localeCompare(b.label) || a.id.localeCompare(b.id))
    .slice(0, query.limit);
  const labelCounts = new Map<string, number>();
  for (const { label } of ranking) labelCounts.set(normalize(label), (labelCounts.get(normalize(label)) ?? 0) + 1);
  const changes = ranking.map((row, index) => labelCounts.get(normalize(row.label))! > 1
    ? { ...row, label: `${index + 1}. ${row.label}` } : row);
  const evidence = changes.length ? changes.flatMap(({ id, label }) => [
    { label: `${label} · ${mainLabel}`, range: main.range, transactions: currentGroups.get(id)?.transactions ?? [] },
    { label: `${label} · ${priorLabel}`, range: prior.range, transactions: priorGroups.get(id)?.transactions ?? [] },
  ]) : [
    { label: mainLabel, range: main.range, transactions: main[query.dimension].filter(({ id }) => named(id)).flatMap(({ transactions }) => transactions) },
    { label: priorLabel, range: prior.range, transactions: prior[query.dimension].filter(({ id }) => named(id)).flatMap(({ transactions }) => transactions) },
  ];
  const comparison = { current: main.range, prior: prior.range };
  const note = changes.length
    ? 'Change in net spending after credits and refunds. An entry with no activity in a period counts as zero.'
    : `No ${query.dimension === 'category' ? 'categories' : 'named merchants'} had a net spending ${query.direction} across these dates.`;
  return {
    status: 'answer', title: `Largest spending ${query.direction}s by ${query.dimension}`,
    note: comparisonNote(note, comparison),
    comparison,
    figures: changes.map(({ label, differenceCents }) => ({ label, unit: 'currency', value: differenceCents, signed: true })),
    changes, evidence,
  };
}

function spendingChanges(main: AskPeriod, prior: AskPeriod, mainLabel: string, priorLabel: string,
  entity?: { dimension: Dimension; label: string }): AskAnswer {
  const dimension = entity?.dimension === 'category' ? 'merchant' : 'category';
  const { changed, currentGroups, priorGroups } = groupChanges(dimension, main, prior, true);
  const currentCents = sumSigned(main.expenses, -1);
  const priorCents = sumSigned(prior.expenses, -1);
  const differenceCents = centsDifference(currentCents, priorCents);
  if (!Number.isSafeInteger(differenceCents) || changed.some((row) => !Number.isSafeInteger(row.differenceCents))) {
    return unsupportedRange();
  }

  const names = new Map<string, number>();
  for (const { label } of changed) names.set(normalize(label), (names.get(normalize(label)) ?? 0) + 1);
  const drivers: SpendingDriver[] = changed.filter((row) => row.differenceCents !== 0).map((row) => {
    const current = currentGroups.get(row.id);
    const earlier = priorGroups.get(row.id);
    const groupLabel = (current ?? earlier)?.groupLabel;
    return {
      ...row,
      label: groupLabel && names.get(normalize(row.label))! > 1 ? `${row.label} · ${groupLabel}` : row.label,
      evidence: [
        { label: 'First period', range: main.range, transactions: current?.transactions ?? [] },
        { label: 'Comparison', range: prior.range, transactions: earlier?.transactions ?? [] },
      ],
    };
  });
  function byDirection(sign: 1 | -1): SpendingDriverGroup {
    const rows = drivers.filter((row) => row.differenceCents * sign > 0).sort((a, b) =>
      (b.differenceCents - a.differenceCents) * sign || a.label.localeCompare(b.label) || a.id.localeCompare(b.id));
    const sumChanges = (entries: SpendingDriver[]) => Number(entries.reduce((sum, row) => sum + BigInt(row.differenceCents), 0n));
    const remaining = rows.slice(INITIAL_SPENDING_DRIVERS);
    return { leading: rows.slice(0, INITIAL_SPENDING_DRIVERS), remaining, remainingCents: sumChanges(remaining), totalCents: sumChanges(rows) };
  }
  const increases = byDirection(1);
  const decreases = byDirection(-1);
  if (!Number.isSafeInteger(increases.totalCents) || !Number.isSafeInteger(decreases.totalCents)) return unsupportedRange();
  if (increases.totalCents + decreases.totalCents !== differenceCents) {
    return unsupported('Spending detail unavailable', `Refresh Reports to reconcile the ${dimension} totals with the posted entries.`);
  }
  const comparison = { current: main.range, prior: prior.range };
  const group = dimension === 'merchant' ? 'Merchant' : 'Category';
  const detail = drivers.length ? `${group} changes add up to the net difference after refunds and other expense credits.`
    : `Net spending by ${dimension} was the same in both periods, after refunds and other expense credits.`;
  const trend = differenceCents > 0 ? 'Net spending was higher. ' : differenceCents < 0 ? 'Net spending was lower. ' : 'Net spending was unchanged. ';
  return {
    status: 'answer', title: entity ? `Net spending change · ${entity.label} (${entity.dimension})` : 'Net spending change by category', comparison,
    note: comparisonNote(entity && drivers.length ? `${trend}${detail}` : detail, comparison),
    figures: [
      { label: mainLabel, unit: 'currency', value: currentCents },
      { label: priorLabel, unit: 'currency', value: priorCents },
      { label: 'Net change', unit: 'currency', value: differenceCents, signed: true },
    ],
    spendingDrivers: { dimension, increases, decreases },
    evidence: [
      { label: mainLabel, range: main.range, transactions: main.expenses },
      { label: priorLabel, range: prior.range, transactions: prior.expenses },
    ],
  };
}

function merchantPurchases(period: AskPeriod) {
  const merchants = new Map<string, { label: string; debits: TransactionView[]; purchases: Map<string, TransactionView[]> }>();
  for (const { id, label, transactions } of period.merchant) {
    if (id === 'uncategorized') continue;
    const debits = transactions.filter(isPurchaseDebit);
    if (!debits.length) continue;
    const purchases = new Map<string, TransactionView[]>();
    for (const row of debits) {
      // Reports has already verified the split parent and applied all filters.
      const key = row.parent_id ?? row.id;
      const purchase = purchases.get(key);
      if (purchase) purchase.push(row);
      else purchases.set(key, [row]);
    }
    merchants.set(id, { label, debits, purchases });
  }
  return merchants;
}

type MerchantPurchases = ReturnType<typeof merchantPurchases>;
type PatternQuestion = Extract<AskQuestion, { kind: 'purchase-pattern' }>;

function purchaseFrequency(
  current: MerchantPurchases, previous: MerchantPurchases, comparison: ComparisonDates, direction: 1 | -1,
) {
  const rows: PurchasePatternRow[] = [];
  for (const id of new Set([...current.keys(), ...previous.keys()])) {
    const first = current.get(id);
    const earlier = previous.get(id);
    const firstCount = first?.purchases.size ?? 0;
    const earlierCount = earlier?.purchases.size ?? 0;
    if ((firstCount - earlierCount) * direction <= 0) continue;
    rows.push({ id, label: (first ?? earlier)!.label, current: firstCount, previous: earlierCount, evidence: [
      { label: 'First period', range: comparison.current, transactions: first?.debits ?? [] },
      { label: 'Earlier period', range: comparison.prior, transactions: earlier?.debits ?? [] },
    ] });
  }
  return rows.sort((a, b) => (b.current - b.previous - (a.current - a.previous)) * direction ||
    a.label.localeCompare(b.label) || a.id.localeCompare(b.id)).slice(0, PATTERN_LIMIT);
}

function largerPurchases(current: MerchantPurchases, previous: MerchantPurchases, comparison: ComparisonDates) {
  const rows: PurchasePatternRow[] = [];
  let comparisons = 0;
  for (const [merchantId, { label, purchases }] of current) {
    const earlier = previous.get(merchantId);
    if (!earlier || earlier.purchases.size < MIN_COMPARISON_PURCHASES) continue;
    const amounts = [...earlier.purchases.values()].map((entries) => sumSigned(entries, -1));
    if (amounts.some((cents) => !Number.isSafeInteger(cents))) return null;
    const high = Math.max(...amounts);
    comparisons += 1;
    for (const [id, entries] of purchases) {
      const cents = sumSigned(entries, -1);
      if (!Number.isSafeInteger(cents)) return null;
      if (cents <= high) continue;
      const date = entries[0]!.date;
      rows.push({ id: JSON.stringify([merchantId, id]), label, date, current: cents, previous: high, evidence: [
        { label: 'Purchase entries', range: { start: date, end: date }, transactions: entries },
        { label: `${earlier.purchases.size} earlier purchases`, range: comparison.prior, transactions: earlier.debits },
      ] });
    }
  }
  rows.sort((a, b) => (b.current - b.previous) - (a.current - a.previous) ||
    b.current - a.current || b.date!.localeCompare(a.date!) || a.id.localeCompare(b.id));
  return { rows: rows.slice(0, PATTERN_LIMIT), comparisons };
}

function duration({ start, end }: DateRange) {
  return Date.parse(end) - Date.parse(start);
}

function comparePurchasePattern(query: PatternQuestion, main: AskPeriod, prior: AskPeriod, context: AskContext): AskAnswer {
  if (prior.range.end >= main.range.start) {
    return unsupported('Choose an earlier comparison period', 'For purchase patterns, put the more recent dates first.');
  }
  const comparison = { current: main.range, prior: prior.range };
  if (duration(main.range) !== duration(prior.range)) {
    const shorter = Math.min(duration(main.range), duration(prior.range));
    const firstDays = ({ start }: DateRange) => ({ start, end: new Date(Date.parse(start) + shorter).toISOString().slice(0, 10) });
    const current = firstDays(main.range);
    const earlier = firstDays(prior.range);
    const question = context.today ? comparativePrompt(query, { current, prior: earlier }) : null;
    return unsupported('Compare the same number of days', question
      ? `Compare ${rangeLabel(current)} with ${rangeLabel(earlier)} for equal-length periods.`
      : 'Choose two date ranges of the same length.', question ? [{ label: 'Compare equal-length dates', question }] : undefined);
  }

  const current = merchantPurchases(main);
  const previous = merchantPurchases(prior);
  const summary = { status: 'answer' as const, comparison, figures: [], evidence: [] };
  const debitsNote = 'Uses posted expense debits. Matching split allocations count as one purchase per merchant. Refunds and bank split adjustments are excluded.';
  if (query.entity) {
    const resolved = resolveEntity(context, query, [main, prior], main.range, comparison);
    if (resolved.error) return resolved.error;
    const { id, label } = resolved.entry!;
    const first = current.get(id);
    const earlier = previous.get(id);
    const firstCount = first?.purchases.size ?? 0;
    const earlierCount = earlier?.purchases.size ?? 0;
    const change = firstCount - earlierCount;
    const trend = change === 0 ? 'The purchase count was the same in both periods.'
      : `There were ${change > 0 ? 'more' : 'fewer'} recorded purchases in the first period.`;
    return { ...summary, title: `Purchase count · ${label}`, note: `${trend} ${debitsNote}`,
      figures: [
        { label: 'First period', unit: 'count', value: firstCount },
        { label: 'Earlier period', unit: 'count', value: earlierCount },
        { label: 'Change in purchases', unit: 'count', value: change, signed: true },
      ],
      evidence: [
        { label: 'First period', range: main.range, transactions: first?.debits ?? [] },
        { label: 'Earlier period', range: prior.range, transactions: earlier?.debits ?? [] },
      ],
    };
  }
  if (query.pattern !== 'larger-purchases') {
    const more = query.pattern === 'more-often';
    const rows = purchaseFrequency(current, previous, comparison, more ? 1 : -1);
    const change = more ? 'more' : 'fewer';
    return { ...summary, title: more ? 'Merchants with more purchases' : 'Merchants with fewer purchases',
      note: rows.length ? `Up to ${PATTERN_LIMIT} named merchants by the largest change in purchase count. ${debitsNote}`
        : `No named merchants had ${change} purchases in the first period. ${debitsNote}`,
      purchasePatterns: { unit: 'count', rows },
    };
  }

  const result = largerPurchases(current, previous, comparison);
  if (!result) return unsupportedRange();
  const { rows, comparisons } = result;
  const rule = `A merchant needs at least ${MIN_COMPARISON_PURCHASES} purchases in the earlier period. Amounts sum matching split debits and exclude refunds and bank split adjustments.`;
  const note = !comparisons ? `No named merchant with a current purchase had enough earlier purchases to compare. ${rule}`
    : rows.length ? `Up to ${PATTERN_LIMIT} purchases that exceeded the earlier high at the same merchant. ${rule}`
    : `No purchase exceeded the earlier high among the merchants with enough purchase history. ${rule}`;
  return { ...summary, title: 'Purchases above the earlier high', note, purchasePatterns: { unit: 'currency', rows } };
}

function rangeLabel(range: DateRange) {
  return range.start === range.end ? range.start : `${range.start} through ${range.end}`;
}

function comparisonNote(note: string, comparison: ComparisonDates | undefined) {
  if (!comparison) return note;
  return duration(comparison.current) === duration(comparison.prior) ? note : `${note} The periods cover different numbers of days.`;
}

function promptAccount(name: string | undefined) {
  return name?.includes('"') ? null : name ? ` in account "${name}"` : '';
}

function promptEntity(entity: ExpenseEntity) {
  if (entity.name.includes('"')) return null;
  const relation = entity.dimension === 'merchant' ? 'at' : entity.dimension === 'category' ? 'on' : 'for';
  return `${relation} ${entity.exact ? `"${entity.name}"` : entity.name}`;
}

function comparativePrompt(query: AskQuestion, { current, prior }: ComparisonDates): string | null {
  if (query.kind === 'rank' || query.kind === 'currency' || query.kind === 'movement' || query.kind === 'expense-entries' ||
    query.kind === 'spending-rate' || query.kind === 'spending-by-day' || query.kind === 'purchase-days') return null;
  let prompt = 'Compare totals';
  if (query.kind === 'metric') {
    const entity = query.entity;
    prompt = `Compare ${labels[query.metric].toLowerCase()}`;
    if (entity) {
      const subject = promptEntity(entity);
      if (!subject) return null;
      prompt = `Compare ${query.metric === 'credits' ? 'refunds' : 'spending'} ${subject}`;
    }
  } else if (query.kind === 'change-rank') {
    prompt = `Top ${query.limit} ${query.dimension} spending ${query.direction}s`;
  } else if (query.kind === 'spending-drivers') {
    const entity = query.entity;
    const subject = entity ? promptEntity(entity) : '';
    if (subject === null) return null;
    prompt = subject ? `Explain the change in spending ${subject}` : SPENDING_CHANGE_PROMPT;
  } else if (query.kind === 'purchase-pattern') {
    const entity = query.entity;
    const subject = entity ? promptEntity(entity) : '';
    if (subject === null) return null;
    prompt = subject ? `Did I shop ${subject} ${query.pattern === 'less-often' ? 'less' : 'more'} often` : patternPrompts[query.pattern].replace(/\?$/, '');
  }
  const account = promptAccount(query.account);
  if (account === null) return null;
  const question = `${prompt}${account} from ${current.start} to ${current.end} vs from ${prior.start} to ${prior.end}`;
  return question.length <= MAX_MINTEA_QUESTION_LENGTH ? question : null;
}

function alternativeLastMonth(query: AskQuestion, context: AskContext, main: AskPeriod, full: DateRange): AskAnswer {
  const today = context.today;
  if (today && main.range.start === today.slice(0, 7) + '-01' && main.range.end === today) {
    const candidate = full.start.slice(0, 8) + today.slice(8);
    const end = candidate < full.end ? candidate : full.end;
    const prior = { start: full.start, end };
    if ([context.current, context.previous].some((period) => period && containsDates(period, prior))) {
      const question = comparativePrompt(query, { current: main.range, prior });
      if (question) return unsupported(
        'Last month isn’t fully loaded',
        `The full calendar month is ${rangeLabel(full)}. You can compare with the loaded dates ${rangeLabel(prior)} instead.`,
        [{ label: 'Compare matching dates', question }],
      );
    }
  }
  return unsupported('Last month isn’t fully loaded',
    `Load ${rangeLabel(full)} in Reports, or ask about the selected and previous periods.`);
}

const unsupportedRange = () => unsupported(
  'The amount exceeds the supported range',
  'Try narrowing the dates or filters to answer using exact amounts.',
);

export function suggestAskQuestions(context: AskContext, draft = ''): AnswerChoice[] {
  const { current, previous, today } = context;
  const canCompare = previous && (previous.range.end < current.range.start || current.range.end < previous.range.start);
  const choices: AnswerChoice[] = [
    { label: 'Spending this period', question: 'How much did I spend?' },
    { label: 'Money in and out', question: 'How much money came in and went out?' },
  ];
  if (current.expenses.some(isPurchaseDebit)) {
    choices.push({ label: 'Largest expenses', question: 'What were my three largest purchases?' });
  }
  if (current.merchant.some(({ id, transactions }) => id !== 'uncategorized' && transactions.some(({ amount_cents }) => amount_cents < 0))) {
    choices.push({ label: 'Top merchants', question: 'What were my top three merchants?' });
  }
  if (canCompare) {
    choices.unshift({ label: 'What changed my spending?', question: SPENDING_CHANGE_PROMPT });
    if (previous.range.end < current.range.start && duration(current.range) === duration(previous.range)) {
      const first = merchantPurchases(current);
      const earlier = merchantPurchases(previous);
      const countChanges = [...new Set([...first.keys(), ...earlier.keys()])].map((id) =>
        (first.get(id)?.purchases.size ?? 0) - (earlier.get(id)?.purchases.size ?? 0));
      const patterns: AnswerChoice[] = [];
      if (countChanges.some((count) => count > 0)) patterns.push({ label: 'More purchases by merchant', question: patternPrompts['more-often'] });
      if ([...first.keys()].some((id) => (earlier.get(id)?.purchases.size ?? 0) >= MIN_COMPARISON_PURCHASES)) {
        patterns.push({ label: 'Purchases above the earlier high', question: patternPrompts['larger-purchases'] });
      }
      if (countChanges.some((count) => count < 0)) patterns.push({ label: 'Fewer purchases by merchant', question: patternPrompts['less-often'] });
      choices.splice(1, 0, ...patterns);
    }
    choices.push({ label: 'Cash flow change', question: 'How did my net cash flow change?' });
  } else {
    const week = askDateSuffix('Spending over the last seven days', today);
    if (week?.range && coversAskDates(current.range, week.range) && current.range.start < week.range.start) {
      choices.push({ label: 'Spending in the last 7 days', question: 'How much did I spend over the last seven days?' });
    }
  }
  const accounts = verifiedAccounts(previous ? [current, previous] : [current]);
  const spendAccounts = new Set(current.expenses.filter(({ amount_cents }) => amount_cents < 0).map(({ account_id }) => account_id));
  const namedAccount = spendAccounts.size > 1 ? accounts.find(({ id, label }) => spendAccounts.has(id) &&
    accounts.filter(({ names }) => names.has(normalize(label))).length === 1 && promptAccount(label) !== null) : undefined;
  if (namedAccount) choices.unshift({
    label: `Spending in ${namedAccount.label}`, question: `How much did I spend${promptAccount(namedAccount.label)}?`,
  });
  else {
    const categoryNames = new Map<string, Set<string>>();
    for (const { id, label } of [...current.category, ...(canCompare ? previous.category : [])]) {
      const name = normalize(label);
      const ids = categoryNames.get(name) ?? new Set<string>();
      ids.add(id);
      categoryNames.set(name, ids);
    }
    const category = current.category.find(({ label, transactions }) => !label.includes('"') && categoryNames.get(normalize(label))?.size === 1 &&
      transactions.some(({ amount_cents }) => amount_cents < 0));
    if (category) choices.unshift({
      label: canCompare ? `${category.label} spending change` : `Spending on ${category.label}`,
      question: canCompare ? `Explain the change in spending on "${category.label}"` : `How much did I spend on "${category.label}"?`,
    });
  }
  const asked = normalize(draft).replace(/[?.!]+$/, '');
  const completed = completedAskRange(current.range, today);
  if (completed && completed.start <= completed.end) {
    const days = calendarCounts(completed);
    const rate = { label: 'Average daily spending', question: SPENDING_RATE_PROMPT };
    const split = { label: 'Weekend vs weekday spending', question: SPENDING_BY_DAY_PROMPT };
    const purchaseDays = { label: 'Days without recorded purchases', question: NO_PURCHASE_DAYS_PROMPT };
    const hasActivity = purchaseDayDataStatus(current, completed) === 'ready';
    choices.splice(2, 0, ...(hasActivity ? [purchaseDays] : []), rate, ...(!days.weekend || !days.weekday ? [] : [split]));
    const daysRequest = purchaseDaysRequest(asked);
    if (hasActivity && daysRequest && daysRequest !== 'longest-gap') {
      choices.unshift({ label: 'Longest stretch without purchases', question: 'What was my longest no-spend streak?' });
    }
  }
  return choices.filter(({ question }) => question.length <= MAX_MINTEA_QUESTION_LENGTH && normalize(question).replace(/[?.!]+$/, '') !== asked);
}

export function answerMinteaQuestion(raw: string, context: AskContext): AskAnswer {
  const parsed = parseMinteaQuestion(raw, context);
  if ('error' in parsed) return parsed.error;
  const query = parsed.question;

  if (query.kind === 'currency') return {
    status: 'answer',
    title: `This report is in ${context.currency}`,
    note: 'All amounts use the report currency. You can switch currencies in Reports.',
    figures: [],
    evidence: [],
  };

  const comparing = query.kind === 'overview' ? query.compare : query.period === 'compare';
  const earlierOnly = query.kind !== 'overview' && query.period === 'previous';
  const needsPrevious = comparing || earlierOnly;
  const findPeriod = (range: DateRange) => [context.current, context.previous]
    .find((period) => period && containsDates(period, range));
  let main = earlierOnly ? context.previous : context.current;
  if (!main) return unsupported('Comparison unavailable', 'This report needs a complete earlier period to answer.');
  let nameSource = main;
  const mainLabel = query.range ? 'Requested dates' : earlierOnly ? 'Previous period' : 'Selected period';
  if (query.range) {
    const loaded = findPeriod(query.range);
    if (!loaded) return unsupported('Those dates aren’t fully loaded',
      `Select ${rangeLabel(query.range)} in Reports, then ask again.`);
    nameSource = loaded;
    main = askPeriodWithin(loaded, query.range);
  }
  const requiresCompletedDays = query.kind === 'spending-rate' || query.kind === 'spending-by-day' || query.kind === 'purchase-days';
  let partialDay = '';
  if (requiresCompletedDays) {
    const completed = completedAskRange(main.range, context.today);
    if (!completed) return dateIssue('missing-today');
    if (completed.end < completed.start) return unsupported('No completed days in these dates',
      query.kind === 'purchase-days' ? 'Choose report dates before today to count completed household days.'
        : 'Choose report dates before today. The current partial day is excluded from spending averages.');
    if (completed.end < main.range.end) partialDay = ' Today’s partial day and any future dates are excluded.';
    main = askPeriodWithin(main, completed);
    nameSource = askPeriodWithin(nameSource, completedAskRange(nameSource.range, context.today)!);
  }
  let previous = context.previous;
  if (query.comparisonRange) {
    if (query.comparisonBasis === 'elapsed-month' && (!context.today ||
      main.range.start !== context.today.slice(0, 7) + '-01' || main.range.end !== context.today)) {
      return unsupported('Choose this month as the first period', 'Matching dates last month compare with the days elapsed this month.');
    }
    const loaded = findPeriod(query.comparisonRange);
    if (!loaded) return query.comparisonBasis === 'calendar-month' ? alternativeLastMonth(query, context, main, query.comparisonRange)
      : unsupported('The comparison dates aren’t fully loaded', `Load ${rangeLabel(query.comparisonRange)} in Reports, then ask again.`);
    previous = askPeriodWithin(loaded, query.comparisonRange);
  }
  if (comparing && !previous) return unsupported('Comparison unavailable', 'This report needs a complete earlier period to compare activity.');
  if (comparing && previous && main.range.start <= previous.range.end && previous.range.start <= main.range.end) {
    return unsupported('The periods overlap', 'Choose two date ranges that share no dates.');
  }
  let accountLabel: string | undefined;
  if (query.account) {
    const loaded = context.previous ? [context.current, context.previous] : [context.current];
    const visible = requiresCompletedDays ? loaded.map((period) => askPeriodWithin(period, completedAskRange(period.range, context.today)!)) : loaded;
    const matches = verifiedAccounts(visible).filter(({ names }) => names.has(normalize(query.account!)));
    if (!matches.length) return unsupported('No matching account in this report', 'Use the full account name from the loaded reports, or check the account and currency filters in Reports.');
    if (matches.length > 1) return unsupported('Several accounts share that name', 'Select the intended account in Reports, then ask again.');
    const { id, label } = matches[0]!;
    const scoped = ({ account_id }: TransactionView) => account_id === id;
    const missing = visible.some(({ posted }) => posted.some((row) => scoped(row) &&
      (row.account?.id !== id || row.account.household_id !== row.household_id)));
    if (missing) return unsupported('Account scope unavailable', 'Refresh Reports to confirm which transactions belong to this account.');
    accountLabel = label;
    main = filterAskPeriod(main, scoped);
    nameSource = filterAskPeriod(nameSource, scoped);
    if (previous) previous = filterAskPeriod(previous, scoped);
  }
  const scopedTitle = (title: string) => accountLabel ? `${title} · ${accountLabel}` : title;
  const comparison = comparing && previous ? { current: main.range, prior: previous.range } : undefined;
  const priorLabel = query.comparisonRange ? 'Comparison dates' : 'Previous period';

  if (query.kind === 'spending-rate' || query.kind === 'spending-by-day') {
    const result = query.kind === 'spending-rate' ? spendingRateAnswer(main, query, context, nameSource, partialDay)
      : spendingByDayAnswer(main, partialDay);
    return result.status === 'answer' ? { ...result, title: scopedTitle(result.title) } : result;
  }
  if (query.kind === 'purchase-days') {
    const result = purchaseDaysAnswer(main, query.view, partialDay);
    return result.status === 'answer' ? { ...result, title: scopedTitle(result.title) } : result;
  }
  if (query.kind === 'change-rank') {
    const result = rankChanges(query, main, previous!, mainLabel, priorLabel);
    return result.status === 'answer' ? { ...result, title: scopedTitle(result.title) } : result;
  }
  if (query.kind === 'spending-drivers') {
    const resolved = query.entity ? resolveEntity(context, query, [main, previous!], main.range, comparison) : null;
    if (resolved?.error) return resolved.error;
    const entity = resolved?.entry;
    if (entity) {
      const onlyEntity = (period: AskPeriod) => {
        const ids = new Set(period[entity.dimension].find(({ id }) => id === entity.id)?.transactions.map(({ id }) => id));
        return filterAskPeriod(period, ({ id }) => ids.has(id));
      };
      main = onlyEntity(main);
      previous = onlyEntity(previous!);
    }
    const result = spendingChanges(main, previous!, mainLabel, priorLabel, entity);
    return result.status === 'answer' ? { ...result, title: scopedTitle(result.title) } : result;
  }
  if (query.kind === 'purchase-pattern') {
    const result = comparePurchasePattern(query, main, previous!, context);
    return result.status === 'answer' ? { ...result, title: scopedTitle(result.title) } : result;
  }

  if (query.kind === 'movement') {
    const metrics = ['inflow', 'outflow', 'cashFlow'] as const;
    const totals = metrics.map((metric) => ({ metric, ...measure(main, metric) }));
    const unavailable = totals.some(({ value }) => !Number.isSafeInteger(value));
    if (totals.every(({ value }) => !Number.isSafeInteger(value))) return unsupportedRange();
    return {
      status: 'answer', requestedRange: main.range, title: scopedTitle('Money in and out'),
      note: `Money in includes expense credits. Money out includes income reversals. Transfers are excluded.${unavailable ? ' Some exact amounts exceed the supported range.' : ''}`,
      figures: totals.map(({ metric, value }) => ({ label: labels[metric], unit: 'currency', value: Number.isSafeInteger(value) ? value : null })),
      evidence: totals.filter(({ metric }) => metric !== 'cashFlow').map(({ metric, transactions }) => ({
        label: labels[metric], range: main.range, transactions,
      })),
    };
  }

  if (query.kind === 'expense-entries') {
    const expenses = main.expenses.filter(query.purchasesOnly ? isPurchaseDebit : (row) => row.amount_cents < 0);
    if (expenses.some(({ amount_cents }) => !Number.isSafeInteger(amount_cents))) return unsupportedRange();
    const transactions = expenses.sort((a, b) => a.amount_cents - b.amount_cents || b.date.localeCompare(a.date) || a.id.localeCompare(b.id))
      .slice(0, query.limit);
    return {
      status: 'answer', requestedRange: main.range, title: scopedTitle(query.limit === 1 ? 'Largest expense entry' : 'Largest expense entries'),
      note: transactions.length
        ? 'Ranked by posted debit amount. Split allocations appear separately.' + (query.purchasesOnly
          ? ' Bank adjustments, refunds, income reversals and transfers are excluded.'
          : ' Refunds, income reversals and transfers are excluded.')
        : query.purchasesOnly ? 'There are no posted purchases in these dates.' : 'There are no posted expense debits in these dates.',
      figures: transactions.map((row) => ({
        label: `${row.merchant?.name ?? row.description}${row.plaid_split_adjustment ? ' · Bank adjustment' : row.parent_id ? ' · Split' : ''}`,
        unit: 'currency', value: -row.amount_cents,
      })),
      evidence: [{ label: mainLabel, range: main.range, transactions }],
    };
  }

  if (query.kind === 'rank') {
    const grouped = main[query.dimension].map((row) => ({ ...row, cents: sumSigned(row.transactions, -1) }));
    if (!grouped.every(({ cents }) => Number.isSafeInteger(cents))) return unsupportedRange();
    const ranking = grouped
      .filter(({ cents }) => cents > 0)
      .sort((a, b) => b.cents - a.cents || a.label.localeCompare(b.label) || a.id.localeCompare(b.id))
      .slice(0, query.limit);
    return {
      status: 'answer', requestedRange: query.range,
      title: scopedTitle(query.dimension === 'category' ? 'Top spending categories' : 'Top merchants by spending'),
      note: ranking.length ? 'Ranked by positive net spending after expense credits.' : 'There are no groups with positive net spending in this view.',
      figures: ranking.map(({ label, cents }) => ({ label, unit: 'currency', value: cents })),
      evidence: ranking.length ? ranking.map(({ label, transactions }) => ({ label, range: main.range, transactions }))
        : [{ label: mainLabel, range: main.range, transactions: main.expenses }],
    };
  }

  if (query.kind === 'overview') {
    const figures: AnswerFigure[] = (['income', 'spending', 'cashFlow', 'savingsRate'] as const).flatMap((metric) => {
      const unit = metric === 'savingsRate' ? 'percent' : 'currency';
      const current = measure(main, metric).value;
      return query.compare ? [
        { label: `${labels[metric]} · ${mainLabel}`, unit, value: current },
        { label: `${labels[metric]} · ${priorLabel}`, unit, value: measure(previous!, metric).value },
      ] : [{ label: labels[metric], unit, value: current }];
    });
    const unavailable = figures.some(({ value, unit }) => !exactFigure(value, unit));
    if (figures.every(({ value, unit }) => value === null || !exactFigure(value, unit))) return unsupportedRange();
    return {
      status: 'answer', requestedRange: query.range, comparison, title: scopedTitle(query.compare ? 'Report period comparison' : 'Your report totals'),
      note: comparisonNote(`Savings rate is net cash flow divided by net income when income is positive.${unavailable ? ' Some exact amounts exceed the supported range.' : ''}`, comparison),
      figures: figures.map((figure) => exactFigure(figure.value, figure.unit) ? figure : { ...figure, value: null }),
      evidence: [
        { label: mainLabel, range: main.range, transactions: main.posted },
        ...(query.compare ? [{ label: priorLabel, range: previous!.range, transactions: previous!.posted }] : []),
      ],
    };
  }

  const resolved = query.entity ? resolveEntity(context, query, query.period === 'compare' ? [main, previous!] : [nameSource], main.range, comparison) : null;
  if (resolved?.error) return resolved.error;
  const entity = resolved?.entry;
  const unit = query.metric === 'savingsRate' ? 'percent' : 'currency';
  const result = measure(main, query.metric, entity);
  const prior = query.period === 'compare' ? measure(previous!, query.metric, entity) : null;
  const title = scopedTitle(entity ? `${labels[query.metric]} · ${entity.label}` : labels[query.metric]);
  if (!exactFigure(result.value, unit) && (!prior || prior.value === null || !exactFigure(prior.value, unit))) return unsupportedRange();
  const value = exactFigure(result.value, unit) ? result.value : null;
  const figures: AnswerFigure[] = [{ label: needsPrevious || query.range ? mainLabel : title, unit, value }];
  let unavailable = !exactFigure(result.value, unit);
  if (prior) {
    const priorValue = exactFigure(prior.value, unit) ? prior.value : null;
    unavailable ||= !exactFigure(prior.value, unit);
    figures.push({ label: priorLabel, unit, value: priorValue });
    if (value !== null && priorValue !== null) {
      const difference = unit === 'currency' ? centsDifference(value, priorValue) : value - priorValue;
      const supported = exactFigure(difference, unit);
      unavailable ||= !supported;
      figures.push({ label: query.comparisonRange ? 'Change from comparison' : 'Change from previous',
        unit: unit === 'percent' ? 'points' : unit, value: supported ? difference : null, signed: true });
    }
  } else if (query.metric === 'spending') {
    const credits = netCredits(result.transactions);
    if (!Number.isSafeInteger(credits)) {
      unavailable = true;
      figures.push({ label: 'Expense credits included', unit: 'currency', value: null });
    } else if (credits > 0) figures.push({ label: 'Expense credits included', unit: 'currency', value: credits });
  }
  const drivers = query.metric === 'cashFlow' && comparing && previous && !unavailable ? (['income', 'spending'] as const).map((metric) => ({
    label: `${labels[metric]} change`, unit: 'currency' as const, signed: true,
    value: centsDifference(measure(main, metric).value!, measure(previous!, metric).value!),
  })) : undefined;
  const breakdown = drivers?.every(({ value }) => Number.isSafeInteger(value)) ? drivers : undefined;
  const note = query.metric === 'savingsRate'
    ? result.value === null ? 'Savings rate is unavailable when net income is zero or negative.'
      : prior ? 'Savings rate is net cash flow divided by net income. The change is in percentage points.'
        : 'Savings rate is net cash flow divided by net income.'
    : query.metric === 'cashFlow' ? 'Net income less net spending in the period.'
      : query.metric === 'credits' ? 'Positive posted amounts recorded against expenses, including refunds.'
        : query.metric === 'income' ? 'Posted income after debits and reversals.'
          : query.metric === 'inflow' ? 'Gross posted credits include income and expense credits. Transfers are excluded.'
            : query.metric === 'outflow' ? 'Gross posted debits include expenses and income reversals. Transfers are excluded.'
              : 'Posted expenses after credits and refunds.';
  return {
    status: 'answer', requestedRange: query.range, comparison, breakdown, title,
    note: comparisonNote(unavailable ? `${note} Some exact amounts exceed the supported range.` : note, comparison), figures,
    evidence: [
      { label: mainLabel, range: main.range, transactions: result.transactions },
      ...(prior ? [{ label: priorLabel, range: previous!.range, transactions: prior.transactions }] : []),
    ],
  };
}
