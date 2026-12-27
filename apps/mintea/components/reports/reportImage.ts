import type { DateRange, PeriodSummary } from '@mintea/core';

export const reportImageWidth = 840;
export const reportImageHeight = 600;
export const reportImageFilename = 'mintea-report.png';

type ReportImageInput = {
  range: DateRange;
  currency: string;
  filtered: boolean;
  summary: Pick<PeriodSummary, 'incomeCents' | 'spendingCents' | 'netCents' | 'countedTransactions'>;
  hasIncome: boolean;
  hasSpending: boolean;
};

type ReportImage = {
  period: string;
  currency: string;
  scope: 'Personal report' | 'Filtered personal report';
  direction: 'Net inflow' | 'Net outflow' | 'Balanced cash flow';
  incomeActivity: boolean;
  spendingActivity: boolean;
  amounts: { net: string; income: string; spending: string } | null;
};

const fullDate = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

export function reportImageSourceIsCurrent(state: {
  status: string;
  fetchStatus: string;
  isInvalidated: boolean;
  data: unknown;
} | undefined, reviewed: unknown) {
  return reviewed !== undefined && state?.status === 'success' &&
    state.fetchStatus === 'idle' && !state.isInvalidated && state.data === reviewed;
}

function isoDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? date : null;
}

export function buildReportImage(
  input: ReportImageInput,
  includeAmounts: boolean,
  formatAmount: (cents: number, currency: string) => string,
): ReportImage | null {
  const { range, currency, filtered, summary, hasIncome, hasSpending } = input;
  const start = isoDate(range.start);
  const end = isoDate(range.end);
  const { incomeCents, spendingCents, netCents, countedTransactions } = summary;
  if (!start || !end || start > end || !/^[A-Z]{3}$/.test(currency) ||
    !Number.isSafeInteger(countedTransactions) || countedTransactions < 1 ||
    ![incomeCents, spendingCents, netCents].every(Number.isSafeInteger)) return null;

  return {
    period: range.start === range.end ? fullDate.format(start) : `${fullDate.format(start)} – ${fullDate.format(end)}`,
    currency,
    scope: filtered ? 'Filtered personal report' : 'Personal report',
    direction: netCents > 0 ? 'Net inflow' : netCents < 0 ? 'Net outflow' : 'Balanced cash flow',
    incomeActivity: hasIncome === true,
    spendingActivity: hasSpending === true,
    amounts: includeAmounts === true ? {
      net: formatAmount(netCents, currency),
      income: formatAmount(incomeCents, currency),
      spending: spendingCents < 0 ? `${formatAmount(-spendingCents, currency)} net credit` : formatAmount(spendingCents, currency),
    } : null,
  };
}

function activityText(posted: boolean) {
  return posted ? 'Activity recorded' : 'No activity';
}

export function describeReportImage(model: ReportImage) {
  return [
    'Mintea cash flow', model.period, `${model.scope}, ${model.currency}`, model.direction,
    model.amounts ? `Net cash flow ${model.amounts.net}` : 'Amounts hidden',
    `Income: ${model.amounts?.income ?? activityText(model.incomeActivity)}`,
    `Spending: ${model.amounts?.spending ?? activityText(model.spendingActivity)}`,
  ].join('. ');
}

function escapeXml(value: string) {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function text(value: string, x: number, y: number, size: number, color: string, weight = 400) {
  return `<text x="${x}" y="${y}" font-family="Arial, sans-serif" font-size="${size}" font-weight="${weight}" fill="${color}">${escapeXml(value)}</text>`;
}

// Draw a new picture from the projected model. The visual geometry carries no
// amounts, ratios, or counts, and no report component or SVG screenshot is used.
export function renderReportImage(model: ReportImage) {
  const income = model.amounts?.income ?? activityText(model.incomeActivity);
  const spending = model.amounts?.spending ?? activityText(model.spendingActivity);
  const amountSize = (value: string) => value.length > 32 ? 17 : value.length > 22 ? 19 : value.length > 16 ? 23 : 27;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${reportImageWidth}" height="${reportImageHeight}" viewBox="0 0 ${reportImageWidth} ${reportImageHeight}">
  <rect width="840" height="600" fill="#ECF4EC"/>
  ${text('Mintea', 46, 52, 26, '#18372A', 700)}
  ${text(model.period, 46, 87, 23, '#426151')}
  ${text(`${model.scope} · ${model.currency}`, 46, 118, 21, '#426151')}
  <rect x="44" y="146" width="752" height="263" rx="30" fill="#123D30"/>
  <path d="M619 357 C696 346 735 278 756 192 C696 228 631 228 616 303 C610 325 613 343 619 357Z" fill="#215440"/>
  <path d="M636 369 C655 302 691 263 752 224" fill="none" stroke="#4F8266" stroke-width="2"/>
  <path d="M633 369 C606 351 581 328 553 303 C591 301 624 312 635 341 C638 352 637 360 633 369Z" fill="#2B634D"/>
  <path d="M632 369 C608 344 585 330 561 311" fill="none" stroke="#4F8266" stroke-width="2"/>
  ${text('Cash flow', 75, 197, 24, '#C4E1CF', 700)}
  ${text(model.amounts?.net ?? model.direction, 72, 291, model.amounts && model.amounts.net.length > 17 ? 43 : 58, '#F4FFF7', 700)}
  <path d="M75 319H491" stroke="#4F8266"/>
  ${text(model.amounts ? model.direction : 'Amounts hidden', 75, 365, 25, '#C4E1CF')}
  <rect x="44" y="430" width="368" height="126" rx="22" fill="#F9FCF8"/>
  <rect x="428" y="430" width="368" height="126" rx="22" fill="#F9FCF8"/>
  ${text('Income', 69, 475, 23, '#426151', 700)}
  ${text(income, 69, 524, amountSize(income), '#123D30', 700)}
  ${text('Spending', 453, 475, 23, '#426151', 700)}
  ${text(spending, 453, 524, amountSize(spending), '#123D30', 700)}
</svg>`;
}
